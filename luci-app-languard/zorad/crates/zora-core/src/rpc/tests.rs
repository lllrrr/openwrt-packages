use super::*;
use super::helpers::*;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::time::Duration;
use zora_api::RpcDispatcher;
use zora_ubus::UbusHandler;

use crate::honk::ProxyEngineInfo;
use crate::{is_allowed_external, is_write_method, ubus_method_specs};
use crate::honk::{decode_chunked, parse_http_response};
use crate::params::{param_bool, param_csv, param_json_obj, param_str, param_usize};
use crate::{
    rpc_schema_json, INTERNAL_ONLY_RPCS, KNOWN_WRITE_RPCS, M1_READ_ONLY_RPCS,
    M2_READ_ONLY_RPCS,
};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::watch;
use zora_ebpf::EbpfConfig;
use zora_geoip::GeoIpConfig;

static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

struct TestDir {
    root: PathBuf,
}

impl TestDir {
    fn new(tag: &str) -> Self {
        let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "zora-core-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        Self { root }
    }
    fn path(&self) -> &Path {
        &self.root
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn snapshot_tree(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut out = BTreeMap::new();
    fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
        let Ok(rd) = fs::read_dir(cur) else { return };
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_dir() {
                walk(base, &p, out);
            } else if p.is_file() {
                let rel = p.strip_prefix(base).unwrap().to_path_buf();
                let data = fs::read(&p).unwrap_or_default();
                out.insert(rel, data);
            }
        }
    }
    walk(dir, dir, &mut out);
    out
}

async fn build_test_dispatcher_with_read_only(
    state_dir: &Path,
    tmp_dir: &Path,
    read_only: bool,
) -> ZoraDispatcher {
    let geo_cfg = GeoIpConfig {
        cfg_file: state_dir.join("geoip.json"),
        managed_dir: state_dir.join("ipdb"),
        dl_status_file: tmp_dir.join("zora-geoip-dl.json"),
        v4_candidates: vec![],
        v6_candidates: vec![],
        overlay_path: state_dir.to_path_buf(),
    };
    let geoip = Arc::new(GeoIpManager::new(geo_cfg));

    let (_tx, rx) = watch::channel(false);
    let ebpf_cfg = EbpfConfig {
        enabled: false,
        ..EbpfConfig::default()
    };
    let ebpf = Arc::new(EbpfRuntime::start(ebpf_cfg, rx).await);

    let cfg = ZoraConfig {
        state_dir: state_dir.to_path_buf(),
        tmp_dir: tmp_dir.to_path_buf(),
        wal_dir: tmp_dir.join(".wal"),
        wal_flush_secs: 120,
        leases_path: tmp_dir.join("dhcp.leases"),
        dhcp_uci_path: tmp_dir.join("uci").join("dhcp"),
        arp_path: tmp_dir.join("arp"),
        conntrack_path: tmp_dir.join("nf_conntrack"),
        wg_conf_path: state_dir.join("wg0.conf"),
        wg_sb_conf_path: state_dir.join("wg-config.json"),
        wg_sock_path: tmp_dir.join("wg0.sock"),
        rule_file: tmp_dir.join("90-zora-block.nft"),
        dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
        uci_dir: tmp_dir.join("uci"),
        run_nft_selfcheck: false,
        read_only,
    };
    ZoraDispatcher::new(cfg, geoip, ebpf)
}

async fn build_test_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
    build_test_dispatcher_with_read_only(state_dir, tmp_dir, false).await
}

#[test]
fn test_relaxed_param_deserialization() {
    let ubus_style = json!({
        "limit": "30",
        "probe": "1",
        "disabled_flag": "0",
        "range": "",
        "payload": "{\"a\": 1, \"nested\": \"ok\"}",
        "wants": "live_flows, proxy_map , device_timeline"
    });
    assert_eq!(param_usize(&ubus_style, "limit", 10), 30);
    assert!(param_bool(&ubus_style, "probe", false));
    assert!(!param_bool(&ubus_style, "disabled_flag", true));
    assert_eq!(param_str(&ubus_style, "range", "today"), "today");
    assert_eq!(
        param_json_obj(&ubus_style, "payload").unwrap().get("a"),
        Some(&json!(1))
    );
    assert_eq!(
        param_csv(&ubus_style, "wants"),
        vec!["live_flows", "proxy_map", "device_timeline"]
    );

    let native_json = json!({
        "limit": 45,
        "probe": true,
        "disabled_flag": false,
        "range": "7d",
        "payload": { "a": 2 },
        "wants": ["wan_pulse", "dns_radar"]
    });
    assert_eq!(param_usize(&native_json, "limit", 10), 45);
    assert!(param_bool(&native_json, "probe", false));
    assert!(!param_bool(&native_json, "disabled_flag", true));
    assert_eq!(param_str(&native_json, "range", "today"), "7d");
    assert_eq!(
        param_json_obj(&native_json, "payload").unwrap().get("a"),
        Some(&json!(2))
    );
    assert_eq!(
        param_csv(&native_json, "wants"),
        vec!["wan_pulse", "dns_radar"]
    );

    // Invalid/missing fallbacks
    let bad = json!({ "limit": "-5", "probe": "maybe", "payload": "[1,2,3]" });
    assert_eq!(param_usize(&bad, "limit", 30), 30);
    assert!(param_bool(&bad, "probe", true));
    assert!(param_json_obj(&bad, "payload").is_none());
}

#[test]
fn test_external_allowlist_and_internal_blocklist() {
    assert_eq!(INTERNAL_ONLY_RPCS.len(), 10);
    for &internal in INTERNAL_ONLY_RPCS {
        assert!(
            !is_allowed_external(internal),
            "internal RPC '{internal}' MUST be hard-blocked"
        );
    }

    assert_eq!(M1_READ_ONLY_RPCS.len(), 18);
    assert_eq!(M2_READ_ONLY_RPCS.len(), 58);
    for &ro in M1_READ_ONLY_RPCS.iter().chain(M2_READ_ONLY_RPCS.iter()) {
        assert!(
            is_allowed_external(ro),
            "read-only RPC '{ro}' must be allowed externally"
        );
        assert!(
            !is_write_method(ro),
            "read-only RPC '{ro}' must be classified read-only"
        );
    }

    assert!(!is_allowed_external("unknown_method"));
    assert_eq!(KNOWN_WRITE_RPCS.len(), 110);
    assert!(is_allowed_external("block"));
    assert!(is_allowed_external("ipadd"));
    for &w in KNOWN_WRITE_RPCS {
        assert!(
            is_allowed_external(w),
            "M3 write RPC '{w}' must be allowed externally (admin-scoped)"
        );
        assert!(
            is_write_method(w),
            "M3 write RPC '{w}' must be classified as write"
        );
    }
    assert_eq!(ubus_method_specs().len(), 196);
}

#[test]
fn test_http_response_parsing_content_length_and_chunked() {
    let cl = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}";
    assert_eq!(parse_http_response(cl).unwrap(), b"{\"ok\":true}");

    let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"a\":\r\n6;ext=1\r\n12345}\r\n0\r\n\r\n";
    assert_eq!(parse_http_response(chunked).unwrap(), b"{\"a\":12345}");
    assert_eq!(decode_chunked(b"0\r\n\r\n").unwrap(), b"");
}

#[test]
fn test_json_file_cache_stat_key_and_128kb_cap() {
    assert_eq!(crate::state::MAX_CACHE_BYTES, 128 * 1024);
    assert_eq!(crate::state::MAX_CACHE_ENTRIES, 16);

    let td = TestDir::new("cache");
    let cache = JsonFileCache::new();
    let small = td.path().join("small.json");
    fs::write(&small, r#"{"v":1}"#).unwrap();
    let v1 = cache.load(&small).unwrap();
    assert_eq!(v1["v"], 1);
    assert_eq!(cache.len(), 1);

    // Cache hit returns identical Arc
    let v1b = cache.load(&small).unwrap();
    assert!(Arc::ptr_eq(&v1, &v1b));

    // File > 128 KB bypasses cache (never pinned in RAM)
    let big = td.path().join("big.json");
    let pad = "a".repeat(160 * 1024);
    fs::write(&big, format!(r#"{{"pad":"{pad}"}}"#)).unwrap();
    let vb = cache.load(&big).unwrap();
    assert!(vb.get("pad").is_some());
    assert_eq!(cache.len(), 1);
}

#[test]
fn test_apps_feed_summary_streaming_and_cache_invalidation() {
    let td = TestDir::new("apps-summary");
    let apps_path = td.path().join("apps.json");
    let summaries = SummaryCache::new();

    // Build a large synthetic apps.json (>300 KB) with huge sigs arrays skipped by streaming parser.
    let mut sig_items = Vec::with_capacity(200);
    for i in 0..200 {
        sig_items.push(format!(r#"{{"host":"sub{i}.example-service.com","port":[443,8443]}}"#));
    }
    let huge_sigs = sig_items.join(",");

    let mut app_items = Vec::new();
    for i in 0..25 {
        let feed_field = match i % 3 {
            0 => r#","feed":"urlpack-cn""#,
            1 => r#","feed":7"#,
            _ => "",
        };
        app_items.push(format!(
            r#"{{"id":{i},"name":"App{i}","class":"social"{feed_field},"sigs":[{huge_sigs}]}}"#
        ));
    }
    let payload = format!(r#"{{"seq":1,"apps":[{}]}}"#, app_items.join(","));
    assert!(payload.len() > 256 * 1024);
    fs::write(&apps_path, &payload).unwrap();

    let s1 = summaries.apps_feed_summary(&apps_path);
    assert_eq!(s1.total_apps, 25);
    assert_eq!(s1.feed_counts.get("urlpack-cn").copied(), Some(9));
    assert_eq!(s1.feed_counts.get("7").copied(), Some(8));

    // Unchanged StatKey -> identical Arc cache hit
    let s2 = summaries.apps_feed_summary(&apps_path);
    assert!(Arc::ptr_eq(&s1, &s2));

    // Updating file invalidates StatKey and re-parses
    app_items.push(format!(
        r#"{{"id":25,"name":"App25","class":"video","feed":"urlpack-cn","sigs":[{huge_sigs}]}}"#
    ));
    let payload2 = format!(r#"{{"seq":2,"apps":[{}]}}"#, app_items.join(","));
    fs::write(&apps_path, &payload2).unwrap();

    let s3 = summaries.apps_feed_summary(&apps_path);
    assert!(!Arc::ptr_eq(&s1, &s3));
    assert_eq!(s3.total_apps, 26);
    assert_eq!(s3.feed_counts.get("urlpack-cn").copied(), Some(10));
    assert_eq!(s3.feed_counts.get("7").copied(), Some(8));
}

#[test]
fn test_blocked_ips_summary_streaming_and_recent_cap() {
    let td = TestDir::new("blocked-ips-summary");
    let path = td.path().join("blocked_ips.json");
    let summaries = SummaryCache::new();

    let mut entries = Vec::new();
    // 100 feed IPv4 entries (feed=1 and feed="geo")
    for i in 0..100 {
        let fid = if i < 60 { r#"1"# } else { r#""geo""# };
        entries.push(format!(
            r#""198.51.100.{i}":{{"source":"feed","feed":{fid},"since":1700000000}}"#
        ));
    }
    // 2 feed IPv6 entries
    entries.push(
        r#""2001:db8::1":{"source":"feed","feed":1,"since":1700000001}"#.to_string(),
    );
    entries.push(
        r#""2001:db8::2":{"source":"manual","note":"v6-manual","since":1700005000,"expires":1700099999}"#.to_string(),
    );
    // 60 non-feed IPv4 entries (40 auto, 20 manual) to verify recent_non_feed cap = 50 + sort order
    for i in 0..60u64 {
        let src = if i < 40 { "auto" } else { "manual" };
        let ts = 1700001000 + i;
        entries.push(format!(
            r#""203.0.113.{i}":{{"source":"{src}","note":"n{i}","since":{ts}}}"#
        ));
    }
    fs::write(&path, format!("{{{}}}", entries.join(","))).unwrap();

    let b1 = summaries.blocked_ips_summary(&path);
    assert_eq!(b1.total, 162);
    assert_eq!(b1.v4, 160);
    assert_eq!(b1.v6, 2);
    assert_eq!(b1.auto_total, 40);
    assert_eq!(b1.auto_timestamps.len(), 40);
    assert_eq!(b1.feed_counts.get("1").copied(), Some(61));
    assert_eq!(b1.feed_counts.get("geo").copied(), Some(40));
    assert_eq!(b1.recent_non_feed.len(), 50);
    assert_eq!(b1.recent_non_feed[0].ip, "2001:db8::2");
    assert_eq!(b1.recent_non_feed[0].ts, 1700005000);
    assert_eq!(b1.recent_non_feed[0].expires, Some(1700099999));
    assert_eq!(b1.recent_non_feed[1].ip, "203.0.113.59");
    assert!(b1.recent_non_feed.iter().all(|e| e.source != "feed"));
    assert_eq!(b1.active_feed_rules(1700050000), 101);
    assert_eq!(b1.active_non_feed_blocks(1700050000), 61);
    assert_eq!(b1.active_non_feed_blocks(1700099999), 60);

    // Cache hit on unchanged StatKey
    let b2 = summaries.blocked_ips_summary(&path);
    assert!(Arc::ptr_eq(&b1, &b2));
}

#[tokio::test]
async fn test_end_to_end_m1_dispatch_and_strict_readonly_invariant() {
    let state_td = TestDir::new("state");
    let tmp_td = TestDir::new("tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // Populate realistic fixture files
    fs::write(sd.join("version"), "3.10.1\n").unwrap();
    fs::write(
        sd.join("blocked.json"),
        r#"{"aa:bb:cc:dd:ee:01":{"since":1700000000,"ip":"192.168.1.50","host":"KidPhone"}}"#,
    )
    .unwrap();
    fs::write(
        sd.join("names.json"),
        r#"{"aa:bb:cc:dd:ee:02":"MacBook Pro"}"#,
    )
    .unwrap();
    fs::write(
        sd.join("known_devices.json"),
        r#"{"aa:bb:cc:dd:ee:02":{"ip":"192.168.1.20"}}"#,
    )
    .unwrap();
    fs::write(
        sd.join("feeds.json"),
        r#"{"seq":2,"feeds":[{"id":1,"name":"Anti-AD","url":"https://example.com/ad.txt","kind":"domain","interval":86400},{"id":2,"name":"CN Pack","url":"https://example.com/cn.urlpack","kind":"urlpack","interval":604800}]}"#,
    )
    .unwrap();
    fs::write(
        sd.join("domains.meta.json"),
        r#"{"enabled":true,"count":12345,"feed_counts":{"1":12345}}"#,
    )
    .unwrap();
    // Deliberately write invalid JSON into domains.json to prove feedlist NEVER parses it!
    fs::write(sd.join("domains.json"), "NOT-PARSED-3MB-STUB").unwrap();
    fs::write(
        sd.join("apps.json"),
        r#"{"seq":1,"apps":[{"id":1,"name":"WeChat","class":"social","feed":"2","sigs":[]}]}"#,
    )
    .unwrap();
    fs::write(
        td.join("dhcp.leases"),
        "1799999999 aa:bb:cc:dd:ee:02 192.168.1.20 mbp *\n",
    )
    .unwrap();
    fs::write(
        td.join("arp"),
        "IP address HW type Flags HW address Mask Device\n192.168.1.20 0x1 0x2 aa:bb:cc:dd:ee:02 * br-lan\n",
    )
    .unwrap();
    fs::write(
        td.join("zora-traffic-live.json"),
        r#"{"ts":1700000100,"bps":{"192.168.1.20":{"du":100,"dd":500,"pu":200,"pd":800}},"conns":{"192.168.1.20":12},"capped":{},"ring":[{"ts":1700000100,"du":100,"dd":500,"pu":200,"pd":800}]}"#,
    )
    .unwrap();
    fs::write(
        td.join("zora-traffic-hist.json"),
        r#"{"hours":{},"days":{"2026-12-28":{"du":1000,"dd":5000,"pu":2000,"pd":8000,"wrx":13000,"wtx":3000,"dev":{"192.168.1.20":[1000,5000,2000,8000]}}}}"#,
    )
    .unwrap();
    fs::write(
        td.join("zora-presence.json"),
        r#"{"last_sample":1700000100,"devs":{"aa:bb:cc:dd:ee:02":{"ip":"192.168.1.20","name":"MacBook Pro","online":true,"slots":{}}},"events":[]}"#,
    )
    .unwrap();

    let rw_disp = build_test_dispatcher_with_read_only(sd, td, false).await;
    rw_disp.flush_history_db(now_unix_secs(), true);
    let state_before = snapshot_tree(sd);
    let tmp_before = snapshot_tree(td);

    let disp = build_test_dispatcher_with_read_only(sd, td, true).await;

    // 1. status
    let st = RpcDispatcher::dispatch(&disp, "status", json!({})).await.unwrap();
    assert_eq!(st["success"], true);
    assert_eq!(st["engine"], "zorad-v4");
    assert_eq!(st["version"], "3.10.1");
    assert_eq!(st["blocked_count"], 1);
    assert_eq!(st["ebpf_active"], false);

    // 2. feedpresets (verifying urlpack + appid group + exact 6 presets)
    let fp = RpcDispatcher::dispatch(&disp, "feedpresets", json!({})).await.unwrap();
    let presets = fp["presets"].as_array().unwrap();
    assert_eq!(presets.len(), 6);
    let urlpack = presets
        .iter()
        .find(|p| p["id"] == "zora-urlpack-cn")
        .expect("zora-urlpack-cn preset must exist");
    assert_eq!(urlpack["group"], "appid");
    assert_eq!(urlpack["kind"], "urlpack");

    // 3. feedlist (uses domains.meta.json feed_counts, ignores domains.json)
    let fl = RpcDispatcher::dispatch(&disp, "feedlist", json!({})).await.unwrap();
    assert_eq!(fl["success"], true);
    let feeds = fl["feeds"].as_array().unwrap();
    assert_eq!(feeds.len(), 2);
    assert_eq!(feeds[0]["imported"], 12345);
    assert_eq!(feeds[1]["kind"], "urlpack");
    assert_eq!(feeds[1]["imported"], 1);

    // 4. geoipstatus
    let gs = RpcDispatcher::dispatch(&disp, "geoipstatus", json!({})).await.unwrap();
    assert_eq!(gs["success"], true);
    assert!(gs.get("v4").is_some());
    assert!(gs.get("v6").is_some());

    // 5. ebpfstats
    let es = RpcDispatcher::dispatch(&disp, "ebpfstats", json!({})).await.unwrap();
    assert_eq!(es["success"], true);
    assert_eq!(es["active"], false);
    assert!(es["dns_samples"].is_array());

    // 6. list (probe="1" ignored in M1, merges blocked + dhcp + arp + names)
    let ls = RpcDispatcher::dispatch(&disp, "list", json!({ "probe": "1" }))
        .await
        .unwrap();
    assert_eq!(ls["success"], true);
    assert_eq!(ls["blocked_count"], 1);
    let devs = ls["devices"].as_array().unwrap();
    assert_eq!(devs.len(), 2);
    let mbp = devs
        .iter()
        .find(|d| d["mac"] == "aa:bb:cc:dd:ee:02")
        .unwrap();
    assert_eq!(mbp["host"], "MacBook Pro");
    assert_eq!(mbp["online"], true);
    assert_eq!(mbp["is_new"], false);

    // 7. trafficlive
    let tl = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
        .await
        .unwrap();
    assert_eq!(tl["success"], true);
    assert_eq!(tl["range"], "today");
    assert!(tl["devices"].is_array());
    assert!(tl["series"].is_array());
    assert!(tl["daily"].is_array());
    assert!(tl["live_ring"].is_array());
    assert!(tl["totals"].is_object());

    // 8. modules_snapshot
    let ms = RpcDispatcher::dispatch(
        &disp,
        "modules_snapshot",
        json!({ "wants": "live_flows,device_timeline,wan_pulse,dns_radar,proxy_ledger,ingress_radar,autodirect,groups_curfew" }),
    )
    .await
    .unwrap();
    assert_eq!(ms["success"], true);
    assert!(ms["capabilities"].is_object());
    let mods = ms["modules"].as_object().unwrap();
    for k in [
        "live_flows",
        "device_timeline",
        "wan_pulse",
        "dns_radar",
        "proxy_ledger",
        "ingress_radar",
        "autodirect",
        "groups_curfew",
    ] {
        assert!(mods.contains_key(k), "missing module '{k}' in snapshot");
    }

    // 9. Remaining M1 RPCs (selfcheck, dashboard, syshealth, ipv6get, capabilities, wgget, tunnelsget, devicetimeline, liveflows, proxymap)
    for m in [
        "selfcheck",
        "dashboard",
        "syshealth",
        "ipv6get",
        "capabilities",
        "wgget",
        "tunnelsget",
        "devicetimeline",
        "liveflows",
        "proxymap",
    ] {
        let r = UbusHandler::invoke(&disp, m, json!({})).await.unwrap();
        assert!(r.is_object(), "RPC '{m}' must return a JSON object");
    }

    // 10. ws_snapshot
    let ws = disp.ws_snapshot().await;
    assert_eq!(ws["type"], "telemetry");
    assert!(ws["ts"].as_u64().unwrap_or(0) > 0);
    assert_eq!(ws["status"]["engine"], "zorad-v4");
    assert_eq!(ws["trafficlive"]["success"], true);
    assert_eq!(ws["ebpf"]["success"], true);

    // 11. Blocked internal RPC rejected with 403 over RpcDispatcher
    let blocked_err = RpcDispatcher::dispatch(&disp, "tick", json!({}))
        .await
        .unwrap_err();
    assert_eq!(blocked_err.code, 403);

    // 12. Shadow --read-only enforcement across schema, HTTP RpcDispatcher, UbusHandler, and dispatch_rpc
    assert_eq!(RpcDispatcher::schema(&rw_disp)["read_only"], false);
    assert_eq!(RpcDispatcher::schema(&disp)["read_only"], true);

    let ro_http_err = RpcDispatcher::dispatch(&disp, "block", json!({}))
        .await
        .unwrap_err();
    assert_eq!(ro_http_err.code, 403);

    let ro_ubus_write_err = UbusHandler::invoke(&disp, "block", json!({}))
        .await
        .unwrap_err();
    assert_eq!(
        ro_ubus_write_err.status,
        zora_ubus::UBUS_STATUS_PERMISSION_DENIED
    );

    let ro_ubus_internal_err = UbusHandler::invoke(&disp, "tick", json!({}))
        .await
        .unwrap_err();
    assert_eq!(
        ro_ubus_internal_err.status,
        zora_ubus::UBUS_STATUS_PERMISSION_DENIED
    );

    assert!(disp.dispatch_rpc("block", json!({})).await.is_err());
    assert!(disp.dispatch_rpc("tick", json!({})).await.is_err());

    // STRICT M1 READ-ONLY INVARIANT: ZERO files created/deleted, and ZERO data/WAL bytes modified!
    // (SQLite `mode=ro` readers attached to a live WAL writer legitimately update their 4-byte
    // `aReadMark` slot inside the existing mmap'd `*-shm` WAL-index lock table, while never
    // modifying any `.db`, `-wal`, `.json`, or creating any new file.)
    let state_after = snapshot_tree(sd);
    let tmp_after = snapshot_tree(td);
    let before_keys: Vec<_> = state_before.keys().collect();
    let after_keys: Vec<_> = state_after.keys().collect();
    assert_eq!(
        before_keys, after_keys,
        "state_dir MUST NOT have files created or deleted by any M1 RPC!"
    );
    for (rel, before_bytes) in &state_before {
        if rel
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with("-shm"))
        {
            continue;
        }
        assert_eq!(
            Some(before_bytes),
            state_after.get(rel),
            "state_dir file '{}' MUST NOT be modified by any M1 RPC!",
            rel.display()
        );
    }
    assert_eq!(
        tmp_before, tmp_after,
        "tmp_dir MUST NOT be modified by any M1 RPC!"
    );
}

#[test]
fn test_apps_matcher_summary_host_ip_and_ignores_port_only() {
    let td = TestDir::new("apps-matcher");
    let path = td.path().join("apps.json");
    let summaries = SummaryCache::new();

    fs::write(
        &path,
        r#"{
            "seq": 1,
            "apps": [
                {
                    "id": 1,
                    "name": "WeChat",
                    "class": "social",
                    "curated": true,
                    "sigs": [
                        { "host": "weixin.qq.com" },
                        { "host": "*.wechat.com" },
                        { "ip": "101.226.103.0/24" }
                    ]
                },
                {
                    "id": 2,
                    "name": "CustomWeChatAPI",
                    "sigs": [
                        { "host": "api.weixin.qq.com", "manual": true },
                        { "ip": "101.226.103.42", "manual": true }
                    ]
                },
                {
                    "id": 3,
                    "name": "Bilibili",
                    "sigs": [
                        { "host": "bilibili" },
                        { "host": "upos-*.bilivideo.com" }
                    ]
                },
                {
                    "id": 4,
                    "name": "KingOfGlory",
                    "class": "game",
                    "sigs": [
                        { "proto": "tcp", "dport": "6000-9000" },
                        { "proto": "udp", "dport": "8000" }
                    ]
                }
            ]
        }"#,
    )
    .unwrap();

    let matcher = summaries.apps_matcher(&path);

    // Exact/manual takes priority over parent suffix.
    assert_eq!(matcher.match_flow("api.weixin.qq.com", ""), "CustomWeChatAPI");
    // Suffix match (leading dot / subdomain boundary).
    assert_eq!(matcher.match_flow("sz.weixin.qq.com", ""), "WeChat");
    assert_eq!(matcher.match_flow("service.wechat.com", ""), "WeChat");
    assert_eq!(matcher.match_flow("wechat.com", ""), "WeChat");
    assert_eq!(matcher.match_flow("notwechat.com", ""), "");
    // Brand label match & mid-string wildcard match.
    assert_eq!(matcher.match_flow("api.bilibili.tv", ""), "Bilibili");
    assert_eq!(matcher.match_flow("upos-sz-mirror.bilivideo.com", ""), "Bilibili");
    // IPv4 / CIDR match preferring manual /32 over /24.
    assert_eq!(matcher.match_flow("", "101.226.103.42"), "CustomWeChatAPI");
    assert_eq!(matcher.match_flow("", "101.226.103.99"), "WeChat");
    // Port-only app MUST NEVER match (no host/ip signatures).
    assert_eq!(matcher.match_flow("", "198.51.100.7"), "");
    assert_eq!(matcher.match_flow("homeassistant.local", "198.51.100.7"), "");
}

#[tokio::test]
async fn test_rpc_list_seeds_exact_v3_sources_excludes_stale_known_and_dedups_aliases() {
    let state_td = TestDir::new("list-state");
    let tmp_td = TestDir::new("list-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    fs::create_dir_all(td.join("uci")).unwrap();
    fs::write(
        sd.join("known_devices.json"),
        r#"{
            "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.10", "first": 1700000001, "assumed": false },
            "aa:bb:cc:dd:ee:99": { "ip": "192.168.1.10", "first": 1700000002, "assumed": true },
            "aa:bb:cc:dd:ee:02": { "last_ip": "192.168.1.42", "first": 1700000010, "assumed": false },
            "aa:bb:cc:dd:ee:88": { "ip": "192.168.1.42", "first": 1700000020 },
            "aa:bb:cc:dd:ee:77": { "ip": "192.168.1.99", "host": "StaleGhost", "first": 1699999999 }
        }"#,
    )
    .unwrap();
    fs::write(
        sd.join("aliases.json"),
        r#"{
            "aa:bb:cc:dd:ee:99": "aa:bb:cc:dd:ee:01",
            "aa:bb:cc:dd:ee:88": { "into": "aa:bb:cc:dd:ee:02" }
        }"#,
    )
    .unwrap();
    fs::write(
        sd.join("names.json"),
        r#"{
            "aa:bb:cc:dd:ee:01": "Desktop",
            "aa:bb:cc:dd:ee:02": "Sleeping iPad"
        }"#,
    )
    .unwrap();
    fs::write(
        sd.join("oui_cache.json"),
        r#"{ "aa:bb:cc": { "v": "Apple" } }"#,
    )
    .unwrap();
    fs::write(
        sd.join("device_icons.json"),
        r#"{ "aa:bb:cc:dd:ee:02": "tablet" }"#,
    )
    .unwrap();
    fs::write(
        sd.join("blocked.json"),
        r#"{ "aa:bb:cc:dd:ee:03": { "since": 1700000050, "ip": "192.168.1.55", "host": "BlockedCam" } }"#,
    )
    .unwrap();
    // UCI static host with multiple `list mac` including virtual alias .88
    fs::write(
        td.join("uci").join("dhcp"),
        "config host\n\toption name 'ipad-static'\n\toption ip '192.168.1.42'\n\tlist mac 'aa:bb:cc:dd:ee:02'\n\tlist mac 'aa:bb:cc:dd:ee:88'\n",
    )
    .unwrap();
    fs::write(
        td.join("dhcp.leases"),
        "1799999999 aa:bb:cc:dd:ee:01 192.168.1.10 desktop *\n",
    )
    .unwrap();
    // Live ARP on virtual alias .99 must mark canonical .01 as online via alias resolution
    fs::write(
        td.join("arp"),
        "IP address HW type Flags HW address Mask Device\n192.168.1.10 0x1 0x2 aa:bb:cc:dd:ee:99 * br-lan\n",
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let res = RpcDispatcher::dispatch(&disp, "list", json!({})).await.unwrap();
    let devs = res["devices"].as_array().unwrap();

    // Exact 3 devices: active lease (.01), offline UCI static host (.02), offline blocked (.03).
    // Virtual alias MACs (.99, .88) MUST fold into canonical MACs; stale historical MAC (.77)
    // present ONLY in known_devices.json MUST NOT be emitted.
    assert_eq!(devs.len(), 3);
    assert!(devs.iter().all(|d| d["mac"] != "aa:bb:cc:dd:ee:77"));
    assert!(devs.iter().all(|d| d["mac"] != "aa:bb:cc:dd:ee:99"));
    assert!(devs.iter().all(|d| d["mac"] != "aa:bb:cc:dd:ee:88"));

    let d1 = devs.iter().find(|d| d["mac"] == "aa:bb:cc:dd:ee:01").unwrap();
    assert_eq!(d1["online"], true);
    assert_eq!(d1["name"], "Desktop");
    assert_eq!(d1["first_seen"], 1700000001);
    assert_eq!(d1["first_assumed"], false);
    assert_eq!(d1["is_new"], false);
    assert_eq!(d1["aliases"], json!(["aa:bb:cc:dd:ee:99"]));

    let d2 = devs.iter().find(|d| d["mac"] == "aa:bb:cc:dd:ee:02").unwrap();
    assert_eq!(d2["online"], false);
    assert_eq!(d2["ip"], "192.168.1.42");
    assert_eq!(d2["name"], "Sleeping iPad");
    assert_eq!(d2["host"], "Sleeping iPad");
    assert_eq!(d2["vendor"], "Apple");
    assert_eq!(d2["icon"], "tablet");
    assert_eq!(d2["first_seen"], 1700000010);
    assert_eq!(d2["first_assumed"], false);
    assert_eq!(d2["blocked"], false);
    assert_eq!(d2["is_new"], false);
    assert_eq!(d2["aliases"], json!(["aa:bb:cc:dd:ee:88"]));

    let d3 = devs.iter().find(|d| d["mac"] == "aa:bb:cc:dd:ee:03").unwrap();
    assert_eq!(d3["online"], false);
    assert_eq!(d3["ip"], "192.168.1.55");
    assert_eq!(d3["host"], "BlockedCam");
    assert_eq!(d3["blocked"], true);
    assert_eq!(d3["is_new"], true);
    assert_eq!(d3["first_seen"], 0);
    assert_eq!(d3["first_assumed"], true);
}

#[tokio::test]
async fn test_rpc_trafficlive_device_days_uses_v3_short_keys() {
    let state_td = TestDir::new("tl-state");
    let tmp_td = TestDir::new("tl-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    let today = format_local_day(now_unix_secs() as i64);
    fs::write(
        td.join("zora-traffic-hist.json"),
        format!(
            r#"{{"hours":{{}},"days":{{"{today}":{{"du":111,"dd":222,"pu":333,"pd":444,"wrx":666,"wtx":444,"dev":{{"192.168.1.20":[111,222,333,444]}}}}}}}}"#
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let tl = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
        .await
        .unwrap();
    let devs = tl["devices"].as_array().unwrap();
    let dev = devs.iter().find(|d| d["ip"] == "192.168.1.20").unwrap();
    let days = dev["days"].as_array().unwrap();
    assert_eq!(days.len(), 1);
    let d0 = &days[0];
    assert_eq!(d0["day"], today);
    assert_eq!(d0["du"], 111);
    assert_eq!(d0["dd"], 222);
    assert_eq!(d0["pu"], 333);
    assert_eq!(d0["pd"], 444);
    assert_eq!(d0["direct"], 333);
    assert_eq!(d0["proxy"], 777);
    assert_eq!(d0["up"], 444);
    assert_eq!(d0["dn"], 666);
    assert_eq!(d0["total"], 1110);
    assert!(d0.get("direct_up").is_none());
    assert!(d0.get("direct_dn").is_none());
    assert!(d0.get("proxy_up").is_none());
    assert!(d0.get("proxy_dn").is_none());

    // Top-level daily[] MUST also emit short keys (du/dd/pu/pd), NOT direct_up/direct_dn.
    let daily = tl["daily"].as_array().unwrap();
    assert_eq!(daily.len(), 1);
    let day0 = &daily[0];
    assert_eq!(day0["day"], today);
    assert_eq!(day0["du"], 111);
    assert_eq!(day0["dd"], 222);
    assert_eq!(day0["pu"], 333);
    assert_eq!(day0["pd"], 444);
    assert_eq!(day0["direct"], 333);
    assert_eq!(day0["proxy"], 777);
    assert_eq!(day0["up"], 444);
    assert_eq!(day0["dn"], 666);
    assert_eq!(day0["total"], 1110);
    assert_eq!(day0["wan_rx"], 666);
    assert_eq!(day0["wan_tx"], 444);
    assert!(day0.get("direct_up").is_none());
    assert!(day0.get("direct_dn").is_none());
    assert!(day0.get("proxy_up").is_none());
    assert!(day0.get("proxy_dn").is_none());
}

#[tokio::test]
async fn test_rpc_trafficlive_direct_and_proxy_conns() {
    let state_td = TestDir::new("tl-conns-state");
    let tmp_td = TestDir::new("tl-conns-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // Case 1: direct_conns & proxy_conns present (including proxy-only and mixed devices).
    let now_live = now_unix_secs();
    fs::write(
        td.join("zora-traffic-live.json"),
        format!(
            r#"{{"ts":{now_live},"dt":2,"bps":{{}},"conns":{{"192.168.1.10":5,"192.168.1.20":4}},"direct_conns":{{"192.168.1.10":2}},"proxy_conns":{{"192.168.1.10":3,"192.168.1.20":4}},"capped":{{}},"ring":[]}}"#
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let tl = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
        .await
        .unwrap();
    let devs = tl["devices"].as_array().unwrap();
    let d10 = devs.iter().find(|d| d["ip"] == "192.168.1.10").unwrap();
    assert_eq!(d10["conns"], 5);
    assert_eq!(d10["direct_conns"], 2);
    assert_eq!(d10["proxy_conns"], 3);

    let d20 = devs.iter().find(|d| d["ip"] == "192.168.1.20").unwrap();
    assert_eq!(d20["conns"], 4);
    assert_eq!(d20["direct_conns"], 0);
    assert_eq!(d20["proxy_conns"], 4);

    assert_eq!(tl["totals"]["direct_ct_count"], 2);
    assert_eq!(tl["totals"]["proxy_ct_count"], 7);
    assert_eq!(tl["summary"]["direct_ct_count"], 2);
    assert_eq!(tl["summary"]["proxy_ct_count"], 7);

    // Case 2: legacy live_doc omitting direct_conns / proxy_conns falls back to direct=conns, proxy=0.
    let state_td2 = TestDir::new("tl-conns-legacy-state");
    let tmp_td2 = TestDir::new("tl-conns-legacy-tmp");
    fs::write(
        tmp_td2.path().join("zora-traffic-live.json"),
        format!(
            r#"{{"ts":{now_live},"dt":2,"bps":{{}},"conns":{{"192.168.1.30":6}},"capped":{{}},"ring":[]}}"#
        ),
    )
    .unwrap();

    let disp2 = build_test_dispatcher(state_td2.path(), tmp_td2.path()).await;
    let tl2 = RpcDispatcher::dispatch(&disp2, "trafficlive", json!({ "range": "today" }))
        .await
        .unwrap();
    let devs2 = tl2["devices"].as_array().unwrap();
    let d30 = devs2.iter().find(|d| d["ip"] == "192.168.1.30").unwrap();
    assert_eq!(d30["conns"], 6);
    assert_eq!(d30["direct_conns"], 6);
    assert_eq!(d30["proxy_conns"], 0);
    assert_eq!(tl2["totals"]["direct_ct_count"], 6);
    assert_eq!(tl2["totals"]["proxy_ct_count"], 0);
    assert_eq!(tl2["summary"]["direct_ct_count"], 6);
    assert_eq!(tl2["summary"]["proxy_ct_count"], 0);
}

#[tokio::test]
async fn test_rpc_wgget_mtu_priority_and_1280_fallback() {
    let state_td = TestDir::new("wg-state");
    let tmp_td = TestDir::new("wg-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // Case 1: wg0.conf explicit MTU = 1420 overrides wg-peers.json meta.mtu.
    fs::write(
        sd.join("wg0.conf"),
        "[Interface]\nListenPort = 51820\nAddress = 10.66.0.1/24\nMTU = 1420\n",
    )
    .unwrap();
    fs::write(sd.join("wg-peers.json"), r#"{"mtu":1380,"peers":{}}"#).unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let wg1 = RpcDispatcher::dispatch(&disp, "wgget", json!({})).await.unwrap();
    assert_eq!(wg1["success"], true);
    assert_eq!(wg1["mtu"], 1420);

    // Case 2: wg0.conf omits MTU -> reads meta.mtu from wg-peers.json.
    fs::write(
        sd.join("wg0.conf"),
        "[Interface]\nListenPort = 51820\nAddress = 10.66.0.1/24\n",
    )
    .unwrap();
    let wg2 = RpcDispatcher::dispatch(&disp, "wgget", json!({})).await.unwrap();
    assert_eq!(wg2["mtu"], 1380);

    // Case 3: neither wg0.conf nor wg-peers.json sets MTU -> fallback 1280 (never null).
    fs::write(sd.join("wg-peers.json"), r#"{"peers":{}}"#).unwrap();
    let disp3 = build_test_dispatcher(sd, td).await;
    let wg3 = RpcDispatcher::dispatch(&disp3, "wgget", json!({})).await.unwrap();
    assert_eq!(wg3["mtu"], 1280);
}

#[tokio::test]
async fn test_ebpfstats_and_syshealth_expose_memory_credibility_and_wal_replay() {
    let state_td = TestDir::new("cred-state");
    let tmp_td = TestDir::new("cred-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // Seed a WAL record in tmp_dir/.wal and verify startup replay restores DNS into EbpfRuntime!
    let wal_dir = td.join(".wal");
    {
        let (store, _) = WalStore::open(WalConfig {
            dir: wal_dir.clone(),
            flush_secs: 120,
            compact_bytes: WAL_COMPACT_BYTES,
        });
        let dns = [WalDnsSample {
            ip: "93.184.216.34".to_string(),
            host: "example.com".to_string(),
            cnames: vec![],
            ts: now_unix_secs(),
            ifindex: 2,
        }];
        assert_eq!(store.flush_if_dirty(&[], &dns, "seed").unwrap(), 1);
    }

    let disp = build_test_dispatcher(sd, td).await;
    let es = RpcDispatcher::dispatch(&disp, "ebpfstats", json!({}))
        .await
        .unwrap();
    assert_eq!(es["success"], true);
    assert_eq!(es["ip_map_capacity"], 4096);
    assert_eq!(es["ip_map_truncated"], false);
    assert!(es["v4_packets"].is_u64());
    assert!(es["v6_packets"].is_u64());
    assert!(es["wal"].is_object());
    assert_eq!(es["wal"]["recovered_records"], 1);
    assert_eq!(es["dns_cache_entries"], 1);

    let sh = RpcDispatcher::dispatch(&disp, "syshealth", json!({}))
        .await
        .unwrap();
    assert_eq!(sh["success"], true);

    let (expected_soft_kb, expected_hard_kb) = adaptive_memory_limits_kb();
    assert!((96 * 1024..=160 * 1024).contains(&expected_soft_kb));
    assert!((128 * 1024..=256 * 1024).contains(&expected_hard_kb));

    for (label, doc) in [("ebpfstats", &es), ("syshealth", &sh)] {
        let cred = &doc["credibility"];
        assert!(cred.is_object(), "{label} must include credibility object");
        assert_eq!(cred["soft_limit_kb"], expected_soft_kb);
        assert_eq!(cred["hard_limit_kb"], expected_hard_kb);
        assert_eq!(cred["ip_map_capacity"], 4096);
        assert!(cred["wal_pending_deltas"].is_u64());
        assert!(cred["wal_last_flush_ts"].is_u64());
        assert_eq!(cred["truncated"]["ip_map"], false);
        assert_eq!(cred["truncated"]["dns_ringbuf"], false);

        let mem = &doc["memory"];
        assert!(mem["rss_kb"].is_u64(), "{label}.memory.rss_kb missing");
        assert!(mem["hwm_kb"].is_u64(), "{label}.memory.hwm_kb missing");
        assert_eq!(mem["soft_limit_kb"], expected_soft_kb);
        assert_eq!(mem["hard_limit_kb"], expected_hard_kb);
        let rss_kb = mem["rss_kb"].as_u64().unwrap();
        assert_eq!(
            mem["pressure"],
            memory_pressure_label_for_limits(rss_kb, expected_soft_kb, expected_hard_kb),
            "{label}.memory.pressure must match adaptive limits"
        );
    }
}

#[tokio::test]
async fn test_enforce_memory_watermark_adaptive_limits_cooldown_and_evlog_gating() {
    let state_td = TestDir::new("wm-adapt-state");
    let tmp_td = TestDir::new("wm-adapt-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();
    fs::write(
        sd.join("domains.json"),
        r#"{"enabled":true,"names":{"ads.example.test":1}}"#,
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let snap = disp.load_blocked_domains_snapshot();
    assert_eq!(snap.blocked.len(), 1);
    // Seed >150 snapshot frames (e.g. expanded 1s ring) to verify only hard watermark trims it.
    {
        let mut sring = disp.snapshot_ring.lock().unwrap();
        for i in 0..260u64 {
            sring.push_back(crate::timeslice::TickSnapshot {
                ts: 10_000 + i,
                dt_ms: 1000,
                dn_bytes: 100,
                dn_bps: 100,
                ..crate::timeslice::TickSnapshot::default()
            });
        }
        assert_eq!(sring.len(), 260);
    }

    let evlog_path = td.join("zora-events.log");
    let evlog_lines = || -> usize {
        fs::read_to_string(&evlog_path)
            .map(|s| s.lines().filter(|l| !l.trim().is_empty()).count())
            .unwrap_or(0)
    };

    // 2 GB router tier: soft = 160 MiB (163_840 KiB), hard = 245 MiB (250_880 KiB).
    let (soft_2g, hard_2g) = crate::state::adaptive_memory_limits_for_mem_mb(2048);
    assert_eq!(soft_2g, 160 * 1024);
    assert_eq!(hard_2g, 245 * 1024);

    // Normal 61-90 MiB RSS (and exact soft boundary) must produce 0 evictions & 0 evlog hits.
    assert!(!disp.enforce_memory_watermark_for_limits(61 * 1024, soft_2g, hard_2g, 1000));
    assert!(!disp.enforce_memory_watermark_for_limits(90 * 1024, soft_2g, hard_2g, 1055));
    assert!(!disp.enforce_memory_watermark_for_limits(soft_2g, soft_2g, hard_2g, 1110));
    assert!(!disp.enforce_memory_watermark_for_rss(61 * 1024, 1120));
    assert_eq!(evlog_lines(), 0);

    // Exceeding soft watermark (>160 MiB) triggers once, preserves blocked_domains_cache,
    // and emits exactly 1 evlog entry.
    assert!(disp.enforce_memory_watermark_for_limits(soft_2g + 512, soft_2g, hard_2g, 2000));
    assert_eq!(evlog_lines(), 1);
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_some());
        assert_eq!(guard.snapshot.blocked.len(), 1);
    }
    assert_eq!(disp.snapshot_ring.lock().unwrap().len(), 260);

    // Within 120s soft cooldown -> skipped, no additional evlog spam.
    assert!(!disp.enforce_memory_watermark_for_limits(soft_2g + 4096, soft_2g, hard_2g, 2055));
    assert!(!disp.enforce_memory_watermark_for_limits(soft_2g + 4096, soft_2g, hard_2g, 2119));
    assert_eq!(evlog_lines(), 1);

    // At +120s -> allowed again, still preserves blocked_domains_cache, evlog increments to 2.
    assert!(disp.enforce_memory_watermark_for_limits(soft_2g + 4096, soft_2g, hard_2g, 2120));
    assert_eq!(evlog_lines(), 2);
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_some());
    }

    // Crossing hard watermark (>245 MiB) enforces 60s hard cooldown, then evicts blocked cache
    // and trims snapshot_ring down to SNAPSHOT_RING_CAP (150 frames).
    assert!(!disp.enforce_memory_watermark_for_limits(hard_2g + 512, soft_2g, hard_2g, 2179));
    assert_eq!(evlog_lines(), 2);
    assert!(disp.enforce_memory_watermark_for_limits(hard_2g + 512, soft_2g, hard_2g, 2180));
    assert_eq!(evlog_lines(), 3);
    {
        let guard = disp.blocked_domains_cache.lock().unwrap();
        assert!(guard.stat_key.is_none());
        assert!(guard.snapshot.blocked.is_empty());
    }
    {
        let sring = disp.snapshot_ring.lock().unwrap();
        assert_eq!(sring.len(), crate::timeslice::SNAPSHOT_RING_CAP);
        assert_eq!(sring.front().map(|f| f.ts), Some(10_000 + 110));
        assert_eq!(sring.back().map(|f| f.ts), Some(10_000 + 259));
    }

    // 256/512 MB router tier: soft = 96 MiB, hard = 128 MiB.
    let (soft_low, hard_low) = crate::state::adaptive_memory_limits_for_mem_mb(512);
    assert_eq!((soft_low, hard_low), (96 * 1024, 128 * 1024));
    assert_eq!(
        crate::state::adaptive_memory_limits_for_mem_mb(256),
        (96 * 1024, 128 * 1024)
    );
    assert!(!disp.enforce_memory_watermark_for_limits(61 * 1024, soft_low, hard_low, 3000));
    assert!(disp.enforce_memory_watermark_for_limits(97 * 1024, soft_low, hard_low, 3000));
    assert_eq!(evlog_lines(), 4);

    // Public enforce_memory_watermark() returns adaptive MemoryCredibility matching host limits.
    let (host_soft, host_hard) = adaptive_memory_limits_kb();
    let cred = disp.enforce_memory_watermark();
    assert_eq!(cred.soft_limit_kb, host_soft);
    assert_eq!(cred.hard_limit_kb, host_hard);
    assert_eq!(
        cred.pressure,
        memory_pressure_label_for_limits(cred.rss_kb, host_soft, host_hard)
    );
}

#[tokio::test]
async fn test_m2_64_rpc_completeness_schema_and_readonly_invariants() {
    // 1. Exact counts and uniqueness: 18 M1 + 58 M2 = 76 unique read-only RPCs.
    assert_eq!(M1_READ_ONLY_RPCS.len(), 18);
    assert_eq!(M2_READ_ONLY_RPCS.len(), 58);
    let mut unique_ro: HashSet<&str> = HashSet::new();
    for &m in M1_READ_ONLY_RPCS.iter().chain(M2_READ_ONLY_RPCS.iter()) {
        assert!(
            unique_ro.insert(m),
            "duplicate RPC in M1/M2 read-only lists: '{m}'"
        );
        assert!(crate::is_read_only_rpc(m));
        assert!(is_allowed_external(m));
        assert!(!is_write_method(m));
    }
    assert_eq!(unique_ro.len(), 76);

    // 2. ubus_method_specs() covers all 196 RPCs; rpc_schema_json() exposes 186 external RPCs.
    let specs = ubus_method_specs();
    assert_eq!(specs.len(), 196);
    let spec_names: HashSet<&str> = specs.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(spec_names.len(), 196);
    for &m in &unique_ro {
        assert!(spec_names.contains(m), "ubus_method_specs missing '{m}'");
    }

    let schema = rpc_schema_json();
    assert_eq!(schema["success"], true);
    assert_eq!(schema["engine"], "zorad-v4");
    assert_eq!(schema["milestone"], "M3");
    assert_eq!(schema["read_only"], false);
    assert_eq!(schema["read_only_count"], 76);
    assert_eq!(schema["write_count"], 110);
    assert_eq!(schema["internal_count"], 10);
    let methods = schema["methods"].as_object().unwrap();
    assert_eq!(methods.len(), 186);
    for &m in &unique_ro {
        let meta = methods
            .get(m)
            .unwrap_or_else(|| panic!("rpc_schema_json missing method '{m}'"));
        assert_eq!(
            meta["read_only"], true,
            "schema method '{m}' must have read_only == true"
        );
    }

    // 3. All 10 INTERNAL_ONLY_RPCS hard-blocked externally.
    assert_eq!(INTERNAL_ONLY_RPCS.len(), 10);
    for &internal in INTERNAL_ONLY_RPCS {
        assert!(
            !is_allowed_external(internal),
            "internal RPC '{internal}' must be blocked externally"
        );
        assert!(!crate::is_read_only_rpc(internal));
        assert!(!methods.contains_key(internal));
        assert!(spec_names.contains(internal));
    }

    // 4. All 110 KNOWN_WRITE_RPCS exposed externally with write classification (Admin RBAC).
    assert_eq!(KNOWN_WRITE_RPCS.len(), 110);
    for &w in KNOWN_WRITE_RPCS {
        assert!(
            is_allowed_external(w),
            "write RPC '{w}' must be allowed externally (with Admin RBAC) in M3"
        );
        assert!(
            is_write_method(w),
            "write RPC '{w}' must have is_write_method == true"
        );
        let meta = methods
            .get(w)
            .unwrap_or_else(|| panic!("rpc_schema_json missing write method '{w}'"));
        assert_eq!(meta["read_only"], false);
        assert!(spec_names.contains(w));
    }

    // 5. Offline smoke-dispatch of all 49 M2 RPCs with zero writes to state_dir.
    let state_td = TestDir::new("m2-smoke-state");
    let tmp_td = TestDir::new("m2-smoke-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();
    fs::write(sd.join("version"), "3.10.1\n").unwrap();

    let disp = build_test_dispatcher_with_read_only(sd, td, true).await;
    let before = snapshot_tree(sd);
    // Pre-seed bounded in-memory caches for network-probing RPCs so the test stays 100% offline.
    if let Ok(mut g) = disp.stun_cache.lock() {
        *g = Some((
            Instant::now(),
            json!({ "success": true, "running": true, "nat_type": "CachedOffline", "cached": true }),
        ));
    }
    if let Ok(mut g) = disp.update_cache.lock() {
        *g = Some((
            Instant::now(),
            json!({ "success": true, "running": true, "current": "3.10.1", "latest": "3.10.1", "has_update": false, "cached": true }),
        ));
    }

    for &m in M2_READ_ONLY_RPCS {
        let params = match m {
            "iconsearch" => json!({ "q": "" }),
            "updatecheck" => json!({ "force": false }),
            "module_status" => json!({ "id": "zora.autodirect" }),
            "module_read" => json!({ "id": "zora.autodirect", "action": "status" }),
            _ => json!({}),
        };
        let res = RpcDispatcher::dispatch(&disp, m, params.clone())
            .await
            .unwrap_or_else(|e| panic!("M2 RPC '{m}' failed via RpcDispatcher: {e:?}"));
        assert!(
            res.is_object(),
            "M2 RPC '{m}' must return a JSON object, got {res:?}"
        );
        let ubus_res = UbusHandler::invoke(&disp, m, params)
            .await
            .unwrap_or_else(|e| panic!("M2 RPC '{m}' failed via UbusHandler: {e:?}"));
        assert!(ubus_res.is_object());
    }

    // Verify internal RPCs return 403 over external API, and unknown RPCs return NotFound.
    let err_int = RpcDispatcher::dispatch(&disp, "tick", json!({}))
        .await
        .unwrap_err();
    assert_eq!(err_int.code, 403);
    assert!(UbusHandler::invoke(&disp, "nonexistent_rpc_xyz", json!({})).await.is_err());

    // Strict read-only invariant: zero files created or modified in state_dir.
    let after = snapshot_tree(sd);
    assert_eq!(
        before, after,
        "M2 read-only smoke test MUST NOT write anything to state_dir"
    );
}

#[tokio::test]
async fn test_selfcheck_and_syshealth_primary_zorad_mode_and_shadow_fallback() {
    let state_td = TestDir::new("selfcheck-primary-state");
    let tmp_td = TestDir::new("selfcheck-primary-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // 1. Primary zorad mode (!read_only, scheduler_running=true, logread_alive=true)
    //    MUST pass watcher and logread using the in-process daemon state and emit exact 13 checks.
    let disp = build_test_dispatcher_with_read_only(sd, td, false).await;
    disp.scheduler_running.store(true, Ordering::Release);
    disp.logread_alive.store(true, Ordering::Release);

    let sc = disp.rpc_selfcheck().await;
    assert_eq!(sc["success"], true);
    let checks = sc["checks"].as_array().expect("checks array");
    let ids: Vec<&str> = checks
        .iter()
        .filter_map(|c| c["id"].as_str())
        .collect();
    assert_eq!(
        ids,
        vec![
            "watcher",
            "luci_realip",
            "logread",
            "rulesfile",
            "nftset",
            "nfthook",
            "geodb",
            "state",
            "appstats",
            "autoprot",
            "proxyengine",
            "qosmate",
            "dnsmasq",
        ],
        "selfcheck MUST emit the exact 13 v3 checks in order"
    );
    let find_chk = |id: &str| {
        checks
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing selfcheck '{id}'"))
    };

    let watcher = find_chk("watcher");
    assert_eq!(watcher["ok"], true);
    let watcher_detail = watcher["detail"].as_str().unwrap_or("");
    assert!(
        watcher_detail.contains("zorad scheduler") && watcher_detail.contains("eBPF"),
        "watcher detail should identify zorad scheduler and eBPF state: {watcher}"
    );
    assert_eq!(watcher["hint"], "");

    let logread = find_chk("logread");
    assert_eq!(logread["ok"], true);
    assert!(
        logread["detail"]
            .as_str()
            .unwrap_or("")
            .contains("zorad logread -f"),
        "logread detail should identify zorad in-process watcher: {logread}"
    );

    let sh = disp.rpc_syshealth().await;
    assert_eq!(sh["success"], true);
    let zorawatch = sh["services"]
        .as_array()
        .expect("services array")
        .iter()
        .find(|s| s["id"].as_str() == Some("zorawatch"))
        .expect("zorawatch service entry");
    assert_eq!(zorawatch["ok"], true);
    assert_eq!(zorawatch["state"], "running");
    assert!(
        zorawatch["detail"]
            .as_str()
            .unwrap_or("")
            .contains("zorad (pid "),
        "syshealth zorawatch detail should include zorad pid: {zorawatch}"
    );

    // 2. Shadow --read-only mode keeps background schedulers passive and hints zorad restart.
    let ro_disp = build_test_dispatcher_with_read_only(sd, td, true).await;
    let ro_sc = ro_disp.rpc_selfcheck().await;
    let ro_checks = ro_sc["checks"].as_array().expect("ro checks");
    let ro_watcher = ro_checks
        .iter()
        .find(|c| c["id"].as_str() == Some("watcher"))
        .unwrap();
    assert_eq!(ro_watcher["ok"], false);
    assert_eq!(ro_watcher["detail"], "read-only shadow mode");
    assert_eq!(ro_watcher["hint"], "/etc/init.d/zorad restart");

    let ro_logread = ro_checks
        .iter()
        .find(|c| c["id"].as_str() == Some("logread"))
        .unwrap();
    assert_eq!(ro_logread["ok"], false);
    assert_eq!(ro_logread["hint"], "/etc/init.d/zorad restart");
}

#[tokio::test]
async fn selfcheck_appstats_ignores_stale_json_in_sqlite_only_mode() {
    let state_td = TestDir::new("selfcheck-sqlite-state");
    let tmp_td = TestDir::new("selfcheck-sqlite-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();
    let now = now_unix_secs();
    std::fs::write(
        td.join("zora-tickstate.json"),
        json!({ "ok_at": now }).to_string(),
    )
    .unwrap();
    let appstats_path = sd.join("appstats.json");
    std::fs::write(&appstats_path, "{}").unwrap();
    let touched = std::process::Command::new("touch")
        .args(["-t", "202001010000"])
        .arg(&appstats_path)
        .status()
        .expect("touch stale appstats.json");
    assert!(touched.success());

    let disp = build_test_dispatcher_with_read_only(sd, td, false).await;
    disp.last_tick_ok_mono
        .store(disp.mono_secs(), Ordering::Release);

    disp.sqlite_only_history.store(false, Ordering::Release);
    let sc_json = disp.rpc_selfcheck().await;
    let app_json = sc_json["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"].as_str() == Some("appstats"))
        .unwrap();
    assert_eq!(app_json["ok"], false, "json mode should flag stale appstats.json");

    disp.sqlite_only_history.store(true, Ordering::Release);
    let sc_sql = disp.rpc_selfcheck().await;
    let app_sql = sc_sql["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"].as_str() == Some("appstats"))
        .unwrap();
    assert_eq!(app_sql["ok"], true, "sqlite_only mode must not fail on frozen appstats.json: {app_sql}");
    assert!(
        app_sql["detail"].as_str().unwrap_or("").contains("sqlite_only"),
        "expected sqlite_only detail: {app_sql}"
    );
}

#[test]
fn test_parse_tc_output_iproute2_618() {
    let qdisc_out = "\
qdisc hfsc 1: root refcnt 2 default 13
 Sent 987654321 bytes 654321 pkt (dropped 0, overlimits 1234 requeues 0)
 backlog 0b 0p requeues 0
qdisc cake 8001: parent 1:11 bandwidth 50Mbit besteffort triple-isolate nat nowash ack-filter split-gso rtt 100ms raw overhead 0
 Sent 12000 bytes 100 pkt (dropped 4, overlimits 0 requeues 0)
 backlog 0b 0p requeues 0
 memory used: 64Kb of 4Mb
 capacity estimate: 50Mbit
 min/max network layer size:           40 /    1492
 min/max overhead-adjusted size:       40 /    1492
 average network hdr offset:           14

              Tin 0
  thresh         50Mbit
  target            5ms
  interval        100ms
  pk_delay        420us
  av_delay        110us
  sp_delay         12us
  backlog            0b
  pkts              100
  bytes           12000
  way_inds            0
  way_miss            4
  way_cols            0
  drops               9
  marks               0
qdisc cake 8002: parent 1:13 bandwidth 300Mbit besteffort triple-isolate nat
 Sent 500000 bytes 400 pkt (dropped 0, overlimits 0 requeues 0)
  pk_delay        1.8ms
  av_delay        350us
  drops               1
";
    // Intentionally out-of-order classes (1:15 before 1:11) to assert ascending id sort.
    let class_out = "\
class hfsc 1: root
 Sent 0 bytes 0 pkt (dropped 0, overlimits 0 requeues 0)
class hfsc 1:15 parent 1:1 leaf 8005: sc m1 0bit d 0us m2 10Mbit
 Sent 8000 bytes 20 pkt (dropped 2, overlimits 5 requeues 0)
 backlog 0b 0p requeues 0
class hfsc 1:13 parent 1:1 leaf 8002: sc m1 0bit d 0us m2 100Mbit
 Sent 500000 bytes 400 pkt (dropped 3, overlimits 11 requeues 0)
 backlog 0b 0p requeues 0
class hfsc 1:12 parent 1:1 leaf 8003: sc m1 0bit d 0us m2 40Mbit
 Sent 64000 bytes 80 pkt (dropped 0, overlimits 1 requeues 0)
class hfsc 1:14 parent 1:1 leaf 8004: sc m1 0bit d 0us m2 80Mbit
 Sent 256000 bytes 200 pkt (dropped 0, overlimits 0 requeues 0)
class hfsc 1:11 parent 1:1 leaf 8001: sc m1 0bit d 0us m2 50Mbit
 Sent 12000 bytes 100 pkt (dropped 2, overlimits 7 requeues 0)
 backlog 0b 0p requeues 0
";
    let tiers = parse_tc_output(qdisc_out, class_out, "up");
    assert_eq!(tiers.len(), 5);
    let ids: Vec<&str> = tiers.iter().filter_map(|t| t["id"].as_str()).collect();
    assert_eq!(ids, vec!["1:11", "1:12", "1:13", "1:14", "1:15"]);

    // 1:11: q_drops (9) > class drops (2) -> drops = 9; delays from cake qdisc
    assert_eq!(tiers[0]["label"], "Realtime (EF)");
    assert_eq!(tiers[0]["dir"], "up");
    assert_eq!(tiers[0]["bytes"], 12000);
    assert_eq!(tiers[0]["pkts"], 100);
    assert_eq!(tiers[0]["drops"], 9);
    assert_eq!(tiers[0]["overlimits"], 7);
    assert_eq!(tiers[0]["pk_delay"], "420us");
    assert_eq!(tiers[0]["av_delay"], "110us");

    // 1:12: no qdisc entry -> defaults to "-"
    assert_eq!(tiers[1]["label"], "Interactive (CS5/AF)");
    assert_eq!(tiers[1]["pk_delay"], "-");
    assert_eq!(tiers[1]["av_delay"], "-");

    // 1:13: class drops (3) > q_drops (1) -> drops = 3
    assert_eq!(tiers[2]["label"], "Default (CS0)");
    assert_eq!(tiers[2]["drops"], 3);
    assert_eq!(tiers[2]["overlimits"], 11);
    assert_eq!(tiers[2]["pk_delay"], "1.8ms");
    assert_eq!(tiers[2]["av_delay"], "350us");

    assert_eq!(tiers[3]["label"], "Streaming");
    assert_eq!(tiers[4]["label"], "Bulk (CS1)");
    assert_eq!(tiers[4]["drops"], 2);
    assert_eq!(tiers[4]["overlimits"], 5);
}

#[test]
fn test_parse_cake_qdisc_diffserv4_besteffort_and_skip_hfsc_leaves() {
    let diffserv4 = "\
qdisc cake 8001: root refcnt 2 bandwidth 50Mbit diffserv4 dual-srchost nat nowash ack-filter
 Sent 53964000 bytes 50290 pkt (dropped 12, overlimits 0 requeues 0)
                  Bulk  Best Effort        Video        Voice
  thresh       3125Kbit       50Mbit       25Mbit    12500Kbit
  pk_delay          2ms         15ms          4ms        350us
  av_delay        400us          3ms        800us         90us
  pkts             1200        45000         3200          890
  bytes         1500000     50000000      2400000        64000
  drops               0           12            0            0
";
    let tiers = parse_tc_output(diffserv4, "", "up");
    let ids: Vec<&str> = tiers.iter().filter_map(|t| t["id"].as_str()).collect();
    assert_eq!(
        ids,
        vec!["cake:voice", "cake:video", "cake:besteffort", "cake:bulk"]
    );
    assert_eq!(tiers[0]["bytes"], 64000);
    assert_eq!(tiers[0]["pkts"], 890);
    assert_eq!(tiers[0]["av_delay"], "90us");
    assert_eq!(tiers[2]["drops"], 12);

    // QoSmate child CAKE leaves (`parent 1:11`) must not be treated as standalone SQM root CAKE.
    let child_only = "\
qdisc cake 8001: parent 1:11 bandwidth 50Mbit diffserv4 nat
 Sent 100 bytes 1 pkt (dropped 0, overlimits 0 requeues 0)
                  Bulk  Best Effort        Video        Voice
  pkts                0            1            0            0
  bytes               0          100            0            0
";
    assert!(parse_cake_qdisc(child_only).is_none());

    let besteffort = "\
qdisc cake 8002: root refcnt 2 bandwidth 100Mbit besteffort triple-isolate nat
 Sent 1024 bytes 10 pkt (dropped 0, overlimits 0 requeues 0)
                  Tin 0
  pk_delay         1ms
  av_delay       200us
  pkts              10
  bytes           1024
  drops              0
";
    let info = parse_cake_qdisc(besteffort).expect("root besteffort parsed");
    assert_eq!(info.mode, "besteffort");
    assert!(!info.dscp_aware);
    assert_eq!(info.tins.len(), 1);
}

#[tokio::test]
async fn test_liveflows_sorts_by_live_bps_then_bytes() {
    let state_td = TestDir::new("lf-sort-state");
    let tmp_td = TestDir::new("lf-sort-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    fs::write(
        td.join("zora-lan.json"),
        r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
    )
    .unwrap();

    // Sighting 1: flow A has huge cumulative bytes (50000), flow B has tiny bytes (1000).
    fs::write(
        td.join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=10000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=40000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=8.8.8.8 sport=50002 dport=443 packets=5 bytes=500 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=50002 packets=5 bytes=500 [ASSURED]\n",
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let none_eng = ProxyEngineInfo::default();
    let r1 = disp
        .build_liveflows(&none_eng, &json!({ "limit": 10, "mode": "all" }))
        .await;
    let f1 = r1["flows"].as_array().unwrap();
    assert_eq!(f1.len(), 2);
    // On first sighting (both 0 bps), tie-break on cumulative bytes desc -> 1.1.1.1 first.
    assert_eq!(f1[0]["dst_ip"], "1.1.1.1");
    assert_eq!(f1[1]["dst_ip"], "8.8.8.8");

    // Wait >50ms so FlowRateTracker computes live bps delta, then burst bytes on 8.8.8.8 while 1.1.1.1 stays idle.
    tokio::time::sleep(Duration::from_millis(80)).await;
    fs::write(
        td.join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=10000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=40000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=8.8.8.8 sport=50002 dport=443 packets=15 bytes=2500 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=50002 packets=15 bytes=8500 [ASSURED]\n",
        ),
    )
    .unwrap();

    let r2 = disp
        .build_liveflows(&none_eng, &json!({ "limit": 10, "mode": "all" }))
        .await;
    let f2 = r2["flows"].as_array().unwrap();
    assert_eq!(f2.len(), 2);
    // Now 8.8.8.8 has live bps > 0 and MUST sort ahead of higher-cumulative-bytes idle 1.1.1.1!
    assert_eq!(f2[0]["dst_ip"], "8.8.8.8");
    assert!(f2[0]["dn_bps"].as_u64().unwrap_or(0) > 0);
    assert_eq!(f2[1]["dst_ip"], "1.1.1.1");
    assert_eq!(f2[1]["dn_bps"], 0);
}

#[tokio::test]
async fn test_liveflows_prefers_fresh_flow_rates_2s_on_first_sight() {
    let state_td = TestDir::new("lf-rate2s-state");
    let tmp_td = TestDir::new("lf-rate2s-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    fs::write(
        td.join("zora-lan.json"),
        r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
    )
    .unwrap();

    fs::write(
        td.join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=10000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=40000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=8.8.8.8 sport=50002 dport=443 packets=5 bytes=500 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=50002 packets=5 bytes=500 [ASSURED]\n",
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let mono_now = disp.mono_secs();
    {
        let mut rates = disp.flow_rates_2s.lock().unwrap();
        // Fresh 2s rate for smaller-bytes flow 8.8.8.8 -> must apply immediately on first sight.
        rates.insert(
            flow_4tuple_key("192.168.1.20", 50002, "8.8.8.8", 443),
            FlowRate2s {
                up_bps: 1500,
                dn_bps: 9000,
                ts: mono_now,
            },
        );
        // Stale (>6s) entry for 1.1.1.1 -> must be ignored so FlowRateTracker fallback (0 B/s) applies.
        rates.insert(
            flow_4tuple_key("192.168.1.20", 50001, "1.1.1.1", 443),
            FlowRate2s {
                up_bps: 99_999,
                dn_bps: 99_999,
                ts: mono_now.saturating_sub(15),
            },
        );
    }

    let none_eng = ProxyEngineInfo::default();
    let res = disp
        .build_liveflows(&none_eng, &json!({ "limit": 10, "mode": "all" }))
        .await;
    let flows = res["flows"].as_array().unwrap();
    assert_eq!(flows.len(), 2);
    assert_eq!(flows[0]["dst_ip"], "8.8.8.8");
    assert_eq!(flows[0]["up_bps"], 1500);
    assert_eq!(flows[0]["dn_bps"], 9000);
    assert_eq!(flows[1]["dst_ip"], "1.1.1.1");
    assert_eq!(flows[1]["up_bps"], 0);
    assert_eq!(flows[1]["dn_bps"], 0);
}

#[tokio::test]
async fn test_liveflows_filters_proto_before_limit_and_isolates_cache_keys() {
    let state_td = TestDir::new("lf-proto-state");
    let tmp_td = TestDir::new("lf-proto-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    fs::write(
        td.join("zora-lan.json"),
        r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
    )
    .unwrap();

    // 6 high-byte TCP:443 flows, 2 lower-byte UDP:443 (QUIC) flows, 1 UDP:53 flow, 1 ICMP flow.
    // With limit=5, unfiltered top-5 are all TCP; proto=quic/udp/icmp MUST filter BEFORE limit!
    fs::write(
        td.join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=30000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=30000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.2 sport=50002 dport=443 packets=50 bytes=25000 src=1.1.1.2 dst=192.168.1.20 sport=443 dport=50002 packets=50 bytes=25000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.3 sport=50003 dport=443 packets=50 bytes=20000 src=1.1.1.3 dst=192.168.1.20 sport=443 dport=50003 packets=50 bytes=20000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.4 sport=50004 dport=443 packets=50 bytes=15000 src=1.1.1.4 dst=192.168.1.20 sport=443 dport=50004 packets=50 bytes=15000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.5 sport=50005 dport=443 packets=50 bytes=10000 src=1.1.1.5 dst=192.168.1.20 sport=443 dport=50005 packets=50 bytes=10000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.6 sport=50006 dport=443 packets=50 bytes=5000 src=1.1.1.6 dst=192.168.1.20 sport=443 dport=50006 packets=50 bytes=5000 [ASSURED]\n",
            "ipv4 2 udp 17 180 src=192.168.1.20 dst=8.8.4.4 sport=51001 dport=443 packets=10 bytes=400 src=8.8.4.4 dst=192.168.1.20 sport=443 dport=51001 packets=10 bytes=800 [ASSURED]\n",
            "ipv4 2 udp 17 180 src=192.168.1.20 dst=8.8.8.8 sport=51002 dport=443 packets=8 bytes=300 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=51002 packets=8 bytes=600 [ASSURED]\n",
            "ipv4 2 udp 17 30 src=192.168.1.20 dst=9.9.9.9 sport=51003 dport=53 packets=2 bytes=100 src=9.9.9.9 dst=192.168.1.20 sport=53 dport=51003 packets=2 bytes=300 [ASSURED]\n",
            "ipv4 2 icmp 1 30 src=192.168.1.20 dst=1.0.0.1 type=8 code=0 id=1 packets=2 bytes=168 src=1.0.0.1 dst=192.168.1.20 type=0 code=0 id=1 packets=2 bytes=168\n",
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let none_eng = ProxyEngineInfo::default();

    // Schema exposes optional `proto` parameter on both liveflows and flowlog.
    let schema = rpc_schema_json();
    assert_eq!(schema["methods"]["liveflows"]["params"]["proto"], "string");
    assert_eq!(schema["methods"]["flowlog"]["params"]["proto"], "string");

    // 1-5. Direct build_liveflows: filter proto BEFORE applying limit=5.
    // Run via a single await site + Box::pin so unoptimized debug builds stay well under 2 MiB stack.
    let direct_cases = [
        (json!({ "limit": 5, "mode": "all" }), 10usize, 5usize, "tcp"),
        (
            json!({ "limit": 5, "mode": "all", "proto": "quic" }),
            2,
            2,
            "quic",
        ),
        (
            json!({ "limit": 5, "mode": "all", "proto": "udp" }),
            3,
            3,
            "udp",
        ),
        (
            json!({ "limit": 5, "mode": "all", "proto": "tcp" }),
            6,
            5,
            "tcp",
        ),
        (
            json!({ "limit": 5, "mode": "all", "proto": "icmp" }),
            1,
            1,
            "icmp",
        ),
    ];
    for (params, exp_matched, exp_len, kind) in direct_cases {
        let res = Box::pin(disp.build_liveflows(&none_eng, &params)).await;
        assert_eq!(res["total_active"], 10);
        assert_eq!(res["matched"], exp_matched);
        let flows = res["flows"].as_array().unwrap();
        assert_eq!(flows.len(), exp_len);
        match kind {
            "quic" => assert!(flows
                .iter()
                .all(|f| f["network"] == "udp" && f["dst_port"] == 443)),
            "tcp" => assert!(flows.iter().all(|f| f["network"] == "tcp")),
            "udp" => assert!(flows.iter().all(|f| f["network"] == "udp")),
            "icmp" => assert_eq!(flows[0]["network"], "icmp"),
            _ => unreachable!(),
        }
    }

    // 6. rpc_liveflows via RpcDispatcher::dispatch must NOT collide in cache across proto values.
    let dispatch_cases = [
        (json!({ "limit": 5, "mode": "all" }), 10usize, 5usize),
        (json!({ "limit": 5, "mode": "all", "proto": "QUIC" }), 2, 2),
        (json!({ "limit": 5, "mode": "all", "proto": "udp" }), 3, 3),
    ];
    for (params, exp_matched, exp_len) in dispatch_cases {
        let res = RpcDispatcher::dispatch(&disp, "liveflows", params)
            .await
            .unwrap();
        assert_eq!(res["matched"], exp_matched);
        assert_eq!(res["flows"].as_array().unwrap().len(), exp_len);
    }
}

#[tokio::test]
async fn test_syshealth_cpu_pct_wan_loc_lan_subnets_and_storage_mount() {
    let state_td = TestDir::new("sh-parity-state");
    let tmp_td = TestDir::new("sh-parity-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // Subnet 1 has explicit `cidr`; subnet 2 lacks `cidr` and must mask host IP into network CIDR.
    fs::write(
        td.join("zora-lan.json"),
        r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"},{"ip":"10.20.30.45","plen":16}]}"#,
    )
    .unwrap();

    let disp = build_test_dispatcher_with_read_only(sd, td, false).await;
    let lan = disp.read_lan_info();
    assert_eq!(
        lan.subnets,
        vec!["192.168.1.0/24".to_string(), "10.20.0.0/16".to_string()]
    );

    // CPU delta calculation from /proc/stat line:
    // Sample 1: total = 1000, idle_all = 800 -> no prev -> fallback(load1=1.0, cores=4) = 25.0
    let stat1 = "cpu  100 0 100 750 50 0 0 0 0 0\ncpu0 50 0 50 375 25 0 0 0 0 0\n";
    let pct1 = disp.compute_cpu_pct_from_stat(Some(stat1), 1700000001, "1.00", 4);
    assert_eq!(pct1, 25.0);
    assert!(td.join("zora-cpu-stat").exists());

    // Sample 2: dt_total = 200, dt_idle = 150 -> busy = 50 -> 25.0%
    let stat2 = "cpu  140 0 110 890 60 0 0 0 0 0\n";
    let pct2 = disp.compute_cpu_pct_from_stat(Some(stat2), 1700000003, "1.00", 4);
    assert_eq!(pct2, 25.0);

    // Sample 3: dt_total = 100, dt_idle = 35 -> busy = 65 -> 65.0%
    let stat3 = "cpu  190 0 125 920 65 0 0 0 0 0\n";
    let pct3 = disp.compute_cpu_pct_from_stat(Some(stat3), 1700000005, "0.10", 4);
    assert_eq!(pct3, 65.0);

    // Read-only mode MUST NOT write zora-cpu-stat.
    let tmp_ro = TestDir::new("sh-parity-ro-tmp");
    let ro_disp = build_test_dispatcher_with_read_only(sd, tmp_ro.path(), true).await;
    let _ = ro_disp.compute_cpu_pct_from_stat(Some(stat1), 1700000001, "0.50", 2);
    assert!(!tmp_ro.path().join("zora-cpu-stat").exists());

    // syshealth response shape checks: cpu_pct in system & gateway, wan_loc is null (not string), storage.mount present.
    let sh = disp.rpc_syshealth().await;
    assert_eq!(sh["success"], true);
    assert!(sh["system"]["cpu_pct"].is_f64());
    assert!(sh["gateway"]["cpu_pct"].is_f64());
    assert!(sh["gateway"]["wan_loc"].is_null());
    assert_eq!(
        sh["gateway"]["lan_subnets"],
        json!(["192.168.1.0/24", "10.20.0.0/16"])
    );
    let top_mount = sh["storage"]["mount"].as_str().unwrap_or("");
    let gw_mount = sh["gateway"]["storage"]["mount"].as_str().unwrap_or("");
    assert!(!top_mount.is_empty(), "storage.mount must be populated");
    assert_eq!(top_mount, gw_mount);
}

#[tokio::test]
#[allow(deprecated)]
async fn test_dashboard_schedules_active_and_streaming_login_log() {
    let state_td = TestDir::new("dash-parity-state");
    let tmp_td = TestDir::new("dash-parity-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    let now = now_unix_secs();
    let t = now as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        libc::localtime_r(&t, &mut tm);
    }
    let wday = tm.tm_wday.clamp(0, 6) as u32;
    let other_wday = (wday + 3) % 7;

    // Rule 1: enabled & covers current minute (00:00 -> 23:59 on today's wday, or overnight if 23:59)
    let (active_start, active_stop) = if tm.tm_hour == 23 && tm.tm_min == 59 {
        ("23:00", "01:00")
    } else {
        ("00:00", "23:59")
    };
    // Rule 2: enabled, but wrong weekday -> MUST NOT count as active!
    // Rule 3: disabled -> MUST NOT count as active!
    fs::write(
        sd.join("schedule.json"),
        json!({
            "rules": [
                { "id": 1, "enabled": true, "days": [wday], "start": active_start, "stop": active_stop },
                { "id": 2, "enabled": true, "days": [other_wday], "start": "00:00", "stop": "23:59" },
                { "id": 3, "enabled": false, "days": [wday], "start": "00:00", "stop": "23:59" }
            ]
        })
        .to_string(),
    )
    .unwrap();

    // Write >600 KB of old login.log lines BEFORE today's tail entries so any 512 KB cap would drop them!
    let mut log_buf = String::with_capacity(640 * 1024);
    let old_line = "1600000000|luci|failure|198.51.100.1|old-padding-entry-to-exceed-512kb-boundary\n";
    while log_buf.len() < 600 * 1024 {
        log_buf.push_str(old_line);
    }
    log_buf.push_str(&format!("{now}|luci|success|192.168.1.20|root\n"));
    log_buf.push_str(&format!("{now}|ssh|failure|203.0.113.9|root\n"));
    log_buf.push_str(&format!("{now}|luci|failure|203.0.113.10|admin\n"));
    fs::write(sd.join("login.log"), &log_buf).unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let dash = disp.rpc_dashboard().await;
    assert_eq!(dash["success"], true);
    assert_eq!(dash["schedules"], 3);
    assert_eq!(dash["schedules_active"], 1);
    assert_eq!(dash["logins_ok_today"], 1);
    assert_eq!(dash["logins_fail_today"], 2);
    assert_eq!(dash["logins_fail_24h"], 2);
    let recent = dash["recent"].as_array().unwrap();
    assert_eq!(recent.len(), 6);
    assert_eq!(recent[0]["ts"], now);
    assert_eq!(recent[0]["result"], "failure");

    let ir = disp.build_ingressradar();
    assert_eq!(ir["fail_24h"], 2);
}

#[test]
fn test_infer_node_cc_v3_parity_and_guarded_gb() {
    // Country code inference coverage for all supported regions
    assert_eq!(infer_node_cc("🇦🇪 Dubai 01"), "AE");
    assert_eq!(infer_node_cc("迪拜高速"), "AE");
    assert_eq!(infer_node_cc("DXB-Edge"), "AE");
    assert_eq!(infer_node_cc("阿根廷 01"), "AR");
    assert_eq!(infer_node_cc("智利圣地亚哥"), "CL");
    assert_eq!(infer_node_cc("哥伦比亚节点"), "CO");
    assert_eq!(infer_node_cc("西班牙马德里"), "ES");
    assert_eq!(infer_node_cc("MAD-01"), "ES");
    assert_eq!(infer_node_cc("以色列特拉维夫"), "IL");
    assert_eq!(infer_node_cc("TLV-01"), "IL");
    assert_eq!(infer_node_cc("意大利米兰"), "IT");
    assert_eq!(infer_node_cc("MXP-01"), "IT");
    assert_eq!(infer_node_cc("马来西亚吉隆坡"), "MY");
    assert_eq!(infer_node_cc("KUL-01"), "MY");
    assert_eq!(infer_node_cc("泰国曼谷"), "TH");
    assert_eq!(infer_node_cc("BKK-01"), "TH");
    assert_eq!(infer_node_cc("土耳其伊斯坦布尔"), "TR");
    assert_eq!(infer_node_cc("IST-01"), "TR");
    assert_eq!(infer_node_cc("南非约翰内斯堡"), "ZA");
    assert_eq!(infer_node_cc("JNB-01"), "ZA");
    assert_eq!(infer_node_cc("新西兰奥克兰"), "NZ");
    assert_eq!(infer_node_cc("乌克兰基辅"), "UA");
    assert_eq!(infer_node_cc("沙特吉达"), "SA");
    assert_eq!(infer_node_cc("波兰华沙"), "PL");
    assert_eq!(infer_node_cc("爱尔兰都柏林"), "IE");

    // Guarded GB tag: byte quantities MUST NEVER match GB (UK)!
    assert_eq!(infer_node_cc("剩余流量：64.75 GB"), "");
    assert_eq!(infer_node_cc("200GB 套餐"), "");
    assert_eq!(infer_node_cc("10.5 GB"), "");
    // Explicit GB country tags MUST match GB!
    assert_eq!(infer_node_cc("[GB] Node 01"), "GB");
    assert_eq!(infer_node_cc("(GB) Fast"), "GB");
    assert_eq!(infer_node_cc("【GB】01"), "GB");
    assert_eq!(infer_node_cc("GB-01"), "GB");
    assert_eq!(infer_node_cc("Node_GB_02"), "GB");
}

#[tokio::test]
async fn test_proxymap_uses_full_proxyledger_and_effective_bytes_zero_default() {
    let state_td = TestDir::new("pm-parity-state");
    let tmp_td = TestDir::new("pm-parity-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    fs::write(
        sd.join("appstats.json"),
        r#"{
            "proxy": { "ProxyGroup": 500000 },
            "node": { "🇭🇰 HK-01": 400000, "StaleNode": 900000 },
            "ph": {
                "github.com": {
                    "b": 400000,
                    "g": { "ProxyGroup": 400000 },
                    "n": { "🇭🇰 HK-01": 400000 }
                }
            }
        }"#,
    )
    .unwrap();
    fs::write(
        sd.join("proxy_budget.json"),
        r#"{"nodes":{"🇭🇰 HK-01":{"mult":2.0,"limit_gb":100}},"groups":{}}"#,
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let engine = ProxyEngineInfo {
        engine: "honk".to_string(),
        label: "Honk".to_string(),
        api_addr: String::new(),
        clash_addr: String::new(),
        secret: String::new(),
    };
    let caps = json!({
        "proxy_active": true,
        "proxy_engine": "honk",
        "proxy_label": "Honk",
        "lucky": false,
        "wg_home": false,
    });

    let mut health_map = HashMap::new();
    health_map.insert(
        "🇭🇰 HK-01".to_string(),
        crate::honk::HonkNodeHealth {
            id: "1".to_string(),
            name: "🇭🇰 HK-01".to_string(),
            protocol: Some("vless".to_string()),
            latency_ms: Some(42.0),
            state: Some("ok".to_string()),
        },
    );
    let mut group_now = HashMap::new();
    group_now.insert("ProxyGroup".to_string(), "🇭🇰 HK-01".to_string());

    let pl = disp.build_proxyledger_with_live(
        &engine,
        &caps,
        "total",
        false,
        &health_map,
        &group_now,
    );
    // StaleNode filtered out via active_n, HK-01 retains top_hosts and 2x effective_bytes.
    let nodes = pl["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 1);
    assert_eq!(nodes[0]["name"], "🇭🇰 HK-01");
    assert_eq!(nodes[0]["effective_bytes"], 800000);
    assert_eq!(nodes[0]["top_hosts"][0]["host"], "github.com");
    assert_eq!(pl["stale_nodes"], 1);
    let hosts = pl["hosts"].as_array().unwrap();
    assert_eq!(hosts.len(), 1);
    assert_eq!(hosts[0]["group"], "ProxyGroup");
    assert_eq!(hosts[0]["node"], "🇭🇰 HK-01");
}

#[tokio::test]
async fn test_rpc_wgget_addresses_fallback_and_version_cache() {
    let state_td = TestDir::new("wg-parity-state");
    let tmp_td = TestDir::new("wg-parity-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // wg0.conf omits `Address =` -> should fall back to wg-peers.json `address` first.
    fs::write(sd.join("wg0.conf"), "[Interface]\nListenPort = 51820\n").unwrap();
    fs::write(
        sd.join("wg-peers.json"),
        r#"{"address":["10.77.0.1/24"],"peers":{}}"#,
    )
    .unwrap();
    fs::write(
        td.join("zora-wgo-ver.json"),
        r#"{"key":"mock","val":"wireguard-go v0.0.20230223"}"#,
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let wg1 = RpcDispatcher::dispatch(&disp, "wgget", json!({})).await.unwrap();
    assert_eq!(wg1["success"], true);
    assert_eq!(wg1["addresses"], json!(["10.77.0.1/24"]));
    assert_eq!(wg1["version"], "wireguard-go v0.0.20230223");

    // When wg-peers.json also omits `address`, default to ["10.66.0.1/24"].
    fs::write(sd.join("wg-peers.json"), r#"{"peers":{}}"#).unwrap();
    let disp2 = build_test_dispatcher(sd, td).await;
    let wg2 = RpcDispatcher::dispatch(&disp2, "wgget", json!({})).await.unwrap();
    assert_eq!(wg2["addresses"], json!(["10.66.0.1/24"]));
}

#[test]
fn test_build_ip_to_mac_deterministic_ghost_vs_active_and_tiebreaks() {
    // 1. Active real MAC (`online: true`) beats offline ghost MAC even when ghost has
    //    both a smaller MAC and a newer timestamp.
    // 2. Two offline MACs sharing an IP -> highest max(last_seen, online_since, first_seen) wins.
    // 3. Two MACs with equal online & timestamp -> lexicographically smallest MAC wins.
    // 4. Missing IP falls back to known_devices.json deterministically (smallest MAC wins)
    //    without overriding presence-mapped IPs.
    let pres: PresenceLiteSlim = serde_json::from_value(json!({
        "last_sample": 1_700_000_000u64,
        "devs": {
            "00:11:22:33:44:01": {
                "ip": "192.168.1.50",
                "online": false,
                "last_seen": 9_999_999u64,
                "online_since": 0,
                "first_seen": 100
            },
            "ff:ee:dd:cc:bb:02": {
                "ip": "192.168.1.50",
                "online": true,
                "last_seen": 1_700_000_000u64,
                "online_since": 1_699_999_000u64,
                "first_seen": 1_699_000_000u64
            },
            "aa:bb:cc:00:00:01": {
                "ip": "192.168.1.60",
                "online": false,
                "last_seen": 500,
                "online_since": 0,
                "first_seen": 100
            },
            "aa:bb:cc:00:00:02": {
                "ip": "192.168.1.60",
                "online": false,
                "last_seen": 100,
                "online_since": 900,
                "first_seen": 50
            },
            "cc:dd:ee:00:00:09": {
                "ip": "192.168.1.70",
                "online": true,
                "last_seen": 1000,
                "online_since": 0,
                "first_seen": 0
            },
            "CC:DD:EE:00:00:02": {
                "ip": "192.168.1.70",
                "online": true,
                "last_seen": 1000,
                "online_since": 0,
                "first_seen": 0
            }
        }
    }))
    .unwrap();

    let known = json!({
        "00:00:00:00:00:01": { "ip": "192.168.1.50" },
        "bb:00:00:00:00:09": { "ip": "192.168.1.80" },
        "BB:00:00:00:00:02": { "ip": "192.168.1.80" }
    });

    let map = build_ip_to_mac(&known, Some(&pres));
    assert_eq!(map.get("192.168.1.50").map(String::as_str), Some("ff:ee:dd:cc:bb:02"));
    assert_eq!(map.get("192.168.1.60").map(String::as_str), Some("aa:bb:cc:00:00:02"));
    assert_eq!(map.get("192.168.1.70").map(String::as_str), Some("cc:dd:ee:00:00:02"));
    assert_eq!(map.get("192.168.1.80").map(String::as_str), Some("bb:00:00:00:00:02"));
}

#[tokio::test]
async fn test_rpc_dnslog_and_flowlog_dispatch() {
    let state_td = TestDir::new("ringlog-rpc-state");
    let tmp_td = TestDir::new("ringlog-rpc-tmp");
    let disp = build_test_dispatcher(state_td.path(), tmp_td.path()).await;

    {
        let mut dns = disp.dns_log.lock().unwrap();
        dns.push(DnsLogEntry {
            ts: 1_700_000_001,
            client_ip: "192.168.1.10".to_string(),
            client_name: "MacBook".to_string(),
            domain: "ads.tracker.example".to_string(),
            qtype: "A".to_string(),
            status: "blocked".to_string(),
            rcode: 0,
            answers: Vec::new(),
            source: "dnsmasq".to_string(),
        });
        dns.push(DnsLogEntry {
            ts: 1_700_000_002,
            client_ip: "192.168.1.10".to_string(),
            client_name: "MacBook".to_string(),
            domain: "api.github.com".to_string(),
            qtype: "AAAA".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: vec!["2606:50c0:8000::154".to_string()],
            source: "ebpf".to_string(),
        });
        dns.push(DnsLogEntry {
            ts: 1_700_000_003,
            client_ip: "192.168.1.20".to_string(),
            client_name: "iPhone".to_string(),
            domain: "pixel.tracker.example".to_string(),
            qtype: "A".to_string(),
            status: "blocked".to_string(),
            rcode: 3,
            answers: Vec::new(),
            source: "ebpf".to_string(),
        });
    }

    let dns_all = RpcDispatcher::dispatch(&disp, "dnslog", json!({}))
        .await
        .unwrap();
    assert_eq!(dns_all["success"], true);
    assert_eq!(dns_all["total"], 3);
    assert_eq!(dns_all["matched"], 3);
    assert_eq!(dns_all["max_rows"], 2000);
    assert_eq!(dns_all["stats"]["total"], 3);
    assert_eq!(dns_all["stats"]["blocked"], 2);
    assert_eq!(dns_all["stats"]["allowed"], 1);
    assert_eq!(dns_all["entries"].as_array().unwrap().len(), 3);
    // Newest-first order
    assert_eq!(dns_all["entries"][0]["domain"], "pixel.tracker.example");

    let dns_page = UbusHandler::invoke(
        &disp,
        "dnslog",
        json!({
            "q": "tracker",
            "status": "blocked",
            "qtype": "A",
            "offset": "1",
            "limit": "1"
        }),
    )
    .await
    .unwrap();
    assert_eq!(dns_page["success"], true);
    assert_eq!(dns_page["matched"], 2);
    assert_eq!(dns_page["offset"], 1);
    assert_eq!(dns_page["limit"], 1);
    assert_eq!(dns_page["entries"].as_array().unwrap().len(), 1);
    assert_eq!(dns_page["entries"][0]["domain"], "ads.tracker.example");
    assert_eq!(dns_page["entries"][0]["client_ip"], "192.168.1.10");

    {
        let mut fl = disp.flow_log.lock().unwrap();
        fl.push(FlowLogEntry {
            ts: 1_700_000_010,
            start_ts: 1_700_000_001,
            client_ip: "192.168.1.10".to_string(),
            client_name: "MacBook".to_string(),
            domain: "github.com".to_string(),
            dst_ip: "140.82.121.4".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "GitHub".to_string(),
            outbound: "Proxy".to_string(),
            node: "HK-01".to_string(),
            mode: "proxy".to_string(),
            up: 400,
            dn: 1600,
            bytes: 2000,
        });
        fl.push(FlowLogEntry {
            ts: 1_700_000_020,
            start_ts: 1_700_000_015,
            client_ip: "192.168.1.20".to_string(),
            client_name: "iPhone".to_string(),
            domain: "bilibili.com".to_string(),
            dst_ip: "119.29.29.29".to_string(),
            dst_port: 443,
            proto: "udp".to_string(),
            app: "Bilibili".to_string(),
            outbound: "DIRECT".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 100,
            dn: 900,
            bytes: 1000,
        });
        fl.push(FlowLogEntry {
            ts: 1_700_000_030,
            start_ts: 1_700_000_022,
            client_ip: "192.168.1.10".to_string(),
            client_name: "MacBook".to_string(),
            domain: "api.github.com".to_string(),
            dst_ip: "140.82.121.6".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "GitHub".to_string(),
            outbound: "Proxy".to_string(),
            node: "JP-02".to_string(),
            mode: "proxy".to_string(),
            up: 500,
            dn: 2500,
            bytes: 3000,
        });
    }

    let fl_all = RpcDispatcher::dispatch(&disp, "flowlog", json!({}))
        .await
        .unwrap();
    assert_eq!(fl_all["success"], true);
    assert_eq!(fl_all["total"], 3);
    assert_eq!(fl_all["matched"], 3);
    assert_eq!(fl_all["max_rows"], 2000);
    assert_eq!(fl_all["stats"]["total"], 3);
    assert_eq!(fl_all["stats"]["proxy"], 2);
    assert_eq!(fl_all["stats"]["direct"], 1);
    assert_eq!(fl_all["stats"]["total_bytes"], 6000);

    let fl_filtered = UbusHandler::invoke(
        &disp,
        "flowlog",
        json!({
            "q": "github",
            "client": "MacBook",
            "mode": "proxy",
            "app": "GitHub",
            "offset": 1,
            "limit": 1
        }),
    )
    .await
    .unwrap();
    assert_eq!(fl_filtered["success"], true);
    assert_eq!(fl_filtered["matched"], 2);
    assert_eq!(fl_filtered["entries"].as_array().unwrap().len(), 1);
    assert_eq!(fl_filtered["entries"][0]["domain"], "github.com");
    assert_eq!(fl_filtered["entries"][0]["bytes"], 2000);

    // Filter flowlog by proto="quic" (matches udp:443 bilibili.com, excludes tcp:443 github.com)
    let fl_quic = RpcDispatcher::dispatch(&disp, "flowlog", json!({ "proto": "quic" }))
        .await
        .unwrap();
    assert_eq!(fl_quic["success"], true);
    assert_eq!(fl_quic["matched"], 1);
    assert_eq!(fl_quic["entries"][0]["domain"], "bilibili.com");
    assert_eq!(fl_quic["stats"]["total"], 3);

    // Text search q="quic" matches udp:443 entry over RPC
    let fl_q_quic = UbusHandler::invoke(&disp, "flowlog", json!({ "q": "quic" }))
        .await
        .unwrap();
    assert_eq!(fl_q_quic["matched"], 1);
    assert_eq!(fl_q_quic["entries"][0]["domain"], "bilibili.com");
}

#[tokio::test]
async fn test_devicetimeline_suppresses_superseded_offline_ghost_mac() {
    let state_td = TestDir::new("dt-ghost-state");
    let tmp_td = TestDir::new("dt-ghost-tmp");
    let disp = build_test_dispatcher(state_td.path(), tmp_td.path()).await;

    let now = now_unix_secs();
    let live_mac = "02:42:fc:1e:6f:b7";
    let ghost_mac = "02:42:ff:48:dc:ee";
    let other_offline_mac = "aa:bb:cc:dd:ee:99";
    let shared_ip = "192.168.1.91";

    // Stale DHCP lease points live_mac to an old IP, while live kernel ARP has 192.168.1.91.
    fs::write(
        tmp_td.path().join("dhcp.leases"),
        format!("1999999999 {live_mac} 192.168.1.250 Transmission *\n"),
    )
    .unwrap();
    fs::write(
        tmp_td.path().join("arp"),
        format!(
            "IP address       HW type     Flags       HW address            Mask     Device\n\
             {shared_ip}     0x1         0x2         {live_mac}     *        br-lan\n"
        ),
    )
    .unwrap();

    // Presence contains both the current online container MAC and the superseded offline ghost MAC,
    // plus a genuinely offline separate device.
    fs::write(
        tmp_td.path().join("zora-presence.json"),
        serde_json::to_string(&json!({
            "created_ts": now - 86400,
            "last_sample": now - 5,
            "devs": {
                live_mac: {
                    "mac": live_mac,
                    "ip": shared_ip,
                    "name": "Transmission",
                    "vendor": "",
                    "online": true,
                    "online_since": now - 3600,
                    "offline_since": 0,
                    "last_seen": now - 5,
                    "first_seen": now - 7200,
                    "slots": {}
                },
                ghost_mac: {
                    "mac": ghost_mac,
                    "ip": shared_ip,
                    "name": "Transmission",
                    "vendor": "",
                    "online": false,
                    "online_since": 0,
                    "offline_since": now - 600,
                    "last_seen": now - 600,
                    "first_seen": now - 86400,
                    "slots": {}
                },
                other_offline_mac: {
                    "mac": other_offline_mac,
                    "ip": "192.168.1.99",
                    "name": "OldPhone",
                    "vendor": "",
                    "online": false,
                    "online_since": 0,
                    "offline_since": now - 1200,
                    "last_seen": now - 1200,
                    "first_seen": now - 86400,
                    "slots": {}
                }
            },
            "events": [
                {
                    "ts": now - 590,
                    "kind": "online",
                    "mac": live_mac,
                    "ip": shared_ip,
                    "name": "Transmission",
                    "vendor": "",
                    "duration_s": 0,
                    "inferred": false
                },
                {
                    "ts": now - 600,
                    "kind": "offline",
                    "mac": ghost_mac,
                    "ip": shared_ip,
                    "name": "Transmission",
                    "vendor": "",
                    "duration_s": 1200,
                    "inferred": false
                },
                {
                    "ts": now - 1200,
                    "kind": "offline",
                    "mac": other_offline_mac,
                    "ip": "192.168.1.99",
                    "name": "OldPhone",
                    "vendor": "",
                    "duration_s": 3600,
                    "inferred": false
                }
            ]
        }))
        .unwrap(),
    )
    .unwrap();

    fs::write(
        tmp_td.path().join("zora-traffic-live.json"),
        serde_json::to_string(&json!({
            "ts": now,
            "dt": 2,
            "bps": {
                shared_ip: { "du": 26, "dd": 1024, "pu": 0, "pd": 0 }
            },
            "conns": {
                shared_ip: 29
            }
        }))
        .unwrap(),
    )
    .unwrap();

    // Live kernel ARP IP must beat stale lease IP in collect_devices_readonly().
    let dev_rows = disp.collect_devices_readonly();
    let tx_row = dev_rows.iter().find(|r| r.mac == live_mac).unwrap();
    assert_eq!(tx_row.ip, shared_ip);

    let res = disp.rpc_devicetimeline();
    assert_eq!(res["success"], json!(true));

    let devices = res["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 2);
    assert!(
        devices.iter().any(|d| {
            d["mac"] == live_mac
                && d["name"] == "Transmission"
                && d["ip"] == shared_ip
                && d["online"] == json!(true)
                && d["up_bps"] == json!(26)
                && d["dn_bps"] == json!(1024)
                && d["conns"] == json!(29)
        }),
        "active Transmission MAC must be returned online with live IP stats"
    );
    assert!(
        !devices.iter().any(|d| d["mac"] == ghost_mac),
        "superseded offline ghost MAC must be suppressed from devicetimeline.devices"
    );
    assert!(
        devices
            .iter()
            .any(|d| d["mac"] == other_offline_mac && d["online"] == json!(false)),
        "unrelated genuinely offline device must remain visible"
    );

    let events = res["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert!(
        !events.iter().any(|e| e["mac"] == ghost_mac),
        "superseded ghost MAC offline event must be suppressed from devicetimeline.events"
    );

    assert_eq!(res["summary"]["total_devices"], json!(2));
    assert_eq!(res["summary"]["online_now"], json!(1));
    assert_eq!(res["summary"]["offline_now"], json!(1));
    assert_eq!(res["summary"]["events_24h"], json!(2));
}

#[tokio::test]
async fn test_build_capabilities_includes_structured_deps_and_wan_pulse_latency_lookup() {
    let dir = TestDir::new("caps-deps");
    let state = dir.path().join("state");
    let tmp = dir.path().join("tmp");
    fs::create_dir_all(&state).unwrap();
    fs::create_dir_all(&tmp).unwrap();

    let disp = build_test_dispatcher(&state, &tmp).await;

    // Non-honk proxy active -> autodirect.status must be "readonly" and proxy.status "running"
    let oc_info = ProxyEngineInfo {
        engine: "openclash".to_string(),
        label: "OpenClash".to_string(),
        ..ProxyEngineInfo::default()
    };
    let caps = disp.build_capabilities(&oc_info).await;
    assert_eq!(caps["success"], true);
    assert_eq!(caps["proxy_engine"], "openclash");
    let deps = caps.get("deps").expect("capabilities must include deps");
    assert_eq!(deps["proxy"]["status"], "running");
    assert_eq!(deps["proxy"]["engine"], "openclash");
    assert_eq!(deps["proxy"]["label"], "OpenClash");
    assert_eq!(deps["autodirect"]["status"], "readonly");
    assert_eq!(deps["autodirect"]["proxy_engine"], "openclash");
    assert_eq!(deps["autodirect"]["adapter"], "mihomo_rule_provider");
    assert_eq!(deps["autodirect"]["mounted"], false);
    assert_eq!(deps["autodirect"]["writable"], false);
    assert_eq!(deps["autodirect"]["provider_name"], "zora-autodirect");
    assert!(deps["autodirect"]["mount_hint"]
        .as_str()
        .unwrap()
        .contains("RULE-SET,zora-autodirect,DIRECT"));
    assert!(deps["autodirect"]["script_installed"].is_boolean());
    assert!(deps["autodirect"]["jq_installed"].is_boolean());
    assert!(["running", "stopped", "missing"]
        .contains(&deps["qosmate"]["status"].as_str().unwrap()));
    assert!(["running", "stopped", "missing"]
        .contains(&deps["wg"]["status"].as_str().unwrap()));
    assert!(["running", "stopped", "missing"]
        .contains(&deps["dns_learn"]["status"].as_str().unwrap()));
    assert!(["ebpf", "af_packet", "dnsmasq", "fallback", "none"]
        .contains(&deps["dns_learn"]["backend"].as_str().unwrap()));
    assert_eq!(deps["geoip"]["status"], "missing");
    assert_eq!(deps["geoip"]["v4"], false);
    assert_eq!(deps["geoip"]["v6"], false);
    assert!(["running", "stopped", "missing"]
        .contains(&deps["lucky"]["status"].as_str().unwrap()));
    assert!(["running", "stopped", "missing"]
        .contains(&deps["dnsmasq"]["status"].as_str().unwrap()));
    assert_eq!(deps["dnsmasq"]["logqueries"], false);

    // Verify WAN pulse 1m latency lookup feeds rpc_snapshotslice fallback
    fs::write(
        tmp.join("zora-wan-pulse-mins.json"),
        serde_json::to_string(&json!({
            "v": 1,
            "pts": [
                [3000, 16.4, 21.0, 5.2, 48.7, 1, 0]
            ]
        }))
        .unwrap(),
    )
    .unwrap();
    let slice = disp
        .rpc_snapshotslice(&json!({ "ts": 3020, "window_sec": 30 }))
        .await;
    assert_eq!(slice["success"], true);
    assert_eq!(slice["latency"]["wan_ms"], 16.4);
    assert_eq!(slice["latency"]["dns_ms"], 5.2);
    assert_eq!(slice["latency"]["proxy_ms"], 48.7);
    assert_eq!(slice["latency"]["loss_pct"], 25.0);
}

#[tokio::test]
async fn test_login_log_prefers_non_empty_hot_tmpfs_with_flash_fallback() {
    let state_td = TestDir::new("login-hot-state");
    let tmp_td = TestDir::new("login-hot-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();
    let now = now_unix_secs();

    // Seed flash login.log with 1 failure.
    fs::write(
        sd.join("login.log"),
        format!("{now}|ssh|failure|203.0.113.1|root\n"),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;

    // 1. Empty hot tmpfs file falls back to flash login.log.
    fs::write(td.join("zora-login.log"), "").unwrap();
    assert_eq!(disp.login_log_read_path(), sd.join("login.log"));
    let dash_empty = disp.rpc_dashboard().await;
    assert_eq!(dash_empty["logins_fail_24h"], 1);
    assert_eq!(disp.build_ingressradar()["fail_24h"], 1);

    // 2. Non-empty hot tmpfs zora-login.log takes precedence over flash login.log.
    fs::write(
        td.join("zora-login.log"),
        format!(
            "{now}|luci|success|192.168.1.20|root\n\
             {now}|ssh|failure|203.0.113.9|root\n\
             {now}|luci|failure|203.0.113.10|admin\n\
             {now}|ssh|failure|203.0.113.11|root\n"
        ),
    )
    .unwrap();
    assert_eq!(disp.login_log_read_path(), td.join("zora-login.log"));
    let dash_hot = disp.rpc_dashboard().await;
    assert_eq!(dash_hot["logins_ok_today"], 1);
    assert_eq!(dash_hot["logins_fail_today"], 3);
    assert_eq!(dash_hot["logins_fail_24h"], 3);
    assert_eq!(disp.build_ingressradar()["fail_24h"], 3);
}

#[tokio::test]
async fn test_modules_snapshot_parallel_preserves_aliases_and_unknown_filtering() {
    let state_td = TestDir::new("ms-alias-state");
    let tmp_td = TestDir::new("ms-alias-tmp");
    let disp = build_test_dispatcher(state_td.path(), tmp_td.path()).await;

    let ms = RpcDispatcher::dispatch(
        &disp,
        "modules_snapshot",
        json!({ "wants": "live_flows,liveflows,proxymap,devicetimeline,unknown_mod" }),
    )
    .await
    .unwrap();
    assert_eq!(ms["success"], true);
    assert_eq!(ms["running"], true);
    assert!(ms["capabilities"].is_object());
    let mods = ms["modules"].as_object().unwrap();
    assert!(mods.contains_key("live_flows"));
    assert!(mods.contains_key("liveflows"));
    assert_eq!(mods["live_flows"], mods["liveflows"]);
    assert!(mods.contains_key("proxymap"));
    assert!(mods.contains_key("devicetimeline"));
    assert!(!mods.contains_key("unknown_mod"));
}

#[tokio::test]
async fn test_backupcreate_backuprestore_and_seam_compat_rpcs() {
    let state_td = TestDir::new("seam-state");
    let tmp_td = TestDir::new("seam-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    fs::write(sd.join("version"), "4.4.0\n").unwrap();
    fs::write(
        td.join("dhcp.leases"),
        "1893456000 aa:bb:cc:dd:ee:01 192.168.1.11 phone *\n\
         1893456000 aa:bb:cc:dd:ee:02 192.168.1.12 laptop *\n",
    )
    .unwrap();
    let disp = build_test_dispatcher(sd, td).await;

    // 1. backupcreate all / history / logs
    let bak_all = disp.rpc_backupcreate(&json!({})).await;
    assert_eq!(bak_all["success"], true);
    assert_eq!(bak_all["kind"], "all");
    assert!(bak_all["bytes"].as_u64().unwrap() > 0);

    let bak_hist = disp.rpc_backupcreate(&json!({ "kind": "history" })).await;
    assert_eq!(bak_hist["success"], true);
    assert_eq!(bak_hist["kind"], "history");

    let bak_logs = disp.rpc_backupcreate(&json!({ "kind": "logs" })).await;
    assert_eq!(bak_logs["success"], true);
    assert_eq!(bak_logs["kind"], "logs");

    // 2. backuprestore rejects path traversal and symlink escapes outside uploads/backups.
    let outside = td.join("outside.tar.gz");
    fs::write(&outside, b"not-allowed").unwrap();
    let bad_trav = disp
        .rpc_backuprestore(&json!({ "source": "../outside.tar.gz" }))
        .await;
    assert_eq!(bad_trav["success"], false);
    #[cfg(unix)]
    {
        let link = sd.join("backups").join("escape.tar.gz");
        let _ = std::os::unix::fs::symlink(&outside, &link);
        let bad_sym = disp
            .rpc_backuprestore(&json!({ "source": link.display().to_string() }))
            .await;
        assert_eq!(bad_sym["success"], false);
    }

    // 3. Valid backuprestore for tar.gz, history .db, and logs .db succeed cleanly.
    let res_all = disp
        .rpc_backuprestore(&json!({ "source": bak_all["path"] }))
        .await;
    assert_eq!(res_all["success"], true);
    let res_hist = disp
        .rpc_backuprestore(&json!({ "kind": "history", "source": bak_hist["path"] }))
        .await;
    assert_eq!(res_hist["success"], true);
    let res_logs = disp
        .rpc_backuprestore(&json!({ "kind": "logs", "source": bak_logs["path"] }))
        .await;
    assert_eq!(res_logs["success"], true);

    // 4. Module broker fallback keys & stringified JSON params (invalid JSON -> HTTP 400).
    let st = disp
        .rpc_module_status(&json!({ "module": "zora.autodirect" }))
        .await
        .unwrap();
    assert_eq!(st["enabled"], true);
    assert_eq!(st["verified"], true);
    assert!(st["limits"]["max_rss_mb"].as_u64().unwrap() > 0);
    let rd_str = disp
        .rpc_module_read(&json!({ "module": "zora.autodirect", "action": "status", "params": "{}" }))
        .await
        .unwrap();
    assert_eq!(rd_str["success"], true);
    let bad_json = disp
        .rpc_module_read(&json!({ "id": "zora.autodirect", "action": "status", "params": "{bad" }))
        .await
        .unwrap_err();
    assert!(bad_json.starts_with("[HTTP 400]"));

    // 5. Device identity enrichment on list & fallback keys on devicepinmode / devicemerge.
    let list_res = disp.rpc_list(&json!({}));
    let devs = list_res["devices"].as_array().unwrap();
    assert_eq!(devs.len(), 2);
    let id0 = devs[0]["device_id"].as_str().unwrap().to_string();
    let id1 = devs[1]["device_id"].as_str().unwrap().to_string();
    assert!(id0.starts_with("dev_"));
    assert_eq!(devs[0]["identity_mode"], "mac");

    let pin_res = disp.rpc_devicepinmode(&json!({ "device_id": id0, "mode": "ip" }));
    assert_eq!(pin_res["success"], true);
    assert_eq!(pin_res["device"]["identity_mode"], "ip");

    let merge_res = disp.rpc_devicemerge(&json!({ "source_id": id0, "target_id": id1 }));
    assert_eq!(merge_res["success"], true);
    let alias_key = merge_res["alias_key"].as_str().unwrap().to_string();
    let list_after = disp.rpc_list(&json!({}));
    assert!(list_after["devices"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["alias_key"] == alias_key && d["merged"] == true));

    // 6. storagestatus logs_db rows & storageclean("logs_db") zeroing logs_db_bytes.
    let st_before = disp.rpc_storagestatus();
    let logs_item = st_before["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "logs_db")
        .unwrap();
    assert!(logs_item.get("rows").is_some());
    let clean = disp
        .rpc_storageclean(&json!({ "target": "logs_db", "confirm": "yes" }))
        .await;
    assert_eq!(clean["success"], true);
    let st_after = disp.rpc_storagestatus();
    assert_eq!(st_after["logs_db_bytes"], 0);
}

#[tokio::test]
async fn test_trafficlive_ip_mode_merge_conserves_exact_byte_sum_and_undo() {
    let state_td = TestDir::new("tl-merge-state");
    let tmp_td = TestDir::new("tl-merge-tmp");
    let sd = state_td.path();
    let td = tmp_td.path();

    // Two Docker/IP-mode clients (02:42:* -> IdentityMode::Ip).
    fs::write(
        td.join("dhcp.leases"),
        "1893456000 02:42:ac:11:00:02 172.17.0.2 app-a *\n\
         1893456000 02:42:ac:11:00:03 172.17.0.3 app-b *\n",
    )
    .unwrap();
    let today = format_local_day(now_unix_secs() as i64);
    fs::write(
        td.join("zora-traffic-hist.json"),
        format!(
            r#"{{"hours":{{}},"days":{{"{today}":{{"du":600,"dd":800,"pu":1000,"pd":1200,"wrx":2000,"wtx":1600,"dev":{{"172.17.0.2":[100,200,300,400],"172.17.0.3":[500,600,700,800]}}}}}}}}"#
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(sd, td).await;
    let list = disp.rpc_list(&json!({}));
    let list_devs = list["devices"].as_array().unwrap();
    let id_a = list_devs
        .iter()
        .find(|d| d["ip"] == "172.17.0.2")
        .unwrap()["device_id"]
        .as_str()
        .unwrap()
        .to_string();
    let id_b = list_devs
        .iter()
        .find(|d| d["ip"] == "172.17.0.3")
        .unwrap()["device_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Pre-merge: 2 separate rows, exact sum = 3600.
    let tl_before = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
        .await
        .unwrap();
    let devs_before = tl_before["devices"].as_array().unwrap();
    assert_eq!(devs_before.len(), 2);
    let sum_before: u64 = devs_before
        .iter()
        .map(|d| d["total"].as_u64().unwrap_or(0))
        .sum();
    assert_eq!(sum_before, 3600);

    // Merge IP-mode record A -> B.
    let merge = disp.rpc_devicemerge(&json!({ "src_id": id_a, "dst_id": id_b }));
    assert_eq!(merge["success"], true, "devicemerge failed: {merge}");
    let alias_key = merge["alias_key"].as_str().unwrap().to_string();

    // Call trafficlive twice to confirm observing IPs NEVER clobbers the active IP-mode merge.
    for _ in 0..2 {
        let tl_merged = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
            .await
            .unwrap();
        let devs_merged = tl_merged["devices"].as_array().unwrap();
        assert_eq!(devs_merged.len(), 1, "merged rows must roll up into 1 canonical row");
        let m = &devs_merged[0];
        assert_eq!(m["device_id"], id_b);
        assert_eq!(m["merged"], true);
        assert_eq!(m["alias_key"], alias_key);
        assert_eq!(m["merge_key"], alias_key);
        assert_eq!(m["direct_up"], 600);
        assert_eq!(m["direct_dn"], 800);
        assert_eq!(m["proxy_up"], 1000);
        assert_eq!(m["proxy_dn"], 1200);
        assert_eq!(m["total"], 3600);
        assert_eq!(tl_merged["totals"]["total_bytes"], 3600);
    }

    // Undo merge -> cleanly splits back into 2 separate rows with exact original bytes conserved.
    let undo = disp.rpc_devicemergeundo(&json!({ "alias_key": alias_key }));
    assert_eq!(undo["success"], true, "devicemergeundo failed: {undo}");

    let tl_after = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
        .await
        .unwrap();
    let devs_after = tl_after["devices"].as_array().unwrap();
    assert_eq!(devs_after.len(), 2, "undo must cleanly split merged rows back apart");
    let sum_after: u64 = devs_after
        .iter()
        .map(|d| d["total"].as_u64().unwrap_or(0))
        .sum();
    assert_eq!(sum_after, 3600);
    assert!(devs_after
        .iter()
        .all(|d| d.get("merged").and_then(Value::as_bool) != Some(true)));
}

#[tokio::test]
async fn test_liveflows_skips_fakeip_and_local_redirect_dnat_conntrack() {
    let base = std::env::temp_dir().join(format!(
        "zora-liveflows-openclash-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&base);
    let sd = base.join("state");
    let td = base.join("tmp");
    fs::create_dir_all(&sd).unwrap();
    fs::create_dir_all(&td).unwrap();

    fs::write(
        td.join("zora-lan.json"),
        r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
    )
    .unwrap();

    // 1 Fake-IP conntrack row (198.18.0.12), 1 local REDIRECT DNAT row (reply src=192.168.1.5),
    // and 1 genuine direct WAN row (1.1.1.1) -> liveflows MUST return only the genuine direct row.
    fs::write(
        td.join("nf_conntrack"),
        concat!(
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=198.18.0.12 sport=52001 dport=443 packets=10 bytes=5000 src=198.18.0.12 dst=192.168.1.20 sport=443 dport=52001 packets=10 bytes=9000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=142.250.1.1 sport=52002 dport=443 packets=10 bytes=4000 src=192.168.1.5 dst=192.168.1.20 sport=7892 dport=52002 packets=10 bytes=8000 [ASSURED]\n",
            "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=52003 dport=443 packets=10 bytes=1000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=52003 packets=10 bytes=2000 [ASSURED]\n",
        ),
    )
    .unwrap();

    let disp = build_test_dispatcher(&sd, &td).await;
    let none_eng = ProxyEngineInfo::default();
    let res = Box::pin(disp.build_liveflows(&none_eng, &json!({ "limit": 20, "mode": "all" }))).await;
    assert_eq!(res["total_active"], 1);
    let flows = res["flows"].as_array().unwrap();
    assert_eq!(flows.len(), 1);
    assert_eq!(flows[0]["dst_ip"], "1.1.1.1");
    let _ = fs::remove_dir_all(&base);
}

#[tokio::test]
async fn test_deviceforget_removes_device_preserves_totals_and_blocks() {
    let base = std::env::temp_dir().join(format!(
        "zora-deviceforget-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&base);
    let sd = base.join("state");
    let td = base.join("tmp");
    fs::create_dir_all(&sd).unwrap();
    fs::create_dir_all(&td).unwrap();

    let ip = "192.168.1.199";
    let mac = "aa:bb:cc:dd:ee:99";
    let other_ip = "192.168.1.100";

    fs::write(
        td.join("zora-traffic-hist.json"),
        json!({
            "days": {
                "2026-12-30": {
                    "dd": 1000, "du": 500, "pd": 200, "pu": 100, "wrx": 1200, "wtx": 600,
                    "dev": {
                        ip: [300, 100, 50, 20],
                        other_ip: [700, 400, 150, 80]
                    }
                }
            },
            "hours": {
                "2026-12-30 10": {
                    "dd": 1000, "du": 500, "pd": 200, "pu": 100, "wrx": 1200, "wtx": 600,
                    "dev": { ip: [300, 100, 50, 20], other_ip: [700, 400, 150, 80] }
                }
            }
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        sd.join("names.json"),
        json!({ mac: "OldPhone", "aa:bb:cc:dd:ee:01": "KeepMe" }).to_string(),
    )
    .unwrap();
    fs::write(
        sd.join("device_icons.json"),
        json!({ mac: "phone", "aa:bb:cc:dd:ee:01": "laptop" }).to_string(),
    )
    .unwrap();
    fs::write(
        sd.join("known_devices.json"),
        json!({ mac: { "first": 1 }, "aa:bb:cc:dd:ee:01": { "first": 2 } }).to_string(),
    )
    .unwrap();
    fs::write(
        sd.join("groups.json"),
        json!({ "groups": [{ "id": 1, "macs": [mac, "aa:bb:cc:dd:ee:01"] }] }).to_string(),
    )
    .unwrap();
    fs::write(
        sd.join("blocked.json"),
        json!({ mac: { "host": "OldPhone", "ip": ip } }).to_string(),
    )
    .unwrap();
    fs::write(
        td.join("zora-presence.json"),
        json!({
            "devs": { mac: { "ip": ip, "online": true }, "aa:bb:cc:dd:ee:01": { "ip": other_ip, "online": false } },
            "events": [{ "ts": 10, "mac": mac, "ip": ip }, { "ts": 11, "mac": "aa:bb:cc:dd:ee:01", "ip": other_ip }]
        })
        .to_string(),
    )
    .unwrap();

    let disp = build_test_dispatcher(&sd, &td).await;

    // Online device refused without force=1
    let denied = disp.rpc_deviceforget(&json!({ "ip": ip, "mac": mac })).await;
    assert_eq!(denied["success"], false);
    assert_eq!(denied["online"], true);

    // Force remove succeeds
    let res = disp
        .rpc_deviceforget(&json!({ "ip": ip, "mac": mac, "force": "1" }))
        .await;
    assert_eq!(res["success"], true, "deviceforget failed: {res}");

    // Scheme C: historical traffic remains completely untouched and conserved
    let hist: Value = serde_json::from_str(&fs::read_to_string(td.join("zora-traffic-hist.json")).unwrap()).unwrap();
    let day = &hist["days"]["2026-12-30"];
    assert_eq!(day["dd"], 1000);
    assert_eq!(day["du"], 500);
    assert_eq!(day["dev"][ip], json!([300, 100, 50, 20]));
    assert!(day["dev"].get(other_ip).is_some());

    // Presence removed for forgotten device, other device kept
    let pres: Value = serde_json::from_str(&fs::read_to_string(td.join("zora-presence.json")).unwrap()).unwrap();
    assert!(pres["devs"].get(mac).is_none());
    assert!(pres["devs"].get("aa:bb:cc:dd:ee:01").is_some());

    // Alias, icon, known_devices, group membership removed; other entries kept
    let names: Value = serde_json::from_str(&fs::read_to_string(sd.join("names.json")).unwrap()).unwrap();
    assert!(names.get(mac).is_none());
    assert_eq!(names["aa:bb:cc:dd:ee:01"], "KeepMe");
    let icons: Value = serde_json::from_str(&fs::read_to_string(sd.join("device_icons.json")).unwrap()).unwrap();
    assert!(icons.get(mac).is_none());
    let known: Value = serde_json::from_str(&fs::read_to_string(sd.join("known_devices.json")).unwrap()).unwrap();
    assert!(known.get(mac).is_none());
    let groups: Value = serde_json::from_str(&fs::read_to_string(sd.join("groups.json")).unwrap()).unwrap();
    assert_eq!(groups["groups"][0]["macs"], json!(["aa:bb:cc:dd:ee:01"]));

    // blocked.json MUST remain untouched
    let blocked: Value = serde_json::from_str(&fs::read_to_string(sd.join("blocked.json")).unwrap()).unwrap();
    assert!(blocked.get(mac).is_some());

    // forgotten.json suppresses stale offline dhcp.leases entries until device comes back live
    let forgotten: Value = serde_json::from_str(&fs::read_to_string(sd.join("forgotten.json")).unwrap()).unwrap();
    assert!(forgotten.get(mac).is_some());
    assert!(disp.collect_devices_readonly().iter().all(|d| d.mac != mac));
    disp.unforget_macs(&[mac.to_string()]);
    assert!(!disp.load_forgotten_macs().contains(mac));

    let _ = fs::remove_dir_all(&base);
}

#[tokio::test]
async fn test_deviceforget_ip_only_online_refusal_trusted_proxy_and_force_parsing() {
    let base = std::env::temp_dir().join(format!(
        "zora-deviceforget-ip-only-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&base);
    let sd = base.join("state");
    let td = base.join("tmp");
    fs::create_dir_all(&sd).unwrap();
    fs::create_dir_all(&td).unwrap();

    let online_mac = "aa:bb:cc:dd:ee:41";
    let online_ip = "192.168.1.41";
    let offline_mac = "aa:bb:cc:dd:ee:42";
    let offline_ip = "192.168.1.42";
    let proxy_mac = "aa:bb:cc:dd:ee:02";
    let proxy_ip = "192.168.1.2";

    fs::write(
        sd.join("trusted_proxies.json"),
        json!({ proxy_ip: true }).to_string(),
    )
    .unwrap();
    fs::write(
        td.join("zora-presence.json"),
        json!({
            "devs": {
                online_mac: { "mac": online_mac, "ip": online_ip, "online": true },
                offline_mac: { "mac": offline_mac, "ip": offline_ip, "online": false },
                proxy_mac: { "mac": proxy_mac, "ip": proxy_ip, "online": false }
            },
            "events": []
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        sd.join("groups.json"),
        json!({
            "groups": [{
                "id": 1,
                "name": "Guests",
                "macs": [offline_mac, online_mac],
                "auto_enrolled_macs": [offline_mac]
            }]
        })
        .to_string(),
    )
    .unwrap();

    let disp = build_test_dispatcher(&sd, &td).await;
    {
        let mut resolver = disp.device_resolver.lock().unwrap();
        let now_inst = std::time::Instant::now();
        crate::device_id_bridge::observe_device_ip(&mut resolver, offline_mac, offline_ip, now_inst);
    }

    // 1. IP-only call on online device (0 active conns) MUST resolve MAC & refuse without force
    let refused = disp.rpc_deviceforget(&json!({ "ip": online_ip })).await;
    assert_eq!(refused["success"], false, "online IP-only forget must be refused: {refused}");
    assert_eq!(refused["online"], true);

    // 2. Non-1 numbers / negative numbers / floats must NEVER act as force=true
    for bad_force in [json!(-1), json!(0), json!(2), json!(1.5), json!("false")] {
        let r = disp
            .rpc_deviceforget(&json!({ "ip": online_ip, "force": bad_force }))
            .await;
        assert_eq!(r["success"], false, "bad force {bad_force} must not bypass online guard: {r}");
        assert_eq!(r["online"], true);
    }

    // 3. Trusted proxy IP or MAC MUST always be refused even with force=true
    let p_ip_res = disp
        .rpc_deviceforget(&json!({ "ip": proxy_ip, "force": true }))
        .await;
    assert_eq!(p_ip_res["success"], false, "trusted proxy IP must be refused: {p_ip_res}");
    let p_mac_res = disp
        .rpc_deviceforget(&json!({ "mac": proxy_mac, "force": true }))
        .await;
    assert_eq!(p_mac_res["success"], false, "trusted proxy MAC must be refused: {p_mac_res}");

    // 4. Offline IP-only forget resolves MAC, writes forgotten.json, prunes auto_enrolled_macs, and cleans device_resolver
    let ok = disp.rpc_deviceforget(&json!({ "ip": offline_ip })).await;
    assert_eq!(ok["success"], true, "offline IP-only forget failed: {ok}");
    assert_eq!(ok["macs"], json!([offline_mac]));
    assert!(disp.load_forgotten_macs().contains(offline_mac));
    let groups: Value =
        serde_json::from_str(&fs::read_to_string(sd.join("groups.json")).unwrap()).unwrap();
    assert_eq!(groups["groups"][0]["macs"], json!([online_mac]));
    assert_eq!(groups["groups"][0]["auto_enrolled_macs"], json!([]));
    {
        let resolver = disp.device_resolver.lock().unwrap();
        let parsed_mac = zora_device_id::MacAddr::parse(offline_mac).unwrap();
        assert!(resolver.records_for_mac(&parsed_mac).is_empty());
    }

    let _ = fs::remove_dir_all(&base);
}

#[tokio::test]
async fn test_cleanup_obsolete_legacy_cache_guards_and_allowlist() {
    let protected_files = [
        "dns-log.jsonl.gz",
        "flow-log.jsonl.gz",
        "app_ips.json",
        "apps.json",
        "wan_pulse.json",
        "wan_pulse_mins.json",
        "dnshits.json",
        "login.log",
        "block-audit.log",
        "storage_policy.json",
        "features.json",
        "gameqos.json",
    ];
    let seed_all = |sd: &Path| {
        for name in OBSOLETE_LEGACY_CACHE_FILES {
            fs::write(sd.join(name), format!("{{\"legacy\":\"{name}\"}}")).unwrap();
        }
        for name in protected_files {
            fs::write(sd.join(name), format!("{{\"keep\":\"{name}\"}}")).unwrap();
        }
        let arch = sd.join("timeslice_archive");
        fs::create_dir_all(&arch).unwrap();
        fs::write(arch.join("2026-01-01.json.gz"), vec![0x1fu8; 16]).unwrap();
    };

    // 1) Read-only mode MUST NEVER delete any file (even when history.db & logs.db already exist).
    {
        let td = TestDir::new("legacy_cleanup_ro");
        let sd = td.path().join("state");
        let tmp = td.path().join("tmp");
        fs::create_dir_all(&sd).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        let prime = build_test_dispatcher(&sd, &tmp).await;
        drop(prime);
        seed_all(&sd);

        let ro = build_test_dispatcher_with_read_only(&sd, &tmp, true).await;
        assert!(ro.sqlite_only_history());
        assert_eq!(ro.cleanup_obsolete_legacy_cache(), (0, 0));
        for name in OBSOLETE_LEGACY_CACHE_FILES {
            assert!(sd.join(name).exists(), "read-only must preserve {name}");
        }
        for name in protected_files {
            assert!(sd.join(name).exists(), "read-only must preserve {name}");
        }
    }

    // 2) Non-sqlite_only mode MUST NEVER delete any file.
    {
        let td = TestDir::new("legacy_cleanup_non_sqlite");
        let sd = td.path().join("state");
        let tmp = td.path().join("tmp");
        fs::create_dir_all(&sd).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        seed_all(&sd);

        let disp = build_test_dispatcher(&sd, &tmp).await;
        disp.sqlite_only_history.store(false, Ordering::Release);
        assert_eq!(disp.cleanup_obsolete_legacy_cache(), (0, 0));
        for name in OBSOLETE_LEGACY_CACHE_FILES {
            assert!(sd.join(name).exists(), "non-sqlite_only must preserve {name}");
        }
    }

    // 3) Active sqlite_only + logs_db deletes all 8 obsolete files while preserving protected files,
    //    and subsequent storagestatus omits the `legacy` item.
    {
        let td = TestDir::new("legacy_cleanup_active");
        let sd = td.path().join("state");
        let tmp = td.path().join("tmp");
        fs::create_dir_all(&sd).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        seed_all(&sd);

        let disp = build_test_dispatcher(&sd, &tmp).await;
        assert!(disp.sqlite_only_history());
        assert!(disp.logs_bridge.is_active());
        let expected_bytes: u64 = OBSOLETE_LEGACY_CACHE_FILES
            .iter()
            .map(|n| fs::metadata(sd.join(n)).unwrap().len())
            .sum();

        let (removed, freed) = disp.cleanup_obsolete_legacy_cache();
        assert_eq!(removed, OBSOLETE_LEGACY_CACHE_FILES.len());
        assert_eq!(freed, expected_bytes);
        // Second call is idempotent.
        assert_eq!(disp.cleanup_obsolete_legacy_cache(), (0, 0));

        for name in OBSOLETE_LEGACY_CACHE_FILES {
            assert!(!sd.join(name).exists(), "obsolete file {name} should be removed");
        }
        for name in protected_files {
            assert!(sd.join(name).exists(), "protected file {name} must remain intact");
        }
        assert!(sd.join("timeslice_archive").join("2026-01-01.json.gz").exists());

        let st = disp.rpc_storagestatus();
        let items = st["items"].as_array().unwrap();
        assert!(
            !items.iter().any(|i| i["id"] == "legacy"),
            "legacy item must be omitted once obsolete files are cleaned"
        );
        for id in ["traffic", "proxyledger", "appstats", "presence"] {
            let files = items
                .iter()
                .find(|i| i["id"] == id)
                .unwrap()["files"]
                .as_array()
                .unwrap();
            for bad in ["traffic_history.json", "traffic_mins.json", "appstats.json", "presence.json"] {
                assert!(
                    !files.iter().any(|f| f.as_str().unwrap_or("").ends_with(bad)),
                    "item {id} must not list obsolete {bad} in sqlite_only mode"
                );
            }
        }
    }
}

#[tokio::test]
async fn test_backuplist_backupdelete_and_upload_cleanup_after_restore() {
        let state_td = TestDir::new("baklist-state");
        let tmp_td = TestDir::new("baklist-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        fs::write(sd.join("version"), "4.6.1\n").unwrap();
        let disp = build_test_dispatcher(sd, td).await;

        // 1. Create backups and verify backuplist lists them sorted newest-first,
        //    ignoring hidden .tmp files and symlinks.
        let bak_all = disp.rpc_backupcreate(&json!({ "kind": "all" })).await;
        assert_eq!(bak_all["success"], true);
        let bak_file = bak_all["file"].as_str().unwrap().to_string();
        let bak_path = PathBuf::from(bak_all["path"].as_str().unwrap());

        let backups_dir = sd.join("backups");
        fs::write(backups_dir.join(".hidden.tar.gz.tmp"), b"temp").unwrap();
        let older = backups_dir.join("zora-backup-1000000000.tar.gz");
        fs::write(&older, b"older").unwrap();
        let newer = backups_dir.join("zora-history-9999999999.db");
        fs::write(&newer, b"newer").unwrap();
        // Ensure distinct mtimes via filetime or ordering: write older first, wait not needed if tie-broken,
        // but let's verify all regular backup files appear and hidden/symlinks are excluded.
        let outside = td.join("outside-target.tar.gz");
        fs::write(&outside, b"outside").unwrap();
        #[cfg(unix)]
        let sym_in_backups = {
            let link = backups_dir.join("escape-link.tar.gz");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            link
        };

        let listed = disp.rpc_backuplist();
        assert_eq!(listed["success"], true);
        assert_eq!(listed["ok"], true);
        let files = listed["files"].as_array().unwrap();
        let names: Vec<&str> = files
            .iter()
            .filter_map(|f| f.get("name").and_then(Value::as_str))
            .collect();
        assert!(names.contains(&bak_file.as_str()));
        assert!(names.contains(&"zora-backup-1000000000.tar.gz"));
        assert!(names.contains(&"zora-history-9999999999.db"));
        assert!(!names.contains(&".hidden.tar.gz.tmp"));
        assert!(!names.contains(&"escape-link.tar.gz"));

        // Verify descending sort order (mtime desc, name desc).
        for w in files.windows(2) {
            let m0 = w[0]["mtime"].as_u64().unwrap();
            let m1 = w[1]["mtime"].as_u64().unwrap();
            let n0 = w[0]["name"].as_str().unwrap();
            let n1 = w[1]["name"].as_str().unwrap();
            assert!(m0 > m1 || (m0 == m1 && n0 >= n1), "files must be sorted newest-first");
        }

        // 2. backupdelete rejects traversal, uploads/ paths, and symlinks, then deletes valid backup.
        let uploads_dir = sd.join("uploads");
        fs::create_dir_all(&uploads_dir).unwrap();
        let uploaded_bak = uploads_dir.join("uploaded-backup.tar.gz");
        fs::copy(&bak_path, &uploaded_bak).unwrap();

        assert_eq!(
            disp.rpc_backupdelete(&json!({ "file": "../outside-target.tar.gz" }))["success"],
            false
        );
        assert_eq!(
            disp.rpc_backupdelete(&json!({ "file": "uploads/uploaded-backup.tar.gz" }))["success"],
            false
        );
        #[cfg(unix)]
        {
            assert_eq!(
                disp.rpc_backupdelete(&json!({ "file": "escape-link.tar.gz" }))["success"],
                false,
                "backupdelete must reject symlinks"
            );
            assert!(outside.exists(), "symlink target must not be deleted");
            assert!(fs::symlink_metadata(&sym_in_backups).is_ok());
        }

        let del_ok = disp.rpc_backupdelete(&json!({ "file": "zora-backup-1000000000.tar.gz" }));
        assert_eq!(del_ok["success"], true);
        assert_eq!(del_ok["ok"], true);
        assert_eq!(del_ok["deleted"], "zora-backup-1000000000.tar.gz");
        assert!(!older.exists());

        // 3. backuprestore from backups/ keeps backup file intact,
        //    whereas backuprestore from uploads/ unlinks uploaded file after success!
        let res_from_backups = disp
            .rpc_backuprestore(&json!({ "source": bak_path.display().to_string() }))
            .await;
        assert_eq!(res_from_backups["success"], true, "res={res_from_backups}");
        assert!(res_from_backups["reconciled"].is_object());
        assert!(bak_path.exists(), "backups/ source must remain intact after restore");

        let res_from_uploads = disp
            .rpc_backuprestore(&json!({ "source": uploaded_bak.display().to_string() }))
            .await;
        assert_eq!(res_from_uploads["success"], true, "res={res_from_uploads}");
        assert!(res_from_uploads["reconciled"].is_object());
        assert!(
            !uploaded_bak.exists(),
            "uploads/ source must be unlinked after successful restore"
        );
    }

    #[tokio::test]
    async fn test_syshealth_emits_gateway_lan_vlans_and_excludes_wan_parent() {
        let state_td = TestDir::new("syshealth-vlans-state");
        let tmp_td = TestDir::new("syshealth-vlans-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();
        let uci_dir = td.join("uci");
        fs::create_dir_all(&uci_dir).unwrap();

        // 1. Single-LAN router with PPPoE WAN on eth1 + modem static alias on eth1:
        //    eth1 must be excluded (even if present in stale zora-lan.json) and gateway.lan_vlans must be empty [].
        fs::write(
            uci_dir.join("network"),
            r#"
config interface 'lan'
	option device 'br-lan'
	option proto 'static'
	option ipaddr '192.168.1.5'
	option netmask '255.255.255.0'

config interface 'wan'
	option device 'eth1'
	option proto 'pppoe'

config interface 'modem'
	option device 'eth1'
	option proto 'static'
	option ipaddr '192.168.1.253'
	option netmask '255.255.255.0'
"#,
        )
        .unwrap();
        fs::write(
            td.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan","eth1"]}"#,
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let sh_single = disp.rpc_syshealth().await;
        let vlans_single = sh_single["gateway"]["lan_vlans"]
            .as_array()
            .expect("gateway.lan_vlans must be an array");
        assert!(
            vlans_single.is_empty(),
            "wan parent eth1 must not appear in lan_vlans: {vlans_single:?}"
        );
        assert_eq!(sh_single["gateway"]["lan_devs"], json!(["br-lan"]));

        // 2. Multi-VLAN router with br-lan.10 and br-guest alongside wan(pppoe, eth1) + modem(eth1):
        //    Seed zora-lan.json (without subnets) so the test stays deterministic on Linux hosts
        //    whose /sys/class/net lacks synthetic br-lan.10/br-guest, while still exercising UCI
        //    exclusion of eth1 and UCI IPv4 fallback in build_lan_vlans.
        fs::write(
            uci_dir.join("network"),
            r#"
config interface 'lan'
	option device 'br-lan'
	option proto 'static'
	option ipaddr '192.168.1.1'
	option netmask '255.255.255.0'

config interface 'wan'
	option device 'eth1'
	option proto 'pppoe'

config interface 'modem'
	option device 'eth1'
	option proto 'static'
	option ipaddr '192.168.1.253'
	option netmask '255.255.255.0'

config interface 'vlan10'
	option device 'br-lan.10'
	option proto 'static'
	option ipaddr '192.168.10.1'
	option netmask '255.255.255.0'

config interface 'guest'
	option device 'br-guest'
	option proto 'static'
	list ipaddr '10.10.20.1/24'
"#,
        )
        .unwrap();
        fs::write(
            td.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.1","devs":["br-lan","eth1","br-lan.10","br-guest"]}"#,
        )
        .unwrap();

        let sh_multi = disp.rpc_syshealth().await;
        let vlans_multi = sh_multi["gateway"]["lan_vlans"]
            .as_array()
            .expect("gateway.lan_vlans must be an array");
        assert_eq!(vlans_multi.len(), 2, "expected 2 extra LAN interfaces: {vlans_multi:?}");
        assert_eq!(
            vlans_multi[0],
            json!({
                "dev": "br-guest",
                "ip": "10.10.20.1",
                "subnet": "10.10.20.0/24",
                "label": "br-guest",
            })
        );
        assert_eq!(
            vlans_multi[1],
            json!({
                "dev": "br-lan.10",
                "ip": "192.168.10.1",
                "subnet": "192.168.10.0/24",
                "label": "VLAN 10",
            })
        );
    }

    #[tokio::test]
    async fn test_token_ubus_rpcs_lifecycle_redaction_readonly_and_live_reload() {
        let state_td = TestDir::new("token-rpc-state");
        let tmp_td = TestDir::new("token-rpc-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();
        let tokens_path = sd.join("api_tokens.json");

        // Pre-initialize a zora-api TokenStore watching the same api_tokens.json before creation.
        let api_store = zora_api::TokenStore::load_readonly(&tokens_path).expect("load empty store");
        assert!(api_store.is_empty());

        let disp = build_test_dispatcher(sd, td).await;

        // 1. Initial tokenlist returns empty list without creating api_tokens.json.
        let list0 = UbusHandler::invoke(&disp, "tokenlist", json!({}))
            .await
            .expect("tokenlist");
        assert_eq!(list0["success"], true);
        assert_eq!(list0["tokens"], json!([]));
        assert!(!tokens_path.exists(), "tokenlist must be strictly read-only");

        // 2. Validation rejects empty label, control chars, and invalid scope.
        let bad_label = UbusHandler::invoke(
            &disp,
            "tokencreate",
            json!({ "label": "   ", "scope": "admin" }),
        )
        .await
        .expect("tokencreate bad label");
        assert_eq!(bad_label["success"], false);

        let bad_scope = UbusHandler::invoke(
            &disp,
            "tokencreate",
            json!({ "label": "cli", "scope": "superuser" }),
        )
        .await
        .expect("tokencreate bad scope");
        assert_eq!(bad_scope["success"], false);

        // 3. tokencreate defaults scope to "read_only" when omitted and returns raw token once.
        let created_ro = UbusHandler::invoke(
            &disp,
            "tokencreate",
            json!({ "label": "grafana-ro" }),
        )
        .await
        .expect("tokencreate ro");
        assert_eq!(created_ro["success"], true, "res={created_ro}");
        assert_eq!(created_ro["label"], "grafana-ro");
        assert_eq!(created_ro["scope"], "read_only");
        let ro_id = created_ro["id"].as_str().expect("id").to_string();
        let ro_raw = created_ro["token"].as_str().expect("token").to_string();
        assert!(ro_raw.starts_with(zora_api::TOKEN_PREFIX));
        assert!(created_ro["created_at"].as_u64().unwrap_or(0) > 0);

        // Verify 0600 permissions on disk.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&tokens_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "api_tokens.json must be mode 0600");
        }

        // Verify zora-api TokenStore live-reloads and accepts the ubus-created token immediately!
        let verified_ro = api_store
            .verify_bearer(&ro_raw)
            .expect("zora-api TokenStore must immediately accept ubus-created token");
        assert_eq!(verified_ro.id, ro_id);
        assert_eq!(verified_ro.scope, zora_api::TokenScope::Readonly);

        // 4. tokencreate with explicit admin scope.
        let created_admin = UbusHandler::invoke(
            &disp,
            "tokencreate",
            json!({ "label": "automation-admin", "scope": "admin" }),
        )
        .await
        .expect("tokencreate admin");
        assert_eq!(created_admin["success"], true);
        assert_eq!(created_admin["scope"], "admin");
        let admin_id = created_admin["id"].as_str().expect("admin id").to_string();
        let admin_raw = created_admin["token"].as_str().expect("admin token").to_string();
        let verified_admin = api_store
            .verify_bearer(&admin_raw)
            .expect("zora-api TokenStore must accept ubus-created admin token");
        assert_eq!(verified_admin.scope, zora_api::TokenScope::Admin);

        // 5. tokenlist is strictly redacted: never leaks raw token or sha256_hex.
        let list1 = UbusHandler::invoke(&disp, "tokenlist", json!({}))
            .await
            .expect("tokenlist after create");
        assert_eq!(list1["success"], true);
        let list1_str = list1.to_string();
        assert!(!list1_str.contains(&ro_raw), "tokenlist must never return raw token");
        assert!(!list1_str.contains(&admin_raw), "tokenlist must never return raw token");
        assert!(!list1_str.contains("sha256_hex"), "tokenlist must never return hash field");
        assert!(
            !list1_str.contains(&verified_ro.sha256_hex),
            "tokenlist must never return sha256 digest"
        );
        let items = list1["tokens"].as_array().expect("tokens array");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["id"], ro_id);
        assert_eq!(items[0]["label"], "grafana-ro");
        assert_eq!(items[0]["scope"], "read_only");
        assert_eq!(items[0]["prefix"], zora_api::TOKEN_PREFIX);
        assert_eq!(items[1]["id"], admin_id);
        assert_eq!(items[1]["label"], "automation-admin");
        assert_eq!(items[1]["scope"], "admin");

        // 6. --read-only mode: tokenlist succeeds, tokencreate and tokenrevoke are rejected.
        let disp_ro = build_test_dispatcher_with_read_only(sd, td, true).await;
        let ro_list = UbusHandler::invoke(&disp_ro, "tokenlist", json!({}))
            .await
            .expect("tokenlist allowed under --read-only");
        assert_eq!(ro_list["success"], true);
        assert_eq!(ro_list["tokens"].as_array().unwrap().len(), 2);

        let err_create = UbusHandler::invoke(
            &disp_ro,
            "tokencreate",
            json!({ "label": "blocked", "scope": "admin" }),
        )
        .await
        .expect_err("tokencreate must fail under --read-only");
        assert_eq!(err_create.status, zora_ubus::UBUS_STATUS_PERMISSION_DENIED);

        let err_revoke = UbusHandler::invoke(
            &disp_ro,
            "tokenrevoke",
            json!({ "id": admin_id }),
        )
        .await
        .expect_err("tokenrevoke must fail under --read-only");
        assert_eq!(err_revoke.status, zora_ubus::UBUS_STATUS_PERMISSION_DENIED);

        // Also check defensive inner check in rpc_tokencreate / rpc_tokenrevoke directly.
        assert_eq!(
            disp_ro.rpc_tokencreate(&json!({ "label": "x", "scope": "admin" }))["success"],
            false
        );
        assert_eq!(
            disp_ro.rpc_tokenrevoke(&json!({ "id": admin_id }))["success"],
            false
        );

        // 7. tokenrevoke rejects unknown id cleanly and revokes even the sole admin token over ubus,
        //    taking effect immediately in zora-api TokenStore without restart.
        let missing = UbusHandler::invoke(
            &disp,
            "tokenrevoke",
            json!({ "id": "tok_0000000000000000" }),
        )
        .await
        .expect("tokenrevoke missing");
        assert_eq!(missing["success"], false);

        let rev_admin = UbusHandler::invoke(
            &disp,
            "tokenrevoke",
            json!({ "id": admin_id }),
        )
        .await
        .expect("tokenrevoke sole admin");
        assert_eq!(rev_admin["success"], true);
        assert!(
            api_store.verify_bearer(&admin_raw).is_none(),
            "revoked admin token must be rejected immediately by zora-api TokenStore"
        );
        assert!(
            api_store.verify_bearer(&ro_raw).is_some(),
            "unrevoked read_only token must remain valid"
        );

        let rev_ro = UbusHandler::invoke(
            &disp,
            "tokenrevoke",
            json!({ "id": ro_id }),
        )
        .await
        .expect("tokenrevoke ro");
        assert_eq!(rev_ro["success"], true);
        assert!(api_store.verify_bearer(&ro_raw).is_none());

        let list2 = UbusHandler::invoke(&disp, "tokenlist", json!({}))
            .await
            .expect("tokenlist empty again");
        assert_eq!(list2["tokens"], json!([]));
    }
