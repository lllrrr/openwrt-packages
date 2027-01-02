//! Strictly read-only JSON file cache (keyed by `(mtime, size, ino)` with 128 KB cap),
//! zero-DOM streaming typed loaders + tiny `SummaryCache`, and pure `/proc`, `/sys`, `/etc`,
//! and `statvfs` readers (zero shell forks).

use serde::de::{self, DeserializeOwned, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::HashMap;
use std::ffi::CString;
use std::fmt;
use std::fs;
use std::io::{BufReader, Read};
use std::marker::PhantomData;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

static MONO_ORIGIN: OnceLock<Instant> = OnceLock::new();

/// Process-monotonic milliseconds since first call, strictly `>= 1` so `0` remains
/// a safe "never recorded" sentinel immune to NTP / RTC wall-clock jumps.
pub fn monotonic_ms() -> u64 {
    let origin = MONO_ORIGIN.get_or_init(Instant::now);
    origin
        .elapsed()
        .as_millis()
        .min((u64::MAX - 1) as u128) as u64
        + 1
}

/// Process-monotonic seconds since first call, strictly `>= 1`.
pub fn monotonic_secs() -> u64 {
    let origin = MONO_ORIGIN.get_or_init(Instant::now);
    origin.elapsed().as_secs().saturating_add(1)
}

/// Maximum JSON file size eligible for in-memory DOM caching (128 KiB to keep VmRSS tiny).
pub const MAX_CACHE_BYTES: u64 = 128 * 1024;
/// Maximum number of cached JSON DOM documents (bounded 16-entry LRU).
pub const MAX_CACHE_ENTRIES: usize = 16;
/// Safety cap for uncached JSON reads so corrupt/huge files cannot OOM a 2 GB router.
pub const MAX_READ_BYTES: u64 = 8 * 1024 * 1024;

/// Number of recent days that keep exact hourly app/device buckets before folding
/// older days into daily totals. Bounded by policy retention (`app_days`).
pub fn app_hourly_keep_days(app_days: u64) -> usize {
    app_days.clamp(1, 7) as usize
}

/// Effective hourly retention when the v4 SQLite history engine is active.
/// Lifts the legacy 7-day cap up to 90 days; older days fold losslessly to daily.
pub fn app_hourly_keep_days_with_sqlite(app_days: u64, sqlite_active: bool) -> usize {
    if sqlite_active {
        app_days.clamp(1, 90) as usize
    } else {
        app_hourly_keep_days(app_days)
    }
}
/// Buffer size for streaming typed JSON reads (never loads multi-MB files into a single `String`).
const STREAM_BUF_BYTES: usize = 16 * 1024;
/// Cap on non-feed recent entries retained inside `BlockedIpsSummary` (for `ingressradar`).
const MAX_RECENT_NON_FEED: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StatKey {
    mtime_sec: i64,
    mtime_nsec: i64,
    size: u64,
    ino: u64,
}

fn stat_key(path: &Path) -> Option<StatKey> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let size = meta.size();
    if size > MAX_READ_BYTES {
        return None;
    }
    Some(StatKey {
        mtime_sec: meta.mtime(),
        mtime_nsec: meta.mtime_nsec(),
        size,
        ino: meta.ino(),
    })
}

/// Stream-parse a JSON file directly into a typed struct `T` via a 16 KiB `BufReader`.
/// Never allocates a full-file `String` buffer and never builds a `serde_json::Value` DOM.
pub fn read_json_typed<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_READ_BYTES {
        return None;
    }
    let reader = BufReader::with_capacity(STREAM_BUF_BYTES, file);
    serde_json::from_reader(reader).ok()
}

#[derive(Debug)]
struct CacheEntry {
    key: StatKey,
    val: Arc<Value>,
    seq: u64,
}

#[derive(Debug)]
struct CacheInner {
    map: HashMap<PathBuf, CacheEntry>,
    seq: u64,
}

/// Read-only stat-keyed JSON file cache with a 128 KB per-file cap and 16-entry LRU.
#[derive(Debug, Clone)]
pub struct JsonFileCache {
    inner: Arc<Mutex<CacheInner>>,
}

impl Default for JsonFileCache {
    fn default() -> Self {
        Self::new()
    }
}

impl JsonFileCache {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(CacheInner {
                map: HashMap::new(),
                seq: 0,
            })),
        }
    }

    /// Load and parse a JSON file using `(mtime, size, ino)` validation.
    /// Files larger than `MAX_CACHE_BYTES` bypass the cache so large files are never pinned.
    pub fn load(&self, path: &Path) -> Option<Arc<Value>> {
        let Some(key) = stat_key(path) else {
            if let Ok(mut g) = self.inner.lock() {
                g.map.remove(path);
            }
            return None;
        };

        if key.size > MAX_CACHE_BYTES {
            if let Ok(mut g) = self.inner.lock() {
                g.map.remove(path);
            }
            return read_json_typed::<Value>(path).map(Arc::new);
        }

        if let Ok(mut g) = self.inner.lock() {
            let hit = g.map.get(path).map(|e| e.key == key).unwrap_or(false);
            if hit {
                g.seq = g.seq.wrapping_add(1);
                let seq = g.seq;
                if let Some(entry) = g.map.get_mut(path) {
                    entry.seq = seq;
                    return Some(Arc::clone(&entry.val));
                }
            }
        }

        let raw = read_string_bounded(path, MAX_CACHE_BYTES as usize + 1)?;
        let parsed: Value = serde_json::from_str(&raw).ok()?;
        let arc = Arc::new(parsed);

        if raw.len() as u64 <= MAX_CACHE_BYTES {
            if let Ok(mut g) = self.inner.lock() {
                if !g.map.contains_key(path) && g.map.len() >= MAX_CACHE_ENTRIES {
                    if let Some(oldest) = g
                        .map
                        .iter()
                        .min_by_key(|(_, e)| e.seq)
                        .map(|(k, _)| k.clone())
                    {
                        g.map.remove(&oldest);
                    }
                }
                g.seq = g.seq.wrapping_add(1);
                let seq = g.seq;
                g.map.insert(
                    path.to_path_buf(),
                    CacheEntry {
                        key,
                        val: Arc::clone(&arc),
                        seq,
                    },
                );
            }
        }

        Some(arc)
    }

    /// Load a JSON file or return an empty JSON object if missing/unparseable.
    pub fn load_object_or_empty(&self, path: &Path) -> Arc<Value> {
        self.load(path)
            .filter(|v| v.is_object())
            .unwrap_or_else(|| Arc::new(Value::Object(serde_json::Map::new())))
    }

    /// Number of currently cached entries (for diagnostics/tests).
    pub fn len(&self) -> usize {
        self.inner.lock().map(|g| g.map.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Evict a single cached file path immediately after an atomic write.
    pub fn invalidate(&self, path: &Path) {
        if let Ok(mut g) = self.inner.lock() {
            g.map.remove(path);
        }
    }

    /// Evict all cached JSON DOM entries (used on soft memory watermark).
    pub fn clear(&self) {
        if let Ok(mut g) = self.inner.lock() {
            g.map.clear();
        }
    }
}

// ---------- Lenient Zero-DOM Serde Helpers ----------

macro_rules! ignore_json_null_some {
    ($de:lifetime, $default:expr) => {
        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok($default)
        }
        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok($default)
        }
        fn visit_some<D: Deserializer<$de>>(self, de: D) -> Result<Self::Value, D::Error> {
            de.deserialize_any(self)
        }
    };
}

macro_rules! ignore_json_scalars {
    ($de:lifetime, $default:expr) => {
        fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
            Ok($default)
        }
        fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
            Ok($default)
        }
        fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
            Ok($default)
        }
        fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
            Ok($default)
        }
        fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
            Ok($default)
        }
        ignore_json_null_some!($de, $default);
    };
}

macro_rules! ignore_json_seq {
    ($de:lifetime, $default:expr) => {
        fn visit_seq<A: SeqAccess<$de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok($default)
        }
    };
}

macro_rules! ignore_json_map {
    ($de:lifetime, $default:expr) => {
        fn visit_map<A: MapAccess<$de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok($default)
        }
    };
}

/// Wrapper that deserializes a JSON object into `Some(T)` and skips any non-object value
/// (`null`, bool, number, string, array) with zero heap allocation into `None`.
#[derive(Debug, Clone)]
pub struct MaybeObj<T>(pub Option<T>);

impl<T> Default for MaybeObj<T> {
    fn default() -> Self {
        Self(None)
    }
}

impl<T: Serialize> Serialize for MaybeObj<T> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match &self.0 {
            Some(v) => v.serialize(serializer),
            None => serializer.serialize_none(),
        }
    }
}

struct MaybeObjVisitor<T>(PhantomData<T>);

impl<'de, T: Deserialize<'de>> Visitor<'de> for MaybeObjVisitor<T> {
    type Value = MaybeObj<T>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON object or ignored non-object")
    }

    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
        let val = T::deserialize(de::value::MapAccessDeserializer::new(map))?;
        Ok(MaybeObj(Some(val)))
    }

    ignore_json_seq!('de, MaybeObj(None));
    ignore_json_scalars!('de, MaybeObj(None));
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for MaybeObj<T> {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(MaybeObjVisitor(PhantomData))
    }
}

struct LenientOptU64Visitor;

impl<'de> Visitor<'de> for LenientOptU64Visitor {
    type Value = Option<u64>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a lenient optional u64")
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Some(v))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok((v >= 0).then_some(v as u64))
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
        Ok((v.is_finite() && v >= 0.0).then_some(v as u64))
    }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok(v.trim().parse::<u64>().ok())
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    ignore_json_null_some!('de, None);
    ignore_json_seq!('de, None);
    ignore_json_map!('de, None);
}

pub fn de_opt_u64_lenient<'de, D: Deserializer<'de>>(de: D) -> Result<Option<u64>, D::Error> {
    de.deserialize_any(LenientOptU64Visitor)
}

pub fn de_u64_lenient<'de, D: Deserializer<'de>>(de: D) -> Result<u64, D::Error> {
    Ok(de_opt_u64_lenient(de)?.unwrap_or(0))
}

pub fn de_u16_lenient<'de, D: Deserializer<'de>>(de: D) -> Result<u16, D::Error> {
    Ok(de_opt_u64_lenient(de)?
        .and_then(|v| u16::try_from(v).ok())
        .unwrap_or(0))
}

struct LenientOptF64Visitor;

impl<'de> Visitor<'de> for LenientOptF64Visitor {
    type Value = Option<f64>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an optional f64")
    }

    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
        Ok(Some(v))
    }
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Some(v as f64))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok(Some(v as f64))
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    ignore_json_null_some!('de, None);
    ignore_json_seq!('de, None);
    ignore_json_map!('de, None);
}

pub fn de_opt_f64<'de, D: Deserializer<'de>>(de: D) -> Result<Option<f64>, D::Error> {
    de.deserialize_any(LenientOptF64Visitor)
}

struct LenientOptNumberVisitor;

impl<'de> Visitor<'de> for LenientOptNumberVisitor {
    type Value = Option<serde_json::Number>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an optional JSON number")
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Some(serde_json::Number::from(v)))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok(Some(serde_json::Number::from(v)))
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
        Ok(serde_json::Number::from_f64(v))
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    ignore_json_null_some!('de, None);
    ignore_json_seq!('de, None);
    ignore_json_map!('de, None);
}

pub fn de_opt_number<'de, D: Deserializer<'de>>(
    de: D,
) -> Result<Option<serde_json::Number>, D::Error> {
    de.deserialize_any(LenientOptNumberVisitor)
}

struct LenientOptStringVisitor;

impl<'de> Visitor<'de> for LenientOptStringVisitor {
    type Value = Option<String>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an optional string")
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok(Some(v.to_owned()))
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
        Ok(Some(v))
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(None)
    }
    ignore_json_null_some!('de, None);
    ignore_json_seq!('de, None);
    ignore_json_map!('de, None);
}

pub fn de_opt_string<'de, D: Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    de.deserialize_any(LenientOptStringVisitor)
}

pub fn de_string_or_default<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    Ok(de_opt_string(de)?.unwrap_or_default())
}

struct LenientOptBoolVisitor;

impl<'de> Visitor<'de> for LenientOptBoolVisitor {
    type Value = Option<bool>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an optional bool")
    }

    fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
        Ok(Some(v))
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(None)
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
    ignore_json_null_some!('de, None);
    ignore_json_seq!('de, None);
    ignore_json_map!('de, None);
}

pub fn de_opt_bool<'de, D: Deserializer<'de>>(de: D) -> Result<Option<bool>, D::Error> {
    de.deserialize_any(LenientOptBoolVisitor)
}

pub fn de_bool_or_false<'de, D: Deserializer<'de>>(de: D) -> Result<bool, D::Error> {
    Ok(de_opt_bool(de)?.unwrap_or(false))
}

struct LenientOptIdVisitor;

impl<'de> Visitor<'de> for LenientOptIdVisitor {
    type Value = Option<String>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a string or numeric identifier")
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok((!v.is_empty()).then(|| v.to_owned()))
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
        Ok((!v.is_empty()).then_some(v))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok(Some(v.to_string()))
    }
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(Some(v.to_string()))
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
        Ok(v.is_finite().then(|| v.to_string()))
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }
    ignore_json_null_some!('de, None);
    ignore_json_seq!('de, None);
    ignore_json_map!('de, None);
}

pub fn de_opt_id<'de, D: Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    de.deserialize_any(LenientOptIdVisitor)
}

pub fn de_id_or_empty<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    Ok(de_opt_id(de)?.unwrap_or_default())
}

struct VecOrEmptyVisitor<T>(PhantomData<T>);

impl<'de, T: Deserialize<'de>> Visitor<'de> for VecOrEmptyVisitor<T> {
    type Value = Vec<T>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON array or empty fallback")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut out = Vec::new();
        while let Some(elem) = seq.next_element()? {
            out.push(elem);
        }
        Ok(out)
    }

    ignore_json_map!('de, Vec::new());
    ignore_json_scalars!('de, Vec::new());
}

pub fn de_vec_or_empty<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    de: D,
) -> Result<Vec<T>, D::Error> {
    de.deserialize_any(VecOrEmptyVisitor(PhantomData))
}

struct LenientIdElem(String);
impl<'de> Deserialize<'de> for LenientIdElem {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_id_or_empty(de).map(Self)
    }
}

struct IdVecVisitor;

impl<'de> Visitor<'de> for IdVecVisitor {
    type Value = Vec<String>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an array of string or numeric ids")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut out = Vec::new();
        while let Some(elem) = seq.next_element::<LenientIdElem>()? {
            out.push(elem.0);
        }
        Ok(out)
    }

    ignore_json_map!('de, Vec::new());
    ignore_json_scalars!('de, Vec::new());
}

pub fn de_id_vec_or_empty<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<String>, D::Error> {
    de.deserialize_any(IdVecVisitor)
}

struct LenientStrElem(String);
impl<'de> Deserialize<'de> for LenientStrElem {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_string_or_default(de).map(Self)
    }
}

struct StrVecVisitor;

impl<'de> Visitor<'de> for StrVecVisitor {
    type Value = Vec<String>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an array of strings")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut out = Vec::new();
        while let Some(elem) = seq.next_element::<LenientStrElem>()? {
            out.push(elem.0);
        }
        Ok(out)
    }

    ignore_json_map!('de, Vec::new());
    ignore_json_scalars!('de, Vec::new());
}

pub fn de_str_vec_or_empty<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<String>, D::Error> {
    de.deserialize_any(StrVecVisitor)
}

struct OptMapVisitor<V>(PhantomData<V>);

impl<'de, V: Deserialize<'de>> Visitor<'de> for OptMapVisitor<V> {
    type Value = Option<HashMap<String, V>>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON object map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = HashMap::new();
        while let Some((k, v)) = map.next_entry::<String, V>()? {
            out.insert(k, v);
        }
        Ok(Some(out))
    }

    ignore_json_seq!('de, None);
    ignore_json_scalars!('de, None);
}

pub fn de_opt_map<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    de: D,
) -> Result<Option<HashMap<String, V>>, D::Error> {
    de.deserialize_any(OptMapVisitor(PhantomData))
}

pub fn de_map_or_empty<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    de: D,
) -> Result<HashMap<String, V>, D::Error> {
    Ok(de_opt_map(de)?.unwrap_or_default())
}

struct LenientU64Elem(u64);
impl<'de> Deserialize<'de> for LenientU64Elem {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_u64_lenient(de).map(Self)
    }
}

struct U64MapVisitor;

impl<'de> Visitor<'de> for U64MapVisitor {
    type Value = HashMap<String, u64>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a map of string to lenient u64")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = HashMap::new();
        while let Some((k, v)) = map.next_entry::<String, LenientU64Elem>()? {
            out.insert(k, v.0);
        }
        Ok(out)
    }

    ignore_json_seq!('de, HashMap::new());
    ignore_json_scalars!('de, HashMap::new());
}

pub fn de_u64_map_or_empty<'de, D: Deserializer<'de>>(
    de: D,
) -> Result<HashMap<String, u64>, D::Error> {
    de.deserialize_any(U64MapVisitor)
}

struct LenientBoolElem(bool);
impl<'de> Deserialize<'de> for LenientBoolElem {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_bool_or_false(de).map(Self)
    }
}

struct BoolMapVisitor;

impl<'de> Visitor<'de> for BoolMapVisitor {
    type Value = HashMap<String, bool>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a map of string to bool")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = HashMap::new();
        while let Some((k, v)) = map.next_entry::<String, LenientBoolElem>()? {
            out.insert(k, v.0);
        }
        Ok(out)
    }

    ignore_json_seq!('de, HashMap::new());
    ignore_json_scalars!('de, HashMap::new());
}

pub fn de_bool_map_or_empty<'de, D: Deserializer<'de>>(
    de: D,
) -> Result<HashMap<String, bool>, D::Error> {
    de.deserialize_any(BoolMapVisitor)
}

// ---------- Pure-RAM Honk/Conntrack/Traffic Hot-Path State ----------

/// Incremental per-flow byte baseline retained in RAM (never persisted to tmpfs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct SeenFlowBytes {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub u: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub d: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub t: u64,
}

/// WAN interface byte counter baseline retained in RAM.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct TrafficBaseline {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub rx: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub tx: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub ts: u64,
    #[serde(default)]
    pub dev: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct TrafficBpsSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub pu: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub pd: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct TrafficRingSampleSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub ts: u64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_number"
    )]
    pub dt: Option<serde_json::Number>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub dt_ms: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub dn: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub up: Option<u64>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub pu: u64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub bdd: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub bdu: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub bpd: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "de_opt_u64_lenient"
    )]
    pub bpu: Option<u64>,
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct LenientU64(pub u64);

impl<'de> Deserialize<'de> for LenientU64 {
    fn deserialize<D: serde::Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_u64_lenient(de).map(Self)
    }
}

impl Serialize for LenientU64 {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u64(self.0)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct TrafficLiveSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub ts: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub dt: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub dt_ms: u64,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    pub bps: HashMap<String, MaybeObj<TrafficBpsSlim>>,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    pub conns: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_opt_map")]
    pub direct_conns: Option<HashMap<String, LenientU64>>,
    #[serde(default, deserialize_with = "de_opt_map")]
    pub proxy_conns: Option<HashMap<String, LenientU64>>,
    #[serde(default, deserialize_with = "de_bool_map_or_empty")]
    pub capped: HashMap<String, bool>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    pub ring: Vec<TrafficRingSampleSlim>,
}

impl TrafficLiveSlim {
    /// Validate a disk-seeded live snapshot against the same 120s freshness guard used
    /// on startup and normalize legacy `dt`/`dt_ms` units.
    pub(crate) fn normalize_fresh_seed(mut self, now_sec: u64) -> Option<Self> {
        if self.ts == 0 || now_sec.abs_diff(self.ts) > 120 {
            return None;
        }
        if self.dt_ms == 0 {
            self.dt_ms = self.dt.max(1).saturating_mul(1000);
        }
        if self.dt == 0 && self.dt_ms > 0 {
            self.dt = ((self.dt_ms + 500) / 1000).max(1);
        }
        Some(self)
    }
}

/// In-process RAM state for the `honkpoll` hot path. All incremental flow baselines,
/// WAN counters, live rates, and the live ring live here; only throttled snapshots
/// of `live` are mirrored to `/tmp/zora-traffic-live.json` for external inspectors.
#[derive(Debug, Default)]
pub(crate) struct TrafficRamState {
    pub seen: HashMap<String, SeenFlowBytes>,
    pub ct: HashMap<String, SeenFlowBytes>,
    pub wan: Option<TrafficBaseline>,
    pub live: TrafficLiveSlim,
    /// Monotonic milliseconds of the previous sample (None after cold/disk seeding).
    pub last_sample_ms: Option<u64>,
    /// Monotonic milliseconds of the last throttled live snapshot write.
    pub last_live_snapshot_write_ms: u64,
    /// Bumped on every accepted sample so cached trafficlive snapshots refresh truthfully.
    pub generation: u64,
    /// Bumped only by `trafficreset` so in-flight honkpoll samples can discard safely.
    pub reset_epoch: u64,
}

struct Maybe4Way(Option<[u64; 4]>);

struct Maybe4WayVisitor;

impl<'de> Visitor<'de> for Maybe4WayVisitor {
    type Value = Maybe4Way;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a 4-element u64 array")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut arr = [0u64; 4];
        let mut i = 0usize;
        while let Some(v) = seq.next_element::<LenientU64Elem>()? {
            if i < 4 {
                arr[i] = v.0;
            }
            i += 1;
        }
        Ok(Maybe4Way(Some(arr)))
    }

    ignore_json_map!('de, Maybe4Way(None));
    ignore_json_scalars!('de, Maybe4Way(None));
}

impl<'de> Deserialize<'de> for Maybe4Way {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(Maybe4WayVisitor)
    }
}

struct Dev4WayMapVisitor;

impl<'de> Visitor<'de> for Dev4WayMapVisitor {
    type Value = HashMap<String, [u64; 4]>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a map of ip to 4-way byte array")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = HashMap::new();
        while let Some((k, v)) = map.next_entry::<String, Maybe4Way>()? {
            if let Some(arr) = v.0 {
                out.insert(k, arr);
            }
        }
        Ok(out)
    }

    ignore_json_seq!('de, HashMap::new());
    ignore_json_scalars!('de, HashMap::new());
}

pub fn de_dev_4way_map<'de, D: Deserializer<'de>>(
    de: D,
) -> Result<HashMap<String, [u64; 4]>, D::Error> {
    de.deserialize_any(Dev4WayMapVisitor)
}

// ---------- Typed Summary Cache (Zero Multi-MB DOMs) ----------

#[derive(Deserialize)]
#[serde(untagged)]
enum FeedId {
    Str(String),
    Num(i64),
    Unum(u64),
    Other(IgnoredAny),
}

impl FeedId {
    fn into_non_empty_string(self) -> Option<String> {
        match self {
            Self::Str(s) if !s.is_empty() => Some(s),
            Self::Str(_) | Self::Other(_) => None,
            Self::Num(n) => Some(n.to_string()),
            Self::Unum(n) => Some(n.to_string()),
        }
    }
}

#[derive(Deserialize)]
struct AppFeedSlim {
    #[serde(default)]
    feed: Option<FeedId>,
}

/// Tiny extracted summary of `/etc/zora/apps.json` (1.9 MB on disk -> ~200 B in RAM).
#[derive(Debug, Clone, Default)]
pub struct AppsFeedSummary {
    pub total_apps: usize,
    pub feed_counts: HashMap<String, u64>,
}

struct AppsSeqVisitor;

impl<'de> Visitor<'de> for AppsSeqVisitor {
    type Value = AppsFeedSummary;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an apps array")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut summary = AppsFeedSummary::default();
        while let Some(item) = seq.next_element::<MaybeObj<AppFeedSlim>>()? {
            summary.total_apps += 1;
            if let Some(fid) = item
                .0
                .and_then(|app| app.feed)
                .and_then(FeedId::into_non_empty_string)
            {
                *summary.feed_counts.entry(fid).or_insert(0) += 1;
            }
        }
        Ok(summary)
    }

    ignore_json_map!('de, AppsFeedSummary::default());
    ignore_json_scalars!('de, AppsFeedSummary::default());
}

fn de_apps_seq<'de, D: Deserializer<'de>>(de: D) -> Result<AppsFeedSummary, D::Error> {
    de.deserialize_any(AppsSeqVisitor)
}

#[derive(Default, Deserialize)]
struct AppsFileSlim {
    #[serde(default, deserialize_with = "de_apps_seq")]
    apps: AppsFeedSummary,
}

/// Lean non-feed blocked IP record retained for `ingressradar` (capped at 50 most recent).
#[derive(Debug, Clone)]
pub struct BlockedIpSlim {
    pub ip: String,
    pub note: String,
    pub source: String,
    pub ts: u64,
    pub expires: Option<u64>,
}

/// Tiny extracted summary of `/etc/zora/blocked_ips.json` (~500 KB on disk -> few KB in RAM).
#[derive(Debug, Clone, Default)]
pub struct BlockedIpsSummary {
    pub total: usize,
    pub v4: usize,
    pub v6: usize,
    pub auto_total: usize,
    pub auto_timestamps: Vec<u64>,
    /// `(since, positive expires)` pairs for `source == "auto"` entries so `ingressradar` skips expired bans.
    pub auto_since_expires: Vec<(u64, Option<u64>)>,
    /// Non-expiring (`expires` is `None` or `0`) `source == "feed"` entries.
    pub feed_permanent: usize,
    /// Positive `expires` timestamps for `source == "feed"` entries (evaluated against `now_ts`).
    pub feed_expiring: Vec<u64>,
    /// Non-expiring (`expires` is `None` or `0`) non-feed object entries.
    pub non_feed_permanent: usize,
    /// Positive `expires` timestamps for non-feed object entries (evaluated against `now_ts`).
    pub non_feed_expiring: Vec<u64>,
    pub feed_counts: HashMap<String, u64>,
    pub recent_non_feed: Vec<BlockedIpSlim>,
}

impl BlockedIpsSummary {
    /// Count active (non-expired) `source == "feed"` entries at `now_ts`.
    pub fn active_feed_rules(&self, now_ts: u64) -> usize {
        self.feed_permanent
            + self
                .feed_expiring
                .iter()
                .filter(|&&exp| exp > now_ts)
                .count()
    }

    /// Count active (non-expired) non-feed entries at `now_ts`.
    pub fn active_non_feed_blocks(&self, now_ts: u64) -> usize {
        self.non_feed_permanent
            + self
                .non_feed_expiring
                .iter()
                .filter(|&&exp| exp > now_ts)
                .count()
    }

    /// Count active (non-expired) `source == "auto"` entries with `since >= cutoff` at `now_ts`.
    pub fn active_auto_since(&self, now_ts: u64, cutoff: u64) -> usize {
        self.auto_since_expires
            .iter()
            .filter(|&&(ts, exp)| ts >= cutoff && !matches!(exp, Some(e) if e <= now_ts))
            .count()
    }
}

#[derive(Deserialize)]
struct BlockedIpMetaSlim {
    #[serde(default, deserialize_with = "de_opt_id")]
    feed: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    source: Option<String>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    since: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    note: String,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    expires: Option<u64>,
}

struct BlockedIpsSummaryVisitor;

impl<'de> Visitor<'de> for BlockedIpsSummaryVisitor {
    type Value = BlockedIpsSummary;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a blocked_ips JSON map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = BlockedIpsSummary::default();
        while let Some((ip, maybe_meta)) = map.next_entry::<String, MaybeObj<BlockedIpMetaSlim>>()?
        {
            out.total += 1;
            if ip.contains(':') {
                out.v6 += 1;
            } else {
                out.v4 += 1;
            }
            let Some(meta) = maybe_meta.0 else {
                continue;
            };
            if let Some(fid) = meta.feed {
                *out.feed_counts.entry(fid).or_insert(0) += 1;
            }
            let src = meta.source.as_deref().unwrap_or("manual");
            let pos_exp = meta.expires.filter(|&e| e > 0);
            if src == "auto" {
                out.auto_total += 1;
                out.auto_timestamps.push(meta.since);
                out.auto_since_expires.push((meta.since, pos_exp));
            }
            if src == "feed" {
                if let Some(exp) = pos_exp {
                    out.feed_expiring.push(exp);
                } else {
                    out.feed_permanent += 1;
                }
            } else {
                if let Some(exp) = pos_exp {
                    out.non_feed_expiring.push(exp);
                } else {
                    out.non_feed_permanent += 1;
                }
                out.recent_non_feed.push(BlockedIpSlim {
                    ip,
                    note: meta.note,
                    source: src.to_string(),
                    ts: meta.since,
                    expires: meta.expires,
                });
                if out.recent_non_feed.len() >= 128 {
                    out.recent_non_feed.sort_by_key(|b| Reverse(b.ts));
                    out.recent_non_feed.truncate(MAX_RECENT_NON_FEED);
                }
            }
        }
        out.recent_non_feed.sort_by_key(|b| Reverse(b.ts));
        out.recent_non_feed.truncate(MAX_RECENT_NON_FEED);
        Ok(out)
    }

    ignore_json_seq!('de, BlockedIpsSummary::default());
    ignore_json_scalars!('de, BlockedIpsSummary::default());
}

impl<'de> Deserialize<'de> for BlockedIpsSummary {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(BlockedIpsSummaryVisitor)
    }
}

const GENERIC_TLDS: &[&str] = &[
    "cn", "com", "net", "org", "io", "gov", "edu", "top", "wang", "cc", "tv", "me", "co", "uk",
    "jp", "hk", "tw", "us", "de", "eu", "ru", "kr", "sg", "au", "fr", "info", "biz", "xyz", "vip",
    "club", "site", "online", "shop", "app", "dev", "ai", "cloud",
];

#[derive(Debug, Clone)]
struct WildcardHostRule {
    pattern: String,
    manual: bool,
    literal_len: usize,
    app_idx: u16,
}

#[derive(Debug, Clone, Copy)]
struct IpCidrRule {
    network: u32,
    mask: u32,
    prefix_len: u8,
    manual: bool,
    app_idx: u16,
}

/// Compact hostname + IPv4/CIDR application matcher streamed directly from `/etc/zora/apps.json`
/// without ever allocating a `serde_json::Value` DOM. Port-only signatures are strictly ignored.
#[derive(Debug, Clone, Default)]
pub struct AppsMatcherSummary {
    app_names: Vec<String>,
    app_classes: Vec<String>,
    manual_suffix: HashMap<String, u16>,
    auto_suffix: HashMap<String, (u16, u8)>,
    manual_brand: HashMap<String, u16>,
    auto_brand: HashMap<String, (u16, u8)>,
    wildcards: Vec<WildcardHostRule>,
    ip_rules: Vec<IpCidrRule>,
}

impl AppsMatcherSummary {
    fn insert_host_rule(&mut self, raw: &str, manual: bool, tier: u8, app_idx: u16) {
        let mut h = raw.trim().to_ascii_lowercase();
        while h.ends_with('.') {
            h.pop();
        }
        if h.is_empty() {
            return;
        }

        // Strip leading wildcard/dot prefixes (`*.foo.com`, `.foo.com` -> `foo.com`).
        let stripped = h.trim_start_matches("*.").trim_start_matches('.');
        if stripped.is_empty() {
            return;
        }

        if stripped.contains('.') {
            if !stripped.contains('*') {
                if manual {
                    self.manual_suffix
                        .entry(stripped.to_string())
                        .or_insert(app_idx);
                } else {
                    match self.auto_suffix.get_mut(stripped) {
                        Some((existing_idx, existing_tier)) => {
                            if tier < *existing_tier {
                                *existing_idx = app_idx;
                                *existing_tier = tier;
                            }
                        }
                        None => {
                            self.auto_suffix
                                .insert(stripped.to_string(), (app_idx, tier));
                        }
                    }
                }
            } else {
                let literal_len = stripped.bytes().filter(|&b| b != b'*').count();
                self.wildcards.push(WildcardHostRule {
                    pattern: stripped.to_string(),
                    manual,
                    literal_len,
                    app_idx,
                });
            }
        } else if !stripped.contains('*')
            && stripped.len() >= 4
            && !stripped.starts_with("xn--")
            && !GENERIC_TLDS.contains(&stripped)
        {
            if manual {
                self.manual_brand
                    .entry(stripped.to_string())
                    .or_insert(app_idx);
            } else {
                match self.auto_brand.get_mut(stripped) {
                    Some((existing_idx, existing_tier)) => {
                        if tier < *existing_tier {
                            *existing_idx = app_idx;
                            *existing_tier = tier;
                        }
                    }
                    None => {
                        self.auto_brand
                            .insert(stripped.to_string(), (app_idx, tier));
                    }
                }
            }
        }
    }

    fn insert_ip_rule(&mut self, raw: &str, manual: bool, app_idx: u16) {
        if let Some((network, mask, prefix_len)) = parse_ipv4_cidr(raw) {
            self.ip_rules.push(IpCidrRule {
                network,
                mask,
                prefix_len,
                manual,
                app_idx,
            });
        }
    }

    fn finalize(&mut self) {
        // Prefer manual rules first, then longer literal/prefix specificity.
        self.wildcards.sort_by(|a, b| {
            b.manual
                .cmp(&a.manual)
                .then_with(|| b.literal_len.cmp(&a.literal_len))
        });
        self.ip_rules.sort_by(|a, b| {
            b.manual
                .cmp(&a.manual)
                .then_with(|| b.prefix_len.cmp(&a.prefix_len))
        });
    }

    /// Match a flow strictly by hostname (exact/suffix/wildcard/brand) or IPv4/CIDR.
    /// Never matches by port alone. Returns `""` when unmatched.
    pub fn match_flow(&self, domain: &str, dst_ip: &str) -> &str {
        let dom_raw = domain.trim();
        if !dom_raw.is_empty() {
            let dom = dom_raw.to_ascii_lowercase();
            let dom = dom.trim_end_matches('.');
            if !dom.is_empty() {
                if let Some(idx) = lookup_domain_suffix(&self.manual_suffix, dom) {
                    return self.app_name(idx);
                }
                if let Some(idx) = lookup_domain_brand(&self.manual_brand, dom) {
                    return self.app_name(idx);
                }
                for w in self.wildcards.iter().filter(|w| w.manual) {
                    if wildcard_match(&w.pattern, dom) {
                        return self.app_name(w.app_idx);
                    }
                }
                if let Some((idx, _)) = lookup_domain_suffix(&self.auto_suffix, dom) {
                    return self.app_name(idx);
                }
                if let Some((idx, _)) = lookup_domain_brand(&self.auto_brand, dom) {
                    return self.app_name(idx);
                }
                for w in self.wildcards.iter().filter(|w| !w.manual) {
                    if wildcard_match(&w.pattern, dom) {
                        return self.app_name(w.app_idx);
                    }
                }
            }
        }

        if let Ok(v4) = dst_ip.trim().parse::<Ipv4Addr>() {
            let ip_u32 = u32::from(v4);
            for r in &self.ip_rules {
                if (ip_u32 & r.mask) == r.network {
                    return self.app_name(r.app_idx);
                }
            }
        }

        ""
    }

    fn app_name(&self, idx: u16) -> &str {
        self.app_names
            .get(idx as usize)
            .map(String::as_str)
            .unwrap_or("")
    }

    /// Application class (e.g. "video", "social") for a matched app name; empty if unknown.
    pub fn app_class(&self, name: &str) -> &str {
        if name.is_empty() {
            return "";
        }
        if let Some(idx) = self.app_names.iter().position(|n| n == name) {
            return self.app_classes.get(idx).map(String::as_str).unwrap_or("");
        }
        ""
    }

    /// Sorted `(app_name, lowercase_class)` catalog from `apps.json` (used for UI picker search).
    pub fn app_catalog(&self) -> Vec<(String, String)> {
        let mut map: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
        for (i, name) in self.app_names.iter().enumerate() {
            if name.is_empty() {
                continue;
            }
            let cls = self
                .app_classes
                .get(i)
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            map.entry(name.clone())
                .and_modify(|cur| {
                    if cur.is_empty() && !cls.is_empty() {
                        *cur = cls.clone();
                    }
                })
                .or_insert(cls);
        }
        map.into_iter().collect()
    }
}

fn lookup_domain_suffix<T: Copy>(table: &HashMap<String, T>, dom: &str) -> Option<T> {
    if table.is_empty() {
        return None;
    }
    let mut rest = dom;
    loop {
        if let Some(&val) = table.get(rest) {
            return Some(val);
        }
        let dot = rest.find('.')?;
        rest = &rest[dot + 1..];
    }
}

fn lookup_domain_brand<T: Copy>(table: &HashMap<String, T>, dom: &str) -> Option<T> {
    if table.is_empty() {
        return None;
    }
    let mut rest = dom;
    let mut is_first = true;
    loop {
        match rest.find('.') {
            Some(dot) => {
                let label = &rest[..dot];
                if let Some(&val) = table.get(label) {
                    return Some(val);
                }
                rest = &rest[dot + 1..];
                is_first = false;
            }
            None => {
                if is_first {
                    return table.get(rest).copied();
                }
                return None;
            }
        }
    }
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p = pattern.as_bytes();
    let t = text.as_bytes();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_ti = 0usize;

    while ti < t.len() {
        if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_idx = Some(pi);
            match_ti = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_ti += 1;
            ti = match_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

fn parse_ipv4_cidr(raw: &str) -> Option<(u32, u32, u8)> {
    let s = raw.trim();
    if s.is_empty() || s.contains(':') {
        return None;
    }
    let (ip_part, prefix_len) = match s.split_once('/') {
        Some((ip_s, plen_s)) => {
            let p: u8 = plen_s.trim().parse().ok()?;
            if p == 0 || p > 32 {
                return None;
            }
            (ip_s.trim(), p)
        }
        None => (s, 32),
    };
    let v4: Ipv4Addr = ip_part.parse().ok()?;
    let mask = if prefix_len == 32 {
        u32::MAX
    } else {
        !0u32 << (32 - u32::from(prefix_len))
    };
    let network = u32::from(v4) & mask;
    Some((network, mask, prefix_len))
}

#[derive(Default, Deserialize)]
struct AppSigMatcherSlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    host: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    ip: String,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    manual: bool,
}

#[derive(Default, Deserialize)]
struct AppEntryMatcherSlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    class: String,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    curated: bool,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    generic: bool,
    #[serde(default)]
    feed: Option<FeedId>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    sigs: Vec<MaybeObj<AppSigMatcherSlim>>,
}

struct AppsMatcherSeqVisitor;

impl<'de> Visitor<'de> for AppsMatcherSeqVisitor {
    type Value = AppsMatcherSummary;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an apps array for matcher summary")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut matcher = AppsMatcherSummary::default();
        while let Some(item) = seq.next_element::<MaybeObj<AppEntryMatcherSlim>>()? {
            let Some(app) = item.0 else { continue };
            let name = app.name.trim();
            if name.is_empty() || app.sigs.is_empty() {
                continue;
            }
            let app_class = app.class.trim().to_string();
            let has_feed = app
                .feed
                .and_then(FeedId::into_non_empty_string)
                .is_some();
            let tier: u8 = if app.curated || (!app.generic && !has_feed) {
                0
            } else if !app.generic {
                1
            } else {
                2
            };

            let mut app_idx_opt: Option<u16> = None;
            for sig_maybe in app.sigs {
                let Some(sig) = sig_maybe.0 else { continue };
                let has_host = !sig.host.trim().is_empty();
                let has_ip = !sig.ip.trim().is_empty();
                // STRICT GUARDRAIL: never match by port alone!
                if !has_host && !has_ip {
                    continue;
                }
                let idx = match app_idx_opt {
                    Some(i) => i,
                    None => {
                        let Ok(i) = u16::try_from(matcher.app_names.len()) else {
                            break;
                        };
                        matcher.app_names.push(name.to_string());
                        matcher.app_classes.push(app_class.clone());
                        app_idx_opt = Some(i);
                        i
                    }
                };
                if has_host {
                    matcher.insert_host_rule(&sig.host, sig.manual, tier, idx);
                }
                if has_ip {
                    matcher.insert_ip_rule(&sig.ip, sig.manual, idx);
                }
            }
        }
        matcher.finalize();
        Ok(matcher)
    }

    ignore_json_map!('de, AppsMatcherSummary::default());
    ignore_json_scalars!('de, AppsMatcherSummary::default());
}

fn de_apps_matcher_seq<'de, D: Deserializer<'de>>(de: D) -> Result<AppsMatcherSummary, D::Error> {
    de.deserialize_any(AppsMatcherSeqVisitor)
}

#[derive(Default, Deserialize)]
struct AppsMatcherFileSlim {
    #[serde(default, deserialize_with = "de_apps_matcher_seq")]
    apps: AppsMatcherSummary,
}

#[derive(Debug)]
struct SummaryEntry<T> {
    path: PathBuf,
    key: StatKey,
    val: Arc<T>,
}

#[derive(Debug, Default)]
struct SummaryCacheInner {
    apps: Option<SummaryEntry<AppsFeedSummary>>,
    apps_matcher: Option<SummaryEntry<AppsMatcherSummary>>,
    blocked_ips: Option<SummaryEntry<BlockedIpsSummary>>,
}

/// Stat-keyed cache holding ONLY tiny extracted summaries for large multi-hundred-KB/MB files
/// (`apps.json`, `blocked_ips.json`), never retaining full `serde_json::Value` DOMs.
#[derive(Debug, Clone, Default)]
pub struct SummaryCache {
    inner: Arc<Mutex<SummaryCacheInner>>,
}

impl SummaryCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Return cached or freshly streamed `AppsFeedSummary` for `/etc/zora/apps.json`.
    pub fn apps_feed_summary(&self, path: &Path) -> Arc<AppsFeedSummary> {
        let Some(key) = stat_key(path) else {
            if let Ok(mut g) = self.inner.lock() {
                if matches!(g.apps.as_ref(), Some(e) if e.path.as_path() == path) {
                    g.apps = None;
                }
            }
            return Arc::new(AppsFeedSummary::default());
        };

        let cached = self.inner.lock().ok().and_then(|g| {
            g.apps
                .as_ref()
                .filter(|e| e.path.as_path() == path && e.key == key)
                .map(|e| Arc::clone(&e.val))
        });
        if let Some(val) = cached {
            return val;
        }

        let Some(parsed) = read_json_typed::<AppsFileSlim>(path) else {
            return Arc::new(AppsFeedSummary::default());
        };
        let arc = Arc::new(parsed.apps);
        if let Ok(mut g) = self.inner.lock() {
            g.apps = Some(SummaryEntry {
                path: path.to_path_buf(),
                key,
                val: Arc::clone(&arc),
            });
        }
        arc
    }

    /// Return cached or freshly streamed `AppsMatcherSummary` for `/etc/zora/apps.json`.
    pub fn apps_matcher(&self, path: &Path) -> Arc<AppsMatcherSummary> {
        let Some(key) = stat_key(path) else {
            if let Ok(mut g) = self.inner.lock() {
                if matches!(g.apps_matcher.as_ref(), Some(e) if e.path.as_path() == path) {
                    g.apps_matcher = None;
                }
            }
            return Arc::new(AppsMatcherSummary::default());
        };

        let cached = self.inner.lock().ok().and_then(|g| {
            g.apps_matcher
                .as_ref()
                .filter(|e| e.path.as_path() == path && e.key == key)
                .map(|e| Arc::clone(&e.val))
        });
        if let Some(val) = cached {
            return val;
        }

        let Some(parsed) = read_json_typed::<AppsMatcherFileSlim>(path) else {
            return Arc::new(AppsMatcherSummary::default());
        };
        let arc = Arc::new(parsed.apps);
        if let Ok(mut g) = self.inner.lock() {
            g.apps_matcher = Some(SummaryEntry {
                path: path.to_path_buf(),
                key,
                val: Arc::clone(&arc),
            });
        }
        arc
    }

    /// Return cached or freshly streamed `BlockedIpsSummary` for `/etc/zora/blocked_ips.json`.
    pub fn blocked_ips_summary(&self, path: &Path) -> Arc<BlockedIpsSummary> {
        let Some(key) = stat_key(path) else {
            if let Ok(mut g) = self.inner.lock() {
                if matches!(g.blocked_ips.as_ref(), Some(e) if e.path.as_path() == path) {
                    g.blocked_ips = None;
                }
            }
            return Arc::new(BlockedIpsSummary::default());
        };

        let cached = self.inner.lock().ok().and_then(|g| {
            g.blocked_ips
                .as_ref()
                .filter(|e| e.path.as_path() == path && e.key == key)
                .map(|e| Arc::clone(&e.val))
        });
        if let Some(val) = cached {
            return val;
        }

        let Some(parsed) = read_json_typed::<BlockedIpsSummary>(path) else {
            return Arc::new(BlockedIpsSummary::default());
        };
        let arc = Arc::new(parsed);
        if let Ok(mut g) = self.inner.lock() {
            g.blocked_ips = Some(SummaryEntry {
                path: path.to_path_buf(),
                key,
                val: Arc::clone(&arc),
            });
        }
        arc
    }

    /// Clear all cached summaries (called after atomic writes to apps.json / blocked_ips.json).
    pub fn clear(&self) {
        if let Ok(mut g) = self.inner.lock() {
            g.apps = None;
            g.apps_matcher = None;
            g.blocked_ips = None;
        }
    }
}

// ---------- Memory Credibility Watermarks ----------

/// Legacy baseline soft daemon RSS watermark (24 MiB) kept for backwards-compatible exports.
pub const SOFT_MEMORY_LIMIT_KB: u64 = 24_576;
/// Legacy baseline hard daemon RSS watermark (48 MiB) kept for backwards-compatible exports.
pub const HARD_MEMORY_LIMIT_KB: u64 = 49_152;

/// Adaptive soft RSS watermark bounds in MiB (`(MemTotal_MB * 8 / 100).clamp(96, 160)`).
pub const ADAPTIVE_SOFT_MEMORY_MIN_MB: u64 = 96;
pub const ADAPTIVE_SOFT_MEMORY_MAX_MB: u64 = 160;
/// Adaptive hard RSS watermark bounds in MiB (`(MemTotal_MB * 12 / 100).clamp(128, 256)`).
pub const ADAPTIVE_HARD_MEMORY_MIN_MB: u64 = 128;
pub const ADAPTIVE_HARD_MEMORY_MAX_MB: u64 = 256;
/// Hysteresis re-arm ratio (90% of soft limit) to prevent boundary oscillation.
pub const WATERMARK_HYSTERESIS_REARM_PCT: u64 = 90;

/// Compute adaptive `(soft_limit_kb, hard_limit_kb)` daemon RSS watermarks from host `MemTotal`
/// (in MiB):
/// - `soft_mb = (total_mb * 8 / 100).clamp(96, 160)`
/// - `hard_mb = (total_mb * 12 / 100).clamp(128, 256)`
///
/// Examples:
/// - 256..=1024 MiB -> `(96 MiB, 128 MiB)`
/// - 2048 MiB       -> `(160 MiB, 245 MiB)` (avoids thrashing at normal 61–90 MiB idle RSS)
/// - 4096 MiB       -> `(160 MiB, 256 MiB)`
pub fn adaptive_memory_limits_for_mem_mb(total_mb: u64) -> (u64, u64) {
    let soft_mb = (total_mb.saturating_mul(8) / 100)
        .clamp(ADAPTIVE_SOFT_MEMORY_MIN_MB, ADAPTIVE_SOFT_MEMORY_MAX_MB);
    let hard_mb = (total_mb.saturating_mul(12) / 100)
        .clamp(ADAPTIVE_HARD_MEMORY_MIN_MB, ADAPTIVE_HARD_MEMORY_MAX_MB);
    (soft_mb * 1024, hard_mb * 1024)
}

/// Read host `MemTotal` from `/proc/meminfo` and return adaptive `(soft_limit_kb, hard_limit_kb)`.
pub fn adaptive_memory_limits_kb() -> (u64, u64) {
    adaptive_memory_limits_for_mem_mb(read_meminfo().total_mb)
}

/// Hysteresis re-arm RSS threshold (90% of `soft_limit_kb`) below which a soft pressure state clears.
pub fn adaptive_memory_rearm_kb(soft_limit_kb: u64) -> u64 {
    soft_limit_kb.saturating_mul(WATERMARK_HYSTERESIS_REARM_PCT) / 100
}

/// Kernel telemetry truncation indicators exposed in `ebpfstats` and `syshealth`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TelemetryTruncation {
    pub ip_map: bool,
    pub dns_ringbuf: bool,
}

/// Memory footprint & telemetry credibility snapshot for `ebpfstats` and `syshealth`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryCredibility {
    pub rss_kb: u64,
    pub hwm_kb: u64,
    pub soft_limit_kb: u64,
    pub hard_limit_kb: u64,
    pub pressure: String,
    pub ip_map_entries: usize,
    pub ip_map_capacity: usize,
    pub dns_events_dropped: u64,
    pub wal_pending_deltas: u64,
    pub wal_last_flush_ts: u64,
    pub truncated: TelemetryTruncation,
}

/// Classify daemon RSS pressure against explicit `(soft_limit_kb, hard_limit_kb)` thresholds.
pub fn memory_pressure_label_for_limits(
    rss_kb: u64,
    soft_limit_kb: u64,
    hard_limit_kb: u64,
) -> &'static str {
    if rss_kb > hard_limit_kb {
        "hard"
    } else if rss_kb > soft_limit_kb {
        "soft"
    } else {
        "normal"
    }
}

pub fn memory_pressure_label(rss_kb: u64) -> &'static str {
    let (soft_kb, hard_kb) = adaptive_memory_limits_kb();
    memory_pressure_label_for_limits(rss_kb, soft_kb, hard_kb)
}

pub fn parse_proc_status_memory_kb(raw: &str) -> (u64, u64) {
    let mut rss_kb = 0u64;
    let mut hwm_kb = 0u64;
    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(key) = parts.next() else { continue };
        let Some(val) = parts.next().and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        match key {
            "VmRSS:" => rss_kb = val,
            "VmHWM:" => hwm_kb = val,
            _ => {}
        }
    }
    (rss_kb, hwm_kb)
}

/// Read `(VmRSS, VmHWM)` in KiB from `/proc/self/status` (returns `(0, 0)` on non-Linux).
pub fn read_proc_self_memory_kb() -> (u64, u64) {
    match read_string_bounded(Path::new("/proc/self/status"), 16384) {
        Some(raw) => parse_proc_status_memory_kb(&raw),
        None => (0, 0),
    }
}

/// Read up to `max_bytes` from a file as UTF-8 text (lossy fallback). Strictly read-only.
pub fn read_string_bounded(path: &Path, max_bytes: usize) -> Option<String> {
    let f = fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    f.take(max_bytes as u64).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

pub fn read_trimmed(path: &Path) -> Option<String> {
    read_string_bounded(path, 4096).map(|s| s.trim().to_string())
}

pub fn read_u64_file(path: &Path) -> Option<u64> {
    read_trimmed(path)?.split_whitespace().next()?.parse().ok()
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Format a Unix timestamp in local time as `YYYY-MM-DD`, `YYYY-MM-DD HH`, or `HH`/`MM-DD`.
#[allow(deprecated)]
pub fn local_tm(ts: i64) -> (i32, u32, u32, u32, u32) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return (1970, 1, 1, 0, 1);
    }
    (
        out.tm_year + 1900,
        (out.tm_mon + 1) as u32,
        out.tm_mday as u32,
        out.tm_hour as u32,
        out.tm_wday as u32, // 0=Sun..6=Sat
    )
}

pub fn format_local_day(ts: i64) -> String {
    let (y, m, d, _, _) = local_tm(ts);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn format_local_hour(ts: i64) -> String {
    let (y, m, d, h, _) = local_tm(ts);
    format!("{y:04}-{m:02}-{d:02} {h:02}")
}

#[allow(deprecated)]
pub fn local_day_start_ts(ts: i64) -> i64 {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return ts - (ts.rem_euclid(86400));
    }
    out.tm_hour = 0;
    out.tm_min = 0;
    out.tm_sec = 0;
    out.tm_isdst = -1;
    let start = unsafe { libc::mktime(&mut out) };
    if start < 0 {
        ts - (ts.rem_euclid(86400))
    } else {
        start as i64
    }
}

pub fn parse_day_ts(day: &str) -> Option<i64> {
    let parts: Vec<&str> = day.split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    let y: i32 = parts[0].parse().ok()?;
    let m: i32 = parts[1].parse().ok()?;
    let d: i32 = parts[2].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = y - 1900;
    tm.tm_mon = m - 1;
    tm.tm_mday = d;
    tm.tm_isdst = -1;
    let ts = unsafe { libc::mktime(&mut tm) };
    if ts < 0 {
        None
    } else {
        Some(ts as i64)
    }
}

// ---------- Memory / Load / Uptime / Storage ----------

#[derive(Debug, Clone, Default, Serialize)]
pub struct MemInfo {
    pub total_kb: u64,
    pub avail_kb: u64,
    pub used_kb: u64,
    pub pct: f64,
    pub total_mb: u64,
}

pub fn read_meminfo() -> MemInfo {
    let raw = match read_string_bounded(Path::new("/proc/meminfo"), 16384) {
        Some(r) => r,
        None => return MemInfo::default(),
    };
    let mut total_kb = 0u64;
    let mut avail_kb = 0u64;
    let mut free_kb = 0u64;
    let mut buffers_kb = 0u64;
    let mut cached_kb = 0u64;

    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(k) = parts.next() else { continue };
        let Some(v) = parts.next().and_then(|n| n.parse::<u64>().ok()) else {
            continue;
        };
        match k {
            "MemTotal:" => total_kb = v,
            "MemAvailable:" => avail_kb = v,
            "MemFree:" => free_kb = v,
            "Buffers:" => buffers_kb = v,
            "Cached:" => cached_kb = v,
            _ => {}
        }
    }
    if avail_kb == 0 && total_kb > 0 {
        avail_kb = free_kb.saturating_add(buffers_kb).saturating_add(cached_kb);
    }
    let used_kb = total_kb.saturating_sub(avail_kb);
    let pct = if total_kb > 0 {
        ((used_kb as f64 * 1000.0 / total_kb as f64).floor()) / 10.0
    } else {
        0.0
    };
    MemInfo {
        total_kb,
        avail_kb,
        used_kb,
        pct,
        total_mb: total_kb / 1024,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LoadAvg {
    pub load1: String,
    pub load5: String,
    pub load15: String,
}

impl Default for LoadAvg {
    fn default() -> Self {
        Self {
            load1: "0".to_string(),
            load5: "0".to_string(),
            load15: "0".to_string(),
        }
    }
}

pub fn read_loadavg() -> LoadAvg {
    let raw = match read_string_bounded(Path::new("/proc/loadavg"), 256) {
        Some(r) => r,
        None => return LoadAvg::default(),
    };
    let mut it = raw.split_whitespace();
    LoadAvg {
        load1: it.next().unwrap_or("0").to_string(),
        load5: it.next().unwrap_or("0").to_string(),
        load15: it.next().unwrap_or("0").to_string(),
    }
}

pub fn read_uptime_secs() -> u64 {
    let raw = match read_string_bounded(Path::new("/proc/uptime"), 128) {
        Some(r) => r,
        None => return 0,
    };
    raw.split_whitespace()
        .next()
        .and_then(|s| s.split('.').next())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0)
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct StorageInfo {
    pub total_kb: u64,
    pub used_kb: u64,
    pub avail_kb: u64,
    pub pct: f64,
    pub mount: String,
}

fn calc_storage_pct(used_kb: u64, total_kb: u64) -> f64 {
    if total_kb > 0 {
        ((used_kb as f64 * 1000.0 / total_kb as f64) + 0.5).floor() / 10.0
    } else {
        0.0
    }
}

pub fn statvfs_storage(path: &str) -> Option<StorageInfo> {
    let cpath = CString::new(path).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(cpath.as_ptr(), &mut st) };
    if rc != 0 {
        return None;
    }
    let frsize = if st.f_frsize > 0 {
        st.f_frsize as u64
    } else {
        st.f_bsize as u64
    };
    let total_bytes = (st.f_blocks as u64).saturating_mul(frsize);
    let avail_bytes = (st.f_bavail as u64).saturating_mul(frsize);
    let free_bytes = (st.f_bfree as u64).saturating_mul(frsize);
    let used_bytes = total_bytes.saturating_sub(free_bytes);
    let total_kb = total_bytes / 1024;
    let used_kb = used_bytes / 1024;
    let avail_kb = avail_bytes / 1024;
    let pct = calc_storage_pct(used_kb, total_kb);
    Some(StorageInfo {
        total_kb,
        used_kb,
        avail_kb,
        pct,
        mount: path.to_string(),
    })
}

fn default_ring_log_max_rows() -> u64 {
    2000
}

fn default_timeslice_1m_hours() -> u64 {
    24
}

fn default_timeslice_1m_max_flows() -> u64 {
    50
}

fn default_timeslice_archive_max_mb() -> u64 {
    128
}

fn default_timeslice_2s_minutes() -> u32 {
    5
}

fn default_timeslice_bucket_sec() -> u32 {
    60
}

/// Snap a time-slice rollup bucket duration (seconds) to `10`, `30`, or `60`.
pub fn normalize_timeslice_bucket_sec(v: u32) -> u32 {
    if v <= 15 {
        10
    } else if v <= 45 {
        30
    } else {
        60
    }
}

/// Capacity (number of 2s frames) for the fine-grain snapshot ring given minutes (clamped `5..=60`).
pub fn snapshot_2s_cap(minutes: u32) -> usize {
    (minutes.clamp(5, 60) as usize) * 30
}

/// Low-RAM-aware default `(timeslice_1m_hours, timeslice_1m_max_flows)` for the 1m time-slice ring.
pub fn default_timeslice_for_mem(mem_mb: u64) -> (u64, u64) {
    if mem_mb > 0 && mem_mb < 512 {
        (6, 20)
    } else {
        (24, 50)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StorageTier {
    Tiny,
    Balanced,
    Archive,
}

impl StorageTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tiny => "tiny",
            Self::Balanced => "balanced",
            Self::Archive => "archive",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "tiny" => Self::Tiny,
            "archive" => Self::Archive,
            _ => Self::Balanced,
        }
    }
}

/// Adaptive router tier from total RAM and free flash (`history.db` mount):
/// tiny `<384 MB RAM` or `<32 MB free`; balanced `<1 GB RAM` or `<256 MB free`;
/// archive `>=1 GB RAM` and `>=256 MB free`.
pub fn classify_storage_tier(mem_mb: u64, free_mb: u64) -> StorageTier {
    if (mem_mb > 0 && mem_mb < 384) || free_mb < 32 {
        StorageTier::Tiny
    } else if (mem_mb > 0 && mem_mb < 1024) || free_mb < 256 {
        StorageTier::Balanced
    } else {
        StorageTier::Archive
    }
}

pub fn free_mb_for_path(path: &Path) -> u64 {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let probe = if dir.exists() {
        dir.to_path_buf()
    } else {
        let mut cur = dir.to_path_buf();
        while let Some(parent) = cur.parent() {
            if parent.exists() {
                cur = parent.to_path_buf();
                break;
            }
            if !cur.pop() {
                break;
            }
        }
        cur
    };
    statvfs_storage(&probe.to_string_lossy())
        .map(|s| s.avail_kb / 1024)
        .unwrap_or(0)
}

/// Lean tier-aware defaults used when `storage_policy.json` omits fields.
pub fn default_storage_policy_for_tier(tier: StorageTier, mem_mb: u64) -> StoragePolicy {
    let (ts_hours, ts_flows) = default_timeslice_for_mem(mem_mb);
    let mut pol = StoragePolicy {
        timeslice_1m_hours: ts_hours,
        timeslice_1m_max_flows: ts_flows,
        ..StoragePolicy::default()
    };
    if tier == StorageTier::Tiny {
        pol.traffic_1m_days = 3;
        pol.traffic_1h_days = 14;
        pol.traffic_1d_days = 60;
        pol.ledger_days = 14;
        pol.app_days = 3;
        pol.presence_days = 3;
        pol.dnshits_days = 14;
        pol.wan_pulse_days = 3;
        pol.timeslice_1m_hours = ts_hours.min(6);
        pol.timeslice_1m_max_flows = ts_flows.min(20);
    }
    pol
}

/// Validate an optional external `history_db_path` value. Rejects relative paths,
/// `..` traversal, control chars, quotes/backslashes, symlink targets, missing/non-writable
/// parent directories, and directory/non-regular targets.
pub fn validate_history_db_path(raw: &str, state_dir: &Path) -> Result<PathBuf, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Ok(state_dir.join("history.db"));
    }
    if t.chars().any(|c| c.is_control()) {
        return Err("history_db_path contains control characters".to_string());
    }
    if t.contains('\\') || t.contains('"') || t.contains('\'') {
        return Err("history_db_path contains forbidden quote/backslash".to_string());
    }
    if t.contains("..") && t.split('/').any(|c| c == "..") {
        return Err("history_db_path must not contain '..'".to_string());
    }
    let p = PathBuf::from(t);
    if !p.is_absolute() {
        return Err("history_db_path must be an absolute path".to_string());
    }
    let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
        return Err("history_db_path must name a file".to_string());
    };
    if name.is_empty() || name == "." || name == ".." {
        return Err("history_db_path must name a file".to_string());
    }
    let Some(parent) = p.parent() else {
        return Err("history_db_path parent directory missing".to_string());
    };
    // Walk every ancestor component of the parent and reject symlinked parent dirs.
    // Well-known OS root aliases (/var, /tmp, /etc on macOS) are allowed because the
    // platform temp dir itself lives through them; any user-controlled symlink is rejected.
    for anc in parent.ancestors() {
        if let Ok(meta) = fs::symlink_metadata(anc) {
            if meta.file_type().is_symlink()
                && !matches!(
                    anc.to_str(),
                    Some("/var" | "/tmp" | "/etc" | "/private/tmp" | "/private/var" | "/private/etc")
                )
            {
                return Err("history_db_path parent directory must not contain symlinks".to_string());
            }
        }
    }
    let parent_meta = fs::metadata(parent)
        .map_err(|_| "history_db_path parent directory does not exist".to_string())?;
    if !parent_meta.is_dir() {
        return Err("history_db_path parent is not a directory".to_string());
    }
    if parent_meta.permissions().readonly() {
        return Err("history_db_path parent directory is not writable".to_string());
    }
    let c_parent = CString::new(parent.to_string_lossy().as_bytes())
        .map_err(|_| "history_db_path parent contains NUL".to_string())?;
    let writable = unsafe { libc::access(c_parent.as_ptr(), libc::W_OK) } == 0;
    if !writable {
        return Err("history_db_path parent directory is not writable".to_string());
    }
    if let Ok(meta) = fs::symlink_metadata(&p) {
        if meta.file_type().is_symlink() {
            return Err("history_db_path target must not be a symlink".to_string());
        }
        if meta.is_dir() {
            return Err("history_db_path target must not be a directory".to_string());
        }
        if !meta.is_file() {
            return Err("history_db_path target must be a regular file".to_string());
        }
    }
    Ok(p)
}

pub fn resolve_history_db_path(state_dir: &Path, policy: &StoragePolicy) -> PathBuf {
    validate_history_db_path(&policy.history_db_path, state_dir)
        .unwrap_or_else(|_| state_dir.join("history.db"))
}

/// Retention and log-size policy matching v3 `zora/json.lua` (`storage_policy.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoragePolicy {
    pub traffic_1m_days: u64,
    pub traffic_1h_days: u64,
    pub traffic_1d_days: u64,
    pub ledger_days: u64,
    pub app_days: u64,
    pub presence_days: u64,
    pub dnshits_days: u64,
    pub wan_pulse_days: u64,
    pub log_max_kb: u64,
    pub evlog_max_lines: u64,
    #[serde(default = "default_ring_log_max_rows")]
    pub dns_log_max_rows: u64,
    #[serde(default = "default_ring_log_max_rows")]
    pub flow_log_max_rows: u64,
    #[serde(default = "default_timeslice_1m_hours")]
    pub timeslice_1m_hours: u64,
    #[serde(default = "default_timeslice_1m_max_flows")]
    pub timeslice_1m_max_flows: u64,
    #[serde(default)]
    pub timeslice_archive_days: u64,
    #[serde(default = "default_timeslice_archive_max_mb")]
    pub timeslice_archive_max_mb: u64,
    #[serde(default = "default_timeslice_2s_minutes")]
    pub timeslice_2s_minutes: u32,
    #[serde(default = "default_timeslice_bucket_sec")]
    pub timeslice_bucket_sec: u32,
    #[serde(default)]
    pub history_db_path: String,
}

impl Default for StoragePolicy {
    fn default() -> Self {
        Self {
            traffic_1m_days: 7,
            traffic_1h_days: 30,
            traffic_1d_days: 90,
            ledger_days: 35,
            app_days: 7,
            presence_days: 7,
            dnshits_days: 30,
            wan_pulse_days: 7,
            log_max_kb: 256,
            evlog_max_lines: 800,
            dns_log_max_rows: 2000,
            flow_log_max_rows: 2000,
            timeslice_1m_hours: 24,
            timeslice_1m_max_flows: 50,
            timeslice_archive_days: 0,
            timeslice_archive_max_mb: default_timeslice_archive_max_mb(),
            timeslice_2s_minutes: 5,
            timeslice_bucket_sec: 60,
            history_db_path: String::new(),
        }
    }
}

#[derive(Debug, Default, Deserialize)]
struct RawStoragePolicy {
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    traffic_1m_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    traffic_1h_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    traffic_1d_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    ledger_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    app_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    presence_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    dnshits_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    wan_pulse_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    log_max_kb: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    evlog_max_lines: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    dns_log_max_rows: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    flow_log_max_rows: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    timeslice_1m_hours: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    timeslice_1m_max_flows: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    timeslice_archive_days: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    timeslice_archive_max_mb: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    timeslice_2s_minutes: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    timeslice_bucket_sec: Option<u64>,
    #[serde(default)]
    history_db_path: String,
}

fn raw_storage_policy_to_policy(
    raw: RawStoragePolicy,
    state_dir: &Path,
    mem_mb: u64,
) -> StoragePolicy {
    let tier = classify_storage_tier(
        mem_mb,
        free_mb_for_path(&state_dir.join("history.db")),
    );
    let def = default_storage_policy_for_tier(tier, mem_mb);
    StoragePolicy {
        traffic_1m_days: raw.traffic_1m_days.unwrap_or(def.traffic_1m_days).clamp(1, 90),
        traffic_1h_days: raw.traffic_1h_days.unwrap_or(def.traffic_1h_days).clamp(7, 365),
        traffic_1d_days: raw.traffic_1d_days.unwrap_or(def.traffic_1d_days).clamp(30, 730),
        ledger_days: raw.ledger_days.unwrap_or(def.ledger_days).clamp(7, 365),
        app_days: raw.app_days.unwrap_or(def.app_days).clamp(3, 365),
        presence_days: raw.presence_days.unwrap_or(def.presence_days).clamp(1, 365),
        dnshits_days: raw.dnshits_days.unwrap_or(def.dnshits_days).clamp(1, 365),
        wan_pulse_days: raw.wan_pulse_days.unwrap_or(def.wan_pulse_days).clamp(1, 90),
        log_max_kb: raw.log_max_kb.unwrap_or(def.log_max_kb).clamp(64, 16384),
        evlog_max_lines: raw
            .evlog_max_lines
            .unwrap_or(def.evlog_max_lines)
            .clamp(200, 20000),
        dns_log_max_rows: raw
            .dns_log_max_rows
            .unwrap_or(def.dns_log_max_rows)
            .clamp(500, 20000),
        flow_log_max_rows: raw
            .flow_log_max_rows
            .unwrap_or(def.flow_log_max_rows)
            .clamp(500, 20000),
        timeslice_1m_hours: raw
            .timeslice_1m_hours
            .unwrap_or(def.timeslice_1m_hours)
            .clamp(0, 48),
        timeslice_1m_max_flows: raw
            .timeslice_1m_max_flows
            .unwrap_or(def.timeslice_1m_max_flows)
            .clamp(10, 500),
        timeslice_archive_days: raw
            .timeslice_archive_days
            .unwrap_or(def.timeslice_archive_days)
            .clamp(0, 365),
        timeslice_archive_max_mb: raw
            .timeslice_archive_max_mb
            .unwrap_or(def.timeslice_archive_max_mb)
            .clamp(16, 2048),
        timeslice_2s_minutes: raw
            .timeslice_2s_minutes
            .unwrap_or(def.timeslice_2s_minutes as u64)
            .clamp(5, 60) as u32,
        timeslice_bucket_sec: normalize_timeslice_bucket_sec(
            raw.timeslice_bucket_sec
                .map(|v| v.min(u32::MAX as u64) as u32)
                .unwrap_or(def.timeslice_bucket_sec),
        ),
        history_db_path: validate_history_db_path(&raw.history_db_path, state_dir)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
    }
}

/// Parse raw `storage_policy.json` bytes with identical clamping and path validation to
/// [`read_storage_policy_for_mem`].
pub fn parse_storage_policy_bytes(
    bytes: &[u8],
    state_dir: &Path,
    mem_mb: u64,
) -> Option<StoragePolicy> {
    let raw: RawStoragePolicy = serde_json::from_slice(bytes).ok()?;
    Some(raw_storage_policy_to_policy(raw, state_dir, mem_mb))
}

/// Read `<state_dir>/storage_policy.json` (if present), filling missing `timeslice_1m_*`
/// fields using `default_timeslice_for_mem(mem_mb)` and clamping every field to safe bounds.
pub fn read_storage_policy_for_mem(state_dir: &Path, mem_mb: u64) -> StoragePolicy {
    let tier = classify_storage_tier(
        mem_mb,
        free_mb_for_path(&state_dir.join("history.db")),
    );
    let def = default_storage_policy_for_tier(tier, mem_mb);
    let Some(raw) = read_json_typed::<RawStoragePolicy>(&state_dir.join("storage_policy.json"))
    else {
        return def;
    };
    raw_storage_policy_to_policy(raw, state_dir, mem_mb)
}

/// Read `<state_dir>/storage_policy.json` (if present), filling missing fields with v3 defaults
/// and clamping each field to v3 bounds.
pub fn read_storage_policy(state_dir: &Path) -> StoragePolicy {
    read_storage_policy_for_mem(state_dir, 0)
}

// ---------- Conntrack / ARP / Leases / Routes / IPv6 ----------

#[derive(Debug, Clone, Default, Serialize)]
pub struct ConntrackStat {
    pub drop: u64,
    pub early_drop: u64,
    pub insert_failed: u64,
}

pub fn read_conntrack_stat() -> ConntrackStat {
    let raw = match read_string_bounded(Path::new("/proc/net/stat/nf_conntrack"), 16384) {
        Some(r) => r,
        None => return ConntrackStat::default(),
    };
    let mut out = ConntrackStat::default();
    for line in raw.lines().skip(1) {
        let cols: Vec<u64> = line
            .split_whitespace()
            .map(|t| u64::from_str_radix(t, 16).unwrap_or(0))
            .collect();
        if cols.len() >= 12 {
            out.insert_failed = out.insert_failed.saturating_add(cols[9]);
            out.drop = out.drop.saturating_add(cols[10]);
            out.early_drop = out.early_drop.saturating_add(cols[11]);
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct ConntrackEntry {
    pub proto: String,
    pub orig_src: String,
    pub orig_dst: String,
    pub rep_src: String,
    pub orig_sport: u16,
    pub orig_dport: u16,
    pub orig_bytes: u64,
    pub rep_bytes: u64,
}

pub fn read_conntrack_entries(path: &Path) -> Vec<ConntrackEntry> {
    let raw = match read_string_bounded(path, 4 * 1024 * 1024) {
        Some(r) => r,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut tokens = line.split_whitespace();
        let Some(family) = tokens.next() else {
            continue;
        };
        if family != "ipv4" {
            continue;
        }
        let _l3_num = tokens.next();
        let Some(proto) = tokens.next() else { continue };
        if proto != "tcp" && proto != "udp" && proto != "icmp" {
            continue;
        }

        let mut orig_src = None;
        let mut orig_dst = None;
        let mut rep_src = None;
        let mut orig_sport = 0u16;
        let mut orig_dport = 0u16;
        let mut orig_bytes = 0u64;
        let mut rep_bytes = 0u64;
        let mut src_idx = 0u8;
        let mut bytes_idx = 0u8;
        let mut got_sport = false;
        let mut got_dport = false;

        for tok in tokens {
            if let Some(v) = tok.strip_prefix("src=") {
                src_idx += 1;
                if src_idx == 1 {
                    orig_src = Some(v);
                } else if src_idx == 2 {
                    rep_src = Some(v);
                }
            } else if let Some(v) = tok.strip_prefix("dst=") {
                if orig_dst.is_none() {
                    orig_dst = Some(v);
                }
            } else if let Some(v) = tok.strip_prefix("sport=") {
                if !got_sport {
                    orig_sport = v.parse().unwrap_or(0);
                    got_sport = true;
                }
            } else if let Some(v) = tok.strip_prefix("dport=") {
                if !got_dport {
                    orig_dport = v.parse().unwrap_or(0);
                    got_dport = true;
                }
            } else if let Some(v) = tok.strip_prefix("bytes=") {
                bytes_idx += 1;
                if bytes_idx == 1 {
                    orig_bytes = v.parse().unwrap_or(0);
                } else if bytes_idx == 2 {
                    rep_bytes = v.parse().unwrap_or(0);
                }
            }
        }

        if let (Some(os), Some(od)) = (orig_src, orig_dst) {
            if orig_bytes + rep_bytes > 0 {
                out.push(ConntrackEntry {
                    proto: proto.to_string(),
                    orig_src: os.to_string(),
                    orig_dst: od.to_string(),
                    rep_src: rep_src.unwrap_or("").to_string(),
                    orig_sport,
                    orig_dport,
                    orig_bytes,
                    rep_bytes,
                });
            }
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct ArpEntry {
    pub ip: String,
    pub flags: String,
    pub mac: String,
    pub dev: String,
}

pub fn read_arp_entries(path: &Path) -> Vec<ArpEntry> {
    let raw = match read_string_bounded(path, 512 * 1024) {
        Some(r) => r,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    for line in raw.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let flags = cols[2];
        if flags == "0x0" {
            continue;
        }
        let Some(mac) = normalize_mac(cols[3]) else {
            continue;
        };
        out.push(ArpEntry {
            ip: cols[0].to_string(),
            flags: flags.to_string(),
            mac,
            dev: cols[5].to_string(),
        });
    }
    out
}

#[derive(Debug, Clone)]
pub struct DhcpLease {
    pub expiry: u64,
    pub mac: String,
    pub ip: String,
    pub host: String,
}

pub fn read_dhcp_leases(path: &Path) -> Vec<DhcpLease> {
    let raw = match read_string_bounded(path, 512 * 1024) {
        Some(r) => r,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let Some(mac) = normalize_mac(cols[1]) else {
            continue;
        };
        let host = if cols[3] == "*" { "" } else { cols[3] };
        out.push(DhcpLease {
            expiry: cols[0].parse().unwrap_or(0),
            mac,
            ip: cols[2].to_string(),
            host: host.to_string(),
        });
    }
    out
}

pub fn detect_wan_dev() -> String {
    if let Some(raw) = read_string_bounded(Path::new("/proc/net/route"), 64 * 1024) {
        for line in raw.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() >= 4 && cols[1] == "00000000" {
                let flags = u32::from_str_radix(cols[3], 16).unwrap_or(0);
                let iface = cols[0];
                if (flags & 1) == 1 && !iface.is_empty() && iface != "lo" {
                    return iface.to_string();
                }
            }
        }
    }
    if let Some(dev) = read_uci_option(Path::new("/etc/config/network"), "wan", "device")
        .or_else(|| read_uci_option(Path::new("/etc/config/network"), "wan", "ifname"))
    {
        if !dev.is_empty() && dev != "lo" && !dev.starts_with('@') {
            return dev;
        }
    }
    if Path::new("/sys/class/net/pppoe-wan").exists() {
        return "pppoe-wan".to_string();
    }
    "eth1".to_string()
}

fn is_wan_uci_section(section: &str) -> bool {
    let lower = section.trim().to_ascii_lowercase();
    lower == "wan"
        || (lower.starts_with("wan") && !lower.ends_with("v6") && !lower.ends_with('6'))
}

fn is_obvious_lan_dev(name: &str) -> bool {
    let d = name.trim().to_ascii_lowercase();
    d == "br-lan"
        || d.starts_with("br-lan.")
        || d.starts_with("vlan")
        || d.starts_with("lan")
}

/// Returns `true` when `/sys/class/net/<dev>` exists and is operationally up.
pub fn is_sys_net_dev_up(dev: &str) -> bool {
    let Some(oper) = read_sys_net_attr(dev, "operstate") else {
        return false;
    };
    let carrier = read_sys_net_attr(dev, "carrier").unwrap_or_default();
    oper == "up"
        || carrier == "1"
        || (oper == "unknown" && (dev.starts_with("ppp") || dev.starts_with("br-")))
}

/// Parse OpenWrt `/etc/config/network` `config interface` blocks into `(section, proto, device)`.
/// Handles both `option`/`list` `device`/`ifname`, quotes, and inline `#` comments.
pub fn parse_uci_interface_devices(uci_raw: &str) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    let mut section = String::new();
    let mut proto = String::new();
    let mut devs: Vec<String> = Vec::new();

    let flush = |sec: &mut String,
                 pr: &mut String,
                 ds: &mut Vec<String>,
                 dst: &mut Vec<(String, String, String)>| {
        if !sec.is_empty() {
            for d in ds.drain(..) {
                if !d.is_empty() && d != "lo" && !d.starts_with('@') {
                    dst.push((sec.clone(), pr.clone(), d));
                }
            }
        } else {
            ds.clear();
        }
        sec.clear();
        pr.clear();
    };

    for raw_line in uci_raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (kw, rest) = split_uci_token(line);
        match kw {
            "config" => {
                flush(&mut section, &mut proto, &mut devs, &mut out);
                let (stype, name_rest) = split_uci_token(rest);
                if stype == "interface" {
                    let sname = parse_uci_value(name_rest);
                    if !sname.is_empty() {
                        section = sname;
                    }
                }
            }
            "option" | "list" if !section.is_empty() => {
                let (key, val_raw) = split_uci_token(rest);
                let val = parse_uci_value(val_raw);
                match key {
                    "proto" => proto = val.to_ascii_lowercase(),
                    "device" | "ifname" => {
                        for tok in val.split_ascii_whitespace() {
                            if !tok.is_empty() {
                                devs.push(tok.to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    flush(&mut section, &mut proto, &mut devs, &mut out);
    out
}

/// Parse static IPv4 addresses configured on OpenWrt `/etc/config/network` `config interface`
/// blocks, returning `device -> (ipv4_addr, prefix_len)`. Supports both `option ipaddr` +
/// `option netmask` and CIDR notation (`option/list ipaddr '192.168.10.1/24'`).
pub fn parse_uci_interface_ipv4(uci_raw: &str) -> std::collections::HashMap<String, (String, u8)> {
    let mut out = std::collections::HashMap::new();
    let mut in_iface = false;
    let mut devs: Vec<String> = Vec::new();
    let mut ip_cfg: Option<(Ipv4Addr, Option<u8>)> = None;
    let mut netmask: Option<Ipv4Addr> = None;

    let flush = |active: &mut bool,
                 ds: &mut Vec<String>,
                 ip_c: &mut Option<(Ipv4Addr, Option<u8>)>,
                 nm: &mut Option<Ipv4Addr>,
                 dst: &mut std::collections::HashMap<String, (String, u8)>| {
        if *active {
            if let Some((ip, cidr_plen)) = ip_c.take() {
                let plen = cidr_plen
                    .or_else(|| nm.map(|m| u32::from(m).leading_ones() as u8))
                    .unwrap_or(24)
                    .min(32);
                let ip_s = ip.to_string();
                for d in ds.drain(..) {
                    if !d.is_empty() && d != "lo" && !d.starts_with('@') {
                        dst.entry(d).or_insert_with(|| (ip_s.clone(), plen));
                    }
                }
            } else {
                ds.clear();
            }
        } else {
            ds.clear();
        }
        *active = false;
        *ip_c = None;
        *nm = None;
    };

    for raw_line in uci_raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (kw, rest) = split_uci_token(line);
        match kw {
            "config" => {
                flush(&mut in_iface, &mut devs, &mut ip_cfg, &mut netmask, &mut out);
                let (stype, name_rest) = split_uci_token(rest);
                if stype == "interface" && !parse_uci_value(name_rest).is_empty() {
                    in_iface = true;
                }
            }
            "option" | "list" if in_iface => {
                let (key, val_raw) = split_uci_token(rest);
                let val = parse_uci_value(val_raw);
                match key {
                    "device" | "ifname" => {
                        for tok in val.split_ascii_whitespace() {
                            if !tok.is_empty() {
                                devs.push(tok.to_string());
                            }
                        }
                    }
                    "ipaddr" if ip_cfg.is_none() => {
                        let first = val.split_ascii_whitespace().next().unwrap_or("");
                        if let Some((ip_s, plen_s)) = first.split_once('/') {
                            if let (Ok(ip), Ok(p)) = (ip_s.parse::<Ipv4Addr>(), plen_s.parse::<u8>())
                            {
                                if p <= 32 {
                                    ip_cfg = Some((ip, Some(p)));
                                }
                            }
                        } else if let Ok(ip) = first.parse::<Ipv4Addr>() {
                            ip_cfg = Some((ip, None));
                        }
                    }
                    "netmask" => {
                        if let Ok(mask) = val.parse::<Ipv4Addr>() {
                            netmask = Some(mask);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    flush(&mut in_iface, &mut devs, &mut ip_cfg, &mut netmask, &mut out);
    out
}

/// Pure multi-WAN merge helper: keeps `primary` first, then appends deduplicated sorted extras
/// from default routes in `/proc/net/route` and up non-IPv6 `wan*` UCI interface sections.
pub fn collect_wan_devs(
    primary: &str,
    proc_route_raw: Option<&str>,
    uci_raw: Option<&str>,
    is_up: impl Fn(&str) -> bool,
) -> Vec<String> {
    let primary = primary.trim();
    let mut out = Vec::new();
    if !primary.is_empty() && primary != "lo" && !primary.starts_with('@') {
        out.push(primary.to_string());
    }

    let mut extras: Vec<String> = Vec::new();
    if let Some(raw) = proc_route_raw {
        for line in raw.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() >= 4 && cols[1] == "00000000" {
                let flags = u32::from_str_radix(cols[3], 16).unwrap_or(0);
                let iface = cols[0];
                if (flags & 1) == 1 && !iface.is_empty() && iface != "lo" {
                    extras.push(iface.to_string());
                }
            }
        }
    }
    if let Some(raw) = uci_raw {
        for (sec, proto, dev) in parse_uci_interface_devices(raw) {
            if !is_wan_uci_section(&sec) {
                continue;
            }
            if proto == "pppoe" {
                // Report the PPPoE logical device (e.g. pppoe-wan), never the raw parent NIC.
                let ppp = format!("pppoe-{sec}");
                if is_up(&ppp) {
                    extras.push(ppp);
                }
            } else if is_up(&dev) {
                extras.push(dev);
            }
        }
    }

    extras.sort();
    extras.dedup();
    for d in extras {
        if d != primary {
            out.push(d);
        }
    }
    out
}

/// Detect all up WAN devices (primary first, sorted deduped extras).
pub fn detect_wan_devs(primary: &str, uci_path: &Path) -> Vec<String> {
    let route_raw = read_string_bounded(Path::new("/proc/net/route"), 64 * 1024);
    let uci_raw = read_string_bounded(uci_path, 128 * 1024);
    collect_wan_devs(
        primary,
        route_raw.as_deref(),
        uci_raw.as_deref(),
        is_sys_net_dev_up,
    )
}

/// Pure multi-LAN/VLAN merge helper: preserves `primary_dev` first, merges non-excluded
/// seed devices, up non-WAN UCI interface devices, and up non-slave obvious LAN/VLAN sysfs
/// devices (`br-lan`, `br-lan.<id>`, `vlan*`, `lan*`).
pub fn collect_lan_devs(
    primary_dev: &str,
    seed_devs: &[String],
    uci_raw: Option<&str>,
    sys_devs: &[(String, bool, bool)],
    wan_devs: &[String],
) -> Vec<String> {
    let primary = primary_dev.trim();
    let wan_set: std::collections::HashSet<&str> = wan_devs.iter().map(String::as_str).collect();
    let uci_entries = uci_raw.map(parse_uci_interface_devices).unwrap_or_default();
    let mut excluded_wan_devs: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for (sec, proto, dev) in &uci_entries {
        let sec_l = sec.to_ascii_lowercase();
        if sec_l.starts_with("wan")
            || matches!(
                proto.as_str(),
                "pppoe" | "wireguard" | "pptp" | "l2tp" | "tailscale"
            )
        {
            excluded_wan_devs.insert(dev.as_str());
        }
    }
    let has_sys = !sys_devs.is_empty();
    let sys_up: std::collections::HashSet<&str> = sys_devs
        .iter()
        .filter(|(_, up, _)| *up)
        .map(|(n, _, _)| n.as_str())
        .collect();

    let allowed = |d: &str| -> bool {
        !d.is_empty()
            && !d.starts_with('@')
            && !is_excluded_lan_dev(d)
            && !wan_set.contains(d)
            && !excluded_wan_devs.contains(d)
    };

    let mut out = Vec::new();
    if !primary.is_empty() {
        out.push(primary.to_string());
    }

    let mut extras: Vec<String> = Vec::new();
    for d in seed_devs {
        let dt = d.trim();
        if allowed(dt) {
            extras.push(dt.to_string());
        }
    }
    for (sec, proto, dev) in &uci_entries {
        let sec_l = sec.to_ascii_lowercase();
        if sec_l == "loopback"
            || sec_l.starts_with("wan")
            || matches!(
                proto.as_str(),
                "pppoe" | "wireguard" | "pptp" | "l2tp" | "tailscale"
            )
        {
            continue;
        }
        if allowed(dev) && (!has_sys || sys_up.contains(dev.as_str())) {
            extras.push(dev.clone());
        }
    }
    for (name, is_up, has_master) in sys_devs {
        if *is_up && !*has_master && allowed(name) && is_obvious_lan_dev(name) {
            extras.push(name.clone());
        }
    }

    extras.sort();
    extras.dedup();
    for d in extras {
        if d != primary {
            out.push(d);
        }
    }
    out
}

/// Read global unicast IPv6 addresses from `/proc/net/if_inet6` (pure `/proc`, zero forks).
/// Returns `(dev, canonical_ipv6_string)` pairs.
pub fn read_global_ipv6(dev_filter: Option<&str>) -> Vec<(String, String)> {
    read_global_ipv6_from_path(Path::new("/proc/net/if_inet6"), dev_filter)
}

pub fn read_global_ipv6_from_path(path: &Path, dev_filter: Option<&str>) -> Vec<(String, String)> {
    let raw = match read_string_bounded(path, 64 * 1024) {
        Some(r) => r,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let hex = cols[0];
        let scope = u8::from_str_radix(cols[3], 16).unwrap_or(0xff);
        let dev = cols[5];
        if let Some(want) = dev_filter {
            if dev != want {
                continue;
            }
        }
        // Scope 0x00 is RT_SCOPE_UNIVERSE (global)
        if scope != 0 || hex.len() != 32 {
            continue;
        }
        let mut bytes = [0u8; 16];
        let mut ok = true;
        for (i, slot) in bytes.iter_mut().enumerate() {
            match u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16) {
                Ok(b) => *slot = b,
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        let addr = Ipv6Addr::from(bytes);
        if is_private_or_special_ipv6(&addr) {
            continue;
        }
        out.push((dev.to_string(), addr.to_string()));
    }
    out
}

/// Validate and normalize an IPv4/IPv6 address or CIDR, returning `(normalized, is_ipv6)`.
pub(crate) fn normalize_ip_or_cidr_family(raw: &str) -> Option<(String, bool)> {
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

/// Validate and normalize an IPv4/IPv6 address or CIDR string.
pub(crate) fn normalize_ip_or_cidr(raw: &str) -> Option<String> {
    normalize_ip_or_cidr_family(raw).map(|(norm, _)| norm)
}

/// Pure read-only OpenWrt `/etc/config/*` option/list reader (supports named sections and `@type[idx]`).
pub fn read_uci_option(config_path: &Path, section_spec: &str, option_name: &str) -> Option<String> {
    let raw = read_string_bounded(config_path, 128 * 1024)?;
    let (want_type, want_idx, want_name) = parse_uci_section_spec(section_spec);
    let mut type_counts: HashMap<String, usize> = HashMap::new();
    let mut in_target = false;
    let mut list_vals: Vec<String> = Vec::new();

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line
            .strip_prefix("config")
            .filter(|r| r.starts_with(char::is_whitespace))
        {
            if !list_vals.is_empty() {
                return Some(list_vals.join(" "));
            }
            let mut parts = rest.split_whitespace();
            let stype = parts.next().map(unquote_uci).unwrap_or_default();
            let sname = parts.next().map(unquote_uci);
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
            if let Some(rest) = line
                .strip_prefix("option")
                .filter(|r| r.starts_with(char::is_whitespace))
            {
                let mut parts = rest.trim_start().splitn(2, char::is_whitespace);
                let key = parts.next().map(unquote_uci).unwrap_or_default();
                let val = parts.next().map(|v| unquote_uci(v.trim())).unwrap_or_default();
                if key == option_name {
                    return Some(val);
                }
            } else if let Some(rest) = line
                .strip_prefix("list")
                .filter(|r| r.starts_with(char::is_whitespace))
            {
                let mut parts = rest.trim_start().splitn(2, char::is_whitespace);
                let key = parts.next().map(unquote_uci).unwrap_or_default();
                let val = parts.next().map(|v| unquote_uci(v.trim())).unwrap_or_default();
                if key == option_name && !val.is_empty() {
                    list_vals.push(val);
                }
            }
        }
    }
    if !list_vals.is_empty() {
        return Some(list_vals.join(" "));
    }
    None
}

pub fn read_uci_section_exists(config_path: &Path, section_name: &str) -> bool {
    let Some(raw) = read_string_bounded(config_path, 128 * 1024) else {
        return false;
    };
    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("config ") {
            let mut parts = rest.split_whitespace();
            let _stype = parts.next();
            if let Some(name) = parts.next() {
                if unquote_uci(name) == section_name {
                    return true;
                }
            }
        }
    }
    false
}

fn parse_uci_section_spec(spec: &str) -> (Option<String>, usize, Option<String>) {
    if let Some(rest) = spec.strip_prefix('@') {
        if let Some((t, idx_part)) = rest.split_once('[') {
            let idx = idx_part
                .trim_end_matches(']')
                .parse::<usize>()
                .unwrap_or(0);
            return (Some(t.to_string()), idx, None);
        }
        return (Some(rest.to_string()), 0, None);
    }
    (None, 0, Some(spec.to_string()))
}

fn unquote_uci(s: &str) -> String {
    let s = s.trim();
    if (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
        || (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
    {
        s[1..s.len() - 1].to_string()
    } else {
        s.to_string()
    }
}

fn split_uci_token(s: &str) -> (&str, &str) {
    let s = s.trim_start();
    match s.find(char::is_whitespace) {
        Some(i) => (&s[..i], s[i..].trim_start()),
        None => (s, ""),
    }
}

fn parse_uci_value(raw: &str) -> String {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix('\'') {
        if let Some(end) = rest.find('\'') {
            return rest[..end].to_string();
        }
        return rest.to_string();
    }
    if let Some(rest) = s.strip_prefix('"') {
        let mut out = String::new();
        let mut escaped = false;
        for ch in rest.chars() {
            if escaped {
                out.push(ch);
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                return out;
            } else {
                out.push(ch);
            }
        }
        return out;
    }
    s.split('#').next().unwrap_or("").trim().to_string()
}

/// Static DHCP reservation parsed from OpenWrt `/etc/config/dhcp` `config host` sections.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StaticHostEntry {
    pub mac: String,
    pub ip: String,
    pub host: String,
}

/// Parse OpenWrt `/etc/config/dhcp` `config host` sections into normalized static host entries.
/// Supports single-quoted, double-quoted, and unquoted `option mac`/`option ip`/`option name`
/// as well as multiple `list mac` lines (emitting one `StaticHostEntry` per valid MAC).
pub fn read_uci_static_hosts(path: &Path) -> Vec<StaticHostEntry> {
    let Some(raw) = read_string_bounded(path, 512 * 1024) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut in_host = false;
    let mut cur_macs: Vec<String> = Vec::new();
    let mut cur_ip = String::new();
    let mut cur_host = String::new();

    let flush = |out: &mut Vec<StaticHostEntry>,
                 cur_macs: &mut Vec<String>,
                 cur_ip: &mut String,
                 cur_host: &mut String| {
        if !cur_ip.is_empty() {
            for raw_mac in cur_macs.iter() {
                for tok in raw_mac.split_whitespace() {
                    if let Some(mac) = normalize_mac(tok) {
                        out.push(StaticHostEntry {
                            mac,
                            ip: cur_ip.clone(),
                            host: cur_host.clone(),
                        });
                    }
                }
            }
        }
        cur_macs.clear();
        cur_ip.clear();
        cur_host.clear();
    };

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (kw, rest) = split_uci_token(line);
        if kw == "config" {
            if in_host {
                flush(&mut out, &mut cur_macs, &mut cur_ip, &mut cur_host);
            }
            let (stype_raw, _) = split_uci_token(rest);
            in_host = unquote_uci(stype_raw) == "host";
        } else if in_host && (kw == "option" || kw == "list") {
            let (key_raw, val_raw) = split_uci_token(rest);
            let key = unquote_uci(key_raw);
            let val = parse_uci_value(val_raw);
            match (kw, key.as_str()) {
                ("option", "mac") => {
                    cur_macs.clear();
                    cur_macs.push(val);
                }
                ("list", "mac") => {
                    cur_macs.push(val);
                }
                ("option", "ip") => {
                    cur_ip = val.trim().to_string();
                }
                ("option", "name") => {
                    cur_host = val.trim().to_string();
                }
                _ => {}
            }
        }
    }
    if in_host {
        flush(&mut out, &mut cur_macs, &mut cur_ip, &mut cur_host);
    }
    out
}

// ---------- Pure `/proc` Process Scan & `/sys/class/net` ----------

#[derive(Debug, Clone)]
pub struct ProcEntry {
    pub pid: u32,
    pub ppid: u32,
    pub comm: String,
    pub cmdline: String,
}

/// Scan `/proc/[0-9]*` without spawning `ps`, `pidof`, or `pgrep`.
pub fn scan_procs() -> Vec<ProcEntry> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir("/proc") else {
        return out;
    };
    for ent in entries.flatten() {
        let fname = ent.file_name();
        let Some(s) = fname.to_str() else { continue };
        let Ok(pid) = s.parse::<u32>() else { continue };
        let base = ent.path();
        let comm = read_trimmed(&base.join("comm")).unwrap_or_default();
        let cmdline = read_string_bounded(&base.join("cmdline"), 4096)
            .map(|c| c.replace('\0', " ").trim().to_string())
            .unwrap_or_default();
        let ppid = read_string_bounded(&base.join("stat"), 512)
            .and_then(|st| {
                let after = st.rsplit_once(')')?.1;
                let mut cols = after.split_whitespace();
                let _state = cols.next()?;
                cols.next()?.parse::<u32>().ok()
            })
            .unwrap_or(0);
        out.push(ProcEntry {
            pid,
            ppid,
            comm,
            cmdline,
        });
    }
    out
}

pub fn proc_matches_name(p: &ProcEntry, name: &str) -> bool {
    if p.comm == name {
        return true;
    }
    if let Some(arg0) = p.cmdline.split_whitespace().next() {
        let base = arg0.rsplit('/').next().unwrap_or(arg0);
        if base == name {
            return true;
        }
    }
    false
}

pub fn proc_find_pid_by_name(procs: &[ProcEntry], name: &str) -> Option<u32> {
    procs.iter().find(|p| proc_matches_name(p, name)).map(|p| p.pid)
}

pub fn proc_find_pid_by_cmdline(procs: &[ProcEntry], needle: &str) -> Option<u32> {
    procs
        .iter()
        .find(|p| p.cmdline.contains(needle))
        .map(|p| p.pid)
}

pub fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let proc_dir = PathBuf::from(format!("/proc/{pid}"));
    if proc_dir.exists() {
        return true;
    }
    // Fallback for non-Linux hosts (e.g. macOS unit tests): kill(pid, 0)
    #[cfg(not(target_os = "linux"))]
    {
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }
    #[cfg(target_os = "linux")]
    {
        false
    }
}

pub fn list_sys_net_devs() -> Vec<String> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir("/sys/class/net") else {
        return out;
    };
    for ent in entries.flatten() {
        if let Some(name) = ent.file_name().to_str() {
            out.push(name.to_string());
        }
    }
    out.sort();
    out
}

/// Returns `(name, is_up, has_master)` tuples from `/sys/class/net` (empty on non-Linux hosts).
pub fn list_sys_net_dev_states() -> Vec<(String, bool, bool)> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir("/sys/class/net") else {
        return out;
    };
    for ent in entries.flatten() {
        let Some(name) = ent.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let is_up = is_sys_net_dev_up(&name);
        let has_master = ent.path().join("master").exists();
        out.push((name, is_up, has_master));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub fn read_sys_net_attr(dev: &str, attr: &str) -> Option<String> {
    if dev.is_empty() || dev.contains('/') || dev.contains("..") {
        return None;
    }
    read_trimmed(&PathBuf::from(format!("/sys/class/net/{dev}/{attr}")))
}

/// Returns `true` for non-LAN interfaces (loopback, WAN, VPN/tunnels, container veth/bridges,
/// shaping IFB, proxy virtual devices) matching v3 `zora/net.lua`.
pub fn is_excluded_lan_dev(name: &str) -> bool {
    let d = name.trim().to_ascii_lowercase();
    if d.is_empty() || d == "lo" {
        return true;
    }
    if d.starts_with("wan")
        || d.starts_with("pppoe-")
        || d.starts_with("pptp-")
        || d.starts_with("l2tp-")
        || d.starts_with("wg")
        || d.starts_with("tailscale")
        || d.starts_with("zt")
        || d.starts_with("tun")
        || d.starts_with("tap")
        || d.starts_with("docker")
        || d.starts_with("veth")
        || d.starts_with("honk")
        || d.starts_with("dae")
        || d.starts_with("utun")
        || d.starts_with("ifb")
        || d.starts_with("sit")
        || d.starts_with("teql")
    {
        return true;
    }
    if let Some(hex) = d.strip_prefix("br-") {
        if hex.len() == 12 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return true;
        }
    }
    false
}

/// Scan `/sys/class/net/*/ifindex` into an `ifindex -> interface name` map.
/// Returns an empty map on non-Linux hosts or read errors.
pub fn read_ifindex_name_map() -> HashMap<i32, String> {
    let mut map = HashMap::new();
    let Ok(entries) = fs::read_dir("/sys/class/net") else {
        return map;
    };
    for ent in entries.flatten() {
        let Some(name) = ent.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if let Some(idx) =
            read_trimmed(&ent.path().join("ifindex")).and_then(|s| s.parse::<i32>().ok())
        {
            map.insert(idx, name);
        }
    }
    map
}

pub fn read_sys_br_ports(dev: &str) -> Vec<String> {
    let mut out = Vec::new();
    if dev.is_empty() || dev.contains('/') || dev.contains("..") {
        return out;
    }
    let p = PathBuf::from(format!("/sys/class/net/{dev}/brif"));
    let dir = if p.is_dir() {
        Some(p)
    } else if let Some((base, _)) = dev.rsplit_once('.') {
        let bp = PathBuf::from(format!("/sys/class/net/{base}/brif"));
        if bp.is_dir() {
            Some(bp)
        } else {
            None
        }
    } else {
        None
    };
    if let Some(d) = dir {
        if let Ok(entries) = fs::read_dir(d) {
            for ent in entries.flatten() {
                if let Some(n) = ent.file_name().to_str() {
                    out.push(n.to_string());
                }
            }
        }
    }
    out.sort();
    out
}

// ---------- Gateway Static Metadata & Temp ----------

#[derive(Debug, Clone, Default, Serialize)]
pub struct GatewayStatic {
    pub hostname: String,
    pub model: String,
    pub arch: String,
    pub cpu_model: String,
    pub cpu_cores: usize,
    pub openwrt_ver: String,
    pub kernel: String,
}

pub fn read_gateway_static() -> GatewayStatic {
    let hostname = read_trimmed(Path::new("/proc/sys/kernel/hostname")).unwrap_or_default();
    let kernel = read_trimmed(Path::new("/proc/sys/kernel/osrelease")).unwrap_or_default();
    let model = read_trimmed(Path::new("/tmp/sysinfo/model"))
        .or_else(|| read_trimmed(Path::new("/sys/devices/virtual/dmi/id/product_name")))
        .unwrap_or_default();

    let mut cpu_cores = 0usize;
    let mut cpu_model = String::new();
    if let Some(raw) = read_string_bounded(Path::new("/proc/cpuinfo"), 64 * 1024) {
        for line in raw.lines() {
            if line.starts_with("processor") {
                cpu_cores += 1;
            } else if cpu_model.is_empty()
                && (line.starts_with("model name") || line.starts_with("Model"))
            {
                if let Some((_, v)) = line.split_once(':') {
                    cpu_model = v.trim().to_string();
                }
            }
        }
    }
    if cpu_cores == 0 {
        cpu_cores = 1;
    }

    let mut openwrt_ver = String::new();
    let mut arch = std::env::consts::ARCH.to_string();
    if let Some(raw) = read_string_bounded(Path::new("/etc/openwrt_release"), 4096) {
        let (ver, parsed_arch) = parse_openwrt_release(&raw);
        openwrt_ver = ver;
        if let Some(a) = parsed_arch {
            arch = a;
        }
    }

    GatewayStatic {
        hostname,
        model,
        arch,
        cpu_model,
        cpu_cores,
        openwrt_ver,
        kernel,
    }
}

fn parse_openwrt_release(raw: &str) -> (String, Option<String>) {
    let mut openwrt_ver = String::new();
    let mut ow_rel = String::new();
    let mut arch = None;
    for line in raw.lines() {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let k = k.trim();
        let v = unquote_uci(v);
        if v.is_empty() {
            continue;
        }
        match k {
            "DISTRIB_DESCRIPTION" => openwrt_ver = v,
            "DISTRIB_RELEASE" => ow_rel = v,
            "DISTRIB_ARCH" => arch = Some(v),
            _ => {}
        }
    }
    if openwrt_ver.is_empty() {
        openwrt_ver = ow_rel;
    }
    (openwrt_ver, arch)
}

pub fn read_temp_c() -> Option<f64> {
    if let Ok(entries) = fs::read_dir("/sys/class/thermal") {
        for ent in entries.flatten() {
            let name = ent.file_name();
            if name.to_string_lossy().starts_with("thermal_zone") {
                if let Some(raw) = read_trimmed(&ent.path().join("temp")) {
                    if let Ok(milli) = raw.parse::<f64>() {
                        let c = if milli > 200.0 { milli / 1000.0 } else { milli };
                        if c > 0.0 && c < 130.0 {
                            return Some((c * 10.0).round() / 10.0);
                        }
                    }
                }
            }
        }
    }
    None
}

// ---------- Network Normalization Helpers ----------

pub fn normalize_mac(raw: &str) -> Option<String> {
    let s = raw.trim().to_ascii_lowercase().replace('-', ":");
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 6 || s == "00:00:00:00:00:00" {
        return None;
    }
    for p in &parts {
        if p.len() != 2 || !p.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
    }
    Some(s)
}

pub fn clean_geo_ip(raw: &str) -> String {
    let mut s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    if let Some(rest) = s.strip_prefix('[') {
        if let Some((v6, _)) = rest.split_once(']') {
            s = v6;
        }
    } else if let Some((v4, port)) = s.rsplit_once(':') {
        if v4.parse::<Ipv4Addr>().is_ok() && port.chars().all(|c| c.is_ascii_digit()) {
            s = v4;
        }
    }
    if let Some((base, _)) = s.split_once('/') {
        s = base;
    }
    if let Some((base, _)) = s.split_once('%') {
        s = base;
    }
    s.trim().to_string()
}

pub fn extract_ep_ip(ep: &str) -> String {
    let s = ep.trim();
    if s.is_empty() || s == "(none)" {
        return String::new();
    }
    let c = clean_geo_ip(s);
    if c.parse::<IpAddr>().is_ok() {
        c
    } else {
        String::new()
    }
}

pub fn is_private_or_special_ip(ip: &str) -> bool {
    let cleaned = clean_geo_ip(ip);
    let Ok(addr) = cleaned.parse::<IpAddr>() else {
        return true;
    };
    match addr {
        IpAddr::V4(v4) => is_private_or_special_ipv4(&v4),
        IpAddr::V6(v6) => is_private_or_special_ipv6(&v6),
    }
}

/// Returns true for RFC 2544 benchmark / OpenClash & sing-box Fake-IPv4 range (`198.18.0.0/15`).
pub fn is_fake_ip_v4(v4: &Ipv4Addr) -> bool {
    let [a, b, _, _] = v4.octets();
    a == 198 && (b == 18 || b == 19)
}

pub fn is_private_or_special_ipv4(v4: &Ipv4Addr) -> bool {
    let [a, b, _, _] = v4.octets();
    a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 192 && b == 168)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || is_fake_ip_v4(v4)
}

pub fn is_private_or_special_ipv6(v6: &Ipv6Addr) -> bool {
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_private_or_special_ipv4(&v4);
    }
    if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
        return true;
    }
    let seg = v6.segments();
    // Link-local fe80::/10, ULA fc00::/7, unspecified/reserved 0000::/16,
    // RFC 3849 documentation 2001:db8::/32.
    seg[0] == 0
        || (0xfe80..=0xfebf).contains(&seg[0])
        || (0xfc00..=0xfdff).contains(&seg[0])
        || (seg[0] == 0x2001 && seg[1] == 0x0db8)
}

/// Mask secret tokens/queries in notification channel URLs, matching v3 `notify.lua:104-117`.
pub fn mask_notify_url(url: &str, kind: &str) -> String {
    if url.is_empty() {
        return String::new();
    }
    let scheme_len = if url.starts_with("https://") {
        8
    } else if url.starts_with("http://") {
        7
    } else {
        return "***".to_string();
    };
    let after_scheme = &url[scheme_len..];
    let auth_len = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    if auth_len == 0 {
        return "***".to_string();
    }
    let base = &url[..scheme_len + auth_len];
    let rest = &url[scheme_len + auth_len..];
    if rest.is_empty() || rest == "/" {
        return url.to_string();
    }
    if kind == "bark" {
        return format!("{base}/***");
    }
    let (raw_path, has_query) = match rest.split_once('?') {
        Some((p, _)) => (p, true),
        None => (rest, false),
    };
    let masked_path = if raw_path.is_empty() || raw_path == "/" {
        raw_path.to_string()
    } else if let Some((prefix, last)) = raw_path.rsplit_once('/') {
        if !last.is_empty() {
            format!("{prefix}/***")
        } else {
            "/***".to_string()
        }
    } else {
        "/***".to_string()
    };
    if has_query {
        format!("{base}{masked_path}?***")
    } else {
        format!("{base}{masked_path}")
    }
}

// ---------- WireGuard INI + UAPI Read-Only Helpers ----------

#[derive(Debug, Clone, Default)]
pub struct WgConfPeer {
    pub public_key: String,
    pub allowed_ips: Vec<String>,
    pub endpoint: String,
    pub description: String,
}

#[derive(Debug, Clone, Default)]
pub struct WgConf {
    pub listen_port: Option<u16>,
    pub addresses: Vec<String>,
    pub mtu: Option<u16>,
    pub peers: Vec<WgConfPeer>,
}

pub fn parse_wg_ini(raw: &str) -> WgConf {
    let mut conf = WgConf::default();
    let mut section = String::new();
    let mut cur_peer: Option<WgConfPeer> = None;

    for raw_line in raw.lines() {
        let line = raw_line
            .split('#')
            .next()
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if let Some(p) = cur_peer.take() {
                if !p.public_key.is_empty() {
                    conf.peers.push(p);
                }
            }
            section = line[1..line.len() - 1].trim().to_ascii_lowercase();
            if section == "peer" {
                cur_peer = Some(WgConfPeer::default());
            }
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if section == "interface" {
                match key.as_str() {
                    "listenport" => conf.listen_port = val.parse().ok(),
                    "address" => {
                        for a in val.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()) {
                            conf.addresses.push(a.to_string());
                        }
                    }
                    "mtu" => conf.mtu = val.parse().ok(),
                    _ => {}
                }
            } else if section == "peer" {
                if let Some(ref mut p) = cur_peer {
                    match key.as_str() {
                        "publickey" => p.public_key = val.to_string(),
                        "allowedips" => {
                            for a in val.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()) {
                                p.allowed_ips.push(a.to_string());
                            }
                        }
                        "endpoint" => p.endpoint = val.to_string(),
                        _ => {}
                    }
                }
            }
        }
    }
    if let Some(p) = cur_peer.take() {
        if !p.public_key.is_empty() {
            conf.peers.push(p);
        }
    }
    conf
}

#[derive(Debug, Clone, Default)]
pub struct WgUapiPeer {
    pub public_key: String,
    pub endpoint: String,
    pub last_handshake: u64,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub allowed_ips: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct WgUapiState {
    pub listen_port: Option<u16>,
    pub peers: HashMap<String, WgUapiPeer>,
}

pub fn parse_wg_uapi_get(raw: &str) -> WgUapiState {
    let mut st = WgUapiState::default();
    let mut cur_key: Option<String> = None;
    for line in raw.lines() {
        let Some((k, v)) = line.trim_end_matches('\r').split_once('=') else {
            continue;
        };
        if k == "public_key" {
            if let Some(b64) = hex_to_base64(v) {
                st.peers.insert(
                    b64.clone(),
                    WgUapiPeer {
                        public_key: b64.clone(),
                        ..Default::default()
                    },
                );
                cur_key = Some(b64);
            } else {
                cur_key = None;
            }
        } else if k == "errno" {
            cur_key = None;
        } else if let Some(ref pk) = cur_key {
            if let Some(p) = st.peers.get_mut(pk) {
                match k {
                    "endpoint" => {
                        if !v.is_empty() && v != "(none)" {
                            p.endpoint = v.to_string();
                        }
                    }
                    "last_handshake_time_sec" => p.last_handshake = v.parse().unwrap_or(0),
                    "rx_bytes" => p.rx_bytes = v.parse().unwrap_or(0),
                    "tx_bytes" => p.tx_bytes = v.parse().unwrap_or(0),
                    "allowed_ip" if !v.is_empty() => p.allowed_ips.push(v.to_string()),
                    _ => {}
                }
            }
        } else if k == "listen_port" {
            st.listen_port = v.parse().ok();
        }
    }
    st
}

/// Query a live WireGuard UAPI Unix socket with `get=1\n\n` (strictly read-only).
pub async fn read_wg_uapi_socket(sock_path: &Path) -> Option<WgUapiState> {
    if !sock_path.exists() {
        return None;
    }
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::UnixStream;
    use tokio::time::{timeout, Duration};

    let fut = async {
        let mut stream = UnixStream::connect(sock_path).await.ok()?;
        stream.write_all(b"get=1\n\n").await.ok()?;
        let mut buf = Vec::with_capacity(4096);
        let mut chunk = [0u8; 4096];
        loop {
            let n = stream.read(&mut chunk).await.ok()?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(2).any(|w| w == b"\n\n") || buf.len() > 256 * 1024 {
                break;
            }
        }
        Some(parse_wg_uapi_get(&String::from_utf8_lossy(&buf)))
    };

    timeout(Duration::from_millis(500), fut).await.ok().flatten()
}

pub fn hex_to_base64(hex: &str) -> Option<String> {
    let h = hex.trim();
    if !h.len().is_multiple_of(2) || h.is_empty() {
        return None;
    }
    let mut bytes = Vec::with_capacity(h.len() / 2);
    for i in (0..h.len()).step_by(2) {
        bytes.push(u8::from_str_radix(&h[i..i + 2], 16).ok()?);
    }
    Some(encode_base64(&bytes))
}

fn encode_base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let v = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((v >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((v >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((v >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(v & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Check `/proc/net/udp` and `/proc/net/udp6` for a bound local UDP port (pure `/proc`).
pub fn udp_port_listening(port: u16) -> bool {
    let want_hex = format!("{port:04X}");
    for path in ["/proc/net/udp", "/proc/net/udp6"] {
        if let Some(raw) = read_string_bounded(Path::new(path), 128 * 1024) {
            for line in raw.lines().skip(1) {
                let mut cols = line.split_whitespace();
                let _sl = cols.next();
                if let Some(local) = cols.next() {
                    if let Some((_, phex)) = local.rsplit_once(':') {
                        if phex.eq_ignore_ascii_case(&want_hex) {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "zora-state-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_read_uci_static_hosts_quotes_and_list_mac() {
        let dir = temp_dir("uci-hosts");
        let dhcp = dir.join("dhcp");
        fs::write(
            &dhcp,
            r#"
config dnsmasq
	option domainneeded '1'

config host
	option name 'NAS-Box'
	option ip '192.168.1.50'
	option mac 'AA:BB:CC:DD:EE:01'

config host 'laptop_static'
	option name "Work Laptop"
	option ip "192.168.1.60"
	list mac 'AA:BB:CC:DD:EE:02'
	list mac "aa-bb-cc-dd-ee-03"
	list mac AA:BB:CC:DD:EE:04 # inline comment

config host
	option name unquoted_dev
	option ip 192.168.1.70
	option mac 11:22:33:44:55:66

config host
	option name no_ip
	option mac '22:33:44:55:66:77'

config host
	option name bad_mac
	option ip '192.168.1.80'
	option mac '00:00:00:00:00:00'
"#,
        )
        .unwrap();

        let entries = read_uci_static_hosts(&dhcp);
        assert_eq!(
            entries,
            vec![
                StaticHostEntry {
                    mac: "aa:bb:cc:dd:ee:01".to_string(),
                    ip: "192.168.1.50".to_string(),
                    host: "NAS-Box".to_string(),
                },
                StaticHostEntry {
                    mac: "aa:bb:cc:dd:ee:02".to_string(),
                    ip: "192.168.1.60".to_string(),
                    host: "Work Laptop".to_string(),
                },
                StaticHostEntry {
                    mac: "aa:bb:cc:dd:ee:03".to_string(),
                    ip: "192.168.1.60".to_string(),
                    host: "Work Laptop".to_string(),
                },
                StaticHostEntry {
                    mac: "aa:bb:cc:dd:ee:04".to_string(),
                    ip: "192.168.1.60".to_string(),
                    host: "Work Laptop".to_string(),
                },
                StaticHostEntry {
                    mac: "11:22:33:44:55:66".to_string(),
                    ip: "192.168.1.70".to_string(),
                    host: "unquoted_dev".to_string(),
                },
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_is_excluded_lan_dev() {
        for excluded in [
            "",
            "lo",
            "wan",
            "wan0",
            "pppoe-wan",
            "wg0",
            "docker0",
            "veth1a2b3c",
            "honk0",
            "dae0",
            "ifb-pppoe-wan",
            "sit0",
            "teql0",
            "br-a1b2c3d4e5f6",
        ] {
            assert!(
                is_excluded_lan_dev(excluded),
                "expected '{excluded}' to be excluded"
            );
        }
        for allowed in ["br-lan", "br-lan.10", "br-guest", "eth0", "lan1", "wlan0"] {
            assert!(
                !is_excluded_lan_dev(allowed),
                "expected '{allowed}' to be allowed LAN dev"
            );
        }
    }

    #[test]
    fn test_collect_wan_devs_multi_wan_and_pppoe() {
        let route_raw = "\
Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT
eth1\t00000000\t01010101\t0003\t0\t0\t0\t00000000\t0\t0\t0
eth2\t00000000\t02020202\t0003\t0\t0\t10\t00000000\t0\t0\t0
br-lan.1\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0
";
        let uci_raw = r#"
config device
	option name 'br-lan'
	option type 'bridge'

config interface 'wan'
	option proto 'dhcp'
	option device 'eth1' # primary

config interface 'wan6'
	option proto 'dhcpv6'
	option device '@wan'

config interface 'wan2'
	option proto 'static'
	option device 'eth2'

config interface 'wan3'
	option proto 'dhcp'
	option ifname 'eth3'

config interface 'wan4'
	option proto 'dhcp'
	option device 'eth4'
"#;
        let devs = collect_wan_devs("eth1", Some(route_raw), Some(uci_raw), |d| {
            matches!(d, "eth1" | "eth2" | "eth4")
        });
        // eth1 stays primary, eth2 deduped, eth3 down so skipped, eth4 added via UCI (e.g. mwan3 table)
        assert_eq!(devs, vec!["eth1", "eth2", "eth4"]);

        // PPPoE must report pppoe-wan rather than raw parent NIC eth1.
        let pppoe_uci = r#"
config interface 'wan'
	option proto 'pppoe'
	option device 'eth1'

config interface 'wan2'
	option proto 'dhcp'
	option device 'eth2'
"#;
        let pppoe_devs = collect_wan_devs("pppoe-wan", None, Some(pppoe_uci), |d| {
            matches!(d, "pppoe-wan" | "eth1" | "eth2")
        });
        assert_eq!(pppoe_devs, vec!["pppoe-wan", "eth2"]);
    }

    #[test]
    fn test_collect_lan_devs_multi_vlan_skips_virtual_and_wan() {
        let uci_raw = r#"
config interface 'loopback'
	option device 'lo'
	option proto 'static'

config interface 'lan'
	option device 'br-lan.1'
	option proto 'static'

config interface 'vlan10'
	option device 'br-lan.10'
	option proto 'static'

config interface 'vlan20'
	option device 'br-lan.20'
	option proto 'static'

config interface 'guest'
	option device 'br-guest'
	option proto 'static'

config interface 'vpn'
	option device 'wg0'
	option proto 'wireguard'

config interface 'wan'
	option device 'eth1'
	option proto 'dhcp'

config interface 'wan2'
	option device 'eth2'
	option proto 'dhcp'
"#;
        let sys_devs = vec![
            ("lo".to_string(), true, false),
            ("br-lan".to_string(), true, false),
            ("br-lan.1".to_string(), true, false),
            ("br-lan.10".to_string(), true, false),
            ("br-lan.20".to_string(), true, false),
            ("br-guest".to_string(), false, false), // down -> skipped
            ("eth0".to_string(), true, true),       // bridge slave -> skipped
            ("eth1".to_string(), true, false),      // WAN -> skipped
            ("eth2".to_string(), true, false),      // WAN -> skipped
            ("lan2".to_string(), true, false),      // obvious up LAN -> included
            ("vlan30".to_string(), true, false),    // obvious up VLAN -> included
            ("wg0".to_string(), true, false),       // virtual/tunnel -> skipped
            ("docker0".to_string(), true, false),
            ("veth1234".to_string(), true, false),
            ("tailscale0".to_string(), true, false),
            ("utun0".to_string(), true, false),
            ("br-a1b2c3d4e5f6".to_string(), true, false),
        ];
        let wan_devs = vec!["eth1".to_string(), "eth2".to_string()];
        let seed_devs = vec!["br-lan.1".to_string(), "wg0".to_string()];
        let devs = collect_lan_devs("br-lan.1", &seed_devs, Some(uci_raw), &sys_devs, &wan_devs);
        assert_eq!(
            devs,
            vec!["br-lan.1", "br-lan", "br-lan.10", "br-lan.20", "lan2", "vlan30"]
        );
    }

    #[test]
    fn test_collect_lan_devs_excludes_pppoe_wan_parent_and_modem_alias() {
        // Exact 192.168.1.5 topology: WAN runs PPPoE over eth1 while a secondary `modem`
        // static interface shares eth1 to reach the optical modem web UI. `wan_devs` only
        // reports `pppoe-wan`, so `collect_lan_devs` must still exclude `eth1` via UCI.
        let uci_modem_only = r#"
config interface 'loopback'
	option device 'lo'
	option proto 'static'

config interface 'lan'
	option device 'br-lan'
	option proto 'static'
	option ipaddr '192.168.1.5'
	option netmask '255.255.255.0'

config interface 'wan'
	option device 'eth1'
	option proto 'pppoe'

config interface 'modem'
	option device 'eth1'
	option proto 'static'
	option ipaddr '192.168.1.253'
	option netmask '255.255.255.0'
"#;
        let sys_devs_single = vec![
            ("lo".to_string(), true, false),
            ("br-lan".to_string(), true, false),
            ("eth0".to_string(), true, true),
            ("eth1".to_string(), true, false),
            ("pppoe-wan".to_string(), true, false),
        ];
        let wan_devs = vec!["pppoe-wan".to_string()];
        // Even if eth1 leaked into seed_devs from a stale cache, it must still be excluded.
        let seed_devs = vec!["br-lan".to_string(), "eth1".to_string()];
        let devs = collect_lan_devs(
            "br-lan",
            &seed_devs,
            Some(uci_modem_only),
            &sys_devs_single,
            &wan_devs,
        );
        assert_eq!(devs, vec!["br-lan"]);

        // Now add genuine LAN VLANs alongside the same wan(pppoe, eth1) + modem(static, eth1).
        let uci_with_vlans = format!(
            "{uci_modem_only}
config interface 'vlan10'
	option device 'br-lan.10'
	option proto 'static'
	option ipaddr '192.168.10.1'
	option netmask '255.255.255.0'

config interface 'vlan20'
	option device 'br-lan.20'
	option proto 'static'
	list ipaddr '192.168.20.1/24'
"
        );
        let mut sys_devs_vlans = sys_devs_single;
        sys_devs_vlans.push(("br-lan.10".to_string(), true, false));
        sys_devs_vlans.push(("br-lan.20".to_string(), true, false));

        let devs_with_vlans = collect_lan_devs(
            "br-lan",
            &seed_devs,
            Some(&uci_with_vlans),
            &sys_devs_vlans,
            &wan_devs,
        );
        assert_eq!(devs_with_vlans, vec!["br-lan", "br-lan.10", "br-lan.20"]);

        let ipv4_map = parse_uci_interface_ipv4(&uci_with_vlans);
        assert_eq!(
            ipv4_map.get("br-lan.10"),
            Some(&("192.168.10.1".to_string(), 24))
        );
        assert_eq!(
            ipv4_map.get("br-lan.20"),
            Some(&("192.168.20.1".to_string(), 24))
        );
    }

    #[test]
    fn test_mask_notify_url() {
        assert_eq!(mask_notify_url("", "webhook"), "");
        assert_eq!(mask_notify_url("ftp://example.com/key", "webhook"), "***");
        assert_eq!(mask_notify_url("https://", "webhook"), "***");
        assert_eq!(
            mask_notify_url("https://example.com", "webhook"),
            "https://example.com"
        );
        assert_eq!(
            mask_notify_url("https://example.com/", "webhook"),
            "https://example.com/"
        );
        assert_eq!(
            mask_notify_url("https://api.day.app/SecretKey123/push", "bark"),
            "https://api.day.app/***"
        );
        assert_eq!(
            mask_notify_url("https://hooks.example.com/v1/secret?token=abc", "webhook"),
            "https://hooks.example.com/v1/***?***"
        );
        assert_eq!(
            mask_notify_url("https://hooks.example.com/secret", "webhook"),
            "https://hooks.example.com/***"
        );
        assert_eq!(
            mask_notify_url("https://hooks.example.com/?token=abc", "webhook"),
            "https://hooks.example.com/?***"
        );
    }

    #[test]
    fn test_read_storage_policy_defaults_and_clamping() {
        let dir = temp_dir("storage-policy");
        let def = read_storage_policy(&dir);
        assert_eq!(def, StoragePolicy::default());
        assert_eq!(def.traffic_1m_days, 7);
        assert_eq!(def.traffic_1h_days, 30);
        assert_eq!(def.traffic_1d_days, 90);
        assert_eq!(def.ledger_days, 35);
        assert_eq!(def.app_days, 7);
        assert_eq!(def.presence_days, 7);
        assert_eq!(def.dnshits_days, 30);
        assert_eq!(def.wan_pulse_days, 7);
        assert_eq!(def.log_max_kb, 256);
        assert_eq!(def.evlog_max_lines, 800);
        assert_eq!(def.dns_log_max_rows, 2000);
        assert_eq!(def.flow_log_max_rows, 2000);

        fs::write(
            dir.join("storage_policy.json"),
            r#"{"traffic_1m_days":14,"log_max_kb":999999,"evlog_max_lines":50}"#,
        )
        .unwrap();
        let pol = read_storage_policy(&dir);
        assert_eq!(pol.traffic_1m_days, 14);
        assert_eq!(pol.log_max_kb, 16384);
        assert_eq!(pol.evlog_max_lines, 200);
        assert_eq!(pol.traffic_1h_days, 30);
        assert_eq!(pol.dns_log_max_rows, 2000);
        assert_eq!(pol.flow_log_max_rows, 2000);

        // Verify ring log retention clamping (500..=20000) and direct serde fallback.
        fs::write(
            dir.join("storage_policy.json"),
            r#"{"dns_log_max_rows":100,"flow_log_max_rows":999999}"#,
        )
        .unwrap();
        let clamped = read_storage_policy(&dir);
        assert_eq!(clamped.dns_log_max_rows, 500);
        assert_eq!(clamped.flow_log_max_rows, 20000);

        let legacy: StoragePolicy = serde_json::from_str(
            r#"{"traffic_1m_days":7,"traffic_1h_days":30,"traffic_1d_days":90,"ledger_days":35,"app_days":7,"presence_days":7,"dnshits_days":30,"wan_pulse_days":7,"log_max_kb":256,"evlog_max_lines":800}"#,
        )
        .unwrap();
        assert_eq!(legacy.dns_log_max_rows, 2000);
        assert_eq!(legacy.flow_log_max_rows, 2000);
        assert_eq!(legacy.timeslice_1m_hours, 24);
        assert_eq!(legacy.timeslice_1m_max_flows, 50);
        assert_eq!(legacy.timeslice_archive_days, 0);
        assert_eq!(legacy.timeslice_archive_max_mb, 128);
        assert_eq!(legacy.timeslice_2s_minutes, 5);
        assert_eq!(legacy.timeslice_bucket_sec, 60);

        // Helper unit checks for 2s ring cap and bucket snapping
        assert_eq!(normalize_timeslice_bucket_sec(0), 10);
        assert_eq!(normalize_timeslice_bucket_sec(10), 10);
        assert_eq!(normalize_timeslice_bucket_sec(15), 10);
        assert_eq!(normalize_timeslice_bucket_sec(16), 30);
        assert_eq!(normalize_timeslice_bucket_sec(30), 30);
        assert_eq!(normalize_timeslice_bucket_sec(45), 30);
        assert_eq!(normalize_timeslice_bucket_sec(46), 60);
        assert_eq!(normalize_timeslice_bucket_sec(60), 60);
        assert_eq!(normalize_timeslice_bucket_sec(999), 60);
        assert_eq!(normalize_timeslice_bucket_sec(u32::MAX), 60);
        assert_eq!(snapshot_2s_cap(0), 150);
        assert_eq!(snapshot_2s_cap(5), 150);
        assert_eq!(snapshot_2s_cap(15), 450);
        assert_eq!(snapshot_2s_cap(60), 1800);
        assert_eq!(snapshot_2s_cap(120), 1800);

        // Low-RAM defaults (<512 MB -> (6, 20), >=512 MB or 0 -> (24, 50))
        assert_eq!(default_timeslice_for_mem(0), (24, 50));
        assert_eq!(default_timeslice_for_mem(256), (6, 20));
        assert_eq!(default_timeslice_for_mem(511), (6, 20));
        assert_eq!(default_timeslice_for_mem(512), (24, 50));
        assert_eq!(default_timeslice_for_mem(2048), (24, 50));

        // Missing file uses low-RAM defaults for <512 MB
        let _ = fs::remove_file(dir.join("storage_policy.json"));
        let low_def = read_storage_policy_for_mem(&dir, 256);
        assert_eq!(low_def.timeslice_1m_hours, 6);
        assert_eq!(low_def.timeslice_1m_max_flows, 20);
        assert_eq!(low_def.timeslice_archive_days, 0);

        // File missing timeslice_1m_* fills with low-RAM defaults
        fs::write(dir.join("storage_policy.json"), r#"{"traffic_1m_days":10}"#).unwrap();
        let low_partial = read_storage_policy_for_mem(&dir, 256);
        assert_eq!(low_partial.timeslice_1m_hours, 6);
        assert_eq!(low_partial.timeslice_1m_max_flows, 20);
        assert_eq!(low_partial.timeslice_archive_days, 0);

        // Explicit 0 disables 1m ring; out-of-range values clamp cleanly (0..=48, 10..=500, 0..=365, 16..=2048)
        fs::write(
            dir.join("storage_policy.json"),
            r#"{"timeslice_1m_hours":0,"timeslice_1m_max_flows":3,"timeslice_archive_days":0,"timeslice_archive_max_mb":4}"#,
        )
        .unwrap();
        let disabled = read_storage_policy_for_mem(&dir, 2048);
        assert_eq!(disabled.timeslice_1m_hours, 0);
        assert_eq!(disabled.timeslice_1m_max_flows, 10);
        assert_eq!(disabled.timeslice_archive_days, 0);
        assert_eq!(disabled.timeslice_archive_max_mb, 16);

        fs::write(
            dir.join("storage_policy.json"),
            r#"{"timeslice_1m_hours":999,"timeslice_1m_max_flows":999,"timeslice_archive_days":999,"timeslice_archive_max_mb":9999}"#,
        )
        .unwrap();
        let capped = read_storage_policy_for_mem(&dir, 256);
        assert_eq!(capped.timeslice_1m_hours, 48);
        assert_eq!(capped.timeslice_1m_max_flows, 500);
        assert_eq!(capped.timeslice_archive_days, 365);
        assert_eq!(capped.timeslice_archive_max_mb, 2048);

        fs::write(
            dir.join("storage_policy.json"),
            r#"{"timeslice_1m_max_flows":250,"timeslice_archive_days":180,"timeslice_archive_max_mb":256}"#,
        )
        .unwrap();
        let mid_archive = read_storage_policy_for_mem(&dir, 2048);
        assert_eq!(mid_archive.timeslice_1m_max_flows, 250);
        assert_eq!(mid_archive.timeslice_archive_days, 180);
        assert_eq!(mid_archive.timeslice_archive_max_mb, 256);
        assert_eq!(mid_archive.timeslice_2s_minutes, 5);
        assert_eq!(mid_archive.timeslice_bucket_sec, 60);

        // Scheme C: timeslice_2s_minutes clamps 5..=60 and timeslice_bucket_sec snaps to 10/30/60
        fs::write(
            dir.join("storage_policy.json"),
            r#"{"timeslice_2s_minutes":1,"timeslice_bucket_sec":12}"#,
        )
        .unwrap();
        let c_lo = read_storage_policy_for_mem(&dir, 2048);
        assert_eq!(c_lo.timeslice_2s_minutes, 5);
        assert_eq!(c_lo.timeslice_bucket_sec, 10);

        fs::write(
            dir.join("storage_policy.json"),
            r#"{"timeslice_2s_minutes":20,"timeslice_bucket_sec":35}"#,
        )
        .unwrap();
        let c_mid = read_storage_policy_for_mem(&dir, 2048);
        assert_eq!(c_mid.timeslice_2s_minutes, 20);
        assert_eq!(c_mid.timeslice_bucket_sec, 30);

        fs::write(
            dir.join("storage_policy.json"),
            r#"{"timeslice_2s_minutes":999,"timeslice_bucket_sec":999999999999}"#,
        )
        .unwrap();
        let c_hi = read_storage_policy_for_mem(&dir, 2048);
        assert_eq!(c_hi.timeslice_2s_minutes, 60);
        assert_eq!(c_hi.timeslice_bucket_sec, 60);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_parse_openwrt_release_prefers_description_then_release() {
        let both = r#"
DISTRIB_ID='OpenWrt'
DISTRIB_RELEASE='25.12.6'
DISTRIB_REVISION='r29000-abcdef'
DISTRIB_ARCH='x86_64'
DISTRIB_DESCRIPTION='OpenWrt 25.12.6 r29000-abcdef'
"#;
        let (ver, arch) = parse_openwrt_release(both);
        assert_eq!(ver, "OpenWrt 25.12.6 r29000-abcdef");
        assert_eq!(arch.as_deref(), Some("x86_64"));

        // Ensure DISTRIB_RELEASE appearing after DISTRIB_DESCRIPTION does not clobber it
        let reversed = "DISTRIB_DESCRIPTION=\"OpenWrt 25.12.6\"\nDISTRIB_RELEASE=\"25.12.6\"\n";
        let (ver, arch) = parse_openwrt_release(reversed);
        assert_eq!(ver, "OpenWrt 25.12.6");
        assert_eq!(arch, None);

        // Fallback to DISTRIB_RELEASE when DISTRIB_DESCRIPTION is empty or absent
        let fallback = "DISTRIB_DESCRIPTION=''\nDISTRIB_RELEASE='25.12.6'\nDISTRIB_ARCH='aarch64'\n";
        let (ver, arch) = parse_openwrt_release(fallback);
        assert_eq!(ver, "25.12.6");
        assert_eq!(arch.as_deref(), Some("aarch64"));
    }

    #[test]
    fn test_statvfs_storage_mount_and_rounding() {
        let info = statvfs_storage("/").expect("statvfs('/') should succeed");
        assert_eq!(info.mount, "/");
        assert!(info.total_kb > 0);
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["mount"], "/");

        // Half-up rounding to 1 decimal place matching v3 traffic.lua
        assert_eq!(calc_storage_pct(0, 0), 0.0);
        assert_eq!(calc_storage_pct(1, 3), 33.3);
        assert_eq!(calc_storage_pct(2, 3), 66.7);
        assert_eq!(calc_storage_pct(1235, 10000), 12.4);
    }

    #[test]
    fn test_adaptive_memory_limits_across_router_ram_tiers() {
        // Fallback / small routers clamp to (96 MiB, 128 MiB).
        assert_eq!(adaptive_memory_limits_for_mem_mb(0), (96 * 1024, 128 * 1024));
        assert_eq!(adaptive_memory_limits_for_mem_mb(256), (96 * 1024, 128 * 1024));
        assert_eq!(adaptive_memory_limits_for_mem_mb(512), (96 * 1024, 128 * 1024));
        assert_eq!(adaptive_memory_limits_for_mem_mb(1024), (96 * 1024, 128 * 1024));

        // Mid-tier 1.5 GB scales linearly within bounds: 122 MiB soft, 184 MiB hard.
        assert_eq!(
            adaptive_memory_limits_for_mem_mb(1536),
            (122 * 1024, 184 * 1024)
        );

        // 2 GB target router: soft=160 MiB, hard=245 MiB -> 0 watermark hits at 61-90 MiB idle.
        let (soft_2g, hard_2g) = adaptive_memory_limits_for_mem_mb(2048);
        assert_eq!(soft_2g, 160 * 1024);
        assert_eq!(hard_2g, 245 * 1024);
        assert_eq!(memory_pressure_label_for_limits(61_200, soft_2g, hard_2g), "normal");
        assert_eq!(memory_pressure_label_for_limits(90_000, soft_2g, hard_2g), "normal");
        assert_eq!(memory_pressure_label_for_limits(soft_2g, soft_2g, hard_2g), "normal");
        assert_eq!(memory_pressure_label_for_limits(soft_2g + 1, soft_2g, hard_2g), "soft");
        assert_eq!(memory_pressure_label_for_limits(hard_2g, soft_2g, hard_2g), "soft");
        assert_eq!(memory_pressure_label_for_limits(hard_2g + 1, soft_2g, hard_2g), "hard");
        assert_eq!(adaptive_memory_rearm_kb(soft_2g), 144 * 1024);

        // 4 GB+ router clamps cleanly at (160 MiB, 256 MiB).
        assert_eq!(
            adaptive_memory_limits_for_mem_mb(4096),
            (160 * 1024, 256 * 1024)
        );
    }

    #[test]
    fn test_storage_tier_classification_and_tiny_defaults() {
        assert_eq!(classify_storage_tier(256, 512), StorageTier::Tiny);
        assert_eq!(classify_storage_tier(2048, 16), StorageTier::Tiny);
        assert_eq!(classify_storage_tier(512, 512), StorageTier::Balanced);
        assert_eq!(classify_storage_tier(2048, 100), StorageTier::Balanced);
        assert_eq!(classify_storage_tier(2048, 512), StorageTier::Archive);
        assert_eq!(StorageTier::Tiny.as_str(), "tiny");
        assert_eq!(StorageTier::Balanced.as_str(), "balanced");
        assert_eq!(StorageTier::Archive.as_str(), "archive");
        let tiny = default_storage_policy_for_tier(StorageTier::Tiny, 256);
        assert_eq!(tiny.traffic_1m_days, 3);
        assert_eq!(tiny.app_days, 3);
        assert_eq!(tiny.timeslice_1m_hours, 6);
        assert_eq!(tiny.timeslice_1m_max_flows, 20);
        assert_eq!(
            default_storage_policy_for_tier(StorageTier::Balanced, 2048),
            StoragePolicy::default()
        );
    }

    #[test]
    fn test_validate_history_db_path_rules() {
        let dir = temp_dir("history-path-validate");
        let base = dir.to_str().unwrap();
        assert!(validate_history_db_path("", &dir).is_ok());
        assert!(validate_history_db_path("rel/history.db", &dir).is_err());
        assert!(validate_history_db_path("/tmp/../etc/history.db", &dir).is_err());
        assert!(validate_history_db_path("/tmp/bad\"quote.db", &dir).is_err());
        assert!(validate_history_db_path("/tmp/bad\\slash.db", &dir).is_err());
        assert!(validate_history_db_path("/tmp/bad\nnewline.db", &dir).is_err());
        assert!(validate_history_db_path("/nonexistent-zora-parent-xyz/h.db", &dir).is_err());
        let good = format!("{base}/external.db");
        assert_eq!(
            validate_history_db_path(&good, &dir).unwrap(),
            PathBuf::from(&good)
        );
        let target = dir.join("target.db");
        fs::write(&target, b"x").unwrap();
        let link = dir.join("link.db");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(validate_history_db_path(link.to_str().unwrap(), &dir).is_err());
        assert!(validate_history_db_path(dir.to_str().unwrap(), &dir).is_err());
        // Symlinked parent directory must be rejected too.
        let real_parent = dir.join("real_parent");
        fs::create_dir_all(&real_parent).unwrap();
        let link_parent = dir.join("link_parent");
        std::os::unix::fs::symlink(&real_parent, &link_parent).unwrap();
        let nested = link_parent.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let nested_db = nested.join("history.db");
        assert!(validate_history_db_path(nested_db.to_str().unwrap(), &dir).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_read_uci_option_parses_list_and_option() {
        let dir = temp_dir("uci-list");
        let dhcp = dir.join("dhcp");
        fs::write(
            &dhcp,
            "\
config dnsmasq
\toption domainneeded '1'
\tlist server '1.1.1.1#53'
\tlist server '8.8.8.8'

config dhcp 'lan'
\tlist server '9.9.9.9'
",
        )
        .unwrap();
        assert_eq!(
            read_uci_option(&dhcp, "@dnsmasq[0]", "domainneeded").as_deref(),
            Some("1")
        );
        assert_eq!(
            read_uci_option(&dhcp, "@dnsmasq[0]", "server").as_deref(),
            Some("1.1.1.1#53 8.8.8.8")
        );
        assert_eq!(
            read_uci_option(&dhcp, "lan", "server").as_deref(),
            Some("9.9.9.9")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
