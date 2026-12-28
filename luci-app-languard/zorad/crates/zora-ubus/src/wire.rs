//! OpenWrt `ubus` binary wire framing (`ubus_msghdr` + root `blob_attr`).

use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::blob::{
    encode_json_to_blobmsg_entries, encode_signature, parse_attrs, parse_root_blob, BlobAttr,
    BlobBuf, BLOB_ATTR_LEN_MASK,
};
use crate::server::MethodSpec;
use crate::UbusError;

/// Default OpenWrt `ubusd` Unix domain socket path.
pub const DEFAULT_UBUS_SOCK: &str = "/var/run/ubus/ubus.sock";
/// Maximum permitted `ubus` root `blob_attr` message length (1 MiB, matching OpenWrt 24.10/25.12 `ubusd`).
pub const UBUS_MAX_MSGLEN: usize = 1_048_576;
/// Wire protocol version (`0`).
pub const UBUS_PROTO_VERSION: u8 = 0;
/// Size of `struct ubus_msghdr` in bytes.
pub const UBUS_MSGHDR_LEN: usize = 8;

// UBUS_MSG_* message types (openwrt/ubus/ubusmsg.h)
pub const UBUS_MSG_HELLO: u8 = 0;
pub const UBUS_MSG_STATUS: u8 = 1;
pub const UBUS_MSG_DATA: u8 = 2;
pub const UBUS_MSG_PING: u8 = 3;
pub const UBUS_MSG_LOOKUP: u8 = 4;
pub const UBUS_MSG_INVOKE: u8 = 5;
pub const UBUS_MSG_ADD_OBJECT: u8 = 6;
pub const UBUS_MSG_REMOVE_OBJECT: u8 = 7;
pub const UBUS_MSG_SUBSCRIBE: u8 = 8;
pub const UBUS_MSG_UNSUBSCRIBE: u8 = 9;
pub const UBUS_MSG_NOTIFY: u8 = 10;
pub const UBUS_MSG_MONITOR: u8 = 11;

// UBUS_ATTR_* top-level attribute IDs (openwrt/ubus/ubusmsg.h)
pub const UBUS_ATTR_UNSPEC: u8 = 0;
pub const UBUS_ATTR_STATUS: u8 = 1;
pub const UBUS_ATTR_OBJPATH: u8 = 2;
pub const UBUS_ATTR_OBJID: u8 = 3;
pub const UBUS_ATTR_METHOD: u8 = 4;
pub const UBUS_ATTR_OBJTYPE: u8 = 5;
pub const UBUS_ATTR_SIGNATURE: u8 = 6;
pub const UBUS_ATTR_DATA: u8 = 7;
pub const UBUS_ATTR_TARGET: u8 = 8;
pub const UBUS_ATTR_ACTIVE: u8 = 9;
pub const UBUS_ATTR_NO_REPLY: u8 = 10;
pub const UBUS_ATTR_SUBSCRIBERS: u8 = 11;
pub const UBUS_ATTR_USER: u8 = 12;
pub const UBUS_ATTR_GROUP: u8 = 13;

// UBUS_STATUS_* status codes (openwrt/ubus/ubusmsg.h)
pub const UBUS_STATUS_OK: u32 = 0;
pub const UBUS_STATUS_INVALID_COMMAND: u32 = 1;
pub const UBUS_STATUS_INVALID_ARGUMENT: u32 = 2;
pub const UBUS_STATUS_METHOD_NOT_FOUND: u32 = 3;
pub const UBUS_STATUS_NOT_FOUND: u32 = 4;
pub const UBUS_STATUS_NO_DATA: u32 = 5;
pub const UBUS_STATUS_PERMISSION_DENIED: u32 = 6;
pub const UBUS_STATUS_TIMEOUT: u32 = 7;
pub const UBUS_STATUS_NOT_SUPPORTED: u32 = 8;
pub const UBUS_STATUS_UNKNOWN_ERROR: u32 = 9;
pub const UBUS_STATUS_CONNECTION_FAILED: u32 = 10;

/// Human-readable name for a `UBUS_STATUS_*` code.
pub fn status_name(status: u32) -> &'static str {
    match status {
        UBUS_STATUS_OK => "OK",
        UBUS_STATUS_INVALID_COMMAND => "Invalid command",
        UBUS_STATUS_INVALID_ARGUMENT => "Invalid argument",
        UBUS_STATUS_METHOD_NOT_FOUND => "Method not found",
        UBUS_STATUS_NOT_FOUND => "Not found",
        UBUS_STATUS_NO_DATA => "No data",
        UBUS_STATUS_PERMISSION_DENIED => "Permission denied",
        UBUS_STATUS_TIMEOUT => "Timeout",
        UBUS_STATUS_NOT_SUPPORTED => "Not supported",
        UBUS_STATUS_UNKNOWN_ERROR => "Unknown error",
        UBUS_STATUS_CONNECTION_FAILED => "Connection failed",
        _ => "Unknown status",
    }
}

/// 8-byte `struct ubus_msghdr`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UbusMsgHdr {
    pub version: u8,
    pub msg_type: u8,
    pub seq: u16,
    pub peer: u32,
}

impl UbusMsgHdr {
    pub const fn new(msg_type: u8, seq: u16, peer: u32) -> Self {
        Self {
            version: UBUS_PROTO_VERSION,
            msg_type,
            seq,
            peer,
        }
    }

    pub fn encode(&self) -> [u8; UBUS_MSGHDR_LEN] {
        let seq = self.seq.to_be_bytes();
        let peer = self.peer.to_be_bytes();
        [
            self.version,
            self.msg_type,
            seq[0],
            seq[1],
            peer[0],
            peer[1],
            peer[2],
            peer[3],
        ]
    }

    pub fn decode(buf: &[u8; UBUS_MSGHDR_LEN]) -> Self {
        Self {
            version: buf[0],
            msg_type: buf[1],
            seq: u16::from_be_bytes([buf[2], buf[3]]),
            peer: u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]),
        }
    }
}

/// Complete framed ubus message (`ubus_msghdr` + root `blob_attr`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UbusFrame {
    pub hdr: UbusMsgHdr,
    /// Full root `blob_attr` bytes (starts with 4-byte BE `id_len`).
    pub blob: Vec<u8>,
}

impl UbusFrame {
    /// Serialize header + root `blob_attr`, enforcing `UBUS_MAX_MSGLEN`.
    pub fn encode(&self) -> Result<Vec<u8>, UbusError> {
        if self.blob.len() < 4 {
            return Err(UbusError::InvalidFrame(
                "root blob_attr shorter than 4 bytes".into(),
            ));
        }
        if self.blob.len() > UBUS_MAX_MSGLEN {
            return Err(UbusError::MessageTooLarge {
                len: self.blob.len(),
                max: UBUS_MAX_MSGLEN,
            });
        }
        let mut out = Vec::with_capacity(UBUS_MSGHDR_LEN + self.blob.len());
        out.extend_from_slice(&self.hdr.encode());
        out.extend_from_slice(&self.blob);
        Ok(out)
    }

    /// Decode a complete wire frame slice, enforcing `UBUS_MAX_MSGLEN`.
    pub fn decode(bytes: &[u8]) -> Result<Self, UbusError> {
        if bytes.len() < UBUS_MSGHDR_LEN + 4 {
            return Err(UbusError::InvalidFrame(format!(
                "frame too short: {} bytes",
                bytes.len()
            )));
        }
        let hdr_arr: [u8; UBUS_MSGHDR_LEN] = bytes[..UBUS_MSGHDR_LEN]
            .try_into()
            .expect("fixed slice length");
        let hdr = UbusMsgHdr::decode(&hdr_arr);
        let blob_slice = &bytes[UBUS_MSGHDR_LEN..];
        let id_len = u32::from_be_bytes([
            blob_slice[0],
            blob_slice[1],
            blob_slice[2],
            blob_slice[3],
        ]);
        let raw_len = (id_len & BLOB_ATTR_LEN_MASK) as usize;
        if raw_len < 4 {
            return Err(UbusError::InvalidFrame(format!(
                "root blob_attr length {raw_len} < 4"
            )));
        }
        if raw_len > UBUS_MAX_MSGLEN {
            return Err(UbusError::MessageTooLarge {
                len: raw_len,
                max: UBUS_MAX_MSGLEN,
            });
        }
        if raw_len > blob_slice.len() {
            return Err(UbusError::InvalidFrame(format!(
                "truncated frame: header claims {raw_len} blob bytes, {} available",
                blob_slice.len()
            )));
        }
        Ok(Self {
            hdr,
            blob: blob_slice[..raw_len].to_vec(),
        })
    }

    /// Parse all top-level `UBUS_ATTR_*` attributes from the root `blob_attr`.
    pub fn attrs(&self) -> Result<Vec<BlobAttr<'_>>, UbusError> {
        let (_root_id, payload) = parse_root_blob(&self.blob)?;
        parse_attrs(payload)
    }
}

/// Read one `UbusFrame` from an async byte stream, enforcing `UBUS_MAX_MSGLEN`
/// before allocating the payload buffer.
pub async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<UbusFrame, UbusError> {
    let mut prefix = [0u8; UBUS_MSGHDR_LEN + 4];
    reader.read_exact(&mut prefix).await?;

    let hdr_arr: [u8; UBUS_MSGHDR_LEN] = prefix[..UBUS_MSGHDR_LEN]
        .try_into()
        .expect("fixed slice length");
    let hdr = UbusMsgHdr::decode(&hdr_arr);
    let attr_hdr: [u8; 4] = prefix[UBUS_MSGHDR_LEN..UBUS_MSGHDR_LEN + 4]
        .try_into()
        .expect("fixed slice length");
    let id_len = u32::from_be_bytes(attr_hdr);
    let raw_len = (id_len & BLOB_ATTR_LEN_MASK) as usize;

    if raw_len < 4 {
        return Err(UbusError::InvalidFrame(format!(
            "root blob_attr length {raw_len} < 4"
        )));
    }
    if raw_len > UBUS_MAX_MSGLEN {
        return Err(UbusError::MessageTooLarge {
            len: raw_len,
            max: UBUS_MAX_MSGLEN,
        });
    }

    let mut blob = vec![0u8; raw_len];
    blob[0..4].copy_from_slice(&attr_hdr);
    if raw_len > 4 {
        reader.read_exact(&mut blob[4..]).await?;
    }
    Ok(UbusFrame { hdr, blob })
}

/// Write one `UbusFrame` to an async byte stream.
///
/// Serialization and `UBUS_MAX_MSGLEN` validation run completely in memory before
/// touching `writer`, guaranteeing an oversized frame never corrupts the stream.
pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    frame: &UbusFrame,
) -> Result<(), UbusError> {
    let bytes = frame.encode()?;
    writer.write_all(&bytes).await?;
    writer.flush().await?;
    Ok(())
}

/// Build an empty `UBUS_MSG_HELLO` frame (useful for mock `ubusd` testing).
pub fn build_hello(peer: u32) -> UbusFrame {
    let blob = BlobBuf::new().finish().expect("empty root blob fits");
    UbusFrame {
        hdr: UbusMsgHdr::new(UBUS_MSG_HELLO, 0, peer),
        blob,
    }
}

/// Build a `UBUS_MSG_ADD_OBJECT` registration frame.
pub fn build_add_object(
    seq: u16,
    object_name: &str,
    methods: &[MethodSpec],
) -> Result<UbusFrame, UbusError> {
    let sig_bytes = encode_signature(methods)?;
    let mut buf = BlobBuf::new();
    buf.put_string(UBUS_ATTR_OBJPATH, object_name)?;
    buf.put_nested(UBUS_ATTR_SIGNATURE, &sig_bytes)?;
    Ok(UbusFrame {
        hdr: UbusMsgHdr::new(UBUS_MSG_ADD_OBJECT, seq, 0),
        blob: buf.finish()?,
    })
}

/// Build a `UBUS_MSG_LOOKUP` request frame.
pub fn build_lookup(seq: u16, object_name: &str) -> Result<UbusFrame, UbusError> {
    let mut buf = BlobBuf::new();
    buf.put_string(UBUS_ATTR_OBJPATH, object_name)?;
    Ok(UbusFrame {
        hdr: UbusMsgHdr::new(UBUS_MSG_LOOKUP, seq, 0),
        blob: buf.finish()?,
    })
}

/// Build a `UBUS_MSG_INVOKE` request frame.
pub fn build_invoke(
    seq: u16,
    obj_id: u32,
    method: &str,
    params: &Value,
) -> Result<UbusFrame, UbusError> {
    let data_bytes = encode_json_to_blobmsg_entries(params)?;
    let mut buf = BlobBuf::new();
    buf.put_u32(UBUS_ATTR_OBJID, obj_id)?;
    buf.put_string(UBUS_ATTR_METHOD, method)?;
    buf.put_nested(UBUS_ATTR_DATA, &data_bytes)?;
    Ok(UbusFrame {
        hdr: UbusMsgHdr::new(UBUS_MSG_INVOKE, seq, 0),
        blob: buf.finish()?,
    })
}

/// Build a `UBUS_MSG_DATA` reply frame for an incoming `UBUS_MSG_INVOKE`.
pub fn build_data_reply(
    seq: u16,
    peer: u32,
    obj_id: u32,
    data: &Value,
) -> Result<UbusFrame, UbusError> {
    let data_bytes = encode_json_to_blobmsg_entries(data)?;
    let mut buf = BlobBuf::new();
    buf.put_u32(UBUS_ATTR_OBJID, obj_id)?;
    buf.put_nested(UBUS_ATTR_DATA, &data_bytes)?;
    Ok(UbusFrame {
        hdr: UbusMsgHdr::new(UBUS_MSG_DATA, seq, peer),
        blob: buf.finish()?,
    })
}

/// Build a `UBUS_MSG_STATUS` frame.
pub fn build_status(
    seq: u16,
    peer: u32,
    status: u32,
    obj_id: Option<u32>,
) -> Result<UbusFrame, UbusError> {
    let mut buf = BlobBuf::new();
    buf.put_u32(UBUS_ATTR_STATUS, status)?;
    if let Some(id) = obj_id {
        buf.put_u32(UBUS_ATTR_OBJID, id)?;
    }
    Ok(UbusFrame {
        hdr: UbusMsgHdr::new(UBUS_MSG_STATUS, seq, peer),
        blob: buf.finish()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn header_big_endian_roundtrip() {
        let hdr = UbusMsgHdr::new(UBUS_MSG_INVOKE, 0x1234, 0xdead_beef);
        let raw = hdr.encode();
        assert_eq!(raw, [0x00, 0x05, 0x12, 0x34, 0xde, 0xad, 0xbe, 0xef]);
        assert_eq!(UbusMsgHdr::decode(&raw), hdr);
    }

    #[test]
    fn frame_enforces_ubus_max_msglen_on_encode_and_decode() {
        // Payloads larger than the legacy 64 KiB limit (e.g. ~80 KiB snapshots) now succeed.
        let large_str = "b".repeat(80 * 1024);
        let large_reply =
            build_data_reply(1, 2, 3, &json!({ "snapshot": large_str })).expect("80 KiB fits");
        assert!(large_reply.blob.len() > 65_536);
        let large_wire = large_reply.encode().expect("80 KiB frame encodes");
        let large_decoded = UbusFrame::decode(&large_wire).expect("80 KiB frame decodes");
        assert_eq!(large_decoded, large_reply);

        // Exact 1 MiB limit succeeds on encode and decode.
        let mut exact_blob = vec![0u8; UBUS_MAX_MSGLEN];
        exact_blob[0..4].copy_from_slice(&(UBUS_MAX_MSGLEN as u32).to_be_bytes());
        let exact_frame = UbusFrame {
            hdr: UbusMsgHdr::new(UBUS_MSG_DATA, 1, 2),
            blob: exact_blob,
        };
        let encoded = exact_frame.encode().expect("exact UBUS_MAX_MSGLEN fits");
        let decoded = UbusFrame::decode(&encoded).expect("exact UBUS_MAX_MSGLEN decodes");
        assert_eq!(decoded.blob.len(), UBUS_MAX_MSGLEN);

        // Over 1 MiB limit fails cleanly on encode.
        let mut over_blob = vec![0u8; UBUS_MAX_MSGLEN + 4];
        over_blob[0..4].copy_from_slice(&((UBUS_MAX_MSGLEN + 4) as u32).to_be_bytes());
        let over_frame = UbusFrame {
            hdr: UbusMsgHdr::new(UBUS_MSG_DATA, 1, 2),
            blob: over_blob,
        };
        assert!(matches!(
            over_frame.encode(),
            Err(UbusError::MessageTooLarge {
                len,
                max: UBUS_MAX_MSGLEN
            }) if len == UBUS_MAX_MSGLEN + 4
        ));

        // Oversized header (> 1 MiB) on decode fails cleanly without panicking.
        let mut bad_wire = Vec::with_capacity(12);
        bad_wire.extend_from_slice(&UbusMsgHdr::new(UBUS_MSG_DATA, 1, 2).encode());
        bad_wire.extend_from_slice(&((UBUS_MAX_MSGLEN + 4) as u32).to_be_bytes());
        assert!(matches!(
            UbusFrame::decode(&bad_wire),
            Err(UbusError::MessageTooLarge {
                len,
                max: UBUS_MAX_MSGLEN
            }) if len == UBUS_MAX_MSGLEN + 4
        ));

        // Oversized JSON payload (> 1 MiB) fails in build_data_reply cleanly.
        let huge = json!({ "big": "a".repeat(UBUS_MAX_MSGLEN) });
        assert!(matches!(
            build_data_reply(1, 2, 3, &huge),
            Err(UbusError::MessageTooLarge {
                max: UBUS_MAX_MSGLEN,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn read_frame_rejects_oversized_header_without_allocating() {
        let over_len = UBUS_MAX_MSGLEN + 1024;
        let (mut client, mut server) = tokio::io::duplex(64);
        let mut prefix = Vec::with_capacity(12);
        prefix.extend_from_slice(&UbusMsgHdr::new(UBUS_MSG_DATA, 7, 9).encode());
        prefix.extend_from_slice(&(over_len as u32).to_be_bytes());
        client.write_all(&prefix).await.unwrap();
        drop(client);

        let err = read_frame(&mut server).await.unwrap_err();
        assert!(matches!(
            err,
            UbusError::MessageTooLarge {
                len,
                max: UBUS_MAX_MSGLEN
            } if len == over_len
        ));
    }
}
