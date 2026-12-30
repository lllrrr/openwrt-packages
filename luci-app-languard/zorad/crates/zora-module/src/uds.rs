//! L2 Unix Domain Socket wire protocol (length-prefixed JSON frames) and peer
//! credential verification helpers.
//!
//! Frame format: 4-byte big-endian payload length followed by UTF-8 JSON.
//! Maximum frame size is bounded to 1 MiB to prevent memory abuse.

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{ErrorCode, ModuleError};
use crate::manifest::ModuleKind;

pub const L2_PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WireRequest {
    Hello {
        /// Protocol version is mandatory on the wire (no implicit default).
        protocol: u32,
    },
    Status,
    Read {
        action: String,
        #[serde(default)]
        params: Value,
    },
    Write {
        action: String,
        #[serde(default)]
        params: Value,
    },
    Stop,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WireResponse {
    Hello {
        protocol: u32,
        id: String,
        version: String,
        kind: ModuleKind,
        read_actions: Vec<String>,
        write_actions: Vec<String>,
    },
    Status {
        status: String,
        #[serde(default)]
        details: Value,
    },
    Read {
        data: Value,
    },
    Write {
        data: Value,
    },
    Stop {
        ok: bool,
    },
    Error {
        code: String,
        message: String,
    },
}

impl WireResponse {
    pub fn from_error(err: &ModuleError) -> Self {
        Self::Error {
            code: err.code.as_str().to_string(),
            message: err.message.clone(),
        }
    }

    pub fn error_code(&self) -> Option<ErrorCode> {
        match self {
            Self::Error { code, .. } => Some(match code.as_str() {
                "EACCES" => ErrorCode::Eacces,
                "EINVAL" => ErrorCode::Einval,
                "ENOENT" => ErrorCode::Enoent,
                "EEXIST" => ErrorCode::Eexist,
                "ENOTDIR" => ErrorCode::Enotdir,
                "ENOSYS" => ErrorCode::Enosys,
                "ETIMEDOUT" => ErrorCode::Etimedout,
                "ECONNREFUSED" => ErrorCode::Econnrefused,
                "EPERM" => ErrorCode::Eperm,
                "ESIGNATURE" => ErrorCode::Esignature,
                "ECRASHED" => ErrorCode::Ecrashed,
                _ => ErrorCode::Eio,
            }),
            _ => None,
        }
    }
}

pub fn encode_frame<T: Serialize>(message: &T) -> Result<Vec<u8>, ModuleError> {
    let payload = serde_json::to_vec(message)
        .map_err(|e| ModuleError::einval(format!("frame JSON encode failed: {e}")))?;
    if payload.len() > MAX_FRAME_BYTES {
        return Err(ModuleError::einval(format!(
            "frame exceeds maximum size of {MAX_FRAME_BYTES} bytes"
        )));
    }
    let mut out = Vec::with_capacity(4 + payload.len());
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&payload);
    Ok(out)
}

pub fn decode_frame<T: DeserializeOwned>(payload: &[u8]) -> Result<T, ModuleError> {
    if payload.len() > MAX_FRAME_BYTES {
        return Err(ModuleError::einval("frame too large"));
    }
    serde_json::from_slice(payload)
        .map_err(|e| ModuleError::einval(format!("frame JSON decode failed: {e}")))
}

pub fn write_frame<W: Write, T: Serialize>(writer: &mut W, message: &T) -> Result<(), ModuleError> {
    let frame = encode_frame(message)?;
    writer
        .write_all(&frame)
        .map_err(|e| ModuleError::from_io("write frame", e))?;
    writer
        .flush()
        .map_err(|e| ModuleError::from_io("flush frame", e))
}

/// Read one frame, returning `Ok(None)` on clean EOF before any header byte.
pub fn read_frame_opt<R: Read, T: DeserializeOwned>(
    reader: &mut R,
) -> Result<Option<T>, ModuleError> {
    let mut len_buf = [0u8; 4];
    let mut filled = 0usize;
    while filled < len_buf.len() {
        match reader.read(&mut len_buf[filled..]) {
            Ok(0) => {
                if filled == 0 {
                    return Ok(None);
                }
                return Err(ModuleError::from_io(
                    "read frame length",
                    std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        "truncated frame length header",
                    ),
                ));
            }
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(ModuleError::from_io("read frame length", e)),
        }
    }
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 {
        return Err(ModuleError::einval("zero-length frame is invalid"));
    }
    if len > MAX_FRAME_BYTES {
        return Err(ModuleError::einval(format!(
            "incoming frame exceeds maximum size of {MAX_FRAME_BYTES} bytes"
        )));
    }
    let mut payload = vec![0u8; len];
    reader
        .read_exact(&mut payload)
        .map_err(|e| ModuleError::from_io("read frame payload", e))?;
    decode_frame(&payload).map(Some)
}

pub fn read_frame<R: Read, T: DeserializeOwned>(reader: &mut R) -> Result<T, ModuleError> {
    read_frame_opt(reader)?.ok_or_else(|| {
        ModuleError::from_io(
            "read frame",
            std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "clean EOF before frame"),
        )
    })
}

/// Send one request and read one response on a connected L2 socket.
pub fn exchange(
    stream: &mut UnixStream,
    request: &WireRequest,
) -> Result<WireResponse, ModuleError> {
    write_frame(stream, request)?;
    read_frame(stream)
}

/// Enforce a millisecond timeout on both read and write socket operations.
pub fn set_socket_timeouts(stream: &UnixStream, timeout_ms: u64) -> Result<(), ModuleError> {
    if timeout_ms == 0 {
        return Err(ModuleError::einval("socket timeout must be > 0 ms"));
    }
    let dur = Some(Duration::from_millis(timeout_ms));
    stream
        .set_read_timeout(dur)
        .map_err(|e| ModuleError::from_io("set socket read timeout", e))?;
    stream
        .set_write_timeout(dur)
        .map_err(|e| ModuleError::from_io("set socket write timeout", e))?;
    Ok(())
}

/// Apply `manifest.limits.rpc_timeout_ms` to a connected L2 socket.
pub fn configure_stream_timeouts(
    stream: &UnixStream,
    manifest: &crate::manifest::ModuleManifest,
) -> Result<(), ModuleError> {
    set_socket_timeouts(stream, manifest.limits.rpc_timeout_ms)
}

/// Exchange one request while enforcing an explicit millisecond RPC timeout.
pub fn exchange_with_timeout(
    stream: &mut UnixStream,
    request: &WireRequest,
    timeout_ms: u64,
) -> Result<WireResponse, ModuleError> {
    set_socket_timeouts(stream, timeout_ms)?;
    exchange(stream, request)
}

/// Exchange one request while enforcing `manifest.limits.rpc_timeout_ms`.
pub fn exchange_with_manifest_timeout(
    stream: &mut UnixStream,
    request: &WireRequest,
    manifest: &crate::manifest::ModuleManifest,
) -> Result<WireResponse, ModuleError> {
    exchange_with_timeout(stream, request, manifest.limits.rpc_timeout_ms)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerCredentials {
    pub uid: u32,
    pub gid: u32,
    pub pid: i32,
}

pub const fn peer_credentials_supported() -> bool {
    cfg!(target_os = "linux")
}

#[cfg(target_os = "linux")]
pub fn peer_credentials(stream: &UnixStream) -> Result<PeerCredentials, ModuleError> {
    use std::mem::size_of;
    use std::os::unix::io::AsRawFd;

    let fd = stream.as_raw_fd();
    // Sentinel-initialize so a short/partial getsockopt cannot return zeroed
    // credentials silently.
    let mut cred = libc::ucred {
        pid: -1,
        uid: u32::MAX,
        gid: u32::MAX,
    };
    let expected_len = size_of::<libc::ucred>();
    let mut len = expected_len as libc::socklen_t;
    let rc = unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut _ as *mut libc::c_void,
            &mut len,
        )
    };
    if rc != 0 {
        return Err(ModuleError::from_io(
            "SO_PEERCRED getsockopt",
            std::io::Error::last_os_error(),
        ));
    }
    if len as usize != expected_len {
        return Err(ModuleError::eio(format!(
            "SO_PEERCRED returned unexpected length {} (expected {expected_len})",
            len
        )));
    }
    if cred.uid == u32::MAX && cred.gid == u32::MAX && cred.pid == -1 {
        return Err(ModuleError::eio(
            "SO_PEERCRED did not populate peer credentials",
        ));
    }
    Ok(PeerCredentials {
        uid: cred.uid,
        gid: cred.gid,
        pid: cred.pid,
    })
}

/// Portable stub for non-Linux platforms (macOS tests): SO_PEERCRED is Linux-only
/// and is reported as `ENOSYS` instead of fabricating credentials.
#[cfg(not(target_os = "linux"))]
pub fn peer_credentials(_stream: &UnixStream) -> Result<PeerCredentials, ModuleError> {
    Err(ModuleError::enosys(
        "SO_PEERCRED verification is only available on Linux; no credentials were fabricated",
    ))
}

/// Verify the connecting peer against optional expected uid/gid constraints.
pub fn verify_peer_credentials(
    stream: &UnixStream,
    expected_uid: Option<u32>,
    expected_gid: Option<u32>,
) -> Result<PeerCredentials, ModuleError> {
    let cred = peer_credentials(stream)?;
    if let Some(uid) = expected_uid {
        if cred.uid != uid {
            return Err(ModuleError::eacces(format!(
                "peer uid {} does not match required uid {uid}",
                cred.uid
            )));
        }
    }
    if let Some(gid) = expected_gid {
        if cred.gid != gid {
            return Err(ModuleError::eacces(format!(
                "peer gid {} does not match required gid {gid}",
                cred.gid
            )));
        }
    }
    Ok(cred)
}
