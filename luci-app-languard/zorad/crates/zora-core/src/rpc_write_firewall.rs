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
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use serde_json::{json, Map, Value};
use crate::nft_batch::{
    apply_nft_script, sanitize_nft_line_comment, unload_nft_table, NftFamily,
};

use crate::params::{param_bool, param_i64, param_str};
use crate::rpc::{DeviceRow, LanInfo, ZoraDispatcher};
use crate::schedule::{
    apply_schedule_fields, default_schedule_name, insert_sched_mode_fields,
    parse_curfew_policy_lenient, parse_curfew_policy_params, parse_group_rules_lenient,
    parse_id_list_opt, parse_schedule_actions_lenient, parse_schedule_actions_opt,
    parse_schedule_params, rule_days, rule_mode, sched_rule_active, CurfewPolicy, GroupRule,
};
use crate::state::{
    normalize_ip_or_cidr, normalize_ip_or_cidr_family, normalize_mac, now_unix_secs,
    read_arp_entries, read_dhcp_leases, read_string_bounded, read_uci_static_hosts,
};
use crate::write_util::{
    append_evlog, coalesce_v4_ranges, coalesce_v6_ranges, is_trusted_proxy_target,
    load_trusted_proxy_cidrs, parse_v4_cidr_range, parse_v6_cidr_range, read_json_object_fresh,
    state_file_lock, write_json_atomic, write_text_atomic, ParsedCidr,
};

const MAX_POLICY_PORTS: usize = 16;
const MAX_ALLOW_DESTS: usize = 32;
const MAX_BLOCKED_APPS: usize = 32;
/// Generous cap for dynamically expanded effective apps per group (preset + custom groups + direct apps)
/// so selecting 1–2 preset categories (40–60+ apps) never silently truncates apps.
const MAX_EFFECTIVE_BLOCKED_APPS: usize = 256;
const BLOCK_AUDIT_CAP_BYTES: u64 = 256 * 1024;
const BLOCK_AUDIT_MAX_LINES: usize = 1000;
const NFT_TIMEOUT_SECS: u64 = 15;

struct PortPresetDef {
    name: &'static str,
    direction: &'static str,
    ports: &'static [(&'static str, u16)],
}

const PORT_PRESETS: &[PortPresetDef] = &[
    PortPresetDef {
        name: "iot",
        direction: "forward",
        ports: &[("tcp", 23), ("tcp", 445), ("tcp", 3389), ("tcp", 8080)],
    },
    PortPresetDef {
        name: "smb",
        direction: "forward",
        ports: &[("tcp", 445), ("tcp", 139)],
    },
    PortPresetDef {
        name: "remote",
        direction: "forward",
        ports: &[("tcp", 22), ("tcp", 3389), ("tcp", 5900)],
    },
    PortPresetDef {
        name: "router_admin",
        direction: "input",
        ports: &[
            ("tcp", 22),
            ("tcp", 80),
            ("tcp", 443),
            ("tcp", 8622),
            ("tcp", 9530),
            ("tcp", 1443),
        ],
    },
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
// Strict Validators: HH:MM, Ports, Confirm
// =============================================================================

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PortSpec {
    Single(u16),
    Range(u16, u16),
}

impl PortSpec {
    pub(crate) fn to_json(&self) -> Value {
        match *self {
            Self::Single(p) => json!(p),
            Self::Range(lo, hi) => Value::String(format!("{lo}-{hi}")),
        }
    }

    pub(crate) fn to_nft_expr(&self) -> String {
        match *self {
            Self::Single(p) => p.to_string(),
            Self::Range(lo, hi) => format!("{lo}-{hi}"),
        }
    }
}

pub(crate) fn parse_strict_port_spec(raw: Option<&Value>) -> Option<PortSpec> {
    match raw? {
        Value::Number(n) => {
            let u = n.as_u64()?;
            if (1..=65535).contains(&u) {
                Some(PortSpec::Single(u as u16))
            } else {
                None
            }
        }
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            if let Some((lo_s, hi_s)) = t.split_once('-') {
                if lo_s.is_empty()
                    || hi_s.is_empty()
                    || !lo_s.bytes().all(|b| b.is_ascii_digit())
                    || !hi_s.bytes().all(|b| b.is_ascii_digit())
                {
                    return None;
                }
                let lo: u64 = lo_s.parse().ok()?;
                let hi: u64 = hi_s.parse().ok()?;
                if (1..=65535).contains(&lo) && (1..=65535).contains(&hi) && lo <= hi {
                    if lo == hi {
                        Some(PortSpec::Single(lo as u16))
                    } else {
                        Some(PortSpec::Range(lo as u16, hi as u16))
                    }
                } else {
                    None
                }
            } else {
                if !t.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                let u: u64 = t.parse().ok()?;
                if (1..=65535).contains(&u) {
                    Some(PortSpec::Single(u as u16))
                } else {
                    None
                }
            }
        }
        _ => None,
    }
}

pub(crate) fn parse_strict_direction(raw: Option<&Value>) -> Option<&'static str> {
    let s = match raw {
        None | Some(Value::Null) => "forward".to_string(),
        Some(Value::String(st)) if st.trim().is_empty() => "forward".to_string(),
        Some(Value::String(st)) => st.trim().to_ascii_lowercase(),
        _ => return None,
    };
    match s.as_str() {
        "forward" => Some("forward"),
        "input" => Some("input"),
        "both" => Some("both"),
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

// =============================================================================
// Curfew v2 Extended Group Fields (Backward-Compatible Defaults + Strict Write)
// =============================================================================

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct GroupSoftLimit {
    pub mode: &'static str,
    pub up_mbps: f64,
    pub down_mbps: f64,
    pub ct_limit: u32,
}

impl Default for GroupSoftLimit {
    fn default() -> Self {
        Self {
            mode: "off",
            up_mbps: 0.0,
            down_mbps: 0.0,
            ct_limit: 0,
        }
    }
}

impl GroupSoftLimit {
    pub(crate) fn to_json(&self) -> Value {
        json!({
            "mode": self.mode,
            "up_mbps": self.up_mbps,
            "down_mbps": self.down_mbps,
            "ct_limit": self.ct_limit,
        })
    }

    pub(crate) fn has_any_limit(&self) -> bool {
        self.up_mbps > 0.0 || self.down_mbps > 0.0 || self.ct_limit > 0
    }
}

pub(crate) fn sanitize_group_preset(raw: Option<&Value>) -> &'static str {
    match raw
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("kids") => "kids",
        Some("iot") => "iot",
        Some("guest") => "guest",
        Some("isolate") => "isolate",
        _ => "",
    }
}

fn parse_mode_strict(raw: Option<&Value>, field: &str) -> Result<&'static str, String> {
    match raw {
        None | Some(Value::Null) => Ok("off"),
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "" | "off" => Ok("off"),
            "always" => Ok("always"),
            "scheduled" => Ok("scheduled"),
            other => Err(format!(
                "invalid {field} '{other}' (expected off, always, or scheduled)"
            )),
        },
        _ => Err(format!("invalid {field} (expected off, always, or scheduled)")),
    }
}

pub(crate) fn parse_group_app_block_mode_lenient(raw: Option<&Value>) -> &'static str {
    parse_mode_strict(raw, "app_block_mode").unwrap_or("off")
}

pub(crate) fn parse_group_lan_isolate_mode_lenient(raw: Option<&Value>) -> &'static str {
    parse_mode_strict(raw, "lan_isolate_mode").unwrap_or("off")
}

pub(crate) fn parse_group_block_mode_lenient(raw: Option<&Value>) -> &'static str {
    parse_mode_strict(raw, "block_mode").unwrap_or("off")
}

/// Defense-in-depth check: returns true if an `ip saddr` / `ip6 saddr` match expression
/// (single IP or set `{ a, b }`) overlaps any CIDR in `trusted_proxies.json`.
fn match_expr_hits_trusted_proxy(mexpr: &str, proxies: &[ParsedCidr]) -> bool {
    if proxies.is_empty() {
        return false;
    }
    let Some(rest) = mexpr
        .strip_prefix("ip saddr ")
        .or_else(|| mexpr.strip_prefix("ip6 saddr "))
    else {
        return false;
    };
    let inner = rest.trim().trim_start_matches('{').trim_end_matches('}');
    inner
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .any(|ip| is_trusted_proxy_target(ip, proxies))
}

fn parse_f64_value(raw: &Value) -> Option<f64> {
    match raw {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        Value::Null => Some(0.0),
        _ => None,
    }
}

fn parse_group_soft_limit_strict(raw: &Value) -> Result<GroupSoftLimit, String> {
    if raw.is_null() {
        return Ok(GroupSoftLimit::default());
    }
    let Some(obj) = raw.as_object() else {
        return Err("soft_limit must be a JSON object".to_string());
    };
    let mode = parse_mode_strict(obj.get("mode"), "soft_limit.mode")?;
    let up_raw = match obj.get("up_mbps") {
        None => 0.0,
        Some(v) => parse_f64_value(v)
            .ok_or_else(|| "soft_limit.up_mbps must be a finite number".to_string())?,
    };
    let dn_raw = match obj.get("down_mbps") {
        None => 0.0,
        Some(v) => parse_f64_value(v)
            .ok_or_else(|| "soft_limit.down_mbps must be a finite number".to_string())?,
    };
    let ct_raw = match obj.get("ct_limit") {
        None => 0.0,
        Some(v) => parse_f64_value(v)
            .ok_or_else(|| "soft_limit.ct_limit must be a finite number".to_string())?,
    };
    Ok(GroupSoftLimit {
        mode,
        up_mbps: up_raw.clamp(0.0, 10000.0),
        down_mbps: dn_raw.clamp(0.0, 10000.0),
        ct_limit: ct_raw.clamp(0.0, 65535.0).floor() as u32,
    })
}

pub(crate) fn parse_group_soft_limit_lenient(raw: Option<&Value>) -> GroupSoftLimit {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return GroupSoftLimit::default();
    };
    let mode = parse_mode_strict(obj.get("mode"), "soft_limit.mode").unwrap_or("off");
    let up = obj
        .get("up_mbps")
        .and_then(parse_f64_value)
        .unwrap_or(0.0)
        .clamp(0.0, 10000.0);
    let dn = obj
        .get("down_mbps")
        .and_then(parse_f64_value)
        .unwrap_or(0.0)
        .clamp(0.0, 10000.0);
    let ct = obj
        .get("ct_limit")
        .and_then(parse_f64_value)
        .unwrap_or(0.0)
        .clamp(0.0, 65535.0)
        .floor() as u32;
    GroupSoftLimit {
        mode,
        up_mbps: up,
        down_mbps: dn,
        ct_limit: ct,
    }
}

fn parse_group_allow_dests_strict(raw: &Value) -> Result<Vec<String>, String> {
    if raw.is_null() {
        return Ok(Vec::new());
    }
    let tokens: Vec<String> = match raw {
        Value::Array(arr) => {
            let mut v = Vec::with_capacity(arr.len());
            for item in arr {
                let Some(s) = item.as_str() else {
                    return Err("allow_dests entries must be IP/CIDR strings".to_string());
                };
                let t = s.trim();
                if !t.is_empty() {
                    v.push(t.to_string());
                }
            }
            v
        }
        Value::String(s) => s
            .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_string)
            .collect(),
        _ => return Err("allow_dests must be an array of IP/CIDR strings".to_string()),
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for tok in tokens {
        let Some((norm, _)) = normalize_ip_or_cidr_family(&tok) else {
            return Err(format!("invalid allow_dests IP or CIDR: '{tok}'"));
        };
        if seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    if out.len() > MAX_ALLOW_DESTS {
        return Err(format!(
            "allow_dests supports at most {MAX_ALLOW_DESTS} entries"
        ));
    }
    Ok(out)
}

pub(crate) fn parse_group_allow_dests_lenient(raw: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let Some(arr) = raw.and_then(Value::as_array) else {
        return out;
    };
    for item in arr {
        if let Some(s) = item.as_str() {
            if let Some((norm, _)) = normalize_ip_or_cidr_family(s) {
                if seen.insert(norm.clone()) {
                    out.push(norm);
                    if out.len() >= MAX_ALLOW_DESTS {
                        break;
                    }
                }
            }
        }
    }
    out
}

fn is_safe_app_name(app: &str) -> bool {
    !app.is_empty()
        && app.len() <= 64
        && !app
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | '"' | ';' | '{' | '}' | '$' | '`' | '#'))
}

fn parse_group_blocked_apps_strict(raw: &Value) -> Result<Vec<String>, String> {
    if raw.is_null() {
        return Ok(Vec::new());
    }
    let tokens: Vec<String> = match raw {
        Value::Array(arr) => {
            let mut v = Vec::with_capacity(arr.len());
            for item in arr {
                let Some(s) = item.as_str() else {
                    return Err("blocked_apps entries must be app name strings".to_string());
                };
                let t = s.trim();
                if !t.is_empty() {
                    v.push(t.to_string());
                }
            }
            v
        }
        Value::String(s) => s
            .split([',', '\n', '\r'])
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_string)
            .collect(),
        _ => return Err("blocked_apps must be an array of app names".to_string()),
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for tok in tokens {
        if !is_safe_app_name(&tok) {
            return Err(format!("invalid blocked_apps entry: '{tok}'"));
        }
        if seen.insert(tok.clone()) {
            out.push(tok);
            if out.len() >= MAX_BLOCKED_APPS {
                break;
            }
        }
    }
    Ok(out)
}

pub(crate) fn parse_group_blocked_apps_lenient(raw: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let Some(arr) = raw.and_then(Value::as_array) else {
        return out;
    };
    for item in arr {
        if let Some(s) = item.as_str() {
            let t = s.trim();
            if is_safe_app_name(t) && seen.insert(t.to_string()) {
                out.push(t.to_string());
                if out.len() >= MAX_BLOCKED_APPS {
                    break;
                }
            }
        }
    }
    out
}

pub(crate) fn group_is_snoozed(grp: &Value, now: i64) -> bool {
    let until = val_u64_opt(grp.get("curfew_snooze_until")).unwrap_or(0);
    until > 0 && now >= 0 && (now as u64) < until
}

#[derive(Debug, Default)]
struct GroupExtraPatch {
    preset: Option<&'static str>,
    block_mode: Option<&'static str>,
    allow_dests: Option<Vec<String>>,
    soft_limit: Option<GroupSoftLimit>,
    blocked_apps: Option<Vec<String>>,
    app_block_mode: Option<&'static str>,
    lan_isolate_mode: Option<&'static str>,
    auto_enroll_unknown: Option<bool>,
    policy_ids: Option<Vec<u64>>,
}

#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct GroupPolicyFlags {
    pub has_sched_limit: bool,
    pub has_any_limit: bool,
    pub has_sched_app: bool,
    pub has_any_app: bool,
    pub has_any_lan_isolate: bool,
}

struct LanIsoMember {
    mac: String,
    matches: Vec<String>,
    allow_v4: Vec<String>,
    allow_v6: Vec<String>,
}

pub(crate) struct ZoraBlockRender {
    pub(crate) script: Option<String>,
    pub(crate) mac_count: usize,
    pub(crate) raw_ip4_count: usize,
    pub(crate) ip4_count: usize,
    pub(crate) raw_ip6_count: usize,
    pub(crate) ip6_count: usize,
    pub(crate) port_count: usize,
    pub(crate) lan_isolate_count: usize,
}

fn parse_group_extra(raw: Option<&Value>) -> Result<GroupExtraPatch, String> {
    let owned: Option<Value> = match raw {
        None | Some(Value::Null) => return Ok(GroupExtraPatch::default()),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return Ok(GroupExtraPatch::default());
            }
            let parsed: Value = serde_json::from_str(t)
                .map_err(|e| format!("invalid extra JSON: {e}"))?;
            if !parsed.is_object() {
                return Err("extra must be a JSON object".to_string());
            }
            Some(parsed)
        }
        Some(Value::Object(_)) => None,
        Some(_) => return Err("extra must be a JSON object or JSON string".to_string()),
    };

    let map = match (&owned, raw) {
        (Some(Value::Object(m)), _) => m,
        (None, Some(Value::Object(m))) => m,
        _ => return Ok(GroupExtraPatch::default()),
    };

    let mut patch = GroupExtraPatch::default();
    if let Some(v) = map.get("preset") {
        patch.preset = Some(sanitize_group_preset(Some(v)));
    }
    if let Some(v) = map.get("block_mode") {
        patch.block_mode = Some(parse_mode_strict(Some(v), "block_mode")?);
    }
    if let Some(v) = map.get("allow_dests") {
        patch.allow_dests = Some(parse_group_allow_dests_strict(v)?);
    }
    if let Some(v) = map.get("soft_limit") {
        patch.soft_limit = Some(parse_group_soft_limit_strict(v)?);
    }
    if let Some(v) = map.get("blocked_apps") {
        patch.blocked_apps = Some(parse_group_blocked_apps_strict(v)?);
    }
    if let Some(v) = map.get("app_block_mode") {
        patch.app_block_mode = Some(parse_mode_strict(Some(v), "app_block_mode")?);
    }
    if let Some(v) = map.get("lan_isolate_mode") {
        patch.lan_isolate_mode = Some(parse_mode_strict(Some(v), "lan_isolate_mode")?);
    }
    if let Some(v) = map.get("auto_enroll_unknown") {
        let b = val_bool_opt(Some(v))
            .ok_or_else(|| "auto_enroll_unknown must be a boolean".to_string())?;
        patch.auto_enroll_unknown = Some(b);
    }
    if let Some(v) = map.get("policy_ids") {
        patch.policy_ids = parse_id_list_opt(Some(v));
    }
    Ok(patch)
}

fn parse_group_extra_with_params(params: &Value) -> Result<GroupExtraPatch, String> {
    let mut patch = parse_group_extra(params.get("extra"))?;
    if patch.lan_isolate_mode.is_none() {
        if let Some(v) = params.get("lan_isolate_mode").filter(|v| !v.is_null()) {
            patch.lan_isolate_mode = Some(parse_mode_strict(Some(v), "lan_isolate_mode")?);
        }
    }
    Ok(patch)
}

fn apply_group_extra_patch(grp: &mut Map<String, Value>, patch: &GroupExtraPatch) {
    if let Some(preset) = patch.preset {
        grp.insert("preset".to_string(), Value::String(preset.to_string()));
    }
    if let Some(mode) = patch.block_mode {
        grp.insert("block_mode".to_string(), Value::String(mode.to_string()));
    }
    if let Some(ref dests) = patch.allow_dests {
        grp.insert("allow_dests".to_string(), json!(dests));
    }
    if let Some(ref sl) = patch.soft_limit {
        grp.insert("soft_limit".to_string(), sl.to_json());
    }
    if let Some(ref apps) = patch.blocked_apps {
        grp.insert("blocked_apps".to_string(), json!(apps));
    }
    if let Some(mode) = patch.app_block_mode {
        grp.insert(
            "app_block_mode".to_string(),
            Value::String(mode.to_string()),
        );
    }
    if let Some(mode) = patch.lan_isolate_mode {
        grp.insert(
            "lan_isolate_mode".to_string(),
            Value::String(mode.to_string()),
        );
    }
    if let Some(auto) = patch.auto_enroll_unknown {
        grp.insert("auto_enroll_unknown".to_string(), Value::Bool(auto));
    }
    if let Some(ref pids) = patch.policy_ids {
        grp.insert("policy_ids".to_string(), json!(pids));
    }
}

/// Shared MAC -> LAN IPv4 resolver that strictly enforces `whitelist.json` and
/// `trusted_proxies.json` exemptions for group `soft_limit` and `blocked_apps`.
pub(crate) struct GroupIpResolver {
    inv: MacIpInventory,
    whitelist: HashSet<String>,
    proxies: Vec<ParsedCidr>,
}

impl GroupIpResolver {
    pub(crate) fn resolve_lan_ipv4(&self, mac: &str, lan: &LanInfo) -> Option<String> {
        let norm = normalize_mac(mac)?;
        if self.whitelist.contains(&norm) {
            return None;
        }
        if self.inv.is_trusted_proxy_mac(&norm, &[], &self.proxies) {
            return None;
        }
        let cand = self
            .inv
            .leases
            .get(&norm)
            .and_then(|(ip, _)| non_empty_str(ip))
            .or_else(|| {
                self.inv
                    .statics
                    .get(&norm)
                    .and_then(|(ip, _)| non_empty_str(ip))
            })
            .or_else(|| {
                self.inv
                    .dev_by_mac
                    .get(&norm)
                    .and_then(|d| non_empty_str(&d.ip))
            })
            .or_else(|| self.inv.arp.get(&norm).and_then(|ip| non_empty_str(ip)))?;
        let v4: std::net::Ipv4Addr = cand.trim().parse().ok()?;
        let [a, _, _, _] = v4.octets();
        if a == 0 || a == 127 || a >= 224 {
            return None;
        }
        let ip_s = v4.to_string();
        if ip_s == lan.primary_ip || is_trusted_proxy_target(&ip_s, &self.proxies) {
            return None;
        }
        Some(ip_s)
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

/// Next local `08:00:00` Unix timestamp strictly after `now_ts`.
#[allow(deprecated)]
fn next_local_morning_ts(now_ts: i64) -> i64 {
    let t = now_ts as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut tm) };
    if ptr.is_null() {
        return now_ts + 8 * 3600;
    }
    tm.tm_hour = 8;
    tm.tm_min = 0;
    tm.tm_sec = 0;
    tm.tm_isdst = -1;
    let mut candidate = unsafe { libc::mktime(&mut tm) } as i64;
    if candidate <= now_ts {
        tm.tm_mday += 1;
        tm.tm_hour = 8;
        tm.tm_min = 0;
        tm.tm_sec = 0;
        tm.tm_isdst = -1;
        candidate = unsafe { libc::mktime(&mut tm) } as i64;
    }
    if candidate > now_ts {
        candidate
    } else {
        now_ts + 8 * 3600
    }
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

    pub(crate) fn load_whitelist_macs_fresh(&self) -> Vec<String> {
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

    pub(crate) fn whitelist_has_fresh(&self, mac: &str) -> bool {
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

    pub(crate) fn load_curfew_policies_map(&self) -> HashMap<u64, CurfewPolicy> {
        let doc = read_json_object_fresh(&self.state_path("curfew_policies.json"));
        let mut map = HashMap::new();
        if let Some(arr) = doc.get("policies").and_then(Value::as_array) {
            for item in arr {
                let Some(id) = val_u64_opt(item.get("id")) else {
                    continue;
                };
                if id > 0 {
                    map.insert(id, parse_curfew_policy_lenient(item));
                }
            }
        }
        map
    }

    pub(crate) fn build_curfew_public_policies(&self, policies: &[Value]) -> Vec<Value> {
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let (_, scheds) = self.load_seq_doc_fresh("schedule.json", "rules");
        let mut bound_groups_by_pid: HashMap<u64, Vec<String>> = HashMap::new();
        for g in &groups {
            let gname = g.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            if gname.is_empty() {
                continue;
            }
            for rule in parse_group_rules_lenient(g.get("rules")) {
                let entry = bound_groups_by_pid.entry(rule.policy_id).or_default();
                if !entry.contains(&gname) {
                    entry.push(gname.clone());
                }
            }
            for pid in parse_id_list_opt(g.get("policy_ids")).unwrap_or_default() {
                let entry = bound_groups_by_pid.entry(pid).or_default();
                if !entry.contains(&gname) {
                    entry.push(gname.clone());
                }
            }
        }
        let mut bound_scheds_by_pid: HashMap<u64, Vec<String>> = HashMap::new();
        for r in &scheds {
            let sname = r.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            if sname.is_empty() {
                continue;
            }
            for pid in parse_id_list_opt(r.get("policy_ids")).unwrap_or_default() {
                bound_scheds_by_pid.entry(pid).or_default().push(sname.clone());
            }
        }
        policies
            .iter()
            .filter_map(|raw| {
                let id = val_u64_opt(raw.get("id"))?;
                let mut obj = parse_curfew_policy_lenient(raw).to_json();
                if let Some(m) = obj.as_object_mut() {
                    m.insert("id".to_string(), json!(id));
                    m.insert(
                        "bound_groups".to_string(),
                        json!(bound_groups_by_pid.get(&id).cloned().unwrap_or_default()),
                    );
                    m.insert(
                        "bound_schedules".to_string(),
                        json!(bound_scheds_by_pid.get(&id).cloned().unwrap_or_default()),
                    );
                }
                Some(obj)
            })
            .collect()
    }

    pub(crate) fn build_sched_public_rules(&self, rules: &[Value], now_ts: i64) -> Vec<Value> {
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let pol_map = self.load_curfew_policies_map();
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
            for rule in parse_group_rules_lenient(grp.get("rules")) {
                if rule.when == "schedule" && rule.schedule_id > 0 {
                    let k = rule.schedule_id.to_string();
                    if seen_s.insert(k.clone()) && !gname.is_empty() {
                        bound_by_sid.entry(k).or_default().push(gname.clone());
                    }
                }
            }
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
            let pids = parse_id_list_opt(rule.get("policy_ids")).unwrap_or_default();
            let pnames: Vec<String> = pids
                .iter()
                .filter_map(|pid| pol_map.get(pid).map(|p| p.name.clone()))
                .collect();
            item.insert("policy_ids".to_string(), json!(pids));
            item.insert("policy_names".to_string(), json!(pnames));
            item.insert(
                "actions".to_string(),
                parse_schedule_actions_lenient(rule.get("actions")).to_json(),
            );
            insert_sched_mode_fields(&mut item, rule, now_ts);
            out.push(Value::Object(item));
        }
        out
    }

    pub(crate) fn group_schedule_active_now(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> bool {
        if group_is_snoozed(grp, now) {
            return false;
        }
        let mut bound: HashSet<String> = HashSet::new();
        if let Some(sids) = grp.get("schedules").and_then(Value::as_array) {
            for sid in sids {
                if let Some(k) = id_key_from_value(Some(sid)) {
                    bound.insert(k);
                }
            }
        }
        for rule in parse_group_rules_lenient(grp.get("rules")) {
            if rule.when == "schedule" && rule.schedule_id > 0 {
                bound.insert(rule.schedule_id.to_string());
            }
        }
        if bound.is_empty() {
            return false;
        }
        schedules.iter().any(|r| {
            id_key_from_value(r.get("id")).is_some_and(|k| bound.contains(&k))
                && sched_rule_active(r, now)
        })
    }

    pub(crate) fn group_active_policies_and_actions(
        &self,
        grp: &Value,
        schedules: &[Value],
        pol_map: &HashMap<u64, CurfewPolicy>,
        now: i64,
    ) -> (Vec<CurfewPolicy>, Vec<crate::schedule::ScheduleActions>) {
        if group_is_snoozed(grp, now) {
            return (Vec::new(), Vec::new());
        }
        let mut pols = Vec::new();
        let mut seen_pids = HashSet::new();
        // Unified Policy × Time rules (`grp.rules`)
        for rule in parse_group_rules_lenient(grp.get("rules")) {
            if !rule.is_active_at(schedules, now) {
                continue;
            }
            if seen_pids.insert(rule.policy_id) {
                if let Some(p) = pol_map.get(&rule.policy_id) {
                    pols.push(p.clone());
                }
            }
        }
        for pid in parse_id_list_opt(grp.get("policy_ids")).unwrap_or_default() {
            if seen_pids.insert(pid) {
                if let Some(p) = pol_map.get(&pid) {
                    pols.push(p.clone());
                }
            }
        }
        let mut actions = Vec::new();
        if let Some(sids) = grp.get("schedules").and_then(Value::as_array) {
            let bound: HashSet<String> = sids
                .iter()
                .filter_map(|sid| id_key_from_value(Some(sid)))
                .collect();
            if !bound.is_empty() {
                for r in schedules {
                    if !id_key_from_value(r.get("id")).is_some_and(|k| bound.contains(&k)) {
                        continue;
                    }
                    if !sched_rule_active(r, now) {
                        continue;
                    }
                    let rpids = parse_id_list_opt(r.get("policy_ids")).unwrap_or_default();
                    if !rpids.is_empty() {
                        for pid in rpids {
                            if seen_pids.insert(pid) {
                                if let Some(p) = pol_map.get(&pid) {
                                    pols.push(p.clone());
                                }
                            }
                        }
                    } else {
                        actions.push(parse_schedule_actions_lenient(r.get("actions")));
                    }
                }
            }
        }
        (pols, actions)
    }

    pub(crate) fn group_active_schedule_actions(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> Vec<crate::schedule::ScheduleActions> {
        let pol_map = self.load_curfew_policies_map();
        let (pols, mut acts) = self.group_active_policies_and_actions(grp, schedules, &pol_map, now);
        // Only schedule-origin actions or policy-origin actions count as active actions
        for p in pols {
            acts.push(p.to_schedule_actions());
        }
        acts
    }

    pub(crate) fn group_schedule_block_active_now(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> bool {
        if group_is_snoozed(grp, now) {
            return false;
        }
        let pol_map = self.load_curfew_policies_map();
        let Some(sids) = grp.get("schedules").and_then(Value::as_array) else {
            return false;
        };
        let bound: HashSet<String> = sids
            .iter()
            .filter_map(|sid| id_key_from_value(Some(sid)))
            .collect();
        if bound.is_empty() {
            return false;
        }
        schedules.iter().any(|r| {
            if !id_key_from_value(r.get("id")).is_some_and(|k| bound.contains(&k))
                || !sched_rule_active(r, now)
            {
                return false;
            }
            let rpids = parse_id_list_opt(r.get("policy_ids")).unwrap_or_default();
            if !rpids.is_empty() {
                rpids.iter().any(|pid| pol_map.get(pid).is_some_and(|p| p.block))
            } else {
                parse_schedule_actions_lenient(r.get("actions")).block
            }
        })
    }

    pub(crate) fn group_policy_block_active_now(
        &self,
        grp: &Value,
        pol_map: &HashMap<u64, CurfewPolicy>,
        sched_rules: &[Value],
        now: i64,
    ) -> bool {
        if group_is_snoozed(grp, now) {
            return false;
        }
        if parse_group_rules_lenient(grp.get("rules"))
            .iter()
            .any(|r| r.is_active_at(sched_rules, now) && pol_map.get(&r.policy_id).is_some_and(|p| p.block))
        {
            return true;
        }
        parse_id_list_opt(grp.get("policy_ids"))
            .unwrap_or_default()
            .iter()
            .any(|pid| pol_map.get(pid).is_some_and(|p| p.block))
    }

    pub(crate) fn group_effective_block_scope(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> &'static str {
        let base = normalize_policy(grp.get("policy"), "wan_only").scope;
        let rank = |s: &str| match s {
            "full_isolate" => 3u8,
            "infra_only" => 2u8,
            _ => 1u8,
        };
        let mut best: &'static str = match base {
            "full_isolate" => "full_isolate",
            "infra_only" => "infra_only",
            _ => "wan_only",
        };
        for act in self.group_active_schedule_actions(grp, schedules, now) {
            if act.block {
                if let Some(ov) = act.block_scope {
                    if rank(ov) > rank(best) {
                        best = ov;
                    }
                }
            }
        }
        best
    }

    pub(crate) fn group_effective_soft_limit(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> Option<(f64, f64, u32)> {
        let tighter_f64 = |a: f64, b: f64| -> f64 {
            if a > 0.0 && b > 0.0 {
                a.min(b)
            } else if a > 0.0 {
                a
            } else {
                b
            }
        };
        let tighter_u32 = |a: u32, b: u32| -> u32 {
            if a > 0 && b > 0 {
                a.min(b)
            } else if a > 0 {
                a
            } else {
                b
            }
        };

        let mut up = 0.0f64;
        let mut down = 0.0f64;
        let mut ct = 0u32;

        let sl = parse_group_soft_limit_lenient(grp.get("soft_limit"));
        if sl.has_any_limit() {
            let base_on = match sl.mode {
                "always" => true,
                // Legacy fallback: honor old `scheduled` only while a bound schedule is active
                "scheduled" => self.group_schedule_active_now(grp, schedules, now),
                _ => false,
            };
            if base_on {
                up = tighter_f64(up, sl.up_mbps);
                down = tighter_f64(down, sl.down_mbps);
                ct = tighter_u32(ct, sl.ct_limit);
            }
        }

        for act in self.group_active_schedule_actions(grp, schedules, now) {
            if act.has_limit() {
                up = tighter_f64(up, act.soft_limit_up);
                down = tighter_f64(down, act.soft_limit_down);
                ct = tighter_u32(ct, act.soft_limit_ct);
            }
        }

        if up > 0.0 || down > 0.0 || ct > 0 {
            Some((up, down, ct))
        } else {
            None
        }
    }

    pub(crate) fn group_effective_blocked_apps(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> Vec<String> {
        let mut seen: HashSet<String> = HashSet::new();
        let mut out: Vec<String> = Vec::new();
        let mut push = |app: &str| {
            if out.len() >= MAX_EFFECTIVE_BLOCKED_APPS {
                return;
            }
            let t = app.trim();
            if !t.is_empty() && seen.insert(t.to_ascii_lowercase()) {
                out.push(t.to_string());
            }
        };

        let base_apps = parse_group_blocked_apps_lenient(grp.get("blocked_apps"));
        if !base_apps.is_empty() {
            let base_on = match parse_group_app_block_mode_lenient(grp.get("app_block_mode")) {
                "always" => true,
                // Legacy fallback: honor old `scheduled` only while a bound schedule is active
                "scheduled" => self.group_schedule_active_now(grp, schedules, now),
                _ => false,
            };
            if base_on {
                for a in &base_apps {
                    push(a);
                }
            }
        }

        let mut active_group_ids: Vec<String> = Vec::new();
        for act in self.group_active_schedule_actions(grp, schedules, now) {
            for a in &act.blocked_apps {
                push(a);
            }
            active_group_ids.extend(act.blocked_app_groups);
        }
        if !active_group_ids.is_empty() {
            for a in self.resolve_app_group_ids(&active_group_ids) {
                push(&a);
            }
        }
        out
    }

    pub(crate) fn group_effective_lan_isolate(
        &self,
        grp: &Value,
        schedules: &[Value],
        now: i64,
    ) -> bool {
        let base_on = match parse_group_lan_isolate_mode_lenient(grp.get("lan_isolate_mode")) {
            "always" => true,
            "scheduled" => self.group_schedule_active_now(grp, schedules, now),
            _ => false,
        };
        if base_on {
            return true;
        }
        self.group_active_schedule_actions(grp, schedules, now)
            .iter()
            .any(|a| a.lan_isolate)
    }

    pub(crate) fn has_active_lan_isolate_at(&self, now_ts: i64) -> bool {
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        if groups.is_empty() {
            return false;
        }
        let (_, sched_rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        groups.iter().any(|g| {
            !split_macs_value(g.get("macs")).is_empty()
                && self.group_effective_lan_isolate(g, &sched_rules, now_ts)
        })
    }

    pub(crate) fn build_group_ip_resolver(&self) -> GroupIpResolver {
        let inv = self.load_mac_ip_inventory(None);
        let whitelist: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
        let proxies = self.load_trusted_proxies_fresh();
        GroupIpResolver {
            inv,
            whitelist,
            proxies,
        }
    }

    /// Snapshot every currently known MAC (active LAN neighbors/ARP/leases/statics/devices,
    /// `names.json`, `whitelist.json`, `known_devices.json`, and all existing groups) so
    /// enabling `auto_enroll_unknown` never retroactively enrolls existing home devices.
    fn snapshot_known_macs_for_baseline(&self, groups: &[Value]) -> Vec<String> {
        let mut set: BTreeSet<String> = BTreeSet::new();
        for a in read_arp_entries(&self.cfg.arp_path) {
            if let Some(m) = normalize_mac(&a.mac) {
                set.insert(m);
            }
        }
        for l in read_dhcp_leases(&self.cfg.leases_path) {
            if let Some(m) = normalize_mac(&l.mac) {
                set.insert(m);
            }
        }
        for s in read_uci_static_hosts(&self.cfg.dhcp_uci_path) {
            if let Some(m) = normalize_mac(&s.mac) {
                set.insert(m);
            }
        }
        for dev in self.collect_devices_readonly() {
            if let Some(m) = normalize_mac(&dev.mac) {
                set.insert(m);
            }
            for alias in &dev.aliases {
                if let Some(am) = normalize_mac(alias) {
                    set.insert(am);
                }
            }
        }
        for (raw_mac, _) in read_json_object_fresh(&self.state_path("names.json")) {
            if let Some(m) = normalize_mac(&raw_mac) {
                set.insert(m);
            }
        }
        for m in self.load_whitelist_macs_fresh() {
            set.insert(m);
        }
        for (raw_mac, _) in read_json_object_fresh(&self.state_path("known_devices.json")) {
            if let Some(m) = normalize_mac(&raw_mac) {
                set.insert(m);
            }
        }
        for grp in groups {
            for m in split_macs_value(grp.get("macs")) {
                set.insert(m);
            }
        }
        set.into_iter().collect()
    }

    /// Auto-enroll brand-new unknown LAN MACs into groups with `auto_enroll_unknown == true`,
    /// strictly exempting baseline MACs, named devices (`names.json`), whitelisted MACs,
    /// existing group members, and trusted proxies.
    pub(crate) async fn auto_enroll_unknown_devices(&self) -> usize {
        if self.cfg.read_only {
            return 0;
        }
        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let any_auto = groups.iter().any(|g| {
            g.get("auto_enroll_unknown")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        });
        if !any_auto {
            return 0;
        }

        let whitelist: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
        let named: HashSet<String> = read_json_object_fresh(&self.state_path("names.json"))
            .into_iter()
            .filter_map(|(k, v)| {
                let has_name = v
                    .as_str()
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(!v.is_null());
                if has_name {
                    normalize_mac(&k)
                } else {
                    None
                }
            })
            .collect();
        let proxies = self.load_trusted_proxies_fresh();
        let inv = self.load_mac_ip_inventory(None);

        let mut active_macs: BTreeSet<String> = BTreeSet::new();
        for m in inv.arp.keys() {
            active_macs.insert(m.clone());
        }
        for m in inv.leases.keys() {
            active_macs.insert(m.clone());
        }
        for (m, dev) in &inv.dev_by_mac {
            if dev.online {
                active_macs.insert(m.clone());
            }
        }

        let mut all_group_macs: HashSet<String> = HashSet::new();
        for grp in &groups {
            for m in split_macs_value(grp.get("macs")) {
                all_group_macs.insert(m);
            }
        }

        let mut groups_dirty = false;
        let mut enrolled_total = 0usize;
        let mut enrolled_alerts: Vec<(String, String, String)> = Vec::new();

        for grp in &mut groups {
            let Some(obj) = grp.as_object_mut() else {
                continue;
            };
            let mut macs = split_macs_value(obj.get("macs"));
            let mac_set: HashSet<String> = macs.iter().cloned().collect();
            let old_auto = split_macs_value(obj.get("auto_enrolled_macs"));
            let mut auto_enrolled: Vec<String> = old_auto
                .iter()
                .filter(|m| mac_set.contains(*m) && !whitelist.contains(*m))
                .cloned()
                .collect();
            if auto_enrolled != old_auto {
                obj.insert("auto_enrolled_macs".to_string(), json!(auto_enrolled));
                groups_dirty = true;
            }

            if obj
                .get("auto_enroll_unknown")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                let baseline: HashSet<String> = split_macs_value(obj.get("auto_enroll_baseline"))
                    .into_iter()
                    .collect();
                let gname = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let mut grp_added = 0usize;
                for mac in &active_macs {
                    if whitelist.contains(mac)
                        || named.contains(mac)
                        || all_group_macs.contains(mac)
                        || baseline.contains(mac)
                        || inv.is_trusted_proxy_mac(mac, &[], &proxies)
                    {
                        continue;
                    }
                    macs.push(mac.clone());
                    if !auto_enrolled.contains(mac) {
                        auto_enrolled.push(mac.clone());
                    }
                    all_group_macs.insert(mac.clone());
                    grp_added += 1;
                    enrolled_total += 1;
                    let dev_ip = inv
                        .arp
                        .get(mac)
                        .or_else(|| inv.leases.get(mac).map(|(ip, _)| ip))
                        .cloned()
                        .unwrap_or_default();
                    enrolled_alerts.push((mac.clone(), dev_ip, gname.clone()));
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "curfew",
                        &format!("auto-enrolled unknown MAC {mac} into group '{gname}'"),
                    );
                }
                if grp_added > 0 {
                    obj.insert("macs".to_string(), json!(macs));
                    obj.insert("auto_enrolled_macs".to_string(), json!(auto_enrolled));
                    groups_dirty = true;
                }
            }
        }

        if groups_dirty {
            let _ = self.save_seq_doc("groups.json", "groups", gseq, groups);
        }
        if enrolled_total > 0 {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
            let _ = self.reconcile_zora_block().await;
            let _ = self.reconcile_zora_limit().await;
            let _ = self.reconcile_zora_tag().await;
            for (mac, ip, gname) in enrolled_alerts {
                if self.claim_new_device_notify(&mac) {
                    let title = format!("发现新设备: {mac}");
                    let mut parts = vec![format!("MAC: {mac}")];
                    if !ip.is_empty() {
                        parts.push(format!("IP: {ip}"));
                    }
                    if !gname.is_empty() {
                        parts.push(format!("已自动加入分组: {gname}"));
                    }
                    self.dispatch_notify_event("new_device", &title, &parts.join(" · "))
                        .await;
                }
            }
        }
        enrolled_total
    }

    /// Inspect `groups.json` for scheduled/always soft_limit, app_block, or lan_isolate policies so
    /// `rpc_tick` and `rpc_sync` refresh `zora_block` / `zora_limit` / `zora_tag` without unnecessary work.
    pub(crate) fn groups_policy_flags(&self) -> GroupPolicyFlags {
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let (_, schedules) = self.load_seq_doc_fresh("schedule.json", "rules");
        let pol_map = self.load_curfew_policies_map();
        let mut flags = GroupPolicyFlags::default();
        for p in pol_map.values() {
            if p.has_limit() {
                flags.has_sched_limit = true;
                flags.has_any_limit = true;
            }
            if !p.blocked_apps.is_empty() || !p.blocked_app_groups.is_empty() {
                flags.has_sched_app = true;
                flags.has_any_app = true;
            }
            if p.lan_isolate {
                flags.has_any_lan_isolate = true;
            }
        }
        for r in &schedules {
            let acts = parse_schedule_actions_lenient(r.get("actions"));
            if acts.has_limit() {
                flags.has_sched_limit = true;
                flags.has_any_limit = true;
            }
            if !acts.blocked_apps.is_empty() || !acts.blocked_app_groups.is_empty() {
                flags.has_sched_app = true;
                flags.has_any_app = true;
            }
            if acts.lan_isolate {
                flags.has_any_lan_isolate = true;
            }
        }
        for grp in &groups {
            let sl = parse_group_soft_limit_lenient(grp.get("soft_limit"));
            if sl.has_any_limit() {
                if sl.mode == "scheduled" {
                    flags.has_sched_limit = true;
                    flags.has_any_limit = true;
                } else if sl.mode == "always" {
                    flags.has_any_limit = true;
                }
            }
            let apps = parse_group_blocked_apps_lenient(grp.get("blocked_apps"));
            if !apps.is_empty() {
                let am = parse_group_app_block_mode_lenient(grp.get("app_block_mode"));
                if am == "scheduled" {
                    flags.has_sched_app = true;
                    flags.has_any_app = true;
                } else if am == "always" {
                    flags.has_any_app = true;
                }
            }
            let lm = parse_group_lan_isolate_mode_lenient(grp.get("lan_isolate_mode"));
            if lm != "off" && !split_macs_value(grp.get("macs")).is_empty() {
                flags.has_any_lan_isolate = true;
            }
        }
        flags
    }

    // =========================================================================
    // Declarative Standalone `table inet zora_block` Renderer & Reconciler
    // =========================================================================

    #[allow(dead_code)]
    pub(crate) fn render_zora_block_nft(&self) -> ZoraBlockRender {
        self.render_zora_block_nft_at(now_unix_secs() as i64)
    }

    fn render_zora_block_nft_at(&self, now_ts: i64) -> ZoraBlockRender {
        let blocked = read_json_object_fresh(&self.state_path("blocked.json"));
        let blocked_ips = read_json_object_fresh(&self.state_path("blocked_ips.json"));
        let (_, port_rules) = self.load_seq_doc_fresh("ports.json", "rules");
        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let (_, sched_rules) = self.load_seq_doc_fresh("schedule.json", "rules");
        let pol_map = self.load_curfew_policies_map();
        let quota_enf = self.active_quota_enforcement(now_ts);
        let proxies = self.load_trusted_proxies_fresh();
        let any_lan_iso_group = groups.iter().any(|g| {
            !split_macs_value(g.get("macs")).is_empty()
                && self.group_effective_lan_isolate(g, &sched_rules, now_ts)
        });
        let inventory = if any_lan_iso_group
            || (!proxies.is_empty()
                && (!blocked.is_empty()
                    || !port_rules.is_empty()
                    || !quota_enf.block_macs.is_empty()
                    || !pol_map.is_empty()))
        {
            Some(self.load_mac_ip_inventory(Some(&blocked)))
        } else {
            None
        };

        // Helper: gather combined IPv4/IPv6 allow_dests ranges from group baseline + active CurfewPolicies.
        type AllowDestRanges = (Vec<(u32, u32)>, Vec<(u128, u128)>);
        let collect_group_allow_dest_ranges = |grp: &Value| -> AllowDestRanges {
            let mut dests = parse_group_allow_dests_lenient(grp.get("allow_dests"));
            let (active_pols, _) =
                self.group_active_policies_and_actions(grp, &sched_rules, &pol_map, now_ts);
            for p in &active_pols {
                for d in &p.allow_dests {
                    if !dests.iter().any(|x| x == d) {
                        dests.push(d.clone());
                    }
                }
            }
            let mut gv4 = Vec::new();
            let mut gv6 = Vec::new();
            for d in &dests {
                if let Some((norm, is_v6)) = normalize_ip_or_cidr_family(d) {
                    if is_v6 {
                        if let Some(r) = parse_v6_cidr_range(&norm) {
                            gv6.push(r);
                        }
                    } else if let Some(r) = parse_v4_cidr_range(&norm) {
                        gv4.push(r);
                    }
                }
            }
            (gv4, gv6)
        };

        // Collect per-MAC `allow_dests` (coalesced IPv4/IPv6 sets) from groups.json + active policies so
        // wan_only / infra_only curfew blocks allow whitelisted WAN/local destinations.
        let mut raw_allow_dests: HashMap<String, AllowDestRanges> = HashMap::new();
        for grp in &groups {
            let gmacs = split_macs_value(grp.get("macs"));
            if gmacs.is_empty() {
                continue;
            }
            let (gv4, gv6) = collect_group_allow_dest_ranges(grp);
            if gv4.is_empty() && gv6.is_empty() {
                continue;
            }
            for mac in gmacs {
                let entry = raw_allow_dests.entry(mac).or_default();
                entry.0.extend_from_slice(&gv4);
                entry.1.extend_from_slice(&gv6);
            }
        }
        let mac_allow_dests: HashMap<String, (Vec<String>, Vec<String>)> = raw_allow_dests
            .into_iter()
            .map(|(m, (v4r, v6r))| (m, (coalesce_v4_ranges(v4r), coalesce_v6_ranges(v6r))))
            .collect();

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
        // Merge exceeded app-duration quota `block` MACs declaratively as wan_only (never
        // mutates blocked.json and never downgrades an existing manual full_isolate ban).
        for (raw_mac, resolved_ip) in &quota_enf.block_macs {
            let Some(mac) = normalize_mac(raw_mac) else {
                continue;
            };
            if let Some(ref inv) = inventory {
                if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                    continue;
                }
            }
            mac_entries
                .entry(mac)
                .or_insert_with(|| (normalize_policy(None, "wan_only"), resolved_ip.clone()));
        }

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

        // Collect active `lan_isolate` group members ("Allow Internet / Block LAN & Router").
        // Exemptions:
        // - `whitelist.json` MACs
        // - `trusted_proxies.json` IPs/MACs (non-negotiable redline)
        // - MACs already present in `blocked.json` (`user_pre_*` takes unambiguous precedence)
        let mut lan_iso_resolved: Vec<LanIsoMember> = Vec::new();
        if any_lan_iso_group {
            let whitelist: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
            let mut lan_iso_candidates: BTreeMap<String, AllowDestRanges> = BTreeMap::new();
            for grp in &groups {
                if !self.group_effective_lan_isolate(grp, &sched_rules, now_ts) {
                    continue;
                }
                let gmacs = split_macs_value(grp.get("macs"));
                if gmacs.is_empty() {
                    continue;
                }
                let (gv4, gv6) = collect_group_allow_dest_ranges(grp);
                for mac in gmacs {
                    if whitelist.contains(&mac) || mac_entries.contains_key(&mac) {
                        continue;
                    }
                    let entry = lan_iso_candidates.entry(mac).or_default();
                    entry.0.extend_from_slice(&gv4);
                    entry.1.extend_from_slice(&gv6);
                }
            }

            for (mac, (v4r, v6r)) in lan_iso_candidates {
                if let Some(ref inv) = inventory {
                    if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                        continue;
                    }
                }
                let mut matches = resolve_matches(&mac, None);
                if matches.is_empty() {
                    // Fallback for unobserved IP-mode / Docker MACs present in leases/statics/ARP
                    if let Some(ref inv) = inventory {
                        let fallback_ip = inv
                            .leases
                            .get(&mac)
                            .and_then(|(ip, _)| non_empty_str(ip))
                            .or_else(|| inv.statics.get(&mac).and_then(|(ip, _)| non_empty_str(ip)))
                            .or_else(|| {
                                inv.dev_by_mac.get(&mac).and_then(|d| non_empty_str(&d.ip))
                            })
                            .or_else(|| inv.arp.get(&mac).and_then(|ip| non_empty_str(ip)));
                        if let Some(ip) = fallback_ip {
                            if !is_trusted_proxy_target(ip, &proxies) {
                                matches = resolve_matches(&mac, Some(ip));
                            }
                        }
                    }
                }
                matches.retain(|mexpr| !match_expr_hits_trusted_proxy(mexpr, &proxies));
                if matches.is_empty() {
                    continue;
                }
                lan_iso_resolved.push(LanIsoMember {
                    mac,
                    matches,
                    allow_v4: coalesce_v4_ranges(v4r),
                    allow_v6: coalesce_v6_ranges(v6r),
                });
            }
        }

        // Collect & validate active port rules — defense-in-depth skips whitelisted & trusted proxy MACs.
        let wl_macs: HashSet<String> = if !port_rules.is_empty() || !pol_map.is_empty() {
            self.load_whitelist_macs_fresh().into_iter().collect()
        } else {
            HashSet::new()
        };
        let mut active_ports: Vec<(u64, String, &'static str, PortSpec, &'static str)> = Vec::new();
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
            if wl_macs.contains(&mac) {
                continue;
            }
            if let Some(ref inv) = inventory {
                if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                    continue;
                }
            }
            let Some(proto) = parse_strict_proto(obj.get("proto")) else {
                continue;
            };
            let Some(port) = parse_strict_port_spec(obj.get("port")) else {
                continue;
            };
            let direction = parse_strict_direction(obj.get("direction")).unwrap_or("forward");
            let id = val_u64_opt(obj.get("id")).unwrap_or(0);
            active_ports.push((id, mac, proto, port, direction));
        }

        // Also compile port rules attached to active group/schedule curfew policies (`curfew_policies.json`).
        if !pol_map.is_empty() {
            let mut seen_pol_port: HashSet<(String, &'static str, &'static str, String)> =
                HashSet::new();
            for grp in &groups {
                let (eff_pols, _) =
                    self.group_active_policies_and_actions(grp, &sched_rules, &pol_map, now_ts);
                let gmacs = split_macs_value(grp.get("macs"));
                for pol in eff_pols {
                    if pol.ports.is_empty() {
                        continue;
                    }
                    for pe in &pol.ports {
                        let Some(proto) = parse_strict_proto(Some(&Value::String(pe.proto.to_string()))) else {
                            continue;
                        };
                        let Some(pspec) = parse_strict_port_spec(Some(&Value::String(pe.port.clone()))) else {
                            continue;
                        };
                        let dir = parse_strict_direction(Some(&Value::String(pe.direction.to_string())))
                            .unwrap_or("forward");
                        for raw_m in &gmacs {
                            let Some(mac) = normalize_mac(raw_m) else {
                                continue;
                            };
                            if wl_macs.contains(&mac) {
                                continue;
                            }
                            if let Some(ref inv) = inventory {
                                if inv.is_trusted_proxy_mac(&mac, &[], &proxies) {
                                    continue;
                                }
                            }
                            if seen_pol_port.insert((mac.clone(), proto, dir, pe.port.clone())) {
                                active_ports.push((0, mac, proto, pspec.clone(), dir));
                            }
                        }
                    }
                }
            }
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
        let lan_isolate_count = lan_iso_resolved.len();

        if mac_count == 0
            && port_count == 0
            && ip4_count == 0
            && ip6_count == 0
            && lan_isolate_count == 0
        {
            return ZoraBlockRender {
                script: None,
                mac_count: 0,
                raw_ip4_count: 0,
                ip4_count: 0,
                raw_ip6_count: 0,
                ip6_count: 0,
                port_count: 0,
                lan_isolate_count: 0,
            };
        }

        // Sanitize LAN devices for `oifname != ...` curfew/schedule LAN management preservation
        // and `lan_isolate` routed LAN/VLAN rejection.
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

        // Chain: user_port_input (optional — emitted only when input/both port rules exist)
        let active_input_ports: Vec<_> = active_ports
            .iter()
            .filter(|(_, _, _, _, dir)| *dir == "input" || *dir == "both")
            .collect();
        if !active_input_ports.is_empty() {
            lines.push(String::new());
            lines.push("chain user_port_input {".to_string());
            lines.push("\ttype filter hook input priority -1; policy accept;".to_string());
            for (id, mac, proto, port, _) in &active_input_ports {
                let pexpr = port.to_nft_expr();
                for mexpr in resolve_matches(mac, None) {
                    match *proto {
                        "tcp" => lines.push(format!(
                            "\t{mexpr} tcp dport {pexpr} counter drop comment \"zora-port:{id}\""
                        )),
                        "udp" => lines.push(format!(
                            "\t{mexpr} udp dport {pexpr} counter drop comment \"zora-port:{id}\""
                        )),
                        _ => lines.push(format!(
                            "\t{mexpr} meta l4proto {{ tcp, udp }} th dport {pexpr} counter drop comment \"zora-port:{id}\""
                        )),
                    }
                }
            }
            lines.push("}".to_string());
        }

        // Chain: user_port_forward (optional — emitted only when forward/both port rules exist)
        let active_forward_ports: Vec<_> = active_ports
            .iter()
            .filter(|(_, _, _, _, dir)| *dir == "forward" || *dir == "both")
            .collect();
        if !active_forward_ports.is_empty() {
            lines.push(String::new());
            lines.push("chain user_port_forward {".to_string());
            lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
            for (id, mac, proto, port, _) in &active_forward_ports {
                let pexpr = port.to_nft_expr();
                for mexpr in resolve_matches(mac, None) {
                    match *proto {
                        "tcp" => lines.push(format!(
                            "\t{mexpr} tcp dport {pexpr} counter drop comment \"zora-port:{id}\""
                        )),
                        "udp" => lines.push(format!(
                            "\t{mexpr} udp dport {pexpr} counter drop comment \"zora-port:{id}\""
                        )),
                        _ => lines.push(format!(
                            "\t{mexpr} meta l4proto {{ tcp, udp }} th dport {pexpr} counter drop comment \"zora-port:{id}\""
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
            let allow_pair = if pol.scope == "wan_only" || pol.scope == "infra_only" {
                mac_allow_dests.get(mac)
            } else {
                None
            };
            for mexpr in resolve_matches(mac, entry_ip.as_deref()) {
                if let Some((v4s, v6s)) = allow_pair {
                    let is_v4_only = mexpr.starts_with("ip saddr ");
                    let is_v6_only = mexpr.starts_with("ip6 saddr ");
                    if !v4s.is_empty() && !is_v6_only {
                        let list: Vec<&str> = v4s.iter().map(String::as_str).collect();
                        lines.push(format!(
                            "\t{mexpr} ip daddr {{ {} }} accept comment \"zora-allow:{mac}\"",
                            list.join(", ")
                        ));
                    }
                    if !v6s.is_empty() && !is_v4_only {
                        let list: Vec<&str> = v6s.iter().map(String::as_str).collect();
                        lines.push(format!(
                            "\t{mexpr} ip6 daddr {{ {} }} accept comment \"zora-allow:{mac}\"",
                            list.join(", ")
                        ));
                    }
                }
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

        // Chains: lan_isolate ("Allow Internet / Block LAN & Router Local Access").
        // Uses shared base-less helper chains so rules stay O(N) compact.
        // CRITICAL for honk eBPF TPROXY coexistence: `lan_iso_input_filter` returns
        // immediately for `fib daddr type != local`, so external unicast TPROXY flows
        // entering the `input` hook are NEVER disrupted.
        if !lan_iso_resolved.is_empty() {
            lines.push(String::new());
            lines.push("chain lan_iso_input_filter {".to_string());
            lines.push("\tfib daddr type != local return".to_string());
            lines.push("\tct state established,related accept".to_string());
            lines.push("\tudp dport { 67, 68, 546, 547 } accept".to_string());
            lines.push(
                "\ticmpv6 type { nd-router-solicit, nd-neighbor-solicit, nd-neighbor-advert } accept"
                    .to_string(),
            );
            lines.push("\tmeta l4proto { tcp, udp } th dport 53 accept".to_string());
            lines.push("\tcounter reject".to_string());
            lines.push("}".to_string());

            lines.push(String::new());
            lines.push("chain user_lan_iso_input {".to_string());
            lines.push("\ttype filter hook input priority -1; policy accept;".to_string());
            for m in &lan_iso_resolved {
                for mexpr in &m.matches {
                    lines.push(format!(
                        "\t{mexpr} jump lan_iso_input_filter comment \"zora-lan-iso:{}\"",
                        m.mac
                    ));
                }
            }
            lines.push("}".to_string());

            lines.push(String::new());
            lines.push("chain lan_iso_fwd_filter {".to_string());
            lines.push("\tct state established,related accept".to_string());
            lines.push(
                "\tip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } counter reject"
                    .to_string(),
            );
            lines.push("\tip6 daddr { fc00::/7, fe80::/10 } counter reject".to_string());
            lines.push(format!("\toifname {oif_expr} counter reject"));
            lines.push("}".to_string());

            lines.push(String::new());
            lines.push("chain user_lan_iso_forward {".to_string());
            lines.push("\ttype filter hook forward priority -1; policy accept;".to_string());
            for m in &lan_iso_resolved {
                for mexpr in &m.matches {
                    let is_v4_only = mexpr.starts_with("ip saddr ");
                    let is_v6_only = mexpr.starts_with("ip6 saddr ");
                    if !m.allow_v4.is_empty() && !is_v6_only {
                        let list: Vec<&str> = m.allow_v4.iter().map(String::as_str).collect();
                        lines.push(format!(
                            "\t{mexpr} ip daddr {{ {} }} accept comment \"zora-lan-iso-allow:{}\"",
                            list.join(", "),
                            m.mac
                        ));
                    }
                    if !m.allow_v6.is_empty() && !is_v4_only {
                        let list: Vec<&str> = m.allow_v6.iter().map(String::as_str).collect();
                        lines.push(format!(
                            "\t{mexpr} ip6 daddr {{ {} }} accept comment \"zora-lan-iso-allow:{}\"",
                            list.join(", "),
                            m.mac
                        ));
                    }
                    lines.push(format!(
                        "\t{mexpr} jump lan_iso_fwd_filter comment \"zora-lan-iso:{}\"",
                        m.mac
                    ));
                }
            }
            lines.push("}".to_string());
        }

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

        ZoraBlockRender {
            script: Some(lines.join("\n")),
            mac_count,
            raw_ip4_count,
            ip4_count,
            raw_ip6_count,
            ip6_count,
            port_count,
            lan_isolate_count,
        }
    }

    /// Recompute standalone `table inet zora_block` declaratively from current JSON state,
    /// persist `self.cfg.rule_file` (`0o644`, LF), and atomically apply via `nft -f -`
    /// WITHOUT EVER invoking `fw4 reload` or touching `table inet fw4`.
    pub(crate) async fn reconcile_zora_block(&self) -> Result<Value, String> {
        self.reconcile_zora_block_at(now_unix_secs() as i64).await
    }

    pub(crate) async fn reconcile_zora_block_at(&self, now_ts: i64) -> Result<Value, String> {
        let nft_lock = state_file_lock(&self.cfg.rule_file);
        let _nft_guard = nft_lock.lock().await;
        let rendered = self.render_zora_block_nft_at(now_ts);
        let rule_file_str = self.cfg.rule_file.to_string_lossy().into_owned();

        match rendered.script {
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
                    "lan_isolate_count": 0,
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
                if rendered.raw_ip4_count != rendered.ip4_count
                    || rendered.raw_ip6_count != rendered.ip6_count
                {
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "firewall",
                        &format!(
                            "zora_block coalesced: v4={}(raw={}) v6={}(raw={})",
                            rendered.ip4_count,
                            rendered.raw_ip4_count,
                            rendered.ip6_count,
                            rendered.raw_ip6_count
                        ),
                    );
                }
                Ok(json!({
                    "active": true,
                    "applied": applied,
                    "mac_count": rendered.mac_count,
                    "raw_ip4_count": rendered.raw_ip4_count,
                    "ip4_count": rendered.ip4_count,
                    "raw_ip6_count": rendered.raw_ip6_count,
                    "ip6_count": rendered.ip6_count,
                    "port_count": rendered.port_count,
                    "lan_isolate_count": rendered.lan_isolate_count,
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
        let blocked_lock = state_file_lock(&blocked_path);
        let (entry_val, resolved_ip, final_exp, source) = {
            let _blocked_guard = blocked_lock.lock().await;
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
            (entry_val, resolved_ip, final_exp, source)
        };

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
        let blocked_lock = state_file_lock(&blocked_path);
        let old_ip = {
            let _blocked_guard = blocked_lock.lock().await;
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
            old_ip
        };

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

        {
            let blocked_lock = state_file_lock(&blocked_path);
            let _blocked_guard = blocked_lock.lock().await;
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(Map::new()), 0o600) {
                return err_msg(&format!("cannot write state: {e}"));
            }
            self.temp_ban_mono_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .retain(|k, _| !k.starts_with("mac:"));
            self.invalidate_path(&blocked_path);
        }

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
        let removed_macs = {
            let blocked_lock = state_file_lock(&blocked_path);
            let _blocked_guard = blocked_lock.lock().await;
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
            removed_macs
        };

        let ip_path = self.state_path("blocked_ips.json");
        let removed_ips = {
            let ip_lock = state_file_lock(&ip_path);
            let _ip_guard = ip_lock.lock().await;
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
            removed_ips
        };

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
            let total_expired = removed_macs.len() + removed_ips.len();
            let mut targets: Vec<&str> = removed_macs
                .iter()
                .chain(removed_ips.iter())
                .take(10)
                .map(String::as_str)
                .collect();
            let more = total_expired.saturating_sub(targets.len());
            let mut summary = targets.join(", ");
            if more > 0 {
                summary.push_str(&format!(" 等共 {total_expired} 项"));
            }
            targets.clear();
            let title = format!("临时封禁到期释放 ({total_expired})");
            let body = format!(
                "已释放 {} 个 MAC、{} 个 IP: {summary}",
                removed_macs.len(),
                removed_ips.len()
            );
            self.dispatch_notify_event("expire", &title, &body).await;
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
        let mut block_reconciled = false;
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
            block_reconciled = true;
        }

        // Prune newly whitelisted MAC from any group's `auto_enrolled_macs` and check if
        // group soft_limit/app_block/lan_isolate reconciliation is needed.
        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let mut g_changed = false;
        let mut in_group_policy = false;
        let mut in_lan_isolate = false;
        for grp in &mut groups {
            let Some(obj) = grp.as_object_mut() else {
                continue;
            };
            let gmacs = split_macs_value(obj.get("macs"));
            if gmacs.iter().any(|m| m == &mac) {
                let sl = parse_group_soft_limit_lenient(obj.get("soft_limit"));
                let am = parse_group_app_block_mode_lenient(obj.get("app_block_mode"));
                let lm = parse_group_lan_isolate_mode_lenient(obj.get("lan_isolate_mode"));
                if (sl.mode != "off" && sl.has_any_limit())
                    || (am != "off"
                        && !parse_group_blocked_apps_lenient(obj.get("blocked_apps")).is_empty())
                {
                    in_group_policy = true;
                }
                if lm != "off" {
                    in_lan_isolate = true;
                }
            }
            let old_auto = split_macs_value(obj.get("auto_enrolled_macs"));
            let new_auto: Vec<String> = old_auto.iter().filter(|m| *m != &mac).cloned().collect();
            if new_auto != old_auto {
                obj.insert("auto_enrolled_macs".to_string(), json!(new_auto));
                g_changed = true;
            }
        }
        if g_changed {
            let _ = self.save_seq_doc("groups.json", "groups", gseq, groups);
        }
        if in_lan_isolate && !block_reconciled {
            let _ = self.reconcile_zora_block().await;
        }
        if in_group_policy {
            let _ = self.reconcile_zora_limit().await;
            let _ = self.reconcile_zora_tag().await;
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

        let (_, groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let in_lan_isolate = groups.iter().any(|g| {
            parse_group_lan_isolate_mode_lenient(g.get("lan_isolate_mode")) != "off"
                && split_macs_value(g.get("macs")).iter().any(|m| m == &mac)
        });
        if in_lan_isolate {
            let _ = self.reconcile_zora_block().await;
        }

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

        let extra_patch = match parse_group_extra_with_params(params) {
            Ok(p) => p,
            Err(e) => return err_msg(&e),
        };

        let (mut seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        seq += 1;
        let macs = split_macs_value(params.get("macs"));
        let schedules = norm_sched_ids(params.get("schedules"));
        let policy = normalize_policy(params.get("policy"), "wan_only").to_json();

        let preset = extra_patch.preset.unwrap_or("");
        let allow_dests = extra_patch.allow_dests.clone().unwrap_or_default();
        let soft_limit = extra_patch.soft_limit.clone().unwrap_or_default();
        let blocked_apps = extra_patch.blocked_apps.clone().unwrap_or_default();
        let app_block_mode = extra_patch.app_block_mode.unwrap_or("off");
        let lan_isolate_mode = extra_patch.lan_isolate_mode.unwrap_or("off");
        let auto_enroll_unknown = extra_patch.auto_enroll_unknown.unwrap_or(false);

        let mut grp_obj = Map::new();
        grp_obj.insert("id".to_string(), json!(seq));
        grp_obj.insert("name".to_string(), Value::String(name));
        grp_obj.insert("macs".to_string(), json!(macs));
        grp_obj.insert("schedules".to_string(), json!(schedules));
        grp_obj.insert("policy".to_string(), policy.clone());
        grp_obj.insert("preset".to_string(), Value::String(preset.to_string()));
        grp_obj.insert("allow_dests".to_string(), json!(allow_dests));
        grp_obj.insert("soft_limit".to_string(), soft_limit.to_json());
        grp_obj.insert("blocked_apps".to_string(), json!(blocked_apps));
        grp_obj.insert(
            "app_block_mode".to_string(),
            Value::String(app_block_mode.to_string()),
        );
        grp_obj.insert(
            "lan_isolate_mode".to_string(),
            Value::String(lan_isolate_mode.to_string()),
        );
        grp_obj.insert(
            "auto_enroll_unknown".to_string(),
            Value::Bool(auto_enroll_unknown),
        );
        let policy_ids = extra_patch.policy_ids.clone().unwrap_or_default();
        grp_obj.insert("policy_ids".to_string(), json!(policy_ids));
        grp_obj.insert("auto_enrolled_macs".to_string(), json!([]));
        grp_obj.insert("curfew_snooze_until".to_string(), json!(0));

        let has_sched_and_macs = (!schedules.is_empty() || !policy_ids.is_empty()) && !macs.is_empty();
        groups.push(Value::Object(grp_obj));

        // Baseline safeguard: when creating a group with auto_enroll_unknown enabled,
        // snapshot all currently known MACs so existing devices are never retroactively enrolled.
        if auto_enroll_unknown {
            let baseline = self.snapshot_known_macs_for_baseline(&groups);
            if let Some(last) = groups.last_mut().and_then(Value::as_object_mut) {
                last.insert("auto_enroll_baseline".to_string(), json!(baseline));
            }
        }

        if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
            return err_msg(&format!("cannot write groups: {e}"));
        }

        if has_sched_and_macs {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
        }
        let _ = self.reconcile_zora_block().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;

        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(seq));
        resp.insert("schedules".to_string(), json!(schedules));
        resp.insert("policy".to_string(), policy);
        resp.insert("preset".to_string(), Value::String(preset.to_string()));
        resp.insert("allow_dests".to_string(), json!(allow_dests));
        resp.insert("soft_limit".to_string(), soft_limit.to_json());
        resp.insert("blocked_apps".to_string(), json!(blocked_apps));
        resp.insert(
            "app_block_mode".to_string(),
            Value::String(app_block_mode.to_string()),
        );
        resp.insert(
            "lan_isolate_mode".to_string(),
            Value::String(lan_isolate_mode.to_string()),
        );
        resp.insert(
            "auto_enroll_unknown".to_string(),
            Value::Bool(auto_enroll_unknown),
        );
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

        let groups_path = self.state_path("groups.json");
        let had_sched = {
            let groups_lock = state_file_lock(&groups_path);
            let _groups_guard = groups_lock.lock().await;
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
                .is_some_and(|a| !a.is_empty())
                || !parse_group_rules_lenient(removed.get("rules")).is_empty()
                || !parse_id_list_opt(removed.get("policy_ids"))
                    .unwrap_or_default()
                    .is_empty();

            if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
                return err_msg(&format!("cannot write groups: {e}"));
            }
            had_sched
        };
        if had_sched {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
        }
        let _ = self.reconcile_zora_block().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;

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

        let extra_patch = match parse_group_extra_with_params(params) {
            Ok(p) => p,
            Err(e) => return err_msg(&e),
        };

        let groups_path = self.state_path("groups.json");
        let (
            final_macs,
            macs_changed,
            final_sched,
            sched_changed,
            pol_changed,
            has_rules,
            final_pol_json,
            grp_id,
            grp_name,
        ) = {
            let groups_lock = state_file_lock(&groups_path);
            let _groups_guard = groups_lock.lock().await;
            let (seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
            let Some(pos) = groups
                .iter()
                .position(|g| id_key_from_value(g.get("id")).as_deref() == Some(target_id.as_str()))
            else {
                return err_msg("no such group");
            };

            let prev_auto_enroll = groups[pos]
                .get("auto_enroll_unknown")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let enabling_auto_enroll =
                !prev_auto_enroll && extra_patch.auto_enroll_unknown == Some(true);

            let res = {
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
                let (final_macs, macs_changed) =
                    if let Some(m_raw) = params.get("macs").filter(|v| !v.is_null()) {
                        let nm = split_macs_value(Some(m_raw));
                        let ch = old_macs != nm;
                        (nm, ch)
                    } else {
                        (old_macs, false)
                    };
                grp.insert("macs".to_string(), json!(final_macs));

                // Prune auto_enrolled_macs if any MAC was removed from `macs`.
                let mac_set: HashSet<&str> = final_macs.iter().map(String::as_str).collect();
                let pruned_auto: Vec<String> = split_macs_value(grp.get("auto_enrolled_macs"))
                    .into_iter()
                    .filter(|m| mac_set.contains(m.as_str()))
                    .collect();
                if grp.contains_key("auto_enrolled_macs") || !pruned_auto.is_empty() {
                    grp.insert("auto_enrolled_macs".to_string(), json!(pruned_auto));
                }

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
                        let ch = np != old_pol;
                        (np, ch)
                    }
                    _ => (old_pol, false),
                };
                let final_pol_json = final_pol.to_json();
                grp.insert("policy".to_string(), final_pol_json.clone());

                // Apply only keys explicitly provided in `extra`; preserve all other extended fields!
                apply_group_extra_patch(grp, &extra_patch);

                let has_rules = !parse_group_rules_lenient(grp.get("rules")).is_empty();
                let grp_id = grp.get("id").cloned().unwrap_or_else(|| json!(target_id));
                let grp_name = grp
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                (
                    final_macs,
                    macs_changed,
                    final_sched,
                    sched_changed,
                    pol_changed,
                    has_rules,
                    final_pol_json,
                    grp_id,
                    grp_name,
                )
            };

            // Baseline safeguard: transitioning auto_enroll_unknown from false -> true snapshots
            // all currently known MACs so existing devices are never retroactively enrolled.
            if enabling_auto_enroll {
                let baseline = self.snapshot_known_macs_for_baseline(&groups);
                if let Some(grp) = groups[pos].as_object_mut() {
                    grp.insert("auto_enroll_baseline".to_string(), json!(baseline));
                }
            }

            if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
                return err_msg(&format!("cannot write groups: {e}"));
            }
            res
        };

        // Propagate policy updates to active curfew blocks for members of this group.
        if pol_changed && !final_macs.is_empty() {
            let blocked_path = self.state_path("blocked.json");
            let blocked_lock = state_file_lock(&blocked_path);
            let _blocked_guard = blocked_lock.lock().await;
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
            }
        }

        if sched_changed
            || extra_patch.policy_ids.is_some()
            || has_rules
            || ((macs_changed || pol_changed) && !final_sched.is_empty())
        {
            let _ = self.schedeval_at(now_unix_secs() as i64).await;
        }
        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;

        let mut resp = Map::new();
        resp.insert("id".to_string(), grp_id);
        resp.insert("name".to_string(), Value::String(grp_name));
        resp.insert("count".to_string(), json!(final_macs.len()));
        resp.insert("schedules".to_string(), json!(final_sched));
        resp.insert("policy".to_string(), final_pol_json);
        ok_obj(resp)
    }

    // =========================================================================
    // 10b. groupruleadd / groupruledel (unified Policy × Time rules on groups)
    // =========================================================================
    pub(crate) async fn rpc_groupruleadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("groupruleadd") {
            return json!({ "success": false, "error": e });
        }
        let Some(gid) = val_u64_opt(params.get("group_id")) else {
            return err_msg("group_id required");
        };
        let Some(policy_id) = val_u64_opt(params.get("policy_id")) else {
            return err_msg("policy_id required");
        };
        let pol_map = self.load_curfew_policies_map();
        if !pol_map.contains_key(&policy_id) {
            return err_msg("no such policy");
        }
        let when_raw = param_str(params, "when", "always")
            .trim()
            .to_ascii_lowercase();
        let now_u64 = now_unix_secs();
        let (when, schedule_id, until) = match when_raw.as_str() {
            "" | "always" => ("always", 0u64, 0u64),
            "schedule" => {
                let Some(sid) = val_u64_opt(params.get("schedule_id")).filter(|&v| v > 0) else {
                    return err_msg("schedule_id required for scheduled rule");
                };
                let (_, scheds) = self.load_seq_doc_fresh("schedule.json", "rules");
                if !scheds.iter().any(|r| val_u64_opt(r.get("id")) == Some(sid)) {
                    return err_msg("no such schedule");
                }
                ("schedule", sid, 0u64)
            }
            "timed" => {
                let mins_raw = param_str(params, "minutes", "");
                let until_ts = if let Ok(m) = mins_raw.trim().parse::<u64>() {
                    if m > 0 {
                        now_u64.saturating_add(m.min(10_080).saturating_mul(60))
                    } else {
                        next_local_morning_ts(now_u64 as i64) as u64
                    }
                } else {
                    next_local_morning_ts(now_u64 as i64) as u64
                };
                ("timed", 0u64, until_ts)
            }
            "1h" => ("timed", 0u64, now_u64.saturating_add(3600)),
            "until_8" | "until" => ("timed", 0u64, next_local_morning_ts(now_u64 as i64) as u64),
            other => {
                return err_msg(&format!(
                    "invalid when '{other}' (expected always, timed, schedule, 1h, or until_8)"
                ));
            }
        };

        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let Some(pos) = groups
            .iter()
            .position(|g| val_u64_opt(g.get("id")) == Some(gid))
        else {
            return err_msg("no such group");
        };
        let mut rules = parse_group_rules_lenient(groups[pos].get("rules"));
        // Drop expired timed rules on write
        rules.retain(|r| !r.is_expired_at(now_u64 as i64));
        let new_id = rules.iter().map(|r| r.id).max().unwrap_or(0).saturating_add(1);
        if let Some(existing) = rules
            .iter_mut()
            .find(|r| r.policy_id == policy_id && r.when == when && r.schedule_id == schedule_id)
        {
            existing.until = until;
        } else {
            rules.push(GroupRule {
                id: new_id,
                policy_id,
                when,
                schedule_id,
                until,
            });
        }
        let rules_json: Vec<Value> = rules.iter().map(GroupRule::to_json).collect();
        if let Some(m) = groups[pos].as_object_mut() {
            m.insert("rules".to_string(), Value::Array(rules_json.clone()));
        }
        if let Err(e) = self.save_seq_doc("groups.json", "groups", gseq, groups) {
            return err_msg(&format!("cannot write groups: {e}"));
        }
        let _ = self.schedeval_at(now_u64 as i64).await;
        let _ = self.reconcile_zora_block().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;
        json!({
            "success": true,
            "group_id": gid,
            "rules": rules_json,
        })
    }

    pub(crate) async fn rpc_groupruledel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("groupruledel") {
            return json!({ "success": false, "error": e });
        }
        let Some(gid) = val_u64_opt(params.get("group_id")) else {
            return err_msg("group_id required");
        };
        let Some(rid) = val_u64_opt(params.get("rule_id")) else {
            return err_msg("rule_id required");
        };
        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let Some(pos) = groups
            .iter()
            .position(|g| val_u64_opt(g.get("id")) == Some(gid))
        else {
            return err_msg("no such group");
        };
        let mut rules = parse_group_rules_lenient(groups[pos].get("rules"));
        let before = rules.len();
        rules.retain(|r| r.id != rid);
        if rules.len() == before {
            return err_msg("no such rule");
        }
        let rules_json: Vec<Value> = rules.iter().map(GroupRule::to_json).collect();
        if let Some(m) = groups[pos].as_object_mut() {
            m.insert("rules".to_string(), Value::Array(rules_json.clone()));
        }
        if let Err(e) = self.save_seq_doc("groups.json", "groups", gseq, groups) {
            return err_msg(&format!("cannot write groups: {e}"));
        }
        let _ = self.schedeval_at(now_unix_secs() as i64).await;
        let _ = self.reconcile_zora_block().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;
        json!({
            "success": true,
            "group_id": gid,
            "rule_id": rid,
            "rules": rules_json,
        })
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
        let (audited, kept_perm) = {
            let blocked_lock = state_file_lock(&blocked_path);
            let _blocked_guard = blocked_lock.lock().await;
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
                // Never overwrite an existing permanent manual ban regardless of curfew duration.
                if prev_is_perm_manual {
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
            }
            (audited, kept_perm)
        };

        if !audited.is_empty() {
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
    // 11b. curfewsnooze
    // =========================================================================
    pub(crate) async fn rpc_curfewsnooze(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("curfewsnooze") {
            return json!({ "success": false, "error": e });
        }
        self.curfewsnooze_at(params, now_unix_secs()).await
    }

    pub(crate) async fn curfewsnooze_at(&self, params: &Value, now: u64) -> Value {
        let Some(target_id) = id_key_from_value(params.get("id")) else {
            return err_msg("no such group");
        };
        let Some(mins_i64) = param_i64(params, "minutes") else {
            return err_msg("minutes must be 0 or 1..1440");
        };
        if !(0..=1440).contains(&mins_i64) {
            return err_msg("minutes must be 0 or 1..1440");
        }
        let mins = mins_i64 as u64;

        let groups_path = self.state_path("groups.json");
        if mins == 0 {
            let grp_id = {
                let groups_lock = state_file_lock(&groups_path);
                let _groups_guard = groups_lock.lock().await;
                let (seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
                let Some(pos) = groups
                    .iter()
                    .position(|g| id_key_from_value(g.get("id")).as_deref() == Some(target_id.as_str()))
                else {
                    return err_msg("no such group");
                };
                let grp_id = groups[pos]
                    .get("id")
                    .cloned()
                    .unwrap_or_else(|| json!(target_id));
                if let Some(obj) = groups[pos].as_object_mut() {
                    obj.insert("curfew_snooze_until".to_string(), json!(0));
                }
                if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
                    return err_msg(&format!("cannot write groups: {e}"));
                }
                grp_id
            };
            let _ = self.schedeval_at(now as i64).await;
            if let Err(e) = self.reconcile_zora_block_at(now as i64).await {
                return err_msg(&format!("cannot reconcile rules: {e}"));
            }
            let _ = self.reconcile_zora_limit_at(now as i64).await;
            let _ = self.reconcile_zora_tag_at(now as i64).await;
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "curfew",
                &format!("cleared curfew snooze for group {target_id}"),
            );
            let mut resp = Map::new();
            resp.insert("id".to_string(), grp_id);
            resp.insert("minutes".to_string(), json!(0));
            resp.insert("curfew_snooze_until".to_string(), json!(0));
            resp.insert("snoozed".to_string(), Value::Bool(false));
            resp.insert("released".to_string(), json!(0));
            return ok_obj(resp);
        }

        let until = now.saturating_add(mins.saturating_mul(60));
        let (grp_id, grp_macs, held_by_other) = {
            let groups_lock = state_file_lock(&groups_path);
            let _groups_guard = groups_lock.lock().await;
            let (seq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
            let Some(pos) = groups
                .iter()
                .position(|g| id_key_from_value(g.get("id")).as_deref() == Some(target_id.as_str()))
            else {
                return err_msg("no such group");
            };

            let grp_id = groups[pos]
                .get("id")
                .cloned()
                .unwrap_or_else(|| json!(target_id));
            let grp_macs = split_macs_value(groups[pos].get("macs"));

            if let Some(obj) = groups[pos].as_object_mut() {
                obj.insert("curfew_snooze_until".to_string(), json!(until));
            }

            // Identify MACs still held by another non-snoozed group with an active blocking rule
            // (when: "always", active "timed", active "schedule", or policy_ids with block == true)
            // or a direct active blocking MAC schedule so snoozing NEVER lifts another group's block.
            let (_, sched_rules) = self.load_seq_doc_fresh("schedule.json", "rules");
            let pol_map = self.load_curfew_policies_map();
            let mut held_by_other: HashSet<String> = HashSet::new();
            for (idx, other_grp) in groups.iter().enumerate() {
                if idx == pos {
                    continue;
                }
                let (pols, acts) = self.group_active_policies_and_actions(
                    other_grp,
                    &sched_rules,
                    &pol_map,
                    now as i64,
                );
                if pols.iter().any(|p| p.block) || acts.iter().any(|a| a.block) {
                    for m in split_macs_value(other_grp.get("macs")) {
                        held_by_other.insert(m);
                    }
                }
            }
            for r in &sched_rules {
                if !sched_rule_active(r, now as i64) {
                    continue;
                }
                let rpids = parse_id_list_opt(r.get("policy_ids")).unwrap_or_default();
                let blocks = if !rpids.is_empty() {
                    rpids
                        .iter()
                        .any(|pid| pol_map.get(pid).is_some_and(|p| p.block))
                } else {
                    parse_schedule_actions_lenient(r.get("actions")).block
                };
                if blocks {
                    if let Some(mac) = r.get("mac").and_then(Value::as_str).and_then(normalize_mac)
                    {
                        held_by_other.insert(mac);
                    }
                }
            }

            if let Err(e) = self.save_seq_doc("groups.json", "groups", seq, groups) {
                return err_msg(&format!("cannot write groups: {e}"));
            }
            (grp_id, grp_macs, held_by_other)
        };

        let blocked_path = self.state_path("blocked.json");
        let released = {
            let blocked_lock = state_file_lock(&blocked_path);
            let _blocked_guard = blocked_lock.lock().await;
            let mut state = read_json_object_fresh(&blocked_path);
            let mut released = 0usize;
            for mac in &grp_macs {
                if held_by_other.contains(mac) {
                    continue;
                }
                let src = state
                    .get(mac)
                    .and_then(|e| e.get("source"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if src == "curfew" || src == "schedule" {
                    let old_ip = state
                        .get(mac)
                        .and_then(|e| e.get("ip"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    state.remove(mac);
                    self.temp_ban_mono_until
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&format!("mac:{mac}"));
                    self.audit_block("unblock", mac, old_ip.as_deref(), "curfew snooze");
                    released += 1;
                }
            }
            if released > 0 {
                if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(state), 0o600) {
                    return err_msg(&format!("cannot write state: {e}"));
                }
                self.invalidate_path(&blocked_path);
            }
            released
        };

        if let Err(e) = self.reconcile_zora_block_at(now as i64).await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }
        let _ = self.reconcile_zora_limit_at(now as i64).await;
        let _ = self.reconcile_zora_tag_at(now as i64).await;

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "curfew",
            &format!("snoozed curfew for group {target_id} ({mins}m, released={released})"),
        );

        let mut resp = Map::new();
        resp.insert("id".to_string(), grp_id);
        resp.insert("minutes".to_string(), json!(mins));
        resp.insert("curfew_snooze_until".to_string(), json!(until));
        resp.insert("snoozed".to_string(), Value::Bool(true));
        resp.insert("released".to_string(), json!(released));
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
        let updated_existing: Option<Option<u64>> = {
            let ip_lock = state_file_lock(&ip_path);
            let _ip_guard = ip_lock.lock().await;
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
                {
                    let mut mono = self
                        .temp_ban_mono_until
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    match final_exp.filter(|&fe| fe > now) {
                        Some(fe) => {
                            mono.insert(format!("ip:{norm}"), self.mono_secs().saturating_add(fe - now));
                        }
                        None => {
                            mono.remove(&format!("ip:{norm}"));
                        }
                    }
                }
                self.invalidate_path(&ip_path);
                Some(final_exp)
            } else {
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
                None
            }
        };

        if let Some(final_exp) = updated_existing {
            if let Err(e) = self.reconcile_zora_block().await {
                return err_msg(&format!("cannot reconcile rules: {e}"));
            }
            let mut resp = Map::new();
            resp.insert("ip".to_string(), Value::String(norm));
            resp.insert(
                "expires".to_string(),
                final_exp.map(|e| json!(e)).unwrap_or(Value::Null),
            );
            resp.insert("updated".to_string(), Value::Bool(true));
            return ok_obj(resp);
        }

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
        {
            let ip_lock = state_file_lock(&ip_path);
            let _ip_guard = ip_lock.lock().await;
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
        }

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
    // 14b. policyadd / policyset / policydel (reusable curfew_policies.json CRUD)
    // =========================================================================
    pub(crate) async fn rpc_policyadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("policyadd") {
            return json!({ "success": false, "error": e });
        }
        let parsed = match parse_curfew_policy_params(params) {
            Ok(p) => p,
            Err(e) => return err_msg(&e),
        };
        let (mut seq, mut policies) = self.load_seq_doc_fresh("curfew_policies.json", "policies");
        seq += 1;
        let mut obj = parsed.to_json();
        if let Some(m) = obj.as_object_mut() {
            m.insert("id".to_string(), json!(seq));
        }
        policies.push(obj);
        if let Err(e) =
            self.save_seq_doc("curfew_policies.json", "policies", seq, policies.clone())
        {
            return err_msg(&format!("cannot write curfew_policies: {e}"));
        }
        if !parsed.blocked_apps.is_empty() || !parsed.blocked_app_groups.is_empty() {
            let _ = self.reconcile_zora_tag().await;
        }
        let pub_policies = self.build_curfew_public_policies(&policies);
        let pub_policy = pub_policies.last().cloned().unwrap_or(Value::Null);
        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(seq));
        resp.insert("policy".to_string(), pub_policy);
        resp.insert("policies".to_string(), Value::Array(pub_policies));
        ok_obj(resp)
    }

    pub(crate) async fn rpc_policyset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("policyset") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = val_u64_opt(params.get("id")) else {
            return err_msg("no such policy");
        };
        let parsed = match parse_curfew_policy_params(params) {
            Ok(p) => p,
            Err(e) => return err_msg(&e),
        };
        let (seq, mut policies) = self.load_seq_doc_fresh("curfew_policies.json", "policies");
        let Some(pos) = policies
            .iter()
            .position(|p| val_u64_opt(p.get("id")) == Some(target_id))
        else {
            return err_msg("no such policy");
        };
        let mut obj = parsed.to_json();
        if let Some(m) = obj.as_object_mut() {
            m.insert("id".to_string(), json!(target_id));
        }
        policies[pos] = obj;
        if let Err(e) =
            self.save_seq_doc("curfew_policies.json", "policies", seq, policies.clone())
        {
            return err_msg(&format!("cannot write curfew_policies: {e}"));
        }
        let _ = self.schedeval_at(now_unix_secs() as i64).await;
        let _ = self.reconcile_zora_block().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;
        let pub_policies = self.build_curfew_public_policies(&policies);
        let pub_policy = pub_policies
            .iter()
            .find(|p| val_u64_opt(p.get("id")) == Some(target_id))
            .cloned()
            .unwrap_or(Value::Null);
        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(target_id));
        resp.insert("policy".to_string(), pub_policy);
        resp.insert("policies".to_string(), Value::Array(pub_policies));
        ok_obj(resp)
    }

    pub(crate) async fn rpc_policydel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("policydel") {
            return json!({ "success": false, "error": e });
        }
        let Some(target_id) = val_u64_opt(params.get("id")) else {
            return err_msg("no such policy");
        };
        let (seq, mut policies) = self.load_seq_doc_fresh("curfew_policies.json", "policies");
        let before = policies.len();
        policies.retain(|p| val_u64_opt(p.get("id")) != Some(target_id));
        if policies.len() == before {
            return err_msg("no such policy");
        }
        if let Err(e) =
            self.save_seq_doc("curfew_policies.json", "policies", seq, policies.clone())
        {
            return err_msg(&format!("cannot write curfew_policies: {e}"));
        }
        // Cascade-remove deleted policy ID from groups.json (`rules` + `policy_ids`) and schedule.json
        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let mut g_dirty = false;
        for g in &mut groups {
            if let Some(m) = g.as_object_mut() {
                let mut grules = parse_group_rules_lenient(m.get("rules"));
                let rbefore = grules.len();
                grules.retain(|r| r.policy_id != target_id);
                if grules.len() != rbefore {
                    m.insert(
                        "rules".to_string(),
                        Value::Array(grules.iter().map(GroupRule::to_json).collect()),
                    );
                    g_dirty = true;
                }
                if let Some(pids) = parse_id_list_opt(m.get("policy_ids")) {
                    let filtered: Vec<u64> = pids.into_iter().filter(|&id| id != target_id).collect();
                    if filtered.len() != parse_id_list_opt(m.get("policy_ids")).unwrap_or_default().len() {
                        m.insert("policy_ids".to_string(), json!(filtered));
                        g_dirty = true;
                    }
                }
            }
        }
        if g_dirty {
            let _ = self.save_seq_doc("groups.json", "groups", gseq, groups);
        }
        let (sseq, mut scheds) = self.load_seq_doc_fresh("schedule.json", "rules");
        let mut s_dirty = false;
        for r in &mut scheds {
            if let Some(m) = r.as_object_mut() {
                if let Some(pids) = parse_id_list_opt(m.get("policy_ids")) {
                    let filtered: Vec<u64> = pids.into_iter().filter(|&id| id != target_id).collect();
                    if filtered.len() != parse_id_list_opt(m.get("policy_ids")).unwrap_or_default().len() {
                        m.insert("policy_ids".to_string(), json!(filtered));
                        s_dirty = true;
                    }
                }
            }
        }
        if s_dirty {
            let _ = self.save_seq_doc("schedule.json", "rules", sseq, scheds);
        }
        let _ = self.schedeval_at(now_unix_secs() as i64).await;
        let _ = self.reconcile_zora_block().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_tag().await;
        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(target_id));
        resp.insert(
            "policies".to_string(),
            Value::Array(self.build_curfew_public_policies(&policies)),
        );
        ok_obj(resp)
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
        let parsed_actions = match parse_schedule_actions_opt(params.get("actions")) {
            Ok(a) => a,
            Err(e) => return err_msg(&e),
        };
        let parsed_pids = parse_id_list_opt(params.get("policy_ids"));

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
        if let Some(pids) = parsed_pids {
            rule.insert("policy_ids".to_string(), json!(pids));
        }
        rule.insert(
            "actions".to_string(),
            parsed_actions.unwrap_or_default().to_json(),
        );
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

        // Remove dangling schedule references from groups.json (`rules` + `schedules`).
        let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
        let mut g_changed = false;
        for grp in &mut groups {
            if let Some(m) = grp.as_object_mut() {
                let mut grules = parse_group_rules_lenient(m.get("rules"));
                let rbefore = grules.len();
                grules.retain(|r| !(r.when == "schedule" && r.schedule_id.to_string() == del_id));
                if grules.len() != rbefore {
                    m.insert(
                        "rules".to_string(),
                        Value::Array(grules.iter().map(GroupRule::to_json).collect()),
                    );
                    g_changed = true;
                }
            }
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
        let parsed_actions = match parse_schedule_actions_opt(params.get("actions")) {
            Ok(a) => a,
            Err(e) => return err_msg(&e),
        };
        let parsed_pids = parse_id_list_opt(params.get("policy_ids"));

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
        if let Some(pids) = parsed_pids {
            r.insert("policy_ids".to_string(), json!(pids));
        }
        if let Some(acts) = parsed_actions {
            r.insert("actions".to_string(), acts.to_json());
        }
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
        let pol_map = self.load_curfew_policies_map();

        let mut active_actions_by_id: HashMap<String, crate::schedule::ScheduleActions> =
            HashMap::new();
        let mut active_pol_by_id: HashMap<String, BlockPolicy> = HashMap::new();
        let mut sched_has_block_effects: HashSet<String> = HashSet::new();
        for r in &rules {
            let Some(obj) = r.as_object() else {
                continue;
            };
            let Some(id_k) = id_key_from_value(obj.get("id")) else {
                continue;
            };
            let rpids = parse_id_list_opt(r.get("policy_ids")).unwrap_or_default();
            if !rpids.is_empty() {
                if rpids
                    .iter()
                    .any(|pid| pol_map.get(pid).is_some_and(|p| p.lan_isolate || !p.ports.is_empty()))
                {
                    sched_has_block_effects.insert(id_k.clone());
                }
            } else if parse_schedule_actions_lenient(r.get("actions")).lan_isolate {
                sched_has_block_effects.insert(id_k.clone());
            }

            if sched_rule_active(r, now_ts) {
                let act = if !rpids.is_empty() {
                    let mut merged = crate::schedule::ScheduleActions {
                        block: false,
                        block_scope: None,
                        soft_limit_down: 0.0,
                        soft_limit_up: 0.0,
                        soft_limit_ct: 0,
                        blocked_apps: Vec::new(),
                        blocked_app_groups: Vec::new(),
                        lan_isolate: false,
                    };
                    let mut merged_pol: Option<BlockPolicy> = None;
                    for pid in rpids {
                        if let Some(p) = pol_map.get(&pid) {
                            if p.lan_isolate {
                                merged.lan_isolate = true;
                            }
                            if p.block {
                                merged.block = true;
                                let bp = BlockPolicy {
                                    scope: p.block_scope,
                                    action: p.block_action,
                                    allow_dhcp: p.allow_dhcp,
                                    allow_dns: p.allow_dns,
                                    allow_ping: p.allow_ping,
                                    allow_lan_fwd: p.allow_lan_fwd,
                                    allow_local_ports: p.allow_local_ports.clone(),
                                };
                                merged_pol = Some(match merged_pol {
                                    Some(cur) => merge_policy(&cur, &bp),
                                    None => bp,
                                });
                            }
                        }
                    }
                    if let Some(bp) = merged_pol {
                        merged.block_scope = Some(bp.scope);
                        active_pol_by_id.insert(id_k.clone(), bp);
                    }
                    merged
                } else {
                    parse_schedule_actions_lenient(r.get("actions"))
                };
                active_actions_by_id.insert(id_k, act);
            }
        }

        let mut want: BTreeMap<String, String> = BTreeMap::new();
        let mut want_pol: HashMap<String, BlockPolicy> = HashMap::new();
        let mut groups_dirty = false;
        let mut has_sched_block_effects = false;

        // 1) Group baseline policies (`policy_ids`) + active group-bound schedules with `block == true`
        //    (honoring & auto-clearing curfew_snooze_until)
        let groups_path = self.state_path("groups.json");
        {
            let groups_lock = state_file_lock(&groups_path);
            let _groups_guard = groups_lock.lock().await;
            let (gseq, mut groups) = self.load_seq_doc_fresh("groups.json", "groups");
            for grp in &mut groups {
                let Some(obj) = grp.as_object_mut() else {
                    continue;
                };
                if parse_group_lan_isolate_mode_lenient(obj.get("lan_isolate_mode")) == "scheduled" {
                    has_sched_block_effects = true;
                }
                if let Some(arr) = obj.get("schedules").and_then(Value::as_array) {
                    if arr.iter().any(|sid| {
                        id_key_from_value(Some(sid))
                            .is_some_and(|k| sched_has_block_effects.contains(&k))
                    }) {
                        has_sched_block_effects = true;
                    }
                }
                let mut grules = parse_group_rules_lenient(obj.get("rules"));
                if grules.iter().any(|r| {
                    matches!(r.when, "schedule" | "timed")
                        && pol_map
                            .get(&r.policy_id)
                            .is_some_and(|p| p.lan_isolate || !p.ports.is_empty())
                }) {
                    has_sched_block_effects = true;
                }
                let snooze_until = val_u64_opt(obj.get("curfew_snooze_until")).unwrap_or(0);
                if snooze_until > 0 {
                    if now_ts >= 0 && (now_ts as u64) < snooze_until {
                        continue;
                    }
                    obj.insert("curfew_snooze_until".to_string(), json!(0));
                    groups_dirty = true;
                }
                let base_pol = normalize_policy(obj.get("policy"), "wan_only");
                let mut grp_block_pol: Option<BlockPolicy> = None;
                // Prune expired timed rules and evaluate unified Policy × Time `rules[]`
                let rbefore = grules.len();
                grules.retain(|r| !r.is_expired_at(now_ts));
                if grules.len() != rbefore {
                    obj.insert(
                        "rules".to_string(),
                        Value::Array(grules.iter().map(GroupRule::to_json).collect()),
                    );
                    groups_dirty = true;
                }
                for rule in &grules {
                    if !rule.is_active_at(&rules, now_ts) {
                        continue;
                    }
                    let Some(pol) = pol_map.get(&rule.policy_id) else {
                        continue;
                    };
                    if !pol.block {
                        continue;
                    }
                    let p = BlockPolicy {
                        scope: pol.block_scope,
                        action: pol.block_action,
                        allow_dhcp: pol.allow_dhcp,
                        allow_dns: pol.allow_dns,
                        allow_ping: pol.allow_ping,
                        allow_lan_fwd: pol.allow_lan_fwd,
                        allow_local_ports: pol.allow_local_ports.clone(),
                    };
                    grp_block_pol = Some(match grp_block_pol {
                        Some(cur) => merge_policy(&cur, &p),
                        None => p,
                    });
                }
                for pid in parse_id_list_opt(obj.get("policy_ids")).unwrap_or_default() {
                    let Some(pol) = pol_map.get(&pid) else {
                        continue;
                    };
                    if !pol.block {
                        continue;
                    }
                    let p = BlockPolicy {
                        scope: pol.block_scope,
                        action: pol.block_action,
                        allow_dhcp: pol.allow_dhcp,
                        allow_dns: pol.allow_dns,
                        allow_ping: pol.allow_ping,
                        allow_lan_fwd: pol.allow_lan_fwd,
                        allow_local_ports: pol.allow_local_ports.clone(),
                    };
                    grp_block_pol = Some(match grp_block_pol {
                        Some(cur) => merge_policy(&cur, &p),
                        None => p,
                    });
                }
                if let Some(arr) = obj.get("schedules").and_then(Value::as_array) {
                    for sid in arr {
                        let Some(k) = id_key_from_value(Some(sid)) else {
                            continue;
                        };
                        if let Some(full_pol) = active_pol_by_id.get(&k) {
                            grp_block_pol = Some(match grp_block_pol {
                                Some(cur) => merge_policy(&cur, full_pol),
                                None => full_pol.clone(),
                            });
                            continue;
                        }
                        let Some(act) = active_actions_by_id.get(&k) else {
                            continue;
                        };
                        if !act.block {
                            continue;
                        }
                        let mut p = base_pol.clone();
                        if let Some(ov) = act.block_scope {
                            p.scope = ov;
                        }
                        grp_block_pol = Some(match grp_block_pol {
                            Some(cur) => merge_policy(&cur, &p),
                            None => p,
                        });
                    }
                }
                let Some(gpol) = grp_block_pol else {
                    continue;
                };
                let glabel = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                for mac in split_macs_value(obj.get("macs")) {
                    want.entry(mac.clone()).or_insert_with(|| glabel.clone());
                    want_pol
                        .entry(mac)
                        .and_modify(|cur| *cur = merge_policy(cur, &gpol))
                        .or_insert_with(|| gpol.clone());
                }
            }
            if groups_dirty {
                let _ = self.save_seq_doc("groups.json", "groups", gseq, groups);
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
            let Some(act) = active_actions_by_id.get(&id_k) else {
                continue;
            };
            if !act.block {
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
            let rpol = if let Some(full_pol) = active_pol_by_id.get(&id_k) {
                full_pol.clone()
            } else {
                let mut p = normalize_policy(obj.get("policy"), "wan_only");
                if let Some(ov) = act.block_scope {
                    p.scope = ov;
                }
                p
            };
            want.entry(mac.clone()).or_insert(rlabel);
            want_pol
                .entry(mac)
                .and_modify(|cur| *cur = merge_policy(cur, &rpol))
                .or_insert(rpol);
        }

        let trusted: HashSet<String> = self.load_whitelist_macs_fresh().into_iter().collect();
        let proxies = self.load_trusted_proxies_fresh();
        let blocked_path = self.state_path("blocked.json");
        let (changed, blocked_n) = {
            let blocked_lock = state_file_lock(&blocked_path);
            let _blocked_guard = blocked_lock.lock().await;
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
            }
            (changed, blocked_n)
        };
        if changed || has_sched_block_effects || groups_dirty {
            if let Err(e) = self.reconcile_zora_block_at(now_ts).await {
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
        let Some(port) = parse_strict_port_spec(params.get("port")) else {
            return err_msg("port must be 1-65535 or start-end range");
        };
        let Some(direction) = parse_strict_direction(params.get("direction")) else {
            return err_msg("direction must be forward, input, or both");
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

        let port_display = port.to_nft_expr();
        let mut rule = Map::new();
        rule.insert("id".to_string(), json!(seq));
        rule.insert("mac".to_string(), Value::String(mac.clone()));
        rule.insert("proto".to_string(), Value::String(proto.to_string()));
        rule.insert("port".to_string(), port.to_json());
        rule.insert(
            "direction".to_string(),
            Value::String(direction.to_string()),
        );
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
            &format!("added port rule #{seq} ({mac} {direction} {proto}/{port_display})"),
        );

        if let Err(e) = self.reconcile_zora_block().await {
            return err_msg(&format!("cannot reconcile rules: {e}"));
        }

        let mut resp = Map::new();
        resp.insert("id".to_string(), json!(seq));
        resp.insert(
            "direction".to_string(),
            Value::String(direction.to_string()),
        );
        resp.insert("port".to_string(), port.to_json());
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
        let Some(preset_def) = PORT_PRESETS.iter().find(|p| p.name == preset_name) else {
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
            for &(proto, port) in preset_def.ports {
                let target_spec = PortSpec::Single(port);
                let dup = rules.iter().any(|r| {
                    r.get("mac")
                        .and_then(Value::as_str)
                        .and_then(normalize_mac)
                        .as_deref()
                        == Some(mac.as_str())
                        && r.get("proto").and_then(Value::as_str) == Some(proto)
                        && parse_strict_port_spec(r.get("port")).as_ref() == Some(&target_spec)
                        && parse_strict_direction(r.get("direction")).unwrap_or("forward")
                            == preset_def.direction
                });
                if !dup {
                    seq += 1;
                    rules.push(json!({
                        "id": seq,
                        "mac": mac,
                        "proto": proto,
                        "port": port,
                        "direction": preset_def.direction,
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
        let grp_flags = self.groups_policy_flags();
        let quota_enf = self.active_quota_enforcement(now_unix_secs() as i64);
        let has_limits = grp_flags.has_any_limit
            || !quota_enf.limits.is_empty()
            || read_json_object_fresh(&self.state_path("limits.json"))
                .get("rules")
                .and_then(Value::as_array)
                .is_some_and(|r| !r.is_empty());
        let limit_reconciled = if has_limits {
            self.reconcile_zora_limit().await.ok()
        } else {
            None
        };
        if grp_flags.has_any_app || !quota_enf.app_blocks.is_empty() {
            let _ = self.reconcile_zora_tag().await;
        }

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
            (
                "curfewsnooze",
                disp.rpc_curfewsnooze(&json!({"id": 1, "minutes": 30})).await,
            ),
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

        assert_eq!(calls.len(), 25);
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

    #[tokio::test]
    async fn test_curfewsnooze_releases_schedule_preserves_manual_and_other_group_and_resumes() {
        let td = TestDir::new("curfewsnooze");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Monday 22:00..07:00 schedule (2026-12-28 is Monday)
        let sched = disp
            .rpc_schedadd(&json!({
                "name": "Night",
                "days": [1],
                "start": "22:00",
                "stop": "07:00"
            }))
            .await;
        assert_eq!(sched["success"], true);
        let sid = sched["id"].as_u64().unwrap();

        // Group 1 has m1 (schedule-blocked), m2 (manual-blocked), m3 (shared with active Group 2)
        let g1 = disp
            .rpc_groupadd(&json!({
                "name": "Kids",
                "macs": "aa:bb:cc:dd:ee:01, aa:bb:cc:dd:ee:02, aa:bb:cc:dd:ee:03",
                "schedules": [sid],
                "policy": "wan_only"
            }))
            .await;
        assert_eq!(g1["success"], true);
        let gid1 = g1["id"].as_u64().unwrap();

        let g2 = disp
            .rpc_groupadd(&json!({
                "name": "Shared",
                "macs": "aa:bb:cc:dd:ee:03",
                "schedules": [sid],
                "policy": "wan_only"
            }))
            .await;
        assert_eq!(g2["success"], true);

        // Permanent manual block on m2 MUST survive snooze
        assert_eq!(
            disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:02"})).await["success"],
            true
        );

        let mon_2300 = make_local_ts(2026, 12, 28, 23, 0) as u64;
        let ev_before = disp.schedeval_at(mon_2300 as i64).await;
        assert_eq!(ev_before["success"], true);
        assert_eq!(ev_before["blocked"], 3);

        // Out-of-range minutes rejected
        assert_eq!(
            disp.curfewsnooze_at(&json!({"id": gid1, "minutes": 1441}), mon_2300)
                .await["success"],
            false
        );
        assert_eq!(
            disp.curfewsnooze_at(&json!({"id": gid1, "minutes": -5}), mon_2300)
                .await["success"],
            false
        );

        // Snooze Group 1 for 30 minutes at 23:00
        let snz = disp
            .curfewsnooze_at(&json!({"id": gid1, "minutes": 30}), mon_2300)
            .await;
        assert_eq!(snz["success"], true, "snooze failed: {snz}");
        assert_eq!(snz["snoozed"], true);
        assert_eq!(snz["released"], 1); // ONLY m1 released!
        assert_eq!(snz["curfew_snooze_until"], mon_2300 + 30 * 60);

        let blk = read_json_object_fresh(&state.join("blocked.json"));
        assert!(!blk.contains_key("aa:bb:cc:dd:ee:01"), "m1 schedule block must be released");
        assert!(blk.contains_key("aa:bb:cc:dd:ee:02"), "m2 manual block must be preserved");
        assert!(
            blk.contains_key("aa:bb:cc:dd:ee:03"),
            "m3 block held by non-snoozed Group 2 must be preserved"
        );

        // grouplist reflects active snooze & schedule_active == false during snooze
        let gl = disp.build_grouplist_at((mon_2300 + 10 * 60) as i64);
        assert_eq!(gl["groups"][0]["curfew_snooze_until"], mon_2300 + 30 * 60);
        assert_eq!(gl["groups"][0]["snooze_remaining_min"], 20);
        assert_eq!(gl["groups"][0]["schedule_active"], false);
        assert_eq!(gl["groups"][1]["schedule_active"], true);

        // Mid-snooze schedeval (23:15) MUST skip re-blocking m1
        let ev_mid = disp.schedeval_at((mon_2300 + 15 * 60) as i64).await;
        assert_eq!(ev_mid["success"], true);
        assert!(
            !read_json_object_fresh(&state.join("blocked.json")).contains_key("aa:bb:cc:dd:ee:01")
        );

        // After snooze expires (23:30), schedeval auto-clears curfew_snooze_until & re-blocks m1
        let ev_after = disp.schedeval_at((mon_2300 + 30 * 60) as i64).await;
        assert_eq!(ev_after["success"], true);
        assert_eq!(ev_after["changed"], true);
        assert!(
            read_json_object_fresh(&state.join("blocked.json")).contains_key("aa:bb:cc:dd:ee:01")
        );
        let (_, groups_after) = disp.load_seq_doc_fresh("groups.json", "groups");
        assert_eq!(groups_after[0]["curfew_snooze_until"], 0);

        // Snooze again, then cancel immediately via minutes=0 -> resumes right away!
        let snz2 = disp
            .curfewsnooze_at(&json!({"id": gid1, "minutes": 60}), mon_2300 + 31 * 60)
            .await;
        assert_eq!(snz2["released"], 1);
        assert!(
            !read_json_object_fresh(&state.join("blocked.json")).contains_key("aa:bb:cc:dd:ee:01")
        );
        let cancel = disp
            .curfewsnooze_at(&json!({"id": gid1, "minutes": 0}), mon_2300 + 32 * 60)
            .await;
        assert_eq!(cancel["success"], true);
        assert_eq!(cancel["snoozed"], false);
        assert_eq!(cancel["curfew_snooze_until"], 0);
        assert!(
            read_json_object_fresh(&state.join("blocked.json")).contains_key("aa:bb:cc:dd:ee:01"),
            "minutes=0 must immediately resume active scheduled curfew"
        );
    }

    #[tokio::test]
    async fn test_allow_dests_nft_rendering_and_groupset_preserves_extra() {
        let td = TestDir::new("allow-dests");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Invalid allow_dests rejected with clear error
        let bad = disp
            .rpc_groupadd(&json!({
                "name": "BadGroup",
                "extra": r#"{"allow_dests":["not-an-ip"]}"#
            }))
            .await;
        assert_eq!(bad["success"], false);
        assert!(bad["error"].as_str().unwrap_or("").contains("allow_dests"));

        // Group with wan_only + IPv4 & IPv6 allow_dests
        let extra_str = json!({
            "preset": "kids",
            "allow_dests": ["1.1.1.1", "203.0.113.0/24", "2001:db8:ed0::/48"],
            "soft_limit": { "mode": "scheduled", "up_mbps": 5.0, "down_mbps": 10.0, "ct_limit": 200 },
            "blocked_apps": ["TikTok"],
            "app_block_mode": "scheduled"
        })
        .to_string();
        let g1 = disp
            .rpc_groupadd(&json!({
                "name": "SchoolKids",
                "macs": "aa:bb:cc:dd:ee:31",
                "policy": "wan_only",
                "extra": extra_str
            }))
            .await;
        assert_eq!(g1["success"], true, "groupadd failed: {g1}");
        let gid1 = g1["id"].as_u64().unwrap();

        // groupset WITHOUT extra must preserve ALL extended fields!
        let gset = disp
            .rpc_groupset(&json!({
                "id": gid1,
                "name": "SchoolKidsRenamed"
            }))
            .await;
        assert_eq!(gset["success"], true);
        let gl = disp.rpc_grouplist();
        assert_eq!(gl["groups"][0]["name"], "SchoolKidsRenamed");
        assert_eq!(gl["groups"][0]["preset"], "kids");
        assert_eq!(
            gl["groups"][0]["allow_dests"],
            json!(["1.1.1.1", "203.0.113.0/24", "2001:db8:ed0::/48"])
        );
        assert_eq!(gl["groups"][0]["soft_limit"]["mode"], "scheduled");
        assert_eq!(gl["groups"][0]["blocked_apps"], json!(["TikTok"]));
        assert_eq!(gl["groups"][0]["app_block_mode"], "scheduled");

        // Second group with full_isolate + allow_dests (must be IGNORED in full_isolate!)
        let g2 = disp
            .rpc_groupadd(&json!({
                "name": "Quarantine",
                "macs": "aa:bb:cc:dd:ee:32",
                "policy": "full_isolate",
                "extra": r#"{"preset":"isolate","allow_dests":["8.8.8.8","2001:db8:bad::1"]}"#
            }))
            .await;
        assert_eq!(g2["success"], true);

        // Apply curfew to both groups
        assert_eq!(
            disp.rpc_curfew(&json!({"id": gid1, "minutes": 60})).await["success"],
            true
        );
        assert_eq!(
            disp.rpc_curfew(&json!({"id": g2["id"], "minutes": 60})).await["success"],
            true
        );

        let nft = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        let fwd_section = nft
            .split("chain user_pre_forward {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("user_pre_forward missing");

        let v4_allow =
            "ether saddr aa:bb:cc:dd:ee:31 ip daddr { 1.1.1.1, 203.0.113.0/24 } accept";
        let v6_allow =
            "ether saddr aa:bb:cc:dd:ee:31 ip6 daddr { 2001:db8:ed0::/48 } accept";
        let drop_rule = "ether saddr aa:bb:cc:dd:ee:31 oifname != \"br-lan\" counter reject";

        let pos_v4 = fwd_section.find(v4_allow).expect("v4 allow_dests missing");
        let pos_v6 = fwd_section.find(v6_allow).expect("v6 allow_dests missing");
        let pos_drop = fwd_section.find(drop_rule).expect("wan_only reject missing");
        assert!(pos_v4 < pos_drop, "v4 accept must precede reject rule");
        assert!(pos_v6 < pos_drop, "v6 accept must precede reject rule");

        // full_isolate device must NOT emit allow_dests!
        assert!(
            !fwd_section.contains("8.8.8.8") && !fwd_section.contains("2001:db8:bad::1"),
            "full_isolate must ignore allow_dests:\n{fwd_section}"
        );
    }

    #[tokio::test]
    async fn test_port_ranges_directions_and_router_admin_preset() {
        let td = TestDir::new("port-v2");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Reject invalid ranges, injection attempts, and bad directions
        for bad_port in ["8080-8000", "0-100", "1-65536", "80; drop", "80-90-100", "abc"] {
            let r = disp
                .rpc_portadd(&json!({
                    "mac": "aa:bb:cc:dd:ee:61",
                    "proto": "tcp",
                    "port": bad_port
                }))
                .await;
            assert_eq!(r["success"], false, "must reject invalid port '{bad_port}'");
        }
        assert_eq!(
            disp.rpc_portadd(&json!({
                "mac": "aa:bb:cc:dd:ee:61",
                "proto": "tcp",
                "port": 22,
                "direction": "output"
            }))
            .await["success"],
            false
        );

        // Add port range with direction="both" and single port with direction="input"
        let r_both = disp
            .rpc_portadd(&json!({
                "mac": "aa:bb:cc:dd:ee:61",
                "proto": "both",
                "port": "8000-8080",
                "direction": "both",
                "note": "dev-range"
            }))
            .await;
        assert_eq!(r_both["success"], true, "portadd range failed: {r_both}");
        assert_eq!(r_both["direction"], "both");
        assert_eq!(r_both["port"], "8000-8080");

        let r_in = disp
            .rpc_portadd(&json!({
                "mac": "aa:bb:cc:dd:ee:61",
                "proto": "tcp",
                "port": "8622",
                "direction": "input"
            }))
            .await;
        assert_eq!(r_in["success"], true);

        let nft = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        let in_chain = nft
            .split("chain user_port_input {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("user_port_input chain missing");
        let fwd_chain = nft
            .split("chain user_port_forward {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("user_port_forward chain missing");

        assert!(in_chain.contains("meta l4proto { tcp, udp } th dport 8000-8080 counter drop"));
        assert!(in_chain.contains("tcp dport 8622 counter drop"));
        assert!(fwd_chain.contains("meta l4proto { tcp, udp } th dport 8000-8080 counter drop"));
        assert!(!fwd_chain.contains("tcp dport 8622"));

        // Apply router_admin preset to a second device (6 input TCP ports)
        let tpl = disp
            .rpc_porttemplate(&json!({
                "macs": "aa:bb:cc:dd:ee:62",
                "preset": "router_admin"
            }))
            .await;
        assert_eq!(tpl["success"], true);
        assert_eq!(tpl["added"], 6);
        let tpl_dup = disp
            .rpc_porttemplate(&json!({
                "macs": "aa:bb:cc:dd:ee:62",
                "preset": "router_admin"
            }))
            .await;
        assert_eq!(tpl_dup["added"], 0);

        let nft2 = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        let in_chain2 = nft2
            .split("chain user_port_input {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .unwrap();
        for p in [22, 80, 443, 8622, 9530, 1443] {
            assert!(
                in_chain2.contains(&format!("ether saddr aa:bb:cc:dd:ee:62 tcp dport {p} counter drop")),
                "router_admin missing input tcp/{p}:\n{in_chain2}"
            );
        }

        // portlist returns direction & port cleanly
        let pl = disp.rpc_portlist();
        assert_eq!(pl["count"], 8);
        assert_eq!(pl["rules"][0]["port"], "8000-8080");
        assert_eq!(pl["rules"][0]["direction"], "both");
        assert_eq!(pl["rules"][2]["direction"], "input");
    }

    #[tokio::test]
    async fn test_group_soft_limit_and_blocked_apps_always_scheduled_and_snoozed() {
        let td = TestDir::new("grp-soft-app");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({ "192.168.1.2": true }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("whitelist.json"),
            json!({ "macs": ["aa:bb:cc:dd:ee:73"] }).to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:71 192.168.1.71 kid-pad *\n\
             1900000000 aa:bb:cc:dd:ee:72 192.168.1.2 lucky-proxy *\n\
             1900000000 aa:bb:cc:dd:ee:73 192.168.1.73 admin-phone *\n\
             1900000000 aa:bb:cc:dd:ee:74 192.168.1.74 guest-laptop *\n",
        )
        .unwrap();
        fs::write(
            state.join("app_ips.json"),
            json!({
                "TikTok": ["198.51.100.10", "198.51.100.20"],
                "Roblox": ["203.0.113.50"]
            })
            .to_string(),
        )
        .unwrap();

        // Schedule: Monday 20:00..23:00 (2026-12-28 is Monday)
        let sched = disp
            .rpc_schedadd(&json!({
                "name": "Homework",
                "days": [1],
                "start": "20:00",
                "stop": "23:00"
            }))
            .await;
        let sid = sched["id"].as_u64().unwrap();

        // Group 1 (scheduled): kid-pad + lucky-proxy (must skip!) + admin-phone (whitelisted, must skip!)
        let g1 = disp
            .rpc_groupadd(&json!({
                "name": "Kids",
                "macs": "aa:bb:cc:dd:ee:71, aa:bb:cc:dd:ee:72, aa:bb:cc:dd:ee:73",
                "schedules": [sid],
                "extra": json!({
                    "soft_limit": { "mode": "scheduled", "up_mbps": 2.0, "down_mbps": 8.0, "ct_limit": 150 },
                    "blocked_apps": ["TikTok"],
                    "app_block_mode": "scheduled"
                }).to_string()
            }))
            .await;
        assert_eq!(g1["success"], true);
        let gid1 = g1["id"].as_u64().unwrap();

        // Group 2 (always): guest-laptop
        let g2 = disp
            .rpc_groupadd(&json!({
                "name": "Guest",
                "macs": "aa:bb:cc:dd:ee:74",
                "extra": json!({
                    "soft_limit": { "mode": "always", "up_mbps": 1.0, "down_mbps": 4.0, "ct_limit": 80 },
                    "blocked_apps": ["Roblox"],
                    "app_block_mode": "always"
                }).to_string()
            }))
            .await;
        assert_eq!(g2["success"], true);

        let mon_1900 = make_local_ts(2026, 12, 28, 19, 0);
        let mon_2100 = make_local_ts(2026, 12, 28, 21, 0);

        // Outside schedule (19:00): ONLY Group 2 (always) applies; Group 1 (scheduled) inactive!
        let lim_off = disp.reconcile_zora_limit_at(mon_1900).await.unwrap();
        let lim_off_txt = lim_off["script"].as_str().unwrap();
        assert!(lim_off_txt.contains("192.168.1.74"));
        assert!(!lim_off_txt.contains("192.168.1.71"));
        assert!(!lim_off_txt.contains("192.168.1.2"));
        assert!(!lim_off_txt.contains("192.168.1.73"));

        let (tag_off, _, _, _) = disp.build_zora_tag_ruleset_at(None, mon_1900);
        assert!(tag_off.contains("qos:grp-app@192.168.1.74"));
        assert!(!tag_off.contains("qos:grp-app@192.168.1.71"));

        // Inside schedule (21:00): BOTH Group 1 & Group 2 apply; proxy & whitelist still skipped!
        let lim_on = disp.reconcile_zora_limit_at(mon_2100).await.unwrap();
        let lim_on_txt = lim_on["script"].as_str().unwrap();
        assert!(lim_on_txt.contains("zora-lim:up:192.168.1.71"));
        assert!(lim_on_txt.contains("zora-lim:dn:192.168.1.71"));
        assert!(lim_on_txt.contains("zora-lim:up:192.168.1.74"));
        assert!(!lim_on_txt.contains("192.168.1.2"), "trusted proxy must never be rate-limited");
        assert!(!lim_on_txt.contains("192.168.1.73"), "whitelisted MAC must never be rate-limited");

        let (tag_on, _, _, _) = disp.build_zora_tag_ruleset_at(None, mon_2100);
        assert!(tag_on.contains("comment \"qos:grp-app@192.168.1.71\""));
        assert!(tag_on.contains("198.51.100.10"));
        assert!(tag_on.contains("comment \"qos:grp-app@192.168.1.74\""));
        assert!(!tag_on.contains("qos:grp-app@192.168.1.2"));
        assert!(!tag_on.contains("qos:grp-app@192.168.1.73"));

        // Snooze Group 1 at 21:00 for 30m -> Group 1 scheduled soft_limit & app_block pause!
        let snz = disp
            .curfewsnooze_at(&json!({"id": gid1, "minutes": 30}), mon_2100 as u64)
            .await;
        assert_eq!(snz["success"], true);

        let lim_snz = disp.reconcile_zora_limit_at(mon_2100 + 60).await.unwrap();
        let lim_snz_txt = lim_snz["script"].as_str().unwrap();
        assert!(!lim_snz_txt.contains("192.168.1.71"), "snoozed group soft_limit must pause");
        assert!(lim_snz_txt.contains("192.168.1.74"), "always group must remain active");

        let (tag_snz, _, _, _) = disp.build_zora_tag_ruleset_at(None, mon_2100 + 60);
        assert!(!tag_snz.contains("qos:grp-app@192.168.1.71"), "snoozed group app_block must pause");
        assert!(tag_snz.contains("qos:grp-app@192.168.1.74"));
    }

    #[tokio::test]
    async fn test_auto_enroll_unknown_baseline_safeguard_and_pruning() {
        let td = TestDir::new("auto-enroll");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Pre-existing home devices BEFORE enabling auto_enroll_unknown:
        // e1: existing ARP device (baseline)
        // e2: named device in names.json
        // e3: whitelisted device
        // e4: trusted proxy
        // e5: already in another group
        fs::write(
            state.join("trusted_proxies.json"),
            json!({ "192.168.1.2": true }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("names.json"),
            json!({ "aa:bb:cc:dd:ee:e2": "LivingRoomTV" }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("whitelist.json"),
            json!({ "macs": ["aa:bb:cc:dd:ee:e3"] }).to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             192.168.1.10     0x1         0x2         aa:bb:cc:dd:ee:e1     *        br-lan\n\
             192.168.1.11     0x1         0x2         aa:bb:cc:dd:ee:e2     *        br-lan\n\
             192.168.1.12     0x1         0x2         aa:bb:cc:dd:ee:e3     *        br-lan\n\
             192.168.1.2      0x1         0x2         aa:bb:cc:dd:ee:e4     *        br-lan\n\
             192.168.1.15     0x1         0x2         aa:bb:cc:dd:ee:e5     *        br-lan\n",
        )
        .unwrap();

        let _other_grp = disp
            .rpc_groupadd(&json!({
                "name": "Family",
                "macs": "aa:bb:cc:dd:ee:e5"
            }))
            .await;

        // Create Guest group with auto_enroll_unknown=false first, then toggle false -> true!
        let g = disp
            .rpc_groupadd(&json!({
                "name": "GuestAuto",
                "extra": r#"{"preset":"guest","auto_enroll_unknown":false}"#
            }))
            .await;
        assert_eq!(g["success"], true);
        let gid = g["id"].as_u64().unwrap();

        let enable = disp
            .rpc_groupset(&json!({
                "id": gid,
                "extra": r#"{"auto_enroll_unknown":true}"#
            }))
            .await;
        assert_eq!(enable["success"], true);

        // Running auto_enroll right away MUST enroll 0 devices (baseline safeguard!)
        assert_eq!(disp.auto_enroll_unknown_devices().await, 0);

        // Now a brand-new unknown stranger (ee:f1) AND a new named device (ee:f2) join ARP!
        fs::write(
            state.join("names.json"),
            json!({
                "aa:bb:cc:dd:ee:e2": "LivingRoomTV",
                "aa:bb:cc:dd:ee:f2": "NewLaptop"
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             192.168.1.10     0x1         0x2         aa:bb:cc:dd:ee:e1     *        br-lan\n\
             192.168.1.11     0x1         0x2         aa:bb:cc:dd:ee:e2     *        br-lan\n\
             192.168.1.12     0x1         0x2         aa:bb:cc:dd:ee:e3     *        br-lan\n\
             192.168.1.2      0x1         0x2         aa:bb:cc:dd:ee:e4     *        br-lan\n\
             192.168.1.15     0x1         0x2         aa:bb:cc:dd:ee:e5     *        br-lan\n\
             192.168.1.91     0x1         0x2         aa:bb:cc:dd:ee:f1     *        br-lan\n\
             192.168.1.92     0x1         0x2         aa:bb:cc:dd:ee:f2     *        br-lan\n",
        )
        .unwrap();

        // ONLY ee:f1 (brand-new unknown) must be auto-enrolled!
        assert_eq!(disp.auto_enroll_unknown_devices().await, 1);

        let gl = disp.rpc_grouplist();
        let guest = gl["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"].as_u64() == Some(gid))
            .unwrap();
        assert_eq!(guest["macs"], json!(["aa:bb:cc:dd:ee:f1"]));
        assert_eq!(guest["auto_enrolled_macs"], json!(["aa:bb:cc:dd:ee:f1"]));
        assert_eq!(guest["auto_enrolled_count"], 1);

        // Whitelisting ee:f1 must prune it from auto_enrolled_macs
        assert_eq!(
            disp.rpc_wladd(&json!({"mac": "aa:bb:cc:dd:ee:f1"})).await["success"],
            true
        );
        let gl2 = disp.rpc_grouplist();
        let guest2 = gl2["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"].as_u64() == Some(gid))
            .unwrap();
        assert_eq!(guest2["auto_enrolled_count"], 0);
        assert_eq!(guest2["auto_enrolled_macs"], json!([]));
    }

    #[tokio::test]
    async fn test_lan_isolate_mode_parsing_persistence_and_grouplist_active() {
        // Lenient parser: valid values + unknown/null -> "off"
        assert_eq!(parse_group_lan_isolate_mode_lenient(None), "off");
        assert_eq!(parse_group_lan_isolate_mode_lenient(Some(&json!(null))), "off");
        assert_eq!(parse_group_lan_isolate_mode_lenient(Some(&json!(""))), "off");
        assert_eq!(parse_group_lan_isolate_mode_lenient(Some(&json!("off"))), "off");
        assert_eq!(
            parse_group_lan_isolate_mode_lenient(Some(&json!("ALWAYS"))),
            "always"
        );
        assert_eq!(
            parse_group_lan_isolate_mode_lenient(Some(&json!("scheduled"))),
            "scheduled"
        );
        assert_eq!(
            parse_group_lan_isolate_mode_lenient(Some(&json!("bogus"))),
            "off"
        );
        assert_eq!(parse_group_lan_isolate_mode_lenient(Some(&json!(123))), "off");

        let td = TestDir::new("lan-iso-mode");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // Strict RPC rejects invalid lan_isolate_mode
        let bad = disp
            .rpc_groupadd(&json!({
                "name": "BadIso",
                "extra": r#"{"lan_isolate_mode":"never"}"#
            }))
            .await;
        assert_eq!(bad["success"], false);
        assert!(bad["error"]
            .as_str()
            .unwrap_or("")
            .contains("lan_isolate_mode"));

        // Schedule: Monday 20:00..23:00 (2026-12-28 is Monday)
        let sched = disp
            .rpc_schedadd(&json!({
                "name": "EveningIso",
                "days": [1],
                "start": "20:00",
                "stop": "23:00"
            }))
            .await;
        let sid = sched["id"].as_u64().unwrap();

        // Group 1: default ("off")
        let g_off = disp
            .rpc_groupadd(&json!({
                "name": "DefaultOff",
                "macs": "aa:bb:cc:dd:ee:80"
            }))
            .await;
        assert_eq!(g_off["success"], true);
        assert_eq!(g_off["lan_isolate_mode"], "off");

        // Group 2: "always"
        let g_always = disp
            .rpc_groupadd(&json!({
                "name": "GuestAlways",
                "macs": "aa:bb:cc:dd:ee:81",
                "extra": r#"{"preset":"guest","lan_isolate_mode":"always"}"#
            }))
            .await;
        assert_eq!(g_always["success"], true);
        assert_eq!(g_always["lan_isolate_mode"], "always");
        let gid_always = g_always["id"].as_u64().unwrap();

        // groupset without extra preserves lan_isolate_mode
        let gset = disp
            .rpc_groupset(&json!({
                "id": gid_always,
                "name": "GuestAlwaysRenamed"
            }))
            .await;
        assert_eq!(gset["success"], true);

        // Group 3: "scheduled"
        let g_sched = disp
            .rpc_groupadd(&json!({
                "name": "IoTSched",
                "macs": "aa:bb:cc:dd:ee:82",
                "schedules": [sid],
                "extra": r#"{"preset":"iot","lan_isolate_mode":"scheduled"}"#
            }))
            .await;
        assert_eq!(g_sched["success"], true);
        assert_eq!(g_sched["lan_isolate_mode"], "scheduled");
        let gid_sched = g_sched["id"].as_u64().unwrap();

        let mon_1900 = make_local_ts(2026, 12, 28, 19, 0);
        let mon_2100 = make_local_ts(2026, 12, 28, 21, 0);

        // Outside schedule (19:00): off=false, always=true, scheduled=false
        let gl_out = disp.build_grouplist_at(mon_1900);
        assert_eq!(gl_out["groups"][0]["lan_isolate_mode"], "off");
        assert_eq!(gl_out["groups"][0]["lan_isolate_active"], false);
        assert_eq!(gl_out["groups"][1]["name"], "GuestAlwaysRenamed");
        assert_eq!(gl_out["groups"][1]["lan_isolate_mode"], "always");
        assert_eq!(gl_out["groups"][1]["lan_isolate_active"], true);
        assert_eq!(gl_out["groups"][2]["lan_isolate_mode"], "scheduled");
        assert_eq!(gl_out["groups"][2]["lan_isolate_active"], false);

        // Inside schedule (21:00): off=false, always=true, scheduled=true
        let gl_in = disp.build_grouplist_at(mon_2100);
        assert_eq!(gl_in["groups"][0]["lan_isolate_active"], false);
        assert_eq!(gl_in["groups"][1]["lan_isolate_active"], true);
        assert_eq!(gl_in["groups"][2]["lan_isolate_active"], true);

        // Snooze scheduled group at 21:00 for 30m -> scheduled becomes false during snooze
        let snz = disp
            .curfewsnooze_at(&json!({"id": gid_sched, "minutes": 30}), mon_2100 as u64)
            .await;
        assert_eq!(snz["success"], true);
        let gl_snz = disp.build_grouplist_at(mon_2100 + 10 * 60);
        assert_eq!(gl_snz["groups"][1]["lan_isolate_active"], true);
        assert_eq!(gl_snz["groups"][2]["lan_isolate_active"], false);

        // After snooze expires (21:30): scheduled becomes true again
        let gl_exp = disp.build_grouplist_at(mon_2100 + 30 * 60);
        assert_eq!(gl_exp["groups"][2]["lan_isolate_active"], true);

        // Cancel snooze explicitly via minutes=0 -> immediate true
        let _ = disp
            .curfewsnooze_at(&json!({"id": gid_sched, "minutes": 60}), mon_2100 as u64)
            .await;
        assert_eq!(
            disp.build_grouplist_at(mon_2100 + 60)["groups"][2]["lan_isolate_active"],
            false
        );
        let cancel = disp
            .curfewsnooze_at(&json!({"id": gid_sched, "minutes": 0}), (mon_2100 + 120) as u64)
            .await;
        assert_eq!(cancel["success"], true);
        assert_eq!(
            disp.build_grouplist_at(mon_2100 + 120)["groups"][2]["lan_isolate_active"],
            true
        );

        // Top-level lan_isolate_mode fallback works for both groupadd and groupset
        let g_top = disp
            .rpc_groupadd(&json!({
                "name": "TopLevelIso",
                "macs": "aa:bb:cc:dd:ee:83",
                "lan_isolate_mode": "always"
            }))
            .await;
        assert_eq!(g_top["success"], true);
        assert_eq!(g_top["lan_isolate_mode"], "always");
        let gid_top = g_top["id"].as_u64().unwrap();

        let g_top_set = disp
            .rpc_groupset(&json!({
                "id": gid_top,
                "lan_isolate_mode": "off"
            }))
            .await;
        assert_eq!(g_top_set["success"], true);
        assert_eq!(
            disp.build_grouplist_at(mon_2100)["groups"][3]["lan_isolate_mode"],
            "off"
        );
    }

    #[tokio::test]
    async fn test_lan_isolate_nft_rendering_tproxy_safe_allow_dests_and_exemptions() {
        let td = TestDir::new("lan-iso-nft");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            state.join("trusted_proxies.json"),
            json!({ "192.168.1.2": true }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("whitelist.json"),
            json!({ "macs": ["aa:bb:cc:dd:ee:93"] }).to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:91 192.168.1.91 guest-phone *\n\
             1900000000 aa:bb:cc:dd:ee:92 192.168.1.2 lucky-proxy *\n\
             1900000000 aa:bb:cc:dd:ee:93 192.168.1.93 admin-mac *\n\
             1900000000 aa:bb:cc:dd:ee:94 192.168.1.94 iot-cam *\n\
             1900000000 02:42:ac:11:00:95 192.168.1.95 docker-guest *\n",
        )
        .unwrap();

        // Feed Docker LAA MACs into DeviceResolver (including one pointing to trusted proxy)
        {
            let mut resolver = disp.device_resolver.lock().unwrap();
            let now_inst = std::time::Instant::now();
            crate::device_id_bridge::observe_device_ip(
                &mut resolver,
                "02:42:ac:11:00:95",
                "192.168.1.95",
                now_inst,
            );
            crate::device_id_bridge::observe_device_ip(
                &mut resolver,
                "02:42:ac:11:00:96",
                "192.168.1.2",
                now_inst,
            );
        }

        // blocked.json, blocked_ips.json, ports.json are ALL empty!
        let g = disp
            .rpc_groupadd(&json!({
                "name": "GuestLANIso",
                "macs": "aa:bb:cc:dd:ee:91, aa:bb:cc:dd:ee:92, aa:bb:cc:dd:ee:93, aa:bb:cc:dd:ee:94, 02:42:ac:11:00:95, 02:42:ac:11:00:96",
                "extra": json!({
                    "preset": "guest",
                    "lan_isolate_mode": "always",
                    "allow_dests": ["192.168.1.50", "fd00::50"]
                }).to_string()
            }))
            .await;
        assert_eq!(g["success"], true, "groupadd failed: {g}");
        let gid = g["id"].as_u64().unwrap();

        let rec = disp.reconcile_zora_block().await.unwrap();
        assert_eq!(rec["active"], true);
        assert_eq!(rec["mac_count"], 0);
        assert_eq!(rec["lan_isolate_count"], 3); // ee:91, ee:94, 02:42:...:95

        let rule_file = tmp.join("90-zora-block.nft");
        assert!(rule_file.exists(), "zora_block must be active for lan_isolate alone");
        let nft = fs::read_to_string(&rule_file).unwrap();
        assert!(!nft.contains('\r'), "nft ruleset must be LF-only");
        assert!(nft.contains("table inet zora_block {"));

        // Verify lan_iso_input_filter is honk TPROXY-safe (ONLY fib daddr type local)
        let iso_in_filter = nft
            .split("chain lan_iso_input_filter {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("lan_iso_input_filter missing");
        assert!(iso_in_filter.contains("fib daddr type != local return"));
        assert!(!iso_in_filter.contains("unicast"));
        assert!(iso_in_filter.contains("ct state established,related accept"));
        assert!(iso_in_filter.contains("udp dport { 67, 68, 546, 547 } accept"));
        assert!(iso_in_filter.contains(
            "icmpv6 type { nd-router-solicit, nd-neighbor-solicit, nd-neighbor-advert } accept"
        ));
        assert!(iso_in_filter.contains("meta l4proto { tcp, udp } th dport 53 accept"));
        assert!(iso_in_filter.contains("\tcounter reject"));

        // Verify user_lan_iso_input members, Docker IP-mode safety, proxy & whitelist exemptions
        let iso_in = nft
            .split("chain user_lan_iso_input {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("user_lan_iso_input missing");
        assert!(iso_in.contains("type filter hook input priority -1; policy accept;"));
        assert!(iso_in.contains("ether saddr aa:bb:cc:dd:ee:91 jump lan_iso_input_filter"));
        assert!(iso_in.contains("ether saddr aa:bb:cc:dd:ee:94 jump lan_iso_input_filter"));
        assert!(
            iso_in.contains("ip saddr 192.168.1.95 jump lan_iso_input_filter"),
            "Docker LAA MAC must use safe single-IP match:\n{iso_in}"
        );
        assert!(
            !iso_in.contains("ether saddr 02:42:ac:11:00:95"),
            "Docker LAA MAC must never use ether saddr"
        );
        assert!(
            !iso_in.contains("aa:bb:cc:dd:ee:92")
                && !iso_in.contains("192.168.1.2")
                && !iso_in.contains("02:42:ac:11:00:96"),
            "trusted proxy must NEVER be isolated:\n{iso_in}"
        );
        assert!(
            !iso_in.contains("aa:bb:cc:dd:ee:93"),
            "whitelisted MAC must be skipped:\n{iso_in}"
        );

        // Verify lan_iso_fwd_filter
        let iso_fwd_filter = nft
            .split("chain lan_iso_fwd_filter {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("lan_iso_fwd_filter missing");
        assert!(iso_fwd_filter.contains("ct state established,related accept"));
        assert!(iso_fwd_filter.contains(
            "ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } counter reject"
        ));
        assert!(iso_fwd_filter.contains("ip6 daddr { fc00::/7, fe80::/10 } counter reject"));
        assert!(iso_fwd_filter.contains("oifname \"br-lan\" counter reject"));

        // Verify user_lan_iso_forward: allow_dests precede jump, IPv4-only mexpr never mixes ip6 daddr
        let iso_fwd = nft
            .split("chain user_lan_iso_forward {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("user_lan_iso_forward missing");
        assert!(iso_fwd.contains("type filter hook forward priority -1; policy accept;"));
        let pos_v4_allow = iso_fwd
            .find("ether saddr aa:bb:cc:dd:ee:91 ip daddr { 192.168.1.50 } accept")
            .expect("v4 allow_dests missing in user_lan_iso_forward");
        let pos_v6_allow = iso_fwd
            .find("ether saddr aa:bb:cc:dd:ee:91 ip6 daddr { fd00::50 } accept")
            .expect("v6 allow_dests missing in user_lan_iso_forward");
        let pos_jump = iso_fwd
            .find("ether saddr aa:bb:cc:dd:ee:91 jump lan_iso_fwd_filter")
            .expect("lan_iso_fwd_filter jump missing");
        assert!(pos_v4_allow < pos_jump, "v4 allow_dests must precede jump");
        assert!(pos_v6_allow < pos_jump, "v6 allow_dests must precede jump");
        assert!(iso_fwd.contains("ip saddr 192.168.1.95 ip daddr { 192.168.1.50 } accept"));
        assert!(
            !iso_fwd.contains("ip saddr 192.168.1.95 ip6 daddr"),
            "must never mix ip saddr and ip6 daddr in one nft rule"
        );

        // Blocking ee:94 in blocked.json skips it from user_lan_iso_* so blocked.json takes precedence
        assert_eq!(
            disp.rpc_block(&json!({"mac": "aa:bb:cc:dd:ee:94"})).await["success"],
            true
        );
        let nft_blk = fs::read_to_string(&rule_file).unwrap();
        let pre_in = nft_blk
            .split("chain user_pre_input {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .unwrap();
        let iso_in2 = nft_blk
            .split("chain user_lan_iso_input {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .unwrap();
        let iso_fwd2 = nft_blk
            .split("chain user_lan_iso_forward {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .unwrap();
        assert!(pre_in.contains("aa:bb:cc:dd:ee:94"));
        assert!(
            !iso_in2.contains("aa:bb:cc:dd:ee:94") && !iso_fwd2.contains("aa:bb:cc:dd:ee:94"),
            "device in blocked.json must be skipped in user_lan_iso_*"
        );
        assert!(iso_in2.contains("aa:bb:cc:dd:ee:91"));

        // Turning off lan_isolate_mode and unblocking ee:94 unloads table inet zora_block cleanly
        assert_eq!(
            disp.rpc_groupset(&json!({
                "id": gid,
                "extra": r#"{"lan_isolate_mode":"off"}"#
            }))
            .await["success"],
            true
        );
        assert_eq!(
            disp.rpc_unblock(&json!({"mac": "aa:bb:cc:dd:ee:94"})).await["success"],
            true
        );
        assert!(
            !rule_file.exists(),
            "zora_block rule file must be removed when no rules remain"
        );
    }

    #[tokio::test]
    async fn test_lan_isolate_scheduled_transitions_and_snooze_reconcile() {
        let td = TestDir::new("lan-iso-sched");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        let sched = disp
            .rpc_schedadd(&json!({
                "name": "NightGuest",
                "days": [1],
                "start": "20:00",
                "stop": "23:00"
            }))
            .await;
        let sid = sched["id"].as_u64().unwrap();

        let g = disp
            .rpc_groupadd(&json!({
                "name": "SchedIsoGroup",
                "macs": "aa:bb:cc:dd:ee:97",
                "schedules": [sid],
                "extra": r#"{"lan_isolate_mode":"scheduled"}"#
            }))
            .await;
        assert_eq!(g["success"], true);
        let gid = g["id"].as_u64().unwrap();

        // Keep blocked.json empty regardless of wall-clock day/time when tests run.
        let _ = fs::remove_file(state.join("blocked.json"));
        let _ = fs::remove_file(tmp.join("90-zora-block.nft"));

        let mon_1900 = make_local_ts(2026, 12, 28, 19, 0);
        let mon_2100 = make_local_ts(2026, 12, 28, 21, 0);
        let rule_file = tmp.join("90-zora-block.nft");

        // Outside schedule window -> inactive, no table emitted
        let r_off = disp.reconcile_zora_block_at(mon_1900).await.unwrap();
        assert_eq!(r_off["active"], false);
        assert_eq!(r_off["lan_isolate_count"], 0);
        assert!(!rule_file.exists());

        // Inside schedule window -> active, user_lan_iso_* emitted
        let r_on = disp.reconcile_zora_block_at(mon_2100).await.unwrap();
        assert_eq!(r_on["active"], true);
        assert_eq!(r_on["lan_isolate_count"], 1);
        let nft_on = fs::read_to_string(&rule_file).unwrap();
        assert!(nft_on.contains("chain user_lan_iso_input {"));
        assert!(nft_on.contains("ether saddr aa:bb:cc:dd:ee:97 jump lan_iso_input_filter"));
        assert!(nft_on.contains("chain user_lan_iso_forward {"));

        // Snooze at 21:00 -> immediately removes scheduled lan_isolate rules
        let snz = disp
            .curfewsnooze_at(&json!({"id": gid, "minutes": 30}), mon_2100 as u64)
            .await;
        assert_eq!(snz["success"], true);
        assert!(
            !rule_file.exists(),
            "snoozing scheduled lan_isolate group must unload zora_block when no other rules exist"
        );

        // Delete group -> stays cleanly unloaded
        assert_eq!(
            disp.rpc_groupdel(&json!({"id": gid})).await["success"],
            true
        );
        assert!(!rule_file.exists());
    }

    #[tokio::test]
    async fn test_decoupled_schedule_actions_independent_of_group_mode() {
        let td = TestDir::new("sched-decoupled");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // 1) Schedule with rate limit + app block + lan_isolate ONLY (no WAN block)
        let s1 = disp
            .rpc_schedadd(&json!({
                "name": "Day Cap",
                "mode": "weekly",
                "days": "0,1,2,3,4,5,6",
                "start": "00:00",
                "stop": "23:59",
                "actions": {
                    "block": false,
                    "soft_limit": { "down_mbps": 8, "up_mbps": 4, "ct_limit": 0 },
                    "blocked_apps": ["Douyin", "Bilibili"],
                    "lan_isolate": true
                }
            }))
            .await;
        assert_eq!(s1["success"], true, "schedadd failed: {s1}");
        let sid = s1["id"].as_u64().unwrap();
        assert_eq!(s1["rule"]["actions"]["block"], false);
        assert_eq!(s1["rule"]["actions"]["soft_limit"]["down_mbps"], 8.0);
        assert_eq!(s1["rule"]["actions"]["lan_isolate"], true);

        // schedlist must also expose actions (not only schedadd/schedset responses)
        let sl_resp = disp.rpc_schedlist();
        assert_eq!(sl_resp["rules"][0]["actions"]["block"], false);
        assert_eq!(sl_resp["rules"][0]["actions"]["soft_limit"]["down_mbps"], 8.0);
        assert_eq!(sl_resp["rules"][0]["actions"]["lan_isolate"], true);

        // 2) Reject empty actions payload
        let bad = disp
            .rpc_schedadd(&json!({
                "name": "Empty",
                "mode": "weekly",
                "days": "1",
                "start": "01:00",
                "stop": "02:00",
                "actions": { "block": false, "blocked_apps": [], "lan_isolate": false }
            }))
            .await;
        assert_eq!(bad["success"], false);

        // 3) Group with ALL baseline toggles OFF still picks up active schedule actions!
        let g = disp
            .rpc_groupadd(&json!({
                "name": "Kids",
                "macs": "aa:bb:cc:dd:ee:99",
                "schedules": [sid],
                "policy": { "scope": "wan_only", "action": "reject" },
                "extra": {
                    "block_mode": "off",
                    "soft_limit": { "mode": "off", "down_mbps": 0, "up_mbps": 0, "ct_limit": 0 },
                    "app_block_mode": "off",
                    "blocked_apps": []
                }
            }))
            .await;
        assert_eq!(g["success"], true, "groupadd failed: {g}");

        // Must NOT WAN-block the device!
        let _ = disp.rpc_schedeval().await;
        let blocked = read_json_object_fresh(&state.join("blocked.json"));
        assert!(
            !blocked.contains_key("aa:bb:cc:dd:ee:99"),
            "non-blocking schedule must not WAN-block: {blocked:?}"
        );

        let gl = disp.rpc_grouplist();
        let grp = &gl["groups"][0];
        assert_eq!(grp["schedule_active"], true);
        assert_eq!(grp["schedule_block_active"], false);
        assert_eq!(grp["soft_limit_active"], true);
        assert_eq!(grp["effective_soft_limit"]["down_mbps"], 8.0);
        assert_eq!(grp["app_block_active"], true);
        assert_eq!(grp["effective_blocked_apps"], json!(["Douyin", "Bilibili"]));
        assert_eq!(grp["effective_lan_isolate"], true);

        // 4) Legacy schedule rule without `actions` defaults to `{ block: true }`
        let def_acts = parse_schedule_actions_lenient(None);
        assert!(def_acts.block);
        assert!(!def_acts.has_limit());
        assert!(def_acts.blocked_apps.is_empty());
        assert!(!def_acts.lan_isolate);

        // 5) Updating schedule to block with scope override activates schedule_block_active + effective_block_scope
        let s2 = disp
            .rpc_schedset(&json!({
                "id": sid,
                "name": "Night Isolate",
                "mode": "weekly",
                "days": "0,1,2,3,4,5,6",
                "start": "00:00",
                "stop": "23:59",
                "actions": { "block": true, "block_scope": "infra_only" }
            }))
            .await;
        assert_eq!(s2["success"], true, "schedset failed: {s2}");
        let gl2 = disp.rpc_grouplist();
        let grp2 = &gl2["groups"][0];
        assert_eq!(grp2["schedule_block_active"], true);
        assert_eq!(grp2["effective_block_scope"], "infra_only");
        assert_eq!(grp2["soft_limit_active"], false);
        assert_eq!(grp2["app_block_active"], false);
        assert_eq!(grp2["effective_lan_isolate"], false);
    }

    #[tokio::test]
    async fn test_curfew_policies_reusable_and_schedule_binding() {
        let td = TestDir::new("curfew-policies");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // 1) Create reusable Guest policy (lan_isolate + 20M cap + port block 445)
        let p1 = disp
            .rpc_policyadd(&json!({
                "policy": {
                    "name": "Guest Isolation",
                    "preset": "guest",
                    "block": false,
                    "lan_isolate": true,
                    "soft_limit": { "down_mbps": 20, "up_mbps": 10, "ct_limit": 0 },
                    "blocked_apps": ["BitTorrent"],
                    "ports": [{ "port": "445", "proto": "tcp", "direction": "forward", "note": "SMB" }]
                }
            }))
            .await;
        assert_eq!(p1["success"], true, "policyadd failed: {p1}");
        let pid = p1["id"].as_u64().unwrap();

        // 2) Create schedule referencing policy_ids
        let s = disp
            .rpc_schedadd(&json!({
                "name": "Day Guest",
                "mode": "weekly",
                "days": "0,1,2,3,4,5,6",
                "start": "00:00",
                "stop": "23:59",
                "policy_ids": [pid]
            }))
            .await;
        assert_eq!(s["success"], true, "schedadd failed: {s}");
        assert_eq!(s["rule"]["policy_ids"], json!([pid]));
        assert_eq!(s["rule"]["policy_names"], json!(["Guest Isolation"]));
        let sid = s["id"].as_u64().unwrap();

        // 3) Create slim group binding that schedule
        let g = disp
            .rpc_groupadd(&json!({
                "name": "Guests",
                "macs": "aa:bb:cc:dd:ee:77",
                "schedules": [sid],
                "extra": { "policy_ids": [pid] }
            }))
            .await;
        assert_eq!(g["success"], true, "groupadd failed: {g}");

        let gl = disp.rpc_grouplist();
        let grp = &gl["groups"][0];
        assert_eq!(grp["policy_ids"], json!([pid]));
        assert_eq!(grp["bound_policies"][0]["name"], "Guest Isolation");
        assert_eq!(grp["effective_lan_isolate"], true);
        assert_eq!(grp["soft_limit_active"], true);
        assert_eq!(grp["effective_soft_limit"]["down_mbps"], 20.0);
        assert_eq!(grp["effective_blocked_apps"], json!(["BitTorrent"]));

        // 4) Policy port rule must be rendered into inet zora_block user_port_forward
        let nft = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(
            nft.contains("ether saddr aa:bb:cc:dd:ee:77 tcp dport 445 counter drop"),
            "policy port rule missing in nft:\n{nft}"
        );

        // 5) Deleting policy cascades out of groups.json & schedule.json
        let del = disp.rpc_policydel(&json!({ "id": pid })).await;
        assert_eq!(del["success"], true);
        let gl2 = disp.rpc_grouplist();
        assert_eq!(gl2["groups"][0]["policy_ids"], json!([]));
        assert_eq!(gl2["groups"][0]["effective_lan_isolate"], false);
        let sl2 = disp.rpc_schedlist();
        assert_eq!(sl2["rules"][0]["policy_ids"], json!([]));
    }

    #[tokio::test]
    async fn test_group_rules_policy_x_time() {
        let td = TestDir::new("group-rules-pxt");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        let p = disp
            .rpc_policyadd(&json!({
                "policy": {
                    "name": "Block WAN",
                    "block": true,
                    "block_scope": "wan_only",
                    "block_action": "reject"
                }
            }))
            .await;
        assert_eq!(p["success"], true, "policyadd failed: {p}");
        let pid = p["id"].as_u64().unwrap();

        let s = disp
            .rpc_schedadd(&json!({
                "name": "Workday",
                "mode": "weekly",
                "days": "0,1,2,3,4,5,6",
                "start": "00:00",
                "stop": "23:59"
            }))
            .await;
        assert_eq!(s["success"], true, "schedadd failed: {s}");
        let sid = s["id"].as_u64().unwrap();

        let g = disp
            .rpc_groupadd(&json!({
                "name": "Kids",
                "macs": "aa:bb:cc:dd:ee:88"
            }))
            .await;
        assert_eq!(g["success"], true, "groupadd failed: {g}");
        let gid = g["id"].as_u64().unwrap();

        // Add always rule
        let r_always = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid,
                "when": "always"
            }))
            .await;
        assert_eq!(r_always["success"], true, "always ruleadd failed: {r_always}");
        let rid_always = r_always["rules"][0]["id"].as_u64().unwrap();

        // Add schedule rule
        let r_sched = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid,
                "when": "schedule",
                "schedule_id": sid
            }))
            .await;
        assert_eq!(r_sched["success"], true, "sched ruleadd failed: {r_sched}");
        assert_eq!(r_sched["rules"].as_array().unwrap().len(), 2);

        // Add timed rule (1h)
        let r_timed = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid,
                "when": "timed",
                "minutes": "60"
            }))
            .await;
        assert_eq!(r_timed["success"], true, "timed ruleadd failed: {r_timed}");
        let rules_arr = r_timed["rules"].as_array().unwrap();
        assert_eq!(rules_arr.len(), 3);
        let until_ts = rules_arr
            .iter()
            .find(|x| x["when"] == "timed")
            .unwrap()["until"]
            .as_i64()
            .unwrap();

        // grouplist emits enriched rules[] and schedlist reports bound_groups from rules[]
        let gl = disp.rpc_grouplist();
        let g_rules = gl["groups"][0]["rules"].as_array().unwrap();
        assert_eq!(g_rules.len(), 3);
        assert_eq!(g_rules[0]["policy_name"], "Block WAN");
        let sl = disp.rpc_schedlist();
        assert_eq!(sl["rules"][0]["bound_groups"], json!(["Kids"]));

        // Remove always rule
        let del_r = disp
            .rpc_groupruledel(&json!({ "group_id": gid, "rule_id": rid_always }))
            .await;
        assert_eq!(del_r["success"], true, "groupruledel failed: {del_r}");
        assert_eq!(del_r["rules"].as_array().unwrap().len(), 2);

        // Expired timed rule is pruned by schedeval_at
        let _ = disp.schedeval_at(until_ts + 5).await;
        let gl_after_exp = disp.rpc_grouplist();
        let rem = gl_after_exp["groups"][0]["rules"].as_array().unwrap();
        assert_eq!(rem.len(), 1);
        assert_eq!(rem[0]["when"], "schedule");

        // Deleting schedule cascades out of group rules[]
        let sdel = disp.rpc_scheddel(&json!({ "id": sid })).await;
        assert_eq!(sdel["success"], true);
        let gl_after_sdel = disp.rpc_grouplist();
        assert_eq!(gl_after_sdel["groups"][0]["rules"], json!([]));

        // Re-add always rule, then delete policy -> cascades out of group rules[]
        let _ = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid,
                "when": "always"
            }))
            .await;
        let pdel = disp.rpc_policydel(&json!({ "id": pid })).await;
        assert_eq!(pdel["success"], true);
        let gl_after_pdel = disp.rpc_grouplist();
        assert_eq!(gl_after_pdel["groups"][0]["rules"], json!([]));
    }

    #[tokio::test]
    async fn test_curfew_policy_lan_isolate_and_allow_dests_nft_emission() {
        let td = TestDir::new("curfew-policy-lan-iso-nft");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        // 1. Policy with lan_isolate + allow_dests (no WAN block)
        let p_iso = disp
            .rpc_policyadd(&json!({
                "policy": {
                    "name": "Guest Policy Iso",
                    "block": false,
                    "lan_isolate": true,
                    "allow_dests": ["192.168.99.50"]
                }
            }))
            .await;
        assert_eq!(p_iso["success"], true, "policyadd failed: {p_iso}");
        let pid_iso = p_iso["id"].as_u64().unwrap();

        let g = disp
            .rpc_groupadd(&json!({
                "name": "PolicyGuests",
                "macs": "aa:bb:cc:dd:ee:66"
            }))
            .await;
        assert_eq!(g["success"], true, "groupadd failed: {g}");
        let gid = g["id"].as_u64().unwrap();

        // Unrecognized `when` must be rejected instead of silently defaulting to "always"
        let bad_when = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid_iso,
                "when": "bogus_when"
            }))
            .await;
        assert_eq!(bad_when["success"], false, "unrecognized when must fail: {bad_when}");

        // Bind via Policy × Time rule (when: "always")
        let r_add = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid_iso,
                "when": "always"
            }))
            .await;
        assert_eq!(r_add["success"], true, "groupruleadd failed: {r_add}");

        // Flags, grouplist, and active check all see CurfewPolicy.lan_isolate
        let flags = disp.groups_policy_flags();
        assert!(flags.has_any_lan_isolate);
        assert!(disp.has_active_lan_isolate_at(now_unix_secs() as i64));
        let gl = disp.rpc_grouplist();
        assert_eq!(gl["groups"][0]["effective_lan_isolate"], true);
        assert_eq!(gl["groups"][0]["lan_isolate_active"], true);

        // Rendered nftables ruleset MUST emit user_lan_iso_input + user_lan_iso_forward + policy allow_dests
        let rule_file = tmp.join("90-zora-block.nft");
        let nft = fs::read_to_string(&rule_file).expect("90-zora-block.nft must be emitted");
        assert!(nft.contains("chain user_lan_iso_input {"));
        assert!(nft.contains("ether saddr aa:bb:cc:dd:ee:66 jump lan_iso_input_filter"));
        assert!(nft.contains("chain user_lan_iso_forward {"));
        assert!(
            nft.contains("ether saddr aa:bb:cc:dd:ee:66 ip daddr { 192.168.99.50 } accept"),
            "policy allow_dests missing in user_lan_iso_forward:\n{nft}"
        );

        // 2. Also verify policy allow_dests appears in user_pre_forward when device is WAN-blocked
        let _ = disp
            .rpc_block(&json!({
                "mac": "aa:bb:cc:dd:ee:66",
                "policy": { "scope": "wan_only", "action": "reject" }
            }))
            .await;
        let nft_blk = fs::read_to_string(&rule_file).unwrap();
        let pre_fwd = nft_blk
            .split("chain user_pre_forward {")
            .nth(1)
            .and_then(|s| s.split("\n}").next())
            .expect("user_pre_forward missing");
        assert!(
            pre_fwd.contains("ether saddr aa:bb:cc:dd:ee:66 ip daddr { 192.168.99.50 } accept"),
            "policy allow_dests missing in user_pre_forward:\n{pre_fwd}"
        );
    }

    #[tokio::test]
    async fn test_curfew_policy_dynamic_blocked_app_groups_linkage_and_detach() {
        let td = TestDir::new("curfew-policy-app-groups");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        fs::write(
            tmp.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.1","devs":["br-lan"],"subnets":[{"ip":"192.168.1.1","plen":24,"cidr":"192.168.1.0/24"}]}"#,
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n\
192.168.1.120    0x1         0x2         aa:bb:cc:dd:ee:20     *        br-lan\n",
        )
        .unwrap();
        fs::write(
            state.join("apps.json"),
            serde_json::to_string(&json!({
                "apps": [
                    { "name": "王者荣耀", "class": "game", "sigs": [{ "host": "pvp.qq.com" }] },
                    { "name": "和平精英", "class": "game", "sigs": [{ "host": "gp.qq.com" }] },
                    { "name": "YouTube", "class": "video", "sigs": [{ "host": "youtube.com" }] },
                    { "name": "微信", "class": "social", "sigs": [{ "host": "weixin.qq.com" }] }
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            state.join("app_ips.json"),
            serde_json::to_string(&json!({
                "王者荣耀": ["119.29.29.29"],
                "YouTube": ["142.250.1.1"],
                "GenshinImpact": ["47.90.10.10"]
            }))
            .unwrap(),
        )
        .unwrap();

        // 1. Create custom app group ag_1 (0 quota rules exist)
        let ag1 = disp
            .rpc_appgroupset(&json!({
                "id": "ag_1",
                "name": "Kid Apps",
                "apps": ["YouTube"]
            }))
            .await;
        assert_eq!(ag1["success"], true, "appgroupset failed: {ag1}");

        // 2. Create CurfewPolicy referencing preset:game + custom ag_1 (with empty blocked_apps)
        let pol = disp
            .rpc_policyadd(&json!({
                "policy": {
                    "name": "Study Time",
                    "block": false,
                    "blocked_app_groups": ["preset:game", "ag_1"]
                }
            }))
            .await;
        assert_eq!(pol["success"], true, "policyadd failed: {pol}");
        assert_eq!(
            pol["policy"]["blocked_app_groups"],
            json!(["preset:game", "ag_1"])
        );
        let pid = pol["id"].as_u64().unwrap();

        // policylist exposes blocked_app_groups
        let plist = disp.rpc_policylist();
        assert_eq!(
            plist["policies"][0]["blocked_app_groups"],
            json!(["preset:game", "ag_1"])
        );

        // groups_policy_flags sees has_sched_app & has_any_app even with empty blocked_apps
        let flags = disp.groups_policy_flags();
        assert!(flags.has_sched_app);
        assert!(flags.has_any_app);

        // 3. Create device group and bind policy via Policy × Time rule
        let grp_resp = disp
            .rpc_groupadd(&json!({
                "name": "Kids",
                "macs": "aa:bb:cc:dd:ee:20"
            }))
            .await;
        assert_eq!(grp_resp["success"], true);
        let gid = grp_resp["id"].as_u64().unwrap();

        let rule_resp = disp
            .rpc_groupruleadd(&json!({
                "group_id": gid,
                "policy_id": pid,
                "when": "always"
            }))
            .await;
        assert_eq!(rule_resp["success"], true);

        // Verify grouplist expands both preset:game and ag_1
        let gl1 = disp.rpc_grouplist();
        assert_eq!(gl1["groups"][0]["app_block_active"], true);
        let eff1: Vec<String> = gl1["groups"][0]["effective_blocked_apps"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        assert!(eff1.contains(&"王者荣耀".to_string()));
        assert!(eff1.contains(&"和平精英".to_string()));
        assert!(eff1.contains(&"YouTube".to_string()));
        assert!(!eff1.contains(&"GenshinImpact".to_string()));

        // Verify zora_tag nftables script emitted drop rules for .120 + YouTube & 王者荣耀 IPs
        let nft1 = fs::read_to_string(state.join("appqos.nft")).expect("appqos.nft must exist");
        assert!(nft1.contains("192.168.1.120"), "device IP missing:\n{nft1}");
        assert!(nft1.contains("142.250.1.1"), "YouTube IP missing:\n{nft1}");
        assert!(nft1.contains("119.29.29.29"), "HoK IP missing:\n{nft1}");
        assert!(!nft1.contains("47.90.10.10"));

        // 4. Edit custom group ag_1 via appgroupset to add "GenshinImpact"
        //    WITHOUT touching the curfew policy — dynamic linkage must immediately reflect it!
        let ag1_upd = disp
            .rpc_appgroupset(&json!({
                "id": "ag_1",
                "name": "Kid Apps",
                "apps": ["YouTube", "GenshinImpact"]
            }))
            .await;
        assert_eq!(ag1_upd["success"], true);

        let gl2 = disp.rpc_grouplist();
        let eff2: Vec<String> = gl2["groups"][0]["effective_blocked_apps"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        assert!(
            eff2.contains(&"GenshinImpact".to_string()),
            "dynamically added app must immediately appear in effective_blocked_apps: {eff2:?}"
        );
        let nft2 = fs::read_to_string(state.join("appqos.nft")).unwrap();
        assert!(
            nft2.contains("47.90.10.10"),
            "appgroupset must immediately reconcile zora_tag even with 0 quota rules:\n{nft2}"
        );

        // 5. Delete custom group ag_1 via appgroupdel -> cleanly strips ag_1 from curfew_policies.json
        //    and immediately updates effective_blocked_apps + zora_tag!
        let del = disp.rpc_appgroupdel(&json!({ "id": "ag_1" })).await;
        assert_eq!(del["success"], true, "appgroupdel failed: {del}");

        let plist_after = disp.rpc_policylist();
        assert_eq!(
            plist_after["policies"][0]["blocked_app_groups"],
            json!(["preset:game"])
        );
        let gl3 = disp.rpc_grouplist();
        let eff3: Vec<String> = gl3["groups"][0]["effective_blocked_apps"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        assert!(!eff3.contains(&"YouTube".to_string()));
        assert!(!eff3.contains(&"GenshinImpact".to_string()));
        assert!(eff3.contains(&"王者荣耀".to_string()));
        let nft3 = fs::read_to_string(state.join("appqos.nft")).unwrap();
        assert!(!nft3.contains("47.90.10.10"));
        assert!(nft3.contains("119.29.29.29"));

        // 6. Verify large preset expansion (> 32 apps) is NOT truncated at MAX_BLOCKED_APPS (32)
        let many_apps: Vec<Value> = (1..=60)
            .map(|i| {
                json!({
                    "name": format!("GameApp{i:02}"),
                    "class": "game",
                    "sigs": [{ "host": format!("g{i}.example.com") }]
                })
            })
            .collect();
        fs::write(
            state.join("apps.json"),
            serde_json::to_string(&json!({ "apps": many_apps })).unwrap(),
        )
        .unwrap();
        disp.summaries.clear();
        let gl_big = disp.rpc_grouplist();
        let eff_big = gl_big["groups"][0]["effective_blocked_apps"]
            .as_array()
            .unwrap();
        assert_eq!(eff_big.len(), 60, "preset group expansion must not truncate at 32");
    }

    #[tokio::test]
    async fn test_rpc_curfew_preserves_permanent_manual_ban() {
        let td = TestDir::new("curfew-preserves-perm-manual");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        let mac = "aa:bb:cc:dd:ee:71";
        let blk = disp.rpc_block(&json!({ "mac": mac })).await;
        assert_eq!(blk["success"], true);

        let grp = disp
            .rpc_groupadd(&json!({ "name": "Kids", "macs": mac }))
            .await;
        assert_eq!(grp["success"], true);
        let gid = grp["id"].as_u64().unwrap();

        // Both timed curfew (minutes: 60) and permanent curfew (minutes: 0) must preserve manual permanent ban.
        for mins in [60u64, 0u64] {
            let cf = disp
                .rpc_curfew(&json!({ "id": gid, "minutes": mins }))
                .await;
            assert_eq!(cf["success"], true, "curfew({mins}) failed: {cf}");
            let blocked = read_json_object_fresh(&state.join("blocked.json"));
            assert_eq!(
                blocked[mac]["source"], "manual",
                "curfew({mins}) overwrote permanent manual ban"
            );
            assert!(
                blocked[mac].get("expires").is_none(),
                "curfew({mins}) added expires to permanent manual ban"
            );
        }
    }

    #[tokio::test]
    async fn test_curfewsnooze_respects_always_rule_in_other_group() {
        let td = TestDir::new("snooze-respects-other-always");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        let shared_mac = "aa:bb:cc:dd:ee:72";
        let only_g1_mac = "aa:bb:cc:dd:ee:73";

        let pol = disp
            .rpc_policyadd(&json!({
                "policy": { "name": "Always Block", "block": true, "block_scope": "wan_only" }
            }))
            .await;
        assert_eq!(pol["success"], true);
        let pid = pol["id"].as_u64().unwrap();

        let g1 = disp
            .rpc_groupadd(&json!({
                "name": "GroupA",
                "macs": format!("{shared_mac},{only_g1_mac}")
            }))
            .await;
        let g2 = disp
            .rpc_groupadd(&json!({ "name": "GroupB", "macs": shared_mac }))
            .await;
        let gid1 = g1["id"].as_u64().unwrap();
        let gid2 = g2["id"].as_u64().unwrap();

        // Both groups hold an `always` blocking rule.
        assert_eq!(
            disp.rpc_groupruleadd(&json!({ "group_id": gid1, "policy_id": pid, "when": "always" }))
                .await["success"],
            true
        );
        assert_eq!(
            disp.rpc_groupruleadd(&json!({ "group_id": gid2, "policy_id": pid, "when": "always" }))
                .await["success"],
            true
        );

        let now = now_unix_secs();
        let sn = disp
            .curfewsnooze_at(&json!({ "id": gid1, "minutes": 30 }), now)
            .await;
        assert_eq!(sn["success"], true, "snooze failed: {sn}");
        assert_eq!(sn["released"], 1);

        let blocked = read_json_object_fresh(&state.join("blocked.json"));
        assert!(
            blocked.contains_key(shared_mac),
            "shared MAC must stay blocked because GroupB has an active `when: always` blocking rule"
        );
        assert!(
            !blocked.contains_key(only_g1_mac),
            "unshared MAC in snoozed group should be released"
        );
    }

    #[tokio::test]
    async fn test_rpc_ipadd_update_updates_mono_and_reconciles() {
        let td = TestDir::new("ipadd-update-reconcile");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let disp = build_fw_dispatcher(&state, &tmp, false).await;

        let ip = "203.0.113.55";
        let r1 = disp.rpc_ipadd(&json!({ "ip": ip, "minutes": 5 })).await;
        assert_eq!(r1["success"], true);
        let mono1 = disp
            .temp_ban_mono_until
            .lock()
            .unwrap()
            .get(&format!("ip:{ip}"))
            .copied()
            .unwrap_or(0);
        assert!(mono1 > 0);

        // Remove rule_file to prove the update path invokes reconcile_zora_block().
        let _ = fs::remove_file(&disp.cfg.rule_file);
        assert!(!disp.cfg.rule_file.exists());

        // Extend minutes from 5 -> 60: must update temp_ban_mono_until AND regenerate rule_file.
        let r2 = disp.rpc_ipadd(&json!({ "ip": ip, "minutes": 60 })).await;
        assert_eq!(r2["success"], true);
        assert_eq!(r2["updated"], true);
        let mono2 = disp
            .temp_ban_mono_until
            .lock()
            .unwrap()
            .get(&format!("ip:{ip}"))
            .copied()
            .unwrap_or(0);
        assert!(mono2 > mono1, "mono deadline must advance on extension");
        assert!(disp.cfg.rule_file.exists(), "update must reconcile rule_file");

        // Upgrade to permanent (omit minutes): must clear temp_ban_mono_until and reconcile.
        let _ = fs::remove_file(&disp.cfg.rule_file);
        let r3 = disp.rpc_ipadd(&json!({ "ip": ip })).await;
        assert_eq!(r3["success"], true);
        assert_eq!(r3["updated"], true);
        assert!(r3["expires"].is_null());
        assert!(!disp
            .temp_ban_mono_until
            .lock()
            .unwrap()
            .contains_key(&format!("ip:{ip}")));
        assert!(disp.cfg.rule_file.exists(), "permanent upgrade must reconcile rule_file");
    }
}
