//! Typed errors for device identity, merge and nft emission.

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceError {
    InvalidMac(String),
    InvalidIpv4(String),
    InvalidIpv6(String),
    InvalidDeviceId(String),
    DeviceNotFound(String),
    SelfMerge,
    MergeCycle,
    UndoNotFound(String),
    InvalidTargetAddress(String),
    NoAddressesForIpMode(String),
    UnsafeMacMode(String),
}

impl fmt::Display for DeviceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMac(s) => write!(f, "invalid MAC address: {s}"),
            Self::InvalidIpv4(s) => write!(f, "invalid IPv4 address: {s}"),
            Self::InvalidIpv6(s) => write!(f, "invalid IPv6 address: {s}"),
            Self::InvalidDeviceId(s) => write!(f, "invalid device id: {s}"),
            Self::DeviceNotFound(id) => write!(f, "device not found: {id}"),
            Self::SelfMerge => write!(f, "cannot merge a device into itself"),
            Self::MergeCycle => write!(
                f,
                "merge would create a cycle or merge already-canonical aliases"
            ),
            Self::UndoNotFound(key) => write!(f, "merge alias not found: {key}"),
            Self::InvalidTargetAddress(msg) => write!(f, "invalid nft target address: {msg}"),
            Self::NoAddressesForIpMode(msg) => write!(
                f,
                "IdentityMode::Ip has no known IPv4/IPv6 address (refusing ether fallback): {msg}"
            ),
            Self::UnsafeMacMode(msg) => write!(f, "unsafe ether saddr emission refused: {msg}"),
        }
    }
}

impl std::error::Error for DeviceError {}
