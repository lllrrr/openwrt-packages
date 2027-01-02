//! Internal slim data structures, compact domain matching, flow-rate
//! tracking, and pure network/nft/tc/proc parsing helpers for `rpc`.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::net::Ipv6Addr;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

use crate::netlink;
use crate::state::{
    de_bool_or_false, de_dev_4way_map, de_opt_bool, de_opt_map, de_opt_string,
    de_string_or_default, de_u64_lenient, de_u64_map_or_empty, de_vec_or_empty,
    is_private_or_special_ipv6, normalize_mac, proc_find_pid_by_name, read_global_ipv6,
    read_string_bounded, read_uci_option, read_uci_section_exists, JsonFileCache, MaybeObj,
    ProcEntry,
};

// =============================================================================
// Internal Data Structures & Pure Helpers
// =============================================================================

#[derive(Debug, Default, Deserialize)]
pub(super) struct DnsIpEntrySlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(super) h: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(super) t: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(super) a: String,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct TrafficBucketSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) pu: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) wrx: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) wtx: u64,
    #[serde(default, deserialize_with = "de_dev_4way_map")]
    pub(crate) dev: HashMap<String, [u64; 4]>,
}

#[derive(Debug, Default, Deserialize)]
pub(super) struct TrafficHistSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(super) hours: Option<HashMap<String, MaybeObj<TrafficBucketSlim>>>,
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(super) days: Option<HashMap<String, MaybeObj<TrafficBucketSlim>>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct TrafficBucketDevOnly {
    #[serde(default, deserialize_with = "de_dev_4way_map")]
    pub(crate) dev: HashMap<String, [u64; 4]>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct TrafficHistHoursSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(crate) hours: Option<HashMap<String, MaybeObj<TrafficBucketDevOnly>>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceDevLite {
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ip: String,
    #[serde(default, deserialize_with = "de_opt_bool")]
    pub(crate) online: Option<bool>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) last_seen: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) online_since: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) first_seen: u64,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceLiteSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) last_sample: u64,
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(crate) devs: Option<HashMap<String, MaybeObj<PresenceDevLite>>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceDevFull {
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) vendor: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ingress: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ingress_tag: String,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    pub(crate) online: bool,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) online_since: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) offline_since: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) last_seen: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) first_seen: u64,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    pub(crate) slots: HashMap<String, u64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct PresenceEventSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) ts: u64,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub(crate) kind: Option<String>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) mac: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) vendor: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ingress: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ingress_tag: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) device_id: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) band: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) duration_s: u64,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    pub(crate) inferred: bool,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceFullSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(crate) devs: Option<HashMap<String, MaybeObj<PresenceDevFull>>>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    pub(crate) events: Vec<PresenceEventSlim>,
}

pub(crate) struct DeviceRow {
    pub(crate) mac: String,
    pub(crate) ip: String,
    pub(crate) ipv6: Vec<String>,
    pub(crate) host: String,
    pub(crate) name: String,
    pub(crate) online: bool,
    pub(crate) neigh_stale: bool,
    pub(crate) blocked: bool,
    pub(crate) vendor: String,
    pub(crate) device_type: String,
    pub(crate) icon: String,
    pub(crate) first_seen: u64,
    pub(crate) first_assumed: bool,
    pub(crate) is_new: bool,
    pub(crate) aliases: Vec<String>,
}

/// In-memory flash-wear throttle buffer for `final_watch` (`zora-final-seen.json` + `final_seen.json`).
#[derive(Debug, Default)]
pub(crate) struct FinalWatchMem {
    pub(crate) buf: HashMap<String, (u64, u64)>,
    pub(crate) buf_hour: u64,
    pub(crate) last_hour: u64,
    pub(crate) last_flush_ts: u64,
    pub(crate) last_ckpt_ts: u64,
    pub(crate) ckpt_dirty: bool,
}

/// Active flow metadata tracked across 2s `honkpoll` ticks until reaped into `flow_log`.
#[derive(Debug, Clone)]
pub(crate) struct ActiveFlowMeta {
    pub start_ts: u64,
    pub last_seen: u64,
    /// Monotonic seconds of last sighting, used for idle reaping (`FLOW_REAP_IDLE_SEC`)
    /// so wall-clock NTP jumps never stall or prematurely reap live flows.
    pub last_seen_mono: u64,
    pub client_ip: String,
    pub client_name: String,
    pub domain: String,
    pub dst_ip: String,
    pub dst_port: u16,
    pub proto: String,
    pub app: String,
    pub outbound: String,
    pub node: String,
    pub mode: String,
    pub is_final: bool,
    pub up: u64,
    pub dn: u64,
}

/// Compact, zero-false-positive exact/suffix domain set stored as a single sorted,
/// deduplicated UTF-8 byte buffer (`data`) plus a `u32` offset array (`offsets`).
///
/// For ~110k domains (~2.2 MiB of ASCII text), this consumes ~2.64 MiB across 2 flat
/// heap allocations instead of ~7–11 MiB across 110k+ fragmented `HashSet<String>` slots.
#[derive(Debug, Default)]
pub(crate) struct CompactDomainSet {
    data: Box<[u8]>,
    offsets: Box<[u32]>,
}

impl CompactDomainSet {
    /// Build a compact sorted, deduplicated set from a flat raw byte buffer and `(start, end)`
    /// byte ranges of already-normalized (trimmed, trailing-dot stripped, ASCII-lowercased)
    /// non-empty domains.
    pub(crate) fn from_raw_parts(raw_data: &[u8], mut ranges: Vec<(u32, u32)>) -> Self {
        if ranges.is_empty() {
            return Self::default();
        }
        ranges.sort_unstable_by(|&(a0, a1), &(b0, b1)| {
            raw_data[a0 as usize..a1 as usize].cmp(&raw_data[b0 as usize..b1 as usize])
        });
        ranges.dedup_by(|a, b| {
            raw_data[a.0 as usize..a.1 as usize] == raw_data[b.0 as usize..b.1 as usize]
        });

        let total_bytes: usize = ranges.iter().map(|&(s, e)| (e - s) as usize).sum();
        let mut data = Vec::with_capacity(total_bytes);
        let mut offsets = Vec::with_capacity(ranges.len() + 1);
        offsets.push(0u32);
        for (s, e) in ranges {
            let slice = &raw_data[s as usize..e as usize];
            if data.len().saturating_add(slice.len()) > u32::MAX as usize {
                break;
            }
            data.extend_from_slice(slice);
            offsets.push(data.len() as u32);
        }
        if offsets.len() <= 1 {
            return Self::default();
        }
        Self {
            data: data.into_boxed_slice(),
            offsets: offsets.into_boxed_slice(),
        }
    }

    /// Build from an iterator of domain strings (normalizing whitespace, trailing dots, and ASCII case).
    #[cfg(test)]
    pub(crate) fn from_iter_normalized<I, S>(iter: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut raw_data = Vec::new();
        let mut ranges = Vec::new();
        for item in iter {
            let trimmed = item.as_ref().trim().trim_end_matches('.');
            if trimmed.is_empty() {
                continue;
            }
            let start = raw_data.len();
            if start.saturating_add(trimmed.len()) > u32::MAX as usize {
                break;
            }
            raw_data.extend(trimmed.bytes().map(|b| b.to_ascii_lowercase()));
            ranges.push((start as u32, raw_data.len() as u32));
        }
        Self::from_raw_parts(&raw_data, ranges)
    }

    #[inline]
    pub(crate) fn len(&self) -> usize {
        self.offsets.len().saturating_sub(1)
    }

    #[inline]
    pub(crate) fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    fn slice_bytes(&self, idx: usize) -> &[u8] {
        let start = self.offsets[idx] as usize;
        let end = self.offsets[idx + 1] as usize;
        &self.data[start..end]
    }

    /// Exact domain membership check (ASCII case-insensitive, zero heap allocations).
    pub(crate) fn contains(&self, domain: &str) -> bool {
        let n = self.len();
        if n == 0 {
            return false;
        }
        let q = domain.as_bytes();
        if q.is_empty() {
            return false;
        }
        let mut lo = 0usize;
        let mut hi = n;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let stored = self.slice_bytes(mid);
            match cmp_lower_stored_vs_query(stored, q) {
                std::cmp::Ordering::Equal => return true,
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
            }
        }
        false
    }

    /// Match `domain` or any parent suffix against the set, returning the most specific
    /// matched suffix slice from `domain` (after trimming whitespace and trailing dots).
    pub(crate) fn match_suffix<'a>(&self, domain: &'a str) -> Option<&'a str> {
        if self.is_empty() {
            return None;
        }
        let mut cur = domain.trim().trim_end_matches('.');
        while !cur.is_empty() {
            if self.contains(cur) {
                return Some(cur);
            }
            match cur.find('.') {
                Some(dot) => cur = &cur[dot + 1..],
                None => break,
            }
        }
        None
    }

    /// Materialize into a `HashSet<String>` (used by legacy test helpers).
    #[allow(dead_code)]
    pub(crate) fn to_hash_set(&self) -> HashSet<String> {
        let n = self.len();
        let mut out = HashSet::with_capacity(n);
        for i in 0..n {
            if let Ok(s) = std::str::from_utf8(self.slice_bytes(i)) {
                out.insert(s.to_string());
            }
        }
        out
    }
}

#[inline]
fn cmp_lower_stored_vs_query(stored_lc: &[u8], query: &[u8]) -> std::cmp::Ordering {
    for (&a, &b) in stored_lc.iter().zip(query.iter()) {
        let ord = a.cmp(&b.to_ascii_lowercase());
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
    }
    stored_lc.len().cmp(&query.len())
}

/// Stat-keyed cached snapshot of enabled/allowlisted domains from `domains.json`.
#[derive(Debug, Default)]
pub(crate) struct BlockedDomainsSnapshot {
    pub enabled: bool,
    pub paused_until: u64,
    pub blocked: CompactDomainSet,
    pub allow: CompactDomainSet,
}

#[derive(Debug, Default)]
pub(crate) struct BlockedDomainsCache {
    pub stat_key: Option<(i64, i64, u64, u64)>,
    pub snapshot: Arc<BlockedDomainsSnapshot>,
}

/// Bounded in-memory Honk flow delta entry replacing the legacy unconsumed
/// `/tmp/zora-honk-pending.json` 2s read-clone-write cycle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HonkPendingFlow {
    pub up: u64,
    pub dn: u64,
    pub last_seen: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct PendingDnsHit {
    pub ts: u64,
    pub domain: String,
    pub client_ip: String,
    pub rule: String,
}

/// Throttled in-memory buffer for `dnsmasq` blocked-domain hits flushed to `/tmp/zora-dnshits.json`.
#[derive(Debug, Default)]
pub(crate) struct DnsHitsMem {
    pub pending: Vec<PendingDnsHit>,
    pub last_tmp_flush: u64,
}

pub(super) struct FlowItem {
    pub(super) src_ip: String,
    pub(super) src_port: u16,
    pub(super) dst_ip: String,
    pub(super) dst_port: u16,
    pub(super) network: String,
    pub(super) domain: String,
    pub(super) app: String,
    pub(super) outbound: String,
    pub(super) node: String,
    pub(super) up: u64,
    pub(super) dn: u64,
    pub(super) up_bps: u64,
    pub(super) dn_bps: u64,
    pub(super) is_direct: bool,
    pub(super) is_final: bool,
    pub(super) dev_name: String,
}

const MAX_FLOW_RATE_ENTRIES: usize = 512;
const FLOW_RATE_TTL: Duration = Duration::from_secs(30);
pub(super) const FLOW_RATE_2S_FRESH_SEC: u64 = 6;

/// Unified 2s per-flow rate sample written by `scheduler::rpc_honkpoll` using the
/// exact same monotonic `dt` as `trafficlive`, and consumed by `build_liveflows`.
/// `ts` is in dispatcher-monotonic seconds (`>= 1`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FlowRate2s {
    pub up_bps: u64,
    pub dn_bps: u64,
    pub ts: u64,
}

/// Canonical 4-tuple flow key shared by `rpc_honkpoll` and `build_liveflows`
/// across both Honk connections and `/proc/net/nf_conntrack` entries.
pub(crate) fn flow_4tuple_key(
    src_ip: &str,
    src_port: u16,
    dst_ip: &str,
    dst_port: u16,
) -> String {
    format!("{src_ip}:{src_port}|{dst_ip}:{dst_port}")
}

/// Returns true when an outbound LAN -> public conntrack entry was locally DNAT'd
/// (e.g. OpenClash `REDIRECT --to-ports 7892` or LAN hairpin NAT), evidenced by
/// `reply.src` being a private/router/special IP rather than a public remote peer.
pub(crate) fn is_local_redirect_dnat(rep_src: &str) -> bool {
    !rep_src.is_empty() && crate::state::is_private_or_special_ip(rep_src)
}

/// Shared proxy-core vs conntrack flow deduplicator used by both `rpc_honkpoll`
/// and `build_liveflows` so 4-way traffic totals and Live Flows never diverge
/// across OpenClash/Mihomo/sing-box Fake-IP, Redirect, TUN (gVisor/system/mixed),
/// and TPROXY modes.
#[derive(Default)]
pub(crate) struct ProxyFlowDedup {
    exact_4t: std::collections::HashSet<String>,
    /// TCP `(src_ip, src_port, dst_port)` fallback when Clash/Mihomo omits or
    /// rewrites `destinationIP` (domain-only remote dial, Fake-IP, sniffer override).
    tcp_ports: std::collections::HashSet<(String, u16, u16)>,
    /// UDP `(src_ip, src_port, dst_port)` fallback recorded ONLY when the proxy API
    /// reported an empty or Fake-IP `dst_ip`, keeping multiplexed UDP sockets
    /// (BitTorrent/QUIC) with real `dst_ip` isolated by exact 4-tuple.
    udp_no_dst: std::collections::HashSet<(String, u16, u16)>,
}

impl ProxyFlowDedup {
    pub(crate) fn with_capacity(cap: usize) -> Self {
        Self {
            exact_4t: std::collections::HashSet::with_capacity(cap),
            tcp_ports: std::collections::HashSet::new(),
            udp_no_dst: std::collections::HashSet::new(),
        }
    }

    pub(crate) fn insert_proxy_flow(
        &mut self,
        proto: &str,
        src_ip: &str,
        src_port: u16,
        dst_ip: &str,
        dst_port: u16,
    ) -> String {
        let k4 = flow_4tuple_key(src_ip, src_port, dst_ip, dst_port);
        self.exact_4t.insert(k4.clone());
        if src_port > 0 && dst_port > 0 {
            let p = proto.to_ascii_lowercase();
            if p.is_empty() || p == "tcp" {
                self.tcp_ports.insert((src_ip.to_string(), src_port, dst_port));
            } else if p == "udp"
                && (dst_ip.is_empty()
                    || dst_ip
                        .parse::<std::net::Ipv4Addr>()
                        .is_ok_and(|v4| crate::state::is_fake_ip_v4(&v4)))
            {
                self.udp_no_dst.insert((src_ip.to_string(), src_port, dst_port));
            }
        }
        k4
    }

    /// Returns true if a conntrack entry matches an already-seen proxy-core flow
    /// (or was already inserted from an earlier conntrack entry).
    pub(crate) fn matches_conntrack(
        &self,
        proto: &str,
        client_ip: &str,
        lan_port: u16,
        rem_ip: &str,
        rem_port: u16,
    ) -> bool {
        let k4 = flow_4tuple_key(client_ip, lan_port, rem_ip, rem_port);
        if self.exact_4t.contains(&k4) {
            return true;
        }
        if lan_port > 0 && rem_port > 0 {
            if proto.eq_ignore_ascii_case("tcp") && !self.tcp_ports.is_empty() {
                if self
                    .tcp_ports
                    .contains(&(client_ip.to_string(), lan_port, rem_port))
                {
                    return true;
                }
            } else if proto.eq_ignore_ascii_case("udp")
                && !self.udp_no_dst.is_empty()
                && self
                    .udp_no_dst
                    .contains(&(client_ip.to_string(), lan_port, rem_port))
            {
                return true;
            }
        }
        false
    }

    /// Insert a conntrack 4-tuple for `liveflows` cross-entry dedup, returning false
    /// if it already matched a proxy-core flow or earlier conntrack entry.
    pub(crate) fn insert_conntrack_if_new(
        &mut self,
        proto: &str,
        client_ip: &str,
        lan_port: u16,
        rem_ip: &str,
        rem_port: u16,
    ) -> bool {
        if self.matches_conntrack(proto, client_ip, lan_port, rem_ip, rem_port) {
            return false;
        }
        self.exact_4t
            .insert(flow_4tuple_key(client_ip, lan_port, rem_ip, rem_port))
    }
}

/// Bounded active-flow byte-rate tracker computing `up_bps` / `dn_bps` from consecutive
/// `liveflows` sightings. Prunes entries older than 30s and caps capacity at 512 flows.
#[derive(Default)]
pub(crate) struct FlowRateTracker {
    entries: Mutex<HashMap<String, (u64, u64, Instant)>>,
}

impl FlowRateTracker {
    pub(super) fn update_batch(&self, flows: &mut [FlowItem]) {
        let now = Instant::now();
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, (_, _, ts)| now.saturating_duration_since(*ts) <= FLOW_RATE_TTL);

        for f in flows.iter_mut() {
            let key = format!(
                "{}|{}:{}>{}:{}",
                f.network, f.src_ip, f.src_port, f.dst_ip, f.dst_port
            );
            if let Some(&(prev_up, prev_dn, prev_ts)) = map.get(&key) {
                let dt = now.saturating_duration_since(prev_ts).as_secs_f64();
                if dt >= 0.05 {
                    f.up_bps = if f.up >= prev_up {
                        ((f.up - prev_up) as f64 / dt).round() as u64
                    } else {
                        0
                    };
                    f.dn_bps = if f.dn >= prev_dn {
                        ((f.dn - prev_dn) as f64 / dt).round() as u64
                    } else {
                        0
                    };
                }
                map.insert(key, (f.up, f.dn, now));
            } else {
                f.up_bps = 0;
                f.dn_bps = 0;
                if map.len() >= MAX_FLOW_RATE_ENTRIES {
                    if let Some(oldest) = map
                        .iter()
                        .min_by_key(|(_, (_, _, ts))| *ts)
                        .map(|(k, _)| k.clone())
                    {
                        map.remove(&oldest);
                    }
                }
                map.insert(key, (f.up, f.dn, now));
            }
        }
    }
}

pub(super) fn ifindex_to_name(ifindex: u32) -> String {
    if ifindex == 0 {
        return String::new();
    }
    let mut buf = [0 as libc::c_char; libc::IF_NAMESIZE];
    // SAFETY: `buf` is a valid writable `IF_NAMESIZE`-byte buffer for POSIX `if_indextoname`.
    let ptr = unsafe { libc::if_indextoname(ifindex, buf.as_mut_ptr()) };
    if ptr.is_null() {
        return format!("if{ifindex}");
    }
    // SAFETY: `if_indextoname` NUL-terminates `buf` on non-null return.
    unsafe { std::ffi::CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

pub(super) fn read_global_ipv6_prefer_netlink(dev_filter: Option<&str>) -> Vec<(String, String)> {
    match netlink::dump_global_ipv6_addrs() {
        Ok(addrs) => {
            let mut out = Vec::new();
            for a in addrs {
                if a.addr
                    .parse::<Ipv6Addr>()
                    .is_ok_and(|ip| is_private_or_special_ipv6(&ip))
                {
                    continue;
                }
                let dev = ifindex_to_name(a.ifindex);
                if let Some(want) = dev_filter {
                    if dev != want {
                        continue;
                    }
                }
                out.push((dev, a.addr));
            }
            out
        }
        Err(_) => read_global_ipv6(dev_filter),
    }
}

#[derive(Debug, Clone)]
pub(crate) struct LanInfo {
    pub(crate) primary_dev: String,
    pub(crate) primary_ip: String,
    pub(crate) primary_prefix: String,
    pub(crate) devs: Vec<String>,
    pub(crate) subnets: Vec<String>,
    pub ipv6_prefixes: Vec<(std::net::Ipv6Addr, u8)>,
}

impl LanInfo {
    pub(crate) fn new(
        primary_dev: String,
        primary_ip: String,
        devs: Vec<String>,
        subnets: Vec<String>,
    ) -> Self {
        let primary_prefix = primary_ip
            .rsplit_once('.')
            .map(|(p, _)| format!("{p}."))
            .unwrap_or_else(|| "192.168.1.".to_string());
        Self {
            primary_dev,
            primary_ip,
            primary_prefix,
            devs,
            subnets,
            ipv6_prefixes: Vec::new(),
        }
    }

    /// Strip optional `[...]` brackets, `:port`, `/cidr`, and `%zone`, then canonicalize valid
    /// IPv4/IPv6 addresses (RFC 5952 for IPv6) so conntrack, honk, and neighbor maps match.
    pub(crate) fn normalize_ip(raw: &str) -> String {
        let cleaned = crate::state::clean_geo_ip(raw);
        if let Ok(addr) = cleaned.parse::<std::net::IpAddr>() {
            addr.to_string()
        } else {
            cleaned
        }
    }

    pub(crate) fn is_lan_client(&self, ip: &str) -> bool {
        if ip.is_empty() || ip == self.primary_ip {
            return false;
        }
        if ip.starts_with(&self.primary_prefix) {
            return true;
        }
        for cidr in &self.subnets {
            if ipv4_in_cidr(ip, cidr) {
                return true;
            }
        }
        // Dual-stack IPv6 check: strip optional `[...]` brackets and `%zone`.
        let mut s = ip.trim();
        if let Some(rest) = s.strip_prefix('[') {
            if let Some((inner, _)) = rest.split_once(']') {
                s = inner;
            }
        }
        if let Some((base, _)) = s.split_once('%') {
            s = base;
        }
        if let Ok(v6) = s.parse::<std::net::Ipv6Addr>() {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return false;
            }
            if let Some(v4) = v6.to_ipv4_mapped() {
                return self.is_lan_client(&v4.to_string());
            }
            let seg0 = v6.segments()[0];
            // Link-local unicast fe80::/10
            if (0xfe80..=0xfebf).contains(&seg0) {
                return true;
            }
            for &(net, plen) in &self.ipv6_prefixes {
                if ipv6_in_cidr(v6, net, plen) {
                    return true;
                }
            }
            // Fallback when no LAN IPv6 prefixes are discovered (e.g. macOS/tests): accept ULA fc00::/7.
            if self.ipv6_prefixes.is_empty() && (0xfc00..=0xfdff).contains(&seg0) {
                return true;
            }
        }
        false
    }
}

pub fn ipv6_in_cidr(ip: std::net::Ipv6Addr, net: std::net::Ipv6Addr, prefix_len: u8) -> bool {
    if prefix_len == 0 {
        return true;
    }
    if prefix_len >= 128 {
        return ip == net;
    }
    let mask = !0u128 << (128 - u32::from(prefix_len));
    (u128::from(ip) & mask) == (u128::from(net) & mask)
}

pub(super) fn ipv4_in_cidr(ip: &str, cidr: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let (net_s, bits_s) = cidr.split_once('/').unwrap_or((cidr, "32"));
    let Ok(net) = net_s.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let Ok(bits) = bits_s.parse::<u32>() else {
        return false;
    };
    if bits == 0 {
        return true;
    }
    if bits > 32 {
        return false;
    }
    let mask = !0u32 << (32 - bits);
    (u32::from(addr) & mask) == (u32::from(net) & mask)
}

pub(crate) fn val_u64(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| n.as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| f as u64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

pub(crate) fn json_id_opt(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

pub(crate) fn bucket_at<'a>(
    map: Option<&'a HashMap<String, MaybeObj<TrafficBucketSlim>>>,
    key: &str,
) -> Option<&'a TrafficBucketSlim> {
    map.and_then(|m| m.get(key)).and_then(|v| v.0.as_ref())
}

pub(crate) fn is_yyyy_mm_dd(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

pub(crate) fn first_non_empty(candidates: &[Option<&str>]) -> String {
    for &s in candidates.iter().flatten() {
        if !s.is_empty() {
            return s.to_string();
        }
    }
    String::new()
}

pub(crate) fn resolve_alias_mac(alias_map: &HashMap<String, String>, mac: &str) -> String {
    let mut cur = mac.to_string();
    for _ in 0..4 {
        if let Some(next) = alias_map.get(&cur) {
            if next == &cur {
                break;
            }
            cur = next.clone();
        } else {
            break;
        }
    }
    cur
}

pub(crate) fn build_ip_to_mac(
    known: &Value,
    presence: Option<&PresenceLiteSlim>,
) -> HashMap<String, String> {
    type PresenceOwnerRank = (bool, u64, Reverse<String>);
    let mut best: HashMap<String, (PresenceOwnerRank, String)> = HashMap::new();
    if let Some(dmap) = presence.and_then(|p| p.devs.as_ref()) {
        for (mac, d_maybe) in dmap {
            if let Some(d) = d_maybe.0.as_ref() {
                if let Some(nm) = normalize_mac(mac) {
                    if !d.ip.is_empty() {
                        let online = d.online.unwrap_or(false);
                        let ts = d.last_seen.max(d.online_since).max(d.first_seen);
                        let rank = (online, ts, Reverse(nm.clone()));
                        let replace = best
                            .get(&d.ip)
                            .map(|(cur_rank, _)| rank > *cur_rank)
                            .unwrap_or(true);
                        if replace {
                            best.insert(d.ip.clone(), (rank, nm));
                        }
                    }
                }
            }
        }
    }
    let mut out: HashMap<String, String> = best
        .into_iter()
        .map(|(ip, (_, mac))| (ip, mac))
        .collect();
    if let Some(kmap) = known.as_object() {
        let mut known_entries: Vec<(String, String)> = Vec::new();
        for (mac, d) in kmap {
            if let (Some(nm), Some(ip)) = (normalize_mac(mac), d.get("ip").and_then(|v| v.as_str()))
            {
                if !ip.is_empty() {
                    known_entries.push((nm, ip.to_string()));
                }
            }
        }
        known_entries.sort_by(|a, b| a.0.cmp(&b.0));
        for (nm, ip) in known_entries {
            out.entry(ip).or_insert(nm);
        }
    }
    out
}

pub(super) fn make_req_svc(id: &str, label: &str, up: bool, detail: String) -> Value {
    json!({
        "id": id,
        "name": id,
        "label": label,
        "ok": up,
        "installed": true,
        "optional": false,
        "state": if up { "running" } else { "down" },
        "detail": detail,
    })
}

pub(super) fn make_opt_svc(
    id: &str,
    name: &str,
    label: &str,
    installed: bool,
    up: bool,
    detail: String,
) -> Value {
    if !installed {
        json!({
            "id": id,
            "name": name,
            "label": label,
            "ok": true,
            "installed": false,
            "optional": true,
            "state": "not_installed",
            "detail": "未安装（可选）",
        })
    } else {
        json!({
            "id": id,
            "name": name,
            "label": label,
            "ok": up,
            "installed": true,
            "optional": true,
            "state": if up { "running" } else { "down" },
            "detail": detail,
        })
    }
}

pub(crate) fn check_dnssec_proxy(path: &Path) -> bool {
    read_string_bounded(path, 64 * 1024)
        .map(|raw| {
            raw.lines().any(|line| {
                let t = line.trim();
                t == "proxy-dnssec" || t.starts_with("proxy-dnssec ") || t.starts_with("proxy-dnssec#")
            })
        })
        .unwrap_or(false)
}

pub(super) fn probe_socks_http_readonly(
    uci_dir: &Path,
    procs: &[ProcEntry],
    cache: &JsonFileCache,
) -> (bool, bool, &'static str, String, String) {
    let ms_has = ["/usr/bin/microsocks", "/usr/sbin/microsocks", "/etc/init.d/microsocks"]
        .iter()
        .any(|p| Path::new(p).exists())
        || read_uci_section_exists(&uci_dir.join("microsocks"), "microsocks");
    if ms_has {
        let run = proc_find_pid_by_name(procs, "microsocks").is_some();
        let port = read_uci_option(&uci_dir.join("microsocks"), "@microsocks[0]", "port")
            .unwrap_or_default();
        let listen = if !port.is_empty() {
            format!(":{port}")
        } else if run {
            ":1080".to_string()
        } else {
            String::new()
        };
        return (
            true,
            run,
            "microsocks",
            listen,
            if run { "SOCKS5".to_string() } else { String::new() },
        );
    }

    if let Some(sb) = cache.load(Path::new("/etc/sing-box/config.json")) {
        if let Some(inbounds) = sb.get("inbounds").and_then(|v| v.as_array()) {
            for ib in inbounds {
                let ty = ib.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if matches!(ty, "socks" | "http" | "mixed") {
                    let port = ib
                        .get("listen_port")
                        .and_then(|v| v.as_u64())
                        .map(|p| format!(":{p}"))
                        .unwrap_or_default();
                    let run = proc_find_pid_by_name(procs, "sing-box").is_some();
                    return (true, run, "sing-box", port, ty.to_ascii_uppercase());
                }
            }
        }
    }

    if let Some(raw) = read_string_bounded(Path::new("/etc/honk/config.dae"), 128 * 1024) {
        for (key, lbl) in [
            ("mixed_port", "MIXED"),
            ("socks_port", "SOCKS"),
            ("http_port", "HTTP"),
        ] {
            for line in raw.lines() {
                if let Some(pos) = line.find(key) {
                    let rest = line[pos + key.len()..].trim();
                    if let Some(after) = rest.strip_prefix(':') {
                        let digits: String = after
                            .trim()
                            .chars()
                            .take_while(|c| c.is_ascii_digit())
                            .collect();
                        if !digits.is_empty() {
                            let run = proc_find_pid_by_name(procs, "honk-core").is_some()
                                || proc_find_pid_by_name(procs, "honk").is_some();
                            return (true, run, "honk", format!(":{digits}"), lbl.to_string());
                        }
                    }
                }
            }
        }
    }

    (false, false, "", String::new(), String::new())
}

pub(super) fn probe_https_proxy_readonly(
    uci_dir: &Path,
    procs: &[ProcEntry],
) -> (bool, bool, &'static str, String, String) {
    let lucky_has = ["/usr/bin/lucky", "/usr/sbin/lucky", "/etc/init.d/lucky"]
        .iter()
        .any(|p| Path::new(p).exists())
        || uci_dir.join("lucky").exists();
    let lucky_run = proc_find_pid_by_name(procs, "lucky").is_some();
    if lucky_has || lucky_run {
        let port = read_uci_option(&uci_dir.join("lucky"), "@lucky[0]", "AdminWebPort")
            .unwrap_or_default();
        let listen = if !port.is_empty() {
            format!(":{port}")
        } else {
            ":1443".to_string()
        };
        return (true, lucky_run, "lucky", listen, "Reverse Proxy".to_string());
    }
    for (name, paths) in [
        ("nginx", ["/usr/sbin/nginx", "/usr/bin/nginx", "/etc/init.d/nginx"]),
        ("haproxy", ["/usr/sbin/haproxy", "/usr/bin/haproxy", "/etc/init.d/haproxy"]),
    ] {
        if paths.iter().any(|p| Path::new(p).exists()) {
            let run = proc_find_pid_by_name(procs, name).is_some();
            return (
                true,
                run,
                name,
                if run { ":443".to_string() } else { String::new() },
                "Reverse Proxy".to_string(),
            );
        }
    }
    (false, false, "", String::new(), String::new())
}

pub(super) async fn run_nft_list_table(table: &str) -> String {
    let fut = Command::new("nft")
        .args(["list", "table", "inet", table])
        .output();
    match timeout(Duration::from_secs(2), fut).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

pub(super) async fn run_nft_list_zora_block() -> String {
    run_nft_list_table("zora_block").await
}

fn qos_tier_label(cid: &str) -> Option<&'static str> {
    match cid {
        "1:11" => Some("Realtime (EF)"),
        "1:12" => Some("Interactive (CS5/AF)"),
        "1:13" => Some("Default (CS0)"),
        "1:14" => Some("Streaming"),
        "1:15" => Some("Bulk (CS1)"),
        _ => None,
    }
}

#[derive(Default)]
struct TcQdiscStats {
    pk_delay: Option<String>,
    av_delay: Option<String>,
    q_drops: u64,
}

fn parse_qdisc_parent(line: &str) -> Option<String> {
    let mut toks = line.split_whitespace();
    if toks.next()? != "qdisc" {
        return None;
    }
    while let Some(tok) = toks.next() {
        if tok == "parent" {
            let p = toks.next()?;
            if let Some(rest) = p.strip_prefix("1:") {
                if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
                    return Some(p.to_string());
                }
            }
            return None;
        }
    }
    None
}

fn parse_tc_sent_line(line: &str) -> Option<(u64, u64, u64, u64)> {
    let idx = line.find("Sent ")?;
    let toks: Vec<&str> = line[idx..].split_whitespace().collect();
    if toks.len() < 9 || toks[0] != "Sent" || toks[2] != "bytes" || toks[4] != "pkt" {
        return None;
    }
    let bytes = toks[1].parse::<u64>().ok()?;
    let pkts = toks[3].parse::<u64>().ok()?;
    let mut drops = 0u64;
    let mut overlimits = 0u64;
    let mut i = 5usize;
    while i + 1 < toks.len() {
        let key = toks[i].trim_start_matches('(');
        let val = toks[i + 1].trim_end_matches([',', ')']);
        if key == "dropped" {
            drops = val.parse::<u64>().ok()?;
        } else if key == "overlimits" {
            overlimits = val.parse::<u64>().ok()?;
            break;
        }
        i += 1;
    }
    Some((bytes, pkts, drops, overlimits))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CakeTin {
    /// Unified class ID (`cake:voice`, `cake:video`, `cake:besteffort`, `cake:bulk`, `cake:tinN`).
    pub(crate) cls: String,
    /// Short priority name matching `parse_tagview_tc_classes` (`realtime (highest)`, `high`, `default`, `bulk (lowest)`).
    pub(crate) name: String,
    /// Display label matching `parse_tc_output` (`Realtime (EF/CS5)`, `Video (AF41/CS4)`, etc.).
    pub(crate) label: &'static str,
    pub(crate) bytes: u64,
    pub(crate) pkts: u64,
    pub(crate) drops: u64,
    pub(crate) av_delay: String,
    pub(crate) pk_delay: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CakeQdiscInfo {
    /// CAKE diffserv mode (`diffserv4`, `diffserv3`, `diffserv8`, `precedence`, `besteffort`, or `""`).
    pub(crate) mode: String,
    /// True only when CAKE actually reads DSCP bits to separate priority tins.
    pub(crate) dscp_aware: bool,
    /// Tins sorted highest priority → lowest priority, matching HFSC `1:11`..`1:15`.
    pub(crate) tins: Vec<CakeTin>,
}

fn parse_cake_header_tins(line: &str) -> Vec<(String, String, &'static str)> {
    let toks: Vec<&str> = line.split_whitespace().collect();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < toks.len() {
        match toks[i] {
            "Best" if i + 1 < toks.len() && toks[i + 1] == "Effort" => {
                out.push(("cake:besteffort".to_string(), "default".to_string(), "Default (CS0)"));
                i += 2;
            }
            "Bulk" => {
                out.push(("cake:bulk".to_string(), "bulk (lowest)".to_string(), "Bulk (CS1/LE)"));
                i += 1;
            }
            "Video" => {
                out.push(("cake:video".to_string(), "high".to_string(), "Video (AF41/CS4)"));
                i += 1;
            }
            "Voice" => {
                out.push(("cake:voice".to_string(), "realtime (highest)".to_string(), "Voice (EF/CS5)"));
                i += 1;
            }
            "Tin" if i + 1 < toks.len() && toks[i + 1].bytes().all(|b| b.is_ascii_digit()) => {
                let n = toks[i + 1];
                out.push((format!("cake:tin{n}"), format!("Tin {n}"), "CAKE Tin"));
                i += 2;
            }
            _ => return Vec::new(),
        }
    }
    out
}

fn cake_tin_rank(cls: &str) -> (u8, i32) {
    match cls {
        "cake:voice" => (0, 0),
        "cake:video" => (1, 0),
        "cake:besteffort" => (2, 0),
        "cake:bulk" => (3, 0),
        other => {
            if let Some(n) = other.strip_prefix("cake:tin").and_then(|s| s.parse::<i32>().ok()) {
                // iproute2 prints diffserv8 tins lowest→highest (Tin 0 .. Tin 7).
                (4, -n)
            } else {
                (5, 0)
            }
        }
    }
}

fn is_cake_root_header(line: &str) -> bool {
    let mut toks = line.split_whitespace();
    if toks.next() != Some("qdisc") || toks.next() != Some("cake") {
        return false;
    }
    let rest: Vec<&str> = toks.collect();
    // QoSmate attaches child CAKE leaves under HFSC (`parent 1:11`); skip those.
    !rest.windows(2).any(|w| w[0] == "parent" && w[1].starts_with("1:"))
        && rest.contains(&"root")
}

fn extract_cake_mode(line: &str) -> String {
    for tok in line.split_whitespace() {
        let low = tok.to_ascii_lowercase();
        if matches!(
            low.as_str(),
            "diffserv8" | "diffserv4" | "diffserv3" | "precedence" | "besteffort"
        ) {
            return low;
        }
    }
    String::new()
}

/// Parse a standalone root `qdisc cake` block from `tc -s qdisc show dev <iface>`.
pub(crate) fn parse_cake_qdisc(qdisc_out: &str) -> Option<CakeQdiscInfo> {
    let mut in_root_cake = false;
    let mut mode = String::new();
    let mut tins: Vec<CakeTin> = Vec::new();
    let mut found = false;

    for line in qdisc_out.lines() {
        if line.starts_with("qdisc ") {
            if found && !tins.is_empty() {
                break;
            }
            if is_cake_root_header(line) {
                in_root_cake = true;
                found = true;
                mode = extract_cake_mode(line);
                tins.clear();
            } else {
                in_root_cake = false;
            }
            continue;
        }
        if !in_root_cake {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if tins.is_empty() {
            let hdr = parse_cake_header_tins(trimmed);
            if !hdr.is_empty() {
                tins = hdr
                    .into_iter()
                    .map(|(cls, name, label)| CakeTin {
                        cls,
                        name,
                        label,
                        bytes: 0,
                        pkts: 0,
                        drops: 0,
                        av_delay: "-".to_string(),
                        pk_delay: "-".to_string(),
                    })
                    .collect();
            }
            continue;
        }
        let mut toks = trimmed.split_whitespace();
        let Some(metric) = toks.next() else {
            continue;
        };
        let vals: Vec<&str> = toks.collect();
        if vals.len() != tins.len() {
            continue;
        }
        match metric {
            "pk_delay" => {
                for (t, v) in tins.iter_mut().zip(vals.iter()) {
                    t.pk_delay = (*v).to_string();
                }
            }
            "av_delay" => {
                for (t, v) in tins.iter_mut().zip(vals.iter()) {
                    t.av_delay = (*v).to_string();
                }
            }
            "pkts" => {
                for (t, v) in tins.iter_mut().zip(vals.iter()) {
                    if let Ok(n) = v.parse::<u64>() {
                        t.pkts = n;
                    }
                }
            }
            "bytes" => {
                for (t, v) in tins.iter_mut().zip(vals.iter()) {
                    if let Ok(n) = v.parse::<u64>() {
                        t.bytes = n;
                    }
                }
            }
            "drops" => {
                for (t, v) in tins.iter_mut().zip(vals.iter()) {
                    if let Ok(n) = v.parse::<u64>() {
                        t.drops = n;
                    }
                }
            }
            _ => {}
        }
    }

    if !found || tins.is_empty() {
        return None;
    }
    tins.sort_by_key(|t| cake_tin_rank(&t.cls));
    let dscp_aware = matches!(
        mode.as_str(),
        "diffserv8" | "diffserv4" | "diffserv3" | "precedence"
    );
    Some(CakeQdiscInfo {
        mode,
        dscp_aware,
        tins,
    })
}

fn cake_tins_to_tiers(cake: &CakeQdiscInfo, dir: &str) -> Vec<Value> {
    cake.tins
        .iter()
        .map(|t| {
            let lbl = if t.cls.starts_with("cake:tin") {
                t.name.clone()
            } else {
                t.label.to_string()
            };
            json!({
                "id": t.cls,
                "label": lbl,
                "dir": dir,
                "bytes": t.bytes,
                "pkts": t.pkts,
                "drops": t.drops,
                "overlimits": 0u64,
                "av_delay": t.av_delay,
                "pk_delay": t.pk_delay,
            })
        })
        .collect()
}

/// Parse `tc -s qdisc show dev <iface>` and `tc -s class show dev <iface>` into QoS tier rows.
pub(super) fn parse_tc_output(qdisc_out: &str, class_out: &str, dir: &str) -> Vec<Value> {
    let mut qmap: HashMap<String, TcQdiscStats> = HashMap::new();
    let mut cur_parent: Option<String> = None;

    for line in qdisc_out.lines() {
        if line.starts_with("qdisc ") {
            cur_parent = parse_qdisc_parent(line);
            if let Some(ref p) = cur_parent {
                qmap.entry(p.clone()).or_default();
            }
        }
        if let Some(ref p) = cur_parent {
            let q = qmap.entry(p.clone()).or_default();
            let toks: Vec<&str> = line.split_whitespace().collect();
            for pair in toks.windows(2) {
                if pair[0] == "pk_delay" {
                    q.pk_delay = Some(pair[1].to_string());
                } else if pair[0] == "av_delay" {
                    q.av_delay = Some(pair[1].to_string());
                }
            }
            if toks.len() >= 2 && toks[0] == "drops" {
                if let Ok(dr) = toks[1].parse::<u64>() {
                    q.q_drops = dr;
                }
            }
        }
    }

    struct TcClassRow {
        id: String,
        label: &'static str,
        bytes: u64,
        pkts: u64,
        drops: u64,
        overlimits: u64,
        av_delay: String,
        pk_delay: String,
    }

    let mut rows: Vec<TcClassRow> = Vec::new();
    let mut cur_idx: Option<usize> = None;

    for line in class_out.lines() {
        if line.starts_with("class ") {
            cur_idx = None;
            let mut toks = line.split_whitespace();
            let _kw = toks.next();
            let kind = toks.next();
            let cid = toks.next();
            if kind == Some("hfsc") {
                if let Some(cid) = cid {
                    if let Some(label) = qos_tier_label(cid) {
                        let q = qmap.get(cid);
                        rows.push(TcClassRow {
                            id: cid.to_string(),
                            label,
                            bytes: 0,
                            pkts: 0,
                            drops: 0,
                            overlimits: 0,
                            av_delay: q
                                .and_then(|s| s.av_delay.clone())
                                .unwrap_or_else(|| "-".to_string()),
                            pk_delay: q
                                .and_then(|s| s.pk_delay.clone())
                                .unwrap_or_else(|| "-".to_string()),
                        });
                        cur_idx = Some(rows.len() - 1);
                    }
                }
            }
        } else if let Some(idx) = cur_idx {
            if let Some((b, pk, dr, ov)) = parse_tc_sent_line(line) {
                let row = &mut rows[idx];
                let q_drops = qmap.get(&row.id).map(|q| q.q_drops).unwrap_or(0);
                row.bytes = b;
                row.pkts = pk;
                row.drops = dr.max(q_drops);
                row.overlimits = ov;
                cur_idx = None;
            }
        }
    }

    if rows.is_empty() {
        if let Some(cake) = parse_cake_qdisc(qdisc_out) {
            return cake_tins_to_tiers(&cake, dir);
        }
    }

    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows.into_iter()
        .map(|r| {
            json!({
                "id": r.id,
                "label": r.label,
                "dir": dir,
                "bytes": r.bytes,
                "pkts": r.pkts,
                "drops": r.drops,
                "overlimits": r.overlimits,
                "av_delay": r.av_delay,
                "pk_delay": r.pk_delay,
            })
        })
        .collect()
}

async fn run_tc_show(kind: &str, iface: &str) -> String {
    let fut = Command::new("tc")
        .args(["-s", kind, "show", "dev", iface])
        .output();
    match timeout(Duration::from_millis(1500), fut).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

pub(crate) async fn parse_tc_dir_ex(
    iface: &str,
    dir: &str,
) -> (bool, Option<CakeQdiscInfo>, Vec<Value>) {
    if iface.is_empty() {
        return (false, None, Vec::new());
    }
    let (qdisc_out, class_out) =
        tokio::join!(run_tc_show("qdisc", iface), run_tc_show("class", iface));
    let has_hfsc = qdisc_out.contains("hfsc");
    let cake = if has_hfsc {
        None
    } else {
        parse_cake_qdisc(&qdisc_out)
    };
    let tiers = parse_tc_output(&qdisc_out, &class_out, dir);
    (has_hfsc, cake, tiers)
}

pub(super) fn parse_proc_stat_cpu(raw: &str) -> Option<(u64, u64)> {
    let line = raw
        .lines()
        .find(|l| l.starts_with("cpu ") || l.starts_with("cpu\t"))?;
    let nums: Vec<u64> = line[3..]
        .split_whitespace()
        .take(8)
        .filter_map(|t| t.parse::<u64>().ok())
        .collect();
    if nums.len() < 4 {
        return None;
    }
    let idle_all = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
    let total = nums.iter().copied().fold(0u64, u64::saturating_add);
    Some((total, idle_all))
}

pub(super) fn ipv4_network_cidr(ip: &str, plen: u32) -> String {
    let p = plen.min(32);
    if let Ok(v4) = ip.parse::<std::net::Ipv4Addr>() {
        let mask = if p == 0 { 0u32 } else { u32::MAX << (32 - p) };
        let net = std::net::Ipv4Addr::from(u32::from(v4) & mask);
        format!("{net}/{p}")
    } else {
        format!("{ip}/{p}")
    }
}

pub(super) fn parse_ip_o_4_addrs(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let toks: Vec<&str> = line.split_whitespace().collect();
        for pair in toks.windows(2) {
            if pair[0] == "inet" {
                let cidr = pair[1];
                if let Some((ip_s, plen_s)) = cidr.split_once('/') {
                    if ip_s.parse::<std::net::Ipv4Addr>().is_ok()
                        && plen_s.parse::<u8>().map(|p| p <= 32).unwrap_or(false)
                    {
                        out.push(cidr.to_string());
                    }
                }
            }
        }
    }
    out
}

pub(super) async fn read_wg_live_ipv4(iface: &str) -> Vec<String> {
    if iface.is_empty() {
        return Vec::new();
    }
    let fut = Command::new("ip")
        .args(["-o", "-4", "addr", "show", "dev", iface])
        .output();
    match timeout(Duration::from_millis(1500), fut).await {
        Ok(Ok(out)) if out.status.success() => {
            parse_ip_o_4_addrs(&String::from_utf8_lossy(&out.stdout))
        }
        _ => Vec::new(),
    }
}

pub(super) fn extract_nft_block(doc: &str, kind: &str, name: &str) -> String {
    let needle = format!("{kind} {name} {{");
    let Some(start) = doc.find(&needle) else {
        return String::new();
    };
    let rest = &doc[start..];
    let mut depth = 0i32;
    for (idx, ch) in rest.char_indices() {
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                return rest[..=idx].to_string();
            }
        }
    }
    rest.to_string()
}

pub(super) fn count_ipv4_tokens(s: &str) -> usize {
    s.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .filter(|tok| tok.parse::<std::net::Ipv4Addr>().is_ok())
        .count()
}

pub(crate) fn is_non_proxy_ob(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "" | "direct"
            | "d1rect"
            | "autodirect"
            | "block"
            | "reject"
            | "reject-drop"
            | "dns"
            | "dns-out"
            | "pass"
            | "compatible"
    )
}

pub(super) fn is_info_pseudo_node(name: &str) -> bool {
    let s = name.trim();
    if s.is_empty() {
        return false;
    }
    const RAW_KW: &[&str] = &[
        "剩余流量", "套餐到期", "距离下次重置", "下次重置", "到期时间", "流量重置",
        "重置日", "重置时间", "官网", "订阅", "最新网址", "建议：", "建议:", "请切换",
        "公告", "客服", "续费", "有效期",
    ];
    if RAW_KW.iter().any(|kw| s.contains(kw)) {
        return true;
    }
    let low = s.to_ascii_lowercase();
    const LOW_KW: &[&str] = &[
        "traffic:", "traffic：", "expire:", "expire：", "expired:", "reset:", "reset：",
        "remaining", "bandwidth", "website:", "subscription", "notice:", "support:",
    ];
    LOW_KW.iter().any(|kw| low.contains(kw))
}

fn strip_byte_quantities(up: &str) -> String {
    let bytes = up.as_bytes();
    let mut out = String::with_capacity(up.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                j += 1;
            }
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && matches!(bytes[j], b'K' | b'M' | b'G' | b'T' | b'P' | b'E') {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'B' {
                out.push(' ');
                i = j + 1;
                continue;
            }
        }
        let ch = up[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn has_bracketed_gb(cleaned: &str) -> bool {
    for (open, close) in [("[", "]"), ("(", ")"), ("【", "】")] {
        let mut rest = cleaned;
        while let Some(pos) = rest.find(open) {
            let after_open = &rest[pos + open.len()..];
            if let Some(end) = after_open.find(close) {
                if after_open[..end].trim() == "GB" {
                    return true;
                }
            }
            rest = after_open;
        }
    }
    false
}

fn has_digit_gb(up: &str) -> bool {
    let b = up.as_bytes();
    for (idx, _) in up.match_indices("GB") {
        let mut k = idx;
        while k > 0 && (b[k - 1].is_ascii_digit() || b[k - 1] == b'.' || b[k - 1].is_ascii_whitespace()) {
            k -= 1;
        }
        // Check if the prefix [k..idx] starts with (or contains) a digit matching `%d[%d%.%s]*GB`.
        if b[k..idx].iter().any(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    false
}

fn has_explicit_gb_tag(up: &str) -> bool {
    let b = up.as_bytes();
    for (idx, _) in up.match_indices("GB") {
        let after = idx + 2;
        if after >= b.len() {
            continue;
        }
        let after_ok = matches!(b[after], b'-' | b'_' | b'|' | b'0'..=b'9');
        if !after_ok {
            continue;
        }
        if idx == 0 {
            return true;
        }
        let prev = b[idx - 1];
        if !(prev.is_ascii_digit() || prev == b'.' || prev.is_ascii_whitespace()) {
            return true;
        }
    }
    false
}

fn has_guarded_gb_tag(up: &str) -> bool {
    let cleaned = strip_byte_quantities(up);
    if has_bracketed_gb(&cleaned) {
        return true;
    }
    let padded = format!(" {cleaned} ");
    let pb = padded.as_bytes();
    let mut matched_boundary = false;
    for (idx, _) in padded.match_indices("GB") {
        if idx > 0 && idx + 2 < pb.len() {
            let before = pb[idx - 1];
            let after = pb[idx + 2];
            if !before.is_ascii_alphanumeric()
                && (matches!(after, b'-' | b'_' | b'|' | b'0'..=b'9') || after.is_ascii_whitespace())
            {
                matched_boundary = true;
                break;
            }
        }
    }
    if matched_boundary {
        return !has_digit_gb(up) || has_explicit_gb_tag(up);
    }
    false
}

pub(super) fn infer_node_cc(name: &str) -> &'static str {
    if name.is_empty() {
        return "";
    }
    const FLAGS: &[(&str, &str)] = &[
        ("🇭🇰", "HK"), ("🇹🇼", "TW"), ("🇲🇴", "MO"), ("🇯🇵", "JP"), ("🇸🇬", "SG"), ("🇰🇷", "KR"), ("🇺🇸", "US"), ("🇩🇪", "DE"),
        ("🇬🇧", "GB"), ("🇫🇷", "FR"), ("🇳🇱", "NL"), ("🇨🇦", "CA"), ("🇦🇺", "AU"), ("🇮🇳", "IN"), ("🇷🇺", "RU"), ("🇹🇷", "TR"),
        ("🇧🇷", "BR"), ("🇲🇾", "MY"), ("🇹🇭", "TH"), ("🇻🇳", "VN"), ("🇵🇭", "PH"), ("🇮🇩", "ID"), ("🇦🇪", "AE"), ("🇨🇭", "CH"),
        ("🇸🇪", "SE"), ("🇫🇮", "FI"), ("🇳🇴", "NO"), ("🇮🇹", "IT"), ("🇪🇸", "ES"), ("🇵🇱", "PL"), ("🇮🇪", "IE"), ("🇮🇱", "IL"),
        ("🇿🇦", "ZA"), ("🇨🇱", "CL"), ("🇦🇷", "AR"), ("🇨🇴", "CO"), ("🇸🇦", "SA"), ("🇺🇦", "UA"), ("🇳🇿", "NZ"),
    ];
    for &(flag, cc) in FLAGS {
        if name.contains(flag) {
            return cc;
        }
    }
    let low = name.to_ascii_lowercase();
    const KWS: &[(&str, &[&str])] = &[
        ("HK", &["香港", "hong kong", "hongkong"]),
        ("TW", &["台湾", "台灣", "台北", "臺北", "taiwan", "taipei"]),
        ("MO", &["澳门", "澳門", "macau", "macao"]),
        ("JP", &["日本", "东京", "東京", "大阪", "japan", "tokyo", "osaka"]),
        ("SG", &["新加坡", "狮城", "獅城", "singapore"]),
        ("KR", &["韩国", "韓國", "首尔", "首爾", "korea", "seoul"]),
        ("US", &["美国", "美國", "洛杉矶", "洛杉磯", "圣何塞", "聖何塞", "西雅图", "西雅圖", "硅谷", "纽约", "紐約", "united states", "los angeles", "san jose", "seattle", "new york", "silicon valley"]),
        ("DE", &["德国", "德國", "法兰克福", "法蘭克福", "germany", "frankfurt"]),
        ("GB", &["英国", "英國", "伦敦", "倫敦", "united kingdom", "britain", "london", "england"]),
        ("FR", &["法国", "法國", "巴黎", "france", "paris"]),
        ("NL", &["荷兰", "荷蘭", "阿姆斯特丹", "netherlands", "amsterdam"]),
        ("CA", &["加拿大", "多伦多", "温哥华", "canada", "toronto", "vancouver"]),
        ("AU", &["澳大利亚", "澳洲", "悉尼", "墨尔本", "australia", "sydney", "melbourne"]),
        ("IN", &["印度", "孟买", "india", "mumbai"]),
        ("RU", &["俄罗斯", "俄羅斯", "莫斯科", "russia", "moscow"]),
        ("TR", &["土耳其", "伊斯坦布尔", "turkey", "istanbul"]),
        ("BR", &["巴西", "圣保罗", "brazil"]),
        ("MY", &["马来西亚", "馬來西亞", "吉隆坡", "malaysia"]),
        ("TH", &["泰国", "泰國", "曼谷", "thailand", "bangkok"]),
        ("VN", &["越南", "河内", "胡志明", "vietnam"]),
        ("PH", &["菲律宾", "菲律賓", "马尼拉", "philippines", "manila"]),
        ("ID", &["印度尼西亚", "印尼", "雅加达", "indonesia", "jakarta"]),
        ("AE", &["阿联酋", "阿聯酋", "迪拜", "dubai"]),
        ("CH", &["瑞士", "苏黎世", "switzerland", "zurich"]),
        ("SE", &["瑞典", "斯德哥尔摩", "sweden", "stockholm"]),
        ("FI", &["芬兰", "赫尔辛基", "finland", "helsinki"]),
        ("NO", &["挪威", "奥斯陆", "norway", "oslo"]),
        ("IT", &["意大利", "米兰", "罗马", "italy", "milan"]),
        ("ES", &["西班牙", "马德里", "spain", "madrid"]),
        ("PL", &["波兰", "华沙", "poland", "warsaw"]),
        ("IE", &["爱尔兰", "都柏林", "ireland", "dublin"]),
        ("IL", &["以色列", "特拉维夫", "israel"]),
        ("ZA", &["南非", "约翰内斯堡", "south africa", "johannesburg"]),
        ("CL", &["智利", "圣地亚哥", "chile"]),
        ("AR", &["阿根廷", "argentina"]),
        ("CO", &["哥伦比亚", "波哥大", "colombia"]),
        ("SA", &["沙特", "吉达", "saudi"]),
        ("UA", &["乌克兰", "基辅", "ukraine"]),
        ("NZ", &["新西兰", "奥克兰", "new zealand"]),
    ];
    for &(cc, words) in KWS {
        if words.iter().any(|w| low.contains(w)) {
            return cc;
        }
    }
    let up_raw = name.to_ascii_uppercase();
    let padded = format!(" {up_raw} ");
    const TOKENS: &[(&str, &[&str])] = &[
        ("HK", &["HKG", "HK"]),
        ("TW", &["TPE", "KHH", "TWN", "TW"]),
        ("MO", &["MFM", "MO"]),
        ("JP", &["TYO", "OSA", "NRT", "KIX", "JPN", "JP"]),
        ("SG", &["SIN", "SGP", "SG"]),
        ("KR", &["ICN", "SEL", "KOR", "KR"]),
        ("US", &["USA", "LAX", "SJC", "SEA", "NYC", "DFW", "ORD", "US"]),
        ("DE", &["FRA", "DEU", "DE"]),
        ("GB", &["UK", "LON", "LHR", "GBR"]),
        ("FR", &["CDG", "FR"]),
        ("NL", &["AMS", "NLD", "NL"]),
        ("CA", &["YYZ", "YVR", "CA"]),
        ("AU", &["SYD", "MEL", "AUS", "AU"]),
        ("IN", &["BOM", "IND"]),
        ("RU", &["MOW", "SVO", "RUS", "RU"]),
        ("TR", &["IST", "TUR", "TR"]),
        ("BR", &["GRU", "BRA", "BR"]),
        ("MY", &["KUL", "MYS", "MY"]),
        ("TH", &["BKK", "THA", "TH"]),
        ("VN", &["SGN", "HAN", "VNM", "VN"]),
        ("PH", &["MNL", "PHL", "PH"]),
        ("ID", &["CGK", "IDN"]),
        ("AE", &["DXB", "UAE", "AE"]),
        ("CH", &["ZRH", "CH"]),
        ("SE", &["ARN"]),
        ("FI", &["HEL"]),
        ("NO", &["OSL"]),
        ("IT", &["MXP"]),
        ("ES", &["MAD"]),
        ("PL", &["WAW"]),
        ("IE", &["DUB"]),
        ("IL", &["TLV"]),
        ("ZA", &["JNB"]),
    ];
    for &(cc, toks) in TOKENS {
        for &tok in toks {
            if contains_ascii_word(&padded, tok) {
                return cc;
            }
        }
    }
    if has_guarded_gb_tag(&up_raw) {
        return "GB";
    }
    ""
}

fn contains_ascii_word(haystack: &str, token: &str) -> bool {
    let bytes = haystack.as_bytes();
    let tlen = token.len();
    for (idx, _) in haystack.match_indices(token) {
        let before_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphabetic();
        let after_ok = idx + tlen >= bytes.len() || !bytes[idx + tlen].is_ascii_alphabetic();
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

pub(crate) fn top_hosts_pairs(map: &HashMap<String, u64>, limit: usize) -> Vec<(String, u64)> {
    let mut pairs: Vec<(String, u64)> = map
        .iter()
        .filter(|(_, &b)| b > 0)
        .map(|(k, &b)| (k.clone(), b))
        .collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    pairs.truncate(limit);
    pairs
}

pub(crate) fn top_hosts_json(map: &HashMap<String, u64>, limit: usize) -> Vec<Value> {
    top_hosts_pairs(map, limit)
        .into_iter()
        .map(|(host, bytes)| json!({ "host": host, "bytes": bytes }))
        .collect()
}
