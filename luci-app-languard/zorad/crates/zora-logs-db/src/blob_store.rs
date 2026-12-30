//! Compressed daily `timeslice` blob archive stored in `logs.db`
//! (`timeslice_blobs` table) using a pluggable [`BlobCodec`] with a real gzip
//! implementation backed by `flate2` (rust backend; zero fake compression).
//!
//! Decompression is bounded with `.take(max_raw_bytes + 1)` so gzip bombs are
//! rejected before unbounded memory allocation, and single-member/trailing
//! byte integrity is verified via a `bufread` decoder cursor position.

use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use flate2::bufread::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::{params, Connection, OptionalExtension};

use crate::error::LogsError;
use crate::logs_db::{
    chmod_sqlite_files, ensure_parent_dir, maintenance_after_delete, open_read_only_connection,
    open_writable_base, prepare_writable_db, OpenLock,
};

pub const DEFAULT_MAX_RAW_BYTES: usize = 16 * 1024 * 1024;

const BLOB_SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS timeslice_blobs (
    day_key TEXT PRIMARY KEY,
    codec TEXT NOT NULL,
    raw_bytes INTEGER NOT NULL,
    blob BLOB NOT NULL,
    updated_ts INTEGER NOT NULL
);
"#;

/// Pluggable compression codec. Implementations must be deterministic and
/// never allocate more than `max_raw_bytes + 1` while decompressing.
pub trait BlobCodec: Send + Sync {
    fn name(&self) -> &'static str;
    fn compress(&self, raw: &[u8]) -> Result<Vec<u8>, LogsError>;
    fn decompress(&self, blob: &[u8], max_raw_bytes: usize) -> Result<Vec<u8>, LogsError>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct GzipCodec;

impl BlobCodec for GzipCodec {
    fn name(&self) -> &'static str {
        "gzip"
    }

    fn compress(&self, raw: &[u8]) -> Result<Vec<u8>, LogsError> {
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(raw)?;
        Ok(enc.finish()?)
    }

    fn decompress(&self, blob: &[u8], max_raw_bytes: usize) -> Result<Vec<u8>, LogsError> {
        let mut dec = GzDecoder::new(Cursor::new(blob));
        let mut out = Vec::new();
        let limit = (max_raw_bytes as u64).saturating_add(1);
        dec.by_ref()
            .take(limit)
            .read_to_end(&mut out)
            .map_err(|e| LogsError::BlobIntegrity(format!("gzip decompression failed: {e}")))?;
        if out.len() > max_raw_bytes {
            return Err(LogsError::BlobTooLarge {
                raw_bytes: out.len(),
                max_raw_bytes,
            });
        }
        let consumed = dec.get_ref().position() as usize;
        if consumed != blob.len() {
            return Err(LogsError::BlobIntegrity(format!(
                "gzip stream has trailing bytes or multiple members: consumed {consumed} of {} bytes",
                blob.len()
            )));
        }
        Ok(out)
    }
}

#[derive(Debug, Clone)]
pub struct BlobStoreConfig {
    pub path: PathBuf,
    pub max_raw_bytes: usize,
    pub cache_size: i64,
    pub read_only: bool,
    /// Explicit static-snapshot read-only open (uses SQLite `immutable=1`).
    pub immutable_snapshot: bool,
}

impl Default for BlobStoreConfig {
    fn default() -> Self {
        Self {
            path: PathBuf::from("/tmp/zora-logs.db"),
            max_raw_bytes: DEFAULT_MAX_RAW_BYTES,
            cache_size: -2000,
            read_only: false,
            immutable_snapshot: false,
        }
    }
}

impl BlobStoreConfig {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            ..Self::default()
        }
    }

    pub fn with_max_raw_bytes(mut self, max_raw_bytes: usize) -> Self {
        self.max_raw_bytes = max_raw_bytes;
        self
    }

    pub fn read_only(mut self, read_only: bool) -> Self {
        self.read_only = read_only;
        self
    }

    pub fn immutable_snapshot(mut self, enabled: bool) -> Self {
        self.immutable_snapshot = enabled;
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlobMeta {
    pub day_key: String,
    pub codec: String,
    pub raw_bytes: usize,
    pub compressed_bytes: usize,
    pub updated_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PutBlobResult {
    pub day_key: String,
    pub codec: String,
    pub raw_bytes: usize,
    pub compressed_bytes: usize,
    pub updated_ts: i64,
}

pub struct BlobStore {
    conn: Connection,
    path: PathBuf,
    read_only: bool,
    max_raw_bytes: usize,
    codec: Arc<dyn BlobCodec>,
    quarantined: Option<PathBuf>,
}

impl BlobStore {
    pub fn open(path: impl Into<PathBuf>) -> Result<Self, LogsError> {
        Self::open_with_config(BlobStoreConfig::new(path))
    }

    pub fn open_with_config(config: BlobStoreConfig) -> Result<Self, LogsError> {
        let codec: Arc<dyn BlobCodec> = Arc::new(GzipCodec);
        if config.read_only {
            if !config.path.is_file() {
                return Err(LogsError::NotFound(format!(
                    "logs database not found: {}",
                    config.path.display()
                )));
            }
            let conn = open_read_only_connection(
                &config.path,
                config.cache_size,
                config.immutable_snapshot,
            )?;
            return Ok(Self {
                conn,
                path: config.path,
                read_only: true,
                max_raw_bytes: config.max_raw_bytes,
                codec,
                quarantined: None,
            });
        }
        ensure_parent_dir(&config.path)?;
        let _open_lock = OpenLock::acquire(&config.path)?;
        let quarantined = prepare_writable_db(&config.path)?;
        let conn: Connection = open_writable_base(&config.path, config.cache_size)?;
        conn.execute_batch(BLOB_SCHEMA_SQL)?;
        chmod_sqlite_files(&config.path)?;
        Ok(Self {
            conn,
            path: config.path,
            read_only: false,
            max_raw_bytes: config.max_raw_bytes,
            codec,
            quarantined,
        })
    }

    pub fn open_read_only(path: impl Into<PathBuf>) -> Result<Self, LogsError> {
        Self::open_with_config(BlobStoreConfig::new(path).read_only(true))
    }

    pub fn open_read_only_snapshot(path: impl Into<PathBuf>) -> Result<Self, LogsError> {
        Self::open_with_config(
            BlobStoreConfig::new(path)
                .read_only(true)
                .immutable_snapshot(true),
        )
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    pub fn max_raw_bytes(&self) -> usize {
        self.max_raw_bytes
    }

    pub fn quarantined_backup(&self) -> Option<&Path> {
        self.quarantined.as_deref()
    }

    fn ensure_writable(&self) -> Result<(), LogsError> {
        if self.read_only {
            Err(LogsError::ReadOnly)
        } else {
            Ok(())
        }
    }

    /// Put (or replace) a compressed daily payload.
    pub fn put(
        &mut self,
        day_key: &str,
        raw: &[u8],
        updated_ts: i64,
    ) -> Result<PutBlobResult, LogsError> {
        self.ensure_writable()?;
        validate_day_key(day_key)?;
        if raw.len() > self.max_raw_bytes {
            return Err(LogsError::BlobTooLarge {
                raw_bytes: raw.len(),
                max_raw_bytes: self.max_raw_bytes,
            });
        }
        let blob = self.codec.compress(raw)?;
        let compressed_bytes = blob.len();
        let raw_len = raw.len() as i64;
        self.conn.execute(
            "INSERT INTO timeslice_blobs(day_key, codec, raw_bytes, blob, updated_ts)
             VALUES(?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(day_key) DO UPDATE SET
               codec=excluded.codec,
               raw_bytes=excluded.raw_bytes,
               blob=excluded.blob,
               updated_ts=excluded.updated_ts",
            params![day_key, self.codec.name(), raw_len, blob, updated_ts],
        )?;
        chmod_sqlite_files(&self.path)?;
        Ok(PutBlobResult {
            day_key: day_key.to_string(),
            codec: self.codec.name().to_string(),
            raw_bytes: raw.len(),
            compressed_bytes,
            updated_ts,
        })
    }

    /// Get and decompress one daily payload, enforcing the raw-size cap in both
    /// stored metadata and the bounded gzip reader (decompression-bomb safe).
    pub fn get(&self, day_key: &str) -> Result<Option<Vec<u8>>, LogsError> {
        validate_day_key(day_key)?;
        let row: Option<(String, i64, Vec<u8>)> = self
            .conn
            .query_row(
                "SELECT codec, raw_bytes, blob FROM timeslice_blobs WHERE day_key = ?1",
                params![day_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((codec_name, raw_bytes, blob)) = row else {
            return Ok(None);
        };
        let raw_len = usize::try_from(raw_bytes).map_err(|_| LogsError::BlobTooLarge {
            raw_bytes: raw_bytes.max(0) as usize,
            max_raw_bytes: self.max_raw_bytes,
        })?;
        if raw_bytes < 0 || raw_len > self.max_raw_bytes {
            return Err(LogsError::BlobTooLarge {
                raw_bytes: raw_len,
                max_raw_bytes: self.max_raw_bytes,
            });
        }
        let codec = if codec_name == self.codec.name() {
            Arc::clone(&self.codec)
        } else if codec_name == "gzip" {
            Arc::new(GzipCodec)
        } else {
            return Err(LogsError::UnsupportedCodec(codec_name));
        };
        // Pass the stored raw_bytes bound (already validated <= max_raw_bytes)
        // so over-expanding streams fail before allocating beyond it.
        let out = codec.decompress(&blob, raw_len)?;
        if out.len() != raw_len {
            return Err(LogsError::BlobIntegrity(format!(
                "stored raw_bytes {raw_bytes} does not match decompressed length {}",
                out.len()
            )));
        }
        Ok(Some(out))
    }

    /// List all daily blobs ordered by `day_key` ascending (metadata only).
    pub fn list(&self) -> Result<Vec<BlobMeta>, LogsError> {
        let mut stmt = self.conn.prepare(
            "SELECT day_key, codec, raw_bytes, length(blob), updated_ts
             FROM timeslice_blobs ORDER BY day_key ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(BlobMeta {
                day_key: r.get(0)?,
                codec: r.get(1)?,
                raw_bytes: r.get::<_, i64>(2)?.max(0) as usize,
                compressed_bytes: r.get::<_, i64>(3)?.max(0) as usize,
                updated_ts: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Delete blobs strictly older than `cutoff_day` (`day_key < cutoff_day`).
    /// Maintenance runs only when rows were actually deleted.
    pub fn prune_before(&mut self, cutoff_day: &str) -> Result<usize, LogsError> {
        self.ensure_writable()?;
        validate_day_key(cutoff_day)?;
        let deleted = self.conn.execute(
            "DELETE FROM timeslice_blobs WHERE day_key < ?1",
            params![cutoff_day],
        )?;
        if deleted > 0 {
            maintenance_after_delete(&self.conn)?;
        }
        chmod_sqlite_files(&self.path)?;
        Ok(deleted)
    }

    pub fn delete(&mut self, day_key: &str) -> Result<bool, LogsError> {
        self.ensure_writable()?;
        validate_day_key(day_key)?;
        let deleted = self.conn.execute(
            "DELETE FROM timeslice_blobs WHERE day_key = ?1",
            params![day_key],
        )?;
        if deleted > 0 {
            maintenance_after_delete(&self.conn)?;
        }
        chmod_sqlite_files(&self.path)?;
        Ok(deleted > 0)
    }

    pub fn count(&self) -> Result<usize, LogsError> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM timeslice_blobs", [], |r| {
                r.get::<_, i64>(0)
            })?
            .max(0) as usize)
    }

    pub fn quick_check_ok(&self) -> Result<bool, LogsError> {
        let v: String = self
            .conn
            .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        Ok(v.eq_ignore_ascii_case("ok"))
    }
}

fn validate_day_key(day_key: &str) -> Result<(), LogsError> {
    let bytes = day_key.as_bytes();
    let shape_ok = bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[..4].iter().all(u8::is_ascii_digit)
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[8..].iter().all(u8::is_ascii_digit);
    if !shape_ok {
        return Err(LogsError::invalid(format!(
            "invalid timeslice day_key '{day_key}' (expected YYYY-MM-DD)"
        )));
    }
    let year = day_key[0..4].parse::<u32>().unwrap_or(0);
    let month = day_key[5..7].parse::<u32>().unwrap_or(0);
    let day = day_key[8..10].parse::<u32>().unwrap_or(0);
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return Err(LogsError::invalid(format!(
            "invalid timeslice day_key '{day_key}' (not a calendar date)"
        )));
    }
    Ok(())
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}
