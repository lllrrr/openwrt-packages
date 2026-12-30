use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::{Duration, Instant};

use zora_device_id::{
    emit_match, emit_nft_match, is_client_ipv4, is_client_ipv6, parse_ipv4, parse_ipv6, parse_mac,
    DeviceError, DeviceId, DeviceRecord, DeviceResolver, IdentityMode, MacAddr, NftRuleTarget,
    ResolverConfig, SharedMacDetector,
};

fn ip4(s: &str) -> Ipv4Addr {
    s.parse().unwrap()
}

fn ip6(s: &str) -> Ipv6Addr {
    s.parse().unwrap()
}

fn mac(s: &str) -> MacAddr {
    parse_mac(s).unwrap()
}

fn emit_one(record: &DeviceRecord) -> String {
    let exprs = emit_match(record).unwrap();
    assert_eq!(exprs.len(), 1, "expected one expression: {exprs:?}");
    exprs.into_iter().next().unwrap()
}

fn bytes_grouped_by_canonical(
    resolver: &DeviceResolver,
    history: &HashMap<DeviceId, u64>,
) -> HashMap<DeviceId, u64> {
    let mut out: HashMap<DeviceId, u64> = HashMap::new();
    for (id, bytes) in history {
        let root = resolver.canonical_id(id);
        *out.entry(root).or_insert(0) += *bytes;
    }
    out
}

#[test]
fn strict_parsers_special_address_rejection_and_opaque_device_ids() {
    let mac_ok = parse_mac("AA-BB-CC-DD-EE-FF").unwrap();
    assert_eq!(mac_ok.as_canonical(), "aa:bb:cc:dd:ee:ff");
    assert!(parse_mac("02:42:ac:11:00:02").unwrap().is_laa());
    assert!(parse_mac("02:42:ac:11:00:02").unwrap().is_docker());
    let private_laa = parse_mac("de:ad:be:ef:00:01").unwrap();
    assert!(private_laa.is_laa() && !private_laa.is_docker());
    assert!(!parse_mac("00:11:22:33:44:55").unwrap().is_laa());

    for bad in [
        "",
        "aa:bb:cc:dd:ee",
        "aa:bb:cc:dd:ee:ff:00",
        "aa:bb:cc:dd:ee:gg",
        "aa:bb:cc:dd:ee:ff; drop",
        "aa:bb:cc:dd-ee:ff",
        " aabbccddeeff ",
        " aa:bb:cc:dd:ee:ff ",
        "00:00:00:00:00:00",
        "ff:ff:ff:ff:ff:ff",
        "01:00:5e:00:00:01",
        "33:33:00:00:00:01",
    ] {
        assert!(parse_mac(bad).is_err(), "bad/special MAC accepted: {bad:?}");
    }
    assert!(parse_ipv4("192.168.1.10").is_ok());
    for bad in [
        "",
        "999.1.1.1",
        "1.2.3.4; drop",
        "1.2.3",
        "1.2.3.4 extra",
        " 1.2.3.4 ",
        "0.0.0.0",
        "127.0.0.1",
        "169.254.1.1",
        "224.0.0.1",
        "239.255.255.250",
        "255.255.255.255",
    ] {
        assert!(
            parse_ipv4(bad).is_err(),
            "bad/special IPv4 accepted: {bad:?}"
        );
    }
    assert!(parse_ipv6("2001:db8::1").is_ok());
    for bad in [
        "",
        "2001:db8::1%eth0",
        "gggg::1",
        "2001:db8::1; drop",
        " 2001:db8::1 ",
        "::",
        "::1",
        "fe80::1",
        "fe80::abcd",
        "ff02::1",
        "ff00::1",
        "::ffff:192.0.2.1",
    ] {
        assert!(
            parse_ipv6(bad).is_err(),
            "bad/special IPv6 accepted: {bad:?}"
        );
    }
    assert!(!is_client_ipv4(&Ipv4Addr::new(0, 0, 0, 0)));
    assert!(!is_client_ipv6(&ip6("fe80::1")));

    let id = DeviceId::for_mac(mac_ok);
    assert!(id.as_str().starts_with("dev_"));
    assert_eq!(id.as_str().len(), 36);
    assert!(!id.as_str().contains("aa:bb"));
    assert_eq!(DeviceId::parse(id.as_str()).unwrap(), id);
    assert_eq!(id.as_str().parse::<DeviceId>().unwrap(), id);
    assert!(DeviceId::parse("aa:bb:cc:dd:ee:ff").is_err());
    assert!(DeviceId::parse("dev_short").is_err());
    assert_eq!(id, DeviceId::for_mac(mac_ok), "DeviceId must be stable");

    // Special MACs/addresses are rejected by observe_dual too.
    let mut resolver = DeviceResolver::new();
    let t0 = Instant::now();
    assert_eq!(
        resolver.observe_dual(MacAddr::new([0; 6]), Some(ip4("192.168.1.2")), None, t0),
        None
    );
    assert_eq!(
        resolver.observe_dual(mac_ok, Some(Ipv4Addr::new(0, 0, 0, 0)), None, t0),
        None
    );
    assert!(resolver.is_empty());
}

#[test]
fn five_clients_behind_repeater_split_after_grace_to_ip_only_vec() {
    let t0 = Instant::now();
    let repeater = mac("00:11:22:33:44:55"); // non-LAA unicast
    let ips: Vec<Ipv4Addr> = (10..15)
        .map(|last| format!("192.168.1.{last}").parse().unwrap())
        .collect();
    let mut resolver = DeviceResolver::new();

    for ip in &ips {
        resolver.observe_ipv4(repeater, *ip, t0);
    }
    // During grace: one Mac-keyed record with multiple IPv4s; emitter must
    // refuse an AP-wide ether block (multi-IPv4 guard).
    resolver.refresh_modes(t0 + Duration::from_secs(10));
    let early = resolver.records_for_mac(&repeater);
    assert_eq!(early.len(), 1);
    assert_eq!(early[0].identity_mode, IdentityMode::Mac);
    assert_eq!(early[0].ipv4s.len(), 5);
    assert!(matches!(
        emit_match(early[0]).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));
    assert!(matches!(
        emit_nft_match(early[0], &NftRuleTarget::ipv4(ips[0])).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));

    // Beyond 30s monotonic grace: all 5 clients split and switch to Ip mode.
    resolver.refresh_modes(t0 + Duration::from_secs(31));
    let records = resolver.records_for_mac(&repeater);
    assert_eq!(
        records.len(),
        5,
        "one record per IPv4 client behind repeater"
    );
    for rec in &records {
        assert_eq!(rec.identity_mode, IdentityMode::Ip);
        assert_eq!(rec.primary_mac, repeater);
        assert_eq!(rec.ipv4s.len(), 1);
        assert_eq!(rec.pinned_mode, None);
        let exprs = emit_match(rec).unwrap();
        assert_eq!(exprs.len(), 1);
        assert!(exprs[0].contains("ip saddr"), "{exprs:?}");
        assert!(
            !exprs[0].contains("ether saddr"),
            "must never block whole AP"
        );
    }
    let one = resolver.record_by_ipv4(ips[2]).unwrap();
    let exprs = emit_nft_match(one, &NftRuleTarget::ipv4(ips[2])).unwrap();
    assert_eq!(exprs, vec![format!("ip saddr {}", ips[2])]);
    let mut all_ips: Vec<Ipv4Addr> = records.iter().map(|r| r.ipv4s[0]).collect();
    all_ips.sort();
    assert_eq!(all_ips, ips);
}

#[test]
fn rotating_ipv6_slaac_privacy_correlates_for_non_shared_mac() {
    let t0 = Instant::now();
    let m = mac("00:11:22:33:44:55");
    let mut resolver = DeviceResolver::new();
    let mut first_id: Option<DeviceId> = None;
    for i in 0..10u16 {
        let ip = ip6(&format!("2001:db8::{:x}", 0x1000 + i));
        let id = resolver.observe_ipv6(m, ip, t0 + Duration::from_secs(i as u64));
        if let Some(prev) = &first_id {
            assert_eq!(&id, prev, "rotating RFC 4941 addresses stay one DeviceId");
        } else {
            first_id = Some(id.clone());
        }
    }
    assert_eq!(resolver.len(), 1, "zero ghost device explosion");
    let id = first_id.unwrap();
    let rec = resolver.record(&id).unwrap();
    assert_eq!(rec.ipv6s.len(), 10);
    assert_eq!(rec.identity_mode, IdentityMode::Mac);
    assert_eq!(rec.primary_mac, m);

    let v4 = ip4("192.168.1.20");
    let id2 = resolver
        .observe_dual(m, Some(v4), Some(ip6("2001:db8::ffff")), t0)
        .unwrap();
    assert_eq!(id2, id);
    let rec = resolver.record(&id).unwrap();
    assert_eq!(rec.ipv4s, vec![v4]);
    assert_eq!(rec.ipv6s.len(), 11);
    assert_eq!(emit_one(rec), format!("ether saddr {m}"));
    let dual_target = emit_nft_match(rec, &NftRuleTarget::both(v4, ip6("2001:db8::ffff"))).unwrap();
    assert_eq!(dual_target.len(), 2, "one match expression per L3 family");
    assert!(dual_target[0].starts_with(&format!("ether saddr {m} ip saddr ")));
    assert!(dual_target[1].starts_with(&format!("ether saddr {m} ip6 saddr ")));
    assert!(dual_target
        .iter()
        .all(|e| !(e.contains("ip saddr") && e.contains("ip6 saddr"))));
}

#[test]
fn private_wifi_laa_stays_mac_mode_until_detected_shared() {
    let t0 = Instant::now();
    let private_mac = mac("de:ad:be:ef:00:01");
    assert!(private_mac.is_laa() && !private_mac.is_docker());
    let mut resolver = DeviceResolver::new();
    let ip1 = ip4("192.168.1.60");
    let ip2 = ip4("192.168.1.61");
    let id1 = resolver.observe_ipv4(private_mac, ip1, t0);
    let rec = resolver.record(&id1).unwrap();
    assert_eq!(rec.identity_mode, IdentityMode::Mac);
    assert_eq!(emit_one(rec), format!("ether saddr {private_mac}"));
    // IPv6 privacy correlation also remains Mac-keyed before shared detection.
    let v6 = ip6("2001:db8::60");
    assert_eq!(resolver.observe_ipv6(private_mac, v6, t0), id1);

    // A second client behind the same MAC triggers split only after grace.
    let id2 = resolver.observe_ipv4(private_mac, ip2, t0);
    assert_eq!(id2, id1, "single record during grace");
    resolver.refresh_modes(t0 + Duration::from_secs(31));
    let recs = resolver.records_for_mac(&private_mac);
    assert_eq!(recs.len(), 2);
    assert!(recs.iter().all(|r| r.identity_mode == IdentityMode::Ip));
    for r in recs {
        let exprs = emit_match(r).unwrap();
        assert!(!exprs.is_empty());
        for expr in exprs {
            assert!(!expr.contains("ether saddr"));
            assert!(
                expr.starts_with("ip saddr ") || expr.starts_with("ip6 saddr "),
                "unexpected expression: {expr}"
            );
        }
    }
}

#[test]
fn docker_laa_defaults_ip_pin_override_and_ipv6_isolation() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let mut count = 0usize;
    for i in 0..50u8 {
        let last = i + 1;
        let docker_mac = mac(&format!("02:42:ac:11:00:{:02x}", 0x10 + i));
        assert!(docker_mac.is_laa() && docker_mac.is_docker());
        let ip = ip4(&format!("172.17.0.{last}"));
        let id = resolver.observe_ipv4(docker_mac, ip, t0);
        let rec = resolver.record(&id).unwrap();
        assert_eq!(rec.identity_mode, IdentityMode::Ip);
        assert_eq!(rec.primary_mac, docker_mac);
        assert_eq!(rec.ipv4s, vec![ip]);
        let exprs = emit_match(rec).unwrap();
        assert_eq!(exprs, vec![format!("ip saddr {ip}")]);
        resolver.pin_mode(&id, IdentityMode::Mac, t0).unwrap();
        let pinned = resolver.record(&id).unwrap();
        assert_eq!(pinned.identity_mode, IdentityMode::Mac);
        assert_eq!(pinned.pinned_mode, Some(IdentityMode::Mac));
        assert_eq!(emit_one(pinned), format!("ether saddr {docker_mac}"));
        resolver.unpin_mode(&id, t0).unwrap();
        assert_eq!(
            resolver.record(&id).unwrap().identity_mode,
            IdentityMode::Ip
        );
        count += 1;
    }
    assert_eq!(count, 50);
    assert_eq!(resolver.len(), 50);

    // Shared/Docker IPv6: independent IDs per IPv6 unless explicitly pinned.
    let docker_mac = mac("02:42:ac:11:00:99");
    let v4 = ip4("172.17.0.99");
    let v6a = ip6("2001:db8::99:a");
    let v6b = ip6("2001:db8::99:b");
    let id_v4 = resolver.observe_ipv4(docker_mac, v4, t0);
    let id_v6a = resolver.observe_ipv6(docker_mac, v6a, t0);
    let id_v6b = resolver.observe_ipv6(docker_mac, v6b, t0);
    assert_ne!(id_v6a, id_v4);
    assert_ne!(id_v6b, id_v6a);
    assert_eq!(resolver.record(&id_v6a).unwrap().ipv6s, vec![v6a]);
    assert_eq!(resolver.observe_ipv6(docker_mac, v6a, t0), id_v6a);
    // Re-observing IPv4 must not destroy IPv6-only Ip-mode records.
    assert_eq!(
        resolver.observe_ipv4(docker_mac, v4, t0 + Duration::from_secs(1)),
        id_v4
    );
    assert!(resolver.record(&id_v6a).is_some());
    assert!(resolver.record(&id_v6b).is_some());
    // Pinned IPv4 Docker record explicitly absorbs same-MAC IPv6.
    resolver.pin_mode(&id_v4, IdentityMode::Mac, t0).unwrap();
    let v6c = ip6("2001:db8::99:c");
    assert_eq!(resolver.observe_ipv6(docker_mac, v6c, t0), id_v4);
    let rec_v4 = resolver.record(&id_v4).unwrap();
    assert_eq!(rec_v4.identity_mode, IdentityMode::Mac);
    assert_eq!(rec_v4.ipv6s, vec![v6c]);

    // observe_dual preserves association on the matching IPv4 record.
    let docker2 = mac("02:42:ac:11:00:98");
    let v4b = ip4("172.17.0.98");
    let v6d = ip6("2001:db8::98:d");
    let id_dual = resolver
        .observe_dual(docker2, Some(v4b), Some(v6d), t0)
        .unwrap();
    let rec = resolver.record(&id_dual).unwrap();
    assert_eq!(rec.ipv4s, vec![v4b]);
    assert_eq!(rec.ipv6s, vec![v6d]);
    assert_eq!(rec.identity_mode, IdentityMode::Ip);
}

#[test]
fn shared_repeater_ipv6_isolation_and_dual_association() {
    let t0 = Instant::now();
    let repeater = mac("00:11:22:33:44:66");
    let mut resolver = DeviceResolver::new();
    let ip1 = ip4("192.168.1.71");
    let ip2 = ip4("192.168.1.72");
    let id1 = resolver.observe_ipv4(repeater, ip1, t0);
    let id2 = resolver.observe_ipv4(repeater, ip2, t0);
    assert_eq!(id1, id2);
    resolver.refresh_modes(t0 + Duration::from_secs(31));
    let v4_ids: Vec<DeviceId> = resolver
        .records_for_mac(&repeater)
        .into_iter()
        .map(|r| r.device_id.clone())
        .collect();
    assert_eq!(v4_ids.len(), 2);

    let v6a = ip6("2001:db8::71:a");
    let v6b = ip6("2001:db8::71:b");
    let id_v6a = resolver.observe_ipv6(repeater, v6a, t0 + Duration::from_secs(32));
    let id_v6b = resolver.observe_ipv6(repeater, v6b, t0 + Duration::from_secs(32));
    assert_ne!(id_v6a, id_v6b);
    assert!(!v4_ids.contains(&id_v6a) && !v4_ids.contains(&id_v6b));
    assert_eq!(
        resolver.record(&id_v6a).unwrap().identity_mode,
        IdentityMode::Ip
    );
    assert_eq!(resolver.record(&id_v6a).unwrap().ipv6s, vec![v6a]);

    // Another IPv4 reconciliation must leave IPv6-only Ip records intact.
    let ip3 = ip4("192.168.1.73");
    let id3 = resolver.observe_ipv4(repeater, ip3, t0 + Duration::from_secs(33));
    assert!(!v4_ids.contains(&id3));
    assert!(resolver.record(&id_v6a).is_some());
    assert!(resolver.record(&id_v6b).is_some());

    // Dual observation explicitly associates IPv6 with matching IPv4 record.
    let v6c = ip6("2001:db8::72:c");
    let id_dual = resolver
        .observe_dual(repeater, Some(ip2), Some(v6c), t0 + Duration::from_secs(34))
        .unwrap();
    let rec = resolver.resolve_record(&id_dual).unwrap();
    assert_eq!(rec.primary_mac, repeater);
    assert!(rec.ipv4s.contains(&ip2));
    assert!(rec.ipv6s.contains(&v6c));
    // v6a/v6b remain isolated even after re-reconciliation.
    assert_eq!(resolver.record_by_ipv6(v6a).unwrap().device_id, id_v6a);
}

#[test]
fn shared_repeater_pinned_client_never_absorbs_other_client_ipv6() {
    let t0 = Instant::now();
    let repeater = mac("00:11:22:33:44:77");
    let ip1 = ip4("192.168.1.74");
    let ip2 = ip4("192.168.1.75");
    let mut resolver = DeviceResolver::new();
    resolver.observe_ipv4(repeater, ip1, t0);
    resolver.observe_ipv4(repeater, ip2, t0);
    resolver.refresh_modes(t0 + Duration::from_secs(31));
    let pinned_id = resolver.record_by_ipv4(ip1).unwrap().device_id.clone();
    resolver
        .pin_mode(&pinned_id, IdentityMode::Mac, t0 + Duration::from_secs(32))
        .unwrap();
    assert_eq!(
        resolver.record(&pinned_id).unwrap().pinned_mode,
        Some(IdentityMode::Mac)
    );

    // Even though exactly one client is pinned Mac, shared-MAC IPv6 is keyed
    // by IPv6 and never absorbed onto that pinned client record.
    let v6_unknown = ip6("2001:db8::74:abcd");
    let v6_id = resolver.observe_ipv6(repeater, v6_unknown, t0 + Duration::from_secs(33));
    assert_ne!(v6_id, pinned_id);
    assert!(
        !resolver
            .record(&pinned_id)
            .unwrap()
            .ipv6s
            .contains(&v6_unknown),
        "pinned shared-repeater client absorbed another client's IPv6"
    );
    let v6_rec = resolver.record(&v6_id).unwrap();
    assert_eq!(v6_rec.identity_mode, IdentityMode::Ip);
    assert_eq!(v6_rec.ipv6s, vec![v6_unknown]);
}

#[test]
fn transient_dhcp_overlap_remove_ipv4_and_clamped_timestamps() {
    let t0 = Instant::now();
    let m = mac("00:11:22:33:44:88");
    let old_ip = ip4("192.168.1.81");
    let new_ip = ip4("192.168.1.82");
    let mut resolver = DeviceResolver::new();
    let id = resolver.observe_ipv4(m, old_ip, t0);
    let id_new = resolver.observe_ipv4(m, new_ip, t0 + Duration::from_secs(1));
    assert_eq!(id, id_new);

    // Old lease was observed before shared_since and never re-confirmed: no
    // permanent split from transient DHCP renewal overlap.
    resolver.refresh_modes(t0 + Duration::from_secs(40));
    let recs = resolver.records_for_mac(&m);
    assert_eq!(recs.len(), 1);
    assert_eq!(recs[0].identity_mode, IdentityMode::Mac);
    assert_eq!(recs[0].ipv4s, vec![old_ip, new_ip]);
    // Guard rejects multi-IPv4 Mac mode.
    assert!(matches!(
        emit_match(recs[0]).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));

    resolver.observe_ipv4(m, new_ip, t0 + Duration::from_secs(41));
    resolver.refresh_modes(t0 + Duration::from_secs(70));
    assert_eq!(resolver.records_for_mac(&m).len(), 1);

    // Explicit DHCP RELEASE / NUD FAILED removes old lease.
    assert!(resolver.remove_ipv4(m, old_ip));
    assert!(!resolver.remove_ipv4(m, old_ip));
    assert!(resolver.record_by_ipv4(old_ip).is_none());
    let rec = resolver.record_by_ipv4(new_ip).unwrap();
    assert_eq!(rec.ipv4s, vec![new_ip]);
    assert_eq!(rec.identity_mode, IdentityMode::Mac);

    // Out-of-order older timestamp must never move last_seen backwards.
    let last_before = rec.last_seen;
    let first_before = rec.first_seen;
    resolver.observe_ipv4(m, new_ip, t0 + Duration::from_secs(10));
    let rec = resolver.record_by_ipv4(new_ip).unwrap();
    assert!(rec.last_seen >= last_before, "last_seen moved backwards");
    assert_eq!(rec.first_seen, first_before);

    // Shared repeater release: removing one client keeps the other Ip record
    // and sticky known_shared routes a later client into Ip mode.
    let repeater = mac("00:11:22:33:44:89");
    let ip_a = ip4("192.168.1.91");
    let ip_b = ip4("192.168.1.92");
    let ip_c = ip4("192.168.1.93");
    let mut shared = DeviceResolver::new();
    shared.observe_ipv4(repeater, ip_a, t0);
    shared.observe_ipv4(repeater, ip_b, t0);
    shared.refresh_modes(t0 + Duration::from_secs(31));
    assert_eq!(shared.records_for_mac(&repeater).len(), 2);
    assert!(shared.remove_ipv4(repeater, ip_a));
    assert!(shared.record_by_ipv4(ip_a).is_none());
    assert_eq!(
        shared.record_by_ipv4(ip_b).unwrap().identity_mode,
        IdentityMode::Ip
    );
    let id_c = shared.observe_ipv4(repeater, ip_c, t0 + Duration::from_secs(400));
    let rec_c = shared.record(&id_c).unwrap();
    assert_eq!(rec_c.identity_mode, IdentityMode::Ip);
    assert_eq!(rec_c.ipv4s, vec![ip_c]);
    assert!(shared.record_by_ipv4(ip_b).is_some());
}

#[test]
fn idle_ttl_expiry_keeps_sticky_known_shared_and_return_stays_ip() {
    let t0 = Instant::now();
    let repeater = mac("00:11:22:33:44:99");
    let ips: Vec<Ipv4Addr> = (1..=5)
        .map(|last| format!("192.168.1.{}", 100 + last).parse().unwrap())
        .collect();
    let mut resolver = DeviceResolver::new();
    for ip in &ips {
        resolver.observe_ipv4(repeater, *ip, t0);
    }
    resolver.refresh_modes(t0 + Duration::from_secs(31));
    let before: Vec<DeviceId> = resolver
        .records_for_mac(&repeater)
        .into_iter()
        .map(|r| r.device_id.clone())
        .collect();
    assert_eq!(before.len(), 5);
    assert!(resolver.is_mac_known_shared(&repeater));
    let first_id = resolver.record_by_ipv4(ips[0]).unwrap().device_id.clone();

    // >300s active TTL: detector state expiring must not revert to Mac or
    // collapse multiple clients back into find_id_by_mac.
    resolver.refresh_modes(t0 + Duration::from_secs(400));
    let after: Vec<DeviceRecord> = resolver
        .records_for_mac(&repeater)
        .into_iter()
        .cloned()
        .collect();
    assert_eq!(after.len(), 5);
    assert!(after.iter().all(|r| r.identity_mode == IdentityMode::Ip));
    assert!(resolver.is_mac_known_shared(&repeater));

    let returned = resolver.observe_ipv4(repeater, ips[0], t0 + Duration::from_secs(401));
    assert_eq!(returned, first_id);
    let recs = resolver.records_for_mac(&repeater);
    assert_eq!(recs.len(), 5);
    assert!(recs.iter().all(|r| r.identity_mode == IdentityMode::Ip));
    assert!(resolver
        .record_by_ipv4(ips[0])
        .unwrap()
        .ipv4s
        .contains(&ips[0]));
    // Shared IPv6 after idle remains isolated Ip mode.
    let v6 = ip6("2001:db8::44:99");
    let v6_id = resolver.observe_ipv6(repeater, v6, t0 + Duration::from_secs(402));
    assert_eq!(
        resolver.record(&v6_id).unwrap().identity_mode,
        IdentityMode::Ip
    );
    assert_eq!(resolver.record_by_ipv6(v6).unwrap().device_id, v6_id);
}

#[test]
fn pin_isolation_one_of_five_and_pin_on_merged_child_undo() {
    let t0 = Instant::now();
    let repeater = mac("00:11:22:33:44:aa");
    let ips: Vec<Ipv4Addr> = (1..=5)
        .map(|last| format!("192.168.1.{}", 110 + last).parse().unwrap())
        .collect();
    let mut resolver = DeviceResolver::new();
    for ip in &ips {
        resolver.observe_ipv4(repeater, *ip, t0);
    }
    resolver.refresh_modes(t0 + Duration::from_secs(31));
    let target_id = resolver.record_by_ipv4(ips[1]).unwrap().device_id.clone();
    resolver
        .pin_mode(&target_id, IdentityMode::Mac, t0 + Duration::from_secs(32))
        .unwrap();
    let target = resolver.record(&target_id).unwrap();
    assert_eq!(target.identity_mode, IdentityMode::Mac);
    assert_eq!(target.pinned_mode, Some(IdentityMode::Mac));
    for other in &ips {
        if *other == ips[1] {
            continue;
        }
        let rec = resolver.record_by_ipv4(*other).unwrap();
        assert_eq!(rec.identity_mode, IdentityMode::Ip, "sibling mode smeared");
        assert_eq!(rec.pinned_mode, None, "sibling pin smeared");
    }
    // Re-observing another client / reconciliation must not smear or lose pin.
    resolver.observe_ipv4(repeater, ips[2], t0 + Duration::from_secs(33));
    assert_eq!(resolver.record_by_ipv4(ips[2]).unwrap().pinned_mode, None);
    assert_eq!(
        resolver.record_by_ipv4(ips[1]).unwrap().pinned_mode,
        Some(IdentityMode::Mac)
    );
    resolver
        .unpin_mode(&target_id, t0 + Duration::from_secs(34))
        .unwrap();
    assert_eq!(
        resolver.record_by_ipv4(ips[1]).unwrap().identity_mode,
        IdentityMode::Ip
    );

    // Pin on merged child mutates only that child's base record; undo keeps
    // each device's own pin and never smears siblings.
    let mut merged = DeviceResolver::new();
    let ma = mac("00:11:22:33:44:b1");
    let mb = mac("00:11:22:33:44:b2");
    let a = merged.observe_ipv4(ma, ip4("192.168.1.201"), t0);
    let b = merged.observe_ipv4(mb, ip4("192.168.1.202"), t0);
    let m = merged.merge(&a, &b, t0 + Duration::from_secs(1)).unwrap();
    merged
        .pin_mode(&a, IdentityMode::Ip, t0 + Duration::from_secs(2))
        .unwrap();
    assert_eq!(
        merged.record(&a).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
    assert_eq!(merged.record(&b).unwrap().pinned_mode, None);
    // Child pin does not rewrite the canonical root base.
    assert_eq!(merged.resolve_record(&a).unwrap().pinned_mode, None);
    merged.undo_merge(&m.alias_key).unwrap();
    assert_eq!(merged.canonical_id(&a), a);
    assert_eq!(merged.record(&a).unwrap().identity_mode, IdentityMode::Ip);
    assert_eq!(
        merged.record(&a).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
    assert_eq!(merged.record(&b).unwrap().pinned_mode, None);
    assert_eq!(merged.record(&b).unwrap().identity_mode, IdentityMode::Mac);

    // Pinning the merged root mutates only the root base; undo keeps it there.
    let m2 = merged.merge(&a, &b, t0 + Duration::from_secs(3)).unwrap();
    merged
        .pin_mode(&b, IdentityMode::Ip, t0 + Duration::from_secs(4))
        .unwrap();
    assert_eq!(
        merged.record(&b).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
    assert_eq!(
        merged.record(&a).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
    // A's pin was from earlier; clear A to prove B's pin did not touch A.
    merged.unpin_mode(&a, t0 + Duration::from_secs(5)).unwrap();
    assert_eq!(merged.record(&a).unwrap().pinned_mode, None);
    assert_eq!(
        merged.record(&b).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
    merged.undo_merge(&m2.alias_key).unwrap();
    assert_eq!(merged.record(&a).unwrap().pinned_mode, None);
    assert_eq!(
        merged.record(&b).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
    assert_eq!(merged.record(&b).unwrap().identity_mode, IdentityMode::Ip);
}

#[test]
fn merge_plus_reobserve_and_shared_split_preserves_merge_edges() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let ma = mac("00:11:22:33:44:c1");
    let mb = mac("00:11:22:33:44:c2");
    let ip_a = ip4("192.168.1.210");
    let ip_b = ip4("192.168.1.211");
    let ip_b2 = ip4("192.168.1.212");
    let a = resolver.observe_ipv4(ma, ip_a, t0);
    let b = resolver.observe_ipv4(mb, ip_b, t0);
    let m = resolver.merge(&a, &b, t0 + Duration::from_secs(1)).unwrap();

    // Re-observe B after merge: base B gets new IP, canonical merge sees it.
    let b_again = resolver.observe_ipv4(mb, ip_b2, t0 + Duration::from_secs(5));
    assert_eq!(b_again, b);
    assert_eq!(resolver.canonical_id(&a), b);
    let merged = resolver.resolve_record(&a).unwrap();
    assert!(merged.ipv4s.contains(&ip_a));
    assert!(merged.ipv4s.contains(&ip_b));
    assert!(merged.ipv4s.contains(&ip_b2));
    assert!(resolver.record_by_ipv4(ip_b2).is_some());
    resolver.undo_merge(&m.alias_key).unwrap();
    assert_eq!(resolver.record(&a).unwrap().ipv4s, vec![ip_a]);
    assert_eq!(
        resolver.record(&b).unwrap().ipv4s,
        vec![ip_b, ip_b2],
        "post-merge observation stays on B after undo"
    );

    // Shared split on a merged legacy MAC must preserve the active merge edge.
    let mut shared = DeviceResolver::new();
    let repeater = mac("00:11:22:33:44:c3");
    let d_mac = mac("00:11:22:33:44:c4");
    let ip_d = ip4("192.168.1.220");
    let ip_r1 = ip4("192.168.1.221");
    let ip_r2 = ip4("192.168.1.222");
    let r = shared.observe_ipv4(repeater, ip_r1, t0);
    assert_eq!(shared.observe_ipv4(repeater, ip_r2, t0), r);
    let d = shared.observe_ipv4(d_mac, ip_d, t0);
    let rm = shared.merge(&r, &d, t0 + Duration::from_secs(5)).unwrap();
    assert_eq!(shared.active_merge_count(), 1);
    shared.refresh_modes(t0 + Duration::from_secs(31));
    assert_eq!(
        shared.active_merge_count(),
        1,
        "merge edge deleted by split"
    );
    assert_eq!(shared.canonical_id(&r), d);
    let canonical_d = shared.resolve_record(&r).unwrap();
    assert!(canonical_d.ipv4s.contains(&ip_d));
    assert!(canonical_d.ipv4s.contains(&ip_r1));
    assert_eq!(canonical_d.identity_mode, IdentityMode::Ip);
    let sibling = shared.record_by_ipv4(ip_r2).unwrap();
    assert_eq!(sibling.identity_mode, IdentityMode::Ip);
    assert_eq!(sibling.primary_mac, repeater);
    assert_ne!(sibling.device_id, r);
    shared.undo_merge(&rm.alias_key).unwrap();
    assert_eq!(shared.active_merge_count(), 0);
    assert_eq!(shared.canonical_id(&r), r);
    assert!(shared.record(&r).is_some());
    assert!(shared.record_by_ipv4(ip_r1).is_some());
    assert!(shared.record_by_ipv4(ip_r2).is_some());
    assert!(shared.record_by_ipv4(ip_d).is_some());
}

#[test]
fn chain_merge_resolves_to_root_and_undo_in_reverse_order() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let macs = [
        mac("00:11:22:33:44:d1"),
        mac("00:11:22:33:44:d2"),
        mac("00:11:22:33:44:d3"),
    ];
    let ips: Vec<Ipv4Addr> = ["192.168.1.231", "192.168.1.232", "192.168.1.233"]
        .iter()
        .map(|s| ip4(s))
        .collect();
    let a = resolver.observe_ipv4(macs[0], ips[0], t0);
    let b = resolver.observe_ipv4(macs[1], ips[1], t0);
    let c = resolver.observe_ipv4(macs[2], ips[2], t0);
    let m1 = resolver.merge(&a, &b, t0 + Duration::from_secs(1)).unwrap();
    let m2 = resolver.merge(&b, &c, t0 + Duration::from_secs(2)).unwrap();
    assert_eq!(resolver.canonical_id(&a), c);
    assert_eq!(resolver.canonical_id(&b), c);
    assert_eq!(resolver.canonical_id(&c), c);
    let mut history: HashMap<DeviceId, u64> = HashMap::new();
    history.insert(a.clone(), 10);
    history.insert(b.clone(), 20);
    history.insert(c.clone(), 30);
    assert_eq!(bytes_grouped_by_canonical(&resolver, &history)[&c], 60);

    // Reverse order: undo newest link first, then older link.
    resolver.undo_merge(&m2.alias_key).unwrap();
    assert_eq!(resolver.canonical_id(&a), b);
    assert_eq!(resolver.canonical_id(&b), b);
    assert_eq!(resolver.canonical_id(&c), c);
    let grouped = bytes_grouped_by_canonical(&resolver, &history);
    assert_eq!(grouped[&b], 30);
    assert_eq!(grouped[&c], 30);
    assert_eq!(resolver.resolve_record(&a).unwrap().ipv4s.len(), 2);

    resolver.undo_merge(&m1.alias_key).unwrap();
    assert_eq!(resolver.canonical_id(&a), a);
    assert_eq!(resolver.canonical_id(&b), b);
    assert_eq!(resolver.canonical_id(&c), c);
    let grouped = bytes_grouped_by_canonical(&resolver, &history);
    assert_eq!(grouped[&a], 10);
    assert_eq!(grouped[&b], 20);
    assert_eq!(grouped[&c], 30);
    assert_eq!(resolver.active_merge_count(), 0);
}

#[test]
fn recompute_root_enforces_ip_for_shared_or_docker_members_not_private_laa() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let normal_mac = mac("00:11:22:33:44:e1");
    let private_mac = mac("de:ad:be:ef:00:e2");
    let docker_mac = mac("02:42:ac:11:00:e3");
    let a = resolver.observe_ipv4(normal_mac, ip4("192.168.1.241"), t0);
    let p = resolver.observe_ipv4(private_mac, ip4("192.168.1.242"), t0);
    let d = resolver.observe_ipv4(docker_mac, ip4("172.17.0.243"), t0);
    assert_eq!(
        resolver.record(&a).unwrap().identity_mode,
        IdentityMode::Mac
    );
    assert_eq!(
        resolver.record(&p).unwrap().identity_mode,
        IdentityMode::Mac
    );
    assert_eq!(resolver.record(&d).unwrap().identity_mode, IdentityMode::Ip);
    assert_eq!(
        resolver.resolve_record(&p).unwrap().identity_mode,
        IdentityMode::Mac
    );

    // Normal + private Wi-Fi LAA stays Mac (Decision #8).
    let m_private = resolver.merge(&p, &a, t0).unwrap();
    assert_eq!(
        resolver.resolve_record(&a).unwrap().identity_mode,
        IdentityMode::Mac
    );
    resolver.undo_merge(&m_private.alias_key).unwrap();

    // Normal + Docker child enforces Ip on the merged root.
    let m_docker = resolver.merge(&d, &a, t0).unwrap();
    assert_eq!(
        resolver.resolve_record(&a).unwrap().identity_mode,
        IdentityMode::Ip
    );
    resolver.undo_merge(&m_docker.alias_key).unwrap();

    // Normal root pinned Mac + Docker child still enforces Ip (P1-6).
    resolver.pin_mode(&a, IdentityMode::Mac, t0).unwrap();
    let m_pinned_docker = resolver.merge(&d, &a, t0).unwrap();
    assert_eq!(
        resolver.resolve_record(&a).unwrap().identity_mode,
        IdentityMode::Ip
    );
    resolver.undo_merge(&m_pinned_docker.alias_key).unwrap();
    assert_eq!(
        resolver.resolve_record(&a).unwrap().identity_mode,
        IdentityMode::Mac
    );
    resolver.unpin_mode(&a, t0).unwrap();
}

#[test]
fn nft_emitter_one_expression_per_family_sorted_sets_alias_macs_and_guards() {
    let now = Instant::now();
    let docker_mac = mac("02:42:ac:11:00:99");
    let empty_ip_record = DeviceRecord {
        device_id: DeviceId::for_mac(docker_mac),
        primary_mac: docker_mac,
        alias_macs: vec![],
        ipv4s: vec![],
        ipv6s: vec![],
        identity_mode: IdentityMode::Ip,
        pinned_mode: Some(IdentityMode::Ip),
        first_seen: now,
        last_seen: now,
    };
    let err = emit_match(&empty_ip_record).unwrap_err();
    assert!(matches!(err, DeviceError::NoAddressesForIpMode(_)));
    assert!(err.to_string().contains("refusing ether fallback"));

    // Docker Mac mode without explicit pin is refused.
    let unsafe_mac_record = DeviceRecord {
        identity_mode: IdentityMode::Mac,
        pinned_mode: None,
        ..empty_ip_record.clone()
    };
    assert!(matches!(
        emit_match(&unsafe_mac_record).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));

    let v4a = ip4("192.168.1.50");
    let v4b = ip4("192.168.1.10");
    let v6a = ip6("2001:db8::50");
    let v6b = ip6("2001:db8::10");
    let ip_mode_record = DeviceRecord {
        ipv4s: vec![v4a, v4b, v4a],
        ipv6s: vec![v6a, v6b, v6a],
        identity_mode: IdentityMode::Ip,
        pinned_mode: None,
        ..empty_ip_record.clone()
    };
    let exprs = emit_match(&ip_mode_record).unwrap();
    assert_eq!(exprs.len(), 2, "one rule expression per L3 family");
    assert_eq!(exprs[0], "ip saddr { 192.168.1.10, 192.168.1.50 }");
    assert_eq!(exprs[1], "ip6 saddr { 2001:db8::10, 2001:db8::50 }");
    assert!(exprs
        .iter()
        .all(|e| { !(e.contains("ip saddr") && e.contains("ip6 saddr")) }));
    assert_eq!(
        emit_nft_match(&ip_mode_record, &NftRuleTarget::ipv4(v4b)).unwrap(),
        vec![format!("ip saddr {v4b}")]
    );
    assert_eq!(
        emit_nft_match(&ip_mode_record, &NftRuleTarget::ipv6(v6b)).unwrap(),
        vec![format!("ip6 saddr {v6b}")]
    );
    let dual = emit_nft_match(&ip_mode_record, &NftRuleTarget::both(v4a, v6a)).unwrap();
    assert_eq!(dual.len(), 2);
    assert_eq!(dual[0], format!("ip saddr {v4a}"));
    assert_eq!(dual[1], format!("ip6 saddr {v6a}"));
    assert!(emit_nft_match(&ip_mode_record, &NftRuleTarget::ipv4(ip4("192.168.1.51"))).is_err());

    // Safe Mac identity with alias MACs emits a sorted/dedup ether set.
    let safe_mac = mac("00:11:22:33:44:55");
    let alias_b = mac("00:11:22:33:44:66");
    let alias_a = mac("00:11:22:33:44:44");
    let mac_record = DeviceRecord {
        device_id: DeviceId::for_mac(safe_mac),
        primary_mac: safe_mac,
        alias_macs: vec![alias_b, alias_a, alias_b],
        ipv4s: vec![v4a],
        ipv6s: vec![v6a],
        identity_mode: IdentityMode::Mac,
        pinned_mode: None,
        first_seen: now,
        last_seen: now,
    };
    assert_eq!(
        emit_match(&mac_record).unwrap(),
        vec![format!(
            "ether saddr {{ {}, {}, {} }}",
            alias_a, safe_mac, alias_b
        )]
    );
    let dual_target = emit_nft_match(&mac_record, &NftRuleTarget::both(v4a, v6a)).unwrap();
    assert_eq!(dual_target.len(), 2);
    assert!(dual_target[0].starts_with("ether saddr { "));
    assert!(dual_target[0].ends_with(&format!("ip saddr {v4a}")));
    assert!(dual_target[1].ends_with(&format!("ip6 saddr {v6a}")));
    assert!(dual_target
        .iter()
        .all(|e| !(e.contains("ip saddr") && e.contains("ip6 saddr"))));

    // Unsafe alias: unpinned Docker or special multicast/zero MAC.
    let bad_alias = DeviceRecord {
        alias_macs: vec![mac("02:42:ac:11:00:01")],
        ..mac_record.clone()
    };
    assert!(matches!(
        emit_match(&bad_alias).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));
    let special_alias = DeviceRecord {
        alias_macs: vec![MacAddr::new([0; 6])],
        ..mac_record.clone()
    };
    assert!(matches!(
        emit_match(&special_alias).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));
    // Private Wi-Fi LAA is allowed in Mac mode; Docker pinned to Mac allowed.
    let private_mac = mac("de:ad:be:ef:00:55");
    let private_record = DeviceRecord {
        device_id: DeviceId::for_mac(private_mac),
        primary_mac: private_mac,
        alias_macs: vec![],
        ipv4s: vec![v4a],
        ipv6s: vec![],
        identity_mode: IdentityMode::Mac,
        pinned_mode: None,
        first_seen: now,
        last_seen: now,
    };
    assert_eq!(
        emit_match(&private_record).unwrap(),
        vec![format!("ether saddr {private_mac}")]
    );
    let docker_pinned = DeviceRecord {
        identity_mode: IdentityMode::Mac,
        pinned_mode: Some(IdentityMode::Mac),
        ..empty_ip_record.clone()
    };
    assert_eq!(
        emit_match(&docker_pinned).unwrap(),
        vec![format!("ether saddr {docker_mac}")]
    );

    // Multi-IPv4 Mac mode is refused even during grace; special addresses fail.
    let grace_record = DeviceRecord {
        ipv4s: vec![v4a, v4b],
        ..mac_record.clone()
    };
    assert!(matches!(
        emit_match(&grace_record).unwrap_err(),
        DeviceError::UnsafeMacMode(_)
    ));
    assert!(emit_nft_match(&grace_record, &NftRuleTarget::ipv4(v4a)).is_err());
    let special_ip_record = DeviceRecord {
        ipv4s: vec![Ipv4Addr::new(0, 0, 0, 0)],
        ipv6s: vec![],
        identity_mode: IdentityMode::Ip,
        pinned_mode: Some(IdentityMode::Ip),
        ..empty_ip_record.clone()
    };
    assert!(emit_match(&special_ip_record).is_err());
}

#[test]
fn detector_and_resolver_caps_bound_state() {
    let t0 = Instant::now();
    let mut detector = SharedMacDetector::with_max_tracked_macs(
        Duration::from_secs(30),
        Duration::from_secs(300),
        2,
    );
    for i in 0..5u8 {
        let m = mac(&format!("00:11:22:33:55:{:02x}", i + 1));
        let ip_a = ip4(&format!("192.168.2.{}", 1 + i * 2));
        let ip_b = ip4(&format!("192.168.2.{}", 2 + i * 2));
        detector.observe_ipv4(m, ip_a, t0);
        detector.observe_ipv4(m, ip_b, t0);
        assert!(detector.is_shared(&m, t0 + Duration::from_secs(31)));
    }
    assert!(detector.tracked_mac_count() <= 2);
    assert!(detector.known_shared_count() <= 2);

    let mut resolver = DeviceResolver::with_config_and_caps(ResolverConfig::default(), 4, 6);
    for i in 0..20u8 {
        let m = mac(&format!("00:11:22:33:66:{:02x}", i + 1));
        let ip = ip4(&format!("192.168.3.{}", i + 1));
        resolver.observe_ipv4(m, ip, t0 + Duration::from_secs(i as u64));
    }
    assert!(resolver.len() <= 6, "resolver device cap exceeded");
    assert!(resolver.all_records().count() <= 6);
    assert!(resolver.tracked_mac_count() <= 4);
}

#[test]
fn reversible_merge_conservation_and_exact_undo_with_cycle_rejection() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let mac_a = mac("00:11:22:33:44:01");
    let mac_b = mac("00:11:22:33:44:02");
    let ip_a = ip4("192.168.1.101");
    let ip_b = ip4("192.168.1.102");
    let a = resolver
        .observe_dual(mac_a, Some(ip_a), Some(ip6("2001:db8::101")), t0)
        .unwrap();
    let b = resolver
        .observe_dual(mac_b, Some(ip_b), Some(ip6("2001:db8::102")), t0)
        .unwrap();

    let mut history: HashMap<DeviceId, u64> = HashMap::new();
    history.insert(a.clone(), 100);
    history.insert(b.clone(), 250);
    assert_eq!(bytes_grouped_by_canonical(&resolver, &history)[&b], 250);

    let merge = resolver.merge(&a, &b, t0 + Duration::from_secs(1)).unwrap();
    assert_eq!(merge.src_id, a);
    assert_eq!(merge.dst_id, b);
    assert!(merge.alias_key.contains(&a.to_string()));
    assert_eq!(merge.undo_snapshot.src_record.device_id, a);
    assert_eq!(merge.undo_snapshot.dst_record.device_id, b);
    assert_eq!(resolver.canonical_id(&a), b);
    assert_eq!(resolver.canonical_id(&b), b);
    let merged = resolver.resolve_record(&a).unwrap();
    assert_eq!(merged.device_id, b);
    assert!(merged.alias_macs.contains(&mac_a));
    assert!(merged.ipv4s.contains(&ip_a) && merged.ipv4s.contains(&ip_b));
    assert_eq!(merged.ipv6s.len(), 2);
    let grouped = bytes_grouped_by_canonical(&resolver, &history);
    assert_eq!(grouped.len(), 1);
    assert_eq!(grouped[&b], 350, "sum(merged) == sum(A) + sum(B)");
    assert_eq!(grouped.values().sum::<u64>(), 350);

    // Self-merge and reverse cycle are rejected.
    assert_eq!(
        resolver.merge(&a, &a, t0).unwrap_err(),
        DeviceError::SelfMerge
    );
    assert_eq!(
        resolver.merge(&b, &a, t0).unwrap_err(),
        DeviceError::MergeCycle
    );
    assert_eq!(
        resolver.canonical_id(&a),
        b,
        "rejected merge must not alter graph"
    );

    resolver.undo_merge(&merge.alias_key).unwrap();
    assert_eq!(resolver.canonical_id(&a), a);
    assert_eq!(resolver.canonical_id(&b), b);
    let grouped = bytes_grouped_by_canonical(&resolver, &history);
    assert_eq!(grouped[&a], 100, "exact original split restored for A");
    assert_eq!(grouped[&b], 250, "exact original split restored for B");
    let rec_a = resolver.record(&a).unwrap();
    let rec_b = resolver.record(&b).unwrap();
    assert_eq!(rec_a.ipv4s, vec![ip_a]);
    assert_eq!(rec_b.ipv4s, vec![ip_b]);
    assert_eq!(rec_b.alias_macs.len(), 0);
    assert!(resolver.undo_merge(&merge.alias_key).is_err());
}

#[test]
fn sibling_merge_undo_recomputes_remaining_children() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let macs = [
        mac("00:11:22:33:44:21"),
        mac("00:11:22:33:44:22"),
        mac("00:11:22:33:44:23"),
    ];
    let ips: Vec<Ipv4Addr> = ["192.168.1.21", "192.168.1.22", "192.168.1.23"]
        .iter()
        .map(|s| ip4(s))
        .collect();
    let a = resolver.observe_ipv4(macs[0], ips[0], t0);
    let b = resolver.observe_ipv4(macs[1], ips[1], t0);
    let x = resolver.observe_ipv4(macs[2], ips[2], t0);
    let m1 = resolver.merge(&a, &b, t0).unwrap();
    let m2 = resolver.merge(&x, &b, t0).unwrap();
    assert_eq!(resolver.canonical_id(&a), b);
    assert_eq!(resolver.canonical_id(&x), b);
    assert_eq!(resolver.resolve_record(&b).unwrap().ipv4s.len(), 3);

    // Undo A->B while X->B is still active: B keeps X and loses A.
    resolver.undo_merge(&m1.alias_key).unwrap();
    assert_eq!(resolver.canonical_id(&a), a);
    assert_eq!(resolver.canonical_id(&x), b);
    assert_eq!(resolver.canonical_id(&b), b);
    let rec_b = resolver.resolve_record(&b).unwrap();
    assert_eq!(rec_b.ipv4s, vec![ips[1], ips[2]]);
    assert!(!rec_b.ipv4s.contains(&ips[0]));

    resolver.undo_merge(&m2.alias_key).unwrap();
    let rec_b = resolver.resolve_record(&b).unwrap();
    assert_eq!(rec_b.ipv4s, vec![ips[1]]);
    assert_eq!(resolver.canonical_records().len(), 3);
}

#[test]
fn chain_merge_undo_older_link_first_keeps_remaining_subtree() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let macs = [
        mac("00:11:22:33:44:f1"),
        mac("00:11:22:33:44:f2"),
        mac("00:11:22:33:44:f3"),
    ];
    let ips: Vec<Ipv4Addr> = ["192.168.1.211", "192.168.1.212", "192.168.1.213"]
        .iter()
        .map(|s| ip4(s))
        .collect();
    let a = resolver.observe_ipv4(macs[0], ips[0], t0);
    let b = resolver.observe_ipv4(macs[1], ips[1], t0);
    let c = resolver.observe_ipv4(macs[2], ips[2], t0);
    let m1 = resolver.merge(&a, &b, t0 + Duration::from_secs(1)).unwrap();
    let m2 = resolver.merge(&b, &c, t0 + Duration::from_secs(2)).unwrap();
    let mut history: HashMap<DeviceId, u64> = HashMap::new();
    history.insert(a.clone(), 10);
    history.insert(b.clone(), 20);
    history.insert(c.clone(), 30);

    // m1-first undo while B->C remains active: A separates, B/C stay merged.
    resolver.undo_merge(&m1.alias_key).unwrap();
    assert_eq!(resolver.canonical_id(&a), a);
    assert_eq!(resolver.canonical_id(&b), c);
    assert_eq!(resolver.canonical_id(&c), c);
    let grouped = bytes_grouped_by_canonical(&resolver, &history);
    assert_eq!(grouped[&a], 10);
    assert_eq!(grouped[&c], 50);
    assert_eq!(resolver.resolve_record(&b).unwrap().ipv4s.len(), 2);

    // Then undo B->C: all three original devices split again.
    resolver.undo_merge(&m2.alias_key).unwrap();
    assert_eq!(resolver.canonical_id(&a), a);
    assert_eq!(resolver.canonical_id(&b), b);
    assert_eq!(resolver.canonical_id(&c), c);
    let grouped = bytes_grouped_by_canonical(&resolver, &history);
    assert_eq!(grouped[&a], 10);
    assert_eq!(grouped[&b], 20);
    assert_eq!(grouped[&c], 30);
}

#[test]
fn pinned_ip_child_with_pinned_mac_root_merges_as_ip() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::new();
    let a = resolver.observe_ipv4(mac("00:11:22:33:44:31"), ip4("192.168.1.31"), t0);
    let b = resolver.observe_ipv4(mac("00:11:22:33:44:32"), ip4("192.168.1.32"), t0);
    resolver.pin_mode(&a, IdentityMode::Mac, t0).unwrap();
    resolver.pin_mode(&b, IdentityMode::Ip, t0).unwrap();
    let m = resolver.merge(&b, &a, t0 + Duration::from_secs(1)).unwrap();
    let merged = resolver.resolve_record(&a).unwrap();
    assert_eq!(merged.identity_mode, IdentityMode::Ip);
    assert_eq!(merged.pinned_mode, Some(IdentityMode::Mac));

    resolver.undo_merge(&m.alias_key).unwrap();
    assert_eq!(
        resolver.record(&a).unwrap().identity_mode,
        IdentityMode::Mac
    );
    assert_eq!(
        resolver.record(&a).unwrap().pinned_mode,
        Some(IdentityMode::Mac)
    );
    assert_eq!(resolver.record(&b).unwrap().identity_mode, IdentityMode::Ip);
    assert_eq!(
        resolver.record(&b).unwrap().pinned_mode,
        Some(IdentityMode::Ip)
    );
}

#[test]
fn known_shared_live_records_are_not_evicted_by_cap() {
    let t0 = Instant::now();
    let mut resolver = DeviceResolver::with_config_and_caps(ResolverConfig::default(), 2, 100);
    let mut repeaters = Vec::new();
    for i in 0..3u8 {
        let r = mac(&format!("00:11:22:33:77:{:02x}", i + 1));
        let ip_a = ip4(&format!("192.168.4.{}", 1 + i * 2));
        let ip_b = ip4(&format!("192.168.4.{}", 2 + i * 2));
        resolver.observe_ipv4(r, ip_a, t0);
        resolver.observe_ipv4(r, ip_b, t0);
        resolver.refresh_modes(t0 + Duration::from_secs(31));
        assert_eq!(resolver.records_for_mac(&r).len(), 2);
        repeaters.push(r);
    }
    assert_eq!(
        resolver.known_shared_count(),
        3,
        "live shared repeaters must survive max_tracked_macs cap"
    );
    for r in &repeaters {
        assert!(
            resolver.is_mac_known_shared(r),
            "live repeater evicted: {r}"
        );
        assert_eq!(resolver.records_for_mac(r).len(), 2);
    }
}
