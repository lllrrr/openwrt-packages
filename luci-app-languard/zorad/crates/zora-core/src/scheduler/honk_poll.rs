//! 2-second live traffic / Honk / conntrack poller, 10s QoS refresh,
//! 15s WAN pulse probe, and AutoDirect final-watch accumulation.

use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::net::{TcpStream, UdpSocket};
use tokio::time::{timeout, Duration};

use crate::honk::HonkConnection;
use crate::ringlog::{DnsLogEntry, FlowLogEntry};
use crate::rpc::{
    flow_4tuple_key, is_local_redirect_dnat, is_non_proxy_ob, val_u64, ActiveFlowMeta, FlowRate2s,
    HonkPendingFlow, LanInfo, ProxyFlowDedup, ZoraDispatcher,
};
use crate::state::{
    detect_wan_dev, format_local_day, format_local_hour, is_private_or_special_ip,
    now_unix_secs, read_global_ipv6, read_json_typed,
    read_storage_policy, read_storage_policy_for_mem, read_string_bounded, read_u64_file,
    LenientU64, SeenFlowBytes, TrafficBaseline, TrafficBpsSlim, TrafficLiveSlim,
    TrafficRingSampleSlim,
};
use crate::timeslice::{
    SliceApp, SliceClient, SliceClientApp, SliceFlow, TickSnapshot, TOP_CLIENT_APPS,
};
use crate::write_util::{append_evlog, read_json_object_fresh, run_cmd_bounded, write_json_atomic};

use super::appstats::FlowDeltaEvent;
use super::parsers::match_blocked_domain;
use super::{round1, FLASH_CHECKPOINT_SEC, RINGLOG_TMP_FLUSH_SEC};

const TRAFFIC_RING_MAX: usize = 180;
const HONK_SEEN_MAX: usize = 2048;
const HONK_RETAIN_SEC: u64 = 180;
const HONK_PENDING_MAX: usize = 2048;
const HONK_PENDING_TTL_SEC: u64 = 120;
const CT_SEEN_MAX: usize = 8192;
const CT_RETAIN_SEC: u64 = 180;
const MAX_FIRST_SIGHT_FLOW_BYTES: u64 = 50 * 1024 * 1024;
const FLOW_RATES_2S_TTL_SEC: u64 = 10;
const FLOW_RATES_2S_MAX: usize = 2048;
const WAN_PULSE_MAX_SAMPLES: usize = 240;
const WAN_PULSE_MAX_IP_CHANGES: usize = 50;
const FINAL_WATCH_PENDING_MAX: usize = 500;
const FINAL_WATCH_SEEN_MAX: usize = 3000;
const FINAL_WATCH_SEEN_KEEP: usize = 1500;
const FINAL_WATCH_FLUSH_SEC: u64 = 30;
const DEFAULT_WAN_PROBE_IP: &str = "223.5.5.5";
const FALLBACK_WAN_PROBE_IP: &str = "119.29.29.29";
const ACTIVE_FLOWS_META_MAX: usize = 4096;
const FLOW_REAP_IDLE_SEC: u64 = 4;

/// Update the bounded, TTL-expiring in-memory Honk pending flow table.
///
/// Evicts entries older than `ttl_sec`, accumulates deltas for active flow IDs, and when full
/// evicts the oldest entry (lowest `last_seen`, tie-broken by flow ID) so fresh flows are never
/// silently dropped.
pub(super) fn update_honk_pending_mem(
    map: &mut HashMap<String, HonkPendingFlow>,
    updates: &[(String, u64, u64)],
    now: u64,
    ttl_sec: u64,
    max_entries: usize,
) -> usize {
    map.retain(|_, v| now.saturating_sub(v.last_seen) <= ttl_sec);
    if max_entries == 0 {
        map.clear();
        return 0;
    }
    for (id, du, dd) in updates {
        if id.is_empty() || (*du == 0 && *dd == 0) {
            continue;
        }
        if let Some(entry) = map.get_mut(id) {
            entry.up = entry.up.saturating_add(*du);
            entry.dn = entry.dn.saturating_add(*dd);
            entry.last_seen = now;
            continue;
        }
        if map.len() >= max_entries {
            if let Some(oldest_key) = map
                .iter()
                .min_by(|(ka, va), (kb, vb)| {
                    va.last_seen.cmp(&vb.last_seen).then_with(|| ka.cmp(kb))
                })
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(
            id.clone(),
            HonkPendingFlow {
                up: *du,
                dn: *dd,
                last_seen: now,
            },
        );
    }
    map.len()
}


#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct TrafficMinCur {
    t: u64,
    dd: u64,
    du: u64,
    pd: u64,
    pu: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct WpMinCur {
    t: u64,
    n: u64,
    cn_sum: f64,
    cn_n: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    cn_max: Option<f64>,
    dns_sum: f64,
    dns_n: u64,
    proxy_sum: f64,
    proxy_n: u64,
    loss: u64,
    drops: u64,
}


fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn discover_resolv_upstream_dns() -> String {
    for path in ["/tmp/resolv.conf.d/resolv.conf.auto", "/tmp/resolv.conf.auto"] {
        if let Some(raw) = read_string_bounded(Path::new(path), 8192) {
            for line in raw.lines() {
                if let Some(rest) = line.trim().strip_prefix("nameserver") {
                    if let Some(ip) = rest.split_whitespace().next() {
                        if let Ok(v4) = ip.parse::<Ipv4Addr>() {
                            if !v4.is_loopback() && !v4.is_unspecified() {
                                return v4.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    DEFAULT_WAN_PROBE_IP.to_string()
}

/// Lightweight zero-fork TCP connect RTT probe (milliseconds, 1 decimal).
async fn probe_tcp_rtt_ms(ip: &str, port: u16, timeout_ms: u64) -> Option<f64> {
    let addr: IpAddr = ip.parse().ok()?;
    let sock_addr = SocketAddr::new(addr, port);
    let start = Instant::now();
    match timeout(
        Duration::from_millis(timeout_ms),
        TcpStream::connect(sock_addr),
    )
    .await
    {
        Ok(Ok(_stream)) => Some(round1(start.elapsed().as_secs_f64() * 1000.0)),
        _ => None,
    }
}

/// Lightweight zero-fork UDP DNS RTT probe using a minimal A query for `www.baidu.com`.
async fn probe_udp_dns_rtt_ms(target_ip: &str, timeout_ms: u64) -> Option<f64> {
    let addr: IpAddr = target_ip.parse().ok()?;
    let bind_addr = match addr {
        IpAddr::V4(_) => "0.0.0.0:0",
        IpAddr::V6(_) => "[::]:0",
    };
    let sock = UdpSocket::bind(bind_addr).await.ok()?;
    let dst = SocketAddr::new(addr, 53);
    // Standard 31-byte DNS query: ID=0x5a52, RD=1, QDCOUNT=1, QNAME=www.baidu.com, QTYPE=A, QCLASS=IN
    let query: [u8; 31] = [
        0x5a, 0x52, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, b'w', b'w',
        b'w', 0x05, b'b', b'a', b'i', b'd', b'u', 0x03, b'c', b'o', b'm', 0x00, 0x00, 0x01, 0x00,
        0x01,
    ];
    let start = Instant::now();
    sock.send_to(&query, dst).await.ok()?;
    let mut buf = [0u8; 256];
    match timeout(Duration::from_millis(timeout_ms), sock.recv_from(&mut buf)).await {
        Ok(Ok((n, _))) if n >= 12 && buf[0] == 0x5a && buf[1] == 0x52 => {
            Some(round1(start.elapsed().as_secs_f64() * 1000.0))
        }
        _ => None,
    }
}

fn compute_pulse_stats(samples: &[Value]) -> (Option<f64>, f64) {
    let mut rtts = Vec::with_capacity(samples.len().min(60));
    let mut total = 0u64;
    let mut lost = 0u64;
    let start_idx = samples.len().saturating_sub(60);
    for s in &samples[start_idx..] {
        total += 1;
        if let Some(ms) = s.get("cn_ms").and_then(|v| v.as_f64()) {
            if ms.is_finite() && ms >= 0.0 {
                rtts.push(ms);
            }
        }
        if s.get("cn_loss").and_then(|v| v.as_u64()).unwrap_or(0) > 0 {
            lost += 1;
        }
    }
    let loss_pct = if total > 0 {
        round1((lost as f64) * 100.0 / (total as f64))
    } else {
        0.0
    };
    let jitter_ms = if rtts.len() >= 2 {
        let mut diff_sum = 0.0f64;
        for pair in rtts.windows(2) {
            diff_sum += (pair[1] - pair[0]).abs();
        }
        Some(round1(diff_sum / ((rtts.len() - 1) as f64)))
    } else {
        None
    };
    (jitter_ms, loss_pct)
}

/// Compute a safe incremental flow byte delta.
/// - Normal monotonic growth (`cur >= prev`): returns `cur - prev`.
/// - First sight (`None`) or counter reset / port reuse (`cur < prev`):
///   returns `cur` when `cur <= MAX_FIRST_SIGHT_FLOW_BYTES` (preserves short-lived
///   burst flows), or `0` when `cur > MAX_FIRST_SIGHT_FLOW_BYTES` (baseline-only so
///   a pre-existing multi-GB flow can never inject a fake lifetime spike).
pub(super) fn safe_flow_delta(cur: u64, prev: Option<u64>) -> u64 {
    match prev {
        Some(p) if cur >= p => cur - p,
        _ if cur <= MAX_FIRST_SIGHT_FLOW_BYTES => cur,
        _ => 0,
    }
}

/// Carry forward recently-seen flow baselines absent from the current poll (e.g.
/// Linux `/proc/net/nf_conntrack` seq_file bucket-mutation skips) so reappearance
/// computes an incremental delta instead of dumping lifetime bytes. Prefers newest `t`.
fn retain_recent_seen_flows(
    cur: &mut HashMap<String, SeenFlowBytes>,
    prev: HashMap<String, SeenFlowBytes>,
    now: u64,
    retain_sec: u64,
    max_entries: usize,
) {
    if cur.len() >= max_entries {
        return;
    }
    let remaining = max_entries - cur.len();
    let mut carry: Vec<(String, SeenFlowBytes)> = prev
        .into_iter()
        .filter(|(k, v)| !cur.contains_key(k) && now.saturating_sub(v.t) <= retain_sec)
        .collect();
    if carry.len() > remaining {
        carry.sort_unstable_by(|a, b| b.1.t.cmp(&a.1.t).then_with(|| a.0.cmp(&b.0)));
        carry.truncate(remaining);
    }
    for (k, v) in carry {
        cur.insert(k, v);
    }
}

fn prune_sorted_keys(map: &mut Map<String, Value>, keep: usize) {
    if map.len() <= keep {
        return;
    }
    let mut keys: Vec<String> = map.keys().cloned().collect();
    keys.sort();
    let drop_n = keys.len().saturating_sub(keep);
    for k in keys.into_iter().take(drop_n) {
        map.remove(&k);
    }
}

fn add_4way_bucket(
    bucket: &mut Map<String, Value>,
    ip: &str,
    du: u64,
    dd: u64,
    pu: u64,
    pd: u64,
) {
    let cur_du = val_u64(bucket.get("du")).saturating_add(du);
    let cur_dd = val_u64(bucket.get("dd")).saturating_add(dd);
    let cur_pu = val_u64(bucket.get("pu")).saturating_add(pu);
    let cur_pd = val_u64(bucket.get("pd")).saturating_add(pd);
    bucket.insert("du".to_string(), json!(cur_du));
    bucket.insert("dd".to_string(), json!(cur_dd));
    bucket.insert("pu".to_string(), json!(cur_pu));
    bucket.insert("pd".to_string(), json!(cur_pd));
    let dev_entry = bucket
        .entry("dev".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !dev_entry.is_object() {
        *dev_entry = Value::Object(Map::new());
    }
    if let Some(dev_map) = dev_entry.as_object_mut() {
        let arr = dev_map
            .get(ip)
            .and_then(|v| v.as_array())
            .map(|a| {
                [
                    val_u64(a.first()).saturating_add(du),
                    val_u64(a.get(1)).saturating_add(dd),
                    val_u64(a.get(2)).saturating_add(pu),
                    val_u64(a.get(3)).saturating_add(pd),
                ]
            })
            .unwrap_or([du, dd, pu, pd]);
        dev_map.insert(ip.to_string(), json!(arr));
    }
}


fn apply_final_watch_deltas(
    pending: &mut Map<String, Value>,
    seen: &Map<String, Value>,
    deltas: HashMap<String, (u64, u64)>,
) -> bool {
    let mut dirty = false;
    let mut items: Vec<(String, (u64, u64))> = deltas.into_iter().collect();
    items.sort_by(|a, b| a.0.cmp(&b.0));
    for (target, (add_n, add_b)) in items {
        if add_n == 0 || add_b == 0 || seen.contains_key(&target) {
            continue;
        }
        if !pending.contains_key(&target) && pending.len() >= FINAL_WATCH_PENDING_MAX {
            continue;
        }
        let mut entry = pending
            .get(&target)
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let n = val_u64(entry.get("n")).saturating_add(add_n);
        let b = val_u64(entry.get("b")).saturating_add(add_b);
        entry.insert("n".to_string(), json!(n));
        entry.insert("b".to_string(), json!(b));
        pending.insert(target, Value::Object(entry));
        dirty = true;
    }
    dirty
}


impl ZoraDispatcher {
    // =========================================================================
    // 1. honkpoll — 2s live traffic ring + Honk delta + eBPF DNS cache sync
    // =========================================================================
    pub(crate) async fn rpc_honkpoll(&self) -> Value {
        if let Err(msg) = self.ensure_writable("honkpoll") {
            return json!({ "success": false, "running": true, "error": msg });
        }
        let _poll_guard = self.honkpoll_lock.lock().await;

        let info = self.honk.detect_engine().await;
        let conns_live = if info.engine != "none" {
            self.honk.fetch_connections(&info).await
        } else {
            Vec::new()
        };
        let nft_up_drop_deltas = self.sample_nft_up_drop_deltas().await;
        let now = now_unix_secs();
        let now_ms = self.mono_ms();

        let (res, final_notify) = self.honkpoll_with_conns_at_with_notify_and_drops(
            now,
            now_ms,
            &info.engine,
            &conns_live,
            nft_up_drop_deltas.as_ref(),
        );
        if let Some((title, body)) = final_notify {
            self.dispatch_notify_event("final_fallback", &title, &body)
                .await;
        }
        res
    }

    async fn sample_nft_up_drop_deltas(&self) -> Option<HashMap<String, u64>> {
        if !self.cfg.run_nft_selfcheck
            || self.cfg.read_only
            || !self.has_active_nft_up_limits.load(Ordering::Acquire)
        {
            return None;
        }
        let Ok((0, stdout, _)) =
            run_cmd_bounded("nft", &["list", "table", "inet", "zora_limit"], 2).await
        else {
            return None;
        };
        let cur = crate::rpc_write_qos_domains::parse_zora_limit_up_drop_bytes(&stdout);
        let mut prev = self
            .nft_up_drop_prev
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let deltas = crate::rpc_write_qos_domains::compute_nft_up_drop_deltas(&mut prev, &cur);
        (!deltas.is_empty()).then_some(deltas)
    }

    #[cfg(test)]
    pub(super) fn honkpoll_with_conns(&self, now: u64, engine: &str, conns_live: &[HonkConnection]) -> Value {
        self.honkpoll_with_conns_at(now, now.saturating_mul(1000), engine, conns_live)
    }

    #[cfg(test)]
    pub(super) fn honkpoll_with_conns_at(
        &self,
        now: u64,
        now_ms: u64,
        engine: &str,
        conns_live: &[HonkConnection],
    ) -> Value {
        self.honkpoll_with_conns_at_with_notify_and_drops(now, now_ms, engine, conns_live, None)
            .0
    }

    #[cfg(test)]
    pub(super) fn honkpoll_with_conns_at_with_drops(
        &self,
        now: u64,
        now_ms: u64,
        engine: &str,
        conns_live: &[HonkConnection],
        nft_up_drop_deltas: Option<&HashMap<String, u64>>,
    ) -> Value {
        self.honkpoll_with_conns_at_with_notify_and_drops(
            now,
            now_ms,
            engine,
            conns_live,
            nft_up_drop_deltas,
        )
        .0
    }

    fn honkpoll_with_conns_at_with_notify_and_drops(
        &self,
        now: u64,
        now_ms: u64,
        engine: &str,
        conns_live: &[HonkConnection],
        nft_up_drop_deltas: Option<&HashMap<String, u64>>,
    ) -> (Value, Option<(String, String)>) {
        let lan = self.read_lan_info();
        let live_path = self.tmp_path("zora-traffic-live.json");
        // Short lock: snapshot/take only the mutable hot-path state, then release the mutex
        // during conntrack parsing and app matching so RPC readers are never stalled.
        let (
            prev_ts,
            last_sample_ms,
            reset_epoch,
            prev_seen,
            prev_ct,
            prev_wan,
            mut ring,
        ) = {
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            (
                ram.live.ts,
                ram.last_sample_ms,
                ram.reset_epoch,
                std::mem::take(&mut ram.seen),
                std::mem::take(&mut ram.ct),
                ram.wan.take(),
                ram.live.ring.clone(),
            )
        };
        let mono_sec = (now_ms / 1000).max(1);
        let raw_dt_ms = last_sample_ms.map_or(0, |prev_ms| now_ms.saturating_sub(prev_ms));
        let dt_ms = if (200..=120_000).contains(&raw_dt_ms) {
            raw_dt_ms
        } else {
            2000
        };
        let dt_ms_u = dt_ms.max(1);
        let dt_secs_rounded = ((dt_ms + 500) / 1000).max(1);
        let rate_bps = |bytes: u64| -> u64 {
            ((bytes as u128).saturating_mul(1000) / (dt_ms_u as u128)).min(u64::MAX as u128)
                as u64
        };
        let cold_start =
            last_sample_ms.is_none_or(|prev_ms| now_ms < prev_ms || now_ms - prev_ms > 120_000);
        let _ = prev_ts;

        let mut delta_by_ip: HashMap<String, [u64; 4]> = HashMap::new(); // [du, dd, pu, pd]
        let mut conns_by_ip: HashMap<String, u64> = HashMap::new();
        let mut direct_conns_by_ip: HashMap<String, u64> = HashMap::new();
        let mut proxy_conns_by_ip: HashMap<String, u64> = HashMap::new();
        let mut seen_dedup = ProxyFlowDedup::with_capacity(conns_live.len());
        let mut flow_deltas_2s: HashMap<String, (u64, u64)> =
            HashMap::with_capacity(conns_live.len());
        let mut flow_sightings: Vec<(String, ActiveFlowMeta)> =
            Vec::with_capacity(conns_live.len());
        let mut app_flow_deltas: Vec<FlowDeltaEvent> = Vec::new();
        let mut ip_names = self.build_ip_name_map();
        let tunnel_ing = self.tunnel_ingress_snapshot();
        for (tip, tp) in &tunnel_ing.peers {
            if !tp.name.is_empty() {
                ip_names.entry(tip.clone()).or_insert_with(|| tp.name.clone());
            }
        }
        let app_matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let mut added_honk_bytes = 0u64;

        // 1a. Honk connection incremental byte accounting -> pure-RAM seen map +
        // bounded TTL in-memory `honk_pending_mem` (zero per-tick tmpfs writes).
        if !self.cfg.read_only && !self.honk_pending_legacy_cleaned.load(Ordering::Acquire) {
            match fs::remove_file(self.tmp_path("zora-honk-pending.json")) {
                Ok(()) => self.honk_pending_legacy_cleaned.store(true, Ordering::Release),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    self.honk_pending_legacy_cleaned.store(true, Ordering::Release)
                }
                Err(_) => {}
            }
        }
        let proxy_active = !engine.is_empty() && !engine.eq_ignore_ascii_case("none");
        let engine_primed = proxy_active
            && self
                .honk_primed_engine
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_deref()
                == Some(engine);
        let honk_cold = cold_start || !engine_primed;
        let mut pending_updates: Vec<(String, u64, u64)> = Vec::new();
        let mut cur_seen: HashMap<String, SeenFlowBytes> =
            HashMap::with_capacity(conns_live.len().min(HONK_SEEN_MAX));
        let mut final_conns: Vec<(&HonkConnection, u64)> = Vec::new();

        for c in conns_live {
            if c.id.is_empty() {
                continue;
            }
            let src_ip = LanInfo::normalize_ip(&c.src_ip);
            if src_ip.is_empty() {
                continue;
            }
            let dst_ip = LanInfo::normalize_ip(&c.dst_ip);
            let k4 =
                seen_dedup.insert_proxy_flow(&c.network, &src_ip, c.src_port, &dst_ip, c.dst_port);

            let seen_key = format!("{engine}|{}|{k4}", c.id);
            let old = prev_seen.get(&seen_key);
            let recorded = if cur_seen.len() < HONK_SEEN_MAX || cur_seen.contains_key(&seen_key) {
                cur_seen.insert(
                    seen_key,
                    SeenFlowBytes {
                        u: c.up,
                        d: c.dn,
                        t: mono_sec,
                    },
                );
                true
            } else {
                false
            };
            let (du, dd) = if old.is_none() && !recorded {
                (0, 0)
            } else {
                (
                    safe_flow_delta(c.up, old.map(|o| o.u)),
                    safe_flow_delta(c.dn, old.map(|o| o.d)),
                )
            };
            let is_lan_src = lan.is_lan_client(&src_ip);
            let ing_src = if is_lan_src {
                None
            } else {
                tunnel_ing.match_ip(&src_ip)
            };
            let is_client_src = is_lan_src
                || ing_src
                    .as_ref()
                    .is_some_and(|ing| !(ing.is_local_endpoint && is_private_or_special_ip(&dst_ip)));
            if is_client_src {
                *conns_by_ip.entry(src_ip.clone()).or_insert(0) += 1;
                let domain = if !c.domain.is_empty() {
                    c.domain.clone()
                } else if !dst_ip.is_empty() {
                    self.ebpf
                        .dns_lookup(&dst_ip)
                        .map(|s| s.host)
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                let is_direct = c.is_direct
                    || is_non_proxy_ob(&c.outbound)
                    || (!c.node.is_empty() && is_non_proxy_ob(&c.node));
                if is_direct {
                    *direct_conns_by_ip.entry(src_ip.clone()).or_insert(0) += 1;
                } else {
                    *proxy_conns_by_ip.entry(src_ip.clone()).or_insert(0) += 1;
                }
                let mode = if is_direct { "direct" } else { "proxy" };
                let outbound = if c.outbound.is_empty() {
                    mode.to_string()
                } else {
                    c.outbound.clone()
                };
                let proto = if c.network.is_empty() {
                    "tcp".to_string()
                } else {
                    c.network.to_ascii_lowercase()
                };
                let app = app_matcher.match_flow(&domain, &dst_ip).to_string();
                let client_name = ip_names.get(&src_ip).cloned().unwrap_or_default();
                if !honk_cold && (du > 0 || dd > 0) {
                    app_flow_deltas.push(FlowDeltaEvent {
                        dev_ip: src_ip.clone(),
                        dst_ip: dst_ip.clone(),
                        domain: domain.clone(),
                        app: app.clone(),
                        up: du,
                        dn: dd,
                        is_proxy: !is_direct,
                        outbound: c.outbound.clone(),
                        node: c.node.clone(),
                    });
                }
                flow_sightings.push((
                    k4.clone(),
                    ActiveFlowMeta {
                        start_ts: now,
                        last_seen: now,
                        last_seen_mono: mono_sec,
                        client_ip: src_ip.clone(),
                        client_name,
                        domain,
                        dst_ip: dst_ip.clone(),
                        dst_port: c.dst_port,
                        proto,
                        app,
                        outbound,
                        node: c.node.clone(),
                        mode: mode.to_string(),
                        is_final: c.is_final,
                        up: c.up,
                        dn: c.dn,
                    },
                ));
                if !honk_cold {
                    let fr = flow_deltas_2s.entry(k4).or_insert((0, 0));
                    fr.0 = fr.0.saturating_add(du);
                    fr.1 = fr.1.saturating_add(dd);
                }
            }
            if du == 0 && dd == 0 {
                continue;
            }
            final_conns.push((c, du.saturating_add(dd)));
            added_honk_bytes = added_honk_bytes.saturating_add(du).saturating_add(dd);

            if !honk_cold && is_client_src {
                let is_proxy = !c.is_direct
                    && !is_non_proxy_ob(&c.outbound)
                    && (c.node.is_empty() || !is_non_proxy_ob(&c.node));
                let slot = delta_by_ip.entry(src_ip.clone()).or_insert([0; 4]);
                if is_proxy {
                    slot[2] = slot[2].saturating_add(du);
                    slot[3] = slot[3].saturating_add(dd);
                } else {
                    slot[0] = slot[0].saturating_add(du);
                    slot[1] = slot[1].saturating_add(dd);
                }
            }

            pending_updates.push((c.id.clone(), du, dd));
        }
        // Retain recently seen flows so short-gap polls don't double-count.
        retain_recent_seen_flows(&mut cur_seen, prev_seen, mono_sec, HONK_RETAIN_SEC, HONK_SEEN_MAX);

        // 1b. Direct traffic via Linux ctnetlink primary (graceful fallback to /proc/net/nf_conntrack)
        let ct_cold = cold_start || prev_ct.is_empty();
        let ct_entries = self
            .ctnetlink
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .read_entries(&self.cfg.conntrack_path)
            .0;
        let mut cur_ct: HashMap<String, SeenFlowBytes> =
            HashMap::with_capacity(ct_entries.len().min(CT_SEEN_MAX));

        for e in ct_entries {
            let orig_src = LanInfo::normalize_ip(&e.orig_src);
            let orig_dst = LanInfo::normalize_ip(&e.orig_dst);
            let rep_src = LanInfo::normalize_ip(&e.rep_src);
            let (client_ip, rem_ip, dir_in, wan_flip, ob_label) = if lan.is_lan_client(&orig_src)
                && !is_private_or_special_ip(&orig_dst)
                && !lan.is_lan_client(&orig_dst)
            {
                // Local REDIRECT DNAT (e.g. OpenClash Redirect -> 7892) or hairpin NAT:
                // reply.src is the router/LAN IP rather than the public remote host.
                if is_local_redirect_dnat(&rep_src) {
                    continue;
                }
                (orig_src.clone(), orig_dst.clone(), false, false, "direct")
            } else if lan.is_lan_client(&rep_src)
                && !is_private_or_special_ip(&orig_src)
                && !lan.is_lan_client(&orig_src)
            {
                (rep_src.clone(), orig_src.clone(), true, false, "direct")
            } else if let Some(t) =
                tunnel_ing.classify_conntrack(&orig_src, &orig_dst, &rep_src, &lan.primary_ip)
            {
                t
            } else {
                continue;
            };
            let (lan_port, rem_port) = if dir_in {
                (e.orig_dport, e.orig_sport)
            } else {
                (e.orig_sport, e.orig_dport)
            };
            let k4 = flow_4tuple_key(&client_ip, lan_port, &rem_ip, rem_port);
            let key = format!(
                "{}|{}:{}>{}:{}",
                e.proto, orig_src, e.orig_sport, orig_dst, e.orig_dport
            );
            // Always record conntrack baseline so flows leaving Honk before conntrack expires
            // do not cause a cumulative spike on the next poll.
            let recorded = if cur_ct.len() < CT_SEEN_MAX || cur_ct.contains_key(&key) {
                cur_ct.insert(
                    key.clone(),
                    SeenFlowBytes {
                        u: e.orig_bytes,
                        d: e.rep_bytes,
                        t: mono_sec,
                    },
                );
                true
            } else {
                false
            };
            if seen_dedup.matches_conntrack(&e.proto, &client_ip, lan_port, &rem_ip, rem_port) {
                continue;
            }

            *conns_by_ip.entry(client_ip.clone()).or_insert(0) += 1;
            *direct_conns_by_ip.entry(client_ip.clone()).or_insert(0) += 1;
            let effective_in = dir_in ^ wan_flip;
            let (ct_domain, ct_app) = {
                let (up_ct, dn_ct) = if effective_in {
                    (e.rep_bytes, e.orig_bytes)
                } else {
                    (e.orig_bytes, e.rep_bytes)
                };
                let domain = if !rem_ip.is_empty() {
                    self.ebpf
                        .dns_lookup(&rem_ip)
                        .map(|s| s.host)
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                let app = app_matcher.match_flow(&domain, &rem_ip).to_string();
                let client_name = ip_names.get(&client_ip).cloned().unwrap_or_default();
                let proto = if e.proto.is_empty() {
                    "tcp".to_string()
                } else {
                    e.proto.to_ascii_lowercase()
                };
                flow_sightings.push((
                    k4.clone(),
                    ActiveFlowMeta {
                        start_ts: now,
                        last_seen: now,
                        last_seen_mono: mono_sec,
                        client_ip: client_ip.clone(),
                        client_name,
                        domain: domain.clone(),
                        dst_ip: rem_ip.clone(),
                        dst_port: rem_port,
                        proto,
                        app: app.clone(),
                        outbound: ob_label.to_string(),
                        node: String::new(),
                        mode: "direct".to_string(),
                        is_final: false,
                        up: up_ct,
                        dn: dn_ct,
                    },
                ));
                (domain, app)
            };
            if !ct_cold {
                let old = prev_ct.get(&key);
                if old.is_none() && !recorded {
                    continue;
                }
                let d1 = safe_flow_delta(e.orig_bytes, old.map(|o| o.u));
                let d2 = safe_flow_delta(e.rep_bytes, old.map(|o| o.d));
                let (du_ct, dd_ct) = if effective_in { (d2, d1) } else { (d1, d2) };
                let fr = flow_deltas_2s.entry(k4).or_insert((0, 0));
                fr.0 = fr.0.saturating_add(du_ct);
                fr.1 = fr.1.saturating_add(dd_ct);
                if d1 > 0 || d2 > 0 {
                    app_flow_deltas.push(FlowDeltaEvent {
                        dev_ip: client_ip.clone(),
                        dst_ip: rem_ip.clone(),
                        domain: ct_domain,
                        app: ct_app,
                        up: du_ct,
                        dn: dd_ct,
                        is_proxy: false,
                        outbound: ob_label.to_string(),
                        node: String::new(),
                    });
                    let slot = delta_by_ip.entry(client_ip).or_insert([0; 4]);
                    slot[0] = slot[0].saturating_add(du_ct);
                    slot[1] = slot[1].saturating_add(dd_ct);
                }
            }
        }
        // Carry forward recently-seen conntrack baselines so transient seq_file skips during
        // concurrent hash-bucket mutations never trigger a lifetime byte dump on the next poll.
        retain_recent_seen_flows(&mut cur_ct, prev_ct, mono_sec, CT_RETAIN_SEC, CT_SEEN_MAX);

        // 1b-ter. Subtract `inet zora_limit` (`zora-lim:up:<ip>`) dropped bytes from conntrack
        // `direct_up` (`slot[0]`), because `nf_conntrack` increments in PREROUTING before
        // `filter forward priority -2` drops excess upload packets.
        if !ct_cold {
            if let Some(drops) = nft_up_drop_deltas {
                for (ip, &dropped) in drops {
                    if dropped == 0 {
                        continue;
                    }
                    if let Some(slot) = delta_by_ip.get_mut(ip) {
                        slot[0] = slot[0].saturating_sub(dropped);
                    }
                }
            }
        }

        // 1c. WAN interface total bytes baseline (re-baseline on interface switch or sysfs miss
        // to prevent PPPoE flap counter spikes).
        let wan_dev = detect_wan_dev();
        let wan_rx_opt = read_u64_file(Path::new(&format!(
            "/sys/class/net/{wan_dev}/statistics/rx_bytes"
        )));
        let wan_tx_opt = read_u64_file(Path::new(&format!(
            "/sys/class/net/{wan_dev}/statistics/tx_bytes"
        )));
        let (d_wrx, d_wtx, new_wan) = match (wan_rx_opt, wan_tx_opt) {
            (Some(wan_rx), Some(wan_tx)) => {
                let (rx_d, tx_d) = match prev_wan {
                    Some(pw) if !cold_start && pw.dev == wan_dev => (
                        wan_rx.saturating_sub(pw.rx),
                        wan_tx.saturating_sub(pw.tx),
                    ),
                    _ => (0, 0),
                };
                (
                    rx_d,
                    tx_d,
                    Some(TrafficBaseline {
                        rx: wan_rx,
                        tx: wan_tx,
                        ts: now,
                        dev: wan_dev,
                    }),
                )
            }
            _ => (0, 0, None),
        };

        // 1d. Compute per-device bps & aggregate 4-way ring point (pure RAM)
        let mut bps_map: HashMap<String, crate::state::MaybeObj<TrafficBpsSlim>> =
            HashMap::with_capacity(delta_by_ip.len());
        let (mut raw_du, mut raw_dd, mut raw_pu, mut raw_pd) = (0u64, 0u64, 0u64, 0u64);
        let (mut tot_du, mut tot_dd, mut tot_pu, mut tot_pd) = (0u64, 0u64, 0u64, 0u64);
        for (ip, d) in &delta_by_ip {
            raw_du = raw_du.saturating_add(d[0]);
            raw_dd = raw_dd.saturating_add(d[1]);
            raw_pu = raw_pu.saturating_add(d[2]);
            raw_pd = raw_pd.saturating_add(d[3]);
            let du_r = rate_bps(d[0]);
            let dd_r = rate_bps(d[1]);
            let pu_r = rate_bps(d[2]);
            let pd_r = rate_bps(d[3]);
            tot_du = tot_du.saturating_add(du_r);
            tot_dd = tot_dd.saturating_add(dd_r);
            tot_pu = tot_pu.saturating_add(pu_r);
            tot_pd = tot_pd.saturating_add(pd_r);
            bps_map.insert(
                ip.clone(),
                crate::state::MaybeObj(Some(TrafficBpsSlim {
                    du: du_r,
                    dd: dd_r,
                    pu: pu_r,
                    pd: pd_r,
                })),
            );
        }

        let make_ring_point = |ts: u64,
                               dt_ms_val: u64,
                               bdu: u64,
                               bdd: u64,
                               bpu: u64,
                               bpd: u64|
         -> TrafficRingSampleSlim {
            let dtv = dt_ms_val.max(1);
            let r = |bytes: u64| -> u64 {
                ((bytes as u128).saturating_mul(1000) / (dtv as u128)).min(u64::MAX as u128)
                    as u64
            };
            let du = r(bdu);
            let dd = r(bdd);
            let pu = r(bpu);
            let pd = r(bpd);
            TrafficRingSampleSlim {
                ts,
                dt: Some(serde_json::Number::from(((dtv + 500) / 1000).max(1))),
                dt_ms: Some(dtv),
                dn: Some(dd.saturating_add(pd)),
                up: Some(du.saturating_add(pu)),
                dd,
                du,
                pd,
                pu,
                bdd: Some(bdd),
                bdu: Some(bdu),
                bpd: Some(bpd),
                bpu: Some(bpu),
            }
        };
        if !cold_start {
            if let Some(last) = ring.last_mut().filter(|p| p.ts == now) {
                if let (Some(bdu), Some(bdd), Some(bpu), Some(bpd)) =
                    (last.bdu, last.bdd, last.bpu, last.bpd)
                {
                    let combined_ms = last.dt_ms.unwrap_or(0).saturating_add(dt_ms_u);
                    *last = make_ring_point(
                        now,
                        combined_ms,
                        bdu.saturating_add(raw_du),
                        bdd.saturating_add(raw_dd),
                        bpu.saturating_add(raw_pu),
                        bpd.saturating_add(raw_pd),
                    );
                } else {
                    *last = make_ring_point(now, dt_ms_u, raw_du, raw_dd, raw_pu, raw_pd);
                }
            } else {
                ring.push(make_ring_point(now, dt_ms_u, raw_du, raw_dd, raw_pu, raw_pd));
            }
            if ring.len() > TRAFFIC_RING_MAX {
                let drop_n = ring.len() - TRAFFIC_RING_MAX;
                ring.drain(0..drop_n);
            }
        }

        let mut new_live = TrafficLiveSlim {
            ts: now,
            dt: dt_secs_rounded,
            dt_ms: dt_ms_u,
            bps: bps_map,
            conns: conns_by_ip,
            direct_conns: Some(
                direct_conns_by_ip
                    .into_iter()
                    .map(|(k, v)| (k, LenientU64(v)))
                    .collect(),
            ),
            proxy_conns: Some(
                proxy_conns_by_ip
                    .into_iter()
                    .map(|(k, v)| (k, LenientU64(v)))
                    .collect(),
            ),
            capped: HashMap::new(),
            ring,
        };
        let (committed, snapshot_doc) = {
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if ram.reset_epoch != reset_epoch {
                (false, None)
            } else {
                // Preserve live capped-client mutations applied while unlocked during conntrack scan.
                new_live.capped = std::mem::take(&mut ram.live.capped);
                ram.seen = cur_seen;
                ram.ct = cur_ct;
                ram.wan = new_wan;
                ram.live = new_live;
                ram.generation = ram.generation.wrapping_add(1);
                ram.last_sample_ms = Some(now_ms.max(1));
                *self
                    .honk_primed_engine
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) =
                    proxy_active.then(|| engine.to_string());
                let should_write_snapshot = !self.cfg.read_only
                    && (ram.last_live_snapshot_write_ms == 0
                        || now_ms.saturating_sub(ram.last_live_snapshot_write_ms) >= 2000
                        || cold_start);
                let doc = should_write_snapshot
                    .then(|| serde_json::to_value(&ram.live).ok())
                    .flatten();
                (true, doc)
            }
        };
        if !committed {
            // A concurrent trafficreset wiped state mid-poll; discard this candidate sample.
            return (
                json!({
                    "success": true,
                    "running": true,
                    "bytes": 0,
                    "flows": 0,
                    "engine": engine,
                    "ebpf_dns": 0,
                }),
                None,
            );
        }
        if let Some(doc) = snapshot_doc {
            if write_json_atomic(&live_path, &doc, 0o644).is_ok() {
                self.cache.invalidate(&live_path);
                let mut ram = self
                    .traffic_ram
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                ram.last_live_snapshot_write_ms = now_ms;
            }
        }

        // 1a-ter. Final fallback observer + pending flow accounting run only after commit.
        let final_deltas = if !final_conns.is_empty() {
            self.collect_final_watch_deltas(&final_conns)
        } else {
            Vec::new()
        };
        let final_notify = self.update_final_watch(now, &final_deltas, false);
        let pending_flows_count = {
            let mut pend_mem = self
                .honk_pending_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            update_honk_pending_mem(
                &mut pend_mem,
                &pending_updates,
                mono_sec,
                HONK_PENDING_TTL_SEC,
                HONK_PENDING_MAX,
            )
        };

        // 1b-bis. Publish unified per-flow rates for liveflows (same monotonic dt as delta_by_ip).
        {
            let mut rates = self
                .flow_rates_2s
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for (k4, &(du, dd)) in &flow_deltas_2s {
                rates.insert(
                    k4.clone(),
                    FlowRate2s {
                        up_bps: rate_bps(du),
                        dn_bps: rate_bps(dd),
                        ts: mono_sec,
                    },
                );
            }
            rates.retain(|_, r| mono_sec >= r.ts && mono_sec - r.ts <= FLOW_RATES_2S_TTL_SEC);
            if rates.len() > FLOW_RATES_2S_MAX {
                let excess = rates.len() - FLOW_RATES_2S_MAX;
                let mut oldest: Vec<(u64, String)> =
                    rates.iter().map(|(k, r)| (r.ts, k.clone())).collect();
                oldest.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
                for (_, k) in oldest.into_iter().take(excess) {
                    rates.remove(&k);
                }
            }
        }

        // 1e. Roll 1-minute RRD + hourly/daily history on tmpfs (flash checkpoint happens on 900s/shutdown)
        if !cold_start {
            self.sched_update_traffic_rrd(
                now,
                &delta_by_ip,
                raw_dd,
                raw_du,
                raw_pd,
                raw_pu,
                d_wrx,
                d_wtx,
            );
        }

        // 1e-bis. Accumulate appstats / devapps / app-dests in memory (tmpfs flush <=15s;
        // flash appstats.json flush on day rollover, ~55s tick, or shutdown).
        if !app_flow_deltas.is_empty() {
            self.record_app_flow_deltas_with_mono(now, mono_sec, &app_flow_deltas);
        }

        // 1f. Sync eBPF DNS cache snapshot to tmpfs (strictly bounded at 512 entries)
        let dns_snap = self.ebpf.dns_snapshot(512);
        let dns_count = dns_snap.len();
        if dns_count > 0 {
            let mut dns_map = Map::with_capacity(dns_count);
            for d in dns_snap {
                dns_map.insert(
                    d.ip,
                    json!({ "h": d.host, "t": d.ts, "c": d.cnames, "if": d.ifindex }),
                );
            }
            let _ = write_json_atomic(
                &self.tmp_path("zora-dns-ebpf.json"),
                &json!({ "ts": now, "entries": Value::Object(dns_map) }),
                0o644,
            );
        }

        // 1g. Track active flows & reap closed flows (>= 4s idle) into flow_log ring
        let mut closed_flows: Vec<FlowLogEntry> = Vec::new();
        {
            let mut active = self
                .active_flows_meta
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for (k4, sighted) in flow_sightings {
                if let Some(meta) = active.get_mut(&k4) {
                    meta.last_seen = now;
                    meta.last_seen_mono = mono_sec;
                    meta.up = meta.up.max(sighted.up);
                    meta.dn = meta.dn.max(sighted.dn);
                    if meta.domain.is_empty() && !sighted.domain.is_empty() {
                        meta.domain = sighted.domain;
                    }
                    if meta.node.is_empty() && !sighted.node.is_empty() {
                        meta.node = sighted.node;
                    }
                    if meta.app.is_empty() && !sighted.app.is_empty() {
                        meta.app = sighted.app;
                    }
                    if meta.client_name.is_empty() && !sighted.client_name.is_empty() {
                        meta.client_name = sighted.client_name;
                    }
                } else if active.len() < ACTIVE_FLOWS_META_MAX {
                    active.insert(k4, sighted);
                }
            }
            let stale_keys: Vec<String> = active
                .iter()
                .filter(|(_, m)| mono_sec.saturating_sub(m.last_seen_mono) >= FLOW_REAP_IDLE_SEC)
                .map(|(k, _)| k.clone())
                .collect();
            for k in stale_keys {
                if let Some(meta) = active.remove(&k) {
                    let bytes = meta.up.saturating_add(meta.dn);
                    if bytes > 0 {
                        closed_flows.push(FlowLogEntry {
                            ts: meta.last_seen,
                            start_ts: meta.start_ts,
                            client_ip: meta.client_ip,
                            client_name: meta.client_name,
                            domain: meta.domain,
                            dst_ip: meta.dst_ip,
                            dst_port: meta.dst_port,
                            proto: meta.proto,
                            app: meta.app,
                            outbound: meta.outbound,
                            node: meta.node,
                            mode: meta.mode,
                            up: meta.up,
                            dn: meta.dn,
                            bytes,
                        });
                    }
                }
            }
        }
        closed_flows.sort_unstable_by(|a, b| {
            a.ts.cmp(&b.ts)
                .then_with(|| a.start_ts.cmp(&b.start_ts))
                .then_with(|| a.client_ip.cmp(&b.client_ip))
                .then_with(|| a.dst_ip.cmp(&b.dst_ip))
                .then_with(|| a.dst_port.cmp(&b.dst_port))
        });
        {
            let mut fl = self.flow_log.lock().unwrap_or_else(|e| e.into_inner());
            if !closed_flows.is_empty() {
                self.logs_bridge.enqueue_flows(&closed_flows);
                fl.extend(closed_flows);
            }
            fl.flush_tmp_if_due(mono_sec, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        }

        // 1g-bis. Record compact in-RAM 2s time-slice frame (zero flash/syscalls/HTTP).
        // Skip cold_start baseline ticks (consistent with 1d/1e) so startup never injects a zero frame.
        if !self.cfg.read_only && !cold_start {
            let (flows, app_bps, client_flow_stats, mut client_apps) = {
                let rates = self
                    .flow_rates_2s
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let active = self
                    .active_flows_meta
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut flows: Vec<SliceFlow> = Vec::with_capacity(active.len().min(128));
                let mut app_bps: HashMap<String, u64> = HashMap::new();
                let mut client_flow_stats: HashMap<String, (u64, u64, u64)> = HashMap::new();
                let mut client_apps: HashMap<String, HashMap<String, SliceClientApp>> =
                    HashMap::new();
                for (k4, meta) in active.iter() {
                    let (d_up, d_dn) = flow_deltas_2s.get(k4).copied().unwrap_or((0, 0));
                    let (dn_bps, up_bps) = rates
                        .get(k4)
                        .filter(|r| r.ts == mono_sec)
                        .map(|r| (r.dn_bps, r.up_bps))
                        .unwrap_or_else(|| (rate_bps(d_dn), rate_bps(d_up)));
                    // Skip dormant flows (0 B/s and 0 delta bytes in this 2s slice) so idle
                    // long-lived connections never repeat stale entries across consecutive frames.
                    if dn_bps == 0 && up_bps == 0 && d_dn == 0 && d_up == 0 {
                        continue;
                    }
                    let flow_bps = dn_bps.saturating_add(up_bps);
                    let flow_bytes = {
                        let exact = d_dn.saturating_add(d_up);
                        if exact > 0 {
                            exact
                        } else {
                            ((flow_bps as f64) * (dt_ms as f64 / 1000.0))
                                .round()
                                .max(1.0) as u64
                        }
                    };
                    let is_direct = meta.mode.eq_ignore_ascii_case("direct");
                    let target = if !meta.domain.trim().is_empty() {
                        meta.domain.clone()
                    } else {
                        meta.dst_ip.clone()
                    };
                    let route = if !meta.outbound.trim().is_empty() {
                        meta.outbound.clone()
                    } else if !meta.node.trim().is_empty() {
                        meta.node.clone()
                    } else {
                        meta.mode.clone()
                    };
                    if !meta.app.trim().is_empty() {
                        let acc = app_bps.entry(meta.app.clone()).or_insert(0);
                        *acc = acc
                            .saturating_add(dn_bps)
                            .saturating_add(up_bps);
                    }
                    let stats = client_flow_stats
                        .entry(meta.client_ip.clone())
                        .or_insert((0, 0, 0));
                    stats.0 = stats.0.saturating_add(dn_bps);
                    stats.1 = stats.1.saturating_add(up_bps);
                    stats.2 = stats.2.saturating_add(flow_bytes);
                    let app_name = meta.app.trim().to_string();
                    let app_entry = client_apps
                        .entry(meta.client_ip.clone())
                        .or_default()
                        .entry(app_name.clone())
                        .or_insert_with(|| SliceClientApp {
                            app: app_name.clone(),
                            class: app_matcher.app_class(&app_name).to_string(),
                            ..SliceClientApp::default()
                        });
                    app_entry.dn_bps = app_entry.dn_bps.saturating_add(dn_bps);
                    app_entry.up_bps = app_entry.up_bps.saturating_add(up_bps);
                    app_entry.total_bps = app_entry.total_bps.saturating_add(flow_bps);
                    app_entry.bytes = app_entry.bytes.saturating_add(flow_bytes);
                    if is_direct {
                        app_entry.is_direct = true;
                        app_entry.direct_bps = app_entry.direct_bps.saturating_add(flow_bps);
                    } else {
                        app_entry.is_proxy = true;
                        app_entry.proxy_bps = app_entry.proxy_bps.saturating_add(flow_bps);
                    }
                    app_entry.flows = app_entry.flows.saturating_add(1);
                    flows.push(SliceFlow {
                        src_ip: meta.client_ip.clone(),
                        target,
                        app: meta.app.clone(),
                        route,
                        is_direct,
                        is_final: meta.is_final,
                        dn_bps,
                        up_bps,
                        bytes: flow_bytes,
                    });
                }
                (flows, app_bps, client_flow_stats, client_apps)
            };
            let apps: Vec<SliceApp> = app_bps
                .into_iter()
                .map(|(app, total_bps)| SliceApp {
                    class: app_matcher.app_class(&app).to_string(),
                    app,
                    total_bps,
                })
                .collect();
            let mut clients: Vec<SliceClient> =
                Vec::with_capacity(delta_by_ip.len().max(client_flow_stats.len()).min(64));
            for (ip, d) in &delta_by_ip {
                let direct_bps = rate_bps(d[0]).saturating_add(rate_bps(d[1]));
                let proxy_bps = rate_bps(d[2]).saturating_add(rate_bps(d[3]));
                // Use authoritative per-client delta totals so client dn/up/total/bytes
                // conserve exactly with snapshot.dn_bps/up_bps even across many small odd-byte flows.
                let dn_bps = rate_bps(d[1]).saturating_add(rate_bps(d[3]));
                let up_bps = rate_bps(d[0]).saturating_add(rate_bps(d[2]));
                let bytes = d[0]
                    .saturating_add(d[1])
                    .saturating_add(d[2])
                    .saturating_add(d[3]);
                let mut client_app_list: Vec<SliceClientApp> = client_apps
                    .remove(ip)
                    .map(|m| m.into_values().collect())
                    .unwrap_or_default();
                client_app_list.sort_by(|a, b| {
                    b.total_bps
                        .cmp(&a.total_bps)
                        .then_with(|| b.bytes.cmp(&a.bytes))
                        .then_with(|| a.app.cmp(&b.app))
                });
                client_app_list.truncate(TOP_CLIENT_APPS);
                clients.push(SliceClient {
                    ip: ip.clone(),
                    name: ip_names.get(ip).cloned().unwrap_or_default(),
                    total_bps: direct_bps.saturating_add(proxy_bps),
                    direct_bps,
                    proxy_bps,
                    dn_bps,
                    up_bps,
                    bytes,
                    apps: client_app_list,
                });
            }
            for (ip, &(dn_bps, up_bps, bytes)) in &client_flow_stats {
                if delta_by_ip.contains_key(ip) {
                    continue;
                }
                let mut client_app_list: Vec<SliceClientApp> = client_apps
                    .remove(ip)
                    .map(|m| m.into_values().collect())
                    .unwrap_or_default();
                let direct_bps: u64 = client_app_list
                    .iter()
                    .fold(0u64, |acc, a| acc.saturating_add(a.direct_bps));
                let proxy_bps: u64 = client_app_list
                    .iter()
                    .fold(0u64, |acc, a| acc.saturating_add(a.proxy_bps));
                client_app_list.sort_by(|a, b| {
                    b.total_bps
                        .cmp(&a.total_bps)
                        .then_with(|| b.bytes.cmp(&a.bytes))
                        .then_with(|| a.app.cmp(&b.app))
                });
                client_app_list.truncate(TOP_CLIENT_APPS);
                clients.push(SliceClient {
                    ip: ip.clone(),
                    name: ip_names.get(ip).cloned().unwrap_or_default(),
                    total_bps: dn_bps.saturating_add(up_bps),
                    direct_bps,
                    proxy_bps,
                    dn_bps,
                    up_bps,
                    bytes,
                    apps: client_app_list,
                });
            }
            let total_clients = clients.len();
            let total_apps = apps.len();
            let total_flows = flows.len();
            let snapshot = TickSnapshot {
                ts: now,
                dt_ms: dt_ms_u,
                dn_bytes: raw_dd.saturating_add(raw_pd),
                up_bytes: raw_du.saturating_add(raw_pu),
                dn_bps: tot_dd.saturating_add(tot_pd),
                up_bps: tot_du.saturating_add(tot_pu),
                clients,
                apps,
                flows,
                total_clients,
                total_apps,
                total_flows,
            };
            // Feed full un-truncated tick into the rollup ring before 2s truncation.
            let lat = self.latest_wan_pulse_latency();
            let max_flows_cap = {
                let mut mring = self
                    .minute_slice_ring
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let cur_bsec = mring.bucket_sec().max(1);
                let hot_keep_frames = (3600 / cur_bsec as usize).max(1);
                if mring.max_frames() < hot_keep_frames + 20 {
                    let pol = read_storage_policy_for_mem(
                        &self.cfg.state_dir,
                        self.mem_total_mb.load(Ordering::Relaxed),
                    );
                    if pol.timeslice_archive_days > 0 {
                        let cap = crate::timeslice::effective_minute_ring_cap_for_bucket(
                            pol.timeslice_1m_hours as u32,
                            pol.timeslice_archive_days as u32,
                            pol.timeslice_bucket_sec,
                        );
                        mring.set_config(
                            cap,
                            pol.timeslice_1m_max_flows as usize,
                            pol.timeslice_bucket_sec,
                        );
                    }
                }
                if mring.record_tick(&snapshot, lat) {
                    mring.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
                }
                mring.max_flows()
            };
            let max_frames_2s = self.snapshot_2s_cap.load(Ordering::Relaxed);
            // Tiny/read-only keep 1x frames (no 2x 1s ring expansion) but always retain
            // the full 2s-frame time window (e.g. 150 frames -> 300s).
            let (max_frames, retain_secs) = self.snapshot_ring_limits(max_frames_2s);
            let mut ring = self
                .snapshot_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            crate::timeslice::record_tick_snapshot_with_limits_and_window(
                &mut ring,
                snapshot,
                max_frames,
                max_flows_cap,
                retain_secs,
            );
        }

        // 1h. Drain passive eBPF DNS query-response events into dns_log ring
        let dns_evs = self.ebpf.drain_dns_query_events();
        if !dns_evs.is_empty() {
            let blocked_snap = self.load_blocked_domains_snapshot();
            let mut entries: Vec<DnsLogEntry> = Vec::with_capacity(dns_evs.len());
            for ev in dns_evs {
                let dom_lc = ev.domain.trim().trim_end_matches('.').to_ascii_lowercase();
                let mut status = ev.status;
                if status == "nxdomain"
                    && match_blocked_domain(&blocked_snap, now, &dom_lc).is_some()
                {
                    status = "blocked".to_string();
                }
                let client_name = ip_names.get(&ev.client_ip).cloned().unwrap_or_default();
                let ts = if ev.ts > 0 { ev.ts } else { now };
                entries.push(DnsLogEntry {
                    ts,
                    client_ip: ev.client_ip,
                    client_name,
                    domain: if dom_lc.is_empty() { ev.domain } else { dom_lc },
                    qtype: ev.qtype,
                    status,
                    rcode: ev.rcode,
                    answers: ev.answers,
                    source: "ebpf".to_string(),
                });
            }
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            for entry in entries {
                let dup = entry.status == "blocked"
                    && log.iter_newest_first().take(8).any(|prev| {
                        prev.status == "blocked"
                            && prev.source == "dnsmasq"
                            && prev.client_ip == entry.client_ip
                            && prev.domain.eq_ignore_ascii_case(&entry.domain)
                            && entry.ts.abs_diff(prev.ts) <= 2
                    });
                if !dup {
                    self.logs_bridge.enqueue_dns(&entry);
                    log.push(entry);
                }
            }
            log.flush_tmp_if_due(mono_sec, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        } else {
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            log.flush_tmp_if_due(mono_sec, RINGLOG_TMP_FLUSH_SEC, false, self.cfg.read_only);
        }

        (
            json!({
                "success": true,
                "running": true,
                "bytes": added_honk_bytes,
                "flows": pending_flows_count,
                "engine": engine,
                "ebpf_dns": dns_count,
            }),
            final_notify,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn sched_update_traffic_rrd(
        &self,
        now: u64,
        delta_by_ip: &HashMap<String, [u64; 4]>,
        raw_dd: u64,
        raw_du: u64,
        raw_pd: u64,
        raw_pu: u64,
        d_wrx: u64,
        d_wtx: u64,
    ) {
        let pol = read_storage_policy(&self.cfg.state_dir);

        // 1-minute current accumulator + completed-minute rollover
        let min_ts = (now / 60) * 60;
        let mincur_path = self.tmp_path("zora-traffic-mincur.json");
        let mins_tmp_path = self.tmp_path("zora-traffic-mins.json");
        let mut mcur: TrafficMinCur = read_json_typed(&mincur_path).unwrap_or_default();

        if mcur.t > 0 && mcur.t != min_ts {
            if mcur.dd + mcur.du + mcur.pd + mcur.pu > 0 {
                let mut mdoc = read_json_object_fresh(&mins_tmp_path);
                if mdoc.is_empty() && !self.sqlite_only_history() {
                    mdoc = read_json_object_fresh(&self.state_path("traffic_mins.json"));
                }
                let mut pts: Vec<Value> = mdoc
                    .get("pts")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                pts.push(json!([mcur.t, mcur.dd, mcur.du, mcur.pd, mcur.pu]));
                let max_mins = (pol.traffic_1m_days as usize).saturating_mul(1440).max(60);
                if pts.len() > max_mins {
                    let drop_n = pts.len() - max_mins;
                    pts.drain(0..drop_n);
                }
                mdoc.insert("v".to_string(), json!(1));
                mdoc.insert("dirty".to_string(), json!(true));
                mdoc.entry("last_flush".to_string()).or_insert(json!(0));
                mdoc.insert("pts".to_string(), Value::Array(pts));
                let _ = write_json_atomic(&mins_tmp_path, &Value::Object(mdoc), 0o644);
            }
            mcur = TrafficMinCur {
                t: min_ts,
                ..TrafficMinCur::default()
            };
        } else if mcur.t == 0 {
            mcur.t = min_ts;
        }
        mcur.dd = mcur.dd.saturating_add(raw_dd);
        mcur.du = mcur.du.saturating_add(raw_du);
        mcur.pd = mcur.pd.saturating_add(raw_pd);
        mcur.pu = mcur.pu.saturating_add(raw_pu);
        let _ = write_json_atomic(&mincur_path, &json!(mcur), 0o644);

        // Hourly and daily buckets on tmpfs
        let any_bytes = raw_dd + raw_du + raw_pd + raw_pu + d_wrx + d_wtx > 0;
        let hist_tmp_path = self.tmp_path("zora-traffic-hist.json");
        let mut hist = read_json_object_fresh(&hist_tmp_path);
        if hist.is_empty() && !self.sqlite_only_history() {
            hist = read_json_object_fresh(&self.state_path("traffic_history.json"));
        }
        if hist.is_empty() {
            hist = serde_json::Map::new();
            hist.insert("v".to_string(), json!(1));
            hist.insert("hours".to_string(), json!({}));
            hist.insert("days".to_string(), json!({}));
        }
        let hkey = format_local_hour(now as i64);
        let dkey = format_local_day(now as i64);
        let day_rollover = hist
            .get("days")
            .and_then(|v| v.as_object())
            .map(|m| !m.contains_key(&dkey))
            .unwrap_or(true);
        if !any_bytes && !day_rollover {
            return;
        }

        let mut hours = hist
            .remove("hours")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut days = hist
            .remove("days")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();

        let db_val = days
            .entry(dkey)
            .or_insert_with(|| json!({ "du": 0, "dd": 0, "pu": 0, "pd": 0, "wrx": 0, "wtx": 0, "dev": {} }));
        if any_bytes {
            let hb_val = hours
                .entry(hkey)
                .or_insert_with(|| json!({ "du": 0, "dd": 0, "pu": 0, "pd": 0, "wrx": 0, "wtx": 0, "dev": {} }));
            if let Some(hb) = hb_val.as_object_mut() {
                hb.insert(
                    "wrx".to_string(),
                    json!(val_u64(hb.get("wrx")).saturating_add(d_wrx)),
                );
                hb.insert(
                    "wtx".to_string(),
                    json!(val_u64(hb.get("wtx")).saturating_add(d_wtx)),
                );
                for (ip, d) in delta_by_ip {
                    add_4way_bucket(hb, ip, d[0], d[1], d[2], d[3]);
                }
            }
            if let Some(db) = db_val.as_object_mut() {
                db.insert(
                    "wrx".to_string(),
                    json!(val_u64(db.get("wrx")).saturating_add(d_wrx)),
                );
                db.insert(
                    "wtx".to_string(),
                    json!(val_u64(db.get("wtx")).saturating_add(d_wtx)),
                );
                for (ip, d) in delta_by_ip {
                    add_4way_bucket(db, ip, d[0], d[1], d[2], d[3]);
                }
            }
        }

        prune_sorted_keys(
            &mut hours,
            (pol.traffic_1h_days as usize).saturating_mul(24).max(24),
        );
        prune_sorted_keys(&mut days, (pol.traffic_1d_days as usize).max(7));

        hist.insert("hours".to_string(), Value::Object(hours));
        hist.insert("days".to_string(), Value::Object(days));
        hist.insert("updated".to_string(), json!(now));
        hist.insert("dirty".to_string(), json!(true));
        hist.entry("last_flush".to_string()).or_insert(json!(0));
        let _ = write_json_atomic(&hist_tmp_path, &Value::Object(hist), 0o644);
    }

    // =========================================================================
    // 2. qosrefresh — 10s flush of learned AppID/QoS IP sets into inet zora_tag
    // =========================================================================
    pub(crate) async fn rpc_qosrefresh(&self) -> Value {
        if let Err(msg) = self.ensure_writable("qosrefresh") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let feat = self.load_features();
        let app_on = self.feature_enabled(&feat, "appid");
        let game_on = self.feature_enabled(&feat, "game_qos");
        if !app_on && !game_on {
            return json!({
                "success": true,
                "running": true,
                "skipped": true,
                "feature_disabled": "game_qos",
            });
        }

        let gameqos_enabled = if game_on {
            read_json_object_fresh(&self.state_path("gameqos.json"))
                .get("enabled")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        } else {
            false
        };
        let qos_rules_len = if app_on {
            read_json_object_fresh(&self.state_path("app_qos.json"))
                .get("rules")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0)
        } else {
            0
        };
        let has_quota_app_blocks = app_on
            && !self
                .active_quota_enforcement(now_unix_secs() as i64)
                .app_blocks
                .is_empty();

        // Zero-op when neither Game QoS, App QoS, nor active app-quota app_block rules are configured.
        if !gameqos_enabled && qos_rules_len == 0 && !has_quota_app_blocks {
            return json!({
                "success": true,
                "running": true,
                "skipped": true,
            });
        }

        let _ = self.reconcile_zora_tag().await;
        json!({
            "success": true,
            "running": true,
            "refreshed": true,
            "game_qos": gameqos_enabled,
            "rules": qos_rules_len,
        })
    }

    // =========================================================================
    // 3. wanpulsesample — 15s lightweight async TCP/DNS RTT probe
    // =========================================================================
    pub(crate) async fn rpc_wanpulsesample(&self) -> Value {
        if let Err(msg) = self.ensure_writable("wanpulsesample") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let tmp_path = self.tmp_path("zora-wan-pulse.json");
        let persist_path = self.state_path("wan_pulse.json");
        let mut doc = read_json_object_fresh(&tmp_path);
        if doc.is_empty() {
            doc = read_json_object_fresh(&persist_path);
        }

        let wan_dev = detect_wan_dev();
        let isp_dns = discover_resolv_upstream_dns();
        let wan_target = doc
            .get("wan_target")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty() && s.parse::<IpAddr>().is_ok())
            .map(str::to_string)
            .unwrap_or_else(|| isp_dns.clone());
        let wan_target_label = doc
            .get("wan_target_label")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Upstream DNS")
            .to_string();

        // Run TCP WAN probe, UDP DNS probe, and proxy latency check concurrently.
        let (cn_ms_primary, dns_ms, engine_info) = tokio::join!(
            probe_tcp_rtt_ms(&wan_target, 53, 1500),
            probe_udp_dns_rtt_ms("127.0.0.1", 1200),
            self.honk.detect_engine(),
        );
        let cn_ms = match cn_ms_primary {
            Some(ms) => Some(ms),
            None if wan_target != FALLBACK_WAN_PROBE_IP => {
                probe_tcp_rtt_ms(FALLBACK_WAN_PROBE_IP, 53, 1200).await
            }
            None => None,
        };
        let dns_ms = match dns_ms {
            Some(ms) => Some(ms),
            None => probe_udp_dns_rtt_ms(&isp_dns, 1200).await,
        };

        let proxy_active = engine_info.engine != "none";
        let (proxy_ms, proxy_target) = if proxy_active {
            let (by_name, list, group_now) = self.honk.fetch_nodes_and_groups(&engine_info).await;
            let picked = group_now
                .values()
                .find_map(|leaf| by_name.get(leaf).filter(|n| n.latency_ms.is_some()))
                .or_else(|| list.iter().find(|n| n.latency_ms.is_some()));
            match picked {
                Some(n) => (n.latency_ms.map(round1), n.name.clone()),
                None => (None, String::new()),
            }
        } else {
            (None, String::new())
        };

        let wan_ip = doc
            .get("wan_ip")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let wan_ip6 = read_global_ipv6(Some(&wan_dev))
            .into_iter()
            .next()
            .map(|(_, ip)| ip)
            .unwrap_or_else(|| {
                doc.get("wan_ip6")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            });

        let mut ip_changes: Vec<Value> = doc
            .get("ip_changes")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let prev_ip6 = doc.get("wan_ip6").and_then(|v| v.as_str()).unwrap_or("");
        if !wan_ip6.is_empty() && wan_ip6 != prev_ip6 && (!prev_ip6.is_empty() || ip_changes.is_empty())
        {
            ip_changes.push(json!({
                "ts": now,
                "kind": "ipv6",
                "old_ip": prev_ip6,
                "new_ip": wan_ip6,
            }));
            if ip_changes.len() > WAN_PULSE_MAX_IP_CHANGES {
                let drop_n = ip_changes.len() - WAN_PULSE_MAX_IP_CHANGES;
                ip_changes.drain(0..drop_n);
            }
        }

        let cn_loss = if cn_ms.is_some() { 0u64 } else { 1u64 };
        let sample = json!({
            "ts": now,
            "cn_ms": cn_ms,
            "cn_loss": cn_loss,
            "dns_ms": dns_ms,
            "proxy_ms": proxy_ms,
        });

        let mut samples: Vec<Value> = doc
            .get("samples")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        samples.push(sample.clone());
        if samples.len() > WAN_PULSE_MAX_SAMPLES {
            let drop_n = samples.len() - WAN_PULSE_MAX_SAMPLES;
            samples.drain(0..drop_n);
        }

        // Update 1-minute WAN pulse RRD accumulator
        let pol = read_storage_policy(&self.cfg.state_dir);
        let keep_days = (pol.wan_pulse_days as usize).clamp(1, 30);
        self.sched_update_wanpulse_mins(now, cn_ms, dns_ms, proxy_ms, cn_loss, 0, keep_days);

        // Update hourly rollup bucket
        let hkey = format_local_hour(now as i64);
        let hts = (now / 3600) * 3600;
        let mut hourly: Vec<Value> = doc
            .get("hourly")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let existing_idx = hourly
            .iter()
            .rposition(|b| b.get("h").and_then(|v| v.as_str()) == Some(hkey.as_str()));
        let bucket_idx = match existing_idx {
            Some(i) => i,
            None => {
                hourly.push(json!({
                    "h": hkey,
                    "ts": hts,
                    "n": 0,
                    "cn_sum": 0.0,
                    "cn_n": 0,
                    "dns_sum": 0.0,
                    "dns_n": 0,
                    "proxy_sum": 0.0,
                    "proxy_n": 0,
                    "loss": 0,
                    "drops": 0,
                }));
                hourly.len() - 1
            }
        };
        if let Some(b) = hourly[bucket_idx].as_object_mut() {
            b.insert("n".to_string(), json!(val_u64(b.get("n")) + 1));
            if let Some(ms) = cn_ms {
                let sum = b.get("cn_sum").and_then(|v| v.as_f64()).unwrap_or(0.0) + ms;
                b.insert("cn_sum".to_string(), json!(round2(sum)));
                b.insert("cn_n".to_string(), json!(val_u64(b.get("cn_n")) + 1));
                let prev_max = b.get("cn_max").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if ms > prev_max {
                    b.insert("cn_max".to_string(), json!(round1(ms)));
                }
            }
            if let Some(ms) = dns_ms {
                let sum = b.get("dns_sum").and_then(|v| v.as_f64()).unwrap_or(0.0) + ms;
                b.insert("dns_sum".to_string(), json!(round2(sum)));
                b.insert("dns_n".to_string(), json!(val_u64(b.get("dns_n")) + 1));
            }
            if let Some(ms) = proxy_ms {
                let sum = b.get("proxy_sum").and_then(|v| v.as_f64()).unwrap_or(0.0) + ms;
                b.insert("proxy_sum".to_string(), json!(round2(sum)));
                b.insert("proxy_n".to_string(), json!(val_u64(b.get("proxy_n")) + 1));
            }
            if cn_loss > 0 {
                b.insert("loss".to_string(), json!(val_u64(b.get("loss")) + cn_loss));
            }
        }
        let max_hours = keep_days.saturating_mul(24).max(24);
        if hourly.len() > max_hours {
            let drop_n = hourly.len() - max_hours;
            hourly.drain(0..drop_n);
        }

        let (jitter_ms, loss_pct) = compute_pulse_stats(&samples);
        let prev_flush = val_u64(doc.get("last_flush"));

        doc.insert("ts".to_string(), json!(now));
        doc.insert("wan_dev".to_string(), json!(wan_dev));
        doc.insert("wan_up".to_string(), json!(cn_ms.is_some()));
        doc.insert("wan_ip".to_string(), json!(wan_ip));
        doc.insert("wan_ip6".to_string(), json!(wan_ip6));
        doc.insert("wan_target".to_string(), json!(wan_target));
        doc.insert("wan_target_label".to_string(), json!(wan_target_label));
        doc.insert("dns_target".to_string(), json!(format!("{isp_dns}:53")));
        doc.insert("proxy_target".to_string(), json!(proxy_target));
        doc.insert("proxy_active".to_string(), json!(proxy_active));
        doc.insert("jitter_ms".to_string(), json!(jitter_ms));
        doc.insert("loss_pct".to_string(), json!(loss_pct));
        doc.insert("latest".to_string(), sample.clone());
        doc.insert("samples".to_string(), Value::Array(samples));
        doc.insert("hourly".to_string(), Value::Array(hourly));
        doc.insert("ip_changes".to_string(), Value::Array(ip_changes));
        doc.insert("dirty".to_string(), json!(true));

        // 900s dirty-gated flash checkpoint driven by monotonic clock (immune to NTP jumps).
        let mono_now = self.mono_secs();
        self.last_wan_pulse_mono.store(mono_now, Ordering::Release);
        let prev_flush_mono = self.last_wan_pulse_ckpt_mono.load(Ordering::Acquire);
        if prev_flush_mono == 0 || mono_now.saturating_sub(prev_flush_mono) >= FLASH_CHECKPOINT_SEC
        {
            doc.insert("last_flush".to_string(), json!(now));
            doc.insert("dirty".to_string(), json!(false));
            if write_json_atomic(&persist_path, &Value::Object(doc.clone()), 0o644).is_ok() {
                self.last_wan_pulse_ckpt_mono
                    .store(mono_now, Ordering::Release);
            } else {
                doc.insert("dirty".to_string(), json!(true));
                doc.insert("last_flush".to_string(), json!(prev_flush));
            }
        }
        let _ = write_json_atomic(&tmp_path, &Value::Object(doc), 0o644);
        self.cache.invalidate(&tmp_path);

        json!({
            "success": true,
            "running": true,
            "ts": now,
            "wan_dev": wan_dev,
            "latest": sample,
            "jitter_ms": jitter_ms,
            "loss_pct": loss_pct,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn sched_update_wanpulse_mins(
        &self,
        now: u64,
        cn_ms: Option<f64>,
        dns_ms: Option<f64>,
        proxy_ms: Option<f64>,
        cn_loss: u64,
        drops: u64,
        keep_days: usize,
    ) {
        let min_ts = (now / 60) * 60;
        let mcur_path = self.tmp_path("zora-wan-pulse-mincur.json");
        let mins_tmp = self.tmp_path("zora-wan-pulse-mins.json");
        let mins_persist = self.state_path("wan_pulse_mins.json");
        let mut mc: WpMinCur = read_json_typed(&mcur_path).unwrap_or_default();

        if mc.t > 0 && mc.t != min_ts {
            if mc.n > 0 {
                let mut mdoc = read_json_object_fresh(&mins_tmp);
                if mdoc.is_empty() {
                    mdoc = read_json_object_fresh(&mins_persist);
                }
                let mut pts: Vec<Value> = mdoc
                    .get("pts")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let avg_cn = (mc.cn_n > 0).then(|| round1(mc.cn_sum / mc.cn_n as f64));
                let avg_dns = (mc.dns_n > 0).then(|| round1(mc.dns_sum / mc.dns_n as f64));
                let avg_proxy = (mc.proxy_n > 0).then(|| round1(mc.proxy_sum / mc.proxy_n as f64));
                pts.push(json!([
                    mc.t,
                    avg_cn,
                    mc.cn_max,
                    avg_dns,
                    avg_proxy,
                    mc.loss,
                    mc.drops
                ]));
                let max_mins = keep_days.saturating_mul(1440).max(60);
                if pts.len() > max_mins {
                    let drop_n = pts.len() - max_mins;
                    pts.drain(0..drop_n);
                }
                let prev_flush = val_u64(mdoc.get("last_flush"));
                mdoc.insert("v".to_string(), json!(1));
                mdoc.insert("pts".to_string(), Value::Array(pts));
                mdoc.insert("dirty".to_string(), json!(true));
                let mono_now = self.mono_secs();
                let prev_flush_mono = self.last_wan_pulse_mins_ckpt_mono.load(Ordering::Acquire);
                if prev_flush_mono == 0
                    || mono_now.saturating_sub(prev_flush_mono) >= FLASH_CHECKPOINT_SEC
                {
                    mdoc.insert("last_flush".to_string(), json!(now));
                    mdoc.insert("dirty".to_string(), json!(false));
                    if write_json_atomic(&mins_persist, &Value::Object(mdoc.clone()), 0o644)
                        .is_ok()
                    {
                        self.last_wan_pulse_mins_ckpt_mono
                            .store(mono_now, Ordering::Release);
                    } else {
                        mdoc.insert("dirty".to_string(), json!(true));
                        mdoc.insert("last_flush".to_string(), json!(prev_flush));
                    }
                }
                let _ = write_json_atomic(&mins_tmp, &Value::Object(mdoc), 0o644);
            }
            mc = WpMinCur {
                t: min_ts,
                ..WpMinCur::default()
            };
        } else if mc.t == 0 {
            mc.t = min_ts;
        }

        mc.n = mc.n.saturating_add(1);
        if let Some(v) = cn_ms {
            mc.cn_sum = round2(mc.cn_sum + v);
            mc.cn_n = mc.cn_n.saturating_add(1);
            mc.cn_max = Some(mc.cn_max.map_or(round1(v), |prev| prev.max(round1(v))));
        }
        if let Some(v) = dns_ms {
            mc.dns_sum = round2(mc.dns_sum + v);
            mc.dns_n = mc.dns_n.saturating_add(1);
        }
        if let Some(v) = proxy_ms {
            mc.proxy_sum = round2(mc.proxy_sum + v);
            mc.proxy_n = mc.proxy_n.saturating_add(1);
        }
        mc.loss = mc.loss.saturating_add(cn_loss);
        mc.drops = mc.drops.saturating_add(drops);
        let _ = write_json_atomic(&mcur_path, &json!(mc), 0o644);
    }

    // =========================================================================
    // 1g. Final fallback observer (`final_seen.json`, throttled flash writes)
    // =========================================================================
    pub(crate) fn collect_final_watch_deltas(
        &self,
        conns_with_delta: &[(&HonkConnection, u64)],
    ) -> Vec<(String, u64)> {
        let ad_cfg = self
            .cache
            .load_object_or_empty(&self.state_path("autodirect.json"));
        let source_group = ad_cfg
            .get("source_group")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Final");
        let mut out = Vec::new();
        for &(c, delta) in conns_with_delta {
            if delta == 0 || c.is_direct {
                continue;
            }
            let matched = c.is_final
                || c.outbound.eq_ignore_ascii_case("final")
                || c.outbound.eq_ignore_ascii_case("match")
                || c.outbound.eq_ignore_ascii_case(source_group);
            if !matched {
                continue;
            }
            let dom = c.domain.trim();
            if !dom.is_empty() {
                out.push((dom.to_string(), delta));
            } else {
                let dip = LanInfo::normalize_ip(&c.dst_ip);
                if dip.parse::<IpAddr>().is_ok() && !is_private_or_special_ip(&dip) {
                    out.push((dip, delta));
                }
            }
        }
        out
    }

    pub(crate) fn update_final_watch(
        &self,
        now: u64,
        deltas: &[(String, u64)],
        force_flush: bool,
    ) -> Option<(String, String)> {
        self.update_final_watch_at(now, now, deltas, force_flush)
    }

    pub(crate) fn update_final_watch_at(
        &self,
        now: u64,
        mono_now: u64,
        deltas: &[(String, u64)],
        force_flush: bool,
    ) -> Option<(String, String)> {
        if self.cfg.read_only {
            return None;
        }
        let hr = now / 3600;
        let (prev_hour_buf, cur_buf) = {
            let mut mem = self
                .final_watch_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let prev = if mem.buf_hour > 0 && hr > mem.buf_hour && !mem.buf.is_empty() {
                std::mem::take(&mut mem.buf)
            } else {
                HashMap::new()
            };
            for (target, delta) in deltas {
                if target.is_empty() || *delta == 0 {
                    continue;
                }
                if !mem.buf.contains_key(target) && mem.buf.len() >= FINAL_WATCH_PENDING_MAX {
                    continue;
                }
                let entry = mem.buf.entry(target.clone()).or_insert((0, 0));
                entry.0 = entry.0.saturating_add(1);
                entry.1 = entry.1.saturating_add(*delta);
            }
            if !mem.buf.is_empty() || mem.buf_hour == 0 {
                mem.buf_hour = hr;
            }

            let hour_rolled = (mem.last_hour > 0 && hr > mem.last_hour) || !prev.is_empty();
            let due_tmp_flush = !mem.buf.is_empty()
                && (mem.last_flush_ts == 0
                    || mono_now.saturating_sub(mem.last_flush_ts) >= FINAL_WATCH_FLUSH_SEC);
            let due_ckpt = mem.ckpt_dirty
                && (force_flush
                    || mem.last_ckpt_ts == 0
                    || mono_now.saturating_sub(mem.last_ckpt_ts) >= FLASH_CHECKPOINT_SEC);
            if !force_flush && !hour_rolled && !due_tmp_flush && !due_ckpt {
                return None;
            }

            let cur = if force_flush || hour_rolled || due_tmp_flush {
                mem.last_flush_ts = mono_now.max(1);
                mem.last_hour = hr;
                std::mem::take(&mut mem.buf)
            } else {
                HashMap::new()
            };
            (prev, cur)
        };

        let final_tmp = self.tmp_path("zora-final-seen.json");
        let final_ckpt = self.state_path("final_seen.json");
        let mut fw = read_json_object_fresh(&self.final_seen_read_path());
        let mut seen = fw
            .remove("seen")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut pending = fw
            .remove("pending")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut fw_hour = val_u64(fw.get("hour"));
        let mut tmp_dirty = false;
        let mut notify_payload: Option<(String, String)> = None;

        // Fold any buffered deltas from the previous hour before executing hourly rollover.
        if !prev_hour_buf.is_empty() && apply_final_watch_deltas(&mut pending, &seen, prev_hour_buf)
        {
            tmp_dirty = true;
        }

        if fw_hour == 0 {
            if !cur_buf.is_empty() || !pending.is_empty() {
                fw_hour = hr;
                tmp_dirty = true;
            }
        } else if hr > fw_hour {
            let mut items: Vec<(String, u64)> = pending
                .iter()
                .map(|(t, e)| (t.clone(), val_u64(e.get("n")).max(1)))
                .collect();
            if !items.is_empty() {
                items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                let mut parts: Vec<String> = items
                    .iter()
                    .take(25)
                    .map(|(t, n)| format!("{t} x{n}"))
                    .collect();
                if items.len() > 25 {
                    parts.push(format!("... and {} more", items.len() - 25));
                }
                let msg = format!(
                    "Final fallback: {} new target(s) in the last hour: {}",
                    items.len(),
                    parts.join(", ")
                );
                append_evlog(&self.cfg.tmp_dir, "info", "final_fallback", &msg);
                notify_payload = Some((
                    format!("Final 兜底新增 {} 个目标", items.len()),
                    msg,
                ));

                for (t, _) in &items {
                    seen.insert(t.clone(), json!(now));
                }
                pending.clear();

                if seen.len() > FINAL_WATCH_SEEN_MAX {
                    let mut entries: Vec<(String, u64, Value)> = seen
                        .into_iter()
                        .map(|(k, v)| {
                            let ts = val_u64(Some(&v));
                            (k, ts, v)
                        })
                        .collect();
                    entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                    entries.truncate(FINAL_WATCH_SEEN_KEEP);
                    seen = entries.into_iter().map(|(k, _, v)| (k, v)).collect();
                }
            }
            fw_hour = hr;
            tmp_dirty = true;
        }

        if !cur_buf.is_empty() && apply_final_watch_deltas(&mut pending, &seen, cur_buf) {
            tmp_dirty = true;
        }

        fw.insert("seen".to_string(), Value::Object(seen));
        fw.insert("pending".to_string(), Value::Object(pending));
        fw.insert("hour".to_string(), json!(fw_hour));

        if tmp_dirty && write_json_atomic(&final_tmp, &Value::Object(fw.clone()), 0o644).is_ok() {
            self.cache.invalidate(&final_tmp);
        }

        let do_ckpt = {
            let mut mem = self
                .final_watch_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if tmp_dirty {
                mem.ckpt_dirty = true;
            }
            mem.ckpt_dirty
                && (force_flush
                    || mem.last_ckpt_ts == 0
                    || mono_now.saturating_sub(mem.last_ckpt_ts) >= FLASH_CHECKPOINT_SEC)
        };
        if do_ckpt && write_json_atomic(&final_ckpt, &Value::Object(fw), 0o644).is_ok() {
            self.cache.invalidate(&final_ckpt);
            let mut mem = self
                .final_watch_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            mem.last_ckpt_ts = mono_now.max(1);
            mem.ckpt_dirty = false;
        }
        notify_payload
    }

}
