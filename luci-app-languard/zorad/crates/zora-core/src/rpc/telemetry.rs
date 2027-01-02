//! Traffic, flow, proxy topology, DNS radar, WAN pulse, ingress radar,
//! curfew, and time-slice telemetry RPC handlers.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};
use tracing::warn;

use crate::honk::ProxyEngineInfo;
use crate::params::{param_bool, param_i64, param_str, param_usize};
use crate::state::{
    detect_wan_dev, format_local_day, format_local_hour, is_private_or_special_ip,
    local_day_start_ts, local_tm, normalize_mac, now_unix_secs, parse_day_ts,
    read_conntrack_entries, read_json_typed, read_storage_policy_for_mem,
    read_string_bounded, read_u64_file, MaybeObj,
};

use crate::write_util::read_json_object_fresh;

use super::helpers::{
    bucket_at, build_ip_to_mac, check_dnssec_proxy, flow_4tuple_key, infer_node_cc,
    is_info_pseudo_node, is_local_redirect_dnat, is_non_proxy_ob, is_yyyy_mm_dd, top_hosts_json,
    top_hosts_pairs, val_u64, DeviceRow, DnsIpEntrySlim, FlowItem, FlowRate2s, LanInfo,
    ProxyFlowDedup, TrafficBucketSlim, TrafficHistSlim, FLOW_RATE_2S_FRESH_SEC,
};
use super::ZoraDispatcher;

impl ZoraDispatcher {
    pub(crate) fn rpc_dnslog(&self, params: &Value) -> Value {
        let q = param_str(params, "q", "");
        let client = param_str(params, "client", "");
        let status = param_str(params, "status", "");
        let qtype = param_str(params, "qtype", "");
        let offset = param_usize(params, "offset", 0);
        let limit = param_usize(params, "limit", 50);
        let guard = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
        crate::ringlog::query_dns_log(&guard, &q, &client, &status, &qtype, offset, limit)
    }

    pub(crate) fn rpc_flowlog(&self, params: &Value) -> Value {
        let q = param_str(params, "q", "");
        let client = param_str(params, "client", "");
        let mode = param_str(params, "mode", "");
        let app = param_str(params, "app", "");
        let proto = param_str(params, "proto", "");
        let offset = param_usize(params, "offset", 0);
        let limit = param_usize(params, "limit", 50);
        let guard = self.flow_log.lock().unwrap_or_else(|e| e.into_inner());
        crate::ringlog::query_flow_log(&guard, &q, &client, &mode, &app, &proto, offset, limit)
    }

    /// Non-blocking read of the latest cached WAN pulse latency sample for 1m time-slice tagging.
    pub(crate) fn latest_wan_pulse_latency(&self) -> Option<crate::timeslice::SliceLatency> {
        let doc = self.cache.load(&self.tmp_path("zora-wan-pulse.json"))?;
        let latest = doc.get("latest")?;
        let wp_mono = self.last_wan_pulse_mono.load(std::sync::atomic::Ordering::Acquire);
        let fresh = if wp_mono > 0 {
            self.mono_secs().saturating_sub(wp_mono) <= 120
        } else {
            let sample_ts = val_u64(latest.get("ts"));
            sample_ts == 0 || now_unix_secs().abs_diff(sample_ts) <= 120
        };
        if !fresh {
            return None;
        }
        let pos = |v: Option<&Value>| {
            v.and_then(Value::as_f64)
                .filter(|x| x.is_finite() && *x > 0.0)
        };
        let loss_pct = doc
            .get("loss_pct")
            .and_then(Value::as_f64)
            .filter(|x| x.is_finite() && *x >= 0.0)
            .or_else(|| {
                latest
                    .get("cn_loss")
                    .and_then(Value::as_u64)
                    .map(|c| if c > 0 { 100.0 } else { 0.0 })
            });
        let lat = crate::timeslice::SliceLatency {
            wan_ms: pos(latest.get("cn_ms")),
            dns_ms: pos(latest.get("dns_ms")),
            proxy_ms: pos(latest.get("proxy_ms")),
            loss_pct,
        };
        if lat.is_empty() { None } else { Some(lat) }
    }

    /// Look up nearest WAN/DNS/Proxy latency sample around `ts` from tmpfs/flash WAN pulse
    /// files (`zora-wan-pulse.json`, `zora-wan-pulse-mincur.json`, `zora-wan-pulse-mins.json`).
    pub(crate) fn lookup_wan_pulse_latency_near(
        &self,
        ts: u64,
        window_sec: u64,
    ) -> Option<crate::timeslice::SliceLatency> {
        let pos = |v: Option<&Value>| {
            v.and_then(Value::as_f64)
                .filter(|x| x.is_finite() && *x > 0.0)
        };
        let r1 = |v: f64| (v * 10.0).round() / 10.0;

        let pulse_doc = self
            .cache
            .load(&self.tmp_path("zora-wan-pulse.json"))
            .or_else(|| self.cache.load(&self.state_path("wan_pulse.json")));

        // 1. High-resolution 15s samples
        if let Some(doc) = pulse_doc.as_ref() {
            if let Some(samples) = doc.get("samples").and_then(Value::as_array) {
                let radius = window_sec.max(30);
                let mut best: Option<(u64, crate::timeslice::SliceLatency)> = None;
                for s in samples {
                    let s_ts = val_u64(s.get("ts"));
                    if s_ts == 0 {
                        continue;
                    }
                    let diff = s_ts.abs_diff(ts);
                    if diff > radius {
                        continue;
                    }
                    let loss_pct = s
                        .get("cn_loss")
                        .and_then(Value::as_u64)
                        .map(|c| if c > 0 { 100.0 } else { 0.0 });
                    let lat = crate::timeslice::SliceLatency {
                        wan_ms: pos(s.get("cn_ms")),
                        dns_ms: pos(s.get("dns_ms")),
                        proxy_ms: pos(s.get("proxy_ms")),
                        loss_pct,
                    };
                    if !lat.is_empty() && best.as_ref().is_none_or(|(bd, _)| diff < *bd) {
                        best = Some((diff, lat));
                    }
                }
                if let Some((_, lat)) = best {
                    return Some(lat);
                }
            }
        }

        // 2. 1-minute RRD (`zora-wan-pulse-mins.json` + in-progress `zora-wan-pulse-mincur.json`)
        let min_radius = window_sec.max(60);
        let min_start = ts.saturating_sub(min_radius);
        let min_end = ts.saturating_add(min_radius);
        let mut best_min: Option<(u64, crate::timeslice::SliceLatency)> = None;

        if let Some(mc) = self.cache.load(&self.tmp_path("zora-wan-pulse-mincur.json")) {
            let raw_t = val_u64(mc.get("t"));
            let n = val_u64(mc.get("n"));
            if raw_t > 0 && n > 0 {
                let m_ts = raw_t - (raw_t % 60);
                if m_ts <= min_end && m_ts.saturating_add(59) >= min_start {
                    let cn_n = val_u64(mc.get("cn_n"));
                    let dns_n = val_u64(mc.get("dns_n"));
                    let proxy_n = val_u64(mc.get("proxy_n"));
                    let loss = val_u64(mc.get("loss"));
                    let lat = crate::timeslice::SliceLatency {
                        wan_ms: if cn_n > 0 {
                            pos(mc.get("cn_sum")).map(|s| r1(s / cn_n as f64))
                        } else {
                            None
                        },
                        dns_ms: if dns_n > 0 {
                            pos(mc.get("dns_sum")).map(|s| r1(s / dns_n as f64))
                        } else {
                            None
                        },
                        proxy_ms: if proxy_n > 0 {
                            pos(mc.get("proxy_sum")).map(|s| r1(s / proxy_n as f64))
                        } else {
                            None
                        },
                        loss_pct: Some(r1((loss as f64 * 100.0 / n as f64).min(100.0))),
                    };
                    if !lat.is_empty() {
                        best_min = Some((m_ts.saturating_add(30).abs_diff(ts), lat));
                    }
                }
            }
        }

        let mins_doc = self
            .cache
            .load(&self.tmp_path("zora-wan-pulse-mins.json"))
            .or_else(|| self.cache.load(&self.state_path("wan_pulse_mins.json")));
        if let Some(mdoc) = mins_doc.as_ref() {
            if let Some(pts) = mdoc.get("pts").and_then(Value::as_array) {
                for pt in pts {
                    let Some(arr) = pt.as_array() else {
                        continue;
                    };
                    let raw_t = val_u64(arr.first());
                    if raw_t == 0 {
                        continue;
                    }
                    let m_ts = raw_t - (raw_t % 60);
                    if m_ts > min_end || m_ts.saturating_add(59) < min_start {
                        continue;
                    }
                    let loss_pct = arr
                        .get(5)
                        .and_then(Value::as_u64)
                        .map(|c| r1(((c as f64) * 25.0).min(100.0)));
                    let lat = crate::timeslice::SliceLatency {
                        wan_ms: pos(arr.get(1)),
                        dns_ms: pos(arr.get(3)),
                        proxy_ms: pos(arr.get(4)),
                        loss_pct,
                    };
                    let dist = m_ts.saturating_add(30).abs_diff(ts);
                    if !lat.is_empty() && best_min.as_ref().is_none_or(|(bd, _)| dist < *bd) {
                        best_min = Some((dist, lat));
                    }
                }
            }
        }
        if let Some((_, lat)) = best_min {
            return Some(lat);
        }

        // 3. Hourly buckets for long-range Latency chart clicks
        if window_sec >= 600 {
            if let Some(doc) = pulse_doc.as_ref() {
                if let Some(hourly) = doc.get("hourly").and_then(Value::as_array) {
                    let h_radius = window_sec.max(1800);
                    let mut best_h: Option<(u64, crate::timeslice::SliceLatency)> = None;
                    for b in hourly {
                        let b_ts = val_u64(b.get("ts"));
                        if b_ts == 0 {
                            continue;
                        }
                        let dist = b_ts.saturating_add(1800).abs_diff(ts);
                        if dist > h_radius {
                            continue;
                        }
                        let n = val_u64(b.get("n"));
                        let cn_n = val_u64(b.get("cn_n"));
                        let dns_n = val_u64(b.get("dns_n"));
                        let proxy_n = val_u64(b.get("proxy_n"));
                        let loss = val_u64(b.get("loss"));
                        let wan_ms = pos(b.get("cn_ms")).or_else(|| {
                            if cn_n > 0 {
                                pos(b.get("cn_sum")).map(|s| r1(s / cn_n as f64))
                            } else {
                                None
                            }
                        });
                        let dns_ms = pos(b.get("dns_ms")).or_else(|| {
                            if dns_n > 0 {
                                pos(b.get("dns_sum")).map(|s| r1(s / dns_n as f64))
                            } else {
                                None
                            }
                        });
                        let proxy_ms = pos(b.get("proxy_ms")).or_else(|| {
                            if proxy_n > 0 {
                                pos(b.get("proxy_sum")).map(|s| r1(s / proxy_n as f64))
                            } else {
                                None
                            }
                        });
                        let loss_pct = (n > 0)
                            .then(|| r1((loss as f64 * 100.0 / n as f64).min(100.0)));
                        let lat = crate::timeslice::SliceLatency {
                            wan_ms,
                            dns_ms,
                            proxy_ms,
                            loss_pct,
                        };
                        if !lat.is_empty() && best_h.as_ref().is_none_or(|(bd, _)| dist < *bd) {
                            best_h = Some((dist, lat));
                        }
                    }
                    if let Some((_, lat)) = best_h {
                        return Some(lat);
                    }
                }
            }
        }
        None
    }

    /// Read-only time-slice query: exact in-RAM 2s snapshot when within ±4s, then 1m
    /// RAM/tmpfs rollup ring, otherwise bounded flow/DNS history window fallback.
    /// Offloaded onto `spawn_blocking` so gzip archive decompression never stalls Tokio workers.
    pub(crate) async fn rpc_snapshotslice(&self, params: &Value) -> Value {
        let now = now_unix_secs();
        let ts = param_i64(params, "ts")
            .filter(|&v| v > 0)
            .map(|v| v as u64)
            .unwrap_or(now);
        let window_sec = (param_usize(params, "window_sec", 30).clamp(5, 3600)) as u64;
        let fallback_latency = self.lookup_wan_pulse_latency_near(ts, window_sec);
        let pol = read_storage_policy_for_mem(
            &self.cfg.state_dir,
            self.mem_total_mb.load(std::sync::atomic::Ordering::Acquire),
        );
        let archive_days = pol.timeslice_archive_days;
        let snapshot_2s_minutes = pol.timeslice_2s_minutes;
        let archive_dir = crate::timeslice::archive_dir_for(&self.cfg.state_dir);
        let snapshot_ring = Arc::clone(&self.snapshot_ring);
        let minute_slice_ring = Arc::clone(&self.minute_slice_ring);
        let flow_log = Arc::clone(&self.flow_log);
        let dns_log = Arc::clone(&self.dns_log);

        match tokio::task::spawn_blocking(move || {
            crate::timeslice::query_snapshot_slice_phased(
                &snapshot_ring,
                &minute_slice_ring,
                Some(archive_dir.as_path()),
                archive_days,
                snapshot_2s_minutes,
                &flow_log,
                &dns_log,
                ts,
                window_sec,
                fallback_latency,
            )
        })
        .await
        {
            Ok(val) => val,
            Err(err) => {
                warn!(error = %err, "snapshotslice blocking task failed");
                json!({
                    "success": false,
                    "running": true,
                    "error": "snapshotslice query failed",
                })
            }
        }
    }

    // =========================================================================
    // 5. trafficlive
    // =========================================================================
    pub(super) async fn rpc_trafficlive(&self, params: &Value) -> Value {
        let want_1s = param_bool(params, "want_1s", false)
            || param_str(params, "poll_sec", "") == "1";
        if want_1s {
            self.note_1s_demand();
        }
        let range = param_str(params, "range", "today");
        let day_raw = param_str(params, "day", "");
        let day_sel = if is_yyyy_mm_dd(&day_raw) {
            day_raw
        } else {
            String::new()
        };
        let start_at = param_str(params, "start_at", "");
        let end_at = param_str(params, "end_at", "");
        let (s_ts, e_ts) = resolve_trafficlive_custom_ts(params, &start_at, &end_at);
        let live_generation = {
            let ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            ram.generation
        };
        let cache_key = format!(
            "{range}|{day_sel}|{start_at}|{end_at}|{}|{}|{live_generation}|{}",
            s_ts.map(|v| v.to_string()).unwrap_or_default(),
            e_ts.map(|v| v.to_string()).unwrap_or_default(),
            if want_1s { 1 } else { 0 },
        );
        self.snapshots
            .trafficlive
            .get_or_refresh(&cache_key, || async {
                self.build_trafficlive_async(params).await
            })
            .await
    }

    pub(crate) async fn build_trafficlive_async(&self, params: &Value) -> Value {
        let db_arc = Arc::clone(&self.history_db);
        let (db_hours, db_days) = tokio::task::spawn_blocking(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                (db.load_traffic_hours(), db.load_traffic_days())
            } else {
                (Vec::new(), Vec::new())
            }
        })
        .await
        .unwrap_or_default();
        self.build_trafficlive_with_db(params, db_hours, db_days)
    }

    #[cfg(test)]
    pub(crate) fn build_trafficlive(&self, params: &Value) -> Value {
        let db_arc = Arc::clone(&self.history_db);
        let (db_hours, db_days) = crate::history_db::run_blocking_db(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                (db.load_traffic_hours(), db.load_traffic_days())
            } else {
                (Vec::new(), Vec::new())
            }
        });
        self.build_trafficlive_with_db(params, db_hours, db_days)
    }

    fn build_trafficlive_with_db(
        &self,
        params: &Value,
        db_hours: Vec<crate::history_db::TrafficBucketDbRow>,
        db_days: Vec<crate::history_db::TrafficBucketDbRow>,
    ) -> Value {
        let now = now_unix_secs() as i64;
        let mut range = param_str(params, "range", "today");
        let day_raw = param_str(params, "day", "");
        let day_sel = if is_yyyy_mm_dd(&day_raw) {
            day_raw
        } else {
            String::new()
        };
        let start_at = param_str(params, "start_at", "");
        let end_at = param_str(params, "end_at", "");
        let (s_ts, e_ts) = resolve_trafficlive_custom_ts(params, &start_at, &end_at);

        let live = self.current_live_traffic();
        let mut hist: TrafficHistSlim =
            read_json_typed::<TrafficHistSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some() || h.days.is_some())
                .or_else(|| {
                    if self.sqlite_only_history() {
                        None
                    } else {
                        read_json_typed(&self.state_path("traffic_history.json"))
                    }
                })
                .unwrap_or_default();
        if !db_hours.is_empty() {
            let hours = hist.hours.get_or_insert_with(HashMap::new);
            for row in db_hours {
                hours.entry(row.key).or_insert(MaybeObj(Some(
                    TrafficBucketSlim {
                        dd: row.dd,
                        du: row.du,
                        pd: row.pd,
                        pu: row.pu,
                        wrx: row.wrx,
                        wtx: row.wtx,
                        dev: row.dev,
                    },
                )));
            }
        }
        if !db_days.is_empty() {
            let days = hist.days.get_or_insert_with(HashMap::new);
            for row in db_days {
                days.entry(row.key).or_insert(MaybeObj(Some(
                    TrafficBucketSlim {
                        dd: row.dd,
                        du: row.du,
                        pd: row.pd,
                        pu: row.pu,
                        wrx: row.wrx,
                        wtx: row.wtx,
                        dev: row.dev,
                    },
                )));
            }
        }
        let limits = self.cache.load_object_or_empty(&self.state_path("limits.json"));
        let names = self.load_normalized_names();
        let known = self.cache.load_object_or_empty(&self.state_path("known_devices.json"));
        let presence = self.load_presence_lite();

        let mut rule_by_ip: HashMap<String, Value> = HashMap::new();
        if let Some(rules) = limits.get("rules").and_then(|v| v.as_array()) {
            for r in rules {
                if let Some(ip) = r.get("ip").and_then(|v| v.as_str()) {
                    if !ip.is_empty() {
                        rule_by_ip.insert(ip.to_string(), r.clone());
                    }
                }
            }
        }

        let ip_to_mac = build_ip_to_mac(&known, presence.as_ref());
        let devs_list = self.collect_devices_readonly();
        let mut by_ip_dev: HashMap<String, &DeviceRow> = HashMap::new();
        for d in &devs_list {
            if !d.ip.is_empty() {
                by_ip_dev.insert(d.ip.clone(), d);
            }
        }

        let hours_map = hist.hours.as_ref();
        let days_map = hist.days.as_ref();

        let mut dkeys: Vec<String> = days_map
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        dkeys.sort_by(|a, b| b.cmp(a));

        let mut daily_rows = Vec::with_capacity(dkeys.len());
        for k in &dkeys {
            if let Some(b) = bucket_at(days_map, k) {
                let (du, dd, pu, pd) = (b.du, b.dd, b.pu, b.pd);
                daily_rows.push(json!({
                    "day": k,
                    "du": du, "dd": dd, "pu": pu, "pd": pd,
                    "direct": du + dd, "proxy": pu + pd, "up": du + pu, "dn": dd + pd,
                    "total": du + dd + pu + pd,
                    "wan_rx": b.wrx,
                    "wan_tx": b.wtx,
                }));
            }
        }

        let mut agg_dev: HashMap<String, [u64; 4]> = HashMap::new();
        let mut sum_wrx = 0u64;
        let mut sum_wtx = 0u64;
        let mut series: Vec<Value> = Vec::new();

        let mut merge_bucket = |b: Option<&TrafficBucketSlim>| {
            let Some(b) = b else { return };
            sum_wrx = sum_wrx.saturating_add(b.wrx);
            sum_wtx = sum_wtx.saturating_add(b.wtx);
            for (ip, arr) in &b.dev {
                let e = agg_dev.entry(ip.clone()).or_insert([0; 4]);
                for (slot, &val) in e.iter_mut().zip(arr.iter()) {
                    *slot = slot.saturating_add(val);
                }
            }
        };

        let push_pt = |series: &mut Vec<Value>,
                       label: String,
                       key: String,
                       b: Option<&TrafficBucketSlim>,
                       ts: Option<i64>| {
            let (du, dd, pu, pd) = b.map(|x| (x.du, x.dd, x.pu, x.pd)).unwrap_or((0, 0, 0, 0));
            series.push(json!({
                "label": label,
                "key": key,
                "ts": ts,
                "du": du, "dd": dd, "pu": pu, "pd": pd,
                "direct": du + dd, "proxy": pu + pd, "up": du + pu, "dn": dd + pd,
            }));
        };

        let is_hist = !day_sel.is_empty() || range == "custom" || range == "yesterday";

        if !day_sel.is_empty() {
            range = "day".to_string();
            merge_bucket(bucket_at(days_map, &day_sel));
            for h in 0..24 {
                let k = format!("{day_sel} {h:02}");
                push_pt(&mut series, format!("{h:02}"), k.clone(), bucket_at(hours_map, &k), None);
            }
        } else if range == "custom" && (s_ts.is_some() || e_ts.is_some()) {
            let mut st = s_ts.unwrap_or_else(|| e_ts.unwrap_or(now) - 86400);
            let mut et = e_ts.unwrap_or(now);
            if st > et {
                std::mem::swap(&mut st, &mut et);
            }
            if et - st <= 72 * 3600 {
                let mut t = st - st.rem_euclid(3600);
                let df = format_local_day(st);
                let dt = format_local_day(et);
                while t <= et {
                    let k = format_local_hour(t);
                    let b = bucket_at(hours_map, &k);
                    merge_bucket(b);
                    let lbl = if df == dt {
                        k.get(11..13).unwrap_or(&k).to_string()
                    } else {
                        k.get(5..13).unwrap_or(&k).to_string()
                    };
                    push_pt(&mut series, lbl, k, b, Some(t));
                    t += 3600;
                }
            } else {
                // Anchor daily stepping at local noon (+43200s) so DST fall-back 25h days
                // never step onto 23:00 of the same date and double-count a day bucket.
                let mut t = local_day_start_ts(st) + 43200;
                let end_day = local_day_start_ts(et) + 43200;
                while t <= end_day {
                    let k = format_local_day(t);
                    let b = bucket_at(days_map, &k);
                    merge_bucket(b);
                    push_pt(
                        &mut series,
                        k.get(5..10).unwrap_or(&k).to_string(),
                        k,
                        b,
                        Some(local_day_start_ts(t)),
                    );
                    t += 86400;
                }
            }
        } else if range == "yesterday" {
            let today = format_local_day(now);
            let day = crate::app_ledger::shift_day(&today, 1)
                .unwrap_or_else(|| format_local_day(now - 86400));
            merge_bucket(bucket_at(days_map, &day));
            for h in 0..24 {
                let k = format!("{day} {h:02}");
                push_pt(&mut series, format!("{h:02}"), k.clone(), bucket_at(hours_map, &k), None);
            }
        } else if range == "24h" {
            for i in (0..24).rev() {
                let t = now - i * 3600;
                let k = format_local_hour(t);
                let b = bucket_at(hours_map, &k);
                merge_bucket(b);
                push_pt(&mut series, k.get(11..13).unwrap_or(&k).to_string(), k, b, Some(t));
            }
        } else if matches!(range.as_str(), "7d" | "30d" | "90d" | "180d" | "this_week" | "this_month" | "all") {
            // Noon-anchor daily loops to avoid DST fall-back double counting.
            let today_noon = local_day_start_ts(now) + 43200;
            let start_noon = match range.as_str() {
                "7d" => today_noon - 6 * 86400,
                "30d" => today_noon - 29 * 86400,
                "90d" => today_noon - 89 * 86400,
                "180d" => today_noon - 179 * 86400,
                "this_week" => {
                    let (_, _, _, _, wday) = local_tm(now);
                    let iso = if wday == 0 { 7 } else { wday as i64 };
                    today_noon - (iso - 1) * 86400
                }
                "this_month" => {
                    let (_, _, mday, _, _) = local_tm(now);
                    today_noon - (mday as i64 - 1) * 86400
                }
                _ => dkeys
                    .last()
                    .and_then(|d| parse_day_ts(d))
                    .map(|oldest| (oldest + 43200).min(today_noon))
                    .unwrap_or(today_noon),
            };
            let mut t = start_noon;
            while t <= today_noon {
                let k = format_local_day(t);
                let b = bucket_at(days_map, &k);
                merge_bucket(b);
                push_pt(
                    &mut series,
                    k.get(5..10).unwrap_or(&k).to_string(),
                    k,
                    b,
                    Some(local_day_start_ts(t)),
                );
                t += 86400;
            }
        } else {
            // Default: "today"
            let day = format_local_day(now);
            merge_bucket(bucket_at(days_map, &day));
            for h in 0..24 {
                let k = format!("{day} {h:02}");
                push_pt(&mut series, format!("{h:02}"), k.clone(), bucket_at(hours_map, &k), None);
            }
        }

        let mut dev_days_map: HashMap<String, Vec<Value>> = HashMap::new();
        for k in &dkeys {
            if let Some(b) = bucket_at(days_map, k) {
                for (ip, arr) in &b.dev {
                    let [du, dd, pu, pd] = *arr;
                    if du + dd + pu + pd > 0 {
                        dev_days_map.entry(ip.clone()).or_default().push(json!({
                            "day": k,
                            "du": du, "dd": dd, "pu": pu, "pd": pd,
                            "direct": du + dd, "proxy": pu + pd, "up": du + pu, "dn": dd + pd,
                            "total": du + dd + pu + pd,
                        }));
                    }
                }
            }
        }

        let tunnel_ing = self.tunnel_ingress_snapshot();
        let mut all_ips: HashSet<String> = agg_dev.keys().cloned().collect();
        if !is_hist {
            all_ips.extend(live.bps.keys().cloned());
            all_ips.extend(live.conns.keys().cloned());
            if let Some(m) = &live.direct_conns {
                all_ips.extend(m.keys().cloned());
            }
            if let Some(m) = &live.proxy_conns {
                all_ips.extend(m.keys().cloned());
            }
            // Always surface currently online WG/tunnel peers in Clients even at 0 B.
            for (tip, tp) in &tunnel_ing.peers {
                if tp.online {
                    all_ips.insert(tip.clone());
                }
            }
        }
        all_ips.extend(rule_by_ip.keys().cloned());

        let mut rows: Vec<(u64, u64, Value)> = Vec::new();
        let (mut tot_du, mut tot_dd, mut tot_pu, mut tot_pd) = (0u64, 0u64, 0u64, 0u64);
        let (mut tot_du_bps, mut tot_dd_bps, mut tot_pu_bps, mut tot_pd_bps) = (0u64, 0u64, 0u64, 0u64);
        let (mut tot_direct_conns, mut tot_proxy_conns) = (0u64, 0u64);

        for ip in all_ips {
            let a = agg_dev.get(&ip).copied().unwrap_or([0; 4]);
            let bp = if !is_hist {
                live.bps.get(&ip).and_then(|m| m.0.as_ref())
            } else {
                None
            };
            let (du_b, dd_b, pu_b, pd_b) = bp
                .map(|b| (b.du, b.dd, b.pu, b.pd))
                .unwrap_or((0, 0, 0, 0));
            let up_bps = du_b + pu_b;
            let dn_bps = dd_b + pd_b;
            let total = a[0] + a[1] + a[2] + a[3];

            tot_du += a[0];
            tot_dd += a[1];
            tot_pu += a[2];
            tot_pd += a[3];
            tot_du_bps += du_b;
            tot_dd_bps += dd_b;
            tot_pu_bps += pu_b;
            tot_pd_bps += pd_b;

            let dev = by_ip_dev.get(&ip).copied();
            let rule = rule_by_ip.get(&ip);
            let conns = if !is_hist {
                live.conns.get(&ip).copied().unwrap_or(0)
            } else {
                0
            };
            let (direct_conns, proxy_conns) = if !is_hist {
                let d = match &live.direct_conns {
                    Some(m) => m.get(&ip).map(|v| v.0).unwrap_or(0),
                    None => conns,
                };
                let p = match &live.proxy_conns {
                    Some(m) => m.get(&ip).map(|v| v.0).unwrap_or(0),
                    None => 0,
                };
                (d, p)
            } else {
                (0, 0)
            };
            tot_direct_conns = tot_direct_conns.saturating_add(direct_conns);
            tot_proxy_conns = tot_proxy_conns.saturating_add(proxy_conns);

            let raw_mac = dev
                .map(|d| d.mac.as_str())
                .filter(|m| !m.is_empty())
                .or_else(|| rule.and_then(|r| r.get("mac")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
                .or_else(|| ip_to_mac.get(&ip).map(|s| s.as_str()))
                .unwrap_or("");
            let mac = normalize_mac(raw_mac).unwrap_or_else(|| raw_mac.to_string());

            let ing_m = tunnel_ing.match_ip(&ip);
            let is_online = dev.map(|d| d.online).unwrap_or(false)
                || ing_m.as_ref().is_some_and(|m| m.online)
                || (up_bps + dn_bps > 0);

            let name = (!mac.is_empty())
                .then(|| names.get(&mac).cloned())
                .flatten()
                .or_else(|| {
                    dev.and_then(|d| {
                        if !d.host.is_empty() {
                            Some(d.host.clone())
                        } else if !d.vendor.is_empty() {
                            Some(d.vendor.clone())
                        } else {
                            None
                        }
                    })
                })
                .or_else(|| {
                    ing_m
                        .as_ref()
                        .filter(|m| !m.name.is_empty())
                        .map(|m| m.name.clone())
                })
                .or_else(|| {
                    rule.and_then(|r| r.get("note"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
                .unwrap_or_default();

            let row = json!({
                "ip": &ip,
                "mac": mac,
                "name": name,
                "online": is_online,
                "blocked": dev.map(|d| d.blocked).unwrap_or(false),
                "ingress": ing_m.as_ref().map(|m| m.ingress).unwrap_or(""),
                "ingress_tag": ing_m.as_ref().map(|m| m.tag).unwrap_or(""),
                "direct_up": a[0], "direct_dn": a[1], "proxy_up": a[2], "proxy_dn": a[3],
                "direct": a[0] + a[1], "proxy": a[2] + a[3], "up": a[0] + a[2], "dn": a[1] + a[3],
                "total": total,
                "up_bps": up_bps, "dn_bps": dn_bps,
                "direct_up_bps": du_b, "direct_dn_bps": dd_b,
                "proxy_up_bps": pu_b, "proxy_dn_bps": pd_b,
                "conns": conns,
                "direct_conns": direct_conns,
                "proxy_conns": proxy_conns,
                "ct_limit": val_u64(rule.and_then(|r| r.get("ct_limit"))),
                "ct_capped": live.capped.get(&ip).copied().unwrap_or(false),
                "days": dev_days_map.remove(&ip).unwrap_or_default(),
                "rule": rule.cloned(),
            });
            rows.push((total, up_bps + dn_bps, row));
        }

        rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let mut devices: Vec<Value> = rows.into_iter().map(|(_, _, v)| v).collect();
        if let Ok(mut resolver) = self.device_resolver.lock() {
            let now_inst = std::time::Instant::now();
            for dev in &mut devices {
                let mac = dev.get("mac").and_then(Value::as_str).unwrap_or("");
                let ip = dev.get("ip").and_then(Value::as_str).unwrap_or("");
                // Never clobber an existing IdentityMode::Ip or actively merged record by
                // re-observing from telemetry rows.
                let preserve_existing = zora_device_id::parse_ipv4(ip)
                    .ok()
                    .and_then(|v4| resolver.record_by_ipv4(v4))
                    .or_else(|| {
                        zora_device_id::parse_ipv6(ip)
                            .ok()
                            .and_then(|v6| resolver.record_by_ipv6(v6))
                    })
                    .is_some_and(|r| {
                        r.identity_mode == zora_device_id::IdentityMode::Ip
                            || resolver.active_merges().any(|m| {
                                resolver.canonical_id(&m.dst_id) == r.device_id
                                    || resolver.canonical_id(&m.src_id) == r.device_id
                            })
                    });
                if !preserve_existing && !mac.is_empty() && !ip.is_empty() {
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

        // Roll up merged device rows by canonical `device_id` so byte sums (dd+du+pd+pu),
        // bps, conns, and daily breakdowns are conserved exactly across merge and undo.
        let devices = rollup_merged_traffic_devices(devices);
        let active_hosts = devices
            .iter()
            .filter(|d| d.get("online").and_then(Value::as_bool).unwrap_or(false))
            .count();

        let lan_info = self.read_lan_info();
        let ct_count =
            read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_count")).unwrap_or(0);
        let direct_ct_count = if (!is_hist && live.direct_conns.is_some()) || tot_direct_conns > 0 {
            tot_direct_conns
        } else {
            ct_count
        };
        let proxy_ct_count = tot_proxy_conns;
        let totals = json!({
            "up_bps": tot_du_bps + tot_pu_bps,
            "dn_bps": tot_dd_bps + tot_pd_bps,
            "direct_up_bps": tot_du_bps,
            "direct_dn_bps": tot_dd_bps,
            "proxy_up_bps": tot_pu_bps,
            "proxy_dn_bps": tot_pd_bps,
            "direct_up": tot_du,
            "direct_dn": tot_dd,
            "proxy_up": tot_pu,
            "proxy_dn": tot_pd,
            "direct_bytes": tot_du + tot_dd,
            "proxy_bytes": tot_pu + tot_pd,
            "up_bytes": tot_du + tot_pu,
            "dn_bytes": tot_dd + tot_pd,
            "total_bytes": tot_du + tot_dd + tot_pu + tot_pd,
            "wan_rx": sum_wrx,
            "wan_tx": sum_wtx,
            "active_hosts": active_hosts,
            "ct_count": ct_count,
            "direct_ct_count": direct_ct_count,
            "proxy_ct_count": proxy_ct_count,
            "ct_max": read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_max")).unwrap_or(262144),
        });

        let live_ring = if !is_hist { live.ring } else { Vec::new() };
        let sample_sec = self.active_live_sample_sec();

        json!({
            "success": true,
            "running": true,
            "range": range,
            "day": day_sel,
            "start_at": start_at,
            "end_at": end_at,
            "start_ts": s_ts,
            "end_ts": e_ts,
            "ts": now,
            "sample_ts": live.ts,
            "sample_sec": sample_sec,
            "dt": live.dt,
            "dt_ms": live.dt_ms,
            "wan_dev": detect_wan_dev(),
            "lan_dev": lan_info.primary_dev,
            "lan_devs": lan_info.devs,
            "summary": &totals,
            "totals": totals,
            "daily": daily_rows,
            "devices": devices,
            "series": series,
            "live_ring": live_ring,
        })
    }

    // =========================================================================
    // 6. liveflows
    // =========================================================================
    pub(super) async fn rpc_liveflows(&self, params: &Value) -> Value {
        let limit = param_usize(params, "limit", 30).clamp(5, 60);
        let mode_raw = param_str(params, "mode", "all");
        let filter_mode = match mode_raw.as_str() {
            "proxy" | "direct" | "final" => mode_raw.as_str(),
            _ => "all",
        };
        let filter_ip = param_str(params, "ip", "").trim().to_string();
        let proto_raw = param_str(params, "proto", "").trim().to_ascii_lowercase();
        let filter_proto = if proto_raw == "all" {
            String::new()
        } else {
            proto_raw
        };
        let cache_key = format!("{limit}|{filter_mode}|{filter_ip}|{filter_proto}");

        self.snapshots
            .liveflows
            .get_or_refresh(&cache_key, || async {
                let engine_info = self.honk.detect_engine().await;
                Box::pin(self.build_liveflows(&engine_info, params)).await
            })
            .await
    }

    pub(crate) async fn build_liveflows(&self, engine_info: &ProxyEngineInfo, params: &Value) -> Value {
        let limit = param_usize(params, "limit", 30).clamp(5, 60);
        let mode_raw = param_str(params, "mode", "all");
        let filter_mode = match mode_raw.as_str() {
            "proxy" | "direct" | "final" => mode_raw.as_str(),
            _ => "all",
        };
        let filter_ip = param_str(params, "ip", "").trim().to_string();
        let proto_raw = param_str(params, "proto", "").trim().to_ascii_lowercase();
        let filter_proto = if proto_raw == "all" {
            String::new()
        } else {
            proto_raw
        };

        let lan_info = self.read_lan_info();
        let app_matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let dns_ips: HashMap<String, MaybeObj<DnsIpEntrySlim>> =
            read_json_typed(&self.tmp_path("zora-dns-ips.json")).unwrap_or_default();
        let devs = self.collect_devices_readonly();
        let mut dev_by_ip: HashMap<String, String> = HashMap::new();
        for d in &devs {
            let name = if !d.host.is_empty() {
                d.host.clone()
            } else {
                d.vendor.clone()
            };
            if !d.ip.is_empty() {
                dev_by_ip.insert(d.ip.clone(), name.clone());
            }
            for ip6 in &d.ipv6 {
                let norm6 = LanInfo::normalize_ip(ip6);
                if !norm6.is_empty() {
                    dev_by_ip.entry(norm6).or_insert_with(|| name.clone());
                }
            }
        }

        // Priority: honk domain -> live eBPF DNS cache -> /tmp/zora-dns-ips.json
        let resolve_dom = |dom_raw: &str, dip: &str| -> String {
            if !dom_raw.is_empty() {
                return dom_raw.to_string();
            }
            if !dip.is_empty() {
                if let Some(sample) = self.ebpf.dns_lookup(dip) {
                    if !sample.host.is_empty() {
                        return sample.host;
                    }
                }
                if let Some(h) = dns_ips
                    .get(dip)
                    .and_then(|e| e.0.as_ref())
                    .map(|e| e.h.as_str())
                    .filter(|s| !s.is_empty())
                {
                    return h.to_string();
                }
            }
            String::new()
        };

        let mut seen_dedup = ProxyFlowDedup::default();
        let mut total_active = 0usize;
        let mut filtered: Vec<FlowItem> = Vec::new();

        let mut push_flow = |item: FlowItem| {
            total_active += 1;
            let pass = match filter_mode {
                "proxy" => !item.is_direct,
                "direct" => item.is_direct,
                "final" => item.is_final,
                _ => true,
            };
            if !pass {
                return;
            }
            if !filter_ip.is_empty() && item.src_ip != filter_ip && item.dst_ip != filter_ip {
                return;
            }
            if !filter_proto.is_empty()
                && !crate::ringlog::matches_proto_filter(
                    &item.network,
                    item.dst_port,
                    &filter_proto,
                )
            {
                return;
            }
            filtered.push(item);
        };

        if engine_info.engine != "none" {
            let mut conns = self.honk.fetch_connections(engine_info).await;
            let need_group_fallback = conns
                .iter()
                .any(|c| !c.is_direct && c.node.is_empty() && !c.outbound.is_empty());
            if need_group_fallback {
                let (_, _, group_now) = self.honk.fetch_nodes_and_groups(engine_info).await;
                if !group_now.is_empty() {
                    let group_now_ci: HashMap<String, &str> = group_now
                        .iter()
                        .map(|(k, v)| (k.to_lowercase(), v.as_str()))
                        .collect();
                    for c in &mut conns {
                        if !c.is_direct && c.node.is_empty() && !c.outbound.is_empty() {
                            if let Some(leaf) = group_now
                                .get(&c.outbound)
                                .map(String::as_str)
                                .or_else(|| group_now_ci.get(&c.outbound.to_lowercase()).copied())
                            {
                                if !leaf.is_empty() {
                                    c.node = leaf.to_string();
                                }
                            }
                        }
                    }
                }
            }
            let tunnel_ing = self.tunnel_ingress_snapshot();
            for c in conns {
                let src_ip = LanInfo::normalize_ip(&c.src_ip);
                let dst_ip = LanInfo::normalize_ip(&c.dst_ip);
                let is_lan_src = lan_info.is_lan_client(&src_ip);
                let ing_m = if is_lan_src {
                    None
                } else {
                    tunnel_ing.match_ip(&src_ip)
                };
                if !is_lan_src
                    && ing_m
                        .as_ref()
                        .is_none_or(|m| m.is_local_endpoint && is_private_or_special_ip(&dst_ip))
                {
                    continue;
                }
                seen_dedup.insert_proxy_flow(&c.network, &src_ip, c.src_port, &dst_ip, c.dst_port);
                let domain = resolve_dom(&c.domain, &dst_ip);
                let app = app_matcher.match_flow(&domain, &dst_ip).to_string();
                let dev_name = dev_by_ip
                    .get(&src_ip)
                    .cloned()
                    .or_else(|| ing_m.as_ref().filter(|m| !m.name.is_empty()).map(|m| m.name.clone()))
                    .unwrap_or_default();
                let is_direct = c.is_direct
                    || is_non_proxy_ob(&c.outbound)
                    || (!c.node.is_empty() && is_non_proxy_ob(&c.node));
                push_flow(FlowItem {
                    src_ip,
                    src_port: c.src_port,
                    dst_ip,
                    dst_port: c.dst_port,
                    network: c.network,
                    domain,
                    app,
                    outbound: c.outbound,
                    node: c.node,
                    up: c.up,
                    dn: c.dn,
                    up_bps: 0,
                    dn_bps: 0,
                    is_direct,
                    is_final: c.is_final,
                    dev_name,
                });
            }
        }

        let tunnel_ing_ct = self.tunnel_ingress_snapshot();
        for ct in read_conntrack_entries(&self.cfg.conntrack_path) {
            let orig_src = LanInfo::normalize_ip(&ct.orig_src);
            let orig_dst = LanInfo::normalize_ip(&ct.orig_dst);
            let rep_src = LanInfo::normalize_ip(&ct.rep_src);
            let (lan_ip, rem_ip, is_in, wan_flip, ob_label) = if lan_info.is_lan_client(&orig_src)
                && !is_private_or_special_ip(&orig_dst)
                && !lan_info.is_lan_client(&orig_dst)
            {
                if is_local_redirect_dnat(&rep_src) {
                    continue;
                }
                (orig_src, orig_dst, false, false, "direct")
            } else if lan_info.is_lan_client(&rep_src)
                && !is_private_or_special_ip(&orig_src)
                && !lan_info.is_lan_client(&orig_src)
            {
                (rep_src, orig_src, true, false, "direct")
            } else if let Some(t) = tunnel_ing_ct.classify_conntrack(
                &orig_src,
                &orig_dst,
                &rep_src,
                &lan_info.primary_ip,
            ) {
                t
            } else {
                continue;
            };
            let (lport, rport) = if is_in {
                (ct.orig_dport, ct.orig_sport)
            } else {
                (ct.orig_sport, ct.orig_dport)
            };
            if !seen_dedup.insert_conntrack_if_new(&ct.proto, &lan_ip, lport, &rem_ip, rport) {
                continue;
            }
            let effective_in = is_in ^ wan_flip;
            let (up, dn) = if effective_in {
                (ct.rep_bytes, ct.orig_bytes)
            } else {
                (ct.orig_bytes, ct.rep_bytes)
            };
            let domain = resolve_dom("", &rem_ip);
            let app = app_matcher.match_flow(&domain, &rem_ip).to_string();
            let dev_name = dev_by_ip
                .get(&lan_ip)
                .cloned()
                .or_else(|| {
                    tunnel_ing_ct
                        .match_ip(&lan_ip)
                        .filter(|m| !m.name.is_empty())
                        .map(|m| m.name)
                })
                .unwrap_or_default();
            push_flow(FlowItem {
                src_ip: lan_ip,
                src_port: lport,
                dst_ip: rem_ip,
                dst_port: rport,
                network: ct.proto,
                domain,
                app,
                outbound: ob_label.to_string(),
                node: String::new(),
                up,
                dn,
                up_bps: 0,
                dn_bps: 0,
                is_direct: true,
                is_final: false,
                dev_name,
            });
        }

        // Compute fallback up_bps / dn_bps deltas across consecutive sightings, then prefer
        // fresh unified 2s honkpoll rates (same dt as trafficlive) whenever available.
        self.flow_rates.update_batch(&mut filtered);
        let mono_now = self.mono_secs();
        let fresh_rates_2s: HashMap<String, FlowRate2s> = {
            let guard = self
                .flow_rates_2s
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard
                .iter()
                .filter(|(_, r)| {
                    r.ts > 0 && mono_now >= r.ts && mono_now - r.ts <= FLOW_RATE_2S_FRESH_SEC
                })
                .map(|(k, &r)| (k.clone(), r))
                .collect()
        };
        if !fresh_rates_2s.is_empty() {
            for f in &mut filtered {
                let k4 = flow_4tuple_key(&f.src_ip, f.src_port, &f.dst_ip, f.dst_port);
                if let Some(r) = fresh_rates_2s.get(&k4) {
                    f.up_bps = r.up_bps;
                    f.dn_bps = r.dn_bps;
                }
            }
        }

        filtered.sort_by(|a, b| {
            let ra = a.up_bps.saturating_add(a.dn_bps);
            let rb = b.up_bps.saturating_add(b.dn_bps);
            rb.cmp(&ra).then_with(|| {
                b.up.saturating_add(b.dn)
                    .cmp(&a.up.saturating_add(a.dn))
            })
        });

        let matched = filtered.len();
        filtered.truncate(limit);

        // Apply GeoIP strictly AFTER Top-N truncation (control-plane only).
        let mut geo_memo: HashMap<String, String> = HashMap::new();
        let tunnel_ing_out = self.tunnel_ingress_snapshot();
        let flows: Vec<Value> = filtered
            .into_iter()
            .map(|f| {
                let ing_m = tunnel_ing_out.match_ip(&f.src_ip);
                let dev_name = if !f.dev_name.is_empty() {
                    f.dev_name
                } else {
                    ing_m
                        .as_ref()
                        .filter(|m| !m.name.is_empty())
                        .map(|m| m.name.clone())
                        .unwrap_or_default()
                };
                let dst_geo = if !f.dst_ip.is_empty() && !is_private_or_special_ip(&f.dst_ip) {
                    geo_memo
                        .entry(f.dst_ip.clone())
                        .or_insert_with(|| self.geoip.short(&f.dst_ip))
                        .clone()
                } else {
                    String::new()
                };
                json!({
                    "src_ip": f.src_ip,
                    "src_port": f.src_port,
                    "dst_ip": f.dst_ip,
                    "dst_port": f.dst_port,
                    "network": f.network,
                    "domain": f.domain,
                    "outbound": f.outbound,
                    "node": f.node,
                    "up": f.up,
                    "dn": f.dn,
                    "bytes": f.up + f.dn,
                    "up_bps": f.up_bps,
                    "dn_bps": f.dn_bps,
                    "is_direct": f.is_direct,
                    "is_final": f.is_final,
                    "kind": if f.is_direct { "direct" } else { "proxy" },
                    "app": f.app,
                    "dev_name": dev_name,
                    "dst_geo": dst_geo,
                    "ingress": ing_m.as_ref().map(|m| m.ingress).unwrap_or(""),
                    "ingress_tag": ing_m.as_ref().map(|m| m.tag).unwrap_or(""),
                })
            })
            .collect();

        let proxy_active = engine_info.engine != "none";
        json!({
            "success": true,
            "running": true,
            "flows": flows,
            "mode": if proxy_active { "4way" } else { "direct_only" },
            "engine": &engine_info.engine,
            "engine_label": &engine_info.label,
            "total_active": total_active,
            "matched": matched,
        })
    }

    // =========================================================================
    // 7. proxymap
    // =========================================================================
    pub(super) async fn rpc_proxymap(&self) -> Value {
        self.snapshots
            .proxymap
            .get_or_refresh(|| async {
                let engine_info = self.honk.detect_engine().await;
                let caps = self.build_capabilities(&engine_info).await;
                self.build_proxymap(&engine_info, &caps).await
            })
            .await
    }

    pub(crate) async fn build_proxymap(&self, engine_info: &ProxyEngineInfo, caps: &Value) -> Value {
        let now = now_unix_secs();
        let wp = self.build_wanpulse(caps);
        let wan_ip = wp.get("wan_ip").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let wan_ip6 = wp.get("wan_ip6").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let (hub_cc, hub_prov, hub_city, hub_isp) = if !wan_ip.is_empty() {
            self.geoip
                .fields(&wan_ip)
                .map(|f| (f.cc, f.province, f.city, f.isp))
                .unwrap_or_default()
        } else {
            Default::default()
        };
        let latest = wp.get("latest").cloned().unwrap_or_else(|| json!({}));
        let mut hub = json!({
            "wan_dev": wp.get("wan_dev").and_then(|v| v.as_str()).unwrap_or(""),
            "wan_up": wp.get("wan_up").and_then(|v| v.as_bool()).unwrap_or(false),
            "wan_ip": &wan_ip,
            "wan_ip6": &wan_ip6,
            "cn_ms": latest.get("cn_ms"),
            "dns_ms": latest.get("dns_ms"),
            "proxy_ms": latest.get("proxy_ms"),
            "loss_pct": wp.get("loss_pct").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "cc": hub_cc,
            "province": hub_prov,
            "city": hub_city,
            "isp": hub_isp,
        });
        if !wan_ip6.is_empty() {
            if let Some(m) = hub.as_object_mut() {
                m.insert("wan_ip6_geo".to_string(), json!(self.geoip.short(&wan_ip6)));
            }
        }

        let tp_raw = self
            .cache
            .load_object_or_empty(&self.state_path("trusted_proxies.json"));
        let mut trusted_proxies = Vec::new();
        if let Some(obj) = tp_raw.as_object() {
            let mut ips: Vec<&String> = obj.keys().collect();
            ips.sort();
            for ip in ips {
                let (cc, city, isp) = self
                    .geoip
                    .fields(ip)
                    .map(|f| (f.cc, f.city, f.isp))
                    .unwrap_or_default();
                trusted_proxies.push(json!({ "ip": ip, "cc": cc, "city": city, "isp": isp }));
            }
        }

        let (wg_raw, tunnels_raw, (health_map, health_nodes, group_now), conns) = tokio::join!(
            self.rpc_wgget(),
            self.rpc_tunnelsget(),
            self.honk.fetch_nodes_and_groups(engine_info),
            self.honk.fetch_connections(engine_info),
        );

        let wg_ok = wg_raw.get("success").and_then(|v| v.as_bool()).unwrap_or(false)
            && !wg_raw.get("disabled").and_then(|v| v.as_bool()).unwrap_or(false);
        let wg_peers = wg_raw
            .get("peers")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let wg_info = json!({
            "available": caps.get("wg_home").and_then(|v| v.as_bool()).unwrap_or(false),
            "running": wg_ok && wg_raw.get("service_running").and_then(|v| v.as_bool()).unwrap_or(false),
            "listening": wg_ok && wg_raw.get("listening").and_then(|v| v.as_bool()).unwrap_or(false),
            "engine": wg_raw.get("engine").and_then(|v| v.as_str()).unwrap_or(""),
            "interface": wg_raw.get("interface").and_then(|v| v.as_str()).unwrap_or(""),
            "version": wg_raw.get("version").and_then(|v| v.as_str()).unwrap_or(""),
            "endpoint_host": wg_raw.get("endpoint_host").and_then(|v| v.as_str()).unwrap_or(""),
            "listen_port": wg_raw.get("listen_port").and_then(|v| v.as_u64()).unwrap_or(0),
            "addresses": wg_raw.get("addresses").cloned().unwrap_or_else(|| json!([])),
            "server_public_key": wg_raw.get("server_public_key").and_then(|v| v.as_str()).unwrap_or(""),
            "mtu": wg_raw.get("mtu"),
            "peer_count": wg_peers.len(),
            "online_peers": wg_raw.get("online_peers").and_then(|v| v.as_u64()).unwrap_or(0),
            "peers": wg_peers,
        });

        let ir = self.build_ingressradar();
        let pl = self.build_proxyledger_with_live(
            engine_info,
            caps,
            "total",
            false,
            &health_map,
            &group_now,
        );

        let mut pl_node_map: HashMap<String, &Value> = HashMap::new();
        if let Some(arr) = pl.get("nodes").and_then(|v| v.as_array()) {
            for n in arr {
                if let Some(name) = n.get("name").and_then(|v| v.as_str()) {
                    if !name.is_empty() {
                        pl_node_map.insert(name.to_string(), n);
                    }
                }
            }
        }

        let mut node_groups: HashMap<String, HashSet<String>> = HashMap::new();
        if let Some(arr) = pl.get("hosts").and_then(|v| v.as_array()) {
            for h in arr {
                let n = h.get("node").and_then(|v| v.as_str()).unwrap_or("");
                let g = h.get("group").and_then(|v| v.as_str()).unwrap_or("");
                if !n.is_empty() && !g.is_empty() {
                    node_groups
                        .entry(n.to_string())
                        .or_default()
                        .insert(g.to_string());
                }
            }
        }
        let mut live_node: HashMap<String, (usize, u64, HashMap<String, u64>)> = HashMap::new();
        let mut direct_reg_map: HashMap<String, (usize, HashMap<String, u64>)> = HashMap::new();
        let (mut active_proxy_flows, mut active_direct_flows) = (0usize, 0usize);

        for f in &conns {
            let fbytes = f.up + f.dn;
            if f.is_direct {
                active_direct_flows += 1;
                let mut dcc = self
                    .geoip
                    .fields(&f.dst_ip)
                    .map(|g| g.cc)
                    .unwrap_or_default();
                if dcc.is_empty() && !f.dst_ip.is_empty() && !is_private_or_special_ip(&f.dst_ip) {
                    dcc = "UN".to_string();
                }
                if !dcc.is_empty() {
                    let dr = direct_reg_map.entry(dcc).or_insert_with(|| (0, HashMap::new()));
                    dr.0 += 1;
                    let hname = if !f.domain.is_empty() {
                        &f.domain
                    } else {
                        &f.dst_ip
                    };
                    if !hname.is_empty() {
                        *dr.1.entry(hname.clone()).or_insert(0) += fbytes.max(1);
                    }
                }
            } else {
                active_proxy_flows += 1;
                let nname = if !f.node.is_empty() {
                    &f.node
                } else {
                    &f.outbound
                };
                if !nname.is_empty() {
                    let lv = live_node
                        .entry(nname.clone())
                        .or_insert_with(|| (0, 0, HashMap::new()));
                    lv.0 += 1;
                    lv.1 += fbytes;
                    if !f.domain.is_empty() {
                        *lv.2.entry(f.domain.clone()).or_insert(0) += fbytes.max(1);
                    }
                    if !f.outbound.is_empty() {
                        node_groups
                            .entry(nname.clone())
                            .or_default()
                            .insert(f.outbound.clone());
                    }
                }
            }
        }

        let mut cand_names = Vec::new();
        let mut seen_names = HashSet::new();
        for name in live_node
            .keys()
            .cloned()
            .chain(pl_node_map.keys().cloned())
            .chain(health_nodes.iter().map(|n| n.name.clone()))
        {
            if !name.is_empty() && seen_names.insert(name.clone()) {
                cand_names.push(name);
            }
        }

        let has_health_catalog = !health_nodes.is_empty();
        let mut egress_nodes: Vec<Value> = Vec::new();
        let mut total_proxy_bytes = 0u64;
        for name in cand_names {
            let lv = live_node.get(&name);
            let pn = pl_node_map.get(&name).copied();
            let hm = health_map.get(&name);
            let has_health = hm
                .map(|h| {
                    h.latency_ms.is_some()
                        || h.state.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                })
                .unwrap_or(false);
            let include = lv.is_some() || pn.is_some() || has_health || (hm.is_some() && has_health_catalog);
            let tot_b = pn.and_then(|v| v.get("bytes")).and_then(|v| v.as_u64()).unwrap_or(0);
            let act_f = lv.map(|x| x.0).unwrap_or(0);
            if !include || (is_info_pseudo_node(&name) && tot_b == 0 && act_f == 0) {
                continue;
            }
            total_proxy_bytes = total_proxy_bytes.saturating_add(tot_b);

            let mut grps: Vec<String> = node_groups
                .get(&name)
                .map(|s| s.iter().cloned().collect())
                .unwrap_or_default();
            grps.sort();

            let mut merged_hosts: HashMap<String, u64> = HashMap::new();
            if let Some(arr) = pn.and_then(|v| v.get("top_hosts")).and_then(|v| v.as_array()) {
                for th in arr {
                    if let Some(h) = th.get("host").and_then(|v| v.as_str()) {
                        if !h.is_empty() {
                            *merged_hosts.entry(h.to_string()).or_insert(0) +=
                                val_u64(th.get("bytes"));
                        }
                    }
                }
            }
            if let Some((_, _, lhosts)) = lv {
                for (dh, db) in lhosts {
                    merged_hosts.entry(dh.clone()).or_insert(*db);
                }
            }

            egress_nodes.push(json!({
                "name": &name,
                "cc": infer_node_cc(&name),
                "protocol": hm.and_then(|h| h.protocol.clone()),
                "latency_ms": hm.and_then(|h| h.latency_ms),
                "state": hm.and_then(|h| h.state.clone()),
                "active_flows": act_f,
                "live_bytes": lv.map(|x| x.1).unwrap_or(0),
                "total_bytes": tot_b,
                "effective_bytes": pn.and_then(|v| v.get("effective_bytes")).and_then(|v| v.as_u64()).unwrap_or(0),
                "mult": pn.and_then(|v| v.get("mult")).and_then(|v| v.as_f64()).unwrap_or(1.0),
                "groups": grps,
                "top_hosts": top_hosts_json(&merged_hosts, 5),
            }));
        }
        if total_proxy_bytes == 0 {
            if let Some(groups) = pl.get("groups").and_then(|v| v.as_array()) {
                for g in groups {
                    total_proxy_bytes = total_proxy_bytes.saturating_add(val_u64(g.get("bytes")));
                }
            }
        }

        egress_nodes.sort_by(|a, b| {
            val_u64(b.get("active_flows"))
                .cmp(&val_u64(a.get("active_flows")))
                .then_with(|| val_u64(b.get("live_bytes")).cmp(&val_u64(a.get("live_bytes"))))
                .then_with(|| val_u64(b.get("total_bytes")).cmp(&val_u64(a.get("total_bytes"))))
                .then_with(|| {
                    a.get("name")
                        .and_then(|v| v.as_str())
                        .cmp(&b.get("name").and_then(|v| v.as_str()))
                })
        });

        type RegionAgg = (usize, usize, u64, Option<f64>, Vec<String>, HashMap<String, u64>);
        let mut reg_map: HashMap<String, RegionAgg> = HashMap::new();
        for n in &egress_nodes {
            let cc_raw = n.get("cc").and_then(|v| v.as_str()).unwrap_or("");
            let rcc = if cc_raw.is_empty() { "UN" } else { cc_raw }.to_string();
            let r = reg_map
                .entry(rcc)
                .or_insert_with(|| (0, 0, 0, None, Vec::new(), HashMap::new()));
            r.0 += 1;
            r.1 += val_u64(n.get("active_flows")) as usize;
            r.2 += val_u64(n.get("total_bytes"));
            if let Some(lat) = n.get("latency_ms").and_then(|v| v.as_f64()) {
                r.3 = Some(r.3.map(|prev| prev.min(lat)).unwrap_or(lat));
            }
            if let Some(name) = n.get("name").and_then(|v| v.as_str()) {
                r.4.push(name.to_string());
            }
            if let Some(ths) = n.get("top_hosts").and_then(|v| v.as_array()) {
                for th in ths {
                    if let Some(h) = th.get("host").and_then(|v| v.as_str()) {
                        *r.5.entry(h.to_string()).or_insert(0) += val_u64(th.get("bytes"));
                    }
                }
            }
        }
        let mut egress_regions: Vec<Value> = reg_map
            .into_iter()
            .map(|(cc, (nc, af, tb, min_lat, nodes, rhosts))| {
                json!({
                    "cc": cc,
                    "kind": "proxy",
                    "node_count": nc,
                    "active_flows": af,
                    "total_bytes": tb,
                    "min_latency_ms": min_lat,
                    "nodes": nodes,
                    "top_hosts": top_hosts_json(&rhosts, 5),
                })
            })
            .collect();
        egress_regions.sort_by(|a, b| {
            val_u64(b.get("active_flows"))
                .cmp(&val_u64(a.get("active_flows")))
                .then_with(|| val_u64(b.get("total_bytes")).cmp(&val_u64(a.get("total_bytes"))))
                .then_with(|| {
                    a.get("cc")
                        .and_then(|v| v.as_str())
                        .cmp(&b.get("cc").and_then(|v| v.as_str()))
                })
        });

        let mut direct_regions: Vec<Value> = direct_reg_map
            .into_iter()
            .map(|(cc, (af, hosts))| {
                let sample_hosts: Vec<String> = top_hosts_pairs(&hosts, 5)
                    .into_iter()
                    .map(|(h, _)| h)
                    .collect();
                json!({ "cc": cc, "active_flows": af, "sample_hosts": sample_hosts })
            })
            .collect();
        direct_regions.sort_by(|a, b| {
            val_u64(b.get("active_flows"))
                .cmp(&val_u64(a.get("active_flows")))
                .then_with(|| {
                    a.get("cc")
                        .and_then(|v| v.as_str())
                        .cmp(&b.get("cc").and_then(|v| v.as_str()))
                })
        });

        let ingresses = tunnels_raw
            .get("providers")
            .cloned()
            .unwrap_or_else(|| json!([]));

        json!({
            "success": true,
            "running": true,
            "ts": now,
            "engine": &engine_info.engine,
            "engine_label": &engine_info.label,
            "hub": hub,
            "trusted_proxies": trusted_proxies,
            "lucky": caps.get("lucky").and_then(|v| v.as_bool()).unwrap_or(false),
            "wg": wg_info,
            "ingresses": ingresses,
            "attack_countries": ir.get("countries").cloned().unwrap_or_else(|| json!([])),
            "fail_24h": ir.get("fail_24h").and_then(|v| v.as_u64()).unwrap_or(0),
            "auto_24h": ir.get("auto_24h").and_then(|v| v.as_u64()).unwrap_or(0),
            "realip_ok": ir.get("realip_ok").and_then(|v| v.as_bool()).unwrap_or(true),
            "egress_nodes": egress_nodes,
            "egress_regions": egress_regions,
            "group_now": group_now,
            "direct_egress": {
                "active_flows": active_direct_flows,
                "cn_ms": latest.get("cn_ms"),
                "regions": direct_regions,
            },
            "active_proxy_flows": active_proxy_flows,
            "active_direct_flows": active_direct_flows,
            "total_proxy_bytes": total_proxy_bytes,
        })
    }

    pub(crate) fn build_wanpulse(&self, caps: &Value) -> Value {
        let now = now_unix_secs();
        let doc = self
            .cache
            .load(&self.tmp_path("zora-wan-pulse.json"))
            .or_else(|| self.cache.load(&self.state_path("wan_pulse.json")))
            .unwrap_or_else(|| Arc::new(json!({})));
        let mut out = doc
            .as_object()
            .cloned()
            .unwrap_or_default();
        out.remove("dirty");
        out.remove("last_flush");
        out.remove("last_q11_drops");

        let wan_ip = out
            .get("wan_ip")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let wan_ip6 = out
            .get("wan_ip6")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        out.insert("wan_ip_geo".to_string(), json!(self.geoip.short(&wan_ip)));
        out.insert("wan_ip6_geo".to_string(), json!(self.geoip.short(&wan_ip6)));
        out.entry("samples".to_string()).or_insert_with(|| json!([]));
        out.entry("hourly".to_string()).or_insert_with(|| json!([]));
        out.entry("ip_changes".to_string()).or_insert_with(|| json!([]));
        out.entry("ts".to_string()).or_insert_with(|| json!(now));
        out.insert(
            "proxy_active".to_string(),
            json!(caps.get("proxy_active").and_then(|v| v.as_bool()).unwrap_or(false)),
        );
        out.insert(
            "proxy_label".to_string(),
            caps.get("proxy_label").cloned().unwrap_or_else(|| json!("未启用")),
        );
        out.insert(
            "qosmate".to_string(),
            json!(caps.get("qosmate").and_then(|v| v.as_bool()).unwrap_or(false)),
        );
        out.insert("success".to_string(), json!(true));
        out.insert("running".to_string(), json!(true));
        Value::Object(out)
    }

    pub(crate) fn build_ingressradar(&self) -> Value {
        let now = now_unix_secs();
        let cutoff = now.saturating_sub(86400);
        let devs = self.collect_devices_readonly();
        let mut dev_by_mac: HashMap<String, &DeviceRow> = HashMap::new();
        for d in &devs {
            dev_by_mac.insert(d.mac.clone(), d);
        }
        let known = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let oui_cache = self
            .cache
            .load_object_or_empty(&self.state_path("oui_cache.json"));
        let pending_doc = self
            .cache
            .load_object_or_empty(&self.state_path("pending.json"));

        let mut pending = Vec::new();
        if let Some(m) = pending_doc.as_object() {
            for (mac, meta) in m {
                let ml = mac.to_ascii_lowercase();
                if known.get(&ml).is_some() || !meta.is_object() {
                    continue;
                }
                let dv = dev_by_mac.get(&ml).copied();
                let oui_v = oui_cache
                    .get(ml.get(0..8).unwrap_or(""))
                    .and_then(|e| e.get("v").and_then(|v| v.as_str()).or_else(|| e.as_str()))
                    .unwrap_or("");
                pending.push(json!({
                    "mac": ml,
                    "ip": dv.map(|d| d.ip.as_str()).filter(|s| !s.is_empty()).unwrap_or_else(|| meta.get("ip").and_then(|v| v.as_str()).unwrap_or("")),
                    "host": dv.map(|d| d.host.as_str()).filter(|s| !s.is_empty()).unwrap_or_else(|| meta.get("host").and_then(|v| v.as_str()).unwrap_or("")),
                    "vendor": dv.map(|d| d.vendor.as_str()).filter(|s| !s.is_empty()).unwrap_or(oui_v),
                    "first": val_u64(meta.get("first")),
                    "online": dv.map(|d| d.online).unwrap_or(false),
                }));
            }
        }
        pending.sort_by_key(|a| Reverse(val_u64(a.get("first"))));

        let mut fail_24h = 0usize;
        let mut cc_counts: HashMap<String, usize> = HashMap::new();
        if let Ok(file) = fs::File::open(self.login_log_read_path()) {
            let mut reader = BufReader::with_capacity(16 * 1024, file);
            let mut buf = Vec::with_capacity(256);
            loop {
                buf.clear();
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let line = String::from_utf8_lossy(&buf);
                        let trimmed = line.trim_end_matches(['\r', '\n']);
                        let mut parts = trimmed.split('|');
                        let Some(ts) = parts.next().and_then(|s| s.parse::<u64>().ok()) else {
                            continue;
                        };
                        let _kind = parts.next();
                        let result = parts.next().unwrap_or("");
                        let ip = parts.next().unwrap_or("");
                        if result == "failure" && ts >= cutoff {
                            fail_24h += 1;
                            if !ip.is_empty() {
                                if let Some(f) = self.geoip.fields(ip) {
                                    if !f.cc.is_empty() {
                                        *cc_counts.entry(f.cc).or_insert(0) += 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        let mut cc_arr: Vec<(String, usize)> = cc_counts.into_iter().collect();
        cc_arr.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let countries: Vec<Value> = cc_arr
            .into_iter()
            .take(8)
            .map(|(cc, count)| json!({ "cc": cc, "count": count }))
            .collect();

        let ips_summary = self
            .summaries
            .blocked_ips_summary(&self.state_path("blocked_ips.json"));
        let auto_24h = ips_summary.active_auto_since(now, cutoff);
        let active_blocks = ips_summary.active_non_feed_blocks(now);
        let feed_rules = ips_summary.active_feed_rules(now);
        let block_arr: Vec<Value> = ips_summary
            .recent_non_feed
            .iter()
            .filter(|b| !matches!(b.expires, Some(exp) if exp > 0 && exp <= now))
            .map(|b| {
                let cc = self.geoip.fields(&b.ip).map(|f| f.cc).unwrap_or_default();
                json!({
                    "ip": &b.ip,
                    "note": &b.note,
                    "source": &b.source,
                    "ts": b.ts,
                    "expires": b.expires,
                    "cc": cc,
                })
            })
            .collect();

        let patched = read_string_bounded(&self.cfg.dispatcher_uc_path, 256 * 1024)
            .map(|s| s.contains("zora-realip"))
            .unwrap_or(false);
        let has_proxy = self
            .cache
            .load_object_or_empty(&self.state_path("trusted_proxies.json"))
            .as_object()
            .map(|m| !m.is_empty())
            .unwrap_or(false);

        json!({
            "success": true,
            "running": true,
            "countries": countries,
            "recent_blocks": block_arr,
            "pending": pending,
            "active_blocks": active_blocks,
            "feed_rules": feed_rules,
            "fail_24h": fail_24h,
            "auto_24h": auto_24h,
            "realip_ok": patched || !has_proxy,
        })
    }

    pub(crate) fn build_dnsradar(&self, caps: &Value) -> Value {
        let feat = caps.get("features").cloned().unwrap_or_else(|| self.load_features());
        if !self.feature_enabled(&feat, "dns_radar") {
            return json!({
                "success": true,
                "running": true,
                "feature_enabled": false,
                "domain_log": false,
                "range": "24h",
                "hits": [],
                "top_domains": [],
                "hit_count": 0,
                "top_clients": [],
                "series": [],
                "dns_learn_active": false,
                "dns_learn_reason": "DNS 命中雷达已在功能模块中关闭",
                "learned_count": 0,
                "samples": [],
                "dnssec_proxy": false,
            });
        }

        let dh = self.build_domainhits_doc(40, "24h", now_unix_secs());
        let mut hits = dh
            .get("hits")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        // Build IP -> client label map so modules_snapshot matches rpc_dnsradar client attribution.
        let devs: Vec<DeviceRow> = self.collect_devices_readonly();
        let mut dev_by_ip: HashMap<String, String> = HashMap::with_capacity(devs.len());
        for d in &devs {
            let label = if !d.host.is_empty() {
                &d.host
            } else if !d.name.is_empty() {
                &d.name
            } else {
                &d.vendor
            };
            if label.is_empty() {
                continue;
            }
            if !d.ip.is_empty() {
                dev_by_ip
                    .entry(d.ip.clone())
                    .or_insert_with(|| label.to_string());
            }
            for ip6 in &d.ipv6 {
                if !ip6.is_empty() {
                    dev_by_ip
                        .entry(ip6.clone())
                        .or_insert_with(|| label.to_string());
                }
            }
        }

        for h in &mut hits {
            if let Some(obj) = h.as_object_mut() {
                if let Some(name) = obj
                    .get("ip")
                    .and_then(Value::as_str)
                    .and_then(|ip| dev_by_ip.get(ip))
                {
                    obj.insert("name".to_string(), Value::String(name.clone()));
                }
            }
        }

        let dh_clients = dh
            .get("top_clients")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut top_clients: Vec<Value> = Vec::with_capacity(10);
        if !dh_clients.is_empty() {
            for c in dh_clients.into_iter().take(10) {
                let ip = c.get("ip").and_then(Value::as_str).unwrap_or("").to_string();
                let count = val_u64(c.get("count"));
                let name = dev_by_ip.get(&ip).cloned().unwrap_or_default();
                top_clients.push(json!({ "ip": ip, "count": count, "name": name }));
            }
        } else {
            let mut cli_map: HashMap<String, u64> = HashMap::new();
            for h in &hits {
                if let Some(ip) = h.get("ip").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    *cli_map.entry(ip.to_string()).or_insert(0) += 1;
                }
            }
            let mut arr: Vec<(String, u64)> = cli_map.into_iter().collect();
            arr.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            for (ip, count) in arr.into_iter().take(10) {
                let name = dev_by_ip.get(&ip).cloned().unwrap_or_default();
                top_clients.push(json!({ "ip": ip, "count": count, "name": name }));
            }
        }

        let dns_ips: HashMap<String, MaybeObj<DnsIpEntrySlim>> =
            read_json_typed(&self.tmp_path("zora-dns-ips.json")).unwrap_or_default();
        let mut learned: Vec<(u64, String, String, String)> = Vec::with_capacity(dns_ips.len() + 30);
        for (ip, e_maybe) in dns_ips {
            let (ts, host, app) = match e_maybe.0 {
                Some(e) => (e.t, e.h, e.a),
                None => (0, String::new(), String::new()),
            };
            learned.push((ts, ip, host, app));
        }
        // Merge in-memory eBPF DNS samples too
        for s in self.ebpf.dns_snapshot(30) {
            learned.push((s.ts, s.ip, s.host, String::new()));
        }
        let learned_count = learned.len();
        learned.sort_by_key(|a| Reverse(a.0));
        learned.truncate(15);

        let samples: Vec<Value> = learned
            .into_iter()
            .map(|(ts, ip, host, app)| {
                let geo = self.geoip.short(&ip);
                json!({ "ip": ip, "host": host, "app": app, "ts": ts, "geo": geo })
            })
            .collect();

        let hit_count = dh
            .get("count")
            .and_then(Value::as_u64)
            .unwrap_or(hits.len() as u64);
        let domain_log = dh
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| caps.get("domain_log").and_then(|v| v.as_bool()).unwrap_or(false));

        json!({
            "success": true,
            "running": true,
            "feature_enabled": true,
            "domain_log": domain_log,
            "range": dh.get("range").and_then(Value::as_str).unwrap_or("24h"),
            "hits": hits,
            "top_domains": dh.get("top_domains").cloned().unwrap_or_else(|| json!([])),
            "hit_count": hit_count,
            "top_clients": top_clients,
            "series": dh.get("series").cloned().unwrap_or_else(|| json!([])),
            "persisted_hours": val_u64(dh.get("persisted_hours")),
            "retention_days": dh.get("retention_days").and_then(Value::as_u64).unwrap_or(30),
            "dns_learn_active": caps.get("dns_learn").and_then(|v| v.as_bool()).unwrap_or(false),
            "dns_learn_reason": caps.get("dns_learn_reason").and_then(|v| v.as_str()).unwrap_or(""),
            "learned_count": learned_count,
            "samples": samples,
            "dnssec_proxy": check_dnssec_proxy(Path::new("/etc/dnsmasq.conf")),
        })
    }

    pub(crate) fn build_groups_curfew(&self) -> Value {
        let g = self.cache.load_object_or_empty(&self.state_path("groups.json"));
        let p = self.cache.load_object_or_empty(&self.state_path("ports.json"));
        let s = read_json_object_fresh(&self.state_path("schedule.json"));
        let pol_doc = read_json_object_fresh(&self.state_path("curfew_policies.json"));
        let rules = s
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let pols = pol_doc
            .get("policies")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let schedules = self.build_sched_public_rules(&rules, now_unix_secs() as i64);
        let policies = self.build_curfew_public_policies(&pols);
        json!({
            "groups": g.get("groups").cloned().unwrap_or_else(|| json!([])),
            "ports": p.get("rules").cloned().unwrap_or_else(|| json!([])),
            "presets": [],
            "schedules": schedules,
            "policies": policies,
        })
    }
}

/// Aggregate merged device rows in `trafficlive` by canonical `device_id` so exact byte sums
/// (`direct_up + direct_dn + proxy_up + proxy_dn`), bps, connections, and daily history are
/// conserved across `devicemerge` and cleanly split back on `devicemergeundo`.
fn rollup_merged_traffic_devices(devices: Vec<Value>) -> Vec<Value> {
    let mut rolled: Vec<Value> = Vec::with_capacity(devices.len());
    let mut merged_idx: HashMap<String, usize> = HashMap::new();

    for dev in devices {
        let is_merged = dev.get("merged").and_then(Value::as_bool).unwrap_or(false);
        let dev_id = dev
            .get("device_id")
            .and_then(Value::as_str)
            .unwrap_or("");
        if is_merged && !dev_id.is_empty() {
            if let Some(&idx) = merged_idx.get(dev_id) {
                merge_traffic_device_row(&mut rolled[idx], &dev);
            } else {
                merged_idx.insert(dev_id.to_string(), rolled.len());
                rolled.push(dev);
            }
        } else {
            rolled.push(dev);
        }
    }

    rolled.sort_by(|a, b| {
        let ta = val_u64(a.get("total"));
        let tb = val_u64(b.get("total"));
        let ba = val_u64(a.get("up_bps")).saturating_add(val_u64(a.get("dn_bps")));
        let bb = val_u64(b.get("up_bps")).saturating_add(val_u64(b.get("dn_bps")));
        tb.cmp(&ta).then_with(|| bb.cmp(&ba))
    });
    rolled
}

fn merge_traffic_device_row(dst: &mut Value, src: &Value) {
    let (Some(d), Some(s)) = (dst.as_object_mut(), src.as_object()) else {
        return;
    };

    let du = val_u64(d.get("direct_up")).saturating_add(val_u64(s.get("direct_up")));
    let dd = val_u64(d.get("direct_dn")).saturating_add(val_u64(s.get("direct_dn")));
    let pu = val_u64(d.get("proxy_up")).saturating_add(val_u64(s.get("proxy_up")));
    let pd = val_u64(d.get("proxy_dn")).saturating_add(val_u64(s.get("proxy_dn")));
    let total = du.saturating_add(dd).saturating_add(pu).saturating_add(pd);
    d.insert("direct_up".to_string(), json!(du));
    d.insert("direct_dn".to_string(), json!(dd));
    d.insert("proxy_up".to_string(), json!(pu));
    d.insert("proxy_dn".to_string(), json!(pd));
    d.insert("direct".to_string(), json!(du.saturating_add(dd)));
    d.insert("proxy".to_string(), json!(pu.saturating_add(pd)));
    d.insert("up".to_string(), json!(du.saturating_add(pu)));
    d.insert("dn".to_string(), json!(dd.saturating_add(pd)));
    d.insert("total".to_string(), json!(total));

    let du_b = val_u64(d.get("direct_up_bps")).saturating_add(val_u64(s.get("direct_up_bps")));
    let dd_b = val_u64(d.get("direct_dn_bps")).saturating_add(val_u64(s.get("direct_dn_bps")));
    let pu_b = val_u64(d.get("proxy_up_bps")).saturating_add(val_u64(s.get("proxy_up_bps")));
    let pd_b = val_u64(d.get("proxy_dn_bps")).saturating_add(val_u64(s.get("proxy_dn_bps")));
    d.insert("direct_up_bps".to_string(), json!(du_b));
    d.insert("direct_dn_bps".to_string(), json!(dd_b));
    d.insert("proxy_up_bps".to_string(), json!(pu_b));
    d.insert("proxy_dn_bps".to_string(), json!(pd_b));
    d.insert("up_bps".to_string(), json!(du_b.saturating_add(pu_b)));
    d.insert("dn_bps".to_string(), json!(dd_b.saturating_add(pd_b)));

    for key in ["conns", "direct_conns", "proxy_conns"] {
        let sum = val_u64(d.get(key)).saturating_add(val_u64(s.get(key)));
        d.insert(key.to_string(), json!(sum));
    }

    for key in ["online", "blocked", "ct_capped"] {
        let b = d.get(key).and_then(Value::as_bool).unwrap_or(false)
            || s.get(key).and_then(Value::as_bool).unwrap_or(false);
        d.insert(key.to_string(), json!(b));
    }

    let ct_lim = val_u64(d.get("ct_limit")).max(val_u64(s.get("ct_limit")));
    d.insert("ct_limit".to_string(), json!(ct_lim));

    for key in ["name", "mac", "ip", "ingress", "ingress_tag", "alias_key", "merge_key"] {
        let empty = d.get(key).and_then(Value::as_str).unwrap_or("").is_empty();
        if empty {
            if let Some(sv) = s.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()) {
                d.insert(key.to_string(), json!(sv));
            }
        }
    }
    if d.get("rule").is_none_or(Value::is_null) {
        if let Some(sr) = s.get("rule").filter(|v| !v.is_null()) {
            d.insert("rule".to_string(), sr.clone());
        }
    }
    d.insert("merged".to_string(), json!(true));

    // Merge per-day device rows by `"day"` key (descending).
    let mut by_day: HashMap<String, [u64; 4]> = HashMap::new();
    for arr in [
        d.get("days").and_then(Value::as_array),
        s.get("days").and_then(Value::as_array),
    ]
    .into_iter()
    .flatten()
    {
        for item in arr {
            let Some(day) = item.get("day").and_then(Value::as_str).filter(|v| !v.is_empty())
            else {
                continue;
            };
            let e = by_day.entry(day.to_string()).or_insert([0; 4]);
            e[0] = e[0].saturating_add(val_u64(item.get("du")));
            e[1] = e[1].saturating_add(val_u64(item.get("dd")));
            e[2] = e[2].saturating_add(val_u64(item.get("pu")));
            e[3] = e[3].saturating_add(val_u64(item.get("pd")));
        }
    }
    let mut day_keys: Vec<String> = by_day.keys().cloned().collect();
    day_keys.sort_by(|a, b| b.cmp(a));
    let merged_days: Vec<Value> = day_keys
        .into_iter()
        .map(|day| {
            let [d_du, d_dd, d_pu, d_pd] = by_day[&day];
            json!({
                "day": day,
                "du": d_du, "dd": d_dd, "pu": d_pu, "pd": d_pd,
                "direct": d_du.saturating_add(d_dd),
                "proxy": d_pu.saturating_add(d_pd),
                "up": d_du.saturating_add(d_pu),
                "dn": d_dd.saturating_add(d_pd),
                "total": d_du.saturating_add(d_dd).saturating_add(d_pu).saturating_add(d_pd),
            })
        })
        .collect();
    d.insert("days".to_string(), Value::Array(merged_days));
}

/// Parse a `trafficlive` custom range bound (`start_at` / `end_at`).
/// Accepts local `'YYYY-MM-DD'` (`00:00:00` for start, `23:59:59` for end),
/// local `'YYYY-MM-DD HH'` (`HH:00:00` for start, `HH:59:59` for end), or an
/// integer Unix epoch string.
fn parse_trafficlive_bound(raw: &str, is_end: bool) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if s.is_ascii() {
        if let Some(day) = (s.len() == 10)
            .then(|| crate::app_ledger::valid_strict_day(s))
            .flatten()
        {
            let y: i32 = day[0..4].parse().ok()?;
            let m: i32 = day[5..7].parse().ok()?;
            let d: i32 = day[8..10].parse().ok()?;
            let mut tm: libc::tm = unsafe { std::mem::zeroed() };
            tm.tm_year = y - 1900;
            tm.tm_mon = m - 1;
            tm.tm_mday = d;
            if is_end {
                tm.tm_hour = 23;
                tm.tm_min = 59;
                tm.tm_sec = 59;
            }
            tm.tm_isdst = -1;
            let ts = unsafe { libc::mktime(&mut tm) };
            return (ts >= 0).then_some(ts as i64);
        }
        if s.len() == 13 && s.as_bytes()[10] == b' ' {
            let day = crate::app_ledger::valid_strict_day(&s[0..10])?;
            let hh = &s[11..13];
            if !hh.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let h: i32 = hh.parse().ok()?;
            if !(0..=23).contains(&h) {
                return None;
            }
            let y: i32 = day[0..4].parse().ok()?;
            let m: i32 = day[5..7].parse().ok()?;
            let d: i32 = day[8..10].parse().ok()?;
            let mut tm: libc::tm = unsafe { std::mem::zeroed() };
            tm.tm_year = y - 1900;
            tm.tm_mon = m - 1;
            tm.tm_mday = d;
            tm.tm_hour = h;
            if is_end {
                tm.tm_min = 59;
                tm.tm_sec = 59;
            }
            tm.tm_isdst = -1;
            let ts = unsafe { libc::mktime(&mut tm) };
            return (ts >= 0).then_some(ts as i64);
        }
    }
    s.parse::<i64>().ok()
}

fn resolve_trafficlive_custom_ts(
    params: &Value,
    start_at: &str,
    end_at: &str,
) -> (Option<i64>, Option<i64>) {
    let p_s = param_i64(params, "start_ts");
    let p_e = param_i64(params, "end_ts");
    let mut s_ts = p_s.or_else(|| parse_trafficlive_bound(start_at, false));
    let mut e_ts = p_e.or_else(|| parse_trafficlive_bound(end_at, true));
    if matches!((p_s, p_e, s_ts, e_ts), (None, None, Some(st), Some(et)) if st > et) {
        s_ts = parse_trafficlive_bound(end_at, false);
        e_ts = parse_trafficlive_bound(start_at, true);
    }
    (s_ts, e_ts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static TRAFFICLIVE_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    async fn build_local_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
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
            read_only: false,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    #[test]
    fn test_parse_trafficlive_bound_dates_hours_epochs_and_invalid() {
        let d_start = parse_trafficlive_bound("2026-04-12", false).unwrap();
        let d_end = parse_trafficlive_bound("2026-04-12", true).unwrap();
        assert_eq!(format_local_hour(d_start), "2026-04-12 00");
        assert_eq!(format_local_hour(d_end), "2026-04-12 23");
        assert_eq!(d_end - d_start, 86_399);

        let h_start = parse_trafficlive_bound(" 2026-04-12 14 ", false).unwrap();
        let h_end = parse_trafficlive_bound("2026-04-12 14", true).unwrap();
        assert_eq!(format_local_hour(h_start), "2026-04-12 14");
        assert_eq!(format_local_hour(h_end), "2026-04-12 14");
        assert_eq!(h_end - h_start, 3_599);

        // 10-digit Unix epoch string must still parse cleanly
        assert_eq!(parse_trafficlive_bound("1776211200", false), Some(1_776_211_200));

        // Impossible dates, bad hours, and non-ASCII 10-byte strings are rejected
        for bad in ["", "2026-02-30", "2026-13-45", "0000-00-00", "2026-04-12 24", "bad", "中文测试ab"] {
            assert_eq!(parse_trafficlive_bound(bad, false), None, "expected None for '{bad}'");
            assert_eq!(parse_trafficlive_bound(bad, true), None, "expected None for '{bad}'");
        }
    }

    #[tokio::test]
    async fn test_build_trafficlive_custom_date_and_hour_strings() {
        let seq = TRAFFICLIVE_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root: PathBuf = std::env::temp_dir().join(format!(
            "zora-trafficlive-custom-{}-{seq}",
            std::process::id()
        ));
        let state = root.join("state");
        let tmp = root.join("tmp");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let make_b = |total: u64| {
            let du = total / 10;
            let dd = total - du;
            json!({
                "du": du, "dd": dd, "pu": 0, "pd": 0,
                "dev": { "192.168.1.10": [du, dd, 0, 0] }
            })
        };
        fs::write(
            tmp.join("zora-traffic-hist.json"),
            json!({
                "hours": {
                    "2026-04-12 09": make_b(100),
                    "2026-04-12 10": make_b(200),
                    "2026-04-12 14": make_b(300)
                },
                "days": {
                    "2026-04-10": make_b(100),
                    "2026-04-11": make_b(200),
                    "2026-04-12": make_b(300),
                    "2026-04-13": make_b(400),
                    "2026-04-14": make_b(500)
                }
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_local_dispatcher(&state, &tmp).await;

        // Single hour string ("YYYY-MM-DD HH")
        let r_h1 = disp.build_trafficlive(&json!({
            "range": "custom",
            "start_at": "2026-04-12 14",
            "end_at": "2026-04-12 14"
        }));
        let s_h1 = r_h1["series"].as_array().unwrap();
        assert_eq!(s_h1.len(), 1);
        assert_eq!(s_h1[0]["key"], "2026-04-12 14");
        assert_eq!(r_h1["totals"]["total_bytes"], 300);

        // Multi-hour string
        let r_h2 = disp.build_trafficlive(&json!({
            "range": "custom",
            "start_at": "2026-04-12 09",
            "end_at": "2026-04-12 10"
        }));
        let s_h2 = r_h2["series"].as_array().unwrap();
        assert_eq!(s_h2.len(), 2);
        assert_eq!(s_h2[0]["key"], "2026-04-12 09");
        assert_eq!(s_h2[1]["key"], "2026-04-12 10");
        assert_eq!(r_h2["totals"]["total_bytes"], 300);

        // Single day string ("YYYY-MM-DD") -> 24 hourly points
        let r_d1 = disp.build_trafficlive(&json!({
            "range": "custom",
            "start_at": "2026-04-12",
            "end_at": "2026-04-12"
        }));
        assert_eq!(r_d1["series"].as_array().unwrap().len(), 24);
        assert_eq!(r_d1["totals"]["total_bytes"], 600);

        // 5-day span (>72h -> daily) forward and reversed
        for (sa, ea) in [("2026-04-10", "2026-04-14"), ("2026-04-14", "2026-04-10")] {
            let r_5d = disp.build_trafficlive(&json!({
                "range": "custom",
                "start_at": sa,
                "end_at": ea
            }));
            let s_5d = r_5d["series"].as_array().unwrap();
            assert_eq!(s_5d.len(), 5);
            assert_eq!(s_5d[0]["key"], "2026-04-10");
            assert_eq!(s_5d[4]["key"], "2026-04-14");
            assert_eq!(r_5d["totals"]["total_bytes"], 1500);
        }

        // Reversed 2-day span (<=72h -> all 48 hours, not truncated to 2 hours)
        let r_rev2 = disp.build_trafficlive(&json!({
            "range": "custom",
            "start_at": "2026-04-13",
            "end_at": "2026-04-12"
        }));
        let s_rev2 = r_rev2["series"].as_array().unwrap();
        assert_eq!(s_rev2.len(), 48);
        assert_eq!(s_rev2[0]["key"], "2026-04-12 00");
        assert_eq!(s_rev2[47]["key"], "2026-04-13 23");
        assert_eq!(r_rev2["totals"]["total_bytes"], 600);

        let _ = fs::remove_dir_all(&root);
    }
}
