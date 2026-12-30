//! Internal-only M3 RPC handlers (10 methods, NEVER exposed on `:9530`) and the
//! in-process Tokio background scheduler replacing legacy `zora-watch` timers.
//!
//! NON-NEGOTIABLE INVARIANTS:
//! - NEVER run `fw4 reload` or `dnsmasq restart` on any scheduled path.
//! - NEVER block a trusted proxy (`trusted_proxies.json`) in `rpc_logevent` auto-ban.
//! - Stay 100% passive when `dispatcher.cfg.read_only` (`--read-only` shadow mode).
//! - Keep every tmpfs/flash file and in-memory buffer strictly bounded.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use serde::de::{self, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufReadExt, BufReader as TokioBufReader};
use tokio::net::{TcpStream, UdpSocket};
use tokio::process::Command as TokioCommand;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::{interval_at, timeout, Duration, Instant as TokioInstant, MissedTickBehavior};
use tracing::{debug, info, warn};

use crate::app_ledger::{AppLedgerDoc, LedgerEvent};
use crate::honk::HonkConnection;
use crate::params::{param_i64, param_str};
use crate::ringlog::{DnsLogEntry, FlowLogEntry};
use crate::rpc::{
    build_ip_to_mac, flow_4tuple_key, is_non_proxy_ob, resolve_alias_mac, val_u64, ActiveFlowMeta,
    BlockedDomainsSnapshot, CompactDomainSet, FlowRate2s, HonkPendingFlow, PendingDnsHit,
    TrafficHistHoursSlim, ZoraDispatcher,
};
use crate::timeslice::{SliceApp, SliceClient, SliceClientApp, SliceFlow, TickSnapshot, TOP_CLIENT_APPS};
use crate::state::{
    adaptive_memory_limits_for_mem_mb, clean_geo_ip, detect_wan_dev, format_local_day,
    format_local_hour, is_private_or_special_ip, local_tm, memory_pressure_label_for_limits,
    normalize_mac, now_unix_secs, proc_find_pid_by_name, read_arp_entries, read_conntrack_entries,
    read_dhcp_leases, read_global_ipv6, read_json_typed, read_meminfo, read_proc_self_memory_kb,
    read_storage_policy, read_storage_policy_for_mem, read_string_bounded, read_temp_c,
    read_u64_file, scan_procs, LenientU64, MemoryCredibility, SeenFlowBytes, TelemetryTruncation,
    TrafficBaseline, TrafficBpsSlim, TrafficLiveSlim, TrafficRingSampleSlim,
};
use crate::write_util::{
    append_evlog, is_trusted_proxy_target, load_trusted_proxy_cidrs, read_json_object_fresh,
    run_cmd_bounded, validate_external_url, write_json_atomic, write_text_atomic,
};

const TRAFFIC_RING_MAX: usize = 180;
const HONK_SEEN_MAX: usize = 2048;
const HONK_RETAIN_SEC: u64 = 180;
const HONK_PENDING_MAX: usize = 2048;
const HONK_PENDING_TTL_SEC: u64 = 120;
const CT_SEEN_MAX: usize = 8192;
const CT_RETAIN_SEC: u64 = 180;
const MAX_FIRST_SIGHT_FLOW_BYTES: u64 = 50 * 1024 * 1024;
const FLOW_RATES_2S_TTL_SEC: u64 = 10;
const FLOW_RATES_2S_MAX: usize = 2048;
const WAN_PULSE_MAX_SAMPLES: usize = 240;
const WAN_PULSE_MAX_IP_CHANGES: usize = 50;
const FLASH_CHECKPOINT_SEC: u64 = 900;
const RINGLOG_FLASH_CHECKPOINT_SEC: u64 = 3600;
const ADAPTIVE_SOFT_WATERMARK_COOLDOWN_SEC: u64 = 120;
const ADAPTIVE_HARD_WATERMARK_COOLDOWN_SEC: u64 = 60;
const TIMESLICE_ARCHIVE_FLUSH_SEC: u64 = 3600;
const FEED_ERR_BACKOFF_SEC: u64 = 3600;
const PRESENCE_SLOT_SEC: u64 = 900;
const PRESENCE_PRUNE_SLOT_AGE: u64 = 900 * 100;
const PRESENCE_OFFLINE_GRACE_SEC: u64 = 90;
const PRESENCE_OFFLINE_MISS_LIMIT: u64 = 2;
const PRESENCE_MAX_EVENTS: usize = 300;
const PRESENCE_MAX_L2_PROBES: usize = 12;
const FINAL_WATCH_PENDING_MAX: usize = 500;
const FINAL_WATCH_SEEN_MAX: usize = 3000;
const FINAL_WATCH_SEEN_KEEP: usize = 1500;
const FINAL_WATCH_FLUSH_SEC: u64 = 30;
const LOGIN_LOG_MAX_LINES: usize = 5000;
const HIT_BUF_MAX_LINES: usize = 2048;
const PROBE_SYNTHETIC_IP: &str = "192.0.2.254";
const DEFAULT_WAN_PROBE_IP: &str = "223.5.5.5";
const FALLBACK_WAN_PROBE_IP: &str = "119.29.29.29";
const AUTODIRECT_BIN_PATH: &str = "/usr/sbin/zora-autodirect";
const APPSTATS_TMP_FLUSH_SEC: u64 = 15;
const APPSTATS_PH_CAP: usize = 2000;
const APPSTATS_PH_KEEP: usize = 1500;
const APPSTATS_PDAY_H_CAP: usize = 400;
const APPSTATS_PDAY_H_KEEP: usize = 300;
const DEVAPPS_MIN_ACTIVE_BYTES: u64 = 6144;
const DESTS_MAX_PER_APP: usize = 24;
const DESTS_KEEP_TOP: usize = 20;
const DESTS_RECENT_SEC: u64 = 300;
const DESTS_MAX_IPS: usize = 6;
const DESTS_MAX_DEVS: usize = 60;
const UNKNOWN_APP_NAME: &str = "未识别";
const WALLPAPER_REFRESH_SECS: u64 = 21_600;
const LOGREAD_RESPAWN_BACKOFF_SECS: u64 = 3;
const ACTIVE_FLOWS_META_MAX: usize = 4096;
const FLOW_REAP_IDLE_SEC: u64 = 4;
const RINGLOG_TMP_FLUSH_SEC: u64 = 10;
const MAX_BLOCKED_DOMAINS_CACHE: usize = 300_000;
const MAX_ALLOW_DOMAINS_CACHE: usize = 16_384;
const MAX_DOMAINS_JSON_STREAM_BYTES: u64 = 32 * 1024 * 1024;
const DNSHITS_PENDING_MAX: usize = 1024;
const DNSHITS_TMP_FLUSH_SEC: u64 = 5;
const DNSHITS_MAX_RECENT: usize = 300;
const DNSHITS_MAX_HOUR_DOMAINS: usize = 200;
const DNSHITS_MAX_HOUR_CLIENTS: usize = 100;

/// RAII drop guard that unconditionally clears an `AtomicBool` flag on exit, panic, or task abort.
struct AtomicFlagReset(Arc<AtomicBool>);

impl Drop for AtomicFlagReset {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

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
/// Matches `root/usr/sbin/zora-watch` patterns plus standard OpenSSH `sshd` failed/accepted lines.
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

struct DomainKeysSetSeed {
    max_items: usize,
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

fn stream_blocked_domains(path: &Path) -> Option<BlockedDomainsSnapshot> {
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

fn match_blocked_domain<'a>(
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

/// Update the bounded, TTL-expiring in-memory Honk pending flow table.
///
/// Evicts entries older than `ttl_sec`, accumulates deltas for active flow IDs, and when full
/// evicts the oldest entry (lowest `last_seen`, tie-broken by flow ID) so fresh flows are never
/// silently dropped.
fn update_honk_pending_mem(
    map: &mut HashMap<String, HonkPendingFlow>,
    updates: &[(String, u64, u64)],
    now: u64,
    ttl_sec: u64,
    max_entries: usize,
) -> usize {
    map.retain(|_, v| now.saturating_sub(v.last_seen) <= ttl_sec);
    if max_entries == 0 {
        map.clear();
        return 0;
    }
    for (id, du, dd) in updates {
        if id.is_empty() || (*du == 0 && *dd == 0) {
            continue;
        }
        if let Some(entry) = map.get_mut(id) {
            entry.up = entry.up.saturating_add(*du);
            entry.dn = entry.dn.saturating_add(*dd);
            entry.last_seen = now;
            continue;
        }
        if map.len() >= max_entries {
            if let Some(oldest_key) = map
                .iter()
                .min_by(|(ka, va), (kb, vb)| {
                    va.last_seen.cmp(&vb.last_seen).then_with(|| ka.cmp(kb))
                })
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(
            id.clone(),
            HonkPendingFlow {
                up: *du,
                dn: *dd,
                last_seen: now,
            },
        );
    }
    map.len()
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

#[derive(Debug, Default, Deserialize)]
struct AutoBanCfg {
    enabled: Option<bool>,
    threshold: Option<u64>,
    window: Option<u64>,
    ttl: Option<u64>,
    ssh_password: Option<bool>,
    ssh_user: Option<bool>,
    web_auth: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
struct AlertCfg {
    enabled: Option<bool>,
    mem_pct: Option<f64>,
    ct_pct: Option<f64>,
    temp_c: Option<f64>,
    cooldown_sec: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct TrafficMinCur {
    t: u64,
    dd: u64,
    du: u64,
    pd: u64,
    pu: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct WpMinCur {
    t: u64,
    n: u64,
    cn_sum: f64,
    cn_n: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    cn_max: Option<f64>,
    dns_sum: f64,
    dns_n: u64,
    proxy_sum: f64,
    proxy_n: u64,
    loss: u64,
    drops: u64,
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn sanitize_pipe_field(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '\r' | '\n' | '\t' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect()
}

fn is_locally_administered_mac(mac: &str) -> bool {
    let Some(first_byte) = mac.split(':').next() else {
        return true;
    };
    u8::from_str_radix(first_byte, 16)
        .map(|b| (b & 0x02) != 0)
        .unwrap_or(true)
}

fn same_ip(a: &str, b: &str) -> bool {
    let ca = clean_geo_ip(a);
    let cb = clean_geo_ip(b);
    if ca.is_empty() || cb.is_empty() {
        return false;
    }
    if ca.eq_ignore_ascii_case(&cb) {
        return true;
    }
    match (ca.parse::<IpAddr>(), cb.parse::<IpAddr>()) {
        (Ok(ia), Ok(ib)) => match (ia, ib) {
            (IpAddr::V4(v4a), IpAddr::V4(v4b)) => v4a == v4b,
            (IpAddr::V6(v6a), IpAddr::V6(v6b)) => v6a == v6b,
            (IpAddr::V4(v4), IpAddr::V6(v6)) | (IpAddr::V6(v6), IpAddr::V4(v4)) => {
                v6.to_ipv4_mapped() == Some(v4)
            }
        },
        _ => false,
    }
}

fn parse_canonical_ip(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let addr = IpAddr::from_str(trimmed).ok()?;
    match addr {
        IpAddr::V6(v6) => Some(v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(IpAddr::V6(v6))),
        IpAddr::V4(v4) => Some(IpAddr::V4(v4)),
    }
}

fn is_loopback_ip(ip: &str) -> bool {
    let cleaned = clean_geo_ip(ip);
    cleaned
        .parse::<IpAddr>()
        .map(|a| a.is_loopback() || a.is_unspecified())
        .unwrap_or(false)
}

fn discover_resolv_upstream_dns() -> String {
    for path in ["/tmp/resolv.conf.d/resolv.conf.auto", "/tmp/resolv.conf.auto"] {
        if let Some(raw) = read_string_bounded(Path::new(path), 8192) {
            for line in raw.lines() {
                if let Some(rest) = line.trim().strip_prefix("nameserver") {
                    if let Some(ip) = rest.split_whitespace().next() {
                        if let Ok(v4) = ip.parse::<Ipv4Addr>() {
                            if !v4.is_loopback() && !v4.is_unspecified() {
                                return v4.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    DEFAULT_WAN_PROBE_IP.to_string()
}

/// Lightweight zero-fork TCP connect RTT probe (milliseconds, 1 decimal).
async fn probe_tcp_rtt_ms(ip: &str, port: u16, timeout_ms: u64) -> Option<f64> {
    let addr: IpAddr = ip.parse().ok()?;
    let sock_addr = SocketAddr::new(addr, port);
    let start = Instant::now();
    match timeout(
        Duration::from_millis(timeout_ms),
        TcpStream::connect(sock_addr),
    )
    .await
    {
        Ok(Ok(_stream)) => Some(round1(start.elapsed().as_secs_f64() * 1000.0)),
        _ => None,
    }
}

/// Lightweight zero-fork UDP DNS RTT probe using a minimal A query for `www.baidu.com`.
async fn probe_udp_dns_rtt_ms(target_ip: &str, timeout_ms: u64) -> Option<f64> {
    let addr: IpAddr = target_ip.parse().ok()?;
    let bind_addr = match addr {
        IpAddr::V4(_) => "0.0.0.0:0",
        IpAddr::V6(_) => "[::]:0",
    };
    let sock = UdpSocket::bind(bind_addr).await.ok()?;
    let dst = SocketAddr::new(addr, 53);
    // Standard 31-byte DNS query: ID=0x5a52, RD=1, QDCOUNT=1, QNAME=www.baidu.com, QTYPE=A, QCLASS=IN
    let query: [u8; 31] = [
        0x5a, 0x52, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, b'w', b'w',
        b'w', 0x05, b'b', b'a', b'i', b'd', b'u', 0x03, b'c', b'o', b'm', 0x00, 0x00, 0x01, 0x00,
        0x01,
    ];
    let start = Instant::now();
    sock.send_to(&query, dst).await.ok()?;
    let mut buf = [0u8; 256];
    match timeout(Duration::from_millis(timeout_ms), sock.recv_from(&mut buf)).await {
        Ok(Ok((n, _))) if n >= 12 && buf[0] == 0x5a && buf[1] == 0x52 => {
            Some(round1(start.elapsed().as_secs_f64() * 1000.0))
        }
        _ => None,
    }
}

fn compute_pulse_stats(samples: &[Value]) -> (Option<f64>, f64) {
    let mut rtts = Vec::with_capacity(samples.len().min(60));
    let mut total = 0u64;
    let mut lost = 0u64;
    let start_idx = samples.len().saturating_sub(60);
    for s in &samples[start_idx..] {
        total += 1;
        if let Some(ms) = s.get("cn_ms").and_then(|v| v.as_f64()) {
            if ms.is_finite() && ms >= 0.0 {
                rtts.push(ms);
            }
        }
        if s.get("cn_loss").and_then(|v| v.as_u64()).unwrap_or(0) > 0 {
            lost += 1;
        }
    }
    let loss_pct = if total > 0 {
        round1((lost as f64) * 100.0 / (total as f64))
    } else {
        0.0
    };
    let jitter_ms = if rtts.len() >= 2 {
        let mut diff_sum = 0.0f64;
        for pair in rtts.windows(2) {
            diff_sum += (pair[1] - pair[0]).abs();
        }
        Some(round1(diff_sum / ((rtts.len() - 1) as f64)))
    } else {
        None
    };
    (jitter_ms, loss_pct)
}

/// Compute a safe incremental flow byte delta.
/// - Normal monotonic growth (`cur >= prev`): returns `cur - prev`.
/// - First sight (`None`) or counter reset / port reuse (`cur < prev`):
///   returns `cur` when `cur <= MAX_FIRST_SIGHT_FLOW_BYTES` (preserves short-lived
///   burst flows), or `0` when `cur > MAX_FIRST_SIGHT_FLOW_BYTES` (baseline-only so
///   a pre-existing multi-GB flow can never inject a fake lifetime spike).
fn safe_flow_delta(cur: u64, prev: Option<u64>) -> u64 {
    match prev {
        Some(p) if cur >= p => cur - p,
        _ if cur <= MAX_FIRST_SIGHT_FLOW_BYTES => cur,
        _ => 0,
    }
}

/// Carry forward recently-seen flow baselines absent from the current poll (e.g.
/// Linux `/proc/net/nf_conntrack` seq_file bucket-mutation skips) so reappearance
/// computes an incremental delta instead of dumping lifetime bytes. Prefers newest `t`.
fn retain_recent_seen_flows(
    cur: &mut HashMap<String, SeenFlowBytes>,
    prev: HashMap<String, SeenFlowBytes>,
    now: u64,
    retain_sec: u64,
    max_entries: usize,
) {
    if cur.len() >= max_entries {
        return;
    }
    let remaining = max_entries - cur.len();
    let mut carry: Vec<(String, SeenFlowBytes)> = prev
        .into_iter()
        .filter(|(k, v)| !cur.contains_key(k) && now.saturating_sub(v.t) <= retain_sec)
        .collect();
    if carry.len() > remaining {
        carry.sort_unstable_by(|a, b| b.1.t.cmp(&a.1.t).then_with(|| a.0.cmp(&b.0)));
        carry.truncate(remaining);
    }
    for (k, v) in carry {
        cur.insert(k, v);
    }
}

fn prune_sorted_keys(map: &mut Map<String, Value>, keep: usize) {
    if map.len() <= keep {
        return;
    }
    let mut keys: Vec<String> = map.keys().cloned().collect();
    keys.sort();
    let drop_n = keys.len().saturating_sub(keep);
    for k in keys.into_iter().take(drop_n) {
        map.remove(&k);
    }
}

fn add_4way_bucket(
    bucket: &mut Map<String, Value>,
    ip: &str,
    du: u64,
    dd: u64,
    pu: u64,
    pd: u64,
) {
    let cur_du = val_u64(bucket.get("du")).saturating_add(du);
    let cur_dd = val_u64(bucket.get("dd")).saturating_add(dd);
    let cur_pu = val_u64(bucket.get("pu")).saturating_add(pu);
    let cur_pd = val_u64(bucket.get("pd")).saturating_add(pd);
    bucket.insert("du".to_string(), json!(cur_du));
    bucket.insert("dd".to_string(), json!(cur_dd));
    bucket.insert("pu".to_string(), json!(cur_pu));
    bucket.insert("pd".to_string(), json!(cur_pd));
    let dev_entry = bucket
        .entry("dev".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !dev_entry.is_object() {
        *dev_entry = Value::Object(Map::new());
    }
    if let Some(dev_map) = dev_entry.as_object_mut() {
        let arr = dev_map
            .get(ip)
            .and_then(|v| v.as_array())
            .map(|a| {
                [
                    val_u64(a.first()).saturating_add(du),
                    val_u64(a.get(1)).saturating_add(dd),
                    val_u64(a.get(2)).saturating_add(pu),
                    val_u64(a.get(3)).saturating_add(pd),
                ]
            })
            .unwrap_or([du, dd, pu, pd]);
        dev_map.insert(ip.to_string(), json!(arr));
    }
}

fn trim_lines_to_limits(lines: Vec<String>, max_lines: usize, max_bytes: usize) -> Vec<String> {
    let start = lines.len().saturating_sub(max_lines);
    let mut kept = Vec::new();
    let mut bytes = 0usize;
    for line in lines[start..].iter().rev() {
        let need = line.len() + 1;
        if !kept.is_empty() && bytes + need > max_bytes {
            break;
        }
        bytes += need;
        kept.push(line.clone());
    }
    kept.reverse();
    kept
}

fn inspect_uci_dhcp_dnsmasq(dhcp_path: &Path, servers_path: &str) -> (bool, String) {
    let Some(raw) = read_string_bounded(dhcp_path, 128 * 1024) else {
        return (false, String::new());
    };
    let mut in_dnsmasq = false;
    let mut dnsmasq_idx = 0usize;
    let mut serversfile_val = String::new();

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("config ") {
            let stype = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches(['\'', '"']);
            if stype == "dnsmasq" {
                in_dnsmasq = dnsmasq_idx == 0;
                dnsmasq_idx += 1;
            } else {
                in_dnsmasq = false;
            }
        } else if in_dnsmasq {
            let (kw, rest) = match line.split_once(char::is_whitespace) {
                Some(pair) => (pair.0, pair.1.trim()),
                None => continue,
            };
            if kw != "option" && kw != "list" {
                continue;
            }
            let (k_raw, v_raw) = match rest.split_once(char::is_whitespace) {
                Some(pair) => (pair.0, pair.1.trim()),
                None => continue,
            };
            let key = k_raw.trim_matches(['\'', '"']);
            let val = v_raw.trim_matches(['\'', '"']);
            if key == "serversfile" {
                serversfile_val = val.to_string();
            }
        }
    }

    let serversfile_ok = serversfile_val == servers_path;
    let conflict = if !serversfile_val.is_empty() && !serversfile_ok {
        serversfile_val
    } else {
        String::new()
    };
    (serversfile_ok, conflict)
}

fn sighup_dnsmasq() -> bool {
    let procs = scan_procs();
    let Some(pid) = proc_find_pid_by_name(&procs, "dnsmasq") else {
        return false;
    };
    // SIGHUP reloads --servers-file in dnsmasq 2.93 without restarting DNS.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGHUP) == 0 }
}

fn is_valid_ipv4_str(s: &str) -> bool {
    Ipv4Addr::from_str(s).is_ok()
}

fn merge_presence_dev_entry(dst: &mut Map<String, Value>, src: &Map<String, Value>) {
    let dst_fs = val_u64(dst.get("first_seen"));
    let src_fs = val_u64(src.get("first_seen"));
    let merged_fs = match (dst_fs, src_fs) {
        (0, s) => s,
        (d, 0) => d,
        (d, s) => d.min(s),
    };
    dst.insert("first_seen".to_string(), json!(merged_fs));

    let merged_ls = val_u64(dst.get("last_seen")).max(val_u64(src.get("last_seen")));
    dst.insert("last_seen".to_string(), json!(merged_ls));

    let dst_on = dst.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
    let src_on = src.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
    let merged_on = dst_on || src_on;
    dst.insert("online".to_string(), json!(merged_on));

    let dst_os = val_u64(dst.get("online_since"));
    let src_os = val_u64(src.get("online_since"));
    let merged_os = if merged_on {
        match (dst_os, src_os) {
            (0, s) => s,
            (d, 0) => d,
            (d, s) => d.min(s),
        }
    } else {
        0
    };
    dst.insert("online_since".to_string(), json!(merged_os));

    let merged_off = if merged_on {
        0
    } else {
        val_u64(dst.get("offline_since")).max(val_u64(src.get("offline_since")))
    };
    dst.insert("offline_since".to_string(), json!(merged_off));

    let merged_miss = if merged_on {
        match (dst_on, src_on) {
            (true, true) => val_u64(dst.get("miss_count")).min(val_u64(src.get("miss_count"))),
            (true, false) => val_u64(dst.get("miss_count")),
            (false, true) => val_u64(src.get("miss_count")),
            (false, false) => 0,
        }
    } else {
        0
    };
    dst.insert("miss_count".to_string(), json!(merged_miss));

    for key in ["ip", "name", "vendor"] {
        let cur = dst.get(key).and_then(|v| v.as_str()).unwrap_or("");
        if cur.is_empty() {
            if let Some(sv) = src
                .get(key)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                dst.insert(key.to_string(), json!(sv));
            }
        }
    }

    let dst_hk = dst
        .get("last_hb_key")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let src_hk = src
        .get("last_hb_key")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !src_hk.is_empty() {
        if dst_hk.is_empty() || src_hk > dst_hk.as_str() {
            dst.insert("last_hb_key".to_string(), json!(src_hk));
            dst.insert(
                "last_hb_bytes".to_string(),
                json!(val_u64(src.get("last_hb_bytes"))),
            );
        } else if src_hk == dst_hk.as_str() {
            let max_b =
                val_u64(dst.get("last_hb_bytes")).max(val_u64(src.get("last_hb_bytes")));
            dst.insert("last_hb_bytes".to_string(), json!(max_b));
        }
    }

    if let Some(src_slots) = src.get("slots").and_then(|v| v.as_object()) {
        let dst_slots_val = dst
            .entry("slots".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if !dst_slots_val.is_object() {
            *dst_slots_val = Value::Object(Map::new());
        }
        if let Some(dst_slots) = dst_slots_val.as_object_mut() {
            for (sk, sv) in src_slots {
                let s_val = val_u64(Some(sv));
                let d_val = val_u64(dst_slots.get(sk));
                if s_val > d_val {
                    dst_slots.insert(sk.clone(), json!(s_val));
                }
            }
        }
    }
}

fn apply_final_watch_deltas(
    pending: &mut Map<String, Value>,
    seen: &Map<String, Value>,
    deltas: HashMap<String, (u64, u64)>,
) -> bool {
    let mut dirty = false;
    let mut items: Vec<(String, (u64, u64))> = deltas.into_iter().collect();
    items.sort_by(|a, b| a.0.cmp(&b.0));
    for (target, (add_n, add_b)) in items {
        if add_n == 0 || add_b == 0 || seen.contains_key(&target) {
            continue;
        }
        if !pending.contains_key(&target) && pending.len() >= FINAL_WATCH_PENDING_MAX {
            continue;
        }
        let mut entry = pending
            .get(&target)
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let n = val_u64(entry.get("n")).saturating_add(add_n);
        let b = val_u64(entry.get("b")).saturating_add(add_b);
        entry.insert("n".to_string(), json!(n));
        entry.insert("b".to_string(), json!(b));
        pending.insert(target, Value::Object(entry));
        dirty = true;
    }
    dirty
}

struct PresenceEval {
    mac: String,
    ip: String,
    name: String,
    vendor: String,
    has_dv: bool,
    owns_ip: bool,
    seen_now: bool,
    active_traffic: bool,
    was_online: bool,
    entry: Map<String, Value>,
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn file_stat_key(path: &Path) -> Option<(u64, u64, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.mtime().max(0) as u64, meta.len(), meta.ino()))
}

#[allow(deprecated)]
fn format_local_hh_and_min(ts: i64) -> (String, String) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return ("00".to_string(), "1970-01-01 00:00".to_string());
    }
    let y = out.tm_year + 1900;
    let m = (out.tm_mon + 1) as u32;
    let d = out.tm_mday as u32;
    let h = out.tm_hour as u32;
    let mm = out.tm_min as u32;
    (format!("{h:02}"), format!("{y:04}-{m:02}-{d:02} {h:02}:{mm:02}"))
}

#[derive(Clone, Debug)]
pub(crate) struct FlowDeltaEvent {
    pub(crate) dev_ip: String,
    pub(crate) dst_ip: String,
    pub(crate) domain: String,
    pub(crate) app: String,
    pub(crate) up: u64,
    pub(crate) dn: u64,
    pub(crate) is_proxy: bool,
    pub(crate) outbound: String,
    pub(crate) node: String,
}

fn norm_dest_entry(raw_host: &str, raw_ip: &str) -> Option<(String, String, String)> {
    let mut h = raw_host.trim().to_ascii_lowercase();
    while h.ends_with('.') {
        h.pop();
    }
    let mut ip = raw_ip.trim().to_string();
    if !h.is_empty() && h.parse::<Ipv4Addr>().is_ok() {
        if ip.is_empty() {
            ip = h.clone();
        }
        h.clear();
    }
    if !h.is_empty() && h == ip {
        h.clear();
    }
    let key = if !h.is_empty() {
        h.clone()
    } else {
        ip.clone()
    };
    if key.is_empty() {
        return None;
    }
    Some((key, h, ip))
}

fn push_mru_ip(ips: &mut Vec<String>, ip: &str, limit: usize) {
    if ip.is_empty() {
        return;
    }
    ips.retain(|x| x != ip);
    ips.insert(0, ip.to_string());
    if ips.len() > limit {
        ips.truncate(limit);
    }
}

#[derive(Clone, Debug, Default, Serialize)]
struct DestRecMem {
    h: String,
    ips: Vec<String>,
    d: u64,
    p: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    u: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    dn: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    dd: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    du: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    pd: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    pu: u64,
    n: u64,
    t: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    g: String,
}

impl DestRecMem {
    fn from_value(v: &Value) -> Option<Self> {
        let o = v.as_object()?;
        let ips = o
            .get("ips")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .take(DESTS_MAX_IPS)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            h: o.get("h").and_then(Value::as_str).unwrap_or("").to_string(),
            ips,
            d: val_u64(o.get("d")),
            p: val_u64(o.get("p")),
            u: val_u64(o.get("u")),
            dn: val_u64(o.get("dn")),
            dd: val_u64(o.get("dd")),
            du: val_u64(o.get("du")),
            pd: val_u64(o.get("pd")),
            pu: val_u64(o.get("pu")),
            n: val_u64(o.get("n")),
            t: val_u64(o.get("t")),
            g: o.get("g").and_then(Value::as_str).unwrap_or("").to_string(),
        })
    }
}

fn prune_app_dests(epmap: &mut BTreeMap<String, DestRecMem>, now: u64) {
    if epmap.len() <= DESTS_MAX_PER_APP {
        return;
    }
    let mut items: Vec<(String, u64, u64)> = epmap
        .iter()
        .map(|(k, r)| (k.clone(), r.d.saturating_add(r.p), r.t))
        .collect();
    items.sort_unstable_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.0.cmp(&b.0))
    });
    let mut keep: HashSet<String> = HashSet::with_capacity(DESTS_MAX_PER_APP);
    for item in items.iter().take(DESTS_KEEP_TOP) {
        keep.insert(item.0.clone());
    }
    let mut recent: Vec<(String, u64, u64)> = items
        .into_iter()
        .skip(DESTS_KEEP_TOP)
        .filter(|it| now.saturating_sub(it.2) <= DESTS_RECENT_SEC)
        .collect();
    recent.sort_unstable_by(|a, b| {
        b.2.cmp(&a.2)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.0.cmp(&b.0))
    });
    for it in recent {
        if keep.len() >= DESTS_MAX_PER_APP {
            break;
        }
        keep.insert(it.0);
    }
    epmap.retain(|k, _| keep.contains(k));
}

type DestDevsMap = BTreeMap<String, BTreeMap<String, BTreeMap<String, DestRecMem>>>;

fn prune_dest_devs(devs: &mut DestDevsMap) {
    if devs.len() <= DESTS_MAX_DEVS {
        return;
    }
    let mut ranked: Vec<(u64, String)> = devs
        .iter()
        .map(|(ip, amap)| {
            let max_t = amap
                .values()
                .flat_map(|ep| ep.values())
                .map(|r| r.t)
                .max()
                .unwrap_or(0);
            (max_t, ip.clone())
        })
        .collect();
    ranked.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let drop_n = devs.len() - DESTS_MAX_DEVS;
    for (_, ip) in ranked.into_iter().take(drop_n) {
        devs.remove(&ip);
    }
}

#[derive(Clone, Debug, Default, Serialize)]
struct AppDestsDocMem {
    v: u32,
    day: String,
    updated: u64,
    devs: DestDevsMap,
}

impl AppDestsDocMem {
    fn from_map(obj: &Map<String, Value>) -> Self {
        let mut devs = BTreeMap::new();
        if let Some(dm) = obj.get("devs").and_then(Value::as_object) {
            for (ip, amv) in dm {
                if let Some(am) = amv.as_object() {
                    let mut app_map = BTreeMap::new();
                    for (app, epv) in am {
                        if let Some(epm) = epv.as_object() {
                            let mut dests = BTreeMap::new();
                            for (dk, drv) in epm {
                                if let Some(rec) = DestRecMem::from_value(drv) {
                                    dests.insert(dk.clone(), rec);
                                }
                            }
                            if !dests.is_empty() {
                                app_map.insert(app.clone(), dests);
                            }
                        }
                    }
                    if !app_map.is_empty() {
                        devs.insert(ip.clone(), app_map);
                    }
                }
            }
        }
        Self {
            v: 1,
            day: obj
                .get("day")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            updated: val_u64(obj.get("updated")),
            devs,
        }
    }

    fn record_batch(&mut self, now: u64, today: &str, events: &[FlowDeltaEvent]) -> (bool, bool) {
        if events.is_empty() {
            return (false, false);
        }
        let day_rolled = self.day != today;
        if day_rolled {
            self.v = 1;
            self.day = today.to_string();
            self.devs.clear();
        }
        let mut touched: HashSet<(String, String)> = HashSet::new();
        let mut recorded = false;
        for ev in events {
            let bytes = ev.up.saturating_add(ev.dn);
            if bytes == 0 || ev.dev_ip.is_empty() {
                continue;
            }
            let Some((key, h, dst_ip)) = norm_dest_entry(&ev.domain, &ev.dst_ip) else {
                continue;
            };
            let aname = if ev.app.is_empty() {
                UNKNOWN_APP_NAME
            } else {
                ev.app.as_str()
            };
            let rec = self
                .devs
                .entry(ev.dev_ip.clone())
                .or_default()
                .entry(aname.to_string())
                .or_default()
                .entry(key)
                .or_insert_with(|| DestRecMem {
                    h: h.clone(),
                    ..DestRecMem::default()
                });
            if !h.is_empty() && rec.h.is_empty() {
                rec.h = h;
            }
            push_mru_ip(&mut rec.ips, &dst_ip, DESTS_MAX_IPS);
            if ev.is_proxy {
                rec.p = rec.p.saturating_add(bytes);
                rec.pd = rec.pd.saturating_add(ev.dn);
                rec.pu = rec.pu.saturating_add(ev.up);
                let ob = ev.outbound.trim();
                if !ob.is_empty() && !is_non_proxy_ob(ob) {
                    rec.g = ob.to_string();
                }
            } else {
                rec.d = rec.d.saturating_add(bytes);
                rec.dd = rec.dd.saturating_add(ev.dn);
                rec.du = rec.du.saturating_add(ev.up);
            }
            rec.u = rec.u.saturating_add(ev.up);
            rec.dn = rec.dn.saturating_add(ev.dn);
            rec.n = rec.n.saturating_add(1);
            rec.t = rec.t.max(now);
            touched.insert((ev.dev_ip.clone(), aname.to_string()));
            recorded = true;
        }
        if recorded {
            for (ip, app) in touched {
                if let Some(epmap) = self.devs.get_mut(&ip).and_then(|m| m.get_mut(&app)) {
                    prune_app_dests(epmap, now);
                }
            }
            prune_dest_devs(&mut self.devs);
            self.v = 1;
            self.day = today.to_string();
            self.updated = now;
        }
        (recorded, day_rolled && recorded)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct LedgerDiskKey {
    app_tmp: Option<(u64, u64, u64)>,
    app_ckpt: Option<(u64, u64, u64)>,
    dev_tmp: Option<(u64, u64, u64)>,
    dev_ckpt: Option<(u64, u64, u64)>,
}

#[derive(Default)]
struct AppStatsPersistState {
    ledger: AppLedgerDoc,
    ledger_key: LedgerDiskKey,
    ledger_loaded: bool,
    ledger_dirty: bool,
    ledger_ckpt_dirty: bool,
    ledger_tmp_save_ts: u64,
    ledger_last_ckpt_ts: u64,

    dests: AppDestsDocMem,
    dests_key: Option<(u64, u64, u64)>,
    dests_loaded: bool,
    dests_dirty: bool,
    dests_tmp_save_ts: u64,
}

impl AppStatsPersistState {
    fn sync_ledger_from_disk(
        &mut self,
        app_tmp: &Path,
        app_ckpt: &Path,
        dev_tmp: &Path,
        dev_ckpt: &Path,
        today: &str,
    ) -> bool {
        let key = LedgerDiskKey {
            app_tmp: file_stat_key(app_tmp),
            app_ckpt: file_stat_key(app_ckpt),
            dev_tmp: file_stat_key(dev_tmp),
            dev_ckpt: file_stat_key(dev_ckpt),
        };
        if self.ledger_loaded && key == self.ledger_key {
            return false;
        }
        let (mut doc, migrated) = crate::app_ledger::load_ledger(
            app_tmp, app_ckpt, dev_tmp, dev_ckpt, today,
        );
        if doc.day.is_empty() {
            doc.day = today.to_string();
        }
        self.ledger = doc;
        self.ledger_key = key;
        self.ledger_loaded = true;
        self.ledger_dirty = migrated;
        self.ledger_ckpt_dirty = migrated;
        self.ledger_tmp_save_ts = 0;
        if self.ledger_last_ckpt_ts == 0 {
            self.ledger_last_ckpt_ts = key.app_ckpt.map(|k| k.0).unwrap_or(0);
        }
        migrated
    }

    fn sync_dests_from_disk(&mut self, tmp_path: &Path) {
        let cur = file_stat_key(tmp_path);
        if self.dests_loaded && cur == self.dests_key {
            return;
        }
        self.dests = if cur.is_some() {
            AppDestsDocMem::from_map(&read_json_object_fresh(tmp_path))
        } else {
            AppDestsDocMem::default()
        };
        self.dests_key = cur;
        self.dests_loaded = true;
        self.dests_dirty = false;
        self.dests_tmp_save_ts = 0;
    }
}

fn appstats_registry() -> &'static Mutex<HashMap<(PathBuf, PathBuf), AppStatsPersistState>> {
    static REG: OnceLock<Mutex<HashMap<(PathBuf, PathBuf), AppStatsPersistState>>> =
        OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Read-only snapshot of the in-RAM unflushed unified app/device ledger (if loaded).
pub(crate) fn appstats_memory_ledger(
    state_dir: &Path,
    tmp_dir: &Path,
) -> Option<crate::app_ledger::AppLedgerDoc> {
    let key = (state_dir.to_path_buf(), tmp_dir.to_path_buf());
    let reg = appstats_registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let st = reg.get(&key)?;
    if !st.ledger_loaded && st.ledger.days.is_empty() && st.ledger.day.is_empty() {
        return None;
    }
    Some(st.ledger.clone())
}

impl ZoraDispatcher {
    // =========================================================================
    // 0. Lightweight client-name & blocked-domain helpers for DNS / Flow logs
    // =========================================================================
    fn build_ip_name_map(&self) -> HashMap<String, String> {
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
    fn load_blocked_domain_set(&self) -> HashSet<String> {
        let snap = self.load_blocked_domains_snapshot();
        let now = now_unix_secs();
        if !snap.enabled || (snap.paused_until > 0 && now < snap.paused_until) {
            return HashSet::new();
        }
        snap.blocked.to_hash_set()
    }

    fn record_dnshit_blocked(&self, now: u64, domain: &str, client_ip: &str, rule: &str) {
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
        self.flush_dnshits_tmp_if_due(now, false);
    }

    fn flush_dnshits_tmp_if_due(&self, now: u64, force: bool) {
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
                || now.saturating_sub(mem.last_tmp_flush) >= DNSHITS_TMP_FLUSH_SEC;
            if !due {
                return;
            }
            mem.last_tmp_flush = now;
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
        self.handle_dnsmasq_query_at(now_unix_secs(), dq);
    }

    fn handle_dnsmasq_query_at(&self, now: u64, dq: &ParsedDnsmasqQuery) {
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
                log.push(DnsLogEntry {
                    ts: now,
                    client_ip: dq.client_ip.clone(),
                    client_name,
                    domain: dq.domain.clone(),
                    qtype: dq.qtype.clone(),
                    status: "blocked".to_string(),
                    rcode: 0,
                    answers: Vec::new(),
                    source: "dnsmasq".to_string(),
                });
            }
            log.flush_tmp_if_due(now, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        }

        self.record_dnshit_blocked(now, &dq.domain, &dq.client_ip, &rule);
    }

    // =========================================================================
    // 1. honkpoll — 2s live traffic ring + Honk delta + eBPF DNS cache sync
    // =========================================================================
    pub(crate) async fn rpc_honkpoll(&self) -> Value {
        if let Err(msg) = self.ensure_writable("honkpoll") {
            return json!({ "success": false, "running": true, "error": msg });
        }
        let _poll_guard = self.honkpoll_lock.lock().await;

        let info = self.honk.detect_engine().await;
        let conns_live = if info.engine != "none" {
            self.honk.fetch_connections(&info).await
        } else {
            Vec::new()
        };
        let now = now_unix_secs();
        let now_ms = self.mono_ms();

        self.honkpoll_with_conns_at(now, now_ms, &info.engine, &conns_live)
    }

    #[cfg(test)]
    fn honkpoll_with_conns(&self, now: u64, engine: &str, conns_live: &[HonkConnection]) -> Value {
        self.honkpoll_with_conns_at(now, now.saturating_mul(1000), engine, conns_live)
    }

    fn honkpoll_with_conns_at(
        &self,
        now: u64,
        now_ms: u64,
        engine: &str,
        conns_live: &[HonkConnection],
    ) -> Value {
        let lan = self.read_lan_info();
        let live_path = self.tmp_path("zora-traffic-live.json");
        // Short lock: snapshot/take only the mutable hot-path state, then release the mutex
        // during conntrack parsing and app matching so RPC readers are never stalled.
        let (
            prev_ts,
            last_sample_ms,
            reset_epoch,
            prev_seen,
            prev_ct,
            prev_wan,
            mut ring,
        ) = {
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            (
                ram.live.ts,
                ram.last_sample_ms,
                ram.reset_epoch,
                std::mem::take(&mut ram.seen),
                std::mem::take(&mut ram.ct),
                ram.wan.take(),
                ram.live.ring.clone(),
            )
        };
        let gap = if prev_ts > 0 && now >= prev_ts {
            now - prev_ts
        } else {
            999_999
        };
        let raw_dt_ms = if let Some(prev_ms) = last_sample_ms {
            now_ms.saturating_sub(prev_ms)
        } else if prev_ts > 0 && now > prev_ts && now - prev_ts <= 120 {
            (now - prev_ts).saturating_mul(1000)
        } else {
            0
        };
        let dt_ms = if (200..=120_000).contains(&raw_dt_ms) {
            raw_dt_ms
        } else {
            2000
        };
        let dt_ms_u = dt_ms.max(1);
        let dt_secs_rounded = ((dt_ms + 500) / 1000).max(1);
        let rate_bps = |bytes: u64| -> u64 {
            ((bytes as u128).saturating_mul(1000) / (dt_ms_u as u128)).min(u64::MAX as u128)
                as u64
        };
        let cold_start = prev_ts == 0 || gap > 120 || last_sample_ms.is_none();

        let mut delta_by_ip: HashMap<String, [u64; 4]> = HashMap::new(); // [du, dd, pu, pd]
        let mut conns_by_ip: HashMap<String, u64> = HashMap::new();
        let mut direct_conns_by_ip: HashMap<String, u64> = HashMap::new();
        let mut proxy_conns_by_ip: HashMap<String, u64> = HashMap::new();
        let mut seen_4t: HashSet<String> = HashSet::with_capacity(conns_live.len());
        let mut flow_deltas_2s: HashMap<String, (u64, u64)> =
            HashMap::with_capacity(conns_live.len());
        let mut flow_sightings: Vec<(String, ActiveFlowMeta)> =
            Vec::with_capacity(conns_live.len());
        let mut app_flow_deltas: Vec<FlowDeltaEvent> = Vec::new();
        let ip_names = self.build_ip_name_map();
        let app_matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let mut added_honk_bytes = 0u64;

        // 1a. Honk connection incremental byte accounting -> pure-RAM seen map +
        // bounded TTL in-memory `honk_pending_mem` (zero per-tick tmpfs writes).
        if !self.cfg.read_only && !self.honk_pending_legacy_cleaned.load(Ordering::Acquire) {
            match fs::remove_file(self.tmp_path("zora-honk-pending.json")) {
                Ok(()) => self.honk_pending_legacy_cleaned.store(true, Ordering::Release),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    self.honk_pending_legacy_cleaned.store(true, Ordering::Release)
                }
                Err(_) => {}
            }
        }
        let honk_cold = cold_start || prev_seen.is_empty();
        let mut pending_updates: Vec<(String, u64, u64)> = Vec::new();
        let mut cur_seen: HashMap<String, SeenFlowBytes> =
            HashMap::with_capacity(conns_live.len().min(HONK_SEEN_MAX));
        let mut final_conns: Vec<(&HonkConnection, u64)> = Vec::new();

        for c in conns_live {
            if c.id.is_empty() {
                continue;
            }
            let src_ip = clean_geo_ip(&c.src_ip);
            if src_ip.is_empty() {
                continue;
            }
            let dst_ip = clean_geo_ip(&c.dst_ip);
            let k4 = flow_4tuple_key(&src_ip, c.src_port, &dst_ip, c.dst_port);
            seen_4t.insert(k4.clone());

            let old = prev_seen.get(&c.id);
            let recorded = if cur_seen.len() < HONK_SEEN_MAX || cur_seen.contains_key(&c.id) {
                cur_seen.insert(
                    c.id.clone(),
                    SeenFlowBytes {
                        u: c.up,
                        d: c.dn,
                        t: now,
                    },
                );
                true
            } else {
                false
            };
            let (du, dd) = if old.is_none() && !recorded {
                (0, 0)
            } else {
                (
                    safe_flow_delta(c.up, old.map(|o| o.u)),
                    safe_flow_delta(c.dn, old.map(|o| o.d)),
                )
            };
            if lan.is_lan_client(&src_ip) {
                *conns_by_ip.entry(src_ip.clone()).or_insert(0) += 1;
                let domain = if !c.domain.is_empty() {
                    c.domain.clone()
                } else if !dst_ip.is_empty() {
                    self.ebpf
                        .dns_lookup(&dst_ip)
                        .map(|s| s.host)
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                let is_direct = c.is_direct || is_non_proxy_ob(&c.outbound);
                if is_direct {
                    *direct_conns_by_ip.entry(src_ip.clone()).or_insert(0) += 1;
                } else {
                    *proxy_conns_by_ip.entry(src_ip.clone()).or_insert(0) += 1;
                }
                let mode = if is_direct { "direct" } else { "proxy" };
                let outbound = if c.outbound.is_empty() {
                    mode.to_string()
                } else {
                    c.outbound.clone()
                };
                let proto = if c.network.is_empty() {
                    "tcp".to_string()
                } else {
                    c.network.to_ascii_lowercase()
                };
                let app = app_matcher.match_flow(&domain, &dst_ip).to_string();
                let client_name = ip_names.get(&src_ip).cloned().unwrap_or_default();
                if !honk_cold && (du > 0 || dd > 0) {
                    app_flow_deltas.push(FlowDeltaEvent {
                        dev_ip: src_ip.clone(),
                        dst_ip: dst_ip.clone(),
                        domain: domain.clone(),
                        app: app.clone(),
                        up: du,
                        dn: dd,
                        is_proxy: !is_direct,
                        outbound: c.outbound.clone(),
                        node: c.node.clone(),
                    });
                }
                flow_sightings.push((
                    k4.clone(),
                    ActiveFlowMeta {
                        start_ts: now,
                        last_seen: now,
                        client_ip: src_ip.clone(),
                        client_name,
                        domain,
                        dst_ip: dst_ip.clone(),
                        dst_port: c.dst_port,
                        proto,
                        app,
                        outbound,
                        node: c.node.clone(),
                        mode: mode.to_string(),
                        is_final: c.is_final,
                        up: c.up,
                        dn: c.dn,
                    },
                ));
                if !honk_cold {
                    let fr = flow_deltas_2s.entry(k4).or_insert((0, 0));
                    fr.0 = fr.0.saturating_add(du);
                    fr.1 = fr.1.saturating_add(dd);
                }
            }
            if du == 0 && dd == 0 {
                continue;
            }
            final_conns.push((c, du.saturating_add(dd)));
            added_honk_bytes = added_honk_bytes.saturating_add(du).saturating_add(dd);

            if !honk_cold && lan.is_lan_client(&src_ip) {
                let is_proxy = !c.is_direct && !is_non_proxy_ob(&c.outbound);
                let slot = delta_by_ip.entry(src_ip.clone()).or_insert([0; 4]);
                if is_proxy {
                    slot[2] = slot[2].saturating_add(du);
                    slot[3] = slot[3].saturating_add(dd);
                } else {
                    slot[0] = slot[0].saturating_add(du);
                    slot[1] = slot[1].saturating_add(dd);
                }
            }

            pending_updates.push((c.id.clone(), du, dd));
        }
        // Retain recently seen flows so short-gap polls don't double-count.
        retain_recent_seen_flows(&mut cur_seen, prev_seen, now, HONK_RETAIN_SEC, HONK_SEEN_MAX);

        // 1b. Direct traffic via /proc/net/nf_conntrack (pure-RAM baseline)
        let ct_cold = cold_start || prev_ct.is_empty();
        let ct_entries = read_conntrack_entries(&self.cfg.conntrack_path);
        let mut cur_ct: HashMap<String, SeenFlowBytes> =
            HashMap::with_capacity(ct_entries.len().min(CT_SEEN_MAX));

        for e in ct_entries {
            let (client_ip, rem_ip, dir_in) = if lan.is_lan_client(&e.orig_src)
                && !is_private_or_special_ip(&e.orig_dst)
            {
                (e.orig_src.clone(), e.orig_dst.clone(), false)
            } else if lan.is_lan_client(&e.rep_src) && !is_private_or_special_ip(&e.orig_src) {
                (e.rep_src.clone(), e.orig_src.clone(), true)
            } else {
                continue;
            };
            let (lan_port, rem_port) = if dir_in {
                (e.orig_dport, e.orig_sport)
            } else {
                (e.orig_sport, e.orig_dport)
            };
            let k4 = flow_4tuple_key(&client_ip, lan_port, &rem_ip, rem_port);
            let key = format!(
                "{}|{}:{}>{}:{}",
                e.proto, e.orig_src, e.orig_sport, e.orig_dst, e.orig_dport
            );
            // Always record conntrack baseline so flows leaving Honk before conntrack expires
            // do not cause a cumulative spike on the next poll.
            let recorded = if cur_ct.len() < CT_SEEN_MAX || cur_ct.contains_key(&key) {
                cur_ct.insert(
                    key.clone(),
                    SeenFlowBytes {
                        u: e.orig_bytes,
                        d: e.rep_bytes,
                        t: now,
                    },
                );
                true
            } else {
                false
            };
            if seen_4t.contains(&k4) {
                continue;
            }

            *conns_by_ip.entry(client_ip.clone()).or_insert(0) += 1;
            *direct_conns_by_ip.entry(client_ip.clone()).or_insert(0) += 1;
            let (ct_domain, ct_app) = {
                let (up_ct, dn_ct) = if dir_in {
                    (e.rep_bytes, e.orig_bytes)
                } else {
                    (e.orig_bytes, e.rep_bytes)
                };
                let domain = if !rem_ip.is_empty() {
                    self.ebpf
                        .dns_lookup(&rem_ip)
                        .map(|s| s.host)
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                let app = app_matcher.match_flow(&domain, &rem_ip).to_string();
                let client_name = ip_names.get(&client_ip).cloned().unwrap_or_default();
                let proto = if e.proto.is_empty() {
                    "tcp".to_string()
                } else {
                    e.proto.to_ascii_lowercase()
                };
                flow_sightings.push((
                    k4.clone(),
                    ActiveFlowMeta {
                        start_ts: now,
                        last_seen: now,
                        client_ip: client_ip.clone(),
                        client_name,
                        domain: domain.clone(),
                        dst_ip: rem_ip.clone(),
                        dst_port: rem_port,
                        proto,
                        app: app.clone(),
                        outbound: "direct".to_string(),
                        node: String::new(),
                        mode: "direct".to_string(),
                        is_final: false,
                        up: up_ct,
                        dn: dn_ct,
                    },
                ));
                (domain, app)
            };
            if !ct_cold {
                let old = prev_ct.get(&key);
                if old.is_none() && !recorded {
                    continue;
                }
                let d1 = safe_flow_delta(e.orig_bytes, old.map(|o| o.u));
                let d2 = safe_flow_delta(e.rep_bytes, old.map(|o| o.d));
                let (du_ct, dd_ct) = if dir_in { (d2, d1) } else { (d1, d2) };
                let fr = flow_deltas_2s.entry(k4).or_insert((0, 0));
                fr.0 = fr.0.saturating_add(du_ct);
                fr.1 = fr.1.saturating_add(dd_ct);
                if d1 > 0 || d2 > 0 {
                    app_flow_deltas.push(FlowDeltaEvent {
                        dev_ip: client_ip.clone(),
                        dst_ip: rem_ip.clone(),
                        domain: ct_domain,
                        app: ct_app,
                        up: du_ct,
                        dn: dd_ct,
                        is_proxy: false,
                        outbound: "direct".to_string(),
                        node: String::new(),
                    });
                    let slot = delta_by_ip.entry(client_ip).or_insert([0; 4]);
                    slot[0] = slot[0].saturating_add(du_ct);
                    slot[1] = slot[1].saturating_add(dd_ct);
                }
            }
        }
        // Carry forward recently-seen conntrack baselines so transient seq_file skips during
        // concurrent hash-bucket mutations never trigger a lifetime byte dump on the next poll.
        retain_recent_seen_flows(&mut cur_ct, prev_ct, now, CT_RETAIN_SEC, CT_SEEN_MAX);

        // 1c. WAN interface total bytes baseline
        let wan_dev = detect_wan_dev();
        let wan_rx = read_u64_file(Path::new(&format!(
            "/sys/class/net/{wan_dev}/statistics/rx_bytes"
        )))
        .unwrap_or(0);
        let wan_tx = read_u64_file(Path::new(&format!(
            "/sys/class/net/{wan_dev}/statistics/tx_bytes"
        )))
        .unwrap_or(0);
        let (d_wrx, d_wtx) = match prev_wan {
            Some(pw) if !cold_start => (
                if wan_rx >= pw.rx {
                    wan_rx - pw.rx
                } else {
                    wan_rx
                },
                if wan_tx >= pw.tx {
                    wan_tx - pw.tx
                } else {
                    wan_tx
                },
            ),
            _ => (0, 0),
        };
        let new_wan = Some(TrafficBaseline {
            rx: wan_rx,
            tx: wan_tx,
            ts: now,
        });

        // 1d. Compute per-device bps & aggregate 4-way ring point (pure RAM)
        let mut bps_map: HashMap<String, crate::state::MaybeObj<TrafficBpsSlim>> =
            HashMap::with_capacity(delta_by_ip.len());
        let (mut raw_du, mut raw_dd, mut raw_pu, mut raw_pd) = (0u64, 0u64, 0u64, 0u64);
        let (mut tot_du, mut tot_dd, mut tot_pu, mut tot_pd) = (0u64, 0u64, 0u64, 0u64);
        for (ip, d) in &delta_by_ip {
            raw_du = raw_du.saturating_add(d[0]);
            raw_dd = raw_dd.saturating_add(d[1]);
            raw_pu = raw_pu.saturating_add(d[2]);
            raw_pd = raw_pd.saturating_add(d[3]);
            let du_r = rate_bps(d[0]);
            let dd_r = rate_bps(d[1]);
            let pu_r = rate_bps(d[2]);
            let pd_r = rate_bps(d[3]);
            tot_du = tot_du.saturating_add(du_r);
            tot_dd = tot_dd.saturating_add(dd_r);
            tot_pu = tot_pu.saturating_add(pu_r);
            tot_pd = tot_pd.saturating_add(pd_r);
            bps_map.insert(
                ip.clone(),
                crate::state::MaybeObj(Some(TrafficBpsSlim {
                    du: du_r,
                    dd: dd_r,
                    pu: pu_r,
                    pd: pd_r,
                })),
            );
        }

        let make_ring_point = |ts: u64,
                               dt_ms_val: u64,
                               bdu: u64,
                               bdd: u64,
                               bpu: u64,
                               bpd: u64|
         -> TrafficRingSampleSlim {
            let dtv = dt_ms_val.max(1);
            let r = |bytes: u64| -> u64 {
                ((bytes as u128).saturating_mul(1000) / (dtv as u128)).min(u64::MAX as u128)
                    as u64
            };
            let du = r(bdu);
            let dd = r(bdd);
            let pu = r(bpu);
            let pd = r(bpd);
            TrafficRingSampleSlim {
                ts,
                dt: Some(serde_json::Number::from(((dtv + 500) / 1000).max(1))),
                dt_ms: Some(dtv),
                dn: Some(dd.saturating_add(pd)),
                up: Some(du.saturating_add(pu)),
                dd,
                du,
                pd,
                pu,
                bdd: Some(bdd),
                bdu: Some(bdu),
                bpd: Some(bpd),
                bpu: Some(bpu),
            }
        };
        if !cold_start {
            if let Some(last) = ring.last_mut().filter(|p| p.ts == now) {
                if let (Some(bdu), Some(bdd), Some(bpu), Some(bpd)) =
                    (last.bdu, last.bdd, last.bpu, last.bpd)
                {
                    let combined_ms = last.dt_ms.unwrap_or(0).saturating_add(dt_ms_u);
                    *last = make_ring_point(
                        now,
                        combined_ms,
                        bdu.saturating_add(raw_du),
                        bdd.saturating_add(raw_dd),
                        bpu.saturating_add(raw_pu),
                        bpd.saturating_add(raw_pd),
                    );
                } else {
                    *last = make_ring_point(now, dt_ms_u, raw_du, raw_dd, raw_pu, raw_pd);
                }
            } else {
                ring.push(make_ring_point(now, dt_ms_u, raw_du, raw_dd, raw_pu, raw_pd));
            }
            if ring.len() > TRAFFIC_RING_MAX {
                let drop_n = ring.len() - TRAFFIC_RING_MAX;
                ring.drain(0..drop_n);
            }
        }

        let mut new_live = TrafficLiveSlim {
            ts: now,
            dt: dt_secs_rounded,
            dt_ms: dt_ms_u,
            bps: bps_map,
            conns: conns_by_ip,
            direct_conns: Some(
                direct_conns_by_ip
                    .into_iter()
                    .map(|(k, v)| (k, LenientU64(v)))
                    .collect(),
            ),
            proxy_conns: Some(
                proxy_conns_by_ip
                    .into_iter()
                    .map(|(k, v)| (k, LenientU64(v)))
                    .collect(),
            ),
            capped: HashMap::new(),
            ring,
        };
        let (committed, snapshot_doc) = {
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if ram.reset_epoch != reset_epoch {
                (false, None)
            } else {
                // Preserve live capped-client mutations applied while unlocked during conntrack scan.
                new_live.capped = std::mem::take(&mut ram.live.capped);
                ram.seen = cur_seen;
                ram.ct = cur_ct;
                ram.wan = new_wan;
                ram.live = new_live;
                ram.generation = ram.generation.wrapping_add(1);
                ram.last_sample_ms = Some(now_ms.max(1));
                let should_write_snapshot = !self.cfg.read_only
                    && (ram.last_live_snapshot_write_ms == 0
                        || now_ms.saturating_sub(ram.last_live_snapshot_write_ms) >= 2000
                        || cold_start);
                let doc = should_write_snapshot
                    .then(|| serde_json::to_value(&ram.live).ok())
                    .flatten();
                (true, doc)
            }
        };
        if !committed {
            // A concurrent trafficreset wiped state mid-poll; discard this candidate sample.
            return json!({
                "success": true,
                "running": true,
                "bytes": 0,
                "flows": 0,
                "engine": engine,
                "ebpf_dns": 0,
            });
        }
        if let Some(doc) = snapshot_doc {
            if write_json_atomic(&live_path, &doc, 0o644).is_ok() {
                self.cache.invalidate(&live_path);
                let mut ram = self
                    .traffic_ram
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                ram.last_live_snapshot_write_ms = now_ms;
            }
        }

        // 1a-ter. Final fallback observer + pending flow accounting run only after commit.
        let final_deltas = if !final_conns.is_empty() {
            self.collect_final_watch_deltas(&final_conns)
        } else {
            Vec::new()
        };
        self.update_final_watch(now, &final_deltas, false);
        let pending_flows_count = {
            let mut pend_mem = self
                .honk_pending_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            update_honk_pending_mem(
                &mut pend_mem,
                &pending_updates,
                now,
                HONK_PENDING_TTL_SEC,
                HONK_PENDING_MAX,
            )
        };

        // 1b-bis. Publish unified per-flow rates for liveflows (same dt as delta_by_ip).
        {
            let mut rates = self
                .flow_rates_2s
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for (k4, &(du, dd)) in &flow_deltas_2s {
                rates.insert(
                    k4.clone(),
                    FlowRate2s {
                        up_bps: rate_bps(du),
                        dn_bps: rate_bps(dd),
                        ts: now,
                    },
                );
            }
            rates.retain(|_, r| now.saturating_sub(r.ts) <= FLOW_RATES_2S_TTL_SEC);
            if rates.len() > FLOW_RATES_2S_MAX {
                let excess = rates.len() - FLOW_RATES_2S_MAX;
                let mut oldest: Vec<(u64, String)> =
                    rates.iter().map(|(k, r)| (r.ts, k.clone())).collect();
                oldest.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
                for (_, k) in oldest.into_iter().take(excess) {
                    rates.remove(&k);
                }
            }
        }

        // 1e. Roll 1-minute RRD + hourly/daily history on tmpfs (flash checkpoint happens on 900s/shutdown)
        if !cold_start {
            self.sched_update_traffic_rrd(
                now,
                &delta_by_ip,
                raw_dd,
                raw_du,
                raw_pd,
                raw_pu,
                d_wrx,
                d_wtx,
            );
        }

        // 1e-bis. Accumulate appstats / devapps / app-dests in memory (tmpfs flush <=15s;
        // flash appstats.json flush on day rollover, ~55s tick, or shutdown).
        if !app_flow_deltas.is_empty() {
            self.record_app_flow_deltas(now, &app_flow_deltas);
        }

        // 1f. Sync eBPF DNS cache snapshot to tmpfs (strictly bounded at 512 entries)
        let dns_snap = self.ebpf.dns_snapshot(512);
        let dns_count = dns_snap.len();
        if dns_count > 0 {
            let mut dns_map = Map::with_capacity(dns_count);
            for d in dns_snap {
                dns_map.insert(
                    d.ip,
                    json!({ "h": d.host, "t": d.ts, "c": d.cnames, "if": d.ifindex }),
                );
            }
            let _ = write_json_atomic(
                &self.tmp_path("zora-dns-ebpf.json"),
                &json!({ "ts": now, "entries": Value::Object(dns_map) }),
                0o644,
            );
        }

        // 1g. Track active flows & reap closed flows (>= 4s idle) into flow_log ring
        let mut closed_flows: Vec<FlowLogEntry> = Vec::new();
        {
            let mut active = self
                .active_flows_meta
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for (k4, sighted) in flow_sightings {
                if let Some(meta) = active.get_mut(&k4) {
                    meta.last_seen = now;
                    meta.up = meta.up.max(sighted.up);
                    meta.dn = meta.dn.max(sighted.dn);
                    if meta.domain.is_empty() && !sighted.domain.is_empty() {
                        meta.domain = sighted.domain;
                    }
                    if meta.node.is_empty() && !sighted.node.is_empty() {
                        meta.node = sighted.node;
                    }
                    if meta.app.is_empty() && !sighted.app.is_empty() {
                        meta.app = sighted.app;
                    }
                    if meta.client_name.is_empty() && !sighted.client_name.is_empty() {
                        meta.client_name = sighted.client_name;
                    }
                } else if active.len() < ACTIVE_FLOWS_META_MAX {
                    active.insert(k4, sighted);
                }
            }
            let stale_keys: Vec<String> = active
                .iter()
                .filter(|(_, m)| now.saturating_sub(m.last_seen) >= FLOW_REAP_IDLE_SEC)
                .map(|(k, _)| k.clone())
                .collect();
            for k in stale_keys {
                if let Some(meta) = active.remove(&k) {
                    let bytes = meta.up.saturating_add(meta.dn);
                    if bytes > 0 {
                        closed_flows.push(FlowLogEntry {
                            ts: meta.last_seen,
                            start_ts: meta.start_ts,
                            client_ip: meta.client_ip,
                            client_name: meta.client_name,
                            domain: meta.domain,
                            dst_ip: meta.dst_ip,
                            dst_port: meta.dst_port,
                            proto: meta.proto,
                            app: meta.app,
                            outbound: meta.outbound,
                            node: meta.node,
                            mode: meta.mode,
                            up: meta.up,
                            dn: meta.dn,
                            bytes,
                        });
                    }
                }
            }
        }
        closed_flows.sort_unstable_by(|a, b| {
            a.ts.cmp(&b.ts)
                .then_with(|| a.start_ts.cmp(&b.start_ts))
                .then_with(|| a.client_ip.cmp(&b.client_ip))
                .then_with(|| a.dst_ip.cmp(&b.dst_ip))
                .then_with(|| a.dst_port.cmp(&b.dst_port))
        });
        {
            let mut fl = self.flow_log.lock().unwrap_or_else(|e| e.into_inner());
            if !closed_flows.is_empty() {
                fl.extend(closed_flows);
            }
            fl.flush_tmp_if_due(now, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        }

        // 1g-bis. Record compact in-RAM 2s time-slice frame (zero flash/syscalls/HTTP).
        // Skip cold_start baseline ticks (consistent with 1d/1e) so startup never injects a zero frame.
        if !self.cfg.read_only && !cold_start {
            let (flows, app_bps, client_flow_stats, mut client_apps) = {
                let rates = self
                    .flow_rates_2s
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let active = self
                    .active_flows_meta
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut flows: Vec<SliceFlow> = Vec::with_capacity(active.len().min(128));
                let mut app_bps: HashMap<String, u64> = HashMap::new();
                let mut client_flow_stats: HashMap<String, (u64, u64, u64)> = HashMap::new();
                let mut client_apps: HashMap<String, HashMap<String, SliceClientApp>> =
                    HashMap::new();
                for (k4, meta) in active.iter() {
                    let (d_up, d_dn) = flow_deltas_2s.get(k4).copied().unwrap_or((0, 0));
                    let (dn_bps, up_bps) = rates
                        .get(k4)
                        .filter(|r| r.ts == now)
                        .map(|r| (r.dn_bps, r.up_bps))
                        .unwrap_or_else(|| (rate_bps(d_dn), rate_bps(d_up)));
                    // Skip dormant flows (0 B/s and 0 delta bytes in this 2s slice) so idle
                    // long-lived connections never repeat stale entries across consecutive frames.
                    if dn_bps == 0 && up_bps == 0 && d_dn == 0 && d_up == 0 {
                        continue;
                    }
                    let flow_bps = dn_bps.saturating_add(up_bps);
                    let flow_bytes = {
                        let exact = d_dn.saturating_add(d_up);
                        if exact > 0 {
                            exact
                        } else {
                            ((flow_bps as f64) * (dt_ms as f64 / 1000.0))
                                .round()
                                .max(1.0) as u64
                        }
                    };
                    let is_direct = meta.mode.eq_ignore_ascii_case("direct");
                    let target = if !meta.domain.trim().is_empty() {
                        meta.domain.clone()
                    } else {
                        meta.dst_ip.clone()
                    };
                    let route = if !meta.outbound.trim().is_empty() {
                        meta.outbound.clone()
                    } else if !meta.node.trim().is_empty() {
                        meta.node.clone()
                    } else {
                        meta.mode.clone()
                    };
                    if !meta.app.trim().is_empty() {
                        let acc = app_bps.entry(meta.app.clone()).or_insert(0);
                        *acc = acc
                            .saturating_add(dn_bps)
                            .saturating_add(up_bps);
                    }
                    let stats = client_flow_stats
                        .entry(meta.client_ip.clone())
                        .or_insert((0, 0, 0));
                    stats.0 = stats.0.saturating_add(dn_bps);
                    stats.1 = stats.1.saturating_add(up_bps);
                    stats.2 = stats.2.saturating_add(flow_bytes);
                    let app_name = meta.app.trim().to_string();
                    let app_entry = client_apps
                        .entry(meta.client_ip.clone())
                        .or_default()
                        .entry(app_name.clone())
                        .or_insert_with(|| SliceClientApp {
                            app: app_name.clone(),
                            class: app_matcher.app_class(&app_name).to_string(),
                            ..SliceClientApp::default()
                        });
                    app_entry.dn_bps = app_entry.dn_bps.saturating_add(dn_bps);
                    app_entry.up_bps = app_entry.up_bps.saturating_add(up_bps);
                    app_entry.total_bps = app_entry.total_bps.saturating_add(flow_bps);
                    app_entry.bytes = app_entry.bytes.saturating_add(flow_bytes);
                    if is_direct {
                        app_entry.is_direct = true;
                        app_entry.direct_bps = app_entry.direct_bps.saturating_add(flow_bps);
                    } else {
                        app_entry.is_proxy = true;
                        app_entry.proxy_bps = app_entry.proxy_bps.saturating_add(flow_bps);
                    }
                    app_entry.flows = app_entry.flows.saturating_add(1);
                    flows.push(SliceFlow {
                        src_ip: meta.client_ip.clone(),
                        target,
                        app: meta.app.clone(),
                        route,
                        is_direct,
                        is_final: meta.is_final,
                        dn_bps,
                        up_bps,
                        bytes: flow_bytes,
                    });
                }
                (flows, app_bps, client_flow_stats, client_apps)
            };
            let apps: Vec<SliceApp> = app_bps
                .into_iter()
                .map(|(app, total_bps)| SliceApp {
                    class: app_matcher.app_class(&app).to_string(),
                    app,
                    total_bps,
                })
                .collect();
            let mut clients: Vec<SliceClient> =
                Vec::with_capacity(delta_by_ip.len().max(client_flow_stats.len()).min(64));
            for (ip, d) in &delta_by_ip {
                let direct_bps = rate_bps(d[0]).saturating_add(rate_bps(d[1]));
                let proxy_bps = rate_bps(d[2]).saturating_add(rate_bps(d[3]));
                // Use authoritative per-client delta totals so client dn/up/total/bytes
                // conserve exactly with snapshot.dn_bps/up_bps even across many small odd-byte flows.
                let dn_bps = rate_bps(d[1]).saturating_add(rate_bps(d[3]));
                let up_bps = rate_bps(d[0]).saturating_add(rate_bps(d[2]));
                let bytes = d[0]
                    .saturating_add(d[1])
                    .saturating_add(d[2])
                    .saturating_add(d[3]);
                let mut client_app_list: Vec<SliceClientApp> = client_apps
                    .remove(ip)
                    .map(|m| m.into_values().collect())
                    .unwrap_or_default();
                client_app_list.sort_by(|a, b| {
                    b.total_bps
                        .cmp(&a.total_bps)
                        .then_with(|| b.bytes.cmp(&a.bytes))
                        .then_with(|| a.app.cmp(&b.app))
                });
                client_app_list.truncate(TOP_CLIENT_APPS);
                clients.push(SliceClient {
                    ip: ip.clone(),
                    name: ip_names.get(ip).cloned().unwrap_or_default(),
                    total_bps: direct_bps.saturating_add(proxy_bps),
                    direct_bps,
                    proxy_bps,
                    dn_bps,
                    up_bps,
                    bytes,
                    apps: client_app_list,
                });
            }
            for (ip, &(dn_bps, up_bps, bytes)) in &client_flow_stats {
                if delta_by_ip.contains_key(ip) {
                    continue;
                }
                let mut client_app_list: Vec<SliceClientApp> = client_apps
                    .remove(ip)
                    .map(|m| m.into_values().collect())
                    .unwrap_or_default();
                let direct_bps: u64 = client_app_list
                    .iter()
                    .fold(0u64, |acc, a| acc.saturating_add(a.direct_bps));
                let proxy_bps: u64 = client_app_list
                    .iter()
                    .fold(0u64, |acc, a| acc.saturating_add(a.proxy_bps));
                client_app_list.sort_by(|a, b| {
                    b.total_bps
                        .cmp(&a.total_bps)
                        .then_with(|| b.bytes.cmp(&a.bytes))
                        .then_with(|| a.app.cmp(&b.app))
                });
                client_app_list.truncate(TOP_CLIENT_APPS);
                clients.push(SliceClient {
                    ip: ip.clone(),
                    name: ip_names.get(ip).cloned().unwrap_or_default(),
                    total_bps: dn_bps.saturating_add(up_bps),
                    direct_bps,
                    proxy_bps,
                    dn_bps,
                    up_bps,
                    bytes,
                    apps: client_app_list,
                });
            }
            let total_clients = clients.len();
            let total_apps = apps.len();
            let total_flows = flows.len();
            let snapshot = TickSnapshot {
                ts: now,
                dt_ms: dt_ms_u,
                dn_bytes: raw_dd.saturating_add(raw_pd),
                up_bytes: raw_du.saturating_add(raw_pu),
                dn_bps: tot_dd.saturating_add(tot_pd),
                up_bps: tot_du.saturating_add(tot_pu),
                clients,
                apps,
                flows,
                total_clients,
                total_apps,
                total_flows,
            };
            // Feed full un-truncated tick into the rollup ring before 2s truncation.
            let lat = self.latest_wan_pulse_latency();
            let max_flows_cap = {
                let mut mring = self
                    .minute_slice_ring
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let cur_bsec = mring.bucket_sec().max(1);
                let hot_keep_frames = (3600 / cur_bsec as usize).max(1);
                if mring.max_frames() < hot_keep_frames + 20 {
                    let pol =
                        read_storage_policy_for_mem(&self.cfg.state_dir, read_meminfo().total_mb);
                    if pol.timeslice_archive_days > 0 {
                        let cap = crate::timeslice::effective_minute_ring_cap_for_bucket(
                            pol.timeslice_1m_hours as u32,
                            pol.timeslice_archive_days as u32,
                            pol.timeslice_bucket_sec,
                        );
                        mring.set_config(
                            cap,
                            pol.timeslice_1m_max_flows as usize,
                            pol.timeslice_bucket_sec,
                        );
                    }
                }
                if mring.record_tick(&snapshot, lat) {
                    mring.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
                }
                mring.max_flows()
            };
            let max_frames_2s = self.snapshot_2s_cap.load(Ordering::Relaxed);
            // Keep the 2x frame ceiling even after switching back to 2s, and evict strictly
            // by the configured time window so a 1s -> 2s transition never truncates history.
            let max_frames = max_frames_2s.saturating_mul(2);
            let retain_secs = max_frames_2s.saturating_mul(2) as u64;
            let mut ring = self
                .snapshot_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            crate::timeslice::record_tick_snapshot_with_limits_and_window(
                &mut ring,
                snapshot,
                max_frames,
                max_flows_cap,
                retain_secs,
            );
        }

        // 1h. Drain passive eBPF DNS query-response events into dns_log ring
        let dns_evs = self.ebpf.drain_dns_query_events();
        if !dns_evs.is_empty() {
            let blocked_snap = self.load_blocked_domains_snapshot();
            let mut entries: Vec<DnsLogEntry> = Vec::with_capacity(dns_evs.len());
            for ev in dns_evs {
                let dom_lc = ev.domain.trim().trim_end_matches('.').to_ascii_lowercase();
                let mut status = ev.status;
                if status == "nxdomain"
                    && match_blocked_domain(&blocked_snap, now, &dom_lc).is_some()
                {
                    status = "blocked".to_string();
                }
                let client_name = ip_names.get(&ev.client_ip).cloned().unwrap_or_default();
                let ts = if ev.ts > 0 { ev.ts } else { now };
                entries.push(DnsLogEntry {
                    ts,
                    client_ip: ev.client_ip,
                    client_name,
                    domain: if dom_lc.is_empty() { ev.domain } else { dom_lc },
                    qtype: ev.qtype,
                    status,
                    rcode: ev.rcode,
                    answers: ev.answers,
                    source: "ebpf".to_string(),
                });
            }
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            for entry in entries {
                let dup = entry.status == "blocked"
                    && log.iter_newest_first().take(8).any(|prev| {
                        prev.status == "blocked"
                            && prev.source == "dnsmasq"
                            && prev.client_ip == entry.client_ip
                            && prev.domain.eq_ignore_ascii_case(&entry.domain)
                            && entry.ts.abs_diff(prev.ts) <= 2
                    });
                if !dup {
                    log.push(entry);
                }
            }
            log.flush_tmp_if_due(now, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        } else {
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            log.flush_tmp_if_due(now, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        }

        json!({
            "success": true,
            "running": true,
            "bytes": added_honk_bytes,
            "flows": pending_flows_count,
            "engine": engine,
            "ebpf_dns": dns_count,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn sched_update_traffic_rrd(
        &self,
        now: u64,
        delta_by_ip: &HashMap<String, [u64; 4]>,
        raw_dd: u64,
        raw_du: u64,
        raw_pd: u64,
        raw_pu: u64,
        d_wrx: u64,
        d_wtx: u64,
    ) {
        let pol = read_storage_policy(&self.cfg.state_dir);

        // 1-minute current accumulator + completed-minute rollover
        let min_ts = (now / 60) * 60;
        let mincur_path = self.tmp_path("zora-traffic-mincur.json");
        let mins_tmp_path = self.tmp_path("zora-traffic-mins.json");
        let mut mcur: TrafficMinCur = read_json_typed(&mincur_path).unwrap_or_default();

        if mcur.t > 0 && mcur.t != min_ts {
            if mcur.dd + mcur.du + mcur.pd + mcur.pu > 0 {
                let mut mdoc = read_json_object_fresh(&mins_tmp_path);
                if mdoc.is_empty() {
                    mdoc = read_json_object_fresh(&self.state_path("traffic_mins.json"));
                }
                let mut pts: Vec<Value> = mdoc
                    .get("pts")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                pts.push(json!([mcur.t, mcur.dd, mcur.du, mcur.pd, mcur.pu]));
                let max_mins = (pol.traffic_1m_days as usize).saturating_mul(1440).max(60);
                if pts.len() > max_mins {
                    let drop_n = pts.len() - max_mins;
                    pts.drain(0..drop_n);
                }
                mdoc.insert("v".to_string(), json!(1));
                mdoc.insert("dirty".to_string(), json!(true));
                mdoc.entry("last_flush".to_string()).or_insert(json!(0));
                mdoc.insert("pts".to_string(), Value::Array(pts));
                let _ = write_json_atomic(&mins_tmp_path, &Value::Object(mdoc), 0o644);
            }
            mcur = TrafficMinCur {
                t: min_ts,
                ..TrafficMinCur::default()
            };
        } else if mcur.t == 0 {
            mcur.t = min_ts;
        }
        mcur.dd = mcur.dd.saturating_add(raw_dd);
        mcur.du = mcur.du.saturating_add(raw_du);
        mcur.pd = mcur.pd.saturating_add(raw_pd);
        mcur.pu = mcur.pu.saturating_add(raw_pu);
        let _ = write_json_atomic(&mincur_path, &json!(mcur), 0o644);

        // Hourly and daily buckets on tmpfs
        let any_bytes = raw_dd + raw_du + raw_pd + raw_pu + d_wrx + d_wtx > 0;
        let hist_tmp_path = self.tmp_path("zora-traffic-hist.json");
        let mut hist = read_json_object_fresh(&hist_tmp_path);
        if hist.is_empty() {
            hist = read_json_object_fresh(&self.state_path("traffic_history.json"));
        }
        let hkey = format_local_hour(now as i64);
        let dkey = format_local_day(now as i64);
        let day_rollover = hist
            .get("days")
            .and_then(|v| v.as_object())
            .map(|m| !m.contains_key(&dkey))
            .unwrap_or(true);
        if !any_bytes && !day_rollover {
            return;
        }

        let mut hours = hist
            .remove("hours")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut days = hist
            .remove("days")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();

        let db_val = days
            .entry(dkey)
            .or_insert_with(|| json!({ "du": 0, "dd": 0, "pu": 0, "pd": 0, "wrx": 0, "wtx": 0, "dev": {} }));
        if any_bytes {
            let hb_val = hours
                .entry(hkey)
                .or_insert_with(|| json!({ "du": 0, "dd": 0, "pu": 0, "pd": 0, "wrx": 0, "wtx": 0, "dev": {} }));
            if let Some(hb) = hb_val.as_object_mut() {
                hb.insert(
                    "wrx".to_string(),
                    json!(val_u64(hb.get("wrx")).saturating_add(d_wrx)),
                );
                hb.insert(
                    "wtx".to_string(),
                    json!(val_u64(hb.get("wtx")).saturating_add(d_wtx)),
                );
                for (ip, d) in delta_by_ip {
                    add_4way_bucket(hb, ip, d[0], d[1], d[2], d[3]);
                }
            }
            if let Some(db) = db_val.as_object_mut() {
                db.insert(
                    "wrx".to_string(),
                    json!(val_u64(db.get("wrx")).saturating_add(d_wrx)),
                );
                db.insert(
                    "wtx".to_string(),
                    json!(val_u64(db.get("wtx")).saturating_add(d_wtx)),
                );
                for (ip, d) in delta_by_ip {
                    add_4way_bucket(db, ip, d[0], d[1], d[2], d[3]);
                }
            }
        }

        prune_sorted_keys(
            &mut hours,
            (pol.traffic_1h_days as usize).saturating_mul(24).max(24),
        );
        prune_sorted_keys(&mut days, (pol.traffic_1d_days as usize).max(7));

        hist.insert("hours".to_string(), Value::Object(hours));
        hist.insert("days".to_string(), Value::Object(days));
        hist.insert("updated".to_string(), json!(now));
        hist.insert("dirty".to_string(), json!(true));
        hist.entry("last_flush".to_string()).or_insert(json!(0));
        let _ = write_json_atomic(&hist_tmp_path, &Value::Object(hist), 0o644);
    }

    // =========================================================================
    // 2. qosrefresh — 10s flush of learned AppID/QoS IP sets into inet zora_tag
    // =========================================================================
    pub(crate) async fn rpc_qosrefresh(&self) -> Value {
        if let Err(msg) = self.ensure_writable("qosrefresh") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let feat = self.load_features();
        let app_on = self.feature_enabled(&feat, "appid");
        let game_on = self.feature_enabled(&feat, "game_qos");
        if !app_on && !game_on {
            return json!({
                "success": true,
                "running": true,
                "skipped": true,
                "feature_disabled": "game_qos",
            });
        }

        let gameqos_enabled = if game_on {
            read_json_object_fresh(&self.state_path("gameqos.json"))
                .get("enabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        } else {
            false
        };
        let qos_rules_len = if app_on {
            read_json_object_fresh(&self.state_path("app_qos.json"))
                .get("rules")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0)
        } else {
            0
        };

        // Zero-op when neither Game QoS nor App QoS rules are configured.
        if !gameqos_enabled && qos_rules_len == 0 {
            return json!({
                "success": true,
                "running": true,
                "skipped": true,
            });
        }

        let _ = self.reconcile_zora_tag().await;
        json!({
            "success": true,
            "running": true,
            "refreshed": true,
            "game_qos": gameqos_enabled,
            "rules": qos_rules_len,
        })
    }

    // =========================================================================
    // 3. wanpulsesample — 15s lightweight async TCP/DNS RTT probe
    // =========================================================================
    pub(crate) async fn rpc_wanpulsesample(&self) -> Value {
        if let Err(msg) = self.ensure_writable("wanpulsesample") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let tmp_path = self.tmp_path("zora-wan-pulse.json");
        let persist_path = self.state_path("wan_pulse.json");
        let mut doc = read_json_object_fresh(&tmp_path);
        if doc.is_empty() {
            doc = read_json_object_fresh(&persist_path);
        }

        let wan_dev = detect_wan_dev();
        let isp_dns = discover_resolv_upstream_dns();
        let wan_target = doc
            .get("wan_target")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty() && s.parse::<IpAddr>().is_ok())
            .map(str::to_string)
            .unwrap_or_else(|| isp_dns.clone());
        let wan_target_label = doc
            .get("wan_target_label")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Upstream DNS")
            .to_string();

        // Run TCP WAN probe, UDP DNS probe, and proxy latency check concurrently.
        let (cn_ms_primary, dns_ms, engine_info) = tokio::join!(
            probe_tcp_rtt_ms(&wan_target, 53, 1500),
            probe_udp_dns_rtt_ms("127.0.0.1", 1200),
            self.honk.detect_engine(),
        );
        let cn_ms = match cn_ms_primary {
            Some(ms) => Some(ms),
            None if wan_target != FALLBACK_WAN_PROBE_IP => {
                probe_tcp_rtt_ms(FALLBACK_WAN_PROBE_IP, 53, 1200).await
            }
            None => None,
        };
        let dns_ms = match dns_ms {
            Some(ms) => Some(ms),
            None => probe_udp_dns_rtt_ms(&isp_dns, 1200).await,
        };

        let proxy_active = engine_info.engine != "none";
        let (proxy_ms, proxy_target) = if proxy_active {
            let (by_name, list, group_now) = self.honk.fetch_nodes_and_groups(&engine_info).await;
            let picked = group_now
                .values()
                .find_map(|leaf| by_name.get(leaf).filter(|n| n.latency_ms.is_some()))
                .or_else(|| list.iter().find(|n| n.latency_ms.is_some()));
            match picked {
                Some(n) => (n.latency_ms.map(round1), n.name.clone()),
                None => (None, String::new()),
            }
        } else {
            (None, String::new())
        };

        let wan_ip = doc
            .get("wan_ip")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let wan_ip6 = read_global_ipv6(Some(&wan_dev))
            .into_iter()
            .next()
            .map(|(_, ip)| ip)
            .unwrap_or_else(|| {
                doc.get("wan_ip6")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            });

        let mut ip_changes: Vec<Value> = doc
            .get("ip_changes")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let prev_ip6 = doc.get("wan_ip6").and_then(|v| v.as_str()).unwrap_or("");
        if !wan_ip6.is_empty() && wan_ip6 != prev_ip6 && (!prev_ip6.is_empty() || ip_changes.is_empty())
        {
            ip_changes.push(json!({
                "ts": now,
                "kind": "ipv6",
                "old_ip": prev_ip6,
                "new_ip": wan_ip6,
            }));
            if ip_changes.len() > WAN_PULSE_MAX_IP_CHANGES {
                let drop_n = ip_changes.len() - WAN_PULSE_MAX_IP_CHANGES;
                ip_changes.drain(0..drop_n);
            }
        }

        let cn_loss = if cn_ms.is_some() { 0u64 } else { 1u64 };
        let sample = json!({
            "ts": now,
            "cn_ms": cn_ms,
            "cn_loss": cn_loss,
            "dns_ms": dns_ms,
            "proxy_ms": proxy_ms,
        });

        let mut samples: Vec<Value> = doc
            .get("samples")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        samples.push(sample.clone());
        if samples.len() > WAN_PULSE_MAX_SAMPLES {
            let drop_n = samples.len() - WAN_PULSE_MAX_SAMPLES;
            samples.drain(0..drop_n);
        }

        // Update 1-minute WAN pulse RRD accumulator
        let pol = read_storage_policy(&self.cfg.state_dir);
        let keep_days = (pol.wan_pulse_days as usize).clamp(1, 30);
        self.sched_update_wanpulse_mins(now, cn_ms, dns_ms, proxy_ms, cn_loss, 0, keep_days);

        // Update hourly rollup bucket
        let hkey = format_local_hour(now as i64);
        let hts = (now / 3600) * 3600;
        let mut hourly: Vec<Value> = doc
            .get("hourly")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let existing_idx = hourly
            .iter()
            .rposition(|b| b.get("h").and_then(|v| v.as_str()) == Some(hkey.as_str()));
        let bucket_idx = match existing_idx {
            Some(i) => i,
            None => {
                hourly.push(json!({
                    "h": hkey,
                    "ts": hts,
                    "n": 0,
                    "cn_sum": 0.0,
                    "cn_n": 0,
                    "dns_sum": 0.0,
                    "dns_n": 0,
                    "proxy_sum": 0.0,
                    "proxy_n": 0,
                    "loss": 0,
                    "drops": 0,
                }));
                hourly.len() - 1
            }
        };
        if let Some(b) = hourly[bucket_idx].as_object_mut() {
            b.insert("n".to_string(), json!(val_u64(b.get("n")) + 1));
            if let Some(ms) = cn_ms {
                let sum = b.get("cn_sum").and_then(|v| v.as_f64()).unwrap_or(0.0) + ms;
                b.insert("cn_sum".to_string(), json!(round2(sum)));
                b.insert("cn_n".to_string(), json!(val_u64(b.get("cn_n")) + 1));
                let prev_max = b.get("cn_max").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if ms > prev_max {
                    b.insert("cn_max".to_string(), json!(round1(ms)));
                }
            }
            if let Some(ms) = dns_ms {
                let sum = b.get("dns_sum").and_then(|v| v.as_f64()).unwrap_or(0.0) + ms;
                b.insert("dns_sum".to_string(), json!(round2(sum)));
                b.insert("dns_n".to_string(), json!(val_u64(b.get("dns_n")) + 1));
            }
            if let Some(ms) = proxy_ms {
                let sum = b.get("proxy_sum").and_then(|v| v.as_f64()).unwrap_or(0.0) + ms;
                b.insert("proxy_sum".to_string(), json!(round2(sum)));
                b.insert("proxy_n".to_string(), json!(val_u64(b.get("proxy_n")) + 1));
            }
            if cn_loss > 0 {
                b.insert("loss".to_string(), json!(val_u64(b.get("loss")) + cn_loss));
            }
        }
        let max_hours = keep_days.saturating_mul(24).max(24);
        if hourly.len() > max_hours {
            let drop_n = hourly.len() - max_hours;
            hourly.drain(0..drop_n);
        }

        let (jitter_ms, loss_pct) = compute_pulse_stats(&samples);
        let prev_flush = val_u64(doc.get("last_flush"));

        doc.insert("ts".to_string(), json!(now));
        doc.insert("wan_dev".to_string(), json!(wan_dev));
        doc.insert("wan_up".to_string(), json!(cn_ms.is_some()));
        doc.insert("wan_ip".to_string(), json!(wan_ip));
        doc.insert("wan_ip6".to_string(), json!(wan_ip6));
        doc.insert("wan_target".to_string(), json!(wan_target));
        doc.insert("wan_target_label".to_string(), json!(wan_target_label));
        doc.insert("dns_target".to_string(), json!(format!("{isp_dns}:53")));
        doc.insert("proxy_target".to_string(), json!(proxy_target));
        doc.insert("proxy_active".to_string(), json!(proxy_active));
        doc.insert("jitter_ms".to_string(), json!(jitter_ms));
        doc.insert("loss_pct".to_string(), json!(loss_pct));
        doc.insert("latest".to_string(), sample.clone());
        doc.insert("samples".to_string(), Value::Array(samples));
        doc.insert("hourly".to_string(), Value::Array(hourly));
        doc.insert("ip_changes".to_string(), Value::Array(ip_changes));
        doc.insert("dirty".to_string(), json!(true));

        // 900s dirty-gated flash checkpoint
        if now.saturating_sub(prev_flush) >= FLASH_CHECKPOINT_SEC {
            doc.insert("last_flush".to_string(), json!(now));
            doc.insert("dirty".to_string(), json!(false));
            if write_json_atomic(&persist_path, &Value::Object(doc.clone()), 0o644).is_err() {
                doc.insert("dirty".to_string(), json!(true));
                doc.insert("last_flush".to_string(), json!(prev_flush));
            }
        }
        let _ = write_json_atomic(&tmp_path, &Value::Object(doc), 0o644);
        self.cache.invalidate(&tmp_path);

        json!({
            "success": true,
            "running": true,
            "ts": now,
            "wan_dev": wan_dev,
            "latest": sample,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn sched_update_wanpulse_mins(
        &self,
        now: u64,
        cn_ms: Option<f64>,
        dns_ms: Option<f64>,
        proxy_ms: Option<f64>,
        cn_loss: u64,
        drops: u64,
        keep_days: usize,
    ) {
        let min_ts = (now / 60) * 60;
        let mcur_path = self.tmp_path("zora-wan-pulse-mincur.json");
        let mins_tmp = self.tmp_path("zora-wan-pulse-mins.json");
        let mins_persist = self.state_path("wan_pulse_mins.json");
        let mut mc: WpMinCur = read_json_typed(&mcur_path).unwrap_or_default();

        if mc.t > 0 && mc.t != min_ts {
            if mc.n > 0 {
                let mut mdoc = read_json_object_fresh(&mins_tmp);
                if mdoc.is_empty() {
                    mdoc = read_json_object_fresh(&mins_persist);
                }
                let mut pts: Vec<Value> = mdoc
                    .get("pts")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let avg_cn = (mc.cn_n > 0).then(|| round1(mc.cn_sum / mc.cn_n as f64));
                let avg_dns = (mc.dns_n > 0).then(|| round1(mc.dns_sum / mc.dns_n as f64));
                let avg_proxy = (mc.proxy_n > 0).then(|| round1(mc.proxy_sum / mc.proxy_n as f64));
                pts.push(json!([
                    mc.t,
                    avg_cn,
                    mc.cn_max,
                    avg_dns,
                    avg_proxy,
                    mc.loss,
                    mc.drops
                ]));
                let max_mins = keep_days.saturating_mul(1440).max(60);
                if pts.len() > max_mins {
                    let drop_n = pts.len() - max_mins;
                    pts.drain(0..drop_n);
                }
                let prev_flush = val_u64(mdoc.get("last_flush"));
                mdoc.insert("v".to_string(), json!(1));
                mdoc.insert("pts".to_string(), Value::Array(pts));
                mdoc.insert("dirty".to_string(), json!(true));
                if now.saturating_sub(prev_flush) >= FLASH_CHECKPOINT_SEC {
                    mdoc.insert("last_flush".to_string(), json!(now));
                    mdoc.insert("dirty".to_string(), json!(false));
                    if write_json_atomic(&mins_persist, &Value::Object(mdoc.clone()), 0o644)
                        .is_err()
                    {
                        mdoc.insert("dirty".to_string(), json!(true));
                        mdoc.insert("last_flush".to_string(), json!(prev_flush));
                    }
                }
                let _ = write_json_atomic(&mins_tmp, &Value::Object(mdoc), 0o644);
            }
            mc = WpMinCur {
                t: min_ts,
                ..WpMinCur::default()
            };
        } else if mc.t == 0 {
            mc.t = min_ts;
        }

        mc.n = mc.n.saturating_add(1);
        if let Some(v) = cn_ms {
            mc.cn_sum = round2(mc.cn_sum + v);
            mc.cn_n = mc.cn_n.saturating_add(1);
            mc.cn_max = Some(mc.cn_max.map_or(round1(v), |prev| prev.max(round1(v))));
        }
        if let Some(v) = dns_ms {
            mc.dns_sum = round2(mc.dns_sum + v);
            mc.dns_n = mc.dns_n.saturating_add(1);
        }
        if let Some(v) = proxy_ms {
            mc.proxy_sum = round2(mc.proxy_sum + v);
            mc.proxy_n = mc.proxy_n.saturating_add(1);
        }
        mc.loss = mc.loss.saturating_add(cn_loss);
        mc.drops = mc.drops.saturating_add(drops);
        let _ = write_json_atomic(&mcur_path, &json!(mc), 0o644);
    }

    // =========================================================================
    // 1g. Final fallback observer (`final_seen.json`, throttled flash writes)
    // =========================================================================
    pub(crate) fn collect_final_watch_deltas(
        &self,
        conns_with_delta: &[(&HonkConnection, u64)],
    ) -> Vec<(String, u64)> {
        let ad_cfg = self
            .cache
            .load_object_or_empty(&self.state_path("autodirect.json"));
        let source_group = ad_cfg
            .get("source_group")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Final");
        let mut out = Vec::new();
        for &(c, delta) in conns_with_delta {
            if delta == 0 || c.is_direct {
                continue;
            }
            let matched = c.is_final
                || c.outbound.eq_ignore_ascii_case("final")
                || c.outbound.eq_ignore_ascii_case("match")
                || c.outbound.eq_ignore_ascii_case(source_group);
            if !matched {
                continue;
            }
            let dom = c.domain.trim();
            if !dom.is_empty() {
                out.push((dom.to_string(), delta));
            } else {
                let dip = clean_geo_ip(&c.dst_ip);
                if is_valid_ipv4_str(&dip) {
                    out.push((dip, delta));
                }
            }
        }
        out
    }

    pub(crate) fn update_final_watch(
        &self,
        now: u64,
        deltas: &[(String, u64)],
        force_flush: bool,
    ) {
        if self.cfg.read_only {
            return;
        }
        let hr = now / 3600;
        let (prev_hour_buf, cur_buf) = {
            let mut mem = self
                .final_watch_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let prev = if mem.buf_hour > 0 && hr > mem.buf_hour && !mem.buf.is_empty() {
                std::mem::take(&mut mem.buf)
            } else {
                HashMap::new()
            };
            for (target, delta) in deltas {
                if target.is_empty() || *delta == 0 {
                    continue;
                }
                if !mem.buf.contains_key(target) && mem.buf.len() >= FINAL_WATCH_PENDING_MAX {
                    continue;
                }
                let entry = mem.buf.entry(target.clone()).or_insert((0, 0));
                entry.0 = entry.0.saturating_add(1);
                entry.1 = entry.1.saturating_add(*delta);
            }
            if !mem.buf.is_empty() || mem.buf_hour == 0 {
                mem.buf_hour = hr;
            }

            let hour_rolled = (mem.last_hour > 0 && hr > mem.last_hour) || !prev.is_empty();
            let due_tmp_flush =
                !mem.buf.is_empty() && now.saturating_sub(mem.last_flush_ts) >= FINAL_WATCH_FLUSH_SEC;
            let due_ckpt = mem.ckpt_dirty
                && (force_flush || now.saturating_sub(mem.last_ckpt_ts) >= FLASH_CHECKPOINT_SEC);
            if !force_flush && !hour_rolled && !due_tmp_flush && !due_ckpt {
                return;
            }

            let cur = if force_flush || hour_rolled || due_tmp_flush {
                mem.last_flush_ts = now;
                mem.last_hour = hr;
                std::mem::take(&mut mem.buf)
            } else {
                HashMap::new()
            };
            (prev, cur)
        };

        let final_tmp = self.tmp_path("zora-final-seen.json");
        let final_ckpt = self.state_path("final_seen.json");
        let mut fw = read_json_object_fresh(&self.final_seen_read_path());
        let mut seen = fw
            .remove("seen")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut pending = fw
            .remove("pending")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut fw_hour = val_u64(fw.get("hour"));
        let mut tmp_dirty = false;

        // Fold any buffered deltas from the previous hour before executing hourly rollover.
        if !prev_hour_buf.is_empty() && apply_final_watch_deltas(&mut pending, &seen, prev_hour_buf)
        {
            tmp_dirty = true;
        }

        if fw_hour == 0 {
            if !cur_buf.is_empty() || !pending.is_empty() {
                fw_hour = hr;
                tmp_dirty = true;
            }
        } else if hr > fw_hour {
            let mut items: Vec<(String, u64)> = pending
                .iter()
                .map(|(t, e)| (t.clone(), val_u64(e.get("n")).max(1)))
                .collect();
            if !items.is_empty() {
                items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                let mut parts: Vec<String> = items
                    .iter()
                    .take(25)
                    .map(|(t, n)| format!("{t} x{n}"))
                    .collect();
                if items.len() > 25 {
                    parts.push(format!("... and {} more", items.len() - 25));
                }
                let msg = format!(
                    "Final fallback: {} new target(s) in the last hour: {}",
                    items.len(),
                    parts.join(", ")
                );
                append_evlog(&self.cfg.tmp_dir, "info", "final_fallback", &msg);

                for (t, _) in &items {
                    seen.insert(t.clone(), json!(now));
                }
                pending.clear();

                if seen.len() > FINAL_WATCH_SEEN_MAX {
                    let mut entries: Vec<(String, u64, Value)> = seen
                        .into_iter()
                        .map(|(k, v)| {
                            let ts = val_u64(Some(&v));
                            (k, ts, v)
                        })
                        .collect();
                    entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                    entries.truncate(FINAL_WATCH_SEEN_KEEP);
                    seen = entries.into_iter().map(|(k, _, v)| (k, v)).collect();
                }
            }
            fw_hour = hr;
            tmp_dirty = true;
        }

        if !cur_buf.is_empty() && apply_final_watch_deltas(&mut pending, &seen, cur_buf) {
            tmp_dirty = true;
        }

        fw.insert("seen".to_string(), Value::Object(seen));
        fw.insert("pending".to_string(), Value::Object(pending));
        fw.insert("hour".to_string(), json!(fw_hour));

        if tmp_dirty && write_json_atomic(&final_tmp, &Value::Object(fw.clone()), 0o644).is_ok() {
            self.cache.invalidate(&final_tmp);
        }

        let do_ckpt = {
            let mut mem = self
                .final_watch_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if tmp_dirty {
                mem.ckpt_dirty = true;
            }
            mem.ckpt_dirty
                && (force_flush || now.saturating_sub(mem.last_ckpt_ts) >= FLASH_CHECKPOINT_SEC)
        };
        if do_ckpt && write_json_atomic(&final_ckpt, &Value::Object(fw), 0o644).is_ok() {
            self.cache.invalidate(&final_ckpt);
            let mut mem = self
                .final_watch_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            mem.last_ckpt_ts = now;
            mem.ckpt_dirty = false;
        }
    }

    // =========================================================================
    // 3b. Transition-only presence sampler (15s cadence, 900s flash checkpoint)
    // =========================================================================
    #[cfg(test)]
    fn probe_l2_batch(&self, _ips: &[String]) -> HashSet<String> {
        HashSet::new()
    }

    #[cfg(not(test))]
    fn probe_l2_batch(&self, ips: &[String]) -> HashSet<String> {
        use std::process::Command as StdCommand;
        use std::sync::mpsc;

        if ips.is_empty() || self.cfg.arp_path != Path::new("/proc/net/arp") {
            return HashSet::new();
        }
        let lan = self.read_lan_info();
        let iface = if !lan.primary_dev.is_empty()
            && lan
                .primary_dev
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        {
            lan.primary_dev
        } else {
            "br-lan".to_string()
        };

        let deadline = Instant::now() + Duration::from_secs(2);
        let (tx, rx) = mpsc::channel::<(String, bool)>();
        let mut launched = 0usize;

        for ip in ips.iter().take(PRESENCE_MAX_L2_PROBES) {
            if !is_valid_ipv4_str(ip) {
                continue;
            }
            let tx_c = tx.clone();
            let ip_c = ip.clone();
            let iface_c = iface.clone();
            if std::thread::Builder::new()
                .name("zora-l2-probe".to_string())
                .spawn(move || {
                    let arp_ok = StdCommand::new("arping")
                        .args(["-q", "-I", &iface_c, "-f", "-c", "2", "-w", "1", &ip_c])
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                    let ok = if arp_ok {
                        true
                    } else if Instant::now() < deadline {
                        StdCommand::new("ping")
                            .args(["-c", "1", "-W", "1", &ip_c])
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .status()
                            .map(|s| s.success())
                            .unwrap_or(false)
                    } else {
                        false
                    };
                    let _ = tx_c.send((ip_c, ok));
                })
                .is_ok()
            {
                launched += 1;
            }
        }
        drop(tx);

        let mut alive = HashSet::new();
        for _ in 0..launched {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            match rx.recv_timeout(rem) {
                Ok((ip, true)) => {
                    alive.insert(ip);
                }
                Ok((_, false)) => {}
                Err(_) => break,
            }
        }
        alive
    }

    fn sched_sample_presence(&self, force_checkpoint: bool) {
        self.sched_sample_presence_at(now_unix_secs(), force_checkpoint);
    }

    pub(crate) fn sched_sample_presence_at(&self, now: u64, force_checkpoint: bool) {
        if self.cfg.read_only {
            return;
        }
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "presence") {
            return;
        }

        let tmp_path = self.tmp_path("zora-presence.json");
        let persist_path = self.state_path("presence.json");
        let mut doc = read_json_object_fresh(&tmp_path);
        let mut is_cold_init = false;
        if doc.get("devs").and_then(|v| v.as_object()).is_none() {
            doc = read_json_object_fresh(&persist_path);
            is_cold_init = true;
        }
        if doc.get("devs").and_then(|v| v.as_object()).is_none() {
            doc.insert("created_ts".to_string(), json!(now));
            doc.insert("last_sample".to_string(), json!(0));
            doc.insert("last_flush".to_string(), json!(0));
            doc.insert("devs".to_string(), json!({}));
            doc.insert("events".to_string(), json!([]));
            is_cold_init = true;
        }

        let last_s = val_u64(doc.get("last_sample"));
        if !force_checkpoint && !is_cold_init && last_s > 0 && now.saturating_sub(last_s) < 10 {
            return;
        }

        // Pure kernel neighbor liveness (no presence overlay) to break circular self-latch.
        let raw_devs = self.collect_devices_raw();
        let alias_map = self.load_alias_map();
        let names = self.load_normalized_names();
        let live = self.current_live_traffic();
        let live_fresh = live.ts > 0 && now.saturating_sub(live.ts) <= 120;
        let live_dt = if live_fresh {
            live.dt.max(1)
        } else {
            2
        };

        let hist: Option<TrafficHistHoursSlim> =
            read_json_typed::<TrafficHistHoursSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some())
                .or_else(|| read_json_typed(&self.state_path("traffic_history.json")));
        let cur_hkey = format_local_hour(now as i64);
        let cur_hb_dev: Option<&HashMap<String, [u64; 4]>> = hist
            .as_ref()
            .and_then(|h| h.hours.as_ref())
            .and_then(|hours| hours.get(&cur_hkey))
            .and_then(|hb| hb.0.as_ref())
            .map(|hb| &hb.dev);

        // Resolve aliases.json on existing devs_map keys first so `live_ip_owner` can
        // tie-break momentary ARP expiries by `prev_last_seen` in presence.
        let mut changed = false;
        let mut all_macs: HashSet<String> = HashSet::new();
        let raw_devs_map = doc
            .remove("devs")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut raw_entries: Vec<(String, String, Map<String, Value>)> =
            Vec::with_capacity(raw_devs_map.len());
        for (raw_k, v) in raw_devs_map {
            let Some(obj) = v.as_object().cloned() else {
                continue;
            };
            let Some(nm) = normalize_mac(&raw_k) else {
                continue;
            };
            let canon = resolve_alias_mac(&alias_map, &nm);
            raw_entries.push((raw_k, canon, obj));
        }
        raw_entries.sort_by(|a, b| {
            let a_is_canon = a.0 == a.1;
            let b_is_canon = b.0 == b.1;
            b_is_canon.cmp(&a_is_canon).then_with(|| a.0.cmp(&b.0))
        });
        let mut devs_map: Map<String, Value> = Map::new();
        for (raw_k, canon, mut obj) in raw_entries {
            if raw_k != canon {
                changed = true;
            }
            obj.insert("mac".to_string(), json!(canon));
            if let Some(existing_obj) = devs_map.get_mut(&canon).and_then(|v| v.as_object_mut()) {
                merge_presence_dev_entry(existing_obj, &obj);
                changed = true;
            } else {
                devs_map.insert(canon.clone(), Value::Object(obj));
            }
            all_macs.insert(canon);
        }

        // Authoritative IP -> canonical MAC owner map ranked by
        // (online, neigh_stale, prev_last_seen, Reverse(mac)) so a dead ghost MAC with a
        // lexicographically smaller MAC never steals IP ownership if ARP momentarily expires.
        type LiveIpOwnerRank = (bool, bool, u64, Reverse<String>);
        let mut live_ip_best: HashMap<String, (LiveIpOwnerRank, String)> = HashMap::new();
        let mut dev_by_mac = HashMap::with_capacity(raw_devs.len());
        for d in raw_devs {
            if let Some(nm) = normalize_mac(&d.mac) {
                let canon = resolve_alias_mac(&alias_map, &nm);
                if !d.ip.is_empty() {
                    let prev_ls = devs_map
                        .get(&canon)
                        .and_then(|v| v.as_object())
                        .map(|o| val_u64(o.get("last_seen")))
                        .unwrap_or(0);
                    let rank = (d.online, d.neigh_stale, prev_ls, Reverse(canon.clone()));
                    let replace = live_ip_best
                        .get(&d.ip)
                        .is_none_or(|(cur_rank, _)| rank > *cur_rank);
                    if replace {
                        live_ip_best.insert(d.ip.clone(), (rank, canon.clone()));
                    }
                }
                all_macs.insert(canon.clone());
                dev_by_mac.insert(canon, d);
            }
        }
        let live_ip_owner: HashMap<String, String> = live_ip_best
            .into_iter()
            .map(|(ip, (_, mac))| (ip, mac))
            .collect();

        let mut events: Vec<Value> = doc
            .remove("events")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let pol = read_storage_policy(&self.cfg.state_dir);
        let prune_dev_age = pol.presence_days.saturating_mul(86400);
        let cur_slot_key = ((now / PRESENCE_SLOT_SEC) * PRESENCE_SLOT_SEC).to_string();
        let slot_cutoff = now.saturating_sub(PRESENCE_PRUNE_SLOT_AGE);

        let mut mac_list: Vec<String> = all_macs.into_iter().collect();
        mac_list.sort();

        // Pass 1: evaluate liveness, enforce IP-owner guard, and collect bounded L2 probe candidates.
        let mut evals: Vec<PresenceEval> = Vec::with_capacity(mac_list.len());
        let mut probe_candidates: Vec<String> = Vec::new();
        let mut cand_seen: HashSet<String> = HashSet::new();

        for mac in mac_list {
            let dv = dev_by_mac.get(&mac);
            let mut entry = devs_map
                .remove(&mac)
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_else(|| {
                    changed = true;
                    let mut m = Map::new();
                    m.insert("mac".to_string(), json!(mac));
                    m.insert("ip".to_string(), json!(""));
                    m.insert("name".to_string(), json!(""));
                    m.insert("vendor".to_string(), json!(""));
                    m.insert("online".to_string(), json!(false));
                    m.insert("online_since".to_string(), json!(0));
                    m.insert("offline_since".to_string(), json!(0));
                    m.insert("last_seen".to_string(), json!(0));
                    m.insert("miss_count".to_string(), json!(0));
                    m.insert(
                        "first_seen".to_string(),
                        json!(dv.map(|x| x.first_seen).filter(|&t| t > 0).unwrap_or(now)),
                    );
                    m.insert("slots".to_string(), json!({}));
                    m
                });

            let old_ip = entry.get("ip").and_then(|v| v.as_str()).unwrap_or("");
            let ip = dv
                .map(|x| x.ip.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(old_ip)
                .to_string();
            let old_name = entry.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let name = names
                .get(&mac)
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| dv.map(|x| x.host.as_str()).filter(|s| !s.is_empty()))
                .unwrap_or(old_name)
                .to_string();
            let old_vendor = entry.get("vendor").and_then(|v| v.as_str()).unwrap_or("");
            let vendor = dv
                .map(|x| x.vendor.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(old_vendor)
                .to_string();

            if ip != old_ip || name != old_name || vendor != old_vendor {
                changed = true;
            }
            entry.insert("mac".to_string(), json!(mac));
            entry.insert("ip".to_string(), json!(ip));
            entry.insert("name".to_string(), json!(name));
            entry.insert("vendor".to_string(), json!(vendor));

            let owns_ip = if ip.is_empty() {
                true
            } else {
                live_ip_owner
                    .get(&ip)
                    .map(|owner| owner == &mac)
                    .unwrap_or(true)
            };

            let live_bps_for_ip = if live_fresh && !ip.is_empty() {
                live.bps
                    .get(&ip)
                    .and_then(|m| m.0.as_ref())
                    .map(|b| {
                        b.du.saturating_add(b.dd)
                            .saturating_add(b.pu)
                            .saturating_add(b.pd)
                    })
                    .unwrap_or(0)
            } else {
                0
            };

            let (eff_bps, eff_h_delta) = if owns_ip && !ip.is_empty() {
                let h_bytes: u64 = cur_hb_dev
                    .and_then(|m| m.get(&ip))
                    .map(|arr| {
                        arr[0]
                            .saturating_add(arr[1])
                            .saturating_add(arr[2])
                            .saturating_add(arr[3])
                    })
                    .unwrap_or(0);
                let same_hb_key = entry
                    .get("last_hb_key")
                    .and_then(|v| v.as_str())
                    == Some(cur_hkey.as_str());
                let prev_hb_bytes = val_u64(entry.get("last_hb_bytes"));
                let h_delta = if same_hb_key {
                    h_bytes.saturating_sub(prev_hb_bytes)
                } else {
                    h_bytes
                };
                if h_bytes > 0 || !same_hb_key {
                    entry.insert("last_hb_key".to_string(), json!(cur_hkey));
                    entry.insert("last_hb_bytes".to_string(), json!(h_bytes));
                }
                (live_bps_for_ip, h_delta)
            } else {
                (0, 0)
            };

            let raw_online = dv.map(|x| x.online).unwrap_or(false);
            let raw_neigh_stale = dv.map(|x| x.neigh_stale).unwrap_or(false);
            let seen_now = raw_online
                || (is_cold_init && raw_neigh_stale)
                || eff_bps > 0
                || eff_h_delta > 0;
            let active_traffic = eff_bps.saturating_mul(live_dt) > 1024
                || eff_bps > 1024
                || eff_h_delta > 1024;
            let was_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            if !seen_now
                && was_online
                && owns_ip
                && now.saturating_sub(val_u64(entry.get("last_seen"))) >= PRESENCE_OFFLINE_GRACE_SEC
                && is_valid_ipv4_str(&ip)
                && !cand_seen.contains(&ip)
                && probe_candidates.len() < PRESENCE_MAX_L2_PROBES
            {
                cand_seen.insert(ip.clone());
                probe_candidates.push(ip.clone());
            }

            evals.push(PresenceEval {
                mac,
                ip,
                name,
                vendor,
                has_dv: dv.is_some(),
                owns_ip,
                seen_now,
                active_traffic,
                was_online,
                entry,
            });
        }

        let l2_alive = if !probe_candidates.is_empty() {
            self.probe_l2_batch(&probe_candidates)
        } else {
            HashSet::new()
        };

        // Pass 2: apply state transitions using live + L2 probe verdicts.
        for ev in evals {
            let PresenceEval {
                mac,
                ip,
                name,
                vendor,
                has_dv,
                owns_ip,
                seen_now,
                active_traffic,
                was_online,
                mut entry,
            } = ev;
            let mut slots = entry
                .remove("slots")
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();

            if !ip.is_empty() && !owns_ip {
                // Another MAC is currently the authoritative `live_ip_owner` of `ip`
                // (e.g., recreated Docker/VM container). Silently demote this superseded
                // MAC without appending a fake "offline" transition event.
                if was_online
                    || val_u64(entry.get("miss_count")) != 0
                    || val_u64(entry.get("online_since")) != 0
                {
                    entry.insert("online".to_string(), json!(false));
                    entry.insert("miss_count".to_string(), json!(0));
                    entry.insert("online_since".to_string(), json!(0));
                    changed = true;
                }
            } else if seen_now {
                entry.insert("miss_count".to_string(), json!(0));
                if !was_online {
                    let off_ts = val_u64(entry.get("offline_since"));
                    let off_dur = if off_ts > 0 && now > off_ts {
                        now - off_ts
                    } else {
                        0
                    };
                    entry.insert("online".to_string(), json!(true));
                    entry.insert("online_since".to_string(), json!(now));
                    entry.insert("offline_since".to_string(), json!(0));
                    changed = true;
                    if !is_cold_init {
                        events.insert(
                            0,
                            json!({
                                "ts": now,
                                "kind": "online",
                                "mac": mac,
                                "ip": ip,
                                "name": name,
                                "vendor": vendor,
                                "duration_s": off_dur,
                                "inferred": false,
                            }),
                        );
                    }
                } else {
                    if val_u64(entry.get("online_since")) == 0 {
                        entry.insert("online_since".to_string(), json!(now));
                    }
                    entry.insert("offline_since".to_string(), json!(0));
                }
                entry.insert("last_seen".to_string(), json!(now));
                let want_val = if active_traffic { 2u64 } else { 1u64 };
                if want_val > val_u64(slots.get(&cur_slot_key)) {
                    slots.insert(cur_slot_key.clone(), json!(want_val));
                    changed = true;
                }
            } else if was_online {
                let ls = val_u64(entry.get("last_seen"));
                if now.saturating_sub(ls) >= PRESENCE_OFFLINE_GRACE_SEC {
                    let can_probe = owns_ip && is_valid_ipv4_str(&ip);
                    if can_probe && l2_alive.contains(&ip) {
                        entry.insert("last_seen".to_string(), json!(now));
                        entry.insert("miss_count".to_string(), json!(0));
                        entry.insert("online".to_string(), json!(true));
                        entry.insert("offline_since".to_string(), json!(0));
                        if val_u64(slots.get(&cur_slot_key)) < 1 {
                            slots.insert(cur_slot_key.clone(), json!(1));
                            changed = true;
                        }
                    } else if !can_probe || cand_seen.contains(&ip) {
                        let misses = val_u64(entry.get("miss_count")) + 1;
                        if misses >= PRESENCE_OFFLINE_MISS_LIMIT {
                            let ev_ts = if ls > 0 { ls } else { now };
                            let os_ts = val_u64(entry.get("online_since"));
                            let dur = if os_ts > 0 && ev_ts > os_ts {
                                ev_ts - os_ts
                            } else {
                                0
                            };
                            entry.insert("online".to_string(), json!(false));
                            entry.insert("online_since".to_string(), json!(0));
                            entry.insert("offline_since".to_string(), json!(ev_ts));
                            entry.insert("miss_count".to_string(), json!(0));
                            changed = true;
                            events.insert(
                                0,
                                json!({
                                    "ts": ev_ts,
                                    "kind": "offline",
                                    "mac": mac,
                                    "ip": ip,
                                    "name": name,
                                    "vendor": vendor,
                                    "duration_s": dur,
                                    "inferred": false,
                                }),
                            );
                        } else {
                            entry.insert("miss_count".to_string(), json!(misses));
                        }
                    }
                } else {
                    entry.insert("miss_count".to_string(), json!(0));
                }
            } else {
                entry.insert("miss_count".to_string(), json!(0));
            }

            let old_slot_keys: Vec<String> = slots
                .keys()
                .filter(|k| k.parse::<u64>().unwrap_or(0) < slot_cutoff)
                .cloned()
                .collect();
            if !old_slot_keys.is_empty() {
                for k in old_slot_keys {
                    slots.remove(&k);
                }
                changed = true;
            }

            let is_now_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let last_seen = val_u64(entry.get("last_seen"));
            if !has_dv
                && !is_now_online
                && slots.is_empty()
                && now.saturating_sub(last_seen) > prune_dev_age
            {
                changed = true;
                continue;
            }
            entry.insert("slots".to_string(), Value::Object(slots));
            devs_map.insert(mac, Value::Object(entry));
        }

        if events.len() > PRESENCE_MAX_EVENTS {
            events.truncate(PRESENCE_MAX_EVENTS);
        }

        let was_dirty = doc.get("dirty").and_then(|v| v.as_bool()).unwrap_or(false);
        let dirty = was_dirty || changed;
        let last_flush = val_u64(doc.get("last_flush"));

        doc.insert("devs".to_string(), Value::Object(devs_map));
        doc.insert("events".to_string(), Value::Array(events));
        doc.insert("last_sample".to_string(), json!(now));
        doc.insert("dirty".to_string(), json!(dirty));

        // 900s dirty-gated flash checkpoint (or forced on graceful shutdown)
        if dirty && (force_checkpoint || now.saturating_sub(last_flush) >= FLASH_CHECKPOINT_SEC) {
            doc.insert("last_flush".to_string(), json!(now));
            doc.insert("dirty".to_string(), json!(false));
            if write_json_atomic(&persist_path, &Value::Object(doc.clone()), 0o644).is_err() {
                doc.insert("dirty".to_string(), json!(true));
                doc.insert("last_flush".to_string(), json!(last_flush));
            }
        }
        let _ = write_json_atomic(&tmp_path, &Value::Object(doc), 0o644);
        self.cache.invalidate(&tmp_path);
    }

    // =========================================================================
    // 4. tick — 55s periodic maintenance (NEVER runs fw4 reload / dnsmasq restart)
    // =========================================================================
    pub(crate) async fn rpc_tick(&self) -> Value {
        if let Err(msg) = self.ensure_writable("tick") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let tick_cfg = read_json_object_fresh(&self.state_path("tick.json"));
        if tick_cfg.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
            return json!({ "success": true, "running": true, "skipped": true });
        }

        let now = now_unix_secs();

        // 4a. Expire timed bans & evaluate active curfew schedules (never runs fw4 reload)
        let exp = self.rpc_expire().await;
        let sc = self.rpc_schedeval().await;

        // 4b. Auto-resume paused domain adblock when paused_until has elapsed (SIGHUP only)
        let feat = self.load_features();
        let mut adblock_resumed = false;
        if self.feature_enabled(&feat, "adblock") {
            // Read only top-level paused_until via domains.meta.json (or zero-DOM streaming fallback)
            // so normal 55s ticks never parse a multi-MB domains.json DOM into musl heap.
            let (_dom_enabled, pu) = self.read_domain_active_meta();
            if pu > 0 && now >= pu {
                let dom_path = self.state_path("domains.json");
                let mut dom = read_json_object_fresh(&dom_path);
                let live_pu = val_u64(dom.get("paused_until"));
                if live_pu > 0 && now >= live_pu {
                    dom.insert("paused_until".to_string(), json!(0));
                    if write_json_atomic(&dom_path, &Value::Object(dom), 0o644).is_ok() {
                        self.invalidate_path(&dom_path);
                        let _ = self.reconcile_dnsmasq_domains().await;
                        adblock_resumed = true;
                    }
                }
            }
        }

        // 4c. Enforce adaptive memory watermarks & check system alert thresholds
        let (cred, evicted) = self.enforce_adaptive_memory_watermark(now);
        if evicted {
            append_evlog(
                &self.cfg.tmp_dir,
                "warn",
                "scheduler",
                &format!(
                    "zorad rss={}KB exceeded soft limit {}KB (hard={}KB, pressure={})",
                    cred.rss_kb, cred.soft_limit_kb, cred.hard_limit_kb, cred.pressure
                ),
            );
        }
        let alerts_fired = self.sched_check_alerts(now);

        // 4d. Refresh due feeds (at most 1 due feed per tick, never fw4 reload / dnsmasq restart)
        let feed_res = self.rpc_feedrefreshdue().await;

        // 4e. Dirty-gated 900s flash checkpoints for traffic, WAN pulse, presence, login.log (and 1h gz ringlogs)
        self.sched_flush_checkpoints(false).await;

        // 4f. Persist tickstate to tmpfs; only write to flash on meaningful state transitions
        let exp_count = exp
            .get("expired")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let sched_changed = sc
            .get("changed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let tickstate = json!({
            "last": now,
            "ok_at": now,
            "rss_kb": cred.rss_kb,
            "soft_limit_kb": cred.soft_limit_kb,
            "hard_limit_kb": cred.hard_limit_kb,
            "pressure": cred.pressure,
            "alerts_fired": alerts_fired,
        });
        let _ = write_json_atomic(&self.tmp_path("zora-tickstate.json"), &tickstate, 0o644);
        if sched_changed || exp_count > 0 || adblock_resumed {
            let _ = write_json_atomic(&self.state_path("tickstate.json"), &tickstate, 0o644);
        }

        json!({
            "success": true,
            "running": true,
            "expired": exp.get("expired").cloned().unwrap_or_else(|| json!([])),
            "schedule_changed": sched_changed,
            "active": sc.get("active").cloned().unwrap_or_else(|| json!(0)),
            "adblock_resumed": adblock_resumed,
            "alerts_fired": alerts_fired,
            "feed": feed_res.get("feed").cloned().unwrap_or(Value::Null),
            "memory": cred,
        })
    }

    /// Enforce adaptive MemTotal-scaled RSS watermarks on the scheduler path and return
    /// `(credibility, evicted)`. Eviction runs at most once per cooldown window
    /// (120s soft / 60s hard) so normal 61–90 MiB RSS on 2 GB routers has 0 hits and
    /// sustained pressure never spams `evlog` on every tick.
    pub(crate) fn enforce_adaptive_memory_watermark(&self, now_sec: u64) -> (MemoryCredibility, bool) {
        let total_mb = read_meminfo().total_mb;
        let (rss_kb, hwm_kb) = read_proc_self_memory_kb();
        let evicted = self.enforce_adaptive_memory_watermark_for(rss_kb, total_mb, now_sec);
        let (soft_limit_kb, hard_limit_kb) = adaptive_memory_limits_for_mem_mb(total_mb);
        let stats = self.ebpf.stats();
        let wal_st = self.wal.status();
        let cred = MemoryCredibility {
            rss_kb,
            hwm_kb,
            soft_limit_kb,
            hard_limit_kb,
            pressure: memory_pressure_label_for_limits(rss_kb, soft_limit_kb, hard_limit_kb)
                .to_string(),
            ip_map_entries: stats.ip_map_entries,
            ip_map_capacity: stats.ip_map_capacity,
            dns_events_dropped: stats.dns_events_dropped,
            wal_pending_deltas: wal_st.pending_deltas,
            wal_last_flush_ts: wal_st.last_flush_ts,
            truncated: TelemetryTruncation {
                ip_map: stats.ip_map_truncated || stats.ip_map_entries >= stats.ip_map_capacity,
                dns_ringbuf: stats.dns_events_dropped > 0,
            },
        };
        (cred, evicted)
    }

    /// Deterministic core for adaptive RSS watermark enforcement parameterized by
    /// `(rss_kb, total_mb, now_sec)`. Returns `true` only when cache/WAL trim executed.
    pub(crate) fn enforce_adaptive_memory_watermark_for(
        &self,
        rss_kb: u64,
        total_mb: u64,
        now_sec: u64,
    ) -> bool {
        let (soft_limit_kb, hard_limit_kb) = adaptive_memory_limits_for_mem_mb(total_mb);
        if rss_kb <= soft_limit_kb {
            return false;
        }
        let hard = rss_kb > hard_limit_kb;
        let cooldown = if hard {
            ADAPTIVE_HARD_WATERMARK_COOLDOWN_SEC
        } else {
            ADAPTIVE_SOFT_WATERMARK_COOLDOWN_SEC
        };
        let prev_ts = self.last_watermark_evict_ts.load(Ordering::Acquire);
        if prev_ts > 0 && now_sec.saturating_sub(prev_ts) < cooldown {
            debug!(
                rss_kb,
                soft_limit_kb,
                hard_limit_kb,
                hard,
                cooldown_secs = cooldown,
                "adaptive memory watermark eviction skipped within cooldown"
            );
            return false;
        }
        self.last_watermark_evict_ts
            .store(now_sec.max(1), Ordering::Release);

        let flushed = self.flush_wal_sync(if hard {
            "memory_hard_watermark"
        } else {
            "memory_soft_watermark"
        });
        self.cache.clear();
        self.snapshots.clear();
        self.honk.clear_pool();
        {
            let mut g = self.stun_cache.lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        {
            let mut g = self.update_cache.lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        if hard {
            let mut g = self
                .blocked_domains_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            g.stat_key = None;
            g.snapshot = Arc::new(BlockedDomainsSnapshot::default());
            {
                let mut ring = self
                    .snapshot_ring
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                crate::timeslice::resize_snapshot_ring(
                    &mut ring,
                    crate::timeslice::SNAPSHOT_RING_CAP,
                );
            }
        }
        warn!(
            rss_kb,
            soft_limit_kb,
            hard_limit_kb,
            hard,
            flushed,
            "adaptive memory watermark exceeded; flushed WAL and cleared read caches"
        );
        true
    }

    fn sched_check_alerts(&self, now: u64) -> usize {
        let cfg: AlertCfg =
            read_json_typed(&self.state_path("alert_cfg.json")).unwrap_or_default();
        if cfg.enabled == Some(false) {
            return 0;
        }
        let cooldown = cfg.cooldown_sec.unwrap_or(1800).max(60);
        let state_path = self.tmp_path("zora-alert-state.json");
        let mut st = read_json_object_fresh(&state_path);
        let mut fired = 0usize;

        let mut maybe_alert = |key: &str, msg: String| {
            let last = val_u64(st.get(key));
            if now.saturating_sub(last) >= cooldown {
                append_evlog(&self.cfg.tmp_dir, "warn", "alert", &msg);
                st.insert(key.to_string(), json!(now));
                fired += 1;
            }
        };

        let mem = read_meminfo();
        let mem_th = cfg.mem_pct.unwrap_or(90.0);
        if mem.total_kb > 0 && mem.pct >= mem_th {
            maybe_alert(
                "mem_high",
                format!("system memory usage {:.1}% >= {:.1}%", mem.pct, mem_th),
            );
        }

        let ct_cur = read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_count"))
            .unwrap_or(0);
        let ct_max =
            read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_max")).unwrap_or(0);
        let ct_th = cfg.ct_pct.unwrap_or(85.0);
        if ct_max > 0 {
            let ct_pct = round1((ct_cur as f64) * 100.0 / (ct_max as f64));
            if ct_pct >= ct_th {
                maybe_alert(
                    "ct_high",
                    format!(
                        "conntrack table {:.1}% ({ct_cur}/{ct_max}) >= {:.1}%",
                        ct_pct, ct_th
                    ),
                );
            }
        }

        let temp_th = cfg.temp_c.unwrap_or(80.0);
        if let Some(temp) = read_temp_c() {
            if temp >= temp_th {
                maybe_alert(
                    "temp_high",
                    format!("CPU thermal {:.1}C >= {:.1}C", temp, temp_th),
                );
            }
        }

        if fired > 0 {
            let _ = write_json_atomic(&state_path, &Value::Object(st), 0o644);
        }
        fired
    }

    /// Flush dirty tmpfs datasets (`traffic_history`, `traffic_mins`, `wan_pulse`,
    /// `wan_pulse_mins`, `presence`, `dnshits`, `login.log`) to flash every 900s,
    /// and gzip-compressed ring logs (`dns_log`, `flow_log`) every 3600s (or immediately
    /// when `force == true` on graceful shutdown).
    pub(crate) async fn sched_flush_checkpoints(&self, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let now = now_unix_secs();
        self.flush_dnshits_tmp_if_due(now, true);
        let pairs = [
            ("zora-traffic-hist.json", "traffic_history.json"),
            ("zora-traffic-mins.json", "traffic_mins.json"),
            ("zora-wan-pulse.json", "wan_pulse.json"),
            ("zora-wan-pulse-mins.json", "wan_pulse_mins.json"),
            ("zora-presence.json", "presence.json"),
            ("zora-dnshits.json", "dnshits.json"),
        ];
        for (tmp_name, state_name) in pairs {
            let tmp_p = self.tmp_path(tmp_name);
            let mut doc = read_json_object_fresh(&tmp_p);
            if doc.is_empty() {
                continue;
            }
            let dirty = doc.get("dirty").and_then(|v| v.as_bool()).unwrap_or(false);
            let last_flush = val_u64(doc.get("last_flush"));
            if !dirty || (!force && now.saturating_sub(last_flush) < FLASH_CHECKPOINT_SEC) {
                continue;
            }
            doc.insert("last_flush".to_string(), json!(now));
            doc.insert("dirty".to_string(), json!(false));
            let state_p = self.state_path(state_name);
            if write_json_atomic(&state_p, &Value::Object(doc.clone()), 0o644).is_ok() {
                let _ = write_json_atomic(&tmp_p, &Value::Object(doc), 0o644);
                self.cache.invalidate(&state_p);
            }
        }
        self.flush_login_log_if_due(now, force);
        self.flush_ringlogs_gz_if_due(now, force);
        self.flush_timeslice_archive_if_due(now, force);
        self.update_final_watch(now, &[], force);
        if force {
            let mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            mring.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
            drop(mring);
            self.flush_live_traffic_snapshot();
        }
        self.flush_appstats_and_devapps(now, force);
        self.flush_history_db_async(now, force).await;
    }

    /// Checkpoint `dns_log` and `flow_log` to gzip-compressed `<name>.jsonl.gz` on flash at
    /// most once per `RINGLOG_FLASH_CHECKPOINT_SEC` (3600s), or immediately when `force` is true.
    /// Always a no-op when `self.cfg.read_only` is true.
    pub(crate) fn flush_ringlogs_gz_if_due(&self, now: u64, force: bool) -> (bool, bool) {
        if self.cfg.read_only {
            return (false, false);
        }
        let dns_flushed = {
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            match log.checkpoint_flash_gz_if_due(now, RINGLOG_FLASH_CHECKPOINT_SEC, force) {
                Ok(v) => v,
                Err(e) => {
                    warn!(error = %e, "dns_log gzip flash checkpoint failed");
                    false
                }
            }
        };
        let flow_flushed = {
            let mut log = self.flow_log.lock().unwrap_or_else(|e| e.into_inner());
            match log.checkpoint_flash_gz_if_due(now, RINGLOG_FLASH_CHECKPOINT_SEC, force) {
                Ok(v) => v,
                Err(e) => {
                    warn!(error = %e, "flow_log gzip flash checkpoint failed");
                    false
                }
            }
        };
        (dns_flushed, flow_flushed)
    }

    /// Flush aged 1-minute time-slice frames to daily multi-member gzip archive every 3600s
    /// (leaving [`ARCHIVE_HOT_RAM_FRAMES`] hot in RAM), immediately on safety-valve RAM growth
    /// (`ring.len() > ARCHIVE_HOT_RAM_FRAMES + 60`), or all sealed frames on graceful shutdown
    /// (`force == true`), evicting from RAM only after disk append succeeds.
    fn flush_timeslice_archive_if_due(&self, now: u64, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let pol = read_storage_policy(&self.cfg.state_dir);
        if pol.timeslice_archive_days == 0 {
            return;
        }
        let bsec = crate::state::normalize_timeslice_bucket_sec(pol.timeslice_bucket_sec);
        let hot_keep_frames = (3600 / bsec as usize).max(1);
        let safety_margin = hot_keep_frames;
        let (ring_len, ring_max) = {
            let mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            (mring.len(), mring.max_frames())
        };
        let safety_valve = ring_len > hot_keep_frames + safety_margin
            || (ring_len > hot_keep_frames
                && ring_max <= hot_keep_frames + safety_margin
                && ring_len >= ring_max.saturating_sub(2));
        let last = self.last_timeslice_archive_ts.load(Ordering::Relaxed);
        if !force
            && !safety_valve
            && last > 0
            && now.saturating_sub(last) < TIMESLICE_ARCHIVE_FLUSH_SEC
        {
            return;
        }
        let pol = read_storage_policy_for_mem(&self.cfg.state_dir, read_meminfo().total_mb);
        let bsec = crate::state::normalize_timeslice_bucket_sec(pol.timeslice_bucket_sec);
        let hot_keep_frames = (3600 / bsec as usize).max(1);
        let keep_hot = if force { 0 } else { hot_keep_frames };
        let frames = {
            let mut mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let min_cap = crate::timeslice::effective_minute_ring_cap_for_bucket(
                pol.timeslice_1m_hours as u32,
                pol.timeslice_archive_days as u32,
                bsec,
            );
            if mring.max_frames() < min_cap || mring.bucket_sec() != bsec {
                mring.set_config(min_cap, pol.timeslice_1m_max_flows as usize, bsec);
            }
            mring.peek_archivable(keep_hot)
        };
        let archive_dir = crate::timeslice::archive_dir_for(&self.cfg.state_dir);
        if let Some(last_ts) = frames.last().map(|f| f.ts) {
            match crate::timeslice::flush_archive_frames(
                &archive_dir,
                &frames,
                crate::timeslice::ARCHIVE_MIN_FREE_BYTES,
            ) {
                Ok(flushed) if flushed > 0 => {
                    let mut mring = self
                        .minute_slice_ring
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    mring.evict_through_ts(last_ts);
                    mring.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
                }
                Ok(_) => {}
                Err(e) => {
                    warn!(
                        dir = %archive_dir.display(),
                        error = %e,
                        frames = frames.len(),
                        "timeslice archive flush failed; keeping frames in hot RAM"
                    );
                    self.last_timeslice_archive_ts.store(now, Ordering::Relaxed);
                    return;
                }
            }
        }
        crate::timeslice::prune_archive_dir(&archive_dir, pol.timeslice_archive_days, now);
        self.last_timeslice_archive_ts.store(now, Ordering::Relaxed);
    }

    pub(crate) fn record_app_flow_deltas(&self, now: u64, events: &[FlowDeltaEvent]) {
        if self.cfg.read_only || events.is_empty() {
            return;
        }
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "appid") {
            return;
        }
        let pol = read_storage_policy(&self.cfg.state_dir);
        let app_days = (pol.app_days as usize).max(1);
        let ledger_days = (pol.ledger_days as usize).max(1);
        let hourly_days = self.app_hourly_keep_days(pol.app_days);
        let today = format_local_day(now as i64);
        let (hh, min_key) = format_local_hh_and_min(now as i64);
        let known = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let presence = self.load_presence_lite();
        let mut ip_to_mac = build_ip_to_mac(&known, presence.as_ref());
        for lease in read_dhcp_leases(&self.cfg.leases_path) {
            if !lease.ip.is_empty() {
                if let Some(nm) = normalize_mac(&lease.mac) {
                    ip_to_mac.entry(lease.ip).or_insert(nm);
                }
            }
        }
        if let Some(kmap) = known.as_object() {
            for (mac, entry) in kmap {
                if let (Some(nm), Some(lip)) = (
                    normalize_mac(mac),
                    entry.get("last_ip").and_then(Value::as_str),
                ) {
                    if !lip.is_empty() {
                        ip_to_mac.entry(lip.to_string()).or_insert(nm);
                    }
                }
            }
        }

        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        let dests_tmp = self.tmp_path("zora-app-dests.json");
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let mut invalidate_appstats_tmp = false;
        let mut invalidate_appstats_ckpt = false;
        let mut legacy_dev_removed = false;

        let ledger_events: Vec<LedgerEvent> = events
            .iter()
            .map(|ev| LedgerEvent {
                dev_ip: ev.dev_ip.clone(),
                app: ev.app.clone(),
                up: ev.up,
                dn: ev.dn,
                is_proxy: ev.is_proxy,
                outbound: ev.outbound.clone(),
                node: ev.node.clone(),
                domain: ev.domain.clone(),
            })
            .collect();

        {
            let mut reg = appstats_registry()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = reg.entry(reg_key).or_default();

            let migrated = st.sync_ledger_from_disk(
                &appstats_tmp,
                &appstats_ckpt,
                &devapps_tmp,
                &devapps_ckpt,
                &today,
            );
            let mut changed = migrated;
            if st.ledger.day != today {
                st.ledger.day = today.to_string();
                changed = true;
            }
            let rec = st.ledger.record_batch(
                now,
                &today,
                &hh,
                &min_key,
                &ledger_events,
                &ip_to_mac,
                DEVAPPS_MIN_ACTIVE_BYTES,
            );
            let retention = st.ledger.apply_retention(
                &today,
                app_days,
                ledger_days,
                hourly_days,
                APPSTATS_PH_CAP,
                APPSTATS_PH_KEEP,
                APPSTATS_PDAY_H_CAP,
                APPSTATS_PDAY_H_KEEP,
            );
            if rec || changed || retention {
                st.ledger_dirty = true;
                st.ledger_ckpt_dirty = true;
            }
            let app_tmp_due = st.ledger_dirty
                && (st.ledger_tmp_save_ts == 0
                    || now.saturating_sub(st.ledger_tmp_save_ts) >= APPSTATS_TMP_FLUSH_SEC
                    || now < st.ledger_tmp_save_ts);
            let migration_ckpt = migrated;
            if app_tmp_due || migration_ckpt {
                if let Ok(val) = serde_json::to_value(&st.ledger) {
                    let tmp_ok = (app_tmp_due || migration_ckpt)
                        && write_json_atomic(&appstats_tmp, &val, 0o644).is_ok();
                    if tmp_ok {
                        st.ledger_tmp_save_ts = now;
                        st.ledger_dirty = false;
                        invalidate_appstats_tmp = true;
                    }
                    if migration_ckpt && write_json_atomic(&appstats_ckpt, &val, 0o644).is_ok() {
                        st.ledger_last_ckpt_ts = now;
                        st.ledger_ckpt_dirty = false;
                        invalidate_appstats_ckpt = true;
                        if !tmp_ok {
                            let _ = fs::remove_file(&appstats_tmp);
                            invalidate_appstats_tmp = true;
                        }
                        // Unified v2 is durable in flash; retire legacy devapps split file.
                        let _ = fs::remove_file(&devapps_tmp);
                        let _ = fs::remove_file(&devapps_ckpt);
                        legacy_dev_removed = true;
                    }
                }
            }
            st.ledger_key = LedgerDiskKey {
                app_tmp: file_stat_key(&appstats_tmp),
                app_ckpt: file_stat_key(&appstats_ckpt),
                dev_tmp: file_stat_key(&devapps_tmp),
                dev_ckpt: file_stat_key(&devapps_ckpt),
            };

            st.sync_dests_from_disk(&dests_tmp);
            let (dest_rec, dest_rolled) = st.dests.record_batch(now, &today, events);
            if dest_rec {
                st.dests_dirty = true;
            }
            let dest_due = st.dests_dirty
                && (dest_rolled
                    || st.dests_tmp_save_ts == 0
                    || now.saturating_sub(st.dests_tmp_save_ts) >= APPSTATS_TMP_FLUSH_SEC
                    || now < st.dests_tmp_save_ts);
            if dest_due {
                if let Ok(val) = serde_json::to_value(&st.dests) {
                    if write_json_atomic(&dests_tmp, &val, 0o644).is_ok() {
                        st.dests_key = file_stat_key(&dests_tmp);
                        st.dests_tmp_save_ts = now;
                        st.dests_dirty = false;
                    }
                }
            }
        }

        if invalidate_appstats_tmp {
            self.invalidate_path(&appstats_tmp);
        }
        if invalidate_appstats_ckpt {
            self.invalidate_path(&appstats_ckpt);
        }
        if legacy_dev_removed {
            self.invalidate_path(&devapps_tmp);
            self.invalidate_path(&devapps_ckpt);
        }
    }

    /// Shared mutation path for ledger-mutating RPCs. Holds the scheduler's
    /// `appstats_registry()` lock, preserves buffered RAM deltas, applies the mutation to a
    /// cloned in-memory ledger, writes both durable state and tmpfs atomically (`0o644`),
    /// retires legacy split files, and refreshes `ledger_key`.
    pub(crate) fn mutate_app_ledger<R>(
        &self,
        fallback_day: &str,
        mutate: impl FnOnce(&mut AppLedgerDoc) -> Result<(R, bool), String>,
    ) -> Result<R, String> {
        if self.cfg.read_only {
            return Err("read-only mode".to_string());
        }
        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let mut reg = appstats_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let st = reg.entry(reg_key).or_default();
        let migrated = st.sync_ledger_from_disk(
            &appstats_tmp,
            &appstats_ckpt,
            &devapps_tmp,
            &devapps_ckpt,
            fallback_day,
        );
        let mut next = st.ledger.clone();
        let (out, want_persist) = mutate(&mut next)?;
        let persist = want_persist || migrated;
        if !persist {
            st.ledger = next;
            st.ledger_key = LedgerDiskKey {
                app_tmp: file_stat_key(&appstats_tmp),
                app_ckpt: file_stat_key(&appstats_ckpt),
                dev_tmp: file_stat_key(&devapps_tmp),
                dev_ckpt: file_stat_key(&devapps_ckpt),
            };
            return Ok(out);
        }
        let val = serde_json::to_value(&next)
            .map_err(|e| format!("serialize appstats: {e}"))?;
        write_json_atomic(&appstats_ckpt, &val, 0o644)
            .map_err(|e| format!("cannot save appstats: {e}"))?;
        if write_json_atomic(&appstats_tmp, &val, 0o644).is_err() {
            let _ = fs::remove_file(&appstats_tmp);
        }
        let _ = fs::remove_file(&devapps_tmp);
        let _ = fs::remove_file(&devapps_ckpt);
        self.invalidate_path(&appstats_ckpt);
        self.invalidate_path(&appstats_tmp);
        self.invalidate_path(&devapps_tmp);
        self.invalidate_path(&devapps_ckpt);
        let now = now_unix_secs();
        st.ledger = next;
        st.ledger_loaded = true;
        st.ledger_dirty = false;
        st.ledger_ckpt_dirty = false;
        st.ledger_tmp_save_ts = now;
        st.ledger_last_ckpt_ts = now;
        st.ledger_key = LedgerDiskKey {
            app_tmp: file_stat_key(&appstats_tmp),
            app_ckpt: file_stat_key(&appstats_ckpt),
            dev_tmp: file_stat_key(&devapps_tmp),
            dev_ckpt: file_stat_key(&devapps_ckpt),
        };
        Ok(out)
    }

    pub(crate) fn flush_appstats_and_devapps(&self, now: u64, force_ckpt: bool) {
        if self.cfg.read_only {
            return;
        }
        let pol = read_storage_policy(&self.cfg.state_dir);
        let app_days = (pol.app_days as usize).max(1);
        let ledger_days = (pol.ledger_days as usize).max(1);
        let hourly_days = self.app_hourly_keep_days(pol.app_days);
        let today = format_local_day(now as i64);

        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        let dests_tmp = self.tmp_path("zora-app-dests.json");
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let mut invalidate_appstats_tmp = false;
        let mut invalidate_appstats_ckpt = false;
        let mut legacy_dev_removed = false;

        {
            let mut reg = appstats_registry()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = reg.entry(reg_key).or_default();

            let has_ledger_on_disk = file_stat_key(&appstats_tmp).is_some()
                || file_stat_key(&appstats_ckpt).is_some()
                || file_stat_key(&devapps_tmp).is_some()
                || file_stat_key(&devapps_ckpt).is_some();
            if st.ledger_loaded || has_ledger_on_disk {
                let migrated = st.sync_ledger_from_disk(
                    &appstats_tmp,
                    &appstats_ckpt,
                    &devapps_tmp,
                    &devapps_ckpt,
                    &today,
                );
                let day_rolled = st.ledger.day != today && !st.ledger.day.is_empty();
                if st.ledger.day != today {
                    st.ledger.day = today.to_string();
                    if day_rolled {
                        st.ledger_dirty = true;
                        st.ledger_ckpt_dirty = true;
                    }
                }
                let retention = st.ledger.apply_retention(
                    &today,
                    app_days,
                    ledger_days,
                    hourly_days,
                    APPSTATS_PH_CAP,
                    APPSTATS_PH_KEEP,
                    APPSTATS_PDAY_H_CAP,
                    APPSTATS_PDAY_H_KEEP,
                );
                if retention {
                    st.ledger_dirty = true;
                    st.ledger_ckpt_dirty = true;
                }
                let do_ckpt = st.ledger_ckpt_dirty
                    && (force_ckpt
                        || migrated
                        || day_rolled
                        || now.saturating_sub(st.ledger_last_ckpt_ts) >= FLASH_CHECKPOINT_SEC);
                if st.ledger_dirty || do_ckpt {
                    if let Ok(val) = serde_json::to_value(&st.ledger) {
                        let tmp_ok = st.ledger_dirty
                            && write_json_atomic(&appstats_tmp, &val, 0o644).is_ok();
                        if tmp_ok {
                            st.ledger_tmp_save_ts = now;
                            st.ledger_dirty = false;
                            invalidate_appstats_tmp = true;
                        }
                        if do_ckpt && write_json_atomic(&appstats_ckpt, &val, 0o644).is_ok() {
                            st.ledger_last_ckpt_ts = now;
                            st.ledger_ckpt_dirty = false;
                            invalidate_appstats_ckpt = true;
                            if !tmp_ok {
                                let _ = fs::remove_file(&appstats_tmp);
                                invalidate_appstats_tmp = true;
                            }
                            let _ = fs::remove_file(&devapps_tmp);
                            let _ = fs::remove_file(&devapps_ckpt);
                            legacy_dev_removed = true;
                        }
                    }
                }
                st.ledger_key = LedgerDiskKey {
                    app_tmp: file_stat_key(&appstats_tmp),
                    app_ckpt: file_stat_key(&appstats_ckpt),
                    dev_tmp: file_stat_key(&devapps_tmp),
                    dev_ckpt: file_stat_key(&devapps_ckpt),
                };
            }

            if st.dests_loaded && st.dests_dirty {
                if let Ok(val) = serde_json::to_value(&st.dests) {
                    if write_json_atomic(&dests_tmp, &val, 0o644).is_ok() {
                        st.dests_key = file_stat_key(&dests_tmp);
                        st.dests_tmp_save_ts = now;
                        st.dests_dirty = false;
                    }
                }
            }
        }

        if invalidate_appstats_tmp {
            self.invalidate_path(&appstats_tmp);
        }
        if invalidate_appstats_ckpt {
            self.invalidate_path(&appstats_ckpt);
        }
        if legacy_dev_removed {
            self.invalidate_path(&devapps_tmp);
            self.invalidate_path(&devapps_ckpt);
        }
    }

    // =========================================================================
    // 5. feedrefreshdue — refresh at most 1 due feed (zero fw4/dnsmasq restarts)
    // =========================================================================
    pub(crate) async fn rpc_feedrefreshdue(&self) -> Value {
        if let Err(msg) = self.ensure_writable("feedrefreshdue") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let feat = self.load_features();
        if !self.feature_enabled(&feat, "feeds") {
            return json!({ "ok": true, "success": true, "running": true, "feed": Value::Null });
        }

        let now = now_unix_secs();
        let feeds_doc = read_json_object_fresh(&self.state_path("feeds.json"));
        let feeds = feeds_doc
            .get("feeds")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut due_id: Option<String> = None;
        let mut due_name = String::new();
        for fd in feeds {
            let enabled = fd.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
            let interval = val_u64(fd.get("interval"));
            let last = val_u64(fd.get("last"));
            let err_ts = val_u64(fd.get("last_err_ts"));
            let in_backoff = err_ts > 0 && now.saturating_sub(err_ts) < FEED_ERR_BACKOFF_SEC;
            if enabled && interval > 0 && !in_backoff && now.saturating_sub(last) >= interval {
                let fid = fd
                    .get("id")
                    .and_then(|v| {
                        v.as_str()
                            .map(str::to_string)
                            .or_else(|| v.as_u64().map(|n| n.to_string()))
                            .or_else(|| v.as_i64().map(|n| n.to_string()))
                    })
                    .unwrap_or_default();
                if !fid.is_empty() {
                    due_name = fd
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    due_id = Some(fid);
                    break;
                }
            }
        }

        let Some(fid) = due_id else {
            return json!({ "ok": true, "success": true, "running": true, "feed": Value::Null });
        };

        let res = self.rpc_feedrefresh(&json!({ "id": fid })).await;
        let ok = res.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
        json!({
            "ok": true,
            "success": true,
            "running": true,
            "feed": {
                "id": fid,
                "name": due_name,
                "ok": ok,
                "result": res,
            }
        })
    }

    // =========================================================================
    // 6. ouienrich — rate-limited OUI vendor enrichment (max 2 lookups/call)
    // =========================================================================
    pub(crate) async fn rpc_ouienrich(&self) -> Value {
        if let Err(msg) = self.ensure_writable("ouienrich") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let cache_path = self.state_path("oui_cache.json");
        let mut cache = read_json_object_fresh(&cache_path);

        let mut macs: Vec<String> = Vec::new();
        for a in read_arp_entries(&self.cfg.arp_path) {
            macs.push(a.mac);
        }
        for l in read_dhcp_leases(&self.cfg.leases_path) {
            macs.push(l.mac);
        }
        macs.sort();
        macs.dedup();

        let mut seen_prefix = HashSet::new();
        let mut done = 0usize;
        const MAX_LOOKUPS: usize = 2;
        const OUI_TTL_SECS: u64 = 7 * 86400;

        for mac in macs {
            if done >= MAX_LOOKUPS {
                break;
            }
            if is_locally_administered_mac(&mac) || mac.len() < 8 {
                continue;
            }
            let prefix = &mac[..8];
            if !seen_prefix.insert(prefix.to_string()) {
                continue;
            }
            let fresh = cache
                .get(prefix)
                .and_then(|v| v.get("t"))
                .and_then(|v| v.as_u64())
                .map(|t| now.saturating_sub(t) <= OUI_TTL_SECS)
                .unwrap_or(false);
            if fresh {
                continue;
            }

            let encoded = prefix.replace(':', "%3A");
            let url = format!("https://api.macvendors.com/{encoded}");
            if validate_external_url(&url).is_err() {
                continue;
            }
            let vendor = match run_cmd_bounded("curl", &["-fsS", "-m", "5", &url], 7).await {
                Ok((0, out, _)) => {
                    let s = out.trim();
                    if s.is_empty()
                        || s.len() > 128
                        || s.contains("errors")
                        || s.contains("Too Many")
                    {
                        None
                    } else {
                        Some(s.to_string())
                    }
                }
                _ => None,
            };
            cache.insert(
                prefix.to_string(),
                match vendor {
                    Some(v) => json!({ "v": v, "t": now }),
                    None => json!({ "t": now }),
                },
            );
            done += 1;
        }

        if done > 0 {
            let _ = write_json_atomic(&cache_path, &Value::Object(cache), 0o644);
            self.invalidate_path(&cache_path);
        }

        json!({
            "ok": true,
            "success": true,
            "running": true,
            "oui_lookups": done,
        })
    }

    // =========================================================================
    // 7. logevent — auth log append + brute-force tracking (trusted-proxy safe)
    // =========================================================================
    pub(crate) fn rpc_logevent(&self, params: &Value) -> Value {
        self.logevent_inner(params, true)
    }

    pub(crate) fn logevent_inner(&self, params: &Value, allow_private_ban: bool) -> Value {
        if let Err(msg) = self.ensure_writable("logevent") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let epoch = param_i64(params, "epoch")
            .filter(|&v| v > 0)
            .map(|v| v as u64)
            .unwrap_or(now);
        let kind = sanitize_pipe_field(&param_str(params, "kind", ""));
        let result = sanitize_pipe_field(&param_str(params, "result", ""));
        let ip_raw = param_str(params, "ip", "");
        let ip_trimmed = ip_raw.trim();
        let user = sanitize_pipe_field(&param_str(params, "user", ""));
        let detail = sanitize_pipe_field(&param_str(params, "detail", ""));

        if ip_trimmed.is_empty() {
            return json!({ "success": false, "running": true, "error": "ip required" });
        }
        let Some(parsed_ip) = parse_canonical_ip(ip_trimmed) else {
            return json!({ "success": false, "running": true, "error": "invalid ip" });
        };
        let ip = parsed_ip.to_string();

        if let Err(e) = self.sched_append_login_log(epoch, &kind, &result, &ip, &user, &detail) {
            return json!({ "success": false, "running": true, "error": e });
        }

        let level = if result == "failure" { "warn" } else { "info" };
        let msg = if detail.is_empty() {
            format!("{kind} {result} user={user} ip={ip}")
        } else {
            format!("{kind} {result} user={user} ip={ip} ({detail})")
        };
        append_evlog(&self.cfg.tmp_dir, level, "auth", &msg);

        // Brute-force threshold tracking on failures, with strict trusted-proxy exemption.
        // The in-process `logread -f` watcher passes `allow_private_ban = false` so LAN/private
        // clients are logged without risking self-lockout, while trusted proxies are NEVER banned.
        let mut auto_banned = false;
        let mut trusted_proxy_exempt = false;
        let mut failure_count = 0usize;

        if result == "failure" {
            if self.sched_is_trusted_proxy(&ip) {
                trusted_proxy_exempt = true;
            } else if !is_loopback_ip(&ip)
                && (allow_private_ban || !is_private_or_special_ip(&ip))
            {
                let (banned, cnt) = self.sched_track_bruteforce(now, &ip, &kind, &detail);
                auto_banned = banned;
                failure_count = cnt;
            }
        }

        json!({
            "success": true,
            "running": true,
            "auto_banned": auto_banned,
            "trusted_proxy_exempt": trusted_proxy_exempt,
            "failure_count": failure_count,
        })
    }

    pub(crate) async fn handle_logread_event(&self, ev: &ParsedLogEvent) -> Value {
        let res = self.logevent_inner(
            &json!({
                "epoch": now_unix_secs(),
                "kind": ev.kind,
                "result": ev.result,
                "ip": ev.ip,
                "user": ev.user,
                "detail": ev.detail,
            }),
            false,
        );
        if res.get("auto_banned").and_then(Value::as_bool) == Some(true) {
            if let Err(err) = self.reconcile_zora_block().await {
                warn!(ip = %ev.ip, error = %err, "auto-ban nftables sync failed");
            }
        }
        res
    }

    /// Inspect `autodirect.json` and spawn `/usr/sbin/zora-autodirect run` non-blocking once
    /// per day when `enabled == true` and `run_hour` matches the current local hour.
    pub(crate) fn sched_maybe_run_autodirect(&self, now: u64) -> bool {
        self.sched_maybe_run_autodirect_with_bin(now, Path::new(AUTODIRECT_BIN_PATH))
    }

    pub(crate) fn sched_maybe_run_autodirect_with_bin(&self, now: u64, bin_path: &Path) -> bool {
        if self.cfg.read_only || !bin_path.is_file() {
            return false;
        }
        let is_exec = fs::metadata(bin_path)
            .map(|m| (m.permissions().mode() & 0o111) != 0)
            .unwrap_or(false);
        if !is_exec {
            return false;
        }

        let ad_cfg = read_json_object_fresh(&self.state_path("autodirect.json"));
        if ad_cfg.get("enabled").and_then(Value::as_bool) != Some(true) {
            return false;
        }
        let run_hour = ad_cfg
            .get("run_hour")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .filter(|&h| h <= 23)
            .unwrap_or(2) as u32;

        let (y, m, d, now_hour, _) = local_tm(now as i64);
        if now_hour != run_hour {
            return false;
        }

        let today = format!("{y:04}-{m:02}-{d:02}");
        if ad_cfg.get("last_run_day").and_then(Value::as_str) == Some(today.as_str()) {
            return false;
        }
        let lastday_path = self.tmp_path("zora-autodirect-lastday");
        if read_string_bounded(&lastday_path, 64)
            .map(|s| s.trim().to_string())
            .as_deref()
            == Some(today.as_str())
        {
            return false;
        }

        if self
            .autodirect_inflight
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }

        let _ = write_text_atomic(&lastday_path, &format!("{today}\n"), 0o644);
        let bin_owned = bin_path.to_path_buf();
        let inflight = Arc::clone(&self.autodirect_inflight);
        let tmp_dir = self.cfg.tmp_dir.clone();
        tokio::spawn(async move {
            let _guard = AtomicFlagReset(inflight);
            match TokioCommand::new(&bin_owned)
                .arg("run")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .status()
                .await
            {
                Ok(st) if st.success() => {
                    append_evlog(
                        &tmp_dir,
                        "info",
                        "autodirect",
                        "scheduled zora-autodirect run completed",
                    );
                }
                Ok(st) => {
                    warn!(
                        code = ?st.code(),
                        "scheduled zora-autodirect run exited non-zero"
                    );
                }
                Err(err) => {
                    warn!(error = %err, "failed to spawn scheduled zora-autodirect run");
                }
            }
        });
        true
    }

    fn sched_is_trusted_proxy(&self, ip: &str) -> bool {
        let proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        is_trusted_proxy_target(ip, &proxies)
    }

    fn sched_append_login_log(
        &self,
        epoch: u64,
        kind: &str,
        result: &str,
        ip: &str,
        user: &str,
        detail: &str,
    ) -> Result<(), String> {
        if self.cfg.read_only {
            return Err("read-only mode".to_string());
        }
        fs::create_dir_all(&self.cfg.tmp_dir)
            .map_err(|e| format!("cannot create tmp dir: {e}"))?;
        let tmp_log = self.tmp_path("zora-login.log");
        let flash_log = self.state_path("login.log");
        if !tmp_log.exists() && flash_log.is_file() {
            // Hydrate hot tmpfs buffer from flash checkpoint before the first write so
            // zora-login.log is always a superset of recent login history.
            if let Ok(mut existing) = fs::read_to_string(&flash_log) {
                if !existing.is_empty() && !existing.ends_with('\n') {
                    existing.push('\n');
                }
                let _ = write_text_atomic(&tmp_log, &existing, 0o644);
            }
        }
        {
            let mut f = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&tmp_log)
                .map_err(|e| format!("cannot write log: {e}"))?;
            writeln!(f, "{epoch}|{kind}|{result}|{ip}|{user}|{detail}")
                .map_err(|e| format!("cannot write log: {e}"))?;
            let _ = fs::set_permissions(&tmp_log, fs::Permissions::from_mode(0o644));
        }

        let pol = read_storage_policy(&self.cfg.state_dir);
        let max_bytes = (pol.log_max_kb as usize).saturating_mul(1024);
        let trim_trigger = max_bytes.saturating_add(max_bytes / 6);
        let size = fs::metadata(&tmp_log).map(|m| m.len() as usize).unwrap_or(0);
        if size > trim_trigger || size > (LOGIN_LOG_MAX_LINES + 500) * 32 {
            if let Ok(file) = fs::File::open(&tmp_log) {
                let reader = BufReader::new(file);
                let lines: Vec<String> = reader
                    .lines()
                    .map_while(Result::ok)
                    .filter(|l| !l.is_empty())
                    .collect();
                if lines.len() > LOGIN_LOG_MAX_LINES + 500 || size > trim_trigger {
                    let kept = trim_lines_to_limits(lines, LOGIN_LOG_MAX_LINES, max_bytes);
                    let mut out = kept.join("\n");
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    let _ = write_text_atomic(&tmp_log, &out, 0o644);
                }
            }
        }

        let ckpt_path = self.tmp_path("zora-login-ckpt.json");
        let mut ckpt = read_json_object_fresh(&ckpt_path);
        let prev_flush = val_u64(ckpt.get("last_flush"));
        let last_flush = if prev_flush > 0 {
            prev_flush
        } else {
            now_unix_secs()
        };
        ckpt.insert("dirty".to_string(), json!(true));
        ckpt.insert("last_flush".to_string(), json!(last_flush));
        let _ = write_json_atomic(&ckpt_path, &Value::Object(ckpt), 0o644);
        Ok(())
    }

    /// Checkpoint hot tmpfs `zora-login.log` to flash `login.log` when dirty and either
    /// `force == true` (shutdown) or `>= FLASH_CHECKPOINT_SEC` (900s) have elapsed.
    pub(crate) fn flush_login_log_if_due(&self, now: u64, force: bool) -> bool {
        if self.cfg.read_only {
            return false;
        }
        let tmp_log = self.tmp_path("zora-login.log");
        if !tmp_log.is_file() {
            return false;
        }
        let ckpt_path = self.tmp_path("zora-login-ckpt.json");
        let mut ckpt = read_json_object_fresh(&ckpt_path);
        let dirty = ckpt.get("dirty").and_then(|v| v.as_bool()).unwrap_or(false);
        let last_flush = val_u64(ckpt.get("last_flush"));
        if !dirty || (!force && now.saturating_sub(last_flush) < FLASH_CHECKPOINT_SEC) {
            return false;
        }
        let Ok(content) = fs::read_to_string(&tmp_log) else {
            return false;
        };
        if fs::create_dir_all(&self.cfg.state_dir).is_err() {
            return false;
        }
        let flash_log = self.state_path("login.log");
        if write_text_atomic(&flash_log, &content, 0o644).is_err() {
            return false;
        }
        ckpt.insert("dirty".to_string(), json!(false));
        ckpt.insert("last_flush".to_string(), json!(now));
        let _ = write_json_atomic(&ckpt_path, &Value::Object(ckpt), 0o644);
        true
    }

    fn sched_track_bruteforce(&self, now: u64, ip: &str, kind: &str, detail: &str) -> (bool, usize) {
        let cfg: AutoBanCfg =
            read_json_typed(&self.state_path("auto.json")).unwrap_or_default();
        if cfg.enabled == Some(false) {
            return (false, 0);
        }
        let kind_enabled = match kind {
            "ssh_password" => cfg.ssh_password.unwrap_or(true),
            "ssh_user" => cfg.ssh_user.unwrap_or(true),
            "web_auth" => cfg.web_auth.unwrap_or(true),
            _ => true,
        };
        if !kind_enabled {
            return (false, 0);
        }

        let threshold = cfg.threshold.unwrap_or(5).max(1) as usize;
        let window = cfg.window.unwrap_or(600).max(10);
        let ttl = cfg.ttl.unwrap_or(86400);
        let cutoff = now.saturating_sub(window);

        let hit_path = self.tmp_path("zora-hits");
        let mut kept: Vec<(u64, String)> = Vec::new();
        if let Some(raw) = read_string_bounded(&hit_path, 256 * 1024) {
            for line in raw.lines() {
                let mut parts = line.split_whitespace();
                if let (Some(ts_s), Some(h_ip)) = (parts.next(), parts.next()) {
                    if let Ok(ts) = ts_s.parse::<u64>() {
                        if ts >= cutoff {
                            kept.push((ts, h_ip.to_string()));
                        }
                    }
                }
            }
        }
        kept.push((now, ip.to_string()));
        if kept.len() > HIT_BUF_MAX_LINES {
            let drop_n = kept.len() - HIT_BUF_MAX_LINES;
            kept.drain(0..drop_n);
        }

        let count = kept.iter().filter(|(_, h_ip)| same_ip(h_ip, ip)).count();
        if count < threshold {
            let body: String = kept
                .iter()
                .map(|(t, h)| format!("{t} {h}\n"))
                .collect();
            let _ = write_text_atomic(&hit_path, &body, 0o644);
            return (false, count);
        }

        // Re-verify trusted proxy right before committing ban (defense in depth).
        if self.sched_is_trusted_proxy(ip) {
            return (false, 0);
        }

        let ipstate_path = self.state_path("blocked_ips.json");
        let mut ipstate = read_json_object_fresh(&ipstate_path);
        let already_manual = ipstate
            .get(ip)
            .and_then(|v| v.get("source"))
            .and_then(|v| v.as_str())
            == Some("manual");
        if !already_manual {
            let reason = if kind.starts_with("ssh") {
                "ssh"
            } else if kind.starts_with("web") {
                "web"
            } else {
                "auto"
            };
            let note = format!("auto: {count} {kind} failures");
            let mut meta = Map::new();
            meta.insert("since".to_string(), json!(now));
            if ttl > 0 {
                meta.insert("expires".to_string(), json!(now.saturating_add(ttl)));
            }
            meta.insert("source".to_string(), json!("auto"));
            meta.insert("reason".to_string(), json!(reason));
            meta.insert("note".to_string(), json!(note));
            if !detail.is_empty() {
                let ev: String = detail.chars().take(200).collect();
                meta.insert("evidence".to_string(), json!(ev));
            }
            ipstate.insert(ip.to_string(), Value::Object(meta));
            if write_json_atomic(&ipstate_path, &Value::Object(ipstate), 0o644).is_ok() {
                self.invalidate_path(&ipstate_path);
            }
            append_evlog(
                &self.cfg.tmp_dir,
                "warn",
                "autoban",
                &format!("auto-banned {ip} after {count} {kind} failures"),
            );
            let audit_path = self.state_path("block-audit.log");
            if let Ok(mut af) = OpenOptions::new().create(true).append(true).open(&audit_path) {
                let _ = writeln!(af, "{now}\tip_auto_ban\t-\t{ip}\tauto: {count} {kind} failures");
                let _ = fs::set_permissions(&audit_path, fs::Permissions::from_mode(0o644));
            }
        }

        // Clear hits for this IP after auto-ban
        let remaining: String = kept
            .into_iter()
            .filter(|(_, h_ip)| !same_ip(h_ip, ip))
            .map(|(t, h)| format!("{t} {h}\n"))
            .collect();
        let _ = write_text_atomic(&hit_path, &remaining, 0o644);
        (true, count)
    }

    // =========================================================================
    // 8. ensure_dnsmasq — reconcile domain files (0644) + SIGHUP (never restart)
    // =========================================================================
    pub(crate) async fn rpc_ensure_dnsmasq(&self) -> Value {
        if let Err(msg) = self.ensure_writable("ensure_dnsmasq") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let _ = self.reconcile_dnsmasq_domains().await;

        let hosts_path = self.state_path("domainblock.hosts");
        let _ = fs::remove_file(&hosts_path);
        let servers_path = self.state_path("domainblock.servers");
        if !servers_path.exists() {
            let _ = write_text_atomic(&servers_path, "", 0o644);
        } else {
            // Enforce 0o644 so non-root dnsmasq can always read the servers-file.
            let _ = fs::set_permissions(&servers_path, fs::Permissions::from_mode(0o644));
        }

        let servers_s = servers_path.to_string_lossy().to_string();
        let (serversfile_ok, conflict) =
            inspect_uci_dhcp_dnsmasq(&self.cfg.dhcp_uci_path, &servers_s);

        // Only signal host dnsmasq when operating against the real system /etc/config.
        // NEVER run `/etc/init.d/dnsmasq restart` here — SIGHUP reloads cleanly without LAN outage.
        let reloaded = if self.cfg.uci_dir == Path::new("/etc/config") {
            sighup_dnsmasq()
        } else {
            false
        };

        json!({
            "success": true,
            "running": true,
            "restarted": false,
            "reloaded": reloaded,
            "serversfile_configured": serversfile_ok,
            "serversfile_conflict": conflict,
            "servers_file": servers_s,
        })
    }

    // =========================================================================
    // 9. probe — synthetic end-to-end login log probe + clean restoration
    // =========================================================================
    pub(crate) async fn rpc_probe(&self) -> Value {
        if let Err(msg) = self.ensure_writable("probe") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let start = Instant::now();
        let tmp_log = self.tmp_path("zora-login.log");
        let flash_log = self.state_path("login.log");
        let ckpt_path = self.tmp_path("zora-login-ckpt.json");
        let prev_ckpt = read_json_object_fresh(&ckpt_path);
        let prev_dirty = prev_ckpt
            .get("dirty")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let before_src = if tmp_log.exists() {
            &tmp_log
        } else {
            &flash_log
        };
        let before_lines = read_string_bounded(before_src, 2 * 1024 * 1024)
            .map(|s| s.lines().filter(|l| !l.is_empty()).count())
            .unwrap_or(0);

        let now = now_unix_secs();
        let res = self.rpc_logevent(&json!({
            "epoch": now,
            "kind": "web",
            "result": "success",
            "ip": PROBE_SYNTHETIC_IP,
            "user": "probe",
            "detail": "synthetic self-probe",
        }));
        let write_ok = res.get("success").and_then(|v| v.as_bool()).unwrap_or(false);

        let after_raw = read_string_bounded(&tmp_log, 2 * 1024 * 1024).unwrap_or_default();
        let after_lines: Vec<&str> = after_raw.lines().filter(|l| !l.is_empty()).collect();
        let found = write_ok
            && after_lines.len() > before_lines
            && after_lines.iter().any(|l| l.contains(PROBE_SYNTHETIC_IP));

        let mut cleaned = false;
        if found {
            let kept: Vec<&str> = after_lines
                .into_iter()
                .filter(|l| !l.contains(PROBE_SYNTHETIC_IP))
                .collect();
            let mut restored = kept.join("\n");
            if !restored.is_empty() {
                restored.push('\n');
            }
            cleaned = write_text_atomic(&tmp_log, &restored, 0o644).is_ok();
            if cleaned && !prev_dirty {
                let mut ckpt = read_json_object_fresh(&ckpt_path);
                ckpt.insert("dirty".to_string(), json!(false));
                let _ = write_json_atomic(&ckpt_path, &Value::Object(ckpt), 0o644);
            }
        }

        json!({
            "success": true,
            "running": true,
            "ok": found,
            "ip": PROBE_SYNTHETIC_IP,
            "elapsed_ms": start.elapsed().as_millis() as u64,
            "cleaned": cleaned,
        })
    }

    // =========================================================================
    // 10. exportfile — permanently disabled for security (use exportconfig)
    // =========================================================================
    pub(crate) fn rpc_exportfile(&self) -> Value {
        json!({
            "success": false,
            "running": true,
            "error": "exportfile is disabled for security; use exportconfig over authenticated ubus",
        })
    }
}

/// Spawn a supervised `logread -f` child process that feeds LuCI/Dropbear/OpenSSH
/// auth events into `ZoraDispatcher::handle_logread_event`.
fn spawn_logread_watcher(
    dispatcher: Arc<ZoraDispatcher>,
    shutdown: watch::Receiver<bool>,
) -> JoinHandle<()> {
    spawn_logread_watcher_with_cmd(
        dispatcher,
        shutdown,
        "logread".to_string(),
        vec!["-f".to_string()],
    )
}

fn spawn_logread_watcher_with_cmd(
    dispatcher: Arc<ZoraDispatcher>,
    mut shutdown: watch::Receiver<bool>,
    program: String,
    args: Vec<String>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let alive_flag = Arc::clone(&dispatcher.logread_alive);
        alive_flag.store(false, Ordering::Release);
        let _exit_guard = AtomicFlagReset(Arc::clone(&alive_flag));

        loop {
            if *shutdown.borrow() {
                break;
            }

            let mut child = match TokioCommand::new(&program)
                .args(&args)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn()
            {
                Ok(c) => c,
                Err(err) => {
                    alive_flag.store(false, Ordering::Release);
                    debug!(program = %program, error = %err, "logread watcher spawn failed; retrying in 3s");
                    tokio::select! {
                        biased;
                        res = shutdown.changed() => {
                            if res.is_err() || *shutdown.borrow() {
                                break;
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_secs(LOGREAD_RESPAWN_BACKOFF_SECS)) => {}
                    }
                    continue;
                }
            };

            let Some(stdout) = child.stdout.take() else {
                let _ = child.start_kill();
                let _ = timeout(Duration::from_millis(50), child.wait()).await;
                alive_flag.store(false, Ordering::Release);
                continue;
            };

            alive_flag.store(true, Ordering::Release);
            let mut lines = TokioBufReader::new(stdout).lines();
            let mut stopping = false;

            loop {
                tokio::select! {
                    biased;
                    res = shutdown.changed() => {
                        if res.is_err() || *shutdown.borrow() {
                            stopping = true;
                            break;
                        }
                    }
                    line_res = lines.next_line() => {
                        match line_res {
                            Ok(Some(line)) => {
                                if let Some(ev) = parse_logread_line(&line) {
                                    let _ = dispatcher.handle_logread_event(&ev).await;
                                } else if let Some(dq) = parse_dnsmasq_query_line(&line) {
                                    dispatcher.handle_dnsmasq_query(&dq);
                                }
                            }
                            Ok(None) => {
                                break;
                            }
                            Err(err) => {
                                debug!(error = %err, "logread stdout read error");
                                break;
                            }
                        }
                    }
                }
            }

            alive_flag.store(false, Ordering::Release);
            let _ = child.start_kill();
            let _ = timeout(Duration::from_millis(50), child.wait()).await;

            if stopping || *shutdown.borrow() {
                break;
            }

            tokio::select! {
                biased;
                res = shutdown.changed() => {
                    if res.is_err() || *shutdown.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(LOGREAD_RESPAWN_BACKOFF_SECS)) => {}
            }
        }

        debug!("logread watcher stopped cleanly");
    })
}

/// Spawn the in-process Tokio background scheduler loop for `zorad`.
///
/// - When `dispatcher.cfg.read_only` is `true` (`--read-only` shadow mode), stays 100% passive
///   and never writes timer artifacts, WAL files, or competes with v3 `zora-watch`, exiting
///   immediately on `shutdown` with zero filesystem writes.
/// - When writable, runs boot-time `sync` + `schedeval`, a supervised `logread -f` brute-force
///   watcher, 1s base ticker that runs `honkpoll` every 1s while a 1s live viewer is
///   active and every 2s when idle, 10s (`qosrefresh`), 15s (`wanpulsesample` + presence),
///   55s (`tick` + scheduled `zora-autodirect run`), and startup+6h (`wallpaperrefresh`),
///   stopping cleanly in < 100ms on `shutdown` and running the final zero-loss WAL + dirty state
///   checkpoint.
pub fn spawn_background_schedulers(
    dispatcher: Arc<ZoraDispatcher>,
    mut shutdown: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        if dispatcher.cfg.read_only {
            dispatcher.scheduler_running.store(false, Ordering::Release);
            dispatcher.logread_alive.store(false, Ordering::Release);
            info!("background schedulers passive in --read-only shadow mode");
            if !*shutdown.borrow() {
                loop {
                    if shutdown.changed().await.is_err() || *shutdown.borrow() {
                        break;
                    }
                }
            }
            debug!("readonly scheduler shutdown complete");
            return;
        }

        info!("starting in-process Tokio background schedulers (1s base / 2s idle honkpoll + 10s/15s/55s/6h + logread)");
        dispatcher.scheduler_running.store(true, Ordering::Release);
        let _sched_guard = AtomicFlagReset(Arc::clone(&dispatcher.scheduler_running));

        let (boot_handle, logread_handle) = if !*shutdown.borrow() {
            // One-shot boot-time sync + schedeval (never blocks startup or shutdown)
            let boot_disp = Arc::clone(&dispatcher);
            let boot_sd = shutdown.clone();
            let boot_h = tokio::spawn(async move {
                if *boot_sd.borrow() {
                    return;
                }
                let sync_res = boot_disp.rpc_sync().await;
                if sync_res.get("success").and_then(Value::as_bool) != Some(true) {
                    warn!(result = %sync_res, "boot-time sync failed");
                }
                if *boot_sd.borrow() {
                    return;
                }
                let sched_res = boot_disp.rpc_schedeval().await;
                if sched_res.get("success").and_then(Value::as_bool) != Some(true) {
                    warn!(result = %sched_res, "boot-time schedeval failed");
                }
            });

            // Supervised in-process `logread -f` brute-force watcher
            let lr_h = spawn_logread_watcher(Arc::clone(&dispatcher), shutdown.clone());
            (Some(boot_h), Some(lr_h))
        } else {
            (None, None)
        };

        let wp_inflight = Arc::new(AtomicBool::new(false));
        let now_t = TokioInstant::now();
        let mut iv_1s = interval_at(now_t + Duration::from_secs(1), Duration::from_secs(1));
        let mut iv_10s = interval_at(now_t + Duration::from_secs(10), Duration::from_secs(10));
        let mut iv_15s = interval_at(now_t + Duration::from_secs(15), Duration::from_secs(15));
        let mut iv_55s = interval_at(now_t + Duration::from_secs(55), Duration::from_secs(55));
        let mut iv_wp = interval_at(
            now_t + Duration::from_secs(15),
            Duration::from_secs(WALLPAPER_REFRESH_SECS),
        );
        iv_1s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_10s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_15s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_55s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_wp.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut last_poll_ms = dispatcher.mono_ms();

        if !*shutdown.borrow() {
            loop {
                tokio::select! {
                    biased;
                    res = shutdown.changed() => {
                        if res.is_err() || *shutdown.borrow() {
                            break;
                        }
                    }
                    _ = iv_1s.tick() => {
                        let now_ms = dispatcher.mono_ms();
                        let want_1s = dispatcher.is_1s_demand_active_at(now_ms);
                        let threshold_ms = if want_1s { 850 } else { 1850 };
                        if last_poll_ms == 0
                            || now_ms.saturating_sub(last_poll_ms) >= threshold_ms
                        {
                            last_poll_ms = now_ms;
                            let _ = dispatcher.rpc_honkpoll().await;
                        }
                    }
                    _ = iv_10s.tick() => {
                        let _ = dispatcher.rpc_qosrefresh().await;
                    }
                    _ = iv_15s.tick() => {
                        let _ = dispatcher.rpc_wanpulsesample().await;
                        dispatcher.sched_sample_presence(false);
                    }
                    _ = iv_55s.tick() => {
                        let _ = dispatcher.rpc_tick().await;
                        dispatcher.sched_maybe_run_autodirect(now_unix_secs());
                    }
                    _ = iv_wp.tick() => {
                        if wp_inflight
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                            .is_ok()
                        {
                            let d = Arc::clone(&dispatcher);
                            let inflight = Arc::clone(&wp_inflight);
                            tokio::spawn(async move {
                                let _guard = AtomicFlagReset(inflight);
                                let res = d.rpc_wallpaperrefresh(&json!({})).await;
                                if res.get("success").and_then(Value::as_bool) != Some(true) {
                                    warn!(result = %res, "scheduled wallpaperrefresh failed");
                                }
                            });
                        }
                    }
                }
            }
        }

        dispatcher.scheduler_running.store(false, Ordering::Release);
        if let Some(h) = boot_handle {
            h.abort();
        }
        if let Some(mut h) = logread_handle {
            tokio::select! {
                _ = &mut h => {}
                _ = tokio::time::sleep(Duration::from_millis(80)) => {
                    h.abort();
                    warn!("logread watcher aborted after 80ms during shutdown");
                }
            }
        }
        dispatcher.logread_alive.store(false, Ordering::Release);

        // Final zero-loss WAL + dirty flash state checkpoint on graceful shutdown.
        let flushed = dispatcher.flush_wal_sync("shutdown");
        dispatcher.sched_flush_checkpoints(true).await;
        info!(flushed, "background schedulers stopped cleanly");
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use flate2::read::GzDecoder;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicU64;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static SCHED_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = SCHED_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-sched-test-{tag}-{}-{n}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("state")).unwrap();
            fs::create_dir_all(root.join("tmp")).unwrap();
            fs::create_dir_all(root.join("uci")).unwrap();
            Self { root }
        }

        fn state(&self) -> PathBuf {
            self.root.join("state")
        }

        fn tmp(&self) -> PathBuf {
            self.root.join("tmp")
        }

        fn uci(&self) -> PathBuf {
            self.root.join("uci")
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    async fn build_test_dispatcher(dir: &TestDir, read_only: bool) -> Arc<ZoraDispatcher> {
        let state_dir = dir.state();
        let tmp_dir = dir.tmp();
        let uci_dir = dir.uci();

        let geo_cfg = GeoIpConfig {
            cfg_file: state_dir.join("geoip.json"),
            managed_dir: state_dir.join("ipdb"),
            dl_status_file: tmp_dir.join("zora-geoip-dl.json"),
            v4_candidates: vec![],
            v6_candidates: vec![],
            overlay_path: state_dir.clone(),
        };
        let geoip = Arc::new(GeoIpManager::new(geo_cfg));

        let (_tx, rx) = watch::channel(false);
        let ebpf_cfg = EbpfConfig {
            enabled: false,
            ..EbpfConfig::default()
        };
        let ebpf = Arc::new(EbpfRuntime::start(ebpf_cfg, rx).await);

        let cfg = ZoraConfig {
            state_dir: state_dir.clone(),
            tmp_dir: tmp_dir.clone(),
            wal_dir: tmp_dir.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp_dir.join("dhcp.leases"),
            dhcp_uci_path: uci_dir.join("dhcp"),
            arp_path: tmp_dir.join("arp"),
            conntrack_path: tmp_dir.join("nf_conntrack"),
            wg_conf_path: state_dir.join("wg0.conf"),
            wg_sb_conf_path: state_dir.join("wg-config.json"),
            wg_sock_path: tmp_dir.join("wg0.sock"),
            rule_file: tmp_dir.join("90-zora-block.nft"),
            watch_pid_file: tmp_dir.join("zora-watch.pid"),
            daemon_timers_file: tmp_dir.join("zora-daemon.timers"),
            dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
            uci_dir,
            run_nft_selfcheck: false,
            read_only,
        };
        Arc::new(ZoraDispatcher::new(cfg, geoip, ebpf))
    }

    #[tokio::test]
    async fn test_rpc_logevent_bruteforce_threshold_and_trusted_proxy_exemption() {
        let dir = TestDir::new("logevent");
        write_json_atomic(
            &dir.state().join("auto.json"),
            &json!({
                "enabled": true,
                "threshold": 3,
                "window": 600,
                "ttl": 3600,
                "ssh_password": true
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("trusted_proxies.json"),
            &json!({ "198.51.100.10": { "note": "lucky reverse proxy" } }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;

        // 1. Trusted proxy MUST NEVER be auto-banned even past threshold.
        for i in 1..=5 {
            let r = disp.rpc_logevent(&json!({
                "kind": "ssh_password",
                "result": "failure",
                "ip": "198.51.100.10",
                "user": "root",
                "detail": format!("attempt {i}")
            }));
            assert_eq!(r["success"], json!(true));
            assert_eq!(r["trusted_proxy_exempt"], json!(true));
            assert_eq!(r["auto_banned"], json!(false));
        }
        let blocked_after_proxy = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
        assert!(
            !blocked_after_proxy.contains_key("198.51.100.10"),
            "trusted proxy must NEVER be inserted into blocked_ips.json"
        );

        // 2. Untrusted attacker IP reaches threshold=3 and gets auto-banned.
        let r1 = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": "203.0.113.77",
            "user": "admin",
            "detail": "wrong password"
        }));
        assert_eq!(r1["auto_banned"], json!(false));
        assert_eq!(r1["failure_count"], json!(1));

        let r2 = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": "203.0.113.77",
            "user": "admin",
            "detail": "wrong password"
        }));
        assert_eq!(r2["auto_banned"], json!(false));
        assert_eq!(r2["failure_count"], json!(2));

        let r3 = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": "203.0.113.77",
            "user": "admin",
            "detail": "wrong password"
        }));
        assert_eq!(r3["auto_banned"], json!(true));
        assert_eq!(r3["failure_count"], json!(3));

        let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
        let entry = blocked
            .get("203.0.113.77")
            .expect("attacker IP should be auto-banned");
        assert_eq!(entry["source"], json!("auto"));
        assert_eq!(entry["reason"], json!("ssh"));
        assert!(entry["expires"].as_u64().unwrap_or(0) > entry["since"].as_u64().unwrap_or(0));

        // Hot tmpfs zora-login.log and zora-events.log must be written without touching flash login.log yet.
        let tmp_login_raw = fs::read_to_string(dir.tmp().join("zora-login.log")).unwrap();
        assert!(tmp_login_raw.contains("|ssh_password|failure|203.0.113.77|admin|wrong password"));
        assert!(
            !dir.state().join("login.log").exists(),
            "hot login appends must buffer in tmpfs before periodic flash checkpoint"
        );
        // Force checkpoint flushes zora-login.log -> flash login.log.
        disp.sched_flush_checkpoints(true).await;
        let login_raw = fs::read_to_string(dir.state().join("login.log")).unwrap();
        assert!(login_raw.contains("|ssh_password|failure|203.0.113.77|admin|wrong password"));
        let evlog_raw = fs::read_to_string(dir.tmp().join("zora-events.log")).unwrap();
        assert!(evlog_raw.contains("auto-banned 203.0.113.77"));
    }

    #[tokio::test]
    async fn test_rpc_logevent_rejects_in_readonly_mode() {
        let dir = TestDir::new("logevent-ro");
        let disp = build_test_dispatcher(&dir, true).await;
        let r = disp.rpc_logevent(&json!({
            "kind": "ssh",
            "result": "success",
            "ip": "192.168.1.5",
            "user": "root"
        }));
        assert_eq!(r["success"], json!(false));
        assert!(!dir.tmp().join("zora-login.log").exists());
        assert!(!dir.state().join("login.log").exists());
    }

    #[tokio::test]
    async fn test_rpc_probe_end_to_end_and_cleans_synthetic_entry() {
        let dir = TestDir::new("probe");
        let log_path = dir.state().join("login.log");
        write_text_atomic(
            &log_path,
            "1700000000|web|success|192.168.1.9|root|luci session\n",
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let r = disp.rpc_probe().await;
        assert_eq!(r["success"], json!(true));
        assert_eq!(r["ok"], json!(true));
        assert_eq!(r["ip"], json!(PROBE_SYNTHETIC_IP));
        assert_eq!(r["cleaned"], json!(true));

        let after_flash = fs::read_to_string(&log_path).unwrap();
        assert!(
            !after_flash.contains(PROBE_SYNTHETIC_IP),
            "probe must remove synthetic IP from login.log"
        );
        assert!(
            after_flash.contains("192.168.1.9"),
            "probe must preserve existing login.log entries"
        );
        let after_tmp = fs::read_to_string(dir.tmp().join("zora-login.log")).unwrap();
        assert!(
            !after_tmp.contains(PROBE_SYNTHETIC_IP),
            "probe must remove synthetic IP from zora-login.log"
        );
        assert!(
            after_tmp.contains("192.168.1.9"),
            "probe must hydrate and preserve existing entries in zora-login.log"
        );
    }

    #[tokio::test]
    async fn test_rpc_exportfile_disabled_for_security() {
        let dir = TestDir::new("exportfile");
        let disp = build_test_dispatcher(&dir, false).await;
        let r = disp.rpc_exportfile();
        assert_eq!(r["success"], json!(false));
        assert_eq!(r["running"], json!(true));
        assert!(r["error"]
            .as_str()
            .unwrap_or("")
            .contains("exportconfig"));
    }

    #[tokio::test]
    async fn test_rpc_ensure_dnsmasq_permissions_and_conflict_detection() {
        let dir = TestDir::new("dnsmasq");
        // Seed a stale legacy domainblock.hosts to verify cleanup.
        let stale_hosts = dir.state().join("domainblock.hosts");
        write_text_atomic(&stale_hosts, "0.0.0.0 stale.example\n", 0o644).unwrap();
        let dhcp_uci = "config dnsmasq\n\toption serversfile '/etc/other.servers'\n";
        write_text_atomic(&dir.uci().join("dhcp"), dhcp_uci, 0o644).unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let r = disp.rpc_ensure_dnsmasq().await;
        assert_eq!(r["success"], json!(true));
        assert_eq!(r["restarted"], json!(false));
        assert_eq!(r["serversfile_configured"], json!(false));
        assert_eq!(r["serversfile_conflict"], json!("/etc/other.servers"));
        assert!(!stale_hosts.exists(), "stale domainblock.hosts must be removed");

        let servers_mode = fs::metadata(dir.state().join("domainblock.servers"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(servers_mode, 0o644);
    }

    #[tokio::test]
    async fn test_spawn_background_schedulers_readonly_passive_and_fast_shutdown() {
        let dir = TestDir::new("bg-readonly");
        let disp = build_test_dispatcher(&dir, true).await;
        // Seed a dirty eBPF DNS sample so a shutdown WAL flush would have written files to `.wal`.
        disp.ebpf.restore_dns_sample(zora_ebpf::DnsSample {
            ip: "93.184.216.34".to_string(),
            host: "readonly-test.example.com".to_string(),
            cnames: vec![],
            ts: now_unix_secs(),
            ifindex: 2,
        });
        let (tx, rx) = watch::channel(false);

        let handle = spawn_background_schedulers(Arc::clone(&disp), rx);
        tokio::time::sleep(Duration::from_millis(20)).await;

        // Shadow --read-only mode must remain 100% passive (zero tmpfs/state writes).
        assert!(!dir.tmp().join("zora-traffic-live.json").exists());
        assert!(!dir.tmp().join("zora-presence.json").exists());
        assert!(!dir.tmp().join("zora-wan-pulse.json").exists());

        let t0 = Instant::now();
        let _ = tx.send(true);
        timeout(Duration::from_millis(200), handle)
            .await
            .expect("readonly scheduler should exit quickly on shutdown")
            .unwrap();
        assert!(
            t0.elapsed() < Duration::from_millis(100),
            "shutdown took too long: {:?}",
            t0.elapsed()
        );
        // Zero WAL / state / tmpfs writes even on shutdown in --read-only shadow mode.
        let wal_entries = fs::read_dir(dir.tmp().join(".wal"))
            .map(|rd| rd.count())
            .unwrap_or(0);
        assert_eq!(wal_entries, 0, "readonly shutdown must not flush WAL files");
        assert!(!dir.tmp().join("zora-traffic-live.json").exists());
        assert!(!dir.state().join("presence.json").exists());
    }

    #[tokio::test]
    async fn test_spawn_background_schedulers_writable_shutdown_flushes_dirty_checkpoint() {
        let dir = TestDir::new("bg-writable");
        // Seed a dirty tmpfs presence doc to verify graceful shutdown flushes it to flash.
        write_json_atomic(
            &dir.tmp().join("zora-presence.json"),
            &json!({
                "created_ts": 1700000000,
                "last_sample": 1700000015,
                "last_flush": 0,
                "dirty": true,
                "devs": {},
                "events": []
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let (tx, rx) = watch::channel(false);
        let handle = spawn_background_schedulers(Arc::clone(&disp), rx);

        let t0 = Instant::now();
        let _ = tx.send(true);
        timeout(Duration::from_millis(500), handle)
            .await
            .expect("writable scheduler should stop cleanly on shutdown")
            .unwrap();
        assert!(
            t0.elapsed() < Duration::from_millis(500),
            "shutdown took too long: {:?}",
            t0.elapsed()
        );

        let persisted = read_json_object_fresh(&dir.state().join("presence.json"));
        assert_eq!(persisted.get("dirty"), Some(&json!(false)));
        assert!(val_u64(persisted.get("last_flush")) > 0);
    }

    #[tokio::test]
    async fn test_rpc_honkpoll_writes_live_ring_and_syncs_ebpf_dns() {
        let dir = TestDir::new("honkpoll");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=4000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=16000 [ASSURED]\n",
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        disp.ebpf.restore_dns_sample(zora_ebpf::DnsSample {
            ip: "93.184.216.34".to_string(),
            host: "example.com".to_string(),
            cnames: vec![],
            ts: now_unix_secs(),
            ifindex: 2,
        });

        // Cold-start baseline poll
        let r1 = disp.rpc_honkpoll().await;
        assert_eq!(r1["success"], json!(true));
        assert_eq!(r1["ebpf_dns"], json!(1));
        assert!(dir.tmp().join("zora-traffic-live.json").exists());
        assert!(dir.tmp().join("zora-dns-ebpf.json").exists());

        // Advance conntrack bytes and run warm poll
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=6000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=24000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let r2 = disp.rpc_honkpoll().await;
        assert_eq!(r2["success"], json!(true));
        // Authoritative data is in RAM immediately; flush the throttled snapshot to disk.
        assert!(disp.flush_live_traffic_snapshot());
        let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
        let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
        assert_eq!(ring.len(), 1);
        assert_eq!(ring[0]["bdu"], json!(2000));
        assert_eq!(ring[0]["bdd"], json!(8000));
    }

    #[tokio::test]
    async fn test_honkpoll_dedups_seen_4t_and_populates_flow_rates_2s() {
        let dir = TestDir::new("honkpoll-seen4t-rates");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();

        let mk_honk = |id: &str, sport: u16, dst: &str, up: u64, dn: u64, is_direct: bool| {
            HonkConnection {
                id: id.to_string(),
                src_ip: "192.168.1.42".to_string(),
                src_port: sport,
                dst_ip: dst.to_string(),
                dst_port: 443,
                network: "tcp".to_string(),
                domain: String::new(),
                outbound: if is_direct {
                    "direct".to_string()
                } else {
                    "Proxy".to_string()
                },
                node: if is_direct {
                    String::new()
                } else {
                    "HK-01".to_string()
                },
                up,
                dn,
                is_direct,
                is_final: false,
            }
        };

        // Baseline: Flow 1 appears in BOTH Honk (direct) and nf_conntrack; Flow 2 is conntrack-only.
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            concat!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51001 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51001 packets=10 bytes=4000 [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=51002 dport=443 packets=10 bytes=500 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=51002 packets=10 bytes=2000 [ASSURED]\n",
            ),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        // Pre-seed a stale (>10s) entry in flow_rates_2s to verify pruning.
        {
            let mut rates = disp.flow_rates_2s.lock().unwrap();
            rates.insert(
                flow_4tuple_key("192.168.1.99", 12345, "9.9.9.9", 443),
                FlowRate2s {
                    up_bps: 777,
                    dn_bps: 888,
                    ts: t0 - 20,
                },
            );
        }

        let r1 = disp.honkpoll_with_conns(
            t0,
            "honk",
            &[mk_honk("h1", 51001, "93.184.216.34", 1000, 4000, true)],
        );
        assert_eq!(r1["success"], json!(true));

        // Warm poll at t0 + 2 (dt = 2):
        // - Flow 1 (in BOTH Honk and conntrack): +2000 up, +8000 dn -> MUST be counted ONCE!
        // - Flow 2 (conntrack-only):             +1000 up, +4000 dn
        // - Flow 3 (newly sighted Honk proxy):   +600 up,  +1800 dn
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            concat!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51001 dport=443 packets=20 bytes=3000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51001 packets=20 bytes=12000 [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=51002 dport=443 packets=15 bytes=1500 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=51002 packets=15 bytes=6000 [ASSURED]\n",
            ),
            0o644,
        )
        .unwrap();

        let r2 = disp.honkpoll_with_conns(
            t0 + 2,
            "honk",
            &[
                mk_honk("h1", 51001, "93.184.216.34", 3000, 12000, true),
                mk_honk("h3", 51003, "8.8.8.8", 600, 1800, false),
            ],
        );
        assert_eq!(r2["success"], json!(true));

        let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
        let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
        assert_eq!(ring.len(), 1);
        // Direct total = Flow 1 (2000/8000) + Flow 2 (1000/4000) = 3000/12000 (no double-count!)
        assert_eq!(ring[0]["bdu"], json!(3000));
        assert_eq!(ring[0]["bdd"], json!(12000));
        assert_eq!(ring[0]["bpu"], json!(600));
        assert_eq!(ring[0]["bpd"], json!(1800));
        assert_eq!(live["conns"]["192.168.1.42"], json!(3));
        assert_eq!(live["direct_conns"]["192.168.1.42"], json!(2));
        assert_eq!(live["proxy_conns"]["192.168.1.42"], json!(1));

        // Unified 2s per-flow rate table must hold exact dt=2 rates for all 3 flows and prune stale entry.
        let rates = disp.flow_rates_2s.lock().unwrap();
        assert_eq!(rates.len(), 3);
        assert_eq!(
            rates.get(&flow_4tuple_key("192.168.1.42", 51001, "93.184.216.34", 443)),
            Some(&FlowRate2s {
                up_bps: 1000,
                dn_bps: 4000,
                ts: t0 + 2,
            })
        );
        assert_eq!(
            rates.get(&flow_4tuple_key("192.168.1.42", 51002, "1.1.1.1", 443)),
            Some(&FlowRate2s {
                up_bps: 500,
                dn_bps: 2000,
                ts: t0 + 2,
            })
        );
        assert_eq!(
            rates.get(&flow_4tuple_key("192.168.1.42", 51003, "8.8.8.8", 443)),
            Some(&FlowRate2s {
                up_bps: 300,
                dn_bps: 900,
                ts: t0 + 2,
            })
        );
    }

    #[tokio::test]
    async fn test_rpc_logevent_rejects_non_ip_and_exempts_cidr_trusted_proxy() {
        let dir = TestDir::new("logevent-cidr-ip-check");
        write_json_atomic(
            &dir.state().join("auto.json"),
            &json!({
                "enabled": true,
                "threshold": 2,
                "window": 600,
                "ttl": 3600,
                "ssh_password": true
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("trusted_proxies.json"),
            &json!({
                "10.20.30.0/24": true
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;

        // 1. Reject non-IP injection strings cleanly without writing to login.log or blocked_ips.json.
        for bad_ip in [
            "1.2.3.4; id",
            "1.2.3.4|ssh|failure",
            "1.2.3.4\n5.6.7.8",
            "1.2.3.4/24",
            "not-an-ip",
        ] {
            let r = disp.rpc_logevent(&json!({
                "kind": "ssh_password",
                "result": "failure",
                "ip": bad_ip,
                "user": "root"
            }));
            assert_eq!(r["success"], json!(false), "must reject '{bad_ip}'");
            assert_eq!(r["error"], json!("invalid ip"));
        }
        assert!(!dir.tmp().join("zora-login.log").exists());
        assert!(!dir.state().join("login.log").exists());
        assert!(!dir.state().join("blocked_ips.json").exists());

        // 2. IP covered by CIDR trusted proxy (`10.20.30.0/24`) — including IPv4-mapped IPv6 —
        // MUST be canonicalized and exempted from auto-ban past threshold.
        for raw_ip in ["10.20.30.55", " 10.20.30.55 ", "::ffff:10.20.30.55"] {
            let r = disp.rpc_logevent(&json!({
                "kind": "ssh_password",
                "result": "failure",
                "ip": raw_ip,
                "user": "root",
                "detail": "bad pw"
            }));
            assert_eq!(r["success"], json!(true));
            assert_eq!(r["trusted_proxy_exempt"], json!(true));
            assert_eq!(r["auto_banned"], json!(false));
        }
        let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
        assert!(
            !blocked.contains_key("10.20.30.55"),
            "CIDR-covered trusted proxy member must NEVER be auto-banned"
        );
        let login_raw = fs::read_to_string(dir.tmp().join("zora-login.log")).unwrap();
        assert!(!login_raw.contains("::ffff:"));
        assert!(login_raw.contains("|10.20.30.55|root|bad pw"));
        disp.sched_flush_checkpoints(true).await;
        let flash_login_raw = fs::read_to_string(dir.state().join("login.log")).unwrap();
        assert!(!flash_login_raw.contains("::ffff:"));
        assert!(flash_login_raw.contains("|10.20.30.55|root|bad pw"));

        // 3. IP outside `10.20.30.0/24` is NOT exempt and gets auto-banned at threshold=2.
        let o1 = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": "10.20.31.55",
            "user": "root"
        }));
        assert_eq!(o1["auto_banned"], json!(false));
        let o2 = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": "10.20.31.55",
            "user": "root"
        }));
        assert_eq!(o2["auto_banned"], json!(true));
    }

    #[test]
    fn test_parse_logread_line_luci_dropbear_openssh_and_benign() {
        // 1. LuCI failed login (IPv4 & IPv4-mapped IPv6)
        let luci_fail = parse_logread_line(
            "daemon.err uhttpd[1234]: [info] luci: failed login on / for root from 203.0.113.10",
        )
        .expect("LuCI failed login must parse");
        assert_eq!(luci_fail.kind, "web_auth");
        assert_eq!(luci_fail.result, "failure");
        assert_eq!(luci_fail.ip, "203.0.113.10");
        assert_eq!(luci_fail.user, "root");
        assert_eq!(luci_fail.detail, "bad credentials");

        let luci_v4mapped = parse_logread_line(
            "daemon.err uhttpd[1234]: [info] luci: failed login on / for admin from ::ffff:203.0.113.15",
        )
        .expect("LuCI IPv4-mapped IPv6 failed login must parse");
        assert_eq!(luci_v4mapped.ip, "203.0.113.15");
        assert_eq!(luci_v4mapped.user, "admin");

        // 2. LuCI accepted login
        let luci_ok = parse_logread_line(
            "daemon.info uhttpd[1234]: [info] luci: accepted login on / for root from 192.168.1.50",
        )
        .expect("LuCI accepted login must parse");
        assert_eq!(luci_ok.kind, "web");
        assert_eq!(luci_ok.result, "success");
        assert_eq!(luci_ok.ip, "192.168.1.50");
        assert_eq!(luci_ok.user, "root");

        // 3. Dropbear bad password attempt (bare ip:port and angle-bracket <ip:port>)
        let db_bad = parse_logread_line(
            "authpriv.warn dropbear[42]: Bad password attempt for 'root' from 203.0.113.20:54321",
        )
        .expect("Dropbear bad password must parse");
        assert_eq!(db_bad.kind, "ssh_password");
        assert_eq!(db_bad.result, "failure");
        assert_eq!(db_bad.ip, "203.0.113.20");
        assert_eq!(db_bad.user, "root");
        assert_eq!(db_bad.detail, "wrong password");

        let db_max = parse_logread_line(
            "authpriv.info dropbear[42]: Max auth tries reached - user 'admin' from <203.0.113.21:44444>",
        )
        .expect("Dropbear max auth tries must parse");
        assert_eq!(db_max.kind, "ssh_password");
        assert_eq!(db_max.ip, "203.0.113.21");
        assert_eq!(db_max.detail, "too many attempts");

        // 4. Dropbear nonexistent user (with user, without user, IPv6 in <[...]:port> & <v6:port>)
        let db_nouser_named = parse_logread_line(
            "authpriv.warn dropbear[42]: Login attempt for nonexistent user 'test' from 203.0.113.22:33333",
        )
        .expect("Dropbear nonexistent user with name must parse");
        assert_eq!(db_nouser_named.kind, "ssh_user");
        assert_eq!(db_nouser_named.result, "failure");
        assert_eq!(db_nouser_named.ip, "203.0.113.22");
        assert_eq!(db_nouser_named.user, "test");
        assert_eq!(db_nouser_named.detail, "unknown user");

        let db_nouser_v6 = parse_logread_line(
            "authpriv.warn dropbear[42]: Login attempt for nonexistent user from <[2001:db8::9]:44321>",
        )
        .expect("Dropbear nonexistent user IPv6 must parse");
        assert_eq!(db_nouser_v6.kind, "ssh_user");
        assert_eq!(db_nouser_v6.ip, "2001:db8::9");
        assert_eq!(db_nouser_v6.user, "(unknown)");

        let db_v6_unbracketed = parse_logread_line(
            "authpriv.warn dropbear[42]: Bad password attempt for 'root' from <2001:db8::7:443>",
        )
        .expect("Dropbear unbracketed IPv6:port in angle brackets must parse");
        assert_eq!(db_v6_unbracketed.ip, "2001:db8::7");

        // 5. Dropbear auth succeeded & disconnect
        let db_pubkey = parse_logread_line(
            "authpriv.notice dropbear[42]: Pubkey auth succeeded for 'root' with ssh-ed25519 key from 192.168.1.9:51234",
        )
        .expect("Dropbear pubkey auth must parse");
        assert_eq!(db_pubkey.kind, "ssh");
        assert_eq!(db_pubkey.result, "success");
        assert_eq!(db_pubkey.detail, "auth=pubkey");
        assert_eq!(db_pubkey.user, "root");

        let db_exit = parse_logread_line(
            "authpriv.info dropbear[42]: Exit (root) from <192.168.1.9:51234>: Disconnect received",
        )
        .expect("Dropbear Exit must parse");
        assert_eq!(db_exit.kind, "ssh");
        assert_eq!(db_exit.result, "disconnect");
        assert_eq!(db_exit.user, "root");
        assert_eq!(db_exit.ip, "192.168.1.9");

        // 6. OpenSSH failed password (valid user, invalid user, bare IPv6)
        let ossh_fail = parse_logread_line(
            "auth.info sshd[900]: Failed password for root from 203.0.113.30 port 51234 ssh2",
        )
        .expect("OpenSSH failed password must parse");
        assert_eq!(ossh_fail.kind, "ssh_password");
        assert_eq!(ossh_fail.result, "failure");
        assert_eq!(ossh_fail.ip, "203.0.113.30");
        assert_eq!(ossh_fail.user, "root");
        assert_eq!(ossh_fail.detail, "wrong password");

        let ossh_invalid = parse_logread_line(
            "auth.info sshd[900]: Failed password for invalid user guest from 2001:db8::1:2 port 51234 ssh2",
        )
        .expect("OpenSSH failed password for invalid user must parse");
        assert_eq!(ossh_invalid.kind, "ssh_user");
        assert_eq!(ossh_invalid.result, "failure");
        assert_eq!(ossh_invalid.ip, "2001:db8::1:2");
        assert_eq!(ossh_invalid.user, "guest");
        assert_eq!(ossh_invalid.detail, "unknown user");

        let ossh_ok = parse_logread_line(
            "auth.info sshd[900]: Accepted publickey for root from 192.168.1.40 port 55555 ssh2",
        )
        .expect("OpenSSH accepted publickey must parse");
        assert_eq!(ossh_ok.kind, "ssh");
        assert_eq!(ossh_ok.result, "success");
        assert_eq!(ossh_ok.detail, "auth=pubkey");
        assert_eq!(ossh_ok.ip, "192.168.1.40");

        // 7. Benign / normal log lines MUST be ignored (return None)
        for benign in [
            "",
            "daemon.info dnsmasq[100]: query[A] example.com from 192.168.1.50",
            "kern.info kernel: [123.45] br-lan: port 1(eth0) entered forwarding state",
            "daemon.notice netifd: Interface 'wan' is now up",
            "authpriv.info dropbear[42]: Child connection from 203.0.113.99:12345",
        ] {
            assert!(
                parse_logread_line(benign).is_none(),
                "benign line must be ignored: '{benign}'"
            );
        }
    }

    #[tokio::test]
    async fn test_logread_watcher_lifecycle_bruteforce_and_fast_shutdown() {
        let dir = TestDir::new("logread-watch");
        write_json_atomic(
            &dir.state().join("auto.json"),
            &json!({
                "enabled": true,
                "threshold": 2,
                "window": 600,
                "ttl": 3600,
                "ssh_password": true,
                "ssh_user": true,
                "web_auth": true
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("trusted_proxies.json"),
            &json!({ "198.51.100.10": { "note": "lucky reverse proxy" } }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let (tx, rx) = watch::channel(false);

        // Mock `logread -f` emits trusted-proxy failures, private-LAN failures, and public
        // attacker failures, then stays alive until killed on shutdown.
        let mock_cmd = r#"
printf '%s\n' "daemon.err uhttpd[1]: luci: failed login on / for root from 198.51.100.10"
printf '%s\n' "daemon.err uhttpd[1]: luci: failed login on / for root from 198.51.100.10"
printf '%s\n' "daemon.err uhttpd[1]: luci: failed login on / for root from 198.51.100.10"
printf '%s\n' "authpriv.warn dropbear[2]: Bad password attempt for 'root' from 192.168.1.50:40001"
printf '%s\n' "authpriv.warn dropbear[2]: Bad password attempt for 'root' from 192.168.1.50:40002"
printf '%s\n' "authpriv.warn dropbear[2]: Bad password attempt for 'root' from 192.168.1.50:40003"
printf '%s\n' "auth.info sshd[3]: Failed password for root from 203.0.113.88 port 50001 ssh2"
printf '%s\n' "auth.info sshd[3]: Failed password for root from 203.0.113.88 port 50002 ssh2"
exec sleep 60
"#;

        let handle = spawn_logread_watcher_with_cmd(
            Arc::clone(&disp),
            rx,
            "/bin/sh".to_string(),
            vec!["-c".to_string(), mock_cmd.to_string()],
        );

        // Wait until the attacker IP is processed and auto-banned while child stays alive.
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
            if blocked.contains_key("203.0.113.88") && disp.logread_alive() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for mock logread watcher to ban attacker"
            );
            tokio::time::sleep(Duration::from_millis(15)).await;
        }

        assert!(disp.logread_alive(), "logread_alive must be true while child runs");
        let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
        assert!(blocked.contains_key("203.0.113.88"), "public attacker must be auto-banned");
        assert!(
            !blocked.contains_key("198.51.100.10"),
            "trusted proxy must NEVER be auto-banned"
        );
        assert!(
            !blocked.contains_key("192.168.1.50"),
            "private LAN client must NEVER be auto-banned by logread watcher"
        );

        // Clean shutdown must terminate the sleeping child in < 100ms and clear logread_alive.
        let t0 = Instant::now();
        let _ = tx.send(true);
        timeout(Duration::from_millis(200), handle)
            .await
            .expect("logread watcher must exit promptly on shutdown")
            .unwrap();
        assert!(
            t0.elapsed() < Duration::from_millis(100),
            "logread watcher shutdown took too long: {:?}",
            t0.elapsed()
        );
        assert!(!disp.logread_alive(), "logread_alive must be false after shutdown");
    }

    #[tokio::test]
    async fn test_sched_maybe_run_autodirect_schedule_and_inflight_guard() {
        let dir = TestDir::new("autodirect-sched");
        let disp = build_test_dispatcher(&dir, false).await;

        let mock_bin = dir.root.join("mock-zora-autodirect");
        let marker = dir.root.join("autodirect-runs.txt");
        let script = format!(
            "#!/bin/sh\necho \"$1\" >> '{}'\nexit 0\n",
            marker.display()
        );
        write_text_atomic(&mock_bin, &script, 0o755).unwrap();

        let now = now_unix_secs();
        let (_, _, _, cur_hr, _) = local_tm(now as i64);
        let other_hr = (cur_hr + 1) % 24;

        // 1. Disabled config -> does not spawn
        write_json_atomic(
            &dir.state().join("autodirect.json"),
            &json!({ "enabled": false, "run_hour": cur_hr }),
            0o644,
        )
        .unwrap();
        assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

        // 2. Wrong hour -> does not spawn
        write_json_atomic(
            &dir.state().join("autodirect.json"),
            &json!({ "enabled": true, "run_hour": other_hr }),
            0o644,
        )
        .unwrap();
        assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

        // 3. Matching hour -> spawns once, records lastday, and passes "run"
        write_json_atomic(
            &dir.state().join("autodirect.json"),
            &json!({ "enabled": true, "run_hour": cur_hr }),
            0o644,
        )
        .unwrap();
        assert!(disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

        // 4. Already ran today -> does not re-spawn
        assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

        // Wait for async child task to complete and clear autodirect_inflight
        let deadline = Instant::now() + Duration::from_secs(2);
        while !marker.exists() || disp.autodirect_inflight.load(Ordering::Acquire) {
            assert!(Instant::now() < deadline, "mock autodirect did not finish");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(fs::read_to_string(&marker).unwrap().trim(), "run");

        // 5. In-flight guard prevents overlapping spawns even if lastday is cleared
        let _ = fs::remove_file(dir.tmp().join("zora-autodirect-lastday"));
        disp.autodirect_inflight.store(true, Ordering::Release);
        assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));
        disp.autodirect_inflight.store(false, Ordering::Release);
    }

    #[tokio::test]
    async fn test_presence_ghost_mac_cannot_steal_owner_ip_traffic_or_flap() {
        let dir = TestDir::new("pres-ghost-mac");
        let disp = build_test_dispatcher(&dir, false).await;

        // Align 10m into the current hour so t0, t0+15, t0+30 share one local hour bucket.
        let t0 = (now_unix_secs() / 3600) * 3600 + 600;
        let cur_hkey = format_local_hour(t0 as i64);
        let ghost_mac = "aa:bb:cc:dd:ee:01";
        let real_mac = "aa:bb:cc:dd:ee:02";
        let shared_ip = "192.168.1.50";

        // Only the real MAC is a live kernel neighbor for 192.168.1.50.
        write_text_atomic(
            &dir.tmp().join("arp"),
            &format!(
                "IP address       HW type     Flags       HW address            Mask     Device\n\
                 {shared_ip}     0x1         0x2         {real_mac}     *        br-lan\n"
            ),
            0o644,
        )
        .unwrap();

        // Seed presence state where ghost MAC previously had the same IP and is past grace.
        write_json_atomic(
            &dir.tmp().join("zora-presence.json"),
            &json!({
                "created_ts": t0 - 1000,
                "last_sample": t0 - 20,
                "last_flush": t0 - 20,
                "dirty": false,
                "devs": {
                    ghost_mac: {
                        "mac": ghost_mac,
                        "ip": shared_ip,
                        "name": "GhostDevice",
                        "vendor": "",
                        "online": true,
                        "online_since": t0 - 500,
                        "offline_since": 0,
                        "last_seen": t0 - 100,
                        "miss_count": 0,
                        "first_seen": t0 - 1000,
                        "slots": {}
                    },
                    real_mac: {
                        "mac": real_mac,
                        "ip": shared_ip,
                        "name": "RealDevice",
                        "vendor": "",
                        "online": true,
                        "online_since": t0 - 200,
                        "offline_since": 0,
                        "last_seen": t0 - 15,
                        "miss_count": 0,
                        "first_seen": t0 - 500,
                        "slots": {}
                    }
                },
                "events": []
            }),
            0o644,
        )
        .unwrap();

        // Heavy live traffic + hourly traffic on the shared IP.
        write_json_atomic(
            &dir.tmp().join("zora-traffic-live.json"),
            &json!({
                "ts": t0,
                "dt": 2,
                "bps": {
                    shared_ip: { "du": 2000, "dd": 4000, "pu": 0, "pd": 0 }
                }
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.tmp().join("zora-traffic-hist.json"),
            &json!({
                "hours": {
                    cur_hkey.clone(): {
                        "dev": {
                            shared_ip: [5000, 10000, 0, 0]
                        }
                    }
                }
            }),
            0o644,
        )
        .unwrap();

        // Tick 1 (t0): real MAC gets traffic + h_delta; superseded ghost MAC is silently demoted
        // without emitting a bogus "offline" transition event.
        disp.sched_sample_presence_at(t0, false);
        let doc1 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        let devs1 = doc1["devs"].as_object().unwrap();
        assert_eq!(devs1[real_mac]["online"], json!(true));
        assert_eq!(devs1[real_mac]["last_seen"], json!(t0));
        assert_eq!(devs1[real_mac]["last_hb_key"], json!(cur_hkey));
        assert_eq!(devs1[real_mac]["last_hb_bytes"], json!(15000));
        assert_eq!(devs1[ghost_mac]["online"], json!(false));
        assert_eq!(devs1[ghost_mac]["miss_count"], json!(0));
        assert_eq!(devs1[ghost_mac]["online_since"], json!(0));
        assert!(
            doc1["events"].as_array().unwrap().is_empty(),
            "superseded ghost MAC demotion must not emit a bogus offline event"
        );
        assert!(
            devs1[ghost_mac].get("last_hb_key").is_none(),
            "non-owner ghost MAC must never record hourly byte watermarks"
        );

        // Tick 2 (t0 + 15): more traffic on shared IP -> real MAC advances; ghost stays offline.
        write_json_atomic(
            &dir.tmp().join("zora-traffic-live.json"),
            &json!({
                "ts": t0 + 15,
                "dt": 2,
                "bps": {
                    shared_ip: { "du": 3000, "dd": 5000, "pu": 0, "pd": 0 }
                }
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.tmp().join("zora-traffic-hist.json"),
            &json!({
                "hours": {
                    cur_hkey.clone(): {
                        "dev": {
                            shared_ip: [12000, 20000, 0, 0]
                        }
                    }
                }
            }),
            0o644,
        )
        .unwrap();

        disp.sched_sample_presence_at(t0 + 15, false);
        let doc2 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        let devs2 = doc2["devs"].as_object().unwrap();
        assert_eq!(devs2[real_mac]["online"], json!(true));
        assert_eq!(devs2[real_mac]["last_hb_bytes"], json!(32000));
        assert_eq!(devs2[ghost_mac]["online"], json!(false));
        assert_eq!(devs2[ghost_mac]["miss_count"], json!(0));

        // Tick 3 (t0 + 30): continued traffic on shared IP must NOT flap ghost MAC back online.
        write_json_atomic(
            &dir.tmp().join("zora-traffic-live.json"),
            &json!({
                "ts": t0 + 30,
                "dt": 2,
                "bps": {
                    shared_ip: { "du": 4000, "dd": 8000, "pu": 0, "pd": 0 }
                }
            }),
            0o644,
        )
        .unwrap();
        disp.sched_sample_presence_at(t0 + 30, false);
        let doc3 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        let devs3 = doc3["devs"].as_object().unwrap();
        assert_eq!(devs3[real_mac]["online"], json!(true));
        assert_eq!(devs3[ghost_mac]["online"], json!(false));
    }

    #[tokio::test]
    async fn test_presence_no_circular_self_latch_device_goes_offline_after_grace() {
        let dir = TestDir::new("pres-no-latch");
        let disp = build_test_dispatcher(&dir, false).await;

        let t0 = now_unix_secs();
        let mac = "aa:bb:cc:dd:ee:10";
        let ip = "192.168.1.60";

        // Device exists in DHCP leases and initially has a live ARP entry.
        write_text_atomic(
            &dir.tmp().join("dhcp.leases"),
            &format!("1999999999 {mac} {ip} phone *\n"),
            0o644,
        )
        .unwrap();
        write_text_atomic(
            &dir.tmp().join("arp"),
            &format!(
                "IP address       HW type     Flags       HW address            Mask     Device\n\
                 {ip}     0x1         0x2         {mac}     *        br-lan\n"
            ),
            0o644,
        )
        .unwrap();

        // Initial sample marks device online at t0.
        disp.sched_sample_presence_at(t0, false);
        let doc0 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        assert_eq!(doc0["devs"][mac]["online"], json!(true));
        assert_eq!(doc0["devs"][mac]["last_seen"], json!(t0));

        // Device disconnects: ARP entry disappears, DHCP lease still exists.
        write_text_atomic(
            &dir.tmp().join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n",
            0o644,
        )
        .unwrap();

        // UI view (`collect_devices_readonly`) still applies presence overlay -> online=true,
        // while `collect_devices_raw()` reports pure kernel liveness -> online=false (no self-latch).
        let ui_rows = disp.collect_devices_readonly();
        let raw_rows = disp.collect_devices_raw();
        assert!(
            ui_rows.iter().any(|r| r.mac == mac && r.online),
            "readonly view should reflect presence overlay while within grace"
        );
        assert!(
            raw_rows.iter().any(|r| r.mac == mac && !r.online),
            "raw device view must not self-latch from zora-presence.json"
        );

        // Within 90s grace (t0 + 30): remains online, last_seen NOT refreshed, miss_count == 0.
        disp.sched_sample_presence_at(t0 + 30, false);
        let doc1 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        assert_eq!(doc1["devs"][mac]["online"], json!(true));
        assert_eq!(doc1["devs"][mac]["last_seen"], json!(t0));
        assert_eq!(doc1["devs"][mac]["miss_count"], json!(0));

        // Past grace (t0 + 95): miss_count == 1, still online.
        disp.sched_sample_presence_at(t0 + 95, false);
        let doc2 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        assert_eq!(doc2["devs"][mac]["online"], json!(true));
        assert_eq!(doc2["devs"][mac]["miss_count"], json!(1));

        // Second miss past grace (t0 + 110): transitions offline cleanly and emits offline event.
        disp.sched_sample_presence_at(t0 + 110, false);
        let doc3 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        assert_eq!(doc3["devs"][mac]["online"], json!(false));
        assert_eq!(doc3["devs"][mac]["offline_since"], json!(t0));
        assert_eq!(doc3["devs"][mac]["miss_count"], json!(0));
        let events = doc3["events"].as_array().unwrap();
        assert!(
            events
                .iter()
                .any(|e| e["kind"] == "offline" && e["mac"] == mac && e["ts"] == json!(t0)),
            "expected offline event at last_seen timestamp"
        );
    }

    #[tokio::test]
    async fn test_final_watch_accumulates_pending_and_respects_seen() {
        let dir = TestDir::new("final-watch");
        let disp = build_test_dispatcher(&dir, false).await;

        let t0 = (now_unix_secs() / 3600) * 3600 + 600;
        let hr0 = t0 / 3600;

        // Configure custom source_group in autodirect.json and pre-seed a user-ignored domain in seen.
        write_json_atomic(
            &dir.state().join("autodirect.json"),
            &json!({ "enabled": true, "source_group": "Fallback" }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("final_seen.json"),
            &json!({
                "seen": { "ignored.example.com": 1000 },
                "pending": {},
                "hour": 0
            }),
            0o644,
        )
        .unwrap();

        let mk_conn = |domain: &str, dst_ip: &str, outbound: &str, is_final: bool| HonkConnection {
            id: "1".to_string(),
            src_ip: "192.168.1.50".to_string(),
            src_port: 50000,
            dst_ip: dst_ip.to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: domain.to_string(),
            outbound: outbound.to_string(),
            node: "HK-01".to_string(),
            up: 100,
            dn: 900,
            is_direct: false,
            is_final,
        };

        let c_final_flag = mk_conn("a.example.com", "93.184.216.34", "Custom", true);
        let c_src_group_ip = mk_conn("", "1.1.1.1", "Fallback", false);
        let c_ignored = mk_conn("ignored.example.com", "9.9.9.9", "MATCH", false);
        let c_non_final = mk_conn("nonfinal.example.com", "8.8.8.8", "Proxy", false);
        let c_ipv6_only = mk_conn("", "2001:db8::1", "Final", false);
        let c_zero_delta = mk_conn("zero.example.com", "4.2.2.1", "Final", false);
        let mut c_direct_final = mk_conn("direct-final.example.com", "1.2.3.4", "Final", true);
        c_direct_final.is_direct = true;

        let deltas = disp.collect_final_watch_deltas(&[
            (&c_final_flag, 1000),
            (&c_src_group_ip, 500),
            (&c_ignored, 999),
            (&c_non_final, 2000),
            (&c_ipv6_only, 300),
            (&c_zero_delta, 0),
            (&c_direct_final, 4096),
        ]);
        assert_eq!(deltas.len(), 3);

        // Initial flush writes pending targets to tmpfs + initial flash checkpoint while respecting `seen`.
        let final_tmp = dir.tmp().join("zora-final-seen.json");
        let final_flash = dir.state().join("final_seen.json");
        disp.update_final_watch(t0, &deltas, false);
        let fw1 = read_json_object_fresh(&final_flash);
        assert_eq!(fw1["hour"], json!(hr0));
        assert_eq!(fw1["seen"]["ignored.example.com"], json!(1000));
        assert_eq!(fw1["pending"]["a.example.com"], json!({ "n": 1, "b": 1000 }));
        assert_eq!(fw1["pending"]["1.1.1.1"], json!({ "n": 1, "b": 500 }));
        assert!(fw1["pending"].get("ignored.example.com").is_none());
        assert!(fw1["pending"].get("nonfinal.example.com").is_none());
        assert_eq!(read_json_object_fresh(&final_tmp)["pending"], fw1["pending"]);

        // 30s hot-flush throttle: update 2s later stays in memory and does NOT rewrite tmpfs or flash yet.
        disp.update_final_watch(t0 + 2, &[("a.example.com".to_string(), 250)], false);
        let fw_throttled = read_json_object_fresh(&final_tmp);
        assert_eq!(
            fw_throttled["pending"]["a.example.com"],
            json!({ "n": 1, "b": 1000 })
        );

        // After >= 30s (< 900s), buffered delta flushes to tmpfs ONLY — flash MUST NOT be rewritten yet.
        let flash_ino_before = fs::metadata(&final_flash).unwrap().ino();
        disp.update_final_watch(t0 + 35, &[], false);
        let fw2_tmp = read_json_object_fresh(&final_tmp);
        assert_eq!(fw2_tmp["pending"]["a.example.com"], json!({ "n": 2, "b": 1250 }));
        let fw2_flash = read_json_object_fresh(&final_flash);
        assert_eq!(fw2_flash["pending"]["a.example.com"], json!({ "n": 1, "b": 1000 }));
        assert_eq!(fs::metadata(&final_flash).unwrap().ino(), flash_ino_before);

        // After >= 900s, idle checkpoint flushes hot tmpfs state to flash.
        disp.update_final_watch(t0 + 905, &[], false);
        let fw2_ckpt = read_json_object_fresh(&final_flash);
        assert_eq!(fw2_ckpt["pending"]["a.example.com"], json!({ "n": 2, "b": 1250 }));

        // Hourly rollover moves prior pending -> seen, logs final_fallback, and checkpoints to flash.
        disp.update_final_watch(
            t0 + 3600,
            &[("next-hr.example.com".to_string(), 400)],
            false,
        );
        let fw3 = read_json_object_fresh(&final_flash);
        assert_eq!(fw3["hour"], json!(hr0 + 1));
        assert_eq!(fw3["seen"]["ignored.example.com"], json!(1000));
        assert_eq!(fw3["seen"]["a.example.com"], json!(t0 + 3600));
        assert_eq!(fw3["seen"]["1.1.1.1"], json!(t0 + 3600));
        assert_eq!(
            fw3["pending"],
            json!({ "next-hr.example.com": { "n": 1, "b": 400 } })
        );
        let evlog = fs::read_to_string(dir.tmp().join("zora-events.log")).unwrap_or_default();
        assert!(
            evlog.contains("final_fallback"),
            "hourly rollover should append final_fallback event log"
        );
    }

    #[tokio::test]
    async fn test_honkpoll_records_closed_flow_into_flow_log_and_checkpoints() {
        let dir = TestDir::new("flow-log-reap");
        write_json_atomic(
            &dir.state().join("names.json"),
            &json!({ "aa:bb:cc:dd:ee:01": "MacBook-Pro" }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("known_devices.json"),
            &json!({
                "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.50", "host": "mbp" }
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let flow = HonkConnection {
            id: "conn-1".to_string(),
            src_ip: "192.168.1.50".to_string(),
            src_port: 54321,
            dst_ip: "140.82.121.4".to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: "github.com".to_string(),
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
            up: 1200,
            dn: 4800,
            is_direct: false,
            is_final: false,
        };

        // First poll at t=1000: flow becomes active in active_flows_meta, not reaped yet.
        let r1 = disp.honkpoll_with_conns(1000, "honk", &[flow]);
        assert_eq!(r1["success"], true);
        assert_eq!(disp.flow_log.lock().unwrap().len(), 0);
        assert_eq!(disp.active_flows_meta.lock().unwrap().len(), 1);

        // Second poll at t=1006 with empty flows: idle >= 4s -> reaped into flow_log!
        let r2 = disp.honkpoll_with_conns(1006, "honk", &[]);
        assert_eq!(r2["success"], true);
        assert_eq!(disp.active_flows_meta.lock().unwrap().len(), 0);

        {
            let fl = disp.flow_log.lock().unwrap();
            assert_eq!(fl.len(), 1);
            let entry = fl.iter_newest_first().next().unwrap();
            assert_eq!(entry.start_ts, 1000);
            assert_eq!(entry.ts, 1000);
            assert_eq!(entry.client_ip, "192.168.1.50");
            assert_eq!(entry.client_name, "MacBook-Pro");
            assert_eq!(entry.domain, "github.com");
            assert_eq!(entry.dst_ip, "140.82.121.4");
            assert_eq!(entry.dst_port, 443);
            assert_eq!(entry.proto, "tcp");
            assert_eq!(entry.outbound, "Proxy");
            assert_eq!(entry.node, "HK-01");
            assert_eq!(entry.mode, "proxy");
            assert_eq!(entry.up, 1200);
            assert_eq!(entry.dn, 4800);
            assert_eq!(entry.bytes, 6000);
        }

        // Shutdown checkpoint (force=true) persists gzip-compressed /etc/zora/flow-log.jsonl.gz.
        disp.sched_flush_checkpoints(true).await;
        let flash_gz = dir.state().join("flow-log.jsonl.gz");
        assert!(
            flash_gz.exists(),
            "flow-log.jsonl.gz must be written on checkpoint"
        );
        assert!(
            !dir.state().join("flow-log.jsonl").exists(),
            "uncompressed flow-log.jsonl must not remain after gz checkpoint"
        );
        let mut raw = String::new();
        GzDecoder::new(File::open(&flash_gz).unwrap())
            .read_to_string(&mut raw)
            .unwrap();
        let line = raw.lines().next().expect("persisted JSONL must have 1 line");
        let parsed: FlowLogEntry = serde_json::from_str(line).unwrap();
        assert_eq!(parsed.domain, "github.com");
        assert_eq!(parsed.bytes, 6000);
        assert_eq!(parsed.mode, "proxy");
    }

    #[tokio::test]
    async fn test_dnsmasq_query_log_and_dnshits_dedup_and_checkpoint() {
        let dir = TestDir::new("dnsmasq-query-log");
        write_json_atomic(
            &dir.state().join("domains.json"),
            &json!({
                "enabled": true,
                "paused_until": 0,
                "names": {
                    "tracker.example": { "source": "manual", "since": 1_700_000_000u64 }
                },
                "allow": {
                    "ok.tracker.example": { "since": 1_700_000_000u64 }
                }
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let blocked_set = disp.load_blocked_domain_set();
        assert!(blocked_set.contains("tracker.example"));

        let dq_hit = parse_dnsmasq_query_line(
            "Mon Dec 28 12:00:01 2026 daemon.info dnsmasq[912]: query[A] sub.tracker.example from 192.168.1.50",
        )
        .expect("dnsmasq query line must parse");
        assert_eq!(dq_hit.qtype, "A");
        assert_eq!(dq_hit.domain, "sub.tracker.example");
        assert_eq!(dq_hit.client_ip, "192.168.1.50");
        assert!(parse_dnsmasq_query_line("daemon.info dropbear[10]: query[A] a.b from 1.2.3.4").is_none());

        let now = (now_unix_secs() / 3600) * 3600 + 600;
        disp.handle_dnsmasq_query_at(now, &dq_hit);
        // Identical blocked query within 2s must deduplicate in dns_log.
        disp.handle_dnsmasq_query_at(now + 1, &dq_hit);

        // Allowlisted subdomain must not be logged as blocked.
        let dq_allow = parse_dnsmasq_query_line(
            "Mon Dec 28 12:00:02 2026 daemon.info dnsmasq[912]: query[AAAA] ok.tracker.example from 192.168.1.50",
        )
        .unwrap();
        disp.handle_dnsmasq_query_at(now + 2, &dq_allow);

        {
            let log = disp.dns_log.lock().unwrap();
            assert_eq!(log.len(), 1);
            let entry = log.iter_newest_first().next().unwrap();
            assert_eq!(entry.domain, "sub.tracker.example");
            assert_eq!(entry.status, "blocked");
            assert_eq!(entry.source, "dnsmasq");
            assert_eq!(entry.qtype, "A");
        }

        disp.sched_flush_checkpoints(true).await;
        let dns_flash_gz = dir.state().join("dns-log.jsonl.gz");
        assert!(
            dns_flash_gz.exists(),
            "dns-log.jsonl.gz must be written on checkpoint"
        );
        assert!(
            !dir.state().join("dns-log.jsonl").exists(),
            "uncompressed dns-log.jsonl must not remain after gz checkpoint"
        );
        let dnshits_flash = dir.state().join("dnshits.json");
        assert!(dnshits_flash.exists(), "dnshits.json must be written on checkpoint");
        let hits_doc = read_json_object_fresh(&dnshits_flash);
        let hkey = (now / 3600).to_string();
        assert_eq!(hits_doc["hours"][&hkey]["total"], json!(2));
        assert_eq!(hits_doc["hours"][&hkey]["d"]["sub.tracker.example"], json!(2));
        assert_eq!(hits_doc["hours"][&hkey]["c"]["192.168.1.50"], json!(2));
    }

    #[tokio::test]
    async fn test_honkpoll_retains_transiently_missing_ct_flow_no_spike() {
        let dir = TestDir::new("honkpoll-ct-retain");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        let ct_file = dir.tmp().join("nf_conntrack");
        let flow_key = "udp|192.168.1.184:62156>1.1.1.1:443";

        // Poll 1 (t0): baseline a 7 GB UDP/443 QUIC conntrack flow.
        write_text_atomic(
            &ct_file,
            "ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100 bytes=50000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000000 bytes=7000000000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let r1 = disp.honkpoll_with_conns(t0, "honk", &[]);
        assert_eq!(r1["success"], json!(true));

        // Poll 2 (t0 + 2): simulate Linux seq_file skipping the flow during bucket mutation.
        write_text_atomic(&ct_file, "", 0o644).unwrap();
        let r2 = disp.honkpoll_with_conns(t0 + 2, "honk", &[]);
        assert_eq!(r2["success"], json!(true));
        let ct_after_skip = {
            let ram = disp.traffic_ram.lock().unwrap();
            ram.ct.clone()
        };
        assert!(
            ct_after_skip.contains_key(flow_key),
            "transiently skipped conntrack flow must remain retained in RAM ct baselines"
        );
        assert!(
            !dir.tmp().join("zora-traffic-ct.json").exists(),
            "pure-RAM conntrack baselines must not write zora-traffic-ct.json"
        );

        // Poll 3 (t0 + 4): flow reappears with +50_000 bytes -> MUST credit ONLY 50_000 (not 7 GB).
        write_text_atomic(
            &ct_file,
            "ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100 bytes=50000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000040 bytes=7000050000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let r3 = disp.honkpoll_with_conns(t0 + 4, "honk", &[]);
        assert_eq!(r3["success"], json!(true));

        let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
        let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
        assert_eq!(ring.len(), 2);
        assert_eq!(ring[0]["bdu"], json!(0));
        assert_eq!(ring[0]["bdd"], json!(0));
        assert_eq!(ring[1]["bdu"], json!(0));
        assert_eq!(ring[1]["bdd"], json!(50_000));

        let hist = read_json_object_fresh(&dir.tmp().join("zora-traffic-hist.json"));
        let hkey = format_local_hour((t0 + 4) as i64);
        assert_eq!(hist["hours"][&hkey]["dd"], json!(50_000));
        assert_eq!(hist["hours"][&hkey]["dev"]["192.168.1.184"][1], json!(50_000));
    }

    #[tokio::test]
    async fn test_honkpoll_large_first_sight_flow_is_baselined_not_dumped() {
        assert_eq!(safe_flow_delta(7_000_000_000, None), 0);
        assert_eq!(safe_flow_delta(7_000_012_345, Some(7_000_000_000)), 12_345);
        assert_eq!(safe_flow_delta(50_000, None), 50_000);
        assert_eq!(safe_flow_delta(100_000_000, Some(7_000_000_000)), 0);

        let dir = TestDir::new("honkpoll-large-first-sight");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        let ct_file = dir.tmp().join("nf_conntrack");
        let existing_small = "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=8.8.8.8 sport=51000 dport=443 packets=10 bytes=1000 src=8.8.8.8 dst=192.168.1.42 sport=443 dport=51000 packets=10 bytes=2000 [ASSURED]\n";

        // Poll 1 (t0): seed a non-empty prev_ct so Poll 2 runs with !ct_cold.
        write_text_atomic(&ct_file, existing_small, 0o644).unwrap();
        let r1 = disp.honkpoll_with_conns(t0, "honk", &[]);
        assert_eq!(r1["success"], json!(true));

        // Poll 2 (t0 + 2): first sight of a pre-existing 7 GB flow -> MUST credit 0 (baseline-only).
        write_text_atomic(
            &ct_file,
            &format!(
                "{existing_small}ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100000 bytes=100000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000000 bytes=7000000000 [ASSURED]\n"
            ),
            0o644,
        )
        .unwrap();
        let r2 = disp.honkpoll_with_conns(t0 + 2, "honk", &[]);
        assert_eq!(r2["success"], json!(true));

        // Poll 3 (t0 + 4): next poll advances the 7 GB flow by +12_345 -> MUST credit exact 12_345.
        write_text_atomic(
            &ct_file,
            &format!(
                "{existing_small}ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100000 bytes=100000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000010 bytes=7000012345 [ASSURED]\n"
            ),
            0o644,
        )
        .unwrap();
        let r3 = disp.honkpoll_with_conns(t0 + 4, "honk", &[]);
        assert_eq!(r3["success"], json!(true));

        let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
        let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
        assert_eq!(ring.len(), 2);
        assert_eq!(ring[0]["bdu"], json!(0));
        assert_eq!(ring[0]["bdd"], json!(0));
        assert_eq!(ring[1]["bdu"], json!(0));
        assert_eq!(ring[1]["bdd"], json!(12_345));
    }

    #[tokio::test]
    async fn test_presence_superseded_mac_demotes_silently_without_offline_event() {
        let dir = TestDir::new("pres-superseded-mac");
        let disp = build_test_dispatcher(&dir, false).await;

        let t0 = (now_unix_secs() / 3600) * 3600 + 600;
        let old_mac = "02:42:ff:48:dc:ee";
        let new_mac = "02:42:fc:1e:6f:b7";
        let shared_ip = "192.168.1.91";

        // Only the recreated container's current MAC is live in kernel ARP.
        write_text_atomic(
            &dir.tmp().join("arp"),
            &format!(
                "IP address       HW type     Flags       HW address            Mask     Device\n\
                 {shared_ip}     0x1         0x2         {new_mac}     *        br-lan\n"
            ),
            0o644,
        )
        .unwrap();

        // Both the superseded old Docker MAC and the active new MAC exist in presence.json.
        write_json_atomic(
            &dir.tmp().join("zora-presence.json"),
            &json!({
                "created_ts": t0 - 3600,
                "last_sample": t0 - 15,
                "last_flush": t0 - 15,
                "dirty": false,
                "devs": {
                    old_mac: {
                        "mac": old_mac,
                        "ip": shared_ip,
                        "name": "Transmission",
                        "vendor": "",
                        "online": true,
                        "online_since": t0 - 1800,
                        "offline_since": 0,
                        "last_seen": t0 - 15,
                        "miss_count": 0,
                        "first_seen": t0 - 3600,
                        "slots": {}
                    },
                    new_mac: {
                        "mac": new_mac,
                        "ip": shared_ip,
                        "name": "Transmission",
                        "vendor": "",
                        "online": true,
                        "online_since": t0 - 30,
                        "offline_since": 0,
                        "last_seen": t0 - 15,
                        "miss_count": 0,
                        "first_seen": t0 - 30,
                        "slots": {}
                    }
                },
                "events": []
            }),
            0o644,
        )
        .unwrap();

        disp.sched_sample_presence_at(t0, false);
        let doc = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
        let devs = doc["devs"].as_object().unwrap();
        assert_eq!(devs[new_mac]["online"], json!(true));
        assert_eq!(devs[old_mac]["online"], json!(false));
        assert_eq!(devs[old_mac]["miss_count"], json!(0));
        assert_eq!(devs[old_mac]["online_since"], json!(0));

        let events = doc["events"].as_array().unwrap();
        assert_eq!(
            events.iter().filter(|e| e["kind"] == "offline").count(),
            0,
            "superseded MAC demotion must emit 0 offline events"
        );
    }

    #[test]
    fn test_compact_domain_set_exact_suffix_case_and_boundaries() {
        let empty = CompactDomainSet::default();
        assert!(empty.is_empty());
        assert_eq!(empty.len(), 0);
        assert!(!empty.contains("alpha.test"));
        assert_eq!(empty.match_suffix("a.alpha.test"), None);

        let set = CompactDomainSet::from_iter_normalized([
            "  Ads.Alpha.TEST. ",
            "ads.alpha.test",
            "tracker.beta.test",
            "sub.tracker.beta.test.",
            "",
            "...",
        ]);
        // Duplicates and empty/dot-only entries are collapsed.
        assert_eq!(set.len(), 3);
        assert!(set.contains("ads.alpha.test"));
        assert!(set.contains("ADS.ALPHA.TEST"));
        assert!(!set.contains("alpha.test"));
        assert!(!set.contains("nottracker.beta.test"));
        assert!(!set.contains(""));

        // Exact and parent suffix matching return the most specific matched suffix.
        assert_eq!(set.match_suffix("ads.alpha.test."), Some("ads.alpha.test"));
        assert_eq!(
            set.match_suffix("deep.pixel.ads.alpha.test"),
            Some("ads.alpha.test")
        );
        assert_eq!(
            set.match_suffix("a.sub.tracker.beta.test"),
            Some("sub.tracker.beta.test")
        );
        assert_eq!(
            set.match_suffix("other.tracker.beta.test"),
            Some("tracker.beta.test")
        );
        assert_eq!(set.match_suffix("nottracker.beta.test"), None);
        assert_eq!(set.match_suffix("tracker.beta.test.invalid"), None);

        // Duplicate/case/trailing-dot keys must not consume max_items and drop later unique domains.
        let mut de = serde_json::Deserializer::from_str(
            r#"{"dup.test":1,"DUP.TEST.":2,"dup.test":3,"b.test":4,"c.test":5,"d.test":6}"#,
        );
        let capped = serde::de::DeserializeSeed::deserialize(
            DomainKeysSetSeed { max_items: 3 },
            &mut de,
        )
        .expect("stream capped domain map");
        assert_eq!(capped.len(), 3);
        assert!(capped.contains("dup.test"));
        assert!(capped.contains("b.test"));
        assert!(capped.contains("c.test"));
        assert!(!capped.contains("d.test"));

        // Streaming parse from domains.json preserves allowlist, pause, and suffix semantics.
        let dir = TestDir::new("compact-domains-stream");
        let dom_path = dir.state().join("domains.json");
        write_json_atomic(
            &dom_path,
            &json!({
                "enabled": true,
                "paused_until": 1000,
                "names": {
                    "ADS.BETA.TEST.": { "src": "feed" },
                    "ads.beta.test": { "src": "dup" },
                    "ad.gamma.test": 1,
                    "": 1
                },
                "allow": {
                    "ok.ad.gamma.test.": true
                }
            }),
            0o644,
        )
        .unwrap();

        let snap = stream_blocked_domains(&dom_path).expect("stream domains.json");
        assert!(snap.enabled);
        assert_eq!(snap.paused_until, 1000);
        assert_eq!(snap.blocked.len(), 2);
        assert_eq!(snap.allow.len(), 1);
        // Paused at now=999 -> not blocked.
        assert_eq!(match_blocked_domain(&snap, 999, "g.ads.beta.test"), None);
        // Active at now=1000 -> suffix match works, allowlist overrides.
        assert_eq!(
            match_blocked_domain(&snap, 1000, "g.ads.beta.test."),
            Some("ads.beta.test")
        );
        assert_eq!(
            match_blocked_domain(&snap, 1000, "sub.ok.ad.gamma.test"),
            None
        );
        assert_eq!(
            match_blocked_domain(&snap, 1000, "bad.ad.gamma.test"),
            Some("ad.gamma.test")
        );
    }

    #[tokio::test]
    async fn test_enforce_memory_watermark_cooldown_and_tiered_blocked_cache() {
        let dir = TestDir::new("watermark-cooldown");
        write_json_atomic(
            &dir.state().join("domains.json"),
            &json!({
                "enabled": true,
                "names": { "ads.alpha.test": 1 }
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let snap = disp.load_blocked_domains_snapshot();
        assert_eq!(snap.blocked.len(), 1);

        let (soft_limit_kb, hard_limit_kb) = crate::state::adaptive_memory_limits_kb();

        // Below soft limit -> no eviction.
        assert!(!disp.enforce_memory_watermark_for_limits(
            soft_limit_kb,
            soft_limit_kb,
            hard_limit_kb,
            1000
        ));

        // Soft watermark exceeded -> runs once, preserves hot compact blocked_domains_cache.
        assert!(disp.enforce_memory_watermark_for_limits(
            soft_limit_kb + 1024,
            soft_limit_kb,
            hard_limit_kb,
            1000
        ));
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_some());
            assert_eq!(guard.snapshot.blocked.len(), 1);
        }

        // Repeated soft watermark within 120s cooldown -> skipped (prevents 2s thrash loop).
        assert!(!disp.enforce_memory_watermark_for_limits(
            soft_limit_kb + 2048,
            soft_limit_kb,
            hard_limit_kb,
            1002
        ));
        assert!(!disp.enforce_memory_watermark_for_limits(
            soft_limit_kb + 2048,
            soft_limit_kb,
            hard_limit_kb,
            1119
        ));
        // After 120s cooldown -> allowed again, still preserves blocked_domains_cache.
        assert!(disp.enforce_memory_watermark_for_limits(
            soft_limit_kb + 2048,
            soft_limit_kb,
            hard_limit_kb,
            1120
        ));
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_some());
        }

        // Hard watermark after 60s hard cooldown -> evicts blocked_domains_cache too.
        assert!(!disp.enforce_memory_watermark_for_limits(
            hard_limit_kb + 1024,
            soft_limit_kb,
            hard_limit_kb,
            1179
        ));
        assert!(disp.enforce_memory_watermark_for_limits(
            hard_limit_kb + 1024,
            soft_limit_kb,
            hard_limit_kb,
            1180
        ));
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_none());
            assert!(guard.snapshot.blocked.is_empty());
        }
    }

    #[tokio::test]
    async fn test_honk_pending_mem_bounded_ttl_eviction_and_no_disk_file() {
        let mut map: HashMap<String, HonkPendingFlow> = HashMap::new();

        // Accumulate 2 flows at t=100, then update one at t=110.
        let n1 = update_honk_pending_mem(
            &mut map,
            &[
                ("f1".to_string(), 100, 200),
                ("f2".to_string(), 50, 60),
            ],
            100,
            60,
            2,
        );
        assert_eq!(n1, 2);
        let n2 = update_honk_pending_mem(
            &mut map,
            &[("f1".to_string(), 10, 20)],
            110,
            60,
            2,
        );
        assert_eq!(n2, 2);
        assert_eq!(map["f1"].up, 110);
        assert_eq!(map["f1"].dn, 220);

        // Capacity full (max=2): inserting f3 evicts oldest last_seen (f2@100), not f3.
        let n3 = update_honk_pending_mem(
            &mut map,
            &[("f3".to_string(), 1, 2)],
            115,
            60,
            2,
        );
        assert_eq!(n3, 2);
        assert!(!map.contains_key("f2"));
        assert!(map.contains_key("f1"));
        assert!(map.contains_key("f3"));

        // Advance past TTL (110 + 60 < 175) -> f1 expires, f3 (115 + 60 == 175) survives.
        let n4 = update_honk_pending_mem(&mut map, &[], 175, 60, 2);
        assert_eq!(n4, 1);
        assert!(!map.contains_key("f1"));
        assert!(map.contains_key("f3"));

        // Verify rpc_honkpoll removes any stale legacy zora-honk-pending.json and never recreates it.
        let dir = TestDir::new("honkpoll-no-pending-file");
        let legacy_pend = dir.tmp().join("zora-honk-pending.json");
        write_json_atomic(&legacy_pend, &json!({"stale": {"up": 1}}), 0o644).unwrap();
        assert!(legacy_pend.exists());

        let disp = build_test_dispatcher(&dir, false).await;
        let res = disp.rpc_honkpoll().await;
        assert_eq!(res["success"], json!(true));
        assert!(!legacy_pend.exists(), "stale zora-honk-pending.json must be removed");
    }

    #[tokio::test]
    async fn test_rpc_tick_skips_domains_dom_when_unpaused_or_future_and_resumes_expired() {
        use std::os::unix::fs::MetadataExt;

        let dir = TestDir::new("tick-domains-zero-dom");
        let dom_path = dir.state().join("domains.json");
        let meta_path = dir.state().join("domains.meta.json");
        write_json_atomic(&dir.state().join("features.json"), &json!({"adblock": true, "feeds": false}), 0o644).unwrap();

        // Case 1: unpaused (paused_until=0) with matching sidecar meta.
        // Deliberately write non-JSON stub to prove rpc_tick NEVER parses domains.json DOM.
        fs::write(&dom_path, "NOT-PARSED-MULTI-MB-STUB").unwrap();
        let st = fs::metadata(&dom_path).unwrap();
        write_json_atomic(
            &meta_path,
            &json!({
                "enabled": true,
                "paused_until": 0,
                "src_mtime": st.mtime().max(0) as u64,
                "src_size": st.len(),
                "src_ino": st.ino(),
            }),
            0o644,
        )
        .unwrap();
        let disp = build_test_dispatcher(&dir, false).await;
        let r1 = disp.rpc_tick().await;
        assert_eq!(r1["success"], json!(true));
        assert_eq!(r1["adblock_resumed"], json!(false));

        // Case 2: future paused_until with matching sidecar meta -> also skips DOM parse.
        let future = now_unix_secs() + 3600;
        write_json_atomic(
            &meta_path,
            &json!({
                "enabled": true,
                "paused_until": future,
                "src_mtime": st.mtime().max(0) as u64,
                "src_size": st.len(),
                "src_ino": st.ino(),
            }),
            0o644,
        )
        .unwrap();
        let r2 = disp.rpc_tick().await;
        assert_eq!(r2["success"], json!(true));
        assert_eq!(r2["adblock_resumed"], json!(false));

        // Case 3: expired paused_until with stale sidecar meta (says paused_until=0, wrong src_size).
        // Streaming fallback MUST detect the real expired paused_until and auto-resume.
        let expired = now_unix_secs().saturating_sub(30);
        write_json_atomic(
            &dom_path,
            &json!({
                "enabled": true,
                "paused_until": expired,
                "names": { "ads.example.com": { "source": "manual" } },
                "allow": {},
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &meta_path,
            &json!({
                "enabled": true,
                "paused_until": 0,
                "src_mtime": 1,
                "src_size": 1,
                "src_ino": 1,
            }),
            0o644,
        )
        .unwrap();
        let r3 = disp.rpc_tick().await;
        assert_eq!(r3["success"], json!(true));
        assert_eq!(r3["adblock_resumed"], json!(true));
        let updated_dom = read_json_object_fresh(&dom_path);
        assert_eq!(val_u64(updated_dom.get("paused_until")), 0);
        let updated_meta = read_json_object_fresh(&meta_path);
        assert_eq!(val_u64(updated_meta.get("paused_until")), 0);
    }

    #[tokio::test]
    async fn test_appstats_devapps_dests_accumulate_direct_and_proxy_deltas() {
        let dir = TestDir::new("appstats-accum");
        write_text_atomic(
            &dir.tmp().join("dhcp.leases"),
            "1700000000 aa:bb:cc:dd:ee:42 192.168.1.42 phone 01:aa:bb:cc:dd:ee:42\n",
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("known_devices.json"),
            &json!({
                "aa:bb:cc:dd:ee:42": { "last_ip": "192.168.1.42", "vendor": "Apple" }
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &dir.state().join("apps.json"),
            &json!({
                "apps": [
                    {
                        "name": "VideoApp",
                        "class": "video",
                        "sigs": [
                            { "proto": "tcp", "dport": "443", "host": "video.example.com", "manual": true }
                        ]
                    },
                    {
                        "name": "DirectApp",
                        "class": "game",
                        "sigs": [
                            { "proto": "tcp", "dport": "443", "ip": "1.2.3.4", "manual": true }
                        ]
                    }
                ]
            }),
            0o644,
        )
        .unwrap();
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.2.3.4 sport=52001 dport=443 packets=10 bytes=500 src=1.2.3.4 dst=192.168.1.42 sport=443 dport=52001 packets=10 bytes=1000 [ASSURED]\n",
            0o644,
        )
        .unwrap();

        let mk_honk = |id: &str, sport: u16, dst: &str, domain: &str, up: u64, dn: u64, ob: &str, node: &str, is_direct: bool| {
            HonkConnection {
                id: id.to_string(),
                src_ip: "192.168.1.42".to_string(),
                src_port: sport,
                dst_ip: dst.to_string(),
                dst_port: 443,
                network: "tcp".to_string(),
                domain: domain.to_string(),
                outbound: ob.to_string(),
                node: node.to_string(),
                is_direct,
                is_final: false,
                up,
                dn,
            }
        };

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = now_unix_secs();
        let today = format_local_day((t0 + 2) as i64);
        let (hh, _) = format_local_hh_and_min((t0 + 2) as i64);

        // Cold poll sets baselines without counting cumulative bytes.
        disp.honkpoll_with_conns(
            t0,
            "honk",
            &[
                mk_honk("h1", 51001, "93.184.216.34", "video.example.com", 100, 200, "Proxy", "HK-01", false),
                mk_honk("h2", 51002, "8.8.4.4", "autodirect.example.com", 50, 150, "AutoDirect", "AutoDirect", false),
                mk_honk("h3", 51003, "9.9.9.9", "unknown.example.com", 10, 20, "Proxy", "JP-01", false),
            ],
        );

        // Warm poll with deltas:
        // - h1 VideoApp (proxy):       +1000 up, +5000 dn (6000)
        // - h2 AutoDirect (non-proxy): +400 up,  +600 dn  (1000) -> excluded from proxy/node/ph/pdays!
        // - h3 unknown (proxy):        +300 up,  +900 dn  (1200) -> "未识别"
        // - ct DirectApp (direct):     +2000 up, +7000 dn (9000) -> >= 6144 => active min = 1
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.2.3.4 sport=52001 dport=443 packets=20 bytes=2500 src=1.2.3.4 dst=192.168.1.42 sport=443 dport=52001 packets=20 bytes=8000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        disp.honkpoll_with_conns(
            t0 + 2,
            "honk",
            &[
                mk_honk("h1", 51001, "93.184.216.34", "video.example.com", 1100, 5200, "Proxy", "HK-01", false),
                mk_honk("h2", 51002, "8.8.4.4", "autodirect.example.com", 450, 750, "AutoDirect", "AutoDirect", false),
                mk_honk("h3", 51003, "9.9.9.9", "unknown.example.com", 310, 920, "Proxy", "JP-01", false),
            ],
        );

        // Flash appstats.json MUST NOT be written during a normal same-day 2s honkpoll;
        // only the unified hot tmpfs zora-appstats.json and app-dests tmpfs are written.
        let appstats_path = dir.state().join("appstats.json");
        let appstats_tmp = dir.tmp().join("zora-appstats.json");
        assert!(!appstats_path.exists());
        assert!(appstats_tmp.exists());
        assert_eq!(fs::metadata(&appstats_tmp).unwrap().permissions().mode() & 0o777, 0o644);
        let devapps_tmp = dir.tmp().join("zora-devapps.json");
        let dests_tmp = dir.tmp().join("zora-app-dests.json");
        assert!(!devapps_tmp.exists(), "split devapps ledger must not be written");
        assert!(dests_tmp.exists());
        assert_eq!(fs::metadata(&dests_tmp).unwrap().permissions().mode() & 0o777, 0o644);

        // Initial checkpoint flush writes unified appstats.json to flash with 0o644.
        disp.sched_flush_checkpoints(false).await;
        assert!(appstats_path.exists());
        assert_eq!(fs::metadata(&appstats_path).unwrap().permissions().mode() & 0o777, 0o644);

        let st = read_json_object_fresh(&appstats_path);
        assert_eq!(st["v"], json!(2));
        assert_eq!(st["day"], json!(today));
        assert!(st.get("apps").is_none() && st.get("dev").is_none() && st.get("hist").is_none());
        let mac = "aa:bb:cc:dd:ee:42";
        let h = &st["days"][&today]["hours"][&hh][mac];
        assert_eq!(h["VideoApp"]["b"], json!(6000));
        assert_eq!(h["DirectApp"]["b"], json!(9000));
        assert_eq!(h["未识别"]["b"], json!(2200));
        assert_eq!(h["DirectApp"]["m"], json!(1));
        // Device identity map carries the resolved DHCP MAC.
        assert_eq!(st["days"][&today]["devs"][mac]["ip"], json!("192.168.1.42"));
        // Proxy ledger MUST include Proxy/HK-01/JP-01 and exclude AutoDirect.
        assert_eq!(st["proxy"]["Proxy"], json!(7200));
        assert!(st["proxy"].get("AutoDirect").is_none());
        assert_eq!(st["node"]["HK-01"], json!(6000));
        assert_eq!(st["node"]["JP-01"], json!(1200));
        assert_eq!(st["ph"]["video.example.com"]["b"], json!(6000));
        assert_eq!(st["ph"]["video.example.com"]["n"]["HK-01"], json!(6000));
        assert_eq!(st["ph"]["video.example.com"]["g"]["Proxy"], json!(6000));
        assert!(st["ph"].get("autodirect.example.com").is_none());
        assert_eq!(st["pdays"][&today]["g"]["Proxy"], json!(7200));
        assert_eq!(st["pdays"][&today]["n"]["HK-01"], json!(6000));
        assert_eq!(st["pdays"][&today]["h"]["video.example.com"]["b"], json!(6000));

        // Verify exact conservation: app totals === device totals === hour buckets.
        let doc: crate::app_ledger::AppLedgerDoc =
            serde_json::from_value(Value::Object(st.clone())).expect("unified ledger json");
        let day = &doc.days[&today];
        let app_rows = day.app_rows();
        let app_sum: u64 = app_rows.values().map(|r| r.b).sum();
        let dev_sum: u64 = day.device_rows().values().flat_map(|m| m.values()).map(|r| r.b).sum();
        let hour_sum: u64 = day
            .hours
            .values()
            .flat_map(|m| m.values())
            .flat_map(|m| m.values())
            .map(|r| r.b)
            .sum();
        assert_eq!(app_sum, 6000 + 9000 + 2200);
        assert_eq!(dev_sum, app_sum);
        assert_eq!(hour_sum, app_sum);

        // Verify zora-app-dests.json schema.
        let dd = read_json_object_fresh(&dests_tmp);
        assert_eq!(dd["v"], json!(1));
        assert_eq!(dd["day"], json!(today));
        let vep = &dd["devs"]["192.168.1.42"]["VideoApp"]["video.example.com"];
        assert_eq!(vep["h"], json!("video.example.com"));
        assert_eq!(vep["ips"], json!(["93.184.216.34"]));
        assert_eq!(vep["p"], json!(6000));
        assert_eq!(vep["pd"], json!(5000));
        assert_eq!(vep["pu"], json!(1000));
        assert_eq!(vep["g"], json!("Proxy"));
        assert_eq!(vep["n"], json!(1));
        let dep = &dd["devs"]["192.168.1.42"]["DirectApp"]["1.2.3.4"];
        assert_eq!(dep["h"], json!(""));
        assert_eq!(dep["ips"], json!(["1.2.3.4"]));
        assert_eq!(dep["d"], json!(9000));
        assert!(dep.get("g").is_none());

        // Subsequent deltas within 900s update tmpfs zora-appstats.json ONLY and MUST NOT rewrite flash appstats.json.
        let ckpt_now = now_unix_secs();
        let appstats_ino_before = fs::metadata(&appstats_path).unwrap().ino();
        disp.record_app_flow_deltas(
            ckpt_now + 20,
            &[FlowDeltaEvent {
                dev_ip: "192.168.1.42".to_string(),
                dst_ip: "93.184.216.34".to_string(),
                domain: "video.example.com".to_string(),
                app: "VideoApp".to_string(),
                up: 100,
                dn: 400,
                is_proxy: true,
                outbound: "Proxy".to_string(),
                node: "HK-01".to_string(),
            }],
        );
        disp.flush_appstats_and_devapps(ckpt_now + 55, false);
        assert_eq!(fs::metadata(&appstats_path).unwrap().ino(), appstats_ino_before);
        let tmp_doc: crate::app_ledger::AppLedgerDoc =
            serde_json::from_value(Value::Object(read_json_object_fresh(&appstats_tmp))).unwrap();
        assert_eq!(
            tmp_doc.days[&today].app_rows().get("VideoApp").unwrap().b,
            6500
        );
        let disk_doc: crate::app_ledger::AppLedgerDoc =
            serde_json::from_value(Value::Object(read_json_object_fresh(&appstats_path))).unwrap();
        assert_eq!(
            disk_doc.days[&today].app_rows().get("VideoApp").unwrap().b,
            6000
        );
        // Once >= 900s elapses, flash appstats.json checkpoints cleanly.
        disp.flush_appstats_and_devapps(ckpt_now + 905, false);
        let disk_doc2: crate::app_ledger::AppLedgerDoc =
            serde_json::from_value(Value::Object(read_json_object_fresh(&appstats_path))).unwrap();
        assert_eq!(
            disk_doc2.days[&today].app_rows().get("VideoApp").unwrap().b,
            6500
        );

        // Forced checkpoint keeps unified appstats only (no legacy devapps split file).
        disp.sched_flush_checkpoints(true).await;
        assert!(dir.state().join("appstats.json").exists());
        assert!(!dir.state().join("devapps.json").exists());
        assert!(!devapps_tmp.exists());

        // End-to-end compatibility with read-only AppID RPCs.
        let app_res = disp.rpc_appstats(&json!({ "range": "today" }));
        assert_eq!(app_res["success"], json!(true));
        let ep_res = disp.rpc_appendpoints(&json!({ "app": "VideoApp" }));
        assert_eq!(ep_res["success"], json!(true));
        let da_res = disp.rpc_devapps(&json!({ "ip": "192.168.1.42", "range": "today" }));
        assert_eq!(da_res["success"], json!(true));
    }

    #[tokio::test]
    async fn test_appstats_day_rollover_archives_old_day_and_prunes_hist() {
        let dir = TestDir::new("appstats-rollover");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let d_minus_1 = format_local_day(now as i64 - 86_400);
        let d_minus_2 = format_local_day(now as i64 - 2 * 86_400);
        let d_minus_3 = format_local_day(now as i64 - 3 * 86_400);
        let d_minus_4 = format_local_day(now as i64 - 4 * 86_400);

        write_json_atomic(
            &dir.state().join("storage_policy.json"),
            &json!({ "app_days": 3, "ledger_days": 7 }),
            0o644,
        )
        .unwrap();
        let appstats_path = dir.state().join("appstats.json");
        let mut pdays_seed = Map::new();
        for offset in 1..=8i64 {
            let dk = format_local_day(now as i64 - offset * 86_400);
            let g_val = if offset == 1 { 12345 } else { offset as u64 };
            pdays_seed.insert(dk, json!({ "g": { "Proxy": g_val }, "n": [], "h": [] }));
        }
        let d_minus_8 = format_local_day(now as i64 - 8 * 86_400);
        write_json_atomic(
            &appstats_path,
            &json!({
                "day": d_minus_1,
                "apps": { "YouTube": 12345 },
                "apps_up": { "YouTube": 2345 },
                "apps_dn": { "YouTube": 10000 },
                "apps_4w": { "YouTube": [0, 0, 10000, 2345] },
                "dev": { "192.168.1.50": { "YouTube": 12345 } },
                "dev_up": { "192.168.1.50": { "YouTube": 2345 } },
                "dev_dn": { "192.168.1.50": { "YouTube": 10000 } },
                "dev_4w": { "192.168.1.50": { "YouTube": [0, 0, 10000, 2345] } },
                "low": { "GuessApp": 50 },
                "proxy": { "Proxy": 12345 },
                "node": [],
                "ph": { "legacy.example": { "b": 100, "n": "HK-01", "g": "Proxy" } },
                "pdays": Value::Object(pdays_seed),
                "hist": {
                    d_minus_4.clone(): { "apps": { "Old": 1 } },
                    d_minus_3.clone(): { "apps": { "Mid": 2 } },
                    d_minus_2.clone(): { "apps": { "Prev": 3 } }
                }
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        disp.flush_appstats_and_devapps(now, false);

        let st = read_json_object_fresh(&appstats_path);
        assert_eq!(st["v"], json!(2));
        assert_eq!(st["day"], json!(today));
        assert!(st.get("apps").is_none() && st.get("hist").is_none());
        let days = st["days"].as_object().unwrap();
        // app_days=3 keeps the 3 newest days; oldest (d_minus_4) is pruned.
        assert_eq!(days.len(), 3);
        assert!(!days.contains_key(&d_minus_4));
        assert!(days.contains_key(&d_minus_3));
        assert!(days.contains_key(&d_minus_2));
        assert!(days.contains_key(&d_minus_1));
        let archived = &days[&d_minus_1]["daily"]["192.168.1.50"]["YouTube"];
        assert_eq!(archived["b"], json!(12345));
        assert_eq!(archived["u"], json!(2345));
        assert_eq!(archived["d"], json!(10000));
        assert_eq!(archived["pd"], json!(10000));
        assert_eq!(archived["pu"], json!(2345));
        assert_eq!(days[&d_minus_1]["low"]["GuessApp"], json!(50));

        // Legacy string host ledger normalized + pdays pruned to ledger_days=7.
        assert_eq!(st["ph"]["legacy.example"]["n"]["HK-01"], json!(100));
        assert_eq!(st["ph"]["legacy.example"]["g"]["Proxy"], json!(100));
        let pdays = st["pdays"].as_object().unwrap();
        assert_eq!(pdays.len(), 7);
        assert!(!pdays.contains_key(&d_minus_8));
        assert!(pdays.contains_key(&d_minus_3));
        assert!(pdays.contains_key(&d_minus_1));
    }

    #[tokio::test]
    async fn test_appstats_ledger_caps_and_readonly_shadow_passive() {
        let dir = TestDir::new("appstats-caps");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);

        let mut doc = AppLedgerDoc::new_v2(&today);
        for i in 0..2050usize {
            let host = format!("h{i:04}.example.com");
            let b = (i as u64) + 1;
            doc.ph.entry(host.clone()).or_default().add(b, Some("HK-01"), "Proxy");
            if i < 450 {
                doc.pdays
                    .entry(today.clone())
                    .or_default()
                    .h
                    .entry(host)
                    .or_default()
                    .add(b, Some("HK-01"), "Proxy");
            }
        }
        assert!(doc.apply_retention(
            &today, 35, 35, 7, APPSTATS_PH_CAP, APPSTATS_PH_KEEP,
            APPSTATS_PDAY_H_CAP, APPSTATS_PDAY_H_KEEP,
        ));
        assert_eq!(doc.ph.len(), APPSTATS_PH_KEEP);
        assert!(doc.ph.contains_key("h2049.example.com"));
        assert!(!doc.ph.contains_key("h0000.example.com"));
        assert_eq!(doc.pdays[&today].h.len(), APPSTATS_PDAY_H_KEEP);

        // Read-only shadow mode MUST never write appstats / devapps / dests.
        let ro_disp = build_test_dispatcher(&dir, true).await;
        ro_disp.record_app_flow_deltas(
            now,
            &[FlowDeltaEvent {
                dev_ip: "192.168.1.42".to_string(),
                dst_ip: "1.1.1.1".to_string(),
                domain: "ro.example.com".to_string(),
                app: "TestApp".to_string(),
                up: 100,
                dn: 200,
                is_proxy: true,
                outbound: "Proxy".to_string(),
                node: "HK-01".to_string(),
            }],
        );
        ro_disp.flush_appstats_and_devapps(now, true);
        assert!(!dir.state().join("appstats.json").exists());
        assert!(!dir.tmp().join("zora-appstats.json").exists());
        assert!(!dir.tmp().join("zora-devapps.json").exists());
        assert!(!dir.tmp().join("zora-app-dests.json").exists());
    }

    #[tokio::test]
    async fn test_timeslice_archive_3600s_throttle_and_safety_valve() {
        let dir = TestDir::new("timeslice-archive-throttle");
        write_json_atomic(
            &dir.state().join("storage_policy.json"),
            &json!({ "timeslice_1m_hours": 6, "timeslice_archive_days": 7 }),
            0o644,
        )
        .unwrap();
        let disp = build_test_dispatcher(&dir, false).await;

        let t0 = (now_unix_secs() / 60) * 60;
        let push_minutes = |start_min: usize, count: usize| {
            let mut mring = disp.minute_slice_ring.lock().unwrap();
            for i in start_min..=(start_min + count) {
                let ts = t0 + (i as u64) * 60 + 5;
                mring.record_tick(
                    &crate::timeslice::TickSnapshot {
                        ts,
                        dt_ms: 0,
                        dn_bytes: 0,
                        up_bytes: 0,
                        dn_bps: 100,
                        up_bps: 200,
                        clients: Vec::new(),
                        apps: Vec::new(),
                        flows: Vec::new(),
                        total_clients: 0,
                        total_apps: 0,
                        total_flows: 0,
                    },
                    None,
                );
            }
        };

        // Initial seed: 70 sealed frames (> ARCHIVE_HOT_RAM_FRAMES=60) -> first flush archives 10 frames.
        push_minutes(0, 70);
        disp.flush_timeslice_archive_if_due(t0 + 70 * 60, false);
        assert_eq!(
            disp.minute_slice_ring.lock().unwrap().len(),
            crate::timeslice::ARCHIVE_HOT_RAM_FRAMES
        );

        // 15 minutes (900s) later with 75 frames (< 120 safety valve): MUST NOT flush yet (3600s cadence).
        push_minutes(71, 15);
        let len_after_15m = disp.minute_slice_ring.lock().unwrap().len();
        assert!(len_after_15m > crate::timeslice::ARCHIVE_HOT_RAM_FRAMES);
        disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 900, false);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().len(), len_after_15m);

        // 60 minutes (3600s) later: cadence due -> flushes back down to ARCHIVE_HOT_RAM_FRAMES.
        disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 3600, false);
        assert_eq!(
            disp.minute_slice_ring.lock().unwrap().len(),
            crate::timeslice::ARCHIVE_HOT_RAM_FRAMES
        );

        // Safety valve: if RAM grows past ARCHIVE_HOT_RAM_FRAMES + 60 (> 120), flushes immediately even at +300s!
        push_minutes(90, 65);
        assert!(
            disp.minute_slice_ring.lock().unwrap().len()
                > crate::timeslice::ARCHIVE_HOT_RAM_FRAMES + 60
        );
        disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 3600 + 300, false);
        assert_eq!(
            disp.minute_slice_ring.lock().unwrap().len(),
            crate::timeslice::ARCHIVE_HOT_RAM_FRAMES
        );

        // Graceful shutdown (force == true) flushes all remaining sealed frames.
        disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 3600 + 310, true);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn test_honkpoll_tick_snapshot_excludes_dormant_flows_and_uses_delta_bytes() {
        let dir = TestDir::new("honkpoll-timeslice-delta-only");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();

        let mk_honk = |id: &str,
                       src: &str,
                       sport: u16,
                       dst: &str,
                       domain: &str,
                       up: u64,
                       dn: u64,
                       is_direct: bool| HonkConnection {
            id: id.to_string(),
            src_ip: src.to_string(),
            src_port: sport,
            dst_ip: dst.to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: domain.to_string(),
            outbound: if is_direct {
                "direct".to_string()
            } else {
                "Proxy".to_string()
            },
            node: if is_direct {
                String::new()
            } else {
                "HK-01".to_string()
            },
            up,
            dn,
            is_direct,
            is_final: false,
        };

        // Baseline (t0):
        // - Dormant Apple flow with 344.5 MB lifetime bytes on 192.168.1.50
        // - Active YouTube Honk flow with 10 MB lifetime bytes on 192.168.1.42
        // - Active conntrack direct flow with 20 MB lifetime bytes on 192.168.1.42
        let dormant_cum_dn = 344_500_000u64;
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=52002 dport=443 packets=1000 bytes=2000000 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=52002 packets=2000 bytes=18000000 [ASSURED]\n",
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_400u64;
        let r1 = disp.honkpoll_with_conns(
            t0,
            "honk",
            &[
                mk_honk(
                    "dormant-apple",
                    "192.168.1.50",
                    52000,
                    "17.253.144.10",
                    "updates.cdn-apple.com",
                    500_000,
                    dormant_cum_dn,
                    true,
                ),
                mk_honk(
                    "active-yt",
                    "192.168.1.42",
                    52001,
                    "142.250.190.78",
                    "rr1.googlevideo.com",
                    1_000_000,
                    9_000_000,
                    false,
                ),
            ],
        );
        assert_eq!(r1["success"], json!(true));

        // Warm poll at t0 + 2 (dt = 2):
        // - Dormant Apple flow: 0 delta bytes (still 344.5 MB cumulative!) -> MUST be excluded!
        // - Active YouTube Honk flow: +1000 up, +4000 dn -> 5000 delta bytes
        // - Active conntrack flow: +2000 up, +6000 dn -> 8000 delta bytes
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=52002 dport=443 packets=1005 bytes=2002000 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=52002 packets=2010 bytes=18006000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let r2 = disp.honkpoll_with_conns(
            t0 + 2,
            "honk",
            &[
                mk_honk(
                    "dormant-apple",
                    "192.168.1.50",
                    52000,
                    "17.253.144.10",
                    "updates.cdn-apple.com",
                    500_000,
                    dormant_cum_dn,
                    true,
                ),
                mk_honk(
                    "active-yt",
                    "192.168.1.42",
                    52001,
                    "142.250.190.78",
                    "rr1.googlevideo.com",
                    1_001_000,
                    9_004_000,
                    false,
                ),
            ],
        );
        assert_eq!(r2["success"], json!(true));

        {
            let ring = disp.snapshot_ring.lock().unwrap();
            let snap = ring.back().expect("2s TickSnapshot should be recorded");
            assert_eq!(snap.ts, t0 + 2);
            // Dormant 344.5 MB flow and its idle client MUST be excluded.
            assert!(
                !snap
                    .flows
                    .iter()
                    .any(|f| f.target == "updates.cdn-apple.com" || f.src_ip == "192.168.1.50"),
                "dormant 0 B/s flow must not appear in TickSnapshot"
            );
            assert!(
                !snap.clients.iter().any(|c| c.ip == "192.168.1.50"),
                "idle client with only dormant flows must not appear in TickSnapshot"
            );

            // Exactly the 2 active flows must appear with their true 2s delta bytes (not lifetime MB).
            assert_eq!(snap.flows.len(), 2);
            let yt = snap
                .flows
                .iter()
                .find(|f| f.target == "rr1.googlevideo.com")
                .expect("active Honk flow present");
            assert_eq!(yt.dn_bps, 2000);
            assert_eq!(yt.up_bps, 500);
            assert_eq!(yt.bytes, 5000);

            let ct = snap
                .flows
                .iter()
                .find(|f| f.target == "1.1.1.1")
                .expect("active conntrack flow present");
            assert_eq!(ct.dn_bps, 3000);
            assert_eq!(ct.up_bps, 1000);
            assert_eq!(ct.bytes, 8000);

            // Active client must reflect exact summed 2s delta bytes (5000 + 8000 = 13000).
            assert_eq!(snap.clients.len(), 1);
            let c42 = &snap.clients[0];
            assert_eq!(c42.ip, "192.168.1.42");
            assert_eq!(c42.dn_bps, 5000);
            assert_eq!(c42.up_bps, 1500);
            assert_eq!(c42.bytes, 13_000);
            let apps_bytes: u64 = c42.apps.iter().map(|a| a.bytes).sum();
            assert_eq!(apps_bytes, 13_000);
        }

        // Meanwhile, active_flows_meta STILL keeps cumulative lifetime bytes for flow_log reaping.
        {
            let active = disp.active_flows_meta.lock().unwrap();
            let dormant_k4 = flow_4tuple_key("192.168.1.50", 52000, "17.253.144.10", 443);
            let meta = active
                .get(&dormant_k4)
                .expect("dormant flow must stay tracked in active_flows_meta");
            assert_eq!(meta.dn, dormant_cum_dn);
            assert_eq!(meta.up, 500_000);
        }
    }

    #[tokio::test]
    async fn test_adaptive_memory_watermark_limits_cooldown_and_no_thrash() {
        let dir = TestDir::new("adaptive-watermark");
        write_json_atomic(
            &dir.state().join("domains.json"),
            &json!({
                "enabled": true,
                "names": { "ads.beta.test": 1 }
            }),
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let snap = disp.load_blocked_domains_snapshot();
        assert_eq!(snap.blocked.len(), 1);
        {
            let mut sring = disp.snapshot_ring.lock().unwrap();
            for i in 0..240u64 {
                sring.push_back(TickSnapshot {
                    ts: 20_000 + i,
                    dt_ms: 1000,
                    dn_bytes: 100,
                    dn_bps: 100,
                    ..TickSnapshot::default()
                });
            }
            assert_eq!(sring.len(), 240);
        }

        // On 2 GB router (2048 MB -> soft=160 MiB, hard=245 MiB):
        // Normal 61-90 MiB RSS must produce 0 watermark hits.
        assert!(!disp.enforce_adaptive_memory_watermark_for(61_200, 2048, 1000));
        assert!(!disp.enforce_adaptive_memory_watermark_for(90_000, 2048, 1055));
        assert!(!disp.enforce_adaptive_memory_watermark_for(160 * 1024, 2048, 1110));

        // Crossing soft (>160 MiB) triggers once, preserving blocked_domains_cache & snapshot_ring.
        assert!(disp.enforce_adaptive_memory_watermark_for(160 * 1024 + 512, 2048, 2000));
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_some());
            assert_eq!(guard.snapshot.blocked.len(), 1);
        }
        assert_eq!(disp.snapshot_ring.lock().unwrap().len(), 240);

        // Within 120s soft cooldown -> skipped (no thrashing).
        assert!(!disp.enforce_adaptive_memory_watermark_for(165 * 1024, 2048, 2055));
        assert!(!disp.enforce_adaptive_memory_watermark_for(165 * 1024, 2048, 2119));
        // At +120s -> allowed again, still preserves blocked_domains_cache.
        assert!(disp.enforce_adaptive_memory_watermark_for(165 * 1024, 2048, 2120));
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_some());
        }

        // Crossing hard (>245 MiB) respects 60s minimum cooldown, then clears blocked_domains_cache
        // and trims snapshot_ring down to SNAPSHOT_RING_CAP (150 frames).
        assert!(!disp.enforce_adaptive_memory_watermark_for(246 * 1024, 2048, 2179));
        assert!(disp.enforce_adaptive_memory_watermark_for(246 * 1024, 2048, 2180));
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_none());
            assert!(guard.snapshot.blocked.is_empty());
        }
        assert_eq!(
            disp.snapshot_ring.lock().unwrap().len(),
            crate::timeslice::SNAPSHOT_RING_CAP
        );

        // On 256/512/1024 MB routers (soft=96 MiB), 97 MiB triggers once cooldown passes,
        // while on 4096 MB (soft=160 MiB, hard=256 MiB), 150 MiB does not trigger.
        assert!(!disp.enforce_adaptive_memory_watermark_for(150 * 1024, 4096, 3000));
        assert!(disp.enforce_adaptive_memory_watermark_for(97 * 1024, 512, 3000));
        assert!(!disp.enforce_adaptive_memory_watermark_for(97 * 1024, 256, 3060));
    }

    #[tokio::test]
    async fn test_login_log_tmpfs_buffer_hydration_and_periodic_checkpoint() {
        let dir = TestDir::new("login-log-tmpfs-buffer");
        let flash_path = dir.state().join("login.log");
        let tmp_path = dir.tmp().join("zora-login.log");

        // Pre-seed flash login.log (without trailing newline to test clean hydration).
        write_text_atomic(
            &flash_path,
            "1700000000|ssh|success|192.168.1.10|root|boot history",
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let r = disp.rpc_logevent(&json!({
            "epoch": 1_700_000_500u64,
            "kind": "web",
            "result": "failure",
            "ip": "198.51.100.42",
            "user": "admin",
            "detail": "bad pass"
        }));
        assert_eq!(r["success"], json!(true));

        // 1. Hot tmpfs buffer must be hydrated with prior flash line + new event.
        let tmp_raw = fs::read_to_string(&tmp_path).unwrap();
        let tmp_lines: Vec<&str> = tmp_raw.lines().collect();
        assert_eq!(tmp_lines.len(), 2);
        assert!(tmp_lines[0].contains("boot history"));
        assert!(tmp_lines[1].contains("198.51.100.42|admin|bad pass"));

        // 2. Flash login.log must NOT be rewritten immediately on hot append.
        let flash_before = fs::read_to_string(&flash_path).unwrap();
        assert!(!flash_before.contains("198.51.100.42"));

        // 3. Before FLASH_CHECKPOINT_SEC (900s), periodic flush is a no-op.
        let ckpt = read_json_object_fresh(&dir.tmp().join("zora-login-ckpt.json"));
        let base_ts = val_u64(ckpt.get("last_flush"));
        assert!(!disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC - 1, false));
        assert!(!fs::read_to_string(&flash_path)
            .unwrap()
            .contains("198.51.100.42"));

        // 4. Once >= 900s elapsed, periodic checkpoint flushes full superset to flash.
        assert!(disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC, false));
        let flash_after = fs::read_to_string(&flash_path).unwrap();
        assert!(flash_after.contains("boot history"));
        assert!(flash_after.contains("198.51.100.42|admin|bad pass"));

        // 5. Clean buffer does not rewrite flash again even after another 900s.
        assert!(!disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC * 2, false));

        // 6. Read-only dispatcher never flushes login.log.
        let ro_disp = build_test_dispatcher(&dir, true).await;
        assert!(!ro_disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC * 3, true));
    }

    #[tokio::test]
    async fn test_ringlog_gzip_checkpoint_1h_interval_and_readonly() {
        let dir = TestDir::new("ringlog-1h-gz");
        let disp = build_test_dispatcher(&dir, false).await;

        {
            let mut dlog = disp.dns_log.lock().unwrap();
            dlog.push(DnsLogEntry {
                ts: 1_700_000_100,
                client_ip: "192.168.1.50".to_string(),
                client_name: "Laptop".to_string(),
                domain: "example.com".to_string(),
                qtype: "A".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: vec!["93.184.216.34".to_string()],
                source: "ebpf".to_string(),
            });
        }
        {
            let mut flog = disp.flow_log.lock().unwrap();
            flog.push(FlowLogEntry {
                ts: 1_700_000_100,
                start_ts: 1_700_000_090,
                client_ip: "192.168.1.50".to_string(),
                client_name: "Laptop".to_string(),
                domain: "example.com".to_string(),
                dst_ip: "93.184.216.34".to_string(),
                dst_port: 443,
                proto: "tcp".to_string(),
                app: String::new(),
                outbound: "direct".to_string(),
                node: String::new(),
                mode: "direct".to_string(),
                up: 100,
                dn: 200,
                bytes: 300,
            });
        }

        // Before 1h (3600s) -> skipped.
        assert_eq!(disp.flush_ringlogs_gz_if_due(1800, false), (false, false));
        assert!(!dir.state().join("dns-log.jsonl.gz").exists());
        assert!(!dir.state().join("flow-log.jsonl.gz").exists());

        // At 1h (3600s) -> writes .jsonl.gz checkpoints.
        assert_eq!(disp.flush_ringlogs_gz_if_due(3600, false), (true, true));
        assert!(dir.state().join("dns-log.jsonl.gz").exists());
        assert!(dir.state().join("flow-log.jsonl.gz").exists());
        assert!(!dir.state().join("dns-log.jsonl").exists());
        assert!(!dir.state().join("flow-log.jsonl").exists());

        // Subsequent push within 1h -> skipped unless force=true.
        {
            let mut dlog = disp.dns_log.lock().unwrap();
            dlog.push(DnsLogEntry {
                ts: 1_700_000_200,
                client_ip: "192.168.1.50".to_string(),
                client_name: "Laptop".to_string(),
                domain: "forced.example.com".to_string(),
                qtype: "AAAA".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: vec![],
                source: "ebpf".to_string(),
            });
        }
        assert_eq!(disp.flush_ringlogs_gz_if_due(4500, false), (false, false));
        assert_eq!(disp.flush_ringlogs_gz_if_due(4500, true), (true, false));

        // Read-only mode never writes even with force=true.
        let ro_dir = TestDir::new("ringlog-1h-gz-ro");
        let ro_disp = build_test_dispatcher(&ro_dir, true).await;
        {
            let mut dlog = ro_disp.dns_log.lock().unwrap();
            dlog.push(DnsLogEntry {
                ts: 1_700_000_100,
                client_ip: "192.168.1.50".to_string(),
                client_name: String::new(),
                domain: "ro.example.com".to_string(),
                qtype: "A".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: vec![],
                source: "ebpf".to_string(),
            });
        }
        assert_eq!(ro_disp.flush_ringlogs_gz_if_due(7200, true), (false, false));
        assert!(!ro_dir.state().join("dns-log.jsonl.gz").exists());
    }

    #[tokio::test]
    async fn test_honkpoll_timeslice_conservation_across_multiple_odd_byte_flows() {
        let dir = TestDir::new("honkpoll-timeslice-conservation");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();

        let mk_flow = |id: &str, sport: u16, up: u64, dn: u64| HonkConnection {
            id: id.to_string(),
            src_ip: "192.168.1.77".to_string(),
            src_port: sport,
            dst_ip: "142.250.190.78".to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: "rr1.googlevideo.com".to_string(),
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
            up,
            dn,
            is_direct: false,
            is_final: false,
        };

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_800u64;

        // Cold baseline poll must not inject a spurious zero snapshot frame.
        disp.honkpoll_with_conns(
            t0,
            "honk",
            &[
                mk_flow("f1", 53001, 1000, 2000),
                mk_flow("f2", 53002, 1000, 2000),
                mk_flow("f3", 53003, 1000, 2000),
            ],
        );
        assert_eq!(disp.snapshot_ring.lock().unwrap().len(), 0);

        // Warm 2s poll: 3 flows each with odd delta bytes (+3 up, +5 dn -> total +9 up, +15 dn).
        // Per-flow floor division would give 3*(5/2)=6 dn_bps, 3*(3/2)=3 up_bps,
        // whereas authoritative client delta totals give 15/2=7 dn_bps, 9/2=4 up_bps,
        // matching snapshot.dn_bps (7), snapshot.up_bps (4), and client.total_bps (11) exactly.
        disp.honkpoll_with_conns(
            t0 + 2,
            "honk",
            &[
                mk_flow("f1", 53001, 1003, 2005),
                mk_flow("f2", 53002, 1003, 2005),
                mk_flow("f3", 53003, 1003, 2005),
            ],
        );

        let ring = disp.snapshot_ring.lock().unwrap();
        assert_eq!(ring.len(), 1);
        let snap = ring.back().unwrap();
        assert_eq!(snap.dn_bps, 7);
        assert_eq!(snap.up_bps, 4);
        assert_eq!(snap.clients.len(), 1);
        let c = &snap.clients[0];
        assert_eq!(c.dn_bps, snap.dn_bps);
        assert_eq!(c.up_bps, snap.up_bps);
        assert_eq!(c.dn_bps + c.up_bps, c.total_bps);
        assert_eq!(c.direct_bps + c.proxy_bps, c.total_bps);
        assert_eq!(c.bytes, 24);
        let flows_bytes: u64 = snap.flows.iter().map(|f| f.bytes).sum();
        assert_eq!(flows_bytes, c.bytes);
    }

    #[tokio::test]
    async fn test_appstats_migrates_legacy_devapps_once_and_retires_split_file() {
        let dir = TestDir::new("appstats-migrate-devapps");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        write_json_atomic(
            &dir.state().join("appstats.json"),
            &json!({
                "day": today,
                "apps": { "YouTube": 9000 },
                "dev": { "192.168.1.50": { "YouTube": 9000 } }
            }),
            0o644,
        )
        .unwrap();
        let legacy_tmp = dir.tmp().join("zora-devapps.json");
        write_json_atomic(
            &legacy_tmp,
            &json!({
                "days": {
                    (today.clone()): {
                        "aa:bb:cc:dd:ee:50": {
                            "ip": "192.168.1.50",
                            "mac": "aa:bb:cc:dd:ee:50",
                            "apps": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 3, "last": now } },
                            "hours": {
                                "09": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 3 } }
                            }
                        }
                    }
                }
            }),
            0o644,
        )
        .unwrap();
        let legacy_ckpt = dir.state().join("devapps.json");
        write_json_atomic(&legacy_ckpt, &json!({"days": {}}), 0o644).unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        disp.flush_appstats_and_devapps(now, false);

        // Unified v2 durable in flash; devapps source won for the same day (not summed with 9000).
        let st = read_json_object_fresh(&dir.state().join("appstats.json"));
        assert_eq!(st["v"], json!(2));
        assert_eq!(
            st["days"][&today]["hours"]["09"]["aa:bb:cc:dd:ee:50"]["YouTube"]["b"],
            json!(2000)
        );
        assert!(st["days"][&today].get("daily").is_none());
        assert!(!dir.tmp().join("zora-devapps.json").exists());
        assert!(!dir.state().join("devapps.json").exists());

        // Read-only RPCs serve from the unified ledger with exact conservation.
        let app = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(app["hourly_available"], true);
        assert_eq!(app["total_bytes"], 2000);
        let dev = disp.rpc_devapps(&json!({"ip": "192.168.1.50", "range": "today"}));
        assert_eq!(dev["total_bytes"], 2000);
        assert_eq!(dev["hours"][9]["total_bytes"], 2000);
    }
    #[tokio::test]
    async fn test_ledger_mutating_rpc_preserves_buffered_ram_deltas() {
        let dir = TestDir::new("appstats-rpc-ram");
        let disp = build_test_dispatcher(&dir, false).await;
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let hour_full = format_local_hour(now as i64);
        let hh = &hour_full[11..13];
        let app_tmp = disp.tmp_path("zora-appstats.json");
        let app_ckpt = disp.state_path("appstats.json");
        let dev_tmp = disp.tmp_path("zora-devapps.json");
        let dev_ckpt = disp.state_path("devapps.json");
        // Stale empty v2 on disk, while the scheduler holds a buffered RAM delta not yet flushed.
        write_json_atomic(
            &app_ckpt,
            &serde_json::to_value(AppLedgerDoc::new_v2(&today)).unwrap(),
            0o644,
        )
        .unwrap();
        let key = (disp.cfg.state_dir.clone(), disp.cfg.tmp_dir.clone());
        {
            let mut reg = appstats_registry().lock().unwrap();
            let st = reg.entry(key.clone()).or_default();
            let mut ledger = AppLedgerDoc::new_v2(&today);
            let mut macs = HashMap::new();
            macs.insert("192.168.1.10".to_string(), "aa:bb:cc:dd:ee:10".to_string());
            let ev = LedgerEvent {
                dev_ip: "192.168.1.10".to_string(),
                app: "BufferedApp".to_string(),
                up: 100,
                dn: 400,
                is_proxy: false,
                outbound: String::new(),
                node: String::new(),
                domain: String::new(),
            };
            assert!(ledger.record_batch(
                now,
                &today,
                hh,
                &hour_full,
                &[ev],
                &macs,
                6144,
            ));
            st.ledger = ledger;
            st.ledger_loaded = true;
            st.ledger_dirty = true;
            st.ledger_ckpt_dirty = true;
            st.ledger_key = LedgerDiskKey {
                app_tmp: file_stat_key(&app_tmp),
                app_ckpt: file_stat_key(&app_ckpt),
                dev_tmp: file_stat_key(&dev_tmp),
                dev_ckpt: file_stat_key(&dev_ckpt),
            };
        }

        // Mutating RPC must preserve the buffered delta while clearing proxy ledger fields.
        let pruned = disp.rpc_proxyledgerprune(&json!({"mode": "all"}));
        assert_eq!(pruned["success"], true);
        let st_after = read_json_object_fresh(&app_ckpt);
        let row = &st_after["days"][&today]["hours"][hh]["aa:bb:cc:dd:ee:10"]["BufferedApp"];
        assert_eq!(row["b"], json!(500));
        assert_eq!(row["u"], json!(100));
        assert_eq!(row["d"], json!(400));

        // A subsequent scheduler checkpoint/flush must keep the buffered delta (no stale overwrite).
        disp.flush_appstats_and_devapps(now + 20, true);
        let st_flushed = read_json_object_fresh(&app_ckpt);
        let row_flushed =
            &st_flushed["days"][&today]["hours"][hh]["aa:bb:cc:dd:ee:10"]["BufferedApp"];
        assert_eq!(row_flushed["b"], json!(500));
        let tmp_flushed = read_json_object_fresh(&app_tmp);
        assert_eq!(
            tmp_flushed["days"][&today]["hours"][hh]["aa:bb:cc:dd:ee:10"]["BufferedApp"]["b"],
            json!(500)
        );
    }

    #[tokio::test]
    async fn test_honkpoll_pure_ram_zero_seen_ct_wan_tmpfs_writes() {
        let dir = TestDir::new("honkpoll-pure-ram");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=4000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=16000 [ASSURED]\n",
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        let mk = |up: u64, dn: u64| HonkConnection {
            id: "h1".to_string(),
            src_ip: "192.168.1.42".to_string(),
            src_port: 51001,
            dst_ip: "8.8.8.8".to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: "example.com".to_string(),
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
            up,
            dn,
            is_direct: false,
            is_final: false,
        };

        assert_eq!(
            disp.honkpoll_with_conns(t0, "honk", &[mk(100, 400)])["success"],
            json!(true)
        );
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=6000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=24000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        assert_eq!(
            disp.honkpoll_with_conns(t0 + 2, "honk", &[mk(300, 1400)])["success"],
            json!(true)
        );

        // Legacy per-tick baseline files must never be written by the hot path.
        assert!(!dir.tmp().join("zora-honk-seen.json").exists());
        assert!(!dir.tmp().join("zora-traffic-ct.json").exists());
        assert!(!dir.tmp().join("zora-traffic-wan.json").exists());
        // Throttled live snapshot is still mirrored for external inspectors.
        assert!(dir.tmp().join("zora-traffic-live.json").exists());

        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.seen.len(), 1);
        assert!(!ram.ct.is_empty());
        assert!(ram.wan.is_some());
        assert_eq!(ram.live.ring.len(), 1);
        assert_eq!(ram.live.ring[0].bdu, Some(2000));
        assert_eq!(ram.live.ring[0].bdd, Some(8000));
        assert_eq!(ram.live.ring[0].bpu, Some(200));
        assert_eq!(ram.live.ring[0].bpd, Some(1000));
    }

    #[tokio::test]
    async fn test_honkpoll_mixed_1s_2s_1s_byte_conservation_and_exact_dt() {
        let dir = TestDir::new("honkpoll-mixed-dt");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        let ct_file = dir.tmp().join("nf_conntrack");
        let write_ct = |up: u64, dn: u64| {
            write_text_atomic(
                &ct_file,
                &format!(
                    "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes={up} src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes={dn} [ASSURED]\n"
                ),
                0o644,
            )
            .unwrap();
        };
        write_ct(1000, 4000);

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64; // aligned to minute boundary
        let base_ms = t0 * 1000;

        // Cold baseline at t0.
        assert_eq!(
            disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[])["success"],
            json!(true)
        );

        // 1s interval: +1000/+4000 -> 1000/4000 B/s
        write_ct(2000, 8000);
        disp.honkpoll_with_conns_at(t0 + 1, base_ms + 1000, "honk", &[]);
        {
            let ram = disp.traffic_ram.lock().unwrap();
            assert_eq!(ram.live.dt_ms, 1000);
            let p = &ram.live.ring[0];
            assert_eq!(p.ts, t0 + 1);
            assert_eq!(p.dt_ms, Some(1000));
            assert_eq!(p.bdu, Some(1000));
            assert_eq!(p.bdd, Some(4000));
            assert_eq!(p.du, 1000);
            assert_eq!(p.dd, 4000);
        }

        // 2s interval: +3000/+8000 -> 1500/4000 B/s
        write_ct(5000, 16000);
        disp.honkpoll_with_conns_at(t0 + 3, base_ms + 3000, "honk", &[]);
        {
            let ram = disp.traffic_ram.lock().unwrap();
            assert_eq!(ram.live.dt_ms, 2000);
            let p = &ram.live.ring[1];
            assert_eq!(p.ts, t0 + 3);
            assert_eq!(p.dt_ms, Some(2000));
            assert_eq!(p.bdu, Some(3000));
            assert_eq!(p.bdd, Some(8000));
            assert_eq!(p.du, 1500);
            assert_eq!(p.dd, 4000);
        }

        // Back to 1s interval: +500/+2000 -> 500/2000 B/s
        write_ct(5500, 18000);
        disp.honkpoll_with_conns_at(t0 + 4, base_ms + 4000, "honk", &[]);
        {
            let ram = disp.traffic_ram.lock().unwrap();
            assert_eq!(ram.live.dt_ms, 1000);
            assert_eq!(ram.live.ring.len(), 3);
            let p = &ram.live.ring[2];
            assert_eq!(p.ts, t0 + 4);
            assert_eq!(p.dt_ms, Some(1000));
            assert_eq!(p.bdu, Some(500));
            assert_eq!(p.bdd, Some(2000));
            assert_eq!(p.du, 500);
            assert_eq!(p.dd, 2000);
            let sum_du: u64 = ram
                .live
                .ring
                .iter()
                .map(|p| p.bdu.unwrap_or(0))
                .sum();
            let sum_dd: u64 = ram
                .live
                .ring
                .iter()
                .map(|p| p.bdd.unwrap_or(0))
                .sum();
            assert_eq!(sum_du, 4500);
            assert_eq!(sum_dd, 14000);
        }

        // RRD mincur + hourly/daily history must conserve the exact same bytes.
        let mincur = read_json_object_fresh(&dir.tmp().join("zora-traffic-mincur.json"));
        assert_eq!(mincur["du"], json!(4500));
        assert_eq!(mincur["dd"], json!(14000));
        let hist = read_json_object_fresh(&dir.tmp().join("zora-traffic-hist.json"));
        let day = format_local_day((t0 + 4) as i64);
        assert_eq!(hist["days"][&day]["du"], json!(4500));
        assert_eq!(hist["days"][&day]["dd"], json!(14000));
        assert_eq!(
            hist["days"][&day]["dev"]["192.168.1.42"],
            json!([4500, 14000, 0, 0])
        );

        // Unified app ledger deltas must also conserve exact bytes across cadence transitions.
        disp.sched_flush_checkpoints(true).await;
        let app_doc: crate::app_ledger::AppLedgerDoc = serde_json::from_value(
            Value::Object(read_json_object_fresh(
                &dir.state().join("appstats.json"),
            )),
        )
        .expect("unified ledger");
        let day_rows = app_doc.days[&day].device_rows();
        let ledger_total: u64 = day_rows
            .values()
            .flat_map(|m| m.values())
            .map(|r| r.b)
            .sum();
        assert_eq!(ledger_total, 4500 + 14000);
    }

    #[tokio::test]
    async fn test_on_demand_1s_ttl_expiry_falls_back_to_2s() {
        let dir = TestDir::new("live-1s-ttl");
        let disp = build_test_dispatcher(&dir, false).await;

        disp.note_1s_demand_at(1_000);
        assert!(disp.is_1s_demand_active_at(1_000));
        assert_eq!(disp.active_live_sample_sec_at(1_000), 1);
        assert!(disp.is_1s_demand_active_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS));
        assert_eq!(
            disp.active_live_sample_sec_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS),
            1
        );
        assert!(
            !disp.is_1s_demand_active_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS + 1)
        );
        assert_eq!(
            disp.active_live_sample_sec_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS + 1),
            2
        );
    }

    #[tokio::test]
    async fn test_rpc_trafficlive_serves_ram_before_snapshot_flush_and_reports_cadence() {
        let dir = TestDir::new("trafficlive-ram");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        let ct_file = dir.tmp().join("nf_conntrack");
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=4000 [ASSURED]\n",
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        let base_ms = t0 * 1000;
        // Cold poll writes the initial snapshot at t0.
        disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);
        // Warm 1s poll updates RAM only (snapshot throttle is 2s).
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=2000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=8000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        disp.honkpoll_with_conns_at(t0 + 1, base_ms + 1000, "honk", &[]);

        let disk_live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
        assert_eq!(disk_live["ts"], json!(t0), "1s tick must not flush live snapshot");
        assert!(disk_live.get("ring").and_then(Value::as_array).is_none_or(|a| a.is_empty()));

        let tl = zora_api::RpcDispatcher::dispatch(
            disp.as_ref(),
            "trafficlive",
            json!({ "range": "today" }),
        )
        .await
        .unwrap();
        assert_eq!(tl["sample_ts"], json!(t0 + 1));
        assert_eq!(tl["dt_ms"], json!(1000));
        assert_eq!(tl["sample_sec"], json!(2));
        let ring = tl["live_ring"].as_array().unwrap();
        assert_eq!(ring.len(), 1);
        assert_eq!(ring[0]["ts"], json!(t0 + 1));
        assert_eq!(ring[0]["bdu"], json!(1000));
        assert_eq!(ring[0]["bdd"], json!(4000));

        // Requesting want_1s bumps demand and reports active 1s cadence truthfully.
        let tl1 = zora_api::RpcDispatcher::dispatch(
            disp.as_ref(),
            "trafficlive",
            json!({ "range": "today", "want_1s": "1" }),
        )
        .await
        .unwrap();
        assert_eq!(tl1["sample_sec"], json!(1));
        let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
            .await
            .unwrap();
        assert_eq!(caps["supports_1s_sampling"], json!(true));
        assert_eq!(caps["live_sample_sec"], json!(1));
        assert!(zora_api::RpcDispatcher::wants_1s_broadcast(disp.as_ref()));
    }

    #[tokio::test]
    async fn test_honkpoll_cold_start_seeds_fresh_live_snapshot_into_ram() {
        let dir = TestDir::new("honkpoll-seed");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        let now = now_unix_secs();
        let seed = json!({
            "ts": now,
            "dt": 2,
            "dt_ms": 2000,
            "bps": { "192.168.1.42": { "du": 100, "dd": 200, "pu": 0, "pd": 0 } },
            "conns": { "192.168.1.42": 3 },
            "direct_conns": { "192.168.1.42": 3 },
            "proxy_conns": {},
            "capped": {},
            "ring": [
                { "ts": now - 4, "dt": 2, "dt_ms": 2000, "du": 10, "dd": 20, "pu": 0, "pd": 0, "bdu": 20, "bdd": 40, "bpu": 0, "bpd": 0 },
                { "ts": now - 2, "dt": 2, "dt_ms": 2000, "du": 15, "dd": 30, "pu": 0, "pd": 0, "bdu": 30, "bdd": 60, "bpu": 0, "bpd": 0 }
            ]
        });
        write_json_atomic(
            &dir.tmp().join("zora-traffic-live.json"),
            &seed,
            0o644,
        )
        .unwrap();

        let disp = build_test_dispatcher(&dir, false).await;
        let tl = zora_api::RpcDispatcher::dispatch(
            disp.as_ref(),
            "trafficlive",
            json!({ "range": "today" }),
        )
        .await
        .unwrap();
        assert_eq!(tl["sample_ts"], json!(now));
        assert_eq!(tl["live_ring"].as_array().unwrap().len(), 2);
        let dev = tl["devices"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["ip"] == "192.168.1.42")
            .expect("seeded device row");
        assert_eq!(dev["up_bps"], json!(100));
        assert_eq!(dev["dn_bps"], json!(200));
        assert_eq!(dev["conns"], json!(3));

        // A cold baseline poll after restart must preserve the seeded ring curve.
        disp.honkpoll_with_conns(now, "honk", &[]);
        let live = disp.current_live_traffic();
        assert_eq!(live.ring.len(), 2);
        assert_eq!(live.ring[0].ts, now - 4);
        assert_eq!(live.ring[1].ts, now - 2);
    }

    #[tokio::test]
    async fn test_capabilities_read_only_reports_no_1s_sampling() {
        let dir = TestDir::new("caps-readonly-1s");
        let disp = build_test_dispatcher(&dir, true).await;
        let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
            .await
            .unwrap();
        assert_eq!(caps["success"], json!(true));
        assert_eq!(caps["supports_1s_sampling"], json!(false));
        assert_eq!(caps["live_sample_sec"], json!(2));
        disp.note_1s_demand_at(1_000);
        assert!(!zora_api::RpcDispatcher::wants_1s_broadcast(disp.as_ref()));
    }

    #[tokio::test]
    async fn test_honkpoll_45s_gap_uses_real_dt_no_rate_spike() {
        let dir = TestDir::new("honkpoll-45s-gap");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        let ct_file = dir.tmp().join("nf_conntrack");
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=4000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        let base_ms = t0 * 1000;
        disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);

        // A 45s stall accumulates +4500 up / +9000 dn -> true rate is 100/200 B/s,
        // NOT 2250/4500 B/s (22.5x spike from dividing by fallback 2000ms).
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=20 bytes=5500 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=40 bytes=13000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        disp.honkpoll_with_conns_at(t0 + 45, base_ms + 45_000, "honk", &[]);

        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.live.dt_ms, 45_000);
        assert_eq!(ram.live.dt, 45);
        let p = &ram.live.ring[0];
        assert_eq!(p.ts, t0 + 45);
        assert_eq!(p.dt_ms, Some(45_000));
        assert_eq!(p.bdu, Some(4500));
        assert_eq!(p.bdd, Some(9000));
        assert_eq!(p.du, 100);
        assert_eq!(p.dd, 200);
        assert_eq!(ram.live.bps["192.168.1.42"].0.as_ref().unwrap().du, 100);
        assert_eq!(ram.live.bps["192.168.1.42"].0.as_ref().unwrap().dd, 200);
    }

    #[tokio::test]
    async fn test_trafficreset_forces_next_poll_cold_start_and_clears_flow_state() {
        let dir = TestDir::new("trafficreset-cold-start");
        write_json_atomic(
            &dir.tmp().join("zora-lan.json"),
            &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
            0o644,
        )
        .unwrap();
        let ct_file = dir.tmp().join("nf_conntrack");
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=10000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=40000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let disp = build_test_dispatcher(&dir, false).await;
        let t0 = 1_700_000_100u64;
        let base_ms = t0 * 1000;
        disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);

        // Warm poll populates flow_rates_2s, pending flow memory, and RRD history.
        let mk_honk = |up: u64, dn: u64| HonkConnection {
            id: "h1".to_string(),
            src_ip: "192.168.1.42".to_string(),
            src_port: 51001,
            dst_ip: "8.8.8.8".to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: "example.com".to_string(),
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
            up,
            dn,
            is_direct: false,
            is_final: false,
        };
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=20 bytes=15000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=40 bytes=60000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        disp.honkpoll_with_conns_at(t0 + 2, base_ms + 2000, "honk", &[mk_honk(100, 400)]);
        assert!(!disp.flow_rates_2s.lock().unwrap().is_empty());
        assert!(!disp.honk_pending_mem.lock().unwrap().is_empty());
        // Seed a legacy seen file to verify trafficreset removes it too.
        write_json_atomic(
            &dir.tmp().join("zora-honk-seen.json"),
            &json!({ "h1": { "u": 100, "d": 400, "t": t0 } }),
            0o644,
        )
        .unwrap();

        let reset = disp.rpc_trafficreset().await;
        assert_eq!(reset["success"], json!(true));
        assert!(disp.flow_rates_2s.lock().unwrap().is_empty());
        assert!(disp.honk_pending_mem.lock().unwrap().is_empty());
        assert!(!dir.tmp().join("zora-honk-seen.json").exists());

        // Next poll after reset MUST be a cold baseline: new cumulative bytes are not credited.
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=100 bytes=100000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=200 bytes=400000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        disp.honkpoll_with_conns_at(t0 + 4, base_ms + 4000, "honk", &[mk_honk(5100, 20400)]);
        {
            let ram = disp.traffic_ram.lock().unwrap();
            assert!(ram.live.ring.is_empty(), "cold poll after reset must not emit a ring point");
            assert!(ram.live.bps.is_empty());
        }
        let hist = read_json_object_fresh(&dir.tmp().join("zora-traffic-hist.json"));
        assert!(hist
            .get("days")
            .and_then(Value::as_object)
            .is_none_or(|d| d.is_empty()));

        // Following warm poll credits only the new increment over the real 2s dt (no spike).
        write_text_atomic(
            &ct_file,
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=110 bytes=102000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=220 bytes=404000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        disp.honkpoll_with_conns_at(
            t0 + 6,
            base_ms + 6000,
            "honk",
            &[mk_honk(5300, 20800)],
        );
        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.live.ring.len(), 1);
        let p = &ram.live.ring[0];
        assert_eq!(p.dt_ms, Some(2000));
        assert_eq!(p.bdu, Some(2000));
        assert_eq!(p.bdd, Some(4000));
        assert_eq!(p.du, 1000);
        assert_eq!(p.dd, 2000);
    }

    #[tokio::test]
    async fn test_current_live_traffic_rejects_stale_disk_seed_and_normalizes_fresh_dt() {
        let dir = TestDir::new("trafficlive-stale-seed");
        let now = now_unix_secs();
        let stale_path = dir.tmp().join("zora-traffic-live.json");
        write_json_atomic(
            &stale_path,
            &json!({
                "ts": now.saturating_sub(121),
                "dt": 2,
                "bps": { "192.168.1.42": { "du": 999, "dd": 999, "pu": 0, "pd": 0 } },
                "conns": { "192.168.1.42": 9 },
                "ring": [{ "ts": now.saturating_sub(121), "du": 1, "dd": 1, "pu": 0, "pd": 0 }]
            }),
            0o644,
        )
        .unwrap();
        let disp = build_test_dispatcher(&dir, false).await;
        let live = disp.current_live_traffic();
        assert_eq!(live.ts, 0, "stale (>120s) lazy disk seed must be rejected");
        assert!(live.bps.is_empty() && live.conns.is_empty() && live.ring.is_empty());

        // Fresh legacy snapshot without dt_ms normalizes dt -> dt_ms for 2s cadence.
        write_json_atomic(
            &stale_path,
            &json!({
                "ts": now,
                "dt": 2,
                "bps": {},
                "conns": {},
                "ring": []
            }),
            0o644,
        )
        .unwrap();
        let live2 = disp.current_live_traffic();
        assert_eq!(live2.ts, now);
        assert_eq!(live2.dt, 2);
        assert_eq!(live2.dt_ms, 2000);
    }

    #[tokio::test]
    async fn test_history_db_readonly_never_creates_and_storagestatus_reports_wal_files() {
        let ro_dir = TestDir::new("history-db-readonly");
        let ro = build_test_dispatcher(&ro_dir, true).await;
        assert!(!ro_dir.state().join("history.db").exists());
        let _ = ro.rpc_storagestatus();
        let _ = ro.rpc_appstats(&json!({"range": "today"}));
        assert!(
            !ro_dir.state().join("history.db").exists(),
            "read_only mode must never create history.db"
        );

        let dir = TestDir::new("history-db-storage");
        let disp = build_test_dispatcher(&dir, false).await;
        assert!(dir.state().join("history.db").exists());
        // Ensure WAL has a pending frame for truthful multi-file reporting.
        write_text_atomic(
            &dir.state().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=4000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let _ = disp.honkpoll_with_conns(1_700_000_100, "honk", &[]);
        write_text_atomic(
            &dir.tmp().join("nf_conntrack"),
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=2000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=8000 [ASSURED]\n",
            0o644,
        )
        .unwrap();
        let _ = disp.honkpoll_with_conns(1_700_000_102, "honk", &[]);
        disp.flush_history_db(1_700_000_102, true);

        let res = disp.rpc_storagestatus();
        let item = res["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == "history_db")
            .expect("history_db storage item");
        let actual: u64 = crate::history_db::history_db_paths(&dir.state())
            .iter()
            .map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))
            .sum();
        assert!(actual > 0);
        assert_eq!(item["flash_bytes"], json!(actual));
        assert_eq!(item["bytes"], json!(actual));
        assert_eq!(res["flash_total_bytes"].as_u64().unwrap(), actual);
    }

    #[tokio::test]
    async fn test_honkpoll_preserves_live_capped_and_serializes_concurrent_polls() {
        let dir = TestDir::new("honkpoll-capped-and-lock");
        let disp = Arc::new(build_test_dispatcher(&dir, false).await);
        let t0 = now_unix_secs();
        let base_ms = 50_000u64;

        // Initial cold baseline poll.
        let r0 = disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);
        assert_eq!(r0["success"], json!(true));

        // Populate capped clients via replace_live_capped_set and verify honkpoll_with_conns_at preserves them.
        let mut capped = std::collections::BTreeSet::new();
        capped.insert("192.168.1.42".to_string());
        capped.insert("192.168.1.99".to_string());
        assert!(disp.replace_live_capped_set(&capped));

        let r1 = disp.honkpoll_with_conns_at(t0 + 1, base_ms + 1000, "honk", &[]);
        assert_eq!(r1["success"], json!(true));
        let live1 = disp.current_live_traffic();
        assert_eq!(live1.capped.get("192.168.1.42"), Some(&true));
        assert_eq!(live1.capped.get("192.168.1.99"), Some(&true));
        assert_eq!(live1.capped.len(), 2);

        // Remove one IP via clear_live_capped_ip and verify subsequent honkpoll preserves the removal.
        disp.clear_live_capped_ip("192.168.1.42");
        let r2 = disp.honkpoll_with_conns_at(t0 + 2, base_ms + 2000, "honk", &[]);
        assert_eq!(r2["success"], json!(true));
        let live2 = disp.current_live_traffic();
        assert!(!live2.capped.contains_key("192.168.1.42"));
        assert_eq!(live2.capped.get("192.168.1.99"), Some(&true));
        assert_eq!(live2.capped.len(), 1);

        // Verify honkpoll_lock serializes rpc_honkpoll: while the lock is held, rpc_honkpoll waits
        // rather than racing on traffic_ram baselines, and succeeds cleanly once released.
        let guard = disp.honkpoll_lock.lock().await;
        let disp_bg = Arc::clone(&disp);
        let handle = tokio::spawn(async move { disp_bg.rpc_honkpoll().await });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            !handle.is_finished(),
            "rpc_honkpoll must wait on honkpoll_lock instead of racing"
        );
        drop(guard);
        let res = handle.await.unwrap();
        assert_eq!(res["success"], json!(true));
        let live3 = disp.current_live_traffic();
        assert_eq!(live3.capped.get("192.168.1.99"), Some(&true));
    }

}
