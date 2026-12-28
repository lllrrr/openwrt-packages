//! Pure-Rust OpenWrt `ubus` and `libubox` `blobmsg` wire protocol implementation.
//!
//! Implements binary framing (`ubus_msghdr` + `blob_attr`), extended `blobmsg`
//! JSON encoding/decoding, `UBUS_ATTR_SIGNATURE` registration with automatic
//! `ubus_rpc_session` injection, an async reconnecting [`UbusServer`], and a
//! short-lived per-call [`UbusClient`].

pub mod blob;
pub mod client;
pub mod server;
pub mod wire;

pub use blob::{
    pad4, BlobMsgType, BLOB_ATTR_EXTENDED, BLOB_ATTR_ID_MASK, BLOB_ATTR_LEN_MASK,
};
pub use client::UbusClient;
pub use server::{MethodSpec, UbusHandler, UbusInvokeError, UbusServer};
pub use wire::{
    status_name, UbusFrame, UbusMsgHdr, DEFAULT_UBUS_SOCK, UBUS_ATTR_ACTIVE, UBUS_ATTR_DATA,
    UBUS_ATTR_GROUP, UBUS_ATTR_METHOD, UBUS_ATTR_NO_REPLY, UBUS_ATTR_OBJID, UBUS_ATTR_OBJPATH,
    UBUS_ATTR_OBJTYPE, UBUS_ATTR_SIGNATURE, UBUS_ATTR_STATUS, UBUS_ATTR_SUBSCRIBERS,
    UBUS_ATTR_TARGET, UBUS_ATTR_UNSPEC, UBUS_ATTR_USER, UBUS_MAX_MSGLEN, UBUS_MSGHDR_LEN,
    UBUS_MSG_ADD_OBJECT, UBUS_MSG_DATA, UBUS_MSG_HELLO, UBUS_MSG_INVOKE, UBUS_MSG_LOOKUP,
    UBUS_MSG_MONITOR, UBUS_MSG_NOTIFY, UBUS_MSG_PING, UBUS_MSG_REMOVE_OBJECT, UBUS_MSG_STATUS,
    UBUS_MSG_SUBSCRIBE, UBUS_MSG_UNSUBSCRIBE, UBUS_PROTO_VERSION, UBUS_STATUS_CONNECTION_FAILED,
    UBUS_STATUS_INVALID_ARGUMENT, UBUS_STATUS_INVALID_COMMAND, UBUS_STATUS_METHOD_NOT_FOUND,
    UBUS_STATUS_NOT_FOUND, UBUS_STATUS_NOT_SUPPORTED, UBUS_STATUS_NO_DATA, UBUS_STATUS_OK,
    UBUS_STATUS_PERMISSION_DENIED, UBUS_STATUS_TIMEOUT, UBUS_STATUS_UNKNOWN_ERROR,
};

/// Errors returned by `zora-ubus` encoding, decoding, client, and server operations.
#[derive(Debug, thiserror::Error)]
pub enum UbusError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("ubus operation timed out")]
    Timeout,

    #[error("ubus message length {len} exceeds UBUS_MAX_MSGLEN ({max})")]
    MessageTooLarge { len: usize, max: usize },

    #[error("invalid ubus frame: {0}")]
    InvalidFrame(String),

    #[error("invalid blob/blobmsg payload: {0}")]
    InvalidBlob(String),

    #[error("ubus protocol error: {0}")]
    Protocol(String),

    #[error("ubus object not found: {0}")]
    ObjectNotFound(String),

    #[error("ubus call failed with status {status} ({message})")]
    Status { status: u32, message: String },
}
