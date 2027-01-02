//! Fixed `zora-module` broker hosting built-in L1 modules (e.g. `zora.autodirect`)
//! and supervised L2 UDS modules loaded from `<state_dir>/modules.d/*.json`.
//!
//! Enforces manifest read/write ACL inside `zorad` via `zora_module::broker::{authorize_read,
//! authorize_write, authorize_admin}`, fail-closed Ed25519 signature policy on L2 manifests,
//! and `SO_PEERCRED` verification on Linux UDS connections.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::FileTypeExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tracing::warn;
use zora_module::broker::{authorize_admin, authorize_read, authorize_write};
use zora_module::uds::{
    exchange_with_manifest_timeout, peer_credentials_supported, verify_peer_credentials,
    WireRequest, WireResponse,
};
use zora_module::{
    compare_semver, is_safe_action, is_safe_https_url, is_safe_version, is_valid_module_id,
    is_zorad_compatible, validate_manifest, CatalogArchArtifact, CatalogIndex, CatalogModule,
    Ed25519Verifier, ErrorCode, ModuleContext, ModuleError, ModuleKind, ModuleLimits,
    ModuleManifest, MonotonicClock, PackageInstaller, Supervisor, SupervisorDecision, Verifier,
    ZoraModule,
};

use crate::autodirect_l1::AutoDirectModule;
use crate::module_download::{
    check_free_space, create_stage_dir, default_source_name, detect_luci_module_name,
    fetch_and_verify_catalog, fetch_https_bytes, has_prev_version, host_arch,
    install_and_control_procd, is_openwrt_procd_host, load_trusted_verifiers, make_source_id,
    normalize_pubkey_hex, procd_service_name, read_catalog_sources, read_catalog_url,
    read_prev_version, remove_luci_assets, save_catalog_sources, save_catalog_url,
    sync_luci_assets, uninstall_module_files, verifiers_for_source, verify_and_extract_archive,
    CatalogSource, MAX_CATALOG_SOURCES, OFFICIAL_MODULES_CATALOG_URL,
};
use crate::write_util::{write_json_atomic, write_text_atomic};

const L2_SOCKET_DIR: &str = "/var/run/zora-modules";
const L2_CIRCUIT_COOLDOWN_SECS: u64 = 300;
const L2_RSS_RESTART_COOLDOWN_SECS: u64 = 120;
const L2_PROBE_TIMEOUT: Duration = Duration::from_millis(500);
const CATALOG_CACHE_TTL: Duration = Duration::from_secs(300);
const CATALOG_CACHE_MAX_ENTRIES: usize = MAX_CATALOG_SOURCES * 2;

/// Structured broker error carrying an HTTP-compatible status code (`400`/`403`/`404`/`500`).
#[derive(Debug, Clone)]
pub(crate) struct BrokerRpcError {
    pub status: u16,
    #[allow(dead_code)]
    pub code: &'static str,
    pub message: String,
}

impl BrokerRpcError {
    pub(crate) fn from_module_err(err: &ModuleError) -> Self {
        let status = match err.code {
            ErrorCode::Einval => 400,
            ErrorCode::Eacces | ErrorCode::Eperm | ErrorCode::Esignature => 403,
            ErrorCode::Enoent => 404,
            ErrorCode::Etimedout => 504,
            _ => 500,
        };
        Self {
            status,
            code: err.code.as_str(),
            message: err.message.clone(),
        }
    }

    pub(crate) fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: 400,
            code: "EINVAL",
            message: msg.into(),
        }
    }

    pub(crate) fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status: 403,
            code: "EACCES",
            message: msg.into(),
        }
    }

    pub(crate) fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: 404,
            code: "ENOENT",
            message: msg.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct L2HealEvent {
    pub id: String,
    pub action: &'static str,
    pub detail: String,
}

struct L2Entry {
    manifest: ModuleManifest,
    socket_path: PathBuf,
    supervisor: Supervisor,
    next_restart_at: Option<u64>,
    last_rss_restart_at: Option<u64>,
    verified: bool,
}

struct CachedCatalog {
    fetched_at: Instant,
    index: CatalogIndex,
    verified: bool,
}

struct FetchedSourceCatalog {
    source: CatalogSource,
    result: Result<(CatalogIndex, bool), String>,
}

pub(crate) struct ModuleBroker {
    state_dir: PathBuf,
    modules_dir: PathBuf,
    l1: Mutex<BTreeMap<String, Box<dyn ZoraModule>>>,
    l2: Mutex<BTreeMap<String, L2Entry>>,
    disabled: Mutex<BTreeSet<String>>,
    catalog_cache: Mutex<HashMap<String, CachedCatalog>>,
    install_lock: tokio::sync::Mutex<()>,
    clock: MonotonicClock,
    read_only: bool,
}

impl ModuleBroker {
    pub(crate) fn new(state_dir: PathBuf, tmp_dir: PathBuf, read_only: bool) -> Self {
        let modules_dir = state_dir.join("modules.d");
        let disabled_set = load_disabled_modules(&state_dir);
        let mut l1_map: BTreeMap<String, Box<dyn ZoraModule>> = BTreeMap::new();
        let mut ad = AutoDirectModule::new(state_dir.clone(), tmp_dir);
        if !disabled_set.contains(ad.id()) {
            let ctx = ModuleContext::new(&state_dir, ad.id());
            let _ = ad.start(&ctx);
        }
        l1_map.insert(ad.id().to_string(), Box::new(ad));

        let broker = Self {
            state_dir,
            modules_dir,
            l1: Mutex::new(l1_map),
            l2: Mutex::new(BTreeMap::new()),
            disabled: Mutex::new(disabled_set),
            catalog_cache: Mutex::new(HashMap::new()),
            install_lock: tokio::sync::Mutex::new(()),
            clock: MonotonicClock::new(),
            read_only,
        };
        broker.reload_l2_manifests();
        broker
    }

    fn clear_catalog_cache(&self) {
        self.catalog_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    fn get_cached_catalog(&self, url: &str) -> Option<(CatalogIndex, bool)> {
        self.catalog_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(url)
            .filter(|c| c.fetched_at.elapsed() < CATALOG_CACHE_TTL)
            .map(|c| (c.index.clone(), c.verified))
    }

    fn put_cached_catalog(&self, url: String, index: CatalogIndex, verified: bool) {
        let mut cache = self.catalog_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, v| v.fetched_at.elapsed() < CATALOG_CACHE_TTL);
        if !cache.contains_key(&url) && cache.len() >= CATALOG_CACHE_MAX_ENTRIES {
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, v)| v.fetched_at)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_key);
            }
        }
        cache.insert(
            url,
            CachedCatalog {
                fetched_at: Instant::now(),
                index,
                verified,
            },
        );
    }

    pub(crate) fn is_enabled(&self, id: &str) -> bool {
        !self
            .disabled
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(id)
    }

    /// Return IDs of all enabled, currently running L1/L2 modules declaring `action` in `read_actions`.
    pub(crate) fn running_modules_with_read_action(&self, action: &str) -> Vec<String> {
        let disabled = self
            .disabled
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let mut ids = Vec::new();
        {
            let l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            for m in l1.values() {
                let mf = m.manifest();
                if !disabled.contains(&mf.id) && mf.read_actions.iter().any(|a| a == action) {
                    ids.push(mf.id.clone());
                }
            }
        }
        {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            for e in l2.values() {
                if !disabled.contains(&e.manifest.id)
                    && !e.supervisor.is_tripped()
                    && e.socket_path.exists()
                    && e.manifest.read_actions.iter().any(|a| a == action)
                {
                    ids.push(e.manifest.id.clone());
                }
            }
        }
        ids
    }

    fn save_disabled(&self, set: &BTreeSet<String>) -> Result<(), BrokerRpcError> {
        let arr: Vec<&str> = set.iter().map(String::as_str).collect();
        write_json_atomic(
            &self.state_dir.join("modules_disabled.json"),
            &json!(arr),
            0o644,
        )
        .map_err(|e| BrokerRpcError {
            status: 500,
            code: "EIO",
            message: format!("persist modules_disabled.json failed: {e}"),
        })
    }

    /// Resolve the confined `ui/` directory for a verified and enabled module.
    pub(crate) fn resolve_ui_root(&self, id: &str) -> Result<PathBuf, BrokerRpcError> {
        if !is_valid_module_id(id) {
            return Err(BrokerRpcError::bad_request(format!(
                "invalid module id '{id}'"
            )));
        }
        let verified = {
            let l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            if l1.contains_key(id) {
                Some(true)
            } else {
                drop(l1);
                let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                l2.get(id).map(|e| e.verified)
            }
        };
        let Some(is_verified) = verified else {
            return Err(BrokerRpcError::not_found(format!("unknown module '{id}'")));
        };
        if !self.is_enabled(id) {
            return Err(BrokerRpcError::forbidden(format!(
                "module '{id}' is disabled"
            )));
        }
        if !is_verified {
            return Err(BrokerRpcError::forbidden(format!(
                "module '{id}' is unsigned or unverified"
            )));
        }
        let ui_dir = self.state_dir.join("modules").join(id).join("ui");
        if !ui_dir.is_dir() {
            return Err(BrokerRpcError::not_found(format!(
                "module '{id}' has no ui directory"
            )));
        }
        Ok(ui_dir)
    }

    /// Load validated L2 manifests from `<state_dir>/modules.d/*.json`.
    /// Graceful no-op when directory is absent or empty. Enforces fail-closed
    /// signature verification (rejecting unsigned L2 manifests unless a trusted
    /// verifier key is present or explicit `allow_unsigned` dev flag is set).
    /// Preserves existing `Supervisor` state across reloads and stops/unlinks removed sockets.
    pub(crate) fn reload_l2_manifests(&self) -> usize {
        let mut loaded = BTreeMap::new();
        if let Ok(entries) = fs::read_dir(&self.modules_dir) {
            let mut verifiers = load_trusted_verifiers(&self.state_dir);
            for src in read_catalog_sources(&self.state_dir) {
                if let Some(pk) = src.pubkey_hex.as_deref() {
                    if let Ok(v) = Ed25519Verifier::from_hex(pk) {
                        verifiers.push(v);
                    }
                }
            }
            let allow_unsigned = self.state_dir.join("modules.d/.allow_unsigned").is_file();

            for ent in entries.flatten() {
                let path = ent.path();
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                let Ok(raw) = fs::read(&path) else {
                    continue;
                };
                let manifest: ModuleManifest = match serde_json::from_slice(&raw) {
                    Ok(m) => m,
                    Err(e) => {
                        warn!(file = %path.display(), error = %e, "ignoring invalid L2 module manifest JSON");
                        continue;
                    }
                };
                if let Err(e) = validate_manifest(&manifest) {
                    warn!(id = %manifest.id, error = %e, "rejecting invalid L2 module manifest");
                    continue;
                }
                if manifest.kind != ModuleKind::L2 {
                    warn!(id = %manifest.id, "ignoring non-L2 manifest in modules.d");
                    continue;
                }
                let verified = match (manifest.signature.as_deref(), verifiers.is_empty()) {
                    (Some(_), false) => {
                        if verifiers.iter().any(|v| v.verify(&manifest).is_ok()) {
                            true
                        } else {
                            warn!(id = %manifest.id, "rejecting L2 manifest with invalid Ed25519 signature");
                            continue;
                        }
                    }
                    (Some(_), true) => {
                        warn!(id = %manifest.id, "rejecting signed L2 manifest without configured pubkey (fail-closed)");
                        continue;
                    }
                    (None, _) if allow_unsigned => false,
                    (None, _) => {
                        warn!(id = %manifest.id, "rejecting unsigned L2 manifest (fail-closed)");
                        continue;
                    }
                };
                let socket_path = PathBuf::from(format!("{L2_SOCKET_DIR}/{}.sock", manifest.id));
                loaded.insert(
                    manifest.id.clone(),
                    L2Entry {
                        manifest,
                        socket_path,
                        supervisor: Supervisor::default(),
                        next_restart_at: None,
                        last_rss_restart_at: None,
                        verified,
                    },
                );
            }
        }

        let removed: Vec<(PathBuf, ModuleManifest)> = {
            let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            let mut prev = std::mem::take(&mut *l2);
            for (id, entry) in &mut loaded {
                if let Some(old) = prev.remove(id) {
                    entry.supervisor = old.supervisor;
                    entry.next_restart_at = old.next_restart_at;
                    entry.last_rss_restart_at = old.last_rss_restart_at;
                }
            }
            *l2 = loaded;
            prev.into_values()
                .map(|old| (old.socket_path, old.manifest))
                .collect()
        };

        // Best-effort stop and unlink sockets for removed L2 modules outside the mutex.
        for (sock, manifest) in removed {
            if sock.exists() {
                let _ = exchange_l2_blocking(&sock, &manifest, &WireRequest::Stop);
                unlink_if_socket(&sock);
            }
        }

        self.l2.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Gracefully stop all L1 modules and best-effort stop/unlink L2 module sockets on daemon exit.
    pub(crate) fn shutdown(&self) {
        {
            let mut l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            for (id, m) in l1.iter_mut() {
                let ctx = ModuleContext::new(&self.state_dir, id);
                let _ = m.stop(&ctx);
            }
        }
        let targets: Vec<(PathBuf, ModuleManifest)> = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            l2.values()
                .map(|e| (e.socket_path.clone(), e.manifest.clone()))
                .collect()
        };
        for (sock, manifest) in targets {
            if sock.exists() {
                let _ = exchange_l2_blocking(&sock, &manifest, &WireRequest::Stop);
                unlink_if_socket(&sock);
            }
        }
    }

    async fn control_procd_async(&self, id: &str, op: &'static str) -> Result<(), ModuleError> {
        let id_owned = id.to_string();
        let state_dir = self.state_dir.clone();
        tokio::task::spawn_blocking(move || install_and_control_procd(&id_owned, &state_dir, op))
            .await
            .map_err(|e| ModuleError::eio(format!("procd task failed: {e}")))?
    }

    /// Start enabled L2 procd services whose UDS sockets are not alive yet so
    /// `/etc/init.d/zorad restart` never leaves enabled L2 modules stuck in `"stopped"`.
    pub async fn start_enabled_l2_modules(&self) {
        if self.read_only {
            return;
        }
        let disabled = self
            .disabled
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let targets: Vec<(String, PathBuf)> = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            l2.values()
                .filter(|e| !disabled.contains(&e.manifest.id) && !e.supervisor.is_tripped())
                .map(|e| (e.manifest.id.clone(), e.socket_path.clone()))
                .collect()
        };
        for (id, sock) in targets {
            if sock.exists() {
                let sock_probe = sock.clone();
                let alive = tokio::task::spawn_blocking(move || {
                    UnixStream::connect(&sock_probe).is_ok()
                })
                .await
                .unwrap_or(false);
                if alive {
                    continue;
                }
                unlink_if_socket(&sock);
            }
            if let Err(e) = self.control_procd_async(&id, "install_and_start").await {
                warn!(id = %id, error = %e, "failed to auto-start enabled L2 module on startup");
            }
        }
    }

    /// Restart all enabled, non-tripped L2 procd services after a backup/config restore so
    /// restored module data/configs take effect immediately. No-op in `--read-only` mode or
    /// on non-OpenWrt hosts.
    pub async fn restart_enabled_l2_modules(&self) {
        if self.read_only || !is_openwrt_procd_host() {
            return;
        }
        let disabled = self
            .disabled
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let targets: Vec<String> = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            l2.values()
                .filter(|e| !disabled.contains(&e.manifest.id) && !e.supervisor.is_tripped())
                .map(|e| e.manifest.id.clone())
                .collect()
        };
        for id in targets {
            if let Err(e) = self.control_procd_async(&id, "install_and_start").await {
                warn!(id = %id, error = %e, "failed to restart enabled L2 module after restore");
            }
        }
    }

    /// Monotonic clock reading in seconds aligned with all `Supervisor` crash/backoff timestamps.
    pub fn clock_now_secs(&self) -> u64 {
        self.clock.now_secs()
    }

    /// Periodic L2 self-healing pass:
    /// 1. Auto-heals `circuit_open` modules once the 300s cooldown has elapsed.
    /// 2. Probes UDS reachability for enabled L2 modules and respawns dead ones
    ///    while honoring exponential backoff (`next_restart_due`).
    /// 3. Enforces `manifest.limits.mem_mb` via Linux `/proc/<pid>/status` `VmRSS`
    ///    with 1.5x soft headroom and a 120s per-module restart cooldown.
    ///
    /// Strict no-op in `--read-only` mode. Callers should pass `self.clock_now_secs()`.
    pub async fn healthcheck_and_heal_l2_modules(&self, now_secs: u64) -> Vec<L2HealEvent> {
        self.healthcheck_and_heal_l2_modules_with_proc_root(now_secs, Path::new("/proc"))
            .await
    }

    async fn healthcheck_and_heal_l2_modules_with_proc_root(
        &self,
        now_secs: u64,
        proc_root: &Path,
    ) -> Vec<L2HealEvent> {
        if self.read_only {
            return Vec::new();
        }
        let disabled = self
            .disabled
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let candidates: Vec<(String, PathBuf, u64)> = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            l2.values()
                .filter(|e| !disabled.contains(&e.manifest.id))
                .map(|e| {
                    (
                        e.manifest.id.clone(),
                        e.socket_path.clone(),
                        e.manifest.limits.mem_mb,
                    )
                })
                .collect()
        };

        let mut events = Vec::new();
        for (id, sock_path, mem_mb) in candidates {
            // (a) Circuit-breaker cooldown auto-heal.
            let circuit_action = {
                let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                let Some(entry) = l2.get_mut(&id) else {
                    continue;
                };
                if entry.supervisor.is_tripped() {
                    if entry
                        .supervisor
                        .circuit_cooldown_elapsed(now_secs, L2_CIRCUIT_COOLDOWN_SECS)
                    {
                        entry.supervisor.reset_circuit_for_probe();
                        entry.next_restart_at = None;
                        Some(true)
                    } else {
                        Some(false)
                    }
                } else {
                    None
                }
            };
            match circuit_action {
                Some(true) => {
                    if sock_path.exists() {
                        unlink_if_socket(&sock_path);
                    }
                    if is_openwrt_procd_host() {
                        if let Err(e) = self.control_procd_async(&id, "install_and_start").await {
                            warn!(
                                id = %id,
                                error = %e,
                                "L2 circuit auto-heal procd restart failed"
                            );
                        }
                    }
                    warn!(
                        id = %id,
                        cooldown_secs = L2_CIRCUIT_COOLDOWN_SECS,
                        "L2 module circuit breaker cooldown elapsed; reset for probe restart"
                    );
                    events.push(L2HealEvent {
                        id,
                        action: "circuit_auto_heal",
                        detail: format!(
                            "circuit breaker cooldown ({L2_CIRCUIT_COOLDOWN_SECS}s) elapsed; probe restart triggered"
                        ),
                    });
                    continue;
                }
                Some(false) => continue,
                None => {}
            }

            // (b) UDS socket reachability probe with short bounded timeout.
            let (alive, conn_refused) = probe_l2_socket_async(&sock_path).await;
            if !alive {
                if conn_refused {
                    unlink_if_socket(&sock_path);
                }
                let decision = {
                    let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                    let Some(entry) = l2.get_mut(&id) else {
                        continue;
                    };
                    let due = entry.supervisor.next_restart_due(now_secs)
                        && entry.next_restart_at.is_none_or(|ts| now_secs >= ts);
                    if !due {
                        None
                    } else {
                        let dec = entry.supervisor.record_crash(now_secs);
                        match dec {
                            SupervisorDecision::RestartAfter { delay_secs, .. } => {
                                entry.next_restart_at = Some(now_secs.saturating_add(delay_secs));
                            }
                            SupervisorDecision::CircuitOpen { .. } => {
                                entry.next_restart_at = None;
                            }
                        }
                        Some(dec)
                    }
                };
                match decision {
                    Some(SupervisorDecision::RestartAfter {
                        delay_secs,
                        crashes_in_window,
                    }) => {
                        if is_openwrt_procd_host() {
                            if let Err(e) =
                                self.control_procd_async(&id, "install_and_start").await
                            {
                                warn!(
                                    id = %id,
                                    error = %e,
                                    "L2 respawn procd start failed"
                                );
                            }
                        }
                        warn!(
                            id = %id,
                            crashes_in_window,
                            next_backoff_secs = delay_secs,
                            "L2 module UDS unreachable; triggered respawn"
                        );
                        events.push(L2HealEvent {
                            id,
                            action: "respawned",
                            detail: format!(
                                "UDS unreachable; respawn triggered (crashes_in_window={crashes_in_window}, next_backoff={delay_secs}s)"
                            ),
                        });
                    }
                    Some(SupervisorDecision::CircuitOpen {
                        crashes_in_window,
                        window_secs,
                    }) => {
                        warn!(
                            id = %id,
                            crashes_in_window,
                            window_secs,
                            "L2 module circuit breaker opened during healthcheck"
                        );
                    }
                    None => {}
                }
                continue;
            }

            // Socket is reachable: clear consecutive crash backoff if one was pending.
            {
                let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = l2.get_mut(&id) {
                    entry.supervisor.record_healthy();
                    entry.next_restart_at = None;
                }
            }

            // (c) Real Linux /proc VmRSS memory watchdog enforcing 1.5x manifest.limits.mem_mb.
            if mem_mb == 0 {
                continue;
            }
            let id_scan = id.clone();
            let proc_scan = proc_root.to_path_buf();
            let rss_sample = tokio::task::spawn_blocking(move || {
                find_l2_module_rss_kb(&id_scan, &proc_scan)
            })
            .await
            .unwrap_or(None);

            let Some((pid, rss_kb)) = rss_sample else {
                continue;
            };
            let limit_kb = rss_soft_limit_kb(mem_mb);
            if rss_kb <= limit_kb {
                continue;
            }
            let allow_rss_restart = {
                let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = l2.get_mut(&id) {
                    let cooled = entry.last_rss_restart_at.is_none_or(|last| {
                        now_secs >= last.saturating_add(L2_RSS_RESTART_COOLDOWN_SECS)
                    });
                    if cooled {
                        entry.last_rss_restart_at = Some(now_secs);
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if allow_rss_restart {
                if is_openwrt_procd_host() {
                    if let Err(e) = self.control_procd_async(&id, "restart").await {
                        warn!(
                            id = %id,
                            pid,
                            error = %e,
                            "L2 VmRSS watchdog procd restart failed"
                        );
                    }
                }
                warn!(
                    id = %id,
                    pid,
                    rss_kb,
                    mem_mb,
                    limit_kb,
                    "L2 module exceeded 1.5x VmRSS soft limit; triggering restart"
                );
                events.push(L2HealEvent {
                    id,
                    action: "rss_limit_restart",
                    detail: format!(
                        "pid={pid} VmRSS={rss_kb}kB exceeded soft limit {limit_kb}kB (1.5x {mem_mb}MB)"
                    ),
                });
            }
        }
        events
    }

    /// Atomically sync `<state_dir>/modules/<id>/manifest.json` -> `<state_dir>/modules.d/<id>.json`.
    fn sync_installed_manifest(&self, id: &str) -> Result<(), BrokerRpcError> {
        let src = self.state_dir.join("modules").join(id).join("manifest.json");
        let raw = fs::read_to_string(&src).map_err(|e| BrokerRpcError {
            status: 500,
            code: "EIO",
            message: format!("read installed manifest {}: {e}", src.display()),
        })?;
        fs::create_dir_all(&self.modules_dir).map_err(|e| BrokerRpcError {
            status: 500,
            code: "EIO",
            message: format!("create modules.d dir failed: {e}"),
        })?;
        let dst = self.modules_dir.join(format!("{id}.json"));
        write_text_atomic(&dst, &raw, 0o644).map_err(|e| BrokerRpcError {
            status: 500,
            code: "EIO",
            message: format!("sync manifest to {}: {e}", dst.display()),
        })
    }

    /// `module_list` — list all registered L1 built-in and L2 supervised modules.
    pub(crate) fn list(&self) -> Value {
        let disabled = self
            .disabled
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let mut items = Vec::new();
        {
            let l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            for m in l1.values() {
                let mf = m.manifest();
                let enabled = !disabled.contains(&mf.id);
                let (name, description) = manifest_display_meta(mf);
                items.push(json!({
                    "id": mf.id,
                    "name": name,
                    "description": description,
                    "version": mf.version,
                    "kind": mf.kind.as_str(),
                    "scope": mf.scope.as_str(),
                    "source": "builtin",
                    "min_zorad_version": mf.min_zorad_version,
                    "has_prev": false,
                    "prev_version": Value::Null,
                    "state": if enabled { "running" } else { "disabled" },
                    "enabled": enabled,
                    "verified": true,
                    "limits": limits_to_json(&mf.limits),
                    "read_actions": mf.read_actions,
                    "write_actions": mf.write_actions,
                    "ui_entry": mf.ui_entry,
                }));
            }
        }
        {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            for e in l2.values() {
                let enabled = !disabled.contains(&e.manifest.id);
                let state = if !enabled {
                    "disabled"
                } else if e.supervisor.is_tripped() {
                    "circuit_open"
                } else if e.socket_path.exists() {
                    "running"
                } else {
                    "stopped"
                };
                let (name, description) = manifest_display_meta(&e.manifest);
                items.push(json!({
                    "id": e.manifest.id,
                    "name": name,
                    "description": description,
                    "version": e.manifest.version,
                    "kind": e.manifest.kind.as_str(),
                    "scope": e.manifest.scope.as_str(),
                    "source": "installed",
                    "min_zorad_version": e.manifest.min_zorad_version,
                    "has_prev": has_prev_version(&self.state_dir, &e.manifest.id),
                    "prev_version": read_prev_version(&self.state_dir, &e.manifest.id),
                    "state": state,
                    "enabled": enabled,
                    "verified": e.verified,
                    "limits": limits_to_json(&e.manifest.limits),
                    "read_actions": e.manifest.read_actions,
                    "write_actions": e.manifest.write_actions,
                    "ui_entry": e.manifest.ui_entry,
                    "ui_module": detect_luci_module_name(&self.state_dir.join("modules").join(&e.manifest.id)),
                }));
            }
        }
        json!({
            "success": true,
            "count": items.len(),
            "modules": items,
        })
    }

    /// `module_status` — inspect one module's health, manifest metadata, and supervisor state.
    pub(crate) async fn status(&self, id: &str) -> Result<Value, BrokerRpcError> {
        if !is_valid_module_id(id) {
            return Err(BrokerRpcError::bad_request(format!(
                "invalid module id '{id}'"
            )));
        }
        let enabled = self.is_enabled(id);
        {
            let mut l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(m) = l1.get_mut(id) {
                let mf = m.manifest().clone();
                let ctx = ModuleContext::new(&self.state_dir, &mf.id);
                let details = if enabled {
                    m.read("status", &json!({}), &ctx)
                        .unwrap_or_else(|_| json!({}))
                } else {
                    json!({})
                };
                let (name, description) = manifest_display_meta(&mf);
                return Ok(json!({
                    "success": true,
                    "id": mf.id,
                    "name": name,
                    "description": description,
                    "version": mf.version,
                    "kind": mf.kind.as_str(),
                    "scope": mf.scope.as_str(),
                    "source": "builtin",
                    "has_prev": false,
                    "prev_version": Value::Null,
                    "state": if enabled { "running" } else { "disabled" },
                    "enabled": enabled,
                    "verified": true,
                    "limits": limits_to_json(&mf.limits),
                    "read_actions": mf.read_actions,
                    "write_actions": mf.write_actions,
                    "ui_entry": mf.ui_entry,
                    "details": details,
                }));
            }
        }
        let should_probe = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = l2.get(id) else {
                return Err(BrokerRpcError::not_found(format!("unknown module '{id}'")));
            };
            enabled && !entry.supervisor.is_tripped() && entry.socket_path.exists()
        };
        let details = if should_probe {
            match self.call_l2_socket_async(id, WireRequest::Status).await {
                Ok(WireResponse::Status { details, .. }) => details,
                _ => json!({}),
            }
        } else {
            json!({})
        };
        let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = l2.get_mut(id) else {
            return Err(BrokerRpcError::not_found(format!("unknown module '{id}'")));
        };
        let state = if !enabled {
            "disabled"
        } else if entry.supervisor.is_tripped() {
            "circuit_open"
        } else if entry.socket_path.exists() {
            "running"
        } else {
            "stopped"
        };
        let (name, description) = manifest_display_meta(&entry.manifest);
        Ok(json!({
            "success": true,
            "id": entry.manifest.id,
            "name": name,
            "description": description,
            "version": entry.manifest.version,
            "kind": entry.manifest.kind.as_str(),
            "scope": entry.manifest.scope.as_str(),
            "source": "installed",
            "has_prev": has_prev_version(&self.state_dir, &entry.manifest.id),
            "prev_version": read_prev_version(&self.state_dir, &entry.manifest.id),
            "state": state,
            "enabled": enabled,
            "verified": entry.verified,
            "limits": limits_to_json(&entry.manifest.limits),
            "crashes_in_window": entry.supervisor.crashes_in_window(self.clock.now_secs()),
            "read_actions": entry.manifest.read_actions,
            "write_actions": entry.manifest.write_actions,
            "ui_entry": entry.manifest.ui_entry,
            "ui_module": detect_luci_module_name(&self.state_dir.join("modules").join(&entry.manifest.id)),
            "details": details,
        }))
    }

    /// `module_read` — enforce `authorize_read` ACL and invoke a declared read action.
    pub(crate) async fn read(
        &self,
        id: &str,
        action: &str,
        params: &Value,
    ) -> Result<Value, BrokerRpcError> {
        validate_id_and_action(id, action)?;
        if !self.is_enabled(id) {
            return Err(BrokerRpcError::forbidden(format!(
                "module '{id}' is disabled"
            )));
        }
        {
            let mut l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(m) = l1.get_mut(id) {
                let mf = m.manifest().clone();
                authorize_read(&mf, action).map_err(|e| BrokerRpcError::from_module_err(&e))?;
                let ctx = ModuleContext::new(&self.state_dir, &mf.id);
                let data = m
                    .read(action, params, &ctx)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                return Ok(json!({
                    "success": true,
                    "id": mf.id,
                    "action": action,
                    "data": data,
                }));
            }
        }
        {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = l2.get(id) else {
                return Err(BrokerRpcError::not_found(format!("unknown module '{id}'")));
            };
            authorize_read(&entry.manifest, action)
                .map_err(|e| BrokerRpcError::from_module_err(&e))?;
        }
        let resp = self
            .call_l2_socket_async(
                id,
                WireRequest::Read {
                    action: action.to_string(),
                    params: params.clone(),
                },
            )
            .await?;
        unwrap_l2_data(id, action, resp)
    }

    /// `module_write` — enforce `authorize_write` (or `authorize_admin` when `allow_read_for_admin`
    /// is true, used by HTTP `POST /api/v1/modules/{id}/{action}` with Admin Bearer token).
    pub(crate) async fn write(
        &self,
        id: &str,
        action: &str,
        params: &Value,
        allow_read_for_admin: bool,
    ) -> Result<Value, BrokerRpcError> {
        validate_id_and_action(id, action)?;
        if !self.is_enabled(id) {
            return Err(BrokerRpcError::forbidden(format!(
                "module '{id}' is disabled"
            )));
        }
        {
            let mut l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(m) = l1.get_mut(id) {
                let mf = m.manifest().clone();
                let is_declared_read = mf.read_actions.iter().any(|a| a == action);
                if allow_read_for_admin && is_declared_read {
                    authorize_admin(&mf, action)
                        .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                    let ctx = ModuleContext::new(&self.state_dir, &mf.id);
                    let data = m
                        .read(action, params, &ctx)
                        .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                    return Ok(json!({
                        "success": true,
                        "id": mf.id,
                        "action": action,
                        "data": data,
                    }));
                }
                if self.read_only {
                    return Err(BrokerRpcError::forbidden(
                        "module write blocked in --read-only shadow mode",
                    ));
                }
                authorize_write(&mf, action).map_err(|e| BrokerRpcError::from_module_err(&e))?;
                let ctx = ModuleContext::new(&self.state_dir, &mf.id);
                let data = m
                    .write(action, params, &ctx)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                return Ok(json!({
                    "success": true,
                    "id": mf.id,
                    "action": action,
                    "data": data,
                }));
            }
        }
        let wire_req = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = l2.get(id) else {
                return Err(BrokerRpcError::not_found(format!("unknown module '{id}'")));
            };
            let is_declared_read = entry.manifest.read_actions.iter().any(|a| a == action);
            if allow_read_for_admin && is_declared_read {
                authorize_admin(&entry.manifest, action)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                WireRequest::Read {
                    action: action.to_string(),
                    params: params.clone(),
                }
            } else {
                if self.read_only {
                    return Err(BrokerRpcError::forbidden(
                        "module write blocked in --read-only shadow mode",
                    ));
                }
                authorize_write(&entry.manifest, action)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                WireRequest::Write {
                    action: action.to_string(),
                    params: params.clone(),
                }
            }
        };
        let resp = self.call_l2_socket_async(id, wire_req).await?;
        unwrap_l2_data(id, action, resp)
    }

    /// `module_manage` — admin lifecycle operations:
    /// `catalog`, `catalog_sources`, `catalog_add_source`, `catalog_remove_source`,
    /// `catalog_toggle_source`, `set_catalog_url`, `install`, `upgrade`, `rollback`,
    /// `uninstall`, `enable`, `disable`, `reload`.
    pub(crate) async fn manage(&self, params: &Value) -> Result<Value, BrokerRpcError> {
        if self.read_only {
            return Err(BrokerRpcError::forbidden(
                "module_manage blocked in --read-only shadow mode",
            ));
        }
        let op = params
            .get("op")
            .or_else(|| params.get("action"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let target_id = params
            .get("id")
            .or_else(|| params.get("module"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let path_val = params
            .get("path")
            .or_else(|| params.get("payload"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let path_opts = if path_val.starts_with('{') {
            serde_json::from_str::<Value>(path_val).ok()
        } else {
            None
        };
        let opt_val = |key: &str| -> Option<&Value> {
            params
                .get(key)
                .or_else(|| path_opts.as_ref().and_then(|o| o.get(key)))
        };
        let parse_bool = |key: &str| -> bool {
            match opt_val(key) {
                Some(Value::Bool(b)) => *b,
                Some(Value::String(s)) => {
                    matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
                }
                Some(Value::Number(n)) => n.as_u64() == Some(1),
                _ => false,
            }
        };
        let parse_opt_bool = |key: &str| -> Result<Option<bool>, BrokerRpcError> {
            match opt_val(key) {
                None => Ok(None),
                Some(Value::Bool(b)) => Ok(Some(*b)),
                Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
                    "1" | "true" | "yes" => Ok(Some(true)),
                    "0" | "false" | "no" => Ok(Some(false)),
                    other => Err(BrokerRpcError::bad_request(format!(
                        "invalid boolean '{other}' for '{key}'"
                    ))),
                },
                Some(Value::Number(n)) => match n.as_u64() {
                    Some(1) => Ok(Some(true)),
                    Some(0) => Ok(Some(false)),
                    _ => Err(BrokerRpcError::bad_request(format!(
                        "invalid numeric boolean for '{key}'"
                    ))),
                },
                _ => Err(BrokerRpcError::bad_request(format!(
                    "invalid boolean for '{key}'"
                ))),
            }
        };
        let allow_unsigned_flag = parse_bool("allow_unsigned");
        let allow_unsigned_marker = self.state_dir.join("modules.d/.allow_unsigned").is_file();
        let allow_unsigned_req = allow_unsigned_flag || allow_unsigned_marker;

        match op.as_str() {
            "reload" => {
                let count = self.reload_l2_manifests();
                Ok(json!({ "success": true, "op": "reload", "l2_loaded": count }))
            }
            "catalog_sources" => {
                let sources = read_catalog_sources(&self.state_dir);
                let catalog_url = read_catalog_url(&self.state_dir);
                Ok(json!({
                    "success": true,
                    "op": "catalog_sources",
                    "catalog_url": catalog_url,
                    "sources": sources,
                }))
            }
            "catalog_add_source" => {
                let url = opt_val("url")
                    .and_then(Value::as_str)
                    .or_else(|| {
                        if path_opts.is_none() && !path_val.is_empty() {
                            Some(path_val)
                        } else {
                            None
                        }
                    })
                    .map(str::trim)
                    .unwrap_or("");
                if !is_safe_https_url(url) {
                    return Err(BrokerRpcError::bad_request(
                        "catalog source url must be a valid https:// URL",
                    ));
                }
                let name_raw = opt_val("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if name_raw.len() > 80 || name_raw.chars().any(char::is_control) {
                    return Err(BrokerRpcError::bad_request("invalid catalog source name"));
                }
                let name = if name_raw.is_empty() {
                    default_source_name(url)
                } else {
                    name_raw.to_string()
                };
                let pubkey_hex =
                    normalize_pubkey_hex(opt_val("pubkey_hex").and_then(Value::as_str))
                        .map_err(|e| BrokerRpcError::from_module_err(&e))?;

                let mut sources = read_catalog_sources(&self.state_dir);
                if sources.iter().any(|s| s.url == url) {
                    return Err(BrokerRpcError::bad_request(
                        "catalog source URL already exists",
                    ));
                }
                if sources.len() >= MAX_CATALOG_SOURCES {
                    return Err(BrokerRpcError::bad_request(format!(
                        "maximum of {MAX_CATALOG_SOURCES} catalog sources reached"
                    )));
                }
                let mut id = make_source_id(url);
                if sources.iter().any(|s| s.id == id) {
                    let mut n = 2u32;
                    while sources.iter().any(|s| s.id == format!("{id}_{n}")) {
                        n += 1;
                    }
                    id = format!("{id}_{n}");
                }
                let new_source = CatalogSource {
                    id,
                    name,
                    url: url.to_string(),
                    enabled: true,
                    official: false,
                    pubkey_hex,
                };
                sources.push(new_source.clone());
                let saved = save_catalog_sources(&self.state_dir, &sources)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                self.clear_catalog_cache();
                let returned_source = saved
                    .iter()
                    .find(|s| s.id == new_source.id)
                    .cloned()
                    .unwrap_or(new_source);
                Ok(json!({
                    "success": true,
                    "op": "catalog_add_source",
                    "source": returned_source,
                    "sources": saved,
                }))
            }
            "catalog_remove_source" => {
                let src_id = if !target_id.is_empty() {
                    target_id
                } else {
                    opt_val("id")
                        .and_then(Value::as_str)
                        .or_else(|| {
                            if path_opts.is_none() && !path_val.is_empty() {
                                Some(path_val)
                            } else {
                                None
                            }
                        })
                        .map(str::trim)
                        .unwrap_or("")
                };
                if src_id.is_empty() {
                    return Err(BrokerRpcError::bad_request("missing catalog source 'id'"));
                }
                if src_id == "official" {
                    return Err(BrokerRpcError::bad_request(
                        "official catalog source cannot be removed",
                    ));
                }
                let mut sources = read_catalog_sources(&self.state_dir);
                let before = sources.len();
                sources.retain(|s| s.id != src_id);
                if sources.len() == before {
                    return Err(BrokerRpcError::not_found(format!(
                        "catalog source '{src_id}' not found"
                    )));
                }
                let saved = save_catalog_sources(&self.state_dir, &sources)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                self.clear_catalog_cache();
                Ok(json!({
                    "success": true,
                    "op": "catalog_remove_source",
                    "sources": saved,
                }))
            }
            "catalog_toggle_source" => {
                let src_id = if !target_id.is_empty() {
                    target_id
                } else {
                    opt_val("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("")
                };
                if src_id.is_empty() {
                    return Err(BrokerRpcError::bad_request("missing catalog source 'id'"));
                }
                let enabled_opt = parse_opt_bool("enabled")?;
                let mut sources = read_catalog_sources(&self.state_dir);
                let Some(target) = sources.iter_mut().find(|s| s.id == src_id) else {
                    return Err(BrokerRpcError::not_found(format!(
                        "catalog source '{src_id}' not found"
                    )));
                };
                target.enabled = enabled_opt.unwrap_or(!target.enabled);
                let saved = save_catalog_sources(&self.state_dir, &sources)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                self.clear_catalog_cache();
                let updated = saved.iter().find(|s| s.id == src_id).cloned();
                Ok(json!({
                    "success": true,
                    "op": "catalog_toggle_source",
                    "source": updated,
                    "sources": saved,
                }))
            }
            "set_catalog_url" => {
                let url = opt_val("url")
                    .and_then(Value::as_str)
                    .or_else(|| {
                        if path_opts.is_none() && !path_val.is_empty() {
                            Some(path_val)
                        } else {
                            None
                        }
                    })
                    .unwrap_or("");
                let saved = save_catalog_url(&self.state_dir, url)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                self.clear_catalog_cache();
                let sources = read_catalog_sources(&self.state_dir);
                Ok(json!({
                    "success": true,
                    "op": "set_catalog_url",
                    "catalog_url": saved,
                    "sources": sources,
                }))
            }
            "catalog" => {
                let force_refresh = parse_bool("refresh");
                let url_override = opt_val("url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let all_sources = read_catalog_sources(&self.state_dir);
                let active_sources: Vec<CatalogSource> = if let Some(override_url) = url_override {
                    if !is_safe_https_url(override_url) {
                        return Err(BrokerRpcError::bad_request(
                            "catalog url must be a valid https:// URL",
                        ));
                    }
                    if let Some(existing) = all_sources.iter().find(|s| s.url == override_url) {
                        vec![existing.clone()]
                    } else {
                        let is_off = override_url == OFFICIAL_MODULES_CATALOG_URL;
                        vec![CatalogSource {
                            id: if is_off {
                                "official".to_string()
                            } else {
                                make_source_id(override_url)
                            },
                            name: if is_off {
                                "Official".to_string()
                            } else {
                                default_source_name(override_url)
                            },
                            url: override_url.to_string(),
                            enabled: true,
                            official: is_off,
                            pubkey_hex: None,
                        }]
                    }
                } else {
                    all_sources.iter().filter(|s| s.enabled).cloned().collect()
                };

                let mut fetched_list = Vec::with_capacity(active_sources.len());
                for src in active_sources {
                    let cached = if !force_refresh {
                        self.get_cached_catalog(&src.url)
                    } else {
                        None
                    };
                    let result = if let Some(pair) = cached {
                        Ok(pair)
                    } else {
                        let verifiers = verifiers_for_source(&self.state_dir, &src);
                        let url_cl = src.url.clone();
                        match tokio::task::spawn_blocking(move || {
                            fetch_and_verify_catalog(&url_cl, &verifiers, allow_unsigned_req)
                        })
                        .await
                        {
                            Ok(Ok((index, verified))) => {
                                self.put_cached_catalog(src.url.clone(), index.clone(), verified);
                                Ok((index, verified))
                            }
                            Ok(Err(e)) => Err(e.message),
                            Err(e) => Err(format!("catalog fetch task failed: {e}")),
                        }
                    };
                    fetched_list.push(FetchedSourceCatalog {
                        source: src,
                        result,
                    });
                }

                let installed_versions: BTreeMap<String, String> = {
                    let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                    l2.iter()
                        .map(|(k, v)| (k.clone(), v.manifest.version.clone()))
                        .collect()
                };
                let catalog_url = url_override
                    .map(str::to_string)
                    .unwrap_or_else(|| read_catalog_url(&self.state_dir));
                Ok(build_merged_catalog_response(
                    &catalog_url,
                    &all_sources,
                    fetched_list,
                    &installed_versions,
                    host_arch(),
                    env!("CARGO_PKG_VERSION"),
                ))
            }
            "enable" => {
                if !is_valid_module_id(target_id) {
                    return Err(BrokerRpcError::bad_request("invalid module id"));
                }
                let mut found_l1 = false;
                {
                    let mut l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(m) = l1.get_mut(target_id) {
                        found_l1 = true;
                        let ctx = ModuleContext::new(&self.state_dir, target_id);
                        let _ = m.start(&ctx);
                    }
                }
                if !found_l1 {
                    {
                        let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                        let Some(entry) = l2.get_mut(target_id) else {
                            return Err(BrokerRpcError::not_found(format!(
                                "unknown module '{target_id}'"
                            )));
                        };
                        if entry.supervisor.is_tripped() {
                            entry.supervisor.reset();
                            entry.next_restart_at = None;
                            entry.last_rss_restart_at = None;
                        }
                    }
                    let _ = self.control_procd_async(target_id, "enable").await;
                    let _ = self.control_procd_async(target_id, "start").await;
                }
                let mut set = self.disabled.lock().unwrap_or_else(|e| e.into_inner());
                set.remove(target_id);
                self.save_disabled(&set)?;
                Ok(json!({
                    "success": true,
                    "op": "enable",
                    "id": target_id,
                    "enabled": true,
                }))
            }
            "disable" => {
                if !is_valid_module_id(target_id) {
                    return Err(BrokerRpcError::bad_request("invalid module id"));
                }
                let mut found_l1 = false;
                {
                    let mut l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(m) = l1.get_mut(target_id) {
                        found_l1 = true;
                        let ctx = ModuleContext::new(&self.state_dir, target_id);
                        let _ = m.stop(&ctx);
                    }
                }
                if !found_l1 {
                    let has_sock = {
                        let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
                        let Some(entry) = l2.get(target_id) else {
                            return Err(BrokerRpcError::not_found(format!(
                                "unknown module '{target_id}'"
                            )));
                        };
                        entry.socket_path.exists()
                    };
                    if has_sock {
                        let _ = self.call_l2_socket_async(target_id, WireRequest::Stop).await;
                    }
                    let _ = self.control_procd_async(target_id, "stop").await;
                    let _ = self.control_procd_async(target_id, "disable").await;
                }
                let mut set = self.disabled.lock().unwrap_or_else(|e| e.into_inner());
                set.insert(target_id.to_string());
                self.save_disabled(&set)?;
                Ok(json!({
                    "success": true,
                    "op": "disable",
                    "id": target_id,
                    "enabled": false,
                }))
            }
            "rollback" => {
                if !is_valid_module_id(target_id) {
                    return Err(BrokerRpcError::bad_request("invalid module id"));
                }
                let _guard = self.install_lock.lock().await;
                let _ = self.call_l2_socket_async(target_id, WireRequest::Stop).await;
                let _ = self.control_procd_async(target_id, "stop").await;
                let root = self.state_dir.join("modules");
                remove_luci_assets(&root.join(target_id));
                let live_data = root.join(target_id).join("data");
                let temp_data = root.join(format!(".data-preserve-{target_id}"));
                let moved_data = if live_data.is_dir() {
                    let _ = fs::remove_dir_all(&temp_data);
                    fs::rename(&live_data, &temp_data).is_ok()
                } else {
                    false
                };
                let installer = PackageInstaller::new(&root);
                let res = installer.rollback(target_id);
                if moved_data {
                    let dst_data = root.join(target_id).join("data");
                    let _ = fs::remove_dir_all(&dst_data);
                    let _ = fs::rename(&temp_data, &dst_data);
                }
                res.map_err(|e| BrokerRpcError::from_module_err(&e))?;
                sync_luci_assets(&root.join(target_id))
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                self.sync_installed_manifest(target_id)?;
                let _ = self.control_procd_async(target_id, "install_and_start").await;
                let _ = self.reload_l2_manifests();
                Ok(json!({ "success": true, "op": "rollback", "id": target_id }))
            }
            "uninstall" => {
                if !is_valid_module_id(target_id) {
                    return Err(BrokerRpcError::bad_request("invalid module id"));
                }
                {
                    let l1 = self.l1.lock().unwrap_or_else(|e| e.into_inner());
                    if l1.contains_key(target_id) {
                        return Err(BrokerRpcError::forbidden(
                            "built-in L1 modules cannot be uninstalled",
                        ));
                    }
                }
                let _guard = self.install_lock.lock().await;
                let purge_data = parse_bool("purge_data");
                let _ = self.call_l2_socket_async(target_id, WireRequest::Stop).await;
                let state_cl = self.state_dir.clone();
                let id_owned = target_id.to_string();
                tokio::task::spawn_blocking(move || {
                    uninstall_module_files(&state_cl, &id_owned, purge_data)
                })
                .await
                .map_err(|e| BrokerRpcError {
                    status: 500,
                    code: "EIO",
                    message: format!("module uninstall task failed: {e}"),
                })?
                .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                {
                    let mut set = self.disabled.lock().unwrap_or_else(|e| e.into_inner());
                    if set.remove(target_id) {
                        let _ = self.save_disabled(&set);
                    }
                }
                let _ = self.reload_l2_manifests();
                Ok(json!({
                    "success": true,
                    "op": "uninstall",
                    "id": target_id,
                    "data_purged": purge_data,
                }))
            }
            "install" | "upgrade" => {
                if allow_unsigned_flag && !allow_unsigned_marker {
                    return Err(BrokerRpcError::forbidden(
                        "allow_unsigned requires modules.d/.allow_unsigned marker file on disk",
                    ));
                }
                let _guard = self.install_lock.lock().await;
                let root = self.state_dir.join("modules");

                if !path_val.is_empty() && path_opts.is_none() && op == "install" {
                    let source = Path::new(path_val);
                    let mf_raw = fs::read(source.join("manifest.json")).map_err(|e| {
                        BrokerRpcError {
                            status: 400,
                            code: "EINVAL",
                            message: format!("read manifest.json: {e}"),
                        }
                    })?;
                    let mf: ModuleManifest = serde_json::from_slice(&mf_raw).map_err(|e| {
                        BrokerRpcError::bad_request(format!("invalid manifest.json: {e}"))
                    })?;
                    if !is_valid_module_id(&mf.id) {
                        return Err(BrokerRpcError::bad_request(format!(
                            "invalid module id '{}'",
                            mf.id
                        )));
                    }
                    let existing_dir = root.join(&mf.id);
                    let was_installed = existing_dir.exists()
                        || self
                            .l2
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .contains_key(&mf.id);
                    if was_installed {
                        let _ = self.call_l2_socket_async(&mf.id, WireRequest::Stop).await;
                        let _ = self.control_procd_async(&mf.id, "stop").await;
                        remove_luci_assets(&existing_dir);
                    }
                    let verifiers = load_trusted_verifiers(&self.state_dir);
                    let root_cl = root.clone();
                    let src_cl = source.to_path_buf();
                    let mf_id_cl = mf.id.clone();
                    let install_res = tokio::task::spawn_blocking(move || {
                        install_staged_with_data_preserve(
                            &root_cl,
                            &mf_id_cl,
                            &src_cl,
                            &verifiers,
                            allow_unsigned_marker,
                        )
                    })
                    .await
                    .map_err(|e| BrokerRpcError {
                        status: 500,
                        code: "EIO",
                        message: format!("module install task failed: {e}"),
                    })?;
                    let report = match install_res {
                        Ok(r) => r,
                        Err(e) => {
                            if was_installed && existing_dir.exists() {
                                let _ = sync_luci_assets(&existing_dir);
                                let _ = self.control_procd_async(&mf.id, "start").await;
                            }
                            return Err(BrokerRpcError::from_module_err(&e));
                        }
                    };
                    let installed_dir = self.state_dir.join("modules").join(&report.id);
                    let luci_files = sync_luci_assets(&installed_dir)
                        .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                    self.sync_installed_manifest(&report.id)?;
                    let _ = self
                        .control_procd_async(&report.id, "install_and_start")
                        .await;
                    let _ = self.reload_l2_manifests();
                    return Ok(json!({
                        "success": true,
                        "op": op,
                        "id": report.id,
                        "version": report.version,
                        "files_installed": report.files_installed,
                        "luci_files": luci_files,
                        "ui_module": detect_luci_module_name(&installed_dir),
                    }));
                }

                if !is_valid_module_id(target_id) {
                    return Err(BrokerRpcError::bad_request(
                        "install/upgrade requires a valid module 'id' (or local 'path')",
                    ));
                }

                let source_id_opt = opt_val("source_id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let source_url_opt = opt_val("source_url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let requested_version_opt = opt_val("version")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if let Some(ref req_ver) = requested_version_opt {
                    if !is_safe_version(req_ver) {
                        return Err(BrokerRpcError::bad_request(format!(
                            "invalid requested module version '{req_ver}'"
                        )));
                    }
                }
                let all_sources = read_catalog_sources(&self.state_dir);
                let candidate_sources: Vec<CatalogSource> = if let Some(sid) = source_id_opt {
                    let Some(found) = all_sources.iter().find(|s| s.id == sid) else {
                        return Err(BrokerRpcError::not_found(format!(
                            "catalog source '{sid}' not found"
                        )));
                    };
                    vec![found.clone()]
                } else if let Some(surl) = source_url_opt {
                    if !is_safe_https_url(surl) {
                        return Err(BrokerRpcError::bad_request(
                            "source_url must be a valid https:// URL",
                        ));
                    }
                    if let Some(found) = all_sources.iter().find(|s| s.url == surl) {
                        vec![found.clone()]
                    } else {
                        let is_off = surl == OFFICIAL_MODULES_CATALOG_URL;
                        vec![CatalogSource {
                            id: if is_off {
                                "official".to_string()
                            } else {
                                make_source_id(surl)
                            },
                            name: if is_off {
                                "Official".to_string()
                            } else {
                                default_source_name(surl)
                            },
                            url: surl.to_string(),
                            enabled: true,
                            official: is_off,
                            pubkey_hex: None,
                        }]
                    }
                } else {
                    let enabled: Vec<CatalogSource> =
                        all_sources.into_iter().filter(|s| s.enabled).collect();
                    if enabled.is_empty() {
                        return Err(BrokerRpcError::bad_request(
                            "no enabled catalog sources configured",
                        ));
                    }
                    enabled
                };

                let arch = host_arch();
                let zorad_ver = env!("CARGO_PKG_VERSION");
                let id_owned = target_id.to_string();
                let state_cl = self.state_dir.clone();

                // Phase 1: download, verify archive_sha256, extract, and verify package_sha256
                // BEFORE stopping any currently running L2 service.
                let (stage_dir, verifiers, verified, used_src) =
                    tokio::task::spawn_blocking(move || -> Result<_, ModuleError> {
                        let mut resolved = None;
                        let mut last_fetch_err: Option<ModuleError> = None;
                        let mut any_catalog_ok = false;

                        for src in candidate_sources {
                            let verifiers = verifiers_for_source(&state_cl, &src);
                            match fetch_and_verify_catalog(
                                &src.url,
                                &verifiers,
                                allow_unsigned_marker,
                            ) {
                                Ok((index, cat_verified)) => {
                                    any_catalog_ok = true;
                                    if let Some(entry) =
                                        index.modules.into_iter().find(|m| m.id == id_owned)
                                    {
                                        resolved = Some((entry, src, verifiers, cat_verified));
                                        break;
                                    }
                                }
                                Err(e) => {
                                    last_fetch_err = Some(e);
                                }
                            }
                        }

                        let (entry, used_src, verifiers, cat_verified) = match resolved {
                            Some(found) => found,
                            None => {
                                if !any_catalog_ok {
                                    if let Some(err) = last_fetch_err {
                                        return Err(err);
                                    }
                                }
                                return Err(ModuleError::enoent(format!(
                                    "module '{id_owned}' not found in catalog"
                                )));
                            }
                        };

                        let (target_ver, target_min_zorad, target_artifacts) =
                            resolve_catalog_version(&entry, requested_version_opt.as_deref())?;

                        if !is_zorad_compatible(zorad_ver, target_min_zorad) {
                            return Err(ModuleError::einval(format!(
                                "module '{id_owned}@{target_ver}' requires zorad >= {}",
                                target_min_zorad.unwrap_or("unknown")
                            )));
                        }
                        let art = target_artifacts.get(arch).ok_or_else(|| {
                            ModuleError::einval(format!(
                                "module '{id_owned}@{target_ver}' has no artifact for arch '{arch}'"
                            ))
                        })?;
                        let required = art
                            .size_bytes
                            .saturating_mul(2)
                            .saturating_add(4 * 1024 * 1024);
                        check_free_space(&state_cl, required)?;
                        check_free_space(Path::new("/tmp"), required)?;
                        let archive = fetch_https_bytes(&art.url, art.size_bytes as usize, 60)?;
                        let stage_dir = create_stage_dir(Path::new("/tmp"), &id_owned)?;
                        let extract_res =
                            verify_and_extract_archive(&archive, &art.archive_sha256, &stage_dir);
                        if let Err(e) = extract_res {
                            let _ = fs::remove_dir_all(&stage_dir);
                            return Err(e);
                        }
                        if !art.package_sha256.trim().is_empty() {
                            let check_pkg = (|| -> Result<(), ModuleError> {
                                let mf_raw = fs::read(stage_dir.join("manifest.json"))
                                    .map_err(|e| ModuleError::from_io("read staged manifest.json", e))?;
                                let staged_mf: ModuleManifest = serde_json::from_slice(&mf_raw)
                                    .map_err(|e| {
                                        ModuleError::einval(format!(
                                            "invalid staged manifest.json: {e}"
                                        ))
                                    })?;
                                if !staged_mf
                                    .sha256
                                    .eq_ignore_ascii_case(art.package_sha256.trim())
                                {
                                    return Err(ModuleError::einval(format!(
                                        "catalog package_sha256 mismatch: expected {}, manifest has {}",
                                        art.package_sha256.trim(),
                                        staged_mf.sha256
                                    )));
                                }
                                Ok(())
                            })();
                            if let Err(e) = check_pkg {
                                let _ = fs::remove_dir_all(&stage_dir);
                                return Err(e);
                            }
                        }
                        Ok((stage_dir, verifiers, cat_verified, used_src))
                    })
                    .await
                    .map_err(|e| BrokerRpcError {
                        status: 500,
                        code: "EIO",
                        message: format!("module download task failed: {e}"),
                    })?
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;

                // Phase 2: stop running L2 service & clean stale LuCI assets before atomic swap.
                let existing_dir = root.join(target_id);
                let was_installed = existing_dir.exists()
                    || self
                        .l2
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .contains_key(target_id);
                if was_installed {
                    let _ = self.call_l2_socket_async(target_id, WireRequest::Stop).await;
                    let _ = self.control_procd_async(target_id, "stop").await;
                    remove_luci_assets(&existing_dir);
                }

                // Phase 3: atomic swap with data/ preservation (always cleans stage_dir).
                let id_install = target_id.to_string();
                let root_cl = root.clone();
                let install_res = tokio::task::spawn_blocking(move || {
                    let rep = install_staged_with_data_preserve(
                        &root_cl,
                        &id_install,
                        &stage_dir,
                        &verifiers,
                        allow_unsigned_marker,
                    );
                    let _ = fs::remove_dir_all(&stage_dir);
                    rep
                })
                .await
                .map_err(|e| BrokerRpcError {
                    status: 500,
                    code: "EIO",
                    message: format!("module install task failed: {e}"),
                })?;

                let report = match install_res {
                    Ok(r) => r,
                    Err(e) => {
                        if was_installed && existing_dir.exists() {
                            let _ = sync_luci_assets(&existing_dir);
                            let _ = self.control_procd_async(target_id, "start").await;
                        }
                        return Err(BrokerRpcError::from_module_err(&e));
                    }
                };

                let installed_dir = self.state_dir.join("modules").join(&report.id);
                let luci_files = sync_luci_assets(&installed_dir)
                    .map_err(|e| BrokerRpcError::from_module_err(&e))?;
                self.sync_installed_manifest(&report.id)?;
                let _ = self
                    .control_procd_async(&report.id, "install_and_start")
                    .await;
                let _ = self.reload_l2_manifests();
                Ok(json!({
                    "success": true,
                    "op": op,
                    "id": report.id,
                    "version": report.version,
                    "files_installed": report.files_installed,
                    "luci_files": luci_files,
                    "ui_module": detect_luci_module_name(&installed_dir),
                    "verified": verified,
                    "source_id": used_src.id,
                    "source_name": used_src.name,
                    "source_url": used_src.url,
                    "source_official": used_src.official,
                }))
            }
            other => Err(BrokerRpcError::bad_request(format!(
                "unsupported module_manage op '{other}'"
            ))),
        }
    }

    async fn call_l2_socket_async(
        &self,
        id: &str,
        req: WireRequest,
    ) -> Result<WireResponse, BrokerRpcError> {
        let (socket_path, manifest) = {
            let l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = l2.get(id) else {
                return Err(BrokerRpcError::not_found(format!("unknown module '{id}'")));
            };
            if entry.supervisor.is_tripped() {
                return Err(BrokerRpcError {
                    status: 503,
                    code: "ECRASHED",
                    message: format!("module '{}' circuit breaker is open", entry.manifest.id),
                });
            }
            (entry.socket_path.clone(), entry.manifest.clone())
        };

        // Run blocking UDS I/O outside `self.l2` mutex and off Tokio worker threads.
        let io_res = tokio::task::spawn_blocking(move || {
            exchange_l2_blocking(&socket_path, &manifest, &req)
        })
        .await
        .map_err(|e| BrokerRpcError {
            status: 500,
            code: "EIO",
            message: format!("L2 module '{id}' blocking task failed: {e}"),
        })?;

        let mut l2 = self.l2.lock().unwrap_or_else(|e| e.into_inner());
        match io_res {
            Ok(resp) => {
                if let Some(entry) = l2.get_mut(id) {
                    entry.supervisor.record_healthy();
                    entry.next_restart_at = None;
                }
                Ok(resp)
            }
            Err((err, should_count_crash)) => {
                if should_count_crash {
                    if let Some(entry) = l2.get_mut(id) {
                        let now = self.clock.now_secs();
                        match entry.supervisor.record_crash(now) {
                            SupervisorDecision::RestartAfter {
                                delay_secs,
                                crashes_in_window,
                            } => {
                                entry.next_restart_at = Some(now.saturating_add(delay_secs));
                                warn!(
                                    id = %id,
                                    delay_secs,
                                    crashes_in_window,
                                    "L2 module RPC failure recorded; backoff scheduled"
                                );
                            }
                            SupervisorDecision::CircuitOpen {
                                crashes_in_window,
                                window_secs,
                            } => {
                                entry.next_restart_at = None;
                                warn!(
                                    id = %id,
                                    crashes_in_window,
                                    window_secs,
                                    "L2 module circuit breaker opened"
                                );
                            }
                        }
                    }
                }
                Err(err)
            }
        }
    }

    pub(crate) fn doctor_summary(&self) -> Value {
        let l1_count = self.l1.lock().map(|m| m.len()).unwrap_or(0);
        let l2_count = self.l2.lock().map(|m| m.len()).unwrap_or(0);
        let tripped = self
            .l2
            .lock()
            .map(|m| m.values().filter(|e| e.supervisor.is_tripped()).count())
            .unwrap_or(0);
        json!({
            "l1_count": l1_count,
            "l2_count": l2_count,
            "circuit_open": tripped,
            "modules_dir": self.modules_dir.display().to_string(),
        })
    }
}

fn unlink_if_socket(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_socket() {
            let _ = fs::remove_file(path);
        }
    }
}

/// Quick bounded UDS reachability check; returns `(alive, conn_refused)`.
async fn probe_l2_socket_async(sock_path: &Path) -> (bool, bool) {
    if !sock_path.exists() {
        return (false, false);
    }
    let sock = sock_path.to_path_buf();
    let probe = tokio::task::spawn_blocking(move || match UnixStream::connect(&sock) {
        Ok(_) => (true, false),
        Err(e) => (false, e.kind() == ErrorKind::ConnectionRefused),
    });
    match tokio::time::timeout(L2_PROBE_TIMEOUT, probe).await {
        Ok(Ok(res)) => res,
        _ => (false, false),
    }
}

/// 1.5x soft RSS headroom in KiB above `manifest.limits.mem_mb` so normal
/// allocator spikes do not false-trip while real leaks are caught before OOM.
pub(crate) fn rss_soft_limit_kb(mem_mb: u64) -> u64 {
    mem_mb.saturating_mul(1024).saturating_mul(3) / 2
}

/// Parse `VmRSS:\s+(\d+)\s+kB` from a Linux `/proc/<pid>/status` body.
pub(crate) fn parse_proc_vm_rss_kb(status_text: &str) -> Option<u64> {
    for line in status_text.lines() {
        let Some(rest) = line.strip_prefix("VmRSS:") else {
            continue;
        };
        let mut parts = rest.split_whitespace();
        let val = parts.next()?.parse::<u64>().ok()?;
        let unit = parts.next()?;
        if unit.eq_ignore_ascii_case("kB") {
            return Some(val);
        }
    }
    None
}

fn cmdline_matches_l2_module(argv: &[String], mod_id: &str) -> bool {
    let Some(argv0) = argv.first() else {
        return false;
    };
    let mod_dir_marker = format!("/modules/{mod_id}/");
    if argv0.contains(&mod_dir_marker) {
        return true;
    }
    let argv0_base = Path::new(argv0)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let svc_name = procd_service_name(mod_id);
    if argv0_base == svc_name || argv0_base == mod_id {
        return true;
    }
    if let Some(short) = mod_id.strip_prefix("zora.") {
        let short_svc = format!("zora-mod-{}", short.replace('.', "-"));
        if argv0_base == short_svc {
            return true;
        }
    }
    let sock_suffix = format!("/{mod_id}.sock");
    argv.windows(2)
        .any(|w| w[0] == "--socket" && w[1].ends_with(&sock_suffix))
}

/// Scan `<proc_root>/<pid>/{cmdline,status}` for a running L2 module process
/// matching `mod_id` and return `(pid, vm_rss_kb)`. Cleanly returns `None` on
/// non-Linux hosts (e.g. macOS without `/proc`) or if the module is not running.
pub(crate) fn find_l2_module_rss_kb(mod_id: &str, proc_root: &Path) -> Option<(u32, u64)> {
    if !is_valid_module_id(mod_id) {
        return None;
    }
    let entries = fs::read_dir(proc_root).ok()?;
    let skip_self_pid = proc_root == Path::new("/proc");
    let self_pid = std::process::id();
    let mut best: Option<(u32, u64)> = None;

    for ent in entries.flatten() {
        let Some(name) = ent.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(pid) = name.parse::<u32>() else {
            continue;
        };
        if skip_self_pid && pid == self_pid {
            continue;
        }
        let pid_dir = ent.path();
        let Ok(raw_cmd) = fs::read(pid_dir.join("cmdline")) else {
            continue;
        };
        if raw_cmd.is_empty() {
            continue;
        }
        let argv: Vec<String> = raw_cmd
            .split(|&b| b == 0)
            .filter(|part| !part.is_empty())
            .map(|part| String::from_utf8_lossy(part).into_owned())
            .collect();
        if !cmdline_matches_l2_module(&argv, mod_id) {
            continue;
        }
        let Ok(status_text) = fs::read_to_string(pid_dir.join("status")) else {
            continue;
        };
        if let Some(rss_kb) = parse_proc_vm_rss_kb(&status_text) {
            let replace = match best {
                None => true,
                Some((best_pid, best_rss)) => {
                    rss_kb > best_rss || (rss_kb == best_rss && pid < best_pid)
                }
            };
            if replace {
                best = Some((pid, rss_kb));
            }
        }
    }
    best
}

/// Blocking UDS exchange executed outside `self.l2` mutex (via `spawn_blocking`).
/// Returns `Err((error, should_count_crash))` and unlinks stale `.sock` on `ConnectionRefused`.
fn exchange_l2_blocking(
    socket_path: &Path,
    manifest: &ModuleManifest,
    req: &WireRequest,
) -> Result<WireResponse, (BrokerRpcError, bool)> {
    let mut stream = UnixStream::connect(socket_path).map_err(|e| {
        if e.kind() == ErrorKind::ConnectionRefused {
            unlink_if_socket(socket_path);
        }
        (
            BrokerRpcError {
                status: 502,
                code: "ECONNREFUSED",
                message: format!("connect L2 module '{}' failed: {e}", manifest.id),
            },
            true,
        )
    })?;
    if peer_credentials_supported() {
        let uid = unsafe { libc::getuid() };
        if let Err(e) = verify_peer_credentials(&stream, Some(uid), None) {
            return Err((BrokerRpcError::from_module_err(&e), false));
        }
    }
    exchange_with_manifest_timeout(&mut stream, req, manifest)
        .map_err(|e| (BrokerRpcError::from_module_err(&e), true))
}

fn validate_id_and_action(id: &str, action: &str) -> Result<(), BrokerRpcError> {
    if !is_valid_module_id(id) {
        return Err(BrokerRpcError::bad_request(format!(
            "invalid module id '{id}'"
        )));
    }
    if !is_safe_action(action) {
        return Err(BrokerRpcError::bad_request(format!(
            "invalid module action '{action}'"
        )));
    }
    Ok(())
}

fn unwrap_l2_data(id: &str, action: &str, resp: WireResponse) -> Result<Value, BrokerRpcError> {
    match resp {
        WireResponse::Read { data } | WireResponse::Write { data } => Ok(json!({
            "success": true,
            "id": id,
            "action": action,
            "data": data,
        })),
        WireResponse::Error { code, message } => {
            let status = match code.as_str() {
                "EINVAL" => 400,
                "EACCES" | "EPERM" | "ESIGNATURE" => 403,
                "ENOENT" => 404,
                "ETIMEDOUT" => 504,
                _ => 500,
            };
            Err(BrokerRpcError {
                status,
                code: "EIO",
                message,
            })
        }
        other => Err(BrokerRpcError {
            status: 502,
            code: "EIO",
            message: format!("unexpected L2 wire response: {other:?}"),
        }),
    }
}

struct MultiEd25519Verifier {
    keys: Vec<Ed25519Verifier>,
}

impl Verifier for MultiEd25519Verifier {
    fn verify(&self, manifest: &ModuleManifest) -> Result<(), ModuleError> {
        if self.keys.is_empty() {
            return Err(ModuleError::esignature("no trusted Ed25519 keys configured"));
        }
        for key in &self.keys {
            if key.verify(manifest).is_ok() {
                return Ok(());
            }
        }
        Err(ModuleError::esignature(
            "Ed25519 signature did not match any trusted key",
        ))
    }
}

/// Atomically install `stage_dir` into `<root>/<id>`, preserving existing `<root>/<id>/data/`
/// across upgrades (since `PackageInstaller` moves the old directory to `.prev/<id>`), even
/// when the new package ships an empty `data/` directory.
fn install_staged_with_data_preserve(
    root: &Path,
    id: &str,
    stage_dir: &Path,
    verifiers: &[Ed25519Verifier],
    allow_unsigned: bool,
) -> Result<zora_module::InstallReport, ModuleError> {
    let mut installer = PackageInstaller::new(root);
    if !verifiers.is_empty() {
        installer = installer.with_verifier(Arc::new(MultiEd25519Verifier {
            keys: verifiers.to_vec(),
        }));
    }
    if allow_unsigned {
        installer = installer.allow_unsigned(true);
    }
    let report = installer.install_from_dir(stage_dir, |_| Ok(()))?;
    let prev_data = root.join(".prev").join(id).join("data");
    let active_data = root.join(id).join("data");
    if prev_data.is_dir() {
        if active_data.is_dir() {
            let is_empty = fs::read_dir(&active_data)
                .map(|mut rd| rd.next().is_none())
                .unwrap_or(false);
            if is_empty {
                let _ = fs::remove_dir(&active_data);
            }
        }
        if !active_data.exists() {
            let _ = fs::rename(&prev_data, &active_data);
        } else if active_data.is_dir() {
            // New package shipped files inside `data/`; preserve user files from `prev_data`
            // without losing them.
            if let Ok(rd) = fs::read_dir(&prev_data) {
                for ent in rd.flatten() {
                    let src = ent.path();
                    let dst = active_data.join(ent.file_name());
                    if dst.exists() {
                        let _ = if dst.is_dir() {
                            fs::remove_dir_all(&dst)
                        } else {
                            fs::remove_file(&dst)
                        };
                    }
                    let _ = fs::rename(&src, &dst);
                }
            }
        }
    }
    Ok(report)
}

fn manifest_display_meta(mf: &ModuleManifest) -> (String, String) {
    let name = mf
        .display_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| match mf.id.as_str() {
            "zora.autodirect" => "AutoDirect".to_string(),
            other => other.to_string(),
        });
    let description = mf
        .description
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| match mf.id.as_str() {
            "zora.autodirect" => {
                "Built-in L1 passive direct-routing engine for Honk, Mihomo, and sing-box"
                    .to_string()
            }
            _ => match mf.kind {
                ModuleKind::L1 => "Built-in L1 module".to_string(),
                ModuleKind::L2 => "Supervised L2 UDS module".to_string(),
            },
        });
    (name, description)
}

fn limits_to_json(limits: &ModuleLimits) -> Value {
    json!({
        "mem_mb": limits.mem_mb,
        "max_rss_mb": limits.mem_mb,
        "rpc_timeout_ms": limits.rpc_timeout_ms,
        "timeout_ms": limits.rpc_timeout_ms,
        "job_timeout_ms": limits.job_timeout_ms,
    })
}

fn load_disabled_modules(state_dir: &Path) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    let Ok(raw) = fs::read_to_string(state_dir.join("modules_disabled.json")) else {
        return set;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return set;
    };
    let arr = val
        .as_array()
        .or_else(|| val.get("disabled").and_then(Value::as_array));
    if let Some(items) = arr {
        for item in items {
            if let Some(id) = item.as_str().map(str::trim) {
                if is_valid_module_id(id) {
                    set.insert(id.to_string());
                }
            }
        }
    }
    set
}

type ResolvedCatalogVersion<'a> = (
    &'a str,
    Option<&'a str>,
    &'a BTreeMap<String, CatalogArchArtifact>,
);

/// Resolve the target `(version, min_zorad_version, artifacts)` for a remote install/upgrade.
/// Returns `ENOENT` (HTTP 404) if a requested historical version is absent from `entry.versions`.
fn resolve_catalog_version<'a>(
    entry: &'a CatalogModule,
    requested_version: Option<&str>,
) -> Result<ResolvedCatalogVersion<'a>, ModuleError> {
    let Some(req) = requested_version.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((
            entry.version.as_str(),
            entry.min_zorad_version.as_deref(),
            &entry.artifacts,
        ));
    };
    let req_norm = req.strip_prefix('v').unwrap_or(req);
    let top_norm = entry.version.strip_prefix('v').unwrap_or(&entry.version);
    if entry.version == req || top_norm == req_norm {
        return Ok((
            entry.version.as_str(),
            entry.min_zorad_version.as_deref(),
            &entry.artifacts,
        ));
    }
    if let Some(found) = entry.versions.iter().find(|v| {
        v.version == req || v.version.strip_prefix('v').unwrap_or(&v.version) == req_norm
    }) {
        return Ok((
            found.version.as_str(),
            found.min_zorad_version.as_deref(),
            &found.artifacts,
        ));
    }
    Err(ModuleError::enoent(format!(
        "version '{req}' of module '{}' not found in catalog",
        entry.id
    )))
}

fn build_merged_catalog_response(
    catalog_url: &str,
    all_sources: &[CatalogSource],
    fetched: Vec<FetchedSourceCatalog>,
    installed_versions: &BTreeMap<String, String>,
    arch: &str,
    zorad_ver: &str,
) -> Value {
    let mut source_results = Vec::with_capacity(fetched.len());
    let mut modules_json = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut ok_count = 0usize;
    let mut all_ok_verified = true;
    let mut max_generated_at = 0u64;
    let mut first_error: Option<String> = None;
    let total_sources = fetched.len();

    for item in fetched {
        match item.result {
            Ok((index, verified)) => {
                ok_count += 1;
                if !verified {
                    all_ok_verified = false;
                }
                max_generated_at = max_generated_at.max(index.generated_at);
                source_results.push(json!({
                    "id": item.source.id,
                    "name": item.source.name,
                    "url": item.source.url,
                    "official": item.source.official,
                    "ok": true,
                    "verified": verified,
                    "count": index.modules.len(),
                    "generated_at": index.generated_at,
                    "error": Value::Null,
                }));
                for m in &index.modules {
                    if !seen_ids.insert(m.id.clone()) {
                        continue;
                    }
                    let art = m.artifacts.get(arch);
                    let inst_ver = installed_versions.get(&m.id).cloned();
                    let update_available = inst_ver
                        .as_deref()
                        .and_then(|iv| compare_semver(iv, &m.version))
                        == Some(std::cmp::Ordering::Less);
                    let compatible =
                        is_zorad_compatible(zorad_ver, m.min_zorad_version.as_deref());
                    let versions_json: Vec<Value> = if !m.versions.is_empty() {
                        m.versions
                            .iter()
                            .map(|v| {
                                let v_art = v.artifacts.get(arch);
                                let v_compat =
                                    is_zorad_compatible(zorad_ver, v.min_zorad_version.as_deref());
                                json!({
                                    "version": v.version,
                                    "changelog": v.changelog,
                                    "min_zorad_version": v.min_zorad_version,
                                    "compatible": v_compat,
                                    "arch_supported": v_art.is_some(),
                                    "size_bytes": v_art.map(|a| a.size_bytes),
                                    "archive_sha256": v_art.map(|a| a.archive_sha256.clone()),
                                })
                            })
                            .collect()
                    } else {
                        vec![json!({
                            "version": m.version,
                            "changelog": m.changelog,
                            "min_zorad_version": m.min_zorad_version,
                            "compatible": compatible,
                            "arch_supported": art.is_some(),
                            "size_bytes": art.map(|a| a.size_bytes),
                            "archive_sha256": art.map(|a| a.archive_sha256.clone()),
                        })]
                    };
                    modules_json.push(json!({
                        "id": m.id,
                        "name": m.name,
                        "description": m.description,
                        "version": m.version,
                        "kind": m.kind.as_str(),
                        "scope": m.scope.as_str(),
                        "source": "catalog",
                        "source_id": item.source.id,
                        "source_name": item.source.name,
                        "source_url": item.source.url,
                        "source_official": item.source.official,
                        "min_zorad_version": m.min_zorad_version,
                        "homepage": m.homepage,
                        "changelog": m.changelog,
                        "arch": arch,
                        "arch_supported": art.is_some(),
                        "compatible": compatible,
                        "installed_version": inst_ver,
                        "update_available": update_available,
                        "verified": verified,
                        "size_bytes": art.map(|a| a.size_bytes),
                        "archive_sha256": art.map(|a| a.archive_sha256.clone()),
                        "versions": versions_json,
                    }));
                }
            }
            Err(err_msg) => {
                if first_error.is_none() {
                    first_error = Some(err_msg.clone());
                }
                source_results.push(json!({
                    "id": item.source.id,
                    "name": item.source.name,
                    "url": item.source.url,
                    "official": item.source.official,
                    "ok": false,
                    "verified": false,
                    "count": 0,
                    "generated_at": 0,
                    "error": err_msg,
                }));
            }
        }
    }

    let (success, verified, error_opt) = if total_sources == 0 {
        (true, false, None)
    } else if ok_count > 0 {
        (true, all_ok_verified, None)
    } else {
        (false, false, first_error)
    };

    let mut resp = json!({
        "success": success,
        "op": "catalog",
        "catalog_url": catalog_url,
        "arch": arch,
        "zorad_version": zorad_ver,
        "verified": verified,
        "generated_at": max_generated_at,
        "count": modules_json.len(),
        "modules": modules_json,
        "sources": all_sources,
        "source_results": source_results,
    });
    if let Some(err) = error_opt {
        resp["error"] = json!(err);
    }
    resp
}

// Trusted verifier loading moved to `crate::module_download::load_trusted_verifiers`.

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_broker_enforces_manifest_acl_and_l2_fail_closed() {
        let dir = std::env::temp_dir().join(format!("zora-broker-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("modules.d")).unwrap();

        // Drop an unsigned L2 manifest into modules.d — must be rejected fail-closed!
        fs::write(
            dir.join("modules.d/unsigned.json"),
            r#"{"id":"zora.test.unsigned","version":"0.1.0","kind":"l2","read_actions":["status"],"write_actions":[],"allowed_paths":["data"],"ui_entry":null,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","signature":null,"limits":{"mem_mb":16,"rpc_timeout_ms":2000,"job_timeout_ms":5000}}"#,
        )
        .unwrap();

        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);
        let list = broker.list();
        assert_eq!(list["count"], json!(1), "only built-in L1 autodirect loaded; unsigned L2 rejected");

        // Built-in L1 status & read work.
        let st = broker.status("zora.autodirect").await.unwrap();
        assert_eq!(st["kind"], json!("l1"));
        let rd = broker.read("zora.autodirect", "status", &json!({})).await.unwrap();
        assert_eq!(rd["data"]["native_rust"], json!(true));

        // Manifest ACL: read channel MUST reject write action with 403 EACCES.
        let err = broker.read("zora.autodirect", "add_member", &json!({})).await.unwrap_err();
        assert_eq!(err.status, 403);
        assert_eq!(err.code, "EACCES");

        // Write channel rejects read action with 403 when allow_read_for_admin = false.
        let err = broker.write("zora.autodirect", "status", &json!({}), false).await.unwrap_err();
        assert_eq!(err.status, 403);
        // Write channel succeeds on declared write action.
        let ok = broker
            .write("zora.autodirect", "add_member", &json!({"target": "example.com"}), false)
            .await
            .unwrap();
        assert_eq!(ok["data"]["success"], json!(true));

        // Enriched metadata & limits fields are populated on list & status.
        let m0 = &list["modules"][0];
        assert_eq!(m0["name"], json!("AutoDirect"));
        assert_eq!(m0["enabled"], json!(true));
        assert_eq!(m0["verified"], json!(true));
        assert_eq!(m0["prev_version"], Value::Null);
        assert_eq!(m0["limits"]["max_rss_mb"], json!(32));
        assert_eq!(m0["limits"]["timeout_ms"], json!(2000));
        assert_eq!(st["name"], json!("AutoDirect"));
        assert_eq!(st["enabled"], json!(true));
        assert_eq!(st["verified"], json!(true));
        assert_eq!(st["prev_version"], Value::Null);
        assert_eq!(st["limits"]["max_rss_mb"], json!(32));

        // Disable via fallback keys (`action` + `module`), verify persistence & 403 refusal.
        let dis = broker
            .manage(&json!({ "action": "disable", "module": "zora.autodirect" }))
            .await
            .unwrap();
        assert_eq!(dis["enabled"], json!(false));
        assert!(dir.join("modules_disabled.json").is_file());
        assert_eq!(broker.status("zora.autodirect").await.unwrap()["state"], json!("disabled"));
        assert_eq!(broker.status("zora.autodirect").await.unwrap()["enabled"], json!(false));
        assert_eq!(
            broker.read("zora.autodirect", "status", &json!({})).await.unwrap_err().status,
            403
        );
        assert_eq!(
            broker.write("zora.autodirect", "add_member", &json!({"target": "a.com"}), false).await.unwrap_err().status,
            403
        );

        // Fresh broker reloads persisted disabled state, then re-enables cleanly.
        let broker2 = ModuleBroker::new(dir.clone(), dir.clone(), false);
        assert!(!broker2.is_enabled("zora.autodirect"));
        let en = broker2
            .manage(&json!({ "op": "enable", "id": "zora.autodirect" }))
            .await
            .unwrap();
        assert_eq!(en["enabled"], json!(true));
        assert!(broker2.read("zora.autodirect", "status", &json!({})).await.is_ok());

        // Invalid ID -> 400; unknown ID -> 404.
        assert_eq!(broker.status("../bad").await.unwrap_err().status, 400);
        assert_eq!(broker.status("zora.missing").await.unwrap_err().status, 404);

        broker2.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_catalog_url_archive_extract_and_uninstall_preserves_data() {
        let dir = std::env::temp_dir().join(format!(
            "zora-broker-lc-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);

        // Reject insecure http:// catalog URL.
        assert!(broker
            .manage(&json!({ "op": "set_catalog_url", "url": "http://bad.example/index.json" }))
            .await
            .is_err());
        let saved = broker
            .manage(&json!({ "op": "set_catalog_url", "url": "https://mirror.example/index.json" }))
            .await
            .unwrap();
        assert_eq!(saved["catalog_url"], "https://mirror.example/index.json");

        // Built-in L1 module cannot be uninstalled.
        let err = broker
            .manage(&json!({ "op": "uninstall", "id": "zora.autodirect" }))
            .await
            .unwrap_err();
        assert_eq!(err.status, 403);

        // Tar.gz verify + safe extract + bad sha256 rejection.
        let mut tar_buf = Vec::new();
        crate::ustar::write_tar_gz(
            &mut tar_buf,
            &[crate::ustar::TarEntry {
                path: "bin/demo".to_string(),
                mode: 0o755,
                mtime: 1_700_000_000,
                data: b"#!/bin/sh\necho ok\n".to_vec(),
            }],
        )
        .unwrap();
        let good_sha = zora_module::sha256_hex(&tar_buf);
        let stage = create_stage_dir(&dir, "demo").unwrap();
        assert!(verify_and_extract_archive(&tar_buf, &"0".repeat(64), &stage).is_err());
        assert_eq!(verify_and_extract_archive(&tar_buf, &good_sha, &stage).unwrap(), 1);
        assert!(stage.join("bin/demo").is_file());

        // Uninstall preserves data/ by default, purges only when purge_data=true.
        let mod_data = dir.join("modules/zora.demo.mod/data");
        fs::create_dir_all(&mod_data).unwrap();
        fs::write(mod_data.join("secret.json"), b"{}").unwrap();
        fs::create_dir_all(dir.join("modules/zora.demo.mod/bin")).unwrap();
        fs::write(dir.join("modules/zora.demo.mod/bin/demo"), b"x").unwrap();
        uninstall_module_files(&dir, "zora.demo.mod", false).unwrap();
        assert!(!dir.join("modules/zora.demo.mod/bin").exists());
        assert!(mod_data.join("secret.json").is_file());
        uninstall_module_files(&dir, "zora.demo.mod", true).unwrap();
        assert!(!dir.join("modules/zora.demo.mod").exists());

        // LuCI JS hot-delivery enforces official-signature-only guard (unsigned rejected).
        let fake_mod = dir.join("modules/zora.demo.ui");
        let fake_luci_root = dir.join("www-modules");
        fs::create_dir_all(fake_mod.join("luci")).unwrap();
        fs::write(fake_mod.join("luci/demo_ui.js"), b"'use strict';\n").unwrap();
        assert_eq!(detect_luci_module_name(&fake_mod), None);
        let synced = crate::module_download::sync_luci_assets_to(&fake_mod, &fake_luci_root).unwrap();
        assert!(synced.is_empty());
        assert!(!fake_luci_root.exists());
        assert!(crate::module_download::is_valid_luci_js_name("demo_ui.js"));
        assert!(!crate::module_download::is_valid_luci_js_name("Bad-Name.js"));
        fs::create_dir_all(&fake_luci_root).unwrap();
        fs::write(fake_luci_root.join("demo_ui.js"), b"'use strict';\n").unwrap();
        crate::module_download::remove_luci_assets_from(&fake_mod, &fake_luci_root);
        assert!(!fake_luci_root.join("demo_ui.js").exists());

        // Read-only broker blocks all manage ops.
        let ro = ModuleBroker::new(dir.clone(), dir.clone(), true);
        let ro_err = ro.manage(&json!({ "op": "catalog" })).await.unwrap_err();
        assert_eq!(ro_err.status, 403);

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_multi_source_manage_ops_add_toggle_remove_and_limits() {
        const ALT_PUBKEY_HEX: &str =
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";

        let dir = std::env::temp_dir().join(format!(
            "zora-broker-ms-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);

        // Initial catalog_sources has only Official.
        let listed = broker
            .manage(&json!({ "op": "catalog_sources" }))
            .await
            .unwrap();
        assert_eq!(listed["sources"].as_array().unwrap().len(), 1);
        assert_eq!(listed["sources"][0]["id"], json!("official"));
        assert_eq!(listed["sources"][0]["official"], json!(true));

        // Reject insecure http:// and invalid pubkey_hex.
        assert_eq!(
            broker
                .manage(&json!({
                    "op": "catalog_add_source",
                    "name": "Bad",
                    "url": "http://bad.example/index.json"
                }))
                .await
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(
            broker
                .manage(&json!({
                    "op": "catalog_add_source",
                    "name": "BadKey",
                    "url": "https://good.example/index.json",
                    "pubkey_hex": "deadbeef"
                }))
                .await
                .unwrap_err()
                .status,
            400
        );

        // Add custom source via JSON path opts (ubus style) with valid Ed25519 pubkey.
        let added = broker
            .manage(&json!({
                "op": "catalog_add_source",
                "id": "",
                "path": json!({
                    "name": "Community",
                    "url": "https://community.example/index.json",
                    "pubkey_hex": ALT_PUBKEY_HEX
                }).to_string()
            }))
            .await
            .unwrap();
        let added_id = added["source"]["id"].as_str().unwrap().to_string();
        assert!(added_id.starts_with("src_"));
        assert_eq!(added["source"]["official"], json!(false));
        assert_eq!(added["source"]["pubkey_hex"], json!(ALT_PUBKEY_HEX));
        assert_eq!(added["sources"].as_array().unwrap().len(), 2);

        // Reject duplicate URL (custom and official).
        assert_eq!(
            broker
                .manage(&json!({
                    "op": "catalog_add_source",
                    "url": "https://community.example/index.json"
                }))
                .await
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(
            broker
                .manage(&json!({
                    "op": "catalog_add_source",
                    "url": OFFICIAL_MODULES_CATALOG_URL
                }))
                .await
                .unwrap_err()
                .status,
            400
        );

        // Toggle custom source off, then back on.
        let toggled = broker
            .manage(&json!({
                "op": "catalog_toggle_source",
                "id": &added_id,
                "path": r#"{"enabled":false}"#
            }))
            .await
            .unwrap();
        assert_eq!(toggled["source"]["enabled"], json!(false));
        let toggled_on = broker
            .manage(&json!({
                "op": "catalog_toggle_source",
                "id": &added_id,
                "enabled": true
            }))
            .await
            .unwrap();
        assert_eq!(toggled_on["source"]["enabled"], json!(true));

        // Official cannot be removed (400).
        assert_eq!(
            broker
                .manage(&json!({ "op": "catalog_remove_source", "id": "official" }))
                .await
                .unwrap_err()
                .status,
            400
        );

        // Remove custom source cleanly.
        let removed = broker
            .manage(&json!({ "op": "catalog_remove_source", "id": &added_id }))
            .await
            .unwrap();
        assert_eq!(removed["sources"].as_array().unwrap().len(), 1);
        assert_eq!(removed["sources"][0]["id"], json!("official"));

        // Enforce MAX_CATALOG_SOURCES (8 = official + 7 custom).
        for i in 0..(MAX_CATALOG_SOURCES - 1) {
            broker
                .manage(&json!({
                    "op": "catalog_add_source",
                    "name": format!("Mirror {i}"),
                    "url": format!("https://m{i}.example/index.json")
                }))
                .await
                .unwrap();
        }
        assert_eq!(
            broker
                .manage(&json!({
                    "op": "catalog_add_source",
                    "name": "Overflow",
                    "url": "https://overflow.example/index.json"
                }))
                .await
                .unwrap_err()
                .status,
            400
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_multi_source_catalog_merge_prefers_official_and_handles_failures() {
        use zora_module::ModuleScope;

        let make_mod = |id: &str, name: &str, ver: &str| {
            let mut artifacts = BTreeMap::new();
            artifacts.insert(
                "x86_64".to_string(),
                CatalogArchArtifact {
                    url: format!("https://dl.example/{id}-{ver}.tar.gz"),
                    archive_sha256: "a".repeat(64),
                    package_sha256: "b".repeat(64),
                    size_bytes: 1024,
                    signature: None,
                },
            );
            CatalogModule {
                id: id.to_string(),
                name: name.to_string(),
                description: format!("{name} desc"),
                version: ver.to_string(),
                kind: ModuleKind::L2,
                scope: ModuleScope::Local,
                min_zorad_version: None,
                homepage: None,
                changelog: None,
                artifacts,
                versions: Vec::new(),
            }
        };

        let off_src = crate::module_download::official_catalog_source();
        let custom_src = CatalogSource {
            id: "src_11223344".into(),
            name: "Community".into(),
            url: "https://community.example/index.json".into(),
            enabled: true,
            official: false,
            pubkey_hex: None,
        };
        let broken_src = CatalogSource {
            id: "src_deadbeef".into(),
            name: "Broken".into(),
            url: "https://broken.example/index.json".into(),
            enabled: true,
            official: false,
            pubkey_hex: None,
        };
        let all_sources = vec![off_src.clone(), custom_src.clone(), broken_src.clone()];

        let off_index = CatalogIndex {
            schema_version: 1,
            generated_at: 1_700_000_100,
            modules: vec![
                make_mod("zora.shared", "Official Shared", "2.0.0"),
                make_mod("zora.only_official", "Only Official", "1.0.0"),
            ],
            signature: None,
        };
        let custom_index = CatalogIndex {
            schema_version: 1,
            generated_at: 1_700_000_200,
            modules: vec![
                make_mod("zora.shared", "Shadowed Custom", "9.9.9"),
                make_mod("zora.only_custom", "Only Custom", "1.2.0"),
            ],
            signature: None,
        };

        let resp = build_merged_catalog_response(
            OFFICIAL_MODULES_CATALOG_URL,
            &all_sources,
            vec![
                FetchedSourceCatalog {
                    source: off_src.clone(),
                    result: Ok((off_index, true)),
                },
                FetchedSourceCatalog {
                    source: custom_src.clone(),
                    result: Ok((custom_index, true)),
                },
                FetchedSourceCatalog {
                    source: broken_src.clone(),
                    result: Err("connection timed out".into()),
                },
            ],
            &BTreeMap::new(),
            "x86_64",
            "4.4.0",
        );

        assert_eq!(resp["success"], json!(true));
        assert_eq!(resp["verified"], json!(true));
        assert_eq!(resp["generated_at"], json!(1_700_000_200));
        assert_eq!(resp["count"], json!(3));
        let mods = resp["modules"].as_array().unwrap();
        assert_eq!(mods.len(), 3);

        // Official wins on duplicate ID `zora.shared` and falls back to 1-element versions[].
        let shared = mods.iter().find(|m| m["id"] == "zora.shared").unwrap();
        assert_eq!(shared["version"], json!("2.0.0"));
        assert_eq!(shared["name"], json!("Official Shared"));
        assert_eq!(shared["source_id"], json!("official"));
        assert_eq!(shared["source_official"], json!(true));
        let shared_vers = shared["versions"].as_array().unwrap();
        assert_eq!(shared_vers.len(), 1);
        assert_eq!(shared_vers[0]["version"], json!("2.0.0"));
        assert_eq!(shared_vers[0]["compatible"], json!(true));
        assert_eq!(shared_vers[0]["arch_supported"], json!(true));
        assert_eq!(shared_vers[0]["size_bytes"], json!(1024));
        assert_eq!(shared_vers[0]["archive_sha256"], json!("a".repeat(64)));

        // Unique custom module is kept and tagged with its custom source metadata.
        let custom = mods.iter().find(|m| m["id"] == "zora.only_custom").unwrap();
        assert_eq!(custom["version"], json!("1.2.0"));
        assert_eq!(custom["source_id"], json!("src_11223344"));
        assert_eq!(custom["source_name"], json!("Community"));
        assert_eq!(custom["source_url"], json!("https://community.example/index.json"));
        assert_eq!(custom["source_official"], json!(false));

        // Partial failure recorded cleanly in source_results.
        let results = resp["source_results"].as_array().unwrap();
        assert_eq!(results.len(), 3);
        assert_eq!(results[0]["ok"], json!(true));
        assert_eq!(results[1]["ok"], json!(true));
        assert_eq!(results[2]["ok"], json!(false));
        assert_eq!(results[2]["error"], json!("connection timed out"));

        // All sources failing returns clean success=false with source_results and no panic.
        let all_fail = build_merged_catalog_response(
            OFFICIAL_MODULES_CATALOG_URL,
            &all_sources,
            vec![FetchedSourceCatalog {
                source: broken_src,
                result: Err("offline".into()),
            }],
            &BTreeMap::new(),
            "x86_64",
            "4.4.0",
        );
        assert_eq!(all_fail["success"], json!(false));
        assert_eq!(all_fail["count"], json!(0));
        assert_eq!(all_fail["error"], json!("offline"));
        assert_eq!(all_fail["source_results"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn test_catalog_versions_merged_response_resolution_and_l2_prev_version() {
        use zora_module::catalog::CatalogVersion;
        use zora_module::ModuleScope;

        let make_art = |arch: &str, ver: &str, sha: char, size: u64| {
            let mut map = BTreeMap::new();
            map.insert(
                arch.to_string(),
                CatalogArchArtifact {
                    url: format!("https://dl.example/zora-ap-ssh-{ver}-{arch}.tar.gz"),
                    archive_sha256: sha.to_string().repeat(64),
                    package_sha256: "f".repeat(64),
                    size_bytes: size,
                    signature: None,
                },
            );
            map
        };

        let cat_mod = CatalogModule {
            id: "zora.ap.ssh".to_string(),
            name: "AP SSH".to_string(),
            description: "AP telemetry".to_string(),
            version: "0.2.0".to_string(),
            kind: ModuleKind::L2,
            scope: ModuleScope::Remote,
            min_zorad_version: Some("4.4.0".to_string()),
            homepage: None,
            changelog: Some("v0.2.0 release".to_string()),
            artifacts: make_art("x86_64", "0.2.0", '2', 2048),
            versions: vec![
                CatalogVersion {
                    version: "0.2.0".to_string(),
                    min_zorad_version: Some("4.4.0".to_string()),
                    changelog: Some("v0.2.0 release".to_string()),
                    artifacts: make_art("x86_64", "0.2.0", '2', 2048),
                },
                CatalogVersion {
                    version: "0.1.1".to_string(),
                    min_zorad_version: Some("4.4.0".to_string()),
                    changelog: Some("v0.1.1 fix".to_string()),
                    artifacts: make_art("x86_64", "0.1.1", '1', 1536),
                },
                CatalogVersion {
                    version: "0.3.0-next".to_string(),
                    min_zorad_version: Some("5.0.0".to_string()),
                    changelog: Some("future".to_string()),
                    artifacts: make_art("aarch64", "0.3.0-next", '3', 3072),
                },
            ],
        };

        // Verify resolve_catalog_version (default, top-level, historical, v-prefix, 404 missing).
        let (v_def, _, a_def) = resolve_catalog_version(&cat_mod, None).unwrap();
        assert_eq!(v_def, "0.2.0");
        assert_eq!(a_def["x86_64"].size_bytes, 2048);

        let (v_hist, min_hist, a_hist) = resolve_catalog_version(&cat_mod, Some("0.1.1")).unwrap();
        assert_eq!(v_hist, "0.1.1");
        assert_eq!(min_hist, Some("4.4.0"));
        assert_eq!(a_hist["x86_64"].size_bytes, 1536);

        let (v_pref, _, _) = resolve_catalog_version(&cat_mod, Some("v0.1.1")).unwrap();
        assert_eq!(v_pref, "0.1.1");

        let miss_err = resolve_catalog_version(&cat_mod, Some("9.9.9")).unwrap_err();
        assert_eq!(miss_err.code, ErrorCode::Enoent);
        assert_eq!(BrokerRpcError::from_module_err(&miss_err).status, 404);

        // Verify build_merged_catalog_response exposes versions[] with per-version compat & arch flags.
        let off_src = crate::module_download::official_catalog_source();
        let resp = build_merged_catalog_response(
            OFFICIAL_MODULES_CATALOG_URL,
            std::slice::from_ref(&off_src),
            vec![FetchedSourceCatalog {
                source: off_src.clone(),
                result: Ok((
                    CatalogIndex {
                        schema_version: 1,
                        generated_at: 1_798_625_000,
                        modules: vec![cat_mod],
                        signature: None,
                    },
                    true,
                )),
            }],
            &BTreeMap::from([("zora.ap.ssh".to_string(), "0.1.1".to_string())]),
            "x86_64",
            "4.4.0",
        );

        let m = &resp["modules"][0];
        let vers = m["versions"].as_array().unwrap();
        assert_eq!(vers.len(), 3);
        assert_eq!(vers[0]["version"], json!("0.2.0"));
        assert_eq!(vers[0]["compatible"], json!(true));
        assert_eq!(vers[0]["arch_supported"], json!(true));
        assert_eq!(vers[0]["size_bytes"], json!(2048));
        assert_eq!(vers[0]["archive_sha256"], json!("2".repeat(64)));

        assert_eq!(vers[1]["version"], json!("0.1.1"));
        assert_eq!(vers[1]["changelog"], json!("v0.1.1 fix"));
        assert_eq!(vers[1]["min_zorad_version"], json!("4.4.0"));
        assert_eq!(vers[1]["compatible"], json!(true));
        assert_eq!(vers[1]["arch_supported"], json!(true));
        assert_eq!(vers[1]["size_bytes"], json!(1536));

        assert_eq!(vers[2]["version"], json!("0.3.0-next"));
        assert_eq!(vers[2]["compatible"], json!(false));
        assert_eq!(vers[2]["arch_supported"], json!(false));
        assert_eq!(vers[2]["size_bytes"], Value::Null);
        assert_eq!(vers[2]["archive_sha256"], Value::Null);

        // Verify list() and status() emit prev_version for installed L2 modules with .prev/.
        let dir = std::env::temp_dir().join(format!(
            "zora-broker-prev-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("modules.d")).unwrap();
        fs::write(dir.join("modules.d/.allow_unsigned"), b"").unwrap();
        fs::write(
            dir.join("modules.d/zora.ap.ssh.json"),
            r#"{"id":"zora.ap.ssh","version":"0.2.0","kind":"l2","read_actions":["status"],"write_actions":[],"allowed_paths":["data"],"ui_entry":null,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","signature":null,"limits":{"mem_mb":16,"rpc_timeout_ms":2000,"job_timeout_ms":5000}}"#,
        )
        .unwrap();
        let prev_dir = dir.join("modules/.prev/zora.ap.ssh");
        fs::create_dir_all(&prev_dir).unwrap();
        fs::write(
            prev_dir.join("manifest.json"),
            r#"{"id":"zora.ap.ssh","version":"0.1.1"}"#,
        )
        .unwrap();

        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);
        let list = broker.list();
        let l2_item = list["modules"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == "zora.ap.ssh")
            .unwrap();
        assert_eq!(l2_item["has_prev"], json!(true));
        assert_eq!(l2_item["prev_version"], json!("0.1.1"));

        let st = broker.status("zora.ap.ssh").await.unwrap();
        assert_eq!(st["has_prev"], json!(true));
        assert_eq!(st["prev_version"], json!("0.1.1"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_module_upgrade_preserves_data_when_new_package_ships_empty_data_dir() {
        let dir = std::env::temp_dir().join(format!(
            "zora-broker-upg-data-{}-{}",
            std::process::id(),
            crate::write_util::next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("modules.d")).unwrap();

        let make_pkg = |pkg_dir: &Path, ver: &str, with_empty_data: bool| {
            fs::create_dir_all(pkg_dir.join("bin")).unwrap();
            let bin_bytes = format!("#!/bin/sh\necho {ver}\n").into_bytes();
            let bin_path = pkg_dir.join("bin/demo");
            fs::write(&bin_path, &bin_bytes).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&bin_path, fs::Permissions::from_mode(0o755)).unwrap();
            }
            if with_empty_data {
                fs::create_dir_all(pkg_dir.join("data")).unwrap();
            }
            let sha = zora_module::package_sha256(&[(
                "bin/demo".to_string(),
                bin_bytes,
                0o755,
            )])
            .unwrap();
            let mf = json!({
                "id": "zora.test.demo",
                "version": ver,
                "kind": "l2",
                "read_actions": ["status"],
                "write_actions": [],
                "allowed_paths": ["data"],
                "ui_entry": null,
                "sha256": sha,
                "signature": null,
                "limits": {
                    "mem_mb": 16,
                    "rpc_timeout_ms": 2000,
                    "job_timeout_ms": 5000
                }
            });
            fs::write(pkg_dir.join("manifest.json"), mf.to_string()).unwrap();
        };

        let pkg_v1 = dir.join("stage-v1");
        let pkg_v2 = dir.join("stage-v2");
        make_pkg(&pkg_v1, "1.0.0", false);
        make_pkg(&pkg_v2, "2.0.0", true);

        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);

        // Without modules.d/.allow_unsigned marker, allow_unsigned=true must be rejected (403).
        let err = broker
            .manage(&json!({
                "op": "install",
                "path": pkg_v1.display().to_string(),
                "allow_unsigned": true
            }))
            .await
            .unwrap_err();
        assert_eq!(err.status, 403);

        // With marker file present, install v1, write user state in data/, then upgrade to v2
        // whose package contains an empty data/ directory.
        fs::write(dir.join("modules.d/.allow_unsigned"), b"").unwrap();
        let r1 = broker
            .manage(&json!({
                "op": "install",
                "path": pkg_v1.display().to_string()
            }))
            .await
            .unwrap();
        assert_eq!(r1["version"], json!("1.0.0"));

        let user_data_dir = dir.join("modules/zora.test.demo/data");
        fs::create_dir_all(&user_data_dir).unwrap();
        fs::write(user_data_dir.join("user_cfg.json"), br#"{"keep":true}"#).unwrap();

        // Simulate empty data/ created during upgrade by installing v2 (which ships empty data/)
        // and also verify direct install_staged_with_data_preserve when active_data is empty.
        let r2 = broker
            .manage(&json!({
                "op": "install",
                "path": pkg_v2.display().to_string()
            }))
            .await
            .unwrap();
        assert_eq!(r2["version"], json!("2.0.0"));
        assert_eq!(
            fs::read_to_string(dir.join("modules/zora.test.demo/data/user_cfg.json")).unwrap(),
            r#"{"keep":true}"#
        );

        // Also test when the new package creates an explicit empty `data/` inside active dir
        // (e.g. if installer copied an empty dir or placeholder).
        let pkg_v3 = dir.join("stage-v3");
        make_pkg(&pkg_v3, "3.0.0", false);
        fs::create_dir_all(pkg_v3.join("data")).unwrap();
        let root = dir.join("modules");
        // Verify install_staged_with_data_preserve directly even if active_data already exists empty.
        let _ = install_staged_with_data_preserve(&root, "zora.test.demo", &pkg_v3, &[], true)
            .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("zora.test.demo/data/user_cfg.json")).unwrap(),
            r#"{"keep":true}"#
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_parse_proc_vm_rss_kb_and_find_l2_module_rss_in_fake_proc() {
        // Direct VmRSS parsing: valid, missing, and malformed lines.
        let sample_status =
            "Name:\tzora-mod-ap-ssh\nState:\tS (sleeping)\nVmPeak:\t   32768 kB\nVmRSS:\t   28672 kB\nRssAnon:\t20000 kB\n";
        assert_eq!(parse_proc_vm_rss_kb(sample_status), Some(28_672));
        assert_eq!(parse_proc_vm_rss_kb("Name:\tkthreadd\nState:\tS\n"), None);
        assert_eq!(parse_proc_vm_rss_kb("VmRSS:\t   1234 MB\n"), None);
        assert_eq!(parse_proc_vm_rss_kb("VmRSS:\t   notanum kB\n"), None);

        // 1.5x soft headroom math: 16 MB -> 24_576 kB.
        assert_eq!(rss_soft_limit_kb(16), 24_576);
        assert_eq!(rss_soft_limit_kb(32), 49_152);

        let dir = std::env::temp_dir().join(format!(
            "zora-broker-fakeproc-{}-{}",
            std::process::id(),
            crate::write_util::next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&dir);
        let fake_proc = dir.join("proc");
        fs::create_dir_all(fake_proc.join("1001")).unwrap();
        fs::create_dir_all(fake_proc.join("2002")).unwrap();
        fs::create_dir_all(fake_proc.join("3003")).unwrap();
        fs::create_dir_all(fake_proc.join("notapid")).unwrap();

        // Unrelated process.
        fs::write(fake_proc.join("1001/cmdline"), b"/usr/sbin/dnsmasq\0-C\0/etc/dnsmasq.conf\0")
            .unwrap();
        fs::write(fake_proc.join("1001/status"), "Name:\tdnsmasq\nVmRSS:\t 99999 kB\n").unwrap();

        // Target L2 module under /etc/zora/modules/zora.ap.ssh/ exceeding 1.5x of 16 MB (24_576 kB).
        fs::write(
            fake_proc.join("2002/cmdline"),
            b"/etc/zora/modules/zora.ap.ssh/bin/ap_ssh\0--socket\0/var/run/zora-modules/zora.ap.ssh.sock\0--data-dir\0/etc/zora/modules/zora.ap.ssh/data\0",
        )
        .unwrap();
        fs::write(fake_proc.join("2002/status"), sample_status).unwrap();

        // Another L2 module matched by zora-mod-<slug> binary name.
        fs::write(
            fake_proc.join("3003/cmdline"),
            b"/usr/bin/zora-mod-net-probe\0--data-dir\0/tmp/d\0",
        )
        .unwrap();
        fs::write(fake_proc.join("3003/status"), "Name:\tzora-mod-net-probe\nVmRSS:\t 8192 kB\n")
            .unwrap();

        // Exact PID + VmRSS match and no prefix false positive for sibling `zora.ap`.
        assert_eq!(
            find_l2_module_rss_kb("zora.ap.ssh", &fake_proc),
            Some((2002, 28_672))
        );
        assert_eq!(find_l2_module_rss_kb("zora.ap", &fake_proc), None);
        assert_eq!(
            find_l2_module_rss_kb("zora.net.probe", &fake_proc),
            Some((3003, 8_192))
        );
        assert_eq!(
            find_l2_module_rss_kb("zora.missing.mod", &fake_proc),
            None
        );
        assert_eq!(
            find_l2_module_rss_kb("zora.ap.ssh", &dir.join("no-such-proc")),
            None
        );

        // Threshold breach detection + 120s RSS restart cooldown via ModuleBroker.
        fs::create_dir_all(dir.join("modules.d")).unwrap();
        fs::write(dir.join("modules.d/.allow_unsigned"), b"").unwrap();
        fs::write(
            dir.join("modules.d/zora.ap.ssh.json"),
            r#"{"id":"zora.ap.ssh","version":"0.2.0","kind":"l2","read_actions":["status"],"write_actions":[],"allowed_paths":["data"],"ui_entry":null,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","signature":null,"limits":{"mem_mb":16,"rpc_timeout_ms":2000,"job_timeout_ms":5000}}"#,
        )
        .unwrap();
        let sock_path = dir.join("zora.ap.ssh.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&sock_path).unwrap();

        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);
        {
            let mut l2 = broker.l2.lock().unwrap();
            l2.get_mut("zora.ap.ssh").unwrap().socket_path = sock_path.clone();
        }

        // At t=100: 28_672 kB > 24_576 kB -> triggers rss_limit_restart.
        let ev1 = broker
            .healthcheck_and_heal_l2_modules_with_proc_root(100, &fake_proc)
            .await;
        assert_eq!(ev1.len(), 1);
        assert_eq!(ev1[0].id, "zora.ap.ssh");
        assert_eq!(ev1[0].action, "rss_limit_restart");
        assert!(ev1[0].detail.contains("28672"));

        // At t=219 (< 120s cooldown): suppressed.
        let ev2 = broker
            .healthcheck_and_heal_l2_modules_with_proc_root(219, &fake_proc)
            .await;
        assert!(ev2.is_empty());

        // At t=220 (>= 120s cooldown): triggers again.
        let ev3 = broker
            .healthcheck_and_heal_l2_modules_with_proc_root(220, &fake_proc)
            .await;
        assert_eq!(ev3.len(), 1);
        assert_eq!(ev3[0].action, "rss_limit_restart");

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_l2_circuit_open_auto_heals_after_cooldown_and_read_only_is_noop() {
        let dir = std::env::temp_dir().join(format!(
            "zora-broker-heal-{}-{}",
            std::process::id(),
            crate::write_util::next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("modules.d")).unwrap();
        fs::write(dir.join("modules.d/.allow_unsigned"), b"").unwrap();
        fs::write(
            dir.join("modules.d/zora.ap.ssh.json"),
            r#"{"id":"zora.ap.ssh","version":"0.2.0","kind":"l2","read_actions":["status"],"write_actions":[],"allowed_paths":["data"],"ui_entry":null,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","signature":null,"limits":{"mem_mb":16,"rpc_timeout_ms":2000,"job_timeout_ms":5000}}"#,
        )
        .unwrap();

        let missing_sock = dir.join("missing.sock");

        // 1. Read-only broker MUST perform zero mutations even when cooldown has elapsed.
        let ro = ModuleBroker::new(dir.clone(), dir.clone(), true);
        {
            let mut l2 = ro.l2.lock().unwrap();
            let entry = l2.get_mut("zora.ap.ssh").unwrap();
            entry.socket_path = missing_sock.clone();
            for t in [10, 20, 30, 40, 50] {
                let _ = entry.supervisor.record_crash(t);
            }
            assert!(entry.supervisor.is_tripped());
        }
        let ro_events = ro.healthcheck_and_heal_l2_modules(500).await;
        assert!(ro_events.is_empty());
        assert!(
            ro.l2.lock().unwrap().get("zora.ap.ssh").unwrap().supervisor.is_tripped(),
            "--read-only must never mutate supervisor state"
        );

        // 2. Writable broker: circuit stays open before 300s, auto-heals at >=300s.
        let broker = ModuleBroker::new(dir.clone(), dir.clone(), false);
        {
            let mut l2 = broker.l2.lock().unwrap();
            let entry = l2.get_mut("zora.ap.ssh").unwrap();
            entry.socket_path = missing_sock.clone();
            for t in [10, 20, 30, 40, 50] {
                let _ = entry.supervisor.record_crash(t);
            }
            assert!(entry.supervisor.is_tripped());
        }

        // Before 300s cooldown (opened at t=50 -> due at t=350): stays tripped, no events.
        let before = broker.healthcheck_and_heal_l2_modules(349).await;
        assert!(before.is_empty());
        assert!(
            broker
                .l2
                .lock()
                .unwrap()
                .get("zora.ap.ssh")
                .unwrap()
                .supervisor
                .is_tripped()
        );

        // At t=350 (>= 300s): circuit resets for probe and emits circuit_auto_heal.
        let healed = broker.healthcheck_and_heal_l2_modules(350).await;
        assert_eq!(healed.len(), 1);
        assert_eq!(healed[0].id, "zora.ap.ssh");
        assert_eq!(healed[0].action, "circuit_auto_heal");
        assert!(
            !broker
                .l2
                .lock()
                .unwrap()
                .get("zora.ap.ssh")
                .unwrap()
                .supervisor
                .is_tripped()
        );

        // 3. Subsequent dead-socket healthchecks honor exponential backoff (1s -> 2s).
        // First dead probe at t=351 -> respawns and schedules next_restart_at = 352.
        let r1 = broker.healthcheck_and_heal_l2_modules(351).await;
        assert_eq!(r1.len(), 1);
        assert_eq!(r1[0].action, "respawned");
        // Immediately at t=351 again: backoff not elapsed yet -> no-op.
        assert!(broker.healthcheck_and_heal_l2_modules(351).await.is_empty());
        // At t=352: backoff elapsed -> respawns again and schedules 2s backoff (t=354).
        let r2 = broker.healthcheck_and_heal_l2_modules(352).await;
        assert_eq!(r2.len(), 1);
        assert_eq!(r2[0].action, "respawned");
        assert!(broker.healthcheck_and_heal_l2_modules(353).await.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
