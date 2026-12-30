//! SQLite (WAL) long-term telemetry history engine for v4 `zorad`.
//!
//! Config and rules stay in JSON; only long-term telemetry history lives here.
//! All writes are batched into single transactions on the 900s checkpoint and on
//! graceful shutdown, never on the 1s/2s live hot path.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Transaction};
use serde_json::Value;

use crate::app_ledger::{load_ledger, AppLedgerDay, AppLedgerDoc, AppRow, LedgerDevice};
use crate::state::{
    app_hourly_keep_days_with_sqlite, format_local_day, format_local_hour, read_json_typed,
    StoragePolicy,
};

pub(crate) const HISTORY_DB_FILE: &str = "history.db";

const SCHEMA_VERSION: &str = "1";
const JSON_IMPORTED_KEY: &str = "json_imported_v1";
const TRAFFIC_1M_CURSOR_KEY: &str = "traffic_1m_cursor";

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS traffic_1m (
    ts INTEGER PRIMARY KEY,
    dd INTEGER NOT NULL DEFAULT 0,
    du INTEGER NOT NULL DEFAULT 0,
    pd INTEGER NOT NULL DEFAULT 0,
    pu INTEGER NOT NULL DEFAULT 0,
    wrx INTEGER NOT NULL DEFAULT 0,
    wtx INTEGER NOT NULL DEFAULT 0,
    dev TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS traffic_1h (
    hour_key TEXT PRIMARY KEY,
    dd INTEGER NOT NULL DEFAULT 0,
    du INTEGER NOT NULL DEFAULT 0,
    pd INTEGER NOT NULL DEFAULT 0,
    pu INTEGER NOT NULL DEFAULT 0,
    wrx INTEGER NOT NULL DEFAULT 0,
    wtx INTEGER NOT NULL DEFAULT 0,
    dev TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS traffic_1d (
    day_key TEXT PRIMARY KEY,
    dd INTEGER NOT NULL DEFAULT 0,
    du INTEGER NOT NULL DEFAULT 0,
    pd INTEGER NOT NULL DEFAULT 0,
    pu INTEGER NOT NULL DEFAULT 0,
    wrx INTEGER NOT NULL DEFAULT 0,
    wtx INTEGER NOT NULL DEFAULT 0,
    dev TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS app_hourly (
    day_key TEXT NOT NULL,
    hour TEXT NOT NULL,
    dev_key TEXT NOT NULL,
    app TEXT NOT NULL,
    b INTEGER NOT NULL DEFAULT 0,
    u INTEGER NOT NULL DEFAULT 0,
    d INTEGER NOT NULL DEFAULT 0,
    dd INTEGER NOT NULL DEFAULT 0,
    du INTEGER NOT NULL DEFAULT 0,
    pd INTEGER NOT NULL DEFAULT 0,
    pu INTEGER NOT NULL DEFAULT 0,
    m INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day_key, hour, dev_key, app)
);
CREATE INDEX IF NOT EXISTS idx_app_hourly_day_app ON app_hourly(day_key, app);
CREATE TABLE IF NOT EXISTS app_daily (
    day_key TEXT NOT NULL,
    dev_key TEXT NOT NULL,
    app TEXT NOT NULL,
    b INTEGER NOT NULL DEFAULT 0,
    u INTEGER NOT NULL DEFAULT 0,
    d INTEGER NOT NULL DEFAULT 0,
    dd INTEGER NOT NULL DEFAULT 0,
    du INTEGER NOT NULL DEFAULT 0,
    pd INTEGER NOT NULL DEFAULT 0,
    pu INTEGER NOT NULL DEFAULT 0,
    m INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day_key, dev_key, app)
);
CREATE INDEX IF NOT EXISTS idx_app_daily_day_app ON app_daily(day_key, app);
CREATE TABLE IF NOT EXISTS ledger_devices (
    day_key TEXT NOT NULL,
    dev_key TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    mac TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (day_key, dev_key)
);
CREATE TABLE IF NOT EXISTS app_lasts (
    day_key TEXT NOT NULL,
    dev_key TEXT NOT NULL,
    app TEXT NOT NULL,
    last_ts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day_key, dev_key, app)
);
CREATE TABLE IF NOT EXISTS app_low (
    day_key TEXT NOT NULL,
    app TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day_key, app)
);
CREATE TABLE IF NOT EXISTS presence_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    mac TEXT NOT NULL,
    ip TEXT NOT NULL,
    name TEXT NOT NULL,
    vendor TEXT NOT NULL,
    duration_s INTEGER NOT NULL DEFAULT 0,
    inferred INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_presence_events_ts ON presence_events(ts DESC);
DELETE FROM presence_events
 WHERE id NOT IN (
   SELECT MIN(id) FROM presence_events
   GROUP BY ts, kind, mac, ip, name, vendor, duration_s, inferred
 );
CREATE UNIQUE INDEX IF NOT EXISTS idx_presence_events_uniq
  ON presence_events(ts, kind, mac, ip, name, vendor, duration_s, inferred);
"#;

#[derive(Debug, Clone, Default)]
pub(crate) struct TrafficMinDbRow {
    pub ts: i64,
    pub dd: u64,
    pub du: u64,
    pub pd: u64,
    pub pu: u64,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TrafficBucketDbRow {
    pub key: String,
    pub dd: u64,
    pub du: u64,
    pub pd: u64,
    pub pu: u64,
    pub wrx: u64,
    pub wtx: u64,
    pub dev: HashMap<String, [u64; 4]>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct PresenceEventDbRow {
    pub ts: u64,
    pub kind: String,
    pub mac: String,
    pub ip: String,
    pub name: String,
    pub vendor: String,
    pub duration_s: u64,
    pub inferred: bool,
}

pub(crate) struct HistoryDb {
    conn: Connection,
    path: PathBuf,
    writable: bool,
}

impl HistoryDb {
    pub(crate) fn open_writable(path: &Path) -> Result<Self, String> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_FULL_MUTEX,
        )
        .map_err(|e| format!("open history.db failed: {e}"))?;
        conn.busy_timeout(Duration::from_millis(5000))
            .map_err(|e| format!("history.db busy_timeout failed: {e}"))?;
        // auto_vacuum must be enabled before entering WAL/create-table on a fresh DB.
        conn.execute_batch(
            "PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-2000; PRAGMA wal_autocheckpoint=1000;",
        )
        .map_err(|e| format!("history.db pragmas failed: {e}"))?;
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("history.db schema failed: {e}"))?;
        conn.execute(
            "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?1)",
            params![SCHEMA_VERSION],
        )
        .map_err(|e| format!("history.db meta init failed: {e}"))?;
        let db = Self {
            conn,
            path: path.to_path_buf(),
            writable: true,
        };
        db.chmod_files();
        Ok(db)
    }

    pub(crate) fn open_read_only_existing(path: &Path) -> Option<Self> {
        if !path.is_file() {
            return None;
        }
        let raw = path.to_string_lossy().replace('?', "%3F").replace('#', "%23");
        let wal = PathBuf::from(format!("{}-wal", path.display()));
        let wal_uncheckpointed = fs::metadata(&wal).map(|m| m.len() > 0).unwrap_or(false);
        let uri = if wal_uncheckpointed {
            // Active/uncheckpointed WAL: read through SQLite's WAL index instead of immutable.
            format!("file:{raw}?mode=ro")
        } else {
            format!("file:{raw}?immutable=1")
        };
        let conn = Connection::open_with_flags(
            &uri,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        )
        .ok()?;
        let _ = conn.busy_timeout(Duration::from_millis(5000));
        Some(Self {
            conn,
            path: path.to_path_buf(),
            writable: false,
        })
    }

    fn chmod_files(&self) {
        if !self.writable {
            return;
        }
        chmod_sqlite_files(&self.path);
    }

    pub(crate) fn get_meta(&self, key: &str) -> Option<String> {
        self.conn
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
        conn.execute(
            "INSERT INTO meta(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("meta set failed: {e}"))?;
        Ok(())
    }

    /// One-time lossless import of legacy JSON history into SQLite. Runs in one
    /// atomic transaction and is skipped forever after `meta.json_imported_v1=1`.
    pub(crate) fn import_json_if_needed(
        &mut self,
        state_dir: &Path,
        tmp_dir: &Path,
        now: u64,
    ) -> Result<bool, String> {
        if !self.writable {
            return Ok(false);
        }
        if self.get_meta(JSON_IMPORTED_KEY).as_deref() == Some("1") {
            return Ok(false);
        }
        let today = format_local_day(now as i64);
        let mins = read_traffic_mins_from_files(tmp_dir, state_dir);
        let (hours, days) = read_traffic_hist_from_files(tmp_dir, state_dir);
        let ledger = load_ledger(
            &tmp_dir.join("zora-appstats.json"),
            &state_dir.join("appstats.json"),
            &tmp_dir.join("zora-devapps.json"),
            &state_dir.join("devapps.json"),
            &today,
        )
        .0;
        let events = read_presence_events_from_files(tmp_dir, state_dir);

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("history.db import begin failed: {e}"))?;
        let already = tx
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                params![JSON_IMPORTED_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten();
        if already.as_deref() == Some("1") {
            return Ok(false);
        }

        for row in &mins {
            upsert_traffic_1m(&tx, row)?;
        }
        if let Some(max_ts) = mins.iter().map(|r| r.ts).max() {
            if max_ts > 0 {
                Self::set_meta(&tx, TRAFFIC_1M_CURSOR_KEY, &max_ts.to_string())?;
            }
        }
        for row in &hours {
            upsert_traffic_bucket(&tx, false, row)?;
        }
        for row in &days {
            upsert_traffic_bucket(&tx, true, row)?;
        }
        for (day_key, day) in &ledger.days {
            write_ledger_day(&tx, day_key, day)?;
        }
        for ev in &events {
            insert_presence_event(&tx, ev)?;
        }
        Self::set_meta(&tx, JSON_IMPORTED_KEY, "1")?;
        Self::set_meta(&tx, "schema_version", SCHEMA_VERSION)?;
        tx.commit()
            .map_err(|e| format!("history.db import commit failed: {e}"))?;
        self.chmod_files();
        Ok(true)
    }

    /// Batched checkpoint of all telemetry pending in tmpfs/state JSON into SQLite.
    pub(crate) fn flush_checkpoint(
        &mut self,
        state_dir: &Path,
        tmp_dir: &Path,
        now: u64,
        policy: &StoragePolicy,
        force: bool,
    ) -> Result<(), String> {
        if !self.writable {
            return Ok(());
        }
        let today = format_local_day(now as i64);
        let mins = read_traffic_mins_from_files(tmp_dir, state_dir);
        let (hours, days) = read_traffic_hist_from_files(tmp_dir, state_dir);
        let ledger = load_ledger(
            &tmp_dir.join("zora-appstats.json"),
            &state_dir.join("appstats.json"),
            &tmp_dir.join("zora-devapps.json"),
            &state_dir.join("devapps.json"),
            &today,
        )
        .0;
        let events = read_presence_events_from_files(tmp_dir, state_dir);
        let cursor = self
            .get_meta(TRAFFIC_1M_CURSOR_KEY)
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("history.db checkpoint begin failed: {e}"))?;
        let mut max_min_ts = cursor;
        for row in &mins {
            if row.ts > cursor || cursor == 0 || row.ts == cursor {
                upsert_traffic_1m(&tx, row)?;
                max_min_ts = max_min_ts.max(row.ts);
            }
        }
        if max_min_ts > cursor {
            Self::set_meta(&tx, TRAFFIC_1M_CURSOR_KEY, &max_min_ts.to_string())?;
        }
        for row in &hours {
            upsert_traffic_bucket(&tx, false, row)?;
        }
        for row in &days {
            upsert_traffic_bucket(&tx, true, row)?;
        }
        for (day_key, day) in &ledger.days {
            write_ledger_day(&tx, day_key, day)?;
        }
        for ev in &events {
            insert_presence_event(&tx, ev)?;
        }
        let pruned = prune_history(&tx, now, policy)?;
        tx.commit()
            .map_err(|e| format!("history.db checkpoint commit failed: {e}"))?;

        if pruned {
            let _ = self.conn.execute_batch("PRAGMA incremental_vacuum;");
        }
        if force {
            let _ = self.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        self.chmod_files();
        Ok(())
    }

    pub(crate) fn apply_retention(&mut self, now: u64, policy: &StoragePolicy) -> Result<(), String> {
        if !self.writable {
            return Ok(());
        }
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("history.db retention begin failed: {e}"))?;
        let pruned = prune_history(&tx, now, policy)?;
        tx.commit()
            .map_err(|e| format!("history.db retention commit failed: {e}"))?;
        if pruned {
            let _ = self.conn.execute_batch("PRAGMA incremental_vacuum;");
        }
        self.chmod_files();
        Ok(())
    }

    /// Clear telemetry rows covered by a `storageclean` target.
    pub(crate) fn clear_target(&mut self, target: &str) -> Result<u64, String> {
        if !self.writable {
            return Ok(0);
        }
        let before = db_total_bytes(&self.path);
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("history.db clean begin failed: {e}"))?;
        match target {
            "traffic" => {
                tx.execute("DELETE FROM traffic_1m", []).ok();
                tx.execute("DELETE FROM traffic_1h", []).ok();
                tx.execute("DELETE FROM traffic_1d", []).ok();
                tx.execute("DELETE FROM meta WHERE key = ?1", params![TRAFFIC_1M_CURSOR_KEY])
                    .ok();
            }
            "presence" => {
                tx.execute("DELETE FROM presence_events", []).ok();
            }
            "appstats" | "devapps" => {
                tx.execute("DELETE FROM app_hourly", []).ok();
                tx.execute("DELETE FROM app_daily", []).ok();
                tx.execute("DELETE FROM ledger_devices", []).ok();
                tx.execute("DELETE FROM app_lasts", []).ok();
                tx.execute("DELETE FROM app_low", []).ok();
            }
            "history" | "history_db" | "historydb" | "history-db" | "sqlite" => {
                tx.execute("DELETE FROM traffic_1m", []).ok();
                tx.execute("DELETE FROM traffic_1h", []).ok();
                tx.execute("DELETE FROM traffic_1d", []).ok();
                tx.execute("DELETE FROM app_hourly", []).ok();
                tx.execute("DELETE FROM app_daily", []).ok();
                tx.execute("DELETE FROM ledger_devices", []).ok();
                tx.execute("DELETE FROM app_lasts", []).ok();
                tx.execute("DELETE FROM app_low", []).ok();
                tx.execute("DELETE FROM presence_events", []).ok();
                tx.execute("DELETE FROM meta WHERE key = ?1", params![TRAFFIC_1M_CURSOR_KEY])
                    .ok();
            }
            _ => return Ok(0),
        }
        tx.commit()
            .map_err(|e| format!("history.db clean commit failed: {e}"))?;
        let _ = self.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        let _ = self.conn.execute_batch("VACUUM;");
        self.chmod_files();
        let after = db_total_bytes(&self.path);
        Ok(before.saturating_sub(after))
    }

    /// Remove an app name from all long-term app history tables transactionally.
    pub(crate) fn delete_app(&mut self, name: &str) -> Result<(), String> {
        if !self.writable || name.is_empty() {
            return Ok(());
        }
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("history.db delete_app begin failed: {e}"))?;
        for table in ["app_hourly", "app_daily", "app_lasts", "app_low"] {
            let sql = format!("DELETE FROM {table} WHERE app = ?1");
            tx.execute(&sql, params![name])
                .map_err(|e| format!("delete_app {table} failed: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("history.db delete_app commit failed: {e}"))?;
        self.chmod_files();
        Ok(())
    }

    /// Rename an app throughout long-term history, merging colliding rows additively
    /// with v4 minute caps (hour <= 60, day <= 1440), MAX last_ts, and additive low bytes.
    pub(crate) fn rename_app(&mut self, old: &str, new: &str) -> Result<(), String> {
        if !self.writable || old.is_empty() || new.is_empty() || old == new {
            return Ok(());
        }
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("history.db rename_app begin failed: {e}"))?;
        tx.execute(
            "INSERT INTO app_hourly(day_key, hour, dev_key, app, b, u, d, dd, du, pd, pu, m)
             SELECT day_key, hour, dev_key, ?2, b, u, d, dd, du, pd, pu, MIN(60, m)
             FROM app_hourly WHERE app = ?1
             ON CONFLICT(day_key, hour, dev_key, app) DO UPDATE SET
               b=app_hourly.b + excluded.b,
               u=app_hourly.u + excluded.u,
               d=app_hourly.d + excluded.d,
               dd=app_hourly.dd + excluded.dd,
               du=app_hourly.du + excluded.du,
               pd=app_hourly.pd + excluded.pd,
               pu=app_hourly.pu + excluded.pu,
               m=MIN(60, app_hourly.m + excluded.m)",
            params![old, new],
        )
        .map_err(|e| format!("rename_app app_hourly failed: {e}"))?;
        tx.execute(
            "INSERT INTO app_daily(day_key, dev_key, app, b, u, d, dd, du, pd, pu, m)
             SELECT day_key, dev_key, ?2, b, u, d, dd, du, pd, pu, MIN(1440, m)
             FROM app_daily WHERE app = ?1
             ON CONFLICT(day_key, dev_key, app) DO UPDATE SET
               b=app_daily.b + excluded.b,
               u=app_daily.u + excluded.u,
               d=app_daily.d + excluded.d,
               dd=app_daily.dd + excluded.dd,
               du=app_daily.du + excluded.du,
               pd=app_daily.pd + excluded.pd,
               pu=app_daily.pu + excluded.pu,
               m=MIN(1440, app_daily.m + excluded.m)",
            params![old, new],
        )
        .map_err(|e| format!("rename_app app_daily failed: {e}"))?;
        tx.execute(
            "INSERT INTO app_lasts(day_key, dev_key, app, last_ts)
             SELECT day_key, dev_key, ?2, last_ts FROM app_lasts WHERE app = ?1
             ON CONFLICT(day_key, dev_key, app) DO UPDATE SET
               last_ts=MAX(app_lasts.last_ts, excluded.last_ts)",
            params![old, new],
        )
        .map_err(|e| format!("rename_app app_lasts failed: {e}"))?;
        tx.execute(
            "INSERT INTO app_low(day_key, app, bytes)
             SELECT day_key, ?2, bytes FROM app_low WHERE app = ?1
             ON CONFLICT(day_key, app) DO UPDATE SET
               bytes=app_low.bytes + excluded.bytes",
            params![old, new],
        )
        .map_err(|e| format!("rename_app app_low failed: {e}"))?;
        for table in ["app_hourly", "app_daily", "app_lasts", "app_low"] {
            let sql = format!("DELETE FROM {table} WHERE app = ?1");
            tx.execute(&sql, params![old])
                .map_err(|e| format!("rename_app delete {table} failed: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("history.db rename_app commit failed: {e}"))?;
        self.chmod_files();
        Ok(())
    }

    pub(crate) fn load_traffic_mins(&self) -> Vec<TrafficMinDbRow> {
        let mut out = Vec::new();
        let Ok(mut stmt) =
            self.conn
                .prepare("SELECT ts, dd, du, pd, pu FROM traffic_1m ORDER BY ts ASC")
        else {
            return out;
        };
        let Ok(rows) = stmt.query_map([], |r| {
            Ok(TrafficMinDbRow {
                ts: r.get::<_, i64>(0)?,
                dd: r.get::<_, i64>(1)?.max(0) as u64,
                du: r.get::<_, i64>(2)?.max(0) as u64,
                pd: r.get::<_, i64>(3)?.max(0) as u64,
                pu: r.get::<_, i64>(4)?.max(0) as u64,
            })
        }) else {
            return out;
        };
        for row in rows.flatten() {
            if row.ts > 0 {
                out.push(row);
            }
        }
        out
    }

    pub(crate) fn load_traffic_hours(&self) -> Vec<TrafficBucketDbRow> {
        self.load_traffic_buckets("traffic_1h", "hour_key", None)
    }

    pub(crate) fn load_traffic_hours_since(&self, min_hour_key: &str) -> Vec<TrafficBucketDbRow> {
        self.load_traffic_buckets("traffic_1h", "hour_key", Some(min_hour_key))
    }

    pub(crate) fn load_traffic_days(&self) -> Vec<TrafficBucketDbRow> {
        self.load_traffic_buckets("traffic_1d", "day_key", None)
    }

    fn load_traffic_buckets(
        &self,
        table: &str,
        key_col: &str,
        min_key: Option<&str>,
    ) -> Vec<TrafficBucketDbRow> {
        let mut out = Vec::new();
        let sql = if min_key.is_some() {
            format!(
                "SELECT {key_col}, dd, du, pd, pu, wrx, wtx, dev FROM {table} WHERE {key_col} >= ?1 ORDER BY {key_col} ASC"
            )
        } else {
            format!(
                "SELECT {key_col}, dd, du, pd, pu, wrx, wtx, dev FROM {table} ORDER BY {key_col} ASC"
            )
        };
        let Ok(mut stmt) = self.conn.prepare(&sql) else {
            return out;
        };
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<TrafficBucketDbRow> {
            let dev: String = r.get::<_, String>(7)?;
            let dev: HashMap<String, [u64; 4]> =
                serde_json::from_str(&dev).unwrap_or_default();
            Ok(TrafficBucketDbRow {
                key: r.get::<_, String>(0)?,
                dd: r.get::<_, i64>(1)?.max(0) as u64,
                du: r.get::<_, i64>(2)?.max(0) as u64,
                pd: r.get::<_, i64>(3)?.max(0) as u64,
                pu: r.get::<_, i64>(4)?.max(0) as u64,
                wrx: r.get::<_, i64>(5)?.max(0) as u64,
                wtx: r.get::<_, i64>(6)?.max(0) as u64,
                dev,
            })
        };
        if let Some(min_key) = min_key {
            let Ok(rows) = stmt.query_map(params![min_key], map_row) else {
                return out;
            };
            out.extend(rows.flatten());
        } else {
            let Ok(rows) = stmt.query_map([], map_row) else {
                return out;
            };
            out.extend(rows.flatten());
        }
        out
    }

    pub(crate) fn load_presence_events(
        &self,
        since_ts: Option<i64>,
        limit: usize,
    ) -> Vec<PresenceEventDbRow> {
        let mut out = Vec::new();
        let lim = limit.max(1) as i64;
        let sql = if since_ts.is_some() {
            "SELECT ts, kind, mac, ip, name, vendor, duration_s, inferred FROM presence_events WHERE ts >= ?1 ORDER BY ts DESC, id DESC LIMIT ?2"
        } else {
            "SELECT ts, kind, mac, ip, name, vendor, duration_s, inferred FROM presence_events ORDER BY ts DESC, id DESC LIMIT ?1"
        };
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<PresenceEventDbRow> {
            Ok(PresenceEventDbRow {
                ts: r.get::<_, i64>(0)?.max(0) as u64,
                kind: r.get::<_, String>(1)?,
                mac: r.get::<_, String>(2)?,
                ip: r.get::<_, String>(3)?,
                name: r.get::<_, String>(4)?,
                vendor: r.get::<_, String>(5)?,
                duration_s: r.get::<_, i64>(6)?.max(0) as u64,
                inferred: r.get::<_, i64>(7)? != 0,
            })
        };
        if let Some(since) = since_ts {
            let Ok(mut stmt) = self.conn.prepare(sql) else {
                return out;
            };
            let Ok(rows) = stmt.query_map(params![since, lim], map_row) else {
                return out;
            };
            out.extend(rows.flatten());
        } else {
            let Ok(mut stmt) = self.conn.prepare(sql) else {
                return out;
            };
            let Ok(rows) = stmt.query_map(params![lim], map_row) else {
                return out;
            };
            out.extend(rows.flatten());
        }
        out
    }

    pub(crate) fn load_app_ledger_range(
        &self,
        start_day: Option<&str>,
        end_day: Option<&str>,
    ) -> AppLedgerDoc {
        let mut doc = AppLedgerDoc {
            v: crate::app_ledger::APP_LEDGER_VERSION,
            ..AppLedgerDoc::default()
        };
        let mut days: BTreeMap<String, AppLedgerDay> = BTreeMap::new();
        let mut bind_params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(2);
        let where_sql = match (&start_day, &end_day) {
            (Some(s), Some(e)) => {
                bind_params.push(s);
                bind_params.push(e);
                "WHERE day_key >= ?1 AND day_key <= ?2"
            }
            (Some(s), None) => {
                bind_params.push(s);
                "WHERE day_key >= ?1"
            }
            (None, Some(e)) => {
                bind_params.push(e);
                "WHERE day_key <= ?1"
            }
            (None, None) => "",
        };

        // Devices
        let sql = format!(
            "SELECT day_key, dev_key, ip, mac FROM ledger_devices {where_sql} ORDER BY day_key, dev_key"
        );
        if let Ok(mut stmt) = self.conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map(bind_params.as_slice(), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            }) {
                for (dk, dev_key, ip, mac) in rows.flatten() {
                    days.entry(dk)
                        .or_default()
                        .devs
                        .insert(dev_key, LedgerDevice { ip, mac });
                }
            }
        }
        // Lasts
        let sql = format!(
            "SELECT day_key, dev_key, app, last_ts FROM app_lasts {where_sql} ORDER BY day_key"
        );
        if let Ok(mut stmt) = self.conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map(bind_params.as_slice(), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?.max(0) as u64,
                ))
            }) {
                for (dk, dev_key, app, last_ts) in rows.flatten() {
                    days.entry(dk)
                        .or_default()
                        .lasts
                        .entry(dev_key)
                        .or_default()
                        .insert(app, last_ts);
                }
            }
        }
        // Low legacy bytes
        let sql =
            format!("SELECT day_key, app, bytes FROM app_low {where_sql} ORDER BY day_key");
        if let Ok(mut stmt) = self.conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map(bind_params.as_slice(), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.max(0) as u64,
                ))
            }) {
                for (dk, app, bytes) in rows.flatten() {
                    days.entry(dk).or_default().low.insert(app, bytes);
                }
            }
        }
        // Hourly rows
        let sql = format!(
            "SELECT day_key, hour, dev_key, app, b, u, d, dd, du, pd, pu, m FROM app_hourly {where_sql} ORDER BY day_key, hour"
        );
        if let Ok(mut stmt) = self.conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map(bind_params.as_slice(), |r| {
                let row = AppRow {
                    b: r.get::<_, i64>(4)?.max(0) as u64,
                    u: r.get::<_, i64>(5)?.max(0) as u64,
                    d: r.get::<_, i64>(6)?.max(0) as u64,
                    dd: r.get::<_, i64>(7)?.max(0) as u64,
                    du: r.get::<_, i64>(8)?.max(0) as u64,
                    pd: r.get::<_, i64>(9)?.max(0) as u64,
                    pu: r.get::<_, i64>(10)?.max(0) as u64,
                    m: r.get::<_, i64>(11)?.max(0) as u64,
                };
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    row,
                ))
            }) {
                for (dk, hour, dev_key, app, row) in rows.flatten() {
                    if row.is_zero() {
                        continue;
                    }
                    days.entry(dk)
                        .or_default()
                        .hours
                        .entry(hour)
                        .or_default()
                        .entry(dev_key)
                        .or_default()
                        .insert(app, row);
                }
            }
        }
        // Daily rows
        let sql = format!(
            "SELECT day_key, dev_key, app, b, u, d, dd, du, pd, pu, m FROM app_daily {where_sql} ORDER BY day_key"
        );
        if let Ok(mut stmt) = self.conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map(bind_params.as_slice(), |r| {
                let row = AppRow {
                    b: r.get::<_, i64>(3)?.max(0) as u64,
                    u: r.get::<_, i64>(4)?.max(0) as u64,
                    d: r.get::<_, i64>(5)?.max(0) as u64,
                    dd: r.get::<_, i64>(6)?.max(0) as u64,
                    du: r.get::<_, i64>(7)?.max(0) as u64,
                    pd: r.get::<_, i64>(8)?.max(0) as u64,
                    pu: r.get::<_, i64>(9)?.max(0) as u64,
                    m: r.get::<_, i64>(10)?.max(0) as u64,
                };
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    row,
                ))
            }) {
                for (dk, dev_key, app, row) in rows.flatten() {
                    if row.is_zero() {
                        continue;
                    }
                    days.entry(dk)
                        .or_default()
                        .daily
                        .entry(dev_key)
                        .or_default()
                        .insert(app, row);
                }
            }
        }
        for (dk, mut day) in days {
            if !day.hours.is_empty() {
                day.daily.clear();
            }
            if !day.hours.is_empty()
                || !day.daily.is_empty()
                || !day.devs.is_empty()
            {
                doc.days.insert(dk, day);
            }
        }
        doc
    }

    pub(crate) fn distinct_app_days(&self) -> Vec<String> {
        let mut out = BTreeMap::new();
        for sql in [
            "SELECT DISTINCT day_key FROM app_hourly",
            "SELECT DISTINCT day_key FROM app_daily",
            "SELECT DISTINCT day_key FROM ledger_devices",
        ] {
            if let Ok(mut stmt) = self.conn.prepare(sql) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for dk in rows.flatten() {
                        if !dk.is_empty() {
                            out.insert(dk, ());
                        }
                    }
                }
            }
        }
        out.into_keys().collect()
    }
}

/// Overlay a hotter in-RAM ledger over the JSON ledger snapshot (hot exact keys win).
pub(crate) fn merge_hot_ledger(base: &mut AppLedgerDoc, hot: AppLedgerDoc) {
    for (dk, hot_day) in hot.days {
        let day = base.days.entry(dk).or_default();
        for (k, v) in hot_day.devs {
            day.devs.insert(k, v);
        }
        for (dev, apps) in hot_day.lasts {
            let dst = day.lasts.entry(dev).or_default();
            for (app, ts) in apps {
                dst.insert(app, ts);
            }
        }
        for (app, bytes) in hot_day.low {
            day.low.insert(app, bytes);
        }
        if !hot_day.hours.is_empty() {
            day.daily.clear();
            for (hour, devs) in hot_day.hours {
                let dst_h = day.hours.entry(hour).or_default();
                for (dev_key, apps) in devs {
                    let dst_dev = dst_h.entry(dev_key).or_default();
                    for (app, row) in apps {
                        dst_dev.insert(app, row);
                    }
                }
            }
        } else if !hot_day.daily.is_empty() {
            day.hours.clear();
            for (dev_key, apps) in hot_day.daily {
                let dst_dev = day.daily.entry(dev_key).or_default();
                for (app, row) in apps {
                    dst_dev.insert(app, row);
                }
            }
        }
    }
}

/// Merge SQLite historical days into a hot JSON ledger without double-counting.
/// Exact overlapping keys prefer the hot JSON ledger (latest cumulative snapshot), while
/// historical days/hours/rows absent from JSON are supplied from SQLite.
pub(crate) fn merge_ledger_history(base: &mut AppLedgerDoc, db: AppLedgerDoc) {
    for (dk, db_day) in db.days {
        match base.days.get_mut(&dk) {
            None => {
                base.days.insert(dk, db_day);
            }
            Some(day) => {
                for (k, v) in db_day.devs {
                    day.devs.entry(k).or_insert(v);
                }
                for (dev, apps) in db_day.lasts {
                    let dst = day.lasts.entry(dev).or_default();
                    for (app, ts) in apps {
                        dst.entry(app).or_insert(ts);
                    }
                }
                for (app, bytes) in db_day.low {
                    day.low.entry(app).or_insert(bytes);
                }
                let day_is_hourly = !day.hours.is_empty();
                if day_is_hourly {
                    // Same-day hourly rows: prefer JSON keys, keep DB-only hour/app rows.
                    for (hour, devs) in db_day.hours {
                        let dst_h = day.hours.entry(hour).or_default();
                        for (dev_key, apps) in devs {
                            let dst_dev = dst_h.entry(dev_key).or_default();
                            for (app, row) in apps {
                                dst_dev.entry(app).or_insert(row);
                            }
                        }
                    }
                } else if !day.daily.is_empty() {
                    // JSON daily-only day is the full-day authority; ignore DB hourly rows for
                    // the same day to avoid double-counting, but keep DB-only daily rows.
                    for (dev_key, apps) in db_day.daily {
                        let dst_dev = day.daily.entry(dev_key).or_default();
                        for (app, row) in apps {
                            dst_dev.entry(app).or_insert(row);
                        }
                    }
                } else if !db_day.hours.is_empty() {
                    day.hours = db_day.hours;
                } else if !db_day.daily.is_empty() {
                    day.daily = db_day.daily;
                }
            }
        }
    }
}

// ---------- JSON readers / SQL writers ----------

fn value_u64(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f as u64)
            })
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

fn value_i64(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()))
            .or_else(|| n.as_f64().filter(|f| f.is_finite()).map(|f| f as i64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

pub(crate) fn read_traffic_mins_from_files(
    tmp_dir: &Path,
    state_dir: &Path,
) -> Vec<TrafficMinDbRow> {
    let tmp = tmp_dir.join("zora-traffic-mins.json");
    let state = state_dir.join("traffic_mins.json");
    let tmp_doc = read_json_typed::<Value>(&tmp).filter(|v| {
        v.is_object()
            && (v
                .get("pts")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty())
                || v.get("m")
                    .and_then(Value::as_object)
                    .is_some_and(|m| !m.is_empty())
                || value_u64(v.get("last_flush")) > 0)
    });
    let doc = tmp_doc
        .or_else(|| {
            read_json_typed::<Value>(&state).filter(|v| v.is_object())
        })
        .unwrap_or(Value::Null);
    let mut map: BTreeMap<i64, [u64; 4]> = BTreeMap::new();
    if let Some(pts) = doc.get("pts").and_then(Value::as_array) {
        for item in pts {
            let Some(arr) = item.as_array() else {
                continue;
            };
            let t = value_i64(arr.first());
            if t <= 0 {
                continue;
            }
            let mt = t.div_euclid(60) * 60;
            map.insert(
                mt,
                [
                    value_u64(arr.get(1)),
                    value_u64(arr.get(2)),
                    value_u64(arr.get(3)),
                    value_u64(arr.get(4)),
                ],
            );
        }
    } else if let Some(m) = doc.get("m").and_then(Value::as_object) {
        for (k, v) in m {
            let Ok(t) = k.parse::<i64>() else { continue };
            if t <= 0 {
                continue;
            }
            let Some(arr) = v.as_array() else { continue };
            let mt = t.div_euclid(60) * 60;
            map.insert(
                mt,
                [
                    value_u64(arr.first()),
                    value_u64(arr.get(1)),
                    value_u64(arr.get(2)),
                    value_u64(arr.get(3)),
                ],
            );
        }
    }
    if let Some(mc) = read_json_typed::<Value>(&tmp_dir.join("zora-traffic-mincur.json")) {
        let t = value_i64(mc.get("t"));
        if t > 0 {
            let mt = t.div_euclid(60) * 60;
            let e = map.entry(mt).or_insert([0; 4]);
            e[0] = e[0].saturating_add(value_u64(mc.get("dd")));
            e[1] = e[1].saturating_add(value_u64(mc.get("du")));
            e[2] = e[2].saturating_add(value_u64(mc.get("pd")));
            e[3] = e[3].saturating_add(value_u64(mc.get("pu")));
        }
    }
    map.into_iter()
        .map(|(ts, arr)| TrafficMinDbRow {
            ts,
            dd: arr[0],
            du: arr[1],
            pd: arr[2],
            pu: arr[3],
        })
        .collect()
}

fn parse_bucket(key: String, v: &Value) -> TrafficBucketDbRow {
    let obj = v.as_object();
    let mut dev = HashMap::new();
    if let Some(dev_map) = obj
        .and_then(|o| o.get("dev"))
        .and_then(Value::as_object)
    {
        for (ip, arr_v) in dev_map {
            let Some(arr) = arr_v.as_array() else { continue };
            dev.insert(
                ip.clone(),
                [
                    value_u64(arr.first()),
                    value_u64(arr.get(1)),
                    value_u64(arr.get(2)),
                    value_u64(arr.get(3)),
                ],
            );
        }
    }
    TrafficBucketDbRow {
        key,
        dd: value_u64(obj.and_then(|o| o.get("dd"))),
        du: value_u64(obj.and_then(|o| o.get("du"))),
        pd: value_u64(obj.and_then(|o| o.get("pd"))),
        pu: value_u64(obj.and_then(|o| o.get("pu"))),
        wrx: value_u64(obj.and_then(|o| o.get("wrx"))),
        wtx: value_u64(obj.and_then(|o| o.get("wtx"))),
        dev,
    }
}

pub(crate) fn read_traffic_hist_from_files(
    tmp_dir: &Path,
    state_dir: &Path,
) -> (Vec<TrafficBucketDbRow>, Vec<TrafficBucketDbRow>) {
    let tmp = read_json_typed::<Value>(&tmp_dir.join("zora-traffic-hist.json"))
        .filter(|v| {
            v.is_object()
                && (v.get("hours").is_some() || v.get("days").is_some())
        });
    let doc = tmp
        .or_else(|| {
            read_json_typed::<Value>(&state_dir.join("traffic_history.json"))
                .filter(|v| v.is_object())
        })
        .unwrap_or(Value::Null);
    let mut hours = Vec::new();
    if let Some(map) = doc.get("hours").and_then(Value::as_object) {
        for (k, v) in map {
            hours.push(parse_bucket(k.clone(), v));
        }
    }
    let mut days = Vec::new();
    if let Some(map) = doc.get("days").and_then(Value::as_object) {
        for (k, v) in map {
            days.push(parse_bucket(k.clone(), v));
        }
    }
    (hours, days)
}

pub(crate) fn read_presence_events_from_files(
    tmp_dir: &Path,
    state_dir: &Path,
) -> Vec<PresenceEventDbRow> {
    let tmp = read_json_typed::<Value>(&tmp_dir.join("zora-presence.json"))
        .filter(|v| v.is_object() && v.get("events").and_then(Value::as_array).is_some());
    let doc = tmp
        .or_else(|| {
            read_json_typed::<Value>(&state_dir.join("presence.json"))
                .filter(|v| v.is_object())
        })
        .unwrap_or(Value::Null);
    let mut out = Vec::new();
    if let Some(arr) = doc.get("events").and_then(Value::as_array) {
        for v in arr {
            let Some(o) = v.as_object() else { continue };
            out.push(PresenceEventDbRow {
                ts: value_u64(o.get("ts")),
                kind: o
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                mac: o
                    .get("mac")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                ip: o.get("ip").and_then(Value::as_str).unwrap_or("").to_string(),
                name: o
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                vendor: o
                    .get("vendor")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                duration_s: value_u64(o.get("duration_s")),
                inferred: o
                    .get("inferred")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            });
        }
    }
    out
}

fn to_i64(v: u64) -> i64 {
    i64::try_from(v).unwrap_or(i64::MAX)
}

fn upsert_traffic_1m(conn: &Connection, row: &TrafficMinDbRow) -> Result<(), String> {
    conn.execute(
        "INSERT INTO traffic_1m(ts, dd, du, pd, pu, wrx, wtx, dev)
         VALUES(?1, ?2, ?3, ?4, ?5, 0, 0, '{}')
         ON CONFLICT(ts) DO UPDATE SET
           dd=excluded.dd, du=excluded.du, pd=excluded.pd, pu=excluded.pu
         WHERE traffic_1m.dd IS NOT excluded.dd OR traffic_1m.du IS NOT excluded.du
            OR traffic_1m.pd IS NOT excluded.pd OR traffic_1m.pu IS NOT excluded.pu",
        params![
            row.ts,
            to_i64(row.dd),
            to_i64(row.du),
            to_i64(row.pd),
            to_i64(row.pu)
        ],
    )
    .map_err(|e| format!("upsert traffic_1m failed: {e}"))?;
    Ok(())
}

fn upsert_traffic_bucket(
    conn: &Connection,
    daily: bool,
    row: &TrafficBucketDbRow,
) -> Result<(), String> {
    let dev = serde_json::to_string(&row.dev).unwrap_or_else(|_| "{}".to_string());
    let (table, key_col) = if daily {
        ("traffic_1d", "day_key")
    } else {
        ("traffic_1h", "hour_key")
    };
    let sql = format!(
        "INSERT INTO {table}({key_col}, dd, du, pd, pu, wrx, wtx, dev)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT({key_col}) DO UPDATE SET
           dd=excluded.dd, du=excluded.du, pd=excluded.pd, pu=excluded.pu,
           wrx=excluded.wrx, wtx=excluded.wtx, dev=excluded.dev
         WHERE {table}.dd IS NOT excluded.dd OR {table}.du IS NOT excluded.du
            OR {table}.pd IS NOT excluded.pd OR {table}.pu IS NOT excluded.pu
            OR {table}.wrx IS NOT excluded.wrx OR {table}.wtx IS NOT excluded.wtx
            OR {table}.dev IS NOT excluded.dev"
    );
    conn.execute(
        &sql,
        params![
            &row.key,
            to_i64(row.dd),
            to_i64(row.du),
            to_i64(row.pd),
            to_i64(row.pu),
            to_i64(row.wrx),
            to_i64(row.wtx),
            dev
        ],
    )
    .map_err(|e| format!("upsert {table} failed: {e}"))?;
    Ok(())
}

fn write_row_fields(row: &AppRow) -> [i64; 8] {
    [
        to_i64(row.b),
        to_i64(row.u),
        to_i64(row.d),
        to_i64(row.dd),
        to_i64(row.du),
        to_i64(row.pd),
        to_i64(row.pu),
        to_i64(row.m),
    ]
}

fn write_ledger_day(
    tx: &Transaction<'_>,
    day_key: &str,
    day: &AppLedgerDay,
) -> Result<(), String> {
    for (dev_key, dev) in &day.devs {
        tx.execute(
            "INSERT INTO ledger_devices(day_key, dev_key, ip, mac) VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(day_key, dev_key) DO UPDATE SET ip=excluded.ip, mac=excluded.mac
             WHERE ledger_devices.ip IS NOT excluded.ip OR ledger_devices.mac IS NOT excluded.mac",
            params![day_key, dev_key, &dev.ip, &dev.mac],
        )
        .map_err(|e| format!("upsert ledger_devices failed: {e}"))?;
    }
    for (dev_key, apps) in &day.lasts {
        for (app, last_ts) in apps {
            tx.execute(
                "INSERT INTO app_lasts(day_key, dev_key, app, last_ts) VALUES(?1, ?2, ?3, ?4)
                 ON CONFLICT(day_key, dev_key, app) DO UPDATE SET last_ts=excluded.last_ts
                 WHERE app_lasts.last_ts IS NOT excluded.last_ts",
                params![day_key, dev_key, app, to_i64(*last_ts)],
            )
            .map_err(|e| format!("upsert app_lasts failed: {e}"))?;
        }
    }
    for (app, bytes) in &day.low {
        tx.execute(
            "INSERT INTO app_low(day_key, app, bytes) VALUES(?1, ?2, ?3)
             ON CONFLICT(day_key, app) DO UPDATE SET bytes=excluded.bytes
             WHERE app_low.bytes IS NOT excluded.bytes",
            params![day_key, app, to_i64(*bytes)],
        )
        .map_err(|e| format!("upsert app_low failed: {e}"))?;
    }
    if !day.hours.is_empty() {
        tx.execute("DELETE FROM app_daily WHERE day_key = ?1", params![day_key])
            .ok();
        for (hour, devs) in &day.hours {
            for (dev_key, apps) in devs {
                for (app, row) in apps {
                    let f = write_row_fields(row);
                    tx.execute(
                        "INSERT INTO app_hourly(day_key, hour, dev_key, app, b, u, d, dd, du, pd, pu, m)
                         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                         ON CONFLICT(day_key, hour, dev_key, app) DO UPDATE SET
                           b=excluded.b, u=excluded.u, d=excluded.d, dd=excluded.dd,
                           du=excluded.du, pd=excluded.pd, pu=excluded.pu, m=excluded.m
                         WHERE app_hourly.b IS NOT excluded.b OR app_hourly.u IS NOT excluded.u
                            OR app_hourly.d IS NOT excluded.d OR app_hourly.dd IS NOT excluded.dd
                            OR app_hourly.du IS NOT excluded.du OR app_hourly.pd IS NOT excluded.pd
                            OR app_hourly.pu IS NOT excluded.pu OR app_hourly.m IS NOT excluded.m",
                        params![
                            day_key, hour, dev_key, app, f[0], f[1], f[2], f[3], f[4], f[5],
                            f[6], f[7]
                        ],
                    )
                    .map_err(|e| format!("upsert app_hourly failed: {e}"))?;
                }
            }
        }
    } else if !day.daily.is_empty() {
        tx.execute("DELETE FROM app_hourly WHERE day_key = ?1", params![day_key])
            .ok();
        for (dev_key, apps) in &day.daily {
            for (app, row) in apps {
                let f = write_row_fields(row);
                tx.execute(
                    "INSERT INTO app_daily(day_key, dev_key, app, b, u, d, dd, du, pd, pu, m)
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                     ON CONFLICT(day_key, dev_key, app) DO UPDATE SET
                       b=excluded.b, u=excluded.u, d=excluded.d, dd=excluded.dd,
                       du=excluded.du, pd=excluded.pd, pu=excluded.pu, m=excluded.m
                     WHERE app_daily.b IS NOT excluded.b OR app_daily.u IS NOT excluded.u
                        OR app_daily.d IS NOT excluded.d OR app_daily.dd IS NOT excluded.dd
                        OR app_daily.du IS NOT excluded.du OR app_daily.pd IS NOT excluded.pd
                        OR app_daily.pu IS NOT excluded.pu OR app_daily.m IS NOT excluded.m",
                    params![
                        day_key, dev_key, app, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7]
                    ],
                )
                .map_err(|e| format!("upsert app_daily failed: {e}"))?;
            }
        }
    }
    Ok(())
}

fn insert_presence_event(tx: &Transaction<'_>, ev: &PresenceEventDbRow) -> Result<(), String> {
    tx.execute(
        "INSERT OR IGNORE INTO presence_events(ts, kind, mac, ip, name, vendor, duration_s, inferred)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            to_i64(ev.ts),
            &ev.kind,
            &ev.mac,
            &ev.ip,
            &ev.name,
            &ev.vendor,
            to_i64(ev.duration_s),
            if ev.inferred { 1i64 } else { 0i64 },
        ],
    )
    .map_err(|e| format!("insert presence_events failed: {e}"))?;
    Ok(())
}

fn prune_history(
    tx: &Transaction<'_>,
    now: u64,
    policy: &StoragePolicy,
) -> Result<bool, String> {
    let now_i = now as i64;
    let mut pruned = false;

    // traffic_1m
    if policy.traffic_1m_days == 0 {
        pruned |= tx
            .execute("DELETE FROM traffic_1m", [])
            .map_err(|e| format!("prune traffic_1m failed: {e}"))?
            > 0;
    } else {
        let cutoff = now_i.saturating_sub((policy.traffic_1m_days as i64).saturating_mul(86400));
        pruned |= tx
            .execute(
                "DELETE FROM traffic_1m WHERE ts < ?1",
                params![cutoff],
            )
            .map_err(|e| format!("prune traffic_1m failed: {e}"))?
            > 0;
    }
    // traffic_1h
    if policy.traffic_1h_days == 0 {
        pruned |= tx
            .execute("DELETE FROM traffic_1h", [])
            .map_err(|e| format!("prune traffic_1h failed: {e}"))?
            > 0;
    } else {
        let cutoff_ts =
            now_i.saturating_sub((policy.traffic_1h_days as i64).saturating_mul(86400));
        let cutoff_key = format_local_hour(cutoff_ts);
        pruned |= tx
            .execute(
                "DELETE FROM traffic_1h WHERE hour_key < ?1",
                params![cutoff_key],
            )
            .map_err(|e| format!("prune traffic_1h failed: {e}"))?
            > 0;
    }
    // traffic_1d
    if policy.traffic_1d_days == 0 {
        pruned |= tx
            .execute("DELETE FROM traffic_1d", [])
            .map_err(|e| format!("prune traffic_1d failed: {e}"))?
            > 0;
    } else {
        let cutoff_ts =
            now_i.saturating_sub((policy.traffic_1d_days as i64).saturating_mul(86400));
        let cutoff_key = format_local_day(cutoff_ts);
        pruned |= tx
            .execute(
                "DELETE FROM traffic_1d WHERE day_key < ?1",
                params![cutoff_key],
            )
            .map_err(|e| format!("prune traffic_1d failed: {e}"))?
            > 0;
    }

    let today = format_local_day(now_i);
    let hourly_days = app_hourly_keep_days_with_sqlite(policy.app_days, true);
    if let Some(hourly_cutoff) =
        crate::app_ledger::shift_day(&today, (hourly_days as i64).saturating_sub(1))
    {
        let folded = tx
            .execute(
                "INSERT INTO app_daily(day_key, dev_key, app, b, u, d, dd, du, pd, pu, m)
                 SELECT day_key, dev_key, app,
                        COALESCE(SUM(b),0), COALESCE(SUM(u),0), COALESCE(SUM(d),0),
                        COALESCE(SUM(dd),0), COALESCE(SUM(du),0), COALESCE(SUM(pd),0),
                        COALESCE(SUM(pu),0), MIN(1440, COALESCE(SUM(m), 0))
                 FROM app_hourly WHERE day_key < ?1
                 GROUP BY day_key, dev_key, app
                 ON CONFLICT(day_key, dev_key, app) DO UPDATE SET
                   b=excluded.b, u=excluded.u, d=excluded.d, dd=excluded.dd,
                   du=excluded.du, pd=excluded.pd, pu=excluded.pu, m=excluded.m",
                params![hourly_cutoff],
            )
            .map_err(|e| format!("fold app_hourly failed: {e}"))?;
        let deleted = tx
            .execute(
                "DELETE FROM app_hourly WHERE day_key < ?1",
                params![hourly_cutoff],
            )
            .map_err(|e| format!("delete folded app_hourly failed: {e}"))?;
        pruned |= folded > 0 || deleted > 0;
    }
    // App day retention across all app tables.
    let app_cutoff = crate::app_ledger::shift_day(&today, (policy.app_days as i64).saturating_sub(1))
        .unwrap_or_else(|| today.clone());
    for (table, col) in [
        ("app_hourly", "day_key"),
        ("app_daily", "day_key"),
        ("ledger_devices", "day_key"),
        ("app_lasts", "day_key"),
        ("app_low", "day_key"),
    ] {
        let sql = format!("DELETE FROM {table} WHERE {col} < ?1");
        pruned |= tx
            .execute(&sql, params![app_cutoff])
            .map_err(|e| format!("prune {table} failed: {e}"))?
            > 0;
    }
    // Presence events retention.
    if policy.presence_days == 0 {
        pruned |= tx
            .execute("DELETE FROM presence_events", [])
            .map_err(|e| format!("prune presence_events failed: {e}"))?
            > 0;
    } else {
        let cutoff =
            now_i.saturating_sub((policy.presence_days as i64).saturating_mul(86400));
        pruned |= tx
            .execute(
                "DELETE FROM presence_events WHERE ts < ?1",
                params![cutoff],
            )
            .map_err(|e| format!("prune presence_events failed: {e}"))?
            > 0;
    }
    Ok(pruned)
}

fn chmod_sqlite_files(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let p = path.to_path_buf();
        let wal = PathBuf::from(format!("{}-wal", p.display()));
        let shm = PathBuf::from(format!("{}-shm", p.display()));
        for f in [p, wal, shm] {
            if f.exists() {
                let _ = fs::set_permissions(&f, fs::Permissions::from_mode(0o644));
            }
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

pub(crate) fn history_db_paths(state_dir: &Path) -> Vec<PathBuf> {
    let p = state_dir.join(HISTORY_DB_FILE);
    vec![
        p.clone(),
        PathBuf::from(format!("{}-wal", p.display())),
        PathBuf::from(format!("{}-shm", p.display())),
    ]
}

pub(crate) fn db_total_bytes(path: &Path) -> u64 {
    let mut total = 0u64;
    for p in [
        path.to_path_buf(),
        PathBuf::from(format!("{}-wal", path.display())),
        PathBuf::from(format!("{}-shm", path.display())),
    ] {
        total = total.saturating_add(fs::metadata(p).map(|m| m.len()).unwrap_or(0));
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use serde_json::json;

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempRoot(PathBuf, PathBuf, PathBuf);

    impl TempRoot {
        fn new(tag: &str) -> Self {
            let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-history-{tag}-{}-{id}",
                std::process::id()
            ));
            let state = root.join("state");
            let tmp = root.join("tmp");
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&state).unwrap();
            fs::create_dir_all(&tmp).unwrap();
            Self(root, state, tmp)
        }
        fn state(&self) -> &Path {
            &self.1
        }
        fn tmp(&self) -> &Path {
            &self.2
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_json(path: &Path, v: &Value) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, serde_json::to_vec(v).unwrap()).unwrap();
    }

    #[test]
    fn test_wal_creation_shutdown_checkpoint_and_file_mode() {
        let dir = TempRoot::new("wal");
        let now = 1_700_000_000u64;
        let hour = format_local_hour(now as i64);
        let day = format_local_day(now as i64);
        write_json(
            &dir.state().join("traffic_history.json"),
            &json!({
                "hours": { hour: { "dd": 100, "du": 10, "pd": 20, "pu": 2, "wrx": 5, "wtx": 3,
                    "dev": { "192.168.1.10": [10, 100, 2, 20] } } },
                "days": { day: { "dd": 100, "du": 10, "pd": 20, "pu": 2, "wrx": 5, "wtx": 3,
                    "dev": { "192.168.1.10": [10, 100, 2, 20] } } }
            }),
        );
        let db_path = dir.state().join(HISTORY_DB_FILE);
        let mut db = HistoryDb::open_writable(&db_path).expect("open writable history db");
        let mode: String = db
            .conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "wal");
        let auto_vacuum: i64 = db
            .conn
            .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
            .unwrap();
        assert_eq!(auto_vacuum, 2, "auto_vacuum must be INCREMENTAL");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&db_path).unwrap().permissions().mode() & 0o777,
                0o644
            );
        }
        assert_eq!(db.get_meta("schema_version").as_deref(), Some("1"));
        assert!(db
            .import_json_if_needed(dir.state(), dir.tmp(), now)
            .unwrap());
        assert_eq!(db.get_meta(JSON_IMPORTED_KEY).as_deref(), Some("1"));

        db.flush_checkpoint(dir.state(), dir.tmp(), now, &StoragePolicy::default(), true)
            .expect("shutdown checkpoint");
        let wal = PathBuf::from(format!("{}-wal", db_path.display()));
        let wal_len = fs::metadata(&wal).map(|m| m.len()).unwrap_or(0);
        assert_eq!(wal_len, 0, "TRUNCATE checkpoint must zero WAL");
        assert_eq!(db.load_traffic_hours().len(), 1);
        assert_eq!(db.load_traffic_days().len(), 1);
        assert_eq!(db.load_traffic_hours()[0].dd, 100);
    }

    #[test]
    fn test_import_idempotent_lossless_and_keeps_backups() {
        let dir = TempRoot::new("import");
        let now = 1_700_000_000u64;
        let today = format_local_day(now as i64);
        let hour = format_local_hour(now as i64);
        let min_ts = (now / 60) * 60;

        let appstats = json!({
            "v": 2,
            "day": today,
            "updated": now,
            "days": {
                today.clone(): {
                    "devs": {
                        "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.10", "mac": "aa:bb:cc:dd:ee:01" }
                    },
                    "hours": {
                        "09": {
                            "aa:bb:cc:dd:ee:01": {
                                "AppA": { "b": 1000, "u": 100, "d": 900, "dd": 900, "du": 100, "pd": 0, "pu": 0, "m": 1 }
                            }
                        }
                    },
                    "lasts": { "aa:bb:cc:dd:ee:01": { "AppA": now } }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        write_json(&dir.state().join("appstats.json"), &appstats);
        write_json(
            &dir.state().join("traffic_mins.json"),
            &json!({ "v": 1, "last_flush": now, "pts": [[min_ts, 100, 10, 20, 2]] }),
        );
        write_json(
            &dir.state().join("traffic_history.json"),
            &json!({
                "hours": { hour.clone(): { "dd": 100, "du": 10, "pd": 20, "pu": 2, "wrx": 5, "wtx": 3 } },
                "days": { today.clone(): { "dd": 100, "du": 10, "pd": 20, "pu": 2, "wrx": 5, "wtx": 3 } }
            }),
        );
        write_json(
            &dir.state().join("presence.json"),
            &json!({
                "events": [
                    { "ts": now - 10, "kind": "online", "mac": "aa:bb:cc:dd:ee:01", "ip": "192.168.1.10", "name": "Laptop", "vendor": "", "duration_s": 0, "inferred": false },
                    { "ts": now - 20, "kind": "offline", "mac": "aa:bb:cc:dd:ee:01", "ip": "192.168.1.10", "name": "Laptop", "vendor": "", "duration_s": 300, "inferred": false }
                ]
            }),
        );
        let db_path = dir.state().join(HISTORY_DB_FILE);
        let mut db = HistoryDb::open_writable(&db_path).unwrap();
        assert!(db
            .import_json_if_needed(dir.state(), dir.tmp(), now)
            .unwrap());
        let hours = db.load_traffic_hours();
        assert_eq!(hours.len(), 1);
        assert_eq!(db.load_traffic_days().len(), 1);
        assert_eq!(db.load_traffic_mins().len(), 1);
        assert_eq!(db.load_presence_events(None, 10).len(), 2);
        let ledger = db.load_app_ledger_range(Some(&today), Some(&today));
        assert_eq!(
            ledger.days[&today].app_rows()["AppA"].b,
            1000
        );
        // Re-running import on same session and after reopen is a no-op (no double count).
        assert!(!db
            .import_json_if_needed(dir.state(), dir.tmp(), now)
            .unwrap());
        drop(db);
        let mut db2 = HistoryDb::open_writable(&db_path).unwrap();
        assert!(!db2
            .import_json_if_needed(dir.state(), dir.tmp(), now)
            .unwrap());
        assert_eq!(db2.load_traffic_hours()[0].dd, 100);
        assert_eq!(db2.load_traffic_days()[0].dd, 100);
        assert_eq!(db2.load_traffic_mins()[0].dd, 100);
        assert_eq!(db2.load_presence_events(None, 10).len(), 2);
        assert_eq!(
            db2.load_app_ledger_range(Some(&today), Some(&today)).days[&today]
                .app_rows()["AppA"]
                .b,
            1000
        );
        // Original JSON backups are intentionally preserved.
        assert!(dir.state().join("appstats.json").exists());
        assert!(dir.state().join("traffic_history.json").exists());
        assert!(dir.state().join("presence.json").exists());
    }

    #[test]
    fn test_app_hourly_lossless_fold_and_hour_range_query() {
        let dir = TempRoot::new("fold");
        let now = 1_700_000_000u64;
        let today = format_local_day(now as i64);
        let day_old = crate::app_ledger::shift_day(&today, 100).unwrap();
        let day_recent = crate::app_ledger::shift_day(&today, 10).unwrap();
        let dev_a = "aa:bb:cc:dd:ee:01";
        let dev_b = "aa:bb:cc:dd:ee:02";
        let appstats = json!({
            "v": 2, "day": today, "updated": now,
            "days": {
                day_old.clone(): {
                    "devs": {
                        dev_a: { "ip": "192.168.1.10", "mac": dev_a },
                        dev_b: { "ip": "192.168.1.11", "mac": dev_b }
                    },
                    "hours": {
                        "09": { dev_a: { "AppA": { "b": 300, "u": 30, "d": 270, "dd": 270, "du": 30, "m": 1 } } },
                        "10": { dev_a: { "AppA": { "b": 700, "u": 70, "d": 630, "dd": 630, "du": 70, "m": 1 } },
                               dev_b: { "AppB": { "b": 200, "u": 20, "d": 180, "dd": 180, "du": 20, "m": 1 } } }
                    }
                },
                day_recent.clone(): {
                    "devs": {
                        dev_a: { "ip": "192.168.1.10", "mac": dev_a },
                        dev_b: { "ip": "192.168.1.11", "mac": dev_b }
                    },
                    "hours": {
                        "09": { dev_a: { "AppA": { "b": 100, "u": 10, "d": 90, "dd": 90, "du": 10, "m": 1 } },
                               dev_b: { "AppB": { "b": 200, "u": 20, "d": 180, "dd": 180, "du": 20, "m": 1 } } },
                        "12": { dev_a: { "AppA": { "b": 25, "u": 5, "d": 20, "dd": 20, "du": 5, "m": 1 } } },
                        "18": { dev_a: { "AppA": { "b": 50, "u": 5, "d": 45, "dd": 45, "du": 5, "m": 1 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        write_json(&dir.state().join("appstats.json"), &appstats);
        let mut db = HistoryDb::open_writable(&dir.state().join(HISTORY_DB_FILE)).unwrap();
        let policy = StoragePolicy {
            app_days: 180,
            ..StoragePolicy::default()
        };
        db.flush_checkpoint(dir.state(), dir.tmp(), now, &policy, true)
            .unwrap();

        // Day -100 is older than the lifted 90-day hourly window -> folded into app_daily.
        let hourly_old: i64 = db
            .conn
            .query_row(
                "SELECT COUNT(*) FROM app_hourly WHERE day_key = ?1",
                params![day_old],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(hourly_old, 0, "old hourly rows must be folded away");
        let daily_old_total: i64 = db
            .conn
            .query_row(
                "SELECT COALESCE(SUM(b),0) FROM app_daily WHERE day_key = ?1",
                params![day_old],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(daily_old_total, 1200);
        let ledger = db.load_app_ledger_range(Some(&day_old), Some(&day_old));
        let day = &ledger.days[&day_old];
        assert!(!day.is_hourly());
        let dev_sum: u64 = day
            .device_rows()
            .values()
            .flat_map(|m| m.values())
            .map(|r| r.b)
            .sum();
        let app_sum: u64 = day.app_rows().values().map(|r| r.b).sum();
        assert_eq!(dev_sum, 1200);
        assert_eq!(app_sum, 1200);

        // Recent day keeps hourly rows; indexed day+hour range query returns exact hours.
        let hour_range_sum: i64 = db
            .conn
            .query_row(
                "SELECT COALESCE(SUM(b),0) FROM app_hourly WHERE day_key = ?1 AND hour >= '09' AND hour <= '12'",
                params![day_recent],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(hour_range_sum, 325);
        let ledger_r = db.load_app_ledger_range(Some(&day_recent), Some(&day_recent));
        let day_r = &ledger_r.days[&day_recent];
        assert!(day_r.is_hourly());
        let mut agg: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
        day_r.aggregate_hour_range(9, 12, &mut agg);
        let sum_9_12: u64 = agg
            .values()
            .flat_map(|m| m.values())
            .map(|r| r.b)
            .sum();
        assert_eq!(sum_9_12, 325);
        let dev_sum_r: u64 = day_r
            .device_rows()
            .values()
            .flat_map(|m| m.values())
            .map(|r| r.b)
            .sum();
        let app_sum_r: u64 = day_r.app_rows().values().map(|r| r.b).sum();
        assert_eq!(dev_sum_r, app_sum_r);
        assert_eq!(dev_sum_r, 375);
    }

    #[test]
    fn test_traffic_and_presence_retention_pruning_and_range() {
        let dir = TempRoot::new("prune");
        let now = 1_700_000_000u64;
        let old_min = ((now - 2 * 86400 - 60) / 60) * 60;
        let recent_min = ((now - 60) / 60) * 60;
        write_json(
            &dir.tmp().join("zora-traffic-mins.json"),
            &json!({
                "v": 1,
                "last_flush": now,
                "pts": [
                    [old_min, 111, 11, 22, 2],
                    [recent_min, 222, 22, 44, 4]
                ]
            }),
        );
        let old_hour = format_local_hour((now - 3 * 86400 - 3600) as i64);
        let recent_hour = format_local_hour((now - 3600) as i64);
        let old_day = format_local_day((now - 4 * 86400 - 86400) as i64);
        let recent_day = format_local_day(now as i64);
        write_json(
            &dir.tmp().join("zora-traffic-hist.json"),
            &json!({
                "hours": {
                    old_hour.clone(): { "dd": 1, "du": 1, "pd": 0, "pu": 0 },
                    recent_hour.clone(): { "dd": 2, "du": 2, "pd": 0, "pu": 0 }
                },
                "days": {
                    old_day.clone(): { "dd": 1, "du": 1, "pd": 0, "pu": 0 },
                    recent_day.clone(): { "dd": 2, "du": 2, "pd": 0, "pu": 0 }
                }
            }),
        );
        write_json(
            &dir.tmp().join("zora-presence.json"),
            &json!({
                "events": [
                    { "ts": now - 2 * 86400 - 100, "kind": "online", "mac": "aa:bb:cc:dd:ee:01", "ip": "1.1.1.1", "name": "old", "vendor": "", "duration_s": 0, "inferred": false },
                    { "ts": now - 60, "kind": "online", "mac": "aa:bb:cc:dd:ee:02", "ip": "1.1.1.2", "name": "new", "vendor": "", "duration_s": 0, "inferred": false }
                ]
            }),
        );
        let policy = StoragePolicy {
            traffic_1m_days: 2,
            traffic_1h_days: 3,
            traffic_1d_days: 4,
            app_days: 5,
            presence_days: 2,
            ..StoragePolicy::default()
        };
        let mut db = HistoryDb::open_writable(&dir.state().join(HISTORY_DB_FILE)).unwrap();
        db.flush_checkpoint(dir.state(), dir.tmp(), now, &policy, true)
            .unwrap();

        let mins = db.load_traffic_mins();
        assert_eq!(mins.len(), 1);
        assert_eq!(mins[0].dd, 222);
        let hours = db.load_traffic_hours();
        assert_eq!(hours.len(), 1);
        assert_eq!(hours[0].key, recent_hour);
        let days = db.load_traffic_days();
        assert_eq!(days.len(), 1);
        assert_eq!(days[0].key, recent_day);
        let events = db.load_presence_events(None, 10);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].name, "new");
        let since = db.load_presence_events(Some(now as i64 - 3600), 10);
        assert_eq!(since.len(), 1);
        assert_eq!(since[0].name, "new");

        // storageclean-style clear targets remove matching tables.
        db.clear_target("traffic").unwrap();
        assert!(db.load_traffic_mins().is_empty());
        assert!(db.load_traffic_hours().is_empty());
        assert!(db.load_traffic_days().is_empty());
        db.clear_target("presence").unwrap();
        assert!(db.load_presence_events(None, 10).is_empty());
    }
    #[test]
    fn test_read_only_existing_db_reads_without_modifying_files() {
        let dir = TempRoot::new("ro-existing");
        let now = 1_700_000_000u64;
        let hour = format_local_hour(now as i64);
        write_json(
            &dir.state().join("traffic_history.json"),
            &json!({ "hours": { hour: { "dd": 77, "du": 7, "pd": 0, "pu": 0 } }, "days": {} }),
        );
        let path = dir.state().join(HISTORY_DB_FILE);
        {
            let mut db = HistoryDb::open_writable(&path).unwrap();
            db.flush_checkpoint(dir.state(), dir.tmp(), now, &StoragePolicy::default(), true)
                .unwrap();
        }
        let snapshot = |base: &Path| -> BTreeMap<String, Vec<u8>> {
            let mut out = BTreeMap::new();
            for suffix in ["", "-wal", "-shm"] {
                let p = PathBuf::from(format!("{}{}", base.display(), suffix));
                if p.exists() {
                    out.insert(suffix.to_string(), fs::read(&p).unwrap());
                }
            }
            out
        };
        let before = snapshot(&path);
        let ro = HistoryDb::open_read_only_existing(&path).expect("read-only open existing");
        assert_eq!(ro.load_traffic_hours().len(), 1);
        assert_eq!(ro.load_traffic_hours()[0].dd, 77);
        drop(ro);
        let after = snapshot(&path);
        assert_eq!(before, after, "read-only open/query must not mutate db/wal/shm files");
    }

    #[test]
    fn test_presence_flush_idempotent_and_fold_minutes_clamped_1440() {
        let dir = TempRoot::new("presence-fold");
        let now = 1_700_000_000u64;
        let today = format_local_day(now as i64);
        write_json(
            &dir.tmp().join("zora-presence.json"),
            &json!({
                "events": [
                    { "ts": now - 10, "kind": "online", "mac": "aa:bb:cc:dd:ee:01", "ip": "192.168.1.10", "name": "Laptop", "vendor": "", "duration_s": 0, "inferred": false },
                    { "ts": now - 20, "kind": "offline", "mac": "aa:bb:cc:dd:ee:01", "ip": "192.168.1.10", "name": "Laptop", "vendor": "", "duration_s": 60, "inferred": false }
                ]
            }),
        );
        let mut db = HistoryDb::open_writable(&dir.state().join(HISTORY_DB_FILE)).unwrap();
        let policy = StoragePolicy {
            app_days: 180,
            ..StoragePolicy::default()
        };
        db.flush_checkpoint(dir.state(), dir.tmp(), now, &policy, true)
            .unwrap();
        db.flush_checkpoint(dir.state(), dir.tmp(), now, &policy, true)
            .unwrap();
        assert_eq!(db.load_presence_events(None, 10).len(), 2);

        // Old day with two hourly rows totaling 1800 minutes must fold to daily m=1440.
        let old_day = crate::app_ledger::shift_day(&today, 100).unwrap();
        for (hour, m) in [("09", 900i64), ("10", 900i64)] {
            db.conn
                .execute(
                    "INSERT INTO app_hourly(day_key, hour, dev_key, app, b, u, d, dd, du, pd, pu, m)
                     VALUES(?1, ?2, 'aa:bb:cc:dd:ee:01', 'M', 100, 10, 90, 90, 10, 0, 0, ?3)",
                    params![old_day, hour, m],
                )
                .unwrap();
        }
        db.apply_retention(now, &policy).unwrap();
        let ledger = db.load_app_ledger_range(Some(&old_day), Some(&old_day));
        let day = &ledger.days[&old_day];
        assert!(!day.is_hourly());
        assert_eq!(day.app_rows()["M"].m, 1440);
        assert_eq!(day.app_rows()["M"].b, 200);
    }

}
