//! Pure-Rust Linux Netlink client (`rtnetlink` + read-only `nfnetlink_nftables`).
//!
//! Uses only `std`, `libc`, and `tracing` (zero C shared libraries, zero extra crates).
//! Binary message parsers are decoupled from socket syscalls so they compile and run
//! unit tests on every OS (including macOS dev hosts). On non-Linux hosts, socket-backed
//! entry points return `Err(NetlinkError::UnsupportedPlatform)` so callers fall back
//! cleanly to subprocess/procfs probes.

use std::collections::HashMap;
use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};

// ---------------------------------------------------------------------------
// Linux UAPI wire-format constants (independent of host libc AF_* values)
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "linux", test))]
const NLMSG_HDRLEN: usize = 16;
const NLA_HDRLEN: usize = 4;

const NLA_F_NESTED: u16 = 0x8000;
const NLA_F_NET_BYTEORDER: u16 = 0x4000;
const NLA_TYPE_MASK: u16 = !(NLA_F_NESTED | NLA_F_NET_BYTEORDER);

/// Linux wire-format `AF_UNSPEC` (always 0).
pub const LINUX_AF_UNSPEC: u8 = 0;
/// Linux wire-format `AF_INET` (always 2).
pub const LINUX_AF_INET: u8 = 2;
/// Linux wire-format `AF_INET6` (always 10; differs from macOS `AF_INET6 = 30`).
pub const LINUX_AF_INET6: u8 = 10;

// rtnetlink constants
#[cfg(target_os = "linux")]
const RTM_NEWADDR: u16 = 20;
#[cfg(any(target_os = "linux", test))]
const RTM_GETADDR: u16 = 22;
#[cfg(target_os = "linux")]
const RTM_NEWNEIGH: u16 = 28;
#[cfg(any(target_os = "linux", test))]
const RTM_GETNEIGH: u16 = 30;

const NDMSG_LEN: usize = 12;
const IFADDRMSG_LEN: usize = 8;

const NDA_DST: u16 = 1;
const NDA_LLADDR: u16 = 2;

/// Neighbor Unreachability Detection (NUD) state flags (`<linux/neighbour.h>`).
pub const NUD_INCOMPLETE: u16 = 0x01;
pub const NUD_REACHABLE: u16 = 0x02;
pub const NUD_STALE: u16 = 0x04;
pub const NUD_DELAY: u16 = 0x08;
pub const NUD_PROBE: u16 = 0x10;
pub const NUD_FAILED: u16 = 0x20;
pub const NUD_NOARP: u16 = 0x40;
pub const NUD_PERMANENT: u16 = 0x80;

const NUD_ALIVE_MASK: u16 =
    NUD_REACHABLE | NUD_STALE | NUD_DELAY | NUD_PROBE | NUD_PERMANENT;
const NUD_DEAD_MASK: u16 = NUD_FAILED | NUD_INCOMPLETE;

const RT_SCOPE_UNIVERSE: u8 = 0;
const IFA_ADDRESS: u16 = 1;
const IFA_LOCAL: u16 = 2;

// nfnetlink / nf_tables constants
const NFGENMSG_LEN: usize = 4;
#[cfg(any(target_os = "linux", test))]
const NFNETLINK_V0: u8 = 0;
#[cfg(any(target_os = "linux", test))]
const NFPROTO_INET: u8 = 1;
#[cfg(any(target_os = "linux", test))]
const NFNL_SUBSYS_NFTABLES: u16 = 10;

#[cfg(any(target_os = "linux", test))]
const fn nft_msg(sub_type: u16) -> u16 {
    (NFNL_SUBSYS_NFTABLES << 8) | sub_type
}

#[cfg(target_os = "linux")]
const NFT_MSG_NEWTABLE: u16 = nft_msg(0);
#[cfg(target_os = "linux")]
const NFT_MSG_GETTABLE: u16 = nft_msg(1);
#[cfg(target_os = "linux")]
const NFT_MSG_NEWCHAIN: u16 = nft_msg(3);
#[cfg(target_os = "linux")]
const NFT_MSG_GETCHAIN: u16 = nft_msg(4);
#[cfg(target_os = "linux")]
const NFT_MSG_NEWRULE: u16 = nft_msg(6);
#[cfg(target_os = "linux")]
const NFT_MSG_GETRULE: u16 = nft_msg(7);
#[cfg(target_os = "linux")]
const NFT_MSG_NEWSET: u16 = nft_msg(9);
#[cfg(target_os = "linux")]
const NFT_MSG_GETSET: u16 = nft_msg(10);
#[cfg(target_os = "linux")]
const NFT_MSG_NEWSETELEM: u16 = nft_msg(12);
#[cfg(any(target_os = "linux", test))]
const NFT_MSG_GETSETELEM: u16 = nft_msg(13);

#[cfg(target_os = "linux")]
const NFTA_TABLE_NAME: u16 = 1;

const NFTA_CHAIN_TABLE: u16 = 1;
const NFTA_CHAIN_NAME: u16 = 3;

const NFTA_RULE_TABLE: u16 = 1;
const NFTA_RULE_CHAIN: u16 = 2;

#[cfg(any(target_os = "linux", test))]
const NFTA_SET_TABLE: u16 = 1;
const NFTA_SET_NAME: u16 = 2;
const NFTA_SET_FLAGS: u16 = 3;

/// nftables set flag: interval set (rbtree / pipapo range entries).
pub const NFT_SET_INTERVAL: u32 = 0x4;
/// nftables set flag: concatenated multi-key set (triggers safe `nft` CLI fallback).
pub const NFT_SET_CONCAT: u32 = 0x80;

const NFTA_SET_ELEM_LIST_TABLE: u16 = 1;
const NFTA_SET_ELEM_LIST_SET: u16 = 2;
const NFTA_SET_ELEM_LIST_ELEMENTS: u16 = 3;

const NFTA_LIST_ELEM: u16 = 1;

const NFTA_SET_ELEM_KEY: u16 = 1;
const NFTA_SET_ELEM_FLAGS: u16 = 3;

/// nftables set element flag: marks the closing sentinel/upper-bound of an interval.
pub const NFT_SET_ELEM_INTERVAL_END: u32 = 0x1;

// Netlink standard header flags & message types
#[cfg(any(target_os = "linux", test))]
const NLM_F_REQUEST: u16 = 0x0001;
#[cfg(target_os = "linux")]
const NLM_F_DUMP_INTR: u16 = 0x0010;
#[cfg(any(target_os = "linux", test))]
const NLM_F_DUMP: u16 = 0x0300;

#[cfg(target_os = "linux")]
const NLMSG_NOOP: u16 = 1;
#[cfg(any(target_os = "linux", test))]
const NLMSG_ERROR: u16 = 2;
#[cfg(any(target_os = "linux", test))]
const NLMSG_DONE: u16 = 3;
#[cfg(target_os = "linux")]
const NLMSG_OVERRUN: u16 = 4;

// ---------------------------------------------------------------------------
// Public data structures & error type
// ---------------------------------------------------------------------------

/// Error returned by pure-Rust netlink queries and binary message parsers.
///
/// Any `Err` from `query_nft_table_summary` or `rtnetlink` dumps signals callers
/// to fall back safely to CLI/procfs probes rather than misreporting state.
#[derive(Debug)]
pub enum NetlinkError {
    /// Host OS is not Linux (e.g., macOS development environment).
    UnsupportedPlatform,
    /// Socket syscall I/O failure (`socket`, `setsockopt`, `bind`, `send`, `recv`).
    Io(std::io::Error),
    /// Kernel returned `NLMSG_ERROR` with a positive errno value (e.g. `ENOENT = 2`).
    KernelError(i32),
    /// Netlink framing or attribute payload was truncated, misaligned, or malformed.
    ParseError(String),
    /// Set uses complex framing (`NFT_SET_CONCAT`); caller must fall back to `nft`.
    AmbiguousSet(String),
    /// Kernel flagged `NLM_F_DUMP_INTR` / `NLMSG_OVERRUN` during a multipart dump.
    DumpInterrupted,
}

impl fmt::Display for NetlinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedPlatform => write!(f, "netlink is only supported on Linux"),
            Self::Io(err) => write!(f, "netlink socket I/O error: {err}"),
            Self::KernelError(errno) => write!(f, "netlink kernel error errno={errno}"),
            Self::ParseError(msg) => write!(f, "netlink parse error: {msg}"),
            Self::AmbiguousSet(name) => {
                write!(f, "nftables set '{name}' uses NFT_SET_CONCAT; fallback required")
            }
            Self::DumpInterrupted => write!(f, "netlink dump interrupted by concurrent kernel change"),
        }
    }
}

impl std::error::Error for NetlinkError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<std::io::Error> for NetlinkError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

/// Decoded `rtnetlink` ARP/NDP neighbor entry (`RTM_NEWNEIGH`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeighborEntry {
    pub ip: String,
    pub mac: String,
    pub ifindex: i32,
    pub family: u8,
    pub state: u16,
    pub is_reachable: bool,
}

/// Decoded global-scope IPv6 unicast address (`RTM_NEWADDR`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GlobalIpv6Addr {
    pub addr: String,
    pub prefix_len: u8,
    pub ifindex: u32,
}

/// Decoded interface IPv4 address (`RTM_NEWADDR`, `AF_INET`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InterfaceIpv4Addr {
    pub addr: String,
    pub prefix_len: u8,
    pub ifindex: u32,
}

/// Read-only summary of an `inet` nftables table queried over `NETLINK_NETFILTER`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NftTableSummary {
    pub table_exists: bool,
    pub chains: HashMap<String, usize>,
    pub sets: HashMap<String, usize>,
}

// ---------------------------------------------------------------------------
// Alignment helpers & strict attribute iterator
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "linux", test))]
#[inline]
const fn nlmsg_align(len: usize) -> usize {
    (len + 3) & !3
}

#[inline]
const fn nla_align(len: usize) -> usize {
    (len + 3) & !3
}

#[inline]
fn is_ipv6_link_local(addr: Ipv6Addr) -> bool {
    (addr.segments()[0] & 0xffc0) == 0xfe80
}

#[inline]
fn format_mac(bytes: &[u8; 6]) -> String {
    format!(
        "{:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]
    )
}

/// Strict iterator over 4-byte-aligned `nlattr` / `rtattr` sequences.
/// Returns `Err(NetlinkError::ParseError)` on any truncated header, payload, or padding.
struct NlaIter<'a> {
    buf: &'a [u8],
    offset: usize,
}

impl<'a> NlaIter<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, offset: 0 }
    }
}

impl<'a> Iterator for NlaIter<'a> {
    type Item = Result<(u16, &'a [u8]), NetlinkError>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.offset >= self.buf.len() {
            return None;
        }
        let remaining = self.buf.len() - self.offset;
        if remaining < NLA_HDRLEN {
            self.offset = self.buf.len();
            return Some(Err(NetlinkError::ParseError(format!(
                "truncated nlattr header ({remaining} bytes remaining)"
            ))));
        }

        let hdr = &self.buf[self.offset..self.offset + NLA_HDRLEN];
        let nla_len = u16::from_ne_bytes([hdr[0], hdr[1]]) as usize;
        let raw_type = u16::from_ne_bytes([hdr[2], hdr[3]]);

        if nla_len < NLA_HDRLEN || nla_len > remaining {
            self.offset = self.buf.len();
            return Some(Err(NetlinkError::ParseError(format!(
                "invalid nlattr length {nla_len} (remaining {remaining})"
            ))));
        }

        let payload = &self.buf[self.offset + NLA_HDRLEN..self.offset + nla_len];
        let aligned = nla_align(nla_len);

        if aligned <= remaining {
            self.offset += aligned;
        } else if nla_len == remaining {
            // Last attribute in an outer container whose nla_len stopped before trailing pad.
            self.offset = self.buf.len();
        } else {
            self.offset = self.buf.len();
            return Some(Err(NetlinkError::ParseError(format!(
                "truncated nlattr alignment padding (len {nla_len}, remaining {remaining})"
            ))));
        }

        Some(Ok((raw_type & NLA_TYPE_MASK, payload)))
    }
}

fn parse_nla_str(payload: &[u8]) -> Result<&str, NetlinkError> {
    let bytes = match payload.iter().position(|&b| b == 0) {
        Some(pos) => &payload[..pos],
        None => payload,
    };
    std::str::from_utf8(bytes)
        .map_err(|e| NetlinkError::ParseError(format!("invalid UTF-8 in nlattr string: {e}")))
}

fn parse_be_u32(payload: &[u8], field: &str) -> Result<u32, NetlinkError> {
    let arr: [u8; 4] = payload.try_into().map_err(|_| {
        NetlinkError::ParseError(format!("expected 4-byte BE u32 for {field}, got {}", payload.len()))
    })?;
    Ok(u32::from_be_bytes(arr))
}

// ---------------------------------------------------------------------------
// Pure binary message parsers (cross-platform, unit-tested on Linux & macOS)
// ---------------------------------------------------------------------------

/// Parses the payload of an `RTM_NEWNEIGH` message (starting at `struct ndmsg`).
///
/// Returns `Ok(None)` for non-IP families (e.g. `AF_BRIDGE`) or entries without `NDA_DST`.
pub fn parse_rtm_newneigh_msg(payload: &[u8]) -> Result<Option<NeighborEntry>, NetlinkError> {
    if payload.len() < NDMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated ndmsg payload ({} < {NDMSG_LEN})",
            payload.len()
        )));
    }

    let family = payload[0];
    if family != LINUX_AF_INET && family != LINUX_AF_INET6 {
        return Ok(None);
    }

    let ifindex = i32::from_ne_bytes([payload[4], payload[5], payload[6], payload[7]]);
    let state = u16::from_ne_bytes([payload[8], payload[9]]);

    let mut ip: Option<String> = None;
    let mut mac = String::new();

    for attr in NlaIter::new(&payload[NDMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            NDA_DST => {
                ip = Some(match family {
                    LINUX_AF_INET => {
                        let arr: [u8; 4] = attr_val.try_into().map_err(|_| {
                            NetlinkError::ParseError(format!(
                                "invalid IPv4 NDA_DST length {}",
                                attr_val.len()
                            ))
                        })?;
                        Ipv4Addr::from(arr).to_string()
                    }
                    LINUX_AF_INET6 => {
                        let arr: [u8; 16] = attr_val.try_into().map_err(|_| {
                            NetlinkError::ParseError(format!(
                                "invalid IPv6 NDA_DST length {}",
                                attr_val.len()
                            ))
                        })?;
                        Ipv6Addr::from(arr).to_string()
                    }
                    _ => unreachable!(),
                });
            }
            NDA_LLADDR => {
                // Only decode standard 6-byte Ethernet MACs; leave non-Ethernet L2 empty.
                if let Ok(arr) = <[u8; 6]>::try_from(attr_val) {
                    mac = format_mac(&arr);
                }
            }
            _ => {}
        }
    }

    let Some(ip) = ip else {
        return Ok(None);
    };

    let is_reachable = (state & NUD_ALIVE_MASK) != 0 && (state & NUD_DEAD_MASK) == 0;

    Ok(Some(NeighborEntry {
        ip,
        mac,
        ifindex,
        family,
        state,
        is_reachable,
    }))
}

/// Parses the payload of an `RTM_NEWADDR` message (starting at `struct ifaddrmsg`).
///
/// Filters to `AF_INET6` + `RT_SCOPE_UNIVERSE` and excludes link-local (`fe80::/10`),
/// loopback (`::1`), multicast (`ff00::/8`), and unspecified (`::`) addresses.
pub fn parse_rtm_newaddr_msg(payload: &[u8]) -> Result<Option<GlobalIpv6Addr>, NetlinkError> {
    if payload.len() < IFADDRMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated ifaddrmsg payload ({} < {IFADDRMSG_LEN})",
            payload.len()
        )));
    }

    let family = payload[0];
    let prefix_len = payload[1];
    let scope = payload[3];
    let ifindex = u32::from_ne_bytes([payload[4], payload[5], payload[6], payload[7]]);

    if family != LINUX_AF_INET6 || scope != RT_SCOPE_UNIVERSE {
        return Ok(None);
    }

    let mut local_addr: Option<Ipv6Addr> = None;
    let mut peer_or_addr: Option<Ipv6Addr> = None;

    for attr in NlaIter::new(&payload[IFADDRMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            IFA_LOCAL => {
                let arr: [u8; 16] = attr_val.try_into().map_err(|_| {
                    NetlinkError::ParseError(format!(
                        "invalid IPv6 IFA_LOCAL length {}",
                        attr_val.len()
                    ))
                })?;
                local_addr = Some(Ipv6Addr::from(arr));
            }
            IFA_ADDRESS => {
                let arr: [u8; 16] = attr_val.try_into().map_err(|_| {
                    NetlinkError::ParseError(format!(
                        "invalid IPv6 IFA_ADDRESS length {}",
                        attr_val.len()
                    ))
                })?;
                peer_or_addr = Some(Ipv6Addr::from(arr));
            }
            _ => {}
        }
    }

    // Prefer IFA_LOCAL on point-to-point links (e.g. pppoe-wan / WireGuard).
    let Some(addr) = local_addr.or(peer_or_addr) else {
        return Ok(None);
    };

    if addr.is_unspecified()
        || addr.is_loopback()
        || addr.is_multicast()
        || is_ipv6_link_local(addr)
    {
        return Ok(None);
    }

    Ok(Some(GlobalIpv6Addr {
        addr: addr.to_string(),
        prefix_len,
        ifindex,
    }))
}

/// Parses the payload of an `RTM_NEWADDR` message for `AF_INET` (starting at `struct ifaddrmsg`).
///
/// Prefers `IFA_LOCAL` over `IFA_ADDRESS` (important on point-to-point links) and excludes
/// unspecified (`0.0.0.0`) and loopback (`127.0.0.0/8`) addresses.
pub fn parse_rtm_newaddr_ipv4_msg(payload: &[u8]) -> Result<Option<InterfaceIpv4Addr>, NetlinkError> {
    if payload.len() < IFADDRMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated ifaddrmsg payload ({} < {IFADDRMSG_LEN})",
            payload.len()
        )));
    }

    let family = payload[0];
    let prefix_len = payload[1];
    let ifindex = u32::from_ne_bytes([payload[4], payload[5], payload[6], payload[7]]);

    if family != LINUX_AF_INET {
        return Ok(None);
    }

    let mut local_addr: Option<Ipv4Addr> = None;
    let mut peer_or_addr: Option<Ipv4Addr> = None;

    for attr in NlaIter::new(&payload[IFADDRMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            IFA_LOCAL => {
                let arr: [u8; 4] = attr_val.try_into().map_err(|_| {
                    NetlinkError::ParseError(format!(
                        "invalid IPv4 IFA_LOCAL length {}",
                        attr_val.len()
                    ))
                })?;
                local_addr = Some(Ipv4Addr::from(arr));
            }
            IFA_ADDRESS => {
                let arr: [u8; 4] = attr_val.try_into().map_err(|_| {
                    NetlinkError::ParseError(format!(
                        "invalid IPv4 IFA_ADDRESS length {}",
                        attr_val.len()
                    ))
                })?;
                peer_or_addr = Some(Ipv4Addr::from(arr));
            }
            _ => {}
        }
    }

    let Some(addr) = local_addr.or(peer_or_addr) else {
        return Ok(None);
    };

    if addr.is_unspecified() || addr.is_loopback() {
        return Ok(None);
    }

    Ok(Some(InterfaceIpv4Addr {
        addr: addr.to_string(),
        prefix_len: prefix_len.min(32),
        ifindex,
    }))
}

/// Parses an `NFT_MSG_NEWCHAIN` payload (starting at `struct nfgenmsg`), returning
/// the chain name if its `NFTA_CHAIN_TABLE` matches `expected_table`.
pub fn parse_nft_chain_name(
    payload: &[u8],
    expected_table: &str,
) -> Result<Option<String>, NetlinkError> {
    if payload.len() < NFGENMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated nfgenmsg in NFT_MSG_NEWCHAIN ({} < {NFGENMSG_LEN})",
            payload.len()
        )));
    }

    let mut table: Option<&str> = None;
    let mut chain: Option<&str> = None;

    for attr in NlaIter::new(&payload[NFGENMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            NFTA_CHAIN_TABLE => table = Some(parse_nla_str(attr_val)?),
            NFTA_CHAIN_NAME => chain = Some(parse_nla_str(attr_val)?),
            _ => {}
        }
    }

    if table != Some(expected_table) {
        return Ok(None);
    }

    Ok(chain.map(str::to_string))
}

/// Parses an `NFT_MSG_NEWRULE` payload (starting at `struct nfgenmsg`), returning
/// the owning chain name (`NFTA_RULE_CHAIN`) if `NFTA_RULE_TABLE` matches `expected_table`.
pub fn parse_nft_rule_chain(
    payload: &[u8],
    expected_table: &str,
) -> Result<Option<String>, NetlinkError> {
    if payload.len() < NFGENMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated nfgenmsg in NFT_MSG_NEWRULE ({} < {NFGENMSG_LEN})",
            payload.len()
        )));
    }

    let mut table: Option<&str> = None;
    let mut chain: Option<&str> = None;

    for attr in NlaIter::new(&payload[NFGENMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            NFTA_RULE_TABLE => table = Some(parse_nla_str(attr_val)?),
            NFTA_RULE_CHAIN => chain = Some(parse_nla_str(attr_val)?),
            _ => {}
        }
    }

    if table != Some(expected_table) {
        return Ok(None);
    }

    Ok(chain.map(str::to_string))
}

/// Parses an `NFT_MSG_NEWSET` payload (starting at `struct nfgenmsg`) and returns `NFTA_SET_FLAGS`.
///
/// The kernel omits `NFTA_SET_FLAGS` when a set has `flags == 0` (e.g. plain hash sets).
/// Immediately rejects `NFT_SET_CONCAT` sets with `Err(NetlinkError::AmbiguousSet)` so
/// callers fall back to `nft`.
pub fn parse_nft_set_flags(payload: &[u8]) -> Result<u32, NetlinkError> {
    if payload.len() < NFGENMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated nfgenmsg in NFT_MSG_NEWSET ({} < {NFGENMSG_LEN})",
            payload.len()
        )));
    }

    let mut flags: u32 = 0;
    let mut set_name: Option<&str> = None;

    for attr in NlaIter::new(&payload[NFGENMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            NFTA_SET_NAME => set_name = Some(parse_nla_str(attr_val)?),
            NFTA_SET_FLAGS => flags = parse_be_u32(attr_val, "NFTA_SET_FLAGS")?,
            _ => {}
        }
    }

    if (flags & NFT_SET_CONCAT) != 0 {
        return Err(NetlinkError::AmbiguousSet(
            set_name.unwrap_or("<unknown>").to_string(),
        ));
    }

    Ok(flags)
}

/// Parses an `NFT_MSG_NEWSETELEM` payload (starting at `struct nfgenmsg`) and counts real entries.
///
/// - Rejects `NFT_SET_CONCAT` with `Err(NetlinkError::AmbiguousSet)`.
/// - Verifies `NFTA_SET_ELEM_LIST_TABLE` and `NFTA_SET_ELEM_LIST_SET`; returns `Ok(None)` if
///   the message belongs to a different table/set.
/// - For interval sets (`NFT_SET_INTERVAL`), skips `NFT_SET_ELEM_INTERVAL_END` sentinel/closing
///   elements so only real start entries are counted.
/// - Requires every counted element to carry a non-empty `NFTA_SET_ELEM_KEY`, returning
///   `Err(NetlinkError::ParseError)` on any malformed or truncated framing.
pub fn parse_nft_setelem_list_msg(
    payload: &[u8],
    expected_table: &str,
    expected_set: &str,
    set_flags: u32,
) -> Result<Option<usize>, NetlinkError> {
    if (set_flags & NFT_SET_CONCAT) != 0 {
        return Err(NetlinkError::AmbiguousSet(expected_set.to_string()));
    }

    if payload.len() < NFGENMSG_LEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated nfgenmsg in NFT_MSG_NEWSETELEM ({} < {NFGENMSG_LEN})",
            payload.len()
        )));
    }

    let mut table: Option<&str> = None;
    let mut set_name: Option<&str> = None;
    let mut elements_buf: Option<&[u8]> = None;

    for attr in NlaIter::new(&payload[NFGENMSG_LEN..]) {
        let (attr_type, attr_val) = attr?;
        match attr_type {
            NFTA_SET_ELEM_LIST_TABLE => table = Some(parse_nla_str(attr_val)?),
            NFTA_SET_ELEM_LIST_SET => set_name = Some(parse_nla_str(attr_val)?),
            NFTA_SET_ELEM_LIST_ELEMENTS => elements_buf = Some(attr_val),
            _ => {}
        }
    }

    let Some(t) = table else {
        return Err(NetlinkError::ParseError(
            "NFT_MSG_NEWSETELEM missing NFTA_SET_ELEM_LIST_TABLE".into(),
        ));
    };
    let Some(s) = set_name else {
        return Err(NetlinkError::ParseError(
            "NFT_MSG_NEWSETELEM missing NFTA_SET_ELEM_LIST_SET".into(),
        ));
    };

    if t != expected_table || s != expected_set {
        return Ok(None);
    }

    let Some(elems) = elements_buf else {
        return Ok(Some(0));
    };

    let mut count: usize = 0;

    for elem in NlaIter::new(elems) {
        let (elem_type, elem_payload) = elem?;
        if elem_type != NFTA_LIST_ELEM {
            return Err(NetlinkError::ParseError(format!(
                "unexpected attr type {elem_type} inside NFTA_SET_ELEM_LIST_ELEMENTS"
            )));
        }

        let mut has_key = false;
        let mut elem_flags: u32 = 0;

        for inner in NlaIter::new(elem_payload) {
            let (inner_type, inner_val) = inner?;
            match inner_type {
                NFTA_SET_ELEM_KEY => {
                    if inner_val.is_empty() {
                        return Err(NetlinkError::ParseError("empty NFTA_SET_ELEM_KEY".into()));
                    }
                    has_key = true;
                }
                NFTA_SET_ELEM_FLAGS => {
                    elem_flags = parse_be_u32(inner_val, "NFTA_SET_ELEM_FLAGS")?;
                }
                _ => {}
            }
        }

        // Skip interval closing / catch-all sentinel boundaries; count only real entries.
        if (elem_flags & NFT_SET_ELEM_INTERVAL_END) != 0 {
            continue;
        }

        if !has_key {
            return Err(NetlinkError::ParseError(
                "set element missing required NFTA_SET_ELEM_KEY".into(),
            ));
        }

        count += 1;
    }

    Ok(Some(count))
}

// ---------------------------------------------------------------------------
// Request frame builders (compiled on Linux and in unit tests)
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "linux", test))]
fn write_nlmsg_header(buf: &mut Vec<u8>, msg_type: u16, flags: u16, seq: u32) {
    buf.extend_from_slice(&0u32.to_ne_bytes()); // nlmsg_len patched on finalize
    buf.extend_from_slice(&msg_type.to_ne_bytes());
    buf.extend_from_slice(&flags.to_ne_bytes());
    buf.extend_from_slice(&seq.to_ne_bytes());
    buf.extend_from_slice(&0u32.to_ne_bytes()); // nlmsg_pid = 0 (kernel assigns)
}

#[cfg(any(target_os = "linux", test))]
fn finalize_nlmsg(buf: &mut [u8]) -> Result<(), NetlinkError> {
    let len = u32::try_from(buf.len())
        .map_err(|_| NetlinkError::ParseError("netlink request exceeds u32::MAX".into()))?;
    buf[0..4].copy_from_slice(&len.to_ne_bytes());
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
fn put_nla_cstr(buf: &mut Vec<u8>, attr_type: u16, val: &str) -> Result<(), NetlinkError> {
    let bytes = val.as_bytes();
    if bytes.is_empty() || bytes.contains(&0) {
        return Err(NetlinkError::ParseError(format!(
            "invalid netlink string attribute value '{val}'"
        )));
    }
    let nla_len = NLA_HDRLEN
        .checked_add(bytes.len())
        .and_then(|n| n.checked_add(1))
        .ok_or_else(|| NetlinkError::ParseError("nlattr length overflow".into()))?;
    let nla_len_u16 = u16::try_from(nla_len)
        .map_err(|_| NetlinkError::ParseError("nlattr string too long".into()))?;

    buf.extend_from_slice(&nla_len_u16.to_ne_bytes());
    buf.extend_from_slice(&attr_type.to_ne_bytes());
    buf.extend_from_slice(bytes);
    buf.push(0); // NUL terminator required by nf_tables NLA_STRING / NLA_NUL_STRING
    let pad = nla_align(nla_len) - nla_len;
    buf.resize(buf.len() + pad, 0);
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
fn build_rtm_getneigh_req(seq: u32, family: u8) -> Result<Vec<u8>, NetlinkError> {
    let mut buf = Vec::with_capacity(NLMSG_HDRLEN + NDMSG_LEN);
    write_nlmsg_header(&mut buf, RTM_GETNEIGH, NLM_F_REQUEST | NLM_F_DUMP, seq);
    let mut ndmsg = [0u8; NDMSG_LEN];
    ndmsg[0] = family;
    buf.extend_from_slice(&ndmsg);
    finalize_nlmsg(&mut buf)?;
    Ok(buf)
}

#[cfg(any(target_os = "linux", test))]
fn build_rtm_getaddr_req(seq: u32, family: u8) -> Result<Vec<u8>, NetlinkError> {
    let mut buf = Vec::with_capacity(NLMSG_HDRLEN + IFADDRMSG_LEN);
    write_nlmsg_header(&mut buf, RTM_GETADDR, NLM_F_REQUEST | NLM_F_DUMP, seq);
    let mut ifa = [0u8; IFADDRMSG_LEN];
    ifa[0] = family;
    buf.extend_from_slice(&ifa);
    finalize_nlmsg(&mut buf)?;
    Ok(buf)
}

#[cfg(any(target_os = "linux", test))]
fn build_nft_req(
    msg_type: u16,
    flags: u16,
    seq: u32,
    attrs: &[(u16, &str)],
) -> Result<Vec<u8>, NetlinkError> {
    let mut buf = Vec::with_capacity(64);
    write_nlmsg_header(&mut buf, msg_type, flags, seq);
    // struct nfgenmsg { nfgen_family: NFPROTO_INET, version: NFNETLINK_V0, res_id: 0 }
    buf.extend_from_slice(&[NFPROTO_INET, NFNETLINK_V0, 0, 0]);
    for &(attr_type, val) in attrs {
        put_nla_cstr(&mut buf, attr_type, val)?;
    }
    finalize_nlmsg(&mut buf)?;
    Ok(buf)
}

#[cfg(any(target_os = "linux", test))]
struct NlMsgHdr {
    msg_type: u16,
    flags: u16,
    seq: u32,
}

#[cfg(any(target_os = "linux", test))]
fn split_nlmsg(packet: &[u8], offset: usize) -> Result<(NlMsgHdr, &[u8], usize), NetlinkError> {
    let remaining = packet.len() - offset;
    if remaining < NLMSG_HDRLEN {
        return Err(NetlinkError::ParseError(format!(
            "truncated nlmsghdr ({remaining} bytes remaining)"
        )));
    }

    let h = &packet[offset..offset + NLMSG_HDRLEN];
    let msg_len = u32::from_ne_bytes([h[0], h[1], h[2], h[3]]) as usize;
    let msg_type = u16::from_ne_bytes([h[4], h[5]]);
    let flags = u16::from_ne_bytes([h[6], h[7]]);
    let seq = u32::from_ne_bytes([h[8], h[9], h[10], h[11]]);

    if msg_len < NLMSG_HDRLEN || msg_len > remaining {
        return Err(NetlinkError::ParseError(format!(
            "invalid nlmsg_len {msg_len} (remaining {remaining})"
        )));
    }

    let payload = &packet[offset + NLMSG_HDRLEN..offset + msg_len];
    let aligned = nlmsg_align(msg_len);
    let next_off = if aligned <= remaining {
        offset + aligned
    } else if msg_len == remaining {
        packet.len()
    } else {
        return Err(NetlinkError::ParseError(format!(
            "truncated nlmsg padding (len {msg_len}, remaining {remaining})"
        )));
    };

    Ok((NlMsgHdr { msg_type, flags, seq }, payload, next_off))
}

#[cfg(any(target_os = "linux", test))]
fn parse_nlmsgerr_code(payload: &[u8]) -> Result<i32, NetlinkError> {
    if payload.len() < 4 {
        return Err(NetlinkError::ParseError(format!(
            "truncated NLMSG_ERROR payload ({} bytes)",
            payload.len()
        )));
    }
    let code = i32::from_ne_bytes([payload[0], payload[1], payload[2], payload[3]]);
    if code == 0 {
        Ok(0)
    } else {
        Ok(code.saturating_neg().abs())
    }
}

// ---------------------------------------------------------------------------
// Linux socket layer (RAII NetlinkSocket + rtnetlink / nfnetlink queries)
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
mod sys {
    use super::*;
    use std::os::unix::io::RawFd;
    use tracing::debug;

    const RECV_BUF_SIZE: usize = 65536;

    /// RAII wrapper around an `AF_NETLINK` raw socket fd.
    pub(super) struct NetlinkSocket {
        fd: RawFd,
        next_seq: u32,
    }

    impl Drop for NetlinkSocket {
        fn drop(&mut self) {
            if self.fd >= 0 {
                // SAFETY: `self.fd` is uniquely owned by this RAII handle.
                unsafe {
                    libc::close(self.fd);
                }
            }
        }
    }

    impl NetlinkSocket {
        pub(super) fn open(protocol: i32) -> Result<Self, NetlinkError> {
            // SAFETY: Standard Linux netlink socket creation with CLOEXEC.
            let fd = unsafe {
                libc::socket(
                    libc::AF_NETLINK,
                    libc::SOCK_RAW | libc::SOCK_CLOEXEC,
                    protocol,
                )
            };
            if fd < 0 {
                return Err(NetlinkError::Io(std::io::Error::last_os_error()));
            }
            let sock = Self { fd, next_seq: 1 };

            let tv = libc::timeval {
                tv_sec: 1,
                tv_usec: 0,
            };
            for opt in [libc::SO_RCVTIMEO, libc::SO_SNDTIMEO] {
                // SAFETY: `tv` is a valid `libc::timeval` for `SOL_SOCKET` timeout options.
                let rc = unsafe {
                    libc::setsockopt(
                        sock.fd,
                        libc::SOL_SOCKET,
                        opt,
                        (&tv as *const libc::timeval).cast::<libc::c_void>(),
                        std::mem::size_of::<libc::timeval>() as libc::socklen_t,
                    )
                };
                if rc < 0 {
                    return Err(NetlinkError::Io(std::io::Error::last_os_error()));
                }
            }

            // SAFETY: Zeroed `sockaddr_nl` with `nl_family = AF_NETLINK`, `nl_pid = 0`, `nl_groups = 0`.
            let mut addr: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
            addr.nl_family = libc::AF_NETLINK as libc::sa_family_t;
            addr.nl_pid = 0;
            addr.nl_groups = 0;

            // SAFETY: `addr` is properly initialized with exact `sockaddr_nl` length.
            let rc = unsafe {
                libc::bind(
                    sock.fd,
                    (&addr as *const libc::sockaddr_nl).cast::<libc::sockaddr>(),
                    std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t,
                )
            };
            if rc < 0 {
                return Err(NetlinkError::Io(std::io::Error::last_os_error()));
            }

            Ok(sock)
        }

        pub(super) fn alloc_seq(&mut self) -> u32 {
            let seq = self.next_seq;
            self.next_seq = self.next_seq.wrapping_add(1).max(1);
            seq
        }

        pub(super) fn send_kernel(&self, msg: &[u8]) -> Result<(), NetlinkError> {
            // SAFETY: Kernel endpoint is `nl_pid = 0, nl_groups = 0`.
            let mut dst: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
            dst.nl_family = libc::AF_NETLINK as libc::sa_family_t;

            loop {
                // SAFETY: `msg` and `dst` remain valid for the duration of `sendto`.
                let n = unsafe {
                    libc::sendto(
                        self.fd,
                        msg.as_ptr().cast::<libc::c_void>(),
                        msg.len(),
                        0,
                        (&dst as *const libc::sockaddr_nl).cast::<libc::sockaddr>(),
                        std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t,
                    )
                };
                if n < 0 {
                    let err = std::io::Error::last_os_error();
                    if err.kind() == std::io::ErrorKind::Interrupted {
                        continue;
                    }
                    return Err(NetlinkError::Io(err));
                }
                if (n as usize) != msg.len() {
                    return Err(NetlinkError::ParseError(format!(
                        "short netlink send: {n} of {} bytes",
                        msg.len()
                    )));
                }
                return Ok(());
            }
        }

        fn recv_kernel_packet(&self, buf: &mut [u8]) -> Result<usize, NetlinkError> {
            loop {
                // SAFETY: `src` is filled by `recvfrom` with the sender `sockaddr_nl`.
                let mut src: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
                let mut srclen = std::mem::size_of::<libc::sockaddr_nl>() as libc::socklen_t;

                // MSG_TRUNC makes Linux return the true datagram length so overflow is detected.
                // SAFETY: `buf` and `src` are valid mutable buffers for `recvfrom`.
                let n = unsafe {
                    libc::recvfrom(
                        self.fd,
                        buf.as_mut_ptr().cast::<libc::c_void>(),
                        buf.len(),
                        libc::MSG_TRUNC,
                        (&mut src as *mut libc::sockaddr_nl).cast::<libc::sockaddr>(),
                        &mut srclen,
                    )
                };
                if n < 0 {
                    let err = std::io::Error::last_os_error();
                    if err.kind() == std::io::ErrorKind::Interrupted {
                        continue;
                    }
                    return Err(NetlinkError::Io(err));
                }
                // Only accept replies originating from the kernel (nl_pid == 0).
                if src.nl_pid != 0 {
                    debug!(peer_pid = src.nl_pid, "ignoring non-kernel netlink packet");
                    continue;
                }
                let len = n as usize;
                if len > buf.len() {
                    return Err(NetlinkError::ParseError(format!(
                        "netlink packet truncated ({len} > {} bytes)",
                        buf.len()
                    )));
                }
                return Ok(len);
            }
        }

        /// Receives a single-object reply (non-dump `NLM_F_REQUEST`) such as `NFT_MSG_GETTABLE`
        /// or `NFT_MSG_GETSET`. Does not wait for `NLMSG_DONE` because single-object gets do not
        /// emit one.
        pub(super) fn recv_single(
            &self,
            expected_seq: u32,
            expected_type: u16,
        ) -> Result<Vec<u8>, NetlinkError> {
            let mut buf = vec![0u8; RECV_BUF_SIZE];
            loop {
                let n = self.recv_kernel_packet(&mut buf)?;
                let mut offset = 0usize;

                while offset < n {
                    let (hdr, payload, next_off) = split_nlmsg(&buf[..n], offset)?;
                    offset = next_off;

                    if hdr.seq != expected_seq {
                        continue;
                    }

                    match hdr.msg_type {
                        NLMSG_NOOP => continue,
                        NLMSG_ERROR => {
                            let errno = parse_nlmsgerr_code(payload)?;
                            if errno != 0 {
                                return Err(NetlinkError::KernelError(errno));
                            }
                        }
                        NLMSG_DONE => {
                            return Err(NetlinkError::ParseError(
                                "unexpected NLMSG_DONE for single-object netlink get".into(),
                            ));
                        }
                        t if t == expected_type => return Ok(payload.to_vec()),
                        other => {
                            return Err(NetlinkError::ParseError(format!(
                                "unexpected netlink reply type {other} (expected {expected_type})"
                            )));
                        }
                    }
                }
            }
        }

        /// Receives a multipart dump (`NLM_F_REQUEST | NLM_F_DUMP`) until `NLMSG_DONE` or `NLMSG_ERROR`.
        pub(super) fn recv_dump<F>(
            &self,
            expected_seq: u32,
            fail_on_dump_intr: bool,
            mut on_msg: F,
        ) -> Result<(), NetlinkError>
        where
            F: FnMut(u16, &[u8]) -> Result<(), NetlinkError>,
        {
            let mut buf = vec![0u8; RECV_BUF_SIZE];
            loop {
                let n = self.recv_kernel_packet(&mut buf)?;
                let mut offset = 0usize;

                while offset < n {
                    let (hdr, payload, next_off) = split_nlmsg(&buf[..n], offset)?;
                    offset = next_off;

                    if hdr.seq != expected_seq {
                        continue;
                    }

                    if (hdr.flags & NLM_F_DUMP_INTR) != 0 {
                        if fail_on_dump_intr {
                            return Err(NetlinkError::DumpInterrupted);
                        }
                        debug!(seq = expected_seq, "rtnetlink dump flagged NLM_F_DUMP_INTR");
                    }

                    match hdr.msg_type {
                        NLMSG_NOOP => continue,
                        NLMSG_OVERRUN => return Err(NetlinkError::DumpInterrupted),
                        NLMSG_ERROR => {
                            let errno = parse_nlmsgerr_code(payload)?;
                            if errno != 0 {
                                return Err(NetlinkError::KernelError(errno));
                            }
                        }
                        NLMSG_DONE => {
                            if payload.len() >= 4 {
                                let code = i32::from_ne_bytes([
                                    payload[0], payload[1], payload[2], payload[3],
                                ]);
                                if code < 0 {
                                    return Err(NetlinkError::KernelError(code.saturating_neg()));
                                }
                            }
                            return Ok(());
                        }
                        other => on_msg(other, payload)?,
                    }
                }
            }
        }
    }

    pub(super) fn dump_neighbors_linux() -> Result<Vec<NeighborEntry>, NetlinkError> {
        let mut sock = NetlinkSocket::open(libc::NETLINK_ROUTE)?;
        let seq = sock.alloc_seq();
        let req = build_rtm_getneigh_req(seq, LINUX_AF_UNSPEC)?;
        sock.send_kernel(&req)?;

        let mut entries = Vec::new();
        sock.recv_dump(seq, false, |msg_type, payload| {
            if msg_type == RTM_NEWNEIGH {
                if let Some(entry) = parse_rtm_newneigh_msg(payload)? {
                    entries.push(entry);
                }
            }
            Ok(())
        })?;

        Ok(entries)
    }

    pub(super) fn dump_global_ipv6_addrs_linux() -> Result<Vec<GlobalIpv6Addr>, NetlinkError> {
        let mut sock = NetlinkSocket::open(libc::NETLINK_ROUTE)?;
        let seq = sock.alloc_seq();
        let req = build_rtm_getaddr_req(seq, LINUX_AF_INET6)?;
        sock.send_kernel(&req)?;

        let mut addrs = Vec::new();
        sock.recv_dump(seq, false, |msg_type, payload| {
            if msg_type == RTM_NEWADDR {
                if let Some(addr) = parse_rtm_newaddr_msg(payload)? {
                    addrs.push(addr);
                }
            }
            Ok(())
        })?;

        Ok(addrs)
    }

    pub(super) fn dump_ipv4_addrs_linux() -> Result<Vec<InterfaceIpv4Addr>, NetlinkError> {
        let mut sock = NetlinkSocket::open(libc::NETLINK_ROUTE)?;
        let seq = sock.alloc_seq();
        let req = build_rtm_getaddr_req(seq, LINUX_AF_INET)?;
        sock.send_kernel(&req)?;

        let mut addrs = Vec::new();
        sock.recv_dump(seq, false, |msg_type, payload| {
            if msg_type == RTM_NEWADDR {
                if let Some(addr) = parse_rtm_newaddr_ipv4_msg(payload)? {
                    addrs.push(addr);
                }
            }
            Ok(())
        })?;

        Ok(addrs)
    }

    pub(super) fn query_nft_table_summary_linux(
        table: &str,
        set_names: &[&str],
    ) -> Result<NftTableSummary, NetlinkError> {
        let mut sock = NetlinkSocket::open(libc::NETLINK_NETFILTER)?;

        // 1. Confirm table existence via NFT_MSG_GETTABLE.
        let seq = sock.alloc_seq();
        let req = build_nft_req(
            NFT_MSG_GETTABLE,
            NLM_F_REQUEST,
            seq,
            &[(NFTA_TABLE_NAME, table)],
        )?;
        sock.send_kernel(&req)?;
        match sock.recv_single(seq, NFT_MSG_NEWTABLE) {
            Ok(_) => {}
            Err(NetlinkError::KernelError(e)) if e == libc::ENOENT => {
                return Ok(NftTableSummary {
                    table_exists: false,
                    chains: HashMap::new(),
                    sets: HashMap::new(),
                });
            }
            Err(err) => return Err(err),
        }

        // 2. Discover all chains in `table` via NFT_MSG_GETCHAIN dump.
        let mut chains: HashMap<String, usize> = HashMap::new();
        let seq = sock.alloc_seq();
        let req = build_nft_req(
            NFT_MSG_GETCHAIN,
            NLM_F_REQUEST | NLM_F_DUMP,
            seq,
            &[(NFTA_CHAIN_TABLE, table)],
        )?;
        sock.send_kernel(&req)?;
        sock.recv_dump(seq, true, |msg_type, payload| {
            if msg_type == NFT_MSG_NEWCHAIN {
                if let Some(name) = parse_nft_chain_name(payload, table)? {
                    chains.entry(name).or_insert(0);
                }
            }
            Ok(())
        })?;

        // 3. Count rules per chain via NFT_MSG_GETRULE dump.
        let seq = sock.alloc_seq();
        let req = build_nft_req(
            NFT_MSG_GETRULE,
            NLM_F_REQUEST | NLM_F_DUMP,
            seq,
            &[(NFTA_RULE_TABLE, table)],
        )?;
        sock.send_kernel(&req)?;
        sock.recv_dump(seq, true, |msg_type, payload| {
            if msg_type == NFT_MSG_NEWRULE {
                if let Some(chain_name) = parse_nft_rule_chain(payload, table)? {
                    *chains.entry(chain_name).or_insert(0) += 1;
                }
            }
            Ok(())
        })?;

        // 4. Inspect each requested set's flags, then count elements via NFT_MSG_GETSETELEM.
        let mut sets: HashMap<String, usize> = HashMap::new();
        for &set_name in set_names {
            let seq = sock.alloc_seq();
            let req = build_nft_req(
                NFT_MSG_GETSET,
                NLM_F_REQUEST,
                seq,
                &[(NFTA_SET_TABLE, table), (NFTA_SET_NAME, set_name)],
            )?;
            sock.send_kernel(&req)?;
            let set_payload = match sock.recv_single(seq, NFT_MSG_NEWSET) {
                Ok(p) => p,
                Err(NetlinkError::KernelError(e)) if e == libc::ENOENT => {
                    // Requested optional set does not exist in this table.
                    continue;
                }
                Err(err) => return Err(err),
            };

            let set_flags = match parse_nft_set_flags(&set_payload) {
                Ok(flags) => flags,
                Err(NetlinkError::AmbiguousSet(_)) => {
                    return Err(NetlinkError::AmbiguousSet(set_name.to_string()));
                }
                Err(err) => return Err(err),
            };

            let seq = sock.alloc_seq();
            let req = build_nft_req(
                NFT_MSG_GETSETELEM,
                NLM_F_REQUEST | NLM_F_DUMP,
                seq,
                &[
                    (NFTA_SET_ELEM_LIST_TABLE, table),
                    (NFTA_SET_ELEM_LIST_SET, set_name),
                ],
            )?;
            sock.send_kernel(&req)?;

            let mut elem_count: usize = 0;
            sock.recv_dump(seq, true, |msg_type, payload| {
                if msg_type == NFT_MSG_NEWSETELEM {
                    if let Some(n) =
                        parse_nft_setelem_list_msg(payload, table, set_name, set_flags)?
                    {
                        elem_count += n;
                    }
                }
                Ok(())
            })?;

            sets.insert(set_name.to_string(), elem_count);
        }

        Ok(NftTableSummary {
            table_exists: true,
            chains,
            sets,
        })
    }
}

// ---------------------------------------------------------------------------
// Public socket-backed entry points
// ---------------------------------------------------------------------------

/// Dumps current IPv4/IPv6 neighbor entries via on-demand `rtnetlink` `RTM_GETNEIGH`.
pub fn dump_neighbors() -> Result<Vec<NeighborEntry>, NetlinkError> {
    #[cfg(target_os = "linux")]
    {
        sys::dump_neighbors_linux()
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err(NetlinkError::UnsupportedPlatform)
    }
}

/// Dumps global-scope IPv6 unicast addresses via on-demand `rtnetlink` `RTM_GETADDR`.
pub fn dump_global_ipv6_addrs() -> Result<Vec<GlobalIpv6Addr>, NetlinkError> {
    #[cfg(target_os = "linux")]
    {
        sys::dump_global_ipv6_addrs_linux()
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err(NetlinkError::UnsupportedPlatform)
    }
}

/// Dumps interface IPv4 addresses via on-demand `rtnetlink` `RTM_GETADDR` (`AF_INET`).
pub fn dump_ipv4_addrs() -> Result<Vec<InterfaceIpv4Addr>, NetlinkError> {
    #[cfg(target_os = "linux")]
    {
        sys::dump_ipv4_addrs_linux()
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err(NetlinkError::UnsupportedPlatform)
    }
}

/// Queries a read-only summary (existence, per-chain rule counts, per-set element counts)
/// of an `inet` nftables table via `NETLINK_NETFILTER`.
///
/// Any framing ambiguity, `NFT_SET_CONCAT` set, concurrent dump interruption, or socket error
/// returns `Err(NetlinkError)` so callers immediately fall back to `Command::new("nft")`.
pub fn query_nft_table_summary(
    table: &str,
    set_names: &[&str],
) -> Result<NftTableSummary, NetlinkError> {
    #[cfg(target_os = "linux")]
    {
        sys::query_nft_table_summary_linux(table, set_names)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (table, set_names);
        Err(NetlinkError::UnsupportedPlatform)
    }
}

// ---------------------------------------------------------------------------
// Unit tests (synthetic real netlink wire buffers; run on Linux and macOS)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn push_nla(buf: &mut Vec<u8>, attr_type: u16, payload: &[u8]) {
        let len = (NLA_HDRLEN + payload.len()) as u16;
        buf.extend_from_slice(&len.to_ne_bytes());
        buf.extend_from_slice(&attr_type.to_ne_bytes());
        buf.extend_from_slice(payload);
        let pad = nla_align(len as usize) - (len as usize);
        buf.resize(buf.len() + pad, 0);
    }

    fn push_nla_str(buf: &mut Vec<u8>, attr_type: u16, s: &str) {
        let mut bytes = s.as_bytes().to_vec();
        bytes.push(0);
        push_nla(buf, attr_type, &bytes);
    }

    fn push_nla_nested(buf: &mut Vec<u8>, attr_type: u16, inner: &[u8]) {
        push_nla(buf, attr_type | NLA_F_NESTED, inner);
    }

    fn make_nft_elem(key_bytes: Option<&[u8]>, flags: Option<u32>) -> Vec<u8> {
        let mut elem_inner = Vec::new();
        if let Some(k) = key_bytes {
            // In nf_tables, NFTA_SET_ELEM_KEY wraps NFTA_DATA_VALUE (attr 1).
            let mut key_nested = Vec::new();
            push_nla(&mut key_nested, 1, k);
            push_nla_nested(&mut elem_inner, NFTA_SET_ELEM_KEY, &key_nested);
        }
        if let Some(f) = flags {
            push_nla(&mut elem_inner, NFTA_SET_ELEM_FLAGS, &f.to_be_bytes());
        }
        let mut list_elem = Vec::new();
        push_nla_nested(&mut list_elem, NFTA_LIST_ELEM, &elem_inner);
        list_elem
    }

    #[test]
    fn test_parse_rtm_newneigh_ipv4_ipv6_and_states() {
        // 1. IPv4 REACHABLE with MAC
        let mut msg4 = vec![0u8; NDMSG_LEN];
        msg4[0] = LINUX_AF_INET;
        msg4[4..8].copy_from_slice(&3i32.to_ne_bytes());
        msg4[8..10].copy_from_slice(&NUD_REACHABLE.to_ne_bytes());
        push_nla(&mut msg4, NDA_DST, &[192, 168, 1, 42]);
        push_nla(&mut msg4, NDA_LLADDR, &[0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x01]);

        let e4 = parse_rtm_newneigh_msg(&msg4).unwrap().unwrap();
        assert_eq!(e4.ip, "192.168.1.42");
        assert_eq!(e4.mac, "aa:bb:cc:dd:ee:01");
        assert_eq!(e4.ifindex, 3);
        assert_eq!(e4.family, LINUX_AF_INET);
        assert_eq!(e4.state, NUD_REACHABLE);
        assert!(e4.is_reachable);

        // 2. IPv6 STALE with MAC -> still considered reachable
        let ip6 = Ipv6Addr::new(0x2001, 0x0db8, 0, 0, 0, 0, 0, 0x10);
        let mut msg6 = vec![0u8; NDMSG_LEN];
        msg6[0] = LINUX_AF_INET6;
        msg6[4..8].copy_from_slice(&5i32.to_ne_bytes());
        msg6[8..10].copy_from_slice(&NUD_STALE.to_ne_bytes());
        push_nla(&mut msg6, NDA_DST, &ip6.octets());
        push_nla(&mut msg6, NDA_LLADDR, &[0x10, 0x20, 0x30, 0x40, 0x50, 0x60]);

        let e6 = parse_rtm_newneigh_msg(&msg6).unwrap().unwrap();
        assert_eq!(e6.ip, "2001:db8::10");
        assert_eq!(e6.mac, "10:20:30:40:50:60");
        assert_eq!(e6.ifindex, 5);
        assert_eq!(e6.family, LINUX_AF_INET6);
        assert_eq!(e6.state, NUD_STALE);
        assert!(e6.is_reachable);

        // 3. IPv4 FAILED without MAC -> is_reachable = false
        let mut msg_fail = vec![0u8; NDMSG_LEN];
        msg_fail[0] = LINUX_AF_INET;
        msg_fail[4..8].copy_from_slice(&3i32.to_ne_bytes());
        msg_fail[8..10].copy_from_slice(&NUD_FAILED.to_ne_bytes());
        push_nla(&mut msg_fail, NDA_DST, &[192, 168, 1, 99]);

        let ef = parse_rtm_newneigh_msg(&msg_fail).unwrap().unwrap();
        assert_eq!(ef.ip, "192.168.1.99");
        assert!(ef.mac.is_empty());
        assert_eq!(ef.state, NUD_FAILED);
        assert!(!ef.is_reachable);
    }

    #[test]
    fn test_parse_rtm_newaddr_global_vs_link_local_and_loopback() {
        let make_addr_msg = |ip: Ipv6Addr, prefix: u8, scope: u8, ifindex: u32| {
            let mut msg = vec![0u8; IFADDRMSG_LEN];
            msg[0] = LINUX_AF_INET6;
            msg[1] = prefix;
            msg[3] = scope;
            msg[4..8].copy_from_slice(&ifindex.to_ne_bytes());
            push_nla(&mut msg, IFA_ADDRESS, &ip.octets());
            msg
        };

        // Global unicast 2001:db8::1/64 -> accepted
        let global = make_addr_msg(
            Ipv6Addr::new(0x2001, 0x0db8, 0, 0, 0, 0, 0, 1),
            64,
            RT_SCOPE_UNIVERSE,
            7,
        );
        let parsed = parse_rtm_newaddr_msg(&global).unwrap().unwrap();
        assert_eq!(
            parsed,
            GlobalIpv6Addr {
                addr: "2001:db8::1".to_string(),
                prefix_len: 64,
                ifindex: 7,
            }
        );

        // Link-local fe80::1 (even if scope were universe) -> skipped
        let ll = make_addr_msg(
            Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1),
            64,
            RT_SCOPE_UNIVERSE,
            7,
        );
        assert_eq!(parse_rtm_newaddr_msg(&ll).unwrap(), None);

        // Loopback ::1 -> skipped
        let lo = make_addr_msg(Ipv6Addr::LOCALHOST, 128, RT_SCOPE_UNIVERSE, 1);
        assert_eq!(parse_rtm_newaddr_msg(&lo).unwrap(), None);

        // Multicast ff02::1 and unspecified :: -> skipped
        let mc = make_addr_msg(
            Ipv6Addr::new(0xff02, 0, 0, 0, 0, 0, 0, 1),
            8,
            RT_SCOPE_UNIVERSE,
            7,
        );
        assert_eq!(parse_rtm_newaddr_msg(&mc).unwrap(), None);
        let unspec = make_addr_msg(Ipv6Addr::UNSPECIFIED, 0, RT_SCOPE_UNIVERSE, 7);
        assert_eq!(parse_rtm_newaddr_msg(&unspec).unwrap(), None);

        // Non-universe scope (e.g. RT_SCOPE_LINK = 253) -> skipped
        let link_scoped = make_addr_msg(
            Ipv6Addr::new(0x2001, 0x0db8, 0, 0, 0, 0, 0, 2),
            64,
            253,
            7,
        );
        assert_eq!(parse_rtm_newaddr_msg(&link_scoped).unwrap(), None);

        // Point-to-point interface with both IFA_ADDRESS (peer) and IFA_LOCAL (local) -> prefers IFA_LOCAL
        let mut ptp = vec![0u8; IFADDRMSG_LEN];
        ptp[0] = LINUX_AF_INET6;
        ptp[1] = 128;
        ptp[3] = RT_SCOPE_UNIVERSE;
        ptp[4..8].copy_from_slice(&9u32.to_ne_bytes());
        push_nla(
            &mut ptp,
            IFA_ADDRESS,
            &Ipv6Addr::new(0x2001, 0x0db8, 0, 0, 0, 0, 0, 0xfe).octets(),
        );
        push_nla(
            &mut ptp,
            IFA_LOCAL,
            &Ipv6Addr::new(0x2001, 0x0db8, 0, 0, 0, 0, 0, 0x42).octets(),
        );
        let ptp_parsed = parse_rtm_newaddr_msg(&ptp).unwrap().unwrap();
        assert_eq!(ptp_parsed.addr, "2001:db8::42");
        assert_eq!(ptp_parsed.prefix_len, 128);
        assert_eq!(ptp_parsed.ifindex, 9);
    }

    #[test]
    fn test_parse_nft_setelem_interval_set_skips_end_markers() {
        // Synthetic rbtree interval set payload:
        // 1. initial catch-all sentinel 0.0.0.0 (INTERVAL_END)
        // 2. range 1 start: 10.0.0.0
        // 3. range 1 end:   10.0.1.0 (INTERVAL_END)
        // 4. range 2 start: 203.0.113.0
        // 5. range 2 end:   203.0.114.0 (INTERVAL_END)
        // Total 5 raw elements -> must count exactly 2 real ranges!
        let mut elems = Vec::new();
        elems.extend_from_slice(&make_nft_elem(
            Some(&[0, 0, 0, 0]),
            Some(NFT_SET_ELEM_INTERVAL_END),
        ));
        elems.extend_from_slice(&make_nft_elem(Some(&[10, 0, 0, 0]), None));
        elems.extend_from_slice(&make_nft_elem(
            Some(&[10, 0, 1, 0]),
            Some(NFT_SET_ELEM_INTERVAL_END),
        ));
        elems.extend_from_slice(&make_nft_elem(Some(&[203, 0, 113, 0]), Some(0)));
        elems.extend_from_slice(&make_nft_elem(
            Some(&[203, 0, 114, 0]),
            Some(NFT_SET_ELEM_INTERVAL_END),
        ));

        let mut msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut msg, NFTA_SET_ELEM_LIST_TABLE, "zora_block");
        push_nla_str(&mut msg, NFTA_SET_ELEM_LIST_SET, "blocked_ip4");
        push_nla_nested(&mut msg, NFTA_SET_ELEM_LIST_ELEMENTS, &elems);

        let count = parse_nft_setelem_list_msg(&msg, "zora_block", "blocked_ip4", NFT_SET_INTERVAL)
            .unwrap()
            .unwrap();
        assert_eq!(count, 2);

        // Message for a different set is ignored cleanly (Ok(None)).
        let other = parse_nft_setelem_list_msg(&msg, "zora_block", "blocked_ip6", NFT_SET_INTERVAL)
            .unwrap();
        assert_eq!(other, None);
    }

    #[test]
    fn test_parse_nft_setelem_non_interval_mac_set() {
        let mut elems = Vec::new();
        elems.extend_from_slice(&make_nft_elem(Some(&[0xaa, 0xbb, 0xcc, 0x00, 0x00, 0x01]), None));
        elems.extend_from_slice(&make_nft_elem(Some(&[0xaa, 0xbb, 0xcc, 0x00, 0x00, 0x02]), None));
        elems.extend_from_slice(&make_nft_elem(Some(&[0xaa, 0xbb, 0xcc, 0x00, 0x00, 0x03]), None));

        let mut msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut msg, NFTA_SET_ELEM_LIST_TABLE, "zora_block");
        push_nla_str(&mut msg, NFTA_SET_ELEM_LIST_SET, "blocked_mac");
        push_nla_nested(&mut msg, NFTA_SET_ELEM_LIST_ELEMENTS, &elems);

        let count = parse_nft_setelem_list_msg(&msg, "zora_block", "blocked_mac", 0)
            .unwrap()
            .unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn test_concat_set_and_truncated_nlattr_trigger_fallback_errors() {
        // 1. NFT_MSG_NEWSET with NFT_SET_CONCAT flag -> Err(AmbiguousSet)
        let mut set_msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut set_msg, NFTA_SET_TABLE, "zora_block");
        push_nla_str(&mut set_msg, NFTA_SET_NAME, "combo_set");
        push_nla(
            &mut set_msg,
            NFTA_SET_FLAGS,
            &(NFT_SET_INTERVAL | NFT_SET_CONCAT).to_be_bytes(),
        );
        let err = parse_nft_set_flags(&set_msg).unwrap_err();
        assert!(matches!(err, NetlinkError::AmbiguousSet(ref s) if s == "combo_set"));

        // 2. Direct call to parse_nft_setelem_list_msg with NFT_SET_CONCAT -> Err(AmbiguousSet)
        let empty_elem_msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        let err = parse_nft_setelem_list_msg(
            &empty_elem_msg,
            "zora_block",
            "combo_set",
            NFT_SET_CONCAT,
        )
        .unwrap_err();
        assert!(matches!(err, NetlinkError::AmbiguousSet(ref s) if s == "combo_set"));

        // 3. Plain hash set with omitted NFTA_SET_FLAGS -> flags == 0
        let mut plain_set = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut plain_set, NFTA_SET_NAME, "blocked_mac");
        assert_eq!(parse_nft_set_flags(&plain_set).unwrap(), 0);

        // 4. Truncated nlattr buffer -> Err(ParseError)
        let mut truncated = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        // Claims nla_len = 20, but only 6 bytes follow header
        truncated.extend_from_slice(&20u16.to_ne_bytes());
        truncated.extend_from_slice(&NFTA_SET_ELEM_LIST_TABLE.to_ne_bytes());
        truncated.extend_from_slice(b"zora_b");
        let err = parse_nft_setelem_list_msg(&truncated, "zora_block", "blocked_ip4", 0)
            .unwrap_err();
        assert!(matches!(err, NetlinkError::ParseError(_)));

        // 5. Set element missing NFTA_SET_ELEM_KEY -> Err(ParseError)
        let bad_elem = make_nft_elem(None, Some(0));
        let mut bad_msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut bad_msg, NFTA_SET_ELEM_LIST_TABLE, "zora_block");
        push_nla_str(&mut bad_msg, NFTA_SET_ELEM_LIST_SET, "blocked_mac");
        push_nla_nested(&mut bad_msg, NFTA_SET_ELEM_LIST_ELEMENTS, &bad_elem);
        let err = parse_nft_setelem_list_msg(&bad_msg, "zora_block", "blocked_mac", 0)
            .unwrap_err();
        assert!(matches!(err, NetlinkError::ParseError(_)));
    }

    #[test]
    fn test_parse_nft_rule_and_chain_and_req_builders() {
        let mut rule_msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut rule_msg, NFTA_RULE_TABLE, "zora_block");
        push_nla_str(&mut rule_msg, NFTA_RULE_CHAIN, "user_ip_forward");
        assert_eq!(
            parse_nft_rule_chain(&rule_msg, "zora_block").unwrap(),
            Some("user_ip_forward".to_string())
        );
        assert_eq!(parse_nft_rule_chain(&rule_msg, "other_table").unwrap(), None);

        let mut chain_msg = vec![NFPROTO_INET, NFNETLINK_V0, 0, 0];
        push_nla_str(&mut chain_msg, NFTA_CHAIN_TABLE, "zora_block");
        push_nla_str(&mut chain_msg, NFTA_CHAIN_NAME, "user_pre_input");
        assert_eq!(
            parse_nft_chain_name(&chain_msg, "zora_block").unwrap(),
            Some("user_pre_input".to_string())
        );

        // Request builders produce 4-byte aligned frames with matching nlmsg_len.
        let r1 = build_rtm_getneigh_req(1, LINUX_AF_UNSPEC).unwrap();
        assert_eq!(r1.len(), NLMSG_HDRLEN + NDMSG_LEN);
        assert_eq!(u32::from_ne_bytes([r1[0], r1[1], r1[2], r1[3]]) as usize, r1.len());

        let r2 = build_rtm_getaddr_req(2, LINUX_AF_INET6).unwrap();
        assert_eq!(r2.len(), NLMSG_HDRLEN + IFADDRMSG_LEN);

        let r3 = build_nft_req(
            NFT_MSG_GETSETELEM,
            NLM_F_REQUEST | NLM_F_DUMP,
            3,
            &[
                (NFTA_SET_ELEM_LIST_TABLE, "zora_block"),
                (NFTA_SET_ELEM_LIST_SET, "blocked_ip4"),
            ],
        )
        .unwrap();
        assert_eq!(r3.len() % 4, 0);
        assert_eq!(u32::from_ne_bytes([r3[0], r3[1], r3[2], r3[3]]) as usize, r3.len());
    }

    #[test]
    fn test_split_nlmsg_multipart_alignment_and_error() {
        // Build a 2-message packet: msg1 (unaligned payload len 5 -> padded to 24) + NLMSG_DONE.
        let mut pkt = Vec::new();
        let msg1_len = (NLMSG_HDRLEN + 5) as u32;
        pkt.extend_from_slice(&msg1_len.to_ne_bytes());
        pkt.extend_from_slice(&42u16.to_ne_bytes());
        pkt.extend_from_slice(&0x0002u16.to_ne_bytes()); // NLM_F_MULTI
        pkt.extend_from_slice(&7u32.to_ne_bytes()); // seq
        pkt.extend_from_slice(&0u32.to_ne_bytes()); // pid
        pkt.extend_from_slice(b"hello");
        pkt.resize(nlmsg_align(msg1_len as usize), 0);

        let done_len = (NLMSG_HDRLEN + 4) as u32;
        pkt.extend_from_slice(&done_len.to_ne_bytes());
        pkt.extend_from_slice(&NLMSG_DONE.to_ne_bytes());
        pkt.extend_from_slice(&0x0002u16.to_ne_bytes());
        pkt.extend_from_slice(&7u32.to_ne_bytes());
        pkt.extend_from_slice(&0u32.to_ne_bytes());
        pkt.extend_from_slice(&0i32.to_ne_bytes());

        let (h1, p1, next1) = split_nlmsg(&pkt, 0).unwrap();
        assert_eq!(h1.msg_type, 42);
        assert_eq!(h1.flags, 0x0002);
        assert_eq!(h1.seq, 7);
        assert_eq!(p1, b"hello");
        assert_eq!(next1, 24);

        let (h2, p2, next2) = split_nlmsg(&pkt, next1).unwrap();
        assert_eq!(h2.msg_type, NLMSG_DONE);
        assert_eq!(h2.seq, 7);
        assert_eq!(p2, &0i32.to_ne_bytes());
        assert_eq!(next2, pkt.len());

        // NLMSG_ERROR packet framing + error code decoding (-2 -> errno 2, 0 -> ACK 0, truncated -> Err)
        let mut err_pkt = Vec::new();
        write_nlmsg_header(&mut err_pkt, NLMSG_ERROR, 0, 7);
        err_pkt.extend_from_slice(&(-2i32).to_ne_bytes());
        finalize_nlmsg(&mut err_pkt).unwrap();
        let (eh, ep, _) = split_nlmsg(&err_pkt, 0).unwrap();
        assert_eq!(eh.msg_type, NLMSG_ERROR);
        assert_eq!(parse_nlmsgerr_code(ep).unwrap(), 2);
        assert_eq!(parse_nlmsgerr_code(&0i32.to_ne_bytes()).unwrap(), 0);
        assert!(matches!(
            parse_nlmsgerr_code(&[0u8; 2]),
            Err(NetlinkError::ParseError(_))
        ));

        // Truncated nlmsghdr -> Err(ParseError)
        assert!(matches!(
            split_nlmsg(&[0u8; 10], 0),
            Err(NetlinkError::ParseError(_))
        ));
    }

    #[test]
    fn test_parse_rtm_newaddr_ipv4() {
        // Normal VLAN interface IPv4 address with IFA_LOCAL + IFA_ADDRESS.
        let mut msg = vec![0u8; IFADDRMSG_LEN];
        msg[0] = LINUX_AF_INET;
        msg[1] = 24; // prefix_len
        msg[4..8].copy_from_slice(&11u32.to_ne_bytes());
        push_nla(&mut msg, IFA_ADDRESS, &[192, 168, 10, 254]);
        push_nla(&mut msg, IFA_LOCAL, &[192, 168, 10, 1]);
        let parsed = parse_rtm_newaddr_ipv4_msg(&msg).unwrap().unwrap();
        assert_eq!(parsed.addr, "192.168.10.1");
        assert_eq!(parsed.prefix_len, 24);
        assert_eq!(parsed.ifindex, 11);

        // Loopback 127.0.0.1 is excluded.
        let mut lo = vec![0u8; IFADDRMSG_LEN];
        lo[0] = LINUX_AF_INET;
        lo[1] = 8;
        lo[4..8].copy_from_slice(&1u32.to_ne_bytes());
        push_nla(&mut lo, IFA_LOCAL, &[127, 0, 0, 1]);
        assert!(parse_rtm_newaddr_ipv4_msg(&lo).unwrap().is_none());

        // Non-IPv4 family returns Ok(None).
        let mut v6 = vec![0u8; IFADDRMSG_LEN];
        v6[0] = LINUX_AF_INET6;
        v6[1] = 64;
        assert!(parse_rtm_newaddr_ipv4_msg(&v6).unwrap().is_none());
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn test_non_linux_returns_unsupported_platform() {
        assert!(matches!(
            dump_neighbors(),
            Err(NetlinkError::UnsupportedPlatform)
        ));
        assert!(matches!(
            dump_global_ipv6_addrs(),
            Err(NetlinkError::UnsupportedPlatform)
        ));
        assert!(matches!(
            dump_ipv4_addrs(),
            Err(NetlinkError::UnsupportedPlatform)
        ));
        assert!(matches!(
            query_nft_table_summary("zora_block", &["blocked_ip4"]),
            Err(NetlinkError::UnsupportedPlatform)
        ));
    }
}
