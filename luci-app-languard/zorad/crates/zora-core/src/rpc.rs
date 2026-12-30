//! All 18 strictly read-only M1 RPC handlers, `ZoraDispatcher`, and trait
//! implementations for `zora_ubus::UbusHandler` and `zora_api::RpcDispatcher`.
//!
//! STRICT M1 INVARIANT: No handler in this module ever writes to `/etc/zora/*`,
//! `/tmp/zora-*`, `nftables`, `uci`, `dnsmasq`, or `honk`.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::Ipv6Addr;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::process::Command;
use tokio::time::{timeout, Duration};
use tracing::{debug, info, warn};
use zora_api::{RpcDispatchError, RpcDispatcher};
use zora_ebpf::{DnsSample, EbpfRuntime, EbpfStatsSnapshot};
use zora_geoip::GeoIpManager;
use zora_ubus::{MethodSpec, UbusHandler, UbusInvokeError};

use crate::honk::{HonkClient, ProxyEngineInfo};
use crate::netlink;
use crate::params::{param_bool, param_csv, param_i64, param_str, param_usize};
use crate::ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};
use crate::snapshot::SnapshotHub;
use crate::state::{
    adaptive_memory_limits_kb, de_bool_or_false, de_dev_4way_map,
    de_opt_bool, de_opt_map, de_opt_string,
    de_string_or_default, de_u64_lenient, de_u64_map_or_empty, de_vec_or_empty, collect_lan_devs,
    detect_wan_dev, detect_wan_devs, extract_ep_ip, format_local_day, format_local_hour,
    is_excluded_lan_dev, is_private_or_special_ip, is_private_or_special_ipv6,
    list_sys_net_dev_states, list_sys_net_devs, local_day_start_ts, local_tm,
    memory_pressure_label_for_limits, normalize_mac, now_unix_secs, parse_day_ts, parse_wg_ini,
    pid_alive, proc_find_pid_by_cmdline, proc_find_pid_by_name, read_arp_entries,
    read_conntrack_entries, read_conntrack_stat, read_dhcp_leases, read_gateway_static,
    read_global_ipv6, read_ifindex_name_map, read_json_typed, read_loadavg, read_meminfo,
    read_proc_self_memory_kb, read_storage_policy_for_mem, read_string_bounded, read_sys_br_ports,
    read_sys_net_attr, read_temp_c, read_trimmed, read_u64_file, read_uci_option,
    read_uci_section_exists, read_uci_static_hosts, read_uptime_secs, read_wg_uapi_socket,
    scan_procs, snapshot_2s_cap, statvfs_storage, udp_port_listening, JsonFileCache, MaybeObj,
    MemoryCredibility,
    ProcEntry, SummaryCache, TelemetryTruncation, TrafficLiveSlim, TrafficRamState,
};
use crate::write_util::{append_evlog, read_json_object_fresh, write_json_atomic};
use crate::wal::{
    WalConfig, WalDnsSample, WalIpSample, WalStatus, WalStore, WAL_COMPACT_BYTES,
};
use crate::{is_allowed_external, is_write_method, ubus_method_specs};

/// How long a 1s sampling demand stays active after the last subscriber request.
pub(crate) const LIVE_1S_DEMAND_TTL_MS: u64 = 15_000;

/// Runtime path configuration for [`ZoraDispatcher`]. All paths are strictly read-only in M1
/// except the isolated tmpfs WAL directory (`wal_dir`).
#[derive(Debug, Clone)]
pub struct ZoraConfig {
    pub state_dir: PathBuf,
    pub tmp_dir: PathBuf,
    pub wal_dir: PathBuf,
    pub wal_flush_secs: u64,
    pub leases_path: PathBuf,
    pub dhcp_uci_path: PathBuf,
    pub arp_path: PathBuf,
    pub conntrack_path: PathBuf,
    pub wg_conf_path: PathBuf,
    pub wg_sb_conf_path: PathBuf,
    pub wg_sock_path: PathBuf,
    pub rule_file: PathBuf,
    pub watch_pid_file: PathBuf,
    pub daemon_timers_file: PathBuf,
    pub dispatcher_uc_path: PathBuf,
    pub uci_dir: PathBuf,
    pub run_nft_selfcheck: bool,
    /// When `true` (`--read-only`), all mutating write RPCs reject cleanly with 403/permission-denied.
    pub read_only: bool,
}

impl Default for ZoraConfig {
    fn default() -> Self {
        Self {
            state_dir: PathBuf::from("/etc/zora"),
            tmp_dir: PathBuf::from("/tmp"),
            wal_dir: PathBuf::from("/tmp/zora-v4-wal"),
            wal_flush_secs: 120,
            leases_path: PathBuf::from("/tmp/dhcp.leases"),
            dhcp_uci_path: PathBuf::from("/etc/config/dhcp"),
            arp_path: PathBuf::from("/proc/net/arp"),
            conntrack_path: PathBuf::from("/proc/net/nf_conntrack"),
            wg_conf_path: PathBuf::from("/etc/wg-home/wg0.conf"),
            wg_sb_conf_path: PathBuf::from("/etc/wg-home/config.json"),
            wg_sock_path: PathBuf::from("/var/run/wireguard/wg0.sock"),
            rule_file: PathBuf::from("/usr/share/nftables.d/ruleset-post/90-zora-block.nft"),
            watch_pid_file: PathBuf::from("/var/run/zora-watch.pid"),
            daemon_timers_file: PathBuf::from("/var/run/zora-daemon.timers"),
            dispatcher_uc_path: PathBuf::from("/usr/share/ucode/luci/dispatcher.uc"),
            uci_dir: PathBuf::from("/etc/config"),
            run_nft_selfcheck: true,
            read_only: false,
        }
    }
}

/// Core M1 read-only RPC dispatcher serving both `zora-ubus` (`zora.v4`) and `zora-api` (`:9530`).
pub struct ZoraDispatcher {
    pub(crate) cfg: ZoraConfig,
    pub(crate) cache: JsonFileCache,
    pub(crate) summaries: SummaryCache,
    pub(crate) honk: HonkClient,
    pub(crate) geoip: Arc<GeoIpManager>,
    pub(crate) ebpf: Arc<EbpfRuntime>,
    pub(crate) wal: WalStore,
    pub(crate) snapshots: SnapshotHub,
    pub(crate) flow_rates: FlowRateTracker,
    pub(crate) flow_rates_2s: Mutex<HashMap<String, FlowRate2s>>,
    pub(crate) stun_cache: Mutex<Option<(Instant, Value)>>,
    pub(crate) update_cache: Mutex<Option<(Instant, Value)>>,
    pub(crate) cpu_prev: Mutex<Option<(u64, u64, f64)>>,
    pub(crate) scheduler_running: Arc<AtomicBool>,
    pub(crate) logread_alive: Arc<AtomicBool>,
    pub(crate) autodirect_inflight: Arc<AtomicBool>,
    pub(crate) final_watch_mem: Mutex<FinalWatchMem>,
    pub(crate) dns_log: Arc<Mutex<PersistentRingLog<DnsLogEntry>>>,
    pub(crate) flow_log: Arc<Mutex<PersistentRingLog<FlowLogEntry>>>,
    pub(crate) active_flows_meta: Mutex<HashMap<String, ActiveFlowMeta>>,
    pub snapshot_ring: Arc<Mutex<VecDeque<crate::timeslice::TickSnapshot>>>,
    pub(crate) snapshot_2s_cap: AtomicUsize,
    pub(crate) minute_slice_ring: Arc<Mutex<crate::timeslice::MinuteSliceRing>>,
    pub(crate) blocked_domains_cache: Mutex<BlockedDomainsCache>,
    pub(crate) dnshits_mem: Mutex<DnsHitsMem>,
    pub(crate) honk_pending_mem: Mutex<HashMap<String, HonkPendingFlow>>,
    pub(crate) last_watermark_evict_ts: AtomicU64,
    pub(crate) last_timeslice_archive_ts: AtomicU64,
    pub(crate) honk_pending_legacy_cleaned: AtomicBool,
    /// Pure-RAM honkpoll state: seen/ct/wan baselines + live rates/ring.
    pub(crate) traffic_ram: Mutex<TrafficRamState>,
    /// Long-term SQLite WAL history engine (None in --read-only when no DB exists).
    pub(crate) history_db: Arc<Mutex<Option<crate::history_db::HistoryDb>>>,
    /// Monotonic epoch seconds of the last history.db batched checkpoint.
    pub(crate) last_history_db_flush_ts: AtomicU64,
    /// Async serializer preventing overlapping `rpc_honkpoll` executions from racing on RAM baselines.
    pub(crate) honkpoll_lock: tokio::sync::Mutex<()>,
    /// Monotonic milliseconds of the last active 1s live-sampling demand.
    pub(crate) last_1s_demand_ms: AtomicU64,
    /// Monotonic anchor for sub-second sample dt and demand TTL math.
    pub(crate) started_at: Instant,
}

impl ZoraDispatcher {
    pub fn new(cfg: ZoraConfig, geoip: Arc<GeoIpManager>, ebpf: Arc<EbpfRuntime>) -> Self {
        let cache = JsonFileCache::new();
        let summaries = SummaryCache::new();
        let honk = HonkClient::new(cfg.state_dir.clone(), cfg.tmp_dir.clone(), cache.clone());
        let (wal, replay) = WalStore::open(WalConfig {
            dir: cfg.wal_dir.clone(),
            flush_secs: cfg.wal_flush_secs,
            compact_bytes: WAL_COMPACT_BYTES,
        });
        let restored_dns = replay.dns_entries.len();
        for rec in replay.dns_entries {
            ebpf.restore_dns_sample(DnsSample {
                ip: rec.ip,
                host: rec.host,
                cnames: rec.cnames,
                ts: rec.ts,
                ifindex: rec.ifindex,
            });
        }
        if replay.recovered_records > 0 || replay.truncated_tail_bytes > 0 {
            info!(
                dir = %cfg.wal_dir.display(),
                recovered_records = replay.recovered_records,
                restored_dns,
                truncated_tail_bytes = replay.truncated_tail_bytes,
                "replayed crash-safe Delta WAL on startup"
            );
        }
        let mem_mb = read_meminfo().total_mb;
        let sp = read_storage_policy_for_mem(&cfg.state_dir, mem_mb);
        let dns_log = Arc::new(Mutex::new(PersistentRingLog::open(
            cfg.tmp_dir.join("zora-dns-log.jsonl"),
            cfg.state_dir.join("dns-log.jsonl"),
            sp.dns_log_max_rows as usize,
        )));
        let flow_log = Arc::new(Mutex::new(PersistentRingLog::open(
            cfg.tmp_dir.join("zora-flow-log.jsonl"),
            cfg.state_dir.join("flow-log.jsonl"),
            sp.flow_log_max_rows as usize,
        )));
        let snap_2s_cap = snapshot_2s_cap(sp.timeslice_2s_minutes);
        let minute_slice_ring = Arc::new(Mutex::new(
            crate::timeslice::MinuteSliceRing::load_tmpfs_with_bucket(
                &cfg.tmp_dir.join("zora-timeslice-1m.json"),
                crate::timeslice::effective_minute_ring_cap_for_bucket(
                    sp.timeslice_1m_hours as u32,
                    sp.timeslice_archive_days as u32,
                    sp.timeslice_bucket_sec,
                ),
                sp.timeslice_1m_max_flows as usize,
                sp.timeslice_bucket_sec,
            ),
        ));
        let mut traffic_ram = TrafficRamState::default();
        let now_sec = now_unix_secs();
        if let Some(live) =
            read_json_typed::<TrafficLiveSlim>(&cfg.tmp_dir.join("zora-traffic-live.json"))
                .and_then(|l| l.normalize_fresh_seed(now_sec))
        {
            traffic_ram.live = live;
        }
        let mut history_db = None;
        let history_path = cfg.state_dir.join(crate::history_db::HISTORY_DB_FILE);
        if !cfg.read_only {
            match crate::history_db::HistoryDb::open_writable(&history_path) {
                Ok(mut db) => {
                    if let Err(e) = db.import_json_if_needed(&cfg.state_dir, &cfg.tmp_dir, now_sec)
                    {
                        warn!(error = %e, "history.db JSON import failed");
                    }
                    history_db = Some(db);
                }
                Err(e) => warn!(error = %e, "history.db open failed"),
            }
        } else if history_path.is_file() {
            history_db = crate::history_db::HistoryDb::open_read_only_existing(&history_path);
        }
        Self {
            cfg,
            cache,
            summaries,
            honk,
            geoip,
            ebpf,
            wal,
            snapshots: SnapshotHub::new(),
            flow_rates: FlowRateTracker::default(),
            flow_rates_2s: Mutex::new(HashMap::new()),
            stun_cache: Mutex::new(None),
            update_cache: Mutex::new(None),
            cpu_prev: Mutex::new(None),
            scheduler_running: Arc::new(AtomicBool::new(false)),
            logread_alive: Arc::new(AtomicBool::new(false)),
            autodirect_inflight: Arc::new(AtomicBool::new(false)),
            final_watch_mem: Mutex::new(FinalWatchMem::default()),
            dns_log,
            flow_log,
            active_flows_meta: Mutex::new(HashMap::new()),
            snapshot_ring: Arc::new(Mutex::new(VecDeque::with_capacity(snap_2s_cap.min(256)))),
            snapshot_2s_cap: AtomicUsize::new(snap_2s_cap),
            minute_slice_ring,
            blocked_domains_cache: Mutex::new(BlockedDomainsCache::default()),
            dnshits_mem: Mutex::new(DnsHitsMem::default()),
            honk_pending_mem: Mutex::new(HashMap::new()),
            last_watermark_evict_ts: AtomicU64::new(0),
            last_timeslice_archive_ts: AtomicU64::new(0),
            honk_pending_legacy_cleaned: AtomicBool::new(false),
            traffic_ram: Mutex::new(traffic_ram),
            history_db: Arc::new(Mutex::new(history_db)),
            last_history_db_flush_ts: AtomicU64::new(now_sec),
            honkpoll_lock: tokio::sync::Mutex::new(()),
            last_1s_demand_ms: AtomicU64::new(0),
            started_at: Instant::now(),
        }
    }

    pub fn with_defaults(geoip: Arc<GeoIpManager>, ebpf: Arc<EbpfRuntime>) -> Self {
        Self::new(ZoraConfig::default(), geoip, ebpf)
    }

    /// Returns `true` while the in-process writable Tokio background scheduler loop is active.
    pub fn scheduler_running(&self) -> bool {
        self.scheduler_running.load(Ordering::Acquire)
    }

    /// Returns `true` while the in-process `logread -f` brute-force watcher child is alive.
    pub fn logread_alive(&self) -> bool {
        self.logread_alive.load(Ordering::Acquire)
    }

    /// Monotonic milliseconds since this dispatcher was constructed (never wall-clock jitter).
    pub(crate) fn mono_ms(&self) -> u64 {
        self.started_at.elapsed().as_millis().min(u64::MAX as u128) as u64
    }

    /// Mark an active 1s live-sampling demand at the current monotonic instant.
    pub(crate) fn note_1s_demand(&self) {
        self.note_1s_demand_at(self.mono_ms());
    }

    pub(crate) fn note_1s_demand_at(&self, now_ms: u64) {
        self.last_1s_demand_ms.store(now_ms.max(1), Ordering::Release);
    }

    pub(crate) fn is_1s_demand_active(&self) -> bool {
        self.is_1s_demand_active_at(self.mono_ms())
    }

    pub(crate) fn is_1s_demand_active_at(&self, now_ms: u64) -> bool {
        let last = self.last_1s_demand_ms.load(Ordering::Acquire);
        last > 0 && now_ms.saturating_sub(last) <= LIVE_1S_DEMAND_TTL_MS
    }

    /// Actual scheduler sample cadence at a given monotonic instant: 1s while demanded, else 2s.
    #[cfg(test)]
    pub(crate) fn active_live_sample_sec_at(&self, now_ms: u64) -> u64 {
        if self.is_1s_demand_active_at(now_ms) {
            1
        } else {
            2
        }
    }

    /// Actual scheduler sample cadence right now: 1s while a subscriber demands it, else 2s.
    pub(crate) fn active_live_sample_sec(&self) -> u64 {
        if self.is_1s_demand_active() {
            1
        } else {
            2
        }
    }

    /// Return the authoritative live traffic snapshot from RAM (lazy-seeding from an existing
    /// tmpfs snapshot only when RAM has never been populated, e.g. offline tests or a fresh boot).
    pub(crate) fn current_live_traffic(&self) -> TrafficLiveSlim {
        let disk_path = self.tmp_path("zora-traffic-live.json");
        let mut ram = self
            .traffic_ram
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if ram.live.ts == 0
            && ram.live.bps.is_empty()
            && ram.live.conns.is_empty()
            && ram.live.ring.is_empty()
        {
            if let Some(live) = read_json_typed::<TrafficLiveSlim>(&disk_path)
                .and_then(|l| l.normalize_fresh_seed(now_unix_secs()))
            {
                ram.live = live;
            }
        }
        ram.live.clone()
    }

    /// Flush the current in-RAM live traffic snapshot to `/tmp/zora-traffic-live.json`
    /// for external inspectors. Throttling is enforced by callers; this method always writes.
    pub(crate) fn flush_live_traffic_snapshot(&self) -> bool {
        if self.cfg.read_only {
            return false;
        }
        let path = self.tmp_path("zora-traffic-live.json");
        let doc = {
            let ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if ram.live.ts == 0
                && ram.live.bps.is_empty()
                && ram.live.conns.is_empty()
                && ram.live.ring.is_empty()
            {
                return false;
            }
            serde_json::to_value(&ram.live).unwrap_or(Value::Null)
        };
        if write_json_atomic(&path, &doc, 0o644).is_ok() {
            self.cache.invalidate(&path);
            let now_ms = self.mono_ms();
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            ram.last_live_snapshot_write_ms = now_ms;
            true
        } else {
            false
        }
    }

    /// Replace the in-RAM capped-client set and mirror the live snapshot when it changed.
    pub(crate) fn replace_live_capped_set(
        &self,
        capped: &std::collections::BTreeSet<String>,
    ) -> bool {
        let _ = self.current_live_traffic();
        let new_map: HashMap<String, bool> =
            capped.iter().map(|ip| (ip.clone(), true)).collect();
        let changed = {
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if ram.live.capped == new_map {
                false
            } else {
                ram.live.capped = new_map;
                ram.generation = ram.generation.wrapping_add(1);
                true
            }
        };
        if changed {
            self.flush_live_traffic_snapshot();
        }
        changed
    }

    pub(crate) fn clear_live_capped_ip(&self, ip: &str) {
        let _ = self.current_live_traffic();
        let removed = {
            let mut ram = self
                .traffic_ram
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let removed = ram.live.capped.remove(ip).is_some();
            if removed {
                ram.generation = ram.generation.wrapping_add(1);
            }
            removed
        };
        if removed {
            self.flush_live_traffic_snapshot();
        }
    }

    /// Reset pure-RAM traffic state (used by `trafficreset`).
    pub(crate) fn reset_traffic_ram_state(&self) {
        let mut ram = self
            .traffic_ram
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        ram.seen.clear();
        ram.ct.clear();
        ram.wan = None;
        ram.live = TrafficLiveSlim::default();
        ram.last_sample_ms = None;
        ram.last_live_snapshot_write_ms = 0;
        ram.generation = ram.generation.wrapping_add(1);
        ram.reset_epoch = ram.reset_epoch.wrapping_add(1);
        drop(ram);
        self.flow_rates_2s
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.honk_pending_mem
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    /// True when the SQLite history engine is available (writable, or read-only existing DB).
    pub(crate) fn history_db_active(&self) -> bool {
        self.history_db
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false)
    }

    /// Effective app hourly retention: lifted to 90 days when SQLite history is active.
    pub(crate) fn app_hourly_keep_days(&self, app_days: u64) -> usize {
        crate::state::app_hourly_keep_days_with_sqlite(app_days, self.history_db_active())
    }

    /// Flush pending telemetry to SQLite in one batched transaction (unit-test sync helper).
    #[cfg(test)]
    pub(crate) fn flush_history_db(&self, now: u64, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let last = self.last_history_db_flush_ts.load(Ordering::Acquire);
        if !force && last > 0 && now.saturating_sub(last) < 900 {
            return;
        }
        let policy = crate::state::read_storage_policy(&self.cfg.state_dir);
        let mut guard = self
            .history_db
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(db) = guard.as_mut() {
            match db.flush_checkpoint(&self.cfg.state_dir, &self.cfg.tmp_dir, now, &policy, force) {
                Ok(()) => {
                    self.last_history_db_flush_ts
                        .store(now.max(1), Ordering::Release);
                }
                Err(e) => warn!(error = %e, "history.db checkpoint failed"),
            }
        }
    }

    /// Offload batched SQLite checkpoint (and shutdown TRUNCATE + incremental_vacuum)
    /// to Tokio's blocking pool so the 2-thread async worker pool never stalls.
    pub(crate) async fn flush_history_db_async(&self, now: u64, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let last = self.last_history_db_flush_ts.load(Ordering::Acquire);
        if !force && last > 0 && now.saturating_sub(last) < 900 {
            return;
        }
        let db_arc = Arc::clone(&self.history_db);
        let state_dir = self.cfg.state_dir.clone();
        let tmp_dir = self.cfg.tmp_dir.clone();
        let res = tokio::task::spawn_blocking(move || {
            let policy = crate::state::read_storage_policy(&state_dir);
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                db.flush_checkpoint(&state_dir, &tmp_dir, now, &policy, force)
                    .map(|()| true)
            } else {
                Ok(false)
            }
        })
        .await;
        match res {
            Ok(Ok(true)) => {
                self.last_history_db_flush_ts
                    .store(now.max(1), Ordering::Release);
            }
            Ok(Ok(false)) => {}
            Ok(Err(e)) => warn!(error = %e, "history.db checkpoint failed"),
            Err(e) => warn!(error = %e, "history.db checkpoint blocking task failed"),
        }
    }

    /// Offload SQLite retention pruning + incremental_vacuum to Tokio's blocking pool.
    pub(crate) async fn apply_history_db_retention_async(
        &self,
        now: u64,
        policy: crate::state::StoragePolicy,
    ) {
        if self.cfg.read_only {
            return;
        }
        let db_arc = Arc::clone(&self.history_db);
        let res = tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                db.apply_retention(now, &policy)
            } else {
                Ok(())
            }
        })
        .await;
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => warn!(error = %e, "history.db retention failed"),
            Err(e) => warn!(error = %e, "history.db retention blocking task failed"),
        }
    }

    /// Offload SQLite table clear + WAL TRUNCATE + VACUUM to Tokio's blocking pool.
    pub(crate) async fn clear_history_db_target_async(&self, target: &str) -> u64 {
        if self.cfg.read_only {
            return 0;
        }
        let db_arc = Arc::clone(&self.history_db);
        let target = target.to_string();
        match tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                db.clear_target(&target).unwrap_or(0)
            } else {
                0
            }
        })
        .await
        {
            Ok(freed) => freed,
            Err(e) => {
                warn!(error = %e, "history.db clear blocking task failed");
                0
            }
        }
    }

    pub(crate) fn history_delete_app(&self, name: &str) {
        if self.cfg.read_only || name.is_empty() {
            return;
        }
        let mut guard = self
            .history_db
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(db) = guard.as_mut() {
            if let Err(e) = db.delete_app(name) {
                warn!(error = %e, app = name, "history.db delete_app failed");
            }
        }
    }

    pub(crate) fn history_rename_app(&self, old: &str, new: &str) {
        if self.cfg.read_only || old.is_empty() || new.is_empty() || old == new {
            return;
        }
        let mut guard = self
            .history_db
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(db) = guard.as_mut() {
            if let Err(e) = db.rename_app(old, new) {
                warn!(error = %e, old, new, "history.db rename_app failed");
            }
        }
    }

    /// Load the hot JSON ledger and seamlessly merge SQLite historical days/ranges without
    /// double-counting overlapping day/hour/row keys (JSON/hot wins for each exact key).
    pub(crate) fn load_ledger_merged_range(
        &self,
        today: &str,
        start_day: Option<&str>,
        end_day: Option<&str>,
    ) -> crate::app_ledger::AppLedgerDoc {
        let (mut ledger, _) = crate::app_ledger::load_ledger(
            &self.tmp_path("zora-appstats.json"),
            &self.state_path("appstats.json"),
            &self.tmp_path("zora-devapps.json"),
            &self.state_path("devapps.json"),
            today,
        );
        if let Some(mem) =
            crate::scheduler::appstats_memory_ledger(&self.cfg.state_dir, &self.cfg.tmp_dir)
        {
            crate::history_db::merge_hot_ledger(&mut ledger, mem);
        }
        let guard = self
            .history_db
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(db) = guard.as_ref() {
            let db_doc = db.load_app_ledger_range(start_day, end_day);
            crate::history_db::merge_ledger_history(&mut ledger, db_doc);
        }
        ledger
    }

    pub(crate) fn history_db_distinct_days(&self) -> Vec<String> {
        let guard = self
            .history_db
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .as_ref()
            .map(|db| db.distinct_app_days())
            .unwrap_or_default()
    }

    /// Synchronously flush dirty kernel eBPF IP counters and DNS samples to the Delta WAL.
    pub fn flush_wal_sync(&self, reason: &str) -> usize {
        let stats = self.ebpf.stats();
        let (ips, dns) = self.collect_wal_samples_from(&stats);
        match self.wal.flush_if_dirty(&ips, &dns, reason) {
            Ok(n) => n,
            Err(err) => {
                warn!(reason, error = %err, "WAL flush failed");
                0
            }
        }
    }

    /// Compute pending dirty deltas and return current WAL operational status.
    pub fn wal_status(&self) -> WalStatus {
        let stats = self.ebpf.stats();
        self.wal_status_with_stats(&stats)
    }

    /// Evaluate adaptive daemon memory watermarks (`state::adaptive_memory_limits_kb()`).
    /// When VmRSS exceeds the adaptive soft watermark (160 MiB on 2 GB RAM, 96 MiB on 256–1024 MB),
    /// flushes dirty WAL deltas and evicts non-essential read caches with cooldown protection
    /// (120s soft / 60s hard, preserving the hot compact `blocked_domains_cache` until the
    /// adaptive hard watermark to prevent evict->reload->evict thrashing) without ever dropping
    /// live eBPF telemetry or WAL state. Emits `evlog` only when actual eviction runs.
    pub fn enforce_memory_watermark(&self) -> MemoryCredibility {
        let (rss_kb, _) = read_proc_self_memory_kb();
        let _ = self.enforce_memory_watermark_for_rss(rss_kb, now_unix_secs());
        let stats = self.ebpf.stats();
        let wal_st = self.wal_status_with_stats(&stats);
        self.build_memory_credibility(&stats, &wal_st)
    }

    /// Adaptive watermark enforcement parameterized by `(rss_kb, now_sec)` using host
    /// MemTotal-scaled limits from [`adaptive_memory_limits_kb`]. Returns `true` only when
    /// eviction ran, `false` when below soft limit or in cooldown.
    pub(crate) fn enforce_memory_watermark_for_rss(&self, rss_kb: u64, now_sec: u64) -> bool {
        let (soft_limit_kb, hard_limit_kb) = adaptive_memory_limits_kb();
        self.enforce_memory_watermark_for_limits(rss_kb, soft_limit_kb, hard_limit_kb, now_sec)
    }

    /// Deterministic core watermark enforcement logic parameterized by
    /// `(rss_kb, soft_limit_kb, hard_limit_kb, now_sec)`. Returns `true` when eviction ran,
    /// `false` when below `soft_limit_kb` or within cooldown.
    pub(crate) fn enforce_memory_watermark_for_limits(
        &self,
        rss_kb: u64,
        soft_limit_kb: u64,
        hard_limit_kb: u64,
        now_sec: u64,
    ) -> bool {
        const SOFT_WATERMARK_COOLDOWN_SECS: u64 = 120;
        const HARD_WATERMARK_COOLDOWN_SECS: u64 = 60;

        if rss_kb <= soft_limit_kb {
            return false;
        }
        let hard = rss_kb > hard_limit_kb;
        let cooldown = if hard {
            HARD_WATERMARK_COOLDOWN_SECS
        } else {
            SOFT_WATERMARK_COOLDOWN_SECS
        };
        let prev_ts = self.last_watermark_evict_ts.load(Ordering::Acquire);
        if prev_ts > 0 && now_sec.saturating_sub(prev_ts) < cooldown {
            debug!(
                rss_kb,
                soft_limit_kb,
                hard_limit_kb,
                hard,
                cooldown_secs = cooldown,
                "adaptive memory watermark eviction skipped within cooldown"
            );
            return false;
        }
        self.last_watermark_evict_ts
            .store(now_sec.max(1), Ordering::Release);

        let flushed = self.flush_wal_sync(if hard {
            "memory_hard_watermark"
        } else {
            "memory_soft_watermark"
        });
        self.cache.clear();
        self.snapshots.clear();
        self.honk.clear_pool();
        {
            let mut g = self.stun_cache.lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        {
            let mut g = self.update_cache.lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        // Only evict the hot compact blocked-domains cache under hard memory pressure;
        // evicting it at the soft watermark causes immediate 2s reload thrashing on `honkpoll`.
        if hard {
            let mut g = self
                .blocked_domains_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            g.stat_key = None;
            g.snapshot = Arc::new(BlockedDomainsSnapshot::default());
            {
                let mut ring = self
                    .snapshot_ring
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                crate::timeslice::resize_snapshot_ring(
                    &mut ring,
                    crate::timeslice::SNAPSHOT_RING_CAP,
                );
            }
        }
        let pressure = memory_pressure_label_for_limits(rss_kb, soft_limit_kb, hard_limit_kb);
        if !self.cfg.read_only {
            append_evlog(
                &self.cfg.tmp_dir,
                "warn",
                "watermark",
                &format!(
                    "zorad rss={}KB exceeded soft limit {}KB (hard={}KB, pressure={})",
                    rss_kb, soft_limit_kb, hard_limit_kb, pressure
                ),
            );
        }
        warn!(
            rss_kb,
            soft_limit_kb,
            hard_limit_kb,
            hard,
            flushed,
            "adaptive memory watermark exceeded; flushed WAL and cleared read caches"
        );
        true
    }

    fn collect_wal_samples_from(
        &self,
        stats: &EbpfStatsSnapshot,
    ) -> (Vec<WalIpSample>, Vec<WalDnsSample>) {
        let ips = stats
            .ip_counters
            .iter()
            .map(|c| WalIpSample {
                ip: c.ip.clone(),
                family: c.family,
                rx_bytes: c.rx_bytes,
                tx_bytes: c.tx_bytes,
                rx_pkts: c.rx_pkts,
                tx_pkts: c.tx_pkts,
            })
            .collect();
        let dns = self
            .ebpf
            .dns_snapshot(0)
            .into_iter()
            .map(|d| WalDnsSample {
                ip: d.ip,
                host: d.host,
                cnames: d.cnames,
                ts: d.ts,
                ifindex: d.ifindex,
            })
            .collect();
        (ips, dns)
    }

    fn wal_status_with_stats(&self, stats: &EbpfStatsSnapshot) -> WalStatus {
        let (ips, dns) = self.collect_wal_samples_from(stats);
        let _ = self.wal.compute_pending_deltas(&ips, &dns);
        self.wal.status()
    }

    fn build_memory_credibility(
        &self,
        stats: &EbpfStatsSnapshot,
        wal_st: &WalStatus,
    ) -> MemoryCredibility {
        let (rss_kb, hwm_kb) = read_proc_self_memory_kb();
        let (soft_limit_kb, hard_limit_kb) = adaptive_memory_limits_kb();
        MemoryCredibility {
            rss_kb,
            hwm_kb,
            soft_limit_kb,
            hard_limit_kb,
            pressure: memory_pressure_label_for_limits(rss_kb, soft_limit_kb, hard_limit_kb)
                .to_string(),
            ip_map_entries: stats.ip_map_entries,
            ip_map_capacity: stats.ip_map_capacity,
            dns_events_dropped: stats.dns_events_dropped,
            wal_pending_deltas: wal_st.pending_deltas,
            wal_last_flush_ts: wal_st.last_flush_ts,
            truncated: TelemetryTruncation {
                ip_map: stats.ip_map_truncated || stats.ip_map_entries >= stats.ip_map_capacity,
                dns_ringbuf: stats.dns_events_dropped > 0,
            },
        }
    }

    /// Returns `zora_ubus::MethodSpec` definitions for all 18 M1 ubus methods.
    pub fn ubus_method_specs(&self) -> Vec<MethodSpec> {
        ubus_method_specs()
    }

    pub(crate) fn state_path(&self, name: &str) -> PathBuf {
        self.cfg.state_dir.join(name)
    }

    pub(crate) fn tmp_path(&self, name: &str) -> PathBuf {
        self.cfg.tmp_dir.join(name)
    }

    /// Returns hot tmpfs `zora-appstats.json` when present, falling back to flash `appstats.json`.
    pub(crate) fn appstats_read_path(&self) -> PathBuf {
        let tmp = self.tmp_path("zora-appstats.json");
        if tmp.exists() {
            tmp
        } else {
            self.state_path("appstats.json")
        }
    }

    /// Returns hot tmpfs `zora-login.log` when present and non-empty, falling back to flash `login.log`.
    pub(crate) fn login_log_read_path(&self) -> PathBuf {
        let tmp = self.tmp_path("zora-login.log");
        if fs::metadata(&tmp)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false)
        {
            tmp
        } else {
            self.state_path("login.log")
        }
    }

    /// Returns hot tmpfs `zora-final-seen.json` when present, falling back to flash `final_seen.json`.
    pub(crate) fn final_seen_read_path(&self) -> PathBuf {
        let tmp = self.tmp_path("zora-final-seen.json");
        if tmp.exists() {
            tmp
        } else {
            self.state_path("final_seen.json")
        }
    }

    pub(crate) fn invalidate_path(&self, path: &Path) {
        self.cache.invalidate(path);
        self.summaries.clear();
        self.snapshots.clear();
    }

    pub(crate) fn ensure_writable(&self, method: &str) -> Result<(), String> {
        if self.cfg.read_only {
            return Err(format!("daemon is running in --read-only mode; write RPC '{method}' rejected"));
        }
        Ok(())
    }

    pub(crate) fn current_version(&self) -> String {
        read_trimmed(&self.state_path("version"))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "3.10.1".to_string())
    }

    pub(crate) fn load_features(&self) -> Value {
        if let Some(doc) = self.cache.load(&self.state_path("features.json")) {
            if doc.is_object() {
                return (*doc).clone();
            }
        }
        json!({
            "profile": "full",
            "appid": true,
            "adblock": true,
            "presence": true,
            "dns_learn": true,
            "dns_radar": true,
            "wg": true,
            "qos": true
        })
    }

    pub(crate) fn feature_enabled(&self, feat: &Value, key: &str) -> bool {
        feat.get(key).and_then(|v| v.as_bool()).unwrap_or(true)
    }

    /// Core dispatch switch for all 68 strictly read-only RPCs (18 M1 + 50 M2).
    pub async fn dispatch_read_only(&self, method: &str, params: Value) -> Result<Value, String> {
        debug!(method, "dispatching read-only M1/M2 RPC");
        match method {
            // M1 Read-Only Core (18)
            "status" => Ok(self.rpc_status()),
            "capabilities" => Ok(self.rpc_capabilities().await),
            "syshealth" => Ok(self.rpc_syshealth().await),
            "ipv6get" => Ok(self.rpc_ipv6get()),
            "trafficlive" => Ok(self.rpc_trafficlive(&params).await),
            "liveflows" => Ok(self.rpc_liveflows(&params).await),
            "proxymap" => Ok(self.rpc_proxymap().await),
            "modules_snapshot" => Ok(self.rpc_modules_snapshot(&params).await),
            "devicetimeline" => Ok(self.rpc_devicetimeline()),
            "dashboard" => Ok(self.rpc_dashboard().await),
            "selfcheck" => Ok(self.rpc_selfcheck().await),
            "feedlist" => Ok(self.rpc_feedlist()),
            "feedpresets" => Ok(self.rpc_feedpresets()),
            "geoipstatus" => Ok(self.rpc_geoipstatus()),
            "wgget" => Ok(self.rpc_wgget().await),
            "tunnelsget" => Ok(self.rpc_tunnelsget().await),
            "list" => Ok(self.rpc_list(&params)),
            "ebpfstats" => Ok(self.rpc_ebpfstats()),
            // M2 Telemetry (8) — rpc_telemetry.rs / rpc.rs
            "trafficseries" => Ok(self.rpc_trafficseries(&params)),
            "trend" => Ok(self.rpc_trend()),
            "devicetraffic" => Ok(self.rpc_devicetraffic(&params)),
            "wanpulse" => Ok(self.rpc_wanpulse().await),
            "wanpulseseries" => Ok(self.rpc_wanpulseseries(&params).await),
            "proxyledger" => Ok(self.rpc_proxyledger(&params).await),
            "flows" => Ok(self.rpc_flows().await),
            "flowlog" => Ok(self.rpc_flowlog(&params)),
            "snapshotslice" => Ok(self.rpc_snapshotslice(&params).await),
            // M2 AppID (5) — rpc_appid.rs
            "applist" => Ok(self.rpc_applist()),
            "appstats" => Ok(self.rpc_appstats(&params)),
            "appendpoints" => Ok(self.rpc_appendpoints(&params)),
            "devapps" => Ok(self.rpc_devapps(&params)),
            "siglist" => Ok(self.rpc_siglist(&params)),
            // M2 Security / DNS / Ingress (8) — rpc_security.rs / rpc.rs
            "dnsradar" => Ok(self.rpc_dnsradar(&params)),
            "dnslog" => Ok(self.rpc_dnslog(&params)),
            "domainhits" => Ok(self.rpc_domainhits(&params)),
            "domainlist" => Ok(self.rpc_domainlist(&params)),
            "ingressradar" => Ok(self.rpc_ingressradar()),
            "iplist" => Ok(self.rpc_iplist(&params)),
            "blockaudit" => Ok(self.rpc_blockaudit(&params)),
            "loglist" => Ok(self.rpc_loglist(&params)),
            // M2 Policy / QoS / Access (13) — rpc_policy.rs
            "grouplist" => Ok(self.rpc_grouplist()),
            "schedlist" => Ok(self.rpc_schedlist()),
            "portlist" => Ok(self.rpc_portlist()),
            "portpresets" => Ok(self.rpc_portpresets()),
            "qoslist" => Ok(self.rpc_qoslist()),
            "gameqosget" => Ok(self.rpc_gameqosget().await),
            "tagview" => Ok(self.rpc_tagview().await),
            "wllist" => Ok(self.rpc_wllist()),
            "knownlist" => Ok(self.rpc_knownlist()),
            "proxylist" => Ok(self.rpc_proxylist()),
            "autoget" => Ok(self.rpc_autoget()),
            "autodirectview" => Ok(self.rpc_autodirectview().await),
            "autodirectstatus" => Ok(self.rpc_autodirectstatus().await),
            // M2 System / Storage / STUN / Update (15) — rpc_system.rs
            "storagestatus" => Ok(self.rpc_storagestatus()),
            "evloglist" => Ok(self.rpc_evloglist(&params)),
            "prefsget" => Ok(self.rpc_prefsget()),
            "featuresget" => Ok(self.rpc_featuresget()),
            "customiconsget" => Ok(self.rpc_customiconsget()),
            "iconsearch" => Ok(self.rpc_iconsearch(&params).await),
            "notifyget" => Ok(self.rpc_notifyget()),
            "alertcfgget" => Ok(self.rpc_alertcfgget()),
            "dailyreportpreview" => Ok(self.rpc_dailyreportpreview(&params).await),
            "exportconfig" => Ok(self.rpc_exportconfig()),
            "adguardstatus" => Ok(self.rpc_adguardstatus()),
            "stuncheck" => Ok(self.rpc_stuncheck().await),
            "updatecheck" => Ok(self.rpc_updatecheck(&params).await),
            "updatestatus" => Ok(self.rpc_updatestatus()),
            "wallpaperget" => Ok(self.rpc_wallpaperget()),
            _ => Err(format!("unknown or disabled RPC method: {method}")),
        }
    }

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
        let offset = param_usize(params, "offset", 0);
        let limit = param_usize(params, "limit", 50);
        let guard = self.flow_log.lock().unwrap_or_else(|e| e.into_inner());
        crate::ringlog::query_flow_log(&guard, &q, &client, &mode, &app, offset, limit)
    }

    /// Non-blocking read of the latest cached WAN pulse latency sample for 1m time-slice tagging.
    pub(crate) fn latest_wan_pulse_latency(&self) -> Option<crate::timeslice::SliceLatency> {
        let doc = self.cache.load(&self.tmp_path("zora-wan-pulse.json"))?;
        let latest = doc.get("latest")?;
        let sample_ts = val_u64(latest.get("ts"));
        let now = now_unix_secs();
        if sample_ts > 0 && now.abs_diff(sample_ts) > 120 {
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
        let pol = read_storage_policy_for_mem(&self.cfg.state_dir, read_meminfo().total_mb);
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

    /// Full M3 dispatch switch covering all 166 RPCs (68 read-only + 88 write + 10 internal).
    pub async fn dispatch_rpc(&self, method: &str, params: Value) -> Result<Value, String> {
        if crate::is_read_only_rpc(method) {
            return self.dispatch_read_only(method, params).await;
        }
        if self.cfg.read_only {
            return Err(format!(
                "daemon is running in --read-only mode; RPC '{method}' rejected"
            ));
        }
        debug!(method, "dispatching M3 write/internal RPC");
        // Keep synchronous handlers inline (zero allocation) and box async arms individually
        // so the dispatch_rpc future does not accumulate 50+ async sub-futures on the stack.
        match method {
            // M3A Config / Storage / Logs / Wallpaper / Update (sync)
            "prefsset" => Ok(self.rpc_prefsset(&params)),
            "customiconset" => Ok(self.rpc_customiconset(&params)),
            "deviceiconset" => Ok(self.rpc_deviceiconset(&params)),
            "rename" => Ok(self.rpc_rename(&params)),
            "knownadd" => Ok(self.rpc_knownadd(&params)),
            "evlogclear" => Ok(self.rpc_evlogclear()),
            "evlogdebug" => Ok(self.rpc_evlogdebug(&params)),
            "importconfig" => Ok(self.rpc_importconfig(&params)),
            "importfile" => Ok(self.rpc_importfile(&params)),
            "wallpaperupload" => Ok(self.rpc_wallpaperupload(&params)),
            // M3A Notify / Alerts / Auto-Ban / Trusted Proxies (sync)
            "notifyadd" => Ok(self.rpc_notifyadd(&params)),
            "notifydel" => Ok(self.rpc_notifydel(&params)),
            "notifytoggle" => Ok(self.rpc_notifytoggle(&params)),
            "notifyevents" => Ok(self.rpc_notifyevents(&params)),
            "notifychannelset" => Ok(self.rpc_notifychannelset(&params)),
            "alertcfgset" => Ok(self.rpc_alertcfgset(&params)),
            "autoset" => Ok(self.rpc_autoset(&params)),
            "proxydel" => Ok(self.rpc_proxydel(&params)),
            // M3A Proxy / WireGuard / GeoIP (sync)
            "proxybudgetset" => Ok(self.rpc_proxybudgetset(&params)),
            "proxyledgerprune" => Ok(self.rpc_proxyledgerprune(&params)),
            "wgrename" => Ok(self.rpc_wgrename(&params)),
            "geoipset" => Ok(self.rpc_geoipset(&params)),
            "geoipdel" => Ok(self.rpc_geoipdel(&params)),
            // M3A Apps / Feeds (sync)
            "appdel" => Ok(self.rpc_appdel(&params)),
            "appseed" => Ok(self.rpc_appseed()),
            "sigadd" => Ok(self.rpc_sigadd(&params)),
            "sigdel" => Ok(self.rpc_sigdel(&params)),
            "sigrestore" => Ok(self.rpc_sigrestore(&params)),
            "feedadd" => Ok(self.rpc_feedadd(&params)),
            "feedset" => Ok(self.rpc_feedset(&params)),
            // Internal-Only (sync)
            "logevent" => Ok(self.rpc_logevent(&params)),
            "exportfile" => Ok(self.rpc_exportfile()),
            _ => self.dispatch_write_or_internal_async(method, params).await,
        }
    }

    /// Individually boxes each async M3 write/internal handler to keep per-call stack usage tiny.
    fn dispatch_write_or_internal_async<'a>(
        &'a self,
        method: &'a str,
        params: Value,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>>
    {
        match method {
            // M3A async
            "featuresset" => Box::pin(async move { Ok(self.rpc_featuresset(&params).await) }),
            "storageclean" => Box::pin(async move { Ok(self.rpc_storageclean(&params).await) }),
            "storagepolicyset" => Box::pin(async move { Ok(self.rpc_storagepolicyset(&params).await) }),
            "trafficreset" => Box::pin(async move { Ok(self.rpc_trafficreset().await) }),
            "wallpaperrefresh" => Box::pin(async move { Ok(self.rpc_wallpaperrefresh(&params).await) }),
            "updateapply" => Box::pin(async move { Ok(self.rpc_updateapply(&params).await) }),
            "notifytest" => Box::pin(async move { Ok(self.rpc_notifytest(&params).await) }),
            "dailyreporttest" => Box::pin(async move { Ok(self.rpc_dailyreporttest().await) }),
            "proxyadd" => Box::pin(async move { Ok(self.rpc_proxyadd(&params).await) }),
            "proxyselect" => Box::pin(async move { Ok(self.rpc_proxyselect(&params).await) }),
            "autodirectact" => Box::pin(async move { Ok(self.rpc_autodirectact(&params).await) }),
            "wgadd" => Box::pin(async move { Ok(self.rpc_wgadd(&params).await) }),
            "wgdel" => Box::pin(async move { Ok(self.rpc_wgdel(&params).await) }),
            "wgpeerips" => Box::pin(async move { Ok(self.rpc_wgpeerips(&params).await) }),
            "wgset" => Box::pin(async move { Ok(self.rpc_wgset(&params).await) }),
            "wgservice" => Box::pin(async move { Ok(self.rpc_wgservice(&params).await) }),
            "geoipdownload" => Box::pin(async move { Ok(self.rpc_geoipdownload(&params).await) }),
            "scan" => Box::pin(async move { Ok(self.rpc_scan().await) }),
            "feeddel" => Box::pin(async move { Ok(self.rpc_feeddel(&params).await) }),
            "feedrefresh" => Box::pin(async move { Ok(self.rpc_feedrefresh(&params).await) }),
            "fix" => Box::pin(async move { Ok(self.rpc_fix(&params).await) }),
            // M3B Firewall / Block / Groups / Curfew / Schedules / Ports / Sync (24)
            "block" => Box::pin(async move { Ok(self.rpc_block(&params).await) }),
            "unblock" => Box::pin(async move { Ok(self.rpc_unblock(&params).await) }),
            "unblock_all" => Box::pin(async move { Ok(self.rpc_unblock_all(&params).await) }),
            "expire" => Box::pin(async move { Ok(self.rpc_expire().await) }),
            "panic" => Box::pin(async move { Ok(self.rpc_panic(&params).await) }),
            "wladd" => Box::pin(async move { Ok(self.rpc_wladd(&params).await) }),
            "wldel" => Box::pin(async move { Ok(self.rpc_wldel(&params).await) }),
            "groupadd" => Box::pin(async move { Ok(self.rpc_groupadd(&params).await) }),
            "groupdel" => Box::pin(async move { Ok(self.rpc_groupdel(&params).await) }),
            "groupset" => Box::pin(async move { Ok(self.rpc_groupset(&params).await) }),
            "curfew" => Box::pin(async move { Ok(self.rpc_curfew(&params).await) }),
            "ipadd" => Box::pin(async move { Ok(self.rpc_ipadd(&params).await) }),
            "ipdel" => Box::pin(async move { Ok(self.rpc_ipdel(&params).await) }),
            "ipflush" => Box::pin(async move { Ok(self.rpc_ipflush(&params).await) }),
            "schedadd" => Box::pin(async move { Ok(self.rpc_schedadd(&params).await) }),
            "scheddel" => Box::pin(async move { Ok(self.rpc_scheddel(&params).await) }),
            "schedset" => Box::pin(async move { Ok(self.rpc_schedset(&params).await) }),
            "schedtoggle" => Box::pin(async move { Ok(self.rpc_schedtoggle(&params).await) }),
            "schedeval" => Box::pin(async move { Ok(self.rpc_schedeval().await) }),
            "portadd" => Box::pin(async move { Ok(self.rpc_portadd(&params).await) }),
            "portdel" => Box::pin(async move { Ok(self.rpc_portdel(&params).await) }),
            "porttoggle" => Box::pin(async move { Ok(self.rpc_porttoggle(&params).await) }),
            "porttemplate" => Box::pin(async move { Ok(self.rpc_porttemplate(&params).await) }),
            "sync" => Box::pin(async move { Ok(self.rpc_sync().await) }),
            // M3B QoS / Limits / IPv6 / Domains (13)
            "limitset" => Box::pin(async move { Ok(self.rpc_limitset(&params).await) }),
            "limitdel" => Box::pin(async move { Ok(self.rpc_limitdel(&params).await) }),
            "qosadd" => Box::pin(async move { Ok(self.rpc_qosadd(&params).await) }),
            "qosdel" => Box::pin(async move { Ok(self.rpc_qosdel(&params).await) }),
            "gameqosset" => Box::pin(async move { Ok(self.rpc_gameqosset(&params).await) }),
            "ipv6set" => Box::pin(async move { Ok(self.rpc_ipv6set(&params).await) }),
            "domainadd" => Box::pin(async move { Ok(self.rpc_domainadd(&params).await) }),
            "domaindel" => Box::pin(async move { Ok(self.rpc_domaindel(&params).await) }),
            "domainallow" => Box::pin(async move { Ok(self.rpc_domainallow(&params).await) }),
            "domainallowdel" => Box::pin(async move { Ok(self.rpc_domainallowdel(&params).await) }),
            "domaintoggle" => Box::pin(async move { Ok(self.rpc_domaintoggle(&params).await) }),
            "domainpause" => Box::pin(async move { Ok(self.rpc_domainpause(&params).await) }),
            "domaintogglelog" => Box::pin(async move { Ok(self.rpc_domaintogglelog(&params).await) }),
            // Internal-Only Local ubus RPCs (async)
            "honkpoll" => Box::pin(async move { Ok(self.rpc_honkpoll().await) }),
            "qosrefresh" => Box::pin(async move { Ok(self.rpc_qosrefresh().await) }),
            "wanpulsesample" => Box::pin(async move { Ok(self.rpc_wanpulsesample().await) }),
            "tick" => Box::pin(async move { Ok(self.rpc_tick().await) }),
            "feedrefreshdue" => Box::pin(async move { Ok(self.rpc_feedrefreshdue().await) }),
            "ouienrich" => Box::pin(async move { Ok(self.rpc_ouienrich().await) }),
            "ensure_dnsmasq" => Box::pin(async move { Ok(self.rpc_ensure_dnsmasq().await) }),
            "probe" => Box::pin(async move { Ok(self.rpc_probe().await) }),
            _ => Box::pin(async move { Err(format!("unknown RPC method: {method}")) }),
        }
    }

    /// Backwards-compatible alias delegating to [`Self::dispatch_read_only`].
    pub async fn dispatch_m1(&self, method: &str, params: Value) -> Result<Value, String> {
        self.dispatch_read_only(method, params).await
    }

    // =========================================================================
    // 1. status
    // =========================================================================
    fn rpc_status(&self) -> Value {
        let blocked = self.cache.load_object_or_empty(&self.state_path("blocked.json"));
        let blocked_count = blocked.as_object().map(|m| m.len()).unwrap_or(0);
        json!({
            "success": true,
            "running": true,
            "version": self.current_version(),
            "engine": "zorad-v4",
            "read_only": self.cfg.read_only,
            "blocked_count": blocked_count,
            "ebpf_active": self.ebpf.is_active(),
        })
    }

    // =========================================================================
    // 2. capabilities
    // =========================================================================
    async fn rpc_capabilities(&self) -> Value {
        let engine_info = self.honk.detect_engine().await;
        self.build_capabilities(&engine_info).await
    }

    pub(crate) async fn build_capabilities(&self, p: &ProxyEngineInfo) -> Value {
        let procs = scan_procs();
        let net_devs = list_sys_net_devs();
        let caps_cache = self.cache.load(&self.tmp_path("zora-caps-cache.json"));

        let qosmate_from_cache = caps_cache
            .as_ref()
            .and_then(|c| c.get("qosmate"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let qosmate_from_sys = net_devs.iter().any(|d| d.starts_with("ifb-"));
        let qosmate = qosmate_from_cache || qosmate_from_sys;

        let wg_home = Path::new("/sys/class/net/wg0").exists()
            || self.cfg.wg_conf_path.exists()
            || self.cfg.wg_sb_conf_path.exists()
            || Path::new("/etc/init.d/wg-go").exists()
            || Path::new("/usr/bin/wireguard-go").exists()
            || proc_find_pid_by_name(&procs, "sing-box").is_some()
            || proc_find_pid_by_name(&procs, "wireguard-go").is_some();

        let lucky = caps_cache
            .as_ref()
            .and_then(|c| c.get("lucky"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || proc_find_pid_by_name(&procs, "lucky").is_some();

        let has_tcpdump = Path::new("/usr/sbin/tcpdump").exists()
            || Path::new("/usr/bin/tcpdump").exists()
            || caps_cache
                .as_ref()
                .and_then(|c| c.get("has_tcpdump"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
        let tcpdump_running = proc_find_pid_by_name(&procs, "tcpdump").is_some();

        let feat = self.load_features();
        let proxy_active = p.engine != "none";
        let ad_info = self.probe_autodirect_adapter(p).await;
        let autodirect = ad_info.writable;
        let autodirect_reason = ad_info.reason.clone();

        let has_dnslearn_script = Path::new("/usr/sbin/zora-dnslearn").exists();
        let (dns_learn, dns_learn_reason) = if !self.feature_enabled(&feat, "dns_learn") {
            (false, "被动 DNS 学习已在功能模块中关闭".to_string())
        } else if self.ebpf.is_active() {
            (true, String::new())
        } else if !has_tcpdump {
            (false, "tcpdump 未安装，被动 DNS 学习未启用".to_string())
        } else if !has_dnslearn_script {
            (
                false,
                "zora-dnslearn 未安装，被动 DNS 学习未启用".to_string(),
            )
        } else {
            let active = tcpdump_running || self.tmp_path("zora-dns-ips.json").exists();
            (
                active,
                if active {
                    String::new()
                } else {
                    "被动 DNS 学习进程未运行".to_string()
                },
            )
        };

        let domain_log = read_uci_option(&self.cfg.uci_dir.join("dhcp"), "@dnsmasq[0]", "logqueries")
            .map(|v| v == "1")
            .unwrap_or(false);

        let tunnels_doc = self.build_tunnels_snapshot(&procs, &net_devs).await;
        let tunnels: Vec<String> = tunnels_doc
            .get("providers")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|pr| {
                        pr.get("installed").and_then(|v| v.as_bool()).unwrap_or(false)
                            || pr.get("running").and_then(|v| v.as_bool()).unwrap_or(false)
                    })
                    .filter_map(|pr| pr.get("id").and_then(|v| v.as_str()).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        let mem_mb = read_meminfo().total_mb;
        let ebpf_st = self.ebpf.stats();
        let recommend_full =
            feat.get("profile").and_then(|v| v.as_str()) == Some("light") && mem_mb >= 512;

        // Structured 3-state external plugin dependencies ("running" | "stopped" | "missing",
        // plus "readonly" for autodirect when a non-honk proxy engine is active).
        let proxy_installed = [
            "/etc/init.d/honk",
            "/usr/bin/honk",
            "/etc/init.d/openclash",
            "/etc/init.d/mihomo",
            "/usr/bin/mihomo",
            "/etc/init.d/nikki",
            "/etc/config/nikki",
            "/usr/bin/sing-box",
            "/etc/init.d/homeproxy",
        ]
        .iter()
        .any(|path| Path::new(path).exists());
        let proxy_dep_status = if proxy_active {
            "running"
        } else if proxy_installed {
            "stopped"
        } else {
            "missing"
        };

        let qosmate_installed = Path::new("/etc/init.d/qosmate").exists()
            || Path::new("/etc/config/qosmate").exists();
        let qosmate_dep_status = if qosmate {
            "running"
        } else if qosmate_installed {
            "stopped"
        } else {
            "missing"
        };

        let wg_prov = tunnels_doc
            .get("providers")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|pr| pr.get("id").and_then(|v| v.as_str()) == Some("wireguard"))
            });
        let wg_running = wg_prov
            .and_then(|pr| pr.get("running"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let wg_installed = wg_prov
            .and_then(|pr| pr.get("installed"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || wg_home;
        let wg_engine = wg_prov
            .and_then(|pr| pr.get("engine"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let wg_dep_status = if wg_running {
            "running"
        } else if wg_installed {
            "stopped"
        } else {
            "missing"
        };

        let dns_learn_backend = if self.ebpf.is_active() {
            "ebpf"
        } else if has_tcpdump && has_dnslearn_script {
            "tcpdump"
        } else {
            "none"
        };
        let dns_learn_dep_status = if dns_learn {
            "running"
        } else if self.ebpf.is_active() || (has_tcpdump && has_dnslearn_script) {
            "stopped"
        } else {
            "missing"
        };

        let autodirect_dep_status = if ad_info.writable {
            "running"
        } else if proxy_active
            && (p.engine != "honk" || (ad_info.script_installed && ad_info.jq_installed))
        {
            "readonly"
        } else {
            "missing"
        };

        let geoip_st = self.geoip.status();
        let geoip_v4 = geoip_st.v4.active;
        let geoip_v6 = geoip_st.v6.active;
        let geoip_dep_status = if geoip_v4 || geoip_v6 {
            "running"
        } else {
            "missing"
        };

        let lucky_installed =
            Path::new("/etc/init.d/lucky").exists() || Path::new("/usr/bin/lucky").exists();
        let lucky_dep_status = if lucky {
            "running"
        } else if lucky_installed {
            "stopped"
        } else {
            "missing"
        };

        let dnsmasq_running = proc_find_pid_by_name(&procs, "dnsmasq").is_some();
        let dnsmasq_installed = Path::new("/etc/init.d/dnsmasq").exists()
            || Path::new("/usr/sbin/dnsmasq").exists();
        let dnsmasq_dep_status = if dnsmasq_running {
            "running"
        } else if dnsmasq_installed {
            "stopped"
        } else {
            "missing"
        };

        json!({
            "success": true,
            "running": true,
            "proxy_engine": &p.engine,
            "proxy_label": &p.label,
            "proxy_active": proxy_active,
            "autodirect": autodirect,
            "autodirect_reason": autodirect_reason,
            "dns_learn": dns_learn,
            "dns_learn_reason": dns_learn_reason,
            "domain_log": domain_log,
            "qosmate": qosmate,
            "wg_home": wg_home,
            "lucky": lucky,
            "tunnels": tunnels,
            "features": feat,
            "mem_mb": mem_mb,
            "mem_total_mb": mem_mb,
            "recommend_full": recommend_full,
            "supports_1s_sampling": !self.cfg.read_only,
            "live_sample_sec": if self.cfg.read_only { 2 } else { self.active_live_sample_sec() },
            "ebpf": {
                "active": ebpf_st.active,
                "degraded_reason": ebpf_st.degraded_reason,
                "attached": ebpf_st.attached,
                "dns_cache_entries": ebpf_st.dns_cache_entries,
            },
            "deps": {
                "proxy": {
                    "status": proxy_dep_status,
                    "engine": &p.engine,
                    "label": &p.label,
                },
                "qosmate": {
                    "status": qosmate_dep_status,
                },
                "wg": {
                    "status": wg_dep_status,
                    "engine": wg_engine,
                },
                "dns_learn": {
                    "status": dns_learn_dep_status,
                    "backend": dns_learn_backend,
                    "tcpdump_installed": has_tcpdump,
                },
                "autodirect": {
                    "status": autodirect_dep_status,
                    "script_installed": ad_info.script_installed,
                    "jq_installed": ad_info.jq_installed,
                    "proxy_engine": &p.engine,
                    "writable": ad_info.writable,
                    "mounted": ad_info.mounted,
                    "adapter": &ad_info.adapter,
                    "provider_name": &ad_info.provider_name,
                    "provider_path": &ad_info.provider_path,
                    "provider_format": &ad_info.provider_format,
                    "mount_hint": &ad_info.mount_hint,
                    "reason": &ad_info.reason,
                    "singbox_version": &ad_info.singbox_version,
                },
                "geoip": {
                    "status": geoip_dep_status,
                    "v4": geoip_v4,
                    "v6": geoip_v6,
                },
                "lucky": {
                    "status": lucky_dep_status,
                },
                "dnsmasq": {
                    "status": dnsmasq_dep_status,
                    "logqueries": domain_log,
                },
            }
        })
    }

    // =========================================================================
    // 3. syshealth (ZERO shell forks)
    // =========================================================================
    pub(crate) async fn rpc_syshealth(&self) -> Value {
        let now = now_unix_secs();
        let ct_count = read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_count")).unwrap_or(0);
        let ct_max = read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_max")).unwrap_or(262144);
        let ct_pct = if ct_max > 0 {
            ((ct_count as f64 * 1000.0 / ct_max as f64).floor()) / 10.0
        } else {
            0.0
        };
        let ct_stat = read_conntrack_stat();

        let mem = read_meminfo();
        let load = read_loadavg();
        let uptime_s = read_uptime_secs();
        let gws = read_gateway_static();
        let cpu_pct = self.compute_cpu_pct(now, &load.load1, gws.cpu_cores);
        let temp_c = read_temp_c();
        let storage_raw = statvfs_storage("/overlay").or_else(|| statvfs_storage("/"));
        let storage = storage_raw.as_ref().map(|st| {
            json!({
                "total_kb": st.total_kb,
                "used_kb": st.used_kb,
                "avail_kb": st.avail_kb,
                "pct": st.pct,
                "mount": &st.mount,
            })
        });

        let lan_info = self.read_lan_info();
        let lan_dev = lan_info.primary_dev.clone();
        let lan_mac = read_sys_net_attr(&lan_dev, "address")
            .unwrap_or_default()
            .to_ascii_uppercase();

        let wp = self
            .cache
            .load(&self.tmp_path("zora-wan-pulse.json"))
            .or_else(|| self.cache.load(&self.state_path("wan_pulse.json")));
        let wp_ts = wp
            .as_ref()
            .and_then(|d| d.get("ts"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let wp_fresh = wp_ts > 0 && now.saturating_sub(wp_ts) <= 300;

        let wan_dev = wp
            .as_ref()
            .and_then(|d| d.get("wan_dev"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(detect_wan_dev);
        let wan_devs = detect_wan_devs(&wan_dev, &self.cfg.uci_dir.join("network"));

        let oper = read_sys_net_attr(&wan_dev, "operstate").unwrap_or_default();
        let carrier = read_sys_net_attr(&wan_dev, "carrier").unwrap_or_default();
        let mut wan_up =
            oper == "up" || (wan_dev.starts_with("ppp") && oper == "unknown") || carrier == "1";
        if !wan_up && wp_fresh {
            wan_up = wp
                .as_ref()
                .and_then(|d| d.get("wan_up"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
        }

        let wan_ip = wp
            .as_ref()
            .and_then(|d| d.get("wan_ip"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let wan_ip6 = wp
            .as_ref()
            .and_then(|d| d.get("wan_ip6"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                read_global_ipv6_prefer_netlink(Some(&wan_dev))
                    .into_iter()
                    .next()
                    .map(|(_, ip)| ip)
                    .unwrap_or_default()
            });

        let (wan_isp, wan_loc, wan_geo) =
            if !wan_ip.is_empty() && !is_private_or_special_ip(&wan_ip) {
                if let Some(f) = self.geoip.fields(&wan_ip) {
                    let loc = if f.city.is_empty()
                        && f.province.is_empty()
                        && f.isp.is_empty()
                        && f.cc.is_empty()
                    {
                        Value::Null
                    } else {
                        json!({
                            "city": &f.city,
                            "province": &f.province,
                            "isp": &f.isp,
                            "cc": &f.cc,
                        })
                    };
                    (f.isp, loc, self.geoip.short(&wan_ip))
                } else {
                    (String::new(), Value::Null, String::new())
                }
            } else {
                (String::new(), Value::Null, String::new())
            };

        let latest = wp.as_ref().and_then(|d| d.get("latest")).cloned();
        let wan_latency_ms = latest.as_ref().and_then(|l| {
            l.get("cn_ms")
                .or_else(|| l.get("proxy_ms"))
                .or_else(|| l.get("dns_ms"))
                .and_then(|v| v.as_f64())
        });
        let wan_loss_pct = wp
            .as_ref()
            .and_then(|d| d.get("loss_pct"))
            .and_then(|v| v.as_f64());

        let stun = self
            .cache
            .load(&self.tmp_path("zora-stun-cache.json"))
            .filter(|d| {
                d.get("verdict")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false)
            })
            .map(|d| (*d).clone());

        let procs = scan_procs();
        let net_devs = list_sys_net_devs();
        let engine_info = self.honk.detect_engine().await;
        let proxy_active = engine_info.engine != "none";
        let proxy_installed = proxy_active
            || Path::new("/etc/init.d/honk").exists()
            || Path::new("/usr/bin/honk-core").exists()
            || Path::new("/etc/honk/config.dae").exists()
            || Path::new("/etc/init.d/openclash").exists()
            || Path::new("/etc/init.d/nikki").exists()
            || Path::new("/etc/config/nikki").exists()
            || Path::new("/etc/init.d/mihomo").exists()
            || Path::new("/usr/bin/mihomo").exists()
            || Path::new("/etc/init.d/homeproxy").exists()
            || Path::new("/etc/init.d/sing-box").exists();

        let honk_svc = if !proxy_installed {
            json!({
                "id": "honk", "name": "honk", "label": "代理内核", "engine": "none",
                "ok": true, "running": false, "installed": false, "optional": true,
                "state": "not_installed", "detail": "未安装（可选）"
            })
        } else if proxy_active {
            json!({
                "id": "honk", "name": &engine_info.engine, "label": &engine_info.label,
                "engine": &engine_info.engine, "ok": true, "running": true,
                "installed": true, "optional": true, "state": "running",
                "detail": format!("{} active", engine_info.label)
            })
        } else {
            json!({
                "id": "honk", "name": "honk", "label": "代理内核", "engine": "none",
                "ok": false, "running": false, "installed": true, "optional": true,
                "state": "down", "detail": "stopped"
            })
        };

        let ifb_dev = format!("ifb-{wan_dev}");
        let (wan_has_hfsc, qos_up, qos_down) = if !wan_dev.is_empty() {
            let has_ifb = net_devs.iter().any(|d| d == &ifb_dev);
            let ((hfsc, up), down) = tokio::join!(
                parse_tc_dir(&wan_dev, "up"),
                async {
                    if has_ifb {
                        parse_tc_dir(&ifb_dev, "down").await.1
                    } else {
                        Vec::new()
                    }
                }
            );
            (hfsc, up, down)
        } else {
            (false, Vec::new(), Vec::new())
        };
        let qos_ok = !qos_up.is_empty() || !qos_down.is_empty() || wan_has_hfsc;
        let qos_installed = qos_ok
            || Path::new("/etc/init.d/qosmate").exists()
            || Path::new("/etc/config/qosmate").exists();
        let qos_svc = if !qos_installed {
            json!({
                "id": "qosmate", "name": "qosmate", "label": "QoSmate (HFSC+CAKE)",
                "ok": true, "installed": false, "optional": true,
                "state": "not_installed", "detail": "未安装（可选）"
            })
        } else if qos_ok {
            json!({
                "id": "qosmate", "name": "qosmate", "label": "QoSmate (HFSC+CAKE)",
                "ok": true, "installed": true, "optional": true,
                "state": "running", "detail": "active"
            })
        } else {
            json!({
                "id": "qosmate", "name": "qosmate", "label": "QoSmate (HFSC+CAKE)",
                "ok": false, "installed": true, "optional": true,
                "state": "down", "detail": "inactive"
            })
        };

        let wg_installed = self.cfg.wg_conf_path.exists()
            || self.cfg.wg_sb_conf_path.exists()
            || Path::new("/sys/class/net/wg0").exists()
            || Path::new("/etc/init.d/wg-go").exists()
            || Path::new("/etc/init.d/wg-home").exists();
        let wg_pid = proc_find_pid_by_cmdline(&procs, "wireguard-go")
            .or_else(|| proc_find_pid_by_cmdline(&procs, "wg-home/config.json"));
        let wg_running = wg_pid.is_some() || Path::new("/sys/class/net/wg0").exists();
        let wg_svc = make_opt_svc(
            "wghome",
            "wg-home",
            "WireGuard",
            wg_installed,
            wg_running,
            wg_pid
                .map(|p| p.to_string())
                .unwrap_or_else(|| if wg_running { "wg0".to_string() } else { "stopped".to_string() }),
        );

        let lucky_installed = Path::new("/etc/init.d/lucky").exists()
            || Path::new("/usr/bin/lucky").exists()
            || Path::new("/usr/sbin/lucky").exists();
        let lucky_pid = proc_find_pid_by_name(&procs, "lucky");
        let lucky_svc = make_opt_svc(
            "lucky",
            "lucky",
            "Lucky",
            lucky_installed || lucky_pid.is_some(),
            lucky_pid.is_some(),
            lucky_pid.map(|p| p.to_string()).unwrap_or_else(|| "stopped".to_string()),
        );

        let dnsmasq_pid = proc_find_pid_by_name(&procs, "dnsmasq");
        let dnsmasq_svc = make_req_svc(
            "dnsmasq",
            "Dnsmasq",
            dnsmasq_pid.is_some(),
            dnsmasq_pid.map(|p| p.to_string()).unwrap_or_else(|| "stopped".to_string()),
        );

        let primary_sched = !self.cfg.read_only && self.scheduler_running();
        let watch_pid = read_u64_file(&self.cfg.watch_pid_file).and_then(|p| u32::try_from(p).ok());
        let watch_up = primary_sched
            || watch_pid.map(pid_alive).unwrap_or(false)
            || proc_find_pid_by_cmdline(&procs, "zora-watch").is_some();
        let watch_detail = if primary_sched {
            format!("zorad (pid {})", std::process::id())
        } else if let Some(p) = watch_pid.filter(|&p| pid_alive(p)) {
            p.to_string()
        } else if let Some(p) = proc_find_pid_by_cmdline(&procs, "zora-watch") {
            p.to_string()
        } else {
            "stopped".to_string()
        };
        let watch_svc = make_req_svc("zorawatch", "Zora Watcher", watch_up, watch_detail);

        let mut wan_phys =
            read_uci_option(&self.cfg.uci_dir.join("network"), "wan", "device").unwrap_or_default();
        if wan_phys.is_empty() || wan_phys.starts_with('@') {
            wan_phys = wan_dev.clone();
        }
        let wan_br = read_sys_br_ports(&wan_phys);
        if let Some(first) = wan_br.first() {
            wan_phys = first.clone();
        }
        let lan_br = read_sys_br_ports(&lan_dev);
        let lan_phys = match lan_br.len() {
            0 => lan_dev.clone(),
            1 => lan_br[0].clone(),
            n => format!("{}+{}", lan_br[0], n - 1),
        };

        let dnssec_proxy = check_dnssec_proxy(Path::new("/etc/dnsmasq.conf"));
        let ebpf_st = self.ebpf.stats();
        let wal_st = self.wal_status_with_stats(&ebpf_st);
        let cred = self.build_memory_credibility(&ebpf_st, &wal_st);

        let memory = json!({
            "total_kb": mem.total_kb,
            "avail_kb": mem.avail_kb,
            "used_kb": mem.used_kb,
            "pct": mem.pct,
            "rss_kb": cred.rss_kb,
            "hwm_kb": cred.hwm_kb,
            "soft_limit_kb": cred.soft_limit_kb,
            "hard_limit_kb": cred.hard_limit_kb,
            "pressure": &cred.pressure,
        });
        let wan_latency = latest.as_ref().map(|l| {
            json!({
                "cn_ms": l.get("cn_ms"),
                "proxy_ms": l.get("proxy_ms"),
                "dns_ms": l.get("dns_ms"),
            })
        });
        let gateway = json!({
            "hostname": gws.hostname,
            "model": gws.model,
            "arch": gws.arch,
            "cpu_model": gws.cpu_model,
            "cpu_cores": gws.cpu_cores,
            "openwrt_ver": gws.openwrt_ver,
            "kernel": gws.kernel,
            "cpu_pct": cpu_pct,
            "temp_c": temp_c,
            "uptime_s": uptime_s,
            "storage": &storage,
            "lan_dev": &lan_dev,
            "lan_devs": lan_info.devs,
            "lan_subnets": lan_info.subnets,
            "lan_phys": lan_phys,
            "lan_ip": lan_info.primary_ip,
            "lan_mac": lan_mac,
            "wan_dev": &wan_dev,
            "wan_devs": &wan_devs,
            "wan_phys": wan_phys,
            "wan_up": wan_up,
            "wan_ip": wan_ip,
            "wan_ip6": wan_ip6,
            "wan_isp": wan_isp,
            "wan_loc": wan_loc,
            "wan_geo": wan_geo,
            "wan_latency_ms": wan_latency_ms,
            "wan_loss_pct": wan_loss_pct,
            "wan_latency": wan_latency,
            "dnssec_proxy": dnssec_proxy,
            "stun": stun,
        });

        json!({
            "success": true,
            "running": true,
            "ts": now,
            "wan_dev": &wan_dev,
            "wan_devs": &wan_devs,
            "lan_dev": &lan_dev,
            "conntrack": {
                "count": ct_count,
                "max": ct_max,
                "pct": ct_pct,
                "drop": ct_stat.drop,
                "early_drop": ct_stat.early_drop,
                "insert_failed": ct_stat.insert_failed,
            },
            "memory": memory,
            "credibility": &cred,
            "system": {
                "load1": load.load1,
                "load5": load.load5,
                "load15": load.load15,
                "uptime_s": uptime_s,
                "cpu_pct": cpu_pct,
                "cpu_cores": gws.cpu_cores,
                "temp_c": temp_c,
                "oom_count": 0,
                "oom_last": "",
            },
            "storage": &storage,
            "gateway": gateway,
            "services": [
                honk_svc,
                qos_svc,
                wg_svc,
                lucky_svc,
                dnsmasq_svc,
                watch_svc,
            ],
            "qos": {
                "active": qos_ok,
                "up": qos_up,
                "down": qos_down,
            }
        })
    }

    // =========================================================================
    // 4. ipv6get (pure /proc/net/if_inet6 + /etc/config/{network,dhcp})
    // =========================================================================
    pub(crate) fn rpc_ipv6get(&self) -> Value {
        let wan_dev = detect_wan_dev();
        let wan_v6 = read_uci_option(&self.cfg.uci_dir.join("network"), "wan", "ipv6")
            .unwrap_or_default();
        let lan_ra =
            read_uci_option(&self.cfg.uci_dir.join("dhcp"), "lan", "ra").unwrap_or_default();

        let all_v6 = read_global_ipv6_prefer_netlink(None);
        let wan_ip6 = all_v6
            .iter()
            .find(|(d, _)| d == &wan_dev)
            .map(|(_, ip)| ip.clone())
            .unwrap_or_default();
        let enabled = (!wan_v6.is_empty() && wan_v6 != "0")
            || lan_ra == "server"
            || !wan_ip6.is_empty();

        let addrs: Vec<Value> = all_v6
            .into_iter()
            .map(|(dev, addr)| json!({ "dev": dev, "addr": addr }))
            .collect();

        json!({
            "success": true,
            "running": true,
            "enabled": enabled,
            "wan_ip6": wan_ip6,
            "lan_ra": lan_ra,
            "wan_dev": wan_dev,
            "addrs": addrs,
        })
    }

    // =========================================================================
    // 5. trafficlive
    // =========================================================================
    async fn rpc_trafficlive(&self, params: &Value) -> Value {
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
        let s_ts = param_i64(params, "start_ts")
            .or_else(|| (!start_at.is_empty()).then(|| start_at.parse::<i64>().ok()).flatten());
        let e_ts = param_i64(params, "end_ts")
            .or_else(|| (!end_at.is_empty()).then(|| end_at.parse::<i64>().ok()).flatten());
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
            .get_or_refresh(&cache_key, || async { self.build_trafficlive(params) })
            .await
    }

    pub(crate) fn build_trafficlive(&self, params: &Value) -> Value {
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
        let s_ts = param_i64(params, "start_ts")
            .or_else(|| (!start_at.is_empty()).then(|| start_at.parse::<i64>().ok()).flatten());
        let e_ts = param_i64(params, "end_ts")
            .or_else(|| (!end_at.is_empty()).then(|| end_at.parse::<i64>().ok()).flatten());

        let live = self.current_live_traffic();
        let mut hist: TrafficHistSlim =
            read_json_typed::<TrafficHistSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some() || h.days.is_some())
                .or_else(|| read_json_typed(&self.state_path("traffic_history.json")))
                .unwrap_or_default();
        {
            let guard = self
                .history_db
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                let db_hours = db.load_traffic_hours();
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
                let db_days = db.load_traffic_days();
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
                let mut t = local_day_start_ts(st);
                let end_day = local_day_start_ts(et);
                while t <= end_day {
                    let k = format_local_day(t);
                    let b = bucket_at(days_map, &k);
                    merge_bucket(b);
                    push_pt(&mut series, k.get(5..10).unwrap_or(&k).to_string(), k, b, Some(t));
                    t += 86400;
                }
            }
        } else if range == "yesterday" {
            let day = format_local_day(now - 86400);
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
            let today_start = local_day_start_ts(now);
            let start_day = match range.as_str() {
                "7d" => today_start - 6 * 86400,
                "30d" => today_start - 29 * 86400,
                "90d" => today_start - 89 * 86400,
                "180d" => today_start - 179 * 86400,
                "this_week" => {
                    let (_, _, _, _, wday) = local_tm(now);
                    let iso = if wday == 0 { 7 } else { wday as i64 };
                    today_start - (iso - 1) * 86400
                }
                "this_month" => {
                    let (_, _, mday, _, _) = local_tm(now);
                    today_start - (mday as i64 - 1) * 86400
                }
                _ => dkeys
                    .last()
                    .and_then(|d| parse_day_ts(d))
                    .map(|oldest| oldest.min(today_start))
                    .unwrap_or(today_start),
            };
            let mut t = start_day;
            while t <= today_start {
                let k = format_local_day(t);
                let b = bucket_at(days_map, &k);
                merge_bucket(b);
                push_pt(&mut series, k.get(5..10).unwrap_or(&k).to_string(), k, b, Some(t));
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
        }
        all_ips.extend(rule_by_ip.keys().cloned());

        let mut rows: Vec<(u64, u64, Value)> = Vec::new();
        let (mut tot_du, mut tot_dd, mut tot_pu, mut tot_pd) = (0u64, 0u64, 0u64, 0u64);
        let (mut tot_du_bps, mut tot_dd_bps, mut tot_pu_bps, mut tot_pd_bps) = (0u64, 0u64, 0u64, 0u64);
        let (mut tot_direct_conns, mut tot_proxy_conns) = (0u64, 0u64);
        let mut active_hosts = 0usize;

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

            let is_online = dev.map(|d| d.online).unwrap_or(false) || (up_bps + dn_bps > 0);
            if is_online {
                active_hosts += 1;
            }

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
                "ingress": "",
                "ingress_tag": "",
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
        let devices: Vec<Value> = rows.into_iter().map(|(_, _, v)| v).collect();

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
    async fn rpc_liveflows(&self, params: &Value) -> Value {
        let limit = param_usize(params, "limit", 30).clamp(5, 60);
        let mode_raw = param_str(params, "mode", "all");
        let filter_mode = match mode_raw.as_str() {
            "proxy" | "direct" | "final" => mode_raw.as_str(),
            _ => "all",
        };
        let filter_ip = param_str(params, "ip", "").trim().to_string();
        let cache_key = format!("{limit}|{filter_mode}|{filter_ip}");

        self.snapshots
            .liveflows
            .get_or_refresh(&cache_key, || async {
                let engine_info = self.honk.detect_engine().await;
                self.build_liveflows(&engine_info, params).await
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

        let lan_info = self.read_lan_info();
        let app_matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let dns_ips: HashMap<String, MaybeObj<DnsIpEntrySlim>> =
            read_json_typed(&self.tmp_path("zora-dns-ips.json")).unwrap_or_default();
        let devs = self.collect_devices_readonly();
        let mut dev_by_ip: HashMap<String, String> = HashMap::new();
        for d in &devs {
            if !d.ip.is_empty() {
                let name = if !d.host.is_empty() {
                    d.host.clone()
                } else {
                    d.vendor.clone()
                };
                dev_by_ip.insert(d.ip.clone(), name);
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

        let mut seen_4t: HashSet<String> = HashSet::new();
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
            for c in conns {
                if !lan_info.is_lan_client(&c.src_ip) {
                    continue;
                }
                let k4 = flow_4tuple_key(&c.src_ip, c.src_port, &c.dst_ip, c.dst_port);
                seen_4t.insert(k4);
                let domain = resolve_dom(&c.domain, &c.dst_ip);
                let app = app_matcher.match_flow(&domain, &c.dst_ip).to_string();
                let dev_name = dev_by_ip.get(&c.src_ip).cloned().unwrap_or_default();
                push_flow(FlowItem {
                    src_ip: c.src_ip,
                    src_port: c.src_port,
                    dst_ip: c.dst_ip,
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
                    is_direct: c.is_direct,
                    is_final: c.is_final,
                    dev_name,
                });
            }
        }

        for ct in read_conntrack_entries(&self.cfg.conntrack_path) {
            let (lan_ip, rem_ip, is_in) =
                if lan_info.is_lan_client(&ct.orig_src) && !is_private_or_special_ip(&ct.orig_dst) {
                    (ct.orig_src.clone(), ct.orig_dst.clone(), false)
                } else if lan_info.is_lan_client(&ct.rep_src)
                    && !is_private_or_special_ip(&ct.orig_src)
                {
                    (ct.rep_src.clone(), ct.orig_src.clone(), true)
                } else {
                    continue;
                };
            let (lport, rport) = if is_in {
                (ct.orig_dport, ct.orig_sport)
            } else {
                (ct.orig_sport, ct.orig_dport)
            };
            let k4 = flow_4tuple_key(&lan_ip, lport, &rem_ip, rport);
            if !seen_4t.insert(k4) {
                continue;
            }
            let (up, dn) = if is_in {
                (ct.rep_bytes, ct.orig_bytes)
            } else {
                (ct.orig_bytes, ct.rep_bytes)
            };
            let domain = resolve_dom("", &rem_ip);
            let app = app_matcher.match_flow(&domain, &rem_ip).to_string();
            let dev_name = dev_by_ip.get(&lan_ip).cloned().unwrap_or_default();
            push_flow(FlowItem {
                src_ip: lan_ip,
                src_port: lport,
                dst_ip: rem_ip,
                dst_port: rport,
                network: ct.proto,
                domain,
                app,
                outbound: "direct".to_string(),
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
        let now = now_unix_secs();
        let fresh_rates_2s: HashMap<String, FlowRate2s> = {
            let guard = self
                .flow_rates_2s
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard
                .iter()
                .filter(|(_, r)| now.saturating_sub(r.ts) <= FLOW_RATE_2S_FRESH_SEC)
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
        let flows: Vec<Value> = filtered
            .into_iter()
            .map(|f| {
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
                    "dev_name": f.dev_name,
                    "dst_geo": dst_geo,
                    "ingress": "",
                    "ingress_tag": "",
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
    async fn rpc_proxymap(&self) -> Value {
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

    // =========================================================================
    // 8. modules_snapshot
    // =========================================================================
    async fn rpc_modules_snapshot(&self, params: &Value) -> Value {
        let wants = param_csv(params, "wants");
        let mut dedup_key = Vec::with_capacity(wants.len());
        for k in wants {
            if !dedup_key.contains(&k) {
                dedup_key.push(k);
            }
        }
        let cache_key = dedup_key.join(",");

        self.snapshots
            .modules_snapshot
            .get_or_refresh(&cache_key, || async move {
                let engine_info = self.honk.detect_engine().await;
                let caps = self.build_capabilities(&engine_info).await;

                // Deduplicate canonical module builders while preserving exact requested alias keys.
                let mut need_live_flows = false;
                let mut need_proxy_map = false;
                let mut need_device_timeline = false;
                let mut need_wan_pulse = false;
                let mut need_dns_radar = false;
                let mut need_proxy_ledger = false;
                let mut need_ingress_radar = false;
                let mut need_autodirect = false;
                let mut need_groups_curfew = false;
                let mut live_flows_left = 0usize;
                let mut proxy_map_left = 0usize;
                let mut device_timeline_left = 0usize;

                for key in &dedup_key {
                    match key.as_str() {
                        "live_flows" | "liveflows" => {
                            need_live_flows = true;
                            live_flows_left += 1;
                        }
                        "proxy_map" | "proxymap" => {
                            need_proxy_map = true;
                            proxy_map_left += 1;
                        }
                        "device_timeline" | "devicetimeline" => {
                            need_device_timeline = true;
                            device_timeline_left += 1;
                        }
                        "wan_pulse" => need_wan_pulse = true,
                        "dns_radar" => need_dns_radar = true,
                        "proxy_ledger" => need_proxy_ledger = true,
                        "ingress_radar" => need_ingress_radar = true,
                        "autodirect" => need_autodirect = true,
                        "groups_curfew" => need_groups_curfew = true,
                        _ => {}
                    }
                }

                let live_flows_params = json!({ "limit": 30, "mode": "all" });
                let (
                    mut live_flows_val,
                    mut proxy_map_val,
                    mut proxy_ledger_val,
                    mut autodirect_val,
                    (
                        mut device_timeline_val,
                        mut wan_pulse_val,
                        mut dns_radar_val,
                        mut ingress_radar_val,
                        mut groups_curfew_val,
                    ),
                ) = tokio::join!(
                    async {
                        if need_live_flows {
                            Some(
                                Box::pin(self.build_liveflows(&engine_info, &live_flows_params))
                                    .await,
                            )
                        } else {
                            None
                        }
                    },
                    async {
                        if need_proxy_map {
                            Some(Box::pin(self.build_proxymap(&engine_info, &caps)).await)
                        } else {
                            None
                        }
                    },
                    async {
                        if need_proxy_ledger {
                            Some(Box::pin(self.build_proxyledger_live(&engine_info, &caps)).await)
                        } else {
                            None
                        }
                    },
                    async {
                        if need_autodirect {
                            Some(Box::pin(self.rpc_autodirectview()).await)
                        } else {
                            None
                        }
                    },
                    async {
                        // Yield before each synchronous local builder so all async I/O branches
                        // above initiate network/subcommand waits first and progress promptly.
                        let dt = if need_device_timeline {
                            tokio::task::yield_now().await;
                            Some(self.rpc_devicetimeline())
                        } else {
                            None
                        };
                        let wp = if need_wan_pulse {
                            tokio::task::yield_now().await;
                            Some(self.build_wanpulse(&caps))
                        } else {
                            None
                        };
                        let dr = if need_dns_radar {
                            tokio::task::yield_now().await;
                            Some(self.build_dnsradar(&caps))
                        } else {
                            None
                        };
                        let ir = if need_ingress_radar {
                            tokio::task::yield_now().await;
                            Some(self.build_ingressradar())
                        } else {
                            None
                        };
                        let gc = if need_groups_curfew {
                            tokio::task::yield_now().await;
                            Some(self.build_groups_curfew())
                        } else {
                            None
                        };
                        (dt, wp, dr, ir, gc)
                    },
                );

                let mut modules = Map::new();
                for key in dedup_key {
                    let val = match key.as_str() {
                        "live_flows" | "liveflows" => {
                            live_flows_left = live_flows_left.saturating_sub(1);
                            if live_flows_left > 0 {
                                live_flows_val.clone()
                            } else {
                                live_flows_val.take()
                            }
                        }
                        "proxy_map" | "proxymap" => {
                            proxy_map_left = proxy_map_left.saturating_sub(1);
                            if proxy_map_left > 0 {
                                proxy_map_val.clone()
                            } else {
                                proxy_map_val.take()
                            }
                        }
                        "device_timeline" | "devicetimeline" => {
                            device_timeline_left = device_timeline_left.saturating_sub(1);
                            if device_timeline_left > 0 {
                                device_timeline_val.clone()
                            } else {
                                device_timeline_val.take()
                            }
                        }
                        "wan_pulse" => wan_pulse_val.take(),
                        "dns_radar" => dns_radar_val.take(),
                        "proxy_ledger" => proxy_ledger_val.take(),
                        "ingress_radar" => ingress_radar_val.take(),
                        "autodirect" => autodirect_val.take(),
                        "groups_curfew" => groups_curfew_val.take(),
                        _ => None,
                    };
                    if let Some(v) = val {
                        modules.insert(key, v);
                    }
                }

                json!({
                    "success": true,
                    "running": true,
                    "capabilities": caps,
                    "modules": Value::Object(modules),
                })
            })
            .await
    }

    // =========================================================================
    // 9. devicetimeline (strictly read-only, never calls sample())
    // =========================================================================
    fn rpc_devicetimeline(&self) -> Value {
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
        let live_fresh = live.ts > 0 && now.saturating_sub(live.ts) <= 120;
        let live_bps = if live_fresh { Some(&live.bps) } else { None };
        let live_conns = if live_fresh { Some(&live.conns) } else { None };

        let hist: Option<TrafficHistHoursSlim> =
            read_json_typed::<TrafficHistHoursSlim>(&self.tmp_path("zora-traffic-hist.json"))
                .filter(|h| h.hours.is_some())
                .or_else(|| read_json_typed(&self.state_path("traffic_history.json")));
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
        {
            let guard = self
                .history_db
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                let min_hour = format_local_hour(now as i64 - 24 * 3600);
                for row in db.load_traffic_hours_since(&min_hour) {
                    if !candidate_hours.contains(&row.key)
                        || json_hour_keys.contains(&row.key)
                    {
                        continue;
                    }
                    for (ip, arr) in &row.dev {
                        let s: u64 = arr.iter().copied().sum();
                        *bytes_by_ip.entry(ip.clone()).or_insert(0) += s;
                    }
                }
            }
        }

        let mut merged_events: Vec<PresenceEventSlim> = doc.events.clone();
        {
            let mut seen_ev: HashSet<String> = merged_events
                .iter()
                .map(|ev| {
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
                    )
                })
                .collect();
            let guard = self
                .history_db
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_ref() {
                for ev in db.load_presence_events(None, 300) {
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
                    if seen_ev.insert(key) {
                        merged_events.push(PresenceEventSlim {
                            ts: ev.ts,
                            kind: Some(ev.kind),
                            mac: ev.mac,
                            ip: ev.ip,
                            name: ev.name,
                            vendor: ev.vendor,
                            duration_s: ev.duration_s,
                            inferred: ev.inferred,
                        });
                    }
                }
            }
        }
        merged_events.sort_by_key(|e| Reverse(e.ts));
        merged_events.truncate(300);

        let ev_cutoff = now.saturating_sub(86400);
        let devs_obj = doc.devs.as_ref();

        // Build authoritative IP ownership maps so recreated container/VM ghost MACs
        // are suppressed from rows & Activity events and never steal live IP traffic/conns.
        type ActiveIpOwnerRank = (u64, Reverse<String>);
        type AllIpOwnerRank = (bool, u64, Reverse<String>);
        let mut active_best: HashMap<String, (ActiveIpOwnerRank, String)> = HashMap::new();
        let mut all_best: HashMap<String, (AllIpOwnerRank, String)> = HashMap::new();
        let mut online_macs: HashSet<String> = HashSet::new();
        let mut resolved_ip_by_mac: HashMap<String, String> = HashMap::new();
        if let Some(dmap) = devs_obj {
            for (raw_mac, d_maybe) in dmap {
                let Some(nm) = normalize_mac(raw_mac) else {
                    continue;
                };
                let Some(d) = d_maybe.0.as_ref() else {
                    continue;
                };
                if d.online {
                    online_macs.insert(nm.clone());
                }
                let dv = dev_by_mac.get(&nm).copied();
                let ip = first_non_empty(&[dv.map(|x| x.ip.as_str()), Some(d.ip.as_str())]);
                if ip.is_empty() {
                    continue;
                }
                let ts_rank = d.last_seen.max(d.online_since).max(d.first_seen);
                if d.online {
                    let rank = (ts_rank, Reverse(nm.clone()));
                    if active_best
                        .get(&ip)
                        .is_none_or(|(cur_rank, _)| rank > *cur_rank)
                    {
                        active_best.insert(ip.clone(), (rank, nm.clone()));
                    }
                }
                let all_rank = (d.online, ts_rank, Reverse(nm.clone()));
                if all_best
                    .get(&ip)
                    .is_none_or(|(cur_rank, _)| all_rank > *cur_rank)
                {
                    all_best.insert(ip.clone(), (all_rank, nm.clone()));
                }
                resolved_ip_by_mac.insert(nm, ip);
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
        let mut ev_count_by_mac: HashMap<String, usize> = HashMap::new();
        let mut events_24h: usize = 0;
        for ev in &merged_events {
            let emac = normalize_mac(&ev.mac).unwrap_or_else(|| ev.mac.clone());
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
                "duration_s": ev.duration_s,
                "inferred": ev.inferred,
            }));
            if ev.ts >= ev_cutoff {
                events_24h += 1;
                if !emac.is_empty() {
                    *ev_count_by_mac.entry(emac).or_insert(0) += 1;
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
            for (mac, d_maybe) in dmap {
                let Some(nm) = normalize_mac(mac) else {
                    continue;
                };
                let Some(d) = d_maybe.0.as_ref() else {
                    continue;
                };
                let dv = dev_by_mac.get(&nm).copied();
                let ip = first_non_empty(&[dv.map(|x| x.ip.as_str()), Some(d.ip.as_str())]);
                if !d.online
                    && !ip.is_empty()
                    && active_ip_owner
                        .get(&ip)
                        .is_some_and(|owner| owner != &nm)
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
                let owns_ip_for_stats = if ip.is_empty() {
                    true
                } else {
                    ip_owner.get(&ip).is_none_or(|o| o == &nm)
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
                devices_tmp.push(json!({
                    "mac": &nm,
                    "ip": &ip,
                    "name": first_non_empty(&[
                        names.get(&nm).map(|s| s.as_str()),
                        dv.map(|x| x.host.as_str()),
                        Some(d.name.as_str()),
                    ]),
                    "vendor": first_non_empty(&[
                        dv.map(|x| x.vendor.as_str()),
                        Some(d.vendor.as_str()),
                    ]),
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

        let mut steady_online = 0usize;
        for dev in &mut devices_tmp {
            let is_on = dev.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
            let mac = dev.get("mac").and_then(|v| v.as_str()).unwrap_or("");
            if is_on && ev_count_by_mac.get(mac).copied().unwrap_or(0) == 0 {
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
        });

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
                "flapped_devices": ev_count_by_mac.len(),
                "events_24h": events_24h,
                "events_total": events_out.len(),
            },
            "devices": devices_tmp,
            "events": events_out,
        })
    }

    // =========================================================================
    // 10. dashboard
    // =========================================================================
    async fn rpc_dashboard(&self) -> Value {
        let now = now_unix_secs();
        let day_start = local_day_start_ts(now as i64).max(0) as u64;
        let devs = self.collect_devices_readonly();
        let total = devs.len();
        let online = devs.iter().filter(|d| d.online).count();
        let blocked_dev = devs.iter().filter(|d| d.blocked).count();

        let ips_summary = self
            .summaries
            .blocked_ips_summary(&self.state_path("blocked_ips.json"));
        let ip_total = ips_summary.total;
        let ip_auto = ips_summary.auto_total;

        let (mut ok_today, mut fail_today, mut fail_24h) = (0usize, 0usize, 0usize);
        let mut recent_ring: VecDeque<Value> = VecDeque::with_capacity(6);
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
                        let kind = parts.next().unwrap_or("");
                        let result = parts.next().unwrap_or("");
                        if recent_ring.len() == 6 {
                            recent_ring.pop_front();
                        }
                        recent_ring.push_back(json!({ "ts": ts, "kind": kind, "result": result }));
                        if ts >= day_start {
                            if result == "success" {
                                ok_today += 1;
                            } else if result == "failure" {
                                fail_today += 1;
                            }
                        }
                        if result == "failure" && ts >= now.saturating_sub(86400) {
                            fail_24h += 1;
                        }
                    }
                }
            }
        }
        let recent: Vec<Value> = recent_ring.into_iter().rev().collect();

        let (sc, engine_info) = tokio::join!(self.rpc_selfcheck(), self.honk.detect_engine());
        let failing: Vec<Value> = sc
            .get("checks")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|c| !c.get("ok").and_then(|v| v.as_bool()).unwrap_or(true))
                    .map(|c| {
                        json!({
                            "id": c.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                            "detail": c.get("detail").and_then(|v| v.as_str()).unwrap_or(""),
                            "hint": c.get("hint").and_then(|v| v.as_str()).unwrap_or(""),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let sched = self
            .cache
            .load_object_or_empty(&self.state_path("schedule.json"));
        let sched_rules = sched
            .get("rules")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let sched_active = sched
            .get("rules")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter(|r| crate::schedule::sched_rule_active(r, now as i64))
                    .count()
            })
            .unwrap_or(0);

        let grp = self.cache.load_object_or_empty(&self.state_path("groups.json"));
        let prt = self.cache.load_object_or_empty(&self.state_path("ports.json"));
        let ntf = self.cache.load_object_or_empty(&self.state_path("notify.json"));
        let autocfg = self.cache.load_object_or_empty(&self.state_path("auto.json"));
        let known = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let pending = self
            .cache
            .load_object_or_empty(&self.state_path("pending.json"));
        let panic = self.cache.load_object_or_empty(&self.state_path("panic.json"));
        let arp = self
            .cache
            .load_object_or_empty(&self.state_path("arp_guard.json"));
        let dmeta = self
            .cache
            .load_object_or_empty(&self.state_path("domains.meta.json"));
        let feat = self.load_features();

        let known_map = known.as_object();
        let n_trusted = known_map.map(|m| m.len()).unwrap_or(0);
        let n_pending = pending
            .as_object()
            .map(|m| {
                m.keys()
                    .filter(|mac| !known_map.map(|k| k.contains_key(*mac)).unwrap_or(false))
                    .count()
            })
            .unwrap_or(0);

        let mut arp_recent = Vec::new();
        if let Some(evs) = arp.get("events").and_then(|v| v.as_array()) {
            for ev in evs {
                if now.saturating_sub(val_u64(ev.get("ts"))) <= 86400 {
                    arp_recent.push(ev.clone());
                }
            }
        }
        let arp_24h = arp_recent.len();

        let v6 = self.rpc_ipv6get();
        let ab_feat = self.feature_enabled(&feat, "adblock");
        let paused_until = val_u64(dmeta.get("paused_until"));
        let ab_en = dmeta.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true)
            && paused_until <= now;

        json!({
            "success": true,
            "running": true,
            "devices_total": total,
            "devices_online": online,
            "devices_blocked": blocked_dev,
            "ips_blocked": ip_total,
            "ips_auto": ip_auto,
            "logins_ok_today": ok_today,
            "logins_fail_today": fail_today,
            "logins_fail_24h": fail_24h,
            "schedules": sched_rules,
            "schedules_active": sched_active,
            "groups": grp.get("groups").and_then(|v| v.as_object().map(|m| m.len()).or_else(|| v.as_array().map(|a| a.len()))).unwrap_or(0),
            "ports": prt.get("rules").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
            "channels": ntf.get("channels").and_then(|v| v.as_array().map(|a| a.len()).or_else(|| v.as_object().map(|m| m.len()))).unwrap_or(0),
            "auto_enabled": autocfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
            "threshold": val_u64(autocfg.get("threshold")),
            "window": val_u64(autocfg.get("window")),
            "ttl": val_u64(autocfg.get("ttl")),
            "health_ok": sc.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
            "health_failing": failing,
            "trusted": n_trusted,
            "pending": n_pending,
            "panic_on": panic.get("on").and_then(|v| v.as_bool()).unwrap_or(false),
            "panic_since": panic.get("since"),
            "ipv6_on": v6.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
            "ipv6_addr": v6.get("wan_ip6").and_then(|v| v.as_str()).unwrap_or(""),
            "adblock_enabled": ab_en,
            "adblock_feature": ab_feat,
            "adblock_count": val_u64(dmeta.get("count")),
            "proxy_engine": engine_info.engine,
            "proxy_label": engine_info.label,
            "arp_24h": arp_24h,
            "arp_recent": arp_recent,
            "recent": recent,
        })
    }

    // =========================================================================
    // 11. selfcheck (STRICTLY READ-ONLY: checks state_dir metadata, NO .probe!)
    // =========================================================================
    pub(crate) async fn rpc_selfcheck(&self) -> Value {
        let mut checks: Vec<Value> = Vec::new();
        let mut add = |id: &str, ok_: bool, detail: String, hint: &str, extra: Option<Value>| {
            let mut obj = json!({
                "id": id,
                "ok": ok_,
                "detail": detail,
                "hint": hint,
            });
            if let (Some(m), Some(ex)) = (obj.as_object_mut(), extra.and_then(|v| v.as_object().cloned())) {
                for (k, v) in ex {
                    m.insert(k, v);
                }
            }
            checks.push(obj);
        };

        let primary_sched = !self.cfg.read_only && self.scheduler_running();
        let watch_pid = read_u64_file(&self.cfg.watch_pid_file).and_then(|p| u32::try_from(p).ok());
        let watch_alive = primary_sched || watch_pid.map(pid_alive).unwrap_or(false);
        let ebpf_st = primary_sched.then(|| self.ebpf.stats());
        add(
            "watcher",
            watch_alive,
            if let Some(st) = ebpf_st {
                let ebpf_summary = if st.active {
                    let n = st.attached.len();
                    let unit = if n == 1 { "iface" } else { "ifaces" };
                    format!("eBPF active ({n} {unit})")
                } else {
                    "eBPF fallback".to_string()
                };
                format!(
                    "zorad scheduler (pid {}) · {ebpf_summary}",
                    std::process::id()
                )
            } else if let Some(p) = watch_pid.filter(|&p| pid_alive(p)) {
                format!("running (pid {p})")
            } else {
                "not running".to_string()
            },
            if watch_alive {
                ""
            } else if self.cfg.read_only {
                "/etc/init.d/zora-watch restart"
            } else {
                "/etc/init.d/zorad restart"
            },
            None,
        );

        let patched = read_string_bounded(&self.cfg.dispatcher_uc_path, 256 * 1024)
            .map(|s| s.contains("zora-realip"))
            .unwrap_or(false);
        let has_proxy = self
            .cache
            .load_object_or_empty(&self.state_path("trusted_proxies.json"))
            .as_object()
            .map(|m| !m.is_empty())
            .unwrap_or(false);
        add(
            "luci_realip",
            patched || !has_proxy,
            if patched {
                "patched".to_string()
            } else if has_proxy {
                "not applied".to_string()
            } else {
                "no trusted proxy".to_string()
            },
            if patched || !has_proxy {
                ""
            } else {
                "lua /usr/libexec/zora-realip && /etc/init.d/uhttpd restart"
            },
            None,
        );

        let procs = scan_procs();
        let legacy_logreads = if let Some(wpid) = watch_pid.filter(|&p| pid_alive(p)) {
            procs
                .iter()
                .filter(|p| {
                    p.ppid == wpid
                        && (p.comm == "logread" || p.cmdline.contains("logread"))
                        && p.cmdline.contains(" -f")
                })
                .count()
        } else {
            0
        };
        let inproc_logread = !self.cfg.read_only && self.logread_alive();
        let logread_ok = inproc_logread || legacy_logreads > 0;
        add(
            "logread",
            logread_ok,
            if inproc_logread {
                format!("zorad logread -f watcher (pid {})", std::process::id())
            } else {
                format!("{legacy_logreads} logread -f child(ren) of the watcher")
            },
            if logread_ok {
                ""
            } else {
                "watcher is not reading the log; restart the service"
            },
            None,
        );

        let blocked = self.cache.load_object_or_empty(&self.state_path("blocked.json"));
        let ns = blocked.as_object().map(|m| m.len()).unwrap_or(0);
        let rf = read_string_bounded(&self.cfg.rule_file, 512 * 1024).unwrap_or_default();
        let rule_macs = rf.matches("zora:").count();
        let file_ok = (ns == 0 && rule_macs == 0) || (ns > 0 && rule_macs >= 2 * ns);
        add(
            "rulesfile",
            file_ok,
            format!("{ns} device block(s) saved, {rule_macs} rule line(s) generated"),
            if file_ok {
                ""
            } else {
                "state and generated rules disagree; run sync"
            },
            None,
        );

        let ips_summary = self
            .summaries
            .blocked_ips_summary(&self.state_path("blocked_ips.json"));
        let v4_state = ips_summary.v4;
        let v6_state = ips_summary.v6;

        let nl_nft = if self.cfg.run_nft_selfcheck {
            match netlink::query_nft_table_summary(
                "zora_block",
                &["blocked_mac", "blocked_ip4", "blocked_ip6"],
            ) {
                Ok(summary) => Some(summary),
                Err(err) => {
                    debug!(
                        error = %err,
                        "netlink nftables summary unavailable; falling back to nft CLI"
                    );
                    None
                }
            }
        } else {
            None
        };

        if let Some(summary) = nl_nft {
            let live4 = summary.sets.get("blocked_ip4").copied().unwrap_or(0);
            let live6 = summary.sets.get("blocked_ip6").copied().unwrap_or(0);
            let has_mac_set = summary.sets.contains_key("blocked_mac");
            let live_mac = summary.sets.get("blocked_mac").copied().unwrap_or(0);

            let v4_ok = (v4_state == 0 && live4 == 0) || (v4_state > 0 && live4 > 0);
            let v6_ok = (v6_state == 0 && live6 == 0) || (v6_state > 0 && live6 > 0);
            let mac_ok = if has_mac_set {
                (ns == 0 && live_mac == 0) || (ns > 0 && live_mac > 0)
            } else {
                true
            };
            let table_ok = summary.table_exists || (v4_state == 0 && v6_state == 0 && ns == 0);
            let set_ok = table_ok && v4_ok && v6_ok && mac_ok;
            let mac_detail = if has_mac_set {
                format!(" mac={live_mac}/{ns}")
            } else {
                String::new()
            };
            add(
                "nftset",
                set_ok,
                format!(
                    "{v4_state}/{v6_state} IPv4/v6 in state, kernel v4={live4} v6={live6}{mac_detail} (netlink)"
                ),
                if set_ok {
                    ""
                } else {
                    "run sync to rebuild the nftables set"
                },
                None,
            );

            let ip_in_rules = summary.chains.get("user_ip_input").copied().unwrap_or(0);
            let ip_fwd_rules = summary.chains.get("user_ip_forward").copied().unwrap_or(0);
            let pre_in_rules = summary.chains.get("user_pre_input").copied().unwrap_or(0);
            let pre_fwd_rules = summary.chains.get("user_pre_forward").copied().unwrap_or(0);
            let dev_rules = pre_in_rules + pre_fwd_rules;

            let ip_hooked = (summary.table_exists && ip_in_rules > 0 && ip_fwd_rules > 0)
                || (v4_state + v6_state == 0);
            let dev_hooked = (summary.table_exists && (dev_rules > 0 || (has_mac_set && live_mac > 0)))
                || ns == 0;
            let hooked = ip_hooked && dev_hooked;
            add(
                "nfthook",
                hooked,
                format!(
                    "ip drop rule: {}, device rules in kernel: {dev_rules} (netlink)",
                    if hooked { "present" } else { "missing" }
                ),
                if hooked {
                    ""
                } else {
                    "firewall reload did not apply our rules"
                },
                None,
            );
        } else {
            let zb_out = if self.cfg.run_nft_selfcheck {
                run_nft_list_zora_block().await
            } else {
                String::new()
            };
            let s4_out = extract_nft_block(&zb_out, "set", "blocked_ip4");
            let s6_out = extract_nft_block(&zb_out, "set", "blocked_ip6");
            let live4 = count_ipv4_tokens(&s4_out);
            let live6 = usize::from(s6_out.contains("elements ="));
            let set_ok = ((v4_state == 0 && live4 == 0)
                || (v4_state > 0 && s4_out.contains("elements =")))
                && ((v6_state == 0 && live6 == 0) || (v6_state > 0 && live6 > 0));
            add(
                "nftset",
                set_ok,
                format!(
                    "{v4_state}/{v6_state} IPv4/v6 in state, kernel v4={live4} v6={}",
                    if live6 > 0 { "present" } else { "empty" }
                ),
                if set_ok {
                    ""
                } else {
                    "run sync to rebuild the nftables set"
                },
                None,
            );

            let hooked = extract_nft_block(&zb_out, "chain", "user_ip_input").contains("zora-ip")
                || (v4_state + v6_state == 0);
            let dev_rules = extract_nft_block(&zb_out, "chain", "user_pre_input")
                .matches("zora:")
                .count()
                + extract_nft_block(&zb_out, "chain", "user_pre_forward")
                    .matches("zora:")
                    .count();
            add(
                "nfthook",
                hooked,
                format!(
                    "ip drop rule: {}, device rules in kernel: {dev_rules}",
                    if hooked { "present" } else { "missing" }
                ),
                if hooked {
                    ""
                } else {
                    "firewall reload did not apply our rules"
                },
                None,
            );
        }

        let gst = self.geoip.status();
        let mut geo_parts = Vec::new();
        if gst.v4.active {
            geo_parts.push(format!("v4: {} ({})", gst.v4.path, gst.v4.source));
        }
        if gst.v6.active {
            geo_parts.push(format!("v6: {} ({})", gst.v6.path, gst.v6.source));
        }
        add(
            "geodb",
            true,
            if !geo_parts.is_empty() {
                geo_parts.join("; ")
            } else {
                "未安装（可选，仅地区列留空）".to_string()
            },
            "",
            Some(json!({ "optional": true, "installed": !geo_parts.is_empty() })),
        );

        // Read-only metadata check on state_dir — NEVER writes `.probe` in M1!
        let state_ok = fs::metadata(&self.cfg.state_dir)
            .map(|m| m.is_dir() && (m.permissions().mode() & 0o222) != 0)
            .unwrap_or(false);
        add(
            "state",
            state_ok,
            if state_ok {
                "writable (metadata check)".to_string()
            } else {
                format!("{} not writable", self.cfg.state_dir.display())
            },
            if state_ok {
                ""
            } else {
                "check directory permissions"
            },
            None,
        );

        let feat = self.load_features();
        let ts_doc = self
            .cache
            .load(&self.tmp_path("zora-tickstate.json"))
            .or_else(|| self.cache.load(&self.tmp_path("zora-tick.json")))
            .or_else(|| self.cache.load(&self.state_path("tickstate.json")))
            .unwrap_or_else(|| Arc::new(json!({})));
        let now = now_unix_secs();
        let ok_at = ts_doc.get("ok_at").and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_f64().filter(|&f| f >= 0.0).map(|f| f as u64))
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        });
        let ts_err = ts_doc.get("error").and_then(|v| v.as_str()).unwrap_or("");
        if !self.feature_enabled(&feat, "appid") {
            add("appstats", true, "轻量模式（AppID 已关闭）".to_string(), "", None);
        } else if ok_at.is_none() && ts_err.is_empty() {
            add("appstats", true, "等待首次采样".to_string(), "", None);
        } else {
            let age = ok_at.map(|t| now.saturating_sub(t));
            let tick_fresh = age.map(|a| a <= 300).unwrap_or(false);
            let appstat_path = self.appstats_read_path();
            let appstat_age = std::fs::metadata(&appstat_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| now.saturating_sub(d.as_secs()));
            let appstat_fresh = appstat_age.map(|a| a <= 600).unwrap_or(true);
            let fresh = tick_fresh && appstat_fresh;
            let detail = match (age, appstat_age) {
                (Some(a), Some(sa)) if !appstat_fresh => {
                    format!("tick {} min ago, appstats.json stale ({} min ago)", a / 60, sa / 60)
                }
                (Some(a), Some(sa)) => {
                    format!("last tick {} min ago, appstats.json {} min ago", a / 60, sa / 60)
                }
                (Some(a), None) => format!("last successful tick {} min ago", a / 60),
                (None, _) => "never recorded a successful tick".to_string(),
            };
            let restart_hint = if primary_sched {
                "/etc/init.d/zorad restart"
            } else {
                "/etc/init.d/zora-watch restart"
            };
            let hint = if fresh {
                String::new()
            } else if !ts_err.is_empty() {
                format!("last error: {ts_err} — {restart_hint}")
            } else {
                restart_hint.to_string()
            };
            add("appstats", fresh, detail, &hint, None);
        }

        let autocfg = self.cache.load_object_or_empty(&self.state_path("auto.json"));
        let auto_on = autocfg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
        let thresh = val_u64(autocfg.get("threshold"));
        add(
            "autoprot",
            auto_on,
            if auto_on {
                format!("on, threshold {thresh}")
            } else {
                "off".to_string()
            },
            "",
            None,
        );

        // dep_probes #1: proxyengine (matches v3 zora.core:4153-4162)
        let engine_info = self.honk.detect_engine().await;
        if engine_info.engine != "none" {
            add(
                "proxyengine",
                true,
                format!("running: {}", engine_info.engine),
                "",
                Some(json!({ "optional": true, "installed": true })),
            );
        } else {
            let installed_proxy = if Path::new("/etc/init.d/honk").exists()
                || Path::new("/usr/bin/honk-core").exists()
                || Path::new("/etc/honk/config.dae").exists()
            {
                Some("honk")
            } else if Path::new("/etc/init.d/openclash").exists() {
                Some("openclash")
            } else if Path::new("/etc/init.d/nikki").exists()
                || Path::new("/etc/config/nikki").exists()
            {
                Some("nikki")
            } else if Path::new("/etc/init.d/mihomo").exists()
                || Path::new("/usr/bin/mihomo").exists()
            {
                Some("mihomo")
            } else if Path::new("/etc/init.d/homeproxy").exists()
                || Path::new("/etc/init.d/sing-box").exists()
            {
                Some("sing-box")
            } else {
                None
            };
            if let Some(inst) = installed_proxy {
                add(
                    "proxyengine",
                    false,
                    format!("{inst} 已安装但未运行"),
                    "proxy ledger has no source; direct conntrack continues",
                    Some(json!({ "optional": true, "installed": true })),
                );
            } else {
                add(
                    "proxyengine",
                    true,
                    "未检测到代理引擎（纯直连模式，可选）".to_string(),
                    "",
                    Some(json!({ "optional": true, "installed": false })),
                );
            }
        }

        // dep_probes #2: qosmate (matches v3 zora.core:4163-4171)
        let qos_doc = self.cache.load_object_or_empty(&self.state_path("qos.json"));
        let n_qos = qos_doc
            .get("rules")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        let qos_installed = Path::new("/etc/init.d/qosmate").exists()
            || Path::new("/etc/config/qosmate").exists();
        if n_qos == 0 {
            add(
                "qosmate",
                true,
                if qos_installed {
                    "no QoS rules"
                } else {
                    "未安装（可选）"
                }
                .to_string(),
                "",
                Some(json!({ "optional": true, "installed": qos_installed })),
            );
        } else {
            let okq = if self.cfg.run_nft_selfcheck {
                match netlink::query_nft_table_summary("dscptag", &[]) {
                    Ok(summary) => summary.table_exists,
                    Err(_) => !run_nft_list_table("dscptag").await.is_empty(),
                }
            } else {
                false
            };
            add(
                "qosmate",
                okq,
                if okq {
                    format!("{n_qos} QoS rule(s), qosmate tables present")
                } else {
                    format!("{n_qos} QoS rule(s) but qosmate's dscptag table is missing")
                },
                if okq {
                    ""
                } else {
                    "QoS priorities have no hfsc classes to land in; check qosmate"
                },
                Some(json!({ "optional": true, "installed": qos_installed || okq })),
            );
        }

        // dep_probes #3: dnsmasq (matches v3 zora.core:4172-4204)
        let dns_running = proc_find_pid_by_name(&procs, "dnsmasq").is_some();
        if !self.feature_enabled(&feat, "adblock") {
            add(
                "dnsmasq",
                dns_running,
                if dns_running {
                    "running (AdBlock 未启用)".to_string()
                } else {
                    "dnsmasq is not running".to_string()
                },
                if dns_running {
                    ""
                } else {
                    "/etc/init.d/dnsmasq restart"
                },
                None,
            );
        } else {
            let dmeta = self.cache.load(&self.state_path("domains.meta.json"));
            let meta_count_val = dmeta.as_deref().and_then(|m| {
                m.get("count")
                    .or_else(|| m.get("names_count"))
                    .or_else(|| m.get("blocked"))
                    .or_else(|| m.get("total"))
            });
            let (dom_enabled, n_dom) = if let (Some(m), Some(cv)) = (dmeta.as_deref(), meta_count_val) {
                (
                    m.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                    val_u64(Some(cv)),
                )
            } else if let Some(doms) = self.cache.load(&self.state_path("domains.json")) {
                let en = doms.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                let cnt = doms
                    .get("names")
                    .and_then(Value::as_object)
                    .map(|m| m.len() as u64)
                    .unwrap_or(0);
                (en, cnt)
            } else {
                (true, 0)
            };
            if !dom_enabled || n_dom == 0 {
                add("dnsmasq", true, "no blocked domains".to_string(), "", None);
            } else {
                let dhcp_raw = read_string_bounded(&self.cfg.dhcp_uci_path, 256 * 1024)
                    .unwrap_or_default();
                let conf_raw = read_string_bounded(Path::new("/etc/dnsmasq.conf"), 256 * 1024)
                    .unwrap_or_default();
                let reg = dhcp_raw.contains("domainblock.servers")
                    || conf_raw.contains("domainblock.servers");
                let okd = dns_running && reg;
                add(
                    "dnsmasq",
                    okd,
                    if okd {
                        format!("{n_dom} blocked domain(s), dnsmasq running")
                    } else if !dns_running {
                        format!("{n_dom} blocked domain(s) but dnsmasq is not running")
                    } else {
                        format!(
                            "{n_dom} blocked domain(s) but dnsmasq has not registered our domainblock file"
                        )
                    },
                    if okd {
                        ""
                    } else {
                        "domain blocklist is not being served; check dnsmasq"
                    },
                    None,
                );
            }
        }

        let all_ok = checks
            .iter()
            .all(|c| c.get("ok").and_then(|v| v.as_bool()).unwrap_or(true));

        json!({
            "success": true,
            "running": true,
            "ok": all_ok,
            "checks": checks,
        })
    }

    // =========================================================================
    // 12. feedlist (uses SummaryCache + domains.meta.json — ZERO multi-MB DOMs!)
    // =========================================================================
    fn rpc_feedlist(&self) -> Value {
        let fdoc = self
            .cache
            .load_object_or_empty(&self.state_path("feeds.json"));
        let ips_summary = self
            .summaries
            .blocked_ips_summary(&self.state_path("blocked_ips.json"));
        let dmeta = self
            .cache
            .load_object_or_empty(&self.state_path("domains.meta.json"));
        let apps_summary = self
            .summaries
            .apps_feed_summary(&self.state_path("apps.json"));

        let ip_counts = &ips_summary.feed_counts;

        let mut dom_counts: HashMap<String, u64> = HashMap::new();
        if let Some(fc) = dmeta.get("feed_counts").and_then(|v| v.as_object()) {
            for (fid, cnt) in fc {
                if !fid.is_empty() {
                    dom_counts.insert(fid.clone(), val_u64(Some(cnt)));
                }
            }
        }

        let app_counts = &apps_summary.feed_counts;
        let apps_total = apps_summary.total_apps;

        let mut out = Vec::new();
        if let Some(feeds) = fdoc.get("feeds").and_then(|v| v.as_array()) {
            for fd in feeds {
                let fid = json_id_opt(fd.get("id")).unwrap_or_default();
                let kind = fd
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("ip");
                let imported = match kind {
                    "domain" => dom_counts.get(&fid).copied().unwrap_or(0),
                    "geosite" | "app" | "urlpack" => app_counts
                        .get(&fid)
                        .copied()
                        .unwrap_or_else(|| val_u64(fd.get("last_count"))),
                    _ => ip_counts.get(&fid).copied().unwrap_or(0),
                };
                out.push(json!({
                    "id": fd.get("id"),
                    "name": fd.get("name"),
                    "url": fd.get("url"),
                    "enabled": fd.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
                    "imported": imported,
                    "last": fd.get("last"),
                    "last_count": fd.get("last_count"),
                    "interval": val_u64(fd.get("interval")),
                    "kind": kind,
                    "cls": fd.get("cls"),
                    "last_error": fd.get("last_error"),
                    "skipped": val_u64(fd.get("last_skipped")),
                    "allow_count": val_u64(fd.get("last_allow")),
                    "total": fd.get("last_total"),
                    "truncated": fd.get("last_truncated"),
                }));
            }
        }

        json!({
            "success": true,
            "running": true,
            "feeds": out,
            "apps_count": apps_total,
        })
    }

    // =========================================================================
    // 13. feedpresets (exact 6 presets matching commit 625c765)
    // =========================================================================
    fn rpc_feedpresets(&self) -> Value {
        json!({
            "success": true,
            "running": true,
            "presets": [
                {
                    "id": "anti-ad",
                    "group": "adblock",
                    "name": "Anti-AD (CN)",
                    "kind": "domain",
                    "interval": 86400,
                    "url": "https://raw.githubusercontent.com/privacy-protection-tools/anti-AD/master/anti-ad-domains.txt",
                    "desc_zh": "中文高命中广告与追踪过滤，兼顾国内 App 体验",
                    "desc_en": "Popular China-focused ad & tracker filter list"
                },
                {
                    "id": "adguard-dns",
                    "group": "adblock",
                    "name": "AdGuard DNS Filter",
                    "kind": "domain",
                    "interval": 86400,
                    "url": "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
                    "desc_zh": "AdGuard 官方 DNS 综合规则（支持 ||domain^ 与 @@ 放行）",
                    "desc_en": "Official AdGuard DNS filter (||domain^ & @@ allow rules)"
                },
                {
                    "id": "hagezi-light",
                    "group": "adblock",
                    "name": "HaGeZi Multi Light",
                    "kind": "domain",
                    "interval": 86400,
                    "url": "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/light.txt",
                    "desc_zh": "轻量级低误杀规则，适合低内存路由器",
                    "desc_en": "Lightweight low-false-positive list for small routers"
                },
                {
                    "id": "zora-urlpack-cn",
                    "group": "appid",
                    "kind": "urlpack",
                    "name": "v2fly 中文应用扩展库",
                    "desc_zh": "829 个中文应用名 + 16,700+ 域名（MIT · 489 KB · 随时可删）",
                    "desc_en": "829 Chinese app names + 16.7k domains (MIT · 489 KB · deletable)",
                    "url": "https://raw.githubusercontent.com/appdpi/appdpi/main/rules/appdpi.urlpack",
                    "interval": 604800
                },
                {
                    "id": "loyalsoldier-geosite",
                    "group": "appid",
                    "kind": "geosite",
                    "name": "Loyalsoldier GeoSite",
                    "desc_zh": "主流社区 V2Ray geosite.dat 扩展识别库（随时可删）",
                    "desc_en": "Popular community V2Ray geosite.dat AppID pack (deletable)",
                    "url": "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat",
                    "interval": 604800
                },
                {
                    "id": "v2fly-dlc",
                    "group": "appid",
                    "kind": "geosite",
                    "name": "v2fly 官方 GeoSite (dlc.dat)",
                    "desc_zh": "v2fly/domain-list-community 官方上游构建（MIT · 随时可删）",
                    "desc_en": "Official v2fly/domain-list-community upstream build (MIT · deletable)",
                    "url": "https://github.com/v2fly/domain-list-community/releases/latest/download/dlc.dat",
                    "interval": 604800
                }
            ]
        })
    }

    // =========================================================================
    // 14. geoipstatus
    // =========================================================================
    fn rpc_geoipstatus(&self) -> Value {
        let mut val = serde_json::to_value(self.geoip.status()).unwrap_or_else(|_| {
            json!({ "success": false, "error": "failed to serialize geoip status" })
        });
        if let Some(m) = val.as_object_mut() {
            m.insert("running".to_string(), json!(true));
        }
        val
    }

    // =========================================================================
    // 15. wgget
    // =========================================================================
    pub(crate) async fn rpc_wgget(&self) -> Value {
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "wg") {
            return json!({
                "success": true,
                "running": true,
                "disabled": true,
                "feature_enabled": false,
                "peers": [],
                "addresses": [],
            });
        }

        let meta = self
            .cache
            .load_object_or_empty(&self.state_path("wg-peers.json"));
        let meta_peers = meta.get("peers").and_then(|v| v.as_object());
        let server_pub = meta
            .get("server_public_key")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let (engine, mut conf) = if let Some(raw) = read_string_bounded(&self.cfg.wg_conf_path, 256 * 1024) {
            ("wireguard-go".to_string(), parse_wg_ini(&raw))
        } else if let Some(sb) = self.cache.load(&self.cfg.wg_sb_conf_path) {
            let mut c = crate::state::WgConf::default();
            if let Some(eps) = sb.get("endpoints").and_then(|v| v.as_array()) {
                if let Some(ep) = eps.iter().find(|e| e.get("type").and_then(|v| v.as_str()) == Some("wireguard")) {
                    c.listen_port = ep
                        .get("listen_port")
                        .and_then(|v| v.as_u64())
                        .and_then(|p| u16::try_from(p).ok());
                    c.mtu = ep
                        .get("mtu")
                        .and_then(|v| v.as_u64())
                        .and_then(|m| u16::try_from(m).ok());
                    if let Some(addrs) = ep.get("address").and_then(|v| v.as_array()) {
                        for a in addrs {
                            if let Some(s) = a.as_str() {
                                c.addresses.push(s.to_string());
                            }
                        }
                    }
                    if let Some(peers) = ep.get("peers").and_then(|v| v.as_array()) {
                        for p in peers {
                            let pk = p.get("public_key").and_then(|v| v.as_str()).unwrap_or("");
                            if pk.is_empty() {
                                continue;
                            }
                            let aips = p
                                .get("allowed_ips")
                                .and_then(|v| v.as_array())
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|x| x.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default();
                            c.peers.push(crate::state::WgConfPeer {
                                public_key: pk.to_string(),
                                allowed_ips: aips,
                                endpoint: String::new(),
                                description: String::new(),
                            });
                        }
                    }
                }
            }
            ("sing-box".to_string(), c)
        } else {
            return json!({
                "success": false,
                "running": true,
                "error": "no WireGuard engine detected",
                "peers": [],
                "addresses": [],
            });
        };

        let uapi = read_wg_uapi_socket(&self.cfg.wg_sock_path).await;
        if conf.listen_port.is_none() {
            conf.listen_port = uapi.as_ref().and_then(|u| u.listen_port);
        }

        // Populate addresses when wg0.conf omits `Address =`:
        // live wg0 IPv4 -> wg-peers.json `address` -> ["10.66.0.1/24"] (matches wg.lua:459-464).
        if conf.addresses.is_empty() {
            let live_addrs = read_wg_live_ipv4("wg0").await;
            if !live_addrs.is_empty() {
                conf.addresses = live_addrs;
            } else {
                let mut meta_addrs = Vec::new();
                if let Some(arr) = meta.get("address").and_then(Value::as_array) {
                    for v in arr {
                        if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                            meta_addrs.push(s.to_string());
                        }
                    }
                } else if let Some(s) = meta
                    .get("address")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    meta_addrs.push(s.to_string());
                }
                if !meta_addrs.is_empty() {
                    conf.addresses = meta_addrs;
                } else {
                    conf.addresses = vec!["10.66.0.1/24".to_string()];
                }
            }
        }
        let version = self.read_wg_version(&engine).await;

        let now = now_unix_secs();
        let mut online_cnt = 0usize;
        let mut peers_out = Vec::with_capacity(conf.peers.len());
        for p in &conf.peers {
            let live = uapi.as_ref().and_then(|u| u.peers.get(&p.public_key));
            let hs = live.map(|l| l.last_handshake).unwrap_or(0);
            let is_on = hs > 0 && now.saturating_sub(hs) <= 180;
            if is_on {
                online_cnt += 1;
            }
            let mname = meta_peers
                .and_then(|m| m.get(&p.public_key))
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let ep_str = live
                .map(|l| l.endpoint.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(p.endpoint.as_str());
            let ep_ip = extract_ep_ip(ep_str);
            let ep_geo = if !ep_ip.is_empty() {
                self.geoip.short(&ep_ip)
            } else {
                String::new()
            };
            let first = p.allowed_ips.first().map(|s| s.as_str()).unwrap_or("");
            let tunnel_ip = first.split('/').next().unwrap_or("").to_string();

            peers_out.push(json!({
                "name": if !mname.is_empty() { mname } else { &p.description },
                "public_key": &p.public_key,
                "allowed_ips": &p.allowed_ips,
                "tunnel_ip": tunnel_ip,
                "endpoint": ep_str,
                "endpoint_geo": ep_geo,
                "last_handshake": hs,
                "rx_bytes": live.map(|l| l.rx_bytes).unwrap_or(0),
                "tx_bytes": live.map(|l| l.tx_bytes).unwrap_or(0),
                "online": is_on,
            }));
        }

        let procs = scan_procs();
        let listening = conf.listen_port.map(udp_port_listening).unwrap_or(false);
        let service_running = uapi.is_some()
            || Path::new("/sys/class/net/wg0").exists()
            || proc_find_pid_by_cmdline(&procs, "wireguard-go").is_some()
            || proc_find_pid_by_cmdline(&procs, "wg-home/config.json").is_some();

        // MTU priority: live /sys/class/net/wg0/mtu -> wg0.conf / sing-box -> wg-peers.json -> 1280
        let sys_mtu = read_sys_net_attr("wg0", "mtu")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&m| (576..=9000).contains(&m));
        let conf_mtu = conf
            .mtu
            .map(u32::from)
            .filter(|&m| (576..=9000).contains(&m));
        let meta_mtu = meta
            .get("mtu")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .and_then(|m| u32::try_from(m).ok())
            .filter(|&m| (576..=9000).contains(&m));
        let mtu: u32 = sys_mtu.or(conf_mtu).or(meta_mtu).unwrap_or(1280);

        json!({
            "success": true,
            "running": true,
            "engine": engine,
            "interface": "wg0",
            "listen_port": conf.listen_port,
            "addresses": conf.addresses,
            "mtu": mtu,
            "server_public_key": server_pub,
            "endpoint_host": "",
            "listening": listening,
            "service_running": service_running,
            "enabled": crate::rpc_write_proxy_wg::probe_wg_autostart_enabled(&self.cfg.uci_dir),
            "version": version,
            "online_peers": online_cnt,
            "peers": peers_out,
        })
    }

    // =========================================================================
    // 16. tunnelsget (pure /proc + /sys/class/net, ZERO shell forks)
    // =========================================================================
    async fn rpc_tunnelsget(&self) -> Value {
        let procs = scan_procs();
        let net_devs = list_sys_net_devs();
        self.build_tunnels_snapshot(&procs, &net_devs).await
    }

    pub(crate) async fn build_tunnels_snapshot(&self, procs: &[ProcEntry], net_devs: &[String]) -> Value {
        let wg = self.rpc_wgget().await;
        let wg_ok = wg.get("success").and_then(|v| v.as_bool()).unwrap_or(false)
            && !wg.get("disabled").and_then(|v| v.as_bool()).unwrap_or(false);
        let wg_port = wg
            .get("listen_port")
            .and_then(|v| v.as_u64())
            .map(|p| format!("UDP :{p}"))
            .unwrap_or_default();
        let wg_prov = json!({
            "id": "wireguard",
            "kind": "vpn",
            "label": "WireGuard",
            "installed": wg_ok,
            "running": wg_ok && wg.get("service_running").and_then(|v| v.as_bool()).unwrap_or(false),
            "managed": true,
            "engine": wg.get("engine").and_then(|v| v.as_str()).unwrap_or(""),
            "interface": wg.get("interface").and_then(|v| v.as_str()).unwrap_or("wg0"),
            "listen": wg_port,
            "peer_count": wg.get("peers").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
            "online_peers": wg.get("online_peers").and_then(|v| v.as_u64()).unwrap_or(0),
            "ips": wg.get("addresses").cloned().unwrap_or_else(|| json!([])),
            "detail": wg.get("version").and_then(|v| v.as_str()).unwrap_or(""),
        });

        let ts_inst = ["/usr/sbin/tailscaled", "/usr/bin/tailscaled", "/usr/bin/tailscale", "/etc/init.d/tailscale"]
            .iter()
            .any(|p| Path::new(p).exists());
        let ts_run = net_devs.iter().any(|d| d == "tailscale0")
            || (ts_inst && proc_find_pid_by_name(procs, "tailscaled").is_some());
        let ts_prov = json!({
            "id": "tailscale",
            "kind": "mesh",
            "label": "Tailscale",
            "installed": ts_inst || ts_run,
            "running": ts_run,
            "managed": false,
            "engine": if ts_inst || ts_run { "tailscaled" } else { "" },
            "interface": if ts_run { "tailscale0" } else { "" },
            "listen": "",
            "peer_count": 0,
            "online_peers": 0,
            "ips": [],
            "detail": "",
        });

        let zt_inst = ["/usr/bin/zerotier-one", "/usr/sbin/zerotier-one", "/etc/init.d/zerotier"]
            .iter()
            .any(|p| Path::new(p).exists());
        let zt_ifaces: Vec<&String> = net_devs.iter().filter(|d| d.starts_with("zt")).collect();
        let zt_run =
            !zt_ifaces.is_empty() || (zt_inst && proc_find_pid_by_name(procs, "zerotier-one").is_some());
        let zt_detail = if zt_ifaces.is_empty() {
            String::new()
        } else if zt_ifaces.len() == 1 {
            "1 network".to_string()
        } else {
            format!("{} networks", zt_ifaces.len())
        };
        let zt_prov = json!({
            "id": "zerotier",
            "kind": "mesh",
            "label": "ZeroTier",
            "installed": zt_inst || zt_run,
            "running": zt_run,
            "managed": false,
            "engine": if zt_inst || zt_run { "zerotier-one" } else { "" },
            "interface": zt_ifaces.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(","),
            "listen": "",
            "peer_count": 0,
            "online_peers": 0,
            "ips": [],
            "detail": zt_detail,
        });

        let (sh_inst, sh_run, sh_eng, sh_listen, sh_detail) =
            probe_socks_http_readonly(&self.cfg.uci_dir, procs, &self.cache);
        let sh_prov = json!({
            "id": "socks_http",
            "kind": "proxy_inbound",
            "label": "SOCKS5 / HTTP",
            "installed": sh_inst,
            "running": sh_run,
            "managed": false,
            "engine": sh_eng,
            "interface": "",
            "listen": sh_listen,
            "peer_count": 0,
            "online_peers": 0,
            "ips": [],
            "detail": sh_detail,
        });

        let (hp_inst, hp_run, hp_eng, hp_listen, hp_detail) =
            probe_https_proxy_readonly(&self.cfg.uci_dir, procs);
        let hp_prov = json!({
            "id": "https_proxy",
            "kind": "proxy_inbound",
            "label": "HTTPS / Reverse Proxy",
            "installed": hp_inst,
            "running": hp_run,
            "managed": false,
            "engine": hp_eng,
            "interface": "",
            "listen": hp_listen,
            "peer_count": 0,
            "online_peers": 0,
            "ips": [],
            "detail": hp_detail,
        });

        let providers = vec![wg_prov, ts_prov, zt_prov, sh_prov, hp_prov];
        let installed = providers
            .iter()
            .filter(|p| p.get("installed").and_then(|v| v.as_bool()).unwrap_or(false))
            .count();
        let active = providers
            .iter()
            .filter(|p| p.get("running").and_then(|v| v.as_bool()).unwrap_or(false))
            .count();

        json!({
            "success": true,
            "running": true,
            "providers": providers,
            "summary": {
                "installed": installed,
                "active": active,
            }
        })
    }

    // =========================================================================
    // 17. list (STRICTLY READ-ONLY: probe ignored/disabled in M1!)
    // =========================================================================
    pub(crate) fn rpc_list(&self, params: &Value) -> Value {
        let _probe_ignored_in_m1 = param_bool(params, "probe", false);
        let rows = self.collect_devices_readonly();
        let mut blocked_count = 0usize;
        let devices: Vec<Value> = rows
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

        json!({
            "success": true,
            "running": true,
            "devices": devices,
            "blocked_count": blocked_count,
            "rule_file": self.cfg.rule_file.to_string_lossy(),
        })
    }

    // =========================================================================
    // 18. ebpfstats
    // =========================================================================
    pub(crate) fn rpc_ebpfstats(&self) -> Value {
        let stats = self.ebpf.stats();
        let samples = self.ebpf.dns_snapshot(30);
        let wal_st = self.wal_status_with_stats(&stats);
        let cred = self.build_memory_credibility(&stats, &wal_st);
        json!({
            "success": true,
            "running": true,
            "active": stats.active,
            "degraded_reason": &stats.degraded_reason,
            "attached": &stats.attached,
            "l2_packets": stats.l2_packets,
            "l3_packets": stats.l3_packets,
            "v4_packets": stats.v4_packets,
            "v6_packets": stats.v6_packets,
            "dns_events_sent": stats.dns_events_sent,
            "dns_events_dropped": stats.dns_events_dropped,
            "dns_cache_entries": stats.dns_cache_entries,
            "ip_map_entries": stats.ip_map_entries,
            "ip_map_capacity": stats.ip_map_capacity,
            "ip_map_truncated": stats.ip_map_truncated,
            "ip_counters": &stats.ip_counters,
            "stats": &stats,
            "dns_samples": samples,
            "wal": &wal_st,
            "memory": {
                "rss_kb": cred.rss_kb,
                "hwm_kb": cred.hwm_kb,
                "soft_limit_kb": cred.soft_limit_kb,
                "hard_limit_kb": cred.hard_limit_kb,
                "pressure": &cred.pressure,
            },
            "credibility": &cred,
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

    pub(crate) fn load_presence_lite(&self) -> Option<PresenceLiteSlim> {
        read_json_typed::<PresenceLiteSlim>(&self.tmp_path("zora-presence.json"))
            .filter(|v| v.devs.is_some())
            .or_else(|| {
                read_json_typed::<PresenceLiteSlim>(&self.state_path("presence.json"))
                    .filter(|v| v.devs.is_some())
            })
    }

    pub(crate) fn load_presence_full(&self) -> Option<PresenceFullSlim> {
        read_json_typed::<PresenceFullSlim>(&self.tmp_path("zora-presence.json"))
            .filter(|v| v.devs.is_some())
            .or_else(|| {
                read_json_typed::<PresenceFullSlim>(&self.state_path("presence.json"))
                    .filter(|v| v.devs.is_some())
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
            return LanInfo::new(primary_dev, primary_ip, devs, subnets);
        }

        let primary_ip = read_uci_option(&net_uci_path, "lan", "ipaddr")
            .unwrap_or_else(|| "192.168.1.1".to_string());
        let primary_dev = read_uci_option(&net_uci_path, "lan", "device")
            .or_else(|| read_uci_option(&net_uci_path, "lan", "ifname"))
            .unwrap_or_else(|| "br-lan".to_string());
        let devs = collect_lan_devs(&primary_dev, &[], uci_raw.as_deref(), &sys_devs, &wan_devs);
        LanInfo::new(primary_dev, primary_ip, devs, Vec::new())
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
                let last_s = pdoc.last_sample;
                if last_s > 0 && now.saturating_sub(last_s) <= 120 {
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
        let mut arp_by_mac: HashMap<String, (String, bool)> = HashMap::new();
        let mut arp_live_by_mac: HashSet<String> = HashSet::new();
        let mut arp_stale_by_mac: HashSet<String> = HashSet::new();

        let mut record_v4_neigh = |mac: String, ip: String, is_live: bool, is_stale: bool| {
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

        let mut add = |raw_mac: &str, ip: &str, host: &str, online: bool, prefer_ip: bool| {
            let Some(norm) = normalize_mac(raw_mac) else {
                return;
            };
            let mac = resolve_alias(&norm);
            let eff_online = pres_online.get(&mac).copied().unwrap_or(online);
            let neigh_stale = !arp_live_by_mac.contains(&mac) && arp_stale_by_mac.contains(&mac);
            if let Some(existing) = by_mac.get_mut(&mac) {
                if !ip.is_empty() && (existing.ip.is_empty() || prefer_ip) {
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

        // Seed from ONLY the exact 4 v3 sources:
        // 1. DHCP leases
        for l in &leases {
            let static_host = static_by_mac
                .get(&l.mac)
                .map(|(_, h)| h.as_str())
                .filter(|s| !s.is_empty());
            let host = static_host.unwrap_or(l.host.as_str());
            add(&l.mac, &l.ip, host, is_arp_live(&l.mac), false);
        }
        // 2. UCI static hosts (/etc/config/dhcp)
        for s in &statics {
            add(&s.mac, &s.ip, &s.host, is_arp_live(&s.mac), false);
        }
        // 3. Kernel IPv4 neighbors (live -> online=true and beats stale lease/static IP)
        let mut neigh_macs: Vec<&String> = arp_by_mac.keys().collect();
        neigh_macs.sort();
        for mac in neigh_macs {
            if let Some((ip, live)) = arp_by_mac.get(mac) {
                add(mac, ip, "", *live || is_arp_live(mac), *live);
            }
        }
        // 4. Blocked state (/etc/zora/blocked.json)
        if let Some(m) = blocked.as_object() {
            for (mac, st) in m {
                let ip = st.get("ip").and_then(|v| v.as_str()).unwrap_or("");
                let host = st.get("host").and_then(|v| v.as_str()).unwrap_or("");
                add(mac, ip, host, is_arp_live(mac), false);
            }
        }

        order
            .into_iter()
            .filter_map(|m| by_mac.remove(&m))
            .collect()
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

        let dnshits = self
            .cache
            .load(&self.tmp_path("zora-dnshits.json"))
            .or_else(|| self.cache.load(&self.state_path("dnshits.json")))
            .unwrap_or_else(|| Arc::new(json!({})));
        let hits = dnshits
            .get("recent")
            .or_else(|| dnshits.get("hits"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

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

        json!({
            "success": true,
            "running": true,
            "feature_enabled": true,
            "domain_log": caps.get("domain_log").and_then(|v| v.as_bool()).unwrap_or(false),
            "range": "24h",
            "hits": hits,
            "top_domains": [],
            "hit_count": hits.len(),
            "top_clients": [],
            "series": [],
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
        let rules = s
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let schedules = self.build_sched_public_rules(&rules, now_unix_secs() as i64);
        json!({
            "groups": g.get("groups").cloned().unwrap_or_else(|| json!([])),
            "ports": p.get("rules").cloned().unwrap_or_else(|| json!([])),
            "presets": [],
            "schedules": schedules,
        })
    }

    fn compute_cpu_pct(&self, now: u64, load1_str: &str, cpu_cores: usize) -> f64 {
        let stat_raw = read_string_bounded(Path::new("/proc/stat"), 4096);
        self.compute_cpu_pct_from_stat(stat_raw.as_deref(), now, load1_str, cpu_cores)
    }

    fn compute_cpu_pct_from_stat(
        &self,
        stat_raw: Option<&str>,
        now: u64,
        load1_str: &str,
        cpu_cores: usize,
    ) -> f64 {
        let fallback_pct = || {
            let l1 = load1_str.trim().parse::<f64>().unwrap_or(0.0);
            let cores = cpu_cores.max(1) as f64;
            let raw = ((l1 / cores) * 100.0).clamp(0.0, 100.0);
            (raw * 10.0).round() / 10.0
        };

        let Some((total, idle_all)) = stat_raw.and_then(parse_proc_stat_cpu) else {
            return fallback_pct();
        };

        let prev = {
            let guard = self.cpu_prev.lock().unwrap_or_else(|e| e.into_inner());
            *guard
        }
        .or_else(|| {
            let doc = self.cache.load(&self.tmp_path("zora-cpu-stat"))?;
            let pt = doc.get("total").and_then(Value::as_u64)?;
            let pi = doc.get("idle").and_then(Value::as_u64)?;
            let pp = doc.get("pct").and_then(Value::as_f64).unwrap_or_else(fallback_pct);
            Some((pt, pi, pp))
        });

        let pct = match prev {
            Some((prev_total, prev_idle, prev_pct)) => {
                if total > prev_total {
                    let dt_total = total - prev_total;
                    let dt_idle = idle_all.saturating_sub(prev_idle).min(dt_total);
                    (((dt_total - dt_idle) as f64 * 1000.0) / (dt_total as f64)).round() / 10.0
                } else {
                    prev_pct
                }
            }
            None => fallback_pct(),
        };

        {
            let mut guard = self.cpu_prev.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some((total, idle_all, pct));
        }

        if !self.cfg.read_only {
            let payload = json!({
                "total": total,
                "idle": idle_all,
                "pct": pct,
                "ts": now,
            });
            let _ = fs::write(self.tmp_path("zora-cpu-stat"), payload.to_string());
        }
        pct
    }

    async fn read_wg_version(&self, engine: &str) -> String {
        let (bin, arg, cache_name) = match engine {
            "wireguard-go" => ("/usr/bin/wireguard-go", "--version", "zora-wgo-ver.json"),
            "kernel" => ("/usr/bin/wg", "--version", "zora-wg-ver.json"),
            "sing-box" => ("/usr/bin/sing-box", "version", "zora-sb-ver.json"),
            _ => return String::new(),
        };
        let cache_path = self.tmp_path(cache_name);
        let bin_key = fs::metadata(bin)
            .ok()
            .map(|m| format!("{bin}:{}:{}", m.mtime(), m.size()));

        if let Some(doc) = self.cache.load(&cache_path) {
            let cached_val = doc
                .get("val")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(val) = cached_val {
                let key_ok = match (&bin_key, doc.get("key").and_then(Value::as_str)) {
                    (Some(cur_k), Some(disk_k)) => cur_k == disk_k,
                    _ => true,
                };
                if key_ok {
                    return val.to_string();
                }
            }
        }

        let fut = Command::new(bin).arg(arg).output();
        let val = match timeout(Duration::from_millis(1500), fut).await {
            Ok(Ok(out)) => {
                let s_out = String::from_utf8_lossy(&out.stdout);
                let first_out = s_out.lines().map(str::trim).find(|l| !l.is_empty());
                if let Some(l) = first_out {
                    l.to_string()
                } else {
                    let s_err = String::from_utf8_lossy(&out.stderr);
                    s_err
                        .lines()
                        .map(str::trim)
                        .find(|l| !l.is_empty())
                        .unwrap_or("")
                        .to_string()
                }
            }
            _ => String::new(),
        };

        if !val.is_empty() && !self.cfg.read_only {
            let payload = json!({
                "key": bin_key.unwrap_or_default(),
                "val": &val,
            });
            let _ = fs::write(cache_path, payload.to_string());
        }
        val
    }
}

// =============================================================================
// Trait Impls: zora_ubus::UbusHandler & zora_api::RpcDispatcher
// =============================================================================

#[async_trait]
impl UbusHandler for ZoraDispatcher {
    async fn invoke(&self, method: &str, params: Value) -> Result<Value, UbusInvokeError> {
        let known = crate::is_read_only_rpc(method)
            || crate::is_write_method(method)
            || crate::is_internal_only_rpc(method);
        if !known {
            return Err(UbusInvokeError::method_not_found(method));
        }
        if self.cfg.read_only && !crate::is_read_only_rpc(method) {
            return Err(UbusInvokeError::new(
                zora_ubus::UBUS_STATUS_PERMISSION_DENIED,
                format!("daemon is running in --read-only mode; RPC '{method}' rejected"),
            ));
        }
        self.dispatch_rpc(method, params)
            .await
            .map_err(UbusInvokeError::unknown)
    }
}

#[async_trait]
impl RpcDispatcher for ZoraDispatcher {
    fn schema(&self) -> Value {
        crate::rpc_schema_json_with_mode(self.cfg.read_only)
    }

    fn is_allowed_external(&self, method: &str) -> bool {
        is_allowed_external(method)
    }

    fn is_write_method(&self, method: &str) -> bool {
        is_write_method(method)
    }

    async fn dispatch(&self, method: &str, params: Value) -> Result<Value, RpcDispatchError> {
        if !is_allowed_external(method) {
            return Err(RpcDispatchError::new(
                403,
                format!("RPC method '{method}' is not allowed over external API"),
            ));
        }
        if self.cfg.read_only && is_write_method(method) {
            return Err(RpcDispatchError::new(
                403,
                format!("daemon is running in --read-only mode; write RPC '{method}' rejected"),
            ));
        }
        self.dispatch_rpc(method, params)
            .await
            .map_err(|e| RpcDispatchError::new(500, e))
    }

    async fn ws_snapshot(&self) -> Value {
        let ts = now_unix_secs();
        let status = self.rpc_status();
        let trafficlive = self.rpc_trafficlive(&json!({ "range": "today" })).await;
        let ebpf = self.rpc_ebpfstats();
        json!({
            "type": "telemetry",
            "ts": ts,
            "status": status,
            "trafficlive": trafficlive,
            "ebpf": ebpf,
        })
    }

    fn note_live_demand(&self, want_1s: bool) {
        if want_1s {
            self.note_1s_demand();
        }
    }

    fn wants_1s_broadcast(&self) -> bool {
        !self.cfg.read_only && self.is_1s_demand_active()
    }
}

// =============================================================================
// Internal Data Structures & Pure Helpers
// =============================================================================

#[derive(Debug, Default, Deserialize)]
struct DnsIpEntrySlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    h: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    t: u64,
    #[serde(default, deserialize_with = "de_string_or_default")]
    a: String,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct TrafficBucketSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) du: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) dd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) pu: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) pd: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) wrx: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) wtx: u64,
    #[serde(default, deserialize_with = "de_dev_4way_map")]
    pub(crate) dev: HashMap<String, [u64; 4]>,
}

#[derive(Debug, Default, Deserialize)]
struct TrafficHistSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    hours: Option<HashMap<String, MaybeObj<TrafficBucketSlim>>>,
    #[serde(default, deserialize_with = "de_opt_map")]
    days: Option<HashMap<String, MaybeObj<TrafficBucketSlim>>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct TrafficBucketDevOnly {
    #[serde(default, deserialize_with = "de_dev_4way_map")]
    pub(crate) dev: HashMap<String, [u64; 4]>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct TrafficHistHoursSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(crate) hours: Option<HashMap<String, MaybeObj<TrafficBucketDevOnly>>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceDevLite {
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ip: String,
    #[serde(default, deserialize_with = "de_opt_bool")]
    pub(crate) online: Option<bool>,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) last_seen: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) online_since: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) first_seen: u64,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceLiteSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) last_sample: u64,
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(crate) devs: Option<HashMap<String, MaybeObj<PresenceDevLite>>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceDevFull {
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) vendor: String,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    pub(crate) online: bool,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) online_since: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) offline_since: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) last_seen: u64,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) first_seen: u64,
    #[serde(default, deserialize_with = "de_u64_map_or_empty")]
    pub(crate) slots: HashMap<String, u64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct PresenceEventSlim {
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) ts: u64,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub(crate) kind: Option<String>,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) mac: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) ip: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) name: String,
    #[serde(default, deserialize_with = "de_string_or_default")]
    pub(crate) vendor: String,
    #[serde(default, deserialize_with = "de_u64_lenient")]
    pub(crate) duration_s: u64,
    #[serde(default, deserialize_with = "de_bool_or_false")]
    pub(crate) inferred: bool,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PresenceFullSlim {
    #[serde(default, deserialize_with = "de_opt_map")]
    pub(crate) devs: Option<HashMap<String, MaybeObj<PresenceDevFull>>>,
    #[serde(default, deserialize_with = "de_vec_or_empty")]
    pub(crate) events: Vec<PresenceEventSlim>,
}

pub(crate) struct DeviceRow {
    pub(crate) mac: String,
    pub(crate) ip: String,
    pub(crate) ipv6: Vec<String>,
    pub(crate) host: String,
    pub(crate) name: String,
    pub(crate) online: bool,
    pub(crate) neigh_stale: bool,
    pub(crate) blocked: bool,
    pub(crate) vendor: String,
    pub(crate) device_type: String,
    pub(crate) icon: String,
    pub(crate) first_seen: u64,
    pub(crate) first_assumed: bool,
    pub(crate) is_new: bool,
    pub(crate) aliases: Vec<String>,
}

/// In-memory flash-wear throttle buffer for `final_watch` (`zora-final-seen.json` + `final_seen.json`).
#[derive(Debug, Default)]
pub(crate) struct FinalWatchMem {
    pub(crate) buf: HashMap<String, (u64, u64)>,
    pub(crate) buf_hour: u64,
    pub(crate) last_hour: u64,
    pub(crate) last_flush_ts: u64,
    pub(crate) last_ckpt_ts: u64,
    pub(crate) ckpt_dirty: bool,
}

/// Active flow metadata tracked across 2s `honkpoll` ticks until reaped into `flow_log`.
#[derive(Debug, Clone)]
pub(crate) struct ActiveFlowMeta {
    pub start_ts: u64,
    pub last_seen: u64,
    pub client_ip: String,
    pub client_name: String,
    pub domain: String,
    pub dst_ip: String,
    pub dst_port: u16,
    pub proto: String,
    pub app: String,
    pub outbound: String,
    pub node: String,
    pub mode: String,
    pub is_final: bool,
    pub up: u64,
    pub dn: u64,
}

/// Compact, zero-false-positive exact/suffix domain set stored as a single sorted,
/// deduplicated UTF-8 byte buffer (`data`) plus a `u32` offset array (`offsets`).
///
/// For ~110k domains (~2.2 MiB of ASCII text), this consumes ~2.64 MiB across 2 flat
/// heap allocations instead of ~7–11 MiB across 110k+ fragmented `HashSet<String>` slots.
#[derive(Debug, Default)]
pub(crate) struct CompactDomainSet {
    data: Box<[u8]>,
    offsets: Box<[u32]>,
}

impl CompactDomainSet {
    /// Build a compact sorted, deduplicated set from a flat raw byte buffer and `(start, end)`
    /// byte ranges of already-normalized (trimmed, trailing-dot stripped, ASCII-lowercased)
    /// non-empty domains.
    pub(crate) fn from_raw_parts(raw_data: &[u8], mut ranges: Vec<(u32, u32)>) -> Self {
        if ranges.is_empty() {
            return Self::default();
        }
        ranges.sort_unstable_by(|&(a0, a1), &(b0, b1)| {
            raw_data[a0 as usize..a1 as usize].cmp(&raw_data[b0 as usize..b1 as usize])
        });
        ranges.dedup_by(|a, b| {
            raw_data[a.0 as usize..a.1 as usize] == raw_data[b.0 as usize..b.1 as usize]
        });

        let total_bytes: usize = ranges.iter().map(|&(s, e)| (e - s) as usize).sum();
        let mut data = Vec::with_capacity(total_bytes);
        let mut offsets = Vec::with_capacity(ranges.len() + 1);
        offsets.push(0u32);
        for (s, e) in ranges {
            let slice = &raw_data[s as usize..e as usize];
            if data.len().saturating_add(slice.len()) > u32::MAX as usize {
                break;
            }
            data.extend_from_slice(slice);
            offsets.push(data.len() as u32);
        }
        if offsets.len() <= 1 {
            return Self::default();
        }
        Self {
            data: data.into_boxed_slice(),
            offsets: offsets.into_boxed_slice(),
        }
    }

    /// Build from an iterator of domain strings (normalizing whitespace, trailing dots, and ASCII case).
    #[cfg(test)]
    pub(crate) fn from_iter_normalized<I, S>(iter: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut raw_data = Vec::new();
        let mut ranges = Vec::new();
        for item in iter {
            let trimmed = item.as_ref().trim().trim_end_matches('.');
            if trimmed.is_empty() {
                continue;
            }
            let start = raw_data.len();
            if start.saturating_add(trimmed.len()) > u32::MAX as usize {
                break;
            }
            raw_data.extend(trimmed.bytes().map(|b| b.to_ascii_lowercase()));
            ranges.push((start as u32, raw_data.len() as u32));
        }
        Self::from_raw_parts(&raw_data, ranges)
    }

    #[inline]
    pub(crate) fn len(&self) -> usize {
        self.offsets.len().saturating_sub(1)
    }

    #[inline]
    pub(crate) fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    fn slice_bytes(&self, idx: usize) -> &[u8] {
        let start = self.offsets[idx] as usize;
        let end = self.offsets[idx + 1] as usize;
        &self.data[start..end]
    }

    /// Exact domain membership check (ASCII case-insensitive, zero heap allocations).
    pub(crate) fn contains(&self, domain: &str) -> bool {
        let n = self.len();
        if n == 0 {
            return false;
        }
        let q = domain.as_bytes();
        if q.is_empty() {
            return false;
        }
        let mut lo = 0usize;
        let mut hi = n;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let stored = self.slice_bytes(mid);
            match cmp_lower_stored_vs_query(stored, q) {
                std::cmp::Ordering::Equal => return true,
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
            }
        }
        false
    }

    /// Match `domain` or any parent suffix against the set, returning the most specific
    /// matched suffix slice from `domain` (after trimming whitespace and trailing dots).
    pub(crate) fn match_suffix<'a>(&self, domain: &'a str) -> Option<&'a str> {
        if self.is_empty() {
            return None;
        }
        let mut cur = domain.trim().trim_end_matches('.');
        while !cur.is_empty() {
            if self.contains(cur) {
                return Some(cur);
            }
            match cur.find('.') {
                Some(dot) => cur = &cur[dot + 1..],
                None => break,
            }
        }
        None
    }

    /// Materialize into a `HashSet<String>` (used by legacy test helpers).
    #[allow(dead_code)]
    pub(crate) fn to_hash_set(&self) -> HashSet<String> {
        let n = self.len();
        let mut out = HashSet::with_capacity(n);
        for i in 0..n {
            if let Ok(s) = std::str::from_utf8(self.slice_bytes(i)) {
                out.insert(s.to_string());
            }
        }
        out
    }
}

#[inline]
fn cmp_lower_stored_vs_query(stored_lc: &[u8], query: &[u8]) -> std::cmp::Ordering {
    for (&a, &b) in stored_lc.iter().zip(query.iter()) {
        let ord = a.cmp(&b.to_ascii_lowercase());
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
    }
    stored_lc.len().cmp(&query.len())
}

/// Stat-keyed cached snapshot of enabled/allowlisted domains from `domains.json`.
#[derive(Debug, Default)]
pub(crate) struct BlockedDomainsSnapshot {
    pub enabled: bool,
    pub paused_until: u64,
    pub blocked: CompactDomainSet,
    pub allow: CompactDomainSet,
}

#[derive(Debug, Default)]
pub(crate) struct BlockedDomainsCache {
    pub stat_key: Option<(i64, i64, u64, u64)>,
    pub snapshot: Arc<BlockedDomainsSnapshot>,
}

/// Bounded in-memory Honk flow delta entry replacing the legacy unconsumed
/// `/tmp/zora-honk-pending.json` 2s read-clone-write cycle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HonkPendingFlow {
    pub up: u64,
    pub dn: u64,
    pub last_seen: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct PendingDnsHit {
    pub ts: u64,
    pub domain: String,
    pub client_ip: String,
    pub rule: String,
}

/// Throttled in-memory buffer for `dnsmasq` blocked-domain hits flushed to `/tmp/zora-dnshits.json`.
#[derive(Debug, Default)]
pub(crate) struct DnsHitsMem {
    pub pending: Vec<PendingDnsHit>,
    pub last_tmp_flush: u64,
}

struct FlowItem {
    src_ip: String,
    src_port: u16,
    dst_ip: String,
    dst_port: u16,
    network: String,
    domain: String,
    app: String,
    outbound: String,
    node: String,
    up: u64,
    dn: u64,
    up_bps: u64,
    dn_bps: u64,
    is_direct: bool,
    is_final: bool,
    dev_name: String,
}

const MAX_FLOW_RATE_ENTRIES: usize = 512;
const FLOW_RATE_TTL: Duration = Duration::from_secs(30);
const FLOW_RATE_2S_FRESH_SEC: u64 = 6;

/// Unified 2s per-flow rate sample written by `scheduler::rpc_honkpoll` using the
/// exact same `dt` as `trafficlive`, and consumed by `build_liveflows`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FlowRate2s {
    pub up_bps: u64,
    pub dn_bps: u64,
    pub ts: u64,
}

/// Canonical 4-tuple flow key shared by `rpc_honkpoll` and `build_liveflows`
/// across both Honk connections and `/proc/net/nf_conntrack` entries.
pub(crate) fn flow_4tuple_key(
    src_ip: &str,
    src_port: u16,
    dst_ip: &str,
    dst_port: u16,
) -> String {
    format!("{src_ip}:{src_port}|{dst_ip}:{dst_port}")
}

/// Bounded active-flow byte-rate tracker computing `up_bps` / `dn_bps` from consecutive
/// `liveflows` sightings. Prunes entries older than 30s and caps capacity at 512 flows.
#[derive(Default)]
pub(crate) struct FlowRateTracker {
    entries: Mutex<HashMap<String, (u64, u64, Instant)>>,
}

impl FlowRateTracker {
    fn update_batch(&self, flows: &mut [FlowItem]) {
        let now = Instant::now();
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, (_, _, ts)| now.saturating_duration_since(*ts) <= FLOW_RATE_TTL);

        for f in flows.iter_mut() {
            let key = format!(
                "{}|{}:{}>{}:{}",
                f.network, f.src_ip, f.src_port, f.dst_ip, f.dst_port
            );
            if let Some(&(prev_up, prev_dn, prev_ts)) = map.get(&key) {
                let dt = now.saturating_duration_since(prev_ts).as_secs_f64();
                if dt >= 0.05 {
                    f.up_bps = if f.up >= prev_up {
                        ((f.up - prev_up) as f64 / dt).round() as u64
                    } else {
                        0
                    };
                    f.dn_bps = if f.dn >= prev_dn {
                        ((f.dn - prev_dn) as f64 / dt).round() as u64
                    } else {
                        0
                    };
                }
                map.insert(key, (f.up, f.dn, now));
            } else {
                f.up_bps = 0;
                f.dn_bps = 0;
                if map.len() >= MAX_FLOW_RATE_ENTRIES {
                    if let Some(oldest) = map
                        .iter()
                        .min_by_key(|(_, (_, _, ts))| *ts)
                        .map(|(k, _)| k.clone())
                    {
                        map.remove(&oldest);
                    }
                }
                map.insert(key, (f.up, f.dn, now));
            }
        }
    }
}

fn ifindex_to_name(ifindex: u32) -> String {
    if ifindex == 0 {
        return String::new();
    }
    let mut buf = [0 as libc::c_char; libc::IF_NAMESIZE];
    // SAFETY: `buf` is a valid writable `IF_NAMESIZE`-byte buffer for POSIX `if_indextoname`.
    let ptr = unsafe { libc::if_indextoname(ifindex, buf.as_mut_ptr()) };
    if ptr.is_null() {
        return format!("if{ifindex}");
    }
    // SAFETY: `if_indextoname` NUL-terminates `buf` on non-null return.
    unsafe { std::ffi::CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

fn read_global_ipv6_prefer_netlink(dev_filter: Option<&str>) -> Vec<(String, String)> {
    match netlink::dump_global_ipv6_addrs() {
        Ok(addrs) => {
            let mut out = Vec::new();
            for a in addrs {
                if a.addr
                    .parse::<Ipv6Addr>()
                    .is_ok_and(|ip| is_private_or_special_ipv6(&ip))
                {
                    continue;
                }
                let dev = ifindex_to_name(a.ifindex);
                if let Some(want) = dev_filter {
                    if dev != want {
                        continue;
                    }
                }
                out.push((dev, a.addr));
            }
            out
        }
        Err(_) => read_global_ipv6(dev_filter),
    }
}

pub(crate) struct LanInfo {
    pub(crate) primary_dev: String,
    pub(crate) primary_ip: String,
    pub(crate) primary_prefix: String,
    pub(crate) devs: Vec<String>,
    pub(crate) subnets: Vec<String>,
}

impl LanInfo {
    fn new(primary_dev: String, primary_ip: String, devs: Vec<String>, subnets: Vec<String>) -> Self {
        let primary_prefix = primary_ip
            .rsplit_once('.')
            .map(|(p, _)| format!("{p}."))
            .unwrap_or_else(|| "192.168.1.".to_string());
        Self {
            primary_dev,
            primary_ip,
            primary_prefix,
            devs,
            subnets,
        }
    }

    pub(crate) fn is_lan_client(&self, ip: &str) -> bool {
        if ip.is_empty() || ip == self.primary_ip {
            return false;
        }
        if ip.starts_with(&self.primary_prefix) {
            return true;
        }
        for cidr in &self.subnets {
            if ipv4_in_cidr(ip, cidr) {
                return true;
            }
        }
        false
    }
}

fn ipv4_in_cidr(ip: &str, cidr: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let (net_s, bits_s) = cidr.split_once('/').unwrap_or((cidr, "32"));
    let Ok(net) = net_s.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let Ok(bits) = bits_s.parse::<u32>() else {
        return false;
    };
    if bits == 0 {
        return true;
    }
    if bits > 32 {
        return false;
    }
    let mask = !0u32 << (32 - bits);
    (u32::from(addr) & mask) == (u32::from(net) & mask)
}

pub(crate) fn val_u64(v: Option<&Value>) -> u64 {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| n.as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| f as u64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

pub(crate) fn json_id_opt(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

pub(crate) fn bucket_at<'a>(
    map: Option<&'a HashMap<String, MaybeObj<TrafficBucketSlim>>>,
    key: &str,
) -> Option<&'a TrafficBucketSlim> {
    map.and_then(|m| m.get(key)).and_then(|v| v.0.as_ref())
}

pub(crate) fn is_yyyy_mm_dd(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

pub(crate) fn first_non_empty(candidates: &[Option<&str>]) -> String {
    for &s in candidates.iter().flatten() {
        if !s.is_empty() {
            return s.to_string();
        }
    }
    String::new()
}

pub(crate) fn resolve_alias_mac(alias_map: &HashMap<String, String>, mac: &str) -> String {
    let mut cur = mac.to_string();
    for _ in 0..4 {
        if let Some(next) = alias_map.get(&cur) {
            if next == &cur {
                break;
            }
            cur = next.clone();
        } else {
            break;
        }
    }
    cur
}

pub(crate) fn build_ip_to_mac(
    known: &Value,
    presence: Option<&PresenceLiteSlim>,
) -> HashMap<String, String> {
    type PresenceOwnerRank = (bool, u64, Reverse<String>);
    let mut best: HashMap<String, (PresenceOwnerRank, String)> = HashMap::new();
    if let Some(dmap) = presence.and_then(|p| p.devs.as_ref()) {
        for (mac, d_maybe) in dmap {
            if let Some(d) = d_maybe.0.as_ref() {
                if let Some(nm) = normalize_mac(mac) {
                    if !d.ip.is_empty() {
                        let online = d.online.unwrap_or(false);
                        let ts = d.last_seen.max(d.online_since).max(d.first_seen);
                        let rank = (online, ts, Reverse(nm.clone()));
                        let replace = best
                            .get(&d.ip)
                            .map(|(cur_rank, _)| rank > *cur_rank)
                            .unwrap_or(true);
                        if replace {
                            best.insert(d.ip.clone(), (rank, nm));
                        }
                    }
                }
            }
        }
    }
    let mut out: HashMap<String, String> = best
        .into_iter()
        .map(|(ip, (_, mac))| (ip, mac))
        .collect();
    if let Some(kmap) = known.as_object() {
        let mut known_entries: Vec<(String, String)> = Vec::new();
        for (mac, d) in kmap {
            if let (Some(nm), Some(ip)) = (normalize_mac(mac), d.get("ip").and_then(|v| v.as_str()))
            {
                if !ip.is_empty() {
                    known_entries.push((nm, ip.to_string()));
                }
            }
        }
        known_entries.sort_by(|a, b| a.0.cmp(&b.0));
        for (nm, ip) in known_entries {
            out.entry(ip).or_insert(nm);
        }
    }
    out
}

fn make_req_svc(id: &str, label: &str, up: bool, detail: String) -> Value {
    json!({
        "id": id,
        "name": id,
        "label": label,
        "ok": up,
        "installed": true,
        "optional": false,
        "state": if up { "running" } else { "down" },
        "detail": detail,
    })
}

fn make_opt_svc(
    id: &str,
    name: &str,
    label: &str,
    installed: bool,
    up: bool,
    detail: String,
) -> Value {
    if !installed {
        json!({
            "id": id,
            "name": name,
            "label": label,
            "ok": true,
            "installed": false,
            "optional": true,
            "state": "not_installed",
            "detail": "未安装（可选）",
        })
    } else {
        json!({
            "id": id,
            "name": name,
            "label": label,
            "ok": up,
            "installed": true,
            "optional": true,
            "state": if up { "running" } else { "down" },
            "detail": detail,
        })
    }
}

pub(crate) fn check_dnssec_proxy(path: &Path) -> bool {
    read_string_bounded(path, 64 * 1024)
        .map(|raw| {
            raw.lines().any(|line| {
                let t = line.trim();
                t == "proxy-dnssec" || t.starts_with("proxy-dnssec ") || t.starts_with("proxy-dnssec#")
            })
        })
        .unwrap_or(false)
}

fn probe_socks_http_readonly(
    uci_dir: &Path,
    procs: &[ProcEntry],
    cache: &JsonFileCache,
) -> (bool, bool, &'static str, String, String) {
    let ms_has = ["/usr/bin/microsocks", "/usr/sbin/microsocks", "/etc/init.d/microsocks"]
        .iter()
        .any(|p| Path::new(p).exists())
        || read_uci_section_exists(&uci_dir.join("microsocks"), "microsocks");
    if ms_has {
        let run = proc_find_pid_by_name(procs, "microsocks").is_some();
        let port = read_uci_option(&uci_dir.join("microsocks"), "@microsocks[0]", "port")
            .unwrap_or_default();
        let listen = if !port.is_empty() {
            format!(":{port}")
        } else if run {
            ":1080".to_string()
        } else {
            String::new()
        };
        return (
            true,
            run,
            "microsocks",
            listen,
            if run { "SOCKS5".to_string() } else { String::new() },
        );
    }

    if let Some(sb) = cache.load(Path::new("/etc/sing-box/config.json")) {
        if let Some(inbounds) = sb.get("inbounds").and_then(|v| v.as_array()) {
            for ib in inbounds {
                let ty = ib.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if matches!(ty, "socks" | "http" | "mixed") {
                    let port = ib
                        .get("listen_port")
                        .and_then(|v| v.as_u64())
                        .map(|p| format!(":{p}"))
                        .unwrap_or_default();
                    let run = proc_find_pid_by_name(procs, "sing-box").is_some();
                    return (true, run, "sing-box", port, ty.to_ascii_uppercase());
                }
            }
        }
    }

    if let Some(raw) = read_string_bounded(Path::new("/etc/honk/config.dae"), 128 * 1024) {
        for (key, lbl) in [
            ("mixed_port", "MIXED"),
            ("socks_port", "SOCKS"),
            ("http_port", "HTTP"),
        ] {
            for line in raw.lines() {
                if let Some(pos) = line.find(key) {
                    let rest = line[pos + key.len()..].trim();
                    if let Some(after) = rest.strip_prefix(':') {
                        let digits: String = after
                            .trim()
                            .chars()
                            .take_while(|c| c.is_ascii_digit())
                            .collect();
                        if !digits.is_empty() {
                            let run = proc_find_pid_by_name(procs, "honk-core").is_some()
                                || proc_find_pid_by_name(procs, "honk").is_some();
                            return (true, run, "honk", format!(":{digits}"), lbl.to_string());
                        }
                    }
                }
            }
        }
    }

    (false, false, "", String::new(), String::new())
}

fn probe_https_proxy_readonly(
    uci_dir: &Path,
    procs: &[ProcEntry],
) -> (bool, bool, &'static str, String, String) {
    let lucky_has = ["/usr/bin/lucky", "/usr/sbin/lucky", "/etc/init.d/lucky"]
        .iter()
        .any(|p| Path::new(p).exists())
        || uci_dir.join("lucky").exists();
    let lucky_run = proc_find_pid_by_name(procs, "lucky").is_some();
    if lucky_has || lucky_run {
        let port = read_uci_option(&uci_dir.join("lucky"), "@lucky[0]", "AdminWebPort")
            .unwrap_or_default();
        let listen = if !port.is_empty() {
            format!(":{port}")
        } else {
            ":1443".to_string()
        };
        return (true, lucky_run, "lucky", listen, "Reverse Proxy".to_string());
    }
    for (name, paths) in [
        ("nginx", ["/usr/sbin/nginx", "/usr/bin/nginx", "/etc/init.d/nginx"]),
        ("haproxy", ["/usr/sbin/haproxy", "/usr/bin/haproxy", "/etc/init.d/haproxy"]),
    ] {
        if paths.iter().any(|p| Path::new(p).exists()) {
            let run = proc_find_pid_by_name(procs, name).is_some();
            return (
                true,
                run,
                name,
                if run { ":443".to_string() } else { String::new() },
                "Reverse Proxy".to_string(),
            );
        }
    }
    (false, false, "", String::new(), String::new())
}

async fn run_nft_list_table(table: &str) -> String {
    let fut = Command::new("nft")
        .args(["list", "table", "inet", table])
        .output();
    match timeout(Duration::from_secs(2), fut).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

async fn run_nft_list_zora_block() -> String {
    run_nft_list_table("zora_block").await
}

fn qos_tier_label(cid: &str) -> Option<&'static str> {
    match cid {
        "1:11" => Some("Realtime (EF)"),
        "1:12" => Some("Interactive (CS5/AF)"),
        "1:13" => Some("Default (CS0)"),
        "1:14" => Some("Streaming"),
        "1:15" => Some("Bulk (CS1)"),
        _ => None,
    }
}

#[derive(Default)]
struct TcQdiscStats {
    pk_delay: Option<String>,
    av_delay: Option<String>,
    q_drops: u64,
}

fn parse_qdisc_parent(line: &str) -> Option<String> {
    let mut toks = line.split_whitespace();
    if toks.next()? != "qdisc" {
        return None;
    }
    while let Some(tok) = toks.next() {
        if tok == "parent" {
            let p = toks.next()?;
            if let Some(rest) = p.strip_prefix("1:") {
                if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
                    return Some(p.to_string());
                }
            }
            return None;
        }
    }
    None
}

fn parse_tc_sent_line(line: &str) -> Option<(u64, u64, u64, u64)> {
    let idx = line.find("Sent ")?;
    let toks: Vec<&str> = line[idx..].split_whitespace().collect();
    if toks.len() < 9 || toks[0] != "Sent" || toks[2] != "bytes" || toks[4] != "pkt" {
        return None;
    }
    let bytes = toks[1].parse::<u64>().ok()?;
    let pkts = toks[3].parse::<u64>().ok()?;
    let mut drops = 0u64;
    let mut overlimits = 0u64;
    let mut i = 5usize;
    while i + 1 < toks.len() {
        let key = toks[i].trim_start_matches('(');
        let val = toks[i + 1].trim_end_matches([',', ')']);
        if key == "dropped" {
            drops = val.parse::<u64>().ok()?;
        } else if key == "overlimits" {
            overlimits = val.parse::<u64>().ok()?;
            break;
        }
        i += 1;
    }
    Some((bytes, pkts, drops, overlimits))
}

/// Parse `tc -s qdisc show dev <iface>` and `tc -s class show dev <iface>` into v3 QoS tier rows.
fn parse_tc_output(qdisc_out: &str, class_out: &str, dir: &str) -> Vec<Value> {
    let mut qmap: HashMap<String, TcQdiscStats> = HashMap::new();
    let mut cur_parent: Option<String> = None;

    for line in qdisc_out.lines() {
        if line.starts_with("qdisc ") {
            cur_parent = parse_qdisc_parent(line);
            if let Some(ref p) = cur_parent {
                qmap.entry(p.clone()).or_default();
            }
        }
        if let Some(ref p) = cur_parent {
            let q = qmap.entry(p.clone()).or_default();
            let toks: Vec<&str> = line.split_whitespace().collect();
            for pair in toks.windows(2) {
                if pair[0] == "pk_delay" {
                    q.pk_delay = Some(pair[1].to_string());
                } else if pair[0] == "av_delay" {
                    q.av_delay = Some(pair[1].to_string());
                }
            }
            if toks.len() >= 2 && toks[0] == "drops" {
                if let Ok(dr) = toks[1].parse::<u64>() {
                    q.q_drops = dr;
                }
            }
        }
    }

    struct TcClassRow {
        id: String,
        label: &'static str,
        bytes: u64,
        pkts: u64,
        drops: u64,
        overlimits: u64,
        av_delay: String,
        pk_delay: String,
    }

    let mut rows: Vec<TcClassRow> = Vec::new();
    let mut cur_idx: Option<usize> = None;

    for line in class_out.lines() {
        if line.starts_with("class ") {
            cur_idx = None;
            let mut toks = line.split_whitespace();
            let _kw = toks.next();
            let kind = toks.next();
            let cid = toks.next();
            if kind == Some("hfsc") {
                if let Some(cid) = cid {
                    if let Some(label) = qos_tier_label(cid) {
                        let q = qmap.get(cid);
                        rows.push(TcClassRow {
                            id: cid.to_string(),
                            label,
                            bytes: 0,
                            pkts: 0,
                            drops: 0,
                            overlimits: 0,
                            av_delay: q
                                .and_then(|s| s.av_delay.clone())
                                .unwrap_or_else(|| "-".to_string()),
                            pk_delay: q
                                .and_then(|s| s.pk_delay.clone())
                                .unwrap_or_else(|| "-".to_string()),
                        });
                        cur_idx = Some(rows.len() - 1);
                    }
                }
            }
        } else if let Some(idx) = cur_idx {
            if let Some((b, pk, dr, ov)) = parse_tc_sent_line(line) {
                let row = &mut rows[idx];
                let q_drops = qmap.get(&row.id).map(|q| q.q_drops).unwrap_or(0);
                row.bytes = b;
                row.pkts = pk;
                row.drops = dr.max(q_drops);
                row.overlimits = ov;
                cur_idx = None;
            }
        }
    }

    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows.into_iter()
        .map(|r| {
            json!({
                "id": r.id,
                "label": r.label,
                "dir": dir,
                "bytes": r.bytes,
                "pkts": r.pkts,
                "drops": r.drops,
                "overlimits": r.overlimits,
                "av_delay": r.av_delay,
                "pk_delay": r.pk_delay,
            })
        })
        .collect()
}

async fn run_tc_show(kind: &str, iface: &str) -> String {
    let fut = Command::new("tc")
        .args(["-s", kind, "show", "dev", iface])
        .output();
    match timeout(Duration::from_millis(1500), fut).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

async fn parse_tc_dir(iface: &str, dir: &str) -> (bool, Vec<Value>) {
    if iface.is_empty() {
        return (false, Vec::new());
    }
    let (qdisc_out, class_out) = tokio::join!(run_tc_show("qdisc", iface), run_tc_show("class", iface));
    let has_hfsc = qdisc_out.contains("hfsc");
    let tiers = parse_tc_output(&qdisc_out, &class_out, dir);
    (has_hfsc, tiers)
}

fn parse_proc_stat_cpu(raw: &str) -> Option<(u64, u64)> {
    let line = raw
        .lines()
        .find(|l| l.starts_with("cpu ") || l.starts_with("cpu\t"))?;
    let nums: Vec<u64> = line[3..]
        .split_whitespace()
        .take(8)
        .filter_map(|t| t.parse::<u64>().ok())
        .collect();
    if nums.len() < 4 {
        return None;
    }
    let idle_all = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
    let total = nums.iter().copied().fold(0u64, u64::saturating_add);
    Some((total, idle_all))
}

fn ipv4_network_cidr(ip: &str, plen: u32) -> String {
    let p = plen.min(32);
    if let Ok(v4) = ip.parse::<std::net::Ipv4Addr>() {
        let mask = if p == 0 { 0u32 } else { u32::MAX << (32 - p) };
        let net = std::net::Ipv4Addr::from(u32::from(v4) & mask);
        format!("{net}/{p}")
    } else {
        format!("{ip}/{p}")
    }
}

fn parse_ip_o_4_addrs(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let toks: Vec<&str> = line.split_whitespace().collect();
        for pair in toks.windows(2) {
            if pair[0] == "inet" {
                let cidr = pair[1];
                if let Some((ip_s, plen_s)) = cidr.split_once('/') {
                    if ip_s.parse::<std::net::Ipv4Addr>().is_ok()
                        && plen_s.parse::<u8>().map(|p| p <= 32).unwrap_or(false)
                    {
                        out.push(cidr.to_string());
                    }
                }
            }
        }
    }
    out
}

async fn read_wg_live_ipv4(iface: &str) -> Vec<String> {
    if iface.is_empty() {
        return Vec::new();
    }
    let fut = Command::new("ip")
        .args(["-o", "-4", "addr", "show", "dev", iface])
        .output();
    match timeout(Duration::from_millis(1500), fut).await {
        Ok(Ok(out)) if out.status.success() => {
            parse_ip_o_4_addrs(&String::from_utf8_lossy(&out.stdout))
        }
        _ => Vec::new(),
    }
}

fn extract_nft_block(doc: &str, kind: &str, name: &str) -> String {
    let needle = format!("{kind} {name} {{");
    let Some(start) = doc.find(&needle) else {
        return String::new();
    };
    let rest = &doc[start..];
    let mut depth = 0i32;
    for (idx, ch) in rest.char_indices() {
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                return rest[..=idx].to_string();
            }
        }
    }
    rest.to_string()
}

fn count_ipv4_tokens(s: &str) -> usize {
    s.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .filter(|tok| tok.parse::<std::net::Ipv4Addr>().is_ok())
        .count()
}

pub(crate) fn is_non_proxy_ob(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "" | "direct" | "d1rect" | "autodirect" | "block" | "reject" | "dns" | "pass"
    )
}

fn is_info_pseudo_node(name: &str) -> bool {
    let s = name.trim();
    if s.is_empty() {
        return false;
    }
    const RAW_KW: &[&str] = &[
        "剩余流量", "套餐到期", "距离下次重置", "下次重置", "到期时间", "流量重置",
        "重置日", "重置时间", "官网", "订阅", "最新网址", "建议：", "建议:", "请切换",
        "公告", "客服", "续费", "有效期",
    ];
    if RAW_KW.iter().any(|kw| s.contains(kw)) {
        return true;
    }
    let low = s.to_ascii_lowercase();
    const LOW_KW: &[&str] = &[
        "traffic:", "traffic：", "expire:", "expire：", "expired:", "reset:", "reset：",
        "remaining", "bandwidth", "website:", "subscription", "notice:", "support:",
    ];
    LOW_KW.iter().any(|kw| low.contains(kw))
}

fn strip_byte_quantities(up: &str) -> String {
    let bytes = up.as_bytes();
    let mut out = String::with_capacity(up.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                j += 1;
            }
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && matches!(bytes[j], b'K' | b'M' | b'G' | b'T' | b'P' | b'E') {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'B' {
                out.push(' ');
                i = j + 1;
                continue;
            }
        }
        let ch = up[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn has_bracketed_gb(cleaned: &str) -> bool {
    for (open, close) in [("[", "]"), ("(", ")"), ("【", "】")] {
        let mut rest = cleaned;
        while let Some(pos) = rest.find(open) {
            let after_open = &rest[pos + open.len()..];
            if let Some(end) = after_open.find(close) {
                if after_open[..end].trim() == "GB" {
                    return true;
                }
            }
            rest = after_open;
        }
    }
    false
}

fn has_digit_gb(up: &str) -> bool {
    let b = up.as_bytes();
    for (idx, _) in up.match_indices("GB") {
        let mut k = idx;
        while k > 0 && (b[k - 1].is_ascii_digit() || b[k - 1] == b'.' || b[k - 1].is_ascii_whitespace()) {
            k -= 1;
        }
        // Check if the prefix [k..idx] starts with (or contains) a digit matching `%d[%d%.%s]*GB`.
        if b[k..idx].iter().any(|c| c.is_ascii_digit()) {
            return true;
        }
    }
    false
}

fn has_explicit_gb_tag(up: &str) -> bool {
    let b = up.as_bytes();
    for (idx, _) in up.match_indices("GB") {
        let after = idx + 2;
        if after >= b.len() {
            continue;
        }
        let after_ok = matches!(b[after], b'-' | b'_' | b'|' | b'0'..=b'9');
        if !after_ok {
            continue;
        }
        if idx == 0 {
            return true;
        }
        let prev = b[idx - 1];
        if !(prev.is_ascii_digit() || prev == b'.' || prev.is_ascii_whitespace()) {
            return true;
        }
    }
    false
}

fn has_guarded_gb_tag(up: &str) -> bool {
    let cleaned = strip_byte_quantities(up);
    if has_bracketed_gb(&cleaned) {
        return true;
    }
    let padded = format!(" {cleaned} ");
    let pb = padded.as_bytes();
    let mut matched_boundary = false;
    for (idx, _) in padded.match_indices("GB") {
        if idx > 0 && idx + 2 < pb.len() {
            let before = pb[idx - 1];
            let after = pb[idx + 2];
            if !before.is_ascii_alphanumeric()
                && (matches!(after, b'-' | b'_' | b'|' | b'0'..=b'9') || after.is_ascii_whitespace())
            {
                matched_boundary = true;
                break;
            }
        }
    }
    if matched_boundary {
        return !has_digit_gb(up) || has_explicit_gb_tag(up);
    }
    false
}

fn infer_node_cc(name: &str) -> &'static str {
    if name.is_empty() {
        return "";
    }
    const FLAGS: &[(&str, &str)] = &[
        ("🇭🇰", "HK"), ("🇹🇼", "TW"), ("🇲🇴", "MO"), ("🇯🇵", "JP"), ("🇸🇬", "SG"), ("🇰🇷", "KR"), ("🇺🇸", "US"), ("🇩🇪", "DE"),
        ("🇬🇧", "GB"), ("🇫🇷", "FR"), ("🇳🇱", "NL"), ("🇨🇦", "CA"), ("🇦🇺", "AU"), ("🇮🇳", "IN"), ("🇷🇺", "RU"), ("🇹🇷", "TR"),
        ("🇧🇷", "BR"), ("🇲🇾", "MY"), ("🇹🇭", "TH"), ("🇻🇳", "VN"), ("🇵🇭", "PH"), ("🇮🇩", "ID"), ("🇦🇪", "AE"), ("🇨🇭", "CH"),
        ("🇸🇪", "SE"), ("🇫🇮", "FI"), ("🇳🇴", "NO"), ("🇮🇹", "IT"), ("🇪🇸", "ES"), ("🇵🇱", "PL"), ("🇮🇪", "IE"), ("🇮🇱", "IL"),
        ("🇿🇦", "ZA"), ("🇨🇱", "CL"), ("🇦🇷", "AR"), ("🇨🇴", "CO"), ("🇸🇦", "SA"), ("🇺🇦", "UA"), ("🇳🇿", "NZ"),
    ];
    for &(flag, cc) in FLAGS {
        if name.contains(flag) {
            return cc;
        }
    }
    let low = name.to_ascii_lowercase();
    const KWS: &[(&str, &[&str])] = &[
        ("HK", &["香港", "hong kong", "hongkong"]),
        ("TW", &["台湾", "台灣", "台北", "臺北", "taiwan", "taipei"]),
        ("MO", &["澳门", "澳門", "macau", "macao"]),
        ("JP", &["日本", "东京", "東京", "大阪", "japan", "tokyo", "osaka"]),
        ("SG", &["新加坡", "狮城", "獅城", "singapore"]),
        ("KR", &["韩国", "韓國", "首尔", "首爾", "korea", "seoul"]),
        ("US", &["美国", "美國", "洛杉矶", "洛杉磯", "圣何塞", "聖何塞", "西雅图", "西雅圖", "硅谷", "纽约", "紐約", "united states", "los angeles", "san jose", "seattle", "new york", "silicon valley"]),
        ("DE", &["德国", "德國", "法兰克福", "法蘭克福", "germany", "frankfurt"]),
        ("GB", &["英国", "英國", "伦敦", "倫敦", "united kingdom", "britain", "london", "england"]),
        ("FR", &["法国", "法國", "巴黎", "france", "paris"]),
        ("NL", &["荷兰", "荷蘭", "阿姆斯特丹", "netherlands", "amsterdam"]),
        ("CA", &["加拿大", "多伦多", "温哥华", "canada", "toronto", "vancouver"]),
        ("AU", &["澳大利亚", "澳洲", "悉尼", "墨尔本", "australia", "sydney", "melbourne"]),
        ("IN", &["印度", "孟买", "india", "mumbai"]),
        ("RU", &["俄罗斯", "俄羅斯", "莫斯科", "russia", "moscow"]),
        ("TR", &["土耳其", "伊斯坦布尔", "turkey", "istanbul"]),
        ("BR", &["巴西", "圣保罗", "brazil"]),
        ("MY", &["马来西亚", "馬來西亞", "吉隆坡", "malaysia"]),
        ("TH", &["泰国", "泰國", "曼谷", "thailand", "bangkok"]),
        ("VN", &["越南", "河内", "胡志明", "vietnam"]),
        ("PH", &["菲律宾", "菲律賓", "马尼拉", "philippines", "manila"]),
        ("ID", &["印度尼西亚", "印尼", "雅加达", "indonesia", "jakarta"]),
        ("AE", &["阿联酋", "阿聯酋", "迪拜", "dubai"]),
        ("CH", &["瑞士", "苏黎世", "switzerland", "zurich"]),
        ("SE", &["瑞典", "斯德哥尔摩", "sweden", "stockholm"]),
        ("FI", &["芬兰", "赫尔辛基", "finland", "helsinki"]),
        ("NO", &["挪威", "奥斯陆", "norway", "oslo"]),
        ("IT", &["意大利", "米兰", "罗马", "italy", "milan"]),
        ("ES", &["西班牙", "马德里", "spain", "madrid"]),
        ("PL", &["波兰", "华沙", "poland", "warsaw"]),
        ("IE", &["爱尔兰", "都柏林", "ireland", "dublin"]),
        ("IL", &["以色列", "特拉维夫", "israel"]),
        ("ZA", &["南非", "约翰内斯堡", "south africa", "johannesburg"]),
        ("CL", &["智利", "圣地亚哥", "chile"]),
        ("AR", &["阿根廷", "argentina"]),
        ("CO", &["哥伦比亚", "波哥大", "colombia"]),
        ("SA", &["沙特", "吉达", "saudi"]),
        ("UA", &["乌克兰", "基辅", "ukraine"]),
        ("NZ", &["新西兰", "奥克兰", "new zealand"]),
    ];
    for &(cc, words) in KWS {
        if words.iter().any(|w| low.contains(w)) {
            return cc;
        }
    }
    let up_raw = name.to_ascii_uppercase();
    let padded = format!(" {up_raw} ");
    const TOKENS: &[(&str, &[&str])] = &[
        ("HK", &["HKG", "HK"]),
        ("TW", &["TPE", "KHH", "TWN", "TW"]),
        ("MO", &["MFM", "MO"]),
        ("JP", &["TYO", "OSA", "NRT", "KIX", "JPN", "JP"]),
        ("SG", &["SIN", "SGP", "SG"]),
        ("KR", &["ICN", "SEL", "KOR", "KR"]),
        ("US", &["USA", "LAX", "SJC", "SEA", "NYC", "DFW", "ORD", "US"]),
        ("DE", &["FRA", "DEU", "DE"]),
        ("GB", &["UK", "LON", "LHR", "GBR"]),
        ("FR", &["CDG", "FR"]),
        ("NL", &["AMS", "NLD", "NL"]),
        ("CA", &["YYZ", "YVR", "CA"]),
        ("AU", &["SYD", "MEL", "AUS", "AU"]),
        ("IN", &["BOM", "IND"]),
        ("RU", &["MOW", "SVO", "RUS", "RU"]),
        ("TR", &["IST", "TUR", "TR"]),
        ("BR", &["GRU", "BRA", "BR"]),
        ("MY", &["KUL", "MYS", "MY"]),
        ("TH", &["BKK", "THA", "TH"]),
        ("VN", &["SGN", "HAN", "VNM", "VN"]),
        ("PH", &["MNL", "PHL", "PH"]),
        ("ID", &["CGK", "IDN"]),
        ("AE", &["DXB", "UAE", "AE"]),
        ("CH", &["ZRH", "CH"]),
        ("SE", &["ARN"]),
        ("FI", &["HEL"]),
        ("NO", &["OSL"]),
        ("IT", &["MXP"]),
        ("ES", &["MAD"]),
        ("PL", &["WAW"]),
        ("IE", &["DUB"]),
        ("IL", &["TLV"]),
        ("ZA", &["JNB"]),
    ];
    for &(cc, toks) in TOKENS {
        for &tok in toks {
            if contains_ascii_word(&padded, tok) {
                return cc;
            }
        }
    }
    if has_guarded_gb_tag(&up_raw) {
        return "GB";
    }
    ""
}

fn contains_ascii_word(haystack: &str, token: &str) -> bool {
    let bytes = haystack.as_bytes();
    let tlen = token.len();
    for (idx, _) in haystack.match_indices(token) {
        let before_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphabetic();
        let after_ok = idx + tlen >= bytes.len() || !bytes[idx + tlen].is_ascii_alphabetic();
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

pub(crate) fn top_hosts_pairs(map: &HashMap<String, u64>, limit: usize) -> Vec<(String, u64)> {
    let mut pairs: Vec<(String, u64)> = map
        .iter()
        .filter(|(_, &b)| b > 0)
        .map(|(k, &b)| (k.clone(), b))
        .collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    pairs.truncate(limit);
    pairs
}

pub(crate) fn top_hosts_json(map: &HashMap<String, u64>, limit: usize) -> Vec<Value> {
    top_hosts_pairs(map, limit)
        .into_iter()
        .map(|(host, bytes)| json!({ "host": host, "bytes": bytes }))
        .collect()
}

// =============================================================================
// Mandatory Unit Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::honk::{decode_chunked, parse_http_response};
    use crate::params::{param_bool, param_csv, param_json_obj, param_str, param_usize};
    use crate::{
        rpc_schema_json, INTERNAL_ONLY_RPCS, KNOWN_WRITE_RPCS, M1_READ_ONLY_RPCS,
        M2_READ_ONLY_RPCS,
    };
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use tokio::sync::watch;
    use zora_ebpf::EbpfConfig;
    use zora_geoip::GeoIpConfig;

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-core-test-{tag}-{}-{n}",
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

    fn snapshot_tree(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut out = BTreeMap::new();
        fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
            let Ok(rd) = fs::read_dir(cur) else { return };
            for ent in rd.flatten() {
                let p = ent.path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else if p.is_file() {
                    let rel = p.strip_prefix(base).unwrap().to_path_buf();
                    let data = fs::read(&p).unwrap_or_default();
                    out.insert(rel, data);
                }
            }
        }
        walk(dir, dir, &mut out);
        out
    }

    async fn build_test_dispatcher_with_read_only(
        state_dir: &Path,
        tmp_dir: &Path,
        read_only: bool,
    ) -> ZoraDispatcher {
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
            watch_pid_file: tmp_dir.join("zora-watch.pid"),
            daemon_timers_file: tmp_dir.join("zora-daemon.timers"),
            dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
            uci_dir: tmp_dir.join("uci"),
            run_nft_selfcheck: false,
            read_only,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    async fn build_test_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
        build_test_dispatcher_with_read_only(state_dir, tmp_dir, false).await
    }

    #[test]
    fn test_relaxed_param_deserialization() {
        let ubus_style = json!({
            "limit": "30",
            "probe": "1",
            "disabled_flag": "0",
            "range": "",
            "payload": "{\"a\": 1, \"nested\": \"ok\"}",
            "wants": "live_flows, proxy_map , device_timeline"
        });
        assert_eq!(param_usize(&ubus_style, "limit", 10), 30);
        assert!(param_bool(&ubus_style, "probe", false));
        assert!(!param_bool(&ubus_style, "disabled_flag", true));
        assert_eq!(param_str(&ubus_style, "range", "today"), "today");
        assert_eq!(
            param_json_obj(&ubus_style, "payload").unwrap().get("a"),
            Some(&json!(1))
        );
        assert_eq!(
            param_csv(&ubus_style, "wants"),
            vec!["live_flows", "proxy_map", "device_timeline"]
        );

        let native_json = json!({
            "limit": 45,
            "probe": true,
            "disabled_flag": false,
            "range": "7d",
            "payload": { "a": 2 },
            "wants": ["wan_pulse", "dns_radar"]
        });
        assert_eq!(param_usize(&native_json, "limit", 10), 45);
        assert!(param_bool(&native_json, "probe", false));
        assert!(!param_bool(&native_json, "disabled_flag", true));
        assert_eq!(param_str(&native_json, "range", "today"), "7d");
        assert_eq!(
            param_json_obj(&native_json, "payload").unwrap().get("a"),
            Some(&json!(2))
        );
        assert_eq!(
            param_csv(&native_json, "wants"),
            vec!["wan_pulse", "dns_radar"]
        );

        // Invalid/missing fallbacks
        let bad = json!({ "limit": "-5", "probe": "maybe", "payload": "[1,2,3]" });
        assert_eq!(param_usize(&bad, "limit", 30), 30);
        assert!(param_bool(&bad, "probe", true));
        assert!(param_json_obj(&bad, "payload").is_none());
    }

    #[test]
    fn test_external_allowlist_and_internal_blocklist() {
        assert_eq!(INTERNAL_ONLY_RPCS.len(), 10);
        for &internal in INTERNAL_ONLY_RPCS {
            assert!(
                !is_allowed_external(internal),
                "internal RPC '{internal}' MUST be hard-blocked"
            );
        }

        assert_eq!(M1_READ_ONLY_RPCS.len(), 18);
        assert_eq!(M2_READ_ONLY_RPCS.len(), 50);
        for &ro in M1_READ_ONLY_RPCS.iter().chain(M2_READ_ONLY_RPCS.iter()) {
            assert!(
                is_allowed_external(ro),
                "read-only RPC '{ro}' must be allowed externally"
            );
            assert!(
                !is_write_method(ro),
                "read-only RPC '{ro}' must be classified read-only"
            );
        }

        assert!(!is_allowed_external("unknown_method"));
        assert_eq!(KNOWN_WRITE_RPCS.len(), 88);
        assert!(is_allowed_external("block"));
        assert!(is_allowed_external("ipadd"));
        for &w in KNOWN_WRITE_RPCS {
            assert!(
                is_allowed_external(w),
                "M3 write RPC '{w}' must be allowed externally (admin-scoped)"
            );
            assert!(
                is_write_method(w),
                "M3 write RPC '{w}' must be classified as write"
            );
        }
        assert_eq!(ubus_method_specs().len(), 166);
    }

    #[test]
    fn test_http_response_parsing_content_length_and_chunked() {
        let cl = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}";
        assert_eq!(parse_http_response(cl).unwrap(), b"{\"ok\":true}");

        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{\"a\":\r\n6;ext=1\r\n12345}\r\n0\r\n\r\n";
        assert_eq!(parse_http_response(chunked).unwrap(), b"{\"a\":12345}");
        assert_eq!(decode_chunked(b"0\r\n\r\n").unwrap(), b"");
    }

    #[test]
    fn test_json_file_cache_stat_key_and_128kb_cap() {
        assert_eq!(crate::state::MAX_CACHE_BYTES, 128 * 1024);
        assert_eq!(crate::state::MAX_CACHE_ENTRIES, 16);

        let td = TestDir::new("cache");
        let cache = JsonFileCache::new();
        let small = td.path().join("small.json");
        fs::write(&small, r#"{"v":1}"#).unwrap();
        let v1 = cache.load(&small).unwrap();
        assert_eq!(v1["v"], 1);
        assert_eq!(cache.len(), 1);

        // Cache hit returns identical Arc
        let v1b = cache.load(&small).unwrap();
        assert!(Arc::ptr_eq(&v1, &v1b));

        // File > 128 KB bypasses cache (never pinned in RAM)
        let big = td.path().join("big.json");
        let pad = "a".repeat(160 * 1024);
        fs::write(&big, format!(r#"{{"pad":"{pad}"}}"#)).unwrap();
        let vb = cache.load(&big).unwrap();
        assert!(vb.get("pad").is_some());
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn test_apps_feed_summary_streaming_and_cache_invalidation() {
        let td = TestDir::new("apps-summary");
        let apps_path = td.path().join("apps.json");
        let summaries = SummaryCache::new();

        // Build a large synthetic apps.json (>300 KB) with huge sigs arrays skipped by streaming parser.
        let mut sig_items = Vec::with_capacity(200);
        for i in 0..200 {
            sig_items.push(format!(r#"{{"host":"sub{i}.example-service.com","port":[443,8443]}}"#));
        }
        let huge_sigs = sig_items.join(",");

        let mut app_items = Vec::new();
        for i in 0..25 {
            let feed_field = match i % 3 {
                0 => r#","feed":"urlpack-cn""#,
                1 => r#","feed":7"#,
                _ => "",
            };
            app_items.push(format!(
                r#"{{"id":{i},"name":"App{i}","class":"social"{feed_field},"sigs":[{huge_sigs}]}}"#
            ));
        }
        let payload = format!(r#"{{"seq":1,"apps":[{}]}}"#, app_items.join(","));
        assert!(payload.len() > 256 * 1024);
        fs::write(&apps_path, &payload).unwrap();

        let s1 = summaries.apps_feed_summary(&apps_path);
        assert_eq!(s1.total_apps, 25);
        assert_eq!(s1.feed_counts.get("urlpack-cn").copied(), Some(9));
        assert_eq!(s1.feed_counts.get("7").copied(), Some(8));

        // Unchanged StatKey -> identical Arc cache hit
        let s2 = summaries.apps_feed_summary(&apps_path);
        assert!(Arc::ptr_eq(&s1, &s2));

        // Updating file invalidates StatKey and re-parses
        app_items.push(format!(
            r#"{{"id":25,"name":"App25","class":"video","feed":"urlpack-cn","sigs":[{huge_sigs}]}}"#
        ));
        let payload2 = format!(r#"{{"seq":2,"apps":[{}]}}"#, app_items.join(","));
        fs::write(&apps_path, &payload2).unwrap();

        let s3 = summaries.apps_feed_summary(&apps_path);
        assert!(!Arc::ptr_eq(&s1, &s3));
        assert_eq!(s3.total_apps, 26);
        assert_eq!(s3.feed_counts.get("urlpack-cn").copied(), Some(10));
        assert_eq!(s3.feed_counts.get("7").copied(), Some(8));
    }

    #[test]
    fn test_blocked_ips_summary_streaming_and_recent_cap() {
        let td = TestDir::new("blocked-ips-summary");
        let path = td.path().join("blocked_ips.json");
        let summaries = SummaryCache::new();

        let mut entries = Vec::new();
        // 100 feed IPv4 entries (feed=1 and feed="geo")
        for i in 0..100 {
            let fid = if i < 60 { r#"1"# } else { r#""geo""# };
            entries.push(format!(
                r#""198.51.100.{i}":{{"source":"feed","feed":{fid},"since":1700000000}}"#
            ));
        }
        // 2 feed IPv6 entries
        entries.push(
            r#""2001:db8::1":{"source":"feed","feed":1,"since":1700000001}"#.to_string(),
        );
        entries.push(
            r#""2001:db8::2":{"source":"manual","note":"v6-manual","since":1700005000,"expires":1700099999}"#.to_string(),
        );
        // 60 non-feed IPv4 entries (40 auto, 20 manual) to verify recent_non_feed cap = 50 + sort order
        for i in 0..60u64 {
            let src = if i < 40 { "auto" } else { "manual" };
            let ts = 1700001000 + i;
            entries.push(format!(
                r#""203.0.113.{i}":{{"source":"{src}","note":"n{i}","since":{ts}}}"#
            ));
        }
        fs::write(&path, format!("{{{}}}", entries.join(","))).unwrap();

        let b1 = summaries.blocked_ips_summary(&path);
        assert_eq!(b1.total, 162);
        assert_eq!(b1.v4, 160);
        assert_eq!(b1.v6, 2);
        assert_eq!(b1.auto_total, 40);
        assert_eq!(b1.auto_timestamps.len(), 40);
        assert_eq!(b1.feed_counts.get("1").copied(), Some(61));
        assert_eq!(b1.feed_counts.get("geo").copied(), Some(40));
        assert_eq!(b1.recent_non_feed.len(), 50);
        assert_eq!(b1.recent_non_feed[0].ip, "2001:db8::2");
        assert_eq!(b1.recent_non_feed[0].ts, 1700005000);
        assert_eq!(b1.recent_non_feed[0].expires, Some(1700099999));
        assert_eq!(b1.recent_non_feed[1].ip, "203.0.113.59");
        assert!(b1.recent_non_feed.iter().all(|e| e.source != "feed"));
        assert_eq!(b1.active_feed_rules(1700050000), 101);
        assert_eq!(b1.active_non_feed_blocks(1700050000), 61);
        assert_eq!(b1.active_non_feed_blocks(1700099999), 60);

        // Cache hit on unchanged StatKey
        let b2 = summaries.blocked_ips_summary(&path);
        assert!(Arc::ptr_eq(&b1, &b2));
    }

    #[tokio::test]
    async fn test_end_to_end_m1_dispatch_and_strict_readonly_invariant() {
        let state_td = TestDir::new("state");
        let tmp_td = TestDir::new("tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // Populate realistic fixture files
        fs::write(sd.join("version"), "3.10.1\n").unwrap();
        fs::write(
            sd.join("blocked.json"),
            r#"{"aa:bb:cc:dd:ee:01":{"since":1700000000,"ip":"192.168.1.50","host":"KidPhone"}}"#,
        )
        .unwrap();
        fs::write(
            sd.join("names.json"),
            r#"{"aa:bb:cc:dd:ee:02":"MacBook Pro"}"#,
        )
        .unwrap();
        fs::write(
            sd.join("known_devices.json"),
            r#"{"aa:bb:cc:dd:ee:02":{"ip":"192.168.1.20"}}"#,
        )
        .unwrap();
        fs::write(
            sd.join("feeds.json"),
            r#"{"seq":2,"feeds":[{"id":1,"name":"Anti-AD","url":"https://example.com/ad.txt","kind":"domain","interval":86400},{"id":2,"name":"CN Pack","url":"https://example.com/cn.urlpack","kind":"urlpack","interval":604800}]}"#,
        )
        .unwrap();
        fs::write(
            sd.join("domains.meta.json"),
            r#"{"enabled":true,"count":12345,"feed_counts":{"1":12345}}"#,
        )
        .unwrap();
        // Deliberately write invalid JSON into domains.json to prove feedlist NEVER parses it!
        fs::write(sd.join("domains.json"), "NOT-PARSED-3MB-STUB").unwrap();
        fs::write(
            sd.join("apps.json"),
            r#"{"seq":1,"apps":[{"id":1,"name":"WeChat","class":"social","feed":"2","sigs":[]}]}"#,
        )
        .unwrap();
        fs::write(
            td.join("dhcp.leases"),
            "1799999999 aa:bb:cc:dd:ee:02 192.168.1.20 mbp *\n",
        )
        .unwrap();
        fs::write(
            td.join("arp"),
            "IP address HW type Flags HW address Mask Device\n192.168.1.20 0x1 0x2 aa:bb:cc:dd:ee:02 * br-lan\n",
        )
        .unwrap();
        fs::write(
            td.join("zora-traffic-live.json"),
            r#"{"ts":1700000100,"bps":{"192.168.1.20":{"du":100,"dd":500,"pu":200,"pd":800}},"conns":{"192.168.1.20":12},"capped":{},"ring":[{"ts":1700000100,"du":100,"dd":500,"pu":200,"pd":800}]}"#,
        )
        .unwrap();
        fs::write(
            td.join("zora-traffic-hist.json"),
            r#"{"hours":{},"days":{"2026-12-28":{"du":1000,"dd":5000,"pu":2000,"pd":8000,"wrx":13000,"wtx":3000,"dev":{"192.168.1.20":[1000,5000,2000,8000]}}}}"#,
        )
        .unwrap();
        fs::write(
            td.join("zora-presence.json"),
            r#"{"last_sample":1700000100,"devs":{"aa:bb:cc:dd:ee:02":{"ip":"192.168.1.20","name":"MacBook Pro","online":true,"slots":{}}},"events":[]}"#,
        )
        .unwrap();

        let rw_disp = build_test_dispatcher_with_read_only(sd, td, false).await;
        rw_disp.flush_history_db(now_unix_secs(), true);
        let state_before = snapshot_tree(sd);
        let tmp_before = snapshot_tree(td);

        let disp = build_test_dispatcher_with_read_only(sd, td, true).await;

        // 1. status
        let st = RpcDispatcher::dispatch(&disp, "status", json!({})).await.unwrap();
        assert_eq!(st["success"], true);
        assert_eq!(st["engine"], "zorad-v4");
        assert_eq!(st["version"], "3.10.1");
        assert_eq!(st["blocked_count"], 1);
        assert_eq!(st["ebpf_active"], false);

        // 2. feedpresets (verifying urlpack + appid group + exact 6 presets)
        let fp = RpcDispatcher::dispatch(&disp, "feedpresets", json!({})).await.unwrap();
        let presets = fp["presets"].as_array().unwrap();
        assert_eq!(presets.len(), 6);
        let urlpack = presets
            .iter()
            .find(|p| p["id"] == "zora-urlpack-cn")
            .expect("zora-urlpack-cn preset must exist");
        assert_eq!(urlpack["group"], "appid");
        assert_eq!(urlpack["kind"], "urlpack");

        // 3. feedlist (uses domains.meta.json feed_counts, ignores domains.json)
        let fl = RpcDispatcher::dispatch(&disp, "feedlist", json!({})).await.unwrap();
        assert_eq!(fl["success"], true);
        let feeds = fl["feeds"].as_array().unwrap();
        assert_eq!(feeds.len(), 2);
        assert_eq!(feeds[0]["imported"], 12345);
        assert_eq!(feeds[1]["kind"], "urlpack");
        assert_eq!(feeds[1]["imported"], 1);

        // 4. geoipstatus
        let gs = RpcDispatcher::dispatch(&disp, "geoipstatus", json!({})).await.unwrap();
        assert_eq!(gs["success"], true);
        assert!(gs.get("v4").is_some());
        assert!(gs.get("v6").is_some());

        // 5. ebpfstats
        let es = RpcDispatcher::dispatch(&disp, "ebpfstats", json!({})).await.unwrap();
        assert_eq!(es["success"], true);
        assert_eq!(es["active"], false);
        assert!(es["dns_samples"].is_array());

        // 6. list (probe="1" ignored in M1, merges blocked + dhcp + arp + names)
        let ls = RpcDispatcher::dispatch(&disp, "list", json!({ "probe": "1" }))
            .await
            .unwrap();
        assert_eq!(ls["success"], true);
        assert_eq!(ls["blocked_count"], 1);
        let devs = ls["devices"].as_array().unwrap();
        assert_eq!(devs.len(), 2);
        let mbp = devs
            .iter()
            .find(|d| d["mac"] == "aa:bb:cc:dd:ee:02")
            .unwrap();
        assert_eq!(mbp["host"], "MacBook Pro");
        assert_eq!(mbp["online"], true);
        assert_eq!(mbp["is_new"], false);

        // 7. trafficlive
        let tl = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
            .await
            .unwrap();
        assert_eq!(tl["success"], true);
        assert_eq!(tl["range"], "today");
        assert!(tl["devices"].is_array());
        assert!(tl["series"].is_array());
        assert!(tl["daily"].is_array());
        assert!(tl["live_ring"].is_array());
        assert!(tl["totals"].is_object());

        // 8. modules_snapshot
        let ms = RpcDispatcher::dispatch(
            &disp,
            "modules_snapshot",
            json!({ "wants": "live_flows,device_timeline,wan_pulse,dns_radar,proxy_ledger,ingress_radar,autodirect,groups_curfew" }),
        )
        .await
        .unwrap();
        assert_eq!(ms["success"], true);
        assert!(ms["capabilities"].is_object());
        let mods = ms["modules"].as_object().unwrap();
        for k in [
            "live_flows",
            "device_timeline",
            "wan_pulse",
            "dns_radar",
            "proxy_ledger",
            "ingress_radar",
            "autodirect",
            "groups_curfew",
        ] {
            assert!(mods.contains_key(k), "missing module '{k}' in snapshot");
        }

        // 9. Remaining M1 RPCs (selfcheck, dashboard, syshealth, ipv6get, capabilities, wgget, tunnelsget, devicetimeline, liveflows, proxymap)
        for m in [
            "selfcheck",
            "dashboard",
            "syshealth",
            "ipv6get",
            "capabilities",
            "wgget",
            "tunnelsget",
            "devicetimeline",
            "liveflows",
            "proxymap",
        ] {
            let r = UbusHandler::invoke(&disp, m, json!({})).await.unwrap();
            assert!(r.is_object(), "RPC '{m}' must return a JSON object");
        }

        // 10. ws_snapshot
        let ws = disp.ws_snapshot().await;
        assert_eq!(ws["type"], "telemetry");
        assert!(ws["ts"].as_u64().unwrap_or(0) > 0);
        assert_eq!(ws["status"]["engine"], "zorad-v4");
        assert_eq!(ws["trafficlive"]["success"], true);
        assert_eq!(ws["ebpf"]["success"], true);

        // 11. Blocked internal RPC rejected with 403 over RpcDispatcher
        let blocked_err = RpcDispatcher::dispatch(&disp, "tick", json!({}))
            .await
            .unwrap_err();
        assert_eq!(blocked_err.code, 403);

        // 12. Shadow --read-only enforcement across schema, HTTP RpcDispatcher, UbusHandler, and dispatch_rpc
        assert_eq!(RpcDispatcher::schema(&rw_disp)["read_only"], false);
        assert_eq!(RpcDispatcher::schema(&disp)["read_only"], true);

        let ro_http_err = RpcDispatcher::dispatch(&disp, "block", json!({}))
            .await
            .unwrap_err();
        assert_eq!(ro_http_err.code, 403);

        let ro_ubus_write_err = UbusHandler::invoke(&disp, "block", json!({}))
            .await
            .unwrap_err();
        assert_eq!(
            ro_ubus_write_err.status,
            zora_ubus::UBUS_STATUS_PERMISSION_DENIED
        );

        let ro_ubus_internal_err = UbusHandler::invoke(&disp, "tick", json!({}))
            .await
            .unwrap_err();
        assert_eq!(
            ro_ubus_internal_err.status,
            zora_ubus::UBUS_STATUS_PERMISSION_DENIED
        );

        assert!(disp.dispatch_rpc("block", json!({})).await.is_err());
        assert!(disp.dispatch_rpc("tick", json!({})).await.is_err());

        // STRICT M1 READ-ONLY INVARIANT: ZERO files created, deleted, or modified!
        let state_after = snapshot_tree(sd);
        let tmp_after = snapshot_tree(td);
        assert_eq!(
            state_before, state_after,
            "state_dir MUST NOT be modified by any M1 RPC!"
        );
        assert_eq!(
            tmp_before, tmp_after,
            "tmp_dir MUST NOT be modified by any M1 RPC!"
        );
    }

    #[test]
    fn test_apps_matcher_summary_host_ip_and_ignores_port_only() {
        let td = TestDir::new("apps-matcher");
        let path = td.path().join("apps.json");
        let summaries = SummaryCache::new();

        fs::write(
            &path,
            r#"{
                "seq": 1,
                "apps": [
                    {
                        "id": 1,
                        "name": "WeChat",
                        "class": "social",
                        "curated": true,
                        "sigs": [
                            { "host": "weixin.qq.com" },
                            { "host": "*.wechat.com" },
                            { "ip": "101.226.103.0/24" }
                        ]
                    },
                    {
                        "id": 2,
                        "name": "CustomWeChatAPI",
                        "sigs": [
                            { "host": "api.weixin.qq.com", "manual": true },
                            { "ip": "101.226.103.42", "manual": true }
                        ]
                    },
                    {
                        "id": 3,
                        "name": "Bilibili",
                        "sigs": [
                            { "host": "bilibili" },
                            { "host": "upos-*.bilivideo.com" }
                        ]
                    },
                    {
                        "id": 4,
                        "name": "KingOfGlory",
                        "class": "game",
                        "sigs": [
                            { "proto": "tcp", "dport": "6000-9000" },
                            { "proto": "udp", "dport": "8000" }
                        ]
                    }
                ]
            }"#,
        )
        .unwrap();

        let matcher = summaries.apps_matcher(&path);

        // Exact/manual takes priority over parent suffix.
        assert_eq!(matcher.match_flow("api.weixin.qq.com", ""), "CustomWeChatAPI");
        // Suffix match (leading dot / subdomain boundary).
        assert_eq!(matcher.match_flow("sz.weixin.qq.com", ""), "WeChat");
        assert_eq!(matcher.match_flow("service.wechat.com", ""), "WeChat");
        assert_eq!(matcher.match_flow("wechat.com", ""), "WeChat");
        assert_eq!(matcher.match_flow("notwechat.com", ""), "");
        // Brand label match & mid-string wildcard match.
        assert_eq!(matcher.match_flow("api.bilibili.tv", ""), "Bilibili");
        assert_eq!(matcher.match_flow("upos-sz-mirror.bilivideo.com", ""), "Bilibili");
        // IPv4 / CIDR match preferring manual /32 over /24.
        assert_eq!(matcher.match_flow("", "101.226.103.42"), "CustomWeChatAPI");
        assert_eq!(matcher.match_flow("", "101.226.103.99"), "WeChat");
        // Port-only app MUST NEVER match (no host/ip signatures).
        assert_eq!(matcher.match_flow("", "198.51.100.7"), "");
        assert_eq!(matcher.match_flow("homeassistant.local", "198.51.100.7"), "");
    }

    #[tokio::test]
    async fn test_rpc_list_seeds_exact_v3_sources_excludes_stale_known_and_dedups_aliases() {
        let state_td = TestDir::new("list-state");
        let tmp_td = TestDir::new("list-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        fs::create_dir_all(td.join("uci")).unwrap();
        fs::write(
            sd.join("known_devices.json"),
            r#"{
                "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.10", "first": 1700000001, "assumed": false },
                "aa:bb:cc:dd:ee:99": { "ip": "192.168.1.10", "first": 1700000002, "assumed": true },
                "aa:bb:cc:dd:ee:02": { "last_ip": "192.168.1.42", "first": 1700000010, "assumed": false },
                "aa:bb:cc:dd:ee:88": { "ip": "192.168.1.42", "first": 1700000020 },
                "aa:bb:cc:dd:ee:77": { "ip": "192.168.1.99", "host": "StaleGhost", "first": 1699999999 }
            }"#,
        )
        .unwrap();
        fs::write(
            sd.join("aliases.json"),
            r#"{
                "aa:bb:cc:dd:ee:99": "aa:bb:cc:dd:ee:01",
                "aa:bb:cc:dd:ee:88": { "into": "aa:bb:cc:dd:ee:02" }
            }"#,
        )
        .unwrap();
        fs::write(
            sd.join("names.json"),
            r#"{
                "aa:bb:cc:dd:ee:01": "Desktop",
                "aa:bb:cc:dd:ee:02": "Sleeping iPad"
            }"#,
        )
        .unwrap();
        fs::write(
            sd.join("oui_cache.json"),
            r#"{ "aa:bb:cc": { "v": "Apple" } }"#,
        )
        .unwrap();
        fs::write(
            sd.join("device_icons.json"),
            r#"{ "aa:bb:cc:dd:ee:02": "tablet" }"#,
        )
        .unwrap();
        fs::write(
            sd.join("blocked.json"),
            r#"{ "aa:bb:cc:dd:ee:03": { "since": 1700000050, "ip": "192.168.1.55", "host": "BlockedCam" } }"#,
        )
        .unwrap();
        // UCI static host with multiple `list mac` including virtual alias .88
        fs::write(
            td.join("uci").join("dhcp"),
            "config host\n\toption name 'ipad-static'\n\toption ip '192.168.1.42'\n\tlist mac 'aa:bb:cc:dd:ee:02'\n\tlist mac 'aa:bb:cc:dd:ee:88'\n",
        )
        .unwrap();
        fs::write(
            td.join("dhcp.leases"),
            "1799999999 aa:bb:cc:dd:ee:01 192.168.1.10 desktop *\n",
        )
        .unwrap();
        // Live ARP on virtual alias .99 must mark canonical .01 as online via alias resolution
        fs::write(
            td.join("arp"),
            "IP address HW type Flags HW address Mask Device\n192.168.1.10 0x1 0x2 aa:bb:cc:dd:ee:99 * br-lan\n",
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let res = RpcDispatcher::dispatch(&disp, "list", json!({})).await.unwrap();
        let devs = res["devices"].as_array().unwrap();

        // Exact 3 devices: active lease (.01), offline UCI static host (.02), offline blocked (.03).
        // Virtual alias MACs (.99, .88) MUST fold into canonical MACs; stale historical MAC (.77)
        // present ONLY in known_devices.json MUST NOT be emitted.
        assert_eq!(devs.len(), 3);
        assert!(devs.iter().all(|d| d["mac"] != "aa:bb:cc:dd:ee:77"));
        assert!(devs.iter().all(|d| d["mac"] != "aa:bb:cc:dd:ee:99"));
        assert!(devs.iter().all(|d| d["mac"] != "aa:bb:cc:dd:ee:88"));

        let d1 = devs.iter().find(|d| d["mac"] == "aa:bb:cc:dd:ee:01").unwrap();
        assert_eq!(d1["online"], true);
        assert_eq!(d1["name"], "Desktop");
        assert_eq!(d1["first_seen"], 1700000001);
        assert_eq!(d1["first_assumed"], false);
        assert_eq!(d1["is_new"], false);
        assert_eq!(d1["aliases"], json!(["aa:bb:cc:dd:ee:99"]));

        let d2 = devs.iter().find(|d| d["mac"] == "aa:bb:cc:dd:ee:02").unwrap();
        assert_eq!(d2["online"], false);
        assert_eq!(d2["ip"], "192.168.1.42");
        assert_eq!(d2["name"], "Sleeping iPad");
        assert_eq!(d2["host"], "Sleeping iPad");
        assert_eq!(d2["vendor"], "Apple");
        assert_eq!(d2["icon"], "tablet");
        assert_eq!(d2["first_seen"], 1700000010);
        assert_eq!(d2["first_assumed"], false);
        assert_eq!(d2["blocked"], false);
        assert_eq!(d2["is_new"], false);
        assert_eq!(d2["aliases"], json!(["aa:bb:cc:dd:ee:88"]));

        let d3 = devs.iter().find(|d| d["mac"] == "aa:bb:cc:dd:ee:03").unwrap();
        assert_eq!(d3["online"], false);
        assert_eq!(d3["ip"], "192.168.1.55");
        assert_eq!(d3["host"], "BlockedCam");
        assert_eq!(d3["blocked"], true);
        assert_eq!(d3["is_new"], true);
        assert_eq!(d3["first_seen"], 0);
        assert_eq!(d3["first_assumed"], true);
    }

    #[tokio::test]
    async fn test_rpc_trafficlive_device_days_uses_v3_short_keys() {
        let state_td = TestDir::new("tl-state");
        let tmp_td = TestDir::new("tl-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        let today = format_local_day(now_unix_secs() as i64);
        fs::write(
            td.join("zora-traffic-hist.json"),
            format!(
                r#"{{"hours":{{}},"days":{{"{today}":{{"du":111,"dd":222,"pu":333,"pd":444,"wrx":666,"wtx":444,"dev":{{"192.168.1.20":[111,222,333,444]}}}}}}}}"#
            ),
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let tl = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
            .await
            .unwrap();
        let devs = tl["devices"].as_array().unwrap();
        let dev = devs.iter().find(|d| d["ip"] == "192.168.1.20").unwrap();
        let days = dev["days"].as_array().unwrap();
        assert_eq!(days.len(), 1);
        let d0 = &days[0];
        assert_eq!(d0["day"], today);
        assert_eq!(d0["du"], 111);
        assert_eq!(d0["dd"], 222);
        assert_eq!(d0["pu"], 333);
        assert_eq!(d0["pd"], 444);
        assert_eq!(d0["direct"], 333);
        assert_eq!(d0["proxy"], 777);
        assert_eq!(d0["up"], 444);
        assert_eq!(d0["dn"], 666);
        assert_eq!(d0["total"], 1110);
        assert!(d0.get("direct_up").is_none());
        assert!(d0.get("direct_dn").is_none());
        assert!(d0.get("proxy_up").is_none());
        assert!(d0.get("proxy_dn").is_none());

        // Top-level daily[] MUST also emit v3 short keys (du/dd/pu/pd), NOT direct_up/direct_dn.
        let daily = tl["daily"].as_array().unwrap();
        assert_eq!(daily.len(), 1);
        let day0 = &daily[0];
        assert_eq!(day0["day"], today);
        assert_eq!(day0["du"], 111);
        assert_eq!(day0["dd"], 222);
        assert_eq!(day0["pu"], 333);
        assert_eq!(day0["pd"], 444);
        assert_eq!(day0["direct"], 333);
        assert_eq!(day0["proxy"], 777);
        assert_eq!(day0["up"], 444);
        assert_eq!(day0["dn"], 666);
        assert_eq!(day0["total"], 1110);
        assert_eq!(day0["wan_rx"], 666);
        assert_eq!(day0["wan_tx"], 444);
        assert!(day0.get("direct_up").is_none());
        assert!(day0.get("direct_dn").is_none());
        assert!(day0.get("proxy_up").is_none());
        assert!(day0.get("proxy_dn").is_none());
    }

    #[tokio::test]
    async fn test_rpc_trafficlive_direct_and_proxy_conns() {
        let state_td = TestDir::new("tl-conns-state");
        let tmp_td = TestDir::new("tl-conns-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // Case 1: direct_conns & proxy_conns present (including proxy-only and mixed devices).
        let now_live = now_unix_secs();
        fs::write(
            td.join("zora-traffic-live.json"),
            format!(
                r#"{{"ts":{now_live},"dt":2,"bps":{{}},"conns":{{"192.168.1.10":5,"192.168.1.20":4}},"direct_conns":{{"192.168.1.10":2}},"proxy_conns":{{"192.168.1.10":3,"192.168.1.20":4}},"capped":{{}},"ring":[]}}"#
            ),
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let tl = RpcDispatcher::dispatch(&disp, "trafficlive", json!({ "range": "today" }))
            .await
            .unwrap();
        let devs = tl["devices"].as_array().unwrap();
        let d10 = devs.iter().find(|d| d["ip"] == "192.168.1.10").unwrap();
        assert_eq!(d10["conns"], 5);
        assert_eq!(d10["direct_conns"], 2);
        assert_eq!(d10["proxy_conns"], 3);

        let d20 = devs.iter().find(|d| d["ip"] == "192.168.1.20").unwrap();
        assert_eq!(d20["conns"], 4);
        assert_eq!(d20["direct_conns"], 0);
        assert_eq!(d20["proxy_conns"], 4);

        assert_eq!(tl["totals"]["direct_ct_count"], 2);
        assert_eq!(tl["totals"]["proxy_ct_count"], 7);
        assert_eq!(tl["summary"]["direct_ct_count"], 2);
        assert_eq!(tl["summary"]["proxy_ct_count"], 7);

        // Case 2: legacy live_doc omitting direct_conns / proxy_conns falls back to direct=conns, proxy=0.
        let state_td2 = TestDir::new("tl-conns-legacy-state");
        let tmp_td2 = TestDir::new("tl-conns-legacy-tmp");
        fs::write(
            tmp_td2.path().join("zora-traffic-live.json"),
            format!(
                r#"{{"ts":{now_live},"dt":2,"bps":{{}},"conns":{{"192.168.1.30":6}},"capped":{{}},"ring":[]}}"#
            ),
        )
        .unwrap();

        let disp2 = build_test_dispatcher(state_td2.path(), tmp_td2.path()).await;
        let tl2 = RpcDispatcher::dispatch(&disp2, "trafficlive", json!({ "range": "today" }))
            .await
            .unwrap();
        let devs2 = tl2["devices"].as_array().unwrap();
        let d30 = devs2.iter().find(|d| d["ip"] == "192.168.1.30").unwrap();
        assert_eq!(d30["conns"], 6);
        assert_eq!(d30["direct_conns"], 6);
        assert_eq!(d30["proxy_conns"], 0);
        assert_eq!(tl2["totals"]["direct_ct_count"], 6);
        assert_eq!(tl2["totals"]["proxy_ct_count"], 0);
        assert_eq!(tl2["summary"]["direct_ct_count"], 6);
        assert_eq!(tl2["summary"]["proxy_ct_count"], 0);
    }

    #[tokio::test]
    async fn test_rpc_wgget_mtu_priority_and_1280_fallback() {
        let state_td = TestDir::new("wg-state");
        let tmp_td = TestDir::new("wg-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // Case 1: wg0.conf explicit MTU = 1420 overrides wg-peers.json meta.mtu.
        fs::write(
            sd.join("wg0.conf"),
            "[Interface]\nListenPort = 51820\nAddress = 10.66.0.1/24\nMTU = 1420\n",
        )
        .unwrap();
        fs::write(sd.join("wg-peers.json"), r#"{"mtu":1380,"peers":{}}"#).unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let wg1 = RpcDispatcher::dispatch(&disp, "wgget", json!({})).await.unwrap();
        assert_eq!(wg1["success"], true);
        assert_eq!(wg1["mtu"], 1420);

        // Case 2: wg0.conf omits MTU -> reads meta.mtu from wg-peers.json.
        fs::write(
            sd.join("wg0.conf"),
            "[Interface]\nListenPort = 51820\nAddress = 10.66.0.1/24\n",
        )
        .unwrap();
        let wg2 = RpcDispatcher::dispatch(&disp, "wgget", json!({})).await.unwrap();
        assert_eq!(wg2["mtu"], 1380);

        // Case 3: neither wg0.conf nor wg-peers.json sets MTU -> fallback 1280 (never null).
        fs::write(sd.join("wg-peers.json"), r#"{"peers":{}}"#).unwrap();
        let disp3 = build_test_dispatcher(sd, td).await;
        let wg3 = RpcDispatcher::dispatch(&disp3, "wgget", json!({})).await.unwrap();
        assert_eq!(wg3["mtu"], 1280);
    }

    #[tokio::test]
    async fn test_ebpfstats_and_syshealth_expose_memory_credibility_and_wal_replay() {
        let state_td = TestDir::new("cred-state");
        let tmp_td = TestDir::new("cred-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // Seed a WAL record in tmp_dir/.wal and verify startup replay restores DNS into EbpfRuntime!
        let wal_dir = td.join(".wal");
        {
            let (store, _) = WalStore::open(WalConfig {
                dir: wal_dir.clone(),
                flush_secs: 120,
                compact_bytes: WAL_COMPACT_BYTES,
            });
            let dns = [WalDnsSample {
                ip: "93.184.216.34".to_string(),
                host: "example.com".to_string(),
                cnames: vec![],
                ts: now_unix_secs(),
                ifindex: 2,
            }];
            assert_eq!(store.flush_if_dirty(&[], &dns, "seed").unwrap(), 1);
        }

        let disp = build_test_dispatcher(sd, td).await;
        let es = RpcDispatcher::dispatch(&disp, "ebpfstats", json!({}))
            .await
            .unwrap();
        assert_eq!(es["success"], true);
        assert_eq!(es["ip_map_capacity"], 4096);
        assert_eq!(es["ip_map_truncated"], false);
        assert!(es["v4_packets"].is_u64());
        assert!(es["v6_packets"].is_u64());
        assert!(es["wal"].is_object());
        assert_eq!(es["wal"]["recovered_records"], 1);
        assert_eq!(es["dns_cache_entries"], 1);

        let sh = RpcDispatcher::dispatch(&disp, "syshealth", json!({}))
            .await
            .unwrap();
        assert_eq!(sh["success"], true);

        let (expected_soft_kb, expected_hard_kb) = adaptive_memory_limits_kb();
        assert!((96 * 1024..=160 * 1024).contains(&expected_soft_kb));
        assert!((128 * 1024..=256 * 1024).contains(&expected_hard_kb));

        for (label, doc) in [("ebpfstats", &es), ("syshealth", &sh)] {
            let cred = &doc["credibility"];
            assert!(cred.is_object(), "{label} must include credibility object");
            assert_eq!(cred["soft_limit_kb"], expected_soft_kb);
            assert_eq!(cred["hard_limit_kb"], expected_hard_kb);
            assert_eq!(cred["ip_map_capacity"], 4096);
            assert!(cred["wal_pending_deltas"].is_u64());
            assert!(cred["wal_last_flush_ts"].is_u64());
            assert_eq!(cred["truncated"]["ip_map"], false);
            assert_eq!(cred["truncated"]["dns_ringbuf"], false);

            let mem = &doc["memory"];
            assert!(mem["rss_kb"].is_u64(), "{label}.memory.rss_kb missing");
            assert!(mem["hwm_kb"].is_u64(), "{label}.memory.hwm_kb missing");
            assert_eq!(mem["soft_limit_kb"], expected_soft_kb);
            assert_eq!(mem["hard_limit_kb"], expected_hard_kb);
            let rss_kb = mem["rss_kb"].as_u64().unwrap();
            assert_eq!(
                mem["pressure"],
                memory_pressure_label_for_limits(rss_kb, expected_soft_kb, expected_hard_kb),
                "{label}.memory.pressure must match adaptive limits"
            );
        }
    }

    #[tokio::test]
    async fn test_enforce_memory_watermark_adaptive_limits_cooldown_and_evlog_gating() {
        let state_td = TestDir::new("wm-adapt-state");
        let tmp_td = TestDir::new("wm-adapt-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();
        fs::write(
            sd.join("domains.json"),
            r#"{"enabled":true,"names":{"ads.example.test":1}}"#,
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let snap = disp.load_blocked_domains_snapshot();
        assert_eq!(snap.blocked.len(), 1);
        // Seed >150 snapshot frames (e.g. expanded 1s ring) to verify only hard watermark trims it.
        {
            let mut sring = disp.snapshot_ring.lock().unwrap();
            for i in 0..260u64 {
                sring.push_back(crate::timeslice::TickSnapshot {
                    ts: 10_000 + i,
                    dt_ms: 1000,
                    dn_bytes: 100,
                    dn_bps: 100,
                    ..crate::timeslice::TickSnapshot::default()
                });
            }
            assert_eq!(sring.len(), 260);
        }

        let evlog_path = td.join("zora-events.log");
        let evlog_lines = || -> usize {
            fs::read_to_string(&evlog_path)
                .map(|s| s.lines().filter(|l| !l.trim().is_empty()).count())
                .unwrap_or(0)
        };

        // 2 GB router tier: soft = 160 MiB (163_840 KiB), hard = 245 MiB (250_880 KiB).
        let (soft_2g, hard_2g) = crate::state::adaptive_memory_limits_for_mem_mb(2048);
        assert_eq!(soft_2g, 160 * 1024);
        assert_eq!(hard_2g, 245 * 1024);

        // Normal 61-90 MiB RSS (and exact soft boundary) must produce 0 evictions & 0 evlog hits.
        assert!(!disp.enforce_memory_watermark_for_limits(61 * 1024, soft_2g, hard_2g, 1000));
        assert!(!disp.enforce_memory_watermark_for_limits(90 * 1024, soft_2g, hard_2g, 1055));
        assert!(!disp.enforce_memory_watermark_for_limits(soft_2g, soft_2g, hard_2g, 1110));
        assert!(!disp.enforce_memory_watermark_for_rss(61 * 1024, 1120));
        assert_eq!(evlog_lines(), 0);

        // Exceeding soft watermark (>160 MiB) triggers once, preserves blocked_domains_cache,
        // and emits exactly 1 evlog entry.
        assert!(disp.enforce_memory_watermark_for_limits(soft_2g + 512, soft_2g, hard_2g, 2000));
        assert_eq!(evlog_lines(), 1);
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_some());
            assert_eq!(guard.snapshot.blocked.len(), 1);
        }
        assert_eq!(disp.snapshot_ring.lock().unwrap().len(), 260);

        // Within 120s soft cooldown -> skipped, no additional evlog spam.
        assert!(!disp.enforce_memory_watermark_for_limits(soft_2g + 4096, soft_2g, hard_2g, 2055));
        assert!(!disp.enforce_memory_watermark_for_limits(soft_2g + 4096, soft_2g, hard_2g, 2119));
        assert_eq!(evlog_lines(), 1);

        // At +120s -> allowed again, still preserves blocked_domains_cache, evlog increments to 2.
        assert!(disp.enforce_memory_watermark_for_limits(soft_2g + 4096, soft_2g, hard_2g, 2120));
        assert_eq!(evlog_lines(), 2);
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_some());
        }

        // Crossing hard watermark (>245 MiB) enforces 60s hard cooldown, then evicts blocked cache
        // and trims snapshot_ring down to SNAPSHOT_RING_CAP (150 frames).
        assert!(!disp.enforce_memory_watermark_for_limits(hard_2g + 512, soft_2g, hard_2g, 2179));
        assert_eq!(evlog_lines(), 2);
        assert!(disp.enforce_memory_watermark_for_limits(hard_2g + 512, soft_2g, hard_2g, 2180));
        assert_eq!(evlog_lines(), 3);
        {
            let guard = disp.blocked_domains_cache.lock().unwrap();
            assert!(guard.stat_key.is_none());
            assert!(guard.snapshot.blocked.is_empty());
        }
        {
            let sring = disp.snapshot_ring.lock().unwrap();
            assert_eq!(sring.len(), crate::timeslice::SNAPSHOT_RING_CAP);
            assert_eq!(sring.front().map(|f| f.ts), Some(10_000 + 110));
            assert_eq!(sring.back().map(|f| f.ts), Some(10_000 + 259));
        }

        // 256/512 MB router tier: soft = 96 MiB, hard = 128 MiB.
        let (soft_low, hard_low) = crate::state::adaptive_memory_limits_for_mem_mb(512);
        assert_eq!((soft_low, hard_low), (96 * 1024, 128 * 1024));
        assert_eq!(
            crate::state::adaptive_memory_limits_for_mem_mb(256),
            (96 * 1024, 128 * 1024)
        );
        assert!(!disp.enforce_memory_watermark_for_limits(61 * 1024, soft_low, hard_low, 3000));
        assert!(disp.enforce_memory_watermark_for_limits(97 * 1024, soft_low, hard_low, 3000));
        assert_eq!(evlog_lines(), 4);

        // Public enforce_memory_watermark() returns adaptive MemoryCredibility matching host limits.
        let (host_soft, host_hard) = adaptive_memory_limits_kb();
        let cred = disp.enforce_memory_watermark();
        assert_eq!(cred.soft_limit_kb, host_soft);
        assert_eq!(cred.hard_limit_kb, host_hard);
        assert_eq!(
            cred.pressure,
            memory_pressure_label_for_limits(cred.rss_kb, host_soft, host_hard)
        );
    }

    #[tokio::test]
    async fn test_m2_64_rpc_completeness_schema_and_readonly_invariants() {
        // 1. Exact counts and uniqueness: 18 M1 + 50 M2 = 68 unique read-only RPCs.
        assert_eq!(M1_READ_ONLY_RPCS.len(), 18);
        assert_eq!(M2_READ_ONLY_RPCS.len(), 50);
        let mut unique_ro: HashSet<&str> = HashSet::new();
        for &m in M1_READ_ONLY_RPCS.iter().chain(M2_READ_ONLY_RPCS.iter()) {
            assert!(
                unique_ro.insert(m),
                "duplicate RPC in M1/M2 read-only lists: '{m}'"
            );
            assert!(crate::is_read_only_rpc(m));
            assert!(is_allowed_external(m));
            assert!(!is_write_method(m));
        }
        assert_eq!(unique_ro.len(), 68);

        // 2. ubus_method_specs() covers all 166 RPCs; rpc_schema_json() exposes 156 external RPCs.
        let specs = ubus_method_specs();
        assert_eq!(specs.len(), 166);
        let spec_names: HashSet<&str> = specs.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(spec_names.len(), 166);
        for &m in &unique_ro {
            assert!(spec_names.contains(m), "ubus_method_specs missing '{m}'");
        }

        let schema = rpc_schema_json();
        assert_eq!(schema["success"], true);
        assert_eq!(schema["engine"], "zorad-v4");
        assert_eq!(schema["milestone"], "M3");
        assert_eq!(schema["read_only"], false);
        assert_eq!(schema["read_only_count"], 68);
        assert_eq!(schema["write_count"], 88);
        assert_eq!(schema["internal_count"], 10);
        let methods = schema["methods"].as_object().unwrap();
        assert_eq!(methods.len(), 156);
        for &m in &unique_ro {
            let meta = methods
                .get(m)
                .unwrap_or_else(|| panic!("rpc_schema_json missing method '{m}'"));
            assert_eq!(
                meta["read_only"], true,
                "schema method '{m}' must have read_only == true"
            );
        }

        // 3. All 10 INTERNAL_ONLY_RPCS hard-blocked externally.
        assert_eq!(INTERNAL_ONLY_RPCS.len(), 10);
        for &internal in INTERNAL_ONLY_RPCS {
            assert!(
                !is_allowed_external(internal),
                "internal RPC '{internal}' must be blocked externally"
            );
            assert!(!crate::is_read_only_rpc(internal));
            assert!(!methods.contains_key(internal));
            assert!(spec_names.contains(internal));
        }

        // 4. All 88 KNOWN_WRITE_RPCS exposed externally with write classification (Admin RBAC).
        assert_eq!(KNOWN_WRITE_RPCS.len(), 88);
        for &w in KNOWN_WRITE_RPCS {
            assert!(
                is_allowed_external(w),
                "write RPC '{w}' must be allowed externally (with Admin RBAC) in M3"
            );
            assert!(
                is_write_method(w),
                "write RPC '{w}' must have is_write_method == true"
            );
            let meta = methods
                .get(w)
                .unwrap_or_else(|| panic!("rpc_schema_json missing write method '{w}'"));
            assert_eq!(meta["read_only"], false);
            assert!(spec_names.contains(w));
        }

        // 5. Offline smoke-dispatch of all 49 M2 RPCs with zero writes to state_dir.
        let state_td = TestDir::new("m2-smoke-state");
        let tmp_td = TestDir::new("m2-smoke-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();
        fs::write(sd.join("version"), "3.10.1\n").unwrap();

        let disp = build_test_dispatcher_with_read_only(sd, td, true).await;
        let before = snapshot_tree(sd);
        // Pre-seed bounded in-memory caches for network-probing RPCs so the test stays 100% offline.
        if let Ok(mut g) = disp.stun_cache.lock() {
            *g = Some((
                Instant::now(),
                json!({ "success": true, "running": true, "nat_type": "CachedOffline", "cached": true }),
            ));
        }
        if let Ok(mut g) = disp.update_cache.lock() {
            *g = Some((
                Instant::now(),
                json!({ "success": true, "running": true, "current": "3.10.1", "latest": "3.10.1", "has_update": false, "cached": true }),
            ));
        }

        for &m in M2_READ_ONLY_RPCS {
            let params = match m {
                "iconsearch" => json!({ "q": "" }),
                "updatecheck" => json!({ "force": false }),
                _ => json!({}),
            };
            let res = RpcDispatcher::dispatch(&disp, m, params.clone())
                .await
                .unwrap_or_else(|e| panic!("M2 RPC '{m}' failed via RpcDispatcher: {e:?}"));
            assert!(
                res.is_object(),
                "M2 RPC '{m}' must return a JSON object, got {res:?}"
            );
            let ubus_res = UbusHandler::invoke(&disp, m, params)
                .await
                .unwrap_or_else(|e| panic!("M2 RPC '{m}' failed via UbusHandler: {e:?}"));
            assert!(ubus_res.is_object());
        }

        // Verify internal RPCs return 403 over external API, and unknown RPCs return NotFound.
        let err_int = RpcDispatcher::dispatch(&disp, "tick", json!({}))
            .await
            .unwrap_err();
        assert_eq!(err_int.code, 403);
        assert!(UbusHandler::invoke(&disp, "nonexistent_rpc_xyz", json!({})).await.is_err());

        // Strict read-only invariant: zero files created or modified in state_dir.
        let after = snapshot_tree(sd);
        assert_eq!(
            before, after,
            "M2 read-only smoke test MUST NOT write anything to state_dir"
        );
    }

    #[tokio::test]
    async fn test_selfcheck_and_syshealth_primary_zorad_mode_and_shadow_fallback() {
        let state_td = TestDir::new("selfcheck-primary-state");
        let tmp_td = TestDir::new("selfcheck-primary-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // 1. Primary zorad mode (!read_only, scheduler_running=true, logread_alive=true)
        //    MUST pass watcher and logread WITHOUT /var/run/zora-watch.pid, and emit exact 13 v3 checks.
        let disp = build_test_dispatcher_with_read_only(sd, td, false).await;
        disp.scheduler_running.store(true, Ordering::Release);
        disp.logread_alive.store(true, Ordering::Release);

        let sc = disp.rpc_selfcheck().await;
        assert_eq!(sc["success"], true);
        let checks = sc["checks"].as_array().expect("checks array");
        let ids: Vec<&str> = checks
            .iter()
            .filter_map(|c| c["id"].as_str())
            .collect();
        assert_eq!(
            ids,
            vec![
                "watcher",
                "luci_realip",
                "logread",
                "rulesfile",
                "nftset",
                "nfthook",
                "geodb",
                "state",
                "appstats",
                "autoprot",
                "proxyengine",
                "qosmate",
                "dnsmasq",
            ],
            "selfcheck MUST emit the exact 13 v3 checks in order"
        );
        let find_chk = |id: &str| {
            checks
                .iter()
                .find(|c| c["id"].as_str() == Some(id))
                .unwrap_or_else(|| panic!("missing selfcheck '{id}'"))
        };

        let watcher = find_chk("watcher");
        assert_eq!(watcher["ok"], true);
        let watcher_detail = watcher["detail"].as_str().unwrap_or("");
        assert!(
            watcher_detail.contains("zorad scheduler") && watcher_detail.contains("eBPF"),
            "watcher detail should identify zorad scheduler and eBPF state: {watcher}"
        );
        assert_eq!(watcher["hint"], "");

        let logread = find_chk("logread");
        assert_eq!(logread["ok"], true);
        assert!(
            logread["detail"]
                .as_str()
                .unwrap_or("")
                .contains("zorad logread -f"),
            "logread detail should identify zorad in-process watcher: {logread}"
        );

        let sh = disp.rpc_syshealth().await;
        assert_eq!(sh["success"], true);
        let zorawatch = sh["services"]
            .as_array()
            .expect("services array")
            .iter()
            .find(|s| s["id"].as_str() == Some("zorawatch"))
            .expect("zorawatch service entry");
        assert_eq!(zorawatch["ok"], true);
        assert_eq!(zorawatch["state"], "running");
        assert!(
            zorawatch["detail"]
                .as_str()
                .unwrap_or("")
                .contains("zorad (pid "),
            "syshealth zorawatch detail should include zorad pid: {zorawatch}"
        );

        // 2. Shadow --read-only mode MUST fall back to legacy zora-watch.pid inspection.
        let ro_disp = build_test_dispatcher_with_read_only(sd, td, true).await;
        let ro_sc = ro_disp.rpc_selfcheck().await;
        let ro_checks = ro_sc["checks"].as_array().expect("ro checks");
        let ro_watcher = ro_checks
            .iter()
            .find(|c| c["id"].as_str() == Some("watcher"))
            .unwrap();
        assert_eq!(ro_watcher["ok"], false);
        assert_eq!(ro_watcher["detail"], "not running");
        assert_eq!(ro_watcher["hint"], "/etc/init.d/zora-watch restart");

        let ro_logread = ro_checks
            .iter()
            .find(|c| c["id"].as_str() == Some("logread"))
            .unwrap();
        assert_eq!(ro_logread["ok"], false);

        // Writing a live PID to watch_pid_file makes shadow-mode watcher check pass.
        fs::write(td.join("zora-watch.pid"), format!("{}\n", std::process::id())).unwrap();
        let ro_sc_live = ro_disp.rpc_selfcheck().await;
        let ro_watcher_live = ro_sc_live["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"].as_str() == Some("watcher"))
            .unwrap();
        assert_eq!(ro_watcher_live["ok"], true);
        assert!(ro_watcher_live["detail"]
            .as_str()
            .unwrap_or("")
            .starts_with("running (pid "));
    }

    #[test]
    fn test_parse_tc_output_iproute2_618() {
        let qdisc_out = "\
qdisc hfsc 1: root refcnt 2 default 13
 Sent 987654321 bytes 654321 pkt (dropped 0, overlimits 1234 requeues 0)
 backlog 0b 0p requeues 0
qdisc cake 8001: parent 1:11 bandwidth 50Mbit besteffort triple-isolate nat nowash ack-filter split-gso rtt 100ms raw overhead 0
 Sent 12000 bytes 100 pkt (dropped 4, overlimits 0 requeues 0)
 backlog 0b 0p requeues 0
 memory used: 64Kb of 4Mb
 capacity estimate: 50Mbit
 min/max network layer size:           40 /    1492
 min/max overhead-adjusted size:       40 /    1492
 average network hdr offset:           14

                  Tin 0
  thresh         50Mbit
  target            5ms
  interval        100ms
  pk_delay        420us
  av_delay        110us
  sp_delay         12us
  backlog            0b
  pkts              100
  bytes           12000
  way_inds            0
  way_miss            4
  way_cols            0
  drops               9
  marks               0
qdisc cake 8002: parent 1:13 bandwidth 300Mbit besteffort triple-isolate nat
 Sent 500000 bytes 400 pkt (dropped 0, overlimits 0 requeues 0)
  pk_delay        1.8ms
  av_delay        350us
  drops               1
";
        // Intentionally out-of-order classes (1:15 before 1:11) to assert ascending id sort.
        let class_out = "\
class hfsc 1: root
 Sent 0 bytes 0 pkt (dropped 0, overlimits 0 requeues 0)
class hfsc 1:15 parent 1:1 leaf 8005: sc m1 0bit d 0us m2 10Mbit
 Sent 8000 bytes 20 pkt (dropped 2, overlimits 5 requeues 0)
 backlog 0b 0p requeues 0
class hfsc 1:13 parent 1:1 leaf 8002: sc m1 0bit d 0us m2 100Mbit
 Sent 500000 bytes 400 pkt (dropped 3, overlimits 11 requeues 0)
 backlog 0b 0p requeues 0
class hfsc 1:12 parent 1:1 leaf 8003: sc m1 0bit d 0us m2 40Mbit
 Sent 64000 bytes 80 pkt (dropped 0, overlimits 1 requeues 0)
class hfsc 1:14 parent 1:1 leaf 8004: sc m1 0bit d 0us m2 80Mbit
 Sent 256000 bytes 200 pkt (dropped 0, overlimits 0 requeues 0)
class hfsc 1:11 parent 1:1 leaf 8001: sc m1 0bit d 0us m2 50Mbit
 Sent 12000 bytes 100 pkt (dropped 2, overlimits 7 requeues 0)
 backlog 0b 0p requeues 0
";
        let tiers = parse_tc_output(qdisc_out, class_out, "up");
        assert_eq!(tiers.len(), 5);
        let ids: Vec<&str> = tiers.iter().filter_map(|t| t["id"].as_str()).collect();
        assert_eq!(ids, vec!["1:11", "1:12", "1:13", "1:14", "1:15"]);

        // 1:11: q_drops (9) > class drops (2) -> drops = 9; delays from cake qdisc
        assert_eq!(tiers[0]["label"], "Realtime (EF)");
        assert_eq!(tiers[0]["dir"], "up");
        assert_eq!(tiers[0]["bytes"], 12000);
        assert_eq!(tiers[0]["pkts"], 100);
        assert_eq!(tiers[0]["drops"], 9);
        assert_eq!(tiers[0]["overlimits"], 7);
        assert_eq!(tiers[0]["pk_delay"], "420us");
        assert_eq!(tiers[0]["av_delay"], "110us");

        // 1:12: no qdisc entry -> defaults to "-"
        assert_eq!(tiers[1]["label"], "Interactive (CS5/AF)");
        assert_eq!(tiers[1]["pk_delay"], "-");
        assert_eq!(tiers[1]["av_delay"], "-");

        // 1:13: class drops (3) > q_drops (1) -> drops = 3
        assert_eq!(tiers[2]["label"], "Default (CS0)");
        assert_eq!(tiers[2]["drops"], 3);
        assert_eq!(tiers[2]["overlimits"], 11);
        assert_eq!(tiers[2]["pk_delay"], "1.8ms");
        assert_eq!(tiers[2]["av_delay"], "350us");

        assert_eq!(tiers[3]["label"], "Streaming");
        assert_eq!(tiers[4]["label"], "Bulk (CS1)");
        assert_eq!(tiers[4]["drops"], 2);
        assert_eq!(tiers[4]["overlimits"], 5);
    }

    #[tokio::test]
    async fn test_liveflows_sorts_by_live_bps_then_bytes() {
        let state_td = TestDir::new("lf-sort-state");
        let tmp_td = TestDir::new("lf-sort-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        fs::write(
            td.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
        )
        .unwrap();

        // Sighting 1: flow A has huge cumulative bytes (50000), flow B has tiny bytes (1000).
        fs::write(
            td.join("nf_conntrack"),
            concat!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=10000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=40000 [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=8.8.8.8 sport=50002 dport=443 packets=5 bytes=500 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=50002 packets=5 bytes=500 [ASSURED]\n",
            ),
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let none_eng = ProxyEngineInfo::default();
        let r1 = disp
            .build_liveflows(&none_eng, &json!({ "limit": 10, "mode": "all" }))
            .await;
        let f1 = r1["flows"].as_array().unwrap();
        assert_eq!(f1.len(), 2);
        // On first sighting (both 0 bps), tie-break on cumulative bytes desc -> 1.1.1.1 first.
        assert_eq!(f1[0]["dst_ip"], "1.1.1.1");
        assert_eq!(f1[1]["dst_ip"], "8.8.8.8");

        // Wait >50ms so FlowRateTracker computes live bps delta, then burst bytes on 8.8.8.8 while 1.1.1.1 stays idle.
        tokio::time::sleep(Duration::from_millis(80)).await;
        fs::write(
            td.join("nf_conntrack"),
            concat!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=10000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=40000 [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=8.8.8.8 sport=50002 dport=443 packets=15 bytes=2500 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=50002 packets=15 bytes=8500 [ASSURED]\n",
            ),
        )
        .unwrap();

        let r2 = disp
            .build_liveflows(&none_eng, &json!({ "limit": 10, "mode": "all" }))
            .await;
        let f2 = r2["flows"].as_array().unwrap();
        assert_eq!(f2.len(), 2);
        // Now 8.8.8.8 has live bps > 0 and MUST sort ahead of higher-cumulative-bytes idle 1.1.1.1!
        assert_eq!(f2[0]["dst_ip"], "8.8.8.8");
        assert!(f2[0]["dn_bps"].as_u64().unwrap_or(0) > 0);
        assert_eq!(f2[1]["dst_ip"], "1.1.1.1");
        assert_eq!(f2[1]["dn_bps"], 0);
    }

    #[tokio::test]
    async fn test_liveflows_prefers_fresh_flow_rates_2s_on_first_sight() {
        let state_td = TestDir::new("lf-rate2s-state");
        let tmp_td = TestDir::new("lf-rate2s-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        fs::write(
            td.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
        )
        .unwrap();

        fs::write(
            td.join("nf_conntrack"),
            concat!(
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=1.1.1.1 sport=50001 dport=443 packets=50 bytes=10000 src=1.1.1.1 dst=192.168.1.20 sport=443 dport=50001 packets=50 bytes=40000 [ASSURED]\n",
                "ipv4 2 tcp 6 300 ESTABLISHED src=192.168.1.20 dst=8.8.8.8 sport=50002 dport=443 packets=5 bytes=500 src=8.8.8.8 dst=192.168.1.20 sport=443 dport=50002 packets=5 bytes=500 [ASSURED]\n",
            ),
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let now = now_unix_secs();
        {
            let mut rates = disp.flow_rates_2s.lock().unwrap();
            // Fresh 2s rate for smaller-bytes flow 8.8.8.8 -> must apply immediately on first sight.
            rates.insert(
                flow_4tuple_key("192.168.1.20", 50002, "8.8.8.8", 443),
                FlowRate2s {
                    up_bps: 1500,
                    dn_bps: 9000,
                    ts: now,
                },
            );
            // Stale (>6s) entry for 1.1.1.1 -> must be ignored so FlowRateTracker fallback (0 B/s) applies.
            rates.insert(
                flow_4tuple_key("192.168.1.20", 50001, "1.1.1.1", 443),
                FlowRate2s {
                    up_bps: 99_999,
                    dn_bps: 99_999,
                    ts: now.saturating_sub(15),
                },
            );
        }

        let none_eng = ProxyEngineInfo::default();
        let res = disp
            .build_liveflows(&none_eng, &json!({ "limit": 10, "mode": "all" }))
            .await;
        let flows = res["flows"].as_array().unwrap();
        assert_eq!(flows.len(), 2);
        assert_eq!(flows[0]["dst_ip"], "8.8.8.8");
        assert_eq!(flows[0]["up_bps"], 1500);
        assert_eq!(flows[0]["dn_bps"], 9000);
        assert_eq!(flows[1]["dst_ip"], "1.1.1.1");
        assert_eq!(flows[1]["up_bps"], 0);
        assert_eq!(flows[1]["dn_bps"], 0);
    }

    #[tokio::test]
    async fn test_syshealth_cpu_pct_wan_loc_lan_subnets_and_storage_mount() {
        let state_td = TestDir::new("sh-parity-state");
        let tmp_td = TestDir::new("sh-parity-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // Subnet 1 has explicit `cidr`; subnet 2 lacks `cidr` and must mask host IP into network CIDR.
        fs::write(
            td.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"},{"ip":"10.20.30.45","plen":16}]}"#,
        )
        .unwrap();

        let disp = build_test_dispatcher_with_read_only(sd, td, false).await;
        let lan = disp.read_lan_info();
        assert_eq!(
            lan.subnets,
            vec!["192.168.1.0/24".to_string(), "10.20.0.0/16".to_string()]
        );

        // CPU delta calculation from /proc/stat line:
        // Sample 1: total = 1000, idle_all = 800 -> no prev -> fallback(load1=1.0, cores=4) = 25.0
        let stat1 = "cpu  100 0 100 750 50 0 0 0 0 0\ncpu0 50 0 50 375 25 0 0 0 0 0\n";
        let pct1 = disp.compute_cpu_pct_from_stat(Some(stat1), 1700000001, "1.00", 4);
        assert_eq!(pct1, 25.0);
        assert!(td.join("zora-cpu-stat").exists());

        // Sample 2: dt_total = 200, dt_idle = 150 -> busy = 50 -> 25.0%
        let stat2 = "cpu  140 0 110 890 60 0 0 0 0 0\n";
        let pct2 = disp.compute_cpu_pct_from_stat(Some(stat2), 1700000003, "1.00", 4);
        assert_eq!(pct2, 25.0);

        // Sample 3: dt_total = 100, dt_idle = 35 -> busy = 65 -> 65.0%
        let stat3 = "cpu  190 0 125 920 65 0 0 0 0 0\n";
        let pct3 = disp.compute_cpu_pct_from_stat(Some(stat3), 1700000005, "0.10", 4);
        assert_eq!(pct3, 65.0);

        // Read-only mode MUST NOT write zora-cpu-stat.
        let tmp_ro = TestDir::new("sh-parity-ro-tmp");
        let ro_disp = build_test_dispatcher_with_read_only(sd, tmp_ro.path(), true).await;
        let _ = ro_disp.compute_cpu_pct_from_stat(Some(stat1), 1700000001, "0.50", 2);
        assert!(!tmp_ro.path().join("zora-cpu-stat").exists());

        // syshealth response shape checks: cpu_pct in system & gateway, wan_loc is null (not string), storage.mount present.
        let sh = disp.rpc_syshealth().await;
        assert_eq!(sh["success"], true);
        assert!(sh["system"]["cpu_pct"].is_f64());
        assert!(sh["gateway"]["cpu_pct"].is_f64());
        assert!(sh["gateway"]["wan_loc"].is_null());
        assert_eq!(
            sh["gateway"]["lan_subnets"],
            json!(["192.168.1.0/24", "10.20.0.0/16"])
        );
        let top_mount = sh["storage"]["mount"].as_str().unwrap_or("");
        let gw_mount = sh["gateway"]["storage"]["mount"].as_str().unwrap_or("");
        assert!(!top_mount.is_empty(), "storage.mount must be populated");
        assert_eq!(top_mount, gw_mount);
    }

    #[tokio::test]
    #[allow(deprecated)]
    async fn test_dashboard_schedules_active_and_streaming_login_log() {
        let state_td = TestDir::new("dash-parity-state");
        let tmp_td = TestDir::new("dash-parity-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        let now = now_unix_secs();
        let t = now as libc::time_t;
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        unsafe {
            libc::localtime_r(&t, &mut tm);
        }
        let wday = tm.tm_wday.clamp(0, 6) as u32;
        let other_wday = (wday + 3) % 7;

        // Rule 1: enabled & covers current minute (00:00 -> 23:59 on today's wday, or overnight if 23:59)
        let (active_start, active_stop) = if tm.tm_hour == 23 && tm.tm_min == 59 {
            ("23:00", "01:00")
        } else {
            ("00:00", "23:59")
        };
        // Rule 2: enabled, but wrong weekday -> MUST NOT count as active!
        // Rule 3: disabled -> MUST NOT count as active!
        fs::write(
            sd.join("schedule.json"),
            json!({
                "rules": [
                    { "id": 1, "enabled": true, "days": [wday], "start": active_start, "stop": active_stop },
                    { "id": 2, "enabled": true, "days": [other_wday], "start": "00:00", "stop": "23:59" },
                    { "id": 3, "enabled": false, "days": [wday], "start": "00:00", "stop": "23:59" }
                ]
            })
            .to_string(),
        )
        .unwrap();

        // Write >600 KB of old login.log lines BEFORE today's tail entries so any 512 KB cap would drop them!
        let mut log_buf = String::with_capacity(640 * 1024);
        let old_line = "1600000000|luci|failure|198.51.100.1|old-padding-entry-to-exceed-512kb-boundary\n";
        while log_buf.len() < 600 * 1024 {
            log_buf.push_str(old_line);
        }
        log_buf.push_str(&format!("{now}|luci|success|192.168.1.20|root\n"));
        log_buf.push_str(&format!("{now}|ssh|failure|203.0.113.9|root\n"));
        log_buf.push_str(&format!("{now}|luci|failure|203.0.113.10|admin\n"));
        fs::write(sd.join("login.log"), &log_buf).unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let dash = disp.rpc_dashboard().await;
        assert_eq!(dash["success"], true);
        assert_eq!(dash["schedules"], 3);
        assert_eq!(dash["schedules_active"], 1);
        assert_eq!(dash["logins_ok_today"], 1);
        assert_eq!(dash["logins_fail_today"], 2);
        assert_eq!(dash["logins_fail_24h"], 2);
        let recent = dash["recent"].as_array().unwrap();
        assert_eq!(recent.len(), 6);
        assert_eq!(recent[0]["ts"], now);
        assert_eq!(recent[0]["result"], "failure");

        let ir = disp.build_ingressradar();
        assert_eq!(ir["fail_24h"], 2);
    }

    #[test]
    fn test_infer_node_cc_v3_parity_and_guarded_gb() {
        // Previously missing countries restored to match v3 modules.lua:2381-2456
        assert_eq!(infer_node_cc("🇦🇪 Dubai 01"), "AE");
        assert_eq!(infer_node_cc("迪拜高速"), "AE");
        assert_eq!(infer_node_cc("DXB-Edge"), "AE");
        assert_eq!(infer_node_cc("阿根廷 01"), "AR");
        assert_eq!(infer_node_cc("智利圣地亚哥"), "CL");
        assert_eq!(infer_node_cc("哥伦比亚节点"), "CO");
        assert_eq!(infer_node_cc("西班牙马德里"), "ES");
        assert_eq!(infer_node_cc("MAD-01"), "ES");
        assert_eq!(infer_node_cc("以色列特拉维夫"), "IL");
        assert_eq!(infer_node_cc("TLV-01"), "IL");
        assert_eq!(infer_node_cc("意大利米兰"), "IT");
        assert_eq!(infer_node_cc("MXP-01"), "IT");
        assert_eq!(infer_node_cc("马来西亚吉隆坡"), "MY");
        assert_eq!(infer_node_cc("KUL-01"), "MY");
        assert_eq!(infer_node_cc("泰国曼谷"), "TH");
        assert_eq!(infer_node_cc("BKK-01"), "TH");
        assert_eq!(infer_node_cc("土耳其伊斯坦布尔"), "TR");
        assert_eq!(infer_node_cc("IST-01"), "TR");
        assert_eq!(infer_node_cc("南非约翰内斯堡"), "ZA");
        assert_eq!(infer_node_cc("JNB-01"), "ZA");
        assert_eq!(infer_node_cc("新西兰奥克兰"), "NZ");
        assert_eq!(infer_node_cc("乌克兰基辅"), "UA");
        assert_eq!(infer_node_cc("沙特吉达"), "SA");
        assert_eq!(infer_node_cc("波兰华沙"), "PL");
        assert_eq!(infer_node_cc("爱尔兰都柏林"), "IE");

        // Guarded GB tag: byte quantities MUST NEVER match GB (UK)!
        assert_eq!(infer_node_cc("剩余流量：64.75 GB"), "");
        assert_eq!(infer_node_cc("200GB 套餐"), "");
        assert_eq!(infer_node_cc("10.5 GB"), "");
        // Explicit GB country tags MUST match GB!
        assert_eq!(infer_node_cc("[GB] Node 01"), "GB");
        assert_eq!(infer_node_cc("(GB) Fast"), "GB");
        assert_eq!(infer_node_cc("【GB】01"), "GB");
        assert_eq!(infer_node_cc("GB-01"), "GB");
        assert_eq!(infer_node_cc("Node_GB_02"), "GB");
    }

    #[tokio::test]
    async fn test_proxymap_uses_full_proxyledger_and_effective_bytes_zero_default() {
        let state_td = TestDir::new("pm-parity-state");
        let tmp_td = TestDir::new("pm-parity-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        fs::write(
            sd.join("appstats.json"),
            r#"{
                "proxy": { "ProxyGroup": 500000 },
                "node": { "🇭🇰 HK-01": 400000, "StaleNode": 900000 },
                "ph": {
                    "github.com": {
                        "b": 400000,
                        "g": { "ProxyGroup": 400000 },
                        "n": { "🇭🇰 HK-01": 400000 }
                    }
                }
            }"#,
        )
        .unwrap();
        fs::write(
            sd.join("proxy_budget.json"),
            r#"{"nodes":{"🇭🇰 HK-01":{"mult":2.0,"limit_gb":100}},"groups":{}}"#,
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let engine = ProxyEngineInfo {
            engine: "honk".to_string(),
            label: "Honk".to_string(),
            api_addr: String::new(),
            clash_addr: String::new(),
            secret: String::new(),
        };
        let caps = json!({
            "proxy_active": true,
            "proxy_engine": "honk",
            "proxy_label": "Honk",
            "lucky": false,
            "wg_home": false,
        });

        let mut health_map = HashMap::new();
        health_map.insert(
            "🇭🇰 HK-01".to_string(),
            crate::honk::HonkNodeHealth {
                id: "1".to_string(),
                name: "🇭🇰 HK-01".to_string(),
                protocol: Some("vless".to_string()),
                latency_ms: Some(42.0),
                state: Some("ok".to_string()),
            },
        );
        let mut group_now = HashMap::new();
        group_now.insert("ProxyGroup".to_string(), "🇭🇰 HK-01".to_string());

        let pl = disp.build_proxyledger_with_live(
            &engine,
            &caps,
            "total",
            false,
            &health_map,
            &group_now,
        );
        // StaleNode filtered out via active_n, HK-01 retains top_hosts and 2x effective_bytes.
        let nodes = pl["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0]["name"], "🇭🇰 HK-01");
        assert_eq!(nodes[0]["effective_bytes"], 800000);
        assert_eq!(nodes[0]["top_hosts"][0]["host"], "github.com");
        assert_eq!(pl["stale_nodes"], 1);
        let hosts = pl["hosts"].as_array().unwrap();
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0]["group"], "ProxyGroup");
        assert_eq!(hosts[0]["node"], "🇭🇰 HK-01");
    }

    #[tokio::test]
    async fn test_rpc_wgget_addresses_fallback_and_version_cache() {
        let state_td = TestDir::new("wg-parity-state");
        let tmp_td = TestDir::new("wg-parity-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();

        // wg0.conf omits `Address =` -> should fall back to wg-peers.json `address` first.
        fs::write(sd.join("wg0.conf"), "[Interface]\nListenPort = 51820\n").unwrap();
        fs::write(
            sd.join("wg-peers.json"),
            r#"{"address":["10.77.0.1/24"],"peers":{}}"#,
        )
        .unwrap();
        fs::write(
            td.join("zora-wgo-ver.json"),
            r#"{"key":"mock","val":"wireguard-go v0.0.20230223"}"#,
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;
        let wg1 = RpcDispatcher::dispatch(&disp, "wgget", json!({})).await.unwrap();
        assert_eq!(wg1["success"], true);
        assert_eq!(wg1["addresses"], json!(["10.77.0.1/24"]));
        assert_eq!(wg1["version"], "wireguard-go v0.0.20230223");

        // When wg-peers.json also omits `address`, default to ["10.66.0.1/24"].
        fs::write(sd.join("wg-peers.json"), r#"{"peers":{}}"#).unwrap();
        let disp2 = build_test_dispatcher(sd, td).await;
        let wg2 = RpcDispatcher::dispatch(&disp2, "wgget", json!({})).await.unwrap();
        assert_eq!(wg2["addresses"], json!(["10.66.0.1/24"]));
    }

    #[test]
    fn test_build_ip_to_mac_deterministic_ghost_vs_active_and_tiebreaks() {
        // 1. Active real MAC (`online: true`) beats offline ghost MAC even when ghost has
        //    both a smaller MAC and a newer timestamp.
        // 2. Two offline MACs sharing an IP -> highest max(last_seen, online_since, first_seen) wins.
        // 3. Two MACs with equal online & timestamp -> lexicographically smallest MAC wins.
        // 4. Missing IP falls back to known_devices.json deterministically (smallest MAC wins)
        //    without overriding presence-mapped IPs.
        let pres: PresenceLiteSlim = serde_json::from_value(json!({
            "last_sample": 1_700_000_000u64,
            "devs": {
                "00:11:22:33:44:01": {
                    "ip": "192.168.1.50",
                    "online": false,
                    "last_seen": 9_999_999u64,
                    "online_since": 0,
                    "first_seen": 100
                },
                "ff:ee:dd:cc:bb:02": {
                    "ip": "192.168.1.50",
                    "online": true,
                    "last_seen": 1_700_000_000u64,
                    "online_since": 1_699_999_000u64,
                    "first_seen": 1_699_000_000u64
                },
                "aa:bb:cc:00:00:01": {
                    "ip": "192.168.1.60",
                    "online": false,
                    "last_seen": 500,
                    "online_since": 0,
                    "first_seen": 100
                },
                "aa:bb:cc:00:00:02": {
                    "ip": "192.168.1.60",
                    "online": false,
                    "last_seen": 100,
                    "online_since": 900,
                    "first_seen": 50
                },
                "cc:dd:ee:00:00:09": {
                    "ip": "192.168.1.70",
                    "online": true,
                    "last_seen": 1000,
                    "online_since": 0,
                    "first_seen": 0
                },
                "CC:DD:EE:00:00:02": {
                    "ip": "192.168.1.70",
                    "online": true,
                    "last_seen": 1000,
                    "online_since": 0,
                    "first_seen": 0
                }
            }
        }))
        .unwrap();

        let known = json!({
            "00:00:00:00:00:01": { "ip": "192.168.1.50" },
            "bb:00:00:00:00:09": { "ip": "192.168.1.80" },
            "BB:00:00:00:00:02": { "ip": "192.168.1.80" }
        });

        let map = build_ip_to_mac(&known, Some(&pres));
        assert_eq!(map.get("192.168.1.50").map(String::as_str), Some("ff:ee:dd:cc:bb:02"));
        assert_eq!(map.get("192.168.1.60").map(String::as_str), Some("aa:bb:cc:00:00:02"));
        assert_eq!(map.get("192.168.1.70").map(String::as_str), Some("cc:dd:ee:00:00:02"));
        assert_eq!(map.get("192.168.1.80").map(String::as_str), Some("bb:00:00:00:00:02"));
    }

    #[tokio::test]
    async fn test_rpc_dnslog_and_flowlog_dispatch() {
        let state_td = TestDir::new("ringlog-rpc-state");
        let tmp_td = TestDir::new("ringlog-rpc-tmp");
        let disp = build_test_dispatcher(state_td.path(), tmp_td.path()).await;

        {
            let mut dns = disp.dns_log.lock().unwrap();
            dns.push(DnsLogEntry {
                ts: 1_700_000_001,
                client_ip: "192.168.1.10".to_string(),
                client_name: "MacBook".to_string(),
                domain: "ads.tracker.example".to_string(),
                qtype: "A".to_string(),
                status: "blocked".to_string(),
                rcode: 0,
                answers: Vec::new(),
                source: "dnsmasq".to_string(),
            });
            dns.push(DnsLogEntry {
                ts: 1_700_000_002,
                client_ip: "192.168.1.10".to_string(),
                client_name: "MacBook".to_string(),
                domain: "api.github.com".to_string(),
                qtype: "AAAA".to_string(),
                status: "allowed".to_string(),
                rcode: 0,
                answers: vec!["2606:50c0:8000::154".to_string()],
                source: "ebpf".to_string(),
            });
            dns.push(DnsLogEntry {
                ts: 1_700_000_003,
                client_ip: "192.168.1.20".to_string(),
                client_name: "iPhone".to_string(),
                domain: "pixel.tracker.example".to_string(),
                qtype: "A".to_string(),
                status: "blocked".to_string(),
                rcode: 3,
                answers: Vec::new(),
                source: "ebpf".to_string(),
            });
        }

        let dns_all = RpcDispatcher::dispatch(&disp, "dnslog", json!({}))
            .await
            .unwrap();
        assert_eq!(dns_all["success"], true);
        assert_eq!(dns_all["total"], 3);
        assert_eq!(dns_all["matched"], 3);
        assert_eq!(dns_all["max_rows"], 2000);
        assert_eq!(dns_all["stats"]["total"], 3);
        assert_eq!(dns_all["stats"]["blocked"], 2);
        assert_eq!(dns_all["stats"]["allowed"], 1);
        assert_eq!(dns_all["entries"].as_array().unwrap().len(), 3);
        // Newest-first order
        assert_eq!(dns_all["entries"][0]["domain"], "pixel.tracker.example");

        let dns_page = UbusHandler::invoke(
            &disp,
            "dnslog",
            json!({
                "q": "tracker",
                "status": "blocked",
                "qtype": "A",
                "offset": "1",
                "limit": "1"
            }),
        )
        .await
        .unwrap();
        assert_eq!(dns_page["success"], true);
        assert_eq!(dns_page["matched"], 2);
        assert_eq!(dns_page["offset"], 1);
        assert_eq!(dns_page["limit"], 1);
        assert_eq!(dns_page["entries"].as_array().unwrap().len(), 1);
        assert_eq!(dns_page["entries"][0]["domain"], "ads.tracker.example");
        assert_eq!(dns_page["entries"][0]["client_ip"], "192.168.1.10");

        {
            let mut fl = disp.flow_log.lock().unwrap();
            fl.push(FlowLogEntry {
                ts: 1_700_000_010,
                start_ts: 1_700_000_001,
                client_ip: "192.168.1.10".to_string(),
                client_name: "MacBook".to_string(),
                domain: "github.com".to_string(),
                dst_ip: "140.82.121.4".to_string(),
                dst_port: 443,
                proto: "tcp".to_string(),
                app: "GitHub".to_string(),
                outbound: "Proxy".to_string(),
                node: "HK-01".to_string(),
                mode: "proxy".to_string(),
                up: 400,
                dn: 1600,
                bytes: 2000,
            });
            fl.push(FlowLogEntry {
                ts: 1_700_000_020,
                start_ts: 1_700_000_015,
                client_ip: "192.168.1.20".to_string(),
                client_name: "iPhone".to_string(),
                domain: "bilibili.com".to_string(),
                dst_ip: "119.29.29.29".to_string(),
                dst_port: 443,
                proto: "udp".to_string(),
                app: "Bilibili".to_string(),
                outbound: "DIRECT".to_string(),
                node: String::new(),
                mode: "direct".to_string(),
                up: 100,
                dn: 900,
                bytes: 1000,
            });
            fl.push(FlowLogEntry {
                ts: 1_700_000_030,
                start_ts: 1_700_000_022,
                client_ip: "192.168.1.10".to_string(),
                client_name: "MacBook".to_string(),
                domain: "api.github.com".to_string(),
                dst_ip: "140.82.121.6".to_string(),
                dst_port: 443,
                proto: "tcp".to_string(),
                app: "GitHub".to_string(),
                outbound: "Proxy".to_string(),
                node: "JP-02".to_string(),
                mode: "proxy".to_string(),
                up: 500,
                dn: 2500,
                bytes: 3000,
            });
        }

        let fl_all = RpcDispatcher::dispatch(&disp, "flowlog", json!({}))
            .await
            .unwrap();
        assert_eq!(fl_all["success"], true);
        assert_eq!(fl_all["total"], 3);
        assert_eq!(fl_all["matched"], 3);
        assert_eq!(fl_all["max_rows"], 2000);
        assert_eq!(fl_all["stats"]["total"], 3);
        assert_eq!(fl_all["stats"]["proxy"], 2);
        assert_eq!(fl_all["stats"]["direct"], 1);
        assert_eq!(fl_all["stats"]["total_bytes"], 6000);

        let fl_filtered = UbusHandler::invoke(
            &disp,
            "flowlog",
            json!({
                "q": "github",
                "client": "MacBook",
                "mode": "proxy",
                "app": "GitHub",
                "offset": 1,
                "limit": 1
            }),
        )
        .await
        .unwrap();
        assert_eq!(fl_filtered["success"], true);
        assert_eq!(fl_filtered["matched"], 2);
        assert_eq!(fl_filtered["entries"].as_array().unwrap().len(), 1);
        assert_eq!(fl_filtered["entries"][0]["domain"], "github.com");
        assert_eq!(fl_filtered["entries"][0]["bytes"], 2000);
    }

    #[tokio::test]
    async fn test_devicetimeline_suppresses_superseded_offline_ghost_mac() {
        let state_td = TestDir::new("dt-ghost-state");
        let tmp_td = TestDir::new("dt-ghost-tmp");
        let disp = build_test_dispatcher(state_td.path(), tmp_td.path()).await;

        let now = now_unix_secs();
        let live_mac = "02:42:fc:1e:6f:b7";
        let ghost_mac = "02:42:ff:48:dc:ee";
        let other_offline_mac = "aa:bb:cc:dd:ee:99";
        let shared_ip = "192.168.1.91";

        // Stale DHCP lease points live_mac to an old IP, while live kernel ARP has 192.168.1.91.
        fs::write(
            tmp_td.path().join("dhcp.leases"),
            format!("1999999999 {live_mac} 192.168.1.250 Transmission *\n"),
        )
        .unwrap();
        fs::write(
            tmp_td.path().join("arp"),
            format!(
                "IP address       HW type     Flags       HW address            Mask     Device\n\
                 {shared_ip}     0x1         0x2         {live_mac}     *        br-lan\n"
            ),
        )
        .unwrap();

        // Presence contains both the current online container MAC and the superseded offline ghost MAC,
        // plus a genuinely offline separate device.
        fs::write(
            tmp_td.path().join("zora-presence.json"),
            serde_json::to_string(&json!({
                "created_ts": now - 86400,
                "last_sample": now - 5,
                "devs": {
                    live_mac: {
                        "mac": live_mac,
                        "ip": shared_ip,
                        "name": "Transmission",
                        "vendor": "",
                        "online": true,
                        "online_since": now - 3600,
                        "offline_since": 0,
                        "last_seen": now - 5,
                        "first_seen": now - 7200,
                        "slots": {}
                    },
                    ghost_mac: {
                        "mac": ghost_mac,
                        "ip": shared_ip,
                        "name": "Transmission",
                        "vendor": "",
                        "online": false,
                        "online_since": 0,
                        "offline_since": now - 600,
                        "last_seen": now - 600,
                        "first_seen": now - 86400,
                        "slots": {}
                    },
                    other_offline_mac: {
                        "mac": other_offline_mac,
                        "ip": "192.168.1.99",
                        "name": "OldPhone",
                        "vendor": "",
                        "online": false,
                        "online_since": 0,
                        "offline_since": now - 1200,
                        "last_seen": now - 1200,
                        "first_seen": now - 86400,
                        "slots": {}
                    }
                },
                "events": [
                    {
                        "ts": now - 590,
                        "kind": "online",
                        "mac": live_mac,
                        "ip": shared_ip,
                        "name": "Transmission",
                        "vendor": "",
                        "duration_s": 0,
                        "inferred": false
                    },
                    {
                        "ts": now - 600,
                        "kind": "offline",
                        "mac": ghost_mac,
                        "ip": shared_ip,
                        "name": "Transmission",
                        "vendor": "",
                        "duration_s": 1200,
                        "inferred": false
                    },
                    {
                        "ts": now - 1200,
                        "kind": "offline",
                        "mac": other_offline_mac,
                        "ip": "192.168.1.99",
                        "name": "OldPhone",
                        "vendor": "",
                        "duration_s": 3600,
                        "inferred": false
                    }
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        fs::write(
            tmp_td.path().join("zora-traffic-live.json"),
            serde_json::to_string(&json!({
                "ts": now,
                "dt": 2,
                "bps": {
                    shared_ip: { "du": 26, "dd": 1024, "pu": 0, "pd": 0 }
                },
                "conns": {
                    shared_ip: 29
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Live kernel ARP IP must beat stale lease IP in collect_devices_readonly().
        let dev_rows = disp.collect_devices_readonly();
        let tx_row = dev_rows.iter().find(|r| r.mac == live_mac).unwrap();
        assert_eq!(tx_row.ip, shared_ip);

        let res = disp.rpc_devicetimeline();
        assert_eq!(res["success"], json!(true));

        let devices = res["devices"].as_array().unwrap();
        assert_eq!(devices.len(), 2);
        assert!(
            devices.iter().any(|d| {
                d["mac"] == live_mac
                    && d["name"] == "Transmission"
                    && d["ip"] == shared_ip
                    && d["online"] == json!(true)
                    && d["up_bps"] == json!(26)
                    && d["dn_bps"] == json!(1024)
                    && d["conns"] == json!(29)
            }),
            "active Transmission MAC must be returned online with live IP stats"
        );
        assert!(
            !devices.iter().any(|d| d["mac"] == ghost_mac),
            "superseded offline ghost MAC must be suppressed from devicetimeline.devices"
        );
        assert!(
            devices
                .iter()
                .any(|d| d["mac"] == other_offline_mac && d["online"] == json!(false)),
            "unrelated genuinely offline device must remain visible"
        );

        let events = res["events"].as_array().unwrap();
        assert_eq!(events.len(), 2);
        assert!(
            !events.iter().any(|e| e["mac"] == ghost_mac),
            "superseded ghost MAC offline event must be suppressed from devicetimeline.events"
        );

        assert_eq!(res["summary"]["total_devices"], json!(2));
        assert_eq!(res["summary"]["online_now"], json!(1));
        assert_eq!(res["summary"]["offline_now"], json!(1));
        assert_eq!(res["summary"]["events_24h"], json!(2));
    }

    #[tokio::test]
    async fn test_build_capabilities_includes_structured_deps_and_wan_pulse_latency_lookup() {
        let dir = TestDir::new("caps-deps");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let disp = build_test_dispatcher(&state, &tmp).await;

        // Non-honk proxy active -> autodirect.status must be "readonly" and proxy.status "running"
        let oc_info = ProxyEngineInfo {
            engine: "openclash".to_string(),
            label: "OpenClash".to_string(),
            ..ProxyEngineInfo::default()
        };
        let caps = disp.build_capabilities(&oc_info).await;
        assert_eq!(caps["success"], true);
        assert_eq!(caps["proxy_engine"], "openclash");
        let deps = caps.get("deps").expect("capabilities must include deps");
        assert_eq!(deps["proxy"]["status"], "running");
        assert_eq!(deps["proxy"]["engine"], "openclash");
        assert_eq!(deps["proxy"]["label"], "OpenClash");
        assert_eq!(deps["autodirect"]["status"], "readonly");
        assert_eq!(deps["autodirect"]["proxy_engine"], "openclash");
        assert_eq!(deps["autodirect"]["adapter"], "mihomo_rule_provider");
        assert_eq!(deps["autodirect"]["mounted"], false);
        assert_eq!(deps["autodirect"]["writable"], false);
        assert_eq!(deps["autodirect"]["provider_name"], "zora-autodirect");
        assert!(deps["autodirect"]["mount_hint"]
            .as_str()
            .unwrap()
            .contains("RULE-SET,zora-autodirect,DIRECT"));
        assert!(deps["autodirect"]["script_installed"].is_boolean());
        assert!(deps["autodirect"]["jq_installed"].is_boolean());
        assert!(["running", "stopped", "missing"]
            .contains(&deps["qosmate"]["status"].as_str().unwrap()));
        assert!(["running", "stopped", "missing"]
            .contains(&deps["wg"]["status"].as_str().unwrap()));
        assert!(["running", "stopped", "missing"]
            .contains(&deps["dns_learn"]["status"].as_str().unwrap()));
        assert!(["ebpf", "tcpdump", "none"]
            .contains(&deps["dns_learn"]["backend"].as_str().unwrap()));
        assert_eq!(deps["geoip"]["status"], "missing");
        assert_eq!(deps["geoip"]["v4"], false);
        assert_eq!(deps["geoip"]["v6"], false);
        assert!(["running", "stopped", "missing"]
            .contains(&deps["lucky"]["status"].as_str().unwrap()));
        assert!(["running", "stopped", "missing"]
            .contains(&deps["dnsmasq"]["status"].as_str().unwrap()));
        assert_eq!(deps["dnsmasq"]["logqueries"], false);

        // Verify WAN pulse 1m latency lookup feeds rpc_snapshotslice fallback
        fs::write(
            tmp.join("zora-wan-pulse-mins.json"),
            serde_json::to_string(&json!({
                "v": 1,
                "pts": [
                    [3000, 16.4, 21.0, 5.2, 48.7, 1, 0]
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        let slice = disp
            .rpc_snapshotslice(&json!({ "ts": 3020, "window_sec": 30 }))
            .await;
        assert_eq!(slice["success"], true);
        assert_eq!(slice["latency"]["wan_ms"], 16.4);
        assert_eq!(slice["latency"]["dns_ms"], 5.2);
        assert_eq!(slice["latency"]["proxy_ms"], 48.7);
        assert_eq!(slice["latency"]["loss_pct"], 25.0);
    }

    #[tokio::test]
    async fn test_login_log_prefers_non_empty_hot_tmpfs_with_flash_fallback() {
        let state_td = TestDir::new("login-hot-state");
        let tmp_td = TestDir::new("login-hot-tmp");
        let sd = state_td.path();
        let td = tmp_td.path();
        let now = now_unix_secs();

        // Seed flash login.log with 1 failure.
        fs::write(
            sd.join("login.log"),
            format!("{now}|ssh|failure|203.0.113.1|root\n"),
        )
        .unwrap();

        let disp = build_test_dispatcher(sd, td).await;

        // 1. Empty hot tmpfs file falls back to flash login.log.
        fs::write(td.join("zora-login.log"), "").unwrap();
        assert_eq!(disp.login_log_read_path(), sd.join("login.log"));
        let dash_empty = disp.rpc_dashboard().await;
        assert_eq!(dash_empty["logins_fail_24h"], 1);
        assert_eq!(disp.build_ingressradar()["fail_24h"], 1);

        // 2. Non-empty hot tmpfs zora-login.log takes precedence over flash login.log.
        fs::write(
            td.join("zora-login.log"),
            format!(
                "{now}|luci|success|192.168.1.20|root\n\
                 {now}|ssh|failure|203.0.113.9|root\n\
                 {now}|luci|failure|203.0.113.10|admin\n\
                 {now}|ssh|failure|203.0.113.11|root\n"
            ),
        )
        .unwrap();
        assert_eq!(disp.login_log_read_path(), td.join("zora-login.log"));
        let dash_hot = disp.rpc_dashboard().await;
        assert_eq!(dash_hot["logins_ok_today"], 1);
        assert_eq!(dash_hot["logins_fail_today"], 3);
        assert_eq!(dash_hot["logins_fail_24h"], 3);
        assert_eq!(disp.build_ingressradar()["fail_24h"], 3);
    }

    #[tokio::test]
    async fn test_modules_snapshot_parallel_preserves_aliases_and_unknown_filtering() {
        let state_td = TestDir::new("ms-alias-state");
        let tmp_td = TestDir::new("ms-alias-tmp");
        let disp = build_test_dispatcher(state_td.path(), tmp_td.path()).await;

        let ms = RpcDispatcher::dispatch(
            &disp,
            "modules_snapshot",
            json!({ "wants": "live_flows,liveflows,proxymap,devicetimeline,unknown_mod" }),
        )
        .await
        .unwrap();
        assert_eq!(ms["success"], true);
        assert_eq!(ms["running"], true);
        assert!(ms["capabilities"].is_object());
        let mods = ms["modules"].as_object().unwrap();
        assert!(mods.contains_key("live_flows"));
        assert!(mods.contains_key("liveflows"));
        assert_eq!(mods["live_flows"], mods["liveflows"]);
        assert!(mods.contains_key("proxymap"));
        assert!(mods.contains_key("devicetimeline"));
        assert!(!mods.contains_key("unknown_mod"));
    }
}
