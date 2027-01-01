//! Strictly read-only M2 AppID RPCs (`applist`, `appstats`, `appendpoints`,
//! `devapps`, `siglist`) as `impl ZoraDispatcher` methods with 1:1 v3 Lua parity.
//!
//! Zero-DOM streaming: every large state/tmpfs file (`apps.json`, `appstats.json`,
//! `app_ips.json`, `zora-devapps.json`, `zora-app-dests.json`) is stream-parsed
//! via typed structs / `DeserializeSeed` visitors with zero full-file DOMs.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt;
use std::fs::File;
use std::io::BufReader;
use std::net::IpAddr;
use std::path::Path;

use serde::de::{self, DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::app_ledger::{shift_day, valid_strict_day, AppRow};
use crate::params::{param_bool, param_str};
use crate::rpc::{DeviceRow, ZoraDispatcher};
use crate::state::{
    clean_geo_ip, de_bool_or_false, de_id_or_empty, de_opt_map, de_opt_string,
    de_str_vec_or_empty, de_string_or_default, de_u64_lenient,
    de_vec_or_empty, format_local_day, is_private_or_special_ip, normalize_mac, now_unix_secs,
    read_json_typed, read_storage_policy, MaybeObj, MAX_READ_BYTES,
};

const STREAM_BUF_BYTES: usize = 16 * 1024;
const ACTIVE_NOW_SEC: u64 = 90;
const DEST_ACTIVE_SEC: u64 = 30;
const MAX_HOSTS_CAP: usize = 1000;
const MAX_GLOBAL_DESTS: usize = 60;
const MAX_DEST_IPS: usize = 6;
const MAX_META_LIST: usize = 30;

// ---------- Streaming Helpers & Lenient Deserializers ----------

fn stream_read_seed<T, S>(path: &Path, seed: S) -> Option<T>
where
    S: for<'de> DeserializeSeed<'de, Value = T>,
{
    let file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_READ_BYTES {
        return None;
    }
    let reader = BufReader::with_capacity(STREAM_BUF_BYTES, file);
    let mut de = serde_json::Deserializer::from_reader(reader);
    seed.deserialize(&mut de).ok()
}

// ---------- Typed Slim Models ----------

#[derive(Default, Deserialize)]
struct SigManualOnly {
    #[serde(default, deserialize_with = "de_bool_or_false")]
    manual: bool,
}

#[derive(Default, Deserialize)]
struct AppMetaSlim {
    #[serde(default)]
    id: Value,
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    class: String,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    curated: bool,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    generic: bool,
    #[serde(default)]
    feed: Option<Value>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    sigs: Vec<MaybeObj<SigManualOnly>>,
}

#[derive(Default, Deserialize)]
struct AppsMetaFile {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    apps: Vec<MaybeObj<AppMetaSlim>>,
}

#[derive(Default, Deserialize)]
struct KnownDevSlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    last_ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    ip: String,
}

#[derive(Default, Deserialize)]
struct FullSig {
    #[serde(default, deserialize_with = "de_string_or_default")]
    proto: String,
    #[serde(default, deserialize_with = "de_id_or_empty")]
    dport: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    host: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    dict: String,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    manual: bool,
}

#[derive(Default, Deserialize)]
struct FullAppRec {
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    class: String,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    sigs: Vec<MaybeObj<FullSig>>,
    #[serde(default, deserialize_with = "de_str_vec_or_empty")]
    excluded: Vec<String>,
}

/// Stream-scan `apps.json`, retaining at most ONE matching `FullAppRec` in RAM.
struct SingleAppFileSeed<'a> {
    query: &'a str,
    query_lc: String,
    exact_only: bool,
}

impl<'de> DeserializeSeed<'de> for SingleAppFileSeed<'_> {
    type Value = Option<FullAppRec>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        struct FileVisitor<'a> {
            query: &'a str,
            query_lc: String,
            exact_only: bool,
        }
        struct SeqSeed<'a> {
            query: &'a str,
            query_lc: &'a str,
            exact_only: bool,
        }
        impl<'de> DeserializeSeed<'de> for SeqSeed<'_> {
            type Value = Option<FullAppRec>;
            fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
                struct AppsSeqVisitor<'a> {
                    query: &'a str,
                    query_lc: &'a str,
                    exact_only: bool,
                }
                impl<'de> Visitor<'de> for AppsSeqVisitor<'_> {
                    type Value = Option<FullAppRec>;
                    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                        f.write_str("apps array")
                    }
                    fn visit_seq<A: SeqAccess<'de>>(
                        self,
                        mut seq: A,
                    ) -> Result<Self::Value, A::Error> {
                        let mut found: Option<FullAppRec> = None;
                        let mut exact_hit = false;
                        while let Some(item) = seq.next_element::<MaybeObj<FullAppRec>>()? {
                            let Some(app) = item.0 else { continue };
                            if app.name == self.query {
                                found = Some(app);
                                exact_hit = true;
                                break;
                            }
                            if !self.exact_only
                                && found.is_none()
                                && app.name.to_ascii_lowercase() == self.query_lc
                            {
                                found = Some(app);
                            }
                        }
                        if exact_hit {
                            while seq.next_element::<IgnoredAny>()?.is_some() {}
                        }
                        Ok(found)
                    }
                    fn visit_map<A: MapAccess<'de>>(
                        self,
                        mut map: A,
                    ) -> Result<Self::Value, A::Error> {
                        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                        Ok(None)
                    }
                    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                        Ok(None)
                    }
                    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                        Ok(None)
                    }
                    fn visit_some<D: Deserializer<'de>>(
                        self,
                        de: D,
                    ) -> Result<Self::Value, D::Error> {
                        de.deserialize_any(self)
                    }
                }
                de.deserialize_any(AppsSeqVisitor {
                    query: self.query,
                    query_lc: self.query_lc,
                    exact_only: self.exact_only,
                })
            }
        }
        impl<'de> Visitor<'de> for FileVisitor<'_> {
            type Value = Option<FullAppRec>;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("apps.json root object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut res = None;
                while let Some(k) = map.next_key::<String>()? {
                    if k == "apps" {
                        res = map.next_value_seed(SeqSeed {
                            query: self.query,
                            query_lc: &self.query_lc,
                            exact_only: self.exact_only,
                        })?;
                    } else {
                        let _ = map.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(res)
            }
        }
        de.deserialize_any(FileVisitor {
            query: self.query,
            query_lc: self.query_lc,
            exact_only: self.exact_only,
        })
    }
}

fn stream_find_app(path: &Path, query: &str, exact_only: bool) -> Option<FullAppRec> {
    if query.is_empty() {
        return None;
    }
    stream_read_seed(
        path,
        SingleAppFileSeed {
            query,
            query_lc: query.to_ascii_lowercase(),
            exact_only,
        },
    )
    .flatten()
}

/// Stream-scan `app_ips.json`, retaining ONLY the requested app's learned IPs (capped at 30).
struct SingleAppIpsSeed<'a> {
    cname: &'a str,
    canon: &'a str,
    app_lc: String,
}

impl<'de> DeserializeSeed<'de> for SingleAppIpsSeed<'_> {
    type Value = Vec<String>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        struct IpsMapVisitor<'a> {
            cname: &'a str,
            canon: &'a str,
            app_lc: String,
        }
        struct CappedStrVec(Vec<String>);
        impl<'de> Deserialize<'de> for CappedStrVec {
            fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
                de_str_vec_or_empty(de).map(|v| {
                    Self(
                        v.into_iter()
                            .filter(|s| !s.is_empty())
                            .take(MAX_META_LIST)
                            .collect(),
                    )
                })
            }
        }
        impl<'de> Visitor<'de> for IpsMapVisitor<'_> {
            type Value = Vec<String>;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("app_ips.json map")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut exact: Option<Vec<String>> = None;
                let mut ci: Option<Vec<String>> = None;
                while let Some(k) = map.next_key::<String>()? {
                    if exact.is_none() && (k == self.cname || k == self.canon) {
                        exact = Some(map.next_value::<CappedStrVec>()?.0);
                    } else if exact.is_none()
                        && ci.is_none()
                        && k.to_ascii_lowercase() == self.app_lc
                    {
                        ci = Some(map.next_value::<CappedStrVec>()?.0);
                    } else {
                        let _ = map.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(exact.or(ci).unwrap_or_default())
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Vec::new())
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(Vec::new())
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(Vec::new())
            }
        }
        de.deserialize_any(IpsMapVisitor {
            cname: self.cname,
            canon: self.canon,
            app_lc: self.app_lc,
        })
    }
}

fn stream_find_app_ips(path: &Path, cname: &str, canon: &str) -> Vec<String> {
    stream_read_seed(
        path,
        SingleAppIpsSeed {
            cname,
            canon,
            app_lc: cname.to_ascii_lowercase(),
        },
    )
    .unwrap_or_default()
}

#[derive(Default, Deserialize)]
struct DestRec {
    #[serde(default, deserialize_with = "de_string_or_default")]
    h: String,
    #[serde(default, deserialize_with = "de_str_vec_or_empty")]
    ips: Vec<String>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    d: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    p: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    u: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dn: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pu: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    n: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    t: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    g: String,
}

type DestBucket = HashMap<String, MaybeObj<DestRec>>;

/// Stream-scan `zora-app-dests.json`, retaining ONLY entries for `canon_app` (and optional `filter_ip`).
fn stream_app_dests(
    path: &Path,
    today: &str,
    canon_app: &str,
    filter_ip: Option<&str>,
) -> HashMap<String, DestBucket> {
    struct RootSeed<'a> {
        today: &'a str,
        canon_app: &'a str,
        app_lc: String,
        filter_ip: Option<&'a str>,
    }
    struct DevsSeed<'a> {
        canon_app: &'a str,
        app_lc: &'a str,
        filter_ip: Option<&'a str>,
    }
    struct DevAppsSeed<'a> {
        canon_app: &'a str,
        app_lc: &'a str,
    }
    impl<'de> DeserializeSeed<'de> for DevAppsSeed<'_> {
        type Value = Option<DestBucket>;
        fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
            struct V<'a> {
                canon_app: &'a str,
                app_lc: &'a str,
            }
            struct DestMapWrap(DestBucket);
            impl<'de> Deserialize<'de> for DestMapWrap {
                fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
                    de_opt_map(de).map(|o| Self(o.unwrap_or_default()))
                }
            }
            impl<'de> Visitor<'de> for V<'_> {
                type Value = Option<DestBucket>;
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("per-device app dests map")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut exact: Option<DestBucket> = None;
                    let mut ci: Option<DestBucket> = None;
                    while let Some(k) = map.next_key::<String>()? {
                        if exact.is_none() && k == self.canon_app {
                            exact = Some(map.next_value::<DestMapWrap>()?.0);
                        } else if exact.is_none()
                            && ci.is_none()
                            && k.to_ascii_lowercase() == self.app_lc
                        {
                            ci = Some(map.next_value::<DestMapWrap>()?.0);
                        } else {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                    }
                    Ok(exact.or(ci))
                }
                fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                    while seq.next_element::<IgnoredAny>()?.is_some() {}
                    Ok(None)
                }
                fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                    Ok(None)
                }
                fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                    Ok(None)
                }
            }
            de.deserialize_any(V {
                canon_app: self.canon_app,
                app_lc: self.app_lc,
            })
        }
    }
    impl<'de> DeserializeSeed<'de> for DevsSeed<'_> {
        type Value = HashMap<String, DestBucket>;
        fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
            struct V<'a> {
                canon_app: &'a str,
                app_lc: &'a str,
                filter_ip: Option<&'a str>,
            }
            impl<'de> Visitor<'de> for V<'_> {
                type Value = HashMap<String, DestBucket>;
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("devs map in zora-app-dests.json")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut out = HashMap::new();
                    while let Some(dip) = map.next_key::<String>()? {
                        if let Some(target) = self.filter_ip {
                            if dip != target {
                                let _ = map.next_value::<IgnoredAny>()?;
                                continue;
                            }
                        }
                        if let Some(bucket) = map.next_value_seed(DevAppsSeed {
                            canon_app: self.canon_app,
                            app_lc: self.app_lc,
                        })? {
                            out.insert(dip, bucket);
                        }
                    }
                    Ok(out)
                }
                fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                    while seq.next_element::<IgnoredAny>()?.is_some() {}
                    Ok(HashMap::new())
                }
                fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                    Ok(HashMap::new())
                }
                fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                    Ok(HashMap::new())
                }
            }
            de.deserialize_any(V {
                canon_app: self.canon_app,
                app_lc: self.app_lc,
                filter_ip: self.filter_ip,
            })
        }
    }
    impl<'de> DeserializeSeed<'de> for RootSeed<'_> {
        type Value = HashMap<String, DestBucket>;
        fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
            struct V<'a> {
                today: &'a str,
                canon_app: &'a str,
                app_lc: String,
                filter_ip: Option<&'a str>,
            }
            impl<'de> Visitor<'de> for V<'_> {
                type Value = HashMap<String, DestBucket>;
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str("zora-app-dests.json root")
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                    let mut day = String::new();
                    let mut devs = HashMap::new();
                    while let Some(k) = map.next_key::<String>()? {
                        match k.as_str() {
                            "day" => {
                                struct LenientStr(String);
                                impl<'de> Deserialize<'de> for LenientStr {
                                    fn deserialize<D: Deserializer<'de>>(
                                        de: D,
                                    ) -> Result<Self, D::Error> {
                                        de_string_or_default(de).map(Self)
                                    }
                                }
                                day = map.next_value::<LenientStr>()?.0;
                            }
                            "devs" => {
                                if !day.is_empty() && day != self.today {
                                    let _ = map.next_value::<IgnoredAny>()?;
                                } else {
                                    devs = map.next_value_seed(DevsSeed {
                                        canon_app: self.canon_app,
                                        app_lc: &self.app_lc,
                                        filter_ip: self.filter_ip,
                                    })?;
                                }
                            }
                            _ => {
                                let _ = map.next_value::<IgnoredAny>()?;
                            }
                        }
                    }
                    if day == self.today {
                        Ok(devs)
                    } else {
                        Ok(HashMap::new())
                    }
                }
            }
            de.deserialize_any(V {
                today: self.today,
                canon_app: self.canon_app,
                app_lc: self.app_lc,
                filter_ip: self.filter_ip,
            })
        }
    }

    stream_read_seed(
        path,
        RootSeed {
            today,
            canon_app,
            app_lc: canon_app.to_ascii_lowercase(),
            filter_ip,
        },
    )
    .unwrap_or_default()
}

#[derive(Default, Deserialize)]
struct QosRuleSlim {
    #[serde(default)]
    id: Option<Value>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    app: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    action: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    dscp: Option<String>,
    #[serde(default)]
    schedule: Option<Value>,
}

#[derive(Default, Deserialize)]
struct AppQosDoc {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    rules: Vec<MaybeObj<QosRuleSlim>>,
}

// ---------- Shared Pure Helpers ----------

fn feed_is_present(v: &Option<Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(s)) => !s.is_empty(),
        _ => true,
    }
}

fn ip_matches_cidr(ip_str: &str, cidr: &str) -> bool {
    let Some((net_str, prefix_str)) = cidr.split_once('/') else {
        return false;
    };
    let Ok(bits) = prefix_str.trim().parse::<u32>() else {
        return false;
    };
    match (
        ip_str.trim().parse::<IpAddr>(),
        net_str.trim().parse::<IpAddr>(),
    ) {
        (Ok(IpAddr::V4(ip)), Ok(IpAddr::V4(net))) if bits <= 32 => {
            let mask = if bits == 0 { 0u32 } else { !0u32 << (32 - bits) };
            (u32::from(ip) & mask) == (u32::from(net) & mask)
        }
        (Ok(IpAddr::V6(ip)), Ok(IpAddr::V6(net))) if bits <= 128 => {
            let mask = if bits == 0 {
                0u128
            } else {
                !0u128 << (128 - bits)
            };
            (u128::from(ip) & mask) == (u128::from(net) & mask)
        }
        _ => false,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct NormalizedSchedule {
    start: String,
    stop: String,
    start_min: u32,
    stop_min: u32,
    days: Vec<u8>,
}

fn parse_hm(raw: &str) -> Option<(u32, String)> {
    let s = raw.trim();
    let (hh, mm) = s.split_once(':')?;
    if hh.len() != 2 || mm.len() != 2 {
        return None;
    }
    let h: u32 = hh.parse().ok()?;
    let m: u32 = mm.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some((h * 60 + m, format!("{h:02}:{m:02}")))
}

fn parse_days_value(v: &Value) -> Option<Vec<u8>> {
    let mut seen = [false; 8];
    let mut out = Vec::new();
    let mut push_day = |d: i64| -> bool {
        if !(1..=7).contains(&d) {
            return false;
        }
        let du = d as u8;
        if !seen[du as usize] {
            seen[du as usize] = true;
            out.push(du);
        }
        true
    };
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            for tok in trimmed.split(',') {
                let t = tok.trim();
                if t.is_empty() || !t.chars().all(|c| c.is_ascii_digit()) {
                    return None;
                }
                let d: i64 = t.parse().ok()?;
                if !push_day(d) {
                    return None;
                }
            }
        }
        Value::Array(arr) => {
            if arr.is_empty() {
                return None;
            }
            for item in arr {
                let d = match item {
                    Value::Number(n) => n.as_i64()?,
                    Value::String(s) => s.trim().parse::<i64>().ok()?,
                    _ => return None,
                };
                if !push_day(d) {
                    return None;
                }
            }
        }
        _ => return None,
    }
    if out.is_empty() {
        return None;
    }
    out.sort_unstable();
    Some(out)
}

fn normalize_schedule(spec: Option<&Value>) -> Option<NormalizedSchedule> {
    let spec = spec?;
    let (start_raw, stop_raw, days_opt): (&str, &str, Option<Value>) = match spec {
        Value::Null => return None,
        Value::String(raw) => {
            let s = raw.trim();
            if s.is_empty() || s.eq_ignore_ascii_case("always") {
                return None;
            }
            let (win, days_val) = match s.split_once('@') {
                Some((w, d)) => (w.trim(), Some(Value::String(d.to_string()))),
                None => (s, None),
            };
            let (a, b) = win.split_once('-')?;
            if b.contains('-') {
                return None;
            }
            (a, b, days_val)
        }
        Value::Object(obj) => {
            let a = obj.get("start").and_then(Value::as_str)?;
            let b = obj
                .get("stop")
                .or_else(|| obj.get("end"))
                .and_then(Value::as_str)?;
            let d = obj.get("days").filter(|v| !v.is_null()).cloned();
            (a, b, d)
        }
        _ => return None,
    };
    let (start_min, start) = parse_hm(start_raw)?;
    let (stop_min, stop) = parse_hm(stop_raw)?;
    if start_min == stop_min {
        return None;
    }
    let days = match days_opt {
        Some(ref dv) => parse_days_value(dv)?,
        None => vec![1, 2, 3, 4, 5, 6, 7],
    };
    Some(NormalizedSchedule {
        start,
        stop,
        start_min,
        stop_min,
        days,
    })
}

fn format_schedule(sched: Option<&NormalizedSchedule>) -> String {
    let Some(s) = sched else {
        return String::new();
    };
    let ds: Vec<String> = s.days.iter().map(u8::to_string).collect();
    format!("{}-{}@{}", s.start, s.stop, ds.join(","))
}

#[allow(deprecated)]
fn local_hm_iso_wday(ts: i64) -> (u32, u8) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return (0, 1);
    }
    let cur_min = (out.tm_hour.max(0) as u32) * 60 + (out.tm_min.max(0) as u32);
    let iso_wday = if out.tm_wday == 0 {
        7
    } else {
        out.tm_wday as u8
    };
    (cur_min, iso_wday)
}

fn is_schedule_active(sched: Option<&NormalizedSchedule>, now: i64) -> bool {
    let Some(s) = sched else {
        return true;
    };
    let (cur_min, iso_wday) = local_hm_iso_wday(now);
    let prev_wday = if iso_wday == 1 { 7 } else { iso_wday - 1 };
    if s.start_min < s.stop_min {
        s.days.contains(&iso_wday) && cur_min >= s.start_min && cur_min < s.stop_min
    } else {
        (s.days.contains(&iso_wday) && cur_min >= s.start_min)
            || (s.days.contains(&prev_wday) && cur_min < s.stop_min)
    }
}

fn merge_ips_dedup(dst: &mut Vec<String>, extra: &[String], limit: usize) {
    for raw in extra {
        if dst.len() >= limit {
            break;
        }
        if !raw.is_empty() && !dst.iter().any(|x| x == raw) {
            dst.push(raw.clone());
        }
    }
}

struct DeviceLookup {
    ip_to_mac: HashMap<String, String>,
    mac_to_ip: HashMap<String, String>,
    by_ip: HashMap<String, usize>,
    by_mac: HashMap<String, usize>,
    rows: Vec<DeviceRow>,
    custom_names: HashMap<String, String>,
}

impl DeviceLookup {
    fn build(disp: &ZoraDispatcher) -> Self {
        let rows = disp.collect_devices_readonly();
        let custom_names = disp.load_normalized_names();
        let mut ip_to_mac = HashMap::new();
        let mut mac_to_ip = HashMap::new();
        let mut by_ip = HashMap::new();
        let mut by_mac = HashMap::new();

        for (idx, d) in rows.iter().enumerate() {
            let nm = normalize_mac(&d.mac);
            if let Some(ref m) = nm {
                by_mac.insert(m.clone(), idx);
            }
            if !d.ip.is_empty() {
                by_ip.insert(d.ip.clone(), idx);
            }
            if let (Some(m), true) = (nm, !d.ip.is_empty()) {
                ip_to_mac.insert(d.ip.clone(), m.clone());
                mac_to_ip.insert(m, d.ip.clone());
            }
        }

        if let Some(known) = read_json_typed::<HashMap<String, MaybeObj<KnownDevSlim>>>(
            &disp.state_path("known_devices.json"),
        ) {
            for (mk, entry) in known {
                let Some(nm) = normalize_mac(&mk) else {
                    continue;
                };
                let Some(e) = entry.0 else { continue };
                let lip = if !e.last_ip.is_empty() {
                    e.last_ip
                } else {
                    e.ip
                };
                if !lip.is_empty() {
                    ip_to_mac.entry(lip.clone()).or_insert_with(|| nm.clone());
                    mac_to_ip.entry(nm).or_insert(lip);
                }
            }
        }

        Self {
            ip_to_mac,
            mac_to_ip,
            by_ip,
            by_mac,
            rows,
            custom_names,
        }
    }

    fn dev_by_ip(&self, ip: &str) -> Option<&DeviceRow> {
        self.by_ip.get(ip).and_then(|&i| self.rows.get(i))
    }

    fn dev_by_mac(&self, mac: &str) -> Option<&DeviceRow> {
        self.by_mac.get(mac).and_then(|&i| self.rows.get(i))
    }

    fn resolve_display_name(&self, ip: &str, mac: &str) -> String {
        if !mac.is_empty() {
            if let Some(n) = self.custom_names.get(mac).filter(|s| !s.is_empty()) {
                return n.clone();
            }
        }
        let dv = (!mac.is_empty())
            .then(|| self.dev_by_mac(mac))
            .flatten()
            .or_else(|| (!ip.is_empty()).then(|| self.dev_by_ip(ip)).flatten());
        if let Some(d) = dv {
            if !d.name.is_empty() {
                return d.name.clone();
            }
            if !d.host.is_empty() {
                return d.host.clone();
            }
            if !d.vendor.is_empty() {
                return d.vendor.clone();
            }
        }
        if !ip.is_empty() {
            ip.to_string()
        } else {
            mac.to_string()
        }
    }
}

fn ranked_counts(map: &HashMap<String, u64>, label_key: &str) -> (Vec<Value>, u64) {
    let mut items: Vec<(&str, u64)> = Vec::with_capacity(map.len());
    let mut total = 0u64;
    for (k, &v) in map {
        total = total.saturating_add(v);
        items.push((k.as_str(), v));
    }
    items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let out = items
        .into_iter()
        .map(|(k, v)| {
            let mut obj = Map::new();
            obj.insert(label_key.to_string(), Value::String(k.to_string()));
            obj.insert("bytes".to_string(), Value::from(v));
            Value::Object(obj)
        })
        .collect();
    (out, total)
}

#[derive(Clone, Debug)]
struct LedgerBound {
    day: String,
    hour: Option<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LedgerRange {
    start_day: String,
    end_day: String,
    start_hour: u8,
    end_hour: u8,
    requested_hour: bool,
}

fn parse_ledger_bound(raw: &str) -> Option<LedgerBound> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if s.len() == 10 {
        let day = valid_strict_day(s)?;
        return Some(LedgerBound { day, hour: None });
    }
    if s.len() == 13 && s.as_bytes()[10] == b' ' {
        let day = valid_strict_day(&s[..10])?;
        let hh = &s[11..13];
        if !hh.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let h: u8 = hh.parse().ok()?;
        if h > 23 {
            return None;
        }
        return Some(LedgerBound {
            day,
            hour: Some(h),
        });
    }
    None
}

fn format_range_bound(day: &str, hour: u8, with_hour: bool) -> String {
    if with_hour {
        format!("{day} {hour:02}")
    } else {
        day.to_string()
    }
}

fn resolve_appstats_preset_bounds(now: i64, range_raw: &str) -> (&'static str, LedgerRange) {
    let range_norm = range_raw.trim().to_ascii_lowercase();
    let range = match range_norm.as_str() {
        "yesterday" => "yesterday",
        "week" | "7d" => "week",
        "this_week" => "this_week",
        "this_month" | "month" => "this_month",
        "30d" => "30d",
        "all" | "total" => "all",
        _ => "today",
    };
    let today = format_local_day(now);
    let yday = shift_day(&today, 1).unwrap_or_else(|| format_local_day(now - 86_400));
    let bounds = match range {
        "yesterday" => LedgerRange {
            start_day: yday.clone(),
            end_day: yday,
            start_hour: 0,
            end_hour: 23,
            requested_hour: false,
        },
        "week" => LedgerRange {
            start_day: shift_day(&today, 6).unwrap_or_else(|| today.clone()),
            end_day: today,
            start_hour: 0,
            end_hour: 23,
            requested_hour: false,
        },
        "this_week" => {
            let (_, _, _, _, wday) = crate::state::local_tm(now);
            let iso = if wday == 0 { 7 } else { wday as i64 };
            LedgerRange {
                start_day: shift_day(&today, iso - 1).unwrap_or_else(|| today.clone()),
                end_day: today,
                start_hour: 0,
                end_hour: 23,
                requested_hour: false,
            }
        }
        "this_month" => {
            let (_, _, mday, _, _) = crate::state::local_tm(now);
            LedgerRange {
                start_day: shift_day(&today, mday as i64 - 1).unwrap_or_else(|| today.clone()),
                end_day: today,
                start_hour: 0,
                end_hour: 23,
                requested_hour: false,
            }
        }
        "30d" => LedgerRange {
            start_day: shift_day(&today, 29).unwrap_or_else(|| today.clone()),
            end_day: today,
            start_hour: 0,
            end_hour: 23,
            requested_hour: false,
        },
        "all" => LedgerRange {
            start_day: "0000-01-01".to_string(),
            end_day: today,
            start_hour: 0,
            end_hour: 23,
            requested_hour: false,
        },
        _ => LedgerRange {
            start_day: today.clone(),
            end_day: today,
            start_hour: 0,
            end_hour: 23,
            requested_hour: false,
        },
    };
    (range, bounds)
}

fn build_hosts_detail_ledger(
    ph: &BTreeMap<String, crate::app_ledger::HostLedgerEntry>,
) -> (Vec<Value>, usize, bool) {
    let mut entries: Vec<(u64, String, &crate::app_ledger::HostLedgerEntry)> =
        ph.iter().map(|(k, v)| (v.b, k.clone(), v)).collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let hosts_total = entries.len();
    let hosts_truncated = hosts_total > MAX_HOSTS_CAP;
    entries.truncate(MAX_HOSTS_CAP);
    let hosts_out = entries
        .into_iter()
        .map(|(bytes, host, e)| {
            let nm: HashMap<String, u64> = e.n.clone().into_iter().collect();
            let gm: HashMap<String, u64> = e.g.clone().into_iter().collect();
            let (nl, _) = ranked_counts(&nm, "node");
            let (gl, _) = ranked_counts(&gm, "group");
            let top_n = nl
                .first()
                .and_then(|v| v.get("node"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let top_g = gl
                .first()
                .and_then(|v| v.get("group"))
                .and_then(Value::as_str)
                .map(str::to_string);
            json!({
                "host": host,
                "bytes": bytes,
                "nodes": nl,
                "groups": gl,
                "node": top_n,
                "group": top_g,
            })
        })
        .collect();
    (hosts_out, hosts_total, hosts_truncated)
}

// ---------- ZoraDispatcher M2 AppID Read-Only RPCs ----------

impl ZoraDispatcher {
    /// M2 Read-Only RPC: `applist`
    pub(crate) fn rpc_applist(&self) -> Value {
        let apps_file: AppsMetaFile =
            read_json_typed(&self.state_path("apps.json")).unwrap_or_default();
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let mut ledger = self.load_ledger_merged_range(&today, Some(&today), Some(&today));
        if !ledger.days.contains_key(&today) {
            ledger = self.load_ledger_merged_range(&today, None, None);
        }
        let report_day = if ledger.days.contains_key(&today) {
            today.clone()
        } else if !ledger.day.is_empty()
            && ledger.day != today
            && ledger.days.contains_key(&ledger.day)
        {
            ledger.day.clone()
        } else {
            ledger
                .days
                .keys()
                .next_back()
                .cloned()
                .unwrap_or_else(|| today.clone())
        };
        let today_apps = ledger
            .days
            .get(&report_day)
            .map(|d| d.app_rows())
            .unwrap_or_default();

        let mut rows: Vec<(u64, String, Value)> = Vec::with_capacity(apps_file.apps.len());
        for item in apps_file.apps {
            let Some(a) = item.0 else { continue };
            let sigs_cnt = a.sigs.len();
            let manual_cnt = a
                .sigs
                .iter()
                .filter(|s| s.0.as_ref().is_some_and(|x| x.manual))
                .count();
            let custom = !a.curated && !a.generic && !feed_is_present(&a.feed);
            let r = today_apps.get(&a.name).cloned().unwrap_or_default();
            let sort_name = a.name.clone();

            rows.push((
                r.b,
                sort_name,
                json!({
                    "id": a.id,
                    "name": a.name,
                    "class": a.class,
                    "curated": a.curated,
                    "custom": custom,
                    "generic": a.generic,
                    "sigs": sigs_cnt,
                    "manual": manual_cnt,
                    "bytes": r.b,
                    "up_bytes": r.u,
                    "dn_bytes": r.d,
                    "dd_bytes": r.dd,
                    "du_bytes": r.du,
                    "pd_bytes": r.pd,
                    "pu_bytes": r.pu,
                }),
            ));
        }

        rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let apps: Vec<Value> = rows.into_iter().map(|(_, _, v)| v).collect();

        json!({
            "success": true,
            "running": true,
            "day": report_day,
            "apps": apps,
        })
    }

    /// M2 Read-Only RPC: `appstats`
    ///
    /// Reads the unified ledger (`appstats.json` / tmpfs `zora-appstats.json`) and derives
    /// both app and device totals from the same per-device rows. Supports `YYYY-MM-DD` and
    /// exact `YYYY-MM-DD HH` bounds. Legacy daily-only days return `hourly_available: false`
    /// and (when an hour window was requested) fall back honestly to full-day totals.
    pub(crate) fn rpc_appstats(&self, params: &Value) -> Value {
        let detail = param_bool(params, "detail", false);
        let range_raw = param_str(params, "range", "today");
        let start_raw = param_str(params, "start", "");
        let end_raw = param_str(params, "end", "");
        let start_t = start_raw.trim();
        let end_t = end_raw.trim();
        let start_b = parse_ledger_bound(start_t);
        let end_b = parse_ledger_bound(end_t);
        let has_bad_bound =
            (!start_t.is_empty() && start_b.is_none()) || (!end_t.is_empty() && end_b.is_none());
        let custom_range: Option<LedgerRange> = if has_bad_bound {
            None
        } else {
            match (start_b, end_b) {
                (Some(mut s), Some(mut e)) => {
                    if s.day > e.day {
                        std::mem::swap(&mut s, &mut e);
                    } else if s.day == e.day && s.hour.unwrap_or(0) > e.hour.unwrap_or(23) {
                        let sh = s.hour.unwrap_or(0);
                        let eh = e.hour.unwrap_or(23);
                        s.hour = Some(eh);
                        e.hour = Some(sh);
                    }
                    let requested_hour = s.hour.is_some() || e.hour.is_some();
                    Some(LedgerRange {
                        start_day: s.day,
                        end_day: e.day,
                        start_hour: s.hour.unwrap_or(0).min(23),
                        end_hour: e.hour.unwrap_or(23).min(23),
                        requested_hour,
                    })
                }
                (Some(s), None) => {
                    let requested_hour = s.hour.is_some();
                    Some(LedgerRange {
                        start_day: s.day.clone(),
                        end_day: s.day,
                        start_hour: s.hour.unwrap_or(0).min(23),
                        end_hour: 23,
                        requested_hour,
                    })
                }
                (None, Some(e)) => {
                    let requested_hour = e.hour.is_some();
                    Some(LedgerRange {
                        start_day: e.day.clone(),
                        end_day: e.day,
                        start_hour: 0,
                        end_hour: e.hour.unwrap_or(23).min(23),
                        requested_hour,
                    })
                }
                (None, None) => None,
            }
        };
        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let policy = read_storage_policy(&self.cfg.state_dir);
        let hourly_days = self.app_hourly_keep_days(policy.app_days);
        let hourly_cutoff = shift_day(&today, hourly_days.saturating_sub(1) as i64)
            .unwrap_or_else(|| today.clone());

        // Resolve date bounds for today / yesterday / week / this_week / this_month / 30d / all / custom.
        let (range, effective_range) = if let Some(cr) = custom_range {
            ("custom", cr)
        } else {
            resolve_appstats_preset_bounds(now, &range_raw)
        };

        let ledger = self.load_ledger_merged_range(
            &today,
            if range == "all" {
                None
            } else {
                Some(&effective_range.start_day)
            },
            Some(&effective_range.end_day),
        );

        // A range is hourly-capable only when every selected day either has exact hour
        // buckets or is a fresh (within hourly retention) empty day. Daily-only legacy/folded
        // days force an honest daily fallback instead of faking hour buckets.
        let mut selected_has_daily_only = false;
        for (dk, day) in &ledger.days {
            if dk.as_str() < effective_range.start_day.as_str()
                || dk.as_str() > effective_range.end_day.as_str()
            {
                continue;
            }
            if !day.is_hourly() && !day.device_rows().is_empty() {
                selected_has_daily_only = true;
                break;
            }
        }
        let missing_old_bound = effective_range.requested_hour
            && ((effective_range.start_day.as_str() < hourly_cutoff.as_str()
                && !ledger.days.contains_key(&effective_range.start_day))
                || (effective_range.end_day.as_str() < hourly_cutoff.as_str()
                    && !ledger.days.contains_key(&effective_range.end_day)));
        let hourly_available = !selected_has_daily_only && !missing_old_bound;
        let fallback_daily_only =
            effective_range.requested_hour && !hourly_available;
        let apply_hour_filter = effective_range.requested_hour && hourly_available;

        // Aggregate per-device rows from the single ledger.
        let mut agg_dev: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
        let mut dev_identity: BTreeMap<String, crate::app_ledger::LedgerDevice> = BTreeMap::new();
        let mut agg_low: BTreeMap<String, u64> = BTreeMap::new();
        for (dk, day) in &ledger.days {
            if dk.as_str() < effective_range.start_day.as_str()
                || dk.as_str() > effective_range.end_day.as_str()
            {
                continue;
            }
            let (sh, eh) = if apply_hour_filter {
                let sh = if dk == &effective_range.start_day {
                    effective_range.start_hour
                } else {
                    0
                };
                let eh = if dk == &effective_range.end_day {
                    effective_range.end_hour
                } else {
                    23
                };
                (sh, eh)
            } else {
                (0, 23)
            };
            let rows = if day.is_hourly() && apply_hour_filter {
                let mut hour_agg: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
                day.aggregate_hour_range(sh, eh, &mut hour_agg);
                hour_agg
            } else {
                day.device_rows()
            };
            for (dev_key, apps) in rows {
                let dst = agg_dev.entry(dev_key.clone()).or_default();
                for (app, row) in apps {
                    dst.entry(app).or_default().add_assign(&row);
                }
                if let Some(id) = day.devs.get(&dev_key) {
                    let slot = dev_identity.entry(dev_key.clone()).or_default();
                    if slot.ip.is_empty() && !id.ip.is_empty() {
                        slot.ip = id.ip.clone();
                    }
                    if slot.mac.is_empty() && !id.mac.is_empty() {
                        slot.mac = id.mac.clone();
                    }
                }
            }
            if detail {
                for (app, bytes) in &day.low {
                    let slot = agg_low.entry(app.clone()).or_insert(0);
                    *slot = slot.saturating_add(*bytes);
                }
            }
        }
        agg_dev.retain(|_, apps| {
            apps.retain(|_, r| !r.is_zero());
            !apps.is_empty()
        });

        // Derive per-app totals strictly from the per-device rows: SUM(dev) === SUM(app).
        let mut agg_apps: BTreeMap<String, AppRow> = BTreeMap::new();
        for apps in agg_dev.values() {
            for (app, row) in apps {
                agg_apps
                    .entry(app.clone())
                    .or_default()
                    .add_assign(row);
            }
        }

        let total_b: u64 = agg_apps.values().map(|r| r.b).sum();
        let total_u: u64 = agg_apps.values().map(|r| r.u).sum();
        let total_d: u64 = agg_apps.values().map(|r| r.d).sum();
        let total_m: u64 = agg_apps.values().map(|r| r.m).sum();

        // Apps summary array sorted desc by bytes (pruning zero-activity rows).
        struct AppSummaryRow {
            name: String,
            bytes: u64,
            up_bytes: u64,
            dn_bytes: u64,
            q: [u64; 4],
            mins: u64,
            low: u64,
        }
        let mut apps_rows: Vec<AppSummaryRow> = Vec::with_capacity(agg_apps.len());
        for (name, row) in agg_apps {
            if row.is_zero() {
                continue;
            }
            let lw = if detail {
                agg_low.get(&name).copied().unwrap_or(0)
            } else {
                0
            };
            apps_rows.push(AppSummaryRow {
                name,
                bytes: row.b,
                up_bytes: row.u,
                dn_bytes: row.d,
                q: [row.dd, row.du, row.pd, row.pu],
                mins: row.m,
                low: lw,
            });
        }
        apps_rows.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));
        let apps_out: Vec<Value> = apps_rows
            .into_iter()
            .map(|r| {
                let mut obj = Map::new();
                obj.insert("name".to_string(), Value::String(r.name));
                obj.insert("bytes".to_string(), Value::from(r.bytes));
                obj.insert("up_bytes".to_string(), Value::from(r.up_bytes));
                obj.insert("dn_bytes".to_string(), Value::from(r.dn_bytes));
                obj.insert("dd_bytes".to_string(), Value::from(r.q[0]));
                obj.insert("du_bytes".to_string(), Value::from(r.q[1]));
                obj.insert("pd_bytes".to_string(), Value::from(r.q[2]));
                obj.insert("pu_bytes".to_string(), Value::from(r.q[3]));
                obj.insert("mins".to_string(), Value::from(r.mins));
                if detail {
                    obj.insert("low".to_string(), Value::from(r.low));
                }
                Value::Object(obj)
            })
            .collect();

        // Device enrichment + per_app breakdown.
        struct DevInnerApp {
            name: String,
            bytes: u64,
            up_bytes: u64,
            dn_bytes: u64,
            q: [u64; 4],
            mins: u64,
        }
        enum PerAppItem {
            Slim {
                ip: String,
                bytes: u64,
                mins: u64,
            },
            Detail {
                ip: String,
                bytes: u64,
                up_bytes: u64,
                dn_bytes: u64,
                q: [u64; 4],
                mins: u64,
                name: Option<String>,
                mac: Option<String>,
                ingress: &'static str,
                ingress_tag: &'static str,
            },
        }
        impl PerAppItem {
            fn bytes(&self) -> u64 {
                match self {
                    Self::Slim { bytes, .. } | Self::Detail { bytes, .. } => *bytes,
                }
            }
            fn ip(&self) -> &str {
                match self {
                    Self::Slim { ip, .. } | Self::Detail { ip, .. } => ip.as_str(),
                }
            }
            fn into_value(self) -> Value {
                match self {
                    Self::Slim { ip, bytes, mins } => {
                        let mut obj = Map::new();
                        obj.insert("ip".to_string(), Value::String(ip));
                        obj.insert("bytes".to_string(), Value::from(bytes));
                        obj.insert("mins".to_string(), Value::from(mins));
                        Value::Object(obj)
                    }
                    Self::Detail {
                        ip,
                        bytes,
                        up_bytes,
                        dn_bytes,
                        q,
                        mins,
                        name,
                        mac,
                        ingress,
                        ingress_tag,
                    } => json!({
                        "ip": ip,
                        "bytes": bytes,
                        "up_bytes": up_bytes,
                        "dn_bytes": dn_bytes,
                        "dd_bytes": q[0],
                        "du_bytes": q[1],
                        "pd_bytes": q[2],
                        "pu_bytes": q[3],
                        "mins": mins,
                        "name": name,
                        "mac": mac,
                        "ingress": ingress,
                        "ingress_tag": ingress_tag,
                    }),
                }
            }
        }

        let lookup = (!agg_dev.is_empty()).then(|| DeviceLookup::build(self));
        let tunnel_ing = self.tunnel_ingress_snapshot();
        let app_matcher = (!agg_dev.is_empty())
            .then(|| self.summaries.apps_matcher(&self.state_path("apps.json")));
        let mut devs_rows: Vec<(u64, String, Value)> = Vec::with_capacity(agg_dev.len());
        let mut per_app_raw: HashMap<String, Vec<PerAppItem>> = HashMap::new();

        for (dev_key, amap) in agg_dev {
            let ident = dev_identity.get(&dev_key).cloned().unwrap_or_default();
            let mut ip = ident.ip.trim().to_string();
            let mut key_mac = normalize_mac(&ident.mac);
            if key_mac.is_none() && dev_key.contains(':') {
                key_mac = normalize_mac(&dev_key);
            }
            if ip.is_empty() {
                if !dev_key.contains(':') {
                    ip = dev_key.clone();
                } else if let Some(l) = lookup.as_ref() {
                    if let Some(m) = key_mac.as_ref() {
                        ip = l.mac_to_ip.get(m).cloned().unwrap_or_default();
                    }
                }
            }
            let (d, d_mac) = if let Some(km) = key_mac.clone() {
                // Ledger key carries an authoritative MAC: prefer dev_by_mac and never
                // overwrite it with another device currently holding `ip` after DHCP reuse.
                let dm = lookup.as_ref().and_then(|l| l.dev_by_mac(&km));
                (dm, Some(km))
            } else {
                let di = lookup.as_ref().and_then(|l| l.dev_by_ip(&ip));
                let resolved_mac = di
                    .and_then(|x| normalize_mac(&x.mac))
                    .or_else(|| lookup.as_ref().and_then(|l| l.ip_to_mac.get(&ip).cloned()));
                let dm = resolved_mac
                    .as_deref()
                    .and_then(|m| lookup.as_ref().and_then(|l| l.dev_by_mac(m)));
                (di.or(dm), resolved_mac)
            };
            let custom = d_mac
                .as_deref()
                .and_then(|m| lookup.as_ref().and_then(|l| l.custom_names.get(m)))
                .filter(|s| !s.is_empty())
                .cloned();
            let d_host = d.map(|x| x.host.as_str()).filter(|s| !s.is_empty());
            let d_vendor = d.map(|x| x.vendor.as_str()).filter(|s| !s.is_empty());
            let d_name = custom
                .or_else(|| d_host.map(str::to_string))
                .or_else(|| d_vendor.map(str::to_string))
                .or_else(|| d_mac.clone());

            let (mut rb, mut rub, mut rdb, mut rm) = (0u64, 0u64, 0u64, 0u64);
            let (mut rdd, mut rdu, mut rpd, mut rpu) = (0u64, 0u64, 0u64, 0u64);
            let mut inner_apps: Vec<DevInnerApp> = Vec::with_capacity(amap.len());

            for (name, row) in amap {
                if row.is_zero() {
                    continue;
                }
                rb = rb.saturating_add(row.b);
                rub = rub.saturating_add(row.u);
                rdb = rdb.saturating_add(row.d);
                rm = rm.saturating_add(row.m);
                rdd = rdd.saturating_add(row.dd);
                rdu = rdu.saturating_add(row.du);
                rpd = rpd.saturating_add(row.pd);
                rpu = rpu.saturating_add(row.pu);

                inner_apps.push(DevInnerApp {
                    name: name.clone(),
                    bytes: row.b,
                    up_bytes: row.u,
                    dn_bytes: row.d,
                    q: [row.dd, row.du, row.pd, row.pu],
                    mins: row.m,
                });

                let ing_m_pa = detail.then(|| tunnel_ing.match_ip(&ip)).flatten();
                let pa_name = d_name.clone().or_else(|| {
                    ing_m_pa
                        .as_ref()
                        .filter(|m| !m.name.is_empty())
                        .map(|m| m.name.clone())
                });
                let pa_item = if detail {
                    PerAppItem::Detail {
                        ip: ip.clone(),
                        bytes: row.b,
                        up_bytes: row.u,
                        dn_bytes: row.d,
                        q: [row.dd, row.du, row.pd, row.pu],
                        mins: row.m,
                        name: pa_name,
                        mac: d_mac.clone(),
                        ingress: ing_m_pa.as_ref().map(|m| m.ingress).unwrap_or(""),
                        ingress_tag: ing_m_pa.as_ref().map(|m| m.tag).unwrap_or(""),
                    }
                } else {
                    PerAppItem::Slim {
                        ip: ip.clone(),
                        bytes: row.b,
                        mins: row.m,
                    }
                };
                per_app_raw.entry(name).or_default().push(pa_item);
            }

            if inner_apps.is_empty() {
                continue;
            }

            inner_apps.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));
            let inner_vals: Vec<Value> = inner_apps
                .into_iter()
                .map(|a| {
                    let cls = app_matcher
                        .as_deref()
                        .map(|m| m.app_class(&a.name))
                        .unwrap_or("");
                    let mut obj = Map::new();
                    obj.insert("name".to_string(), Value::String(a.name));
                    obj.insert("class".to_string(), Value::String(cls.to_string()));
                    obj.insert("bytes".to_string(), Value::from(a.bytes));
                    obj.insert("mins".to_string(), Value::from(a.mins));
                    if detail {
                        obj.insert("up_bytes".to_string(), Value::from(a.up_bytes));
                        obj.insert("dn_bytes".to_string(), Value::from(a.dn_bytes));
                        obj.insert("dd_bytes".to_string(), Value::from(a.q[0]));
                        obj.insert("du_bytes".to_string(), Value::from(a.q[1]));
                        obj.insert("pd_bytes".to_string(), Value::from(a.q[2]));
                        obj.insert("pu_bytes".to_string(), Value::from(a.q[3]));
                    }
                    Value::Object(obj)
                })
                .collect();

            let ing_m = tunnel_ing.match_ip(&ip);
            let sort_ip = if !ip.is_empty() { ip.clone() } else { dev_key.clone() };
            let mut dev_obj = Map::new();
            dev_obj.insert("ip".to_string(), Value::String(ip));
            dev_obj.insert("bytes".to_string(), Value::from(rb));
            dev_obj.insert("up_bytes".to_string(), Value::from(rub));
            dev_obj.insert("dn_bytes".to_string(), Value::from(rdb));
            dev_obj.insert("dd_bytes".to_string(), Value::from(rdd));
            dev_obj.insert("du_bytes".to_string(), Value::from(rdu));
            dev_obj.insert("pd_bytes".to_string(), Value::from(rpd));
            dev_obj.insert("pu_bytes".to_string(), Value::from(rpu));
            dev_obj.insert("mins".to_string(), Value::from(rm));
            dev_obj.insert("apps".to_string(), Value::Array(inner_vals));
            dev_obj.insert(
                "mac".to_string(),
                d_mac.map(Value::String).unwrap_or(Value::Null),
            );
            let d_name_eff = d_name.or_else(|| {
                ing_m
                    .as_ref()
                    .filter(|m| !m.name.is_empty())
                    .map(|m| m.name.clone())
            });
            dev_obj.insert(
                "name".to_string(),
                d_name_eff.map(Value::String).unwrap_or(Value::Null),
            );
            dev_obj.insert(
                "vendor".to_string(),
                d_vendor
                    .map(|s| Value::String(s.to_string()))
                    .unwrap_or(Value::Null),
            );
            if detail {
                dev_obj.insert(
                    "ingress".to_string(),
                    Value::String(ing_m.as_ref().map(|m| m.ingress).unwrap_or("").to_string()),
                );
                dev_obj.insert(
                    "ingress_tag".to_string(),
                    Value::String(ing_m.as_ref().map(|m| m.tag).unwrap_or("").to_string()),
                );
            }
            devs_rows.push((rb, sort_ip, Value::Object(dev_obj)));
        }

        devs_rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let dev_out: Vec<Value> = devs_rows.into_iter().map(|(_, _, v)| v).collect();

        let mut per_app_obj = Map::new();
        for (app_name, mut list) in per_app_raw {
            list.sort_by(|a, b| b.bytes().cmp(&a.bytes()).then_with(|| a.ip().cmp(b.ip())));
            per_app_obj.insert(
                app_name,
                Value::Array(list.into_iter().map(PerAppItem::into_value).collect()),
            );
        }

        // Top-level proxy groups; verbose `nodes` and `hosts` only emitted when `detail=true`.
        let proxy_hm: HashMap<String, u64> = ledger.proxy.clone().into_iter().collect();
        let (proxy_list, proxy_total) = ranked_counts(&proxy_hm, "group");
        let mut avail_set: BTreeSet<String> = BTreeSet::new();
        for dk in ledger.days.keys() {
            if valid_strict_day(dk).is_some() {
                avail_set.insert(dk.clone());
            }
        }
        for dk in self.history_db_distinct_days() {
            if valid_strict_day(&dk).is_some() {
                avail_set.insert(dk);
            }
        }
        if valid_strict_day(&today).is_some() {
            avail_set.insert(today.clone());
        }
        let avail_days: Vec<String> = avail_set.into_iter().collect();
        let requested_start_day = if range == "all" {
            avail_days.first().cloned().unwrap_or_else(|| today.clone())
        } else {
            effective_range.start_day.clone()
        };

        let mut out = Map::new();
        out.insert("success".to_string(), Value::Bool(true));
        out.insert("running".to_string(), Value::Bool(true));
        out.insert("day".to_string(), Value::String(today.clone()));
        out.insert("range".to_string(), Value::String(range.to_string()));
        out.insert(
            "avail_days".to_string(),
            Value::Array(avail_days.into_iter().map(Value::String).collect()),
        );
        out.insert("apps".to_string(), Value::Array(apps_out));
        out.insert("dev".to_string(), Value::Array(dev_out));
        out.insert("per_app".to_string(), Value::Object(per_app_obj));
        out.insert("proxy".to_string(), Value::Array(proxy_list.clone()));
        out.insert("proxy_total".to_string(), Value::from(proxy_total));
        out.insert("total_bytes".to_string(), Value::from(total_b));
        out.insert("total_up_bytes".to_string(), Value::from(total_u));
        out.insert("total_dn_bytes".to_string(), Value::from(total_d));
        out.insert("total_mins".to_string(), Value::from(total_m));
        out.insert(
            "hourly_available".to_string(),
            Value::Bool(hourly_available),
        );
        out.insert(
            "granularity".to_string(),
            Value::String(
                if apply_hour_filter {
                    "hour"
                } else {
                    "day"
                }
                .to_string(),
            ),
        );
        out.insert(
            "fallback_daily_only".to_string(),
            Value::Bool(fallback_daily_only),
        );
        out.insert(
            "hourly_days".to_string(),
            Value::from(hourly_days as u64),
        );
        out.insert(
            "requested_start".to_string(),
            Value::String(format_range_bound(
                &requested_start_day,
                effective_range.start_hour,
                effective_range.requested_hour,
            )),
        );
        out.insert(
            "requested_end".to_string(),
            Value::String(format_range_bound(
                &effective_range.end_day,
                effective_range.end_hour,
                effective_range.requested_hour,
            )),
        );
        if detail {
            let node_hm: HashMap<String, u64> = ledger.node.clone().into_iter().collect();
            let (nodes_list, _) = ranked_counts(&node_hm, "node");
            let (hosts_out, hosts_total, hosts_truncated) = build_hosts_detail_ledger(&ledger.ph);
            out.insert("nodes".to_string(), Value::Array(nodes_list));
            out.insert("hosts".to_string(), Value::Array(hosts_out));
            out.insert("hosts_total".to_string(), Value::from(hosts_total));
            out.insert("hosts_truncated".to_string(), Value::Bool(hosts_truncated));
        }
        if range == "custom" {
            out.insert(
                "start".to_string(),
                Value::String(format_range_bound(
                    &effective_range.start_day,
                    effective_range.start_hour,
                    effective_range.requested_hour,
                )),
            );
            out.insert(
                "end".to_string(),
                Value::String(format_range_bound(
                    &effective_range.end_day,
                    effective_range.end_hour,
                    effective_range.requested_hour,
                )),
            );
        }
        Value::Object(out)
    }

    /// M2 Read-Only RPC: `appendpoints`
    pub(crate) fn rpc_appendpoints(&self, params: &Value) -> Value {
        let cname = param_str(params, "app", "").trim().to_string();
        if cname.is_empty() {
            return json!({
                "success": false,
                "running": true,
                "error": "missing app",
            });
        }
        let req_ip = param_str(params, "ip", "").trim().to_string();
        let req_mac = normalize_mac(&param_str(params, "mac", "")).unwrap_or_default();
        let now = now_unix_secs();
        let today = format_local_day(now as i64);

        // Stream-parse apps.json retaining ONLY the requested app.
        let matched_app = stream_find_app(&self.state_path("apps.json"), &cname, false);
        let canon_app = matched_app
            .as_ref()
            .map(|a| a.name.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| cname.clone());
        let app_class = matched_app
            .as_ref()
            .map(|a| a.class.clone())
            .unwrap_or_default();
        let app_lc = canon_app.to_ascii_lowercase();

        let mut sigs_out: Vec<String> = Vec::new();
        let mut seen_sig: HashSet<String> = HashSet::new();
        if let Some(ref app) = matched_app {
            for sg_maybe in &app.sigs {
                if sigs_out.len() >= MAX_META_LIST {
                    break;
                }
                let Some(sg) = sg_maybe.0.as_ref() else {
                    continue;
                };
                let mut val = sg.host.trim().to_string();
                if val.is_empty() {
                    val = sg.ip.trim().to_string();
                }
                let dp = sg.dport.trim();
                if val.is_empty() && !dp.is_empty() {
                    let pr = sg.proto.trim();
                    val = if pr.is_empty() {
                        dp.to_string()
                    } else {
                        format!("{pr}:{dp}")
                    };
                }
                if !val.is_empty() && seen_sig.insert(val.clone()) {
                    sigs_out.push(val);
                }
            }
        }

        // Stream-parse app_ips.json retaining ONLY requested app's learned IPs (<= 30).
        let learned_ips =
            stream_find_app_ips(&self.state_path("app_ips.json"), &cname, &canon_app);

        let lookup = DeviceLookup::build(self);
        let ledger = self.load_ledger_merged_range(&today, None, None);

        let mut resolved_ip = req_ip;
        let mut resolved_mac = req_mac.clone();
        if resolved_mac.is_empty() && !resolved_ip.is_empty() {
            if let Some(m) = lookup.ip_to_mac.get(&resolved_ip) {
                resolved_mac = m.clone();
            }
        }
        if resolved_ip.is_empty() && !resolved_mac.is_empty() {
            if let Some(ip) = lookup.mac_to_ip.get(&resolved_mac) {
                resolved_ip = ip.clone();
            }
        }
        if resolved_ip.is_empty() && !resolved_mac.is_empty() {
            let mut best_day = String::new();
            for (dk, day) in &ledger.days {
                if dk.as_str() < best_day.as_str() {
                    continue;
                }
                for (key, id) in &day.devs {
                    let dmac = normalize_mac(&id.mac).or_else(|| normalize_mac(key));
                    if dmac.as_deref() == Some(resolved_mac.as_str()) {
                        let dip = id.ip.trim();
                        if !dip.is_empty() {
                            resolved_ip = dip.to_string();
                            best_day = dk.clone();
                        }
                    }
                }
            }
        }

        let is_dev_mode = !resolved_ip.is_empty() || !req_mac.is_empty();
        let filter_ip_opt = (is_dev_mode && !resolved_ip.is_empty()).then_some(resolved_ip.as_str());
        let devs_map = if is_dev_mode && resolved_ip.is_empty() {
            HashMap::new()
        } else {
            stream_app_dests(
                &self.tmp_path("zora-app-dests.json"),
                &today,
                &canon_app,
                filter_ip_opt,
            )
        };

        struct EpOut {
            key: String,
            host: String,
            ips: Vec<String>,
            direct_bytes: u64,
            proxy_bytes: u64,
            up_bytes: u64,
            dn_bytes: u64,
            dd_bytes: u64,
            du_bytes: u64,
            pd_bytes: u64,
            pu_bytes: u64,
            up_bps: u64,
            dn_bps: u64,
            hits: u64,
            last_ts: u64,
            outbound: String,
            dev_count: usize,
        }

        struct DevAgg {
            ip: String,
            mac: String,
            bytes: u64,
            direct_bytes: u64,
            proxy_bytes: u64,
            up_bytes: u64,
            dn_bytes: u64,
            dd_bytes: u64,
            du_bytes: u64,
            pd_bytes: u64,
            pu_bytes: u64,
            up_bps: u64,
            dn_bps: u64,
            endpoints_count: usize,
            last_ts: u64,
        }

        let (mut total_direct, mut total_proxy) = (0u64, 0u64);
        let (mut total_up, mut total_dn) = (0u64, 0u64);
        let (mut total_dd, mut total_du, mut total_pd, mut total_pu) = (0u64, 0u64, 0u64, 0u64);

        let mut endpoints_vec: Vec<EpOut> = Vec::new();
        let mut devices_vec: Vec<Value> = Vec::new();

        if is_dev_mode {
            if let Some(epmap) = devs_map.get(&resolved_ip) {
                for (key, rec_maybe) in epmap {
                    let Some(rec) = rec_maybe.0.as_ref() else {
                        continue;
                    };
                    let mut ips = Vec::new();
                    merge_ips_dedup(&mut ips, &rec.ips, MAX_DEST_IPS);
                    total_direct = total_direct.saturating_add(rec.d);
                    total_proxy = total_proxy.saturating_add(rec.p);
                    total_up = total_up.saturating_add(rec.u);
                    total_dn = total_dn.saturating_add(rec.dn);
                    total_dd = total_dd.saturating_add(rec.dd);
                    total_du = total_du.saturating_add(rec.du);
                    total_pd = total_pd.saturating_add(rec.pd);
                    total_pu = total_pu.saturating_add(rec.pu);

                    endpoints_vec.push(EpOut {
                        key: key.clone(),
                        host: rec.h.clone(),
                        ips,
                        direct_bytes: rec.d,
                        proxy_bytes: rec.p,
                        up_bytes: rec.u,
                        dn_bytes: rec.dn,
                        dd_bytes: rec.dd,
                        du_bytes: rec.du,
                        pd_bytes: rec.pd,
                        pu_bytes: rec.pu,
                        up_bps: 0,
                        dn_bps: 0,
                        hits: rec.n,
                        last_ts: rec.t,
                        outbound: rec.g.clone(),
                        dev_count: 1,
                    });
                }
            }
        } else {
            let mut ep_agg: HashMap<String, EpOut> = HashMap::new();
            let mut dev_agg: HashMap<String, DevAgg> = HashMap::new();

            for (dip, epmap) in &devs_map {
                let dr = dev_agg.entry(dip.clone()).or_insert_with(|| DevAgg {
                    ip: dip.clone(),
                    mac: lookup.ip_to_mac.get(dip).cloned().unwrap_or_default(),
                    bytes: 0,
                    direct_bytes: 0,
                    proxy_bytes: 0,
                    up_bytes: 0,
                    dn_bytes: 0,
                    dd_bytes: 0,
                    du_bytes: 0,
                    pd_bytes: 0,
                    pu_bytes: 0,
                    up_bps: 0,
                    dn_bps: 0,
                    endpoints_count: 0,
                    last_ts: 0,
                });

                for (key, rec_maybe) in epmap {
                    let Some(rec) = rec_maybe.0.as_ref() else {
                        continue;
                    };
                    dr.direct_bytes = dr.direct_bytes.saturating_add(rec.d);
                    dr.proxy_bytes = dr.proxy_bytes.saturating_add(rec.p);
                    dr.bytes = dr.bytes.saturating_add(rec.d.saturating_add(rec.p));
                    dr.up_bytes = dr.up_bytes.saturating_add(rec.u);
                    dr.dn_bytes = dr.dn_bytes.saturating_add(rec.dn);
                    dr.dd_bytes = dr.dd_bytes.saturating_add(rec.dd);
                    dr.du_bytes = dr.du_bytes.saturating_add(rec.du);
                    dr.pd_bytes = dr.pd_bytes.saturating_add(rec.pd);
                    dr.pu_bytes = dr.pu_bytes.saturating_add(rec.pu);
                    dr.endpoints_count += 1;
                    dr.last_ts = dr.last_ts.max(rec.t);

                    let cur = ep_agg.entry(key.clone()).or_insert_with(|| EpOut {
                        key: key.clone(),
                        host: rec.h.clone(),
                        ips: Vec::new(),
                        direct_bytes: 0,
                        proxy_bytes: 0,
                        up_bytes: 0,
                        dn_bytes: 0,
                        dd_bytes: 0,
                        du_bytes: 0,
                        pd_bytes: 0,
                        pu_bytes: 0,
                        up_bps: 0,
                        dn_bps: 0,
                        hits: 0,
                        last_ts: 0,
                        outbound: String::new(),
                        dev_count: 0,
                    });
                    if cur.host.is_empty() && !rec.h.is_empty() {
                        cur.host = rec.h.clone();
                    }
                    cur.direct_bytes = cur.direct_bytes.saturating_add(rec.d);
                    cur.proxy_bytes = cur.proxy_bytes.saturating_add(rec.p);
                    cur.up_bytes = cur.up_bytes.saturating_add(rec.u);
                    cur.dn_bytes = cur.dn_bytes.saturating_add(rec.dn);
                    cur.dd_bytes = cur.dd_bytes.saturating_add(rec.dd);
                    cur.du_bytes = cur.du_bytes.saturating_add(rec.du);
                    cur.pd_bytes = cur.pd_bytes.saturating_add(rec.pd);
                    cur.pu_bytes = cur.pu_bytes.saturating_add(rec.pu);
                    cur.hits = cur.hits.saturating_add(rec.n);
                    cur.dev_count += 1;
                    if rec.t >= cur.last_ts {
                        cur.last_ts = rec.t;
                        if !rec.g.is_empty() {
                            cur.outbound = rec.g.clone();
                        }
                    } else if cur.outbound.is_empty() && !rec.g.is_empty() {
                        cur.outbound = rec.g.clone();
                    }
                    if cur.ips.len() < MAX_DEST_IPS {
                        merge_ips_dedup(&mut cur.ips, &rec.ips, MAX_DEST_IPS);
                    }
                }
            }

            // Merge today's unified ledger device totals into dev_agg (global mode).
            // Values come from the exact same ledger rows as `appstats` (no max/drift merge).
            if let Some(day) = ledger.days.get(&today) {
                let today_rows = day.device_rows();
                for (dkey, amap) in today_rows {
                    let ident = day.devs.get(&dkey).cloned().unwrap_or_default();
                    let Some(arow) = amap.get(&canon_app).or_else(|| {
                        amap.iter()
                            .find(|(k, _)| k.to_ascii_lowercase() == app_lc)
                            .map(|(_, v)| v)
                    }) else {
                        continue;
                    };
                    if arow.b == 0 {
                        continue;
                    }
                    let mut dip = ident.ip.trim().to_string();
                    let mut dmac = normalize_mac(&ident.mac)
                        .or_else(|| normalize_mac(&dkey))
                        .unwrap_or_default();
                    if dip.is_empty() && !dmac.is_empty() {
                        dip = lookup.mac_to_ip.get(&dmac).cloned().unwrap_or_default();
                    }
                    if dmac.is_empty() && !dip.is_empty() {
                        dmac = lookup.ip_to_mac.get(&dip).cloned().unwrap_or_default();
                    }
                    let akey = if !dip.is_empty() {
                        dip.clone()
                    } else {
                        dmac.clone()
                    };
                    if akey.is_empty() {
                        continue;
                    }
                    let last_ts = day
                        .lasts
                        .get(&dkey)
                        .and_then(|m| m.get(&canon_app))
                        .copied()
                        .unwrap_or(0);
                    match dev_agg.get_mut(&akey) {
                        None => {
                            dev_agg.insert(
                                akey,
                                DevAgg {
                                    ip: dip,
                                    mac: dmac,
                                    bytes: arow.b,
                                    direct_bytes: arow.dd.saturating_add(arow.du),
                                    proxy_bytes: arow.pd.saturating_add(arow.pu),
                                    up_bytes: arow.u,
                                    dn_bytes: arow.d,
                                    dd_bytes: arow.dd,
                                    du_bytes: arow.du,
                                    pd_bytes: arow.pd,
                                    pu_bytes: arow.pu,
                                    up_bps: 0,
                                    dn_bps: 0,
                                    endpoints_count: 0,
                                    last_ts,
                                },
                            );
                        }
                        Some(dr) => {
                            if dr.mac.is_empty() && !dmac.is_empty() {
                                dr.mac = dmac;
                            }
                            // Match the unified source exactly; do not take max across old files.
                            dr.bytes = arow.b;
                            dr.up_bytes = arow.u;
                            dr.dn_bytes = arow.d;
                            dr.dd_bytes = arow.dd;
                            dr.du_bytes = arow.du;
                            dr.pd_bytes = arow.pd;
                            dr.pu_bytes = arow.pu;
                            dr.direct_bytes = arow.dd.saturating_add(arow.du);
                            dr.proxy_bytes = arow.pd.saturating_add(arow.pu);
                            dr.last_ts = dr.last_ts.max(last_ts);
                        }
                    }
                }
            }

            for (_, ep) in ep_agg {
                total_direct = total_direct.saturating_add(ep.direct_bytes);
                total_proxy = total_proxy.saturating_add(ep.proxy_bytes);
                total_up = total_up.saturating_add(ep.up_bytes);
                total_dn = total_dn.saturating_add(ep.dn_bytes);
                total_dd = total_dd.saturating_add(ep.dd_bytes);
                total_du = total_du.saturating_add(ep.du_bytes);
                total_pd = total_pd.saturating_add(ep.pd_bytes);
                total_pu = total_pu.saturating_add(ep.pu_bytes);
                endpoints_vec.push(ep);
            }

            let mut dev_list: Vec<DevAgg> = dev_agg.into_values().collect();
            dev_list.sort_by(|a, b| {
                let ra = a.up_bps.saturating_add(a.dn_bps);
                let rb = b.up_bps.saturating_add(b.dn_bps);
                rb.cmp(&ra)
                    .then_with(|| b.bytes.cmp(&a.bytes))
                    .then_with(|| b.last_ts.cmp(&a.last_ts))
                    .then_with(|| a.ip.cmp(&b.ip))
            });
            let tunnel_ing_dev = self.tunnel_ingress_snapshot();
            for dr in dev_list {
                let ing_m = tunnel_ing_dev.match_ip(&dr.ip);
                let dmac = if !dr.mac.is_empty() {
                    dr.mac
                } else if !dr.ip.is_empty() {
                    lookup.ip_to_mac.get(&dr.ip).cloned().unwrap_or_default()
                } else {
                    String::new()
                };
                let mut name = lookup.resolve_display_name(&dr.ip, &dmac);
                if name.is_empty() || name == dr.ip {
                    if let Some(m) = ing_m.as_ref().filter(|m| !m.name.is_empty()) {
                        name = m.name.clone();
                    }
                }
                let active = (dr.up_bps + dr.dn_bps) > 0
                    || (dr.last_ts > 0 && now.abs_diff(dr.last_ts) <= DEST_ACTIVE_SEC);
                devices_vec.push(json!({
                    "ip": dr.ip,
                    "mac": dmac,
                    "name": name,
                    "bytes": dr.bytes,
                    "direct_bytes": dr.direct_bytes,
                    "proxy_bytes": dr.proxy_bytes,
                    "up_bytes": dr.up_bytes,
                    "dn_bytes": dr.dn_bytes,
                    "dd_bytes": dr.dd_bytes,
                    "du_bytes": dr.du_bytes,
                    "pd_bytes": dr.pd_bytes,
                    "pu_bytes": dr.pu_bytes,
                    "up_bps": dr.up_bps,
                    "dn_bps": dr.dn_bps,
                    "endpoints_count": dr.endpoints_count,
                    "last_ts": dr.last_ts,
                    "active": active,
                    "ingress": ing_m.as_ref().map(|m| m.ingress).unwrap_or(""),
                    "ingress_tag": ing_m.as_ref().map(|m| m.tag).unwrap_or(""),
                }));
            }
        }

        endpoints_vec.sort_by(|a, b| {
            let ra = a.up_bps.saturating_add(a.dn_bps);
            let rb = b.up_bps.saturating_add(b.dn_bps);
            let ba = a.direct_bytes.saturating_add(a.proxy_bytes);
            let bb = b.direct_bytes.saturating_add(b.proxy_bytes);
            rb.cmp(&ra)
                .then_with(|| bb.cmp(&ba))
                .then_with(|| b.last_ts.cmp(&a.last_ts))
                .then_with(|| a.key.cmp(&b.key))
        });
        endpoints_vec.truncate(MAX_GLOBAL_DESTS);

        // Apply GeoIP strictly AFTER capping endpoints (<=60) and learned_ips (<=30).
        let mut ip_geos = Map::new();
        let mut seen_geo: HashMap<String, String> = HashMap::new();
        let mut add_geo = |raw: &str| {
            let cip = clean_geo_ip(raw);
            if cip.is_empty() || cip.parse::<IpAddr>().is_err() || is_private_or_special_ip(&cip) {
                return;
            }
            let g = seen_geo
                .entry(cip.clone())
                .or_insert_with(|| self.geoip.short(&cip).trim().to_string())
                .clone();
            if !g.is_empty() {
                ip_geos.insert(cip.clone(), Value::String(g.clone()));
                if raw != cip {
                    ip_geos.insert(raw.to_string(), Value::String(g));
                }
            }
        };
        for ep in &endpoints_vec {
            add_geo(&ep.key);
            for rip in &ep.ips {
                add_geo(rip);
            }
        }
        for lip in &learned_ips {
            add_geo(lip);
        }

        let endpoints_out: Vec<Value> = endpoints_vec
            .into_iter()
            .map(|ep| {
                let bytes = ep.direct_bytes.saturating_add(ep.proxy_bytes);
                let active = (ep.up_bps + ep.dn_bps) > 0
                    || (ep.last_ts > 0 && now.abs_diff(ep.last_ts) <= DEST_ACTIVE_SEC);
                json!({
                    "key": ep.key,
                    "host": ep.host,
                    "ips": ep.ips,
                    "bytes": bytes,
                    "direct_bytes": ep.direct_bytes,
                    "proxy_bytes": ep.proxy_bytes,
                    "up_bytes": ep.up_bytes,
                    "dn_bytes": ep.dn_bytes,
                    "dd_bytes": ep.dd_bytes,
                    "du_bytes": ep.du_bytes,
                    "pd_bytes": ep.pd_bytes,
                    "pu_bytes": ep.pu_bytes,
                    "up_bps": ep.up_bps,
                    "dn_bps": ep.dn_bps,
                    "hits": ep.hits,
                    "last_ts": ep.last_ts,
                    "active": active,
                    "outbound": ep.outbound,
                    "dev_count": ep.dev_count,
                })
            })
            .collect();

        json!({
            "success": true,
            "running": true,
            "app": canon_app,
            "app_class": app_class,
            "app_display": canon_app,
            "ip": resolved_ip,
            "mac": resolved_mac,
            "total_bytes": total_direct.saturating_add(total_proxy),
            "direct_bytes": total_direct,
            "proxy_bytes": total_proxy,
            "up_bytes": total_up,
            "dn_bytes": total_dn,
            "dd_bytes": total_dd,
            "du_bytes": total_du,
            "pd_bytes": total_pd,
            "pu_bytes": total_pu,
            "up_bps": 0,
            "dn_bps": 0,
            "endpoints": endpoints_out,
            "devices": devices_vec,
            "sigs": sigs_out,
            "learned_ips": learned_ips,
            "ip_geos": Value::Object(ip_geos),
        })
    }

    /// M2 Read-Only RPC: `devapps`
    pub(crate) fn rpc_devapps(&self, params: &Value) -> Value {
        let range_raw = param_str(params, "range", "today");
        let range = match range_raw.as_str() {
            "yesterday" => "yesterday",
            "week" => "week",
            _ => "today",
        };
        let now = now_unix_secs();
        let now_i64 = now as i64;
        let today = format_local_day(now_i64);
        let yday = shift_day(&today, 1).unwrap_or_else(|| format_local_day(now_i64 - 86_400));
        let week_cutoff = crate::app_ledger::shift_day(&today, 6)
            .unwrap_or_else(|| today.clone());
        let (start_day, end_day) = match range {
            "yesterday" => (yday.as_str(), yday.as_str()),
            "week" => (week_cutoff.as_str(), today.as_str()),
            _ => (today.as_str(), today.as_str()),
        };
        let ledger = self.load_ledger_merged_range(&today, Some(start_day), Some(end_day));
        let lookup = DeviceLookup::build(self);

        let mut resolved_mac = normalize_mac(&param_str(params, "mac", "")).unwrap_or_default();
        let mut resolved_ip = param_str(params, "ip", "").trim().to_string();
        if resolved_mac.is_empty() && !resolved_ip.is_empty() {
            resolved_mac = lookup
                .ip_to_mac
                .get(&resolved_ip)
                .cloned()
                .unwrap_or_default();
        }
        if resolved_ip.is_empty() && !resolved_mac.is_empty() {
            resolved_ip = lookup
                .mac_to_ip
                .get(&resolved_mac)
                .cloned()
                .unwrap_or_default();
        }
        if resolved_mac.is_empty() || resolved_ip.is_empty() {
            let mut best_day = String::new();
            for (dk, day) in &ledger.days {
                if dk.as_str() < best_day.as_str() {
                    continue;
                }
                for (key, id) in &day.devs {
                    let dmac = normalize_mac(&id.mac).or_else(|| normalize_mac(key));
                    if !resolved_mac.is_empty() {
                        if dmac.as_deref() == Some(resolved_mac.as_str()) && !id.ip.trim().is_empty() {
                            resolved_ip = id.ip.trim().to_string();
                            best_day = dk.clone();
                        }
                    } else if !resolved_ip.is_empty() && id.ip.trim() == resolved_ip {
                        if let Some(nm) = dmac {
                            resolved_mac = nm;
                            best_day = dk.clone();
                        }
                    }
                }
            }
        }

        let resolved_name = lookup.resolve_display_name(&resolved_ip, &resolved_mac);
        let mut target_days: Vec<String> = Vec::new();
        match range {
            "yesterday" => target_days.push(yday.clone()),
            "week" => {
                for dk in ledger.days.keys() {
                    if dk.as_str() >= week_cutoff.as_str() && dk.as_str() <= today.as_str() {
                        target_days.push(dk.clone());
                    }
                }
                target_days.sort();
            }
            _ => target_days.push(today.clone()),
        }

        #[derive(Default)]
        struct AppAgg {
            b: u64,
            u: u64,
            d: u64,
            dd: u64,
            du: u64,
            pd: u64,
            pu: u64,
            m: u64,
            last: u64,
        }

        #[derive(Default)]
        struct HourAgg {
            b: u64,
            u: u64,
            d: u64,
            dd: u64,
            du: u64,
            pd: u64,
            pu: u64,
            m: u64,
        }

        let mut agg_apps: HashMap<String, AppAgg> = HashMap::new();
        let mut agg_hours: [HashMap<String, HourAgg>; 24] = std::array::from_fn(|_| HashMap::new());
        let mut hourly_available = true;

        for dk in &target_days {
            let Some(day) = ledger.days.get(dk) else {
                continue;
            };
            let mut matched_keys: Vec<String> = Vec::new();
            for (key, id) in &day.devs {
                let dmac = normalize_mac(&id.mac).or_else(|| normalize_mac(key));
                let match_mac = !resolved_mac.is_empty()
                    && dmac.as_deref() == Some(resolved_mac.as_str());
                let match_ip = !resolved_ip.is_empty()
                    && id.ip.trim() == resolved_ip.as_str()
                    && (resolved_mac.is_empty() || dmac.is_none());
                if (match_mac || match_ip) && !matched_keys.iter().any(|k| k == key) {
                    matched_keys.push(key.clone());
                }
            }
            if !day.is_hourly() {
                if matched_keys.is_empty() {
                    continue;
                }
                hourly_available = false;
            }
            for key in matched_keys {
                let row_last = day.lasts.get(&key);
                if !day.is_hourly() {
                    if let Some(apps) = day.daily.get(&key) {
                        for (app, row) in apps {
                            let a = agg_apps.entry(app.clone()).or_default();
                            a.b = a.b.saturating_add(row.b);
                            a.u = a.u.saturating_add(row.u);
                            a.d = a.d.saturating_add(row.d);
                            a.dd = a.dd.saturating_add(row.dd);
                            a.du = a.du.saturating_add(row.du);
                            a.pd = a.pd.saturating_add(row.pd);
                            a.pu = a.pu.saturating_add(row.pu);
                            a.m = a.m.saturating_add(row.m);
                            if let Some(ts) = row_last.and_then(|m| m.get(app)).copied() {
                                a.last = a.last.max(ts);
                            }
                        }
                    }
                    continue;
                }
                for (hh, hmap) in &day.hours {
                    let Ok(hidx) = hh.parse::<usize>() else {
                        continue;
                    };
                    if hidx >= 24 {
                        continue;
                    }
                    let Some(apps) = hmap.get(&key) else {
                        continue;
                    };
                    let dst_h = &mut agg_hours[hidx];
                    for (app, row) in apps {
                        let m = row.m.min(60);
                        let a = agg_apps.entry(app.clone()).or_default();
                        a.b = a.b.saturating_add(row.b);
                        a.u = a.u.saturating_add(row.u);
                        a.d = a.d.saturating_add(row.d);
                        a.dd = a.dd.saturating_add(row.dd);
                        a.du = a.du.saturating_add(row.du);
                        a.pd = a.pd.saturating_add(row.pd);
                        a.pu = a.pu.saturating_add(row.pu);
                        a.m = a.m.saturating_add(m);
                        if let Some(ts) = row_last.and_then(|m| m.get(app)).copied() {
                            a.last = a.last.max(ts);
                        }
                        let cur = dst_h.entry(app.clone()).or_default();
                        cur.b = cur.b.saturating_add(row.b);
                        cur.u = cur.u.saturating_add(row.u);
                        cur.d = cur.d.saturating_add(row.d);
                        cur.dd = cur.dd.saturating_add(row.dd);
                        cur.du = cur.du.saturating_add(row.du);
                        cur.pd = cur.pd.saturating_add(row.pd);
                        cur.pu = cur.pu.saturating_add(row.pu);
                        cur.m = cur.m.saturating_add(m);
                    }
                }
            }
        }
        let n_days = target_days.len().max(1) as u64;
        let max_range_mins = 1440 * n_days;
        let max_hour_mins = 60 * n_days;

        // Attach QoS / block rules from state/app_qos.json.
        struct DevRule {
            blocked: bool,
            dscp: Option<String>,
            rule_id: Option<Value>,
            schedule: Option<NormalizedSchedule>,
            exact: bool,
        }

        let qos_doc: AppQosDoc =
            read_json_typed(&self.state_path("app_qos.json")).unwrap_or_default();
        let mut dev_rule_by_app: HashMap<String, DevRule> = HashMap::new();
        let mut global_block_by_app: HashSet<String> = HashSet::new();

        for r_maybe in qos_doc.rules {
            let Some(r) = r_maybe.0 else { continue };
            if r.app.is_empty() {
                continue;
            }
            let rip = r.ip.trim();
            if rip.is_empty() {
                if r.action == "block" {
                    global_block_by_app.insert(r.app);
                }
            } else if !resolved_ip.is_empty() {
                let exact = rip == resolved_ip;
                if exact || (rip.contains('/') && ip_matches_cidr(&resolved_ip, rip)) {
                    let replace = match dev_rule_by_app.get(&r.app) {
                        None => true,
                        Some(prev) => exact && !prev.exact,
                    };
                    if replace {
                        let is_blk = r.action == "block";
                        let dscp = if !is_blk {
                            Some(
                                r.dscp
                                    .filter(|s| !s.is_empty())
                                    .unwrap_or_else(|| "cs1".to_string()),
                            )
                        } else {
                            None
                        };
                        let schedule = if is_blk {
                            normalize_schedule(r.schedule.as_ref())
                        } else {
                            None
                        };
                        dev_rule_by_app.insert(
                            r.app,
                            DevRule {
                                blocked: is_blk,
                                dscp,
                                rule_id: r.id,
                                schedule,
                                exact,
                            },
                        );
                    }
                }
            }
        }

        for (app, rr) in &dev_rule_by_app {
            if rr.blocked {
                agg_apps.entry(app.clone()).or_default();
            }
        }

        let (mut total_bytes, mut total_up, mut total_dn, mut total_mins) = (0u64, 0u64, 0u64, 0u64);
        let (mut total_dd, mut total_du, mut total_pd, mut total_pu) = (0u64, 0u64, 0u64, 0u64);

        let mut app_items: Vec<(u64, u64, String, bool, Value)> = Vec::with_capacity(agg_apps.len());
        for (app, a) in agg_apps {
            let m = a.m.min(max_range_mins);
            total_bytes = total_bytes.saturating_add(a.b);
            total_up = total_up.saturating_add(a.u);
            total_dn = total_dn.saturating_add(a.d);
            total_dd = total_dd.saturating_add(a.dd);
            total_du = total_du.saturating_add(a.du);
            total_pd = total_pd.saturating_add(a.pd);
            total_pu = total_pu.saturating_add(a.pu);
            total_mins = total_mins.saturating_add(m);

            let active = a.last > 0 && now.abs_diff(a.last) <= ACTIVE_NOW_SEC;
            let rr = dev_rule_by_app.get(&app);
            let is_blk = rr.is_some_and(|x| x.blocked);
            let r_sched = if is_blk {
                rr.and_then(|x| x.schedule.as_ref())
            } else {
                None
            };
            let sched_json = r_sched.map(|s| {
                json!({
                    "start": s.start,
                    "stop": s.stop,
                    "days": s.days,
                })
            });
            let schedule_str = if is_blk {
                format_schedule(r_sched)
            } else {
                String::new()
            };
            let block_active = is_blk && is_schedule_active(r_sched, now_i64);
            let global_blocked = global_block_by_app.contains(&app);

            app_items.push((
                a.b,
                m,
                app.clone(),
                active,
                json!({
                    "name": app,
                    "bytes": a.b,
                    "up_bytes": a.u,
                    "dn_bytes": a.d,
                    "dd_bytes": a.dd,
                    "du_bytes": a.du,
                    "pd_bytes": a.pd,
                    "pu_bytes": a.pu,
                    "mins": m,
                    "last_ts": a.last,
                    "active": active,
                    "blocked": is_blk,
                    "global_blocked": global_blocked,
                    "dscp": rr.and_then(|x| x.dscp.as_deref()),
                    "rule_id": rr.and_then(|x| x.rule_id.as_ref()),
                    "schedule": sched_json,
                    "schedule_str": schedule_str,
                    "block_active": block_active,
                }),
            ));
        }

        total_mins = total_mins.min(max_range_mins);
        app_items.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| a.2.cmp(&b.2))
        });

        let mut active_now: Vec<String> = Vec::new();
        let mut apps_out: Vec<Value> = Vec::with_capacity(app_items.len());
        for (_, _, name, active, val) in app_items {
            if active {
                active_now.push(name);
            }
            apps_out.push(val);
        }

        let mut hours_out: Vec<Value> = Vec::with_capacity(24);
        for (h, hmap) in agg_hours.into_iter().enumerate() {
            let hh = format!("{h:02}");
            let (mut hb, mut hu, mut hd, mut hm) = (0u64, 0u64, 0u64, 0u64);
            let (mut hdd, mut hdu, mut hpd, mut hpu) = (0u64, 0u64, 0u64, 0u64);
            let mut h_apps: Vec<(u64, u64, String, Value)> = Vec::with_capacity(hmap.len());

            for (app, hrow) in hmap {
                let m = hrow.m.min(max_hour_mins);
                if hrow.b == 0 && m == 0 {
                    continue;
                }
                hb = hb.saturating_add(hrow.b);
                hu = hu.saturating_add(hrow.u);
                hd = hd.saturating_add(hrow.d);
                hdd = hdd.saturating_add(hrow.dd);
                hdu = hdu.saturating_add(hrow.du);
                hpd = hpd.saturating_add(hrow.pd);
                hpu = hpu.saturating_add(hrow.pu);
                hm = hm.saturating_add(m);
                h_apps.push((
                    hrow.b,
                    m,
                    app.clone(),
                    json!({
                        "name": app,
                        "bytes": hrow.b,
                        "up_bytes": hrow.u,
                        "dn_bytes": hrow.d,
                        "dd_bytes": hrow.dd,
                        "du_bytes": hrow.du,
                        "pd_bytes": hrow.pd,
                        "pu_bytes": hrow.pu,
                        "mins": m,
                    }),
                ));
            }
            h_apps.sort_by(|a, b| {
                b.0.cmp(&a.0)
                    .then_with(|| b.1.cmp(&a.1))
                    .then_with(|| a.2.cmp(&b.2))
            });
            let h_apps_vals: Vec<Value> = h_apps.into_iter().map(|(_, _, _, v)| v).collect();
            hours_out.push(json!({
                "hour": hh,
                "total_bytes": hb,
                "total_up_bytes": hu,
                "total_dn_bytes": hd,
                "total_dd_bytes": hdd,
                "total_du_bytes": hdu,
                "total_pd_bytes": hpd,
                "total_pu_bytes": hpu,
                "total_mins": hm.min(max_hour_mins),
                "apps": h_apps_vals,
            }));
        }

        json!({
            "success": true,
            "running": true,
            "ip": resolved_ip,
            "mac": resolved_mac,
            "name": resolved_name,
            "range": range,
            "hourly_available": hourly_available,
            "total_bytes": total_bytes,
            "total_up_bytes": total_up,
            "total_dn_bytes": total_dn,
            "total_dd_bytes": total_dd,
            "total_du_bytes": total_du,
            "total_pd_bytes": total_pd,
            "total_pu_bytes": total_pu,
            "total_mins": total_mins,
            "active_now": active_now,
            "apps": apps_out,
            "hours": hours_out,
        })
    }

    /// M2 Read-Only RPC: `siglist`
    pub(crate) fn rpc_siglist(&self, params: &Value) -> Value {
        let name = param_str(params, "name", "");
        let Some(app) = stream_find_app(&self.state_path("apps.json"), &name, true) else {
            return json!({
                "success": false,
                "running": true,
                "error": "no such app",
            });
        };

        let mut sigs_out: Vec<Value> = Vec::with_capacity(app.sigs.len());
        for (i, sg_maybe) in app.sigs.into_iter().enumerate() {
            let Some(sg) = sg_maybe.0 else { continue };
            let mut obj = Map::new();
            obj.insert("idx".to_string(), Value::from(i + 1));
            obj.insert("proto".to_string(), Value::String(sg.proto));
            obj.insert("dport".to_string(), Value::String(sg.dport));
            obj.insert("host".to_string(), Value::String(sg.host));
            obj.insert("ip".to_string(), Value::String(sg.ip));
            obj.insert("dict".to_string(), Value::String(sg.dict));
            if sg.manual {
                obj.insert("manual".to_string(), Value::Bool(true));
            }
            sigs_out.push(Value::Object(obj));
        }

        json!({
            "success": true,
            "running": true,
            "name": app.name,
            "class": app.class,
            "sigs": sigs_out,
            "excluded": app.excluded,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_dirs(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let id = TEST_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "zora_appid_{tag}_{}_{id}",
            std::process::id()
        ));
        let state = root.join("state");
        let tmp = root.join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        (root, state, tmp)
    }

    async fn make_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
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
    async fn test_rpc_applist_counts_custom_and_sort() {
        let (root, state, tmp) = temp_dirs("applist");
        fs::write(
            state.join("apps.json"),
            r#"{
                "seq": 3,
                "apps": [
                    {
                        "id": 1, "name": "YouTube", "class": "video",
                        "curated": true, "generic": false,
                        "sigs": [
                            {"host": "youtube.com", "proto": "tcp"},
                            {"host": "googlevideo.com", "manual": true}
                        ]
                    },
                    {
                        "id": 2, "name": "MyCustom", "class": "other",
                        "curated": false, "generic": false,
                        "sigs": [{"host": "my.example", "manual": true}]
                    },
                    {
                        "id": 3, "name": "FeedApp", "class": "web",
                        "curated": false, "generic": false, "feed": "geosite",
                        "sigs": [{"host": "feed.example"}]
                    }
                ]
            }"#,
        )
        .unwrap();
        fs::write(
            state.join("appstats.json"),
            r#"{
                "day": "2026-12-28",
                "apps": {"YouTube": 1000, "MyCustom": 5000, "FeedApp": 200},
                "apps_up": {"MyCustom": 1000},
                "apps_dn": {"MyCustom": 4000},
                "apps_4w": {"MyCustom": [100, 200, 3900, 800]}
            }"#,
        )
        .unwrap();

        let disp = make_dispatcher(&state, &tmp).await;
        let res = disp.rpc_applist();
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["day"], "2026-12-28");
        let apps = res["apps"].as_array().unwrap();
        assert_eq!(apps.len(), 3);
        // Sorted desc by bytes: MyCustom (5000) > YouTube (1000) > FeedApp (200)
        assert_eq!(apps[0]["name"], "MyCustom");
        assert_eq!(apps[0]["custom"], true);
        assert_eq!(apps[0]["sigs"], 1);
        assert_eq!(apps[0]["manual"], 1);
        assert_eq!(apps[0]["dd_bytes"], 100);
        assert_eq!(apps[0]["pu_bytes"], 800);

        assert_eq!(apps[1]["name"], "YouTube");
        assert_eq!(apps[1]["custom"], false);
        assert_eq!(apps[1]["curated"], true);
        assert_eq!(apps[1]["sigs"], 2);
        assert_eq!(apps[1]["manual"], 1);

        assert_eq!(apps[2]["name"], "FeedApp");
        assert_eq!(apps[2]["custom"], false);
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_ranges_ph_and_hosts_cap() {
        let (root, state, tmp) = temp_dirs("appstats");
        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let yday = format_local_day(now - 86_400);

        fs::write(
            state.join("names.json"),
            r#"{"aa:bb:cc:dd:ee:01": "LivingRoom-TV"}"#,
        )
        .unwrap();
        fs::write(
            state.join("known_devices.json"),
            r#"{"aa:bb:cc:dd:ee:01": {"last_ip": "192.168.1.50"}}"#,
        )
        .unwrap();

        let mut ph_entries = Vec::with_capacity(1005);
        ph_entries.push(
            r#""map.example": {"b": 99999, "n": {"HK-01": 60000, "JP-01": 39999}, "g": {"Proxy": 99999}}"#
                .to_string(),
        );
        ph_entries.push(
            r#""str.example": {"b": 88888, "n": "SG-01", "g": "Stream"}"#.to_string(),
        );
        for i in 0..1003 {
            ph_entries.push(format!(r#""h{i}.example": {{"b": {}, "n": "US-01"}}"#, i + 1));
        }

        let appstats = format!(
            r#"{{
                "day": "{today}",
                "apps": {{"YouTube": 3000, "Steam": 1000}},
                "apps_up": {{"YouTube": 500}},
                "apps_dn": {{"YouTube": 2500}},
                "apps_4w": {{"YouTube": [0, 0, 2500, 500]}},
                "low": {{"Steam": 100}},
                "dev": {{"192.168.1.50": {{"YouTube": 3000}}}},
                "dev_up": {{"192.168.1.50": {{"YouTube": 500}}}},
                "dev_dn": {{"192.168.1.50": {{"YouTube": 2500}}}},
                "dev_4w": {{"192.168.1.50": {{"YouTube": [0, 0, 2500, 500]}}}},
                "hist": {{
                    "{yday}": {{
                        "apps": {{"YouTube": 7000}},
                        "dev": {{"192.168.1.50": {{"YouTube": 7000}}}}
                    }}
                }},
                "proxy": {{"Proxy": 5000, "Stream": 2000}},
                "node": {{"HK-01": 4000, "SG-01": 3000}},
                "ph": {{{ph}}}
            }}"#,
            ph = ph_entries.join(",")
        );
        fs::write(state.join("appstats.json"), appstats).unwrap();

        let disp = make_dispatcher(&state, &tmp).await;

        // Default slim mode preserves all dashboard fields and omits verbose hosts/nodes bloat.
        let r_today = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(r_today["success"], true);
        assert_eq!(r_today["range"], "today");
        assert_eq!(r_today["apps"][0]["name"], "YouTube");
        assert_eq!(r_today["apps"][0]["bytes"], 3000);
        assert!(r_today["apps"][0].get("low").is_none());
        assert_eq!(r_today["dev"][0]["name"], "LivingRoom-TV");
        assert_eq!(r_today["dev"][0]["mac"], "aa:bb:cc:dd:ee:01");
        assert_eq!(r_today["dev"][0]["apps"][0]["name"], "YouTube");
        assert_eq!(r_today["dev"][0]["apps"][0]["bytes"], 3000);
        assert!(r_today["dev"][0]["apps"][0].get("up_bytes").is_none());
        assert_eq!(r_today["per_app"]["YouTube"][0]["ip"], "192.168.1.50");
        assert_eq!(r_today["per_app"]["YouTube"][0]["bytes"], 3000);
        assert!(r_today["per_app"]["YouTube"][0].get("name").is_none());
        assert_eq!(r_today["proxy_total"], 7000);
        assert!(r_today.get("hosts").is_none());
        assert!(r_today.get("hosts_total").is_none());
        assert!(r_today.get("hosts_truncated").is_none());
        assert!(r_today.get("nodes").is_none());

        // Explicit `detail: true` preserves full diagnostic hosts/nodes/per_app/low fields.
        let r_detail = disp.rpc_appstats(&json!({"range": "today", "detail": true}));
        assert_eq!(r_detail["success"], true);
        assert_eq!(r_detail["apps"][1]["low"], 100);
        assert_eq!(r_detail["dev"][0]["apps"][0]["up_bytes"], 500);
        assert_eq!(r_detail["per_app"]["YouTube"][0]["name"], "LivingRoom-TV");
        assert_eq!(r_detail["nodes"][0]["node"], "HK-01");
        assert_eq!(r_detail["hosts_total"], 1005);
        assert_eq!(r_detail["hosts_truncated"], true);
        assert_eq!(r_detail["hosts"].as_array().unwrap().len(), 1000);
        assert_eq!(r_detail["hosts"][0]["host"], "map.example");
        assert_eq!(r_detail["hosts"][0]["node"], "HK-01");
        assert_eq!(r_detail["hosts"][1]["host"], "str.example");
        assert_eq!(r_detail["hosts"][1]["node"], "SG-01");
        assert_eq!(r_detail["hosts"][1]["group"], "Stream");

        let r_yday = disp.rpc_appstats(&json!({"range": "yesterday"}));
        assert_eq!(r_yday["apps"][0]["bytes"], 7000);

        let r_week = disp.rpc_appstats(&json!({"range": "week"}));
        assert_eq!(r_week["apps"][0]["bytes"], 10000);

        let r_7d = disp.rpc_appstats(&json!({"range": "7d"}));
        assert_eq!(r_7d["range"], "week");
        assert_eq!(r_7d["apps"][0]["bytes"], 10000);

        // avail_days sorted ascending, unique, includes hist + st.day + today
        let avail: Vec<&str> = r_today["avail_days"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(avail, vec![yday.as_str(), today.as_str()]);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_default_slim_payload_compact_and_schema_complete() {
        let (root, state, tmp) = temp_dirs("appstats-slim");
        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let hist_days: Vec<String> = (1..=5)
            .rev()
            .map(|d| format_local_day(now - d * 86_400))
            .collect();

        let mut names = Map::new();
        let mut known = Map::new();
        let mut apps_map = Map::new();
        let mut apps_up = Map::new();
        let mut apps_dn = Map::new();
        let mut apps_4w = Map::new();
        let mut dev_map = Map::new();
        let mut dev_up = Map::new();
        let mut dev_dn = Map::new();
        let mut dev_4w = Map::new();

        // 12 active apps + 1 zero-byte stale entry across 10 devices.
        let app_names: Vec<String> = (0..12).map(|i| format!("App{i:02}")).collect();
        for (ai, aname) in app_names.iter().enumerate() {
            let per_dev = (ai as u64 + 1) * 10_000;
            apps_map.insert(aname.clone(), json!(per_dev * 10));
            apps_up.insert(aname.clone(), json!(per_dev * 2));
            apps_dn.insert(aname.clone(), json!(per_dev * 8));
            apps_4w.insert(
                aname.clone(),
                json!([per_dev * 3, per_dev, per_dev * 5, per_dev]),
            );
        }
        apps_map.insert("ZeroStaleApp".to_string(), json!(0));

        for di in 0..10usize {
            let mac = format!("aa:bb:cc:dd:00:{di:02x}");
            let ip = format!("192.168.1.{}", 20 + di);
            names.insert(mac.clone(), json!(format!("Device-{di}")));
            known.insert(mac, json!({"last_ip": ip}));

            let mut dm = Map::new();
            let mut du = Map::new();
            let mut dd = Map::new();
            let mut d4 = Map::new();
            for (ai, aname) in app_names.iter().enumerate() {
                let b = (ai as u64 + 1) * 10_000 + di as u64 * 100;
                dm.insert(aname.clone(), json!(b));
                du.insert(aname.clone(), json!(b / 5));
                dd.insert(aname.clone(), json!(b - b / 5));
                d4.insert(aname.clone(), json!([b / 4, b / 10, b / 2, b / 10]));
            }
            dm.insert("ZeroStaleApp".to_string(), json!(0));
            dev_map.insert(ip.clone(), Value::Object(dm));
            dev_up.insert(ip.clone(), Value::Object(du));
            dev_dn.insert(ip.clone(), Value::Object(dd));
            dev_4w.insert(ip, Value::Object(d4));
        }

        // Rebuild app totals from device rows so the legacy fixture is internally consistent.
        apps_map.clear();
        apps_up.clear();
        apps_dn.clear();
        apps_4w.clear();
        for (ip, dm_val) in &dev_map {
            let dm = dm_val.as_object().unwrap();
            let du = dev_up[ip].as_object().unwrap();
            let dd = dev_dn[ip].as_object().unwrap();
            let d4 = dev_4w[ip].as_object().unwrap();
            for (app, bv) in dm {
                let b = bv.as_u64().unwrap_or(0);
                if b == 0 {
                    continue;
                }
                let add = |m: &mut Map<String, Value>, v: u64| {
                    let cur = m.get(app).and_then(Value::as_u64).unwrap_or(0);
                    m.insert(app.clone(), json!(cur + v));
                };
                add(&mut apps_map, b);
                add(&mut apps_up, du[app].as_u64().unwrap_or(0));
                add(&mut apps_dn, dd[app].as_u64().unwrap_or(0));
                let q = d4[app].as_array().unwrap();
                let curq = apps_4w
                    .get(app)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_else(|| vec![json!(0), json!(0), json!(0), json!(0)]);
                let mut nq = [0u64; 4];
                for i in 0..4 {
                    nq[i] = curq[i].as_u64().unwrap_or(0) + q[i].as_u64().unwrap_or(0);
                }
                apps_4w.insert(app.clone(), json!(nq));
            }
        }
        apps_map.insert("ZeroStaleApp".to_string(), json!(0));

        // Large `ph` host ledger (1,050 hosts with multi-node/group maps) + 5 `hist` days.
        let mut ph = Map::new();
        for hi in 0..1050usize {
            ph.insert(
                format!("cdn-edge-{hi:04}.example.com"),
                json!({
                    "b": (hi as u64 + 1) * 4096,
                    "n": {"HK-IEPL-01": 2048, "JP-IEPL-02": 1024, "SG-IEPL-03": 1024},
                    "g": {"Proxy": 3072, "Stream": 1024}
                }),
            );
        }
        let mut hist = Map::new();
        for dk in &hist_days {
            hist.insert(
                dk.clone(),
                json!({"apps": {"App00": 5000}, "dev": {"192.168.1.20": {"App00": 5000}}}),
            );
        }

        fs::write(state.join("names.json"), Value::Object(names).to_string()).unwrap();
        fs::write(
            state.join("known_devices.json"),
            Value::Object(known).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("apps.json"),
            json!({
                "apps": [{
                    "id": 1,
                    "name": "App11",
                    "class": "video",
                    "sigs": [{"host": "app11.example.com"}],
                }]
            })
            .to_string(),
        )
        .unwrap();
        let doc = json!({
            "day": today,
            "apps": apps_map,
            "apps_up": apps_up,
            "apps_dn": apps_dn,
            "apps_4w": apps_4w,
            "low": {"App00": 42},
            "dev": dev_map,
            "dev_up": dev_up,
            "dev_dn": dev_dn,
            "dev_4w": dev_4w,
            "hist": hist,
            "proxy": {"Proxy": 800_000, "Stream": 200_000},
            "node": {"HK-IEPL-01": 600_000, "JP-IEPL-02": 400_000},
            "ph": ph,
        });
        fs::write(state.join("appstats.json"), doc.to_string()).unwrap();

        let disp = make_dispatcher(&state, &tmp).await;
        let r_slim = disp.rpc_appstats(&json!({"range": "today"}));
        let r_detail = disp.rpc_appstats(&json!({"range": "today", "detail": "1"}));

        let slim_bytes = serde_json::to_vec(&r_slim).unwrap().len();
        let detail_bytes = serde_json::to_vec(&r_detail).unwrap().len();
        assert!(
            slim_bytes < 30_000,
            "slim appstats payload too large: {slim_bytes} bytes"
        );
        assert!(
            detail_bytes > slim_bytes * 5,
            "expected >5x slim reduction (slim={slim_bytes}, detail={detail_bytes})"
        );

        // Verify all fields consumed by overview.js are intact in default slim mode.
        let mut expected_days = hist_days;
        expected_days.push(today);
        let got_days: Vec<String> = r_slim["avail_days"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect();
        assert_eq!(got_days, expected_days);

        let apps_arr = r_slim["apps"].as_array().unwrap();
        assert_eq!(apps_arr.len(), 12); // ZeroStaleApp pruned
        assert_eq!(apps_arr[0]["name"], "App11");
        assert!(apps_arr[0]["dd_bytes"].as_u64().unwrap() > 0);
        assert!(apps_arr[0]["du_bytes"].as_u64().unwrap() > 0);
        assert!(apps_arr[0]["pd_bytes"].as_u64().unwrap() > 0);
        assert!(apps_arr[0]["pu_bytes"].as_u64().unwrap() > 0);
        assert!(apps_arr[0]["up_bytes"].as_u64().unwrap() > 0);
        assert!(apps_arr[0]["dn_bytes"].as_u64().unwrap() > 0);
        assert!(apps_arr[0].get("low").is_none());

        let dev_arr = r_slim["dev"].as_array().unwrap();
        assert_eq!(dev_arr.len(), 10);
        assert_eq!(dev_arr[0]["apps"].as_array().unwrap().len(), 12);
        assert!(dev_arr[0]["dd_bytes"].as_u64().unwrap() > 0);
        assert!(dev_arr[0]["pd_bytes"].as_u64().unwrap() > 0);
        assert!(dev_arr[0].get("ingress").is_none());
        assert_eq!(dev_arr[0]["apps"][0]["name"], "App11");
        assert_eq!(dev_arr[0]["apps"][0]["class"], "video");
        assert!(dev_arr[0]["apps"][0].get("bytes").is_some());
        assert!(dev_arr[0]["apps"][0].get("dd_bytes").is_none());
        assert_eq!(dev_arr[0]["apps"][1]["class"], "");

        assert_eq!(r_slim["proxy"].as_array().unwrap().len(), 2);
        assert_eq!(r_slim["proxy_total"], 1_000_000);

        // per_app preserves exact device count per app with compact entries.
        let pa = r_slim["per_app"]["App11"].as_array().unwrap();
        assert_eq!(pa.len(), 10);
        assert_eq!(pa[0]["ip"], "192.168.1.29");
        assert!(pa[0]["bytes"].as_u64().unwrap() > 0);
        assert!(pa[0].get("up_bytes").is_none());
        assert!(pa[0].get("mac").is_none());

        // Verbose diagnostic fields omitted in default mode, present with detail="1".
        assert!(r_slim.get("hosts").is_none());
        assert!(r_slim.get("nodes").is_none());
        assert_eq!(r_detail["hosts_total"], 1050);
        assert_eq!(r_detail["hosts_truncated"], true);
        assert_eq!(r_detail["hosts"].as_array().unwrap().len(), 1000);
        assert_eq!(r_detail["nodes"].as_array().unwrap().len(), 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_custom_range_and_validation() {
        let (root, state, tmp) = temp_dirs("appstats-custom");
        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let d1 = format_local_day(now - 3 * 86_400);
        let d2 = format_local_day(now - 2 * 86_400);
        let d3 = format_local_day(now - 86_400);

        let appstats = format!(
            r#"{{
                "day": "{today}",
                "apps": {{"YouTube": 100}},
                "hist": {{
                    "{today}": {{"apps": {{"YouTube": 999}}}},
                    "{d3}": {{"apps": {{"YouTube": 300}}}},
                    "{d2}": {{"apps": {{"YouTube": 200}}}},
                    "{d1}": {{"apps": {{"YouTube": 1000}}}},
                    "bad-key": {{"apps": {{"YouTube": 5000}}}}
                }}
            }}"#
        );
        fs::write(state.join("appstats.json"), appstats).unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        // Single-day custom range (only start supplied)
        let r_single = disp.rpc_appstats(&json!({"range": "custom", "start": d2}));
        assert_eq!(r_single["range"], "custom");
        assert_eq!(r_single["start"], d2);
        assert_eq!(r_single["end"], d2);
        assert_eq!(r_single["apps"][0]["bytes"], 200);

        // Single-day custom range (only end supplied, without range="custom")
        let r_end_only = disp.rpc_appstats(&json!({"end": d3}));
        assert_eq!(r_end_only["range"], "custom");
        assert_eq!(r_end_only["start"], d3);
        assert_eq!(r_end_only["end"], d3);
        assert_eq!(r_end_only["apps"][0]["bytes"], 300);

        // Reversed multi-day range swaps start/end and avoids double-counting today
        let r_swap = disp.rpc_appstats(&json!({"range": "custom", "start": today, "end": d2}));
        assert_eq!(r_swap["range"], "custom");
        assert_eq!(r_swap["start"], d2);
        assert_eq!(r_swap["end"], today);
        // d2 (200) + d3 (300) + st.day/today (100), NOT hist[today] (999)
        assert_eq!(r_swap["apps"][0]["bytes"], 600);

        // Invalid dates fall back cleanly to today
        for bad in [
            json!({"range": "custom", "start": "2026-13-01", "end": "2026-12-01"}),
            json!({"range": "custom", "start": "2026-01-32"}),
            json!({"range": "custom", "start": "2026/01/01"}),
            json!({"range": "custom", "start": "2026-00-10"}),
            json!({"range": "custom", "start": "2026-01-00"}),
            json!({"range": "custom"}),
        ] {
            let r = disp.rpc_appstats(&bad);
            assert_eq!(r["range"], "today", "bad={bad} should fall back to today");
            assert!(r.get("start").is_none());
            assert!(r.get("end").is_none());
            assert_eq!(r["apps"][0]["bytes"], 100);
        }

        // avail_days sorted ascending and omits invalid hist keys
        let avail: Vec<&str> = r_swap["avail_days"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(avail, vec![d1.as_str(), d2.as_str(), d3.as_str(), today.as_str()]);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appendpoints_global_and_device_scoped() {
        let (root, state, tmp) = temp_dirs("appendpoints");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);

        fs::write(
            state.join("apps.json"),
            r#"{
                "apps": [{
                    "id": 1, "name": "Bilibili", "class": "video",
                    "sigs": [
                        {"host": "bilibili.com"},
                        {"host": "bilibili.com"},
                        {"proto": "udp", "dport": 443}
                    ]
                }]
            }"#,
        )
        .unwrap();
        fs::write(
            state.join("app_ips.json"),
            r#"{"Bilibili": ["1.1.1.1", "8.8.8.8"]}"#,
        )
        .unwrap();
        fs::write(
            state.join("known_devices.json"),
            r#"{"11:22:33:44:55:66": {"last_ip": "192.168.1.20"}}"#,
        )
        .unwrap();
        fs::write(
            state.join("names.json"),
            r#"{"11:22:33:44:55:66": "Workstation"}"#,
        )
        .unwrap();
        fs::write(
            tmp.join("zora-app-dests.json"),
            format!(
                r#"{{
                    "day": "{today}",
                    "devs": {{
                        "192.168.1.20": {{
                            "Bilibili": {{
                                "upos.bilivideo.com": {{
                                    "h": "upos.bilivideo.com",
                                    "ips": ["1.1.1.1", "1.1.1.2", "1.1.1.3", "1.1.1.4", "1.1.1.5", "1.1.1.6", "1.1.1.7"],
                                    "d": 4000, "p": 1000, "u": 500, "dn": 4500,
                                    "dd": 3600, "du": 400, "pd": 900, "pu": 100,
                                    "n": 12, "t": {now}, "g": "DIRECT"
                                }}
                            }}
                        }}
                    }}
                }}"#
            ),
        )
        .unwrap();

        let disp = make_dispatcher(&state, &tmp).await;

        // Missing app error
        let missing = disp.rpc_appendpoints(&json!({}));
        assert_eq!(missing["success"], false);
        assert_eq!(missing["error"], "missing app");

        // Global mode (case-insensitive lookup)
        let glob = disp.rpc_appendpoints(&json!({"app": "bilibili"}));
        assert_eq!(glob["success"], true);
        assert_eq!(glob["app"], "Bilibili");
        assert_eq!(glob["app_class"], "video");
        assert_eq!(glob["total_bytes"], 5000);
        assert_eq!(glob["endpoints"][0]["ips"].as_array().unwrap().len(), 6);
        assert_eq!(glob["endpoints"][0]["active"], true);
        assert_eq!(glob["devices"].as_array().unwrap().len(), 1);
        assert_eq!(glob["devices"][0]["name"], "Workstation");
        assert_eq!(glob["sigs"].as_array().unwrap().len(), 2);
        assert_eq!(glob["learned_ips"].as_array().unwrap().len(), 2);

        // Device-scoped mode via MAC -> devices must be empty
        let dev_scoped = disp.rpc_appendpoints(&json!({
            "app": "Bilibili",
            "mac": "11:22:33:44:55:66"
        }));
        assert_eq!(dev_scoped["success"], true);
        assert_eq!(dev_scoped["ip"], "192.168.1.20");
        assert_eq!(dev_scoped["devices"].as_array().unwrap().len(), 0);
        assert_eq!(dev_scoped["endpoints"].as_array().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_devapps_merge_qos_and_hours() {
        let (root, state, tmp) = temp_dirs("devapps");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);

        fs::write(
            state.join("known_devices.json"),
            r#"{"aa:bb:cc:dd:ee:ff": {"last_ip": "192.168.1.88"}}"#,
        )
        .unwrap();
        fs::write(
            state.join("names.json"),
            r#"{"aa:bb:cc:dd:ee:ff": "KidPad"}"#,
        )
        .unwrap();
        fs::write(
            tmp.join("zora-devapps.json"),
            format!(
                r#"{{
                    "days": {{
                        "{today}": {{
                            "aa:bb:cc:dd:ee:ff": {{
                                "ip": "192.168.1.88",
                                "mac": "aa:bb:cc:dd:ee:ff",
                                "apps": {{
                                    "YouTube": {{"b": 2000, "u": 200, "d": 1800, "m": 15, "last": {now}}}
                                }},
                                "hours": {{
                                    "09": {{"YouTube": {{"b": 2000, "u": 200, "d": 1800, "dd": 0, "du": 200, "pd": 1800, "pu": 0, "m": 15}}}}
                                }}
                            }}
                        }}
                    }}
                }}"#
            ),
        )
        .unwrap();
        // Same-day legacy totals conflict: devapps hourly wins, never max/summed (9000 is ignored).
        fs::write(
            state.join("appstats.json"),
            format!(
                r#"{{
                    "day": "{today}",
                    "dev": {{"192.168.1.88": {{"YouTube": 9000}}}},
                    "dev_dn": {{"192.168.1.88": {{"YouTube": 8000}}}}
                }}"#
            ),
        )
        .unwrap();
        fs::write(
            state.join("app_qos.json"),
            r#"{
                "rules": [
                    {"id": 10, "app": "YouTube", "ip": "192.168.1.88", "action": "dscp", "dscp": "af41"},
                    {"id": 11, "app": "TikTok", "ip": "192.168.1.0/24", "action": "block", "schedule": "22:00-07:00@1,2,3,4,5"},
                    {"id": 12, "app": "TikTok", "ip": "", "action": "block"}
                ]
            }"#,
        )
        .unwrap();

        let disp = make_dispatcher(&state, &tmp).await;
        let res = disp.rpc_devapps(&json!({"ip": "192.168.1.88", "range": "today"}));
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["name"], "KidPad");
        assert_eq!(res["mac"], "aa:bb:cc:dd:ee:ff");
        assert_eq!(res["hours"].as_array().unwrap().len(), 24);
        assert_eq!(res["hours"][9]["hour"], "09");
        assert_eq!(res["hours"][9]["total_bytes"], 2000);
        assert_eq!(res["active_now"], json!(["YouTube"]));

        let apps = res["apps"].as_array().unwrap();
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0]["name"], "YouTube");
        assert_eq!(apps[0]["bytes"], 2000);
        assert_eq!(apps[0]["dn_bytes"], 1800);
        assert_eq!(apps[0]["dscp"], "af41");
        assert_eq!(apps[0]["blocked"], false);

        assert_eq!(apps[1]["name"], "TikTok");
        assert_eq!(apps[1]["blocked"], true);
        assert_eq!(apps[1]["global_blocked"], true);
        assert_eq!(apps[1]["schedule_str"], "22:00-07:00@1,2,3,4,5");

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_siglist_found_and_not_found() {
        let (root, state, tmp) = temp_dirs("siglist");
        fs::write(
            state.join("apps.json"),
            r#"{
                "apps": [{
                    "id": 1, "name": "Netflix", "class": "video",
                    "sigs": [
                        {"proto": "tcp", "dport": 443, "host": "netflix.com", "dict": ""},
                        {"proto": "", "dport": "", "host": "nflxvideo.net", "ip": "1.2.3.4", "manual": true}
                    ],
                    "excluded": ["old.netflix.com"]
                }]
            }"#,
        )
        .unwrap();

        let disp = make_dispatcher(&state, &tmp).await;

        let ok = disp.rpc_siglist(&json!({"name": "Netflix"}));
        assert_eq!(ok["success"], true);
        assert_eq!(ok["running"], true);
        assert_eq!(ok["name"], "Netflix");
        assert_eq!(ok["class"], "video");
        let sigs = ok["sigs"].as_array().unwrap();
        assert_eq!(sigs.len(), 2);
        assert_eq!(sigs[0]["idx"], 1);
        assert_eq!(sigs[0]["dport"], "443");
        assert_eq!(sigs[0]["ip"], "");
        assert!(sigs[0].get("manual").is_none());
        assert_eq!(sigs[1]["idx"], 2);
        assert_eq!(sigs[1]["ip"], "1.2.3.4");
        assert_eq!(sigs[1]["manual"], true);
        assert_eq!(ok["excluded"], json!(["old.netflix.com"]));

        // Exact match required: wrong case or unknown returns error
        let nf = disp.rpc_siglist(&json!({"name": "netflix"}));
        assert_eq!(nf["success"], false);
        assert_eq!(nf["running"], true);
        assert_eq!(nf["error"], "no such app");

        let _ = fs::remove_dir_all(&root);
    }

    fn assert_app_dev_conservation(res: &Value) {
        let app_sum: u64 = res["apps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["bytes"].as_u64().unwrap_or(0))
            .sum();
        let dev_sum: u64 = res["dev"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["bytes"].as_u64().unwrap_or(0))
            .sum();
        assert_eq!(dev_sum, app_sum, "SUM(dev) must equal SUM(app): {res}");
    }

    fn unified_day_hours(today: &str) -> Value {
        json!({
            "v": 2,
            "day": today,
            "days": {
                today: {
                    "devs": {
                        "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.10", "mac": "aa:bb:cc:dd:ee:01" },
                        "aa:bb:cc:dd:ee:02": { "ip": "192.168.1.11", "mac": "aa:bb:cc:dd:ee:02" }
                    },
                    "hours": {
                        "09": {
                            "aa:bb:cc:dd:ee:01": {
                                "YouTube": { "b": 1000, "u": 100, "d": 900, "dd": 0, "du": 100, "pd": 900, "pu": 0, "m": 5 }
                            },
                            "aa:bb:cc:dd:ee:02": {
                                "Steam": { "b": 500, "u": 50, "d": 450, "dd": 450, "du": 50, "pd": 0, "pu": 0, "m": 2 }
                            }
                        },
                        "10": {
                            "aa:bb:cc:dd:ee:01": {
                                "YouTube": { "b": 200, "u": 20, "d": 180, "dd": 0, "du": 20, "pd": 180, "pu": 0, "m": 1 }
                            }
                        },
                        "18": {
                            "aa:bb:cc:dd:ee:02": {
                                "YouTube": { "b": 300, "u": 30, "d": 270, "dd": 270, "du": 30, "pd": 0, "pu": 0, "m": 1 }
                            }
                        }
                    },
                    "lasts": {
                        "aa:bb:cc:dd:ee:01": { "YouTube": 1700000100 },
                        "aa:bb:cc:dd:ee:02": { "YouTube": 1700000200, "Steam": 1700000200 }
                    }
                }
            },
            "proxy": { "Proxy": 2000 },
            "node": { "HK-01": 2000 },
            "ph": {}
        })
    }

    #[tokio::test]
    async fn test_rpc_appstats_hour_window_and_invariants() {
        let (root, state, tmp) = temp_dirs("appstats-hours");
        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        fs::write(
            state.join("appstats.json"),
            unified_day_hours(&today).to_string(),
        )
        .unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        // Full day: hours 00..23 sum == full total, SUM(dev) == SUM(app).
        let r_today = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(r_today["hourly_available"], true);
        assert_eq!(r_today["granularity"], "day");
        assert_eq!(r_today["total_bytes"], 2000);
        assert_app_dev_conservation(&r_today);
        let app_sum: u64 = r_today["apps"].as_array().unwrap().iter().map(|a| a["bytes"].as_u64().unwrap()).sum();
        assert_eq!(app_sum, 1000 + 200 + 500 + 300);

        // Exact hour window [09..10].
        let r_h = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{today} 09"),
            "end": format!("{today} 10")
        }));
        assert_eq!(r_h["range"], "custom");
        assert_eq!(r_h["hourly_available"], true);
        assert_eq!(r_h["granularity"], "hour");
        assert_eq!(r_h["fallback_daily_only"], false);
        assert_eq!(r_h["start"], format!("{today} 09"));
        assert_eq!(r_h["end"], format!("{today} 10"));
        assert_eq!(r_h["total_bytes"], 1700);
        assert_app_dev_conservation(&r_h);
        let yt = r_h["apps"].as_array().unwrap().iter().find(|a| a["name"] == "YouTube").unwrap();
        assert_eq!(yt["bytes"], 1200);
        let steam = r_h["apps"].as_array().unwrap().iter().find(|a| a["name"] == "Steam").unwrap();
        assert_eq!(steam["bytes"], 500);

        // Swapped hour bounds normalize to [09..18].
        let r_swap = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{today} 18"),
            "end": format!("{today} 09")
        }));
        assert_eq!(r_swap["hourly_available"], true);
        assert_eq!(r_swap["granularity"], "hour");
        assert_eq!(r_swap["start"], format!("{today} 09"));
        assert_eq!(r_swap["end"], format!("{today} 18"));
        assert_eq!(r_swap["total_bytes"], 2000);
        assert_app_dev_conservation(&r_swap);

        // Date-only custom bounds return day precision and full-day totals.
        let r_date = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": today,
            "end": today
        }));
        assert_eq!(r_date["start"], today);
        assert_eq!(r_date["end"], today);
        assert_eq!(r_date["granularity"], "day");
        assert_eq!(r_date["total_bytes"], 2000);
        assert_app_dev_conservation(&r_date);

        // Malformed hour bounds fall back cleanly to today.
        for bad in [format!("{today} 24"), format!("{today} 9"), format!("{today} 09:00"), "2026-02-30 10".to_string()] {
            let r = disp.rpc_appstats(&json!({"range": "custom", "start": bad}));
            assert_eq!(r["range"], "today", "bad bound {bad} must fall back to today");
            assert_eq!(r["total_bytes"], 2000);
            assert_app_dev_conservation(&r);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_legacy_daily_fallback_and_no_double_count() {
        let (root, state, tmp) = temp_dirs("appstats-legacy");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let yday = format_local_day(now as i64 - 86_400);
        // Legacy appstats has same-day conflict (9000) and a daily-only yday (777).
        fs::write(
            state.join("appstats.json"),
            json!({
                "day": today.clone(),
                "apps": { "YouTube": 9000, "OnlyDaily": 555 },
                "dev": {
                    "192.168.1.88": { "YouTube": 9000 },
                    "192.168.1.77": { "OnlyDaily": 555 }
                },
                "hist": {
                    (yday.clone()): { "apps": { "OldApp": 777 }, "dev": { "192.168.1.77": { "OldApp": 777 } } }
                }
            })
            .to_string(),
        )
        .unwrap();
        // Legacy devapps has hourly detail for today with slightly different totals.
        fs::write(
            tmp.join("zora-devapps.json"),
            json!({
                "days": {
                    (today.clone()): {
                        "aa:bb:cc:dd:ee:ff": {
                            "ip": "192.168.1.88",
                            "mac": "aa:bb:cc:dd:ee:ff",
                            "apps": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 15, "last": now } },
                            "hours": {
                                "09": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 15 } }
                            }
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        // Today: devapps hourly wins; appstats daily 9000 is never added.
        let r_today = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(r_today["hourly_available"], true);
        assert_eq!(r_today["total_bytes"], 2000);
        assert_app_dev_conservation(&r_today);
        let r_today_h = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{today} 09"),
            "end": format!("{today} 09")
        }));
        assert_eq!(r_today_h["hourly_available"], true);
        assert_eq!(r_today_h["fallback_daily_only"], false);
        assert_eq!(r_today_h["total_bytes"], 2000);
        assert_app_dev_conservation(&r_today_h);

        // Yesterday is legacy daily-only: hour query reports honest fallback, not fake hours.
        let r_y_h = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{yday} 10"),
            "end": format!("{yday} 12")
        }));
        assert_eq!(r_y_h["hourly_available"], false);
        assert_eq!(r_y_h["fallback_daily_only"], true);
        assert_eq!(r_y_h["granularity"], "day");
        assert_eq!(r_y_h["total_bytes"], 777);
        assert_app_dev_conservation(&r_y_h);
        let r_y = disp.rpc_appstats(&json!({"range": "yesterday"}));
        assert_eq!(r_y["hourly_available"], false);
        assert_eq!(r_y["total_bytes"], 777);
        assert_app_dev_conservation(&r_y);

        // Range mixing hourly today + daily-only yesterday must not claim hour precision.
        let r_mix = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{yday} 10"),
            "end": format!("{today} 10")
        }));
        assert_eq!(r_mix["hourly_available"], false);
        assert_eq!(r_mix["fallback_daily_only"], true);
        assert_eq!(r_mix["granularity"], "day");
        assert_eq!(r_mix["total_bytes"], 2777);
        assert_app_dev_conservation(&r_mix);
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_devapps_zero_drift_with_appstats_unified() {
        let (root, state, tmp) = temp_dirs("devapps-drift");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let doc = unified_day_hours(&today);
        fs::write(state.join("appstats.json"), doc.to_string()).unwrap();
        fs::write(
            state.join("known_devices.json"),
            json!({
                "aa:bb:cc:dd:ee:01": { "last_ip": "192.168.1.10" },
                "aa:bb:cc:dd:ee:02": { "last_ip": "192.168.1.11" }
            })
            .to_string(),
        )
        .unwrap();
        let disp = make_dispatcher(&state, &tmp).await;
        let app = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{today} 09"),
            "end": format!("{today} 09")
        }));
        let dev = disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
        assert_eq!(dev["success"], true);
        assert_eq!(dev["hourly_available"], true);
        // Device inspector hour 09 YouTube equals appstats device row / per_app for that hour.
        let app_dev = app["dev"].as_array().unwrap().iter().find(|d| d["ip"] == "192.168.1.10").unwrap();
        let app_row = app["dev"].as_array().unwrap().iter().find(|d| d["ip"] == "192.168.1.11").unwrap();
        assert_eq!(app_dev["bytes"], 1000);
        assert_eq!(app_row["bytes"], 500);
        assert_eq!(dev["hours"][9]["total_bytes"], 1000);
        let dev_yt = dev["hours"][9]["apps"].as_array().unwrap().iter().find(|a| a["name"] == "YouTube").unwrap();
        assert_eq!(dev_yt["bytes"], 1000);
        // Full-day devapps hours sum equals appstats device total for this device.
        let dev_full = disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
        let app_full = disp.rpc_appstats(&json!({"range": "today"}));
        let app_dev_full = app_full["dev"].as_array().unwrap().iter().find(|d| d["ip"] == "192.168.1.10").unwrap();
        assert_eq!(dev_full["total_bytes"], app_dev_full["bytes"]);
        assert_eq!(dev_full["total_bytes"], 1200);
        // Legacy migration conflict: both appstats and devapps for same day -> one source.
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_devapps_week_dhcp_ip_reuse_never_crosses_distinct_macs() {
        let (root, state, tmp) = temp_dirs("devapps-dhcp-reuse");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let yday = format_local_day(now as i64 - 86_400);
        let mac_a = "aa:aa:aa:aa:aa:01";
        let mac_b = "bb:bb:bb:bb:bb:02";
        let doc = json!({
            "v": 2, "day": today, "updated": now,
            "days": {
                (yday.clone()): {
                    "devs": { (mac_a): { "ip": "192.168.1.50", "mac": mac_a } },
                    "hours": {
                        "10": { (mac_a): { "AppA": { "b": 1000, "u": 100, "d": 900, "du": 100, "dd": 900 } } }
                    }
                },
                (today.clone()): {
                    "devs": { (mac_b): { "ip": "192.168.1.50", "mac": mac_b } },
                    "hours": {
                        "11": { (mac_b): { "AppB": { "b": 2000, "u": 200, "d": 1800, "du": 200, "dd": 1800 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        fs::write(state.join("appstats.json"), doc.to_string()).unwrap();
        fs::write(
            state.join("known_devices.json"),
            json!({ (mac_b): { "last_ip": "192.168.1.50" } }).to_string(),
        )
        .unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        // Device B owns .50 today; Device A's earlier .50 traffic must not leak into B.
        let b = disp.rpc_devapps(&json!({
            "ip": "192.168.1.50", "mac": mac_b, "range": "week"
        }));
        assert_eq!(b["success"], true);
        assert_eq!(b["total_bytes"], 2000);
        assert_eq!(b["hours"][10]["total_bytes"], 0);
        assert_eq!(b["hours"][11]["total_bytes"], 2000);
        assert_eq!(b["apps"].as_array().unwrap().len(), 1);
        assert_eq!(b["apps"][0]["name"], "AppB");

        // Querying by IP alone resolves the current owner MAC and stays scoped to Device B.
        let b_ip = disp.rpc_devapps(&json!({"ip": "192.168.1.50", "range": "week"}));
        assert_eq!(b_ip["mac"], mac_b);
        assert_eq!(b_ip["total_bytes"], 2000);

        // Device A still sees only its own earlier day.
        let a = disp.rpc_devapps(&json!({
            "ip": "192.168.1.50", "mac": mac_a, "range": "week"
        }));
        assert_eq!(a["total_bytes"], 1000);
        assert_eq!(a["hours"][10]["total_bytes"], 1000);
        assert_eq!(a["hours"][11]["total_bytes"], 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_mixed_folded_hourly_and_hour_bound_validation() {
        let (root, state, tmp) = temp_dirs("appstats-mixed-folded");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let yday = format_local_day(now as i64 - 86_400);
        let doc = json!({
            "v": 2, "day": today, "updated": now,
            "days": {
                (yday.clone()): {
                    "devs": { "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.10", "mac": "aa:bb:cc:dd:ee:01" } },
                    "daily": {
                        "aa:bb:cc:dd:ee:01": { "OldApp": { "b": 1000, "u": 100, "d": 900 } }
                    }
                },
                (today.clone()): {
                    "devs": { "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.10", "mac": "aa:bb:cc:dd:ee:01" } },
                    "hours": {
                        "09": { "aa:bb:cc:dd:ee:01": { "YouTube": { "b": 500, "u": 50, "d": 450 } } },
                        "10": { "aa:bb:cc:dd:ee:01": { "YouTube": { "b": 300, "u": 30, "d": 270 } } },
                        "18": { "aa:bb:cc:dd:ee:01": { "Steam": { "b": 200, "u": 20, "d": 180 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        fs::write(state.join("appstats.json"), doc.to_string()).unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        // Mixed folded + hourly custom hour range falls back to honest full-day totals.
        let mixed = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{yday} 10"),
            "end": format!("{today} 09")
        }));
        assert_eq!(mixed["hourly_available"], false);
        assert_eq!(mixed["fallback_daily_only"], true);
        assert_eq!(mixed["granularity"], "day");
        assert_eq!(mixed["total_bytes"], 2000);
        assert_app_dev_conservation(&mixed);

        // Same-day swapped hour bounds normalize and keep exact hour precision.
        let swapped = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{today} 18"),
            "end": format!("{today} 09")
        }));
        assert_eq!(swapped["start"], format!("{today} 09"));
        assert_eq!(swapped["end"], format!("{today} 18"));
        assert_eq!(swapped["hourly_available"], true);
        assert_eq!(swapped["granularity"], "hour");
        assert_eq!(swapped["total_bytes"], 1000);
        assert_app_dev_conservation(&swapped);

        // Out-of-range / malformed hour bounds (24, -1) fall back cleanly to today.
        for bad in [format!("{today} 24"), format!("{today} -1")] {
            let r = disp.rpc_appstats(&json!({"range": "custom", "start": bad}));
            assert_eq!(r["range"], "today", "bad bound {bad} must fall back to today");
            assert_eq!(r["total_bytes"], 1000);
            assert_eq!(r["fallback_daily_only"], false);
            assert_app_dev_conservation(&r);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_db_merge_no_double_count_and_90d_hourly_range() {
        let (root, state, tmp) = temp_dirs("db-merge");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let old_day = crate::app_ledger::shift_day(&today, 20).unwrap();
        let folded_day = crate::app_ledger::shift_day(&today, 100).unwrap();
        let mac = "aa:bb:cc:dd:ee:01";
        fs::write(
            state.join("storage_policy.json"),
            r#"{"app_days":180}"#,
        )
        .unwrap();
        let appstats = json!({
            "v": 2, "day": today, "updated": now,
            "days": {
                today.clone(): {
                    "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                    "hours": {
                        "09": { mac: { "AppA": { "b": 500, "u": 50, "d": 450, "dd": 450, "du": 50, "m": 1 } } },
                        "10": { mac: { "AppA": { "b": 400, "u": 40, "d": 360, "dd": 360, "du": 40, "m": 1 } } }
                    }
                },
                old_day.clone(): {
                    "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                    "hours": {
                        "10": { mac: { "AppA": { "b": 700, "u": 70, "d": 630, "dd": 630, "du": 70, "m": 1 } } },
                        "15": { mac: { "AppA": { "b": 300, "u": 30, "d": 270, "dd": 270, "du": 30, "m": 1 } } }
                    }
                },
                folded_day.clone(): {
                    "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                    "hours": {
                        "09": { mac: { "AppB": { "b": 400, "u": 40, "d": 360, "dd": 360, "du": 40, "m": 1 } } },
                        "10": { mac: { "AppB": { "b": 600, "u": 60, "d": 540, "dd": 540, "du": 60, "m": 1 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        fs::write(state.join("appstats.json"), appstats.to_string()).unwrap();
        let disp = make_dispatcher(&state, &tmp).await;
        // Import creates DB; force checkpoint folds 100-day-old hourly day into daily.
        disp.flush_history_db(now, true);
        assert!(state.join("history.db").exists());

        // Simulate hot RAM/tmpfs ledger with updated current hour 10 (1500) while DB has old snapshot 400.
        let hot = json!({
            "v": 2, "day": today, "updated": now + 5,
            "days": {
                today.clone(): {
                    "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                    "hours": {
                        "09": { mac: { "AppA": { "b": 500, "u": 50, "d": 450, "dd": 450, "du": 50, "m": 1 } } },
                        "10": { mac: { "AppA": { "b": 1500, "u": 150, "d": 1350, "dd": 1350, "du": 150, "m": 1 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        fs::write(tmp.join("zora-appstats.json"), hot.to_string()).unwrap();
        crate::scheduler::set_appstats_memory_ledger_for_test(
            &disp.cfg.state_dir,
            &disp.cfg.tmp_dir,
            serde_json::from_value(hot.clone()).unwrap(),
        );

        // DB hour 09 + RAM hot hour 10 override -> 500 + 1500 = 2000 (no double count of hour 10).
        let today_res = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(today_res["total_bytes"], json!(2000));
        assert_eq!(today_res["hourly_available"], json!(true));
        assert_eq!(today_res["hourly_days"], json!(90));
        assert_app_dev_conservation(&today_res);
        let dev = disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
        assert_eq!(dev["total_bytes"], json!(2000));

        // Unflushed in-RAM ledger delta must appear immediately without double-counting DB/hot.
        disp.record_app_flow_deltas(
            now + 5,
            &[crate::scheduler::FlowDeltaEvent {
                dev_ip: "192.168.1.10".to_string(),
                dst_ip: "1.1.1.1".to_string(),
                domain: "mem.example".to_string(),
                app: "AppZ".to_string(),
                up: 100,
                dn: 400,
                is_proxy: false,
                outbound: String::new(),
                node: String::new(),
            }],
        );
        let today_mem = disp.rpc_appstats(&json!({"range": "today"}));
        assert_eq!(today_mem["total_bytes"], json!(2500));
        assert_app_dev_conservation(&today_mem);

        // 20-day-old hourly day stays queryable with exact hour range.
        let range = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{old_day} 12"),
            "end": format!("{old_day} 15")
        }));
        assert_eq!(range["hourly_available"], json!(true));
        assert_eq!(range["fallback_daily_only"], json!(false));
        assert_eq!(range["total_bytes"], json!(300));
        assert_app_dev_conservation(&range);

        // 100-day-old day folded losslessly to daily -> honest daily fallback on hour bounds.
        let folded = disp.rpc_appstats(&json!({
            "range": "custom",
            "start": format!("{folded_day} 09"),
            "end": format!("{folded_day} 10")
        }));
        assert_eq!(folded["hourly_available"], json!(false));
        assert_eq!(folded["fallback_daily_only"], json!(true));
        assert_eq!(folded["total_bytes"], json!(1000));
        assert_app_dev_conservation(&folded);
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_rpc_appstats_dhcp_ip_reuse_prefers_ledger_mac() {
        let (root, state, tmp) = temp_dirs("appstats-dhcp-mac-priority");
        let now = now_unix_secs();
        let today = format_local_day(now as i64);
        let yday = format_local_day(now as i64 - 86_400);
        let two_days_ago = format_local_day(now as i64 - 2 * 86_400);
        let mac_a = "aa:aa:aa:aa:aa:01";
        let mac_b = "bb:bb:bb:bb:bb:02";
        let mac_c = "cc:cc:cc:cc:cc:03";
        let doc = json!({
            "v": 2, "day": today, "updated": now,
            "days": {
                (two_days_ago.clone()): {
                    "devs": { (mac_c): { "ip": "192.168.1.50", "mac": mac_c } },
                    "hours": {
                        "09": { (mac_c): { "AppC": { "b": 500, "u": 50, "d": 450, "du": 50, "dd": 450 } } }
                    }
                },
                (yday.clone()): {
                    "devs": { (mac_a): { "ip": "192.168.1.50", "mac": mac_a } },
                    "hours": {
                        "10": { (mac_a): { "AppA": { "b": 1000, "u": 100, "d": 900, "du": 100, "dd": 900 } } }
                    }
                },
                (today.clone()): {
                    "devs": { (mac_b): { "ip": "192.168.1.50", "mac": mac_b } },
                    "hours": {
                        "11": { (mac_b): { "AppB": { "b": 2000, "u": 200, "d": 1800, "du": 200, "dd": 1800 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        fs::write(state.join("appstats.json"), doc.to_string()).unwrap();
        fs::write(
            state.join("names.json"),
            json!({ (mac_a): "AlicePhone", (mac_b): "BobLaptop" }).to_string(),
        )
        .unwrap();
        // Device B currently owns 192.168.1.50 in DHCP leases & ARP.
        fs::write(
            tmp.join("dhcp.leases"),
            format!("{} {} 192.168.1.50 bob-host *\n", now + 3600, mac_b),
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            format!(
                "IP address HW type Flags HW address Mask Device\n192.168.1.50 0x1 0x2 {} * br-lan\n",
                mac_b
            ),
        )
        .unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        let res = disp.rpc_appstats(&json!({"range": "week", "detail": "1"}));
        assert_eq!(res["success"], true);
        assert_app_dev_conservation(&res);

        let devs = res["dev"].as_array().unwrap();
        assert_eq!(devs.len(), 3);
        let row_a = devs.iter().find(|d| d["mac"] == mac_a).expect("row A must keep mac_a");
        let row_b = devs.iter().find(|d| d["mac"] == mac_b).expect("row B must keep mac_b");
        let row_c = devs.iter().find(|d| d["mac"] == mac_c).expect("row C must keep mac_c");
        assert_eq!(row_a["name"], "AlicePhone");
        assert_eq!(row_a["bytes"], 1000);
        assert_eq!(row_b["name"], "BobLaptop");
        assert_eq!(row_b["bytes"], 2000);
        // Offline device C without a custom name must NOT inherit Bob's hostname or alias.
        assert_eq!(row_c["name"], mac_c);
        assert_eq!(row_c["bytes"], 500);

        let pa = res["per_app"].as_object().unwrap();
        assert_eq!(pa["AppA"][0]["mac"], mac_a);
        assert_eq!(pa["AppA"][0]["name"], "AlicePhone");
        assert_eq!(pa["AppB"][0]["mac"], mac_b);
        assert_eq!(pa["AppB"][0]["name"], "BobLaptop");
        assert_eq!(pa["AppC"][0]["mac"], mac_c);
        assert_eq!(pa["AppC"][0]["name"], mac_c);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_resolve_appstats_preset_bounds_calendar_case_and_dst() {
        let mon = crate::state::parse_day_ts("2026-04-06").unwrap() + 1800;
        let sun = crate::state::parse_day_ts("2026-04-12").unwrap() + 1800;

        // Monday & Sunday this_week bounds + case/whitespace normalization
        let (r_mon, b_mon) = resolve_appstats_preset_bounds(mon, "This_Week");
        assert_eq!(r_mon, "this_week");
        assert_eq!(b_mon.start_day, "2026-04-06");
        assert_eq!(b_mon.end_day, "2026-04-06");

        let (r_sun, b_sun) = resolve_appstats_preset_bounds(sun, "  THIS_WEEK ");
        assert_eq!(r_sun, "this_week");
        assert_eq!(b_sun.start_day, "2026-04-06");
        assert_eq!(b_sun.end_day, "2026-04-12");

        // this_month / month
        for raw in ["this_month", "month", " This_Month "] {
            let (r, b) = resolve_appstats_preset_bounds(sun, raw);
            assert_eq!(r, "this_month");
            assert_eq!(b.start_day, "2026-04-01");
            assert_eq!(b.end_day, "2026-04-12");
        }

        // 30d: 29 days back included (2026-03-14), 30 days back (2026-03-13) excluded
        let (r_30, b_30) = resolve_appstats_preset_bounds(sun, " 30D ");
        assert_eq!(r_30, "30d");
        assert_eq!(b_30.start_day, "2026-03-14");
        assert_eq!(b_30.end_day, "2026-04-12");

        // all / total
        for raw in ["all", "total", " TOTAL "] {
            let (r, b) = resolve_appstats_preset_bounds(sun, raw);
            assert_eq!(r, "all");
            assert_eq!(b.end_day, "2026-04-12");
        }

        // DST-safe yesterday across US/EU spring-forward & fall-back + leap year
        for (today_s, expected_yday) in [
            ("2026-03-09", "2026-03-08"),
            ("2026-03-30", "2026-03-29"),
            ("2026-11-02", "2026-11-01"),
            ("2026-10-26", "2026-10-25"),
            ("2024-03-01", "2024-02-29"),
        ] {
            let ts = crate::state::parse_day_ts(today_s).unwrap() + 1800;
            let (r, b) = resolve_appstats_preset_bounds(ts, "YESTERDAY");
            assert_eq!(r, "yesterday");
            assert_eq!(b.start_day, expected_yday);
            assert_eq!(b.end_day, expected_yday);
        }
    }

    #[tokio::test]
    async fn test_rpc_appstats_presets_30d_all_empty_and_case_insensitive() {
        let (root, state, tmp) = temp_dirs("appstats-presets-all");
        let now = now_unix_secs();
        let now_i64 = now as i64;
        let today = format_local_day(now_i64);
        let yday = shift_day(&today, 1).unwrap();
        let d29 = shift_day(&today, 29).unwrap();
        let d30 = shift_day(&today, 30).unwrap();
        let d60 = shift_day(&today, 60).unwrap();
        let mac = "aa:bb:cc:dd:ee:44";

        fs::write(
            state.join("storage_policy.json"),
            r#"{"app_days":180}"#,
        )
        .unwrap();

        let make_day = |app: &str, bytes: u64| {
            json!({
                "devs": { (mac): { "ip": "192.168.1.44", "mac": mac } },
                "hours": {
                    "10": { (mac): { (app): { "b": bytes, "u": bytes / 10, "d": bytes - bytes / 10, "du": bytes / 10, "dd": bytes - bytes / 10 } } }
                }
            })
        };
        let day_entries: Vec<(String, &str, u64)> = vec![
            (today.clone(), "AppToday", 100),
            (yday.clone(), "AppYday", 200),
            (d29.clone(), "AppD29", 300),
            (d30.clone(), "AppD30", 400),
            (d60.clone(), "AppD60", 500),
        ];
        let mut days_map = Map::new();
        for (dk, app, b) in &day_entries {
            days_map.insert(dk.clone(), make_day(app, *b));
        }

        let doc = json!({
            "v": 2, "day": today, "updated": now,
            "days": Value::Object(days_map),
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        fs::write(state.join("appstats.json"), doc.to_string()).unwrap();
        let disp = make_dispatcher(&state, &tmp).await;

        // 30d & case-insensitive " 30D ": includes today(100) + yday(200) + d29(300) = 600, excludes d30(400) & d60(500)
        for rng in ["30d", " 30D "] {
            let r = disp.rpc_appstats(&json!({"range": rng}));
            assert_eq!(r["range"], "30d");
            assert_eq!(r["total_bytes"], json!(600));
            assert_eq!(r["requested_start"], json!(d29));
            assert_eq!(r["requested_end"], json!(today));
            assert_app_dev_conservation(&r);
        }

        // this_week & case-insensitive "This_Week"
        let (_, tw_bounds) = resolve_appstats_preset_bounds(now_i64, "this_week");
        let expected_tw: u64 = day_entries
            .iter()
            .filter(|(dk, _, _)| {
                dk.as_str() >= tw_bounds.start_day.as_str() && dk.as_str() <= today.as_str()
            })
            .map(|(_, _, b)| *b)
            .sum();
        for rng in ["this_week", "This_Week"] {
            let r = disp.rpc_appstats(&json!({"range": rng}));
            assert_eq!(r["range"], "this_week");
            assert_eq!(r["total_bytes"], json!(expected_tw));
            assert_eq!(r["requested_start"], json!(tw_bounds.start_day));
            assert_app_dev_conservation(&r);
        }

        // this_month
        let (_, tm_bounds) = resolve_appstats_preset_bounds(now_i64, "this_month");
        let expected_tm: u64 = day_entries
            .iter()
            .filter(|(dk, _, _)| {
                dk.as_str() >= tm_bounds.start_day.as_str() && dk.as_str() <= today.as_str()
            })
            .map(|(_, _, b)| *b)
            .sum();
        let r_tm = disp.rpc_appstats(&json!({"range": "this_month"}));
        assert_eq!(r_tm["range"], "this_month");
        assert_eq!(r_tm["total_bytes"], json!(expected_tm));
        assert_eq!(r_tm["requested_start"], json!(tm_bounds.start_day));
        assert_app_dev_conservation(&r_tm);

        // all / total: spans all multi-month buckets (1500) and never leaks sentinel "0000-01-01"
        for rng in ["all", "total", " TOTAL "] {
            let r = disp.rpc_appstats(&json!({"range": rng}));
            assert_eq!(r["range"], "all");
            assert_eq!(r["total_bytes"], json!(1500));
            assert_eq!(r["requested_start"], json!(d60));
            assert_ne!(r["requested_start"], json!("0000-01-01"));
            assert_eq!(r["requested_end"], json!(today));
            assert_app_dev_conservation(&r);
        }

        // Empty ledger with range=all: requested_start falls back to today, never "0000-01-01"
        let (eroot, estate, etmp) = temp_dirs("appstats-empty-all");
        let edisp = make_dispatcher(&estate, &etmp).await;
        let r_empty = edisp.rpc_appstats(&json!({"range": "all"}));
        assert_eq!(r_empty["range"], "all");
        assert_eq!(r_empty["total_bytes"], json!(0));
        assert_eq!(r_empty["requested_start"], json!(today));
        assert_ne!(r_empty["requested_start"], json!("0000-01-01"));
        assert_eq!(r_empty["requested_end"], json!(today));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&eroot);
    }

    #[tokio::test]
    async fn test_rpc_appstats_exposes_conserved_active_minutes() {
        let (root, state, tmp) = temp_dirs("appstats-mins");
        let today = format_local_day(now_unix_secs() as i64);

        // Device A: small-packet game (120 KB, 95 active mins!) + huge video download (500 MB, 12 mins)
        // Device B: same game (40 KB, 30 active mins)
        let ledger = json!({
            "v": 2,
            "day": today,
            "days": {
                today.clone(): {
                    "devs": {
                        "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.101", "mac": "aa:bb:cc:dd:ee:01" },
                        "aa:bb:cc:dd:ee:02": { "ip": "192.168.1.102", "mac": "aa:bb:cc:dd:ee:02" }
                    },
                    "hours": {
                        "14": {
                            "aa:bb:cc:dd:ee:01": {
                                "HonorOfKings": [120_000, 40_000, 80_000, 80_000, 40_000, 0, 0, 50],
                                "YouTube":      [500_000_000, 1_000_000, 499_000_000, 0, 0, 499_000_000, 1_000_000, 12]
                            },
                            "aa:bb:cc:dd:ee:02": {
                                "HonorOfKings": [40_000, 15_000, 25_000, 25_000, 15_000, 0, 0, 30]
                            }
                        },
                        "15": {
                            "aa:bb:cc:dd:ee:01": {
                                "HonorOfKings": [90_000, 30_000, 60_000, 60_000, 30_000, 0, 0, 45]
                            }
                        }
                    }
                }
            }
        });
        fs::write(
            state.join("appstats.json"),
            serde_json::to_string(&ledger).unwrap(),
        )
        .unwrap();

        let disp = make_dispatcher(&state, &tmp).await;
        let res = disp.rpc_appstats(&json!({"range": "today", "detail": true}));
        assert_eq!(res["success"], json!(true));
        // Total active device-minutes: (50 + 45) + 12 + 30 = 137
        assert_eq!(res["total_mins"], json!(137));

        let apps = res["apps"].as_array().unwrap();
        let hok = apps.iter().find(|a| a["name"] == "HonorOfKings").unwrap();
        let yt = apps.iter().find(|a| a["name"] == "YouTube").unwrap();
        assert_eq!(hok["mins"], json!(125));
        assert_eq!(yt["mins"], json!(12));

        let devs = res["dev"].as_array().unwrap();
        let dev_a = devs.iter().find(|d| d["ip"] == "192.168.1.101").unwrap();
        let dev_b = devs.iter().find(|d| d["ip"] == "192.168.1.102").unwrap();
        assert_eq!(dev_a["mins"], json!(107));
        assert_eq!(dev_b["mins"], json!(30));

        // Exact conservation: SUM(apps[].mins) === SUM(dev[].mins) === total_mins
        let app_sum_m: u64 = apps.iter().map(|a| a["mins"].as_u64().unwrap()).sum();
        let dev_sum_m: u64 = devs.iter().map(|d| d["mins"].as_u64().unwrap()).sum();
        assert_eq!(app_sum_m, 137);
        assert_eq!(dev_sum_m, 137);

        // per_app also carries exact per-device mins
        let hok_pa = res["per_app"]["HonorOfKings"].as_array().unwrap();
        let pa_a = hok_pa.iter().find(|x| x["ip"] == "192.168.1.101").unwrap();
        let pa_b = hok_pa.iter().find(|x| x["ip"] == "192.168.1.102").unwrap();
        assert_eq!(pa_a["mins"], json!(95));
        assert_eq!(pa_b["mins"], json!(30));

        let _ = fs::remove_dir_all(&root);
    }
}
