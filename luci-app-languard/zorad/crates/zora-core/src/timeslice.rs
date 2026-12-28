//! In-memory 2s time-slice snapshot ring + historical fallback queries for `snapshotslice`.
//!
//! The ring is pure RAM (never persisted to flash), strictly bounded by
//! `SNAPSHOT_RING_CAP`, and keeps only compact Top-N summaries per 2s tick.

use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};

/// 5 minutes at the 2s `honkpoll` cadence.
pub const SNAPSHOT_RING_CAP: usize = 150;
pub const TOP_CLIENTS: usize = 12;
pub const TOP_APPS: usize = 12;
pub const TOP_CLIENT_APPS: usize = 5;
pub const TOP_FLOWS: usize = 25;

const SNAPSHOT_MATCH_RADIUS_SEC: u64 = 4;
const SNAPSHOT_DNS_CAP: usize = 30;
const HISTORY_FLOW_CAP: usize = 40;
const HISTORY_DNS_CAP: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceClientApp {
    pub app: String,
    pub class: String,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub total_bps: u64,
    pub bytes: u64,
    pub direct_bps: u64,
    pub proxy_bps: u64,
    pub is_direct: bool,
    pub is_proxy: bool,
    pub flows: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceClient {
    pub ip: String,
    pub name: String,
    pub total_bps: u64,
    pub direct_bps: u64,
    pub proxy_bps: u64,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub bytes: u64,
    pub apps: Vec<SliceClientApp>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceApp {
    pub app: String,
    pub class: String,
    pub total_bps: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceFlow {
    pub src_ip: String,
    pub target: String,
    pub app: String,
    pub route: String,
    pub is_direct: bool,
    pub is_final: bool,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct TickSnapshot {
    pub ts: u64,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub clients: Vec<SliceClient>,
    pub apps: Vec<SliceApp>,
    pub flows: Vec<SliceFlow>,
}

impl TickSnapshot {
    pub fn is_empty(&self) -> bool {
        self.dn_bps == 0
            && self.up_bps == 0
            && self.clients.is_empty()
            && self.apps.is_empty()
            && self.flows.is_empty()
    }
}

fn flow_sort_total(f: &SliceFlow) -> u64 {
    f.dn_bps.saturating_add(f.up_bps)
}

/// Sort/truncate Top-N lists and record one contiguous tick into the bounded ring.
/// Empty frames are skipped; duplicate / <2s ticks coalesce by replacing the last frame.
pub fn record_tick_snapshot(ring: &mut VecDeque<TickSnapshot>, mut snap: TickSnapshot) {
    if snap.is_empty() {
        return;
    }
    snap.clients.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.ip.cmp(&b.ip))
    });
    snap.clients.truncate(TOP_CLIENTS);
    for client in &mut snap.clients {
        client.apps.sort_by(|a, b| {
            b.total_bps
                .cmp(&a.total_bps)
                .then_with(|| b.bytes.cmp(&a.bytes))
                .then_with(|| a.app.cmp(&b.app))
        });
        client.apps.truncate(TOP_CLIENT_APPS);
    }
    snap.apps.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.app.cmp(&b.app))
    });
    snap.apps.truncate(TOP_APPS);
    snap.flows.sort_by(|a, b| {
        flow_sort_total(b)
            .cmp(&flow_sort_total(a))
            .then_with(|| b.bytes.cmp(&a.bytes))
            .then_with(|| a.src_ip.cmp(&b.src_ip))
            .then_with(|| a.target.cmp(&b.target))
    });
    snap.flows.truncate(TOP_FLOWS);

    if let Some(last) = ring.back() {
        if snap.ts < last.ts {
            return;
        }
        if snap.ts == last.ts || snap.ts.saturating_sub(last.ts) < 2 {
            ring.pop_back();
        }
    }
    ring.push_back(snap);
    while ring.len() > SNAPSHOT_RING_CAP {
        ring.pop_front();
    }
}

fn dns_window_events(
    dns_log: &PersistentRingLog<DnsLogEntry>,
    center_ts: u64,
    window_sec: u64,
    cap: usize,
) -> Vec<Value> {
    let start = center_ts.saturating_sub(window_sec);
    let end = center_ts.saturating_add(window_sec);
    let mut out = Vec::with_capacity(cap.min(16));
    for entry in dns_log.iter_newest_first() {
        if entry.ts < start || entry.ts > end {
            continue;
        }
        if let Ok(v) = serde_json::to_value(entry) {
            out.push(v);
            if out.len() >= cap {
                break;
            }
        }
    }
    out
}

fn flow_bytes(entry: &FlowLogEntry) -> u64 {
    if entry.bytes > 0 {
        entry.bytes
    } else {
        entry.up.saturating_add(entry.dn)
    }
}

fn flow_to_slice(entry: &FlowLogEntry) -> SliceFlow {
    let target = if !entry.domain.trim().is_empty() {
        entry.domain.trim().to_string()
    } else {
        entry.dst_ip.clone()
    };
    let route = if !entry.outbound.trim().is_empty() {
        entry.outbound.clone()
    } else {
        entry.mode.clone()
    };
    SliceFlow {
        src_ip: entry.client_ip.clone(),
        target,
        app: entry.app.clone(),
        route,
        is_direct: entry.mode.eq_ignore_ascii_case("direct"),
        is_final: false,
        dn_bps: 0,
        up_bps: 0,
        bytes: flow_bytes(entry),
    }
}

fn aggregate_history_slice(
    entries: &[&FlowLogEntry],
    window_sec: u64,
) -> (Vec<SliceClient>, Vec<SliceApp>, Vec<SliceFlow>, u64, u64) {
    #[derive(Default)]
    struct HistAppAcc {
        bytes: u64,
        flow_count: u32,
        is_direct: bool,
        is_proxy: bool,
    }
    #[derive(Default)]
    struct HistClientAcc {
        name: String,
        direct_bytes: u64,
        proxy_bytes: u64,
        dn_bps: u64,
        up_bps: u64,
        bytes: u64,
        apps: HashMap<String, HistAppAcc>,
    }

    let divisor = window_sec.max(1);
    let mut client_map: HashMap<String, HistClientAcc> = HashMap::new();
    let mut app_map: HashMap<String, u64> = HashMap::new();
    let mut hist_dn_bps = 0u64;
    let mut hist_up_bps = 0u64;

    for entry in entries {
        let bytes = flow_bytes(entry);
        let is_direct = entry.mode.eq_ignore_ascii_case("direct");
        let acc = client_map.entry(entry.client_ip.clone()).or_default();
        if acc.name.trim().is_empty() && !entry.client_name.trim().is_empty() {
            acc.name = entry.client_name.clone();
        }
        acc.bytes = acc.bytes.saturating_add(bytes);
        acc.dn_bps = acc.dn_bps.saturating_add(entry.dn);
        acc.up_bps = acc.up_bps.saturating_add(entry.up);
        if is_direct {
            acc.direct_bytes = acc.direct_bytes.saturating_add(bytes);
        } else {
            acc.proxy_bytes = acc.proxy_bytes.saturating_add(bytes);
        }
        let app_key = entry.app.trim().to_string();
        let app_acc = acc.apps.entry(app_key.clone()).or_default();
        app_acc.bytes = app_acc.bytes.saturating_add(bytes);
        app_acc.flow_count = app_acc.flow_count.saturating_add(1);
        if is_direct {
            app_acc.is_direct = true;
        } else {
            app_acc.is_proxy = true;
        }
        if !app_key.is_empty() {
            let top_acc = app_map.entry(app_key).or_insert(0);
            *top_acc = top_acc.saturating_add(bytes);
        }
        hist_dn_bps = hist_dn_bps.saturating_add(entry.dn / divisor);
        hist_up_bps = hist_up_bps.saturating_add(entry.up / divisor);
    }

    let mut clients: Vec<SliceClient> = client_map
        .into_iter()
        .map(|(ip, acc)| {
            let direct_bps = acc.direct_bytes / divisor;
            let proxy_bps = acc.proxy_bytes / divisor;
            let dn_bps = acc.dn_bps / divisor;
            let up_bps = acc.up_bps / divisor;
            let mut apps: Vec<SliceClientApp> = acc
                .apps
                .into_iter()
                .map(|(app, a)| SliceClientApp {
                    app,
                    class: "other".to_string(),
                    dn_bps: 0,
                    up_bps: 0,
                    total_bps: 0,
                    bytes: a.bytes,
                    direct_bps: 0,
                    proxy_bps: 0,
                    is_direct: a.is_direct,
                    is_proxy: a.is_proxy,
                    flows: a.flow_count,
                })
                .collect();
            apps.sort_by(|a, b| {
                b.bytes
                    .cmp(&a.bytes)
                    .then_with(|| a.app.cmp(&b.app))
            });
            apps.truncate(TOP_CLIENT_APPS);
            SliceClient {
                ip,
                name: if acc.name.trim().is_empty() {
                    String::new()
                } else {
                    acc.name
                },
                total_bps: direct_bps.saturating_add(proxy_bps),
                direct_bps,
                proxy_bps,
                dn_bps,
                up_bps,
                bytes: acc.bytes,
                apps,
            }
        })
        .collect();
    clients.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.ip.cmp(&b.ip))
    });
    clients.truncate(TOP_CLIENTS);

    let mut apps: Vec<SliceApp> = app_map
        .into_iter()
        .map(|(app, bytes)| SliceApp {
            app,
            class: "other".to_string(),
            total_bps: bytes / divisor,
        })
        .collect();
    apps.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.app.cmp(&b.app))
    });
    apps.truncate(TOP_APPS);

    let flows: Vec<SliceFlow> = entries
        .iter()
        .take(HISTORY_FLOW_CAP)
        .map(|e| flow_to_slice(e))
        .collect();
    (clients, apps, flows, hist_dn_bps, hist_up_bps)
}

/// Query an exact 2s RAM frame within ±4s, otherwise fall back to flow/DNS log history
/// within `[ts - window_sec, ts + window_sec]` and clearly mark it as approximate.
pub fn query_snapshot_slice(
    ring: &VecDeque<TickSnapshot>,
    flow_log: &PersistentRingLog<FlowLogEntry>,
    dns_log: &PersistentRingLog<DnsLogEntry>,
    ts: u64,
    window_sec: u64,
) -> Value {
    let window_sec = window_sec.max(1);
    let mut best: Option<&TickSnapshot> = None;
    let mut best_diff = u64::MAX;
    for frame in ring {
        let diff = frame.ts.abs_diff(ts);
        if diff <= SNAPSHOT_MATCH_RADIUS_SEC && diff < best_diff {
            best = Some(frame);
            best_diff = diff;
        }
    }

    if let Some(frame) = best {
        return json!({
            "success": true,
            "running": true,
            "source": "snapshot_2s",
            "approximate": false,
            "requested_ts": ts,
            "frame_ts": frame.ts,
            "window_sec": window_sec,
            "dn_bps": frame.dn_bps,
            "up_bps": frame.up_bps,
            "clients": frame.clients,
            "apps": frame.apps,
            "flows": frame.flows,
            "dns": dns_window_events(dns_log, frame.ts, window_sec, SNAPSHOT_DNS_CAP),
        });
    }

    let start = ts.saturating_sub(window_sec);
    let end = ts.saturating_add(window_sec);
    let mut selected: Vec<&FlowLogEntry> = Vec::with_capacity(HISTORY_FLOW_CAP.min(16));
    for entry in flow_log.iter_newest_first() {
        if entry.ts < start || entry.ts > end {
            continue;
        }
        selected.push(entry);
    }
    let (clients, apps, flows, dn_bps, up_bps) = aggregate_history_slice(&selected, window_sec);
    let dns = dns_window_events(dns_log, ts, window_sec, HISTORY_DNS_CAP);

    json!({
        "success": true,
        "running": true,
        "source": "history_window",
        "approximate": true,
        "requested_ts": ts,
        "frame_ts": Value::Null,
        "window_sec": window_sec,
        "window_start": start,
        "window_end": end,
        "dn_bps": dn_bps,
        "up_bps": up_bps,
        "clients": clients,
        "apps": apps,
        "flows": flows,
        "dns": dns,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn test_dir(tag: &str) -> PathBuf {
        let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!(
            "zora-timeslice-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn client(ip: &str, total: u64) -> SliceClient {
        SliceClient {
            ip: ip.to_string(),
            name: format!("dev-{ip}"),
            total_bps: total,
            direct_bps: total / 2,
            proxy_bps: total - total / 2,
            dn_bps: total,
            up_bps: 0,
            bytes: 0,
            apps: Vec::new(),
        }
    }

    fn app_entry(app: &str, total_bps: u64, bytes: u64, direct: bool) -> SliceClientApp {
        SliceClientApp {
            app: app.to_string(),
            class: "other".to_string(),
            dn_bps: total_bps,
            up_bps: 0,
            total_bps,
            bytes,
            direct_bps: if direct { total_bps } else { 0 },
            proxy_bps: if direct { 0 } else { total_bps },
            is_direct: direct,
            is_proxy: !direct,
            flows: 1,
        }
    }

    fn flow(src: &str, target: &str, total: u64, bytes: u64) -> SliceFlow {
        SliceFlow {
            src_ip: src.to_string(),
            target: target.to_string(),
            app: "App".to_string(),
            route: "proxy".to_string(),
            is_direct: false,
            is_final: false,
            dn_bps: total / 2,
            up_bps: total - total / 2,
            bytes,
        }
    }

    #[test]
    fn test_ring_cap_150_eviction_and_coalesce_skip_empty() {
        let mut ring: VecDeque<TickSnapshot> = VecDeque::new();
        // Empty frames are skipped.
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 1,
                ..TickSnapshot::default()
            },
        );
        assert!(ring.is_empty());
        for i in 0..180u64 {
            let ts = 100 + i * 2;
            record_tick_snapshot(
                &mut ring,
                TickSnapshot {
                    ts,
                    dn_bps: 10,
                    up_bps: 5,
                    clients: vec![client("192.168.1.2", 10)],
                    ..TickSnapshot::default()
                },
            );
        }
        assert_eq!(ring.len(), SNAPSHOT_RING_CAP);
        assert_eq!(ring.front().map(|f| f.ts), Some(100 + (180 - 150) * 2));
        assert_eq!(ring.back().map(|f| f.ts), Some(100 + 179 * 2));

        // <2s delta coalesces into the last frame; duplicate ts replaces it.
        let before = ring.len();
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 100 + 179 * 2 + 1,
                dn_bps: 99,
                up_bps: 1,
                clients: vec![client("192.168.1.2", 99)],
                ..TickSnapshot::default()
            },
        );
        assert_eq!(ring.len(), before);
        assert_eq!(ring.back().unwrap().dn_bps, 99);
        assert_eq!(ring.back().unwrap().ts, 100 + 179 * 2 + 1);
    }

    #[test]
    fn test_top_n_sorting_and_truncation() {
        let mut ring = VecDeque::new();
        let clients = (0..20)
            .map(|i| client(&format!("192.168.1.{i}"), (i + 1) * 10))
            .collect();
        let apps = (0..20)
            .map(|i| SliceApp {
                app: format!("App{i}"),
                class: "other".to_string(),
                total_bps: (i + 1) * 100,
            })
            .collect();
        let flows = (0..25)
            .map(|i| flow("192.168.1.2", &format!("h{i}.example"), (i + 1) * 10, i))
            .collect();
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 1000,
                dn_bps: 100,
                up_bps: 50,
                clients,
                apps,
                flows,
            },
        );
        let snap = ring.back().unwrap();
        assert_eq!(snap.clients.len(), TOP_CLIENTS);
        assert_eq!(snap.apps.len(), TOP_APPS);
        assert_eq!(snap.flows.len(), TOP_FLOWS);
        assert_eq!(snap.clients[0].ip, "192.168.1.19");
        assert_eq!(snap.apps[0].app, "App19");
        assert_eq!(snap.flows[0].target, "h24.example");
    }

    #[test]
    fn test_exact_snapshot_hit_within_4s_and_dns_cap() {
        let dir = test_dir("hit");
        let mut dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        for i in 0..40u64 {
            dns_log.push(DnsLogEntry {
                ts: 1000,
                client_ip: "192.168.1.10".to_string(),
                client_name: "Mac".to_string(),
                domain: format!("d{i}.example"),
                qtype: "A".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: Vec::new(),
                source: "ebpf".to_string(),
            });
        }
        dns_log.push(DnsLogEntry {
            ts: 950,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Mac".to_string(),
            domain: "old.example".to_string(),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: Vec::new(),
            source: "ebpf".to_string(),
        });
        let flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mut ring = VecDeque::new();
        let snap = TickSnapshot {
            ts: 1000,
            dn_bps: 123,
            up_bps: 45,
            clients: vec![client("192.168.1.10", 123)],
            apps: vec![SliceApp {
                app: "YouTube".to_string(),
                class: "video".to_string(),
                total_bps: 123,
            }],
            flows: vec![flow("192.168.1.10", "youtube.com", 123, 456)],
        };
        ring.push_back(snap);
        // ±4s boundary still matches exact snapshot; frame_ts is exact.
        for query_ts in [996u64, 1000, 1004] {
            let res = query_snapshot_slice(&ring, &flow_log, &dns_log, query_ts, 4);
            assert_eq!(res["source"], "snapshot_2s");
            assert_eq!(res["frame_ts"], 1000);
            assert_eq!(res["clients"][0]["ip"], "192.168.1.10");
            assert_eq!(res["apps"][0]["class"], "video");
            assert_eq!(res["flows"][0]["target"], "youtube.com");
            let dns_hits = res["dns"].as_array().unwrap();
            assert_eq!(dns_hits.len(), SNAPSHOT_DNS_CAP);
            assert!(!dns_hits.iter().any(|d| d["domain"] == "old.example"));
        }
        // 5s outside exact radius falls back to history_window.
        let far = query_snapshot_slice(&ring, &flow_log, &dns_log, 1005, 4);
        assert_eq!(far["source"], "history_window");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_history_window_fallback_filters_aggregates_and_caps() {
        let dir = test_dir("history");
        let mut dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        for i in 0..50u64 {
            dns_log.push(DnsLogEntry {
                ts: 1990 + i,
                client_ip: "192.168.1.10".to_string(),
                client_name: "Mac".to_string(),
                domain: format!("d{i}.example"),
                qtype: "A".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: Vec::new(),
                source: "ebpf".to_string(),
            });
        }
        let mut flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mk_flow = |ts: u64, client_ip: &str, mode: &str, app: &str, bytes: u64| FlowLogEntry {
            ts,
            start_ts: ts.saturating_sub(2),
            client_ip: client_ip.to_string(),
            client_name: if client_ip.ends_with(".10") {
                "Mac".to_string()
            } else {
                "Phone".to_string()
            },
            domain: format!("host-{ts}.example"),
            dst_ip: "203.0.113.9".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: app.to_string(),
            outbound: mode.to_string(),
            node: String::new(),
            mode: mode.to_string(),
            up: bytes / 4,
            dn: bytes - bytes / 4,
            bytes,
        };
        for i in 0..45u64 {
            flow_log.push(mk_flow(1980 + i, "192.168.1.10", "proxy", "YouTube", 1000));
        }
        flow_log.push(mk_flow(2000, "192.168.1.11", "direct", "WeChat", 4000));
        flow_log.push(mk_flow(2500, "192.168.1.12", "direct", "Outside", 9000));

        let ring = VecDeque::new();
        let res = query_snapshot_slice(&ring, &flow_log, &dns_log, 2000, 30);
        assert_eq!(res["source"], "history_window");
        assert_eq!(res["approximate"], true);
        assert_eq!(res["flows"].as_array().unwrap().len(), HISTORY_FLOW_CAP);
        assert_eq!(res["dns"].as_array().unwrap().len(), HISTORY_DNS_CAP);
        let flows = res["flows"].as_array().unwrap();
        // Chronological selection is newest-first from the ring log; newest window entry is Direct.
        assert!(flows.iter().any(|f| f["src_ip"] == "192.168.1.11" && f["is_direct"] == true));
        assert!(!flows.iter().any(|f| f["target"] == "host-2500.example"));
        let clients = res["clients"].as_array().unwrap();
        assert!(!clients.is_empty());
        assert!(clients.iter().any(|c| c["ip"] == "192.168.1.10"));
        assert!(clients.iter().any(|c| c["ip"] == "192.168.1.11" && c["direct_bps"].as_u64().unwrap() > 0));
        let apps = res["apps"].as_array().unwrap();
        assert!(apps.iter().any(|a| a["app"] == "YouTube" && a["total_bps"].as_u64().unwrap() > 0));
        assert!(apps.iter().any(|a| a["app"] == "WeChat"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_record_tick_snapshot_sorts_and_caps_client_apps() {
        let mut ring = VecDeque::new();
        let mut c = client("192.168.1.20", 1000);
        c.apps = vec![
            app_entry("LowRate", 50, 9000, true),
            app_entry("HighRateSmallBytes", 900, 100, false),
            app_entry("MidRateBigBytes", 900, 5000, false),
            app_entry("AppA", 10, 10, true),
            app_entry("AppB", 20, 20, true),
            app_entry("AppC", 30, 30, true),
            app_entry("AppD", 40, 40, true),
        ];
        c.dn_bps = 800;
        c.up_bps = 200;
        c.bytes = 12345;
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 2000,
                dn_bps: 800,
                up_bps: 200,
                clients: vec![c],
                ..TickSnapshot::default()
            },
        );
        let snap = ring.back().unwrap();
        let got = &snap.clients[0];
        assert_eq!(got.dn_bps, 800);
        assert_eq!(got.up_bps, 200);
        assert_eq!(got.bytes, 12345);
        assert_eq!(got.apps.len(), TOP_CLIENT_APPS);
        // Sorted by total_bps desc, then bytes desc.
        assert_eq!(got.apps[0].app, "MidRateBigBytes");
        assert_eq!(got.apps[1].app, "HighRateSmallBytes");
        assert_eq!(got.apps[2].app, "LowRate");
        assert_eq!(got.apps[3].app, "AppD");
        assert_eq!(got.apps[4].app, "AppC");
        assert!(got.apps.iter().all(|a| a.app != "AppB"));
    }

    #[test]
    fn test_history_window_builds_nested_client_apps_with_routes() {
        let dir = test_dir("history-nested");
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        let mut flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mk_flow = |ts: u64, ip: &str, name: &str, mode: &str, app: &str, bytes: u64| FlowLogEntry {
            ts,
            start_ts: ts.saturating_sub(2),
            client_ip: ip.to_string(),
            client_name: name.to_string(),
            domain: format!("{app}-{ts}.example"),
            dst_ip: "203.0.113.9".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: app.to_string(),
            outbound: mode.to_string(),
            node: String::new(),
            mode: mode.to_string(),
            up: bytes / 4,
            dn: bytes.saturating_sub(bytes / 4),
            bytes,
        };
        // Client .10: WeChat direct 5000 bytes (one flow), YouTube proxy 2x1000 bytes.
        flow_log.push(mk_flow(1995, "192.168.1.10", "Mac", "direct", "WeChat", 5000));
        flow_log.push(mk_flow(1996, "192.168.1.10", "Mac", "proxy", "YouTube", 1000));
        flow_log.push(mk_flow(1997, "192.168.1.10", "Mac", "proxy", "YouTube", 1000));
        // Client .11: mixed route same app (direct + proxy) to verify route split flags.
        flow_log.push(mk_flow(1998, "192.168.1.11", "Phone", "direct", "MixedApp", 300));
        flow_log.push(mk_flow(1999, "192.168.1.11", "Phone", "proxy", "MixedApp", 700));
        flow_log.push(mk_flow(2500, "192.168.1.10", "Mac", "proxy", "Outside", 9999));

        let ring = VecDeque::new();
        let res = query_snapshot_slice(&ring, &flow_log, &dns_log, 2000, 30);
        assert_eq!(res["source"], "history_window");
        let clients = res["clients"].as_array().unwrap();
        let mac = clients.iter().find(|c| c["ip"] == "192.168.1.10").unwrap();
        assert_eq!(mac["bytes"], 7000);
        assert!(mac["dn_bps"].as_u64().unwrap() > 0);
        assert!(mac["up_bps"].as_u64().unwrap() > 0);
        let mac_apps = mac["apps"].as_array().unwrap();
        assert_eq!(mac_apps.len(), 2);
        // History apps sorted by bytes desc; bytes-only rates remain 0.
        assert_eq!(mac_apps[0]["app"], "WeChat");
        assert_eq!(mac_apps[0]["bytes"], 5000);
        assert_eq!(mac_apps[0]["flows"], 1);
        assert_eq!(mac_apps[0]["is_direct"], true);
        assert_eq!(mac_apps[0]["is_proxy"], false);
        assert_eq!(mac_apps[0]["dn_bps"], 0);
        assert_eq!(mac_apps[1]["app"], "YouTube");
        assert_eq!(mac_apps[1]["bytes"], 2000);
        assert_eq!(mac_apps[1]["flows"], 2);
        assert_eq!(mac_apps[1]["is_direct"], false);
        assert_eq!(mac_apps[1]["is_proxy"], true);
        let phone = clients.iter().find(|c| c["ip"] == "192.168.1.11").unwrap();
        let mixed = &phone["apps"][0];
        assert_eq!(mixed["app"], "MixedApp");
        assert_eq!(mixed["bytes"], 1000);
        assert_eq!(mixed["flows"], 2);
        assert_eq!(mixed["is_direct"], true);
        assert_eq!(mixed["is_proxy"], true);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_snapshotslice_readonly_classification() {
        assert!(crate::is_read_only_rpc("snapshotslice"));
        assert!(!crate::is_write_method("snapshotslice"));
        let schema = crate::rpc_schema_json();
        assert_eq!(schema["methods"]["snapshotslice"]["read_only"], true);
    }

    #[tokio::test]
    async fn test_snapshotslice_readonly_dispatcher_serves_ring_without_writes() {
        use crate::rpc::{ZoraConfig, ZoraDispatcher};
        use serde_json::json;
        use std::sync::Arc;
        use tokio::sync::watch;
        use zora_ebpf::{EbpfConfig, EbpfRuntime};
        use zora_geoip::{GeoIpConfig, GeoIpManager};

        let dir = test_dir("readonly-rpc");
        let state = dir.join("state");
        let tmp = dir.join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        let geoip = Arc::new(GeoIpManager::new(GeoIpConfig {
            cfg_file: state.join("geoip.json"),
            managed_dir: state.join("ipdb"),
            dl_status_file: tmp.join("zora-geoip-dl.json"),
            v4_candidates: Vec::new(),
            v6_candidates: Vec::new(),
            overlay_path: state.clone(),
        }));
        let (_tx, rx) = watch::channel(false);
        let ebpf = Arc::new(
            EbpfRuntime::start(
                EbpfConfig {
                    enabled: false,
                    ..EbpfConfig::default()
                },
                rx,
            )
            .await,
        );
        let cfg = ZoraConfig {
            state_dir: state.clone(),
            tmp_dir: tmp.clone(),
            wal_dir: tmp.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp.join("dhcp.leases"),
            dhcp_uci_path: tmp.join("uci").join("dhcp"),
            arp_path: tmp.join("arp"),
            conntrack_path: tmp.join("nf_conntrack"),
            wg_conf_path: state.join("wg0.conf"),
            wg_sb_conf_path: state.join("wg-config.json"),
            wg_sock_path: tmp.join("wg0.sock"),
            rule_file: tmp.join("90-zora-block.nft"),
            watch_pid_file: tmp.join("zora-watch.pid"),
            daemon_timers_file: tmp.join("zora-daemon.timers"),
            dispatcher_uc_path: tmp.join("dispatcher.uc"),
            uci_dir: tmp.join("uci"),
            run_nft_selfcheck: false,
            read_only: true,
        };
        let disp = ZoraDispatcher::new(cfg, geoip, ebpf);
        {
            let mut ring = disp.snapshot_ring.lock().unwrap();
            record_tick_snapshot(
                &mut ring,
                TickSnapshot {
                    ts: 1000,
                    dn_bps: 800,
                    up_bps: 200,
                    clients: vec![client("192.168.1.10", 1000)],
                    ..TickSnapshot::default()
                },
            );
        }
        let before = fs::read_dir(&state).unwrap().count();
        let res = disp.rpc_snapshotslice(&json!({ "ts": "1000", "window_sec": "30" }));
        assert_eq!(res["success"], true);
        assert_eq!(res["source"], "snapshot_2s");
        assert_eq!(res["frame_ts"], 1000);
        assert_eq!(res["clients"][0]["ip"], "192.168.1.10");
        assert_eq!(res["clients"][0]["total_bps"], 1000);
        assert_eq!(fs::read_dir(&state).unwrap().count(), before);
        let _ = fs::remove_dir_all(dir);
    }
}
