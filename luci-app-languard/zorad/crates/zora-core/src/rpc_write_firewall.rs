//! M3B Firewall, Access Control, Groups, Curfew, Schedules, Ports, Whitelist, Panic, and Sync
//! write RPCs (`impl ZoraDispatcher`) plus declarative standalone `table inet zora_block`
//! reconciliation with 1:1 parity with v3 `zora.core` / `zora/nft.lua` / `zora/devices.lua`.
//!
//! NON-NEGOTIABLE ROUTER SAFETY REDLINES:
//! - NEVER executes `fw4 reload` or mutates `table inet fw4`.
//! - ONLY manages standalone `table inet zora_block` (atomic `nft -f -` + `0644` LF rule file).
//! - NEVER blocks any trusted proxy IP/CIDR (`trusted_proxies.json` checked on every add & render).
//! - Curfew/schedule `wan_only` and `infra_only` rules preserve LAN management access.
//! - Reconciles `table inet zora_block` FROM SCRATCH on every apply so deletions take effect cleanly.
//! - When `!self.cfg.run_nft_selfcheck`, NEVER spawns kernel `nft` (offline tests stay hermetic).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::IpAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use serde_json::{json, Map, Value};
use crate::nft_batch::{
    apply_nft_script, sanitize_nft_line_comment, unload_nft_table, NftFamily,
};

use crate::params::{param_bool, param_str};
use crate::rpc::{DeviceRow, ZoraDispatcher};
use crate::schedule::{
    apply_schedule_fields, default_schedule_name, insert_sched_mode_fields, parse_schedule_params,
    rule_days, rule_mode, sched_rule_active,
};
use crate::state::{
    normalize_mac, now_unix_secs, read_arp_entries, read_dhcp_leases, read_string_bounded,
    read_uci_static_hosts,
};
use crate::write_util::{
    append_evlog, coalesce_v4_ranges, coalesce_v6_ranges, is_trusted_proxy_target,
    load_trusted_proxy_cidrs, parse_v4_cidr_range, parse_v6_cidr_range, read_json_object_fresh,
    write_json_atomic, write_text_atomic, ParsedCidr,
};

const MAX_POLICY_PORTS: usize = 16;
const BLOCK_AUDIT_CAP_BYTES: u64 = 256 * 1024;
const BLOCK_AUDIT_MAX_LINES: usize = 1000;
const NFT_TIMEOUT_SECS: u64 = 15;

const PORT_PRESETS: &[(&str, &[(&str, u16)])] = &[
    ("iot", &[("tcp", 23), ("tcp", 445), ("tcp", 3389), ("tcp", 8080)]),
    ("smb", &[("tcp", 445), ("tcp", 139)]),
    ("remote", &[("tcp", 22), ("tcp", 3389), ("tcp", 5900)]),
];

// =============================================================================
// Policy Normalization & Merging (1:1 parity with v3 zora/devices.lua)
// =============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
struct BlockPolicy {
    scope: &'static str,
    action: &'static str,
    allow_dhcp: bool,
    allow_dns: bool,
    allow_ping: bool,
    allow_lan_fwd: bool,
    allow_local_ports: String,
}

impl BlockPolicy {
    fn defaults_for(scope: &str) -> Option<Self> {
        match scope {
            "wan_only" => Some(Self {
                scope: "wan_only",
                action: "reject",
                allow_dhcp: true,
                allow_dns: true,
                allow_ping: true,
                allow_lan_fwd: true,
                allow_local_ports: String::new(),
            }),
            "infra_only" => Some(Self {
                scope: "infra_only",
                action: "reject",
                allow_dhcp: true,
                allow_dns: true,
                allow_ping: false,
                allow_lan_fwd: true,
                allow_local_ports: String::new(),
            }),
            "full_isolate" => Some(Self {
                scope: "full_isolate",
                action: "drop",
                allow_dhcp: false,
                allow_dns: false,
                allow_ping: false,
                allow_lan_fwd: false,
                allow_local_ports: String::new(),
            }),
            _ => None,
        }
    }

    fn scope_rank(&self) -> u8 {
        match self.scope {
            "wan_only" => 1,
            "infra_only" => 2,
            "full_isolate" => 3,
            _ => 1,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "scope": self.scope,
            "action": self.action,
            "allow_dhcp": self.allow_dhcp,
            "allow_dns": self.allow_dns,
            "allow_ping": self.allow_ping,
            "allow_lan_fwd": self.allow_lan_fwd,
            "allow_local_ports": self.allow_local_ports,
        })
    }
}

fn norm_policy_ports(raw: Option<&Value>) -> String {
    let mut ports = BTreeSet::new();
    let mut add_tok = |tok: &str| {
        if let Ok(n) = tok.trim().parse::<u16>() {
            if n >= 1 {
                ports.insert(n);
            }
        }
    };
    match raw {
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
                if !tok.is_empty() {
                    add_tok(tok);
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr {
                match item {
                    Value::Number(n) => add_tok(&n.to_string()),
                    Value::String(s) => add_tok(s),
                    _ => {}
                }
            }
        }
        _ => {}
    }
    ports
        .into_iter()
        .take(MAX_POLICY_PORTS)
        .map(|p| p.to_string())
        .collect::<Vec<_>>()
        .join(",")
}

fn val_bool_opt(v: Option<&Value>) -> Option<bool> {
    match v? {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => {
            if n.as_i64() == Some(1) || n.as_u64() == Some(1) {
                Some(true)
            } else if n.as_i64() == Some(0) || n.as_u64() == Some(0) {
                Some(false)
            } else {
                None
            }
        }
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "1" | "true" => Some(true),
            "0" | "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn normalize_policy(raw: Option<&Value>, default_scope: &str) -> BlockPolicy {
    let ds = BlockPolicy::defaults_for(default_scope)
        .unwrap_or_else(|| BlockPolicy::defaults_for("wan_only").unwrap());
    let owned_obj: Option<Value> = match raw {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if BlockPolicy::defaults_for(trimmed).is_some() {
                Some(json!({ "scope": trimmed }))
            } else if !trimmed.is_empty() {
                serde_json::from_str::<Value>(trimmed)
                    .ok()
                    .filter(Value::is_object)
            } else {
                None
            }
        }
        _ => None,
    };

    let map = match (&owned_obj, raw) {
        (Some(Value::Object(m)), _) => Some(m),
        (None, Some(Value::Object(m))) => Some(m),
        _ => None,
    };

    let def = map
        .and_then(|m| m.get("scope"))
        .and_then(Value::as_str)
        .and_then(BlockPolicy::defaults_for)
        .unwrap_or(ds);

    let action = map
        .and_then(|m| m.get("action"))
        .and_then(Value::as_str)
        .and_then(|a| match a {
            "drop" => Some("drop"),
            "reject" => Some("reject"),
            _ => None,
        })
        .unwrap_or(def.action);

    if def.scope == "full_isolate" {
        return BlockPolicy {
            scope: "full_isolate",
            action,
            allow_dhcp: false,
            allow_dns: false,
            allow_ping: false,
            allow_lan_fwd: false,
            allow_local_ports: String::new(),
        };
    }

    let bv = |key: &str, fallback: bool| -> bool {
        map.and_then(|m| val_bool_opt(m.get(key)))
            .unwrap_or(fallback)
    };

    let allow_dhcp = if def.scope == "wan_only" {
        true
    } else {
        bv("allow_dhcp", def.allow_dhcp)
    };
    let allow_dns = bv("allow_dns", def.allow_dns);
    let allow_ping = if def.scope == "wan_only" {
        true
    } else {
        bv("allow_ping", def.allow_ping)
    };
    let allow_lan_fwd = bv("allow_lan_fwd", def.allow_lan_fwd);
    let allow_local_ports = if def.scope == "infra_only" {
        norm_policy_ports(map.and_then(|m| m.get("allow_local_ports")))
    } else {
        String::new()
    };

    BlockPolicy {
        scope: def.scope,
        action,
        allow_dhcp,
        allow_dns,
        allow_ping,
        allow_lan_fwd,
        allow_local_ports,
    }
}

fn merge_policy(a: &BlockPolicy, b: &BlockPolicy) -> BlockPolicy {
    let scope = if a.scope_rank() >= b.scope_rank() {
        a.scope
    } else {
        b.scope
    };
    let action = if a.action == "drop" || b.action == "drop" {
        "drop"
    } else {
        "reject"
    };
    if scope == "full_isolate" {
        return BlockPolicy {
            scope: "full_isolate",
            action,
            allow_dhcp: false,
            allow_dns: false,
            allow_ping: false,
            allow_lan_fwd: false,
            allow_local_ports: String::new(),
        };
    }
    let allow_local_ports = if scope == "infra_only" {
        if a.scope == "infra_only" && b.scope == "infra_only" {
            let sa: HashSet<&str> = a
                .allow_local_ports
                .split(',')
                .filter(|s| !s.is_empty())
                .collect();
            let inter: Vec<Value> = b
                .allow_local_ports
                .split(',')
                .filter(|s| !s.is_empty() && sa.contains(s))
                .map(|s| Value::String(s.to_string()))
                .collect();
            norm_policy_ports(Some(&Value::Array(inter)))
        } else if a.scope == "infra_only" {
            a.allow_local_ports.clone()
        } else {
            b.allow_local_ports.clone()
        }
    } else {
        String::new()
    };

    BlockPolicy {
        scope,
        action,
        allow_dhcp: if scope == "wan_only" {
            true
        } else {
            a.allow_dhcp && b.allow_dhcp
        },
        allow_dns: a.allow_dns && b.allow_dns,
        allow_ping: if scope == "wan_only" {
            true
        } else {
            a.allow_ping && b.allow_ping
        },
        allow_lan_fwd: a.allow_lan_fwd && b.allow_lan_fwd,
        allow_local_ports,
    }
}

// =============================================================================
// Strict Validators: IP/CIDR, HH:MM, Ports, Confirm
// =============================================================================

/// Validate and normalize an IPv4/IPv6 address or CIDR, returning `(normalized, is_ipv6)`.
fn normalize_ip_or_cidr_family(raw: &str) -> Option<(String, bool)> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 43 || s.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return None;
    }
    if let Some((addr_s, plen_s)) = s.split_once('/') {
        if plen_s.is_empty() || !plen_s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let plen: u8 = plen_s.parse().ok()?;
        match addr_s.parse::<IpAddr>().ok()? {
            IpAddr::V4(v4) if plen <= 32 => Some((format!("{v4}/{plen}"), false)),
            IpAddr::V6(v6) if plen <= 128 => Some((format!("{v6}/{plen}"), true)),
            _ => None,
        }
    } else {
        match s.parse::<IpAddr>().ok()? {
            IpAddr::V4(v4) => Some((v4.to_string(), false)),
            IpAddr::V6(v6) => Some((v6.to_string(), true)),
        }
    }
}

fn normalize_ip_or_cidr(raw: &str) -> Option<String> {
    normalize_ip_or_cidr_family(raw).map(|(norm, _)| norm)
}

/// Aggregated per-MAC IP/host inventory across DHCP leases, UCI static hosts, ARP/neighbor,
/// discovered devices (`dev.ip` / `dev.ipv6` / aliases), and persisted `blocked.json` (`prev_ip`).
struct MacIpInventory {
    leases: HashMap<String, (String, String)>,
    statics: HashMap<String, (String, String)>,
    arp: HashMap<String, String>,
    dev_by_mac: HashMap<String, DeviceRow>,
    all_ips: HashMap<String, Vec<String>>,
}

impl MacIpInventory {
    fn push_ip(all_ips: &mut HashMap<String, Vec<String>>, mac: &str, ip: &str) {
        if let Some(clean_ip) = non_empty_str(ip) {
            let entry = all_ips.entry(mac.to_string()).or_default();
            if !entry.iter().any(|existing| existing == clean_ip) {
                entry.push(clean_ip.to_string());
            }
        }
    }

    fn is_trusted_proxy_mac(
        &self,
        mac: &str,
        extra_ips: &[Option<&str>],
        proxies: &[ParsedCidr],
    ) -> bool {
        if proxies.is_empty() {
            return false;
        }
        if extra_ips
            .iter()
            .flatten()
            .filter_map(|ip| non_empty_str(ip))
            .any(|ip| is_trusted_proxy_target(ip, proxies))
        {
            return true;
        }
        self.all_ips
            .get(mac)
            .is_some_and(|ips| ips.iter().any(|ip| is_trusted_proxy_target(ip, proxies)))
    }
}

fn parse_strict_port(raw: Option<&Value>) -> Option<u16> {
    match raw? {
        Value::Number(n) => {
            let u = n.as_u64()?;
            if (1..=65535).contains(&u) {
                Some(u as u16)
            } else {
                None
            }
        }
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() || !t.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let u: u64 = t.parse().ok()?;
            if (1..=65535).contains(&u) {
                Some(u as u16)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn parse_strict_proto(raw: Option<&Value>) -> Option<&'static str> {
    let s = match raw {
        None | Some(Value::Null) => "tcp".to_string(),
        Some(Value::String(st)) if st.trim().is_empty() => "tcp".to_string(),
        Some(Value::String(st)) => st.trim().to_ascii_lowercase(),
        _ => return None,
    };
    match s.as_str() {
        "tcp" => Some("tcp"),
        "udp" => Some("udp"),
        "both" => Some("both"),
        _ => None,
    }
}

fn is_confirmed(params: &Value) -> bool {
    match params.get("confirm") {
        Some(Value::Bool(true)) => true,
        Some(Value::Number(n)) => n.as_i64() == Some(1) || n.as_u64() == Some(1),
        Some(Value::String(s)) => matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "yes" | "1" | "true" | "on"
        ),
        _ => false,
    }
}

fn param_f64_opt(params: &Value, key: &str) -> Option<f64> {
    match params.get(key)? {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                t.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        _ => None,
    }
}

fn split_macs_value(raw: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_raw = |s: &str| {
        if let Some(m) = normalize_mac(s) {
            if seen.insert(m.clone()) {
                out.push(m);
            }
        }
    };
    match raw {
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| c == ',' || c.is_whitespace()) {
                if !tok.is_empty() {
                    push_raw(tok);
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push_raw(s);
                }
            }
        }
        _ => {}
    }
    out
}

fn norm_sched_ids(raw: Option<&Value>) -> Vec<u64> {
    fn add_tok(set: &mut BTreeSet<u64>, tok: &str) {
        if let Ok(n) = tok.trim().parse::<u64>() {
            if n > 0 {
                set.insert(n);
            }
        }
    }
    let mut set = BTreeSet::new();
    match raw {
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64().filter(|&v| v > 0) {
                set.insert(u);
            }
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim().trim_start_matches('[').trim_end_matches(']');
            for tok in trimmed.split(|c: char| c == ',' || c.is_whitespace()) {
                if !tok.is_empty() {
                    add_tok(&mut set, tok);
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr {
                match item {
                    Value::Number(n) => {
                        if let Some(u) = n.as_u64().filter(|&v| v > 0) {
                            set.insert(u);
                        }
                    }
                    Value::String(s) => add_tok(&mut set, s),
                    _ => {}
                }
            }
        }
        _ => {}
    }
    set.into_iter().collect()
}

fn id_key_from_value(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::Number(n) => Some(
            n.as_i64()
                .map(|i| i.to_string())
                .or_else(|| n.as_u64().map(|u| u.to_string()))
                .unwrap_or_else(|| n.to_string()),
        ),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else if let Ok(i) = t.parse::<i64>() {
                Some(i.to_string())
            } else {
                Some(t.to_string())
            }
        }
        _ => None,
    }
}

fn val_u64_opt(v: Option<&Value>) -> Option<u64> {
    match v? {
        Value::Number(n) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f as u64)
            }),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

/// Convert Unix timestamp to local `(year, mon, mday, hour, min, sec, wday)` (`wday`: `0=Sun..6=Sat`).
#[allow(deprecated)]
fn local_ymd_hms_wday(ts: i64) -> (i32, u32, u32, u32, u32, u32, u32) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return (1970, 1, 1, 0, 0, 0, 4);
    }
    (
        out.tm_year + 1900,
        (out.tm_mon + 1).clamp(1, 12) as u32,
        out.tm_mday.clamp(1, 31) as u32,
        out.tm_hour.clamp(0, 23) as u32,
        out.tm_min.clamp(0, 59) as u32,
        out.tm_sec.clamp(0, 59) as u32,
        out.tm_wday.clamp(0, 6) as u32,
    )
}

fn ok_obj(mut map: Map<String, Value>) -> Value {
    map.insert("success".to_string(), Value::Bool(true));
    map.insert("running".to_string(), Value::Bool(true));
    Value::Object(map)
}

fn err_msg(msg: &str) -> Value {
    json!({
        "success": false,
        "running": true,
        "error": msg,
    })
}

fn non_empty_str(s: &str) -> Option<&str> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t)
    }
}

fn is_safe_iface_name(dev: &str) -> bool {
    !dev.is_empty()
        && dev.len() <= 32
        && dev
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// Append an audit entry to `/etc/zora/block-audit.log` (`0600`) with bounded rotation.
fn append_block_audit(path: &Path, kind: &str, mac: &str, ip: &str, note: &str) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let (y, mo, d, h, mi, se, _) = local_ymd_hms_wday(now_unix_secs() as i64);
    let clean_note = note.replace(['\r', '\n', '\t'], " ");
    let line = format!(
        "{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{se:02}\t{kind}\t{mac}\t{ip}\t{clean_note}\n"
    );
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(line.as_bytes());
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    let high_water = BLOCK_AUDIT_CAP_BYTES + BLOCK_AUDIT_CAP_BYTES / 6;
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > high_water {
            if let Some(raw) = read_string_bounded(path, 2 * 1024 * 1024) {
                let mut lines: Vec<&str> = raw.lines().collect();
                if lines.len() > BLOCK_AUDIT_MAX_LINES {
                    lines = lines.split_off(lines.len() - BLOCK_AUDIT_MAX_LINES);
                }
                let mut total_bytes = 0usize;
                let mut start_idx = lines.len();
                for (i, l) in lines.iter().enumerate().rev() {
                    let add = l.len() + 1;
                    if total_bytes + add > BLOCK_AUDIT_CAP_BYTES as usize && start_idx < lines.len()
                    {
                        break;
                    }
                    total_bytes += add;
                    start_idx = i;
                }
                let mut trimmed = lines[start_idx..].join("\n");
                if !trimmed.is_empty() {
                    trimmed.push('\n');
                }
                let _ = write_text_atomic(path, &trimmed, 0o600);
            }
        }
    }
}

fn device_row_to_json(row: &DeviceRow, blocked_entry: Option<&Value>, trusted: bool) -> Value {
    let mut obj = Map::new();
    obj.insert("mac".to_string(), Value::String(row.mac.clone()));
    if !row.ip.is_empty() {
        obj.insert("ip".to_string(), Value::String(row.ip.clone()));
    }
    if !row.host.is_empty() {
        obj.insert("host".to_string(), Value::String(row.host.clone()));
    }
    obj.insert("online".to_string(), Value::Bool(row.online));
    obj.insert("blocked".to_string(), Value::Bool(blocked_entry.is_some()));
    if let Some(st) = blocked_entry {
        if let Some(since) = st.get("since").filter(|v| !v.is_null()) {
            obj.insert("blocked_at".to_string(), since.clone());
        }
        if let Some(exp) = st.get("expires").filter(|v| !v.is_null()) {
            obj.insert("blocked_until".to_string(), exp.clone());
        }
        if let Some(src) = st.get("source").filter(|v| !v.is_null()) {
            obj.insert("block_source".to_string(), src.clone());
        }
        if let Some(scope) = st
            .get("policy")
            .and_then(|p| p.get("scope"))
            .filter(|v| !v.is_null())
        {
            obj.insert("block_scope".to_string(), scope.clone());
        }
    }
    obj.insert("trusted".to_string(), Value::Bool(trusted));
    obj.insert("vendor".to_string(), Value::String(row.vendor.clone()));
    obj.insert(
        "device_type".to_string(),
        Value::String(row.device_type.clone()),
    );
    obj.insert("icon".to_string(), Value::String(row.icon.clone()));
    obj.insert("first_seen".to_string(), json!(row.first_seen));
    obj.insert("first_assumed".to_string(), Value::Bool(row.first_assumed));
    obj.insert("is_new".to_string(), Value::Bool(row.is_new));
    if !row.aliases.is_empty() {
        obj.insert("aliases".to_string(), json!(row.aliases));
    }
    Value::Object(obj)
}

// =============================================================================
// ZoraDispatcher Firewall Write RPCs + Declarative `inet zora_block` Reconciler
// =============================================================================

impl ZoraDispatcher {
    // ---------- Internal Helpers ----------

    fn load_whitelist_macs_fresh(&self) -> Vec<String> {
        let doc = read_json_object_fresh(&self.state_path("whitelist.json"));
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        if let Some(arr) = doc.get("macs").and_then(Value::as_array) {
            for item in arr {
                if let Some(m) = item.as_str().and_then(normalize_mac) {
                    if seen.insert(m.clone()) {
                        out.push(m);
                    }
                }
            }
        }
        out
    }

    fn whitelist_has_fresh(&self, mac: &str) -> bool {
        let Some(norm) = normalize_mac(mac) else {
            return false;
        };
        self.load_whitelist_macs_fresh().iter().any(|m| m == &norm)
    }

    fn load_trusted_proxies_fresh(&self) -> Vec<ParsedCidr> {
        load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"))
    }

    fn is_trusted_proxy_fresh(&self, target: &str) -> bool {
        let proxies = self.load_trusted_proxies_fresh();
        is_trusted_proxy_target(target, &proxies)
    }

    fn load_mac_ip_inventory(&self, blocked_state: Option<&Map<String, Value>>) -> MacIpInventory {
        let mut leases = HashMap::new();
        let mut statics = HashMap::new();
        let mut arp = HashMap::new();
        let mut dev_by_mac = HashMap::new();
        let mut all_ips: HashMap<String, Vec<String>> = HashMap::new();

        for l in read_dhcp_leases(&self.cfg.leases_path) {
            MacIpInventory::push_ip(&mut all_ips, &l.mac, &l.ip);
            leases.insert(l.mac, (l.ip, l.host));
        }
        for s in read_uci_static_hosts(&self.cfg.dhcp_uci_path) {
            MacIpInventory::push_ip(&mut all_ips, &s.mac, &s.ip);
            statics.insert(s.mac, (s.ip, s.host));
        }
        for a in read_arp_entries(&self.cfg.arp_path) {
            MacIpInventory::push_ip(&mut all_ips, &a.mac, &a.ip);
            arp.insert(a.mac, a.ip);
        }

        let owned_blocked;
        let blocked_map = match blocked_state {
            Some(m) => m,
            None => {
                owned_blocked = read_json_object_fresh(&self.state_path("blocked.json"));
                &owned_blocked
            }
        };
        for (raw_mac, meta) in blocked_map {
            if let Some(mac) = normalize_mac(raw_mac) {
                if let Some(prev_ip) = meta.get("ip").and_then(Value::as_str) {
                    MacIpInventory::push_ip(&mut all_ips, &mac, prev_ip);
                }
            }
        }

        for dev in self.collect_devices_readonly() {
            MacIpInventory::push_ip(&mut all_ips, &dev.mac, &dev.ip);
            for v6 in &dev.ipv6 {
                MacIpInventory::push_ip(&mut all_ips, &dev.mac, v6);
            }
            let alias_macs: Vec<String> = dev
                .aliases
                .iter()
                .filter_map(|a| normalize_mac(a))
                .collect();
            if !alias_macs.is_empty() {
                let mut merged = all_ips.get(&dev.mac).cloned().unwrap_or_default();
                for am in &alias_macs {
                    if let Some(a_ips) = all_ips.get(am) {
                        for ip in a_ips {
                            if !merged.iter().any(|existing| existing == ip) {
                                merged.push(ip.clone());
                            }
                        }
                    }
                }
                for ip in &merged {
                    MacIpInventory::push_ip(&mut all_ips, &dev.mac, ip);
                    for am in &alias_macs {
                        MacIpInventory::push_ip(&mut all_ips, am, ip);
                    }
                }
            }
            dev_by_mac.insert(dev.mac.clone(), dev);
        }

        MacIpInventory {
            leases,
            statics,
            arp,
            dev_by_mac,
            all_ips,
        }
    }

    fn load_seq_doc_fresh(&self, file: &str, key: &str) -> (u64, Vec<Value>) {
        let doc = read_json_object_fresh(&self.state_path(file));
        let seq = val_u64_opt(doc.get("seq")).unwrap_or(0);
        let items = doc
            .get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        (seq, items)
    }

    fn save_seq_doc(&self, file: &str, key: &str, seq: u64, items: Vec<Value>) -> Result<(), String> {
        let path = self.state_path(file);
        let mut doc = Map::new();
        doc.insert("seq".to_string(), json!(seq));
        doc.insert(key.to_string(), Value::Array(items));
        write_json_atomic(&path, &Value::Object(doc), 0o600)?;
        self.invalidate_path(&path);
        Ok(())
    }

    #[allow(clippy::type_complexity)]
    fn load_lease_static_arp_maps(
        &self,
    ) -> (
        HashMap<String, (String, String)>,
        HashMap<String, (String, String)>,
        HashMap<String, String>,
    ) {
        let mut leases = HashMap::new();
        for l in read_dhcp_leases(&self.cfg.leases_path) {
            leases.insert(l.mac, (l.ip, l.host));
        }
        let mut statics = HashMap::new();
        for s in read_uci_static_hosts(&self.cfg.dhcp_uci_path) {
            statics.insert(s.mac, (s.ip, s.host));
        }
        let mut arp = HashMap::new();
        for a in read_arp_entries(&self.cfg.arp_path) {
            arp.insert(a.mac, a.ip);
        }
        (leases, statics, arp)
    }

    pub(crate) fn audit_block(&self, kind: &str, mac: &str, ip: Option<&str>, note: &str) {
        append_block_audit(
            &self.state_path("block-audit.log"),
            kind,
            mac,
            ip.filter(|s| !s.is_empty()).unwrap_or("-"),
            note,
        );
    }

    pub(crate) fn build_sched_public_rules(&self, rules: &[Value], now_ts: i64) -> Vec<Value> {
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let mut bound_by_sid: HashMap<String, Vec<String>> = HashMap::new();
        for grp in &groups {
            let Some(obj) = grp.as_object() else {
                continue;
            };
            let gname = obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let mut seen_s = HashSet::new();
            if let Some(sids) = obj.get("schedules").and_then(Value::as_array) {
                for sid in sids {
                    let Some(k) = id_key_from_value(Some(sid)) else {
                        continue;
                    };
                    if seen_s.insert(k.clone()) {
                        let entry = bound_by_sid.entry(k).or_default();
                        if !gname.is_empty() {
                            entry.push(gname.clone());
                        }
                    }
                }
            }
        }

        let mut out = Vec::with_capacity(rules.len());
        for rule in rules {
            let Some(obj) = rule.as_object() else {
                continue;
            };
            let mac = obj
                .get("mac")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let is_template = mac.is_none();
            let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            let active = sched_rule_active(rule, now_ts);
            let rk = id_key_from_value(obj.get("id")).unwrap_or_default();
            let bound_groups = bound_by_sid.get(&rk).cloned().unwrap_or_default();

            let mut item = Map::new();
            if let Some(id) = obj.get("id").filter(|v| !v.is_null()) {
                item.insert("id".to_string(), id.clone());
            }
            if let Some(m) = mac {
                item.insert("mac".to_string(), Value::String(m.to_string()));
            }
            if let Some(name) = obj.get("name").filter(|v| !v.is_null()) {
                item.insert("name".to_string(), name.clone());
            }
            if rule_mode(rule) == "weekly" {
                item.insert("days".to_string(), json!(rule_days(rule)));
            }
            if let Some(sv) = obj.get("start").filter(|v| !v.is_null()) {
                item.insert("start".to_string(), sv.clone());
            }
            if let Some(ev) = obj.get("stop").filter(|v| !v.is_null()) {
                item.insert("stop".to_string(), ev.clone());
            }
            item.insert("enabled".to_string(), Value::Bool(enabled));
            item.insert("active".to_string(), Value::Bool(active));
            item.insert("is_template".to_string(), Value::Bool(is_template));
            item.insert("bound_groups".to_string(), json!(bound_groups));
            insert_sched_mode_fields(&mut item, rule, now_ts);
            out.push(Value::Object(item));
        }
        out
    }

    // =========================================================================
    // Declarative Standalone `table inet zora_block` Renderer & Reconciler
    // =========================================================================

    fn render_zora_block_nft(
        &self,
    ) -> (Option<String>, usize, usize, usize, usize, usize, usize) {
        let blocked = read_json_object_fresh(&self.state_path("blocked.json"));
        let blocked_ips = read_json_object_fresh(&self.state_path("blocked_ips.json"));
        let (_, port_rules) = self.load_seq_doc_fresh("ports.json", "rules");
        let proxies = self.load_trusted_proxies_fresh();
        let inventory = if !proxies.is_empty() && (!blocked.is_empty() || !port_rules.is_empty()) {
            Some(self.load_mac_ip_inventory(Some(&blocked)))
        } else {
            None
        };

        // Collect & validate MAC entries in deterministic sorted order — defense-in-depth skips
        // any MAC that resolves to a trusted proxy IP. Carry each entry's resolved IP so
        // IdentityMode::Ip (shared AP MAC / Docker LAA) emits ONLY that single `ip saddr`.
        let mut mac_entries: BTreeMap<String, (BlockPolicy, Option<String>)> = BTreeMap::new();
        for (raw_mac, meta) in &blocked {
            let Some(mac) = normalize_mac(raw_mac) else {
                continue;
            };
            if let Some(ref inv) = inventory {
                if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                    continue;
                }
            }
            let source = meta
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("manual");
            let def_scope = if source == "curfew" || source == "schedule" {
                "wan_only"
            } else {
                "full_isolate"
            };
            let pol = normalize_policy(meta.get("policy"), def_scope);
            let entry_ip = meta
                .get("ip")
                .and_then(Value::as_str)
                .and_then(non_empty_str)
                .map(str::to_string);
            mac_entries.insert(mac, (pol, entry_ip));
        }

        // Collect & validate active port rules — defense-in-depth skips any trusted proxy MAC.
        let mut active_ports: Vec<(u64, String, &'static str, u16)> = Vec::new();
        for r in &port_rules {
            let Some(obj) = r.as_object() else {
                continue;
            };
            if obj.get("enabled").and_then(Value::as_bool) == Some(false) {
                continue;
            }
            let Some(mac) = obj.get("mac").and_then(Value::as_str).and_then(normalize_mac) else {
                continue;
            };
            if let Some(ref inv) = inventory {
                if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                    continue;
                }
            }
            let Some(proto) = parse_strict_proto(obj.get("proto")) else {
                continue;
            };
            let Some(port) = parse_strict_port(obj.get("port")) else {
                continue;
            };
            let id = val_u64_opt(obj.get("id")).unwrap_or(0);
            active_ports.push((id, mac, proto, port));
        }

        // Collect & validate IPv4/IPv6 entries — defense-in-depth skips any trusted proxy!
        // Coalesce overlapping/adjacent intervals ONLY in the derived nftables ruleset so
        // `blocked_ips.json` preserves raw per-feed provenance.
        let mut v4_ranges: Vec<(u32, u32)> = Vec::new();
        let mut v6_ranges: Vec<(u128, u128)> = Vec::new();
        for raw_ip in blocked_ips.keys() {
            let Some((norm, is_v6)) = normalize_ip_or_cidr_family(raw_ip) else {
                continue;
            };
            if is_trusted_proxy_target(&norm, &proxies) {
                continue;
            }
            if is_v6 {
                if let Some(r) = parse_v6_cidr_range(&norm) {
                    v6_ranges.push(r);
                }
            } else if let Some(r) = parse_v4_cidr_range(&norm) {
                v4_ranges.push(r);
            }
        }
        let raw_ip4_count = v4_ranges.len();
        let raw_ip6_count = v6_ranges.len();
        let v4_set = coalesce_v4_ranges(v4_ranges);
        let v6_set = coalesce_v6_ranges(v6_ranges);

        let mac_count = mac_entries.len();
        let port_count = active_ports.len();
        let ip4_count = v4_set.len();
        let ip6_count = v6_set.len();

        if mac_count == 0 && port_count == 0 && ip4_count == 0 && ip6_count == 0 {
            return (None, 0, 0, 0, 0, 0, 0);
        }

        // Sanitize LAN devices for `oifname != ...` curfew/schedule LAN management preservation
        let lan_info = self.read_lan_info();
        let mut lan_devs: Vec<String> = Vec::new();
        let mut seen_dev = HashSet::new();
        for d in &lan_info.devs {
            if is_safe_iface_name(d) && seen_dev.insert(d.clone()) {
                lan_devs.push(d.clone());
            }
        }
        if lan_devs.is_empty() {
            lan_devs.push("br-lan".to_string());
        }
        let oif_expr = if lan_devs.len() > 1 {
            let quoted: Vec<String> = lan_devs.iter().map(|d| format!("\"{d}\"")).collect();
            format!("{{ {} }}", quoted.join(", "))
        } else {
            format!("\"{}\"", lan_devs[0])
        };

        let mut lines: Vec<String> = Vec::new();
        lines.push("# Generated by zorad (zora-core) - do not edit by hand".to_string());
        lines.push(format!(
            "# Revert: rm {} && nft delete table inet zora_block",
            sanitize_nft_line_comment(&self.cfg.rule_file.display().to_string())
        ));
        lines.push(String::new());
        lines.push("table inet zora_block".to_string());
        lines.push("delete table inet zora_block".to_string());
        lines.push(String::new());
        lines.push("table inet zora_block {".to_string());
        lines.push(String::new());

        // Resolve per-device nftables match expressions via zora-device-id::emit_nft_match
        // so IdentityMode::Ip (Docker 02:42:*, shared AP MAC, IP-pinned) ALWAYS emits
        // per-family `ip saddr` / `ip6 saddr` (scoped to `specific_ip` when present) and
        // NEVER falls back to `ether saddr`.
        let resolve_matches = |mac: &str, specific_ip: Option<&str>| -> Vec<String> {
            let resolver = self
                .device_resolver
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            crate::device_id_bridge::resolve_nft_matches_for_device(&resolver, mac, specific_ip)
                .unwrap_or_default()
        };

        // Chain: user_pre_input
        lines.push("chain user_pre_input {".to_string());
        lines.push("\ttype filter hook input priority -1; policy accept;".to_string());
        for (mac, (pol, entry_ip)) in &mac_entries {
            let verdict = if pol.action == "reject" {
                "reject with icmpx type admin-prohibited"
            } else {
                "drop"
            };
            for mexpr in resolve_matches(mac, entry_ip.as_deref()) {
                match pol.scope {
                    "wan_only" => {
                        if !pol.allow_dns {
                            lines.push(format!(
                                "\t{mexpr} fib daddr type {{ local, broadcast, multicast }} meta l4proto {{ tcp, udp }} th dport 53 counter {verdict} comment \"zora:{mac}\""
                            ));
                        }
                        // Block TPROXY-hijacked WAN traffic (external unicast dst) while preserving local router/LAN services
                        lines.push(format!(
                            "\t{mexpr} fib daddr type unicast counter {verdict} comment \"zora:{mac}\""
                        ));
                    }
                    "infra_only" => {
                        if pol.allow_dhcp {
                            lines.push(format!("\t{mexpr} udp dport {{ 67, 68 }} accept"));
                            lines.push(format!(
                                "\t{mexpr} icmpv6 type {{ nd-neighbor-solicit, nd-neighbor-advert, nd-router-solicit, nd-router-advert }} accept"
                            ));
                        }
                        if pol.allow_dns {
                            lines.push(format!(
                                "\t{mexpr} fib daddr type {{ local, broadcast, multicast }} meta l4proto {{ tcp, udp }} th dport 53 accept"
                            ));
                        }
                        if pol.allow_ping {
                            lines.push(format!(
                                "\t{mexpr} fib daddr type local icmp type echo-request accept"
                            ));
                            lines.push(format!(
                                "\t{mexpr} fib daddr type local icmpv6 type echo-request accept"
                            ));
                        }
                        if !pol.allow_local_ports.is_empty() {
                            let plist = pol.allow_local_ports.replace(',', ", ");
                            lines.push(format!(
                                "\t{mexpr} fib daddr type local meta l4proto {{ tcp, udp }} th dport {{ {plist} }} accept"
                            ));
                        }
                        lines.push(format!(
                            "\t{mexpr} counter {verdict} comment \"zora:{mac}\""
                        ));
                    }
                    _ => {
                        lines.push(format!(
                            "\t{mexpr} counter {verdict} comment \"zora:{mac}\""
                        ));
                    }
                }
            }
        }
        lines.push("}".to_string());

        // Chain: user_port_forward (optional)
        if !active_ports.is_empty() {
            lines.push(String::new());
            lines.push("chain user_port_forward {".to_string());
            lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
            for (id, mac, proto, port) in &active_ports {
                for mexpr in resolve_matches(mac, None) {
                    match *proto {
                        "tcp" => lines.push(format!(
                            "\t{mexpr} tcp dport {port} counter drop comment \"zora-port:{id}\""
                        )),
                        "udp" => lines.push(format!(
                            "\t{mexpr} udp dport {port} counter drop comment \"zora-port:{id}\""
                        )),
                        _ => lines.push(format!(
                            "\t{mexpr} meta l4proto {{ tcp, udp }} th dport {port} counter drop comment \"zora-port:{id}\""
                        )),
                    }
                }
            }
            lines.push("}".to_string());
        }

        // Chain: user_pre_forward
        lines.push(String::new());
        lines.push("chain user_pre_forward {".to_string());
        lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
        for (mac, (pol, entry_ip)) in &mac_entries {
            let verdict = if pol.action == "reject" {
                "reject with icmpx type admin-prohibited"
            } else {
                "drop"
            };
            for mexpr in resolve_matches(mac, entry_ip.as_deref()) {
                if pol.scope != "full_isolate" && pol.allow_lan_fwd {
                    lines.push(format!(
                        "\t{mexpr} oifname != {oif_expr} counter {verdict} comment \"zora:{mac}\""
                    ));
                } else {
                    lines.push(format!(
                        "\t{mexpr} counter {verdict} comment \"zora:{mac}\""
                    ));
                }
            }
        }
        lines.push("}".to_string());

        // Sets & chains for blocked IPv4 / IPv6
        if !v4_set.is_empty() || !v6_set.is_empty() {
            lines.push(String::new());
            if !v4_set.is_empty() {
                let elems: Vec<&str> = v4_set.iter().map(String::as_str).collect();
                lines.push(format!(
                    "set blocked_ip4 {{\n\ttype ipv4_addr\n\tflags interval\n\tcounter\n\telements = {{ {} }}\n}}\n",
                    elems.join(", ")
                ));
            }
            if !v6_set.is_empty() {
                let elems: Vec<&str> = v6_set.iter().map(String::as_str).collect();
                lines.push(format!(
                    "set blocked_ip6 {{\n\ttype ipv6_addr\n\tflags interval\n\tcounter\n\telements = {{ {} }}\n}}\n",
                    elems.join(", ")
                ));
            }
            lines.push("chain user_ip_input {".to_string());
            lines.push("\ttype filter hook input priority -1; policy accept;".to_string());
            if !v4_set.is_empty() {
                lines.push("\tip saddr @blocked_ip4 counter drop comment \"zora-ip-in\"".to_string());
            }
            if !v6_set.is_empty() {
                lines.push(
                    "\tip6 saddr @blocked_ip6 counter drop comment \"zora-ip6-in\"".to_string(),
                );
            }
            lines.push("}".to_string());
            lines.push(String::new());
            lines.push("chain user_ip_forward {".to_string());
            lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
            if !v4_set.is_empty() {
                lines.push(
                    "\tip daddr @blocked_ip4 counter drop comment \"zora-ip-out\"".to_string(),
                );
                lines.push("\tip saddr @blocked_ip4 counter drop comment \"zora-ip-in\"".to_string());
            }
            if !v6_set.is_empty() {
                lines.push(
                    "\tip6 daddr @blocked_ip6 counter drop comment \"zora-ip6-out\"".to_string(),
                );
                lines.push(
                    "\tip6 saddr @blocked_ip6 counter drop comment \"zora-ip6-in\"".to_string(),
                );
            }
            lines.push("}".to_string());
        }

        lines.push("}".to_string());
        lines.push(String::new());

        (
            Some(lines.join("\n")),
            mac_count,
            raw_ip4_count,
            ip4_count,
            raw_ip6_count,
            ip6_count,
            port_count,
        )
    }

    /// Recompute standalone `table inet zora_block` declaratively from current JSON state,
    /// persist `self.cfg.rule_file` (`0o644`, LF), and atomically apply via `nft -f -`
    /// WITHOUT EVER invoking `fw4 reload` or touching `table inet fw4`.
    pub(crate) async fn reconcile_zora_block(&self) -> Result<Value, String> {
        let (maybe_nft, mac_count, raw_ip4_count, ip4_count, raw_ip6_count, ip6_count, port_count) =
            self.render_zora_block_nft();
        let rule_file_str = self.cfg.rule_file.to_string_lossy().into_owned();

        match maybe_nft {
            None => {
                let applied = unload_nft_table(
                    NftFamily::Inet,
                    "zora_block",
                    Some(&self.cfg.rule_file),
                    self.cfg.run_nft_selfcheck,
                    NFT_TIMEOUT_SECS,
                )
                .await?;
                self.snapshots.clear();
                Ok(json!({
                    "active": false,
                    "applied": applied,
                    "mac_count": 0,
                    "raw_ip4_count": 0,
                    "ip4_count": 0,
                    "raw_ip6_count": 0,
                    "ip6_count": 0,
                    "port_count": 0,
                    "rule_file": rule_file_str,
                }))
            }
            Some(ruleset) => {
                let applied = apply_nft_script(
                    &ruleset,
                    Some(&self.cfg.rule_file),
                    self.cfg.run_nft_selfcheck,
                    NFT_TIMEOUT_SECS,
                )
                .await?;
                self.snapshots.clear();
                if raw_ip4_count != ip4_count || raw_ip6_count != ip6_count {
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "firewall",
                        &format!(
                            "zora_block coalesced: v4={ip4_count}(raw={raw_ip4_count}) v6={ip6_count}(raw={raw_ip6_count})"
                        ),
                    );
                }
                Ok(json!({
                    "active": true,
                    "applied": applied,
                    "mac_count": mac_count,
                    "raw_ip4_count": raw_ip4_count,
                    "ip4_count": ip4_count,
                    "raw_ip6_count": raw_ip6_count,
                    "ip6_count": ip6_count,
                    "port_count": port_count,
                    "rule_file": rule_file_str,
                }))
            }
        }
    }

    // =========================================================================
    // 1. block
    // =========================================================================
    pub(crate) async fn rpc_block(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("block") {
            return json!({ "success": false, "error": e });
        }
        let raw_mac = param_str(params, "mac", "");
        let Some(mac) = normalize_mac(&raw_mac) else {
            return err_msg("invalid MAC");
        };
        if self.whitelist_has_fresh(&mac) {
            return err_msg("device is whitelisted");
        }

        let arg_ip_raw = param_str(params, "ip", "");
        let arg_ip = non_empty_str(&arg_ip_raw).map(str::to_string);
        if let Some(ref ip_s) = arg_ip {
            if normalize_ip_or_cidr(ip_s).is_none() {
                return err_msg("invalid IP address");
            }
        }
        let host_raw = param_str(params, "host", "");
        let arg_host = non_empty_str(&host_raw).map(str::to_string);
        let source_raw = param_str(params, "source", "");
        let arg_source = non_empty_str(&source_raw).map(str::to_string);

        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        let prev = state.get(&mac).cloned();

        let proxies = self.load_trusted_proxies_fresh();
        let inv = self.load_mac_ip_inventory(Some(&state));
        let lease = inv.leases.get(&mac);
        let stat = inv.statics.get(&mac);
        let neigh_ip = inv.arp.get(&mac);

        let prev_ip = prev
            .as_ref()
            .and_then(|p| p.get("ip"))
            .and_then(Value::as_str)
            .and_then(non_empty_str)
            .map(str::to_string);

        if inv.is_trusted_proxy_mac(&mac, &[arg_ip.as_deref(), prev_ip.as_deref()], &proxies) {
            return err_msg("trusted proxy cannot be blocked");
        }

        let now = now_unix_secs();
        let new_exp = param_f64_opt(params, "minutes")
            .filter(|&m| m > 0.0)
            .map(|m| now + (m.ceil().max(1.0) as u64) * 60);

        let resolved_ip = arg_ip
            .or_else(|| lease.and_then(|(ip, _)| non_empty_str(ip)).map(str::to_string))
            .or_else(|| stat.and_then(|(ip, _)| non_empty_str(ip)).map(str::to_string))
            .or(prev_ip)
            .or_else(|| neigh_ip.cloned());

        if resolved_ip
            .as_deref()
            .is_some_and(|ip| is_trusted_proxy_target(ip, &proxies))
        {
            return err_msg("trusted proxy cannot be blocked");
        }

        let final_exp = if let Some(ref p) = prev {
            let prev_exp = val_u64_opt(p.get("expires"));
            match (prev_exp, new_exp) {
                (None, _) => None,
                (Some(pe), Some(ne)) => Some(pe.max(ne)),
                (Some(_), None) => None,
            }
        } else {
            new_exp
        };

        let source = arg_source
            .or_else(|| {
                prev.as_ref()
                    .and_then(|p| p.get("source"))
                    .and_then(Value::as_str)
                    .and_then(non_empty_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "manual".to_string());
        let since = prev
            .as_ref()
            .and_then(|p| val_u64_opt(p.get("since")))
            .unwrap_or(now);
        let host = arg_host
            .or_else(|| {
                prev.as_ref()
                    .and_then(|p| p.get("host"))
                    .and_then(Value::as_str)
                    .and_then(non_empty_str)
                    .map(str::to_string)
            })
            .or_else(|| stat.and_then(|(_, h)| non_empty_str(h)).map(str::to_string))
            .or_else(|| lease.and_then(|(_, h)| non_empty_str(h)).map(str::to_string));

        let mut entry = Map::new();
        entry.insert("source".to_string(), Value::String(source.clone()));
        entry.insert("since".to_string(), json!(since));
        if let Some(exp) = final_exp {
            entry.insert("expires".to_string(), json!(exp));
        }
        if let Some(ref h) = host {
            entry.insert("host".to_string(), Value::String(h.clone()));
        }
        if let Some(ref ip) = resolved_ip {
            entry.insert("ip".to_string(), Value::String(ip.clone()));
        }
        if let Some(pol_raw) = params
            .get("policy")
            .filter(|v| !v.is_null() && v.as_str() != Some(""))
            .or_else(|| prev.as_ref().and_then(|p| p.get("policy")))
        {
            let def_sc = if source == "curfew" || source == "schedule" {
                "wan_only"
            } else {
                "full_isolate"
            };
            entry.insert(
                "policy".to_string(),
                normalize_policy(Some(pol_raw), def_sc).to_json(),
            );
        }

        let entry_val = Value::Object(entry);
        state.insert(mac.clone(), entry_val.clone());

        if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
            return err_msg(&format!("cannot write state: {e}"));
        }
        if let Some(fe) = final_exp.filter(|&fe| fe > now) {
            self.temp_ban_mono_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(format!("mac:{mac}"), self.mono_secs().saturating_add(fe - now));
        }
        self.invalidate_path(&blocked_path);

        let audit_note = if final_exp.is_some() {
            format!("{source} (temporary)")
        } else {
            source.clone()
        };
        self.audit_block("block", &mac, resolved_ip.as_deref(), &audit_note);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("blocked MAC {mac} ({audit_note})"),
        );

        if let Some(ref ip) = resolved_ip {
            if let Ok(mut resolver) = self.device_resolver.lock() {
                let _ = crate::device_id_bridge::observe_device_ip(
                    &mut resolver,
                    &mac,
                    ip,
                    std::time::Instant::now(),
                );
            }
        }
        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot write rules: {e}"));
        }

        let trusted = self.whitelist_has_fresh(&mac);
        let found = self
            .collect_devices_readonly()
            .into_iter()
            .find(|d| d.mac == mac)
            .map(|row| device_row_to_json(&row, Some(&entry_val), trusted));

        let mut resp = Map::new();
        resp.insert("mac".to_string(), Value::String(mac));
        if let Some(dev) = found {
            resp.insert("device".to_string(), dev);
        }
        ok_obj(resp)
    }

    // =========================================================================
    // 2. unblock
    // =========================================================================
    pub(crate) async fn rpc_unblock(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("unblock") {
            return json!({ "success": false, "error": e });
        }
        let raw_mac = param_str(params, "mac", "");
        let Some(mac) = normalize_mac(&raw_mac) else {
            return err_msg("invalid MAC");
        };

        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        let Some(old) = state.remove(&mac) else {
            return err_msg("not blocked");
        };
        let old_ip = old.get("ip").and_then(Value::as_str).map(str::to_string);

        if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
            return err_msg(&format!("cannot write state: {e}"));
        }
        self.temp_ban_mono_until
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&format!("mac:{mac}"));
        self.invalidate_path(&blocked_path);

        self.audit_block("unblock", &mac, old_ip.as_deref(), "manual");
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("unblocked MAC {mac}"),
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 3. unblock_all
    // =========================================================================
    pub(crate) async fn rpc_unblock_all(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("unblock_all") {
            return json!({ "success": false, "error": e });
        }
        let blocked_path = self.state_path("blocked.json");
        if !is_confirmed(params) {
            let n = read_json_object_fresh(&blocked_path).len();
            return err_msg(&format!(
                "refusing to unblock {n} device(s) without confirmation; pass {{\"confirm\":\"yes\"}}"
            ));
        }

        if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(Map::new()), 0o600) {
            return err_msg(&format!("cannot write state: {e}"));
        }
        self.temp_ban_mono_until
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|k, _| !k.starts_with("mac:"));
        self.invalidate_path(&blocked_path);

        self.audit_block("unblock_all", "-", None, "confirmed");
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            "unblocked all MAC devices",
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 4. expire
    // =========================================================================
    pub(crate) async fn rpc_expire(&self) -> Value {
        if let Err(e) = self.ensure_writable("expire") {
            return json!({ "success": false, "error": e });
        }
        self.expire_at_with_mono(now_unix_secs(), self.mono_secs()).await
    }

    #[cfg(test)]
    async fn expire_at(&self, now: u64) -> Value {
        self.expire_at_with_mono(now, now).await
    }

    pub(crate) async fn expire_at_with_mono(&self, now: u64, mono_now: u64) -> Value {
        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        let mut removed_macs: Vec<String> = Vec::new();
        let mut reanchored_macs = false;
        for (mac, meta) in state.iter_mut() {
            if val_u64_opt(meta.get("expires")).is_some_and(|exp| exp <= now) {
                let key = format!("mac:{mac}");
                let mono_until = self
                    .temp_ban_mono_until
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&key)
                    .copied()
                    .unwrap_or(0);
                if mono_until > 0 && mono_now < mono_until {
                    // Wall clock jumped forward (e.g. NTP +56y); re-anchor `expires`
                    // to remaining monotonic duration instead of expiring prematurely.
                    let rem = mono_until - mono_now;
                    if let Some(obj) = meta.as_object_mut() {
                        obj.insert("expires".to_string(), json!(now.saturating_add(rem)));
                        reanchored_macs = true;
                    }
                } else {
                    removed_macs.push(mac.clone());
                }
            }
        }
        removed_macs.sort();
        for mac in &removed_macs {
            let ip = state
                .get(mac)
                .and_then(|m| m.get("ip"))
                .and_then(Value::as_str)
                .map(str::to_string);
            state.remove(mac);
            self.temp_ban_mono_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&format!("mac:{mac}"));
            self.audit_block("unblock", mac, ip.as_deref(), "expired");
        }
        if !removed_macs.is_empty() || reanchored_macs {
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.invalidate_path(&blocked_path);
        }

        let ip_path = self.state_path("blocked_ips.json");
        let mut ips = read_json_object_fresh(&ip_path);
        let mut removed_ips: Vec<String> = Vec::new();
        let mut reanchored_ips = false;
        for (ip, meta) in ips.iter_mut() {
            if val_u64_opt(meta.get("expires")).is_some_and(|exp| exp <= now) {
                let key = format!("ip:{ip}");
                let mono_until = self
                    .temp_ban_mono_until
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&key)
                    .copied()
                    .unwrap_or(0);
                if mono_until > 0 && mono_now < mono_until {
                    let rem = mono_until - mono_now;
                    if let Some(obj) = meta.as_object_mut() {
                        obj.insert("expires".to_string(), json!(now.saturating_add(rem)));
                        reanchored_ips = true;
                    }
                } else {
                    removed_ips.push(ip.clone());
                }
            }
        }
        removed_ips.sort();
        for ip in &removed_ips {
            ips.remove(ip);
            self.temp_ban_mono_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&format!("ip:{ip}"));
            self.audit_block("unblock", "-", Some(ip), "ip expired");
        }
        if !removed_ips.is_empty() || reanchored_ips {
            if let Err(e) = write_json_atomic(&ip_path, &Value::Object(ips), 0o600) {
                return err_msg(&format!("cannot write ip state: {e}"));
            }
            self.invalidate_path(&ip_path);
        }

        if !removed_macs.is_empty() || !removed_ips.is_empty() {
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "firewall",
                &format!(
                    "expired {} MAC(s) and {} IP(s)",
                    removed_macs.len(),
                    removed_ips.len()
                ),
            );
            if let Err(e) = self.reconcile_zora_block().await {
                return err_msg(&format!("cannot reconcile rules: {e}"));
            }
        }

        // Prune any elapsed monotonic ban deadlines so `temp_ban_mono_until` never grows unbounded.
        self.temp_ban_mono_until
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|_, &mut until| until > mono_now);

        let mut expired = removed_macs;
        expired.extend(removed_ips.iter().cloned());

        json!({
            "success": true,
            "running": true,
            "expired": expired,
            "expired_ips": removed_ips,
        })
    }

    // =========================================================================
    // 5. panic
    // =========================================================================
    pub(crate) async fn rpc_panic(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("panic") {
            return json!({ "success": false, "error": e });
        }
        let on = if params.get("on_").is_some() {
            param_bool(params, "on_", false)
        } else {
            param_bool(params, "on", false)
        };

        let now = now_unix_secs();
        let trusted: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
        let proxies = self.load_trusted_proxies_fresh();
        let panic_path = self.state_path("panic.json");
        let mut panic_doc = read_json_object_fresh(&panic_path);
        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        let mut changed = false;

        if on {
            let inv = self.load_mac_ip_inventory(Some(&state));
            let known = read_json_object_fresh(&self.state_path("known_devices.json"));
            let aliases = read_json_object_fresh(&self.state_path("aliases.json"));

            let mut sorted_arp: Vec<(String, String)> = inv
                .arp
                .iter()
                .map(|(m, ip)| (m.clone(), ip.clone()))
                .collect();
            sorted_arp.sort_by(|a, b| a.0.cmp(&b.0));

            for (mac, nip) in sorted_arp {
                let alias_target = aliases.get(&mac).and_then(|v| {
                    v.as_str()
                        .or_else(|| v.get("into").and_then(Value::as_str))
                        .and_then(normalize_mac)
                });
                let check_mac = alias_target.unwrap_or_else(|| mac.clone());

                let cand_ip = inv
                    .leases
                    .get(&check_mac)
                    .and_then(|(ip, _)| non_empty_str(ip))
                    .or_else(|| inv.statics.get(&check_mac).and_then(|(ip, _)| non_empty_str(ip)))
                    .or_else(|| inv.leases.get(&mac).and_then(|(ip, _)| non_empty_str(ip)))
                    .or_else(|| inv.statics.get(&mac).and_then(|(ip, _)| non_empty_str(ip)))
                    .unwrap_or(nip.as_str())
                    .to_string();

                let is_known = known.contains_key(&mac) || known.contains_key(&check_mac);
                let is_trusted = trusted.contains(&mac) || trusted.contains(&check_mac);
                let is_proxy = inv.is_trusted_proxy_mac(
                    &mac,
                    &[Some(nip.as_str()), Some(cand_ip.as_str())],
                    &proxies,
                ) || inv.is_trusted_proxy_mac(&check_mac, &[], &proxies);

                if !is_known
                    && !is_trusted
                    && !is_proxy
                    && !state.contains_key(&mac)
                    && !state.contains_key(&check_mac)
                {
                    let host = inv
                        .statics
                        .get(&check_mac)
                        .and_then(|(_, h)| non_empty_str(h))
                        .or_else(|| inv.leases.get(&check_mac).and_then(|(_, h)| non_empty_str(h)))
                        .or_else(|| inv.statics.get(&mac).and_then(|(_, h)| non_empty_str(h)))
                        .or_else(|| inv.leases.get(&mac).and_then(|(_, h)| non_empty_str(h)))
                        .map(str::to_string);

                    let mut entry = Map::new();
                    entry.insert("since".to_string(), json!(now));
                    entry.insert("source".to_string(), Value::String("panic".to_string()));
                    if !cand_ip.is_empty() {
                        entry.insert("ip".to_string(), Value::String(cand_ip.clone()));
                    }
                    if let Some(h) = host {
                        entry.insert("host".to_string(), Value::String(h));
                    }
                    state.insert(check_mac.clone(), Value::Object(entry));
                    self.audit_block("block", &check_mac, non_empty_str(&cand_ip), "panic");
                    changed = true;
                }
            }
            panic_doc.insert("on".to_string(), Value::Bool(true));
            if panic_doc.get("since").and_then(|v| v.as_u64()).is_none() {
                panic_doc.insert("since".to_string(), json!(now));
            }
            self.audit_block("panic", "-", None, "on");
        } else {
            let panic_macs: Vec<String> = state
                .iter()
                .filter(|(_, meta)| meta.get("source").and_then(Value::as_str) == Some("panic"))
                .map(|(m, _)| m.clone())
                .collect();
            for mac in panic_macs {
                let ip = state
                    .get(&mac)
                    .and_then(|m| m.get("ip"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                state.remove(&mac);
                self.audit_block("unblock", &mac, ip.as_deref(), "panic off");
                changed = true;
            }
            panic_doc.insert("on".to_string(), Value::Bool(false));
            panic_doc.remove("since");
            self.audit_block("panic", "-", None, "off");
        }

        let panic_count = state
            .values()
            .filter(|meta| meta.get("source").and_then(Value::as_str) == Some("panic"))
            .count();

        if changed {
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.invalidate_path(&blocked_path);
        }
        if let Err(e) = write_json_atomic(&panic_path, &Value::Object(panic_doc), 0o600) {
            return err_msg(&format!("cannot write panic state: {e}"));
        }
        self.invalidate_path(&panic_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("panic mode {} (blocked={panic_count})", if on { "on" } else { "off" }),
        );

        if changed {
            if let Err(e) = self.reconcile_zora_block().await {
                return err_msg(&format!("cannot reconcile rules: {e}"));
            }
        }

        json!({
            "success": true,
            "running": true,
            "on": on,
            "blocked": panic_count,
        })
    }

    // =========================================================================
    // 6. wladd
    // =========================================================================
    pub(crate) async fn rpc_wladd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wladd") {
            return json!({ "success": false, "error": e });
        }
        let raw_mac = param_str(params, "mac", "");
        let Some(mac) = normalize_mac(&raw_mac) else {
            return err_msg("invalid MAC");
        };

        let wl_path = self.state_path("whitelist.json");
        let mut macs = self.load_whitelist_macs_fresh();
        if !macs.iter().any(|m| m == &mac) {
            macs.push(mac.clone());
        }
        let count = macs.len();
        if let Err(e) = write_json_atomic(&wl_path, &json!({ "macs": macs }), 0o600) {
            return err_msg(&format!("cannot write whitelist: {e}"));
        }
        self.invalidate_path(&wl_path);

        // Clear any active block for this newly whitelisted MAC (matches v3 IDX.clear_device_block).
        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        if let Some(prev) = state.remove(&mac) {
            let prev_ip = prev.get("ip").and_then(Value::as_str).map(str::to_string);
            let prev_src = prev
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("manual");
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.invalidate_path(&blocked_path);
            self.audit_block(
                "unblock",
                &mac,
                prev_ip.as_deref(),
                &format!("allowed by user ({prev_src})"),
            );
            if let Err(e) = self.reconcile_zora_block().await {
                return err_msg(&format!("cannot reconcile rules: {e}"));
            }
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("whitelisted MAC {mac}"),
        );

        let mut resp = Map::new();
        resp.insert("count".to_string(), json!(count));
        ok_obj(resp)
    }

    // =========================================================================
    // 7. wldel
    // =========================================================================
    pub(crate) async fn rpc_wldel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wldel") {
            return json!({ "success": false, "error": e });
        }
        let raw_mac = param_str(params, "mac", "");
        let Some(mac) = normalize_mac(&raw_mac) else {
            return err_msg("invalid MAC");
        };

        let wl_path = self.state_path("whitelist.json");
        let keep: Vec<String> = self
            .load_whitelist_macs_fresh()
            .into_iter()
            .filter(|m| m != &mac)
            .collect();
        let count = keep.len();
        if let Err(e) = write_json_atomic(&wl_path, &json!({ "macs": keep }), 0o600) {
            return err_msg(&format!("cannot write whitelist: {e}"));
        }
        self.invalidate_path(&wl_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("removed MAC {mac} from whitelist"),
        );

        let mut resp = Map::new();
        resp.insert("count".to_string(), json!(count));
        ok_obj(resp)
    }

    // =========================================================================
    // 8. groupadd
    // =========================================================================
    pub(crate) async fn rpc_groupadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("groupadd") {
            return json!({ "success": false, "error": e });
        }
        let name = param_str(params, "name", "").trim().to_string();
        if name.is_empty() {
            return err_msg("name required");
        }

        let (mut seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        seq += 1;
        let macs = split_macs_value(params.get("macs"));
        let schedules = norm_sched_ids(params.get("schedules"));
        let policy = normalize_policy(params.get("policy"), "wan_only").to_json();

        let has_sched_and_macs = !schedules.is_empty() && !macs.is_empty();
        groups.push(json!({
            "id": seq,
            "name": name,
            "macs": macs,
            "schedules": schedules,
            "policy": policy,
        }));

        if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
            return err_msg(&format!("cannot write groups: {e}"));
        }

        if has_sched_and_macs {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
        }

        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(seq));
        resp.insert("schedules".to_string(), json!(schedules));
        resp.insert("policy".to_string(), policy);
        ok_obj(resp)
    }

    // =========================================================================
    // 9. groupdel
    // =========================================================================
    pub(crate) async fn rpc_groupdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("groupdel") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such group");
        };

        let (seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let Some(pos) = groups
            .iter()
            .position(|g| id_key_from_value(g.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such group");
        };

        let removed = groups.remove(pos);
        let had_sched = removed
            .get("schedules")
            .and_then(Value::as_array)
            .map(|a| !a.is_empty())
            .unwrap_or(false);

        if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
            return err_msg(&format!("cannot write groups: {e}"));
        }
        if had_sched {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 10. groupset
    // =========================================================================
    pub(crate) async fn rpc_groupset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("groupset") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such group");
        };

        let (seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let Some(pos) = groups
            .iter()
            .position(|g| id_key_from_value(g.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such group");
        };

        let Some(grp) = groups[pos].as_object_mut() else {
            return err_msg("no such group");
        };

        if let Some(name_v) = params.get("name").filter(|v| !v.is_null()) {
            let nm = match name_v {
                Value::String(s) => s.trim().to_string(),
                other => other.to_string().trim().to_string(),
            };
            if !nm.is_empty() {
                grp.insert("name".to_string(), Value::String(nm));
            }
        }

        let old_macs = split_macs_value(grp.get("macs"));
        let (final_macs, macs_changed) = if let Some(m_raw) = params.get("macs").filter(|v| !v.is_null())
        {
            let nm = split_macs_value(Some(m_raw));
            let ch = old_macs != nm;
            (nm, ch)
        } else {
            (old_macs, false)
        };
        grp.insert("macs".to_string(), json!(final_macs));

        let old_sched = norm_sched_ids(grp.get("schedules"));
        let (final_sched, sched_changed) =
            if let Some(s_raw) = params.get("schedules").filter(|v| !v.is_null()) {
                let ns = norm_sched_ids(Some(s_raw));
                let ch = old_sched != ns;
                (ns, ch)
            } else {
                (old_sched, false)
            };
        grp.insert("schedules".to_string(), json!(final_sched));

        let old_pol = normalize_policy(grp.get("policy"), "wan_only");
        let (final_pol, pol_changed) = match params.get("policy") {
            Some(v) if !v.is_null() && v.as_str() != Some("") => {
                let np = normalize_policy(Some(v), "wan_only");
                let ch = old_pol != np;
                (np, ch)
            }
            _ => (old_pol, false),
        };
        let final_pol_json = final_pol.to_json();
        grp.insert("policy".to_string(), final_pol_json.clone());

        let grp_id = grp.get("id").cloned().unwrap_or_else(|| json!(target_id));
        let grp_name = grp
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
            return err_msg(&format!("cannot write groups: {e}"));
        }

        // Propagate policy updates to active curfew blocks for members of this group.
        if pol_changed && !final_macs.is_empty() {
            let blocked_path = self.state_path("blocked.json");
            let mut state = read_json_object_fresh(&blocked_path);
            let mut curfew_sync = false;
            for mac in &final_macs {
                if let Some(entry) = state.get_mut(mac).and_then(Value::as_object_mut) {
                    if entry.get("source").and_then(Value::as_str) == Some("curfew") {
                        entry.insert("policy".to_string(), final_pol_json.clone());
                        curfew_sync = true;
                    }
                }
            }
            if curfew_sync {
                if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                    return err_msg(&format!("cannot write state: {e}"));
                }
                self.invalidate_path(&blocked_path);
                if let Err(e) = self.reconcile_zora_block().await {
                    return err_msg(&format!("cannot reconcile rules: {e}"));
                }
            }
        }

        if sched_changed || ((macs_changed || pol_changed) && !final_sched.is_empty()) {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
        }

        let mut resp = Map::new();
        resp.insert("id".to_string(), grp_id);
        resp.insert("name".to_string(), Value::String(grp_name));
        resp.insert("count".to_string(), json!(final_macs.len()));
        resp.insert("schedules".to_string(), json!(final_sched));
        resp.insert("policy".to_string(), final_pol_json);
        ok_obj(resp)
    }

    // =========================================================================
    // 11. curfew
    // =========================================================================
    pub(crate) async fn rpc_curfew(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("curfew") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such group");
        };

        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let Some(grp) = groups
            .into_iter()
            .find(|g| id_key_from_value(g.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such group");
        };

        let now = now_unix_secs();
        let mins_opt = param_f64_opt(params, "minutes").filter(|&m| m >= 0.0);
        let mins: f64 = match mins_opt {
            Some(m) => m,
            None => {
                let (_, _, _, hour, min, _, _) = local_ymd_hms_wday(now as i64);
                let now_m = hour * 60 + min;
                let target = 8 * 60;
                let diff = if target > now_m {
                    target - now_m
                } else {
                    24 * 60 - now_m + target
                };
                diff.max(5) as f64
            }
        };
        let permanent = mins == 0.0;
        let exp = if mins > 0.0 {
            Some(now + (mins.ceil().max(1.0) as u64) * 60)
        } else {
            None
        };

        let trusted: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
        let proxies = self.load_trusted_proxies_fresh();
        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        let inv = self.load_mac_ip_inventory(Some(&state));

        let grp_macs = split_macs_value(grp.get("macs"));
        let mut targets: Vec<(String, Option<String>, Option<String>)> = Vec::new();
        let mut skipped_proxy = 0usize;
        for mac in grp_macs {
            if trusted.contains(&mac) {
                continue;
            }
            if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                skipped_proxy += 1;
                continue;
            }
            let lease = inv.leases.get(&mac);
            let stat = inv.statics.get(&mac);
            let dev = inv.dev_by_mac.get(&mac);
            let arp_ip = inv.arp.get(&mac);
            let ip = lease
                .and_then(|(ip, _)| non_empty_str(ip))
                .or_else(|| stat.and_then(|(ip, _)| non_empty_str(ip)))
                .or_else(|| dev.and_then(|d| non_empty_str(&d.ip)))
                .or_else(|| arp_ip.and_then(|ip| non_empty_str(ip)))
                .map(str::to_string);
            let host = stat
                .and_then(|(_, h)| non_empty_str(h))
                .or_else(|| lease.and_then(|(_, h)| non_empty_str(h)))
                .or_else(|| dev.and_then(|d| non_empty_str(&d.host)))
                .map(str::to_string);
            targets.push((mac, ip, host));
        }

        if targets.is_empty() {
            if skipped_proxy > 0 {
                return err_msg("trusted proxy cannot be blocked");
            }
            let mut resp = Map::new();
            resp.insert("blocked".to_string(), json!(0));
            resp.insert("minutes".to_string(), json!(mins as u64));
            resp.insert("permanent".to_string(), Value::Bool(permanent));
            return ok_obj(resp);
        }

        let grp_pol = normalize_policy(grp.get("policy"), "wan_only").to_json();
        let mut audited: Vec<(String, Option<String>, bool)> = Vec::new();
        let mut kept_perm = 0usize;

        for (mac, cand_ip, cand_host) in targets {
            let prev = state.get(&mac).cloned();
            let prev_ip = prev
                .as_ref()
                .and_then(|p| p.get("ip"))
                .and_then(Value::as_str)
                .and_then(non_empty_str)
                .map(str::to_string);
            if inv.is_trusted_proxy_mac(&mac, &[cand_ip.as_deref(), prev_ip.as_deref()], &proxies) {
                continue;
            }
            let ip = cand_ip.or(prev_ip);
            let prev_is_perm_manual = prev.as_ref().is_some_and(|p| {
                p.get("source").and_then(Value::as_str) == Some("manual")
                    && val_u64_opt(p.get("expires")).is_none()
            });
            if prev_is_perm_manual && exp.is_some() {
                kept_perm += 1;
                continue;
            }
            let host = prev
                .as_ref()
                .and_then(|p| p.get("host"))
                .and_then(Value::as_str)
                .and_then(non_empty_str)
                .map(str::to_string)
                .or(cand_host);
            let since = prev
                .as_ref()
                .and_then(|p| val_u64_opt(p.get("since")))
                .unwrap_or(now);

            let mut entry = Map::new();
            entry.insert("source".to_string(), Value::String("curfew".to_string()));
            entry.insert("since".to_string(), json!(since));
            if let Some(e) = exp {
                entry.insert("expires".to_string(), json!(e));
            }
            if let Some(h) = host {
                entry.insert("host".to_string(), Value::String(h));
            }
            if let Some(ref addr) = ip {
                entry.insert("ip".to_string(), Value::String(addr.clone()));
            }
            entry.insert("policy".to_string(), grp_pol.clone());
            state.insert(mac.clone(), Value::Object(entry));
            audited.push((mac, ip, exp.is_some()));
        }

        if !audited.is_empty() {
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.invalidate_path(&blocked_path);
            for (mac, ip, temp) in &audited {
                let note = if *temp {
                    "curfew (temporary)"
                } else {
                    "curfew"
                };
                self.audit_block("block", mac, ip.as_deref(), note);
            }
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "firewall",
                &format!("applied curfew to {} device(s) in group {target_id}", audited.len()),
            );
            if let Err(e) = self.reconcile_zora_block().await {
                return err_msg(&format!("cannot write rules: {e}"));
            }
        }

        let mut resp = Map::new();
        resp.insert("blocked".to_string(), json!(audited.len() + kept_perm));
        resp.insert("minutes".to_string(), json!(mins as u64));
        resp.insert("permanent".to_string(), Value::Bool(permanent));
        ok_obj(resp)
    }

    // =========================================================================
    // 12. ipadd
    // =========================================================================
    pub(crate) async fn rpc_ipadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("ipadd") {
            return json!({ "success": false, "error": e });
        }
        let raw_ip = param_str(params, "ip", "");
        let Some(norm) = normalize_ip_or_cidr(&raw_ip) else {
            return err_msg("invalid IP address or CIDR");
        };

        // NON-NEGOTIABLE REDLINE: never block any trusted proxy IP or CIDR overlapping a proxy.
        if self.is_trusted_proxy_fresh(&norm) {
            return err_msg(
                "refusing to block a trusted proxy: it would cut every service behind it",
            );
        }

        let now = now_unix_secs();
        let exp = param_f64_opt(params, "minutes")
            .filter(|&m| m > 0.0)
            .map(|m| now + (m.ceil().max(1.0) as u64) * 60);
        let note_raw = param_str(params, "note", "");
        let note = non_empty_str(&note_raw).map(str::to_string);
        let src_raw = param_str(params, "source", "");
        let source = non_empty_str(&src_raw).unwrap_or("manual").to_string();
        let ev_raw = param_str(params, "evidence", "");
        let evidence = non_empty_str(&ev_raw).map(str::to_string);

        let ip_path = self.state_path("blocked_ips.json");
        let mut ips = read_json_object_fresh(&ip_path);

        if let Some(prev) = ips.get_mut(&norm) {
            let prev_exp = val_u64_opt(prev.get("expires"));
            if prev_exp.is_none() {
                let mut resp = Map::new();
                resp.insert("ip".to_string(), Value::String(norm));
                resp.insert("expires".to_string(), Value::Null);
                resp.insert("duplicate".to_string(), Value::Bool(true));
                return ok_obj(resp);
            }
            let final_exp = match (prev_exp, exp) {
                (Some(pe), Some(ne)) => Some(pe.max(ne)),
                (_, None) => None,
                (None, _) => None,
            };
            if let Some(obj) = prev.as_object_mut() {
                match final_exp {
                    Some(fe) => {
                        obj.insert("expires".to_string(), json!(fe));
                    }
                    None => {
                        obj.remove("expires");
                    }
                }
            }
            if let Err(e) = write_json_atomic(&ip_path, &Value::Object(ips), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.invalidate_path(&ip_path);
            let mut resp = Map::new();
            resp.insert("ip".to_string(), Value::String(norm));
            resp.insert(
                "expires".to_string(),
                final_exp.map(|e| json!(e)).unwrap_or(Value::Null),
            );
            resp.insert("updated".to_string(), Value::Bool(true));
            return ok_obj(resp);
        }

        let mut entry = Map::new();
        entry.insert("since".to_string(), json!(now));
        entry.insert("source".to_string(), Value::String(source.clone()));
        if let Some(n) = note {
            entry.insert("note".to_string(), Value::String(n));
        }
        if let Some(ev) = evidence {
            entry.insert("evidence".to_string(), Value::String(ev));
        }
        if let Some(e) = exp {
            entry.insert("expires".to_string(), json!(e));
        }
        ips.insert(norm.clone(), Value::Object(entry));

        if let Some(e) = exp.filter(|&e| e > now) {
            self.temp_ban_mono_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(format!("ip:{norm}"), self.mono_secs().saturating_add(e - now));
        }
        if let Err(e) = write_json_atomic(&ip_path, &Value::Object(ips), 0o600) {
            return err_msg(&format!("cannot write state: {e}"));
        }
        self.invalidate_path(&ip_path);

        self.audit_block("ipadd", "-", Some(&norm), &source);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("blocked IP/CIDR {norm} (source={source})"),
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        let mut resp = Map::new();
        resp.insert("ip".to_string(), Value::String(norm));
        if let Some(e) = exp {
            resp.insert("expires".to_string(), json!(e));
        }
        ok_obj(resp)
    }

    // =========================================================================
    // 13. ipdel
    // =========================================================================
    pub(crate) async fn rpc_ipdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("ipdel") {
            return json!({ "success": false, "error": e });
        }
        let raw_ip = param_str(params, "ip", "");
        let Some(norm) = normalize_ip_or_cidr(&raw_ip) else {
            return err_msg("invalid IP address or CIDR");
        };

        let ip_path = self.state_path("blocked_ips.json");
        let mut ips = read_json_object_fresh(&ip_path);
        if ips.remove(&norm).is_none() {
            return err_msg("not blocked");
        }

        if let Err(e) = write_json_atomic(&ip_path, &Value::Object(ips), 0o600) {
            return err_msg(&format!("cannot write state: {e}"));
        }
        self.temp_ban_mono_until
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&format!("ip:{norm}"));
        self.invalidate_path(&ip_path);

        // Clear matching auto-ban scan history for this IP (1:1 v3 parity).
        let scan_path = self.state_path("scan.json");
        if scan_path.exists() {
            let mut sc = read_json_object_fresh(&scan_path);
            let mut sc_dirty = false;
            if let Some(hits) = sc.get_mut("hits").and_then(Value::as_object_mut) {
                if hits.remove(&norm).is_some() {
                    sc_dirty = true;
                }
            }
            if let Some(counted) = sc.get_mut("counted").and_then(Value::as_object_mut) {
                let prefix = format!("{norm}@");
                let before = counted.len();
                counted.retain(|k, _| !k.starts_with(&prefix));
                if counted.len() != before {
                    sc_dirty = true;
                }
            }
            if sc_dirty {
                let _ = write_json_atomic(&scan_path, &Value::Object(sc), 0o600);
                self.invalidate_path(&scan_path);
            }
        }

        self.audit_block("ipdel", "-", Some(&norm), "manual");
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("unblocked IP/CIDR {norm}"),
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 14. ipflush
    // =========================================================================
    pub(crate) async fn rpc_ipflush(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("ipflush") {
            return json!({ "success": false, "error": e });
        }
        let ip_path = self.state_path("blocked_ips.json");
        if !is_confirmed(params) {
            let n = read_json_object_fresh(&ip_path).len();
            return err_msg(&format!(
                "refusing to flush {n} blocked address(es) without confirmation; pass {{\"confirm\":\"yes\"}}"
            ));
        }

        if let Err(e) = write_json_atomic(&ip_path, &Value::Object(Map::new()), 0o600) {
            return err_msg(&format!("cannot write state: {e}"));
        }
        self.temp_ban_mono_until
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|k, _| !k.starts_with("ip:"));
        self.invalidate_path(&ip_path);

        self.audit_block("ipflush", "-", None, "confirmed");
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            "flushed all blocked IPs",
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 15. schedadd
    // =========================================================================
    pub(crate) async fn rpc_schedadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("schedadd") {
            return json!({ "success": false, "error": e });
        }
        let raw_mac: String = param_str(params, "mac", "")
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        let mac = if raw_mac.is_empty() {
            None
        } else {
            let Some(nm) = normalize_mac(&raw_mac) else {
                return err_msg("invalid MAC");
            };
            Some(nm)
        };

        let parsed = match parse_schedule_params(params) {
            Ok(p) => p,
            Err(e) => return err_msg(&e),
        };

        let (mut seq, mut rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        seq += 1;

        let name_raw = param_str(params, "name", "").trim().to_string();
        let host = if !name_raw.is_empty() {
            Some(name_raw)
        } else if let Some(ref m) = mac {
            let (leases, statics, _) = self.load_lease_static_arp_maps();
            statics
                .get(m)
                .and_then(|(_, h)| non_empty_str(h))
                .or_else(|| leases.get(m).and_then(|(_, h)| non_empty_str(h)))
                .map(str::to_string)
        } else {
            Some(default_schedule_name(&parsed))
        };

        let mut rule = Map::new();
        rule.insert("id".to_string(), json!(seq));
        if let Some(m) = mac {
            rule.insert("mac".to_string(), Value::String(m));
        }
        if let Some(h) = host {
            rule.insert("name".to_string(), Value::String(h));
        }
        rule.insert("enabled".to_string(), Value::Bool(true));
        apply_schedule_fields(&mut rule, &parsed);

        rules.push(Value::Object(rule));
        if let Err(e) = self.save_seq_doc("schedule.json", "rules", seq, rules.clone()) {
            return err_msg(&format!("cannot write schedule: {e}"));
        }

        let now = now_unix_secs() as i64;
        let _ = self.schedeval_at(now).await;
        let pub_rules = self.build_sched_public_rules(&rules, now);
        let pub_rule = pub_rules.last().cloned().unwrap_or(Value::Null);

        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(seq));
        resp.insert("rule".to_string(), pub_rule);
        resp.insert("rules".to_string(), Value::Array(pub_rules));
        ok_obj(resp)
    }

    // =========================================================================
    // 16. scheddel
    // =========================================================================
    pub(crate) async fn rpc_scheddel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("scheddel") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such rule");
        };

        let (seq, mut rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        let Some(pos) = rules
            .iter()
            .position(|r| id_key_from_value(r.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such rule");
        };

        let removed = rules.remove(pos);
        let del_id = id_key_from_value(removed.get("id")).unwrap_or(target_id);
        if let Err(e) = self.save_seq_doc("schedule.json", "rules", seq, rules.clone()) {
            return err_msg(&format!("cannot write schedule: {e}"));
        }

        // Remove dangling schedule references from groups.json (1:1 v3 parity).
        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let mut g_changed = false;
        for grp in &mut groups {
            if let Some(sids) = grp.get_mut("schedules").and_then(Value::as_array_mut) {
                let before = sids.len();
                sids.retain(|sid| id_key_from_value(Some(sid)).as_deref() != Some(del_id.as_str()));
                if sids.len() != before {
                    g_changed = true;
                }
            }
        }
        if g_changed {
            let _ = self.save_seq_doc("groups.json", "groups", gseq, groups);
        }

        let now = now_unix_secs() as i64;
        let _ = self.schedeval_at(now).await;
        let pub_rules = self.build_sched_public_rules(&rules, now);

        let mut resp = Map::new();
        resp.insert("rules".to_string(), Value::Array(pub_rules));
        ok_obj(resp)
    }

    // =========================================================================
    // 17. schedset
    // =========================================================================
    pub(crate) async fn rpc_schedset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("schedset") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such rule");
        };

        let (seq, mut rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        let Some(pos) = rules
            .iter()
            .position(|r| id_key_from_value(r.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such rule");
        };

        let parsed = match parse_schedule_params(params) {
            Ok(p) => p,
            Err(e) => return err_msg(&e),
        };

        let Some(r) = rules[pos].as_object_mut() else {
            return err_msg("no such rule");
        };
        let nm = param_str(params, "name", "").trim().to_string();
        let is_tpl = r
            .get("mac")
            .and_then(Value::as_str)
            .map(|s| s.is_empty())
            .unwrap_or(true);
        if !nm.is_empty() {
            r.insert("name".to_string(), Value::String(nm));
        } else if is_tpl {
            r.insert(
                "name".to_string(),
                Value::String(default_schedule_name(&parsed)),
            );
        }
        apply_schedule_fields(r, &parsed);
        r.insert("enabled".to_string(), Value::Bool(true));

        let r_id = r.get("id").cloned().unwrap_or_else(|| json!(target_id));
        let r_id_key = id_key_from_value(Some(&r_id)).unwrap_or(target_id);

        if let Err(e) = self.save_seq_doc("schedule.json", "rules", seq, rules.clone()) {
            return err_msg(&format!("cannot write schedule: {e}"));
        }

        let now = now_unix_secs() as i64;
        let _ = self.schedeval_at(now).await;
        let pub_rules = self.build_sched_public_rules(&rules, now);
        let pub_rule = pub_rules
            .iter()
            .find(|pr| id_key_from_value(pr.get("id")).as_deref() == Some(r_id_key.as_str()))
            .cloned()
            .unwrap_or(Value::Null);

        let mut resp = Map::new();
        resp.insert("id".to_string(), r_id);
        resp.insert("rule".to_string(), pub_rule);
        resp.insert("rules".to_string(), Value::Array(pub_rules));
        ok_obj(resp)
    }

    // =========================================================================
    // 18. schedtoggle
    // =========================================================================
    pub(crate) async fn rpc_schedtoggle(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("schedtoggle") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such rule");
        };

        let (seq, mut rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        let Some(pos) = rules
            .iter()
            .position(|r| id_key_from_value(r.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such rule");
        };

        let enabled = param_bool(params, "enabled", false);
        if let Some(r) = rules[pos].as_object_mut() {
            r.insert("enabled".to_string(), Value::Bool(enabled));
        }

        if let Err(e) = self.save_seq_doc("schedule.json", "rules", seq, rules.clone()) {
            return err_msg(&format!("cannot write schedule: {e}"));
        }

        let now = now_unix_secs() as i64;
        let _ = self.schedeval_at(now).await;
        let pub_rules = self.build_sched_public_rules(&rules, now);

        let mut resp = Map::new();
        resp.insert("rules".to_string(), Value::Array(pub_rules));
        ok_obj(resp)
    }

    // =========================================================================
    // 19. schedeval
    // =========================================================================
    pub(crate) async fn rpc_schedeval(&self) -> Value {
        if let Err(e) = self.ensure_writable("schedeval") {
            return json!({ "success": false, "error": e });
        }
        self.schedeval_at(now_unix_secs() as i64).await
    }

    async fn schedeval_at(&self, now_ts: i64) -> Value {
        let (_, rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");

        let mut active_by_id: HashSet<String> = HashSet::new();
        for r in &rules {
            let Some(obj) = r.as_object() else {
                continue;
            };
            if sched_rule_active(r, now_ts) {
                if let Some(id_k) = id_key_from_value(obj.get("id")) {
                    active_by_id.insert(id_k);
                }
            }
        }

        let mut want: BTreeMap<String, String> = BTreeMap::new();
        let mut want_pol: HashMap<String, BlockPolicy> = HashMap::new();

        // 1) Active group-bound schedules
        for grp in &groups {
            let Some(obj) = grp.as_object() else {
                continue;
            };
            let grp_active = obj
                .get("schedules")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter().any(|sid| {
                        id_key_from_value(Some(sid))
                            .is_some_and(|k| active_by_id.contains(&k))
                    })
                })
                .unwrap_or(false);
            if !grp_active {
                continue;
            }
            let glabel = obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let gpol = normalize_policy(obj.get("policy"), "wan_only");
            for mac in split_macs_value(obj.get("macs")) {
                want.entry(mac.clone()).or_insert_with(|| glabel.clone());
                want_pol
                    .entry(mac)
                    .and_modify(|cur| *cur = merge_policy(cur, &gpol))
                    .or_insert_with(|| gpol.clone());
            }
        }

        // 2) Active direct per-MAC schedules
        for r in &rules {
            let Some(obj) = r.as_object() else {
                continue;
            };
            let Some(id_k) = id_key_from_value(obj.get("id")) else {
                continue;
            };
            if !active_by_id.contains(&id_k) {
                continue;
            }
            let Some(mac) = obj.get("mac").and_then(Value::as_str).and_then(normalize_mac) else {
                continue;
            };
            let rlabel = obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let rpol = normalize_policy(obj.get("policy"), "wan_only");
            want.entry(mac.clone()).or_insert(rlabel);
            want_pol
                .entry(mac)
                .and_modify(|cur| *cur = merge_policy(cur, &rpol))
                .or_insert(rpol);
        }

        let trusted: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
        let proxies = self.load_trusted_proxies_fresh();
        let blocked_path = self.state_path("blocked.json");
        let mut state = read_json_object_fresh(&blocked_path);
        let mut changed = false;

        let inv = if !want.is_empty() {
            Some(self.load_mac_ip_inventory(Some(&state)))
        } else {
            None
        };

        for (mac, label) in &want {
            if let Some(ref inventory) = inv {
                if inventory.is_trusted_proxy_mac(mac, &[], &proxies) {
                    if state
                        .get(mac)
                        .and_then(|e| e.get("source"))
                        .and_then(Value::as_str)
                        == Some("schedule")
                    {
                        state.remove(mac);
                        changed = true;
                    }
                    continue;
                }
            }
            if let Some(existing) = state.get_mut(mac) {
                if existing.get("source").and_then(Value::as_str) == Some("schedule") {
                    if let Some(target_pol) = want_pol.get(mac) {
                        let cur_pol = normalize_policy(existing.get("policy"), "wan_only");
                        if cur_pol != *target_pol {
                            if let Some(obj) = existing.as_object_mut() {
                                obj.insert("policy".to_string(), target_pol.to_json());
                                changed = true;
                            }
                        }
                    }
                }
                continue;
            }
            if trusted.contains(mac) {
                continue;
            }

            let inventory = inv.as_ref().expect("inventory loaded when want non-empty");
            let lease = inventory.leases.get(mac);
            let stat = inventory.statics.get(mac);
            let dev = inventory.dev_by_mac.get(mac);
            let arp_ip = inventory.arp.get(mac);
            let ip = lease
                .and_then(|(ip, _)| non_empty_str(ip))
                .or_else(|| stat.and_then(|(ip, _)| non_empty_str(ip)))
                .or_else(|| dev.and_then(|d| non_empty_str(&d.ip)))
                .or_else(|| arp_ip.and_then(|ip| non_empty_str(ip)))
                .map(str::to_string);
            let dev_host = dev.and_then(|d| non_empty_str(&d.host)).map(str::to_string);
            let host = stat
                .and_then(|(_, h)| non_empty_str(h))
                .or_else(|| lease.and_then(|(_, h)| non_empty_str(h)))
                .map(str::to_string)
                .or(dev_host)
                .or_else(|| non_empty_str(label).map(str::to_string));

            let mut entry = Map::new();
            entry.insert("since".to_string(), json!(now_ts.max(0) as u64));
            entry.insert("source".to_string(), Value::String("schedule".to_string()));
            if let Some(h) = host {
                entry.insert("host".to_string(), Value::String(h));
            }
            if let Some(addr) = ip {
                entry.insert("ip".to_string(), Value::String(addr));
            }
            if let Some(pol) = want_pol.get(mac) {
                entry.insert("policy".to_string(), pol.to_json());
            }
            state.insert(mac.clone(), Value::Object(entry));
            changed = true;
        }

        // Remove expired schedule blocks that are no longer wanted
        let stale_sched_macs: Vec<String> = state
            .iter()
            .filter(|(mac, meta)| {
                meta.get("source").and_then(Value::as_str) == Some("schedule")
                    && !want.contains_key(*mac)
            })
            .map(|(m, _)| m.clone())
            .collect();
        for mac in stale_sched_macs {
            state.remove(&mac);
            changed = true;
        }

        let blocked_n = state.len();
        if changed {
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.invalidate_path(&blocked_path);
            if let Err(e) = self.reconcile_zora_block().await {
                return err_msg(&format!("cannot reconcile rules: {e}"));
            }
        }

        json!({
            "success": true,
            "running": true,
            "changed": changed,
            "active": want.len(),
            "blocked": blocked_n,
        })
    }

    // =========================================================================
    // 20. portadd
    // =========================================================================
    pub(crate) async fn rpc_portadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("portadd") {
            return json!({ "success": false, "error": e });
        }
        let raw_mac = param_str(params, "mac", "");
        let Some(mac) = normalize_mac(&raw_mac) else {
            return err_msg("invalid MAC");
        };
        let Some(proto) = parse_strict_proto(params.get("proto")) else {
            return err_msg("proto must be tcp, udp, or both");
        };
        let Some(port) = parse_strict_port(params.get("port")) else {
            return err_msg("port must be 1-65535");
        };

        let proxies = self.load_trusted_proxies_fresh();
        if !proxies.is_empty() {
            let inv = self.load_mac_ip_inventory(None);
            if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                return err_msg("trusted proxy cannot be blocked");
            }
        }

        let note_raw = param_str(params, "note", "");
        let note = non_empty_str(&note_raw).map(str::to_string);

        let (mut seq, mut rules) = self.load_seq_doc_fresh("ports.json", "rules");
        seq += 1;

        let mut rule = Map::new();
        rule.insert("id".to_string(), json!(seq));
        rule.insert("mac".to_string(), Value::String(mac.clone()));
        rule.insert("proto".to_string(), Value::String(proto.to_string()));
        rule.insert("port".to_string(), json!(port));
        if let Some(n) = note {
            rule.insert("note".to_string(), Value::String(n));
        }
        rule.insert("enabled".to_string(), Value::Bool(true));

        rules.push(Value::Object(rule));
        if let Err(e) = self.save_seq_doc("ports.json", "rules", seq, rules) {
            return err_msg(&format!("cannot write ports: {e}"));
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("added port rule #{seq} ({mac} {proto}/{port})"),
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(seq));
        ok_obj(resp)
    }

    // =========================================================================
    // 21. portdel
    // =========================================================================
    pub(crate) async fn rpc_portdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("portdel") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such rule");
        };

        let (seq, mut rules) = self.load_seq_doc_fresh("ports.json", "rules");
        let Some(pos) = rules
            .iter()
            .position(|r| id_key_from_value(r.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such rule");
        };

        rules.remove(pos);
        if let Err(e) = self.save_seq_doc("ports.json", "rules", seq, rules) {
            return err_msg(&format!("cannot write ports: {e}"));
        }

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 22. porttoggle
    // =========================================================================
    pub(crate) async fn rpc_porttoggle(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("porttoggle") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such rule");
        };

        let (seq, mut rules) = self.load_seq_doc_fresh("ports.json", "rules");
        let Some(pos) = rules
            .iter()
            .position(|r| id_key_from_value(r.get("id")).as_deref() == Some(target_id.as_str()))
        else {
            return err_msg("no such rule");
        };

        let enabled = param_bool(params, "enabled", false);
        if let Some(r) = rules[pos].as_object_mut() {
            r.insert("enabled".to_string(), Value::Bool(enabled));
        }

        if let Err(e) = self.save_seq_doc("ports.json", "rules", seq, rules) {
            return err_msg(&format!("cannot write ports: {e}"));
        }

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        ok_obj(Map::new())
    }

    // =========================================================================
    // 23. porttemplate
    // =========================================================================
    pub(crate) async fn rpc_porttemplate(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("porttemplate") {
            return json!({ "success": false, "error": e });
        }
        let preset_name = param_str(params, "preset", "").trim().to_string();
        let Some((_, preset_ports)) = PORT_PRESETS.iter().find(|(name, _)| *name == preset_name)
        else {
            return err_msg("unknown preset");
        };

        let targets = split_macs_value(params.get("macs"));
        if targets.is_empty() {
            return err_msg("no devices selected");
        }

        let proxies = self.load_trusted_proxies_fresh();
        let targets = if !proxies.is_empty() {
            let inv = self.load_mac_ip_inventory(None);
            let mut allowed = Vec::with_capacity(targets.len());
            let mut skipped_proxy = 0usize;
            for mac in targets {
                if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                    skipped_proxy += 1;
                } else {
                    allowed.push(mac);
                }
            }
            if allowed.is_empty() && skipped_proxy > 0 {
                return err_msg("trusted proxy cannot be blocked");
            }
            allowed
        } else {
            targets
        };

        let (mut seq, mut rules) = self.load_seq_doc_fresh("ports.json", "rules");
        let mut added = 0usize;

        for mac in targets {
            for &(proto, port) in *preset_ports {
                let dup = rules.iter().any(|r| {
                    r.get("mac").and_then(Value::as_str).and_then(normalize_mac).as_deref()
                        == Some(mac.as_str())
                        && r.get("proto").and_then(Value::as_str) == Some(proto)
                        && parse_strict_port(r.get("port")) == Some(port)
                });
                if !dup {
                    seq += 1;
                    rules.push(json!({
                        "id": seq,
                        "mac": mac,
                        "proto": proto,
                        "port": port,
                        "note": format!("preset:{preset_name}"),
                        "enabled": true,
                    }));
                    added += 1;
                }
            }
        }

        if let Err(e) = self.save_seq_doc("ports.json", "rules", seq, rules) {
            return err_msg(&format!("cannot write ports: {e}"));
        }

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        let mut resp = Map::new();
        resp.insert("added".to_string(), json!(added));
        ok_obj(resp)
    }

    // =========================================================================
    // 24. sync
    // =========================================================================
    pub(crate) async fn rpc_sync(&self) -> Value {
        if let Err(e) = self.ensure_writable("sync") {
            return json!({ "success": false, "error": e });
        }
        let blocked_count = read_json_object_fresh(&self.state_path("blocked.json")).len();
        let reconciled = match self.reconcile_zora_block().await {
            Ok(v) => v,
            Err(e) => return err_msg(&format!("sync failed: {e}")),
        };
        let has_limits = read_json_object_fresh(&self.state_path("limits.json"))
            .get("rules")
            .and_then(Value::as_array)
            .is_some_and(|r| !r.is_empty());
        let limit_reconciled = if has_limits {
            self.reconcile_zora_limit().await.ok()
        } else {
            None
        };

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "firewall",
            &format!("synced inet zora_block (blocked_count={blocked_count})"),
        );

        let mut resp = Map::new();
        resp.insert("blocked_count".to_string(), json!(blocked_count));
        resp.insert("reconciled".to_string(), reconciled);
        if let Some(lr) = limit_reconciled {
            resp.insert("limit_reconciled".to_string(), lr);
        }
        ok_obj(resp)
    }
}

// =============================================================================
// Unit Tests (100% Hermetic — NEVER invokes kernel `nft`)
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    use crate::rpc::ZoraConfig;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-fw-write-test-{}-{}-{seq}",
                tag,
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            Self { root }
        }

        fn path(&self) -> &Path {
            &self.root
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    async fn build_fw_dispatcher(
        state_dir: &Path,
        tmp_dir: &Path,
        read_only: bool,
    ) -> ZoraDispatcher {
        fs::create_dir_all(state_dir).unwrap();
        fs::create_dir_all(tmp_dir).unwrap();
        fs::create_dir_all(tmp_dir.join("uci")).unwrap();

        let geo_cfg = GeoIpConfig {
            cfg_file: state_dir.join("geoip.json"),
            managed_dir: state_dir.join("ipdb"),
            dl_status_file: tmp_dir.join("zora-geoip-dl.json"),
            v4_candidates: vec![],
            v6_candidates: vec![],
            overlay_path: state_dir.to_path_buf(),
        };
        let geoip = Arc::new(GeoIpManager::new(geo_cfg));

        let (_tx, rx) = watch::channel(false);
        let ebpf_cfg = EbpfConfig {
            enabled: false,
            ..EbpfConfig::default()
        };
        let ebpf = Arc::new(EbpfRuntime::start(ebpf_cfg, rx).await);

        let cfg = ZoraConfig {
            state_dir: state_dir.to_path_buf(),
            tmp_dir: tmp_dir.to_path_buf(),
            wal_dir: tmp_dir.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp_dir.join("dhcp.leases"),
            dhcp_uci_path: tmp_dir.join("uci").join("dhcp"),
            arp_path: tmp_dir.join("arp"),
            conntrack_path: tmp_dir.join("nf_conntrack"),
            wg_conf_path: state_dir.join("wg0.conf"),
            wg_sb_conf_path: state_dir.join("wg-config.json"),
            wg_sock_path: tmp_dir.join("wg0.sock"),
            rule_file: tmp_dir.join("90-zora-block.nft"),
            dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
            uci_dir: tmp_dir.join("uci"),
            run_nft_selfcheck: false,
            read_only,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    #[allow(deprecated)]
    fn make_local_ts(year: i32, month: i32, day: i32, hour: i32, min: i32) -> i64 {
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        tm.tm_year = year - 1900;
        tm.tm_mon = month - 1;
        tm.tm_mday = day;
        tm.tm_hour = hour;
        tm.tm_min = min;
        tm.tm_sec = 0;
        tm.tm_isdst = -1;
        unsafe { libc::mktime(&mut tm) as i64 }
    }

    #[tokio::test]
    async fn test_read_only_rejects_all_24_firewall_write_rpcs() {
        let td = TestDir::new("ro");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, true).await;

        let calls: Vec<(&str, Value)> = vec![
            ("block", disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await),
            ("unblock", disp.rpc_unblock(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await),
            ("unblock_all", disp.rpc_unblock_all(&json!({"confirm": "yes"})).await),
            ("expire", disp.rpc_expire().await),
            ("panic", disp.rpc_panic(&json!({"on_": "1"})).await),
            ("wladd", disp.rpc_wladd(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await),
            ("wldel", disp.rpc_wldel(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await),
            ("groupadd", disp.rpc_groupadd(&json!({"name": "Kids"})).await),
            ("groupdel", disp.rpc_groupdel(&json!({"id": 1})).await),
            ("groupset", disp.rpc_groupset(&json!({"id": 1, "name": "New"})).await),
            ("curfew", disp.rpc_curfew(&json!({"id": 1, "minutes": 30})).await),
            ("ipadd", disp.rpc_ipadd(&json!({"ip": "1.2.3.4"})).await),
            ("ipdel", disp.rpc_ipdel(&json!({"ip": "1.2.3.4"})).await),
            ("ipflush", disp.rpc_ipflush(&json!({"confirm": "yes"})).await),
            (
                "schedadd",
                disp.rpc_schedadd(&json!({"days": [1], "start": "22:00", "stop": "07:00"}))
                    .await,
            ),
            ("scheddel", disp.rpc_scheddel(&json!({"id": 1})).await),
            (
                "schedset",
                disp.rpc_schedset(&json!({"id": 1, "days": [1], "start": "22:00", "stop": "07:00"}))
                    .await,
            ),
            ("schedtoggle", disp.rpc_schedtoggle(&json!({"id": 1, "enabled": false})).await),
            ("schedeval", disp.rpc_schedeval().await),
            (
                "portadd",
                disp.rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "tcp", "port": 22}))
                    .await,
            ),
            ("portdel", disp.rpc_portdel(&json!({"id": 1})).await),
            ("porttoggle", disp.rpc_porttoggle(&json!({"id": 1, "enabled": false})).await),
            (
                "porttemplate",
                disp.rpc_porttemplate(&json!({"macs": "aa:bb:cc:dd:ee:01", "preset": "iot"}))
                    .await,
            ),
            ("sync", disp.rpc_sync().await),
        ];

        assert_eq!(calls.len(), 24);
        for (name, res) in calls {
            assert_eq!(res["success"], false, "{name} must reject in --read-only");
            let err = res["error"].as_str().unwrap_or("");
            assert!(
                err.contains("--read-only") && err.contains(name),
                "{name} error should mention --read-only and method name, got: {err}"
            );
        }
        assert!(!tmp.join("90-zora-block.nft").exists());
    }

    #[tokio::test]
    async fn test_ipadd_rejects_trusted_proxy_exact_and_cidr_overlap() {
        let td = TestDir::new("trusted-proxy");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({
                "192.168.1.2": true,
                "10.20.30.0/24": true,
                "2001:db8::2": true
            })
            .to_string(),
        )
        .unwrap();

        // Exact & overlapping IPv4/IPv6 trusted proxies MUST be rejected
        for bad in [
            "192.168.1.2",
            "192.168.1.2/32",
            "192.168.1.0/24",
            "0.0.0.0/0",
            "10.20.30.55",
            "10.20.0.0/16",
            "2001:db8::2",
            "2001:db8::/64",
            "::/0",
        ] {
            let res = disp.rpc_ipadd(&json!({"ip": bad})).await;
            assert_eq!(
                res["success"], false,
                "expected trusted proxy rejection for '{bad}'"
            );
            assert!(
                res["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("trusted proxy"),
                "unexpected error for '{bad}': {res}"
            );
        }

        // Invalid IP/CIDR formats must be rejected
        for invalid in ["", "999.1.1.1", "1.2.3.4/33", "2001:db8::1/129", "not-an-ip", "1.2.3.4; drop"] {
            let res = disp.rpc_ipadd(&json!({"ip": invalid})).await;
            assert_eq!(res["success"], false, "expected invalid IP rejection for '{invalid}'");
        }

        // Legitimate non-proxy IPv4, CIDR, and IPv6 succeed
        let ok1 = disp
            .rpc_ipadd(&json!({"ip": "203.0.113.9", "note": "scanner", "minutes": "30"}))
            .await;
        assert_eq!(ok1["success"], true);
        assert_eq!(ok1["ip"], "203.0.113.9");
        assert!(ok1["expires"].as_u64().is_some());

        let ok2 = disp
            .rpc_ipadd(&json!({"ip": "198.51.100.0/24", "source": "manual"}))
            .await;
        assert_eq!(ok2["success"], true);

        let ok3 = disp
            .rpc_ipadd(&json!({"ip": "2001:db8:99::5"}))
            .await;
        assert_eq!(ok3["success"], true);

        // Duplicate permanent entry reports duplicate=true
        let dup = disp.rpc_ipadd(&json!({"ip": "2001:db8:99::5"})).await;
        assert_eq!(dup["success"], true);
        assert_eq!(dup["duplicate"], true);

        // ipflush without confirmation MUST be rejected
        let no_conf = disp.rpc_ipflush(&json!({})).await;
        assert_eq!(no_conf["success"], false);
        assert!(no_conf["error"].as_str().unwrap().contains("confirmation"));

        // ipdel removes one entry
        let del = disp.rpc_ipdel(&json!({"ip": "203.0.113.9"})).await;
        assert_eq!(del["success"], true);
        let del_again = disp.rpc_ipdel(&json!({"ip": "203.0.113.9"})).await;
        assert_eq!(del_again["success"], false);

        // ipflush with confirm="yes" empties blocked_ips.json and removes rule_file
        let flush = disp.rpc_ipflush(&json!({"confirm": "yes"})).await;
        assert_eq!(flush["success"], true);
        assert!(read_json_object_fresh(&state.join("blocked_ips.json")).is_empty());
        assert!(!tmp.join("90-zora-block.nft").exists());
    }

    #[tokio::test]
    async fn test_mac_block_unblock_expire_and_whitelist_exemption() {
        let td = TestDir::new("mac-wl-expire");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({ "192.168.1.2": true }).to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:01 192.168.1.50 laptop *\n\
             1900000000 aa:bb:cc:dd:ee:02 192.168.1.2 lucky-proxy *\n",
        )
        .unwrap();

        // Invalid MACs rejected
        for bad_mac in ["", "00:00:00:00:00:00", "zz:bb:cc:dd:ee:01", "aabbccddeeff", "aa:bb:cc"] {
            let res = disp.rpc_block(&json!({"mac": bad_mac})).await;
            assert_eq!(res["success"], false, "must reject invalid MAC '{bad_mac}'");
        }

        // Blocking MAC whose DHCP lease IP is a trusted proxy MUST be rejected
        let proxy_blk = disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:02"})).await;
        assert_eq!(proxy_blk["success"], false);
        assert!(proxy_blk["error"].as_str().unwrap().contains("trusted proxy"));

        // Block normal MAC temporarily
        let blk = disp
            .rpc_block(&json!({"mac": "AA-BB-CC-DD-EE-01", "minutes": "10"}))
            .await;
        assert_eq!(blk["success"], true);
        assert_eq!(blk["mac"], "aa:bb:cc:dd:ee:01");
        assert!(tmp.join("90-zora-block.nft").exists());

        // Adding MAC to whitelist auto-unblocks it and removes empty rule_file
        let wl = disp.rpc_wladd(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await;
        assert_eq!(wl["success"], true);
        assert_eq!(wl["count"], 1);
        assert!(read_json_object_fresh(&state.join("blocked.json")).is_empty());
        assert!(!tmp.join("90-zora-block.nft").exists());

        // Attempting to block whitelisted MAC MUST fail
        let blk_wl = disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await;
        assert_eq!(blk_wl["success"], false);
        assert!(blk_wl["error"].as_str().unwrap().contains("whitelisted"));

        // Remove from whitelist, then block two MACs (one temporary, one permanent) + one temporary IP
        let wld = disp.rpc_wldel(&json!({"mac": "aa:bb:cc:dd:ee:01"})).await;
        assert_eq!(wld["success"], true);
        assert_eq!(wld["count"], 0);

        assert_eq!(
            disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:01", "minutes": 5}))
                .await["success"],
            true
        );
        assert_eq!(
            disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:03"}))
                .await["success"],
            true
        );
        assert_eq!(
            disp.rpc_ipadd(&json!({"ip": "198.51.100.7", "minutes": 5}))
                .await["success"],
            true
        );

        // Expire in the future: expires temporary MAC and temporary IP, keeps permanent MAC
        let future = now_unix_secs() + 3600;
        let exp_res = disp.expire_at(future).await;
        assert_eq!(exp_res["success"], true);
        let expired = exp_res["expired"].as_array().unwrap();
        assert!(expired.contains(&json!("aa:bb:cc:dd:ee:01")));
        assert!(expired.contains(&json!("198.51.100.7")));
        assert!(!expired.contains(&json!("aa:bb:cc:dd:ee:03")));
        assert_eq!(exp_res["expired_ips"], json!(["198.51.100.7"]));

        // unblock_all requires confirmation
        assert_eq!(disp.rpc_unblock_all(&json!({"confirm": false})).await["success"], false);
        assert_eq!(disp.rpc_unblock_all(&json!({"confirm": "yes"})).await["success"], true);
        assert!(read_json_object_fresh(&state.join("blocked.json")).is_empty());
        assert!(!tmp.join("90-zora-block.nft").exists());
    }

    #[tokio::test]
    async fn test_panic_mode_exempts_known_whitelist_and_trusted_proxy() {
        let td = TestDir::new("panic");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({ "192.168.1.2": true }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("known_devices.json"),
            json!({ "aa:bb:cc:dd:ee:01": { "first": 1700000000 } }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("whitelist.json"),
            json!({ "macs": ["aa:bb:cc:dd:ee:02"] }).to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             192.168.1.10     0x1         0x2         aa:bb:cc:dd:ee:01     *        br-lan\n\
             192.168.1.11     0x1         0x2         aa:bb:cc:dd:ee:02     *        br-lan\n\
             192.168.1.2      0x1         0x2         aa:bb:cc:dd:ee:03     *        br-lan\n\
             192.168.1.99     0x1         0x2         aa:bb:cc:dd:ee:04     *        br-lan\n",
        )
        .unwrap();

        // Pre-existing manual block should survive panic off
        assert_eq!(
            disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:05"})).await["success"],
            true
        );

        let on_res = disp.rpc_panic(&json!({"on_": "1"})).await;
        assert_eq!(on_res["success"], true);
        assert_eq!(on_res["on"], true);
        assert_eq!(on_res["blocked"], 1);

        let blocked = read_json_object_fresh(&state.join("blocked.json"));
        assert!(blocked.contains_key("aa:bb:cc:dd:ee:04")); // unknown stranger
        assert!(!blocked.contains_key("aa:bb:cc:dd:ee:01")); // known
        assert!(!blocked.contains_key("aa:bb:cc:dd:ee:02")); // whitelisted
        assert!(!blocked.contains_key("aa:bb:cc:dd:ee:03")); // trusted proxy
        assert!(blocked.contains_key("aa:bb:cc:dd:ee:05")); // manual preserved

        let off_res = disp.rpc_panic(&json!({"on_": "0"})).await;
        assert_eq!(off_res["success"], true);
        assert_eq!(off_res["on"], false);
        assert_eq!(off_res["blocked"], 0);

        let after = read_json_object_fresh(&state.join("blocked.json"));
        assert!(!after.contains_key("aa:bb:cc:dd:ee:04"));
        assert!(after.contains_key("aa:bb:cc:dd:ee:05"));
    }

    #[tokio::test]
    async fn test_groups_curfew_and_cross_midnight_schedule_evaluation() {
        let td = TestDir::new("sched-curfew");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Strict HH:MM validation rejects malformed times and equal start/stop
        for (st, sp) in [("24:00", "07:00"), ("23:60", "07:00"), ("8:00", "09:00"), ("22:00", "22:00")] {
            let r = disp
                .rpc_schedadd(&json!({"days": [1], "start": st, "stop": sp}))
                .await;
            assert_eq!(r["success"], false, "expected rejection for {st}..{sp}");
        }

        // Create cross-midnight template schedule: Monday (1) 23:00 -> Tuesday 07:00
        let s_add = disp
            .rpc_schedadd(&json!({
                "name": "Bedtime",
                "days": [1],
                "start": "23:00",
                "stop": "07:00"
            }))
            .await;
        assert_eq!(s_add["success"], true);
        let sid = s_add["id"].as_u64().unwrap();

        // Create group bound to schedule with default wan_only policy
        let g_add = disp
            .rpc_groupadd(&json!({
                "name": "Kids",
                "macs": "aa:bb:cc:dd:ee:11, aa:bb:cc:dd:ee:12",
                "schedules": [sid],
                "policy": "wan_only"
            }))
            .await;
        assert_eq!(g_add["success"], true);
        let gid = g_add["id"].as_u64().unwrap();

        // 2026-12-28 is Monday (wday=1), 2026-12-29 is Tuesday (wday=2)
        let mon_2259 = make_local_ts(2026, 12, 28, 22, 59);
        let mon_2330 = make_local_ts(2026, 12, 28, 23, 30);
        let tue_0630 = make_local_ts(2026, 12, 29, 6, 30);
        let tue_0700 = make_local_ts(2026, 12, 29, 7, 0);

        // Before window: inactive
        let ev0 = disp.schedeval_at(mon_2259).await;
        assert_eq!(ev0["active"], 0);
        assert_eq!(ev0["blocked"], 0);

        // Monday 23:30: active! Both MACs blocked with source=schedule, scope=wan_only
        let ev1 = disp.schedeval_at(mon_2330).await;
        assert_eq!(ev1["changed"], true);
        assert_eq!(ev1["active"], 2);
        assert_eq!(ev1["blocked"], 2);

        // Tuesday 06:30 (past midnight of Monday schedule): STILL active!
        let ev2 = disp.schedeval_at(tue_0630).await;
        assert_eq!(ev2["changed"], false);
        assert_eq!(ev2["active"], 2);
        assert_eq!(ev2["blocked"], 2);

        // Tuesday 07:00 (window ends): auto-unblocks both schedule entries!
        let ev3 = disp.schedeval_at(tue_0700).await;
        assert_eq!(ev3["changed"], true);
        assert_eq!(ev3["active"], 0);
        assert_eq!(ev3["blocked"], 0);

        // Manual curfew on group (permanent=0), then update group policy via groupset
        let curf = disp.rpc_curfew(&json!({"id": gid, "minutes": 0})).await;
        assert_eq!(curf["success"], true);
        assert_eq!(curf["blocked"], 2);
        assert_eq!(curf["permanent"], true);

        let gset = disp
            .rpc_groupset(&json!({
                "id": gid,
                "policy": {
                    "scope": "infra_only",
                    "action": "drop",
                    "allow_ping": true,
                    "allow_local_ports": "80, 443"
                }
            }))
            .await;
        assert_eq!(gset["success"], true);
        let blk_after = read_json_object_fresh(&state.join("blocked.json"));
        assert_eq!(blk_after["aa:bb:cc:dd:ee:11"]["policy"]["scope"], "infra_only");
        assert_eq!(
            blk_after["aa:bb:cc:dd:ee:11"]["policy"]["allow_local_ports"],
            "80,443"
        );

        // schedset & schedtoggle & scheddel cleans group binding
        let sset = disp
            .rpc_schedset(&json!({
                "id": sid,
                "days": [1, 2],
                "start": "22:30",
                "stop": "06:30",
                "name": "Night"
            }))
            .await;
        assert_eq!(sset["success"], true);
        assert_eq!(sset["rule"]["name"], "Night");

        assert_eq!(
            disp.rpc_schedtoggle(&json!({"id": sid, "enabled": false}))
                .await["success"],
            true
        );
        assert_eq!(disp.rpc_scheddel(&json!({"id": sid})).await["success"], true);
        let (_, groups_after) = disp.load_seq_doc_fresh("groups.json", "groups");
        assert_eq!(groups_after[0]["schedules"], json!([]));

        assert_eq!(disp.rpc_groupdel(&json!({"id": gid})).await["success"], true);
    }

    #[tokio::test]
    async fn test_port_rules_protocols_and_templates() {
        let td = TestDir::new("ports");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Invalid ports / protocols rejected
        assert_eq!(
            disp.rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "icmp", "port": 80}))
                .await["success"],
            false
        );
        assert_eq!(
            disp.rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "tcp", "port": 0}))
                .await["success"],
            false
        );
        assert_eq!(
            disp.rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "tcp", "port": 65536}))
                .await["success"],
            false
        );

        // Valid tcp, udp, and both rules
        let r1 = disp
            .rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "tcp", "port": 22, "note": "ssh"}))
            .await;
        let r2 = disp
            .rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "udp", "port": 5353}))
            .await;
        let r3 = disp
            .rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:01", "proto": "both", "port": 443}))
            .await;
        assert_eq!(r1["success"], true);
        assert_eq!(r2["success"], true);
        assert_eq!(r3["success"], true);

        let nft_txt = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(nft_txt.contains("ether saddr aa:bb:cc:dd:ee:01 tcp dport 22 counter drop"));
        assert!(nft_txt.contains("ether saddr aa:bb:cc:dd:ee:01 udp dport 5353 counter drop"));
        assert!(nft_txt.contains(
            "ether saddr aa:bb:cc:dd:ee:01 meta l4proto { tcp, udp } th dport 443 counter drop"
        ));

        // Toggle rule off removes it from rendered nftables
        assert_eq!(
            disp.rpc_porttoggle(&json!({"id": r2["id"], "enabled": false}))
                .await["success"],
            true
        );
        let nft_toggled = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(!nft_toggled.contains("udp dport 5353"));

        // porttemplate preset + dedup
        assert_eq!(
            disp.rpc_porttemplate(&json!({"macs": "aa:bb:cc:dd:ee:01", "preset": "nonexistent"}))
                .await["success"],
            false
        );
        let tpl1 = disp
            .rpc_porttemplate(&json!({"macs": "aa:bb:cc:dd:ee:01", "preset": "smb"}))
            .await;
        assert_eq!(tpl1["success"], true);
        assert_eq!(tpl1["added"], 2);
        let tpl2 = disp
            .rpc_porttemplate(&json!({"macs": "aa:bb:cc:dd:ee:01", "preset": "smb"}))
            .await;
        assert_eq!(tpl2["added"], 0);

        // portdel removes rule
        assert_eq!(disp.rpc_portdel(&json!({"id": r1["id"]})).await["success"], true);
        let nft_after_del = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(!nft_after_del.contains("tcp dport 22"));
    }

    #[tokio::test]
    async fn test_reconcile_nft_ruleset_safety_no_fw4_lan_preservation_and_sync() {
        let td = TestDir::new("nft-safety");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Seed trusted proxy + even hand-inject that proxy into blocked_ips.json to verify defense-in-depth!
        fs::write(
            state.join("trusted_proxies.json"),
            json!({ "192.168.1.2": true }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("blocked_ips.json"),
            json!({
                "192.168.1.2": { "since": 1700000000, "source": "manual" },
                "203.0.113.44": { "since": 1700000000, "source": "manual" },
                "2001:db8:cafe::1": { "since": 1700000000, "source": "manual" }
            })
            .to_string(),
        )
        .unwrap();

        // Add curfew group device (wan_only -> must preserve LAN access!) + full_isolate device
        let g = disp
            .rpc_groupadd(&json!({
                "name": "CurfewGroup",
                "macs": "aa:bb:cc:dd:ee:21",
                "policy": "wan_only"
            }))
            .await;
        assert_eq!(
            disp.rpc_curfew(&json!({"id": g["id"], "minutes": 60}))
                .await["success"],
            true
        );
        assert_eq!(
            disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:22"}))
                .await["success"],
            true
        );

        let sync_res = disp.rpc_sync().await;
        assert_eq!(sync_res["success"], true);
        assert_eq!(sync_res["blocked_count"], 2);
        assert_eq!(sync_res["reconciled"]["active"], true);
        assert_eq!(sync_res["reconciled"]["ip4_count"], 1); // trusted proxy filtered out!
        assert_eq!(sync_res["reconciled"]["ip6_count"], 1);

        let rule_path = tmp.join("90-zora-block.nft");
        let mode = fs::metadata(&rule_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o644);
        let nft_txt = fs::read_to_string(&rule_path).unwrap();

        // LF-only, standalone inet zora_block, ZERO references to fw4
        assert!(!nft_txt.contains('\r'), "rule file must use LF line endings");
        assert!(!nft_txt.contains("fw4"), "rule file must NEVER touch fw4");
        assert!(nft_txt.contains("table inet zora_block\ndelete table inet zora_block\n"));
        assert!(nft_txt.contains("table inet zora_block {"));

        // Curfew wan_only preserves LAN management access (unicast input + oifname != "br-lan" forward)
        assert!(nft_txt.contains(
            "ether saddr aa:bb:cc:dd:ee:21 fib daddr type unicast counter reject with icmpx type admin-prohibited comment \"zora:aa:bb:cc:dd:ee:21\""
        ));
        assert!(nft_txt.contains(
            "ether saddr aa:bb:cc:dd:ee:21 oifname != \"br-lan\" counter reject with icmpx type admin-prohibited comment \"zora:aa:bb:cc:dd:ee:21\""
        ));
        // Full isolate drops all input & forward
        assert!(nft_txt.contains("ether saddr aa:bb:cc:dd:ee:22 counter drop comment \"zora:aa:bb:cc:dd:ee:22\""));

        // Trusted proxy IP MUST NOT appear in blocked_ip4 even if hand-injected in JSON!
        assert!(!nft_txt.contains("192.168.1.2"));
        assert!(nft_txt.contains("203.0.113.44"));
        assert!(nft_txt.contains("2001:db8:cafe::1"));
    }

    #[tokio::test]
    async fn test_trusted_proxies_object_and_numeric_values_respected_by_ipadd_and_portadd() {
        let td = TestDir::new("trusted-proxy-obj");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({
                "192.168.1.2": { "note": "lucky" },
                "10.99.0.2": 1,
                "10.99.0.3": { "note": "disabled", "enabled": false }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:41 192.168.1.2 lucky-proxy *\n\
             1900000000 aa:bb:cc:dd:ee:42 10.99.0.2 num-proxy *\n\
             1900000000 aa:bb:cc:dd:ee:43 10.99.0.3 disabled-proxy *\n",
        )
        .unwrap();

        // Object value (`{"note": "lucky"}`), IPv4-mapped IPv6, CIDR overlap, and Number(1) must be rejected by rpc_ipadd
        for blocked_target in [
            "192.168.1.2",
            "192.168.1.0/24",
            "::ffff:192.168.1.2",
            "10.99.0.2",
        ] {
            let res = disp.rpc_ipadd(&json!({"ip": blocked_target})).await;
            assert_eq!(res["success"], false, "expected rejection for {blocked_target}");
            assert!(
                res["error"].as_str().unwrap_or("").contains("trusted proxy"),
                "unexpected error for {blocked_target}: {res}"
            );
        }

        // Explicitly disabled object entry (`"enabled": false`) is NOT a trusted proxy
        let ok_disabled = disp.rpc_ipadd(&json!({"ip": "10.99.0.3"})).await;
        assert_eq!(ok_disabled["success"], true);

        // rpc_portadd and rpc_porttemplate must also honor object & Number(1) trusted proxy entries
        for mac in ["aa:bb:cc:dd:ee:41", "aa:bb:cc:dd:ee:42"] {
            let pr = disp
                .rpc_portadd(&json!({"mac": mac, "proto": "tcp", "port": 1443}))
                .await;
            assert_eq!(pr["success"], false, "portadd must reject trusted proxy MAC {mac}");
            assert!(
                pr["error"].as_str().unwrap_or("").contains("trusted proxy"),
                "unexpected portadd error for {mac}: {pr}"
            );

            let pt = disp
                .rpc_porttemplate(&json!({"macs": mac, "preset": "smb"}))
                .await;
            assert_eq!(pt["success"], false, "porttemplate must reject trusted proxy MAC {mac}");
            assert!(pt["error"].as_str().unwrap_or("").contains("trusted proxy"));
        }

        let ok_port = disp
            .rpc_portadd(&json!({"mac": "aa:bb:cc:dd:ee:43", "proto": "tcp", "port": 445}))
            .await;
        assert_eq!(ok_port["success"], true);
    }

    #[tokio::test]
    async fn test_portadd_curfew_schedeval_and_render_reject_trusted_proxy_mac_by_lease_and_arp() {
        let td = TestDir::new("proxy-blindspots");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({
                "192.168.1.2": { "note": "lucky" },
                "192.168.1.3": true
            })
            .to_string(),
        )
        .unwrap();
        // ee:51 -> trusted proxy via DHCP lease
        // ee:52 -> non-proxy DHCP lease (192.168.1.50), BUT trusted proxy IP (192.168.1.3) in ARP!
        // ee:53 -> normal non-proxy device
        // ee:54 -> trusted proxy via ARP only (no DHCP lease)
        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:51 192.168.1.2 proxy-lease *\n\
             1900000000 aa:bb:cc:dd:ee:52 192.168.1.50 dual-ip-proxy *\n\
             1900000000 aa:bb:cc:dd:ee:53 192.168.1.60 normal-client *\n",
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             192.168.1.3      0x1         0x2         aa:bb:cc:dd:ee:52     *        br-lan\n\
             192.168.1.2      0x1         0x2         aa:bb:cc:dd:ee:54     *        br-lan\n\
             192.168.1.60     0x1         0x2         aa:bb:cc:dd:ee:53     *        br-lan\n",
        )
        .unwrap();

        // 1. rpc_portadd rejects all three proxy MACs (lease, lease+ARP dual-IP, ARP-only)
        for mac in ["aa:bb:cc:dd:ee:51", "aa:bb:cc:dd:ee:52", "aa:bb:cc:dd:ee:54"] {
            let res = disp
                .rpc_portadd(&json!({"mac": mac, "proto": "tcp", "port": 443}))
                .await;
            assert_eq!(res["success"], false, "portadd must reject {mac}");
            assert!(res["error"].as_str().unwrap_or("").contains("trusted proxy"));
        }

        // 2. rpc_curfew rejects a group containing trusted proxy MACs (via lease and/or ARP)
        let g_proxy = disp
            .rpc_groupadd(&json!({
                "name": "ProxyOnly",
                "macs": "aa:bb:cc:dd:ee:51, aa:bb:cc:dd:ee:52, aa:bb:cc:dd:ee:54",
                "policy": "wan_only"
            }))
            .await;
        assert_eq!(g_proxy["success"], true);
        let curf_proxy = disp
            .rpc_curfew(&json!({"id": g_proxy["id"], "minutes": 60}))
            .await;
        assert_eq!(curf_proxy["success"], false);
        assert!(curf_proxy["error"].as_str().unwrap_or("").contains("trusted proxy"));
        assert!(read_json_object_fresh(&state.join("blocked.json")).is_empty());

        // Mixed group: curfew skips ARP-resolved trusted proxy (ee:52) and blocks normal client (ee:53)
        let g_mix = disp
            .rpc_groupadd(&json!({
                "name": "MixedGroup",
                "macs": "aa:bb:cc:dd:ee:52, aa:bb:cc:dd:ee:53",
                "policy": "wan_only"
            }))
            .await;
        let curf_mix = disp
            .rpc_curfew(&json!({"id": g_mix["id"], "minutes": 60}))
            .await;
        assert_eq!(curf_mix["success"], true);
        assert_eq!(curf_mix["blocked"], 1);
        let blk = read_json_object_fresh(&state.join("blocked.json"));
        assert!(!blk.contains_key("aa:bb:cc:dd:ee:52"));
        assert!(blk.contains_key("aa:bb:cc:dd:ee:53"));

        // 3. schedeval_at skips ARP-resolved trusted proxy MAC
        let sched = disp
            .rpc_schedadd(&json!({
                "mac": "aa:bb:cc:dd:ee:52",
                "days": [1],
                "start": "00:00",
                "stop": "23:59"
            }))
            .await;
        assert_eq!(sched["success"], true);
        let mon_noon = make_local_ts(2026, 12, 28, 12, 0);
        let ev = disp.schedeval_at(mon_noon).await;
        assert_eq!(ev["success"], true);
        assert!(!read_json_object_fresh(&state.join("blocked.json")).contains_key("aa:bb:cc:dd:ee:52"));

        // 4. render_zora_block_nft defense-in-depth skips hand-injected proxy MAC in blocked.json & ports.json
        fs::write(
            state.join("blocked.json"),
            json!({
                "aa:bb:cc:dd:ee:52": { "since": 1700000000, "source": "manual" },
                "aa:bb:cc:dd:ee:53": { "since": 1700000000, "source": "manual" }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("ports.json"),
            json!({
                "seq": 2,
                "rules": [
                    { "id": 1, "mac": "aa:bb:cc:dd:ee:52", "proto": "tcp", "port": 1443, "enabled": true },
                    { "id": 2, "mac": "aa:bb:cc:dd:ee:53", "proto": "tcp", "port": 22, "enabled": true }
                ]
            })
            .to_string(),
        )
        .unwrap();
        let sync = disp.rpc_sync().await;
        assert_eq!(sync["success"], true);
        assert_eq!(sync["reconciled"]["mac_count"], 1);
        assert_eq!(sync["reconciled"]["port_count"], 1);
        let nft_txt = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(!nft_txt.contains("aa:bb:cc:dd:ee:52"));
        assert!(nft_txt.contains("aa:bb:cc:dd:ee:53"));
    }

    #[tokio::test]
    async fn test_sched_legacy_monthly_once_modes_and_switch() {
        let td = TestDir::new("sched-modes");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        // Legacy rule without `mode` must default to weekly.
        fs::write(
            state.join("schedule.json"),
            json!({
                "seq": 1,
                "rules": [
                    { "id": 1, "name": "Legacy", "days": [1], "start": "22:00", "stop": "07:00", "enabled": true }
                ]
            })
            .to_string(),
        )
        .unwrap();
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        let list = disp.rpc_schedlist();
        assert_eq!(list["success"], true);
        let legacy = &list["rules"][0];
        assert_eq!(legacy["mode"], "weekly");
        assert_eq!(legacy["days"], json!([1]));
        assert_eq!(legacy["month_days"], json!([]));
        assert_eq!(legacy["start_at"], "");
        assert_eq!(legacy["end_at"], "");
        assert_eq!(legacy["start_ts"], 0);
        assert_eq!(legacy["end_ts"], 0);
        assert_eq!(legacy["expired"], false);

        let (_, legacy_rules) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let mon_2330 = make_local_ts(2026, 12, 28, 23, 30);
        let legacy_pub = disp.build_sched_public_rules(&legacy_rules, mon_2330);
        assert_eq!(legacy_pub[0]["mode"], "weekly");
        assert_eq!(legacy_pub[0]["active"], true);

        // Monthly: comma-separated month_days accepted, deduped and sorted.
        let madd = disp
            .rpc_schedadd(&json!({
                "name": "Midmonth",
                "mode": "monthly",
                "month_days": "31,1,15,15",
                "start": "09:00",
                "stop": "11:00"
            }))
            .await;
        assert_eq!(madd["success"], true, "monthly add failed: {madd}");
        assert_eq!(madd["rule"]["mode"], "monthly");
        assert_eq!(madd["rule"]["month_days"], json!([1, 15, 31]));
        assert!(madd["rule"].get("days").is_none());

        let mid_id = madd["id"].as_u64().unwrap();
        let (_, rules) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let mid_at = |ts: i64| {
            disp.build_sched_public_rules(&rules, ts)
                .into_iter()
                .find(|r| r["id"].as_u64() == Some(mid_id))
                .unwrap()
        };
        // Same-day monthly window: 2026-03-15 09:00..11:00 only on the 15th.
        assert_eq!(mid_at(make_local_ts(2026, 3, 15, 8, 59))["active"], false);
        assert_eq!(mid_at(make_local_ts(2026, 3, 15, 10, 0))["active"], true);
        assert_eq!(mid_at(make_local_ts(2026, 3, 15, 11, 0))["active"], false);
        assert_eq!(mid_at(make_local_ts(2026, 3, 16, 10, 0))["active"], false);
        assert_eq!(mid_at(make_local_ts(2026, 3, 15, 10, 0))["month_days"], json!([1, 15, 31]));

        // Monthly overnight across month boundary: Jan 31 23:00 -> Feb 1 02:00.
        let oadd = disp
            .rpc_schedadd(&json!({
                "name": "MonthEndOvernight",
                "mode": "monthly",
                "month_days": [31],
                "start": "23:00",
                "stop": "02:00"
            }))
            .await;
        assert_eq!(oadd["success"], true, "monthly overnight add failed: {oadd}");
        let overnight_id = oadd["id"].as_u64().unwrap();
        let (_, rules) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let overnight_at = |ts: i64| {
            disp.build_sched_public_rules(&rules, ts)
                .into_iter()
                .find(|r| r["id"].as_u64() == Some(overnight_id))
                .unwrap()
        };
        assert_eq!(overnight_at(make_local_ts(2026, 1, 31, 22, 59))["active"], false);
        assert_eq!(overnight_at(make_local_ts(2026, 1, 31, 23, 30))["active"], true);
        assert_eq!(overnight_at(make_local_ts(2026, 2, 1, 1, 30))["active"], true);
        assert_eq!(overnight_at(make_local_ts(2026, 2, 1, 2, 0))["active"], false);
        assert_eq!(overnight_at(make_local_ts(2026, 2, 2, 1, 30))["active"], false);
        // Short-month safety: no phantom 31st in February or after Feb 28 -> Mar 1.
        assert_eq!(overnight_at(make_local_ts(2026, 2, 28, 23, 30))["active"], false);
        assert_eq!(overnight_at(make_local_ts(2026, 3, 1, 1, 30))["active"], false);

        // Short month [28] overnight DOES carry Feb 28 -> Mar 1 (yesterday = Feb 28).
        let feb28 = disp
            .rpc_schedadd(&json!({
                "mode": "monthly",
                "month_days": "28",
                "start": "23:00",
                "stop": "02:00"
            }))
            .await;
        assert_eq!(feb28["success"], true, "feb28 add failed: {feb28}");
        let feb28_id = feb28["id"].as_u64().unwrap();
        let (_, rules) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let feb28_at = |ts: i64| {
            disp.build_sched_public_rules(&rules, ts)
                .into_iter()
                .find(|r| r["id"].as_u64() == Some(feb28_id))
                .unwrap()
        };
        assert_eq!(feb28_at(make_local_ts(2026, 2, 28, 23, 30))["active"], true);
        assert_eq!(feb28_at(make_local_ts(2026, 3, 1, 1, 30))["active"], true);
        assert_eq!(feb28_at(make_local_ts(2026, 3, 1, 2, 0))["active"], false);

        // Invalid mode / month_days rejected with clear errors.
        assert_eq!(
            disp.rpc_schedadd(&json!({
                "mode": "yearly",
                "month_days": [1],
                "start": "09:00",
                "stop": "10:00"
            }))
            .await["success"],
            false
        );
        assert_eq!(
            disp.rpc_schedadd(&json!({
                "mode": "monthly",
                "month_days": "0,32",
                "start": "09:00",
                "stop": "10:00"
            }))
            .await["success"],
            false
        );
        assert_eq!(
            disp.rpc_schedadd(&json!({
                "mode": "monthly",
                "month_days": [],
                "start": "09:00",
                "stop": "10:00"
            }))
            .await["success"],
            false
        );

        // One-time: active/before/expired + normalized fields + invalid range rejection.
        let oadd = disp
            .rpc_schedadd(&json!({
                "name": "NewYear",
                "mode": "once",
                "start_at": "2026-12-31T20:00",
                "end_at": "2027-01-01 02:00"
            }))
            .await;
        assert_eq!(oadd["success"], true, "once add failed: {oadd}");
        assert_eq!(oadd["rule"]["mode"], "once");
        assert_eq!(oadd["rule"]["start_at"], "2026-12-31 20:00");
        assert_eq!(oadd["rule"]["end_at"], "2027-01-01 02:00");
        let once_id = oadd["id"].as_u64().unwrap();
        let start_ts = make_local_ts(2026, 12, 31, 20, 0) as u64;
        let end_ts = make_local_ts(2027, 1, 1, 2, 0) as u64;
        assert_eq!(oadd["rule"]["start_ts"], json!(start_ts));
        assert_eq!(oadd["rule"]["end_ts"], json!(end_ts));
        assert_eq!(oadd["rule"]["month_days"], json!([]));
        assert!(oadd["rule"].get("days").is_none());
        assert!(oadd["rule"].get("start").is_none());
        assert!(oadd["rule"].get("stop").is_none());

        let (_, rules) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let once_at = |ts: i64| {
            disp.build_sched_public_rules(&rules, ts)
                .into_iter()
                .find(|r| r["id"].as_u64() == Some(once_id))
                .unwrap()
        };
        let before = make_local_ts(2026, 12, 31, 19, 59);
        let inside = make_local_ts(2026, 12, 31, 20, 0);
        let at_end = make_local_ts(2027, 1, 1, 2, 0);
        assert_eq!(once_at(before)["active"], false);
        assert_eq!(once_at(before)["expired"], false);
        assert_eq!(once_at(inside)["active"], true);
        assert_eq!(once_at(inside)["expired"], false);
        assert_eq!(once_at(at_end)["active"], false);
        assert_eq!(once_at(at_end)["expired"], true);

        let bad_same = disp
            .rpc_schedadd(&json!({
                "mode": "once",
                "start_at": "2026-12-31 20:00",
                "end_at": "2026-12-31 20:00"
            }))
            .await;
        assert_eq!(bad_same["success"], false);
        assert!(bad_same["error"].as_str().unwrap_or("").contains("after"));
        let bad_rev = disp
            .rpc_schedadd(&json!({
                "mode": "once",
                "start_at": "2027-01-01 02:00",
                "end_at": "2026-12-31 20:00"
            }))
            .await;
        assert_eq!(bad_rev["success"], false);
        let bad_fmt = disp
            .rpc_schedadd(&json!({
                "mode": "once",
                "start_at": "2026-12-32 20:00",
                "end_at": "2027-01-01 02:00"
            }))
            .await;
        assert_eq!(bad_fmt["success"], false);

        // schedset mode switching clears irrelevant persisted fields each time.
        let wadd = disp
            .rpc_schedadd(&json!({
                "name": "Switch",
                "days": [1, 2],
                "start": "22:00",
                "stop": "07:00"
            }))
            .await;
        assert_eq!(wadd["success"], true);
        let sid = wadd["id"].as_u64().unwrap();

        let to_month = disp
            .rpc_schedset(&json!({
                "id": sid,
                "mode": "monthly",
                "month_days": "15,1",
                "start": "23:00",
                "stop": "02:00",
                "name": "MonthlySwitch"
            }))
            .await;
        assert_eq!(to_month["success"], true, "switch to monthly failed: {to_month}");
        assert_eq!(to_month["rule"]["mode"], "monthly");
        assert_eq!(to_month["rule"]["month_days"], json!([1, 15]));
        assert!(to_month["rule"].get("days").is_none());
        let (_, stored) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let stored_m = stored.iter().find(|r| r["id"].as_u64() == Some(sid)).unwrap();
        assert_eq!(stored_m["mode"], "monthly");
        assert!(stored_m.get("days").is_none());
        assert!(stored_m.get("start_at").is_none());
        assert!(stored_m.get("end_at").is_none());
        assert!(stored_m.get("start_ts").is_none());
        assert!(stored_m.get("end_ts").is_none());

        let to_once = disp
            .rpc_schedset(&json!({
                "id": sid,
                "mode": "once",
                "start_at": "2026-12-31 20:00",
                "end_at": "2027-01-01 02:00",
                "name": "OnceSwitch"
            }))
            .await;
        assert_eq!(to_once["success"], true, "switch to once failed: {to_once}");
        assert_eq!(to_once["rule"]["mode"], "once");
        assert_eq!(to_once["rule"]["start_at"], "2026-12-31 20:00");
        assert_eq!(to_once["rule"]["end_at"], "2027-01-01 02:00");
        let (_, stored) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let stored_o = stored.iter().find(|r| r["id"].as_u64() == Some(sid)).unwrap();
        assert_eq!(stored_o["mode"], "once");
        assert!(stored_o.get("days").is_none());
        assert!(stored_o.get("start").is_none());
        assert!(stored_o.get("stop").is_none());
        assert!(stored_o.get("month_days").is_none());

        let to_weekly = disp
            .rpc_schedset(&json!({
                "id": sid,
                "mode": "weekly",
                "days": [3, 4],
                "start": "08:00",
                "stop": "09:00",
                "name": "WeeklySwitch"
            }))
            .await;
        assert_eq!(to_weekly["success"], true, "switch to weekly failed: {to_weekly}");
        assert_eq!(to_weekly["rule"]["mode"], "weekly");
        assert_eq!(to_weekly["rule"]["days"], json!([3, 4]));
        let (_, stored) = disp.load_seq_doc_fresh("schedule.json", "rules");
        let stored_w = stored.iter().find(|r| r["id"].as_u64() == Some(sid)).unwrap();
        assert_eq!(stored_w["mode"], "weekly");
        assert_eq!(stored_w["days"], json!([3, 4]));
        assert!(stored_w.get("month_days").is_none());
        assert!(stored_w.get("start_at").is_none());
        assert!(stored_w.get("end_at").is_none());
        assert!(stored_w.get("start_ts").is_none());
        assert!(stored_w.get("end_ts").is_none());
    }

    #[tokio::test]
    async fn test_reconcile_zora_block_coalesces_cidrs_preserving_raw_state() {
        let td = TestDir::new("nft-coalesce");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("blocked_ips.json"),
            json!({
                "198.51.100.4": { "since": 1700000000, "source": "feed", "feed": "1" },
                "198.51.100.0/24": { "since": 1700000000, "source": "feed", "feed": "2" },
                "203.0.113.0/25": { "since": 1700000000, "source": "feed", "feed": "1" },
                "203.0.113.128/25": { "since": 1700000000, "source": "feed", "feed": "2" },
                "2001:db8::1": { "since": 1700000000, "source": "feed", "feed": "1" },
                "2001:db8::/64": { "since": 1700000000, "source": "feed", "feed": "2" },
                "2001:db8:0:1::/64": { "since": 1700000000, "source": "feed", "feed": "2" }
            })
            .to_string(),
        )
        .unwrap();

        let rec = disp.reconcile_zora_block().await.unwrap();
        assert_eq!(rec["active"], true);
        assert_eq!(rec["raw_ip4_count"], 4);
        assert_eq!(rec["ip4_count"], 2);
        assert_eq!(rec["raw_ip6_count"], 3);
        assert_eq!(rec["ip6_count"], 1);

        let nft_txt = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(nft_txt.contains("elements = { 198.51.100.0/24, 203.0.113.0/24 }"));
        assert!(nft_txt.contains("elements = { 2001:db8::/63 }"));

        // blocked_ips.json MUST keep raw per-feed provenance untouched!
        let stored = read_json_object_fresh(&state.join("blocked_ips.json"));
        assert_eq!(stored.len(), 7);
        assert!(stored.contains_key("198.51.100.4"));
        assert!(stored.contains_key("203.0.113.128/25"));
        assert!(stored.contains_key("2001:db8::1"));
    }

    #[tokio::test]
    async fn test_shared_ap_mac_five_clients_block_one_emits_only_single_ip_saddr() {
        let td = TestDir::new("shared-ap-block-one");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // 5 IPv4 clients behind 1 shared AP/repeater MAC in /proc/net/arp + dhcp.leases.
        let ap_mac = "00:11:22:33:44:55";
        fs::write(
            tmp.join("arp"),
            format!(
                "IP address HW type Flags HW address Mask Device\n\
                 192.168.1.101 0x1 0x2 {ap_mac} * br-lan\n\
                 192.168.1.102 0x1 0x2 {ap_mac} * br-lan\n\
                 192.168.1.103 0x1 0x2 {ap_mac} * br-lan\n\
                 192.168.1.104 0x1 0x2 {ap_mac} * br-lan\n\
                 192.168.1.105 0x1 0x2 {ap_mac} * br-lan\n"
            ),
        )
        .unwrap();
        fs::write(
            tmp.join("dhcp.leases"),
            format!(
                "1893456000 {ap_mac} 192.168.1.101 client1 *\n\
                 1893456000 {ap_mac} 192.168.1.102 client2 *\n\
                 1893456000 {ap_mac} 192.168.1.103 client3 *\n\
                 1893456000 {ap_mac} 192.168.1.104 client4 *\n\
                 1893456000 {ap_mac} 192.168.1.105 client5 *\n"
            ),
        )
        .unwrap();

        // Raw ARP/DHCP observations must be fed into DeviceResolver BEFORE collapsing by MAC.
        let _ = disp.collect_devices_readonly();
        {
            let mut resolver = disp.device_resolver.lock().unwrap();
            resolver.refresh_modes(std::time::Instant::now() + std::time::Duration::from_secs(31));
            let parsed_ap = zora_device_id::parse_mac(ap_mac).unwrap();
            let recs = resolver.records_for_mac(&parsed_ap);
            assert_eq!(recs.len(), 5, "all 5 clients behind AP MAC must split into IP records");
            assert!(
                recs.iter()
                    .all(|r| r.identity_mode == zora_device_id::IdentityMode::Ip),
                "all 5 clients behind AP MAC must auto-promote to IdentityMode::Ip"
            );
        }

        // Block ONLY 1 of the 5 clients -> nft ruleset must emit ONLY `ip saddr 192.168.1.103`,
        // NEVER `ether saddr`, and NEVER the other 4 sibling IPs.
        let blk = disp
            .rpc_block(&json!({ "mac": ap_mac, "ip": "192.168.1.103" }))
            .await;
        assert_eq!(blk["success"], true, "rpc_block failed: {blk}");

        let nft_txt = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(
            nft_txt.contains("ip saddr 192.168.1.103"),
            "missing targeted ip saddr match:\n{nft_txt}"
        );
        assert!(
            !nft_txt.contains("ether saddr"),
            "must NEVER emit ether saddr for shared AP MAC:\n{nft_txt}"
        );
        for sibling in [
            "192.168.1.101",
            "192.168.1.102",
            "192.168.1.104",
            "192.168.1.105",
        ] {
            assert!(
                !nft_txt.contains(sibling),
                "must NEVER block sibling client {sibling} behind AP MAC:\n{nft_txt}"
            );
        }
    }
}
