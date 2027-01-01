use std::net::IpAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::sync::broadcast;

use crate::auth::TokenScope;
use crate::router::{json_error, retry_after_429, ApiState, PeerIp};
use crate::WsBroadcastTick;

pub const FIRST_FRAME_AUTH_TIMEOUT: Duration = Duration::from_secs(3);
pub const WS_CLOSE_UNAUTHORIZED: u16 = 4001;
pub const WS_CLOSE_CAPACITY: u16 = 1013;
pub const WS_FULL_CHECKPOINT_INTERVAL: u32 = 30;
pub const WS_MAX_MESSAGE_BYTES: usize = 64 * 1024;
pub const WS_MAX_FRAME_BYTES: usize = 64 * 1024;
pub const DEFAULT_MAX_WS_PREAUTH: usize = 8;

/// Computes an RFC 7396 JSON Merge Patch transforming `prev` into `curr`.
///
/// Unchanged keys are omitted, removed keys are emitted as `null`, nested objects are diffed
/// recursively, and changed primitives/arrays replace the prior value wholesale.
pub fn compute_json_delta(prev: &Value, curr: &Value) -> Value {
    match (prev, curr) {
        (Value::Object(prev_map), Value::Object(curr_map)) => {
            let mut patch = Map::new();
            for (k, v_curr) in curr_map {
                match prev_map.get(k) {
                    None => {
                        patch.insert(k.clone(), v_curr.clone());
                    }
                    Some(v_prev) if v_prev == v_curr => {}
                    Some(v_prev) if v_prev.is_object() && v_curr.is_object() => {
                        let nested = compute_json_delta(v_prev, v_curr);
                        if !nested.as_object().is_some_and(Map::is_empty) {
                            patch.insert(k.clone(), nested);
                        }
                    }
                    Some(_) => {
                        patch.insert(k.clone(), v_curr.clone());
                    }
                }
            }
            for k in prev_map.keys() {
                if !curr_map.contains_key(k) {
                    patch.insert(k.clone(), Value::Null);
                }
            }
            Value::Object(patch)
        }
        _ => curr.clone(),
    }
}

fn serialize_full_frame(seq: u64, data: &Value) -> Option<String> {
    serde_json::to_string(&json!({
        "type": "telemetry",
        "mode": "full",
        "seq": seq,
        "data": data,
    }))
    .ok()
}

fn serialize_delta_frame(seq: u64, base_seq: u64, patch: &Value) -> Option<String> {
    serde_json::to_string(&json!({
        "type": "telemetry",
        "mode": "delta",
        "seq": seq,
        "base_seq": base_seq,
        "patch": patch,
    }))
    .ok()
}

/// Atomic RAII guard enforcing `max_ws_clients`.
pub struct WsClientGuard {
    counter: Arc<AtomicUsize>,
}

impl WsClientGuard {
    pub fn try_acquire(counter: Arc<AtomicUsize>, max: usize) -> Option<Self> {
        let mut current = counter.load(Ordering::Acquire);
        loop {
            if current >= max {
                return None;
            }
            match counter.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(Self { counter }),
                Err(actual) => current = actual,
            }
        }
    }
}

impl Drop for WsClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Deserialize)]
struct FirstFrameAuth {
    #[serde(rename = "type")]
    msg_type: String,
    token: String,
}

enum FirstFrameError {
    Unauthorized,
    Closed,
}

enum WsAuthState {
    Authenticated {
        scope: TokenScope,
        guard: WsClientGuard,
    },
    PendingFirstFrame {
        preauth_guard: WsClientGuard,
    },
}

/// Parses WS query parameters. Returns `Err(())` if `?token=` is present (forbidden so callers
/// never leak permanent Bearer tokens into proxy/access logs).
pub(crate) fn parse_ws_query(query: Option<&str>) -> Result<Option<String>, ()> {
    let mut ticket = None;
    let Some(q) = query else {
        return Ok(None);
    };
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, val) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        if key.eq_ignore_ascii_case("token") {
            return Err(());
        }
        if key == "ticket" && !val.is_empty() {
            ticket = Some(val.to_string());
        }
    }
    Ok(ticket)
}

/// Blocks CSWSH: when an `Origin` header is present and does not match `Host` same-origin, it
/// must exactly match an entry in `allowed_origins` (wildcards are never accepted).
pub(crate) fn is_ws_origin_allowed(headers: &HeaderMap, allowed_origins: &[String]) -> bool {
    let Some(raw_origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    let Ok(origin) = raw_origin.to_str() else {
        return false;
    };
    let origin = origin.trim();
    if origin.is_empty() || origin.eq_ignore_ascii_case("null") || origin == "*" {
        return false;
    }

    if is_same_origin_with_host(origin, headers) {
        return true;
    }

    allowed_origins
        .iter()
        .any(|allowed| allowed != "*" && allowed == origin)
}

fn is_same_origin_with_host(origin: &str, headers: &HeaderMap) -> bool {
    let Some(host_val) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let host = host_val.trim();
    if host.is_empty() {
        return false;
    }

    let Some((scheme, authority)) = origin.split_once("://") else {
        return false;
    };
    let default_port = if scheme.eq_ignore_ascii_case("http") {
        "80"
    } else if scheme.eq_ignore_ascii_case("https") {
        "443"
    } else {
        return false;
    };

    // Reject path/query/userinfo confusion (e.g. http://127.0.0.1:9530@evil.com).
    if authority.is_empty()
        || authority
            .bytes()
            .any(|b| matches!(b, b'/' | b'?' | b'#' | b'@' | b' ' | b'\t' | b'\r' | b'\n'))
    {
        return false;
    }

    if authority.eq_ignore_ascii_case(host) {
        return true;
    }

    let auth_with_default = format!("{authority}:{default_port}");
    let host_with_default = format!("{host}:{default_port}");
    auth_with_default.eq_ignore_ascii_case(host) || authority.eq_ignore_ascii_case(&host_with_default)
}

pub async fn ws_handler(
    State(state): State<Arc<ApiState>>,
    PeerIp(peer_ip): PeerIp,
    uri: Uri,
    headers: HeaderMap,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let ticket_opt = match parse_ws_query(uri.query()) {
        Ok(t) => t,
        Err(()) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                "permanent Bearer token is forbidden in query string; use ?ticket= or first-frame auth",
            );
        }
    };

    if !is_ws_origin_allowed(&headers, &state.allowed_origins) {
        return json_error(StatusCode::FORBIDDEN, "WebSocket Origin not allowed");
    }

    let client_ip = state.resolve_client_ip(peer_ip, &headers);
    if state.rate_limiter.is_limited(client_ip) {
        return retry_after_429(state.rate_limiter.window_secs());
    }

    let ws = match ws {
        Ok(ws) => ws
            .max_message_size(WS_MAX_MESSAGE_BYTES)
            .max_frame_size(WS_MAX_FRAME_BYTES),
        Err(rej) => return rej.into_response(),
    };

    let auth_state = if let Some(ticket) = ticket_opt {
        let Some(scope) = state.tickets.consume(&ticket) else {
            state.rate_limiter.record_failure(client_ip);
            return json_error(
                StatusCode::UNAUTHORIZED,
                "invalid or expired WebSocket ticket",
            );
        };
        let Some(guard) =
            WsClientGuard::try_acquire(Arc::clone(&state.ws_clients), state.max_ws_clients)
        else {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "maximum WebSocket client limit reached",
            );
        };
        WsAuthState::Authenticated { scope, guard }
    } else {
        // First-frame auth uses a separate small pre-auth pool so unauthenticated handshakes
        // cannot starve authenticated WebSocket client slots.
        let Some(preauth_guard) =
            WsClientGuard::try_acquire(Arc::clone(&state.ws_preauth), state.max_ws_preauth)
        else {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "too many pending WebSocket authentications",
            );
        };
        WsAuthState::PendingFirstFrame { preauth_guard }
    };

    ws.on_upgrade(move |socket| handle_ws_connection(socket, state, client_ip, auth_state))
}

async fn handle_ws_connection(
    mut socket: WebSocket,
    state: Arc<ApiState>,
    client_ip: IpAddr,
    auth_state: WsAuthState,
) {
    let (scope, _guard) = match auth_state {
        WsAuthState::Authenticated { scope, guard } => (scope, guard),
        WsAuthState::PendingFirstFrame { preauth_guard } => {
            let scope = match tokio::time::timeout(
                FIRST_FRAME_AUTH_TIMEOUT,
                recv_first_auth_frame(&mut socket, &state),
            )
            .await
            {
                Ok(Ok(scope)) => scope,
                Ok(Err(FirstFrameError::Closed)) => return,
                Ok(Err(FirstFrameError::Unauthorized)) | Err(_) => {
                    state.rate_limiter.record_failure(client_ip);
                    let _ = socket
                        .send(Message::Close(Some(CloseFrame {
                            code: WS_CLOSE_UNAUTHORIZED,
                            reason: "unauthorized".into(),
                        })))
                        .await;
                    return;
                }
            };
            drop(preauth_guard);
            let Some(guard) =
                WsClientGuard::try_acquire(Arc::clone(&state.ws_clients), state.max_ws_clients)
            else {
                let _ = socket
                    .send(Message::Close(Some(CloseFrame {
                        code: WS_CLOSE_CAPACITY,
                        reason: "maximum WebSocket client limit reached".into(),
                    })))
                    .await;
                return;
            };
            (scope, guard)
        }
    };

    let auth_ok = serde_json::json!({
        "type": "auth_ok",
        "scope": scope.as_str(),
    })
    .to_string();
    if socket.send(Message::Text(auth_ok.into())).await.is_err() {
        return;
    }

    let mut rx = state.ws_tx.subscribe();
    let mut delta_enabled = true;
    let mut want_1s = false;
    let mut last_sent: Option<(u64, Arc<Value>)> = None;
    let mut ticks_since_full: u32 = 0;
    let mut force_full = true;

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(WsBroadcastTick { seq, snapshot }) => {
                        if want_1s {
                            state.dispatcher.note_live_demand(true);
                        }
                        let send_full = force_full
                            || !delta_enabled
                            || last_sent.is_none()
                            || ticks_since_full >= WS_FULL_CHECKPOINT_INTERVAL;

                        if send_full {
                            if let Some(payload) = serialize_full_frame(seq, &snapshot) {
                                if socket.send(Message::Text(payload.into())).await.is_err() {
                                    break;
                                }
                                last_sent = Some((seq, snapshot));
                                ticks_since_full = 0;
                                force_full = false;
                            }
                        } else if let Some((base_seq, prev)) = &last_sent {
                            let patch = compute_json_delta(prev, &snapshot);
                            if let Some(payload) = serialize_delta_frame(seq, *base_seq, &patch) {
                                if socket.send(Message::Text(payload.into())).await.is_err() {
                                    break;
                                }
                                last_sent = Some((seq, snapshot));
                                ticks_since_full += 1;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::debug!(skipped, "ws subscriber lagged; forcing full checkpoint on next tick");
                        force_full = true;
                        continue;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Ping(data))) => {
                        if socket.send(Message::Pong(data)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Text(text))) => {
                        let Ok(val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        match val.get("type").and_then(Value::as_str) {
                            Some("resync") => {
                                force_full = true;
                                let cached = state
                                    .latest_ws_tick
                                    .read()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .clone();
                                let (seq, snapshot) = match cached {
                                    Some(tick) => (tick.seq, tick.snapshot),
                                    None => {
                                        let seq = last_sent.as_ref().map(|(s, _)| *s).unwrap_or(0);
                                        let snap = Arc::new(state.dispatcher.ws_snapshot().await);
                                        (seq, snap)
                                    }
                                };
                                if let Some(payload) = serialize_full_frame(seq, &snapshot) {
                                    if socket.send(Message::Text(payload.into())).await.is_err() {
                                        break;
                                    }
                                    last_sent = Some((seq, snapshot));
                                    ticks_since_full = 0;
                                    force_full = false;
                                }
                            }
                            Some("subscribe") => {
                                if let Some(delta) = val.get("delta").and_then(Value::as_bool) {
                                    if !delta || delta != delta_enabled {
                                        delta_enabled = delta;
                                        force_full = true;
                                    }
                                }
                                let want_flag = val
                                    .get("want_1s")
                                    .and_then(Value::as_bool)
                                    .or_else(|| {
                                        val.get("interval")
                                            .and_then(Value::as_u64)
                                            .map(|v| v == 1)
                                    })
                                    .or_else(|| {
                                        val.get("poll_sec")
                                            .and_then(Value::as_u64)
                                            .map(|v| v == 1)
                                    })
                                    .or_else(|| {
                                        val.get("sample_sec")
                                            .and_then(Value::as_u64)
                                            .map(|v| v == 1)
                                    });
                                if let Some(flag) = want_flag {
                                    want_1s = flag;
                                    if flag {
                                        state.dispatcher.note_live_demand(true);
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}

async fn recv_first_auth_frame(
    socket: &mut WebSocket,
    state: &ApiState,
) -> Result<TokenScope, FirstFrameError> {
    while let Some(frame) = socket.recv().await {
        match frame {
            Ok(Message::Text(text)) => {
                let raw: &str = &text;
                let parsed: FirstFrameAuth =
                    serde_json::from_str(raw).map_err(|_| FirstFrameError::Unauthorized)?;
                if parsed.msg_type != "auth" {
                    return Err(FirstFrameError::Unauthorized);
                }
                let record = state
                    .tokens
                    .verify_bearer(&parsed.token)
                    .ok_or(FirstFrameError::Unauthorized)?;
                return Ok(record.scope);
            }
            Ok(Message::Ping(data)) => {
                if socket.send(Message::Pong(data)).await.is_err() {
                    return Err(FirstFrameError::Closed);
                }
            }
            Ok(Message::Pong(_)) => {}
            Ok(Message::Close(_)) | Err(_) => return Err(FirstFrameError::Closed),
            Ok(Message::Binary(_)) => return Err(FirstFrameError::Unauthorized),
        }
    }
    Err(FirstFrameError::Closed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn query_parser_rejects_token_and_extracts_ticket() {
        assert!(parse_ws_query(Some("token=zora_tok_secret")).is_err());
        assert!(parse_ws_query(Some("foo=1&TOKEN=zora_tok_secret")).is_err());
        assert_eq!(parse_ws_query(Some("ticket=abc123")), Ok(Some("abc123".into())));
        assert_eq!(parse_ws_query(None), Ok(None));
    }

    #[test]
    fn origin_validation_blocks_cswsh_and_allows_same_or_whitelisted() {
        let allowed = vec!["https://panel.example.com".to_string()];

        // Missing Origin (non-browser client) is allowed.
        let headers = HeaderMap::new();
        assert!(is_ws_origin_allowed(&headers, &allowed));

        // Same-origin with Host is allowed even when allowed_origins is empty.
        let mut same = HeaderMap::new();
        same.insert(header::HOST, HeaderValue::from_static("127.0.0.1:9530"));
        same.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://127.0.0.1:9530"),
        );
        assert!(is_ws_origin_allowed(&same, &[]));

        // Whitelisted cross-origin is allowed.
        let mut wl = HeaderMap::new();
        wl.insert(header::HOST, HeaderValue::from_static("127.0.0.1:9530"));
        wl.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://panel.example.com"),
        );
        assert!(is_ws_origin_allowed(&wl, &allowed));

        // Unallowed cross-origin is blocked.
        let mut evil = HeaderMap::new();
        evil.insert(header::HOST, HeaderValue::from_static("127.0.0.1:9530"));
        evil.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://evil.example"),
        );
        assert!(!is_ws_origin_allowed(&evil, &allowed));

        // Authority confusion attack is blocked.
        let mut spoof = HeaderMap::new();
        spoof.insert(header::HOST, HeaderValue::from_static("127.0.0.1:9530"));
        spoof.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://127.0.0.1:9530@evil.example"),
        );
        assert!(!is_ws_origin_allowed(&spoof, &allowed));

        // Origin: null is blocked.
        let mut null_orig = HeaderMap::new();
        null_orig.insert(header::HOST, HeaderValue::from_static("127.0.0.1:9530"));
        null_orig.insert(header::ORIGIN, HeaderValue::from_static("null"));
        assert!(!is_ws_origin_allowed(&null_orig, &allowed));
    }

    #[test]
    fn client_guard_enforces_max_and_releases_on_drop() {
        let counter = Arc::new(AtomicUsize::new(0));
        let g1 = WsClientGuard::try_acquire(Arc::clone(&counter), 2).expect("slot 1");
        let g2 = WsClientGuard::try_acquire(Arc::clone(&counter), 2).expect("slot 2");
        assert!(WsClientGuard::try_acquire(Arc::clone(&counter), 2).is_none());
        drop(g1);
        let g3 = WsClientGuard::try_acquire(Arc::clone(&counter), 2).expect("slot freed");
        assert_eq!(counter.load(Ordering::Acquire), 2);
        drop(g2);
        drop(g3);
        assert_eq!(counter.load(Ordering::Acquire), 0);
    }

    /// RFC 7396 JSON Merge Patch apply helper for roundtrip verification.
    fn apply_json_delta(base: &mut Value, patch: &Value) {
        let Some(patch_map) = patch.as_object() else {
            *base = patch.clone();
            return;
        };
        if !base.is_object() {
            *base = Value::Object(Map::new());
        }
        let base_map = base.as_object_mut().expect("base is object");
        for (k, v) in patch_map {
            if v.is_null() {
                base_map.remove(k);
            } else if v.is_object() {
                let entry = base_map
                    .entry(k.clone())
                    .or_insert_with(|| Value::Object(Map::new()));
                apply_json_delta(entry, v);
            } else {
                base_map.insert(k.clone(), v.clone());
            }
        }
    }

    #[test]
    fn compute_json_delta_roundtrip_nested_objects_deletions_and_arrays() {
        let prev = json!({
            "unchanged": "same",
            "counter": 1,
            "removed": "bye",
            "nested": {
                "keep": true,
                "edit": 10,
                "drop_me": "gone",
                "deep": { "a": 1, "b": 2 }
            },
            "tags": ["a", "b"],
            "was_obj": { "x": 1 },
            "was_prim": 42
        });

        let curr = json!({
            "unchanged": "same",
            "counter": 2,
            "added": "hello",
            "nested": {
                "keep": true,
                "edit": 20,
                "added_nested": [1, 2, 3],
                "deep": { "a": 1, "b": 2 }
            },
            "tags": ["a", "c"],
            "was_obj": "now-string",
            "was_prim": { "y": 2 }
        });

        let delta = compute_json_delta(&prev, &curr);
        let delta_obj = delta.as_object().expect("delta is object");
        assert!(!delta_obj.contains_key("unchanged"));
        assert_eq!(delta_obj.get("counter"), Some(&json!(2)));
        assert_eq!(delta_obj.get("added"), Some(&json!("hello")));
        assert_eq!(delta_obj.get("removed"), Some(&Value::Null));
        let nested = delta_obj["nested"].as_object().expect("nested delta");
        assert!(!nested.contains_key("keep"));
        assert!(!nested.contains_key("deep"));
        assert_eq!(nested.get("edit"), Some(&json!(20)));
        assert_eq!(nested.get("drop_me"), Some(&Value::Null));
        assert_eq!(delta_obj.get("tags"), Some(&json!(["a", "c"])));

        let mut reconstructed = prev.clone();
        apply_json_delta(&mut reconstructed, &delta);
        assert_eq!(reconstructed, curr);

        // Identical objects produce an empty patch `{}` and roundtrip cleanly.
        let empty = compute_json_delta(&curr, &curr);
        assert_eq!(empty, json!({}));
        let mut same = curr.clone();
        apply_json_delta(&mut same, &empty);
        assert_eq!(same, curr);

        // Non-object root replaces wholesale.
        let prim_delta = compute_json_delta(&json!([1, 2]), &json!([3, 4]));
        assert_eq!(prim_delta, json!([3, 4]));
        let mut arr = json!([1, 2]);
        apply_json_delta(&mut arr, &prim_delta);
        assert_eq!(arr, json!([3, 4]));
    }

    struct DummyDispatcher;

    #[async_trait::async_trait]
    impl crate::RpcDispatcher for DummyDispatcher {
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
        ) -> Result<Value, crate::RpcDispatchError> {
            Err(crate::RpcDispatchError::new(403, "forbidden"))
        }
        async fn ws_snapshot(&self) -> Value {
            json!({ "fallback": true })
        }
    }

    struct TestWsClient {
        stream: tokio::net::TcpStream,
        buf: Vec<u8>,
    }

    impl TestWsClient {
        async fn connect(addr: std::net::SocketAddr, path: &str) -> Self {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};

            let mut stream = tokio::net::TcpStream::connect(addr)
                .await
                .expect("tcp connect");
            let req = format!(
                "GET {path} HTTP/1.1\r\n\
                 Host: {addr}\r\n\
                 Upgrade: websocket\r\n\
                 Connection: Upgrade\r\n\
                 Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
                 Sec-WebSocket-Version: 13\r\n\r\n"
            );
            stream.write_all(req.as_bytes()).await.expect("write upgrade");

            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            let header_end = loop {
                let n = stream.read(&mut tmp).await.expect("read upgrade");
                assert!(n > 0, "eof during ws upgrade");
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let head = std::str::from_utf8(&buf[..header_end]).expect("utf8 headers");
            assert!(head.starts_with("HTTP/1.1 101"), "unexpected response: {head}");
            let leftover = buf.split_off(header_end);
            Self {
                stream,
                buf: leftover,
            }
        }

        async fn read_exact_buffered(&mut self, n: usize) -> Vec<u8> {
            use tokio::io::AsyncReadExt;

            let mut tmp = [0u8; 2048];
            while self.buf.len() < n {
                let read = tokio::time::timeout(Duration::from_secs(3), self.stream.read(&mut tmp))
                    .await
                    .expect("ws read timed out")
                    .expect("ws read io error");
                assert!(read > 0, "unexpected ws EOF");
                self.buf.extend_from_slice(&tmp[..read]);
            }
            let rest = self.buf.split_off(n);
            std::mem::replace(&mut self.buf, rest)
        }

        async fn recv_json(&mut self) -> Value {
            let hdr = self.read_exact_buffered(2).await;
            let opcode = hdr[0] & 0x0f;
            assert_eq!(opcode, 1, "expected text frame, got opcode {opcode}");
            let len7 = (hdr[1] & 0x7f) as usize;
            let len = match len7 {
                126 => {
                    let ext = self.read_exact_buffered(2).await;
                    u16::from_be_bytes([ext[0], ext[1]]) as usize
                }
                127 => {
                    let ext = self.read_exact_buffered(8).await;
                    u64::from_be_bytes(ext.try_into().unwrap()) as usize
                }
                other => other,
            };
            let payload = self.read_exact_buffered(len).await;
            serde_json::from_slice(&payload).expect("valid JSON ws frame")
        }

        async fn send_text(&mut self, text: &str) {
            self.send_text_raw(text).await.expect("write ws text");
        }

        async fn send_text_raw(&mut self, text: &str) -> std::io::Result<()> {
            use tokio::io::AsyncWriteExt;

            let bytes = text.as_bytes();
            let mask = [0x12u8, 0x34, 0x56, 0x78];
            let mut frame = Vec::with_capacity(bytes.len() + 14);
            frame.push(0x81); // FIN + text opcode
            if bytes.len() < 126 {
                frame.push(0x80 | (bytes.len() as u8));
            } else if bytes.len() <= u16::MAX as usize {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
            } else {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
            }
            frame.extend_from_slice(&mask);
            for (i, b) in bytes.iter().enumerate() {
                frame.push(b ^ mask[i % 4]);
            }
            self.stream.write_all(&frame).await
        }

        async fn try_connect_status(addr: std::net::SocketAddr, path: &str) -> u16 {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};

            let mut stream = tokio::net::TcpStream::connect(addr)
                .await
                .expect("tcp connect");
            let req = format!(
                "GET {path} HTTP/1.1\r\n\
                 Host: {addr}\r\n\
                 Upgrade: websocket\r\n\
                 Connection: Upgrade\r\n\
                 Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
                 Sec-WebSocket-Version: 13\r\n\r\n"
            );
            stream.write_all(req.as_bytes()).await.expect("write upgrade");

            let mut buf = Vec::new();
            let mut tmp = [0u8; 1024];
            loop {
                let n = stream.read(&mut tmp).await.expect("read upgrade");
                assert!(n > 0, "eof during ws upgrade");
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let head = std::str::from_utf8(&buf).expect("utf8 headers");
            let first_line = head.lines().next().expect("status line");
            first_line
                .split_whitespace()
                .nth(1)
                .expect("status code")
                .parse::<u16>()
                .expect("numeric status")
        }
    }

    #[tokio::test]
    async fn ws_delta_protocol_resync_opt_out_and_30_tick_checkpoint() {
        use std::net::{Ipv4Addr, SocketAddr};

        let tok = crate::TokenStore::generate_token("ro", TokenScope::Readonly).expect("token");
        let store = Arc::new(crate::TokenStore::from_records(vec![tok.record]));
        let (ws_tx, _) = broadcast::channel::<WsBroadcastTick>(64);
        let state = Arc::new(ApiState::new(
            Arc::new(DummyDispatcher),
            store,
            vec![],
            ws_tx.clone(),
            16,
        ));
        let (ticket, _) = state.tickets.issue(TokenScope::Readonly).expect("ticket");

        let app = crate::build_router(Arc::clone(&state), None);
        let listener = tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });

        let mut client = TestWsClient::connect(addr, &format!("/api/v1/ws?ticket={ticket}")).await;
        let auth_ok = client.recv_json().await;
        assert_eq!(auth_ok["type"], json!("auth_ok"));

        let push_tick = |seq: u64, snap: Value| {
            let tick = WsBroadcastTick {
                seq,
                snapshot: Arc::new(snap),
            };
            {
                let mut guard = state.latest_ws_tick.write().unwrap();
                *guard = Some(tick.clone());
            }
            ws_tx.send(tick).expect("broadcast tick");
        };

        // Tick 1 -> mode: "full", seq: 1
        let snap1 = json!({
            "static": "router",
            "traffic": { "rx": 100, "tx": 50 },
            "ephemeral": "remove-next"
        });
        push_tick(1, snap1.clone());
        let f1 = client.recv_json().await;
        assert_eq!(f1["type"], json!("telemetry"));
        assert_eq!(f1["mode"], json!("full"));
        assert_eq!(f1["seq"], json!(1));
        assert_eq!(f1["data"], snap1);

        // Tick 2 -> mode: "delta", seq: 2, base_seq: 1, patch reconstructs snap2
        let snap2 = json!({
            "static": "router",
            "traffic": { "rx": 250, "tx": 50 }
        });
        push_tick(2, snap2.clone());
        let f2 = client.recv_json().await;
        assert_eq!(f2["mode"], json!("delta"));
        assert_eq!(f2["seq"], json!(2));
        assert_eq!(f2["base_seq"], json!(1));
        assert!(f2["patch"].get("static").is_none());
        assert_eq!(f2["patch"]["ephemeral"], Value::Null);
        let mut state_view = snap1.clone();
        apply_json_delta(&mut state_view, &f2["patch"]);
        assert_eq!(state_view, snap2);

        // Client sends {"type":"resync"} -> immediate mode: "full" with latest cached snapshot
        client.send_text(r#"{"type":"resync"}"#).await;
        let f_resync = client.recv_json().await;
        assert_eq!(f_resync["mode"], json!("full"));
        assert_eq!(f_resync["seq"], json!(2));
        assert_eq!(f_resync["data"], snap2);

        // 30 delta ticks (seq 3..=32), then seq 33 must automatically emit a mode: "full" checkpoint.
        for seq in 3..=(2 + u64::from(WS_FULL_CHECKPOINT_INTERVAL)) {
            let snap = json!({
                "static": "router",
                "traffic": { "rx": seq * 100, "tx": 50 }
            });
            push_tick(seq, snap.clone());
            let frame = client.recv_json().await;
            assert_eq!(frame["mode"], json!("delta"), "seq={seq}");
            assert_eq!(frame["seq"], json!(seq));
            assert_eq!(frame["base_seq"], json!(seq - 1));
            apply_json_delta(&mut state_view, &frame["patch"]);
            assert_eq!(state_view, snap);
        }

        let checkpoint_seq = 3 + u64::from(WS_FULL_CHECKPOINT_INTERVAL);
        let snap_cp = json!({
            "static": "router",
            "traffic": { "rx": checkpoint_seq * 100, "tx": 50 }
        });
        push_tick(checkpoint_seq, snap_cp.clone());
        let f_cp = client.recv_json().await;
        assert_eq!(f_cp["mode"], json!("full"), "30-tick checkpoint must be full");
        assert_eq!(f_cp["seq"], json!(checkpoint_seq));
        assert_eq!(f_cp["data"], snap_cp);

        // Next tick after checkpoint returns to delta.
        let next_seq = checkpoint_seq + 1;
        let snap_after = json!({
            "static": "router",
            "traffic": { "rx": next_seq * 100, "tx": 50 }
        });
        push_tick(next_seq, snap_after);
        let f_after = client.recv_json().await;
        assert_eq!(f_after["mode"], json!("delta"));
        assert_eq!(f_after["base_seq"], json!(checkpoint_seq));

        // Client opts out of delta via {"type":"subscribe","delta":false} -> subsequent ticks are full.
        client.send_text(r#"{"type":"subscribe","delta":false}"#).await;
        // Also send malformed & unknown frames to ensure socket stays alive.
        client.send_text("not-valid-json").await;
        client.send_text(r#"{"type":"unknown_op"}"#).await;
        tokio::time::sleep(Duration::from_millis(20)).await;

        for offset in 1..=2u64 {
            let seq = next_seq + offset;
            let snap = json!({ "static": "router", "tick": seq });
            push_tick(seq, snap.clone());
            let frame = client.recv_json().await;
            assert_eq!(frame["mode"], json!("full"), "delta=false seq={seq}");
            assert_eq!(frame["seq"], json!(seq));
            assert_eq!(frame["data"], snap);
        }

        server.abort();
    }

    #[tokio::test]
    async fn ws_preauth_isolates_client_slots_and_caps_pending_and_frame_size() {
        use std::net::{Ipv4Addr, SocketAddr};
        use tokio::io::AsyncReadExt;

        let tok = crate::TokenStore::generate_token("ro", TokenScope::Readonly).expect("token");
        let raw_token = tok.raw_token.clone();
        let store = Arc::new(crate::TokenStore::from_records(vec![tok.record]));
        let (ws_tx, _) = broadcast::channel::<WsBroadcastTick>(16);
        let mut state_inner = ApiState::new(
            Arc::new(DummyDispatcher),
            store,
            vec![],
            ws_tx,
            2,
        );
        state_inner.max_ws_preauth = 2;
        let state = Arc::new(state_inner);

        let app = crate::build_router(Arc::clone(&state), None);
        let listener = tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });

        // 1. Open 2 pending first-frame WS connections (saturates max_ws_preauth=2) WITHOUT
        // consuming any authenticated ws_clients slots.
        let mut pending1 = TestWsClient::connect(addr, "/api/v1/ws").await;
        let _pending2 = TestWsClient::connect(addr, "/api/v1/ws").await;
        assert_eq!(state.ws_preauth.load(Ordering::Acquire), 2);
        assert_eq!(state.ws_clients.load(Ordering::Acquire), 0);

        // 3rd unauthenticated first-frame WS upgrade is rejected with 503.
        assert_eq!(TestWsClient::try_connect_status(addr, "/api/v1/ws").await, 503);

        // Invalid ?ticket= is rejected with 401 BEFORE acquiring ws_clients.
        assert_eq!(
            TestWsClient::try_connect_status(addr, "/api/v1/ws?ticket=bogus").await,
            401
        );
        assert_eq!(state.ws_clients.load(Ordering::Acquire), 0);

        // 2. Valid ?ticket= succeeds even while pre-auth pool is full, acquiring 1 client slot.
        let (ticket, _) = state.tickets.issue(TokenScope::Readonly).expect("ticket");
        let mut authed = TestWsClient::connect(addr, &format!("/api/v1/ws?ticket={ticket}")).await;
        let ok_frame = authed.recv_json().await;
        assert_eq!(ok_frame["type"], json!("auth_ok"));
        assert_eq!(state.ws_clients.load(Ordering::Acquire), 1);

        // 3. Completing first-frame auth on pending1 frees its pre-auth slot and acquires a client slot.
        pending1
            .send_text(&json!({ "type": "auth", "token": raw_token }).to_string())
            .await;
        let ok2 = pending1.recv_json().await;
        assert_eq!(ok2["type"], json!("auth_ok"));
        assert_eq!(state.ws_preauth.load(Ordering::Acquire), 1);
        assert_eq!(state.ws_clients.load(Ordering::Acquire), 2);

        // 4. Sending a frame larger than 64 KiB closes the connection instead of buffering.
        let oversized = "x".repeat(WS_MAX_FRAME_BYTES + 1024);
        let write_res = authed.send_text_raw(&oversized).await;
        let closed = if write_res.is_err() {
            true
        } else {
            let mut drain = [0u8; 256];
            tokio::time::timeout(Duration::from_secs(2), async {
                loop {
                    match authed.stream.read(&mut drain).await {
                        Ok(0) | Err(_) => break true,
                        Ok(_) => {
                            // Server may send a Close frame (opcode 8) before EOF.
                            if drain[0] & 0x0f == 8 {
                                break true;
                            }
                        }
                    }
                }
            })
            .await
            .expect("server must close oversized WS frame promptly")
        };
        assert!(closed);

        // Allow drop cleanup on the closed connection and verify slot release.
        drop(authed);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(state.ws_clients.load(Ordering::Acquire), 1);

        server.abort();
    }
}
