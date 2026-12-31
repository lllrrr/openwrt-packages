//! Zero-dependency local HTTP/1.1 GET client for Honk (`127.0.0.1:9527`) and
//! optional Clash API (`127.0.0.1:9090`), strictly read-only with a 1.5s timeout.

use crate::state::{
    de_id_or_empty, de_id_vec_or_empty, de_opt_f64, de_opt_id, de_opt_string, de_str_vec_or_empty,
    de_string_or_default, de_u16_lenient, de_u64_lenient, de_vec_or_empty, proc_matches_name,
    read_string_bounded, read_trimmed, read_uci_option, scan_procs, JsonFileCache, MaybeObj,
    ProcEntry,
};
use serde::de::{self, DeserializeOwned, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{timeout, Duration};

pub const DEFAULT_HONK_ADDR: &str = "127.0.0.1:9527";
pub const DEFAULT_CLASH_ADDR: &str = "127.0.0.1:9090";
pub const HTTP_TIMEOUT: Duration = Duration::from_millis(1500);
const PROBE_HTTP_TIMEOUT: Duration = Duration::from_millis(500);
const ENGINE_FILE_MAX_AGE: Duration = Duration::from_secs(30);
const LIVE_PROBE_CACHE_TTL: Duration = Duration::from_secs(5);
const MAX_HTTP_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 4096;
const MAX_TRAILER_BYTES: usize = 16 * 1024;
const MAX_IDLE_PER_HOST: usize = 4;
const IDLE_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Error)]
pub enum HonkError {
    #[error("http timeout")]
    Timeout,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("malformed http response: {0}")]
    Malformed(String),
    #[error("http status {0}")]
    HttpStatus(u16),
    #[error("json parse error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone)]
pub struct ProxyEngineInfo {
    pub engine: String,
    pub label: String,
    pub api_addr: String,
    pub clash_addr: String,
    pub secret: String,
}

impl Default for ProxyEngineInfo {
    fn default() -> Self {
        Self {
            engine: "none".to_string(),
            label: "未启用".to_string(),
            api_addr: String::new(),
            clash_addr: String::new(),
            secret: String::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct HonkConnection {
    pub id: String,
    pub src_ip: String,
    pub src_port: u16,
    pub dst_ip: String,
    pub dst_port: u16,
    pub network: String,
    pub domain: String,
    pub outbound: String,
    pub node: String,
    pub up: u64,
    pub dn: u64,
    pub is_direct: bool,
    pub is_final: bool,
}

#[derive(Debug, Clone)]
pub struct HonkNodeHealth {
    pub id: String,
    pub name: String,
    pub protocol: Option<String>,
    pub latency_ms: Option<f64>,
    pub state: Option<String>,
}

#[derive(Debug)]
struct PooledConn {
    stream: TcpStream,
    leftover: Vec<u8>,
    last_used: Instant,
}

#[derive(Debug, Default)]
struct HonkPool {
    idle: Mutex<HashMap<String, Vec<PooledConn>>>,
    hits: AtomicU64,
    reconnects: AtomicU64,
}

impl HonkPool {
    fn new() -> Self {
        Self::default()
    }

    fn pop(&self, addr: &str) -> Option<PooledConn> {
        let now = Instant::now();
        let mut guard = self.idle.lock().unwrap_or_else(|e| e.into_inner());
        let list = guard.get_mut(addr)?;
        list.retain(|c| now.saturating_duration_since(c.last_used) < IDLE_TTL);
        let popped = list.pop();
        if list.is_empty() {
            guard.remove(addr);
        }
        popped
    }

    fn push(&self, addr: &str, mut conn: PooledConn) {
        let now = Instant::now();
        conn.last_used = now;
        let dropped = {
            let mut guard = self.idle.lock().unwrap_or_else(|e| e.into_inner());
            let list = guard.entry(addr.to_string()).or_default();
            list.retain(|c| now.saturating_duration_since(c.last_used) < IDLE_TTL);
            if list.len() < MAX_IDLE_PER_HOST {
                list.push(conn);
                None
            } else {
                Some(conn)
            }
        };
        drop(dropped);
    }

    fn clear(&self) {
        let drained = {
            let mut guard = self.idle.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::take(&mut *guard)
        };
        drop(drained);
    }

    fn stats(&self) -> (usize, u64, u64) {
        let now = Instant::now();
        let idle = {
            let mut guard = self.idle.lock().unwrap_or_else(|e| e.into_inner());
            guard.retain(|_, list| {
                list.retain(|c| now.saturating_duration_since(c.last_used) < IDLE_TTL);
                !list.is_empty()
            });
            guard.values().map(Vec::len).sum()
        };
        (
            idle,
            self.hits.load(Ordering::Relaxed),
            self.reconnects.load(Ordering::Relaxed),
        )
    }

    fn record_hit(&self) {
        self.hits.fetch_add(1, Ordering::Relaxed);
    }

    fn record_reconnect(&self) {
        self.reconnects.fetch_add(1, Ordering::Relaxed);
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ClashProbeResult {
    pub status: u16,
    pub version_json: Option<Value>,
}

#[derive(Debug, Clone)]
struct EngineProbeCacheEntry {
    at: Instant,
    file_sig: Option<(u64, u32, u64)>,
    info: ProxyEngineInfo,
}

#[derive(Debug, Clone)]
pub struct HonkClient {
    state_dir: PathBuf,
    tmp_dir: PathBuf,
    cache: JsonFileCache,
    pool: Arc<HonkPool>,
    detect_cache: Arc<Mutex<Option<EngineProbeCacheEntry>>>,
}

impl HonkClient {
    pub fn new(state_dir: PathBuf, tmp_dir: PathBuf, cache: JsonFileCache) -> Self {
        Self {
            state_dir,
            tmp_dir,
            cache,
            pool: Arc::new(HonkPool::new()),
            detect_cache: Arc::new(Mutex::new(None)),
        }
    }

    /// Drop all idle pooled HTTP/1.1 Keep-Alive sockets (memory watermark / shutdown).
    pub fn clear_pool(&self) {
        self.pool.clear();
    }

    /// Return `(idle_count, hits, reconnects)` for observability and testing.
    pub fn pool_stats(&self) -> (usize, u64, u64) {
        self.pool.stats()
    }

    /// Pooled HTTP/1.1 Keep-Alive GET with a single transparent reconnect on stale EOF.
    pub async fn http_get_bytes(
        &self,
        addr: &str,
        path: &str,
        secret: &str,
        dur: Duration,
    ) -> Result<Vec<u8>, HonkError> {
        let fut = async {
            let req = build_http_request(addr, path, secret, true);
            let req_bytes = req.as_bytes();

            if let Some(mut pooled) = self.pool.pop(addr) {
                match exchange_http(&mut pooled.stream, &mut pooled.leftover, req_bytes, true).await
                {
                    Ok((body, reusable)) => {
                        self.pool.record_hit();
                        if reusable {
                            shrink_idle_buf(&mut pooled.leftover);
                            self.pool.push(addr, pooled);
                        }
                        return Ok(body);
                    }
                    Err(ExchangeErr::Stale(_)) => {
                        drop(pooled);
                        self.pool.record_reconnect();
                    }
                    Err(ExchangeErr::Fatal(err)) => {
                        return Err(err);
                    }
                }
            }

            let mut stream = TcpStream::connect(addr).await?;
            let _ = stream.set_nodelay(true);
            let mut leftover = Vec::new();
            match exchange_http(&mut stream, &mut leftover, req_bytes, true).await {
                Ok((body, reusable)) => {
                    if reusable {
                        shrink_idle_buf(&mut leftover);
                        self.pool.push(
                            addr,
                            PooledConn {
                                stream,
                                leftover,
                                last_used: Instant::now(),
                            },
                        );
                    }
                    Ok(body)
                }
                Err(ExchangeErr::Stale(err) | ExchangeErr::Fatal(err)) => Err(err),
            }
        };

        timeout(dur, fut).await.map_err(|_| HonkError::Timeout)?
    }

    /// Pooled HTTP/1.1 GET deserializing directly into a typed struct `T`.
    pub async fn http_get_typed<T: DeserializeOwned>(
        &self,
        addr: &str,
        path: &str,
        secret: &str,
    ) -> Result<T, HonkError> {
        let body = self.http_get_bytes(addr, path, secret, HTTP_TIMEOUT).await?;
        Ok(serde_json::from_slice(&body)?)
    }

    /// Pooled HTTP/1.1 GET returning parsed JSON (`1.5s` timeout).
    pub async fn http_get_json(
        &self,
        addr: &str,
        path: &str,
        secret: &str,
    ) -> Result<Value, HonkError> {
        self.http_get_typed(addr, path, secret).await
    }

    /// Read Honk API secret without spawning any subprocess.
    pub fn read_secret(&self) -> String {
        if let Some(s) = read_trimmed(&self.state_dir.join("honk_secret.txt")) {
            if !s.is_empty() {
                return s;
            }
        }
        if let Some(doc) = self.cache.load(&self.tmp_dir.join("zora-proxy-engine.json")) {
            if let Some(s) = doc.get("secret").and_then(|v| v.as_str()) {
                let t = s.trim();
                if !t.is_empty() {
                    return t.to_string();
                }
            }
        }
        for dae_path in ["/etc/honk/inc/auth.dae", "/etc/honk/config.dae"] {
            if let Some(raw) = read_string_bounded(Path::new(dae_path), 128 * 1024) {
                if let Some(sec) = extract_dae_secret(&raw) {
                    return sec;
                }
            }
        }
        String::new()
    }

    /// Probe a loopback Clash-compatible API endpoint (`GET /version`, falling back to
    /// `GET /proxies`), accepting HTTP 200 / 401 / 403 within a 500ms timeout.
    pub(crate) async fn probe_clash_api_addr(
        &self,
        addr: &str,
        secret: &str,
    ) -> Option<ClashProbeResult> {
        let norm = normalize_host_port(addr);
        if norm.is_empty() || !is_loopback_addr(&norm) {
            return None;
        }
        match self
            .http_get_bytes(&norm, "/version", secret, PROBE_HTTP_TIMEOUT)
            .await
        {
            Ok(body) => {
                let version_json = serde_json::from_slice::<Value>(&body).ok();
                return Some(ClashProbeResult {
                    status: 200,
                    version_json,
                });
            }
            Err(HonkError::HttpStatus(code @ (401 | 403))) => {
                return Some(ClashProbeResult {
                    status: code,
                    version_json: None,
                });
            }
            Err(_) => {}
        }
        match self
            .http_get_bytes(&norm, "/proxies", secret, PROBE_HTTP_TIMEOUT)
            .await
        {
            Ok(_) => Some(ClashProbeResult {
                status: 200,
                version_json: None,
            }),
            Err(HonkError::HttpStatus(code @ (401 | 403))) => Some(ClashProbeResult {
                status: code,
                version_json: None,
            }),
            Err(_) => None,
        }
    }

    async fn probe_honk_alive(&self, addr: &str, secret: &str) -> bool {
        matches!(
            self.http_get_bytes(addr, "/api/v1/groups", secret, PROBE_HTTP_TIMEOUT)
                .await,
            Ok(_) | Err(HonkError::HttpStatus(401 | 403))
        )
    }

    /// Detect proxy engine strictly read-only from `<tmp_dir>/zora-proxy-engine.json` (when
    /// fresh <= 30s and `engine != "none"`), otherwise via a cached (5s) multi-core live probe
    /// covering Honk, OpenClash, Nikki, standalone Mihomo, sing-box/HomeProxy, and direct
    /// Clash API `:9090` fallback.
    pub async fn detect_engine(&self) -> ProxyEngineInfo {
        let engine_path = self.tmp_dir.join("zora-proxy-engine.json");
        let (file_sig, file_fresh) = inspect_engine_file_meta(&engine_path);
        let secret = self.read_secret();

        if file_fresh {
            if let Some(doc) = self.cache.load(&engine_path) {
                let obj = doc
                    .get("info")
                    .filter(|v| v.is_object() && doc.get("engine").is_none())
                    .unwrap_or(&*doc);
                let engine = obj
                    .get("engine")
                    .and_then(|v| v.as_str())
                    .unwrap_or("none")
                    .to_string();
                let label = obj
                    .get("label")
                    .and_then(|v| v.as_str())
                    .unwrap_or(if engine == "none" { "未启用" } else { &engine })
                    .to_string();
                let api_addr = obj
                    .get("api")
                    .and_then(|v| v.as_str())
                    .map(normalize_host_port)
                    .unwrap_or_default();
                let clash_addr = obj
                    .get("clash_api")
                    .and_then(|v| v.as_str())
                    .map(normalize_host_port)
                    .unwrap_or_default();
                let sec = obj
                    .get("secret")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.trim().to_string())
                    .unwrap_or_else(|| {
                        if engine == "honk" {
                            secret.clone()
                        } else {
                            String::new()
                        }
                    });
                if engine != "none" {
                    let resolved_api = if api_addr.is_empty() && engine == "honk" {
                        DEFAULT_HONK_ADDR.to_string()
                    } else {
                        api_addr
                    };
                    return ProxyEngineInfo {
                        engine,
                        label,
                        api_addr: resolved_api,
                        clash_addr,
                        secret: sec,
                    };
                }
            }
        }

        // Reuse 5s live-probe cache unless zora-proxy-engine.json changed on disk.
        if let Ok(guard) = self.detect_cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.file_sig == file_sig && entry.at.elapsed() < LIVE_PROBE_CACHE_TTL {
                    return entry.info.clone();
                }
            }
        }

        let probed = self.live_probe_engine(&secret).await;
        if let Ok(mut guard) = self.detect_cache.lock() {
            *guard = Some(EngineProbeCacheEntry {
                at: Instant::now(),
                file_sig,
                info: probed.clone(),
            });
        }
        probed
    }

    async fn live_probe_engine(&self, honk_secret: &str) -> ProxyEngineInfo {
        // 1. Honk native API on 127.0.0.1:9527 (accept 200 / 401 / 403).
        if self.probe_honk_alive(DEFAULT_HONK_ADDR, honk_secret).await {
            let clash_up = match tcp_port_listening_local(9090) {
                Some(listening) => listening,
                None => self
                    .probe_clash_api_addr(DEFAULT_CLASH_ADDR, honk_secret)
                    .await
                    .is_some(),
            };
            return ProxyEngineInfo {
                engine: "honk".to_string(),
                label: "Honk".to_string(),
                api_addr: DEFAULT_HONK_ADDR.to_string(),
                clash_addr: if clash_up {
                    DEFAULT_CLASH_ADDR.to_string()
                } else {
                    String::new()
                },
                secret: honk_secret.to_string(),
            };
        }

        // 2. Non-Honk candidates discovered strictly read-only from /proc + UCI/config files.
        let procs = scan_procs();
        let candidates = collect_non_honk_candidates(&procs);
        self.probe_candidates(candidates).await
    }

    async fn probe_candidates(&self, candidates: Vec<EngineCandidate>) -> ProxyEngineInfo {
        let mut fallback_unauth: Option<ProxyEngineInfo> = None;
        for cand in candidates {
            if let Some(res) = self.probe_clash_api_addr(&cand.addr, &cand.secret).await {
                let (engine, label) = if cand.fallback_classify {
                    classify_clash_version(res.version_json.as_ref())
                } else {
                    (cand.engine, cand.label)
                };
                let info = ProxyEngineInfo {
                    engine: engine.to_string(),
                    label: label.to_string(),
                    api_addr: cand.addr.clone(),
                    clash_addr: cand.addr,
                    secret: cand.secret,
                };
                // Prefer an authenticated 2xx match over an earlier 401/403 on the same port.
                if (200..300).contains(&res.status) {
                    return info;
                }
                if fallback_unauth.is_none() {
                    fallback_unauth = Some(info);
                }
            }
        }

        fallback_unauth.unwrap_or_default()
    }

    /// Query Clash-compatible `GET /providers/rules` and return the `.providers` object.
    pub(crate) async fn fetch_clash_rule_providers(
        &self,
        info: &ProxyEngineInfo,
    ) -> Option<serde_json::Map<String, Value>> {
        if info.engine == "none" {
            return None;
        }
        let addr = clash_target_addr(info);
        if addr.is_empty() {
            return None;
        }
        let doc = self
            .http_get_json(addr, "/providers/rules", &info.secret)
            .await
            .ok()?;
        doc.get("providers").and_then(Value::as_object).cloned()
    }

    /// Query Clash-compatible `GET /version` JSON payload.
    pub(crate) async fn fetch_clash_version(&self, info: &ProxyEngineInfo) -> Option<Value> {
        if info.engine == "none" {
            return None;
        }
        let addr = clash_target_addr(info);
        if addr.is_empty() {
            return None;
        }
        self.http_get_json(addr, "/version", &info.secret)
            .await
            .ok()
    }

    async fn fetch_nodes_typed(&self, info: &ProxyEngineInfo) -> Option<HonkNodesResp> {
        if info.engine != "honk" || info.api_addr.is_empty() {
            return None;
        }
        self.http_get_typed(&info.api_addr, "/api/v1/nodes", &info.secret)
            .await
            .ok()
    }

    async fn fetch_groups_typed(&self, info: &ProxyEngineInfo) -> Option<HonkGroupsResp> {
        if info.engine != "honk" || info.api_addr.is_empty() {
            return None;
        }
        self.http_get_typed(&info.api_addr, "/api/v1/groups", &info.secret)
            .await
            .ok()
    }

    /// Fetch proxy group names from Honk `/api/v1/groups` or Clash `/proxies`,
    /// deduplicated and sorted lexicographically ascending.
    pub async fn fetch_group_names(&self, info: &ProxyEngineInfo) -> Vec<String> {
        if info.engine == "none" {
            return Vec::new();
        }
        if info.engine == "honk" {
            if info.api_addr.is_empty() {
                return Vec::new();
            }
            let Ok(doc) = self
                .http_get_json(&info.api_addr, "/api/v1/groups", &info.secret)
                .await
            else {
                return Vec::new();
            };
            let Some(arr) = doc
                .get("groups")
                .and_then(Value::as_array)
                .or_else(|| doc.as_array())
            else {
                return Vec::new();
            };
            let mut names = BTreeSet::new();
            for g in arr {
                let name = g
                    .get("name")
                    .and_then(Value::as_str)
                    .or_else(|| g.as_str());
                if let Some(n) = name.filter(|s| crate::rpc_write_proxy_wg::valid_honk_group(s)) {
                    names.insert(n.to_string());
                }
            }
            return names.into_iter().collect();
        }

        // Non-Honk (Mihomo / OpenClash / sing-box): Clash API GET /proxies
        let addr = clash_target_addr(info);
        if addr.is_empty() {
            return Vec::new();
        }
        let Ok(doc) = self.http_get_json(addr, "/proxies", &info.secret).await else {
            return Vec::new();
        };
        let Some(proxies) = doc.get("proxies").and_then(Value::as_object) else {
            return Vec::new();
        };
        let mut names = BTreeSet::new();
        for (raw_name, val) in proxies {
            let name = raw_name.trim();
            if name.is_empty()
                || name.len() > 128
                || name.bytes().any(|b| b < 0x20 || b == 0x7f)
                || is_clash_builtin_name(name)
                || name.eq_ignore_ascii_case("GLOBAL")
            {
                continue;
            }
            let Some(obj) = val.as_object() else {
                continue;
            };
            let ptype = obj.get("type").and_then(Value::as_str).unwrap_or("");
            let has_all = obj
                .get("all")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty());
            if is_clash_group_type(ptype) || has_all {
                names.insert(name.to_string());
            }
        }
        names.into_iter().collect()
    }

    /// Fetch node health list and map, plus group -> selected leaf node map.
    pub async fn fetch_nodes_and_groups(
        &self,
        info: &ProxyEngineInfo,
    ) -> (
        HashMap<String, HonkNodeHealth>,
        Vec<HonkNodeHealth>,
        HashMap<String, String>,
    ) {
        let mut by_name = HashMap::new();
        let mut list = Vec::new();
        let mut group_now = HashMap::new();

        if info.engine == "none" {
            return (by_name, list, group_now);
        }

        if info.engine != "honk" {
            let addr = clash_target_addr(info);
            if addr.is_empty() {
                return (by_name, list, group_now);
            }
            let Ok(doc) = self.http_get_json(addr, "/proxies", &info.secret).await else {
                return (by_name, list, group_now);
            };
            let Some(proxies) = doc.get("proxies").and_then(Value::as_object) else {
                return (by_name, list, group_now);
            };

            for (raw_name, val) in proxies {
                let name = raw_name.trim();
                let Some(obj) = val.as_object() else {
                    continue;
                };
                if !is_clash_builtin_name(name) {
                    let ptype = obj.get("type").and_then(Value::as_str).unwrap_or("");
                    let has_all = obj
                        .get("all")
                        .and_then(Value::as_array)
                        .is_some_and(|a| !a.is_empty());
                    if !is_clash_skip_type(ptype) && !has_all {
                        let latency_ms = obj
                            .get("history")
                            .and_then(Value::as_array)
                            .and_then(|h| h.last())
                            .and_then(|last| last.get("delay"))
                            .and_then(|d| {
                                d.as_f64()
                                    .or_else(|| d.as_u64().map(|u| u as f64))
                                    .or_else(|| d.as_i64().map(|i| i as f64))
                            })
                            .filter(|d| d.is_finite() && *d > 0.0)
                            .map(|d| (d * 10.0).round() / 10.0);
                        let state = latency_ms.map(|_| "healthy".to_string());
                        let protocol = (!ptype.is_empty()).then(|| ptype.to_string());
                        if let std::collections::hash_map::Entry::Vacant(e) =
                            by_name.entry(name.to_string())
                        {
                            let rec = HonkNodeHealth {
                                id: name.to_string(),
                                name: name.to_string(),
                                protocol,
                                latency_ms,
                                state,
                            };
                            e.insert(rec.clone());
                            list.push(rec);
                        }
                    }
                }

                if let Some(now_str) = obj
                    .get("now")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !name.is_empty() {
                        let mut seen = HashSet::new();
                        seen.insert(name.to_string());
                        let leaf = resolve_clash_now(proxies, now_str, 0, &mut seen);
                        let resolved = if leaf.is_empty() {
                            now_str.to_string()
                        } else {
                            leaf
                        };
                        group_now.insert(name.to_string(), resolved);
                    }
                }
            }

            list.sort_by(|a, b| a.name.cmp(&b.name));
            return (by_name, list, group_now);
        }

        if info.api_addr.is_empty() {
            return (by_name, list, group_now);
        }

        let (ndoc, gdoc) = tokio::join!(self.fetch_nodes_typed(info), self.fetch_groups_typed(info));

        let mut node_by_id: HashMap<String, String> = HashMap::new();
        if let Some(resp) = ndoc {
            for n in resp.nodes.into_iter().filter_map(|m| m.0) {
                let name = n.name.trim().to_string();
                if name.is_empty() {
                    continue;
                }
                // Keep all nodes (including built-ins like `direct`) in `node_by_id` so group
                // selection resolution matches v3 `proxy.lua:381-387`, while excluding built-ins
                // from health maps/lists.
                if !n.id.is_empty() {
                    node_by_id.insert(n.id.clone(), name.clone());
                }
                if is_builtin_node(&name, n.protocol.as_deref().unwrap_or("")) {
                    continue;
                }
                let (latency_ms, state) = parse_honk_health(&n);
                if let std::collections::hash_map::Entry::Vacant(e) = by_name.entry(name) {
                    let rec = HonkNodeHealth {
                        id: n.id,
                        name: e.key().clone(),
                        protocol: n.protocol,
                        latency_ms,
                        state,
                    };
                    e.insert(rec.clone());
                    list.push(rec);
                }
            }
        }

        if let Some(HonkGroupsResp(groups)) = gdoc {
            let mut group_by_id: HashMap<String, &HonkGroupRaw> = HashMap::new();
            for g in &groups {
                if !g.id.is_empty() {
                    group_by_id.insert(g.id.clone(), g);
                }
            }
            for g in &groups {
                let gname = g.name.trim();
                if gname.is_empty() {
                    continue;
                }
                let sel_id = g
                    .selection
                    .0
                    .as_ref()
                    .and_then(|s| s.tcp_member_id.as_deref().or(s.udp_member_id.as_deref()))
                    .unwrap_or("");
                if !sel_id.is_empty() {
                    let mut leaf = resolve_honk_member(
                        &node_by_id,
                        &group_by_id,
                        sel_id,
                        "tcp",
                        0,
                        &mut HashSet::new(),
                    );
                    if leaf.is_empty() {
                        if let Some(sg) = group_by_id.get(sel_id) {
                            let sg_name = sg.name.trim();
                            if !sg_name.is_empty() {
                                leaf = sg_name.to_string();
                            }
                        }
                    }
                    if !leaf.is_empty() {
                        group_now.insert(gname.to_string(), leaf);
                    }
                }
            }
        }

        (by_name, list, group_now)
    }

    /// Fetch live connections from Honk native API (joining Clash `/connections` on 4-tuple
    /// when configured, and resolving node/group names from `/api/v1/nodes` + `/api/v1/groups`).
    pub async fn fetch_connections(&self, info: &ProxyEngineInfo) -> Vec<HonkConnection> {
        if info.engine == "none" {
            return Vec::new();
        }
        if info.engine == "honk" && !info.api_addr.is_empty() {
            let conn_fut = self.http_get_typed::<HonkConnsResp>(
                &info.api_addr,
                "/api/v1/connections?limit=500&detail=full",
                &info.secret,
            );
            let clash_fut = async {
                if info.clash_addr.is_empty() {
                    None
                } else {
                    self.http_get_typed::<ClashConnsResp>(
                        &info.clash_addr,
                        "/connections",
                        &info.secret,
                    )
                    .await
                    .ok()
                }
            };
            let (conn_res, clash_doc, ndoc, gdoc) = tokio::join!(
                conn_fut,
                clash_fut,
                self.fetch_nodes_typed(info),
                self.fetch_groups_typed(info),
            );
            let Ok(doc) = conn_res else {
                return Vec::new();
            };

            let mut node_by_id = HashMap::new();
            if let Some(resp) = ndoc {
                for n in resp.nodes.into_iter().filter_map(|m| m.0) {
                    if !n.id.is_empty() && !n.name.is_empty() {
                        node_by_id.insert(n.id, n.name);
                    }
                }
            }

            let groups = gdoc.map(|g| g.0).unwrap_or_default();
            let mut group_by_id: HashMap<String, &HonkGroupRaw> = HashMap::new();
            let mut group_by_lower: HashMap<String, &HonkGroupRaw> = HashMap::new();
            for g in &groups {
                if !g.id.is_empty() {
                    group_by_id.insert(g.id.clone(), g);
                }
                if !g.name.is_empty() {
                    group_by_lower.insert(g.name.to_ascii_lowercase(), g);
                }
            }

            let clash_map = build_clash_4tuple_map(clash_doc);
            let mut out = Vec::with_capacity(doc.tcp.len() + doc.udp.len());

            for (arr, default_net) in [(doc.tcp, "tcp"), (doc.udp, "udp")] {
                for c in arr.into_iter().filter_map(|m| m.0) {
                    let (src_ip, src_port) = split_host_port(&c.src);
                    let (dst_ip, dst_port) = split_host_port(&c.dst);
                    let net = c
                        .network
                        .as_deref()
                        .unwrap_or(default_net)
                        .to_ascii_lowercase();
                    let tuple_key = format!("{src_ip}:{src_port}|{dst_ip}:{dst_port}");
                    let cm = clash_map.get(&tuple_key);

                    let mut outbound = c.outbound;
                    if outbound.is_empty() {
                        if let Some(m) = cm {
                            outbound = m.group.clone();
                        }
                    }
                    let mut node = cm.map(|m| m.leaf.clone()).unwrap_or_default();

                    if !c.chain.is_empty() {
                        if outbound.is_empty() {
                            if let Some(g) = c.chain.first().and_then(|fid| group_by_id.get(fid)) {
                                if !g.name.is_empty() {
                                    outbound = g.name.clone();
                                }
                            }
                        }
                        if node.is_empty() {
                            for eid in c.chain.iter().rev() {
                                if let Some(nn) = node_by_id.get(eid) {
                                    node = nn.clone();
                                    break;
                                }
                            }
                            if node.is_empty() {
                                if let Some(lid) = c.chain.last() {
                                    node = resolve_honk_member(
                                        &node_by_id,
                                        &group_by_id,
                                        lid,
                                        &net,
                                        0,
                                        &mut HashSet::new(),
                                    );
                                }
                            }
                        }
                    }
                    if node.is_empty() && !outbound.is_empty() {
                        if let Some(g) = group_by_lower.get(&outbound.to_ascii_lowercase()) {
                            node = resolve_honk_member(
                                &node_by_id,
                                &group_by_id,
                                &g.id,
                                &net,
                                0,
                                &mut HashSet::new(),
                            );
                        }
                    }
                    if node.eq_ignore_ascii_case("block") {
                        node.clear();
                    }

                    let domain = if !c.domain.is_empty() {
                        c.domain
                    } else {
                        cm.map(|m| m.host.clone()).unwrap_or_default()
                    };
                    let rule = c
                        .rule
                        .or_else(|| cm.map(|m| m.rule.clone()))
                        .unwrap_or_default();

                    let is_direct = check_is_direct(&outbound, &node);
                    if is_direct && node.eq_ignore_ascii_case("direct") {
                        node.clear();
                    }
                    let is_final = check_is_final(&outbound, &rule);

                    out.push(HonkConnection {
                        id: c.id,
                        src_ip,
                        src_port,
                        dst_ip,
                        dst_port,
                        network: net,
                        domain,
                        outbound,
                        node,
                        up: c.upload_bytes,
                        dn: c.download_bytes,
                        is_direct,
                        is_final,
                    });
                }
            }
            return out;
        }

        // Clash-compatible fallback (Mihomo / OpenClash / sing-box)
        let clash_target = clash_target_addr(info);
        if !clash_target.is_empty() {
            if let Ok(doc) = self
                .http_get_typed::<ClashConnsResp>(clash_target, "/connections", &info.secret)
                .await
            {
                let mut out = Vec::with_capacity(doc.connections.len());
                for c in doc.connections.into_iter().filter_map(|m| m.0) {
                    let node = c.chains.first().cloned().unwrap_or_default();
                    let outbound = c.chains.last().cloned().unwrap_or_else(|| node.clone());
                    let (src_ip, src_port, dst_ip, dst_port, network, domain) = match c.metadata.0 {
                        Some(m) => {
                            let dom = if !m.host.is_empty() {
                                m.host
                            } else {
                                m.sniff_host
                            };
                            let raw_dst = m.destination_ip.unwrap_or_default();
                            let raw_remote = m.remote_destination.unwrap_or_default();
                            let is_raw_fake = raw_dst
                                .parse::<std::net::Ipv4Addr>()
                                .is_ok_and(|v4| crate::state::is_fake_ip_v4(&v4));
                            let is_remote_usable = !raw_remote.is_empty()
                                && raw_remote.parse::<std::net::IpAddr>().is_ok_and(|ip| {
                                    !ip.is_unspecified()
                                        && !matches!(ip, std::net::IpAddr::V4(v4) if crate::state::is_fake_ip_v4(&v4))
                                });
                            let dst_ip = if (raw_dst.is_empty() || is_raw_fake) && is_remote_usable
                            {
                                raw_remote
                            } else {
                                raw_dst
                            };
                            (
                                m.source_ip.unwrap_or_default(),
                                m.source_port,
                                dst_ip,
                                m.destination_port,
                                m.network.as_deref().unwrap_or("tcp").to_ascii_lowercase(),
                                dom,
                            )
                        }
                        None => (
                            String::new(),
                            0,
                            String::new(),
                            0,
                            "tcp".to_string(),
                            String::new(),
                        ),
                    };
                    out.push(HonkConnection {
                        id: c.id,
                        src_ip,
                        src_port,
                        dst_ip,
                        dst_port,
                        network,
                        domain,
                        is_direct: check_is_direct(&outbound, &node),
                        is_final: check_is_final(&outbound, &c.rule),
                        outbound,
                        node,
                        up: c.upload,
                        dn: c.download,
                    });
                }
                return out;
            }
        }

        Vec::new()
    }
}

/// Minimal pure-tokio HTTP/1.1 GET deserializing directly into a typed struct `T`
/// without building an intermediate `serde_json::Value` DOM.
pub async fn http_get_typed<T: DeserializeOwned>(
    addr: &str,
    path: &str,
    secret: &str,
) -> Result<T, HonkError> {
    let body = http_get_bytes(addr, path, secret, HTTP_TIMEOUT).await?;
    Ok(serde_json::from_slice(&body)?)
}

/// Minimal pure-tokio HTTP/1.1 GET returning parsed JSON (`1.5s` timeout, supports
/// `Content-Length`, `Transfer-Encoding: chunked`, and `Connection: close` EOF).
pub async fn http_get_json(addr: &str, path: &str, secret: &str) -> Result<Value, HonkError> {
    http_get_typed(addr, path, secret).await
}

pub async fn http_get_bytes(
    addr: &str,
    path: &str,
    secret: &str,
    dur: Duration,
) -> Result<Vec<u8>, HonkError> {
    let fut = async {
        let mut stream = TcpStream::connect(addr).await?;
        let _ = stream.set_nodelay(true);
        let req = build_http_request(addr, path, secret, false);
        let mut leftover = Vec::new();
        match exchange_http(&mut stream, &mut leftover, req.as_bytes(), false).await {
            Ok((body, _)) => Ok(body),
            Err(ExchangeErr::Stale(err) | ExchangeErr::Fatal(err)) => Err(err),
        }
    };

    timeout(dur, fut).await.map_err(|_| HonkError::Timeout)?
}

enum ExchangeErr {
    Stale(HonkError),
    Fatal(HonkError),
}

struct ParsedHeaders {
    status_code: u16,
    content_length: Option<usize>,
    is_chunked: bool,
    server_close: bool,
    server_keep_alive: bool,
    is_http_1_0: bool,
}

fn build_http_request(addr: &str, path: &str, secret: &str, keep_alive: bool) -> String {
    let conn_hdr = if keep_alive { "keep-alive" } else { "close" };
    let mut req = format!(
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\nAccept: application/json\r\nConnection: {conn_hdr}\r\n"
    );
    if !secret.is_empty() {
        req.push_str("Authorization: Bearer ");
        req.push_str(secret);
        req.push_str("\r\n");
    }
    req.push_str("\r\n");
    req
}

fn shrink_idle_buf(buf: &mut Vec<u8>) {
    if buf.is_empty() && buf.capacity() > 8192 {
        *buf = Vec::new();
    }
}

fn is_stale_io_err(e: &std::io::Error) -> bool {
    matches!(
        e.kind(),
        std::io::ErrorKind::UnexpectedEof
            | std::io::ErrorKind::ConnectionReset
            | std::io::ErrorKind::BrokenPipe
            | std::io::ErrorKind::ConnectionAborted
            | std::io::ErrorKind::WriteZero
    )
}

fn parse_response_headers(hdr_bytes: &[u8]) -> Result<ParsedHeaders, HonkError> {
    let hdr_str = std::str::from_utf8(hdr_bytes)
        .map_err(|_| HonkError::Malformed("non-utf8 headers".into()))?;
    let mut lines = hdr_str.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| HonkError::Malformed("empty status line".into()))?;
    let mut parts = status_line.split_whitespace();
    let proto = parts
        .next()
        .ok_or_else(|| HonkError::Malformed("empty status line".into()))?;
    let is_http_1_0 = proto.eq_ignore_ascii_case("HTTP/1.0");
    let status_code: u16 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| HonkError::Malformed("invalid status code".into()))?;

    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    let mut server_close = false;
    let mut server_keep_alive = false;

    for line in lines {
        if let Some((name, val)) = line.split_once(':') {
            let hname = name.trim();
            let hval = val.trim();
            if hname.eq_ignore_ascii_case("transfer-encoding") {
                is_chunked |= hval
                    .split(',')
                    .any(|tok| tok.trim().eq_ignore_ascii_case("chunked"));
            } else if hname.eq_ignore_ascii_case("content-length") {
                let parsed = hval
                    .parse::<usize>()
                    .map_err(|_| HonkError::Malformed("invalid Content-Length".into()))?;
                match content_length {
                    Some(prev) if prev != parsed => {
                        return Err(HonkError::Malformed("conflicting Content-Length".into()));
                    }
                    _ => content_length = Some(parsed),
                }
            } else if hname.eq_ignore_ascii_case("connection") {
                for tok in hval.split(',') {
                    let t = tok.trim();
                    if t.eq_ignore_ascii_case("close") {
                        server_close = true;
                    } else if t.eq_ignore_ascii_case("keep-alive") {
                        server_keep_alive = true;
                    }
                }
            }
        }
    }

    Ok(ParsedHeaders {
        status_code,
        content_length,
        is_chunked,
        server_close,
        server_keep_alive,
        is_http_1_0,
    })
}

async fn exchange_http(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    req_bytes: &[u8],
    keep_alive: bool,
) -> Result<(Vec<u8>, bool), ExchangeErr> {
    if let Err(e) = stream.write_all(req_bytes).await {
        return if is_stale_io_err(&e) {
            Err(ExchangeErr::Stale(HonkError::Io(e)))
        } else {
            Err(ExchangeErr::Fatal(HonkError::Io(e)))
        };
    }

    let mut search_from = 0usize;
    let mut tmp = [0u8; 8192];
    let hdr_end = loop {
        if let Some(rel) = buf[search_from..].windows(4).position(|w| w == b"\r\n\r\n") {
            let end = search_from + rel;
            if end > MAX_HTTP_HEADER_BYTES {
                return Err(ExchangeErr::Fatal(HonkError::Malformed(
                    "response headers exceed 64KB limit".into(),
                )));
            }
            break end;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            return Err(ExchangeErr::Fatal(HonkError::Malformed(
                "response headers exceed 64KB limit".into(),
            )));
        }
        search_from = buf.len().saturating_sub(3);
        match stream.read(&mut tmp).await {
            Ok(0) => {
                if buf.is_empty() {
                    return Err(ExchangeErr::Stale(HonkError::Malformed(
                        "connection closed before response headers".into(),
                    )));
                }
                return Err(ExchangeErr::Fatal(HonkError::Malformed(
                    "missing header terminator".into(),
                )));
            }
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(e) => {
                if buf.is_empty() && is_stale_io_err(&e) {
                    return Err(ExchangeErr::Stale(HonkError::Io(e)));
                }
                return Err(ExchangeErr::Fatal(HonkError::Io(e)));
            }
        }
    };

    let hdrs = parse_response_headers(&buf[..hdr_end]).map_err(ExchangeErr::Fatal)?;
    if buf.len() == hdr_end + 4 {
        buf.clear();
    } else {
        buf.drain(..hdr_end + 4);
    }

    if !(200..300).contains(&hdrs.status_code) {
        return Err(ExchangeErr::Fatal(HonkError::HttpStatus(hdrs.status_code)));
    }

    let conn_allows_reuse =
        keep_alive && !hdrs.server_close && (!hdrs.is_http_1_0 || hdrs.server_keep_alive);

    if hdrs.is_chunked {
        let body = read_chunked_body(stream, buf)
            .await
            .map_err(ExchangeErr::Fatal)?;
        let reusable = conn_allows_reuse && hdrs.content_length.is_none();
        Ok((body, reusable))
    } else if let Some(len) = hdrs.content_length {
        if len > MAX_HTTP_BODY_BYTES {
            return Err(ExchangeErr::Fatal(HonkError::Malformed(
                "response exceeds 4MB limit".into(),
            )));
        }
        let mut out = Vec::with_capacity(len.min(64 * 1024));
        read_n_into(stream, buf, &mut out, len, "truncated Content-Length body")
            .await
            .map_err(ExchangeErr::Fatal)?;
        Ok((out, conn_allows_reuse))
    } else if hdrs.status_code == 204 {
        Ok((Vec::new(), conn_allows_reuse))
    } else {
        if buf.len() > MAX_HTTP_BODY_BYTES {
            return Err(ExchangeErr::Fatal(HonkError::Malformed(
                "response exceeds 4MB limit".into(),
            )));
        }
        let mut out = std::mem::take(buf);
        loop {
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|e| ExchangeErr::Fatal(HonkError::Io(e)))?;
            if n == 0 {
                break;
            }
            if out.len().saturating_add(n) > MAX_HTTP_BODY_BYTES {
                return Err(ExchangeErr::Fatal(HonkError::Malformed(
                    "response exceeds 4MB limit".into(),
                )));
            }
            out.extend_from_slice(&tmp[..n]);
        }
        Ok((out, false))
    }
}

async fn read_line_crlf(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    max_line_len: usize,
) -> Result<Vec<u8>, HonkError> {
    let mut search_from = 0usize;
    let mut tmp = [0u8; 4096];
    loop {
        if let Some(rel) = buf[search_from..].windows(2).position(|w| w == b"\r\n") {
            let line_end = search_from + rel;
            if line_end > max_line_len {
                return Err(HonkError::Malformed("chunk line exceeds limit".into()));
            }
            let line = buf[..line_end].to_vec();
            if buf.len() == line_end + 2 {
                buf.clear();
            } else {
                buf.drain(..line_end + 2);
            }
            return Ok(line);
        }
        if buf.len() > max_line_len + 2 {
            return Err(HonkError::Malformed("chunk line exceeds limit".into()));
        }
        search_from = buf.len().saturating_sub(1);
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Err(HonkError::Malformed("missing chunk size CRLF".into()));
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

async fn read_n_into(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    out: &mut Vec<u8>,
    len: usize,
    eof_msg: &'static str,
) -> Result<(), HonkError> {
    let mut remaining = len;
    if !buf.is_empty() && remaining > 0 {
        let take = buf.len().min(remaining);
        out.extend_from_slice(&buf[..take]);
        if take == buf.len() {
            buf.clear();
        } else {
            buf.drain(..take);
        }
        remaining -= take;
    }
    let mut tmp = [0u8; 8192];
    while remaining > 0 {
        let want = remaining.min(tmp.len());
        let n = stream.read(&mut tmp[..want]).await?;
        if n == 0 {
            return Err(HonkError::Malformed(eof_msg.into()));
        }
        out.extend_from_slice(&tmp[..n]);
        remaining -= n;
    }
    Ok(())
}

async fn read_exact_buffered(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    dst: &mut [u8],
) -> Result<(), HonkError> {
    let take = buf.len().min(dst.len());
    if take > 0 {
        dst[..take].copy_from_slice(&buf[..take]);
        if take == buf.len() {
            buf.clear();
        } else {
            buf.drain(..take);
        }
    }
    if take < dst.len() {
        stream.read_exact(&mut dst[take..]).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::UnexpectedEof {
                HonkError::Malformed("truncated chunk payload".into())
            } else {
                HonkError::Io(e)
            }
        })?;
    }
    Ok(())
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
) -> Result<Vec<u8>, HonkError> {
    let mut out = Vec::new();
    loop {
        let line_bytes = read_line_crlf(stream, buf, MAX_CHUNK_LINE_BYTES).await?;
        let size_line = std::str::from_utf8(&line_bytes)
            .map_err(|_| HonkError::Malformed("non-utf8 chunk size".into()))?;
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_part, 16)
            .map_err(|_| HonkError::Malformed(format!("bad chunk size: {hex_part}")))?;

        if chunk_len == 0 {
            let mut trailer_bytes = 0usize;
            loop {
                let trailer = read_line_crlf(stream, buf, MAX_CHUNK_LINE_BYTES).await?;
                if trailer.is_empty() {
                    break;
                }
                trailer_bytes = trailer_bytes.saturating_add(trailer.len() + 2);
                if trailer_bytes > MAX_TRAILER_BYTES {
                    return Err(HonkError::Malformed("chunked trailers exceed limit".into()));
                }
            }
            break;
        }

        if out.len().saturating_add(chunk_len) > MAX_HTTP_BODY_BYTES {
            return Err(HonkError::Malformed("chunked body exceeds 4MB".into()));
        }

        read_n_into(stream, buf, &mut out, chunk_len, "truncated chunk payload").await?;

        let mut crlf = [0u8; 2];
        read_exact_buffered(stream, buf, &mut crlf).await?;
        if crlf != *b"\r\n" {
            return Err(HonkError::Malformed("missing chunk trailing CRLF".into()));
        }
    }
    Ok(out)
}

/// Parse an HTTP/1.x response buffer into its decoded body bytes.
pub fn parse_http_response(raw: &[u8]) -> Result<Vec<u8>, HonkError> {
    let Some(hdr_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err(HonkError::Malformed("missing header terminator".into()));
    };
    let hdr_bytes = &raw[..hdr_end];
    let body_raw = &raw[hdr_end + 4..];

    let hdrs = parse_response_headers(hdr_bytes)?;
    if !(200..300).contains(&hdrs.status_code) {
        return Err(HonkError::HttpStatus(hdrs.status_code));
    }

    if hdrs.is_chunked {
        decode_chunked(body_raw)
    } else if let Some(len) = hdrs.content_length {
        if len > MAX_HTTP_BODY_BYTES {
            return Err(HonkError::Malformed("response exceeds 4MB limit".into()));
        }
        if body_raw.len() < len {
            return Err(HonkError::Malformed("truncated Content-Length body".into()));
        }
        Ok(body_raw[..len].to_vec())
    } else {
        if body_raw.len() > MAX_HTTP_BODY_BYTES {
            return Err(HonkError::Malformed("response exceeds 4MB limit".into()));
        }
        Ok(body_raw.to_vec())
    }
}

/// Decode HTTP/1.1 `Transfer-Encoding: chunked` body.
pub fn decode_chunked(mut data: &[u8]) -> Result<Vec<u8>, HonkError> {
    let mut out = Vec::new();
    loop {
        let Some(crlf) = data.windows(2).position(|w| w == b"\r\n") else {
            return Err(HonkError::Malformed("missing chunk size CRLF".into()));
        };
        let size_line = std::str::from_utf8(&data[..crlf])
            .map_err(|_| HonkError::Malformed("non-utf8 chunk size".into()))?;
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_part, 16)
            .map_err(|_| HonkError::Malformed(format!("bad chunk size: {hex_part}")))?;
        data = &data[crlf + 2..];
        if chunk_len == 0 {
            break;
        }
        if data.len() < chunk_len + 2 {
            return Err(HonkError::Malformed("truncated chunk payload".into()));
        }
        if out.len() + chunk_len > MAX_HTTP_BODY_BYTES {
            return Err(HonkError::Malformed("chunked body exceeds 4MB".into()));
        }
        out.extend_from_slice(&data[..chunk_len]);
        if &data[chunk_len..chunk_len + 2] != b"\r\n" {
            return Err(HonkError::Malformed("missing chunk trailing CRLF".into()));
        }
        data = &data[chunk_len + 2..];
    }
    Ok(out)
}

// ---------- Lean Typed Honk / Clash Response Structs (Zero Value DOM) ----------

#[derive(Default, Deserialize)]
struct HonkNodeHealthRaw {
    #[serde(default, deserialize_with = "de_opt_f64")]
    moving_avg_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    avg10_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    latency_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_string")]
    state: Option<String>,
}

#[derive(Default, Deserialize)]
struct HonkNodeRaw {
    #[serde(default, deserialize_with = "de_id_or_empty")]
    id: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    protocol: Option<String>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    health: Vec<MaybeObj<HonkNodeHealthRaw>>,
}

#[derive(Default, Deserialize)]
struct HonkNodesResp {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    nodes: Vec<MaybeObj<HonkNodeRaw>>,
}

#[derive(Default, Deserialize)]
struct HonkGroupSelectionRaw {
    #[serde(default, deserialize_with = "de_opt_id")]
    tcp_member_id: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    udp_member_id: Option<String>,
}

#[derive(Default, Deserialize)]
struct HonkGroupRaw {
    #[serde(default, deserialize_with = "de_id_or_empty")]
    id: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    name: String,
    #[serde(default)]
    selection: MaybeObj<HonkGroupSelectionRaw>,
}

struct GroupVec(Vec<MaybeObj<HonkGroupRaw>>);

impl<'de> Deserialize<'de> for GroupVec {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de_vec_or_empty(de).map(Self)
    }
}

/// Supports both `{ "groups": [...] }` and bare `[...]` from `/api/v1/groups`.
struct HonkGroupsResp(Vec<HonkGroupRaw>);

struct HonkGroupsRespVisitor;

impl<'de> Visitor<'de> for HonkGroupsRespVisitor {
    type Value = HonkGroupsResp;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a Honk groups object or array")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut out = Vec::new();
        while let Some(item) = seq.next_element::<MaybeObj<HonkGroupRaw>>()? {
            if let Some(g) = item.0 {
                out.push(g);
            }
        }
        Ok(HonkGroupsResp(out))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = Vec::new();
        while let Some(key) = map.next_key::<String>()? {
            if key == "groups" {
                let parsed: GroupVec = map.next_value()?;
                out = parsed.0.into_iter().filter_map(|m| m.0).collect();
            } else {
                let _: IgnoredAny = map.next_value()?;
            }
        }
        Ok(HonkGroupsResp(out))
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(HonkGroupsResp(Vec::new()))
    }
    fn visit_some<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Deserialize<'de> for HonkGroupsResp {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(HonkGroupsRespVisitor)
    }
}

#[derive(Default, Deserialize)]
struct HonkConnRaw {
    #[serde(default, deserialize_with = "de_id_or_empty")]
    id: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    src: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    dst: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    network: Option<String>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    outbound: String,
    #[serde(default, deserialize_with = "de_id_vec_or_empty")]
    chain: Vec<String>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    domain: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    rule: Option<String>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    upload_bytes: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    download_bytes: u64,
}

#[derive(Default, Deserialize)]
struct HonkConnsResp {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    tcp: Vec<MaybeObj<HonkConnRaw>>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    udp: Vec<MaybeObj<HonkConnRaw>>,
}

#[derive(Default, Deserialize)]
struct ClashMetadataRaw {
    #[serde(default, rename = "sourceIP", deserialize_with = "de_opt_string")]
    source_ip: Option<String>,
    #[serde(default, rename = "destinationIP", deserialize_with = "de_opt_string")]
    destination_ip: Option<String>,
    #[serde(
        default,
        rename = "remoteDestination",
        deserialize_with = "de_opt_string"
    )]
    remote_destination: Option<String>,
    #[serde(default, rename = "sourcePort", deserialize_with = "de_u16_lenient")]
    source_port: u16,
    #[serde(
        default,
        rename = "destinationPort",
        deserialize_with = "de_u16_lenient"
    )]
    destination_port: u16,
    #[serde(default, deserialize_with = "de_string_or_default")]
    host: String,
    #[serde(default, rename = "sniffHost", deserialize_with = "de_string_or_default")]
    sniff_host: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    network: Option<String>,
}

#[derive(Default, Deserialize)]
struct ClashConnRaw {
    #[serde(default, deserialize_with = "de_id_or_empty")]
    id: String,
    #[serde(default, deserialize_with = "de_str_vec_or_empty")]
    chains: Vec<String>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    rule: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    upload: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    download: u64,
    #[serde(default)]
    metadata: MaybeObj<ClashMetadataRaw>,
}

#[derive(Default, Deserialize)]
struct ClashConnsResp {
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    connections: Vec<MaybeObj<ClashConnRaw>>,
}

// ---------- Internal Parsing Helpers ----------

struct ClashMeta {
    leaf: String,
    group: String,
    host: String,
    rule: String,
}

fn build_clash_4tuple_map(doc: Option<ClashConnsResp>) -> HashMap<String, ClashMeta> {
    let mut map = HashMap::new();
    let Some(resp) = doc else {
        return map;
    };
    for c in resp.connections.into_iter().filter_map(|m| m.0) {
        let Some(m) = c.metadata.0 else { continue };
        let Some(sip) = m.source_ip else {
            continue;
        };
        let Some(dip) = m.destination_ip else {
            continue;
        };
        let sp = m.source_port;
        let dp = m.destination_port;
        let host = if !m.host.is_empty() {
            m.host
        } else {
            m.sniff_host
        };
        let leaf = c.chains.first().cloned().unwrap_or_default();
        let group = c.chains.last().cloned().unwrap_or_default();
        map.insert(
            format!("{sip}:{sp}|{dip}:{dp}"),
            ClashMeta {
                leaf,
                group,
                host,
                rule: c.rule,
            },
        );
    }
    map
}

fn resolve_honk_member(
    node_by_id: &HashMap<String, String>,
    group_by_id: &HashMap<String, &HonkGroupRaw>,
    id: &str,
    net: &str,
    depth: usize,
    visited: &mut HashSet<String>,
) -> String {
    if id.is_empty() || depth > 8 || !visited.insert(id.to_string()) {
        return String::new();
    }
    if let Some(name) = node_by_id.get(id) {
        return name.clone();
    }
    if let Some(sel) = group_by_id.get(id).and_then(|g| g.selection.0.as_ref()) {
        let next_id = if net == "udp" {
            sel.udp_member_id
                .as_deref()
                .or(sel.tcp_member_id.as_deref())
        } else {
            sel.tcp_member_id
                .as_deref()
                .or(sel.udp_member_id.as_deref())
        };
        if let Some(nid) = next_id {
            if !nid.is_empty() {
                return resolve_honk_member(
                    node_by_id,
                    group_by_id,
                    nid,
                    net,
                    depth + 1,
                    visited,
                );
            }
        }
    }
    String::new()
}

fn parse_honk_health(n: &HonkNodeRaw) -> (Option<f64>, Option<String>) {
    let Some(h1) = n.health.first().and_then(|m| m.0.as_ref()) else {
        return (None, None);
    };
    let raw_ms = h1
        .moving_avg_ms
        .or(h1.avg10_ms)
        .or(h1.latency_ms)
        .filter(|ms| ms.is_finite() && *ms > 0.0)
        .map(|ms| (ms * 10.0).round() / 10.0);
    let state = h1
        .state
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    (raw_ms, state)
}

fn is_builtin_node(name: &str, proto: &str) -> bool {
    let nl = name.to_ascii_lowercase();
    let pl = proto.to_ascii_lowercase();
    nl == "block" || nl == "direct" || pl == "block" || pl == "direct"
}

fn check_is_direct(outbound: &str, node: &str) -> bool {
    let obl = outbound.to_ascii_lowercase();
    let ndl = node.to_ascii_lowercase();
    let non_proxy = |s: &str| {
        matches!(
            s,
            "direct"
                | "autodirect"
                | "reject"
                | "reject-drop"
                | "block"
                | "pass"
                | "dns"
                | "dns-out"
                | "compatible"
        )
    };
    non_proxy(&obl)
        || non_proxy(&ndl)
        || (obl == "d1rect" && (ndl.is_empty() || non_proxy(&ndl)))
}

pub(crate) fn check_is_final(outbound: &str, rule: &str) -> bool {
    let rl = rule.trim().to_ascii_lowercase();
    outbound.to_ascii_lowercase().contains("final")
        || rl == "match"
        || rl == "final"
        || rl == "default"
        || rl.starts_with("final(")
}

fn clash_target_addr(info: &ProxyEngineInfo) -> &str {
    if !info.clash_addr.is_empty() {
        info.clash_addr.as_str()
    } else {
        info.api_addr.as_str()
    }
}

fn is_clash_skip_type(ptype: &str) -> bool {
    matches!(
        ptype.to_ascii_lowercase().as_str(),
        "selector"
            | "urltest"
            | "fallback"
            | "loadbalance"
            | "relay"
            | "direct"
            | "reject"
            | "rejectdrop"
            | "compatible"
            | "pass"
            | "passrule"
            | "block"
    )
}

fn is_clash_group_type(ptype: &str) -> bool {
    matches!(
        ptype.to_ascii_lowercase().as_str(),
        "selector" | "urltest" | "fallback" | "loadbalance" | "relay"
    )
}

fn is_clash_builtin_name(name: &str) -> bool {
    matches!(
        name.to_ascii_uppercase().as_str(),
        "" | "BLOCK" | "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS" | "PASS-RULE" | "COMPATIBLE"
    )
}

fn resolve_clash_now(
    proxies: &serde_json::Map<String, Value>,
    name: &str,
    depth: usize,
    seen: &mut HashSet<String>,
) -> String {
    if name.is_empty() || depth > 8 || !seen.insert(name.to_string()) {
        return String::new();
    }
    if let Some(next) = proxies
        .get(name)
        .and_then(Value::as_object)
        .and_then(|p| p.get("now"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let leaf = resolve_clash_now(proxies, next, depth + 1, seen);
        return if leaf.is_empty() {
            next.to_string()
        } else {
            leaf
        };
    }
    name.to_string()
}

fn inspect_engine_file_meta(path: &Path) -> (Option<(u64, u32, u64)>, bool) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (None, false);
    };
    let Ok(mtime) = meta.modified() else {
        return (None, false);
    };
    let dur = mtime.duration_since(UNIX_EPOCH).unwrap_or_default();
    let sig = Some((dur.as_secs(), dur.subsec_nanos(), meta.len()));
    let fresh = SystemTime::now()
        .duration_since(mtime)
        .map(|age| age <= ENGINE_FILE_MAX_AGE)
        .unwrap_or(false);
    (sig, fresh)
}

fn is_loopback_addr(addr: &str) -> bool {
    let trimmed = addr.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return false;
    }
    let host = if let Some(rest) = trimmed.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        trimmed.split(':').next().unwrap_or("")
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

fn tcp_port_listening_local(port: u16) -> Option<bool> {
    const LOCAL_HEX: &[&str] = &[
        "0100007F",
        "7F000001",
        "00000000",
        "0000000000000000FFFF00000100007F",
        "00000000000000000000000000000000",
        "00000000000000000000000000000001",
    ];
    let want_port = format!("{port:04X}");
    let mut read_any = false;
    for path in ["/proc/net/tcp", "/proc/net/tcp6"] {
        let Some(raw) = read_string_bounded(Path::new(path), 512 * 1024) else {
            continue;
        };
        read_any = true;
        for line in raw.lines().skip(1) {
            let mut cols = line.split_whitespace();
            let _slot = cols.next();
            let Some(local_addr) = cols.next() else {
                continue;
            };
            let _rem = cols.next();
            let Some(state) = cols.next() else {
                continue;
            };
            if state != "0A" {
                continue;
            }
            if let Some((hex_ip, hex_port)) = local_addr.split_once(':') {
                if hex_port.eq_ignore_ascii_case(&want_port)
                    && LOCAL_HEX.iter().any(|h| hex_ip.eq_ignore_ascii_case(h))
                {
                    return Some(true);
                }
            }
        }
    }
    if read_any {
        Some(false)
    } else {
        None
    }
}

pub(crate) fn classify_clash_version(version_json: Option<&Value>) -> (&'static str, &'static str) {
    if let Some(v) = version_json {
        if v.get("meta").and_then(Value::as_bool) == Some(true) {
            return ("mihomo", "Mihomo");
        }
        if let Some(ver) = v.get("version").and_then(Value::as_str) {
            let vl = ver.to_ascii_lowercase();
            if vl.contains("mihomo") || vl.contains("meta") {
                return ("mihomo", "Mihomo");
            }
            if vl.contains("sing-box") {
                return ("singbox", "sing-box");
            }
        }
    }
    ("mihomo", "Mihomo")
}

pub(crate) fn parse_yaml_scalar(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    if let Some(rest) = s.strip_prefix('\'') {
        let mut out = String::new();
        let mut chars = rest.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                } else {
                    break;
                }
            } else {
                out.push(c);
            }
        }
        return out.trim().to_string();
    }
    if let Some(rest) = s.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(esc) = chars.next() {
                    out.push(esc);
                }
            } else if c == '"' {
                break;
            } else {
                out.push(c);
            }
        }
        return out.trim().to_string();
    }
    // Unquoted scalar: strip `#` comment when at start or preceded by whitespace.
    let bytes = s.as_bytes();
    let mut end = bytes.len();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'#' && (i == 0 || bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
            end = i;
            break;
        }
    }
    s[..end].trim().to_string()
}

/// Extract `(external-controller, secret)` from a top-level Mihomo/Clash YAML config.
pub(crate) fn extract_yaml_clash_api(raw: &str) -> Option<(String, String)> {
    let mut ctrl = String::new();
    let mut secret = String::new();
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty()
            || line.starts_with('#')
            || line.starts_with(' ')
            || line.starts_with('\t')
        {
            continue;
        }
        if let Some(rest) = line.strip_prefix("external-controller:") {
            let val = parse_yaml_scalar(rest);
            let norm = normalize_host_port(&val);
            if !norm.is_empty() {
                ctrl = norm;
            }
        } else if let Some(rest) = line.strip_prefix("secret:") {
            secret = parse_yaml_scalar(rest);
        }
    }
    if ctrl.is_empty() {
        None
    } else {
        Some((ctrl, secret))
    }
}

/// Extract `(external_controller, secret)` from a sing-box JSON config
/// (`experimental.clash_api.{external_controller, secret}`).
pub(crate) fn extract_singbox_clash_api(raw: &str) -> Option<(String, String)> {
    let doc: Value = serde_json::from_str(raw).ok()?;
    let ca = doc.get("experimental")?.get("clash_api")?.as_object()?;
    let ctrl_raw = ca.get("external_controller")?.as_str()?;
    let ctrl = normalize_host_port(ctrl_raw);
    if ctrl.is_empty() {
        return None;
    }
    let secret = ca
        .get("secret")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    Some((ctrl, secret))
}

/// Extract the path/value argument following a short/long CLI flag such as `-f`, `-d`, `-c`
/// from a space-separated `/proc/<pid>/cmdline`.
pub(crate) fn extract_cmdline_flag_value(cmdline: &str, flag: &str) -> Option<String> {
    let mut tokens = cmdline.split_whitespace();
    let eq_prefix = format!("{flag}=");
    while let Some(tok) = tokens.next() {
        if tok == flag {
            if let Some(next) = tokens.next() {
                if !next.is_empty() && !next.starts_with('-') {
                    return Some(next.to_string());
                }
            }
        } else if let Some(rest) = tok.strip_prefix(&eq_prefix) {
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
        }
    }
    None
}

fn push_unique_path(out: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, p: PathBuf) {
    if !p.as_os_str().is_empty() && seen.insert(p.clone()) {
        out.push(p);
    }
}

fn push_singbox_config_dir(out: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, dir: &Path) {
    push_unique_path(out, seen, dir.join("config.json"));
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut extras: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
            })
            .collect();
        extras.sort();
        for p in extras {
            push_unique_path(out, seen, p);
        }
    }
}

pub(crate) fn is_non_wghome_singbox_proc(p: &ProcEntry) -> bool {
    proc_matches_name(p, "sing-box") && !p.cmdline.to_ascii_lowercase().contains("wg-home")
}

/// Extract sing-box config file paths from a single process cmdline.
/// Skips `wg-home` WireGuard sing-box processes (case-insensitive) and parses both
/// `-c`/`--config` files and `-C`/`--config-directory` directories (`<dir>/config.json`
/// first, then sorted `*.json` files inside `<dir>`).
pub(crate) fn extract_singbox_config_paths_from_cmdline(cmdline: &str) -> Vec<PathBuf> {
    if cmdline.to_ascii_lowercase().contains("wg-home") {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut tokens = cmdline.split_whitespace();
    while let Some(tok) = tokens.next() {
        if tok == "-c" || tok == "--config" {
            if let Some(next) = tokens.next() {
                if !next.is_empty() && !next.starts_with('-') {
                    push_unique_path(&mut out, &mut seen, PathBuf::from(next));
                }
            }
        } else if let Some(rest) = tok
            .strip_prefix("-c=")
            .or_else(|| tok.strip_prefix("--config="))
        {
            if !rest.is_empty() {
                push_unique_path(&mut out, &mut seen, PathBuf::from(rest));
            }
        } else if tok == "-C" || tok == "--config-directory" {
            if let Some(next) = tokens.next() {
                if !next.is_empty() && !next.starts_with('-') {
                    push_singbox_config_dir(&mut out, &mut seen, Path::new(next));
                }
            }
        } else if let Some(rest) = tok
            .strip_prefix("-C=")
            .or_else(|| tok.strip_prefix("--config-directory="))
        {
            if !rest.is_empty() {
                push_singbox_config_dir(&mut out, &mut seen, Path::new(rest));
            }
        }
    }
    out
}

/// Extract sing-box config file paths from running non-`wg-home` `sing-box` processes.
pub(crate) fn extract_singbox_config_paths_from_procs(procs: &[ProcEntry]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for p in procs {
        if !is_non_wghome_singbox_proc(p) {
            continue;
        }
        for path in extract_singbox_config_paths_from_cmdline(&p.cmdline) {
            push_unique_path(&mut out, &mut seen, path);
        }
    }
    out
}

/// Return ordered sing-box config candidates:
/// running non-`wg-home` `sing-box` cmdline configs -> `/etc/sing-box/config.json`
/// -> `/var/run/homeproxy/sing-box-c.json` -> `/var/run/sing-box/config.json`.
pub(crate) fn singbox_config_candidates(procs: &[ProcEntry]) -> Vec<PathBuf> {
    let mut out = extract_singbox_config_paths_from_procs(procs);
    let mut seen: HashSet<PathBuf> = out.iter().cloned().collect();
    for default_path in [
        "/etc/sing-box/config.json",
        "/var/run/homeproxy/sing-box-c.json",
        "/var/run/sing-box/config.json",
    ] {
        push_unique_path(&mut out, &mut seen, PathBuf::from(default_path));
    }
    out
}

fn read_uci_any_option(config_path: &Path, option_name: &str) -> Option<String> {
    let raw = read_string_bounded(config_path, 128 * 1024)?;
    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("option ") {
            let mut parts = rest.splitn(2, char::is_whitespace);
            let key = parts
                .next()
                .map(|s| s.trim_matches(|c| c == '\'' || c == '"'))
                .unwrap_or("");
            if key == option_name {
                let val = parts
                    .next()
                    .map(|v| v.trim().trim_matches(|c| c == '\'' || c == '"'))
                    .unwrap_or("");
                return Some(val.to_string());
            }
        }
    }
    None
}

fn parse_valid_port(raw: Option<&str>) -> Option<u16> {
    raw.and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|&p| p >= 1)
}

fn scan_dir_yaml_clash_api(dir: &Path) -> Option<(String, String)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return None;
    };
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml"))
        })
        .collect();
    paths.sort();
    for p in paths.into_iter().take(8) {
        if let Some(raw) = read_string_bounded(&p, 256 * 1024) {
            if let Some(found) = extract_yaml_clash_api(&raw) {
                return Some(found);
            }
        }
    }
    None
}

struct EngineCandidate {
    engine: &'static str,
    label: &'static str,
    addr: String,
    secret: String,
    fallback_classify: bool,
}

fn push_unique_candidate(
    out: &mut Vec<EngineCandidate>,
    seen: &mut HashSet<(String, String, String)>,
    engine: &'static str,
    label: &'static str,
    addr: String,
    secret: String,
    fallback_classify: bool,
) {
    let norm = normalize_host_port(&addr);
    if norm.is_empty() || !is_loopback_addr(&norm) {
        return;
    }
    if seen.insert((engine.to_string(), norm.clone(), secret.clone())) {
        out.push(EngineCandidate {
            engine,
            label,
            addr: norm,
            secret,
            fallback_classify,
        });
    }
}

fn is_clash_proxy_binary(p: &ProcEntry) -> bool {
    const PROXY_BINS: &[&str] = &["clash", "clash-meta", "clash_meta", "mihomo", "openclash"];
    let comm = p.comm.trim();
    if !comm.is_empty() && PROXY_BINS.iter().any(|b| comm.eq_ignore_ascii_case(b)) {
        return true;
    }
    if let Some(arg0) = p.cmdline.split_whitespace().next() {
        let base = arg0.rsplit('/').next().unwrap_or(arg0);
        if PROXY_BINS.iter().any(|b| base.eq_ignore_ascii_case(b)) {
            return true;
        }
    }
    false
}

fn is_openclash_proc(p: &ProcEntry) -> bool {
    is_clash_proxy_binary(p)
        && (p.comm.trim().eq_ignore_ascii_case("openclash")
            || p.cmdline.to_ascii_lowercase().contains("openclash"))
}

fn is_nikki_proc(p: &ProcEntry) -> bool {
    if !is_clash_proxy_binary(p) {
        return false;
    }
    let cl = p.cmdline.to_ascii_lowercase();
    cl.contains("nikki") || cl.contains("/etc/nikki")
}

fn collect_non_honk_candidates(procs: &[ProcEntry]) -> Vec<EngineCandidate> {
    let mut out = Vec::new();
    let mut seen: HashSet<(String, String, String)> = HashSet::new();

    // 1. OpenClash
    let oc_uci = Path::new("/etc/config/openclash");
    let oc_enable = read_uci_option(oc_uci, "config", "enable")
        .or_else(|| read_uci_any_option(oc_uci, "enable"));
    let oc_port = parse_valid_port(
        read_uci_option(oc_uci, "config", "cn_port")
            .or_else(|| read_uci_any_option(oc_uci, "cn_port"))
            .as_deref(),
    );
    let oc_secret = read_uci_option(oc_uci, "config", "dashboard_password")
        .or_else(|| read_uci_any_option(oc_uci, "dashboard_password"))
        .unwrap_or_default();
    let oc_proc = procs.iter().any(is_openclash_proc);
    let oc_init = Path::new("/etc/init.d/openclash").exists();
    if oc_proc || (oc_enable.as_deref() == Some("1") && oc_init) || (oc_init && oc_port.is_some()) {
        let mut addr = oc_port
            .map(|p| format!("127.0.0.1:{p}"))
            .unwrap_or_default();
        let mut sec = oc_secret;
        if addr.is_empty() {
            if let Some((y_addr, y_sec)) = scan_dir_yaml_clash_api(Path::new("/etc/openclash/config"))
            {
                addr = y_addr;
                if sec.is_empty() {
                    sec = y_sec;
                }
            }
        }
        if addr.is_empty() {
            addr = DEFAULT_CLASH_ADDR.to_string();
        }
        push_unique_candidate(&mut out, &mut seen, "openclash", "OpenClash", addr, sec, false);
    }

    // 2. Nikki (Mihomo)
    let nikki_proc = procs.iter().any(is_nikki_proc);
    let nikki_init = Path::new("/etc/init.d/nikki").exists();
    let nikki_cfg_path = Path::new("/etc/nikki/run/config.yaml");
    let nikki_uci = Path::new("/etc/config/nikki");
    if nikki_proc || nikki_init || nikki_cfg_path.exists() || nikki_uci.exists() {
        let mut addr = String::new();
        let mut sec = String::new();
        if let Some(raw) = read_string_bounded(nikki_cfg_path, 256 * 1024) {
            if let Some((y_addr, y_sec)) = extract_yaml_clash_api(&raw) {
                addr = y_addr;
                sec = y_sec;
            }
        }
        if addr.is_empty() && nikki_uci.exists() {
            if let Some(listen) = read_uci_any_option(nikki_uci, "api_listen") {
                let norm = normalize_host_port(&listen);
                if !norm.is_empty() {
                    addr = norm;
                }
            }
            if addr.is_empty() {
                if let Some(p) = parse_valid_port(
                    read_uci_any_option(nikki_uci, "api_port").as_deref(),
                ) {
                    addr = format!("127.0.0.1:{p}");
                }
            }
            if sec.is_empty() {
                if let Some(s) = read_uci_any_option(nikki_uci, "api_secret") {
                    sec = s;
                }
            }
        }
        if addr.is_empty() {
            addr = DEFAULT_CLASH_ADDR.to_string();
        }
        push_unique_candidate(&mut out, &mut seen, "mihomo", "Nikki", addr, sec, false);
    }

    // 3. Standalone Mihomo
    let mihomo_procs: Vec<&ProcEntry> = procs
        .iter()
        .filter(|p| {
            if !proc_matches_name(p, "mihomo") {
                return false;
            }
            let cl = p.cmdline.to_ascii_lowercase();
            !cl.contains("openclash") && !cl.contains("nikki")
        })
        .collect();
    let mihomo_installed =
        Path::new("/usr/bin/mihomo").exists() || Path::new("/etc/init.d/mihomo").exists();
    if !mihomo_procs.is_empty() || mihomo_installed {
        let mut yaml_paths: Vec<PathBuf> = Vec::new();
        for p in &mihomo_procs {
            if let Some(f) = extract_cmdline_flag_value(&p.cmdline, "-f") {
                yaml_paths.push(PathBuf::from(f));
            }
            if let Some(d) = extract_cmdline_flag_value(&p.cmdline, "-d") {
                yaml_paths.push(PathBuf::from(&d).join("config.yaml"));
                yaml_paths.push(PathBuf::from(d).join("config.yml"));
            }
        }
        yaml_paths.push(PathBuf::from("/etc/mihomo/config.yaml"));
        yaml_paths.push(PathBuf::from("/etc/mihomo/config.yml"));
        yaml_paths.push(PathBuf::from("/var/run/mihomo/config.yaml"));

        let mut found = None;
        for yp in yaml_paths {
            if let Some(raw) = read_string_bounded(&yp, 256 * 1024) {
                if let Some(pair) = extract_yaml_clash_api(&raw) {
                    found = Some(pair);
                    break;
                }
            }
        }
        let (addr, sec) = found.unwrap_or_else(|| (DEFAULT_CLASH_ADDR.to_string(), String::new()));
        push_unique_candidate(&mut out, &mut seen, "mihomo", "Mihomo", addr, sec, false);
    }

    // 4. sing-box / HomeProxy (exclude wg-home WireGuard sing-box instance)
    let sb_procs: Vec<&ProcEntry> = procs
        .iter()
        .filter(|p| is_non_wghome_singbox_proc(p))
        .collect();
    let hp_uci = Path::new("/etc/config/homeproxy");
    let hp_port = parse_valid_port(
        read_uci_option(hp_uci, "infra", "clash_api_port")
            .or_else(|| read_uci_any_option(hp_uci, "clash_api_port"))
            .as_deref(),
    );
    let hp_secret = read_uci_option(hp_uci, "infra", "clash_api_secret")
        .or_else(|| read_uci_any_option(hp_uci, "clash_api_secret"))
        .unwrap_or_default();

    let sb_cfg_paths = singbox_config_candidates(procs);

    let mut sb_found = None;
    for cp in sb_cfg_paths {
        if let Some(raw) = read_string_bounded(&cp, 512 * 1024) {
            if let Some(pair) = extract_singbox_clash_api(&raw) {
                sb_found = Some(pair);
                break;
            }
        }
    }
    if let Some((addr, sec)) = sb_found {
        push_unique_candidate(&mut out, &mut seen, "singbox", "sing-box", addr, sec, false);
    } else if let Some(port) = hp_port {
        push_unique_candidate(
            &mut out,
            &mut seen,
            "singbox",
            "sing-box",
            format!("127.0.0.1:{port}"),
            hp_secret,
            false,
        );
    } else if !sb_procs.is_empty() {
        push_unique_candidate(
            &mut out,
            &mut seen,
            "singbox",
            "sing-box",
            DEFAULT_CLASH_ADDR.to_string(),
            String::new(),
            false,
        );
    }

    // 5. Direct Clash API fallback on 127.0.0.1:9090 with empty secret (classified via /version).
    push_unique_candidate(
        &mut out,
        &mut seen,
        "fallback",
        "Mihomo",
        DEFAULT_CLASH_ADDR.to_string(),
        String::new(),
        true,
    );

    out
}

fn split_host_port(hp: &str) -> (String, u16) {
    let s = hp.trim();
    if let Some(rest) = s.strip_prefix('[') {
        if let Some((ip, tail)) = rest.split_once(']') {
            let port = tail
                .strip_prefix(':')
                .and_then(|p| p.parse().ok())
                .unwrap_or(0);
            return (ip.to_string(), port);
        }
    }
    if let Some((ip, p)) = s.rsplit_once(':') {
        if let Ok(port) = p.parse::<u16>() {
            return (ip.to_string(), port);
        }
    }
    (s.to_string(), 0)
}

pub(crate) fn normalize_host_port(url: &str) -> String {
    let mut s = url.trim();
    if let Some(rest) = s.strip_prefix("http://") {
        s = rest;
    } else if let Some(rest) = s.strip_prefix("https://") {
        s = rest;
    }
    s = s.trim_end_matches('/');
    if s.is_empty() || s.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return String::new();
    }
    if let Some(rest) = s.strip_prefix(':') {
        return format!("127.0.0.1:{rest}");
    }
    if let Some(rest) = s.strip_prefix("0.0.0.0:") {
        return format!("127.0.0.1:{rest}");
    }
    if let Some(rest) = s.strip_prefix("[::]:") {
        return format!("127.0.0.1:{rest}");
    }
    if let Some(rest) = s.strip_prefix("localhost:") {
        return format!("127.0.0.1:{rest}");
    }
    s.to_string()
}

fn extract_dae_secret(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let t = line.trim();
        if let Some(pos) = t.find("secret:") {
            let rest = t[pos + 7..].trim();
            for quote in ['\'', '"'] {
                if let Some(inner) = rest.strip_prefix(quote) {
                    if let Some((val, _)) = inner.split_once(quote) {
                        if !val.is_empty() {
                            return Some(val.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tokio::net::TcpListener;
    use tokio::sync::oneshot;

    fn test_client() -> HonkClient {
        HonkClient::new(
            PathBuf::from("/nonexistent-state"),
            PathBuf::from("/nonexistent-tmp"),
            JsonFileCache::default(),
        )
    }

    async fn read_one_http_request(stream: &mut TcpStream, buf: &mut Vec<u8>) -> Option<String> {
        let mut tmp = [0u8; 1024];
        loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let req = String::from_utf8_lossy(&buf[..pos + 4]).into_owned();
                buf.drain(..pos + 4);
                return Some(req);
            }
            let n = stream.read(&mut tmp).await.ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&tmp[..n]);
        }
    }

    #[tokio::test]
    async fn keep_alive_reuses_single_connection_for_cl_and_chunked() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let accepted = Arc::new(AtomicUsize::new(0));
        let accepted_srv = Arc::clone(&accepted);

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            accepted_srv.fetch_add(1, Ordering::SeqCst);
            let mut req_buf = Vec::new();

            // Request 1: Content-Length
            let r1 = read_one_http_request(&mut sock, &mut req_buf)
                .await
                .unwrap();
            assert!(r1.starts_with("GET /r1 HTTP/1.1\r\n"));
            assert!(r1.to_ascii_lowercase().contains("connection: keep-alive"));
            assert!(r1.contains("Authorization: Bearer tok123\r\n"));
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{\"seq\":1}")
                .await
                .unwrap();

            // Request 2: Content-Length on the same TCP connection
            let r2 = read_one_http_request(&mut sock, &mut req_buf)
                .await
                .unwrap();
            assert!(r2.starts_with("GET /r2 HTTP/1.1\r\n"));
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{\"seq\":2}")
                .await
                .unwrap();

            // Request 3: Transfer-Encoding: chunked (with trailer) on the same TCP connection
            let r3 = read_one_http_request(&mut sock, &mut req_buf)
                .await
                .unwrap();
            assert!(r3.starts_with("GET /r3 HTTP/1.1\r\n"));
            sock.write_all(
                b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"seq\r\n4\r\n\":3}\r\n0\r\nX-End: 1\r\n\r\n",
            )
            .await
            .unwrap();
        });

        let client = test_client();
        let v1 = client.http_get_json(&addr, "/r1", "tok123").await.unwrap();
        let v2 = client.http_get_json(&addr, "/r2", "tok123").await.unwrap();
        let v3 = client.http_get_json(&addr, "/r3", "tok123").await.unwrap();

        assert_eq!(v1["seq"], 1);
        assert_eq!(v2["seq"], 2);
        assert_eq!(v3["seq"], 3);
        assert_eq!(accepted.load(Ordering::SeqCst), 1);

        let (idle, hits, reconnects) = client.pool_stats();
        assert_eq!(idle, 1);
        assert!(hits >= 2, "expected >= 2 pool hits, got {hits}");
        assert_eq!(reconnects, 0);

        client.clear_pool();
        assert_eq!(client.pool_stats().0, 0);

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn auto_single_reconnect_on_stale_pooled_eof() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let accepted = Arc::new(AtomicUsize::new(0));
        let accepted_srv = Arc::clone(&accepted);

        let (close_tx, close_rx) = oneshot::channel::<()>();
        let (closed_tx, closed_rx) = oneshot::channel::<()>();

        let srv = tokio::spawn(async move {
            // Connection #1: serve one response, then wait to close while idle in client pool.
            let (mut sock1, _) = listener.accept().await.unwrap();
            accepted_srv.fetch_add(1, Ordering::SeqCst);
            let mut req_buf = Vec::new();
            let _ = read_one_http_request(&mut sock1, &mut req_buf)
                .await
                .unwrap();
            sock1
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{\"conn\":1}")
                .await
                .unwrap();

            let _ = close_rx.await;
            let _ = sock1.shutdown().await;
            drop(sock1);
            let _ = closed_tx.send(());

            // Connection #2: handle the single transparent reconnect.
            let (mut sock2, _) = listener.accept().await.unwrap();
            accepted_srv.fetch_add(1, Ordering::SeqCst);
            req_buf.clear();
            let _ = read_one_http_request(&mut sock2, &mut req_buf)
                .await
                .unwrap();
            sock2
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{\"conn\":2}")
                .await
                .unwrap();
        });

        let client = test_client();
        let v1 = client.http_get_json(&addr, "/first", "").await.unwrap();
        assert_eq!(v1["conn"], 1);
        assert_eq!(client.pool_stats(), (1, 0, 0));

        // Server closes the idle pooled socket.
        let _ = close_tx.send(());
        let _ = closed_rx.await;
        tokio::time::sleep(Duration::from_millis(15)).await;

        // Second request pops stale socket -> hits EOF -> reconnects once -> succeeds.
        let v2 = client.http_get_json(&addr, "/second", "").await.unwrap();
        assert_eq!(v2["conn"], 2);
        assert_eq!(accepted.load(Ordering::SeqCst), 2);

        let (idle, _hits, reconnects) = client.pool_stats();
        assert_eq!(idle, 1);
        assert_eq!(reconnects, 1);

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn rejects_content_length_above_4mib_without_allocating() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req_buf = Vec::new();
            let _ = read_one_http_request(&mut sock, &mut req_buf)
                .await
                .unwrap();
            // Declare 5 MiB (> 4 MiB cap) without sending any body bytes.
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5242880\r\n\r\n")
                .await;
        });

        let client = test_client();
        let res = client
            .http_get_bytes(&addr, "/huge", "", HTTP_TIMEOUT)
            .await;
        assert!(
            matches!(res, Err(HonkError::Malformed(_))),
            "expected Malformed error for Content-Length > 4 MiB, got {res:?}"
        );
        assert_eq!(client.pool_stats().0, 0);

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn connection_close_and_eof_framing_are_not_pooled() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let srv = tokio::spawn(async move {
            // Conn 1: explicit Connection: close with Content-Length
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let _ = read_one_http_request(&mut s1, &mut buf).await.unwrap();
            s1.write_all(
                b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 8\r\n\r\n{\"c\":10}",
            )
            .await
            .unwrap();
            drop(s1);

            // Conn 2: neither Content-Length nor chunked (EOF-delimited)
            let (mut s2, _) = listener.accept().await.unwrap();
            buf.clear();
            let _ = read_one_http_request(&mut s2, &mut buf).await.unwrap();
            s2.write_all(b"HTTP/1.1 200 OK\r\n\r\n{\"c\":20}")
                .await
                .unwrap();
            let _ = s2.shutdown().await;
            drop(s2);
        });

        let client = test_client();
        let v1 = client.http_get_json(&addr, "/close", "").await.unwrap();
        assert_eq!(v1["c"], 10);
        assert_eq!(client.pool_stats().0, 0);

        let v2 = client.http_get_json(&addr, "/eof", "").await.unwrap();
        assert_eq!(v2["c"], 20);
        assert_eq!(client.pool_stats().0, 0);

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn fetch_nodes_and_groups_resolves_builtins_and_subgroup_fallback() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let nodes_body = r#"{"nodes":[
            {"id":"n-direct","name":"direct","protocol":"direct"},
            {"id":"n-block","name":"block","protocol":"block"},
            {"id":"n-jp1","name":"JP-01","protocol":"vless","health":[{"moving_avg_ms":42.34,"state":"up"}]}
        ]}"#;
        let groups_body = r#"{"groups":[
            {"id":"g-autodirect","name":"AutoDirect","selection":{"tcp_member_id":"n-direct"}},
            {"id":"g-auto","name":"auto","selection":{"tcp_member_id":"unlisted-uuid-1"}},
            {"id":"g-hk","name":"hk","selection":{"tcp_member_id":"unlisted-uuid-2"}},
            {"id":"g-tg","name":"Telegram","selection":{"tcp_member_id":"g-auto"}},
            {"id":"g-social","name":"Social","selection":{"tcp_member_id":"g-hk"}},
            {"id":"g-jp","name":"JP","selection":{"tcp_member_id":"n-jp1"}}
        ]}"#;

        let srv = tokio::spawn(async move {
            let mut handlers = Vec::new();
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                handlers.push(tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let req = read_one_http_request(&mut sock, &mut buf).await.unwrap();
                    let body = if req.starts_with("GET /api/v1/nodes ") {
                        nodes_body
                    } else if req.starts_with("GET /api/v1/groups ") {
                        groups_body
                    } else {
                        panic!("unexpected request: {req}");
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    sock.write_all(resp.as_bytes()).await.unwrap();
                }));
            }
            for h in handlers {
                h.await.unwrap();
            }
        });

        let client = test_client();
        let info = ProxyEngineInfo {
            engine: "honk".to_string(),
            label: "Honk".to_string(),
            api_addr: addr,
            clash_addr: String::new(),
            secret: String::new(),
        };
        let (health_map, health_nodes, group_now) = client.fetch_nodes_and_groups(&info).await;

        // Built-in nodes must stay excluded from health views
        assert!(!health_map.contains_key("direct"));
        assert!(!health_map.contains_key("block"));
        assert!(health_map.contains_key("JP-01"));
        assert_eq!(health_nodes.len(), 1);
        assert_eq!(health_nodes[0].name, "JP-01");

        // Built-in resolution and sub-group name fallback must populate group_now
        assert_eq!(
            group_now.get("AutoDirect").map(String::as_str),
            Some("direct")
        );
        assert_eq!(group_now.get("Telegram").map(String::as_str), Some("auto"));
        assert_eq!(group_now.get("Social").map(String::as_str), Some("hk"));
        assert_eq!(group_now.get("JP").map(String::as_str), Some("JP-01"));
        assert!(!group_now.contains_key("auto"));
        assert!(!group_now.contains_key("hk"));

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn fetch_group_names_supports_wrapped_and_bare_array_and_filters_invalid() {
        let client = test_client();

        // Non-honk engine or empty api_addr returns empty immediately
        let non_honk = ProxyEngineInfo {
            engine: "openclash".to_string(),
            label: "OpenClash".to_string(),
            api_addr: "127.0.0.1:9".to_string(),
            clash_addr: String::new(),
            secret: String::new(),
        };
        assert!(client.fetch_group_names(&non_honk).await.is_empty());

        let empty_addr = ProxyEngineInfo {
            engine: "honk".to_string(),
            label: "Honk".to_string(),
            api_addr: String::new(),
            clash_addr: String::new(),
            secret: String::new(),
        };
        assert!(client.fetch_group_names(&empty_addr).await.is_empty());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let wrapped_body = r#"{"groups":[{"name":"Final"},{"name":"AutoDirect"},"Final",{"name":"bad name"},{"name":""},"Proxy"]}"#;
        let bare_body = r#"["Zeta",{"name":"Alpha"},"Alpha","ctrl\nchar",123]"#;

        let srv = tokio::spawn(async move {
            for body in [wrapped_body, bare_body] {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let req = read_one_http_request(&mut sock, &mut buf).await.unwrap();
                assert!(req.starts_with("GET /api/v1/groups "), "unexpected: {req}");
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let info = ProxyEngineInfo {
            engine: "honk".to_string(),
            label: "Honk".to_string(),
            api_addr: addr,
            clash_addr: String::new(),
            secret: String::new(),
        };

        assert_eq!(
            client.fetch_group_names(&info).await,
            vec![
                "AutoDirect".to_string(),
                "Final".to_string(),
                "Proxy".to_string()
            ]
        );
        assert_eq!(
            client.fetch_group_names(&info).await,
            vec!["Alpha".to_string(), "Zeta".to_string()]
        );

        srv.await.unwrap();
    }

    #[test]
    fn extract_yaml_and_singbox_clash_api_config_and_check_is_final() {
        let yaml1 = "\
# comment
mixed-port: 7890
external-controller: 0.0.0.0:9090 # inline comment
secret: 'tok#123' # trailing comment
proxies:
  - name: fake
    secret: nested-should-be-ignored
";
        assert_eq!(
            extract_yaml_clash_api(yaml1),
            Some(("127.0.0.1:9090".to_string(), "tok#123".to_string()))
        );

        let yaml2 = "external-controller: \":9091\"\nsecret: \"abc\"\n";
        assert_eq!(
            extract_yaml_clash_api(yaml2),
            Some(("127.0.0.1:9091".to_string(), "abc".to_string()))
        );

        let yaml3 = "external-controller: [::]:9092\n";
        assert_eq!(
            extract_yaml_clash_api(yaml3),
            Some(("127.0.0.1:9092".to_string(), String::new()))
        );
        assert_eq!(extract_yaml_clash_api("port: 7890\n"), None);

        let sb_json = r#"{
            "experimental": {
                "clash_api": {
                    "external_controller": "0.0.0.0:9095",
                    "secret": "sb-secret"
                }
            }
        }"#;
        assert_eq!(
            extract_singbox_clash_api(sb_json),
            Some(("127.0.0.1:9095".to_string(), "sb-secret".to_string()))
        );
        assert_eq!(extract_singbox_clash_api(r#"{"inbounds":[]}"#), None);

        assert_eq!(
            extract_cmdline_flag_value("/usr/bin/mihomo -d /etc/mihomo -f /tmp/cfg.yaml", "-f"),
            Some("/tmp/cfg.yaml".to_string())
        );
        assert_eq!(
            extract_cmdline_flag_value("/usr/bin/sing-box run -c=/var/run/sb.json", "-c"),
            Some("/var/run/sb.json".to_string())
        );

        // check_is_final across Honk, Mihomo, and sing-box
        assert!(check_is_final("Final", ""));
        assert!(check_is_final("Proxy", "MATCH"));
        assert!(check_is_final("Proxy", "final"));
        assert!(check_is_final("Proxy", "DEFAULT"));
        assert!(check_is_final("Proxy", "final(proxy)"));
        assert!(!check_is_final("Proxy", "DOMAIN-SUFFIX"));

        // classify_clash_version
        assert_eq!(
            classify_clash_version(Some(&serde_json::json!({"meta": true, "version": "v1.18.0"}))),
            ("mihomo", "Mihomo")
        );
        assert_eq!(
            classify_clash_version(Some(&serde_json::json!({"version": "sing-box 1.11.4"}))),
            ("singbox", "sing-box")
        );
        assert_eq!(classify_clash_version(None), ("mihomo", "Mihomo"));
    }

    #[tokio::test]
    async fn clash_proxies_groups_nodes_group_now_cycle_guard_and_providers() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let proxies_body = r#"{"proxies":{
            "DIRECT":{"type":"Direct"},
            "REJECT":{"type":"Reject"},
            "GLOBAL":{"type":"Selector","all":["Proxy","DIRECT"],"now":"Proxy"},
            "Proxy":{"type":"Selector","all":["Auto","JP-01"],"now":"Auto"},
            "Auto":{"type":"URLTest","all":["JP-01","HK-01"],"now":"JP-01"},
            "LoopA":{"type":"Selector","all":["LoopB"],"now":"LoopB"},
            "LoopB":{"type":"Selector","all":["LoopA"],"now":"LoopA"},
            "JP-01":{"type":"Vless","history":[{"delay":12},{"delay":42.36}]},
            "HK-01":{"type":"Shadowsocks","history":[{"delay":0}]},
            "SG-01":{"type":"Trojan"}
        }}"#;
        let providers_body = r#"{"providers":{
            "zora-autodirect":{"name":"zora-autodirect","vehicleType":"File","behavior":"domain","format":"yaml","ruleCount":12},
            "remote-cn":{"name":"remote-cn","vehicleType":"HTTP","behavior":"domain"}
        }}"#;
        let version_body = r#"{"meta":true,"version":"Mihomo Meta v1.19.1"}"#;

        let srv = tokio::spawn(async move {
            for _ in 0..5 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let req = read_one_http_request(&mut sock, &mut buf).await.unwrap();
                assert!(req.contains("Authorization: Bearer clash-sec\r\n"));
                let body = if req.starts_with("GET /proxies ") {
                    proxies_body
                } else if req.starts_with("GET /providers/rules ") {
                    providers_body
                } else if req.starts_with("GET /version ") {
                    version_body
                } else {
                    panic!("unexpected clash request: {req}");
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let client = test_client();
        let info = ProxyEngineInfo {
            engine: "mihomo".to_string(),
            label: "Mihomo".to_string(),
            api_addr: addr.clone(),
            clash_addr: addr.clone(),
            secret: "clash-sec".to_string(),
        };

        // 1. probe_clash_api_addr
        let probed = client.probe_clash_api_addr(&addr, "clash-sec").await.unwrap();
        assert_eq!(probed.status, 200);
        assert_eq!(
            classify_clash_version(probed.version_json.as_ref()),
            ("mihomo", "Mihomo")
        );

        // 2. fetch_group_names skips builtins & GLOBAL, returns sorted selector/group names
        let groups = client.fetch_group_names(&info).await;
        assert_eq!(
            groups,
            vec![
                "Auto".to_string(),
                "LoopA".to_string(),
                "LoopB".to_string(),
                "Proxy".to_string()
            ]
        );

        // 3. fetch_nodes_and_groups extracts sorted leaf nodes, history delay, recursive group_now & cycle guard
        let (by_name, list, group_now) = client.fetch_nodes_and_groups(&info).await;
        let names: Vec<&str> = list.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["HK-01", "JP-01", "SG-01"]);
        assert_eq!(by_name["JP-01"].protocol.as_deref(), Some("Vless"));
        assert_eq!(by_name["JP-01"].latency_ms, Some(42.4));
        assert_eq!(by_name["JP-01"].state.as_deref(), Some("healthy"));
        assert_eq!(by_name["HK-01"].latency_ms, None);
        assert_eq!(by_name["HK-01"].state, None);
        assert_eq!(group_now.get("Proxy").map(String::as_str), Some("JP-01"));
        assert_eq!(group_now.get("Auto").map(String::as_str), Some("JP-01"));
        assert_eq!(group_now.get("GLOBAL").map(String::as_str), Some("JP-01"));
        assert!(group_now.contains_key("LoopA"));
        assert!(group_now.contains_key("LoopB"));

        // 4. fetch_clash_rule_providers & fetch_clash_version
        let provs = client.fetch_clash_rule_providers(&info).await.unwrap();
        assert!(provs.contains_key("zora-autodirect"));
        assert_eq!(provs["zora-autodirect"]["vehicleType"], "File");

        let ver = client.fetch_clash_version(&info).await.unwrap();
        assert_eq!(ver["meta"], true);

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn pass_rule_excluded_proc_filters_shells_and_probe_prefers_200_over_401() {
        // 1. PASS-RULE (type: "PassRule") must never leak into fetch_nodes_and_groups or fetch_group_names
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let proxies_body = r#"{"proxies":{
            "DIRECT":{"type":"Direct"},
            "PASS-RULE":{"type":"PassRule"},
            "CustomPass":{"type":"PassRule"},
            "Proxy":{"type":"Selector","all":["JP-01","PASS-RULE"],"now":"JP-01"},
            "JP-01":{"type":"Vless","history":[{"delay":25}]}
        }}"#;

        let srv = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let req = read_one_http_request(&mut sock, &mut buf).await.unwrap();
                assert!(req.starts_with("GET /proxies "), "unexpected: {req}");
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{proxies_body}",
                    proxies_body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let client = test_client();
        let info = ProxyEngineInfo {
            engine: "mihomo".to_string(),
            label: "Mihomo".to_string(),
            api_addr: addr.clone(),
            clash_addr: addr.clone(),
            secret: String::new(),
        };
        let (by_name, list, _group_now) = client.fetch_nodes_and_groups(&info).await;
        let names: Vec<&str> = list.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["JP-01"]);
        assert!(!by_name.contains_key("PASS-RULE"));
        assert!(!by_name.contains_key("CustomPass"));

        let groups = client.fetch_group_names(&info).await;
        assert_eq!(groups, vec!["Proxy".to_string()]);
        srv.await.unwrap();

        // 2. oc_proc / nikki_proc helpers must ignore shells/utils mentioning openclash or nikki
        let mk_proc = |comm: &str, cmdline: &str| ProcEntry {
            pid: 100,
            ppid: 1,
            comm: comm.to_string(),
            cmdline: cmdline.to_string(),
        };
        assert!(!is_openclash_proc(&mk_proc(
            "ash",
            "ash -c \"echo openclash test\""
        )));
        assert!(!is_openclash_proc(&mk_proc(
            "sh",
            "/bin/sh -c \"cat /etc/openclash/config.yaml\""
        )));
        assert!(!is_openclash_proc(&mk_proc(
            "bash",
            "bash -c \"grep openclash /tmp/log\""
        )));
        assert!(!is_openclash_proc(&mk_proc(
            "ssh",
            "ssh root@router openclash"
        )));
        assert!(!is_openclash_proc(&mk_proc(
            "grep",
            "grep -i openclash /tmp/zora.log"
        )));
        assert!(!is_nikki_proc(&mk_proc(
            "ash",
            "ash -c \"ls /etc/nikki/run\""
        )));
        assert!(!is_nikki_proc(&mk_proc("grep", "grep nikki /proc/1/cmdline")));

        // Real proxy binaries match
        assert!(is_openclash_proc(&mk_proc(
            "clash_meta",
            "/etc/openclash/core/clash_meta -d /etc/openclash"
        )));
        assert!(is_openclash_proc(&mk_proc(
            "mihomo",
            "/etc/openclash/core/mihomo -f /etc/openclash/config/a.yaml"
        )));
        assert!(is_openclash_proc(&mk_proc(
            "clash",
            "/etc/openclash/core/clash -d /etc/openclash"
        )));
        assert!(is_openclash_proc(&mk_proc(
            "clash-meta",
            "/etc/openclash/core/clash-meta -d /etc/openclash"
        )));
        assert!(is_openclash_proc(&mk_proc("openclash", "openclash")));
        assert!(is_nikki_proc(&mk_proc(
            "mihomo",
            "/usr/bin/mihomo -d /etc/nikki/run"
        )));
        assert!(is_nikki_proc(&mk_proc(
            "",
            "/usr/bin/mihomo -f /etc/nikki/run/config.yaml"
        )));

        // 3. probe_candidates: later 200 (valid secret) must beat earlier 401 on the same port
        let auth_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let auth_addr = auth_listener.local_addr().unwrap().to_string();
        let auth_srv = tokio::spawn(async move {
            // Serve 3 requests across 2 test passes:
            // Pass A: cand1 (wrong secret -> 401), cand2 (valid secret -> 200)
            // Pass B: cand1 (wrong secret -> 401), no 200 -> returns fallback_unauth
            for _ in 0..3 {
                let (mut sock, _) = auth_listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let req = read_one_http_request(&mut sock, &mut buf).await.unwrap();
                let resp = if req.contains("Authorization: Bearer good-sec\r\n") {
                    let body = r#"{"meta":true,"version":"v1.19.2"}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    )
                } else {
                    "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                        .to_string()
                };
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let picked = client
            .probe_candidates(vec![
                EngineCandidate {
                    engine: "openclash",
                    label: "OpenClash",
                    addr: auth_addr.clone(),
                    secret: String::new(),
                    fallback_classify: false,
                },
                EngineCandidate {
                    engine: "mihomo",
                    label: "Mihomo",
                    addr: auth_addr.clone(),
                    secret: "good-sec".to_string(),
                    fallback_classify: false,
                },
            ])
            .await;
        assert_eq!(picked.engine, "mihomo");
        assert_eq!(picked.label, "Mihomo");
        assert_eq!(picked.secret, "good-sec");

        let fallback = client
            .probe_candidates(vec![EngineCandidate {
                engine: "openclash",
                label: "OpenClash",
                addr: auth_addr.clone(),
                secret: "wrong".to_string(),
                fallback_classify: false,
            }])
            .await;
        assert_eq!(fallback.engine, "openclash");
        assert_eq!(fallback.secret, "wrong");

        auth_srv.await.unwrap();
    }

    #[test]
    fn singbox_config_path_extraction_skips_wghome_and_parses_all_flags() {
        let mk_proc = |pid: u32, comm: &str, cmdline: &str| ProcEntry {
            pid,
            ppid: 1,
            comm: comm.to_string(),
            cmdline: cmdline.to_string(),
        };

        // wg-home sing-box instances must be skipped (case-insensitive)
        let wg_proc = mk_proc(10, "sing-box", "/usr/bin/sing-box run -c /etc/wg-home/config.json");
        let wg_proc_upper = mk_proc(11, "sing-box", "/usr/bin/sing-box run --config=/etc/WG-HOME/cfg.json");
        assert!(!is_non_wghome_singbox_proc(&wg_proc));
        assert!(!is_non_wghome_singbox_proc(&wg_proc_upper));
        assert!(extract_singbox_config_paths_from_cmdline(&wg_proc.cmdline).is_empty());
        assert!(extract_singbox_config_paths_from_procs(&[wg_proc.clone(), wg_proc_upper.clone()]).is_empty());

        // -c, -c=, --config, --config=
        assert_eq!(
            extract_singbox_config_paths_from_cmdline(
                "/usr/bin/sing-box run -c /etc/sb/one.json --config=/etc/sb/two.json --config /etc/sb/three.json -c=/etc/sb/four.json"
            ),
            vec![
                PathBuf::from("/etc/sb/one.json"),
                PathBuf::from("/etc/sb/two.json"),
                PathBuf::from("/etc/sb/three.json"),
                PathBuf::from("/etc/sb/four.json"),
            ]
        );

        // -C / --config-directory / --config-directory=: <dir>/config.json first, then sorted *.json
        let tmp_dir = std::env::temp_dir().join(format!(
            "zora-honk-sb-cfgdir-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        std::fs::write(tmp_dir.join("z_last.json"), "{}").unwrap();
        std::fs::write(tmp_dir.join("a_first.json"), "{}").unwrap();
        std::fs::write(tmp_dir.join("config.json"), "{}").unwrap();
        std::fs::write(tmp_dir.join("ignore.txt"), "text").unwrap();

        let dir_str = tmp_dir.to_string_lossy().to_string();
        let from_short = extract_singbox_config_paths_from_cmdline(&format!(
            "/usr/bin/sing-box run -C {dir_str}"
        ));
        assert_eq!(
            from_short,
            vec![
                tmp_dir.join("config.json"),
                tmp_dir.join("a_first.json"),
                tmp_dir.join("z_last.json"),
            ]
        );

        let from_long_eq = extract_singbox_config_paths_from_cmdline(&format!(
            "/usr/bin/sing-box run --config-directory={dir_str}"
        ));
        assert_eq!(from_long_eq, from_short);

        let from_long_sp = extract_singbox_config_paths_from_cmdline(&format!(
            "/usr/bin/sing-box run --config-directory {dir_str}"
        ));
        assert_eq!(from_long_sp, from_short);

        // Candidate ordering: running non-wg-home cmdline configs -> /etc/sing-box/config.json
        // -> /var/run/homeproxy/sing-box-c.json -> /var/run/sing-box/config.json
        let proxy_proc = mk_proc(
            20,
            "sing-box",
            "/usr/bin/sing-box run -c /custom/sb.json --config-directory /nonexistent/sb.d",
        );
        let cands = singbox_config_candidates(&[wg_proc, proxy_proc]);
        assert_eq!(
            cands,
            vec![
                PathBuf::from("/custom/sb.json"),
                PathBuf::from("/nonexistent/sb.d/config.json"),
                PathBuf::from("/etc/sing-box/config.json"),
                PathBuf::from("/var/run/homeproxy/sing-box-c.json"),
                PathBuf::from("/var/run/sing-box/config.json"),
            ]
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_openclash_check_is_direct_and_remote_destination_deser() {
        // Policy groups whose leaf node is DIRECT / REJECT / REJECT-DROP / PASS / COMPATIBLE
        // must never be misclassified as proxy egress traffic.
        assert!(check_is_direct("🎯 全球直连", "DIRECT"));
        assert!(check_is_direct("🛑 广告拦截", "REJECT"));
        assert!(check_is_direct("🛑 广告拦截", "REJECT-DROP"));
        assert!(check_is_direct("Proxy", "PASS"));
        assert!(check_is_direct("Proxy", "COMPATIBLE"));
        assert!(!check_is_direct("Proxy", "🇭🇰 HK-01"));
        assert!(!check_is_direct("Final", "🇸🇬 SG-02"));

        // Mihomo Clash /connections metadata parses remoteDestination cleanly.
        let raw = r#"{
            "connections": [{
                "id": "oc-1",
                "chains": ["🇭🇰 HK-01", "Proxy"],
                "rule": "DOMAIN-SUFFIX",
                "upload": 1200,
                "download": 8400,
                "metadata": {
                    "network": "tcp",
                    "sourceIP": "192.168.1.42",
                    "sourcePort": "53100",
                    "destinationIP": "198.18.0.12",
                    "remoteDestination": "142.250.1.1",
                    "destinationPort": "443",
                    "host": "www.google.com",
                    "sniffHost": ""
                }
            }]
        }"#;
        let parsed: ClashConnsResp = serde_json::from_str(raw).expect("valid clash connections json");
        assert_eq!(parsed.connections.len(), 1);
        let meta = parsed.connections[0].0.as_ref().unwrap().metadata.0.as_ref().unwrap();
        assert_eq!(meta.destination_ip.as_deref(), Some("198.18.0.12"));
        assert_eq!(meta.remote_destination.as_deref(), Some("142.250.1.1"));
    }
}
