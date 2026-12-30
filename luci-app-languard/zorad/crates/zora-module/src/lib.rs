//! Zora v4 standalone module SDK (`zora-module`).
//!
//! This crate intentionally does not depend on `zora-core`, `zora-ubus` or the
//! daemon workspace so module authors and the host can share a small, audited
//! contract:
//!
//! - [`manifest`]: strict manifest schema + validation
//! - [`broker`]: fixed broker ACL/route helpers (`module_read` never invokes writes)
//! - [`module`]: L1 in-process lifecycle trait
//! - [`uds`]: L2 Unix Domain Socket length-prefixed JSON protocol + peer creds
//! - [`path_confinement`]: `openat2` / `openat`-walk confined file access
//! - [`installer`]: atomic package install, `.prev` rollback, SHA-256 verification
//! - [`supervisor`]: exponential respawn backoff + circuit breaker
//! - [`verifier`]: pluggable signature verifier + real Ed25519 implementation

pub mod broker;
pub mod catalog;
pub mod error;
pub mod installer;
pub mod manifest;
pub mod module;
pub mod path_confinement;
pub mod supervisor;
pub mod uds;
pub mod verifier;

pub use broker::{
    authorize, authorize_admin, authorize_read, authorize_write, http_module_action_path,
    BrokerAccess, BROKER_UBUS_METHODS,
};
pub use catalog::{
    compare_semver, is_safe_https_url, is_zorad_compatible, validate_catalog,
    CatalogArchArtifact, CatalogIndex, CatalogModule, CatalogVersion, CATALOG_SCHEMA_VERSION,
    MAX_ARCHIVE_BYTES, MAX_CATALOG_BYTES, MAX_MODULE_VERSIONS, MAX_UNPACKED_BYTES,
    SUPPORTED_ARCHES,
};
pub use error::{ErrorCode, ModuleError};
pub use installer::{
    package_sha256, InstallReport, PackageInstaller, PACKAGE_MAX_DEPTH, PACKAGE_MAX_FILES,
    PACKAGE_MAX_FILE_BYTES, PACKAGE_MAX_TOTAL_BYTES,
};
pub use manifest::{
    is_safe_action, is_safe_relative_path, is_safe_version, is_valid_module_id, validate_manifest,
    ModuleKind, ModuleLimits, ModuleManifest, ModuleScope,
};
pub use module::{ModuleContext, ZoraModule};
pub use path_confinement::{ensure_confined_dir, ConfinedDir};
pub use supervisor::{MonotonicClock, Supervisor, SupervisorDecision, SupervisorPolicy};
pub use uds::{
    configure_stream_timeouts, decode_frame, encode_frame, exchange, exchange_with_manifest_timeout,
    exchange_with_timeout, peer_credentials, peer_credentials_supported, read_frame,
    read_frame_opt, set_socket_timeouts, verify_peer_credentials, write_frame, PeerCredentials,
    WireRequest, WireResponse, L2_PROTOCOL_VERSION, MAX_FRAME_BYTES,
};
pub use verifier::{hex_decode, hex_encode, sha256_hex, Ed25519Verifier, Verifier};
