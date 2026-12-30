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
use crate::write_util::{read_json_object_fresh, write_json_atomic};

use super::{is_valid_ipv4_str, FLASH_CHECKPOINT_SEC, PRESENCE_MAX_EVENTS};

const PRESENCE_SLOT_SEC: u64 = 900;
const PRESENCE_PRUNE_SLOT_AGE: u64 = 900 * 100;
const PRESENCE_OFFLINE_GRACE_SEC: u64 = 90;
const PRESENCE_OFFLINE_MISS_LIMIT: u64 = 2;
const PRESENCE_MAX_L2_PROBES: usize = 12;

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

    for key in ["ip", "name", "vendor"] {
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


struct PresenceEval {
    mac: String,
    ip: String,
    name: String,
    vendor: String,
    has_dv: bool,
    owns_ip: bool,
    seen_now: bool,
    active_traffic: bool,
    was_online: bool,
    entry: Map<String, Value>,
}


impl ZoraDispatcher {
    // =========================================================================
    // 3b. Transition-only presence sampler (15s cadence, 900s flash checkpoint)
    // =========================================================================
    #[cfg(test)]
    fn probe_l2_batch(&self, _ips: &[String]) -> HashSet<String> {
        HashSet::new()
    }

    #[cfg(not(test))]
    fn probe_l2_batch(&self, ips: &[String]) -> HashSet<String> {
        use std::process::Command as StdCommand;
        use std::sync::mpsc;

        if ips.is_empty() || self.cfg.arp_path != Path::new("/proc/net/arp") {
            return HashSet::new();
        }
        let lan = self.read_lan_info();
        let iface = if !lan.primary_dev.is_empty()
            && lan
                .primary_dev
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        {
            lan.primary_dev
        } else {
            "br-lan".to_string()
        };

        let deadline = Instant::now() + Duration::from_secs(2);
        let (tx, rx) = mpsc::channel::<(String, bool)>();
        let mut launched = 0usize;

        for ip in ips.iter().take(PRESENCE_MAX_L2_PROBES) {
            if !is_valid_ipv4_str(ip) {
                continue;
            }
            let tx_c = tx.clone();
            let ip_c = ip.clone();
            let iface_c = iface.clone();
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

    pub(super) fn sched_sample_presence(&self, force_checkpoint: bool) {
        self.sched_sample_presence_with_mono(now_unix_secs(), self.mono_secs(), force_checkpoint);
    }

    #[cfg(test)]
    pub(crate) fn sched_sample_presence_at(&self, now: u64, force_checkpoint: bool) {
        self.sched_sample_presence_with_mono(now, now, force_checkpoint);
    }

    pub(crate) fn sched_sample_presence_with_mono(
        &self,
        now: u64,
        mono_now: u64,
        force_checkpoint: bool,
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

        // Resolve aliases.json on existing devs_map keys first so `live_ip_owner` can
        // tie-break momentary ARP expiries by `prev_last_seen` in presence.
        let mut changed = false;
        let mut all_macs: HashSet<String> = HashSet::new();
        let raw_devs_map = doc
            .remove("devs")
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        let mut raw_entries: Vec<(String, String, Map<String, Value>)> =
            Vec::with_capacity(raw_devs_map.len());
        for (raw_k, v) in raw_devs_map {
            let Some(obj) = v.as_object().cloned() else {
                continue;
            };
            let Some(nm) = normalize_mac(&raw_k) else {
                continue;
            };
            let canon = resolve_alias_mac(&alias_map, &nm);
            raw_entries.push((raw_k, canon, obj));
        }
        raw_entries.sort_by(|a, b| {
            let a_is_canon = a.0 == a.1;
            let b_is_canon = b.0 == b.1;
            b_is_canon.cmp(&a_is_canon).then_with(|| a.0.cmp(&b.0))
        });
        let mut devs_map: Map<String, Value> = Map::new();
        for (raw_k, canon, mut obj) in raw_entries {
            if raw_k != canon {
                changed = true;
            }
            obj.insert("mac".to_string(), json!(canon));
            if let Some(existing_obj) = devs_map.get_mut(&canon).and_then(|v| v.as_object_mut()) {
                merge_presence_dev_entry(existing_obj, &obj);
                changed = true;
            } else {
                devs_map.insert(canon.clone(), Value::Object(obj));
            }
            all_macs.insert(canon);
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
                all_macs.insert(canon.clone());
                dev_by_mac.insert(canon, d);
            }
        }
        let live_ip_owner: HashMap<String, String> = live_ip_best
            .into_iter()
            .map(|(ip, (_, mac))| (ip, mac))
            .collect();

        let mut events: Vec<Value> = doc
            .remove("events")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();

        let pol = read_storage_policy(&self.cfg.state_dir);
        let prune_dev_age = pol.presence_days.saturating_mul(86400);
        let cur_slot_key = ((now / PRESENCE_SLOT_SEC) * PRESENCE_SLOT_SEC).to_string();
        let slot_cutoff = now.saturating_sub(PRESENCE_PRUNE_SLOT_AGE);

        let mut mac_list: Vec<String> = all_macs.into_iter().collect();
        mac_list.sort();

        // Pass 1: evaluate liveness, enforce IP-owner guard, and collect bounded L2 probe candidates.
        let mut evals: Vec<PresenceEval> = Vec::with_capacity(mac_list.len());
        let mut probe_candidates: Vec<String> = Vec::new();
        let mut cand_seen: HashSet<String> = HashSet::new();

        for mac in mac_list {
            let dv = dev_by_mac.get(&mac);
            let mut entry = devs_map
                .remove(&mac)
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_else(|| {
                    changed = true;
                    let mut m = Map::new();
                    m.insert("mac".to_string(), json!(mac));
                    m.insert("ip".to_string(), json!(""));
                    m.insert("name".to_string(), json!(""));
                    m.insert("vendor".to_string(), json!(""));
                    m.insert("online".to_string(), json!(false));
                    m.insert("online_since".to_string(), json!(0));
                    m.insert("offline_since".to_string(), json!(0));
                    m.insert("last_seen".to_string(), json!(0));
                    m.insert("miss_count".to_string(), json!(0));
                    m.insert(
                        "first_seen".to_string(),
                        json!(dv.map(|x| x.first_seen).filter(|&t| t > 0).unwrap_or(now)),
                    );
                    m.insert("slots".to_string(), json!({}));
                    m
                });

            let old_ip = entry.get("ip").and_then(|v| v.as_str()).unwrap_or("");
            let ip = dv
                .map(|x| x.ip.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(old_ip)
                .to_string();
            let old_name = entry.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let name = names
                .get(&mac)
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| dv.map(|x| x.host.as_str()).filter(|s| !s.is_empty()))
                .unwrap_or(old_name)
                .to_string();
            let old_vendor = entry.get("vendor").and_then(|v| v.as_str()).unwrap_or("");
            let vendor = dv
                .map(|x| x.vendor.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(old_vendor)
                .to_string();

            if ip != old_ip || name != old_name || vendor != old_vendor {
                changed = true;
            }
            entry.insert("mac".to_string(), json!(mac));
            entry.insert("ip".to_string(), json!(ip));
            entry.insert("name".to_string(), json!(name));
            entry.insert("vendor".to_string(), json!(vendor));

            let owns_ip = if ip.is_empty() {
                true
            } else {
                live_ip_owner
                    .get(&ip)
                    .map(|owner| owner == &mac)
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

            let raw_online = dv.map(|x| x.online).unwrap_or(false);
            let raw_neigh_stale = dv.map(|x| x.neigh_stale).unwrap_or(false);
            let seen_now = raw_online
                || (is_cold_init && raw_neigh_stale)
                || eff_bps > 0
                || eff_h_delta > 0;
            let active_traffic = eff_bps.saturating_mul(live_dt) > 1024
                || eff_bps > 1024
                || eff_h_delta > 1024;
            let was_online = entry
                .get("online")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let seen_mono_age = {
                let mut map = self
                    .presence_seen_mono
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if seen_now {
                    map.insert(mac.clone(), mono_now.max(1));
                    0
                } else if let Some(&prev_m) = map.get(&mac) {
                    mono_now.saturating_sub(prev_m)
                } else {
                    // First observation after restart without an in-RAM monotonic anchor:
                    // fall back to wall-clock age only if both clocks look consistent.
                    let ls = val_u64(entry.get("last_seen"));
                    if ls > 0 && now >= ls {
                        now - ls
                    } else {
                        map.insert(mac.clone(), mono_now.max(1));
                        0
                    }
                }
            };

            if !seen_now
                && was_online
                && owns_ip
                && seen_mono_age >= PRESENCE_OFFLINE_GRACE_SEC
                && is_valid_ipv4_str(&ip)
                && !cand_seen.contains(&ip)
                && probe_candidates.len() < PRESENCE_MAX_L2_PROBES
            {
                cand_seen.insert(ip.clone());
                probe_candidates.push(ip.clone());
            }

            evals.push(PresenceEval {
                mac,
                ip,
                name,
                vendor,
                has_dv: dv.is_some(),
                owns_ip,
                seen_now,
                active_traffic,
                was_online,
                entry,
            });
        }

        let l2_alive = if !probe_candidates.is_empty() {
            self.probe_l2_batch(&probe_candidates)
        } else {
            HashSet::new()
        };

        // Pass 2: apply state transitions using live + L2 probe verdicts.
        for ev in evals {
            let PresenceEval {
                mac,
                ip,
                name,
                vendor,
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

            if !ip.is_empty() && !owns_ip {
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
                    let mut off_dur = if off_ts > 0 && now > off_ts {
                        now - off_ts
                    } else {
                        0
                    };
                    if mono_now > 0 && off_dur > mono_now {
                        off_dur = mono_now;
                    }
                    entry.insert("online".to_string(), json!(true));
                    entry.insert("online_since".to_string(), json!(now));
                    entry.insert("offline_since".to_string(), json!(0));
                    changed = true;
                    if !is_cold_init {
                        events.insert(
                            0,
                            json!({
                                "ts": now,
                                "kind": "online",
                                "mac": mac,
                                "ip": ip,
                                "name": name,
                                "vendor": vendor,
                                "duration_s": off_dur,
                                "inferred": false,
                            }),
                        );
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
                    if let Some(&prev_m) = map.get(&mac) {
                        mono_now.saturating_sub(prev_m)
                    } else {
                        now.saturating_sub(ls)
                    }
                };
                if offline_age >= PRESENCE_OFFLINE_GRACE_SEC {
                    let can_probe = owns_ip && is_valid_ipv4_str(&ip);
                    if can_probe && l2_alive.contains(&ip) {
                        self.presence_seen_mono
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(mac.clone(), mono_now.max(1));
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
                            let mut dur = if os_ts > 0 && ev_ts > os_ts {
                                ev_ts - os_ts
                            } else {
                                0
                            };
                            if mono_now > 0 && dur > mono_now {
                                dur = mono_now;
                            }
                            entry.insert("online".to_string(), json!(false));
                            entry.insert("online_since".to_string(), json!(0));
                            entry.insert("offline_since".to_string(), json!(ev_ts));
                            entry.insert("miss_count".to_string(), json!(0));
                            changed = true;
                            events.insert(
                                0,
                                json!({
                                    "ts": ev_ts,
                                    "kind": "offline",
                                    "mac": mac,
                                    "ip": ip,
                                    "name": name,
                                    "vendor": vendor,
                                    "duration_s": dur,
                                    "inferred": false,
                                }),
                            );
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
            devs_map.insert(mac, Value::Object(entry));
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
