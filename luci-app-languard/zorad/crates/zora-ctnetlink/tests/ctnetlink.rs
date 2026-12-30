use std::time::{Duration, Instant};

// Hardcoded Linux UAPI include/uapi/linux/netfilter/nfnetlink_conntrack.h
// numeric IDs. Fixtures use these local constants (never proto::CTA_*); a
// dedicated test asserts the crate constants match these exact values.
const CTA_TUPLE_ORIG: u16 = 1;
const CTA_TUPLE_REPLY: u16 = 2;
const CTA_STATUS: u16 = 3;
const CTA_PROTOINFO: u16 = 4;
const CTA_TIMEOUT: u16 = 7;
const CTA_MARK: u16 = 8;
const CTA_COUNTERS_ORIG: u16 = 9;
const CTA_COUNTERS_REPLY: u16 = 10;
const CTA_ID: u16 = 12;
const CTA_ZONE: u16 = 18;
const CTA_TUPLE_IP: u16 = 1;
const CTA_TUPLE_PROTO: u16 = 2;
const CTA_TUPLE_ZONE: u16 = 3;
const CTA_IP_V4_SRC: u16 = 1;
const CTA_IP_V4_DST: u16 = 2;
const CTA_IP_V6_SRC: u16 = 3;
const CTA_IP_V6_DST: u16 = 4;
const CTA_PROTO_NUM: u16 = 1;
const CTA_PROTO_SRC_PORT: u16 = 2;
const CTA_PROTO_DST_PORT: u16 = 3;
const CTA_PROTO_ICMP_ID: u16 = 4;
const CTA_PROTO_ICMP_TYPE: u16 = 5;
const CTA_PROTO_ICMP_CODE: u16 = 6;
const CTA_PROTO_ICMPV6_ID: u16 = 7;
const CTA_PROTO_ICMPV6_TYPE: u16 = 8;
const CTA_PROTO_ICMPV6_CODE: u16 = 9;
const CTA_COUNTERS_PACKETS: u16 = 1;
const CTA_COUNTERS_BYTES: u16 = 2;
const CTA_COUNTERS32_PACKETS: u16 = 3;
const CTA_COUNTERS32_BYTES: u16 = 4;
const CTA_PROTOINFO_TCP: u16 = 1;
const CTA_PROTOINFO_TCP_STATE: u16 = 1;
const NEW_FLAGS: u16 = 0x600; // NLM_F_CREATE | NLM_F_EXCL
use zora_ctnetlink::{
    detect_flow_offload, parse_netlink_messages, CtCounters, CtEntry, CtEventKind, CtMessageKind,
    CtTuple, FlowKey, IpAddr, Tracker, AF_INET, AF_INET6, FLOW_OFFLOAD_ACCOUNTING_NOTE,
    NLA_F_NESTED, NLMSG_DONE, NLMSG_ERROR, NLM_F_DUMP, NLM_F_MULTI, NLM_F_REPLACE, NLM_F_REQUEST,
    NFCT_MSG_DESTROY, NFCT_MSG_NEW, NFNL_SUBSYS_CTNETLINK,
};

fn nla(typ: u16, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity((4 + payload.len() + 3) & !3);
    out.extend_from_slice(&((4 + payload.len()) as u16).to_ne_bytes());
    out.extend_from_slice(&typ.to_ne_bytes());
    out.extend_from_slice(payload);
    while !out.len().is_multiple_of(4) {
        out.push(0);
    }
    out
}

fn nested(typ: u16, children: &[Vec<u8>]) -> Vec<u8> {
    let mut payload = Vec::new();
    for child in children {
        payload.extend_from_slice(child);
    }
    nla(typ | NLA_F_NESTED, &payload)
}

fn nfgenmsg(family: u8) -> Vec<u8> {
    vec![family, 0, 0, 0]
}

fn nlmsg(msg_type: u16, flags: u16, payload: &[u8]) -> Vec<u8> {
    assert_eq!(payload.len() % 4, 0, "test payloads are aligned");
    let len = 16 + payload.len();
    let mut out = Vec::with_capacity(len);
    out.extend_from_slice(&(len as u32).to_ne_bytes());
    out.extend_from_slice(&msg_type.to_ne_bytes());
    out.extend_from_slice(&flags.to_ne_bytes());
    out.extend_from_slice(&1u32.to_ne_bytes());
    out.extend_from_slice(&0u32.to_ne_bytes());
    out.extend_from_slice(payload);
    out
}

fn tuple_children_v4(
    src: [u8; 4],
    dst: [u8; 4],
    proto: u8,
    sport: u16,
    dport: u16,
) -> Vec<Vec<u8>> {
    let mut proto_attrs = vec![nla(CTA_PROTO_NUM, &[proto])];
    if sport != 0 {
        proto_attrs.push(nla(CTA_PROTO_SRC_PORT, &sport.to_be_bytes()));
    }
    if dport != 0 {
        proto_attrs.push(nla(CTA_PROTO_DST_PORT, &dport.to_be_bytes()));
    }
    vec![
        nested(
            CTA_TUPLE_IP,
            &[nla(CTA_IP_V4_SRC, &src), nla(CTA_IP_V4_DST, &dst)],
        ),
        nested(CTA_TUPLE_PROTO, &proto_attrs),
    ]
}

fn tuple_children_v6(
    src: [u8; 16],
    dst: [u8; 16],
    proto: u8,
    sport: u16,
    dport: u16,
) -> Vec<Vec<u8>> {
    vec![
        nested(
            CTA_TUPLE_IP,
            &[nla(CTA_IP_V6_SRC, &src), nla(CTA_IP_V6_DST, &dst)],
        ),
        nested(
            CTA_TUPLE_PROTO,
            &[
                nla(CTA_PROTO_NUM, &[proto]),
                nla(CTA_PROTO_SRC_PORT, &sport.to_be_bytes()),
                nla(CTA_PROTO_DST_PORT, &dport.to_be_bytes()),
            ],
        ),
    ]
}

fn counters_attr(typ: u16, packets: u64, bytes: u64) -> Vec<u8> {
    nested(
        typ,
        &[
            nla(CTA_COUNTERS_PACKETS, &packets.to_be_bytes()),
            nla(CTA_COUNTERS_BYTES, &bytes.to_be_bytes()),
        ],
    )
}

#[allow(clippy::too_many_arguments)]
fn entry_payload(
    family: u8,
    orig: &[Vec<u8>],
    reply: Option<&[Vec<u8>]>,
    id: u32,
    mark: u32,
    status: u32,
    timeout: u32,
    packets: u64,
    bytes: u64,
    tcp_state: Option<u8>,
) -> Vec<u8> {
    let mut attrs = vec![
        nested(CTA_TUPLE_ORIG, orig),
        counters_attr(CTA_COUNTERS_ORIG, packets, bytes),
        nla(CTA_ID, &id.to_be_bytes()),
        nla(CTA_MARK, &mark.to_be_bytes()),
        nla(CTA_STATUS, &status.to_be_bytes()),
        nla(CTA_TIMEOUT, &timeout.to_be_bytes()),
    ];
    if let Some(r) = reply {
        attrs.push(nested(CTA_TUPLE_REPLY, r));
        attrs.push(counters_attr(CTA_COUNTERS_REPLY, 1, 64));
    }
    if let Some(state) = tcp_state {
        attrs.push(nested(
            CTA_PROTOINFO,
            &[nested(
                CTA_PROTOINFO_TCP,
                &[nla(CTA_PROTOINFO_TCP_STATE, &[state])],
            )],
        ));
    }
    let mut payload = nfgenmsg(family);
    for attr in attrs {
        payload.extend_from_slice(&attr);
    }
    payload
}

fn parsed_entry(msg: &[u8]) -> CtEntry {
    let msgs = parse_netlink_messages(msg).unwrap();
    assert_eq!(msgs.len(), 1);
    msgs[0].entry.clone().unwrap()
}

#[allow(clippy::too_many_arguments)]
fn sample_entry(
    id: u32,
    src_last: u8,
    l4proto: u8,
    sport: u16,
    dport: u16,
    packets: u64,
    bytes: u64,
    mark: u32,
) -> CtEntry {
    CtEntry {
        id,
        family: AF_INET,
        tuple_orig: CtTuple {
            l3proto: AF_INET,
            l4proto,
            src: IpAddr::V4([192, 168, 1, src_last]),
            dst: IpAddr::V4([1, 1, 1, 1]),
            src_port: sport,
            dst_port: dport,
            icmp_id: None,
            icmp_type: None,
            icmp_code: None,
            zone: 0,
        },
        tuple_reply: None,
        counters_orig: Some(CtCounters::new(packets, bytes)),
        counters_reply: Some(CtCounters::default()),
        mark,
        status: 0,
        timeout: 120,
        tcp_state: None,
        zone: 0,
    }
}

#[test]
fn parse_ipv4_tcp_with_nested_attrs_and_tcp_state() {
    let orig = tuple_children_v4([192, 168, 1, 10], [93, 184, 216, 34], 6, 51234, 443);
    let reply = tuple_children_v4([93, 184, 216, 34], [192, 168, 1, 10], 6, 443, 51234);
    let payload = entry_payload(
        AF_INET,
        &orig,
        Some(&reply),
        0x01020304,
        0x55,
        0x12345678,
        600,
        7,
        7000,
        Some(3),
    );
    let raw = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &payload);
    let msgs = parse_netlink_messages(&raw).unwrap();
    assert_eq!(msgs.len(), 1);
    let msg = &msgs[0];
    assert_eq!(msg.kind, CtMessageKind::New);
    assert_eq!(msg.genmsg.family, AF_INET);
    let entry = msg.entry.as_ref().unwrap();
    assert_eq!(entry.id, 0x01020304);
    assert_eq!(entry.family, AF_INET);
    assert_eq!(entry.tuple_orig.l4proto, 6);
    assert_eq!(entry.tuple_orig.src, IpAddr::V4([192, 168, 1, 10]));
    assert_eq!(entry.tuple_orig.dst, IpAddr::V4([93, 184, 216, 34]));
    assert_eq!(entry.tuple_orig.src_port, 51234);
    assert_eq!(entry.tuple_orig.dst_port, 443);
    assert!(entry.tuple_reply.is_some());
    assert_eq!(entry.counters_orig, Some(CtCounters::new(7, 7000)));
    assert_eq!(entry.counters_reply, Some(CtCounters::new(1, 64)));
    assert_eq!(entry.mark, 0x55);
    assert_eq!(entry.status, 0x12345678);
    assert_eq!(entry.timeout, 600);
    assert_eq!(entry.tcp_state, Some(3));
    assert_eq!(entry.tuple_orig.src.to_string(), "192.168.1.10");
}

#[test]
fn parse_ipv4_udp_and_icmp_and_counter32_fallback() {
    let udp_orig = tuple_children_v4([10, 0, 0, 2], [8, 8, 8, 8], 17, 5353, 53);
    let payload = entry_payload(
        AF_INET,
        &udp_orig,
        None,
        9,
        0,
        0,
        30,
        2,
        200,
        None,
    );
    let entry = parsed_entry(&nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &payload));
    assert_eq!(entry.tuple_orig.l4proto, 17);
    assert_eq!(entry.tuple_orig.src_port, 5353);
    assert_eq!(entry.tuple_orig.dst_port, 53);
    assert!(entry.tuple_reply.is_none());
    assert_eq!(entry.counters_orig, Some(CtCounters::new(2, 200)));

    // ICMP with id/type/code.
    let icmp_orig = [
        nested(
            CTA_TUPLE_IP,
            &[
                nla(CTA_IP_V4_SRC, &[192, 168, 1, 3]),
                nla(CTA_IP_V4_DST, &[1, 1, 1, 1]),
            ],
        ),
        nested(
            CTA_TUPLE_PROTO,
            &[
                nla(CTA_PROTO_NUM, &[1u8]),
                nla(CTA_PROTO_ICMP_ID, &0x1234u16.to_be_bytes()),
                nla(CTA_PROTO_ICMP_TYPE, &[8u8]),
                nla(CTA_PROTO_ICMP_CODE, &[0u8]),
            ],
        ),
    ];
    let icmp_payload = entry_payload(
        AF_INET,
        &icmp_orig,
        None,
        11,
        0,
        0,
        30,
        1,
        84,
        None,
    );
    let icmp = parsed_entry(&nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &icmp_payload));
    assert_eq!(icmp.tuple_orig.l4proto, 1);
    assert_eq!(icmp.tuple_orig.icmp_id, Some(0x1234));
    assert_eq!(icmp.tuple_orig.icmp_type, Some(8));
    assert_eq!(icmp.tuple_orig.icmp_code, Some(0));

    // 32-bit counter attrs are accepted when 64-bit attrs are absent.
    let payload32 = {
        let mut payload = nfgenmsg(AF_INET);
        payload.extend_from_slice(&nested(CTA_TUPLE_ORIG, &udp_orig));
        payload.extend_from_slice(&nested(
            CTA_COUNTERS_ORIG,
            &[
                nla(CTA_COUNTERS32_PACKETS, &3u32.to_be_bytes()),
                nla(CTA_COUNTERS32_BYTES, &333u32.to_be_bytes()),
            ],
        ));
        payload.extend_from_slice(&nla(CTA_ID, &12u32.to_be_bytes()));
        nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &payload)
    };
    let e32 = parsed_entry(&payload32);
    assert_eq!(e32.counters_orig, Some(CtCounters::new(3, 333)));
}

#[test]
fn parse_ipv6_tcp_and_icmpv6_ports() {
    let v6_orig = tuple_children_v6(
        [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
        [0x26, 0x06, 0x47, 0x00, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11],
        6,
        40000,
        443,
    );
    let payload = entry_payload(
        AF_INET6,
        &v6_orig,
        None,
        0x77,
        0,
        0,
        120,
        4,
        4096,
        Some(1),
    );
    let entry = parsed_entry(&nlmsg(NFCT_MSG_NEW, NLM_F_MULTI, &payload));
    assert_eq!(entry.family, AF_INET6);
    assert_eq!(entry.tuple_orig.l3proto, AF_INET6);
    assert_eq!(entry.tuple_orig.l4proto, 6);
    assert_eq!(entry.tuple_orig.src_port, 40000);
    assert_eq!(entry.tuple_orig.dst_port, 443);
    assert_eq!(
        entry.tuple_orig.src,
        IpAddr::V6([
            0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1
        ])
    );
    assert!(entry.tuple_orig.src.is_v6());

    let icmp6_orig = [
        nested(
            CTA_TUPLE_IP,
            &[
                nla(
                    CTA_IP_V6_SRC,
                    &[0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                ),
                nla(
                    CTA_IP_V6_DST,
                    &[0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2],
                ),
            ],
        ),
        nested(
            CTA_TUPLE_PROTO,
            &[
                nla(CTA_PROTO_NUM, &[58u8]),
                nla(CTA_PROTO_ICMPV6_ID, &0x00ab_u16.to_be_bytes()),
                nla(CTA_PROTO_ICMPV6_TYPE, &[128u8]),
                nla(CTA_PROTO_ICMPV6_CODE, &[0u8]),
            ],
        ),
    ];
    let icmp6_payload = entry_payload(
        AF_INET6,
        &icmp6_orig,
        None,
        0x78,
        0,
        0,
        30,
        1,
        120,
        None,
    );
    let icmp6 = parsed_entry(&nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &icmp6_payload));
    assert_eq!(icmp6.tuple_orig.l4proto, 58);
    assert_eq!(icmp6.tuple_orig.icmp_id, Some(0x00ab));
    assert_eq!(icmp6.tuple_orig.icmp_type, Some(128));
}

#[test]
fn parser_skips_unknown_odd_padded_attrs_and_tuple_zone() {
    let orig = tuple_children_v4([10, 1, 2, 3], [10, 4, 5, 6], 6, 1234, 80);
    let mut payload = nfgenmsg(AF_INET);
    // Unknown attrs with 1-byte and 3-byte payloads exercise 4-byte padding.
    payload.extend_from_slice(&nla(999, &[0xaa]));
    payload.extend_from_slice(&nla(1000, &[1, 2, 3]));
    payload.extend_from_slice(&nested(
        CTA_TUPLE_ORIG,
        &orig.iter()
            .cloned()
            .chain(std::iter::once(nla(CTA_TUPLE_ZONE, &7u16.to_be_bytes())))
            .collect::<Vec<_>>(),
    ));
    payload.extend_from_slice(&counters_attr(CTA_COUNTERS_ORIG, 5, 500));
    payload.extend_from_slice(&nla(2001, &[]));
    payload.extend_from_slice(&nla(CTA_MARK, &0x99u32.to_be_bytes()));
    payload.extend_from_slice(&nla(CTA_ID, &3u32.to_be_bytes()));
    let raw = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &payload);
    let entry = parsed_entry(&raw);
    assert_eq!(entry.mark, 0x99);
    assert_eq!(entry.id, 3);
    assert_eq!(entry.tuple_orig.zone, 7);
    assert_eq!(entry.counters_orig, Some(CtCounters::new(5, 500)));
}

#[test]
fn parser_rejects_malformed_truncated_len_zero_and_len_three_without_panics() {
    // Empty buffer is a valid zero-message input; malformed headers are errors.
    assert!(parse_netlink_messages(&[]).unwrap().is_empty());

    for bad_len in [0u32, 3, 15, 16, 19, 9999] {
        let mut raw = [0u8; 16];
        raw[0..4].copy_from_slice(&bad_len.to_ne_bytes());
        raw[4..6].copy_from_slice(&NFCT_MSG_NEW.to_ne_bytes());
        assert!(
            parse_netlink_messages(&raw).is_err(),
            "nlmsg_len={bad_len} must fail"
        );
    }

    // Truncated nlattr header / payload / padding.
    let orig = tuple_children_v4([10, 0, 0, 1], [10, 0, 0, 2], 6, 1, 2);
    let mut valid_payload = nfgenmsg(AF_INET);
    valid_payload.extend_from_slice(&nested(CTA_TUPLE_ORIG, &orig));
    valid_payload.extend_from_slice(&counters_attr(CTA_COUNTERS_ORIG, 1, 10));
    valid_payload.extend_from_slice(&nla(CTA_ID, &1u32.to_be_bytes()));
    let valid_raw = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &valid_payload);

    for cut in 1..valid_raw.len() {
        assert!(
            parse_netlink_messages(&valid_raw[..cut]).is_err(),
            "prefix cut at {cut} must be rejected"
        );
    }

    // nla_len < 4 inside otherwise valid message.
    let mut bad_attr_payload = nfgenmsg(AF_INET);
    bad_attr_payload.extend_from_slice(&[3, 0, 1, 0]); // nla_len=3
    bad_attr_payload.resize(12, 0);
    let bad_attr_raw = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &bad_attr_payload);
    assert!(parse_netlink_messages(&bad_attr_raw).is_err());

    // nla_len pointing beyond the message boundary.
    let mut over_payload = nfgenmsg(AF_INET);
    over_payload.extend_from_slice(&[40, 0, 1, 0]); // nla_len=40 but only 4 present
    let over_raw = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &over_payload);
    assert!(parse_netlink_messages(&over_raw).is_err());

    // Attr with odd length missing required padding bytes.
    let mut missing_pad_payload = nfgenmsg(AF_INET);
    missing_pad_payload.extend_from_slice(&[5, 0, 99, 0, 0xaa]);
    missing_pad_payload.extend_from_slice(&[0, 0, 0]); // nlmsg payload stays aligned but attr claims 5 -> 8 needed
    // Build header with raw length including only the 5 attr bytes (not aligned): reject.
    let mut raw = Vec::new();
    let raw_len = 16 + 4 + 5;
    raw.extend_from_slice(&(raw_len as u32).to_ne_bytes());
    raw.extend_from_slice(&NFCT_MSG_NEW.to_ne_bytes());
    raw.extend_from_slice(&0u16.to_ne_bytes());
    raw.extend_from_slice(&1u32.to_ne_bytes());
    raw.extend_from_slice(&0u32.to_ne_bytes());
    raw.extend_from_slice(&nfgenmsg(AF_INET));
    raw.extend_from_slice(&[5, 0, 99, 0, 0xaa]);
    assert!(parse_netlink_messages(&raw).is_err());

    // Done/Error messages parse cleanly.
    let done_raw = nlmsg(NLMSG_DONE, NLM_F_MULTI, &[0, 0, 0, 0]);
    let done = parse_netlink_messages(&done_raw).unwrap();
    assert_eq!(done[0].kind, CtMessageKind::Done);
    let mut err_payload = (-105i32).to_ne_bytes().to_vec();
    err_payload.resize(4, 0);
    let err_raw = nlmsg(NLMSG_ERROR, 0, &err_payload);
    let err = parse_netlink_messages(&err_raw).unwrap();
    assert_eq!(err[0].kind, CtMessageKind::Error(-105i32));

    // Deterministic fuzz-style byte soup: zero panics, no hangs.
    let mut state = 0x1234_5678u32;
    for len in 0..96usize {
        let mut buf = vec![0u8; len];
        for b in &mut buf {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *b = (state >> 24) as u8;
        }
        let _ = parse_netlink_messages(&buf);
    }
}

#[test]
fn multi_tick_dump_update_and_destroy_conserve_bytes_exactly() {
    let t0 = Instant::now();
    let mut tracker = Tracker::new();
    let mut a = sample_entry(100, 10, 6, 40000, 443, 2, 100, 0);
    let b = sample_entry(200, 11, 17, 50000, 53, 1, 50, 0);

    let batch = tracker.apply_dump(&[a.clone(), b.clone()], t0);
    assert_eq!(batch.deltas.len(), 2);
    assert_eq!(batch.delta_bytes_sum(), 150);
    assert_eq!(batch.delta_packets_sum(), 3);
    assert_eq!(batch.active_entries, 2);
    let mut total_bytes: u64 = batch.delta_bytes_sum();

    // Next tick: A update +80, B unchanged -> only A delta emitted.
    let t1 = t0 + Duration::from_secs(2);
    a.counters_orig = Some(CtCounters::new(4, 180));
    let batch = tracker.apply_dump(&[a.clone(), b.clone()], t1);
    assert_eq!(batch.deltas.len(), 1);
    assert_eq!(batch.deltas[0].event, CtEventKind::Update);
    assert_eq!(batch.deltas[0].delta_bytes, 80);
    total_bytes += batch.delta_bytes_sum();

    // Same dump again -> zero deltas, no double counting.
    let batch = tracker.apply_dump(&[a.clone(), b.clone()], t1);
    assert!(batch.deltas.is_empty());
    assert_eq!(batch.delta_bytes_sum(), 0);

    // Explicit UPDATE with unchanged counters -> zero delta; DESTROY with final
    // counters already observed -> zero extra bytes and entry removed exactly once.
    let t2 = t1 + Duration::from_secs(2);
    let batch = tracker
        .apply_event(CtEventKind::Update, Some(&a), t2)
        .unwrap();
    assert!(batch.deltas.is_empty());
    let batch = tracker
        .apply_event(CtEventKind::Destroy, Some(&a), t2)
        .unwrap();
    assert_eq!(batch.deltas.len(), 1);
    assert_eq!(batch.deltas[0].event, CtEventKind::Destroy);
    assert_eq!(batch.deltas[0].delta_bytes, 0);
    assert_eq!(batch.delta_bytes_sum(), 0);
    assert_eq!(batch.removed, &[FlowKey::from_entry(&a)]);
    assert_eq!(batch.active_entries, 1);
    total_bytes += batch.delta_bytes_sum();

    // Full dump missing A prunes it without any extra delta (B remains).
    let batch = tracker.apply_dump(std::slice::from_ref(&b), t2);
    assert!(batch.removed.is_empty());
    assert!(batch.deltas.is_empty());
    assert_eq!(batch.active_entries, 1);
    // B disappears -> pruned, still no phantom delta.
    let batch = tracker.apply_dump(&[], t2);
    assert_eq!(batch.removed, &[FlowKey::from_entry(&b)]);
    assert_eq!(batch.active_entries, 0);
    total_bytes += batch.delta_bytes_sum();

    assert_eq!(total_bytes, 180 + 50, "exact byte sum == total transferred");
}

#[test]
fn counter_reset_and_ct_id_reuse_are_handled_without_mixing() {
    let t0 = Instant::now();
    let mut tracker = Tracker::new();
    let mut a = sample_entry(7, 20, 6, 40000, 80, 10, 1000, 0);
    let batch = tracker.apply_dump(&[a.clone()], t0);
    assert_eq!(batch.delta_bytes_sum(), 1000);

    // Counter decrease = reset; delta is taken from zero (not silently dropped).
    a.counters_orig = Some(CtCounters::new(2, 120));
    let batch = tracker.apply_dump(&[a.clone()], t0 + Duration::from_secs(1));
    assert_eq!(batch.deltas.len(), 1);
    assert!(batch.deltas[0].counter_reset);
    assert_eq!(batch.deltas[0].delta_bytes, 120);
    assert_eq!(batch.deltas[0].delta_packets, 2);

    a.counters_orig = Some(CtCounters::new(3, 150));
    let batch = tracker.apply_dump(&[a.clone()], t0 + Duration::from_secs(2));
    assert!(!batch.deltas[0].counter_reset);
    assert_eq!(batch.deltas[0].delta_bytes, 30);

    // Same CT ID with a different tuple key is a distinct flow (ID reuse).
    let reused = sample_entry(7, 21, 6, 40000, 80, 1, 40, 0);
    let batch = tracker.apply_dump(&[a.clone(), reused.clone()], t0 + Duration::from_secs(3));
    assert_eq!(batch.deltas.len(), 1);
    assert_eq!(batch.deltas[0].event, CtEventKind::New);
    assert_eq!(batch.deltas[0].delta_bytes, 40);
    assert_eq!(batch.active_entries, 2);
    assert_ne!(FlowKey::from_entry(&a), FlowKey::from_entry(&reused));
}

#[test]
fn monotonic_instant_staleness_and_flow_offload_helpers() {
    let t0 = Instant::now();
    let entry = sample_entry(1, 30, 6, 1000, 443, 1, 100, 0);
    let key = FlowKey::from_entry(&entry);
    let mut tracker = Tracker::new();
    tracker.apply_dump(&[entry], t0);
    let later = t0.checked_add(Duration::from_secs(7200)).unwrap();
    assert_eq!(
        tracker.entry_age(&key, later),
        Some(Duration::from_secs(7200))
    );
    assert_eq!(tracker.entry_first_seen(&key), Some(t0));
    assert_eq!(tracker.entry_last_seen(&key), Some(t0));
    let batch = tracker.prune_stale(later, Duration::from_secs(60));
    assert_eq!(batch.removed, &[key]);
    assert_eq!(batch.active_entries, 0);

    let sw = detect_flow_offload("chain forward { flow add @ft }");
    assert!(sw.software_offload && sw.offload_active && !sw.hardware_offload);
    let hw = detect_flow_offload(
        "flowtable ft { hook ingress priority 0; devices = { eth0 }; flags offload; }",
    );
    assert!(!hw.software_offload && hw.hardware_offload && hw.offload_active);
    let both = detect_flow_offload(
        "flowtable ft { hook ingress priority 0; devices = { eth0 }; flags offload; }\nchain forward { flow add @ft; }",
    );
    assert!(both.software_offload && both.hardware_offload && both.offload_active);
    let flag = detect_flow_offload("1");
    assert!(flag.offload_active && flag.software_offload);
    let off = detect_flow_offload("0");
    assert!(!off.offload_active && !off.software_offload && !off.hardware_offload);
    // UCI `uci show firewall` / option / whitespace+quote normalization.
    for sw_form in [
        "firewall.@defaults[0].flow_offloading='1'",
        "firewall.@defaults[0].flow_offloading=\"1\"",
        "flow_offloading='1'",
        "flow_offloading=\"1\"",
        "flow_offloading = 1",
        "option flow_offloading '1'",
        "flow_offload=1",
    ] {
        let info = detect_flow_offload(sw_form);
        assert!(info.software_offload, "software should be enabled: {sw_form}");
        assert!(!info.hardware_offload, "hardware should stay off: {sw_form}");
        assert!(info.offload_active);
    }
    for hw_form in [
        "option flow_offloading_hw '1'",
        "firewall.@defaults[0].flow_offloading_hw='1'",
        "hw_offload=1",
        "hw_offload = \"1\"",
    ] {
        let info = detect_flow_offload(hw_form);
        assert!(info.hardware_offload, "hardware should be enabled: {hw_form}");
        assert!(!info.software_offload, "software should stay off: {hw_form}");
        assert!(info.offload_active);
    }

    for negative in [
        "0",
        "'0'",
        "\"0\"",
        "flow_offload='0'",
        "flow_offloading='0'",
        "flow_offloading = 0",
        "firewall.@defaults[0].flow_offloading='0'",
        "option flow_offloading '0'",
        "option flow_offloading_hw '0'",
        "hw_offload=0",
        "flowtable ft { hook ingress priority 0; devices = { eth0 }; }",
        "# flow add @ft\n# flowtable ft { flags offload; }",
        "chain forward { # flow add @ft\n type filter hook forward priority 0; }",
    ] {
        let info = detect_flow_offload(negative);
        assert!(!info.offload_active, "must be inactive: {negative}");
        assert!(!info.software_offload && !info.hardware_offload, "must be false: {negative}");
    }
    assert!(FLOW_OFFLOAD_ACCOUNTING_NOTE.contains("honk"));
    assert!(FLOW_OFFLOAD_ACCOUNTING_NOTE.contains("double-counting"));
}

#[test]
fn optional_filter_separates_flows_and_prunes_out_of_scope_entries() {
    let t0 = Instant::now();
    let direct = sample_entry(1, 40, 6, 1000, 443, 1, 100, 0);
    let marked = sample_entry(2, 41, 6, 1001, 443, 1, 250, 7);
    let mut tracker = Tracker::new();
    let batch = tracker.apply_dump(&[direct.clone(), marked.clone()], t0);
    assert_eq!(batch.delta_bytes_sum(), 350);

    let t1 = t0 + Duration::from_secs(1);
    let mut direct2 = direct.clone();
    direct2.counters_orig = Some(CtCounters::new(2, 160));
    let batch = tracker.apply_dump_with_filter(
        &[direct2.clone(), marked.clone()],
        t1,
        |entry| entry.mark == 0,
    );
    assert_eq!(batch.delta_bytes_sum(), 60);
    assert_eq!(batch.removed, &[FlowKey::from_entry(&marked)]);
    assert_eq!(batch.active_entries, 1);
}

#[test]
fn tracker_reuses_hashmap_and_vec_buffers_across_ticks() {
    let t0 = Instant::now();
    let mut tracker = Tracker::new();
    let entries: Vec<CtEntry> = (0..16)
        .map(|i| sample_entry(i, (i + 1) as u8, 6, 1000 + i as u16, 443, 1, 100, 0))
        .collect();
    tracker.apply_dump(&entries, t0);
    let stats1 = tracker.buffer_stats();
    assert!(stats1.deltas_capacity >= 16);
    assert!(stats1.entries_capacity >= 16);

    for tick in 1..=3u64 {
        let updated: Vec<CtEntry> = entries
            .iter()
            .enumerate()
            .map(|(i, e)| {
                let mut x = e.clone();
                x.counters_orig = Some(CtCounters::new(1 + tick, 100 + tick * (i as u64 + 1)));
                x
            })
            .collect();
        tracker.apply_dump(&updated, t0 + Duration::from_secs(tick));
        let stats = tracker.buffer_stats();
        assert_eq!(stats.deltas_capacity, stats1.deltas_capacity);
        assert_eq!(stats.entries_capacity, stats1.entries_capacity);
        assert_eq!(stats.active_entries, 16);
    }

    // Removal buffer capacity remains allocated after prune and is reused.
    tracker.apply_dump(&[], t0 + Duration::from_secs(10));
    let stats_removed = tracker.buffer_stats();
    assert!(stats_removed.removed_capacity >= 16);
    assert_eq!(stats_removed.active_entries, 0);
    tracker.apply_dump(&entries, t0 + Duration::from_secs(11));
    let stats_again = tracker.buffer_stats();
    assert_eq!(stats_again.removed_capacity, stats_removed.removed_capacity);
}

#[test]
fn parser_constant_sanity_and_event_flag_classification() {
    assert_eq!(NFNL_SUBSYS_CTNETLINK, 1);
    assert_eq!(NFCT_MSG_NEW, 0x100);
    assert_eq!(NFCT_MSG_DESTROY, 0x102);
    let orig = tuple_children_v4([10, 0, 0, 1], [10, 0, 0, 2], 6, 1, 2);
    let payload = entry_payload(AF_INET, &orig, None, 1, 0, 0, 1, 1, 1, None);
    let update = parse_netlink_messages(&nlmsg(NFCT_MSG_NEW, NLM_F_REPLACE, &payload)).unwrap();
    assert_eq!(update[0].kind, CtMessageKind::Update);
    let no_flags = parse_netlink_messages(&nlmsg(NFCT_MSG_NEW, 0, &payload)).unwrap();
    assert_eq!(no_flags[0].kind, CtMessageKind::Update);
    let created = parse_netlink_messages(&nlmsg(NFCT_MSG_NEW, 0x400, &payload)).unwrap();
    assert_eq!(created[0].kind, CtMessageKind::New);
    let multi = parse_netlink_messages(&nlmsg(NFCT_MSG_NEW, NLM_F_MULTI, &payload)).unwrap();
    assert_eq!(multi[0].kind, CtMessageKind::New);
    let destroy = parse_netlink_messages(&nlmsg(NFCT_MSG_DESTROY, NLM_F_REQUEST, &payload)).unwrap();
    assert_eq!(destroy[0].kind, CtMessageKind::Destroy);
    let dump_req = nlmsg(
        zora_ctnetlink::NFCT_MSG_GET,
        NLM_F_REQUEST | NLM_F_DUMP,
        &nfgenmsg(0),
    );
    let parsed_req = parse_netlink_messages(&dump_req).unwrap();
    assert!(matches!(parsed_req[0].kind, CtMessageKind::Other(_)));
}

#[test]
fn uapi_cta_constants_match_linux_6_12_numeric_ids() {
    use zora_ctnetlink::proto as p;
    assert_eq!(p::CTA_TUPLE_ORIG, 1);
    assert_eq!(p::CTA_TUPLE_REPLY, 2);
    assert_eq!(p::CTA_STATUS, 3);
    assert_eq!(p::CTA_PROTOINFO, 4);
    assert_eq!(p::CTA_HELP, 5);
    assert_eq!(p::CTA_NAT_SRC, 6);
    assert_eq!(p::CTA_TIMEOUT, 7);
    assert_eq!(p::CTA_MARK, 8);
    assert_eq!(p::CTA_COUNTERS_ORIG, 9);
    assert_eq!(p::CTA_COUNTERS_REPLY, 10);
    assert_eq!(p::CTA_USE, 11);
    assert_eq!(p::CTA_ID, 12);
    assert_eq!(p::CTA_ZONE, 18);
    assert_eq!(p::CTA_TUPLE_IP, 1);
    assert_eq!(p::CTA_TUPLE_PROTO, 2);
    assert_eq!(p::CTA_TUPLE_ZONE, 3);
    assert_eq!(p::CTA_IP_V4_SRC, 1);
    assert_eq!(p::CTA_IP_V4_DST, 2);
    assert_eq!(p::CTA_IP_V6_SRC, 3);
    assert_eq!(p::CTA_IP_V6_DST, 4);
    assert_eq!(p::CTA_PROTO_NUM, 1);
    assert_eq!(p::CTA_PROTO_SRC_PORT, 2);
    assert_eq!(p::CTA_PROTO_DST_PORT, 3);
    assert_eq!(p::CTA_PROTO_ICMP_ID, 4);
    assert_eq!(p::CTA_PROTO_ICMP_TYPE, 5);
    assert_eq!(p::CTA_PROTO_ICMP_CODE, 6);
    assert_eq!(p::CTA_PROTO_ICMPV6_ID, 7);
    assert_eq!(p::CTA_PROTO_ICMPV6_TYPE, 8);
    assert_eq!(p::CTA_PROTO_ICMPV6_CODE, 9);
    assert_eq!(p::CTA_COUNTERS_PACKETS, 1);
    assert_eq!(p::CTA_COUNTERS_BYTES, 2);
    assert_eq!(p::CTA_COUNTERS32_PACKETS, 3);
    assert_eq!(p::CTA_COUNTERS32_BYTES, 4);
    assert_eq!(p::CTA_COUNTERS_PAD, 5);
    assert_eq!(p::CTA_PROTOINFO_TCP, 1);
    assert_eq!(p::CTA_PROTOINFO_TCP_STATE, 1);
}

#[test]
fn raw_linux_6_12_wire_fixture_with_counters_pad_and_top_zone() {
    assert_eq!(CTA_ZONE, 18);
    // Captured Linux 6.12 ctnetlink layout (x86_64 little-endian headers,
    // network-byte-order payloads) with CTA_COUNTERS_PAD and top-level CTA_ZONE,
    // and no CTA_TUPLE_ZONE (zone must fall back from CTA_ZONE).
    const RAW: &[u8] = &[
        0x04, 0x01, 0x00, 0x00, 0x00, 0x01, 0x02, 0x00, 0x44, 0x33, 0x22, 0x11,
        0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x34, 0x00, 0x01, 0x80,
        0x14, 0x00, 0x01, 0x80, 0x08, 0x00, 0x01, 0x00, 0xc0, 0xa8, 0x01, 0x0a,
        0x08, 0x00, 0x02, 0x00, 0x5d, 0xb8, 0xd8, 0x22, 0x1c, 0x00, 0x02, 0x80,
        0x05, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x06, 0x00, 0x02, 0x00,
        0xc8, 0x22, 0x00, 0x00, 0x06, 0x00, 0x03, 0x00, 0x01, 0xbb, 0x00, 0x00,
        0x34, 0x00, 0x02, 0x80, 0x14, 0x00, 0x01, 0x80, 0x08, 0x00, 0x01, 0x00,
        0x5d, 0xb8, 0xd8, 0x22, 0x08, 0x00, 0x02, 0x00, 0xc0, 0xa8, 0x01, 0x0a,
        0x1c, 0x00, 0x02, 0x80, 0x05, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00,
        0x06, 0x00, 0x02, 0x00, 0x01, 0xbb, 0x00, 0x00, 0x06, 0x00, 0x03, 0x00,
        0xc8, 0x22, 0x00, 0x00, 0x08, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x8e,
        0x10, 0x00, 0x04, 0x80, 0x0c, 0x00, 0x01, 0x80, 0x05, 0x00, 0x01, 0x00,
        0x03, 0x00, 0x00, 0x00, 0x08, 0x00, 0x07, 0x00, 0x00, 0x00, 0x02, 0x58,
        0x08, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x45, 0x24, 0x00, 0x09, 0x80,
        0x0c, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07,
        0x0c, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1b, 0x58,
        0x08, 0x00, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0x24, 0x00, 0x0a, 0x80,
        0x0c, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05,
        0x0c, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x13, 0x88,
        0x08, 0x00, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x00, 0x0b, 0x00,
        0x00, 0x00, 0x00, 0x02, 0x08, 0x00, 0x0c, 0x00, 0x01, 0x02, 0x03, 0x04,
        0x06, 0x00, 0x12, 0x00, 0x00, 0x07, 0x00, 0x00,
    ];
    let msgs = parse_netlink_messages(RAW).unwrap();
    assert_eq!(msgs.len(), 1);
    let msg = &msgs[0];
    assert_eq!(msg.header.len as usize, RAW.len());
    assert_eq!(msg.header.msg_type, 0x0100);
    assert_eq!(msg.header.flags, 0x0002);
    assert_eq!(msg.header.seq, 0x11223344);
    assert_eq!(msg.kind, CtMessageKind::New);
    let e = msg.entry.as_ref().unwrap();
    assert_eq!(e.id, 0x01020304);
    assert_eq!(e.family, AF_INET);
    assert_eq!(e.zone, 7);
    assert_eq!(e.tuple_orig.zone, 7, "CTA_ZONE must populate tuple zone fallback");
    assert_eq!(e.tuple_orig.src, IpAddr::V4([192, 168, 1, 10]));
    assert_eq!(e.tuple_orig.dst, IpAddr::V4([93, 184, 216, 34]));
    assert_eq!(e.tuple_orig.src_port, 51234);
    assert_eq!(e.tuple_orig.dst_port, 443);
    assert_eq!(
        e.tuple_reply.as_ref().unwrap().src,
        IpAddr::V4([93, 184, 216, 34])
    );
    assert_eq!(e.counters_orig, Some(CtCounters::new(7, 7000)));
    assert_eq!(e.counters_reply, Some(CtCounters::new(5, 5000)));
    assert_eq!(e.mark, 0x45);
    assert_eq!(e.status, 0x18e);
    assert_eq!(e.timeout, 600);
    assert_eq!(e.tcp_state, Some(3));
}

#[test]
fn partial_counter_events_preserve_previous_counters_without_false_reset() {
    let t0 = Instant::now();
    let mut tracker = Tracker::new();
    let mut full = sample_entry(500, 60, 6, 40000, 443, 10, 1000, 0);
    let batch = tracker.apply_dump(&[full.clone()], t0);
    assert_eq!(batch.delta_bytes_sum(), 1000);

    // Partial UPDATE event without CTA_COUNTERS_* must not reset or double count.
    let mut partial = full.clone();
    partial.counters_orig = None;
    partial.counters_reply = None;
    partial.mark = 9;
    let batch = tracker
        .apply_event(CtEventKind::Update, Some(&partial), t0 + Duration::from_secs(1))
        .unwrap();
    assert!(batch.deltas.is_empty());
    let key = FlowKey::from_entry(&full);
    assert_eq!(tracker.entry_counters(&key), Some(CtCounters::new(10, 1000)));

    // Later full counters continue from previous baseline (delta 50, not reset).
    full.counters_orig = Some(CtCounters::new(12, 1050));
    let batch = tracker
        .apply_event(CtEventKind::Update, Some(&full), t0 + Duration::from_secs(2))
        .unwrap();
    assert_eq!(batch.delta_bytes_sum(), 50);
    assert!(!batch.deltas[0].counter_reset);

    // DESTROY without counters emits zero delta and no false reset.
    let batch = tracker
        .apply_event(CtEventKind::Destroy, Some(&partial), t0 + Duration::from_secs(3))
        .unwrap();
    assert_eq!(batch.deltas.len(), 1);
    assert_eq!(batch.delta_bytes_sum(), 0);
    assert!(!batch.deltas[0].counter_reset);
    assert_eq!(batch.active_entries, 0);

    // New entry without counters defaults to (0,0).
    let mut zero = sample_entry(501, 61, 6, 40001, 443, 0, 0, 0);
    zero.counters_orig = None;
    zero.counters_reply = None;
    let batch = tracker.apply_dump(&[zero], t0 + Duration::from_secs(4));
    assert_eq!(batch.deltas.len(), 1);
    assert_eq!(batch.delta_bytes_sum(), 0);
}

#[test]
fn directional_tuple_zone_takes_precedence_over_top_level_cta_zone() {
    let orig = tuple_children_v4([10, 0, 0, 1], [10, 0, 0, 2], 6, 1, 2);
    let mut payload = nfgenmsg(AF_INET);
    payload.extend_from_slice(&nested(
        CTA_TUPLE_ORIG,
        &orig
            .iter()
            .cloned()
            .chain(std::iter::once(nla(
                CTA_TUPLE_ZONE,
                &3u16.to_be_bytes(),
            )))
            .collect::<Vec<_>>(),
    ));
    payload.extend_from_slice(&nla(CTA_ZONE, &18u16.to_be_bytes()));
    payload.extend_from_slice(&nla(CTA_ID, &9u32.to_be_bytes()));
    let e = parsed_entry(&nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &payload));
    assert_eq!(e.zone, 3);
    assert_eq!(e.tuple_orig.zone, 3);
}

#[test]
fn parser_uses_last_matching_attr_and_validates_family_and_scalar_lengths() {
    let orig = tuple_children_v4([10, 0, 0, 1], [10, 0, 0, 2], 6, 1, 2);
    let mut payload = nfgenmsg(AF_INET);
    payload.extend_from_slice(&nested(CTA_TUPLE_ORIG, &orig));
    payload.extend_from_slice(&nla(CTA_MARK, &1u32.to_be_bytes()));
    payload.extend_from_slice(&nla(CTA_MARK, &2u32.to_be_bytes())); // last wins
    payload.extend_from_slice(&nla(CTA_ID, &5u32.to_be_bytes()));
    let e = parsed_entry(&nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &payload));
    assert_eq!(e.mark, 2);

    // genmsg family mismatching tuple_orig l3proto is rejected.
    let mismatch = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &{
        let mut p = nfgenmsg(AF_INET6);
        p.extend_from_slice(&nested(CTA_TUPLE_ORIG, &orig));
        p.extend_from_slice(&nla(CTA_ID, &5u32.to_be_bytes()));
        p
    });
    assert!(parse_netlink_messages(&mismatch).is_err());

    // Scalar parser requires exact length (mark len 3 rejected).
    let short_mark = nlmsg(NFCT_MSG_NEW, NEW_FLAGS, &{
        let mut p = nfgenmsg(AF_INET);
        p.extend_from_slice(&nested(CTA_TUPLE_ORIG, &orig));
        p.extend_from_slice(&nla(CTA_MARK, &[1u8, 2, 3]));
        p
    });
    assert!(parse_netlink_messages(&short_mark).is_err());
}

#[test]
fn dump_result_requires_done_without_intr_or_enobufs() {
    use zora_ctnetlink::DumpResult;
    let ok = DumpResult {
        messages: vec![],
        entries: vec![],
        enobufs: false,
        dump_intr: false,
        done: true,
    };
    assert!(ok.is_usable_for_apply());
    let mut intr = ok.clone();
    intr.dump_intr = true;
    assert!(!intr.is_usable_for_apply());
    let mut enobufs = ok.clone();
    enobufs.enobufs = true;
    assert!(!enobufs.is_usable_for_apply());
    let mut incomplete = ok;
    incomplete.done = false;
    assert!(!incomplete.is_usable_for_apply());
}

#[cfg(not(target_os = "linux"))]
#[test]
fn non_linux_transport_is_clean_unsupported_platform_stub() {
    use zora_ctnetlink::Error;
    assert_eq!(
        zora_ctnetlink::open_netfilter_socket(0).unwrap_err(),
        Error::UnsupportedPlatform
    );
    assert_eq!(
        zora_ctnetlink::CtNetlinkClient::open_dump().unwrap_err(),
        Error::UnsupportedPlatform
    );
    assert_eq!(
        zora_ctnetlink::CtNetlinkClient::open_events(
            zora_ctnetlink::NFNLGRP_CONNTRACK_NEW | zora_ctnetlink::NFNLGRP_CONNTRACK_DESTROY
        )
        .unwrap_err(),
        Error::UnsupportedPlatform
    );
    assert_eq!(
        zora_ctnetlink::CtNetlinkClient::open_all_events().unwrap_err(),
        Error::UnsupportedPlatform
    );
    let err = Error::UnsupportedPlatform;
    assert!(err.is_unsupported_platform());
}
