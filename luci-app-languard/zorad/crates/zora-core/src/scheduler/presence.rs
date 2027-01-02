//! Transition-only LAN device presence sampler (`15s` cadence, `900s` checkpoint)
//! and bounded L2 reachability prober.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
#[cfg(not(test))]
use std::path::Path;
#[cfg(not(test))]
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::rpc::{resolve_alias_mac, val_u64, TrafficHistHoursSlim, ZoraDispatcher};
use crate::state::{
    format_local_hour, normalize_mac, now_unix_secs, read_json_typed, read_storage_policy,
};
use crate::tunnel_ingress::{
    ingress_tag_for, is_tunnel_presence_key, normalize_presence_key, parse_tunnel_presence_key,
    tunnel_presence_key,
};
#[cfg(test)]
use crate::write_util::lock_state_file_sync;
use crate::write_util::{read_json_object_fresh, state_file_lock, write_json_atomic};

use super::{is_valid_ipv4_str, FLASH_CHECKPOINT_SEC, PRESENCE_MAX_EVENTS};

const PRESENCE_SLOT_SEC: u64 = 900;
const PRESENCE_PRUNE_SLOT_AGE: u64 = 900 * 100;
const PRESENCE_OFFLINE_GRACE_SEC: u64 = 60;
const TUNNEL_OFFLINE_GRACE_SEC: u64 = 30;
const PRESENCE_OFFLINE_MISS_LIMIT: u64 = 2;
const PRESENCE_MAX_L2_PROBES: usize = 12;
const PRESENCE_MAX_DURATION_SEC: u64 = 365 * 86400;
const PRESENCE_MIN_VALID_WALL_TS: u64 = 946_684_800; // 2000-01-01T00:00:00Z
const AP_BAND_CACHE_TTL: Duration = Duration::from_secs(30);
const AP_BAND_QUERY_TIMEOUT: Duration = Duration::from_secs(2);

/// Cached station band lookup queried from any active AP/switch module exposing `"ap_stations"`.
#[derive(Debug, Clone, Default)]
pub(crate) struct ApBandSnapshot {
    /// Normalized lowercase MAC -> explicit band (`"6G"` | `"5G"` | `"2.4G"` | `"LAN"` | `""`).
    pub band_by_mac: HashMap<String, String>,
}

fn band_rank(band: &str) -> u8 {
    match band {
        "6G" => 4,
        "5G" => 3,
        "2.4G" => 2,
        "LAN" => 1,
        _ => 0,
    }
}

/// Normalize raw station band strings (`6GHz`, `5GHz`, `2.4GHz`, `2G`, or explicit `lan`/`wired`/`eth`/`ethernet`) into compact tokens.
pub(crate) fn normalize_station_band(band: &str) -> &'static str {
    let s = band.trim().to_ascii_lowercase();
    if s.is_empty() {
        return "";
    }
    if s.contains('6') {
        "6G"
    } else if s.contains('5') {
        "5G"
    } else if s.contains("2.4") || s.contains("2g") {
        "2.4G"
    } else if matches!(s.as_str(), "lan" | "wired" | "eth" | "ethernet") {
        "LAN"
    } else {
        ""
    }
}

fn ingest_ap_stations_response(resp: &Value, snap: &mut ApBandSnapshot) {
    let payload = resp.get("data").unwrap_or(resp);
    if payload.get("ok").and_then(Value::as_bool) == Some(false) {
        return;
    }
    let Some(stations) = payload
        .get("stations")
        .and_then(Value::as_array)
        .or_else(|| payload.as_array())
    else {
        return;
    };
    for st in stations {
        let Some(mac) = st
            .get("mac")
            .and_then(Value::as_str)
            .and_then(normalize_mac)
        else {
            continue;
        };
        let nb = st
            .get("band")
            .and_then(Value::as_str)
            .map(normalize_station_band)
            .filter(|b| !b.is_empty())
            .or_else(|| {
                st.get("link")
                    .and_then(Value::as_str)
                    .map(normalize_station_band)
                    .filter(|b| *b == "LAN")
            })
            .unwrap_or("");
        let replace = snap
            .band_by_mac
            .get(&mac)
            .is_none_or(|cur| band_rank(nb) > band_rank(cur));
        if replace {
            snap.band_by_mac.insert(mac, nb.to_string());
        }
    }
}

fn resolve_device_band(
    is_tunnel: bool,
    ingress_tag: &str,
    canonical_mac: &str,
    ap_band_by_canon: &HashMap<String, String>,
) -> String {
    if is_tunnel || !ingress_tag.is_empty() {
        return String::new();
    }
    // Never infer "LAN" from absence in an AP station list: a Wi-Fi client dropped
    // by the AP during our offline grace window would otherwise be mislabeled wired.
    ap_band_by_canon
        .get(canonical_mac)
        .cloned()
        .unwrap_or_default()
}

/// Compute a persisted wall-clock duration without truncating across daemon restarts
/// (where `mono_now` resets to 0), while guarding against pre-NTP 1970->2026 jumps.
fn safe_wall_duration(now_ts: u64, since_ts: u64) -> u64 {
    if since_ts == 0 || now_ts <= since_ts {
        return 0;
    }
    if since_ts < PRESENCE_MIN_VALID_WALL_TS && now_ts >= PRESENCE_MIN_VALID_WALL_TS {
        return 0;
    }
    let diff = now_ts - since_ts;
    if diff > PRESENCE_MAX_DURATION_SEC { 0 } else { diff }
}

fn merge_presence_dev_entry(dst: &mut Map<String, Value>, src: &Map<String, Value>) {
    let dst_fs = val_u64(dst.get("first_seen"));
    let src_fs = val_u64(src.get("first_seen"));
    let merged_fs = match (dst_fs, src_fs) {
        (0, s) => s,
        (d, 0) => d,
        (d, s) => d.min(s),
    };
    dst.insert("first_seen".to_string(), json!(merged_fs));

    let merged_ls = val_u64(dst.get("last_seen")).max(val_u64(src.get("last_seen")));
    dst.insert("last_seen".to_string(), json!(merged_ls));

    let dst_on = dst.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
    let src_on = src.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
    let merged_on = dst_on || src_on;
    dst.insert("online".to_string(), json!(merged_on));

    let dst_os = val_u64(dst.get("online_since"));
    let src_os = val_u64(src.get("online_since"));
    let merged_os = if merged_on {
        match (dst_os, src_os) {
            (0, s) => s,
            (d, 0) => d,
            (d, s) => d.min(s),
        }
    } else {
        0
    };
    dst.insert("online_since".to_string(), json!(merged_os));

    let merged_off = if merged_on {
        0
    } else {
        val_u64(dst.get("offline_since")).max(val_u64(src.get("offline_since")))
    };
    dst.insert("offline_since".to_string(), json!(merged_off));

    let merged_miss = if merged_on {
        match (dst_on, src_on) {
            (true, true) => val_u64(dst.get("miss_count")).min(val_u64(src.get("miss_count"))),
            (true, false) => val_u64(dst.get("miss_count")),
            (false, true) => val_u64(src.get("miss_count")),
            (false, false) => 0,
        }
    } else {
        0
    };
    dst.insert("miss_count".to_string(), json!(merged_miss));

    for key in [
        "ip",
        "name",
        "vendor",
        "ingress",
        "ingress_tag",
        "device_id",
        "last_band",
    ] {
        let cur = dst.get(key).and_then(|v| v.as_str()).unwrap_or("");
        if cur.is_empty() {
            if let Some(sv) = src
                .get(key)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                dst.insert(key.to_string(), json!(sv));
            }
        }
    }

    let dst_hk = dst
        .get("last_hb_key")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let src_hk = src
        .get("last_hb_key")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !src_hk.is_empty() {
        if dst_hk.is_empty() || src_hk > dst_hk.as_str() {
            dst.insert("last_hb_key".to_string(), json!(src_hk));
            dst.insert(
                "last_hb_bytes".to_string(),
                json!(val_u64(src.get("last_hb_bytes"))),
            );
        } else if src_hk == dst_hk.as_str() {
            let max_b =
                val_u64(dst.get("last_hb_bytes")).max(val_u64(src.get("last_hb_bytes")));
            dst.insert("last_hb_bytes".to_string(), json!(max_b));
        }
    }

    let dst_up_hk = dst
        .get("last_hb_up_key")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let src_up_hk = src
        .get("last_hb_up_key")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !src_up_hk.is_empty() {
        if dst_up_hk.is_empty() || src_up_hk > dst_up_hk.as_str() {
            dst.insert("last_hb_up_key".to_string(), json!(src_up_hk));
            dst.insert(
                "last_hb_up_bytes".to_string(),
                json!(val_u64(src.get("last_hb_up_bytes"))),
            );
        } else if src_up_hk == dst_up_hk.as_str() {
            let max_b = val_u64(dst.get("last_hb_up_bytes"))
                .max(val_u64(src.get("last_hb_up_bytes")));
            dst.insert("last_hb_up_bytes".to_string(), json!(max_b));
        }
    }

    if let Some(src_slots) = src.get("slots").and_then(|v| v.as_object()) {
        let dst_slots_val = dst
            .entry("slots".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if !dst_slots_val.is_object() {
            *dst_slots_val = Value::Object(Map::new());
        }
        if let Some(dst_slots) = dst_slots_val.as_object_mut() {
            for (sk, sv) in src_slots {
                let s_val = val_u64(Some(sv));
                let d_val = val_u64(dst_slots.get(sk));
                if s_val > d_val {
                    dst_slots.insert(sk.clone(), json!(s_val));
                }
            }
        }
    }
}


/// Compute client-originated uplink byte delta in the current hour bucket (`arr[0]=du, arr[2]=pu`).
/// Dedicated `last_hb_up_key` / `last_hb_up_bytes` watermarks ensure upgrading a running router
/// whose `zora-presence.json` only has legacy 4-way `last_hb_bytes` never emits a bogus first-tick
/// delta spike on already-online or same-hour offline entries.
fn compute_hb_up_delta(
    entry: &Map<String, Value>,
    cur_hkey: &str,
    h_up_bytes: u64,
    was_online: bool,
) -> u64 {
    if entry.contains_key("last_hb_up_bytes") {
        let same_up_key = entry
            .get("last_hb_up_key")
            .and_then(|v| v.as_str())
            == Some(cur_hkey);
        if same_up_key {
            h_up_bytes.saturating_sub(val_u64(entry.get("last_hb_up_bytes")))
        } else {
            h_up_bytes
        }
    } else {
        let same_legacy_key = entry
            .get("last_hb_key")
            .and_then(|v| v.as_str())
            == Some(cur_hkey);
        if was_online || same_legacy_key {
            0
        } else {
            h_up_bytes
        }
    }
}

struct TunnelCandidate {
    ingress: &'static str,
    tag: &'static str,
    ip: String,
    name: String,
    online: bool,
    first_seen: u64,
}

struct PresenceEval {
    key: String,
    is_tunnel: bool,
    is_new_lan_entry: bool,
    ip: String,
    name: String,
    vendor: String,
    ingress: String,
    ingress_tag: String,
    has_dv: bool,
    owns_ip: bool,
    seen_now: bool,
    active_traffic: bool,
    was_online: bool,
    entry: Map<String, Value>,
}


#[cfg(not(test))]
fn probe_l2_batch_blocking(arp_path: &Path, iface: &str, ips: &[String]) -> HashSet<String> {
    use std::process::Command as StdCommand;
    use std::sync::mpsc;

    if ips.is_empty() || arp_path != Path::new("/proc/net/arp") {
        return HashSet::new();
    }

    let deadline = Instant::now() + Duration::from_secs(2);
    let (tx, rx) = mpsc::channel::<(String, bool)>();
    let mut launched = 0usize;

    for ip in ips.iter().take(PRESENCE_MAX_L2_PROBES) {
        if !is_valid_ipv4_str(ip) {
            continue;
        }
        let tx_c = tx.clone();
        let ip_c = ip.clone();
        let iface_c = iface.to_string();
        if std::thread::Builder::new()
            .name("zora-l2-probe".to_string())
            .spawn(move || {
                let arp_ok = StdCommand::new("arping")
                    .args(["-q", "-I", &iface_c, "-f", "-c", "2", "-w", "1", &ip_c])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false);
                let ok = if arp_ok {
                    true
                } else if Instant::now() < deadline {
                    StdCommand::new("ping")
                        .args(["-c", "1", "-W", "1", &ip_c])
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false)
                } else {
                    false
                };
                let _ = tx_c.send((ip_c, ok));
            })
            .is_ok()
        {
            launched += 1;
        }
    }
    drop(tx);

    let mut alive = HashSet::new();
    for _ in 0..launched {
        let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
            break;
        };
        match rx.recv_timeout(rem) {
            Ok((ip, true)) => {
                alive.insert(ip);
            }
            Ok((_, false)) => {}
            Err(_) => break,
        }
    }
    alive
}

impl ZoraDispatcher {
    // =========================================================================
    // 3b. Transition-only presence sampler (15s cadence, 900s flash checkpoint)
    // =========================================================================
    #[cfg(not(test))]
    fn probe_l2_iface(&self) -> String {
        let lan = self.read_lan_info();
        if !lan.primary_dev.is_empty()
            && lan
                .primary_dev
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        {
            lan.primary_dev
        } else {
            "br-lan".to_string()
        }
    }

    #[cfg(test)]
    fn probe_l2_batch(&self, ips: &[String]) -> HashSet<String> {
        // Guardrail: L2 probes (`arping` / `ping` on `br-lan`) must never target tunnel peers.
        let snap = self.tunnel_ingress_snapshot();
        for ip in ips {
            assert!(
                snap.match_ip(ip).is_none(),
                "L2 probe must never be invoked for tunnel IP {ip}"
            );
        }
        HashSet::new()
    }

    /// Query any enabled & running module declaring `"ap_stations"` in `read_actions`
    /// with a 30s cache TTL and 2s total timeout so the 15s presence loop never stalls.
    async fn fetch_ap_band_snapshot(&self) -> ApBandSnapshot {
        {
            let guard = self
                .ap_band_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some((fetched_at, snap)) = guard.as_ref() {
                if fetched_at.elapsed() < AP_BAND_CACHE_TTL {
                    return snap.clone();
                }
            }
        }

        let mod_ids = self
            .module_broker
            .running_modules_with_read_action("ap_stations");
        let mut snap = ApBandSnapshot::default();
        if !mod_ids.is_empty() {
            let empty_params = json!({});
            let broker = Arc::clone(&self.module_broker);
            let _ = tokio::time::timeout(AP_BAND_QUERY_TIMEOUT, async {
                for id in mod_ids {
                    if let Ok(resp) = broker.read(&id, "ap_stations", &empty_params).await {
                        ingest_ap_stations_response(&resp, &mut snap);
                    }
                }
            })
            .await;
        }

        *self
            .ap_band_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), snap.clone()));
        snap
    }

    #[cfg(test)]
    fn cached_ap_band_snapshot(&self) -> ApBandSnapshot {
        let guard = self
            .ap_band_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .as_ref()
            .filter(|(fetched_at, _)| fetched_at.elapsed() < AP_BAND_CACHE_TTL)
            .map(|(_, snap)| snap.clone())
            .unwrap_or_default()
    }

    /// Async presence sampler used by the 15s background scheduler:
    /// 1. Discovers L2 probe candidates without holding `state_file_lock`.
    /// 2. Runs blocking `arping`/`ping` probes off Tokio worker threads via `spawn_blocking`
    ///    concurrently with the 30s-cached, 2s-bounded AP station band lookup.
    /// 3. Re-reads fresh `zora-presence.json` under `state_file_lock`, merges probe verdicts
    ///    and connection band, and writes atomically (zero lost `rename`/`deviceforget`, zero lock stall).
    pub(super) async fn sched_sample_presence(&self, force_checkpoint: bool) {
        let now = now_unix_secs();
        let mono_now = self.mono_secs();
        let Some((probe_candidates, cand_seen)) =
            self.collect_l2_probe_candidates(now, mono_now, force_checkpoint)
        else {
            return;
        };

        let l2_fut = async {
            if !probe_candidates.is_empty() {
                #[cfg(test)]
                {
                    self.probe_l2_batch(&probe_candidates)
                }
                #[cfg(not(test))]
                {
                    let arp_path = self.cfg.arp_path.clone();
                    let iface = self.probe_l2_iface();
                    let cands = probe_candidates;
                    tokio::task::spawn_blocking(move || {
                        probe_l2_batch_blocking(&arp_path, &iface, &cands)
                    })
                    .await
                    .unwrap_or_default()
                }
            } else {
                HashSet::new()
            }
        };
        let (l2_alive, ap_snap) = tokio::join!(l2_fut, self.fetch_ap_band_snapshot());

        let new_unknown_devices = {
            let tmp_path = self.tmp_path("zora-presence.json");
            let lock = state_file_lock(&tmp_path);
            let _guard = lock.lock().await;
            let apply_now = now_unix_secs();
            let apply_mono = self.mono_secs();
            self.apply_presence_sample(
                apply_now,
                apply_mono,
                force_checkpoint,
                &l2_alive,
                &cand_seen,
                &ap_snap,
            )
        };
        for (mac, ip, name, vendor) in new_unknown_devices {
            if self.claim_new_device_notify(&mac) {
                let label = if name.is_empty() { &mac } else { &name };
                let title = format!("发现新设备: {label}");
                let mut parts = vec![format!("MAC: {mac}")];
                if !ip.is_empty() {
                    parts.push(format!("IP: {ip}"));
                }
                if !vendor.is_empty() {
                    parts.push(format!("厂商: {vendor}"));
                }
                let body = parts.join(" · ");
                self.dispatch_notify_event("new_device", &title, &body)
                    .await;
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn sched_sample_presence_at(&self, now: u64, force_checkpoint: bool) {
        self.sched_sample_presence_with_mono(now, now, force_checkpoint);
    }

    #[cfg(test)]
    pub(crate) fn sched_sample_presence_with_mono(
        &self,
        now: u64,
        mono_now: u64,
        force_checkpoint: bool,
    ) {
        let Some((probe_candidates, cand_seen)) =
            self.collect_l2_probe_candidates(now, mono_now, force_checkpoint)
        else {
            return;
        };
        let l2_alive = if !probe_candidates.is_empty() {
            self.probe_l2_batch(&probe_candidates)
        } else {
            HashSet::new()
        };
        let ap_snap = self.cached_ap_band_snapshot();
        let tmp_path = self.tmp_path("zora-presence.json");
        let lock = state_file_lock(&tmp_path);
        let _guard = lock_state_file_sync(&lock);
        let _ = self.apply_presence_sample(
            now,
            mono_now,
            force_checkpoint,
            &l2_alive,
            &cand_seen,
            &ap_snap,
        );
    }

    /// Pass 0 (lock-free): inspect current presence & neighbor tables to collect bounded L2
    /// probe candidates before releasing to `spawn_blocking`. Returns `None` when disabled or
    /// throttled.
    fn collect_l2_probe_candidates(
        &self,
        now: u64,
        mono_now: u64,
        force_checkpoint: bool,
    ) -> Option<(Vec<String>, HashSet<String>)> {
        if self.cfg.read_only {
            return None;
        }
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "presence") {
            return None;
        }

        let tmp_path = self.tmp_path("zora-presence.json");
        let persist_path = self.state_path("presence.json");
        let sqlite_only = self.sqlite_only_history();
        let mut doc = read_json_object_fresh(&tmp_path);
        let mut is_cold_init = false;
        if doc.get("devs").and_then(|v| v.as_object()).is_none() && !sqlite_only {
            doc = read_json_object_fresh(&persist_path);
            is_cold_init = true;
        }
        if doc.get("devs").and_then(|v| v.as_object()).is_none() {
            is_cold_init = true;
        }

        let last_s_mono = self
            .last_presence_sample_mono
            .load(std::sync::atomic::Ordering::Acquire);
        if !force_checkpoint
            && !is_cold_init
            && last_s_mono > 0
            && mono_now.saturating_sub(last_s_mono) < 10
        {
            return None;
        }

        let Some(raw_devs_map) = doc.get("devs").and_then(|v| v.as_object()) else {
            return Some((Vec::new(), HashSet::new()));
        };
        let raw_devs = self.collect_devices_raw();
        let alias_map = self.load_alias_map();
        let live = self.current_live_traffic();
        let live_fresh =
            self.is_live_traffic_fresh_at(now, mono_now.saturating_mul(1000), 120);
        let hist: Option<TrafficHistHoursSlim> =
            read_json_typed::<TrafficHistHoursSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some())
                .or_else(|| {
                    if sqlite_only {
                        None
                    } else {
                        read_json_typed(&self.state_path("traffic_history.json"))
                    }
                });
        let cur_hkey = format_local_hour(now as i64);
        let cur_hb_dev: Option<&HashMap<String, [u64; 4]>> = hist
            .as_ref()
            .and_then(|h| h.hours.as_ref())
            .and_then(|hours| hours.get(&cur_hkey))
            .and_then(|hb| hb.0.as_ref())
            .map(|hb| &hb.dev);

        type LiveIpOwnerRank = (bool, bool, u64, Reverse<String>);
        let mut live_ip_best: HashMap<String, (LiveIpOwnerRank, String)> = HashMap::new();
        let mut dev_by_mac = HashMap::with_capacity(raw_devs.len());
        for d in raw_devs {
            if let Some(nm) = normalize_mac(&d.mac) {
                let canon = resolve_alias_mac(&alias_map, &nm);
                if !d.ip.is_empty() {
                    let prev_ls = raw_devs_map
                        .get(&canon)
                        .and_then(|v| v.as_object())
                        .map(|o| val_u64(o.get("last_seen")))
                        .unwrap_or(0);
                    let rank = (d.online, d.neigh_stale, prev_ls, Reverse(canon.clone()));
                    let replace = live_ip_best
                        .get(&d.ip)
                        .is_none_or(|(cur_rank, _)| rank > *cur_rank);
                    if replace {
                        live_ip_best.insert(d.ip.clone(), (rank, canon.clone()));
                    }
                }
                dev_by_mac.insert(canon, d);
            }
        }
        let live_ip_owner: HashMap<String, String> = live_ip_best
            .into_iter()
            .map(|(ip, (_, mac))| (ip, mac))
            .collect();

        let forgotten = self.load_forgotten_macs();
        let seen_mono_map = self
            .presence_seen_mono
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();

        let mut probe_candidates: Vec<String> = Vec::new();
        let mut cand_seen: HashSet<String> = HashSet::new();

        let mut keys: Vec<(&String, &Value)> = raw_devs_map.iter().collect();
        keys.sort_by(|a, b| a.0.cmp(b.0));

        for (raw_k, v) in keys {
            let Some(entry) = v.as_object() else {
                continue;
            };
            let Some(nk) = normalize_presence_key(raw_k) else {
                continue;
            };
            if is_tunnel_presence_key(&nk) {
                continue;
            }
            let key = resolve_alias_mac(&alias_map, &nk);
            if forgotten.contains(&key) {
                continue;
            }
            let was_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !was_online {
                continue;
            }
            let dv = dev_by_mac.get(&key);
            let old_ip = entry.get("ip").and_then(|v| v.as_str()).unwrap_or("");
            let ip = dv
                .map(|x| x.ip.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(old_ip);
            if !is_valid_ipv4_str(ip) {
                continue;
            }
            let owns_ip = live_ip_owner
                .get(ip)
                .map(|owner| owner == &key)
                .unwrap_or(true);
            if !owns_ip {
                continue;
            }
            // Client-originated uplink only (`du + pu`): server downlink retransmissions
            // after an abrupt Wi-Fi drop must not suppress proactive L2 ARP probing.
            let live_up_bps = if live_fresh {
                live.bps
                    .get(ip)
                    .and_then(|m| m.0.as_ref())
                    .map(|b| b.du.saturating_add(b.pu))
                    .unwrap_or(0)
            } else {
                0
            };
            let h_up_bytes: u64 = cur_hb_dev
                .and_then(|m| m.get(ip))
                .map(|arr| arr[0].saturating_add(arr[2]))
                .unwrap_or(0);
            let h_up_delta = compute_hb_up_delta(entry, &cur_hkey, h_up_bytes, was_online);
            let raw_online = dv.map(|x| x.online).unwrap_or(false);
            let raw_neigh_stale = dv.map(|x| x.neigh_stale).unwrap_or(false);
            let seen_now = raw_online
                || (is_cold_init && raw_neigh_stale)
                || live_up_bps > 0
                || h_up_delta > 0;
            if seen_now {
                continue;
            }
            let seen_mono_age = if let Some(&prev_m) = seen_mono_map.get(&key) {
                mono_now.saturating_sub(prev_m)
            } else {
                let ls = val_u64(entry.get("last_seen"));
                if ls > 0 && now >= ls {
                    now - ls
                } else {
                    0
                }
            };
            if seen_mono_age >= PRESENCE_OFFLINE_GRACE_SEC
                && !cand_seen.contains(ip)
                && probe_candidates.len() < PRESENCE_MAX_L2_PROBES
            {
                cand_seen.insert(ip.to_string());
                probe_candidates.push(ip.to_string());
            }
        }

        Some((probe_candidates, cand_seen))
    }

    /// Pass 1 + Pass 2 executed while holding `state_file_lock(&tmp_path)`: re-reads fresh
    /// `zora-presence.json` + `names.json` + `forgotten.json`, merges `l2_alive` verdicts,
    /// and writes atomically so concurrent `rename`/`deviceforget` are never clobbered.
    fn apply_presence_sample(
        &self,
        now: u64,
        mono_now: u64,
        force_checkpoint: bool,
        l2_alive: &HashSet<String>,
        cand_seen: &HashSet<String>,
        ap_snap: &ApBandSnapshot,
    ) -> Vec<(String, String, String, String)> {
        if self.cfg.read_only {
            return Vec::new();
        }
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "presence") {
            return Vec::new();
        }

        let tmp_path = self.tmp_path("zora-presence.json");
        let persist_path = self.state_path("presence.json");
        let sqlite_only = self.sqlite_only_history();
        let mut doc = read_json_object_fresh(&tmp_path);
        let mut is_cold_init = false;
        if doc.get("devs").and_then(|v| v.as_object()).is_none()
            && !sqlite_only
        {
            doc = read_json_object_fresh(&persist_path);
            is_cold_init = true;
        }
        if doc.get("devs").and_then(|v| v.as_object()).is_none() {
            doc.insert("created_ts".to_string(), json!(now));
            doc.insert("last_sample".to_string(), json!(0));
            doc.insert("last_flush".to_string(), json!(0));
            doc.insert("devs".to_string(), json!({}));
            doc.insert("events".to_string(), json!([]));
            is_cold_init = true;
        }

        let last_s_mono = self
            .last_presence_sample_mono
            .load(std::sync::atomic::Ordering::Acquire);
        if !force_checkpoint
            && !is_cold_init
            && last_s_mono > 0
            && mono_now.saturating_sub(last_s_mono) < 10
        {
            return Vec::new();
        }

        // Pure kernel neighbor liveness (no presence overlay) to break circular self-latch.
        let raw_devs = self.collect_devices_raw();
        let alias_map = self.load_alias_map();
        let names = self.load_normalized_names();
        let mut ap_band_by_canon: HashMap<String, String> =
            HashMap::with_capacity(ap_snap.band_by_mac.len());
        for (raw_mac, band) in &ap_snap.band_by_mac {
            let canon = resolve_alias_mac(&alias_map, raw_mac);
            let replace = ap_band_by_canon
                .get(&canon)
                .is_none_or(|cur| band_rank(band) > band_rank(cur));
            if replace {
                ap_band_by_canon.insert(canon, band.clone());
            }
        }
        let live = self.current_live_traffic();
        let live_fresh =
            self.is_live_traffic_fresh_at(now, mono_now.saturating_mul(1000), 120);
        let live_dt = if live_fresh {
            live.dt.max(1)
        } else {
            2
        };

        let hist: Option<TrafficHistHoursSlim> =
            read_json_typed::<TrafficHistHoursSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some())
                .or_else(|| {
                    if sqlite_only {
                        None
                    } else {
                        read_json_typed(&self.state_path("traffic_history.json"))
                    }
                });
        let cur_hkey = format_local_hour(now as i64);
        let cur_hb_dev: Option<&HashMap<String, [u64; 4]>> = hist
            .as_ref()
            .and_then(|h| h.hours.as_ref())
            .and_then(|hours| hours.get(&cur_hkey))
            .and_then(|hb| hb.0.as_ref())
            .map(|hb| &hb.dev);

        // Resolve aliases.json on existing LAN MAC keys while preserving `ing_*` tunnel keys
        // across 15s ticks and restarts.
        let mut changed = false;
        let mut all_keys: HashSet<String> = HashSet::new();
        let raw_devs_map = doc
            .remove("devs")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut raw_entries: Vec<(String, String, bool, Map<String, Value>)> =
            Vec::with_capacity(raw_devs_map.len());
        for (raw_k, v) in raw_devs_map {
            let Some(obj) = v.as_object().cloned() else {
                continue;
            };
            let Some(nk) = normalize_presence_key(&raw_k) else {
                continue;
            };
            let is_tunnel = is_tunnel_presence_key(&nk);
            let canon = if is_tunnel {
                nk
            } else {
                resolve_alias_mac(&alias_map, &nk)
            };
            raw_entries.push((raw_k, canon, is_tunnel, obj));
        }
        raw_entries.sort_by(|a, b| {
            let a_is_canon = a.0 == a.1;
            let b_is_canon = b.0 == b.1;
            b_is_canon.cmp(&a_is_canon).then_with(|| a.0.cmp(&b.0))
        });
        let mut devs_map: Map<String, Value> = Map::new();
        for (raw_k, canon, is_tunnel, mut obj) in raw_entries {
            if raw_k != canon {
                changed = true;
            }
            if is_tunnel {
                obj.insert("mac".to_string(), json!(""));
                obj.insert("device_id".to_string(), json!(canon));
            } else {
                obj.insert("mac".to_string(), json!(canon));
            }
            if let Some(existing_obj) = devs_map.get_mut(&canon).and_then(|v| v.as_object_mut()) {
                merge_presence_dev_entry(existing_obj, &obj);
                changed = true;
            } else {
                devs_map.insert(canon.clone(), Value::Object(obj));
            }
            all_keys.insert(canon);
        }

        // Authoritative IP -> canonical MAC owner map ranked by
        // (online, neigh_stale, prev_last_seen, Reverse(mac)) so a dead ghost MAC with a
        // lexicographically smaller MAC never steals IP ownership if ARP momentarily expires.
        type LiveIpOwnerRank = (bool, bool, u64, Reverse<String>);
        let mut live_ip_best: HashMap<String, (LiveIpOwnerRank, String)> = HashMap::new();
        let mut dev_by_mac = HashMap::with_capacity(raw_devs.len());
        for d in raw_devs {
            if let Some(nm) = normalize_mac(&d.mac) {
                let canon = resolve_alias_mac(&alias_map, &nm);
                if !d.ip.is_empty() {
                    let prev_ls = devs_map
                        .get(&canon)
                        .and_then(|v| v.as_object())
                        .map(|o| val_u64(o.get("last_seen")))
                        .unwrap_or(0);
                    let rank = (d.online, d.neigh_stale, prev_ls, Reverse(canon.clone()));
                    let replace = live_ip_best
                        .get(&d.ip)
                        .is_none_or(|(cur_rank, _)| rank > *cur_rank);
                    if replace {
                        live_ip_best.insert(d.ip.clone(), (rank, canon.clone()));
                    }
                }
                all_keys.insert(canon.clone());
                dev_by_mac.insert(canon, d);
            }
        }
        let live_ip_owner: HashMap<String, String> = live_ip_best
            .into_iter()
            .map(|(ip, (_, mac))| (ip, mac))
            .collect();

        // Build unified tunnel peer candidates (WireGuard + Tailscale + ZeroTier) plus
        // traffic fallback so active tunnel peers track online/offline even without local API access.
        let tunnel_snap = self.tunnel_ingress_snapshot();
        let mut tunnel_by_key: HashMap<String, TunnelCandidate> = HashMap::new();
        for p in tunnel_snap.peers.values() {
            if p.ip.is_empty() || tunnel_snap.is_self_ip(&p.ip) {
                continue;
            }
            let key = tunnel_presence_key(p.ingress, &p.ip);
            all_keys.insert(key.clone());
            tunnel_by_key.insert(
                key,
                TunnelCandidate {
                    ingress: p.ingress,
                    tag: p.tag,
                    ip: p.ip.clone(),
                    name: p.name.clone(),
                    online: p.online,
                    first_seen: p.last_handshake,
                },
            );
        }
        let mut synth_tunnel_ip = |ip: &str| {
            if ip.is_empty()
                || tunnel_snap.is_self_ip(ip)
                || tunnel_snap.peers.contains_key(ip)
                || live_ip_owner.contains_key(ip)
            {
                return;
            }
            if let Some(ing) = tunnel_snap.match_ip(ip) {
                let key = tunnel_presence_key(ing.ingress, ip);
                all_keys.insert(key.clone());
                tunnel_by_key.entry(key).or_insert(TunnelCandidate {
                    ingress: ing.ingress,
                    tag: ing.tag,
                    ip: ip.to_string(),
                    name: ing.name,
                    online: false,
                    first_seen: 0,
                });
            }
        };
        if live_fresh {
            for (ip, m) in &live.bps {
                let up_sum = m
                    .0
                    .as_ref()
                    .map(|b| b.du.saturating_add(b.pu))
                    .unwrap_or(0);
                if up_sum > 0 {
                    synth_tunnel_ip(ip);
                }
            }
        }
        if let Some(hb_dev) = cur_hb_dev {
            for (ip, arr) in hb_dev {
                let up_sum = arr[0].saturating_add(arr[2]);
                if up_sum > 0 {
                    synth_tunnel_ip(ip);
                }
            }
        }

        let mut events: Vec<Value> = doc
            .remove("events")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let pol = read_storage_policy(&self.cfg.state_dir);
        let prune_dev_age = pol.presence_days.saturating_mul(86400);
        let cur_slot_key = ((now / PRESENCE_SLOT_SEC) * PRESENCE_SLOT_SEC).to_string();
        let slot_cutoff = now.saturating_sub(PRESENCE_PRUNE_SLOT_AGE);

        let mut key_list: Vec<String> = all_keys.into_iter().collect();
        key_list.sort();

        // Pass 1: evaluate liveness and enforce IP-owner guard (LAN only) against fresh doc.
        let mut evals: Vec<PresenceEval> = Vec::with_capacity(key_list.len());

        let forgotten = self.load_forgotten_macs();
        let mut revived: Vec<String> = Vec::new();
        for key in key_list {
            let is_tunnel = is_tunnel_presence_key(&key);
            let dv = if is_tunnel { None } else { dev_by_mac.get(&key) };
            let tc = if is_tunnel { tunnel_by_key.get(&key) } else { None };
            let parsed_t = if is_tunnel {
                parse_tunnel_presence_key(&key)
            } else {
                None
            };
            if !is_tunnel && forgotten.contains(&key) {
                if dv.map(|x| x.online).unwrap_or(false) {
                    revived.push(key.clone());
                } else {
                    if devs_map.remove(&key).is_some() {
                        changed = true;
                    }
                    continue;
                }
            }
            let existed_in_devs = devs_map.contains_key(&key);
            let mut entry = devs_map
                .remove(&key)
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_else(|| {
                    changed = true;
                    let mut m = Map::new();
                    m.insert(
                        "mac".to_string(),
                        json!(if is_tunnel { "" } else { key.as_str() }),
                    );
                    m.insert("ip".to_string(), json!(""));
                    m.insert("name".to_string(), json!(""));
                    m.insert("vendor".to_string(), json!(""));
                    if is_tunnel {
                        m.insert("ingress".to_string(), json!(""));
                        m.insert("ingress_tag".to_string(), json!(""));
                        m.insert("device_id".to_string(), json!(key));
                    }
                    m.insert("online".to_string(), json!(false));
                    m.insert("online_since".to_string(), json!(0));
                    m.insert("offline_since".to_string(), json!(0));
                    m.insert("last_seen".to_string(), json!(0));
                    m.insert("miss_count".to_string(), json!(0));
                    let init_fs = if is_tunnel {
                        tc.map(|x| x.first_seen).filter(|&t| t > 0).unwrap_or(now)
                    } else {
                        dv.map(|x| x.first_seen).filter(|&t| t > 0).unwrap_or(now)
                    };
                    m.insert("first_seen".to_string(), json!(init_fs));
                    m.insert("slots".to_string(), json!({}));
                    m
                });

            let old_ip = entry.get("ip").and_then(|v| v.as_str()).unwrap_or("");
            let old_name = entry.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let old_vendor = entry.get("vendor").and_then(|v| v.as_str()).unwrap_or("");
            let old_ingress = entry.get("ingress").and_then(|v| v.as_str()).unwrap_or("");
            let old_ingress_tag = entry
                .get("ingress_tag")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let old_device_id = entry
                .get("device_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");

            let (ip, name, vendor, ingress, ingress_tag) = if is_tunnel {
                let ip = tc
                    .map(|x| x.ip.as_str())
                    .filter(|s| !s.is_empty())
                    .or_else(|| (!old_ip.is_empty()).then_some(old_ip))
                    .or_else(|| parsed_t.as_ref().map(|x| x.2.as_str()))
                    .unwrap_or("")
                    .to_string();
                let name = tc
                    .map(|x| x.name.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(old_name)
                    .to_string();
                let ingress = tc
                    .map(|x| x.ingress)
                    .filter(|s| !s.is_empty())
                    .or_else(|| (!old_ingress.is_empty()).then_some(old_ingress))
                    .or_else(|| parsed_t.as_ref().map(|x| x.0))
                    .unwrap_or("")
                    .to_string();
                let ingress_tag = tc
                    .map(|x| x.tag)
                    .filter(|s| !s.is_empty())
                    .or_else(|| (!old_ingress_tag.is_empty()).then_some(old_ingress_tag))
                    .or_else(|| parsed_t.as_ref().map(|x| x.1))
                    .unwrap_or_else(|| ingress_tag_for(&ingress))
                    .to_string();
                (ip, name, String::new(), ingress, ingress_tag)
            } else {
                let ip = dv
                    .map(|x| x.ip.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(old_ip)
                    .to_string();
                let name = names
                    .get(&key)
                    .map(String::as_str)
                    .filter(|s| !s.is_empty())
                    .or_else(|| dv.map(|x| x.host.as_str()).filter(|s| !s.is_empty()))
                    .unwrap_or(old_name)
                    .to_string();
                let vendor = dv
                    .map(|x| x.vendor.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(old_vendor)
                    .to_string();
                (ip, name, vendor, String::new(), String::new())
            };

            if ip != old_ip
                || name != old_name
                || vendor != old_vendor
                || (is_tunnel
                    && (ingress != old_ingress
                        || ingress_tag != old_ingress_tag
                        || old_device_id != key))
            {
                changed = true;
            }
            if is_tunnel {
                entry.insert("mac".to_string(), json!(""));
                entry.insert("ip".to_string(), json!(ip));
                entry.insert("name".to_string(), json!(name));
                entry.insert("vendor".to_string(), json!(""));
                entry.insert("ingress".to_string(), json!(ingress));
                entry.insert("ingress_tag".to_string(), json!(ingress_tag));
                entry.insert("device_id".to_string(), json!(key));
            } else {
                entry.insert("mac".to_string(), json!(key));
                entry.insert("ip".to_string(), json!(ip));
                entry.insert("name".to_string(), json!(name));
                entry.insert("vendor".to_string(), json!(vendor));
            }

            let owns_ip = if is_tunnel || ip.is_empty() {
                true
            } else {
                live_ip_owner
                    .get(&ip)
                    .map(|owner| owner == &key)
                    .unwrap_or(true)
            };

            let was_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let (live_up_bps_for_ip, live_total_bps_for_ip) = if live_fresh && !ip.is_empty() {
                live.bps
                    .get(&ip)
                    .and_then(|m| m.0.as_ref())
                    .map(|b| {
                        let up = b.du.saturating_add(b.pu);
                        let tot = up.saturating_add(b.dd).saturating_add(b.pd);
                        (up, tot)
                    })
                    .unwrap_or((0, 0))
            } else {
                (0, 0)
            };

            let (eff_up_bps, eff_h_up_delta, eff_total_bps, eff_h_total_delta) =
                if owns_ip && !ip.is_empty() {
                    let hb_arr = cur_hb_dev.and_then(|m| m.get(&ip)).copied().unwrap_or([0; 4]);
                    let h_bytes: u64 = hb_arr[0]
                        .saturating_add(hb_arr[1])
                        .saturating_add(hb_arr[2])
                        .saturating_add(hb_arr[3]);
                    let h_up_bytes: u64 = hb_arr[0].saturating_add(hb_arr[2]);
                    let same_hb_key = entry
                        .get("last_hb_key")
                        .and_then(|v| v.as_str())
                        == Some(cur_hkey.as_str());
                    let prev_hb_bytes = val_u64(entry.get("last_hb_bytes"));
                    let h_total_delta = if same_hb_key {
                        h_bytes.saturating_sub(prev_hb_bytes)
                    } else {
                        h_bytes
                    };
                    let h_up_delta =
                        compute_hb_up_delta(&entry, &cur_hkey, h_up_bytes, was_online);
                    let has_up_baseline = entry.contains_key("last_hb_up_bytes");
                    let same_hb_up_key = entry
                        .get("last_hb_up_key")
                        .and_then(|v| v.as_str())
                        == Some(cur_hkey.as_str());
                    if h_bytes > 0 || !same_hb_key {
                        entry.insert("last_hb_key".to_string(), json!(cur_hkey));
                        entry.insert("last_hb_bytes".to_string(), json!(h_bytes));
                    }
                    if h_up_bytes > 0 || !same_hb_up_key || !has_up_baseline {
                        entry.insert("last_hb_up_key".to_string(), json!(cur_hkey));
                        entry.insert("last_hb_up_bytes".to_string(), json!(h_up_bytes));
                    }
                    (
                        live_up_bps_for_ip,
                        h_up_delta,
                        live_total_bps_for_ip,
                        h_total_delta,
                    )
                } else {
                    (0, 0, 0, 0)
                };

            // Only client-originated uplink (`du + pu`) proves liveness; pure server downlink
            // TCP retransmissions after an abrupt disconnect must not refresh `last_seen`.
            let seen_now = if is_tunnel {
                tc.map(|x| x.online).unwrap_or(false) || eff_up_bps > 0 || eff_h_up_delta > 0
            } else {
                let raw_online = dv.map(|x| x.online).unwrap_or(false);
                let raw_neigh_stale = dv.map(|x| x.neigh_stale).unwrap_or(false);
                raw_online
                    || (is_cold_init && raw_neigh_stale)
                    || eff_up_bps > 0
                    || eff_h_up_delta > 0
            };
            let active_traffic = eff_total_bps.saturating_mul(live_dt) > 1024
                || eff_total_bps > 1024
                || eff_h_total_delta > 1024;

            let _seen_mono_age = {
                let mut map = self
                    .presence_seen_mono
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if seen_now {
                    map.insert(key.clone(), mono_now.max(1));
                    0
                } else if let Some(&prev_m) = map.get(&key) {
                    mono_now.saturating_sub(prev_m)
                } else {
                    // First observation after restart without an in-RAM monotonic anchor:
                    // fall back to wall-clock age only if both clocks look consistent.
                    let ls = val_u64(entry.get("last_seen"));
                    if ls > 0 && now >= ls {
                        now - ls
                    } else {
                        map.insert(key.clone(), mono_now.max(1));
                        0
                    }
                }
            };

            evals.push(PresenceEval {
                key,
                is_tunnel,
                is_new_lan_entry: !is_tunnel && !existed_in_devs,
                ip,
                name,
                vendor,
                ingress,
                ingress_tag,
                has_dv: if is_tunnel { tc.is_some() } else { dv.is_some() },
                owns_ip,
                seen_now,
                active_traffic,
                was_online,
                entry,
            });
        }
        if !revived.is_empty() {
            self.unforget_macs(&revived);
        }

        // Pass 2: apply state transitions using live + L2 probe verdicts.
        let mut new_unknown_candidates: Vec<(String, String, String, String)> = Vec::new();
        for ev in evals {
            let PresenceEval {
                key,
                is_tunnel,
                is_new_lan_entry,
                ip,
                name,
                vendor,
                ingress,
                ingress_tag,
                has_dv,
                owns_ip,
                seen_now,
                active_traffic,
                was_online,
                mut entry,
            } = ev;
            if !is_cold_init && is_new_lan_entry && seen_now && !names.contains_key(&key) {
                new_unknown_candidates.push((
                    key.clone(),
                    ip.clone(),
                    name.clone(),
                    vendor.clone(),
                ));
            }
            let mut slots = entry
                .remove("slots")
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();

            if !is_tunnel && !ip.is_empty() && !owns_ip {
                // Another MAC is currently the authoritative `live_ip_owner` of `ip`
                // (e.g., recreated Docker/VM container). Silently demote this superseded
                // MAC without appending a fake "offline" transition event.
                if was_online
                    || val_u64(entry.get("miss_count")) != 0
                    || val_u64(entry.get("online_since")) != 0
                {
                    entry.insert("online".to_string(), json!(false));
                    entry.insert("miss_count".to_string(), json!(0));
                    entry.insert("online_since".to_string(), json!(0));
                    changed = true;
                }
            } else if seen_now {
                entry.insert("miss_count".to_string(), json!(0));
                let live_band = resolve_device_band(
                    is_tunnel,
                    &ingress_tag,
                    &key,
                    &ap_band_by_canon,
                );
                if !was_online {
                    let off_ts = val_u64(entry.get("offline_since"));
                    let off_dur = safe_wall_duration(now, off_ts);
                    entry.insert("online".to_string(), json!(true));
                    entry.insert("online_since".to_string(), json!(now));
                    entry.insert("offline_since".to_string(), json!(0));
                    entry.insert("last_band".to_string(), json!(live_band));
                    changed = true;
                    if !is_cold_init {
                        let ev_val = if is_tunnel {
                            json!({
                                "ts": now,
                                "kind": "online",
                                "mac": "",
                                "ip": ip,
                                "name": name,
                                "vendor": "",
                                "ingress": ingress,
                                "ingress_tag": ingress_tag,
                                "device_id": key,
                                "band": "",
                                "duration_s": off_dur,
                                "inferred": false,
                            })
                        } else {
                            json!({
                                "ts": now,
                                "kind": "online",
                                "mac": key,
                                "ip": ip,
                                "name": name,
                                "vendor": vendor,
                                "band": live_band,
                                "duration_s": off_dur,
                                "inferred": false,
                            })
                        };
                        events.insert(0, ev_val);
                    }
                } else {
                    if val_u64(entry.get("online_since")) == 0 {
                        entry.insert("online_since".to_string(), json!(now));
                    }
                    entry.insert("offline_since".to_string(), json!(0));
                    if !live_band.is_empty() {
                        let prev_band = entry
                            .get("last_band")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if prev_band != live_band {
                            entry.insert("last_band".to_string(), json!(live_band));
                            changed = true;
                        }
                    }
                }
                entry.insert("last_seen".to_string(), json!(now));
                let want_val = if active_traffic { 2u64 } else { 1u64 };
                if want_val > val_u64(slots.get(&cur_slot_key)) {
                    slots.insert(cur_slot_key.clone(), json!(want_val));
                    changed = true;
                }
            } else if was_online {
                let ls = val_u64(entry.get("last_seen"));
                let offline_age = {
                    let map = self
                        .presence_seen_mono
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if let Some(&prev_m) = map.get(&key) {
                        mono_now.saturating_sub(prev_m)
                    } else {
                        now.saturating_sub(ls)
                    }
                };
                let grace_sec = if is_tunnel {
                    TUNNEL_OFFLINE_GRACE_SEC
                } else {
                    PRESENCE_OFFLINE_GRACE_SEC
                };
                if offline_age >= grace_sec {
                    let can_probe = !is_tunnel && owns_ip && is_valid_ipv4_str(&ip);
                    if can_probe && l2_alive.contains(&ip) {
                        self.presence_seen_mono
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(key.clone(), mono_now.max(1));
                        entry.insert("last_seen".to_string(), json!(now));
                        entry.insert("miss_count".to_string(), json!(0));
                        entry.insert("online".to_string(), json!(true));
                        entry.insert("offline_since".to_string(), json!(0));
                        let live_band = resolve_device_band(
                            is_tunnel,
                            &ingress_tag,
                            &key,
                            &ap_band_by_canon,
                        );
                        if !live_band.is_empty() {
                            let prev_band = entry
                                .get("last_band")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if prev_band != live_band {
                                entry.insert("last_band".to_string(), json!(live_band));
                                changed = true;
                            }
                        }
                        if val_u64(slots.get(&cur_slot_key)) < 1 {
                            slots.insert(cur_slot_key.clone(), json!(1));
                            changed = true;
                        }
                    } else if !can_probe || cand_seen.contains(&ip) {
                        let misses = val_u64(entry.get("miss_count")) + 1;
                        if misses >= PRESENCE_OFFLINE_MISS_LIMIT {
                            let ev_ts = if ls > 0 { ls } else { now };
                            let os_ts = val_u64(entry.get("online_since"));
                            let dur = safe_wall_duration(ev_ts, os_ts);
                            let prev_band = if is_tunnel || !ingress_tag.is_empty() {
                                String::new()
                            } else {
                                entry
                                    .get("last_band")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string()
                            };
                            entry.insert("online".to_string(), json!(false));
                            entry.insert("online_since".to_string(), json!(0));
                            entry.insert("offline_since".to_string(), json!(ev_ts));
                            entry.insert("miss_count".to_string(), json!(0));
                            changed = true;
                            let ev_val = if is_tunnel {
                                json!({
                                    "ts": ev_ts,
                                    "kind": "offline",
                                    "mac": "",
                                    "ip": ip,
                                    "name": name,
                                    "vendor": "",
                                    "ingress": ingress,
                                    "ingress_tag": ingress_tag,
                                    "device_id": key,
                                    "band": "",
                                    "duration_s": dur,
                                    "inferred": false,
                                })
                            } else {
                                json!({
                                    "ts": ev_ts,
                                    "kind": "offline",
                                    "mac": key,
                                    "ip": ip,
                                    "name": name,
                                    "vendor": vendor,
                                    "band": prev_band,
                                    "duration_s": dur,
                                    "inferred": false,
                                })
                            };
                            events.insert(0, ev_val);
                        } else {
                            entry.insert("miss_count".to_string(), json!(misses));
                        }
                    }
                } else {
                    entry.insert("miss_count".to_string(), json!(0));
                }
            } else {
                entry.insert("miss_count".to_string(), json!(0));
            }

            let old_slot_keys: Vec<String> = slots
                .keys()
                .filter(|k| k.parse::<u64>().unwrap_or(0) < slot_cutoff)
                .cloned()
                .collect();
            if !old_slot_keys.is_empty() {
                for k in old_slot_keys {
                    slots.remove(&k);
                }
                changed = true;
            }

            let is_now_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let last_seen = val_u64(entry.get("last_seen"));
            if !has_dv
                && !is_now_online
                && slots.is_empty()
                && now.saturating_sub(last_seen) > prune_dev_age
            {
                changed = true;
                continue;
            }
            entry.insert("slots".to_string(), Value::Object(slots));
            devs_map.insert(key, Value::Object(entry));
        }

        // Prune monotonic seen cache to keys still retained in devs_map so evicted/ephemeral
        // MACs never accumulate across multi-year uptime.
        self.presence_seen_mono
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|k, _| devs_map.contains_key(k));

        if events.len() > PRESENCE_MAX_EVENTS {
            events.truncate(PRESENCE_MAX_EVENTS);
        }

        let was_dirty = doc.get("dirty").and_then(|v| v.as_bool()).unwrap_or(false);
        let dirty = was_dirty || changed;
        let last_flush = val_u64(doc.get("last_flush"));

        doc.insert("devs".to_string(), Value::Object(devs_map));
        doc.insert("events".to_string(), Value::Array(events));
        doc.insert("last_sample".to_string(), json!(now));
        doc.insert("dirty".to_string(), json!(dirty));
        self.last_presence_sample_mono
            .store(mono_now.max(1), std::sync::atomic::Ordering::Release);

        // 900s dirty-gated flash checkpoint driven by monotonic clock (or forced on shutdown).
        // In SQLite-only mode presence.json is never rewritten; hot tmpfs + history.db own the data.
        let prev_ckpt_mono = self
            .last_presence_ckpt_mono
            .load(std::sync::atomic::Ordering::Acquire);
        let ckpt_due = force_checkpoint
            || prev_ckpt_mono == 0
            || mono_now.saturating_sub(prev_ckpt_mono) >= FLASH_CHECKPOINT_SEC;
        if !sqlite_only && dirty && ckpt_due {
            doc.insert("last_flush".to_string(), json!(now));
            doc.insert("dirty".to_string(), json!(false));
            if write_json_atomic(&persist_path, &Value::Object(doc.clone()), 0o644).is_ok() {
                self.last_presence_ckpt_mono
                    .store(mono_now.max(1), std::sync::atomic::Ordering::Release);
            } else {
                doc.insert("dirty".to_string(), json!(true));
                doc.insert("last_flush".to_string(), json!(last_flush));
            }
        }
        let _ = write_json_atomic(&tmp_path, &Value::Object(doc), 0o644);
        self.cache.invalidate(&tmp_path);

        if new_unknown_candidates.is_empty() {
            return Vec::new();
        }
        let known_macs: HashSet<String> =
            read_json_object_fresh(&self.state_path("known_devices.json"))
                .keys()
                .filter_map(|k| normalize_mac(k))
                .collect();
        let whitelist_macs: HashSet<String> =
            self.load_whitelist_macs_fresh().into_iter().collect();
        new_unknown_candidates
            .into_iter()
            .filter(|(mac, _, _, _)| !known_macs.contains(mac) && !whitelist_macs.contains(mac))
            .collect()
    }

}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use crate::tunnel_ingress::{TunnelIngressSnapshot, TunnelPeer, TunnelSubnet};
    use crate::write_util::write_text_atomic;
    use std::sync::Arc;
    use std::time::Instant;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};

    async fn make_presence_disp(tag: &str) -> (std::path::PathBuf, ZoraDispatcher) {
        let base = std::env::temp_dir().join(format!(
            "zora-pres-tunnel-{tag}-{}-{}",
            std::process::id(),
            now_unix_secs()
        ));
        let state = base.join("state");
        let tmp = base.join("tmp");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&state).unwrap();
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = ZoraConfig {
            state_dir: state.clone(),
            tmp_dir: tmp.clone(),
            wal_dir: tmp.join("wal"),
            leases_path: tmp.join("dhcp.leases"),
            dhcp_uci_path: tmp.join("dhcp"),
            arp_path: tmp.join("arp"),
            conntrack_path: tmp.join("nf_conntrack"),
            wg_conf_path: state.join("wg0.conf"),
            wg_sb_conf_path: state.join("wg-config.json"),
            wg_sock_path: tmp.join("wg0.sock"),
            rule_file: state.join("blocked.json"),
            uci_dir: tmp.join("uci"),
            run_nft_selfcheck: false,
            ..ZoraConfig::default()
        };
        let geoip = Arc::new(zora_geoip::GeoIpManager::new(zora_geoip::GeoIpConfig {
            cfg_file: state.join("geoip.json"),
            managed_dir: state.join("ipdb"),
            dl_status_file: tmp.join("zora-geoip-dl.json"),
            v4_candidates: vec![],
            v6_candidates: vec![],
            overlay_path: state.clone(),
        }));
        let (_tx, rx) = tokio::sync::watch::channel(false);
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
        (base, ZoraDispatcher::new(cfg, geoip, ebpf))
    }

    fn set_tunnel_snap(disp: &ZoraDispatcher, wg_online: bool) {
        let mut snap = TunnelIngressSnapshot {
            subnets: vec![
                TunnelSubnet {
                    ingress: "wg",
                    tag: "WG",
                    cidr: "10.66.0.1/24".to_string(),
                    self_ip: "10.66.0.1".to_string(),
                },
                TunnelSubnet {
                    ingress: "tailscale",
                    tag: "TS",
                    cidr: "100.64.0.0/10".to_string(),
                    self_ip: "100.80.1.2".to_string(),
                },
            ],
            peers: HashMap::new(),
            ordered_ips: vec!["10.66.0.4".to_string()],
        };
        snap.peers.insert(
            "10.66.0.4".to_string(),
            TunnelPeer {
                ingress: "wg",
                tag: "WG",
                ip: "10.66.0.4".to_string(),
                name: "iPhone".to_string(),
                online: wg_online,
                self_ip: "10.66.0.1".to_string(),
                is_local_endpoint: false,
                endpoint: "112.81.77.8:53188".to_string(),
                endpoint_geo: String::new(),
                last_handshake: if wg_online { 1_767_000_000 } else { 0 },
                rx_bytes: 0,
                tx_bytes: 0,
            },
        );
        *disp.tunnel_ingress_cache.lock().unwrap() = Some((Instant::now(), snap));
    }

    #[tokio::test]
    async fn test_tunnel_presence_lifecycle_active_slot_grace_and_lan_coexistence() {
        let (base, disp) = make_presence_disp("lifecycle").await;
        let tmp = base.join("tmp");
        let lan_mac = "aa:bb:cc:dd:ee:01";
        let lan_ip = "192.168.1.50";
        let wg_key = "ing_wg_10_66_0_4";
        let ts_fallback_key = "ing_tailscale_100_80_1_99";
        let t0 = now_unix_secs();
        let slot_t15 = (((t0 + 15) / PRESENCE_SLOT_SEC) * PRESENCE_SLOT_SEC).to_string();
        let slot_t30 = (((t0 + 30) / PRESENCE_SLOT_SEC) * PRESENCE_SLOT_SEC).to_string();

        // Seed 1 LAN device in ARP + DHCP leases.
        write_text_atomic(
            &tmp.join("dhcp.leases"),
            &format!("1999999999 {lan_mac} {lan_ip} desktop *\n"),
            0o644,
        )
        .unwrap();
        write_text_atomic(
            &tmp.join("arp"),
            &format!(
                "IP address       HW type     Flags       HW address            Mask     Device\n\
                 {lan_ip}     0x1         0x2         {lan_mac}     *        br-lan\n"
            ),
            0o644,
        )
        .unwrap();

        // Cold init at t0: LAN device is online, WG peer is offline.
        set_tunnel_snap(&disp, false);
        disp.sched_sample_presence_at(t0, false);
        let doc0 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        let devs0 = doc0["devs"].as_object().unwrap();
        assert_eq!(devs0[lan_mac]["online"], json!(true));
        assert_eq!(devs0[wg_key]["online"], json!(false));
        assert_eq!(devs0[wg_key]["mac"], json!(""));
        assert_eq!(devs0[wg_key]["ingress"], json!("wg"));
        assert_eq!(devs0[wg_key]["ingress_tag"], json!("WG"));
        assert_eq!(devs0[wg_key]["device_id"], json!(wg_key));

        // t0 + 15: WG peer comes online (idle -> slot 1) -> emits "online" event.
        set_tunnel_snap(&disp, true);
        disp.sched_sample_presence_at(t0 + 15, false);
        let doc1 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        let devs1 = doc1["devs"].as_object().unwrap();
        assert_eq!(devs1[wg_key]["online"], json!(true));
        assert_eq!(devs1[wg_key]["slots"][&slot_t15], json!(1));
        let evs1 = doc1["events"].as_array().unwrap();
        assert_eq!(evs1.len(), 1);
        assert_eq!(evs1[0]["kind"], json!("online"));
        assert_eq!(evs1[0]["mac"], json!(""));
        assert_eq!(evs1[0]["ip"], json!("10.66.0.4"));
        assert_eq!(evs1[0]["ingress"], json!("wg"));
        assert_eq!(evs1[0]["ingress_tag"], json!("WG"));
        assert_eq!(evs1[0]["device_id"], json!(wg_key));

        // t0 + 30: active traffic upgrades WG slot to 2 AND synthesizes active TS fallback peer
        //          while skipping router self_ip (100.80.1.2).
        write_json_atomic(
            &tmp.join("zora-traffic-live.json"),
            &json!({
                "ts": t0 + 30,
                "dt": 2,
                "bps": {
                    "10.66.0.4": { "du": 1000, "dd": 2000, "pu": 0, "pd": 0 },
                    "100.80.1.99": { "du": 500, "dd": 1500, "pu": 0, "pd": 0 },
                    "100.80.1.2": { "du": 9999, "dd": 9999, "pu": 0, "pd": 0 }
                }
            }),
            0o644,
        )
        .unwrap();
        disp.reset_traffic_ram_state();
        disp.sched_sample_presence_at(t0 + 30, false);
        let doc2 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        let devs2 = doc2["devs"].as_object().unwrap();
        assert_eq!(devs2[wg_key]["slots"][&slot_t30], json!(2));
        assert_eq!(devs2[ts_fallback_key]["online"], json!(true));
        assert_eq!(devs2[ts_fallback_key]["ingress"], json!("tailscale"));
        assert_eq!(devs2[ts_fallback_key]["ingress_tag"], json!("TS"));
        assert!(
            !devs2.contains_key("ing_tailscale_100_80_1_2"),
            "router self_ip must never be synthesized as a tunnel peer"
        );

        // Stop live traffic & mark WG peer offline; keep LAN device alive in ARP.
        write_json_atomic(
            &tmp.join("zora-traffic-live.json"),
            &json!({ "ts": t0 + 45, "dt": 2, "bps": {} }),
            0o644,
        )
        .unwrap();
        disp.reset_traffic_ram_state();
        set_tunnel_snap(&disp, false);

        // t0 + 45 (age 15s < 30s grace): stays online, miss_count 0.
        disp.sched_sample_presence_at(t0 + 45, false);
        let doc3 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc3["devs"][wg_key]["online"], json!(true));
        assert_eq!(doc3["devs"][wg_key]["miss_count"], json!(0));

        // t0 + 60 (age 30s >= 30s grace): miss 1 -> still online (debounced), no L2 probe panic.
        disp.sched_sample_presence_at(t0 + 60, false);
        let doc4 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc4["devs"][wg_key]["online"], json!(true));
        assert_eq!(doc4["devs"][wg_key]["miss_count"], json!(1));

        // t0 + 75 (age 45s >= 30s grace): miss 2 -> transitions offline & emits "offline" event!
        disp.sched_sample_presence_at(t0 + 75, false);
        let doc5 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc5["devs"][wg_key]["online"], json!(false));
        assert_eq!(doc5["devs"][ts_fallback_key]["online"], json!(false));
        assert_eq!(doc5["devs"][lan_mac]["online"], json!(true));
        let evs5 = doc5["events"].as_array().unwrap();
        let wg_off = evs5
            .iter()
            .find(|e| e["device_id"] == wg_key && e["kind"] == "offline")
            .expect("WG peer must emit offline event after TUNNEL_OFFLINE_GRACE_SEC + 2 misses");
        assert_eq!(wg_off["mac"], json!(""));
        assert_eq!(wg_off["ip"], json!("10.66.0.4"));
        assert_eq!(wg_off["ingress"], json!("wg"));
        assert_eq!(wg_off["ingress_tag"], json!("WG"));
        assert_eq!(wg_off["band"], json!(""));

        let _ = std::fs::remove_dir_all(&base);
    }

    fn set_ap_band_snap(disp: &ZoraDispatcher, entries: &[(&str, &str)]) {
        let mut band_by_mac = HashMap::new();
        for (mac, band) in entries {
            if let Some(nm) = normalize_mac(mac) {
                band_by_mac.insert(nm, normalize_station_band(band).to_string());
            }
        }
        *disp.ap_band_cache.lock().unwrap() = Some((
            Instant::now(),
            ApBandSnapshot { band_by_mac },
        ));
    }

    fn write_arp_table(arp_path: &std::path::Path, rows: &[(&str, &str)]) {
        let mut out = String::from(
            "IP address       HW type     Flags       HW address            Mask     Device\n",
        );
        for (ip, mac) in rows {
            out.push_str(&format!(
                "{ip}     0x1         0x2         {mac}     *        br-lan\n"
            ));
        }
        write_text_atomic(arp_path, &out, 0o644).unwrap();
    }

    #[test]
    fn test_normalize_station_band_and_response_ingest() {
        assert_eq!(normalize_station_band("6GHz"), "6G");
        assert_eq!(normalize_station_band("6G"), "6G");
        assert_eq!(normalize_station_band(" 6ghz "), "6G");
        assert_eq!(normalize_station_band("5GHz"), "5G");
        assert_eq!(normalize_station_band("5G"), "5G");
        assert_eq!(normalize_station_band("5G+2.4G"), "5G");
        assert_eq!(normalize_station_band("2.4GHz"), "2.4G");
        assert_eq!(normalize_station_band("2.4G"), "2.4G");
        assert_eq!(normalize_station_band("2G"), "2.4G");
        assert_eq!(normalize_station_band("2ghz"), "2.4G");
        assert_eq!(normalize_station_band("LAN"), "LAN");
        assert_eq!(normalize_station_band("wired"), "LAN");
        assert_eq!(normalize_station_band("ethernet"), "LAN");
        assert_eq!(normalize_station_band(""), "");
        assert_eq!(normalize_station_band("unknown"), "");

        let mut snap = ApBandSnapshot::default();
        ingest_ap_stations_response(
            &json!({
                "success": true,
                "data": {
                    "ok": true,
                    "stations": [
                        { "mac": "AA:BB:CC:DD:EE:01", "band": "5GHz" },
                        { "mac": "aa:bb:cc:dd:ee:02", "band": "2.4GHz" },
                        { "mac": "aa:bb:cc:dd:ee:03", "band": "6GHz" },
                        { "mac": "aa:bb:cc:dd:ee:04", "band": "LAN" },
                        { "mac": "aa:bb:cc:dd:ee:05", "link": "wired" }
                    ]
                }
            }),
            &mut snap,
        );
        assert_eq!(
            snap.band_by_mac.get("aa:bb:cc:dd:ee:01").map(String::as_str),
            Some("5G")
        );
        assert_eq!(
            snap.band_by_mac.get("aa:bb:cc:dd:ee:02").map(String::as_str),
            Some("2.4G")
        );
        assert_eq!(
            snap.band_by_mac.get("aa:bb:cc:dd:ee:03").map(String::as_str),
            Some("6G")
        );
        assert_eq!(
            snap.band_by_mac.get("aa:bb:cc:dd:ee:04").map(String::as_str),
            Some("LAN")
        );
        assert_eq!(
            snap.band_by_mac.get("aa:bb:cc:dd:ee:05").map(String::as_str),
            Some("LAN")
        );
        // Absence from ap_stations never resolves to "LAN".
        assert_eq!(
            resolve_device_band(false, "", "aa:bb:cc:dd:ee:ff", &snap.band_by_mac),
            ""
        );
    }

    #[tokio::test]
    async fn test_presence_band_stamping_roam_lan_and_tunnel_exclusion() {
        let (base, disp) = make_presence_disp("band-lifecycle").await;
        let tmp = base.join("tmp");
        let arp_path = tmp.join("arp");
        let wifi_mac = "aa:bb:cc:dd:ee:11";
        let wifi_ip = "192.168.1.51";
        let absent_mac = "aa:bb:cc:dd:ee:22";
        let absent_ip = "192.168.1.52";
        let wired_mac = "aa:bb:cc:dd:ee:23";
        let wired_ip = "192.168.1.54";
        let noap_mac = "aa:bb:cc:dd:ee:33";
        let noap_ip = "192.168.1.53";
        let wg_key = "ing_wg_10_66_0_4";
        let t0 = now_unix_secs();

        write_text_atomic(
            &tmp.join("dhcp.leases"),
            &format!(
                "1999999999 {wifi_mac} {wifi_ip} phone *\n\
                 1999999999 {absent_mac} {absent_ip} desktop *\n\
                 1999999999 {wired_mac} {wired_ip} nas *\n\
                 1999999999 {noap_mac} {noap_ip} printer *\n"
            ),
            0o644,
        )
        .unwrap();

        // Cold init at t0 with empty ARP and WG offline so subsequent joins emit online events.
        write_arp_table(&arp_path, &[]);
        set_tunnel_snap(&disp, false);
        set_ap_band_snap(&disp, &[(wifi_mac, "5GHz"), (wired_mac, "LAN")]);
        disp.sched_sample_presence_at(t0, false);

        // t0 + 15: wifi_mac joins on 5G, wired_mac has explicit LAN evidence, absent_mac is
        //          NOT in ap_stations so band MUST be "" (never bogus "LAN"), WG peer has "".
        write_arp_table(
            &arp_path,
            &[(wifi_ip, wifi_mac), (absent_ip, absent_mac), (wired_ip, wired_mac)],
        );
        set_tunnel_snap(&disp, true);
        disp.sched_sample_presence_at(t0 + 15, false);

        let doc1 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc1["devs"][wifi_mac]["last_band"], json!("5G"));
        assert_eq!(doc1["devs"][absent_mac]["last_band"], json!(""));
        assert_eq!(doc1["devs"][wired_mac]["last_band"], json!("LAN"));
        assert_eq!(doc1["devs"][wg_key]["last_band"], json!(""));
        let evs1 = doc1["events"].as_array().unwrap();
        let wifi_on = evs1
            .iter()
            .find(|e| e["mac"] == wifi_mac && e["kind"] == "online")
            .expect("wifi online event");
        assert_eq!(wifi_on["band"], json!("5G"));
        let absent_on = evs1
            .iter()
            .find(|e| e["mac"] == absent_mac && e["kind"] == "online")
            .expect("absent online event");
        assert_eq!(absent_on["band"], json!(""));
        let wired_on = evs1
            .iter()
            .find(|e| e["mac"] == wired_mac && e["kind"] == "online")
            .expect("explicit wired online event");
        assert_eq!(wired_on["band"], json!("LAN"));
        let wg_on = evs1
            .iter()
            .find(|e| e["device_id"] == wg_key && e["kind"] == "online")
            .expect("wg online event");
        assert_eq!(wg_on["band"], json!(""));

        // t0 + 30: wifi_mac roams 5G -> 2.4G while staying online -> last_band updates to "2.4G".
        set_ap_band_snap(&disp, &[(wifi_mac, "2.4GHz"), (wired_mac, "LAN")]);
        disp.sched_sample_presence_at(t0 + 30, false);
        let doc2 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc2["devs"][wifi_mac]["last_band"], json!("2.4G"));

        // t0 + 45: AP module returns empty stations, noap_mac joins -> band must be "".
        set_ap_band_snap(&disp, &[]);
        write_arp_table(
            &arp_path,
            &[
                (wifi_ip, wifi_mac),
                (absent_ip, absent_mac),
                (wired_ip, wired_mac),
                (noap_ip, noap_mac),
            ],
        );
        disp.sched_sample_presence_at(t0 + 45, false);
        let doc3 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc3["devs"][noap_mac]["last_band"], json!(""));
        // wifi_mac keeps its last_band ("2.4G") because live_band is empty while staying online.
        assert_eq!(doc3["devs"][wifi_mac]["last_band"], json!("2.4G"));
        let noap_on = doc3["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["mac"] == noap_mac && e["kind"] == "online")
            .expect("noap online event");
        assert_eq!(noap_on["band"], json!(""));

        // Now wifi_mac and WG peer go offline (remove from ARP / mark WG offline).
        write_arp_table(
            &arp_path,
            &[(absent_ip, absent_mac), (wired_ip, wired_mac), (noap_ip, noap_mac)],
        );
        set_tunnel_snap(&disp, false);
        // Miss 1 after 60s LAN grace (t0 + 45 + 60 = t0 + 105).
        disp.sched_sample_presence_at(t0 + 105, false);
        // Miss 2 at t0 + 120 -> wifi_mac & WG peer transition offline!
        disp.sched_sample_presence_at(t0 + 120, false);

        let doc4 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        let evs4 = doc4["events"].as_array().unwrap();
        let wifi_off = evs4
            .iter()
            .find(|e| e["mac"] == wifi_mac && e["kind"] == "offline")
            .expect("wifi offline event");
        assert_eq!(wifi_off["band"], json!("2.4G"));
        let wg_off = evs4
            .iter()
            .find(|e| e["device_id"] == wg_key && e["kind"] == "offline")
            .expect("wg offline event");
        assert_eq!(wg_off["band"], json!(""));

        // Verify rpc_devicetimeline exposes `"band"` on both LAN and tunnel events.
        let tl = zora_api::RpcDispatcher::dispatch(&disp, "devicetimeline", json!({}))
            .await
            .expect("devicetimeline rpc");
        let tl_evs = tl["events"].as_array().expect("timeline events array");
        let tl_wifi_on = tl_evs
            .iter()
            .find(|e| e["mac"] == wifi_mac && e["kind"] == "online")
            .expect("timeline wifi online");
        assert_eq!(tl_wifi_on["band"], json!("5G"));
        let tl_wifi_off = tl_evs
            .iter()
            .find(|e| e["mac"] == wifi_mac && e["kind"] == "offline")
            .expect("timeline wifi offline");
        assert_eq!(tl_wifi_off["band"], json!("2.4G"));
        let tl_absent_on = tl_evs
            .iter()
            .find(|e| e["mac"] == absent_mac && e["kind"] == "online")
            .expect("timeline absent online");
        assert_eq!(tl_absent_on["band"], json!(""));
        let tl_wired_on = tl_evs
            .iter()
            .find(|e| e["mac"] == wired_mac && e["kind"] == "online")
            .expect("timeline wired online");
        assert_eq!(tl_wired_on["band"], json!("LAN"));
        let tl_noap_on = tl_evs
            .iter()
            .find(|e| e["mac"] == noap_mac && e["kind"] == "online")
            .expect("timeline noap online");
        assert_eq!(tl_noap_on["band"], json!(""));
        let tl_wg_on = tl_evs
            .iter()
            .find(|e| e["device_id"] == wg_key && e["kind"] == "online")
            .expect("timeline wg online");
        assert_eq!(tl_wg_on["band"], json!(""));
        let tl_wg_off = tl_evs
            .iter()
            .find(|e| e["device_id"] == wg_key && e["kind"] == "offline")
            .expect("timeline wg offline");
        assert_eq!(tl_wg_off["band"], json!(""));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_presence_wifi_disconnect_preserves_last_band_across_grace_and_offline() {
        let (base, disp) = make_presence_disp("char-iphone-5g-grace").await;
        let tmp = base.join("tmp");
        let arp_path = tmp.join("arp");
        let iphone_mac = "ac:df:a1:37:2f:64";
        let iphone_ip = "192.168.1.102";
        let other_wifi_mac = "aa:bb:cc:dd:ee:77";
        let absent_mac = "aa:bb:cc:dd:ee:88";
        let absent_ip = "192.168.1.150";
        let t0 = now_unix_secs();

        write_text_atomic(
            &tmp.join("dhcp.leases"),
            &format!(
                "1999999999 {iphone_mac} {iphone_ip} Char-iPhone *\n\
                 1999999999 {absent_mac} {absent_ip} unknown-host *\n"
            ),
            0o644,
        )
        .unwrap();

        // Cold init at t0 with empty ARP so tick 1 emits "online" events.
        write_arp_table(&arp_path, &[]);
        set_ap_band_snap(&disp, &[(iphone_mac, "5GHz"), (other_wifi_mac, "5GHz")]);
        disp.sched_sample_presence_at(t0, false);

        // Tick 1 (t0 + 15): Char-iPhone joins on 5G; absent_mac joins with no AP/wired evidence.
        write_arp_table(&arp_path, &[(iphone_ip, iphone_mac), (absent_ip, absent_mac)]);
        disp.sched_sample_presence_at(t0 + 15, false);
        let doc1 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc1["devs"][iphone_mac]["online"], json!(true));
        assert_eq!(doc1["devs"][iphone_mac]["last_band"], json!("5G"));
        assert_eq!(doc1["devs"][absent_mac]["online"], json!(true));
        assert_eq!(doc1["devs"][absent_mac]["last_band"], json!(""));
        let evs1 = doc1["events"].as_array().unwrap();
        let iphone_on = evs1
            .iter()
            .find(|e| e["mac"] == iphone_mac && e["kind"] == "online")
            .expect("Char-iPhone online event");
        assert_eq!(iphone_on["band"], json!("5G"));
        let absent_on = evs1
            .iter()
            .find(|e| e["mac"] == absent_mac && e["kind"] == "online")
            .expect("absent device online event");
        assert_eq!(absent_on["band"], json!(""));

        // Tick 2a (t0 + 30): Char-iPhone disconnects from 5G Wi-Fi — AP immediately drops its MAC
        // (while still reporting other stations), ARP briefly lingers before aging out.
        // last_band MUST stay "5G" (never overwritten to "LAN" or "").
        set_ap_band_snap(&disp, &[(other_wifi_mac, "5GHz")]);
        disp.sched_sample_presence_at(t0 + 30, false);
        let doc2a = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc2a["devs"][iphone_mac]["online"], json!(true));
        assert_eq!(doc2a["devs"][iphone_mac]["last_band"], json!("5G"));
        assert_eq!(doc2a["devs"][absent_mac]["last_band"], json!(""));

        // Tick 2b (t0 + 45): ARP gone, inside 60s offline grace window -> still online,
        // last_band MUST remain "5G".
        write_arp_table(&arp_path, &[]);
        disp.sched_sample_presence_at(t0 + 45, false);
        let doc2b = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc2b["devs"][iphone_mac]["online"], json!(true));
        assert_eq!(doc2b["devs"][iphone_mac]["last_band"], json!("5G"));

        // Tick 3 (t0 + 90, age 60s == grace): miss 1 -> still online, last_band still "5G".
        disp.sched_sample_presence_at(t0 + 90, false);
        let doc3 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc3["devs"][iphone_mac]["online"], json!(true));
        assert_eq!(doc3["devs"][iphone_mac]["miss_count"], json!(1));
        assert_eq!(doc3["devs"][iphone_mac]["last_band"], json!("5G"));

        // Tick 4 (t0 + 105, miss 2): transitions offline ->
        // Char-iPhone offline event MUST carry band = "5G" (NOT "LAN"!),
        // absent_mac offline event MUST carry band = "" (NEVER "LAN"!).
        disp.sched_sample_presence_at(t0 + 105, false);
        let doc4 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc4["devs"][iphone_mac]["online"], json!(false));
        assert_eq!(doc4["devs"][absent_mac]["online"], json!(false));
        let evs4 = doc4["events"].as_array().unwrap();
        let iphone_off = evs4
            .iter()
            .find(|e| e["mac"] == iphone_mac && e["kind"] == "offline")
            .expect("Char-iPhone offline event");
        assert_eq!(iphone_off["band"], json!("5G"));
        let absent_off = evs4
            .iter()
            .find(|e| e["mac"] == absent_mac && e["kind"] == "offline")
            .expect("absent device offline event");
        assert_eq!(absent_off["band"], json!(""));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_presence_pure_downlink_retransmit_goes_offline_and_allows_l2_probe() {
        let (base, disp) = make_presence_disp("pure-dl-offline").await;
        let tmp = base.join("tmp");
        let arp_path = tmp.join("arp");
        let mac = "aa:bb:cc:dd:ee:41";
        let ip = "192.168.1.102";
        let t0 = now_unix_secs();
        let hkey0 = format_local_hour(t0 as i64);

        write_text_atomic(
            &tmp.join("dhcp.leases"),
            &format!("1999999999 {mac} {ip} iphone *\n"),
            0o644,
        )
        .unwrap();
        write_arp_table(&arp_path, &[(ip, mac)]);
        write_json_atomic(
            &tmp.join("zora-traffic-hist.json"),
            &json!({
                "hours": {
                    hkey0.clone(): {
                        "dev": {
                            ip: [5000, 10000, 2000, 3000]
                        }
                    }
                }
            }),
            0o644,
        )
        .unwrap();

        // Seed legacy zora-presence.json (only 4-way `last_hb_bytes`, no `last_hb_up_bytes`)
        // to also verify upgrade safety on an already-online device.
        write_json_atomic(
            &tmp.join("zora-presence.json"),
            &json!({
                "created_ts": t0 - 600,
                "last_sample": t0 - 15,
                "last_flush": t0 - 15,
                "dirty": false,
                "devs": {
                    mac: {
                        "mac": mac,
                        "ip": ip,
                        "name": "iphone",
                        "vendor": "",
                        "online": true,
                        "online_since": t0 - 300,
                        "offline_since": 0,
                        "last_seen": t0 - 15,
                        "miss_count": 0,
                        "first_seen": t0 - 600,
                        "last_hb_key": hkey0,
                        "last_hb_bytes": 20000,
                        "slots": {}
                    }
                },
                "events": []
            }),
            0o644,
        )
        .unwrap();

        // Tick 0 (t0): ARP is present -> device stays online and seeds `last_hb_up_bytes = 7000`.
        disp.sched_sample_presence_at(t0, false);
        let doc0 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc0["devs"][mac]["online"], json!(true));
        assert_eq!(doc0["devs"][mac]["last_seen"], json!(t0));
        assert_eq!(doc0["devs"][mac]["last_hb_up_bytes"], json!(7000));

        // Abrupt Wi-Fi disconnect: ARP disappears, while Apple Push server keeps sending
        // pure downlink TCP retransmissions (`dd > 0, pd > 0, du = 0, pu = 0`) in both
        // `live.bps` and `cur_hb_dev`.
        write_arp_table(&arp_path, &[]);

        let set_pure_dl = |ts: u64, dd_hist: u64, pd_hist: u64| {
            let hk = format_local_hour(ts as i64);
            let mut hours = serde_json::Map::new();
            hours.insert(
                hkey0.clone(),
                json!({ "dev": { ip: [5000, dd_hist, 2000, pd_hist] } }),
            );
            if hk != hkey0 {
                hours.insert(
                    hk,
                    json!({ "dev": { ip: [0, dd_hist, 0, pd_hist] } }),
                );
            }
            write_json_atomic(&tmp.join("zora-traffic-hist.json"), &json!({ "hours": hours }), 0o644)
                .unwrap();
            write_json_atomic(
                &tmp.join("zora-traffic-live.json"),
                &json!({
                    "ts": ts,
                    "dt": 2,
                    "bps": {
                        ip: { "du": 0, "dd": 1500, "pu": 0, "pd": 800 }
                    }
                }),
                0o644,
            )
            .unwrap();
            disp.reset_traffic_ram_state();
        };

        // t0 + 30 (within 60s grace): pure downlink must NOT refresh `last_seen`.
        set_pure_dl(t0 + 30, 18000, 7000);
        disp.sched_sample_presence_at(t0 + 30, false);
        let doc1 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc1["devs"][mac]["online"], json!(true));
        assert_eq!(doc1["devs"][mac]["last_seen"], json!(t0));
        assert_eq!(doc1["devs"][mac]["miss_count"], json!(0));

        // t0 + 60 (age == 60s grace): Pass 1 MUST NOT suppress L2 ARP probe candidate,
        // and Pass 2 records miss 1 without refreshing `last_seen`.
        set_pure_dl(t0 + 60, 28000, 12000);
        let (cands, _) = disp
            .collect_l2_probe_candidates(t0 + 60, t0 + 60, false)
            .expect("probe candidate pass must run");
        assert!(
            cands.contains(&ip.to_string()),
            "pure downlink retransmission must not suppress proactive L2 ARP probing"
        );
        disp.sched_sample_presence_at(t0 + 60, false);
        let doc2 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc2["devs"][mac]["online"], json!(true));
        assert_eq!(doc2["devs"][mac]["last_seen"], json!(t0));
        assert_eq!(doc2["devs"][mac]["miss_count"], json!(1));

        // t0 + 75 (age 75s >= 60s grace): miss 2 -> transitions offline & emits "offline" event!
        set_pure_dl(t0 + 75, 40000, 18000);
        disp.sched_sample_presence_at(t0 + 75, false);
        let doc3 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc3["devs"][mac]["online"], json!(false));
        assert_eq!(doc3["devs"][mac]["last_seen"], json!(t0));
        let off_ev = doc3["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["mac"] == mac && e["kind"] == "offline");
        assert!(
            off_ev.is_some(),
            "device with only server downlink retransmissions must emit offline event"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_presence_upgrade_legacy_watermark_does_not_spike_seen_now() {
        let (base, disp) = make_presence_disp("upgrade-watermark").await;
        let tmp = base.join("tmp");
        let arp_path = tmp.join("arp");
        let mac_on = "aa:bb:cc:dd:ee:42";
        let ip_on = "192.168.1.103";
        let mac_off = "aa:bb:cc:dd:ee:43";
        let ip_off = "192.168.1.104";
        let t0 = now_unix_secs();
        let hkey0 = format_local_hour(t0 as i64);

        write_text_atomic(
            &tmp.join("dhcp.leases"),
            &format!(
                "1999999999 {mac_on} {ip_on} phone-on *\n\
                 1999999999 {mac_off} {ip_off} phone-off *\n"
            ),
            0o644,
        )
        .unwrap();
        write_arp_table(&arp_path, &[]);
        // Both IPs have historical uplink bytes from earlier in the current hour.
        write_json_atomic(
            &tmp.join("zora-traffic-hist.json"),
            &json!({
                "hours": {
                    hkey0.clone(): {
                        "dev": {
                            ip_on: [80000, 170000, 0, 0],
                            ip_off: [40000, 90000, 0, 0]
                        }
                    }
                }
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &tmp.join("zora-presence.json"),
            &json!({
                "created_ts": t0 - 600,
                "last_sample": t0 - 15,
                "last_flush": t0 - 15,
                "dirty": false,
                "devs": {
                    mac_on: {
                        "mac": mac_on,
                        "ip": ip_on,
                        "name": "phone-on",
                        "vendor": "",
                        "online": true,
                        "online_since": t0 - 300,
                        "offline_since": 0,
                        "last_seen": t0 - 70,
                        "miss_count": 0,
                        "first_seen": t0 - 600,
                        "last_hb_key": hkey0,
                        "last_hb_bytes": 250000,
                        "slots": {}
                    },
                    mac_off: {
                        "mac": mac_off,
                        "ip": ip_off,
                        "name": "phone-off",
                        "vendor": "",
                        "online": false,
                        "online_since": 0,
                        "offline_since": t0 - 120,
                        "last_seen": t0 - 180,
                        "miss_count": 0,
                        "first_seen": t0 - 600,
                        "last_hb_key": hkey0,
                        "last_hb_bytes": 130000,
                        "slots": {}
                    }
                },
                "events": []
            }),
            0o644,
        )
        .unwrap();

        // First tick after upgrade: neither device should get a bogus first-tick uplink spike.
        disp.sched_sample_presence_at(t0, false);
        let doc = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(doc["devs"][mac_on]["last_seen"], json!(t0 - 70));
        assert_eq!(doc["devs"][mac_on]["miss_count"], json!(1));
        assert_eq!(doc["devs"][mac_on]["last_hb_up_bytes"], json!(80000));
        assert_eq!(doc["devs"][mac_off]["online"], json!(false));
        assert_eq!(doc["devs"][mac_off]["last_hb_up_bytes"], json!(40000));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_presence_uplink_live_or_hourly_keeps_device_online() {
        let (base, disp) = make_presence_disp("uplink-online").await;
        let tmp = base.join("tmp");
        let arp_path = tmp.join("arp");
        let mac = "aa:bb:cc:dd:ee:44";
        let ip = "192.168.1.105";
        let t0 = now_unix_secs();
        let hkey0 = format_local_hour(t0 as i64);

        write_text_atomic(
            &tmp.join("dhcp.leases"),
            &format!("1999999999 {mac} {ip} laptop *\n"),
            0o644,
        )
        .unwrap();
        write_arp_table(&arp_path, &[(ip, mac)]);
        write_json_atomic(
            &tmp.join("zora-traffic-hist.json"),
            &json!({
                "hours": { hkey0.clone(): { "dev": { ip: [1000, 0, 1000, 0] } } }
            }),
            0o644,
        )
        .unwrap();

        // Cold init at t0: online via ARP, baseline `last_hb_up_bytes = 2000`.
        disp.sched_sample_presence_at(t0, false);
        write_arp_table(&arp_path, &[]);

        // t0 + 15: direct uplink in live.bps (`du > 0`) keeps device online.
        write_json_atomic(
            &tmp.join("zora-traffic-live.json"),
            &json!({ "ts": t0 + 15, "dt": 2, "bps": { ip: { "du": 120, "dd": 0, "pu": 0, "pd": 0 } } }),
            0o644,
        )
        .unwrap();
        disp.reset_traffic_ram_state();
        disp.sched_sample_presence_at(t0 + 15, false);
        let d1 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d1["devs"][mac]["online"], json!(true));
        assert_eq!(d1["devs"][mac]["last_seen"], json!(t0 + 15));

        // t0 + 30: proxy uplink in live.bps (`pu > 0`) keeps device online.
        write_json_atomic(
            &tmp.join("zora-traffic-live.json"),
            &json!({ "ts": t0 + 30, "dt": 2, "bps": { ip: { "du": 0, "dd": 0, "pu": 80, "pd": 0 } } }),
            0o644,
        )
        .unwrap();
        disp.reset_traffic_ram_state();
        disp.sched_sample_presence_at(t0 + 30, false);
        let d2 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d2["devs"][mac]["online"], json!(true));
        assert_eq!(d2["devs"][mac]["last_seen"], json!(t0 + 30));

        // t0 + 45: empty live.bps, direct uplink growth in cur_hb_dev (`arr[0]`) keeps device online.
        write_json_atomic(
            &tmp.join("zora-traffic-live.json"),
            &json!({ "ts": t0 + 45, "dt": 2, "bps": {} }),
            0o644,
        )
        .unwrap();
        disp.reset_traffic_ram_state();
        let hk45 = format_local_hour((t0 + 45) as i64);
        write_json_atomic(
            &tmp.join("zora-traffic-hist.json"),
            &json!({ "hours": { hk45: { "dev": { ip: [1500, 0, 1000, 0] } } } }),
            0o644,
        )
        .unwrap();
        disp.sched_sample_presence_at(t0 + 45, false);
        let d3 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d3["devs"][mac]["online"], json!(true));
        assert_eq!(d3["devs"][mac]["last_seen"], json!(t0 + 45));

        // t0 + 60: empty live.bps, proxy uplink growth in cur_hb_dev (`arr[2]`) keeps device online.
        let hk60 = format_local_hour((t0 + 60) as i64);
        write_json_atomic(
            &tmp.join("zora-traffic-hist.json"),
            &json!({ "hours": { hk60: { "dev": { ip: [1500, 0, 1800, 0] } } } }),
            0o644,
        )
        .unwrap();
        disp.sched_sample_presence_at(t0 + 60, false);
        let d4 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d4["devs"][mac]["online"], json!(true));
        assert_eq!(d4["devs"][mac]["last_seen"], json!(t0 + 60));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_presence_tunnel_downlink_retransmit_goes_offline_while_tc_or_uplink_stays_online()
    {
        let (base, disp) = make_presence_disp("wg-dl-vs-up").await;
        let tmp = base.join("tmp");
        let wg_ip = "10.66.0.4";
        let wg_key = "ing_wg_10_66_0_4";
        let t0 = now_unix_secs();
        let hkey0 = format_local_hour(t0 as i64);

        write_text_atomic(&tmp.join("dhcp.leases"), "", 0o644).unwrap();
        write_arp_table(&tmp.join("arp"), &[]);
        write_json_atomic(
            &tmp.join("zora-traffic-hist.json"),
            &json!({
                "hours": { hkey0.clone(): { "dev": { wg_ip: [2000, 4000, 500, 1000] } } }
            }),
            0o644,
        )
        .unwrap();

        // t0: WG peer online via UAPI handshake (`tc.online == true`).
        set_tunnel_snap(&disp, true);
        disp.sched_sample_presence_at(t0, false);
        let d0 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d0["devs"][wg_key]["online"], json!(true));
        assert_eq!(d0["devs"][wg_key]["last_hb_up_bytes"], json!(2500));

        // t0 + 15: WG handshake still alive (`tc.online == true`), zero traffic -> stays online.
        disp.sched_sample_presence_at(t0 + 15, false);
        let d1 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d1["devs"][wg_key]["online"], json!(true));
        assert_eq!(d1["devs"][wg_key]["last_seen"], json!(t0 + 15));

        // Now WG handshake expires (`tc.online == false`), only pure downlink retransmits arrive.
        set_tunnel_snap(&disp, false);
        let set_wg_dl = |ts: u64, dd_hist: u64, pd_hist: u64| {
            let hk = format_local_hour(ts as i64);
            let mut hours = serde_json::Map::new();
            hours.insert(
                hkey0.clone(),
                json!({ "dev": { wg_ip: [2000, dd_hist, 500, pd_hist] } }),
            );
            if hk != hkey0 {
                hours.insert(hk, json!({ "dev": { wg_ip: [0, dd_hist, 0, pd_hist] } }));
            }
            write_json_atomic(
                &tmp.join("zora-traffic-hist.json"),
                &json!({ "hours": hours }),
                0o644,
            )
            .unwrap();
            write_json_atomic(
                &tmp.join("zora-traffic-live.json"),
                &json!({
                    "ts": ts,
                    "dt": 2,
                    "bps": { wg_ip: { "du": 0, "dd": 900, "pu": 0, "pd": 549 } }
                }),
                0o644,
            )
            .unwrap();
            disp.reset_traffic_ram_state();
        };

        // t0 + 45 (age 30s == TUNNEL_OFFLINE_GRACE_SEC): miss 1, last_seen stays t0 + 15.
        set_wg_dl(t0 + 45, 9000, 3000);
        disp.sched_sample_presence_at(t0 + 45, false);
        let d2 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d2["devs"][wg_key]["online"], json!(true));
        assert_eq!(d2["devs"][wg_key]["last_seen"], json!(t0 + 15));
        assert_eq!(d2["devs"][wg_key]["miss_count"], json!(1));

        // t0 + 60 (age 45s >= 30s): miss 2 -> transitions offline!
        set_wg_dl(t0 + 60, 15000, 6000);
        disp.sched_sample_presence_at(t0 + 60, false);
        let d3 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d3["devs"][wg_key]["online"], json!(false));

        // t0 + 75: client uplink (`du > 0`) brings WG peer back online even with `tc.online == false`.
        write_json_atomic(
            &tmp.join("zora-traffic-live.json"),
            &json!({
                "ts": t0 + 75,
                "dt": 2,
                "bps": { wg_ip: { "du": 250, "dd": 0, "pu": 0, "pd": 0 } }
            }),
            0o644,
        )
        .unwrap();
        disp.reset_traffic_ram_state();
        disp.sched_sample_presence_at(t0 + 75, false);
        let d4 = read_json_object_fresh(&tmp.join("zora-presence.json"));
        assert_eq!(d4["devs"][wg_key]["online"], json!(true));
        assert_eq!(d4["devs"][wg_key]["last_seen"], json!(t0 + 75));

        let _ = std::fs::remove_dir_all(&base);
    }
}
