//! Async reconnecting `ubus` object server (`UbusServer`).

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio::net::unix::OwnedWriteHalf;
use tokio::net::UnixStream;
use tokio::sync::{watch, Mutex};
use tracing::{debug, info, warn};

use crate::blob::{decode_blobmsg_table, BlobMsgType};
use crate::wire::{
    build_add_object, build_data_reply, build_status, read_frame, status_name, write_frame,
    UBUS_ATTR_DATA, UBUS_ATTR_METHOD, UBUS_ATTR_NO_REPLY, UBUS_ATTR_OBJID, UBUS_ATTR_STATUS,
    UBUS_MSG_DATA, UBUS_MSG_HELLO, UBUS_MSG_INVOKE, UBUS_MSG_PING, UBUS_MSG_STATUS,
    UBUS_STATUS_INVALID_ARGUMENT, UBUS_STATUS_METHOD_NOT_FOUND, UBUS_STATUS_OK,
    UBUS_STATUS_UNKNOWN_ERROR,
};
use crate::UbusError;

const INITIAL_BACKOFF: Duration = Duration::from_millis(500);
const MAX_BACKOFF: Duration = Duration::from_secs(5);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);

/// Method signature registered in `UBUS_ATTR_SIGNATURE`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MethodSpec {
    pub name: String,
    pub params: Vec<(String, BlobMsgType)>,
}

impl MethodSpec {
    pub fn new(name: impl Into<String>, params: Vec<(String, BlobMsgType)>) -> Self {
        Self {
            name: name.into(),
            params,
        }
    }
}

/// Application-level error returned by a [`UbusHandler::invoke`] implementation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UbusInvokeError {
    pub status: u32,
    pub message: String,
}

impl UbusInvokeError {
    pub fn new(status: u32, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new(UBUS_STATUS_INVALID_ARGUMENT, message)
    }

    pub fn method_not_found(method: &str) -> Self {
        Self::new(
            UBUS_STATUS_METHOD_NOT_FOUND,
            format!("method not found: {method}"),
        )
    }

    pub fn unknown(message: impl Into<String>) -> Self {
        Self::new(UBUS_STATUS_UNKNOWN_ERROR, message)
    }
}

impl fmt::Display for UbusInvokeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "ubus invoke error (status {} {}): {}",
            self.status,
            status_name(self.status),
            self.message
        )
    }
}

impl std::error::Error for UbusInvokeError {}

/// Async handler invoked for each incoming `UBUS_MSG_INVOKE` on a registered object.
#[async_trait::async_trait]
pub trait UbusHandler: Send + Sync {
    async fn invoke(&self, method: &str, params: Value) -> Result<Value, UbusInvokeError>;
}

/// Reconnecting pure-Rust `ubus` object server.
pub struct UbusServer;

impl UbusServer {
    /// Connect to `sock_path`, register `object_name` with `methods`, and dispatch
    /// incoming `UBUS_MSG_INVOKE` calls to `handler` until `shutdown` signals `true`.
    ///
    /// Automatically reconnects with exponential backoff (0.5s -> 5s) if `ubusd`
    /// restarts or drops the Unix stream.
    pub async fn serve(
        sock_path: String,
        object_name: String,
        methods: Vec<MethodSpec>,
        handler: Arc<dyn UbusHandler>,
        mut shutdown: watch::Receiver<bool>,
    ) -> Result<(), UbusError> {
        let mut backoff = INITIAL_BACKOFF;

        loop {
            if *shutdown.borrow() {
                return Ok(());
            }

            let session_res = run_session(
                &sock_path,
                &object_name,
                &methods,
                Arc::clone(&handler),
                &mut shutdown,
                &mut backoff,
            )
            .await;

            if *shutdown.borrow() {
                return Ok(());
            }

            match session_res {
                Ok(()) => return Ok(()),
                Err(e) => {
                    warn!(
                        sock = %sock_path,
                        object = %object_name,
                        error = %e,
                        retry_ms = backoff.as_millis() as u64,
                        "ubus server session ended; reconnecting after backoff"
                    );
                }
            }

            tokio::select! {
                _ = tokio::time::sleep(backoff) => {}
                res = shutdown.changed() => {
                    if res.is_err() || *shutdown.borrow() {
                        return Ok(());
                    }
                }
            }
            backoff = (backoff * 2).min(MAX_BACKOFF);
        }
    }
}

async fn run_session(
    sock_path: &str,
    object_name: &str,
    methods: &[MethodSpec],
    handler: Arc<dyn UbusHandler>,
    shutdown: &mut watch::Receiver<bool>,
    backoff: &mut Duration,
) -> Result<(), UbusError> {
    let mut stream = tokio::select! {
        res = UnixStream::connect(sock_path) => res?,
        res = shutdown.changed() => {
            if res.is_err() || *shutdown.borrow() {
                return Ok(());
            }
            return Err(UbusError::Protocol("shutdown watch changed during connect".into()));
        }
    };

    // 1. Handshake (HELLO -> ADD_OBJECT -> DATA + STATUS), cancellable via shutdown.
    let (local_peer, obj_id) = tokio::select! {
        res = tokio::time::timeout(HANDSHAKE_TIMEOUT, handshake(&mut stream, object_name, methods)) => {
            res.map_err(|_| UbusError::Timeout)??
        }
        res = shutdown.changed() => {
            if res.is_err() || *shutdown.borrow() {
                return Ok(());
            }
            return Err(UbusError::Protocol("shutdown watch changed during handshake".into()));
        }
    };

    // Handshake succeeded: reset reconnect backoff.
    *backoff = INITIAL_BACKOFF;
    info!(
        object = %object_name,
        obj_id = format_args!("{obj_id:#010x}"),
        peer = format_args!("{local_peer:#010x}"),
        methods = methods.len(),
        "registered ubus object"
    );

    let (mut reader, writer) = stream.into_split();
    let writer = Arc::new(Mutex::new(writer));

    loop {
        let frame = tokio::select! {
            res = shutdown.changed() => {
                if res.is_err() || *shutdown.borrow() {
                    return Ok(());
                }
                continue;
            }
            res = read_frame(&mut reader) => res?,
        };

        match frame.hdr.msg_type {
            UBUS_MSG_PING => {
                let pong = build_status(frame.hdr.seq, frame.hdr.peer, UBUS_STATUS_OK, None)?;
                let writer = Arc::clone(&writer);
                tokio::spawn(async move {
                    if let Err(e) = write_single_locked(&writer, &pong).await {
                        debug!(error = %e, "failed to send UBUS_MSG_PING reply");
                    }
                });
            }
            UBUS_MSG_INVOKE => {
                let req_seq = frame.hdr.seq;
                let req_peer = frame.hdr.peer;
                let attrs = match frame.attrs() {
                    Ok(a) => a,
                    Err(e) => {
                        warn!(error = %e, seq = req_seq, "malformed UBUS_MSG_INVOKE attrs");
                        let err_frame = build_status(
                            req_seq,
                            req_peer,
                            UBUS_STATUS_INVALID_ARGUMENT,
                            Some(obj_id),
                        )?;
                        write_single_locked(&writer, &err_frame).await?;
                        continue;
                    }
                };

                let mut req_obj_id = obj_id;
                let mut method_name: Option<String> = None;
                let mut raw_data: Option<&[u8]> = None;
                let mut no_reply = false;

                for attr in attrs {
                    match attr.id {
                        UBUS_ATTR_OBJID => {
                            if let Ok(id) = attr.as_u32() {
                                req_obj_id = id;
                            }
                        }
                        UBUS_ATTR_METHOD => {
                            if let Ok(s) = attr.as_str() {
                                method_name = Some(s.to_owned());
                            }
                        }
                        UBUS_ATTR_DATA => {
                            raw_data = Some(attr.payload);
                        }
                        UBUS_ATTR_NO_REPLY => {
                            no_reply = attr.as_u8().map(|v| v != 0).unwrap_or(true);
                        }
                        _ => {}
                    }
                }

                let method = match method_name {
                    Some(m) => m,
                    None => {
                        if !no_reply {
                            let err_frame = build_status(
                                req_seq,
                                req_peer,
                                UBUS_STATUS_INVALID_ARGUMENT,
                                Some(req_obj_id),
                            )?;
                            write_single_locked(&writer, &err_frame).await?;
                        }
                        continue;
                    }
                };

                let params = match raw_data {
                    Some(bytes) if !bytes.is_empty() => match decode_blobmsg_table(bytes) {
                        Ok(v) => v,
                        Err(e) => {
                            warn!(error = %e, method = %method, "failed to decode UBUS_ATTR_DATA");
                            if !no_reply {
                                let err_frame = build_status(
                                    req_seq,
                                    req_peer,
                                    UBUS_STATUS_INVALID_ARGUMENT,
                                    Some(req_obj_id),
                                )?;
                                write_single_locked(&writer, &err_frame).await?;
                            }
                            continue;
                        }
                    },
                    _ => Value::Object(serde_json::Map::new()),
                };

                let handler = Arc::clone(&handler);
                let writer = Arc::clone(&writer);
                tokio::spawn(async move {
                    handle_invoke(
                        handler, writer, req_seq, req_peer, req_obj_id, method, params, no_reply,
                    )
                    .await;
                });
            }
            other => {
                debug!(
                    msg_type = other,
                    seq = frame.hdr.seq,
                    peer = frame.hdr.peer,
                    "ignoring non-invoke ubus message"
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_invoke(
    handler: Arc<dyn UbusHandler>,
    writer: Arc<Mutex<OwnedWriteHalf>>,
    seq: u16,
    peer: u32,
    obj_id: u32,
    method: String,
    params: Value,
    no_reply: bool,
) {
    let result = handler.invoke(&method, params).await;
    if no_reply {
        return;
    }

    match result {
        Ok(val) => {
            // Serialize BOTH frames before acquiring the write lock so an oversize
            // payload never writes partial bytes or corrupts the Unix stream.
            match build_data_reply(seq, peer, obj_id, &val)
                .and_then(|data_frame| Ok((data_frame.encode()?, build_status(seq, peer, UBUS_STATUS_OK, Some(obj_id))?.encode()?)))
            {
                Ok((data_bytes, status_bytes)) => {
                    let mut guard = writer.lock().await;
                    if let Err(e) = async {
                        guard.write_all(&data_bytes).await?;
                        guard.write_all(&status_bytes).await?;
                        guard.flush().await
                    }
                    .await
                    {
                        debug!(error = %e, method = %method, "failed writing invoke reply");
                    }
                }
                Err(e) => {
                    warn!(
                        error = %e,
                        method = %method,
                        seq = seq,
                        "invoke response failed encoding/size check; sending clean error status"
                    );
                    send_error_status(&writer, seq, peer, obj_id, UBUS_STATUS_UNKNOWN_ERROR).await;
                }
            }
        }
        Err(err) => {
            let status = if err.status == UBUS_STATUS_OK {
                UBUS_STATUS_UNKNOWN_ERROR
            } else {
                err.status
            };
            debug!(
                method = %method,
                status = status,
                message = %err.message,
                "ubus handler returned error"
            );
            send_error_status(&writer, seq, peer, obj_id, status).await;
        }
    }
}

async fn send_error_status(
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    seq: u16,
    peer: u32,
    obj_id: u32,
    status: u32,
) {
    if let Ok(frame) = build_status(seq, peer, status, Some(obj_id)) {
        if let Err(e) = write_single_locked(writer, &frame).await {
            debug!(error = %e, status = status, "failed writing error status");
        }
    }
}

async fn write_single_locked(
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    frame: &crate::wire::UbusFrame,
) -> Result<(), UbusError> {
    let bytes = frame.encode()?;
    let mut guard = writer.lock().await;
    guard.write_all(&bytes).await?;
    guard.flush().await?;
    Ok(())
}

pub(crate) fn extract_status(frame: &crate::wire::UbusFrame) -> Result<u32, UbusError> {
    for attr in frame.attrs()? {
        if attr.id == UBUS_ATTR_STATUS {
            return attr.as_u32();
        }
    }
    Ok(UBUS_STATUS_OK)
}

async fn handshake(
    stream: &mut UnixStream,
    object_name: &str,
    methods: &[MethodSpec],
) -> Result<(u32, u32), UbusError> {
    let hello = read_frame(stream).await?;
    if hello.hdr.msg_type != UBUS_MSG_HELLO {
        return Err(UbusError::Protocol(format!(
            "expected UBUS_MSG_HELLO (0), got msg_type {}",
            hello.hdr.msg_type
        )));
    }
    let local_peer = hello.hdr.peer;

    let add_seq: u16 = 1;
    let add_frame = build_add_object(add_seq, object_name, methods)?;
    write_frame(stream, &add_frame).await?;

    let mut registered_obj_id: Option<u32> = None;
    loop {
        let resp = read_frame(stream).await?;
        match resp.hdr.msg_type {
            UBUS_MSG_DATA if resp.hdr.seq == add_seq => {
                for attr in resp.attrs()? {
                    if attr.id == UBUS_ATTR_OBJID {
                        registered_obj_id = Some(attr.as_u32()?);
                    }
                }
            }
            UBUS_MSG_STATUS if resp.hdr.seq == add_seq => {
                let status = extract_status(&resp)?;
                if status != UBUS_STATUS_OK {
                    return Err(UbusError::Status {
                        status,
                        message: format!(
                            "ADD_OBJECT '{object_name}' rejected: {}",
                            status_name(status)
                        ),
                    });
                }
                break;
            }
            UBUS_MSG_PING => {
                let pong = build_status(resp.hdr.seq, resp.hdr.peer, UBUS_STATUS_OK, None)?;
                write_frame(stream, &pong).await?;
            }
            other => {
                debug!(
                    msg_type = other,
                    seq = resp.hdr.seq,
                    "ignoring frame during ADD_OBJECT"
                );
            }
        }
    }

    let obj_id = registered_obj_id.ok_or_else(|| {
        UbusError::Protocol(format!(
            "ubusd did not return UBUS_ATTR_OBJID for '{object_name}'"
        ))
    })?;
    Ok((local_peer, obj_id))
}
