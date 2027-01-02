use std::ffi::OsStr;
use std::fmt::Write as _;
use std::io::Write as _;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::extract::rejection::QueryRejection;
use axum::extract::{
    ConnectInfo, DefaultBodyLimit, FromRequestParts, Path as AxumPath, Query, State,
};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue, Method, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{delete, get, post};
use axum::Router;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, Mutex};
use tokio_util::io::ReaderStream;
use tower_http::services::ServeDir;

use crate::auth::{
    extract_bearer_token, AuthError, AuthRateLimiter, TokenRecord, TokenScope, TokenStore,
    WsTicketStore, DEFAULT_TOKENS_PATH,
};
use crate::ws::{ws_handler, DEFAULT_MAX_WS_PREAUTH};
use crate::{ApiError, RpcDispatcher, WsBroadcastTick};

pub const DEFAULT_BIND_ADDR: &str = "127.0.0.1:9530";
pub const DEFAULT_CONFIG_PATH: &str = "/etc/zora/api_config.json";
pub const DEFAULT_TRUSTED_PROXIES_PATH: &str = "/etc/zora/trusted_proxies.json";
pub const DEFAULT_LUCI_MODULES_DIR: &str = "/www/luci-static/resources/zora/modules";
pub const DEFAULT_MAX_WS_CLIENTS: usize = 16;
pub const DEFAULT_WS_BROADCAST_INTERVAL_MS: u64 = 1000;
pub const DEFAULT_WS_BROADCAST_CAPACITY: usize = 32;

pub const SERVICE_NAME: &str = "zorad";
pub const SERVICE_VERSION: &str = env!("CARGO_PKG_VERSION");

const MAX_RPC_BODY_BYTES: usize = 1024 * 1024;
const MAX_UPLOAD_BODY_BYTES: usize = 16 * 1024 * 1024;
const MAX_UPLOAD_QUOTA_BYTES: u64 = 32 * 1024 * 1024;
const MAX_BACKUP_DOWNLOAD_BYTES: u64 = 256 * 1024 * 1024;
const BACKUP_STREAM_CHUNK_BYTES: usize = 64 * 1024;
const MAX_MODULE_UI_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_MODULE_LUCI_JS_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TOKEN_LABEL_CHARS: usize = 64;
const MAX_TOKEN_TTL_DAYS: u64 = 3650;
const MAX_STORED_TOKENS: usize = 64;
const GZIP_MIN_BYTES: usize = 1024;
const MODULE_UI_CSP: &str = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; form-action 'none'; sandbox allow-scripts";

static UPLOAD_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ApiConfigFile {
    #[serde(default)]
    pub allowed_origins: Vec<String>,
    #[serde(default)]
    pub bind_addr: Option<String>,
    #[serde(default)]
    pub max_ws_clients: Option<usize>,
    #[serde(default)]
    pub web_dir: Option<String>,
}

impl ApiConfigFile {
    pub fn load(path: impl AsRef<Path>) -> Result<Self, ApiError> {
        match std::fs::read_to_string(path.as_ref()) {
            Ok(raw) => {
                if raw.trim().is_empty() {
                    return Ok(Self::default());
                }
                serde_json::from_str(&raw)
                    .map_err(|e| ApiError::Config(format!("invalid api_config.json: {e}")))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(err) => Err(ApiError::Io(err)),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ApiConfig {
    pub bind_addr: SocketAddr,
    pub tokens_path: PathBuf,
    pub config_path: PathBuf,
    pub allowed_origins: Vec<String>,
    pub max_ws_clients: usize,
    pub web_dir: Option<PathBuf>,
    pub ws_broadcast_interval_ms: u64,
    pub ws_broadcast_capacity: usize,
}

impl Default for ApiConfig {
    fn default() -> Self {
        Self {
            bind_addr: SocketAddr::from((Ipv4Addr::LOCALHOST, 9530)),
            tokens_path: PathBuf::from(DEFAULT_TOKENS_PATH),
            config_path: PathBuf::from(DEFAULT_CONFIG_PATH),
            allowed_origins: Vec::new(),
            max_ws_clients: DEFAULT_MAX_WS_CLIENTS,
            web_dir: None,
            ws_broadcast_interval_ms: DEFAULT_WS_BROADCAST_INTERVAL_MS,
            ws_broadcast_capacity: DEFAULT_WS_BROADCAST_CAPACITY,
        }
    }
}

/// Normalizes configured CORS/WS origins and strips `"*"` so wildcard ACAO can never be emitted.
pub(crate) fn normalize_origins(origins: Vec<String>) -> Vec<String> {
    origins
        .into_iter()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty() && s != "*")
        .collect()
}

/// Peer IP extractor that reads `ConnectInfo<SocketAddr>` when served over TCP and falls back to
/// `127.0.0.1` for in-process `Router::oneshot` tests.
#[derive(Debug, Clone, Copy)]
pub struct PeerIp(pub IpAddr);

impl<S> FromRequestParts<S> for PeerIp
where
    S: Send + Sync,
{
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(addr)| addr.ip())
            .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
        Ok(Self(ip))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProxyCidr {
    V4 { net: u32, prefix: u8 },
    V6 { net: u128, prefix: u8 },
}

#[inline]
fn v4_mask(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else if prefix >= 32 {
        u32::MAX
    } else {
        !0u32 << (32 - prefix)
    }
}

#[inline]
fn v6_mask(prefix: u8) -> u128 {
    if prefix == 0 {
        0
    } else if prefix >= 128 {
        u128::MAX
    } else {
        !0u128 << (128 - prefix)
    }
}

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(IpAddr::V6(v6)),
        IpAddr::V4(v4) => IpAddr::V4(v4),
    }
}

impl ProxyCidr {
    fn parse(s: &str) -> Option<Self> {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (addr_str, prefix_opt) = match trimmed.split_once('/') {
            Some((a, p)) => (a, Some(p)),
            None => (trimmed, None),
        };
        let ip = addr_str.parse::<IpAddr>().ok()?;
        match ip {
            IpAddr::V4(v4) => {
                let prefix = match prefix_opt {
                    Some(p) => {
                        let v = p.parse::<u8>().ok()?;
                        if v > 32 {
                            return None;
                        }
                        v
                    }
                    None => 32,
                };
                Some(Self::V4 {
                    net: u32::from(v4) & v4_mask(prefix),
                    prefix,
                })
            }
            IpAddr::V6(v6) => {
                let prefix = match prefix_opt {
                    Some(p) => {
                        let v = p.parse::<u8>().ok()?;
                        if v > 128 {
                            return None;
                        }
                        v
                    }
                    None => 128,
                };
                if prefix >= 96 {
                    if let Some(v4) = v6.to_ipv4_mapped() {
                        let v4_prefix = prefix - 96;
                        return Some(Self::V4 {
                            net: u32::from(v4) & v4_mask(v4_prefix),
                            prefix: v4_prefix,
                        });
                    }
                }
                Some(Self::V6 {
                    net: u128::from(v6) & v6_mask(prefix),
                    prefix,
                })
            }
        }
    }

    fn contains(&self, ip: IpAddr) -> bool {
        match (*self, normalize_ip(ip)) {
            (Self::V4 { net, prefix }, IpAddr::V4(v4)) => (u32::from(v4) & v4_mask(prefix)) == net,
            (Self::V6 { net, prefix }, IpAddr::V6(v6)) => (u128::from(v6) & v6_mask(prefix)) == net,
            _ => false,
        }
    }
}

fn parse_trusted_proxy_file(path: &Path) -> Vec<ProxyCidr> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    if raw.trim().is_empty() {
        return Vec::new();
    }
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) else {
        tracing::warn!(
            path = %path.display(),
            "trusted_proxies.json invalid; ignoring forwarded headers"
        );
        return Vec::new();
    };
    let mut out = Vec::with_capacity(map.len());
    for (key, val) in map {
        let enabled = match val {
            Value::Bool(b) => b,
            Value::Number(n) => n.as_u64() == Some(1),
            Value::String(s) => {
                let t = s.trim();
                t.eq_ignore_ascii_case("true") || t == "1"
            }
            Value::Object(m) => m.get("enabled") != Some(&Value::Bool(false)),
            _ => false,
        };
        if enabled {
            if let Some(cidr) = ProxyCidr::parse(&key) {
                out.push(cidr);
            }
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ProxyFileStamp {
    modified: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    ino: u64,
}

fn read_proxy_stamp(path: &Path) -> Option<ProxyFileStamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some(ProxyFileStamp {
        modified: meta.modified().ok(),
        len: meta.len(),
        #[cfg(unix)]
        ino: {
            use std::os::unix::fs::MetadataExt;
            meta.ino()
        },
    })
}

fn parse_forwarded_ip(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Some(normalize_ip(ip));
    }
    if let Ok(sock) = trimmed.parse::<SocketAddr>() {
        return Some(normalize_ip(sock.ip()));
    }
    if let Some(inner) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        if let Ok(ip) = inner.parse::<IpAddr>() {
            return Some(normalize_ip(ip));
        }
    }
    None
}

#[derive(Debug, Default)]
struct CachedTrustedProxies {
    loaded: bool,
    stamp: Option<ProxyFileStamp>,
    cidrs: Vec<ProxyCidr>,
}

/// Mtime-cached reader for `/etc/zora/trusted_proxies.json` used to resolve forwarded client IPs
/// strictly when the TCP peer matches an enabled trusted proxy entry.
pub struct TrustedProxyCache {
    path: PathBuf,
    cache: RwLock<CachedTrustedProxies>,
}

impl TrustedProxyCache {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            cache: RwLock::new(CachedTrustedProxies::default()),
        }
    }

    fn ensure_fresh(&self) {
        let current_stamp = read_proxy_stamp(&self.path);
        {
            let guard = self.cache.read().unwrap_or_else(|e| e.into_inner());
            if guard.loaded && guard.stamp == current_stamp {
                return;
            }
        }
        let cidrs = if current_stamp.is_some() {
            parse_trusted_proxy_file(&self.path)
        } else {
            Vec::new()
        };
        let mut guard = self.cache.write().unwrap_or_else(|e| e.into_inner());
        guard.loaded = true;
        guard.stamp = current_stamp;
        guard.cidrs = cidrs;
    }

    /// Resolves the effective client IP for rate limiting: honors `X-Forwarded-For` (rightmost
    /// untrusted hop) or `X-Real-IP` ONLY when `peer_ip` matches an enabled trusted proxy entry.
    pub fn resolve_client_ip(&self, peer_ip: IpAddr, headers: &HeaderMap) -> IpAddr {
        let peer = normalize_ip(peer_ip);
        self.ensure_fresh();
        let guard = self.cache.read().unwrap_or_else(|e| e.into_inner());
        if guard.cidrs.is_empty() || !guard.cidrs.iter().any(|c| c.contains(peer)) {
            return peer;
        }

        let mut xff_hops: Vec<&str> = Vec::new();
        for val in headers.get_all("x-forwarded-for") {
            if let Ok(s) = val.to_str() {
                for part in s.split(',') {
                    let trimmed = part.trim();
                    if !trimmed.is_empty() {
                        xff_hops.push(trimmed);
                    }
                }
            }
        }
        if !xff_hops.is_empty() {
            for hop in xff_hops.into_iter().rev() {
                let Some(ip) = parse_forwarded_ip(hop) else {
                    break;
                };
                if !guard.cidrs.iter().any(|c| c.contains(ip)) {
                    return ip;
                }
            }
        }

        if let Some(real_ip) = headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_forwarded_ip)
        {
            if !guard.cidrs.iter().any(|c| c.contains(real_ip)) {
                return real_ip;
            }
        }

        peer
    }
}

pub struct ApiState {
    pub dispatcher: Arc<dyn RpcDispatcher>,
    pub tokens: Arc<TokenStore>,
    pub tickets: Arc<WsTicketStore>,
    pub rate_limiter: Arc<AuthRateLimiter>,
    pub trusted_proxies: Arc<TrustedProxyCache>,
    pub upload_lock: Arc<Mutex<()>>,
    pub token_lock: Arc<Mutex<()>>,
    pub luci_modules_dir: PathBuf,
    pub allowed_origins: Vec<String>,
    pub ws_tx: broadcast::Sender<WsBroadcastTick>,
    pub latest_ws_tick: Arc<RwLock<Option<WsBroadcastTick>>>,
    pub ws_clients: Arc<AtomicUsize>,
    pub max_ws_clients: usize,
    pub ws_preauth: Arc<AtomicUsize>,
    pub max_ws_preauth: usize,
}

impl ApiState {
    pub fn new(
        dispatcher: Arc<dyn RpcDispatcher>,
        tokens: Arc<TokenStore>,
        allowed_origins: Vec<String>,
        ws_tx: broadcast::Sender<WsBroadcastTick>,
        max_ws_clients: usize,
    ) -> Self {
        let trusted_proxies_path = dispatcher
            .state_dir()
            .map(|dir| dir.join("trusted_proxies.json"))
            .unwrap_or_else(|| PathBuf::from(DEFAULT_TRUSTED_PROXIES_PATH));
        let luci_modules_dir = std::env::var_os("ZORA_LUCI_MODULES_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(DEFAULT_LUCI_MODULES_DIR));
        Self {
            dispatcher,
            tokens,
            tickets: Arc::new(WsTicketStore::new()),
            rate_limiter: Arc::new(AuthRateLimiter::new()),
            trusted_proxies: Arc::new(TrustedProxyCache::new(trusted_proxies_path)),
            upload_lock: Arc::new(Mutex::new(())),
            token_lock: Arc::new(Mutex::new(())),
            luci_modules_dir,
            allowed_origins: normalize_origins(allowed_origins),
            ws_tx,
            latest_ws_tick: Arc::new(RwLock::new(None)),
            ws_clients: Arc::new(AtomicUsize::new(0)),
            max_ws_clients: max_ws_clients.max(1),
            ws_preauth: Arc::new(AtomicUsize::new(0)),
            max_ws_preauth: DEFAULT_MAX_WS_PREAUTH,
        }
    }

    pub fn with_luci_modules_dir(mut self, dir: PathBuf) -> Self {
        self.luci_modules_dir = dir;
        self
    }

    pub fn resolve_client_ip(&self, peer_ip: IpAddr, headers: &HeaderMap) -> IpAddr {
        self.trusted_proxies.resolve_client_ip(peer_ip, headers)
    }
}

pub fn build_router(state: Arc<ApiState>, web_dir: Option<PathBuf>) -> Router {
    let api_routes = Router::new()
        .route("/health", get(health_handler))
        .route("/schema", get(schema_handler))
        .route("/tokens", get(tokens_list_handler).post(tokens_create_handler))
        .route("/tokens/{id}", delete(tokens_revoke_handler))
        .route("/rpc/{method}", post(rpc_handler))
        .route(
            "/upload/{kind}",
            post(upload_handler).layer(DefaultBodyLimit::max(MAX_UPLOAD_BODY_BYTES)),
        )
        .route("/backup/download/{file}", get(backup_download_handler))
        .route("/ws-ticket", post(ws_ticket_handler))
        .route("/ws", get(ws_handler))
        .route("/modules", get(modules_list_handler))
        .route(
            "/modules/{id}/status",
            get(module_status_handler).post(module_status_action_handler),
        )
        .route("/modules/{id}/luci/{*file}", get(module_luci_asset_handler))
        .route("/modules/{id}/ui/{*path}", get(module_ui_handler))
        .route("/modules/{id}/{action}", post(module_action_handler))
        .fallback(api_not_found)
        .layer(DefaultBodyLimit::max(MAX_RPC_BODY_BYTES));

    let mut app = Router::new()
        .nest("/api/v1", api_routes)
        .with_state(Arc::clone(&state));

    if let Some(dir) = web_dir {
        if dir == Path::new("/www") || should_serve_panel_index(&dir) {
            let panel_dir = dir.clone();
            app = app.route("/", get(move || panel_root_handler(panel_dir.clone())));
        }
        // Never expose CGI script sources (e.g. /www/cgi-bin/luci, /www/cgi-bin/zora-upload)
        // when serving static web assets from /www on :9530.
        app = app
            .route("/cgi-bin", axum::routing::any(static_not_found))
            .route("/cgi-bin/{*path}", axum::routing::any(static_not_found))
            .fallback_service(ServeDir::new(dir));
    }

    app.layer(middleware::from_fn_with_state(state, cors_middleware))
}

pub(crate) fn json_error(status: StatusCode, message: impl Into<String>) -> Response {
    let body = json!({
        "success": false,
        "error": message.into(),
    });
    (status, Json(body)).into_response()
}

pub(crate) fn retry_after_429(retry_after_secs: u64) -> Response {
    let mut resp = json_error(
        StatusCode::TOO_MANY_REQUESTS,
        "too many failed authentication attempts",
    );
    if let Ok(val) = HeaderValue::from_str(&retry_after_secs.to_string()) {
        resp.headers_mut().insert(header::RETRY_AFTER, val);
    }
    resp
}

fn unauthorized_401(message: &'static str) -> Response {
    let mut resp = json_error(StatusCode::UNAUTHORIZED, message);
    resp.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer"),
    );
    resp
}

fn authenticate_bearer_record(
    state: &ApiState,
    peer_ip: IpAddr,
    headers: &HeaderMap,
) -> Result<TokenRecord, Response> {
    let client_ip = state.resolve_client_ip(peer_ip, headers);
    if state.rate_limiter.is_limited(client_ip) {
        return Err(retry_after_429(state.rate_limiter.window_secs()));
    }

    let Some(token) = extract_bearer_token(headers) else {
        state.rate_limiter.record_failure(client_ip);
        return Err(unauthorized_401("missing or invalid Authorization Bearer token"));
    };

    let Some(record) = state.tokens.verify_bearer(token) else {
        state.rate_limiter.record_failure(client_ip);
        return Err(unauthorized_401("invalid Bearer token"));
    };

    Ok(record)
}

fn authenticate_bearer(
    state: &ApiState,
    peer_ip: IpAddr,
    headers: &HeaderMap,
) -> Result<TokenScope, Response> {
    authenticate_bearer_record(state, peer_ip, headers).map(|r| r.scope)
}

fn is_daemon_read_only(state: &ApiState) -> bool {
    state
        .dispatcher
        .schema()
        .get("read_only")
        .and_then(Value::as_bool)
        == Some(true)
}

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn token_scope_api_str(scope: TokenScope) -> &'static str {
    match scope {
        TokenScope::Readonly => "read_only",
        TokenScope::Admin => "admin",
    }
}

fn is_valid_token_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

#[derive(Debug, Deserialize)]
struct CreateTokenRequest {
    label: String,
    scope: String,
    #[serde(default)]
    ttl_days: Option<u64>,
}

async fn tokens_list_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
) -> Response {
    let caller = match authenticate_bearer_record(&state, peer_ip, &headers) {
        Ok(rec) => rec,
        Err(resp) => return resp,
    };
    if caller.scope != TokenScope::Admin {
        return json_error(StatusCode::FORBIDDEN, "admin token required to list tokens");
    }

    let records = state.tokens.list();
    let items: Vec<Value> = records
        .into_iter()
        .map(|rec| {
            json!({
                "id": rec.id,
                "label": rec.name,
                "scope": token_scope_api_str(rec.scope),
                "created_at": rec.created_at,
                "expires_at": rec.expires_at,
                "revoked": false,
            })
        })
        .collect();
    let mut resp = json_response(
        &json!({
            "ok": true,
            "tokens": items,
        }),
        &headers,
        false,
    );
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

async fn tokens_create_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let caller = match authenticate_bearer_record(&state, peer_ip, &headers) {
        Ok(rec) => rec,
        Err(resp) => return resp,
    };
    if caller.scope != TokenScope::Admin {
        return json_error(
            StatusCode::FORBIDDEN,
            "admin token required to create tokens",
        );
    }
    if is_daemon_read_only(&state) {
        return json_error(
            StatusCode::FORBIDDEN,
            "daemon is running in --read-only mode; token creation rejected",
        );
    }

    let req: CreateTokenRequest = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "invalid JSON body; expected { label, scope, ttl_days? }",
            );
        }
    };

    let label = req.label.trim().to_string();
    if label.is_empty()
        || label.chars().count() > MAX_TOKEN_LABEL_CHARS
        || label.chars().any(char::is_control)
    {
        return json_error(
            StatusCode::BAD_REQUEST,
            "label must be 1..=64 printable characters",
        );
    }

    let scope = match req.scope.trim().to_ascii_lowercase().as_str() {
        "read_only" | "readonly" | "ro" => TokenScope::Readonly,
        "admin" | "rw" => TokenScope::Admin,
        _ => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "scope must be 'read_only' or 'admin'",
            );
        }
    };

    let expires_at = match req.ttl_days {
        None | Some(0) => None,
        Some(days) if days <= MAX_TOKEN_TTL_DAYS => {
            Some(unix_now_secs().saturating_add(days.saturating_mul(86_400)))
        }
        Some(_) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "ttl_days must be between 0 and 3650",
            );
        }
    };

    let _guard = state.token_lock.lock().await;
    if state.tokens.len() >= MAX_STORED_TOKENS {
        return json_error(
            StatusCode::CONFLICT,
            "maximum stored token count reached; revoke unused tokens first",
        );
    }

    let tokens_store = Arc::clone(&state.tokens);
    let created = match tokio::task::spawn_blocking(move || {
        tokens_store.create_token(label, scope, expires_at)
    })
    .await
    {
        Ok(Ok(c)) => c,
        Ok(Err(err)) => {
            tracing::error!(error = %err, "failed to create API token");
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to persist API token",
            );
        }
        Err(_) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "token creation task failed",
            );
        }
    };

    let mut resp = json_response(
        &json!({
            "ok": true,
            "token": created.raw_token,
            "record": {
                "id": created.record.id,
                "label": created.record.name,
                "scope": token_scope_api_str(created.record.scope),
                "created_at": created.record.created_at,
                "expires_at": created.record.expires_at,
            },
        }),
        &headers,
        false,
    );
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

async fn tokens_revoke_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let caller = match authenticate_bearer_record(&state, peer_ip, &headers) {
        Ok(rec) => rec,
        Err(resp) => return resp,
    };
    if caller.scope != TokenScope::Admin {
        return json_error(
            StatusCode::FORBIDDEN,
            "admin token required to revoke tokens",
        );
    }
    if is_daemon_read_only(&state) {
        return json_error(
            StatusCode::FORBIDDEN,
            "daemon is running in --read-only mode; token revocation rejected",
        );
    }
    if !is_valid_token_id(&id) {
        return json_error(StatusCode::BAD_REQUEST, "invalid token id");
    }

    let _guard = state.token_lock.lock().await;
    let existing = state.tokens.list();
    let Some(target) = existing.iter().find(|rec| rec.id == id) else {
        return json_error(StatusCode::NOT_FOUND, "token not found");
    };
    let now = unix_now_secs();
    let active_admins = existing
        .iter()
        .filter(|rec| rec.scope == TokenScope::Admin && !rec.is_expired(now))
        .count();
    if target.scope == TokenScope::Admin && !target.is_expired(now) && active_admins <= 1 {
        return json_error(
            StatusCode::CONFLICT,
            "cannot revoke the sole active admin token; create another admin token first",
        );
    }

    let tokens_store = Arc::clone(&state.tokens);
    let revoke_id = id.clone();
    match tokio::task::spawn_blocking(move || tokens_store.revoke_token(&revoke_id)).await {
        Ok(Ok(true)) => {
            let mut resp = json_response(
                &json!({
                    "ok": true,
                    "revoked": id,
                }),
                &headers,
                false,
            );
            resp.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            resp
        }
        Ok(Ok(false)) => json_error(StatusCode::NOT_FOUND, "token not found"),
        Ok(Err(err)) => {
            tracing::error!(error = %err, "failed to revoke API token");
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to revoke API token",
            )
        }
        Err(_) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "token revocation task failed",
        ),
    }
}

async fn health_handler() -> impl IntoResponse {
    Json(json!({
        "ok": true,
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
    }))
}

async fn schema_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = authenticate_bearer(&state, peer_ip, &headers) {
        return resp;
    }
    json_response(&state.dispatcher.schema(), &headers, true)
}

async fn rpc_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath(method): AxumPath<String>,
    body: Bytes,
) -> Response {
    let scope = match authenticate_bearer(&state, peer_ip, &headers) {
        Ok(scope) => scope,
        Err(resp) => return resp,
    };

    if !state.dispatcher.is_allowed_external(&method) {
        return json_error(
            StatusCode::FORBIDDEN,
            format!("RPC method '{method}' is not allowed over external API"),
        );
    }

    let is_write = state.dispatcher.is_write_method(&method);
    if is_write && scope != TokenScope::Admin {
        return json_error(
            StatusCode::FORBIDDEN,
            "readonly token cannot invoke write RPC",
        );
    }

    let params = if body.iter().all(|b| b.is_ascii_whitespace()) {
        json!({})
    } else {
        match serde_json::from_slice::<Value>(&body) {
            Ok(val) if val.is_object() => val,
            Ok(_) => {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "request body must be a JSON object",
                );
            }
            Err(_) => {
                return json_error(StatusCode::BAD_REQUEST, "invalid JSON request body");
            }
        }
    };

    match state.dispatcher.dispatch(&method, params).await {
        Ok(result) => json_response(&result, &headers, !is_write),
        Err(err) => dispatch_error_response(err),
    }
}

#[derive(Debug, Default, Deserialize)]
struct UploadQuery {
    #[serde(default)]
    name: Option<String>,
}

fn is_valid_safe_filename(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_backup_filename(name: &str) -> bool {
    is_valid_safe_filename(name)
        && (name.ends_with(".tar.gz") || name.ends_with(".tgz") || name.ends_with(".db"))
}

fn should_serve_panel_index_for(dir: &Path, has_panel_html: bool, has_index_html: bool) -> bool {
    has_panel_html && (dir == Path::new("/www") || !has_index_html)
}

fn should_serve_panel_index(dir: &Path) -> bool {
    should_serve_panel_index_for(
        dir,
        dir.join("zora-panel.html").is_file(),
        dir.join("index.html").is_file(),
    )
}

async fn static_not_found() -> Response {
    StatusCode::NOT_FOUND.into_response()
}

async fn panel_root_handler(dir: PathBuf) -> Response {
    let panel_path = dir.join("zora-panel.html");
    if panel_path.is_file() {
        return panel_index_handler(panel_path).await;
    }
    let index_path = dir.join("index.html");
    if index_path.is_file() {
        return panel_index_handler(index_path).await;
    }
    StatusCode::NOT_FOUND.into_response()
}

async fn panel_index_handler(panel_path: PathBuf) -> Response {
    let Ok(Ok(bytes)) = tokio::task::spawn_blocking(move || std::fs::read(&panel_path)).await
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        )
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if let Ok(len_val) = HeaderValue::from_str(&bytes.len().to_string()) {
        builder = builder.header(header::CONTENT_LENGTH, len_val);
    }
    builder
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn upload_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath(kind): AxumPath<String>,
    query: Result<Query<UploadQuery>, QueryRejection>,
    body: Bytes,
) -> Response {
    let scope = match authenticate_bearer(&state, peer_ip, &headers) {
        Ok(scope) => scope,
        Err(resp) => return resp,
    };
    if scope != TokenScope::Admin {
        return json_error(StatusCode::FORBIDDEN, "admin token required for uploads");
    }

    if !matches!(kind.as_str(), "backup" | "feed" | "config") {
        return json_error(StatusCode::BAD_REQUEST, "invalid upload kind");
    }

    let Some(name) = query
        .ok()
        .and_then(|Query(q)| q.name)
        .filter(|n| is_valid_safe_filename(n))
    else {
        return json_error(StatusCode::BAD_REQUEST, "invalid name");
    };

    if body.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "empty upload body");
    }
    if body.len() > MAX_UPLOAD_BODY_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "upload body exceeds 16 MiB limit",
        );
    }

    let Some(state_dir) = state.dispatcher.state_dir() else {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "state directory unavailable",
        );
    };

    let len = body.len();
    let write_name = name.clone();
    // Serialize quota inspection, temp write, and atomic rename so concurrent uploads cannot
    // race past the 32 MiB uploads/ quota.
    let _upload_guard = state.upload_lock.lock().await;
    let res = tokio::task::spawn_blocking(move || -> Result<String, (StatusCode, &'static str)> {
        let uploads_dir = state_dir.join("uploads");
        match std::fs::symlink_metadata(&uploads_dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err((
                        StatusCode::FORBIDDEN,
                        "uploads directory must not be a symlink",
                    ));
                }
                if !meta.is_dir() {
                    return Err((
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "uploads path is not a directory",
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir_all(&uploads_dir).map_err(|_| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "failed to create uploads directory",
                    )
                })?;
                #[cfg(unix)]
                {
                    let _ = std::fs::set_permissions(
                        &uploads_dir,
                        std::fs::Permissions::from_mode(0o755),
                    );
                }
                if std::fs::symlink_metadata(&uploads_dir)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(true)
                {
                    return Err((
                        StatusCode::FORBIDDEN,
                        "uploads directory must not be a symlink",
                    ));
                }
            }
            Err(_) => {
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to inspect uploads directory",
                ));
            }
        }

        let dst = uploads_dir.join(&write_name);
        match std::fs::symlink_metadata(&dst) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err((StatusCode::FORBIDDEN, "upload target must not be a symlink"));
                }
                if !meta.is_file() {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        "upload target is not a regular file",
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to inspect upload target",
                ));
            }
        }

        let mut used_bytes: u64 = 0;
        let entries = std::fs::read_dir(&uploads_dir).map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to scan uploads directory",
            )
        })?;
        for entry in entries.flatten() {
            if entry.file_name() == OsStr::new(&write_name) {
                continue;
            }
            if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
                if meta.file_type().is_file() {
                    used_bytes = used_bytes.saturating_add(meta.len());
                }
            }
        }
        if used_bytes.saturating_add(body.len() as u64) > MAX_UPLOAD_QUOTA_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "upload quota exceeded"));
        }

        let seq = UPLOAD_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = uploads_dir.join(format!(
            ".zora-upload.tmp.{}.{seq}",
            std::process::id()
        ));
        let mut tmp_file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to create temporary upload file",
                )
            })?;
        if tmp_file.write_all(&body).is_err() || tmp_file.flush().is_err() {
            drop(tmp_file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to write upload payload",
            ));
        }
        drop(tmp_file);

        #[cfg(unix)]
        if std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o644)).is_err() {
            let _ = std::fs::remove_file(&tmp_path);
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to set upload permissions",
            ));
        }

        if let Ok(meta) = std::fs::symlink_metadata(&dst) {
            if meta.file_type().is_symlink() {
                let _ = std::fs::remove_file(&tmp_path);
                return Err((StatusCode::FORBIDDEN, "upload target must not be a symlink"));
            }
        }

        if std::fs::rename(&tmp_path, &dst).is_err() {
            let _ = std::fs::remove_file(&tmp_path);
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed to finalize upload file",
            ));
        }

        Ok(dst.to_string_lossy().into_owned())
    })
    .await;

    match res {
        Ok(Ok(dst_str)) => json_response(
            &json!({
                "success": true,
                "ok": true,
                "kind": kind,
                "name": name,
                "path": dst_str,
                "bytes": len,
            }),
            &headers,
            false,
        ),
        Ok(Err((status, msg))) => json_error(status, msg),
        Err(_) => json_error(StatusCode::INTERNAL_SERVER_ERROR, "upload task failed"),
    }
}

async fn backup_download_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath(file): AxumPath<String>,
) -> Response {
    let scope = match authenticate_bearer(&state, peer_ip, &headers) {
        Ok(scope) => scope,
        Err(resp) => return resp,
    };
    if scope != TokenScope::Admin {
        return json_error(
            StatusCode::FORBIDDEN,
            "admin token required for backup download",
        );
    }

    if !is_valid_backup_filename(&file) {
        return json_error(StatusCode::BAD_REQUEST, "invalid backup filename");
    }

    let Some(state_dir) = state.dispatcher.state_dir() else {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "state directory unavailable",
        );
    };

    let read_file = file.clone();
    let res = tokio::task::spawn_blocking(
        move || -> Result<(std::fs::File, u64), (StatusCode, &'static str)> {
            let backups_dir = state_dir.join("backups");
            match std::fs::symlink_metadata(&backups_dir) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err((
                            StatusCode::FORBIDDEN,
                            "backups directory must not be a symlink",
                        ));
                    }
                    if !meta.is_dir() {
                        return Err((StatusCode::NOT_FOUND, "backup file not found"));
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err((StatusCode::NOT_FOUND, "backup file not found"));
                }
                Err(_) => {
                    return Err((StatusCode::FORBIDDEN, "backups directory access denied"));
                }
            }

            let Ok(canon_dir) = std::fs::canonicalize(&backups_dir) else {
                return Err((StatusCode::NOT_FOUND, "backup file not found"));
            };
            let target = backups_dir.join(&read_file);
            match std::fs::symlink_metadata(&target) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err((StatusCode::FORBIDDEN, "backup symlink rejected"));
                    }
                    if !meta.is_file() {
                        return Err((StatusCode::NOT_FOUND, "backup file not found"));
                    }
                    if meta.len() > MAX_BACKUP_DOWNLOAD_BYTES {
                        return Err((
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "backup file exceeds size limit",
                        ));
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err((StatusCode::NOT_FOUND, "backup file not found"));
                }
                Err(_) => {
                    return Err((StatusCode::FORBIDDEN, "backup file access denied"));
                }
            }

            let Ok(canon_target) = std::fs::canonicalize(&target) else {
                return Err((StatusCode::NOT_FOUND, "backup file not found"));
            };
            if !canon_target.starts_with(&canon_dir) || canon_target == canon_dir {
                return Err((
                    StatusCode::FORBIDDEN,
                    "backup path escapes backups directory",
                ));
            }

            let std_file = std::fs::File::open(&canon_target).map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to open backup file",
                )
            })?;
            let fd_meta = std_file.metadata().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to inspect backup file",
                )
            })?;
            if !fd_meta.is_file() {
                return Err((StatusCode::NOT_FOUND, "backup file not found"));
            }
            if fd_meta.len() > MAX_BACKUP_DOWNLOAD_BYTES {
                return Err((
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "backup file exceeds size limit",
                ));
            }
            Ok((std_file, fd_meta.len()))
        },
    )
    .await;

    let (std_file, file_len) = match res {
        Ok(Ok(pair)) => pair,
        Ok(Err((status, msg))) => return json_error(status, msg),
        Err(_) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "backup download task failed",
            );
        }
    };

    let content_type = if file.ends_with(".db") {
        "application/vnd.sqlite3"
    } else {
        "application/gzip"
    };
    let disposition = format!("attachment; filename=\"{file}\"");

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, HeaderValue::from_static(content_type))
        .header(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        )
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(disp_val) = HeaderValue::from_str(&disposition) {
        builder = builder.header(header::CONTENT_DISPOSITION, disp_val);
    }
    if let Ok(len_val) = HeaderValue::from_str(&file_len.to_string()) {
        builder = builder.header(header::CONTENT_LENGTH, len_val);
    }
    let async_file = tokio::fs::File::from_std(std_file);
    let stream = ReaderStream::with_capacity(async_file, BACKUP_STREAM_CHUNK_BYTES);
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn dispatch_error_response(err: crate::RpcDispatchError) -> Response {
    let status = if (400..600).contains(&err.code) {
        StatusCode::from_u16(err.code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    };
    json_error(status, err.message)
}

async fn modules_list_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = authenticate_bearer(&state, peer_ip, &headers) {
        return resp;
    }
    match state.dispatcher.dispatch("module_list", json!({})).await {
        Ok(result) => json_response(&result, &headers, true),
        Err(err) => dispatch_error_response(err),
    }
}

async fn module_status_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(resp) = authenticate_bearer(&state, peer_ip, &headers) {
        return resp;
    }
    match state
        .dispatcher
        .dispatch("module_status", json!({ "id": id }))
        .await
    {
        Ok(result) => json_response(&result, &headers, true),
        Err(err) => dispatch_error_response(err),
    }
}

fn is_valid_module_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 || id.contains("..") {
        return false;
    }
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return false;
    }
    bytes[1..].iter().all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
    })
}

fn is_valid_luci_js_filename(file: &str) -> bool {
    if file.len() <= 3 || file.len() > 128 || !file.ends_with(".js") {
        return false;
    }
    if file.contains("..") || file.contains('/') || file.contains('\\') || file.contains('\0') {
        return false;
    }
    let stem = &file[..file.len() - 3];
    !stem.is_empty()
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

async fn module_luci_asset_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath((id, file)): AxumPath<(String, String)>,
) -> Response {
    if let Err(resp) = authenticate_bearer(&state, peer_ip, &headers) {
        return resp;
    }
    if !is_valid_module_id(&id) {
        return json_error(StatusCode::BAD_REQUEST, "invalid module id");
    }
    if file.contains("..") || file.contains('/') || file.contains('\\') || file.contains('\0') {
        return json_error(
            StatusCode::FORBIDDEN,
            "module LuCI JS path traversal rejected",
        );
    }
    if !is_valid_luci_js_filename(&file) {
        return json_error(
            StatusCode::BAD_REQUEST,
            "module LuCI asset must be a single .js filename",
        );
    }

    let modules_dir = state.luci_modules_dir.clone();
    let read_file = file.clone();
    let res = tokio::task::spawn_blocking(
        move || -> Result<Vec<u8>, (StatusCode, &'static str)> {
            match std::fs::symlink_metadata(&modules_dir) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err((
                            StatusCode::FORBIDDEN,
                            "module LuCI directory must not be a symlink",
                        ));
                    }
                    if !meta.is_dir() {
                        return Err((StatusCode::NOT_FOUND, "module LuCI asset not found"));
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err((StatusCode::NOT_FOUND, "module LuCI asset not found"));
                }
                Err(_) => {
                    return Err((StatusCode::FORBIDDEN, "module LuCI directory access denied"));
                }
            }

            let Ok(canon_dir) = std::fs::canonicalize(&modules_dir) else {
                return Err((StatusCode::NOT_FOUND, "module LuCI asset not found"));
            };
            let target = modules_dir.join(&read_file);
            match std::fs::symlink_metadata(&target) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err((StatusCode::FORBIDDEN, "module LuCI symlink rejected"));
                    }
                    if !meta.is_file() {
                        return Err((StatusCode::NOT_FOUND, "module LuCI asset not found"));
                    }
                    if meta.len() > MAX_MODULE_LUCI_JS_BYTES {
                        return Err((
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "module LuCI asset exceeds 2 MiB limit",
                        ));
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err((StatusCode::NOT_FOUND, "module LuCI asset not found"));
                }
                Err(_) => {
                    return Err((StatusCode::FORBIDDEN, "module LuCI asset access denied"));
                }
            }

            let Ok(canon_target) = std::fs::canonicalize(&target) else {
                return Err((StatusCode::NOT_FOUND, "module LuCI asset not found"));
            };
            if !canon_target.starts_with(&canon_dir) || canon_target == canon_dir {
                return Err((
                    StatusCode::FORBIDDEN,
                    "module LuCI asset path escapes modules directory",
                ));
            }

            let bytes = std::fs::read(&canon_target).map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "failed to read module LuCI asset",
                )
            })?;
            if bytes.len() as u64 > MAX_MODULE_LUCI_JS_BYTES {
                return Err((
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "module LuCI asset exceeds 2 MiB limit",
                ));
            }
            Ok(bytes)
        },
    )
    .await;

    let bytes = match res {
        Ok(Ok(bytes)) => bytes,
        Ok(Err((status, msg))) => return json_error(status, msg),
        Err(_) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "module LuCI asset task failed",
            );
        }
    };

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/javascript; charset=utf-8"),
        )
        .header(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        )
        .header(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(len_val) = HeaderValue::from_str(&bytes.len().to_string()) {
        builder = builder.header(header::CONTENT_LENGTH, len_val);
    }
    builder
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn module_ui_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath((id, raw_path)): AxumPath<(String, String)>,
) -> Response {
    if let Err(resp) = authenticate_bearer(&state, peer_ip, &headers) {
        return resp;
    }

    let ui_root = match state.dispatcher.resolve_module_ui_root(&id) {
        Ok(dir) => dir,
        Err(err) => return dispatch_error_response(err),
    };

    let rel = raw_path.trim_start_matches('/');
    if rel.is_empty() {
        return json_error(StatusCode::NOT_FOUND, "module UI asset not found");
    }
    if rel.contains('\0') || rel.contains('\\') || Path::new(rel).is_absolute() {
        return json_error(StatusCode::FORBIDDEN, "module UI path traversal rejected");
    }
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return json_error(StatusCode::FORBIDDEN, "module UI path traversal rejected");
        }
    }

    let Ok(canon_root) = std::fs::canonicalize(&ui_root) else {
        return json_error(StatusCode::NOT_FOUND, "module UI directory not found");
    };
    if !canon_root.is_dir() {
        return json_error(StatusCode::NOT_FOUND, "module UI directory not found");
    }

    // Walk every component first to reject symlinks escaping `canon_root` with 403
    // even when the symlink points to a non-existent target outside `ui/`.
    let mut cur = canon_root.clone();
    for seg in rel.split('/') {
        cur.push(seg);
        match std::fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    let Ok(canon_link) = std::fs::canonicalize(&cur) else {
                        return json_error(
                            StatusCode::FORBIDDEN,
                            "module UI symlink escape rejected",
                        );
                    };
                    if !canon_link.starts_with(&canon_root) || canon_link == canon_root {
                        return json_error(
                            StatusCode::FORBIDDEN,
                            "module UI symlink escape rejected",
                        );
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return json_error(StatusCode::NOT_FOUND, "module UI asset not found");
            }
            Err(_) => {
                return json_error(StatusCode::FORBIDDEN, "module UI path access denied");
            }
        }
    }

    let candidate = canon_root.join(rel);
    let Ok(canon_target) = std::fs::canonicalize(&candidate) else {
        return json_error(StatusCode::NOT_FOUND, "module UI asset not found");
    };
    if !canon_target.starts_with(&canon_root) || canon_target == canon_root {
        return json_error(StatusCode::FORBIDDEN, "module UI path escapes ui root");
    }
    let Ok(meta) = std::fs::metadata(&canon_target) else {
        return json_error(StatusCode::NOT_FOUND, "module UI asset not found");
    };
    if !meta.is_file() {
        return json_error(StatusCode::NOT_FOUND, "module UI asset not found");
    }
    if meta.len() > MAX_MODULE_UI_FILE_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "module UI asset exceeds size limit",
        );
    }

    let Some(content_type) = module_ui_content_type(&canon_target) else {
        return json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "SVG assets are forbidden in module UIs",
        );
    };

    let read_path = canon_target.clone();
    let Ok(Ok(bytes)) = tokio::task::spawn_blocking(move || std::fs::read(&read_path)).await else {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "failed to read module UI asset",
        );
    };

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, HeaderValue::from_static(content_type))
        .header(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(MODULE_UI_CSP),
        )
        .header(
            header::HeaderName::from_static("allow-csp-from"),
            HeaderValue::from_static("*"),
        )
        .header(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        )
        .header(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        );
    if let Ok(len_val) = HeaderValue::from_str(&bytes.len().to_string()) {
        builder = builder.header(header::CONTENT_LENGTH, len_val);
    }
    builder
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn module_ui_content_type(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html" | "htm") => Some("text/html; charset=utf-8"),
        Some("js" | "mjs") => Some("application/javascript; charset=utf-8"),
        Some("css") => Some("text/css; charset=utf-8"),
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("webp") => Some("image/webp"),
        Some("json") => Some("application/json"),
        Some("svg") => None,
        _ => Some("application/octet-stream"),
    }
}

async fn module_status_action_handler(
    state: State<Arc<ApiState>>,
    peer_ip: PeerIp,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> Response {
    module_action_handler(
        state,
        peer_ip,
        headers,
        AxumPath((id, "status".to_string())),
        body,
    )
    .await
}

async fn module_action_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
    AxumPath((id, action)): AxumPath<(String, String)>,
    body: Bytes,
) -> Response {
    let scope = match authenticate_bearer(&state, peer_ip, &headers) {
        Ok(scope) => scope,
        Err(resp) => return resp,
    };
    let action_params = if body.iter().all(|b| b.is_ascii_whitespace()) {
        json!({})
    } else {
        match serde_json::from_slice::<Value>(&body) {
            Ok(val) if val.is_object() => val,
            Ok(_) => {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "request body must be a JSON object",
                );
            }
            Err(_) => {
                return json_error(StatusCode::BAD_REQUEST, "invalid JSON request body");
            }
        }
    };
    let (method, payload, cacheable) = if scope == TokenScope::Admin {
        (
            "module_write",
            json!({
                "id": id,
                "action": action,
                "params": action_params,
                "_allow_read_for_admin": true,
            }),
            false,
        )
    } else {
        (
            "module_read",
            json!({
                "id": id,
                "action": action,
                "params": action_params,
            }),
            false,
        )
    };
    match state.dispatcher.dispatch(method, payload).await {
        Ok(result) => json_response(&result, &headers, cacheable),
        Err(err) => dispatch_error_response(err),
    }
}

async fn ws_ticket_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    headers: HeaderMap,
) -> Response {
    let scope = match authenticate_bearer(&state, peer_ip, &headers) {
        Ok(scope) => scope,
        Err(resp) => return resp,
    };

    match state.tickets.issue(scope) {
        Ok((ticket, expires_in)) => json_response(
            &json!({
                "ticket": ticket,
                "expires_in": expires_in,
            }),
            &headers,
            false,
        ),
        Err(AuthError::TicketCapacityExceeded) => json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "too many pending WebSocket tickets",
        ),
        Err(_) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "failed to issue WebSocket ticket",
        ),
    }
}

/// Serializes JSON with optional RFC 9110 weak ETag / `304 Not Modified` and transparent
/// `gzip` compression for bodies `>= 1024` bytes.
fn json_response(value: &Value, req_headers: &HeaderMap, enable_etag: bool) -> Response {
    let Ok(bytes) = serde_json::to_vec(value) else {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "failed to serialize JSON response",
        );
    };

    let etag = if enable_etag {
        let tag = compute_weak_etag(&bytes);
        if if_none_match_matches(req_headers, &tag) {
            let mut builder = Response::builder()
                .status(StatusCode::NOT_MODIFIED)
                .header(header::VARY, HeaderValue::from_static("Accept-Encoding"));
            if let Ok(etag_val) = HeaderValue::from_str(&tag) {
                builder = builder.header(header::ETAG, etag_val);
            }
            return builder
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::NOT_MODIFIED.into_response());
        }
        Some(tag)
    } else {
        None
    };

    let (payload, is_gzip) = if bytes.len() >= GZIP_MIN_BYTES && accepts_gzip(req_headers) {
        match gzip_compress(&bytes) {
            Ok(compressed) => (compressed, true),
            Err(_) => (bytes, false),
        }
    } else {
        (bytes, false)
    };

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )
        .header(header::VARY, HeaderValue::from_static("Accept-Encoding"));

    if is_gzip {
        builder = builder.header(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    if let Ok(len_val) = HeaderValue::from_str(&payload.len().to_string()) {
        builder = builder.header(header::CONTENT_LENGTH, len_val);
    }
    if let Some(tag) = etag {
        if let Ok(etag_val) = HeaderValue::from_str(&tag) {
            builder = builder.header(header::ETAG, etag_val);
        }
    }

    builder
        .body(Body::from(payload))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub(crate) fn compute_weak_etag(uncompressed: &[u8]) -> String {
    let digest = Sha256::digest(uncompressed);
    let mut hex = String::with_capacity(16);
    for byte in &digest[..8] {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("W/\"{hex}\"")
}

/// RFC 9110 weak comparison for `If-None-Match` supporting `*` and comma-separated entity-tags.
pub(crate) fn if_none_match_matches(headers: &HeaderMap, current_etag: &str) -> bool {
    let target_opaque = current_etag.strip_prefix("W/").unwrap_or(current_etag);
    for raw in headers.get_all(header::IF_NONE_MATCH) {
        let Ok(val) = raw.to_str() else {
            continue;
        };
        for candidate in split_etag_list(val) {
            let trimmed = candidate.trim();
            if trimmed == "*" {
                return true;
            }
            let opaque = trimmed.strip_prefix("W/").unwrap_or(trimmed);
            if opaque == target_opaque {
                return true;
            }
        }
    }
    false
}

fn split_etag_list(input: &str) -> Vec<&str> {
    let mut items = Vec::new();
    let mut in_quotes = false;
    let mut start = 0;
    for (idx, ch) in input.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            ',' if !in_quotes => {
                items.push(&input[start..idx]);
                start = idx + 1;
            }
            _ => {}
        }
    }
    items.push(&input[start..]);
    items
}

/// Returns `true` if `Accept-Encoding` advertises `gzip` without disabling it (`;q=0` / `;q=0.0`).
pub(crate) fn accepts_gzip(headers: &HeaderMap) -> bool {
    for raw in headers.get_all(header::ACCEPT_ENCODING) {
        let Ok(val) = raw.to_str() else {
            continue;
        };
        for item in val.split(',') {
            let mut parts = item.split(';');
            let coding = parts.next().map(str::trim).unwrap_or("");
            if !coding.eq_ignore_ascii_case("gzip") {
                continue;
            }
            let mut disabled = false;
            for param in parts {
                if let Some((k, v)) = param.split_once('=') {
                    if k.trim().eq_ignore_ascii_case("q") {
                        if let Ok(q) = v.trim().parse::<f32>() {
                            if q <= 0.0 {
                                disabled = true;
                            }
                        }
                    }
                }
            }
            if !disabled {
                return true;
            }
        }
    }
    false
}

fn gzip_compress(data: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(data)?;
    encoder.finish()
}

async fn api_not_found() -> Response {
    json_error(StatusCode::NOT_FOUND, "API endpoint not found")
}

/// Strict CORS middleware: never emits `*`, echoes only exact whitelisted origins with
/// `Vary: Origin`, and answers `OPTIONS` preflight with `204 No Content`.
async fn cors_middleware(
    State(state): State<Arc<ApiState>>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let matched_origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|orig| !orig.is_empty() && *orig != "*")
        .and_then(|orig| {
            state
                .allowed_origins
                .iter()
                .find(|allowed| allowed.as_str() == orig)
                .cloned()
        });

    if req.method() == Method::OPTIONS {
        let mut resp = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::NO_CONTENT.into_response());
        append_vary_origin(resp.headers_mut());
        if let Some(origin) = matched_origin {
            apply_cors_headers(resp.headers_mut(), &origin, true);
        }
        return resp;
    }

    let mut resp = next.run(req).await;
    append_vary_origin(resp.headers_mut());
    if let Some(origin) = matched_origin {
        apply_cors_headers(resp.headers_mut(), &origin, false);
    }
    resp
}

fn apply_cors_headers(headers: &mut HeaderMap, origin: &str, is_preflight: bool) {
    if let Ok(val) = HeaderValue::from_str(origin) {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, val);
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Authorization, Content-Type, If-None-Match"),
        );
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("ETag, Content-Disposition"),
        );
        if is_preflight {
            headers.insert(
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static("600"),
            );
        }
    }
}

fn append_vary_origin(headers: &mut HeaderMap) {
    match headers.get(header::VARY).and_then(|v| v.to_str().ok()) {
        Some(existing) => {
            let has_origin = existing
                .split(',')
                .any(|part| part.trim().eq_ignore_ascii_case("origin"));
            if !has_origin {
                let merged = format!("{existing}, Origin");
                if let Ok(val) = HeaderValue::from_str(&merged) {
                    headers.insert(header::VARY, val);
                }
            }
        }
        None => {
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RpcDispatchError;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    struct MockDispatcher;

    #[async_trait::async_trait]
    impl RpcDispatcher for MockDispatcher {
        fn schema(&self) -> Value {
            json!({
                "methods": ["selfcheck", "ipblock"],
            })
        }

        fn is_allowed_external(&self, method: &str) -> bool {
            matches!(method, "selfcheck" | "ipblock")
        }

        fn is_write_method(&self, method: &str) -> bool {
            matches!(method, "ipblock")
        }

        async fn dispatch(
            &self,
            method: &str,
            params: Value,
        ) -> Result<Value, RpcDispatchError> {
            if params.get("large").and_then(Value::as_bool) == Some(true) {
                let items: Vec<Value> = (0..64)
                    .map(|i| {
                        json!({
                            "id": i,
                            "host": format!("device-{i:02}.lan"),
                            "bytes_in": i * 1024,
                            "bytes_out": i * 512,
                        })
                    })
                    .collect();
                return Ok(json!({
                    "success": true,
                    "method": method,
                    "items": items,
                }));
            }
            Ok(json!({
                "success": true,
                "method": method,
                "params": params,
            }))
        }

        async fn ws_snapshot(&self) -> Value {
            json!({ "ok": true })
        }
    }

    struct TestFixture {
        app: Router,
        state: Arc<ApiState>,
        ro_token: String,
        admin_token: String,
    }

    fn make_fixture(allowed_origins: Vec<String>) -> TestFixture {
        let ro = TokenStore::generate_token("ro", TokenScope::Readonly).expect("ro token");
        let admin = TokenStore::generate_token("admin", TokenScope::Admin).expect("admin token");
        let store = Arc::new(TokenStore::from_records(vec![
            ro.record.clone(),
            admin.record.clone(),
        ]));
        let (ws_tx, _) = broadcast::channel(16);
        let state = Arc::new(ApiState::new(
            Arc::new(MockDispatcher),
            store,
            allowed_origins,
            ws_tx,
            16,
        ));
        let app = build_router(Arc::clone(&state), None);
        TestFixture {
            app,
            state,
            ro_token: ro.raw_token,
            admin_token: admin.raw_token,
        }
    }

    async fn read_json(resp: Response) -> Value {
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        serde_json::from_slice(&bytes).expect("valid json body")
    }

    #[tokio::test]
    async fn health_is_public_and_minimal() {
        let fx = make_fixture(vec![]);
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/health")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["ok"], json!(true));
        assert_eq!(body["service"], json!("zorad"));
        assert_eq!(body["version"], json!(env!("CARGO_PKG_VERSION")));
    }

    #[tokio::test]
    async fn rpc_auth_scope_and_internal_allowlist_enforcement() {
        let fx = make_fixture(vec![]);

        // 1. Missing token -> 401
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // 2. Invalid token -> 401
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, "Bearer zora_tok_invalid")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // 3. Readonly token calling write method -> 403
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/ipblock")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"ip":"1.2.3.4"}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let body = read_json(resp).await;
        assert_eq!(body["success"], json!(false));

        // 4. Any token (even admin) calling blocked internal methods (tick, honkpoll) -> 403
        for internal in ["tick", "honkpoll"] {
            let req = Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/rpc/{internal}"))
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
                .body(Body::empty())
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "method {internal}");
        }

        // 5. Valid readonly token calling read method -> 200 (both empty and JSON object body)
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["success"], json!(true));
        assert_eq!(body["method"], json!("selfcheck"));
        assert_eq!(body["params"], json!({}));

        // 6. Admin token calling write method with JSON object -> 200
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/ipblock")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"ip":"1.2.3.4"}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["params"]["ip"], json!("1.2.3.4"));

        // 7. GET /api/v1/schema requires valid Bearer token
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["methods"], json!(["selfcheck", "ipblock"]));
    }

    #[tokio::test]
    async fn rate_limiter_returns_429_on_eleventh_attempt() {
        let fx = make_fixture(vec![]);

        for i in 0..10 {
            let req = Request::builder()
                .method(Method::POST)
                .uri("/api/v1/rpc/selfcheck")
                .header(header::AUTHORIZATION, "Bearer zora_tok_bad")
                .body(Body::empty())
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::UNAUTHORIZED,
                "attempt {} should be 401",
                i + 1
            );
        }

        // 11th attempt must be rejected with 429 Too Many Requests.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn cors_strict_origin_whitelist_and_preflight() {
        // Even if "*" were supplied, normalize_origins strips it.
        let fx = make_fixture(vec![
            "*".to_string(),
            "https://panel.example.com".to_string(),
        ]);

        // Unallowed origin receives NO Access-Control-Allow-Origin header.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/health")
            .header(header::ORIGIN, "https://evil.example")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());

        // Whitelisted origin gets exact echo + Vary: Origin.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/health")
            .header(header::ORIGIN, "https://panel.example.com")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("https://panel.example.com")
        );
        assert_eq!(
            resp.headers()
                .get(header::VARY)
                .and_then(|v| v.to_str().ok()),
            Some("Origin")
        );

        // OPTIONS preflight for whitelisted origin -> 204 + exact ACAO + Vary: Origin.
        let req = Request::builder()
            .method(Method::OPTIONS)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::ORIGIN, "https://panel.example.com")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("https://panel.example.com")
        );
        assert_eq!(
            resp.headers()
                .get(header::VARY)
                .and_then(|v| v.to_str().ok()),
            Some("Origin")
        );
    }

    #[tokio::test]
    async fn ws_security_rejects_query_token_bad_origin_and_enforces_single_use_ticket() {
        let fx = make_fixture(vec!["https://panel.example.com".to_string()]);

        // 1. ?token= in query string must be rejected with 400 Bad Request.
        let req = Request::builder()
            .method(Method::GET)
            .uri(format!("/api/v1/ws?token={}", fx.ro_token))
            .header(header::HOST, "127.0.0.1:9530")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Bad Origin header on /api/v1/ws must be rejected with 403 Forbidden (anti-CSWSH).
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/ws")
            .header(header::HOST, "127.0.0.1:9530")
            .header(header::ORIGIN, "https://evil.example")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // 3. POST /api/v1/ws-ticket issues a single-use ticket (expires_in=30) that succeeds once
        // and fails on second consume.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/ws-ticket")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["expires_in"], json!(30));
        let ticket = body["ticket"].as_str().expect("ticket string");
        assert!(!ticket.is_empty());

        assert_eq!(fx.state.tickets.consume(ticket), Some(TokenScope::Readonly));
        assert_eq!(fx.state.tickets.consume(ticket), None);
    }

    #[tokio::test]
    async fn http_gzip_compresses_large_json_and_respects_threshold_and_accept_encoding() {
        use flate2::read::GzDecoder;
        use std::io::Read as _;

        let fx = make_fixture(vec!["https://panel.example.com".to_string()]);

        // 1. Large body (>= 1024 B) + Accept-Encoding: gzip -> compressed with gzip + Vary header.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header(header::ACCEPT_ENCODING, "br, gzip;q=0.9")
            .header(header::ORIGIN, "https://panel.example.com")
            .body(Body::from(r#"{"large":true}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_ENCODING)
                .and_then(|v| v.to_str().ok()),
            Some("gzip")
        );
        let vary = resp
            .headers()
            .get(header::VARY)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(vary.contains("Accept-Encoding"), "Vary was: {vary}");
        assert!(vary.contains("Origin"), "Vary was: {vary}");
        let declared_len: usize = resp
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse().ok())
            .expect("Content-Length header");

        let compressed = resp
            .into_body()
            .collect()
            .await
            .expect("collect gzip body")
            .to_bytes();
        assert_eq!(compressed.len(), declared_len);

        let mut decoder = GzDecoder::new(compressed.as_ref());
        let mut decompressed = Vec::new();
        decoder
            .read_to_end(&mut decompressed)
            .expect("valid gzip stream");
        assert!(decompressed.len() >= GZIP_MIN_BYTES);
        assert!(compressed.len() < decompressed.len());
        let parsed: Value = serde_json::from_slice(&decompressed).expect("valid JSON");
        assert_eq!(parsed["success"], json!(true));
        assert_eq!(parsed["items"].as_array().map(Vec::len), Some(64));

        // 2. Large body with Accept-Encoding: identity / gzip;q=0 / gzip;q=0.000 -> uncompressed.
        for ae in ["identity", "gzip;q=0", "gzip;q=0.0", "deflate, gzip; q=0.000"] {
            let req = Request::builder()
                .method(Method::POST)
                .uri("/api/v1/rpc/selfcheck")
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
                .header(header::ACCEPT_ENCODING, ae)
                .body(Body::from(r#"{"large":true}"#))
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "Accept-Encoding: {ae}");
            assert!(
                resp.headers().get(header::CONTENT_ENCODING).is_none(),
                "must not compress for Accept-Encoding: {ae}"
            );
            let body = read_json(resp).await;
            assert_eq!(body["items"].as_array().map(Vec::len), Some(64));
        }

        // 3. Small body (< 1024 B) even with Accept-Encoding: gzip -> uncompressed.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header(header::ACCEPT_ENCODING, "gzip")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(header::CONTENT_ENCODING).is_none());
        let body = read_json(resp).await;
        assert_eq!(body["method"], json!("selfcheck"));
    }

    #[tokio::test]
    async fn http_weak_etag_and_if_none_match_304_on_schema_and_readonly_rpc() {
        let fx = make_fixture(vec![]);

        // 1. GET /api/v1/schema emits weak ETag W/"<16hex>" and Vary: Accept-Encoding, Origin.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let schema_etag = resp
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("schema ETag")
            .to_string();
        assert!(schema_etag.starts_with("W/\"") && schema_etag.ends_with('"'));
        assert_eq!(schema_etag.len(), 20); // W/" + 16 hex + "
        assert_eq!(
            resp.headers()
                .get(header::VARY)
                .and_then(|v| v.to_str().ok()),
            Some("Accept-Encoding, Origin")
        );

        // 2. Weak comparison variants (exact weak, strong form, comma list, *) all return 304.
        let strong_form = schema_etag.strip_prefix("W/").unwrap().to_string();
        let list_form = format!("W/\"deadbeef00000000\", {schema_etag}");
        for inm in [schema_etag.as_str(), strong_form.as_str(), list_form.as_str(), "*"] {
            let req = Request::builder()
                .method(Method::GET)
                .uri("/api/v1/schema")
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
                .header(header::IF_NONE_MATCH, inm)
                .body(Body::empty())
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::NOT_MODIFIED, "INM={inm}");
            assert_eq!(
                resp.headers()
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok()),
                Some(schema_etag.as_str())
            );
            assert_eq!(
                resp.headers()
                    .get(header::VARY)
                    .and_then(|v| v.to_str().ok()),
                Some("Accept-Encoding, Origin")
            );
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            assert!(bytes.is_empty(), "304 response must have empty body");
        }

        // 3. Mismatched If-None-Match returns 200 OK with body.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header(header::IF_NONE_MATCH, "W/\"0000000000000000\"")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["methods"], json!(["selfcheck", "ipblock"]));

        // 4. Read-only POST /api/v1/rpc/{method} returns ETag (preserved with gzip) and 304 on match.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header(header::ACCEPT_ENCODING, "gzip")
            .body(Body::from(r#"{"large":true}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_ENCODING)
                .and_then(|v| v.to_str().ok()),
            Some("gzip")
        );
        let rpc_etag = resp
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("read-only RPC ETag")
            .to_string();

        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/selfcheck")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header(header::ACCEPT_ENCODING, "gzip")
            .header(header::IF_NONE_MATCH, &rpc_etag)
            .body(Body::from(r#"{"large":true}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            resp.headers()
                .get(header::ETAG)
                .and_then(|v| v.to_str().ok()),
            Some(rpc_etag.as_str())
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(bytes.is_empty());

        // 5. Write RPC never emits ETag and never short-circuits with 304.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/ipblock")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .header(header::IF_NONE_MATCH, "*")
            .body(Body::from(r#"{"ip":"1.2.3.4"}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(header::ETAG).is_none());
    }

    #[tokio::test]
    async fn module_broker_routes_enforce_auth_scope_and_json_body() {
        let fx = make_fixture(vec![]);

        // 1. Unauthenticated request to /api/v1/modules rejected with 401.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // 2. Readonly GET /api/v1/modules dispatches module_list with weak ETag.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(header::ETAG).is_some());
        let body = read_json(resp).await;
        assert_eq!(body["method"], "module_list");

        // 3. Readonly GET /api/v1/modules/{id}/status dispatches module_status.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/zora.autodirect/status")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["method"], "module_status");
        assert_eq!(body["params"]["id"], "zora.autodirect");

        // 4. Readonly POST /api/v1/modules/{id}/{action} routes to module_read.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/modules/zora.autodirect/view")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::from(r#"{"limit":10}"#))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["method"], "module_read");
        assert_eq!(body["params"]["id"], "zora.autodirect");
        assert_eq!(body["params"]["action"], "view");
        assert_eq!(body["params"]["params"]["limit"], 10);

        // 5. Admin POST /api/v1/modules/{id}/{action} routes to module_write with admin read fallback.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/modules/zora.autodirect/run")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["method"], "module_write");
        assert_eq!(body["params"]["_allow_read_for_admin"], true);

        // 6. Non-object JSON body rejected with 400.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/modules/zora.autodirect/run")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::from("[1,2,3]"))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn module_ui_sandbox_serves_assets_with_csp_and_rejects_traversal() {
        struct UiMockDispatcher {
            ui_root: PathBuf,
        }

        #[async_trait::async_trait]
        impl RpcDispatcher for UiMockDispatcher {
            fn schema(&self) -> Value {
                json!({})
            }
            fn is_allowed_external(&self, _method: &str) -> bool {
                false
            }
            fn is_write_method(&self, _method: &str) -> bool {
                false
            }
            async fn dispatch(
                &self,
                _method: &str,
                _params: Value,
            ) -> Result<Value, RpcDispatchError> {
                Err(RpcDispatchError::new(403, "forbidden"))
            }
            async fn ws_snapshot(&self) -> Value {
                json!({})
            }
            fn resolve_module_ui_root(&self, id: &str) -> Result<PathBuf, RpcDispatchError> {
                match id {
                    "zora.demo" => Ok(self.ui_root.clone()),
                    "zora.disabled" => Err(RpcDispatchError::new(403, "module is disabled")),
                    "zora.unsigned" => Err(RpcDispatchError::new(403, "module is unsigned")),
                    _ => Err(RpcDispatchError::new(404, "unknown module")),
                }
            }
        }

        let base = std::env::temp_dir().join(format!(
            "zora-api-mod-ui-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        let ui_root = base.join("modules/zora.demo/ui");
        std::fs::create_dir_all(ui_root.join("sub")).unwrap();
        std::fs::write(ui_root.join("index.html"), "<h1>Hello</h1>").unwrap();
        std::fs::write(ui_root.join("sub/app.js"), "console.log(1);").unwrap();
        std::fs::write(ui_root.join("icon.svg"), "<svg></svg>").unwrap();
        std::fs::write(base.join("secret.txt"), "TOP_SECRET").unwrap();
        #[cfg(unix)]
        {
            let _ = std::os::unix::fs::symlink(
                base.join("secret.txt"),
                ui_root.join("escape.html"),
            );
        }

        let ro = TokenStore::generate_token("ro", TokenScope::Readonly).expect("ro token");
        let store = Arc::new(TokenStore::from_records(vec![ro.record.clone()]));
        let (ws_tx, _) = broadcast::channel(8);
        let state = Arc::new(ApiState::new(
            Arc::new(UiMockDispatcher {
                ui_root: ui_root.clone(),
            }),
            store,
            vec![],
            ws_tx,
            8,
        ));
        let app = build_router(Arc::clone(&state), None);

        // 1. Valid UI HTML serves with exact CSP, Allow-CSP-From, nosniff, and no-referrer.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/zora.demo/ui/index.html")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/html; charset=utf-8")
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some(MODULE_UI_CSP)
        );
        assert_eq!(
            resp.headers()
                .get("allow-csp-from")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            resp.headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp.headers()
                .get(header::REFERRER_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("no-referrer")
        );
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"<h1>Hello</h1>");

        // 2. Nested JS file serves with application/javascript; charset=utf-8.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/zora.demo/ui/sub/app.js")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/javascript; charset=utf-8")
        );

        // 3. Path traversal attempts (%2e%2e) rejected with 403 Forbidden.
        for bad_uri in [
            "/api/v1/modules/zora.demo/ui/%2e%2e/%2e%2e/%2e%2e/secret.txt",
            "/api/v1/modules/zora.demo/ui/sub/%2e%2e/%2e%2e/%2e%2e/secret.txt",
            "/api/v1/modules/zora.demo/ui/..%5csecret.txt",
        ] {
            let req = Request::builder()
                .method(Method::GET)
                .uri(bad_uri)
                .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "uri={bad_uri}");
        }

        // 4. Symlink escaping ui/ root rejected with 403 Forbidden.
        #[cfg(unix)]
        {
            let req = Request::builder()
                .method(Method::GET)
                .uri("/api/v1/modules/zora.demo/ui/escape.html")
                .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        }

        // 5. Disabled / unsigned module rejected with 403; missing asset returns 404.
        for forbidden_mod in ["zora.disabled", "zora.unsigned"] {
            let req = Request::builder()
                .method(Method::GET)
                .uri(format!("/api/v1/modules/{forbidden_mod}/ui/index.html"))
                .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "mod={forbidden_mod}");
        }
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/zora.demo/ui/missing.html")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // 6. SVG assets are banned in module UIs (415 Unsupported Media Type).
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/zora.demo/ui/icon.svg")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

        let _ = std::fs::remove_dir_all(&base);
    }

    struct StateDirMockDispatcher {
        state_dir: PathBuf,
    }

    #[async_trait::async_trait]
    impl RpcDispatcher for StateDirMockDispatcher {
        fn schema(&self) -> Value {
            json!({})
        }
        fn is_allowed_external(&self, _method: &str) -> bool {
            false
        }
        fn is_write_method(&self, _method: &str) -> bool {
            false
        }
        async fn dispatch(
            &self,
            _method: &str,
            _params: Value,
        ) -> Result<Value, RpcDispatchError> {
            Err(RpcDispatchError::new(403, "forbidden"))
        }
        async fn ws_snapshot(&self) -> Value {
            json!({})
        }
        fn state_dir(&self) -> Option<PathBuf> {
            Some(self.state_dir.clone())
        }
    }

    fn make_state_fixture(
        state_dir: PathBuf,
        allowed_origins: Vec<String>,
        web_dir: Option<PathBuf>,
    ) -> TestFixture {
        let ro = TokenStore::generate_token("ro", TokenScope::Readonly).expect("ro token");
        let admin = TokenStore::generate_token("admin", TokenScope::Admin).expect("admin token");
        let store = Arc::new(TokenStore::from_records(vec![
            ro.record.clone(),
            admin.record.clone(),
        ]));
        let (ws_tx, _) = broadcast::channel(8);
        let state = Arc::new(ApiState::new(
            Arc::new(StateDirMockDispatcher { state_dir }),
            store,
            allowed_origins,
            ws_tx,
            8,
        ));
        let app = build_router(Arc::clone(&state), web_dir);
        TestFixture {
            app,
            state,
            ro_token: ro.raw_token,
            admin_token: admin.raw_token,
        }
    }

    #[tokio::test]
    async fn upload_endpoint_enforces_admin_validation_and_quota() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-upload-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let fx = make_state_fixture(base.clone(), vec![], None);

        // 1. Missing token -> 401; readonly token -> 403.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/feed?name=list.txt")
            .body(Body::from("hello"))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/feed?name=list.txt")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::from("hello"))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // 2. Invalid upload kind -> 400.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/unknown?name=list.txt")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::from("hello"))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = read_json(resp).await;
        assert_eq!(body["error"], json!("invalid upload kind"));

        // 3. Invalid or missing filename -> 400.
        let long_name = format!("{}.txt", "a".repeat(61));
        for uri in [
            "/api/v1/upload/config",
            "/api/v1/upload/config?name=.hidden",
            "/api/v1/upload/config?name=..%2Fescape.json",
            "/api/v1/upload/config?name=sub%2Ffile.json",
            &format!("/api/v1/upload/config?name={long_name}"),
        ] {
            let req = Request::builder()
                .method(Method::POST)
                .uri(uri)
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
                .body(Body::from("data"))
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
            let body = read_json(resp).await;
            assert_eq!(body["error"], json!("invalid name"), "uri={uri}");
        }

        // 4. Empty body -> 400.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/backup?name=empty.tar.gz")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 5. Payload > 1 MiB (outer RPC limit) succeeds under 16 MiB route override and sets 0644.
        let big_payload = vec![b'Z'; 2 * 1024 * 1024];
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/feed?name=big-feed.txt")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::from(big_payload.clone()))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["success"], json!(true));
        assert_eq!(body["ok"], json!(true));
        assert_eq!(body["kind"], json!("feed"));
        assert_eq!(body["name"], json!("big-feed.txt"));
        assert_eq!(body["bytes"], json!(big_payload.len()));
        let written_path = base.join("uploads").join("big-feed.txt");
        assert_eq!(
            body["path"],
            json!(written_path.to_string_lossy().as_ref())
        );
        assert_eq!(std::fs::read(&written_path).unwrap().len(), big_payload.len());
        #[cfg(unix)]
        {
            let mode = std::fs::metadata(&written_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o644);
        }

        // 6. 32 MiB total quota enforced across other files, but overwriting an existing file excludes its old size.
        let filler_path = base.join("uploads").join("filler.bin");
        let filler = std::fs::File::create(&filler_path).unwrap();
        filler.set_len(29 * 1024 * 1024).unwrap();
        drop(filler);

        // Current usage: 2 MiB (big-feed.txt) + 29 MiB (filler.bin) = 31 MiB.
        // Adding a new 2 MiB file -> 33 MiB > 32 MiB -> 413.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/backup?name=over-quota.tar.gz")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::from(vec![b'X'; 2 * 1024 * 1024]))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let body = read_json(resp).await;
        assert_eq!(body["error"], json!("upload quota exceeded"));

        // Overwriting filler.bin (29 MiB excluded) with 2 MiB -> 2 + 2 = 4 MiB <= 32 MiB -> 200.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/upload/backup?name=filler.bin")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::from(vec![b'Y'; 2 * 1024 * 1024]))
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 7. Symlink target inside uploads/ rejected with 403.
        #[cfg(unix)]
        {
            let outside = base.join("outside.txt");
            std::fs::write(&outside, "secret").unwrap();
            std::os::unix::fs::symlink(&outside, base.join("uploads").join("sym.txt")).unwrap();
            let req = Request::builder()
                .method(Method::POST)
                .uri("/api/v1/upload/config?name=sym.txt")
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
                .body(Body::from("overwrite"))
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
            assert_eq!(std::fs::read_to_string(&outside).unwrap(), "secret");
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn backup_download_serves_valid_archive_and_rejects_traversal_or_readonly() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-backup-dl-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        let backups_dir = base.join("backups");
        std::fs::create_dir_all(&backups_dir).unwrap();
        std::fs::write(backups_dir.join("snap-1.tar.gz"), b"GZIP_ARCHIVE_DATA").unwrap();
        std::fs::write(backups_dir.join("history.db"), b"SQLITE_DB_DATA").unwrap();
        std::fs::write(base.join("secret.tar.gz"), b"OUTSIDE_SECRET").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                base.join("secret.tar.gz"),
                backups_dir.join("escape.tar.gz"),
            )
            .unwrap();
        }

        let fx = make_state_fixture(
            base.clone(),
            vec!["https://panel.example.com".to_string()],
            None,
        );

        // 1. Missing token -> 401; readonly token -> 403.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/backup/download/snap-1.tar.gz")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/backup/download/snap-1.tar.gz")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // 2. Bad extension or path traversal rejected with 400.
        for bad in [
            "/api/v1/backup/download/notes.txt",
            "/api/v1/backup/download/..%2Fsecret.tar.gz",
            "/api/v1/backup/download/.hidden.tar.gz",
        ] {
            let req = Request::builder()
                .method(Method::GET)
                .uri(bad)
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
                .body(Body::empty())
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={bad}");
        }

        // 3. Symlink escape inside backups/ rejected with 403; missing file returns 404.
        #[cfg(unix)]
        {
            let req = Request::builder()
                .method(Method::GET)
                .uri("/api/v1/backup/download/escape.tar.gz")
                .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
                .body(Body::empty())
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        }

        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/backup/download/missing.tar.gz")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // 4. Valid .tar.gz download returns attachment headers + exposes Content-Disposition via CORS.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/backup/download/snap-1.tar.gz")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .header(header::ORIGIN, "https://panel.example.com")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/gzip")
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok()),
            Some("attachment; filename=\"snap-1.tar.gz\"")
        );
        assert_eq!(
            resp.headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_EXPOSE_HEADERS)
                .and_then(|v| v.to_str().ok()),
            Some("ETag, Content-Disposition")
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&bytes[..], b"GZIP_ARCHIVE_DATA");

        // 5. Valid .db download returns application/vnd.sqlite3.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/backup/download/history.db")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/vnd.sqlite3")
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok()),
            Some("attachment; filename=\"history.db\"")
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&bytes[..], b"SQLITE_DB_DATA");

        // 6. Multi-chunk (> 64 KiB) backup streams completely with exact Content-Length.
        let large_payload: Vec<u8> = (0..(192 * 1024 + 13)).map(|i| (i % 251) as u8).collect();
        std::fs::write(backups_dir.join("multi-chunk.tgz"), &large_payload).unwrap();
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/backup/download/multi-chunk.tgz")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.admin_token))
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let expected_len = large_payload.len().to_string();
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some(expected_len.as_str())
        );
        let streamed = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(streamed.as_ref(), large_payload.as_slice());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn web_dir_serves_zora_panel_html_at_root_without_clobbering_index_html() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-webdir-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);

        // Case 1: Built-in panel directory with zora-panel.html and no index.html -> GET / serves zora-panel.html.
        let panel_dir = base.join("panel-only");
        std::fs::create_dir_all(&panel_dir).unwrap();
        std::fs::write(panel_dir.join("zora-panel.html"), "<html>ZORA_PANEL</html>").unwrap();
        std::fs::write(panel_dir.join("app.js"), "console.log('zora');").unwrap();

        let fx_panel = make_state_fixture(base.clone(), vec![], Some(panel_dir.clone()));
        let req = Request::builder()
            .method(Method::GET)
            .uri("/")
            .body(Body::empty())
            .unwrap();
        let resp = fx_panel.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/html; charset=utf-8")
        );
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache")
        );
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"<html>ZORA_PANEL</html>");

        let req = Request::builder()
            .method(Method::GET)
            .uri("/app.js")
            .body(Body::empty())
            .unwrap();
        let resp = fx_panel.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"console.log('zora');");

        // Case 2: Custom third-party panel dir with its own index.html -> GET / serves index.html, not clobbered.
        let custom_dir = base.join("custom-spa");
        std::fs::create_dir_all(&custom_dir).unwrap();
        std::fs::write(custom_dir.join("index.html"), "<html>CUSTOM_SPA</html>").unwrap();
        std::fs::write(custom_dir.join("zora-panel.html"), "<html>ZORA_PANEL</html>").unwrap();

        let fx_custom = make_state_fixture(base.clone(), vec![], Some(custom_dir.clone()));
        let req = Request::builder()
            .method(Method::GET)
            .uri("/")
            .body(Body::empty())
            .unwrap();
        let resp = fx_custom.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"<html>CUSTOM_SPA</html>");

        // Case 3: OpenWrt /www still prioritizes zora-panel.html even when /www/index.html exists.
        assert!(should_serve_panel_index_for(Path::new("/www"), true, true));
        assert!(!should_serve_panel_index_for(
            Path::new("/www"),
            false,
            true
        ));
        assert!(!should_serve_panel_index_for(&custom_dir, true, true));
        assert!(should_serve_panel_index_for(&panel_dir, true, false));

        // Case 4: ApiConfigFile parses optional web_dir field cleanly.
        let cfg_path = base.join("api_config.json");
        std::fs::write(&cfg_path, r#"{"web_dir":"/srv/community-panel"}"#).unwrap();
        let loaded = ApiConfigFile::load(&cfg_path).expect("load api_config");
        assert_eq!(loaded.web_dir.as_deref(), Some("/srv/community-panel"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn trusted_proxy_xff_isolates_rate_limits_and_ignores_untrusted_peers() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-trusted-proxy-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let proxies_path = base.join("trusted_proxies.json");
        std::fs::write(
            &proxies_path,
            r#"{
                "127.0.0.1": true,
                "10.10.0.0/24": {"enabled": true, "note": "lan proxy"},
                "192.168.99.5": {"enabled": false}
            }"#,
        )
        .unwrap();

        let fx = make_state_fixture(base.clone(), vec![], None);

        // 1. Direct unit checks for ProxyCidr / rightmost untrusted hop / disabled entries.
        let mut hdrs = HeaderMap::new();
        hdrs.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.1.1.1, 198.51.100.10, 10.10.0.5"),
        );
        // Peer 127.0.0.1 is trusted; rightmost hop 10.10.0.5 is also trusted CIDR -> picks 198.51.100.10.
        assert_eq!(
            fx.state
                .resolve_client_ip(IpAddr::V4(Ipv4Addr::LOCALHOST), &hdrs),
            "198.51.100.10".parse::<IpAddr>().unwrap()
        );
        // Peer 192.168.99.5 is disabled -> X-Forwarded-For ignored.
        assert_eq!(
            fx.state
                .resolve_client_ip("192.168.99.5".parse().unwrap(), &hdrs),
            "192.168.99.5".parse::<IpAddr>().unwrap()
        );
        // Unlisted peer -> X-Forwarded-For ignored.
        assert_eq!(
            fx.state
                .resolve_client_ip("203.0.113.7".parse().unwrap(), &hdrs),
            "203.0.113.7".parse::<IpAddr>().unwrap()
        );
        // X-Real-IP fallback when X-Forwarded-For is absent.
        let mut real_hdrs = HeaderMap::new();
        real_hdrs.insert("x-real-ip", HeaderValue::from_static("198.51.100.44"));
        assert_eq!(
            fx.state
                .resolve_client_ip(IpAddr::V4(Ipv4Addr::LOCALHOST), &real_hdrs),
            "198.51.100.44".parse::<IpAddr>().unwrap()
        );

        // 2. End-to-end HTTP rate-limit isolation behind trusted proxy 127.0.0.1:
        // Client A fails 10 times (spoofing leftmost XFF doesn't bypass because rightmost untrusted hop is used).
        for _ in 0..10 {
            let req = Request::builder()
                .method(Method::GET)
                .uri("/api/v1/schema")
                .header(header::AUTHORIZATION, "Bearer zora_tok_bad")
                .header("x-forwarded-for", "8.8.8.8, 198.51.100.11")
                .body(Body::empty())
                .unwrap();
            let resp = fx.app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        }

        // Client A's 11th request is 429 even with a valid token and a different spoofed leftmost IP.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header("x-forwarded-for", "9.9.9.9, 198.51.100.11")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);

        // Client B behind the same trusted proxy is NOT rate-limited.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {}", fx.ro_token))
            .header("x-forwarded-for", "198.51.100.22")
            .body(Body::empty())
            .unwrap();
        let resp = fx.app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 3. Disabling 127.0.0.1 on disk takes effect immediately on next request.
        std::fs::write(&proxies_path, r#"{"127.0.0.1":{"enabled":false}}"#).unwrap();
        assert_eq!(
            fx.state
                .resolve_client_ip(IpAddr::V4(Ipv4Addr::LOCALHOST), &hdrs),
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn concurrent_uploads_serialized_and_cannot_exceed_quota() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-upload-race-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let fx = make_state_fixture(base.clone(), vec![], None);

        let chunk = vec![b'Q'; 12 * 1024 * 1024]; // 3 x 12 MiB = 36 MiB > 32 MiB cap
        let send_one = |name: &'static str| {
            let app = fx.app.clone();
            let token = fx.admin_token.clone();
            let data = chunk.clone();
            async move {
                let req = Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/v1/upload/backup?name={name}"))
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::from(data))
                    .unwrap();
                app.oneshot(req).await.unwrap().status()
            }
        };

        let (s1, s2, s3) = tokio::join!(
            send_one("race-1.bin"),
            send_one("race-2.bin"),
            send_one("race-3.bin")
        );
        let statuses = [s1, s2, s3];
        assert_eq!(
            statuses.iter().filter(|&&s| s == StatusCode::OK).count(),
            2,
            "statuses={statuses:?}"
        );
        assert_eq!(
            statuses
                .iter()
                .filter(|&&s| s == StatusCode::PAYLOAD_TOO_LARGE)
                .count(),
            1,
            "statuses={statuses:?}"
        );

        let total: u64 = std::fs::read_dir(base.join("uploads"))
            .unwrap()
            .flatten()
            .filter_map(|e| std::fs::metadata(e.path()).ok())
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .sum();
        assert!(
            total <= MAX_UPLOAD_QUOTA_BYTES,
            "uploads total {total} exceeded quota {MAX_UPLOAD_QUOTA_BYTES}"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn module_luci_asset_serves_valid_js_and_rejects_traversal_non_js_and_symlinks() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-mod-luci-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        let mods_dir = base.join("modules");
        std::fs::create_dir_all(mods_dir.join("sub")).unwrap();
        std::fs::write(
            mods_dir.join("ap_ssh.js"),
            "'use strict';\nconsole.log('ap_ssh');\n",
        )
        .unwrap();
        std::fs::write(mods_dir.join("sub/nested.js"), "console.log('nested');").unwrap();
        std::fs::write(mods_dir.join("style.css"), "body{}").unwrap();
        std::fs::write(base.join("secret.js"), "console.log('SECRET');").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("secret.js"), mods_dir.join("escape.js")).unwrap();
        }
        // Oversized (> 2 MiB) JS file
        let big = vec![b'a'; (MAX_MODULE_LUCI_JS_BYTES as usize) + 16];
        std::fs::write(mods_dir.join("oversized.js"), &big).unwrap();

        let ro = TokenStore::generate_token("ro", TokenScope::Readonly).expect("ro token");
        let store = Arc::new(TokenStore::from_records(vec![ro.record.clone()]));
        let (ws_tx, _) = broadcast::channel(8);
        let state = Arc::new(
            ApiState::new(Arc::new(MockDispatcher), store, vec![], ws_tx, 8)
                .with_luci_modules_dir(mods_dir.clone()),
        );
        let app = build_router(Arc::clone(&state), None);

        // 1. Missing auth -> 401.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/ap_ssh/luci/ap_ssh.js")
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // 2. Valid JS asset -> 200 with exact headers and body.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/ap_ssh/luci/ap_ssh.js")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/javascript; charset=utf-8")
        );
        assert_eq!(
            resp.headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"'use strict';\nconsole.log('ap_ssh');\n");

        // 3. Traversal & nested subdirectories -> 403 Forbidden.
        for bad_uri in [
            "/api/v1/modules/ap_ssh/luci/%2e%2e/secret.js",
            "/api/v1/modules/ap_ssh/luci/sub/nested.js",
            "/api/v1/modules/ap_ssh/luci/..%5csecret.js",
            "/api/v1/modules/ap_ssh/luci/foo..bar.js",
        ] {
            let req = Request::builder()
                .method(Method::GET)
                .uri(bad_uri)
                .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "uri={bad_uri}");
        }

        // 4. Non-.js files & invalid module IDs -> 400 Bad Request.
        for bad_uri in [
            "/api/v1/modules/ap_ssh/luci/style.css",
            "/api/v1/modules/ap_ssh/luci/.js",
            "/api/v1/modules/ap_ssh/luci/icon.svg",
            "/api/v1/modules/INVALID_UPPER/luci/ap_ssh.js",
        ] {
            let req = Request::builder()
                .method(Method::GET)
                .uri(bad_uri)
                .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={bad_uri}");
        }

        // 5. Symlink rejected with 403 Forbidden.
        #[cfg(unix)]
        {
            let req = Request::builder()
                .method(Method::GET)
                .uri("/api/v1/modules/ap_ssh/luci/escape.js")
                .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        }

        // 6. Oversized (> 2 MiB) -> 413 Payload Too Large; missing file -> 404 Not Found.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/ap_ssh/luci/oversized.js")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);

        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/modules/ap_ssh/luci/missing.js")
            .header(header::AUTHORIZATION, format!("Bearer {}", ro.raw_token))
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn token_management_endpoints_list_create_revoke_enforce_admin_and_readonly_mode() {
        let base = std::env::temp_dir().join(format!(
            "zora-api-tokens-http-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let tokens_path = base.join("api_tokens.json");

        let seed_admin =
            TokenStore::create_token_in_file(&tokens_path, "seed-admin", TokenScope::Admin)
                .expect("seed admin");
        let seed_ro =
            TokenStore::create_token_in_file(&tokens_path, "seed-ro", TokenScope::Readonly)
                .expect("seed ro");

        let store = Arc::new(TokenStore::load_readonly(&tokens_path).expect("load store"));
        let (ws_tx, _) = broadcast::channel(8);
        let state = Arc::new(ApiState::new(
            Arc::new(MockDispatcher),
            Arc::clone(&store),
            vec!["https://panel.example.com".to_string()],
            ws_tx,
            8,
        ));
        let app = build_router(Arc::clone(&state), None);

        // 1. Read-only token gets 403 on GET / POST / DELETE /api/v1/tokens.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/tokens")
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_ro.raw_token),
            )
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/tokens")
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_ro.raw_token),
            )
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"label":"nope","scope":"read_only"}"#))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        let req = Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v1/tokens/{}", seed_ro.record.id))
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_ro.raw_token),
            )
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        // 2. Admin GET /api/v1/tokens redacts raw token and SHA-256 hash.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/tokens")
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_admin.raw_token),
            )
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["ok"], json!(true));
        let raw_json = body.to_string();
        assert!(!raw_json.contains(&seed_admin.raw_token));
        assert!(!raw_json.contains(&seed_admin.record.sha256_hex));
        assert!(!raw_json.contains("sha256_hex"));
        let tokens = body["tokens"].as_array().expect("tokens array");
        assert_eq!(tokens.len(), 2);

        // 3. Admin cannot revoke sole active Admin token (409 Conflict).
        let req = Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v1/tokens/{}", seed_admin.record.id))
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_admin.raw_token),
            )
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::CONFLICT);

        // 4. Admin POST /api/v1/tokens creates a new read_only token with TTL; new token works immediately.
        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/tokens")
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_admin.raw_token),
            )
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                r#"{"label":"wallboard-tv","scope":"read_only","ttl_days":30}"#,
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let created = read_json(resp).await;
        assert_eq!(created["ok"], json!(true));
        let new_raw = created["token"].as_str().expect("plaintext token").to_string();
        assert!(new_raw.starts_with(crate::TOKEN_PREFIX));
        let new_id = created["record"]["id"].as_str().expect("token id").to_string();
        assert_eq!(created["record"]["label"], json!("wallboard-tv"));
        assert_eq!(created["record"]["scope"], json!("read_only"));
        assert!(created["record"]["expires_at"].as_u64().is_some());

        // Plaintext token must never appear on disk.
        let on_disk = std::fs::read_to_string(&tokens_path).expect("read disk tokens");
        assert!(!on_disk.contains(&new_raw));

        // New token authenticates immediately on /api/v1/schema, and is forbidden on write RPC.
        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {new_raw}"))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::OK
        );

        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/rpc/ipblock")
            .header(header::AUTHORIZATION, format!("Bearer {new_raw}"))
            .body(Body::from(r#"{"ip":"1.2.3.4"}"#))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        // 5. Revoking new token immediately invalidates it.
        let req = Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v1/tokens/{new_id}"))
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_admin.raw_token),
            )
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let revoked = read_json(resp).await;
        assert_eq!(revoked["ok"], json!(true));
        assert_eq!(revoked["revoked"], json!(new_id));

        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/schema")
            .header(header::AUTHORIZATION, format!("Bearer {new_raw}"))
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );

        // 6. --read-only daemon rejects POST / DELETE /api/v1/tokens with 403.
        struct ReadOnlyMockDispatcher;
        #[async_trait::async_trait]
        impl RpcDispatcher for ReadOnlyMockDispatcher {
            fn schema(&self) -> Value {
                json!({ "read_only": true, "methods": {} })
            }
            fn is_allowed_external(&self, _method: &str) -> bool {
                false
            }
            fn is_write_method(&self, _method: &str) -> bool {
                false
            }
            async fn dispatch(
                &self,
                _method: &str,
                _params: Value,
            ) -> Result<Value, RpcDispatchError> {
                Err(RpcDispatchError::new(403, "read-only"))
            }
            async fn ws_snapshot(&self) -> Value {
                json!({})
            }
        }
        let (ws_tx2, _) = broadcast::channel(8);
        let ro_state = Arc::new(ApiState::new(
            Arc::new(ReadOnlyMockDispatcher),
            Arc::clone(&store),
            vec![],
            ws_tx2,
            8,
        ));
        let ro_app = build_router(ro_state, None);

        let req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/tokens")
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_admin.raw_token),
            )
            .body(Body::from(r#"{"label":"blocked","scope":"read_only"}"#))
            .unwrap();
        assert_eq!(
            ro_app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        let req = Request::builder()
            .method(Method::DELETE)
            .uri(format!("/api/v1/tokens/{}", seed_ro.record.id))
            .header(
                header::AUTHORIZATION,
                format!("Bearer {}", seed_admin.raw_token),
            )
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            ro_app.clone().oneshot(req).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
