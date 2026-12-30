//! Logread auth parser, dnsmasq query/reply parser, streaming blocked-domain
//! matcher, and DNS hit buffering.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::Arc;

use serde::de::{self, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{json, Map, Value};

use crate::ringlog::DnsLogEntry;
use crate::rpc::{
    build_ip_to_mac, val_u64, BlockedDomainsSnapshot, CompactDomainSet, PendingDnsHit,
    ZoraDispatcher,
};
use crate::state::{normalize_mac, now_unix_secs, read_dhcp_leases, read_storage_policy};
use crate::write_util::{read_json_object_fresh, write_json_atomic};

use super::{parse_canonical_ip, RINGLOG_TMP_FLUSH_SEC};

const MAX_BLOCKED_DOMAINS_CACHE: usize = 300_000;
const MAX_ALLOW_DOMAINS_CACHE: usize = 16_384;
const MAX_DOMAINS_JSON_STREAM_BYTES: u64 = 32 * 1024 * 1024;
const DNSHITS_PENDING_MAX: usize = 1024;
const DNSHITS_TMP_FLUSH_SEC: u64 = 5;
const DNSHITS_MAX_RECENT: usize = 300;
const DNSHITS_MAX_HOUR_DOMAINS: usize = 200;
const DNSHITS_MAX_HOUR_CLIENTS: usize = 100;

/// Structured auth/session event parsed from a `logread -f` line (Dropbear, LuCI, OpenSSH).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedLogEvent {
    pub kind: &'static str,
    pub result: &'static str,
    pub ip: String,
    pub user: String,
    pub detail: String,
}

fn strip_addr_port(s: &str) -> Option<String> {
    if let Some(rest) = s.strip_prefix('[') {
        let inner = rest.split(']').next()?;
        return parse_canonical_ip(inner).map(|ip| ip.to_string());
    }
    // Strip trailing `:port` first for Dropbear `<ip:port>` (including `<2001:db8::1:443>`).
    if let Some((host, port)) = s.rsplit_once(':') {
        if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
            if let Some(ip) = parse_canonical_ip(host) {
                return Some(ip.to_string());
            }
        }
    }
    parse_canonical_ip(s).map(|ip| ip.to_string())
}

fn extract_ip_from_log(line: &str) -> Option<String> {
    let (_, after_from) = line.rsplit_once("from ")?;
    let rest = after_from.trim_start();
    if let Some(after_lt) = rest.strip_prefix('<') {
        let inside = after_lt.split('>').next()?;
        return strip_addr_port(inside);
    }
    if let Some(after_lb) = rest.strip_prefix('[') {
        let inside = after_lb.split(']').next()?;
        return parse_canonical_ip(inside).map(|ip| ip.to_string());
    }
    let tok = rest
        .split_whitespace()
        .next()?
        .trim_end_matches([',', ';', ')', '>']);
    // Parse bare IP first so unbracketed IPv6 (`from 2001:db8::1:2 port 54321`) is not truncated.
    if let Some(ip) = parse_canonical_ip(tok) {
        return Some(ip.to_string());
    }
    strip_addr_port(tok)
}

fn pick_quoted_user(line: &str) -> Option<String> {
    let (_, rest) = line.rsplit_once("for '")?;
    let user = rest.split('\'').next()?;
    (!user.is_empty()).then(|| user.to_string())
}

fn pick_quoted_after(line: &str, marker: &str) -> Option<String> {
    let (_, rest) = line.rsplit_once(marker)?;
    let (_, qrest) = rest.split_once('\'')?;
    let user = qrest.split('\'').next()?;
    (!user.is_empty()).then(|| user.to_string())
}

fn pick_exit_user(line: &str) -> Option<String> {
    let (_, rest) = line.rsplit_once("Exit (")?;
    let user = rest.split(')').next()?;
    (!user.is_empty()).then(|| user.to_string())
}

fn pick_after_marker_before_from(line: &str, marker: &str) -> Option<String> {
    let (before_from, _) = line.rsplit_once(" from ")?;
    let (_, rest) = before_from.rsplit_once(marker)?;
    let tok = rest.split_whitespace().next()?;
    let clean = tok.trim_matches('\'');
    (!clean.is_empty()).then(|| clean.to_string())
}

/// Parse a single `logread -f` line for LuCI, Dropbear, or OpenSSH auth events.
/// Parses Dropbear, LuCI, and standard OpenSSH `sshd` failed/accepted auth lines.
pub(crate) fn parse_logread_line(line: &str) -> Option<ParsedLogEvent> {
    if line.contains("auth succeeded for") {
        let ip = extract_ip_from_log(line)?;
        let user = pick_quoted_user(line).unwrap_or_default();
        let method = if line.contains("Pubkey auth") {
            "pubkey"
        } else {
            "password"
        };
        return Some(ParsedLogEvent {
            kind: "ssh",
            result: "success",
            ip,
            user,
            detail: format!("auth={method}"),
        });
    }
    if line.contains("Accepted password for ") || line.contains("Accepted publickey for ") {
        let ip = extract_ip_from_log(line)?;
        let user = pick_after_marker_before_from(line, " for ").unwrap_or_default();
        let method = if line.contains("Accepted publickey for ") {
            "pubkey"
        } else {
            "password"
        };
        return Some(ParsedLogEvent {
            kind: "ssh",
            result: "success",
            ip,
            user,
            detail: format!("auth={method}"),
        });
    }
    if line.contains("Exit (") {
        let ip = extract_ip_from_log(line)?;
        let user = pick_exit_user(line).unwrap_or_default();
        return Some(ParsedLogEvent {
            kind: "ssh",
            result: "disconnect",
            ip,
            user,
            detail: "session closed".to_string(),
        });
    }
    if line.contains("accepted login") {
        let ip = extract_ip_from_log(line)?;
        let user = pick_after_marker_before_from(line, " for ").unwrap_or_default();
        return Some(ParsedLogEvent {
            kind: "web",
            result: "success",
            ip,
            user,
            detail: "luci session".to_string(),
        });
    }

    let (kind, detail, user_opt) = if line.contains("Bad password attempt") {
        (
            "ssh_password",
            "wrong password",
            pick_quoted_user(line).or_else(|| pick_after_marker_before_from(line, " for ")),
        )
    } else if line.contains("Max auth tries reached") {
        (
            "ssh_password",
            "too many attempts",
            pick_quoted_user(line).or_else(|| pick_after_marker_before_from(line, " for ")),
        )
    } else if line.contains("Login attempt for nonexistent user") {
        (
            "ssh_user",
            "unknown user",
            pick_quoted_after(line, "nonexistent user"),
        )
    } else if line.contains("Failed password for invalid user ") {
        (
            "ssh_user",
            "unknown user",
            pick_after_marker_before_from(line, "invalid user "),
        )
    } else if line.contains("Failed password for ") {
        (
            "ssh_password",
            "wrong password",
            pick_after_marker_before_from(line, " for "),
        )
    } else if line.contains("Invalid user ") {
        (
            "ssh_user",
            "unknown user",
            pick_after_marker_before_from(line, "Invalid user "),
        )
    } else if line.contains("failed login") {
        (
            "web_auth",
            "bad credentials",
            pick_quoted_user(line).or_else(|| pick_after_marker_before_from(line, " for ")),
        )
    } else {
        return None;
    };

    let ip = extract_ip_from_log(line)?;
    let user = user_opt.unwrap_or_else(|| "(unknown)".to_string());
    Some(ParsedLogEvent {
        kind,
        result: "failure",
        ip,
        user,
        detail: detail.to_string(),
    })
}

/// Structured dnsmasq query line parsed from `logread -f`:
/// `... dnsmasq[PID]: query[TYPE] DOMAIN from CLIENT_IP`
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedDnsmasqQuery {
    pub qtype: String,
    pub domain: String,
    pub client_ip: String,
}

/// Parse a `dnsmasq` `query[TYPE] DOMAIN from CLIENT_IP` line from `logread -f`.
pub(crate) fn parse_dnsmasq_query_line(line: &str) -> Option<ParsedDnsmasqQuery> {
    if !line.contains("dnsmasq") {
        return None;
    }
    let q_pos = line.find("query[")?;
    let after_q = &line[q_pos + 6..];
    let close_br = after_q.find(']')?;
    let qtype_raw = after_q[..close_br].trim();
    if qtype_raw.is_empty() || qtype_raw.len() > 16 {
        return None;
    }
    let rest = after_q[close_br + 1..].trim_start();
    let mut parts = rest.split_whitespace();
    let dom_raw = parts.next()?;
    let from_kw = parts.next()?;
    if from_kw != "from" {
        return None;
    }
    let ip_raw = parts.next()?.trim_end_matches([',', ';', ')', '>']);
    let client_ip = parse_canonical_ip(ip_raw)?.to_string();
    let domain = dom_raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if domain.is_empty() || domain.len() > 255 {
        return None;
    }
    Some(ParsedDnsmasqQuery {
        qtype: qtype_raw.to_ascii_uppercase(),
        domain,
        client_ip,
    })
}

struct NormalizedDomainKeySeed<'a> {
    raw_data: &'a mut Vec<u8>,
    ranges: &'a mut Vec<(u32, u32)>,
    seen: &'a mut HashMap<u64, u32>,
    max_items: usize,
}

fn hash_normalized_domain(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= u64::from(b.to_ascii_lowercase());
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn stored_lc_eq_query(stored_lc: &[u8], query: &[u8]) -> bool {
    if stored_lc.len() != query.len() {
        return false;
    }
    stored_lc
        .iter()
        .zip(query.iter())
        .all(|(&a, &b)| a == b.to_ascii_lowercase())
}

impl<'de, 'a> DeserializeSeed<'de> for NormalizedDomainKeySeed<'a> {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_str(self)
    }
}

impl<'de, 'a> Visitor<'de> for NormalizedDomainKeySeed<'a> {
    type Value = ();

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domain key string")
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        let trimmed = v.trim().trim_end_matches('.');
        if trimmed.is_empty() {
            return Ok(());
        }
        let query = trimmed.as_bytes();
        let hash = hash_normalized_domain(query);
        if let Some(&idx) = self.seen.get(&hash) {
            if let Some(&(s, e)) = self.ranges.get(idx as usize) {
                if stored_lc_eq_query(&self.raw_data[s as usize..e as usize], query) {
                    return Ok(());
                }
            }
            // Hash collision: fall back to an exact scan so unique domains are never dropped.
            if self.ranges.iter().any(|&(s, e)| {
                stored_lc_eq_query(&self.raw_data[s as usize..e as usize], query)
            }) {
                return Ok(());
            }
        }
        // Cap applies to unique normalized domains; duplicates above never consume slots.
        if self.ranges.len() >= self.max_items {
            return Ok(());
        }
        let start = self.raw_data.len();
        if start.saturating_add(trimmed.len()) > u32::MAX as usize {
            return Ok(());
        }
        self.raw_data
            .extend(trimmed.bytes().map(|b| b.to_ascii_lowercase()));
        let idx = self.ranges.len() as u32;
        self.ranges.push((start as u32, self.raw_data.len() as u32));
        self.seen.entry(hash).or_insert(idx);
        Ok(())
    }
}

pub(super) struct DomainKeysSetSeed {
    pub(super) max_items: usize,
}

impl<'de> DeserializeSeed<'de> for DomainKeysSetSeed {
    type Value = CompactDomainSet;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for DomainKeysSetSeed {
    type Value = CompactDomainSet;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domains.json domain map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut raw_data = Vec::new();
        let mut ranges = Vec::new();
        let mut seen: HashMap<u64, u32> = HashMap::new();
        while map
            .next_key_seed(NormalizedDomainKeySeed {
                raw_data: &mut raw_data,
                ranges: &mut ranges,
                seen: &mut seen,
                max_items: self.max_items,
            })?
            .is_some()
        {
            let _ = map.next_value::<IgnoredAny>()?;
        }
        drop(seen);
        Ok(CompactDomainSet::from_raw_parts(&raw_data, ranges))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(CompactDomainSet::default())
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }

    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }

    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }

    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }

    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(CompactDomainSet::default())
    }
}

struct LenientBoolSeed;

impl<'de> DeserializeSeed<'de> for LenientBoolSeed {
    type Value = Option<bool>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for LenientBoolSeed {
    type Value = Option<bool>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a lenient optional bool")
    }

    fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
        Ok(Some(v))
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Some(v != 0))
    }

    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok(Some(v != 0))
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        match v.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => Ok(Some(true)),
            "0" | "false" | "no" | "off" => Ok(Some(false)),
            _ => Ok(None),
        }
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(None)
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(None)
    }
}

struct LenientU64Seed;

impl<'de> DeserializeSeed<'de> for LenientU64Seed {
    type Value = u64;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for LenientU64Seed {
    type Value = u64;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a lenient u64")
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(v)
    }

    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok(if v >= 0 { v as u64 } else { 0 })
    }

    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
        Ok(if v.is_finite() && v >= 0.0 {
            v as u64
        } else {
            0
        })
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok(v.trim().parse::<u64>().unwrap_or(0))
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(0)
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(0)
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(0)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(0)
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(0)
    }
}

struct BlockedDomainsRootSeed;

impl<'de> DeserializeSeed<'de> for BlockedDomainsRootSeed {
    type Value = BlockedDomainsSnapshot;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for BlockedDomainsRootSeed {
    type Value = BlockedDomainsSnapshot;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domains.json root object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut snap = BlockedDomainsSnapshot {
            enabled: true,
            paused_until: 0,
            blocked: CompactDomainSet::default(),
            allow: CompactDomainSet::default(),
        };
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "enabled" => {
                    if let Some(b) = map.next_value_seed(LenientBoolSeed)? {
                        snap.enabled = b;
                    }
                }
                "paused_until" => {
                    snap.paused_until = map.next_value_seed(LenientU64Seed)?;
                }
                "names" => {
                    snap.blocked = map.next_value_seed(DomainKeysSetSeed {
                        max_items: MAX_BLOCKED_DOMAINS_CACHE,
                    })?;
                }
                "allow" => {
                    snap.allow = map.next_value_seed(DomainKeysSetSeed {
                        max_items: MAX_ALLOW_DOMAINS_CACHE,
                    })?;
                }
                _ => {
                    let _ = map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(snap)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(BlockedDomainsSnapshot {
            enabled: true,
            ..Default::default()
        })
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(BlockedDomainsSnapshot {
            enabled: true,
            ..Default::default()
        })
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(BlockedDomainsSnapshot {
            enabled: true,
            ..Default::default()
        })
    }
}

pub(super) fn stream_blocked_domains(path: &Path) -> Option<BlockedDomainsSnapshot> {
    let file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_DOMAINS_JSON_STREAM_BYTES {
        return None;
    }
    let reader = BufReader::with_capacity(16 * 1024, file.take(MAX_DOMAINS_JSON_STREAM_BYTES));
    let mut de = serde_json::Deserializer::from_reader(reader);
    BlockedDomainsRootSeed.deserialize(&mut de).ok()
}

fn match_domain_suffix<'a>(set: &CompactDomainSet, domain_lc: &'a str) -> Option<&'a str> {
    set.match_suffix(domain_lc)
}

pub(super) fn match_blocked_domain<'a>(
    snap: &BlockedDomainsSnapshot,
    now: u64,
    domain_lc: &'a str,
) -> Option<&'a str> {
    if !snap.enabled || (snap.paused_until > 0 && now < snap.paused_until) || snap.blocked.is_empty()
    {
        return None;
    }
    let dom = domain_lc.trim().trim_end_matches('.');
    if dom.is_empty() {
        return None;
    }
    if !snap.allow.is_empty() && match_domain_suffix(&snap.allow, dom).is_some() {
        return None;
    }
    match_domain_suffix(&snap.blocked, dom)
}


fn trim_json_count_map(map: &mut Map<String, Value>, cap: usize) {
    if map.len() <= cap {
        return;
    }
    let mut pairs: Vec<(u64, String)> = map
        .iter()
        .map(|(k, v)| (val_u64(Some(v)), k.clone()))
        .collect();
    pairs.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let drop_keys: Vec<String> = pairs.into_iter().skip(cap).map(|(_, k)| k).collect();
    for k in drop_keys {
        map.remove(&k);
    }
}

impl ZoraDispatcher {
    // =========================================================================
    // 0. Lightweight client-name & blocked-domain helpers for DNS / Flow logs
    // =========================================================================
    pub(super) fn build_ip_name_map(&self) -> HashMap<String, String> {
        let names = self.load_normalized_names();
        let known = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let presence = self.load_presence_lite();
        let ip_to_mac = build_ip_to_mac(&known, presence.as_ref());

        let mut out: HashMap<String, String> = HashMap::with_capacity(ip_to_mac.len().max(16));

        for lease in read_dhcp_leases(&self.cfg.leases_path) {
            if !lease.ip.is_empty() {
                if let Some(custom) = names.get(&lease.mac).filter(|s| !s.is_empty()) {
                    out.insert(lease.ip, custom.clone());
                } else if !lease.host.is_empty() {
                    out.entry(lease.ip).or_insert(lease.host);
                }
            }
        }

        if let Some(kmap) = known.as_object() {
            for (mac, dev) in kmap {
                let Some(ip) = dev
                    .get("ip")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                if let Some(nm) = normalize_mac(mac) {
                    if let Some(custom) = names.get(&nm).filter(|s| !s.is_empty()) {
                        out.insert(ip.to_string(), custom.clone());
                        continue;
                    }
                }
                let host = dev
                    .get("name")
                    .or_else(|| dev.get("host"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !host.is_empty() {
                    out.entry(ip.to_string())
                        .or_insert_with(|| host.to_string());
                }
            }
        }

        for (ip, mac) in ip_to_mac {
            if let Some(custom) = names.get(&mac).filter(|s| !s.is_empty()) {
                out.insert(ip, custom.clone());
            }
        }

        out
    }

    pub(crate) fn load_blocked_domains_snapshot(&self) -> Arc<BlockedDomainsSnapshot> {
        let path = self.state_path("domains.json");
        let meta = match fs::metadata(&path) {
            Ok(m) if m.is_file() => m,
            _ => {
                let mut cache = self
                    .blocked_domains_cache
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                cache.stat_key = None;
                cache.snapshot = Arc::new(BlockedDomainsSnapshot::default());
                return Arc::clone(&cache.snapshot);
            }
        };
        let key = (meta.mtime(), meta.mtime_nsec(), meta.size(), meta.ino());
        {
            let cache = self
                .blocked_domains_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if cache.stat_key == Some(key) {
                return Arc::clone(&cache.snapshot);
            }
        }

        let parsed = Arc::new(stream_blocked_domains(&path).unwrap_or_default());
        let mut cache = self
            .blocked_domains_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        cache.stat_key = Some(key);
        cache.snapshot = Arc::clone(&parsed);
        parsed
    }

    #[allow(dead_code)]
    pub(super) fn load_blocked_domain_set(&self) -> HashSet<String> {
        let snap = self.load_blocked_domains_snapshot();
        let now = now_unix_secs();
        if !snap.enabled || (snap.paused_until > 0 && now < snap.paused_until) {
            return HashSet::new();
        }
        snap.blocked.to_hash_set()
    }

    fn record_dnshit_blocked(
        &self,
        now: u64,
        mono_now: u64,
        domain: &str,
        client_ip: &str,
        rule: &str,
    ) {
        if self.cfg.read_only {
            return;
        }
        {
            let mut mem = self.dnshits_mem.lock().unwrap_or_else(|e| e.into_inner());
            if mem.pending.len() < DNSHITS_PENDING_MAX {
                mem.pending.push(PendingDnsHit {
                    ts: now,
                    domain: domain.to_string(),
                    client_ip: client_ip.to_string(),
                    rule: rule.to_string(),
                });
            }
        }
        self.flush_dnshits_tmp_if_due_with_mono(now, mono_now, false);
    }

    pub(super) fn flush_dnshits_tmp_if_due_with_mono(&self, now: u64, mono_now: u64, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let drained: Vec<PendingDnsHit> = {
            let mut mem = self.dnshits_mem.lock().unwrap_or_else(|e| e.into_inner());
            if mem.pending.is_empty() {
                return;
            }
            let due = force
                || mem.pending.len() >= 64
                || mem.last_tmp_flush == 0
                || mono_now.saturating_sub(mem.last_tmp_flush) >= DNSHITS_TMP_FLUSH_SEC;
            if !due {
                return;
            }
            mem.last_tmp_flush = mono_now.max(1);
            std::mem::take(&mut mem.pending)
        };
        if drained.is_empty() {
            return;
        }

        let tmp_p = self.tmp_path("zora-dnshits.json");
        let mut doc = read_json_object_fresh(&tmp_p);
        if doc.is_empty() {
            doc = read_json_object_fresh(&self.state_path("dnshits.json"));
        }

        let mut hours = doc
            .remove("hours")
            .and_then(|v| match v {
                Value::Object(m) => Some(m),
                _ => None,
            })
            .unwrap_or_default();
        let recent = doc
            .remove("recent")
            .and_then(|v| match v {
                Value::Array(a) => Some(a),
                _ => None,
            })
            .unwrap_or_default();

        let mut new_recent: Vec<Value> = Vec::with_capacity(drained.len());
        for hit in drained {
            let hkey = (hit.ts / 3600).to_string();
            let hb = hours
                .entry(hkey)
                .or_insert_with(|| json!({ "total": 0, "d": {}, "c": {} }));
            if !hb.is_object() {
                *hb = json!({ "total": 0, "d": {}, "c": {} });
            }
            if let Some(hb_obj) = hb.as_object_mut() {
                let tot = val_u64(hb_obj.get("total")).saturating_add(1);
                hb_obj.insert("total".to_string(), json!(tot));

                let d_val = hb_obj
                    .entry("d".to_string())
                    .or_insert_with(|| Value::Object(Map::new()));
                if !d_val.is_object() {
                    *d_val = Value::Object(Map::new());
                }
                if let Some(d_map) = d_val.as_object_mut() {
                    let cnt = val_u64(d_map.get(&hit.domain)).saturating_add(1);
                    d_map.insert(hit.domain.clone(), json!(cnt));
                }

                let c_val = hb_obj
                    .entry("c".to_string())
                    .or_insert_with(|| Value::Object(Map::new()));
                if !c_val.is_object() {
                    *c_val = Value::Object(Map::new());
                }
                if let Some(c_map) = c_val.as_object_mut() {
                    let cnt = val_u64(c_map.get(&hit.client_ip)).saturating_add(1);
                    c_map.insert(hit.client_ip.clone(), json!(cnt));
                }
            }
            new_recent.push(json!({
                "ts": hit.ts,
                "domain": hit.domain,
                "ip": hit.client_ip,
                "rule": hit.rule,
                "source": "",
                "feed": "",
                "feed_name": "",
                "blocked_by": "",
                "mode": "suffix",
            }));
        }

        let pol = read_storage_policy(&self.cfg.state_dir);
        let cur_hr = now / 3600;
        let min_hr = cur_hr.saturating_sub(pol.dnshits_days.saturating_mul(24));
        hours.retain(|hk, _| hk.parse::<u64>().map(|h| h >= min_hr).unwrap_or(false));
        for hb in hours.values_mut() {
            if let Some(hb_obj) = hb.as_object_mut() {
                if let Some(d_map) = hb_obj.get_mut("d").and_then(|v| v.as_object_mut()) {
                    trim_json_count_map(d_map, DNSHITS_MAX_HOUR_DOMAINS);
                }
                if let Some(c_map) = hb_obj.get_mut("c").and_then(|v| v.as_object_mut()) {
                    trim_json_count_map(c_map, DNSHITS_MAX_HOUR_CLIENTS);
                }
            }
        }

        new_recent.reverse();
        let mut merged: Vec<Value> = Vec::with_capacity(DNSHITS_MAX_RECENT);
        for item in new_recent.into_iter().chain(recent) {
            if merged.len() >= DNSHITS_MAX_RECENT {
                break;
            }
            merged.push(item);
        }

        doc.insert("hours".to_string(), Value::Object(hours));
        doc.insert("recent".to_string(), Value::Array(merged));
        doc.insert("updated_at".to_string(), json!(now));
        doc.insert("updated".to_string(), json!(now));
        doc.insert("dirty".to_string(), json!(true));
        doc.entry("last_flush".to_string()).or_insert(json!(0));

        let _ = write_json_atomic(&tmp_p, &Value::Object(doc), 0o644);
        self.cache.invalidate(&tmp_p);
    }

    pub(crate) fn handle_dnsmasq_query(&self, dq: &ParsedDnsmasqQuery) {
        self.handle_dnsmasq_query_with_mono(now_unix_secs(), self.mono_secs(), dq);
    }

    pub(crate) fn handle_dnsmasq_reply_line(&self, line: &str) {
        if self.ebpf.is_active() {
            return;
        }
        let Some(parsed) = crate::dns_fallback::parse_dnsmasq_reply_line(line) else {
            return;
        };
        let feat = self.load_features();
        if self.feature_enabled(&feat, "dns_learn") {
            self.ebpf.record_dns_sample(0, &parsed);
        }
    }

    #[cfg(test)]
    pub(super) fn handle_dnsmasq_query_at(&self, now: u64, dq: &ParsedDnsmasqQuery) {
        self.handle_dnsmasq_query_with_mono(now, now, dq);
    }

    pub(super) fn handle_dnsmasq_query_with_mono(
        &self,
        now: u64,
        mono_now: u64,
        dq: &ParsedDnsmasqQuery,
    ) {
        let snap = self.load_blocked_domains_snapshot();
        let Some(matched_rule) = match_blocked_domain(&snap, now, &dq.domain) else {
            return;
        };
        let rule = matched_rule.to_string();
        let ip_names = self.build_ip_name_map();
        let client_name = ip_names.get(&dq.client_ip).cloned().unwrap_or_default();

        {
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            let dup = log.iter_newest_first().take(8).any(|e| {
                e.status == "blocked"
                    && e.client_ip == dq.client_ip
                    && e.domain.eq_ignore_ascii_case(&dq.domain)
                    && now.abs_diff(e.ts) <= 2
            });
            if !dup {
                let entry = DnsLogEntry {
                    ts: now,
                    client_ip: dq.client_ip.clone(),
                    client_name,
                    domain: dq.domain.clone(),
                    qtype: dq.qtype.clone(),
                    status: "blocked".to_string(),
                    rcode: 0,
                    answers: Vec::new(),
                    source: "dnsmasq".to_string(),
                };
                self.logs_bridge.enqueue_dns(&entry);
                log.push(entry);
            }
            log.flush_tmp_if_due(mono_now, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        }

        self.record_dnshit_blocked(now, mono_now, &dq.domain, &dq.client_ip, &rule);
    }

}
