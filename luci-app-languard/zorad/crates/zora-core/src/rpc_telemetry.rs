//! M2 Telemetry strictly read-only RPC handlers on [`ZoraDispatcher`]:
//! 1. `trafficseries`   — Multi-resolution RRD traffic series (`1s`/`1m`/`1h`/`1d`)
//! 2. `trend`           — 24h hourly + 7d daily login audit trend (`login.log` streaming)
//! 3. `devicetraffic`   — Per-IP 30-day & 168-hour traffic breakdown (single-IP streaming)
//! 4. `wanpulse`        — WAN latency/loss/drops snapshot enriched with RRD retention bounds
//! 5. `wanpulseseries`  — Multi-resolution WAN pulse series (`15s`/`1m`/`1h`) with p95 summary
//! 6. `proxyledger`     — Proxy group/node/host accounting with stale filtering & budgets
//! 7. `flows`           — Honk active flow & DSCP diagnostics over pooled HTTP/1.1 Keep-Alive
//!
//! STRICT INVARIANT: Zero disk writes and zero multi-MB `serde_json::Value` DOMs.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::net::IpAddr;
use std::path::Path;
use std::str::FromStr;
use std::sync::Arc;

use serde::de::{self, DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Map, Value};

use crate::honk::{HonkNodeHealth, ProxyEngineInfo, DEFAULT_HONK_ADDR};
use crate::params::{param_bool, param_i64, param_str, param_usize};
use crate::rpc::{is_non_proxy_ob, is_yyyy_mm_dd, top_hosts_json, val_u64, ZoraDispatcher};
use crate::state::{
    de_map_or_empty, de_opt_bool, de_opt_f64, de_opt_map,
    de_string_or_default, de_u64_lenient, de_u64_map_or_empty, de_vec_or_empty, format_local_day,
    format_local_hour, local_day_start_ts, now_unix_secs, parse_day_ts, read_json_typed,
    read_storage_policy, MaybeObj, MAX_READ_BYTES,
};

/// Upper bound on bytes streamed from `login.log` per `trend` invocation (16 MiB).
const MAX_LOGIN_LOG_STREAM_BYTES: u64 = 16 * 1024 * 1024;
/// Streaming buffer capacity for zero-DOM deserialization.
const TELEMETRY_STREAM_BUF: usize = 16 * 1024;

impl ZoraDispatcher {
    // =========================================================================
    // 1. trafficseries
    // =========================================================================
    pub(crate) fn rpc_trafficseries(&self, params: &Value) -> Value {
        let now = now_unix_secs() as i64;
        let mut span = param_str(params, "span", "").trim().to_ascii_lowercase();
        let max_pts = param_usize(params, "max_points", 180).clamp(30, 360);
        let rs = param_i64(params, "start_ts");
        let re = param_i64(params, "end_ts");
        let has_custom = matches!((rs, re), (Some(s), Some(e)) if e > s);

        let (mut s_ts, e_ts) = if let (true, Some(s), Some(e)) = (has_custom, rs, re) {
            let st = if e - s < 180 { e - 180 } else { s };
            (st, e)
        } else {
            match span.as_str() {
                "1h" => (now - 3600, now),
                "24h" => (now - 86400, now),
                "7d" => (now - 7 * 86400, now),
                "30d" => (now - 30 * 86400, now),
                "90d" => (now - 90 * 86400, now),
                "180d" => (now - 180 * 86400, now),
                "all" => (0, now),
                _ => {
                    span = "3m".to_string();
                    (now - 180, now)
                }
            }
        };

        let live = self.current_live_traffic();
        let mut ring_min_ts: Option<i64> = None;
        for p in &live.ring {
            if p.ts > 0 {
                let t = p.ts as i64;
                ring_min_ts = Some(ring_min_ts.map_or(t, |prev| prev.min(t)));
            }
        }

        let db_arc = Arc::clone(&self.history_db);
        let (db_mins, db_hours, db_days) = crate::history_db::run_blocking_db(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                (
                    db.load_traffic_mins(),
                    db.load_traffic_hours(),
                    db.load_traffic_days(),
                )
            } else {
                (Vec::new(), Vec::new(), Vec::new())
            }
        });
        let mpts = self.load_traffic_mins_merged(db_mins);
        let mut hist: TrafficHistTotalsSlim =
            read_json_typed::<TrafficHistTotalsSlim>(&self.tmp_path("zora-traffic-hist.json"))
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
                    TrafficTotalsBucketSlim {
                        dd: row.dd,
                        du: row.du,
                        pd: row.pd,
                        pu: row.pu,
                    },
                )));
            }
        }
        if !db_days.is_empty() {
            let days = hist.days.get_or_insert_with(HashMap::new);
            for row in db_days {
                days.entry(row.key).or_insert(MaybeObj(Some(
                    TrafficTotalsBucketSlim {
                        dd: row.dd,
                        du: row.du,
                        pd: row.pd,
                        pu: row.pu,
                    },
                )));
            }
        }

        let mut earliest: Option<i64> = None;
        let mut consider_ts = |t: Option<i64>| {
            if let Some(ts) = t.filter(|&v| v > 0) {
                earliest = Some(earliest.map_or(ts, |prev| prev.min(ts)));
            }
        };
        consider_ts(ring_min_ts);
        if let Some(first_m) = mpts.first() {
            consider_ts(Some(first_m.t));
        }

        let mut has_hours_overlap = false;
        let mut has_days_overlap = false;
        if let Some(hours) = hist.hours.as_ref() {
            for hk in hours.keys() {
                let ht = parse_hour_ts(hk);
                consider_ts(ht);
                if let Some(t) = ht {
                    if t + 3600 >= s_ts && t <= e_ts {
                        has_hours_overlap = true;
                    }
                }
            }
        }
        if let Some(days) = hist.days.as_ref() {
            for dk in days.keys() {
                let dt = parse_day_ts(dk);
                consider_ts(dt);
                if let Some(t) = dt {
                    if t + 86400 >= s_ts && t <= e_ts {
                        has_days_overlap = true;
                    }
                }
            }
        }

        if !has_custom && span == "all" {
            s_ts = match earliest {
                Some(e) if e > 0 && e < e_ts => e,
                _ => e_ts - 86400,
            };
            if e_ts - s_ts < 180 {
                s_ts = e_ts - 180;
            }
        }
        let min_ts = earliest.unwrap_or(s_ts);

        let m_start = s_ts.div_euclid(60) * 60;
        let m_end = e_ts.div_euclid(60) * 60;
        let mut has_mins_overlap = false;
        for p in &mpts {
            if p.t >= m_start && p.t <= m_end {
                has_mins_overlap = true;
                break;
            } else if p.t > m_end {
                break;
            }
        }

        let dur = e_ts - s_ts;
        let (res, base_step): (&'static str, u64) = if (!has_custom && span == "3m")
            || (dur <= 600 && ring_min_ts.is_some_and(|r| s_ts >= r - 5))
        {
            ("1s", 1)
        } else if (!has_custom && (span == "1h" || span == "24h"))
            || (dur <= 48 * 3600 && s_ts >= now - 7 * 86400 - 60 && has_mins_overlap)
        {
            ("1m", 60)
        } else if dur <= 31 * 86400 && (has_hours_overlap || !has_days_overlap) {
            ("1h", 3600)
        } else {
            ("1d", 86400)
        };

        let mut pts: Vec<TrafficSeriesPt> = Vec::new();
        let mut pt_dts: Option<Vec<f64>> = None;

        match res {
            "1s" => {
                let mut raw_1s: Vec<(TrafficSeriesPt, f64)> = Vec::new();
                for p in &live.ring {
                    if p.ts == 0 {
                        continue;
                    }
                    let t = p.ts as i64;
                    if t >= s_ts && t <= e_ts {
                        let pdt = p
                            .dt_ms
                            .filter(|&ms| ms > 0)
                            .map(|ms| ms as f64 / 1000.0)
                            .or_else(|| p.dt.as_ref().and_then(|n| n.as_f64()))
                            .filter(|v| v.is_finite() && *v > 0.0)
                            .unwrap_or(1.0);
                        let dd = p
                            .bdd
                            .unwrap_or_else(|| ((p.dd as f64) * pdt).round() as u64);
                        let du = p
                            .bdu
                            .unwrap_or_else(|| ((p.du as f64) * pdt).round() as u64);
                        let pd = p
                            .bpd
                            .unwrap_or_else(|| ((p.pd as f64) * pdt).round() as u64);
                        let pu = p
                            .bpu
                            .unwrap_or_else(|| ((p.pu as f64) * pdt).round() as u64);
                        raw_1s.push((TrafficSeriesPt { t, dd, du, pd, pu }, pdt));
                    }
                }
                raw_1s.sort_by_key(|(pt, _)| pt.t);
                let mut dts = Vec::with_capacity(raw_1s.len());
                for (pt, dt) in raw_1s {
                    pts.push(pt);
                    dts.push(dt);
                }
                pt_dts = Some(dts);
            }
            "1m" => {
                let mpts_first_ts = mpts.first().map(|p| p.t).unwrap_or(m_end + 60);
                let mut first_hr_key: Option<String> = None;
                let mut first_hr_slots: u64 = 0;
                let mut first_hr_m = [0u64; 4]; // [dd, du, pd, pu]
                if let Some(first_p) = mpts.first() {
                    let (y, mo, d, h, mi) = local_ymdh_min(first_p.t);
                    first_hr_slots = u64::from(mi);
                    if first_hr_slots > 0 {
                        let key = format!("{y:04}-{mo:02}-{d:02} {h:02}");
                        for p in &mpts {
                            if p.t >= mpts_first_ts + 3600 {
                                break;
                            }
                            if format_local_hour(p.t) == key {
                                first_hr_m[0] = first_hr_m[0].saturating_add(p.dd);
                                first_hr_m[1] = first_hr_m[1].saturating_add(p.du);
                                first_hr_m[2] = first_hr_m[2].saturating_add(p.pd);
                                first_hr_m[3] = first_hr_m[3].saturating_add(p.pu);
                            }
                        }
                        first_hr_key = Some(key);
                    }
                }

                let mut by_t: HashMap<i64, &TrafficMinTuple> = HashMap::new();
                for p in &mpts {
                    if p.t >= m_start && p.t <= m_end {
                        by_t.insert(p.t, p);
                    } else if p.t > m_end {
                        break;
                    }
                }

                let split_hr = |total: u64, slots: u64, idx: u64| -> u64 {
                    if total == 0 || slots == 0 {
                        return 0;
                    }
                    total / slots + u64::from(idx < (total % slots))
                };

                let hours = hist.hours.as_ref();
                // Safety bound against huge custom spans (1m only runs when dur <= 48h, max ~2881 pts)
                let mut t = m_start;
                while t <= m_end {
                    if let Some(p) = by_t.get(&t) {
                        pts.push(TrafficSeriesPt {
                            t,
                            dd: p.dd,
                            du: p.du,
                            pd: p.pd,
                            pu: p.pu,
                        });
                    } else if t < mpts_first_ts {
                        let (y, mo, d, h, mi) = local_ymdh_min(t);
                        let hk = format!("{y:04}-{mo:02}-{d:02} {h:02}");
                        if let Some(hb) = hours.and_then(|m| m.get(&hk)).and_then(|v| v.0.as_ref()) {
                            let m_idx = u64::from(mi);
                            if first_hr_key.as_deref() == Some(hk.as_str()) && first_hr_slots > 0 {
                                pts.push(TrafficSeriesPt {
                                    t,
                                    dd: split_hr(
                                        hb.dd.saturating_sub(first_hr_m[0]),
                                        first_hr_slots,
                                        m_idx,
                                    ),
                                    du: split_hr(
                                        hb.du.saturating_sub(first_hr_m[1]),
                                        first_hr_slots,
                                        m_idx,
                                    ),
                                    pd: split_hr(
                                        hb.pd.saturating_sub(first_hr_m[2]),
                                        first_hr_slots,
                                        m_idx,
                                    ),
                                    pu: split_hr(
                                        hb.pu.saturating_sub(first_hr_m[3]),
                                        first_hr_slots,
                                        m_idx,
                                    ),
                                });
                            } else {
                                pts.push(TrafficSeriesPt {
                                    t,
                                    dd: split_hr(hb.dd, 60, m_idx),
                                    du: split_hr(hb.du, 60, m_idx),
                                    pd: split_hr(hb.pd, 60, m_idx),
                                    pu: split_hr(hb.pu, 60, m_idx),
                                });
                            }
                        } else {
                            pts.push(TrafficSeriesPt::zero(t));
                        }
                    } else {
                        pts.push(TrafficSeriesPt::zero(t));
                    }
                    t += 60;
                }
            }
            "1h" => {
                let hours = hist.hours.as_ref();
                let mut t = local_hour_start_ts(s_ts);
                let h_end = local_hour_start_ts(e_ts);
                while t <= h_end {
                    let hk = format_local_hour(t);
                    let b = hours.and_then(|m| m.get(&hk)).and_then(|v| v.0.as_ref());
                    pts.push(match b {
                        Some(b) => TrafficSeriesPt {
                            t,
                            dd: b.dd,
                            du: b.du,
                            pd: b.pd,
                            pu: b.pu,
                        },
                        None => TrafficSeriesPt::zero(t),
                    });
                    t += 3600;
                }
            }
            _ => {
                let days = hist.days.as_ref();
                // Clamp pathological custom spans to 10 years so iteration stays bounded.
                let eff_s = s_ts.max(e_ts.saturating_sub(10 * 365 * 86400));
                let d_end = local_day_start_ts(e_ts);
                let (sy, sm, sd, _, _) = local_ymdh_min(eff_s);
                let mut day_i = 0i32;
                loop {
                    let t = local_day_offset_ts(sy, sm, sd, day_i);
                    if t > d_end {
                        break;
                    }
                    let dk = format_local_day(t);
                    let b = days.and_then(|m| m.get(&dk)).and_then(|v| v.0.as_ref());
                    pts.push(match b {
                        Some(b) => TrafficSeriesPt {
                            t,
                            dd: b.dd,
                            du: b.du,
                            pd: b.pd,
                            pu: b.pu,
                        },
                        None => TrafficSeriesPt::zero(t),
                    });
                    day_i += 1;
                    if day_i > 4000 {
                        break;
                    }
                }
            }
        }

        let mut step_sec = base_step;
        if pts.len() > max_pts {
            let k = pts.len().div_ceil(max_pts);
            let mut ds = Vec::with_capacity(pts.len().div_ceil(k));
            let mut ds_dts = pt_dts.as_ref().map(|_| Vec::with_capacity(pts.len().div_ceil(k)));
            let mut i = 0usize;
            while i < pts.len() {
                let j = (i + k).min(pts.len());
                let (mut dd, mut du, mut pd, mut pu) = (0u64, 0u64, 0u64, 0u64);
                let mut sum_dt = 0.0f64;
                for (off, p) in pts[i..j].iter().enumerate() {
                    dd = dd.saturating_add(p.dd);
                    du = du.saturating_add(p.du);
                    pd = pd.saturating_add(p.pd);
                    pu = pu.saturating_add(p.pu);
                    if let Some(dts) = pt_dts.as_ref() {
                        sum_dt += dts.get(i + off).copied().unwrap_or(base_step as f64);
                    }
                }
                ds.push(TrafficSeriesPt {
                    t: pts[i].t,
                    dd,
                    du,
                    pd,
                    pu,
                });
                if let Some(out_dts) = ds_dts.as_mut() {
                    out_dts.push(sum_dt.max(1.0));
                }
                i = j;
            }
            pts = ds;
            pt_dts = ds_dts;
            step_sec = base_step.saturating_mul(k as u64);
        }

        let (mut tot_dd, mut tot_du, mut tot_pd, mut tot_pu) = (0u64, 0u64, 0u64, 0u64);
        let mut peak_bps = 0u64;
        let mut points_json = Vec::with_capacity(pts.len());
        for (i, p) in pts.iter().enumerate() {
            tot_dd = tot_dd.saturating_add(p.dd);
            tot_du = tot_du.saturating_add(p.du);
            tot_pd = tot_pd.saturating_add(p.pd);
            tot_pu = tot_pu.saturating_add(p.pu);
            let p_sec = pt_dts
                .as_ref()
                .and_then(|dts| dts.get(i).copied())
                .filter(|&v| v > 0.0)
                .unwrap_or(step_sec as f64);
            let sum_b = p
                .dd
                .saturating_add(p.du)
                .saturating_add(p.pd)
                .saturating_add(p.pu);
            let bps = ((sum_b as f64) / p_sec).floor() as u64;
            if bps > peak_bps {
                peak_bps = bps;
            }
            points_json.push(json!({
                "t": p.t,
                "dd": p.dd,
                "du": p.du,
                "pd": p.pd,
                "pu": p.pu,
            }));
        }

        json!({
            "ok": true,
            "success": true,
            "resolution": res,
            "step_sec": step_sec,
            "start_ts": s_ts,
            "end_ts": e_ts,
            "min_ts": min_ts,
            "max_ts": now,
            "points": points_json,
            "totals": {
                "dd": tot_dd,
                "du": tot_du,
                "pd": tot_pd,
                "pu": tot_pu,
            },
            "peak_bps": peak_bps,
        })
    }

    // =========================================================================
    // 2. trend
    // =========================================================================
    pub(crate) fn rpc_trend(&self) -> Value {
        let now = now_unix_secs() as i64;
        let cutoff = now - 7 * 86400;
        let mut hourly_buckets = [(0u64, 0u64); 24];
        let mut daily_buckets: HashMap<String, (u64, u64)> = HashMap::new();

        if let Some(file) = self.open_login_log() {
            let mut reader = BufReader::with_capacity(TELEMETRY_STREAM_BUF, file);
            let mut line = String::new();
            let mut bytes_read = 0u64;
            loop {
                line.clear();
                let Ok(n) = reader.read_line(&mut line) else {
                    break;
                };
                if n == 0 {
                    break;
                }
                bytes_read = bytes_read.saturating_add(n as u64);
                let trimmed = line.trim_end_matches(['\r', '\n']);
                let mut parts = trimmed.split('|');
                let Some(ts) = parts.next().and_then(|s| s.parse::<i64>().ok()) else {
                    if bytes_read >= MAX_LOGIN_LOG_STREAM_BYTES {
                        break;
                    }
                    continue;
                };
                let _kind = parts.next();
                let result = parts.next().unwrap_or("");
                if ts >= cutoff && (result == "success" || result == "failure") {
                    let is_ok = result == "success";
                    let diff = now - ts;
                    if diff >= 0 {
                        let hk = (diff / 3600) as usize;
                        if hk < 24 {
                            if is_ok {
                                hourly_buckets[hk].0 += 1;
                            } else {
                                hourly_buckets[hk].1 += 1;
                            }
                        }
                    }
                    let dk = format_local_day(ts);
                    let entry = daily_buckets.entry(dk).or_insert((0, 0));
                    if is_ok {
                        entry.0 += 1;
                    } else {
                        entry.1 += 1;
                    }
                }
                if bytes_read >= MAX_LOGIN_LOG_STREAM_BYTES {
                    break;
                }
            }
        }

        let mut hourly = Vec::with_capacity(24);
        for ago in (0..24).rev() {
            let (ok, fail) = hourly_buckets[ago];
            hourly.push(json!({ "ago": ago, "ok": ok, "fail": fail }));
        }

        let mut daily = Vec::with_capacity(7);
        for i in (0..7).rev() {
            let dk = format_local_day(now - i * 86400);
            let (ok, fail) = daily_buckets.get(&dk).copied().unwrap_or((0, 0));
            daily.push(json!({ "day": dk, "ok": ok, "fail": fail }));
        }

        json!({
            "success": true,
            "running": true,
            "hourly": hourly,
            "daily": daily,
        })
    }

    // =========================================================================
    // 3. devicetraffic
    // =========================================================================
    pub(crate) fn rpc_devicetraffic(&self, params: &Value) -> Value {
        let ip_raw = param_str(params, "ip", "");
        let Ok(parsed_ip) = IpAddr::from_str(ip_raw.trim()) else {
            return json!({
                "ok": false,
                "success": false,
                "error": "invalid ip",
                "days": [],
                "hours": [],
                "available_days": [],
                "hourly_days": [],
            });
        };
        let norm_ip = parsed_ip.to_string();

        let day_raw = param_str(params, "day", "");
        let day_trimmed = day_raw.trim();
        let day_filter = if is_yyyy_mm_dd(day_trimmed) {
            day_trimmed.to_string()
        } else {
            String::new()
        };

        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let (_, _, _, hr, _) = local_ymdh_min(now);
        let now_hour = format!("{hr:02}");

        let sqlite_only = self.sqlite_only_history();
        let mut hist = read_traffic_hist_for_ip(&self.tmp_path("zora-traffic-hist.json"), &norm_ip)
            .filter(|h| !h.days.is_empty() || !h.hours.is_empty())
            .or_else(|| {
                if sqlite_only {
                    None
                } else {
                    read_traffic_hist_for_ip(&self.state_path("traffic_history.json"), &norm_ip)
                }
            })
            .unwrap_or_default();
        let db_arc = Arc::clone(&self.history_db);
        let ip_for_db = norm_ip.clone();
        let (db_hours, db_days) = crate::history_db::run_blocking_db(move || {
            let guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                let hours: Vec<(String, Option<[u64; 4]>)> = db
                    .load_traffic_hours()
                    .into_iter()
                    .map(|row| {
                        let arr = row.dev.get(&ip_for_db).copied();
                        (row.key, arr)
                    })
                    .collect();
                let days: Vec<(String, Option<[u64; 4]>)> = db
                    .load_traffic_days()
                    .into_iter()
                    .map(|row| {
                        let arr = row.dev.get(&ip_for_db).copied();
                        (row.key, arr)
                    })
                    .collect();
                (hours, days)
            } else {
                (Vec::new(), Vec::new())
            }
        });
        for (key, dev_arr) in db_hours {
            hist.hours.entry(key).or_insert(dev_arr);
        }
        for (key, dev_arr) in db_days {
            hist.days.entry(key).or_insert(dev_arr);
        }

        let live = self.current_live_traffic();
        let has_live = live.ts > 0
            || live.bps.contains_key(&norm_ip)
            || live.conns.contains_key(&norm_ip);

        let mut dkeys: Vec<String> = hist
            .days
            .keys()
            .filter(|k| is_yyyy_mm_dd(k))
            .cloned()
            .collect();
        let has_today_key = dkeys.iter().any(|k| k == &today);
        if !has_today_key && has_live {
            dkeys.push(today.clone());
        }
        dkeys.sort_by(|a, b| b.cmp(a));

        let mut days = Vec::new();
        for dkey in &dkeys {
            let [du, dd, pu, pd] = hist.days.get(dkey).copied().flatten().unwrap_or([0; 4]);
            let total = du
                .saturating_add(dd)
                .saturating_add(pu)
                .saturating_add(pd);
            if total > 0 || dkey == &today {
                days.push(json!({
                    "day": dkey,
                    "du": du,
                    "dd": dd,
                    "pu": pu,
                    "pd": pd,
                    "direct": du.saturating_add(dd),
                    "proxy": pu.saturating_add(pd),
                    "up": du.saturating_add(pu),
                    "dn": dd.saturating_add(pd),
                    "total": total,
                }));
                if days.len() >= 30 {
                    break;
                }
            }
        }

        let mut hkeys: Vec<String> = hist
            .hours
            .keys()
            .filter(|k| is_yyyy_mm_dd_hh(k))
            .cloned()
            .collect();
        hkeys.sort();

        let start_idx = hkeys.len().saturating_sub(168);
        let mut avail_set: HashSet<String> = HashSet::new();
        let mut hours = Vec::new();
        for hkey in &hkeys[start_idx..] {
            let hday = &hkey[0..10];
            let hhour = &hkey[11..13];
            avail_set.insert(hday.to_string());
            if day_filter.is_empty() || hday == day_filter {
                let [du, dd, pu, pd] = hist.hours.get(hkey).copied().flatten().unwrap_or([0; 4]);
                let total = du
                    .saturating_add(dd)
                    .saturating_add(pu)
                    .saturating_add(pd);
                if total > 0 || !day_filter.is_empty() {
                    hours.push(json!({
                        "key": hkey,
                        "day": hday,
                        "hour": hhour,
                        "du": du,
                        "dd": dd,
                        "pu": pu,
                        "pd": pd,
                        "direct": du.saturating_add(dd),
                        "proxy": pu.saturating_add(pd),
                        "up": du.saturating_add(pu),
                        "dn": dd.saturating_add(pd),
                        "total": total,
                    }));
                }
            }
        }

        let mut available_days: Vec<String> = avail_set.into_iter().collect();
        available_days.sort_by(|a, b| b.cmp(a));
        let hourly_days = available_days.clone();

        json!({
            "ok": true,
            "success": true,
            "ip": norm_ip,
            "day": day_filter,
            "today": today,
            "now_hour": now_hour,
            "retention": { "days": 30, "hours": 168 },
            "days": days,
            "hours": hours,
            "available_days": available_days,
            "hourly_days": hourly_days,
        })
    }

    // =========================================================================
    // 4. wanpulse
    // =========================================================================
    pub(crate) async fn rpc_wanpulse(&self) -> Value {
        let engine = self.honk.detect_engine().await;
        let caps = self.build_capabilities(&engine).await;
        let mut out = self.build_wanpulse(&caps);

        let now = now_unix_secs() as i64;
        let pol = read_storage_policy(&self.cfg.state_dir);
        let mpts = self.load_wp_mins_merged();

        let mut min_ts: Option<i64> = None;
        let mut max_ts: Option<i64> = None;
        let mut upd_bounds = |t: i64| {
            if t <= 0 {
                return;
            }
            min_ts = Some(min_ts.map_or(t, |prev| prev.min(t)));
            max_ts = Some(max_ts.map_or(t, |prev| prev.max(t)));
        };

        if let Some(first) = mpts.first() {
            upd_bounds(first.ts);
        }
        if let Some(last) = mpts.last() {
            upd_bounds(last.ts);
        }

        if let Some(obj) = out.as_object_mut() {
            // Track bounds over all samples and trim snapshot to the latest 60 (v3 parity).
            if let Some(samples) = obj.get_mut("samples").and_then(|v| v.as_array_mut()) {
                for s in samples.iter() {
                    if let Some(t) = s.get("ts").and_then(val_i64_opt) {
                        upd_bounds(t);
                    }
                }
                if samples.len() > 60 {
                    let drop_n = samples.len() - 60;
                    samples.drain(..drop_n);
                }
            }

            // Format raw hourly accumulator buckets into averaged v3 rows & track bounds.
            let mut persisted_hours = 0usize;
            if let Some(hourly_val) = obj.get("hourly").and_then(|v| v.as_array()) {
                let mut hourly_out = Vec::with_capacity(hourly_val.len());
                for b in hourly_val {
                    let Some(bm) = b.as_object() else { continue };
                    let bts = bm.get("ts").and_then(val_i64_opt).unwrap_or(0);
                    upd_bounds(bts);
                    let n = val_u64(bm.get("n"));
                    let loss = val_u64(bm.get("loss"));
                    let drops = val_u64(bm.get("drops"));
                    let h_str = bm
                        .get("h")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();

                    let cn_n = val_u64(bm.get("cn_n"));
                    let dns_n = val_u64(bm.get("dns_n"));
                    let prx_n = val_u64(bm.get("proxy_n"));

                    let cn_ms = if cn_n > 0 {
                        bm.get("cn_sum")
                            .and_then(val_f64_opt)
                            .map(|s| round1(s / cn_n as f64))
                    } else {
                        bm.get("cn_ms").and_then(val_f64_opt).map(round1)
                    };
                    let cn_max = bm
                        .get("cn_max")
                        .and_then(val_f64_opt)
                        .filter(|&v| v >= 0.0)
                        .map(round1);
                    let dns_ms = if dns_n > 0 {
                        bm.get("dns_sum")
                            .and_then(val_f64_opt)
                            .map(|s| round1(s / dns_n as f64))
                    } else {
                        bm.get("dns_ms").and_then(val_f64_opt).map(round1)
                    };
                    let proxy_ms = if prx_n > 0 {
                        bm.get("proxy_sum")
                            .and_then(val_f64_opt)
                            .map(|s| round1(s / prx_n as f64))
                    } else {
                        bm.get("proxy_ms").and_then(val_f64_opt).map(round1)
                    };
                    let loss_pct = if n > 0 {
                        round1((loss as f64) * 100.0 / (n as f64))
                    } else {
                        bm.get("loss_pct")
                            .and_then(val_f64_opt)
                            .map(round1)
                            .unwrap_or(0.0)
                    };

                    hourly_out.push(json!({
                        "ts": bts,
                        "h": h_str,
                        "n": n,
                        "cn_ms": cn_ms,
                        "cn_max": cn_max,
                        "dns_ms": dns_ms,
                        "proxy_ms": proxy_ms,
                        "loss": loss,
                        "loss_pct": loss_pct,
                        "drops": drops,
                    }));
                }
                persisted_hours = hourly_out.len();
                obj.insert("hourly".to_string(), Value::Array(hourly_out));
            }

            // Cap ip_changes to latest 50 and enrich old_geo/new_geo.
            if let Some(changes_val) = obj.get("ip_changes").and_then(|v| v.as_array()) {
                let start = changes_val.len().saturating_sub(50);
                let mut changes_out = Vec::with_capacity(changes_val.len() - start);
                for c in &changes_val[start..] {
                    if let Some(cm) = c.as_object() {
                        let mut row = cm.clone();
                        let old_ip = cm.get("old_ip").and_then(|v| v.as_str()).unwrap_or("");
                        let new_ip = cm.get("new_ip").and_then(|v| v.as_str()).unwrap_or("");
                        row.insert("old_geo".to_string(), json!(self.geoip.short(old_ip)));
                        row.insert("new_geo".to_string(), json!(self.geoip.short(new_ip)));
                        changes_out.push(Value::Object(row));
                    }
                }
                obj.insert("ip_changes".to_string(), Value::Array(changes_out));
            }

            let doc_ts = obj.get("ts").and_then(val_i64_opt).unwrap_or(now);
            obj.insert("retention_days".to_string(), json!(pol.wan_pulse_days));
            obj.insert("persisted_mins".to_string(), json!(mpts.len()));
            obj.insert("persisted_hours".to_string(), json!(persisted_hours));
            obj.insert("min_ts".to_string(), json!(min_ts.unwrap_or(doc_ts)));
            obj.insert("max_ts".to_string(), json!(max_ts.unwrap_or(doc_ts)));

            let has_wan_target = obj
                .get("wan_target")
                .and_then(|v| v.as_str())
                .is_some_and(|s| !s.is_empty());
            if !has_wan_target {
                obj.insert("wan_target".to_string(), json!("223.5.5.5"));
                if obj
                    .get("wan_target_label")
                    .and_then(|v| v.as_str())
                    .is_none_or(|s| s.is_empty())
                {
                    obj.insert("wan_target_label".to_string(), json!("Public"));
                }
            }
            obj.entry("dns_target".to_string())
                .or_insert_with(|| json!(""));
            obj.entry("proxy_target".to_string())
                .or_insert_with(|| json!(""));
            obj.insert("success".to_string(), json!(true));
            obj.insert("running".to_string(), json!(true));
        }

        out
    }

    // =========================================================================
    // 5. wanpulseseries
    // =========================================================================
    pub(crate) async fn rpc_wanpulseseries(&self, params: &Value) -> Value {
        let now = now_unix_secs() as i64;
        let max_pts = param_usize(params, "max_points", 160).clamp(30, 360);
        let mut span = param_str(params, "span", "").trim().to_ascii_lowercase();
        let rs = param_i64(params, "start_ts");
        let re = param_i64(params, "end_ts");
        let has_custom = matches!((rs, re), (Some(s), Some(e)) if e > s);

        let (mut s_ts, e_ts) = if let (true, Some(s), Some(e)) = (has_custom, rs, re) {
            let et = e.min(now + 60);
            let st = if et - s < 120 { et - 120 } else { s };
            (st, et)
        } else {
            match span.as_str() {
                "15m" => (now - 900, now),
                "1h" => (now - 3600, now),
                "6h" => (now - 21600, now),
                "24h" => (now - 86400, now),
                "7d" => (now - 604800, now),
                "30d" => (now - 2592000, now),
                "90d" => (now - 7776000, now),
                "all" => (0, now),
                _ => {
                    span = "15m".to_string();
                    (now - 900, now)
                }
            }
        };

        let doc: WpDocSeriesSlim =
            read_json_typed::<WpDocSeriesSlim>(&self.tmp_path("zora-wan-pulse.json"))
                .filter(|d| !d.samples.is_empty() || !d.hourly.is_empty() || d.ts.is_some())
                .or_else(|| read_json_typed(&self.state_path("wan_pulse.json")))
                .unwrap_or_default();
        let mpts = self.load_wp_mins_merged();

        let mut earliest: Option<i64> = None;
        let mut day_set: BTreeSet<String> = BTreeSet::new();
        let mut track_ts = |t: i64| {
            if t <= 0 {
                return;
            }
            earliest = Some(earliest.map_or(t, |prev| prev.min(t)));
            day_set.insert(format_local_day(t));
        };

        for s in &doc.samples {
            if let Some(sp) = s.0.as_ref() {
                if let Some(t) = sp.ts {
                    track_ts(t);
                }
            }
        }
        for p in &mpts {
            track_ts(p.ts);
        }
        for b in &doc.hourly {
            if let Some(hb) = b.0.as_ref() {
                if let Some(t) = hb.ts {
                    track_ts(t);
                }
            }
        }
        let available_days: Vec<String> = day_set.into_iter().collect();

        if !has_custom && span == "all" {
            s_ts = match earliest {
                Some(e) if e > 0 && e < e_ts => e,
                _ => e_ts - 900,
            };
            if e_ts - s_ts < 120 {
                s_ts = e_ts - 120;
            }
        }

        // Extract normalized candidate points for each tier within [s_ts, e_ts].
        let mut pts_15s: Vec<WpPoint> = Vec::new();
        let mut prev_q: Option<i64> = None;
        for s in &doc.samples {
            let Some(sp) = s.0.as_ref() else { continue };
            let dp = match sp.drops {
                Some(d) => d.max(0) as u64,
                None => match (sp.q11_drops.filter(|&q| q >= 0), prev_q) {
                    (Some(cur_q), Some(pq)) => {
                        if cur_q >= pq {
                            (cur_q - pq) as u64
                        } else {
                            cur_q as u64
                        }
                    }
                    _ => 0,
                },
            };
            if let Some(cur_q) = sp.q11_drops.filter(|&q| q >= 0) {
                prev_q = Some(cur_q);
            }
            let Some(t) = sp.ts else { continue };
            if t >= s_ts && t <= e_ts {
                let cn = pos_ms(sp.cn_ms);
                pts_15s.push(WpPoint {
                    ts: t,
                    cn_ms: cn,
                    cn_max: cn,
                    dns_ms: pos_ms(sp.dns_ms),
                    proxy_ms: pos_ms(sp.proxy_ms),
                    loss: sp.cn_loss.filter(|&v| v > 0).unwrap_or(0) as u64,
                    drops: dp,
                });
            }
        }
        pts_15s.sort_by_key(|p| p.ts);

        let m_start = s_ts.div_euclid(60) * 60;
        let m_end = e_ts.div_euclid(60) * 60;
        let mut pts_1m: Vec<WpPoint> = Vec::new();
        for p in &mpts {
            if p.ts >= m_start && p.ts <= m_end {
                let cn = pos_ms(p.cn_ms);
                pts_1m.push(WpPoint {
                    ts: p.ts,
                    cn_ms: cn,
                    cn_max: pos_ms(p.cn_max).or(cn),
                    dns_ms: pos_ms(p.dns_ms),
                    proxy_ms: pos_ms(p.proxy_ms),
                    loss: p.loss,
                    drops: p.drops,
                });
            }
        }
        pts_1m.sort_by_key(|p| p.ts);

        let h_start = s_ts.div_euclid(3600) * 3600;
        let h_end = e_ts.div_euclid(3600) * 3600;
        let mut pts_1h: Vec<WpPoint> = Vec::new();
        let mut hourly_probes = 0u64;
        for b in &doc.hourly {
            let Some(hb) = b.0.as_ref() else { continue };
            let Some(t) = hb.ts else { continue };
            if t >= h_start && t <= h_end {
                let cn = if hb.cn_n > 0 {
                    pos_ms(Some(hb.cn_sum / hb.cn_n as f64))
                } else {
                    pos_ms(hb.cn_ms)
                };
                let cn_mx = pos_ms(hb.cn_max).or(cn);
                let dns = if hb.dns_n > 0 {
                    pos_ms(Some(hb.dns_sum / hb.dns_n as f64))
                } else {
                    pos_ms(hb.dns_ms)
                };
                let prx = if hb.proxy_n > 0 {
                    pos_ms(Some(hb.proxy_sum / hb.proxy_n as f64))
                } else {
                    pos_ms(hb.proxy_ms)
                };
                pts_1h.push(WpPoint {
                    ts: t,
                    cn_ms: cn,
                    cn_max: cn_mx,
                    dns_ms: dns,
                    proxy_ms: prx,
                    loss: hb.loss,
                    drops: hb.drops,
                });
                hourly_probes = hourly_probes.saturating_add(hb.n);
            }
        }
        pts_1h.sort_by_key(|p| p.ts);

        // Resolution selection with graceful fallback when preferred tier has 0 points in range.
        let has_live = !pts_15s.is_empty();
        let has_mins = !pts_1m.is_empty();
        let has_hourly = !pts_1h.is_empty();
        let dur = e_ts - s_ts;

        let (mut res, mut base_step, mut raw_pts): (&'static str, u64, Vec<WpPoint>) =
            if (!has_custom && span == "15m") || (dur <= 1800 && has_live) {
                ("15s", 15, pts_15s.clone())
            } else if dur <= 72 * 3600 && has_mins {
                ("1m", 60, pts_1m.clone())
            } else if has_hourly {
                ("1h", 3600, pts_1h.clone())
            } else if has_mins {
                ("1m", 60, pts_1m.clone())
            } else if has_live {
                ("15s", 15, pts_15s.clone())
            } else if dur <= 1800 {
                ("15s", 15, Vec::new())
            } else if dur <= 72 * 3600 {
                ("1m", 60, Vec::new())
            } else {
                ("1h", 3600, Vec::new())
            };

        if raw_pts.is_empty() {
            match res {
                "15s" => {
                    if has_mins {
                        res = "1m";
                        base_step = 60;
                        raw_pts = pts_1m;
                    } else if has_hourly {
                        res = "1h";
                        base_step = 3600;
                        raw_pts = pts_1h;
                    }
                }
                "1m" => {
                    if has_hourly {
                        res = "1h";
                        base_step = 3600;
                        raw_pts = pts_1h;
                    } else if has_live {
                        res = "15s";
                        base_step = 15;
                        raw_pts = pts_15s;
                    }
                }
                _ => {
                    if has_mins {
                        res = "1m";
                        base_step = 60;
                        raw_pts = pts_1m;
                    } else if has_live {
                        res = "15s";
                        base_step = 15;
                        raw_pts = pts_15s;
                    }
                }
            }
        }

        // Exact window summary computed BEFORE downsampling.
        let mut cn_vals: Vec<f64> = Vec::new();
        let mut cn_sum = 0.0f64;
        let mut cn_min: Option<f64> = None;
        let mut cn_max: Option<f64> = None;
        let (mut dns_sum, mut dns_n) = (0.0f64, 0usize);
        let (mut prx_sum, mut prx_n) = (0.0f64, 0usize);
        let (mut loss_cnt, mut drops_sum, mut m_denom) = (0u64, 0u64, 0u64);

        for p in &raw_pts {
            if let Some(cn) = p.cn_ms {
                cn_vals.push(cn);
                cn_sum += cn;
                cn_min = Some(cn_min.map_or(cn, |m| m.min(cn)));
                cn_max = Some(cn_max.map_or(cn, |m| m.max(cn)));
            }
            if let Some(mx) = p.cn_max {
                cn_max = Some(cn_max.map_or(mx, |m| m.max(mx)));
            }
            if let Some(d) = p.dns_ms {
                dns_sum += d;
                dns_n += 1;
            }
            if let Some(pr) = p.proxy_ms {
                prx_sum += pr;
                prx_n += 1;
            }
            loss_cnt = loss_cnt.saturating_add(p.loss);
            drops_sum = drops_sum.saturating_add(p.drops);
            let slot_d = u64::from(p.cn_ms.is_some()).saturating_add(p.loss).max(1);
            m_denom = m_denom.saturating_add(slot_d);
        }

        let cn_p95 = if !cn_vals.is_empty() {
            cn_vals.sort_by(|a, b| a.total_cmp(b));
            let idx = ((cn_vals.len() as f64 * 0.95).ceil() as usize)
                .clamp(1, cn_vals.len())
                - 1;
            Some(round1(cn_vals[idx]))
        } else {
            None
        };

        let loss_pct = if !raw_pts.is_empty() && loss_cnt > 0 {
            let denom = if res == "1h" && hourly_probes > 0 {
                hourly_probes
            } else if res == "15s" {
                raw_pts.len() as u64
            } else {
                m_denom
            };
            if denom > 0 {
                round1(((loss_cnt as f64) * 100.0 / (denom as f64)).min(100.0))
            } else {
                0.0
            }
        } else {
            0.0
        };

        let summary = json!({
            "cn_avg": (!cn_vals.is_empty()).then(|| round1(cn_sum / cn_vals.len() as f64)),
            "cn_p95": cn_p95,
            "cn_max": cn_max.map(round1),
            "cn_min": cn_min.map(round1),
            "dns_avg": (dns_n > 0).then(|| round1(dns_sum / dns_n as f64)),
            "proxy_avg": (prx_n > 0).then(|| round1(prx_sum / prx_n as f64)),
            "loss_cnt": loss_cnt,
            "loss_pct": loss_pct,
            "drops": drops_sum,
            "count": raw_pts.len(),
        });

        // Stride downsampling preserving peak cn_max and summing loss & drops.
        let mut step_sec = base_step;
        let pts = if raw_pts.len() > max_pts {
            let k = raw_pts.len().div_ceil(max_pts);
            step_sec = base_step.saturating_mul(k as u64);
            let mut ds = Vec::with_capacity(raw_pts.len().div_ceil(k));
            let mut i = 0usize;
            while i < raw_pts.len() {
                let j = (i + k).min(raw_pts.len());
                let (mut c_sum, mut c_n) = (0.0f64, 0usize);
                let mut c_max: Option<f64> = None;
                let (mut d_sum, mut d_n) = (0.0f64, 0usize);
                let (mut p_sum, mut p_n) = (0.0f64, 0usize);
                let (mut l_sum, mut dr_sum) = (0u64, 0u64);
                for r in &raw_pts[i..j] {
                    if let Some(cn) = r.cn_ms {
                        c_sum += cn;
                        c_n += 1;
                        c_max = Some(c_max.map_or(cn, |m| m.max(cn)));
                    }
                    if let Some(mx) = r.cn_max {
                        c_max = Some(c_max.map_or(mx, |m| m.max(mx)));
                    }
                    if let Some(d) = r.dns_ms {
                        d_sum += d;
                        d_n += 1;
                    }
                    if let Some(pr) = r.proxy_ms {
                        p_sum += pr;
                        p_n += 1;
                    }
                    l_sum = l_sum.saturating_add(r.loss);
                    dr_sum = dr_sum.saturating_add(r.drops);
                }
                ds.push(WpPoint {
                    ts: raw_pts[i].ts,
                    cn_ms: (c_n > 0).then(|| round1(c_sum / c_n as f64)),
                    cn_max: c_max.map(round1),
                    dns_ms: (d_n > 0).then(|| round1(d_sum / d_n as f64)),
                    proxy_ms: (p_n > 0).then(|| round1(p_sum / p_n as f64)),
                    loss: l_sum,
                    drops: dr_sum,
                });
                i = j;
            }
            ds
        } else {
            raw_pts
        };

        let points_json: Vec<Value> = pts
            .into_iter()
            .map(|p| {
                json!({
                    "ts": p.ts,
                    "cn_ms": p.cn_ms,
                    "cn_max": p.cn_max,
                    "dns_ms": p.dns_ms,
                    "proxy_ms": p.proxy_ms,
                    "loss": p.loss,
                    "drops": p.drops,
                })
            })
            .collect();

        let proxy_active = match doc.proxy_active {
            Some(v) => v,
            None => self.honk.detect_engine().await.engine != "none",
        };

        json!({
            "ok": true,
            "success": true,
            "running": true,
            "resolution": res,
            "step_sec": step_sec,
            "start_ts": s_ts,
            "end_ts": e_ts,
            "min_ts": earliest.unwrap_or(s_ts),
            "max_ts": now,
            "available_days": available_days,
            "points": points_json,
            "summary": summary,
            "proxy_active": proxy_active,
            "wan_target": doc.wan_target,
            "dns_target": doc.dns_target,
            "proxy_target": doc.proxy_target,
        })
    }

    // =========================================================================
    // 6. proxyledger
    // =========================================================================
    pub(crate) async fn rpc_proxyledger(&self, params: &Value) -> Value {
        let range_raw = param_str(params, "range", "");
        let show_stale = param_bool(params, "show_stale", false);

        let engine = self.honk.detect_engine().await;
        let caps = self.build_capabilities(&engine).await;
        let proxy_active = caps
            .get("proxy_active")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        if !proxy_active {
            return self.build_proxyledger_with_live(
                &engine,
                &caps,
                &range_raw,
                show_stale,
                &HashMap::new(),
                &HashMap::new(),
            );
        }

        let (health_map, _health_list, group_now) =
            self.honk.fetch_nodes_and_groups(&engine).await;
        self.build_proxyledger_with_live(
            &engine,
            &caps,
            &range_raw,
            show_stale,
            &health_map,
            &group_now,
        )
    }

    pub(crate) async fn build_proxyledger_live(
        &self,
        engine: &ProxyEngineInfo,
        caps: &Value,
    ) -> Value {
        let proxy_active = caps
            .get("proxy_active")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !proxy_active {
            return self.build_proxyledger_with_live(
                engine,
                caps,
                "total",
                false,
                &HashMap::new(),
                &HashMap::new(),
            );
        }
        let (health_map, _health_list, group_now) = self.honk.fetch_nodes_and_groups(engine).await;
        self.build_proxyledger_with_live(engine, caps, "total", false, &health_map, &group_now)
    }

    pub(crate) fn build_proxyledger_with_live(
        &self,
        engine: &ProxyEngineInfo,
        caps: &Value,
        range_raw: &str,
        show_stale: bool,
        health_map: &HashMap<String, HonkNodeHealth>,
        group_now: &HashMap<String, String>,
    ) -> Value {
        let now = now_unix_secs() as i64;
        let window = resolve_proxyledger_window(now, range_raw);
        let rng = window.range.as_str();
        let proxy_active = caps
            .get("proxy_active")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        if !proxy_active {
            return json!({
                "success": true,
                "running": true,
                "available": false,
                "engine": "none",
                "range": rng,
                "show_stale": show_stale,
                "reason": "未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核，无法采集代理节点与出口组消耗",
                "stale_groups": 0,
                "stale_nodes": 0,
                "stale_count": 0,
                "groups": [],
                "nodes": [],
                "hosts": [],
                "budgets": {},
            });
        }

        let st: AppStatsLedgerSlim = if self.sqlite_only_history() {
            let doc = crate::history_db::run_blocking_db(|| self.load_proxy_ledger_doc());
            serde_json::to_value(&doc)
                .ok()
                .and_then(|v| serde_json::from_value::<AppStatsLedgerSlim>(v).ok())
                .unwrap_or_default()
        } else {
            read_json_typed(&self.appstats_read_path()).unwrap_or_default()
        };
        let raw_budgets = self
            .cache
            .load_object_or_empty(&self.state_path("proxy_budget.json"));
        let b_nodes_map = raw_budgets
            .get("nodes")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let b_groups_map = raw_budgets
            .get("groups")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        let budgets_out = json!({
            "nodes": Value::Object(b_nodes_map.clone()),
            "groups": Value::Object(b_groups_map.clone()),
        });

        let mut active_g: HashSet<String> = HashSet::new();
        let mut gnow_leaves: HashSet<String> = HashSet::new();
        for (gname, leaf) in group_now {
            if !gname.is_empty() && !is_non_proxy_ob(gname) {
                active_g.insert(gname.clone());
            }
            if !leaf.is_empty() && !is_non_proxy_ob(leaf) {
                gnow_leaves.insert(leaf.clone());
            }
        }
        let mut active_n: HashSet<String> = HashSet::new();
        for nname in health_map.keys() {
            if !nname.is_empty() && !is_non_proxy_ob(nname) {
                active_n.insert(nname.clone());
            }
        }
        for leaf in gnow_leaves {
            if !active_g.contains(&leaf) {
                active_n.insert(leaf);
            }
        }
        let has_live_g = !active_g.is_empty();
        let has_live_n = !active_n.is_empty();

        // Count stale groups & nodes across total, daily buckets, and budgets.
        let mut all_g: HashSet<&str> = HashSet::new();
        let mut all_n: HashSet<&str> = HashSet::new();
        for k in st.proxy.keys() {
            all_g.insert(k.as_str());
        }
        for k in st.node.keys() {
            all_n.insert(k.as_str());
        }
        for pd in st.pdays.values().filter_map(|m| m.0.as_ref()) {
            for k in pd.g.keys() {
                all_g.insert(k.as_str());
            }
            for k in pd.n.keys() {
                all_n.insert(k.as_str());
            }
        }
        for k in b_groups_map.keys() {
            all_g.insert(k.as_str());
        }
        for k in b_nodes_map.keys() {
            all_n.insert(k.as_str());
        }

        let count_stale = |keys: &HashSet<&str>, has_live: bool, act: &HashSet<String>| -> usize {
            keys.iter()
                .filter(|&&k| is_non_proxy_ob(k) || (has_live && !act.contains(k)))
                .count()
        };
        let stale_groups = count_stale(&all_g, has_live_g, &active_g);
        let stale_nodes = count_stale(&all_n, has_live_n, &active_n);

        // Select or aggregate group/node/host maps for requested range.
        let mut g_map: HashMap<String, u64> = HashMap::new();
        let mut n_map: HashMap<String, u64> = HashMap::new();
        let mut ph_agg: HashMap<String, AggHostEntry> = HashMap::new();

        if let Some((ref start_day, ref end_day)) = window.span {
            let month_pfx = end_day.get(0..8).unwrap_or("");
            for (d, maybe_pd) in st.pdays {
                let Some(pd) = maybe_pd.0 else { continue };
                let matched = if rng == "month" {
                    d.starts_with(month_pfx)
                        && d.as_str() >= start_day.as_str()
                        && d.as_str() <= end_day.as_str()
                } else {
                    d.as_str() >= start_day.as_str() && d.as_str() <= end_day.as_str()
                };
                if !matched {
                    continue;
                }
                for (g, v) in pd.g {
                    let entry = g_map.entry(g).or_insert(0);
                    *entry = entry.saturating_add(v);
                }
                for (n, v) in pd.n {
                    let entry = n_map.entry(n).or_insert(0);
                    *entry = entry.saturating_add(v);
                }
                for (host, maybe_e) in pd.h {
                    if let Some(e) = maybe_e.0 {
                        let dst = ph_agg.entry(host).or_default();
                        dst.b = dst.b.saturating_add(e.b);
                        add_ob_bytes(&mut dst.g, &e.g, e.b);
                        add_ob_bytes(&mut dst.n, &e.n, e.b);
                    }
                }
            }
        } else {
            g_map = st.proxy;
            n_map = st.node;
            for (host, maybe_e) in st.ph {
                if let Some(e) = maybe_e.0 {
                    let dst = ph_agg.entry(host).or_default();
                    dst.b = dst.b.saturating_add(e.b);
                    add_ob_bytes(&mut dst.g, &e.g, e.b);
                    add_ob_bytes(&mut dst.n, &e.n, e.b);
                }
            }
        }

        let mut group_hosts: HashMap<String, HashMap<String, u64>> = HashMap::new();
        let mut node_hosts: HashMap<String, HashMap<String, u64>> = HashMap::new();
        let mut hosts_list: Vec<(String, u64, String, String)> = Vec::new();

        for (host, e) in &ph_agg {
            let (clean_g, clean_g_sum, has_raw_g) = clean_ob_map(&e.g, &mut group_hosts, host);
            let (clean_n, _, _) = clean_ob_map(&e.n, &mut node_hosts, host);
            let eff_hb = if has_raw_g { clean_g_sum } else { e.b };
            if eff_hb > 0 {
                hosts_list.push((host.clone(), eff_hb, top_key(&clean_g), top_key(&clean_n)));
            }
        }
        hosts_list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        hosts_list.truncate(30);
        let hosts_out: Vec<Value> = hosts_list
            .into_iter()
            .map(|(host, bytes, group, node)| {
                json!({
                    "host": host,
                    "bytes": bytes,
                    "group": group,
                    "node": node,
                })
            })
            .collect();

        let groups_out = build_ledger_rows(
            &g_map,
            has_live_g,
            &active_g,
            &b_groups_map,
            &group_hosts,
            show_stale,
        );
        let nodes_out = build_ledger_rows(
            &n_map,
            has_live_n,
            &active_n,
            &b_nodes_map,
            &node_hosts,
            show_stale,
        );

        let engine_str = caps
            .get("proxy_engine")
            .and_then(Value::as_str)
            .unwrap_or(&engine.engine);
        let engine_label = caps
            .get("proxy_label")
            .and_then(Value::as_str)
            .unwrap_or(&engine.label);

        json!({
            "success": true,
            "running": true,
            "available": true,
            "engine": engine_str,
            "engine_label": engine_label,
            "range": rng,
            "show_stale": show_stale,
            "stale_groups": stale_groups,
            "stale_nodes": stale_nodes,
            "stale_count": stale_groups + stale_nodes,
            "groups": groups_out,
            "nodes": nodes_out,
            "hosts": hosts_out,
            "budgets": budgets_out,
        })
    }

    // =========================================================================
    // 7. flows
    // =========================================================================
    pub(crate) async fn rpc_flows(&self) -> Value {
        self.rpc_flows_at(DEFAULT_HONK_ADDR).await
    }

    async fn rpc_flows_at(&self, addr: &str) -> Value {
        let secret = self.honk.read_secret();
        if secret.is_empty() {
            return json!({
                "success": false,
                "error": "no honk secret",
            });
        }

        let Ok(doc) = self
            .honk
            .http_get_json(addr, "/api/v1/flows?limit=300&detail=full", &secret)
            .await
        else {
            return json!({
                "success": true,
                "running": true,
                "flows": [],
                "by_outbound": [],
            });
        };

        let raw_flows: &[Value] = match &doc {
            Value::Object(map) => map
                .get("flows")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]),
            Value::Array(arr) => arr.as_slice(),
            _ => {
                return json!({
                    "success": true,
                    "running": true,
                    "flows": [],
                    "by_outbound": [],
                });
            }
        };

        let mut flows_out = Vec::with_capacity(raw_flows.len());
        let mut by_ob_map: HashMap<String, u64> = HashMap::new();
        let mut by_dscp_map: HashMap<u64, (String, u64)> = HashMap::new();

        for item in raw_flows {
            let Some(f) = item.as_object() else {
                continue;
            };
            let inp = f.get("input").and_then(Value::as_object);
            let src_raw = inp
                .and_then(|i| i.get("src"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let (src_ip, sport) = parse_src_host_port(src_raw);
            let dst = inp
                .and_then(|i| i.get("dst"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let dscp = val_u64(inp.and_then(|i| i.get("dscp")));
            let dn = dscp_name(dscp);
            let role = dscp_role(dscp);
            let mark = val_u64(inp.and_then(|i| i.get("mark")));
            let ob = f
                .get("outbound")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("unknown");

            let mut row = Map::with_capacity(12);
            row.insert("src".to_string(), Value::String(src_ip.to_string()));
            row.insert("sport".to_string(), Value::String(sport.to_string()));
            row.insert("dst".to_string(), Value::String(dst.to_string()));
            if let Some(dom) = inp.and_then(|i| i.get("domain")).filter(|v| !v.is_null()) {
                row.insert("domain".to_string(), dom.clone());
            }
            row.insert("outbound".to_string(), Value::String(ob.to_string()));
            row.insert("dscp".to_string(), json!(dscp));
            row.insert("dscp_name".to_string(), Value::String(dn.clone()));
            row.insert("dscp_role".to_string(), Value::String(role.to_string()));
            row.insert("mark".to_string(), json!(mark));
            if let Some(st) = f.get("state").filter(|v| !v.is_null()) {
                row.insert("state".to_string(), st.clone());
            }
            if let Some(rule) = f.get("rule_expression").filter(|v| !v.is_null()) {
                row.insert("rule".to_string(), rule.clone());
            }
            if let Some(net) = f.get("network").filter(|v| !v.is_null()) {
                row.insert("network".to_string(), net.clone());
            }
            flows_out.push(Value::Object(row));

            *by_ob_map.entry(ob.to_string()).or_insert(0) += 1;
            let de = by_dscp_map.entry(dscp).or_insert_with(|| (dn, 0));
            de.1 += 1;
        }

        let mut by_ob_pairs: Vec<(String, u64)> = by_ob_map.into_iter().collect();
        by_ob_pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let by_outbound: Vec<Value> = by_ob_pairs
            .into_iter()
            .map(|(outbound, flows)| json!({ "outbound": outbound, "flows": flows }))
            .collect();

        let mut by_dscp_rows: Vec<(u64, String, u64)> = by_dscp_map
            .into_iter()
            .map(|(dscp, (name, count))| (dscp, name, count))
            .collect();
        by_dscp_rows.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
        let by_dscp: Vec<Value> = by_dscp_rows
            .into_iter()
            .map(|(dscp, name, count)| json!({ "dscp": dscp, "name": name, "count": count }))
            .collect();

        json!({
            "success": true,
            "running": true,
            "flows": flows_out,
            "by_outbound": by_outbound,
            "by_dscp": by_dscp,
        })
    }

    // =========================================================================
    // Private RRD loaders (strictly read-only, zero-DOM)
    // =========================================================================
    fn load_traffic_mins_merged(
        &self,
        db_mins: Vec<crate::history_db::TrafficMinDbRow>,
    ) -> Vec<TrafficMinTuple> {
        let doc: TrafficMinsDocSlim =
            read_json_typed::<TrafficMinsDocSlim>(&self.tmp_path("zora-traffic-mins.json"))
                .filter(|d| {
                    !d.pts.is_empty()
                        || d.m.as_ref().is_some_and(|m| !m.is_empty())
                        || d.last_flush > 0
                })
                .or_else(|| {
                    if self.sqlite_only_history() {
                        None
                    } else {
                        read_json_typed(&self.state_path("traffic_mins.json"))
                    }
                })
                .unwrap_or_default();

        let mut pts: Vec<TrafficMinTuple> = Vec::new();
        if !doc.pts.is_empty() {
            pts.reserve(doc.pts.len());
            for item in doc.pts.into_iter().flatten() {
                if item.t > 0 {
                    pts.push(TrafficMinTuple {
                        t: item.t.div_euclid(60) * 60,
                        dd: item.dd,
                        du: item.du,
                        pd: item.pd,
                        pu: item.pu,
                    });
                }
            }
        } else if let Some(legacy_m) = doc.m {
            pts.reserve(legacy_m.len());
            for (k, arr) in legacy_m {
                if let Ok(ts) = k.parse::<i64>() {
                    if ts > 0 {
                        pts.push(TrafficMinTuple {
                            t: ts.div_euclid(60) * 60,
                            dd: arr.first().map_or(0, |v| v.0),
                            du: arr.get(1).map_or(0, |v| v.0),
                            pd: arr.get(2).map_or(0, |v| v.0),
                            pu: arr.get(3).map_or(0, |v| v.0),
                        });
                    }
                }
            }
        }
        pts.sort_by_key(|p| p.t);

        if let Some(mc) =
            read_json_typed::<TrafficMinCurSlim>(&self.tmp_path("zora-traffic-mincur.json"))
        {
            if let Some(raw_t) = mc.t.filter(|&t| t > 0) {
                let min_ts = raw_t.div_euclid(60) * 60;
                match pts.binary_search_by_key(&min_ts, |p| p.t) {
                    Ok(idx) => {
                        let slot = &mut pts[idx];
                        slot.dd = slot.dd.saturating_add(mc.dd);
                        slot.du = slot.du.saturating_add(mc.du);
                        slot.pd = slot.pd.saturating_add(mc.pd);
                        slot.pu = slot.pu.saturating_add(mc.pu);
                    }
                    Err(idx) => {
                        pts.insert(
                            idx,
                            TrafficMinTuple {
                                t: min_ts,
                                dd: mc.dd,
                                du: mc.du,
                                pd: mc.pd,
                                pu: mc.pu,
                            },
                        );
                    }
                }
            }
        }

        let mut by_t: BTreeMap<i64, TrafficMinTuple> =
            pts.into_iter().map(|p| (p.t, p)).collect();
        for row in db_mins {
            by_t.entry(row.ts).or_insert(TrafficMinTuple {
                t: row.ts,
                dd: row.dd,
                du: row.du,
                pd: row.pd,
                pu: row.pu,
            });
        }
        by_t.into_values().collect()
    }

    fn load_wp_mins_merged(&self) -> Vec<WpMinTuple> {
        let doc: WpMinsDocSlim =
            read_json_typed::<WpMinsDocSlim>(&self.tmp_path("zora-wan-pulse-mins.json"))
                .filter(|d| !d.pts.is_empty() || d.last_flush > 0)
                .or_else(|| read_json_typed(&self.state_path("wan_pulse_mins.json")))
                .unwrap_or_default();

        let mut pts: Vec<WpMinTuple> = doc
            .pts
            .into_iter()
            .flatten()
            .filter(|p| p.ts > 0)
            .map(|mut p| {
                p.ts = p.ts.div_euclid(60) * 60;
                p
            })
            .collect();
        pts.sort_by_key(|p| p.ts);

        if let Some(mc) =
            read_json_typed::<WpMinCurSlim>(&self.tmp_path("zora-wan-pulse-mincur.json"))
        {
            if let Some(raw_t) = mc.t.filter(|&t| t > 0) {
                if mc.n > 0 {
                    let min_ts = raw_t.div_euclid(60) * 60;
                    let tup = WpMinTuple {
                        ts: min_ts,
                        cn_ms: (mc.cn_n > 0).then(|| round1(mc.cn_sum / mc.cn_n as f64)),
                        cn_max: if mc.cn_n > 0 { pos_ms(mc.cn_max) } else { None },
                        dns_ms: (mc.dns_n > 0).then(|| round1(mc.dns_sum / mc.dns_n as f64)),
                        proxy_ms: (mc.proxy_n > 0)
                            .then(|| round1(mc.proxy_sum / mc.proxy_n as f64)),
                        loss: mc.loss,
                        drops: mc.drops,
                    };
                    match pts.binary_search_by_key(&min_ts, |p| p.ts) {
                        Ok(idx) => pts[idx] = tup,
                        Err(idx) => pts.insert(idx, tup),
                    }
                }
            }
        }

        pts
    }
}

// =============================================================================
// Zero-DOM streaming models & custom serde visitors
// =============================================================================

#[derive(Debug, Default, Deserialize)]
struct TrafficHistTotalsSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    hours: Option<HashMap<String, MaybeObj<TrafficTotalsBucketSlim>>>,
    #[serde(default, deserialize_with = "de_opt_map")]
    days: Option<HashMap<String, MaybeObj<TrafficTotalsBucketSlim>>>,
}

#[derive(Debug, Default, Deserialize)]
struct TrafficTotalsBucketSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pu: u64,
}

#[derive(Debug, Clone, Copy)]
struct TrafficMinTuple {
    t: i64,
    dd: u64,
    du: u64,
    pd: u64,
    pu: u64,
}

#[derive(Debug, Clone, Copy)]
struct TrafficSeriesPt {
    t: i64,
    dd: u64,
    du: u64,
    pd: u64,
    pu: u64,
}

impl TrafficSeriesPt {
    fn zero(t: i64) -> Self {
        Self {
            t,
            dd: 0,
            du: 0,
            pd: 0,
            pu: 0,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
struct TrafficMinsDocSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    last_flush: u64,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    pts: Vec<Option<TrafficMinTuple>>,
    #[serde(default, deserialize_with = "de_opt_map")]
    m: Option<HashMap<String, Vec<LenientU64>>>,
}

#[derive(Debug, Default, Deserialize)]
struct TrafficMinCurSlim {
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    t: Option<i64>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pu: u64,
}

#[derive(Debug, Default, Deserialize)]
struct WpDocSeriesSlim {
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    ts: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_bool")]
    proxy_active: Option<bool>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    wan_target: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    dns_target: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    proxy_target: String,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    samples: Vec<MaybeObj<WpSampleSlim>>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    hourly: Vec<MaybeObj<WpHourlySlim>>,
}

#[derive(Debug, Default, Deserialize)]
struct WpSampleSlim {
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    ts: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    cn_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    dns_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    proxy_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    cn_loss: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    drops: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    q11_drops: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
struct WpHourlySlim {
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    ts: Option<i64>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    n: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    loss: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    drops: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    cn_n: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dns_n: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    proxy_n: u64,
    #[serde(default, deserialize_with = "de_f64_or_zero")]
    cn_sum: f64,
    #[serde(default, deserialize_with = "de_f64_or_zero")]
    dns_sum: f64,
    #[serde(default, deserialize_with = "de_f64_or_zero")]
    proxy_sum: f64,
    #[serde(default, deserialize_with = "de_opt_f64")]
    cn_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    cn_max: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    dns_ms: Option<f64>,
    #[serde(default, deserialize_with = "de_opt_f64")]
    proxy_ms: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
struct WpMinTuple {
    ts: i64,
    cn_ms: Option<f64>,
    cn_max: Option<f64>,
    dns_ms: Option<f64>,
    proxy_ms: Option<f64>,
    loss: u64,
    drops: u64,
}

#[derive(Debug, Clone, Copy)]
struct WpPoint {
    ts: i64,
    cn_ms: Option<f64>,
    cn_max: Option<f64>,
    dns_ms: Option<f64>,
    proxy_ms: Option<f64>,
    loss: u64,
    drops: u64,
}

#[derive(Debug, Default, Deserialize)]
struct WpMinsDocSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    last_flush: u64,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    pts: Vec<Option<WpMinTuple>>,
}

#[derive(Debug, Default, Deserialize)]
struct WpMinCurSlim {
    #[serde(default, deserialize_with = "de_opt_i64_lenient")]
    t: Option<i64>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    n: u64,
    #[serde(default, deserialize_with = "de_f64_or_zero")]
    cn_sum: f64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    cn_n: u64,
    #[serde(default, deserialize_with = "de_opt_f64")]
    cn_max: Option<f64>,
    #[serde(default, deserialize_with = "de_f64_or_zero")]
    dns_sum: f64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    dns_n: u64,
    #[serde(default, deserialize_with = "de_f64_or_zero")]
    proxy_sum: f64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    proxy_n: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    loss: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    drops: u64,
}

#[derive(Debug, Default, Deserialize)]
struct AppStatsLedgerSlim {
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    proxy: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    node: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    ph: HashMap<String, MaybeObj<PhHostEntrySlim>>,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    pdays: HashMap<String, MaybeObj<PdayEntrySlim>>,
}

#[derive(Debug, Default, Deserialize)]
struct PhHostEntrySlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    b: u64,
    #[serde(default)]
    g: ObBytesField,
    #[serde(default)]
    n: ObBytesField,
}

#[derive(Debug, Default, Deserialize)]
struct PdayEntrySlim {
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    g: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    n: HashMap<String, u64>,
    #[serde(default, deserialize_with = "de_map_or_empty")]
    h: HashMap<String, MaybeObj<PhHostEntrySlim>>,
}

#[derive(Debug, Default)]
enum ObBytesField {
    #[default]
    Empty,
    Single(String),
    Map(HashMap<String, u64>),
}

#[derive(Debug, Default)]
struct AggHostEntry {
    b: u64,
    g: HashMap<String, u64>,
    n: HashMap<String, u64>,
}

#[derive(Debug, Default)]
struct DeviceTrafficHistSlim {
    days: HashMap<String, Option<[u64; 4]>>,
    hours: HashMap<String, Option<[u64; 4]>>,
}

// ---------- Lenient scalar/tuple/map deserializers ----------

#[derive(Debug, Default, Clone, Copy)]
struct LenientU64(u64);

impl<'de> Deserialize<'de> for LenientU64 {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        Ok(Self(de_u64_lenient(de)?))
    }
}

#[derive(Debug, Default, Clone, Copy)]
struct LenientOptI64(Option<i64>);

impl<'de> Deserialize<'de> for LenientOptI64 {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        Ok(Self(de_opt_i64_lenient(de)?))
    }
}

#[derive(Debug, Default, Clone, Copy)]
struct LenientOptF64(Option<f64>);

impl<'de> Deserialize<'de> for LenientOptF64 {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        Ok(Self(de_opt_f64(de)?))
    }
}

fn de_opt_i64_lenient<'de, D: Deserializer<'de>>(de: D) -> Result<Option<i64>, D::Error> {
    struct OptI64Visitor;
    impl<'de> Visitor<'de> for OptI64Visitor {
        type Value = Option<i64>;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("an optional integer or numeric string")
        }

        fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
            Ok(Some(v))
        }

        fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
            Ok(i64::try_from(v).ok())
        }

        fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
            if v.is_finite() && v >= (i64::MIN as f64) && v <= (i64::MAX as f64) {
                Ok(Some(v as i64))
            } else {
                Ok(None)
            }
        }

        fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
            let s = v.trim();
            if let Ok(n) = s.parse::<i64>() {
                return Ok(Some(n));
            }
            if let Ok(f) = s.parse::<f64>() {
                if f.is_finite() && f >= (i64::MIN as f64) && f <= (i64::MAX as f64) {
                    return Ok(Some(f as i64));
                }
            }
            Ok(None)
        }

        fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_some<D2: Deserializer<'de>>(self, d: D2) -> Result<Self::Value, D2::Error> {
            d.deserialize_any(self)
        }

        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(None)
        }

        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok(None)
        }
    }
    de.deserialize_any(OptI64Visitor)
}

fn de_f64_or_zero<'de, D: Deserializer<'de>>(de: D) -> Result<f64, D::Error> {
    Ok(de_opt_f64(de)?.filter(|v| v.is_finite()).unwrap_or(0.0))
}

impl<'de> Deserialize<'de> for TrafficMinTuple {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        struct TupleVisitor;
        impl<'de> Visitor<'de> for TupleVisitor {
            type Value = TrafficMinTuple;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a 5-element traffic minute tuple [t, dd, du, pd, pu]")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let t = seq
                    .next_element::<LenientOptI64>()?
                    .and_then(|v| v.0)
                    .unwrap_or(0);
                let dd = seq.next_element::<LenientU64>()?.map_or(0, |v| v.0);
                let du = seq.next_element::<LenientU64>()?.map_or(0, |v| v.0);
                let pd = seq.next_element::<LenientU64>()?.map_or(0, |v| v.0);
                let pu = seq.next_element::<LenientU64>()?.map_or(0, |v| v.0);
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(TrafficMinTuple { t, dd, du, pd, pu })
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(TrafficMinTuple {
                    t: 0,
                    dd: 0,
                    du: 0,
                    pd: 0,
                    pu: 0,
                })
            }
        }
        de.deserialize_any(TupleVisitor)
    }
}

impl<'de> Deserialize<'de> for WpMinTuple {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        struct WpTupleVisitor;
        impl<'de> Visitor<'de> for WpTupleVisitor {
            type Value = WpMinTuple;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a 7-element WAN pulse minute tuple")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let ts = seq
                    .next_element::<LenientOptI64>()?
                    .and_then(|v| v.0)
                    .unwrap_or(0);
                let cn_ms = pos_ms(seq.next_element::<LenientOptF64>()?.and_then(|v| v.0));
                let cn_max = pos_ms(seq.next_element::<LenientOptF64>()?.and_then(|v| v.0));
                let dns_ms = pos_ms(seq.next_element::<LenientOptF64>()?.and_then(|v| v.0));
                let proxy_ms = pos_ms(seq.next_element::<LenientOptF64>()?.and_then(|v| v.0));
                let loss = seq.next_element::<LenientU64>()?.map_or(0, |v| v.0);
                let drops = seq.next_element::<LenientU64>()?.map_or(0, |v| v.0);
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(WpMinTuple {
                    ts,
                    cn_ms,
                    cn_max,
                    dns_ms,
                    proxy_ms,
                    loss,
                    drops,
                })
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(WpMinTuple {
                    ts: 0,
                    cn_ms: None,
                    cn_max: None,
                    dns_ms: None,
                    proxy_ms: None,
                    loss: 0,
                    drops: 0,
                })
            }
        }
        de.deserialize_any(WpTupleVisitor)
    }
}

impl<'de> Deserialize<'de> for ObBytesField {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        struct ObVisitor;
        impl<'de> Visitor<'de> for ObVisitor {
            type Value = ObBytesField;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a string outbound name or map of outbound -> bytes")
            }

            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                if v.is_empty() {
                    Ok(ObBytesField::Empty)
                } else {
                    Ok(ObBytesField::Single(v.to_string()))
                }
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut out = HashMap::new();
                while let Some((k, v)) = map.next_entry::<String, LenientU64>()? {
                    out.insert(k, v.0);
                }
                if out.is_empty() {
                    Ok(ObBytesField::Empty)
                } else {
                    Ok(ObBytesField::Map(out))
                }
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(ObBytesField::Empty)
            }

            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(ObBytesField::Empty)
            }

            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(ObBytesField::Empty)
            }

            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(ObBytesField::Empty)
            }

            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(ObBytesField::Empty)
            }

            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(ObBytesField::Empty)
            }

            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(ObBytesField::Empty)
            }

            fn visit_some<D2: Deserializer<'de>>(self, d: D2) -> Result<Self::Value, D2::Error> {
                d.deserialize_any(self)
            }
        }
        de.deserialize_any(ObVisitor)
    }
}

// ---------- Single-IP zero-DOM streaming for `devicetraffic` ----------

struct FourWayArrayOpt(Option<[u64; 4]>);

impl<'de> Deserialize<'de> for FourWayArrayOpt {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        struct ArrVisitor;
        impl<'de> Visitor<'de> for ArrVisitor {
            type Value = FourWayArrayOpt;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a 4-element u64 traffic array [du, dd, pu, pd]")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut arr = [0u64; 4];
                let mut i = 0usize;
                while let Some(v) = seq.next_element::<LenientU64>()? {
                    if i < 4 {
                        arr[i] = v.0;
                    }
                    i += 1;
                }
                Ok(FourWayArrayOpt(Some(arr)))
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(FourWayArrayOpt(None))
            }

            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }

            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }

            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }

            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }

            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }

            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }

            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(FourWayArrayOpt(None))
            }
        }
        de.deserialize_any(ArrVisitor)
    }
}

struct DevMapForIpSeed<'a> {
    target_ip: &'a str,
}

impl<'de> DeserializeSeed<'de> for DevMapForIpSeed<'_> {
    type Value = Option<[u64; 4]>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for DevMapForIpSeed<'_> {
    type Value = Option<[u64; 4]>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a bucket dev map")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut found = None;
        while let Some(k) = map.next_key::<String>()? {
            if k == self.target_ip {
                found = map.next_value::<FourWayArrayOpt>()?.0;
            } else {
                let _ = map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(found)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(None)
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
}

struct BucketDevForIpSeed<'a> {
    target_ip: &'a str,
}

impl<'de> DeserializeSeed<'de> for BucketDevForIpSeed<'_> {
    type Value = Option<[u64; 4]>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for BucketDevForIpSeed<'_> {
    type Value = Option<[u64; 4]>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a traffic history bucket object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut dev_val = None;
        while let Some(k) = map.next_key::<String>()? {
            if k == "dev" {
                dev_val = map.next_value_seed(DevMapForIpSeed {
                    target_ip: self.target_ip,
                })?;
            } else {
                let _ = map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(dev_val)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(None)
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(None)
    }

    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(None)
    }
}

struct BucketsMapForIpSeed<'a> {
    target_ip: &'a str,
}

impl<'de> DeserializeSeed<'de> for BucketsMapForIpSeed<'_> {
    type Value = HashMap<String, Option<[u64; 4]>>;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for BucketsMapForIpSeed<'_> {
    type Value = HashMap<String, Option<[u64; 4]>>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a map of day/hour buckets")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = HashMap::new();
        while let Some(k) = map.next_key::<String>()? {
            let v = map.next_value_seed(BucketDevForIpSeed {
                target_ip: self.target_ip,
            })?;
            out.insert(k, v);
        }
        Ok(out)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(HashMap::new())
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }

    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }

    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }

    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }

    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }

    fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
        Ok(HashMap::new())
    }
}

struct TrafficHistForIpSeed<'a> {
    target_ip: &'a str,
}

impl<'de> DeserializeSeed<'de> for TrafficHistForIpSeed<'_> {
    type Value = DeviceTrafficHistSlim;

    fn deserialize<D: Deserializer<'de>>(self, de: D) -> Result<Self::Value, D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for TrafficHistForIpSeed<'_> {
    type Value = DeviceTrafficHistSlim;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a traffic history JSON object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut out = DeviceTrafficHistSlim::default();
        while let Some(k) = map.next_key::<String>()? {
            match k.as_str() {
                "days" => {
                    out.days = map.next_value_seed(BucketsMapForIpSeed {
                        target_ip: self.target_ip,
                    })?;
                }
                "hours" => {
                    out.hours = map.next_value_seed(BucketsMapForIpSeed {
                        target_ip: self.target_ip,
                    })?;
                }
                _ => {
                    let _ = map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(out)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(DeviceTrafficHistSlim::default())
    }

    fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DeviceTrafficHistSlim::default())
    }

    fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
        Ok(DeviceTrafficHistSlim::default())
    }
}

fn read_traffic_hist_for_ip(path: &Path, target_ip: &str) -> Option<DeviceTrafficHistSlim> {
    let file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_READ_BYTES {
        return None;
    }
    let reader = BufReader::with_capacity(TELEMETRY_STREAM_BUF, file);
    let mut de = serde_json::Deserializer::from_reader(reader);
    TrafficHistForIpSeed { target_ip }.deserialize(&mut de).ok()
}

// =============================================================================
// Ledger, DSCP, time, and numeric helpers
// =============================================================================

fn add_ob_bytes(dst: &mut HashMap<String, u64>, field: &ObBytesField, hb: u64) {
    match field {
        ObBytesField::Map(m) => {
            for (k, &v) in m {
                let entry = dst.entry(k.clone()).or_insert(0);
                *entry = entry.saturating_add(v);
            }
        }
        ObBytesField::Single(s) => {
            if !s.is_empty() {
                let entry = dst.entry(s.clone()).or_insert(0);
                *entry = entry.saturating_add(hb);
            }
        }
        ObBytesField::Empty => {}
    }
}

fn clean_ob_map(
    raw: &HashMap<String, u64>,
    hosts_agg: &mut HashMap<String, HashMap<String, u64>>,
    host: &str,
) -> (HashMap<String, u64>, u64, bool) {
    let mut clean = HashMap::new();
    let mut sum = 0u64;
    let mut has_raw = false;
    for (k, &v) in raw {
        has_raw = true;
        if !is_non_proxy_ob(k) && v > 0 {
            clean.insert(k.clone(), v);
            sum = sum.saturating_add(v);
            let hmap = hosts_agg.entry(k.clone()).or_default();
            let he = hmap.entry(host.to_string()).or_insert(0);
            *he = he.saturating_add(v);
        }
    }
    (clean, sum, has_raw)
}

fn top_key(map: &HashMap<String, u64>) -> String {
    let mut best_k = "";
    let mut best_v = 0u64;
    for (k, &v) in map {
        if v > best_v || (v == best_v && v > 0 && k.as_str() < best_k) {
            best_k = k.as_str();
            best_v = v;
        }
    }
    best_k.to_string()
}

fn build_ledger_rows(
    src_map: &HashMap<String, u64>,
    has_live: bool,
    active_set: &HashSet<String>,
    budget_map: &Map<String, Value>,
    hosts_map: &HashMap<String, HashMap<String, u64>>,
    show_stale: bool,
) -> Vec<Value> {
    let mut rows: Vec<(u64, String, Value)> = Vec::new();
    for (name, &bytes) in src_map {
        if is_non_proxy_ob(name) {
            continue;
        }
        let is_act = !has_live || active_set.contains(name);
        if !(show_stale || is_act) {
            continue;
        }
        let cfg = budget_map.get(name).and_then(Value::as_object);
        let mult = cfg
            .and_then(|c| c.get("mult"))
            .and_then(val_f64_opt)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(1.0);
        let limit_gb = cfg
            .and_then(|c| c.get("limit_gb"))
            .and_then(val_f64_opt)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(0.0);
        let effective_bytes = ((bytes as f64) * mult).floor() as u64;
        let top_hosts = hosts_map
            .get(name)
            .map(|m| top_hosts_json(m, 5))
            .unwrap_or_default();
        rows.push((
            effective_bytes,
            name.clone(),
            json!({
                "name": name,
                "bytes": bytes,
                "mult": mult,
                "effective_bytes": effective_bytes,
                "limit_gb": limit_gb,
                "active": is_act,
                "top_hosts": top_hosts,
            }),
        ));
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    rows.into_iter().map(|(_, _, v)| v).collect()
}

fn dscp_name(dscp: u64) -> String {
    match dscp {
        0 => "cs0".to_string(),
        8 => "cs1".to_string(),
        10 => "af11".to_string(),
        12 => "af12".to_string(),
        14 => "af13".to_string(),
        16 => "cs2".to_string(),
        18 => "af21".to_string(),
        20 => "af22".to_string(),
        22 => "af23".to_string(),
        24 => "cs3".to_string(),
        26 => "af31".to_string(),
        28 => "af32".to_string(),
        30 => "af33".to_string(),
        32 => "cs4".to_string(),
        34 => "af41".to_string(),
        36 => "af42".to_string(),
        38 => "af43".to_string(),
        40 => "cs5".to_string(),
        44 => "cs6".to_string(),
        46 => "ef".to_string(),
        48 => "cs7".to_string(),
        other => format!("0x{other:02x}"),
    }
}

fn dscp_role(dscp: u64) -> &'static str {
    match dscp {
        46 => "realtime",
        40 => "signalling",
        48 | 44 => "network",
        32 | 34 | 36 | 38 => "video",
        24 | 26 | 28 | 30 => "streaming",
        16 | 18 | 20 | 22 => "interactive",
        8 | 10 | 12 | 14 => "background",
        0 => "default",
        _ => "other",
    }
}

fn parse_src_host_port(src: &str) -> (&str, &str) {
    if let Some(rest) = src.strip_prefix('[') {
        if let Some((host, tail)) = rest.split_once(']') {
            if let Some(port) = tail.strip_prefix(':') {
                if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
                    return (host, port);
                }
            }
            return (host, "");
        }
    }
    if let Some((host, port)) = src.rsplit_once(':') {
        if !host.contains(':') && !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
            return (host, port);
        }
    }
    (src, "")
}

fn round1(x: f64) -> f64 {
    let r = (x * 10.0).round() / 10.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

fn pos_ms(v: Option<f64>) -> Option<f64> {
    v.filter(|&x| x.is_finite() && x >= 0.0).map(round1)
}

fn val_i64_opt(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= (i64::MIN as f64) && *f <= (i64::MAX as f64))
                    .map(|f| f as i64)
            }),
        Value::String(s) => {
            let t = s.trim();
            t.parse::<i64>().ok().or_else(|| {
                t.parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite() && *f >= (i64::MIN as f64) && *f <= (i64::MAX as f64))
                    .map(|f| f as i64)
            })
        }
        _ => None,
    }
}

fn val_f64_opt(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}

fn is_yyyy_mm_dd_hh(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 13
        && is_yyyy_mm_dd(&s[0..10])
        && b[10] == b' '
        && b[11].is_ascii_digit()
        && b[12].is_ascii_digit()
}

#[allow(deprecated)]
fn parse_hour_ts(hk: &str) -> Option<i64> {
    if !is_yyyy_mm_dd_hh(hk) {
        return None;
    }
    let y: i32 = hk[0..4].parse().ok()?;
    let m: i32 = hk[5..7].parse().ok()?;
    let d: i32 = hk[8..10].parse().ok()?;
    let h: i32 = hk[11..13].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || !(0..=23).contains(&h) {
        return None;
    }
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = y - 1900;
    tm.tm_mon = m - 1;
    tm.tm_mday = d;
    tm.tm_hour = h;
    tm.tm_isdst = -1;
    let ts = unsafe { libc::mktime(&mut tm) };
    if ts < 0 {
        None
    } else {
        Some(ts as i64)
    }
}

#[allow(deprecated)]
fn local_ymdh_min(ts: i64) -> (i32, u32, u32, u32, u32) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return (1970, 1, 1, 0, 0);
    }
    (
        out.tm_year + 1900,
        (out.tm_mon + 1) as u32,
        out.tm_mday as u32,
        out.tm_hour as u32,
        out.tm_min as u32,
    )
}

#[allow(deprecated)]
fn local_hour_start_ts(ts: i64) -> i64 {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return ts.div_euclid(3600) * 3600;
    }
    out.tm_min = 0;
    out.tm_sec = 0;
    out.tm_isdst = -1;
    let start = unsafe { libc::mktime(&mut out) };
    if start < 0 {
        ts.div_euclid(3600) * 3600
    } else {
        start as i64
    }
}

#[allow(deprecated)]
fn local_day_offset_ts(y: i32, mo: u32, d: u32, day_offset: i32) -> i64 {
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = y - 1900;
    tm.tm_mon = (mo as i32) - 1;
    tm.tm_mday = (d as i32) + day_offset;
    tm.tm_isdst = -1;
    let ts = unsafe { libc::mktime(&mut tm) };
    if ts < 0 {
        0
    } else {
        ts as i64
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProxyLedgerWindow {
    range: String,
    span: Option<(String, String)>,
}

fn resolve_proxyledger_window(now: i64, range_raw: &str) -> ProxyLedgerWindow {
    let range_norm = range_raw.trim().to_ascii_lowercase();
    if range_norm.is_ascii() {
        if let Some(day) = crate::app_ledger::valid_strict_day(&range_norm) {
            return ProxyLedgerWindow {
                range: day.clone(),
                span: Some((day.clone(), day)),
            };
        }
        if let Some((a, b)) = range_norm.split_once("..") {
            if let (Some(da), Some(db)) = (
                crate::app_ledger::valid_strict_day(a),
                crate::app_ledger::valid_strict_day(b),
            ) {
                let (cs, ce) = if da <= db { (da, db) } else { (db, da) };
                let label = if cs == ce {
                    cs.clone()
                } else {
                    format!("{cs}..{ce}")
                };
                return ProxyLedgerWindow {
                    range: label,
                    span: Some((cs, ce)),
                };
            }
            // Malformed custom span falls back safely to today instead of leaking all-time total.
            let today = format_local_day(now);
            return ProxyLedgerWindow {
                range: "today".to_string(),
                span: Some((today.clone(), today)),
            };
        }
    }
    let today = format_local_day(now);
    match range_norm.as_str() {
        "" | "all" | "total" => ProxyLedgerWindow {
            range: "total".to_string(),
            span: None,
        },
        "today" => ProxyLedgerWindow {
            range: "today".to_string(),
            span: Some((today.clone(), today)),
        },
        "yesterday" => {
            let yday = crate::app_ledger::shift_day(&today, 1)
                .unwrap_or_else(|| format_local_day(now - 86_400));
            ProxyLedgerWindow {
                range: "yesterday".to_string(),
                span: Some((yday.clone(), yday)),
            }
        }
        "7d" => {
            let d7_start =
                crate::app_ledger::shift_day(&today, 6).unwrap_or_else(|| today.clone());
            ProxyLedgerWindow {
                range: "7d".to_string(),
                span: Some((d7_start, today)),
            }
        }
        "30d" => {
            let d30_start =
                crate::app_ledger::shift_day(&today, 29).unwrap_or_else(|| today.clone());
            ProxyLedgerWindow {
                range: "30d".to_string(),
                span: Some((d30_start, today)),
            }
        }
        "this_week" => {
            let (_, _, _, _, wday) = crate::state::local_tm(now);
            let iso_wday = if wday == 0 { 7 } else { wday as i64 };
            let start = crate::app_ledger::shift_day(&today, iso_wday - 1)
                .unwrap_or_else(|| today.clone());
            ProxyLedgerWindow {
                range: "this_week".to_string(),
                span: Some((start, today)),
            }
        }
        "month" | "this_month" => {
            let month_start = today
                .get(0..8)
                .map(|pfx| format!("{pfx}01"))
                .unwrap_or_else(|| today.clone());
            ProxyLedgerWindow {
                range: "month".to_string(),
                span: Some((month_start, today)),
            }
        }
        _ => ProxyLedgerWindow {
            range: "today".to_string(),
            span: Some((today.clone(), today)),
        },
    }
}

// =============================================================================
// Unit tests covering all 7 telemetry RPCs
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static TELEMETRY_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = TELEMETRY_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-telemetry-test-{tag}-{}-{n}",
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

    async fn build_telemetry_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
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

    async fn spawn_mock_http_server(
        routes: Vec<(String, String)>,
        max_requests: usize,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            for _ in 0..max_requests {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let routes_clone = routes.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    while let Ok(n) = sock.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let req = String::from_utf8_lossy(&buf[..n]);
                        let req_path = req
                            .lines()
                            .next()
                            .and_then(|l| l.split_whitespace().nth(1))
                            .unwrap_or("");
                        let body = routes_clone
                            .iter()
                            .find(|(p, _)| p == req_path)
                            .map(|(_, b)| b.as_str());
                        let resp = match body {
                            Some(b) => format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
                                b.len(),
                                b
                            ),
                            None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
                        };
                        if sock.write_all(resp.as_bytes()).await.is_err() {
                            break;
                        }
                        if body.is_none() {
                            break;
                        }
                    }
                });
            }
        });
        addr
    }

    #[tokio::test]
    async fn test_rpc_trafficseries_resolutions_and_downsampling() {
        let dir = TestDir::new("trafficseries");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs() as i64;
        let min_now = now.div_euclid(60) * 60;

        // 1s live ring
        fs::write(
            tmp.join("zora-traffic-live.json"),
            json!({
                "ts": now,
                "ring": [
                    { "ts": now - 4, "dt": 2.0, "dd": 100, "du": 50, "pd": 200, "pu": 25 },
                    { "ts": now - 2, "dt": 2.0, "bdd": 600, "bdu": 100, "bpd": 400, "bpu": 100 }
                ]
            })
            .to_string(),
        )
        .unwrap();

        // 1m RRD + mincur merge
        fs::write(
            tmp.join("zora-traffic-mins.json"),
            json!({
                "v": 1,
                "last_flush": now,
                "pts": [
                    [min_now - 120, 1000, 200, 300, 50],
                    [min_now - 60, 2000, 400, 600, 100]
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("zora-traffic-mincur.json"),
            json!({ "t": min_now - 60, "dd": 500, "du": 100, "pd": 0, "pu": 0 }).to_string(),
        )
        .unwrap();

        // Hourly + daily history
        let hr_cur = format_local_hour(now);
        let hr_prev = format_local_hour(now - 3600);
        let day_today = format_local_day(now);
        let day_yest = format_local_day(now - 86400);
        fs::write(
            tmp.join("zora-traffic-hist.json"),
            json!({
                "hours": {
                    hr_prev: { "dd": 6000, "du": 600, "pd": 1200, "pu": 300 },
                    hr_cur: { "dd": 3000, "du": 300, "pd": 600, "pu": 150 }
                },
                "days": {
                    day_yest: { "dd": 10000, "du": 1000, "pd": 2000, "pu": 500 },
                    day_today: { "dd": 9000, "du": 900, "pd": 1800, "pu": 450 }
                }
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;

        // 1s resolution (default span=3m)
        let r1s = disp.rpc_trafficseries(&json!({ "span": "3m" }));
        assert_eq!(r1s["ok"], true);
        assert_eq!(r1s["resolution"], "1s");
        assert_eq!(r1s["points"].as_array().unwrap().len(), 2);
        // First point: dd=100*2=200; second point: bdd=600 -> tot_dd=800
        assert_eq!(r1s["totals"]["dd"], 800);
        assert_eq!(r1s["peak_bps"], 600); // (600+100+400+100)/2

        // 1m resolution (span=1h, max_points=30 forces 2x downsampling)
        let r1m = disp.rpc_trafficseries(&json!({ "span": "1h", "max_points": 30 }));
        assert_eq!(r1m["resolution"], "1m");
        assert!(r1m["points"].as_array().unwrap().len() <= 31);
        assert!(r1m["step_sec"].as_u64().unwrap() >= 120);
        // Verify mincur merged into min_now - 60 (2000+500=2500 + 1000 + backfilled >= 3500)
        assert!(r1m["totals"]["dd"].as_u64().unwrap() >= 3500);

        // 1h resolution (span=7d)
        let r1h = disp.rpc_trafficseries(&json!({ "span": "7d", "max_points": 60 }));
        assert_eq!(r1h["resolution"], "1h");
        assert_eq!(r1h["totals"]["dd"], 9000);

        // 1d resolution (span=90d)
        let r1d = disp.rpc_trafficseries(&json!({ "span": "90d" }));
        assert_eq!(r1d["resolution"], "1d");
        assert_eq!(r1d["totals"]["dd"], 19000);
    }

    #[tokio::test]
    async fn test_rpc_trend_streaming_login_log() {
        let dir = TestDir::new("trend");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs() as i64;
        let log_content = format!(
            "{}|luci|success|192.168.1.10\n\
             {}|ssh|failure|192.168.1.20\n\
             {}|luci|failure|192.168.1.20\n\
             {}|luci|success|192.168.1.10\n\
             {}|luci|success|192.168.1.10\n\
             not_a_ts|luci|success|x\n\
             {}|luci|ignored_status|x\n",
            now - 100,             // ago=0, today ok
            now - 120,             // ago=0, today fail
            now - 3 * 3600 - 10,   // ago=3, fail
            now - 2 * 86400 - 100, // 2 days ago, ok
            now - 10 * 86400,      // > 7d old -> excluded
            now - 60,              // unknown result -> excluded
        );
        fs::write(state.join("login.log"), log_content).unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;
        let res = disp.rpc_trend();
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);

        let hourly = res["hourly"].as_array().unwrap();
        assert_eq!(hourly.len(), 24);
        assert_eq!(hourly[0]["ago"], 23);
        assert_eq!(hourly[23]["ago"], 0);
        assert_eq!(hourly[23]["ok"], 1);
        assert_eq!(hourly[23]["fail"], 1);
        let h3 = hourly.iter().find(|h| h["ago"] == 3).unwrap();
        assert_eq!(h3["fail"], 1);

        let daily = res["daily"].as_array().unwrap();
        assert_eq!(daily.len(), 7);
        let sum_ok: u64 = daily.iter().map(|d| d["ok"].as_u64().unwrap()).sum();
        let sum_fail: u64 = daily.iter().map(|d| d["fail"].as_u64().unwrap()).sum();
        assert_eq!(sum_ok, 2);
        assert_eq!(sum_fail, 2);
    }

    #[tokio::test]
    async fn test_rpc_trend_prefers_hot_tmpfs_login_log() {
        let dir = TestDir::new("trend-hot");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs() as i64;
        fs::write(
            state.join("login.log"),
            format!("{}|ssh|failure|192.168.1.20\n", now - 100),
        )
        .unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;

        // Empty tmpfs file (len == 0) must fall back to checkpointed state login.log.
        fs::write(tmp.join("zora-login.log"), "").unwrap();
        let fallback = disp.rpc_trend();
        assert_eq!(fallback["success"], true);
        let fb_hourly = fallback["hourly"].as_array().unwrap();
        assert_eq!(fb_hourly[23]["ok"], 0);
        assert_eq!(fb_hourly[23]["fail"], 1);

        // Non-empty tmpfs zora-login.log takes precedence over checkpointed state login.log.
        fs::write(
            tmp.join("zora-login.log"),
            format!(
                "{}|luci|success|192.168.1.10\n{}|luci|success|192.168.1.11\n",
                now - 50,
                now - 40,
            ),
        )
        .unwrap();
        let hot = disp.rpc_trend();
        assert_eq!(hot["success"], true);
        let hot_hourly = hot["hourly"].as_array().unwrap();
        assert_eq!(hot_hourly[23]["ok"], 2);
        assert_eq!(hot_hourly[23]["fail"], 0);
    }

    #[tokio::test]
    async fn test_rpc_devicetraffic_single_ip_streaming() {
        let dir = TestDir::new("devicetraffic");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let yest = format_local_day(now - 86400);
        let h1 = format!("{yest} 10");
        let h2 = format!("{yest} 11");

        fs::write(
            tmp.join("zora-traffic-hist.json"),
            json!({
                "days": {
                    yest.clone(): {
                        "du": 9999,
                        "dev": {
                            "192.168.1.50": [100, 200, 300, 400],
                            "192.168.1.99": [9000, 9000, 0, 0]
                        }
                    }
                },
                "hours": {
                    h1.clone(): {
                        "dev": {
                            "192.168.1.50": [10, 20, 30, 40],
                            "192.168.1.99": [500, 500, 0, 0]
                        }
                    },
                    h2.clone(): {
                        "dev": {
                            "192.168.1.99": [800, 0, 0, 0]
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("zora-traffic-live.json"),
            json!({ "ts": now, "bps": { "192.168.1.50": { "dd": 12 } } }).to_string(),
        )
        .unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;

        // Invalid IP
        let bad = disp.rpc_devicetraffic(&json!({ "ip": "not-an-ip" }));
        assert_eq!(bad["ok"], false);
        assert_eq!(bad["error"], "invalid ip");

        // Valid IP without day filter
        let res = disp.rpc_devicetraffic(&json!({ "ip": "192.168.1.50" }));
        assert_eq!(res["ok"], true);
        assert_eq!(res["ip"], "192.168.1.50");
        let days = res["days"].as_array().unwrap();
        assert_eq!(days.len(), 2); // today injected via has_live + yest
        assert_eq!(days[0]["day"], today);
        assert_eq!(days[1]["day"], yest);
        assert_eq!(days[1]["total"], 1000);
        assert_eq!(days[1]["direct"], 300);
        assert_eq!(days[1]["proxy"], 700);
        // Without day filter, zero-total hour h2 is skipped
        assert_eq!(res["hours"].as_array().unwrap().len(), 1);
        assert_eq!(res["hours"][0]["key"], h1);

        // With day filter, zero-total hour h2 is retained
        let filtered = disp.rpc_devicetraffic(&json!({ "ip": "192.168.1.50", "day": yest }));
        assert_eq!(filtered["hours"].as_array().unwrap().len(), 2);
        assert_eq!(filtered["available_days"], json!([yest]));
    }

    #[tokio::test]
    async fn test_rpc_wanpulse_snapshot_enrichment_and_trimming() {
        let dir = TestDir::new("wanpulse");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs() as i64;
        let samples: Vec<Value> = (0..75)
            .map(|i| json!({ "ts": now - (75 - i) * 15, "cn_ms": 12.3 }))
            .collect();
        let ip_changes: Vec<Value> = (0..55)
            .map(|i| json!({ "ts": now - i * 60, "old_ip": "1.1.1.1", "new_ip": "8.8.8.8" }))
            .collect();

        fs::write(
            tmp.join("zora-wan-pulse.json"),
            json!({
                "ts": now,
                "wan_ip": "1.1.1.1",
                "samples": samples,
                "hourly": [
                    {
                        "ts": now - 3600,
                        "h": "10",
                        "n": 10,
                        "cn_n": 9,
                        "cn_sum": 180.0,
                        "cn_max": 35.67,
                        "dns_n": 10,
                        "dns_sum": 45.0,
                        "proxy_n": 5,
                        "proxy_sum": 250.0,
                        "loss": 1,
                        "drops": 2
                    },
                    {
                        "ts": now - 7200,
                        "h": "09",
                        "n": 0,
                        "cn_n": 0,
                        "cn_max": -1,
                        "loss": 0,
                        "drops": 0
                    }
                ],
                "ip_changes": ip_changes
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;
        let res = disp.rpc_wanpulse().await;
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["samples"].as_array().unwrap().len(), 60);
        assert_eq!(res["ip_changes"].as_array().unwrap().len(), 50);
        assert!(res["ip_changes"][0].get("old_geo").is_some());
        assert_eq!(res["wan_target"], "223.5.5.5");
        assert_eq!(res["wan_target_label"], "Public");
        assert_eq!(res["persisted_hours"], 2);
        assert_eq!(res["hourly"][0]["cn_ms"], 20.0);
        assert_eq!(res["hourly"][0]["cn_max"], 35.7);
        assert_eq!(res["hourly"][0]["dns_ms"], 4.5);
        assert_eq!(res["hourly"][0]["proxy_ms"], 50.0);
        assert_eq!(res["hourly"][0]["loss_pct"], 10.0);
        assert!(res["hourly"][1]["cn_max"].is_null());
    }

    #[tokio::test]
    async fn test_rpc_wanpulseseries_tiers_fallback_p95_and_downsampling() {
        let dir = TestDir::new("wanpulseseries");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs() as i64;
        let min_now = now.div_euclid(60) * 60;

        // 40 15s samples (testing q11_drops delta + wrap + p95 + downsampling with max_points=30)
        let mut samples = Vec::new();
        for i in 0..40i64 {
            let q = if i < 20 { 100 + i * 2 } else { i - 20 }; // wrap at i=20
            samples.push(json!({
                "ts": now - (40 - i) * 15,
                "cn_ms": 10.0 + (i as f64),
                "dns_ms": 5.0,
                "proxy_ms": 40.0,
                "cn_loss": if i == 5 { 1 } else { 0 },
                "q11_drops": q
            }));
        }
        fs::write(
            tmp.join("zora-wan-pulse.json"),
            json!({
                "ts": now,
                "proxy_active": true,
                "wan_target": "223.5.5.5",
                "dns_target": "114.114.114.114",
                "proxy_target": "gstatic",
                "samples": samples,
                "hourly": [
                    { "ts": (now - 3600).div_euclid(3600) * 3600, "n": 240, "cn_n": 238, "cn_sum": 4760.0, "cn_max": 52.0, "loss": 2, "drops": 3 }
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("zora-wan-pulse-mins.json"),
            json!({
                "v": 1,
                "last_flush": now,
                "pts": [
                    [min_now - 120, 15.0, 22.0, 4.0, 38.0, 0, 1]
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            tmp.join("zora-wan-pulse-mincur.json"),
            json!({
                "t": min_now - 60,
                "n": 2,
                "cn_sum": 36.0,
                "cn_n": 2,
                "cn_max": 21.0,
                "dns_sum": 8.0,
                "dns_n": 2,
                "proxy_sum": 70.0,
                "proxy_n": 2,
                "loss": 1,
                "drops": 2
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;

        // 15s span with downsampling (40 pts -> max_points=30 -> stride 2 -> 20 pts)
        let r15 = disp
            .rpc_wanpulseseries(&json!({ "span": "15m", "max_points": 30 }))
            .await;
        assert_eq!(r15["ok"], true);
        assert_eq!(r15["resolution"], "15s");
        assert_eq!(r15["step_sec"], 30);
        assert_eq!(r15["points"].as_array().unwrap().len(), 20);
        assert_eq!(r15["summary"]["count"], 40);
        assert_eq!(r15["summary"]["cn_min"], 10.0);
        assert_eq!(r15["summary"]["cn_max"], 49.0);
        assert_eq!(r15["summary"]["cn_p95"], 47.0); // ceil(40*0.95)=38 -> idx 37 -> 10+37=47
        assert_eq!(r15["summary"]["loss_cnt"], 1);
        assert_eq!(r15["summary"]["loss_pct"], 2.5);
        assert_eq!(r15["proxy_active"], true);

        // 1m span merges mincur
        let r1m = disp.rpc_wanpulseseries(&json!({ "span": "1h" })).await;
        assert_eq!(r1m["resolution"], "1m");
        assert_eq!(r1m["points"].as_array().unwrap().len(), 2);
        assert_eq!(r1m["points"][1]["cn_ms"], 18.0);
        assert_eq!(r1m["points"][1]["drops"], 2);

        // 7d span uses 1h tier
        let r1h = disp.rpc_wanpulseseries(&json!({ "span": "7d" })).await;
        assert_eq!(r1h["resolution"], "1h");
        assert_eq!(r1h["points"].as_array().unwrap().len(), 1);
        assert_eq!(r1h["points"][0]["cn_ms"], 20.0);
    }

    #[tokio::test]
    async fn test_rpc_proxyledger_unavailable_ranges_stale_and_budgets() {
        let dir = TestDir::new("proxyledger");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        // 1. Unavailable when engine is none
        fs::write(
            tmp.join("zora-proxy-engine.json"),
            json!({ "engine": "none", "label": "未启用" }).to_string(),
        )
        .unwrap();
        let disp_off = build_telemetry_dispatcher(&state, &tmp).await;
        let off_res = disp_off
            .rpc_proxyledger(&json!({ "range": "today", "show_stale": "1" }))
            .await;
        assert_eq!(off_res["success"], true);
        assert_eq!(off_res["available"], false);
        assert_eq!(off_res["engine"], "none");
        assert_eq!(off_res["range"], "today");
        assert_eq!(off_res["show_stale"], true);
        assert_eq!(off_res["groups"], json!([]));

        // 2. Active with mock Honk HTTP server
        let mock_addr = spawn_mock_http_server(
            vec![
                (
                    "/api/v1/nodes".to_string(),
                    json!({
                        "nodes": [
                            { "id": "n1", "name": "HK-01", "protocol": "vless" },
                            { "id": "n2", "name": "JP-01", "protocol": "trojan" }
                        ]
                    })
                    .to_string(),
                ),
                (
                    "/api/v1/groups".to_string(),
                    json!([
                        { "id": "g1", "name": "Proxy", "selection": { "tcp_member_id": "n1" } }
                    ])
                    .to_string(),
                ),
            ],
            8,
        )
        .await;

        fs::write(
            tmp.join("zora-proxy-engine.json"),
            json!({
                "engine": "honk",
                "label": "Honk",
                "api": format!("http://{mock_addr}"),
                "secret": "test-sec"
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("proxy_budget.json"),
            json!({
                "groups": { "Proxy": { "mult": 1.5, "limit_gb": 500 } },
                "nodes": { "HK-01": { "mult": 2.0, "limit_gb": 100 } }
            })
            .to_string(),
        )
        .unwrap();

        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let yest = format_local_day(now - 86400);

        fs::write(
            state.join("appstats.json"),
            json!({
                "proxy": { "Proxy": 1000, "OldGroup": 5000, "direct": 9999 },
                "node": { "HK-01": 600, "JP-01": 900, "DeadNode": 3000 },
                "ph": {
                    "github.com": { "b": 1000, "g": { "Proxy": 1000 }, "n": { "HK-01": 600, "JP-01": 400 } },
                    "lan.local": { "b": 500, "g": "direct", "n": "direct" }
                },
                "pdays": {
                    today.clone(): {
                        "g": { "Proxy": 400, "direct": 100 },
                        "n": { "HK-01": 400 },
                        "h": { "openai.com": { "b": 400, "g": "Proxy", "n": "HK-01" } }
                    },
                    yest: {
                        "g": { "Proxy": 600 },
                        "n": { "JP-01": 600 },
                        "h": { "example.com": { "b": 600, "g": { "Proxy": 600 }, "n": { "JP-01": 600 } } }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();

        // Active dispatcher starts from a fresh history DB so the legacy appstats
        // snapshot is imported once (zero-dependency SQLite-only mode).
        let _ = fs::remove_file(state.join("history.db"));
        let _ = fs::remove_file(state.join("history.db-wal"));
        let _ = fs::remove_file(state.join("history.db-shm"));
        let disp = build_telemetry_dispatcher(&state, &tmp).await;

        // Total range, default show_stale=false
        let tot = disp.rpc_proxyledger(&json!({})).await;
        assert_eq!(tot["available"], true);
        assert_eq!(tot["engine"], "honk");
        assert_eq!(tot["range"], "total");
        assert_eq!(tot["stale_groups"], 2); // OldGroup + direct
        assert_eq!(tot["stale_nodes"], 1); // DeadNode
        assert_eq!(tot["stale_count"], 3);
        let groups = tot["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0]["name"], "Proxy");
        assert_eq!(groups[0]["effective_bytes"], 1500); // floor(1000 * 1.5)
        assert_eq!(groups[0]["top_hosts"][0]["host"], "github.com");

        // HK-01 effective_bytes = 600*2.0 = 1200 > JP-01 900*1.0 = 900
        let nodes = tot["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[0]["name"], "HK-01");
        assert_eq!(nodes[0]["effective_bytes"], 1200);
        assert_eq!(nodes[1]["name"], "JP-01");

        // Direct-only host lan.local excluded
        let hosts = tot["hosts"].as_array().unwrap();
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0]["host"], "github.com");
        assert_eq!(hosts[0]["group"], "Proxy");
        assert_eq!(hosts[0]["node"], "HK-01");

        // show_stale=true surfaces OldGroup & DeadNode (never direct)
        let stale_res = disp
            .rpc_proxyledger(&json!({ "range": "total", "show_stale": true }))
            .await;
        assert_eq!(stale_res["groups"].as_array().unwrap().len(), 2);
        assert_eq!(stale_res["groups"][0]["name"], "OldGroup");
        assert_eq!(stale_res["groups"][0]["active"], false);
        assert_eq!(stale_res["nodes"].as_array().unwrap().len(), 3);

        // Today range aggregates only today's pday bucket
        let td = disp.rpc_proxyledger(&json!({ "range": "today" })).await;
        assert_eq!(td["groups"][0]["bytes"], 400);
        assert_eq!(td["groups"][0]["effective_bytes"], 600);
        assert_eq!(td["hosts"][0]["host"], "openai.com");
    }

    #[tokio::test]
    async fn test_rpc_flows_secret_fallback_and_aggregation() {
        let dir = TestDir::new("flows");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        // 1. Missing secret (test with isolated state/tmp; only assert if /etc/honk absent)
        let disp_nosec = build_telemetry_dispatcher(&state, &tmp).await;
        if disp_nosec.honk.read_secret().is_empty() {
            let err = disp_nosec.rpc_flows().await;
            assert_eq!(err["success"], false);
            assert_eq!(err["error"], "no honk secret");
        }

        // 2. Write secret and test unreachable endpoint fallback
        fs::write(state.join("honk_secret.txt"), "mock-secret\n").unwrap();
        let disp = build_telemetry_dispatcher(&state, &tmp).await;
        let down = disp.rpc_flows_at("127.0.0.1:1").await;
        assert_eq!(down["success"], true);
        assert_eq!(down["running"], true);
        assert_eq!(down["flows"], json!([]));
        assert_eq!(down["by_outbound"], json!([]));

        // 3. Mock Honk object response `{ flows: [...] }`
        let mock_obj_addr = spawn_mock_http_server(
            vec![(
                "/api/v1/flows?limit=300&detail=full".to_string(),
                json!({
                    "flows": [
                        {
                            "input": { "src": "192.168.1.50:54321", "dst": "1.1.1.1:443", "domain": "one.one", "dscp": 46, "mark": 16 },
                            "outbound": "Proxy",
                            "state": "active",
                            "rule_expression": "domain:one.one",
                            "network": "udp"
                        },
                        {
                            "input": { "src": "[fd00::5]:44321", "dst": "8.8.8.8:53", "dscp": 46, "mark": 0 },
                            "outbound": "Proxy",
                            "network": "udp"
                        },
                        {
                            "input": { "src": "192.168.1.60:12345", "dst": "223.5.5.5:53", "dscp": 3, "mark": 0 },
                            "outbound": "direct",
                            "network": "tcp"
                        }
                    ]
                })
                .to_string(),
            )],
            2,
        )
        .await;

        let ok_res = disp.rpc_flows_at(&mock_obj_addr).await;
        assert_eq!(ok_res["success"], true);
        assert_eq!(ok_res["running"], true);
        let flows = ok_res["flows"].as_array().unwrap();
        assert_eq!(flows.len(), 3);
        assert_eq!(flows[0]["src"], "192.168.1.50");
        assert_eq!(flows[0]["sport"], "54321");
        assert_eq!(flows[0]["dscp_name"], "ef");
        assert_eq!(flows[0]["dscp_role"], "realtime");
        assert_eq!(flows[1]["src"], "fd00::5");
        assert_eq!(flows[1]["sport"], "44321");
        assert_eq!(flows[2]["dscp_name"], "0x03");
        assert_eq!(flows[2]["dscp_role"], "other");

        assert_eq!(
            ok_res["by_outbound"],
            json!([
                { "outbound": "Proxy", "flows": 2 },
                { "outbound": "direct", "flows": 1 }
            ])
        );
        assert_eq!(
            ok_res["by_dscp"],
            json!([
                { "dscp": 46, "name": "ef", "count": 2 },
                { "dscp": 3, "name": "0x03", "count": 1 }
            ])
        );

        // 4. Mock Honk root array response `[...]`
        let mock_arr_addr = spawn_mock_http_server(
            vec![(
                "/api/v1/flows?limit=300&detail=full".to_string(),
                json!([
                    { "input": { "src": "192.168.1.10:8080", "dst": "9.9.9.9:443", "dscp": 0 } }
                ])
                .to_string(),
            )],
            2,
        )
        .await;
        let arr_res = disp.rpc_flows_at(&mock_arr_addr).await;
        assert_eq!(arr_res["flows"].as_array().unwrap().len(), 1);
        assert_eq!(arr_res["flows"][0]["outbound"], "unknown");
        assert_eq!(arr_res["by_dscp"][0]["name"], "cs0");
    }
    #[tokio::test]
    async fn test_rpc_trafficseries_reads_history_db_after_json_files_removed() {
        let dir = TestDir::new("trafficseries-db-only");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let yday = format_local_day(now - 86400);
        let hr = format_local_hour(now - 3600);
        let min_ts = ((now - 120) / 60) * 60;
        fs::write(
            state.join("traffic_history.json"),
            json!({
                "hours": {
                    hr: { "dd": 1234, "du": 100, "pd": 50, "pu": 5 }
                },
                "days": {
                    today.clone(): { "dd": 1234, "du": 100, "pd": 50, "pu": 5 },
                    yday.clone(): { "dd": 5000, "du": 500, "pd": 250, "pu": 25 }
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("traffic_mins.json"),
            json!({ "v": 1, "last_flush": now, "pts": [[min_ts, 900, 90, 40, 4]] }).to_string(),
        )
        .unwrap();
        let disp = build_telemetry_dispatcher(&state, &tmp).await;
        assert!(state.join("history.db").exists());
        // Remove original JSON files so reads must come from SQLite.
        let _ = fs::remove_file(state.join("traffic_history.json"));
        let _ = fs::remove_file(state.join("traffic_mins.json"));
        let _ = fs::remove_file(tmp.join("zora-traffic-hist.json"));
        let _ = fs::remove_file(tmp.join("zora-traffic-mins.json"));

        let r1m = disp.rpc_trafficseries(&json!({"span": "1h"}));
        assert_eq!(r1m["resolution"], "1m");
        assert!(r1m["totals"]["dd"].as_u64().unwrap() >= 900);
        let r1h = disp.rpc_trafficseries(&json!({"span": "7d", "max_points": 60}));
        assert_eq!(r1h["resolution"], "1h");
        assert_eq!(r1h["totals"]["dd"], 1234);
        let r1d = disp.rpc_trafficseries(&json!({"span": "90d"}));
        assert_eq!(r1d["resolution"], "1d");
        assert_eq!(r1d["totals"]["dd"], 6234);

        // rpc_trafficlive historical range also falls back to SQLite days when JSON is gone.
        let tl = disp.build_trafficlive(&json!({"range": "7d"}));
        let daily = tl["daily"].as_array().unwrap();
        assert!(daily.iter().any(|d| d["day"] == today && d["dd"] == 1234));
        assert!(daily.iter().any(|d| d["day"] == yday && d["dd"] == 5000));
    }

    #[test]
    fn test_resolve_proxyledger_window_presets_custom_malformed_and_dst() {
        let mon = parse_day_ts("2026-04-06").unwrap() + 1800;
        let sun = parse_day_ts("2026-04-12").unwrap() + 1800;

        // Monday vs Sunday ISO week bounds
        assert_eq!(
            resolve_proxyledger_window(mon, "this_week"),
            ProxyLedgerWindow {
                range: "this_week".to_string(),
                span: Some(("2026-04-06".to_string(), "2026-04-06".to_string())),
            }
        );
        assert_eq!(
            resolve_proxyledger_window(sun, "this_week"),
            ProxyLedgerWindow {
                range: "this_week".to_string(),
                span: Some(("2026-04-06".to_string(), "2026-04-12".to_string())),
            }
        );

        // 7d, 30d, month/this_month, total/all/empty
        assert_eq!(
            resolve_proxyledger_window(sun, "7d").span,
            Some(("2026-04-06".to_string(), "2026-04-12".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(sun, "30d").span,
            Some(("2026-03-14".to_string(), "2026-04-12".to_string()))
        );
        for m in ["month", "this_month", " THIS_MONTH "] {
            let w = resolve_proxyledger_window(sun, m);
            assert_eq!(w.range, "month");
            assert_eq!(
                w.span,
                Some(("2026-04-01".to_string(), "2026-04-12".to_string()))
            );
        }
        for tot in ["", "all", "total", " TOTAL "] {
            let w = resolve_proxyledger_window(sun, tot);
            assert_eq!(w.range, "total");
            assert_eq!(w.span, None);
        }

        // DST spring-forward (US 2026-03-08, EU 2026-03-29) & fall-back (US 2026-11-01, EU 2026-10-25)
        let us_spring = parse_day_ts("2026-03-09").unwrap() + 1800;
        assert_eq!(
            resolve_proxyledger_window(us_spring, "yesterday").span,
            Some(("2026-03-08".to_string(), "2026-03-08".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(us_spring, "7d").span,
            Some(("2026-03-03".to_string(), "2026-03-09".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(us_spring, "30d").span,
            Some(("2026-02-08".to_string(), "2026-03-09".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(us_spring, "this_week").span,
            Some(("2026-03-09".to_string(), "2026-03-09".to_string()))
        );

        let eu_spring = parse_day_ts("2026-03-30").unwrap() + 1800;
        assert_eq!(
            resolve_proxyledger_window(eu_spring, "yesterday").span,
            Some(("2026-03-29".to_string(), "2026-03-29".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(eu_spring, "7d").span,
            Some(("2026-03-24".to_string(), "2026-03-30".to_string()))
        );

        let us_fall = parse_day_ts("2026-11-02").unwrap() + 1800;
        assert_eq!(
            resolve_proxyledger_window(us_fall, "yesterday").span,
            Some(("2026-11-01".to_string(), "2026-11-01".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(us_fall, "7d").span,
            Some(("2026-10-27".to_string(), "2026-11-02".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(us_fall, "30d").span,
            Some(("2026-10-04".to_string(), "2026-11-02".to_string()))
        );

        let eu_fall = parse_day_ts("2026-10-26").unwrap() + 1800;
        assert_eq!(
            resolve_proxyledger_window(eu_fall, "yesterday").span,
            Some(("2026-10-25".to_string(), "2026-10-25".to_string()))
        );

        // Leap year boundary
        let leap = parse_day_ts("2024-03-01").unwrap() + 1800;
        assert_eq!(
            resolve_proxyledger_window(leap, "yesterday").span,
            Some(("2024-02-29".to_string(), "2024-02-29".to_string()))
        );
        assert_eq!(
            resolve_proxyledger_window(leap, "30d").span,
            Some(("2024-02-01".to_string(), "2024-03-01".to_string()))
        );

        // Custom single-day, multi-day, equal-day, and reversed spans
        assert_eq!(
            resolve_proxyledger_window(sun, "2026-04-10"),
            ProxyLedgerWindow {
                range: "2026-04-10".to_string(),
                span: Some(("2026-04-10".to_string(), "2026-04-10".to_string())),
            }
        );
        assert_eq!(
            resolve_proxyledger_window(sun, "2026-04-01..2026-04-10"),
            ProxyLedgerWindow {
                range: "2026-04-01..2026-04-10".to_string(),
                span: Some(("2026-04-01".to_string(), "2026-04-10".to_string())),
            }
        );
        assert_eq!(
            resolve_proxyledger_window(sun, "2026-04-10..2026-04-01"),
            ProxyLedgerWindow {
                range: "2026-04-01..2026-04-10".to_string(),
                span: Some(("2026-04-01".to_string(), "2026-04-10".to_string())),
            }
        );
        assert_eq!(
            resolve_proxyledger_window(sun, "2026-04-10..2026-04-10"),
            ProxyLedgerWindow {
                range: "2026-04-10".to_string(),
                span: Some(("2026-04-10".to_string(), "2026-04-10".to_string())),
            }
        );

        // Impossible dates & malformed custom spans fall back to today, never total
        for bad in [
            "2026-02-30",
            "2026-13-45",
            "0000-00-00",
            "2026-04-01..bad",
            "2026-04-01..2026-02-30",
            "bogus_range",
        ] {
            let w = resolve_proxyledger_window(sun, bad);
            assert_eq!(w.range, "today", "bad range '{bad}' must fall back to today");
            assert_eq!(
                w.span,
                Some(("2026-04-12".to_string(), "2026-04-12".to_string()))
            );
        }
    }

    #[tokio::test]
    async fn test_build_proxyledger_with_live_ranges_custom_malformed_and_empty() {
        let dir = TestDir::new("proxyledger-ranges");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        fs::write(
            state.join("storage_policy.json"),
            r#"{"app_days":180}"#,
        )
        .unwrap();

        let now = now_unix_secs() as i64;
        let today = format_local_day(now);
        let yest = crate::app_ledger::shift_day(&today, 1).unwrap();
        let d6 = crate::app_ledger::shift_day(&today, 6).unwrap();
        let d7 = crate::app_ledger::shift_day(&today, 7).unwrap();
        let d29 = crate::app_ledger::shift_day(&today, 29).unwrap();
        let d30 = crate::app_ledger::shift_day(&today, 30).unwrap();

        let mut pdays = Map::new();
        let buckets: Vec<(String, u64)> = vec![
            (today.clone(), 100),
            (yest.clone(), 200),
            (d6.clone(), 300),
            (d7.clone(), 400),
            (d29.clone(), 500),
            (d30.clone(), 600),
            ("2099-12-31".to_string(), 9000),
        ];
        for (dk, b) in &buckets {
            pdays.insert(
                dk.clone(),
                json!({
                    "g": { "Proxy": b },
                    "n": { "HK-01": b },
                    "h": { "api.example": { "b": b, "g": "Proxy", "n": "HK-01" } }
                }),
            );
        }
        // Also insert a future day inside the current month when possible to prove month <= today.
        let month_pfx = today.get(0..8).unwrap_or("");
        let same_month_future = format!("{month_pfx}28");
        if same_month_future.as_str() > today.as_str() {
            pdays.insert(
                same_month_future,
                json!({
                    "g": { "Proxy": 7777 },
                    "n": { "HK-01": 7777 },
                    "h": { "future.example": { "b": 7777, "g": "Proxy", "n": "HK-01" } }
                }),
            );
        }

        fs::write(
            state.join("appstats.json"),
            json!({
                "proxy": { "Proxy": 9999 },
                "node": { "HK-01": 9999 },
                "ph": { "all.example": { "b": 9999, "g": { "Proxy": 9999 }, "n": { "HK-01": 9999 } } },
                "pdays": Value::Object(pdays),
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_telemetry_dispatcher(&state, &tmp).await;
        let engine = ProxyEngineInfo {
            engine: "honk".to_string(),
            label: "Honk".to_string(),
            ..ProxyEngineInfo::default()
        };
        let caps = json!({
            "proxy_active": true,
            "proxy_engine": "honk",
            "proxy_label": "Honk"
        });
        let mut health_map = HashMap::new();
        health_map.insert(
            "HK-01".to_string(),
            HonkNodeHealth {
                id: "n1".to_string(),
                name: "HK-01".to_string(),
                protocol: Some("vless".to_string()),
                latency_ms: Some(15.0),
                state: Some("ok".to_string()),
            },
        );
        let mut group_now = HashMap::new();
        group_now.insert("Proxy".to_string(), "HK-01".to_string());

        let proxy_bytes = |res: &Value| -> u64 {
            res["groups"]
                .as_array()
                .and_then(|arr| arr.first())
                .and_then(|g| g["bytes"].as_u64())
                .unwrap_or(0)
        };

        // yesterday
        let r_yest = disp.build_proxyledger_with_live(
            &engine, &caps, "yesterday", false, &health_map, &group_now,
        );
        assert_eq!(r_yest["range"], "yesterday");
        assert_eq!(proxy_bytes(&r_yest), 200);

        // 7d: includes today(100) + yest(200) + d6(300) = 600, excludes d7(400)
        let r_7d = disp.build_proxyledger_with_live(
            &engine, &caps, "7d", false, &health_map, &group_now,
        );
        assert_eq!(r_7d["range"], "7d");
        assert_eq!(proxy_bytes(&r_7d), 600);

        // 30d: includes today..d29 = 1500, excludes d30(600) and future(9000)
        let r_30d = disp.build_proxyledger_with_live(
            &engine, &caps, "30d", false, &health_map, &group_now,
        );
        assert_eq!(r_30d["range"], "30d");
        assert_eq!(proxy_bytes(&r_30d), 1500);

        // this_week
        let tw_win = resolve_proxyledger_window(now, "this_week");
        let (tw_s, tw_e) = tw_win.span.unwrap();
        let expected_tw: u64 = buckets
            .iter()
            .filter(|(d, _)| d.as_str() >= tw_s.as_str() && d.as_str() <= tw_e.as_str())
            .map(|(_, b)| *b)
            .sum();
        let r_tw = disp.build_proxyledger_with_live(
            &engine, &caps, "this_week", false, &health_map, &group_now,
        );
        assert_eq!(r_tw["range"], "this_week");
        assert_eq!(proxy_bytes(&r_tw), expected_tw);

        // month / this_month: bounded <= today (excludes future same-month & 2099-12-31)
        let expected_month: u64 = buckets
            .iter()
            .filter(|(d, _)| d.starts_with(month_pfx) && d.as_str() <= today.as_str())
            .map(|(_, b)| *b)
            .sum();
        for m_rng in ["month", "this_month"] {
            let r_m = disp.build_proxyledger_with_live(
                &engine, &caps, m_rng, false, &health_map, &group_now,
            );
            assert_eq!(r_m["range"], "month");
            assert_eq!(proxy_bytes(&r_m), expected_month);
        }

        // all / total
        for t_rng in ["all", "total", ""] {
            let r_tot = disp.build_proxyledger_with_live(
                &engine, &caps, t_rng, false, &health_map, &group_now,
            );
            assert_eq!(r_tot["range"], "total");
            assert_eq!(proxy_bytes(&r_tot), 9999);
        }

        // Custom single-day, multi-day, and reversed span (normalized echo)
        let r_single = disp.build_proxyledger_with_live(
            &engine, &caps, &d6, false, &health_map, &group_now,
        );
        assert_eq!(r_single["range"], d6);
        assert_eq!(proxy_bytes(&r_single), 300);

        let fwd_span = format!("{d7}..{yest}");
        let rev_span = format!("{yest}..{d7}");
        let r_fwd = disp.build_proxyledger_with_live(
            &engine, &caps, &fwd_span, false, &health_map, &group_now,
        );
        let r_rev = disp.build_proxyledger_with_live(
            &engine, &caps, &rev_span, false, &health_map, &group_now,
        );
        assert_eq!(r_fwd["range"], fwd_span);
        assert_eq!(r_rev["range"], fwd_span);
        assert_eq!(proxy_bytes(&r_fwd), 900);
        assert_eq!(proxy_bytes(&r_rev), 900);

        // Malformed / impossible dates fall back to today (100), never leaking total (9999)
        for bad in ["2026-02-30", "2026-13-45", "0000-00-00", "2026-04-01..bad"] {
            let r_bad = disp.build_proxyledger_with_live(
                &engine, &caps, bad, false, &health_map, &group_now,
            );
            assert_eq!(r_bad["range"], "today");
            assert_eq!(proxy_bytes(&r_bad), 100);
        }

        // Empty ledger returns empty arrays cleanly
        let empty_dir = TestDir::new("proxyledger-empty");
        let empty_state = empty_dir.path().join("state");
        let empty_tmp = empty_dir.path().join("tmp");
        fs::create_dir_all(&empty_state).unwrap();
        fs::create_dir_all(&empty_tmp).unwrap();
        let empty_disp = build_telemetry_dispatcher(&empty_state, &empty_tmp).await;
        for rng in ["today", "30d", "month", "total"] {
            let r_empty = empty_disp.build_proxyledger_with_live(
                &engine, &caps, rng, false, &health_map, &group_now,
            );
            assert_eq!(r_empty["groups"], json!([]));
            assert_eq!(r_empty["nodes"], json!([]));
            assert_eq!(r_empty["hosts"], json!([]));
        }
    }

}
