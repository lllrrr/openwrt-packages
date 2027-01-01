//! Strictly read-only M2 DNS, Ingress, and Security Audit RPC handlers
//! (`impl ZoraDispatcher` methods) with 1:1 v3 Lua parity.
//!
//! STRICT M2 INVARIANTS:
//! - Zero disk writes anywhere (`/etc/zora/*`, `/tmp/zora-*`, `domains.meta.json`, etc.).
//! - Zero shell forks (`logread`, `nft`, `uci`).
//! - Zero multi-MB `serde_json::Value` DOM allocations: `domains.json`, `blocked_ips.json`,
//!   and `zora-dns-ips.json` are streamed via typed `BufReader` + custom `serde::de::Visitor`.

use std::cmp::{Ordering, Reverse};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{self, AtomicUsize};
use std::sync::{Arc, OnceLock, RwLock};

use serde::de::{self, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::params::{param_i64, param_str, param_usize};
use crate::rpc::{check_dnssec_proxy, val_u64, DeviceRow, ZoraDispatcher};
use crate::state::{
    clean_geo_ip, de_id_or_empty, de_map_or_empty, de_opt_bool, de_opt_id, de_opt_string,
    de_opt_u64_lenient, de_string_or_default, de_u64_lenient, de_u64_map_or_empty, de_vec_or_empty,
    is_private_or_special_ip, now_unix_secs, read_dhcp_leases, read_json_typed, read_meminfo,
    read_storage_policy, read_string_bounded, read_uci_option, read_uci_static_hosts, MaybeObj,
};

const STREAM_BUF_BYTES: usize = 32 * 1024;
/// Safety cap for streaming huge domain/IP files (150k domains can exceed 8 MiB).
const MAX_STREAM_JSON_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RECENT_HITS: usize = 300;
const BLOCKAUDIT_MAX_BYTES: usize = 512 * 1024;
const LOGIN_LOG_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// Safe serialized response ceiling for `loglist` under `UBUS_MAX_MSGLEN` (1 MiB).
const LOGLIST_MAX_PAYLOAD_BYTES: usize = 800 * 1024;
/// Maximum distinct `domains.json` paths cached in-process (production uses 1; tests stay bounded).
const DOMAIN_ATTR_CACHE_MAX_PATHS: usize = 8;
const IP_CATS: [&str; 9] = [
    "feed", "ssh", "web", "auto", "manual", "schedule", "panic", "import", "other",
];

// =============================================================================
// Shared Typed Deserializers & Zero-DOM Streaming Helpers
// =============================================================================

fn stream_json_seed<T, S>(path: &Path, seed: S) -> Option<T>
where
    S: for<'de> DeserializeSeed<'de, Value = T>,
{
    let file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_STREAM_JSON_BYTES {
        return None;
    }
    let reader = BufReader::with_capacity(STREAM_BUF_BYTES, file);
    let mut de = serde_json::Deserializer::from_reader(reader);
    seed.deserialize(&mut de).ok()
}

#[derive(Debug, Default, Deserialize)]
struct FeedSlim {
    #[serde(default, deserialize_with = "de_id_or_empty")]
    id: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
}

#[derive(Debug, Default, Deserialize)]
struct FeedsDocSlim {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    feeds: Vec<MaybeObj<FeedSlim>>,
}

#[derive(Deserialize)]
struct NftListDoc {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    nftables: Vec<NftListItem>,
}

#[derive(Deserialize)]
struct NftListItem {
    #[serde(default)]
    set: Option<NftSetObj>,
}

#[derive(Deserialize)]
struct NftSetObj {
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    elem: Vec<NftSetElemEntry>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum NftSetElemEntry {
    Wrapped { elem: NftElemObj },
    Prefix { prefix: NftPrefixObj },
    Addr(String),
    Other(#[allow(dead_code)] IgnoredAny),
}

#[derive(Deserialize)]
struct NftElemObj {
    val: NftElemVal,
    #[serde(default)]
    counter: Option<NftCounterObj>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum NftElemVal {
    Addr(String),
    Prefix { prefix: NftPrefixObj },
    Other(#[allow(dead_code)] IgnoredAny),
}

#[derive(Deserialize)]
struct NftPrefixObj {
    #[serde(default, deserialize_with = "de_string_or_default")]
    addr: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    len: u64,
}

#[derive(Deserialize)]
struct NftCounterObj {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    packets: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    bytes: u64,
}

/// Parses `nft -j list set inet zora_block blocked_ip4|blocked_ip6` JSON into
/// `ip_or_cidr -> (drop_packets, drop_bytes)`.
fn parse_nft_set_counters_json(raw: &str, out: &mut HashMap<String, (u64, u64)>) {
    let Ok(doc) = serde_json::from_str::<NftListDoc>(raw) else {
        return;
    };
    for item in doc.nftables {
        let Some(set) = item.set else {
            continue;
        };
        if set.name != "blocked_ip4" && set.name != "blocked_ip6" {
            continue;
        }
        for entry in set.elem {
            match entry {
                NftSetElemEntry::Wrapped { elem } => {
                    let addr = match elem.val {
                        NftElemVal::Addr(ip) if !ip.is_empty() => ip,
                        NftElemVal::Prefix { prefix } if !prefix.addr.is_empty() => {
                            format!("{}/{}", prefix.addr, prefix.len)
                        }
                        NftElemVal::Addr(_)
                        | NftElemVal::Prefix { .. }
                        | NftElemVal::Other(_) => continue,
                    };
                    let (packets, bytes) = elem
                        .counter
                        .map(|c| (c.packets, c.bytes))
                        .unwrap_or((0, 0));
                    out.insert(addr, (packets, bytes));
                }
                NftSetElemEntry::Prefix { prefix } if !prefix.addr.is_empty() => {
                    let addr = format!("{}/{}", prefix.addr, prefix.len);
                    out.entry(addr).or_insert((0, 0));
                }
                NftSetElemEntry::Addr(ip) if !ip.is_empty() => {
                    out.entry(ip).or_insert((0, 0));
                }
                NftSetElemEntry::Prefix { .. }
                | NftSetElemEntry::Addr(_)
                | NftSetElemEntry::Other(_) => {}
            }
        }
    }
}

fn read_nft_ip_counters(need_v4: bool, need_v6: bool) -> HashMap<String, (u64, u64)> {
    let mut out = HashMap::new();
    for (set_name, needed) in [("blocked_ip4", need_v4), ("blocked_ip6", need_v6)] {
        if !needed {
            continue;
        }
        let Ok(output) = std::process::Command::new("nft")
            .args(["-j", "list", "set", "inet", "zora_block", set_name])
            .output()
        else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        if let Ok(raw) = std::str::from_utf8(&output.stdout) {
            parse_nft_set_counters_json(raw, &mut out);
        }
    }
    out
}

fn load_feed_names(path: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(doc) = read_json_typed::<FeedsDocSlim>(path) else {
        return out;
    };
    for f in doc.feeds.into_iter().filter_map(|m| m.0) {
        if !f.id.is_empty() {
            out.insert(f.id, f.name);
        }
    }
    out
}

fn normalize_hits_range(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1h" => "1h",
        "7d" => "7d",
        "30d" => "30d",
        "all" => "all",
        _ => "24h",
    }
}

fn adaptive_max_domains_for_kb(total_kb: u64) -> usize {
    if total_kb == 0 {
        30_000
    } else if total_kb < 262_144 {
        15_000
    } else if total_kb < 524_288 {
        30_000
    } else if total_kb < 1_048_576 {
        60_000
    } else {
        150_000
    }
}

/// Match `domain` or any parent suffix against `set` (lowercased keys).
fn match_suffix<'a>(set: &HashSet<String>, domain: &'a str) -> Option<&'a str> {
    if set.is_empty() || domain.is_empty() {
        return None;
    }
    let mut cur = domain;
    loop {
        if set.contains(cur) {
            return Some(cur);
        }
        let dot = cur.find('.')?;
        cur = &cur[dot + 1..];
        if cur.is_empty() {
            return None;
        }
    }
}

fn ip_category(source: &str, reason: Option<&str>) -> &'static str {
    match source {
        "auto" => match reason {
            Some("ssh") => "ssh",
            Some("web") => "web",
            _ => "auto",
        },
        "watchdog" => "import",
        "feed" => "feed",
        "schedule" => "schedule",
        "panic" => "panic",
        "manual" => "manual",
        _ => "other",
    }
}

// =============================================================================
// 1 & 2. domainhits / dnsradar Typed Stores & Streaming Top-15 DNS Sample Reader
// =============================================================================

#[derive(Debug, Default, Deserialize)]
struct DomainMetaSlim {
    #[serde(default, deserialize_with = "de_opt_bool")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    paused_until: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    src_mtime: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    src_size: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    src_ino: u64,
}

#[derive(Debug, Default, Deserialize)]
struct DnsHourBucket {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    total: u64,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    d: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    c: HashMap<String, u64>,
}

#[derive(Debug, Default, Deserialize)]
struct DnsHitRecord {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    ts: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    domain: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    rule: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    source: String,
    #[serde(default, deserialize_with = "de_id_or_empty")]
    feed: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    feed_name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    blocked_by: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    mode: String,
}

#[derive(Debug, Default, Deserialize)]
struct DnsHitsStore {
    #[serde(default, deserialize_with = "de_map_or_empty")]
    hours: HashMap<String, MaybeObj<DnsHourBucket>>,
    #[serde(default, alias = "hits", deserialize_with = "de_vec_or_empty")]
    recent: Vec<MaybeObj<DnsHitRecord>>,
}

#[derive(Debug, Clone)]
struct HitAttr {
    rule: String,
    source: String,
    feed: String,
    feed_name: String,
    blocked_by: String,
    mode: String,
}

fn make_hit_attr(rec: &DnsHitRecord, feed_names: &HashMap<String, String>) -> HitAttr {
    let source = if rec.source.is_empty() {
        "manual".to_string()
    } else {
        rec.source.clone()
    };
    let rule = if rec.rule.is_empty() {
        rec.domain.clone()
    } else {
        rec.rule.clone()
    };
    let mode = if rec.mode.is_empty() {
        "suffix".to_string()
    } else {
        rec.mode.clone()
    };
    let mut feed_name = rec.feed_name.clone();
    let mut blocked_by = if rec.blocked_by.is_empty() {
        "manual".to_string()
    } else {
        rec.blocked_by.clone()
    };
    if source == "feed" && !rec.feed.is_empty() {
        if let Some(fname) = feed_names.get(&rec.feed).filter(|s| !s.is_empty()) {
            feed_name = fname.clone();
            blocked_by = fname.clone();
        }
    }
    HitAttr {
        rule,
        source,
        feed: rec.feed.clone(),
        feed_name,
        blocked_by,
        mode,
    }
}

#[derive(Debug, Default, Deserialize)]
struct DnsIpEntry {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    t: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    h: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    a: Option<String>,
}

#[derive(Debug, Clone)]
struct DnsLearnedCandidate {
    ts: u64,
    ip: String,
    host: String,
    app_hint: Option<String>,
}

struct DnsIpsStreamOut {
    count: usize,
    top: Vec<DnsLearnedCandidate>,
    seen_ebpf_ips: HashSet<String>,
}

struct DnsIpsSeed<'a> {
    cap: usize,
    ebpf_ips: &'a HashSet<String>,
}

impl<'de> DeserializeSeed<'de> for DnsIpsSeed<'_> {
    type Value = DnsIpsStreamOut;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for DnsIpsSeed<'_> {
    type Value = DnsIpsStreamOut;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a zora-dns-ips.json map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut count = 0usize;
        let mut top: Vec<DnsLearnedCandidate> = Vec::with_capacity(self.cap.saturating_mul(2) + 2);
        let mut seen_ebpf_ips = HashSet::new();
        let compact_at = self.cap.saturating_mul(2).max(32);

        while let Some((ip, maybe)) = map.next_entry::<String, MaybeObj<DnsIpEntry>>()? {
            count += 1;
            if self.ebpf_ips.contains(&ip) {
                seen_ebpf_ips.insert(ip.clone());
            }
            if let Some(e) = maybe.0 {
                top.push(DnsLearnedCandidate {
                    ts: e.t,
                    ip,
                    host: e.h,
                    app_hint: e.a,
                });
                if top.len() >= compact_at {
                    top.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.ip.cmp(&b.ip)));
                    top.truncate(self.cap);
                }
            }
        }
        top.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.ip.cmp(&b.ip)));
        top.truncate(self.cap);
        Ok(DnsIpsStreamOut {
            count,
            top,
            seen_ebpf_ips,
        })
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(DnsIpsStreamOut {
            count: 0,
            top: Vec::new(),
            seen_ebpf_ips: HashSet::new(),
        })
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DnsIpsStreamOut {
            count: 0,
            top: Vec::new(),
            seen_ebpf_ips: HashSet::new(),
        })
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        self.visit_unit()
    }
}

// =============================================================================
// 3. domainlist Zero-DOM Streaming Visitor (150k+ entries in O(limit) RAM)
// =============================================================================

#[derive(Debug, Default, Deserialize)]
struct DomainObjMeta {
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    since: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_string")]
    note: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    source: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    feed: Option<String>,
}

/// Decodes compact feed entries (`"1"` or `2`) and full table entries without a `Value` DOM.
#[derive(Debug)]
struct DomainRawEntry {
    since: Option<u64>,
    note: Option<String>,
    source: String,
    feed: Option<String>,
    is_feed: bool,
}

impl<'de> Deserialize<'de> for DomainRawEntry {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        struct RawVisitor;
        impl<'de> Visitor<'de> for RawVisitor {
            type Value = DomainRawEntry;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a domain entry object, feed id string/number, or scalar")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                let m = DomainObjMeta::deserialize(de::value::MapAccessDeserializer::new(map))?;
                let source = m
                    .source
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "manual".to_string());
                let is_feed = source == "feed";
                Ok(DomainRawEntry {
                    since: m.since,
                    note: m.note,
                    source,
                    feed: m.feed,
                    is_feed,
                })
            }

            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(DomainRawEntry {
                    since: Some(0),
                    note: Some(String::new()),
                    source: "feed".to_string(),
                    feed: Some(v.to_owned()),
                    is_feed: true,
                })
            }

            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(DomainRawEntry {
                    since: Some(0),
                    note: Some(String::new()),
                    source: "feed".to_string(),
                    feed: Some(v),
                    is_feed: true,
                })
            }

            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(DomainRawEntry {
                    since: Some(0),
                    note: Some(String::new()),
                    source: "feed".to_string(),
                    feed: Some(v.to_string()),
                    is_feed: true,
                })
            }

            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(DomainRawEntry {
                    since: Some(0),
                    note: Some(String::new()),
                    source: "feed".to_string(),
                    feed: Some(v.to_string()),
                    is_feed: true,
                })
            }

            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Ok(DomainRawEntry {
                    since: Some(0),
                    note: Some(String::new()),
                    source: "feed".to_string(),
                    feed: v.is_finite().then(|| v.to_string()),
                    is_feed: true,
                })
            }

            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(DomainRawEntry {
                    since: None,
                    note: None,
                    source: "manual".to_string(),
                    feed: None,
                    is_feed: false,
                })
            }

            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                self.visit_bool(false)
            }

            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                self.visit_bool(false)
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(DomainRawEntry {
                    since: None,
                    note: None,
                    source: "manual".to_string(),
                    feed: None,
                    is_feed: false,
                })
            }
        }
        de.deserialize_any(RawVisitor)
    }
}

#[derive(Debug)]
struct DomainCandidate {
    domain: String,
    since: Option<u64>,
    note: Option<String>,
    source: String,
    feed: Option<String>,
}

fn cmp_domain_cand(a: &DomainCandidate, b: &DomainCandidate) -> Ordering {
    b.since
        .unwrap_or(0)
        .cmp(&a.since.unwrap_or(0))
        .then_with(|| a.domain.cmp(&b.domain))
}

fn push_bounded_domain(buf: &mut Vec<DomainCandidate>, item: DomainCandidate, limit: usize) {
    let compact_at = limit.saturating_mul(2).max(64);
    buf.push(item);
    if buf.len() >= compact_at {
        buf.sort_by(cmp_domain_cand);
        buf.truncate(limit);
    }
}

#[derive(Debug, Default, Deserialize)]
struct AllowMeta {
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    since: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_string")]
    note: Option<String>,
}

#[derive(Debug)]
struct AllowItem {
    name: String,
    since: Option<u64>,
    note: Option<String>,
}

#[derive(Default)]
struct DomainListStreamResult {
    enabled: bool,
    paused_until: u64,
    count: usize,
    matched: usize,
    buckets: [Vec<DomainCandidate>; 5],
    allow: Vec<AllowItem>,
}

struct DomainNamesSeed<'a> {
    query: &'a str,
    dot_q: &'a str,
    limit: usize,
}

#[derive(Default)]
struct DomainNamesOut {
    count: usize,
    matched: usize,
    buckets: [Vec<DomainCandidate>; 5],
}

impl<'de> DeserializeSeed<'de> for DomainNamesSeed<'_> {
    type Value = DomainNamesOut;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for DomainNamesSeed<'_> {
    type Value = DomainNamesOut;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domains.json names map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = DomainNamesOut::default();
        while let Some((name, raw)) = map.next_entry::<String, DomainRawEntry>()? {
            out.count += 1;
            if self.query.is_empty() {
                out.matched += 1;
                let idx = if raw.is_feed { 1 } else { 0 };
                // When manual bucket is already full, feed entries can never displace manual entries.
                if idx == 1 && out.buckets[0].len() >= self.limit {
                    continue;
                }
                push_bounded_domain(
                    &mut out.buckets[idx],
                    DomainCandidate {
                        domain: name,
                        since: raw.since,
                        note: raw.note,
                        source: raw.source,
                        feed: raw.feed,
                    },
                    self.limit,
                );
            } else {
                let ld = name.to_ascii_lowercase();
                if ld.contains(self.query) {
                    out.matched += 1;
                    let idx = if ld == self.query {
                        0
                    } else if ld.len() > self.dot_q.len() && ld.ends_with(self.dot_q) {
                        if raw.is_feed { 2 } else { 1 }
                    } else if raw.is_feed {
                        4
                    } else {
                        3
                    };
                    push_bounded_domain(
                        &mut out.buckets[idx],
                        DomainCandidate {
                            domain: name,
                            since: raw.since,
                            note: raw.note,
                            source: raw.source,
                            feed: raw.feed,
                        },
                        self.limit,
                    );
                }
            }
        }
        Ok(out)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(DomainNamesOut::default())
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DomainNamesOut::default())
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DomainNamesOut::default())
    }
}

struct DomainAllowSeed;

impl<'de> DeserializeSeed<'de> for DomainAllowSeed {
    type Value = Vec<AllowItem>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for DomainAllowSeed {
    type Value = Vec<AllowItem>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domains.json allow map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = Vec::new();
        while let Some((name, maybe)) = map.next_entry::<String, MaybeObj<AllowMeta>>()? {
            let meta = maybe.0.unwrap_or_default();
            out.push(AllowItem {
                name,
                since: meta.since,
                note: meta.note,
            });
        }
        Ok(out)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Vec::new())
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(Vec::new())
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(Vec::new())
    }
}

struct DomainDocSeed<'a> {
    query: &'a str,
    dot_q: &'a str,
    limit: usize,
}

impl<'de> DeserializeSeed<'de> for DomainDocSeed<'_> {
    type Value = DomainListStreamResult;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for DomainDocSeed<'_> {
    type Value = DomainListStreamResult;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domains.json root object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut res = DomainListStreamResult {
            enabled: true,
            ..Default::default()
        };
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "enabled" => {
                    let v = map.next_value_seed(OptBoolSeed)?;
                    if let Some(b) = v {
                        res.enabled = b;
                    }
                }
                "paused_until" => {
                    res.paused_until = map.next_value_seed(LenientU64Seed)?;
                }
                "names" => {
                    let n = map.next_value_seed(DomainNamesSeed {
                        query: self.query,
                        dot_q: self.dot_q,
                        limit: self.limit,
                    })?;
                    res.count = n.count;
                    res.matched = n.matched;
                    res.buckets = n.buckets;
                }
                "allow" => {
                    res.allow = map.next_value_seed(DomainAllowSeed)?;
                }
                _ => {
                    let _ = map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(res)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(DomainListStreamResult {
            enabled: true,
            ..Default::default()
        })
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DomainListStreamResult {
            enabled: true,
            ..Default::default()
        })
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        self.visit_unit()
    }
}

struct OptBoolSeed;
impl<'de> DeserializeSeed<'de> for OptBoolSeed {
    type Value = Option<bool>;
    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de_opt_bool(de)
    }
}

struct LenientU64Seed;
impl<'de> DeserializeSeed<'de> for LenientU64Seed {
    type Value = u64;
    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de_u64_lenient(de)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DomainAttrFull {
    source: String,
    feed: Option<String>,
    note: Option<String>,
    is_feed: bool,
}

/// Compact representation of a `domains.json` rule for DNS hit attribution.
/// Keeps 113k+ feed entries allocation-free by interning feed IDs into a `u16` index.
#[derive(Debug, Clone, PartialEq, Eq)]
enum CompactDomainAttr {
    FeedId(u16),
    ManualPlain,
    Full(Box<DomainAttrFull>),
}

#[derive(Debug)]
struct CachedDomainAttribution {
    file_len: u64,
    modified_unix_nanos: i128,
    ino: u64,
    last_used: AtomicUsize,
    feed_ids: Vec<String>,
    rules: HashMap<Box<str>, CompactDomainAttr>,
}

impl CachedDomainAttribution {
    fn lookup_attr(&self, dm: &str, feed_names: &HashMap<String, String>) -> Option<HitAttr> {
        if self.rules.is_empty() || dm.is_empty() {
            return None;
        }
        let ld_owned;
        let mut cur = if dm.bytes().any(|b| b.is_ascii_uppercase()) {
            ld_owned = dm.to_ascii_lowercase();
            ld_owned.as_str()
        } else {
            dm
        };
        loop {
            if let Some(entry) = self.rules.get(cur) {
                let (source, feed_id, note, is_feed): (&str, &str, &str, bool) = match entry {
                    CompactDomainAttr::FeedId(idx) => (
                        "feed",
                        self.feed_ids
                            .get(*idx as usize)
                            .map(String::as_str)
                            .unwrap_or(""),
                        "",
                        true,
                    ),
                    CompactDomainAttr::ManualPlain => ("manual", "", "", false),
                    CompactDomainAttr::Full(full) => (
                        full.source.as_str(),
                        full.feed.as_deref().unwrap_or(""),
                        full.note.as_deref().unwrap_or(""),
                        full.is_feed,
                    ),
                };
                let feed_name = feed_names.get(feed_id).cloned().unwrap_or_default();
                let blocked_by = if is_feed {
                    if !feed_name.is_empty() {
                        feed_name.clone()
                    } else if !note.is_empty() {
                        note.strip_prefix("feed:")
                            .unwrap_or(note)
                            .trim()
                            .to_string()
                    } else if !feed_id.is_empty() {
                        format!("Feed #{feed_id}")
                    } else {
                        "feed".to_string()
                    }
                } else if !note.is_empty() {
                    format!("manual: {note}")
                } else {
                    "manual".to_string()
                };
                return Some(HitAttr {
                    rule: cur.to_string(),
                    source: source.to_string(),
                    feed: feed_id.to_string(),
                    feed_name,
                    blocked_by,
                    mode: "suffix".to_string(),
                });
            }
            let dot = cur.find('.')?;
            cur = &cur[dot + 1..];
            if cur.is_empty() {
                return None;
            }
        }
    }
}

#[derive(Default)]
struct FeedInterner {
    by_id: HashMap<String, u16>,
    ids: Vec<String>,
}

impl FeedInterner {
    fn intern(&mut self, id: &str) -> Option<u16> {
        if let Some(&idx) = self.by_id.get(id) {
            return Some(idx);
        }
        let idx = u16::try_from(self.ids.len()).ok()?;
        self.ids.push(id.to_owned());
        self.by_id.insert(id.to_owned(), idx);
        Some(idx)
    }

    fn into_vec(self) -> Vec<String> {
        self.ids
    }
}

struct CompactDomainAttrSeed<'a>(&'a mut FeedInterner);

impl<'de> DeserializeSeed<'de> for CompactDomainAttrSeed<'_> {
    type Value = CompactDomainAttr;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for CompactDomainAttrSeed<'_> {
    type Value = CompactDomainAttr;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domain entry object, feed id string/number, or scalar")
    }

    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
        let m = DomainObjMeta::deserialize(de::value::MapAccessDeserializer::new(map))?;
        let source = m
            .source
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "manual".to_string());
        let is_feed = source == "feed";
        let note_empty = m.note.as_deref().is_none_or(str::is_empty);
        if is_feed && note_empty {
            if let Some(fid) = m.feed.as_deref() {
                if let Some(idx) = self.0.intern(fid) {
                    return Ok(CompactDomainAttr::FeedId(idx));
                }
            }
        } else if source == "manual" && m.feed.is_none() && note_empty {
            return Ok(CompactDomainAttr::ManualPlain);
        }
        Ok(CompactDomainAttr::Full(Box::new(DomainAttrFull {
            source,
            feed: m.feed,
            note: m.note,
            is_feed,
        })))
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        if let Some(idx) = self.0.intern(v) {
            Ok(CompactDomainAttr::FeedId(idx))
        } else {
            Ok(CompactDomainAttr::Full(Box::new(DomainAttrFull {
                source: "feed".to_string(),
                feed: Some(v.to_owned()),
                note: Some(String::new()),
                is_feed: true,
            })))
        }
    }

    fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
        self.visit_str(&v)
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        self.visit_str(&v.to_string())
    }

    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        self.visit_str(&v.to_string())
    }

    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
        if v.is_finite() {
            self.visit_str(&v.to_string())
        } else {
            Ok(CompactDomainAttr::Full(Box::new(DomainAttrFull {
                source: "feed".to_string(),
                feed: None,
                note: Some(String::new()),
                is_feed: true,
            })))
        }
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(CompactDomainAttr::ManualPlain)
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(CompactDomainAttr::ManualPlain)
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(CompactDomainAttr::ManualPlain)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(CompactDomainAttr::ManualPlain)
    }
}

struct AttributionNamesSeed;

impl<'de> DeserializeSeed<'de> for AttributionNamesSeed {
    type Value = (Vec<String>, HashMap<Box<str>, CompactDomainAttr>);

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for AttributionNamesSeed {
    type Value = (Vec<String>, HashMap<Box<str>, CompactDomainAttr>);

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("domains.json names map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut interner = FeedInterner::default();
        let mut rules: HashMap<Box<str>, CompactDomainAttr> = HashMap::new();
        while let Some(k) = map.next_key::<String>()? {
            let attr = map.next_value_seed(CompactDomainAttrSeed(&mut interner))?;
            let lk = if k.bytes().any(|b| b.is_ascii_uppercase()) {
                k.to_ascii_lowercase().into_boxed_str()
            } else {
                k.into_boxed_str()
            };
            rules.insert(lk, attr);
        }
        Ok((interner.into_vec(), rules))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok((Vec::new(), HashMap::new()))
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok((Vec::new(), HashMap::new()))
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok((Vec::new(), HashMap::new()))
    }
}

struct AttributionDocSeed;

impl<'de> DeserializeSeed<'de> for AttributionDocSeed {
    type Value = (Vec<String>, HashMap<Box<str>, CompactDomainAttr>);

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for AttributionDocSeed {
    type Value = (Vec<String>, HashMap<Box<str>, CompactDomainAttr>);

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("domains.json root")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = (Vec::new(), HashMap::new());
        while let Some(k) = map.next_key::<String>()? {
            if k == "names" {
                out = map.next_value_seed(AttributionNamesSeed)?;
            } else {
                let _ = map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(out)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok((Vec::new(), HashMap::new()))
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok((Vec::new(), HashMap::new()))
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok((Vec::new(), HashMap::new()))
    }
}

fn next_domain_attr_tick() -> usize {
    static TICK: AtomicUsize = AtomicUsize::new(1);
    TICK.fetch_add(1, atomic::Ordering::Relaxed)
}

fn domain_attr_cache() -> &'static RwLock<HashMap<PathBuf, Arc<CachedDomainAttribution>>> {
    static CACHE: OnceLock<RwLock<HashMap<PathBuf, Arc<CachedDomainAttribution>>>> =
        OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn empty_domain_attribution() -> Arc<CachedDomainAttribution> {
    static EMPTY: OnceLock<Arc<CachedDomainAttribution>> = OnceLock::new();
    Arc::clone(EMPTY.get_or_init(|| {
        Arc::new(CachedDomainAttribution {
            file_len: 0,
            modified_unix_nanos: 0,
            ino: 0,
            last_used: AtomicUsize::new(0),
            feed_ids: Vec::new(),
            rules: HashMap::new(),
        })
    }))
}

fn meta_modified_unix_nanos(meta: &fs::Metadata) -> i128 {
    (meta.mtime() as i128) * 1_000_000_000 + (meta.mtime_nsec() as i128)
}

fn evict_domain_attribution(domains_path: &Path) {
    let cache = domain_attr_cache();
    let has_entry = cache
        .read()
        .map(|g| g.contains_key(domains_path))
        .unwrap_or(false);
    if has_entry {
        if let Ok(mut guard) = cache.write() {
            guard.remove(domains_path);
        }
    }
}

fn parse_domain_attribution_from_file(domains_path: &Path) -> Option<CachedDomainAttribution> {
    let file = File::open(domains_path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_STREAM_JSON_BYTES {
        return None;
    }
    let file_len = meta.len();
    let modified_unix_nanos = meta_modified_unix_nanos(&meta);
    let ino = meta.ino();

    let reader = BufReader::with_capacity(STREAM_BUF_BYTES, file);
    let mut de = serde_json::Deserializer::from_reader(reader);
    let (feed_ids, rules) = AttributionDocSeed.deserialize(&mut de).ok()?;
    Some(CachedDomainAttribution {
        file_len,
        modified_unix_nanos,
        ino,
        last_used: AtomicUsize::new(next_domain_attr_tick()),
        feed_ids,
        rules,
    })
}

/// Process-local `(path, len, mtime, ino)`-validated attribution index for `domains.json`.
/// Avoids re-parsing the 4.5 MB (~113k-entry) ruleset on every `dnsradar` / `domainhits` poll.
fn load_cached_domain_attribution(domains_path: &Path) -> Arc<CachedDomainAttribution> {
    let Ok(meta) = fs::metadata(domains_path) else {
        evict_domain_attribution(domains_path);
        return empty_domain_attribution();
    };
    if !meta.is_file() || meta.len() > MAX_STREAM_JSON_BYTES {
        evict_domain_attribution(domains_path);
        return empty_domain_attribution();
    }
    let file_len = meta.len();
    let modified_unix_nanos = meta_modified_unix_nanos(&meta);
    let ino = meta.ino();

    let cache = domain_attr_cache();
    if let Ok(guard) = cache.read() {
        if let Some(entry) = guard.get(domains_path) {
            if entry.file_len == file_len
                && entry.modified_unix_nanos == modified_unix_nanos
                && entry.ino == ino
            {
                entry
                    .last_used
                    .store(next_domain_attr_tick(), atomic::Ordering::Relaxed);
                return Arc::clone(entry);
            }
        }
    }

    // Stream-parse outside the write lock so concurrent readers never block on disk I/O.
    let Some(parsed) = parse_domain_attribution_from_file(domains_path) else {
        evict_domain_attribution(domains_path);
        return empty_domain_attribution();
    };
    let arc = Arc::new(parsed);
    if let Ok(mut guard) = cache.write() {
        if !guard.contains_key(domains_path) && guard.len() >= DOMAIN_ATTR_CACHE_MAX_PATHS {
            if let Some(evict_key) = guard
                .iter()
                .min_by_key(|(_, v)| v.last_used.load(atomic::Ordering::Relaxed))
                .map(|(k, _)| k.clone())
            {
                guard.remove(&evict_key);
            }
        }
        guard.insert(domains_path.to_path_buf(), Arc::clone(&arc));
    }
    arc
}

// =============================================================================
// 5. iplist Zero-DOM Streaming Visitor (O(limit) RAM)
// =============================================================================

#[derive(Debug, Default, Deserialize)]
struct BlockedIpFullMeta {
    #[serde(default, deserialize_with = "de_string_or_default")]
    note: String,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    since: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    expires: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_string")]
    source: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    reason: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    feed: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    evidence: Option<String>,
}

#[derive(Debug)]
struct BlockedIpCandidate {
    ip: String,
    note: String,
    since: Option<u64>,
    expires: Option<u64>,
    source: String,
    feed: Option<String>,
    evidence: Option<String>,
    category: &'static str,
}

fn cmp_ip_cand(a: &BlockedIpCandidate, b: &BlockedIpCandidate) -> Ordering {
    b.since
        .unwrap_or(0)
        .cmp(&a.since.unwrap_or(0))
        .then_with(|| a.ip.cmp(&b.ip))
}

#[derive(Default)]
struct IpListStreamResult {
    count: usize,
    matched: usize,
    cat_counts: [usize; 9],
    top: Vec<BlockedIpCandidate>,
}

fn cat_index(cat: &str) -> usize {
    IP_CATS.iter().position(|&c| c == cat).unwrap_or(8)
}

struct IpListSeed<'a> {
    cat_filter: &'a str,
    limit: usize,
}

impl<'de> DeserializeSeed<'de> for IpListSeed<'_> {
    type Value = IpListStreamResult;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for IpListSeed<'_> {
    type Value = IpListStreamResult;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a blocked_ips.json map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut res = IpListStreamResult::default();
        let compact_at = self.limit.saturating_mul(2).max(64);
        while let Some((ip, maybe)) = map.next_entry::<String, MaybeObj<BlockedIpFullMeta>>()? {
            let meta = maybe.0.unwrap_or_default();
            let source = meta
                .source
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "manual".to_string());
            let category = ip_category(&source, meta.reason.as_deref());
            res.count += 1;
            res.cat_counts[cat_index(category)] += 1;

            if self.cat_filter.is_empty() || self.cat_filter == category {
                res.matched += 1;
                res.top.push(BlockedIpCandidate {
                    ip,
                    note: meta.note,
                    since: meta.since,
                    expires: meta.expires,
                    source,
                    feed: meta.feed,
                    evidence: meta.evidence,
                    category,
                });
                if res.top.len() >= compact_at {
                    res.top.sort_by(cmp_ip_cand);
                    res.top.truncate(self.limit);
                }
            }
        }
        res.top.sort_by(cmp_ip_cand);
        res.top.truncate(self.limit);
        Ok(res)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(IpListStreamResult::default())
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(IpListStreamResult::default())
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(IpListStreamResult::default())
    }
}

// =============================================================================
// 7. loglist Auth Method Extraction Helper
// =============================================================================

fn extract_auth_method(detail: &str) -> Option<&str> {
    let pos = detail.find("auth=")?;
    let rest = &detail[pos + 5..];
    let len = rest
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
        .count();
    (len > 0).then_some(&rest[..len])
}

// =============================================================================
// ZoraDispatcher M2 Read-Only Security RPC Methods
// =============================================================================

impl ZoraDispatcher {
    pub(crate) fn read_domain_active_meta(&self) -> (bool, u64) {
        let dom_path = self.state_path("domains.json");
        if let Some(meta) = read_json_typed::<DomainMetaSlim>(&self.state_path("domains.meta.json"))
        {
            let has_stat = meta.src_mtime > 0 || meta.src_size > 0 || meta.src_ino > 0;
            if !has_stat {
                return (meta.enabled.unwrap_or(true), meta.paused_until);
            }
            if let Ok(st) = fs::metadata(&dom_path) {
                let mtime = st.mtime().max(0) as u64;
                if st.is_file()
                    && meta.src_mtime == mtime
                    && meta.src_size == st.len()
                    && meta.src_ino == st.ino()
                {
                    return (meta.enabled.unwrap_or(true), meta.paused_until);
                }
            }
        }
        // Fallback: stream only top-level `enabled` / `paused_until` from `domains.json`
        // (never materializing `names` or `allow`).
        struct TopMetaSeed;
        impl<'de> DeserializeSeed<'de> for TopMetaSeed {
            type Value = (bool, u64);
            fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
                de.deserialize_any(self)
            }
        }
        impl<'de> Visitor<'de> for TopMetaSeed {
            type Value = (bool, u64);
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("domains.json top-level status")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut enabled = true;
                let mut paused_until = 0u64;
                while let Some(k) = map.next_key::<String>()? {
                    match k.as_str() {
                        "enabled" => {
                            if let Some(b) = map.next_value_seed(OptBoolSeed)? {
                                enabled = b;
                            }
                        }
                        "paused_until" => {
                            paused_until = map.next_value_seed(LenientU64Seed)?;
                        }
                        _ => {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                Ok((enabled, paused_until))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok((true, 0))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok((true, 0))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok((true, 0))
            }
        }
        stream_json_seed(&dom_path, TopMetaSeed).unwrap_or((true, 0))
    }

    pub(crate) fn build_domainhits_doc(&self, limit: usize, range_raw: &str, now: u64) -> Value {
        let range = normalize_hits_range(range_raw);
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "adblock") || !self.feature_enabled(&feat, "dns_radar") {
            return json!({
                "success": true,
                "running": true,
                "enabled": false,
                "feature_enabled": false,
                "range": range,
                "hits": [],
                "top_domains": [],
                "top_clients": [],
                "series": [],
                "count": 0,
            });
        }

        let log_on = read_uci_option(&self.cfg.uci_dir.join("dhcp"), "@dnsmasq[0]", "logqueries")
            .is_some_and(|v| v == "1");
        let pol = read_storage_policy(&self.cfg.state_dir);
        let (dom_enabled, paused_until) = self.read_domain_active_meta();
        let paused = paused_until > 0 && now < paused_until;
        if !dom_enabled || paused {
            return json!({
                "success": true,
                "running": true,
                "enabled": log_on,
                "feature_enabled": true,
                "paused": paused,
                "range": range,
                "hits": [],
                "top_domains": [],
                "top_clients": [],
                "series": [],
                "count": 0,
                "retention_days": pol.dnshits_days,
            });
        }
        if !log_on {
            return json!({
                "success": true,
                "running": true,
                "enabled": false,
                "feature_enabled": true,
                "range": range,
                "hits": [],
                "top_domains": [],
                "top_clients": [],
                "series": [],
                "count": 0,
                "retention_days": pol.dnshits_days,
            });
        }

        let st = read_json_typed::<DnsHitsStore>(&self.tmp_path("zora-dnshits.json"))
            .or_else(|| read_json_typed::<DnsHitsStore>(&self.state_path("dnshits.json")))
            .unwrap_or_default();
        let feed_names = load_feed_names(&self.state_path("feeds.json"));
        let cur_hr = (now / 3600) as i64;

        let mut persisted_hours = 0usize;
        let mut hr_min_seen: Option<i64> = None;
        for hk in st.hours.keys() {
            persisted_hours += 1;
            if let Ok(hn) = hk.parse::<i64>() {
                hr_min_seen = Some(hr_min_seen.map_or(hn, |m| m.min(hn)));
            }
        }

        let (bsz, b0, bucket_hours, num_buckets, start_hr, cutoff): (
            u64,
            u64,
            i64,
            usize,
            i64,
            u64,
        ) = if range == "1h" {
            let bsz = 300u64;
            let b0 = ((now / bsz) * bsz).saturating_sub(11 * bsz);
            (bsz, b0, 1, 12, cur_hr, b0)
        } else {
            let (bh, nb): (i64, usize) = match range {
                "7d" => (12, 14),
                "30d" => (24, 30),
                "all" => {
                    let span_h = hr_min_seen
                        .map_or(24u64, |m| (cur_hr - m + 1).max(24) as u64);
                    let bh = if span_h > 60 * 24 {
                        span_h.div_ceil(60)
                    } else {
                        24
                    };
                    let nb = (span_h.div_ceil(bh) as usize).clamp(1, 60);
                    (bh as i64, nb)
                }
                _ => (1, 24),
            };
            let start_hr = cur_hr - (nb as i64 * bh) + 1;
            let cutoff = (start_hr.max(0) as u64).saturating_mul(3600);
            (300, 0, bh, nb, start_hr, cutoff)
        };

        // Ensure newest-first order for recent hits.
        let mut recent: Vec<DnsHitRecord> = st.recent.into_iter().filter_map(|m| m.0).collect();
        recent.sort_by_key(|r| Reverse(r.ts));

        let mut filtered_recent_recs: Vec<&DnsHitRecord> = Vec::with_capacity(limit.min(recent.len()));
        let mut last_ts_by_dom: HashMap<String, u64> = HashMap::new();
        let mut recent_attr_by_dom: HashMap<String, HitAttr> = HashMap::new();

        for rec in &recent {
            if !rec.domain.is_empty()
                && !rec.source.is_empty()
                && !recent_attr_by_dom.contains_key(&rec.domain)
            {
                recent_attr_by_dom.insert(rec.domain.clone(), make_hit_attr(rec, &feed_names));
            }
            if rec.ts >= cutoff {
                if filtered_recent_recs.len() < limit {
                    filtered_recent_recs.push(rec);
                }
                if !rec.domain.is_empty() {
                    let entry = last_ts_by_dom.entry(rec.domain.clone()).or_insert(0);
                    if rec.ts > *entry {
                        *entry = rec.ts;
                    }
                }
            }
        }

        let mut total_cnt = 0u64;
        let mut dom_counts: HashMap<String, u64> = HashMap::new();
        let mut cli_counts: HashMap<String, u64> = HashMap::new();
        let mut bmap = vec![0u64; num_buckets];

        if range == "1h" {
            for rec in &recent {
                if rec.ts >= cutoff {
                    let bi = ((rec.ts - b0) / bsz).min(11) as usize;
                    bmap[bi] += 1;
                    total_cnt += 1;
                    if !rec.domain.is_empty() {
                        *dom_counts.entry(rec.domain.clone()).or_insert(0) += 1;
                    }
                    if !rec.ip.is_empty() {
                        *cli_counts.entry(rec.ip.clone()).or_insert(0) += 1;
                    }
                }
            }
            let cur_tot = st
                .hours
                .get(&cur_hr.to_string())
                .and_then(|m| m.0.as_ref())
                .map_or(0, |hb| hb.total);
            if recent.len() >= MAX_RECENT_HITS && cur_tot > total_cnt {
                let cur_hr_ts = (cur_hr.max(0) as u64).saturating_mul(3600);
                let obi = (cur_hr_ts.saturating_sub(b0) / bsz).min(11) as usize;
                bmap[obi] += cur_tot - total_cnt;
                total_cnt = cur_tot;
            }
        } else {
            for (hk, hb_maybe) in &st.hours {
                let Ok(hn) = hk.parse::<i64>() else { continue };
                if hn < start_hr || hn > cur_hr {
                    continue;
                }
                let Some(hb) = hb_maybe.0.as_ref() else {
                    continue;
                };
                total_cnt = total_cnt.saturating_add(hb.total);
                let bi = ((hn - start_hr) / bucket_hours) as usize;
                if bi < num_buckets {
                    bmap[bi] = bmap[bi].saturating_add(hb.total);
                }
                for (dm, &cnt) in &hb.d {
                    *dom_counts.entry(dm.clone()).or_insert(0) += cnt;
                }
                for (ip, &cnt) in &hb.c {
                    *cli_counts.entry(ip.clone()).or_insert(0) += cnt;
                }
            }
        }

        let series: Vec<Value> = (0..num_buckets)
            .map(|bi| {
                let ts = if range == "1h" {
                    b0 + (bi as u64) * bsz
                } else {
                    ((start_hr + (bi as i64) * bucket_hours).max(0) as u64).saturating_mul(3600)
                };
                json!({ "ts": ts, "count": bmap[bi] })
            })
            .collect();

        let mut ranked_doms: Vec<(String, u64, u64)> = dom_counts
            .into_iter()
            .map(|(dm, cnt)| {
                let lts = last_ts_by_dom.get(&dm).copied().unwrap_or(0);
                (dm, cnt, lts)
            })
            .collect();
        ranked_doms.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
        });
        ranked_doms.truncate(20);

        // Look up authoritative rule attribution from cached `domains.json` index for BOTH top-20
        // and recent hits so legacy/empty `recent[]` entries never mislabel feed rules as manual.
        let need_attr_lookup = !ranked_doms.is_empty()
            || filtered_recent_recs.iter().any(|rec| !rec.domain.is_empty());
        let domain_attr = if need_attr_lookup {
            load_cached_domain_attribution(&self.state_path("domains.json"))
        } else {
            empty_domain_attribution()
        };
        let lookup_attr =
            |dm: &str| -> Option<HitAttr> { domain_attr.lookup_attr(dm, &feed_names) };

        let filtered_recent: Vec<Value> = filtered_recent_recs
            .into_iter()
            .map(|rec| {
                let attr = lookup_attr(&rec.domain).or_else(|| {
                    if !rec.source.is_empty() {
                        Some(make_hit_attr(rec, &feed_names))
                    } else {
                        None
                    }
                });
                let (rule, source, feed, feed_name, blocked_by, mode) = match attr {
                    Some(a) => (a.rule, a.source, a.feed, a.feed_name, a.blocked_by, a.mode),
                    None => (
                        if rec.rule.is_empty() { rec.domain.clone() } else { rec.rule.clone() },
                        "removed".to_string(),
                        String::new(),
                        String::new(),
                        "removed".to_string(),
                        if rec.mode.is_empty() { "suffix".to_string() } else { rec.mode.clone() },
                    ),
                };
                json!({
                    "ts": rec.ts,
                    "domain": rec.domain,
                    "ip": rec.ip,
                    "rule": rule,
                    "source": source,
                    "feed": feed,
                    "feed_name": feed_name,
                    "blocked_by": blocked_by,
                    "mode": mode,
                })
            })
            .collect();

        let top_domains: Vec<Value> = ranked_doms
            .into_iter()
            .map(|(dm, cnt, lts)| {
                let attr = lookup_attr(&dm).or_else(|| recent_attr_by_dom.get(&dm).cloned());
                let (rule, source, feed, feed_name, blocked_by, mode) = match attr {
                    Some(a) => (a.rule, a.source, a.feed, a.feed_name, a.blocked_by, a.mode),
                    None => (
                        dm.clone(),
                        "removed".to_string(),
                        String::new(),
                        String::new(),
                        "removed".to_string(),
                        "suffix".to_string(),
                    ),
                };
                json!({
                    "domain": dm,
                    "count": cnt,
                    "rule": rule,
                    "source": source,
                    "feed": feed,
                    "feed_name": feed_name,
                    "blocked_by": blocked_by,
                    "mode": mode,
                    "last_ts": lts,
                })
            })
            .collect();

        let mut ranked_clients: Vec<(String, u64)> = cli_counts.into_iter().collect();
        ranked_clients.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        ranked_clients.truncate(10);
        let top_clients: Vec<Value> = ranked_clients
            .into_iter()
            .map(|(ip, cnt)| json!({ "ip": ip, "count": cnt }))
            .collect();

        json!({
            "success": true,
            "running": true,
            "enabled": true,
            "feature_enabled": true,
            "range": range,
            "hits": filtered_recent,
            "top_domains": top_domains,
            "top_clients": top_clients,
            "series": series,
            "count": total_cnt,
            "persisted_hours": persisted_hours,
            "retention_days": pol.dnshits_days,
            "cached": false,
        })
    }

    // =========================================================================
    // 1. dnsradar
    // =========================================================================
    pub(crate) fn rpc_dnsradar(&self, params: &Value) -> Value {
        let range = normalize_hits_range(&param_str(params, "range", "24h"));
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "dns_radar") {
            return json!({
                "success": true,
                "running": true,
                "feature_enabled": false,
                "domain_log": false,
                "range": range,
                "hits": [],
                "top_domains": [],
                "hit_count": 0,
                "top_clients": [],
                "series": [],
                "dns_learn_active": false,
                "dns_learn_reason": "DNS 命中雷达已在功能模块中关闭",
                "learned_count": 0,
                "samples": [],
                "dnssec_proxy": false,
            });
        }

        let dh = self.build_domainhits_doc(40, range, now_unix_secs());
        let mut hits = dh
            .get("hits")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        // Build IP -> client label map from readonly device discovery.
        let devs: Vec<DeviceRow> = self.collect_devices_readonly();
        let mut dev_by_ip: HashMap<String, String> = HashMap::with_capacity(devs.len());
        for d in &devs {
            let label = if !d.host.is_empty() {
                &d.host
            } else if !d.name.is_empty() {
                &d.name
            } else {
                &d.vendor
            };
            if label.is_empty() {
                continue;
            }
            if !d.ip.is_empty() {
                dev_by_ip
                    .entry(d.ip.clone())
                    .or_insert_with(|| label.to_string());
            }
            for ip6 in &d.ipv6 {
                if !ip6.is_empty() {
                    dev_by_ip
                        .entry(ip6.clone())
                        .or_insert_with(|| label.to_string());
                }
            }
        }

        for h in &mut hits {
            if let Some(obj) = h.as_object_mut() {
                if let Some(name) = obj
                    .get("ip")
                    .and_then(Value::as_str)
                    .and_then(|ip| dev_by_ip.get(ip))
                {
                    obj.insert("name".to_string(), Value::String(name.clone()));
                }
            }
        }

        let dh_clients = dh
            .get("top_clients")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut top_clients: Vec<Value> = Vec::with_capacity(10);
        if !dh_clients.is_empty() {
            for c in dh_clients.into_iter().take(10) {
                let ip = c.get("ip").and_then(Value::as_str).unwrap_or("").to_string();
                let count = val_u64(c.get("count"));
                let name = dev_by_ip.get(&ip).cloned().unwrap_or_default();
                top_clients.push(json!({ "ip": ip, "count": count, "name": name }));
            }
        } else {
            let mut cli_map: HashMap<String, u64> = HashMap::new();
            for h in &hits {
                if let Some(ip) = h.get("ip").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    *cli_map.entry(ip.to_string()).or_insert(0) += 1;
                }
            }
            let mut arr: Vec<(String, u64)> = cli_map.into_iter().collect();
            arr.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            for (ip, count) in arr.into_iter().take(10) {
                let name = dev_by_ip.get(&ip).cloned().unwrap_or_default();
                top_clients.push(json!({ "ip": ip, "count": count, "name": name }));
            }
        }

        // Merge live eBPF DNS samples (up to 15) + streamed top-15 from tmp/zora-dns-ips.json.
        let ebpf_live = self.ebpf.dns_snapshot(15);
        let ebpf_ips: HashSet<String> = ebpf_live.iter().map(|s| s.ip.clone()).collect();
        let dns_ips_path = self.tmp_path("zora-dns-ips.json");
        let file_stream = stream_json_seed(
            &dns_ips_path,
            DnsIpsSeed {
                cap: 15,
                ebpf_ips: &ebpf_ips,
            },
        )
        .unwrap_or(DnsIpsStreamOut {
            count: 0,
            top: Vec::new(),
            seen_ebpf_ips: HashSet::new(),
        });

        let extra_ebpf = ebpf_ips
            .iter()
            .filter(|ip| !file_stream.seen_ebpf_ips.contains(*ip))
            .count();
        let learned_count = file_stream.count + extra_ebpf;

        let mut merged_by_ip: HashMap<String, DnsLearnedCandidate> =
            HashMap::with_capacity(file_stream.top.len() + ebpf_live.len());
        for cand in file_stream.top {
            merged_by_ip.insert(cand.ip.clone(), cand);
        }
        for s in ebpf_live {
            let replace = merged_by_ip.get(&s.ip).is_none_or(|prev| s.ts >= prev.ts);
            if replace {
                let app_hint = merged_by_ip.get(&s.ip).and_then(|prev| prev.app_hint.clone());
                merged_by_ip.insert(
                    s.ip.clone(),
                    DnsLearnedCandidate {
                        ts: s.ts,
                        ip: s.ip,
                        host: s.host,
                        app_hint,
                    },
                );
            }
        }

        let mut top_samples: Vec<DnsLearnedCandidate> = merged_by_ip.into_values().collect();
        top_samples.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| a.ip.cmp(&b.ip)));
        top_samples.truncate(15);

        let need_matcher = top_samples
            .iter()
            .any(|c| c.app_hint.as_deref().is_none_or(str::is_empty));
        let matcher = need_matcher
            .then(|| self.summaries.apps_matcher(&self.state_path("apps.json")));

        let samples: Vec<Value> = top_samples
            .into_iter()
            .map(|c| {
                let app = match c.app_hint.filter(|a| !a.is_empty()) {
                    Some(a) => a,
                    None => matcher
                        .as_ref()
                        .map(|m| m.match_flow(&c.host, &c.ip).to_string())
                        .unwrap_or_default(),
                };
                let geo = self.geoip.short(&c.ip);
                json!({
                    "ip": c.ip,
                    "host": c.host,
                    "app": app,
                    "ts": c.ts,
                    "geo": geo,
                })
            })
            .collect();

        let (dns_learn_active, dns_learn_reason) = if !self.feature_enabled(&feat, "dns_learn") {
            (false, "被动 DNS 学习已在功能模块中关闭")
        } else if self.ebpf.is_active()
            || self.dns_fallback_active()
            || dns_ips_path.exists()
            || (dh.get("enabled").and_then(Value::as_bool).unwrap_or(false) && self.logread_alive())
        {
            (true, "")
        } else {
            (false, "被动 DNS 学习未运行")
        };

        let hit_count = dh
            .get("count")
            .and_then(Value::as_u64)
            .unwrap_or(hits.len() as u64);

        json!({
            "success": true,
            "running": true,
            "feature_enabled": true,
            "domain_log": dh.get("enabled").and_then(Value::as_bool).unwrap_or(false),
            "range": dh.get("range").and_then(Value::as_str).unwrap_or(range),
            "hits": hits,
            "top_domains": dh.get("top_domains").cloned().unwrap_or_else(|| json!([])),
            "hit_count": hit_count,
            "top_clients": top_clients,
            "series": dh.get("series").cloned().unwrap_or_else(|| json!([])),
            "persisted_hours": val_u64(dh.get("persisted_hours")),
            "retention_days": dh.get("retention_days").and_then(Value::as_u64).unwrap_or(30),
            "dns_learn_active": dns_learn_active,
            "dns_learn_reason": dns_learn_reason,
            "learned_count": learned_count,
            "samples": samples,
            "dnssec_proxy": check_dnssec_proxy(Path::new("/etc/dnsmasq.conf")),
        })
    }

    // =========================================================================
    // 2. domainhits
    // =========================================================================
    pub(crate) fn rpc_domainhits(&self, params: &Value) -> Value {
        let limit = param_usize(params, "limit", 50).clamp(1, 300);
        let range = param_str(params, "range", "24h");
        self.build_domainhits_doc(limit, &range, now_unix_secs())
    }

    // =========================================================================
    // 3. domainlist (true zero-DOM streaming visitor)
    // =========================================================================
    pub(crate) fn rpc_domainlist(&self, params: &Value) -> Value {
        let query = param_str(params, "q", "").trim().to_ascii_lowercase();
        let limit = param_usize(params, "limit", 500).clamp(1, 2000);
        let dot_q = if query.is_empty() {
            String::new()
        } else {
            format!(".{query}")
        };
        let now = now_unix_secs();

        let mut streamed = stream_json_seed(
            &self.state_path("domains.json"),
            DomainDocSeed {
                query: &query,
                dot_q: &dot_q,
                limit,
            },
        )
        .unwrap_or(DomainListStreamResult {
            enabled: true,
            ..Default::default()
        });

        let allow_set: HashSet<String> = streamed
            .allow
            .iter()
            .map(|a| a.name.to_ascii_lowercase())
            .collect();

        // Sort each priority bucket by `since` desc (tie-break `domain` asc) and take top `limit`.
        let mut items: Vec<Value> = Vec::with_capacity(limit.min(streamed.matched));
        for bucket in &mut streamed.buckets {
            if items.len() >= limit {
                break;
            }
            bucket.sort_by(cmp_domain_cand);
            for cand in bucket.drain(..) {
                if items.len() >= limit {
                    break;
                }
                let ld = cand.domain.to_ascii_lowercase();
                let is_allowed = match_suffix(&allow_set, &ld).is_some();
                let mut row = Map::new();
                row.insert("domain".to_string(), Value::String(cand.domain));
                if let Some(s) = cand.since {
                    row.insert("since".to_string(), json!(s));
                }
                if let Some(n) = cand.note {
                    row.insert("note".to_string(), Value::String(n));
                }
                row.insert("source".to_string(), Value::String(cand.source));
                if let Some(f) = cand.feed {
                    row.insert("feed".to_string(), Value::String(f));
                }
                row.insert("allowed".to_string(), Value::Bool(is_allowed));
                row.insert("shadowed".to_string(), Value::Bool(is_allowed));
                items.push(Value::Object(row));
            }
        }

        streamed.allow.sort_by(|a, b| {
            b.since
                .unwrap_or(0)
                .cmp(&a.since.unwrap_or(0))
                .then_with(|| a.name.cmp(&b.name))
        });
        let allow_list: Vec<Value> = streamed
            .allow
            .into_iter()
            .map(|a| {
                let mut row = Map::new();
                row.insert("name".to_string(), Value::String(a.name));
                if let Some(s) = a.since {
                    row.insert("since".to_string(), json!(s));
                }
                if let Some(n) = a.note {
                    row.insert("note".to_string(), Value::String(n));
                }
                Value::Object(row)
            })
            .collect();

        let paused = streamed.paused_until > 0 && streamed.paused_until > now;
        let paused_until = if paused { streamed.paused_until } else { 0 };
        let truncated = streamed.matched > items.len();
        let max_domains = adaptive_max_domains_for_kb(read_meminfo().total_kb);

        json!({
            "success": true,
            "running": true,
            "enabled": streamed.enabled,
            "paused": paused,
            "paused_until": paused_until,
            "count": streamed.count,
            "total": streamed.count,
            "matched": streamed.matched,
            "truncated": truncated,
            "items": items,
            "allow": allow_list,
            "allow_count": allow_list.len(),
            "max_domains": max_domains,
            "file": self.state_path("domainblock.servers").to_string_lossy(),
            "servers_file": self.state_path("domainblock.servers").to_string_lossy(),
        })
    }

    // =========================================================================
    // 4. ingressradar
    // =========================================================================
    pub(crate) fn rpc_ingressradar(&self) -> Value {
        self.build_ingressradar()
    }

    // =========================================================================
    // 5. iplist (true zero-DOM streaming visitor)
    // =========================================================================
    pub(crate) fn rpc_iplist(&self, params: &Value) -> Value {
        let limit = param_i64(params, "limit")
            .filter(|&v| v > 0)
            .map(|v| (v as usize).clamp(1, 2000))
            .unwrap_or(500);
        let cat = param_str(params, "cat", "").trim().to_string();

        let streamed = stream_json_seed(
            &self.state_path("blocked_ips.json"),
            IpListSeed {
                cat_filter: &cat,
                limit,
            },
        )
        .unwrap_or_default();

        let need_v4 = streamed.top.iter().any(|c| !c.ip.contains(':'));
        let need_v6 = streamed.top.iter().any(|c| c.ip.contains(':'));
        let ip_counters = if self.cfg.run_nft_selfcheck && (need_v4 || need_v6) {
            read_nft_ip_counters(need_v4, need_v6)
        } else {
            HashMap::new()
        };

        let feed_names = load_feed_names(&self.state_path("feeds.json"));
        let mut ips: Vec<Value> = Vec::with_capacity(streamed.top.len());
        for cand in streamed.top {
            let family = if cand.ip.contains(':') { "ipv6" } else { "ipv4" };
            let per_ip = cand.source != "feed";
            let (drop_packets, drop_bytes) = ip_counters.get(&cand.ip).copied().unwrap_or((0, 0));
            let feed_name = cand
                .feed
                .as_ref()
                .and_then(|fid| feed_names.get(fid))
                .cloned();

            let mut row = Map::new();
            row.insert("ip".to_string(), Value::String(cand.ip.clone()));
            row.insert("note".to_string(), Value::String(cand.note));
            if let Some(s) = cand.since {
                row.insert("since".to_string(), json!(s));
            }
            if let Some(exp) = cand.expires {
                row.insert("expires".to_string(), json!(exp));
            }
            row.insert("family".to_string(), Value::String(family.to_string()));
            row.insert("source".to_string(), Value::String(cand.source.clone()));
            if let Some(f) = cand.feed {
                row.insert("feed".to_string(), Value::String(f));
            }
            if let Some(ev) = cand.evidence {
                row.insert("evidence".to_string(), Value::String(ev));
            }
            row.insert("drop_packets".to_string(), json!(drop_packets));
            row.insert("drop_bytes".to_string(), json!(drop_bytes));
            row.insert("per_ip".to_string(), Value::Bool(per_ip));
            row.insert(
                "category".to_string(),
                Value::String(cand.category.to_string()),
            );
            if let Some(fname) = feed_name {
                row.insert("feed_name".to_string(), Value::String(fname));
            }
            if per_ip {
                let cleaned = clean_geo_ip(&cand.ip);
                if !cleaned.is_empty() && !is_private_or_special_ip(&cleaned) {
                    if let Some(g) = self.geoip.lookup(&cleaned).filter(|s| !s.is_empty()) {
                        row.insert("geo".to_string(), Value::String(g));
                    }
                }
            }
            ips.push(Value::Object(row));
        }

        let categories: Vec<Value> = IP_CATS
            .iter()
            .enumerate()
            .filter_map(|(idx, &key)| {
                let cnt = streamed.cat_counts[idx];
                (cnt > 0).then(|| json!({ "key": key, "count": cnt }))
            })
            .collect();

        let shown = ips.len();
        json!({
            "success": true,
            "running": true,
            "ips": ips,
            "count": streamed.count,
            "total": streamed.count,
            "shown": shown,
            "matched": streamed.matched,
            "truncated": shown < streamed.matched,
            "category": cat,
            "categories": categories,
            "rule_file": self.cfg.rule_file.to_string_lossy(),
        })
    }

    // =========================================================================
    // 6. blockaudit
    // =========================================================================
    pub(crate) fn rpc_blockaudit(&self, params: &Value) -> Value {
        let limit = param_usize(params, "limit", 200).clamp(1, 1000);
        let raw = read_string_bounded(&self.state_path("block-audit.log"), BLOCKAUDIT_MAX_BYTES)
            .unwrap_or_default();

        let mut parsed: Vec<(&str, &str, &str, &str, &str)> = Vec::new();
        for line in raw.lines() {
            let line = line.strip_suffix('\r').unwrap_or(line);
            let mut cols = line.splitn(5, '\t');
            let (Some(ts), Some(kind), Some(mac), Some(ip), Some(note)) =
                (cols.next(), cols.next(), cols.next(), cols.next(), cols.next())
            else {
                continue;
            };
            parsed.push((ts, kind, mac, ip, note));
        }

        let total = parsed.len();
        let events: Vec<Value> = parsed
            .into_iter()
            .rev()
            .take(limit)
            .map(|(ts, kind, mac, ip, note)| {
                json!({
                    "ts": ts,
                    "kind": kind,
                    "mac": mac,
                    "ip": ip,
                    "note": note,
                })
            })
            .collect();
        let count = events.len();

        json!({
            "success": true,
            "running": true,
            "events": events,
            "count": count,
            "total": total,
            "truncated": total > count,
        })
    }

    /// Prefer hot tmpfs `zora-login.log` when non-empty; fall back to checkpointed `login.log`.
    pub(crate) fn open_login_log(&self) -> Option<File> {
        let hot = self.tmp_path("zora-login.log");
        if let Ok(file) = File::open(&hot) {
            if file
                .metadata()
                .map(|m| m.is_file() && m.len() > 0)
                .unwrap_or(false)
            {
                return Some(file);
            }
        }
        File::open(self.state_path("login.log")).ok()
    }

    // =========================================================================
    // 7. loglist
    // =========================================================================
    pub(crate) fn rpc_loglist(&self, params: &Value) -> Value {
        let limit = param_usize(params, "limit", 5000).clamp(1, 5000);

        struct LogEntry {
            ts: u64,
            kind: String,
            result: String,
            ip: String,
            user: String,
            detail: String,
        }

        let mut all: Vec<LogEntry> = Vec::new();
        let mut last_auth: HashMap<String, String> = HashMap::new();
        if let Some(file) = self.open_login_log() {
            let limited = file.take(LOGIN_LOG_MAX_BYTES);
            let mut reader = BufReader::with_capacity(STREAM_BUF_BYTES, limited);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let trimmed = line.trim_end_matches(['\r', '\n']);
                let mut cols = trimmed.splitn(6, '|');
                if let (
                    Some(ts_s),
                    Some(kind),
                    Some(result),
                    Some(ip),
                    Some(user),
                    Some(detail_raw),
                ) = (
                    cols.next(),
                    cols.next(),
                    cols.next(),
                    cols.next(),
                    cols.next(),
                    cols.next(),
                ) {
                    if let Ok(ts) = ts_s.parse::<u64>() {
                        let key = format!("{ip}|{user}");
                        let mut detail = detail_raw.to_string();
                        if result == "success" {
                            if let Some(m) = extract_auth_method(&detail) {
                                last_auth.insert(key, m.to_string());
                            }
                        } else if result == "disconnect" && !detail.starts_with("auth=") {
                            if let Some(m) = last_auth.get(&key) {
                                detail = if detail.is_empty() {
                                    format!("auth={m}")
                                } else {
                                    format!("auth={m} {detail}")
                                };
                            }
                        }
                        all.push(LogEntry {
                            ts,
                            kind: kind.to_string(),
                            result: result.to_string(),
                            ip: ip.to_string(),
                            user: user.to_string(),
                            detail,
                        });
                    }
                }
                line.clear();
            }
        }

        // Reverse IP -> host map (leases primary, UCI static hosts fallback).
        let mut reverse: HashMap<String, String> = HashMap::new();
        for l in read_dhcp_leases(&self.cfg.leases_path) {
            if !l.ip.is_empty() && !l.host.is_empty() {
                reverse.insert(l.ip, l.host);
            }
        }
        for h in read_uci_static_hosts(&self.cfg.dhcp_uci_path) {
            if !h.ip.is_empty() && !h.host.is_empty() {
                reverse.entry(h.ip).or_insert(h.host);
            }
        }

        let total = all.len();
        let mut entries: Vec<Value> = Vec::with_capacity(limit.min(total));
        // Reserve envelope overhead so serialized response stays safely below 800 KiB.
        let mut payload_bytes = 128usize;

        for e in all.into_iter().rev().take(limit) {
            let mut row = Map::new();
            row.insert("ts".to_string(), json!(e.ts));
            row.insert("kind".to_string(), Value::String(e.kind));
            row.insert("result".to_string(), Value::String(e.result));
            row.insert("ip".to_string(), Value::String(e.ip.clone()));
            row.insert("user".to_string(), Value::String(e.user));
            row.insert("detail".to_string(), Value::String(e.detail));
            if let Some(host) = reverse.get(&e.ip) {
                row.insert("host".to_string(), Value::String(host.clone()));
            }
            let cleaned = clean_geo_ip(&e.ip);
            if !cleaned.is_empty() && !is_private_or_special_ip(&cleaned) {
                let g = self.geoip.short(&cleaned);
                if !g.is_empty() && !g.starts_with("Reserved") {
                    row.insert("geo".to_string(), Value::String(g));
                }
            }
            let val = Value::Object(row);
            let elem_bytes = serde_json::to_string(&val).map_or(0, |s| s.len()) + 1;
            if payload_bytes.saturating_add(elem_bytes) > LOGLIST_MAX_PAYLOAD_BYTES {
                break;
            }
            payload_bytes += elem_bytes;
            entries.push(val);
        }

        let truncated = entries.len() < total;
        json!({
            "success": true,
            "running": true,
            "entries": entries,
            "total": total,
            "truncated": truncated,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{DnsSample, EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    use crate::rpc::ZoraConfig;

    static SEC_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = SEC_TEST_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-security-test-{tag}-{}-{n}",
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

    async fn build_test_dispatcher(state: &Path, tmp: &Path) -> ZoraDispatcher {
        fs::create_dir_all(state).unwrap();
        fs::create_dir_all(tmp.join("uci")).unwrap();
        let geo_cfg = GeoIpConfig {
            cfg_file: state.join("geoip.json"),
            managed_dir: state.join("ipdb"),
            dl_status_file: tmp.join("zora-geoip-dl.json"),
            v4_candidates: vec![],
            v6_candidates: vec![],
            overlay_path: state.to_path_buf(),
        };
        let geoip = Arc::new(GeoIpManager::new(geo_cfg));
        let (_tx, rx) = watch::channel(false);
        let ebpf = Arc::new(
            EbpfRuntime::start(
                EbpfConfig {
                    enabled: false,
                    ..EbpfConfig::default()
                },
                rx,
            )
            .await,
        );
        let cfg = ZoraConfig {
            state_dir: state.to_path_buf(),
            tmp_dir: tmp.to_path_buf(),
            wal_dir: tmp.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp.join("dhcp.leases"),
            dhcp_uci_path: tmp.join("uci").join("dhcp"),
            arp_path: tmp.join("arp"),
            conntrack_path: tmp.join("nf_conntrack"),
            wg_conf_path: state.join("wg0.conf"),
            wg_sb_conf_path: state.join("wg-config.json"),
            wg_sock_path: tmp.join("wg0.sock"),
            rule_file: tmp.join("90-zora-block.nft"),
            dispatcher_uc_path: tmp.join("dispatcher.uc"),
            uci_dir: tmp.join("uci"),
            run_nft_selfcheck: false,
            read_only: false,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    #[test]
    fn test_adaptive_max_domains_thresholds() {
        assert_eq!(adaptive_max_domains_for_kb(0), 30_000);
        assert_eq!(adaptive_max_domains_for_kb(200_000), 15_000);
        assert_eq!(adaptive_max_domains_for_kb(300_000), 30_000);
        assert_eq!(adaptive_max_domains_for_kb(700_000), 60_000);
        assert_eq!(adaptive_max_domains_for_kb(2_000_000), 150_000);
    }

    #[tokio::test]
    async fn test_rpc_domainlist_streaming_priority_and_truncation() {
        let dir = TestDir::new("domainlist");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        let future = now_unix_secs() + 600;
        let doc = json!({
            "enabled": true,
            "paused_until": future,
            "names": {
                "ads.com": { "since": 100, "note": "exact", "source": "manual" },
                "sub.ads.com": { "since": 200, "note": "sub-man", "source": "manual" },
                "cdn.ads.com": "f1",
                "myads.com.cn": { "since": 300, "note": "substr-man", "source": "manual" },
                "tracker-ads.com.org": 42,
                "unrelated.net": "f1"
            },
            "allow": {
                "ads.com": { "since": 500, "note": "allow root" },
                "ok.net": { "since": 100, "note": "ok" }
            }
        });
        fs::write(state.join("domains.json"), doc.to_string()).unwrap();

        // Query search: verify exact -> *.q manual -> *.q feed -> substr manual -> substr feed.
        let res = disp.rpc_domainlist(&json!({ "q": "  ADS.COM ", "limit": 3 }));
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["paused"], true);
        assert_eq!(res["paused_until"], future);
        assert_eq!(res["count"], 6);
        assert_eq!(res["total"], 6);
        assert_eq!(res["matched"], 5);
        assert_eq!(res["truncated"], true);
        assert_eq!(res["allow_count"], 2);
        assert_eq!(res["allow"][0]["name"], "ads.com");

        let items = res["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0]["domain"], "ads.com");
        assert_eq!(items[0]["allowed"], true);
        assert_eq!(items[0]["shadowed"], true);
        assert_eq!(items[1]["domain"], "sub.ads.com");
        assert_eq!(items[1]["shadowed"], true);
        assert_eq!(items[2]["domain"], "cdn.ads.com");
        assert_eq!(items[2]["source"], "feed");
        assert_eq!(items[2]["feed"], "f1");

        // Empty query: manual first sorted by `since` desc, then feed.
        let all_res = disp.rpc_domainlist(&json!({ "limit": 4 }));
        assert_eq!(all_res["matched"], 6);
        assert_eq!(all_res["truncated"], true);
        let all_items = all_res["items"].as_array().unwrap();
        assert_eq!(all_items[0]["domain"], "myads.com.cn");
        assert_eq!(all_items[1]["domain"], "sub.ads.com");
        assert_eq!(all_items[2]["domain"], "ads.com");
        assert_eq!(all_items[3]["source"], "feed");
    }

    #[tokio::test]
    async fn test_rpc_iplist_streaming_categories_and_truncation() {
        let dir = TestDir::new("iplist");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        fs::write(
            state.join("feeds.json"),
            json!({ "feeds": [{ "id": "10", "name": "FireHOL" }] }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("blocked_ips.json"),
            json!({
                "198.51.100.1": { "since": 100, "source": "feed", "feed": 10, "note": "f" },
                "198.51.100.2": { "since": 300, "source": "auto", "reason": "ssh", "note": "brute" },
                "2001:db8::1": { "since": 250, "source": "auto", "reason": "ssh", "note": "v6" },
                "10.0.0.5": { "since": 400, "source": "manual", "note": "lan" },
                "198.51.100.9": { "since": 50, "source": "watchdog", "note": "imp" }
            })
            .to_string(),
        )
        .unwrap();

        let res = disp.rpc_iplist(&json!({ "cat": "ssh", "limit": 1 }));
        assert_eq!(res["success"], true);
        assert_eq!(res["count"], 5);
        assert_eq!(res["total"], 5);
        assert_eq!(res["matched"], 2);
        assert_eq!(res["shown"], 1);
        assert_eq!(res["truncated"], true);
        assert_eq!(res["category"], "ssh");
        assert_eq!(res["ips"][0]["ip"], "198.51.100.2");
        assert_eq!(res["ips"][0]["family"], "ipv4");
        assert_eq!(res["ips"][0]["per_ip"], true);
        assert_eq!(res["ips"][0]["drop_packets"], 0);
        assert_eq!(res["ips"][0]["drop_bytes"], 0);

        let all = disp.rpc_iplist(&json!({ "limit": 0 }));
        assert_eq!(all["shown"], 5);
        assert_eq!(all["truncated"], false);
        let feed_row = all["ips"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["ip"] == "198.51.100.1")
            .unwrap();
        assert_eq!(feed_row["feed_name"], "FireHOL");
        assert_eq!(feed_row["per_ip"], false);
        assert_eq!(feed_row["drop_packets"], 0);
        assert_eq!(feed_row["drop_bytes"], 0);
        let cats = all["categories"].as_array().unwrap();
        assert!(cats.iter().any(|c| c["key"] == "ssh" && c["count"] == 2));
        assert!(cats.iter().any(|c| c["key"] == "import" && c["count"] == 1));
    }

    #[test]
    fn test_parse_nft_set_counters_json() {
        let mut out = HashMap::new();
        let v4_json = json!({
            "nftables": [
                { "metainfo": { "version": "1.1.6" } },
                {
                    "set": {
                        "family": "inet",
                        "name": "blocked_ip4",
                        "table": "zora_block",
                        "elem": [
                            {
                                "elem": {
                                    "val": "198.51.100.2",
                                    "counter": { "packets": 42, "bytes": 3360 }
                                }
                            },
                            {
                                "elem": {
                                    "val": { "prefix": { "addr": "203.0.113.0", "len": 24 } },
                                    "counter": { "packets": 7, "bytes": 420 }
                                }
                            },
                            {
                                "elem": {
                                    "val": "198.51.100.3"
                                }
                            },
                            "10.0.0.5",
                            { "prefix": { "addr": "10.1.0.0", "len": 16 } },
                            { "range": ["192.0.2.1", "192.0.2.5"] }
                        ]
                    }
                },
                {
                    "set": {
                        "family": "inet",
                        "name": "blocked_mac",
                        "table": "zora_block",
                        "elem": [
                            {
                                "elem": {
                                    "val": "aa:bb:cc:dd:ee:01",
                                    "counter": { "packets": 99, "bytes": 9900 }
                                }
                            }
                        ]
                    }
                }
            ]
        })
        .to_string();

        let v6_json = json!({
            "nftables": [
                {
                    "set": {
                        "family": "inet",
                        "name": "blocked_ip6",
                        "table": "zora_block",
                        "elem": [
                            {
                                "elem": {
                                    "val": "2001:db8::1",
                                    "counter": { "packets": 3, "bytes": 240 }
                                }
                            },
                            {
                                "elem": {
                                    "val": { "prefix": { "addr": "2001:db8:1::", "len": 48 } },
                                    "counter": { "packets": 9, "bytes": 720 }
                                }
                            }
                        ]
                    }
                }
            ]
        })
        .to_string();

        parse_nft_set_counters_json(&v4_json, &mut out);
        parse_nft_set_counters_json(&v6_json, &mut out);
        parse_nft_set_counters_json("not valid json", &mut out);

        assert_eq!(out.get("198.51.100.2"), Some(&(42, 3360)));
        assert_eq!(out.get("203.0.113.0/24"), Some(&(7, 420)));
        assert_eq!(out.get("198.51.100.3"), Some(&(0, 0)));
        assert_eq!(out.get("10.0.0.5"), Some(&(0, 0)));
        assert_eq!(out.get("10.1.0.0/16"), Some(&(0, 0)));
        assert_eq!(out.get("2001:db8::1"), Some(&(3, 240)));
        assert_eq!(out.get("2001:db8:1::/48"), Some(&(9, 720)));
        assert!(!out.contains_key("aa:bb:cc:dd:ee:01"));
    }

    #[tokio::test]
    async fn test_rpc_domainhits_and_dnsradar() {
        let dir = TestDir::new("dnsradar");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        fs::write(
            tmp.join("uci").join("dhcp"),
            "config dnsmasq\n\toption logqueries '1'\n",
        )
        .unwrap();
        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:01 192.168.1.50 macbook *\n",
        )
        .unwrap();
        fs::write(
            state.join("domains.meta.json"),
            json!({ "enabled": true, "paused_until": 0 }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("apps.json"),
            json!({
                "apps": [{
                    "id": "yt",
                    "name": "YouTube",
                    "sigs": [{ "host": "googlevideo.com", "manual": true }]
                }]
            })
            .to_string(),
        )
        .unwrap();

        let now = now_unix_secs();
        let cur_hr = (now / 3600).to_string();
        fs::write(
            tmp.join("zora-dnshits.json"),
            json!({
                "hours": {
                    cur_hr: {
                        "total": 3,
                        "d": { "ads.example.com": 2, "trk.example.com": 1 },
                        "c": { "192.168.1.50": 3 }
                    }
                },
                "recent": [
                    { "ts": now - 120, "domain": "trk.example.com", "ip": "192.168.1.50", "rule": "trk.example.com", "source": "manual" },
                    { "ts": now - 10, "domain": "ads.example.com", "ip": "192.168.1.50", "rule": "ads.example.com", "source": "manual" }
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("zora-dns-ips.json"),
            json!({
                "198.51.100.10": { "t": now - 5, "h": "rr1.googlevideo.com" }
            })
            .to_string(),
        )
        .unwrap();

        disp.ebpf.restore_dns_sample(DnsSample {
            ip: "198.51.100.20".to_string(),
            host: "edge.googlevideo.com".to_string(),
            cnames: vec![],
            ts: now,
            ifindex: 2,
        });

        let dh = disp.rpc_domainhits(&json!({ "limit": 10, "range": "24h" }));
        assert_eq!(dh["success"], true);
        assert_eq!(dh["enabled"], true);
        assert_eq!(dh["cached"], false);
        assert_eq!(dh["count"], 3);
        assert_eq!(dh["persisted_hours"], 1);
        assert_eq!(dh["series"].as_array().unwrap().len(), 24);
        assert_eq!(dh["hits"][0]["domain"], "ads.example.com");

        // Regression: authoritative `domains.json` feed attribution must override stale `recent[].source == "manual"`.
        fs::write(
            state.join("feeds.json"),
            json!({ "feeds": [{ "id": 18, "name": "AWAvenue CN Ads" }] }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("domains.json"),
            json!({ "enabled": true, "names": { "ads.example.com": "18" } }).to_string(),
        )
        .unwrap();
        let dh_attr = disp.rpc_domainhits(&json!({ "limit": 10, "range": "24h" }));
        assert_eq!(dh_attr["top_domains"][0]["domain"], "ads.example.com");
        assert_eq!(dh_attr["top_domains"][0]["source"], "feed");
        assert_eq!(dh_attr["top_domains"][0]["feed"], "18");
        assert_eq!(dh_attr["top_domains"][0]["blocked_by"], "AWAvenue CN Ads");
        assert_eq!(dh_attr["hits"][0]["source"], "feed");
        assert_eq!(dh_attr["hits"][0]["blocked_by"], "AWAvenue CN Ads");

        let dh_1h = disp.rpc_domainhits(&json!({ "range": "1h" }));
        assert_eq!(dh_1h["series"].as_array().unwrap().len(), 12);
        assert_eq!(dh_1h["count"], 2);

        let dr = disp.rpc_dnsradar(&json!({ "range": "24h" }));
        assert_eq!(dr["success"], true);
        assert_eq!(dr["feature_enabled"], true);
        assert_eq!(dr["domain_log"], true);
        assert_eq!(dr["hit_count"], 3);
        assert_eq!(dr["hits"][0]["name"], "macbook");
        assert_eq!(dr["top_clients"][0]["name"], "macbook");
        assert_eq!(dr["learned_count"], 2);
        assert_eq!(dr["dns_learn_active"], true);
        let samples = dr["samples"].as_array().unwrap();
        assert_eq!(samples.len(), 2);
        assert_eq!(samples[0]["ip"], "198.51.100.20");
        assert_eq!(samples[0]["app"], "YouTube");

        // modules_snapshot build_dnsradar must return complete 24h series, top_domains, top_clients,
        // hit_count, and feed/client attribution (never hardcoded empty arrays).
        let snap_dr = disp.build_dnsradar(&json!({ "domain_log": true, "dns_learn": true }));
        assert_eq!(snap_dr["success"], true);
        assert_eq!(snap_dr["feature_enabled"], true);
        assert_eq!(snap_dr["domain_log"], true);
        assert_eq!(snap_dr["range"], "24h");
        assert_eq!(snap_dr["hit_count"], 3);
        let snap_series = snap_dr["series"].as_array().unwrap();
        assert_eq!(snap_series.len(), 24);
        assert!(snap_series.iter().any(|b| val_u64(b.get("count")) > 0));
        let snap_top_domains = snap_dr["top_domains"].as_array().unwrap();
        assert!(!snap_top_domains.is_empty());
        assert_eq!(snap_top_domains[0]["domain"], "ads.example.com");
        assert_eq!(snap_top_domains[0]["source"], "feed");
        assert_eq!(snap_top_domains[0]["blocked_by"], "AWAvenue CN Ads");
        let snap_top_clients = snap_dr["top_clients"].as_array().unwrap();
        assert!(!snap_top_clients.is_empty());
        assert_eq!(snap_top_clients[0]["name"], "macbook");
        assert_eq!(snap_top_clients[0]["count"], 3);
        assert_eq!(snap_dr["hits"][0]["name"], "macbook");
        assert_eq!(snap_dr["hits"][0]["blocked_by"], "AWAvenue CN Ads");

        // Disabled feature shape
        fs::write(
            state.join("features.json"),
            json!({ "dns_radar": false }).to_string(),
        )
        .unwrap();
        let dis = disp.rpc_dnsradar(&json!({ "range": "7d" }));
        assert_eq!(dis["feature_enabled"], false);
        assert_eq!(dis["range"], "7d");
        assert_eq!(dis["hit_count"], 0);
        let dis_snap = disp.build_dnsradar(&json!({}));
        assert_eq!(dis_snap["feature_enabled"], false);
        assert_eq!(dis_snap["series"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn test_rpc_ingressradar_reuse() {
        let dir = TestDir::new("ingressradar");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        let now = now_unix_secs();
        fs::write(
            state.join("login.log"),
            format!("{now}|ssh|failure|198.51.100.7|root|bad password\n"),
        )
        .unwrap();
        let res = disp.rpc_ingressradar();
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["fail_24h"], 1);
        assert_eq!(res["active_blocks"], 0);
        assert_eq!(res["feed_rules"], 0);
    }

    #[tokio::test]
    async fn test_rpc_ingressradar_active_blocks_feed_rules_and_expiry() {
        let dir = TestDir::new("ingressradar-counts");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        let now = now_unix_secs();
        let blocked = json!({
            "198.51.100.1": { "source": "feed", "feed": 1, "since": now - 120 },
            "198.51.100.2": { "source": "feed", "feed": 1, "since": now - 100, "expires": 0 },
            "198.51.100.3": { "source": "feed", "feed": 1, "since": now - 90, "expires": now + 3600 },
            "198.51.100.4": { "source": "feed", "feed": 1, "since": now - 80, "expires": now - 5 },
            "203.0.113.1": { "source": "manual", "note": "perm", "since": now - 70 },
            "203.0.113.2": { "note": "implicit-manual", "since": now - 60, "expires": 0 },
            "203.0.113.3": { "source": "auto", "note": "active-auto", "since": now - 50, "expires": now + 3600 },
            "203.0.113.4": { "source": "manual", "note": "expired-manual", "since": now - 40, "expires": now - 1 },
            "203.0.113.5": { "source": "auto", "note": "expired-auto", "since": now - 30, "expires": now },
        });
        fs::write(
            state.join("blocked_ips.json"),
            serde_json::to_string(&blocked).unwrap(),
        )
        .unwrap();

        let res = disp.rpc_ingressradar();
        assert_eq!(res["success"], true);
        assert_eq!(res["feed_rules"], 3);
        assert_eq!(res["active_blocks"], 3);
        assert_eq!(res["auto_24h"], 1);

        let recent = res["recent_blocks"].as_array().unwrap();
        assert_eq!(recent.len(), 3);
        let ips: Vec<&str> = recent
            .iter()
            .filter_map(|e| e["ip"].as_str())
            .collect();
        assert_eq!(ips, vec!["203.0.113.3", "203.0.113.2", "203.0.113.1"]);
    }

    #[tokio::test]
    async fn test_rpc_blockaudit_reverse_and_truncation() {
        let dir = TestDir::new("blockaudit");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        fs::write(
            state.join("block-audit.log"),
            "1000\tblock\taa:bb:cc:dd:ee:01\t192.168.1.10\tmanual\n\
             malformed-line\n\
             1001\tunblock\taa:bb:cc:dd:ee:01\t192.168.1.10\tcleared\twith-tab\n\
             1002\tcurfew\taa:bb:cc:dd:ee:02\t192.168.1.11\tnight\n",
        )
        .unwrap();

        let res = disp.rpc_blockaudit(&json!({ "limit": 2 }));
        assert_eq!(res["success"], true);
        assert_eq!(res["total"], 3);
        assert_eq!(res["count"], 2);
        assert_eq!(res["truncated"], true);
        assert_eq!(res["events"][0]["ts"], "1002");
        assert_eq!(res["events"][0]["kind"], "curfew");
        assert_eq!(res["events"][1]["note"], "cleared\twith-tab");
    }

    #[tokio::test]
    async fn test_rpc_loglist_auth_propagation_and_host_enrichment() {
        let dir = TestDir::new("loglist");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        fs::write(
            tmp.join("dhcp.leases"),
            "1900000000 aa:bb:cc:dd:ee:01 192.168.1.10 laptop *\n",
        )
        .unwrap();
        fs::write(
            tmp.join("uci").join("dhcp"),
            "config host\n\toption name 'nas'\n\toption mac 'aa:bb:cc:dd:ee:02'\n\toption ip '192.168.1.20'\n",
        )
        .unwrap();
        fs::write(
            state.join("login.log"),
            "1700000001|ssh|success|192.168.1.10|root|auth=publickey key=ed25519\n\
             1700000005|ssh|disconnect|192.168.1.10|root|session closed\n\
             1700000009|ssh|disconnect|192.168.1.20|admin|auth=password already tagged\n\
             1700000012|web|failure|198.51.100.88|root|bad pass\n",
        )
        .unwrap();

        let res = disp.rpc_loglist(&json!({ "limit": 3 }));
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["total"], 4);
        assert_eq!(res["truncated"], true);

        let entries = res["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0]["ts"], 1700000012);
        assert_eq!(entries[1]["host"], "nas");
        assert_eq!(entries[1]["detail"], "auth=password already tagged");
        assert_eq!(entries[2]["host"], "laptop");
        assert_eq!(entries[2]["detail"], "auth=publickey session closed");
    }

    #[tokio::test]
    async fn test_domain_attribution_cache_hit_invalidation_and_parity() {
        use std::time::{Duration, SystemTime};

        let dir = TestDir::new("domain-attr-cache");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        fs::write(
            tmp.join("uci").join("dhcp"),
            "config dnsmasq\n\toption logqueries '1'\n",
        )
        .unwrap();
        fs::write(
            state.join("domains.meta.json"),
            json!({ "enabled": true, "paused_until": 0 }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("feeds.json"),
            json!({
                "feeds": [
                    { "id": 18, "name": "AWAvenue CN Ads" },
                    { "id": 22, "name": "OISD Small" }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let now = now_unix_secs();
        let cur_hr = (now / 3600).to_string();
        fs::write(
            tmp.join("zora-dnshits.json"),
            json!({
                "hours": {
                    cur_hr: {
                        "total": 15,
                        "d": {
                            "sub.ads.example.com": 5,
                            "num.tracker.net": 4,
                            "manual-note.test": 3,
                            "manual-plain.test": 2,
                            "removed.test": 1
                        },
                        "c": { "192.168.1.50": 15 }
                    }
                },
                "recent": [
                    { "ts": now - 10, "domain": "sub.ads.example.com", "ip": "192.168.1.50", "rule": "sub.ads.example.com", "source": "manual" },
                    { "ts": now - 20, "domain": "num.tracker.net", "ip": "192.168.1.50" },
                    { "ts": now - 30, "domain": "manual-note.test", "ip": "192.168.1.50" },
                    { "ts": now - 40, "domain": "manual-plain.test", "ip": "192.168.1.50" },
                    { "ts": now - 50, "domain": "removed.test", "ip": "192.168.1.50" }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let dom_path = state.join("domains.json");
        let doc_v1 = json!({
            "enabled": true,
            "names": {
                "ads.example.com": "18",
                "num.tracker.net": 22,
                "manual-note.test": { "source": "manual", "note": "custom note" },
                "manual-plain.test": { "source": "manual" }
            }
        })
        .to_string();
        fs::write(&dom_path, &doc_v1).unwrap();

        // Cache hit: consecutive calls reuse the exact same Arc without re-parsing.
        let first = load_cached_domain_attribution(&dom_path);
        let second = load_cached_domain_attribution(&dom_path);
        assert!(
            Arc::ptr_eq(&first, &second),
            "unchanged domains.json must reuse cached Arc"
        );

        let dr1 = disp.rpc_dnsradar(&json!({ "range": "24h" }));
        let dr2 = disp.rpc_dnsradar(&json!({ "range": "24h" }));
        assert_eq!(dr1["success"], true);
        assert_eq!(dr1["hit_count"], 15);
        assert_eq!(dr1["hits"], dr2["hits"]);
        assert_eq!(dr1["top_domains"], dr2["top_domains"]);

        let hits = dr1["hits"].as_array().unwrap();
        assert_eq!(hits[0]["domain"], "sub.ads.example.com");
        assert_eq!(hits[0]["rule"], "ads.example.com");
        assert_eq!(hits[0]["source"], "feed");
        assert_eq!(hits[0]["feed"], "18");
        assert_eq!(hits[0]["blocked_by"], "AWAvenue CN Ads");
        assert_eq!(hits[0]["mode"], "suffix");
        assert_eq!(hits[1]["domain"], "num.tracker.net");
        assert_eq!(hits[1]["source"], "feed");
        assert_eq!(hits[1]["feed"], "22");
        assert_eq!(hits[1]["blocked_by"], "OISD Small");
        assert_eq!(hits[2]["domain"], "manual-note.test");
        assert_eq!(hits[2]["source"], "manual");
        assert_eq!(hits[2]["blocked_by"], "manual: custom note");
        assert_eq!(hits[3]["domain"], "manual-plain.test");
        assert_eq!(hits[3]["source"], "manual");
        assert_eq!(hits[3]["blocked_by"], "manual");
        assert_eq!(hits[4]["domain"], "removed.test");
        assert_eq!(hits[4]["source"], "removed");
        assert_eq!(hits[4]["blocked_by"], "removed");

        // Invalidation on file size change.
        let doc_v2 = json!({
            "enabled": true,
            "names": {
                "ads.example.com": { "source": "manual", "note": "override" },
                "num.tracker.net": 22
            }
        })
        .to_string();
        assert_ne!(doc_v1.len(), doc_v2.len());
        fs::write(&dom_path, &doc_v2).unwrap();
        let third = load_cached_domain_attribution(&dom_path);
        assert!(
            !Arc::ptr_eq(&first, &third),
            "size change must invalidate cached attribution"
        );
        let dr3 = disp.rpc_dnsradar(&json!({ "range": "24h" }));
        assert_eq!(dr3["hits"][0]["source"], "manual");
        assert_eq!(dr3["hits"][0]["blocked_by"], "manual: override");

        // Invalidation on mtime change with identical file size.
        let doc_v3 = doc_v1.replacen("\"18\"", "\"22\"", 1);
        assert_eq!(doc_v1.len(), doc_v3.len());
        fs::write(&dom_path, &doc_v1).unwrap();
        let before_mtime = load_cached_domain_attribution(&dom_path);
        fs::write(&dom_path, &doc_v3).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&dom_path)
            .unwrap()
            .set_modified(SystemTime::now() + Duration::from_secs(5))
            .unwrap();
        let after_mtime = load_cached_domain_attribution(&dom_path);
        assert!(
            !Arc::ptr_eq(&before_mtime, &after_mtime),
            "mtime change with identical size must invalidate cached attribution"
        );
        let dr4 = disp.rpc_dnsradar(&json!({ "range": "24h" }));
        assert_eq!(dr4["hits"][0]["source"], "feed");
        assert_eq!(dr4["hits"][0]["feed"], "22");
        assert_eq!(dr4["hits"][0]["blocked_by"], "OISD Small");

        // Clean eviction and fallback when domains.json is deleted.
        fs::remove_file(&dom_path).unwrap();
        let after_del = load_cached_domain_attribution(&dom_path);
        assert!(after_del.rules.is_empty());
        assert!(
            !domain_attr_cache().read().unwrap().contains_key(&dom_path),
            "deleted domains.json must evict stale cache entry"
        );
        let dr5 = disp.rpc_dnsradar(&json!({ "range": "24h" }));
        assert_eq!(dr5["success"], true);
        assert_eq!(dr5["hits"][0]["source"], "manual");
        assert_eq!(dr5["hits"][1]["source"], "removed");
    }

    #[tokio::test]
    async fn test_rpc_loglist_prefers_hot_tmpfs_login_log() {
        let dir = TestDir::new("loglist-hot");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        let disp = build_test_dispatcher(&state, &tmp).await;

        fs::write(
            state.join("login.log"),
            "1700000001|ssh|success|192.168.1.10|root|auth=publickey\n",
        )
        .unwrap();

        // Empty tmpfs file (len == 0) must fall back to checkpointed state login.log.
        fs::write(tmp.join("zora-login.log"), "").unwrap();
        let fallback = disp.rpc_loglist(&json!({ "limit": 10 }));
        assert_eq!(fallback["success"], true);
        assert_eq!(fallback["total"], 1);
        assert_eq!(fallback["entries"][0]["ts"], 1700000001);

        // Non-empty tmpfs zora-login.log takes precedence over checkpointed state login.log.
        fs::write(
            tmp.join("zora-login.log"),
            "1700000010|web|failure|198.51.100.9|admin|bad pass\n\
             1700000020|ssh|success|192.168.1.11|root|auth=password\n",
        )
        .unwrap();
        let hot = disp.rpc_loglist(&json!({ "limit": 10 }));
        assert_eq!(hot["success"], true);
        assert_eq!(hot["total"], 2);
        assert_eq!(hot["entries"][0]["ts"], 1700000020);
        assert_eq!(hot["entries"][1]["ts"], 1700000010);
    }
}
