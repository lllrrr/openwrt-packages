//! Transition-only LAN device presence sampler (`15s` cadence, `900s` checkpoint)
//! and bounded L2 reachability prober.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
#[cfg(not(test))]
use std::path::Path;
#[cfg(not(test))]
use std::process::Stdio;
#[cfg(not(test))]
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

    for key in ["ip", "name", "vendor", "ingress", "ingress_tag", "device_id"] {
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

    /// Async presence sampler used by the 15s background scheduler:
    /// 1. Discovers L2 probe candidates without holding `state_file_lock`.
    /// 2. Runs blocking `arping`/`ping` probes off Tokio worker threads via `spawn_blocking`.
    /// 3. Re-reads fresh `zora-presence.json` under `state_file_lock`, merges probe verdicts,
    ///    and writes atomically (zero lost `rename`/`deviceforget`, zero 2s lock stall).
    pub(super) async fn sched_sample_presence(&self, force_checkpoint: bool) {
        let now = now_unix_secs();
        let mono_now = self.mono_secs();
        let Some((probe_candidates, cand_seen)) =
            self.collect_l2_probe_candidates(now, mono_now, force_checkpoint)
        else {
            return;
        };

        let l2_alive = if !probe_candidates.is_empty() {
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
        };

        let tmp_path = self.tmp_path("zora-presence.json");
        let lock = state_file_lock(&tmp_path);
        let _guard = lock.lock().await;
        let apply_now = now_unix_secs();
        let apply_mono = self.mono_secs();
        self.apply_presence_sample(apply_now, apply_mono, force_checkpoint, &l2_alive, &cand_seen);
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
        let tmp_path = self.tmp_path("zora-presence.json");
        let lock = state_file_lock(&tmp_path);
        let _guard = lock_state_file_sync(&lock);
        self.apply_presence_sample(now, mono_now, force_checkpoint, &l2_alive, &cand_seen);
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
            let live_bps = if live_fresh {
                live.bps
                    .get(ip)
                    .and_then(|m| m.0.as_ref())
                    .map(|b| {
                        b.du.saturating_add(b.dd)
                            .saturating_add(b.pu)
                            .saturating_add(b.pd)
                    })
                    .unwrap_or(0)
            } else {
                0
            };
            let h_bytes: u64 = cur_hb_dev
                .and_then(|m| m.get(ip))
                .map(|arr| {
                    arr[0]
                        .saturating_add(arr[1])
                        .saturating_add(arr[2])
                        .saturating_add(arr[3])
                })
                .unwrap_or(0);
            let same_hb_key = entry.get("last_hb_key").and_then(|v| v.as_str())
                == Some(cur_hkey.as_str());
            let prev_hb_bytes = val_u64(entry.get("last_hb_bytes"));
            let h_delta = if same_hb_key {
                h_bytes.saturating_sub(prev_hb_bytes)
            } else {
                h_bytes
            };
            let raw_online = dv.map(|x| x.online).unwrap_or(false);
            let raw_neigh_stale = dv.map(|x| x.neigh_stale).unwrap_or(false);
            let seen_now =
                raw_online || (is_cold_init && raw_neigh_stale) || live_bps > 0 || h_delta > 0;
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
    ) {
        if self.cfg.read_only {
            return;
        }
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "presence") {
            return;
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
            return;
        }

        // Pure kernel neighbor liveness (no presence overlay) to break circular self-latch.
        let raw_devs = self.collect_devices_raw();
        let alias_map = self.load_alias_map();
        let names = self.load_normalized_names();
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
                let sum = m
                    .0
                    .as_ref()
                    .map(|b| {
                        b.du.saturating_add(b.dd)
                            .saturating_add(b.pu)
                            .saturating_add(b.pd)
                    })
                    .unwrap_or(0);
                if sum > 0 {
                    synth_tunnel_ip(ip);
                }
            }
        }
        if let Some(hb_dev) = cur_hb_dev {
            for (ip, arr) in hb_dev {
                let sum = arr[0]
                    .saturating_add(arr[1])
                    .saturating_add(arr[2])
                    .saturating_add(arr[3]);
                if sum > 0 {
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

            let live_bps_for_ip = if live_fresh && !ip.is_empty() {
                live.bps
                    .get(&ip)
                    .and_then(|m| m.0.as_ref())
                    .map(|b| {
                        b.du.saturating_add(b.dd)
                            .saturating_add(b.pu)
                            .saturating_add(b.pd)
                    })
                    .unwrap_or(0)
            } else {
                0
            };

            let (eff_bps, eff_h_delta) = if owns_ip && !ip.is_empty() {
                let h_bytes: u64 = cur_hb_dev
                    .and_then(|m| m.get(&ip))
                    .map(|arr| {
                        arr[0]
                            .saturating_add(arr[1])
                            .saturating_add(arr[2])
                            .saturating_add(arr[3])
                    })
                    .unwrap_or(0);
                let same_hb_key = entry
                    .get("last_hb_key")
                    .and_then(|v| v.as_str())
                    == Some(cur_hkey.as_str());
                let prev_hb_bytes = val_u64(entry.get("last_hb_bytes"));
                let h_delta = if same_hb_key {
                    h_bytes.saturating_sub(prev_hb_bytes)
                } else {
                    h_bytes
                };
                if h_bytes > 0 || !same_hb_key {
                    entry.insert("last_hb_key".to_string(), json!(cur_hkey));
                    entry.insert("last_hb_bytes".to_string(), json!(h_bytes));
                }
                (live_bps_for_ip, h_delta)
            } else {
                (0, 0)
            };

            let seen_now = if is_tunnel {
                tc.map(|x| x.online).unwrap_or(false) || eff_bps > 0 || eff_h_delta > 0
            } else {
                let raw_online = dv.map(|x| x.online).unwrap_or(false);
                let raw_neigh_stale = dv.map(|x| x.neigh_stale).unwrap_or(false);
                raw_online || (is_cold_init && raw_neigh_stale) || eff_bps > 0 || eff_h_delta > 0
            };
            let active_traffic = eff_bps.saturating_mul(live_dt) > 1024
                || eff_bps > 1024
                || eff_h_delta > 1024;
            let was_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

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
        for ev in evals {
            let PresenceEval {
                key,
                is_tunnel,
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
                if !was_online {
                    let off_ts = val_u64(entry.get("offline_since"));
                    let off_dur = safe_wall_duration(now, off_ts);
                    entry.insert("online".to_string(), json!(true));
                    entry.insert("online_since".to_string(), json!(now));
                    entry.insert("offline_since".to_string(), json!(0));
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

        let _ = std::fs::remove_dir_all(&base);
    }
}
