//! Runtime bridge attaching `zora-logs-db` (`LogsDb` + `BlobStore`) into `ZoraDispatcher`.
//!
//! Hot 1s/2s poll paths enqueue rows into bounded in-memory queues with O(1) push and
//! zero blocking SQLite I/O; periodic checkpoints and graceful shutdown drain the queues
//! in batched `spawn_blocking` transactions (zero per-row fsync).

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use tracing::{debug, warn};
use zora_logs_db::{
    default_cache_size_for_tier, BlobMeta, BlobStore, BlobStoreConfig, DnsLogRow, DnsQuery,
    EvlogQuery, EvlogRow, FlowLogRow, FlowQuery, LogsDb, LogsDbConfig, LogsTier, PruneStats,
};

use crate::ringlog::{DnsLogEntry, FlowLogEntry};
use crate::state::StorageTier;

const MAX_PENDING_DNS: usize = 4096;
const MAX_PENDING_FLOW: usize = 4096;
const MAX_PENDING_EVLOG: usize = 2048;

pub(crate) fn storage_tier_to_logs_tier(tier: StorageTier) -> LogsTier {
    match tier {
        StorageTier::Tiny => LogsTier::Tiny,
        StorageTier::Balanced => LogsTier::Balanced,
        StorageTier::Archive => LogsTier::Archive,
    }
}

pub(crate) fn logs_tier_code(tier: LogsTier) -> u8 {
    match tier {
        LogsTier::Tiny => 0,
        LogsTier::Balanced => 1,
        LogsTier::Archive => 2,
    }
}

pub(crate) fn logs_tier_name(code: u8) -> &'static str {
    match code {
        0 => "tiny",
        2 => "archive",
        _ => "balanced",
    }
}

/// Resolve the default `logs.db` path for a given storage tier.
/// - `tiny` -> `<tmp_dir>/zora-logs.db` (defaults to `/tmp/zora-logs.db` on router,
///   isolated under the test temp directory in unit tests)
/// - `balanced` / `archive` -> `<history_dir>/logs.db`
pub(crate) fn resolve_logs_db_path(tier: StorageTier, history_dir: &Path, tmp_dir: &Path) -> PathBuf {
    match tier {
        StorageTier::Tiny => tmp_dir.join("zora-logs.db"),
        StorageTier::Balanced | StorageTier::Archive => history_dir.join("logs.db"),
    }
}

pub(crate) struct LogsBridge {
    db: Arc<Mutex<Option<LogsDb>>>,
    blobs: Arc<Mutex<Option<BlobStore>>>,
    path: RwLock<PathBuf>,
    tier_code: AtomicU8,
    read_only: bool,
    pending_dns: Mutex<VecDeque<DnsLogRow>>,
    pending_flow: Mutex<VecDeque<FlowLogRow>>,
    pending_evlog: Mutex<VecDeque<EvlogRow>>,
}

impl LogsBridge {
    pub(crate) fn open(
        tier: StorageTier,
        history_dir: &Path,
        tmp_dir: &Path,
        read_only: bool,
    ) -> Self {
        let logs_tier = storage_tier_to_logs_tier(tier);
        let db_path = resolve_logs_db_path(tier, history_dir, tmp_dir);
        let blob_path = db_path
            .parent()
            .unwrap_or(history_dir)
            .join("timeslice-blobs.db");

        let opened_db = if read_only {
            if db_path.is_file() {
                // Use mode=ro (never immutable=1) on live DB paths so active -wal frames
                // are read consistently without stale/Corrupt page errors.
                let mut cfg = LogsDbConfig::new(&db_path);
                cfg.cache_size = default_cache_size_for_tier(logs_tier);
                cfg.read_only = true;
                match LogsDb::open(cfg) {
                    Ok(db) => Some(db),
                    Err(e) => {
                        debug!(path = %db_path.display(), error = %e, "read-only logs.db open skipped");
                        None
                    }
                }
            } else {
                None
            }
        } else {
            let mut cfg = LogsDbConfig::new(&db_path);
            cfg.cache_size = default_cache_size_for_tier(logs_tier);
            match LogsDb::open(cfg) {
                Ok(db) => Some(db),
                Err(e) => {
                    warn!(path = %db_path.display(), error = %e, "logs.db open failed; running ringlog-only");
                    None
                }
            }
        };

        let opened_blobs = if read_only {
            if blob_path.is_file() {
                BlobStore::open_with_config(BlobStoreConfig::new(&blob_path).read_only(true)).ok()
            } else {
                None
            }
        } else {
            BlobStore::open(&blob_path).ok()
        };

        Self {
            db: Arc::new(Mutex::new(opened_db)),
            blobs: Arc::new(Mutex::new(opened_blobs)),
            path: RwLock::new(db_path),
            tier_code: AtomicU8::new(logs_tier_code(logs_tier)),
            read_only,
            pending_dns: Mutex::new(VecDeque::new()),
            pending_flow: Mutex::new(VecDeque::new()),
            pending_evlog: Mutex::new(VecDeque::new()),
        }
    }

    pub(crate) fn path(&self) -> PathBuf {
        self.path
            .read()
            .map(|p| p.clone())
            .unwrap_or_else(|e| e.into_inner().clone())
    }

    pub(crate) fn tier_str(&self) -> &'static str {
        logs_tier_name(self.tier_code.load(Ordering::Acquire))
    }

    pub(crate) fn is_active(&self) -> bool {
        self.db
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false)
    }

    pub(crate) fn enqueue_dns(&self, entry: &DnsLogEntry) {
        if self.read_only {
            return;
        }
        let row = DnsLogRow {
            ts: entry.ts.min(i64::MAX as u64) as i64,
            client_key: entry.client_ip.clone(),
            domain: entry.domain.clone(),
            qtype: entry.qtype.clone(),
            rcode: i64::from(entry.rcode),
            blocked: entry.status == "blocked",
            upstream: entry.source.clone(),
            latency_ms: 0,
        };
        let mut q = self.pending_dns.lock().unwrap_or_else(|e| e.into_inner());
        while q.len() >= MAX_PENDING_DNS {
            q.pop_front();
        }
        q.push_back(row);
    }

    pub(crate) fn enqueue_flows(&self, entries: &[FlowLogEntry]) {
        if self.read_only || entries.is_empty() {
            return;
        }
        let mut q = self.pending_flow.lock().unwrap_or_else(|e| e.into_inner());
        for e in entries {
            let dur = e.ts.saturating_sub(e.start_ts).min(i64::MAX as u64) as i64;
            let row = FlowLogRow {
                ts: e.ts.min(i64::MAX as u64) as i64,
                src_key: e.client_ip.clone(),
                dst_ip: e.dst_ip.clone(),
                dst_port: i64::from(e.dst_port),
                proto: e.proto.clone(),
                domain: e.domain.clone(),
                app: e.app.clone(),
                outbound: e.outbound.clone(),
                node: e.node.clone(),
                up_bytes: e.up.min(i64::MAX as u64) as i64,
                dn_bytes: e.dn.min(i64::MAX as u64) as i64,
                duration_s: dur,
            };
            while q.len() >= MAX_PENDING_FLOW {
                q.pop_front();
            }
            q.push_back(row);
        }
    }

    pub(crate) fn enqueue_evlog(
        &self,
        ts: u64,
        level: &str,
        kind: &str,
        device_key: &str,
        summary: &str,
        detail_json: &str,
    ) {
        if self.read_only {
            return;
        }
        let row = EvlogRow {
            ts: ts.min(i64::MAX as u64) as i64,
            level: level.to_string(),
            kind: kind.to_string(),
            device_key: device_key.to_string(),
            summary: summary.to_string(),
            detail_json: detail_json.to_string(),
        };
        let mut q = self.pending_evlog.lock().unwrap_or_else(|e| e.into_inner());
        while q.len() >= MAX_PENDING_EVLOG {
            q.pop_front();
        }
        q.push_back(row);
    }

    /// Drain pending queues and write batched transactions via `spawn_blocking`
    /// (zero per-row fsync). On open or insert failure, failed batches are
    /// re-queued into the bounded `VecDeque`s so rows are not silently lost.
    pub(crate) async fn flush_pending_async(&self) -> (usize, usize, usize) {
        if self.read_only {
            return (0, 0, 0);
        }
        let dns: Vec<DnsLogRow> = {
            let mut q = self.pending_dns.lock().unwrap_or_else(|e| e.into_inner());
            q.drain(..).collect()
        };
        let flow: Vec<FlowLogRow> = {
            let mut q = self.pending_flow.lock().unwrap_or_else(|e| e.into_inner());
            q.drain(..).collect()
        };
        let ev: Vec<EvlogRow> = {
            let mut q = self.pending_evlog.lock().unwrap_or_else(|e| e.into_inner());
            q.drain(..).collect()
        };
        if dns.is_empty() && flow.is_empty() && ev.is_empty() {
            return (0, 0, 0);
        }
        let db_arc = Arc::clone(&self.db);
        let path = self.path();
        let tier = self.current_logs_tier();
        let res = tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_none() {
                let mut cfg = LogsDbConfig::new(&path);
                cfg.cache_size = default_cache_size_for_tier(tier);
                match LogsDb::open(cfg) {
                    Ok(reopened) => *guard = Some(reopened),
                    Err(e) => {
                        warn!(
                            path = %path.display(),
                            error = %e,
                            "logs.db reopen failed; re-queuing pending batches"
                        );
                        return (0, 0, 0, dns, flow, ev);
                    }
                }
            }
            let Some(db) = guard.as_mut() else {
                return (0, 0, 0, dns, flow, ev);
            };
            let (d, failed_dns) = if dns.is_empty() {
                (0, Vec::new())
            } else {
                match db.insert_dns_batch(&dns) {
                    Ok(n) => (n, Vec::new()),
                    Err(e) => {
                        warn!(error = %e, rows = dns.len(), "logs.db insert_dns_batch failed; re-queuing");
                        (0, dns)
                    }
                }
            };
            let (f, failed_flow) = if flow.is_empty() {
                (0, Vec::new())
            } else {
                match db.insert_flow_batch(&flow) {
                    Ok(n) => (n, Vec::new()),
                    Err(e) => {
                        warn!(error = %e, rows = flow.len(), "logs.db insert_flow_batch failed; re-queuing");
                        (0, flow)
                    }
                }
            };
            let (ev_n, failed_ev) = if ev.is_empty() {
                (0, Vec::new())
            } else {
                match db.insert_evlog_batch(&ev) {
                    Ok(n) => (n, Vec::new()),
                    Err(e) => {
                        warn!(error = %e, rows = ev.len(), "logs.db insert_evlog_batch failed; re-queuing");
                        (0, ev)
                    }
                }
            };
            (d, f, ev_n, failed_dns, failed_flow, failed_ev)
        })
        .await;

        match res {
            Ok((d, f, ev_n, failed_dns, failed_flow, failed_ev)) => {
                requeue_failed_batch(&self.pending_dns, failed_dns, MAX_PENDING_DNS);
                requeue_failed_batch(&self.pending_flow, failed_flow, MAX_PENDING_FLOW);
                requeue_failed_batch(&self.pending_evlog, failed_ev, MAX_PENDING_EVLOG);
                (d, f, ev_n)
            }
            Err(e) => {
                warn!(error = %e, "logs.db flush blocking task failed");
                (0, 0, 0)
            }
        }
    }

    pub(crate) async fn prune_and_vacuum_async(&self, now_ts: i64) -> Option<PruneStats> {
        if self.read_only {
            return None;
        }
        let db_arc = Arc::clone(&self.db);
        tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_mut()
                .and_then(|db| db.prune_and_vacuum_at(now_ts).ok())
        })
        .await
        .ok()
        .flatten()
    }

    pub(crate) async fn checkpoint_truncate_async(&self) {
        let _ = self.checkpoint_truncate_result_async().await;
    }

    async fn checkpoint_truncate_result_async(&self) -> bool {
        if self.read_only {
            return false;
        }
        let db_arc = Arc::clone(&self.db);
        tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                match db.checkpoint_truncate() {
                    Ok(()) => true,
                    Err(e) => {
                        warn!(error = %e, "logs.db wal_checkpoint(TRUNCATE) failed");
                        false
                    }
                }
            } else {
                false
            }
        })
        .await
        .unwrap_or(false)
    }

    /// Run a `TRUNCATE` WAL checkpoint when `<db_path>-wal` exceeds `threshold_bytes`.
    /// Returns `true` only when a checkpoint ran and succeeded.
    pub async fn checkpoint_if_wal_exceeds(&self, threshold_bytes: u64) -> bool {
        if self.read_only {
            return false;
        }
        let exceeds = {
            let guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .map(|db| db.wal_size_bytes() > threshold_bytes)
                .unwrap_or(false)
        };
        if !exceeds {
            return false;
        }
        self.checkpoint_truncate_result_async().await
    }

    #[allow(dead_code)]
    pub(crate) async fn query_dns_async(&self, query: DnsQuery) -> Vec<DnsLogRow> {
        let db_arc = Arc::clone(&self.db);
        tokio::task::spawn_blocking(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .and_then(|db| db.query_dns(&query).ok())
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default()
    }

    #[allow(dead_code)]
    pub(crate) async fn query_flow_async(&self, query: FlowQuery) -> Vec<FlowLogRow> {
        let db_arc = Arc::clone(&self.db);
        tokio::task::spawn_blocking(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .and_then(|db| db.query_flow(&query).ok())
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default()
    }

    #[allow(dead_code)]
    pub(crate) async fn query_evlog_async(&self, query: EvlogQuery) -> Vec<EvlogRow> {
        let db_arc = Arc::clone(&self.db);
        tokio::task::spawn_blocking(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .and_then(|db| db.query_evlog(&query).ok())
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default()
    }

    fn current_logs_tier(&self) -> LogsTier {
        match self.tier_code.load(Ordering::Acquire) {
            0 => LogsTier::Tiny,
            2 => LogsTier::Archive,
            _ => LogsTier::Balanced,
        }
    }

    pub(crate) fn blob_path(&self) -> PathBuf {
        let p = self.path();
        p.parent()
            .unwrap_or_else(|| Path::new("."))
            .join("timeslice-blobs.db")
    }

    #[allow(dead_code)]
    pub(crate) fn put_timeslice_blob(
        &self,
        day: &str,
        raw: &[u8],
        updated_ts: i64,
    ) -> Result<(), String> {
        if self.read_only {
            return Ok(());
        }
        let mut guard = self.blobs.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            if let Ok(store) = BlobStore::open(self.blob_path()) {
                *guard = Some(store);
            }
        }
        let Some(store) = guard.as_mut() else {
            return Ok(());
        };
        store
            .put(day, raw, updated_ts)
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    #[allow(dead_code)]
    pub(crate) fn list_timeslice_blobs(&self) -> Vec<BlobMeta> {
        let guard = self.blobs.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .as_ref()
            .and_then(|s| s.list().ok())
            .unwrap_or_default()
    }

    /// Total bytes on disk across `logs.db`, `-wal`, `-shm` (plus blob store if present).
    pub(crate) fn disk_bytes(&self) -> u64 {
        let p = self.path();
        let mut total = sqlite_bundle_bytes(&p);
        let blob_p = p.parent().map(|d| d.join("timeslice-blobs.db"));
        if let Some(bp) = blob_p {
            total = total.saturating_add(sqlite_bundle_bytes(&bp));
        }
        total
    }

    #[allow(dead_code)]
    pub(crate) fn counts(&self) -> (u64, u64, u64) {
        self.counts_and_active().1
    }

    /// Return `(is_active, (dns_rows, flow_rows, evlog_rows))` under one lock acquisition.
    pub(crate) fn counts_and_active(&self) -> (bool, (u64, u64, u64)) {
        let guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let Some(db) = guard.as_ref() else {
            return (false, (0, 0, 0));
        };
        (
            true,
            (
                db.count_dns().unwrap_or(0),
                db.count_flow().unwrap_or(0),
                db.count_evlog().unwrap_or(0),
            ),
        )
    }

    #[allow(dead_code)]
    pub(crate) fn quick_check_ok(&self) -> Option<bool> {
        let guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().map(|db| db.quick_check_ok().unwrap_or(false))
    }

    pub(crate) fn backup_into(&self, dest: &Path) -> Result<(), String> {
        let mut guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() && !self.read_only {
            let path = self.path();
            let mut cfg = LogsDbConfig::new(&path);
            cfg.cache_size = default_cache_size_for_tier(self.current_logs_tier());
            if let Ok(reopened) = LogsDb::open(cfg) {
                *guard = Some(reopened);
            }
        }
        let Some(db) = guard.as_ref() else {
            return Err("logs.db is not active".to_string());
        };
        db.backup_into(dest).map_err(|e| e.to_string())
    }

    pub(crate) fn backup_blobs_into(&self, dest: &Path) -> Result<u64, String> {
        let mut guard = self.blobs.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() && !self.read_only {
            let blob_path = self.blob_path();
            if blob_path.is_file() {
                if let Ok(reopened) = BlobStore::open(&blob_path) {
                    *guard = Some(reopened);
                }
            }
        }
        let Some(store) = guard.as_ref() else {
            return Err("timeslice-blobs.db is not active".to_string());
        };
        store.backup_into(dest)
    }

    /// Drop open `LogsDb` and `BlobStore` handles before an external atomic DB replacement.
    pub(crate) fn close_handles(&self) {
        self.pending_dns.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.pending_flow.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.pending_evlog.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let mut db_guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let mut blobs_guard = self.blobs.lock().unwrap_or_else(|e| e.into_inner());
        drop(db_guard.take());
        drop(blobs_guard.take());
    }

    /// Update active tier/path (e.g. after a restore changed `storage_policy.json`) and reopen.
    pub(crate) fn reopen_at(
        &self,
        tier: StorageTier,
        history_dir: &Path,
        tmp_dir: &Path,
    ) -> Result<(), String> {
        let logs_tier = storage_tier_to_logs_tier(tier);
        let new_path = resolve_logs_db_path(tier, history_dir, tmp_dir);
        self.tier_code
            .store(logs_tier_code(logs_tier), Ordering::Release);
        {
            let mut w = self.path.write().unwrap_or_else(|e| e.into_inner());
            *w = new_path;
        }
        self.reopen()
    }

    /// Reopen live `LogsDb` and `BlobStore` handles (e.g. after `.tar.gz` restore).
    pub(crate) fn reopen(&self) -> Result<(), String> {
        let path = self.path();
        let blob_path = self.blob_path();
        let tier = self.current_logs_tier();
        let mut db_guard = self.db.lock().unwrap_or_else(|e| e.into_inner());
        let mut blobs_guard = self.blobs.lock().unwrap_or_else(|e| e.into_inner());
        drop(db_guard.take());
        drop(blobs_guard.take());
        if self.read_only {
            if path.is_file() {
                let mut cfg = LogsDbConfig::new(&path);
                cfg.cache_size = default_cache_size_for_tier(tier);
                cfg.read_only = true;
                *db_guard = LogsDb::open(cfg).ok();
            }
            if blob_path.is_file() {
                *blobs_guard =
                    BlobStore::open_with_config(BlobStoreConfig::new(&blob_path).read_only(true))
                        .ok();
            }
            return Ok(());
        }
        let mut cfg = LogsDbConfig::new(&path);
        cfg.cache_size = default_cache_size_for_tier(tier);
        let reopened = LogsDb::open(cfg).map_err(|e| format!("reopen logs.db failed: {e}"))?;
        *db_guard = Some(reopened);
        *blobs_guard = BlobStore::open(&blob_path).ok();
        Ok(())
    }

    /// Atomically replace the live `logs.db` with a verified snapshot file and reopen cleanly.
    /// Checks free space and stages `db.incoming` + `sync_all` FIRST before closing the live
    /// handle or removing stale `-wal`/`-shm` sidecars (so ENOSPC never deletes live sidecars).
    pub(crate) fn replace_db_from_file(&self, src: &Path) -> Result<u64, String> {
        if self.read_only {
            return Err("logs.db restore blocked in --read-only mode".to_string());
        }
        let path = self.path();
        let tier = self.current_logs_tier();
        let mut db_guard = self.db.lock().unwrap_or_else(|e| e.into_inner());

        let (incoming, copied) = crate::ops::stage_sqlite_incoming(src, &path)?;

        self.pending_dns.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.pending_flow.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.pending_evlog.lock().unwrap_or_else(|e| e.into_inner()).clear();

        drop(db_guard.take());
        if let Err(e) = crate::ops::commit_staged_sqlite_incoming(&incoming, &path) {
            let mut cfg = LogsDbConfig::new(&path);
            cfg.cache_size = default_cache_size_for_tier(tier);
            if let Ok(prev) = LogsDb::open(cfg) {
                *db_guard = Some(prev);
            }
            return Err(e);
        }
        let mut cfg = LogsDbConfig::new(&path);
        cfg.cache_size = default_cache_size_for_tier(tier);
        let reopened =
            LogsDb::open(cfg).map_err(|e| format!("reopen restored logs.db failed: {e}"))?;
        *db_guard = Some(reopened);
        Ok(copied)
    }

    /// Delete `logs.db{,-wal,-shm,-journal}` and `timeslice-blobs.db{,-wal,-shm,-journal}` so
    /// `disk_bytes()` zeroes out cleanly; handles reopen lazily on the next write/flush.
    pub(crate) async fn clear_all(&self) -> u64 {
        if self.read_only {
            return 0;
        }
        self.pending_dns.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.pending_flow.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.pending_evlog.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let before = self.disk_bytes();
        let db_arc = Arc::clone(&self.db);
        let blobs_arc = Arc::clone(&self.blobs);
        let path = self.path();
        let blob_path = self.blob_path();
        let _ = tokio::task::spawn_blocking(move || {
            let mut db_guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            let mut blobs_guard = blobs_arc.lock().unwrap_or_else(|e| e.into_inner());
            drop(db_guard.take());
            drop(blobs_guard.take());
            for base in [&path, &blob_path] {
                let _ = fs::remove_file(base);
                for suffix in ["-wal", "-shm", "-journal"] {
                    let _ = fs::remove_file(PathBuf::from(format!("{}{}", base.display(), suffix)));
                }
            }
        })
        .await;
        let after = self.disk_bytes();
        before.saturating_sub(after)
    }

    /// Clear rows from `logs.db`: full wipe only for `"all"` / `"logs"` / `"logs_db"`,
    /// and isolated single-table `DELETE` for `"dns_log"`, `"flow_log"`, or `"evlog"`.
    pub(crate) async fn clear_target_async(&self, target: &str) -> u64 {
        if self.read_only {
            return 0;
        }
        if matches!(target, "all" | "logs" | "logs_db" | "logs-db" | "logsdb") {
            return self.clear_all().await;
        }
        let table = match target {
            "dns_log" | "dnslog" | "dns-log" => {
                self.pending_dns.lock().unwrap_or_else(|e| e.into_inner()).clear();
                "dns_log"
            }
            "flow_log" | "flowlog" | "flow-log" => {
                self.pending_flow.lock().unwrap_or_else(|e| e.into_inner()).clear();
                "flow_log"
            }
            "evlog" | "events" => {
                self.pending_evlog.lock().unwrap_or_else(|e| e.into_inner()).clear();
                "evlog"
            }
            _ => return 0,
        };
        let before = self.disk_bytes();
        let db_arc = Arc::clone(&self.db);
        let _ = tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                if let Err(e) = db.clear_table(table) {
                    warn!(table, error = %e, "logs.db clear_table failed");
                }
            }
        })
        .await;
        let after = self.disk_bytes();
        before.saturating_sub(after)
    }

    /// Remove pending and persisted DNS/flow rows for one forgotten device.
    pub(crate) async fn delete_device_logs_async(&self, keys: Vec<String>) -> (u64, u64) {
        if self.read_only || keys.is_empty() {
            return (0, 0);
        }
        let key_set: std::collections::HashSet<String> = keys
            .iter()
            .map(|k| k.trim().to_ascii_lowercase())
            .filter(|k| !k.is_empty())
            .collect();
        if key_set.is_empty() {
            return (0, 0);
        }
        {
            let mut q = self.pending_dns.lock().unwrap_or_else(|e| e.into_inner());
            q.retain(|r| !key_set.contains(&r.client_key.to_ascii_lowercase()));
        }
        {
            let mut q = self.pending_flow.lock().unwrap_or_else(|e| e.into_inner());
            q.retain(|r| !key_set.contains(&r.src_key.to_ascii_lowercase()));
        }
        let db_arc = Arc::clone(&self.db);
        tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                db.delete_by_client_keys(&keys).unwrap_or((0, 0))
            } else {
                (0, 0)
            }
        })
        .await
        .unwrap_or((0, 0))
    }
}

fn requeue_failed_batch<T>(queue: &Mutex<VecDeque<T>>, failed: Vec<T>, max_cap: usize) {
    if failed.is_empty() || max_cap == 0 {
        return;
    }
    let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
    let current_len = q.len();
    if current_len >= max_cap {
        return;
    }
    let available = max_cap - current_len;
    let skip = failed.len().saturating_sub(available);
    for item in failed.into_iter().skip(skip).rev() {
        q.push_front(item);
    }
}

fn sqlite_bundle_bytes(path: &Path) -> u64 {
    [
        path.to_path_buf(),
        PathBuf::from(format!("{}-wal", path.display())),
        PathBuf::from(format!("{}-shm", path.display())),
    ]
    .iter()
    .map(|p| fs::metadata(p).map(|m| m.len()).unwrap_or(0))
    .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let d = std::env::temp_dir().join(format!(
            "zora-logs-bridge-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[tokio::test]
    async fn test_logs_bridge_tier_paths_and_batched_roundtrip() {
        let root = temp_dir("roundtrip");
        let hist = root.join("state");
        let tmp = root.join("tmp");
        fs::create_dir_all(&hist).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        assert_eq!(
            resolve_logs_db_path(StorageTier::Tiny, &hist, &tmp),
            tmp.join("zora-logs.db")
        );
        assert_eq!(
            resolve_logs_db_path(StorageTier::Balanced, &hist, &tmp),
            hist.join("logs.db")
        );

        let bridge = LogsBridge::open(StorageTier::Balanced, &hist, &tmp, false);
        assert!(bridge.is_active());
        assert_eq!(bridge.tier_str(), "balanced");
        assert_eq!(bridge.quick_check_ok(), Some(true));

        bridge.enqueue_dns(&DnsLogEntry {
            ts: 1_767_000_001,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Phone".to_string(),
            domain: "ads.example.com".to_string(),
            qtype: "A".to_string(),
            status: "blocked".to_string(),
            rcode: 0,
            answers: vec![],
            source: "dnsmasq".to_string(),
        });
        bridge.enqueue_flows(&[FlowLogEntry {
            ts: 1_767_000_010,
            start_ts: 1_767_000_000,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Phone".to_string(),
            domain: "example.com".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "Web".to_string(),
            outbound: "direct".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 100,
            dn: 500,
            bytes: 600,
        }]);
        bridge.enqueue_evlog(
            1_767_000_020,
            "info",
            "system",
            "",
            "bridge test event",
            "{}",
        );

        let (d, f, e) = bridge.flush_pending_async().await;
        assert_eq!((d, f, e), (1, 1, 1));
        assert_eq!(bridge.counts(), (1, 1, 1));
        assert!(bridge.disk_bytes() > 0);

        let dns_rows = bridge.query_dns_async(DnsQuery::default()).await;
        assert_eq!(dns_rows.len(), 1);
        assert!(dns_rows[0].blocked);
        let flow_rows = bridge.query_flow_async(FlowQuery::default()).await;
        assert_eq!(flow_rows.len(), 1);
        assert_eq!(flow_rows[0].dn_bytes, 500);
        let ev_rows = bridge.query_evlog_async(EvlogQuery::default()).await;
        assert_eq!(ev_rows.len(), 1);
        assert_eq!(ev_rows[0].summary, "bridge test event");

        // Online backup via VACUUM INTO succeeds cleanly.
        let bak = root.join("logs-backup.db");
        bridge.backup_into(&bak).unwrap();
        assert!(bak.is_file());
        let ro_bak = LogsDb::open_read_only(&bak).unwrap();
        assert_eq!(ro_bak.count_dns().unwrap(), 1);
        assert_eq!(ro_bak.count_flow().unwrap(), 1);
        assert_eq!(ro_bak.count_evlog().unwrap(), 1);

        // Storing a timeslice blob then calling clear_all() removes both logs.db and timeslice-blobs.db.
        bridge
            .put_timeslice_blob("2026-12-30", b"{\"ok\":true}", 1_767_000_030)
            .unwrap();
        assert!(bridge.disk_bytes() > 0);
        let freed = bridge.clear_all().await;
        assert!(freed > 0);
        assert_eq!(bridge.disk_bytes(), 0);
        assert_eq!(bridge.counts(), (0, 0, 0));

        // Subsequent flush lazily reopens logs.db cleanly.
        bridge.enqueue_evlog(1_767_000_040, "info", "system", "", "after clear", "{}");
        let (_, _, ev_after) = bridge.flush_pending_async().await;
        assert_eq!(ev_after, 1);
        assert_eq!(bridge.counts(), (0, 0, 1));

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_logs_bridge_clear_target_single_table_preserves_other_tables() {
        let root = temp_dir("clear-single");
        let hist = root.join("state");
        let tmp = root.join("tmp");
        fs::create_dir_all(&hist).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let bridge = LogsBridge::open(StorageTier::Balanced, &hist, &tmp, false);
        bridge.enqueue_dns(&DnsLogEntry {
            ts: 1_767_000_001,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Phone".to_string(),
            domain: "keep.example".to_string(),
            qtype: "A".to_string(),
            status: "ok".to_string(),
            rcode: 0,
            answers: vec![],
            source: "dnsmasq".to_string(),
        });
        bridge.enqueue_flows(&[FlowLogEntry {
            ts: 1_767_000_002,
            start_ts: 1_767_000_000,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Phone".to_string(),
            domain: "keep.example".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "Web".to_string(),
            outbound: "direct".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 100,
            dn: 200,
            bytes: 300,
        }]);
        bridge.enqueue_evlog(1_767_000_003, "info", "system", "", "drop me", "{}");
        assert_eq!(bridge.flush_pending_async().await, (1, 1, 1));

        // Enqueue one pending row in each queue before clearing only evlog.
        bridge.enqueue_dns(&DnsLogEntry {
            ts: 1_767_000_004,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Phone".to_string(),
            domain: "pending.example".to_string(),
            qtype: "A".to_string(),
            status: "ok".to_string(),
            rcode: 0,
            answers: vec![],
            source: "dnsmasq".to_string(),
        });
        bridge.enqueue_evlog(1_767_000_005, "info", "system", "", "drop pending", "{}");

        let _ = bridge.clear_target_async("evlog").await;
        assert_eq!(bridge.counts(), (1, 1, 0), "clearing evlog must preserve dns_log and flow_log");
        assert_eq!(bridge.pending_dns.lock().unwrap().len(), 1);
        assert!(bridge.pending_evlog.lock().unwrap().is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_logs_bridge_requeues_failed_batches_on_open_and_write_error() {
        let root = temp_dir("requeue");
        let hist = root.join("state");
        let tmp = root.join("tmp");
        fs::create_dir_all(&hist).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let bridge = LogsBridge::open(StorageTier::Balanced, &hist, &tmp, false);
        let valid_path = bridge.path();

        // 1. Force LogsDb::open failure by pointing path under a regular file.
        bridge.close_handles();
        let blocker = root.join("not-a-dir");
        fs::write(&blocker, b"block").unwrap();
        *bridge.path.write().unwrap() = blocker.join("logs.db");

        bridge.enqueue_dns(&DnsLogEntry {
            ts: 1_767_001_001,
            client_ip: "192.168.1.20".to_string(),
            client_name: "Laptop".to_string(),
            domain: "retry.example".to_string(),
            qtype: "A".to_string(),
            status: "ok".to_string(),
            rcode: 0,
            answers: vec![],
            source: "dnsmasq".to_string(),
        });
        bridge.enqueue_flows(&[FlowLogEntry {
            ts: 1_767_001_002,
            start_ts: 1_767_001_000,
            client_ip: "192.168.1.20".to_string(),
            client_name: "Laptop".to_string(),
            domain: "retry.example".to_string(),
            dst_ip: "1.1.1.1".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "Web".to_string(),
            outbound: "direct".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 10,
            dn: 20,
            bytes: 30,
        }]);
        bridge.enqueue_evlog(1_767_001_003, "warn", "system", "", "ev-open-retry", "{}");

        assert_eq!(bridge.flush_pending_async().await, (0, 0, 0));
        assert_eq!(bridge.pending_dns.lock().unwrap().len(), 1);
        assert_eq!(bridge.pending_flow.lock().unwrap().len(), 1);
        assert_eq!(bridge.pending_evlog.lock().unwrap().len(), 1);

        // Restore valid path and confirm queued rows flush cleanly.
        *bridge.path.write().unwrap() = valid_path.clone();
        bridge.enqueue_evlog(1_767_001_004, "info", "system", "", "ev-after-open", "{}");
        assert_eq!(bridge.flush_pending_async().await, (1, 1, 2));
        assert_eq!(bridge.counts(), (1, 1, 2));

        // 2. Force insert_*_batch failure by swapping in a read-only LogsDb handle.
        let ro_db = LogsDb::open_read_only(&valid_path).unwrap();
        *bridge.db.lock().unwrap() = Some(ro_db);
        bridge.enqueue_evlog(1_767_001_005, "error", "system", "", "ev-write-retry", "{}");
        assert_eq!(bridge.flush_pending_async().await, (0, 0, 0));
        assert_eq!(
            bridge.pending_evlog.lock().unwrap().len(),
            1,
            "failed insert batch must be re-queued"
        );

        // Restore writable handle and verify the re-queued row persists.
        *bridge.db.lock().unwrap() = Some(LogsDb::open_default(&valid_path).unwrap());
        assert_eq!(bridge.flush_pending_async().await, (0, 0, 1));
        assert_eq!(bridge.counts(), (1, 1, 3));

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_logs_bridge_checkpoint_if_wal_exceeds() {
        let root = temp_dir("wal-threshold");
        let hist = root.join("state");
        let tmp = root.join("tmp");
        fs::create_dir_all(&hist).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let bridge = LogsBridge::open(StorageTier::Balanced, &hist, &tmp, false);
        bridge.enqueue_evlog(1_767_002_001, "info", "system", "", "wal-probe", "{}");
        assert_eq!(bridge.flush_pending_async().await, (0, 0, 1));

        let wal_before = bridge
            .db
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .wal_size_bytes();
        assert!(wal_before > 0);

        // Threshold above current WAL size must skip checkpoint.
        assert!(!bridge.checkpoint_if_wal_exceeds(wal_before).await);
        assert_eq!(
            bridge
                .db
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .wal_size_bytes(),
            wal_before
        );

        // Read-only bridge never checkpoints even when threshold is 0.
        let ro_bridge = LogsBridge::open(StorageTier::Balanced, &hist, &tmp, true);
        assert!(!ro_bridge.checkpoint_if_wal_exceeds(0).await);
        drop(ro_bridge);

        // Threshold below current WAL size runs TRUNCATE checkpoint and shrinks -wal to 0.
        assert!(bridge.checkpoint_if_wal_exceeds(0).await);
        assert_eq!(
            bridge
                .db
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .wal_size_bytes(),
            0
        );
        // Already at 0 bytes -> subsequent call with threshold 0 returns false.
        assert!(!bridge.checkpoint_if_wal_exceeds(0).await);

        let _ = fs::remove_dir_all(&root);
    }
}
