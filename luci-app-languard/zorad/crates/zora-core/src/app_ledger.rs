//! Unified app/device traffic ledger (single source of truth for `appstats` & `devapps`).
//!
//! Schema v2 stores every hourly day as `days[YYYY-MM-DD].hours[HH][devKey][app] -> row`.
//! App totals are always derived from the per-device rows so `SUM(dev) === SUM(app)`
//! holds by construction. Older days are folded into `days[YYYY-MM-DD].daily` (no
//! `hours` field), and readers report `hourly_available: false` for those days instead
//! of fabricating hour buckets. Legacy `appstats.json` + `devapps.json` are migrated
//! exclusively as fallbacks; when both contain the same day, `devapps` hourly data wins
//! and the two are never summed together.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::state::{
    de_u64_lenient, format_local_day, normalize_mac, now_unix_secs, parse_day_ts, read_json_typed,
};

pub const APP_LEDGER_VERSION: u32 = 2;
pub const APP_LEDGER_HOURLY_MAX_DAYS: usize = 90;

pub fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppRow {
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub b: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub u: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub d: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub pu: u64,
    #[serde(default, deserialize_with = "de_u64_lenient", skip_serializing_if = "is_zero_u64")]
    pub m: u64,
}

impl AppRow {
    pub fn is_zero(&self) -> bool {
        self.b == 0
            && self.u == 0
            && self.d == 0
            && self.dd == 0
            && self.du == 0
            && self.pd == 0
            && self.pu == 0
            && self.m == 0
    }

    pub fn add_assign(&mut self, other: &AppRow) {
        self.b = self.b.saturating_add(other.b);
        self.u = self.u.saturating_add(other.u);
        self.d = self.d.saturating_add(other.d);
        self.dd = self.dd.saturating_add(other.dd);
        self.du = self.du.saturating_add(other.du);
        self.pd = self.pd.saturating_add(other.pd);
        self.pu = self.pu.saturating_add(other.pu);
        self.m = self.m.saturating_add(other.m);
    }

    pub fn add_assign_capped(&mut self, other: &AppRow, max_m: u64) {
        self.add_assign(other);
        self.m = self.m.min(max_m);
    }

    pub fn from_legacy_totals(
        b: u64,
        u: Option<u64>,
        d: Option<u64>,
        q: Option<[u64; 4]>,
        m: u64,
    ) -> Self {
        let qv = q.unwrap_or([0; 4]);
        Self {
            b,
            u: u.unwrap_or(0),
            d: d.unwrap_or(0),
            dd: qv[0],
            du: qv[1],
            pd: qv[2],
            pu: qv[3],
            m,
        }
    }

    pub fn add_event(&mut self, up: u64, dn: u64, is_proxy: bool) {
        let delta = up.saturating_add(dn);
        self.b = self.b.saturating_add(delta);
        self.u = self.u.saturating_add(up);
        self.d = self.d.saturating_add(dn);
        if is_proxy {
            self.pd = self.pd.saturating_add(dn);
            self.pu = self.pu.saturating_add(up);
        } else {
            self.dd = self.dd.saturating_add(dn);
            self.du = self.du.saturating_add(up);
        }
    }
}

fn is_empty_str(s: &str) -> bool {
    s.is_empty()
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LedgerDevice {
    #[serde(default, skip_serializing_if = "is_empty_str")]
    pub ip: String,
    #[serde(default, skip_serializing_if = "is_empty_str")]
    pub mac: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppLedgerDay {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub devs: BTreeMap<String, LedgerDevice>,
    /// hour (`00`..`23`) -> device key -> app -> row. Presence of this map means
    /// the day still has exact hourly detail.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hours: BTreeMap<String, BTreeMap<String, BTreeMap<String, AppRow>>>,
    /// Device rows for folded or legacy daily-only days (no `hours`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub daily: BTreeMap<String, BTreeMap<String, AppRow>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub lasts: BTreeMap<String, BTreeMap<String, u64>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub low: BTreeMap<String, u64>,
}

impl AppLedgerDay {
    pub fn is_hourly(&self) -> bool {
        !self.hours.is_empty()
    }

    pub fn ensure_dev(&mut self, key: &str, ip: &str, mac: &str) {
        let dev = self.devs.entry(key.to_string()).or_default();
        if !ip.is_empty() {
            dev.ip = ip.to_string();
        }
        if !mac.is_empty() {
            dev.mac = normalize_mac(mac).unwrap_or_else(|| mac.to_string());
        }
    }

    pub fn merge_device_key(&mut self, old_key: &str, new_key: &str) -> bool {
        if old_key == new_key || old_key.is_empty() || new_key.is_empty() {
            return false;
        }
        let mut changed = false;
        if let Some(old_dev) = self.devs.remove(old_key) {
            let dst = self.devs.entry(new_key.to_string()).or_default();
            if dst.ip.is_empty() && !old_dev.ip.is_empty() {
                dst.ip = old_dev.ip;
            }
            if dst.mac.is_empty() && !old_dev.mac.is_empty() {
                dst.mac = old_dev.mac;
            }
            changed = true;
        }
        if let Some(old_rows) = self.daily.remove(old_key) {
            let dst = self.daily.entry(new_key.to_string()).or_default();
            for (app, row) in old_rows {
                dst.entry(app).or_default().add_assign_capped(&row, 1440);
            }
            changed = true;
        }
        for hmap in self.hours.values_mut() {
            if let Some(old_rows) = hmap.remove(old_key) {
                let dst = hmap.entry(new_key.to_string()).or_default();
                for (app, row) in old_rows {
                    dst.entry(app).or_default().add_assign_capped(&row, 60);
                }
                changed = true;
            }
        }
        if let Some(old_last) = self.lasts.remove(old_key) {
            let dst = self.lasts.entry(new_key.to_string()).or_default();
            for (app, ts) in old_last {
                let slot = dst.entry(app).or_insert(0);
                *slot = (*slot).max(ts);
            }
            changed = true;
        }
        changed
    }

    pub fn fold_hours(&mut self) -> bool {
        if self.hours.is_empty() {
            return false;
        }
        let hours = std::mem::take(&mut self.hours);
        for (_hh, hmap) in hours {
            for (dev_key, apps) in hmap {
                let dst_dev = self.daily.entry(dev_key).or_default();
                for (app, row) in apps {
                    dst_dev.entry(app).or_default().add_assign_capped(&row, 1440);
                }
            }
        }
        true
    }

    pub fn device_rows(&self) -> BTreeMap<String, BTreeMap<String, AppRow>> {
        if !self.hours.is_empty() {
            let mut out: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
            for hmap in self.hours.values() {
                for (dev_key, apps) in hmap {
                    let dst_dev = out.entry(dev_key.clone()).or_default();
                    for (app, row) in apps {
                        dst_dev.entry(app.clone()).or_default().add_assign(row);
                    }
                }
            }
            out
        } else {
            self.daily.clone()
        }
    }

    pub fn app_rows(&self) -> BTreeMap<String, AppRow> {
        let mut out: BTreeMap<String, AppRow> = BTreeMap::new();
        for apps in self.device_rows().values() {
            for (app, row) in apps {
                out.entry(app.clone()).or_default().add_assign(row);
            }
        }
        out
    }

    pub fn aggregate_hour_range(
        &self,
        start_hour: u8,
        end_hour: u8,
        out_dev: &mut BTreeMap<String, BTreeMap<String, AppRow>>,
    ) {
        if self.hours.is_empty() {
            // Daily-only legacy/folded day; full-day fallback only.
            for (dev_key, apps) in &self.daily {
                let dst_dev = out_dev.entry(dev_key.clone()).or_default();
                for (app, row) in apps {
                    dst_dev.entry(app.clone()).or_default().add_assign(row);
                }
            }
            return;
        }
        for (hh, hmap) in &self.hours {
            let Ok(h) = hh.parse::<u8>() else { continue };
            if h < start_hour || h > end_hour {
                continue;
            }
            for (dev_key, apps) in hmap {
                let dst_dev = out_dev.entry(dev_key.clone()).or_default();
                for (app, row) in apps {
                    dst_dev.entry(app.clone()).or_default().add_assign(row);
                }
            }
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct HostLedgerEntry {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub b: u64,
    #[serde(default)]
    pub n: BTreeMap<String, u64>,
    #[serde(default)]
    pub g: BTreeMap<String, u64>,
}

impl HostLedgerEntry {
    pub fn add(&mut self, delta: u64, leaf: Option<&str>, ob: &str) {
        self.b = self.b.saturating_add(delta);
        if let Some(l) = leaf {
            let slot = self.n.entry(l.to_string()).or_insert(0);
            *slot = slot.saturating_add(delta);
        }
        let slot = self.g.entry(ob.to_string()).or_insert(0);
        *slot = slot.saturating_add(delta);
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProxyDayEntry {
    #[serde(default)]
    pub g: BTreeMap<String, u64>,
    #[serde(default)]
    pub n: BTreeMap<String, u64>,
    #[serde(default)]
    pub h: BTreeMap<String, HostLedgerEntry>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LedgerMinRow {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub b: u64,
    #[serde(default)]
    pub counted: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LedgerMinState {
    #[serde(default)]
    pub key: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub k: u64,
    #[serde(default)]
    pub devs: BTreeMap<String, BTreeMap<String, LedgerMinRow>>,
}

/// Canonical unified traffic ledger stored in `appstats.json` / tmpfs `zora-appstats.json`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AppLedgerDoc {
    #[serde(default)]
    pub v: u32,
    #[serde(default)]
    pub day: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub updated: u64,
    #[serde(default)]
    pub days: BTreeMap<String, AppLedgerDay>,
    #[serde(default)]
    pub proxy: BTreeMap<String, u64>,
    #[serde(default)]
    pub node: BTreeMap<String, u64>,
    #[serde(default)]
    pub ph: BTreeMap<String, HostLedgerEntry>,
    #[serde(default)]
    pub pdays: BTreeMap<String, ProxyDayEntry>,
    #[serde(default, rename = "_min")]
    pub min_state: LedgerMinState,
}

#[derive(Clone, Debug, Default)]
pub struct LedgerEvent {
    pub dev_ip: String,
    pub app: String,
    pub up: u64,
    pub dn: u64,
    pub is_proxy: bool,
    pub outbound: String,
    pub node: String,
    pub domain: String,
}

fn val_u64(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f as u64)
            })
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

fn value_u64_map(v: Option<&Value>) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    if let Some(obj) = v.and_then(Value::as_object) {
        for (k, val) in obj {
            let n = val_u64(Some(val));
            if n > 0 {
                out.insert(k.clone(), n);
            }
        }
    }
    out
}

fn value_nested_u64_map(v: Option<&Value>) -> BTreeMap<String, BTreeMap<String, u64>> {
    let mut out = BTreeMap::new();
    if let Some(obj) = v.and_then(Value::as_object) {
        for (k, val) in obj {
            let inner = value_u64_map(Some(val));
            if !inner.is_empty() {
                out.insert(k.clone(), inner);
            }
        }
    }
    out
}

fn value_4w_map(v: Option<&Value>) -> BTreeMap<String, [u64; 4]> {
    let mut out = BTreeMap::new();
    if let Some(obj) = v.and_then(Value::as_object) {
        for (k, val) in obj {
            if let Some(arr) = val.as_array() {
                let q = [
                    val_u64(arr.first()),
                    val_u64(arr.get(1)),
                    val_u64(arr.get(2)),
                    val_u64(arr.get(3)),
                ];
                if q.iter().any(|&x| x > 0) {
                    out.insert(k.clone(), q);
                }
            }
        }
    }
    out
}

fn value_nested_4w_map(v: Option<&Value>) -> BTreeMap<String, BTreeMap<String, [u64; 4]>> {
    let mut out = BTreeMap::new();
    if let Some(obj) = v.and_then(Value::as_object) {
        for (k, val) in obj {
            let inner = value_4w_map(Some(val));
            if !inner.is_empty() {
                out.insert(k.clone(), inner);
            }
        }
    }
    out
}

fn legacy_host_map(v: Option<&Value>) -> BTreeMap<String, HostLedgerEntry> {
    let mut out = BTreeMap::new();
    if let Some(obj) = v.and_then(Value::as_object) {
        for (host, val) in obj {
            let Some(e) = val.as_object() else { continue };
            let b = val_u64(e.get("b"));
            let mut entry = HostLedgerEntry {
                b,
                n: BTreeMap::new(),
                g: BTreeMap::new(),
            };
            if let Some(nv) = e.get("n") {
                if let Some(s) = nv.as_str().filter(|s| !s.trim().is_empty()) {
                    if b > 0 {
                        entry.n.insert(s.trim().to_string(), b);
                    }
                } else {
                    entry.n = value_u64_map(Some(nv));
                }
            }
            if let Some(gv) = e.get("g") {
                if let Some(s) = gv.as_str().filter(|s| !s.trim().is_empty()) {
                    if b > 0 {
                        entry.g.insert(s.trim().to_string(), b);
                    }
                } else {
                    entry.g = value_u64_map(Some(gv));
                }
            }
            out.insert(host.clone(), entry);
        }
    }
    out
}

fn legacy_proxy_days(v: Option<&Value>) -> BTreeMap<String, ProxyDayEntry> {
    let mut out = BTreeMap::new();
    if let Some(obj) = v.and_then(Value::as_object) {
        for (day, val) in obj {
            let Some(e) = val.as_object() else { continue };
            out.insert(
                day.clone(),
                ProxyDayEntry {
                    g: value_u64_map(e.get("g")),
                    n: value_u64_map(e.get("n")),
                    h: legacy_host_map(e.get("h")),
                },
            );
        }
    }
    out
}

fn legacy_min_state(v: Option<&Value>) -> LedgerMinState {
    let Some(o) = v.and_then(Value::as_object) else {
        return LedgerMinState::default();
    };
    let mut devs = BTreeMap::new();
    if let Some(dm) = o.get("devs").and_then(Value::as_object) {
        for (dev, am) in dm {
            let Some(aobj) = am.as_object() else { continue };
            let mut inner = BTreeMap::new();
            for (app, rv) in aobj {
                let Some(ro) = rv.as_object() else { continue };
                inner.insert(
                    app.clone(),
                    LedgerMinRow {
                        b: val_u64(ro.get("b")),
                        counted: ro
                            .get("counted")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    },
                );
            }
            if !inner.is_empty() {
                devs.insert(dev.clone(), inner);
            }
        }
    }
    LedgerMinState {
        key: o
            .get("key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        k: val_u64(o.get("k")),
        devs,
    }
}

fn legacy_device_from_key(key: &str) -> LedgerDevice {
    if key.contains(':') && normalize_mac(key).is_some() {
        LedgerDevice {
            ip: String::new(),
            mac: normalize_mac(key).unwrap_or_else(|| key.to_string()),
        }
    } else if key.contains(':') {
        LedgerDevice {
            ip: String::new(),
            mac: key.to_string(),
        }
    } else {
        LedgerDevice {
            ip: key.to_string(),
            mac: String::new(),
        }
    }
}

/// Convert a legacy daily `appstats` bucket (current or `hist[day]`) to device rows.
fn legacy_appstats_day(bucket: &Value) -> BTreeMap<String, BTreeMap<String, AppRow>> {
    let Some(obj) = bucket.as_object() else {
        return BTreeMap::new();
    };
    let dev_b = value_nested_u64_map(obj.get("dev"));
    let dev_up = value_nested_u64_map(obj.get("dev_up"));
    let dev_dn = value_nested_u64_map(obj.get("dev_dn"));
    let dev_4w = value_nested_4w_map(obj.get("dev_4w"));
    let mut rows: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
    for (dev_key, apps) in &dev_b {
        let dst = rows.entry(dev_key.clone()).or_default();
        for (app, &b) in apps {
            let u = dev_up.get(dev_key).and_then(|m| m.get(app)).copied();
            let d = dev_dn.get(dev_key).and_then(|m| m.get(app)).copied();
            let q = dev_4w.get(dev_key).and_then(|m| m.get(app)).copied();
            let row = AppRow::from_legacy_totals(b, u, d, q, 0);
            if !row.is_zero() {
                dst.insert(app.clone(), row);
            }
        }
    }

    // Preserve app totals that are not present in the device map by placing the residual
    // into an explicit `_unassigned` device bucket. This keeps SUM(dev) === SUM(app) exact.
    let apps_b = value_u64_map(obj.get("apps"));
    let apps_up = value_u64_map(obj.get("apps_up"));
    let apps_dn = value_u64_map(obj.get("apps_dn"));
    let apps_4w = value_4w_map(obj.get("apps_4w"));
    let mut agg: BTreeMap<String, AppRow> = BTreeMap::new();
    for apps in rows.values() {
        for (app, row) in apps {
            agg.entry(app.clone()).or_default().add_assign(row);
        }
    }
    let names: HashSet<String> = apps_b
        .keys()
        .chain(agg.keys())
        .cloned()
        .collect();
    for app in names {
        let target = AppRow {
            b: apps_b.get(&app).copied().unwrap_or(0),
            u: apps_up.get(&app).copied().unwrap_or(0),
            d: apps_dn.get(&app).copied().unwrap_or(0),
            dd: apps_4w.get(&app).copied().unwrap_or([0; 4])[0],
            du: apps_4w.get(&app).copied().unwrap_or([0; 4])[1],
            pd: apps_4w.get(&app).copied().unwrap_or([0; 4])[2],
            pu: apps_4w.get(&app).copied().unwrap_or([0; 4])[3],
            m: 0,
        };
        let cur = agg.get(&app).cloned().unwrap_or_default();
        let residual = AppRow {
            b: target.b.saturating_sub(cur.b),
            u: target.u.saturating_sub(cur.u),
            d: target.d.saturating_sub(cur.d),
            dd: target.dd.saturating_sub(cur.dd),
            du: target.du.saturating_sub(cur.du),
            pd: target.pd.saturating_sub(cur.pd),
            pu: target.pu.saturating_sub(cur.pu),
            m: 0,
        };
        if !residual.is_zero() {
            rows.entry("_unassigned".to_string())
                .or_default()
                .entry(app)
                .and_modify(|r| r.add_assign(&residual))
                .or_insert(residual);
        }
    }
    rows.retain(|_, apps| {
        apps.retain(|_, row| !row.is_zero());
        !apps.is_empty()
    });
    rows
}

fn legacy_day_from_appstats_bucket(
    bucket: &Value,
) -> (BTreeMap<String, BTreeMap<String, AppRow>>, BTreeMap<String, u64>) {
    let rows = legacy_appstats_day(bucket);
    let low = bucket
        .as_object()
        .map(|o| value_u64_map(o.get("low")))
        .unwrap_or_default();
    (rows, low)
}

fn migrate_legacy_devapps_day(recs: &Value) -> (AppLedgerDay, bool) {
    let Some(rec_map) = recs.as_object() else {
        return (AppLedgerDay::default(), false);
    };
    let mut devs = BTreeMap::new();
    let mut rows_daily: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
    let mut hours: BTreeMap<String, BTreeMap<String, BTreeMap<String, AppRow>>> = BTreeMap::new();
    let mut lasts: BTreeMap<String, BTreeMap<String, u64>> = BTreeMap::new();
    let mut legacy_apps_rows: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
    let mut any_hours = false;
    let mut any_daily_only = false;

    for (dev_key, rec_val) in rec_map {
        let Some(rec) = rec_val.as_object() else { continue };
        let mut ip = rec
            .get("ip")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let mut mac = rec
            .get("mac")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if mac.is_empty() && dev_key.contains(':') {
            mac = dev_key.clone();
        }
        if ip.is_empty() && !dev_key.contains(':') {
            ip = dev_key.clone();
        }
        if !ip.is_empty() || !mac.is_empty() {
            devs.insert(
                dev_key.clone(),
                LedgerDevice {
                    ip,
                    mac: normalize_mac(&mac).unwrap_or(mac),
                },
            );
        }

        let day_apps = rec.get("apps").and_then(Value::as_object);
        let mut app_last: BTreeMap<String, u64> = BTreeMap::new();
        if let Some(am) = day_apps {
            for (app, rv) in am {
                if let Some(ro) = rv.as_object() {
                    let last = val_u64(ro.get("last"));
                    if last > 0 {
                        app_last.insert(app.clone(), last);
                    }
                    let row = AppRow {
                        b: val_u64(ro.get("b")),
                        u: val_u64(ro.get("u")),
                        d: val_u64(ro.get("d")),
                        dd: val_u64(ro.get("dd")),
                        du: val_u64(ro.get("du")),
                        pd: val_u64(ro.get("pd")),
                        pu: val_u64(ro.get("pu")),
                        m: val_u64(ro.get("m")),
                    };
                    if !row.is_zero() {
                        legacy_apps_rows
                            .entry(dev_key.clone())
                            .or_default()
                            .insert(app.clone(), row);
                    }
                }
            }
        }
        if !app_last.is_empty() {
            lasts.insert(dev_key.clone(), app_last);
        }

        let mut hour_entries: Vec<(String, Map<String, Value>)> = Vec::new();
        if let Some(hm) = rec.get("hours").and_then(Value::as_object) {
            for (hh_raw, hv) in hm {
                let Ok(h) = hh_raw.trim().parse::<u8>() else {
                    continue;
                };
                if h > 23 {
                    continue;
                }
                let Some(am) = hv.as_object() else { continue };
                if am.is_empty() {
                    continue;
                }
                hour_entries.push((format!("{h:02}"), am.clone()));
            }
        }
        if !hour_entries.is_empty() {
            any_hours = true;
            for (hh, am) in hour_entries {
                let dst_h = hours.entry(hh).or_default().entry(dev_key.clone()).or_default();
                for (app, rv) in am {
                    let Some(ro) = rv.as_object() else { continue };
                    let row = AppRow {
                        b: val_u64(ro.get("b")),
                        u: val_u64(ro.get("u")),
                        d: val_u64(ro.get("d")),
                        dd: val_u64(ro.get("dd")),
                        du: val_u64(ro.get("du")),
                        pd: val_u64(ro.get("pd")),
                        pu: val_u64(ro.get("pu")),
                        m: val_u64(ro.get("m")),
                    };
                    if !row.is_zero() {
                        dst_h.entry(app.clone()).or_default().add_assign_capped(&row, 60);
                    }
                }
            }
        } else {
            any_daily_only = true;
            if let Some(am) = day_apps {
                let dst = rows_daily.entry(dev_key.clone()).or_default();
                for (app, rv) in am {
                    let Some(ro) = rv.as_object() else { continue };
                    let row = AppRow {
                        b: val_u64(ro.get("b")),
                        u: val_u64(ro.get("u")),
                        d: val_u64(ro.get("d")),
                        dd: val_u64(ro.get("dd")),
                        du: val_u64(ro.get("du")),
                        pd: val_u64(ro.get("pd")),
                        pu: val_u64(ro.get("pu")),
                        m: val_u64(ro.get("m")),
                    };
                    if !row.is_zero() {
                        dst.entry(app.clone()).or_default().add_assign_capped(&row, 1440);
                    }
                }
            }
        }
    }

    if any_hours && any_daily_only {
        // Mixed legacy day: fall back to daily-only to avoid mixing partial hourly data
        // with daily rows (never fabricate an hour bucket). Derive daily rows from hours
        // where needed and merge with the daily-only records.
        let hours_taken = std::mem::take(&mut hours);
        for hmap in hours_taken.into_values() {
            for (dev_key, apps) in hmap {
                let dst = rows_daily.entry(dev_key).or_default();
                for (app, row) in apps {
                    dst.entry(app).or_default().add_assign_capped(&row, 1440);
                }
            }
        }
        for (dev_key, apps) in &legacy_apps_rows {
            let dst = rows_daily.entry(dev_key.clone()).or_default();
            for (app, row) in apps {
                dst.insert(app.clone(), row.clone());
            }
        }
        any_hours = false;
    }

    if any_hours {
        // Validate that hourly rows do not silently drop nonzero legacy daily fields.
        // If the legacy day-apps row conflicts with the hourly aggregate, keep the day
        // as an explicit daily-only snapshot (lossless, no fabricated hour allocation).
        let mut hour_agg: BTreeMap<String, BTreeMap<String, AppRow>> = BTreeMap::new();
        for hmap in hours.values() {
            for (dev, apps) in hmap {
                let dst_dev = hour_agg.entry(dev.clone()).or_default();
                for (app, row) in apps {
                    dst_dev.entry(app.clone()).or_default().add_assign_capped(row, 1440);
                }
            }
        }
        let mut mismatch = false;
        for (dev, apps) in &legacy_apps_rows {
            for (app, lrow) in apps {
                let hrow = hour_agg
                    .get(dev)
                    .and_then(|m| m.get(app))
                    .cloned()
                    .unwrap_or_default();
                let conflict = (lrow.b > 0 && lrow.b != hrow.b)
                    || (lrow.u > 0 && lrow.u != hrow.u)
                    || (lrow.d > 0 && lrow.d != hrow.d)
                    || (lrow.dd > 0 && lrow.dd != hrow.dd)
                    || (lrow.du > 0 && lrow.du != hrow.du)
                    || (lrow.pd > 0 && lrow.pd != hrow.pd)
                    || (lrow.pu > 0 && lrow.pu != hrow.pu)
                    || (lrow.m > 0 && lrow.m != hrow.m.min(1440));
                if conflict {
                    mismatch = true;
                    break;
                }
            }
            if mismatch {
                break;
            }
        }
        if mismatch {
            let mut merged = hour_agg;
            for (dev, apps) in legacy_apps_rows {
                let dst = merged.entry(dev).or_default();
                for (app, row) in apps {
                    dst.insert(app, row);
                }
            }
            rows_daily = merged;
            hours.clear();
            any_hours = false;
        }
    }

    let day = AppLedgerDay {
        devs,
        hours: if any_hours { hours } else { BTreeMap::new() },
        daily: if any_hours {
            BTreeMap::new()
        } else {
            rows_daily
        },
        lasts,
        low: BTreeMap::new(),
    };
    (day, any_hours)
}

/// Pure read-only migration from legacy `appstats` + `devapps` values into the unified ledger.
pub fn migrate_legacy_values(
    appstats: Option<&Value>,
    devapps: Option<&Value>,
    fallback_day: &str,
) -> AppLedgerDoc {
    let mut doc = AppLedgerDoc {
        v: APP_LEDGER_VERSION,
        day: fallback_day.to_string(),
        updated: now_unix_secs(),
        ..AppLedgerDoc::default()
    };
    #[allow(unused_assignments)]
    let mut legacy_curr_day = String::new();
    let mut legacy_lows: BTreeMap<String, BTreeMap<String, u64>> = BTreeMap::new();
    if let Some(st) = appstats.and_then(Value::as_object) {
        legacy_curr_day = st
            .get("day")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if !legacy_curr_day.is_empty() {
            doc.day = legacy_curr_day.clone();
            let bucket = Value::Object(st.clone());
            let (rows, low) = legacy_day_from_appstats_bucket(&bucket);
            if !rows.is_empty() || !low.is_empty() {
                let mut day = AppLedgerDay {
                    devs: rows
                        .keys()
                        .map(|k| (k.clone(), legacy_device_from_key(k)))
                        .collect(),
                    daily: rows,
                    low: low.clone(),
                    ..AppLedgerDay::default()
                };
                if !day.daily.is_empty() {
                    day.low = low;
                    legacy_lows.insert(legacy_curr_day.clone(), day.low.clone());
                    doc.days.insert(legacy_curr_day.clone(), day);
                }
            }
        }
        if let Some(hist) = st.get("hist").and_then(Value::as_object) {
            for (dk, bucket) in hist {
                if *dk == legacy_curr_day {
                    continue; // current bucket is authoritative; never double-count same day
                }
                let Some(_) = strict_day(dk) else { continue };
                let (rows, low) = legacy_day_from_appstats_bucket(bucket);
                if rows.is_empty() && low.is_empty() {
                    continue;
                }
                let day = AppLedgerDay {
                    devs: rows
                        .keys()
                        .map(|k| (k.clone(), legacy_device_from_key(k)))
                        .collect(),
                    daily: rows,
                    low: low.clone(),
                    ..AppLedgerDay::default()
                };
                if !day.daily.is_empty() {
                    legacy_lows.insert(dk.clone(), day.low.clone());
                    doc.days.insert(dk.clone(), day);
                }
            }
        }
        doc.proxy = value_u64_map(st.get("proxy"));
        doc.node = value_u64_map(st.get("node"));
        doc.ph = legacy_host_map(st.get("ph"));
        doc.pdays = legacy_proxy_days(st.get("pdays"));
    }

    // devapps has device-level hourly detail and takes precedence for any day it covers.
    if let Some(da) = devapps.and_then(Value::as_object) {
        if let Some(days) = da.get("days").and_then(Value::as_object) {
            for (dk, recs) in days {
                if strict_day(dk).is_none() {
                    continue;
                }
                if recs.as_object().is_none_or(|m| m.is_empty()) {
                    continue;
                }
                let (mut day, has_hours) = migrate_legacy_devapps_day(recs);
                // Preserve legacy appstats low counters for the same day as metadata only.
                if let Some(low) = legacy_lows.get(dk) {
                    if !low.is_empty() {
                        day.low = low.clone();
                    }
                }
                let _ = has_hours;
                if !day.daily.is_empty() || !day.hours.is_empty() {
                    doc.days.insert(dk.clone(), day);
                }
            }
        }
        doc.min_state = legacy_min_state(da.get("_min"));
    }
    if doc.day.is_empty() {
        doc.day = doc
            .days
            .keys()
            .next_back()
            .cloned()
            .unwrap_or_else(|| fallback_day.to_string());
    }
    doc
}

/// Load the unified ledger from disk. A v2 file always wins; legacy `appstats` + `devapps`
/// are only read when no v2 ledger exists. `migrated` is true when legacy files were used.
pub fn load_ledger(
    tmp_appstats: &Path,
    state_appstats: &Path,
    tmp_devapps: &Path,
    state_devapps: &Path,
    fallback_day: &str,
) -> (AppLedgerDoc, bool) {
    for path in [tmp_appstats, state_appstats] {
        if let Some(doc) = read_json_typed::<AppLedgerDoc>(path) {
            if doc.v == APP_LEDGER_VERSION {
                return (doc, false);
            }
        }
    }
    let legacy_app = read_json_typed::<Value>(tmp_appstats)
        .filter(|v| v.is_object())
        .or_else(|| {
            read_json_typed::<Value>(state_appstats).filter(|v| v.is_object())
        });
    let legacy_dev = read_json_typed::<Value>(tmp_devapps)
        .filter(|v| v.is_object())
        .or_else(|| {
            read_json_typed::<Value>(state_devapps).filter(|v| v.is_object())
        });
    let migrated = legacy_app.is_some() || legacy_dev.is_some();
    (
        migrate_legacy_values(legacy_app.as_ref(), legacy_dev.as_ref(), fallback_day),
        migrated,
    )
}

fn strict_day(raw: &str) -> Option<(i32, u32, u32)> {
    let s = raw.trim();
    if s.len() != 10 || &s[4..5] != "-" || &s[7..8] != "-" {
        return None;
    }
    let y: i32 = s[0..4].parse().ok()?;
    let m: u32 = s[5..7].parse().ok()?;
    let d: u32 = s[8..10].parse().ok()?;
    if !(1..=12).contains(&m) || y < 1970 {
        return None;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let dim = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        _ => return None,
    };
    if d < 1 || d > dim {
        return None;
    }
    Some((y, m, d))
}

pub fn valid_strict_day(raw: &str) -> Option<String> {
    let s = raw.trim();
    strict_day(s)?;
    Some(s.to_string())
}

pub fn shift_day(day: &str, days_back: i64) -> Option<String> {
    strict_day(day)?;
    // Anchor at local noon so a 23-hour DST spring-forward day cannot shift the date back twice.
    let base = parse_day_ts(day)?;
    Some(format_local_day(
        base.saturating_add(43_200).saturating_sub(days_back.saturating_mul(86_400)),
    ))
}

fn step_back_minutes(cur_min: u64, prev_min: u64, min_key: &str, prev_key: &str) -> bool {
    (prev_min > 0 && cur_min < prev_min)
        || (prev_min == 0 && !prev_key.is_empty() && min_key < prev_key)
}

impl AppLedgerDoc {
    pub fn new_v2(day: &str) -> Self {
        Self {
            v: APP_LEDGER_VERSION,
            day: day.to_string(),
            updated: now_unix_secs(),
            ..Self::default()
        }
    }

    pub fn ensure_upgraded(&mut self, fallback_day: &str) {
        if self.v != APP_LEDGER_VERSION {
            *self = Self::new_v2(fallback_day);
        }
    }

    /// Record a batch of classified flow deltas into the authoritative ledger.
    /// Returns true when anything changed. `app_days` is unused here; retention is
    /// applied explicitly by the caller via `apply_retention`.
    #[allow(clippy::too_many_arguments)]
    pub fn record_batch(
        &mut self,
        now: u64,
        today: &str,
        hh: &str,
        min_key: &str,
        events: &[LedgerEvent],
        ip_to_mac: &HashMap<String, String>,
        active_min_bytes: u64,
    ) -> bool {
        if events.is_empty() {
            return false;
        }
        self.v = APP_LEDGER_VERSION;
        if self.day != today {
            self.day = today.to_string();
        }
        let cur_min = now / 60;
        let prev_min = self.min_state.k;
        let stepped_back = step_back_minutes(
            cur_min,
            prev_min,
            min_key,
            self.min_state.key.as_str(),
        );
        let minute_collapsed = !stepped_back
            && (self.min_state.key != min_key || (prev_min > 0 && cur_min > prev_min));
        if !stepped_back {
            if minute_collapsed {
                self.min_state = LedgerMinState {
                    key: min_key.to_string(),
                    k: cur_min,
                    devs: BTreeMap::new(),
                };
            } else {
                self.min_state.key = min_key.to_string();
                self.min_state.k = cur_min;
            }
        }

        let hourly_mode = self
            .days
            .get(today)
            .map(|d| d.is_hourly() || d.daily.is_empty())
            .unwrap_or(true);

        let mut changed = false;
        for ev in events {
            let bytes = ev.up.saturating_add(ev.dn);
            if bytes == 0 || ev.dev_ip.is_empty() {
                continue;
            }
            let app = if ev.app.is_empty() {
                "未识别"
            } else {
                ev.app.as_str()
            };
            let mac = ip_to_mac
                .get(&ev.dev_ip)
                .and_then(|m| normalize_mac(m));
            let dev_key = mac.clone().unwrap_or_else(|| ev.dev_ip.clone());
            let day = self.days.entry(today.to_string()).or_default();
            if dev_key != ev.dev_ip && day.devs.contains_key(&ev.dev_ip) {
                day.merge_device_key(&ev.dev_ip, &dev_key);
            }
            day.ensure_dev(
                &dev_key,
                &ev.dev_ip,
                mac.as_deref().unwrap_or(""),
            );
            let last = day
                .lasts
                .entry(dev_key.clone())
                .or_default()
                .entry(app.to_string())
                .or_insert(0);
            if now > *last {
                *last = now;
            }
            let row = if hourly_mode {
                let row = day
                    .hours
                    .entry(hh.to_string())
                    .or_default()
                    .entry(dev_key.clone())
                    .or_default()
                    .entry(app.to_string())
                    .or_default();
                row.add_event(ev.up, ev.dn, ev.is_proxy);
                row
            } else {
                let row = day
                    .daily
                    .entry(dev_key.clone())
                    .or_default()
                    .entry(app.to_string())
                    .or_default();
                row.add_event(ev.up, ev.dn, ev.is_proxy);
                row
            };

            if !stepped_back {
                let mrow = self
                    .min_state
                    .devs
                    .entry(dev_key.clone())
                    .or_default()
                    .entry(app.to_string())
                    .or_default();
                mrow.b = mrow.b.saturating_add(bytes);
                if mrow.b >= active_min_bytes && !mrow.counted {
                    mrow.counted = true;
                    if hourly_mode {
                        // `row` is the hour row.
                        if row.m < 60 {
                            row.m += 1;
                        }
                    } else if row.m < 1440 {
                        row.m += 1;
                    }
                }
            }

            if ev.is_proxy {
                let ob = ev.outbound.trim();
                if !ob.is_empty() && !is_non_proxy_label(ob) {
                    *self.proxy.entry(ob.to_string()).or_insert(0) = self
                        .proxy
                        .get(ob)
                        .copied()
                        .unwrap_or(0)
                        .saturating_add(bytes);
                    let leaf_raw = ev.node.trim();
                    let leaf = (!leaf_raw.is_empty() && !is_non_proxy_label(leaf_raw))
                        .then_some(leaf_raw);
                    if let Some(l) = leaf {
                        let slot = self.node.entry(l.to_string()).or_insert(0);
                        *slot = slot.saturating_add(bytes);
                    }
                    let host = ev.domain.trim();
                    if !host.is_empty() {
                        self.ph
                            .entry(host.to_string())
                            .or_default()
                            .add(bytes, leaf, ob);
                    }
                    let pd = self.pdays.entry(today.to_string()).or_default();
                    *pd.g.entry(ob.to_string()).or_insert(0) =
                        pd.g.get(ob).copied().unwrap_or(0).saturating_add(bytes);
                    if let Some(l) = leaf {
                        let slot = pd.n.entry(l.to_string()).or_insert(0);
                        *slot = slot.saturating_add(bytes);
                    }
                    if !host.is_empty() {
                        pd.h.entry(host.to_string())
                            .or_default()
                            .add(bytes, leaf, ob);
                    }
                }
            }
            changed = true;
        }
        if changed {
            self.updated = now;
        }
        changed
    }

    #[allow(clippy::too_many_arguments)]
    pub fn apply_retention(
        &mut self,
        today: &str,
        app_days: usize,
        ledger_days: usize,
        hourly_keep_days: usize,
        ph_cap: usize,
        ph_keep: usize,
        pday_h_cap: usize,
        pday_h_keep: usize,
    ) -> bool {
        let mut changed = false;
        let app_keep = app_days.max(1);
        let hourly_keep = hourly_keep_days.clamp(1, APP_LEDGER_HOURLY_MAX_DAYS);
        if let Some(cutoff) = shift_day(today, (hourly_keep as i64).saturating_sub(1)) {
            let keys: Vec<String> = self.days.keys().cloned().collect();
            for dk in keys {
                if dk.as_str() >= cutoff.as_str() {
                    continue;
                }
                if let Some(day) = self.days.get_mut(&dk) {
                    if day.fold_hours() {
                        changed = true;
                    }
                }
            }
        }
        if self.days.len() > app_keep {
            let drop_n = self.days.len() - app_keep;
            let keys: Vec<String> = self.days.keys().take(drop_n).cloned().collect();
            for k in keys {
                self.days.remove(&k);
                changed = true;
            }
        }
        if trim_host_map(&mut self.ph, ph_cap, ph_keep) {
            changed = true;
        }
        if let Some(pd) = self.pdays.get_mut(today) {
            if trim_host_map(&mut pd.h, pday_h_cap, pday_h_keep) {
                changed = true;
            }
        }
        if self.pdays.len() > ledger_days.max(1) {
            let drop_n = self.pdays.len() - ledger_days.max(1);
            let keys: Vec<String> = self.pdays.keys().take(drop_n).cloned().collect();
            for k in keys {
                self.pdays.remove(&k);
                changed = true;
            }
        }
        changed
    }

    pub fn rename_app(&mut self, old: &str, new: &str) -> bool {
        if old.is_empty() || new.is_empty() || old == new {
            return false;
        }
        fn rename_map(
            map: &mut BTreeMap<String, BTreeMap<String, AppRow>>,
            old: &str,
            new: &str,
            max_m: u64,
            changed: &mut bool,
        ) {
            for apps in map.values_mut() {
                if let Some(row) = apps.remove(old) {
                    apps.entry(new.to_string())
                        .or_default()
                        .add_assign_capped(&row, max_m);
                    *changed = true;
                }
            }
        }
        let mut changed = false;
        for day in self.days.values_mut() {
            rename_map(&mut day.daily, old, new, 1440, &mut changed);
            for hmap in day.hours.values_mut() {
                rename_map(hmap, old, new, 60, &mut changed);
            }
            if let Some(row) = day.low.remove(old) {
                let slot = day.low.entry(new.to_string()).or_insert(0);
                *slot = slot.saturating_add(row);
                changed = true;
            }
            for lasts in day.lasts.values_mut() {
                if let Some(ts) = lasts.remove(old) {
                    let slot = lasts.entry(new.to_string()).or_insert(0);
                    *slot = (*slot).max(ts);
                    changed = true;
                }
            }
        }
        changed
    }

    pub fn delete_app(&mut self, name: &str) -> bool {
        if name.is_empty() {
            return false;
        }
        let mut changed = false;
        for day in self.days.values_mut() {
            day.low.remove(name);
            for lasts in day.lasts.values_mut() {
                if lasts.remove(name).is_some() {
                    changed = true;
                }
            }
            for apps in day.daily.values_mut() {
                if apps.remove(name).is_some() {
                    changed = true;
                }
            }
            for hmap in day.hours.values_mut() {
                for apps in hmap.values_mut() {
                    if apps.remove(name).is_some() {
                        changed = true;
                    }
                }
            }
            day.daily.retain(|_, m| !m.is_empty());
            day.hours.retain(|_, hm| {
                hm.retain(|_, m| !m.is_empty());
                !hm.is_empty()
            });
        }
        changed
    }

    pub fn clear_app_data(&mut self) -> bool {
        let changed = !self.days.is_empty() || !self.min_state.devs.is_empty();
        self.days.clear();
        self.min_state.devs.clear();
        changed
    }

    pub fn hourly_day_available(&self, day: &str) -> bool {
        match self.days.get(day) {
            Some(d) => d.is_hourly(),
            None => false,
        }
    }

    pub fn device_totals_for_day(
        &self,
        day: &str,
    ) -> BTreeMap<String, BTreeMap<String, AppRow>> {
        self.days
            .get(day)
            .map(|d| d.device_rows())
            .unwrap_or_default()
    }

    pub fn device_identity(&self, weekday: &str, key: &str) -> Option<LedgerDevice> {
        self.days
            .get(weekday)
            .and_then(|d| d.devs.get(key))
            .cloned()
    }
}

fn is_non_proxy_label(s: &str) -> bool {
    let l = s.trim().to_ascii_lowercase();
    matches!(
        l.as_str(),
        "direct" | "block" | "reject" | "reject-drop" | "autodirect" | "dns" | "pass" | "pass-rule"
    )
}

fn trim_host_map(map: &mut BTreeMap<String, HostLedgerEntry>, cap: usize, keep_n: usize) -> bool {
    if map.len() <= cap {
        return false;
    }
    let mut ranked: Vec<(u64, String)> = map.iter().map(|(k, v)| (v.b, k.clone())).collect();
    ranked.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let keep: HashSet<String> = ranked.into_iter().take(keep_n).map(|(_, k)| k).collect();
    map.retain(|k, _| keep.contains(k));
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn event(ip: &str, app: &str, up: u64, dn: u64, proxy: bool) -> LedgerEvent {
        LedgerEvent {
            dev_ip: ip.to_string(),
            app: app.to_string(),
            up,
            dn,
            is_proxy: proxy,
            outbound: if proxy { "Proxy".to_string() } else { "direct".to_string() },
            node: if proxy { "HK-01".to_string() } else { String::new() },
            domain: String::new(),
        }
    }

    fn sum_row_array(apps: &BTreeMap<String, AppRow>) -> [u64; 8] {
        let mut out = [0u64; 8];
        for r in apps.values() {
            out[0] = out[0].saturating_add(r.b);
            out[1] = out[1].saturating_add(r.u);
            out[2] = out[2].saturating_add(r.d);
            out[3] = out[3].saturating_add(r.dd);
            out[4] = out[4].saturating_add(r.du);
            out[5] = out[5].saturating_add(r.pd);
            out[6] = out[6].saturating_add(r.pu);
            out[7] = out[7].saturating_add(r.m);
        }
        out
    }

    fn assert_day_conservation(day: &AppLedgerDay) {
        let mut from_devs: BTreeMap<String, AppRow> = BTreeMap::new();
        for apps in day.device_rows().values() {
            for (app, row) in apps {
                from_devs
                    .entry(app.clone())
                    .or_default()
                    .add_assign(row);
            }
        }
        assert_eq!(sum_row_array(&day.app_rows()), sum_row_array(&from_devs));
        if !day.hours.is_empty() {
            let mut hour_sum: BTreeMap<String, AppRow> = BTreeMap::new();
            for hmap in day.hours.values() {
                for apps in hmap.values() {
                    for (app, row) in apps {
                        hour_sum
                            .entry(app.clone())
                            .or_default()
                            .add_assign(row);
                    }
                }
            }
            assert_eq!(sum_row_array(&hour_sum), sum_row_array(&day.app_rows()));
        }
    }

    #[test]
    fn unified_record_conserves_apps_devices_and_hours() {
        let mut doc = AppLedgerDoc::new_v2("2026-01-02");
        let mut macs = HashMap::new();
        macs.insert("192.168.1.10".to_string(), "AA:BB:CC:DD:EE:10".to_string());
        macs.insert("192.168.1.11".to_string(), "aa:bb:cc:dd:ee:11".to_string());
        let events = vec![
            event("192.168.1.10", "YouTube", 100, 900, true),
            event("192.168.1.10", "YouTube", 50, 450, true),
            event("192.168.1.11", "Steam", 200, 800, false),
            event("192.168.1.11", "YouTube", 10, 90, false),
        ];
        assert!(doc.record_batch(
            1_700_000_000,
            "2026-01-02",
            "09",
            "2026-01-02 09:33",
            &events,
            &macs,
            6144,
        ));
        assert!(doc.record_batch(
            1_700_000_400,
            "2026-01-02",
            "10",
            "2026-01-02 10:00",
            &[event("192.168.1.10", "YouTube", 25, 75, true)],
            &macs,
            6144,
        ));
        let day = doc.days.get("2026-01-02").unwrap();
        assert!(day.is_hourly());
        assert_day_conservation(day);
        // Device merge uses MAC as canonical key once resolved.
        assert!(day.devs.contains_key("aa:bb:cc:dd:ee:10"));
        assert!(!day.devs.contains_key("192.168.1.10"));
        // Total bytes across apps == across devices == across hours.
        let app_sum = sum_row_array(&day.app_rows());
        assert_eq!(app_sum[0], 1000 + 500 + 1000 + 100 + 100);
        let mut h0 = BTreeMap::new();
        day.aggregate_hour_range(9, 9, &mut h0);
        let h9: BTreeMap<String, AppRow> = {
            let mut m: BTreeMap<String, AppRow> = BTreeMap::new();
            for (_, apps) in h0 {
                for (app, row) in apps {
                    m.entry(app).or_default().add_assign(&row);
                }
            }
            m
        };
        assert_eq!(sum_row_array(&h9)[0], 1000 + 500 + 1000 + 100);
        let mut h10 = BTreeMap::new();
        day.aggregate_hour_range(10, 10, &mut h10);
        let mut sum10 = [0u64; 8];
        for apps in h10.values() {
            let s = sum_row_array(apps);
            for i in 0..8 {
                sum10[i] = sum10[i].saturating_add(s[i]);
            }
        }
        assert_eq!(sum10[0], 100);
    }

    #[test]
    fn tiered_folding_preserves_daily_totals_and_drops_hourly() {
        let mut doc = AppLedgerDoc::new_v2("2026-01-20");
        let mut macs = HashMap::new();
        macs.insert("192.168.1.10".to_string(), "aa:bb:cc:dd:ee:10".to_string());
        // day-10 (will fold because >7 days old)
        doc.record_batch(
            1_700_000_000,
            "2026-01-10",
            "08",
            "2026-01-10 08:01",
            &[event("192.168.1.10", "YouTube", 100, 300, true)],
            &macs,
            6144,
        );
        doc.record_batch(
            1_700_000_000,
            "2026-01-10",
            "09",
            "2026-01-10 09:01",
            &[event("192.168.1.10", "Steam", 50, 150, false)],
            &macs,
            6144,
        );
        // day-1 (stays hourly)
        doc.record_batch(
            1_700_000_000,
            "2026-01-19",
            "11",
            "2026-01-19 11:01",
            &[event("192.168.1.10", "YouTube", 10, 20, true)],
            &macs,
            6144,
        );
        let before = doc.days["2026-01-10"].app_rows();
        let before_arr = sum_row_array(&before);
        let before_dev = sum_row_array(
            &doc.days["2026-01-10"]
                .device_rows()
                .values()
                .flat_map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())))
                .fold(BTreeMap::new(), |mut acc: BTreeMap<String, AppRow>, (k, v)| {
                    acc.entry(k).or_default().add_assign(&v);
                    acc
                }),
        );
        assert!(doc.apply_retention("2026-01-20", 30, 35, 7, 2000, 1500, 400, 300));
        let folded = &doc.days["2026-01-10"];
        assert!(!folded.is_hourly());
        assert!(!folded.daily.is_empty());
        assert_eq!(sum_row_array(&folded.app_rows()), before_arr);
        let folded_dev = sum_row_array(
            &folded
                .device_rows()
                .values()
                .flat_map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())))
                .fold(BTreeMap::new(), |mut acc: BTreeMap<String, AppRow>, (k, v)| {
                    acc.entry(k).or_default().add_assign(&v);
                    acc
                }),
        );
        assert_eq!(folded_dev, before_dev);
        assert!(doc.days["2026-01-19"].is_hourly());
        assert_day_conservation(folded);
    }

    #[test]
    fn legacy_migration_prefers_devapps_hourly_and_never_double_counts() {
        let appstats = json!({
            "day": "2026-01-19",
            "apps": { "YouTube": 9000, "OnlyDaily": 500 },
            "dev": {
                "192.168.1.88": { "YouTube": 9000 },
                "192.168.1.77": { "OnlyDaily": 500 }
            },
            "proxy": { "Proxy": 12345 },
            "node": { "HK-01": 12345 },
            "ph": { "v.example": { "b": 12345, "n": "HK-01", "g": "Proxy" } },
            "hist": {
                "2026-01-18": { "apps": { "OldApp": 777 }, "dev": { "192.168.1.77": { "OldApp": 777 } } }
            }
        });
        let devapps = json!({
            "days": {
                "2026-01-19": {
                    "aa:bb:cc:dd:ee:ff": {
                        "ip": "192.168.1.88",
                        "mac": "aa:bb:cc:dd:ee:ff",
                        "apps": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 15, "last": 1700000100 } },
                        "hours": { "09": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 15 } } }
                    }
                }
            },
            "_min": { "key": "2026-01-19 09:44", "k": 28200000, "devs": {} }
        });
        let doc = migrate_legacy_values(Some(&appstats), Some(&devapps), "2026-01-20");
        let today = &doc.days["2026-01-19"];
        assert!(today.is_hourly());
        let app_rows = today.app_rows();
        assert_eq!(app_rows.get("YouTube").unwrap().b, 2000);
        assert_eq!(app_rows.get("OnlyDaily"), None); // appstats same-day totals not summed
        assert_day_conservation(today);
        // Legacy hist day without devapps is preserved as daily-only.
        let old = &doc.days["2026-01-18"];
        assert!(!old.is_hourly());
        assert_eq!(old.app_rows().get("OldApp").unwrap().b, 777);
        assert_eq!(doc.proxy.get("Proxy"), Some(&12345));
        assert_eq!(doc.ph.get("v.example").unwrap().n.get("HK-01"), Some(&12345));
    }

    #[test]
    fn legacy_devapps_field_mismatch_falls_back_to_lossless_daily() {
        let devapps = json!({
            "days": {
                "2026-01-19": {
                    "aa:bb:cc:dd:ee:ff": {
                        "ip": "192.168.1.88",
                        "mac": "aa:bb:cc:dd:ee:ff",
                        "apps": { "YouTube": { "b": 2000, "u": 200, "d": 1800, "m": 15, "last": 1700000100 } },
                        "hours": { "09": { "YouTube": { "b": 2000, "m": 15 } } }
                    }
                }
            }
        });
        let doc = migrate_legacy_values(None, Some(&devapps), "2026-01-20");
        let day = &doc.days["2026-01-19"];
        // Missing hourly u/d cannot be fabricated; whole day becomes daily-only and lossless.
        assert!(!day.is_hourly());
        let row = day.app_rows().get("YouTube").unwrap().clone();
        assert_eq!((row.b, row.u, row.d), (2000, 200, 1800));
        assert_day_conservation(day);
    }
}
