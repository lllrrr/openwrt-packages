//! Safe nftables match emitter.
//!
//! Returns one complete rule match expression per L3 family (`Vec<String>`):
//! never a mixed `ip saddr X ip6 saddr Y` conjunction. `IdentityMode::Ip`
//! emits only `ip saddr` / `ip6 saddr` sets and fails closed on zero addresses;
//! `IdentityMode::Mac` emits `ether saddr <mac>` or `ether saddr { ... }` for
//! alias MACs (safety-checking every MAC and refusing ambiguous multi-IPv4
//! grace-period records).

use std::net::{Ipv4Addr, Ipv6Addr};

use crate::error::DeviceError;
use crate::model::{is_client_ipv4, is_client_ipv6, DeviceRecord, IdentityMode, MacAddr};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NftRuleTarget {
    pub ipv4: Option<Ipv4Addr>,
    pub ipv6: Option<Ipv6Addr>,
}

impl NftRuleTarget {
    pub fn none() -> Self {
        Self::default()
    }

    pub fn ipv4(ip: Ipv4Addr) -> Self {
        Self {
            ipv4: Some(ip),
            ipv6: None,
        }
    }

    pub fn ipv6(ip: Ipv6Addr) -> Self {
        Self {
            ipv4: None,
            ipv6: Some(ip),
        }
    }

    pub fn both(ipv4: Ipv4Addr, ipv6: Ipv6Addr) -> Self {
        Self {
            ipv4: Some(ipv4),
            ipv6: Some(ipv6),
        }
    }
}

fn sorted_dedup_ipv4(addrs: &[Ipv4Addr]) -> Vec<Ipv4Addr> {
    let mut out = addrs.to_vec();
    out.sort();
    out.dedup();
    out
}

fn sorted_dedup_ipv6(addrs: &[Ipv6Addr]) -> Vec<Ipv6Addr> {
    let mut out = addrs.to_vec();
    out.sort();
    out.dedup();
    out
}

fn format_ipv4_set(addrs: &[Ipv4Addr]) -> Option<String> {
    let addrs = sorted_dedup_ipv4(addrs);
    match addrs.len() {
        0 => None,
        1 => Some(format!("ip saddr {}", addrs[0])),
        _ => {
            let list = addrs
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(", ");
            Some(format!("ip saddr {{ {list} }}"))
        }
    }
}

fn format_ipv6_set(addrs: &[Ipv6Addr]) -> Option<String> {
    let addrs = sorted_dedup_ipv6(addrs);
    match addrs.len() {
        0 => None,
        1 => Some(format!("ip6 saddr {}", addrs[0])),
        _ => {
            let list = addrs
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(", ");
            Some(format!("ip6 saddr {{ {list} }}"))
        }
    }
}

fn validate_record_addresses(record: &DeviceRecord) -> Result<(), DeviceError> {
    for ip in &record.ipv4s {
        if !is_client_ipv4(ip) {
            return Err(DeviceError::InvalidTargetAddress(format!(
                "special/non-client IPv4 {ip} on device {}",
                record.device_id
            )));
        }
    }
    for ip in &record.ipv6s {
        if !is_client_ipv6(ip) {
            return Err(DeviceError::InvalidTargetAddress(format!(
                "special/non-client IPv6 {ip} on device {}",
                record.device_id
            )));
        }
    }
    Ok(())
}

fn validate_mac_for_ether(mac: &MacAddr, explicitly_pinned_mac: bool) -> Result<(), DeviceError> {
    if !mac.is_client() {
        return Err(DeviceError::UnsafeMacMode(format!(
            "special/non-client MAC {mac}"
        )));
    }
    if mac.is_docker() && !explicitly_pinned_mac {
        return Err(DeviceError::UnsafeMacMode(format!(
            "Docker MAC {mac} defaults to IdentityMode::Ip unless explicitly pinned to Mac"
        )));
    }
    Ok(())
}

fn ether_expression(record: &DeviceRecord) -> Result<String, DeviceError> {
    let explicitly_pinned_mac = record.pinned_mode == Some(IdentityMode::Mac);
    let mut macs: Vec<MacAddr> = Vec::with_capacity(1 + record.alias_macs.len());
    macs.push(record.primary_mac);
    macs.extend(record.alias_macs.iter().copied());
    for mac in &macs {
        validate_mac_for_ether(mac, explicitly_pinned_mac)?;
    }
    macs.sort();
    macs.dedup();
    let ether = if macs.len() == 1 {
        format!("ether saddr {}", macs[0])
    } else {
        let list = macs
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(", ");
        format!("ether saddr {{ {list} }}")
    };
    Ok(ether)
}

/// Emit one complete nft match expression per L3 family for `record`,
/// honoring optional target address filters.
pub fn emit_nft_match(
    record: &DeviceRecord,
    target: &NftRuleTarget,
) -> Result<Vec<String>, DeviceError> {
    validate_record_addresses(record)?;
    match record.identity_mode {
        IdentityMode::Ip => {
            if record.ipv4s.is_empty() && record.ipv6s.is_empty() {
                return Err(DeviceError::NoAddressesForIpMode(format!(
                    "device {} has zero IPv4/IPv6 addresses",
                    record.device_id
                )));
            }
            let all_targets = target.ipv4.is_none() && target.ipv6.is_none();
            let v4: Vec<Ipv4Addr> = match target.ipv4 {
                Some(ip) => {
                    if !is_client_ipv4(&ip) || !record.ipv4s.contains(&ip) {
                        return Err(DeviceError::InvalidTargetAddress(format!(
                            "{ip} is not a valid assigned address for device {}",
                            record.device_id
                        )));
                    }
                    vec![ip]
                }
                None if all_targets => record.ipv4s.clone(),
                None => Vec::new(),
            };
            let v6: Vec<Ipv6Addr> = match target.ipv6 {
                Some(ip) => {
                    if !is_client_ipv6(&ip) || !record.ipv6s.contains(&ip) {
                        return Err(DeviceError::InvalidTargetAddress(format!(
                            "{ip} is not a valid assigned address for device {}",
                            record.device_id
                        )));
                    }
                    vec![ip]
                }
                None if all_targets => record.ipv6s.clone(),
                None => Vec::new(),
            };
            let mut expressions = Vec::new();
            if let Some(expr) = format_ipv4_set(&v4) {
                expressions.push(expr);
            }
            if let Some(expr) = format_ipv6_set(&v6) {
                expressions.push(expr);
            }
            if expressions.is_empty() {
                return Err(DeviceError::NoAddressesForIpMode(format!(
                    "device {} has no selected IPv4/IPv6 target",
                    record.device_id
                )));
            }
            Ok(expressions)
        }
        IdentityMode::Mac => {
            if record.ipv4s.len() > 1 {
                return Err(DeviceError::UnsafeMacMode(format!(
                    "device {} has {} IPv4 addresses in Mac mode; refusing AP-wide ether block before split",
                    record.device_id,
                    record.ipv4s.len()
                )));
            }
            let ether = ether_expression(record)?;
            let v4_target = match target.ipv4 {
                Some(ip) => {
                    if !is_client_ipv4(&ip) || !record.ipv4s.contains(&ip) {
                        return Err(DeviceError::InvalidTargetAddress(format!(
                            "{ip} is not a valid assigned address for device {}",
                            record.device_id
                        )));
                    }
                    Some(ip)
                }
                None => None,
            };
            let v6_target = match target.ipv6 {
                Some(ip) => {
                    if !is_client_ipv6(&ip) || !record.ipv6s.contains(&ip) {
                        return Err(DeviceError::InvalidTargetAddress(format!(
                            "{ip} is not a valid assigned address for device {}",
                            record.device_id
                        )));
                    }
                    Some(ip)
                }
                None => None,
            };
            let mut expressions = Vec::new();
            match (v4_target, v6_target) {
                (None, None) => expressions.push(ether),
                (Some(v4), None) => expressions.push(format!("{ether} ip saddr {v4}")),
                (None, Some(v6)) => expressions.push(format!("{ether} ip6 saddr {v6}")),
                (Some(v4), Some(v6)) => {
                    expressions.push(format!("{ether} ip saddr {v4}"));
                    expressions.push(format!("{ether} ip6 saddr {v6}"));
                }
            }
            Ok(expressions)
        }
    }
}

/// Emit match expressions using all known addresses on the record.
pub fn emit_match(record: &DeviceRecord) -> Result<Vec<String>, DeviceError> {
    emit_nft_match(record, &NftRuleTarget::default())
}
