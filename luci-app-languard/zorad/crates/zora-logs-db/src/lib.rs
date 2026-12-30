//! Dedicated high-churn `logs.db` (SQLite WAL) and compressed `timeslice` blob
//! store for Zora v4.
//!
//! High-churn logs (`dns_log`, `flow_log`, `evlog`, compressed daily timeslice
//! blobs) live here, completely isolated from the long-term 1-year
//! `history.db` WAL/B-tree so ring churn cannot amplify history WAL growth.

pub mod blob_store;
pub mod error;
pub mod logs_db;

pub use blob_store::{
    BlobCodec, BlobMeta, BlobStore, BlobStoreConfig, GzipCodec, PutBlobResult,
    DEFAULT_MAX_RAW_BYTES,
};
pub use error::LogsError;
pub use logs_db::{
    default_cache_size_for_tier, default_logs_db_path, logs_db_path_for_tier, DnsLogRow, DnsQuery,
    EvlogQuery, EvlogRow, FlowLogRow, FlowQuery, LogsDb, LogsDbConfig, LogsTier, PruneStats,
    CACHE_SIZE_ARCHIVE, CACHE_SIZE_BALANCED, CACHE_SIZE_TINY, DEFAULT_MAX_DNS_ROWS,
    DEFAULT_MAX_EVLOG_ROWS, DEFAULT_MAX_FLOW_ROWS, DEFAULT_QUERY_LIMIT, DEFAULT_TTL_SECS,
    MAX_QUERY_LIMIT,
};
