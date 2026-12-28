//! Short-lived per-call `ubus` Unix-socket client (`UbusClient`).

use std::time::Duration;

use serde_json::{Map, Value};
use tokio::net::UnixStream;

use crate::blob::{decode_blobmsg_table, encode_json_to_blobmsg_entries, BlobBuf};
use crate::server::extract_status;
use crate::wire::{
    build_lookup, build_status, read_frame, status_name, write_frame, UbusFrame, UbusMsgHdr,
    UBUS_ATTR_DATA, UBUS_ATTR_METHOD, UBUS_ATTR_OBJID, UBUS_MSG_DATA, UBUS_MSG_HELLO,
    UBUS_MSG_INVOKE, UBUS_MSG_PING, UBUS_MSG_STATUS, UBUS_STATUS_OK,
};
use crate::UbusError;

const CLIENT_CALL_TIMEOUT: Duration = Duration::from_secs(5);

/// `ubus` RPC client opening a dedicated short-lived Unix socket per call.
#[derive(Debug, Clone)]
pub struct UbusClient {
    sock_path: String,
}

impl UbusClient {
    pub fn new(sock_path: impl Into<String>) -> Self {
        Self {
            sock_path: sock_path.into(),
        }
    }

    /// Invoke `object.method(params)` over `ubusd`, enforcing `UBUS_MAX_MSGLEN`
    /// and a 5-second end-to-end timeout.
    pub async fn call(
        &self,
        object: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, UbusError> {
        tokio::time::timeout(
            CLIENT_CALL_TIMEOUT,
            self.call_inner(object, method, params),
        )
        .await
        .map_err(|_| UbusError::Timeout)?
    }

    async fn call_inner(
        &self,
        object: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, UbusError> {
        // Validate & encode request payload before dialing so oversized calls fail fast.
        let encoded_params = encode_json_to_blobmsg_entries(&params)?;
        let mut preflight = BlobBuf::new();
        preflight.put_u32(UBUS_ATTR_OBJID, 0)?;
        preflight.put_string(UBUS_ATTR_METHOD, method)?;
        preflight.put_nested(UBUS_ATTR_DATA, &encoded_params)?;
        let _ = preflight.finish()?;

        let mut stream = UnixStream::connect(&self.sock_path).await?;

        // 1. Receive UBUS_MSG_HELLO.
        let hello = read_frame(&mut stream).await?;
        if hello.hdr.msg_type != UBUS_MSG_HELLO {
            return Err(UbusError::Protocol(format!(
                "expected UBUS_MSG_HELLO (0), got msg_type {}",
                hello.hdr.msg_type
            )));
        }

        // 2. LOOKUP object path -> obj_id.
        let lookup_seq: u16 = 1;
        let lookup = build_lookup(lookup_seq, object)?;
        write_frame(&mut stream, &lookup).await?;

        let mut obj_id: Option<u32> = None;
        loop {
            let frame = read_frame(&mut stream).await?;
            match frame.hdr.msg_type {
                UBUS_MSG_DATA if frame.hdr.seq == lookup_seq => {
                    for attr in frame.attrs()? {
                        if attr.id == UBUS_ATTR_OBJID {
                            obj_id = Some(attr.as_u32()?);
                        }
                    }
                }
                UBUS_MSG_STATUS if frame.hdr.seq == lookup_seq => {
                    let status = extract_status(&frame)?;
                    if status != UBUS_STATUS_OK {
                        return Err(UbusError::Status {
                            status,
                            message: status_name(status).to_owned(),
                        });
                    }
                    break;
                }
                UBUS_MSG_PING => {
                    let pong = build_status(frame.hdr.seq, frame.hdr.peer, UBUS_STATUS_OK, None)?;
                    write_frame(&mut stream, &pong).await?;
                }
                _ => {}
            }
        }

        let obj_id = obj_id.ok_or_else(|| UbusError::ObjectNotFound(object.to_owned()))?;

        // 3. INVOKE method with pre-encoded params.
        let invoke_seq: u16 = 2;
        let mut invoke_buf = BlobBuf::new();
        invoke_buf.put_u32(UBUS_ATTR_OBJID, obj_id)?;
        invoke_buf.put_string(UBUS_ATTR_METHOD, method)?;
        invoke_buf.put_nested(UBUS_ATTR_DATA, &encoded_params)?;
        let invoke = UbusFrame {
            hdr: UbusMsgHdr::new(UBUS_MSG_INVOKE, invoke_seq, 0),
            blob: invoke_buf.finish()?,
        };
        write_frame(&mut stream, &invoke).await?;

        let mut decoded_data: Option<Value> = None;
        loop {
            let frame = read_frame(&mut stream).await?;
            match frame.hdr.msg_type {
                UBUS_MSG_DATA if frame.hdr.seq == invoke_seq => {
                    for attr in frame.attrs()? {
                        if attr.id == UBUS_ATTR_DATA {
                            decoded_data = Some(decode_blobmsg_table(attr.payload)?);
                        }
                    }
                }
                UBUS_MSG_STATUS if frame.hdr.seq == invoke_seq => {
                    let status = extract_status(&frame)?;
                    if status != UBUS_STATUS_OK {
                        return Err(UbusError::Status {
                            status,
                            message: status_name(status).to_owned(),
                        });
                    }
                    break;
                }
                UBUS_MSG_PING => {
                    let pong = build_status(frame.hdr.seq, frame.hdr.peer, UBUS_STATUS_OK, None)?;
                    write_frame(&mut stream, &pong).await?;
                }
                _ => {}
            }
        }

        Ok(decoded_data.unwrap_or_else(|| Value::Object(Map::new())))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Arc;

    use serde_json::{json, Value};
    use tokio::net::UnixListener;
    use tokio::sync::{mpsc, watch, Mutex};

    use crate::blob::{BlobBuf, BlobMsgType};
    use crate::server::{extract_status, MethodSpec, UbusHandler, UbusInvokeError, UbusServer};
    use crate::wire::{
        build_hello, build_status, read_frame, write_frame, UbusFrame, UbusMsgHdr,
        UBUS_ATTR_OBJID, UBUS_ATTR_OBJPATH, UBUS_ATTR_OBJTYPE, UBUS_ATTR_SIGNATURE,
        UBUS_MAX_MSGLEN, UBUS_MSG_ADD_OBJECT, UBUS_MSG_DATA, UBUS_MSG_INVOKE, UBUS_MSG_LOOKUP,
        UBUS_MSG_PING, UBUS_MSG_STATUS, UBUS_STATUS_METHOD_NOT_FOUND, UBUS_STATUS_NOT_FOUND,
        UBUS_STATUS_OK, UBUS_STATUS_UNKNOWN_ERROR,
    };
    use crate::{UbusClient, UbusError};

    #[derive(Debug, Clone)]
    struct RecordedServerReply {
        msg_type: u8,
        seq: u16,
        peer: u32,
        status: Option<u32>,
    }

    struct RegisteredObj {
        id: u32,
        owner_peer: u32,
        signature_raw: Vec<u8>,
    }

    struct MockUbusdState {
        next_peer: AtomicU32,
        next_obj_id: AtomicU32,
        peers: Mutex<HashMap<u32, mpsc::UnboundedSender<UbusFrame>>>,
        objects_by_path: Mutex<HashMap<String, RegisteredObj>>,
        objects_by_id: Mutex<HashMap<u32, u32>>, // obj_id -> owner_peer
        server_replies: Mutex<Vec<RecordedServerReply>>,
        registered_notify: tokio::sync::Notify,
    }

    impl MockUbusdState {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                next_peer: AtomicU32::new(0x1000),
                next_obj_id: AtomicU32::new(0x2000),
                peers: Mutex::new(HashMap::new()),
                objects_by_path: Mutex::new(HashMap::new()),
                objects_by_id: Mutex::new(HashMap::new()),
                server_replies: Mutex::new(Vec::new()),
                registered_notify: tokio::sync::Notify::new(),
            })
        }
    }

    async fn spawn_mock_ubusd(sock_path: PathBuf) -> (Arc<MockUbusdState>, tokio::task::JoinHandle<()>) {
        let _ = std::fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path).expect("bind mock ubusd socket");
        let state = MockUbusdState::new();
        let state_clone = Arc::clone(&state);

        let handle = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let st = Arc::clone(&state_clone);
                tokio::spawn(async move {
                    let peer_id = st.next_peer.fetch_add(1, Ordering::SeqCst);
                    let (mut reader, mut writer) = stream.into_split();
                    let (tx, mut rx) = mpsc::unbounded_channel::<UbusFrame>();

                    st.peers.lock().await.insert(peer_id, tx.clone());

                    let writer_task = tokio::spawn(async move {
                        while let Some(frame) = rx.recv().await {
                            if write_frame(&mut writer, &frame).await.is_err() {
                                break;
                            }
                        }
                    });

                    // Send UBUS_MSG_HELLO immediately upon accept.
                    let _ = tx.send(build_hello(peer_id));

                    while let Ok(frame) = read_frame(&mut reader).await {
                        match frame.hdr.msg_type {
                            UBUS_MSG_ADD_OBJECT => {
                                let attrs = frame.attrs().unwrap_or_default();
                                let mut path = String::new();
                                let mut sig_raw = Vec::new();
                                for a in attrs {
                                    match a.id {
                                        UBUS_ATTR_OBJPATH => path = a.as_str().unwrap().to_owned(),
                                        UBUS_ATTR_SIGNATURE => sig_raw = a.payload.to_vec(),
                                        _ => {}
                                    }
                                }
                                let obj_id = st.next_obj_id.fetch_add(1, Ordering::SeqCst);
                                st.objects_by_path.lock().await.insert(
                                    path,
                                    RegisteredObj {
                                        id: obj_id,
                                        owner_peer: peer_id,
                                        signature_raw: sig_raw,
                                    },
                                );
                                st.objects_by_id.lock().await.insert(obj_id, peer_id);

                                let mut buf = BlobBuf::new();
                                buf.put_u32(UBUS_ATTR_OBJID, obj_id).unwrap();
                                buf.put_u32(UBUS_ATTR_OBJTYPE, obj_id + 1).unwrap();
                                let data_frame = UbusFrame {
                                    hdr: UbusMsgHdr::new(UBUS_MSG_DATA, frame.hdr.seq, 0),
                                    blob: buf.finish().unwrap(),
                                };
                                let status_frame =
                                    build_status(frame.hdr.seq, 0, UBUS_STATUS_OK, None).unwrap();
                                let _ = tx.send(data_frame);
                                let _ = tx.send(status_frame);
                                st.registered_notify.notify_waiters();
                            }
                            UBUS_MSG_LOOKUP => {
                                let attrs = frame.attrs().unwrap_or_default();
                                let path = attrs
                                    .into_iter()
                                    .find(|a| a.id == UBUS_ATTR_OBJPATH)
                                    .and_then(|a| a.as_str().ok())
                                    .unwrap_or("")
                                    .to_owned();
                                let found = st.objects_by_path.lock().await.get(&path).map(|o| o.id);
                                if let Some(obj_id) = found {
                                    let mut buf = BlobBuf::new();
                                    buf.put_string(UBUS_ATTR_OBJPATH, &path).unwrap();
                                    buf.put_u32(UBUS_ATTR_OBJID, obj_id).unwrap();
                                    let data_frame = UbusFrame {
                                        hdr: UbusMsgHdr::new(UBUS_MSG_DATA, frame.hdr.seq, 0),
                                        blob: buf.finish().unwrap(),
                                    };
                                    let _ = tx.send(data_frame);
                                    let _ = tx.send(
                                        build_status(frame.hdr.seq, 0, UBUS_STATUS_OK, None)
                                            .unwrap(),
                                    );
                                } else {
                                    let _ = tx.send(
                                        build_status(frame.hdr.seq, 0, UBUS_STATUS_NOT_FOUND, None)
                                            .unwrap(),
                                    );
                                }
                            }
                            UBUS_MSG_INVOKE => {
                                let obj_id = frame
                                    .attrs()
                                    .unwrap_or_default()
                                    .into_iter()
                                    .find(|a| a.id == UBUS_ATTR_OBJID)
                                    .and_then(|a| a.as_u32().ok())
                                    .unwrap_or(0);
                                let owner = st.objects_by_id.lock().await.get(&obj_id).copied();
                                if let Some(owner_peer) = owner {
                                    if let Some(owner_tx) =
                                        st.peers.lock().await.get(&owner_peer).cloned()
                                    {
                                        // Forward invoke to object owner with caller's peer_id & seq.
                                        let mut fwd = frame;
                                        fwd.hdr.peer = peer_id;
                                        let _ = owner_tx.send(fwd);
                                    }
                                } else {
                                    let _ = tx.send(
                                        build_status(frame.hdr.seq, 0, UBUS_STATUS_NOT_FOUND, None)
                                            .unwrap(),
                                    );
                                }
                            }
                            UBUS_MSG_DATA | UBUS_MSG_STATUS => {
                                let status = if frame.hdr.msg_type == UBUS_MSG_STATUS {
                                    extract_status(&frame).ok()
                                } else {
                                    None
                                };
                                st.server_replies.lock().await.push(RecordedServerReply {
                                    msg_type: frame.hdr.msg_type,
                                    seq: frame.hdr.seq,
                                    peer: frame.hdr.peer,
                                    status,
                                });
                                let target_peer = frame.hdr.peer;
                                if let Some(target_tx) =
                                    st.peers.lock().await.get(&target_peer).cloned()
                                {
                                    let _ = target_tx.send(frame);
                                }
                            }
                            _ => {}
                        }
                    }

                    st.peers.lock().await.remove(&peer_id);
                    writer_task.abort();
                });
            }
        });

        (state, handle)
    }

    struct TestHandler;

    #[async_trait::async_trait]
    impl UbusHandler for TestHandler {
        async fn invoke(&self, method: &str, params: Value) -> Result<Value, UbusInvokeError> {
            match method {
                "echo" => Ok(json!({
                    "method": method,
                    "echo": params,
                    "empty_arr": [],
                    "empty_tbl": {},
                    "ok": true
                })),
                "large" => Ok(json!({
                    "blob": "L".repeat(80 * 1024)
                })),
                "oversize" => Ok(json!({
                    "blob": "Z".repeat(UBUS_MAX_MSGLEN + 4096)
                })),
                "fail" => Err(UbusInvokeError::new(
                    UBUS_STATUS_METHOD_NOT_FOUND,
                    "forced error",
                )),
                other => Err(UbusInvokeError::method_not_found(other)),
            }
        }
    }

    fn temp_sock_path(label: &str) -> PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "zora-ubus-test-{}-{}-{}.sock",
            std::process::id(),
            label,
            n
        ))
    }

    #[tokio::test]
    async fn e2e_server_and_client_wire_protocol_and_oversize_recovery() {
        let sock_path = temp_sock_path("e2e");
        let (mock_state, mock_handle) = spawn_mock_ubusd(sock_path.clone()).await;

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let methods = vec![
            MethodSpec::new("echo", vec![("msg".into(), BlobMsgType::String)]),
            MethodSpec::new("large", vec![]),
            MethodSpec::new("oversize", vec![]),
            MethodSpec::new("fail", vec![]),
        ];

        let server_sock = sock_path.to_string_lossy().into_owned();
        let server_handle = tokio::spawn(UbusServer::serve(
            server_sock.clone(),
            "zora.v4".into(),
            methods,
            Arc::new(TestHandler),
            shutdown_rx,
        ));

        // Wait until the server registers `zora.v4`.
        loop {
            if mock_state
                .objects_by_path
                .lock()
                .await
                .contains_key("zora.v4")
            {
                break;
            }
            mock_state.registered_notify.notified().await;
        }

        // Verify signature auto-injected ubus_rpc_session.
        {
            let objs = mock_state.objects_by_path.lock().await;
            let obj = objs.get("zora.v4").unwrap();
            let decoded_sig = crate::blob::decode_blobmsg_table(&obj.signature_raw).unwrap();
            assert_eq!(
                decoded_sig["echo"]["ubus_rpc_session"],
                json!(BlobMsgType::String as i32)
            );
            assert_eq!(
                decoded_sig["oversize"]["ubus_rpc_session"],
                json!(BlobMsgType::String as i32)
            );
        }

        let client = UbusClient::new(server_sock);

        // 1. Normal call: verify DATA then STATUS(0) with matching seq & peer.
        let req_payload = json!({
            "msg": "你好 ubus",
            "n32": 123,
            "n64": 5_000_000_000_i64,
            "flag": true,
            "ratio": 0.75,
            "arr": [],
            "tbl": {}
        });
        let resp = client
            .call("zora.v4", "echo", req_payload.clone())
            .await
            .expect("echo call succeeds");
        assert_eq!(resp["echo"], req_payload);
        assert_eq!(resp["ok"], json!(true));
        assert!(resp["empty_arr"].is_array());
        assert!(resp["empty_tbl"].is_object());

        {
            let replies = mock_state.server_replies.lock().await;
            assert_eq!(replies.len(), 2, "must emit DATA followed by STATUS");
            assert_eq!(replies[0].msg_type, UBUS_MSG_DATA);
            assert_eq!(replies[1].msg_type, UBUS_MSG_STATUS);
            assert_eq!(replies[1].status, Some(UBUS_STATUS_OK));
            assert_eq!(replies[0].seq, replies[1].seq);
            assert_eq!(replies[0].peer, replies[1].peer);
            assert_eq!(replies[0].seq, 2); // UbusClient uses seq=1 for LOOKUP, seq=2 for INVOKE
        }

        // 1b. Large response (> 64 KiB, ~80 KiB): succeeds cleanly within the 1 MiB limit.
        let large_resp = client
            .call("zora.v4", "large", json!({}))
            .await
            .expect("80 KiB response succeeds over ubus");
        let large_blob = large_resp["blob"]
            .as_str()
            .expect("large response contains blob string");
        assert_eq!(large_blob.len(), 80 * 1024);
        assert!(large_blob.bytes().all(|b| b == b'L'));

        // 2. Oversized response (> 1 MiB / UBUS_MAX_MSGLEN): returns clean UBUS_MSG_STATUS error
        //    without corrupting the UbusServer Unix stream!
        let err = client
            .call("zora.v4", "oversize", json!({}))
            .await
            .expect_err("oversize must return clean error");
        assert!(matches!(
            err,
            UbusError::Status {
                status: UBUS_STATUS_UNKNOWN_ERROR,
                ..
            }
        ));

        {
            let replies = mock_state.server_replies.lock().await;
            let last = replies.last().unwrap();
            assert_eq!(last.msg_type, UBUS_MSG_STATUS);
            assert_eq!(last.status, Some(UBUS_STATUS_UNKNOWN_ERROR));
        }

        // 3. Subsequent call on the EXACT SAME UbusServer stream still succeeds!
        let after = client
            .call("zora.v4", "echo", json!({"after_oversize": "still_healthy"}))
            .await
            .expect("stream must remain healthy after oversized response");
        assert_eq!(after["echo"]["after_oversize"], json!("still_healthy"));

        // 4. Handler error returns clean UBUS_MSG_STATUS with the handler's status code.
        let fail_err = client
            .call("zora.v4", "fail", json!({}))
            .await
            .expect_err("handler error must propagate status");
        assert!(matches!(
            fail_err,
            UbusError::Status {
                status: UBUS_STATUS_METHOD_NOT_FOUND,
                ..
            }
        ));

        // 5. Concurrent invocations never interleave frames.
        let mut futs = Vec::new();
        for i in 0..8 {
            let c = client.clone();
            futs.push(tokio::spawn(async move {
                let res = c.call("zora.v4", "echo", json!({"idx": i})).await.unwrap();
                assert_eq!(res["echo"]["idx"], json!(i));
            }));
        }
        for f in futs {
            f.await.unwrap();
        }

        // 6. Client rejects oversized request (> 1 MiB / UBUS_MAX_MSGLEN) cleanly.
        let oversized_req_err = client
            .call("zora.v4", "echo", json!({ "huge": "X".repeat(UBUS_MAX_MSGLEN) }))
            .await
            .expect_err("oversized request must fail");
        assert!(matches!(
            oversized_req_err,
            UbusError::MessageTooLarge {
                max: UBUS_MAX_MSGLEN,
                ..
            }
        ));

        // 7. Lookup of missing object returns UBUS_STATUS_NOT_FOUND cleanly.
        let missing_err = client
            .call("zora.does_not_exist", "echo", json!({}))
            .await
            .expect_err("missing object must fail");
        assert!(matches!(
            missing_err,
            UbusError::Status {
                status: UBUS_STATUS_NOT_FOUND,
                ..
            }
        ));

        // 8. Ping handling on the server stream.
        {
            let owner_peer = mock_state
                .objects_by_path
                .lock()
                .await
                .get("zora.v4")
                .unwrap()
                .owner_peer;
            let owner_tx = mock_state
                .peers
                .lock()
                .await
                .get(&owner_peer)
                .cloned()
                .unwrap();
            let before_len = mock_state.server_replies.lock().await.len();
            let ping = UbusFrame {
                hdr: UbusMsgHdr::new(UBUS_MSG_PING, 99, 0x7777),
                blob: BlobBuf::new().finish().unwrap(),
            };
            owner_tx.send(ping).unwrap();

            // Wait briefly for server pong.
            for _ in 0..50 {
                if mock_state.server_replies.lock().await.len() > before_len {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            let replies = mock_state.server_replies.lock().await;
            let pong = replies.last().unwrap();
            assert_eq!(pong.msg_type, UBUS_MSG_STATUS);
            assert_eq!(pong.status, Some(UBUS_STATUS_OK));
            assert_eq!(pong.seq, 99);
            assert_eq!(pong.peer, 0x7777);
        }

        // 7. Clean shutdown.
        shutdown_tx.send(true).unwrap();
        let serve_res = tokio::time::timeout(std::time::Duration::from_secs(2), server_handle)
            .await
            .expect("server exits promptly on shutdown")
            .expect("server task join");
        assert!(serve_res.is_ok());

        mock_handle.abort();
        let _ = std::fs::remove_file(&sock_path);
    }
}
