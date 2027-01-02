//! Strictly read-only M2 System, Storage, Logs, Prefs, Icons, Notify, Updates,
//! and STUN RPC handlers on [`ZoraDispatcher`].
//!
//! STRICT M2 INVARIANTS:
//! - Zero disk writes anywhere (`/etc/zora/*`, `/tmp/zora-stun-cache.json`,
//!   `/tmp/zora-update-check.json`, `domains.meta.json`, etc.).
//! - Zero multi-MB `serde_json::Value` DOM allocations (`zora-events.log`,
//!   `appstats.json`, `domains.json`, `apps.json`).
//! - Enforce `UBUS_MAX_MSGLEN` (1 MiB) on `exportconfig` and `evloglist`.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Arc;
use std::time::Instant;

use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::net::{lookup_host, UdpSocket};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

use crate::params::{param_bool, param_str, param_usize};
use crate::rpc::{is_non_proxy_ob, val_u64, DeviceRow, ZoraDispatcher};
#[cfg(target_os = "linux")]
use crate::state::local_tm;
use crate::state::{
    clean_geo_ip, de_bool_or_false, de_dev_4way_map, de_map_or_empty, de_opt_bool,
    de_opt_u64_lenient, de_string_or_default, de_u64_lenient, de_u64_map_or_empty,
    de_vec_or_empty, detect_wan_dev, format_local_day, is_private_or_special_ip,
    is_private_or_special_ipv4, mask_notify_url, normalize_mac, now_unix_secs, parse_day_ts,
    read_json_typed, read_meminfo, read_storage_policy_for_mem, read_string_bounded,
    read_uci_option, MaybeObj,
};

/// ubus hard message ceiling (1 MiB) and safe payload budgets.
const UBUS_MAX_MSGLEN: usize = 1024 * 1024;
const EVLOG_MAX_PAYLOAD_BYTES: usize = 920 * 1024;
const EXPORT_MAX_SINGLE_FILE_BYTES: u64 = 256 * 1024;
const EXPORT_MAX_TOTAL_BYTES: u64 = 900 * 1024;

/// In-memory cache TTLs (strictly RAM-only, never persisted to disk).
const STUN_CACHE_TTL: Duration = Duration::from_secs(60);
const UPDATE_CACHE_TTL: Duration = Duration::from_secs(7200);

const GITHUB_RELEASE_API: &str = "https://api.github.com/repos/rheatin/Zora/releases/latest";
const GITHUB_RELEASES_LIST_API: &str =
    "https://api.github.com/repos/rheatin/Zora/releases?per_page=30";
const GITHUB_RELEASE_WEB: &str = "https://github.com/rheatin/Zora/releases/latest";
const GITHUB_RELEASE_COMPARE_BASE: &str = "https://github.com/rheatin/Zora/compare";

const FEATURE_KEYS: [&str; 8] = [
    "adblock",
    "feeds",
    "dns_learn",
    "dns_radar",
    "appid",
    "game_qos",
    "presence",
    "wg",
];

const NOTIFY_EVENT_NAMES: [&str; 12] = [
    "auto_block",
    "new_device",
    "expire",
    "final_fallback",
    "dep_down",
    "dep_up",
    "daily_report",
    "sys_alert",
    "qos_alert",
    "autodirect_change",
    "autodirect_patrol",
    "app_quota",
];

const REPORT_SECTION_KEYS: [&str; 8] = [
    "traffic",
    "top_clients",
    "autodirect",
    "security",
    "dns_block",
    "proxy_ledger",
    "apps",
    "health",
];

// User config & rule files included in `exportconfig`.
// Derived runtime caches (e.g. `app_ips.json`) are intentionally excluded.
const EXPORT_CONFIG_FILES: [(&str, &str); 38] = [
    ("blocked_ips", "blocked_ips.json"),
    ("blocked", "blocked.json"),
    ("names", "names.json"),
    ("schedule", "schedule.json"),
    ("curfew_policies", "curfew_policies.json"),
    ("limits", "limits.json"),
    ("forgotten", "forgotten.json"),
    ("proxy_budget", "proxy_budget.json"),
    ("notify", "notify.json"),
    ("alert_cfg", "alert_cfg.json"),
    ("groups", "groups.json"),
    ("ports", "ports.json"),
    ("whitelist", "whitelist.json"),
    ("feeds", "feeds.json"),
    ("auto", "auto.json"),
    ("trusted_proxies", "trusted_proxies.json"),
    ("ui_prefs", "ui_prefs.json"),
    ("features", "features.json"),
    ("storage_policy", "storage_policy.json"),
    ("geoip", "geoip.json"),
    ("custom_icons", "custom_icons.json"),
    ("device_icons", "device_icons.json"),
    ("apps", "apps.json"),
    ("app_qos", "app_qos.json"),
    ("app_quotas", "app_quotas.json"),
    ("gameqos", "gameqos.json"),
    ("domains", "domains.json"),
    ("known_devices", "known_devices.json"),
    ("panic", "panic.json"),
    ("tick", "tick.json"),
    ("aliases", "aliases.json"),
    ("fingerprint", "fingerprint.json"),
    ("autodirect", "autodirect.json"),
    ("arp_guard", "arp_guard.json"),
    ("inbound", "inbound.json"),
    ("manual_routes", "manual_routes.json"),
    ("sample", "sample.json"),
    ("scan", "scan.json"),
];

const STUN_SERVERS: [(&str, u16, &str); 6] = [
    ("stun.chat.bilibili.com", 3478, "CN"),
    ("stun.miwifi.com", 3478, "CN"),
    ("stun.douyucdn.cn", 18000, "CN"),
    ("stun.voipbuster.com", 3478, "INTL"),
    ("stun.cloudflare.com", 3478, "INTL"),
    ("stun.l.google.com", 19302, "INTL"),
];

const STUN_MAGIC_COOKIE: u32 = 0x2112_A442;
const STUN_MAGIC_BYTES: [u8; 4] = STUN_MAGIC_COOKIE.to_be_bytes();

static STUN_TX_SEQ: AtomicU64 = AtomicU64::new(1);

// =============================================================================
// Zero-DOM Streaming Helpers for Multi-MB JSON Files
// =============================================================================

/// Streaming counter that records direct map key count and estimated compact JSON
/// byte size of a JSON subtree without allocating any DOM nodes.
#[derive(Debug, Default, Clone, Copy)]
struct CountAndSizeMap {
    keys: usize,
    bytes: usize,
}

struct JsonSizeEstimator;

impl<'de> Visitor<'de> for JsonSizeEstimator {
    type Value = usize;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("any JSON value for size estimation")
    }

    fn visit_bool<E: de::Error>(self, v: bool) -> Result<usize, E> {
        Ok(if v { 4 } else { 5 })
    }

    fn visit_i64<E: de::Error>(self, v: i64) -> Result<usize, E> {
        Ok(decimal_len_i64(v))
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<usize, E> {
        Ok(decimal_len_u64(v))
    }

    fn visit_f64<E: de::Error>(self, v: f64) -> Result<usize, E> {
        Ok(if v.is_finite() { 8 } else { 4 })
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<usize, E> {
        Ok(v.len().saturating_add(2))
    }

    fn visit_none<E: de::Error>(self) -> Result<usize, E> {
        Ok(4)
    }

    fn visit_unit<E: de::Error>(self) -> Result<usize, E> {
        Ok(4)
    }

    fn visit_some<D: Deserializer<'de>>(self, de: D) -> Result<usize, D::Error> {
        de.deserialize_any(self)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<usize, A::Error> {
        let mut total = 2usize; // "[]"
        let mut count = 0usize;
        while let Some(sz) = seq.next_element::<JsonSizeToken>()? {
            if count > 0 {
                total = total.saturating_add(1);
            }
            total = total.saturating_add(sz.0);
            count += 1;
        }
        Ok(total)
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<usize, A::Error> {
        let mut total = 2usize; // "{}"
        let mut count = 0usize;
        while let Some((k_len, v_sz)) = map.next_entry::<KeyLenToken, JsonSizeToken>()? {
            if count > 0 {
                total = total.saturating_add(1);
            }
            // `"key":val`
            total = total
                .saturating_add(k_len.0)
                .saturating_add(3)
                .saturating_add(v_sz.0);
            count += 1;
        }
        Ok(total)
    }
}

struct JsonSizeToken(usize);

impl<'de> Deserialize<'de> for JsonSizeToken {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(JsonSizeEstimator).map(Self)
    }
}

struct KeyLenToken(usize);

struct KeyLenVisitor;

impl<'de> Visitor<'de> for KeyLenVisitor {
    type Value = KeyLenToken;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON object key")
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok(KeyLenToken(v.len()))
    }
}

impl<'de> Deserialize<'de> for KeyLenToken {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_str(KeyLenVisitor)
    }
}

struct CountAndSizeMapVisitor;

impl<'de> Visitor<'de> for CountAndSizeMapVisitor {
    type Value = CountAndSizeMap;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON object or ignored non-object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut keys = 0usize;
        let mut bytes = 2usize; // "{}"
        while let Some((k_len, v_sz)) = map.next_entry::<KeyLenToken, JsonSizeToken>()? {
            if keys > 0 {
                bytes = bytes.saturating_add(1);
            }
            bytes = bytes
                .saturating_add(k_len.0)
                .saturating_add(3)
                .saturating_add(v_sz.0);
            keys += 1;
        }
        Ok(CountAndSizeMap { keys, bytes })
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(CountAndSizeMap::default())
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(CountAndSizeMap::default())
    }
    fn visit_some<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Deserialize<'de> for CountAndSizeMap {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(CountAndSizeMapVisitor)
    }
}

fn decimal_len_u64(mut n: u64) -> usize {
    if n == 0 {
        return 1;
    }
    let mut len = 0;
    while n > 0 {
        n /= 10;
        len += 1;
    }
    len
}

fn decimal_len_i64(n: i64) -> usize {
    if n < 0 {
        1 + decimal_len_u64(n.unsigned_abs())
    } else {
        decimal_len_u64(n as u64)
    }
}

#[derive(Default, Deserialize)]
struct AppStatsLedgerSlim {
    #[serde(default)]
    proxy: CountAndSizeMap,
    #[serde(default)]
    node: CountAndSizeMap,
    #[serde(default)]
    ph: CountAndSizeMap,
    #[serde(default)]
    pdays: CountAndSizeMap,
}

// ---------- Zero-DOM `domains.meta.json` & `domains.json` Streaming ----------

#[derive(Debug, Default, Deserialize)]
struct DomainsMetaSlim {
    #[serde(default, deserialize_with = "de_opt_bool")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    paused_until: u64,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    count: Option<u64>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    manual_count: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    feed_count: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    allow_count: u64,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    skipped_parent_no_ups: Option<u64>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    skipped_parent: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    src_mtime: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    src_size: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    src_ino: u64,
}

#[derive(Debug, Default)]
struct DomainMetaResolved {
    enabled: bool,
    paused_until: u64,
    count: u64,
    manual_count: u64,
    feed_count: u64,
    allow_count: u64,
    skipped_parent_no_ups: u64,
}

#[derive(Default, Deserialize)]
struct DomainsHeaderPass {
    #[serde(default, deserialize_with = "de_opt_bool")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    paused_until: u64,
    #[serde(default, deserialize_with = "de_key_set")]
    allow: HashSet<String>,
}

struct KeySetVisitor;

impl<'de> Visitor<'de> for KeySetVisitor {
    type Value = HashSet<String>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON object whose keys are collected")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut set = HashSet::new();
        while let Some((k, _)) = map.next_entry::<String, IgnoredAny>()? {
            if !k.is_empty() {
                set.insert(k.to_ascii_lowercase());
            }
        }
        Ok(set)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(HashSet::new())
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(HashSet::new())
    }
    fn visit_some<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

fn de_key_set<'de, D: Deserializer<'de>>(de: D) -> Result<HashSet<String>, D::Error> {
    de.deserialize_any(KeySetVisitor)
}

/// Classifies a single entry inside `domains.json -> names` without retaining any strings.
enum DomainEntryKind {
    Feed,
    Manual,
}

struct DomainEntryKindVisitor;

impl<'de> Visitor<'de> for DomainEntryKindVisitor {
    type Value = DomainEntryKind;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a domain entry metadata object or compact feed id")
    }

    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Feed)
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Feed)
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Feed)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut is_feed = false;
        while let Some(key) = map.next_key::<String>()? {
            if key == "source" {
                if let Some(src) = map.next_value::<Option<String>>()? {
                    if src == "feed" {
                        is_feed = true;
                    }
                }
            } else if key == "feed" {
                let v: Value = map.next_value()?;
                if match &v {
                    Value::String(s) => !s.is_empty(),
                    Value::Number(_) => true,
                    _ => false,
                } {
                    is_feed = true;
                }
            } else {
                let _ = map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(if is_feed {
            DomainEntryKind::Feed
        } else {
            DomainEntryKind::Manual
        })
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Manual)
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Manual)
    }
    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Manual)
    }
    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DomainEntryKind::Manual)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(DomainEntryKind::Manual)
    }
}

impl<'de> Deserialize<'de> for DomainEntryKind {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(DomainEntryKindVisitor)
    }
}

fn match_domain_suffix(allow: &HashSet<String>, domain: &str) -> bool {
    if allow.is_empty() || domain.is_empty() {
        return false;
    }
    let mut cur = domain;
    loop {
        if allow.contains(cur) {
            return true;
        }
        match cur.find('.') {
            Some(dot) => cur = &cur[dot + 1..],
            None => return false,
        }
    }
}

fn stream_count_domains_file(path: &Path) -> Option<DomainMetaResolved> {
    // Pass 1: tiny header + allow set (`names` skipped via IgnoredAny, zero allocations).
    let hdr = read_json_typed::<DomainsHeaderPass>(path)?;
    let mut allow_ancestors = HashSet::new();
    for al in &hdr.allow {
        let mut cur = al.as_str();
        while let Some(dot) = cur.find('.') {
            cur = &cur[dot + 1..];
            if !cur.is_empty() {
                allow_ancestors.insert(cur.to_string());
            }
        }
    }

    // Pass 2: stream-count `names` map entries without retaining domain keys.
    struct NamesPass<'a> {
        allow: &'a HashSet<String>,
        allow_ancestors: &'a HashSet<String>,
    }

    #[derive(Default)]
    struct NamesCount {
        total: u64,
        manual: u64,
        feed: u64,
        skipped_parent: u64,
    }

    struct NamesMapSeed<'a>(&'a NamesPass<'a>);

    impl<'de, 'a> de::DeserializeSeed<'de> for NamesMapSeed<'a> {
        type Value = NamesCount;

        fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
            struct NamesMapVisitor<'a>(&'a NamesPass<'a>);

            impl<'de, 'a> Visitor<'de> for NamesMapVisitor<'a> {
                type Value = NamesCount;

                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("domains.names object")
                }

                fn visit_map<A: MapAccess<'de>>(
                    self,
                    mut map: A,
                ) -> Result<Self::Value, A::Error> {
                    let mut out = NamesCount::default();
                    while let Some((dom, kind)) = map.next_entry::<String, DomainEntryKind>()? {
                        out.total += 1;
                        match kind {
                            DomainEntryKind::Feed => out.feed += 1,
                            DomainEntryKind::Manual => out.manual += 1,
                        }
                        if !self.0.allow_ancestors.is_empty() {
                            let low = dom.to_ascii_lowercase();
                            if self.0.allow_ancestors.contains(&low)
                                && !match_domain_suffix(self.0.allow, &low)
                            {
                                out.skipped_parent += 1;
                            }
                        }
                    }
                    Ok(out)
                }

                fn visit_seq<A: SeqAccess<'de>>(
                    self,
                    mut seq: A,
                ) -> Result<Self::Value, A::Error> {
                    while seq.next_element::<IgnoredAny>()?.is_some() {}
                    Ok(NamesCount::default())
                }
                fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
                fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
                fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
                fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
                fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
                fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
                fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                    Ok(NamesCount::default())
                }
            }

            de.deserialize_any(NamesMapVisitor(self.0))
        }
    }

    struct RootSeed<'a>(&'a NamesPass<'a>);

    impl<'de, 'a> de::DeserializeSeed<'de> for RootSeed<'a> {
        type Value = NamesCount;

        fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
            struct RootVisitor<'a>(&'a NamesPass<'a>);

            impl<'de, 'a> Visitor<'de> for RootVisitor<'a> {
                type Value = NamesCount;

                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("domains.json root object")
                }

                fn visit_map<A: MapAccess<'de>>(
                    self,
                    mut map: A,
                ) -> Result<Self::Value, A::Error> {
                    let mut counts = NamesCount::default();
                    while let Some(key) = map.next_key::<String>()? {
                        if key == "names" {
                            counts = map.next_value_seed(NamesMapSeed(self.0))?;
                        } else {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                    }
                    Ok(counts)
                }
            }

            de.deserialize_map(RootVisitor(self.0))
        }
    }

    let file = File::open(path).ok()?;
    let reader = BufReader::with_capacity(16 * 1024, file);
    let mut deserializer = serde_json::Deserializer::from_reader(reader);
    let pass = NamesPass {
        allow: &hdr.allow,
        allow_ancestors: &allow_ancestors,
    };
    let counts = de::DeserializeSeed::deserialize(RootSeed(&pass), &mut deserializer).ok()?;

    Some(DomainMetaResolved {
        enabled: hdr.enabled.unwrap_or(true),
        paused_until: hdr.paused_until,
        count: counts.total,
        manual_count: counts.manual,
        feed_count: counts.feed,
        allow_count: hdr.allow.len() as u64,
        skipped_parent_no_ups: counts.skipped_parent,
    })
}

// =============================================================================
// Daily Report Streaming Structs
// =============================================================================

#[derive(Default, Deserialize)]
struct TrafficDaySlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pu: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    wrx: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    wtx: u64,
    #[serde(default, deserialize_with = "de_dev_4way_map")]
    dev: HashMap<String, [u64; 4]>,
}

#[derive(Default, Deserialize)]
struct TrafficHistReportSlim {
    #[serde(default, deserialize_with = "de_map_or_empty")]
    days: HashMap<String, MaybeObj<TrafficDaySlim>>,
}

#[derive(Default, Deserialize)]
struct KnownDevSlim {
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    first: Option<u64>,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    assumed: bool,
    #[serde(default, deserialize_with = "de_string_or_default")]
    ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    last_ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    host: String,
}

#[derive(Default, Deserialize)]
struct DnsHitsHourSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    total: u64,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    d: HashMap<String, u64>,
}

#[derive(Default, Deserialize)]
struct DnsHitsRecentSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    ts: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    domain: String,
}

#[derive(Default, Deserialize)]
struct DnsHitsReportSlim {
    #[serde(default, deserialize_with = "de_map_or_empty")]
    hours: HashMap<String, MaybeObj<DnsHitsHourSlim>>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    recent: Vec<MaybeObj<DnsHitsRecentSlim>>,
}

#[derive(Default, Deserialize)]
struct BytesOrObj(#[serde(default, deserialize_with = "de_bytes_or_obj")] u64);

fn de_bytes_or_obj<'de, D: Deserializer<'de>>(de: D) -> Result<u64, D::Error> {
    struct BytesOrObjVisitor;
    impl<'de> Visitor<'de> for BytesOrObjVisitor {
        type Value = u64;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a byte count number or object containing field `b`")
        }

        fn visit_u64<E: de::Error>(self, v: u64) -> Result<u64, E> {
            Ok(v)
        }
        fn visit_i64<E: de::Error>(self, v: i64) -> Result<u64, E> {
            Ok(v.max(0) as u64)
        }
        fn visit_f64<E: de::Error>(self, v: f64) -> Result<u64, E> {
            Ok(if v.is_finite() && v >= 0.0 {
                v as u64
            } else {
                0
            })
        }
        fn visit_str<E: de::Error>(self, v: &str) -> Result<u64, E> {
            Ok(v.trim().parse::<u64>().unwrap_or(0))
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<u64, A::Error> {
            let mut b = 0u64;
            while let Some(k) = map.next_key::<String>()? {
                if k == "b" {
                    b = map.next_value::<LenientU64Box>()?.0;
                } else {
                    let _ = map.next_value::<IgnoredAny>()?;
                }
            }
            Ok(b)
        }
        fn visit_bool<E: de::Error>(self, _: bool) -> Result<u64, E> {
            Ok(0)
        }
        fn visit_none<E: de::Error>(self) -> Result<u64, E> {
            Ok(0)
        }
        fn visit_unit<E: de::Error>(self) -> Result<u64, E> {
            Ok(0)
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<u64, A::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(0)
        }
    }
    de.deserialize_any(BytesOrObjVisitor)
}

struct LenientU64Box(u64);
impl<'de> Deserialize<'de> for LenientU64Box {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_u64_lenient(de).map(Self)
    }
}

#[derive(Default, Deserialize)]
struct ProxyDaySlim {
    #[serde(default, deserialize_with = "de_map_or_empty")]
    g: HashMap<String, BytesOrObj>,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    n: HashMap<String, BytesOrObj>,
}

#[derive(Default, Deserialize)]
struct AppHistDaySlim {
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    apps: HashMap<String, u64>,
}

#[derive(Default, Deserialize)]
struct AppStatsReportSlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    day: String,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    apps: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    hist: HashMap<String, MaybeObj<AppHistDaySlim>>,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    pdays: HashMap<String, MaybeObj<ProxyDaySlim>>,
}

#[derive(Default, Deserialize)]
struct AutoDirectSummarySlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    ts: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    kept: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dropped: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    added: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    new_probed: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    suspects: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    failed: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    convicted: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    deferred: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    error: String,
}

#[derive(Default, Deserialize)]
struct AutoDirectStateSlim {
    #[serde(default)]
    last_summary: MaybeObj<AutoDirectSummarySlim>,
    #[serde(default)]
    members: CountAndSizeMap,
    #[serde(default)]
    rejected: CountAndSizeMap,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    updated: u64,
}

#[derive(Default, Deserialize)]
struct AlertStateSlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    last_report_day: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    last_sys_at: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    last_qos_at: u64,
}

#[derive(Debug, Clone, Serialize)]
struct AlertConfig {
    report_hour: u64,
    report_top: u64,
    report_days: Vec<u64>,
    report_mode: String,
    report_format: String,
    report_sections: AlertReportSections,
    ct_pct: u64,
    mem_avail_mb: u64,
    oom_enabled: bool,
    sys_cooldown_min: u64,
    qos_check_down: bool,
    qos_rt_drop_min: u64,
    qos_cooldown_min: u64,
}

#[derive(Debug, Clone, Serialize)]
struct AlertReportSections {
    traffic: bool,
    top_clients: bool,
    autodirect: bool,
    security: bool,
    dns_block: bool,
    proxy_ledger: bool,
    apps: bool,
    health: bool,
}

impl Default for AlertReportSections {
    fn default() -> Self {
        Self {
            traffic: true,
            top_clients: true,
            autodirect: true,
            security: true,
            dns_block: false,
            proxy_ledger: false,
            apps: false,
            health: false,
        }
    }
}

impl Default for AlertConfig {
    fn default() -> Self {
        Self {
            report_hour: 8,
            report_top: 3,
            report_days: vec![1, 2, 3, 4, 5, 6, 7],
            report_mode: "always".to_string(),
            report_format: "compact".to_string(),
            report_sections: AlertReportSections::default(),
            ct_pct: 80,
            mem_avail_mb: 200,
            oom_enabled: true,
            sys_cooldown_min: 30,
            qos_check_down: true,
            qos_rt_drop_min: 1,
            qos_cooldown_min: 30,
        }
    }
}

// =============================================================================
// Event Log Structs & Helpers
// =============================================================================

#[derive(Default, Deserialize)]
struct EvlogJsonLine {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    ts: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    level: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    source: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    event: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    msg: String,
    #[serde(default)]
    meta: Option<Value>,
}

struct EvlogEntry {
    ts: u64,
    level: &'static str,
    source: &'static str,
    event: String,
    msg: String,
    meta: Option<Value>,
    seq: u64,
}

fn norm_evlog_level(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "error" => "error",
        "warn" => "warn",
        "debug" => "debug",
        _ => "info",
    }
}

fn norm_evlog_source(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auth" => "auth",
        "daemon" => "daemon",
        "system" => "system",
        _ => "action",
    }
}

fn clean_evlog_str(raw: &str, max_bytes: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_bytes));
    let mut prev_space = true;
    for ch in raw.chars() {
        let mapped = if ch == '\r' || ch == '\n' || ch == '\t' || (ch as u32) < 32 {
            ' '
        } else {
            ch
        };
        if mapped == ' ' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(mapped);
            prev_space = false;
        }
    }
    let trimmed = out.trim();
    if trimmed.len() <= max_bytes {
        return trimmed.to_string();
    }
    let cut = max_bytes.saturating_sub(3);
    format!("{}...", utf8_trunc(trimmed, cut))
}

fn sanitize_evlog_meta(v: Option<Value>, depth: u8) -> Option<Value> {
    if depth > 2 {
        return None;
    }
    match v? {
        Value::String(s) => Some(Value::String(clean_evlog_str(&s, 200))),
        Value::Number(n) => Some(Value::Number(n)),
        Value::Bool(b) => Some(Value::Bool(b)),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, val) in map {
                if let Some(sv) = sanitize_evlog_meta(Some(val), depth + 1) {
                    out.insert(k, sv);
                }
            }
            if out.is_empty() {
                None
            } else {
                Some(Value::Object(out))
            }
        }
        Value::Array(arr) => {
            let mut out = Vec::new();
            for val in arr.into_iter().take(32) {
                if let Some(sv) = sanitize_evlog_meta(Some(val), depth + 1) {
                    out.push(sv);
                }
            }
            if out.is_empty() {
                None
            } else {
                Some(Value::Array(out))
            }
        }
        Value::Null => None,
    }
}

fn format_auth_msg(ip: &str, user: &str, detail: &str) -> String {
    let u = clean_evlog_str(user, 64);
    let a = clean_evlog_str(ip, 64);
    let d = clean_evlog_str(detail, 240);
    let mut parts = Vec::with_capacity(2);
    match (u.is_empty(), a.is_empty()) {
        (false, false) => parts.push(format!("{u}@{a}")),
        (true, false) => parts.push(a),
        (false, true) => parts.push(u),
        (true, true) => {}
    }
    if !d.is_empty() {
        parts.push(d);
    }
    parts.join(" ")
}

/// Stream the tail of a text log file using a bounded seek window (`max_tail_bytes`),
/// keeping only the last `max_lines` non-empty lines without loading huge files into RAM.
fn tail_lines_bounded(path: &Path, max_lines: usize, max_tail_bytes: u64) -> Vec<String> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let Ok(meta) = file.metadata() else {
        return Vec::new();
    };
    if !meta.is_file() || meta.len() == 0 {
        return Vec::new();
    }

    let mut dropped_partial = false;
    if meta.len() > max_tail_bytes
        && file
            .seek(SeekFrom::End(-(max_tail_bytes as i64)))
            .is_ok()
    {
        dropped_partial = true;
    }

    let mut reader = BufReader::with_capacity(16 * 1024, file);
    let mut line_buf = String::new();
    if dropped_partial {
        let _ = reader.read_line(&mut line_buf);
        line_buf.clear();
    }

    let mut ring: std::collections::VecDeque<String> =
        std::collections::VecDeque::with_capacity(max_lines.min(1024));
    loop {
        line_buf.clear();
        match reader.read_line(&mut line_buf) {
            Ok(0) => break,
            Ok(_) => {
                let trimmed = line_buf.trim_end_matches(['\r', '\n']);
                if !trimmed.is_empty() {
                    if ring.len() == max_lines {
                        ring.pop_front();
                    }
                    ring.push_back(trimmed.to_string());
                }
            }
            Err(_) => break,
        }
    }
    ring.into_iter().collect()
}

fn parse_ymd_hms(s: &str) -> u64 {
    let bytes = s.as_bytes();
    if bytes.len() < 19 {
        return 0;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' || bytes[13] != b':' || bytes[16] != b':' {
        return 0;
    }
    let y: i32 = match s[0..4].parse() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let mo: i32 = match s[5..7].parse() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let d: i32 = match s[8..10].parse() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let h: i32 = match s[11..13].parse() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let mi: i32 = match s[14..16].parse() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let sec: i32 = match s[17..19].parse() {
        Ok(v) => v,
        Err(_) => return 0,
    };
    if !(1..=12).contains(&mo)
        || !(1..=31).contains(&d)
        || !(0..=23).contains(&h)
        || !(0..=59).contains(&mi)
        || !(0..=60).contains(&sec)
    {
        return 0;
    }
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = y - 1900;
    tm.tm_mon = mo - 1;
    tm.tm_mday = d;
    tm.tm_hour = h;
    tm.tm_min = mi;
    tm.tm_sec = sec;
    tm.tm_isdst = -1;
    let ts = unsafe { libc::mktime(&mut tm) };
    if ts > 0 {
        ts as u64
    } else {
        0
    }
}

fn infer_level_from_text(low: &str, fac_prio: Option<&str>) -> &'static str {
    let fp = fac_prio.unwrap_or("").to_ascii_lowercase();
    if fp.ends_with(".err")
        || fp.ends_with(".crit")
        || fp.ends_with(".alert")
        || fp.ends_with(".emerg")
        || low.contains("err")
        || low.contains("fail")
        || low.contains("killed")
        || low.contains("panic")
        || low.contains("oom")
        || low.contains("out of memory")
    {
        return "error";
    }
    if fp.contains(".warn") || low.contains("warn") {
        return "warn";
    }
    "info"
}

#[cfg(target_os = "linux")]
fn month_num(mon: &str) -> Option<i32> {
    match mon {
        "Jan" => Some(1),
        "Feb" => Some(2),
        "Mar" => Some(3),
        "Apr" => Some(4),
        "May" => Some(5),
        "Jun" => Some(6),
        "Jul" => Some(7),
        "Aug" => Some(8),
        "Sep" => Some(9),
        "Oct" => Some(10),
        "Nov" => Some(11),
        "Dec" => Some(12),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn parse_syslog_ts(line: &str, cur_year: i32, now: u64) -> (u64, &str) {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.len() >= 6 {
        if let Some(mo) = month_num(tokens[1]) {
            if let (Ok(day), Ok(yr)) = (tokens[2].parse::<i32>(), tokens[4].parse::<i32>()) {
                let hms: Vec<&str> = tokens[3].split(':').collect();
                if hms.len() == 3 {
                    if let (Ok(h), Ok(mi), Ok(sec)) = (
                        hms[0].parse::<i32>(),
                        hms[1].parse::<i32>(),
                        hms[2].parse::<i32>(),
                    ) {
                        let ts = make_local_ts(yr, mo, day, h, mi, sec);
                        let rest = line
                            .split_once(tokens[4])
                            .map(|(_, r)| r.trim_start())
                            .unwrap_or(line);
                        return (ts, rest);
                    }
                }
            }
        }
    }
    if tokens.len() >= 4 {
        if let Some(mo) = month_num(tokens[0]) {
            if let Ok(day) = tokens[1].parse::<i32>() {
                let hms: Vec<&str> = tokens[2].split(':').collect();
                if hms.len() == 3 {
                    if let (Ok(h), Ok(mi), Ok(sec)) = (
                        hms[0].parse::<i32>(),
                        hms[1].parse::<i32>(),
                        hms[2].parse::<i32>(),
                    ) {
                        let mut ts = make_local_ts(cur_year, mo, day, h, mi, sec);
                        if now > 0 && ts > now.saturating_add(86400) {
                            ts = make_local_ts(cur_year - 1, mo, day, h, mi, sec);
                        }
                        let rest = line
                            .split_once(tokens[2])
                            .map(|(_, r)| r.trim_start())
                            .unwrap_or(line);
                        return (ts, rest);
                    }
                }
            }
        }
    }
    (0, line)
}

#[cfg(target_os = "linux")]
fn make_local_ts(y: i32, mo: i32, d: i32, h: i32, mi: i32, sec: i32) -> u64 {
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = y - 1900;
    tm.tm_mon = mo - 1;
    tm.tm_mday = d;
    tm.tm_hour = h;
    tm.tm_min = mi;
    tm.tm_sec = sec;
    tm.tm_isdst = -1;
    let ts = unsafe { libc::mktime(&mut tm) };
    if ts > 0 {
        ts as u64
    } else {
        0
    }
}

// =============================================================================
// General Utility Helpers
// =============================================================================

fn utf8_trunc(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn fmt_bytes_short(n: u64) -> String {
    const UNITS: [&str; 7] = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];
    let mut val = n as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx + 1 < UNITS.len() {
        val /= 1024.0;
        idx += 1;
    }
    if idx == 0 {
        format!("{val:.0} {}", UNITS[idx])
    } else {
        format!("{val:.1} {}", UNITS[idx])
    }
}

/// Compare two version strings using `major.minor.patch` semver semantics (optional `v`/`V` prefix),
/// falling back to lexicographical comparison when unparseable.
pub(crate) fn compare_semver(a: &str, b: &str) -> Ordering {
    match (parse_semver(a), parse_semver(b)) {
        (Some(va), Some(vb)) => va.cmp(&vb),
        _ => {
            let sa = a.trim().trim_start_matches(['v', 'V']);
            let sb = b.trim().trim_start_matches(['v', 'V']);
            sa.cmp(sb)
        }
    }
}

fn parse_semver(v: &str) -> Option<(u64, u64, u64)> {
    let s = v.trim().trim_start_matches(['v', 'V']);
    let mut parts = s.split('.');
    let maj = take_leading_digits(parts.next()?)?;
    let min = take_leading_digits(parts.next()?)?;
    let pat = take_leading_digits(parts.next()?)?;
    Some((maj, min, pat))
}

fn take_leading_digits(s: &str) -> Option<u64> {
    let n = s.bytes().take_while(|b| b.is_ascii_digit()).count();
    if n == 0 {
        return None;
    }
    s[..n].parse::<u64>().ok()
}

/// Parse the `"<http_code> <redirect_url>"` output from a `curl -I` probe against
/// `https://github.com/rheatin/Zora/releases/latest` (un-rate-limited fallback when
/// the GitHub REST API returns HTTP 403/429 or fails).
fn parse_release_redirect_response(cur: &str, now: u64, redirect_line: &str) -> Option<Value> {
    let line = redirect_line.trim();
    let code_len = line.bytes().take_while(|b| b.is_ascii_digit()).count();
    if code_len == 0 || &line[..code_len] == "000" {
        return None;
    }
    let rurl = line[code_len..].trim();
    if !(rurl.starts_with("https://") || rurl.starts_with("http://")) {
        return None;
    }

    if let Some(after_tag) = rurl.split_once("/releases/tag/").map(|(_, rest)| rest) {
        if let Some(rest) = after_tag
            .strip_prefix('v')
            .or_else(|| after_tag.strip_prefix('V'))
        {
            let candidate = rest
                .split(['?', '#'])
                .next()
                .unwrap_or("")
                .trim_end_matches('/');
            let mut parts = candidate.split('.');
            let (Some(maj), Some(min), Some(pat), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                return None;
            };
            let is_digits =
                |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
            if is_digits(maj) && is_digits(min) && is_digits(pat) {
                let ver = candidate.to_string();
                let tag = format!("v{ver}");
                let tarball_url = format!(
                    "https://github.com/rheatin/Zora/releases/download/{tag}/zora-{ver}.tar.gz"
                );
                let sha_url = format!("{tarball_url}.sha256");
                let has_update = compare_semver(cur, &ver) == Ordering::Less;
                let compare_url = if has_update {
                    build_compare_url(cur, &ver)
                } else {
                    String::new()
                };
                return Some(json!({
                    "success": true,
                    "running": true,
                    "current": cur,
                    "latest": ver,
                    "tag_name": tag,
                    "has_update": has_update,
                    "checked_at": now,
                    "status": if has_update { "update_available" } else { "up_to_date" },
                    "cached": false,
                    "published_at": "",
                    "html_url": rurl,
                    "compare_url": compare_url,
                    "body": "",
                    "tarball_url": tarball_url,
                    "sha_url": sha_url,
                    "source": "redirect",
                }));
            }
        }
    }

    if rurl.trim_end_matches('/').ends_with("/releases") {
        return Some(json!({
            "success": true,
            "running": true,
            "current": cur,
            "latest": cur,
            "has_update": false,
            "checked_at": now,
            "status": "no_release",
            "cached": false,
            "error": "no release published yet",
            "source": "redirect",
        }));
    }

    None
}

const RELEASE_NOTES_MAX_SCAN_BYTES: usize = 512 * 1024;
const RELEASE_NOTES_MAX_BYTES: usize = 64 * 1024;

fn build_compare_url(cur: &str, latest: &str) -> String {
    let c = cur.trim().trim_start_matches(['v', 'V']);
    let l = latest.trim().trim_start_matches(['v', 'V']);
    if c.is_empty() || l.is_empty() || compare_semver(c, l) != Ordering::Less {
        return String::new();
    }
    format!("{GITHUB_RELEASE_COMPARE_BASE}/v{c}...v{l}")
}

/// Concatenate release notes for all published non-draft/non-prerelease releases
/// in `(cur, latest]`, ordered newest-first.
fn build_release_notes_between(
    cur: &str,
    latest: &str,
    releases: &[Value],
) -> (String, usize, bool) {
    let mut matched: Vec<(String, String)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for item in releases {
        if item.get("draft").and_then(|v| v.as_bool()).unwrap_or(false)
            || item
                .get("prerelease")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        {
            continue;
        }
        let Some(tag) = item
            .get("tag_name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        if compare_semver(cur, tag) != Ordering::Less
            || compare_semver(tag, latest) == Ordering::Greater
        {
            continue;
        }
        let ver_key = tag.trim_start_matches(['v', 'V']).to_string();
        if !seen.insert(ver_key) {
            continue;
        }
        let body = item
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        matched.push((tag.to_string(), body));
    }
    matched.sort_by(|a, b| compare_semver(&b.0, &a.0));
    let count = matched.len();
    if count == 0 {
        return (String::new(), 0, false);
    }
    let combined = if count == 1 {
        matched[0].1.clone()
    } else {
        matched
            .iter()
            .map(|(tag, body)| {
                if body.is_empty() {
                    format!("## {tag}")
                } else {
                    format!("## {tag}\n\n{body}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n\n---\n\n")
    };
    let truncated = combined.len() > RELEASE_NOTES_MAX_BYTES;
    (
        utf8_trunc(&combined, RELEASE_NOTES_MAX_BYTES).to_string(),
        count,
        truncated,
    )
}

async fn fetch_releases_between_notes(cur: &str, latest: &str) -> Option<(String, usize, bool)> {
    let fut = Command::new("curl")
        .args([
            "-sS",
            "-L",
            "--connect-timeout",
            "5",
            "--max-time",
            "10",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "User-Agent: zora-router",
            "-w",
            "\n%{http_code}",
            GITHUB_RELEASES_LIST_API,
        ])
        .output();
    let output = timeout(Duration::from_secs(12), fut).await;
    let (code, body_raw) = match output {
        Ok(Ok(out)) => {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some((body_part, code_part)) = text.rsplit_once('\n') {
                (code_part.trim().to_string(), body_part.to_string())
            } else {
                (text.trim().to_string(), String::new())
            }
        }
        _ => return None,
    };
    if code != "200" || body_raw.is_empty() {
        return None;
    }
    let releases: Vec<Value> = serde_json::from_str(&body_raw).ok()?;
    let (notes, count, truncated) = build_release_notes_between(cur, latest, &releases);
    if count == 0 {
        None
    } else {
        Some((notes, count, truncated))
    }
}

fn find_html_tag_end(s: &str, start: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let limit = bytes.len().min(start.saturating_add(4096));
    let mut quote: Option<u8> = None;
    let mut i = start;
    while i < limit {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    // Fallback to unquoted `>` in case of an unclosed quote inside malformed HTML.
    s[start..limit].find('>').map(|rel| start + rel)
}

fn is_self_closing_tag_inner(inner: &[u8]) -> bool {
    inner
        .iter()
        .rev()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|&b| b == b'/')
}

fn is_opening_div_tag(slice: &[u8]) -> bool {
    slice.len() >= 5
        && slice[0] == b'<'
        && slice[1..4].eq_ignore_ascii_case(b"div")
        && (slice[4].is_ascii_whitespace() || slice[4] == b'>' || slice[4] == b'/')
}

fn is_closing_div_tag(slice: &[u8]) -> bool {
    slice.len() >= 6
        && slice[0] == b'<'
        && slice[1] == b'/'
        && slice[2..5].eq_ignore_ascii_case(b"div")
        && (slice[5].is_ascii_whitespace() || slice[5] == b'>')
}

fn contains_ascii_ci(haystack: &str, needle: &str) -> bool {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() {
        return true;
    }
    h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n))
}

fn tag_has_markdown_body_class(attrs: &str) -> bool {
    let bytes = attrs.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
            && bytes[i] != b'>'
        {
            i += 1;
        }
        let attr_name = &attrs[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let val = if bytes[i] == b'"' || bytes[i] == b'\'' {
            let q = bytes[i];
            i += 1;
            let val_start = i;
            while i < bytes.len() && bytes[i] != q {
                i += 1;
            }
            let slice = &attrs[val_start..i];
            if i < bytes.len() {
                i += 1;
            }
            slice
        } else {
            let val_start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                i += 1;
            }
            &attrs[val_start..i]
        };
        if attr_name.eq_ignore_ascii_case("class") && contains_ascii_ci(val, "markdown-body") {
            return true;
        }
    }
    false
}

fn find_markdown_body_open_tag(html: &str) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let rel_lt = html[pos..].find('<')?;
        let lt = pos + rel_lt;
        if bytes[lt..].starts_with(b"<!--") {
            let end = html[lt + 4..].find("-->")?;
            pos = lt + 4 + end + 3;
            continue;
        }
        if is_opening_div_tag(&bytes[lt..]) {
            let gt = find_html_tag_end(html, lt + 4)?;
            let inner = &html[lt + 4..gt];
            if !is_self_closing_tag_inner(inner.as_bytes()) && tag_has_markdown_body_class(inner) {
                return Some(gt + 1);
            }
            pos = gt + 1;
        } else {
            pos = lt + 1;
        }
    }
    None
}

fn extract_markdown_body_block(html: &str) -> Option<&str> {
    let body_start = find_markdown_body_open_tag(html)?;
    let mut scan_limit = html
        .len()
        .min(body_start.saturating_add(RELEASE_NOTES_MAX_SCAN_BYTES));
    while scan_limit > body_start && !html.is_char_boundary(scan_limit) {
        scan_limit -= 1;
    }
    let bytes = html.as_bytes();
    let mut depth = 1usize;
    let mut pos = body_start;
    let mut first_close_div: Option<usize> = None;

    while pos < scan_limit {
        let Some(rel_lt) = html[pos..scan_limit].find('<') else {
            break;
        };
        let lt = pos + rel_lt;
        if bytes[lt..scan_limit].starts_with(b"<!--") {
            let Some(end) = html[lt + 4..scan_limit].find("-->") else {
                break;
            };
            pos = lt + 4 + end + 3;
            continue;
        }
        if is_closing_div_tag(&bytes[lt..scan_limit]) {
            if first_close_div.is_none() {
                first_close_div = Some(lt);
            }
            depth -= 1;
            if depth == 0 {
                return Some(&html[body_start..lt]);
            }
            let Some(rel_gt) = html[lt + 5..scan_limit].find('>') else {
                break;
            };
            pos = lt + 5 + rel_gt + 1;
        } else if is_opening_div_tag(&bytes[lt..scan_limit]) {
            let Some(gt) = find_html_tag_end(&html[..scan_limit], lt + 4) else {
                break;
            };
            if !is_self_closing_tag_inner(&bytes[lt + 4..gt]) {
                depth += 1;
            }
            pos = gt + 1;
        } else {
            pos = lt + 1;
        }
    }

    first_close_div.map(|end| &html[body_start..end])
}

fn strip_html_comments(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut pos = 0usize;
    while let Some(rel_start) = s[pos..].find("<!--") {
        let start = pos + rel_start;
        out.push_str(&s[pos..start]);
        let after_open = start + 4;
        if let Some(rel_end) = s[after_open..].find("-->") {
            pos = after_open + rel_end + 3;
        } else {
            return out;
        }
    }
    out.push_str(&s[pos..]);
    out
}

fn convert_html_tags_to_markdown(block: &str) -> String {
    let normalized = block.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned = strip_html_comments(&normalized);
    let bytes = cleaned.as_bytes();
    let mut out = String::with_capacity(cleaned.len());
    let mut i = 0usize;
    let mut chunk_start = 0usize;

    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        let Some(gt) = find_html_tag_end(&cleaned, i + 1) else {
            i += 1;
            continue;
        };
        let inner = cleaned[i + 1..gt].trim_start();
        let Some(&first) = inner.as_bytes().first() else {
            i += 1;
            continue;
        };
        if !(first.is_ascii_alphabetic() || matches!(first, b'/' | b'!' | b'?')) {
            i += 1;
            continue;
        }

        out.push_str(&cleaned[chunk_start..i]);
        let (is_closing, rest) = if let Some(r) = inner.strip_prefix('/') {
            (true, r.trim_start())
        } else {
            (false, inner)
        };
        let name_len = rest
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric())
            .count();
        let tag_name = &rest[..name_len];
        let after_name = rest.as_bytes().get(name_len).copied();
        let valid_boundary = matches!(after_name, None | Some(b'/' | b'>'))
            || after_name.is_some_and(|b| b.is_ascii_whitespace());

        let mut next_i = gt + 1;
        if valid_boundary {
            if !is_closing {
                if tag_name.eq_ignore_ascii_case("br") {
                    out.push('\n');
                } else if tag_name.eq_ignore_ascii_case("h1")
                    || tag_name.eq_ignore_ascii_case("h2")
                    || tag_name.eq_ignore_ascii_case("h3")
                    || tag_name.eq_ignore_ascii_case("h4")
                {
                    out.push_str("\n### ");
                    while next_i < bytes.len() && matches!(bytes[next_i], b' ' | b'\t' | b'\n') {
                        next_i += 1;
                    }
                } else if tag_name.eq_ignore_ascii_case("code") {
                    out.push('`');
                } else if tag_name.eq_ignore_ascii_case("strong")
                    || tag_name.eq_ignore_ascii_case("b")
                {
                    out.push_str("**");
                } else if tag_name.eq_ignore_ascii_case("li") {
                    out.push_str("\n- ");
                    while next_i < bytes.len() && matches!(bytes[next_i], b' ' | b'\t' | b'\n') {
                        next_i += 1;
                    }
                }
            } else if tag_name.eq_ignore_ascii_case("p")
                || tag_name.eq_ignore_ascii_case("li")
                || tag_name.eq_ignore_ascii_case("div")
                || tag_name.eq_ignore_ascii_case("h1")
                || tag_name.eq_ignore_ascii_case("h2")
                || tag_name.eq_ignore_ascii_case("h3")
                || tag_name.eq_ignore_ascii_case("h4")
                || tag_name.eq_ignore_ascii_case("h5")
                || tag_name.eq_ignore_ascii_case("h6")
            {
                out.push('\n');
            } else if tag_name.eq_ignore_ascii_case("code") {
                out.push('`');
            } else if tag_name.eq_ignore_ascii_case("strong") || tag_name.eq_ignore_ascii_case("b")
            {
                out.push_str("**");
            }
        }
        i = next_i;
        chunk_start = next_i;
    }

    out.push_str(&cleaned[chunk_start..]);
    out
}

fn decode_html_entities(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0usize;
    let mut chunk_start = 0usize;

    while i < bytes.len() {
        if bytes[i] != b'&' {
            i += 1;
            continue;
        }
        let max_semi = (i + 13).min(bytes.len());
        let Some(semi) = (i + 1..max_semi).find(|&j| bytes[j] == b';') else {
            i += 1;
            continue;
        };
        let entity = &s[i + 1..semi];
        if entity.is_empty()
            || !entity
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'#')
        {
            i += 1;
            continue;
        }

        let decoded_char = if let Some(hex) = entity
            .strip_prefix("#x")
            .or_else(|| entity.strip_prefix("#X"))
        {
            u32::from_str_radix(hex, 16)
                .ok()
                .filter(|&c| c != 0)
                .and_then(char::from_u32)
        } else if let Some(dec) = entity.strip_prefix('#') {
            dec.parse::<u32>()
                .ok()
                .filter(|&c| c != 0)
                .and_then(char::from_u32)
        } else {
            None
        };

        let decoded_str = if decoded_char.is_some() {
            None
        } else if entity.eq_ignore_ascii_case("amp") {
            Some("&")
        } else if entity.eq_ignore_ascii_case("lt") {
            Some("<")
        } else if entity.eq_ignore_ascii_case("gt") {
            Some(">")
        } else if entity.eq_ignore_ascii_case("quot") {
            Some("\"")
        } else if entity.eq_ignore_ascii_case("apos") {
            Some("'")
        } else if entity.eq_ignore_ascii_case("nbsp") {
            Some(" ")
        } else if entity.eq_ignore_ascii_case("mdash") {
            Some("\u{2014}")
        } else if entity.eq_ignore_ascii_case("ndash") {
            Some("\u{2013}")
        } else if entity.eq_ignore_ascii_case("middot") {
            Some("\u{00B7}")
        } else {
            None
        };

        if let Some(ch) = decoded_char {
            out.push_str(&s[chunk_start..i]);
            out.push(ch);
            i = semi + 1;
            chunk_start = i;
        } else if let Some(rep) = decoded_str {
            out.push_str(&s[chunk_start..i]);
            out.push_str(rep);
            i = semi + 1;
            chunk_start = i;
        } else {
            i += 1;
        }
    }

    out.push_str(&s[chunk_start..]);
    out
}

/// Extract and convert GitHub release page HTML (`<div class="...markdown-body...">`)
/// into clean Markdown release notes (mirrors v3 Lua `extract_markdown_body`).
fn extract_release_notes_from_html(html: &str) -> String {
    let Some(block) = extract_markdown_body_block(html) else {
        return String::new();
    };
    if block.is_empty() {
        return String::new();
    }

    let md = convert_html_tags_to_markdown(block);
    let decoded = decode_html_entities(&md);

    let mut lines: Vec<&str> = Vec::new();
    let mut prev_blank = false;
    for raw_line in decoded.split('\n') {
        let l = raw_line.trim_matches([' ', '\t']);
        if l.is_empty() {
            if !lines.is_empty() && !prev_blank {
                lines.push("");
                prev_blank = true;
            }
        } else {
            if prev_blank
                && l.starts_with("- ")
                && lines.len() >= 2
                && (lines[lines.len() - 2].starts_with("- ")
                    || lines[lines.len() - 2].starts_with("### "))
            {
                lines.pop();
            }
            lines.push(l);
            prev_blank = false;
        }
    }
    while matches!(lines.last(), Some(&"")) {
        lines.pop();
    }
    let out = lines.join("\n");
    utf8_trunc(&out, RELEASE_NOTES_MAX_BYTES).to_string()
}

fn is_valid_github_release_url(html_url: &str) -> bool {
    html_url.starts_with("https://github.com/")
        && !html_url
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
        && !html_url.chars().any(char::is_whitespace)
}

/// Fetch a GitHub release tag HTML page and extract its Markdown release notes
/// when the GitHub REST API is rate-limited (403/429).
async fn fetch_release_notes_html(html_url: &str) -> String {
    if !is_valid_github_release_url(html_url) {
        return String::new();
    }
    let fut = Command::new("curl")
        .args([
            "-fsSL",
            "--connect-timeout",
            "5",
            "--max-time",
            "10",
            "--max-filesize",
            "1048576",
            "-H",
            "User-Agent: Mozilla/5.0",
            html_url,
        ])
        .output();
    match timeout(Duration::from_secs(12), fut).await {
        Ok(Ok(out)) if out.status.success() => {
            let html = String::from_utf8_lossy(&out.stdout);
            extract_release_notes_from_html(&html)
        }
        _ => String::new(),
    }
}

/// Pure RFC 5389 STUN Binding Success Response parser for deterministic offline testing.
///
/// Validates the 20-byte header (`type == 0x0101`, magic cookie `0x2112A442`, matching
/// 12-byte transaction ID) and extracts IPv4 `(ip, port)` from `XOR-MAPPED-ADDRESS`
/// (`0x0020`, preferred) or `MAPPED-ADDRESS` (`0x0001`).
pub(crate) fn parse_stun_binding_response(packet: &[u8], txid: &[u8; 12]) -> Option<(Ipv4Addr, u16)> {
    if packet.len() < 20 {
        return None;
    }
    let msg_type = u16::from_be_bytes([packet[0], packet[1]]);
    if msg_type != 0x0101 {
        return None;
    }
    let msg_len = u16::from_be_bytes([packet[2], packet[3]]) as usize;
    if packet[4..8] != STUN_MAGIC_BYTES || &packet[8..20] != txid {
        return None;
    }
    let end = 20usize.saturating_add(msg_len).min(packet.len());
    let mut off = 20usize;
    let mut fallback: Option<(Ipv4Addr, u16)> = None;

    while off + 4 <= end {
        let atype = u16::from_be_bytes([packet[off], packet[off + 1]]);
        let alen = u16::from_be_bytes([packet[off + 2], packet[off + 3]]) as usize;
        if off + 4 + alen > end {
            break;
        }
        let val = &packet[off + 4..off + 4 + alen];
        if (atype == 0x0020 || atype == 0x0001) && alen >= 8 && val[1] == 0x01 {
            let raw_port = u16::from_be_bytes([val[2], val[3]]);
            if atype == 0x0020 {
                let port = raw_port ^ 0x2112;
                let ip = Ipv4Addr::new(
                    val[4] ^ STUN_MAGIC_BYTES[0],
                    val[5] ^ STUN_MAGIC_BYTES[1],
                    val[6] ^ STUN_MAGIC_BYTES[2],
                    val[7] ^ STUN_MAGIC_BYTES[3],
                );
                return Some((ip, port));
            } else if fallback.is_none() {
                let ip = Ipv4Addr::new(val[4], val[5], val[6], val[7]);
                fallback = Some((ip, raw_port));
            }
        }
        let padded = (alen + 3) & !3;
        off = off.saturating_add(4 + padded);
    }
    fallback
}

/// Pick the first public IPv4 target from resolved STUN addresses, rejecting
/// loopback, RFC1918, link-local, CGNAT, multicast, and reserved ranges
/// (runtime DNS-rebinding / SSRF guard).
fn select_public_stun_v4<I>(addrs: I) -> Result<SocketAddr, &'static str>
where
    I: IntoIterator<Item = SocketAddr>,
{
    let mut saw_v4 = false;
    for a in addrs {
        if let IpAddr::V4(v4) = a.ip() {
            saw_v4 = true;
            if !is_private_or_special_ipv4(&v4) {
                return Ok(a);
            }
        }
    }
    if saw_v4 {
        Err("forbidden target ip")
    } else {
        Err("no ipv4 addr")
    }
}

fn build_stun_binding_request(txid: &[u8; 12]) -> [u8; 20] {
    let mut pkt = [0u8; 20];
    pkt[0] = 0x00;
    pkt[1] = 0x01; // Binding Request
    pkt[2] = 0x00;
    pkt[3] = 0x00; // Message Length = 0
    pkt[4..8].copy_from_slice(&STUN_MAGIC_BYTES);
    pkt[8..20].copy_from_slice(txid);
    pkt
}

fn next_stun_txid(salt: u8) -> [u8; 12] {
    let seq = STUN_TX_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
    let now = now_unix_secs();
    let pid = std::process::id();
    let mut out = [0u8; 12];
    out[0..4].copy_from_slice(&(now as u32).to_be_bytes());
    out[4..8].copy_from_slice(&(seq as u32).to_be_bytes());
    out[8..12].copy_from_slice(&(pid ^ ((salt as u32) << 24)).to_be_bytes());
    out
}

fn features_light_value() -> Value {
    json!({
        "adblock": false,
        "feeds": false,
        "dns_learn": false,
        "dns_radar": false,
        "appid": false,
        "game_qos": false,
        "presence": true,
        "wg": true,
    })
}

fn features_full_value() -> Value {
    json!({
        "adblock": true,
        "feeds": true,
        "dns_learn": true,
        "dns_radar": true,
        "appid": true,
        "game_qos": true,
        "presence": true,
        "wg": true,
    })
}

fn feature_default_bool(full: bool, key: &str) -> bool {
    if full {
        true
    } else {
        matches!(key, "presence" | "wg")
    }
}

fn default_notify_events_map() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("auto_block".to_string(), Value::Bool(true));
    m.insert("new_device".to_string(), Value::Bool(true));
    m.insert("expire".to_string(), Value::Bool(false));
    m.insert("final_fallback".to_string(), Value::Bool(true));
    m.insert("dep_down".to_string(), Value::Bool(true));
    m.insert("dep_up".to_string(), Value::Bool(true));
    m.insert("daily_report".to_string(), Value::Bool(true));
    m.insert("sys_alert".to_string(), Value::Bool(true));
    m.insert("qos_alert".to_string(), Value::Bool(true));
    m.insert("autodirect_change".to_string(), Value::Bool(true));
    m.insert("autodirect_patrol".to_string(), Value::Bool(false));
    m.insert("app_quota".to_string(), Value::Bool(true));
    m
}

fn redact_notify_channels_in_place(notify_val: &mut Value) {
    let Some(channels) = notify_val.get_mut("channels").and_then(|v| v.as_array_mut()) else {
        return;
    };
    for ch in channels {
        let Some(obj) = ch.as_object_mut() else {
            continue;
        };
        let ctype = obj
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Some(tok) = obj.get("token").and_then(|v| v.as_str()) {
            if !tok.is_empty() {
                obj.insert("token".to_string(), Value::String("***".to_string()));
            }
        }
        if let Some(url) = obj.get("url").and_then(|v| v.as_str()) {
            if !url.is_empty() {
                let masked = mask_notify_url(url, &ctype);
                obj.insert("url".to_string(), Value::String(masked));
            }
        }
    }
}

fn json_bool_lenient(v: Option<&Value>, fallback: bool) -> bool {
    match v {
        None | Some(Value::Null) => fallback,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n
            .as_i64()
            .map(|x| x != 0)
            .or_else(|| n.as_u64().map(|x| x != 0))
            .or_else(|| n.as_f64().map(|x| x.is_finite() && x != 0.0))
            .unwrap_or(fallback),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return fallback;
            }
            !matches!(
                trimmed.to_ascii_lowercase().as_str(),
                "0" | "false" | "off" | "no"
            )
        }
        _ => true,
    }
}

fn json_clamp_u64(v: Option<&Value>, lo: u64, hi: u64, fallback: u64) -> u64 {
    let parsed = match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().map(|i| i.max(0) as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f.floor() as u64)
            }),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok().and_then(|f| {
            if f.is_finite() && f >= 0.0 {
                Some(f.floor() as u64)
            } else {
                None
            }
        }),
        _ => None,
    };
    parsed.unwrap_or(fallback).clamp(lo, hi)
}

fn norm_report_days(raw: Option<&Value>) -> Vec<u64> {
    let mut nums = Vec::new();
    match raw {
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
                if let Ok(n) = tok.parse::<f64>() {
                    if n.is_finite() {
                        nums.push(n.floor() as i64);
                    }
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(n) = item
                    .as_i64()
                    .or_else(|| item.as_f64().filter(|f| f.is_finite()).map(|f| f.floor() as i64))
                    .or_else(|| item.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
                {
                    nums.push(n);
                }
            }
        }
        Some(Value::Object(map)) => {
            for (k, v) in map {
                if json_bool_lenient(Some(v), false) {
                    if let Ok(n) = k.trim().parse::<i64>() {
                        nums.push(n);
                    }
                }
            }
        }
        _ => return vec![1, 2, 3, 4, 5, 6, 7],
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for n in nums {
        let day = if n == 0 { 7 } else { n };
        if (1..=7).contains(&day) && seen.insert(day as u64) {
            out.push(day as u64);
        }
    }
    out.sort_unstable();
    if out.is_empty() {
        vec![1, 2, 3, 4, 5, 6, 7]
    } else {
        out
    }
}

fn norm_report_mode(raw: Option<&Value>, fallback: &str) -> String {
    match raw.and_then(|v| v.as_str()).map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("anomaly_only" | "anomaly") => "anomaly_only".to_string(),
        Some("always" | "daily") => "always".to_string(),
        _ => fallback.to_string(),
    }
}

fn norm_report_format(raw: Option<&Value>, fallback: &str) -> String {
    match raw.and_then(|v| v.as_str()).map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("detailed" | "detail") => "detailed".to_string(),
        Some("compact") => "compact".to_string(),
        _ => fallback.to_string(),
    }
}

fn apply_report_sections(
    base: &AlertReportSections,
    raw: Option<&Map<String, Value>>,
) -> AlertReportSections {
    let mut out = base.clone();
    let Some(map) = raw else {
        return out;
    };
    for key in REPORT_SECTION_KEYS {
        if let Some(val) = map.get(key) {
            let cur = match key {
                "traffic" => out.traffic,
                "top_clients" => out.top_clients,
                "autodirect" => out.autodirect,
                "security" => out.security,
                "dns_block" => out.dns_block,
                "proxy_ledger" => out.proxy_ledger,
                "apps" => out.apps,
                "health" => out.health,
                _ => false,
            };
            let b = json_bool_lenient(Some(val), cur);
            match key {
                "traffic" => out.traffic = b,
                "top_clients" => out.top_clients = b,
                "autodirect" => out.autodirect = b,
                "security" => out.security = b,
                "dns_block" => out.dns_block = b,
                "proxy_ledger" => out.proxy_ledger = b,
                "apps" => out.apps = b,
                "health" => out.health = b,
                _ => {}
            }
        }
    }
    out
}

fn apply_report_opts(cfg: &mut AlertConfig, report_opts: Option<&Value>) -> Result<(), &'static str> {
    let Some(raw) = report_opts else {
        return Ok(());
    };
    if raw.is_null() {
        return Ok(());
    }
    let parsed_owned: Value;
    let obj = match raw {
        Value::String(s) => {
            if s.is_empty() {
                return Ok(());
            }
            parsed_owned = serde_json::from_str::<Value>(s).map_err(|_| "invalid report_opts")?;
            parsed_owned.as_object().ok_or("invalid report_opts")?
        }
        Value::Object(m) => m,
        _ => return Err("invalid report_opts"),
    };

    if let Some(rd) = obj.get("report_days") {
        if !rd.is_array() && !rd.is_object() && !rd.is_string() {
            return Err("invalid report_days");
        }
        cfg.report_days = norm_report_days(Some(rd));
    }
    if let Some(rm) = obj.get("report_mode") {
        let m = rm
            .as_str()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(m.as_str(), "always" | "anomaly_only" | "anomaly" | "daily") {
            return Err("invalid report_mode");
        }
        cfg.report_mode = norm_report_mode(Some(rm), &cfg.report_mode);
    }
    if let Some(rf) = obj.get("report_format") {
        let f = rf
            .as_str()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(f.as_str(), "compact" | "detailed" | "detail") {
            return Err("invalid report_format");
        }
        cfg.report_format = norm_report_format(Some(rf), &cfg.report_format);
    }
    if let Some(rs) = obj.get("report_sections") {
        let map = rs.as_object().ok_or("invalid report_sections")?;
        cfg.report_sections = apply_report_sections(&cfg.report_sections, Some(map));
    }
    if let Some(rt) = obj.get("report_top") {
        cfg.report_top = json_clamp_u64(Some(rt), 1, 10, cfg.report_top);
    }
    if let Some(rh) = obj.get("report_hour") {
        cfg.report_hour = json_clamp_u64(Some(rh), 0, 23, cfg.report_hour);
    }
    Ok(())
}

/// Read both `option` and `list` entries for a UCI key (e.g. `dhcp.@dnsmasq[0].server`).
fn read_uci_list_or_option(config_path: &Path, section_spec: &str, key_name: &str) -> Vec<String> {
    let Some(raw) = read_string_bounded(config_path, 128 * 1024) else {
        return Vec::new();
    };
    let (want_type, want_idx, want_name) = if let Some(rest) = section_spec.strip_prefix('@') {
        if let Some((t, idx_part)) = rest.split_once('[') {
            let idx = idx_part.trim_end_matches(']').parse::<usize>().unwrap_or(0);
            (Some(t.to_string()), idx, None)
        } else {
            (Some(rest.to_string()), 0, None)
        }
    } else {
        (None, 0, Some(section_spec.to_string()))
    };

    let unquote = |s: &str| -> String {
        let t = s.trim();
        if (t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2)
            || (t.starts_with('"') && t.ends_with('"') && t.len() >= 2)
        {
            t[1..t.len() - 1].to_string()
        } else {
            t.to_string()
        }
    };

    let mut type_counts: HashMap<String, usize> = HashMap::new();
    let mut in_target = false;
    let mut values = Vec::new();

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("config ") {
            let mut parts = rest.split_whitespace();
            let stype = parts.next().map(unquote).unwrap_or_default();
            let sname = parts.next().map(unquote);
            let idx = *type_counts.entry(stype.clone()).or_insert(0);
            *type_counts.get_mut(&stype).unwrap() += 1;

            in_target = if let Some(ref wn) = want_name {
                sname.as_deref() == Some(wn.as_str())
            } else if let Some(ref wt) = want_type {
                stype == *wt && idx == want_idx
            } else {
                false
            };
        } else if in_target {
            let rest = line
                .strip_prefix("list ")
                .or_else(|| line.strip_prefix("option "));
            if let Some(r) = rest {
                let mut parts = r.splitn(2, char::is_whitespace);
                let key = parts.next().map(unquote).unwrap_or_default();
                let val = parts.next().map(|v| unquote(v.trim())).unwrap_or_default();
                if key == key_name && !val.is_empty() {
                    values.push(val);
                }
            }
        }
    }
    values
}

fn adaptive_max_domains_from_kb(total_kb: u64) -> u64 {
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

fn stat_file_size(path: &Path) -> Option<u64> {
    let meta = fs::metadata(path).ok()?;
    if meta.is_file() {
        Some(meta.len())
    } else {
        None
    }
}

fn sum_path_list(paths: &[PathBuf], seen: &mut HashMap<PathBuf, u64>) -> (u64, Vec<String>) {
    let mut total = 0u64;
    let mut files = Vec::new();
    for p in paths {
        if let Some(sz) = stat_file_size(p) {
            total = total.saturating_add(sz);
            files.push(p.to_string_lossy().into_owned());
            seen.entry(p.clone()).or_insert(sz);
        }
    }
    (total, files)
}

async fn curl_fetch_json(url: &str, max_time_secs: u64) -> Option<Value> {
    let fut = Command::new("curl")
        .args(["-fsS", "--max-time", &max_time_secs.to_string(), url])
        .output();
    let out = timeout(Duration::from_secs(max_time_secs + 2), fut)
        .await
        .ok()?
        .ok()?;
    if !out.status.success() || out.stdout.is_empty() || out.stdout.len() > 2 * 1024 * 1024 {
        return None;
    }
    serde_json::from_slice::<Value>(&out.stdout).ok()
}

// =============================================================================
// M2 System / Storage / Logs / Prefs / Icons / Notify / Updates / STUN RPCs
// =============================================================================

impl ZoraDispatcher {
    // -------------------------------------------------------------------------
    // 1. storagestatus
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_storagestatus(&self) -> Value {
        let pol = read_storage_policy_for_mem(
            &self.cfg.state_dir,
            self.mem_total_mb.load(std::sync::atomic::Ordering::Acquire),
        );
        let sd = &self.cfg.state_dir;
        let td = &self.cfg.tmp_dir;

        let sqlite_only = self.sqlite_only_history();
        let appstat = sd.join("appstats.json");
        let appips = sd.join("app_ips.json");
        let active_history_path = self.active_history_db_path();
        let configured_history_path = self.configured_history_db_path();
        let history_db_flash =
            crate::history_db::history_db_paths_at(&active_history_path);

        let traffic_flash = if sqlite_only {
            Vec::new()
        } else {
            vec![sd.join("traffic_history.json"), sd.join("traffic_mins.json")]
        };
        let traffic_tmpfs = vec![
            td.join("zora-traffic-live.json"),
            td.join("zora-traffic-hist.json"),
            td.join("zora-traffic-mins.json"),
            td.join("zora-traffic-mincur.json"),
            td.join("zora-traffic-honk.json"),
            td.join("zora-traffic-ct.json"),
            td.join("zora-traffic-wan.json"),
            td.join("zora-ct-app.json"),
            td.join("zora-traffic-flush.ts"),
        ];
        let presence_flash = if sqlite_only {
            Vec::new()
        } else {
            vec![sd.join("presence.json")]
        };
        let presence_tmpfs = vec![td.join("zora-presence.json")];
        let loginlog_flash = vec![sd.join("login.log"), sd.join("block-audit.log")];
        let evlog_tmpfs = vec![td.join("zora-events.log")];
        let dnshits_flash = vec![sd.join("dnshits.json")];
        let dnshits_tmpfs = vec![
            td.join("zora-dnshits-cursor.json"),
            td.join("zora-dnshits-cache.json"),
        ];
        let dns_log_flash_path = {
            let gz = sd.join("dns-log.jsonl.gz");
            if gz.exists() {
                gz
            } else {
                sd.join("dns-log.jsonl")
            }
        };
        let dns_log_flash = vec![dns_log_flash_path];
        let dns_log_tmpfs = vec![td.join("zora-dns-log.jsonl")];
        let flow_log_flash_path = {
            let gz = sd.join("flow-log.jsonl.gz");
            if gz.exists() {
                gz
            } else {
                sd.join("flow-log.jsonl")
            }
        };
        let flow_log_flash = vec![flow_log_flash_path];
        let flow_log_tmpfs = vec![td.join("zora-flow-log.jsonl")];
        let wan_pulse_flash = vec![sd.join("wan_pulse.json"), sd.join("wan_pulse_mins.json")];
        let wan_pulse_tmpfs = vec![
            td.join("zora-wan-pulse.json"),
            td.join("zora-wan-pulse-mins.json"),
            td.join("zora-wan-pulse-mincur.json"),
        ];
        let mut legacy_flash = vec![
            sd.join("fakeip.json"),
            sd.join("ct_seen.json"),
            sd.join("honk_pending.json"),
            sd.join("honk_seen.json"),
        ];
        if sqlite_only {
            legacy_flash.extend([
                sd.join("traffic_history.json"),
                sd.join("traffic_mins.json"),
                sd.join("appstats.json"),
                sd.join("presence.json"),
            ]);
        }

        let mut seen_flash: HashMap<PathBuf, u64> = HashMap::new();
        let mut seen_tmpfs: HashMap<PathBuf, u64> = HashMap::new();
        let mut items: Vec<Value> = Vec::with_capacity(12);

        let push_item = |items: &mut Vec<Value>,
                         id: &str,
                         loc: &str,
                         f_paths: Option<&[PathBuf]>,
                         t_paths: Option<&[PathBuf]>,
                         ret: String,
                         retention_days: Option<u64>,
                         nonzero_only: bool,
                         seen_flash: &mut HashMap<PathBuf, u64>,
                         seen_tmpfs: &mut HashMap<PathBuf, u64>| {
            let (fb, ff) = f_paths
                .map(|p| sum_path_list(p, seen_flash))
                .unwrap_or_else(|| (0, Vec::new()));
            let (tb, tf) = t_paths
                .map(|p| sum_path_list(p, seen_tmpfs))
                .unwrap_or_else(|| (0, Vec::new()));
            let tot = fb.saturating_add(tb);
            if nonzero_only && tot == 0 {
                return;
            }
            let mut files = ff;
            files.extend(tf);
            let mut obj = Map::new();
            obj.insert("id".to_string(), json!(id));
            obj.insert("location".to_string(), json!(loc));
            obj.insert("flash_bytes".to_string(), json!(fb));
            obj.insert("tmpfs_bytes".to_string(), json!(tb));
            obj.insert("bytes".to_string(), json!(tot));
            obj.insert("retention".to_string(), json!(ret));
            if let Some(rd) = retention_days {
                obj.insert("retention_days".to_string(), json!(rd));
            }
            obj.insert("cleanable".to_string(), json!(true));
            obj.insert("files".to_string(), json!(files));
            items.push(Value::Object(obj));
        };

        // 1. traffic
        push_item(
            &mut items,
            "traffic",
            if sqlite_only { "tmpfs" } else { "flash+tmpfs" },
            if sqlite_only { None } else { Some(&traffic_flash) },
            Some(&traffic_tmpfs),
            format!(
                "3m(1s) · {}d(1m) · {}d(1h) · {}d(1d)",
                pol.traffic_1m_days, pol.traffic_1h_days, pol.traffic_1d_days
            ),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // Offload all SQLite locks/queries (`history_db` + `logs.db`) off Tokio's
        // 2-thread async worker pool so `storagestatus` never stalls concurrent RPCs.
        let history_db_arc = Arc::clone(&self.history_db);
        let logs_bridge_arc = Arc::clone(&self.logs_bridge);
        let (history_active, ram_proxy_doc, logs_active, (logs_dns_n, logs_flow_n, logs_ev_n)) =
            crate::history_db::run_blocking_db(|| {
                let pdoc = if sqlite_only {
                    Some(self.load_proxy_ledger_doc())
                } else {
                    None
                };
                let h_active = history_db_arc
                    .lock()
                    .map(|g| g.is_some())
                    .unwrap_or(false);
                let (l_active, counts) = logs_bridge_arc.counts_and_active();
                (h_active, pdoc, l_active, counts)
            });

        // 2. proxyledger (legacy JSON or SQLite proxy tables; NOT added to seen_flash)
        let appstat_read = self.appstats_read_path();
        let pl_slim: AppStatsLedgerSlim = if let Some(doc) = ram_proxy_doc {
            serde_json::to_value(&doc)
                .ok()
                .and_then(|v| serde_json::from_value::<AppStatsLedgerSlim>(v).ok())
                .unwrap_or_default()
        } else {
            read_json_typed(&appstat_read).unwrap_or_default()
        };
        let pl_count_sum =
            pl_slim.proxy.keys + pl_slim.node.keys + pl_slim.ph.keys + pl_slim.pdays.keys;
        let pl_est: u64 = if pl_count_sum > 0 {
            // `{"proxy":...,"node":...,"ph":...,"pdays":...}` has 33 wrapper bytes.
            (33usize
                + pl_slim.proxy.bytes.max(2)
                + pl_slim.node.bytes.max(2)
                + pl_slim.ph.bytes.max(2)
                + pl_slim.pdays.bytes.max(2)) as u64
        } else {
            0
        };
        let pl_files: Vec<String> = if !sqlite_only && stat_file_size(&appstat).is_some() {
            vec![appstat.to_string_lossy().into_owned()]
        } else {
            Vec::new()
        };
        items.push(json!({
            "id": "proxyledger",
            "location": "flash",
            "flash_bytes": pl_est,
            "tmpfs_bytes": 0,
            "bytes": pl_est,
            "counts": {
                "groups": pl_slim.proxy.keys,
                "nodes": pl_slim.node.keys,
                "hosts": pl_slim.ph.keys,
                "days": pl_slim.pdays.keys,
            },
            "retention": format!("{}d daily + total", pol.ledger_days),
            "cleanable": true,
            "files": pl_files,
        }));

        // 3. appstats
        let appstats_files = if sqlite_only {
            vec![appips]
        } else {
            vec![appstat, appips]
        };
        let appstats_tmpfs = vec![td.join("zora-appstats.json"), td.join("zora-app-dests.json")];
        push_item(
            &mut items,
            "appstats",
            "flash+tmpfs",
            Some(&appstats_files),
            Some(&appstats_tmpfs),
            format!("{}d rolling", pol.app_days),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // 4. presence
        push_item(
            &mut items,
            "presence",
            if sqlite_only { "tmpfs" } else { "flash+tmpfs" },
            if sqlite_only { None } else { Some(&presence_flash) },
            Some(&presence_tmpfs),
            format!("25h slots · 300 events · {}d offline", pol.presence_days),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // 5b. history_db (SQLite WAL long-term history: main + -wal + -shm)
        push_item(
            &mut items,
            "history_db",
            "flash",
            Some(&history_db_flash),
            None,
            format!(
                "{}d(1m) · {}d(1h) · {}d(1d) · {}d apps ({}d hourly) · {}d events",
                pol.traffic_1m_days,
                pol.traffic_1h_days,
                pol.traffic_1d_days,
                pol.app_days,
                crate::state::app_hourly_keep_days_with_sqlite(pol.app_days, history_active),
                pol.presence_days
            ),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );
        if let Some(Value::Object(obj)) = items.last_mut() {
            obj.insert("sqlite_only".to_string(), json!(sqlite_only));
            obj.insert(
                "history_mode".to_string(),
                json!(if sqlite_only { "sqlite" } else { "json" }),
            );
        }

        // 6. loginlog
        push_item(
            &mut items,
            "loginlog",
            "flash",
            Some(&loginlog_flash),
            None,
            format!("rolling ≤{}KB", pol.log_max_kb),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // 7. evlog
        push_item(
            &mut items,
            "evlog",
            "tmpfs",
            None,
            Some(&evlog_tmpfs),
            format!(
                "{}–{} lines / {}KB",
                pol.evlog_max_lines,
                pol.evlog_max_lines + 200,
                pol.log_max_kb
            ),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // 8. dnshits
        push_item(
            &mut items,
            "dnshits",
            "flash+tmpfs",
            Some(&dnshits_flash),
            Some(&dnshits_tmpfs),
            format!("{}d hourly + 300 recent", pol.dnshits_days),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // 8b. dns_log
        let dns_log_rows = self.dns_log.lock().map(|g| g.len()).unwrap_or(0);
        push_item(
            &mut items,
            "dns_log",
            "flash+tmpfs",
            Some(&dns_log_flash),
            Some(&dns_log_tmpfs),
            format!("{} / {} rows", dns_log_rows, pol.dns_log_max_rows),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );
        if let Some(Value::Object(obj)) = items.last_mut() {
            obj.insert("rows".to_string(), json!(dns_log_rows));
            obj.insert("max_rows".to_string(), json!(pol.dns_log_max_rows));
        }

        // 8c. flow_log
        let flow_log_rows = self.flow_log.lock().map(|g| g.len()).unwrap_or(0);
        push_item(
            &mut items,
            "flow_log",
            "flash+tmpfs",
            Some(&flow_log_flash),
            Some(&flow_log_tmpfs),
            format!("{} / {} rows", flow_log_rows, pol.flow_log_max_rows),
            None,
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );
        if let Some(Value::Object(obj)) = items.last_mut() {
            obj.insert("rows".to_string(), json!(flow_log_rows));
            obj.insert("max_rows".to_string(), json!(pol.flow_log_max_rows));
        }

        // 9. wan_pulse
        push_item(
            &mut items,
            "wan_pulse",
            "flash+tmpfs",
            Some(&wan_pulse_flash),
            Some(&wan_pulse_tmpfs),
            format!(
                "30m(15s) · {}d(1m) · {}d(1h)",
                pol.wan_pulse_days.min(30),
                pol.wan_pulse_days
            ),
            Some(pol.wan_pulse_days),
            false,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        // 9b. timeslice_archive (cold daily gzip 1m snapshots on disk)
        let archive_dir = crate::timeslice::archive_dir_for(sd);
        let (archive_files, archive_bytes, archive_oldest_ts) =
            crate::timeslice::archive_stats(&archive_dir);
        items.push(json!({
            "id": "timeslice_archive",
            "location": "flash",
            "flash_bytes": archive_bytes,
            "tmpfs_bytes": 0,
            "bytes": archive_bytes,
            "files": archive_files,
            "oldest_ts": archive_oldest_ts,
            "days": pol.timeslice_archive_days,
            "retention": if pol.timeslice_archive_days > 0 {
                format!("{}d rolling", pol.timeslice_archive_days)
            } else {
                "off".to_string()
            },
            "retention_days": pol.timeslice_archive_days,
            "cleanable": true,
        }));

        // 9c. logs_db (high-churn WAL SQLite logs.db + BlobStore)
        let logs_db_bytes = self.logs_bridge.disk_bytes();
        let logs_db_path = self.logs_bridge.path();
        let logs_loc = if self.logs_bridge.tier_str() == "tiny" {
            "tmpfs"
        } else {
            "flash"
        };
        items.push(json!({
            "id": "logs_db",
            "location": logs_loc,
            "path": logs_db_path.to_string_lossy(),
            "tier": self.logs_bridge.tier_str(),
            "active": logs_active,
            "flash_bytes": if logs_loc == "flash" { logs_db_bytes } else { 0 },
            "tmpfs_bytes": if logs_loc == "tmpfs" { logs_db_bytes } else { 0 },
            "bytes": logs_db_bytes,
            "dns_rows": logs_dns_n,
            "flow_rows": logs_flow_n,
            "evlog_rows": logs_ev_n,
            "rows": logs_dns_n.saturating_add(logs_flow_n).saturating_add(logs_ev_n),
            "cleanable": true,
        }));

        // 10. legacy (only when bytes > 0)
        push_item(
            &mut items,
            "legacy",
            "flash",
            Some(&legacy_flash),
            None,
            "obsolete".to_string(),
            None,
            true,
            &mut seen_flash,
            &mut seen_tmpfs,
        );

        let flash_total: u64 = seen_flash
            .values()
            .copied()
            .sum::<u64>()
            .saturating_add(archive_bytes)
            .saturating_add(if logs_loc == "flash" { logs_db_bytes } else { 0 });
        let tmpfs_total: u64 = seen_tmpfs
            .values()
            .copied()
            .sum::<u64>()
            .saturating_add(if logs_loc == "tmpfs" { logs_db_bytes } else { 0 });
        let snapshot_2s_frames = self
            .snapshot_ring
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len();
        let timeslice_1m = {
            let mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            json!({
                "frames": mring.len(),
                "oldest_ts": mring.oldest_ts(),
                "hours": pol.timeslice_1m_hours,
                "max_flows": pol.timeslice_1m_max_flows,
                "bucket_sec": mring.bucket_sec(),
                "snapshot_2s_minutes": pol.timeslice_2s_minutes,
                "snapshot_2s_frames": snapshot_2s_frames,
                "est_ram_kb": mring.est_ram_kb(),
                "archive_days": pol.timeslice_archive_days,
                "archive_files": archive_files,
                "archive_bytes": archive_bytes,
                "archive_oldest_ts": archive_oldest_ts,
            })
        };

        json!({
            "success": true,
            "running": true,
            "ok": true,
            "sqlite_only": sqlite_only,
            "history_mode": if sqlite_only { "sqlite" } else { "json" },
            "storage_tier": self.storage_tier(),
            "history_db_path": active_history_path.to_string_lossy(),
            "active_history_db_path": active_history_path.to_string_lossy(),
            "configured_history_db_path": configured_history_path.to_string_lossy(),
            "logs_db_path": logs_db_path.to_string_lossy(),
            "logs_db_bytes": logs_db_bytes,
            "restart_required": active_history_path != configured_history_path,
            "flash_total_bytes": flash_total,
            "tmpfs_total_bytes": tmpfs_total,
            "policy": pol,
            "timeslice_1m": timeslice_1m,
            "items": items,
        })
    }

    // -------------------------------------------------------------------------
    // 2. evloglist
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_evloglist(&self, params: &Value) -> Value {
        let level_raw = param_str(params, "level", "all").to_ascii_lowercase();
        let level_f = if level_raw.is_empty() {
            "all"
        } else {
            level_raw.as_str()
        };
        let source_raw = param_str(params, "source", "all").to_ascii_lowercase();
        let source_f = if source_raw.is_empty() {
            "all"
        } else {
            source_raw.as_str()
        };
        let q_f = param_str(params, "q", "").trim().to_ascii_lowercase();
        let raw_lim = param_usize(params, "limit", 250);
        let limit = if raw_lim == 0 {
            250
        } else {
            raw_lim.clamp(1, 800)
        };

        let debug = self.tmp_path("zora-debug.flag").exists();

        let mut entries: Vec<EvlogEntry> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut seq: u64 = 0;

        let mut add_entry = |ts: u64,
                             level: &str,
                             source: &str,
                             event: &str,
                             msg: &str,
                             meta: Option<Value>| {
            let lv = norm_evlog_level(level);
            let src = norm_evlog_source(source);
            let ev = clean_evlog_str(event, 80);
            let m = clean_evlog_str(msg, 512);
            let key = format!("{ts}|{src}|{ev}|{m}");
            if !seen.insert(key) {
                return;
            }
            seq += 1;
            entries.push(EvlogEntry {
                ts,
                level: lv,
                source: src,
                event: ev,
                msg: m,
                meta,
                seq,
            });
        };

        // 0. Live tmpfs JSONL ring (/tmp/zora-events.log) — bounded tail stream
        for line in tail_lines_bounded(&self.tmp_path("zora-events.log"), 1500, 1024 * 1024) {
            if let Ok(rec) = serde_json::from_str::<EvlogJsonLine>(&line) {
                let meta = sanitize_evlog_meta(rec.meta, 0);
                add_entry(
                    rec.ts,
                    &rec.level,
                    &rec.source,
                    &rec.event,
                    &rec.msg,
                    meta,
                );
            }
        }

        // 1. Hot /tmp/zora-login.log + checkpointed /etc/zora/login.log (last 120 lines each, deduped)
        for login_path in [self.tmp_path("zora-login.log"), self.state_path("login.log")] {
            for line in tail_lines_bounded(&login_path, 120, 256 * 1024) {
                let mut parts = line.splitn(6, '|');
                let (Some(ts_s), Some(kind), Some(result), Some(ip), Some(user), Some(detail)) = (
                    parts.next(),
                    parts.next(),
                    parts.next(),
                    parts.next(),
                    parts.next(),
                    parts.next(),
                ) else {
                    continue;
                };
                let Ok(ts) = ts_s.parse::<u64>() else {
                    continue;
                };
                let k = clean_evlog_str(kind, 32);
                let r = clean_evlog_str(result, 32);
                let ev = format!(
                    "{}_{}",
                    if k.is_empty() { "auth" } else { &k },
                    if r.is_empty() { "event" } else { &r }
                );
                let lv = if r == "failure" { "warn" } else { "info" };
                let msg = format_auth_msg(ip, user, detail);
                let meta = sanitize_evlog_meta(
                    Some(json!({ "ip": ip, "user": user, "kind": k, "result": r })),
                    0,
                );
                add_entry(ts, lv, "auth", &ev, &msg, meta);
            }
        }

        // 2. /etc/zora/block-audit.log (last 80 lines)
        for line in tail_lines_bounded(&self.state_path("block-audit.log"), 80, 256 * 1024) {
            let mut parts = line.splitn(5, '\t');
            let (Some(ts_s), Some(kind), Some(mac), Some(ip), Some(note)) = (
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
            ) else {
                continue;
            };
            if kind.is_empty() {
                continue;
            }
            let mut msg_parts = Vec::with_capacity(3);
            let mut meta_map = Map::new();
            if !ip.is_empty() && ip != "-" {
                msg_parts.push(ip);
                meta_map.insert("ip".to_string(), Value::String(ip.to_string()));
            }
            if !mac.is_empty() && mac != "-" {
                msg_parts.push(mac);
                meta_map.insert("mac".to_string(), Value::String(mac.to_string()));
            }
            if !note.is_empty() {
                msg_parts.push(note);
                meta_map.insert("note".to_string(), Value::String(note.to_string()));
            }
            let meta = sanitize_evlog_meta(Some(Value::Object(meta_map)), 0);
            add_entry(
                parse_ymd_hms(ts_s),
                "info",
                "action",
                kind,
                &msg_parts.join(" "),
                meta,
            );
        }

        // 3. /etc/zora/autodirect.log (last 40 lines)
        for line in tail_lines_bounded(&self.state_path("autodirect.log"), 40, 128 * 1024) {
            if let Some((ts_s, after)) = line.strip_prefix('[').and_then(|r| r.split_once(']')) {
                let body = after.trim_start();
                let tag: String = body
                    .chars()
                    .take_while(|c| c.is_ascii_uppercase())
                    .collect();
                let lv = match tag.as_str() {
                    "ERROR" => "error",
                    "WARN" => "warn",
                    _ => "info",
                };
                add_entry(parse_ymd_hms(ts_s), lv, "daemon", "autodirect", body, None);
            }
        }

        // 4. /tmp/zora-update.log (last 30 lines)
        let upd_path = self.tmp_path("zora-update.log");
        let upd_lines = tail_lines_bounded(&upd_path, 30, 128 * 1024);
        if !upd_lines.is_empty() {
            let mtime = fs::metadata(&upd_path)
                .ok()
                .and_then(|m| u64::try_from(m.mtime()).ok())
                .unwrap_or_else(now_unix_secs);
            for line in upd_lines {
                let (mut ts, mut body) = if let Some(rest) = line.strip_prefix('[') {
                    if let Some((ts_s, after)) = rest.split_once(']') {
                        (parse_ymd_hms(ts_s), after.trim_start())
                    } else {
                        (0, line.as_str())
                    }
                } else {
                    (0, line.as_str())
                };
                if ts == 0 {
                    let p_ts = parse_ymd_hms(&line);
                    if p_ts > 0 {
                        ts = p_ts;
                        body = line.get(19..).unwrap_or("").trim_start();
                    } else {
                        ts = mtime;
                    }
                }
                let lv = infer_level_from_text(&body.to_ascii_lowercase(), None);
                add_entry(ts, lv, "system", "update", body, None);
            }
        }

        // 5. Optional bounded OpenWrt logread on live Linux router only (never in test mode)
        #[cfg(target_os = "linux")]
        if self.cfg.run_nft_selfcheck {
            if let Ok(out) = std::process::Command::new("timeout")
                .args(["1", "logread"])
                .output()
            {
                if out.status.success() && !out.stdout.is_empty() {
                    const SYSLOG_MATCHERS: [(&str, &str); 7] = [
                        ("zorad", "zorad"),
                        ("honk", "honk"),
                        ("dnsmasq", "dnsmasq"),
                        ("dropbear", "dropbear"),
                        ("uhttpd", "uhttpd"),
                        ("oom", "oom"),
                        ("oom", "out of memory"),
                    ];
                    let raw = String::from_utf8_lossy(&out.stdout);
                    let now = now_unix_secs();
                    let cur_year = local_tm(now as i64).0;
                    let mut matched: Vec<(&str, String, &'static str)> = Vec::new();
                    for line in raw.lines() {
                        if line.is_empty() {
                            continue;
                        }
                        let low = line.to_ascii_lowercase();
                        for &(svc, pat) in &SYSLOG_MATCHERS {
                            if low.contains(pat) {
                                matched.push((line, low, svc));
                                break;
                            }
                        }
                    }
                    let start = matched.len().saturating_sub(80);
                    for (line, low, svc) in &matched[start..] {
                        let (mut ts, rest) = parse_syslog_ts(line, cur_year, now);
                        if ts == 0 {
                            ts = now;
                        }
                        let (fac_prio, body) = match rest.split_once(char::is_whitespace) {
                            Some((fp, b)) if fp.contains('.') => (Some(fp), b.trim_start()),
                            _ => (None, rest),
                        };
                        let lv = infer_level_from_text(low, fac_prio);
                        let ev = format!("syslog_{svc}");
                        let msg = clean_evlog_str(body, 300);
                        add_entry(ts, lv, "system", &ev, &msg, None);
                    }
                }
            }
        }

        // Apply search query `q` first so `counts` and `sources` reflect the search scope.
        let mut counts_all = 0usize;
        let mut counts_error = 0usize;
        let mut counts_warn = 0usize;
        let mut counts_info = 0usize;
        let mut counts_debug = 0usize;

        let mut src_all = 0usize;
        let mut src_auth = 0usize;
        let mut src_action = 0usize;
        let mut src_daemon = 0usize;
        let mut src_system = 0usize;

        let mut filtered: Vec<EvlogEntry> = Vec::new();
        for e in entries {
            let ok_q = if q_f.is_empty() {
                true
            } else {
                e.event.to_ascii_lowercase().contains(&q_f)
                    || e.msg.to_ascii_lowercase().contains(&q_f)
                    || e.source.contains(&q_f)
                    || e.level.contains(&q_f)
                    || e.meta
                        .as_ref()
                        .and_then(|m| serde_json::to_string(m).ok())
                        .map(|ms| ms.to_ascii_lowercase().contains(&q_f))
                        .unwrap_or(false)
            };
            if !ok_q {
                continue;
            }
            counts_all += 1;
            match e.level {
                "error" => counts_error += 1,
                "warn" => counts_warn += 1,
                "debug" => counts_debug += 1,
                _ => counts_info += 1,
            }
            src_all += 1;
            match e.source {
                "auth" => src_auth += 1,
                "daemon" => src_daemon += 1,
                "system" => src_system += 1,
                _ => src_action += 1,
            }
            if (level_f == "all" || e.level == level_f)
                && (source_f == "all" || e.source == source_f)
            {
                filtered.push(e);
            }
        }

        filtered.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| b.seq.cmp(&a.seq)));
        let total = filtered.len();

        // Slice to `limit` AND enforce UBUS_MAX_MSGLEN (1 MiB) byte budget; enrich GeoIP only on sliced page.
        let mut sliced: Vec<Value> = Vec::with_capacity(total.min(limit));
        let mut used_bytes = 512usize; // envelope overhead
        for e in filtered.into_iter().take(limit) {
            let mut obj = Map::new();
            obj.insert("ts".to_string(), json!(e.ts));
            obj.insert("level".to_string(), json!(e.level));
            obj.insert("source".to_string(), json!(e.source));
            obj.insert("event".to_string(), json!(e.event));
            obj.insert("msg".to_string(), json!(e.msg));
            if let Some(meta) = e.meta {
                if let Some(ip) = meta.get("ip").and_then(|v| v.as_str()) {
                    let cleaned = clean_geo_ip(ip);
                    if !cleaned.is_empty() {
                        let g = self.geoip.short(&cleaned);
                        if !g.is_empty() {
                            obj.insert("geo".to_string(), Value::String(g));
                        }
                    }
                }
                obj.insert("meta".to_string(), meta);
            }
            let item = Value::Object(obj);
            let item_bytes = serde_json::to_string(&item).map(|s| s.len() + 1).unwrap_or(256);
            if !sliced.is_empty()
                && used_bytes.saturating_add(item_bytes) > EVLOG_MAX_PAYLOAD_BYTES
            {
                break;
            }
            used_bytes = used_bytes.saturating_add(item_bytes);
            sliced.push(item);
        }

        let truncated = sliced.len() < total;
        let _ = UBUS_MAX_MSGLEN; // documented ceiling constant

        json!({
            "ok": true,
            "success": true,
            "running": true,
            "debug": debug,
            "total": total,
            "truncated": truncated,
            "counts": {
                "all": counts_all,
                "error": counts_error,
                "warn": counts_warn,
                "info": counts_info,
                "debug": counts_debug,
            },
            "sources": {
                "all": src_all,
                "auth": src_auth,
                "action": src_action,
                "daemon": src_daemon,
                "system": src_system,
            },
            "entries": sliced,
        })
    }

    // -------------------------------------------------------------------------
    // 3. prefsget
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_prefsget(&self) -> Value {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("ui_prefs.json"));
        let mut prefs = doc.as_object().cloned().unwrap_or_default();
        let updated_at = val_u64(prefs.get("updated_at"));
        prefs.insert("updated_at".to_string(), json!(updated_at));
        json!({
            "success": true,
            "running": true,
            "prefs": Value::Object(prefs),
        })
    }

    // -------------------------------------------------------------------------
    // 4. featuresget
    // -------------------------------------------------------------------------
    fn load_features_v3(&self) -> (Value, String) {
        const EXISTING_MARKERS: [&str; 5] = [
            "domains.json",
            "apps.json",
            "feeds.json",
            "gameqos.json",
            "domainblock.json",
        ];
        let is_existing = EXISTING_MARKERS
            .iter()
            .any(|m| self.state_path(m).exists());

        let feat_path = self.state_path("features.json");
        let explicit_doc = if feat_path.exists() {
            self.cache.load(&feat_path)
        } else {
            None
        };

        let mut out = Map::new();
        if let Some(doc) = explicit_doc.as_ref().filter(|v| v.is_object()) {
            for key in FEATURE_KEYS {
                let b = doc
                    .get(key)
                    .and_then(|v| v.as_bool())
                    .unwrap_or_else(|| feature_default_bool(is_existing, key));
                out.insert(key.to_string(), Value::Bool(b));
            }
            let profile = match doc.get("profile").and_then(|v| v.as_str()) {
                Some(p @ ("light" | "full" | "custom")) => p.to_string(),
                _ => {
                    let all_full = FEATURE_KEYS
                        .iter()
                        .all(|k| out.get(*k).and_then(|v| v.as_bool()) == Some(true));
                    let all_light = FEATURE_KEYS.iter().all(|k| {
                        out.get(*k).and_then(|v| v.as_bool())
                            == Some(feature_default_bool(false, k))
                    });
                    if all_full {
                        "full".to_string()
                    } else if all_light {
                        "light".to_string()
                    } else {
                        "custom".to_string()
                    }
                }
            };
            out.insert("profile".to_string(), Value::String(profile.clone()));
            (Value::Object(out), profile)
        } else {
            for key in FEATURE_KEYS {
                out.insert(
                    key.to_string(),
                    Value::Bool(feature_default_bool(is_existing, key)),
                );
            }
            let profile = if is_existing { "full" } else { "light" }.to_string();
            out.insert("profile".to_string(), Value::String(profile.clone()));
            out.insert("implicit".to_string(), Value::Bool(true));
            out.insert("recommended_full".to_string(), Value::Bool(!is_existing));
            (Value::Object(out), profile)
        }
    }

    pub(crate) fn rpc_featuresget(&self) -> Value {
        let (features, profile) = self.load_features_v3();
        let mem_total_mb = read_meminfo().total_mb;
        let recommend_full = profile == "light" && mem_total_mb >= 512;
        json!({
            "success": true,
            "running": true,
            "features": features,
            "profile": profile,
            "mem_total_mb": mem_total_mb,
            "recommend_full": recommend_full,
            "presets": {
                "light": features_light_value(),
                "full": features_full_value(),
            },
        })
    }

    // -------------------------------------------------------------------------
    // 5. customiconsget
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_customiconsget(&self) -> Value {
        let icons = self
            .cache
            .load_object_or_empty(&self.state_path("custom_icons.json"));
        json!({
            "success": true,
            "running": true,
            "icons": &*icons,
        })
    }

    // -------------------------------------------------------------------------
    // 6. iconsearch
    // -------------------------------------------------------------------------
    pub(crate) async fn rpc_iconsearch(&self, params: &Value) -> Value {
        let raw_q = param_str(params, "q", "");
        let mut cleaned = String::with_capacity(raw_q.len());
        let mut prev_sp = true;
        for ch in raw_q.chars() {
            let ok = ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '+');
            if ok {
                cleaned.push(ch);
                prev_sp = false;
            } else if !prev_sp {
                cleaned.push(' ');
                prev_sp = true;
            }
        }
        let q = cleaned.trim().to_string();
        if q.is_empty() || q.len() > 64 {
            return json!({
                "success": true,
                "running": true,
                "icons": [],
            });
        }
        let lim = param_usize(params, "limit", 24).clamp(1, 32);

        let enc = q.replace('+', "%2B").replace(' ', "%20");
        let search_url = format!(
            "https://api.iconify.design/search?query={enc}&prefixes=lucide,mdi,simple-icons&limit=32"
        );
        let Some(search_doc) = curl_fetch_json(&search_url, 6).await else {
            return json!({
                "success": false,
                "running": true,
                "error": "iconify unreachable",
            });
        };
        let Some(raw_icons) = search_doc.get("icons").and_then(|v| v.as_array()) else {
            return json!({
                "success": true,
                "running": true,
                "query": q,
                "icons": [],
            });
        };
        if raw_icons.is_empty() {
            return json!({
                "success": true,
                "running": true,
                "query": q,
                "icons": [],
            });
        }

        let mut ordered: Vec<(String, String)> = Vec::with_capacity(lim);
        let mut seen: HashSet<String> = HashSet::new();
        let mut by_prefix: HashMap<String, Vec<String>> = HashMap::new();
        let mut prefix_order: Vec<String> = Vec::new();

        for id_val in raw_icons {
            if ordered.len() >= lim {
                break;
            }
            let Some(id) = id_val.as_str() else {
                continue;
            };
            let Some((pfx, name)) = id.split_once(':') else {
                continue;
            };
            if !matches!(pfx, "lucide" | "mdi" | "simple-icons") {
                continue;
            }
            let valid_name = !name.is_empty()
                && name.len() <= 64
                && (name.as_bytes()[0].is_ascii_lowercase()
                    || name.as_bytes()[0].is_ascii_digit())
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
            if !valid_name || !seen.insert(id.to_string()) {
                continue;
            }
            ordered.push((pfx.to_string(), name.to_string()));
            if !by_prefix.contains_key(pfx) {
                prefix_order.push(pfx.to_string());
                by_prefix.insert(pfx.to_string(), Vec::new());
            }
            by_prefix.get_mut(pfx).unwrap().push(name.to_string());
        }

        if ordered.is_empty() {
            return json!({
                "success": true,
                "running": true,
                "query": q,
                "icons": [],
            });
        }

        let mut cols: HashMap<String, Value> = HashMap::new();
        for pfx in &prefix_order {
            if let Some(names) = by_prefix.get(pfx) {
                let batch_url = format!(
                    "https://api.iconify.design/{pfx}.json?icons={}",
                    names.join(",")
                );
                if let Some(col) = curl_fetch_json(&batch_url, 6).await {
                    if col.is_object() {
                        cols.insert(pfx.clone(), col);
                    }
                }
            }
        }
        if cols.is_empty() {
            return json!({
                "success": false,
                "running": true,
                "error": "iconify unreachable",
            });
        }

        let mut results: Vec<Value> = Vec::with_capacity(ordered.len());
        for (pfx, name) in ordered {
            let Some(col) = cols.get(&pfx) else {
                continue;
            };
            let Some(icons_map) = col.get("icons").and_then(|v| v.as_object()) else {
                continue;
            };
            let mut ic = icons_map.get(&name).and_then(|v| v.as_object());
            let mut al_obj: Option<&Map<String, Value>> = None;
            if ic.is_none() {
                if let Some(aliases) = col.get("aliases").and_then(|v| v.as_object()) {
                    let mut cur = aliases.get(&name).and_then(|v| v.as_object());
                    let mut hops = 0u8;
                    while let Some(a) = cur {
                        al_obj = Some(a);
                        if hops >= 4 {
                            break;
                        }
                        let Some(parent) = a.get("parent").and_then(|v| v.as_str()) else {
                            break;
                        };
                        if let Some(found) = icons_map.get(parent).and_then(|v| v.as_object()) {
                            ic = Some(found);
                            break;
                        }
                        cur = aliases.get(parent).and_then(|v| v.as_object());
                        hops += 1;
                    }
                }
            }
            if let Some(icon_obj) = ic {
                let body = icon_obj
                    .get("body")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !body.is_empty() && body.len() <= 4096 {
                    let w = al_obj
                        .and_then(|a| a.get("width"))
                        .or_else(|| icon_obj.get("width"))
                        .or_else(|| col.get("width"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(24);
                    let h = al_obj
                        .and_then(|a| a.get("height"))
                        .or_else(|| icon_obj.get("height"))
                        .or_else(|| col.get("height"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(24);
                    results.push(json!({
                        "prefix": pfx,
                        "name": name,
                        "body": body,
                        "width": w,
                        "height": h,
                    }));
                }
            }
        }

        json!({
            "success": true,
            "running": true,
            "query": q,
            "icons": results,
        })
    }

    // -------------------------------------------------------------------------
    // 7. notifyget
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_notifyget(&self) -> Value {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("notify.json"));
        let mut events = default_notify_events_map();
        if let Some(ev_map) = doc.get("events").and_then(|v| v.as_object()) {
            for (k, v) in ev_map {
                events.insert(k.clone(), v.clone());
            }
        }

        let mut channels_out: Vec<Value> = Vec::new();
        if let Some(arr) = doc.get("channels").and_then(|v| v.as_array()) {
            for c in arr {
                let Some(obj) = c.as_object() else {
                    continue;
                };
                let ctype = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let raw_url = obj.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let raw_tok = obj.get("token").and_then(|v| v.as_str()).unwrap_or("");
                let has_token = !raw_tok.is_empty();
                let ev_out: Vec<Value> = obj
                    .get("events")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();

                let mut ch = Map::new();
                if let Some(id) = obj.get("id") {
                    ch.insert("id".to_string(), id.clone());
                }
                ch.insert("type".to_string(), Value::String(ctype.to_string()));
                if let Some(name) = obj.get("name") {
                    ch.insert("name".to_string(), name.clone());
                }
                ch.insert(
                    "enabled".to_string(),
                    Value::Bool(obj.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true)),
                );
                ch.insert(
                    "url".to_string(),
                    Value::String(mask_notify_url(raw_url, ctype)),
                );
                ch.insert(
                    "token".to_string(),
                    Value::String(if has_token { "***" } else { "" }.to_string()),
                );
                if let Some(chat) = obj.get("chat") {
                    ch.insert("chat".to_string(), chat.clone());
                }
                ch.insert("has_token".to_string(), Value::Bool(has_token));
                ch.insert("events".to_string(), Value::Array(ev_out));
                channels_out.push(Value::Object(ch));
            }
        }

        json!({
            "success": true,
            "running": true,
            "channels": channels_out,
            "events": Value::Object(events),
            "event_names": NOTIFY_EVENT_NAMES,
        })
    }

    // -------------------------------------------------------------------------
    // 8. alertcfgget
    // -------------------------------------------------------------------------
    fn load_alert_cfg(&self) -> AlertConfig {
        let def = AlertConfig::default();
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("alert_cfg.json"));
        AlertConfig {
            report_hour: json_clamp_u64(doc.get("report_hour"), 0, 23, def.report_hour),
            report_top: json_clamp_u64(doc.get("report_top"), 1, 10, def.report_top),
            report_days: norm_report_days(doc.get("report_days")),
            report_mode: norm_report_mode(doc.get("report_mode"), &def.report_mode),
            report_format: norm_report_format(doc.get("report_format"), &def.report_format),
            report_sections: apply_report_sections(
                &def.report_sections,
                doc.get("report_sections").and_then(|v| v.as_object()),
            ),
            ct_pct: json_clamp_u64(doc.get("ct_pct"), 10, 99, def.ct_pct),
            mem_avail_mb: json_clamp_u64(doc.get("mem_avail_mb"), 32, 1500, def.mem_avail_mb),
            oom_enabled: json_bool_lenient(doc.get("oom_enabled"), def.oom_enabled),
            sys_cooldown_min: json_clamp_u64(
                doc.get("sys_cooldown_min"),
                1,
                1440,
                def.sys_cooldown_min,
            ),
            qos_check_down: json_bool_lenient(doc.get("qos_check_down"), def.qos_check_down),
            qos_rt_drop_min: json_clamp_u64(
                doc.get("qos_rt_drop_min"),
                1,
                100_000,
                def.qos_rt_drop_min,
            ),
            qos_cooldown_min: json_clamp_u64(
                doc.get("qos_cooldown_min"),
                1,
                1440,
                def.qos_cooldown_min,
            ),
        }
    }

    pub(crate) fn rpc_alertcfgget(&self) -> Value {
        let cfg = self.load_alert_cfg();
        let st: AlertStateSlim =
            read_json_typed(&self.state_path("alert_state.json")).unwrap_or_default();
        json!({
            "success": true,
            "config": cfg,
            "last_report_day": st.last_report_day,
        })
    }

    // -------------------------------------------------------------------------
    // 9. dailyreportpreview
    // -------------------------------------------------------------------------
    async fn build_daily_report_for_day(
        &self,
        day_str: &str,
        hist: &TrafficHistReportSlim,
        cfg: &AlertConfig,
    ) -> Option<(String, String, Value)> {
        let b = hist.days.get(day_str).and_then(|m| m.0.as_ref())?;
        let tot = b
            .du
            .saturating_add(b.dd)
            .saturating_add(b.pu)
            .saturating_add(b.pd);
        if tot == 0 {
            return None;
        }
        let dir = b.du.saturating_add(b.dd);
        let prx = b.pu.saturating_add(b.pd);
        let d_pct = ((dir as f64 * 100.0 / tot as f64) + 0.5).floor() as u64;

        let names = self.load_normalized_names();
        let known_raw: HashMap<String, MaybeObj<KnownDevSlim>> =
            read_json_typed(&self.state_path("known_devices.json")).unwrap_or_default();
        let mut known: HashMap<String, KnownDevSlim> = HashMap::new();
        let mut ip_to_mac: HashMap<String, String> = HashMap::new();
        for (raw_mac, maybe_k) in known_raw {
            if let (Some(nm), Some(k)) = (normalize_mac(&raw_mac), maybe_k.0) {
                let kip = if !k.ip.is_empty() {
                    Some(k.ip.clone())
                } else if !k.last_ip.is_empty() {
                    Some(k.last_ip.clone())
                } else {
                    None
                };
                if let Some(ip) = kip {
                    ip_to_mac.entry(ip).or_insert_with(|| nm.clone());
                }
                known.insert(nm, k);
            }
        }

        let devs = self.collect_devices_readonly();
        let mut by_ip_dev: HashMap<&str, &DeviceRow> = HashMap::new();
        for dv in &devs {
            if !dv.ip.is_empty() {
                by_ip_dev.insert(dv.ip.as_str(), dv);
                if let Some(nm) = normalize_mac(&dv.mac) {
                    ip_to_mac.insert(dv.ip.clone(), nm);
                }
            }
        }

        struct RankedClient {
            ip: String,
            name: String,
            tot: u64,
            dn: u64,
            up: u64,
        }
        let mut ranked: Vec<RankedClient> = Vec::new();
        for (ip, arr) in &b.dev {
            let t = arr[0]
                .saturating_add(arr[1])
                .saturating_add(arr[2])
                .saturating_add(arr[3]);
            if t == 0 {
                continue;
            }
            let dv = by_ip_dev.get(ip.as_str()).copied();
            let mac = dv
                .and_then(|d| normalize_mac(&d.mac))
                .or_else(|| ip_to_mac.get(ip).cloned());
            let kn = mac.as_deref().and_then(|m| known.get(m));
            let label = [
                mac.as_deref()
                    .and_then(|m| names.get(m))
                    .map(String::as_str),
                dv.map(|d| d.name.as_str()),
                dv.map(|d| d.host.as_str()),
                kn.map(|k| k.host.as_str()),
                dv.map(|d| d.vendor.as_str()),
            ]
            .into_iter()
            .flatten()
            .find(|s| !s.is_empty())
            .unwrap_or(ip.as_str())
            .to_string();

            ranked.push(RankedClient {
                ip: ip.clone(),
                name: label,
                tot: t,
                dn: arr[1].saturating_add(arr[3]),
                up: arr[0].saturating_add(arr[2]),
            });
        }
        ranked.sort_by(|a, c| c.tot.cmp(&a.tot).then_with(|| a.ip.cmp(&c.ip)));

        let detailed = cfg.report_format == "detailed";
        let limit = (cfg.report_top as usize).clamp(1, 10);
        let mut lines: Vec<String> = Vec::new();
        let heading = |lines: &mut Vec<String>, s: &str| {
            if detailed {
                lines.push(format!("【{s}】"));
            }
        };

        let top_json: Vec<Value> = ranked
            .iter()
            .map(|r| {
                json!({
                    "ip": r.ip,
                    "name": r.name,
                    "tot": r.tot,
                    "dn": r.dn,
                    "up": r.up,
                })
            })
            .collect();
        let mut meta = Map::new();
        meta.insert("day".to_string(), json!(day_str));
        meta.insert("total".to_string(), json!(tot));
        meta.insert("direct".to_string(), json!(dir));
        meta.insert("proxy".to_string(), json!(prx));
        meta.insert("top".to_string(), Value::Array(top_json));
        meta.insert("format".to_string(), json!(cfg.report_format));
        meta.insert("sections".to_string(), json!(cfg.report_sections));

        if cfg.report_sections.traffic {
            heading(&mut lines, "流量总览");
            lines.push(format!(
                "总流量: {} (入站 ↓{} / 出站 ↑{})",
                fmt_bytes_short(tot),
                fmt_bytes_short(b.dd.saturating_add(b.pd)),
                fmt_bytes_short(b.du.saturating_add(b.pu))
            ));
            lines.push(format!(
                "直连: {} ({d_pct}%) · 代理: {} ({}%)",
                fmt_bytes_short(dir),
                fmt_bytes_short(prx),
                100u64.saturating_sub(d_pct)
            ));
            lines.push(format!(
                "WAN 基准: ↓{} / ↑{}",
                fmt_bytes_short(b.wrx),
                fmt_bytes_short(b.wtx)
            ));
            if detailed {
                lines.push(format!(
                    "方向明细: 直连 ↓{} ↑{} · 代理 ↓{} ↑{}",
                    fmt_bytes_short(b.dd),
                    fmt_bytes_short(b.du),
                    fmt_bytes_short(b.pd),
                    fmt_bytes_short(b.pu)
                ));
            }
        }

        if cfg.report_sections.top_clients {
            heading(&mut lines, "Top 终端");
            for (idx, r) in ranked.iter().take(limit).enumerate() {
                let who = if r.name != r.ip {
                    format!("{} ({})", r.name, r.ip)
                } else {
                    r.ip.clone()
                };
                lines.push(format!(
                    "#{} {who}: {} [↓{} ↑{}]",
                    idx + 1,
                    fmt_bytes_short(r.tot),
                    fmt_bytes_short(r.dn),
                    fmt_bytes_short(r.up)
                ));
            }
        }

        if cfg.report_sections.autodirect {
            heading(&mut lines, "自动巡检");
            let ad_st: AutoDirectStateSlim =
                read_json_typed(&self.state_path("autodirect_state.json")).unwrap_or_default();
            let summary = if let Some(s) = ad_st.last_summary.0 {
                Some(json!({
                    "ts": s.ts, "kept": s.kept, "dropped": s.dropped, "added": s.added,
                    "new_probed": s.new_probed, "suspects": s.suspects, "failed": s.failed,
                    "convicted": s.convicted, "deferred": s.deferred, "error": s.error,
                }))
            } else if ad_st.updated > 0 || ad_st.members.keys > 0 || ad_st.rejected.keys > 0 {
                Some(json!({
                    "ts": ad_st.updated, "kept": ad_st.members.keys, "dropped": 0, "added": 0,
                    "new_probed": 0, "suspects": 0, "failed": 0, "convicted": ad_st.rejected.keys,
                    "deferred": 0, "error": "", "fallback": true,
                }))
            } else {
                None
            };
            if let Some(sum) = summary {
                let kept = val_u64(sum.get("kept"));
                let added = val_u64(sum.get("added"));
                let dropped = val_u64(sum.get("dropped"));
                let convicted = val_u64(sum.get("convicted"));
                let err_s = sum.get("error").and_then(|v| v.as_str()).unwrap_or("");
                lines.push(format!(
                    "自动巡检: 保留 {kept} · 新增 {added} · 回退 {dropped} · 冷却 {convicted}"
                ));
                if detailed {
                    lines.push(format!(
                        "探测明细: 新探 {} · 复测 {} · 失败 {} · 延后 {}",
                        val_u64(sum.get("new_probed")),
                        val_u64(sum.get("suspects")),
                        val_u64(sum.get("failed")),
                        val_u64(sum.get("deferred"))
                    ));
                }
                if !err_s.is_empty() {
                    lines.push(format!("异常: {err_s}"));
                }
                meta.insert("autodirect".to_string(), sum);
            } else {
                lines.push("自动巡检: 暂无运行摘要".to_string());
            }
        }

        if cfg.report_sections.security {
            let mut blocked = 0u64;
            let mut unblocked = 0u64;
            let mut new_devices = 0u64;
            let mut login_fail = 0u64;

            if let Some(audit) =
                read_string_bounded(&self.state_path("block-audit.log"), 512 * 1024)
            {
                for line in audit.lines() {
                    let mut it = line.split('\t');
                    if let (Some(ts_s), Some(kind)) = (it.next(), it.next()) {
                        if ts_s.get(..10) == Some(day_str) {
                            match kind {
                                "block" => blocked += 1,
                                "unblock" => unblocked += 1,
                                _ => {}
                            }
                        }
                    }
                }
            }
            if let Some(ds) = parse_day_ts(day_str) {
                let ds_u = ds.max(0) as u64;
                let de_u = ds_u.saturating_add(86400);
                let mut seen_new: HashSet<String> = HashSet::new();
                for (mac, k) in &known {
                    if !k.assumed {
                        if let Some(first) = k.first {
                            if first >= ds_u && first < de_u {
                                seen_new.insert(mac.clone());
                            }
                        }
                    }
                }
                let pending: HashMap<String, MaybeObj<KnownDevSlim>> =
                    read_json_typed(&self.state_path("pending.json")).unwrap_or_default();
                for (mac, mk) in pending {
                    if let Some(k) = mk.0 {
                        if !k.assumed {
                            if let Some(first) = k.first {
                                if first >= ds_u && first < de_u {
                                    seen_new.insert(mac.to_ascii_lowercase());
                                }
                            }
                        }
                    }
                }
                new_devices = seen_new.len() as u64;

                let login_path = {
                    let tmp_login = self.tmp_path("zora-login.log");
                    if tmp_login.exists() {
                        tmp_login
                    } else {
                        self.state_path("login.log")
                    }
                };
                if let Some(login) = read_string_bounded(&login_path, 512 * 1024) {
                    for line in login.lines() {
                        let mut it = line.split('|');
                        if let (Some(ts_s), Some(_), Some(res)) = (it.next(), it.next(), it.next())
                        {
                            if res == "failure" {
                                if let Ok(n) = ts_s.parse::<u64>() {
                                    if n >= ds_u && n < de_u {
                                        login_fail += 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            heading(&mut lines, "安全与准入");
            if detailed {
                lines.push(format!("封禁: {blocked} · 解封: {unblocked}"));
                lines.push(format!("新设备接入: {new_devices} · 登录失败: {login_fail}"));
            } else {
                let mut line = format!("安全与准入: 封禁 {blocked} · 新设备 {new_devices}");
                if login_fail > 0 {
                    line.push_str(&format!(" · 登录失败 {login_fail}"));
                }
                lines.push(line);
            }
            meta.insert(
                "security".to_string(),
                json!({
                    "blocked": blocked,
                    "unblocked": unblocked,
                    "new_devices": new_devices,
                    "login_fail": login_fail,
                }),
            );
        }

        if cfg.report_sections.dns_block {
            let st: DnsHitsReportSlim = read_json_typed(&self.tmp_path("zora-dnshits.json"))
                .filter(|s: &DnsHitsReportSlim| !s.hours.is_empty() || !s.recent.is_empty())
                .or_else(|| read_json_typed(&self.state_path("dnshits.json")))
                .unwrap_or_default();
            let mut total_hits = 0u64;
            let mut doms: HashMap<String, u64> = HashMap::new();
            if let Some(ds) = parse_day_ts(day_str) {
                let ds_u = ds.max(0) as u64;
                let de_u = ds_u.saturating_add(86400);
                let mut used_hours = false;
                for (hk, mhb) in &st.hours {
                    let (Ok(hn), Some(hb)) = (hk.parse::<u64>(), mhb.0.as_ref()) else {
                        continue;
                    };
                    let ts = hn.saturating_mul(3600);
                    if ts >= ds_u && ts < de_u {
                        used_hours = true;
                        total_hits = total_hits.saturating_add(hb.total);
                        for (dm, &cnt) in &hb.d {
                            *doms.entry(dm.clone()).or_insert(0) += cnt;
                        }
                    }
                }
                if !used_hours {
                    for mrec in &st.recent {
                        if let Some(rec) = mrec.0.as_ref() {
                            if rec.ts >= ds_u && rec.ts < de_u {
                                total_hits += 1;
                                if !rec.domain.is_empty() {
                                    *doms.entry(rec.domain.clone()).or_insert(0) += 1;
                                }
                            }
                        }
                    }
                }
            }
            let mut ranked_doms: Vec<(String, u64)> = doms.into_iter().collect();
            ranked_doms.sort_by(|a, c| c.1.cmp(&a.1).then_with(|| a.0.cmp(&c.0)));

            heading(&mut lines, "DNS 拦截");
            if total_hits > 0 {
                if detailed {
                    lines.push(format!("DNS 拦截: 总计 {total_hits} 次"));
                    for (idx, (dm, cnt)) in ranked_doms.iter().take(limit).enumerate() {
                        lines.push(format!("#{} {dm}: {cnt}", idx + 1));
                    }
                } else {
                    let tops: Vec<String> = ranked_doms
                        .iter()
                        .take(limit)
                        .map(|(dm, cnt)| format!("{dm} ({cnt})"))
                        .collect();
                    if tops.is_empty() {
                        lines.push(format!("DNS 拦截: 总计 {total_hits} 次"));
                    } else {
                        lines.push(format!(
                            "DNS 拦截: 总计 {total_hits} 次 · Top: {}",
                            tops.join(", ")
                        ));
                    }
                }
            } else {
                lines.push("DNS 拦截: 暂无记录".to_string());
            }
            let top_doms_json: Vec<Value> = ranked_doms
                .into_iter()
                .map(|(domain, count)| json!({ "domain": domain, "count": count }))
                .collect();
            meta.insert(
                "dns_block".to_string(),
                json!({ "total": total_hits, "top": top_doms_json }),
            );
        }

        // Load appstats (tmpfs hot file if present else flash) at most once if either proxy_ledger or apps section is enabled.
        let appstats_opt: Option<AppStatsReportSlim> =
            if cfg.report_sections.proxy_ledger || cfg.report_sections.apps {
                Some(read_json_typed(&self.appstats_read_path()).unwrap_or_default())
            } else {
                None
            };

        if cfg.report_sections.proxy_ledger {
            let st = appstats_opt.as_ref().unwrap();
            let pd = st.pdays.get(day_str).and_then(|m| m.0.as_ref());
            let rank_map = |m: Option<&HashMap<String, BytesOrObj>>| -> Vec<(String, u64)> {
                let mut arr: Vec<(String, u64)> = m
                    .map(|map| {
                        map.iter()
                            .filter(|(k, v)| v.0 > 0 && !is_non_proxy_ob(k))
                            .map(|(k, v)| (k.clone(), v.0))
                            .collect()
                    })
                    .unwrap_or_default();
                arr.sort_by(|a, c| c.1.cmp(&a.1).then_with(|| a.0.cmp(&c.0)));
                arr
            };
            let groups = rank_map(pd.map(|p| &p.g));
            let nodes = rank_map(pd.map(|p| &p.n));

            heading(&mut lines, "代理账本");
            if !groups.is_empty() || !nodes.is_empty() {
                if detailed {
                    for (name, bytes) in groups.iter().take(limit) {
                        lines.push(format!("分流组 {name}: {}", fmt_bytes_short(*bytes)));
                    }
                    for (name, bytes) in nodes.iter().take(limit) {
                        lines.push(format!("节点 {name}: {}", fmt_bytes_short(*bytes)));
                    }
                } else {
                    let src = if !groups.is_empty() { &groups } else { &nodes };
                    let parts: Vec<String> = src
                        .iter()
                        .take(limit)
                        .map(|(name, bytes)| format!("{name} {}", fmt_bytes_short(*bytes)))
                        .collect();
                    lines.push(format!("代理账本: {}", parts.join(" · ")));
                }
            } else {
                lines.push("代理账本: 暂无记录".to_string());
            }
            let to_json = |v: Vec<(String, u64)>| -> Vec<Value> {
                v.into_iter()
                    .map(|(name, bytes)| json!({ "name": name, "bytes": bytes }))
                    .collect()
            };
            meta.insert(
                "proxy_ledger".to_string(),
                json!({ "groups": to_json(groups), "nodes": to_json(nodes) }),
            );
        }

        if cfg.report_sections.apps {
            let st = appstats_opt.as_ref().unwrap();
            let apps_map = if st.day == day_str {
                Some(&st.apps)
            } else {
                st.hist
                    .get(day_str)
                    .and_then(|m| m.0.as_ref())
                    .map(|h| &h.apps)
            };
            let mut apps: Vec<(String, u64)> = apps_map
                .map(|m| {
                    m.iter()
                        .filter(|(_, &b)| b > 0)
                        .map(|(k, &b)| (k.clone(), b))
                        .collect()
                })
                .unwrap_or_default();
            apps.sort_by(|a, c| c.1.cmp(&a.1).then_with(|| a.0.cmp(&c.0)));

            heading(&mut lines, "应用统计");
            if !apps.is_empty() {
                if detailed {
                    for (idx, (name, bytes)) in apps.iter().take(limit).enumerate() {
                        lines.push(format!("#{} {name}: {}", idx + 1, fmt_bytes_short(*bytes)));
                    }
                } else {
                    let parts: Vec<String> = apps
                        .iter()
                        .take(limit)
                        .enumerate()
                        .map(|(idx, (name, bytes))| {
                            format!("#{} {name} {}", idx + 1, fmt_bytes_short(*bytes))
                        })
                        .collect();
                    lines.push(format!("应用统计: {}", parts.join(" · ")));
                }
            } else {
                lines.push("应用统计: 暂无记录".to_string());
            }
            let apps_json: Vec<Value> = apps
                .into_iter()
                .map(|(name, bytes)| json!({ "name": name, "bytes": bytes }))
                .collect();
            meta.insert("apps".to_string(), Value::Array(apps_json));
        }

        if cfg.report_sections.health {
            let h = self.rpc_syshealth().await;
            let ct_pct = h
                .get("conntrack")
                .and_then(|c| c.get("pct"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let mem_avail_mb = val_u64(h.get("memory").and_then(|m| m.get("avail_kb"))) / 1024;
            let oom = val_u64(h.get("system").and_then(|s| s.get("oom_count")));
            let mut qos_drops = 0u64;
            if let Some(qos) = h.get("qos") {
                for dir_key in ["up", "down"] {
                    if let Some(arr) = qos.get(dir_key).and_then(|v| v.as_array()) {
                        for c in arr {
                            if c.get("id").and_then(|v| v.as_str()) == Some("1:11") {
                                qos_drops = qos_drops.saturating_add(val_u64(c.get("drops")));
                            }
                        }
                    }
                }
            }
            let ast: AlertStateSlim =
                read_json_typed(&self.state_path("alert_state.json")).unwrap_or_default();
            let mut alerts = 0u64;
            if let Some(ds) = parse_day_ts(day_str) {
                let ds_u = ds.max(0) as u64;
                let de_u = ds_u.saturating_add(86400);
                if ast.last_sys_at >= ds_u && ast.last_sys_at < de_u {
                    alerts += 1;
                }
                if ast.last_qos_at >= ds_u && ast.last_qos_at < de_u {
                    alerts += 1;
                }
            }

            heading(&mut lines, "系统健康");
            if detailed {
                lines.push(format!(
                    "Conntrack: {ct_pct:.1}% · 可用内存: {mem_avail_mb} MB · OOM: {oom} · QoS 1:11 丢包: {qos_drops}"
                ));
                if alerts > 0 {
                    lines.push(format!("系统告警: {alerts}"));
                }
            } else {
                let mut line = format!(
                    "系统健康: CT {ct_pct:.1}% · 可用内存 {mem_avail_mb} MB · OOM {oom}"
                );
                if alerts > 0 {
                    line.push_str(&format!(" · 告警 {alerts}"));
                }
                lines.push(line);
            }
            meta.insert(
                "health".to_string(),
                json!({
                    "ct_pct": ct_pct,
                    "mem_avail_mb": mem_avail_mb,
                    "oom": oom,
                    "qos_drops": qos_drops,
                    "alerts": alerts,
                }),
            );
        }

        if lines.is_empty() {
            lines.push("（未启用任何日报内容模块）".to_string());
        }

        Some((
            format!("每日流量日报 ({day_str})"),
            lines.join("\n"),
            Value::Object(meta),
        ))
    }

    pub(crate) async fn rpc_dailyreportpreview(&self, params: &Value) -> Value {
        let mut cfg = self.load_alert_cfg();
        if let Err(err_msg) = apply_report_opts(&mut cfg, params.get("report_opts")) {
            return json!({
                "success": false,
                "running": true,
                "error": err_msg,
            });
        }

        let hist: TrafficHistReportSlim =
            read_json_typed(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h: &TrafficHistReportSlim| !h.days.is_empty())
                .or_else(|| {
                    if self.sqlite_only_history() {
                        None
                    } else {
                        read_json_typed(&self.state_path("traffic_history.json"))
                    }
                })
                .unwrap_or_default();

        let now = now_unix_secs() as i64;
        let yday = format_local_day(now - 86400);
        let today = format_local_day(now);

        if let Some((title, body, meta)) =
            self.build_daily_report_for_day(&yday, &hist, &cfg).await
        {
            return json!({
                "success": true,
                "running": true,
                "title": title,
                "body": body,
                "day": yday,
                "preview": false,
                "sent": 0,
                "meta": meta,
            });
        }

        let preview_title = format!("每日流量日报 ({today}) (今日实时预览 · 昨日暂无数据)");
        if let Some((_, body, meta)) = self.build_daily_report_for_day(&today, &hist, &cfg).await {
            return json!({
                "success": true,
                "running": true,
                "title": preview_title,
                "body": body,
                "day": today,
                "preview": true,
                "sent": 0,
                "meta": meta,
            });
        }

        json!({
            "success": true,
            "running": true,
            "title": preview_title,
            "body": "昨日与今日暂未采集到流量数据。",
            "day": today,
            "preview": true,
            "sent": 0,
            "meta": {
                "day": today,
                "total": 0,
                "direct": 0,
                "proxy": 0,
                "top": [],
                "format": cfg.report_format,
                "sections": cfg.report_sections,
            },
        })
    }

    // -------------------------------------------------------------------------
    // 10. exportconfig
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_exportconfig(&self) -> Value {
        let mut data = Map::new();
        let mut omitted_large_keys: Vec<String> = Vec::new();
        let mut cumulative_bytes: u64 = 0;

        for (key, filename) in EXPORT_CONFIG_FILES {
            let path = self.state_path(filename);
            let Some(size) = stat_file_size(&path) else {
                continue;
            };
            // STRICT GUARDRAIL: check size BEFORE reading so multi-MB files
            // (e.g. domains.json, apps.json, blocked_ips.json) are never loaded into RAM
            // and total ubus/HTTP response stays strictly below 1 MiB.
            if size > EXPORT_MAX_SINGLE_FILE_BYTES
                || cumulative_bytes.saturating_add(size) > EXPORT_MAX_TOTAL_BYTES
            {
                omitted_large_keys.push(key.to_string());
                continue;
            }
            let Some(raw) = read_string_bounded(&path, EXPORT_MAX_SINGLE_FILE_BYTES as usize + 1)
            else {
                continue;
            };
            let Ok(mut parsed) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if !parsed.is_object() && !parsed.is_array() {
                continue;
            }
            if key == "notify" {
                redact_notify_channels_in_place(&mut parsed);
            }
            cumulative_bytes = cumulative_bytes.saturating_add(size);
            data.insert(key.to_string(), parsed);
        }

        let truncated = !omitted_large_keys.is_empty();
        json!({
            "success": true,
            "running": true,
            "version": 1,
            "truncated": truncated,
            "omitted_large_keys": omitted_large_keys,
            "data": Value::Object(data),
        })
    }

    // -------------------------------------------------------------------------
    // 11. adguardstatus
    // -------------------------------------------------------------------------
    fn resolve_dnsmasq_upstream(&self) -> String {
        let servers = read_uci_list_or_option(&self.cfg.dhcp_uci_path, "@dnsmasq[0]", "server");
        for entry in servers {
            for tok in entry.split_whitespace() {
                if !tok.is_empty() && !tok.contains('/') {
                    return tok.to_string();
                }
            }
        }
        let resolv_candidates = [
            self.tmp_path("resolv.conf.d/resolv.conf.auto"),
            self.tmp_path("resolv.conf.auto"),
            PathBuf::from("/etc/resolv.conf"),
        ];
        for rf in &resolv_candidates {
            if let Some(raw) = read_string_bounded(rf, 16 * 1024) {
                for line in raw.lines() {
                    let mut parts = line.split_whitespace();
                    if parts.next() == Some("nameserver") {
                        if let Some(ns) = parts.next() {
                            if !ns.is_empty()
                                && ns
                                    .bytes()
                                    .all(|b| b.is_ascii_hexdigit() || b == b'.' || b == b':')
                            {
                                return ns.to_string();
                            }
                        }
                    }
                }
            }
        }
        String::new()
    }

    fn load_domains_meta_readonly(&self) -> DomainMetaResolved {
        let df = self.state_path("domains.json");
        let Ok(st) = fs::metadata(&df) else {
            return DomainMetaResolved {
                enabled: true,
                ..DomainMetaResolved::default()
            };
        };
        if !st.is_file() {
            return DomainMetaResolved {
                enabled: true,
                ..DomainMetaResolved::default()
            };
        }
        let mtime = st.mtime().max(0) as u64;
        let size = st.len();
        let ino = st.ino();

        if let Some(meta) = read_json_typed::<DomainsMetaSlim>(&self.state_path("domains.meta.json"))
        {
            if meta.src_mtime == mtime
                && meta.src_size == size
                && meta.src_ino == ino
                && meta.count.is_some()
            {
                return DomainMetaResolved {
                    enabled: meta.enabled.unwrap_or(true),
                    paused_until: meta.paused_until,
                    count: meta.count.unwrap_or(0),
                    manual_count: meta.manual_count,
                    feed_count: meta.feed_count,
                    allow_count: meta.allow_count,
                    skipped_parent_no_ups: meta
                        .skipped_parent_no_ups
                        .unwrap_or(meta.skipped_parent),
                };
            }
        }

        // Fallback: streaming count of domains.json without ever building a DOM or writing meta!
        stream_count_domains_file(&df).unwrap_or(DomainMetaResolved {
            enabled: true,
            ..DomainMetaResolved::default()
        })
    }

    pub(crate) fn rpc_adguardstatus(&self) -> Value {
        let now = now_unix_secs();
        let meta = self.load_domains_meta_readonly();
        let (feat, _) = self.load_features_v3();
        let feat_on = self.feature_enabled(&feat, "adblock");

        let upstream = self.resolve_dnsmasq_upstream();
        let sf_path = self.state_path("domainblock.servers");
        let sf_cur = read_uci_option(&self.cfg.dhcp_uci_path, "@dnsmasq[0]", "serversfile")
            .unwrap_or_default();
        let sf_ok = sf_cur == sf_path.to_string_lossy();
        let sf_conflict = if sf_ok { String::new() } else { sf_cur };

        let oc_path = self.cfg.uci_dir.join("openclash");
        let oc_en = read_uci_option(&oc_path, "config", "enable").unwrap_or_default();
        let oc_hijack = read_uci_option(&oc_path, "config", "dns_hijack").unwrap_or_default();

        let (mode, mut note) = if oc_en == "1" && !oc_hijack.is_empty() && oc_hijack != "0" {
            (
                "openclash_hijack",
                "OpenClash DNS hijack detected; disable redirect or forward via dnsmasq"
                    .to_string(),
            )
        } else if upstream.contains("#5399") {
            (
                "honk_behind_dnsmasq",
                "dnsmasq intercepts first, then forwards allowed queries to honk (:5399)"
                    .to_string(),
            )
        } else if !upstream.is_empty() {
            (
                "dnsmasq_upstream",
                format!("dnsmasq intercepts first, then forwards allowed queries to {upstream}"),
            )
        } else {
            ("dnsmasq_direct", "dnsmasq handles DNS directly".to_string())
        };
        if !sf_conflict.is_empty() {
            note.push_str(&format!("; serversfile conflict: {sf_conflict}"));
        }

        let paused = meta.paused_until > 0 && meta.paused_until > now;
        let active = meta.enabled && !paused && feat_on;
        let skipped_parent = if active && upstream.is_empty() {
            meta.skipped_parent_no_ups
        } else {
            0
        };
        let log_enabled = read_uci_option(&self.cfg.dhcp_uci_path, "@dnsmasq[0]", "logqueries")
            .as_deref()
            == Some("1");
        let max_domains = adaptive_max_domains_from_kb(read_meminfo().total_kb);

        json!({
            "success": true,
            "running": true,
            "enabled": meta.enabled,
            "feature_enabled": feat_on,
            "active": active,
            "paused": paused,
            "paused_until": if paused { meta.paused_until } else { 0 },
            "count": meta.count,
            "manual_count": meta.manual_count,
            "feed_count": meta.feed_count,
            "allow_count": meta.allow_count,
            "skipped_parent": skipped_parent,
            "serversfile_conflict": sf_conflict,
            "upstream_available": !upstream.is_empty(),
            "max_domains": max_domains,
            "log_enabled": log_enabled,
            "topology": {
                "mode": mode,
                "upstream": upstream,
                "hijacked": mode == "openclash_hijack",
                "serversfile_registered": sf_ok,
                "serversfile_conflict": sf_conflict,
                "rule_mode": if sf_ok { "suffix" } else { "exact" },
                "note": note,
            },
        })
    }

    // -------------------------------------------------------------------------
    // 12. stuncheck
    // -------------------------------------------------------------------------
    async fn resolve_wan_ipv4(&self) -> String {
        if let Some(doc) = self
            .cache
            .load(&self.tmp_path("zora-wan-pulse.json"))
            .or_else(|| self.cache.load(&self.state_path("wan_pulse.json")))
        {
            if let Some(ip) = doc.get("wan_ip").and_then(|v| v.as_str()) {
                let t = ip.trim();
                if t.parse::<Ipv4Addr>().is_ok() {
                    return t.to_string();
                }
            }
        }
        #[cfg(target_os = "linux")]
        if self.cfg.run_nft_selfcheck {
            let wan_dev = detect_wan_dev();
            if !wan_dev.is_empty() {
                if let Ok(Ok(out)) = timeout(
                    Duration::from_millis(800),
                    Command::new("ip")
                        .args(["-4", "addr", "show", "dev", &wan_dev])
                        .output(),
                )
                .await
                {
                    if out.status.success() {
                        let raw = String::from_utf8_lossy(&out.stdout);
                        for line in raw.lines() {
                            let mut parts = line.split_whitespace();
                            if parts.next() == Some("inet") {
                                if let Some(cidr) = parts.next() {
                                    let ip = cidr.split('/').next().unwrap_or("");
                                    if ip.parse::<Ipv4Addr>().is_ok() {
                                        return ip.to_string();
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        let _ = detect_wan_dev; // keep import used across targets
        String::new()
    }

    fn load_configured_stun_servers(&self) -> Vec<(String, u16, String)> {
        let default_servers = || -> Vec<(String, u16, String)> {
            STUN_SERVERS
                .iter()
                .map(|&(h, p, r)| (h.to_string(), p, r.to_string()))
                .collect()
        };

        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("ui_prefs.json"));
        let Some(arr) = doc
            .get("stun_servers")
            .or_else(|| doc.get("prefs").and_then(|p| p.get("stun_servers")))
            .and_then(Value::as_array)
        else {
            return default_servers();
        };

        let mut seen: HashSet<(String, u16)> = HashSet::with_capacity(arr.len().min(12));
        let mut out: Vec<(String, u16, String)> = Vec::with_capacity(arr.len().min(12));
        for item in arr {
            if out.len() >= 12 {
                break;
            }
            let Some(obj) = item.as_object() else {
                continue;
            };
            if obj.get("enabled").and_then(Value::as_bool) == Some(false) {
                continue;
            }
            let Some(host) = obj
                .get("host")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|h| crate::rpc_write_config::is_valid_stun_host(h))
            else {
                continue;
            };
            let Some(port) = crate::rpc_write_config::parse_stun_port(obj.get("port")) else {
                continue;
            };
            let Some(region) = crate::rpc_write_config::normalize_stun_region(obj.get("region"))
            else {
                continue;
            };
            if !seen.insert((host.to_ascii_lowercase(), port)) {
                continue;
            }
            out.push((host.to_string(), port, region.to_string()));
        }

        if out.is_empty() {
            default_servers()
        } else {
            out
        }
    }

    pub(crate) async fn rpc_stuncheck(&self) -> Value {
        if let Ok(guard) = self.stun_cache.lock() {
            if let Some((at, ref val)) = *guard {
                if at.elapsed() < STUN_CACHE_TTL {
                    return val.clone();
                }
            }
        }

        let wan_ip = self.resolve_wan_ipv4().await;
        let sock = match UdpSocket::bind("0.0.0.0:0").await {
            Ok(s) => s,
            Err(err) => {
                return json!({
                    "success": false,
                    "running": true,
                    "error": format!("stun socket bind failed: {err}"),
                });
            }
        };
        let local_port = sock.local_addr().map(|a| a.port()).unwrap_or(0);
        let servers = self.load_configured_stun_servers();

        struct StunProbeRec {
            server: String,
            region: String,
            ok: bool,
            mapped: String,
            ip: String,
            port: u16,
            proxied: bool,
            error: String,
        }

        let mut records: Vec<StunProbeRec> = servers
            .iter()
            .map(|(host, port, region)| StunProbeRec {
                server: format!("{host}:{port}"),
                region: region.clone(),
                ok: false,
                mapped: String::new(),
                ip: String::new(),
                port: 0,
                proxied: false,
                error: String::new(),
            })
            .collect();

        // Send all RFC 5389 Binding Requests from the SAME local UDP port with distinct
        // transaction IDs so EIM/Fullcone vs Symmetric NAT detection is accurate AND total
        // latency is bounded by a single 2.2s receive window.
        let mut pending: Vec<(usize, [u8; 12])> = Vec::with_capacity(servers.len());
        for (idx, (host, port, _)) in servers.iter().enumerate() {
            let resolve_res = timeout(
                Duration::from_millis(2200),
                lookup_host((host.as_str(), *port)),
            )
            .await;
            let addr_v4: Option<SocketAddr> = match resolve_res {
                Ok(Ok(addrs)) => match select_public_stun_v4(addrs) {
                    Ok(a) => Some(a),
                    Err(msg) => {
                        records[idx].error = msg.to_string();
                        None
                    }
                },
                Ok(Err(e)) => {
                    records[idx].error = utf8_trunc(&e.to_string(), 60).to_string();
                    None
                }
                Err(_) => {
                    records[idx].error = "dns timeout".to_string();
                    None
                }
            };
            let Some(target) = addr_v4 else {
                if records[idx].error.is_empty() {
                    records[idx].error = "no ipv4 addr".to_string();
                }
                continue;
            };
            let txid = next_stun_txid(idx as u8);
            let req = build_stun_binding_request(&txid);
            match sock.send_to(&req, target).await {
                Ok(_) => pending.push((idx, txid)),
                Err(e) => {
                    records[idx].error = utf8_trunc(&e.to_string(), 60).to_string();
                }
            }
        }

        if !pending.is_empty() {
            let deadline = Instant::now() + Duration::from_millis(2200);
            let mut buf = [0u8; 2048];
            while !pending.is_empty() {
                let now_i = Instant::now();
                if now_i >= deadline {
                    break;
                }
                let rem = deadline - now_i;
                match timeout(rem, sock.recv_from(&mut buf)).await {
                    Ok(Ok((n, _))) => {
                        if let Some(pos) = pending
                            .iter()
                            .position(|(_, txid)| n >= 20 && &buf[8..20] == txid)
                        {
                            let (idx, txid) = pending.swap_remove(pos);
                            if let Some((mip, mport)) =
                                parse_stun_binding_response(&buf[..n], &txid)
                            {
                                let ip_s = mip.to_string();
                                records[idx].ok = true;
                                records[idx].mapped = format!("{ip_s}:{mport}");
                                records[idx].ip = ip_s;
                                records[idx].port = mport;
                            } else {
                                records[idx].error = "no mapped addr".to_string();
                            }
                        }
                    }
                    Ok(Err(e)) => {
                        let msg = utf8_trunc(&e.to_string(), 60).to_string();
                        for (idx, _) in pending.drain(..) {
                            if records[idx].error.is_empty() {
                                records[idx].error = msg.clone();
                            }
                        }
                        break;
                    }
                    Err(_) => break,
                }
            }
            for (idx, _) in pending {
                if records[idx].error.is_empty() {
                    records[idx].error = "timed out".to_string();
                }
            }
        }

        // Flag proxied responses by comparing against public WAN IP or majority IP heuristic.
        let wan_is_public = !wan_ip.is_empty() && !is_private_or_special_ip(&wan_ip);
        if wan_is_public {
            for r in &mut records {
                if r.ok && !r.ip.is_empty() && r.ip != wan_ip {
                    r.proxied = true;
                }
            }
        } else {
            let mut ip_counts: HashMap<String, usize> = HashMap::new();
            for r in &records {
                if r.ok && !r.ip.is_empty() {
                    *ip_counts.entry(r.ip.clone()).or_insert(0) += 1;
                }
            }
            if let Some((maj_ip, maj_cnt)) = ip_counts.into_iter().max_by_key(|(_, c)| *c) {
                let outlier_indices: Vec<usize> = records
                    .iter()
                    .enumerate()
                    .filter(|(_, r)| r.ok && r.ip != maj_ip)
                    .map(|(i, _)| i)
                    .collect();
                if maj_cnt >= 2
                    && outlier_indices.len() == 1
                    && records[outlier_indices[0]].region == "INTL"
                {
                    records[outlier_indices[0]].proxied = true;
                }
            }
        }

        let ok_res: Vec<&StunProbeRec> = records.iter().filter(|r| r.ok).collect();
        let cn_res: Vec<&StunProbeRec> = ok_res.iter().copied().filter(|r| r.region == "CN").collect();
        let intl_res: Vec<&StunProbeRec> =
            ok_res.iter().copied().filter(|r| r.region == "INTL").collect();
        let direct_ok: Vec<&StunProbeRec> = ok_res.iter().copied().filter(|r| !r.proxied).collect();
        let direct_cn: Vec<&StunProbeRec> =
            direct_ok.iter().copied().filter(|r| r.region == "CN").collect();

        let judge_set: Option<&[&StunProbeRec]> = if direct_cn.len() >= 2 {
            Some(&direct_cn)
        } else if direct_ok.len() >= 2 {
            Some(&direct_ok)
        } else {
            None
        };

        let (jp, ji, fullcone, ok_flag, verdict) = if let Some(js) = judge_set {
            let ports: HashSet<u16> = js.iter().map(|r| r.port).collect();
            let ips: HashSet<&str> = js.iter().map(|r| r.ip.as_str()).collect();
            let fc = ports.len() == 1 && ips.len() == 1;
            let v = if fc {
                "EIM / Fullcone consistent".to_string()
            } else {
                format!("Symmetric / divergent ({} direct ports)", ports.len())
            };
            (ports.len(), ips.len(), fc, true, v)
        } else {
            let ports: HashSet<u16> = direct_ok.iter().map(|r| r.port).collect();
            let ips: HashSet<&str> = direct_ok.iter().map(|r| r.ip.as_str()).collect();
            (ports.len(), ips.len(), false, false, "inconclusive".to_string())
        };

        let all_ports: HashSet<u16> = ok_res.iter().map(|r| r.port).collect();
        let all_ips: HashSet<&str> = ok_res.iter().map(|r| r.ip.as_str()).collect();
        let cn_ips: HashSet<&str> = cn_res.iter().map(|r| r.ip.as_str()).collect();
        let intl_ips: HashSet<&str> = intl_res.iter().map(|r| r.ip.as_str()).collect();
        let cn_ports: HashSet<u16> = cn_res.iter().map(|r| r.port).collect();
        let intl_ports: HashSet<u16> = intl_res.iter().map(|r| r.port).collect();
        let intl_diverged =
            !intl_res.is_empty() && !cn_res.is_empty() && (intl_ips != cn_ips || intl_ports != cn_ports);

        let total_count = records.iter().filter(|r| !r.proxied).count();
        let proxied_count = records.iter().filter(|r| r.ok && r.proxied).count();
        let results_json: Vec<Value> = records
            .iter()
            .map(|r| {
                json!({
                    "server": r.server,
                    "region": r.region,
                    "ok": r.ok,
                    "mapped": r.mapped,
                    "ip": r.ip,
                    "port": r.port,
                    "proxied": r.proxied,
                    "error": r.error,
                })
            })
            .collect();

        let resp = json!({
            "success": true,
            "ts": now_unix_secs(),
            "local_port": local_port,
            "wan_ip": wan_ip,
            "ok": ok_flag,
            "fullcone": fullcone,
            "verdict": verdict,
            "unique_ports": jp,
            "unique_ips": ji,
            "all_unique_ports": all_ports.len(),
            "all_unique_ips": all_ips.len(),
            "cn_ok": cn_res.len(),
            "intl_ok": intl_res.len(),
            "intl_diverged": intl_diverged,
            "ok_count": direct_ok.len(),
            "total_count": total_count,
            "proxied_count": proxied_count,
            "results": results_json,
        });

        if let Ok(mut guard) = self.stun_cache.lock() {
            *guard = Some((Instant::now(), resp.clone()));
        }
        resp
    }

    // -------------------------------------------------------------------------
    // 13. updatecheck
    // -------------------------------------------------------------------------
    pub(crate) async fn rpc_updatecheck(&self, params: &Value) -> Value {
        let force = param_bool(params, "force", false);
        let cur = self.current_version();
        let now = now_unix_secs();

        if !force {
            if let Ok(guard) = self.update_cache.lock() {
                if let Some((at, ref cached)) = *guard {
                    let status = cached
                        .get("status")
                        .and_then(|v| v.as_str())
                        .unwrap_or("offline");
                    let notes_for = cached.get("cached_notes_for").and_then(|v| v.as_str());
                    let notes_stale = notes_for.is_some_and(|v| v != cur.as_str());
                    if at.elapsed() < UPDATE_CACHE_TTL && status != "offline" && !notes_stale {
                        let mut out = cached.as_object().cloned().unwrap_or_default();
                        out.insert("current".to_string(), Value::String(cur.clone()));
                        if status == "no_release" {
                            out.insert("latest".to_string(), Value::String(cur));
                            out.insert("has_update".to_string(), Value::Bool(false));
                        } else {
                            let latest = out
                                .get("latest")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&cur)
                                .to_string();
                            let tu = out
                                .get("tarball_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let su = out.get("sha_url").and_then(|v| v.as_str()).unwrap_or("");
                            let has_update = compare_semver(&cur, &latest) == Ordering::Less
                                && !tu.is_empty()
                                && !su.is_empty();
                            out.insert("has_update".to_string(), Value::Bool(has_update));
                            out.insert(
                                "status".to_string(),
                                Value::String(
                                    if has_update {
                                        "update_available"
                                    } else {
                                        "up_to_date"
                                    }
                                    .to_string(),
                                ),
                            );
                        }
                        out.insert("cached".to_string(), Value::Bool(true));
                        out.insert("success".to_string(), Value::Bool(true));
                        out.insert("running".to_string(), Value::Bool(true));
                        return Value::Object(out);
                    }
                }
            }
        }

        let fut = Command::new("curl")
            .args([
                "-sS",
                "-L",
                "--connect-timeout",
                "6",
                "--max-time",
                "12",
                "-H",
                "Accept: application/vnd.github+json",
                "-H",
                "User-Agent: zora-router",
                "-w",
                "\n%{http_code}",
                GITHUB_RELEASE_API,
            ])
            .output();
        let output = timeout(Duration::from_secs(14), fut).await;
        let (code, body_raw) = match output {
            Ok(Ok(out)) => {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Some((body_part, code_part)) = text.rsplit_once('\n') {
                    (code_part.trim().to_string(), body_part.to_string())
                } else {
                    (text.trim().to_string(), String::new())
                }
            }
            _ => (String::new(), String::new()),
        };

        if code == "404" {
            let res = json!({
                "success": true,
                "running": true,
                "current": cur,
                "latest": cur,
                "has_update": false,
                "checked_at": now,
                "status": "no_release",
                "cached": false,
                "error": "no release published yet",
            });
            if let Ok(mut guard) = self.update_cache.lock() {
                *guard = Some((Instant::now(), res.clone()));
            }
            return res;
        }

        if code != "200" || body_raw.is_empty() {
            // Fallback to web release redirect (avoids GitHub REST API IP rate limits)
            let red_fut = Command::new("curl")
                .args([
                    "-sS",
                    "-I",
                    "--connect-timeout",
                    "6",
                    "--max-time",
                    "12",
                    "-o",
                    "/dev/null",
                    "-w",
                    "%{http_code} %{redirect_url}",
                    "-H",
                    "User-Agent: zora-router",
                    GITHUB_RELEASE_WEB,
                ])
                .output();
            let rline = match timeout(Duration::from_secs(14), red_fut).await {
                Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).trim().to_string(),
                _ => String::new(),
            };
            if let Some(mut res) = parse_release_redirect_response(&cur, now, &rline) {
                if res.get("status").and_then(|v| v.as_str()) != Some("no_release") {
                    if let Some(html_url) = res
                        .get("html_url")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                    {
                        let body = fetch_release_notes_html(&html_url).await;
                        if !body.is_empty() {
                            if let Some(obj) = res.as_object_mut() {
                                obj.insert("body".to_string(), Value::String(body));
                            }
                        }
                    }
                }
                if let Ok(mut guard) = self.update_cache.lock() {
                    *guard = Some((Instant::now(), res.clone()));
                }
                return res;
            }

            let err_msg = if !code.is_empty() && code != "000" {
                format!("HTTP {code}")
            } else {
                "network unreachable".to_string()
            };
            return json!({
                "success": true,
                "running": true,
                "current": cur,
                "latest": cur,
                "has_update": false,
                "checked_at": now,
                "status": "offline",
                "cached": false,
                "error": err_msg,
            });
        }

        let Ok(doc) = serde_json::from_str::<Value>(&body_raw) else {
            return json!({
                "success": true,
                "running": true,
                "current": cur,
                "latest": cur,
                "has_update": false,
                "checked_at": now,
                "status": "offline",
                "cached": false,
                "error": "invalid release metadata",
            });
        };
        let tag = doc
            .get("tag_name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if tag.is_empty() {
            return json!({
                "success": true,
                "running": true,
                "current": cur,
                "latest": cur,
                "has_update": false,
                "checked_at": now,
                "status": "offline",
                "cached": false,
                "error": "invalid release metadata",
            });
        }

        let latest = tag.trim_start_matches(['v', 'V']).to_string();
        let want_tar = format!("zora-{latest}.tar.gz");
        let want_sha = format!("zora-{latest}.tar.gz.sha256");
        let mut tarball_url = String::new();
        let mut sha_url = String::new();
        if let Some(assets) = doc.get("assets").and_then(|v| v.as_array()) {
            for a in assets {
                let Some(name) = a.get("name").and_then(|v| v.as_str()) else {
                    continue;
                };
                let Some(dl) = a.get("browser_download_url").and_then(|v| v.as_str()) else {
                    continue;
                };
                if name == want_tar {
                    tarball_url = dl.to_string();
                } else if name == want_sha {
                    sha_url = dl.to_string();
                }
            }
        }
        let has_update = compare_semver(&cur, &latest) == Ordering::Less
            && !tarball_url.is_empty()
            && !sha_url.is_empty();
        let status = if has_update {
            "update_available"
        } else {
            "up_to_date"
        };
        let published_at = doc
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let html_url = doc.get("html_url").and_then(|v| v.as_str()).unwrap_or("");
        let compare_url = if has_update {
            build_compare_url(&cur, &latest)
        } else {
            String::new()
        };
        let latest_body_raw = doc.get("body").and_then(|v| v.as_str()).unwrap_or("");
        let (body_text, release_count, notes_truncated, cached_notes_for) = if has_update {
            if let Some((combined, cnt, trunc)) = fetch_releases_between_notes(&cur, &latest).await
            {
                (combined, cnt, trunc, Some(cur.clone()))
            } else {
                let trunc = latest_body_raw.len() > RELEASE_NOTES_MAX_BYTES;
                (
                    utf8_trunc(latest_body_raw, RELEASE_NOTES_MAX_BYTES).to_string(),
                    1,
                    trunc,
                    None,
                )
            }
        } else {
            let trunc = latest_body_raw.len() > RELEASE_NOTES_MAX_BYTES;
            (
                utf8_trunc(latest_body_raw, RELEASE_NOTES_MAX_BYTES).to_string(),
                1,
                trunc,
                None,
            )
        };

        let mut res_obj = serde_json::Map::new();
        res_obj.insert("success".to_string(), Value::Bool(true));
        res_obj.insert("running".to_string(), Value::Bool(true));
        res_obj.insert("current".to_string(), Value::String(cur));
        res_obj.insert("latest".to_string(), Value::String(latest));
        res_obj.insert("tag_name".to_string(), Value::String(tag.to_string()));
        res_obj.insert("has_update".to_string(), Value::Bool(has_update));
        res_obj.insert("checked_at".to_string(), Value::from(now));
        res_obj.insert("status".to_string(), Value::String(status.to_string()));
        res_obj.insert("cached".to_string(), Value::Bool(false));
        res_obj.insert(
            "published_at".to_string(),
            Value::String(published_at.to_string()),
        );
        res_obj.insert("html_url".to_string(), Value::String(html_url.to_string()));
        if !compare_url.is_empty() {
            res_obj.insert("compare_url".to_string(), Value::String(compare_url));
        }
        res_obj.insert("body".to_string(), Value::String(body_text));
        res_obj.insert("release_count".to_string(), Value::from(release_count));
        res_obj.insert("notes_truncated".to_string(), Value::Bool(notes_truncated));
        if let Some(nf) = cached_notes_for {
            res_obj.insert("cached_notes_for".to_string(), Value::String(nf));
        }
        res_obj.insert("tarball_url".to_string(), Value::String(tarball_url));
        res_obj.insert("sha_url".to_string(), Value::String(sha_url));
        let res = Value::Object(res_obj);
        if let Ok(mut guard) = self.update_cache.lock() {
            *guard = Some((Instant::now(), res.clone()));
        }
        res
    }

    // -------------------------------------------------------------------------
    // 14. updatestatus
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_updatestatus(&self) -> Value {
        let cur = self.current_version();
        if let Some(doc) = self.cache.load(&self.tmp_path("zora-update-status.json")) {
            if let Some(mut map) = doc.as_object().cloned() {
                map.insert("success".to_string(), Value::Bool(true));
                map.insert("running".to_string(), Value::Bool(true));
                map.insert("current".to_string(), Value::String(cur));
                return Value::Object(map);
            }
        }
        json!({
            "success": true,
            "running": true,
            "state": "idle",
            "progress": 0,
            "current": cur,
        })
    }

    // -------------------------------------------------------------------------
    // 15. wallpaperget
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_wallpaperget(&self) -> Value {
        self.build_wallpaperget(
            Path::new("/www/luci-static/zora/bing-daily.jpg"),
            Path::new("/www/luci-static/zora/custom-wallpaper.jpg"),
        )
    }

    pub(crate) fn build_wallpaperget(&self, bing_img: &Path, custom_img: &Path) -> Value {
        let meta_doc = self
            .cache
            .load(&self.tmp_path("zora-bing.json"))
            .filter(|v| v.is_object())
            .or_else(|| {
                self.cache
                    .load(&self.state_path("bing.json"))
                    .filter(|v| v.is_object())
            });
        let meta = meta_doc.as_deref();

        let ready = stat_file_size(bing_img).map(|sz| sz > 0).unwrap_or(false);
        let sd = meta
            .and_then(|m| m.get("startdate"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let title = meta
            .and_then(|m| m.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let copyright = meta
            .and_then(|m| m.get("copyright"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let ts = val_u64(meta.and_then(|m| m.get("ts")));

        let cstat = fs::metadata(custom_img).ok().filter(|m| m.is_file());
        let custom_size_raw = cstat.as_ref().map(|m| m.len()).unwrap_or(0);
        let custom_ready = custom_size_raw > 100;
        let custom_ts = if custom_ready {
            cstat
                .as_ref()
                .and_then(|m| u64::try_from(m.mtime()).ok())
                .filter(|&t| t > 0)
                .unwrap_or(1)
        } else {
            0
        };

        let url = if ready {
            format!(
                "/luci-static/zora/bing-daily.jpg?d={}",
                if sd.is_empty() { "1" } else { sd }
            )
        } else {
            String::new()
        };
        let custom_url = if custom_ready {
            format!("/luci-static/zora/custom-wallpaper.jpg?t={custom_ts}")
        } else {
            String::new()
        };

        json!({
            "success": true,
            "running": true,
            "ready": ready,
            "url": url,
            "title": title,
            "copyright": copyright,
            "startdate": sd,
            "ts": ts,
            "custom_ready": custom_ready,
            "custom_url": custom_url,
            "custom_size": if custom_ready { custom_size_raw } else { 0 },
        })
    }
}

// =============================================================================
// Offline Unit Tests (All 15 M2 System Read-Only RPCs)
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::collections::BTreeMap;
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = TEST_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-sys-test-{tag}-{}-{n}",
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

    fn snapshot_tree(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut out = BTreeMap::new();
        fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
            let Ok(rd) = fs::read_dir(cur) else { return };
            for ent in rd.flatten() {
                let p = ent.path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else if p.is_file() {
                    let rel = p.strip_prefix(base).unwrap().to_path_buf();
                    let data = fs::read(&p).unwrap_or_default();
                    out.insert(rel, data);
                }
            }
        }
        walk(dir, dir, &mut out);
        out
    }

    async fn build_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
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
            read_only: false,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    #[tokio::test]
    async fn test_rpc_storagestatus_no_double_count_and_legacy() {
        let td = TestDir::new("storage");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        let appstats_json = r#"{"proxy":{"HK":100,"US":200},"node":{"n1":100},"ph":{"a.com":{"b":50}},"pdays":{"2026-12-27":{"g":{"HK":100}}}}"#;
        fs::write(state_dir.join("appstats.json"), appstats_json).unwrap();
        fs::write(state_dir.join("traffic_history.json"), r#"{"days":{}}"#).unwrap();
        fs::write(tmp_dir.join("zora-events.log"), "{\"ts\":1}\n").unwrap();
        fs::write(state_dir.join("fakeip.json"), "{}").unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        let res = d.rpc_storagestatus();
        assert_eq!(res["success"], true);
        assert_eq!(res["ok"], true);
        assert_eq!(res["running"], true);

        let db_bytes = crate::history_db::db_total_bytes(&state_dir.join(crate::history_db::HISTORY_DB_FILE));
        let logs_bytes = res["logs_db_bytes"].as_u64().unwrap();
        let expected_flash = appstats_json.len() as u64 + 11 + 2 + db_bytes + logs_bytes; // appstats + traffic_history + fakeip + history.db + logs.db
        assert_eq!(res["flash_total_bytes"].as_u64().unwrap(), expected_flash);
        assert_eq!(res["tmpfs_total_bytes"].as_u64().unwrap(), 9);

        let items = res["items"].as_array().unwrap();
        let pl = items.iter().find(|i| i["id"] == "proxyledger").unwrap();
        assert_eq!(pl["counts"]["groups"], 2);
        assert_eq!(pl["counts"]["nodes"], 1);
        assert_eq!(pl["counts"]["hosts"], 1);
        assert_eq!(pl["counts"]["days"], 1);
        assert!(pl["bytes"].as_u64().unwrap() > 0);
        assert!(items.iter().any(|i| i["id"] == "legacy"));
        assert!(items
            .iter()
            .find(|i| i["id"] == "wan_pulse")
            .unwrap()
            .get("retention_days")
            .is_some());
    }

    #[tokio::test]
    async fn test_rpc_storagestatus_ringlog_items_and_policy() {
        let td = TestDir::new("storage_ringlog");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        fs::write(
            state_dir.join("storage_policy.json"),
            r#"{"dns_log_max_rows":1200,"flow_log_max_rows":3500}"#,
        )
        .unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        {
            let mut g = d.dns_log.lock().unwrap();
            for i in 0..2u64 {
                g.push(crate::ringlog::DnsLogEntry {
                    ts: 1_700_000_000 + i,
                    client_ip: "192.168.1.2".to_string(),
                    client_name: "phone".to_string(),
                    domain: format!("q{i}.example.com"),
                    qtype: "A".to_string(),
                    status: "allowed".to_string(),
                    rcode: 0,
                    answers: vec!["1.1.1.1".to_string()],
                    source: "ebpf".to_string(),
                });
            }
            assert!(g.flush_tmp_if_due(1_700_000_100, 0, true, false));
            assert!(g.checkpoint_flash_if_due(1_700_000_100, 0, true, false));
        }
        {
            let mut g = d.flow_log.lock().unwrap();
            for i in 0..3u64 {
                g.push(crate::ringlog::FlowLogEntry {
                    ts: 1_700_000_000 + i,
                    start_ts: 1_700_000_000 + i,
                    client_ip: "192.168.1.2".to_string(),
                    client_name: "phone".to_string(),
                    domain: format!("f{i}.example.com"),
                    dst_ip: "8.8.8.8".to_string(),
                    dst_port: 443,
                    proto: "tcp".to_string(),
                    app: "Web".to_string(),
                    outbound: "DIRECT".to_string(),
                    node: String::new(),
                    mode: "direct".to_string(),
                    up: 10,
                    dn: 20,
                    bytes: 30,
                });
            }
            assert!(g.flush_tmp_if_due(1_700_000_100, 0, true, false));
            assert!(g.checkpoint_flash_if_due(1_700_000_100, 0, true, false));
        }

        let dns_flash_sz = fs::metadata(state_dir.join("dns-log.jsonl")).unwrap().len();
        let dns_tmp_sz = fs::metadata(tmp_dir.join("zora-dns-log.jsonl")).unwrap().len();
        let flow_flash_sz = fs::metadata(state_dir.join("flow-log.jsonl")).unwrap().len();
        let flow_tmp_sz = fs::metadata(tmp_dir.join("zora-flow-log.jsonl")).unwrap().len();
        assert!(dns_flash_sz > 0 && dns_tmp_sz > 0 && flow_flash_sz > 0 && flow_tmp_sz > 0);

        let res = d.rpc_storagestatus();
        assert_eq!(res["success"], true);
        assert_eq!(res["policy"]["dns_log_max_rows"], 1200);
        assert_eq!(res["policy"]["flow_log_max_rows"], 3500);
        let db_bytes = crate::history_db::db_total_bytes(&state_dir.join(crate::history_db::HISTORY_DB_FILE));
        let logs_bytes = res["logs_db_bytes"].as_u64().unwrap();
        assert_eq!(
            res["flash_total_bytes"].as_u64().unwrap(),
            dns_flash_sz + flow_flash_sz + db_bytes + logs_bytes
        );
        assert_eq!(
            res["tmpfs_total_bytes"].as_u64().unwrap(),
            dns_tmp_sz + flow_tmp_sz
        );

        let items = res["items"].as_array().unwrap();
        let dns_item = items.iter().find(|i| i["id"] == "dns_log").unwrap();
        assert_eq!(dns_item["location"], "flash+tmpfs");
        assert_eq!(dns_item["flash_bytes"], dns_flash_sz);
        assert_eq!(dns_item["tmpfs_bytes"], dns_tmp_sz);
        assert_eq!(dns_item["bytes"], dns_flash_sz + dns_tmp_sz);
        assert_eq!(dns_item["rows"], 2);
        assert_eq!(dns_item["max_rows"], 1200);
        assert_eq!(dns_item["cleanable"], true);

        let flow_item = items.iter().find(|i| i["id"] == "flow_log").unwrap();
        assert_eq!(flow_item["location"], "flash+tmpfs");
        assert_eq!(flow_item["flash_bytes"], flow_flash_sz);
        assert_eq!(flow_item["tmpfs_bytes"], flow_tmp_sz);
        assert_eq!(flow_item["bytes"], flow_flash_sz + flow_tmp_sz);
        assert_eq!(flow_item["rows"], 3);
        assert_eq!(flow_item["max_rows"], 3500);
        assert_eq!(flow_item["cleanable"], true);

        let ts1m = res.get("timeslice_1m").unwrap();
        assert_eq!(ts1m["frames"], 0);
        assert!(ts1m["oldest_ts"].is_null());
        assert_eq!(ts1m["hours"], res["policy"]["timeslice_1m_hours"]);
        assert_eq!(ts1m["max_flows"], res["policy"]["timeslice_1m_max_flows"]);
        assert_eq!(ts1m["bucket_sec"], 60);
        assert_eq!(ts1m["snapshot_2s_minutes"], 5);
        assert_eq!(ts1m["snapshot_2s_frames"], 0);
        assert!(ts1m["est_ram_kb"].is_u64());
        assert_eq!(ts1m["archive_days"], 0);
        assert_eq!(ts1m["archive_files"], 0);
        assert_eq!(ts1m["archive_bytes"], 0);
        assert!(ts1m["archive_oldest_ts"].is_null());

        let arch_item = items
            .iter()
            .find(|i| i["id"] == "timeslice_archive")
            .unwrap();
        assert_eq!(arch_item["bytes"], 0);
        assert_eq!(arch_item["files"], 0);
        assert!(arch_item["oldest_ts"].is_null());
        assert_eq!(arch_item["days"], 0);
        assert_eq!(arch_item["cleanable"], true);
    }

    #[tokio::test]
    async fn test_rpc_evloglist_merges_dedups_and_filters() {
        let td = TestDir::new("evlog");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        fs::write(tmp_dir.join("zora-debug.flag"), "1\n").unwrap();
        fs::write(
            tmp_dir.join("zora-events.log"),
            concat!(
                "{\"ts\":1700000100,\"level\":\"error\",\"source\":\"daemon\",\"event\":\"honk_down\",\"msg\":\"honk crashed\"}\n",
                "{\"ts\":1700000200,\"level\":\"warn\",\"source\":\"auth\",\"event\":\"ssh_failure\",\"msg\":\"root@1.2.3.4 bad pass\",\"meta\":{\"ip\":\"1.2.3.4\"}}\n"
            ),
        )
        .unwrap();
        // Exact duplicate of the auth line above -> must be deduplicated!
        fs::write(
            state_dir.join("login.log"),
            "1700000200|ssh|failure|1.2.3.4|root|bad pass\n1700000300|luci|success|192.168.1.2|admin|ok\n",
        )
        .unwrap();
        fs::write(
            state_dir.join("block-audit.log"),
            "2026-12-27 10:00:00\tblock\taa:bb:cc:dd:ee:01\t192.168.1.9\tmanual\n",
        )
        .unwrap();
        fs::write(
            state_dir.join("autodirect.log"),
            "[2026-12-27 11:00:00] WARN probe timeout for example.com\n",
        )
        .unwrap();
        fs::write(
            tmp_dir.join("zora-update.log"),
            "[2026-12-27 12:00:00] upgrade completed\n",
        )
        .unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        let res = d.rpc_evloglist(&json!({"limit": "2"}));
        assert_eq!(res["ok"], true);
        assert_eq!(res["debug"], true);
        assert_eq!(res["total"], 6);
        assert_eq!(res["truncated"], true);
        assert_eq!(res["entries"].as_array().unwrap().len(), 2);
        assert_eq!(res["counts"]["all"], 6);
        assert_eq!(res["counts"]["error"], 1);
        assert_eq!(res["counts"]["warn"], 2);
        assert_eq!(res["sources"]["auth"], 2);

        let only_auth = d.rpc_evloglist(&json!({"source": "auth", "q": "bad pass"}));
        assert_eq!(only_auth["total"], 1);
        assert_eq!(only_auth["truncated"], false);
        assert_eq!(only_auth["entries"][0]["event"], "ssh_failure");
    }

    #[tokio::test]
    async fn test_rpc_prefs_features_customicons_iconsearch() {
        let td = TestDir::new("prefs-feat");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        fs::write(state_dir.join("ui_prefs.json"), r#"{"lang":"zh","poll_sec":5}"#).unwrap();
        fs::write(
            state_dir.join("custom_icons.json"),
            r##"{"ext-nas":{"label":"NAS","bg":"#112233"}}"##,
        )
        .unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;

        let prefs = d.rpc_prefsget();
        assert_eq!(prefs["success"], true);
        assert_eq!(prefs["prefs"]["lang"], "zh");
        assert_eq!(prefs["prefs"]["updated_at"], 0);

        // Fresh install without markers -> implicit light profile
        let feat_light = d.rpc_featuresget();
        assert_eq!(feat_light["profile"], "light");
        assert_eq!(feat_light["features"]["implicit"], true);
        assert_eq!(feat_light["features"]["recommended_full"], true);
        assert_eq!(feat_light["presets"]["light"]["adblock"], false);
        assert_eq!(feat_light["presets"]["full"]["adblock"], true);

        // Existing marker -> implicit full profile
        fs::write(state_dir.join("apps.json"), "{}").unwrap();
        let feat_full = d.rpc_featuresget();
        assert_eq!(feat_full["profile"], "full");
        assert_eq!(feat_full["features"]["adblock"], true);

        let icons = d.rpc_customiconsget();
        assert_eq!(icons["icons"]["ext-nas"]["label"], "NAS");

        // iconsearch with empty / sanitized-empty query stays offline and returns empty list
        let empty_search = d.rpc_iconsearch(&json!({"q": "!!!@@@"})).await;
        assert_eq!(empty_search["success"], true);
        assert_eq!(empty_search["icons"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn test_rpc_notifyget_and_exportconfig_redaction_and_truncation() {
        let td = TestDir::new("notify-export");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        fs::write(
            state_dir.join("notify.json"),
            r#"{
                "channels": [
                    {"id": 1, "type": "telegram", "name": "TG", "token": "123456:SECRET_BOT_TOKEN", "chat": "999", "enabled": true},
                    {"id": 2, "type": "bark", "name": "Bark", "url": "https://api.day.app/MySuperSecretKey/push", "enabled": true},
                    {"id": 3, "type": "webhook", "name": "Hook", "url": "https://hooks.example.com/v1/secret?api_key=xyz", "enabled": false}
                ],
                "events": {"expire": true}
            }"#,
        )
        .unwrap();
        fs::write(state_dir.join("names.json"), r#"{"aa:bb:cc:dd:ee:01":"Router"}"#).unwrap();
        fs::write(state_dir.join("ui_prefs.json"), r#"{"lang":"zh"}"#).unwrap();
        fs::write(state_dir.join("storage_policy.json"), r#"{"tier":"balanced"}"#).unwrap();
        fs::write(state_dir.join("app_quotas.json"), r#"{"seq":1,"app_groups":[],"rules":[]}"#).unwrap();
        fs::write(state_dir.join("app_ips.json"), r#"{"demo":["1.2.3.4"]}"#).unwrap();
        // Oversized domains.json (> 256 KiB) must be omitted without loading DOM!
        let big_domains = format!("{{\"names\":{{\"{}\":1}}}}", "a".repeat(270 * 1024));
        fs::write(state_dir.join("domains.json"), big_domains).unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;

        let ntf = d.rpc_notifyget();
        assert_eq!(ntf["success"], true);
        let ev_names = ntf["event_names"].as_array().unwrap();
        assert_eq!(ev_names.len(), 12);
        assert!(ev_names.iter().any(|v| v == "app_quota"), "notifyget must expose app_quota");
        assert!(ntf["events"].get("app_quota").is_some());
        assert_eq!(ntf["events"]["expire"], true);
        assert_eq!(ntf["events"]["auto_block"], true);
        assert_eq!(ntf["channels"][0]["token"], "***");
        assert_eq!(ntf["channels"][0]["has_token"], true);
        assert_eq!(ntf["channels"][1]["url"], "https://api.day.app/***");
        assert_eq!(
            ntf["channels"][2]["url"],
            "https://hooks.example.com/v1/***?***"
        );

        let exp = d.rpc_exportconfig();
        assert_eq!(exp["success"], true);
        assert_eq!(exp["version"], 1);
        assert_eq!(exp["truncated"], true);
        assert_eq!(exp["omitted_large_keys"], json!(["domains"]));
        assert!(exp["data"].get("domains").is_none());
        assert!(exp["data"].get("app_ips").is_none(), "runtime app_ips cache must not bloat config backup");
        assert_eq!(exp["data"]["app_quotas"]["seq"], 1);
        assert_eq!(exp["data"]["names"]["aa:bb:cc:dd:ee:01"], "Router");
        assert_eq!(exp["data"]["ui_prefs"]["lang"], "zh");
        assert_eq!(exp["data"]["storage_policy"]["tier"], "balanced");
        // Verify notify secrets are also redacted inside exportconfig!
        assert_eq!(exp["data"]["notify"]["channels"][0]["token"], "***");
        assert_eq!(
            exp["data"]["notify"]["channels"][1]["url"],
            "https://api.day.app/***"
        );
        let serialized = serde_json::to_string(&exp).unwrap();
        assert!(!serialized.contains("SECRET_BOT_TOKEN"));
        assert!(!serialized.contains("MySuperSecretKey"));
        assert!(serialized.len() < UBUS_MAX_MSGLEN);
    }

    #[tokio::test]
    async fn test_rpc_alertcfgget_and_dailyreportpreview() {
        let td = TestDir::new("report");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        fs::write(
            state_dir.join("alert_cfg.json"),
            r#"{"report_hour":9,"report_top":5,"ct_pct":85}"#,
        )
        .unwrap();
        fs::write(
            state_dir.join("alert_state.json"),
            r#"{"last_report_day":"2026-12-27"}"#,
        )
        .unwrap();
        fs::write(
            state_dir.join("names.json"),
            r#"{"aa:bb:cc:dd:ee:01":"MacBook"}"#,
        )
        .unwrap();
        fs::write(
            state_dir.join("known_devices.json"),
            r#"{"aa:bb:cc:dd:ee:01":{"ip":"192.168.1.10","host":"mbp"}}"#,
        )
        .unwrap();

        let yday = format_local_day(now_unix_secs() as i64 - 86400);
        let hist_json = json!({
            "days": {
                yday.clone(): {
                    "du": 1024 * 1024,
                    "dd": 4 * 1024 * 1024,
                    "pu": 512 * 1024,
                    "pd": 2 * 1024 * 1024,
                    "wrx": 6 * 1024 * 1024,
                    "wtx": 1536 * 1024,
                    "dev": {
                        "192.168.1.10": [1024 * 1024, 4 * 1024 * 1024, 512 * 1024, 2 * 1024 * 1024]
                    }
                }
            }
        });
        fs::write(
            tmp_dir.join("zora-traffic-hist.json"),
            serde_json::to_string(&hist_json).unwrap(),
        )
        .unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;

        let acfg = d.rpc_alertcfgget();
        assert_eq!(acfg["success"], true);
        assert_eq!(acfg["config"]["report_hour"], 9);
        assert_eq!(acfg["config"]["report_top"], 5);
        assert_eq!(acfg["config"]["ct_pct"], 85);
        assert_eq!(acfg["config"]["mem_avail_mb"], 200);
        assert_eq!(acfg["last_report_day"], "2026-12-27");

        // Invalid report_opts returns error cleanly
        let bad = d
            .rpc_dailyreportpreview(&json!({"report_opts": "{not-json"}))
            .await;
        assert_eq!(bad["success"], false);
        assert_eq!(bad["error"], "invalid report_opts");

        // Valid preview with override
        let rep = d
            .rpc_dailyreportpreview(&json!({
                "report_opts": "{\"report_format\":\"detailed\",\"report_sections\":{\"health\":false,\"apps\":true}}"
            }))
            .await;
        assert_eq!(rep["success"], true);
        assert_eq!(rep["day"], yday);
        assert_eq!(rep["preview"], false);
        assert_eq!(rep["sent"], 0);
        assert!(rep["title"].as_str().unwrap().contains(&yday));
        assert!(rep["body"].as_str().unwrap().contains("MacBook"));
        assert_eq!(rep["meta"]["format"], "detailed");
    }

    #[tokio::test]
    async fn test_rpc_adguardstatus_strictly_readonly_streaming() {
        let td = TestDir::new("adguard");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        let uci_dir = tmp_dir.join("uci");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&uci_dir).unwrap();

        let sf_path = state_dir.join("domainblock.servers");
        fs::write(
            uci_dir.join("dhcp"),
            format!(
                "config dnsmasq\n\tlist server '127.0.0.1#5399'\n\toption serversfile '{}'\n\toption logqueries '1'\n",
                sf_path.display()
            ),
        )
        .unwrap();
        fs::write(
            state_dir.join("domains.json"),
            r#"{
                "enabled": true,
                "paused_until": 0,
                "allow": {"ok.ads.example.com": {"since": 1}},
                "names": {
                    "ads.example.com": {"source": "manual"},
                    "track.example.net": "feed_1",
                    "banner.test.org": {"source": "feed", "feed": "feed_1"}
                }
            }"#,
        )
        .unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        let before = snapshot_tree(&state_dir);
        let res = d.rpc_adguardstatus();
        let after = snapshot_tree(&state_dir);

        // STRICT M2 READ-ONLY: must NOT create domains.meta.json!
        assert_eq!(before, after);
        assert!(!state_dir.join("domains.meta.json").exists());

        assert_eq!(res["success"], true);
        assert_eq!(res["active"], true);
        assert_eq!(res["count"], 3);
        assert_eq!(res["manual_count"], 1);
        assert_eq!(res["feed_count"], 2);
        assert_eq!(res["allow_count"], 1);
        assert_eq!(res["log_enabled"], true);
        assert_eq!(res["topology"]["mode"], "honk_behind_dnsmasq");
        assert_eq!(res["topology"]["serversfile_registered"], true);
        assert_eq!(res["topology"]["rule_mode"], "suffix");
    }

    #[tokio::test]
    async fn test_stun_parser_and_in_memory_cache() {
        let txid = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

        // 1. Synthetic RFC 5389 XOR-MAPPED-ADDRESS (203.0.113.42:54321)
        let mut xor_pkt = Vec::new();
        xor_pkt.extend_from_slice(&0x0101u16.to_be_bytes()); // Binding Success
        xor_pkt.extend_from_slice(&12u16.to_be_bytes()); // len = 12
        xor_pkt.extend_from_slice(&STUN_MAGIC_BYTES);
        xor_pkt.extend_from_slice(&txid);
        xor_pkt.extend_from_slice(&0x0020u16.to_be_bytes()); // XOR-MAPPED-ADDRESS
        xor_pkt.extend_from_slice(&8u16.to_be_bytes());
        xor_pkt.push(0x00);
        xor_pkt.push(0x01); // IPv4
        xor_pkt.extend_from_slice(&(54321u16 ^ 0x2112).to_be_bytes());
        xor_pkt.extend_from_slice(&[
            203 ^ STUN_MAGIC_BYTES[0],
            STUN_MAGIC_BYTES[1],
            113 ^ STUN_MAGIC_BYTES[2],
            42 ^ STUN_MAGIC_BYTES[3],
        ]);
        assert_eq!(
            parse_stun_binding_response(&xor_pkt, &txid),
            Some((Ipv4Addr::new(203, 0, 113, 42), 54321))
        );

        // Wrong txid rejected
        let bad_txid = [9u8; 12];
        assert_eq!(parse_stun_binding_response(&xor_pkt, &bad_txid), None);

        // 2. Synthetic MAPPED-ADDRESS (198.51.100.7:12345)
        let mut map_pkt = Vec::new();
        map_pkt.extend_from_slice(&0x0101u16.to_be_bytes());
        map_pkt.extend_from_slice(&12u16.to_be_bytes());
        map_pkt.extend_from_slice(&STUN_MAGIC_BYTES);
        map_pkt.extend_from_slice(&txid);
        map_pkt.extend_from_slice(&0x0001u16.to_be_bytes()); // MAPPED-ADDRESS
        map_pkt.extend_from_slice(&8u16.to_be_bytes());
        map_pkt.push(0x00);
        map_pkt.push(0x01);
        map_pkt.extend_from_slice(&12345u16.to_be_bytes());
        map_pkt.extend_from_slice(&[198, 51, 100, 7]);
        assert_eq!(
            parse_stun_binding_response(&map_pkt, &txid),
            Some((Ipv4Addr::new(198, 51, 100, 7), 12345))
        );

        // 3. Verify in-memory stun_cache returns cached Value with zero disk writes
        let td = TestDir::new("stun-cache");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();
        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        {
            let mut g = d.stun_cache.lock().unwrap();
            *g = Some((
                Instant::now(),
                json!({"success": true, "ok": true, "fullcone": true, "verdict": "EIM / Fullcone consistent"}),
            ));
        }
        let res = d.rpc_stuncheck().await;
        assert_eq!(res["fullcone"], true);
        assert!(!tmp_dir.join("zora-stun-cache.json").exists());
    }

    #[tokio::test]
    async fn test_load_configured_stun_servers() {
        let td = TestDir::new("stun-config");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();
        let d = build_dispatcher(&state_dir, &tmp_dir).await;

        let defaults: Vec<(String, u16, String)> = STUN_SERVERS
            .iter()
            .map(|&(h, p, r)| (h.to_string(), p, r.to_string()))
            .collect();

        // 1. Unset ui_prefs.json returns the 6 built-in STUN_SERVERS
        assert_eq!(d.load_configured_stun_servers(), defaults);

        // 2. Respects custom enabled/disabled entries (and skips invalid entries)
        let prefs_path = state_dir.join("ui_prefs.json");
        fs::write(
            &prefs_path,
            serde_json::to_string(&json!({
                "stun_servers": [
                    {"host": "stun.custom-cn.example", "port": 3478, "region": "cn", "enabled": true},
                    {"host": "stun.disabled.example", "port": 3478, "region": "INTL", "enabled": false},
                    {"host": "stun.default-en.example", "port": "19302", "region": "INTL"},
                    {"host": "..bad..", "port": 3478, "region": "CN", "enabled": true}
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        d.invalidate_path(&prefs_path);
        assert_eq!(
            d.load_configured_stun_servers(),
            vec![
                ("stun.custom-cn.example".to_string(), 3478, "CN".to_string()),
                ("stun.default-en.example".to_string(), 19302, "INTL".to_string()),
            ]
        );

        // 3. Falls back to defaults when all configured servers are disabled
        fs::write(
            &prefs_path,
            serde_json::to_string(&json!({
                "stun_servers": [
                    {"host": "stun.one.example", "port": 3478, "region": "CN", "enabled": false},
                    {"host": "stun.two.example", "port": 3478, "region": "INTL", "enabled": false}
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        d.invalidate_path(&prefs_path);
        assert_eq!(d.load_configured_stun_servers(), defaults);
    }

    #[tokio::test]
    async fn test_rpc_updatecheck_semver_cache_and_updatestatus_wallpaperget() {
        assert_eq!(compare_semver("3.10.1", "v3.10.2"), Ordering::Less);
        assert_eq!(compare_semver("v3.10.1", "3.10.1"), Ordering::Equal);
        assert_eq!(compare_semver("4.0.0", "3.10.9"), Ordering::Greater);

        let td = TestDir::new("upd-wp");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        let www_dir = td.path().join("www");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();
        fs::create_dir_all(&www_dir).unwrap();

        fs::write(state_dir.join("version"), "3.10.1\n").unwrap();
        let d = build_dispatcher(&state_dir, &tmp_dir).await;

        // Seed in-memory update_cache and verify cache hit + zero disk write
        {
            let mut g = d.update_cache.lock().unwrap();
            *g = Some((
                Instant::now(),
                json!({
                    "success": true,
                    "running": true,
                    "current": "3.10.0",
                    "latest": "3.11.0",
                    "tag_name": "v3.11.0",
                    "has_update": true,
                    "checked_at": 1700000000,
                    "status": "update_available",
                    "cached": false,
                    "tarball_url": "https://example.com/zora-3.11.0.tar.gz",
                    "sha_url": "https://example.com/zora-3.11.0.tar.gz.sha256"
                }),
            ));
        }
        let chk = d.rpc_updatecheck(&json!({})).await;
        assert_eq!(chk["success"], true);
        assert_eq!(chk["cached"], true);
        assert_eq!(chk["current"], "3.10.1");
        assert_eq!(chk["has_update"], true);
        assert_eq!(chk["status"], "update_available");
        assert!(!tmp_dir.join("zora-update-check.json").exists());

        // updatestatus default idle -> then custom progress
        let st_idle = d.rpc_updatestatus();
        assert_eq!(st_idle["state"], "idle");
        assert_eq!(st_idle["progress"], 0);
        assert_eq!(st_idle["current"], "3.10.1");

        fs::write(
            tmp_dir.join("zora-update-status.json"),
            r#"{"state":"downloading","progress":45,"target":"3.11.0"}"#,
        )
        .unwrap();
        let st_dl = d.rpc_updatestatus();
        assert_eq!(st_dl["state"], "downloading");
        assert_eq!(st_dl["progress"], 45);
        assert_eq!(st_dl["current"], "3.10.1");

        // wallpaperget
        fs::write(
            tmp_dir.join("zora-bing.json"),
            r#"{"title":"Alps","copyright":"Bing","startdate":"20261228","ts":1700000000}"#,
        )
        .unwrap();
        let bing_img = www_dir.join("bing-daily.jpg");
        let custom_img = www_dir.join("custom-wallpaper.jpg");
        fs::write(&bing_img, vec![0xFFu8, 0xD8, 0xFF, 0xE0]).unwrap();
        fs::write(&custom_img, vec![0xABu8; 256]).unwrap();

        let wp = d.build_wallpaperget(&bing_img, &custom_img);
        assert_eq!(wp["success"], true);
        assert_eq!(wp["ready"], true);
        assert_eq!(wp["url"], "/luci-static/zora/bing-daily.jpg?d=20261228");
        assert_eq!(wp["title"], "Alps");
        assert_eq!(wp["custom_ready"], true);
        assert_eq!(wp["custom_size"], 256);
        assert!(wp["custom_url"]
            .as_str()
            .unwrap()
            .starts_with("/luci-static/zora/custom-wallpaper.jpg?t="));

        // Direct rpc_wallpaperget() smoke test (default router paths, strictly read-only)
        let wp_default = d.rpc_wallpaperget();
        assert_eq!(wp_default["success"], true);
        assert_eq!(wp_default["running"], true);
        assert_eq!(wp_default["title"], "Alps");
    }

    #[test]
    fn test_rpc_updatecheck_redirect_fallback() {
        let now = 1700000123u64;

        // 1. Update available from uppercase repo redirect
        let res = parse_release_redirect_response(
            "4.1.3",
            now,
            "302 https://github.com/rheatin/Zora/releases/tag/v4.2.0",
        )
        .expect("should parse valid redirect");
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["current"], "4.1.3");
        assert_eq!(res["latest"], "4.2.0");
        assert_eq!(res["tag_name"], "v4.2.0");
        assert_eq!(res["has_update"], true);
        assert_eq!(res["checked_at"], now);
        assert_eq!(res["status"], "update_available");
        assert_eq!(res["cached"], false);
        assert_eq!(res["published_at"], "");
        assert_eq!(
            res["html_url"],
            "https://github.com/rheatin/Zora/releases/tag/v4.2.0"
        );
        assert_eq!(res["body"], "");
        assert_eq!(
            res["tarball_url"],
            "https://github.com/rheatin/Zora/releases/download/v4.2.0/zora-4.2.0.tar.gz"
        );
        assert_eq!(
            res["sha_url"],
            "https://github.com/rheatin/Zora/releases/download/v4.2.0/zora-4.2.0.tar.gz.sha256"
        );
        assert_eq!(res["source"], "redirect");
        assert_eq!(
            res["compare_url"],
            "https://github.com/rheatin/Zora/compare/v4.1.3...v4.2.0"
        );

        // 2. Up-to-date from lowercase repo redirect (and uppercase V + trailing slash/query/fragment)
        let up_to_date = parse_release_redirect_response(
            "4.2.0",
            now,
            "302 https://github.com/rheatin/zora/releases/tag/v4.2.0",
        )
        .expect("should parse lowercase repo redirect");
        assert_eq!(up_to_date["status"], "up_to_date");
        assert_eq!(up_to_date["has_update"], false);
        assert_eq!(up_to_date["latest"], "4.2.0");
        assert_eq!(up_to_date["source"], "redirect");

        let with_suffix = parse_release_redirect_response(
            "4.1.3",
            now,
            "302 https://github.com/rheatin/Zora/releases/tag/V4.2.0/?ref=latest#notes",
        )
        .expect("should ignore trailing slash/query/fragment");
        assert_eq!(with_suffix["latest"], "4.2.0");
        assert_eq!(with_suffix["has_update"], true);
        assert_eq!(with_suffix["status"], "update_available");

        // 3. No release published yet
        let no_rel = parse_release_redirect_response(
            "4.1.3",
            now,
            "302 https://github.com/rheatin/Zora/releases",
        )
        .expect("should parse no_release redirect");
        assert_eq!(no_rel["success"], true);
        assert_eq!(no_rel["running"], true);
        assert_eq!(no_rel["current"], "4.1.3");
        assert_eq!(no_rel["latest"], "4.1.3");
        assert_eq!(no_rel["status"], "no_release");
        assert_eq!(no_rel["has_update"], false);
        assert_eq!(no_rel["error"], "no release published yet");
        assert_eq!(no_rel["source"], "redirect");

        // 4. Offline / malformed redirect responses -> None
        assert!(parse_release_redirect_response("4.1.3", now, "000 ").is_none());
        assert!(parse_release_redirect_response("4.1.3", now, "").is_none());
        assert!(parse_release_redirect_response(
            "4.1.3",
            now,
            "302 https://github.com/rheatin/Zora/releases/tag/v4.2"
        )
        .is_none());
        assert!(parse_release_redirect_response(
            "4.1.3",
            now,
            "302 https://github.com/rheatin/Zora/releases/tag/v4.2.0-rc1"
        )
        .is_none());
        assert!(parse_release_redirect_response("4.1.3", now, "302 not-a-url").is_none());
    }

    #[test]
    fn test_extract_release_notes_from_github_html() {
        // 1. Nested markdown-heading div + inline tags + HTML entities
        let html = concat!(
            "<html><body><div data-class=\"markdown-body\">wrong</div>",
            "<div data-pjax=\"true\" class=\"markdown-body my-3\">",
            "<div class=\"markdown-heading\"><h3>Features</h3></div>",
            "<ul><li><strong>[zorad]</strong> <code>appstats</code> &amp; &quot;fast&quot; &#39;notes&#39;</li></ul>",
            "</div><div>trailing outside</div></body></html>"
        );
        assert_eq!(
            extract_release_notes_from_html(html),
            "### Features\n- **[zorad]** `appstats` & \"fast\" 'notes'"
        );

        // 2. Comments, multiple sections, consecutive bullets, paragraphs, <br/>, named & numeric entities
        let rich = concat!(
            "<DIV CLASS='release-notes markdown-body'>\n",
            "<!-- internal comment </div> -->\n",
            "<div class=\"markdown-heading\"><h2>\n  What&apos;s New\n</h2></div>\n",
            "<ul>\n",
            "<li><b>Core</b>: A &mdash; B &ndash; C &middot; D&nbsp;</li>\n",
            "<li>Unicode &#65; &#x27;ok&#x27; &lt;tag&gt;</li>\n",
            "</ul>\n",
            "<p>Line 1<br/>Line 2</p>\n",
            "<p>Second paragraph</p>\n",
            "</DIV>"
        );
        assert_eq!(
            extract_release_notes_from_html(rich),
            "### What's New\n- **Core**: A \u{2014} B \u{2013} C \u{00B7} D\n- Unicode A 'ok' <tag>\n\nLine 1\nLine 2\n\nSecond paragraph"
        );

        // 3. Missing markdown-body -> empty string
        assert_eq!(
            extract_release_notes_from_html("<html><body><div>no notes</div></body></html>"),
            ""
        );

        // 4. UTF-8 truncation at RELEASE_NOTES_MAX_BYTES never splits a multi-byte char
        let long_cjk = format!(
            "<div class=\"markdown-body\"><p>{}</p></div>",
            "更".repeat(22_000)
        );
        let trunc = extract_release_notes_from_html(&long_cjk);
        assert!((RELEASE_NOTES_MAX_BYTES - 3..=RELEASE_NOTES_MAX_BYTES).contains(&trunc.len()));

        // 5. URL validation blocks non-GitHub hosts, whitespace, and control chars
        assert!(is_valid_github_release_url(
            "https://github.com/rheatin/Zora/releases/tag/v4.2.0"
        ));
        assert!(!is_valid_github_release_url("http://github.com/rheatin/Zora"));
        assert!(!is_valid_github_release_url("https://evil.example/releases"));
        assert!(!is_valid_github_release_url(
            "https://github.com/rheatin/Zora --output /tmp/x"
        ));
        assert!(!is_valid_github_release_url(
            "https://github.com/rheatin/Zora\nfoo"
        ));
    }

    #[test]
    fn test_build_release_notes_between_and_compare_url() {
        let releases = vec![
            json!({ "tag_name": "v4.6.0", "draft": false, "prerelease": true, "body": "beta notes" }),
            json!({ "tag_name": "v4.5.2", "draft": true, "prerelease": false, "body": "draft notes" }),
            json!({ "tag_name": "v4.5.1", "draft": false, "prerelease": false, "body": "SI/IEC units" }),
            json!({ "tag_name": "v4.5.0", "draft": false, "prerelease": false, "body": "Pure Rust v4" }),
            json!({ "tag_name": "v4.4.0", "draft": false, "prerelease": false, "body": "old notes" }),
            json!({ "tag_name": "v4.5.0", "draft": false, "prerelease": false, "body": "duplicate" }),
        ];

        // Multi-version jump: includes v4.5.1 and v4.5.0, excludes v4.4.0, draft, prerelease, dup.
        let (notes, count, trunc) = build_release_notes_between("4.4.0", "4.5.1", &releases);
        assert_eq!(count, 2);
        assert!(!trunc);
        assert_eq!(
            notes,
            "## v4.5.1\n\nSI/IEC units\n\n---\n\n## v4.5.0\n\nPure Rust v4"
        );

        // Single-version jump: returns body directly without redundant header.
        let (single, scnt, strunc) = build_release_notes_between("4.5.0", "4.5.1", &releases);
        assert_eq!(scnt, 1);
        assert!(!strunc);
        assert_eq!(single, "SI/IEC units");

        // Truncation flag when combined notes exceed RELEASE_NOTES_MAX_BYTES.
        let huge = "x".repeat(RELEASE_NOTES_MAX_BYTES + 100);
        let huge_list = vec![
            json!({ "tag_name": "v4.5.1", "draft": false, "prerelease": false, "body": huge }),
        ];
        let (tnotes, tcnt, ttrunc) = build_release_notes_between("4.5.0", "4.5.1", &huge_list);
        assert_eq!(tcnt, 1);
        assert!(ttrunc);
        assert!(tnotes.len() <= RELEASE_NOTES_MAX_BYTES);

        assert_eq!(
            build_compare_url("4.4.0", "v4.5.1"),
            "https://github.com/rheatin/Zora/compare/v4.4.0...v4.5.1"
        );
        assert_eq!(build_compare_url("4.5.1", "4.5.1"), "");
        assert_eq!(fmt_bytes_short(1024u64.pow(4)), "1.0 TB");
        assert_eq!(fmt_bytes_short(1024u64.pow(5)), "1.0 PB");
        assert_eq!(fmt_bytes_short(1024u64.pow(6)), "1.0 EB");
    }

    #[tokio::test]
    async fn test_exportconfig_cumulative_budget_and_dailyreport_today_fallback() {
        let td = TestDir::new("budget-fallback");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        // Write five 200 KiB config files -> first 4 fit (800 KiB <= 900 KiB), 5th omitted!
        let pad = format!("{{\"k\":\"{}\"}}", "x".repeat(200 * 1024));
        for fname in [
            "blocked.json",
            "names.json",
            "schedule.json",
            "groups.json",
            "ports.json",
        ] {
            fs::write(state_dir.join(fname), &pad).unwrap();
        }

        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        let exp = d.rpc_exportconfig();
        assert_eq!(exp["success"], true);
        assert_eq!(exp["truncated"], true);
        let omitted = exp["omitted_large_keys"].as_array().unwrap();
        assert_eq!(omitted.len(), 1);
        assert_eq!(omitted[0], "ports");
        assert!(serde_json::to_string(&exp).unwrap().len() < UBUS_MAX_MSGLEN);

        // Daily report with empty history falls back cleanly to today preview
        let rep = d.rpc_dailyreportpreview(&json!({})).await;
        assert_eq!(rep["success"], true);
        assert_eq!(rep["preview"], true);
        assert_eq!(rep["sent"], 0);
        assert_eq!(rep["meta"]["total"], 0);
    }

    #[test]
    fn test_select_public_stun_v4_ssrf_guard() {
        let parse = |s: &str| s.parse::<SocketAddr>().unwrap();
        for forbidden in [
            "127.0.0.1:3478",
            "10.0.0.1:3478",
            "172.16.5.1:3478",
            "192.168.1.1:3478",
            "169.254.169.254:3478",
            "100.64.0.1:3478",
            "224.0.0.1:3478",
            "0.0.0.0:3478",
        ] {
            assert_eq!(
                select_public_stun_v4([parse(forbidden)]),
                Err("forbidden target ip"),
                "must reject private/special resolved IP {forbidden}"
            );
        }

        // IPv6-only or empty resolution reports "no ipv4 addr"
        assert_eq!(
            select_public_stun_v4([parse("[2001:db8::1]:3478")]),
            Err("no ipv4 addr")
        );
        assert_eq!(select_public_stun_v4(std::iter::empty()), Err("no ipv4 addr"));

        // Mixed private + public returns the public IPv4 target
        let pub_addr = parse("1.1.1.1:3478");
        assert_eq!(
            select_public_stun_v4([parse("127.0.0.1:3478"), parse("[::1]:3478"), pub_addr]),
            Ok(pub_addr)
        );
    }

    #[tokio::test]
    async fn test_rpc_storagestatus_prefers_jsonl_gz_and_tmpfs_login_log() {
        let td = TestDir::new("storage_gz");
        let state_dir = td.path().join("state");
        let tmp_dir = td.path().join("tmp");
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        // Both .jsonl.gz and legacy .jsonl exist -> storagestatus must account .jsonl.gz
        fs::write(state_dir.join("dns-log.jsonl.gz"), vec![0x1fu8; 42]).unwrap();
        fs::write(state_dir.join("dns-log.jsonl"), vec![b'a'; 500]).unwrap();
        fs::write(state_dir.join("flow-log.jsonl.gz"), vec![0x1fu8; 77]).unwrap();
        fs::write(state_dir.join("flow-log.jsonl"), vec![b'b'; 800]).unwrap();

        // Hot tmpfs zora-login.log merged into evloglist
        fs::write(
            tmp_dir.join("zora-login.log"),
            "1700000500|ssh|failure|9.9.9.9|root|tmpfs auth\n",
        )
        .unwrap();

        let d = build_dispatcher(&state_dir, &tmp_dir).await;
        let res = d.rpc_storagestatus();
        let items = res["items"].as_array().unwrap();
        let dns_item = items.iter().find(|i| i["id"] == "dns_log").unwrap();
        let flow_item = items.iter().find(|i| i["id"] == "flow_log").unwrap();
        assert_eq!(dns_item["flash_bytes"], 42);
        assert_eq!(flow_item["flash_bytes"], 77);
        let db_bytes = crate::history_db::db_total_bytes(&state_dir.join(crate::history_db::HISTORY_DB_FILE));
        let logs_bytes = res["logs_db_bytes"].as_u64().unwrap();
        assert_eq!(res["flash_total_bytes"], 42 + 77 + db_bytes + logs_bytes);

        let ev = d.rpc_evloglist(&json!({"source": "auth"}));
        let ev_items = ev["entries"].as_array().unwrap();
        assert!(ev_items
            .iter()
            .any(|e| e["msg"].as_str().unwrap_or("").contains("tmpfs auth")));
    }
}
