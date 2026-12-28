//! OpenWrt `libubox` `blob_attr` and extended `blobmsg` binary codec.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};

use crate::server::MethodSpec;
use crate::wire::UBUS_MAX_MSGLEN;
use crate::UbusError;

/// Bit 31 of `blob_attr.id_len` marks an extended (`blobmsg`) attribute.
pub const BLOB_ATTR_EXTENDED: u32 = 0x8000_0000;
/// Bits 24..30 of `blob_attr.id_len` hold the attribute ID or `BlobMsgType`.
pub const BLOB_ATTR_ID_MASK: u32 = 0x7f00_0000;
/// Bits 0..23 of `blob_attr.id_len` hold the unpadded byte length (including the 4-byte header).
pub const BLOB_ATTR_LEN_MASK: u32 = 0x00ff_ffff;

/// Guard against stack overflow on hostile deeply nested blobs.
const MAX_NESTING_DEPTH: usize = 64;

/// Align `n` up to a 4-byte boundary.
#[inline]
pub const fn pad4(n: usize) -> usize {
    (n + 3) & !3
}

/// `libubox` `enum blobmsg_type`.
///
/// Note that `BLOBMSG_TYPE_BOOL` is an alias for `BLOBMSG_TYPE_INT8` (7) with
/// a 1-byte `0`/`1` payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum BlobMsgType {
    Unspec = 0,
    Array = 1,
    Table = 2,
    String = 3,
    Int64 = 4,
    Int32 = 5,
    Int16 = 6,
    Int8 = 7,
    Double = 8,
}

impl BlobMsgType {
    /// Alias matching `libubox`'s `BLOBMSG_TYPE_BOOL == BLOBMSG_TYPE_INT8`.
    pub const BOOL: Self = Self::Int8;
}

impl TryFrom<u8> for BlobMsgType {
    type Error = UbusError;

    fn try_from(v: u8) -> Result<Self, Self::Error> {
        match v {
            0 => Ok(Self::Unspec),
            1 => Ok(Self::Array),
            2 => Ok(Self::Table),
            3 => Ok(Self::String),
            4 => Ok(Self::Int64),
            5 => Ok(Self::Int32),
            6 => Ok(Self::Int16),
            7 => Ok(Self::Int8),
            8 => Ok(Self::Double),
            other => Err(UbusError::InvalidBlob(format!(
                "unknown blobmsg type: {other}"
            ))),
        }
    }
}

/// Builder for a root `struct blob_attr` container holding plain `UBUS_ATTR_*` children.
#[derive(Debug, Default)]
pub struct BlobBuf {
    buf: Vec<u8>,
}

impl BlobBuf {
    /// Create a new root `blob_attr` container (id = 0).
    pub fn new() -> Self {
        let mut buf = Vec::with_capacity(64);
        // Placeholder for the 4-byte root `blob_attr.id_len`.
        buf.extend_from_slice(&[0u8; 4]);
        Self { buf }
    }

    /// Append a plain (non-extended) `blob_attr` child padded to 4 bytes.
    pub fn put_raw(&mut self, id: u8, payload: &[u8]) -> Result<(), UbusError> {
        let raw_len = 4usize
            .checked_add(payload.len())
            .ok_or_else(|| UbusError::InvalidBlob("blob attribute length overflow".into()))?;
        let padded_len = pad4(raw_len);
        let new_total = self
            .buf
            .len()
            .checked_add(padded_len)
            .ok_or_else(|| UbusError::InvalidBlob("blob buffer length overflow".into()))?;
        if new_total > UBUS_MAX_MSGLEN {
            return Err(UbusError::MessageTooLarge {
                len: new_total,
                max: UBUS_MAX_MSGLEN,
            });
        }
        let id_len = (((id & 0x7f) as u32) << 24) | (raw_len as u32 & BLOB_ATTR_LEN_MASK);
        self.buf.extend_from_slice(&id_len.to_be_bytes());
        self.buf.extend_from_slice(payload);
        let pad = padded_len - raw_len;
        if pad > 0 {
            self.buf.resize(self.buf.len() + pad, 0);
        }
        Ok(())
    }

    pub fn put_u32(&mut self, id: u8, val: u32) -> Result<(), UbusError> {
        self.put_raw(id, &val.to_be_bytes())
    }

    pub fn put_i32(&mut self, id: u8, val: i32) -> Result<(), UbusError> {
        self.put_raw(id, &val.to_be_bytes())
    }

    pub fn put_u8(&mut self, id: u8, val: u8) -> Result<(), UbusError> {
        self.put_raw(id, &[val])
    }

    /// Append a NUL-terminated UTF-8 string attribute (`BLOB_ATTR_STRING`).
    pub fn put_string(&mut self, id: u8, s: &str) -> Result<(), UbusError> {
        let raw_len = 4usize
            .checked_add(s.len())
            .and_then(|n| n.checked_add(1))
            .ok_or_else(|| UbusError::InvalidBlob("string attribute length overflow".into()))?;
        let padded_len = pad4(raw_len);
        let new_total = self
            .buf
            .len()
            .checked_add(padded_len)
            .ok_or_else(|| UbusError::InvalidBlob("blob buffer length overflow".into()))?;
        if new_total > UBUS_MAX_MSGLEN {
            return Err(UbusError::MessageTooLarge {
                len: new_total,
                max: UBUS_MAX_MSGLEN,
            });
        }
        let id_len = (((id & 0x7f) as u32) << 24) | (raw_len as u32 & BLOB_ATTR_LEN_MASK);
        self.buf.extend_from_slice(&id_len.to_be_bytes());
        self.buf.extend_from_slice(s.as_bytes());
        self.buf.push(0);
        let pad = padded_len - raw_len;
        if pad > 0 {
            self.buf.resize(self.buf.len() + pad, 0);
        }
        Ok(())
    }

    /// Append a nested container (`BLOB_ATTR_NESTED`) whose payload is pre-encoded child attrs.
    pub fn put_nested(&mut self, id: u8, children: &[u8]) -> Result<(), UbusError> {
        self.put_raw(id, children)
    }

    /// Finalize the root `blob_attr` header and return the wire bytes.
    pub fn finish(mut self) -> Result<Vec<u8>, UbusError> {
        let total = self.buf.len();
        if total > UBUS_MAX_MSGLEN {
            return Err(UbusError::MessageTooLarge {
                len: total,
                max: UBUS_MAX_MSGLEN,
            });
        }
        let root_hdr = (total as u32) & BLOB_ATTR_LEN_MASK;
        self.buf[0..4].copy_from_slice(&root_hdr.to_be_bytes());
        Ok(self.buf)
    }
}

/// Zero-copy view of a parsed plain `blob_attr`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlobAttr<'a> {
    pub id: u8,
    pub extended: bool,
    pub payload: &'a [u8],
}

impl<'a> BlobAttr<'a> {
    pub fn as_u32(&self) -> Result<u32, UbusError> {
        if self.payload.len() != 4 {
            return Err(UbusError::InvalidBlob(format!(
                "expected 4-byte u32 for attr {}, got {} bytes",
                self.id,
                self.payload.len()
            )));
        }
        Ok(u32::from_be_bytes([
            self.payload[0],
            self.payload[1],
            self.payload[2],
            self.payload[3],
        ]))
    }

    pub fn as_i32(&self) -> Result<i32, UbusError> {
        self.as_u32().map(|v| v as i32)
    }

    pub fn as_u8(&self) -> Result<u8, UbusError> {
        if self.payload.is_empty() {
            return Err(UbusError::InvalidBlob(format!(
                "expected 1-byte u8 for attr {}, got empty payload",
                self.id
            )));
        }
        Ok(self.payload[0])
    }

    pub fn as_str(&self) -> Result<&'a str, UbusError> {
        let bytes = match self.payload.last() {
            Some(&0) => &self.payload[..self.payload.len() - 1],
            _ => self.payload,
        };
        std::str::from_utf8(bytes)
            .map_err(|e| UbusError::InvalidBlob(format!("invalid UTF-8 in attr {}: {e}", self.id)))
    }
}

/// Validate a root `blob_attr` slice and return `(root_id, payload)`.
pub fn parse_root_blob(bytes: &[u8]) -> Result<(u8, &[u8]), UbusError> {
    if bytes.len() < 4 {
        return Err(UbusError::InvalidBlob(
            "root blob shorter than 4-byte header".into(),
        ));
    }
    let id_len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let raw_len = (id_len & BLOB_ATTR_LEN_MASK) as usize;
    if raw_len < 4 {
        return Err(UbusError::InvalidBlob(format!(
            "root blob raw_len {raw_len} < 4"
        )));
    }
    if raw_len > UBUS_MAX_MSGLEN {
        return Err(UbusError::MessageTooLarge {
            len: raw_len,
            max: UBUS_MAX_MSGLEN,
        });
    }
    if raw_len > bytes.len() {
        return Err(UbusError::InvalidBlob(format!(
            "root blob truncated: header claims {raw_len} bytes, buffer has {}",
            bytes.len()
        )));
    }
    let id = ((id_len & BLOB_ATTR_ID_MASK) >> 24) as u8;
    Ok((id, &bytes[4..raw_len]))
}

/// Parse all sibling `blob_attr` items inside a container payload.
pub fn parse_attrs(mut data: &[u8]) -> Result<Vec<BlobAttr<'_>>, UbusError> {
    let mut attrs = Vec::new();
    while !data.is_empty() {
        if data.len() < 4 {
            return Err(UbusError::InvalidBlob(
                "truncated blob_attr header inside container".into(),
            ));
        }
        let id_len = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
        let extended = (id_len & BLOB_ATTR_EXTENDED) != 0;
        let id = ((id_len & BLOB_ATTR_ID_MASK) >> 24) as u8;
        let raw_len = (id_len & BLOB_ATTR_LEN_MASK) as usize;
        if raw_len < 4 {
            return Err(UbusError::InvalidBlob(format!(
                "child blob_attr raw_len {raw_len} < 4"
            )));
        }
        if raw_len > data.len() {
            return Err(UbusError::InvalidBlob(format!(
                "child blob_attr truncated: claims {raw_len} bytes, {} remain",
                data.len()
            )));
        }
        attrs.push(BlobAttr {
            id,
            extended,
            payload: &data[4..raw_len],
        });
        let step = pad4(raw_len);
        if step > data.len() {
            // Only the final attribute may omit trailing padding if sent by a non-standard peer.
            break;
        }
        data = &data[step..];
    }
    Ok(attrs)
}

/// Encode a single extended `blobmsg` attribute into `out` (with 4-byte trailing padding).
pub fn encode_blobmsg_attr(
    out: &mut Vec<u8>,
    blob_type: BlobMsgType,
    name: &str,
    value_payload: &[u8],
) -> Result<(), UbusError> {
    let namelen = u16::try_from(name.len())
        .map_err(|_| UbusError::InvalidBlob("blobmsg name exceeds u16::MAX".into()))?;
    // blobmsg_hdr: 2-byte BE namelen + name + NUL + zero pad to 4-byte boundary.
    let hdr_unpadded = 2 + name.len() + 1;
    let hdr_len = pad4(hdr_unpadded);
    let raw_len = 4usize
        .checked_add(hdr_len)
        .and_then(|n| n.checked_add(value_payload.len()))
        .ok_or_else(|| UbusError::InvalidBlob("blobmsg length overflow".into()))?;
    let padded_len = pad4(raw_len);
    let new_total = out
        .len()
        .checked_add(padded_len)
        .ok_or_else(|| UbusError::InvalidBlob("blobmsg buffer overflow".into()))?;
    if new_total > UBUS_MAX_MSGLEN {
        return Err(UbusError::MessageTooLarge {
            len: new_total,
            max: UBUS_MAX_MSGLEN,
        });
    }

    let id_len =
        ((blob_type as u32) << 24) | BLOB_ATTR_EXTENDED | (raw_len as u32 & BLOB_ATTR_LEN_MASK);
    out.extend_from_slice(&id_len.to_be_bytes());
    out.extend_from_slice(&namelen.to_be_bytes());
    out.extend_from_slice(name.as_bytes());
    out.push(0);
    let hdr_pad = hdr_len - hdr_unpadded;
    if hdr_pad > 0 {
        out.resize(out.len() + hdr_pad, 0);
    }
    out.extend_from_slice(value_payload);
    let val_pad = padded_len - raw_len;
    if val_pad > 0 {
        out.resize(out.len() + val_pad, 0);
    }
    Ok(())
}

/// Encode a JSON object (or `Value::Null` as empty) into concatenated top-level `blobmsg`
/// entries suitable for the payload of `UBUS_ATTR_DATA`.
pub fn encode_json_to_blobmsg_entries(val: &Value) -> Result<Vec<u8>, UbusError> {
    let mut out = Vec::new();
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                encode_json_field(&mut out, k, v, 0)?;
            }
            Ok(out)
        }
        Value::Null => Ok(out),
        _ => Err(UbusError::InvalidBlob(
            "top-level ubus UBUS_ATTR_DATA payload must be a JSON object or null".into(),
        )),
    }
}

fn encode_json_field(
    out: &mut Vec<u8>,
    name: &str,
    val: &Value,
    depth: usize,
) -> Result<(), UbusError> {
    if depth > MAX_NESTING_DEPTH {
        return Err(UbusError::InvalidBlob(format!(
            "blobmsg nesting depth exceeds {MAX_NESTING_DEPTH}"
        )));
    }
    match val {
        Value::Null => encode_blobmsg_attr(out, BlobMsgType::Unspec, name, &[]),
        Value::Bool(b) => encode_blobmsg_attr(out, BlobMsgType::Int8, name, &[u8::from(*b)]),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if let Ok(i32_val) = i32::try_from(i) {
                    encode_blobmsg_attr(out, BlobMsgType::Int32, name, &i32_val.to_be_bytes())
                } else {
                    encode_blobmsg_attr(out, BlobMsgType::Int64, name, &i.to_be_bytes())
                }
            } else if let Some(u) = n.as_u64() {
                if let Ok(i32_val) = i32::try_from(u) {
                    encode_blobmsg_attr(out, BlobMsgType::Int32, name, &i32_val.to_be_bytes())
                } else {
                    encode_blobmsg_attr(out, BlobMsgType::Int64, name, &(u as i64).to_be_bytes())
                }
            } else if let Some(f) = n.as_f64() {
                encode_blobmsg_attr(out, BlobMsgType::Double, name, &f.to_be_bytes())
            } else {
                Err(UbusError::InvalidBlob(format!(
                    "unrepresentable JSON number for field '{name}'"
                )))
            }
        }
        Value::String(s) => {
            let mut payload = Vec::with_capacity(s.len() + 1);
            payload.extend_from_slice(s.as_bytes());
            payload.push(0);
            encode_blobmsg_attr(out, BlobMsgType::String, name, &payload)
        }
        Value::Array(arr) => {
            let mut children = Vec::new();
            for item in arr {
                // Array elements carry namelen = 0 -> [0x00, 0x00, 0x00, 0x00].
                encode_json_field(&mut children, "", item, depth + 1)?;
            }
            encode_blobmsg_attr(out, BlobMsgType::Array, name, &children)
        }
        Value::Object(map) => {
            let mut children = Vec::new();
            for (k, v) in map {
                encode_json_field(&mut children, k, v, depth + 1)?;
            }
            encode_blobmsg_attr(out, BlobMsgType::Table, name, &children)
        }
    }
}

/// Decode a concatenated sequence of `blobmsg` entries (e.g., `UBUS_ATTR_DATA`) into a JSON object.
pub fn decode_blobmsg_table(data: &[u8]) -> Result<Value, UbusError> {
    decode_blobmsg_table_depth(data, 0)
}

fn decode_blobmsg_table_depth(mut data: &[u8], depth: usize) -> Result<Value, UbusError> {
    if depth > MAX_NESTING_DEPTH {
        return Err(UbusError::InvalidBlob(format!(
            "blobmsg nesting depth exceeds {MAX_NESTING_DEPTH}"
        )));
    }
    let mut map = Map::new();
    while !data.is_empty() {
        let (name, val, consumed) = decode_one_blobmsg(data, depth)?;
        map.insert(name, val);
        data = &data[consumed..];
    }
    Ok(Value::Object(map))
}

fn decode_blobmsg_array_depth(mut data: &[u8], depth: usize) -> Result<Value, UbusError> {
    if depth > MAX_NESTING_DEPTH {
        return Err(UbusError::InvalidBlob(format!(
            "blobmsg nesting depth exceeds {MAX_NESTING_DEPTH}"
        )));
    }
    let mut items = Vec::new();
    while !data.is_empty() {
        let (_name, val, consumed) = decode_one_blobmsg(data, depth)?;
        items.push(val);
        data = &data[consumed..];
    }
    Ok(Value::Array(items))
}

fn decode_one_blobmsg(data: &[u8], depth: usize) -> Result<(String, Value, usize), UbusError> {
    if data.len() < 4 {
        return Err(UbusError::InvalidBlob(
            "truncated blobmsg attribute header".into(),
        ));
    }
    let id_len = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
    if (id_len & BLOB_ATTR_EXTENDED) == 0 {
        return Err(UbusError::InvalidBlob(
            "expected extended blobmsg attribute (bit 31 set)".into(),
        ));
    }
    let type_byte = ((id_len & BLOB_ATTR_ID_MASK) >> 24) as u8;
    let blob_type = BlobMsgType::try_from(type_byte)?;
    let raw_len = (id_len & BLOB_ATTR_LEN_MASK) as usize;
    if raw_len < 4 {
        return Err(UbusError::InvalidBlob(format!(
            "blobmsg raw_len {raw_len} < 4"
        )));
    }
    if raw_len > data.len() {
        return Err(UbusError::InvalidBlob(format!(
            "blobmsg truncated: claims {raw_len} bytes, {} remain",
            data.len()
        )));
    }
    let payload = &data[4..raw_len];
    if payload.len() < 4 {
        return Err(UbusError::InvalidBlob(
            "blobmsg payload shorter than 4-byte blobmsg_hdr".into(),
        ));
    }
    let namelen = u16::from_be_bytes([payload[0], payload[1]]) as usize;
    let hdr_len = pad4(2 + namelen + 1);
    if hdr_len > payload.len() {
        return Err(UbusError::InvalidBlob(format!(
            "blobmsg header length {hdr_len} exceeds payload length {}",
            payload.len()
        )));
    }
    if payload[2 + namelen] != 0 {
        return Err(UbusError::InvalidBlob(
            "blobmsg name is not NUL-terminated".into(),
        ));
    }
    let name = std::str::from_utf8(&payload[2..2 + namelen])
        .map_err(|e| UbusError::InvalidBlob(format!("invalid UTF-8 blobmsg name: {e}")))?
        .to_owned();
    let val_bytes = &payload[hdr_len..];

    let value = match blob_type {
        BlobMsgType::Unspec => Value::Null,
        BlobMsgType::Array => decode_blobmsg_array_depth(val_bytes, depth + 1)?,
        BlobMsgType::Table => decode_blobmsg_table_depth(val_bytes, depth + 1)?,
        BlobMsgType::String => {
            let s_bytes = match val_bytes.last() {
                Some(&0) => &val_bytes[..val_bytes.len() - 1],
                _ => val_bytes,
            };
            let s = std::str::from_utf8(s_bytes).map_err(|e| {
                UbusError::InvalidBlob(format!("invalid UTF-8 blobmsg string '{name}': {e}"))
            })?;
            Value::String(s.to_owned())
        }
        BlobMsgType::Int8 => {
            if val_bytes.len() != 1 {
                return Err(UbusError::InvalidBlob(format!(
                    "blobmsg int8/bool '{name}' expected 1 byte, got {}",
                    val_bytes.len()
                )));
            }
            // In libubox blobmsg_json, BLOBMSG_TYPE_BOOL == BLOBMSG_TYPE_INT8.
            Value::Bool(val_bytes[0] != 0)
        }
        BlobMsgType::Int16 => {
            if val_bytes.len() != 2 {
                return Err(UbusError::InvalidBlob(format!(
                    "blobmsg int16 '{name}' expected 2 bytes, got {}",
                    val_bytes.len()
                )));
            }
            let v = i16::from_be_bytes([val_bytes[0], val_bytes[1]]);
            Value::Number(Number::from(v))
        }
        BlobMsgType::Int32 => {
            if val_bytes.len() != 4 {
                return Err(UbusError::InvalidBlob(format!(
                    "blobmsg int32 '{name}' expected 4 bytes, got {}",
                    val_bytes.len()
                )));
            }
            let v = i32::from_be_bytes([val_bytes[0], val_bytes[1], val_bytes[2], val_bytes[3]]);
            Value::Number(Number::from(v))
        }
        BlobMsgType::Int64 => {
            if val_bytes.len() != 8 {
                return Err(UbusError::InvalidBlob(format!(
                    "blobmsg int64 '{name}' expected 8 bytes, got {}",
                    val_bytes.len()
                )));
            }
            let v = i64::from_be_bytes([
                val_bytes[0],
                val_bytes[1],
                val_bytes[2],
                val_bytes[3],
                val_bytes[4],
                val_bytes[5],
                val_bytes[6],
                val_bytes[7],
            ]);
            Value::Number(Number::from(v))
        }
        BlobMsgType::Double => {
            if val_bytes.len() != 8 {
                return Err(UbusError::InvalidBlob(format!(
                    "blobmsg double '{name}' expected 8 bytes, got {}",
                    val_bytes.len()
                )));
            }
            let v = f64::from_be_bytes([
                val_bytes[0],
                val_bytes[1],
                val_bytes[2],
                val_bytes[3],
                val_bytes[4],
                val_bytes[5],
                val_bytes[6],
                val_bytes[7],
            ]);
            Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
        }
    };

    let step = pad4(raw_len).min(data.len());
    Ok((name, value, step))
}

/// Encode `UBUS_ATTR_SIGNATURE` payload for `UBUS_MSG_ADD_OBJECT`.
///
/// Each method becomes a `BLOBMSG_TYPE_TABLE` named `method.name`, whose children
/// are `BLOBMSG_TYPE_INT32` attributes mapping each parameter name to its
/// `BlobMsgType as i32`. Always auto-injects `("ubus_rpc_session", BlobMsgType::String)`
/// if not already present so LuCI/rpcd `/ubus` HTTP calls work seamlessly.
pub fn encode_signature(methods: &[MethodSpec]) -> Result<Vec<u8>, UbusError> {
    let mut sig = Vec::new();
    for method in methods {
        let mut method_params = Vec::new();
        let mut has_rpc_session = false;
        for (param_name, param_type) in &method.params {
            if param_name == "ubus_rpc_session" {
                has_rpc_session = true;
            }
            let type_val = (*param_type as u8) as i32;
            encode_blobmsg_attr(
                &mut method_params,
                BlobMsgType::Int32,
                param_name,
                &type_val.to_be_bytes(),
            )?;
        }
        if !has_rpc_session {
            let string_type = (BlobMsgType::String as u8) as i32;
            encode_blobmsg_attr(
                &mut method_params,
                BlobMsgType::Int32,
                "ubus_rpc_session",
                &string_type.to_be_bytes(),
            )?;
        }
        encode_blobmsg_attr(&mut sig, BlobMsgType::Table, &method.name, &method_params)?;
    }
    Ok(sig)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blobmsg_full_roundtrip_all_types_and_containers() {
        let input = json!({
            "empty_arr": [],
            "empty_tbl": {},
            "str_ascii": "hello ubus",
            "str_cjk": "路由器状态监控·测试🚀",
            "flag_t": true,
            "flag_f": false,
            "i32_pos": 42,
            "i32_neg": -2_147_483_648_i64,
            "i32_zero": 0,
            "i64_big": 9_000_000_000_i64,
            "i64_neg": -9_000_000_000_i64,
            "dbl": 12.3456_f64,
            "nil": null,
            "nested": {
                "list": [
                    1,
                    "two",
                    true,
                    [],
                    {},
                    {"k": "v", "cjk": "你好"}
                ],
                "sub": {
                    "empty_inner_arr": [],
                    "empty_inner_tbl": {}
                }
            }
        });

        let encoded = encode_json_to_blobmsg_entries(&input).expect("encode");
        assert_eq!(encoded.len() % 4, 0, "encoded blobmsg must be 4-byte aligned");

        let decoded = decode_blobmsg_table(&encoded).expect("decode");
        assert_eq!(decoded, input);

        // Explicitly confirm empty Array [] != empty Table {}
        assert!(decoded["empty_arr"].is_array());
        assert_eq!(decoded["empty_arr"].as_array().unwrap().len(), 0);
        assert!(decoded["empty_tbl"].is_object());
        assert_eq!(decoded["empty_tbl"].as_object().unwrap().len(), 0);
    }

    #[test]
    fn blobmsg_4byte_alignment_odd_length_names_and_strings() {
        let input = json!({
            "a": "a",
            "ab": "ab",
            "abc": "abc",
            "abcd": "abcd",
            "abcde": "abcde",
            "empty": ""
        });
        let encoded = encode_json_to_blobmsg_entries(&input).expect("encode");
        assert_eq!(encoded.len() % 4, 0);
        let decoded = decode_blobmsg_table(&encoded).expect("decode");
        assert_eq!(decoded, input);

        // Check exact wire layout for each single field length mod 4:
        // "a" -> hdr_len = pad4(2+1+1) = 4; val = "a\0" (2 bytes); raw_len = 4+4+2 = 10; pad4 = 12
        let mut single = Vec::new();
        encode_blobmsg_attr(&mut single, BlobMsgType::String, "a", b"a\0").unwrap();
        assert_eq!(single.len(), 12);
        let id_len = u32::from_be_bytes([single[0], single[1], single[2], single[3]]);
        assert_eq!(id_len, ((BlobMsgType::String as u32) << 24) | BLOB_ATTR_EXTENDED | 10);
        assert_eq!(&single[4..8], &[0x00, 0x01, b'a', 0x00]);
        assert_eq!(&single[8..12], &[b'a', 0x00, 0x00, 0x00]);

        // "ab" -> hdr_len = pad4(2+2+1) = 8; val = "ab\0" (3 bytes); raw_len = 4+8+3 = 15; pad4 = 16
        let mut single_ab = Vec::new();
        encode_blobmsg_attr(&mut single_ab, BlobMsgType::String, "ab", b"ab\0").unwrap();
        assert_eq!(single_ab.len(), 16);
        assert_eq!(
            &single_ab[4..12],
            &[0x00, 0x02, b'a', b'b', 0x00, 0x00, 0x00, 0x00]
        );
        assert_eq!(&single_ab[12..16], &[b'a', b'b', 0x00, 0x00]);

        // "abc" -> hdr_len = pad4(2+3+1) = 8; val = "abc\0" (4 bytes); raw_len = 4+8+4 = 16; pad4 = 16
        let mut single_abc = Vec::new();
        encode_blobmsg_attr(&mut single_abc, BlobMsgType::String, "abc", b"abc\0").unwrap();
        assert_eq!(single_abc.len(), 16);
        assert_eq!(
            &single_abc[4..12],
            &[0x00, 0x03, b'a', b'b', b'c', 0x00, 0x00, 0x00]
        );
        assert_eq!(&single_abc[12..16], b"abc\0");

        // "abcd" -> hdr_len = pad4(2+4+1) = 8; val = "abcd\0" (5 bytes); raw_len = 4+8+5 = 17; pad4 = 20
        let mut single_abcd = Vec::new();
        encode_blobmsg_attr(&mut single_abcd, BlobMsgType::String, "abcd", b"abcd\0").unwrap();
        assert_eq!(single_abcd.len(), 20);
        assert_eq!(
            &single_abcd[4..12],
            &[0x00, 0x04, b'a', b'b', b'c', b'd', 0x00, 0x00]
        );
        assert_eq!(&single_abcd[12..20], &[b'a', b'b', b'c', b'd', 0x00, 0, 0, 0]);
    }

    #[test]
    fn array_element_header_is_four_zero_bytes() {
        let mut elem = Vec::new();
        encode_blobmsg_attr(&mut elem, BlobMsgType::Int32, "", &7i32.to_be_bytes()).unwrap();
        assert_eq!(&elem[4..8], &[0x00, 0x00, 0x00, 0x00]);
        assert_eq!(&elem[8..12], &7i32.to_be_bytes());
    }

    #[test]
    fn int16_decodes_to_number() {
        let mut buf = Vec::new();
        encode_blobmsg_attr(&mut buf, BlobMsgType::Int16, "port", &8622i16.to_be_bytes()).unwrap();
        let decoded = decode_blobmsg_table(&buf).unwrap();
        assert_eq!(decoded, json!({"port": 8622}));
    }

    #[test]
    fn signature_encodes_types_and_auto_injects_ubus_rpc_session() {
        let methods = vec![
            MethodSpec {
                name: "status".into(),
                params: vec![
                    ("verbose".into(), BlobMsgType::Int8),
                    ("limit".into(), BlobMsgType::Int32),
                    ("tags".into(), BlobMsgType::Array),
                    ("filter".into(), BlobMsgType::Table),
                ],
            },
            MethodSpec {
                name: "explicit_session".into(),
                params: vec![
                    ("ubus_rpc_session".into(), BlobMsgType::String),
                    ("score".into(), BlobMsgType::Double),
                    ("bytes".into(), BlobMsgType::Int64),
                ],
            },
        ];

        let raw_sig = encode_signature(&methods).expect("encode signature");
        let decoded = decode_blobmsg_table(&raw_sig).expect("decode signature");

        assert_eq!(
            decoded,
            json!({
                "status": {
                    "verbose": BlobMsgType::Int8 as i32,
                    "limit": BlobMsgType::Int32 as i32,
                    "tags": BlobMsgType::Array as i32,
                    "filter": BlobMsgType::Table as i32,
                    "ubus_rpc_session": BlobMsgType::String as i32
                },
                "explicit_session": {
                    "ubus_rpc_session": BlobMsgType::String as i32,
                    "score": BlobMsgType::Double as i32,
                    "bytes": BlobMsgType::Int64 as i32
                }
            })
        );

        // Verify no duplicate ubus_rpc_session attribute was emitted in explicit_session.
        let top_attrs = parse_attrs(&raw_sig).unwrap();
        assert_eq!(top_attrs.len(), 2);
        // Second method's table payload starts after its 4-byte blobmsg_hdr + aligned name ("explicit_session" = 16 -> pad4(2+16+1) = 20).
        let explicit_children = &top_attrs[1].payload[pad4(2 + "explicit_session".len() + 1)..];
        let param_attrs = parse_attrs(explicit_children).unwrap();
        assert_eq!(param_attrs.len(), 3, "ubus_rpc_session must not be duplicated");
    }

    #[test]
    fn blob_encode_enforces_ubus_max_msglen() {
        // Payloads > 64 KiB (e.g. ~80 KiB) now encode and decode cleanly within the 1 MiB limit.
        let large_val = "x".repeat(80 * 1024);
        let large = json!({ "data": large_val });
        let encoded = encode_json_to_blobmsg_entries(&large).expect("80 KiB blobmsg encodes");
        assert!(encoded.len() > 65_536);
        let decoded = decode_blobmsg_table(&encoded).expect("80 KiB blobmsg decodes");
        assert_eq!(decoded, large);

        let mut ok_buf = BlobBuf::new();
        ok_buf
            .put_nested(7, &encoded)
            .expect("80 KiB nested attr fits in BlobBuf");
        let root_bytes = ok_buf.finish().expect("80 KiB root blob finishes");
        let (_root_id, root_payload) = parse_root_blob(&root_bytes).expect("80 KiB root parses");
        assert_eq!(root_payload.len(), root_bytes.len() - 4);

        // Payloads > 1 MiB (UBUS_MAX_MSGLEN) fail cleanly on encode and decode.
        let huge = json!({ "data": "x".repeat(UBUS_MAX_MSGLEN) });
        let err = encode_json_to_blobmsg_entries(&huge).unwrap_err();
        assert!(matches!(
            err,
            UbusError::MessageTooLarge {
                max: UBUS_MAX_MSGLEN,
                ..
            }
        ));

        let mut buf = BlobBuf::new();
        let err = buf.put_raw(7, &vec![0u8; UBUS_MAX_MSGLEN]).unwrap_err();
        assert!(matches!(
            err,
            UbusError::MessageTooLarge {
                max: UBUS_MAX_MSGLEN,
                ..
            }
        ));

        let over_hdr = ((UBUS_MAX_MSGLEN + 4) as u32).to_be_bytes();
        let err = parse_root_blob(&over_hdr).unwrap_err();
        assert!(matches!(
            err,
            UbusError::MessageTooLarge {
                len,
                max: UBUS_MAX_MSGLEN
            } if len == UBUS_MAX_MSGLEN + 4
        ));
    }
}
