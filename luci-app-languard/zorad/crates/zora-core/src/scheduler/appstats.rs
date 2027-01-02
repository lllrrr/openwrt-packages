//! In-memory AppID / destination ledger, SQLite-only hot-state restore,
//! and periodic appstats/devapps flushing.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::Ipv4Addr;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;
use serde_json::{json, Map, Value};
use tracing::warn;

use crate::app_ledger::{AppLedgerDoc, LedgerEvent};
use crate::rpc::{build_ip_to_mac, is_non_proxy_ob, val_u64, ZoraDispatcher};
use crate::state::{
    format_local_day, format_local_hour, normalize_mac, now_unix_secs, read_dhcp_leases,
    read_storage_policy,
};
use crate::write_util::{read_json_object_fresh, write_json_atomic};

use super::{FLASH_CHECKPOINT_SEC, PRESENCE_MAX_EVENTS};

const APPSTATS_TMP_FLUSH_SEC: u64 = 15;
pub(super) const APPSTATS_PH_CAP: usize = 2000;
pub(super) const APPSTATS_PH_KEEP: usize = 1500;
pub(super) const APPSTATS_PDAY_H_CAP: usize = 400;
pub(super) const APPSTATS_PDAY_H_KEEP: usize = 300;
const DEVAPPS_MIN_ACTIVE_BYTES: u64 = 6144;
const DESTS_MAX_PER_APP: usize = 24;
const DESTS_KEEP_TOP: usize = 20;
const DESTS_RECENT_SEC: u64 = 300;
const DESTS_MAX_IPS: usize = 6;
const DESTS_MAX_DEVS: usize = 60;
const UNKNOWN_APP_NAME: &str = "未识别";

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

pub(super) fn file_stat_key(path: &Path) -> Option<(u64, u64, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.mtime().max(0) as u64, meta.len(), meta.ino()))
}

#[allow(deprecated)]
pub(super) fn format_local_hh_and_min(ts: i64) -> (String, String) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return ("00".to_string(), "1970-01-01 00:00".to_string());
    }
    let y = out.tm_year + 1900;
    let m = (out.tm_mon + 1) as u32;
    let d = out.tm_mday as u32;
    let h = out.tm_hour as u32;
    let mm = out.tm_min as u32;
    (format!("{h:02}"), format!("{y:04}-{m:02}-{d:02} {h:02}:{mm:02}"))
}

#[derive(Clone, Debug)]
pub(crate) struct FlowDeltaEvent {
    pub(crate) dev_ip: String,
    pub(crate) dst_ip: String,
    pub(crate) domain: String,
    pub(crate) app: String,
    pub(crate) up: u64,
    pub(crate) dn: u64,
    pub(crate) is_proxy: bool,
    pub(crate) outbound: String,
    pub(crate) node: String,
}

fn norm_dest_entry(raw_host: &str, raw_ip: &str) -> Option<(String, String, String)> {
    let mut h = raw_host.trim().to_ascii_lowercase();
    while h.ends_with('.') {
        h.pop();
    }
    let mut ip = raw_ip.trim().to_string();
    if !h.is_empty() && h.parse::<Ipv4Addr>().is_ok() {
        if ip.is_empty() {
            ip = h.clone();
        }
        h.clear();
    }
    if !h.is_empty() && h == ip {
        h.clear();
    }
    let key = if !h.is_empty() {
        h.clone()
    } else {
        ip.clone()
    };
    if key.is_empty() {
        return None;
    }
    Some((key, h, ip))
}

fn push_mru_ip(ips: &mut Vec<String>, ip: &str, limit: usize) {
    if ip.is_empty() {
        return;
    }
    ips.retain(|x| x != ip);
    ips.insert(0, ip.to_string());
    if ips.len() > limit {
        ips.truncate(limit);
    }
}

#[derive(Clone, Debug, Default, Serialize)]
struct DestRecMem {
    h: String,
    ips: Vec<String>,
    d: u64,
    p: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    u: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    dn: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    dd: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    du: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    pd: u64,
    #[serde(skip_serializing_if = "is_zero_u64")]
    pu: u64,
    n: u64,
    t: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    g: String,
}

impl DestRecMem {
    fn from_value(v: &Value) -> Option<Self> {
        let o = v.as_object()?;
        let ips = o
            .get("ips")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .take(DESTS_MAX_IPS)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            h: o.get("h").and_then(Value::as_str).unwrap_or("").to_string(),
            ips,
            d: val_u64(o.get("d")),
            p: val_u64(o.get("p")),
            u: val_u64(o.get("u")),
            dn: val_u64(o.get("dn")),
            dd: val_u64(o.get("dd")),
            du: val_u64(o.get("du")),
            pd: val_u64(o.get("pd")),
            pu: val_u64(o.get("pu")),
            n: val_u64(o.get("n")),
            t: val_u64(o.get("t")),
            g: o.get("g").and_then(Value::as_str).unwrap_or("").to_string(),
        })
    }
}

fn prune_app_dests(epmap: &mut BTreeMap<String, DestRecMem>, now: u64) {
    if epmap.len() <= DESTS_MAX_PER_APP {
        return;
    }
    let mut items: Vec<(String, u64, u64)> = epmap
        .iter()
        .map(|(k, r)| (k.clone(), r.d.saturating_add(r.p), r.t))
        .collect();
    items.sort_unstable_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.0.cmp(&b.0))
    });
    let mut keep: HashSet<String> = HashSet::with_capacity(DESTS_MAX_PER_APP);
    for item in items.iter().take(DESTS_KEEP_TOP) {
        keep.insert(item.0.clone());
    }
    let mut recent: Vec<(String, u64, u64)> = items
        .into_iter()
        .skip(DESTS_KEEP_TOP)
        .filter(|it| now.saturating_sub(it.2) <= DESTS_RECENT_SEC)
        .collect();
    recent.sort_unstable_by(|a, b| {
        b.2.cmp(&a.2)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.0.cmp(&b.0))
    });
    for it in recent {
        if keep.len() >= DESTS_MAX_PER_APP {
            break;
        }
        keep.insert(it.0);
    }
    epmap.retain(|k, _| keep.contains(k));
}

type DestDevsMap = BTreeMap<String, BTreeMap<String, BTreeMap<String, DestRecMem>>>;

fn prune_dest_devs(devs: &mut DestDevsMap) {
    if devs.len() <= DESTS_MAX_DEVS {
        return;
    }
    let mut ranked: Vec<(u64, String)> = devs
        .iter()
        .map(|(ip, amap)| {
            let max_t = amap
                .values()
                .flat_map(|ep| ep.values())
                .map(|r| r.t)
                .max()
                .unwrap_or(0);
            (max_t, ip.clone())
        })
        .collect();
    ranked.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let drop_n = devs.len() - DESTS_MAX_DEVS;
    for (_, ip) in ranked.into_iter().take(drop_n) {
        devs.remove(&ip);
    }
}

#[derive(Clone, Debug, Default, Serialize)]
struct AppDestsDocMem {
    v: u32,
    day: String,
    updated: u64,
    devs: DestDevsMap,
}

impl AppDestsDocMem {
    fn from_map(obj: &Map<String, Value>) -> Self {
        let mut devs = BTreeMap::new();
        if let Some(dm) = obj.get("devs").and_then(Value::as_object) {
            for (ip, amv) in dm {
                if let Some(am) = amv.as_object() {
                    let mut app_map = BTreeMap::new();
                    for (app, epv) in am {
                        if let Some(epm) = epv.as_object() {
                            let mut dests = BTreeMap::new();
                            for (dk, drv) in epm {
                                if let Some(rec) = DestRecMem::from_value(drv) {
                                    dests.insert(dk.clone(), rec);
                                }
                            }
                            if !dests.is_empty() {
                                app_map.insert(app.clone(), dests);
                            }
                        }
                    }
                    if !app_map.is_empty() {
                        devs.insert(ip.clone(), app_map);
                    }
                }
            }
        }
        Self {
            v: 1,
            day: obj
                .get("day")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            updated: val_u64(obj.get("updated")),
            devs,
        }
    }

    fn record_batch(&mut self, now: u64, today: &str, events: &[FlowDeltaEvent]) -> (bool, bool) {
        if events.is_empty() {
            return (false, false);
        }
        let day_rolled = self.day != today;
        if day_rolled {
            self.v = 1;
            self.day = today.to_string();
            self.devs.clear();
        }
        let mut touched: HashSet<(String, String)> = HashSet::new();
        let mut recorded = false;
        for ev in events {
            let bytes = ev.up.saturating_add(ev.dn);
            if bytes == 0 || ev.dev_ip.is_empty() {
                continue;
            }
            let Some((key, h, dst_ip)) = norm_dest_entry(&ev.domain, &ev.dst_ip) else {
                continue;
            };
            let aname = if ev.app.is_empty() {
                UNKNOWN_APP_NAME
            } else {
                ev.app.as_str()
            };
            let rec = self
                .devs
                .entry(ev.dev_ip.clone())
                .or_default()
                .entry(aname.to_string())
                .or_default()
                .entry(key)
                .or_insert_with(|| DestRecMem {
                    h: h.clone(),
                    ..DestRecMem::default()
                });
            if !h.is_empty() && rec.h.is_empty() {
                rec.h = h;
            }
            push_mru_ip(&mut rec.ips, &dst_ip, DESTS_MAX_IPS);
            if ev.is_proxy {
                rec.p = rec.p.saturating_add(bytes);
                rec.pd = rec.pd.saturating_add(ev.dn);
                rec.pu = rec.pu.saturating_add(ev.up);
                let ob = ev.outbound.trim();
                if !ob.is_empty() && !is_non_proxy_ob(ob) {
                    rec.g = ob.to_string();
                }
            } else {
                rec.d = rec.d.saturating_add(bytes);
                rec.dd = rec.dd.saturating_add(ev.dn);
                rec.du = rec.du.saturating_add(ev.up);
            }
            rec.u = rec.u.saturating_add(ev.up);
            rec.dn = rec.dn.saturating_add(ev.dn);
            rec.n = rec.n.saturating_add(1);
            rec.t = rec.t.max(now);
            touched.insert((ev.dev_ip.clone(), aname.to_string()));
            recorded = true;
        }
        if recorded {
            for (ip, app) in touched {
                if let Some(epmap) = self.devs.get_mut(&ip).and_then(|m| m.get_mut(&app)) {
                    prune_app_dests(epmap, now);
                }
            }
            prune_dest_devs(&mut self.devs);
            self.v = 1;
            self.day = today.to_string();
            self.updated = now;
        }
        (recorded, day_rolled && recorded)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct LedgerDiskKey {
    pub(super) app_tmp: Option<(u64, u64, u64)>,
    pub(super) app_ckpt: Option<(u64, u64, u64)>,
    pub(super) dev_tmp: Option<(u64, u64, u64)>,
    pub(super) dev_ckpt: Option<(u64, u64, u64)>,
}

#[derive(Default)]
pub(super) struct AppStatsPersistState {
    pub(super) ledger: AppLedgerDoc,
    pub(super) ledger_key: LedgerDiskKey,
    pub(super) ledger_loaded: bool,
    pub(super) ledger_dirty: bool,
    pub(super) ledger_ckpt_dirty: bool,
    ledger_tmp_save_ts: u64,
    ledger_last_ckpt_ts: u64,

    dests: AppDestsDocMem,
    dests_key: Option<(u64, u64, u64)>,
    dests_loaded: bool,
    pub(super) dests_dirty: bool,
    dests_tmp_save_ts: u64,
}

impl AppStatsPersistState {
    fn sync_ledger_from_disk(
        &mut self,
        app_tmp: &Path,
        app_ckpt: &Path,
        dev_tmp: &Path,
        dev_ckpt: &Path,
        today: &str,
    ) -> bool {
        let key = LedgerDiskKey {
            app_tmp: file_stat_key(app_tmp),
            app_ckpt: file_stat_key(app_ckpt),
            dev_tmp: file_stat_key(dev_tmp),
            dev_ckpt: file_stat_key(dev_ckpt),
        };
        if self.ledger_loaded && key == self.ledger_key {
            return false;
        }
        let (mut doc, migrated) = crate::app_ledger::load_ledger(
            app_tmp, app_ckpt, dev_tmp, dev_ckpt, today,
        );
        if doc.day.is_empty() {
            doc.day = today.to_string();
        }
        self.ledger = doc;
        self.ledger_key = key;
        self.ledger_loaded = true;
        self.ledger_dirty = migrated;
        self.ledger_ckpt_dirty = migrated;
        self.ledger_tmp_save_ts = 0;
        // Monotonic checkpoint clock stays independent of filesystem wall-clock mtime
        // so an RTC-less 1970 boot with 2026 flash files never freezes checkpoints.
        migrated
    }

    fn sync_dests_from_disk(&mut self, tmp_path: &Path) {
        let cur = file_stat_key(tmp_path);
        if self.dests_loaded && cur == self.dests_key {
            return;
        }
        self.dests = if cur.is_some() {
            AppDestsDocMem::from_map(&read_json_object_fresh(tmp_path))
        } else {
            AppDestsDocMem::default()
        };
        self.dests_key = cur;
        self.dests_loaded = true;
        self.dests_dirty = false;
        self.dests_tmp_save_ts = 0;
    }
}

#[cfg(test)]
pub(crate) fn set_appstats_memory_ledger_for_test(
    state_dir: &Path,
    tmp_dir: &Path,
    doc: AppLedgerDoc,
) {
    let key = (state_dir.to_path_buf(), tmp_dir.to_path_buf());
    let mut reg = appstats_registry().lock().unwrap_or_else(|e| e.into_inner());
    let st = reg.entry(key).or_default();
    st.ledger = doc;
    st.ledger_loaded = true;
    st.ledger_dirty = true;
    st.ledger_ckpt_dirty = true;
}

pub(super) fn appstats_registry() -> &'static Mutex<HashMap<(PathBuf, PathBuf), AppStatsPersistState>> {
    static REG: OnceLock<Mutex<HashMap<(PathBuf, PathBuf), AppStatsPersistState>>> =
        OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Read-only snapshot of the in-RAM unflushed unified app/device ledger (if loaded).
pub(crate) fn appstats_memory_ledger(
    state_dir: &Path,
    tmp_dir: &Path,
) -> Option<crate::app_ledger::AppLedgerDoc> {
    let key = (state_dir.to_path_buf(), tmp_dir.to_path_buf());
    let reg = appstats_registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let st = reg.get(&key)?;
    if !st.ledger_loaded && st.ledger.days.is_empty() && st.ledger.day.is_empty() {
        return None;
    }
    Some(st.ledger.clone())
}

fn bucket_row_to_json(row: &crate::history_db::TrafficBucketDbRow) -> Value {
    json!({
        "dd": row.dd,
        "du": row.du,
        "pd": row.pd,
        "pu": row.pu,
        "wrx": row.wrx,
        "wtx": row.wtx,
        "dev": row.dev,
    })
}


impl ZoraDispatcher {
    /// Restore current-day/recent hot state from SQLite after an SQLite-only restart
    /// when legacy JSON history files are absent or stale backups.
    pub(crate) fn restore_sqlite_only_hot_state(&self, now: u64) {
        let today = format_local_day(now as i64);
        let cur_hour = format_local_hour(now as i64);
        let cur_min = ((now / 60) * 60) as i64;
        let app_doc = {
            let guard = self
                .history_db
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let Some(db) = guard.as_ref() else {
                return;
            };
            let mut doc = db.load_app_ledger_range(Some(&today), Some(&today));
            doc.v = crate::app_ledger::APP_LEDGER_VERSION;
            doc.day = today.clone();
            let mins_row = db
                .load_traffic_mins()
                .into_iter()
                .filter(|r| r.ts == cur_min)
                .max_by_key(|r| r.ts);
            let hours = db
                .load_traffic_hours_since(&cur_hour)
                .into_iter()
                .filter(|r| r.key == cur_hour)
                .collect::<Vec<_>>();
            let days = db
                .load_traffic_days()
                .into_iter()
                .filter(|r| r.key == today)
                .collect::<Vec<_>>();
            let events = db.load_presence_events(None, PRESENCE_MAX_EVENTS);
            let presence_doc = db.load_presence_state();
            (doc, mins_row, hours, days, events, presence_doc)
        };
        let (doc, mins_row, hours, days, events, stored_presence) = app_doc;

        // Seed unified app ledger hot memory (today's baseline + proxy ledger fields).
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        {
            let mut reg = appstats_registry()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = reg.entry(reg_key).or_default();
            st.ledger = doc;
            st.ledger_key = LedgerDiskKey {
                app_tmp: file_stat_key(&appstats_tmp),
                app_ckpt: file_stat_key(&appstats_ckpt),
                dev_tmp: file_stat_key(&devapps_tmp),
                dev_ckpt: file_stat_key(&devapps_ckpt),
            };
            st.ledger_loaded = true;
            st.ledger_dirty = false;
            st.ledger_ckpt_dirty = false;
            st.ledger_last_ckpt_ts = now;
        }

        // Seed hot traffic RRD tmpfs files from DB so new deltas accumulate onto the
        // checkpointed current hour/day/minute instead of overwriting earlier bytes.
        let mincur_tmp = self.tmp_path("zora-traffic-mincur.json");
        if !mincur_tmp.exists() {
            if let Some(row) = mins_row {
                let doc = json!({
                    "t": row.ts,
                    "dd": row.dd,
                    "du": row.du,
                    "pd": row.pd,
                    "pu": row.pu,
                });
                let _ = write_json_atomic(&mincur_tmp, &doc, 0o644);
            }
        }
        let hist_tmp = self.tmp_path("zora-traffic-hist.json");
        if !hist_tmp.exists() && (!hours.is_empty() || !days.is_empty()) {
            let mut hmap = Map::new();
            for row in hours {
                let val = bucket_row_to_json(&row);
                hmap.insert(row.key, val);
            }
            let mut dmap = Map::new();
            for row in days {
                let val = bucket_row_to_json(&row);
                dmap.insert(row.key, val);
            }
            let doc = json!({
                "v": 1,
                "hours": Value::Object(hmap),
                "days": Value::Object(dmap),
                "updated": now,
                "dirty": false,
                "last_flush": 1,
            });
            let _ = write_json_atomic(&hist_tmp, &doc, 0o644);
        }

        // Seed hot presence doc from SQLite (devices/slots + events) so devicetimeline
        // remains identical after a clean restart with only history.db.
        let presence_tmp = self.tmp_path("zora-presence.json");
        if !presence_tmp.exists() && (!events.is_empty() || stored_presence.is_some()) {
            let evs: Vec<Value> = events
                .into_iter()
                .map(|ev| {
                    json!({
                        "ts": ev.ts,
                        "kind": ev.kind,
                        "mac": ev.mac,
                        "ip": ev.ip,
                        "name": ev.name,
                        "vendor": ev.vendor,
                        "ingress": ev.ingress,
                        "ingress_tag": ev.ingress_tag,
                        "band": ev.band,
                        "duration_s": ev.duration_s,
                        "inferred": ev.inferred,
                    })
                })
                .collect();
            let mut doc = stored_presence
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            doc.insert("created_ts".to_string(), doc.get("created_ts").cloned().unwrap_or(json!(now)));
            doc.entry("last_sample".to_string()).or_insert(json!(0));
            doc.entry("last_flush".to_string()).or_insert(json!(1));
            doc.insert("dirty".to_string(), json!(false));
            doc.entry("devs".to_string()).or_insert(json!({}));
            doc.insert("events".to_string(), Value::Array(evs));
            let _ = write_json_atomic(&presence_tmp, &Value::Object(doc), 0o644);
        }
    }

    /// Reset in-RAM unified app ledger after storageclean history/all (optionally clearing proxy ledger).
    pub(crate) fn reset_appstats_memory(&self, clear_proxy: bool) {
        let today = format_local_day(now_unix_secs() as i64);
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let mut reg = appstats_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let st = reg.entry(reg_key).or_default();
        let mut doc = AppLedgerDoc::new_v2(&today);
        if !clear_proxy {
            doc.proxy = std::mem::take(&mut st.ledger.proxy);
            doc.node = std::mem::take(&mut st.ledger.node);
            doc.ph = std::mem::take(&mut st.ledger.ph);
            doc.pdays = std::mem::take(&mut st.ledger.pdays);
        }
        st.ledger = doc;
        st.ledger_loaded = true;
        st.ledger_dirty = false;
        st.ledger_ckpt_dirty = false;
        st.ledger_key = LedgerDiskKey::default();
    }

    /// Build an SQLite-only checkpoint payload from in-RAM app state and tiny hot tmpfs files.
    pub(crate) fn build_sqlite_only_flush_payload(
        &self,
    ) -> crate::history_db::HistoryFlushPayload {
        let fake_state = Path::new("/nonexistent-zora-state-dir");
        let mins = crate::history_db::read_traffic_mins_from_files(&self.cfg.tmp_dir, fake_state);
        let (hours, days) =
            crate::history_db::read_traffic_hist_from_files(&self.cfg.tmp_dir, fake_state);
        let events =
            crate::history_db::read_presence_events_from_files(&self.cfg.tmp_dir, fake_state);
        let presence_doc =
            crate::history_db::read_presence_doc_from_files(&self.cfg.tmp_dir, fake_state);
        let ledger = appstats_memory_ledger(&self.cfg.state_dir, &self.cfg.tmp_dir);
        crate::history_db::HistoryFlushPayload {
            mins,
            hours,
            days,
            ledger,
            events,
            presence_doc,
        }
    }


    #[cfg(test)]
    pub(crate) fn record_app_flow_deltas(&self, now: u64, events: &[FlowDeltaEvent]) {
        self.record_app_flow_deltas_with_mono(now, now, events);
    }

    pub(crate) fn record_app_flow_deltas_with_mono(
        &self,
        now: u64,
        mono_now: u64,
        events: &[FlowDeltaEvent],
    ) {
        if self.cfg.read_only || events.is_empty() {
            return;
        }
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "appid") {
            return;
        }
        let pol = read_storage_policy(&self.cfg.state_dir);
        let sqlite_only = self.sqlite_only_history();
        let app_days = (pol.app_days as usize).max(1);
        let ledger_days = (pol.ledger_days as usize).max(1);
        let hourly_days = self.app_hourly_keep_days(pol.app_days);
        let today = format_local_day(now as i64);
        let (hh, min_key) = format_local_hh_and_min(now as i64);
        let known = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let presence = self.load_presence_lite();
        let mut ip_to_mac = build_ip_to_mac(&known, presence.as_ref());
        for lease in read_dhcp_leases(&self.cfg.leases_path) {
            if !lease.ip.is_empty() {
                if let Some(nm) = normalize_mac(&lease.mac) {
                    ip_to_mac.entry(lease.ip).or_insert(nm);
                }
            }
        }
        if let Some(kmap) = known.as_object() {
            for (mac, entry) in kmap {
                if let (Some(nm), Some(lip)) = (
                    normalize_mac(mac),
                    entry.get("last_ip").and_then(Value::as_str),
                ) {
                    if !lip.is_empty() {
                        ip_to_mac.entry(lip.to_string()).or_insert(nm);
                    }
                }
            }
        }

        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        let dests_tmp = self.tmp_path("zora-app-dests.json");
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let mut invalidate_appstats_tmp = false;
        let mut invalidate_appstats_ckpt = false;
        let mut legacy_dev_removed = false;

        let ledger_events: Vec<LedgerEvent> = events
            .iter()
            .map(|ev| LedgerEvent {
                dev_ip: ev.dev_ip.clone(),
                app: ev.app.clone(),
                up: ev.up,
                dn: ev.dn,
                is_proxy: ev.is_proxy,
                outbound: ev.outbound.clone(),
                node: ev.node.clone(),
                domain: ev.domain.clone(),
            })
            .collect();

        {
            let mut reg = appstats_registry()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = reg.entry(reg_key).or_default();

            let migrated = if sqlite_only {
                if !st.ledger_loaded {
                    st.ledger = AppLedgerDoc::new_v2(&today);
                    st.ledger.day = today.clone();
                    st.ledger_loaded = true;
                    st.ledger_key = LedgerDiskKey {
                        app_tmp: file_stat_key(&appstats_tmp),
                        app_ckpt: file_stat_key(&appstats_ckpt),
                        dev_tmp: file_stat_key(&devapps_tmp),
                        dev_ckpt: file_stat_key(&devapps_ckpt),
                    };
                }
                false
            } else {
                st.sync_ledger_from_disk(
                    &appstats_tmp,
                    &appstats_ckpt,
                    &devapps_tmp,
                    &devapps_ckpt,
                    &today,
                )
            };
            let mut changed = migrated;
            if st.ledger.day != today {
                st.ledger.day = today.to_string();
                changed = true;
            }
            let rec = st.ledger.record_batch(
                now,
                &today,
                &hh,
                &min_key,
                &ledger_events,
                &ip_to_mac,
                DEVAPPS_MIN_ACTIVE_BYTES,
            );
            let retention = st.ledger.apply_retention(
                &today,
                app_days,
                ledger_days,
                hourly_days,
                APPSTATS_PH_CAP,
                APPSTATS_PH_KEEP,
                APPSTATS_PDAY_H_CAP,
                APPSTATS_PDAY_H_KEEP,
            );
            if rec || changed || retention {
                st.ledger_dirty = true;
                st.ledger_ckpt_dirty = true;
            }
            let app_tmp_due = st.ledger_dirty
                && (st.ledger_tmp_save_ts == 0
                    || mono_now.saturating_sub(st.ledger_tmp_save_ts) >= APPSTATS_TMP_FLUSH_SEC);
            let migration_ckpt = migrated;
            if app_tmp_due || migration_ckpt {
                if sqlite_only {
                    // SQLite-only: hot ledger lives in RAM and flushes to history.db on
                    // the 900s/shutdown checkpoint; never rewrite legacy JSON history files.
                    st.ledger_tmp_save_ts = mono_now.max(1);
                    st.ledger_dirty = false;
                    st.ledger_ckpt_dirty = false;
                } else if let Ok(val) = serde_json::to_value(&st.ledger) {
                    let tmp_ok = (app_tmp_due || migration_ckpt)
                        && write_json_atomic(&appstats_tmp, &val, 0o644).is_ok();
                    if tmp_ok {
                        st.ledger_tmp_save_ts = mono_now.max(1);
                        st.ledger_dirty = false;
                        invalidate_appstats_tmp = true;
                    }
                    if migration_ckpt && write_json_atomic(&appstats_ckpt, &val, 0o644).is_ok() {
                        st.ledger_last_ckpt_ts = mono_now.max(1);
                        st.ledger_ckpt_dirty = false;
                        invalidate_appstats_ckpt = true;
                        if !tmp_ok {
                            let _ = fs::remove_file(&appstats_tmp);
                            invalidate_appstats_tmp = true;
                        }
                        // Unified v2 is durable in flash; retire legacy devapps split file.
                        let _ = fs::remove_file(&devapps_tmp);
                        let _ = fs::remove_file(&devapps_ckpt);
                        legacy_dev_removed = true;
                    }
                }
            }
            st.ledger_key = LedgerDiskKey {
                app_tmp: file_stat_key(&appstats_tmp),
                app_ckpt: file_stat_key(&appstats_ckpt),
                dev_tmp: file_stat_key(&devapps_tmp),
                dev_ckpt: file_stat_key(&devapps_ckpt),
            };

            st.sync_dests_from_disk(&dests_tmp);
            let (dest_rec, dest_rolled) = st.dests.record_batch(now, &today, events);
            if dest_rec {
                st.dests_dirty = true;
            }
            let dest_due = st.dests_dirty
                && (dest_rolled
                    || st.dests_tmp_save_ts == 0
                    || mono_now.saturating_sub(st.dests_tmp_save_ts) >= APPSTATS_TMP_FLUSH_SEC);
            if dest_due {
                if let Ok(val) = serde_json::to_value(&st.dests) {
                    if write_json_atomic(&dests_tmp, &val, 0o644).is_ok() {
                        st.dests_key = file_stat_key(&dests_tmp);
                        st.dests_tmp_save_ts = mono_now.max(1);
                        st.dests_dirty = false;
                    }
                }
            }
        }

        if invalidate_appstats_tmp {
            self.invalidate_path(&appstats_tmp);
        }
        if invalidate_appstats_ckpt {
            self.invalidate_path(&appstats_ckpt);
        }
        if legacy_dev_removed {
            self.invalidate_path(&devapps_tmp);
            self.invalidate_path(&devapps_ckpt);
        }
    }

    /// Shared mutation path for ledger-mutating RPCs. Holds the scheduler's
    /// `appstats_registry()` lock, preserves buffered RAM deltas, applies the mutation to a
    /// cloned in-memory ledger, writes both durable state and tmpfs atomically (`0o644`),
    /// retires legacy split files, and refreshes `ledger_key`.
    pub(crate) async fn mutate_app_ledger<R>(
        &self,
        fallback_day: &str,
        mutate: impl FnOnce(&mut AppLedgerDoc) -> Result<(R, bool), String>,
    ) -> Result<R, String> {
        if self.cfg.read_only {
            return Err("read-only mode".to_string());
        }
        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let sqlite_only = self.sqlite_only_history();
        if sqlite_only {
            let (out, do_sync, proxy_only) = {
                let mut reg = appstats_registry()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let st = reg.entry(reg_key).or_default();
                if !st.ledger_loaded {
                    st.ledger = AppLedgerDoc::new_v2(fallback_day);
                    st.ledger.day = fallback_day.to_string();
                    st.ledger_loaded = true;
                }
                let mut next = st.ledger.clone();
                let (out, want_persist) = mutate(&mut next)?;
                st.ledger = next;
                st.ledger_loaded = true;
                st.ledger_dirty = true;
                st.ledger_ckpt_dirty = true;
                let proxy_only = AppLedgerDoc {
                    proxy: st.ledger.proxy.clone(),
                    node: st.ledger.node.clone(),
                    ph: st.ledger.ph.clone(),
                    pdays: st.ledger.pdays.clone(),
                    ..AppLedgerDoc::default()
                };
                (out, want_persist, proxy_only)
            };
            if do_sync {
                let db_arc = Arc::clone(&self.history_db);
                let res = tokio::task::spawn_blocking(move || {
                    let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(db) = guard.as_mut() {
                        db.replace_proxy_ledger(&proxy_only)
                    } else {
                        Ok(())
                    }
                })
                .await;
                match res {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => warn!(error = %e, "history.db proxy ledger sync failed"),
                    Err(e) => {
                        warn!(error = %e, "history.db proxy ledger sync blocking task failed")
                    }
                }
            }
            return Ok(out);
        }

        let mut reg = appstats_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let st = reg.entry(reg_key).or_default();
        let migrated = st.sync_ledger_from_disk(
            &appstats_tmp,
            &appstats_ckpt,
            &devapps_tmp,
            &devapps_ckpt,
            fallback_day,
        );
        let mut next = st.ledger.clone();
        let (out, want_persist) = mutate(&mut next)?;
        let persist = want_persist || migrated;
        if !persist {
            st.ledger = next;
            st.ledger_key = LedgerDiskKey {
                app_tmp: file_stat_key(&appstats_tmp),
                app_ckpt: file_stat_key(&appstats_ckpt),
                dev_tmp: file_stat_key(&devapps_tmp),
                dev_ckpt: file_stat_key(&devapps_ckpt),
            };
            return Ok(out);
        }
        let val = serde_json::to_value(&next)
            .map_err(|e| format!("serialize appstats: {e}"))?;
        write_json_atomic(&appstats_ckpt, &val, 0o644)
            .map_err(|e| format!("cannot save appstats: {e}"))?;
        if write_json_atomic(&appstats_tmp, &val, 0o644).is_err() {
            let _ = fs::remove_file(&appstats_tmp);
        }
        let _ = fs::remove_file(&devapps_tmp);
        let _ = fs::remove_file(&devapps_ckpt);
        self.invalidate_path(&appstats_ckpt);
        self.invalidate_path(&appstats_tmp);
        self.invalidate_path(&devapps_tmp);
        self.invalidate_path(&devapps_ckpt);
        let now = now_unix_secs();
        st.ledger = next;
        st.ledger_loaded = true;
        st.ledger_dirty = false;
        st.ledger_ckpt_dirty = false;
        st.ledger_tmp_save_ts = now;
        st.ledger_last_ckpt_ts = now;
        st.ledger_key = LedgerDiskKey {
            app_tmp: file_stat_key(&appstats_tmp),
            app_ckpt: file_stat_key(&appstats_ckpt),
            dev_tmp: file_stat_key(&devapps_tmp),
            dev_ckpt: file_stat_key(&devapps_ckpt),
        };
        Ok(out)
    }

    #[cfg(test)]
    pub(crate) fn flush_appstats_and_devapps(&self, now: u64, force_ckpt: bool) {
        self.flush_appstats_and_devapps_with_mono(now, now, force_ckpt);
    }

    pub(crate) fn flush_appstats_and_devapps_with_mono(
        &self,
        now: u64,
        mono_now: u64,
        force_ckpt: bool,
    ) {
        if self.cfg.read_only {
            return;
        }
        let sqlite_only = self.sqlite_only_history();
        let pol = read_storage_policy(&self.cfg.state_dir);
        let app_days = (pol.app_days as usize).max(1);
        let ledger_days = (pol.ledger_days as usize).max(1);
        let hourly_days = self.app_hourly_keep_days(pol.app_days);
        let today = format_local_day(now as i64);

        let appstats_tmp = self.tmp_path("zora-appstats.json");
        let appstats_ckpt = self.state_path("appstats.json");
        let devapps_tmp = self.tmp_path("zora-devapps.json");
        let devapps_ckpt = self.state_path("devapps.json");
        let dests_tmp = self.tmp_path("zora-app-dests.json");
        let reg_key = (self.cfg.state_dir.clone(), self.cfg.tmp_dir.clone());
        let mut invalidate_appstats_tmp = false;
        let mut invalidate_appstats_ckpt = false;
        let mut legacy_dev_removed = false;

        {
            let mut reg = appstats_registry()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = reg.entry(reg_key).or_default();

            let has_ledger_on_disk = file_stat_key(&appstats_tmp).is_some()
                || file_stat_key(&appstats_ckpt).is_some()
                || file_stat_key(&devapps_tmp).is_some()
                || file_stat_key(&devapps_ckpt).is_some();
            if sqlite_only && !st.ledger_loaded {
                st.ledger = AppLedgerDoc::new_v2(&today);
                st.ledger.day = today.clone();
                st.ledger_loaded = true;
            }
            if st.ledger_loaded || has_ledger_on_disk {
                let migrated = if sqlite_only {
                    false
                } else {
                    st.sync_ledger_from_disk(
                        &appstats_tmp,
                        &appstats_ckpt,
                        &devapps_tmp,
                        &devapps_ckpt,
                        &today,
                    )
                };
                let day_rolled = st.ledger.day != today && !st.ledger.day.is_empty();
                if st.ledger.day != today {
                    st.ledger.day = today.to_string();
                    if day_rolled {
                        st.ledger_dirty = true;
                        st.ledger_ckpt_dirty = true;
                    }
                }
                let retention = st.ledger.apply_retention(
                    &today,
                    app_days,
                    ledger_days,
                    hourly_days,
                    APPSTATS_PH_CAP,
                    APPSTATS_PH_KEEP,
                    APPSTATS_PDAY_H_CAP,
                    APPSTATS_PDAY_H_KEEP,
                );
                if retention {
                    st.ledger_dirty = true;
                    st.ledger_ckpt_dirty = true;
                }
                let do_ckpt = st.ledger_ckpt_dirty
                    && (force_ckpt
                        || migrated
                        || day_rolled
                        || st.ledger_last_ckpt_ts == 0
                        || mono_now.saturating_sub(st.ledger_last_ckpt_ts) >= FLASH_CHECKPOINT_SEC);
                if st.ledger_dirty || do_ckpt {
                    if sqlite_only {
                        st.ledger_tmp_save_ts = mono_now.max(1);
                        st.ledger_last_ckpt_ts = mono_now.max(1);
                        st.ledger_dirty = false;
                        st.ledger_ckpt_dirty = false;
                    } else if let Ok(val) = serde_json::to_value(&st.ledger) {
                        let tmp_ok = st.ledger_dirty
                            && write_json_atomic(&appstats_tmp, &val, 0o644).is_ok();
                        if tmp_ok {
                            st.ledger_tmp_save_ts = mono_now.max(1);
                            st.ledger_dirty = false;
                            invalidate_appstats_tmp = true;
                        }
                        if do_ckpt && write_json_atomic(&appstats_ckpt, &val, 0o644).is_ok() {
                            st.ledger_last_ckpt_ts = mono_now.max(1);
                            st.ledger_ckpt_dirty = false;
                            invalidate_appstats_ckpt = true;
                            if !tmp_ok {
                                let _ = fs::remove_file(&appstats_tmp);
                                invalidate_appstats_tmp = true;
                            }
                            let _ = fs::remove_file(&devapps_tmp);
                            let _ = fs::remove_file(&devapps_ckpt);
                            legacy_dev_removed = true;
                        }
                    }
                }
                st.ledger_key = LedgerDiskKey {
                    app_tmp: file_stat_key(&appstats_tmp),
                    app_ckpt: file_stat_key(&appstats_ckpt),
                    dev_tmp: file_stat_key(&devapps_tmp),
                    dev_ckpt: file_stat_key(&devapps_ckpt),
                };
            }

            if st.dests_loaded && st.dests_dirty {
                if let Ok(val) = serde_json::to_value(&st.dests) {
                    if write_json_atomic(&dests_tmp, &val, 0o644).is_ok() {
                        st.dests_key = file_stat_key(&dests_tmp);
                        st.dests_tmp_save_ts = mono_now.max(1);
                        st.dests_dirty = false;
                    }
                }
            }
        }

        if invalidate_appstats_tmp {
            self.invalidate_path(&appstats_tmp);
        }
        if invalidate_appstats_ckpt {
            self.invalidate_path(&appstats_ckpt);
        }
        if legacy_dev_removed {
            self.invalidate_path(&devapps_tmp);
            self.invalidate_path(&devapps_ckpt);
        }
    }

}
