//! Device discovery, presence timeline (`devicetimeline`), alias merging,
//! and LAN inventory (`list`) RPC handlers.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::net::Ipv6Addr;
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};
use tracing::debug;

use crate::netlink;
use crate::params::param_bool;
use crate::state::{
    collect_lan_devs, detect_wan_dev, detect_wan_devs, format_local_hour, is_excluded_lan_dev,
    list_sys_net_dev_states, normalize_mac, now_unix_secs, read_arp_entries,
    read_dhcp_leases, read_ifindex_name_map, read_json_typed, read_string_bounded, read_uci_option,
    read_uci_static_hosts,
};
use crate::tunnel_ingress::{
    ingress_tag_for, is_tunnel_presence_key, normalize_presence_key, parse_tunnel_presence_key,
    tunnel_presence_key,
};

use super::helpers::{
    first_non_empty, ifindex_to_name, ipv4_network_cidr, resolve_alias_mac, val_u64, DeviceRow,
    LanInfo, PresenceDevFull, PresenceEventSlim, PresenceFullSlim, PresenceLiteSlim,
    TrafficHistHoursSlim,
};
use super::ZoraDispatcher;

impl ZoraDispatcher {
    // =========================================================================
    // 9. devicetimeline (strictly read-only, never calls sample())
    // =========================================================================
    pub(super) fn rpc_devicetimeline(&self) -> Value {
        const SLOT_SEC: u64 = 900;
        const NUM_SLOTS: usize = 96;

        let now = now_unix_secs();
        let doc = self.load_presence_full().unwrap_or_default();
        let names = self.load_normalized_names();
        let devs_list = self.collect_devices_readonly();
        let mut dev_by_mac: HashMap<String, &DeviceRow> = HashMap::new();
        for dv in &devs_list {
            dev_by_mac.insert(dv.mac.clone(), dv);
        }

        let live = self.current_live_traffic();
        let live_fresh = self.is_live_traffic_fresh_at(now, self.mono_ms(), 120);
        let live_bps = if live_fresh { Some(&live.bps) } else { None };
        let live_conns = if live_fresh { Some(&live.conns) } else { None };

        let hist: Option<TrafficHistHoursSlim> =
            read_json_typed::<TrafficHistHoursSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some())
                .or_else(|| {
                    if self.sqlite_only_history() {
                        None
                    } else {
                        read_json_typed(&self.state_path("traffic_history.json"))
                    }
                });
        let mut bytes_by_ip: HashMap<String, u64> = HashMap::new();
        let mut candidate_hours: HashSet<String> = HashSet::new();
        let mut seen_h = HashSet::new();
        for h in 0..=24 {
            let hkey = format_local_hour(now as i64 - h * 3600);
            if seen_h.insert(hkey.clone()) {
                candidate_hours.insert(hkey.clone());
            }
        }
        let mut json_hour_keys: HashSet<String> = HashSet::new();
        if let Some(hours) = hist.as_ref().and_then(|h| h.hours.as_ref()) {
            for hkey in &candidate_hours {
                if let Some(hb) = hours.get(hkey).and_then(|m| m.0.as_ref()) {
                    json_hour_keys.insert(hkey.clone());
                    for (ip, arr) in &hb.dev {
                        let s: u64 = arr.iter().copied().sum();
                        *bytes_by_ip.entry(ip.clone()).or_insert(0) += s;
                    }
                }
            }
        }
        let min_hour = format_local_hour(now as i64 - 24 * 3600);
        let db_arc = Arc::clone(&self.history_db);
        let (db_hours, db_events) = crate::history_db::run_blocking_db(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                (
                    db.load_traffic_hours_since(&min_hour),
                    db.load_presence_events(None, 300),
                )
            } else {
                (Vec::new(), Vec::new())
            }
        });
        for row in db_hours {
            if !candidate_hours.contains(&row.key) || json_hour_keys.contains(&row.key) {
                continue;
            }
            for (ip, arr) in &row.dev {
                let s: u64 = arr.iter().copied().sum();
                *bytes_by_ip.entry(ip.clone()).or_insert(0) += s;
            }
        }

        let tunnel_snap = self.tunnel_ingress_snapshot();

        let mut merged_events: Vec<PresenceEventSlim> = doc.events.clone();
        {
            let mut seen_ev: HashMap<String, usize> = merged_events
                .iter()
                .enumerate()
                .map(|(idx, ev)| {
                    (
                        format!(
                            "{}|{}|{}|{}|{}|{}|{}|{}",
                            ev.ts,
                            ev.kind.as_deref().unwrap_or(""),
                            ev.mac,
                            ev.ip,
                            ev.name,
                            ev.vendor,
                            ev.duration_s,
                            ev.inferred
                        ),
                        idx,
                    )
                })
                .collect();
            for ev in db_events {
                let key = format!(
                    "{}|{}|{}|{}|{}|{}|{}|{}",
                    ev.ts,
                    ev.kind,
                    ev.mac,
                    ev.ip,
                    ev.name,
                    ev.vendor,
                    ev.duration_s,
                    ev.inferred
                );
                if let Some(&idx) = seen_ev.get(&key) {
                    if merged_events[idx].ingress.is_empty() && !ev.ingress.is_empty() {
                        merged_events[idx].ingress = ev.ingress;
                    }
                    if merged_events[idx].ingress_tag.is_empty() && !ev.ingress_tag.is_empty() {
                        merged_events[idx].ingress_tag = ev.ingress_tag;
                    }
                    if merged_events[idx].band.is_empty() && !ev.band.is_empty() {
                        merged_events[idx].band = ev.band;
                    }
                } else {
                    let idx = merged_events.len();
                    seen_ev.insert(key, idx);
                    merged_events.push(PresenceEventSlim {
                        ts: ev.ts,
                        kind: Some(ev.kind),
                        mac: ev.mac,
                        ip: ev.ip,
                        name: ev.name,
                        vendor: ev.vendor,
                        ingress: ev.ingress,
                        ingress_tag: ev.ingress_tag,
                        device_id: String::new(),
                        band: ev.band,
                        duration_s: ev.duration_s,
                        inferred: ev.inferred,
                    });
                }
            }
        }
        merged_events.sort_by_key(|e| Reverse(e.ts));
        merged_events.truncate(300);

        let ev_cutoff = now.saturating_sub(86400);
        let devs_obj = doc.devs.as_ref();

        // Build authoritative LAN IP ownership maps so recreated container/VM ghost MACs
        // are suppressed from rows & Activity events and never steal live IP traffic/conns.
        // Tunnel peers (`ing_*`) are excluded from LAN ghost suppression and indexed by IP
        // separately for legacy event ingress inference.
        type ActiveIpOwnerRank = (u64, Reverse<String>);
        type AllIpOwnerRank = (bool, u64, Reverse<String>);
        let mut active_best: HashMap<String, (ActiveIpOwnerRank, String)> = HashMap::new();
        let mut all_best: HashMap<String, (AllIpOwnerRank, String)> = HashMap::new();
        let mut online_macs: HashSet<String> = HashSet::new();
        let mut resolved_ip_by_mac: HashMap<String, String> = HashMap::new();
        let mut tunnel_dev_by_ip: HashMap<String, (String, &PresenceDevFull)> = HashMap::new();
        let forgotten = self.load_forgotten_macs();
        if let Some(dmap) = devs_obj {
            for (raw_key, d_maybe) in dmap {
                let Some(nk) = normalize_presence_key(raw_key) else {
                    continue;
                };
                if !is_tunnel_presence_key(&nk)
                    && forgotten.contains(&nk)
                    && !dev_by_mac.contains_key(&nk)
                {
                    continue;
                }
                let Some(d) = d_maybe.0.as_ref() else {
                    continue;
                };
                if is_tunnel_presence_key(&nk) {
                    let parsed = parse_tunnel_presence_key(&nk);
                    let tip = first_non_empty(&[
                        Some(d.ip.as_str()),
                        parsed.as_ref().map(|x| x.2.as_str()),
                    ]);
                    if !tip.is_empty() {
                        tunnel_dev_by_ip.entry(tip).or_insert((nk, d));
                    }
                    continue;
                }
                if d.online {
                    online_macs.insert(nk.clone());
                }
                let dv = dev_by_mac.get(&nk).copied();
                let ip = first_non_empty(&[dv.map(|x| x.ip.as_str()), Some(d.ip.as_str())]);
                if ip.is_empty() {
                    continue;
                }
                let ts_rank = d.last_seen.max(d.online_since).max(d.first_seen);
                if d.online {
                    let rank = (ts_rank, Reverse(nk.clone()));
                    if active_best
                        .get(&ip)
                        .is_none_or(|(cur_rank, _)| rank > *cur_rank)
                    {
                        active_best.insert(ip.clone(), (rank, nk.clone()));
                    }
                }
                let all_rank = (d.online, ts_rank, Reverse(nk.clone()));
                if all_best
                    .get(&ip)
                    .is_none_or(|(cur_rank, _)| all_rank > *cur_rank)
                {
                    all_best.insert(ip.clone(), (all_rank, nk.clone()));
                }
                resolved_ip_by_mac.insert(nk, ip);
            }
        }
        let active_ip_owner: HashMap<String, String> = active_best
            .into_iter()
            .map(|(ip, (_, mac))| (ip, mac))
            .collect();
        let ip_owner: HashMap<String, String> = all_best
            .into_iter()
            .map(|(ip, (_, mac))| (ip, mac))
            .collect();
        let mut suppressed_ghost_macs: HashSet<String> = HashSet::new();
        for (nm, ip) in &resolved_ip_by_mac {
            if !online_macs.contains(nm)
                && active_ip_owner
                    .get(ip)
                    .is_some_and(|owner| owner != nm)
            {
                suppressed_ghost_macs.insert(nm.clone());
            }
        }

        let mut events_out: Vec<Value> = Vec::new();
        let mut ev_count_by_key: HashMap<String, usize> = HashMap::new();
        let mut events_24h: usize = 0;
        for ev in &merged_events {
            if let Some(emac) = normalize_mac(&ev.mac) {
                if suppressed_ghost_macs.contains(&emac) {
                    continue;
                }
                let dv = dev_by_mac.get(&emac).copied();
                let dev_d = devs_obj
                    .and_then(|m| m.get(&emac))
                    .and_then(|m| m.0.as_ref());
                let ip = first_non_empty(&[
                    Some(ev.ip.as_str()),
                    dv.map(|x| x.ip.as_str()),
                    dev_d.map(|x| x.ip.as_str()),
                ]);
                let name = first_non_empty(&[
                    names.get(&emac).map(|s| s.as_str()),
                    dv.map(|x| x.host.as_str()),
                    dev_d.map(|x| x.name.as_str()),
                    Some(ev.name.as_str()),
                ]);
                let vendor = first_non_empty(&[
                    dv.map(|x| x.vendor.as_str()),
                    dev_d.map(|x| x.vendor.as_str()),
                    Some(ev.vendor.as_str()),
                ]);
                events_out.push(json!({
                    "ts": ev.ts,
                    "kind": ev.kind.as_deref().unwrap_or("online"),
                    "mac": &emac,
                    "ip": ip,
                    "name": name,
                    "vendor": vendor,
                    "ingress": "",
                    "ingress_tag": "",
                    "device_id": "",
                    "band": &ev.band,
                    "duration_s": ev.duration_s,
                    "inferred": ev.inferred,
                }));
                if ev.ts >= ev_cutoff {
                    events_24h += 1;
                    *ev_count_by_key.entry(emac).or_insert(0) += 1;
                }
                continue;
            }

            // Tunnel peer event (`mac == ""` or `ing_*` key).
            let mut ev_key = if is_tunnel_presence_key(&ev.device_id) {
                ev.device_id.clone()
            } else if is_tunnel_presence_key(&ev.mac) {
                ev.mac.clone()
            } else if !ev.ingress.is_empty() && !ev.ip.is_empty() {
                tunnel_presence_key(&ev.ingress, &ev.ip)
            } else if let Some((k, _)) = tunnel_dev_by_ip.get(&ev.ip) {
                k.clone()
            } else if let Some(ing) = tunnel_snap.match_ip(&ev.ip) {
                tunnel_presence_key(ing.ingress, &ev.ip)
            } else {
                String::new()
            };
            let parsed_k = parse_tunnel_presence_key(&ev_key);
            let dev_d = if !ev_key.is_empty() {
                devs_obj
                    .and_then(|m| m.get(&ev_key))
                    .and_then(|m| m.0.as_ref())
            } else {
                None
            }
            .or_else(|| tunnel_dev_by_ip.get(&ev.ip).map(|(_, d)| *d));
            let ip = first_non_empty(&[
                Some(ev.ip.as_str()),
                dev_d.map(|x| x.ip.as_str()),
                parsed_k.as_ref().map(|x| x.2.as_str()),
            ]);
            let tmatch = tunnel_snap.match_ip(&ip);
            let ingress = first_non_empty(&[
                Some(ev.ingress.as_str()),
                dev_d.map(|x| x.ingress.as_str()),
                parsed_k.as_ref().map(|x| x.0),
                tmatch.as_ref().map(|m| m.ingress),
            ]);
            let ingress_tag = first_non_empty(&[
                Some(ev.ingress_tag.as_str()),
                dev_d.map(|x| x.ingress_tag.as_str()),
                Some(ingress_tag_for(&ingress)),
                tmatch.as_ref().map(|m| m.tag),
            ]);
            if ev_key.is_empty() && !ingress.is_empty() && !ip.is_empty() {
                ev_key = tunnel_presence_key(&ingress, &ip);
            }
            let name = first_non_empty(&[
                tunnel_snap.peers.get(&ip).map(|p| p.name.as_str()),
                dev_d.map(|x| x.name.as_str()),
                Some(ev.name.as_str()),
                Some(ip.as_str()),
            ]);
            events_out.push(json!({
                "ts": ev.ts,
                "kind": ev.kind.as_deref().unwrap_or("online"),
                "mac": "",
                "ip": ip,
                "name": name,
                "vendor": "",
                "ingress": ingress,
                "ingress_tag": ingress_tag,
                "device_id": &ev_key,
                "band": "",
                "duration_s": ev.duration_s,
                "inferred": ev.inferred,
            }));
            if ev.ts >= ev_cutoff {
                events_24h += 1;
                if !ev_key.is_empty() {
                    *ev_count_by_key.entry(ev_key).or_insert(0) += 1;
                }
            }
        }
        events_out.sort_by_key(|a| Reverse(val_u64(a.get("ts"))));

        let end_ts = (now / SLOT_SEC) * SLOT_SEC;
        let start_ts = end_ts.saturating_sub((NUM_SLOTS as u64 - 1) * SLOT_SEC);
        let mut any_slot_seen = [false; NUM_SLOTS];
        let mut devices_tmp: Vec<Value> = Vec::new();
        let (mut online_now, mut active_now) = (0usize, 0usize);

        if let Some(dmap) = devs_obj {
            for (raw_key, d_maybe) in dmap {
                let Some(nk) = normalize_presence_key(raw_key) else {
                    continue;
                };
                let Some(d) = d_maybe.0.as_ref() else {
                    continue;
                };
                let is_tunnel = is_tunnel_presence_key(&nk);
                let parsed_t = if is_tunnel {
                    parse_tunnel_presence_key(&nk)
                } else {
                    None
                };
                let dv = if is_tunnel {
                    None
                } else {
                    dev_by_mac.get(&nk).copied()
                };
                let ip = if is_tunnel {
                    first_non_empty(&[
                        Some(d.ip.as_str()),
                        parsed_t.as_ref().map(|x| x.2.as_str()),
                    ])
                } else {
                    first_non_empty(&[dv.map(|x| x.ip.as_str()), Some(d.ip.as_str())])
                };
                if !is_tunnel
                    && !d.online
                    && !ip.is_empty()
                    && active_ip_owner
                        .get(&ip)
                        .is_some_and(|owner| owner != &nk)
                {
                    continue;
                }
                let mut slots = Vec::with_capacity(NUM_SLOTS);
                let (mut online_slots, mut active_slots) = (0usize, 0usize);
                for (i, seen_flag) in any_slot_seen.iter_mut().enumerate() {
                    let st = start_ts + (i as u64) * SLOT_SEC;
                    let v = d
                        .slots
                        .get(&st.to_string())
                        .copied()
                        .filter(|&x| x == 1 || x == 2)
                        .unwrap_or(0);
                    slots.push(v);
                    if v >= 1 {
                        online_slots += 1;
                        *seen_flag = true;
                    }
                    if v == 2 {
                        active_slots += 1;
                    }
                }
                let owns_ip_for_stats = if is_tunnel || ip.is_empty() {
                    true
                } else {
                    ip_owner.get(&ip).is_none_or(|o| o == &nk)
                };
                let conns = if owns_ip_for_stats && !ip.is_empty() {
                    live_conns.and_then(|m| m.get(&ip)).copied().unwrap_or(0)
                } else {
                    0
                };
                let bp = if owns_ip_for_stats && !ip.is_empty() {
                    live_bps.and_then(|m| m.get(&ip)).and_then(|m| m.0.as_ref())
                } else {
                    None
                };
                let dn_bps = bp.map(|b| b.dd + b.pd).unwrap_or(0);
                let up_bps = bp.map(|b| b.du + b.pu).unwrap_or(0);
                let is_online = d.online || (owns_ip_for_stats && (dn_bps + up_bps > 0));
                let is_active = is_online
                    && (dn_bps + up_bps > 0
                        || conns > 0
                        || (!live_fresh && slots.last().copied().unwrap_or(0) == 2));
                if is_online {
                    online_now += 1;
                }
                if is_active {
                    active_now += 1;
                }
                let uptime_24h_pct = ((online_slots as f64 * 1000.0 / NUM_SLOTS as f64).round()) / 10.0;
                if is_tunnel {
                    let tpeer = tunnel_snap.peers.get(&ip);
                    let tmatch = if tpeer.is_none() {
                        tunnel_snap.match_ip(&ip)
                    } else {
                        None
                    };
                    let ingress = first_non_empty(&[
                        tpeer.map(|p| p.ingress),
                        Some(d.ingress.as_str()),
                        parsed_t.as_ref().map(|x| x.0),
                        tmatch.as_ref().map(|m| m.ingress),
                    ]);
                    let ingress_tag = first_non_empty(&[
                        tpeer.map(|p| p.tag),
                        Some(d.ingress_tag.as_str()),
                        Some(ingress_tag_for(&ingress)),
                        tmatch.as_ref().map(|m| m.tag),
                    ]);
                    let name = first_non_empty(&[
                        tpeer.map(|p| p.name.as_str()),
                        Some(d.name.as_str()),
                        Some(ip.as_str()),
                    ]);
                    devices_tmp.push(json!({
                        "mac": "",
                        "device_id": &nk,
                        "identity_mode": "ip",
                        "ingress": ingress,
                        "ingress_tag": ingress_tag,
                        "ip": &ip,
                        "name": name,
                        "vendor": "",
                        "online": is_online,
                        "active": is_active,
                        "blocked": false,
                        "always_online": false,
                        "online_since": d.online_since,
                        "offline_since": d.offline_since,
                        "last_seen": d.last_seen,
                        "first_seen": d.first_seen,
                        "online_slots": online_slots,
                        "active_slots": active_slots,
                        "uptime_24h_pct": uptime_24h_pct,
                        "bytes_24h": bytes_by_ip.get(&ip).copied().unwrap_or(0),
                        "conns": conns,
                        "dn_bps": dn_bps,
                        "up_bps": up_bps,
                        "slots": slots,
                    }));
                } else {
                    devices_tmp.push(json!({
                        "mac": &nk,
                        "ip": &ip,
                        "name": first_non_empty(&[
                            names.get(&nk).map(|s| s.as_str()),
                            dv.map(|x| x.host.as_str()),
                            Some(d.name.as_str()),
                        ]),
                        "vendor": first_non_empty(&[
                            dv.map(|x| x.vendor.as_str()),
                            Some(d.vendor.as_str()),
                        ]),
                        "ingress": "",
                        "ingress_tag": "",
                        "online": is_online,
                        "active": is_active,
                        "blocked": dv.map(|x| x.blocked).unwrap_or(false),
                        "always_online": false,
                        "online_since": d.online_since,
                        "offline_since": d.offline_since,
                        "last_seen": d.last_seen,
                        "first_seen": d.first_seen,
                        "online_slots": online_slots,
                        "active_slots": active_slots,
                        "uptime_24h_pct": uptime_24h_pct,
                        "bytes_24h": if owns_ip_for_stats {
                            bytes_by_ip.get(&ip).copied().unwrap_or(0)
                        } else {
                            0
                        },
                        "conns": conns,
                        "dn_bps": dn_bps,
                        "up_bps": up_bps,
                        "slots": slots,
                    }));
                }
            }
        }

        let mut steady_online = 0usize;
        for dev in &mut devices_tmp {
            let is_on = dev.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
            let mac = dev.get("mac").and_then(|v| v.as_str()).unwrap_or("");
            let dev_key = if !mac.is_empty() {
                mac
            } else {
                dev.get("device_id").and_then(|v| v.as_str()).unwrap_or("")
            };
            if is_on && ev_count_by_key.get(dev_key).copied().unwrap_or(0) == 0 {
                let mut obs_cnt = 0usize;
                let mut obs_ok = true;
                if let Some(slots) = dev.get("slots").and_then(|v| v.as_array()) {
                    for (i, seen) in any_slot_seen.iter().enumerate() {
                        if *seen {
                            obs_cnt += 1;
                            if slots.get(i).and_then(|v| v.as_u64()).unwrap_or(0) == 0 {
                                obs_ok = false;
                                break;
                            }
                        }
                    }
                }
                let on_since = val_u64(dev.get("online_since"));
                if (obs_cnt > 0 && obs_ok)
                    || (on_since > 0 && on_since <= now.saturating_sub(20 * 3600))
                {
                    if let Some(m) = dev.as_object_mut() {
                        m.insert("always_online".to_string(), json!(true));
                    }
                    steady_online += 1;
                }
            }
        }

        devices_tmp.sort_by(|a, b| {
            let ao = a.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
            let bo = b.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
            let aa = a.get("active").and_then(|v| v.as_bool()).unwrap_or(false);
            let ba = b.get("active").and_then(|v| v.as_bool()).unwrap_or(false);
            bo.cmp(&ao)
                .then_with(|| ba.cmp(&aa))
                .then_with(|| val_u64(b.get("online_slots")).cmp(&val_u64(a.get("online_slots"))))
                .then_with(|| val_u64(b.get("bytes_24h")).cmp(&val_u64(a.get("bytes_24h"))))
                .then_with(|| {
                    a.get("mac")
                        .and_then(|v| v.as_str())
                        .cmp(&b.get("mac").and_then(|v| v.as_str()))
                })
                .then_with(|| {
                    a.get("device_id")
                        .and_then(|v| v.as_str())
                        .cmp(&b.get("device_id").and_then(|v| v.as_str()))
                })
        });

        if let Ok(mut resolver) = self.device_resolver.lock() {
            let now_inst = std::time::Instant::now();
            for dev in &mut devices_tmp {
                let existing_did = dev.get("device_id").and_then(Value::as_str).unwrap_or("");
                if is_tunnel_presence_key(existing_did) {
                    continue;
                }
                let mac = dev.get("mac").and_then(Value::as_str).unwrap_or("");
                let ip = dev.get("ip").and_then(Value::as_str).unwrap_or("");
                if !mac.is_empty() && !ip.is_empty() {
                    let _ = crate::device_id_bridge::observe_device_ip(
                        &mut resolver,
                        mac,
                        ip,
                        now_inst,
                    );
                }
                let ident =
                    crate::device_id_bridge::resolve_identity_for_device(&resolver, mac, ip);
                if let Some(obj) = dev.as_object_mut() {
                    crate::device_id_bridge::insert_identity_fields(obj, &ident);
                }
            }
        }

        let total_devices = devices_tmp.len();
        json!({
            "success": true,
            "running": true,
            "ts": now,
            "slot_sec": SLOT_SEC,
            "slot_count": NUM_SLOTS,
            "start_ts": start_ts,
            "end_ts": end_ts,
            "summary": {
                "total_devices": total_devices,
                "online_now": online_now,
                "active_now": active_now,
                "offline_now": total_devices.saturating_sub(online_now),
                "steady_online": steady_online,
                "flapped_devices": ev_count_by_key.len(),
                "events_24h": events_24h,
                "events_total": events_out.len(),
            },
            "devices": devices_tmp,
            "events": events_out,
        })
    }

    // =========================================================================
    // 17. list (STRICTLY READ-ONLY: probe ignored/disabled in M1!)
    // =========================================================================
    pub(crate) fn rpc_list(&self, params: &Value) -> Value {
        let _probe_ignored_in_m1 = param_bool(params, "probe", false);
        let rows = self.collect_devices_readonly();
        let mut blocked_count = 0usize;
        let mut devices: Vec<Value> = rows
            .into_iter()
            .map(|d| {
                if d.blocked {
                    blocked_count += 1;
                }
                json!({
                    "mac": d.mac,
                    "ip": d.ip,
                    "ipv6": d.ipv6,
                    "host": d.host,
                    "name": d.name,
                    "online": d.online,
                    "blocked": d.blocked,
                    "vendor": d.vendor,
                    "device_type": d.device_type,
                    "icon": d.icon,
                    "first_seen": d.first_seen,
                    "first_assumed": d.first_assumed,
                    "is_new": d.is_new,
                    "aliases": d.aliases,
                    "drop_packets": 0,
                    "drop_bytes": 0,
                })
            })
            .collect();
        if let Ok(resolver) = self.device_resolver.lock() {
            for dev in &mut devices {
                let mac = dev.get("mac").and_then(Value::as_str).unwrap_or("");
                let ip = dev.get("ip").and_then(Value::as_str).unwrap_or("");
                let ident =
                    crate::device_id_bridge::resolve_identity_for_device(&resolver, mac, ip);
                if let Some(obj) = dev.as_object_mut() {
                    crate::device_id_bridge::insert_identity_fields(obj, &ident);
                }
            }
        }
        // Append configured WireGuard / tunnel ingress peers (mac: "", identity_mode: "ip")
        // without feeding empty MACs into the MAC-keyed DeviceResolver or devicetimeline.
        let mut seen_ips: HashSet<String> = devices
            .iter()
            .filter_map(|d| d.get("ip").and_then(Value::as_str).map(str::to_string))
            .filter(|s| !s.is_empty())
            .collect();
        for tdev in self.collect_tunnel_list_rows() {
            let tip = tdev.get("ip").and_then(Value::as_str).unwrap_or("");
            if !tip.is_empty() && seen_ips.insert(tip.to_string()) {
                devices.push(tdev);
            }
        }

        json!({
            "success": true,
            "running": true,
            "devices": devices,
            "blocked_count": blocked_count,
            "rule_file": self.cfg.rule_file.to_string_lossy(),
        })
    }

    // =========================================================================
    // Shared Read-Only Helpers & Module Builders
    // =========================================================================
    pub(crate) fn load_normalized_names(&self) -> HashMap<String, String> {
        let raw = self.cache.load_object_or_empty(&self.state_path("names.json"));
        let mut out = HashMap::new();
        if let Some(m) = raw.as_object() {
            for (k, v) in m {
                if let (Some(nm), Some(name)) = (normalize_mac(k), v.as_str()) {
                    if !name.is_empty() {
                        out.insert(nm, name.to_string());
                    }
                }
            }
        }
        out
    }

    fn presence_state_from_db(&self) -> Option<Value> {
        let db_arc = Arc::clone(&self.history_db);
        crate::history_db::run_blocking_db(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().and_then(|db| db.load_presence_state())
        })
    }

    pub(crate) fn load_presence_lite(&self) -> Option<PresenceLiteSlim> {
        let sqlite_only = self.sqlite_only_history();
        read_json_typed::<PresenceLiteSlim>(&self.tmp_path("zora-presence.json"))
            .filter(|v| v.devs.is_some())
            .or_else(|| {
                if sqlite_only {
                    self.presence_state_from_db()
                        .and_then(|v| serde_json::from_value::<PresenceLiteSlim>(v).ok())
                        .filter(|v| v.devs.is_some())
                } else {
                    read_json_typed::<PresenceLiteSlim>(&self.state_path("presence.json"))
                        .filter(|v| v.devs.is_some())
                }
            })
    }

    pub(crate) fn load_presence_full(&self) -> Option<PresenceFullSlim> {
        let sqlite_only = self.sqlite_only_history();
        read_json_typed::<PresenceFullSlim>(&self.tmp_path("zora-presence.json"))
            .filter(|v| v.devs.is_some())
            .or_else(|| {
                if sqlite_only {
                    self.presence_state_from_db()
                        .and_then(|v| serde_json::from_value::<PresenceFullSlim>(v).ok())
                        .filter(|v| v.devs.is_some())
                } else {
                    read_json_typed::<PresenceFullSlim>(&self.state_path("presence.json"))
                        .filter(|v| v.devs.is_some())
                }
            })
    }

    pub(crate) fn read_lan_info(&self) -> LanInfo {
        let net_uci_path = self.cfg.uci_dir.join("network");
        let uci_raw = read_string_bounded(&net_uci_path, 128 * 1024);
        let sys_devs = list_sys_net_dev_states();
        let wan_devs = detect_wan_devs(&detect_wan_dev(), &net_uci_path);

        if let Some(doc) = self.cache.load(&self.tmp_path("zora-lan.json")) {
            let primary_dev = doc
                .get("primary_dev")
                .or_else(|| doc.get("dev"))
                .and_then(|v| v.as_str())
                .unwrap_or("br-lan")
                .to_string();
            let primary_ip = doc
                .get("primary_ip")
                .or_else(|| doc.get("ip"))
                .and_then(|v| v.as_str())
                .unwrap_or("192.168.1.1")
                .to_string();
            let seed_devs = doc
                .get("devs")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| vec![primary_dev.clone()]);
            let devs = collect_lan_devs(
                &primary_dev,
                &seed_devs,
                uci_raw.as_deref(),
                &sys_devs,
                &wan_devs,
            );
            let subnets = doc
                .get("subnets")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|s| {
                            if let Some(str_v) = s.as_str() {
                                let trimmed = str_v.trim();
                                (!trimmed.is_empty()).then(|| trimmed.to_string())
                            } else if let Some(cidr) = s
                                .get("cidr")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|c| !c.is_empty())
                            {
                                Some(cidr.to_string())
                            } else {
                                let ip = s.get("ip").and_then(Value::as_str)?;
                                let plen = s
                                    .get("plen")
                                    .and_then(Value::as_u64)
                                    .unwrap_or(24)
                                    .min(32) as u32;
                                Some(ipv4_network_cidr(ip, plen))
                            }
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let ipv6_prefixes = collect_lan_ipv6_prefixes(&devs, &subnets);
            let mut info = LanInfo::new(primary_dev, primary_ip, devs, subnets);
            info.ipv6_prefixes = ipv6_prefixes;
            return info;
        }

        let primary_ip = read_uci_option(&net_uci_path, "lan", "ipaddr")
            .unwrap_or_else(|| "192.168.1.1".to_string());
        let primary_dev = read_uci_option(&net_uci_path, "lan", "device")
            .or_else(|| read_uci_option(&net_uci_path, "lan", "ifname"))
            .unwrap_or_else(|| "br-lan".to_string());
        let devs = collect_lan_devs(&primary_dev, &[], uci_raw.as_deref(), &sys_devs, &wan_devs);
        let ipv6_prefixes = collect_lan_ipv6_prefixes(&devs, &[]);
        let mut info = LanInfo::new(primary_dev, primary_ip, devs, Vec::new());
        info.ipv6_prefixes = ipv6_prefixes;
        info
    }

    pub(crate) fn load_alias_map(&self) -> HashMap<String, String> {
        let aliases = self
            .cache
            .load_object_or_empty(&self.state_path("aliases.json"));
        let mut alias_map: HashMap<String, String> = HashMap::new();
        if let Some(amap) = aliases.as_object() {
            for (virt_raw, v) in amap {
                let Some(virt) = normalize_mac(virt_raw) else {
                    continue;
                };
                let target = v
                    .as_str()
                    .or_else(|| v.get("into").and_then(|x| x.as_str()));
                if let Some(canon) = target.and_then(normalize_mac).filter(|c| c != &virt) {
                    alias_map.insert(virt, canon);
                }
            }
        }
        alias_map
    }

    pub(crate) fn collect_devices_readonly(&self) -> Vec<DeviceRow> {
        self.collect_devices_inner(true)
    }

    pub(crate) fn collect_devices_raw(&self) -> Vec<DeviceRow> {
        self.collect_devices_inner(false)
    }

    fn collect_devices_inner(&self, apply_presence_overlay: bool) -> Vec<DeviceRow> {
        const NUD_LIVE_MASK: u16 = netlink::NUD_REACHABLE
            | netlink::NUD_DELAY
            | netlink::NUD_PROBE
            | netlink::NUD_PERMANENT;
        const NUD_SKIP_MASK: u16 =
            netlink::NUD_FAILED | netlink::NUD_INCOMPLETE | netlink::NUD_NOARP;

        let now = now_unix_secs();
        let blocked = self.cache.load_object_or_empty(&self.state_path("blocked.json"));
        let names = self.load_normalized_names();
        let icons = self
            .cache
            .load_object_or_empty(&self.state_path("device_icons.json"));
        let alias_map = self.load_alias_map();
        let known = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let oui_cache = self
            .cache
            .load_object_or_empty(&self.state_path("oui_cache.json"));

        let resolve_alias = |mac: &str| -> String { resolve_alias_mac(&alias_map, mac) };

        let mut reverse_aliases: HashMap<String, Vec<String>> = HashMap::new();
        for virt in alias_map.keys() {
            let canon = resolve_alias(virt);
            if canon != *virt {
                reverse_aliases.entry(canon).or_default().push(virt.clone());
            }
        }
        for list in reverse_aliases.values_mut() {
            list.sort();
            list.dedup();
        }

        let mut pres_online: HashMap<String, bool> = HashMap::new();
        if apply_presence_overlay {
            if let Some(pdoc) = self.load_presence_lite() {
                let p_mono = self
                    .last_presence_sample_mono
                    .load(std::sync::atomic::Ordering::Acquire);
                let pres_fresh = if p_mono > 0 {
                    self.mono_secs().saturating_sub(p_mono) <= 120
                } else {
                    let last_s = pdoc.last_sample;
                    last_s > 0 && now.abs_diff(last_s) <= 120
                };
                if pres_fresh {
                    if let Some(dmap) = pdoc.devs {
                        for (mac, d_maybe) in dmap {
                            if let Some(d) = d_maybe.0 {
                                if let (Some(nm), Some(on)) = (normalize_mac(&mac), d.online) {
                                    let canon = resolve_alias(&nm);
                                    pres_online
                                        .entry(canon)
                                        .and_modify(|cur| *cur = *cur || on)
                                        .or_insert(on);
                                }
                            }
                        }
                    }
                }
            }
        }

        let leases = read_dhcp_leases(&self.cfg.leases_path);
        let statics = read_uci_static_hosts(&self.cfg.dhcp_uci_path);

        // Kernel IPv4 + IPv6 neighbors: on live /proc/net/arp use rtnetlink (filtering excluded
        // LAN devs and keeping both live NUD states and STALE with online=false); on custom/fallback
        // path read /proc/net/arp directly.
        let mut ipv6_by_mac_raw: HashMap<String, Vec<String>> = HashMap::new();
        let mut raw_v4_neigh: Vec<(String, String)> = Vec::new();
        let mut arp_by_mac: HashMap<String, (String, bool)> = HashMap::new();
        let mut arp_live_by_mac: HashSet<String> = HashSet::new();
        let mut arp_stale_by_mac: HashSet<String> = HashSet::new();

        let mut record_v4_neigh = |mac: String, ip: String, is_live: bool, is_stale: bool| {
            raw_v4_neigh.push((mac.clone(), ip.clone()));
            let canon = resolve_alias(&mac);
            if is_live {
                arp_live_by_mac.insert(canon);
            } else if is_stale {
                arp_stale_by_mac.insert(canon);
            }
            match arp_by_mac.get_mut(&mac) {
                Some((cur_ip, cur_live)) => {
                    if is_live || !*cur_live {
                        *cur_ip = ip;
                    }
                    if is_live {
                        *cur_live = true;
                    }
                }
                None => {
                    arp_by_mac.insert(mac, (ip, is_live));
                }
            }
        };

        let mut used_netlink = false;
        if self.cfg.arp_path == Path::new("/proc/net/arp") {
            match netlink::dump_neighbors() {
                Ok(neighbors) => {
                    used_netlink = true;
                    let ifindex_map = read_ifindex_name_map();
                    for n in neighbors {
                        if n.mac.is_empty()
                            || (n.state & NUD_SKIP_MASK) != 0
                            || (n.state & (NUD_LIVE_MASK | netlink::NUD_STALE)) == 0
                        {
                            continue;
                        }
                        let dev = ifindex_map
                            .get(&n.ifindex)
                            .cloned()
                            .unwrap_or_else(|| ifindex_to_name(n.ifindex.max(0) as u32));
                        if is_excluded_lan_dev(&dev) {
                            continue;
                        }
                        let Some(mac) = normalize_mac(&n.mac) else {
                            continue;
                        };
                        let is_live = (n.state & NUD_LIVE_MASK) != 0;
                        let is_stale = !is_live && (n.state & netlink::NUD_STALE) != 0;
                        if n.family == netlink::LINUX_AF_INET {
                            record_v4_neigh(mac, n.ip, is_live, is_stale);
                        } else if n.family == netlink::LINUX_AF_INET6 {
                            let list = ipv6_by_mac_raw.entry(mac).or_default();
                            if !list.contains(&n.ip) {
                                list.push(n.ip);
                            }
                        }
                    }
                }
                Err(err) => {
                    debug!(
                        error = %err,
                        "rtnetlink neighbor dump unavailable; falling back to /proc/net/arp"
                    );
                }
            }
        }
        if !used_netlink {
            for a in read_arp_entries(&self.cfg.arp_path) {
                record_v4_neigh(a.mac, a.ip, true, false);
            }
        }

        // Feed ALL raw (mac, ip) observations from ARP/rtnetlink, DHCP leases, UCI static
        // hosts, IPv6 neighbors, and blocked state into DeviceResolver BEFORE collapsing
        // by MAC so shared AP/repeater MACs with multiple IPv4 clients auto-promote to
        // IdentityMode::Ip.
        if let Ok(mut resolver) = self.device_resolver.lock() {
            let now_inst = std::time::Instant::now();
            for (mac, ip) in &raw_v4_neigh {
                if !mac.is_empty() && !ip.is_empty() {
                    let _ = crate::device_id_bridge::observe_device_ip(
                        &mut resolver,
                        mac,
                        ip,
                        now_inst,
                    );
                }
            }
            for l in &leases {
                if !l.mac.is_empty() && !l.ip.is_empty() {
                    let _ = crate::device_id_bridge::observe_device_ip(
                        &mut resolver,
                        &l.mac,
                        &l.ip,
                        now_inst,
                    );
                }
            }
            for s in &statics {
                if !s.mac.is_empty() && !s.ip.is_empty() {
                    let _ = crate::device_id_bridge::observe_device_ip(
                        &mut resolver,
                        &s.mac,
                        &s.ip,
                        now_inst,
                    );
                }
            }
            for (mac, v6s) in &ipv6_by_mac_raw {
                for v6 in v6s {
                    if !mac.is_empty() && !v6.is_empty() {
                        let _ = crate::device_id_bridge::observe_device_ip(
                            &mut resolver,
                            mac,
                            v6,
                            now_inst,
                        );
                    }
                }
            }
            if let Some(m) = blocked.as_object() {
                for (mac, st) in m {
                    let ip = st.get("ip").and_then(|v| v.as_str()).unwrap_or("");
                    if !mac.is_empty() && !ip.is_empty() {
                        let _ = crate::device_id_bridge::observe_device_ip(
                            &mut resolver,
                            mac,
                            ip,
                            now_inst,
                        );
                    }
                }
            }
            resolver.refresh_modes(now_inst);
        }

        let is_arp_live = |raw_mac: &str| -> bool {
            normalize_mac(raw_mac)
                .map(|m| arp_live_by_mac.contains(&resolve_alias(&m)))
                .unwrap_or(false)
        };

        let mut lease_by_mac: HashMap<String, (String, String)> = HashMap::new();
        for l in &leases {
            lease_by_mac.insert(l.mac.clone(), (l.ip.clone(), l.host.clone()));
        }

        let mut static_by_mac: HashMap<String, (String, String)> = HashMap::new();
        for s in &statics {
            static_by_mac.insert(s.mac.clone(), (s.ip.clone(), s.host.clone()));
        }

        // Normalize IPv6 neighbor list under canonical MACs as well.
        let mut ipv6_by_canon: HashMap<String, Vec<String>> = HashMap::new();
        for (raw_mac, ips) in ipv6_by_mac_raw {
            let canon = resolve_alias(&raw_mac);
            let dst = ipv6_by_canon.entry(canon).or_default();
            for ip in ips {
                if !dst.contains(&ip) {
                    dst.push(ip);
                }
            }
        }

        // Strictly enrichment-only metadata from known_devices.json (first_seen, first_assumed,
        // is_new). Stale historical MACs in known_devices.json NEVER seed `list` rows.
        let mut known_by_canon: HashMap<String, (u64, bool)> = HashMap::new();
        if let Some(kmap) = known.as_object() {
            for (raw_mac, entry) in kmap {
                let Some(norm) = normalize_mac(raw_mac) else {
                    continue;
                };
                let canon = resolve_alias(&norm);
                let kfirst = val_u64(entry.get("first").or_else(|| entry.get("first_seen")));
                let kassumed = entry
                    .get("assumed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                match known_by_canon.get_mut(&canon) {
                    Some((cur_first, cur_assumed)) => {
                        if kfirst > 0 && (*cur_first == 0 || kfirst < *cur_first) {
                            *cur_first = kfirst;
                        }
                        *cur_assumed = *cur_assumed && kassumed;
                    }
                    None => {
                        known_by_canon.insert(canon, (kfirst, kassumed));
                    }
                }
            }
        }

        let vendor_of = |mac: &str| -> String {
            let prefix = mac.get(0..8).unwrap_or("");
            oui_cache
                .get(prefix)
                .and_then(|e| {
                    e.as_str()
                        .or_else(|| e.get("v").and_then(|v| v.as_str()))
                })
                .unwrap_or("")
                .to_string()
        };

        let mut order: Vec<String> = Vec::new();
        let mut by_mac: HashMap<String, DeviceRow> = HashMap::new();

        let mut add = |raw_mac: &str, ip: &str, host: &str, online: bool, prefer_ip: bool, is_arp: bool| {
            let Some(norm) = normalize_mac(raw_mac) else {
                return;
            };
            let mac = resolve_alias(&norm);
            let eff_online = pres_online.get(&mac).copied().unwrap_or(online);
            let neigh_stale = !arp_live_by_mac.contains(&mac) && arp_stale_by_mac.contains(&mac);
            if let Some(existing) = by_mac.get_mut(&mac) {
                let existing_in_arp = is_arp
                    && !existing.ip.is_empty()
                    && raw_v4_neigh
                        .iter()
                        .any(|(m, nip)| resolve_alias(m) == mac && nip == &existing.ip);
                if !ip.is_empty()
                    && (existing.ip.is_empty() || prefer_ip || (is_arp && !existing_in_arp))
                {
                    existing.ip = ip.to_string();
                }
                if existing.host.is_empty() && !host.is_empty() {
                    existing.host = host.to_string();
                }
                if let Some(&po) = pres_online.get(&mac) {
                    existing.online = po;
                } else {
                    existing.online = existing.online || eff_online;
                }
                existing.neigh_stale = existing.neigh_stale || neigh_stale;
                return;
            }

            let st = blocked.get(&mac);
            let vend = vendor_of(&mac);
            let name_str = names.get(&mac).cloned().unwrap_or_default();
            let custom_name = st
                .and_then(|s| s.get("host"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| (!name_str.is_empty()).then_some(name_str.as_str()));
            let static_host = static_by_mac
                .get(&mac)
                .map(|(_, h)| h.as_str())
                .filter(|s| !s.is_empty());
            let lease_host = lease_by_mac
                .get(&mac)
                .map(|(_, h)| h.as_str())
                .filter(|s| !s.is_empty());
            let final_host = custom_name
                .or(static_host)
                .or(lease_host)
                .or((!host.is_empty()).then_some(host))
                .unwrap_or("")
                .to_string();
            let icon = icons
                .get(&mac)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let (first_seen, first_assumed, is_new) = match known_by_canon.get(&mac) {
                Some(&(fs, fa)) => (fs, fa, false),
                None => (0, true, true),
            };
            let dev_aliases = reverse_aliases.get(&mac).cloned().unwrap_or_default();
            let dev_ipv6 = ipv6_by_canon.get(&mac).cloned().unwrap_or_default();

            order.push(mac.clone());
            by_mac.insert(
                mac.clone(),
                DeviceRow {
                    mac,
                    ip: ip.to_string(),
                    ipv6: dev_ipv6,
                    host: final_host,
                    name: name_str,
                    online: eff_online,
                    neigh_stale,
                    blocked: st.is_some(),
                    vendor: vend,
                    device_type: "unknown".to_string(),
                    icon,
                    first_seen,
                    first_assumed,
                    is_new,
                    aliases: dev_aliases,
                },
            );
        };

        // Seed from ONLY the 4 authoritative sources:
        // 1. DHCP leases
        for l in &leases {
            let static_host = static_by_mac
                .get(&l.mac)
                .map(|(_, h)| h.as_str())
                .filter(|s| !s.is_empty());
            let host = static_host.unwrap_or(l.host.as_str());
            add(&l.mac, &l.ip, host, is_arp_live(&l.mac), false, false);
        }
        // 2. UCI static hosts (/etc/config/dhcp)
        for s in &statics {
            add(&s.mac, &s.ip, &s.host, is_arp_live(&s.mac), false, false);
        }
        // 3. Kernel IPv4 neighbors (live beats lease/static; a valid non-FAILED neighbor
        //    also beats a lease/static IP that has no valid neighbor entry so unrenewed
        //    static-IP migrations don't revert to a dead IP when ARP turns STALE).
        let mut neigh_macs: Vec<&String> = arp_by_mac.keys().collect();
        neigh_macs.sort();
        for mac in neigh_macs {
            if let Some((ip, live)) = arp_by_mac.get(mac) {
                add(mac, ip, "", *live || is_arp_live(mac), *live, true);
            }
        }
        // 4. Blocked state (/etc/zora/blocked.json)
        if let Some(m) = blocked.as_object() {
            for (mac, st) in m {
                let ip = st.get("ip").and_then(|v| v.as_str()).unwrap_or("");
                let host = st.get("host").and_then(|v| v.as_str()).unwrap_or("");
                add(mac, ip, host, is_arp_live(mac), false, false);
            }
        }

        let forgotten = self.load_forgotten_macs();
        order
            .into_iter()
            .filter_map(|m| by_mac.remove(&m))
            .filter(|row| !forgotten.contains(&row.mac) || arp_live_by_mac.contains(&row.mac))
            .collect()
    }
}

/// Parse Linux `/proc/net/if_inet6` lines for `lan_iface` (e.g. `br-lan`), extracting
/// masked `(network, prefix_len)` tuples for LAN GUA and ULA prefixes while skipping
/// loopback (`::1`), unspecified (`::`), multicast (`ff00::/8`), and link-local (`fe80::/10`).
pub(crate) fn parse_proc_if_inet6_prefixes(content: &str, lan_iface: &str) -> Vec<(Ipv6Addr, u8)> {
    let mut out = Vec::new();
    let mut seen: HashSet<(Ipv6Addr, u8)> = HashSet::new();
    for line in content.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 || cols[5] != lan_iface {
            continue;
        }
        let hex = cols[0];
        if hex.len() != 32 || !hex.is_ascii() {
            continue;
        }
        let Ok(prefix_len) = u8::from_str_radix(cols[2], 16) else {
            continue;
        };
        if prefix_len == 0 || prefix_len > 128 {
            continue;
        }
        let mut bytes = [0u8; 16];
        let mut ok = true;
        for (i, slot) in bytes.iter_mut().enumerate() {
            match u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16) {
                Ok(b) => *slot = b,
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        let addr = Ipv6Addr::from(bytes);
        let seg0 = addr.segments()[0];
        if addr.is_loopback()
            || addr.is_unspecified()
            || addr.is_multicast()
            || (0xfe80..=0xfebf).contains(&seg0)
        {
            continue;
        }
        let mask = if prefix_len >= 128 {
            !0u128
        } else {
            !0u128 << (128 - u32::from(prefix_len))
        };
        let net = Ipv6Addr::from(u128::from(addr) & mask);
        if seen.insert((net, prefix_len)) {
            out.push((net, prefix_len));
        }
    }
    out
}

fn collect_lan_ipv6_prefixes(devs: &[String], subnets: &[String]) -> Vec<(Ipv6Addr, u8)> {
    let mut out = Vec::new();
    let mut seen: HashSet<(Ipv6Addr, u8)> = HashSet::new();
    if let Some(raw) = read_string_bounded(Path::new("/proc/net/if_inet6"), 64 * 1024) {
        for dev in devs {
            for entry in parse_proc_if_inet6_prefixes(&raw, dev) {
                if seen.insert(entry) {
                    out.push(entry);
                }
            }
        }
    }
    for cidr in subnets {
        if let Some((addr_s, plen_s)) = cidr.split_once('/') {
            if let (Ok(addr), Ok(plen)) = (addr_s.trim().parse::<Ipv6Addr>(), plen_s.trim().parse::<u8>()) {
                let seg0 = addr.segments()[0];
                if plen > 0
                    && plen <= 128
                    && !addr.is_loopback()
                    && !addr.is_unspecified()
                    && !addr.is_multicast()
                    && !(0xfe80..=0xfebf).contains(&seg0)
                {
                    let mask = if plen >= 128 {
                        !0u128
                    } else {
                        !0u128 << (128 - u32::from(plen))
                    };
                    let net = Ipv6Addr::from(u128::from(addr) & mask);
                    if seen.insert((net, plen)) {
                        out.push((net, plen));
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::helpers::build_ip_to_mac;
    use crate::rpc::ZoraConfig;
    use crate::tunnel_ingress::{TunnelIngressSnapshot, TunnelPeer, TunnelSubnet};
    use crate::write_util::write_json_atomic;
    use std::sync::Arc;
    use std::time::Instant;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};

    #[tokio::test]
    async fn test_devicetimeline_emits_tunnel_peers_and_events_with_fallback() {
        let base = std::env::temp_dir().join(format!(
            "zora-devtimeline-tunnel-{}-{}",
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
        let disp = ZoraDispatcher::new(cfg, geoip, ebpf);

        // Seed tunnel snapshot with WG + Tailscale peers.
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
            ordered_ips: vec!["10.66.0.4".to_string(), "100.80.1.10".to_string()],
        };
        snap.peers.insert(
            "10.66.0.4".to_string(),
            TunnelPeer {
                ingress: "wg",
                tag: "WG",
                ip: "10.66.0.4".to_string(),
                name: "iPhone".to_string(),
                online: true,
                self_ip: "10.66.0.1".to_string(),
                is_local_endpoint: false,
                endpoint: "112.81.77.8:53188".to_string(),
                endpoint_geo: String::new(),
                last_handshake: 1_767_000_000,
                rx_bytes: 0,
                tx_bytes: 0,
            },
        );
        snap.peers.insert(
            "100.80.1.10".to_string(),
            TunnelPeer {
                ingress: "tailscale",
                tag: "TS",
                ip: "100.80.1.10".to_string(),
                name: "WorkMac".to_string(),
                online: false,
                self_ip: "100.80.1.2".to_string(),
                is_local_endpoint: false,
                endpoint: String::new(),
                endpoint_geo: String::new(),
                last_handshake: 0,
                rx_bytes: 0,
                tx_bytes: 0,
            },
        );
        *disp.tunnel_ingress_cache.lock().unwrap() = Some((Instant::now(), snap));

        let now = now_unix_secs();
        let slot_key = ((now / 900) * 900).to_string();
        write_json_atomic(
            &tmp.join("zora-presence.json"),
            &json!({
                "last_sample": now,
                "devs": {
                    "aa:bb:cc:dd:ee:01": {
                        "mac": "aa:bb:cc:dd:ee:01",
                        "ip": "192.168.1.50",
                        "name": "Desktop",
                        "vendor": "Intel",
                        "online": true,
                        "online_since": now - 600,
                        "offline_since": 0,
                        "last_seen": now,
                        "first_seen": now - 3600,
                        "slots": { slot_key.clone(): 1 }
                    },
                    "ing_wg_10_66_0_4": {
                        "mac": "",
                        "ip": "10.66.0.4",
                        "name": "iPhone",
                        "vendor": "",
                        "ingress": "wg",
                        "ingress_tag": "WG",
                        "device_id": "ing_wg_10_66_0_4",
                        "online": true,
                        "online_since": now - 300,
                        "offline_since": 0,
                        "last_seen": now,
                        "first_seen": now - 300,
                        "slots": { slot_key.clone(): 2 }
                    },
                    "ing_tailscale_100_80_1_10": {
                        "mac": "",
                        "ip": "100.80.1.10",
                        "name": "WorkMac",
                        "vendor": "",
                        "ingress": "tailscale",
                        "ingress_tag": "TS",
                        "device_id": "ing_tailscale_100_80_1_10",
                        "online": false,
                        "online_since": 0,
                        "offline_since": now - 120,
                        "last_seen": now - 120,
                        "first_seen": now - 900,
                        "slots": { slot_key: 1 }
                    }
                },
                "events": [
                    {
                        "ts": now - 300,
                        "kind": "online",
                        "mac": "",
                        "ip": "10.66.0.4",
                        "name": "iPhone",
                        "vendor": "",
                        "ingress": "wg",
                        "ingress_tag": "WG",
                        "device_id": "ing_wg_10_66_0_4",
                        "duration_s": 0,
                        "inferred": false
                    },
                    {
                        // Older event row lacking ingress/ingress_tag/device_id: must be inferred.
                        "ts": now - 120,
                        "kind": "offline",
                        "mac": "",
                        "ip": "100.80.1.10",
                        "name": "",
                        "vendor": "",
                        "duration_s": 600,
                        "inferred": false
                    }
                ]
            }),
            0o644,
        )
        .unwrap();

        // Verify build_ip_to_mac remains strictly LAN MAC-only.
        let lite = disp.load_presence_lite();
        let ip2mac = build_ip_to_mac(&json!({}), lite.as_ref());
        assert_eq!(
            ip2mac.get("192.168.1.50").map(String::as_str),
            Some("aa:bb:cc:dd:ee:01")
        );
        assert!(
            !ip2mac.contains_key("10.66.0.4") && !ip2mac.contains_key("100.80.1.10"),
            "build_ip_to_mac must never include ing_* tunnel keys"
        );

        let tl = disp.rpc_devicetimeline();
        let devs = tl["devices"].as_array().unwrap();
        assert_eq!(devs.len(), 3);

        let wg = devs
            .iter()
            .find(|d| d["device_id"] == "ing_wg_10_66_0_4")
            .expect("WG peer must appear in devicetimeline devices[]");
        assert_eq!(wg["mac"], "");
        assert_eq!(wg["identity_mode"], "ip");
        assert_eq!(wg["ingress"], "wg");
        assert_eq!(wg["ingress_tag"], "WG");
        assert_eq!(wg["name"], "iPhone");
        assert_eq!(wg["online"], true);

        let ts = devs
            .iter()
            .find(|d| d["device_id"] == "ing_tailscale_100_80_1_10")
            .expect("Tailscale peer must appear in devicetimeline devices[]");
        assert_eq!(ts["mac"], "");
        assert_eq!(ts["identity_mode"], "ip");
        assert_eq!(ts["ingress"], "tailscale");
        assert_eq!(ts["ingress_tag"], "TS");
        assert_eq!(ts["online"], false);

        let lan = devs
            .iter()
            .find(|d| d["mac"] == "aa:bb:cc:dd:ee:01")
            .expect("LAN MAC device must coexist in devicetimeline");
        assert_eq!(lan["ingress"], "");
        assert_eq!(lan["ingress_tag"], "");

        let evs = tl["events"].as_array().unwrap();
        assert_eq!(evs.len(), 2);
        let wg_ev = evs.iter().find(|e| e["ip"] == "10.66.0.4").unwrap();
        assert_eq!(wg_ev["mac"], "");
        assert_eq!(wg_ev["ingress"], "wg");
        assert_eq!(wg_ev["ingress_tag"], "WG");
        assert_eq!(wg_ev["device_id"], "ing_wg_10_66_0_4");

        let ts_ev = evs.iter().find(|e| e["ip"] == "100.80.1.10").unwrap();
        assert_eq!(ts_ev["mac"], "");
        assert_eq!(ts_ev["ingress"], "tailscale");
        assert_eq!(ts_ev["ingress_tag"], "TS");
        assert_eq!(ts_ev["device_id"], "ing_tailscale_100_80_1_10");
        assert_eq!(ts_ev["name"], "WorkMac");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_lan_info_ipv6_prefix_parsing_and_client_matching() {
        use crate::rpc::helpers::ipv6_in_cidr;

        // Real Linux /proc/net/if_inet6 format:
        // <32-hex-addr> <dev_idx> <prefix_len_hex> <scope> <flags> <ifname>
        let sample = "\
00000000000000000000000000000001 01 80 10 80       lo
fe80000000000000021122fffe334455 07 40 20 80   br-lan
240882071900ab000000000000000001 07 40 00 80   br-lan
240882071900ab00021122fffe334455 07 40 00 80   br-lan
fd123456789a00010000000000000001 07 40 00 80   br-lan
24088207999900000000000000000001 09 40 00 80 pppoe-wan
ff020000000000000000000000000001 07 40 00 80   br-lan
";
        let prefixes = parse_proc_if_inet6_prefixes(sample, "br-lan");
        assert_eq!(
            prefixes,
            vec![
                ("2408:8207:1900:ab00::".parse::<Ipv6Addr>().unwrap(), 64),
                ("fd12:3456:789a:1::".parse::<Ipv6Addr>().unwrap(), 64),
            ],
            "must extract masked & deduplicated GUA + ULA prefixes on br-lan only"
        );

        assert!(ipv6_in_cidr(
            "2408:8207:1900:ab00::cafe".parse().unwrap(),
            "2408:8207:1900:ab00::".parse().unwrap(),
            64
        ));
        assert!(!ipv6_in_cidr(
            "2408:8207:1900:ab01::1".parse().unwrap(),
            "2408:8207:1900:ab00::".parse().unwrap(),
            64
        ));
        assert!(ipv6_in_cidr(
            "2606:4700:4700::1111".parse().unwrap(),
            "::".parse().unwrap(),
            0
        ));
        assert!(ipv6_in_cidr(
            "2408:8207:1900:ab00::1".parse().unwrap(),
            "2408:8207:1900:ab00::1".parse().unwrap(),
            128
        ));

        let mut lan = LanInfo::new(
            "br-lan".to_string(),
            "192.168.1.1".to_string(),
            vec!["br-lan".to_string()],
            vec!["192.168.1.0/24".to_string()],
        );
        lan.ipv6_prefixes = prefixes;

        // LAN IPv6 clients (GUA /64, bracketed GUA, ULA, link-local with/without zone)
        assert!(lan.is_lan_client("2408:8207:1900:ab00::42"));
        assert!(lan.is_lan_client("[2408:8207:1900:ab00::42]"));
        assert!(lan.is_lan_client("fd12:3456:789a:1::99"));
        assert!(lan.is_lan_client("fe80::1234:5678"));
        assert!(lan.is_lan_client("fe80::1234:5678%br-lan"));
        assert!(lan.is_lan_client("[fe80::1234:5678%br-lan]"));

        // Non-LAN / special IPv6 must return false
        assert!(!lan.is_lan_client("2606:4700:4700::1111"));
        assert!(!lan.is_lan_client("2408:8207:9999::1"));
        assert!(!lan.is_lan_client("::1"));
        assert!(!lan.is_lan_client("::"));
        assert!(!lan.is_lan_client("ff02::1"));

        // Existing IPv4 behavior untouched
        assert!(lan.is_lan_client("192.168.1.50"));
        assert!(!lan.is_lan_client("192.168.1.1"));
        assert!(!lan.is_lan_client("8.8.8.8"));

        // Empty ipv6_prefixes fallback accepts ULA fc00::/7 & fe80::/10, rejects public WAN IPv6
        let lan_empty_v6 = LanInfo::new(
            "br-lan".to_string(),
            "192.168.1.1".to_string(),
            vec!["br-lan".to_string()],
            Vec::new(),
        );
        assert!(lan_empty_v6.is_lan_client("fd00::10"));
        assert!(lan_empty_v6.is_lan_client("fe80::1"));
        assert!(!lan_empty_v6.is_lan_client("2606:4700:4700::1111"));
        assert!(!lan_empty_v6.is_lan_client("::1"));
        assert!(!lan_empty_v6.is_lan_client("ff02::1"));
    }
}
