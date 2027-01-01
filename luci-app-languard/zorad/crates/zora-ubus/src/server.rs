//! Async reconnecting `ubus` object server (`UbusServer`).

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::net::unix::OwnedWriteHalf;
use tokio::net::UnixStream;
use tokio::sync::{watch, Mutex, OwnedSemaphorePermit, Semaphore};
use tracing::{debug, info, warn};

use crate::blob::{decode_blobmsg_table, BlobMsgType};
use crate::wire::{
    build_add_object, build_data_reply, build_status, read_frame, status_name, write_frame,
    UBUS_ATTR_DATA, UBUS_ATTR_METHOD, UBUS_ATTR_NO_REPLY, UBUS_ATTR_OBJID, UBUS_ATTR_STATUS,
    UBUS_MSG_DATA, UBUS_MSG_HELLO, UBUS_MSG_INVOKE, UBUS_MSG_PING, UBUS_MSG_STATUS,
    UBUS_STATUS_INVALID_ARGUMENT, UBUS_STATUS_METHOD_NOT_FOUND, UBUS_STATUS_OK,
    UBUS_STATUS_TIMEOUT, UBUS_STATUS_UNKNOWN_ERROR,
};
use crate::UbusError;

const INITIAL_BACKOFF: Duration = Duration::from_millis(500);
const MAX_BACKOFF: Duration = Duration::from_secs(5);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_INFLIGHT_INVOKES: usize = 32;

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
    let stream = tokio::select! {
        res = UnixStream::connect(sock_path) => res?,
        res = shutdown.changed() => {
            if res.is_err() || *shutdown.borrow() {
                return Ok(());
            }
            return Err(UbusError::Protocol("shutdown watch changed during connect".into()));
        }
    };

    run_session_on_stream(
        stream,
        object_name,
        methods,
        handler,
        shutdown,
        backoff,
        MAX_INFLIGHT_INVOKES,
        WRITE_TIMEOUT,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn run_session_on_stream(
    mut stream: UnixStream,
    object_name: &str,
    methods: &[MethodSpec],
    handler: Arc<dyn UbusHandler>,
    shutdown: &mut watch::Receiver<bool>,
    backoff: &mut Duration,
    max_inflight: usize,
    write_timeout: Duration,
) -> Result<(), UbusError> {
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
    let invoke_sem = Arc::new(Semaphore::new(max_inflight.max(1)));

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
                write_single_locked(&writer, &pong, write_timeout).await?;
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
                        write_single_locked(&writer, &err_frame, write_timeout).await?;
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
                            write_single_locked(&writer, &err_frame, write_timeout).await?;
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
                                write_single_locked(&writer, &err_frame, write_timeout).await?;
                            }
                            continue;
                        }
                    },
                    _ => Value::Object(serde_json::Map::new()),
                };

                let permit = match Arc::clone(&invoke_sem).try_acquire_owned() {
                    Ok(permit) => permit,
                    Err(_) => {
                        warn!(
                            method = %method,
                            seq = req_seq,
                            max_inflight = max_inflight,
                            "ubus invoke concurrency limit reached; rejecting with UBUS_STATUS_TIMEOUT"
                        );
                        if !no_reply {
                            let err_frame = build_status(
                                req_seq,
                                req_peer,
                                UBUS_STATUS_TIMEOUT,
                                Some(req_obj_id),
                            )?;
                            write_single_locked(&writer, &err_frame, write_timeout).await?;
                        }
                        continue;
                    }
                };

                let handler = Arc::clone(&handler);
                let writer = Arc::clone(&writer);
                tokio::spawn(async move {
                    handle_invoke(
                        handler,
                        writer,
                        req_seq,
                        req_peer,
                        req_obj_id,
                        method,
                        params,
                        no_reply,
                        write_timeout,
                        permit,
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
    write_timeout: Duration,
    _permit: OwnedSemaphorePermit,
) {
    let result = handler.invoke(&method, params).await;
    if no_reply {
        return;
    }

    match result {
        Ok(val) => {
            // Serialize BOTH frames before acquiring the write lock so an oversize
            // payload never writes partial bytes or corrupts the Unix stream.
            match build_data_reply(seq, peer, obj_id, &val).and_then(|data_frame| {
                Ok((
                    data_frame.encode()?,
                    build_status(seq, peer, UBUS_STATUS_OK, Some(obj_id))?.encode()?,
                ))
            }) {
                Ok((data_bytes, status_bytes)) => {
                    if let Err(e) =
                        write_slices_locked(&writer, &[&data_bytes, &status_bytes], write_timeout)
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
                    send_error_status(
                        &writer,
                        seq,
                        peer,
                        obj_id,
                        UBUS_STATUS_UNKNOWN_ERROR,
                        write_timeout,
                    )
                    .await;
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
            send_error_status(&writer, seq, peer, obj_id, status, write_timeout).await;
        }
    }
}

async fn send_error_status(
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    seq: u16,
    peer: u32,
    obj_id: u32,
    status: u32,
    write_timeout: Duration,
) {
    if let Ok(frame) = build_status(seq, peer, status, Some(obj_id)) {
        if let Err(e) = write_single_locked(writer, &frame, write_timeout).await {
            debug!(error = %e, status = status, "failed writing error status");
        }
    }
}

async fn write_single_locked<W: AsyncWrite + Unpin>(
    writer: &Arc<Mutex<W>>,
    frame: &crate::wire::UbusFrame,
    write_timeout: Duration,
) -> Result<(), UbusError> {
    let bytes = frame.encode()?;
    write_slices_locked(writer, &[&bytes], write_timeout).await
}

async fn write_slices_locked<W: AsyncWrite + Unpin>(
    writer: &Arc<Mutex<W>>,
    slices: &[&[u8]],
    write_timeout: Duration,
) -> Result<(), UbusError> {
    tokio::time::timeout(write_timeout, async {
        let mut guard = writer.lock().await;
        for slice in slices {
            guard.write_all(slice).await?;
        }
        guard.flush().await?;
        Ok::<(), UbusError>(())
    })
    .await
    .map_err(|_| UbusError::Timeout)?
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blob::BlobBuf;
    use crate::wire::{build_invoke, UbusFrame, UbusMsgHdr, UBUS_MSG_ADD_OBJECT};
    use serde_json::json;

    struct GatedHandler {
        entered_tx: watch::Sender<usize>,
        release_rx: watch::Receiver<bool>,
    }

    #[async_trait::async_trait]
    impl UbusHandler for GatedHandler {
        async fn invoke(&self, method: &str, _params: Value) -> Result<Value, UbusInvokeError> {
            self.entered_tx.send_modify(|n| *n += 1);
            let mut rx = self.release_rx.clone();
            let _ = rx.wait_for(|&released| released).await;
            Ok(json!({ "method": method, "ok": true }))
        }
    }

    #[tokio::test]
    async fn write_timeout_prevents_deadlock_on_stalled_peer() {
        let (_reader, writer) = tokio::io::duplex(16);
        let writer = Arc::new(Mutex::new(writer));
        let big = vec![0xABu8; 4096];

        let started = tokio::time::Instant::now();
        let err = write_slices_locked(&writer, &[&big], Duration::from_millis(50))
            .await
            .expect_err("stalled peer write must time out");
        assert!(matches!(err, UbusError::Timeout));
        assert!(started.elapsed() < Duration::from_secs(1));

        // Mutex must be released cleanly after timeout so subsequent callers do not deadlock.
        assert!(writer.try_lock().is_ok());
    }

    #[tokio::test]
    async fn invoke_concurrency_cap_rejects_excess_with_timeout_status() {
        let (server_stream, mut peer_stream) = UnixStream::pair().expect("unix pair");
        let (entered_tx, mut entered_rx) = watch::channel(0usize);
        let (release_tx, release_rx) = watch::channel(false);
        let handler: Arc<dyn UbusHandler> = Arc::new(GatedHandler {
            entered_tx,
            release_rx,
        });
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        let srv = tokio::spawn(async move {
            let mut backoff = INITIAL_BACKOFF;
            run_session_on_stream(
                server_stream,
                "zora.test",
                &[MethodSpec::new("slow", vec![])],
                handler,
                &mut shutdown_rx,
                &mut backoff,
                2,
                Duration::from_secs(2),
            )
            .await
        });

        // 1. Handshake as mock ubusd: HELLO -> read ADD_OBJECT -> DATA(obj_id) + STATUS(OK).
        let hello = UbusFrame {
            hdr: UbusMsgHdr::new(UBUS_MSG_HELLO, 0, 0x1122_3344),
            blob: BlobBuf::new().finish().expect("empty hello blob"),
        };
        write_frame(&mut peer_stream, &hello)
            .await
            .expect("send hello");

        let add = read_frame(&mut peer_stream).await.expect("read add_object");
        assert_eq!(add.hdr.msg_type, UBUS_MSG_ADD_OBJECT);

        let obj_id = 0x0000_002Au32;
        let mut data_blob = BlobBuf::new();
        data_blob.put_u32(UBUS_ATTR_OBJID, obj_id).unwrap();
        let data_frame = UbusFrame {
            hdr: UbusMsgHdr::new(UBUS_MSG_DATA, add.hdr.seq, add.hdr.peer),
            blob: data_blob.finish().unwrap(),
        };
        write_frame(&mut peer_stream, &data_frame)
            .await
            .expect("send add data");
        let ok_status = build_status(add.hdr.seq, add.hdr.peer, UBUS_STATUS_OK, Some(obj_id))
            .expect("build status");
        write_frame(&mut peer_stream, &ok_status)
            .await
            .expect("send add status");

        // 2. Send 2 concurrent invokes to saturate max_inflight=2, wait until both enter handler.
        for seq in [10u16, 11u16] {
            let inv = build_invoke(seq, obj_id, "slow", &json!({})).expect("build invoke");
            write_frame(&mut peer_stream, &inv)
                .await
                .expect("send invoke");
        }
        tokio::time::timeout(
            Duration::from_secs(2),
            entered_rx.wait_for(|&count| count >= 2),
        )
        .await
        .expect("both inflight invokes entered handler")
        .expect("entered watch open");

        // 3. 3rd invoke exceeds cap=2 and must immediately return UBUS_STATUS_TIMEOUT without spawning.
        let inv3 = build_invoke(12, obj_id, "slow", &json!({})).expect("build invoke 3");
        write_frame(&mut peer_stream, &inv3)
            .await
            .expect("send invoke 3");
        let rej = tokio::time::timeout(Duration::from_secs(2), read_frame(&mut peer_stream))
            .await
            .expect("rejection frame arrived")
            .expect("valid rejection frame");
        assert_eq!(rej.hdr.msg_type, UBUS_MSG_STATUS);
        assert_eq!(rej.hdr.seq, 12);
        assert_eq!(extract_status(&rej).expect("status"), UBUS_STATUS_TIMEOUT);
        assert_eq!(*entered_rx.borrow(), 2);

        // 4. Release the 2 inflight invokes and verify both complete with DATA + STATUS(OK).
        let _ = release_tx.send(true);
        let mut ok_seqs = Vec::new();
        let mut data_seqs = Vec::new();
        for _ in 0..4 {
            let f = tokio::time::timeout(Duration::from_secs(2), read_frame(&mut peer_stream))
                .await
                .expect("reply arrived")
                .expect("valid reply");
            match f.hdr.msg_type {
                UBUS_MSG_DATA => data_seqs.push(f.hdr.seq),
                UBUS_MSG_STATUS => {
                    assert_eq!(extract_status(&f).expect("status"), UBUS_STATUS_OK);
                    ok_seqs.push(f.hdr.seq);
                }
                other => panic!("unexpected msg_type {other}"),
            }
        }
        data_seqs.sort_unstable();
        ok_seqs.sort_unstable();
        assert_eq!(data_seqs, vec![10, 11]);
        assert_eq!(ok_seqs, vec![10, 11]);

        let _ = shutdown_tx.send(true);
        srv.await.expect("server task").expect("clean shutdown");
    }
}
