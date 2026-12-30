//! Zora v4 lean Netlink conntrack collector (`zora-ctnetlink`).
//!
//! The crate is standalone and dependency-light: Linux socket/netlink plumbing
//! is isolated under `#[cfg(target_os = "linux")]` in [`linux`], while protocol
//! parsing and delta accounting are pure Rust and fully testable on any OS.
//!
//! - [`proto`]: strict `nfnetlink` / `ctnetlink` wire parser (typed structs, no JSON DOM)
//! - [`tracker`]: delta/conservation engine with monotonic `Instant` timestamps,
//!   full-dump reconciliation, offload awareness and optional filters
//! - [`linux`]: Linux `NETLINK_NETFILTER` dump/event socket transport (portable
//!   `UnsupportedPlatform` stub on non-Linux)

pub mod linux;
pub mod proto;
pub mod tracker;

use std::fmt;

pub use linux::{
    open_netfilter_socket, CtNetlinkClient, DumpResult, EventBatch, NETLINK_NETFILTER,
    NFNLGRP_CONNTRACK_DESTROY, NFNLGRP_CONNTRACK_NEW, NFNLGRP_CONNTRACK_UPDATE,
};
pub use proto::{
    parse_netlink_messages, CtCounters, CtEntry, CtEventKind, CtMessage, CtMessageKind, CtTuple,
    IpAddr, NfGenMsg, NetlinkHeader, AF_INET, AF_INET6, NFCT_MSG_DESTROY, NFCT_MSG_GET,
    NFCT_MSG_NEW, NFCT_MSG_UPDATE,
    NFNL_SUBSYS_CTNETLINK, NLA_F_NESTED, NLA_TYPE_MASK, NLM_F_ACK, NLM_F_CREATE, NLM_F_DUMP,
    NLM_F_DUMP_INTR, NLM_F_EXCL, NLM_F_MULTI, NLM_F_REPLACE, NLM_F_REQUEST, NLMSG_DONE,
    NLMSG_ERROR,
};
pub use tracker::{
    detect_flow_offload, FlowDelta, FlowKey, FlowOffloadInfo, Tracker, TrackerBatch,
    TrackerBufferStats, FLOW_OFFLOAD_ACCOUNTING_NOTE,
};

pub type Result<T> = std::result::Result<T, Error>;

/// Typed errors for parsing, transport and platform stubs. No panic paths.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Truncated(&'static str),
    InvalidMessage(&'static str),
    InvalidAttribute(&'static str),
    InvalidFamily(u8),
    InvalidAddress(&'static str),
    BufferTooSmall,
    UnsupportedPlatform,
    Timeout,
    Enobufs,
    Netlink(i32),
    Io { context: &'static str, code: i32 },
    IoOther(&'static str),
}

impl Error {
    pub fn is_enobufs(&self) -> bool {
        matches!(self, Self::Enobufs)
    }

    pub fn is_unsupported_platform(&self) -> bool {
        matches!(self, Self::UnsupportedPlatform)
    }

    pub fn is_timeout(&self) -> bool {
        matches!(self, Self::Timeout)
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Truncated(ctx) => write!(f, "truncated netlink data: {ctx}"),
            Self::InvalidMessage(ctx) => write!(f, "invalid netlink message: {ctx}"),
            Self::InvalidAttribute(ctx) => write!(f, "invalid netlink attribute: {ctx}"),
            Self::InvalidFamily(fam) => write!(f, "unsupported address family: {fam}"),
            Self::InvalidAddress(ctx) => write!(f, "invalid address attribute: {ctx}"),
            Self::BufferTooSmall => write!(f, "receive buffer too small"),
            Self::UnsupportedPlatform => {
                write!(f, "ctnetlink transport is unsupported on this platform")
            }
            Self::Timeout => write!(f, "netlink receive timeout"),
            Self::Enobufs => write!(f, "netlink receive overrun (ENOBUFS); retry dump"),
            Self::Netlink(code) => write!(f, "netlink kernel error {code}"),
            Self::Io { context, code } => write!(f, "{context} failed with errno {code}"),
            Self::IoOther(ctx) => write!(f, "{ctx} failed"),
        }
    }
}

impl std::error::Error for Error {}
