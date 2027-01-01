//! Zora v4 lean Netlink conntrack collector (`zora-ctnetlink`).
//!
//! The crate is standalone and dependency-light: Linux socket/netlink plumbing
//! is isolated under `#[cfg(target_os = "linux")]` in [`linux`], while protocol
//! parsing and flow-offload detection are pure Rust and fully testable on any OS.
//!
//! - [`proto`]: strict `nfnetlink` / `ctnetlink` wire parser (typed structs, no JSON DOM)
//! - [`linux`]: Linux `NETLINK_NETFILTER` dump/event socket transport (portable
//!   `UnsupportedPlatform` stub on non-Linux)

pub mod linux;
pub mod proto;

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

/// Flow-offload detection from a flag string or an nftables ruleset fragment.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FlowOffloadInfo {
    pub software_offload: bool,
    pub hardware_offload: bool,
    pub offload_active: bool,
}

/// Detect software/hardware flow offload from an nftables ruleset fragment or
/// a UCI/flag input.
pub fn detect_flow_offload(nft_ruleset_or_flag: &str) -> FlowOffloadInfo {
    let cleaned = strip_hash_comments(nft_ruleset_or_flag);
    let normalized = normalize_offload_text(&cleaned);
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return FlowOffloadInfo::default();
    }

    if let Some(flag) = parse_bool_token(trimmed) {
        return FlowOffloadInfo {
            software_offload: flag,
            hardware_offload: false,
            offload_active: flag,
        };
    }

    let (uci_sw, uci_hw) = parse_uci_offload_flags(trimmed);
    let software_from_nft = trimmed.contains("flow add @") || trimmed.contains("flow offload @");
    let hardware_from_nft = flowtable_has_hw_offload(trimmed);

    let software_offload = uci_sw.unwrap_or(software_from_nft);
    let hardware_offload = uci_hw.unwrap_or(hardware_from_nft);
    FlowOffloadInfo {
        software_offload,
        hardware_offload,
        offload_active: software_offload || hardware_offload,
    }
}

fn normalize_offload_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let c = ch.to_ascii_lowercase();
        if c == '\'' || c == '"' {
            continue;
        }
        if c == '=' {
            while out.ends_with(' ') {
                out.pop();
            }
            out.push('=');
        } else if c.is_whitespace() {
            if !out.is_empty() && !out.ends_with(' ') && !out.ends_with('=') {
                out.push(' ');
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_bool_token(raw: &str) -> Option<bool> {
    let token = raw.trim().trim_matches(['\'', '"', ';']).trim();
    match token {
        "1" | "true" | "on" | "yes" | "enabled" => Some(true),
        "0" | "false" | "off" | "no" | "disabled" => Some(false),
        _ => None,
    }
}

fn classify_offload_key(raw_key: &str) -> Option<bool> {
    let key = raw_key
        .trim()
        .trim_matches(['\'', '"'])
        .rsplit('.')
        .next()
        .unwrap_or(raw_key);
    match key {
        "flow_offload" | "flow_offloading" => Some(false),
        "flow_offloading_hw" | "hw_offload" | "hw_offloading" | "flow_offload_hw" => Some(true),
        _ => None,
    }
}

fn parse_uci_offload_flags(normalized: &str) -> (Option<bool>, Option<bool>) {
    let mut sw: Option<bool> = None;
    let mut hw: Option<bool> = None;
    for line in normalized.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let mut i = 0;
        while i < tokens.len() {
            let token = tokens[i];
            if matches!(token, "option" | "list" | "config") {
                i += 1;
                continue;
            }
            let (key_part, value_part) = match token.split_once('=') {
                Some((k, v)) => (k, Some(v)),
                None => (token, None),
            };
            if let Some(is_hw) = classify_offload_key(key_part) {
                let value = if let Some(v) = value_part {
                    Some(v)
                } else if i + 1 < tokens.len() {
                    i += 1;
                    Some(tokens[i])
                } else {
                    None
                };
                if let Some(v) = value.and_then(parse_bool_token) {
                    if is_hw {
                        hw = Some(v);
                    } else {
                        sw = Some(v);
                    }
                }
            }
            i += 1;
        }
    }
    (sw, hw)
}

fn strip_hash_comments(input: &str) -> String {
    input
        .lines()
        .map(|line| line.split('#').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

fn flowtable_has_hw_offload(lower: &str) -> bool {
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find("flowtable") {
        let start = search_from + rel;
        let after = start + "flowtable".len();
        let Some(open_rel) = lower[after..].find('{') else {
            break;
        };
        let open = after + open_rel;
        let bytes = lower.as_bytes();
        let mut depth = 0usize;
        let mut end = None;
        for (idx, &b) in bytes.iter().enumerate().skip(open) {
            match b {
                b'{' => depth += 1,
                b'}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        end = Some(idx);
                        break;
                    }
                }
                _ => {}
            }
        }
        let Some(close) = end else {
            return false;
        };
        let block = &lower[open..=close];
        if block.contains("flags offload") {
            return true;
        }
        search_from = close + 1;
    }
    false
}

/// Accounting guidance for callers when flow offload or honk TPROXY is active:
/// offloaded flows may bypass conntrack counter updates/destroy events, and honk
/// intercepted flows also bypass conntrack. Reconcile the remainder against WAN
/// interface statistics instead of adding conntrack bytes on top of honk bytes.
pub const FLOW_OFFLOAD_ACCOUNTING_NOTE: &str = "Flow-offloaded or honk TPROXY flows bypass normal conntrack counter updates: use this collector for conntrack-visible flows, exclude honk-proxied tuples from direct accounting, and reconcile the residual against WAN interface statistics to avoid 2x double-counting.";
