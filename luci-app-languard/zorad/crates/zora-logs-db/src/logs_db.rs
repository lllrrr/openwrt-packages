//! Dedicated high-churn `logs.db` (SQLite WAL) isolated from the long-term
//! `history.db`.
//!
//! Tables are bounded rings with strict `MAX_ROWS` and TTL retention:
//! `dns_log`, `flow_log`, `evlog`, plus a `timeslice_blobs` table consumed by
//! [`crate::blob_store::BlobStore`].
//!
//! Writes are batched in single transactions (zero per-row fsync, WAL +
//! `synchronous=NORMAL`), corruption is self-healed via `quick_check(1)` on
//! writable open, and `read_only` mode never quarantines or writes DB content
//! (SQLite mode=ro may materialize empty WAL/SHM bookkeeping sidecars).

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OpenFlags, Transaction};

use crate::error::LogsError;

pub const CACHE_SIZE_TINY: i64 = -512;
pub const CACHE_SIZE_BALANCED: i64 = -2000;
pub const CACHE_SIZE_ARCHIVE: i64 = -2000;

pub const DEFAULT_MAX_DNS_ROWS: u64 = 2_000;
pub const DEFAULT_MAX_FLOW_ROWS: u64 = 2_000;
pub const DEFAULT_MAX_EVLOG_ROWS: u64 = 1_500;
pub const DEFAULT_TTL_SECS: u64 = 7 * 24 * 60 * 60;
pub const DEFAULT_QUERY_LIMIT: usize = 200;
pub const MAX_QUERY_LIMIT: usize = 10_000;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS dns_log (
    ts INTEGER NOT NULL,
    client_key TEXT NOT NULL,
    domain TEXT NOT NULL,
    qtype TEXT NOT NULL,
    rcode INTEGER NOT NULL,
    blocked INTEGER NOT NULL,
    upstream TEXT NOT NULL,
    latency_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dns_log_ts ON dns_log(ts DESC);
CREATE TABLE IF NOT EXISTS flow_log (
    ts INTEGER NOT NULL,
    src_key TEXT NOT NULL,
    dst_ip TEXT NOT NULL,
    dst_port INTEGER NOT NULL,
    proto TEXT NOT NULL,
    domain TEXT NOT NULL,
    app TEXT NOT NULL,
    outbound TEXT NOT NULL,
    node TEXT NOT NULL,
    up_bytes INTEGER NOT NULL,
    dn_bytes INTEGER NOT NULL,
    duration_s INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flow_log_ts ON flow_log(ts DESC);
CREATE TABLE IF NOT EXISTS evlog (
    ts INTEGER NOT NULL,
    level TEXT NOT NULL,
    kind TEXT NOT NULL,
    device_key TEXT NOT NULL,
    summary TEXT NOT NULL,
    detail_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evlog_ts ON evlog(ts DESC);
CREATE TABLE IF NOT EXISTS timeslice_blobs (
    day_key TEXT PRIMARY KEY,
    codec TEXT NOT NULL,
    raw_bytes INTEGER NOT NULL,
    blob BLOB NOT NULL,
    updated_ts INTEGER NOT NULL
);
"#;

static BACKUP_NONCE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogsTier {
    Tiny,
    Balanced,
    Archive,
}

impl LogsTier {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tiny => "tiny",
            Self::Balanced => "balanced",
            Self::Archive => "archive",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, LogsError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "tiny" => Ok(Self::Tiny),
            "balanced" => Ok(Self::Balanced),
            "archive" => Ok(Self::Archive),
            other => Err(LogsError::invalid(format!(
                "unknown logs_db tier '{other}' (expected tiny/balanced/archive)"
            ))),
        }
    }
}

/// Tier-aware default path: Tiny keeps high-churn logs on tmpfs at
/// `/tmp/zora-logs.db`; Balanced/Archive place `logs.db` beside `history.db`.
pub fn default_logs_db_path(tier: LogsTier, history_dir: &Path) -> PathBuf {
    match tier {
        LogsTier::Tiny => PathBuf::from("/tmp/zora-logs.db"),
        LogsTier::Balanced | LogsTier::Archive => history_dir.join("logs.db"),
    }
}

pub fn logs_db_path_for_tier(tier: &str, history_dir: &Path) -> Result<PathBuf, LogsError> {
    Ok(default_logs_db_path(LogsTier::parse(tier)?, history_dir))
}

pub const fn default_cache_size_for_tier(tier: LogsTier) -> i64 {
    match tier {
        LogsTier::Tiny => CACHE_SIZE_TINY,
        LogsTier::Balanced => CACHE_SIZE_BALANCED,
        LogsTier::Archive => CACHE_SIZE_ARCHIVE,
    }
}

#[derive(Debug, Clone)]
pub struct LogsDbConfig {
    pub path: PathBuf,
    /// SQLite `PRAGMA cache_size` value (negative = cache size in KiB,
    /// e.g. `-2000` ≈ 2 MiB).
    pub cache_size: i64,
    pub read_only: bool,
    /// Explicit static-snapshot read-only open (uses SQLite `immutable=1`).
    /// Never enable for a live database with a writer.
    pub immutable_snapshot: bool,
    pub max_dns_rows: u64,
    pub max_flow_rows: u64,
    pub max_evlog_rows: u64,
    pub dns_ttl_secs: u64,
    pub flow_ttl_secs: u64,
    pub evlog_ttl_secs: u64,
}

impl Default for LogsDbConfig {
    fn default() -> Self {
        Self {
            path: PathBuf::from("/tmp/zora-logs.db"),
            cache_size: CACHE_SIZE_BALANCED,
            read_only: false,
            immutable_snapshot: false,
            max_dns_rows: DEFAULT_MAX_DNS_ROWS,
            max_flow_rows: DEFAULT_MAX_FLOW_ROWS,
            max_evlog_rows: DEFAULT_MAX_EVLOG_ROWS,
            dns_ttl_secs: DEFAULT_TTL_SECS,
            flow_ttl_secs: DEFAULT_TTL_SECS,
            evlog_ttl_secs: DEFAULT_TTL_SECS,
        }
    }
}

impl LogsDbConfig {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            ..Self::default()
        }
    }

    pub fn for_tier(history_dir: &Path, tier: LogsTier) -> Self {
        Self {
            path: default_logs_db_path(tier, history_dir),
            cache_size: default_cache_size_for_tier(tier),
            ..Self::default()
        }
    }

    pub fn immutable_snapshot(mut self, enabled: bool) -> Self {
        self.immutable_snapshot = enabled;
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DnsLogRow {
    pub ts: i64,
    pub client_key: String,
    pub domain: String,
    pub qtype: String,
    pub rcode: i64,
    pub blocked: bool,
    pub upstream: String,
    pub latency_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowLogRow {
    pub ts: i64,
    pub src_key: String,
    pub dst_ip: String,
    pub dst_port: i64,
    pub proto: String,
    pub domain: String,
    pub app: String,
    pub outbound: String,
    pub node: String,
    pub up_bytes: i64,
    pub dn_bytes: i64,
    pub duration_s: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvlogRow {
    pub ts: i64,
    pub level: String,
    pub kind: String,
    pub device_key: String,
    pub summary: String,
    pub detail_json: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DnsQuery {
    pub from_ts: Option<i64>,
    pub to_ts: Option<i64>,
    pub client_key: Option<String>,
    pub domain: Option<String>,
    pub blocked: Option<bool>,
    pub limit: usize,
}

impl DnsQuery {
    pub fn with_limit(limit: usize) -> Self {
        Self {
            limit,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FlowQuery {
    pub from_ts: Option<i64>,
    pub to_ts: Option<i64>,
    pub src_key: Option<String>,
    pub domain: Option<String>,
    pub app: Option<String>,
    pub proto: Option<String>,
    pub limit: usize,
}

impl FlowQuery {
    pub fn with_limit(limit: usize) -> Self {
        Self {
            limit,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EvlogQuery {
    pub from_ts: Option<i64>,
    pub to_ts: Option<i64>,
    pub device_key: Option<String>,
    pub kind: Option<String>,
    pub level: Option<String>,
    pub limit: usize,
}

impl EvlogQuery {
    pub fn with_limit(limit: usize) -> Self {
        Self {
            limit,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PruneStats {
    pub dns_deleted: u64,
    pub flow_deleted: u64,
    pub evlog_deleted: u64,
}

impl PruneStats {
    pub const fn total(&self) -> u64 {
        self.dns_deleted
            .saturating_add(self.flow_deleted)
            .saturating_add(self.evlog_deleted)
    }
}

pub struct LogsDb {
    conn: Connection,
    path: PathBuf,
    config: LogsDbConfig,
    quarantined: Option<PathBuf>,
}

impl LogsDb {
    pub fn open(config: LogsDbConfig) -> Result<Self, LogsError> {
        if config.read_only {
            return Self::open_read_only_with_config(config);
        }
        ensure_parent_dir(&config.path)?;
        // Serialize check -> quarantine -> open across cooperating processes.
        // SQLite itself still handles concurrent readers/writers after open.
        let _open_lock = OpenLock::acquire(&config.path)?;
        let quarantined = prepare_writable_db(&config.path)?;
        let conn = open_writable_base(&config.path, config.cache_size)?;
        conn.execute_batch(SCHEMA_SQL)?;
        chmod_sqlite_files(&config.path)?;
        Ok(Self {
            conn,
            path: config.path.clone(),
            config,
            quarantined,
        })
    }

    pub fn open_default(path: impl Into<PathBuf>) -> Result<Self, LogsError> {
        Self::open(LogsDbConfig::new(path))
    }

    pub fn open_read_only(path: impl Into<PathBuf>) -> Result<Self, LogsError> {
        let mut cfg = LogsDbConfig::new(path);
        cfg.read_only = true;
        Self::open_read_only_with_config(cfg)
    }

    pub fn open_read_only_snapshot(path: impl Into<PathBuf>) -> Result<Self, LogsError> {
        let mut cfg = LogsDbConfig::new(path);
        cfg.read_only = true;
        cfg.immutable_snapshot = true;
        Self::open_read_only_with_config(cfg)
    }

    fn open_read_only_with_config(config: LogsDbConfig) -> Result<Self, LogsError> {
        let path = config.path.clone();
        if !path.is_file() {
            return Err(LogsError::NotFound(format!(
                "logs database not found: {}",
                path.display()
            )));
        }
        let conn = open_read_only_connection(&path, config.cache_size, config.immutable_snapshot)?;
        Ok(Self {
            conn,
            path,
            config,
            quarantined: None,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn config(&self) -> &LogsDbConfig {
        &self.config
    }

    pub fn is_read_only(&self) -> bool {
        self.config.read_only
    }

    pub fn quarantined_backup(&self) -> Option<&Path> {
        self.quarantined.as_deref()
    }

    fn ensure_writable(&self) -> Result<(), LogsError> {
        if self.config.read_only {
            Err(LogsError::ReadOnly)
        } else {
            Ok(())
        }
    }

    fn chmod_files(&self) -> Result<(), LogsError> {
        chmod_sqlite_files(&self.path)
    }

    /// Batch insert DNS log rows in one transaction. Enforces the configured
    /// MAX_ROWS cap atomically by trimming the oldest rows after insertion.
    pub fn insert_dns_batch(&mut self, rows: &[DnsLogRow]) -> Result<usize, LogsError> {
        self.ensure_writable()?;
        if rows.is_empty() {
            return Ok(0);
        }
        let max_rows = self.config.max_dns_rows;
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO dns_log(ts, client_key, domain, qtype, rcode, blocked, upstream, latency_ms)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for row in rows {
                stmt.execute(params![
                    row.ts,
                    row.client_key,
                    row.domain,
                    row.qtype,
                    row.rcode,
                    if row.blocked { 1i64 } else { 0i64 },
                    row.upstream,
                    row.latency_ms
                ])?;
            }
        }
        trim_max_rows_tx(&tx, "dns_log", max_rows)?;
        tx.commit()?;
        self.chmod_files()?;
        Ok(rows.len())
    }

    pub fn insert_flow_batch(&mut self, rows: &[FlowLogRow]) -> Result<usize, LogsError> {
        self.ensure_writable()?;
        if rows.is_empty() {
            return Ok(0);
        }
        let max_rows = self.config.max_flow_rows;
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO flow_log(ts, src_key, dst_ip, dst_port, proto, domain, app, outbound, node, up_bytes, dn_bytes, duration_s)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            )?;
            for row in rows {
                stmt.execute(params![
                    row.ts,
                    row.src_key,
                    row.dst_ip,
                    row.dst_port,
                    row.proto,
                    row.domain,
                    row.app,
                    row.outbound,
                    row.node,
                    row.up_bytes,
                    row.dn_bytes,
                    row.duration_s
                ])?;
            }
        }
        trim_max_rows_tx(&tx, "flow_log", max_rows)?;
        tx.commit()?;
        self.chmod_files()?;
        Ok(rows.len())
    }

    pub fn insert_evlog_batch(&mut self, rows: &[EvlogRow]) -> Result<usize, LogsError> {
        self.ensure_writable()?;
        if rows.is_empty() {
            return Ok(0);
        }
        let max_rows = self.config.max_evlog_rows;
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO evlog(ts, level, kind, device_key, summary, detail_json)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            )?;
            for row in rows {
                stmt.execute(params![
                    row.ts,
                    row.level,
                    row.kind,
                    row.device_key,
                    row.summary,
                    row.detail_json
                ])?;
            }
        }
        trim_max_rows_tx(&tx, "evlog", max_rows)?;
        tx.commit()?;
        self.chmod_files()?;
        Ok(rows.len())
    }

    pub fn insert_dns(&mut self, row: &DnsLogRow) -> Result<usize, LogsError> {
        self.insert_dns_batch(std::slice::from_ref(row))
    }

    pub fn insert_flow(&mut self, row: &FlowLogRow) -> Result<usize, LogsError> {
        self.insert_flow_batch(std::slice::from_ref(row))
    }

    pub fn insert_evlog(&mut self, row: &EvlogRow) -> Result<usize, LogsError> {
        self.insert_evlog_batch(std::slice::from_ref(row))
    }

    pub fn query_dns(&self, query: &DnsQuery) -> Result<Vec<DnsLogRow>, LogsError> {
        let mut sql = String::from(
            "SELECT ts, client_key, domain, qtype, rcode, blocked, upstream, latency_ms FROM dns_log",
        );
        let mut clauses: Vec<&str> = Vec::new();
        let mut params_v: Vec<Value> = Vec::new();
        if let Some(v) = query.from_ts {
            clauses.push("ts >= ?");
            params_v.push(Value::Integer(v));
        }
        if let Some(v) = query.to_ts {
            clauses.push("ts <= ?");
            params_v.push(Value::Integer(v));
        }
        if let Some(v) = query.client_key.as_ref() {
            clauses.push("client_key = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.domain.as_ref() {
            clauses.push("domain = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.blocked {
            clauses.push("blocked = ?");
            params_v.push(Value::Integer(if v { 1 } else { 0 }));
        }
        append_where_order_limit(&mut sql, &clauses, query.limit, &mut params_v);
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(params_v), |r| {
            Ok(DnsLogRow {
                ts: r.get(0)?,
                client_key: r.get(1)?,
                domain: r.get(2)?,
                qtype: r.get(3)?,
                rcode: r.get(4)?,
                blocked: r.get::<_, i64>(5)? != 0,
                upstream: r.get(6)?,
                latency_ms: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn query_flow(&self, query: &FlowQuery) -> Result<Vec<FlowLogRow>, LogsError> {
        let mut sql = String::from(
            "SELECT ts, src_key, dst_ip, dst_port, proto, domain, app, outbound, node, up_bytes, dn_bytes, duration_s FROM flow_log",
        );
        let mut clauses: Vec<&str> = Vec::new();
        let mut params_v: Vec<Value> = Vec::new();
        if let Some(v) = query.from_ts {
            clauses.push("ts >= ?");
            params_v.push(Value::Integer(v));
        }
        if let Some(v) = query.to_ts {
            clauses.push("ts <= ?");
            params_v.push(Value::Integer(v));
        }
        if let Some(v) = query.src_key.as_ref() {
            clauses.push("src_key = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.domain.as_ref() {
            clauses.push("domain = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.app.as_ref() {
            clauses.push("app = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.proto.as_ref() {
            clauses.push("proto = ?");
            params_v.push(Value::Text(v.clone()));
        }
        append_where_order_limit(&mut sql, &clauses, query.limit, &mut params_v);
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(params_v), |r| {
            Ok(FlowLogRow {
                ts: r.get(0)?,
                src_key: r.get(1)?,
                dst_ip: r.get(2)?,
                dst_port: r.get(3)?,
                proto: r.get(4)?,
                domain: r.get(5)?,
                app: r.get(6)?,
                outbound: r.get(7)?,
                node: r.get(8)?,
                up_bytes: r.get(9)?,
                dn_bytes: r.get(10)?,
                duration_s: r.get(11)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn query_evlog(&self, query: &EvlogQuery) -> Result<Vec<EvlogRow>, LogsError> {
        let mut sql =
            String::from("SELECT ts, level, kind, device_key, summary, detail_json FROM evlog");
        let mut clauses: Vec<&str> = Vec::new();
        let mut params_v: Vec<Value> = Vec::new();
        if let Some(v) = query.from_ts {
            clauses.push("ts >= ?");
            params_v.push(Value::Integer(v));
        }
        if let Some(v) = query.to_ts {
            clauses.push("ts <= ?");
            params_v.push(Value::Integer(v));
        }
        if let Some(v) = query.device_key.as_ref() {
            clauses.push("device_key = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.kind.as_ref() {
            clauses.push("kind = ?");
            params_v.push(Value::Text(v.clone()));
        }
        if let Some(v) = query.level.as_ref() {
            clauses.push("level = ?");
            params_v.push(Value::Text(v.clone()));
        }
        append_where_order_limit(&mut sql, &clauses, query.limit, &mut params_v);
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(params_v), |r| {
            Ok(EvlogRow {
                ts: r.get(0)?,
                level: r.get(1)?,
                kind: r.get(2)?,
                device_key: r.get(3)?,
                summary: r.get(4)?,
                detail_json: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn count_dns(&self) -> Result<u64, LogsError> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM dns_log", [], |r| r.get::<_, i64>(0))?
            .max(0) as u64)
    }

    pub fn count_flow(&self) -> Result<u64, LogsError> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM flow_log", [], |r| r.get::<_, i64>(0))?
            .max(0) as u64)
    }

    pub fn count_evlog(&self) -> Result<u64, LogsError> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM evlog", [], |r| r.get::<_, i64>(0))?
            .max(0) as u64)
    }

    /// Enforce TTL and MAX_ROWS atomically for the three ring tables
    /// (`dns_log`, `flow_log`, `evlog`). `timeslice_blobs` is intentionally
    /// excluded here and is pruned separately via `BlobStore::prune_before`.
    /// Maintenance (incremental vacuum + WAL checkpoint) runs only when rows
    /// were actually deleted.
    pub fn prune_and_vacuum(&mut self) -> Result<PruneStats, LogsError> {
        self.prune_and_vacuum_at(now_unix_secs())
    }

    /// Enforce TTL/MAX_ROWS for `dns_log`, `flow_log`, and `evlog` only;
    /// `timeslice_blobs` is intentionally excluded (pruned via
    /// `BlobStore::prune_before`). Maintenance runs only if rows were deleted.
    pub fn prune_and_vacuum_at(&mut self, now_ts: i64) -> Result<PruneStats, LogsError> {
        self.ensure_writable()?;
        let tx = self.conn.transaction()?;
        let dns_deleted = prune_table_tx(
            &tx,
            "dns_log",
            self.config.dns_ttl_secs,
            self.config.max_dns_rows,
            now_ts,
        )?;
        let flow_deleted = prune_table_tx(
            &tx,
            "flow_log",
            self.config.flow_ttl_secs,
            self.config.max_flow_rows,
            now_ts,
        )?;
        let evlog_deleted = prune_table_tx(
            &tx,
            "evlog",
            self.config.evlog_ttl_secs,
            self.config.max_evlog_rows,
            now_ts,
        )?;
        tx.commit()?;
        let stats = PruneStats {
            dns_deleted,
            flow_deleted,
            evlog_deleted,
        };
        if stats.total() > 0 {
            maintenance_after_delete(&self.conn)?;
        }
        self.chmod_files()?;
        Ok(stats)
    }

    /// Delete all rows from a single ring table (`dns_log`, `flow_log`, or `evlog`)
    /// inside a transaction, then reclaim freelist pages and run a non-blocking
    /// `PRAGMA wal_checkpoint(PASSIVE)` without touching the other two tables.
    pub fn clear_table(&mut self, table: &str) -> Result<usize, LogsError> {
        self.ensure_writable()?;
        let canonical = match table {
            "dns_log" => "dns_log",
            "flow_log" => "flow_log",
            "evlog" => "evlog",
            other => {
                return Err(LogsError::invalid(format!(
                    "unknown logs_db table '{other}' (expected dns_log/flow_log/evlog)"
                )));
            }
        };
        let tx = self.conn.transaction()?;
        let deleted = tx.execute(&format!("DELETE FROM {canonical}"), [])?;
        tx.commit()?;
        if deleted > 0 {
            incremental_vacuum_all(&self.conn)?;
            let _: (i64, i64, i64) =
                self.conn
                    .query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                    })?;
        }
        self.chmod_files()?;
        Ok(deleted)
    }

    /// Delete DNS and flow log rows matching any of the provided client/source keys.
    /// Returns `(dns_deleted, flow_deleted)`.
    pub fn delete_by_client_keys(&mut self, keys: &[String]) -> Result<(u64, u64), LogsError> {
        self.ensure_writable()?;
        if keys.is_empty() {
            return Ok((0, 0));
        }
        let tx = self.conn.transaction()?;
        let mut dns_deleted = 0u64;
        let mut flow_deleted = 0u64;
        for key in keys {
            let k = key.trim();
            if k.is_empty() {
                continue;
            }
            dns_deleted += tx.execute("DELETE FROM dns_log WHERE client_key = ?1", [k])? as u64;
            flow_deleted += tx.execute("DELETE FROM flow_log WHERE src_key = ?1", [k])? as u64;
        }
        tx.commit()?;
        if dns_deleted > 0 || flow_deleted > 0 {
            maintenance_after_delete(&self.conn)?;
        }
        self.chmod_files()?;
        Ok((dns_deleted, flow_deleted))
    }

    /// Online consistent backup using parameterized SQLite `VACUUM INTO`
    /// (never raw `cp` on a live WAL database). Rejects a destination that
    /// resolves to the live DB; stages inside an exclusive 0700 temp dir,
    /// fsyncs the temp file and destination parent dir, atomically renames,
    /// clears stale dest sidecars, and enforces 0644 permissions.
    pub fn backup_into(&self, dest: &Path) -> Result<(), LogsError> {
        self.ensure_writable()?;
        ensure_backup_dest_differs(&self.path, dest)?;
        ensure_parent_dir(dest)?;
        ensure_backup_dest_differs(&self.path, dest)?;
        let parent = dest
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let fname = dest
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("logs-backup.db");
        let (temp_dir, temp_db) = create_backup_temp_dir(parent, fname)?;
        let result = (|| -> Result<(), LogsError> {
            let temp_db_str = temp_db.to_string_lossy().into_owned();
            self.conn.execute("VACUUM INTO ?1", params![temp_db_str])?;
            fs::set_permissions(&temp_db, fs::Permissions::from_mode(0o644))?;
            let temp_file = OpenOptions::new().read(true).write(true).open(&temp_db)?;
            temp_file.sync_all()?;
            drop(temp_file);
            fs::rename(&temp_db, dest)?;
            for suffix in ["-wal", "-shm", "-journal"] {
                remove_if_exists(&PathBuf::from(format!("{}{}", dest.display(), suffix)))?;
            }
            let parent_file = File::open(parent)?;
            parent_file.sync_all()?;
            drop(parent_file);
            chmod_sqlite_files(&self.path)?;
            Ok(())
        })();
        let cleanup = fs::remove_dir_all(&temp_dir);
        match (result, cleanup) {
            (Err(e), _) => {
                let _ = cleanup;
                Err(e)
            }
            (Ok(()), Err(e)) => Err(LogsError::Io(e)),
            (Ok(()), Ok(())) => Ok(()),
        }
    }

    pub fn backup_to(&self, dest: &Path) -> Result<(), LogsError> {
        self.backup_into(dest)
    }

    pub fn checkpoint_truncate(&self) -> Result<(), LogsError> {
        self.ensure_writable()?;
        checkpoint_truncate_connection(&self.conn)?;
        self.chmod_files()?;
        Ok(())
    }

    /// Current byte size of the `<db_path>-wal` sidecar, or `0` if absent.
    pub fn wal_size_bytes(&self) -> u64 {
        let wal = PathBuf::from(format!("{}-wal", self.path.display()));
        fs::metadata(wal).map(|m| m.len()).unwrap_or(0)
    }

    pub fn quick_check_ok(&self) -> Result<bool, LogsError> {
        let v: String = self
            .conn
            .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        Ok(v.eq_ignore_ascii_case("ok"))
    }

    pub fn integrity_check_ok(&self) -> Result<bool, LogsError> {
        let v: String = self
            .conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        Ok(v.eq_ignore_ascii_case("ok"))
    }
}

fn append_where_order_limit(
    sql: &mut String,
    clauses: &[&str],
    limit: usize,
    params_v: &mut Vec<Value>,
) {
    if !clauses.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&clauses.join(" AND "));
    }
    sql.push_str(" ORDER BY ts DESC, rowid DESC LIMIT ?");
    let bounded = if limit == 0 {
        DEFAULT_QUERY_LIMIT
    } else {
        limit.min(MAX_QUERY_LIMIT)
    };
    params_v.push(Value::Integer(bounded as i64));
}

fn trim_max_rows_tx(tx: &Transaction<'_>, table: &str, max_rows: u64) -> Result<u64, LogsError> {
    if max_rows == 0 {
        return Ok(tx.execute(&format!("DELETE FROM {table}"), [])? as u64);
    }
    let count: i64 = tx.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
    let count = count.max(0) as u64;
    if count <= max_rows {
        return Ok(0);
    }
    let excess = (count - max_rows).min(i64::MAX as u64) as i64;
    let deleted = tx.execute(
        &format!(
            "DELETE FROM {table} WHERE rowid IN (SELECT rowid FROM {table} ORDER BY ts ASC, rowid ASC LIMIT ?1)"
        ),
        params![excess],
    )?;
    Ok(deleted as u64)
}

fn prune_table_tx(
    tx: &Transaction<'_>,
    table: &str,
    ttl_secs: u64,
    max_rows: u64,
    now_ts: i64,
) -> Result<u64, LogsError> {
    let mut deleted = 0u64;
    if ttl_secs == 0 {
        deleted = deleted.saturating_add(tx.execute(&format!("DELETE FROM {table}"), [])? as u64);
    } else {
        let cutoff = now_ts.saturating_sub(ttl_secs.min(i64::MAX as u64) as i64);
        deleted = deleted.saturating_add(tx.execute(
            &format!("DELETE FROM {table} WHERE ts < ?1"),
            params![cutoff],
        )? as u64);
    }
    deleted = deleted.saturating_add(trim_max_rows_tx(tx, table, max_rows)?);
    Ok(deleted)
}

pub(crate) fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().min(i64::MAX as u64) as i64)
        .unwrap_or(0)
}

pub(crate) fn symlink_exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Create missing parent directories with mode 0755 and propagate chmod errors.
pub(crate) fn ensure_parent_dir(path: &Path) -> Result<(), LogsError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            ensure_dir_0755(parent)?;
        }
    }
    Ok(())
}

fn ensure_dir_0755(dir: &Path) -> Result<(), LogsError> {
    match fs::metadata(dir) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(LogsError::Io(std::io::Error::new(
            ErrorKind::AlreadyExists,
            format!("path exists and is not a directory: {}", dir.display()),
        ))),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if let Some(parent) = dir.parent() {
                if !parent.as_os_str().is_empty() {
                    ensure_dir_0755(parent)?;
                }
            }
            match fs::create_dir(dir) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::AlreadyExists && dir.is_dir() => return Ok(()),
                Err(e) => return Err(LogsError::Io(e)),
            }
            fs::set_permissions(dir, fs::Permissions::from_mode(0o755))?;
            Ok(())
        }
        Err(e) => Err(LogsError::Io(e)),
    }
}

pub(crate) fn chmod_sqlite_files(path: &Path) -> Result<(), LogsError> {
    for p in sqlite_sidecar_paths(path) {
        let meta = match fs::symlink_metadata(&p) {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(LogsError::Io(e)),
        };
        // Never follow symlinks, FIFOs or directories; only regular files.
        if !meta.file_type().is_file() {
            continue;
        }
        match fs::set_permissions(&p, fs::Permissions::from_mode(0o644)) {
            Ok(()) => {}
            // The file may vanish between committed writes/sidecar removal;
            // ignore only NotFound while still propagating EPERM/real errors.
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(LogsError::Io(e)),
        }
    }
    Ok(())
}

fn sqlite_sidecar_paths(path: &Path) -> [PathBuf; 4] {
    [
        path.to_path_buf(),
        PathBuf::from(format!("{}-wal", path.display())),
        PathBuf::from(format!("{}-shm", path.display())),
        PathBuf::from(format!("{}-journal", path.display())),
    ]
}

pub(crate) fn open_writable_base(path: &Path, cache_size: i64) -> Result<Connection, LogsError> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    // auto_vacuum must be set before WAL/schema creation on a fresh DB.
    conn.execute_batch("PRAGMA auto_vacuum=INCREMENTAL;")?;
    let journal: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if !journal.eq_ignore_ascii_case("wal") {
        return Err(LogsError::invalid(format!(
            "failed to enable WAL journal_mode (got '{journal}')"
        )));
    }
    conn.execute_batch("PRAGMA synchronous=NORMAL;")?;
    // ~1 MiB at default 4 KiB page size so high-churn WAL never sits at 4+ MiB on Flash.
    conn.execute_batch("PRAGMA wal_autocheckpoint=256;")?;
    conn.execute_batch(&format!("PRAGMA cache_size={cache_size};"))?;
    Ok(conn)
}

fn sqlite_file_uri(path: &Path, query: &str) -> String {
    let raw = path.to_string_lossy();
    let mut escaped = String::with_capacity(raw.len() + 8);
    // Escape '%' as part of the same single-pass character mapping so it is
    // never double-escaped and '?'/'#' cannot truncate or inject URI options.
    for ch in raw.chars() {
        match ch {
            '%' => escaped.push_str("%25"),
            '?' => escaped.push_str("%3F"),
            '#' => escaped.push_str("%23"),
            _ => escaped.push(ch),
        }
    }
    format!("file:{escaped}?{query}")
}

fn parent_not_writable(path: &Path) -> bool {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::metadata(parent)
        .map(|m| m.permissions().mode() & 0o222 == 0)
        .unwrap_or(false)
}

pub(crate) fn open_read_only_connection(
    path: &Path,
    cache_size: i64,
    immutable_snapshot: bool,
) -> Result<Connection, LogsError> {
    let wal = PathBuf::from(format!("{}-wal", path.display()));
    let wal_exists = symlink_exists(&wal);
    // Live DBs default to mode=ro even when -wal exists at 0 bytes. Use
    // immutable=1 only for an explicit static snapshot or a non-writable
    // directory with no WAL sidecar at all.
    let use_immutable = immutable_snapshot || (!wal_exists && parent_not_writable(path));
    let query = if use_immutable {
        "immutable=1"
    } else {
        "mode=ro"
    };
    let uri = sqlite_file_uri(path, query);
    let conn = Connection::open_with_flags(
        &uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|e| classify_sqlite_health_error(e, "open failed"))?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    conn.execute_batch(&format!("PRAGMA cache_size={cache_size};"))?;
    // Read-only mode never quarantines or repairs; report corruption explicitly
    // but map operational errors (BUSY/IO/PERM) to Sqlite, not Corrupt.
    match conn.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)) {
        Ok(v) if v.eq_ignore_ascii_case("ok") => Ok(conn),
        Ok(v) => Err(LogsError::Corrupt(format!("quick_check reported: {v}"))),
        Err(e) => Err(classify_sqlite_health_error(e, "quick_check error")),
    }
}

fn is_corruption_sqlite_error(e: &rusqlite::Error) -> bool {
    matches!(
        e,
        rusqlite::Error::SqliteFailure(err, _)
            if matches!(
                err.code,
                rusqlite::ffi::ErrorCode::DatabaseCorrupt
                    | rusqlite::ffi::ErrorCode::NotADatabase
            )
    )
}

fn classify_sqlite_health_error(e: rusqlite::Error, context: &str) -> LogsError {
    if is_corruption_sqlite_error(&e) {
        LogsError::Corrupt(format!("{context}: {e}"))
    } else {
        LogsError::Sqlite(e)
    }
}

pub(crate) fn quick_check_existing(path: &Path) -> Result<(), LogsError> {
    if !symlink_exists(path) || !path.is_file() {
        return Ok(());
    }
    if fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false) {
        let mut header = [0u8; 16];
        let mut f = OpenOptions::new()
            .read(true)
            .open(path)
            .map_err(LogsError::Io)?;
        match f.read_exact(&mut header) {
            Ok(()) => {
                if &header != b"SQLite format 3\0" {
                    return Err(LogsError::Corrupt("invalid SQLite header".to_string()));
                }
            }
            Err(e) if e.kind() == ErrorKind::UnexpectedEof => {
                return Err(LogsError::Corrupt("truncated SQLite header".to_string()));
            }
            Err(e) => return Err(LogsError::Io(e)),
        }
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
    )
    .map_err(|e| classify_sqlite_health_error(e, "open failed"))?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    let res = conn
        .query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))
        .map_err(|e| classify_sqlite_health_error(e, "quick_check error"));
    drop(conn);
    match res {
        Ok(v) if v.eq_ignore_ascii_case("ok") => Ok(()),
        Ok(v) => Err(LogsError::Corrupt(format!("quick_check reported: {v}"))),
        Err(e) => Err(e),
    }
}

/// Serialize writable-open health checks/quarantine/creation. The lock file is
/// an advisory sibling; SQLite's own locking still governs concurrent use.
pub(crate) struct OpenLock {
    file: File,
}

impl OpenLock {
    pub(crate) fn acquire(db_path: &Path) -> Result<Self, LogsError> {
        let parent = db_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let name = db_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("logs.db");
        let lock_path = parent.join(format!(".{name}.open.lock"));
        const LOCK_TIMEOUT: Duration = Duration::from_secs(5);
        const LOCK_RETRY: Duration = Duration::from_millis(25);
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&lock_path)?;
        if !file.metadata()?.file_type().is_file() {
            return Err(LogsError::invalid(format!(
                "open lock path is not a regular file: {}",
                lock_path.display()
            )));
        }
        let deadline = Instant::now() + LOCK_TIMEOUT;
        loop {
            match file.try_lock() {
                Ok(()) => break,
                Err(std::fs::TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        return Err(LogsError::Io(std::io::Error::new(
                            ErrorKind::TimedOut,
                            format!("timed out acquiring open lock {}", lock_path.display()),
                        )));
                    }
                    std::thread::sleep(LOCK_RETRY);
                }
                Err(std::fs::TryLockError::Error(e)) => return Err(LogsError::Io(e)),
            }
        }
        Ok(Self { file })
    }
}

impl Drop for OpenLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

fn cleanup_orphaned_sidecars(path: &Path) -> Result<(), LogsError> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = PathBuf::from(format!("{}{}", path.display(), suffix));
        remove_if_exists(&sidecar)?;
    }
    Ok(())
}

pub(crate) fn remove_if_exists(path: &Path) -> Result<(), LogsError> {
    match fs::symlink_metadata(path) {
        Ok(_) => fs::remove_file(path).map_err(LogsError::Io),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(LogsError::Io(e)),
    }
}

/// Check an existing DB and quarantine only confirmed corruption. Missing main
/// DB removes orphaned sidecars before a fresh DB is created.
pub(crate) fn prepare_writable_db(path: &Path) -> Result<Option<PathBuf>, LogsError> {
    ensure_parent_dir(path)?;
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            cleanup_orphaned_sidecars(path)?;
            Ok(None)
        }
        Err(e) => Err(LogsError::Io(e)),
        Ok(_) => match quick_check_existing(path) {
            Ok(()) => Ok(None),
            Err(LogsError::Corrupt(_)) => Ok(Some(quarantine_corrupt_db(path)?)),
            Err(e) => Err(e),
        },
    }
}

pub(crate) fn quarantine_corrupt_db(path: &Path) -> Result<PathBuf, LogsError> {
    let ts = now_unix_secs();
    let mut backup = PathBuf::from(format!("{}.corrupt.{}", path.display(), ts));
    let mut n = 1u64;
    while backup_paths_collide(&backup) {
        backup = PathBuf::from(format!("{}.corrupt.{}.{}", path.display(), ts, n));
        n += 1;
    }
    if symlink_exists(path) {
        fs::rename(path, &backup)?;
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let src = PathBuf::from(format!("{}{}", path.display(), suffix));
        if !symlink_exists(&src) {
            continue;
        }
        let dst = PathBuf::from(format!("{}{}", backup.display(), suffix));
        if let Err(rename_err) = fs::rename(&src, &dst) {
            if let Err(remove_err) = fs::remove_file(&src) {
                return Err(LogsError::Corrupt(format!(
                    "cannot quarantine or remove {}{}: rename failed ({rename_err}); remove failed ({remove_err})",
                    path.display(),
                    suffix
                )));
            }
        }
    }
    prune_old_corrupt_backups(path, 2);
    Ok(backup)
}

fn parse_corrupt_backup_order(name: &str, prefix: &str) -> (u64, u64) {
    let suffix = name.strip_prefix(prefix).unwrap_or("");
    let mut parts = suffix.split('.');
    let ts = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let seq = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    (ts, seq)
}

fn prune_old_corrupt_backups(path: &Path, keep: usize) {
    let Some(parent) = path.parent() else {
        return;
    };
    let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
        return;
    };
    let prefix = format!("{fname}.corrupt.");
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    let mut backups: Vec<((u64, u64), String, PathBuf)> = Vec::new();
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().into_owned();
        if !name.starts_with(&prefix)
            || name.ends_with("-wal")
            || name.ends_with("-shm")
            || name.ends_with("-journal")
        {
            continue;
        }
        let ord = parse_corrupt_backup_order(&name, &prefix);
        backups.push((ord, name, ent.path()));
    }
    backups.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, _, old_path) in backups.into_iter().skip(keep) {
        let _ = fs::remove_file(&old_path);
        for suffix in ["-wal", "-shm", "-journal"] {
            let sidecar = PathBuf::from(format!("{}{}", old_path.display(), suffix));
            let _ = fs::remove_file(&sidecar);
        }
    }
}

fn backup_paths_collide(backup: &Path) -> bool {
    if symlink_exists(backup) {
        return true;
    }
    ["-wal", "-shm", "-journal"]
        .iter()
        .any(|suffix| symlink_exists(&PathBuf::from(format!("{}{}", backup.display(), suffix))))
}

/// Reclaim the full freelist (some SQLite builds only step one page when
/// `incremental_vacuum` is called without a count).
fn incremental_vacuum_all(conn: &Connection) -> Result<(), LogsError> {
    loop {
        let free: i64 = conn.query_row("PRAGMA freelist_count", [], |r| r.get(0))?;
        if free <= 0 {
            break;
        }
        conn.execute_batch(&format!("PRAGMA incremental_vacuum({free});"))?;
        let remaining: i64 = conn.query_row("PRAGMA freelist_count", [], |r| r.get(0))?;
        if remaining >= free {
            break;
        }
    }
    Ok(())
}

/// Run incremental vacuum + TRUNCATE checkpoint and inspect the
/// `(busy, log, checkpointed)` result row; propagate incomplete checkpoints.
pub(crate) fn maintenance_after_delete(conn: &Connection) -> Result<(), LogsError> {
    incremental_vacuum_all(conn)?;
    checkpoint_truncate_connection(conn)
}

pub(crate) fn checkpoint_truncate_connection(conn: &Connection) -> Result<(), LogsError> {
    let (busy, log, checkpointed): (i64, i64, i64) =
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    if busy != 0 || checkpointed < log {
        return Err(LogsError::Checkpoint(format!(
            "wal_checkpoint(TRUNCATE) incomplete: busy={busy}, log={log}, checkpointed={checkpointed}"
        )));
    }
    Ok(())
}

pub(crate) fn ensure_backup_dest_differs(source: &Path, dest: &Path) -> Result<(), LogsError> {
    let same = if source == dest {
        true
    } else if let (Ok(sm), Ok(dm)) = (fs::metadata(source), fs::metadata(dest)) {
        sm.dev() == dm.dev() && sm.ino() == dm.ino()
    } else {
        false
    };
    if same {
        return Err(LogsError::invalid(
            "backup destination must not resolve to the live logs.db",
        ));
    }
    if let Ok(source_canon) = fs::canonicalize(source) {
        if let Ok(dest_canon) = fs::canonicalize(dest) {
            if dest_canon == source_canon {
                return Err(LogsError::invalid(
                    "backup destination must not resolve to the live logs.db",
                ));
            }
        }
        let parent = dest
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        if let (Ok(parent_canon), Some(name)) = (fs::canonicalize(parent), dest.file_name()) {
            if parent_canon.join(name) == source_canon {
                return Err(LogsError::invalid(
                    "backup destination must not resolve to the live logs.db",
                ));
            }
        }
    }
    Ok(())
}

pub(crate) fn create_backup_temp_dir(
    parent: &Path,
    dest_fname: &str,
) -> Result<(PathBuf, PathBuf), LogsError> {
    let ts = now_unix_secs();
    let pid = std::process::id();
    loop {
        let nonce = BACKUP_NONCE.fetch_add(1, Ordering::Relaxed);
        let dir = parent.join(format!(".{dest_fname}.tmp.{pid}.{ts}.{nonce}"));
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {
                if let Err(e) = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)) {
                    let _ = fs::remove_dir(&dir);
                    return Err(LogsError::Io(e));
                }
                let db = dir.join("backup.db");
                return Ok((dir, db));
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(LogsError::Io(e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn unique_tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zora-logs-db-unit-{tag}-{}-{}",
            std::process::id(),
            now_unix_secs()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn mode_of(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn chmod_sqlite_files_skips_symlinks_dirs_and_missing_sidecars() {
        let dir = unique_tmp_dir("chmod");
        let db = dir.join("logs.db");
        fs::write(&db, b"db").unwrap();
        fs::set_permissions(&db, fs::Permissions::from_mode(0o600)).unwrap();

        // Symlink sidecar must never be followed/chmodded.
        let target = dir.join("target.txt");
        fs::write(&target, b"target").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        let wal = PathBuf::from(format!("{}-wal", db.display()));
        symlink(&target, &wal).unwrap();

        // Directory sidecar is skipped too (not a regular file).
        let shm = PathBuf::from(format!("{}-shm", db.display()));
        fs::create_dir(&shm).unwrap();
        fs::set_permissions(&shm, fs::Permissions::from_mode(0o700)).unwrap();

        chmod_sqlite_files(&db).unwrap();
        assert_eq!(mode_of(&db), 0o644);
        assert_eq!(mode_of(&target), 0o600, "symlink target was chmodded");
        assert!(fs::symlink_metadata(&wal).unwrap().file_type().is_symlink());
        assert_eq!(mode_of(&shm), 0o700, "directory sidecar was chmodded");

        // Missing main/WAL/SHM/journal sidecars are ignored cleanly.
        let missing = dir.join("missing.db");
        chmod_sqlite_files(&missing).unwrap();

        let _ = fs::remove_file(&wal);
        let _ = fs::remove_dir(&shm);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_table_deletes_only_selected_table_and_rejects_unknown() {
        let dir = unique_tmp_dir("clear-table");
        let db_path = dir.join("logs.db");
        let mut db = LogsDb::open_default(&db_path).unwrap();

        db.insert_dns_batch(&[
            DnsLogRow {
                ts: 100,
                client_key: "192.168.1.10".to_string(),
                domain: "a.example".to_string(),
                qtype: "A".to_string(),
                rcode: 0,
                blocked: false,
                upstream: "dnsmasq".to_string(),
                latency_ms: 4,
            },
            DnsLogRow {
                ts: 101,
                client_key: "192.168.1.11".to_string(),
                domain: "b.example".to_string(),
                qtype: "AAAA".to_string(),
                rcode: 0,
                blocked: true,
                upstream: "dnsmasq".to_string(),
                latency_ms: 2,
            },
        ])
        .unwrap();
        db.insert_flow_batch(&[FlowLogRow {
            ts: 102,
            src_key: "192.168.1.10".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            domain: "example.com".to_string(),
            app: "Web".to_string(),
            outbound: "direct".to_string(),
            node: String::new(),
            up_bytes: 120,
            dn_bytes: 480,
            duration_s: 5,
        }])
        .unwrap();
        db.insert_evlog_batch(&[
            EvlogRow {
                ts: 103,
                level: "info".to_string(),
                kind: "system".to_string(),
                device_key: String::new(),
                summary: "ev1".to_string(),
                detail_json: "{}".to_string(),
            },
            EvlogRow {
                ts: 104,
                level: "warn".to_string(),
                kind: "action".to_string(),
                device_key: String::new(),
                summary: "ev2".to_string(),
                detail_json: "{}".to_string(),
            },
        ])
        .unwrap();

        assert_eq!(db.count_dns().unwrap(), 2);
        assert_eq!(db.count_flow().unwrap(), 1);
        assert_eq!(db.count_evlog().unwrap(), 2);

        let cleared = db.clear_table("evlog").unwrap();
        assert_eq!(cleared, 2);
        assert_eq!(db.count_evlog().unwrap(), 0);
        assert_eq!(db.count_dns().unwrap(), 2, "clearing evlog must not touch dns_log");
        assert_eq!(db.count_flow().unwrap(), 1, "clearing evlog must not touch flow_log");

        assert!(matches!(
            db.clear_table("timeslice_blobs"),
            Err(LogsError::InvalidInput(_))
        ));
        assert!(matches!(
            db.clear_table("dns_log; DROP TABLE flow_log"),
            Err(LogsError::InvalidInput(_))
        ));

        let mut ro = LogsDb::open_read_only(&db_path).unwrap();
        assert!(matches!(ro.clear_table("dns_log"), Err(LogsError::ReadOnly)));

        drop(ro);
        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writable_open_sets_wal_autocheckpoint_256_and_wal_size_tracks_checkpoint() {
        let dir = unique_tmp_dir("wal-control");
        let db_path = dir.join("logs.db");
        let mut db = LogsDb::open_default(&db_path).unwrap();

        let auto_cp: i64 = db
            .conn
            .query_row("PRAGMA wal_autocheckpoint", [], |r| r.get(0))
            .unwrap();
        assert_eq!(auto_cp, 256);

        db.insert_evlog_batch(&[EvlogRow {
            ts: 1_767_000_001,
            level: "info".to_string(),
            kind: "system".to_string(),
            device_key: String::new(),
            summary: "wal-growth-probe".to_string(),
            detail_json: "{}".to_string(),
        }])
        .unwrap();
        assert!(
            db.wal_size_bytes() > 0,
            "expected non-empty -wal after write"
        );

        db.checkpoint_truncate().unwrap();
        assert_eq!(
            db.wal_size_bytes(),
            0,
            "checkpoint_truncate must shrink -wal back to 0 bytes"
        );

        drop(db);
        let _ = fs::remove_dir_all(&dir);
    }
}
