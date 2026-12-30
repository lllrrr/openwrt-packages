//! Typed errors for `logs.db` and the compressed timeslice blob store.

use std::fmt;

#[derive(Debug)]
pub enum LogsError {
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
    InvalidInput(String),
    ReadOnly,
    NotFound(String),
    Corrupt(String),
    Checkpoint(String),
    BlobTooLarge {
        raw_bytes: usize,
        max_raw_bytes: usize,
    },
    UnsupportedCodec(String),
    BlobIntegrity(String),
}

impl LogsError {
    pub fn invalid(msg: impl Into<String>) -> Self {
        Self::InvalidInput(msg.into())
    }

    pub fn is_read_only(&self) -> bool {
        matches!(self, Self::ReadOnly)
    }

    pub fn is_blob_too_large(&self) -> bool {
        matches!(self, Self::BlobTooLarge { .. })
    }

    pub fn is_corrupt(&self) -> bool {
        matches!(self, Self::Corrupt(_))
    }
}

impl fmt::Display for LogsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sqlite(e) => write!(f, "sqlite error: {e}"),
            Self::Io(e) => write!(f, "io error: {e}"),
            Self::InvalidInput(msg) => write!(f, "invalid input: {msg}"),
            Self::ReadOnly => write!(f, "database opened read-only"),
            Self::NotFound(msg) => write!(f, "not found: {msg}"),
            Self::Corrupt(msg) => write!(f, "corrupt logs database: {msg}"),
            Self::Checkpoint(msg) => write!(f, "wal checkpoint failed: {msg}"),
            Self::BlobTooLarge {
                raw_bytes,
                max_raw_bytes,
            } => write!(
                f,
                "blob raw size {raw_bytes} exceeds maximum allowed {max_raw_bytes} bytes"
            ),
            Self::UnsupportedCodec(codec) => write!(f, "unsupported blob codec '{codec}'"),
            Self::BlobIntegrity(msg) => write!(f, "blob integrity error: {msg}"),
        }
    }
}

impl std::error::Error for LogsError {}

impl From<rusqlite::Error> for LogsError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Sqlite(e)
    }
}

impl From<std::io::Error> for LogsError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
