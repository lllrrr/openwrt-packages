//! Strict `nfnetlink` / `ctnetlink` wire parser.
//!
//! Native netlink byte order is used for `nlmsghdr`/`nlattr`/`nfgenmsg`
//! headers; payload fields follow ctnetlink conventions (network byte order for
//! ports, counters, mark/id/status/timeout, IPv4/IPv6 address bytes).
//!
//! All length and padding checks are strict and total (no panics, no infinite
//! loops on `len < 4`). Unknown attributes are skipped cleanly; truncated or
//! malformed attributes return typed [`crate::Error`] values.

use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};

use crate::{Error, Result};

pub const NFNL_SUBSYS_CTNETLINK: u16 = 1;
pub const IPCTNL_MSG_CT_NEW: u8 = 0;
pub const IPCTNL_MSG_CT_GET: u8 = 1;
pub const IPCTNL_MSG_CT_DELETE: u8 = 2;

/// New/update notification message type (kernel uses CT_NEW for both; updates
/// are distinguished by `NLM_F_REPLACE` or by the tracker seeing an existing key).
pub const NFCT_MSG_NEW: u16 = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_NEW as u16;
pub const NFCT_MSG_UPDATE: u16 = NFCT_MSG_NEW;
pub const NFCT_MSG_DESTROY: u16 = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_DELETE as u16;
pub const NFCT_MSG_GET: u16 = (NFNL_SUBSYS_CTNETLINK << 8) | IPCTNL_MSG_CT_GET as u16;

pub const NLM_F_REQUEST: u16 = 0x01;
pub const NLM_F_MULTI: u16 = 0x02;
pub const NLM_F_ACK: u16 = 0x04;
pub const NLM_F_DUMP_INTR: u16 = 0x10;
pub const NLM_F_REPLACE: u16 = 0x100;
pub const NLM_F_EXCL: u16 = 0x200;
pub const NLM_F_CREATE: u16 = 0x400;
pub const NLM_F_DUMP: u16 = 0x300; // NLM_F_ROOT | NLM_F_MATCH

pub const NLMSG_ERROR: u16 = 2;
pub const NLMSG_DONE: u16 = 3;

pub const NLA_F_NESTED: u16 = 0x8000;
pub const NLA_TYPE_MASK: u16 = 0x3fff;

// ctnetlink top-level attribute types (Linux UAPI nfnetlink_conntrack.h).
pub const CTA_TUPLE_ORIG: u16 = 1;
pub const CTA_TUPLE_REPLY: u16 = 2;
pub const CTA_STATUS: u16 = 3;
pub const CTA_PROTOINFO: u16 = 4;
pub const CTA_HELP: u16 = 5;
pub const CTA_NAT_SRC: u16 = 6;
pub const CTA_TIMEOUT: u16 = 7;
pub const CTA_MARK: u16 = 8;
pub const CTA_COUNTERS_ORIG: u16 = 9;
pub const CTA_COUNTERS_REPLY: u16 = 10;
pub const CTA_USE: u16 = 11;
pub const CTA_ID: u16 = 12;
pub const CTA_ZONE: u16 = 18;

// tuple attrs.
pub const CTA_TUPLE_IP: u16 = 1;
pub const CTA_TUPLE_PROTO: u16 = 2;
pub const CTA_TUPLE_ZONE: u16 = 3;

// tuple IP attrs.
pub const CTA_IP_V4_SRC: u16 = 1;
pub const CTA_IP_V4_DST: u16 = 2;
pub const CTA_IP_V6_SRC: u16 = 3;
pub const CTA_IP_V6_DST: u16 = 4;

// tuple protocol attrs.
pub const CTA_PROTO_NUM: u16 = 1;
pub const CTA_PROTO_SRC_PORT: u16 = 2;
pub const CTA_PROTO_DST_PORT: u16 = 3;
pub const CTA_PROTO_ICMP_ID: u16 = 4;
pub const CTA_PROTO_ICMP_TYPE: u16 = 5;
pub const CTA_PROTO_ICMP_CODE: u16 = 6;
pub const CTA_PROTO_ICMPV6_ID: u16 = 7;
pub const CTA_PROTO_ICMPV6_TYPE: u16 = 8;
pub const CTA_PROTO_ICMPV6_CODE: u16 = 9;

// counters attrs.
pub const CTA_COUNTERS_PACKETS: u16 = 1;
pub const CTA_COUNTERS_BYTES: u16 = 2;
pub const CTA_COUNTERS32_PACKETS: u16 = 3;
pub const CTA_COUNTERS32_BYTES: u16 = 4;
pub const CTA_COUNTERS_PAD: u16 = 5;

// protocol info attrs.
pub const CTA_PROTOINFO_TCP: u16 = 1;
pub const CTA_PROTOINFO_TCP_STATE: u16 = 1;

pub const AF_INET: u8 = 2;
pub const AF_INET6: u8 = 10;

const MAX_ATTR_DEPTH: u8 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum IpAddr {
    V4([u8; 4]),
    V6([u8; 16]),
}

impl IpAddr {
    pub fn family(&self) -> u8 {
        match self {
            Self::V4(_) => AF_INET,
            Self::V6(_) => AF_INET6,
        }
    }

    pub fn is_v4(&self) -> bool {
        matches!(self, Self::V4(_))
    }

    pub fn is_v6(&self) -> bool {
        matches!(self, Self::V6(_))
    }

    pub fn to_std(&self) -> std::net::IpAddr {
        match self {
            Self::V4(b) => std::net::IpAddr::V4(Ipv4Addr::from(*b)),
            Self::V6(b) => std::net::IpAddr::V6(Ipv6Addr::from(*b)),
        }
    }
}

impl fmt::Display for IpAddr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::V4(b) => write!(f, "{}", Ipv4Addr::from(*b)),
            Self::V6(b) => write!(f, "{}", Ipv6Addr::from(*b)),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CtTuple {
    pub l3proto: u8,
    pub l4proto: u8,
    pub src: IpAddr,
    pub dst: IpAddr,
    pub src_port: u16,
    pub dst_port: u16,
    pub icmp_id: Option<u16>,
    pub icmp_type: Option<u8>,
    pub icmp_code: Option<u8>,
    pub zone: u16,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct CtCounters {
    pub packets: u64,
    pub bytes: u64,
}

impl CtCounters {
    pub fn new(packets: u64, bytes: u64) -> Self {
        Self { packets, bytes }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CtEntry {
    pub id: u32,
    pub family: u8,
    pub tuple_orig: CtTuple,
    pub tuple_reply: Option<CtTuple>,
    pub counters_orig: Option<CtCounters>,
    pub counters_reply: Option<CtCounters>,
    pub mark: u32,
    pub status: u32,
    pub timeout: u32,
    pub tcp_state: Option<u8>,
    pub zone: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CtEventKind {
    New,
    Update,
    Destroy,
}

impl CtEventKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Update => "update",
            Self::Destroy => "destroy",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetlinkHeader {
    pub len: u32,
    pub msg_type: u16,
    pub flags: u16,
    pub seq: u32,
    pub pid: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NfGenMsg {
    pub family: u8,
    pub version: u8,
    pub res_id: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CtMessageKind {
    New,
    Update,
    Destroy,
    Done,
    Error(i32),
    Other(u16),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CtMessage {
    pub header: NetlinkHeader,
    pub genmsg: NfGenMsg,
    pub kind: CtMessageKind,
    pub entry: Option<CtEntry>,
}

#[inline]
pub const fn nlmsg_align(len: usize) -> usize {
    (len + 3) & !3
}

#[inline]
pub const fn nla_align(len: usize) -> usize {
    (len + 3) & !3
}

#[derive(Debug, Clone, Copy)]
struct Attr<'a> {
    typ: u16,
    payload: &'a [u8],
}

fn read_ne_u16(buf: &[u8], off: usize) -> Result<u16> {
    let bytes = buf
        .get(off..off + 2)
        .ok_or(Error::Truncated("u16 field"))?;
    Ok(u16::from_ne_bytes([bytes[0], bytes[1]]))
}

fn read_ne_u32(buf: &[u8], off: usize) -> Result<u32> {
    let bytes = buf
        .get(off..off + 4)
        .ok_or(Error::Truncated("u32 field"))?;
    Ok(u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn parse_header(raw: &[u8]) -> Result<NetlinkHeader> {
    if raw.len() < 16 {
        return Err(Error::Truncated("nlmsghdr"));
    }
    Ok(NetlinkHeader {
        len: read_ne_u32(raw, 0)?,
        msg_type: read_ne_u16(raw, 4)?,
        flags: read_ne_u16(raw, 6)?,
        seq: read_ne_u32(raw, 8)?,
        pid: read_ne_u32(raw, 12)?,
    })
}

/// Parse all netlink messages in a receive/send buffer.
pub fn parse_netlink_messages(buf: &[u8]) -> Result<Vec<CtMessage>> {
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset < buf.len() {
        if buf.len() - offset < 16 {
            return Err(Error::Truncated("nlmsghdr"));
        }
        let header = parse_header(&buf[offset..offset + 16])?;
        let raw_len = header.len as usize;
        if raw_len < 16 {
            return Err(Error::InvalidMessage("nlmsg_len < 16"));
        }
        let remaining = buf.len() - offset;
        if raw_len > remaining {
            return Err(Error::Truncated("nlmsg payload"));
        }
        let aligned = nlmsg_align(raw_len);
        if aligned > remaining {
            return Err(Error::Truncated("nlmsg padding"));
        }
        let body = &buf[offset + 16..offset + raw_len];
        let msg = parse_message_body(header, body)?;
        out.push(msg);
        offset += aligned;
    }
    Ok(out)
}

fn parse_message_body(header: NetlinkHeader, body: &[u8]) -> Result<CtMessage> {
    if header.msg_type == NLMSG_DONE {
        return Ok(CtMessage {
            header,
            genmsg: NfGenMsg::default(),
            kind: CtMessageKind::Done,
            entry: None,
        });
    }
    if header.msg_type == NLMSG_ERROR {
        if body.len() < 4 {
            return Err(Error::Truncated("NLMSG_ERROR payload"));
        }
        let code = i32::from_ne_bytes([body[0], body[1], body[2], body[3]]);
        return Ok(CtMessage {
            header,
            genmsg: NfGenMsg::default(),
            kind: CtMessageKind::Error(code),
            entry: None,
        });
    }
    let subsys = header.msg_type >> 8;
    let low = (header.msg_type & 0xff) as u8;
    if subsys != NFNL_SUBSYS_CTNETLINK {
        return Ok(CtMessage {
            header,
            genmsg: NfGenMsg::default(),
            kind: CtMessageKind::Other(header.msg_type),
            entry: None,
        });
    }
    if body.len() < 4 {
        return Err(Error::Truncated("nfgenmsg"));
    }
    let genmsg = NfGenMsg {
        family: body[0],
        version: body[1],
        res_id: u16::from_be_bytes([body[2], body[3]]),
    };
    let attrs_buf = &body[4..];
    let kind = match low {
        IPCTNL_MSG_CT_NEW => {
            // Linux ctnetlink uses CT_NEW for both new and update notifications.
            // NLM_F_REPLACE, or absence of CREATE/EXCL/MULTI, denotes an update;
            // dump responses carry NLM_F_MULTI and are classified as New.
            if header.flags & NLM_F_REPLACE != 0
                || header.flags & (NLM_F_CREATE | NLM_F_EXCL | NLM_F_MULTI) == 0
            {
                CtMessageKind::Update
            } else {
                CtMessageKind::New
            }
        }
        IPCTNL_MSG_CT_DELETE => CtMessageKind::Destroy,
        _ => CtMessageKind::Other(header.msg_type),
    };
    let entry = match kind {
        CtMessageKind::New | CtMessageKind::Update | CtMessageKind::Destroy => {
            Some(parse_ct_entry(attrs_buf, genmsg)?)
        }
        _ => None,
    };
    Ok(CtMessage {
        header,
        genmsg,
        kind,
        entry,
    })
}

fn parse_attrs<'a>(buf: &'a [u8], depth: u8, out: &mut Vec<Attr<'a>>) -> Result<()> {
    if depth > MAX_ATTR_DEPTH {
        return Err(Error::InvalidAttribute("nesting depth exceeded"));
    }
    let mut off = 0usize;
    while off < buf.len() {
        let remaining = buf.len() - off;
        if remaining < 4 {
            return Err(Error::Truncated("nlattr header"));
        }
        let len = read_ne_u16(buf, off)? as usize;
        let raw_type = read_ne_u16(buf, off + 2)?;
        if len < 4 {
            return Err(Error::InvalidAttribute("nla_len < 4"));
        }
        if len > remaining {
            return Err(Error::Truncated("nlattr payload"));
        }
        let aligned = nla_align(len);
        if aligned > remaining {
            return Err(Error::Truncated("nlattr padding"));
        }
        let payload = &buf[off + 4..off + len];
        out.push(Attr {
            typ: raw_type & NLA_TYPE_MASK,
            payload,
        });
        off += aligned;
    }
    Ok(())
}

fn attrs_of(buf: &[u8], depth: u8) -> Result<Vec<Attr<'_>>> {
    let mut out = Vec::new();
    parse_attrs(buf, depth, &mut out)?;
    Ok(out)
}

fn find_attr<'a>(attrs: &[Attr<'a>], typ: u16) -> Option<&'a [u8]> {
    // Linux nla_parse keeps the last matching attribute; mirror that semantics.
    attrs
        .iter()
        .rev()
        .find(|a| a.typ == typ)
        .map(|a| a.payload)
}

fn parse_u8_attr(payload: &[u8], name: &'static str) -> Result<u8> {
    if payload.len() != 1 {
        return Err(Error::InvalidAttribute(name));
    }
    Ok(payload[0])
}

fn parse_be16_attr(payload: &[u8], name: &'static str) -> Result<u16> {
    if payload.len() != 2 {
        return Err(Error::InvalidAttribute(name));
    }
    Ok(u16::from_be_bytes([payload[0], payload[1]]))
}

fn parse_be32_attr(payload: &[u8], name: &'static str) -> Result<u32> {
    if payload.len() != 4 {
        return Err(Error::InvalidAttribute(name));
    }
    Ok(u32::from_be_bytes([
        payload[0], payload[1], payload[2], payload[3],
    ]))
}

fn parse_be64_attr(payload: &[u8], name: &'static str) -> Result<u64> {
    if payload.len() != 8 {
        return Err(Error::InvalidAttribute(name));
    }
    Ok(u64::from_be_bytes([
        payload[0], payload[1], payload[2], payload[3], payload[4], payload[5], payload[6],
        payload[7],
    ]))
}

fn parse_ip_attr(payload: &[u8]) -> Result<CtTupleIp> {
    let attrs = attrs_of(payload, 2)?;
    let v4_src = find_attr(&attrs, CTA_IP_V4_SRC);
    let v4_dst = find_attr(&attrs, CTA_IP_V4_DST);
    let v6_src = find_attr(&attrs, CTA_IP_V6_SRC);
    let v6_dst = find_attr(&attrs, CTA_IP_V6_DST);
    if let (Some(s), Some(d)) = (v4_src, v4_dst) {
        if s.len() != 4 || d.len() != 4 {
            return Err(Error::InvalidAddress("IPv4 attrs must be 4 bytes"));
        }
        return Ok(CtTupleIp {
            l3proto: AF_INET,
            src: IpAddr::V4([s[0], s[1], s[2], s[3]]),
            dst: IpAddr::V4([d[0], d[1], d[2], d[3]]),
        });
    }
    if let (Some(s), Some(d)) = (v6_src, v6_dst) {
        if s.len() != 16 || d.len() != 16 {
            return Err(Error::InvalidAddress("IPv6 attrs must be 16 bytes"));
        }
        let mut sa = [0u8; 16];
        let mut da = [0u8; 16];
        sa.copy_from_slice(s);
        da.copy_from_slice(d);
        return Ok(CtTupleIp {
            l3proto: AF_INET6,
            src: IpAddr::V6(sa),
            dst: IpAddr::V6(da),
        });
    }
    Err(Error::InvalidAddress(
        "tuple IP attr missing v4/v6 src/dst pair",
    ))
}

#[derive(Clone, Copy)]
struct CtTupleIp {
    l3proto: u8,
    src: IpAddr,
    dst: IpAddr,
}

#[derive(Clone, Copy, Default)]
struct CtTupleProto {
    l4proto: u8,
    src_port: u16,
    dst_port: u16,
    icmp_id: Option<u16>,
    icmp_type: Option<u8>,
    icmp_code: Option<u8>,
}

fn parse_proto_attr(payload: &[u8]) -> Result<CtTupleProto> {
    let attrs = attrs_of(payload, 2)?;
    let l4proto = find_attr(&attrs, CTA_PROTO_NUM)
        .map(|p| parse_u8_attr(p, "CTA_PROTO_NUM"))
        .transpose()?
        .unwrap_or(0);
    let src_port = find_attr(&attrs, CTA_PROTO_SRC_PORT)
        .map(|p| parse_be16_attr(p, "CTA_PROTO_SRC_PORT"))
        .transpose()?
        .unwrap_or(0);
    let dst_port = find_attr(&attrs, CTA_PROTO_DST_PORT)
        .map(|p| parse_be16_attr(p, "CTA_PROTO_DST_PORT"))
        .transpose()?
        .unwrap_or(0);
    let icmp_id = if l4proto == 58 {
        find_attr(&attrs, CTA_PROTO_ICMPV6_ID)
            .or_else(|| find_attr(&attrs, CTA_PROTO_ICMP_ID))
            .map(|p| parse_be16_attr(p, "CTA_PROTO_ICMPV6_ID"))
            .transpose()?
    } else {
        find_attr(&attrs, CTA_PROTO_ICMP_ID)
            .map(|p| parse_be16_attr(p, "CTA_PROTO_ICMP_ID"))
            .transpose()?
    };
    let icmp_type = if l4proto == 58 {
        find_attr(&attrs, CTA_PROTO_ICMPV6_TYPE)
            .or_else(|| find_attr(&attrs, CTA_PROTO_ICMP_TYPE))
            .map(|p| parse_u8_attr(p, "CTA_PROTO_ICMPV6_TYPE"))
            .transpose()?
    } else {
        find_attr(&attrs, CTA_PROTO_ICMP_TYPE)
            .map(|p| parse_u8_attr(p, "CTA_PROTO_ICMP_TYPE"))
            .transpose()?
    };
    let icmp_code = if l4proto == 58 {
        find_attr(&attrs, CTA_PROTO_ICMPV6_CODE)
            .or_else(|| find_attr(&attrs, CTA_PROTO_ICMP_CODE))
            .map(|p| parse_u8_attr(p, "CTA_PROTO_ICMPV6_CODE"))
            .transpose()?
    } else {
        find_attr(&attrs, CTA_PROTO_ICMP_CODE)
            .map(|p| parse_u8_attr(p, "CTA_PROTO_ICMP_CODE"))
            .transpose()?
    };
    Ok(CtTupleProto {
        l4proto,
        src_port,
        dst_port,
        icmp_id,
        icmp_type,
        icmp_code,
    })
}

fn parse_tuple(payload: &[u8]) -> Result<CtTuple> {
    let attrs = attrs_of(payload, 1)?;
    let ip_payload =
        find_attr(&attrs, CTA_TUPLE_IP).ok_or(Error::InvalidAttribute("tuple missing CTA_TUPLE_IP"))?;
    let proto_payload = find_attr(&attrs, CTA_TUPLE_PROTO)
        .ok_or(Error::InvalidAttribute("tuple missing CTA_TUPLE_PROTO"))?;
    let ip = parse_ip_attr(ip_payload)?;
    let proto = parse_proto_attr(proto_payload)?;
    let zone = find_attr(&attrs, CTA_TUPLE_ZONE)
        .map(|p| parse_be16_attr(p, "CTA_TUPLE_ZONE"))
        .transpose()?
        .unwrap_or(0);
    Ok(CtTuple {
        l3proto: ip.l3proto,
        l4proto: proto.l4proto,
        src: ip.src,
        dst: ip.dst,
        src_port: proto.src_port,
        dst_port: proto.dst_port,
        icmp_id: proto.icmp_id,
        icmp_type: proto.icmp_type,
        icmp_code: proto.icmp_code,
        zone,
    })
}

fn parse_counters(payload: &[u8]) -> Result<CtCounters> {
    let attrs = attrs_of(payload, 2)?;
    let packets = if let Some(p) = find_attr(&attrs, CTA_COUNTERS_PACKETS) {
        parse_be64_attr(p, "CTA_COUNTERS_PACKETS")?
    } else if let Some(p) = find_attr(&attrs, CTA_COUNTERS32_PACKETS) {
        parse_be32_attr(p, "CTA_COUNTERS32_PACKETS")? as u64
    } else {
        0
    };
    let bytes = if let Some(p) = find_attr(&attrs, CTA_COUNTERS_BYTES) {
        parse_be64_attr(p, "CTA_COUNTERS_BYTES")?
    } else if let Some(p) = find_attr(&attrs, CTA_COUNTERS32_BYTES) {
        parse_be32_attr(p, "CTA_COUNTERS32_BYTES")? as u64
    } else {
        0
    };
    Ok(CtCounters { packets, bytes })
}

fn parse_tcp_state(payload: &[u8]) -> Result<Option<u8>> {
    let attrs = attrs_of(payload, 2)?;
    // CTA_PROTOINFO_TCP (1) and CTA_PROTOINFO_TCP_STATE (1) share the numeric
    // value 1 in different nesting levels; only the nested TCP attr is valid.
    if let Some(tcp) = find_attr(&attrs, CTA_PROTOINFO_TCP) {
        let inner = attrs_of(tcp, 3)?;
        if let Some(state) = find_attr(&inner, CTA_PROTOINFO_TCP_STATE) {
            return Ok(Some(parse_u8_attr(state, "CTA_PROTOINFO_TCP_STATE")?));
        }
    }
    Ok(None)
}

fn parse_ct_entry(attrs_buf: &[u8], genmsg: NfGenMsg) -> Result<CtEntry> {
    let attrs = attrs_of(attrs_buf, 0)?;
    let orig_payload = find_attr(&attrs, CTA_TUPLE_ORIG)
        .ok_or(Error::InvalidAttribute("entry missing CTA_TUPLE_ORIG"))?;
    let mut tuple_orig = parse_tuple(orig_payload)?;
    if genmsg.family != 0 && genmsg.family != tuple_orig.l3proto {
        return Err(Error::InvalidFamily(genmsg.family));
    }
    let tuple_reply = find_attr(&attrs, CTA_TUPLE_REPLY)
        .map(parse_tuple)
        .transpose()?;
    if let Some(reply) = tuple_reply {
        if reply.l3proto != tuple_orig.l3proto {
            return Err(Error::InvalidMessage(
                "orig/reply tuple address families differ",
            ));
        }
    }
    let top_zone = find_attr(&attrs, CTA_ZONE)
        .map(|p| parse_be16_attr(p, "CTA_ZONE"))
        .transpose()?;
    if tuple_orig.zone == 0 {
        if let Some(z) = top_zone {
            tuple_orig.zone = z;
        }
    }
    let counters_orig = find_attr(&attrs, CTA_COUNTERS_ORIG)
        .map(parse_counters)
        .transpose()?;
    let counters_reply = find_attr(&attrs, CTA_COUNTERS_REPLY)
        .map(parse_counters)
        .transpose()?;
    let mark = find_attr(&attrs, CTA_MARK)
        .map(|p| parse_be32_attr(p, "CTA_MARK"))
        .transpose()?
        .unwrap_or(0);
    let status = find_attr(&attrs, CTA_STATUS)
        .map(|p| parse_be32_attr(p, "CTA_STATUS"))
        .transpose()?
        .unwrap_or(0);
    let timeout = find_attr(&attrs, CTA_TIMEOUT)
        .map(|p| parse_be32_attr(p, "CTA_TIMEOUT"))
        .transpose()?
        .unwrap_or(0);
    let id = find_attr(&attrs, CTA_ID)
        .map(|p| parse_be32_attr(p, "CTA_ID"))
        .transpose()?
        .unwrap_or(0);
    let tcp_state = find_attr(&attrs, CTA_PROTOINFO)
        .map(parse_tcp_state)
        .transpose()?
        .flatten();
    let family = if genmsg.family == AF_INET || genmsg.family == AF_INET6 {
        genmsg.family
    } else {
        tuple_orig.l3proto
    };
    let zone = tuple_orig.zone;
    Ok(CtEntry {
        id,
        family,
        tuple_orig,
        tuple_reply,
        counters_orig,
        counters_reply,
        mark,
        status,
        timeout,
        tcp_state,
        zone,
    })
}
