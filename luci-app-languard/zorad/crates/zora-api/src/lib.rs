pub mod auth;
pub mod router;
pub mod ws;

use std::fmt;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::{broadcast, watch};

pub use auth::{
    ApiTokenFile, AuthError, AuthRateLimiter, CreatedToken, TokenRecord, TokenScope, TokenStore,
    WsTicketStore, DEFAULT_TOKENS_PATH, TOKEN_PREFIX,
};
pub use router::{
    build_router, ApiConfig, ApiConfigFile, ApiState, PeerIp, DEFAULT_BIND_ADDR,
    DEFAULT_CONFIG_PATH, DEFAULT_MAX_WS_CLIENTS,
};
pub use ws::{compute_json_delta, WS_FULL_CHECKPOINT_INTERVAL};

#[derive(Clone, Debug)]
pub struct WsBroadcastTick {
    pub seq: u64,
    pub snapshot: Arc<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct RpcDispatchError {
    pub code: u16,
    pub message: String,
}

impl RpcDispatchError {
    pub fn new(code: u16, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for RpcDispatchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "RPC error {}: {}", self.code, self.message)
    }
}

impl std::error::Error for RpcDispatchError {}

#[async_trait::async_trait]
pub trait RpcDispatcher: Send + Sync {
    fn schema(&self) -> serde_json::Value;
    fn is_allowed_external(&self, method: &str) -> bool;
    fn is_write_method(&self, method: &str) -> bool;
    async fn dispatch(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, RpcDispatchError>;
    async fn ws_snapshot(&self) -> serde_json::Value;
    /// Optional hint that a live subscriber currently wants 1s sampling (no-op by default).
    fn note_live_demand(&self, _want_1s: bool) {}
    /// Whether the dispatcher currently has an active 1s live subscriber demand.
    fn wants_1s_broadcast(&self) -> bool {
        false
    }
    /// Resolve the verified `ui/` root directory for an enabled module ID.
    fn resolve_module_ui_root(&self, _id: &str) -> Result<std::path::PathBuf, RpcDispatchError> {
        Err(RpcDispatchError::new(404, "module UI not found"))
    }
    /// Optional persistent state directory backing native uploads and backup downloads.
    fn state_dir(&self) -> Option<std::path::PathBuf> {
        None
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("auth error: {0}")]
    Auth(#[from] AuthError),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("config error: {0}")]
    Config(String),
}

/// Starts the authenticated HTTP/WebSocket API server and 1s telemetry broadcast publisher,
/// running until `shutdown` resolves.
pub async fn serve<F>(
    mut cfg: ApiConfig,
    dispatcher: Arc<dyn RpcDispatcher>,
    shutdown: F,
) -> Result<(), ApiError>
where
    F: Future<Output = ()> + Send + 'static,
{
    if cfg.allowed_origins.is_empty() || cfg.web_dir.is_none() {
        let file_cfg = match ApiConfigFile::load(&cfg.config_path) {
            Ok(c) => c,
            Err(e) => {
                tracing::error!(
                    path = %cfg.config_path.display(),
                    error = %e,
                    "api_config.json invalid; falling back to safe defaults"
                );
                ApiConfigFile::default()
            }
        };
        if cfg.allowed_origins.is_empty() && !file_cfg.allowed_origins.is_empty() {
            cfg.allowed_origins = file_cfg.allowed_origins;
        }
        if cfg.web_dir.is_none() {
            if let Some(dir) = file_cfg
                .web_dir
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                cfg.web_dir = Some(std::path::PathBuf::from(dir));
            }
        }
    }
    if cfg.web_dir.is_none() {
        let default_www = std::path::PathBuf::from("/www");
        if default_www.is_dir() {
            cfg.web_dir = Some(default_www);
        }
    }

    let tokens = Arc::new(match TokenStore::load_readonly(&cfg.tokens_path) {
        Ok(store) => store,
        Err(e) => {
            tracing::error!(
                path = %cfg.tokens_path.display(),
                error = %e,
                "api_tokens.json invalid; starting with empty token store"
            );
            TokenStore::from_records(Vec::new())
        }
    });
    if tokens.is_empty() {
        tracing::warn!(
            path = %cfg.tokens_path.display(),
            "no API tokens loaded; all authenticated endpoints will return 401 until created via CLI"
        );
    }

    // Drop the initial receiver immediately so `receiver_count()` reflects connected WS clients only.
    let (ws_tx, _) = broadcast::channel::<WsBroadcastTick>(cfg.ws_broadcast_capacity.max(1));

    let state = Arc::new(ApiState::new(
        Arc::clone(&dispatcher),
        tokens,
        cfg.allowed_origins.clone(),
        ws_tx.clone(),
        cfg.max_ws_clients,
    ));

    let app = build_router(Arc::clone(&state), cfg.web_dir.clone());
    let listener = tokio::net::TcpListener::bind(cfg.bind_addr).await?;
    let local_addr = listener.local_addr()?;
    tracing::info!(addr = %local_addr, "zora-api listening");

    let (stop_tx, mut stop_rx) = watch::channel(false);
    let pub_dispatcher = Arc::clone(&dispatcher);
    let pub_tx = ws_tx;
    let pub_latest = Arc::clone(&state.latest_ws_tick);
    let base_interval_ms = cfg.ws_broadcast_interval_ms.max(100);
    let wake_ms = base_interval_ms.min(1_000);

    let publisher = tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(wake_ms));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut seq: u64 = 0;
        let mut last_broadcast: Option<Instant> = None;
        loop {
            tokio::select! {
                changed = stop_rx.changed() => {
                    if changed.is_err() || *stop_rx.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    // Zero wasted CPU when no WebSocket client is connected.
                    if pub_tx.receiver_count() == 0 {
                        last_broadcast = None;
                        continue;
                    }
                    let desired_ms = if pub_dispatcher.wants_1s_broadcast() {
                        base_interval_ms.min(1_000)
                    } else {
                        base_interval_ms
                    };
                    let due = last_broadcast
                        .is_none_or(|t| t.elapsed() >= Duration::from_millis(desired_ms.saturating_sub(15)));
                    if !due {
                        continue;
                    }
                    last_broadcast = Some(Instant::now());
                    seq += 1;
                    let snapshot = Arc::new(pub_dispatcher.ws_snapshot().await);
                    let tick = WsBroadcastTick { seq, snapshot };
                    {
                        let mut guard = pub_latest.write().unwrap_or_else(|e| e.into_inner());
                        *guard = Some(tick.clone());
                    }
                    let _ = pub_tx.send(tick);
                }
            }
        }
    });

    let serve_result = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown.await;
        let _ = stop_tx.send(true);
    })
    .await;

    let _ = publisher.await;
    serve_result?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::Ipv4Addr;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct CountingDispatcher {
        snapshots: Arc<AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl RpcDispatcher for CountingDispatcher {
        fn schema(&self) -> serde_json::Value {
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
            _params: serde_json::Value,
        ) -> Result<serde_json::Value, RpcDispatchError> {
            Err(RpcDispatchError::new(403, "forbidden"))
        }

        async fn ws_snapshot(&self) -> serde_json::Value {
            self.snapshots.fetch_add(1, Ordering::SeqCst);
            json!({ "tick": true })
        }
    }

    #[tokio::test]
    async fn serve_skips_ws_snapshot_when_no_clients_and_shuts_down_cleanly() {
        let snapshots = Arc::new(AtomicUsize::new(0));
        let dispatcher = Arc::new(CountingDispatcher {
            snapshots: Arc::clone(&snapshots),
        });
        let cfg = ApiConfig {
            bind_addr: SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            tokens_path: PathBuf::from("/nonexistent/zora_api_test_tokens.json"),
            config_path: PathBuf::from("/nonexistent/zora_api_test_config.json"),
            allowed_origins: vec![],
            max_ws_clients: 16,
            web_dir: None,
            ws_broadcast_interval_ms: 100,
            ws_broadcast_capacity: 8,
        };

        let shutdown = async {
            tokio::time::sleep(Duration::from_millis(260)).await;
        };

        serve(cfg, dispatcher, shutdown)
            .await
            .expect("serve exited cleanly");
        assert_eq!(
            snapshots.load(Ordering::SeqCst),
            0,
            "ws_snapshot must not run when no WS clients are connected"
        );
    }
}
