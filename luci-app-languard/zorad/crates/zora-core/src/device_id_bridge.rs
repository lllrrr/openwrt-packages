//! Runtime bridge wiring `zora-device-id` (`DeviceResolver` + `emit_nft_match`)
//! into `ZoraDispatcher`, `history.db` `device_aliases`, and `nft_batch`.

use std::time::Instant;

use serde_json::{json, Value};
use zora_device_id::{
    emit_nft_match, parse_ipv4, parse_ipv6, parse_mac, DeviceId, DeviceRecord, DeviceResolver,
    IdentityMode, NftRuleTarget,
};

use crate::history_db::DeviceAliasRow;
use crate::nft_batch::validate_nft_mac;

/// Hydrate persisted reversible merge aliases from `history.db` into `DeviceResolver`.
pub(crate) fn hydrate_aliases(resolver: &mut DeviceResolver, rows: &[DeviceAliasRow]) {
    let now = Instant::now();
    for row in rows {
        let (Ok(src), Ok(dst)) = (DeviceId::parse(&row.src_id), DeviceId::parse(&row.dst_id)) else {
            continue;
        };
        if resolver.resolve_record(&src).is_some() && resolver.resolve_record(&dst).is_some() {
            let _ = resolver.merge(&src, &dst, now);
        }
    }
}

/// Feed IPv4/MAC and IPv6/MAC observations from ARP/DHCP/NDP into `DeviceResolver`.
pub(crate) fn observe_device_ip(
    resolver: &mut DeviceResolver,
    mac_raw: &str,
    ip_raw: &str,
    now: Instant,
) -> Option<DeviceId> {
    let mac = parse_mac(mac_raw).ok()?;
    if let Ok(v4) = parse_ipv4(ip_raw) {
        return Some(resolver.observe_ipv4(mac, v4, now));
    }
    if let Ok(v6) = parse_ipv6(ip_raw) {
        return Some(resolver.observe_ipv6(mac, v6, now));
    }
    None
}

/// Emit safe per-family nftables match expressions for a device MAC/ID via
/// `zora_device_id::emit_nft_match`.
///
/// Guarantees:
/// - `IdentityMode::Ip` (Docker `02:42:*`, shared AP/repeater MAC, or IP-pinned)
///   ALWAYS emits per-family `ip saddr` / `ip6 saddr` expressions and NEVER `ether saddr`.
/// - When `specific_ip` is provided for an IP-mode / shared / multi-IP MAC, emits ONLY
///   `ip saddr <specific_ip>` (or `ip6 saddr <specific_ip>`) so sibling clients behind the
///   same AP MAC are never collateral-blocked.
/// - `IdentityMode::Mac` emits `ether saddr` (including `{ m1, m2 }` for merged aliases).
/// - Unrecorded non-Docker MACs fall back cleanly to validated `ether saddr {mac}`.
pub(crate) fn resolve_nft_matches_for_device(
    resolver: &DeviceResolver,
    mac_or_id: &str,
    specific_ip: Option<&str>,
) -> Result<Vec<String>, String> {
    let trimmed = mac_or_id.trim();
    // 1. Direct DeviceId lookup (e.g. `dev_...`)
    if let Ok(dev_id) = DeviceId::parse(trimmed) {
        if let Some(rec) = resolver.resolve_record(&dev_id) {
            return emit_nft_match(rec, &NftRuleTarget::none()).map_err(|e| e.to_string());
        }
    }
    // 2. MAC lookup -> respect IdentityMode::Ip and specific_ip scoping
    if let Ok(mac) = parse_mac(trimmed) {
        let recs = resolver.records_for_mac(&mac);
        let is_ip_scoped = mac.is_docker()
            || resolver.is_mac_known_shared(&mac)
            || recs
                .iter()
                .any(|r| r.identity_mode == IdentityMode::Ip || r.ipv4s.len() > 1);
        if is_ip_scoped {
            if let Some(ip_str) = specific_ip.map(str::trim).filter(|s| !s.is_empty()) {
                if let Ok(v4) = parse_ipv4(ip_str) {
                    return Ok(vec![format!("ip saddr {v4}")]);
                }
                if let Ok(v6) = parse_ipv6(ip_str) {
                    return Ok(vec![format!("ip6 saddr {v6}")]);
                }
                return Err(format!(
                    "invalid specific IP '{ip_str}' for IP-mode MAC {mac}"
                ));
            }
            if !recs.is_empty() {
                let mut exprs = Vec::new();
                for rec in recs {
                    let mut part =
                        emit_nft_match(rec, &NftRuleTarget::none()).map_err(|e| e.to_string())?;
                    exprs.append(&mut part);
                }
                exprs.sort();
                exprs.dedup();
                return Ok(exprs);
            }
            return Err(format!(
                "refusing ether saddr match for IP-mode/Docker MAC {} without specific IP",
                mac
            ));
        }
        if !recs.is_empty() {
            let mut exprs = Vec::new();
            for rec in recs {
                let mut part =
                    emit_nft_match(rec, &NftRuleTarget::none()).map_err(|e| e.to_string())?;
                exprs.append(&mut part);
            }
            exprs.sort();
            exprs.dedup();
            return Ok(exprs);
        }
        let norm = validate_nft_mac(&mac.to_string())?;
        return Ok(vec![format!("ether saddr {norm}")]);
    }
    Err(format!("invalid device identifier or MAC: {trimmed}"))
}

#[cfg(test)]
pub(crate) fn resolve_nft_matches_for_mac(
    resolver: &DeviceResolver,
    mac_or_id: &str,
) -> Result<Vec<String>, String> {
    resolve_nft_matches_for_device(resolver, mac_or_id, None)
}

/// Compact device identity metadata emitted on device inventory / timeline / traffic rows.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct DeviceIdentityView {
    pub device_id: String,
    pub identity_mode: &'static str,
    pub alias_key: String,
    pub merged: bool,
}

/// Resolve canonical `device_id`, `identity_mode`, and active merge `alias_key`
/// for a device identified by `(mac_raw, ip_raw)`.
pub(crate) fn resolve_identity_for_device(
    resolver: &DeviceResolver,
    mac_raw: &str,
    ip_raw: &str,
) -> DeviceIdentityView {
    let v4 = parse_ipv4(ip_raw.trim()).ok();
    let v6 = if v4.is_none() {
        parse_ipv6(ip_raw.trim()).ok()
    } else {
        None
    };
    let mac = parse_mac(mac_raw.trim()).ok();

    let rec = v4
        .and_then(|ip| resolver.record_by_ipv4(ip))
        .or_else(|| v6.and_then(|ip| resolver.record_by_ipv6(ip)))
        .or_else(|| {
            mac.and_then(|m| {
                let recs = resolver.records_for_mac(&m);
                if let Some(ip4) = v4 {
                    if let Some(exact) = recs.iter().find(|r| r.ipv4s.contains(&ip4)) {
                        return Some(*exact);
                    }
                }
                recs.into_iter().next()
            })
        });

    if let Some(rec) = rec {
        let mode_str = match rec.identity_mode {
            IdentityMode::Mac => "mac",
            IdentityMode::Ip => "ip",
        };
        let mut merge_keys: Vec<&str> = resolver
            .active_merges()
            .filter(|m| {
                resolver.canonical_id(&m.dst_id) == rec.device_id
                    || resolver.canonical_id(&m.src_id) == rec.device_id
            })
            .map(|m| m.alias_key.as_str())
            .collect();
        merge_keys.sort_unstable();
        let alias_key = merge_keys.first().copied().unwrap_or("").to_string();
        let merged = !alias_key.is_empty();
        return DeviceIdentityView {
            device_id: rec.device_id.as_str().to_string(),
            identity_mode: mode_str,
            alias_key,
            merged,
        };
    }

    // Deterministic fallback for offline or IP-only entries not yet observed in resolver.
    if let Some(m) = mac {
        if m.is_docker() {
            if let Some(ip4) = v4 {
                return DeviceIdentityView {
                    device_id: DeviceId::for_ipv4(ip4).as_str().to_string(),
                    identity_mode: "ip",
                    alias_key: String::new(),
                    merged: false,
                };
            }
        }
        return DeviceIdentityView {
            device_id: DeviceId::for_mac(m).as_str().to_string(),
            identity_mode: if m.is_docker() { "ip" } else { "mac" },
            alias_key: String::new(),
            merged: false,
        };
    }
    if let Some(ip4) = v4 {
        return DeviceIdentityView {
            device_id: DeviceId::for_ipv4(ip4).as_str().to_string(),
            identity_mode: "ip",
            alias_key: String::new(),
            merged: false,
        };
    }
    if let Some(ip6) = v6 {
        return DeviceIdentityView {
            device_id: DeviceId::for_ipv6(ip6).as_str().to_string(),
            identity_mode: "ip",
            alias_key: String::new(),
            merged: false,
        };
    }
    DeviceIdentityView::default()
}

/// Insert `device_id`, `identity_mode`, `alias_key` (plus `merge_key` and `merged` when aliased)
/// into an emitted JSON object for device feeds (`list`, `devicetimeline`, `trafficlive`).
pub(crate) fn insert_identity_fields(
    obj: &mut serde_json::Map<String, Value>,
    ident: &DeviceIdentityView,
) {
    obj.insert("device_id".to_string(), json!(ident.device_id));
    obj.insert("identity_mode".to_string(), json!(ident.identity_mode));
    obj.insert("alias_key".to_string(), json!(ident.alias_key));
    if ident.merged {
        obj.insert("merge_key".to_string(), json!(ident.alias_key));
        obj.insert("merged".to_string(), json!(true));
    }
}

/// Serialize a `DeviceRecord` into a compact JSON view for RPC responses.
pub(crate) fn record_to_json(rec: &DeviceRecord) -> Value {
    let mode_str = match rec.identity_mode {
        IdentityMode::Mac => "mac",
        IdentityMode::Ip => "ip",
    };
    let pinned_str = rec.pinned_mode.map(|m| match m {
        IdentityMode::Mac => "mac",
        IdentityMode::Ip => "ip",
    });
    let mut macs: Vec<String> = vec![rec.primary_mac.to_string()];
    macs.extend(rec.alias_macs.iter().map(ToString::to_string));
    let ipv4s: Vec<String> = rec.ipv4s.iter().map(ToString::to_string).collect();
    let ipv6s: Vec<String> = rec.ipv6s.iter().map(ToString::to_string).collect();
    json!({
        "device_id": rec.device_id.as_str(),
        "identity_mode": mode_str,
        "pinned_mode": pinned_str,
        "macs": macs,
        "ipv4s": ipv4s,
        "ipv6s": ipv6s,
    })
}

pub(crate) fn parse_pin_mode(raw: &str) -> Result<Option<IdentityMode>, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "auto" | "none" => Ok(None),
        "mac" => Ok(Some(IdentityMode::Mac)),
        "ip" => Ok(Some(IdentityMode::Ip)),
        other => Err(format!("invalid pin mode '{other}': expected mac, ip, or auto")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_docker_and_shared_mac_never_emit_ether_saddr() {
        let mut resolver = DeviceResolver::new();
        let now = Instant::now();

        // Docker 02:42:* automatically selects IdentityMode::Ip -> ip saddr only.
        let d_id = observe_device_ip(&mut resolver, "02:42:ac:11:00:02", "172.17.0.2", now).unwrap();
        let exprs = resolve_nft_matches_for_mac(&resolver, d_id.as_str()).unwrap();
        assert_eq!(exprs, vec!["ip saddr 172.17.0.2"]);
        assert!(exprs.iter().all(|e| !e.contains("ether saddr")));

        // Private Wi-Fi LAA stays IdentityMode::Mac unless shared.
        let laa_id =
            observe_device_ip(&mut resolver, "0a:11:22:33:44:55", "192.168.1.50", now).unwrap();
        let laa_exprs = resolve_nft_matches_for_mac(&resolver, laa_id.as_str()).unwrap();
        assert_eq!(laa_exprs, vec!["ether saddr 0a:11:22:33:44:55"]);

        // Pinning a MAC device to IP switches emitted match to ip saddr immediately.
        resolver
            .set_pinned_mode(&laa_id, Some(IdentityMode::Ip), now)
            .unwrap();
        let pinned_exprs = resolve_nft_matches_for_mac(&resolver, "0a:11:22:33:44:55").unwrap();
        assert_eq!(pinned_exprs, vec!["ip saddr 192.168.1.50"]);
        assert!(pinned_exprs.iter().all(|e| !e.contains("ether saddr")));
    }

    #[test]
    fn test_merge_and_undo_emit_combined_then_restored_matches() {
        let mut resolver = DeviceResolver::new();
        let now = Instant::now();
        let a = observe_device_ip(&mut resolver, "aa:bb:cc:dd:ee:01", "192.168.1.11", now).unwrap();
        let b = observe_device_ip(&mut resolver, "aa:bb:cc:dd:ee:02", "192.168.1.11", now).unwrap();

        let rec = resolver.merge(&a, &b, now).unwrap();
        let merged_exprs = resolve_nft_matches_for_mac(&resolver, b.as_str()).unwrap();
        assert_eq!(
            merged_exprs,
            vec!["ether saddr { aa:bb:cc:dd:ee:01, aa:bb:cc:dd:ee:02 }"]
        );

        resolver.undo_merge(&rec.alias_key).unwrap();
        assert_eq!(
            resolve_nft_matches_for_mac(&resolver, a.as_str()).unwrap(),
            vec!["ether saddr aa:bb:cc:dd:ee:01"]
        );
        assert_eq!(
            resolve_nft_matches_for_mac(&resolver, b.as_str()).unwrap(),
            vec!["ether saddr aa:bb:cc:dd:ee:02"]
        );
    }
}
