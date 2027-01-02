use super::appstats::*;
use super::honk_poll::*;
use super::maintenance::*;
use super::parsers::*;
use super::runner::*;
use super::*;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::sync::Arc;
use std::time::Instant;
use serde_json::{json, Map, Value};
use tokio::sync::watch;
use tokio::time::{timeout, Duration};
use crate::app_ledger::{AppLedgerDoc, LedgerEvent};
use crate::honk::HonkConnection;
use crate::ringlog::{DnsLogEntry, FlowLogEntry};
use crate::rpc::{
    flow_4tuple_key, val_u64, CompactDomainSet, FlowRate2s, HonkPendingFlow, ZoraDispatcher,
};
use crate::state::{format_local_day, format_local_hour, local_tm, now_unix_secs};
use crate::timeslice::TickSnapshot;
use crate::write_util::{read_json_object_fresh, write_json_atomic, write_text_atomic};
use crate::rpc::ZoraConfig;
use flate2::read::GzDecoder;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use zora_ebpf::{EbpfConfig, EbpfRuntime};
use zora_geoip::{GeoIpConfig, GeoIpManager};

static SCHED_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

struct TestDir {
    root: PathBuf,
}

impl TestDir {
    fn new(tag: &str) -> Self {
        let n = SCHED_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "zora-sched-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("state")).unwrap();
        fs::create_dir_all(root.join("tmp")).unwrap();
        fs::create_dir_all(root.join("uci")).unwrap();
        Self { root }
    }

    fn state(&self) -> PathBuf {
        self.root.join("state")
    }

    fn tmp(&self) -> PathBuf {
        self.root.join("tmp")
    }

    fn uci(&self) -> PathBuf {
        self.root.join("uci")
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

async fn build_test_dispatcher(dir: &TestDir, read_only: bool) -> Arc<ZoraDispatcher> {
    let state_dir = dir.state();
    let tmp_dir = dir.tmp();
    let uci_dir = dir.uci();

    let geo_cfg = GeoIpConfig {
        cfg_file: state_dir.join("geoip.json"),
        managed_dir: state_dir.join("ipdb"),
        dl_status_file: tmp_dir.join("zora-geoip-dl.json"),
        v4_candidates: vec![],
        v6_candidates: vec![],
        overlay_path: state_dir.clone(),
    };
    let geoip = Arc::new(GeoIpManager::new(geo_cfg));

    let (_tx, rx) = watch::channel(false);
    let ebpf_cfg = EbpfConfig {
        enabled: false,
        ..EbpfConfig::default()
    };
    let ebpf = Arc::new(EbpfRuntime::start(ebpf_cfg, rx).await);

    let cfg = ZoraConfig {
        state_dir: state_dir.clone(),
        tmp_dir: tmp_dir.clone(),
        wal_dir: tmp_dir.join(".wal"),
        wal_flush_secs: 120,
        leases_path: tmp_dir.join("dhcp.leases"),
        dhcp_uci_path: uci_dir.join("dhcp"),
        arp_path: tmp_dir.join("arp"),
        conntrack_path: tmp_dir.join("nf_conntrack"),
        wg_conf_path: state_dir.join("wg0.conf"),
        wg_sb_conf_path: state_dir.join("wg-config.json"),
        wg_sock_path: tmp_dir.join("wg0.sock"),
        rule_file: tmp_dir.join("90-zora-block.nft"),
        dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
        uci_dir,
        run_nft_selfcheck: false,
        read_only,
    };
    Arc::new(ZoraDispatcher::new(cfg, geoip, ebpf))
}

#[tokio::test]
async fn test_rpc_logevent_bruteforce_threshold_and_trusted_proxy_exemption() {
    let dir = TestDir::new("logevent");
    write_json_atomic(
        &dir.state().join("auto.json"),
        &json!({
            "enabled": true,
            "threshold": 3,
            "window": 600,
            "ttl": 3600,
            "ssh_password": true
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("trusted_proxies.json"),
        &json!({ "198.51.100.10": { "note": "lucky reverse proxy" } }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;

    // 1. Trusted proxy MUST NEVER be auto-banned even past threshold.
    for i in 1..=5 {
        let r = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": "198.51.100.10",
            "user": "root",
            "detail": format!("attempt {i}")
        }));
        assert_eq!(r["success"], json!(true));
        assert_eq!(r["trusted_proxy_exempt"], json!(true));
        assert_eq!(r["auto_banned"], json!(false));
    }
    let blocked_after_proxy = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
    assert!(
        !blocked_after_proxy.contains_key("198.51.100.10"),
        "trusted proxy must NEVER be inserted into blocked_ips.json"
    );

    // 2. Untrusted attacker IP reaches threshold=3 and gets auto-banned.
    let r1 = disp.rpc_logevent(&json!({
        "kind": "ssh_password",
        "result": "failure",
        "ip": "203.0.113.77",
        "user": "admin",
        "detail": "wrong password"
    }));
    assert_eq!(r1["auto_banned"], json!(false));
    assert_eq!(r1["failure_count"], json!(1));

    let r2 = disp.rpc_logevent(&json!({
        "kind": "ssh_password",
        "result": "failure",
        "ip": "203.0.113.77",
        "user": "admin",
        "detail": "wrong password"
    }));
    assert_eq!(r2["auto_banned"], json!(false));
    assert_eq!(r2["failure_count"], json!(2));

    let r3 = disp.rpc_logevent(&json!({
        "kind": "ssh_password",
        "result": "failure",
        "ip": "203.0.113.77",
        "user": "admin",
        "detail": "wrong password"
    }));
    assert_eq!(r3["auto_banned"], json!(true));
    assert_eq!(r3["failure_count"], json!(3));

    let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
    let entry = blocked
        .get("203.0.113.77")
        .expect("attacker IP should be auto-banned");
    assert_eq!(entry["source"], json!("auto"));
    assert_eq!(entry["reason"], json!("ssh"));
    assert!(entry["expires"].as_u64().unwrap_or(0) > entry["since"].as_u64().unwrap_or(0));

    // Hot tmpfs zora-login.log and zora-events.log must be written without touching flash login.log yet.
    let tmp_login_raw = fs::read_to_string(dir.tmp().join("zora-login.log")).unwrap();
    assert!(tmp_login_raw.contains("|ssh_password|failure|203.0.113.77|admin|wrong password"));
    assert!(
        !dir.state().join("login.log").exists(),
        "hot login appends must buffer in tmpfs before periodic flash checkpoint"
    );
    // Force checkpoint flushes zora-login.log -> flash login.log.
    disp.sched_flush_checkpoints(true).await;
    let login_raw = fs::read_to_string(dir.state().join("login.log")).unwrap();
    assert!(login_raw.contains("|ssh_password|failure|203.0.113.77|admin|wrong password"));
    let evlog_raw = fs::read_to_string(dir.tmp().join("zora-events.log")).unwrap();
    assert!(evlog_raw.contains("auto-banned 203.0.113.77"));
}

#[tokio::test]
async fn test_rpc_logevent_rejects_in_readonly_mode() {
    let dir = TestDir::new("logevent-ro");
    let disp = build_test_dispatcher(&dir, true).await;
    let r = disp.rpc_logevent(&json!({
        "kind": "ssh",
        "result": "success",
        "ip": "192.168.1.5",
        "user": "root"
    }));
    assert_eq!(r["success"], json!(false));
    assert!(!dir.tmp().join("zora-login.log").exists());
    assert!(!dir.state().join("login.log").exists());
}

#[tokio::test]
async fn test_rpc_probe_end_to_end_and_cleans_synthetic_entry() {
    let dir = TestDir::new("probe");
    let log_path = dir.state().join("login.log");
    write_text_atomic(
        &log_path,
        "1700000000|web|success|192.168.1.9|root|luci session\n",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let r = disp.rpc_probe().await;
    assert_eq!(r["success"], json!(true));
    assert_eq!(r["ok"], json!(true));
    assert_eq!(r["ip"], json!(PROBE_SYNTHETIC_IP));
    assert_eq!(r["cleaned"], json!(true));

    let after_flash = fs::read_to_string(&log_path).unwrap();
    assert!(
        !after_flash.contains(PROBE_SYNTHETIC_IP),
        "probe must remove synthetic IP from login.log"
    );
    assert!(
        after_flash.contains("192.168.1.9"),
        "probe must preserve existing login.log entries"
    );
    let after_tmp = fs::read_to_string(dir.tmp().join("zora-login.log")).unwrap();
    assert!(
        !after_tmp.contains(PROBE_SYNTHETIC_IP),
        "probe must remove synthetic IP from zora-login.log"
    );
    assert!(
        after_tmp.contains("192.168.1.9"),
        "probe must hydrate and preserve existing entries in zora-login.log"
    );
}

#[tokio::test]
async fn test_rpc_exportfile_disabled_for_security() {
    let dir = TestDir::new("exportfile");
    let disp = build_test_dispatcher(&dir, false).await;
    let r = disp.rpc_exportfile();
    assert_eq!(r["success"], json!(false));
    assert_eq!(r["running"], json!(true));
    assert!(r["error"]
        .as_str()
        .unwrap_or("")
        .contains("exportconfig"));
}

#[tokio::test]
async fn test_rpc_ensure_dnsmasq_permissions_and_conflict_detection() {
    let dir = TestDir::new("dnsmasq");
    // Seed a stale legacy domainblock.hosts to verify cleanup.
    let stale_hosts = dir.state().join("domainblock.hosts");
    write_text_atomic(&stale_hosts, "0.0.0.0 stale.example\n", 0o644).unwrap();
    let dhcp_uci = "config dnsmasq\n\toption serversfile '/etc/other.servers'\n";
    write_text_atomic(&dir.uci().join("dhcp"), dhcp_uci, 0o644).unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let r = disp.rpc_ensure_dnsmasq().await;
    assert_eq!(r["success"], json!(true));
    assert_eq!(r["restarted"], json!(false));
    assert_eq!(r["serversfile_configured"], json!(false));
    assert_eq!(r["serversfile_conflict"], json!("/etc/other.servers"));
    assert!(!stale_hosts.exists(), "stale domainblock.hosts must be removed");

    let servers_mode = fs::metadata(dir.state().join("domainblock.servers"))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(servers_mode, 0o644);
}

#[tokio::test]
async fn test_spawn_background_schedulers_readonly_passive_and_fast_shutdown() {
    let dir = TestDir::new("bg-readonly");
    let disp = build_test_dispatcher(&dir, true).await;
    // Seed a dirty eBPF DNS sample so a shutdown WAL flush would have written files to `.wal`.
    disp.ebpf.restore_dns_sample(zora_ebpf::DnsSample {
        ip: "93.184.216.34".to_string(),
        host: "readonly-test.example.com".to_string(),
        cnames: vec![],
        ts: now_unix_secs(),
        ifindex: 2,
    });
    let (tx, rx) = watch::channel(false);

    let handle = spawn_background_schedulers(Arc::clone(&disp), rx);
    tokio::time::sleep(Duration::from_millis(20)).await;

    // Shadow --read-only mode must remain 100% passive (zero tmpfs/state writes).
    assert!(!dir.tmp().join("zora-traffic-live.json").exists());
    assert!(!dir.tmp().join("zora-presence.json").exists());
    assert!(!dir.tmp().join("zora-wan-pulse.json").exists());

    let t0 = Instant::now();
    let _ = tx.send(true);
    timeout(Duration::from_millis(200), handle)
        .await
        .expect("readonly scheduler should exit quickly on shutdown")
        .unwrap();
    assert!(
        t0.elapsed() < Duration::from_millis(100),
        "shutdown took too long: {:?}",
        t0.elapsed()
    );
    // Zero WAL / state / tmpfs writes even on shutdown in --read-only shadow mode.
    let wal_entries = fs::read_dir(dir.tmp().join(".wal"))
        .map(|rd| rd.count())
        .unwrap_or(0);
    assert_eq!(wal_entries, 0, "readonly shutdown must not flush WAL files");
    assert!(!dir.tmp().join("zora-traffic-live.json").exists());
    assert!(!dir.state().join("presence.json").exists());
}

#[tokio::test]
async fn test_spawn_background_schedulers_writable_shutdown_flushes_dirty_checkpoint() {
    let dir = TestDir::new("bg-writable");
    // Seed a dirty tmpfs presence doc to verify graceful shutdown flushes it to flash.
    write_json_atomic(
        &dir.tmp().join("zora-presence.json"),
        &json!({
            "created_ts": 1700000000,
            "last_sample": 1700000015,
            "last_flush": 0,
            "dirty": true,
            "devs": {},
            "events": []
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let (tx, rx) = watch::channel(false);
    let handle = spawn_background_schedulers(Arc::clone(&disp), rx);

    let t0 = Instant::now();
    let _ = tx.send(true);
    timeout(Duration::from_millis(500), handle)
        .await
        .expect("writable scheduler should stop cleanly on shutdown")
        .unwrap();
    assert!(
        t0.elapsed() < Duration::from_millis(500),
        "shutdown took too long: {:?}",
        t0.elapsed()
    );

    // SQLite-only shutdown never writes presence.json; hot presence doc persists in history.db.
    assert!(!dir.state().join("presence.json").exists());
    let guard = disp.history_db.lock().unwrap();
    let db = guard.as_ref().unwrap();
    assert!(db.load_presence_state().is_some());
}

#[tokio::test]
async fn test_rpc_honkpoll_writes_live_ring_and_syncs_ebpf_dns() {
    let dir = TestDir::new("honkpoll");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=4000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=16000 [ASSURED]\n",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    disp.ebpf.restore_dns_sample(zora_ebpf::DnsSample {
        ip: "93.184.216.34".to_string(),
        host: "example.com".to_string(),
        cnames: vec![],
        ts: now_unix_secs(),
        ifindex: 2,
    });

    // Cold-start baseline poll
    let r1 = disp.rpc_honkpoll().await;
    assert_eq!(r1["success"], json!(true));
    assert_eq!(r1["ebpf_dns"], json!(1));
    assert!(dir.tmp().join("zora-traffic-live.json").exists());
    assert!(dir.tmp().join("zora-dns-ebpf.json").exists());

    // Advance conntrack bytes and run warm poll
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=6000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=24000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let r2 = disp.rpc_honkpoll().await;
    assert_eq!(r2["success"], json!(true));
    // Authoritative data is in RAM immediately; flush the throttled snapshot to disk.
    assert!(disp.flush_live_traffic_snapshot());
    let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
    let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
    assert_eq!(ring.len(), 1);
    assert_eq!(ring[0]["bdu"], json!(2000));
    assert_eq!(ring[0]["bdd"], json!(8000));
}

#[tokio::test]
async fn test_honkpoll_dedups_seen_4t_and_populates_flow_rates_2s() {
    let dir = TestDir::new("honkpoll-seen4t-rates");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();

    let mk_honk = |id: &str, sport: u16, dst: &str, up: u64, dn: u64, is_direct: bool| {
        HonkConnection {
            id: id.to_string(),
            src_ip: "192.168.1.42".to_string(),
            src_port: sport,
            dst_ip: dst.to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: String::new(),
            outbound: if is_direct {
                "direct".to_string()
            } else {
                "Proxy".to_string()
            },
            node: if is_direct {
                String::new()
            } else {
                "HK-01".to_string()
            },
            up,
            dn,
            is_direct,
            is_final: false,
        }
    };

    // Baseline: Flow 1 appears in BOTH Honk (direct) and nf_conntrack; Flow 2 is conntrack-only.
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51001 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51001 packets=10 bytes=4000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=51002 dport=443 packets=10 bytes=500 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=51002 packets=10 bytes=2000 [ASSURED]\n",
        ),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    // Pre-seed a stale (>10s) entry in flow_rates_2s to verify pruning.
    {
        let mut rates = disp.flow_rates_2s.lock().unwrap();
        rates.insert(
            flow_4tuple_key("192.168.1.99", 12345, "9.9.9.9", 443),
            FlowRate2s {
                up_bps: 777,
                dn_bps: 888,
                ts: t0 - 20,
            },
        );
    }

    let r1 = disp.honkpoll_with_conns(
        t0,
        "honk",
        &[mk_honk("h1", 51001, "93.184.216.34", 1000, 4000, true)],
    );
    assert_eq!(r1["success"], json!(true));

    // Warm poll at t0 + 2 (dt = 2):
    // - Flow 1 (in BOTH Honk and conntrack): +2000 up, +8000 dn -> MUST be counted ONCE!
    // - Flow 2 (conntrack-only):             +1000 up, +4000 dn
    // - Flow 3 (newly sighted Honk proxy):   +600 up,  +1800 dn
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51001 dport=443 packets=20 bytes=3000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51001 packets=20 bytes=12000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=51002 dport=443 packets=15 bytes=1500 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=51002 packets=15 bytes=6000 [ASSURED]\n",
        ),
        0o644,
    )
    .unwrap();

    let r2 = disp.honkpoll_with_conns(
        t0 + 2,
        "honk",
        &[
            mk_honk("h1", 51001, "93.184.216.34", 3000, 12000, true),
            mk_honk("h3", 51003, "8.8.8.8", 600, 1800, false),
        ],
    );
    assert_eq!(r2["success"], json!(true));

    let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
    let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
    assert_eq!(ring.len(), 1);
    // Direct total = Flow 1 (2000/8000) + Flow 2 (1000/4000) = 3000/12000 (no double-count!)
    assert_eq!(ring[0]["bdu"], json!(3000));
    assert_eq!(ring[0]["bdd"], json!(12000));
    assert_eq!(ring[0]["bpu"], json!(600));
    assert_eq!(ring[0]["bpd"], json!(1800));
    assert_eq!(live["conns"]["192.168.1.42"], json!(3));
    assert_eq!(live["direct_conns"]["192.168.1.42"], json!(2));
    assert_eq!(live["proxy_conns"]["192.168.1.42"], json!(1));

    // Unified 2s per-flow rate table must hold exact dt=2 rates for all 3 flows and prune stale entry.
    let rates = disp.flow_rates_2s.lock().unwrap();
    assert_eq!(rates.len(), 3);
    assert_eq!(
        rates.get(&flow_4tuple_key("192.168.1.42", 51001, "93.184.216.34", 443)),
        Some(&FlowRate2s {
            up_bps: 1000,
            dn_bps: 4000,
            ts: t0 + 2,
        })
    );
    assert_eq!(
        rates.get(&flow_4tuple_key("192.168.1.42", 51002, "1.1.1.1", 443)),
        Some(&FlowRate2s {
            up_bps: 500,
            dn_bps: 2000,
            ts: t0 + 2,
        })
    );
    assert_eq!(
        rates.get(&flow_4tuple_key("192.168.1.42", 51003, "8.8.8.8", 443)),
        Some(&FlowRate2s {
            up_bps: 300,
            dn_bps: 900,
            ts: t0 + 2,
        })
    );
}

#[tokio::test]
async fn test_rpc_logevent_rejects_non_ip_and_exempts_cidr_trusted_proxy() {
    let dir = TestDir::new("logevent-cidr-ip-check");
    write_json_atomic(
        &dir.state().join("auto.json"),
        &json!({
            "enabled": true,
            "threshold": 2,
            "window": 600,
            "ttl": 3600,
            "ssh_password": true
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("trusted_proxies.json"),
        &json!({
            "10.20.30.0/24": true
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;

    // 1. Reject non-IP injection strings cleanly without writing to login.log or blocked_ips.json.
    for bad_ip in [
        "1.2.3.4; id",
        "1.2.3.4|ssh|failure",
        "1.2.3.4\n5.6.7.8",
        "1.2.3.4/24",
        "not-an-ip",
    ] {
        let r = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": bad_ip,
            "user": "root"
        }));
        assert_eq!(r["success"], json!(false), "must reject '{bad_ip}'");
        assert_eq!(r["error"], json!("invalid ip"));
    }
    assert!(!dir.tmp().join("zora-login.log").exists());
    assert!(!dir.state().join("login.log").exists());
    assert!(!dir.state().join("blocked_ips.json").exists());

    // 2. IP covered by CIDR trusted proxy (`10.20.30.0/24`) — including IPv4-mapped IPv6 —
    // MUST be canonicalized and exempted from auto-ban past threshold.
    for raw_ip in ["10.20.30.55", " 10.20.30.55 ", "::ffff:10.20.30.55"] {
        let r = disp.rpc_logevent(&json!({
            "kind": "ssh_password",
            "result": "failure",
            "ip": raw_ip,
            "user": "root",
            "detail": "bad pw"
        }));
        assert_eq!(r["success"], json!(true));
        assert_eq!(r["trusted_proxy_exempt"], json!(true));
        assert_eq!(r["auto_banned"], json!(false));
    }
    let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
    assert!(
        !blocked.contains_key("10.20.30.55"),
        "CIDR-covered trusted proxy member must NEVER be auto-banned"
    );
    let login_raw = fs::read_to_string(dir.tmp().join("zora-login.log")).unwrap();
    assert!(!login_raw.contains("::ffff:"));
    assert!(login_raw.contains("|10.20.30.55|root|bad pw"));
    disp.sched_flush_checkpoints(true).await;
    let flash_login_raw = fs::read_to_string(dir.state().join("login.log")).unwrap();
    assert!(!flash_login_raw.contains("::ffff:"));
    assert!(flash_login_raw.contains("|10.20.30.55|root|bad pw"));

    // 3. IP outside `10.20.30.0/24` is NOT exempt and gets auto-banned at threshold=2.
    let o1 = disp.rpc_logevent(&json!({
        "kind": "ssh_password",
        "result": "failure",
        "ip": "10.20.31.55",
        "user": "root"
    }));
    assert_eq!(o1["auto_banned"], json!(false));
    let o2 = disp.rpc_logevent(&json!({
        "kind": "ssh_password",
        "result": "failure",
        "ip": "10.20.31.55",
        "user": "root"
    }));
    assert_eq!(o2["auto_banned"], json!(true));
}

#[test]
fn test_parse_logread_line_luci_dropbear_openssh_and_benign() {
    // 1. LuCI failed login (IPv4 & IPv4-mapped IPv6)
    let luci_fail = parse_logread_line(
        "daemon.err uhttpd[1234]: [info] luci: failed login on / for root from 203.0.113.10",
    )
    .expect("LuCI failed login must parse");
    assert_eq!(luci_fail.kind, "web_auth");
    assert_eq!(luci_fail.result, "failure");
    assert_eq!(luci_fail.ip, "203.0.113.10");
    assert_eq!(luci_fail.user, "root");
    assert_eq!(luci_fail.detail, "bad credentials");

    let luci_v4mapped = parse_logread_line(
        "daemon.err uhttpd[1234]: [info] luci: failed login on / for admin from ::ffff:203.0.113.15",
    )
    .expect("LuCI IPv4-mapped IPv6 failed login must parse");
    assert_eq!(luci_v4mapped.ip, "203.0.113.15");
    assert_eq!(luci_v4mapped.user, "admin");

    // 2. LuCI accepted login
    let luci_ok = parse_logread_line(
        "daemon.info uhttpd[1234]: [info] luci: accepted login on / for root from 192.168.1.50",
    )
    .expect("LuCI accepted login must parse");
    assert_eq!(luci_ok.kind, "web");
    assert_eq!(luci_ok.result, "success");
    assert_eq!(luci_ok.ip, "192.168.1.50");
    assert_eq!(luci_ok.user, "root");

    // 3. Dropbear bad password attempt (bare ip:port and angle-bracket <ip:port>)
    let db_bad = parse_logread_line(
        "authpriv.warn dropbear[42]: Bad password attempt for 'root' from 203.0.113.20:54321",
    )
    .expect("Dropbear bad password must parse");
    assert_eq!(db_bad.kind, "ssh_password");
    assert_eq!(db_bad.result, "failure");
    assert_eq!(db_bad.ip, "203.0.113.20");
    assert_eq!(db_bad.user, "root");
    assert_eq!(db_bad.detail, "wrong password");

    let db_max = parse_logread_line(
        "authpriv.info dropbear[42]: Max auth tries reached - user 'admin' from <203.0.113.21:44444>",
    )
    .expect("Dropbear max auth tries must parse");
    assert_eq!(db_max.kind, "ssh_password");
    assert_eq!(db_max.ip, "203.0.113.21");
    assert_eq!(db_max.detail, "too many attempts");

    // 4. Dropbear nonexistent user (with user, without user, IPv6 in <[...]:port> & <v6:port>)
    let db_nouser_named = parse_logread_line(
        "authpriv.warn dropbear[42]: Login attempt for nonexistent user 'test' from 203.0.113.22:33333",
    )
    .expect("Dropbear nonexistent user with name must parse");
    assert_eq!(db_nouser_named.kind, "ssh_user");
    assert_eq!(db_nouser_named.result, "failure");
    assert_eq!(db_nouser_named.ip, "203.0.113.22");
    assert_eq!(db_nouser_named.user, "test");
    assert_eq!(db_nouser_named.detail, "unknown user");

    let db_nouser_v6 = parse_logread_line(
        "authpriv.warn dropbear[42]: Login attempt for nonexistent user from <[2001:db8::9]:44321>",
    )
    .expect("Dropbear nonexistent user IPv6 must parse");
    assert_eq!(db_nouser_v6.kind, "ssh_user");
    assert_eq!(db_nouser_v6.ip, "2001:db8::9");
    assert_eq!(db_nouser_v6.user, "(unknown)");

    let db_v6_unbracketed = parse_logread_line(
        "authpriv.warn dropbear[42]: Bad password attempt for 'root' from <2001:db8::7:443>",
    )
    .expect("Dropbear unbracketed IPv6:port in angle brackets must parse");
    assert_eq!(db_v6_unbracketed.ip, "2001:db8::7");

    // 5. Dropbear auth succeeded & disconnect
    let db_pubkey = parse_logread_line(
        "authpriv.notice dropbear[42]: Pubkey auth succeeded for 'root' with ssh-ed25519 key from 192.168.1.9:51234",
    )
    .expect("Dropbear pubkey auth must parse");
    assert_eq!(db_pubkey.kind, "ssh");
    assert_eq!(db_pubkey.result, "success");
    assert_eq!(db_pubkey.detail, "auth=pubkey");
    assert_eq!(db_pubkey.user, "root");

    let db_exit = parse_logread_line(
        "authpriv.info dropbear[42]: Exit (root) from <192.168.1.9:51234>: Disconnect received",
    )
    .expect("Dropbear Exit must parse");
    assert_eq!(db_exit.kind, "ssh");
    assert_eq!(db_exit.result, "disconnect");
    assert_eq!(db_exit.user, "root");
    assert_eq!(db_exit.ip, "192.168.1.9");

    // 6. OpenSSH failed password (valid user, invalid user, bare IPv6)
    let ossh_fail = parse_logread_line(
        "auth.info sshd[900]: Failed password for root from 203.0.113.30 port 51234 ssh2",
    )
    .expect("OpenSSH failed password must parse");
    assert_eq!(ossh_fail.kind, "ssh_password");
    assert_eq!(ossh_fail.result, "failure");
    assert_eq!(ossh_fail.ip, "203.0.113.30");
    assert_eq!(ossh_fail.user, "root");
    assert_eq!(ossh_fail.detail, "wrong password");

    let ossh_invalid = parse_logread_line(
        "auth.info sshd[900]: Failed password for invalid user guest from 2001:db8::1:2 port 51234 ssh2",
    )
    .expect("OpenSSH failed password for invalid user must parse");
    assert_eq!(ossh_invalid.kind, "ssh_user");
    assert_eq!(ossh_invalid.result, "failure");
    assert_eq!(ossh_invalid.ip, "2001:db8::1:2");
    assert_eq!(ossh_invalid.user, "guest");
    assert_eq!(ossh_invalid.detail, "unknown user");

    let ossh_ok = parse_logread_line(
        "auth.info sshd[900]: Accepted publickey for root from 192.168.1.40 port 55555 ssh2",
    )
    .expect("OpenSSH accepted publickey must parse");
    assert_eq!(ossh_ok.kind, "ssh");
    assert_eq!(ossh_ok.result, "success");
    assert_eq!(ossh_ok.detail, "auth=pubkey");
    assert_eq!(ossh_ok.ip, "192.168.1.40");

    // 7. Benign / normal log lines MUST be ignored (return None)
    for benign in [
        "",
        "daemon.info dnsmasq[100]: query[A] example.com from 192.168.1.50",
        "kern.info kernel: [123.45] br-lan: port 1(eth0) entered forwarding state",
        "daemon.notice netifd: Interface 'wan' is now up",
        "authpriv.info dropbear[42]: Child connection from 203.0.113.99:12345",
    ] {
        assert!(
            parse_logread_line(benign).is_none(),
            "benign line must be ignored: '{benign}'"
        );
    }
}

#[tokio::test]
async fn test_logread_watcher_lifecycle_bruteforce_and_fast_shutdown() {
    let dir = TestDir::new("logread-watch");
    write_json_atomic(
        &dir.state().join("auto.json"),
        &json!({
            "enabled": true,
            "threshold": 2,
            "window": 600,
            "ttl": 3600,
            "ssh_password": true,
            "ssh_user": true,
            "web_auth": true
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("trusted_proxies.json"),
        &json!({ "198.51.100.10": { "note": "lucky reverse proxy" } }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let (tx, rx) = watch::channel(false);

    // Mock `logread -f` emits trusted-proxy failures, private-LAN failures, and public
    // attacker failures, then stays alive until killed on shutdown.
    let mock_cmd = r#"
printf '%s\n' "daemon.err uhttpd[1]: luci: failed login on / for root from 198.51.100.10"
printf '%s\n' "daemon.err uhttpd[1]: luci: failed login on / for root from 198.51.100.10"
printf '%s\n' "daemon.err uhttpd[1]: luci: failed login on / for root from 198.51.100.10"
printf '%s\n' "authpriv.warn dropbear[2]: Bad password attempt for 'root' from 192.168.1.50:40001"
printf '%s\n' "authpriv.warn dropbear[2]: Bad password attempt for 'root' from 192.168.1.50:40002"
printf '%s\n' "authpriv.warn dropbear[2]: Bad password attempt for 'root' from 192.168.1.50:40003"
printf '%s\n' "auth.info sshd[3]: Failed password for root from 203.0.113.88 port 50001 ssh2"
printf '%s\n' "auth.info sshd[3]: Failed password for root from 203.0.113.88 port 50002 ssh2"
exec sleep 60
"#;

    let handle = spawn_logread_watcher_with_cmd(
        Arc::clone(&disp),
        rx,
        "/bin/sh".to_string(),
        vec!["-c".to_string(), mock_cmd.to_string()],
    );

    // Wait until the attacker IP is processed and auto-banned while child stays alive.
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
        if blocked.contains_key("203.0.113.88") && disp.logread_alive() {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for mock logread watcher to ban attacker"
        );
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    assert!(disp.logread_alive(), "logread_alive must be true while child runs");
    let blocked = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
    assert!(blocked.contains_key("203.0.113.88"), "public attacker must be auto-banned");
    assert!(
        !blocked.contains_key("198.51.100.10"),
        "trusted proxy must NEVER be auto-banned"
    );
    assert!(
        !blocked.contains_key("192.168.1.50"),
        "private LAN client must NEVER be auto-banned by logread watcher"
    );

    // Clean shutdown must terminate the sleeping child in < 100ms and clear logread_alive.
    let t0 = Instant::now();
    let _ = tx.send(true);
    timeout(Duration::from_millis(200), handle)
        .await
        .expect("logread watcher must exit promptly on shutdown")
        .unwrap();
    assert!(
        t0.elapsed() < Duration::from_millis(100),
        "logread watcher shutdown took too long: {:?}",
        t0.elapsed()
    );
    assert!(!disp.logread_alive(), "logread_alive must be false after shutdown");
}

#[tokio::test]
async fn test_sched_maybe_run_autodirect_schedule_and_inflight_guard() {
    let dir = TestDir::new("autodirect-sched");
    let disp = build_test_dispatcher(&dir, false).await;

    let mock_bin = dir.root.join("mock-zora-autodirect");
    let marker = dir.root.join("autodirect-runs.txt");
    let script = format!(
        "#!/bin/sh\necho \"$1\" >> '{}'\nexit 0\n",
        marker.display()
    );
    write_text_atomic(&mock_bin, &script, 0o755).unwrap();

    let now = now_unix_secs();
    let (_, _, _, cur_hr, _) = local_tm(now as i64);
    let other_hr = (cur_hr + 1) % 24;

    // 1. Disabled config -> does not spawn
    write_json_atomic(
        &dir.state().join("autodirect.json"),
        &json!({ "enabled": false, "run_hour": cur_hr }),
        0o644,
    )
    .unwrap();
    assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

    // 2. Wrong hour -> does not spawn
    write_json_atomic(
        &dir.state().join("autodirect.json"),
        &json!({ "enabled": true, "run_hour": other_hr }),
        0o644,
    )
    .unwrap();
    assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

    // 3. Matching hour -> spawns once, records lastday, and passes "run"
    write_json_atomic(
        &dir.state().join("autodirect.json"),
        &json!({ "enabled": true, "run_hour": cur_hr }),
        0o644,
    )
    .unwrap();
    assert!(disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

    // 4. Already ran today -> does not re-spawn
    assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));

    // Wait for async child task to complete and clear autodirect_inflight
    let deadline = Instant::now() + Duration::from_secs(2);
    while !marker.exists() || disp.autodirect_inflight.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline, "mock autodirect did not finish");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(fs::read_to_string(&marker).unwrap().trim(), "run");

    // 5. In-flight guard prevents overlapping spawns even if lastday is cleared
    let _ = fs::remove_file(dir.tmp().join("zora-autodirect-lastday"));
    disp.autodirect_inflight.store(true, Ordering::Release);
    assert!(!disp.sched_maybe_run_autodirect_with_bin(now, &mock_bin));
    disp.autodirect_inflight.store(false, Ordering::Release);
}

#[tokio::test]
async fn test_presence_ghost_mac_cannot_steal_owner_ip_traffic_or_flap() {
    let dir = TestDir::new("pres-ghost-mac");
    let disp = build_test_dispatcher(&dir, false).await;

    // Align 10m into the current hour so t0, t0+15, t0+30 share one local hour bucket.
    let t0 = (now_unix_secs() / 3600) * 3600 + 600;
    let cur_hkey = format_local_hour(t0 as i64);
    let ghost_mac = "aa:bb:cc:dd:ee:01";
    let real_mac = "aa:bb:cc:dd:ee:02";
    let shared_ip = "192.168.1.50";

    // Only the real MAC is a live kernel neighbor for 192.168.1.50.
    write_text_atomic(
        &dir.tmp().join("arp"),
        &format!(
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             {shared_ip}     0x1         0x2         {real_mac}     *        br-lan\n"
        ),
        0o644,
    )
    .unwrap();

    // Seed presence state where ghost MAC previously had the same IP and is past grace.
    write_json_atomic(
        &dir.tmp().join("zora-presence.json"),
        &json!({
            "created_ts": t0 - 1000,
            "last_sample": t0 - 20,
            "last_flush": t0 - 20,
            "dirty": false,
            "devs": {
                ghost_mac: {
                    "mac": ghost_mac,
                    "ip": shared_ip,
                    "name": "GhostDevice",
                    "vendor": "",
                    "online": true,
                    "online_since": t0 - 500,
                    "offline_since": 0,
                    "last_seen": t0 - 100,
                    "miss_count": 0,
                    "first_seen": t0 - 1000,
                    "slots": {}
                },
                real_mac: {
                    "mac": real_mac,
                    "ip": shared_ip,
                    "name": "RealDevice",
                    "vendor": "",
                    "online": true,
                    "online_since": t0 - 200,
                    "offline_since": 0,
                    "last_seen": t0 - 15,
                    "miss_count": 0,
                    "first_seen": t0 - 500,
                    "slots": {}
                }
            },
            "events": []
        }),
        0o644,
    )
    .unwrap();

    // Heavy live traffic + hourly traffic on the shared IP.
    write_json_atomic(
        &dir.tmp().join("zora-traffic-live.json"),
        &json!({
            "ts": t0,
            "dt": 2,
            "bps": {
                shared_ip: { "du": 2000, "dd": 4000, "pu": 0, "pd": 0 }
            }
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.tmp().join("zora-traffic-hist.json"),
        &json!({
            "hours": {
                cur_hkey.clone(): {
                    "dev": {
                        shared_ip: [5000, 10000, 0, 0]
                    }
                }
            }
        }),
        0o644,
    )
    .unwrap();

    // Tick 1 (t0): real MAC gets traffic + h_delta; superseded ghost MAC is silently demoted
    // without emitting a bogus "offline" transition event.
    disp.sched_sample_presence_at(t0, false);
    let doc1 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    let devs1 = doc1["devs"].as_object().unwrap();
    assert_eq!(devs1[real_mac]["online"], json!(true));
    assert_eq!(devs1[real_mac]["last_seen"], json!(t0));
    assert_eq!(devs1[real_mac]["last_hb_key"], json!(cur_hkey));
    assert_eq!(devs1[real_mac]["last_hb_bytes"], json!(15000));
    assert_eq!(devs1[ghost_mac]["online"], json!(false));
    assert_eq!(devs1[ghost_mac]["miss_count"], json!(0));
    assert_eq!(devs1[ghost_mac]["online_since"], json!(0));
    assert!(
        doc1["events"].as_array().unwrap().is_empty(),
        "superseded ghost MAC demotion must not emit a bogus offline event"
    );
    assert!(
        devs1[ghost_mac].get("last_hb_key").is_none(),
        "non-owner ghost MAC must never record hourly byte watermarks"
    );

    // Tick 2 (t0 + 15): more traffic on shared IP -> real MAC advances; ghost stays offline.
    write_json_atomic(
        &dir.tmp().join("zora-traffic-live.json"),
        &json!({
            "ts": t0 + 15,
            "dt": 2,
            "bps": {
                shared_ip: { "du": 3000, "dd": 5000, "pu": 0, "pd": 0 }
            }
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.tmp().join("zora-traffic-hist.json"),
        &json!({
            "hours": {
                cur_hkey.clone(): {
                    "dev": {
                        shared_ip: [12000, 20000, 0, 0]
                    }
                }
            }
        }),
        0o644,
    )
    .unwrap();

    disp.sched_sample_presence_at(t0 + 15, false);
    let doc2 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    let devs2 = doc2["devs"].as_object().unwrap();
    assert_eq!(devs2[real_mac]["online"], json!(true));
    assert_eq!(devs2[real_mac]["last_hb_bytes"], json!(32000));
    assert_eq!(devs2[ghost_mac]["online"], json!(false));
    assert_eq!(devs2[ghost_mac]["miss_count"], json!(0));

    // Tick 3 (t0 + 30): continued traffic on shared IP must NOT flap ghost MAC back online.
    write_json_atomic(
        &dir.tmp().join("zora-traffic-live.json"),
        &json!({
            "ts": t0 + 30,
            "dt": 2,
            "bps": {
                shared_ip: { "du": 4000, "dd": 8000, "pu": 0, "pd": 0 }
            }
        }),
        0o644,
    )
    .unwrap();
    disp.sched_sample_presence_at(t0 + 30, false);
    let doc3 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    let devs3 = doc3["devs"].as_object().unwrap();
    assert_eq!(devs3[real_mac]["online"], json!(true));
    assert_eq!(devs3[ghost_mac]["online"], json!(false));
}

#[tokio::test]
async fn test_presence_no_circular_self_latch_device_goes_offline_after_grace() {
    let dir = TestDir::new("pres-no-latch");
    let disp = build_test_dispatcher(&dir, false).await;

    let t0 = now_unix_secs();
    let mac = "aa:bb:cc:dd:ee:10";
    let ip = "192.168.1.60";

    // Device exists in DHCP leases and initially has a live ARP entry.
    write_text_atomic(
        &dir.tmp().join("dhcp.leases"),
        &format!("1999999999 {mac} {ip} phone *\n"),
        0o644,
    )
    .unwrap();
    write_text_atomic(
        &dir.tmp().join("arp"),
        &format!(
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             {ip}     0x1         0x2         {mac}     *        br-lan\n"
        ),
        0o644,
    )
    .unwrap();

    // Initial sample marks device online at t0.
    disp.sched_sample_presence_at(t0, false);
    let doc0 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    assert_eq!(doc0["devs"][mac]["online"], json!(true));
    assert_eq!(doc0["devs"][mac]["last_seen"], json!(t0));

    // Device disconnects: ARP entry disappears, DHCP lease still exists.
    write_text_atomic(
        &dir.tmp().join("arp"),
        "IP address       HW type     Flags       HW address            Mask     Device\n",
        0o644,
    )
    .unwrap();

    // UI view (`collect_devices_readonly`) still applies presence overlay -> online=true,
    // while `collect_devices_raw()` reports pure kernel liveness -> online=false (no self-latch).
    let ui_rows = disp.collect_devices_readonly();
    let raw_rows = disp.collect_devices_raw();
    assert!(
        ui_rows.iter().any(|r| r.mac == mac && r.online),
        "readonly view should reflect presence overlay while within grace"
    );
    assert!(
        raw_rows.iter().any(|r| r.mac == mac && !r.online),
        "raw device view must not self-latch from zora-presence.json"
    );

    // Within 60s grace (t0 + 30): remains online, last_seen NOT refreshed, miss_count == 0.
    disp.sched_sample_presence_at(t0 + 30, false);
    let doc1 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    assert_eq!(doc1["devs"][mac]["online"], json!(true));
    assert_eq!(doc1["devs"][mac]["last_seen"], json!(t0));
    assert_eq!(doc1["devs"][mac]["miss_count"], json!(0));

    // Past grace (t0 + 65): miss_count == 1, still online.
    disp.sched_sample_presence_at(t0 + 65, false);
    let doc2 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    assert_eq!(doc2["devs"][mac]["online"], json!(true));
    assert_eq!(doc2["devs"][mac]["miss_count"], json!(1));

    // Second miss past grace (t0 + 80): transitions offline cleanly and emits offline event.
    disp.sched_sample_presence_at(t0 + 80, false);
    let doc3 = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    assert_eq!(doc3["devs"][mac]["online"], json!(false));
    assert_eq!(doc3["devs"][mac]["offline_since"], json!(t0));
    assert_eq!(doc3["devs"][mac]["miss_count"], json!(0));
    let events = doc3["events"].as_array().unwrap();
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "offline" && e["mac"] == mac && e["ts"] == json!(t0)),
        "expected offline event at last_seen timestamp"
    );
}

#[tokio::test]
async fn test_final_watch_accumulates_pending_and_respects_seen() {
    let dir = TestDir::new("final-watch");
    let disp = build_test_dispatcher(&dir, false).await;

    let t0 = (now_unix_secs() / 3600) * 3600 + 600;
    let hr0 = t0 / 3600;

    // Configure custom source_group in autodirect.json and pre-seed a user-ignored domain in seen.
    write_json_atomic(
        &dir.state().join("autodirect.json"),
        &json!({ "enabled": true, "source_group": "Fallback" }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("final_seen.json"),
        &json!({
            "seen": { "ignored.example.com": 1000 },
            "pending": {},
            "hour": 0
        }),
        0o644,
    )
    .unwrap();

    let mk_conn = |domain: &str, dst_ip: &str, outbound: &str, is_final: bool| HonkConnection {
        id: "1".to_string(),
        src_ip: "192.168.1.50".to_string(),
        src_port: 50000,
        dst_ip: dst_ip.to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: domain.to_string(),
        outbound: outbound.to_string(),
        node: "HK-01".to_string(),
        up: 100,
        dn: 900,
        is_direct: false,
        is_final,
    };

    let c_final_flag = mk_conn("a.example.com", "93.184.216.34", "Custom", true);
    let c_src_group_ip = mk_conn("", "1.1.1.1", "Fallback", false);
    let c_ignored = mk_conn("ignored.example.com", "9.9.9.9", "MATCH", false);
    let c_non_final = mk_conn("nonfinal.example.com", "8.8.8.8", "Proxy", false);
    let c_ipv6_only = mk_conn("", "2001:db8::1", "Final", false);
    let c_zero_delta = mk_conn("zero.example.com", "4.2.2.1", "Final", false);
    let mut c_direct_final = mk_conn("direct-final.example.com", "1.2.3.4", "Final", true);
    c_direct_final.is_direct = true;

    let deltas = disp.collect_final_watch_deltas(&[
        (&c_final_flag, 1000),
        (&c_src_group_ip, 500),
        (&c_ignored, 999),
        (&c_non_final, 2000),
        (&c_ipv6_only, 300),
        (&c_zero_delta, 0),
        (&c_direct_final, 4096),
    ]);
    assert_eq!(deltas.len(), 3);

    // Initial flush writes pending targets to tmpfs + initial flash checkpoint while respecting `seen`.
    let final_tmp = dir.tmp().join("zora-final-seen.json");
    let final_flash = dir.state().join("final_seen.json");
    disp.update_final_watch(t0, &deltas, false);
    let fw1 = read_json_object_fresh(&final_flash);
    assert_eq!(fw1["hour"], json!(hr0));
    assert_eq!(fw1["seen"]["ignored.example.com"], json!(1000));
    assert_eq!(fw1["pending"]["a.example.com"], json!({ "n": 1, "b": 1000 }));
    assert_eq!(fw1["pending"]["1.1.1.1"], json!({ "n": 1, "b": 500 }));
    assert!(fw1["pending"].get("ignored.example.com").is_none());
    assert!(fw1["pending"].get("nonfinal.example.com").is_none());
    assert_eq!(read_json_object_fresh(&final_tmp)["pending"], fw1["pending"]);

    // 30s hot-flush throttle: update 2s later stays in memory and does NOT rewrite tmpfs or flash yet.
    disp.update_final_watch(t0 + 2, &[("a.example.com".to_string(), 250)], false);
    let fw_throttled = read_json_object_fresh(&final_tmp);
    assert_eq!(
        fw_throttled["pending"]["a.example.com"],
        json!({ "n": 1, "b": 1000 })
    );

    // After >= 30s (< 900s), buffered delta flushes to tmpfs ONLY — flash MUST NOT be rewritten yet.
    let flash_ino_before = fs::metadata(&final_flash).unwrap().ino();
    disp.update_final_watch(t0 + 35, &[], false);
    let fw2_tmp = read_json_object_fresh(&final_tmp);
    assert_eq!(fw2_tmp["pending"]["a.example.com"], json!({ "n": 2, "b": 1250 }));
    let fw2_flash = read_json_object_fresh(&final_flash);
    assert_eq!(fw2_flash["pending"]["a.example.com"], json!({ "n": 1, "b": 1000 }));
    assert_eq!(fs::metadata(&final_flash).unwrap().ino(), flash_ino_before);

    // After >= 900s, idle checkpoint flushes hot tmpfs state to flash.
    disp.update_final_watch(t0 + 905, &[], false);
    let fw2_ckpt = read_json_object_fresh(&final_flash);
    assert_eq!(fw2_ckpt["pending"]["a.example.com"], json!({ "n": 2, "b": 1250 }));

    // Hourly rollover moves prior pending -> seen, logs final_fallback, and checkpoints to flash.
    disp.update_final_watch(
        t0 + 3600,
        &[("next-hr.example.com".to_string(), 400)],
        false,
    );
    let fw3 = read_json_object_fresh(&final_flash);
    assert_eq!(fw3["hour"], json!(hr0 + 1));
    assert_eq!(fw3["seen"]["ignored.example.com"], json!(1000));
    assert_eq!(fw3["seen"]["a.example.com"], json!(t0 + 3600));
    assert_eq!(fw3["seen"]["1.1.1.1"], json!(t0 + 3600));
    assert_eq!(
        fw3["pending"],
        json!({ "next-hr.example.com": { "n": 1, "b": 400 } })
    );
    let evlog = fs::read_to_string(dir.tmp().join("zora-events.log")).unwrap_or_default();
    assert!(
        evlog.contains("final_fallback"),
        "hourly rollover should append final_fallback event log"
    );
}

#[tokio::test]
async fn test_honkpoll_records_closed_flow_into_flow_log_and_checkpoints() {
    let dir = TestDir::new("flow-log-reap");
    write_json_atomic(
        &dir.state().join("names.json"),
        &json!({ "aa:bb:cc:dd:ee:01": "MacBook-Pro" }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("known_devices.json"),
        &json!({
            "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.50", "host": "mbp" }
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let flow = HonkConnection {
        id: "conn-1".to_string(),
        src_ip: "192.168.1.50".to_string(),
        src_port: 54321,
        dst_ip: "140.82.121.4".to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: "github.com".to_string(),
        outbound: "Proxy".to_string(),
        node: "HK-01".to_string(),
        up: 1200,
        dn: 4800,
        is_direct: false,
        is_final: false,
    };

    // First poll at t=1000: flow becomes active in active_flows_meta, not reaped yet.
    let r1 = disp.honkpoll_with_conns(1000, "honk", &[flow]);
    assert_eq!(r1["success"], true);
    assert_eq!(disp.flow_log.lock().unwrap().len(), 0);
    assert_eq!(disp.active_flows_meta.lock().unwrap().len(), 1);

    // Second poll at t=1006 with empty flows: idle >= 4s -> reaped into flow_log!
    let r2 = disp.honkpoll_with_conns(1006, "honk", &[]);
    assert_eq!(r2["success"], true);
    assert_eq!(disp.active_flows_meta.lock().unwrap().len(), 0);

    {
        let fl = disp.flow_log.lock().unwrap();
        assert_eq!(fl.len(), 1);
        let entry = fl.iter_newest_first().next().unwrap();
        assert_eq!(entry.start_ts, 1000);
        assert_eq!(entry.ts, 1000);
        assert_eq!(entry.client_ip, "192.168.1.50");
        assert_eq!(entry.client_name, "MacBook-Pro");
        assert_eq!(entry.domain, "github.com");
        assert_eq!(entry.dst_ip, "140.82.121.4");
        assert_eq!(entry.dst_port, 443);
        assert_eq!(entry.proto, "tcp");
        assert_eq!(entry.outbound, "Proxy");
        assert_eq!(entry.node, "HK-01");
        assert_eq!(entry.mode, "proxy");
        assert_eq!(entry.up, 1200);
        assert_eq!(entry.dn, 4800);
        assert_eq!(entry.bytes, 6000);
    }

    // Shutdown checkpoint (force=true) persists gzip-compressed /etc/zora/flow-log.jsonl.gz.
    disp.sched_flush_checkpoints(true).await;
    let flash_gz = dir.state().join("flow-log.jsonl.gz");
    assert!(
        flash_gz.exists(),
        "flow-log.jsonl.gz must be written on checkpoint"
    );
    assert!(
        !dir.state().join("flow-log.jsonl").exists(),
        "uncompressed flow-log.jsonl must not remain after gz checkpoint"
    );
    let mut raw = String::new();
    GzDecoder::new(File::open(&flash_gz).unwrap())
        .read_to_string(&mut raw)
        .unwrap();
    let line = raw.lines().next().expect("persisted JSONL must have 1 line");
    let parsed: FlowLogEntry = serde_json::from_str(line).unwrap();
    assert_eq!(parsed.domain, "github.com");
    assert_eq!(parsed.bytes, 6000);
    assert_eq!(parsed.mode, "proxy");
}

#[tokio::test]
async fn test_dnsmasq_query_log_and_dnshits_dedup_and_checkpoint() {
    let dir = TestDir::new("dnsmasq-query-log");
    write_json_atomic(
        &dir.state().join("domains.json"),
        &json!({
            "enabled": true,
            "paused_until": 0,
            "names": {
                "tracker.example": { "source": "manual", "since": 1_700_000_000u64 }
            },
            "allow": {
                "ok.tracker.example": { "since": 1_700_000_000u64 }
            }
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let blocked_set = disp.load_blocked_domain_set();
    assert!(blocked_set.contains("tracker.example"));

    let dq_hit = parse_dnsmasq_query_line(
        "Mon Dec 28 12:00:01 2026 daemon.info dnsmasq[912]: query[A] sub.tracker.example from 192.168.1.50",
    )
    .expect("dnsmasq query line must parse");
    assert_eq!(dq_hit.qtype, "A");
    assert_eq!(dq_hit.domain, "sub.tracker.example");
    assert_eq!(dq_hit.client_ip, "192.168.1.50");
    assert!(parse_dnsmasq_query_line("daemon.info dropbear[10]: query[A] a.b from 1.2.3.4").is_none());

    let now = (now_unix_secs() / 3600) * 3600 + 600;
    disp.handle_dnsmasq_query_at(now, &dq_hit);
    // Identical blocked query within 2s must deduplicate in dns_log.
    disp.handle_dnsmasq_query_at(now + 1, &dq_hit);

    // Allowlisted subdomain must not be logged as blocked.
    let dq_allow = parse_dnsmasq_query_line(
        "Mon Dec 28 12:00:02 2026 daemon.info dnsmasq[912]: query[AAAA] ok.tracker.example from 192.168.1.50",
    )
    .unwrap();
    disp.handle_dnsmasq_query_at(now + 2, &dq_allow);

    {
        let log = disp.dns_log.lock().unwrap();
        assert_eq!(log.len(), 1);
        let entry = log.iter_newest_first().next().unwrap();
        assert_eq!(entry.domain, "sub.tracker.example");
        assert_eq!(entry.status, "blocked");
        assert_eq!(entry.source, "dnsmasq");
        assert_eq!(entry.qtype, "A");
    }

    disp.sched_flush_checkpoints(true).await;
    let dns_flash_gz = dir.state().join("dns-log.jsonl.gz");
    assert!(
        dns_flash_gz.exists(),
        "dns-log.jsonl.gz must be written on checkpoint"
    );
    assert!(
        !dir.state().join("dns-log.jsonl").exists(),
        "uncompressed dns-log.jsonl must not remain after gz checkpoint"
    );
    let dnshits_flash = dir.state().join("dnshits.json");
    assert!(dnshits_flash.exists(), "dnshits.json must be written on checkpoint");
    let hits_doc = read_json_object_fresh(&dnshits_flash);
    let hkey = (now / 3600).to_string();
    assert_eq!(hits_doc["hours"][&hkey]["total"], json!(2));
    assert_eq!(hits_doc["hours"][&hkey]["d"]["sub.tracker.example"], json!(2));
    assert_eq!(hits_doc["hours"][&hkey]["c"]["192.168.1.50"], json!(2));
}

#[tokio::test]
async fn test_honkpoll_retains_transiently_missing_ct_flow_no_spike() {
    let dir = TestDir::new("honkpoll-ct-retain");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    let ct_file = dir.tmp().join("nf_conntrack");
    let flow_key = "udp|192.168.1.184:62156>1.1.1.1:443";

    // Poll 1 (t0): baseline a 7 GB UDP/443 QUIC conntrack flow.
    write_text_atomic(
        &ct_file,
        "ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100 bytes=50000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000000 bytes=7000000000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let r1 = disp.honkpoll_with_conns(t0, "honk", &[]);
    assert_eq!(r1["success"], json!(true));

    // Poll 2 (t0 + 2): simulate Linux seq_file skipping the flow during bucket mutation.
    write_text_atomic(&ct_file, "", 0o644).unwrap();
    let r2 = disp.honkpoll_with_conns(t0 + 2, "honk", &[]);
    assert_eq!(r2["success"], json!(true));
    let ct_after_skip = {
        let ram = disp.traffic_ram.lock().unwrap();
        ram.ct.clone()
    };
    assert!(
        ct_after_skip.contains_key(flow_key),
        "transiently skipped conntrack flow must remain retained in RAM ct baselines"
    );
    assert!(
        !dir.tmp().join("zora-traffic-ct.json").exists(),
        "pure-RAM conntrack baselines must not write zora-traffic-ct.json"
    );

    // Poll 3 (t0 + 4): flow reappears with +50_000 bytes -> MUST credit ONLY 50_000 (not 7 GB).
    write_text_atomic(
        &ct_file,
        "ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100 bytes=50000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000040 bytes=7000050000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let r3 = disp.honkpoll_with_conns(t0 + 4, "honk", &[]);
    assert_eq!(r3["success"], json!(true));

    let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
    let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
    assert_eq!(ring.len(), 2);
    assert_eq!(ring[0]["bdu"], json!(0));
    assert_eq!(ring[0]["bdd"], json!(0));
    assert_eq!(ring[1]["bdu"], json!(0));
    assert_eq!(ring[1]["bdd"], json!(50_000));

    let hist = read_json_object_fresh(&dir.tmp().join("zora-traffic-hist.json"));
    let hkey = format_local_hour((t0 + 4) as i64);
    assert_eq!(hist["hours"][&hkey]["dd"], json!(50_000));
    assert_eq!(hist["hours"][&hkey]["dev"]["192.168.1.184"][1], json!(50_000));
}

#[tokio::test]
async fn test_honkpoll_large_first_sight_flow_is_baselined_not_dumped() {
    assert_eq!(safe_flow_delta(7_000_000_000, None), 0);
    assert_eq!(safe_flow_delta(7_000_012_345, Some(7_000_000_000)), 12_345);
    assert_eq!(safe_flow_delta(50_000, None), 50_000);
    assert_eq!(safe_flow_delta(100_000_000, Some(7_000_000_000)), 0);

    let dir = TestDir::new("honkpoll-large-first-sight");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    let ct_file = dir.tmp().join("nf_conntrack");
    let existing_small = "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=8.8.8.8 sport=51000 dport=443 packets=10 bytes=1000 src=8.8.8.8 dst=192.168.1.42 sport=443 dport=51000 packets=10 bytes=2000 [ASSURED]\n";

    // Poll 1 (t0): seed a non-empty prev_ct so Poll 2 runs with !ct_cold.
    write_text_atomic(&ct_file, existing_small, 0o644).unwrap();
    let r1 = disp.honkpoll_with_conns(t0, "honk", &[]);
    assert_eq!(r1["success"], json!(true));

    // Poll 2 (t0 + 2): first sight of a pre-existing 7 GB flow -> MUST credit 0 (baseline-only).
    write_text_atomic(
        &ct_file,
        &format!(
            "{existing_small}ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100000 bytes=100000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000000 bytes=7000000000 [ASSURED]\n"
        ),
        0o644,
    )
    .unwrap();
    let r2 = disp.honkpoll_with_conns(t0 + 2, "honk", &[]);
    assert_eq!(r2["success"], json!(true));

    // Poll 3 (t0 + 4): next poll advances the 7 GB flow by +12_345 -> MUST credit exact 12_345.
    write_text_atomic(
        &ct_file,
        &format!(
            "{existing_small}ipv4 2 udp 17 180 src=192.168.1.184 dst=1.1.1.1 sport=62156 dport=443 packets=100000 bytes=100000000 src=1.1.1.1 dst=192.168.1.184 sport=443 dport=62156 packets=5000010 bytes=7000012345 [ASSURED]\n"
        ),
        0o644,
    )
    .unwrap();
    let r3 = disp.honkpoll_with_conns(t0 + 4, "honk", &[]);
    assert_eq!(r3["success"], json!(true));

    let live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
    let ring = live.get("ring").and_then(|v| v.as_array()).unwrap();
    assert_eq!(ring.len(), 2);
    assert_eq!(ring[0]["bdu"], json!(0));
    assert_eq!(ring[0]["bdd"], json!(0));
    assert_eq!(ring[1]["bdu"], json!(0));
    assert_eq!(ring[1]["bdd"], json!(12_345));
}

#[tokio::test]
async fn test_presence_superseded_mac_demotes_silently_without_offline_event() {
    let dir = TestDir::new("pres-superseded-mac");
    let disp = build_test_dispatcher(&dir, false).await;

    let t0 = (now_unix_secs() / 3600) * 3600 + 600;
    let old_mac = "02:42:ff:48:dc:ee";
    let new_mac = "02:42:fc:1e:6f:b7";
    let shared_ip = "192.168.1.91";

    // Only the recreated container's current MAC is live in kernel ARP.
    write_text_atomic(
        &dir.tmp().join("arp"),
        &format!(
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             {shared_ip}     0x1         0x2         {new_mac}     *        br-lan\n"
        ),
        0o644,
    )
    .unwrap();

    // Both the superseded old Docker MAC and the active new MAC exist in presence.json.
    write_json_atomic(
        &dir.tmp().join("zora-presence.json"),
        &json!({
            "created_ts": t0 - 3600,
            "last_sample": t0 - 15,
            "last_flush": t0 - 15,
            "dirty": false,
            "devs": {
                old_mac: {
                    "mac": old_mac,
                    "ip": shared_ip,
                    "name": "Transmission",
                    "vendor": "",
                    "online": true,
                    "online_since": t0 - 1800,
                    "offline_since": 0,
                    "last_seen": t0 - 15,
                    "miss_count": 0,
                    "first_seen": t0 - 3600,
                    "slots": {}
                },
                new_mac: {
                    "mac": new_mac,
                    "ip": shared_ip,
                    "name": "Transmission",
                    "vendor": "",
                    "online": true,
                    "online_since": t0 - 30,
                    "offline_since": 0,
                    "last_seen": t0 - 15,
                    "miss_count": 0,
                    "first_seen": t0 - 30,
                    "slots": {}
                }
            },
            "events": []
        }),
        0o644,
    )
    .unwrap();

    disp.sched_sample_presence_at(t0, false);
    let doc = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    let devs = doc["devs"].as_object().unwrap();
    assert_eq!(devs[new_mac]["online"], json!(true));
    assert_eq!(devs[old_mac]["online"], json!(false));
    assert_eq!(devs[old_mac]["miss_count"], json!(0));
    assert_eq!(devs[old_mac]["online_since"], json!(0));

    let events = doc["events"].as_array().unwrap();
    assert_eq!(
        events.iter().filter(|e| e["kind"] == "offline").count(),
        0,
        "superseded MAC demotion must emit 0 offline events"
    );
}

#[test]
fn test_compact_domain_set_exact_suffix_case_and_boundaries() {
    let empty = CompactDomainSet::default();
    assert!(empty.is_empty());
    assert_eq!(empty.len(), 0);
    assert!(!empty.contains("alpha.test"));
    assert_eq!(empty.match_suffix("a.alpha.test"), None);

    let set = CompactDomainSet::from_iter_normalized([
        "  Ads.Alpha.TEST. ",
        "ads.alpha.test",
        "tracker.beta.test",
        "sub.tracker.beta.test.",
        "",
        "...",
    ]);
    // Duplicates and empty/dot-only entries are collapsed.
    assert_eq!(set.len(), 3);
    assert!(set.contains("ads.alpha.test"));
    assert!(set.contains("ADS.ALPHA.TEST"));
    assert!(!set.contains("alpha.test"));
    assert!(!set.contains("nottracker.beta.test"));
    assert!(!set.contains(""));

    // Exact and parent suffix matching return the most specific matched suffix.
    assert_eq!(set.match_suffix("ads.alpha.test."), Some("ads.alpha.test"));
    assert_eq!(
        set.match_suffix("deep.pixel.ads.alpha.test"),
        Some("ads.alpha.test")
    );
    assert_eq!(
        set.match_suffix("a.sub.tracker.beta.test"),
        Some("sub.tracker.beta.test")
    );
    assert_eq!(
        set.match_suffix("other.tracker.beta.test"),
        Some("tracker.beta.test")
    );
    assert_eq!(set.match_suffix("nottracker.beta.test"), None);
    assert_eq!(set.match_suffix("tracker.beta.test.invalid"), None);

    // Duplicate/case/trailing-dot keys must not consume max_items and drop later unique domains.
    let mut de = serde_json::Deserializer::from_str(
        r#"{"dup.test":1,"DUP.TEST.":2,"dup.test":3,"b.test":4,"c.test":5,"d.test":6}"#,
    );
    let capped = serde::de::DeserializeSeed::deserialize(
        DomainKeysSetSeed { max_items: 3 },
        &mut de,
    )
    .expect("stream capped domain map");
    assert_eq!(capped.len(), 3);
    assert!(capped.contains("dup.test"));
    assert!(capped.contains("b.test"));
    assert!(capped.contains("c.test"));
    assert!(!capped.contains("d.test"));

    // Streaming parse from domains.json preserves allowlist, pause, and suffix semantics.
    let dir = TestDir::new("compact-domains-stream");
    let dom_path = dir.state().join("domains.json");
    write_json_atomic(
        &dom_path,
        &json!({
            "enabled": true,
            "paused_until": 1000,
            "names": {
                "ADS.BETA.TEST.": { "src": "feed" },
                "ads.beta.test": { "src": "dup" },
                "ad.gamma.test": 1,
                "": 1
            },
            "allow": {
                "ok.ad.gamma.test.": true
            }
        }),
        0o644,
    )
    .unwrap();

    let snap = stream_blocked_domains(&dom_path).expect("stream domains.json");
    assert!(snap.enabled);
    assert_eq!(snap.paused_until, 1000);
    assert_eq!(snap.blocked.len(), 2);
    assert_eq!(snap.allow.len(), 1);
    // Paused at now=999 -> not blocked.
    assert_eq!(match_blocked_domain(&snap, 999, "g.ads.beta.test"), None);
    // Active at now=1000 -> suffix match works, allowlist overrides.
    assert_eq!(
        match_blocked_domain(&snap, 1000, "g.ads.beta.test."),
        Some("ads.beta.test")
    );
    assert_eq!(
        match_blocked_domain(&snap, 1000, "sub.ok.ad.gamma.test"),
        None
    );
    assert_eq!(
        match_blocked_domain(&snap, 1000, "bad.ad.gamma.test"),
        Some("ad.gamma.test")
    );
}

#[tokio::test]
async fn test_enforce_memory_watermark_cooldown_and_tiered_blocked_cache() {
    let dir = TestDir::new("watermark-cooldown");
    write_json_atomic(
        &dir.state().join("domains.json"),
        &json!({
            "enabled": true,
            "names": { "ads.alpha.test": 1 }
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let snap = disp.load_blocked_domains_snapshot();
    assert_eq!(snap.blocked.len(), 1);

    let (soft_limit_kb, hard_limit_kb) = crate::state::adaptive_memory_limits_kb();

    // Below soft limit -> no eviction.
    assert!(!disp.enforce_memory_watermark_for_limits(
        soft_limit_kb,
        soft_limit_kb,
        hard_limit_kb,
        1000
    ));

    // Soft watermark exceeded -> runs once, preserves hot compact blocked_domains_cache.
    assert!(disp.enforce_memory_watermark_for_limits(
        soft_limit_kb + 1024,
        soft_limit_kb,
        hard_limit_kb,
        1000
    ));
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_some());
        assert_eq!(guard.snapshot.blocked.len(), 1);
    }

    // Repeated soft watermark within 120s cooldown -> skipped (prevents 2s thrash loop).
    assert!(!disp.enforce_memory_watermark_for_limits(
        soft_limit_kb + 2048,
        soft_limit_kb,
        hard_limit_kb,
        1002
    ));
    assert!(!disp.enforce_memory_watermark_for_limits(
        soft_limit_kb + 2048,
        soft_limit_kb,
        hard_limit_kb,
        1119
    ));
    // After 120s cooldown -> allowed again, still preserves blocked_domains_cache.
    assert!(disp.enforce_memory_watermark_for_limits(
        soft_limit_kb + 2048,
        soft_limit_kb,
        hard_limit_kb,
        1120
    ));
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_some());
    }

    // Hard watermark after 60s hard cooldown -> evicts blocked_domains_cache too.
    assert!(!disp.enforce_memory_watermark_for_limits(
        hard_limit_kb + 1024,
        soft_limit_kb,
        hard_limit_kb,
        1179
    ));
    assert!(disp.enforce_memory_watermark_for_limits(
        hard_limit_kb + 1024,
        soft_limit_kb,
        hard_limit_kb,
        1180
    ));
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_none());
        assert!(guard.snapshot.blocked.is_empty());
    }
}

#[tokio::test]
async fn test_honk_pending_mem_bounded_ttl_eviction_and_no_disk_file() {
    let mut map: HashMap<String, HonkPendingFlow> = HashMap::new();

    // Accumulate 2 flows at t=100, then update one at t=110.
    let n1 = update_honk_pending_mem(
        &mut map,
        &[
            ("f1".to_string(), 100, 200),
            ("f2".to_string(), 50, 60),
        ],
        100,
        60,
        2,
    );
    assert_eq!(n1, 2);
    let n2 = update_honk_pending_mem(
        &mut map,
        &[("f1".to_string(), 10, 20)],
        110,
        60,
        2,
    );
    assert_eq!(n2, 2);
    assert_eq!(map["f1"].up, 110);
    assert_eq!(map["f1"].dn, 220);

    // Capacity full (max=2): inserting f3 evicts oldest last_seen (f2@100), not f3.
    let n3 = update_honk_pending_mem(
        &mut map,
        &[("f3".to_string(), 1, 2)],
        115,
        60,
        2,
    );
    assert_eq!(n3, 2);
    assert!(!map.contains_key("f2"));
    assert!(map.contains_key("f1"));
    assert!(map.contains_key("f3"));

    // Advance past TTL (110 + 60 < 175) -> f1 expires, f3 (115 + 60 == 175) survives.
    let n4 = update_honk_pending_mem(&mut map, &[], 175, 60, 2);
    assert_eq!(n4, 1);
    assert!(!map.contains_key("f1"));
    assert!(map.contains_key("f3"));

    // Verify rpc_honkpoll removes any stale legacy zora-honk-pending.json and never recreates it.
    let dir = TestDir::new("honkpoll-no-pending-file");
    let legacy_pend = dir.tmp().join("zora-honk-pending.json");
    write_json_atomic(&legacy_pend, &json!({"stale": {"up": 1}}), 0o644).unwrap();
    assert!(legacy_pend.exists());

    let disp = build_test_dispatcher(&dir, false).await;
    let res = disp.rpc_honkpoll().await;
    assert_eq!(res["success"], json!(true));
    assert!(!legacy_pend.exists(), "stale zora-honk-pending.json must be removed");
}

#[tokio::test]
async fn test_rpc_tick_skips_domains_dom_when_unpaused_or_future_and_resumes_expired() {
    use std::os::unix::fs::MetadataExt;

    let dir = TestDir::new("tick-domains-zero-dom");
    let dom_path = dir.state().join("domains.json");
    let meta_path = dir.state().join("domains.meta.json");
    write_json_atomic(&dir.state().join("features.json"), &json!({"adblock": true, "feeds": false}), 0o644).unwrap();

    // Case 1: unpaused (paused_until=0) with matching sidecar meta.
    // Deliberately write non-JSON stub to prove rpc_tick NEVER parses domains.json DOM.
    fs::write(&dom_path, "NOT-PARSED-MULTI-MB-STUB").unwrap();
    let st = fs::metadata(&dom_path).unwrap();
    write_json_atomic(
        &meta_path,
        &json!({
            "enabled": true,
            "paused_until": 0,
            "src_mtime": st.mtime().max(0) as u64,
            "src_size": st.len(),
            "src_ino": st.ino(),
        }),
        0o644,
    )
    .unwrap();
    let disp = build_test_dispatcher(&dir, false).await;
    let r1 = disp.rpc_tick().await;
    assert_eq!(r1["success"], json!(true));
    assert_eq!(r1["adblock_resumed"], json!(false));

    // Case 2: future paused_until with matching sidecar meta -> also skips DOM parse.
    let future = now_unix_secs() + 3600;
    write_json_atomic(
        &meta_path,
        &json!({
            "enabled": true,
            "paused_until": future,
            "src_mtime": st.mtime().max(0) as u64,
            "src_size": st.len(),
            "src_ino": st.ino(),
        }),
        0o644,
    )
    .unwrap();
    let r2 = disp.rpc_tick().await;
    assert_eq!(r2["success"], json!(true));
    assert_eq!(r2["adblock_resumed"], json!(false));

    // Case 3: expired paused_until with stale sidecar meta (says paused_until=0, wrong src_size).
    // Streaming fallback MUST detect the real expired paused_until and auto-resume.
    let expired = now_unix_secs().saturating_sub(30);
    write_json_atomic(
        &dom_path,
        &json!({
            "enabled": true,
            "paused_until": expired,
            "names": { "ads.example.com": { "source": "manual" } },
            "allow": {},
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &meta_path,
        &json!({
            "enabled": true,
            "paused_until": 0,
            "src_mtime": 1,
            "src_size": 1,
            "src_ino": 1,
        }),
        0o644,
    )
    .unwrap();
    let r3 = disp.rpc_tick().await;
    assert_eq!(r3["success"], json!(true));
    assert_eq!(r3["adblock_resumed"], json!(true));
    let updated_dom = read_json_object_fresh(&dom_path);
    assert_eq!(val_u64(updated_dom.get("paused_until")), 0);
    let updated_meta = read_json_object_fresh(&meta_path);
    assert_eq!(val_u64(updated_meta.get("paused_until")), 0);
}

#[tokio::test]
async fn test_appstats_devapps_dests_accumulate_direct_and_proxy_deltas() {
    let dir = TestDir::new("appstats-accum");
    write_text_atomic(
        &dir.tmp().join("dhcp.leases"),
        "1700000000 aa:bb:cc:dd:ee:42 192.168.1.42 phone 01:aa:bb:cc:dd:ee:42\n",
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("known_devices.json"),
        &json!({
            "aa:bb:cc:dd:ee:42": { "last_ip": "192.168.1.42", "vendor": "Apple" }
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("apps.json"),
        &json!({
            "apps": [
                {
                    "name": "VideoApp",
                    "class": "video",
                    "sigs": [
                        { "proto": "tcp", "dport": "443", "host": "video.example.com", "manual": true }
                    ]
                },
                {
                    "name": "DirectApp",
                    "class": "game",
                    "sigs": [
                        { "proto": "tcp", "dport": "443", "ip": "1.2.3.4", "manual": true }
                    ]
                }
            ]
        }),
        0o644,
    )
    .unwrap();
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.2.3.4 sport=52001 dport=443 packets=10 bytes=500 src=1.2.3.4 dst=192.168.1.42 sport=443 dport=52001 packets=10 bytes=1000 [ASSURED]\n",
        0o644,
    )
    .unwrap();

    let mk_honk = |id: &str, sport: u16, dst: &str, domain: &str, up: u64, dn: u64, ob: &str, node: &str, is_direct: bool| {
        HonkConnection {
            id: id.to_string(),
            src_ip: "192.168.1.42".to_string(),
            src_port: sport,
            dst_ip: dst.to_string(),
            dst_port: 443,
            network: "tcp".to_string(),
            domain: domain.to_string(),
            outbound: ob.to_string(),
            node: node.to_string(),
            is_direct,
            is_final: false,
            up,
            dn,
        }
    };

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = now_unix_secs();
    let today = format_local_day((t0 + 2) as i64);
    let (hh, _) = format_local_hh_and_min((t0 + 2) as i64);

    // Cold poll sets baselines without counting cumulative bytes.
    disp.honkpoll_with_conns(
        t0,
        "honk",
        &[
            mk_honk("h1", 51001, "93.184.216.34", "video.example.com", 100, 200, "Proxy", "HK-01", false),
            mk_honk("h2", 51002, "8.8.4.4", "autodirect.example.com", 50, 150, "AutoDirect", "AutoDirect", false),
            mk_honk("h3", 51003, "9.9.9.9", "unknown.example.com", 10, 20, "Proxy", "JP-01", false),
        ],
    );

    // Warm poll with deltas:
    // - h1 VideoApp (proxy):       +1000 up, +5000 dn (6000)
    // - h2 AutoDirect (non-proxy): +400 up,  +600 dn  (1000) -> excluded from proxy/node/ph/pdays!
    // - h3 unknown (proxy):        +300 up,  +900 dn  (1200) -> "未识别"
    // - ct DirectApp (direct):     +2000 up, +7000 dn (9000) -> >= 6144 => active min = 1
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.2.3.4 sport=52001 dport=443 packets=20 bytes=2500 src=1.2.3.4 dst=192.168.1.42 sport=443 dport=52001 packets=20 bytes=8000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    disp.honkpoll_with_conns(
        t0 + 2,
        "honk",
        &[
            mk_honk("h1", 51001, "93.184.216.34", "video.example.com", 1100, 5200, "Proxy", "HK-01", false),
            mk_honk("h2", 51002, "8.8.4.4", "autodirect.example.com", 450, 750, "AutoDirect", "AutoDirect", false),
            mk_honk("h3", 51003, "9.9.9.9", "unknown.example.com", 310, 920, "Proxy", "JP-01", false),
        ],
    );

    // SQLite-only: no legacy JSON history files written; only hot dests tmpfs + RAM state.
    let appstats_path = dir.state().join("appstats.json");
    let appstats_tmp = dir.tmp().join("zora-appstats.json");
    assert!(!appstats_path.exists());
    assert!(!appstats_tmp.exists());
    let devapps_tmp = dir.tmp().join("zora-devapps.json");
    let dests_tmp = dir.tmp().join("zora-app-dests.json");
    assert!(!devapps_tmp.exists(), "split devapps ledger must not be written");
    assert!(dests_tmp.exists());
    assert_eq!(fs::metadata(&dests_tmp).unwrap().permissions().mode() & 0o777, 0o644);

    // Forced checkpoint flushes RAM ledger to history.db, still zero JSON writes.
    disp.sched_flush_checkpoints(true).await;
    assert!(!appstats_path.exists());
    let st = serde_json::to_value(disp.load_ledger_merged_range(
        &today,
        Some(&today),
        Some(&today),
    ))
    .unwrap();
    assert_eq!(st["v"], json!(2));
    assert_eq!(st["day"], json!(today));
    assert!(st.get("apps").is_none() && st.get("dev").is_none() && st.get("hist").is_none());
    let mac = "aa:bb:cc:dd:ee:42";
    let h = &st["days"][&today]["hours"][&hh][mac];
    assert_eq!(h["VideoApp"]["b"], json!(6000));
    assert_eq!(h["DirectApp"]["b"], json!(9000));
    assert_eq!(h["未识别"]["b"], json!(2200));
    assert_eq!(h["DirectApp"]["m"], json!(1));
    // Device identity map carries the resolved DHCP MAC.
    assert_eq!(st["days"][&today]["devs"][mac]["ip"], json!("192.168.1.42"));
    // Proxy ledger MUST include Proxy/HK-01/JP-01 and exclude AutoDirect.
    assert_eq!(st["proxy"]["Proxy"], json!(7200));
    assert!(st["proxy"].get("AutoDirect").is_none());
    assert_eq!(st["node"]["HK-01"], json!(6000));
    assert_eq!(st["node"]["JP-01"], json!(1200));
    assert_eq!(st["ph"]["video.example.com"]["b"], json!(6000));
    assert_eq!(st["ph"]["video.example.com"]["n"]["HK-01"], json!(6000));
    assert_eq!(st["ph"]["video.example.com"]["g"]["Proxy"], json!(6000));
    assert!(st["ph"].get("autodirect.example.com").is_none());
    assert_eq!(st["pdays"][&today]["g"]["Proxy"], json!(7200));
    assert_eq!(st["pdays"][&today]["n"]["HK-01"], json!(6000));
    assert_eq!(st["pdays"][&today]["h"]["video.example.com"]["b"], json!(6000));

    // Verify exact conservation: app totals === device totals === hour buckets.
    let doc: crate::app_ledger::AppLedgerDoc =
        serde_json::from_value(st).expect("unified ledger json");
    let day = &doc.days[&today];
    let app_rows = day.app_rows();
    let app_sum: u64 = app_rows.values().map(|r| r.b).sum();
    let dev_sum: u64 = day.device_rows().values().flat_map(|m| m.values()).map(|r| r.b).sum();
    let hour_sum: u64 = day
        .hours
        .values()
        .flat_map(|m| m.values())
        .flat_map(|m| m.values())
        .map(|r| r.b)
        .sum();
    assert_eq!(app_sum, 6000 + 9000 + 2200);
    assert_eq!(dev_sum, app_sum);
    assert_eq!(hour_sum, app_sum);

    // Verify zora-app-dests.json schema.
    let dd = read_json_object_fresh(&dests_tmp);
    assert_eq!(dd["v"], json!(1));
    assert_eq!(dd["day"], json!(today));
    let vep = &dd["devs"]["192.168.1.42"]["VideoApp"]["video.example.com"];
    assert_eq!(vep["h"], json!("video.example.com"));
    assert_eq!(vep["ips"], json!(["93.184.216.34"]));
    assert_eq!(vep["p"], json!(6000));
    assert_eq!(vep["pd"], json!(5000));
    assert_eq!(vep["pu"], json!(1000));
    assert_eq!(vep["g"], json!("Proxy"));
    assert_eq!(vep["n"], json!(1));
    let dep = &dd["devs"]["192.168.1.42"]["DirectApp"]["1.2.3.4"];
    assert_eq!(dep["h"], json!(""));
    assert_eq!(dep["ips"], json!(["1.2.3.4"]));
    assert_eq!(dep["d"], json!(9000));
    assert!(dep.get("g").is_none());

    // Subsequent deltas update RAM only (no JSON writes); DB catches up on checkpoint.
    let ckpt_now = now_unix_secs();
    disp.record_app_flow_deltas(
        ckpt_now + 20,
        &[FlowDeltaEvent {
            dev_ip: "192.168.1.42".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            domain: "video.example.com".to_string(),
            app: "VideoApp".to_string(),
            up: 100,
            dn: 400,
            is_proxy: true,
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
        }],
    );
    disp.flush_appstats_and_devapps(ckpt_now + 55, false);
    assert!(!appstats_path.exists());
    assert!(!appstats_tmp.exists());
    let mem_doc = disp.load_ledger_merged_range(&today, Some(&today), Some(&today));
    assert_eq!(
        mem_doc.days[&today].app_rows().get("VideoApp").unwrap().b,
        6500
    );
    {
        let guard = disp.history_db.lock().unwrap();
        let db = guard.as_ref().unwrap();
        let db_doc = db.load_app_ledger_range(Some(&today), Some(&today));
        assert_eq!(
            db_doc.days[&today].app_rows().get("VideoApp").unwrap().b,
            6000
        );
    }
    disp.flush_history_db(ckpt_now + 905, true);
    {
        let guard = disp.history_db.lock().unwrap();
        let db = guard.as_ref().unwrap();
        let db_doc = db.load_app_ledger_range(Some(&today), Some(&today));
        assert_eq!(
            db_doc.days[&today].app_rows().get("VideoApp").unwrap().b,
            6500
        );
    }

    // Forced checkpoint keeps SQLite-only mode: zero legacy appstats/devapps JSON.
    disp.sched_flush_checkpoints(true).await;
    assert!(!dir.state().join("appstats.json").exists());
    assert!(!dir.state().join("devapps.json").exists());
    assert!(!appstats_tmp.exists());
    assert!(!devapps_tmp.exists());

    // End-to-end compatibility with read-only AppID RPCs.
    let app_res = disp.rpc_appstats(&json!({ "range": "today" }));
    assert_eq!(app_res["success"], json!(true));
    let ep_res = disp.rpc_appendpoints(&json!({ "app": "VideoApp" }));
    assert_eq!(ep_res["success"], json!(true));
    let da_res = disp.rpc_devapps(&json!({ "ip": "192.168.1.42", "range": "today" }));
    assert_eq!(da_res["success"], json!(true));
}

#[tokio::test]
async fn test_appstats_day_rollover_archives_old_day_and_prunes_hist() {
    let dir = TestDir::new("appstats-rollover");
    let now = now_unix_secs();
    let today = format_local_day(now as i64);
    let d_minus_1 = format_local_day(now as i64 - 86_400);
    let d_minus_2 = format_local_day(now as i64 - 2 * 86_400);
    let d_minus_3 = format_local_day(now as i64 - 3 * 86_400);
    let d_minus_4 = format_local_day(now as i64 - 4 * 86_400);

    write_json_atomic(
        &dir.state().join("storage_policy.json"),
        &json!({ "app_days": 3, "ledger_days": 7 }),
        0o644,
    )
    .unwrap();
    let appstats_path = dir.state().join("appstats.json");
    let mut pdays_seed = Map::new();
    for offset in 1..=8i64 {
        let dk = format_local_day(now as i64 - offset * 86_400);
        let g_val = if offset == 1 { 12345 } else { offset as u64 };
        pdays_seed.insert(dk, json!({ "g": { "Proxy": g_val }, "n": [], "h": [] }));
    }
    let d_minus_8 = format_local_day(now as i64 - 8 * 86_400);
    write_json_atomic(
        &appstats_path,
        &json!({
            "day": d_minus_1,
            "apps": { "YouTube": 12345 },
            "apps_up": { "YouTube": 2345 },
            "apps_dn": { "YouTube": 10000 },
            "apps_4w": { "YouTube": [0, 0, 10000, 2345] },
            "dev": { "192.168.1.50": { "YouTube": 12345 } },
            "dev_up": { "192.168.1.50": { "YouTube": 2345 } },
            "dev_dn": { "192.168.1.50": { "YouTube": 10000 } },
            "dev_4w": { "192.168.1.50": { "YouTube": [0, 0, 10000, 2345] } },
            "low": { "GuessApp": 50 },
            "proxy": { "Proxy": 12345 },
            "node": [],
            "ph": { "legacy.example": { "b": 100, "n": "HK-01", "g": "Proxy" } },
            "pdays": Value::Object(pdays_seed),
            "hist": {
                d_minus_4.clone(): { "apps": { "Old": 1 } },
                d_minus_3.clone(): { "apps": { "Mid": 2 } },
                d_minus_2.clone(): { "apps": { "Prev": 3 } }
            }
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    disp.flush_appstats_and_devapps(now, false);

    let st = serde_json::to_value(
        disp.load_ledger_merged_range(&today, None, None),
    )
    .unwrap();
    assert_eq!(st["v"], json!(2));
    assert_eq!(st["day"], json!(today));
    assert!(st.get("apps").is_none() && st.get("hist").is_none());
    let days = st["days"].as_object().unwrap();
    // app_days=3 keeps the 3 newest days; oldest (d_minus_4) is pruned.
    assert_eq!(days.len(), 3);
    assert!(!days.contains_key(&d_minus_4));
    assert!(days.contains_key(&d_minus_3));
    assert!(days.contains_key(&d_minus_2));
    assert!(days.contains_key(&d_minus_1));
    let archived = &days[&d_minus_1]["daily"]["192.168.1.50"]["YouTube"];
    assert_eq!(archived["b"], json!(12345));
    assert_eq!(archived["u"], json!(2345));
    assert_eq!(archived["d"], json!(10000));
    assert_eq!(archived["pd"], json!(10000));
    assert_eq!(archived["pu"], json!(2345));
    assert_eq!(days[&d_minus_1]["low"]["GuessApp"], json!(50));

    // Legacy string host ledger normalized + pdays pruned to ledger_days=7.
    assert_eq!(st["ph"]["legacy.example"]["n"]["HK-01"], json!(100));
    assert_eq!(st["ph"]["legacy.example"]["g"]["Proxy"], json!(100));
    let pdays = st["pdays"].as_object().unwrap();
    assert_eq!(pdays.len(), 7);
    assert!(!pdays.contains_key(&d_minus_8));
    assert!(pdays.contains_key(&d_minus_3));
    assert!(pdays.contains_key(&d_minus_1));
}

#[tokio::test]
async fn test_appstats_ledger_caps_and_readonly_shadow_passive() {
    let dir = TestDir::new("appstats-caps");
    let now = now_unix_secs();
    let today = format_local_day(now as i64);

    let mut doc = AppLedgerDoc::new_v2(&today);
    for i in 0..2050usize {
        let host = format!("h{i:04}.example.com");
        let b = (i as u64) + 1;
        doc.ph.entry(host.clone()).or_default().add(b, Some("HK-01"), "Proxy");
        if i < 450 {
            doc.pdays
                .entry(today.clone())
                .or_default()
                .h
                .entry(host)
                .or_default()
                .add(b, Some("HK-01"), "Proxy");
        }
    }
    assert!(doc.apply_retention(
        &today, 35, 35, 7, APPSTATS_PH_CAP, APPSTATS_PH_KEEP,
        APPSTATS_PDAY_H_CAP, APPSTATS_PDAY_H_KEEP,
    ));
    assert_eq!(doc.ph.len(), APPSTATS_PH_KEEP);
    assert!(doc.ph.contains_key("h2049.example.com"));
    assert!(!doc.ph.contains_key("h0000.example.com"));
    assert_eq!(doc.pdays[&today].h.len(), APPSTATS_PDAY_H_KEEP);

    // Read-only shadow mode MUST never write appstats / devapps / dests.
    let ro_disp = build_test_dispatcher(&dir, true).await;
    ro_disp.record_app_flow_deltas(
        now,
        &[FlowDeltaEvent {
            dev_ip: "192.168.1.42".to_string(),
            dst_ip: "1.1.1.1".to_string(),
            domain: "ro.example.com".to_string(),
            app: "TestApp".to_string(),
            up: 100,
            dn: 200,
            is_proxy: true,
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
        }],
    );
    ro_disp.flush_appstats_and_devapps(now, true);
    assert!(!dir.state().join("appstats.json").exists());
    assert!(!dir.tmp().join("zora-appstats.json").exists());
    assert!(!dir.tmp().join("zora-devapps.json").exists());
    assert!(!dir.tmp().join("zora-app-dests.json").exists());
}

#[tokio::test]
async fn test_timeslice_archive_3600s_throttle_and_safety_valve() {
    let dir = TestDir::new("timeslice-archive-throttle");
    write_json_atomic(
        &dir.state().join("storage_policy.json"),
        &json!({ "timeslice_1m_hours": 6, "timeslice_archive_days": 7 }),
        0o644,
    )
    .unwrap();
    let disp = build_test_dispatcher(&dir, false).await;

    let t0 = (now_unix_secs() / 60) * 60;
    let push_minutes = |start_min: usize, count: usize| {
        let mut mring = disp.minute_slice_ring.lock().unwrap();
        for i in start_min..=(start_min + count) {
            let ts = t0 + (i as u64) * 60 + 5;
            mring.record_tick(
                &crate::timeslice::TickSnapshot {
                    ts,
                    dt_ms: 0,
                    dn_bytes: 0,
                    up_bytes: 0,
                    dn_bps: 100,
                    up_bps: 200,
                    clients: Vec::new(),
                    apps: Vec::new(),
                    flows: Vec::new(),
                    total_clients: 0,
                    total_apps: 0,
                    total_flows: 0,
                },
                None,
            );
        }
    };

    // Initial seed: 70 sealed frames (> ARCHIVE_HOT_RAM_FRAMES=60) -> first flush archives 10 frames.
    push_minutes(0, 70);
    disp.flush_timeslice_archive_if_due(t0 + 70 * 60, false);
    assert_eq!(
        disp.minute_slice_ring.lock().unwrap().len(),
        crate::timeslice::ARCHIVE_HOT_RAM_FRAMES
    );

    // 15 minutes (900s) later with 75 frames (< 120 safety valve): MUST NOT flush yet (3600s cadence).
    push_minutes(71, 15);
    let len_after_15m = disp.minute_slice_ring.lock().unwrap().len();
    assert!(len_after_15m > crate::timeslice::ARCHIVE_HOT_RAM_FRAMES);
    disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 900, false);
    assert_eq!(disp.minute_slice_ring.lock().unwrap().len(), len_after_15m);

    // 60 minutes (3600s) later: cadence due -> flushes back down to ARCHIVE_HOT_RAM_FRAMES.
    disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 3600, false);
    assert_eq!(
        disp.minute_slice_ring.lock().unwrap().len(),
        crate::timeslice::ARCHIVE_HOT_RAM_FRAMES
    );

    // Safety valve: if RAM grows past ARCHIVE_HOT_RAM_FRAMES + 60 (> 120), flushes immediately even at +300s!
    push_minutes(90, 65);
    assert!(
        disp.minute_slice_ring.lock().unwrap().len()
            > crate::timeslice::ARCHIVE_HOT_RAM_FRAMES + 60
    );
    disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 3600 + 300, false);
    assert_eq!(
        disp.minute_slice_ring.lock().unwrap().len(),
        crate::timeslice::ARCHIVE_HOT_RAM_FRAMES
    );

    // Graceful shutdown (force == true) flushes all remaining sealed frames.
    disp.flush_timeslice_archive_if_due(t0 + 70 * 60 + 3600 + 310, true);
    assert_eq!(disp.minute_slice_ring.lock().unwrap().len(), 0);
}

#[tokio::test]
async fn test_honkpoll_tick_snapshot_excludes_dormant_flows_and_uses_delta_bytes() {
    let dir = TestDir::new("honkpoll-timeslice-delta-only");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();

    let mk_honk = |id: &str,
                   src: &str,
                   sport: u16,
                   dst: &str,
                   domain: &str,
                   up: u64,
                   dn: u64,
                   is_direct: bool| HonkConnection {
        id: id.to_string(),
        src_ip: src.to_string(),
        src_port: sport,
        dst_ip: dst.to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: domain.to_string(),
        outbound: if is_direct {
            "direct".to_string()
        } else {
            "Proxy".to_string()
        },
        node: if is_direct {
            String::new()
        } else {
            "HK-01".to_string()
        },
        up,
        dn,
        is_direct,
        is_final: false,
    };

    // Baseline (t0):
    // - Dormant Apple flow with 344.5 MB lifetime bytes on 192.168.1.50
    // - Active YouTube Honk flow with 10 MB lifetime bytes on 192.168.1.42
    // - Active conntrack direct flow with 20 MB lifetime bytes on 192.168.1.42
    let dormant_cum_dn = 344_500_000u64;
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=52002 dport=443 packets=1000 bytes=2000000 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=52002 packets=2000 bytes=18000000 [ASSURED]\n",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_400u64;
    let r1 = disp.honkpoll_with_conns(
        t0,
        "honk",
        &[
            mk_honk(
                "dormant-apple",
                "192.168.1.50",
                52000,
                "17.253.144.10",
                "updates.cdn-apple.com",
                500_000,
                dormant_cum_dn,
                true,
            ),
            mk_honk(
                "active-yt",
                "192.168.1.42",
                52001,
                "142.250.190.78",
                "rr1.googlevideo.com",
                1_000_000,
                9_000_000,
                false,
            ),
        ],
    );
    assert_eq!(r1["success"], json!(true));

    // Warm poll at t0 + 2 (dt = 2):
    // - Dormant Apple flow: 0 delta bytes (still 344.5 MB cumulative!) -> MUST be excluded!
    // - Active YouTube Honk flow: +1000 up, +4000 dn -> 5000 delta bytes
    // - Active conntrack flow: +2000 up, +6000 dn -> 8000 delta bytes
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=1.1.1.1 sport=52002 dport=443 packets=1005 bytes=2002000 src=1.1.1.1 dst=192.168.1.42 sport=443 dport=52002 packets=2010 bytes=18006000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let r2 = disp.honkpoll_with_conns(
        t0 + 2,
        "honk",
        &[
            mk_honk(
                "dormant-apple",
                "192.168.1.50",
                52000,
                "17.253.144.10",
                "updates.cdn-apple.com",
                500_000,
                dormant_cum_dn,
                true,
            ),
            mk_honk(
                "active-yt",
                "192.168.1.42",
                52001,
                "142.250.190.78",
                "rr1.googlevideo.com",
                1_001_000,
                9_004_000,
                false,
            ),
        ],
    );
    assert_eq!(r2["success"], json!(true));

    {
        let ring = disp.snapshot_ring.lock().unwrap();
        let snap = ring.back().expect("2s TickSnapshot should be recorded");
        assert_eq!(snap.ts, t0 + 2);
        // Dormant 344.5 MB flow and its idle client MUST be excluded.
        assert!(
            !snap
                .flows
                .iter()
                .any(|f| f.target == "updates.cdn-apple.com" || f.src_ip == "192.168.1.50"),
            "dormant 0 B/s flow must not appear in TickSnapshot"
        );
        assert!(
            !snap.clients.iter().any(|c| c.ip == "192.168.1.50"),
            "idle client with only dormant flows must not appear in TickSnapshot"
        );

        // Exactly the 2 active flows must appear with their true 2s delta bytes (not lifetime MB).
        assert_eq!(snap.flows.len(), 2);
        let yt = snap
            .flows
            .iter()
            .find(|f| f.target == "rr1.googlevideo.com")
            .expect("active Honk flow present");
        assert_eq!(yt.dn_bps, 2000);
        assert_eq!(yt.up_bps, 500);
        assert_eq!(yt.bytes, 5000);

        let ct = snap
            .flows
            .iter()
            .find(|f| f.target == "1.1.1.1")
            .expect("active conntrack flow present");
        assert_eq!(ct.dn_bps, 3000);
        assert_eq!(ct.up_bps, 1000);
        assert_eq!(ct.bytes, 8000);

        // Active client must reflect exact summed 2s delta bytes (5000 + 8000 = 13000).
        assert_eq!(snap.clients.len(), 1);
        let c42 = &snap.clients[0];
        assert_eq!(c42.ip, "192.168.1.42");
        assert_eq!(c42.dn_bps, 5000);
        assert_eq!(c42.up_bps, 1500);
        assert_eq!(c42.bytes, 13_000);
        let apps_bytes: u64 = c42.apps.iter().map(|a| a.bytes).sum();
        assert_eq!(apps_bytes, 13_000);
    }

    // Meanwhile, active_flows_meta STILL keeps cumulative lifetime bytes for flow_log reaping.
    {
        let active = disp.active_flows_meta.lock().unwrap();
        let dormant_k4 = flow_4tuple_key("192.168.1.50", 52000, "17.253.144.10", 443);
        let meta = active
            .get(&dormant_k4)
            .expect("dormant flow must stay tracked in active_flows_meta");
        assert_eq!(meta.dn, dormant_cum_dn);
        assert_eq!(meta.up, 500_000);
    }
}

#[tokio::test]
async fn test_adaptive_memory_watermark_limits_cooldown_and_no_thrash() {
    let dir = TestDir::new("adaptive-watermark");
    write_json_atomic(
        &dir.state().join("domains.json"),
        &json!({
            "enabled": true,
            "names": { "ads.beta.test": 1 }
        }),
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let snap = disp.load_blocked_domains_snapshot();
    assert_eq!(snap.blocked.len(), 1);
    {
        let mut sring = disp.snapshot_ring.lock().unwrap();
        for i in 0..240u64 {
            sring.push_back(TickSnapshot {
                ts: 20_000 + i,
                dt_ms: 1000,
                dn_bytes: 100,
                dn_bps: 100,
                ..TickSnapshot::default()
            });
        }
        assert_eq!(sring.len(), 240);
    }

    // On 2 GB router (2048 MB -> soft=160 MiB, hard=245 MiB):
    // Normal 61-90 MiB RSS must produce 0 watermark hits.
    assert!(!disp.enforce_adaptive_memory_watermark_for(61_200, 2048, 1000));
    assert!(!disp.enforce_adaptive_memory_watermark_for(90_000, 2048, 1055));
    assert!(!disp.enforce_adaptive_memory_watermark_for(160 * 1024, 2048, 1110));

    // Crossing soft (>160 MiB) triggers once, preserving blocked_domains_cache & snapshot_ring.
    assert!(disp.enforce_adaptive_memory_watermark_for(160 * 1024 + 512, 2048, 2000));
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_some());
        assert_eq!(guard.snapshot.blocked.len(), 1);
    }
    assert_eq!(disp.snapshot_ring.lock().unwrap().len(), 240);

    // Within 120s soft cooldown -> skipped (no thrashing).
    assert!(!disp.enforce_adaptive_memory_watermark_for(165 * 1024, 2048, 2055));
    assert!(!disp.enforce_adaptive_memory_watermark_for(165 * 1024, 2048, 2119));
    // At +120s -> allowed again, still preserves blocked_domains_cache.
    assert!(disp.enforce_adaptive_memory_watermark_for(165 * 1024, 2048, 2120));
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_some());
    }

    // Crossing hard (>245 MiB) respects 60s minimum cooldown, then clears blocked_domains_cache
    // and trims snapshot_ring down to SNAPSHOT_RING_CAP (150 frames).
    assert!(!disp.enforce_adaptive_memory_watermark_for(246 * 1024, 2048, 2179));
    assert!(disp.enforce_adaptive_memory_watermark_for(246 * 1024, 2048, 2180));
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_none());
        assert!(guard.snapshot.blocked.is_empty());
    }
    assert_eq!(
        disp.snapshot_ring.lock().unwrap().len(),
        crate::timeslice::SNAPSHOT_RING_CAP
    );

    // On 256/512/1024 MB routers (soft=96 MiB), 97 MiB triggers once cooldown passes,
    // while on 4096 MB (soft=160 MiB, hard=256 MiB), 150 MiB does not trigger.
    assert!(!disp.enforce_adaptive_memory_watermark_for(150 * 1024, 4096, 3000));
    assert!(disp.enforce_adaptive_memory_watermark_for(97 * 1024, 512, 3000));
    assert!(!disp.enforce_adaptive_memory_watermark_for(97 * 1024, 256, 3060));
}

#[tokio::test]
async fn test_login_log_tmpfs_buffer_hydration_and_periodic_checkpoint() {
    let dir = TestDir::new("login-log-tmpfs-buffer");
    let flash_path = dir.state().join("login.log");
    let tmp_path = dir.tmp().join("zora-login.log");

    // Pre-seed flash login.log (without trailing newline to test clean hydration).
    write_text_atomic(
        &flash_path,
        "1700000000|ssh|success|192.168.1.10|root|boot history",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let r = disp.rpc_logevent(&json!({
        "epoch": 1_700_000_500u64,
        "kind": "web",
        "result": "failure",
        "ip": "198.51.100.42",
        "user": "admin",
        "detail": "bad pass"
    }));
    assert_eq!(r["success"], json!(true));

    // 1. Hot tmpfs buffer must be hydrated with prior flash line + new event.
    let tmp_raw = fs::read_to_string(&tmp_path).unwrap();
    let tmp_lines: Vec<&str> = tmp_raw.lines().collect();
    assert_eq!(tmp_lines.len(), 2);
    assert!(tmp_lines[0].contains("boot history"));
    assert!(tmp_lines[1].contains("198.51.100.42|admin|bad pass"));

    // 2. Flash login.log must NOT be rewritten immediately on hot append.
    let flash_before = fs::read_to_string(&flash_path).unwrap();
    assert!(!flash_before.contains("198.51.100.42"));

    // 3. Before FLASH_CHECKPOINT_SEC (900s), periodic flush is a no-op.
    let ckpt = read_json_object_fresh(&dir.tmp().join("zora-login-ckpt.json"));
    let base_ts = val_u64(ckpt.get("last_flush"));
    assert!(!disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC - 1, false));
    assert!(!fs::read_to_string(&flash_path)
        .unwrap()
        .contains("198.51.100.42"));

    // 4. Once >= 900s elapsed, periodic checkpoint flushes full superset to flash.
    assert!(disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC, false));
    let flash_after = fs::read_to_string(&flash_path).unwrap();
    assert!(flash_after.contains("boot history"));
    assert!(flash_after.contains("198.51.100.42|admin|bad pass"));

    // 5. Clean buffer does not rewrite flash again even after another 900s.
    assert!(!disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC * 2, false));

    // 6. Read-only dispatcher never flushes login.log.
    let ro_disp = build_test_dispatcher(&dir, true).await;
    assert!(!ro_disp.flush_login_log_if_due(base_ts + FLASH_CHECKPOINT_SEC * 3, true));
}

#[tokio::test]
async fn test_ringlog_gzip_checkpoint_1h_interval_and_readonly() {
    let dir = TestDir::new("ringlog-1h-gz");
    let disp = build_test_dispatcher(&dir, false).await;

    {
        let mut dlog = disp.dns_log.lock().unwrap();
        dlog.push(DnsLogEntry {
            ts: 1_700_000_100,
            client_ip: "192.168.1.50".to_string(),
            client_name: "Laptop".to_string(),
            domain: "example.com".to_string(),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: vec!["93.184.216.34".to_string()],
            source: "ebpf".to_string(),
        });
    }
    {
        let mut flog = disp.flow_log.lock().unwrap();
        flog.push(FlowLogEntry {
            ts: 1_700_000_100,
            start_ts: 1_700_000_090,
            client_ip: "192.168.1.50".to_string(),
            client_name: "Laptop".to_string(),
            domain: "example.com".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: String::new(),
            outbound: "direct".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 100,
            dn: 200,
            bytes: 300,
        });
    }

    // Before 1h (3600s) -> skipped.
    assert_eq!(disp.flush_ringlogs_gz_if_due(1800, false), (false, false));
    assert!(!dir.state().join("dns-log.jsonl.gz").exists());
    assert!(!dir.state().join("flow-log.jsonl.gz").exists());

    // At 1h (3600s) -> writes .jsonl.gz checkpoints.
    assert_eq!(disp.flush_ringlogs_gz_if_due(3600, false), (true, true));
    assert!(dir.state().join("dns-log.jsonl.gz").exists());
    assert!(dir.state().join("flow-log.jsonl.gz").exists());
    assert!(!dir.state().join("dns-log.jsonl").exists());
    assert!(!dir.state().join("flow-log.jsonl").exists());

    // Subsequent push within 1h -> skipped unless force=true.
    {
        let mut dlog = disp.dns_log.lock().unwrap();
        dlog.push(DnsLogEntry {
            ts: 1_700_000_200,
            client_ip: "192.168.1.50".to_string(),
            client_name: "Laptop".to_string(),
            domain: "forced.example.com".to_string(),
            qtype: "AAAA".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: vec![],
            source: "ebpf".to_string(),
        });
    }
    assert_eq!(disp.flush_ringlogs_gz_if_due(4500, false), (false, false));
    assert_eq!(disp.flush_ringlogs_gz_if_due(4500, true), (true, false));

    // Read-only mode never writes even with force=true.
    let ro_dir = TestDir::new("ringlog-1h-gz-ro");
    let ro_disp = build_test_dispatcher(&ro_dir, true).await;
    {
        let mut dlog = ro_disp.dns_log.lock().unwrap();
        dlog.push(DnsLogEntry {
            ts: 1_700_000_100,
            client_ip: "192.168.1.50".to_string(),
            client_name: String::new(),
            domain: "ro.example.com".to_string(),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: vec![],
            source: "ebpf".to_string(),
        });
    }
    assert_eq!(ro_disp.flush_ringlogs_gz_if_due(7200, true), (false, false));
    assert!(!ro_dir.state().join("dns-log.jsonl.gz").exists());
}

#[tokio::test]
async fn test_honkpoll_timeslice_conservation_across_multiple_odd_byte_flows() {
    let dir = TestDir::new("honkpoll-timeslice-conservation");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();

    let mk_flow = |id: &str, sport: u16, up: u64, dn: u64| HonkConnection {
        id: id.to_string(),
        src_ip: "192.168.1.77".to_string(),
        src_port: sport,
        dst_ip: "142.250.190.78".to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: "rr1.googlevideo.com".to_string(),
        outbound: "Proxy".to_string(),
        node: "HK-01".to_string(),
        up,
        dn,
        is_direct: false,
        is_final: false,
    };

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_800u64;

    // Cold baseline poll must not inject a spurious zero snapshot frame.
    disp.honkpoll_with_conns(
        t0,
        "honk",
        &[
            mk_flow("f1", 53001, 1000, 2000),
            mk_flow("f2", 53002, 1000, 2000),
            mk_flow("f3", 53003, 1000, 2000),
        ],
    );
    assert_eq!(disp.snapshot_ring.lock().unwrap().len(), 0);

    // Warm 2s poll: 3 flows each with odd delta bytes (+3 up, +5 dn -> total +9 up, +15 dn).
    // Per-flow floor division would give 3*(5/2)=6 dn_bps, 3*(3/2)=3 up_bps,
    // whereas authoritative client delta totals give 15/2=7 dn_bps, 9/2=4 up_bps,
    // matching snapshot.dn_bps (7), snapshot.up_bps (4), and client.total_bps (11) exactly.
    disp.honkpoll_with_conns(
        t0 + 2,
        "honk",
        &[
            mk_flow("f1", 53001, 1003, 2005),
            mk_flow("f2", 53002, 1003, 2005),
            mk_flow("f3", 53003, 1003, 2005),
        ],
    );

    let ring = disp.snapshot_ring.lock().unwrap();
    assert_eq!(ring.len(), 1);
    let snap = ring.back().unwrap();
    assert_eq!(snap.dn_bps, 7);
    assert_eq!(snap.up_bps, 4);
    assert_eq!(snap.clients.len(), 1);
    let c = &snap.clients[0];
    assert_eq!(c.dn_bps, snap.dn_bps);
    assert_eq!(c.up_bps, snap.up_bps);
    assert_eq!(c.dn_bps + c.up_bps, c.total_bps);
    assert_eq!(c.direct_bps + c.proxy_bps, c.total_bps);
    assert_eq!(c.bytes, 24);
    let flows_bytes: u64 = snap.flows.iter().map(|f| f.bytes).sum();
    assert_eq!(flows_bytes, c.bytes);
}

#[tokio::test]
async fn test_appstats_migrates_legacy_devapps_once_and_retires_split_file() {
    let dir = TestDir::new("appstats-migrate-devapps");
    let now = now_unix_secs();
    let today = format_local_day(now as i64);
    write_json_atomic(
        &dir.state().join("appstats.json"),
        &json!({
            "day": today,
            "apps": { "YouTube": 9000 },
            "dev": { "192.168.1.50": { "YouTube": 9000 } }
        }),
        0o644,
    )
    .unwrap();
    let legacy_tmp = dir.tmp().join("zora-devapps.json");
    write_json_atomic(
        &legacy_tmp,
        &json!({
            "days": {
                (today.clone()): {
                    "aa:bb:cc:dd:ee:50": {
                        "ip": "192.168.1.50",
                        "mac": "aa:bb:cc:dd:ee:50",
                        "apps": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 3, "last": now } },
                        "hours": {
                            "09": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 3 } }
                        }
                    }
                }
            }
        }),
        0o644,
    )
    .unwrap();
    let legacy_ckpt = dir.state().join("devapps.json");
    write_json_atomic(&legacy_ckpt, &json!({"days": {}}), 0o644).unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    disp.flush_appstats_and_devapps(now, false);

    // Unified v2 in SQLite; devapps source won for the same day (not summed with 9000).
    let st = serde_json::to_value(
        disp.load_ledger_merged_range(&today, Some(&today), Some(&today)),
    )
    .unwrap();
    assert_eq!(st["v"], json!(2));
    assert_eq!(
        st["days"][&today]["hours"]["09"]["aa:bb:cc:dd:ee:50"]["YouTube"]["b"],
        json!(2000)
    );
    assert!(st["days"][&today].get("daily").is_none());
    // Legacy JSON backups are preserved after import.
    assert!(dir.tmp().join("zora-devapps.json").exists());
    assert!(dir.state().join("devapps.json").exists());

    // Read-only RPCs serve from the unified ledger with exact conservation.
    let app = disp.rpc_appstats(&json!({"range": "today"}));
    assert_eq!(app["hourly_available"], true);
    assert_eq!(app["total_bytes"], 2000);
    let dev = disp.rpc_devapps(&json!({"ip": "192.168.1.50", "range": "today"}));
    assert_eq!(dev["total_bytes"], 2000);
    assert_eq!(dev["hours"][9]["total_bytes"], 2000);
}
#[tokio::test]
async fn test_ledger_mutating_rpc_preserves_buffered_ram_deltas() {
    let dir = TestDir::new("appstats-rpc-ram");
    let disp = build_test_dispatcher(&dir, false).await;
    let now = now_unix_secs();
    let today = format_local_day(now as i64);
    let hour_full = format_local_hour(now as i64);
    let hh = &hour_full[11..13];
    let app_tmp = disp.tmp_path("zora-appstats.json");
    let app_ckpt = disp.state_path("appstats.json");
    let dev_tmp = disp.tmp_path("zora-devapps.json");
    let dev_ckpt = disp.state_path("devapps.json");
    // Stale empty v2 on disk, while the scheduler holds a buffered RAM delta not yet flushed.
    write_json_atomic(
        &app_ckpt,
        &serde_json::to_value(AppLedgerDoc::new_v2(&today)).unwrap(),
        0o644,
    )
    .unwrap();
    let key = (disp.cfg.state_dir.clone(), disp.cfg.tmp_dir.clone());
    {
        let mut reg = appstats_registry().lock().unwrap();
        let st = reg.entry(key.clone()).or_default();
        let mut ledger = AppLedgerDoc::new_v2(&today);
        let mut macs = HashMap::new();
        macs.insert("192.168.1.10".to_string(), "aa:bb:cc:dd:ee:10".to_string());
        let ev = LedgerEvent {
            dev_ip: "192.168.1.10".to_string(),
            app: "BufferedApp".to_string(),
            up: 100,
            dn: 400,
            is_proxy: false,
            outbound: String::new(),
            node: String::new(),
            domain: String::new(),
        };
        assert!(ledger.record_batch(
            now,
            &today,
            hh,
            &hour_full,
            &[ev],
            &macs,
            6144,
        ));
        st.ledger = ledger;
        st.ledger_loaded = true;
        st.ledger_dirty = true;
        st.ledger_ckpt_dirty = true;
        st.ledger_key = LedgerDiskKey {
            app_tmp: file_stat_key(&app_tmp),
            app_ckpt: file_stat_key(&app_ckpt),
            dev_tmp: file_stat_key(&dev_tmp),
            dev_ckpt: file_stat_key(&dev_ckpt),
        };
    }

    // Mutating RPC must preserve the buffered delta while clearing proxy ledger fields.
    let pruned = disp.rpc_proxyledgerprune(&json!({"mode": "all"})).await;
    assert_eq!(pruned["success"], true);
    let st_after = serde_json::to_value(
        disp.load_ledger_merged_range(&today, Some(&today), Some(&today)),
    )
    .unwrap();
    let row = &st_after["days"][&today]["hours"][hh]["aa:bb:cc:dd:ee:10"]["BufferedApp"];
    assert_eq!(row["b"], json!(500));
    assert_eq!(row["u"], json!(100));
    assert_eq!(row["d"], json!(400));

    // A subsequent scheduler checkpoint/flush must keep the buffered delta (no stale overwrite).
    disp.flush_appstats_and_devapps(now + 20, true);
    let st_flushed = serde_json::to_value(
        disp.load_ledger_merged_range(&today, Some(&today), Some(&today)),
    )
    .unwrap();
    let row_flushed =
        &st_flushed["days"][&today]["hours"][hh]["aa:bb:cc:dd:ee:10"]["BufferedApp"];
    assert_eq!(row_flushed["b"], json!(500));
    assert!(app_ckpt.exists());
}

#[tokio::test]
async fn test_honkpoll_pure_ram_zero_seen_ct_wan_tmpfs_writes() {
    let dir = TestDir::new("honkpoll-pure-ram");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=4000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=16000 [ASSURED]\n",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    let mk = |up: u64, dn: u64| HonkConnection {
        id: "h1".to_string(),
        src_ip: "192.168.1.42".to_string(),
        src_port: 51001,
        dst_ip: "8.8.8.8".to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: "example.com".to_string(),
        outbound: "Proxy".to_string(),
        node: "HK-01".to_string(),
        up,
        dn,
        is_direct: false,
        is_final: false,
    };

    assert_eq!(
        disp.honkpoll_with_conns(t0, "honk", &[mk(100, 400)])["success"],
        json!(true)
    );
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=6000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=24000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    assert_eq!(
        disp.honkpoll_with_conns(t0 + 2, "honk", &[mk(300, 1400)])["success"],
        json!(true)
    );

    // Legacy per-tick baseline files must never be written by the hot path.
    assert!(!dir.tmp().join("zora-honk-seen.json").exists());
    assert!(!dir.tmp().join("zora-traffic-ct.json").exists());
    assert!(!dir.tmp().join("zora-traffic-wan.json").exists());
    // Throttled live snapshot is still mirrored for external inspectors.
    assert!(dir.tmp().join("zora-traffic-live.json").exists());

    let ram = disp.traffic_ram.lock().unwrap();
    assert_eq!(ram.seen.len(), 1);
    assert!(!ram.ct.is_empty());
    assert!(ram.wan.is_some());
    assert_eq!(ram.live.ring.len(), 1);
    assert_eq!(ram.live.ring[0].bdu, Some(2000));
    assert_eq!(ram.live.ring[0].bdd, Some(8000));
    assert_eq!(ram.live.ring[0].bpu, Some(200));
    assert_eq!(ram.live.ring[0].bpd, Some(1000));
}

#[tokio::test]
async fn test_honkpoll_mixed_1s_2s_1s_byte_conservation_and_exact_dt() {
    let dir = TestDir::new("honkpoll-mixed-dt");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    let ct_file = dir.tmp().join("nf_conntrack");
    let write_ct = |up: u64, dn: u64| {
        write_text_atomic(
            &ct_file,
            &format!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes={up} src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes={dn} [ASSURED]\n"
            ),
            0o644,
        )
        .unwrap();
    };
    write_ct(1000, 4000);

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64; // aligned to minute boundary
    let base_ms = t0 * 1000;

    // Cold baseline at t0.
    assert_eq!(
        disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[])["success"],
        json!(true)
    );

    // 1s interval: +1000/+4000 -> 1000/4000 B/s
    write_ct(2000, 8000);
    disp.honkpoll_with_conns_at(t0 + 1, base_ms + 1000, "honk", &[]);
    {
        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.live.dt_ms, 1000);
        let p = &ram.live.ring[0];
        assert_eq!(p.ts, t0 + 1);
        assert_eq!(p.dt_ms, Some(1000));
        assert_eq!(p.bdu, Some(1000));
        assert_eq!(p.bdd, Some(4000));
        assert_eq!(p.du, 1000);
        assert_eq!(p.dd, 4000);
    }

    // 2s interval: +3000/+8000 -> 1500/4000 B/s
    write_ct(5000, 16000);
    disp.honkpoll_with_conns_at(t0 + 3, base_ms + 3000, "honk", &[]);
    {
        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.live.dt_ms, 2000);
        let p = &ram.live.ring[1];
        assert_eq!(p.ts, t0 + 3);
        assert_eq!(p.dt_ms, Some(2000));
        assert_eq!(p.bdu, Some(3000));
        assert_eq!(p.bdd, Some(8000));
        assert_eq!(p.du, 1500);
        assert_eq!(p.dd, 4000);
    }

    // Back to 1s interval: +500/+2000 -> 500/2000 B/s
    write_ct(5500, 18000);
    disp.honkpoll_with_conns_at(t0 + 4, base_ms + 4000, "honk", &[]);
    {
        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.live.dt_ms, 1000);
        assert_eq!(ram.live.ring.len(), 3);
        let p = &ram.live.ring[2];
        assert_eq!(p.ts, t0 + 4);
        assert_eq!(p.dt_ms, Some(1000));
        assert_eq!(p.bdu, Some(500));
        assert_eq!(p.bdd, Some(2000));
        assert_eq!(p.du, 500);
        assert_eq!(p.dd, 2000);
        let sum_du: u64 = ram
            .live
            .ring
            .iter()
            .map(|p| p.bdu.unwrap_or(0))
            .sum();
        let sum_dd: u64 = ram
            .live
            .ring
            .iter()
            .map(|p| p.bdd.unwrap_or(0))
            .sum();
        assert_eq!(sum_du, 4500);
        assert_eq!(sum_dd, 14000);
    }

    // RRD mincur + hourly/daily history must conserve the exact same bytes.
    let mincur = read_json_object_fresh(&dir.tmp().join("zora-traffic-mincur.json"));
    assert_eq!(mincur["du"], json!(4500));
    assert_eq!(mincur["dd"], json!(14000));
    let hist = read_json_object_fresh(&dir.tmp().join("zora-traffic-hist.json"));
    let day = format_local_day((t0 + 4) as i64);
    assert_eq!(hist["days"][&day]["du"], json!(4500));
    assert_eq!(hist["days"][&day]["dd"], json!(14000));
    assert_eq!(
        hist["days"][&day]["dev"]["192.168.1.42"],
        json!([4500, 14000, 0, 0])
    );

    // Unified app ledger deltas must also conserve exact bytes across cadence transitions.
    disp.sched_flush_checkpoints(true).await;
    let app_doc = disp.load_ledger_merged_range(&day, Some(&day), Some(&day));
    let day_rows = app_doc.days[&day].device_rows();
    let ledger_total: u64 = day_rows
        .values()
        .flat_map(|m| m.values())
        .map(|r| r.b)
        .sum();
    assert_eq!(ledger_total, 4500 + 14000);
}

#[tokio::test]
async fn test_on_demand_1s_ttl_expiry_falls_back_to_2s() {
    let dir = TestDir::new("live-1s-ttl");
    let disp = build_test_dispatcher(&dir, false).await;

    disp.note_1s_demand_at(1_000);
    assert!(disp.is_1s_demand_active_at(1_000));
    assert_eq!(disp.active_live_sample_sec_at(1_000), 1);
    assert!(disp.is_1s_demand_active_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS));
    assert_eq!(
        disp.active_live_sample_sec_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS),
        1
    );
    assert!(
        !disp.is_1s_demand_active_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS + 1)
    );
    assert_eq!(
        disp.active_live_sample_sec_at(1_000 + crate::rpc::LIVE_1S_DEMAND_TTL_MS + 1),
        2
    );
}

#[tokio::test]
async fn test_rpc_trafficlive_serves_ram_before_snapshot_flush_and_reports_cadence() {
    let dir = TestDir::new("trafficlive-ram");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    let ct_file = dir.tmp().join("nf_conntrack");
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=4000 [ASSURED]\n",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    let base_ms = t0 * 1000;
    // Cold poll writes the initial snapshot at t0.
    disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);
    // Warm 1s poll updates RAM only (snapshot throttle is 2s).
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=2000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=8000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    disp.honkpoll_with_conns_at(t0 + 1, base_ms + 1000, "honk", &[]);

    let disk_live = read_json_object_fresh(&dir.tmp().join("zora-traffic-live.json"));
    assert_eq!(disk_live["ts"], json!(t0), "1s tick must not flush live snapshot");
    assert!(disk_live.get("ring").and_then(Value::as_array).is_none_or(|a| a.is_empty()));

    let tl = zora_api::RpcDispatcher::dispatch(
        disp.as_ref(),
        "trafficlive",
        json!({ "range": "today" }),
    )
    .await
    .unwrap();
    assert_eq!(tl["sample_ts"], json!(t0 + 1));
    assert_eq!(tl["dt_ms"], json!(1000));
    assert_eq!(tl["sample_sec"], json!(2));
    let ring = tl["live_ring"].as_array().unwrap();
    assert_eq!(ring.len(), 1);
    assert_eq!(ring[0]["ts"], json!(t0 + 1));
    assert_eq!(ring[0]["bdu"], json!(1000));
    assert_eq!(ring[0]["bdd"], json!(4000));

    // Requesting want_1s bumps demand and reports active 1s cadence truthfully.
    let tl1 = zora_api::RpcDispatcher::dispatch(
        disp.as_ref(),
        "trafficlive",
        json!({ "range": "today", "want_1s": "1" }),
    )
    .await
    .unwrap();
    assert_eq!(tl1["sample_sec"], json!(1));
    let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
        .await
        .unwrap();
    assert_eq!(caps["supports_1s_sampling"], json!(true));
    assert_eq!(caps["live_sample_sec"], json!(1));
    assert!(zora_api::RpcDispatcher::wants_1s_broadcast(disp.as_ref()));
}

#[tokio::test]
async fn test_honkpoll_cold_start_seeds_fresh_live_snapshot_into_ram() {
    let dir = TestDir::new("honkpoll-seed");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    let now = now_unix_secs();
    let seed = json!({
        "ts": now,
        "dt": 2,
        "dt_ms": 2000,
        "bps": { "192.168.1.42": { "du": 100, "dd": 200, "pu": 0, "pd": 0 } },
        "conns": { "192.168.1.42": 3 },
        "direct_conns": { "192.168.1.42": 3 },
        "proxy_conns": {},
        "capped": {},
        "ring": [
            { "ts": now - 4, "dt": 2, "dt_ms": 2000, "du": 10, "dd": 20, "pu": 0, "pd": 0, "bdu": 20, "bdd": 40, "bpu": 0, "bpd": 0 },
            { "ts": now - 2, "dt": 2, "dt_ms": 2000, "du": 15, "dd": 30, "pu": 0, "pd": 0, "bdu": 30, "bdd": 60, "bpu": 0, "bpd": 0 }
        ]
    });
    write_json_atomic(
        &dir.tmp().join("zora-traffic-live.json"),
        &seed,
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;
    let tl = zora_api::RpcDispatcher::dispatch(
        disp.as_ref(),
        "trafficlive",
        json!({ "range": "today" }),
    )
    .await
    .unwrap();
    assert_eq!(tl["sample_ts"], json!(now));
    assert_eq!(tl["live_ring"].as_array().unwrap().len(), 2);
    let dev = tl["devices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["ip"] == "192.168.1.42")
        .expect("seeded device row");
    assert_eq!(dev["up_bps"], json!(100));
    assert_eq!(dev["dn_bps"], json!(200));
    assert_eq!(dev["conns"], json!(3));

    // A cold baseline poll after restart must preserve the seeded ring curve.
    disp.honkpoll_with_conns(now, "honk", &[]);
    let live = disp.current_live_traffic();
    assert_eq!(live.ring.len(), 2);
    assert_eq!(live.ring[0].ts, now - 4);
    assert_eq!(live.ring[1].ts, now - 2);
}

#[tokio::test]
async fn test_capabilities_read_only_reports_no_1s_sampling() {
    let dir = TestDir::new("caps-readonly-1s");
    let disp = build_test_dispatcher(&dir, true).await;
    let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
        .await
        .unwrap();
    assert_eq!(caps["success"], json!(true));
    assert_eq!(caps["supports_1s_sampling"], json!(false));
    assert_eq!(caps["live_sample_sec"], json!(2));
    disp.note_1s_demand_at(1_000);
    assert!(!zora_api::RpcDispatcher::wants_1s_broadcast(disp.as_ref()));
}

#[tokio::test]
async fn test_honkpoll_45s_gap_uses_real_dt_no_rate_spike() {
    let dir = TestDir::new("honkpoll-45s-gap");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    let ct_file = dir.tmp().join("nf_conntrack");
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=4000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    let base_ms = t0 * 1000;
    disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);

    // A 45s stall accumulates +4500 up / +9000 dn -> true rate is 100/200 B/s,
    // NOT 2250/4500 B/s (22.5x spike from dividing by fallback 2000ms).
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=20 bytes=5500 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=40 bytes=13000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    disp.honkpoll_with_conns_at(t0 + 45, base_ms + 45_000, "honk", &[]);

    let ram = disp.traffic_ram.lock().unwrap();
    assert_eq!(ram.live.dt_ms, 45_000);
    assert_eq!(ram.live.dt, 45);
    let p = &ram.live.ring[0];
    assert_eq!(p.ts, t0 + 45);
    assert_eq!(p.dt_ms, Some(45_000));
    assert_eq!(p.bdu, Some(4500));
    assert_eq!(p.bdd, Some(9000));
    assert_eq!(p.du, 100);
    assert_eq!(p.dd, 200);
    assert_eq!(ram.live.bps["192.168.1.42"].0.as_ref().unwrap().du, 100);
    assert_eq!(ram.live.bps["192.168.1.42"].0.as_ref().unwrap().dd, 200);
}

#[tokio::test]
async fn test_trafficreset_forces_next_poll_cold_start_and_clears_flow_state() {
    let dir = TestDir::new("trafficreset-cold-start");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    let ct_file = dir.tmp().join("nf_conntrack");
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=10000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=40000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = 1_700_000_100u64;
    let base_ms = t0 * 1000;
    disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);

    // Warm poll populates flow_rates_2s, pending flow memory, and RRD history.
    let mk_honk = |up: u64, dn: u64| HonkConnection {
        id: "h1".to_string(),
        src_ip: "192.168.1.42".to_string(),
        src_port: 51001,
        dst_ip: "8.8.8.8".to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: "example.com".to_string(),
        outbound: "Proxy".to_string(),
        node: "HK-01".to_string(),
        up,
        dn,
        is_direct: false,
        is_final: false,
    };
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=20 bytes=15000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=40 bytes=60000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    disp.honkpoll_with_conns_at(t0 + 2, base_ms + 2000, "honk", &[mk_honk(100, 400)]);
    assert!(!disp.flow_rates_2s.lock().unwrap().is_empty());
    assert!(!disp.honk_pending_mem.lock().unwrap().is_empty());
    // Seed a legacy seen file to verify trafficreset removes it too.
    write_json_atomic(
        &dir.tmp().join("zora-honk-seen.json"),
        &json!({ "h1": { "u": 100, "d": 400, "t": t0 } }),
        0o644,
    )
    .unwrap();

    let reset = disp.rpc_trafficreset().await;
    assert_eq!(reset["success"], json!(true));
    assert!(disp.flow_rates_2s.lock().unwrap().is_empty());
    assert!(disp.honk_pending_mem.lock().unwrap().is_empty());
    assert!(!dir.tmp().join("zora-honk-seen.json").exists());

    // Next poll after reset MUST be a cold baseline: new cumulative bytes are not credited.
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=100 bytes=100000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=200 bytes=400000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    disp.honkpoll_with_conns_at(t0 + 4, base_ms + 4000, "honk", &[mk_honk(5100, 20400)]);
    {
        let ram = disp.traffic_ram.lock().unwrap();
        assert!(ram.live.ring.is_empty(), "cold poll after reset must not emit a ring point");
        assert!(ram.live.bps.is_empty());
    }
    let hist = read_json_object_fresh(&dir.tmp().join("zora-traffic-hist.json"));
    assert!(hist
        .get("days")
        .and_then(Value::as_object)
        .is_none_or(|d| d.is_empty()));

    // Following warm poll credits only the new increment over the real 2s dt (no spike).
    write_text_atomic(
        &ct_file,
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=110 bytes=102000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=220 bytes=404000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    disp.honkpoll_with_conns_at(
        t0 + 6,
        base_ms + 6000,
        "honk",
        &[mk_honk(5300, 20800)],
    );
    let ram = disp.traffic_ram.lock().unwrap();
    assert_eq!(ram.live.ring.len(), 1);
    let p = &ram.live.ring[0];
    assert_eq!(p.dt_ms, Some(2000));
    assert_eq!(p.bdu, Some(2000));
    assert_eq!(p.bdd, Some(4000));
    assert_eq!(p.du, 1000);
    assert_eq!(p.dd, 2000);
}

#[tokio::test]
async fn test_current_live_traffic_rejects_stale_disk_seed_and_normalizes_fresh_dt() {
    let dir = TestDir::new("trafficlive-stale-seed");
    let now = now_unix_secs();
    let stale_path = dir.tmp().join("zora-traffic-live.json");
    write_json_atomic(
        &stale_path,
        &json!({
            "ts": now.saturating_sub(121),
            "dt": 2,
            "bps": { "192.168.1.42": { "du": 999, "dd": 999, "pu": 0, "pd": 0 } },
            "conns": { "192.168.1.42": 9 },
            "ring": [{ "ts": now.saturating_sub(121), "du": 1, "dd": 1, "pu": 0, "pd": 0 }]
        }),
        0o644,
    )
    .unwrap();
    let disp = build_test_dispatcher(&dir, false).await;
    let live = disp.current_live_traffic();
    assert_eq!(live.ts, 0, "stale (>120s) lazy disk seed must be rejected");
    assert!(live.bps.is_empty() && live.conns.is_empty() && live.ring.is_empty());

    // Fresh legacy snapshot without dt_ms normalizes dt -> dt_ms for 2s cadence.
    write_json_atomic(
        &stale_path,
        &json!({
            "ts": now,
            "dt": 2,
            "bps": {},
            "conns": {},
            "ring": []
        }),
        0o644,
    )
    .unwrap();
    let live2 = disp.current_live_traffic();
    assert_eq!(live2.ts, now);
    assert_eq!(live2.dt, 2);
    assert_eq!(live2.dt_ms, 2000);
}

#[tokio::test]
async fn test_history_db_readonly_never_creates_and_storagestatus_reports_wal_files() {
    let ro_dir = TestDir::new("history-db-readonly");
    let ro = build_test_dispatcher(&ro_dir, true).await;
    assert!(!ro_dir.state().join("history.db").exists());
    let _ = ro.rpc_storagestatus();
    let _ = ro.rpc_appstats(&json!({"range": "today"}));
    assert!(
        !ro_dir.state().join("history.db").exists(),
        "read_only mode must never create history.db"
    );

    let dir = TestDir::new("history-db-storage");
    let disp = build_test_dispatcher(&dir, false).await;
    assert!(dir.state().join("history.db").exists());
    // Ensure WAL has a pending frame for truthful multi-file reporting.
    write_text_atomic(
        &dir.state().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=10 bytes=1000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=20 bytes=4000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let _ = disp.honkpoll_with_conns(1_700_000_100, "honk", &[]);
    write_text_atomic(
        &dir.tmp().join("nf_conntrack"),
        "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=51234 dport=443 packets=15 bytes=2000 src=93.184.216.34 dst=192.168.1.42 sport=443 dport=51234 packets=30 bytes=8000 [ASSURED]\n",
        0o644,
    )
    .unwrap();
    let _ = disp.honkpoll_with_conns(1_700_000_102, "honk", &[]);
    disp.flush_history_db(1_700_000_102, true);

    let res = disp.rpc_storagestatus();
    let item = res["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "history_db")
        .expect("history_db storage item");
    let actual: u64 = crate::history_db::history_db_paths(&dir.state())
        .iter()
        .map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))
        .sum();
    assert!(actual > 0);
    assert_eq!(item["flash_bytes"], json!(actual));
    assert_eq!(item["bytes"], json!(actual));
    let logs_bytes = res["logs_db_bytes"].as_u64().unwrap();
    assert_eq!(res["flash_total_bytes"].as_u64().unwrap(), actual + logs_bytes);
}

#[tokio::test]
async fn test_honkpoll_preserves_live_capped_and_serializes_concurrent_polls() {
    let dir = TestDir::new("honkpoll-capped-and-lock");
    let disp = Arc::new(build_test_dispatcher(&dir, false).await);
    let t0 = now_unix_secs();
    let base_ms = 50_000u64;

    // Initial cold baseline poll.
    let r0 = disp.honkpoll_with_conns_at(t0, base_ms, "honk", &[]);
    assert_eq!(r0["success"], json!(true));

    // Populate capped clients via replace_live_capped_set and verify honkpoll_with_conns_at preserves them.
    let mut capped = std::collections::BTreeSet::new();
    capped.insert("192.168.1.42".to_string());
    capped.insert("192.168.1.99".to_string());
    assert!(disp.replace_live_capped_set(&capped));

    let r1 = disp.honkpoll_with_conns_at(t0 + 1, base_ms + 1000, "honk", &[]);
    assert_eq!(r1["success"], json!(true));
    let live1 = disp.current_live_traffic();
    assert_eq!(live1.capped.get("192.168.1.42"), Some(&true));
    assert_eq!(live1.capped.get("192.168.1.99"), Some(&true));
    assert_eq!(live1.capped.len(), 2);

    // Remove one IP via clear_live_capped_ip and verify subsequent honkpoll preserves the removal.
    disp.clear_live_capped_ip("192.168.1.42");
    let r2 = disp.honkpoll_with_conns_at(t0 + 2, base_ms + 2000, "honk", &[]);
    assert_eq!(r2["success"], json!(true));
    let live2 = disp.current_live_traffic();
    assert!(!live2.capped.contains_key("192.168.1.42"));
    assert_eq!(live2.capped.get("192.168.1.99"), Some(&true));
    assert_eq!(live2.capped.len(), 1);

    // Verify honkpoll_lock serializes rpc_honkpoll: while the lock is held, rpc_honkpoll waits
    // rather than racing on traffic_ram baselines, and succeeds cleanly once released.
    let guard = disp.honkpoll_lock.lock().await;
    let disp_bg = Arc::clone(&disp);
    let handle = tokio::spawn(async move { disp_bg.rpc_honkpoll().await });
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert!(
        !handle.is_finished(),
        "rpc_honkpoll must wait on honkpoll_lock instead of racing"
    );
    drop(guard);
    let res = handle.await.unwrap();
    assert_eq!(res["success"], json!(true));
    let live3 = disp.current_live_traffic();
    assert_eq!(live3.capped.get("192.168.1.99"), Some(&true));
}


#[tokio::test]
async fn test_sqlite_only_zero_json_history_rewrites_across_checkpoints_and_mutations() {
    let dir = TestDir::new("sqlite-only-no-json");
    let now = now_unix_secs();
    let today = format_local_day(now as i64);
    let hour = format_local_hour(now as i64);
    let hh = &hour[11..13];
    let mac = "aa:bb:cc:dd:ee:10";
    let appstats = json!({
        "v": 2, "day": today, "updated": now,
        "days": {
            today.clone(): {
                "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                "hours": { hh: { mac: { "VideoApp": { "b": 500, "u": 50, "d": 450, "dd": 450, "du": 50, "m": 1 } } } }
            }
        },
        "proxy": {"Proxy": 4000}, "node": {"HK-01": 4000},
        "ph": {"video.example.com": {"b": 4000, "g": {"Proxy": 4000}, "n": {"HK-01": 4000}}},
        "pdays": { today.clone(): {"g": {"Proxy": 4000}, "n": {"HK-01": 4000}, "h": {"video.example.com": {"b": 4000, "g": {"Proxy": 4000}, "n": {"HK-01": 4000}}}} },
        "_min": {"key": "", "k": 0, "devs": {}}
    });
    let files = [
        dir.state().join("appstats.json"),
        dir.state().join("traffic_history.json"),
        dir.state().join("traffic_mins.json"),
        dir.state().join("presence.json"),
    ];
    write_json_atomic(&files[0], &appstats, 0o644).unwrap();
    write_json_atomic(
        &files[1],
        &json!({
            "hours": { hour.clone(): {"dd": 100, "du": 10, "pd": 200, "pu": 20, "wrx": 1, "wtx": 2, "dev": {"192.168.1.10": [10, 100, 20, 200]}} },
            "days": { today.clone(): {"dd": 100, "du": 10, "pd": 200, "pu": 20, "wrx": 1, "wtx": 2, "dev": {"192.168.1.10": [10, 100, 20, 200]}} }
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &files[2],
        &json!({"v": 1, "last_flush": now, "pts": [[(now / 60 * 60) as i64, 10, 100, 20, 200]]}),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &files[3],
        &json!({
            "created_ts": now - 100,
            "last_sample": now,
            "last_flush": now,
            "dirty": false,
            "devs": {
                mac: {"mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "Acme", "online": true,
                      "online_since": now - 100, "offline_since": 0, "last_seen": now, "first_seen": now - 3600,
                      "slots": { ((now / 900) * 900).to_string(): 2u64 }}
            },
            "events": [{"ts": now - 30, "kind": "online", "mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "Acme", "duration_s": 0, "inferred": false}]
        }),
        0o644,
    )
    .unwrap();
    let snap = |p: &PathBuf| {
        let meta = fs::metadata(p).unwrap();
        (meta.ino(), meta.mtime(), meta.mtime_nsec(), fs::read(p).unwrap())
    };
    let before: Vec<_> = files.iter().map(snap).collect();

    let disp = build_test_dispatcher(&dir, false).await;
    assert!(disp.sqlite_only_history());
    let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
        .await
        .unwrap();
    assert_eq!(caps["sqlite_only"], json!(true));
    assert_eq!(caps["history_mode"], json!("sqlite"));

    // Checkpoint, hot mutations and data recording must never rewrite legacy JSON history.
    disp.record_app_flow_deltas(
        now + 2,
        &[FlowDeltaEvent {
            dev_ip: "192.168.1.10".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            domain: "video.example.com".to_string(),
            app: "VideoApp".to_string(),
            up: 100,
            dn: 400,
            is_proxy: true,
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
        }],
    );
    disp.flush_appstats_and_devapps(now + 5, true);
    disp.sched_flush_checkpoints(true).await;
    assert_eq!(disp.rpc_proxyledgerprune(&json!({"mode": "stale"})).await["success"], true);
    assert_eq!(
        disp.rpc_storagepolicyset(&json!({"payload": {"app_days": 14}}))
            .await["success"],
        true
    );
    assert_eq!(disp.rpc_trafficreset().await["success"], true);
    let after: Vec<_> = files.iter().map(snap).collect();
    assert_eq!(before, after, "legacy JSON history files must stay byte/ino/mtime identical");
    assert!(!dir.tmp().join("zora-appstats.json").exists());
}

#[tokio::test]
async fn test_sqlite_only_clean_restart_only_history_db_serves_identical() {
    let dir = TestDir::new("sqlite-only-restart");
    let now = now_unix_secs();
    let today = format_local_day(now as i64);
    let yday = format_local_day(now as i64 - 86_400);
    let hour = format_local_hour(now as i64);
    let hh = &hour[11..13];
    let min_ts = (now / 60 * 60) as i64;
    let mac = "aa:bb:cc:dd:ee:10";
    let slot = ((now / 900) * 900).to_string();
    let appstats = json!({
        "v": 2, "day": today, "updated": now,
        "days": {
            today.clone(): {
                "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                "hours": { hh: { mac: { "VideoApp": { "b": 5000, "u": 500, "d": 4500, "dd": 4500, "du": 500, "m": 1 } } } }
            },
            yday.clone(): {
                "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                "hours": { hh: { mac: { "VideoApp": { "b": 1000, "u": 100, "d": 900, "dd": 900, "du": 100, "m": 1 } } } }
            }
        },
        "proxy": {"Proxy": 4000}, "node": {"HK-01": 4000},
        "ph": {"video.example.com": {"b": 4000, "g": {"Proxy": 4000}, "n": {"HK-01": 4000}}},
        "pdays": { today.clone(): {"g": {"Proxy": 4000}, "n": {"HK-01": 4000}, "h": {"video.example.com": {"b": 4000, "g": {"Proxy": 4000}, "n": {"HK-01": 4000}}}} },
        "_min": {"key": "", "k": 0, "devs": {}}
    });
    write_json_atomic(&dir.state().join("appstats.json"), &appstats, 0o644).unwrap();
    write_json_atomic(
        &dir.state().join("traffic_history.json"),
        &json!({
            "hours": { hour.clone(): {"dd": 300, "du": 30, "pd": 700, "pu": 70, "wrx": 1, "wtx": 2, "dev": {"192.168.1.10": [30, 300, 70, 700]}} },
            "days": { today.clone(): {"dd": 300, "du": 30, "pd": 700, "pu": 70, "wrx": 1, "wtx": 2, "dev": {"192.168.1.10": [30, 300, 70, 700]}} }
        }),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("traffic_mins.json"),
        &json!({"v": 1, "last_flush": now, "pts": [[min_ts, 30, 300, 70, 700], [min_ts - 60, 10, 100, 20, 200]]}),
        0o644,
    )
    .unwrap();
    write_json_atomic(
        &dir.state().join("presence.json"),
        &json!({
            "created_ts": now - 100,
            "last_sample": now,
            "last_flush": now,
            "dirty": false,
            "devs": {
                mac: {"mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "Acme", "online": true,
                      "online_since": now - 100, "offline_since": 0, "last_seen": now, "first_seen": now - 3600,
                      "slots": { slot: 2 }}
            },
            "events": [{"ts": now - 30, "kind": "online", "mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "Acme", "duration_s": 0, "inferred": false}]
        }),
        0o644,
    )
    .unwrap();

    let disp1 = build_test_dispatcher(&dir, false).await;
    let a1 = disp1.rpc_appstats(&json!({"range": "today"}));
    let w1 = disp1.rpc_appstats(&json!({"range": "week"}));
    let d1 = disp1.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
    let tl1 = zora_api::RpcDispatcher::dispatch(
        disp1.as_ref(),
        "trafficlive",
        json!({"range": "today"}),
    )
    .await
    .unwrap();
    let ts1 = disp1.rpc_trafficseries(&json!({"span": "3m"}));
    let ts24_1 = disp1.rpc_trafficseries(&json!({"span": "24h"}));
    let dt1 = zora_api::RpcDispatcher::dispatch(
        disp1.as_ref(),
        "devicetimeline",
        json!({}),
    )
    .await
    .unwrap();
    assert_eq!(a1["total_bytes"], json!(5000));
    assert_eq!(w1["total_bytes"], json!(6000));
    assert_eq!(d1["total_bytes"], json!(5000));
    drop(disp1);

    // Remove EVERY legacy JSON history file, leaving only history.db (+ wal/shm).
    for name in [
        "appstats.json",
        "traffic_history.json",
        "traffic_mins.json",
        "presence.json",
        "devapps.json",
    ] {
        let _ = fs::remove_file(dir.state().join(name));
    }
    for name in [
        "zora-appstats.json",
        "zora-traffic-hist.json",
        "zora-traffic-mins.json",
        "zora-traffic-mincur.json",
        "zora-presence.json",
        "zora-traffic-live.json",
    ] {
        let _ = fs::remove_file(dir.tmp().join(name));
    }
    assert!(dir.state().join("history.db").exists());

    let disp2 = build_test_dispatcher(&dir, false).await;
    let a2 = disp2.rpc_appstats(&json!({"range": "today"}));
    let w2 = disp2.rpc_appstats(&json!({"range": "week"}));
    let d2 = disp2.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}));
    let tl2 = zora_api::RpcDispatcher::dispatch(
        disp2.as_ref(),
        "trafficlive",
        json!({"range": "today"}),
    )
    .await
    .unwrap();
    let ts2 = disp2.rpc_trafficseries(&json!({"span": "3m"}));
    let ts24_2 = disp2.rpc_trafficseries(&json!({"span": "24h"}));
    let dt2 = zora_api::RpcDispatcher::dispatch(
        disp2.as_ref(),
        "devicetimeline",
        json!({}),
    )
    .await
    .unwrap();

    for (tag, r) in [("today", &a2), ("week", &w2)] {
        assert_eq!(
            r["total_bytes"],
            if tag == "today" { json!(5000) } else { json!(6000) }
        );
        assert_eq!(r["hourly_available"], json!(true));
        let apps_sum: u64 = r["apps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["bytes"].as_u64().unwrap_or(0))
            .sum();
        let devs_sum: u64 = r["dev"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["bytes"].as_u64().unwrap_or(0))
            .sum();
        assert_eq!(apps_sum, r["total_bytes"].as_u64().unwrap());
        assert_eq!(devs_sum, r["total_bytes"].as_u64().unwrap());
    }
    assert_eq!(a2["apps"], a1["apps"]);
    assert_eq!(a2["total_bytes"], a1["total_bytes"]);
    assert_eq!(w2["total_bytes"], w1["total_bytes"]);
    assert_eq!(d2["total_bytes"], d1["total_bytes"]);
    assert_eq!(d2["hours"], d1["hours"]);
    assert_eq!(tl2["daily"], tl1["daily"]);
    assert_eq!(tl2["totals"]["total_bytes"], tl1["totals"]["total_bytes"]);
    assert_eq!(tl2["series"], tl1["series"]);
    let ts_sum = |r: &Value| -> u64 {
        r["points"]
            .as_array()
            .map(|a| a.iter().map(|p| p["bytes"].as_u64().unwrap_or(0)).sum())
            .unwrap_or(0)
    };
    assert_eq!(ts2["resolution"], ts1["resolution"]);
    assert_eq!(ts_sum(&ts2), ts_sum(&ts1));
    assert_eq!(ts24_2["resolution"], ts24_1["resolution"]);
    assert_eq!(ts_sum(&ts24_2), ts_sum(&ts24_1));
    assert_eq!(dt2["devices"], dt1["devices"]);
    assert_eq!(dt2["events"], dt1["events"]);
    assert_eq!(dt2["summary"]["events_total"], dt1["summary"]["events_total"]);

    // Clean restart baseline must accumulate new deltas rather than overwrite old bytes.
    disp2.record_app_flow_deltas(
        now + 5,
        &[FlowDeltaEvent {
            dev_ip: "192.168.1.10".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            domain: "video.example.com".to_string(),
            app: "VideoApp".to_string(),
            up: 100,
            dn: 400,
            is_proxy: true,
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
        }],
    );
    let grew = disp2.rpc_appstats(&json!({"range": "today"}));
    assert_eq!(grew["total_bytes"], json!(5500));
}

#[tokio::test]
async fn test_history_db_path_validation_corrupt_self_heal_and_tier_caps() {
    let dir = TestDir::new("sqlite-only-selfheal");
    let corrupt = b"this is not a valid sqlite history db\x00\xff".to_vec();
    fs::write(dir.state().join("history.db"), &corrupt).unwrap();
    let disp = build_test_dispatcher(&dir, false).await;

    // Corrupt DB is moved aside as .corrupt.<ts>; healthy fresh DB starts.
    let backups: Vec<_> = fs::read_dir(dir.state())
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("history.db.corrupt."))
        .collect();
    assert!(!backups.is_empty(), "corrupt history.db must be quarantined");
    let backup_name = backups.iter().find(|n| !n.ends_with("-wal") && !n.ends_with("-shm")).unwrap();
    assert_eq!(fs::read(dir.state().join(backup_name)).unwrap(), corrupt);
    let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
        .await
        .unwrap();
    assert_eq!(caps["sqlite_only"], json!(true));
    assert!(matches!(
        caps["storage_tier"].as_str(),
        Some("tiny" | "balanced" | "archive")
    ));
    assert_eq!(caps["history_db_path"], json!(dir.state().join("history.db").to_string_lossy()));
    let st = disp.rpc_storagestatus();
    assert_eq!(st["sqlite_only"], json!(true));
    assert_eq!(st["history_mode"], json!("sqlite"));
    assert!(matches!(
        st["storage_tier"].as_str(),
        Some("tiny" | "balanced" | "archive")
    ));
    assert_eq!(st["history_db_path"], json!(dir.state().join("history.db").to_string_lossy()));

    // Invalid history_db_path values are rejected cleanly.
    let outside = dir.root.join("outside.db");
    fs::write(&outside, b"x").unwrap();
    let link = dir.root.join("link.db");
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    let missing_parent = dir.root.join("no-such-dir").join("history.db");
    for bad in [
        "relative/history.db".to_string(),
        "/tmp/../etc/zora-history.db".to_string(),
        "/tmp/bad\"quote.db".to_string(),
        "/tmp/bad\\slash.db".to_string(),
        "/tmp/bad\nline.db".to_string(),
        missing_parent.to_string_lossy().into_owned(),
        link.to_string_lossy().into_owned(),
        dir.state().to_string_lossy().into_owned(),
    ] {
        let res = disp
            .rpc_storagepolicyset(&json!({"payload": {"history_db_path": bad}}))
            .await;
        assert_eq!(res["success"], json!(false), "must reject bad path {bad:?}");
        assert!(
            res["error"]
                .as_str()
                .unwrap_or("")
                .contains("history_db_path"),
            "error must mention history_db_path for {bad:?}, got {res}"
        );
    }

    // Valid external path is accepted and used on next start.
    let alt_dir = dir.root.join("alt");
    fs::create_dir_all(&alt_dir).unwrap();
    let alt = alt_dir.join("history.db");
    let alt_s = alt.to_string_lossy().into_owned();
    let ok = disp
        .rpc_storagepolicyset(&json!({"payload": {"history_db_path": alt_s}}))
        .await;
    assert_eq!(ok["success"], json!(true));
    assert_eq!(ok["policy"]["history_db_path"], json!(alt_s));
    drop(disp);

    let disp2 = build_test_dispatcher(&dir, false).await;
    assert!(alt.exists(), "external history_db_path must be created on next start");
    let caps2 = zora_ubus::UbusHandler::invoke(disp2.as_ref(), "capabilities", json!({}))
        .await
        .unwrap();
    assert_eq!(caps2["history_db_path"], json!(alt_s));
    assert_eq!(caps2["sqlite_only"], json!(true));
    assert_eq!(disp2.active_history_db_path(), alt);
}

#[tokio::test]
async fn test_tiny_and_readonly_keep_full_snapshot_retention_window() {
    let ro_dir = TestDir::new("snap-window-ro");
    let ro = build_test_dispatcher(&ro_dir, true).await;
    assert!(!ro.supports_1s_sampling());
    assert_eq!(ro.snapshot_ring_limits(150), (150, 300));

    let dir = TestDir::new("snap-window-tiny");
    let disp = build_test_dispatcher(&dir, false).await;
    disp.set_storage_tier_for_test(crate::state::StorageTier::Tiny);
    assert!(!disp.supports_1s_sampling());
    assert_eq!(disp.snapshot_ring_limits(150), (150, 300));
    let base = 1_700_000_000u64;
    {
        let mut ring = disp.snapshot_ring.lock().unwrap();
        ring.clear();
        for i in 0..150u64 {
            ring.push_back(crate::timeslice::TickSnapshot {
                ts: base + i * 2,
                dt_ms: 2000,
                dn_bytes: 0,
                up_bytes: 0,
                dn_bps: 1,
                up_bps: 1,
                clients: Vec::new(),
                apps: Vec::new(),
                flows: Vec::new(),
                total_clients: 0,
                total_apps: 0,
                total_flows: 0,
            });
        }
    }
    let res = disp
        .rpc_storagepolicyset(&json!({"payload": {"app_days": 7}}))
        .await;
    assert_eq!(res["success"], true);
    let ring = disp.snapshot_ring.lock().unwrap();
    assert_eq!(ring.len(), 150, "tiny tier must keep 1x ring (no 2x expansion)");
    assert_eq!(ring.front().unwrap().ts, base, "full 300s window must be retained");
}

#[tokio::test]
async fn test_history_db_path_live_migration_preserves_history_across_reopen_and_restart() {
    let dir = TestDir::new("history-migrate");
    let now = now_unix_secs();
    let mac = "aa:bb:cc:dd:ee:10";
    let disp = build_test_dispatcher(&dir, false).await;
    disp.record_app_flow_deltas(
        now,
        &[FlowDeltaEvent {
            dev_ip: "192.168.1.10".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            domain: "video.example.com".to_string(),
            app: "VideoApp".to_string(),
            up: 100,
            dn: 400,
            is_proxy: true,
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
        }],
    );
    write_json_atomic(
        &dir.tmp().join("zora-presence.json"),
        &json!({
            "created_ts": now - 10,
            "last_sample": now,
            "last_flush": now,
            "dirty": false,
            "devs": {
                mac: {"mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "Acme", "online": true,
                      "online_since": now - 10, "offline_since": 0, "last_seen": now, "first_seen": now - 100,
                      "slots": { ((now / 900) * 900).to_string(): 2u64 }}
            },
            "events": [{"ts": now - 5, "kind": "online", "mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "Acme", "duration_s": 0, "inferred": false}]
        }),
        0o644,
    )
    .unwrap();
    disp.flush_history_db(now + 1, true);
    let old_path = disp.active_history_db_path();
    assert_eq!(old_path, dir.state().join("history.db"));
    assert_eq!(disp.rpc_appstats(&json!({"range": "today"}))["total_bytes"], json!(500));

    let bad = disp
        .rpc_storagepolicyset(&json!({"payload": {"history_db_path": "relative.db"}}))
        .await;
    assert_eq!(bad["success"], json!(false));
    assert_eq!(disp.active_history_db_path(), old_path);
    assert_eq!(disp.configured_history_db_path(), old_path);
    assert_eq!(disp.rpc_appstats(&json!({"range": "today"}))["total_bytes"], json!(500));

    let alt_dir = dir.root.join("alt");
    fs::create_dir_all(&alt_dir).unwrap();
    let alt = alt_dir.join("history.db");
    let alt_s = alt.to_string_lossy().into_owned();
    let ok = disp
        .rpc_storagepolicyset(&json!({"payload": {"history_db_path": alt_s}}))
        .await;
    assert_eq!(ok["success"], json!(true), "{ok}");
    assert_eq!(disp.active_history_db_path(), alt);
    assert_eq!(disp.configured_history_db_path(), alt);
    assert!(alt.exists(), "migrated history.db must exist immediately");
    assert_eq!(ok["storage"]["active_history_db_path"], json!(alt_s));
    assert_eq!(ok["storage"]["configured_history_db_path"], json!(alt_s));
    assert_eq!(ok["storage"]["restart_required"], json!(false));
    let caps = zora_ubus::UbusHandler::invoke(disp.as_ref(), "capabilities", json!({}))
        .await
        .unwrap();
    assert_eq!(caps["active_history_db_path"], json!(alt_s));
    assert_eq!(caps["configured_history_db_path"], json!(alt_s));
    assert_eq!(caps["restart_required"], json!(false));
    assert_eq!(disp.rpc_appstats(&json!({"range": "today"}))["total_bytes"], json!(500));
    assert_eq!(
        disp.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}))["total_bytes"],
        json!(500)
    );
    assert_eq!(
        disp.load_proxy_ledger_doc().proxy.get("Proxy").copied(),
        Some(500)
    );
    let dt = zora_api::RpcDispatcher::dispatch(disp.as_ref(), "devicetimeline", json!({}))
        .await
        .unwrap();
    assert_eq!(dt["events"].as_array().unwrap().len(), 1);
    assert!(old_path.exists(), "old DB is preserved as a safe backup");

    drop(disp);
    let disp2 = build_test_dispatcher(&dir, false).await;
    assert_eq!(disp2.active_history_db_path(), alt);
    assert_eq!(disp2.configured_history_db_path(), alt);
    assert_eq!(disp2.rpc_appstats(&json!({"range": "today"}))["total_bytes"], json!(500));
    assert_eq!(
        disp2.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}))["total_bytes"],
        json!(500)
    );
    assert_eq!(
        disp2.load_proxy_ledger_doc().proxy.get("Proxy").copied(),
        Some(500)
    );

    disp2.record_app_flow_deltas(
        now + 2,
        &[FlowDeltaEvent {
            dev_ip: "192.168.1.10".to_string(),
            dst_ip: "93.184.216.34".to_string(),
            domain: "video.example.com".to_string(),
            app: "VideoApp".to_string(),
            up: 50,
            dn: 250,
            is_proxy: true,
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
        }],
    );
    disp2.flush_history_db(now + 3, true);
    let old_wal = PathBuf::from(format!("{}-wal", old_path.display()));
    let old_shm = PathBuf::from(format!("{}-shm", old_path.display()));
    fs::write(&old_wal, b"stale-a-wal-bytes").unwrap();
    fs::write(&old_shm, b"stale-a-shm-bytes").unwrap();
    let old_s = old_path.to_string_lossy().into_owned();
    let back = disp2
        .rpc_storagepolicyset(&json!({"payload": {"history_db_path": old_s}}))
        .await;
    assert_eq!(back["success"], json!(true), "{back}");
    assert_eq!(disp2.active_history_db_path(), old_path);
    assert_eq!(disp2.configured_history_db_path(), old_path);
    assert_eq!(disp2.rpc_appstats(&json!({"range": "today"}))["total_bytes"], json!(800));
    assert_eq!(
        disp2.rpc_devapps(&json!({"ip": "192.168.1.10", "range": "today"}))["total_bytes"],
        json!(800)
    );
    let mut found_wal_backup = false;
    let mut found_shm_backup = false;
    for entry in fs::read_dir(dir.state()).unwrap().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("history.db.bak.") && name.ends_with("-wal") {
            assert_eq!(fs::read(entry.path()).unwrap(), b"stale-a-wal-bytes");
            found_wal_backup = true;
        }
        if name.starts_with("history.db.bak.") && name.ends_with("-shm") {
            assert_eq!(fs::read(entry.path()).unwrap(), b"stale-a-shm-bytes");
            found_shm_backup = true;
        }
    }
    assert!(found_wal_backup, "stale A-wal must be moved to the backup sidecar");
    assert!(found_shm_backup, "stale A-shm must be moved to the backup sidecar");
    if let Ok(bytes) = fs::read(&old_wal) {
        assert_ne!(bytes, b"stale-a-wal-bytes");
    }

    drop(disp2);
    let disp3 = build_test_dispatcher(&dir, false).await;
    assert_eq!(disp3.active_history_db_path(), old_path);
    assert_eq!(disp3.configured_history_db_path(), old_path);
    assert_eq!(disp3.rpc_appstats(&json!({"range": "today"}))["total_bytes"], json!(800));
}

#[tokio::test]
async fn test_readonly_sqlite_only_presence_falls_back_to_history_db_when_tmpfs_cold() {
    let dir = TestDir::new("readonly-presence-db");
    let now = now_unix_secs();
    let mac = "aa:bb:cc:dd:ee:20";
    write_json_atomic(
        &dir.state().join("presence.json"),
        &json!({
            "created_ts": now - 10,
            "last_sample": now,
            "last_flush": now,
            "dirty": false,
            "devs": {
                mac: {"mac": mac, "ip": "192.168.1.20", "name": "Phone", "vendor": "Acme", "online": true,
                      "online_since": now - 10, "offline_since": 0, "last_seen": now, "first_seen": now - 100,
                      "slots": { ((now / 900) * 900).to_string(): 2u64 }}
            },
            "events": [{"ts": now - 5, "kind": "online", "mac": mac, "ip": "192.168.1.20", "name": "Phone", "vendor": "Acme", "duration_s": 0, "inferred": false}]
        }),
        0o644,
    )
    .unwrap();
    let disp = build_test_dispatcher(&dir, false).await;
    disp.flush_history_db(now + 1, true);
    assert!(disp.sqlite_only_history());
    let _ = fs::remove_file(dir.tmp().join("zora-presence.json"));
    drop(disp);

    let ro = build_test_dispatcher(&dir, true).await;
    assert!(ro.sqlite_only_history());
    assert!(!dir.tmp().join("zora-presence.json").exists());
    let lite = ro.load_presence_lite().expect("db presence fallback for lite");
    assert!(lite.devs.unwrap().contains_key(mac));
    let full = ro.load_presence_full().expect("db presence fallback for full");
    assert_eq!(full.events.len(), 1);
    let dt = zora_api::RpcDispatcher::dispatch(ro.as_ref(), "devicetimeline", json!({}))
        .await
        .unwrap();
    assert_eq!(dt["events"].as_array().unwrap().len(), 1);
    assert!(dt["devices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["mac"] == json!(mac)));
}

#[tokio::test]
async fn test_ntp_jump_1970_to_2026_preserves_rates_ttls_throttles_and_bans() {
    let dir = TestDir::new("ntp_jump_56y");
    write_json_atomic(
        &dir.state().join("auto.json"),
        &json!({
            "enabled": true,
            "threshold": 3,
            "window": 600,
            "ttl": 3600,
            "ssh_password": true
        }),
        0o644,
    )
    .unwrap();
    write_text_atomic(&dir.tmp().join("nf_conntrack"), "", 0o644).unwrap();
    write_text_atomic(
        &dir.tmp().join("arp"),
        "IP address       HW type     Flags       HW address            Mask     Device\n\
192.168.1.42     0x1         0x2         aa:bb:cc:dd:ee:42     *        br-lan\n",
        0o644,
    )
    .unwrap();

    let disp = build_test_dispatcher(&dir, false).await;

    // 1. RTC-less OpenWrt boot at 1970-01-01 (wall = 100, mono = 100s).
    let wall_1970 = 100u64;
    let wall_2026 = 1_767_000_000u64; // +56 years NTP sync jump
    let wall_back = 1_766_000_000u64; // -1M seconds backward step
    let mk_conn = |up: u64, dn: u64| HonkConnection {
        id: "flow-ntp-1".to_string(),
        src_ip: "192.168.1.42".to_string(),
        src_port: 51234,
        dst_ip: "93.184.216.34".to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: "example.com".to_string(),
        outbound: "direct".to_string(),
        node: String::new(),
        up,
        dn,
        is_direct: true,
        is_final: false,
    };

    // Cold baseline poll at 1970-01-01 (mono = 100_000 ms).
    let r1 = disp.honkpoll_with_conns_at(wall_1970, 100_000, "honk", &[mk_conn(1000, 2000)]);
    assert_eq!(r1["success"], json!(true));

    // Warm poll 2s later AFTER a +56 year NTP wall-clock jump (wall = 1_767_000_000, mono = 102_000 ms).
    // Must NOT trigger cold_start, must NOT divide by +56y, must compute exact 2s rates (+2000 up / +6000 dn -> 1000/3000 B/s).
    let r2 = disp.honkpoll_with_conns_at(wall_2026, 102_000, "honk", &[mk_conn(3000, 8000)]);
    assert_eq!(r2["success"], json!(true));
    assert_eq!(r2["bytes"], json!(8000));
    {
        let rates = disp.flow_rates_2s.lock().unwrap();
        let k4 = flow_4tuple_key("192.168.1.42", 51234, "93.184.216.34", 443);
        assert_eq!(
            rates.get(&k4),
            Some(&FlowRate2s {
                up_bps: 1000,
                dn_bps: 3000,
                ts: 102,
            }),
            "2s per-flow rate must stay exact across +56y NTP wall-clock jump"
        );
    }
    // Live traffic freshness must remain true across +56y jump (monotonic).
    assert!(disp.is_live_traffic_fresh_at(wall_2026 + 5000, 104_000, 120));
    assert!(!disp.is_live_traffic_fresh_at(wall_2026, 300_000, 120));

    // Active flow must NOT be reaped across +56y jump when monotonic dt is only 2s,
    // and MUST be reaped after >= 4s monotonic idle even when wall clock steps BACKWARD (-1M sec).
    let _ = disp.honkpoll_with_conns_at(wall_back, 104_000, "honk", &[]);
    assert_eq!(disp.active_flows_meta.lock().unwrap().len(), 1);
    let _ = disp.honkpoll_with_conns_at(wall_back - 500, 106_000, "honk", &[]);
    assert_eq!(
        disp.active_flows_meta.lock().unwrap().len(),
        0,
        "idle flow must reap on monotonic >= 4s even when wall clock steps backward"
    );

    // 2. Presence sampler: online device seen at 1970 (mono=100) must NOT flap offline
    // when wall jumps +56y at mono=115 (15s < 90s offline grace).
    disp.sched_sample_presence_with_mono(wall_1970, 100, false);
    // Remove ARP entry so device is no longer seen_now.
    write_text_atomic(
        &dir.tmp().join("arp"),
        "IP address       HW type     Flags       HW address            Mask     Device\n",
        0o644,
    )
    .unwrap();
    // Within 10s monotonic throttle (mono=105) -> skipped even though wall jumped +56y.
    disp.sched_sample_presence_with_mono(wall_2026, 105, false);
    let p_throttled = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    assert_eq!(p_throttled["last_sample"], json!(wall_1970));
    // After 10s monotonic throttle (mono=115), still within 60s monotonic offline grace -> stays online.
    disp.sched_sample_presence_with_mono(wall_2026, 115, false);
    let p_after = read_json_object_fresh(&dir.tmp().join("zora-presence.json"));
    assert_eq!(
        p_after["devs"]["aa:bb:cc:dd:ee:42"]["online"],
        json!(true),
        "presence must not flap offline on +56y NTP jump within 60s monotonic grace"
    );

    // 3. Memory watermark cooldown: stays throttled for 120s monotonic across +56y wall jump,
    // and fires cleanly once mono advances >= 120s.
    assert!(disp.enforce_memory_watermark_for_limits(200_000, 100_000, 250_000, 100));
    assert!(!disp.enforce_memory_watermark_for_limits(200_000, 100_000, 250_000, 150));
    assert!(disp.enforce_memory_watermark_for_limits(200_000, 100_000, 250_000, 221));

    // 4. Brute-force sliding window + temporary ban expiry across +56y NTP jump:
    // Failures 1 & 2 happen pre-NTP (wall=100, mono=100..105); failure 3 happens post-NTP
    // (wall=1_767_000_000, mono=110). Window is monotonic so count reaches threshold=3 and auto-bans!
    let attacker = "203.0.113.77";
    let (b1, c1) = disp.sched_track_bruteforce_with_mono(wall_1970, 100, attacker, "ssh_password", "bad1");
    let (b2, c2) = disp.sched_track_bruteforce_with_mono(wall_1970 + 5, 105, attacker, "ssh_password", "bad2");
    assert!(!b1 && c1 == 1 && !b2 && c2 == 2);
    let (b3, c3) = disp.sched_track_bruteforce_with_mono(wall_2026, 110, attacker, "ssh_password", "bad3");
    assert!(b3 && c3 == 3, "brute-force sliding window must survive +56y NTP jump");

    // Now test a pre-NTP temporary auto-ban (created at wall=100, mono=200, ttl=3600 -> expires=3700).
    let attacker2 = "203.0.113.88";
    let _ = disp.sched_track_bruteforce_with_mono(wall_1970, 200, attacker2, "ssh_password", "a");
    let _ = disp.sched_track_bruteforce_with_mono(wall_1970 + 1, 201, attacker2, "ssh_password", "b");
    let (b_pre, _) = disp.sched_track_bruteforce_with_mono(wall_1970 + 2, 202, attacker2, "ssh_password", "c");
    assert!(b_pre);

    // Wall clock jumps +56 years while only 30s monotonic elapsed (mono=232 < 202+3600):
    // expire_at_with_mono MUST NOT unban attacker2 prematurely; it re-anchors `expires` instead!
    let exp_early = disp.expire_at_with_mono(wall_2026, 232).await;
    assert_eq!(exp_early["expired_ips"], json!([]));
    let ips_mid = read_json_object_fresh(&dir.state().join("blocked_ips.json"));
    assert!(
        ips_mid.contains_key(attacker2),
        "pre-NTP auto-ban must NOT expire prematurely on +56y NTP jump"
    );
    let reanchored_exp = ips_mid[attacker2]["expires"].as_u64().unwrap();
    assert_eq!(reanchored_exp, wall_2026 + (202 + 3600 - 232));

    // Once monotonic TTL elapses (mono = 202 + 3600 + 1), attacker2 expires cleanly.
    let exp_done = disp.expire_at_with_mono(reanchored_exp + 1, 202 + 3601).await;
    assert_eq!(exp_done["expired_ips"], json!([attacker2]));

    // 5. Monotonic process helpers are strictly >= 1 and non-decreasing.
    let m1 = crate::state::monotonic_ms();
    let m2 = crate::state::monotonic_ms();
    let s1 = crate::state::monotonic_secs();
    assert!(m1 >= 1 && m2 >= m1 && s1 >= 1);
}

#[tokio::test]
async fn test_openclash_fakeip_redirect_tun_and_udp_multiplex_accuracy() {
    // 1. RFC 2544 Fake-IP range boundaries (198.18.0.0/15).
    assert!(crate::state::is_private_or_special_ip("198.18.0.1"));
    assert!(crate::state::is_private_or_special_ip("198.19.255.254"));
    assert!(!crate::state::is_private_or_special_ip("198.17.255.255"));
    assert!(!crate::state::is_private_or_special_ip("198.20.0.1"));

    let dir = TestDir::new("openclash-accuracy");
    let ct_path = dir.tmp().join("nf_conntrack");
    write_text_atomic(&ct_path, "", 0o644).unwrap();
    let disp = build_test_dispatcher(&dir, false).await;

    // Seed conntrack with 5 realistic OpenClash scenarios simultaneously:
    // (a) Fake-IP + TUN/Redirect flow: LAN -> 198.18.0.12:443 (must be skipped by conntrack)
    // (b) Local REDIRECT DNAT flow: LAN -> 142.250.1.1:443 with reply src=192.168.1.1 (router IP)
    //     even when absent from Clash API (e.g. TIME_WAIT after Clash closed it) -> must be skipped
    // (c) TUN Redir-Host TCP flow with sniffer override: Clash has empty dst_ip="",
    //     conntrack has real dst=151.101.1.69:443 on same (src_ip, src_port=53001, dst_port=443)
    //     -> TCP port dedup prevents 2x counting!
    // (d) Multiplexed UDP (BitTorrent/QUIC): same client src_port=51413 sending to TWO
    //     different public peers on port 443: 8.8.8.8 (in Clash) + 1.1.1.1 (direct conntrack-only)
    //     -> BOTH must be counted with zero false drop!
    // (e) Pure direct TCP flow: LAN -> 93.184.216.34:443 (counted once as direct)
    let write_ct = |mult: u64| {
        let body = format!(
            concat!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=198.18.0.12 sport=53000 dport=443 packets=10 bytes={b_fake_u} src=198.18.0.12 dst=192.168.1.42 sport=443 dport=53000 packets=20 bytes={b_fake_d} [ASSURED]\n",
                "ipv4 2 tcp 6 120 TIME_WAIT src=192.168.1.42 dst=142.250.1.1 sport=53099 dport=443 packets=10 bytes={b_redir_u} src=192.168.1.1 dst=192.168.1.42 sport=7892 dport=53099 packets=20 bytes={b_redir_d} [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=151.101.1.69 sport=53001 dport=443 packets=10 bytes={b_tun_u} src=151.101.1.69 dst=192.168.1.42 sport=443 dport=53001 packets=20 bytes={b_tun_d} [ASSURED]\n",
                "ipv4 2 udp 17 180 src=192.168.1.42 dst=8.8.8.8 sport=51413 dport=443 packets=5 bytes={b_udp_p_u} src=8.8.8.8 dst=192.168.1.42 sport=443 dport=51413 packets=5 bytes={b_udp_p_d} [ASSURED]\n",
                "ipv4 2 udp 17 180 src=192.168.1.42 dst=1.1.1.1 sport=51413 dport=443 packets=5 bytes={b_udp_d_u} src=1.1.1.1 dst=192.168.1.42 sport=443 dport=51413 packets=5 bytes={b_udp_d_d} [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.42 dst=93.184.216.34 sport=53002 dport=443 packets=10 bytes={b_dir_u} src=93.184.216.34 dst=192.168.1.42 sport=443 dport=53002 packets=20 bytes={b_dir_d} [ASSURED]\n",
            ),
            b_fake_u = 1000 * mult,
            b_fake_d = 9000 * mult,
            b_redir_u = 2000 * mult,
            b_redir_d = 8000 * mult,
            b_tun_u = 3000 * mult,
            b_tun_d = 7000 * mult,
            b_udp_p_u = 400 * mult,
            b_udp_p_d = 600 * mult,
            b_udp_d_u = 500 * mult,
            b_udp_d_d = 1500 * mult,
            b_dir_u = 1000 * mult,
            b_dir_d = 4000 * mult,
        );
        write_text_atomic(&ct_path, &body, 0o644).unwrap();
    };

    let mk_clash_conns = |mult: u64| {
        vec![
            // Fake-IP proxied TCP flow: Clash reports real domain + empty dst_ip
            HonkConnection {
                id: "oc-fakeip".to_string(),
                src_ip: "192.168.1.42".to_string(),
                src_port: 53000,
                dst_ip: String::new(),
                dst_port: 443,
                network: "tcp".to_string(),
                domain: "www.google.com".to_string(),
                outbound: "Proxy".to_string(),
                node: "HK-01".to_string(),
                up: 1000 * mult,
                dn: 9000 * mult,
                is_direct: false,
                is_final: false,
            },
            // TUN Redir-Host TCP flow where sniffer overrode destination (empty dst_ip in Clash)
            HonkConnection {
                id: "oc-tun-sniff".to_string(),
                src_ip: "192.168.1.42".to_string(),
                src_port: 53001,
                dst_ip: String::new(),
                dst_port: 443,
                network: "tcp".to_string(),
                domain: "github.com".to_string(),
                outbound: "Proxy".to_string(),
                node: "HK-01".to_string(),
                up: 3000 * mult,
                dn: 7000 * mult,
                is_direct: false,
                is_final: false,
            },
            // Multiplexed UDP peer #1 via proxy (real dst_ip present)
            HonkConnection {
                id: "oc-udp-1".to_string(),
                src_ip: "192.168.1.42".to_string(),
                src_port: 51413,
                dst_ip: "8.8.8.8".to_string(),
                dst_port: 443,
                network: "udp".to_string(),
                domain: "dns.google".to_string(),
                outbound: "Proxy".to_string(),
                node: "HK-01".to_string(),
                up: 400 * mult,
                dn: 600 * mult,
                is_direct: false,
                is_final: false,
            },
            // OpenClash ad-block policy group with leaf node REJECT -> non-proxy!
            HonkConnection {
                id: "oc-reject".to_string(),
                src_ip: "192.168.1.42".to_string(),
                src_port: 53005,
                dst_ip: String::new(),
                dst_port: 443,
                network: "tcp".to_string(),
                domain: "ads.example.com".to_string(),
                outbound: "AdBlock".to_string(),
                node: "REJECT".to_string(),
                up: 100 * mult,
                dn: 0,
                is_direct: false,
                is_final: false,
            },
        ]
    };

    // Cold baseline poll (t0) using current wall clock so range="today" reads today's bucket.
    let now = now_unix_secs();
    write_ct(1);
    let _ = disp.honkpoll_with_conns_at(now, 100_000, "openclash", &mk_clash_conns(1));

    // Warm poll 2s later (t1): every flow doubles from 1x -> 2x (delta == 1x)
    write_ct(2);
    let _ = disp.honkpoll_with_conns_at(now + 2, 102_000, "openclash", &mk_clash_conns(2));

    let tl = zora_api::RpcDispatcher::dispatch(
        disp.as_ref(),
        "trafficlive",
        json!({ "range": "today" }),
    )
    .await
    .unwrap();
    let devs = tl["devices"].as_array().expect("devices array");
    let dev = devs
        .iter()
        .find(|d| d["ip"] == "192.168.1.42")
        .expect("192.168.1.42 device row");

    // Expected proxy deltas (counted ONCE, zero conntrack double-count):
    //   oc-fakeip:    up=1000, dn=9000
    //   oc-tun-sniff: up=3000, dn=7000
    //   oc-udp-1:     up=400,  dn=600
    //   Total proxy:  up=4400, dn=16600
    assert_eq!(dev["proxy_up"], json!(4400), "proxy_up must match exact Clash delta");
    assert_eq!(dev["proxy_dn"], json!(16600), "proxy_dn must match exact Clash delta");

    // Expected direct deltas:
    //   oc-fakeip conntrack (198.18.0.12): SKIPPED (Fake-IP)
    //   redirect DNAT conntrack (rep_src=192.168.1.1): SKIPPED (local REDIRECT)
    //   oc-tun-sniff conntrack (151.101.1.69): SKIPPED (TCP port dedup)
    //   oc-udp-1 conntrack (8.8.8.8): SKIPPED (exact 4-tuple dedup)
    //   direct UDP peer #2 (1.1.1.1, same src_port=51413): KEPT! up=500, dn=1500
    //   direct TCP (93.184.216.34): KEPT! up=1000, dn=4000
    //   oc-reject (leaf=REJECT): non-proxy -> up=100, dn=0
    //   Total direct: up=1600, dn=5500
    assert_eq!(dev["direct_up"], json!(1600), "direct_up must exclude Fake-IP/Redirect/TUN dupes while keeping multiplexed UDP peer");
    assert_eq!(dev["direct_dn"], json!(5500), "direct_dn must exclude Fake-IP/Redirect/TUN dupes while keeping multiplexed UDP peer");
}

#[tokio::test]
async fn test_honk_cold_baselines_initial_engine_and_credits_new_conn_after_idle() {
    let dir = TestDir::new("honk-cold-idle-recovery");
    write_json_atomic(
        &dir.tmp().join("zora-lan.json"),
        &json!({ "primary_dev": "br-lan", "primary_ip": "192.168.1.1" }),
        0o644,
    )
    .unwrap();
    write_text_atomic(&dir.tmp().join("nf_conntrack"), "", 0o644).unwrap();
    let disp = build_test_dispatcher(&dir, false).await;

    let mk_conn = |id: &str, sport: u16, up: u64, dn: u64| HonkConnection {
        id: id.to_string(),
        src_ip: "192.168.1.42".to_string(),
        src_port: sport,
        dst_ip: String::new(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: "video.example.com".to_string(),
        outbound: "Proxy".to_string(),
        node: "HK-01".to_string(),
        up,
        dn,
        is_direct: false,
        is_final: false,
    };

    let t_new = now_unix_secs();
    let t0 = t_new.saturating_sub(242);

    // (a) True cold start (`cold_start == true`) with a pre-existing 5 MB long-lived connection:
    // MUST be baselined, NOT spiked as a fake 2s burst.
    let _ = disp.honkpoll_with_conns_at(
        t0,
        100_000,
        "openclash",
        &[mk_conn("pre-existing", 50001, 1_000_000, 4_000_000)],
    );
    {
        let ram = disp.traffic_ram.lock().unwrap();
        assert_eq!(ram.seen.len(), 1, "pre-existing flow must be baselined in seen");
        assert!(
            ram.live.ring.is_empty(),
            "true cold start poll must not emit a spike ring point"
        );
        assert!(
            ram.live
                .bps
                .get("192.168.1.42")
                .and_then(|b| b.0.as_ref())
                .is_none_or(|b| b.pu == 0 && b.pd == 0),
            "true cold start must not spike pre-existing bytes"
        );
    }

    // (b) All connections close and stay idle past HONK_RETAIN_SEC (180s) with polls every 60s
    // (staying under the 120s cold_start gap) so `prev_seen` drains completely empty while
    // `openclash` remains active and primed.
    for step in 1..=4u64 {
        let t = t0 + step * 60;
        let t_ms = 100_000 + step * 60_000;
        let _ = disp.honkpoll_with_conns_at(t, t_ms, "openclash", &[]);
    }
    assert!(
        disp.traffic_ram.lock().unwrap().seen.is_empty(),
        "prev_seen must be completely empty after idle retention window"
    );

    // Brand-new 500 KB connection arrives after the idle period -> MUST be accounted cleanly!
    let t_new_ms = 100_000 + 4 * 60_000 + 2_000;
    let _ = disp.honkpoll_with_conns_at(
        t_new,
        t_new_ms,
        "openclash",
        &[mk_conn("fresh-500k", 50002, 100_000, 400_000)],
    );

    {
        let ram = disp.traffic_ram.lock().unwrap();
        let last = ram.live.ring.last().expect("warm poll must emit ring point");
        assert_eq!(last.bpu, Some(100_000), "fresh 100 KB upload must not be dropped");
        assert_eq!(last.bpd, Some(400_000), "fresh 400 KB download must not be dropped");
    }

    // (c) Engine drops to "none" and later returns with a pre-existing 8 MB flow -> MUST baseline
    // on the first poll of the newly active engine rather than spiking!
    let _ = disp.honkpoll_with_conns_at(t_new + 2, t_new_ms + 2_000, "none", &[]);
    let _ = disp.honkpoll_with_conns_at(
        t_new + 4,
        t_new_ms + 4_000,
        "openclash",
        &[mk_conn("restarted-8m", 50003, 2_000_000, 6_000_000)],
    );
    {
        let ram = disp.traffic_ram.lock().unwrap();
        let last = ram.live.ring.last().expect("warm poll ring point");
        assert_eq!(last.bpu, Some(0), "re-activated engine must baseline pre-existing upload");
        assert_eq!(last.bpd, Some(0), "re-activated engine must baseline pre-existing download");
    }

    let tl = zora_api::RpcDispatcher::dispatch(
        disp.as_ref(),
        "trafficlive",
        json!({ "range": "today" }),
    )
    .await
    .unwrap();
    let dev = tl["devices"]
        .as_array()
        .expect("devices array")
        .iter()
        .find(|d| d["ip"] == "192.168.1.42")
        .expect("192.168.1.42 device row");
    assert_eq!(
        dev["proxy_up"],
        json!(100_000),
        "only the post-idle 100 KB upload should be counted (not pre-existing flows)"
    );
    assert_eq!(
        dev["proxy_dn"],
        json!(400_000),
        "only the post-idle 400 KB download should be counted (not pre-existing flows)"
    );
}

#[tokio::test]
async fn test_collect_final_watch_deltas_filters_fake_ip_and_private_ipv4() {
    let dir = TestDir::new("final-watch-fakeip");
    let disp = build_test_dispatcher(&dir, false).await;

    let mk = |domain: &str, dst_ip: &str| HonkConnection {
        id: format!("{domain}-{dst_ip}"),
        src_ip: "192.168.1.42".to_string(),
        src_port: 50000,
        dst_ip: dst_ip.to_string(),
        dst_port: 443,
        network: "tcp".to_string(),
        domain: domain.to_string(),
        outbound: "Final".to_string(),
        node: "HK-01".to_string(),
        up: 1000,
        dn: 2000,
        is_direct: false,
        is_final: true,
    };

    let c_fake1 = mk("", "198.18.0.12");
    let c_fake2 = mk("", "198.19.12.34");
    let c_priv = mk("", "192.168.1.50");
    let c_pub = mk("", "1.1.1.1");
    let c_dom = mk("example.org", "198.18.0.12");

    let deltas = disp.collect_final_watch_deltas(&[
        (&c_fake1, 3000),
        (&c_fake2, 3000),
        (&c_priv, 3000),
        (&c_pub, 3000),
        (&c_dom, 4000),
    ]);

    assert_eq!(
        deltas,
        vec![
            ("1.1.1.1".to_string(), 3000),
            ("example.org".to_string(), 4000),
        ]
    );
}

#[tokio::test]
async fn test_honkpoll_subtracts_nft_up_drop_deltas_from_direct_upload() {
    let dir = TestDir::new("nft-up-drop-sub");
    let ct_path = dir.tmp().join("nf_conntrack");
    let write_ct = |orig_bytes: u64, rep_bytes: u64| {
        let line = format!(
            "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.91 dst=1.1.1.1 sport=51413 dport=51413 packets=100 bytes={orig_bytes} src=1.1.1.1 dst=192.168.1.91 sport=51413 dport=51413 packets=50 bytes={rep_bytes} [ASSURED] mark=0 use=2\n"
        );
        fs::write(&ct_path, line).unwrap();
    };
    write_ct(1_000_000, 100_000);

    let disp = build_test_dispatcher(&dir, false).await;
    let t0 = now_unix_secs();

    // Tick 1: cold start establishes conntrack baseline.
    let _ = disp.honkpoll_with_conns_at_with_drops(t0, 100_000, "honk", &[], None);

    // Tick 2 (dt = 2s): conntrack sees +1_600_000 B upload (800 KB/s pre-drop) and +200_000 B
    // download, while `zora_limit` dropped 1_100_000 B -> net post-drop upload = 500_000 B (250 KB/s).
    write_ct(2_600_000, 300_000);
    let mut drops = HashMap::new();
    drops.insert("192.168.1.91".to_string(), 1_100_000);
    let _ = disp.honkpoll_with_conns_at_with_drops(t0 + 2, 102_000, "honk", &[], Some(&drops));

    {
        let ram = disp.traffic_ram.lock().unwrap();
        let last = ram.live.ring.last().expect("ring sample must exist");
        assert_eq!(last.bdu, Some(500_000));
        assert_eq!(last.du, 250_000);
        assert_eq!(last.up, Some(250_000));
        assert_eq!(last.bdd, Some(200_000));
        let dev_bps = ram
            .live
            .bps
            .get("192.168.1.91")
            .and_then(|m| m.0.as_ref())
            .expect("192.168.1.91 bps");
        assert_eq!(dev_bps.du, 250_000);
        assert_eq!(dev_bps.dd, 100_000);
    }

    // Tick 3 (dt = 2s): dropped > conntrack delta saturates cleanly to 0 (no underflow).
    write_ct(2_700_000, 350_000);
    let mut big_drops = HashMap::new();
    big_drops.insert("192.168.1.91".to_string(), 500_000);
    let _ = disp.honkpoll_with_conns_at_with_drops(t0 + 4, 104_000, "honk", &[], Some(&big_drops));

    {
        let ram = disp.traffic_ram.lock().unwrap();
        let last = ram.live.ring.last().expect("ring sample must exist");
        assert_eq!(last.bdu, Some(0));
        assert_eq!(last.du, 0);
    }

    // Daily total reflects only the post-drop 500_000 B upload.
    let tl = zora_api::RpcDispatcher::dispatch(
        disp.as_ref(),
        "trafficlive",
        json!({ "range": "today" }),
    )
    .await
    .unwrap();
    let dev = tl["devices"]
        .as_array()
        .expect("devices array")
        .iter()
        .find(|d| d["ip"] == "192.168.1.91")
        .expect("192.168.1.91 device row");
    assert_eq!(dev["direct_up"], json!(500_000));
    assert_eq!(dev["direct_dn"], json!(250_000));
}
