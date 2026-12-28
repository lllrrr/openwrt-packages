//! Zero-dependency local HTTP/1.1 GET client for Honk (`127.0.0.1:9527`) and
//! optional Clash API (`127.0.0.1:9090`), strictly read-only with a 1.5s timeout.

use crate::state::{
    de_id_or_empty, de_id_vec_or_empty, de_opt_f64, de_opt_id, de_opt_string, de_str_vec_or_empty,
    de_string_or_default, de_u16_lenient, de_u64_lenient, de_vec_or_empty, read_string_bounded,
    read_trimmed, JsonFileCache, MaybeObj,
};
use serde::de::{self, DeserializeOwned, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{timeout, Duration};

pub const DEFAULT_HONK_ADDR: &str = "127.0.0.1:9527";
pub const DEFAULT_CLASH_ADDR: &str = "127.0.0.1:9090";
pub const HTTP_TIMEOUT: Duration = Duration::from_millis(1500);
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
pub struct HonkClient {
    state_dir: PathBuf,
    tmp_dir: PathBuf,
    cache: JsonFileCache,
    pool: Arc<HonkPool>,
}

impl HonkClient {
    pub fn new(state_dir: PathBuf, tmp_dir: PathBuf, cache: JsonFileCache) -> Self {
        Self {
            state_dir,
            tmp_dir,
            cache,
            pool: Arc::new(HonkPool::new()),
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

    /// Detect proxy engine strictly read-only from `/tmp/zora-proxy-engine.json` + local Honk probe.
    pub async fn detect_engine(&self) -> ProxyEngineInfo {
        let secret = self.read_secret();
        if let Some(doc) = self.cache.load(&self.tmp_dir.join("zora-proxy-engine.json")) {
            let engine = doc
                .get("engine")
                .and_then(|v| v.as_str())
                .unwrap_or("none")
                .to_string();
            let label = doc
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or(if engine == "none" { "未启用" } else { &engine })
                .to_string();
            let api_addr = doc
                .get("api")
                .and_then(|v| v.as_str())
                .map(normalize_host_port)
                .unwrap_or_default();
            let clash_addr = doc
                .get("clash_api")
                .and_then(|v| v.as_str())
                .map(normalize_host_port)
                .unwrap_or_default();
            let sec = doc
                .get("secret")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|| secret.clone());
            if engine != "none" {
                return ProxyEngineInfo {
                    engine,
                    label,
                    api_addr: if api_addr.is_empty() {
                        DEFAULT_HONK_ADDR.to_string()
                    } else {
                        api_addr
                    },
                    clash_addr,
                    secret: sec,
                };
            }
        }

        // Fast local TCP/HTTP probe on 127.0.0.1:9527 if cache absent or says "none"
        if self
            .http_get_typed::<IgnoredAny>(DEFAULT_HONK_ADDR, "/api/v1/groups", &secret)
            .await
            .is_ok()
        {
            return ProxyEngineInfo {
                engine: "honk".to_string(),
                label: "Honk".to_string(),
                api_addr: DEFAULT_HONK_ADDR.to_string(),
                clash_addr: String::new(),
                secret,
            };
        }

        ProxyEngineInfo::default()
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

    /// Fetch valid Honk group names from `/api/v1/groups` (accepting either
    /// `{"groups": [...]}` or a top-level `[...]`, with object or bare-string
    /// elements), deduplicated and sorted lexicographically ascending.
    pub async fn fetch_group_names(&self, info: &ProxyEngineInfo) -> Vec<String> {
        if info.engine != "honk" || info.api_addr.is_empty() {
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

        if info.engine != "honk" || info.api_addr.is_empty() {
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

        // Clash-compatible fallback (OpenClash / sing-box)
        if !info.clash_addr.is_empty() {
            if let Ok(doc) = self
                .http_get_typed::<ClashConnsResp>(&info.clash_addr, "/connections", &info.secret)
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
                            (
                                m.source_ip.unwrap_or_default(),
                                m.source_port,
                                m.destination_ip.unwrap_or_default(),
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
    obl == "direct"
        || obl == "autodirect"
        || ndl == "direct"
        || (obl == "d1rect" && (ndl.is_empty() || ndl == "direct"))
}

fn check_is_final(outbound: &str, rule: &str) -> bool {
    outbound.to_ascii_lowercase().contains("final") || rule.eq_ignore_ascii_case("match")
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

fn normalize_host_port(url: &str) -> String {
    let mut s = url.trim();
    if let Some(rest) = s.strip_prefix("http://") {
        s = rest;
    } else if let Some(rest) = s.strip_prefix("https://") {
        s = rest;
    }
    s = s.trim_end_matches('/');
    if s.is_empty() {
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
}
