//! In-memory 2s + 1m time-slice snapshot rings, optional cold gzip daily archive,
//! and historical fallback queries for `snapshotslice`.
//!
//! Rings are strictly bounded and preserve true pre-truncation `total_*` counts
//! alongside Top-N lists. When `timeslice_archive_days > 0`, sealed 1m frames
//! older than [`ARCHIVE_HOT_RAM_FRAMES`] are flushed to daily multi-member
//! `.jsonl.gz` files and evicted from hot RAM.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};
use crate::state::{
    format_local_day, local_day_start_ts, normalize_timeslice_bucket_sec, parse_day_ts,
    statvfs_storage,
};
use crate::write_util::write_stream_atomic;

/// 5 minutes at the 2s `honkpoll` cadence.
pub const SNAPSHOT_RING_CAP: usize = 150;
pub const TOP_CLIENTS: usize = 32;
pub const TOP_APPS: usize = 32;
pub const TOP_CLIENT_APPS: usize = 8;
pub const TOP_FLOWS: usize = 50;

pub const MINUTE_TOP_CLIENTS: usize = 64;
pub const MINUTE_TOP_APPS: usize = 64;
pub const MINUTE_TOP_CLIENT_APPS: usize = 8;
pub const MINUTE_MAX_FRAMES_CAP: usize = 48 * 360;
pub const MINUTE_MIN_FLOWS: usize = 10;
pub const MINUTE_MAX_FLOWS: usize = 500;
pub const MINUTE_DEFAULT_MAX_FLOWS: usize = 50;

/// Hot RAM frames retained when cold gzip disk archiving is enabled (1 hour at 60s granularity).
pub const ARCHIVE_HOT_RAM_FRAMES: usize = 60;
/// Minimum available bytes required on the archive filesystem before appending (32 MiB).
pub const ARCHIVE_MIN_FREE_BYTES: u64 = 32 * 1024 * 1024;
/// Upper bound on decompressed bytes read from a single daily archive file (128 MiB).
pub const MAX_ARCHIVE_DECOMPRESSED_BYTES: u64 = 128 * 1024 * 1024;

/// Effective rollup ring capacity given RAM hours, disk archive days, and bucket granularity.
/// When archiving is enabled, keeps at least 1 hour of hot RAM frames plus 30 buffer frames
/// so sealed frames buffer safely between archive flushes.
pub fn effective_minute_ring_cap_for_bucket(
    hours: u32,
    archive_days: u32,
    bucket_sec: u32,
) -> usize {
    let bsec = normalize_timeslice_bucket_sec(bucket_sec);
    let fph = (3600 / bsec as usize).max(1);
    let hot_archive = fph;
    let base = (hours as usize).saturating_mul(fph);
    if archive_days > 0 {
        base.max(hot_archive.saturating_add(30))
            .min(MINUTE_MAX_FRAMES_CAP)
    } else {
        base.min(MINUTE_MAX_FRAMES_CAP)
    }
}

/// Effective 1-minute ring capacity given RAM hours and disk archive days (60s bucket).
/// When archiving is enabled, keeps at least `ARCHIVE_HOT_RAM_FRAMES + 30` frames
/// so sealed frames buffer safely between 15-minute archive flushes.
pub fn effective_minute_ring_cap(hours: u64, archive_days: u64) -> usize {
    effective_minute_ring_cap_for_bucket(
        hours.min(u32::MAX as u64) as u32,
        archive_days.min(u32::MAX as u64) as u32,
        MINUTE_SEC as u32,
    )
}

/// Directory storing daily cold gzip time-slice archives (`<state_dir>/timeslice`).
pub fn archive_dir_for(state_dir: &Path) -> PathBuf {
    state_dir.join("timeslice")
}

const SNAPSHOT_MATCH_RADIUS_SEC: u64 = 4;
const SNAPSHOT_DNS_CAP: usize = 30;
const MINUTE_DNS_CAP: usize = 60;
const HISTORY_FLOW_CAP: usize = 100;
const HISTORY_DNS_CAP: usize = 80;
const MAX_MINUTE_TMPFS_LOAD_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ARCHIVE_LINE_BYTES: usize = 2 * 1024 * 1024;
const TICK_INTERVAL_SEC: u64 = 2;
const MINUTE_SEC: u64 = 60;
const ACC_MAX_UNIQUE_CLIENTS: usize = 512;
const ACC_MAX_UNIQUE_APPS: usize = 512;
const ACC_MAX_DROPPED_KEYS: usize = 4096;

fn default_bucket_sec() -> u32 {
    MINUTE_SEC as u32
}

#[inline]
fn frame_bucket_sec(bsec: u32) -> u32 {
    if bsec == 0 {
        MINUTE_SEC as u32
    } else {
        bsec
    }
}

#[derive(Deserialize)]
struct TsProbe {
    #[serde(default)]
    ts: u64,
    #[serde(default = "default_bucket_sec")]
    bucket_sec: u32,
}

#[inline]
fn frame_overlaps_window(frame_ts: u64, bucket_sec: u32, start: u64, end: u64) -> bool {
    frame_ts < end && frame_ts.saturating_add(bucket_sec.max(1) as u64) > start
}

#[inline]
fn hash_key<T: Hash>(key: &T) -> u64 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    hasher.finish()
}

#[inline]
fn insert_dropped_key(set: &mut HashSet<u64>, key_hash: u64) {
    if set.len() < ACC_MAX_DROPPED_KEYS {
        set.insert(key_hash);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceClientApp {
    pub app: String,
    pub class: String,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub total_bps: u64,
    pub bytes: u64,
    pub direct_bps: u64,
    pub proxy_bps: u64,
    pub is_direct: bool,
    pub is_proxy: bool,
    pub flows: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceClient {
    pub ip: String,
    pub name: String,
    pub total_bps: u64,
    pub direct_bps: u64,
    pub proxy_bps: u64,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub bytes: u64,
    pub apps: Vec<SliceClientApp>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceApp {
    pub app: String,
    pub class: String,
    pub total_bps: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SliceFlow {
    pub src_ip: String,
    pub target: String,
    pub app: String,
    pub route: String,
    pub is_direct: bool,
    pub is_final: bool,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct SliceLatency {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wan_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dns_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loss_pct: Option<f64>,
}

impl SliceLatency {
    pub fn is_empty(&self) -> bool {
        self.wan_ms.is_none()
            && self.dns_ms.is_none()
            && self.proxy_ms.is_none()
            && self.loss_pct.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct TickSnapshot {
    pub ts: u64,
    /// Actual sample interval in milliseconds (0 => legacy default 2s).
    #[serde(default)]
    pub dt_ms: u64,
    /// Exact raw bytes observed in this interval (used for lossless rollups when dt_ms > 0).
    #[serde(default)]
    pub dn_bytes: u64,
    #[serde(default)]
    pub up_bytes: u64,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub clients: Vec<SliceClient>,
    pub apps: Vec<SliceApp>,
    pub flows: Vec<SliceFlow>,
    #[serde(default)]
    pub total_clients: usize,
    #[serde(default)]
    pub total_apps: usize,
    #[serde(default)]
    pub total_flows: usize,
}

impl TickSnapshot {
    pub fn is_empty(&self) -> bool {
        self.dn_bps == 0
            && self.up_bps == 0
            && self.clients.is_empty()
            && self.apps.is_empty()
            && self.flows.is_empty()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MinuteSnapshot {
    pub ts: u64,
    #[serde(default = "default_bucket_sec")]
    pub bucket_sec: u32,
    pub samples: u32,
    pub dn_bps: u64,
    pub up_bps: u64,
    pub clients: Vec<SliceClient>,
    pub apps: Vec<SliceApp>,
    pub flows: Vec<SliceFlow>,
    #[serde(default)]
    pub total_clients: usize,
    #[serde(default)]
    pub total_apps: usize,
    #[serde(default)]
    pub total_flows: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency: Option<SliceLatency>,
}

impl Default for MinuteSnapshot {
    fn default() -> Self {
        Self {
            ts: 0,
            bucket_sec: default_bucket_sec(),
            samples: 0,
            dn_bps: 0,
            up_bps: 0,
            clients: Vec::new(),
            apps: Vec::new(),
            flows: Vec::new(),
            total_clients: 0,
            total_apps: 0,
            total_flows: 0,
            latency: None,
        }
    }
}

#[derive(Debug, Default)]
struct LatencyAcc {
    wan_sum: f64,
    wan_n: u32,
    dns_sum: f64,
    dns_n: u32,
    proxy_sum: f64,
    proxy_n: u32,
    loss_sum: f64,
    loss_n: u32,
}

impl LatencyAcc {
    fn feed(&mut self, lat: &SliceLatency) {
        if let Some(v) = lat.wan_ms.filter(|v| v.is_finite() && *v > 0.0) {
            self.wan_sum += v;
            self.wan_n = self.wan_n.saturating_add(1);
        }
        if let Some(v) = lat.dns_ms.filter(|v| v.is_finite() && *v > 0.0) {
            self.dns_sum += v;
            self.dns_n = self.dns_n.saturating_add(1);
        }
        if let Some(v) = lat.proxy_ms.filter(|v| v.is_finite() && *v > 0.0) {
            self.proxy_sum += v;
            self.proxy_n = self.proxy_n.saturating_add(1);
        }
        if let Some(v) = lat.loss_pct.filter(|v| v.is_finite() && *v >= 0.0) {
            self.loss_sum += v;
            self.loss_n = self.loss_n.saturating_add(1);
        }
    }

    fn finish(&self) -> Option<SliceLatency> {
        let out = SliceLatency {
            wan_ms: (self.wan_n > 0).then(|| round1(self.wan_sum / self.wan_n as f64)),
            dns_ms: (self.dns_n > 0).then(|| round1(self.dns_sum / self.dns_n as f64)),
            proxy_ms: (self.proxy_n > 0).then(|| round1(self.proxy_sum / self.proxy_n as f64)),
            loss_pct: (self.loss_n > 0).then(|| round1(self.loss_sum / self.loss_n as f64)),
        };
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }
}

#[derive(Debug, Default)]
struct MinClientAppAcc {
    class: String,
    dn_bytes: u128,
    up_bytes: u128,
    total_bytes: u128,
    direct_bytes: u128,
    proxy_bytes: u128,
    bytes: u64,
    is_direct: bool,
    is_proxy: bool,
    flows: u32,
}

#[derive(Debug, Default)]
struct MinClientAcc {
    name: String,
    total_bytes: u128,
    direct_bytes: u128,
    proxy_bytes: u128,
    dn_bytes: u128,
    up_bytes: u128,
    bytes: u64,
    apps: HashMap<String, MinClientAppAcc>,
}

#[derive(Debug, Default)]
struct MinAppAcc {
    class: String,
    total_bytes: u128,
}

#[derive(Debug, Default)]
struct MinFlowAcc {
    is_direct: bool,
    is_final: bool,
    dn_bytes: u128,
    up_bytes: u128,
    bytes: u64,
}

type FlowKey = (String, String, String, String);

#[derive(Debug)]
struct MinuteAccumulator {
    ts: u64,
    bucket_sec: u32,
    last_ts: u64,
    last_tick_ms: u64,
    explicit_elapsed_ms: u64,
    samples: u32,
    dn_bytes: u64,
    up_bytes: u64,
    clients: HashMap<String, MinClientAcc>,
    apps: HashMap<String, MinAppAcc>,
    flows: HashMap<FlowKey, MinFlowAcc>,
    max_tick_clients: usize,
    max_tick_apps: usize,
    max_tick_flows: usize,
    extra_clients_dropped: HashSet<u64>,
    extra_apps_dropped: HashSet<u64>,
    extra_flows_dropped: HashSet<u64>,
    latency: LatencyAcc,
}

impl MinuteAccumulator {
    fn new(bucket_ts: u64, bucket_sec: u32) -> Self {
        Self {
            ts: bucket_ts,
            bucket_sec: bucket_sec.max(1),
            last_ts: bucket_ts,
            last_tick_ms: 0,
            explicit_elapsed_ms: 0,
            samples: 0,
            dn_bytes: 0,
            up_bytes: 0,
            clients: HashMap::new(),
            apps: HashMap::new(),
            flows: HashMap::new(),
            max_tick_clients: 0,
            max_tick_apps: 0,
            max_tick_flows: 0,
            extra_clients_dropped: HashSet::new(),
            extra_apps_dropped: HashSet::new(),
            extra_flows_dropped: HashSet::new(),
            latency: LatencyAcc::default(),
        }
    }

    fn feed(&mut self, snap: &TickSnapshot, latency: Option<SliceLatency>, max_flows: usize) {
        let tick_ms = if snap.dt_ms > 0 {
            snap.dt_ms as u128
        } else {
            (TICK_INTERVAL_SEC as u128) * 1000
        };
        let scale = |bps: u64| -> u128 { (bps as u128).saturating_mul(tick_ms) / 1000 };
        let tick_ms_u64 = tick_ms.min(u64::MAX as u128) as u64;
        self.last_tick_ms = tick_ms_u64;
        if snap.dt_ms > 0 {
            self.explicit_elapsed_ms = self.explicit_elapsed_ms.saturating_add(tick_ms_u64);
        }
        self.samples = self.samples.saturating_add(1);
        self.last_ts = self.last_ts.max(snap.ts);
        let total_dn = if snap.dt_ms > 0 {
            snap.dn_bytes as u128
        } else {
            snap.dn_bps as u128 * (TICK_INTERVAL_SEC as u128)
        };
        let total_up = if snap.dt_ms > 0 {
            snap.up_bytes as u128
        } else {
            snap.up_bps as u128 * (TICK_INTERVAL_SEC as u128)
        };
        self.dn_bytes = self
            .dn_bytes
            .saturating_add(total_dn.min(u64::MAX as u128) as u64);
        self.up_bytes = self
            .up_bytes
            .saturating_add(total_up.min(u64::MAX as u128) as u64);
        self.max_tick_clients = self
            .max_tick_clients
            .max(snap.total_clients.max(snap.clients.len()));
        self.max_tick_apps = self
            .max_tick_apps
            .max(snap.total_apps.max(snap.apps.len()));
        self.max_tick_flows = self
            .max_tick_flows
            .max(snap.total_flows.max(snap.flows.len()));

        for c in &snap.clients {
            if !self.clients.contains_key(&c.ip) && self.clients.len() >= ACC_MAX_UNIQUE_CLIENTS {
                insert_dropped_key(&mut self.extra_clients_dropped, hash_key(&c.ip));
                continue;
            }
            let acc = self.clients.entry(c.ip.clone()).or_default();
            if acc.name.trim().is_empty() && !c.name.trim().is_empty() {
                acc.name = c.name.clone();
            }
            acc.total_bytes = acc
                .total_bytes
                .saturating_add(scale(c.total_bps));
            acc.direct_bytes = acc
                .direct_bytes
                .saturating_add(scale(c.direct_bps));
            acc.proxy_bytes = acc
                .proxy_bytes
                .saturating_add(scale(c.proxy_bps));
            acc.dn_bytes = acc
                .dn_bytes
                .saturating_add(scale(c.dn_bps));
            acc.up_bytes = acc
                .up_bytes
                .saturating_add(scale(c.up_bps));
            acc.bytes = acc.bytes.saturating_add(c.bytes);
            for a in &c.apps {
                let aacc = acc.apps.entry(a.app.clone()).or_default();
                if aacc.class.is_empty() || (aacc.class == "other" && !a.class.is_empty()) {
                    aacc.class = a.class.clone();
                }
                aacc.dn_bytes = aacc
                    .dn_bytes
                    .saturating_add(scale(a.dn_bps));
                aacc.up_bytes = aacc
                    .up_bytes
                    .saturating_add(scale(a.up_bps));
                aacc.total_bytes = aacc
                    .total_bytes
                    .saturating_add(scale(a.total_bps));
                aacc.direct_bytes = aacc
                    .direct_bytes
                    .saturating_add(scale(a.direct_bps));
                aacc.proxy_bytes = aacc
                    .proxy_bytes
                    .saturating_add(scale(a.proxy_bps));
                aacc.bytes = aacc.bytes.saturating_add(a.bytes);
                aacc.is_direct |= a.is_direct;
                aacc.is_proxy |= a.is_proxy;
                aacc.flows = aacc.flows.max(a.flows);
            }
        }

        for a in &snap.apps {
            if !self.apps.contains_key(&a.app) && self.apps.len() >= ACC_MAX_UNIQUE_APPS {
                insert_dropped_key(&mut self.extra_apps_dropped, hash_key(&a.app));
                continue;
            }
            let acc = self.apps.entry(a.app.clone()).or_default();
            if acc.class.is_empty() || (acc.class == "other" && !a.class.is_empty()) {
                acc.class = a.class.clone();
            }
            acc.total_bytes = acc
                .total_bytes
                .saturating_add(scale(a.total_bps));
        }

        let flow_acc_cap = max_flows.saturating_mul(6).max(300);
        for f in &snap.flows {
            let key = (
                f.src_ip.clone(),
                f.target.clone(),
                f.app.clone(),
                f.route.clone(),
            );
            if !self.flows.contains_key(&key) && self.flows.len() >= flow_acc_cap {
                insert_dropped_key(&mut self.extra_flows_dropped, hash_key(&key));
                continue;
            }
            let acc = self.flows.entry(key).or_default();
            acc.is_direct |= f.is_direct;
            acc.is_final |= f.is_final;
            acc.dn_bytes = acc
                .dn_bytes
                .saturating_add(scale(f.dn_bps));
            acc.up_bytes = acc
                .up_bytes
                .saturating_add(scale(f.up_bps));
            acc.bytes = acc.bytes.saturating_add(f.bytes);
        }

        if let Some(lat) = latency.as_ref() {
            self.latency.feed(lat);
        }
    }

    fn finalize(&self, max_flows: usize, sealed: bool) -> MinuteSnapshot {
        let bsec = self.bucket_sec.max(1) as u64;
        let elapsed_sec: u64 = if sealed {
            bsec
        } else if self.explicit_elapsed_ms > 0 {
            self.explicit_elapsed_ms.div_ceil(1000).clamp(1, bsec)
        } else {
            let last_ms = self
                .last_tick_ms
                .max(TICK_INTERVAL_SEC * 1000);
            let elapsed_ms = self
                .last_ts
                .saturating_sub(self.ts)
                .saturating_mul(1000)
                .saturating_add(last_ms)
                .max((self.samples as u64).saturating_mul(last_ms));
            elapsed_ms.div_ceil(1000).clamp(1, bsec)
        };
        let div = elapsed_sec as u128;
        let total_clients = self
            .clients
            .len()
            .saturating_add(self.extra_clients_dropped.len())
            .max(self.max_tick_clients);
        let total_apps = self
            .apps
            .len()
            .saturating_add(self.extra_apps_dropped.len())
            .max(self.max_tick_apps);
        let total_flows = self
            .flows
            .len()
            .saturating_add(self.extra_flows_dropped.len())
            .max(self.max_tick_flows);

        let mut clients: Vec<SliceClient> = self
            .clients
            .iter()
            .map(|(ip, acc)| {
                let mut apps: Vec<SliceClientApp> = acc
                    .apps
                    .iter()
                    .map(|(app, a)| {
                        let dn_bps = (a.dn_bytes / div) as u64;
                        let up_bps = (a.up_bytes / div) as u64;
                        let total_bps = if a.dn_bytes == 0 && a.up_bytes == 0 {
                            (a.total_bytes / div) as u64
                        } else {
                            dn_bps.saturating_add(up_bps)
                        };
                        SliceClientApp {
                            app: app.clone(),
                            class: if a.class.is_empty() {
                                "other".to_string()
                            } else {
                                a.class.clone()
                            },
                            dn_bps,
                            up_bps,
                            total_bps,
                            bytes: a.bytes,
                            direct_bps: (a.direct_bytes / div) as u64,
                            proxy_bps: (a.proxy_bytes / div) as u64,
                            is_direct: a.is_direct,
                            is_proxy: a.is_proxy,
                            flows: a.flows,
                        }
                    })
                    .collect();
                apps.sort_by(|a, b| {
                    b.total_bps
                        .cmp(&a.total_bps)
                        .then_with(|| b.bytes.cmp(&a.bytes))
                        .then_with(|| a.app.cmp(&b.app))
                });
                apps.truncate(MINUTE_TOP_CLIENT_APPS);
                let dn_bps = (acc.dn_bytes / div) as u64;
                let up_bps = (acc.up_bytes / div) as u64;
                let total_bps = if acc.dn_bytes == 0 && acc.up_bytes == 0 {
                    (acc.total_bytes / div) as u64
                } else {
                    dn_bps.saturating_add(up_bps)
                };
                SliceClient {
                    ip: ip.clone(),
                    name: acc.name.clone(),
                    total_bps,
                    direct_bps: (acc.direct_bytes / div) as u64,
                    proxy_bps: (acc.proxy_bytes / div) as u64,
                    dn_bps,
                    up_bps,
                    bytes: acc.bytes,
                    apps,
                }
            })
            .collect();
        clients.sort_by(|a, b| {
            b.total_bps
                .cmp(&a.total_bps)
                .then_with(|| b.bytes.cmp(&a.bytes))
                .then_with(|| a.ip.cmp(&b.ip))
        });
        clients.truncate(MINUTE_TOP_CLIENTS);

        let mut apps: Vec<SliceApp> = self
            .apps
            .iter()
            .map(|(app, acc)| SliceApp {
                app: app.clone(),
                class: if acc.class.is_empty() {
                    "other".to_string()
                } else {
                    acc.class.clone()
                },
                total_bps: (acc.total_bytes / div) as u64,
            })
            .collect();
        apps.sort_by(|a, b| {
            b.total_bps
                .cmp(&a.total_bps)
                .then_with(|| a.app.cmp(&b.app))
        });
        apps.truncate(MINUTE_TOP_APPS);

        let flows: Vec<SliceFlow> = self
            .flows
            .iter()
            .map(|((src_ip, target, app, route), acc)| SliceFlow {
                src_ip: src_ip.clone(),
                target: target.clone(),
                app: app.clone(),
                route: route.clone(),
                is_direct: acc.is_direct,
                is_final: acc.is_final,
                dn_bps: (acc.dn_bytes / div) as u64,
                up_bps: (acc.up_bytes / div) as u64,
                bytes: acc.bytes,
            })
            .collect();
        let flows = stratified_truncate_flows(flows, &clients, max_flows, true);

        let total_clients = total_clients.max(clients.len());
        let total_apps = total_apps.max(apps.len());
        let total_flows = total_flows.max(flows.len());
        MinuteSnapshot {
            ts: self.ts,
            bucket_sec: self.bucket_sec.max(1),
            samples: self.samples,
            dn_bps: self.dn_bytes / elapsed_sec,
            up_bps: self.up_bytes / elapsed_sec,
            clients,
            apps,
            flows,
            total_clients,
            total_apps,
            total_flows,
            latency: self.latency.finish(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct MinuteRingDisk {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    frames: Vec<MinuteSnapshot>,
}

/// Bounded rollup time-slice ring stored in RAM with tmpfs-only atomic backup.
#[derive(Debug)]
pub struct MinuteSliceRing {
    frames: VecDeque<MinuteSnapshot>,
    max_frames: usize,
    max_flows: usize,
    bucket_sec: u32,
    current: Option<MinuteAccumulator>,
}

impl Default for MinuteSliceRing {
    fn default() -> Self {
        Self::new(24 * 60, MINUTE_DEFAULT_MAX_FLOWS)
    }
}

impl MinuteSliceRing {
    pub fn new(max_frames: usize, max_flows: usize) -> Self {
        Self::with_bucket(max_frames, max_flows, MINUTE_SEC as u32)
    }

    pub fn with_bucket(max_frames: usize, max_flows: usize, bucket_sec: u32) -> Self {
        let clamped_frames = max_frames.min(MINUTE_MAX_FRAMES_CAP);
        let clamped_flows = max_flows.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS);
        let bsec = normalize_timeslice_bucket_sec(bucket_sec);
        Self {
            frames: VecDeque::with_capacity(clamped_frames.min(256)),
            max_frames: clamped_frames,
            max_flows: clamped_flows,
            bucket_sec: bsec,
            current: None,
        }
    }

    pub fn set_config(&mut self, max_frames: usize, max_flows: usize, bucket_sec: u32) {
        let bsec = normalize_timeslice_bucket_sec(bucket_sec);
        self.max_frames = max_frames.min(MINUTE_MAX_FRAMES_CAP);
        self.max_flows = max_flows.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS);
        if self.max_frames == 0 {
            self.bucket_sec = bsec;
            self.frames.clear();
            self.current = None;
            return;
        }
        if self.bucket_sec != bsec {
            if let Some(cur) = self.current.take() {
                if cur.samples > 0 {
                    let finished = cur.finalize(self.max_flows, true);
                    if self.frames.back().is_some_and(|last| last.ts == finished.ts) {
                        self.frames.pop_back();
                    }
                    self.frames.push_back(finished);
                }
            }
            self.bucket_sec = bsec;
        }
        while self.frames.len() > self.max_frames {
            self.frames.pop_front();
        }
        for frame in &mut self.frames {
            frame.flows = stratified_truncate_flows(
                std::mem::take(&mut frame.flows),
                &frame.clients,
                self.max_flows,
                true,
            );
        }
    }

    pub fn set_limits(&mut self, max_frames: usize, max_flows: usize) {
        let bsec = self.bucket_sec;
        self.set_config(max_frames, max_flows, bsec);
    }

    pub fn max_frames(&self) -> usize {
        self.max_frames
    }

    pub fn max_flows(&self) -> usize {
        self.max_flows
    }

    pub fn bucket_sec(&self) -> u32 {
        self.bucket_sec
    }

    /// Accumulate a 2s `TickSnapshot` into the current rollup bucket (`10s` / `30s` / `60s`).
    /// Returns `true` when the bucket rolled over and finalized a frame into `self.frames`.
    pub fn record_tick(&mut self, snap: &TickSnapshot, latency: Option<SliceLatency>) -> bool {
        if self.max_frames == 0 || snap.is_empty() || snap.ts == 0 {
            return false;
        }
        let bsec = self.bucket_sec.max(1) as u64;
        let bucket_ts = snap.ts - (snap.ts % bsec);
        let mut rolled = false;

        if let Some(cur) = self.current.as_mut() {
            if bucket_ts < cur.ts {
                return false;
            }
            if bucket_ts > cur.ts {
                let finished = cur.finalize(self.max_flows, true);
                if self.frames.back().is_some_and(|last| last.ts == finished.ts) {
                    self.frames.pop_back();
                }
                self.frames.push_back(finished);
                while self.frames.len() > self.max_frames {
                    self.frames.pop_front();
                }
                let mut next = MinuteAccumulator::new(bucket_ts, self.bucket_sec);
                next.feed(snap, latency, self.max_flows);
                self.current = Some(next);
                rolled = true;
            } else {
                cur.feed(snap, latency, self.max_flows);
            }
        } else {
            if self.frames.back().is_some_and(|last| bucket_ts < last.ts) {
                return false;
            }
            let mut next = MinuteAccumulator::new(bucket_ts, self.bucket_sec);
            next.feed(snap, latency, self.max_flows);
            self.current = Some(next);
        }

        rolled
    }

    /// Return a live snapshot of the in-progress current minute, if any samples were recorded.
    pub fn snapshot_current(&self) -> Option<MinuteSnapshot> {
        self.current
            .as_ref()
            .filter(|c| c.samples > 0)
            .map(|c| c.finalize(self.max_flows, false))
    }

    pub fn oldest_ts(&self) -> Option<u64> {
        self.frames
            .front()
            .map(|f| f.ts)
            .or_else(|| self.current.as_ref().map(|c| c.ts))
    }

    pub fn len(&self) -> usize {
        self.frames.len()
    }

    pub fn is_empty(&self) -> bool {
        self.frames.is_empty() && self.current.is_none()
    }

    /// Return a clone of the oldest sealed frames beyond `keep_hot` without mutating the ring.
    /// Call [`evict_oldest`] or [`evict_through_ts`] only after disk flush succeeds so failed
    /// writes (e.g. `<32 MB` free) never lose data. Passing `keep_hot == 0` returns all sealed
    /// frames for graceful shutdown.
    pub fn peek_archivable(&self, keep_hot: usize) -> Vec<MinuteSnapshot> {
        if self.frames.len() <= keep_hot {
            return Vec::new();
        }
        let n = self.frames.len() - keep_hot;
        self.frames.iter().take(n).cloned().collect()
    }

    /// Drop up to `n` oldest sealed frames from hot RAM (only after successful archive flush).
    pub fn evict_oldest(&mut self, n: usize) {
        let drop_n = n.min(self.frames.len());
        for _ in 0..drop_n {
            self.frames.pop_front();
        }
    }

    /// Drop oldest sealed frames whose `ts <= max_ts` (race-safe after unlocked archive flush).
    pub fn evict_through_ts(&mut self, max_ts: u64) {
        let n = self.frames.iter().take_while(|f| f.ts <= max_ts).count();
        self.evict_oldest(n);
    }

    /// Estimate current in-memory footprint in KiB for `storagestatus`.
    pub fn est_ram_kb(&self) -> u64 {
        let frame_bytes = |f: &MinuteSnapshot| -> usize {
            std::mem::size_of::<MinuteSnapshot>()
                + f.clients.len() * (std::mem::size_of::<SliceClient>() + 40)
                + f.clients
                    .iter()
                    .map(|c| c.apps.len() * (std::mem::size_of::<SliceClientApp>() + 24))
                    .sum::<usize>()
                + f.apps.len() * (std::mem::size_of::<SliceApp>() + 24)
                + f.flows.len() * (std::mem::size_of::<SliceFlow>() + 64)
        };
        let mut total: usize = self.frames.iter().map(frame_bytes).sum();
        if let Some(cur) = self.snapshot_current() {
            total = total.saturating_add(frame_bytes(&cur));
        }
        (total as u64).saturating_add(1023) / 1024
    }

    /// Atomically persist the 1-minute ring to tmpfs ONLY (never flash).
    pub fn save_tmpfs(&self, path: &Path) {
        if self.max_frames == 0 {
            if let Err(e) = fs::remove_file(path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(
                        path = %path.display(),
                        error = %e,
                        "timeslice_1m: failed to remove disabled tmpfs file"
                    );
                }
            }
            return;
        }
        let mut out_frames: Vec<MinuteSnapshot> =
            Vec::with_capacity(self.frames.len().saturating_add(1));
        out_frames.extend(self.frames.iter().cloned());
        if let Some(cur) = self.snapshot_current() {
            if out_frames.last().is_some_and(|f| f.ts == cur.ts) {
                out_frames.pop();
            }
            out_frames.push(cur);
        }
        if out_frames.len() > self.max_frames {
            let drop_n = out_frames.len() - self.max_frames;
            out_frames.drain(0..drop_n);
        }
        let disk = MinuteRingDisk {
            version: 1,
            frames: out_frames,
        };
        if let Err(e) = write_stream_atomic(path, 0o644, |bw| {
            serde_json::to_writer(bw, &disk)
                .map_err(|err| format!("timeslice_1m serialize failed: {err}"))
        }) {
            tracing::warn!(
                path = %path.display(),
                error = %e,
                "timeslice_1m: tmpfs save failed"
            );
        }
    }

    /// Hydrate the rollup ring from a tmpfs JSON file (60s default bucket), enforcing bounds safely.
    pub fn load_tmpfs(path: &Path, max_frames: usize, max_flows: usize) -> Self {
        Self::load_tmpfs_with_bucket(path, max_frames, max_flows, MINUTE_SEC as u32)
    }

    /// Hydrate the rollup ring from a tmpfs JSON file with an explicit active bucket granularity.
    pub fn load_tmpfs_with_bucket(
        path: &Path,
        max_frames: usize,
        max_flows: usize,
        bucket_sec: u32,
    ) -> Self {
        let mut ring = Self::with_bucket(max_frames, max_flows, bucket_sec);
        if ring.max_frames == 0 {
            return ring;
        }
        let Ok(file) = File::open(path) else {
            return ring;
        };
        let reader = BufReader::new(file.take(MAX_MINUTE_TMPFS_LOAD_BYTES));
        let Ok(mut disk) = serde_json::from_reader::<_, MinuteRingDisk>(reader) else {
            return ring;
        };
        disk.frames.sort_by_key(|f| f.ts);
        for mut f in disk.frames {
            if f.ts == 0 {
                continue;
            }
            let fbsec = normalize_timeslice_bucket_sec(frame_bucket_sec(f.bucket_sec));
            f.bucket_sec = fbsec;
            f.ts -= f.ts % (fbsec as u64);
            f.total_clients = f.total_clients.max(f.clients.len());
            f.total_apps = f.total_apps.max(f.apps.len());
            f.total_flows = f.total_flows.max(f.flows.len());
            f.clients.truncate(MINUTE_TOP_CLIENTS);
            for c in &mut f.clients {
                c.apps.truncate(MINUTE_TOP_CLIENT_APPS);
            }
            f.apps.truncate(MINUTE_TOP_APPS);
            f.flows = stratified_truncate_flows(f.flows, &f.clients, ring.max_flows, true);
            if ring.frames.back().is_some_and(|last| last.ts == f.ts) {
                ring.frames.pop_back();
            }
            ring.frames.push_back(f);
            while ring.frames.len() > ring.max_frames {
                ring.frames.pop_front();
            }
        }
        ring
    }

    /// Return all rollup frames overlapping the half-open window
    /// `[requested_ts - w, requested_ts + w)` (where `w = window_sec.max(1)`),
    /// including the live in-progress bucket.
    pub fn query_window_frames(&self, requested_ts: u64, window_sec: u64) -> Vec<MinuteSnapshot> {
        if self.max_frames == 0 {
            return Vec::new();
        }
        let w = window_sec.max(1);
        let start = requested_ts.saturating_sub(w);
        let end = requested_ts.saturating_add(w);
        let cur_snap = self.snapshot_current();

        let mut matched: Vec<MinuteSnapshot> = Vec::new();
        for f in &self.frames {
            let bsec = frame_bucket_sec(f.bucket_sec);
            if frame_overlaps_window(f.ts, bsec, start, end) {
                matched.push(f.clone());
            }
        }
        if let Some(cur) = cur_snap.as_ref() {
            let bsec = frame_bucket_sec(cur.bucket_sec);
            if frame_overlaps_window(cur.ts, bsec, start, end) {
                if matched.last().is_some_and(|f| f.ts == cur.ts) {
                    matched.pop();
                }
                matched.push(cur.clone());
            }
        }

        // If window_sec < frame bucket and nothing matched due to boundary math, check containing bucket.
        if matched.is_empty() {
            if let Some(cur) = cur_snap.filter(|c| {
                let bsec = frame_bucket_sec(c.bucket_sec) as u64;
                window_sec < bsec && requested_ts >= c.ts && requested_ts < c.ts.saturating_add(bsec)
            }) {
                matched.push(cur);
            } else if let Some(f) = self.frames.iter().rev().find(|f| {
                let bsec = frame_bucket_sec(f.bucket_sec) as u64;
                window_sec < bsec && requested_ts >= f.ts && requested_ts < f.ts.saturating_add(bsec)
            }) {
                matched.push(f.clone());
            }
        }

        matched
    }

    /// Query all 1-minute frames overlapping the half-open window
    /// `[requested_ts - w, requested_ts + w)` (including the live in-progress minute),
    /// merging multiple frames cleanly when needed.
    pub fn query_window(&self, requested_ts: u64, window_sec: u64) -> Option<MinuteSnapshot> {
        let matched = self.query_window_frames(requested_ts, window_sec);
        if matched.is_empty() {
            None
        } else if matched.len() == 1 {
            matched.into_iter().next()
        } else {
            Some(merge_minute_snapshots(&matched, requested_ts, self.max_flows))
        }
    }
}

fn parse_archive_filename_day_ts(name: &str) -> Option<u64> {
    let stem = name.strip_suffix(".jsonl.gz")?;
    let b = stem.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    if !b
        .iter()
        .enumerate()
        .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return None;
    }
    let ts = parse_day_ts(stem)?;
    if ts < 0 || format_local_day(ts) != stem {
        return None;
    }
    Some(ts as u64)
}

/// Append sealed 1-minute frames grouped by local `YYYY-MM-DD` as RFC 1952 multi-member gzip
/// chunks to `<archive_dir>/<YYYY-MM-DD>.jsonl.gz`.
/// Enforces a free-space floor (`min_free_bytes`) before writing so `/overlay` is never filled.
pub fn flush_archive_frames(
    archive_dir: &Path,
    frames: &[MinuteSnapshot],
    min_free_bytes: u64,
) -> io::Result<usize> {
    if frames.is_empty() {
        return Ok(0);
    }
    fs::create_dir_all(archive_dir)?;
    if let Some(avail_bytes) = (min_free_bytes > 0)
        .then(|| archive_dir.to_str())
        .flatten()
        .and_then(statvfs_storage)
        .map(|info| info.avail_kb.saturating_mul(1024))
    {
        if avail_bytes < min_free_bytes {
            return Err(io::Error::other("low_disk_space"));
        }
    }

    let mut by_day: BTreeMap<String, Vec<&MinuteSnapshot>> = BTreeMap::new();
    for f in frames {
        if f.ts == 0 {
            continue;
        }
        let day = format_local_day(f.ts as i64);
        by_day.entry(day).or_default().push(f);
    }

    let mut flushed = 0usize;
    for (day, day_frames) in by_day {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        for f in &day_frames {
            serde_json::to_writer(&mut encoder, f)
                .map_err(|e| io::Error::other(format!("timeslice archive serialize: {e}")))?;
            encoder.write_all(b"\n")?;
        }
        let gz_bytes = encoder.finish()?;
        let path = archive_dir.join(format!("{day}.jsonl.gz"));
        let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
        file.write_all(&gz_bytes)?;
        file.flush()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o644));
        }
        flushed = flushed.saturating_add(day_frames.len());
    }
    Ok(flushed)
}

/// Remove `YYYY-MM-DD.jsonl.gz` files older than `keep_days` relative to `now_ts`.
/// Does nothing when `keep_days == 0`. Returns number of files removed.
pub fn prune_archive_dir(archive_dir: &Path, keep_days: u64, now_ts: u64) -> usize {
    prune_archive_dir_with_budget(archive_dir, keep_days, 0, now_ts)
}

/// Remove `YYYY-MM-DD.jsonl.gz` files older than `retain_days` relative to `now_ts`,
/// then enforce a hard `max_bytes` total-size cap (when `max_bytes > 0`) by evicting
/// the oldest remaining daily archives first while always preserving at least the newest file.
/// Returns total number of files removed.
pub fn prune_archive_dir_with_budget(
    archive_dir: &Path,
    retain_days: u64,
    max_bytes: u64,
    now_ts: u64,
) -> usize {
    if retain_days == 0 && max_bytes == 0 {
        return 0;
    }
    let Ok(entries) = fs::read_dir(archive_dir) else {
        return 0;
    };
    let cutoff_u64 = if retain_days > 0 {
        local_day_start_ts(now_ts.saturating_sub(retain_days.saturating_mul(86400)) as i64).max(0)
            as u64
    } else {
        0
    };
    let mut removed = 0usize;
    let mut remaining: Vec<(u64, PathBuf, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(day_ts) = parse_archive_filename_day_ts(name) else {
            continue;
        };
        if retain_days > 0 && day_ts < cutoff_u64 {
            if fs::remove_file(&path).is_ok() {
                removed = removed.saturating_add(1);
            }
            continue;
        }
        let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
        remaining.push((day_ts, path, sz));
    }

    if max_bytes > 0 && remaining.len() > 1 {
        let mut total_bytes: u64 = remaining
            .iter()
            .fold(0u64, |acc, (_, _, sz)| acc.saturating_add(*sz));
        if total_bytes > max_bytes {
            // Sort oldest-first; keep at least the newest (last) active daily file.
            remaining.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            let evictable = remaining.len() - 1;
            for (_, path, sz) in remaining.into_iter().take(evictable) {
                if total_bytes <= max_bytes {
                    break;
                }
                if fs::remove_file(&path).is_ok() {
                    removed = removed.saturating_add(1);
                    total_bytes = total_bytes.saturating_sub(sz);
                }
            }
        }
    }
    removed
}

/// Delete all `YYYY-MM-DD.jsonl.gz` files in `archive_dir`, returning total bytes freed.
pub fn clear_archive_dir(archive_dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(archive_dir) else {
        return 0;
    };
    let mut freed = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if parse_archive_filename_day_ts(name).is_none() {
            continue;
        }
        let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if fs::remove_file(&path).is_ok() {
            freed = freed.saturating_add(sz);
        }
    }
    freed
}

/// Fast O(files) scan of `YYYY-MM-DD.jsonl.gz` files in `archive_dir` (zero decompression).
/// Returns `(file_count, total_bytes, oldest_day_start_ts)`.
pub fn archive_stats(archive_dir: &Path) -> (usize, u64, Option<u64>) {
    let Ok(entries) = fs::read_dir(archive_dir) else {
        return (0, 0, None);
    };
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut oldest: Option<u64> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(day_ts) = parse_archive_filename_day_ts(name) else {
            continue;
        };
        files = files.saturating_add(1);
        bytes = bytes.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
        oldest = Some(oldest.map_or(day_ts, |o| o.min(day_ts)));
    }
    (files, bytes, oldest)
}

/// Read cold gzip daily archives overlapping the half-open window
/// `[requested_ts - w, requested_ts + w)` (where `w = window_sec.max(1)`).
/// Enforces [`MAX_ARCHIVE_DECOMPRESSED_BYTES`] per file and filters by `"ts"`
/// before deserializing full [`MinuteSnapshot`] frames.
pub fn query_archive_frames(
    archive_dir: &Path,
    requested_ts: u64,
    window_sec: u64,
) -> Vec<MinuteSnapshot> {
    let w = window_sec.max(1);
    let start = requested_ts.saturating_sub(w);
    let end = requested_ts.saturating_add(w);

    // Candidate local dates covering [start - 60, end] (normally 1 file, 2 across midnight).
    let scan_start = start.saturating_sub(MINUTE_SEC);
    let d_start = format_local_day(scan_start as i64);
    let d_end = format_local_day(end as i64);
    let mut days = vec![d_start.clone()];
    if d_end != d_start {
        let mut cur = scan_start.saturating_add(86400);
        while cur < end {
            let d = format_local_day(cur as i64);
            if !days.contains(&d) {
                days.push(d);
            }
            cur = cur.saturating_add(86400);
        }
        if !days.contains(&d_end) {
            days.push(d_end);
        }
    }

    let mut matched_map: BTreeMap<u64, MinuteSnapshot> = BTreeMap::new();
    let mut exact_fallback: Option<MinuteSnapshot> = None;
    let mut buf: Vec<u8> = Vec::with_capacity(4096);

    for day in days {
        let path = archive_dir.join(format!("{day}.jsonl.gz"));
        let Ok(file) = File::open(&path) else {
            continue;
        };
        let mut reader = BufReader::new(MultiGzDecoder::new(file).take(MAX_ARCHIVE_DECOMPRESSED_BYTES));
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            if buf.len() > MAX_ARCHIVE_LINE_BYTES {
                continue;
            }
            let trimmed = buf.trim_ascii();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(probe) = serde_json::from_slice::<TsProbe>(trimmed) else {
                continue;
            };
            if probe.ts == 0 {
                continue;
            }
            let bsec = normalize_timeslice_bucket_sec(frame_bucket_sec(probe.bucket_sec));
            let bsec_u64 = bsec as u64;
            let ts_aligned = probe.ts - (probe.ts % bsec_u64);
            let overlaps = frame_overlaps_window(ts_aligned, bsec, start, end);
            let target_bucket = requested_ts - (requested_ts % bsec_u64);
            let is_fallback = window_sec < bsec_u64 && ts_aligned == target_bucket;
            if !overlaps && !is_fallback {
                continue;
            }
            let Ok(mut f) = serde_json::from_slice::<MinuteSnapshot>(trimmed) else {
                continue;
            };
            if f.ts == 0 {
                continue;
            }
            f.bucket_sec = bsec;
            f.ts = ts_aligned;
            if overlaps {
                matched_map.insert(f.ts, f);
            } else if is_fallback {
                exact_fallback = Some(f);
            }
        }
    }

    let mut matched: Vec<MinuteSnapshot> = matched_map.into_values().collect();
    if matched.is_empty() {
        matched.extend(exact_fallback);
    }
    matched
}

/// Union hot RAM frames and cold archive frames into a single merged [`MinuteSnapshot`].
/// Cold frames are inserted first and hot frames override any matching `ts`.
pub fn merge_hot_and_cold_frames(
    hot: Vec<MinuteSnapshot>,
    cold: Vec<MinuteSnapshot>,
    max_flows: usize,
) -> Option<MinuteSnapshot> {
    let max_flows = max_flows.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS);
    let mut merged: BTreeMap<u64, MinuteSnapshot> = BTreeMap::new();
    for mut f in cold {
        if f.ts == 0 {
            continue;
        }
        let fbsec = normalize_timeslice_bucket_sec(frame_bucket_sec(f.bucket_sec));
        f.bucket_sec = fbsec;
        f.ts -= f.ts % (fbsec as u64);
        merged.insert(f.ts, f);
    }
    for mut f in hot {
        if f.ts == 0 {
            continue;
        }
        let fbsec = normalize_timeslice_bucket_sec(frame_bucket_sec(f.bucket_sec));
        f.bucket_sec = fbsec;
        f.ts -= f.ts % (fbsec as u64);
        merged.insert(f.ts, f);
    }
    let frames: Vec<MinuteSnapshot> = merged.into_values().collect();
    if frames.is_empty() {
        None
    } else if frames.len() == 1 {
        let mut f = frames.into_iter().next()?;
        f.total_clients = f.total_clients.max(f.clients.len());
        f.total_apps = f.total_apps.max(f.apps.len());
        f.total_flows = f.total_flows.max(f.flows.len());
        f.flows = stratified_truncate_flows(f.flows, &f.clients, max_flows, true);
        Some(f)
    } else {
        let first_ts = frames[0].ts;
        let last_ts = frames[frames.len() - 1].ts;
        let mid_ts = first_ts.saturating_add(last_ts.saturating_sub(first_ts) / 2);
        Some(merge_minute_snapshots(&frames, mid_ts, max_flows))
    }
}

/// Query cold gzip daily archives overlapping `[requested_ts - w, requested_ts + w)`.
/// Reads only the 1–2 daily `.jsonl.gz` files intersecting the window using [`MultiGzDecoder`],
/// matching [`MinuteSliceRing::query_window`] overlap semantics and merging multiple frames identically.
pub fn query_archive_window(
    archive_dir: &Path,
    requested_ts: u64,
    window_sec: u64,
    max_flows: usize,
) -> Option<MinuteSnapshot> {
    let max_flows = max_flows.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS);
    let matched = query_archive_frames(archive_dir, requested_ts, window_sec);
    if matched.is_empty() {
        None
    } else if matched.len() == 1 {
        let mut f = matched.into_iter().next()?;
        f.total_clients = f.total_clients.max(f.clients.len());
        f.total_apps = f.total_apps.max(f.apps.len());
        f.total_flows = f.total_flows.max(f.flows.len());
        f.flows = stratified_truncate_flows(f.flows, &f.clients, max_flows, true);
        Some(f)
    } else {
        Some(merge_minute_snapshots(&matched, requested_ts, max_flows))
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn merge_minute_snapshots(
    frames: &[MinuteSnapshot],
    requested_ts: u64,
    max_flows: usize,
) -> MinuteSnapshot {
    let first_bsec = frame_bucket_sec(frames[0].bucket_sec);
    let mut best_ts = frames[0].ts;
    let mut best_bucket_sec = first_bsec;
    let mut best_dist = best_ts
        .saturating_add((first_bsec as u64) / 2)
        .abs_diff(requested_ts);
    let mut total_samples = 0u32;
    let mut total_bsec = 0u128;
    let mut dn_wsum = 0u128;
    let mut up_wsum = 0u128;
    let mut max_total_clients = 0usize;
    let mut max_total_apps = 0usize;
    let mut max_total_flows = 0usize;
    let mut lat_acc = LatencyAcc::default();

    let mut client_map: HashMap<String, MinClientAcc> = HashMap::new();
    let mut app_map: HashMap<String, MinAppAcc> = HashMap::new();
    let mut flow_map: HashMap<FlowKey, MinFlowAcc> = HashMap::new();

    for f in frames {
        let bsec = frame_bucket_sec(f.bucket_sec);
        let w = bsec as u128;
        let dist = f
            .ts
            .saturating_add((bsec as u64) / 2)
            .abs_diff(requested_ts);
        if dist < best_dist {
            best_dist = dist;
            best_ts = f.ts;
            best_bucket_sec = bsec;
        }
        total_samples = total_samples.saturating_add(f.samples);
        total_bsec = total_bsec.saturating_add(w);
        dn_wsum = dn_wsum.saturating_add((f.dn_bps as u128).saturating_mul(w));
        up_wsum = up_wsum.saturating_add((f.up_bps as u128).saturating_mul(w));
        max_total_clients = max_total_clients.max(f.total_clients.max(f.clients.len()));
        max_total_apps = max_total_apps.max(f.total_apps.max(f.apps.len()));
        max_total_flows = max_total_flows.max(f.total_flows.max(f.flows.len()));

        if let Some(lat) = f.latency.as_ref() {
            lat_acc.feed(lat);
        }

        for c in &f.clients {
            let acc = client_map.entry(c.ip.clone()).or_default();
            if acc.name.trim().is_empty() && !c.name.trim().is_empty() {
                acc.name = c.name.clone();
            }
            acc.total_bytes = acc
                .total_bytes
                .saturating_add((c.total_bps as u128).saturating_mul(w));
            acc.direct_bytes = acc
                .direct_bytes
                .saturating_add((c.direct_bps as u128).saturating_mul(w));
            acc.proxy_bytes = acc
                .proxy_bytes
                .saturating_add((c.proxy_bps as u128).saturating_mul(w));
            acc.dn_bytes = acc
                .dn_bytes
                .saturating_add((c.dn_bps as u128).saturating_mul(w));
            acc.up_bytes = acc
                .up_bytes
                .saturating_add((c.up_bps as u128).saturating_mul(w));
            acc.bytes = acc.bytes.saturating_add(c.bytes);
            for a in &c.apps {
                let aacc = acc.apps.entry(a.app.clone()).or_default();
                if aacc.class.is_empty() || (aacc.class == "other" && !a.class.is_empty()) {
                    aacc.class = a.class.clone();
                }
                aacc.dn_bytes = aacc
                    .dn_bytes
                    .saturating_add((a.dn_bps as u128).saturating_mul(w));
                aacc.up_bytes = aacc
                    .up_bytes
                    .saturating_add((a.up_bps as u128).saturating_mul(w));
                aacc.total_bytes = aacc
                    .total_bytes
                    .saturating_add((a.total_bps as u128).saturating_mul(w));
                aacc.direct_bytes = aacc
                    .direct_bytes
                    .saturating_add((a.direct_bps as u128).saturating_mul(w));
                aacc.proxy_bytes = aacc
                    .proxy_bytes
                    .saturating_add((a.proxy_bps as u128).saturating_mul(w));
                aacc.bytes = aacc.bytes.saturating_add(a.bytes);
                aacc.is_direct |= a.is_direct;
                aacc.is_proxy |= a.is_proxy;
                aacc.flows = aacc.flows.max(a.flows);
            }
        }

        for a in &f.apps {
            let acc = app_map.entry(a.app.clone()).or_default();
            if acc.class.is_empty() || (acc.class == "other" && !a.class.is_empty()) {
                acc.class = a.class.clone();
            }
            acc.total_bytes = acc
                .total_bytes
                .saturating_add((a.total_bps as u128).saturating_mul(w));
        }

        for fl in &f.flows {
            let key = (
                fl.src_ip.clone(),
                fl.target.clone(),
                fl.app.clone(),
                fl.route.clone(),
            );
            let acc = flow_map.entry(key).or_default();
            acc.is_direct |= fl.is_direct;
            acc.is_final |= fl.is_final;
            acc.dn_bytes = acc
                .dn_bytes
                .saturating_add((fl.dn_bps as u128).saturating_mul(w));
            acc.up_bytes = acc
                .up_bytes
                .saturating_add((fl.up_bps as u128).saturating_mul(w));
            acc.bytes = acc.bytes.saturating_add(fl.bytes);
        }
    }

    let div = total_bsec.max(1);
    let total_clients = client_map.len().max(max_total_clients);
    let total_apps = app_map.len().max(max_total_apps);
    let total_flows = flow_map.len().max(max_total_flows);

    let mut clients: Vec<SliceClient> = client_map
        .into_iter()
        .map(|(ip, acc)| {
            let mut apps: Vec<SliceClientApp> = acc
                .apps
                .into_iter()
                .map(|(app, a)| {
                    let dn_bps = (a.dn_bytes / div) as u64;
                    let up_bps = (a.up_bytes / div) as u64;
                    let total_bps = if a.dn_bytes == 0 && a.up_bytes == 0 {
                        (a.total_bytes / div) as u64
                    } else {
                        dn_bps.saturating_add(up_bps)
                    };
                    SliceClientApp {
                        app,
                        class: if a.class.is_empty() {
                            "other".to_string()
                        } else {
                            a.class
                        },
                        dn_bps,
                        up_bps,
                        total_bps,
                        bytes: a.bytes,
                        direct_bps: (a.direct_bytes / div) as u64,
                        proxy_bps: (a.proxy_bytes / div) as u64,
                        is_direct: a.is_direct,
                        is_proxy: a.is_proxy,
                        flows: a.flows,
                    }
                })
                .collect();
            apps.sort_by(|a, b| {
                b.total_bps
                    .cmp(&a.total_bps)
                    .then_with(|| b.bytes.cmp(&a.bytes))
                    .then_with(|| a.app.cmp(&b.app))
            });
            apps.truncate(MINUTE_TOP_CLIENT_APPS);
            let dn_bps = (acc.dn_bytes / div) as u64;
            let up_bps = (acc.up_bytes / div) as u64;
            let total_bps = if acc.dn_bytes == 0 && acc.up_bytes == 0 {
                (acc.total_bytes / div) as u64
            } else {
                dn_bps.saturating_add(up_bps)
            };
            SliceClient {
                ip,
                name: acc.name,
                total_bps,
                direct_bps: (acc.direct_bytes / div) as u64,
                proxy_bps: (acc.proxy_bytes / div) as u64,
                dn_bps,
                up_bps,
                bytes: acc.bytes,
                apps,
            }
        })
        .collect();
    clients.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| b.bytes.cmp(&a.bytes))
            .then_with(|| a.ip.cmp(&b.ip))
    });
    clients.truncate(MINUTE_TOP_CLIENTS);

    let mut apps: Vec<SliceApp> = app_map
        .into_iter()
        .map(|(app, acc)| SliceApp {
            app,
            class: if acc.class.is_empty() {
                "other".to_string()
            } else {
                acc.class
            },
            total_bps: (acc.total_bytes / div) as u64,
        })
        .collect();
    apps.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.app.cmp(&b.app))
    });
    apps.truncate(MINUTE_TOP_APPS);

    let flows: Vec<SliceFlow> = flow_map
        .into_iter()
        .map(|((src_ip, target, app, route), acc)| SliceFlow {
            src_ip,
            target,
            app,
            route,
            is_direct: acc.is_direct,
            is_final: acc.is_final,
            dn_bps: (acc.dn_bytes / div) as u64,
            up_bps: (acc.up_bytes / div) as u64,
            bytes: acc.bytes,
        })
        .collect();
    let flows = stratified_truncate_flows(flows, &clients, max_flows, true);

    MinuteSnapshot {
        ts: best_ts,
        bucket_sec: best_bucket_sec,
        samples: total_samples,
        dn_bps: (dn_wsum / div) as u64,
        up_bps: (up_wsum / div) as u64,
        clients,
        apps,
        flows,
        total_clients,
        total_apps,
        total_flows,
        latency: lat_acc.finish(),
    }
}

fn flow_sort_total(f: &SliceFlow) -> u64 {
    f.dn_bps.saturating_add(f.up_bps)
}

/// Sort flows and truncate to `cap` using stratified per-`(client, app)` guarantee + global fill.
///
/// Pass 1 guarantees each visible `(client.ip, client_app.app)` keeps its top-ranked representative
/// flow whenever `visible.len() <= cap` so expanding any app in the UI never shows empty sub-flows.
/// Pass 2 fills remaining slots in global sorted order, preserving strict sort order in output.
fn stratified_truncate_flows(
    mut flows: Vec<SliceFlow>,
    clients: &[SliceClient],
    cap: usize,
    rate_first: bool,
) -> Vec<SliceFlow> {
    if cap == 0 {
        return Vec::new();
    }
    if rate_first {
        flows.sort_by(|a, b| {
            flow_sort_total(b)
                .cmp(&flow_sort_total(a))
                .then_with(|| b.bytes.cmp(&a.bytes))
                .then_with(|| a.src_ip.cmp(&b.src_ip))
                .then_with(|| a.target.cmp(&b.target))
        });
    } else {
        flows.sort_by(|a, b| {
            b.bytes
                .cmp(&a.bytes)
                .then_with(|| flow_sort_total(b).cmp(&flow_sort_total(a)))
                .then_with(|| a.src_ip.cmp(&b.src_ip))
                .then_with(|| a.target.cmp(&b.target))
        });
    }
    if flows.len() <= cap {
        return flows;
    }

    let mut visible: HashSet<(&str, &str)> = HashSet::new();
    for c in clients {
        for a in &c.apps {
            visible.insert((c.ip.as_str(), a.app.trim()));
        }
    }

    let mut picked = vec![false; flows.len()];
    let mut picked_count = 0usize;

    // Pass 1 (Guarantee): reserve 1 representative flow per visible (client, app).
    if !visible.is_empty() {
        let mut guaranteed_pairs: HashSet<(&str, &str)> =
            HashSet::with_capacity(visible.len().min(cap));
        for (idx, f) in flows.iter().enumerate() {
            if picked_count >= cap {
                break;
            }
            let key = (f.src_ip.as_str(), f.app.trim());
            if visible.contains(&key) && guaranteed_pairs.insert(key) {
                picked[idx] = true;
                picked_count += 1;
            }
        }
    }

    // Pass 2 (Global fill): fill remaining slots in sorted rank order.
    for is_picked in &mut picked {
        if picked_count >= cap {
            break;
        }
        if !*is_picked {
            *is_picked = true;
            picked_count += 1;
        }
    }

    flows
        .into_iter()
        .zip(picked)
        .filter_map(|(f, keep)| keep.then_some(f))
        .collect()
}

/// Sort/truncate Top-N lists and record one contiguous tick into the bounded 2s ring
/// using explicit per-ring frame cap (`max_frames`) and per-frame flow cap (clamped `10..=500`).
/// Preserves exact pre-truncation `total_*` counts before truncating.
/// Empty frames are skipped; duplicate / <2s ticks coalesce by replacing the last frame.
pub fn record_tick_snapshot_with_limits(
    ring: &mut VecDeque<TickSnapshot>,
    snap: TickSnapshot,
    max_frames: usize,
    max_flows: usize,
) {
    record_tick_snapshot_with_limits_and_window(ring, snap, max_frames, max_flows, 0);
}

/// Merge two ticks that landed in the same wall-clock second (`prev.ts == cur.ts`)
/// without losing delta bytes or per-client/app/flow visibility.
fn merge_same_second_snapshot(prev: TickSnapshot, cur: TickSnapshot) -> TickSnapshot {
    let prev_dt = if prev.dt_ms > 0 {
        prev.dt_ms
    } else {
        TICK_INTERVAL_SEC.saturating_mul(1000)
    };
    let cur_dt = if cur.dt_ms > 0 {
        cur.dt_ms
    } else {
        TICK_INTERVAL_SEC.saturating_mul(1000)
    };
    let combined_dt = prev_dt.saturating_add(cur_dt).max(1);
    let prev_dn = if prev.dt_ms > 0 || prev.dn_bytes > 0 {
        prev.dn_bytes
    } else {
        prev.dn_bps.saturating_mul(TICK_INTERVAL_SEC)
    };
    let prev_up = if prev.dt_ms > 0 || prev.up_bytes > 0 {
        prev.up_bytes
    } else {
        prev.up_bps.saturating_mul(TICK_INTERVAL_SEC)
    };
    let cur_dn = if cur.dt_ms > 0 || cur.dn_bytes > 0 {
        cur.dn_bytes
    } else {
        cur.dn_bps.saturating_mul(TICK_INTERVAL_SEC)
    };
    let cur_up = if cur.dt_ms > 0 || cur.up_bytes > 0 {
        cur.up_bytes
    } else {
        cur.up_bps.saturating_mul(TICK_INTERVAL_SEC)
    };
    let dn_bytes = prev_dn.saturating_add(cur_dn);
    let up_bytes = prev_up.saturating_add(cur_up);
    let bytes_to_bps = |bytes: u64| -> u64 {
        ((bytes as u128).saturating_mul(1000) / (combined_dt as u128)).min(u64::MAX as u128) as u64
    };
    let weighted_to_bps = |weighted: u128| -> u64 {
        (weighted / (combined_dt as u128)).min(u64::MAX as u128) as u64
    };

    #[derive(Default)]
    struct MergedClientApp {
        class: String,
        dn_w: u128,
        up_w: u128,
        total_w: u128,
        direct_w: u128,
        proxy_w: u128,
        bytes: u64,
        is_direct: bool,
        is_proxy: bool,
        flows: u32,
    }
    #[derive(Default)]
    struct MergedClient {
        name: String,
        total_w: u128,
        direct_w: u128,
        proxy_w: u128,
        dn_w: u128,
        up_w: u128,
        bytes: u64,
        apps: HashMap<String, MergedClientApp>,
    }
    let mut clients_map: HashMap<String, MergedClient> =
        HashMap::with_capacity(prev.clients.len() + cur.clients.len());
    for (clients, dt) in [(prev.clients, prev_dt as u128), (cur.clients, cur_dt as u128)] {
        for c in clients {
            let entry = clients_map.entry(c.ip).or_default();
            if entry.name.trim().is_empty() && !c.name.trim().is_empty() {
                entry.name = c.name;
            }
            entry.total_w = entry
                .total_w
                .saturating_add((c.total_bps as u128).saturating_mul(dt));
            entry.direct_w = entry
                .direct_w
                .saturating_add((c.direct_bps as u128).saturating_mul(dt));
            entry.proxy_w = entry
                .proxy_w
                .saturating_add((c.proxy_bps as u128).saturating_mul(dt));
            entry.dn_w = entry
                .dn_w
                .saturating_add((c.dn_bps as u128).saturating_mul(dt));
            entry.up_w = entry
                .up_w
                .saturating_add((c.up_bps as u128).saturating_mul(dt));
            entry.bytes = entry.bytes.saturating_add(c.bytes);
            for a in c.apps {
                let aentry = entry.apps.entry(a.app).or_default();
                if aentry.class.is_empty() || (aentry.class == "other" && !a.class.is_empty()) {
                    aentry.class = a.class;
                }
                aentry.dn_w = aentry
                    .dn_w
                    .saturating_add((a.dn_bps as u128).saturating_mul(dt));
                aentry.up_w = aentry
                    .up_w
                    .saturating_add((a.up_bps as u128).saturating_mul(dt));
                aentry.total_w = aentry
                    .total_w
                    .saturating_add((a.total_bps as u128).saturating_mul(dt));
                aentry.direct_w = aentry
                    .direct_w
                    .saturating_add((a.direct_bps as u128).saturating_mul(dt));
                aentry.proxy_w = aentry
                    .proxy_w
                    .saturating_add((a.proxy_bps as u128).saturating_mul(dt));
                aentry.bytes = aentry.bytes.saturating_add(a.bytes);
                aentry.is_direct |= a.is_direct;
                aentry.is_proxy |= a.is_proxy;
                aentry.flows = aentry.flows.max(a.flows);
            }
        }
    }
    let clients: Vec<SliceClient> = clients_map
        .into_iter()
        .map(|(ip, c)| SliceClient {
            ip,
            name: c.name,
            total_bps: weighted_to_bps(c.total_w),
            direct_bps: weighted_to_bps(c.direct_w),
            proxy_bps: weighted_to_bps(c.proxy_w),
            dn_bps: weighted_to_bps(c.dn_w),
            up_bps: weighted_to_bps(c.up_w),
            bytes: c.bytes,
            apps: c
                .apps
                .into_iter()
                .map(|(app, a)| SliceClientApp {
                    app,
                    class: a.class,
                    dn_bps: weighted_to_bps(a.dn_w),
                    up_bps: weighted_to_bps(a.up_w),
                    total_bps: weighted_to_bps(a.total_w),
                    bytes: a.bytes,
                    direct_bps: weighted_to_bps(a.direct_w),
                    proxy_bps: weighted_to_bps(a.proxy_w),
                    is_direct: a.is_direct,
                    is_proxy: a.is_proxy,
                    flows: a.flows,
                })
                .collect(),
        })
        .collect();

    let mut apps_map: HashMap<String, (String, u128)> =
        HashMap::with_capacity(prev.apps.len() + cur.apps.len());
    for (apps, dt) in [(prev.apps, prev_dt as u128), (cur.apps, cur_dt as u128)] {
        for a in apps {
            let entry = apps_map
                .entry(a.app)
                .or_insert_with(|| (String::new(), 0u128));
            if entry.0.is_empty() || (entry.0 == "other" && !a.class.is_empty()) {
                entry.0 = a.class;
            }
            entry.1 = entry
                .1
                .saturating_add((a.total_bps as u128).saturating_mul(dt));
        }
    }
    let apps: Vec<SliceApp> = apps_map
        .into_iter()
        .map(|(app, (class, total_w))| SliceApp {
            app,
            class,
            total_bps: weighted_to_bps(total_w),
        })
        .collect();

    #[derive(Default)]
    struct MergedFlow {
        is_final: bool,
        dn_w: u128,
        up_w: u128,
        bytes: u64,
    }
    let mut flows_map: HashMap<(String, String, String, String, bool), MergedFlow> =
        HashMap::with_capacity(prev.flows.len() + cur.flows.len());
    for (flows, dt) in [(prev.flows, prev_dt as u128), (cur.flows, cur_dt as u128)] {
        for f in flows {
            let entry = flows_map
                .entry((f.src_ip, f.target, f.app, f.route, f.is_direct))
                .or_default();
            entry.is_final |= f.is_final;
            entry.dn_w = entry
                .dn_w
                .saturating_add((f.dn_bps as u128).saturating_mul(dt));
            entry.up_w = entry
                .up_w
                .saturating_add((f.up_bps as u128).saturating_mul(dt));
            entry.bytes = entry.bytes.saturating_add(f.bytes);
        }
    }
    let flows: Vec<SliceFlow> = flows_map
        .into_iter()
        .map(|((src_ip, target, app, route, is_direct), f)| SliceFlow {
            src_ip,
            target,
            app,
            route,
            is_direct,
            is_final: f.is_final,
            dn_bps: weighted_to_bps(f.dn_w),
            up_bps: weighted_to_bps(f.up_w),
            bytes: f.bytes,
        })
        .collect();

    let total_clients = prev
        .total_clients
        .max(cur.total_clients)
        .max(clients.len());
    let total_apps = prev.total_apps.max(cur.total_apps).max(apps.len());
    let total_flows = prev.total_flows.max(cur.total_flows).max(flows.len());

    TickSnapshot {
        ts: cur.ts,
        dt_ms: combined_dt,
        dn_bytes,
        up_bytes,
        dn_bps: bytes_to_bps(dn_bytes),
        up_bps: bytes_to_bps(up_bytes),
        clients,
        apps,
        flows,
        total_clients,
        total_apps,
        total_flows,
    }
}

/// Variant of [`record_tick_snapshot_with_limits`] that also evicts frames older than
/// `retain_secs` so mixed 1s/2s sampling preserves the full configured time window even
/// when the frame ceiling is sized for 1s ticks.
pub fn record_tick_snapshot_with_limits_and_window(
    ring: &mut VecDeque<TickSnapshot>,
    mut snap: TickSnapshot,
    max_frames: usize,
    max_flows: usize,
    retain_secs: u64,
) {
    if max_frames == 0 {
        ring.clear();
        return;
    }
    if snap.is_empty() {
        return;
    }
    if let Some(last) = ring.back() {
        if snap.ts < last.ts {
            return;
        }
        if snap.ts == last.ts {
            if let Some(prev) = ring.pop_back() {
                snap = merge_same_second_snapshot(prev, snap);
            }
        } else if snap.ts.saturating_sub(last.ts) < 2 && snap.dt_ms == 0 && last.dt_ms == 0 {
            ring.pop_back();
        }
    }
    let flow_cap = max_flows.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS);
    snap.total_clients = snap.total_clients.max(snap.clients.len());
    snap.total_apps = snap.total_apps.max(snap.apps.len());
    snap.total_flows = snap.total_flows.max(snap.flows.len());

    snap.clients.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.ip.cmp(&b.ip))
    });
    snap.clients.truncate(TOP_CLIENTS);
    for client in &mut snap.clients {
        client.apps.sort_by(|a, b| {
            b.total_bps
                .cmp(&a.total_bps)
                .then_with(|| b.bytes.cmp(&a.bytes))
                .then_with(|| a.app.cmp(&b.app))
        });
        client.apps.truncate(TOP_CLIENT_APPS);
    }
    snap.apps.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.app.cmp(&b.app))
    });
    snap.apps.truncate(TOP_APPS);
    snap.flows = stratified_truncate_flows(snap.flows, &snap.clients, flow_cap, true);

    ring.push_back(snap);
    resize_snapshot_ring_with_window(ring, max_frames, retain_secs);
}

/// Trim oldest frames from the front of the snapshot ring by time window (`retain_secs`
/// anchored to the newest frame timestamp) and frame ceiling (`max_frames`).
pub fn resize_snapshot_ring_with_window(
    ring: &mut VecDeque<TickSnapshot>,
    max_frames: usize,
    retain_secs: u64,
) {
    if max_frames == 0 {
        ring.clear();
        return;
    }
    if retain_secs > 0 {
        if let Some(last_ts) = ring.back().map(|f| f.ts) {
            let cutoff = last_ts.saturating_sub(retain_secs);
            while ring.len() > 1
                && ring.front().map(|f| f.ts < cutoff).unwrap_or(false)
            {
                ring.pop_front();
            }
        }
    }
    while ring.len() > max_frames {
        ring.pop_front();
    }
}

/// Trim oldest frames from the front of the 2s snapshot ring until `ring.len() <= max_frames`.
pub fn resize_snapshot_ring(ring: &mut VecDeque<TickSnapshot>, max_frames: usize) {
    resize_snapshot_ring_with_window(ring, max_frames, 0);
}

/// Sort/truncate Top-N lists and record one contiguous tick into the bounded ring
/// using the default [`SNAPSHOT_RING_CAP`] frame cap and an explicit per-frame flow cap.
pub fn record_tick_snapshot_with_cap(
    ring: &mut VecDeque<TickSnapshot>,
    snap: TickSnapshot,
    max_flows: usize,
) {
    record_tick_snapshot_with_limits(ring, snap, SNAPSHOT_RING_CAP, max_flows);
}

/// Sort/truncate Top-N lists with the default [`TOP_FLOWS`] cap and record one contiguous tick.
pub fn record_tick_snapshot(ring: &mut VecDeque<TickSnapshot>, snap: TickSnapshot) {
    record_tick_snapshot_with_cap(ring, snap, TOP_FLOWS);
}

fn dns_window_events(
    dns_log: &PersistentRingLog<DnsLogEntry>,
    center_ts: u64,
    window_sec: u64,
    cap: usize,
) -> (Vec<Value>, usize) {
    let start = center_ts.saturating_sub(window_sec);
    let end = center_ts.saturating_add(window_sec);
    let mut out = Vec::with_capacity(cap.min(16));
    let mut total = 0usize;
    for entry in dns_log.iter_newest_first() {
        if entry.ts < start || entry.ts > end {
            continue;
        }
        total = total.saturating_add(1);
        if out.len() < cap {
            if let Ok(v) = serde_json::to_value(entry) {
                out.push(v);
            }
        }
    }
    (out, total)
}

fn flow_bytes(entry: &FlowLogEntry) -> u64 {
    if entry.bytes > 0 {
        entry.bytes
    } else {
        entry.up.saturating_add(entry.dn)
    }
}

fn flow_to_slice(entry: &FlowLogEntry) -> SliceFlow {
    let target = if !entry.domain.trim().is_empty() {
        entry.domain.trim().to_string()
    } else {
        entry.dst_ip.clone()
    };
    let route = if !entry.outbound.trim().is_empty() {
        entry.outbound.clone()
    } else {
        entry.mode.clone()
    };
    SliceFlow {
        src_ip: entry.client_ip.clone(),
        target,
        app: entry.app.clone(),
        route,
        is_direct: entry.mode.eq_ignore_ascii_case("direct"),
        is_final: false,
        dn_bps: 0,
        up_bps: 0,
        bytes: flow_bytes(entry),
    }
}

struct HistorySliceAgg {
    clients: Vec<SliceClient>,
    apps: Vec<SliceApp>,
    flows: Vec<SliceFlow>,
    dn_bps: u64,
    up_bps: u64,
    total_clients: usize,
    total_apps: usize,
    total_flows: usize,
}

fn aggregate_history_slice(entries: &[&FlowLogEntry], window_sec: u64) -> HistorySliceAgg {
    #[derive(Default)]
    struct HistAppAcc {
        bytes: u64,
        flow_count: u32,
        is_direct: bool,
        is_proxy: bool,
    }
    #[derive(Default)]
    struct HistClientAcc {
        name: String,
        direct_bytes: u64,
        proxy_bytes: u64,
        dn_bps: u64,
        up_bps: u64,
        bytes: u64,
        apps: HashMap<String, HistAppAcc>,
    }

    let divisor = window_sec.saturating_mul(2).max(1);
    let mut client_map: HashMap<String, HistClientAcc> = HashMap::new();
    let mut app_map: HashMap<String, u64> = HashMap::new();
    let mut hist_dn_bytes = 0u64;
    let mut hist_up_bytes = 0u64;

    for entry in entries {
        let bytes = flow_bytes(entry);
        let is_direct = entry.mode.eq_ignore_ascii_case("direct");
        let acc = client_map.entry(entry.client_ip.clone()).or_default();
        if acc.name.trim().is_empty() && !entry.client_name.trim().is_empty() {
            acc.name = entry.client_name.clone();
        }
        acc.bytes = acc.bytes.saturating_add(bytes);
        acc.dn_bps = acc.dn_bps.saturating_add(entry.dn);
        acc.up_bps = acc.up_bps.saturating_add(entry.up);
        if is_direct {
            acc.direct_bytes = acc.direct_bytes.saturating_add(bytes);
        } else {
            acc.proxy_bytes = acc.proxy_bytes.saturating_add(bytes);
        }
        let app_key = entry.app.trim().to_string();
        let app_acc = acc.apps.entry(app_key.clone()).or_default();
        app_acc.bytes = app_acc.bytes.saturating_add(bytes);
        app_acc.flow_count = app_acc.flow_count.saturating_add(1);
        if is_direct {
            app_acc.is_direct = true;
        } else {
            app_acc.is_proxy = true;
        }
        if !app_key.is_empty() {
            let top_acc = app_map.entry(app_key).or_insert(0);
            *top_acc = top_acc.saturating_add(bytes);
        }
        hist_dn_bytes = hist_dn_bytes.saturating_add(entry.dn);
        hist_up_bytes = hist_up_bytes.saturating_add(entry.up);
    }

    let mut clients: Vec<SliceClient> = client_map
        .into_iter()
        .map(|(ip, acc)| {
            let direct_bps = acc.direct_bytes / divisor;
            let proxy_bps = acc.proxy_bytes / divisor;
            let dn_bps = acc.dn_bps / divisor;
            let up_bps = acc.up_bps / divisor;
            let mut apps: Vec<SliceClientApp> = acc
                .apps
                .into_iter()
                .map(|(app, a)| SliceClientApp {
                    app,
                    class: "other".to_string(),
                    dn_bps: 0,
                    up_bps: 0,
                    total_bps: 0,
                    bytes: a.bytes,
                    direct_bps: 0,
                    proxy_bps: 0,
                    is_direct: a.is_direct,
                    is_proxy: a.is_proxy,
                    flows: a.flow_count,
                })
                .collect();
            apps.sort_by(|a, b| {
                b.bytes
                    .cmp(&a.bytes)
                    .then_with(|| a.app.cmp(&b.app))
            });
            apps.truncate(TOP_CLIENT_APPS);
            SliceClient {
                ip,
                name: if acc.name.trim().is_empty() {
                    String::new()
                } else {
                    acc.name
                },
                total_bps: direct_bps.saturating_add(proxy_bps),
                direct_bps,
                proxy_bps,
                dn_bps,
                up_bps,
                bytes: acc.bytes,
                apps,
            }
        })
        .collect();
    clients.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.ip.cmp(&b.ip))
    });
    let total_clients = clients.len();
    clients.truncate(TOP_CLIENTS);

    let mut apps: Vec<SliceApp> = app_map
        .into_iter()
        .map(|(app, bytes)| SliceApp {
            app,
            class: "other".to_string(),
            total_bps: bytes / divisor,
        })
        .collect();
    apps.sort_by(|a, b| {
        b.total_bps
            .cmp(&a.total_bps)
            .then_with(|| a.app.cmp(&b.app))
    });
    let total_apps = apps.len();
    apps.truncate(TOP_APPS);

    let total_flows = entries.len();
    let raw_flows: Vec<SliceFlow> = entries.iter().copied().map(flow_to_slice).collect();
    let flows = stratified_truncate_flows(raw_flows, &clients, HISTORY_FLOW_CAP, false);
    HistorySliceAgg {
        clients,
        apps,
        flows,
        dn_bps: hist_dn_bytes / divisor,
        up_bps: hist_up_bytes / divisor,
        total_clients,
        total_apps,
        total_flows,
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct RetentionMeta {
    snapshot_oldest_ts: Option<u64>,
    snapshot_2s_minutes: u32,
    minute_oldest_ts: Option<u64>,
    minute_hours: u64,
    minute_max_flows: u64,
    bucket_sec: u32,
    archive_days: u64,
    archive_oldest_ts: Option<u64>,
    flow_log_oldest_ts: Option<u64>,
    dns_log_oldest_ts: Option<u64>,
}

impl RetentionMeta {
    fn to_json(self) -> Value {
        json!({
            "snapshot_oldest_ts": self.snapshot_oldest_ts,
            "snapshot_2s_minutes": self.snapshot_2s_minutes,
            "minute_oldest_ts": self.minute_oldest_ts,
            "minute_hours": self.minute_hours,
            "minute_max_flows": self.minute_max_flows,
            "bucket_sec": self.bucket_sec,
            "archive_days": self.archive_days,
            "archive_oldest_ts": self.archive_oldest_ts,
            "flow_log_oldest_ts": self.flow_log_oldest_ts,
            "dns_log_oldest_ts": self.dns_log_oldest_ts,
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn build_snapshot_2s_response(
    frame: &TickSnapshot,
    dns: Vec<Value>,
    total_dns: usize,
    ts: u64,
    window_sec: u64,
    cap_flows: usize,
    latency: Option<SliceLatency>,
    retention: Value,
) -> Value {
    json!({
        "success": true,
        "running": true,
        "source": "snapshot_2s",
        "bucket_sec": TICK_INTERVAL_SEC,
        "approximate": false,
        "requested_ts": ts,
        "frame_ts": frame.ts,
        "window_sec": window_sec,
        "dn_bps": frame.dn_bps,
        "up_bps": frame.up_bps,
        "clients": frame.clients,
        "apps": frame.apps,
        "flows": frame.flows,
        "dns": dns,
        "total_clients": frame.total_clients.max(frame.clients.len()),
        "total_apps": frame.total_apps.max(frame.apps.len()),
        "total_flows": frame.total_flows.max(frame.flows.len()),
        "total_dns": total_dns,
        "cap_clients": TOP_CLIENTS,
        "cap_apps": TOP_APPS,
        "cap_flows": cap_flows,
        "latency": latency,
        "retention": retention,
    })
}

#[allow(clippy::too_many_arguments)]
fn build_minute_slice_response_with_dns(
    source: &str,
    mframe: MinuteSnapshot,
    dns: Vec<Value>,
    total_dns: usize,
    ts: u64,
    window_sec: u64,
    cap_flows: usize,
    fallback_latency: Option<SliceLatency>,
    retention: Value,
) -> Value {
    let start = ts.saturating_sub(window_sec);
    let end = ts.saturating_add(window_sec);
    let bucket_sec = frame_bucket_sec(mframe.bucket_sec);
    let latency = mframe
        .latency
        .filter(|l| !l.is_empty())
        .or(fallback_latency);
    let total_clients = mframe.total_clients.max(mframe.clients.len());
    let total_apps = mframe.total_apps.max(mframe.apps.len());
    let total_flows = mframe.total_flows.max(mframe.flows.len());
    json!({
        "success": true,
        "running": true,
        "source": source,
        "bucket_sec": bucket_sec,
        "approximate": false,
        "requested_ts": ts,
        "frame_ts": mframe.ts,
        "samples": mframe.samples,
        "window_sec": window_sec,
        "window_start": start,
        "window_end": end,
        "dn_bps": mframe.dn_bps,
        "up_bps": mframe.up_bps,
        "clients": mframe.clients,
        "apps": mframe.apps,
        "flows": mframe.flows,
        "dns": dns,
        "total_clients": total_clients,
        "total_apps": total_apps,
        "total_flows": total_flows,
        "total_dns": total_dns,
        "cap_clients": MINUTE_TOP_CLIENTS,
        "cap_apps": MINUTE_TOP_APPS,
        "cap_flows": cap_flows,
        "latency": latency,
        "retention": retention,
    })
}

#[allow(clippy::too_many_arguments)]
fn build_history_window_response(
    agg: HistorySliceAgg,
    dns: Vec<Value>,
    total_dns: usize,
    ts: u64,
    window_sec: u64,
    fallback_latency: Option<SliceLatency>,
    retention: Value,
) -> Value {
    let start = ts.saturating_sub(window_sec);
    let end = ts.saturating_add(window_sec);
    json!({
        "success": true,
        "running": true,
        "source": "history_window",
        "bucket_sec": 0,
        "approximate": true,
        "requested_ts": ts,
        "frame_ts": Value::Null,
        "window_sec": window_sec,
        "window_start": start,
        "window_end": end,
        "dn_bps": agg.dn_bps,
        "up_bps": agg.up_bps,
        "clients": agg.clients,
        "apps": agg.apps,
        "flows": agg.flows,
        "dns": dns,
        "total_clients": agg.total_clients,
        "total_apps": agg.total_apps,
        "total_flows": agg.total_flows,
        "total_dns": total_dns,
        "cap_clients": TOP_CLIENTS,
        "cap_apps": TOP_APPS,
        "cap_flows": HISTORY_FLOW_CAP,
        "latency": fallback_latency,
        "retention": retention,
    })
}

/// Query in priority order:
/// 1. Exact 2s RAM frame within ±4s (`snapshot_2s`),
/// 2. Rollup hot RAM/tmpfs ring (`minute_ring_1m`),
/// 3. Cold daily gzip disk archive when `archive_days > 0` (`archive_1m`),
/// 4. Historical flow/DNS ring log fallback (`history_window`).
#[allow(clippy::too_many_arguments)]
pub fn query_snapshot_slice_with_minute(
    ring: &VecDeque<TickSnapshot>,
    minute_ring: Option<&MinuteSliceRing>,
    archive_dir: Option<&Path>,
    archive_days: u64,
    flow_log: &PersistentRingLog<FlowLogEntry>,
    dns_log: &PersistentRingLog<DnsLogEntry>,
    ts: u64,
    window_sec: u64,
    fallback_latency: Option<SliceLatency>,
) -> Value {
    let window_sec = window_sec.max(1);
    let fallback_latency = fallback_latency.filter(|l| !l.is_empty());
    let archive_oldest_ts = archive_dir
        .filter(|_| archive_days > 0)
        .and_then(|d| archive_stats(d).2);
    let bucket_sec = minute_ring
        .map(MinuteSliceRing::bucket_sec)
        .unwrap_or(MINUTE_SEC as u32);
    let minute_hours = minute_ring
        .map(|m| {
            let fph = (3600 / m.bucket_sec().max(1) as usize).max(1);
            (m.max_frames() / fph) as u64
        })
        .unwrap_or(0);
    let retention = RetentionMeta {
        snapshot_oldest_ts: ring.front().map(|f| f.ts),
        snapshot_2s_minutes: (SNAPSHOT_RING_CAP / 30) as u32,
        minute_oldest_ts: minute_ring.and_then(|m| m.oldest_ts()),
        minute_hours,
        minute_max_flows: minute_ring.map(|m| m.max_flows() as u64).unwrap_or(0),
        bucket_sec,
        archive_days,
        archive_oldest_ts,
        flow_log_oldest_ts: flow_log.front().map(|e| e.ts),
        dns_log_oldest_ts: dns_log.front().map(|e| e.ts),
    }
    .to_json();

    let mut best: Option<&TickSnapshot> = None;
    let mut best_diff = u64::MAX;
    for frame in ring {
        let diff = frame.ts.abs_diff(ts);
        if diff <= SNAPSHOT_MATCH_RADIUS_SEC && diff < best_diff {
            best = Some(frame);
            best_diff = diff;
        }
    }

    if let Some(frame) = best {
        let (dns, total_dns) = dns_window_events(dns_log, frame.ts, window_sec, SNAPSHOT_DNS_CAP);
        let latency = minute_ring
            .and_then(|m| m.query_window(frame.ts, 30))
            .and_then(|mf| mf.latency)
            .filter(|l| !l.is_empty())
            .or(fallback_latency);
        let cap_flows = minute_ring
            .map(MinuteSliceRing::max_flows)
            .filter(|&n| n > 0)
            .map(|n| n.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS))
            .unwrap_or(TOP_FLOWS);
        return build_snapshot_2s_response(
            frame,
            dns,
            total_dns,
            ts,
            window_sec,
            cap_flows,
            latency,
            retention,
        );
    }

    let start = ts.saturating_sub(window_sec);
    let hot_frames = minute_ring
        .map(|mring| mring.query_window_frames(ts, window_sec))
        .unwrap_or_default();
    let minute_oldest_ts = minute_ring.and_then(MinuteSliceRing::oldest_ts);
    let cold_frames = match archive_dir.filter(|_| archive_days > 0) {
        Some(dir)
            if hot_frames.is_empty() || minute_oldest_ts.is_none_or(|oldest| start < oldest) =>
        {
            query_archive_frames(dir, ts, window_sec)
        }
        _ => Vec::new(),
    };
    let max_flows = minute_ring
        .map(MinuteSliceRing::max_flows)
        .filter(|&n| n > 0)
        .unwrap_or(MINUTE_DEFAULT_MAX_FLOWS);
    let has_hot = !hot_frames.is_empty();
    let has_cold = !cold_frames.is_empty();
    if has_hot || has_cold {
        let source = if has_hot {
            "minute_ring_1m"
        } else {
            "archive_1m"
        };
        if let Some(mframe) = merge_hot_and_cold_frames(hot_frames, cold_frames, max_flows) {
            let (dns, total_dns) =
                dns_window_events(dns_log, ts, window_sec.max(30), MINUTE_DNS_CAP);
            return build_minute_slice_response_with_dns(
                source,
                mframe,
                dns,
                total_dns,
                ts,
                window_sec,
                max_flows,
                fallback_latency,
                retention,
            );
        }
    }

    let end = ts.saturating_add(window_sec);
    let mut selected: Vec<&FlowLogEntry> = Vec::with_capacity(HISTORY_FLOW_CAP.min(16));
    for entry in flow_log.iter_newest_first() {
        if entry.ts < start || entry.ts > end {
            continue;
        }
        selected.push(entry);
    }
    let agg = aggregate_history_slice(&selected, window_sec);
    let (dns, total_dns) = dns_window_events(dns_log, ts, window_sec, HISTORY_DNS_CAP);
    build_history_window_response(
        agg,
        dns,
        total_dns,
        ts,
        window_sec,
        fallback_latency,
        retention,
    )
}

/// Lock-free-archive-I/O phased variant of [`query_snapshot_slice_with_minute`] for `rpc_snapshotslice`.
///
/// Locks each of the 4 state mutexes independently for minimal RAM extraction and drops ALL locks
/// before touching disk (`archive_stats` / `query_archive_frames`), merging frames, or serializing
/// JSON. Reads hot RAM before cold disk so concurrent flush-then-evict never drops frames.
#[allow(clippy::too_many_arguments)]
pub fn query_snapshot_slice_phased(
    snapshot_ring: &Mutex<VecDeque<TickSnapshot>>,
    minute_ring: &Mutex<MinuteSliceRing>,
    archive_dir: Option<&Path>,
    archive_days: u64,
    snapshot_2s_minutes: u32,
    flow_log: &Mutex<PersistentRingLog<FlowLogEntry>>,
    dns_log: &Mutex<PersistentRingLog<DnsLogEntry>>,
    ts: u64,
    window_sec: u64,
    fallback_latency: Option<SliceLatency>,
) -> Value {
    query_snapshot_slice_phased_with_io(
        snapshot_ring,
        minute_ring,
        archive_dir,
        archive_days,
        snapshot_2s_minutes,
        flow_log,
        dns_log,
        ts,
        window_sec,
        fallback_latency,
        |dir| archive_stats(dir).2,
        query_archive_frames,
    )
}

#[allow(clippy::too_many_arguments)]
fn query_snapshot_slice_phased_with_io<FStat, FRead>(
    snapshot_ring: &Mutex<VecDeque<TickSnapshot>>,
    minute_ring: &Mutex<MinuteSliceRing>,
    archive_dir: Option<&Path>,
    archive_days: u64,
    snapshot_2s_minutes: u32,
    flow_log: &Mutex<PersistentRingLog<FlowLogEntry>>,
    dns_log: &Mutex<PersistentRingLog<DnsLogEntry>>,
    ts: u64,
    window_sec: u64,
    fallback_latency: Option<SliceLatency>,
    stat_oldest: FStat,
    read_archive: FRead,
) -> Value
where
    FStat: FnOnce(&Path) -> Option<u64>,
    FRead: FnOnce(&Path, u64, u64) -> Vec<MinuteSnapshot>,
{
    let window_sec = window_sec.max(1);
    let fallback_latency = fallback_latency.filter(|l| !l.is_empty());

    // Phase 1a: brief lock on snapshot_ring only, then drop immediately.
    let (snapshot_oldest_ts, best_2s) = {
        let ring = snapshot_ring.lock().unwrap_or_else(|e| e.into_inner());
        let oldest = ring.front().map(|f| f.ts);
        let mut best: Option<&TickSnapshot> = None;
        let mut best_diff = u64::MAX;
        for frame in ring.iter() {
            let diff = frame.ts.abs_diff(ts);
            if diff <= SNAPSHOT_MATCH_RADIUS_SEC && diff < best_diff {
                best = Some(frame);
                best_diff = diff;
            }
        }
        (oldest, best.cloned())
    };

    // Phase 1b: brief lock on minute_slice_ring only, then drop immediately.
    let (minute_oldest_ts, minute_hours, minute_max_flows_raw, bucket_sec, lat_2s, hot_frames) = {
        let mring = minute_ring.lock().unwrap_or_else(|e| e.into_inner());
        let oldest = mring.oldest_ts();
        let bsec = mring.bucket_sec();
        let fph = (3600 / bsec.max(1) as usize).max(1);
        let hours = (mring.max_frames() / fph) as u64;
        let max_flows = mring.max_flows();
        if let Some(ref frame) = best_2s {
            let lat = mring
                .query_window(frame.ts, 30)
                .and_then(|mf| mf.latency)
                .filter(|l| !l.is_empty());
            (oldest, hours, max_flows, bsec, lat, Vec::new())
        } else {
            let hot = mring.query_window_frames(ts, window_sec);
            (oldest, hours, max_flows, bsec, None, hot)
        }
    };

    // Phase 2: ZERO mutexes held across archive stat + gzip decompression + merge.
    let active_archive_dir = archive_dir.filter(|_| archive_days > 0);
    let archive_oldest_ts = active_archive_dir.and_then(stat_oldest);

    if let Some(frame) = best_2s {
        // Phase 3 (2s hit): brief independent locks on flow_log and dns_log.
        let flow_log_oldest_ts = {
            let fl = flow_log.lock().unwrap_or_else(|e| e.into_inner());
            fl.front().map(|e| e.ts)
        };
        let (dns_log_oldest_ts, dns, total_dns) = {
            let dl = dns_log.lock().unwrap_or_else(|e| e.into_inner());
            let oldest = dl.front().map(|e| e.ts);
            let (dns, total_dns) = dns_window_events(&dl, frame.ts, window_sec, SNAPSHOT_DNS_CAP);
            (oldest, dns, total_dns)
        };
        let retention = RetentionMeta {
            snapshot_oldest_ts,
            snapshot_2s_minutes,
            minute_oldest_ts,
            minute_hours,
            minute_max_flows: minute_max_flows_raw as u64,
            bucket_sec,
            archive_days,
            archive_oldest_ts,
            flow_log_oldest_ts,
            dns_log_oldest_ts,
        }
        .to_json();
        let cap_flows = if minute_max_flows_raw > 0 {
            minute_max_flows_raw.clamp(MINUTE_MIN_FLOWS, MINUTE_MAX_FLOWS)
        } else {
            TOP_FLOWS
        };
        let latency = lat_2s.or(fallback_latency);
        return build_snapshot_2s_response(
            &frame,
            dns,
            total_dns,
            ts,
            window_sec,
            cap_flows,
            latency,
            retention,
        );
    }

    let start = ts.saturating_sub(window_sec);
    let cold_frames = match active_archive_dir {
        Some(dir)
            if hot_frames.is_empty() || minute_oldest_ts.is_none_or(|oldest| start < oldest) =>
        {
            read_archive(dir, ts, window_sec)
        }
        _ => Vec::new(),
    };
    let max_flows = if minute_max_flows_raw > 0 {
        minute_max_flows_raw
    } else {
        MINUTE_DEFAULT_MAX_FLOWS
    };
    let has_hot = !hot_frames.is_empty();
    let has_cold = !cold_frames.is_empty();
    let minute_hit = if has_hot || has_cold {
        let source = if has_hot {
            "minute_ring_1m"
        } else {
            "archive_1m"
        };
        merge_hot_and_cold_frames(hot_frames, cold_frames, max_flows)
            .map(|mframe| (source, mframe))
    } else {
        None
    };

    if let Some((source, mframe)) = minute_hit {
        // Phase 3 (1m hot/cold hit): brief independent locks on flow_log and dns_log.
        let flow_log_oldest_ts = {
            let fl = flow_log.lock().unwrap_or_else(|e| e.into_inner());
            fl.front().map(|e| e.ts)
        };
        let (dns_log_oldest_ts, dns, total_dns) = {
            let dl = dns_log.lock().unwrap_or_else(|e| e.into_inner());
            let oldest = dl.front().map(|e| e.ts);
            let (dns, total_dns) =
                dns_window_events(&dl, ts, window_sec.max(30), MINUTE_DNS_CAP);
            (oldest, dns, total_dns)
        };
        let retention = RetentionMeta {
            snapshot_oldest_ts,
            snapshot_2s_minutes,
            minute_oldest_ts,
            minute_hours,
            minute_max_flows: minute_max_flows_raw as u64,
            bucket_sec,
            archive_days,
            archive_oldest_ts,
            flow_log_oldest_ts,
            dns_log_oldest_ts,
        }
        .to_json();
        return build_minute_slice_response_with_dns(
            source,
            mframe,
            dns,
            total_dns,
            ts,
            window_sec,
            max_flows,
            fallback_latency,
            retention,
        );
    }

    // Phase 3 (history_window fallback): brief independent locks on flow_log and dns_log.
    let end = ts.saturating_add(window_sec);
    let (flow_log_oldest_ts, agg) = {
        let fl = flow_log.lock().unwrap_or_else(|e| e.into_inner());
        let oldest = fl.front().map(|e| e.ts);
        let mut selected: Vec<&FlowLogEntry> = Vec::with_capacity(HISTORY_FLOW_CAP.min(16));
        for entry in fl.iter_newest_first() {
            if entry.ts < start || entry.ts > end {
                continue;
            }
            selected.push(entry);
        }
        (oldest, aggregate_history_slice(&selected, window_sec))
    };
    let (dns_log_oldest_ts, dns, total_dns) = {
        let dl = dns_log.lock().unwrap_or_else(|e| e.into_inner());
        let oldest = dl.front().map(|e| e.ts);
        let (dns, total_dns) = dns_window_events(&dl, ts, window_sec, HISTORY_DNS_CAP);
        (oldest, dns, total_dns)
    };
    let retention = RetentionMeta {
        snapshot_oldest_ts,
        snapshot_2s_minutes,
        minute_oldest_ts,
        minute_hours,
        minute_max_flows: minute_max_flows_raw as u64,
        bucket_sec,
        archive_days,
        archive_oldest_ts,
        flow_log_oldest_ts,
        dns_log_oldest_ts,
    }
    .to_json();
    build_history_window_response(
        agg,
        dns,
        total_dns,
        ts,
        window_sec,
        fallback_latency,
        retention,
    )
}

/// Thin compatibility wrapper calling [`query_snapshot_slice_with_minute`] without a 1m ring.
pub fn query_snapshot_slice(
    ring: &VecDeque<TickSnapshot>,
    flow_log: &PersistentRingLog<FlowLogEntry>,
    dns_log: &PersistentRingLog<DnsLogEntry>,
    ts: u64,
    window_sec: u64,
) -> Value {
    query_snapshot_slice_with_minute(ring, None, None, 0, flow_log, dns_log, ts, window_sec, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn test_dir(tag: &str) -> PathBuf {
        let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!(
            "zora-timeslice-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn client(ip: &str, total: u64) -> SliceClient {
        SliceClient {
            ip: ip.to_string(),
            name: format!("dev-{ip}"),
            total_bps: total,
            direct_bps: total / 2,
            proxy_bps: total - total / 2,
            dn_bps: total,
            up_bps: 0,
            bytes: 0,
            apps: Vec::new(),
        }
    }

    fn app_entry(app: &str, total_bps: u64, bytes: u64, direct: bool) -> SliceClientApp {
        SliceClientApp {
            app: app.to_string(),
            class: "other".to_string(),
            dn_bps: total_bps,
            up_bps: 0,
            total_bps,
            bytes,
            direct_bps: if direct { total_bps } else { 0 },
            proxy_bps: if direct { 0 } else { total_bps },
            is_direct: direct,
            is_proxy: !direct,
            flows: 1,
        }
    }

    fn flow(src: &str, target: &str, total: u64, bytes: u64) -> SliceFlow {
        SliceFlow {
            src_ip: src.to_string(),
            target: target.to_string(),
            app: "App".to_string(),
            route: "proxy".to_string(),
            is_direct: false,
            is_final: false,
            dn_bps: total / 2,
            up_bps: total - total / 2,
            bytes,
        }
    }

    #[test]
    fn test_ring_cap_150_eviction_and_coalesce_skip_empty() {
        let mut ring: VecDeque<TickSnapshot> = VecDeque::new();
        // Empty frames are skipped.
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 1,
                ..TickSnapshot::default()
            },
        );
        assert!(ring.is_empty());
        for i in 0..180u64 {
            let ts = 100 + i * 2;
            record_tick_snapshot(
                &mut ring,
                TickSnapshot {
                    ts,
                    dn_bps: 10,
                    up_bps: 5,
                    clients: vec![client("192.168.1.2", 10)],
                    ..TickSnapshot::default()
                },
            );
        }
        assert_eq!(ring.len(), SNAPSHOT_RING_CAP);
        assert_eq!(ring.front().map(|f| f.ts), Some(100 + (180 - 150) * 2));
        assert_eq!(ring.back().map(|f| f.ts), Some(100 + 179 * 2));

        // <2s delta coalesces into the last frame; duplicate ts replaces it.
        let before = ring.len();
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 100 + 179 * 2 + 1,
                dn_bps: 99,
                up_bps: 1,
                clients: vec![client("192.168.1.2", 99)],
                ..TickSnapshot::default()
            },
        );
        assert_eq!(ring.len(), before);
        assert_eq!(ring.back().unwrap().dn_bps, 99);
        assert_eq!(ring.back().unwrap().ts, 100 + 179 * 2 + 1);
    }

    #[test]
    fn test_top_n_sorting_and_truncation() {
        let mut ring = VecDeque::new();
        let clients = (0..40)
            .map(|i| client(&format!("192.168.1.{i}"), (i + 1) * 10))
            .collect();
        let apps = (0..40)
            .map(|i| SliceApp {
                app: format!("App{i}"),
                class: "other".to_string(),
                total_bps: (i + 1) * 100,
            })
            .collect();
        let flows = (0..60)
            .map(|i| flow("192.168.1.2", &format!("h{i}.example"), (i + 1) * 10, i))
            .collect();
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 1000,
                dn_bps: 100,
                up_bps: 50,
                clients,
                apps,
                flows,
                ..TickSnapshot::default()
            },
        );
        let snap = ring.back().unwrap();
        assert_eq!(snap.clients.len(), TOP_CLIENTS);
        assert_eq!(snap.apps.len(), TOP_APPS);
        assert_eq!(snap.flows.len(), TOP_FLOWS);
        assert_eq!(snap.total_clients, 40);
        assert_eq!(snap.total_apps, 40);
        assert_eq!(snap.total_flows, 60);
        assert_eq!(snap.clients[0].ip, "192.168.1.39");
        assert_eq!(snap.apps[0].app, "App39");
        assert_eq!(snap.flows[0].target, "h59.example");
    }

    #[test]
    fn test_exact_snapshot_hit_within_4s_and_dns_cap() {
        let dir = test_dir("hit");
        let mut dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        for i in 0..40u64 {
            dns_log.push(DnsLogEntry {
                ts: 1000,
                client_ip: "192.168.1.10".to_string(),
                client_name: "Mac".to_string(),
                domain: format!("d{i}.example"),
                qtype: "A".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: Vec::new(),
                source: "ebpf".to_string(),
            });
        }
        dns_log.push(DnsLogEntry {
            ts: 950,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Mac".to_string(),
            domain: "old.example".to_string(),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: Vec::new(),
            source: "ebpf".to_string(),
        });
        let flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mut ring = VecDeque::new();
        let snap = TickSnapshot {
            ts: 1000,
            dn_bps: 123,
            up_bps: 45,
            clients: vec![client("192.168.1.10", 123)],
            apps: vec![SliceApp {
                app: "YouTube".to_string(),
                class: "video".to_string(),
                total_bps: 123,
            }],
            flows: vec![flow("192.168.1.10", "youtube.com", 123, 456)],
            ..TickSnapshot::default()
        };
        ring.push_back(snap);
        // ±4s boundary still matches exact snapshot; frame_ts is exact.
        for query_ts in [996u64, 1000, 1004] {
            let res = query_snapshot_slice(&ring, &flow_log, &dns_log, query_ts, 4);
            assert_eq!(res["source"], "snapshot_2s");
            assert_eq!(res["frame_ts"], 1000);
            assert_eq!(res["clients"][0]["ip"], "192.168.1.10");
            assert_eq!(res["apps"][0]["class"], "video");
            assert_eq!(res["flows"][0]["target"], "youtube.com");
            assert_eq!(res["total_clients"], 1);
            assert_eq!(res["total_apps"], 1);
            assert_eq!(res["total_flows"], 1);
            assert_eq!(res["total_dns"], 40);
            assert_eq!(res["cap_clients"], TOP_CLIENTS);
            assert_eq!(res["cap_apps"], TOP_APPS);
            assert_eq!(res["cap_flows"], TOP_FLOWS);
            assert_eq!(res["retention"]["snapshot_oldest_ts"], 1000);
            assert_eq!(res["retention"]["dns_log_oldest_ts"], 1000);
            let dns_hits = res["dns"].as_array().unwrap();
            assert_eq!(dns_hits.len(), SNAPSHOT_DNS_CAP);
            assert!(!dns_hits.iter().any(|d| d["domain"] == "old.example"));
        }
        // 5s outside exact radius falls back to history_window.
        let far = query_snapshot_slice(&ring, &flow_log, &dns_log, 1005, 4);
        assert_eq!(far["source"], "history_window");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_history_window_fallback_filters_aggregates_and_caps() {
        let dir = test_dir("history");
        let mut dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        for i in 0..95u64 {
            dns_log.push(DnsLogEntry {
                ts: 1975 + (i % 50),
                client_ip: "192.168.1.10".to_string(),
                client_name: "Mac".to_string(),
                domain: format!("d{i}.example"),
                qtype: "A".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: Vec::new(),
                source: "ebpf".to_string(),
            });
        }
        let mut flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mk_flow = |ts: u64, client_ip: &str, mode: &str, app: &str, bytes: u64| FlowLogEntry {
            ts,
            start_ts: ts.saturating_sub(2),
            client_ip: client_ip.to_string(),
            client_name: if client_ip.ends_with(".10") {
                "Mac".to_string()
            } else {
                "Phone".to_string()
            },
            domain: format!("host-{ts}.example"),
            dst_ip: "203.0.113.9".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: app.to_string(),
            outbound: mode.to_string(),
            node: String::new(),
            mode: mode.to_string(),
            up: bytes / 4,
            dn: bytes - bytes / 4,
            bytes,
        };
        for i in 0..115u64 {
            flow_log.push(mk_flow(
                1975 + (i % 50),
                "192.168.1.10",
                "proxy",
                "YouTube",
                1000,
            ));
        }
        flow_log.push(mk_flow(2000, "192.168.1.11", "direct", "WeChat", 4000));
        flow_log.push(mk_flow(2500, "192.168.1.12", "direct", "Outside", 9000));

        let ring = VecDeque::new();
        let res = query_snapshot_slice(&ring, &flow_log, &dns_log, 2000, 30);
        assert_eq!(res["source"], "history_window");
        assert_eq!(res["approximate"], true);
        assert_eq!(res["flows"].as_array().unwrap().len(), HISTORY_FLOW_CAP);
        assert_eq!(res["dns"].as_array().unwrap().len(), HISTORY_DNS_CAP);
        assert_eq!(res["total_flows"], 116);
        assert_eq!(res["total_dns"], 95);
        assert_eq!(res["total_clients"], 2);
        assert_eq!(res["total_apps"], 2);
        assert_eq!(res["cap_flows"], HISTORY_FLOW_CAP);
        let flows = res["flows"].as_array().unwrap();
        // Chronological selection is newest-first from the ring log; newest window entry is Direct.
        assert!(flows.iter().any(|f| f["src_ip"] == "192.168.1.11" && f["is_direct"] == true));
        assert!(!flows.iter().any(|f| f["target"] == "host-2500.example"));
        let clients = res["clients"].as_array().unwrap();
        assert!(!clients.is_empty());
        assert!(clients.iter().any(|c| c["ip"] == "192.168.1.10"));
        assert!(clients.iter().any(|c| c["ip"] == "192.168.1.11" && c["direct_bps"].as_u64().unwrap() > 0));
        let apps = res["apps"].as_array().unwrap();
        assert!(apps.iter().any(|a| a["app"] == "YouTube" && a["total_bps"].as_u64().unwrap() > 0));
        assert!(apps.iter().any(|a| a["app"] == "WeChat"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_record_tick_snapshot_sorts_and_caps_client_apps() {
        let mut ring = VecDeque::new();
        let mut c = client("192.168.1.20", 1000);
        c.apps = vec![
            app_entry("LowRate", 50, 9000, true),
            app_entry("HighRateSmallBytes", 900, 100, false),
            app_entry("MidRateBigBytes", 900, 5000, false),
            app_entry("AppA", 10, 10, true),
            app_entry("AppB", 20, 20, true),
            app_entry("AppC", 30, 30, true),
            app_entry("AppD", 40, 40, true),
            app_entry("AppE", 45, 45, true),
            app_entry("AppF", 46, 46, true),
            app_entry("AppG", 47, 47, true),
        ];
        c.dn_bps = 800;
        c.up_bps = 200;
        c.bytes = 12345;
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 2000,
                dn_bps: 800,
                up_bps: 200,
                clients: vec![c],
                ..TickSnapshot::default()
            },
        );
        let snap = ring.back().unwrap();
        let got = &snap.clients[0];
        assert_eq!(got.dn_bps, 800);
        assert_eq!(got.up_bps, 200);
        assert_eq!(got.bytes, 12345);
        assert_eq!(got.apps.len(), TOP_CLIENT_APPS);
        // Sorted by total_bps desc, then bytes desc.
        assert_eq!(got.apps[0].app, "MidRateBigBytes");
        assert_eq!(got.apps[1].app, "HighRateSmallBytes");
        assert_eq!(got.apps[2].app, "LowRate");
        assert_eq!(got.apps[3].app, "AppG");
        assert_eq!(got.apps[4].app, "AppF");
        assert_eq!(got.apps[5].app, "AppE");
        assert_eq!(got.apps[6].app, "AppD");
        assert_eq!(got.apps[7].app, "AppC");
        assert!(got.apps.iter().all(|a| a.app != "AppB" && a.app != "AppA"));
    }

    #[test]
    fn test_history_window_builds_nested_client_apps_with_routes() {
        let dir = test_dir("history-nested");
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        let mut flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mk_flow = |ts: u64, ip: &str, name: &str, mode: &str, app: &str, bytes: u64| FlowLogEntry {
            ts,
            start_ts: ts.saturating_sub(2),
            client_ip: ip.to_string(),
            client_name: name.to_string(),
            domain: format!("{app}-{ts}.example"),
            dst_ip: "203.0.113.9".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: app.to_string(),
            outbound: mode.to_string(),
            node: String::new(),
            mode: mode.to_string(),
            up: bytes / 4,
            dn: bytes.saturating_sub(bytes / 4),
            bytes,
        };
        // Client .10: WeChat direct 5000 bytes (one flow), YouTube proxy 2x1000 bytes.
        flow_log.push(mk_flow(1995, "192.168.1.10", "Mac", "direct", "WeChat", 5000));
        flow_log.push(mk_flow(1996, "192.168.1.10", "Mac", "proxy", "YouTube", 1000));
        flow_log.push(mk_flow(1997, "192.168.1.10", "Mac", "proxy", "YouTube", 1000));
        // Client .11: mixed route same app (direct + proxy) to verify route split flags.
        flow_log.push(mk_flow(1998, "192.168.1.11", "Phone", "direct", "MixedApp", 300));
        flow_log.push(mk_flow(1999, "192.168.1.11", "Phone", "proxy", "MixedApp", 700));
        flow_log.push(mk_flow(2500, "192.168.1.10", "Mac", "proxy", "Outside", 9999));

        let ring = VecDeque::new();
        let res = query_snapshot_slice(&ring, &flow_log, &dns_log, 2000, 30);
        assert_eq!(res["source"], "history_window");
        let clients = res["clients"].as_array().unwrap();
        let mac = clients.iter().find(|c| c["ip"] == "192.168.1.10").unwrap();
        assert_eq!(mac["bytes"], 7000);
        assert!(mac["dn_bps"].as_u64().unwrap() > 0);
        assert!(mac["up_bps"].as_u64().unwrap() > 0);
        let mac_apps = mac["apps"].as_array().unwrap();
        assert_eq!(mac_apps.len(), 2);
        // History apps sorted by bytes desc; bytes-only rates remain 0.
        assert_eq!(mac_apps[0]["app"], "WeChat");
        assert_eq!(mac_apps[0]["bytes"], 5000);
        assert_eq!(mac_apps[0]["flows"], 1);
        assert_eq!(mac_apps[0]["is_direct"], true);
        assert_eq!(mac_apps[0]["is_proxy"], false);
        assert_eq!(mac_apps[0]["dn_bps"], 0);
        assert_eq!(mac_apps[1]["app"], "YouTube");
        assert_eq!(mac_apps[1]["bytes"], 2000);
        assert_eq!(mac_apps[1]["flows"], 2);
        assert_eq!(mac_apps[1]["is_direct"], false);
        assert_eq!(mac_apps[1]["is_proxy"], true);
        let phone = clients.iter().find(|c| c["ip"] == "192.168.1.11").unwrap();
        let mixed = &phone["apps"][0];
        assert_eq!(mixed["app"], "MixedApp");
        assert_eq!(mixed["bytes"], 1000);
        assert_eq!(mixed["flows"], 2);
        assert_eq!(mixed["is_direct"], true);
        assert_eq!(mixed["is_proxy"], true);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_snapshotslice_readonly_classification() {
        assert!(crate::is_read_only_rpc("snapshotslice"));
        assert!(!crate::is_write_method("snapshotslice"));
        let schema = crate::rpc_schema_json();
        assert_eq!(schema["methods"]["snapshotslice"]["read_only"], true);
    }

    #[tokio::test]
    async fn test_snapshotslice_readonly_dispatcher_serves_ring_without_writes() {
        use crate::rpc::{ZoraConfig, ZoraDispatcher};
        use serde_json::json;
        use std::sync::Arc;
        use tokio::sync::watch;
        use zora_ebpf::{EbpfConfig, EbpfRuntime};
        use zora_geoip::{GeoIpConfig, GeoIpManager};

        let dir = test_dir("readonly-rpc");
        let state = dir.join("state");
        let tmp = dir.join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        let geoip = Arc::new(GeoIpManager::new(GeoIpConfig {
            cfg_file: state.join("geoip.json"),
            managed_dir: state.join("ipdb"),
            dl_status_file: tmp.join("zora-geoip-dl.json"),
            v4_candidates: Vec::new(),
            v6_candidates: Vec::new(),
            overlay_path: state.clone(),
        }));
        let (_tx, rx) = watch::channel(false);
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
        let cfg = ZoraConfig {
            state_dir: state.clone(),
            tmp_dir: tmp.clone(),
            wal_dir: tmp.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp.join("dhcp.leases"),
            dhcp_uci_path: tmp.join("uci").join("dhcp"),
            arp_path: tmp.join("arp"),
            conntrack_path: tmp.join("nf_conntrack"),
            wg_conf_path: state.join("wg0.conf"),
            wg_sb_conf_path: state.join("wg-config.json"),
            wg_sock_path: tmp.join("wg0.sock"),
            rule_file: tmp.join("90-zora-block.nft"),
            dispatcher_uc_path: tmp.join("dispatcher.uc"),
            uci_dir: tmp.join("uci"),
            run_nft_selfcheck: false,
            read_only: true,
        };
        let disp = ZoraDispatcher::new(cfg, geoip, ebpf);
        {
            let mut ring = disp.snapshot_ring.lock().unwrap();
            record_tick_snapshot(
                &mut ring,
                TickSnapshot {
                    ts: 1000,
                    dn_bps: 800,
                    up_bps: 200,
                    clients: vec![client("192.168.1.10", 1000)],
                    ..TickSnapshot::default()
                },
            );
        }
        let before = fs::read_dir(&state).unwrap().count();
        let res = disp
            .rpc_snapshotslice(&json!({ "ts": "1000", "window_sec": "30" }))
            .await;
        assert_eq!(res["success"], true);
        assert_eq!(res["source"], "snapshot_2s");
        assert_eq!(res["frame_ts"], 1000);
        assert_eq!(res["clients"][0]["ip"], "192.168.1.10");
        assert_eq!(res["clients"][0]["total_bps"], 1000);
        assert_eq!(fs::read_dir(&state).unwrap().count(), before);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_minute_slice_ring_rollover_and_live_current() {
        let mut mring = MinuteSliceRing::new(60, 20);
        assert!(mring.is_empty());
        assert_eq!(mring.len(), 0);
        assert_eq!(mring.oldest_ts(), None);

        // Two 2s ticks inside minute 1200 (1200..1259)
        let mut c10_t1 = client("192.168.1.10", 120);
        c10_t1.bytes = 500;
        c10_t1.apps = vec![SliceClientApp {
            app: "YouTube".to_string(),
            class: "video".to_string(),
            dn_bps: 100,
            up_bps: 20,
            total_bps: 120,
            bytes: 500,
            proxy_bps: 120,
            is_proxy: true,
            flows: 1,
            ..SliceClientApp::default()
        }];
        let rolled1 = mring.record_tick(
            &TickSnapshot {
                ts: 1202,
                dt_ms: 0,
                dn_bytes: 0,
                up_bytes: 0,
                dn_bps: 100,
                up_bps: 20,
                clients: vec![c10_t1],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: 120,
                }],
                flows: vec![flow("192.168.1.10", "youtube.com", 120, 500)],
                total_clients: 1,
                total_apps: 1,
                total_flows: 1,
            },
            Some(SliceLatency {
                wan_ms: Some(10.0),
                dns_ms: Some(4.0),
                proxy_ms: Some(40.0),
                loss_pct: Some(0.0),
            }),
        );
        assert!(!rolled1);
        assert_eq!(mring.len(), 0);
        assert_eq!(mring.oldest_ts(), Some(1200));

        let mut c10_t2 = client("192.168.1.10", 360);
        c10_t2.bytes = 1500;
        c10_t2.apps = vec![SliceClientApp {
            app: "YouTube".to_string(),
            class: "video".to_string(),
            dn_bps: 300,
            up_bps: 60,
            total_bps: 360,
            bytes: 1500,
            proxy_bps: 360,
            is_proxy: true,
            flows: 1,
            ..SliceClientApp::default()
        }];
        let rolled2 = mring.record_tick(
            &TickSnapshot {
                ts: 1210,
                dt_ms: 0,
                dn_bytes: 0,
                up_bytes: 0,
                dn_bps: 300,
                up_bps: 60,
                clients: vec![c10_t2, client("192.168.1.11", 50)],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: 360,
                }],
                flows: vec![flow("192.168.1.10", "youtube.com", 360, 1500)],
                total_clients: 2,
                total_apps: 1,
                total_flows: 1,
            },
            Some(SliceLatency {
                wan_ms: Some(20.0),
                dns_ms: Some(6.0),
                proxy_ms: Some(60.0),
                loss_pct: Some(2.0),
            }),
        );
        assert!(!rolled2);

        // Live query before rollover sees true elapsed-time average bps ((1210 - 1200) + 2 = 12s)
        // and summed true delta bytes across the minute.
        let live = mring.query_window(1215, 10).unwrap();
        assert_eq!(live.ts, 1200);
        assert_eq!(live.samples, 2);
        // dn_bytes = (100 + 300) * 2 = 800, up_bytes = (20 + 60) * 2 = 160, elapsed = 12s
        assert_eq!(live.dn_bps, 800 / 12);
        assert_eq!(live.up_bps, 160 / 12);
        assert_eq!(live.total_clients, 2);
        assert_eq!(live.flows[0].bytes, 2000);
        let c10 = live
            .clients
            .iter()
            .find(|c| c.ip == "192.168.1.10")
            .unwrap();
        assert_eq!(c10.bytes, 2000);
        assert_eq!(c10.dn_bps + c10.up_bps, c10.total_bps);
        assert_eq!(c10.apps[0].bytes, 2000);
        assert_eq!(c10.apps[0].dn_bps + c10.apps[0].up_bps, c10.apps[0].total_bps);
        let lat = live.latency.unwrap();
        assert_eq!(lat.wan_ms, Some(15.0));
        assert_eq!(lat.dns_ms, Some(5.0));
        assert_eq!(lat.proxy_ms, Some(50.0));
        assert_eq!(lat.loss_pct, Some(1.0));

        // Rollover into minute 1260 flushes minute 1200 into `frames` (sealed over full 60s)
        let rolled3 = mring.record_tick(
            &TickSnapshot {
                ts: 1262,
                dn_bps: 500,
                up_bps: 100,
                clients: vec![client("192.168.1.12", 600)],
                ..TickSnapshot::default()
            },
            None,
        );
        assert!(rolled3);
        assert_eq!(mring.len(), 1);
        assert_eq!(mring.oldest_ts(), Some(1200));
        let sealed = mring.query_window(1230, 30).unwrap();
        assert_eq!(sealed.ts, 1200);
        assert_eq!(sealed.dn_bps, 800 / 60);
        assert_eq!(sealed.up_bps, 160 / 60);
        assert!(mring.est_ram_kb() >= 1);
    }

    #[test]
    fn test_minute_slice_ring_multi_minute_merge_and_latency() {
        let mut mring = MinuteSliceRing::new(120, 25);
        // Minute 3000
        let mut c1 = client("192.168.1.10", 200);
        c1.bytes = 1000;
        mring.record_tick(
            &TickSnapshot {
                ts: 3010,
                dt_ms: 0,
                dn_bytes: 0,
                up_bytes: 0,
                dn_bps: 200,
                up_bps: 40,
                clients: vec![c1],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: 200,
                }],
                flows: vec![flow("192.168.1.10", "youtube.com", 200, 1000)],
                total_clients: 10,
                total_apps: 5,
                total_flows: 30,
            },
            Some(SliceLatency {
                wan_ms: Some(12.0),
                dns_ms: Some(4.0),
                proxy_ms: Some(30.0),
                loss_pct: Some(0.0),
            }),
        );
        // Minute 3060 (triggers rollover of 3000)
        let mut c2 = client("192.168.1.10", 400);
        c2.bytes = 2500;
        let mut c3 = client("192.168.1.20", 100);
        c3.bytes = 500;
        assert!(mring.record_tick(
            &TickSnapshot {
                ts: 3070,
                dt_ms: 0,
                dn_bytes: 0,
                up_bytes: 0,
                dn_bps: 400,
                up_bps: 80,
                clients: vec![c2, c3],
                apps: vec![
                    SliceApp {
                        app: "YouTube".to_string(),
                        class: "video".to_string(),
                        total_bps: 400,
                    },
                    SliceApp {
                        app: "WeChat".to_string(),
                        class: "chat".to_string(),
                        total_bps: 100,
                    },
                ],
                flows: vec![
                    flow("192.168.1.10", "youtube.com", 400, 2500),
                    flow("192.168.1.20", "wx.qq.com", 100, 500),
                ],
                total_clients: 8,
                total_apps: 6,
                total_flows: 20,
            },
            Some(SliceLatency {
                wan_ms: Some(18.0),
                dns_ms: Some(6.0),
                proxy_ms: Some(50.0),
                loss_pct: Some(4.0),
            }),
        ));

        // Window overlapping both minutes [3000..3060) and [3060..3120)
        // Minute 3000 (sealed 60s): dn_bps = 400/60 = 6, up_bps = 80/60 = 1
        // Minute 3060 (live 12s): dn_bps = 800/12 = 66, up_bps = 160/12 = 13
        let merged = mring.query_window(3060, 45).unwrap();
        assert_eq!(merged.samples, 2);
        assert_eq!(merged.dn_bps, (6 + 66) / 2);
        assert_eq!(merged.up_bps, 7); // average of 1 and 13
        assert_eq!(merged.total_clients, 10);
        assert_eq!(merged.total_apps, 6);
        assert_eq!(merged.total_flows, 30);
        let mac = merged.clients.iter().find(|c| c.ip == "192.168.1.10").unwrap();
        // Bytes summed across distinct minute frames
        assert_eq!(mac.bytes, 3500);
        assert_eq!(mac.total_bps, (6 + 66) / 2);
        assert_eq!(mac.dn_bps + mac.up_bps, mac.total_bps);
        let yt_flow = merged
            .flows
            .iter()
            .find(|f| f.target == "youtube.com")
            .unwrap();
        assert_eq!(yt_flow.bytes, 3500);
        let lat = merged.latency.unwrap();
        assert_eq!(lat.wan_ms, Some(15.0));
        assert_eq!(lat.dns_ms, Some(5.0));
        assert_eq!(lat.proxy_ms, Some(40.0));
        assert_eq!(lat.loss_pct, Some(2.0));
    }

    #[test]
    fn test_minute_slice_ring_tmpfs_save_load_roundtrip() {
        let dir = test_dir("min-roundtrip");
        let path = dir.join("zora-timeslice-1m.json");
        let mut mring = MinuteSliceRing::new(120, 15);
        for m in 0..3u64 {
            let ts = 6000 + m * 60 + 5;
            let flows = (0..25)
                .map(|i| flow("192.168.1.10", &format!("f{m}-{i}.example"), (i + 1) * 10, i + 1))
                .collect();
            mring.record_tick(
                &TickSnapshot {
                    ts,
                    dt_ms: 0,
                    dn_bytes: 0,
                    up_bytes: 0,
                    dn_bps: 100 + m * 50,
                    up_bps: 20,
                    clients: vec![client("192.168.1.10", 100 + m * 50)],
                    apps: vec![SliceApp {
                        app: "Web".to_string(),
                        class: "web".to_string(),
                        total_bps: 100 + m * 50,
                    }],
                    flows,
                    total_clients: 1,
                    total_apps: 1,
                    total_flows: 25,
                },
                Some(SliceLatency {
                    wan_ms: Some(11.5),
                    ..SliceLatency::default()
                }),
            );
        }
        mring.save_tmpfs(&path);
        assert!(path.exists());

        // Reload with tighter max_flows=10 -> truncates flows but preserves total_flows=25
        let loaded = MinuteSliceRing::load_tmpfs(&path, 120, 10);
        assert_eq!(loaded.len(), 3); // 2 finalized + 1 current flushed on save
        assert_eq!(loaded.oldest_ts(), Some(6000));
        let f0 = loaded.query_window(6010, 10).unwrap();
        assert_eq!(f0.flows.len(), 10);
        assert_eq!(f0.total_flows, 25);
        assert_eq!(f0.latency.unwrap().wan_ms, Some(11.5));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_minute_slice_ring_disabled_mode_and_shrink_limits() {
        let dir = test_dir("min-disabled");
        let path = dir.join("zora-timeslice-1m.json");
        let mut disabled = MinuteSliceRing::new(0, 20);
        assert!(!disabled.record_tick(
            &TickSnapshot {
                ts: 1200,
                dn_bps: 100,
                clients: vec![client("192.168.1.2", 100)],
                ..TickSnapshot::default()
            },
            None,
        ));
        assert!(disabled.is_empty());
        assert_eq!(disabled.query_window(1200, 30), None);

        // Active ring shrunk and then disabled clears RAM & removes tmpfs file
        let mut active = MinuteSliceRing::new(10, 30);
        for m in 0..6u64 {
            active.record_tick(
                &TickSnapshot {
                    ts: 1200 + m * 60 + 2,
                    dn_bps: 100,
                    clients: vec![client("192.168.1.2", 100)],
                    ..TickSnapshot::default()
                },
                None,
            );
        }
        assert_eq!(active.len(), 5);
        active.save_tmpfs(&path);
        assert!(path.exists());

        active.set_limits(2, 10);
        assert_eq!(active.len(), 2);
        assert_eq!(active.oldest_ts(), Some(1200 + 3 * 60));

        active.set_limits(0, 10);
        assert!(active.is_empty());
        assert_eq!(active.len(), 0);
        active.save_tmpfs(&path);
        assert!(!path.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_query_snapshot_slice_priority_and_retention_metadata() {
        let dir = test_dir("priority");
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        let flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let mut ring = VecDeque::new();
        record_tick_snapshot(
            &mut ring,
            TickSnapshot {
                ts: 3600,
                dn_bps: 500,
                up_bps: 50,
                clients: vec![client("192.168.1.10", 550)],
                ..TickSnapshot::default()
            },
        );
        let mut mring = MinuteSliceRing::new(6 * 60, 20);
        mring.record_tick(
            &TickSnapshot {
                ts: 2405,
                dn_bps: 222,
                up_bps: 33,
                clients: vec![client("192.168.1.20", 255)],
                ..TickSnapshot::default()
            },
            Some(SliceLatency {
                wan_ms: Some(14.2),
                dns_ms: Some(3.1),
                ..SliceLatency::default()
            }),
        );
        mring.record_tick(
            &TickSnapshot {
                ts: 3600,
                dn_bps: 500,
                up_bps: 50,
                clients: vec![client("192.168.1.10", 550)],
                ..TickSnapshot::default()
            },
            Some(SliceLatency {
                wan_ms: Some(9.5),
                ..SliceLatency::default()
            }),
        );

        // 1. Exact 2s snapshot hit takes precedence and inherits latency from 1m ring
        let r2s = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            None,
            0,
            &flow_log,
            &dns_log,
            3600,
            30,
            None,
        );
        assert_eq!(r2s["source"], "snapshot_2s");
        assert_eq!(r2s["latency"]["wan_ms"], 9.5);
        assert_eq!(r2s["retention"]["minute_hours"], 6);
        assert_eq!(r2s["retention"]["minute_max_flows"], 20);
        assert_eq!(r2s["retention"]["minute_oldest_ts"], 2400);
        assert_eq!(r2s["retention"]["archive_days"], 0);
        assert!(r2s["retention"]["archive_oldest_ts"].is_null());

        // 2. Outside 2s ring but inside 1m ring -> serves minute_ring_1m
        let r1m = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            None,
            0,
            &flow_log,
            &dns_log,
            2410,
            30,
            None,
        );
        assert_eq!(r1m["source"], "minute_ring_1m");
        assert_eq!(r1m["frame_ts"], 2400);
        // Sealed 1m average of a single 2s tick (222 B/s * 2s / 60s = 7 B/s)
        assert_eq!(r1m["dn_bps"], (222 * 2) / 60);
        assert_eq!(r1m["cap_clients"], MINUTE_TOP_CLIENTS);
        assert_eq!(r1m["cap_apps"], MINUTE_TOP_APPS);
        assert_eq!(r1m["cap_flows"], 20);
        assert_eq!(r1m["latency"]["wan_ms"], 14.2);
        assert_eq!(r1m["latency"]["dns_ms"], 3.1);

        // 3. Outside both rings -> falls back to history_window with fallback_latency
        let rhist = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            None,
            0,
            &flow_log,
            &dns_log,
            1000,
            30,
            Some(SliceLatency {
                wan_ms: Some(25.0),
                ..SliceLatency::default()
            }),
        );
        assert_eq!(rhist["source"], "history_window");
        assert_eq!(rhist["latency"]["wan_ms"], 25.0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_archive_multi_member_gzip_append_and_query_window() {
        let dir = test_dir("archive-multigz");
        let arch_dir = archive_dir_for(&dir);
        let base_ts: u64 = 1_767_000_000;

        let f1 = MinuteSnapshot {
            ts: base_ts,
            bucket_sec: 60,
            samples: 30,
            dn_bps: 1000,
            up_bps: 200,
            clients: vec![client("192.168.1.10", 1200)],
            apps: vec![SliceApp {
                app: "YouTube".to_string(),
                class: "video".to_string(),
                total_bps: 1200,
            }],
            flows: vec![flow("192.168.1.10", "yt.example", 1200, 50_000)],
            total_clients: 1,
            total_apps: 1,
            total_flows: 1,
            latency: Some(SliceLatency {
                wan_ms: Some(12.0),
                ..SliceLatency::default()
            }),
        };
        let f2 = MinuteSnapshot {
            ts: base_ts + 60,
            bucket_sec: 60,
            samples: 30,
            dn_bps: 3000,
            up_bps: 600,
            clients: vec![client("192.168.1.20", 3600)],
            apps: vec![SliceApp {
                app: "Netflix".to_string(),
                class: "video".to_string(),
                total_bps: 3600,
            }],
            flows: vec![flow("192.168.1.20", "nf.example", 3600, 90_000)],
            total_clients: 1,
            total_apps: 1,
            total_flows: 1,
            latency: Some(SliceLatency {
                wan_ms: Some(18.0),
                ..SliceLatency::default()
            }),
        };

        // Two separate flushes append two RFC 1952 gzip members to the same daily file
        assert_eq!(flush_archive_frames(&arch_dir, &[f1], 0).unwrap(), 1);
        assert_eq!(flush_archive_frames(&arch_dir, &[f2], 0).unwrap(), 1);

        let (files, bytes, oldest) = archive_stats(&arch_dir);
        assert_eq!(files, 1);
        assert!(bytes > 0);
        assert!(oldest.is_some());

        // Single-minute query hits chunk 1 only ([base_ts+15, base_ts+45] inside [base_ts, base_ts+59])
        let q1 = query_archive_window(&arch_dir, base_ts + 30, 15, 50).unwrap();
        assert_eq!(q1.ts, base_ts);
        assert_eq!(q1.dn_bps, 1000);
        assert_eq!(q1.clients[0].ip, "192.168.1.10");

        // Single-minute query hits chunk 2 only ([base_ts+75, base_ts+105] inside [base_ts+60, base_ts+119])
        let q2 = query_archive_window(&arch_dir, base_ts + 90, 15, 50).unwrap();
        assert_eq!(q2.ts, base_ts + 60);
        assert_eq!(q2.dn_bps, 3000);
        assert_eq!(q2.clients[0].ip, "192.168.1.20");

        // Multi-minute query merges both chunks cleanly
        let qm = query_archive_window(&arch_dir, base_ts + 55, 60, 50).unwrap();
        assert_eq!(qm.samples, 60);
        assert_eq!(qm.dn_bps, 2000);
        assert_eq!(qm.up_bps, 400);
        assert_eq!(qm.clients.len(), 2);
        assert_eq!(qm.latency.as_ref().unwrap().wan_ms, Some(15.0));

        // Free-space guard refuses write when min_free_bytes exceeds filesystem capacity
        let low_err = flush_archive_frames(&arch_dir, &[qm], u64::MAX);
        assert!(low_err.is_err());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_peek_archivable_evict_oldest_and_cold_archive_fallback() {
        let dir = test_dir("archive-evict-fallback");
        let arch_dir = archive_dir_for(&dir);
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        let flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let ring = VecDeque::new();
        let mut mring = MinuteSliceRing::new(effective_minute_ring_cap(0, 30), 25);
        assert_eq!(mring.max_frames(), ARCHIVE_HOT_RAM_FRAMES + 30);

        let base_ts: u64 = 1_767_000_000;
        // Record 76 ticks across 76 distinct minutes -> 75 sealed frames + 1 in-progress
        for m in 0..76u64 {
            mring.record_tick(
                &TickSnapshot {
                    ts: base_ts + m * 60 + 5,
                    dt_ms: 0,
                    dn_bytes: 0,
                    up_bytes: 0,
                    dn_bps: 100 + m * 10,
                    up_bps: 20,
                    clients: vec![client("192.168.1.50", 120 + m * 10)],
                    apps: vec![SliceApp {
                        app: "Web".to_string(),
                        class: "web".to_string(),
                        total_bps: 120 + m * 10,
                    }],
                    flows: vec![flow("192.168.1.50", "host.example", 120 + m * 10, 1024)],
                    total_clients: 1,
                    total_apps: 1,
                    total_flows: 1,
                },
                Some(SliceLatency {
                    wan_ms: Some(8.5),
                    ..SliceLatency::default()
                }),
            );
        }
        assert_eq!(mring.len(), 75);

        // Peek beyond ARCHIVE_HOT_RAM_FRAMES (60) -> 15 oldest sealed frames, RAM unchanged
        let archivable = mring.peek_archivable(ARCHIVE_HOT_RAM_FRAMES);
        assert_eq!(archivable.len(), 15);
        assert_eq!(archivable[0].ts, base_ts);
        assert_eq!(archivable[14].ts, base_ts + 14 * 60);
        assert_eq!(mring.len(), 75);

        // Flush to gzip archive then evict from hot RAM down to ARCHIVE_HOT_RAM_FRAMES
        let flushed = flush_archive_frames(&arch_dir, &archivable, 0).unwrap();
        assert_eq!(flushed, 15);
        mring.evict_oldest(flushed);
        assert_eq!(mring.len(), ARCHIVE_HOT_RAM_FRAMES);
        assert_eq!(mring.oldest_ts(), Some(base_ts + 15 * 60));

        // Querying evicted minute hits cold gzip disk with source="archive_1m"
        let cold = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            Some(&arch_dir),
            30,
            &flow_log,
            &dns_log,
            base_ts + 3 * 60 + 30,
            20,
            None,
        );
        assert_eq!(cold["source"], "archive_1m");
        assert_eq!(cold["approximate"], false);
        assert_eq!(cold["frame_ts"], base_ts + 3 * 60);
        // Sealed 1m average of a single 2s tick (130 B/s * 2s / 60s = 4 B/s)
        assert_eq!(cold["dn_bps"], (130 * 2) / 60);
        assert_eq!(cold["latency"]["wan_ms"], 8.5);
        assert_eq!(cold["retention"]["archive_days"], 30);
        assert!(cold["retention"]["archive_oldest_ts"].is_u64());

        // Querying hot minute still hits RAM with source="minute_ring_1m"
        let hot = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            Some(&arch_dir),
            30,
            &flow_log,
            &dns_log,
            base_ts + 20 * 60 + 30,
            20,
            None,
        );
        assert_eq!(hot["source"], "minute_ring_1m");
        assert_eq!(hot["frame_ts"], base_ts + 20 * 60);

        // When archive_days == 0, evicted minute is NOT served from archive_1m
        let disabled = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            Some(&arch_dir),
            0,
            &flow_log,
            &dns_log,
            base_ts + 3 * 60 + 30,
            20,
            None,
        );
        assert_eq!(disabled["source"], "history_window");
        assert_eq!(disabled["retention"]["archive_days"], 0);
        assert!(disabled["retention"]["archive_oldest_ts"].is_null());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_prune_and_clear_archive_dir() {
        let dir = test_dir("archive-prune");
        let arch_dir = archive_dir_for(&dir);
        fs::create_dir_all(&arch_dir).unwrap();

        let now_ts: u64 = 1_767_000_000; // ~2025-12-29
        let d_today = format_local_day(now_ts as i64);
        let d_recent = format_local_day((now_ts - 5 * 86400) as i64);
        let d_old = format_local_day((now_ts - 15 * 86400) as i64);
        let d_ancient = format_local_day((now_ts - 40 * 86400) as i64);

        for d in [&d_today, &d_recent, &d_old, &d_ancient] {
            fs::write(arch_dir.join(format!("{d}.jsonl.gz")), b"dummy-gz").unwrap();
        }
        // Non-archive file should never be touched by prune or clear
        fs::write(arch_dir.join("notes.txt"), b"keep-me").unwrap();

        let (cnt0, bytes0, _) = archive_stats(&arch_dir);
        assert_eq!(cnt0, 4);
        assert_eq!(bytes0, 32);

        // keep_days=0 is a no-op
        assert_eq!(prune_archive_dir(&arch_dir, 0, now_ts), 0);
        assert_eq!(archive_stats(&arch_dir).0, 4);

        // keep_days=7 removes 15d and 40d files, preserving today and 5d
        assert_eq!(prune_archive_dir(&arch_dir, 7, now_ts), 2);
        assert!(arch_dir.join(format!("{d_today}.jsonl.gz")).exists());
        assert!(arch_dir.join(format!("{d_recent}.jsonl.gz")).exists());
        assert!(!arch_dir.join(format!("{d_old}.jsonl.gz")).exists());
        assert!(!arch_dir.join(format!("{d_ancient}.jsonl.gz")).exists());
        assert!(arch_dir.join("notes.txt").exists());

        // clear_archive_dir removes remaining archive files and returns bytes freed
        let freed = clear_archive_dir(&arch_dir);
        assert_eq!(freed, 16);
        assert_eq!(archive_stats(&arch_dir), (0, 0, None));
        assert!(arch_dir.join("notes.txt").exists());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_prune_archive_dir_enforces_hard_byte_budget() {
        let dir = test_dir("archive-budget");
        let arch_dir = archive_dir_for(&dir);
        fs::create_dir_all(&arch_dir).unwrap();

        let now_ts: u64 = 1_767_000_000;
        let d_0 = format_local_day(now_ts as i64);
        let d_1 = format_local_day((now_ts - 86400) as i64);
        let d_2 = format_local_day((now_ts - 2 * 86400) as i64);
        let d_3 = format_local_day((now_ts - 3 * 86400) as i64);

        let payload = vec![b'x'; 4096];
        for d in [&d_0, &d_1, &d_2, &d_3] {
            fs::write(arch_dir.join(format!("{d}.jsonl.gz")), &payload).unwrap();
        }
        // Non-archive files are never counted or removed.
        fs::write(arch_dir.join("notes.txt"), b"keep-me").unwrap();

        // All 4 files are well within retain_days=30, totaling 16384 bytes.
        // Budget 9000 bytes must evict oldest two (-3d, -2d), leaving 8192 <= 9000.
        let removed = prune_archive_dir_with_budget(&arch_dir, 30, 9000, now_ts);
        assert_eq!(removed, 2);
        assert!(!arch_dir.join(format!("{d_3}.jsonl.gz")).exists());
        assert!(!arch_dir.join(format!("{d_2}.jsonl.gz")).exists());
        assert!(arch_dir.join(format!("{d_1}.jsonl.gz")).exists());
        assert!(arch_dir.join(format!("{d_0}.jsonl.gz")).exists());
        assert!(arch_dir.join("notes.txt").exists());
        let (cnt, total_bytes, _) = archive_stats(&arch_dir);
        assert_eq!(cnt, 2);
        assert!(total_bytes <= 9000);
        assert_eq!(total_bytes, 8192);

        // Even when budget is smaller than a single file, always preserve the newest file.
        let removed2 = prune_archive_dir_with_budget(&arch_dir, 30, 100, now_ts);
        assert_eq!(removed2, 1);
        assert!(!arch_dir.join(format!("{d_1}.jsonl.gz")).exists());
        assert!(arch_dir.join(format!("{d_0}.jsonl.gz")).exists());
        assert_eq!(prune_archive_dir_with_budget(&arch_dir, 30, 100, now_ts), 0);
        assert!(arch_dir.join(format!("{d_0}.jsonl.gz")).exists());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_stratified_flow_truncation_guarantees_visible_client_apps() {
        let mut c = client("192.168.1.42", 60_000);
        c.name = "Chars-Air".to_string();
        c.bytes = 750_800;
        let mut apple_app = app_entry("Apple", 60_000, 600_000, false);
        apple_app.flows = 60;
        let mut gcm_app = app_entry("Googlefcm", 0, 150_800, false);
        gcm_app.flows = 1;
        c.apps = vec![apple_app, gcm_app];

        let mut flows: Vec<SliceFlow> = (0..60u64)
            .map(|i| SliceFlow {
                src_ip: "192.168.1.42".to_string(),
                target: format!("apple-{i:02}.icloud.com"),
                app: "Apple".to_string(),
                route: "proxy".to_string(),
                is_direct: false,
                is_final: false,
                dn_bps: (i + 1) * 1_000,
                up_bps: 0,
                bytes: 10_000,
            })
            .collect();
        flows.push(SliceFlow {
            src_ip: "192.168.1.42".to_string(),
            target: "mtalk.google.com".to_string(),
            app: "Googlefcm".to_string(),
            route: "proxy".to_string(),
            is_direct: false,
            is_final: false,
            dn_bps: 0,
            up_bps: 0,
            bytes: 150_800,
        });

        let raw_snap = TickSnapshot {
            ts: 1202,
            dn_bps: 60_000,
            up_bps: 0,
            clients: vec![c],
            apps: vec![
                SliceApp {
                    app: "Apple".to_string(),
                    class: "other".to_string(),
                    total_bps: 60_000,
                },
                SliceApp {
                    app: "Googlefcm".to_string(),
                    class: "other".to_string(),
                    total_bps: 0,
                },
            ],
            flows,
            ..TickSnapshot::default()
        };

        // 1. 2s ring truncation (cap = TOP_FLOWS = 50)
        let mut ring = VecDeque::new();
        record_tick_snapshot(&mut ring, raw_snap.clone());
        let snap = ring.back().unwrap();
        assert_eq!(snap.flows.len(), TOP_FLOWS);
        assert_eq!(snap.total_flows, 61);
        assert!(
            snap.flows.iter().any(|f| {
                f.src_ip == "192.168.1.42"
                    && f.app == "Googlefcm"
                    && f.target == "mtalk.google.com"
                    && f.bytes == 150_800
            }),
            "Googlefcm representative flow must survive TOP_FLOWS truncation"
        );
        assert_eq!(snap.flows[0].app, "Apple");
        assert_eq!(snap.flows[0].target, "apple-59.icloud.com");
        assert_eq!(snap.flows[TOP_FLOWS - 1].app, "Googlefcm");

        // 2. 1m ring rollover truncation (cap = 20)
        let mut mring = MinuteSliceRing::new(60, 20);
        assert!(!mring.record_tick(&raw_snap, None));
        assert!(mring.record_tick(
            &TickSnapshot {
                ts: 1262,
                dn_bps: 100,
                clients: vec![client("192.168.1.99", 100)],
                ..TickSnapshot::default()
            },
            None,
        ));
        let rolled = mring.query_window(1210, 10).unwrap();
        assert_eq!(rolled.flows.len(), 20);
        assert_eq!(rolled.total_flows, 61);
        assert!(
            rolled.flows.iter().any(|f| {
                f.src_ip == "192.168.1.42"
                    && f.app == "Googlefcm"
                    && f.target == "mtalk.google.com"
                    && f.bytes == 150_800
            }),
            "Googlefcm representative flow must survive 1m rollover truncation"
        );
        assert_eq!(rolled.flows[0].app, "Apple");
        assert_eq!(rolled.flows[0].target, "apple-59.icloud.com");
        assert_eq!(rolled.flows[19].app, "Googlefcm");
    }

    #[test]
    fn test_record_tick_snapshot_with_cap_up_to_500_and_cap_flows_alignment() {
        let mut flows = Vec::with_capacity(600);
        for i in 0..600u64 {
            flows.push(flow(
                "192.168.1.10",
                &format!("host-{i}.example.com"),
                10_000 - i,
                10_000 - i,
            ));
        }
        let raw = TickSnapshot {
            ts: 2000,
            dn_bps: 100_000,
            clients: vec![client("192.168.1.10", 100_000)],
            flows,
            ..TickSnapshot::default()
        };

        // 250 cap retains 250 flows; 999 clamps to 500; 3 clamps to 10.
        let mut ring250 = VecDeque::new();
        record_tick_snapshot_with_cap(&mut ring250, raw.clone(), 250);
        assert_eq!(ring250.back().unwrap().flows.len(), 250);
        assert_eq!(ring250.back().unwrap().total_flows, 600);

        let mut ring500 = VecDeque::new();
        record_tick_snapshot_with_cap(&mut ring500, raw.clone(), 999);
        assert_eq!(ring500.back().unwrap().flows.len(), 500);
        assert_eq!(ring500.back().unwrap().total_flows, 600);

        let mut ring10 = VecDeque::new();
        record_tick_snapshot_with_cap(&mut ring10, raw, 3);
        assert_eq!(ring10.back().unwrap().flows.len(), 10);

        // query_snapshot_slice_with_minute reports cap_flows matching minute_ring.max_flows() on snapshot_2s hits
        let mring = MinuteSliceRing::new(60, 250);
        assert_eq!(mring.max_flows(), 250);
        let dir = test_dir("cap-flows-250");
        let flow_log = PersistentRingLog::<FlowLogEntry>::open(
            dir.join("flow.jsonl"),
            dir.join("flow-flash.jsonl"),
            100,
        );
        let dns_log = PersistentRingLog::<DnsLogEntry>::open(
            dir.join("dns.jsonl"),
            dir.join("dns-flash.jsonl"),
            100,
        );
        let res = query_snapshot_slice_with_minute(
            &ring250,
            Some(&mring),
            None,
            0,
            &flow_log,
            &dns_log,
            2000,
            30,
            None,
        );
        assert_eq!(res["source"], "snapshot_2s");
        assert_eq!(res["cap_flows"], 250);
        assert_eq!(res["flows"].as_array().unwrap().len(), 250);
        assert_eq!(res["total_flows"], 600);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_half_open_window_ts_1230_w_30_matches_only_minute_1200() {
        let dir = test_dir("half-open-1230");
        let arch_dir = archive_dir_for(&dir);
        let mut mring = MinuteSliceRing::new(60, 20);
        for (ts, bps) in [(1142u64, 900u64), (1202, 1800), (1262, 3600), (1322, 7200)] {
            mring.record_tick(
                &TickSnapshot {
                    ts,
                    dn_bps: bps,
                    up_bps: 0,
                    clients: vec![client("192.168.1.10", bps)],
                    ..TickSnapshot::default()
                },
                None,
            );
        }

        // [1230 - 30, 1230 + 30) = [1200, 1260) must match ONLY minute 1200, not 1140 or 1260.
        let frames = mring.query_window_frames(1230, 30);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].ts, 1200);
        let single = mring.query_window(1230, 30).unwrap();
        assert_eq!(single.ts, 1200);
        assert_eq!(single.dn_bps, (1800 * 2) / 60);

        // Same half-open guarantee for cold gzip archives (TsProbe fast-filter + overlap).
        let arch_frames = mring.peek_archivable(0);
        flush_archive_frames(&arch_dir, &arch_frames, 0).unwrap();
        let cold_frames = query_archive_frames(&arch_dir, 1230, 30);
        assert_eq!(cold_frames.len(), 1);
        assert_eq!(cold_frames[0].ts, 1200);
        let cold_single = query_archive_window(&arch_dir, 1230, 30, 20).unwrap();
        assert_eq!(cold_single.ts, 1200);
        assert_eq!(cold_single.dn_bps, (1800 * 2) / 60);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_idle_tick_sealed_1m_bps_no_30x_inflation_and_overflow_dedup() {
        let mut mring = MinuteSliceRing::new(60, 20);
        // Single active 2s tick of 3000 B/s dn + 600 B/s up inside minute 1800, followed by 58s idle.
        let mut c = client("192.168.1.50", 3600);
        c.dn_bps = 3000;
        c.up_bps = 600;
        c.bytes = 7200;
        mring.record_tick(
            &TickSnapshot {
                ts: 1804,
                dt_ms: 0,
                dn_bytes: 0,
                up_bytes: 0,
                dn_bps: 3000,
                up_bps: 600,
                clients: vec![c],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: 3600,
                }],
                flows: vec![flow("192.168.1.50", "youtube.com", 3600, 7200)],
                total_clients: 1,
                total_apps: 1,
                total_flows: 1,
            },
            None,
        );
        // Rollover into minute 1860 seals minute 1800 over 60s.
        assert!(mring.record_tick(
            &TickSnapshot {
                ts: 1862,
                dn_bps: 100,
                up_bps: 0,
                clients: vec![client("192.168.1.51", 100)],
                ..TickSnapshot::default()
            },
            None,
        ));
        let sealed = mring.query_window(1830, 30).unwrap();
        assert_eq!(sealed.ts, 1800);
        // True 1m average: (3000 * 2) / 60 = 100 B/s dn, (600 * 2) / 60 = 20 B/s up (NOT 3000 / 600!).
        assert_eq!(sealed.dn_bps, 100);
        assert_eq!(sealed.up_bps, 20);
        assert_eq!(sealed.clients[0].dn_bps, 100);
        assert_eq!(sealed.clients[0].up_bps, 20);
        assert_eq!(
            sealed.clients[0].dn_bps + sealed.clients[0].up_bps,
            sealed.clients[0].total_bps
        );

        // Overflow dedup: 30 ticks repeating the exact same overflow client key must count as 1, not 30.
        let mut acc = MinuteAccumulator::new(2400, 60);
        let base_clients: Vec<SliceClient> = (0..ACC_MAX_UNIQUE_CLIENTS)
            .map(|i| client(&format!("10.0.{}.{}", i / 256, i % 256), 10))
            .collect();
        acc.feed(
            &TickSnapshot {
                ts: 2400,
                dn_bps: 10,
                clients: base_clients,
                ..TickSnapshot::default()
            },
            None,
            20,
        );
        for t in 1..=30u64 {
            acc.feed(
                &TickSnapshot {
                    ts: 2400 + (t * 2).min(58),
                    dn_bps: 10,
                    clients: vec![client("10.99.99.99", 10)],
                    ..TickSnapshot::default()
                },
                None,
                20,
            );
        }
        let fin = acc.finalize(20, true);
        assert_eq!(fin.total_clients, ACC_MAX_UNIQUE_CLIENTS + 1);
    }

    #[test]
    fn test_history_window_2w_divisor_and_small_flow_sum() {
        let dir = test_dir("hist-2w");
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        let mut flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        // 120 small flows of 30 bytes dn + 30 bytes up each inside [1970, 2030] (window_sec=30 -> width 60s).
        // Per-flow division (30 / 60 = 0) would have summed to 0; pre-division sum gives 3600 / 60 = 60 B/s!
        for i in 0..120u64 {
            flow_log.push(FlowLogEntry {
                ts: 1970 + (i % 60),
                start_ts: 1970,
                client_ip: "192.168.1.10".to_string(),
                client_name: "Mac".to_string(),
                domain: format!("small-{i}.example"),
                dst_ip: "203.0.113.9".to_string(),
                dst_port: 443,
                proto: "tcp".to_string(),
                app: "Web".to_string(),
                outbound: "direct".to_string(),
                node: String::new(),
                mode: "direct".to_string(),
                up: 30,
                dn: 30,
                bytes: 60,
            });
        }
        let ring = VecDeque::new();
        let res = query_snapshot_slice(&ring, &flow_log, &dns_log, 2000, 30);
        assert_eq!(res["source"], "history_window");
        assert_eq!(res["dn_bps"], 60);
        assert_eq!(res["up_bps"], 60);
        assert_eq!(res["clients"][0]["dn_bps"], 60);
        assert_eq!(res["clients"][0]["up_bps"], 60);
        assert_eq!(res["clients"][0]["total_bps"], 120);
        assert_eq!(res["apps"][0]["total_bps"], 120);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_hot_and_cold_boundary_union_and_merge_flows_max() {
        let dir = test_dir("hot-cold-union");
        let arch_dir = archive_dir_for(&dir);
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        let flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        let ring = VecDeque::new();
        let base_ts: u64 = 1_767_000_000;

        let mk_min = |ts: u64, ip: &str, dn_bps: u64, app_flows: u32| {
            let mut c = client(ip, dn_bps);
            c.bytes = dn_bps * 60;
            let mut a = app_entry("YouTube", dn_bps, dn_bps * 60, false);
            a.flows = app_flows;
            c.apps = vec![a];
            MinuteSnapshot {
                ts,
                bucket_sec: 60,
                samples: 30,
                dn_bps,
                up_bps: 0,
                clients: vec![c],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: dn_bps,
                }],
                flows: vec![flow(ip, "yt.example", dn_bps, dn_bps * 60)],
                total_clients: 1,
                total_apps: 1,
                total_flows: 1,
                latency: None,
            }
        };

        // Direct unit check: hot overrides cold on duplicate ts, and flows uses max() not sum().
        let cold_dup = vec![
            mk_min(base_ts, "192.168.1.10", 100, 3),
            mk_min(base_ts + 60, "192.168.1.10", 999, 9),
        ];
        let hot_dup = vec![mk_min(base_ts + 60, "192.168.1.10", 300, 5)];
        let union = merge_hot_and_cold_frames(hot_dup, cold_dup, 50).unwrap();
        assert_eq!(union.dn_bps, 200); // (100 cold + 300 hot override) / 2
        assert_eq!(union.clients[0].apps[0].flows, 5); // max(3, 5), NOT 3 + 5 = 8!

        // End-to-end straddle across minute_oldest_ts in query_snapshot_slice_with_minute:
        // Archive minute base_ts (cold) while hot ring holds base_ts + 60 (minute_oldest_ts = base_ts + 60).
        let cold_only = mk_min(base_ts, "192.168.1.10", 100, 3);
        flush_archive_frames(&arch_dir, &[cold_only], 0).unwrap();

        let mut mring = MinuteSliceRing::new(60, 50);
        // Feed 30 ticks of 300 B/s into minute base_ts + 60, then roll over with base_ts + 120.
        for i in 0..30u64 {
            let mut c = client("192.168.1.20", 300);
            c.bytes = 600;
            mring.record_tick(
                &TickSnapshot {
                    ts: base_ts + 60 + i * 2,
                    dt_ms: 0,
                    dn_bytes: 0,
                    up_bytes: 0,
                    dn_bps: 300,
                    up_bps: 0,
                    clients: vec![c],
                    apps: vec![SliceApp {
                        app: "Netflix".to_string(),
                        class: "video".to_string(),
                        total_bps: 300,
                    }],
                    flows: vec![flow("192.168.1.20", "nf.example", 300, 600)],
                    total_clients: 1,
                    total_apps: 1,
                    total_flows: 1,
                },
                None,
            );
        }
        mring.record_tick(
            &TickSnapshot {
                ts: base_ts + 122,
                dn_bps: 600,
                up_bps: 0,
                clients: vec![client("192.168.1.30", 600)],
                ..TickSnapshot::default()
            },
            None,
        );
        assert_eq!(mring.oldest_ts(), Some(base_ts + 60));

        // Query centered at base_ts + 60 with window_sec = 45 -> [base_ts + 15, base_ts + 105)
        // straddles cold minute base_ts AND hot minute base_ts + 60!
        let straddle = query_snapshot_slice_with_minute(
            &ring,
            Some(&mring),
            Some(&arch_dir),
            30,
            &flow_log,
            &dns_log,
            base_ts + 60,
            45,
            None,
        );
        assert_eq!(straddle["source"], "minute_ring_1m");
        assert_eq!(straddle["dn_bps"], 200); // (100 cold + 300 hot) / 2
        let ips: Vec<&str> = straddle["clients"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["ip"].as_str())
            .collect();
        assert!(ips.contains(&"192.168.1.10"), "cold archive client missing");
        assert!(ips.contains(&"192.168.1.20"), "hot ring client missing");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_query_snapshot_slice_phased_holds_zero_locks_across_archive_io() {
        let dir = test_dir("phased-lockfree");
        let arch_dir = archive_dir_for(&dir);
        let base_ts: u64 = 1_767_000_000;

        let mut dns_inner = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            2000,
        );
        dns_inner.push(DnsLogEntry {
            ts: base_ts + 30,
            client_ip: "192.168.1.10".to_string(),
            client_name: "Mac".to_string(),
            domain: "cold.example".to_string(),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: Vec::new(),
            source: "ebpf".to_string(),
        });
        dns_inner.push(DnsLogEntry {
            ts: base_ts + 180,
            client_ip: "192.168.1.30".to_string(),
            client_name: "TV".to_string(),
            domain: "live.example".to_string(),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: Vec::new(),
            source: "ebpf".to_string(),
        });

        let mut flow_inner = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            2000,
        );
        flow_inner.push(FlowLogEntry {
            ts: base_ts - 600,
            start_ts: base_ts - 602,
            client_ip: "192.168.1.40".to_string(),
            client_name: "Old".to_string(),
            domain: "hist.example".to_string(),
            dst_ip: "203.0.113.5".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "Web".to_string(),
            outbound: "direct".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 120,
            dn: 480,
            bytes: 600,
        });

        // Cold gzip archive frame at base_ts.
        let mut c_cold = client("192.168.1.10", 100);
        c_cold.bytes = 6000;
        let cold_frame = MinuteSnapshot {
            ts: base_ts,
            bucket_sec: 60,
            samples: 30,
            dn_bps: 100,
            up_bps: 0,
            clients: vec![c_cold],
            apps: vec![SliceApp {
                app: "YouTube".to_string(),
                class: "video".to_string(),
                total_bps: 100,
            }],
            flows: vec![flow("192.168.1.10", "yt.example", 100, 6000)],
            total_clients: 1,
            total_apps: 1,
            total_flows: 1,
            latency: Some(SliceLatency {
                wan_ms: Some(11.0),
                ..SliceLatency::default()
            }),
        };
        flush_archive_frames(&arch_dir, &[cold_frame], 0).unwrap();

        // Hot 1m ring holds base_ts + 60 (sealed) and base_ts + 120 (live).
        let mut mring_inner = MinuteSliceRing::new(60, 50);
        for i in 0..30u64 {
            let mut c_hot = client("192.168.1.20", 300);
            c_hot.bytes = 600;
            mring_inner.record_tick(
                &TickSnapshot {
                    ts: base_ts + 60 + i * 2,
                    dt_ms: 0,
                    dn_bytes: 0,
                    up_bytes: 0,
                    dn_bps: 300,
                    up_bps: 0,
                    clients: vec![c_hot],
                    apps: vec![SliceApp {
                        app: "Netflix".to_string(),
                        class: "video".to_string(),
                        total_bps: 300,
                    }],
                    flows: vec![flow("192.168.1.20", "nf.example", 300, 600)],
                    total_clients: 1,
                    total_apps: 1,
                    total_flows: 1,
                },
                Some(SliceLatency {
                    wan_ms: Some(15.0),
                    ..SliceLatency::default()
                }),
            );
        }
        mring_inner.record_tick(
            &TickSnapshot {
                ts: base_ts + 180,
                dn_bps: 600,
                up_bps: 0,
                clients: vec![client("192.168.1.30", 600)],
                ..TickSnapshot::default()
            },
            Some(SliceLatency {
                wan_ms: Some(9.0),
                ..SliceLatency::default()
            }),
        );

        // 2s RAM ring holds base_ts + 180.
        let mut ring_inner = VecDeque::new();
        record_tick_snapshot(
            &mut ring_inner,
            TickSnapshot {
                ts: base_ts + 180,
                dn_bps: 600,
                up_bps: 60,
                clients: vec![client("192.168.1.30", 660)],
                ..TickSnapshot::default()
            },
        );

        let snapshot_ring = Mutex::new(ring_inner);
        let minute_ring = Mutex::new(mring_inner);
        let flow_log = Mutex::new(flow_inner);
        let dns_log = Mutex::new(dns_inner);

        let assert_all_unlocked = |stage: &str| {
            assert!(
                snapshot_ring.try_lock().is_ok(),
                "snapshot_ring must be unlocked during {stage}"
            );
            assert!(
                minute_ring.try_lock().is_ok(),
                "minute_slice_ring must be unlocked during {stage}"
            );
            assert!(
                flow_log.try_lock().is_ok(),
                "flow_log must be unlocked during {stage}"
            );
            assert!(
                dns_log.try_lock().is_ok(),
                "dns_log must be unlocked during {stage}"
            );
        };

        let cases = [
            // (query_ts, window_sec, expected_source, expect_archive_read)
            (base_ts + 180, 30, "snapshot_2s", false),
            (base_ts + 90, 15, "minute_ring_1m", false),
            (base_ts + 60, 45, "minute_ring_1m", true),
            (base_ts + 30, 20, "archive_1m", true),
            (base_ts - 600, 30, "history_window", true),
        ];

        for (query_ts, window_sec, expected_source, expect_read) in cases {
            let mut stat_called = false;
            let mut read_called = false;
            let fallback_lat = Some(SliceLatency {
                wan_ms: Some(22.5),
                ..SliceLatency::default()
            });
            let phased = query_snapshot_slice_phased_with_io(
                &snapshot_ring,
                &minute_ring,
                Some(arch_dir.as_path()),
                30,
                5,
                &flow_log,
                &dns_log,
                query_ts,
                window_sec,
                fallback_lat.clone(),
                |dir| {
                    stat_called = true;
                    assert_all_unlocked("archive_stats");
                    archive_stats(dir).2
                },
                |dir, qts, w| {
                    read_called = true;
                    assert_all_unlocked("query_archive_frames");
                    query_archive_frames(dir, qts, w)
                },
            );
            assert!(stat_called, "archive_stats should run for {expected_source}");
            assert_eq!(
                read_called, expect_read,
                "unexpected archive read state for {expected_source} (ts={query_ts}, w={window_sec})"
            );
            assert_eq!(phased["source"], expected_source);

            let legacy = query_snapshot_slice_with_minute(
                &snapshot_ring.lock().unwrap(),
                Some(&minute_ring.lock().unwrap()),
                Some(arch_dir.as_path()),
                30,
                &flow_log.lock().unwrap(),
                &dns_log.lock().unwrap(),
                query_ts,
                window_sec,
                fallback_lat,
            );
            assert_eq!(
                phased, legacy,
                "phased output must match legacy output byte-for-byte for {expected_source}"
            );
        }

        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn test_rpc_snapshotslice_cold_archive_and_hot_cold_boundary() {
        use crate::rpc::{ZoraConfig, ZoraDispatcher};
        use serde_json::json;
        use std::sync::Arc;
        use tokio::sync::watch;
        use zora_ebpf::{EbpfConfig, EbpfRuntime};
        use zora_geoip::{GeoIpConfig, GeoIpManager};

        let dir = test_dir("rpc-cold-boundary");
        let state = dir.join("state");
        let tmp = dir.join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        let geoip = Arc::new(GeoIpManager::new(GeoIpConfig {
            cfg_file: state.join("geoip.json"),
            managed_dir: state.join("ipdb"),
            dl_status_file: tmp.join("zora-geoip-dl.json"),
            v4_candidates: Vec::new(),
            v6_candidates: Vec::new(),
            overlay_path: state.clone(),
        }));
        let (_tx, rx) = watch::channel(false);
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
        let cfg = ZoraConfig {
            state_dir: state.clone(),
            tmp_dir: tmp.clone(),
            wal_dir: tmp.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp.join("dhcp.leases"),
            dhcp_uci_path: tmp.join("uci").join("dhcp"),
            arp_path: tmp.join("arp"),
            conntrack_path: tmp.join("nf_conntrack"),
            wg_conf_path: state.join("wg0.conf"),
            wg_sb_conf_path: state.join("wg-config.json"),
            wg_sock_path: tmp.join("wg0.sock"),
            rule_file: tmp.join("90-zora-block.nft"),
            dispatcher_uc_path: tmp.join("dispatcher.uc"),
            uci_dir: tmp.join("uci"),
            run_nft_selfcheck: false,
            read_only: false,
        };
        let disp = ZoraDispatcher::new(cfg, geoip, ebpf);
        let pol = disp
            .rpc_storagepolicyset(&json!({ "payload": { "timeslice_archive_days": 30 } }))
            .await;
        assert_eq!(pol["success"], true);

        let base_ts: u64 = 1_767_000_000;
        let arch_dir = archive_dir_for(&state);
        let mut c_cold = client("192.168.1.10", 100);
        c_cold.bytes = 6000;
        let cold_frame = MinuteSnapshot {
            ts: base_ts,
            bucket_sec: 60,
            samples: 30,
            dn_bps: 100,
            up_bps: 0,
            clients: vec![c_cold],
            apps: vec![SliceApp {
                app: "YouTube".to_string(),
                class: "video".to_string(),
                total_bps: 100,
            }],
            flows: vec![flow("192.168.1.10", "yt.example", 100, 6000)],
            total_clients: 1,
            total_apps: 1,
            total_flows: 1,
            latency: Some(SliceLatency {
                wan_ms: Some(12.0),
                ..SliceLatency::default()
            }),
        };
        flush_archive_frames(&arch_dir, &[cold_frame], 0).unwrap();

        {
            let mut mring = disp.minute_slice_ring.lock().unwrap();
            for i in 0..30u64 {
                let mut c_hot = client("192.168.1.20", 300);
                c_hot.bytes = 600;
                mring.record_tick(
                    &TickSnapshot {
                        ts: base_ts + 60 + i * 2,
                        dt_ms: 0,
                        dn_bytes: 0,
                        up_bytes: 0,
                        dn_bps: 300,
                        up_bps: 0,
                        clients: vec![c_hot],
                        apps: vec![SliceApp {
                            app: "Netflix".to_string(),
                            class: "video".to_string(),
                            total_bps: 300,
                        }],
                        flows: vec![flow("192.168.1.20", "nf.example", 300, 600)],
                        total_clients: 1,
                        total_apps: 1,
                        total_flows: 1,
                    },
                    None,
                );
            }
            mring.record_tick(
                &TickSnapshot {
                    ts: base_ts + 122,
                    dn_bps: 600,
                    up_bps: 0,
                    clients: vec![client("192.168.1.30", 600)],
                    ..TickSnapshot::default()
                },
                None,
            );
        }

        // Cold-only gzip archive query via rpc_snapshotslice.
        let cold = disp
            .rpc_snapshotslice(&json!({ "ts": base_ts + 30, "window_sec": 20 }))
            .await;
        assert_eq!(cold["success"], true);
        assert_eq!(cold["source"], "archive_1m");
        assert_eq!(cold["frame_ts"], base_ts);
        assert_eq!(cold["dn_bps"], 100);
        assert_eq!(cold["clients"][0]["ip"], "192.168.1.10");
        assert_eq!(cold["retention"]["archive_days"], 30);
        assert!(cold["retention"]["archive_oldest_ts"].is_u64());

        // Hot + cold boundary straddle via rpc_snapshotslice.
        let straddle = disp
            .rpc_snapshotslice(&json!({ "ts": base_ts + 60, "window_sec": 45 }))
            .await;
        assert_eq!(straddle["success"], true);
        assert_eq!(straddle["source"], "minute_ring_1m");
        assert_eq!(straddle["dn_bps"], 200);
        let ips: Vec<&str> = straddle["clients"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["ip"].as_str())
            .collect();
        assert!(ips.contains(&"192.168.1.10"), "cold archive client missing");
        assert!(ips.contains(&"192.168.1.20"), "hot ring client missing");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_snapshot_ring_1s_to_2s_transition_preserves_full_window() {
        let mut ring: VecDeque<TickSnapshot> = VecDeque::new();
        let base = 10_000u64;
        // 300 one-second frames fill the 5-minute (300s) window at 1s cadence.
        for i in 0..300u64 {
            record_tick_snapshot_with_limits_and_window(
                &mut ring,
                TickSnapshot {
                    ts: base + i,
                    dt_ms: 1000,
                    dn_bps: 100,
                    up_bps: 10,
                    ..TickSnapshot::default()
                },
                300,
                50,
                300,
            );
        }
        assert_eq!(ring.len(), 300);
        assert_eq!(ring.front().unwrap().ts, base);
        assert_eq!(ring.back().unwrap().ts, base + 299);

        // First idle 2s tick must not cut history to 150 frames; full 300s window stays intact.
        record_tick_snapshot_with_limits_and_window(
            &mut ring,
            TickSnapshot {
                ts: base + 301,
                dt_ms: 2000,
                dn_bps: 200,
                up_bps: 20,
                ..TickSnapshot::default()
            },
            300,
            50,
            300,
        );
        assert_eq!(ring.len(), 300);
        assert_eq!(ring.front().unwrap().ts, base + 1);
        assert_eq!(ring.back().unwrap().ts, base + 301);
        assert_eq!(ring.back().unwrap().ts - ring.front().unwrap().ts, 300);
    }

    #[test]
    fn test_same_second_tick_snapshot_merges_bytes_and_entities() {
        let mut ring: VecDeque<TickSnapshot> = VecDeque::new();
        let mut c1 = client("192.168.1.10", 2000);
        c1.dn_bps = 2000;
        c1.bytes = 1000;
        let mut c2 = client("192.168.1.10", 6000);
        c2.dn_bps = 6000;
        c2.bytes = 3000;
        let mut c3 = client("192.168.1.20", 2000);
        c3.dn_bps = 2000;
        c3.bytes = 1000;

        record_tick_snapshot_with_limits_and_window(
            &mut ring,
            TickSnapshot {
                ts: 5000,
                dt_ms: 500,
                dn_bytes: 1000,
                up_bytes: 200,
                dn_bps: 2000,
                up_bps: 400,
                clients: vec![c1],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: 2000,
                }],
                flows: vec![flow("192.168.1.10", "yt.example", 2000, 1000)],
                total_clients: 1,
                total_apps: 1,
                total_flows: 1,
            },
            300,
            50,
            300,
        );
        record_tick_snapshot_with_limits_and_window(
            &mut ring,
            TickSnapshot {
                ts: 5000,
                dt_ms: 500,
                dn_bytes: 4000,
                up_bytes: 800,
                dn_bps: 8000,
                up_bps: 1600,
                clients: vec![c2, c3],
                apps: vec![SliceApp {
                    app: "YouTube".to_string(),
                    class: "video".to_string(),
                    total_bps: 6000,
                }],
                flows: vec![
                    flow("192.168.1.10", "yt.example", 6000, 3000),
                    flow("192.168.1.20", "cdn.example", 2000, 1000),
                ],
                total_clients: 2,
                total_apps: 1,
                total_flows: 2,
            },
            300,
            50,
            300,
        );

        assert_eq!(ring.len(), 1);
        let merged = ring.back().unwrap();
        assert_eq!(merged.ts, 5000);
        assert_eq!(merged.dt_ms, 1000);
        assert_eq!(merged.dn_bytes, 5000);
        assert_eq!(merged.up_bytes, 1000);
        assert_eq!(merged.dn_bps, 5000);
        assert_eq!(merged.up_bps, 1000);
        assert_eq!(merged.total_clients, 2);
        assert_eq!(merged.clients.len(), 2);
        let merged_c1 = merged.clients.iter().find(|c| c.ip == "192.168.1.10").unwrap();
        assert_eq!(merged_c1.bytes, 4000);
        assert_eq!(merged_c1.dn_bps, 4000);
        let merged_c3 = merged.clients.iter().find(|c| c.ip == "192.168.1.20").unwrap();
        assert_eq!(merged_c3.bytes, 1000);
        assert_eq!(merged_c3.dn_bps, 1000);
        assert_eq!(merged.apps[0].total_bps, 4000);
        let merged_f1 = merged
            .flows
            .iter()
            .find(|f| f.src_ip == "192.168.1.10")
            .unwrap();
        assert_eq!(merged_f1.bytes, 4000);
        assert_eq!(merged_f1.dn_bps, 2000);
        assert_eq!(merged_f1.up_bps, 2000);
    }

    #[test]
    fn test_record_tick_snapshot_with_limits_and_resize() {
        let mut ring: VecDeque<TickSnapshot> = VecDeque::new();
        // Expand beyond legacy 150 cap up to 300 frames (10 minutes at 2s cadence)
        for i in 0..320u64 {
            let ts = 1000 + i * 2;
            record_tick_snapshot_with_limits(
                &mut ring,
                TickSnapshot {
                    ts,
                    dn_bps: 100 + i,
                    up_bps: 10,
                    clients: vec![client("192.168.1.10", 110 + i)],
                    ..TickSnapshot::default()
                },
                300,
                50,
            );
        }
        assert_eq!(ring.len(), 300);
        assert_eq!(ring.front().map(|f| f.ts), Some(1000 + 20 * 2));
        assert_eq!(ring.back().map(|f| f.ts), Some(1000 + 319 * 2));

        // Shrinking drops oldest frames from the front and preserves newest frames
        resize_snapshot_ring(&mut ring, 150);
        assert_eq!(ring.len(), 150);
        assert_eq!(ring.front().map(|f| f.ts), Some(1000 + 170 * 2));
        assert_eq!(ring.back().map(|f| f.ts), Some(1000 + 319 * 2));

        // Growing cap does not drop existing frames
        resize_snapshot_ring(&mut ring, 600);
        assert_eq!(ring.len(), 150);

        // Zero cap clears ring
        record_tick_snapshot_with_limits(
            &mut ring,
            TickSnapshot {
                ts: 9999,
                dn_bps: 50,
                clients: vec![client("192.168.1.10", 50)],
                ..TickSnapshot::default()
            },
            0,
            50,
        );
        assert!(ring.is_empty());
    }

    #[test]
    fn test_effective_minute_ring_cap_for_bucket_and_rollup_granularities() {
        assert_eq!(effective_minute_ring_cap_for_bucket(6, 0, 60), 6 * 60);
        assert_eq!(effective_minute_ring_cap_for_bucket(6, 0, 30), 6 * 120);
        assert_eq!(effective_minute_ring_cap_for_bucket(6, 0, 10), 6 * 360);
        assert_eq!(effective_minute_ring_cap_for_bucket(0, 7, 60), 60 + 30);
        assert_eq!(effective_minute_ring_cap_for_bucket(0, 7, 30), 120 + 30);
        assert_eq!(effective_minute_ring_cap_for_bucket(0, 7, 10), 360 + 30);
        assert_eq!(effective_minute_ring_cap_for_bucket(99, 0, 10), 48 * 360);
        assert_eq!(effective_minute_ring_cap(0, 7), 60 + 30);

        // Verify 10s, 30s, and 60s alignment, rollover, and sealed bps division
        for bsec in [10u32, 30, 60] {
            let b = bsec as u64;
            let mut mring = MinuteSliceRing::with_bucket(100, 20, bsec);
            assert_eq!(mring.bucket_sec(), bsec);
            let base = 1200u64; // divisible by 10, 30, 60
            assert!(!mring.record_tick(
                &TickSnapshot {
                    ts: base + 2,
                    dn_bps: 600,
                    up_bps: 120,
                    clients: vec![client("192.168.1.10", 720)],
                    ..TickSnapshot::default()
                },
                None,
            ));
            // Live current snapshot clamps elapsed to 2..=bsec: (base+2 - base) + 2 = 4s
            let live = mring.snapshot_current().unwrap();
            assert_eq!(live.ts, base);
            assert_eq!(live.bucket_sec, bsec);
            assert_eq!(live.dn_bps, (600 * 2) / 4);

            // Rollover at base + b + 2 seals first bucket over bsec
            assert!(mring.record_tick(
                &TickSnapshot {
                    ts: base + b + 2,
                    dn_bps: 300,
                    up_bps: 60,
                    clients: vec![client("192.168.1.10", 360)],
                    ..TickSnapshot::default()
                },
                None,
            ));
            assert_eq!(mring.len(), 1);
            let sealed = mring.query_window(base + b / 2, b / 2).unwrap();
            assert_eq!(sealed.ts, base);
            assert_eq!(sealed.bucket_sec, bsec);
            assert_eq!(sealed.dn_bps, (600 * 2) / b);
            assert_eq!(sealed.up_bps, (120 * 2) / b);
        }

        // Tmpfs and archive roundtrip preserve distinct 10s frames within the same minute
        let dir = test_dir("bucket-10s-roundtrip");
        let tmp_path = dir.join("zora-timeslice-1m.json");
        let arch_dir = archive_dir_for(&dir);
        let mut r10 = MinuteSliceRing::with_bucket(100, 20, 10);
        let t0: u64 = 1_767_000_000;
        for step in 0..4u64 {
            r10.record_tick(
                &TickSnapshot {
                    ts: t0 + step * 10 + 2,
                    dn_bps: 500 * (step + 1),
                    up_bps: 100,
                    clients: vec![client("192.168.1.10", 500 * (step + 1) + 100)],
                    ..TickSnapshot::default()
                },
                None,
            );
        }
        assert_eq!(r10.len(), 3); // t0, t0+10, t0+20 sealed; t0+30 in progress
        r10.save_tmpfs(&tmp_path);
        let loaded = MinuteSliceRing::load_tmpfs_with_bucket(&tmp_path, 100, 20, 10);
        assert_eq!(loaded.len(), 4);
        assert_eq!(loaded.bucket_sec(), 10);
        let f_mid = loaded.query_window(t0 + 15, 4).unwrap();
        assert_eq!(f_mid.ts, t0 + 10);
        assert_eq!(f_mid.bucket_sec, 10);
        assert_eq!(f_mid.dn_bps, (1000 * 2) / 10);

        // Cold gzip archive flush + query_archive_frames preserves 10s frames without 60s collision
        let arch = r10.peek_archivable(0);
        assert_eq!(flush_archive_frames(&arch_dir, &arch, 0).unwrap(), 3);
        let cold_10 = query_archive_frames(&arch_dir, t0 + 15, 4);
        assert_eq!(cold_10.len(), 1);
        assert_eq!(cold_10[0].ts, t0 + 10);
        assert_eq!(cold_10[0].bucket_sec, 10);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_set_config_bucket_switch_seals_legacy_default_and_weighted_merge() {
        // 1. Legacy JSON lacking bucket_sec defaults to 60
        let legacy_json = r#"{"ts":1200,"samples":30,"dn_bps":500,"up_bps":100,"clients":[],"apps":[],"flows":[]}"#;
        let legacy: MinuteSnapshot = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(legacy.bucket_sec, 60);

        // 2. Live set_config bucket switch (60s -> 10s) seals in-progress 60s frame without dropping traffic
        let mut mring = MinuteSliceRing::with_bucket(120, 20, 60);
        assert!(!mring.record_tick(
            &TickSnapshot {
                ts: 1204,
                dn_bps: 3000,
                up_bps: 600,
                clients: vec![client("192.168.1.10", 3600)],
                ..TickSnapshot::default()
            },
            None,
        ));
        assert_eq!(mring.len(), 0);
        mring.set_config(360, 20, 10);
        assert_eq!(mring.bucket_sec(), 10);
        assert_eq!(mring.len(), 1);
        let sealed_old = mring.query_window(1205, 5).unwrap();
        assert_eq!(sealed_old.ts, 1200);
        assert_eq!(sealed_old.bucket_sec, 60);
        assert_eq!(sealed_old.dn_bps, (3000 * 2) / 60);

        // Next tick at ts=1212 creates a 10s bucket at ts=1210 alongside the sealed 60s frame
        assert!(!mring.record_tick(
            &TickSnapshot {
                ts: 1212,
                dn_bps: 1000,
                up_bps: 200,
                clients: vec![client("192.168.1.20", 1200)],
                ..TickSnapshot::default()
            },
            None,
        ));
        let cur_10 = mring.snapshot_current().unwrap();
        assert_eq!(cur_10.ts, 1210);
        assert_eq!(cur_10.bucket_sec, 10);

        // 3. Mixed-bucket weighted merge (60s @ 100 B/s + 10s @ 800 B/s) -> (60*100 + 10*800)/70 = 200 B/s
        let f60 = MinuteSnapshot {
            ts: 1200,
            bucket_sec: 60,
            samples: 30,
            dn_bps: 100,
            up_bps: 20,
            clients: vec![client("192.168.1.10", 100)],
            apps: vec![SliceApp {
                app: "Web".to_string(),
                class: "web".to_string(),
                total_bps: 100,
            }],
            flows: vec![flow("192.168.1.10", "a.example", 100, 6000)],
            total_clients: 1,
            total_apps: 1,
            total_flows: 1,
            latency: None,
        };
        let f10 = MinuteSnapshot {
            ts: 1260,
            bucket_sec: 10,
            samples: 5,
            dn_bps: 800,
            up_bps: 160,
            clients: vec![client("192.168.1.10", 800)],
            apps: vec![SliceApp {
                app: "Web".to_string(),
                class: "web".to_string(),
                total_bps: 800,
            }],
            flows: vec![flow("192.168.1.10", "a.example", 800, 8000)],
            total_clients: 1,
            total_apps: 1,
            total_flows: 1,
            latency: None,
        };
        let merged_near_10 = merge_minute_snapshots(&[f60.clone(), f10.clone()], 1264, 20);
        assert_eq!(merged_near_10.dn_bps, 200);
        assert_eq!(merged_near_10.up_bps, 40);
        assert_eq!(merged_near_10.clients[0].dn_bps, 200);
        assert_eq!(merged_near_10.apps[0].total_bps, 200);
        assert_eq!(merged_near_10.ts, 1260);
        assert_eq!(merged_near_10.bucket_sec, 10);

        let merged_near_60 = merge_minute_snapshots(&[f60, f10], 1220, 20);
        assert_eq!(merged_near_60.dn_bps, 200);
        assert_eq!(merged_near_60.ts, 1200);
        assert_eq!(merged_near_60.bucket_sec, 60);

        // 4. Verify top-level bucket_sec and RetentionMeta fields across all response paths
        let dir = test_dir("response-bucket-sec");
        let dns_log = PersistentRingLog::open(
            dir.join("dns-tmp.jsonl"),
            dir.join("dns-flash.jsonl"),
            100,
        );
        let flow_log = PersistentRingLog::open(
            dir.join("flow-tmp.jsonl"),
            dir.join("flow-flash.jsonl"),
            100,
        );
        let mut sring = VecDeque::new();
        record_tick_snapshot(
            &mut sring,
            TickSnapshot {
                ts: 5000,
                dn_bps: 100,
                clients: vec![client("192.168.1.10", 100)],
                ..TickSnapshot::default()
            },
        );
        let mut ring10 = MinuteSliceRing::with_bucket(2 * 360, 20, 10);
        ring10.record_tick(
            &TickSnapshot {
                ts: 4002,
                dn_bps: 200,
                clients: vec![client("192.168.1.10", 200)],
                ..TickSnapshot::default()
            },
            None,
        );
        let r2s = query_snapshot_slice_with_minute(
            &sring,
            Some(&ring10),
            None,
            0,
            &flow_log,
            &dns_log,
            5000,
            10,
            None,
        );
        assert_eq!(r2s["source"], "snapshot_2s");
        assert_eq!(r2s["bucket_sec"], 2);
        assert_eq!(r2s["retention"]["snapshot_2s_minutes"], 5);
        assert_eq!(r2s["retention"]["bucket_sec"], 10);
        assert_eq!(r2s["retention"]["minute_hours"], 2);

        let r10 = query_snapshot_slice_with_minute(
            &sring,
            Some(&ring10),
            None,
            0,
            &flow_log,
            &dns_log,
            4005,
            5,
            None,
        );
        assert_eq!(r10["source"], "minute_ring_1m");
        assert_eq!(r10["bucket_sec"], 10);
        assert_eq!(r10["retention"]["bucket_sec"], 10);

        let rhist = query_snapshot_slice_with_minute(
            &sring,
            Some(&ring10),
            None,
            0,
            &flow_log,
            &dns_log,
            2000,
            10,
            None,
        );
        assert_eq!(rhist["source"], "history_window");
        assert_eq!(rhist["bucket_sec"], 0);
        assert_eq!(rhist["retention"]["snapshot_2s_minutes"], 5);
        assert_eq!(rhist["retention"]["bucket_sec"], 10);
        let _ = fs::remove_dir_all(dir);
    }
}
