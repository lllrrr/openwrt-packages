//! RPC dispatcher, [`ZoraConfig`], [`ZoraDispatcher`], and domain sub-modules.

mod devices;
mod dispatch;
mod helpers;
mod system;
mod telemetry;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{json, Value};
use tracing::{debug, info, warn};
use zora_ebpf::{DnsSample, EbpfRuntime, EbpfStatsSnapshot};
use zora_geoip::GeoIpManager;
use zora_ubus::MethodSpec;

use crate::honk::HonkClient;
use crate::ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};
use crate::snapshot::SnapshotHub;
use crate::state::{
    adaptive_memory_limits_kb, format_local_day, memory_pressure_label_for_limits, now_unix_secs,
    read_json_typed, read_meminfo, read_proc_self_memory_kb, read_storage_policy_for_mem,
    read_trimmed, snapshot_2s_cap, JsonFileCache, MemoryCredibility, SummaryCache,
    TelemetryTruncation, TrafficLiveSlim, TrafficRamState,
};
use crate::ubus_method_specs;
use crate::wal::{
    WalConfig, WalDnsSample, WalIpSample, WalStatus, WalStore, WAL_COMPACT_BYTES,
};
use crate::write_util::{
    append_evlog, lock_state_file_sync, next_tmp_seq, state_file_lock, write_json_atomic,
};

pub(crate) use helpers::{
    build_ip_to_mac, check_dnssec_proxy, flow_4tuple_key, is_local_redirect_dnat, is_non_proxy_ob,
    is_yyyy_mm_dd, json_id_opt, parse_cake_qdisc, parse_tc_dir_ex, resolve_alias_mac,
    top_hosts_json, val_u64, ActiveFlowMeta, BlockedDomainsCache, BlockedDomainsSnapshot,
    CompactDomainSet, DeviceRow, DnsHitsMem, FinalWatchMem, FlowRate2s, FlowRateTracker,
    HonkPendingFlow, LanInfo, PendingDnsHit, ProxyFlowDedup, TrafficHistHoursSlim,
};

/// How long a 1s sampling demand stays active after the last subscriber request.
pub(crate) const LIVE_1S_DEMAND_TTL_MS: u64 = 15_000;

/// Verified-obsolete pre-SQLite legacy cache files inside `state_dir`.
/// Safe to auto-remove on startup once both `history.db` (`sqlite_only`) and `logs.db` are active.
/// Never includes `dns-log.jsonl.gz` / `flow-log.jsonl.gz` (read by `PersistentRingLog`),
/// `app_ips.json`, `apps.json`, `wan_pulse*.json`, `dnshits.json`, `login.log`, `block-audit.log`,
/// `timeslice_archive/*`, or any config/rule JSON.
pub(crate) const OBSOLETE_LEGACY_CACHE_FILES: [&str; 8] = [
    "fakeip.json",
    "ct_seen.json",
    "honk_pending.json",
    "honk_seen.json",
    "traffic_history.json",
    "traffic_mins.json",
    "appstats.json",
    "presence.json",
];

/// Runtime path configuration for [`ZoraDispatcher`].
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
    pub(crate) wal: Option<WalStore>,
    pub(crate) snapshots: SnapshotHub,
    pub(crate) flow_rates: FlowRateTracker,
    pub(crate) flow_rates_2s: Mutex<HashMap<String, FlowRate2s>>,
    pub(crate) stun_cache: Mutex<Option<(Instant, Value)>>,
    pub(crate) update_cache: Mutex<Option<(Instant, Value)>>,
    pub(crate) cpu_prev: Mutex<Option<(u64, u64, f64)>>,
    pub(crate) scheduler_running: Arc<AtomicBool>,
    pub(crate) logread_alive: Arc<AtomicBool>,
    pub(crate) dns_fallback_active: Arc<AtomicBool>,
    pub(crate) autodirect_inflight: Arc<AtomicBool>,
    pub(crate) geoip_dl_inflight: Arc<AtomicBool>,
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
    pub(crate) last_presence_sample_mono: AtomicU64,
    pub(crate) last_presence_ckpt_mono: AtomicU64,
    pub(crate) last_wan_pulse_mono: AtomicU64,
    pub(crate) last_wan_pulse_ckpt_mono: AtomicU64,
    pub(crate) last_wan_pulse_mins_ckpt_mono: AtomicU64,
    pub(crate) last_login_log_ckpt_mono: AtomicU64,
    pub(crate) last_tick_ok_mono: AtomicU64,
    pub(crate) ckpt_flush_mono: Mutex<HashMap<String, u64>>,
    pub(crate) alert_cooldown_mono: Mutex<HashMap<String, u64>>,
    pub(crate) presence_seen_mono: Mutex<HashMap<String, u64>>,
    pub(crate) bruteforce_hits_mono: Mutex<VecDeque<(u64, String)>>,
    pub(crate) feed_err_backoff_mono: Mutex<HashMap<String, u64>>,
    /// In-process monotonic deadlines (`mono_secs`) guarding pre-NTP temporary bans
    /// and adblock pauses against premature expiry when NTP jumps wall clock +56 years.
    pub(crate) temp_ban_mono_until: Mutex<HashMap<String, u64>>,
    pub(crate) adblock_pause_mono_until: AtomicU64,
    pub(crate) honk_pending_legacy_cleaned: AtomicBool,
    /// Pure-RAM honkpoll state: seen/ct/wan baselines + live rates/ring.
    pub(crate) traffic_ram: Mutex<TrafficRamState>,
    /// Active proxy engine name whose initial connection baseline has been primed.
    /// Prevents empty `prev_seen` after idle periods from re-triggering cold-start byte drops.
    pub(crate) honk_primed_engine: Mutex<Option<String>>,
    /// Long-term SQLite WAL history engine (None in --read-only when no DB exists).
    pub(crate) history_db: Arc<Mutex<Option<crate::history_db::HistoryDb>>>,
    /// Monotonic epoch seconds of the last history.db batched checkpoint.
    pub(crate) last_history_db_flush_ts: AtomicU64,
    /// Active history.db path (default `<state_dir>/history.db` or policy override).
    pub(crate) history_db_path: std::sync::RwLock<PathBuf>,
    /// True once `history.db` imported legacy JSON (`meta.json_imported_v1=1`): JSON history dual-writes stop.
    pub(crate) sqlite_only_history: AtomicBool,
    /// Cached total RAM MB sampled once at startup (never re-read on hot paths).
    pub(crate) mem_total_mb: AtomicU64,
    /// Cached adaptive StorageTier code (0=tiny, 1=balanced, 2=archive).
    pub(crate) storage_tier_code: AtomicU8,
    /// Cached supports-on-demand-1s flag derived from tier + read_only.
    pub(crate) supports_1s_cached: AtomicBool,
    /// Monotonic seconds of the last storage-tier refresh.
    pub(crate) last_tier_refresh_ts: AtomicU64,
    /// Async serializer preventing overlapping `rpc_honkpoll` executions from racing on RAM baselines.
    pub(crate) honkpoll_lock: tokio::sync::Mutex<()>,
    /// Monotonic milliseconds of the last active 1s live-sampling demand.
    pub(crate) last_1s_demand_ms: AtomicU64,
    /// Monotonic anchor for sub-second sample dt and demand TTL math.
    pub(crate) started_at: Instant,
    /// High-churn SQLite logs.db + BlobStore bridge (tier-aware).
    pub(crate) logs_bridge: Arc<crate::logs_bridge::LogsBridge>,
    /// Opaque device identity, shared-MAC detector, and reversible merge resolver.
    pub(crate) device_resolver: Mutex<zora_device_id::DeviceResolver>,
    /// Linux ctnetlink primary flow counter collector with graceful procfs fallback.
    pub(crate) ctnetlink: Mutex<crate::ctnetlink_bridge::CtNetlinkBridge>,
    /// Fixed module broker hosting built-in L1 modules (AutoDirect) and supervised L2 UDS modules.
    pub(crate) module_broker: Arc<crate::module_broker::ModuleBroker>,
    /// Cached (15s TTL) WireGuard / Tailscale / ZeroTier tunnel ingress snapshot.
    pub(crate) tunnel_ingress_cache:
        Mutex<Option<(Instant, crate::tunnel_ingress::TunnelIngressSnapshot)>>,
    /// Cached (30s TTL) wireless station band snapshot queried from any active AP module.
    pub(crate) ap_band_cache: Mutex<Option<(Instant, crate::scheduler::ApBandSnapshot)>>,
    /// Bounded in-RAM retry queue for transient WAN-flap notification send failures.
    pub(crate) notify_retry_queue: Arc<Mutex<crate::rpc_write_notify::NotifyRetryQueue>>,
    /// Previous up/down baseline per core dependency for transition-only `dep_down`/`dep_up` alerts.
    pub(crate) dep_health_cache: Mutex<HashMap<String, bool>>,
    /// Deduplication set for `new_device` notifications across presence and auto-enroll paths.
    pub(crate) new_device_notified: Mutex<HashSet<String>>,
    /// Last monotonic second when the `wg-home` watchdog attempted a service start.
    pub(crate) wg_watchdog_last_restart_mono: AtomicU64,
    /// True after an explicit `wgservice stop` / `disable` so the watchdog respects manual stops.
    pub(crate) wg_manually_stopped: AtomicBool,
    /// Baseline Linux `/proc/vmstat` `oom_kill` count for delta-based OOM alerts (None until sampled).
    pub(crate) oom_kill_baseline: Mutex<Option<u64>>,
    /// Baseline QoS realtime (1:11) drop count for delta-based `qos_alert` checks.
    pub(crate) qos_rt_drops_baseline: Mutex<Option<u64>>,
    /// True when `inet zora_limit` holds active `zora-lim:up:*` nft policer rules (i.e. tc uplink
    /// IFB is not handling uplink). Gates 2s `nft list table inet zora_limit` counter reads so
    /// routers without nft uplink policing incur zero subprocess cost.
    pub(crate) has_active_nft_up_limits: AtomicBool,
    /// Previous per-IP `zora-lim:up:<ip>` cumulative dropped byte counters for post-drop
    /// direct-upload accounting adjustment in `honk_poll`.
    pub(crate) nft_up_drop_prev: Mutex<Option<HashMap<String, u64>>>,
    /// Optional explicit path for `api_tokens.json` (defaults to `<state_dir>/api_tokens.json`).
    pub(crate) token_file: Option<PathBuf>,
}

impl ZoraDispatcher {
    pub fn new(cfg: ZoraConfig, geoip: Arc<GeoIpManager>, ebpf: Arc<EbpfRuntime>) -> Self {
        let cache = JsonFileCache::new();
        let summaries = SummaryCache::new();
        let honk = HonkClient::new(cfg.state_dir.clone(), cfg.tmp_dir.clone(), cache.clone());
        let wal = if cfg.read_only {
            None
        } else {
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
            Some(wal)
        };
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
        let history_path = crate::state::resolve_history_db_path(&cfg.state_dir, &sp);
        let startup_tier = crate::state::classify_storage_tier(
            mem_mb,
            crate::state::free_mb_for_path(&history_path),
        );
        if !cfg.read_only {
            match crate::history_db::HistoryDb::open_writable_for_tier(&history_path, startup_tier) {
                Ok(mut db) => {
                    if let Err(e) = db.import_json_if_needed(&cfg.state_dir, &cfg.tmp_dir, now_sec)
                    {
                        warn!(error = %e, "history.db JSON import failed");
                    }
                    if let Err(e) = db.apply_retention(now_sec, &sp) {
                        warn!(error = %e, "history.db startup retention failed");
                    }
                    history_db = Some(db);
                }
                Err(e) => warn!(error = %e, "history.db open failed"),
            }
        } else if history_path.is_file() {
            history_db = crate::history_db::HistoryDb::open_read_only_existing(&history_path);
        }
        let sqlite_only = history_db
            .as_ref()
            .map(|db| db.sqlite_only_enabled())
            .unwrap_or(false);
        let startup_supports_1s =
            !cfg.read_only && startup_tier != crate::state::StorageTier::Tiny;
        let startup_tier_code = Self::encode_storage_tier(startup_tier);
        let history_dir = history_path
            .parent()
            .unwrap_or(&cfg.state_dir)
            .to_path_buf();
        let logs_bridge = Arc::new(crate::logs_bridge::LogsBridge::open(
            startup_tier,
            &history_dir,
            &cfg.tmp_dir,
            cfg.read_only,
        ));
        let mut device_resolver = zora_device_id::DeviceResolver::new();
        if let Some(ref db) = history_db {
            let aliases = db.load_device_aliases();
            crate::device_id_bridge::hydrate_aliases(&mut device_resolver, &aliases);
        }
        let ctnetlink = crate::ctnetlink_bridge::CtNetlinkBridge::new(
            cfg.run_nft_selfcheck && cfg.conntrack_path == Path::new("/proc/net/nf_conntrack"),
        );
        let module_broker = Arc::new(crate::module_broker::ModuleBroker::new(
            cfg.state_dir.clone(),
            cfg.tmp_dir.clone(),
            cfg.read_only,
        ));
        let disp = Self {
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
            dns_fallback_active: Arc::new(AtomicBool::new(false)),
            autodirect_inflight: Arc::new(AtomicBool::new(false)),
            geoip_dl_inflight: Arc::new(AtomicBool::new(false)),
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
            last_presence_sample_mono: AtomicU64::new(0),
            last_presence_ckpt_mono: AtomicU64::new(0),
            last_wan_pulse_mono: AtomicU64::new(0),
            last_wan_pulse_ckpt_mono: AtomicU64::new(0),
            last_wan_pulse_mins_ckpt_mono: AtomicU64::new(0),
            last_login_log_ckpt_mono: AtomicU64::new(0),
            last_tick_ok_mono: AtomicU64::new(0),
            ckpt_flush_mono: Mutex::new(HashMap::new()),
            alert_cooldown_mono: Mutex::new(HashMap::new()),
            presence_seen_mono: Mutex::new(HashMap::new()),
            bruteforce_hits_mono: Mutex::new(VecDeque::new()),
            feed_err_backoff_mono: Mutex::new(HashMap::new()),
            temp_ban_mono_until: Mutex::new(HashMap::new()),
            adblock_pause_mono_until: AtomicU64::new(0),
            honk_pending_legacy_cleaned: AtomicBool::new(false),
            traffic_ram: Mutex::new(traffic_ram),
            honk_primed_engine: Mutex::new(None),
            history_db: Arc::new(Mutex::new(history_db)),
            last_history_db_flush_ts: AtomicU64::new(1),
            history_db_path: std::sync::RwLock::new(history_path),
            sqlite_only_history: AtomicBool::new(sqlite_only),
            mem_total_mb: AtomicU64::new(mem_mb),
            storage_tier_code: AtomicU8::new(startup_tier_code),
            supports_1s_cached: AtomicBool::new(startup_supports_1s),
            last_tier_refresh_ts: AtomicU64::new(1),
            honkpoll_lock: tokio::sync::Mutex::new(()),
            last_1s_demand_ms: AtomicU64::new(0),
            started_at: Instant::now(),
            logs_bridge,
            device_resolver: Mutex::new(device_resolver),
            ctnetlink: Mutex::new(ctnetlink),
            module_broker,
            tunnel_ingress_cache: Mutex::new(None),
            ap_band_cache: Mutex::new(None),
            notify_retry_queue: Arc::new(Mutex::new(VecDeque::new())),
            dep_health_cache: Mutex::new(HashMap::new()),
            new_device_notified: Mutex::new(HashSet::new()),
            wg_watchdog_last_restart_mono: AtomicU64::new(0),
            wg_manually_stopped: AtomicBool::new(false),
            oom_kill_baseline: Mutex::new(None),
            qos_rt_drops_baseline: Mutex::new(None),
            has_active_nft_up_limits: AtomicBool::new(false),
            nft_up_drop_prev: Mutex::new(None),
            token_file: None,
        };
        if sqlite_only && !disp.cfg.read_only {
            disp.restore_sqlite_only_hot_state(now_sec);
        }
        disp
    }

    /// Override the `api_tokens.json` path used by `tokenlist`/`tokencreate`/`tokenrevoke`
    /// so CLI `--token-file` stays synchronized with `zora-api`.
    pub fn with_token_file(mut self, path: PathBuf) -> Self {
        self.token_file = Some(path);
        self
    }

    pub(crate) fn token_file_path(&self) -> PathBuf {
        self.token_file
            .clone()
            .unwrap_or_else(|| self.state_path("api_tokens.json"))
    }

    pub(crate) fn sqlite_only_history(&self) -> bool {
        self.sqlite_only_history.load(Ordering::Acquire)
    }

    /// Remove verified-obsolete pre-SQLite legacy cache files from `state_dir` once both
    /// `history.db` (`sqlite_only`) and `logs.db` are active and `--read-only` is off.
    pub fn cleanup_obsolete_legacy_cache(&self) -> (usize, u64) {
        if self.cfg.read_only || !self.sqlite_only_history() || !self.logs_bridge.is_active() {
            return (0, 0);
        }
        let mut removed = 0usize;
        let mut freed_bytes = 0u64;
        for name in OBSOLETE_LEGACY_CACHE_FILES {
            let p = self.cfg.state_dir.join(name);
            let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            match fs::remove_file(&p) {
                Ok(()) => {
                    self.invalidate_path(&p);
                    removed += 1;
                    freed_bytes = freed_bytes.saturating_add(sz);
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    warn!(
                        path = %p.display(),
                        error = %e,
                        "failed to remove obsolete legacy cache file"
                    );
                }
            }
        }
        if removed > 0 {
            info!(
                removed,
                freed_bytes,
                state_dir = %self.cfg.state_dir.display(),
                "removed obsolete pre-SQLite legacy cache files on startup"
            );
        }
        (removed, freed_bytes)
    }

    /// Active history.db path currently opened by this dispatcher.
    pub(crate) fn active_history_db_path(&self) -> PathBuf {
        self.history_db_path
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Effective configured history.db path (policy override validated, else state default).
    pub(crate) fn configured_history_db_path(&self) -> PathBuf {
        let pol = crate::state::read_storage_policy(&self.cfg.state_dir);
        crate::state::resolve_history_db_path(&self.cfg.state_dir, &pol)
    }

    fn decode_storage_tier(code: u8) -> crate::state::StorageTier {
        match code {
            0 => crate::state::StorageTier::Tiny,
            2 => crate::state::StorageTier::Archive,
            _ => crate::state::StorageTier::Balanced,
        }
    }

    fn encode_storage_tier(tier: crate::state::StorageTier) -> u8 {
        match tier {
            crate::state::StorageTier::Tiny => 0,
            crate::state::StorageTier::Balanced => 1,
            crate::state::StorageTier::Archive => 2,
        }
    }

    /// Store a refreshed adaptive tier and derived 1s-sampling capability.
    pub(crate) fn set_storage_tier_cached(&self, tier: crate::state::StorageTier) {
        self.storage_tier_code
            .store(Self::encode_storage_tier(tier), Ordering::Release);
        self.supports_1s_cached.store(
            !self.cfg.read_only && tier != crate::state::StorageTier::Tiny,
            Ordering::Release,
        );
        self.last_tier_refresh_ts
            .store(self.mono_secs(), Ordering::Release);
    }

    /// Refresh tier cache at most once per 60s monotonic (or immediately when `force` is true).
    pub(crate) fn refresh_storage_tier_cache(&self, force: bool, path_override: Option<&Path>) {
        let mono_now = self.mono_secs();
        let last = self.last_tier_refresh_ts.load(Ordering::Acquire);
        if !force && last > 0 && mono_now.saturating_sub(last) < 60 {
            return;
        }
        let path = path_override
            .map(Path::to_path_buf)
            .unwrap_or_else(|| self.configured_history_db_path());
        let mem_mb = self.mem_total_mb.load(Ordering::Acquire);
        let free_mb = crate::state::free_mb_for_path(&path);
        let tier = crate::state::classify_storage_tier(mem_mb, free_mb);
        self.set_storage_tier_cached(tier);
    }

    /// Adaptive storage tier from cached RAM + free space on the history.db mount.
    pub(crate) fn storage_tier(&self) -> &'static str {
        Self::decode_storage_tier(self.storage_tier_code.load(Ordering::Acquire)).as_str()
    }

    /// 1s live sampling requires writable non-readonly dispatcher and is disabled on tiny tier
    /// to avoid the 2x snapshot ring expansion. Reads the cached tier flag (zero disk/procfs).
    pub(crate) fn supports_1s_sampling(&self) -> bool {
        self.supports_1s_cached.load(Ordering::Acquire)
    }

    /// Shared snapshot-ring limits: only `max_frames` doubles for 1s sampling;
    /// `retain_secs` is always the full 2-second frame window (`cap_2s * 2s`).
    pub(crate) fn snapshot_ring_limits(&self, cap_2s: usize) -> (usize, u64) {
        let max_frames = if self.supports_1s_sampling() {
            cap_2s.saturating_mul(2)
        } else {
            cap_2s
        };
        (max_frames, cap_2s.saturating_mul(2) as u64)
    }

    #[cfg(test)]
    pub(crate) fn set_storage_tier_for_test(&self, tier: crate::state::StorageTier) {
        self.set_storage_tier_cached(tier);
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

    /// Returns `true` while the non-eBPF pure-Rust `AF_PACKET` passive DNS fallback is active.
    pub fn dns_fallback_active(&self) -> bool {
        self.dns_fallback_active.load(Ordering::Acquire)
    }

    /// Monotonic milliseconds since this dispatcher was constructed, strictly `>= 1`
    /// so `0` remains a clean "never set" sentinel immune to wall-clock NTP jumps.
    pub(crate) fn mono_ms(&self) -> u64 {
        self.started_at
            .elapsed()
            .as_millis()
            .min((u64::MAX - 1) as u128) as u64
            + 1
    }

    /// Monotonic seconds since this dispatcher was constructed, strictly `>= 1`.
    pub(crate) fn mono_secs(&self) -> u64 {
        self.started_at.elapsed().as_secs().saturating_add(1)
    }

    /// Atomically claim a one-time `new_device` notification slot for `mac` so presence
    /// sampling and auto-enrollment never send duplicate alerts for the same device.
    pub(crate) fn claim_new_device_notify(&self, mac: &str) -> bool {
        let key = mac.trim().to_ascii_lowercase();
        if key.is_empty() {
            return false;
        }
        let mut set = self
            .new_device_notified
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if set.contains(&key) {
            return false;
        }
        if set.len() >= 2048 {
            set.clear();
        }
        set.insert(key)
    }

    /// Monotonic freshness check for the in-RAM live traffic sample.
    /// Once an in-process sample has run (`last_sample_ms.is_some()`), freshness is
    /// evaluated strictly on monotonic time (immune to +56y / backward NTP jumps).
    pub(crate) fn is_live_traffic_fresh_at(
        &self,
        wall_now: u64,
        mono_ms: u64,
        max_age_sec: u64,
    ) -> bool {
        let ram = self.traffic_ram.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(last_ms) = ram.last_sample_ms {
            mono_ms >= last_ms && mono_ms - last_ms <= max_age_sec.saturating_mul(1000)
        } else {
            ram.live.ts > 0 && wall_now.abs_diff(ram.live.ts) <= max_age_sec
        }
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
        *self
            .honk_primed_engine
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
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
        self.flush_history_db_with_mono(now, now, force);
    }

    #[cfg(test)]
    pub(crate) fn flush_history_db_with_mono(&self, wall_now: u64, mono_now: u64, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let last = self.last_history_db_flush_ts.load(Ordering::Acquire);
        if !force && last > 0 && mono_now.saturating_sub(last) < 900 {
            return;
        }
        let policy = crate::state::read_storage_policy(&self.cfg.state_dir);
        let sqlite_only = self.sqlite_only_history();
        let payload = if sqlite_only {
            Some(self.build_sqlite_only_flush_payload())
        } else {
            None
        };
        let mut guard = self
            .history_db
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(db) = guard.as_mut() {
            let res = if let Some(payload) = payload {
                db.flush_checkpoint_payload(payload, wall_now, &policy, force)
            } else {
                db.flush_checkpoint(&self.cfg.state_dir, &self.cfg.tmp_dir, wall_now, &policy, force)
            };
            match res {
                Ok(()) => {
                    self.last_history_db_flush_ts
                        .store(mono_now.max(1), Ordering::Release);
                }
                Err(e) => warn!(error = %e, "history.db checkpoint failed"),
            }
        }
    }

    /// Offload batched SQLite checkpoint (and shutdown TRUNCATE + incremental_vacuum)
    /// to Tokio's blocking pool so the 2-thread async worker pool never stalls.
    pub(crate) async fn flush_history_db_async(&self, wall_now: u64, mono_now: u64, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let last = self.last_history_db_flush_ts.load(Ordering::Acquire);
        if !force && last > 0 && mono_now.saturating_sub(last) < 900 {
            return;
        }
        let db_arc = Arc::clone(&self.history_db);
        let state_dir = self.cfg.state_dir.clone();
        let tmp_dir = self.cfg.tmp_dir.clone();
        let sqlite_only = self.sqlite_only_history();
        let payload = if sqlite_only {
            Some(self.build_sqlite_only_flush_payload())
        } else {
            None
        };
        let res = tokio::task::spawn_blocking(move || {
            let policy = crate::state::read_storage_policy(&state_dir);
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                let r = if let Some(payload) = payload {
                    db.flush_checkpoint_payload(payload, wall_now, &policy, force)
                } else {
                    db.flush_checkpoint(&state_dir, &tmp_dir, wall_now, &policy, force)
                };
                r.map(|()| true)
            } else {
                Ok(false)
            }
        })
        .await;
        match res {
            Ok(Ok(true)) => {
                self.last_history_db_flush_ts
                    .store(mono_now.max(1), Ordering::Release);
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

    pub(crate) async fn history_delete_app(&self, name: &str) {
        if self.cfg.read_only || name.is_empty() {
            return;
        }
        let db_arc = Arc::clone(&self.history_db);
        let name = name.to_string();
        let log_name = name.clone();
        let res = tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                db.delete_app(&name)
            } else {
                Ok(())
            }
        })
        .await;
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => warn!(error = %e, app = %log_name, "history.db delete_app failed"),
            Err(e) => {
                warn!(error = %e, app = %log_name, "history.db delete_app blocking task failed")
            }
        }
    }

    pub(crate) async fn history_rename_app(&self, old: &str, new: &str) {
        if self.cfg.read_only || old.is_empty() || new.is_empty() || old == new {
            return;
        }
        let db_arc = Arc::clone(&self.history_db);
        let old = old.to_string();
        let new = new.to_string();
        let log_old = old.clone();
        let log_new = new.clone();
        let res = tokio::task::spawn_blocking(move || {
            let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(db) = guard.as_mut() {
                db.rename_app(&old, &new)
            } else {
                Ok(())
            }
        })
        .await;
        match res {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                warn!(error = %e, old = %log_old, new = %log_new, "history.db rename_app failed")
            }
            Err(e) => {
                warn!(error = %e, old = %log_old, new = %log_new, "history.db rename_app blocking task failed")
            }
        }
    }

    /// Atomically migrate the live SQLite history DB to `target` and write the new
    /// `storage_policy.json` value while holding `self.history_db` for the entire
    /// vacuum -> target/sidecar swap -> open_writable -> Option swap sequence.
    /// On failure the old DB remains active and the policy file keeps its old value.
    pub(crate) async fn migrate_history_db_async(
        &self,
        target: &Path,
        policy_path: &Path,
        new_policy_val: &Value,
        old_policy_val: &Value,
    ) -> Result<bool, String> {
        fn restore_target(
            target: &Path,
            installed_new: bool,
            backup_main: &Option<PathBuf>,
            backup_wal: &Option<PathBuf>,
            backup_shm: &Option<PathBuf>,
            target_preexisted: bool,
            old_present: bool,
        ) {
            let target_wal = PathBuf::from(format!("{}-wal", target.display()));
            let target_shm = PathBuf::from(format!("{}-shm", target.display()));
            if installed_new {
                let _ = fs::remove_file(target);
                let _ = fs::remove_file(&target_wal);
                let _ = fs::remove_file(&target_shm);
            }
            if let Some(b) = backup_main {
                let _ = fs::rename(b, target);
            }
            if let Some(b) = backup_wal {
                let _ = fs::rename(b, &target_wal);
            }
            if let Some(b) = backup_shm {
                let _ = fs::rename(b, &target_shm);
            }
            if !old_present && !target_preexisted && !installed_new {
                let _ = fs::remove_file(target);
                let _ = fs::remove_file(&target_wal);
                let _ = fs::remove_file(&target_shm);
            }
        }

        let db_arc = Arc::clone(&self.history_db);
        let target_owned = target.to_path_buf();
        let target_for_swap = target_owned.clone();
        let policy_path = policy_path.to_path_buf();
        let new_policy_val = new_policy_val.clone();
        let old_policy_val = old_policy_val.clone();
        let res = tokio::task::spawn_blocking(
            move || -> Result<bool, String> {
                let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
                let old_present = guard.is_some();
                let target_preexisted = target_owned.exists();
                let ts = now_unix_secs();
                let mut backup_main: Option<PathBuf> = None;
                let mut backup_wal: Option<PathBuf> = None;
                let mut backup_shm: Option<PathBuf> = None;
                let mut installed_new = false;

                if old_present {
                    let mut temp =
                        PathBuf::from(format!("{}.migrate.tmp.{}", target_owned.display(), ts));
                    let mut n = 1u64;
                    while temp.exists()
                        || PathBuf::from(format!("{}-wal", temp.display())).exists()
                        || PathBuf::from(format!("{}-shm", temp.display())).exists()
                    {
                        temp = PathBuf::from(format!(
                            "{}.migrate.tmp.{}.{}",
                            target_owned.display(),
                            ts,
                            n
                        ));
                        n += 1;
                    }
                    let db = guard.as_mut().expect("old_present checked");
                    if let Err(e) = db.vacuum_into(&temp) {
                        let _ = fs::remove_file(&temp);
                        return Err(e);
                    }

                    if target_owned.exists() {
                        let mut backup = PathBuf::from(format!(
                            "{}.bak.{}",
                            target_owned.display(),
                            ts
                        ));
                        let mut n = 1u64;
                        while backup.exists()
                            || PathBuf::from(format!("{}-wal", backup.display())).exists()
                            || PathBuf::from(format!("{}-shm", backup.display())).exists()
                        {
                            backup = PathBuf::from(format!(
                                "{}.bak.{}.{}",
                                target_owned.display(),
                                ts,
                                n
                            ));
                            n += 1;
                        }
                        if let Err(e) = fs::rename(&target_owned, &backup) {
                            let _ = fs::remove_file(&temp);
                            return Err(format!(
                                "cannot back up existing target history.db: {e}"
                            ));
                        }
                        backup_main = Some(backup.clone());
                        for suffix in ["-wal", "-shm"] {
                            let src = PathBuf::from(format!(
                                "{}{}",
                                target_owned.display(),
                                suffix
                            ));
                            if !src.exists() {
                                continue;
                            }
                            let dst = PathBuf::from(format!(
                                "{}{}",
                                backup.display(),
                                suffix
                            ));
                            if let Err(e) = fs::rename(&src, &dst) {
                                restore_target(
                                    &target_owned,
                                    installed_new,
                                    &backup_main,
                                    &backup_wal,
                                    &backup_shm,
                                    target_preexisted,
                                    old_present,
                                );
                                let _ = fs::remove_file(&temp);
                                return Err(format!(
                                    "cannot move stale target{} sidecar aside: {e}",
                                    suffix
                                ));
                            }
                            if suffix == "-wal" {
                                backup_wal = Some(dst);
                            } else {
                                backup_shm = Some(dst);
                            }
                        }
                    } else {
                        for suffix in ["-wal", "-shm"] {
                            let src = PathBuf::from(format!(
                                "{}{}",
                                target_owned.display(),
                                suffix
                            ));
                            if !src.exists() {
                                continue;
                            }
                            if let Err(e) = fs::remove_file(&src) {
                                restore_target(
                                    &target_owned,
                                    installed_new,
                                    &backup_main,
                                    &backup_wal,
                                    &backup_shm,
                                    target_preexisted,
                                    old_present,
                                );
                                let _ = fs::remove_file(&temp);
                                return Err(format!(
                                    "cannot remove stale target{} sidecar: {e}",
                                    suffix
                                ));
                            }
                        }
                    }

                    if let Err(e) = fs::rename(&temp, &target_owned) {
                        restore_target(
                            &target_owned,
                            installed_new,
                            &backup_main,
                            &backup_wal,
                            &backup_shm,
                            target_preexisted,
                            old_present,
                        );
                        let _ = fs::remove_file(&temp);
                        return Err(format!(
                            "cannot move migrated history.db into place: {e}"
                        ));
                    }
                    installed_new = true;
                }

                let target_tier = crate::state::classify_storage_tier(
                    read_meminfo().total_mb,
                    crate::state::free_mb_for_path(&target_owned),
                );
                let new_db = match crate::history_db::HistoryDb::open_writable_for_tier(
                    &target_owned,
                    target_tier,
                ) {
                    Ok(db) => db,
                    Err(e) => {
                        restore_target(
                            &target_owned,
                            installed_new,
                            &backup_main,
                            &backup_wal,
                            &backup_shm,
                            target_preexisted,
                            old_present,
                        );
                        return Err(format!("cannot open migrated history.db: {e}"));
                    }
                };
                let sqlite_only = new_db.sqlite_only_enabled();

                if let Err(e) = write_json_atomic(&policy_path, &new_policy_val, 0o644) {
                    drop(new_db);
                    restore_target(
                        &target_owned,
                        installed_new,
                        &backup_main,
                        &backup_wal,
                        &backup_shm,
                        target_preexisted,
                        old_present,
                    );
                    let _ = write_json_atomic(&policy_path, &old_policy_val, 0o644);
                    return Err(format!("save failed: {e}"));
                }

                let old_db = guard.replace(new_db);
                drop(old_db);
                Ok(sqlite_only)
            },
        )
        .await
        .map_err(|e| format!("history.db migration blocking task failed: {e}"))?;
        let sqlite_only = res?;
        {
            let mut w = self
                .history_db_path
                .write()
                .unwrap_or_else(|e| e.into_inner());
            *w = target_for_swap;
        }
        self.sqlite_only_history
            .store(sqlite_only, Ordering::Release);
        self.last_history_db_flush_ts
            .store(self.mono_secs(), Ordering::Release);
        Ok(sqlite_only)
    }

    /// Load the hot JSON ledger and seamlessly merge SQLite historical days/ranges without
    /// double-counting overlapping day/hour/row keys (JSON/hot wins for each exact key).
    pub(crate) fn load_ledger_merged_range(
        &self,
        today: &str,
        start_day: Option<&str>,
        end_day: Option<&str>,
    ) -> crate::app_ledger::AppLedgerDoc {
        let mut ledger = if self.sqlite_only_history() {
            // SQLite-only: legacy JSON history files may be stale backups; never read them.
            let mut l = crate::scheduler::appstats_memory_ledger(
                &self.cfg.state_dir,
                &self.cfg.tmp_dir,
            )
            .unwrap_or_else(|| {
                let mut d = crate::app_ledger::AppLedgerDoc::new_v2(today);
                d.day = today.to_string();
                d
            });
            if l.day.is_empty() {
                l.day = today.to_string();
            }
            l
        } else {
            let (mut l, _) = crate::app_ledger::load_ledger(
                &self.tmp_path("zora-appstats.json"),
                &self.state_path("appstats.json"),
                &self.tmp_path("zora-devapps.json"),
                &self.state_path("devapps.json"),
                today,
            );
            if let Some(mem) =
                crate::scheduler::appstats_memory_ledger(&self.cfg.state_dir, &self.cfg.tmp_dir)
            {
                crate::history_db::merge_hot_ledger(&mut l, mem);
            }
            l
        };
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

    /// Load the proxy ledger from hot RAM (SQLite-only) or legacy appstats JSON.
    pub(crate) fn load_proxy_ledger_doc(&self) -> crate::app_ledger::AppLedgerDoc {
        if self.sqlite_only_history() {
            let mut doc = crate::scheduler::appstats_memory_ledger(
                &self.cfg.state_dir,
                &self.cfg.tmp_dir,
            )
            .unwrap_or_default();
            if doc.proxy.is_empty()
                && doc.node.is_empty()
                && doc.ph.is_empty()
                && doc.pdays.is_empty()
            {
                if let Ok(guard) = self.history_db.lock() {
                    if let Some(db) = guard.as_ref() {
                        db.load_proxy_ledger_into(&mut doc);
                    }
                }
            }
            doc
        } else {
            let (doc, _) = crate::app_ledger::load_ledger(
                &self.tmp_path("zora-appstats.json"),
                &self.state_path("appstats.json"),
                &self.tmp_path("zora-devapps.json"),
                &self.state_path("devapps.json"),
                &format_local_day(now_unix_secs() as i64),
            );
            doc
        }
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
        let Some(ref wal) = self.wal else {
            return 0;
        };
        let stats = self.ebpf.stats();
        let (ips, dns) = self.collect_wal_samples_from(&stats);
        match wal.flush_if_dirty(&ips, &dns, reason) {
            Ok(n) => n,
            Err(err) => {
                warn!(reason, error = %err, "WAL flush failed");
                0
            }
        }
    }

    pub(crate) fn wal_status_snapshot(&self) -> WalStatus {
        match self.wal.as_ref() {
            Some(wal) => wal.status(),
            None => WalStatus {
                enabled: false,
                dir: self.cfg.wal_dir.display().to_string(),
                wal_bytes: 0,
                pending_deltas: 0,
                last_flush_ts: 0,
                total_flushes: 0,
                total_compactions: 0,
                recovered_records: 0,
                truncated_tail_bytes: 0,
                last_error: None,
            },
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
        let _ = self.enforce_memory_watermark_for_rss(rss_kb, self.mono_secs());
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
        let Some(ref wal) = self.wal else {
            return self.wal_status_snapshot();
        };
        let (ips, dns) = self.collect_wal_samples_from(stats);
        let _ = wal.compute_pending_deltas(&ips, &dns);
        wal.status()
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

    pub(crate) fn rpc_doctor(&self) -> Value {
        let ct_src = self
            .ctnetlink
            .lock()
            .map(|c| c.active_source())
            .unwrap_or("procfs");
        crate::ops::run_doctor(
            &self.cfg.state_dir,
            &self.cfg.tmp_dir,
            Some(ct_src),
            Some(self.ebpf.is_active()),
            Some(self.module_broker.doctor_summary()),
        )
    }

    pub fn shutdown_modules(&self) {
        self.module_broker.shutdown();
    }

    pub(crate) fn rpc_module_list(&self) -> Value {
        self.module_broker.list()
    }

    pub(crate) async fn rpc_module_status(&self, params: &Value) -> Result<Value, String> {
        let id = extract_module_id(params);
        self.module_broker
            .status(id)
            .await
            .map_err(|e| format!("[HTTP {}] {}", e.status, e.message))
    }

    pub(crate) async fn rpc_module_read(&self, params: &Value) -> Result<Value, String> {
        let id = extract_module_id(params);
        let action = params.get("action").and_then(Value::as_str).unwrap_or("").trim();
        let action_params = extract_module_params(params)?;
        self.module_broker
            .read(id, action, &action_params)
            .await
            .map_err(|e| format!("[HTTP {}] {}", e.status, e.message))
    }

    pub(crate) async fn rpc_module_write(&self, params: &Value) -> Result<Value, String> {
        let id = extract_module_id(params);
        let action = params.get("action").and_then(Value::as_str).unwrap_or("").trim();
        let action_params = extract_module_params(params)?;
        let allow_read_for_admin = params
            .get("_allow_read_for_admin")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.module_broker
            .write(id, action, &action_params, allow_read_for_admin)
            .await
            .map_err(|e| format!("[HTTP {}] {}", e.status, e.message))
    }

    pub(crate) async fn rpc_module_manage(&self, params: &Value) -> Result<Value, String> {
        self.module_broker
            .manage(params)
            .await
            .map_err(|e| format!("[HTTP {}] {}", e.status, e.message))
    }

    /// Declaratively reconcile all runtime state and kernel/dnsmasq/module artifacts after
    /// restoring a JSON config bundle or `.tar.gz` / `.db` backup.
    /// - No-op in `--read-only` mode.
    /// - Never invokes `fw4 reload` or `dnsmasq restart`.
    /// - Gates host `nft` / `SIGHUP` / `procd` calls behind `self.cfg.run_nft_selfcheck`.
    pub(crate) async fn reconcile_after_restore(&self) -> Value {
        if self.cfg.read_only {
            return json!({ "skipped": "read_only" });
        }

        self.cache.clear();
        self.summaries.clear();
        self.snapshots.clear();

        let mut report = serde_json::Map::new();

        // 1. Refresh storage_policy in RAM (ring caps, bucket_sec, storage tier cache).
        let pol = crate::state::read_storage_policy_for_mem(
            &self.cfg.state_dir,
            self.mem_total_mb.load(Ordering::Acquire),
        );
        self.apply_storage_policy_in_ram(&pol);
        report.insert("storage_policy".to_string(), json!("ok"));

        // 2. Sync monotonic adblock pause deadline from restored domains.json.
        let domains_obj = crate::write_util::read_json_object_fresh(&self.state_path("domains.json"));
        let paused_until = domains_obj
            .get("paused_until")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let now = now_unix_secs();
        if paused_until > now {
            let rem = paused_until.saturating_sub(now);
            self.adblock_pause_mono_until
                .store(self.mono_secs().saturating_add(rem), Ordering::Release);
        } else {
            self.adblock_pause_mono_until.store(0, Ordering::Release);
        }
        report.insert("adblock_pause".to_string(), json!("ok"));

        // 3. Reconcile standalone nftables tables + honk bypass + dnsmasq domainblock (0644 + SIGHUP).
        let block_status = match self.reconcile_zora_block().await {
            Ok(_) => "ok".to_string(),
            Err(e) => format!("warn: {e}"),
        };
        report.insert("zora_block".to_string(), Value::String(block_status));

        let limit_status = match self.reconcile_zora_limit().await {
            Ok(_) => "ok".to_string(),
            Err(e) => format!("warn: {e}"),
        };
        report.insert("zora_limit".to_string(), Value::String(limit_status));

        let tag_status = match self.reconcile_zora_tag().await {
            Ok(_) => "ok".to_string(),
            Err(e) => format!("warn: {e}"),
        };
        report.insert("zora_tag".to_string(), Value::String(tag_status));

        let dns_status = match self.reconcile_dnsmasq_domains().await {
            Ok(_) => "ok".to_string(),
            Err(e) => format!("warn: {e}"),
        };
        report.insert("dnsmasq_domains".to_string(), Value::String(dns_status));

        // 4. Reload L2 manifests and restart enabled L2 procd modules on live router hosts.
        let _ = self.module_broker.reload_l2_manifests();
        if self.cfg.run_nft_selfcheck {
            self.module_broker.restart_enabled_l2_modules().await;
        }
        report.insert("modules".to_string(), json!("ok"));

        Value::Object(report)
    }

    pub(crate) fn rpc_backuplist(&self) -> Value {
        let backups_dir = self.cfg.state_dir.join("backups");
        let mut items: Vec<(u64, String, u64, &'static str)> = Vec::new();
        if let Ok(rd) = fs::read_dir(&backups_dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !meta.file_type().is_file() {
                    continue;
                }
                let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                if name.starts_with('.') {
                    continue;
                }
                let low = name.to_ascii_lowercase();
                let kind = if low.ends_with(".tar.gz") || low.ends_with(".tgz") {
                    "all"
                } else if low.ends_with(".db") {
                    if low.starts_with("zora-history-") {
                        "history"
                    } else if low.starts_with("zora-logs-") {
                        "logs"
                    } else {
                        "db"
                    }
                } else {
                    continue;
                };
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                items.push((mtime, name.to_string(), meta.len(), kind));
            }
        }
        // Sort newest-first (mtime descending, name descending tie-breaker).
        items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let files: Vec<Value> = items
            .into_iter()
            .map(|(mtime, name, bytes, kind)| {
                json!({
                    "name": name,
                    "bytes": bytes,
                    "mtime": mtime,
                    "kind": kind,
                })
            })
            .collect();
        json!({
            "success": true,
            "ok": true,
            "dir": backups_dir.display().to_string(),
            "files": files,
        })
    }

    pub(crate) fn rpc_backupdelete(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("backupdelete") {
            return json!({ "success": false, "error": e });
        }
        let raw_file = params
            .get("file")
            .or_else(|| params.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if raw_file.is_empty()
            || raw_file.starts_with('.')
            || raw_file.contains('/')
            || raw_file.contains('\\')
            || raw_file.contains("..")
            || raw_file.contains('\0')
        {
            return json!({ "success": false, "error": "invalid backup filename" });
        }
        let backups_dir = self.cfg.state_dir.join("backups");
        let candidate = backups_dir.join(raw_file);
        // Reject symlinks explicitly BEFORE canonicalizing (even symlinks pointing inside backups/).
        match fs::symlink_metadata(&candidate) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return json!({ "success": false, "error": "backupdelete refuses symlinks" });
                }
                if !meta.file_type().is_file() {
                    return json!({ "success": false, "error": "target is not a regular file" });
                }
            }
            Err(_) => {
                return json!({ "success": false, "error": format!("backup file '{raw_file}' not found") });
            }
        }
        // Validate strictly through resolve_confined_backup_source and confine to backups/ ONLY (never uploads/).
        let canon = match crate::ops::resolve_confined_backup_source(
            &self.cfg.state_dir,
            &format!("backups/{raw_file}"),
        ) {
            Ok(p) => p,
            Err(e) => return json!({ "success": false, "error": e }),
        };
        let Ok(canon_backups) = fs::canonicalize(&backups_dir) else {
            return json!({ "success": false, "error": "backups directory does not exist" });
        };
        if !canon.starts_with(&canon_backups) || canon == canon_backups {
            return json!({
                "success": false,
                "error": "backupdelete target escapes backups directory",
            });
        }
        if let Err(e) = fs::remove_file(&canon) {
            return json!({
                "success": false,
                "error": format!("failed to delete backup '{raw_file}': {e}"),
            });
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("backupdelete: file={raw_file}"),
        );
        json!({
            "success": true,
            "ok": true,
            "deleted": raw_file,
        })
    }

    pub(crate) async fn rpc_backupcreate(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("backupcreate") {
            return json!({ "success": false, "error": e });
        }
        let kind_raw = params
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("all")
            .trim()
            .to_ascii_lowercase();
        let kind = if kind_raw.is_empty() {
            "all".to_string()
        } else {
            kind_raw
        };
        if !matches!(kind.as_str(), "all" | "history" | "logs") {
            return json!({
                "success": false,
                "error": format!("invalid backup kind '{kind}': expected all, history, or logs"),
            });
        }
        if matches!(kind.as_str(), "all" | "logs") {
            let _ = self.logs_bridge.flush_pending_async().await;
        }

        let state_dir = self.cfg.state_dir.clone();
        let tmp_dir = self.cfg.tmp_dir.clone();
        let hist_db = Arc::clone(&self.history_db);
        let active_hist_path = self.active_history_db_path();
        let logs_bridge = Arc::clone(&self.logs_bridge);
        let wg_conf_path = self.cfg.wg_conf_path.clone();
        let wg_sb_conf_path = self.cfg.wg_sb_conf_path.clone();
        let kind_for_task = kind.clone();

        let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            use std::os::unix::fs::PermissionsExt;
            let backups_dir = state_dir.join("backups");
            fs::create_dir_all(&backups_dir)
                .map_err(|e| format!("create backups dir failed: {e}"))?;
            let ts = now_unix_secs();
            match kind_for_task.as_str() {
                "all" => {
                    let file = format!("zora-backup-{ts}.tar.gz");
                    let out_path = backups_dir.join(&file);
                    let stage = tmp_dir.join(format!(
                        "zora-backup-rpc-{}-{}",
                        std::process::id(),
                        next_tmp_seq()
                    ));
                    let _ = fs::remove_dir_all(&stage);
                    fs::create_dir_all(&stage)
                        .map_err(|e| format!("create backup staging dir failed: {e}"))?;
                    let res = (|| -> Result<Value, String> {
                        let hist_snap_path = stage.join(crate::history_db::HISTORY_DB_FILE);
                        let hist_snap = {
                            let mut guard = hist_db.lock().unwrap_or_else(|e| e.into_inner());
                            if let Some(db) = guard.as_mut() {
                                db.vacuum_into(&hist_snap_path)?;
                                Some(hist_snap_path)
                            } else if active_hist_path.is_file() {
                                let tier = crate::state::classify_storage_tier(
                                    read_meminfo().total_mb,
                                    crate::state::free_mb_for_path(&active_hist_path),
                                );
                                let mut db = crate::history_db::HistoryDb::open_writable_for_tier(
                                    &active_hist_path,
                                    tier,
                                )?;
                                db.vacuum_into(&hist_snap_path)?;
                                Some(hist_snap_path)
                            } else {
                                None
                            }
                        };
                        let logs_snap_path = stage.join("logs.db");
                        let logs_snap = match logs_bridge.backup_into(&logs_snap_path) {
                            Ok(()) => Some(logs_snap_path),
                            Err(e) if !logs_bridge.path().is_file() => {
                                debug!(error = %e, "logs.db absent; skipping logs snapshot in backup");
                                None
                            }
                            Err(e) => return Err(e),
                        };
                        let blobs_snap_path = stage.join("timeslice-blobs.db");
                        let blobs_snap = match logs_bridge.backup_blobs_into(&blobs_snap_path) {
                            Ok(_) => Some(blobs_snap_path),
                            Err(e) if !logs_bridge.blob_path().is_file() => {
                                debug!(error = %e, "timeslice-blobs.db absent; skipping blob snapshot in backup");
                                None
                            }
                            Err(e) => return Err(e),
                        };
                        let mut wg_files: Vec<(&'static str, PathBuf)> = Vec::new();
                        for (name, p) in [
                            ("wg0.conf", wg_conf_path.clone()),
                            ("config.json", wg_sb_conf_path.clone()),
                        ] {
                            if fs::symlink_metadata(&p)
                                .map(|m| m.file_type().is_file())
                                .unwrap_or(false)
                            {
                                wg_files.push((name, p));
                            }
                        }
                        let extras = crate::ops::BackupExtras {
                            history_snapshot: hist_snap.as_deref(),
                            logs_snapshot: logs_snap.as_deref(),
                            blobs_snapshot: blobs_snap.as_deref(),
                            wg_files,
                        };
                        crate::ops::run_backup_with_snapshots(
                            &state_dir,
                            &tmp_dir,
                            &out_path,
                            &extras,
                        )?;
                        let bytes = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
                        Ok(json!({
                            "success": true,
                            "kind": "all",
                            "path": out_path.display().to_string(),
                            "file": file,
                            "bytes": bytes,
                        }))
                    })();
                    let _ = fs::remove_dir_all(&stage);
                    res
                }
                "history" => {
                    let file = format!("zora-history-{ts}.db");
                    let out_path = backups_dir.join(&file);
                    let tmp_out = backups_dir.join(format!(
                        ".{file}.tmp.{}.{}",
                        std::process::id(),
                        next_tmp_seq()
                    ));
                    let snap_res = {
                        let mut guard = hist_db.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(db) = guard.as_mut() {
                            db.vacuum_into(&tmp_out)
                        } else if active_hist_path.is_file() {
                            let tier = crate::state::classify_storage_tier(
                                read_meminfo().total_mb,
                                crate::state::free_mb_for_path(&active_hist_path),
                            );
                            let mut db = crate::history_db::HistoryDb::open_writable_for_tier(
                                &active_hist_path,
                                tier,
                            )?;
                            db.vacuum_into(&tmp_out)
                        } else {
                            Err("history.db is not active".to_string())
                        }
                    };
                    if let Err(e) = snap_res {
                        let _ = fs::remove_file(&tmp_out);
                        return Err(e);
                    }
                    if let Err(e) = crate::ops::verify_sqlite_integrity(&tmp_out) {
                        let _ = fs::remove_file(&tmp_out);
                        return Err(e);
                    }
                    let _ = fs::set_permissions(&tmp_out, fs::Permissions::from_mode(0o600));
                    if let Err(e) = fs::rename(&tmp_out, &out_path) {
                        let _ = fs::remove_file(&tmp_out);
                        return Err(format!("rename history snapshot failed: {e}"));
                    }
                    let bytes = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
                    Ok(json!({
                        "success": true,
                        "kind": "history",
                        "path": out_path.display().to_string(),
                        "file": file,
                        "bytes": bytes,
                    }))
                }
                "logs" => {
                    let file = format!("zora-logs-{ts}.db");
                    let out_path = backups_dir.join(&file);
                    logs_bridge.backup_into(&out_path)?;
                    if let Err(e) = crate::ops::verify_sqlite_integrity(&out_path) {
                        let _ = fs::remove_file(&out_path);
                        return Err(e);
                    }
                    let _ = fs::set_permissions(&out_path, fs::Permissions::from_mode(0o600));
                    let bytes = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
                    Ok(json!({
                        "success": true,
                        "kind": "logs",
                        "path": out_path.display().to_string(),
                        "file": file,
                        "bytes": bytes,
                    }))
                }
                other => Err(format!("invalid backup kind '{other}'")),
            }
        })
        .await;

        match res {
            Ok(Ok(val)) => {
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "action",
                    &format!(
                        "backupcreate: kind={} file={} bytes={}",
                        kind,
                        val.get("file").and_then(Value::as_str).unwrap_or(""),
                        val.get("bytes").and_then(Value::as_u64).unwrap_or(0)
                    ),
                );
                val
            }
            Ok(Err(e)) => json!({ "success": false, "error": e }),
            Err(e) => json!({ "success": false, "error": format!("backup task failed: {e}") }),
        }
    }

    pub(crate) async fn rpc_backuprestore(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("backuprestore") {
            return json!({ "success": false, "error": e });
        }
        let source = params
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let kind = params
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if source.is_empty() {
            return json!({ "success": false, "error": "source is required" });
        }

        let state_dir = self.cfg.state_dir.clone();
        let tmp_dir = self.cfg.tmp_dir.clone();
        let hist_db = Arc::clone(&self.history_db);
        let active_hist_path = self.active_history_db_path();
        let logs_bridge = Arc::clone(&self.logs_bridge);
        let restore_targets = crate::ops::RestoreTargets {
            wg_conf_path: self.cfg.wg_conf_path.clone(),
            wg_sb_conf_path: self.cfg.wg_sb_conf_path.clone(),
        };

        struct RestoreOutcome {
            response: Value,
            canon_source: PathBuf,
            new_hist_path: Option<PathBuf>,
            sqlite_only: Option<bool>,
            aliases: Option<Vec<crate::history_db::DeviceAliasRow>>,
        }

        let res = tokio::task::spawn_blocking(move || -> Result<RestoreOutcome, String> {
            let canon_source = crate::ops::resolve_confined_backup_source(&state_dir, &source)?;
            let fname = canon_source
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();

            if fname.ends_with(".tar.gz") || fname.ends_with(".tgz") {
                if !kind.is_empty() && kind != "all" {
                    return Err(format!(
                        "tar.gz archive restore requires kind='all' (got '{kind}')"
                    ));
                }
                // Decompress and verify archive manifest, SHA-256 of every file, JSON syntax,
                // Trusted-Proxy Lockout Guard, SQLite integrity, and free space ONCE BEFORE
                // closing any live DB handles.
                let verified = crate::ops::prepare_restore(&state_dir, &tmp_dir, &canon_source)?;
                verified.check_target_space(&state_dir, &tmp_dir, &restore_targets)?;

                let mut hist_guard = hist_db.lock().unwrap_or_else(|e| e.into_inner());
                drop(hist_guard.take());
                logs_bridge.close_handles();

                let restore_res = crate::ops::apply_verified_restore(
                    verified,
                    &state_dir,
                    &tmp_dir,
                    &restore_targets,
                );

                // Always reopen live history_db and logs_bridge handles cleanly after restore attempt.
                let pol = crate::state::read_storage_policy(&state_dir);
                let new_hist_path = crate::state::resolve_history_db_path(&state_dir, &pol);
                let mut sqlite_only = None;
                let mut aliases = None;
                let new_hist_tier = crate::state::classify_storage_tier(
                    read_meminfo().total_mb,
                    crate::state::free_mb_for_path(&new_hist_path),
                );
                match crate::history_db::HistoryDb::open_writable_for_tier(
                    &new_hist_path,
                    new_hist_tier,
                ) {
                    Ok(db) => {
                        sqlite_only = Some(db.sqlite_only_enabled());
                        aliases = Some(db.load_device_aliases());
                        *hist_guard = Some(db);
                    }
                    Err(e) => warn!(error = %e, "reopen history.db after tar.gz restore failed"),
                }
                drop(hist_guard);
                let new_hist_dir = new_hist_path.parent().unwrap_or(&state_dir);
                if let Err(e) = logs_bridge.reopen_at(new_hist_tier, new_hist_dir, &tmp_dir) {
                    warn!(error = %e, "reopen logs.db after tar.gz restore failed");
                }

                let inner = restore_res?;
                let mut response = json!({
                    "success": true,
                    "kind": "all",
                    "source": canon_source.display().to_string(),
                    "restored_files": inner.get("restored_files").and_then(Value::as_u64).unwrap_or(0),
                    "schema_version": inner.get("schema_version").and_then(Value::as_u64).unwrap_or(1),
                });
                if let Some(obj) = response.as_object_mut() {
                    obj.insert("dry_run".to_string(), json!(false));
                }
                return Ok(RestoreOutcome {
                    response,
                    canon_source,
                    new_hist_path: Some(new_hist_path),
                    sqlite_only,
                    aliases,
                });
            }

            if fname.ends_with(".db") {
                let eff_kind = match kind.as_str() {
                    "history" => "history",
                    "logs" => "logs",
                    "" if fname.starts_with("zora-history-") => "history",
                    "" if fname.starts_with("zora-logs-") => "logs",
                    _ => {
                        return Err(
                            "restoring a .db file requires kind='history' or kind='logs'"
                                .to_string(),
                        );
                    }
                };
                // Verify PRAGMA integrity_check == ok BEFORE touching live DB handles.
                crate::ops::verify_sqlite_integrity(&canon_source)?;

                if eff_kind == "history" {
                    let mut hist_guard = hist_db.lock().unwrap_or_else(|e| e.into_inner());
                    // Stage incoming + sync_all + free-space check FIRST before touching live DB or sidecars!
                    let (incoming, bytes) =
                        crate::ops::stage_sqlite_incoming(&canon_source, &active_hist_path)?;
                    let hist_tier = crate::state::classify_storage_tier(
                        read_meminfo().total_mb,
                        crate::state::free_mb_for_path(&active_hist_path),
                    );
                    drop(hist_guard.take());
                    if let Err(e) =
                        crate::ops::commit_staged_sqlite_incoming(&incoming, &active_hist_path)
                    {
                        if let Ok(prev) = crate::history_db::HistoryDb::open_writable_for_tier(
                            &active_hist_path,
                            hist_tier,
                        ) {
                            *hist_guard = Some(prev);
                        }
                        return Err(e);
                    }
                    let new_db = crate::history_db::HistoryDb::open_writable_for_tier(
                        &active_hist_path,
                        hist_tier,
                    )?;
                    let sqlite_only = new_db.sqlite_only_enabled();
                    let aliases = new_db.load_device_aliases();
                    *hist_guard = Some(new_db);
                    return Ok(RestoreOutcome {
                        response: json!({
                            "success": true,
                            "kind": "history",
                            "source": canon_source.display().to_string(),
                            "target": active_hist_path.display().to_string(),
                            "bytes": bytes,
                        }),
                        canon_source,
                        new_hist_path: Some(active_hist_path),
                        sqlite_only: Some(sqlite_only),
                        aliases: Some(aliases),
                    });
                }

                // eff_kind == "logs" (replace_db_from_file checks space & stages db.incoming first)
                let bytes = logs_bridge.replace_db_from_file(&canon_source)?;
                return Ok(RestoreOutcome {
                    response: json!({
                        "success": true,
                        "kind": "logs",
                        "source": canon_source.display().to_string(),
                        "target": logs_bridge.path().display().to_string(),
                        "bytes": bytes,
                    }),
                    canon_source,
                    new_hist_path: None,
                    sqlite_only: None,
                    aliases: None,
                });
            }

            Err(format!(
                "unsupported backup file '{}' (expected .tar.gz or .db)",
                fname
            ))
        })
        .await;

        match res {
            Ok(Ok(mut outcome)) => {
                if let Some(p) = outcome.new_hist_path {
                    let mut w = self
                        .history_db_path
                        .write()
                        .unwrap_or_else(|e| e.into_inner());
                    *w = p;
                }
                if let Some(so) = outcome.sqlite_only {
                    self.sqlite_only_history.store(so, Ordering::Release);
                }
                if let Some(aliases) = outcome.aliases {
                    if let Ok(mut resolver) = self.device_resolver.lock() {
                        crate::device_id_bridge::hydrate_aliases(&mut resolver, &aliases);
                    }
                }
                // Unlink uploaded source file ONLY if it lived inside <state_dir>/uploads/.
                if let Ok(canon_uploads) = fs::canonicalize(self.cfg.state_dir.join("uploads")) {
                    if outcome.canon_source.starts_with(&canon_uploads)
                        && outcome.canon_source != canon_uploads
                    {
                        let _ = fs::remove_file(&outcome.canon_source);
                    }
                }
                let reconciled = self.reconcile_after_restore().await;
                if let Some(obj) = outcome.response.as_object_mut() {
                    obj.insert("reconciled".to_string(), reconciled);
                }
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "action",
                    &format!(
                        "backuprestore: kind={} source={}",
                        outcome.response.get("kind").and_then(Value::as_str).unwrap_or(""),
                        outcome.response.get("source").and_then(Value::as_str).unwrap_or("")
                    ),
                );
                outcome.response
            }
            Ok(Err(e)) => json!({ "success": false, "error": e }),
            Err(e) => json!({ "success": false, "error": format!("restore task failed: {e}") }),
        }
    }

    pub(crate) fn rpc_devicemerge(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("devicemerge") {
            return json!({ "success": false, "error": e });
        }
        let src_raw = params
            .get("src_id")
            .or_else(|| params.get("source_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let dst_raw = params
            .get("dst_id")
            .or_else(|| params.get("target_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if src_raw.is_empty() || dst_raw.is_empty() {
            return json!({ "success": false, "error": "src_id and dst_id are required" });
        }
        let src_id = match zora_device_id::DeviceId::parse(src_raw) {
            Ok(id) => id,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        let dst_id = match zora_device_id::DeviceId::parse(dst_raw) {
            Ok(id) => id,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        let merge_res = {
            let mut resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
            resolver.merge(&src_id, &dst_id, Instant::now())
        };
        let record = match merge_res {
            Ok(r) => r,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        let now_unix = now_unix_secs();
        let alias_row = crate::history_db::DeviceAliasRow {
            alias_key: record.alias_key.clone(),
            src_id: record.src_id.as_str().to_string(),
            dst_id: record.dst_id.as_str().to_string(),
            merged_at_unix: now_unix,
            snapshot_json: "{}".to_string(),
        };
        if let Ok(mut guard) = self.history_db.lock() {
            if let Some(db) = guard.as_mut() {
                if let Err(e) = db.upsert_device_alias(&alias_row) {
                    warn!(error = %e, "persist device_alias failed");
                }
            }
        }
        let canonical = {
            let resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
            resolver
                .resolve_record(&record.dst_id)
                .map(crate::device_id_bridge::record_to_json)
                .unwrap_or(Value::Null)
        };
        self.snapshots.clear();
        json!({
            "success": true,
            "alias_key": record.alias_key,
            "src_id": record.src_id.as_str(),
            "dst_id": record.dst_id.as_str(),
            "device": canonical,
        })
    }

    pub(crate) fn rpc_devicemergeundo(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("devicemergeundo") {
            return json!({ "success": false, "error": e });
        }
        let alias_key = params
            .get("alias_key")
            .or_else(|| params.get("merge_key"))
            .or_else(|| params.get("src_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if alias_key.is_empty() {
            return json!({ "success": false, "error": "alias_key is required" });
        }
        let undo_res = {
            let mut resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
            resolver.undo_merge(alias_key)
        };
        if let Err(e) = undo_res {
            return json!({ "success": false, "error": e.to_string() });
        }
        if let Ok(mut guard) = self.history_db.lock() {
            if let Some(db) = guard.as_mut() {
                let _ = db.delete_device_alias(alias_key);
            }
        }
        self.snapshots.clear();
        json!({ "success": true, "alias_key": alias_key })
    }

    pub(crate) fn rpc_devicepinmode(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("devicepinmode") {
            return json!({ "success": false, "error": e });
        }
        let id_raw = params
            .get("id")
            .or_else(|| params.get("device_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let mode_raw = params.get("mode").and_then(Value::as_str).unwrap_or("");
        if id_raw.is_empty() {
            return json!({ "success": false, "error": "id is required" });
        }
        let pin = match crate::device_id_bridge::parse_pin_mode(mode_raw) {
            Ok(p) => p,
            Err(e) => return json!({ "success": false, "error": e }),
        };
        let dev_id = match zora_device_id::DeviceId::parse(id_raw) {
            Ok(id) => id,
            Err(e) => return json!({ "success": false, "error": e.to_string() }),
        };
        let mut resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = resolver.set_pinned_mode(&dev_id, pin, Instant::now()) {
            return json!({ "success": false, "error": e.to_string() });
        }
        let rec_json = resolver
            .resolve_record(&dev_id)
            .map(crate::device_id_bridge::record_to_json)
            .unwrap_or(Value::Null);
        drop(resolver);
        self.snapshots.clear();
        json!({ "success": true, "device": rec_json })
    }

    /// Forget a device across RAM traffic maps, tmpfs/flash JSON caches,
    /// `history.db`, and `logs.db` while keeping router-level traffic totals,
    /// `blocked.json`, and static DHCP leases untouched.
    pub(crate) async fn rpc_deviceforget(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("deviceforget") {
            return json!({ "success": false, "error": e });
        }
        let mut ip_set: Vec<String> = Vec::new();
        let mut mac_set: Vec<String> = Vec::new();
        let mut dev_ids: Vec<String> = Vec::new();
        let push_unique = |list: &mut Vec<String>, s: String| {
            if !s.is_empty() && !list.iter().any(|x| x == &s) {
                list.push(s);
            }
        };

        let raw_ip = params
            .get("ip")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !raw_ip.is_empty() {
            if raw_ip.parse::<std::net::IpAddr>().is_err() {
                return json!({ "success": false, "error": "invalid ip" });
            }
            push_unique(&mut ip_set, raw_ip);
        }

        let raw_mac = params
            .get("mac")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !raw_mac.is_empty() {
            if zora_device_id::MacAddr::parse(&raw_mac).is_err() {
                return json!({ "success": false, "error": "invalid mac" });
            }
            push_unique(&mut mac_set, raw_mac);
        }

        let raw_id = params
            .get("id")
            .or_else(|| params.get("device_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !raw_id.is_empty() {
            push_unique(&mut dev_ids, raw_id.clone());
            if let Ok(parsed_id) = zora_device_id::DeviceId::parse(&raw_id) {
                let resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(rec) = resolver.resolve_record(&parsed_id) {
                    push_unique(&mut mac_set, rec.primary_mac.to_string().to_ascii_lowercase());
                    for am in &rec.alias_macs {
                        push_unique(&mut mac_set, am.to_string().to_ascii_lowercase());
                    }
                    for v4 in &rec.ipv4s {
                        push_unique(&mut ip_set, v4.to_string());
                    }
                }
            }
        }

        if ip_set.is_empty() && mac_set.is_empty() && dev_ids.is_empty() {
            return json!({ "success": false, "error": "ip, mac, or id is required" });
        }

        let dev_rows = self.collect_devices_readonly();
        let pres_lite = self.load_presence_lite();

        // When invoked by IP-only, resolve matching MAC(s) BEFORE checking online status,
        // trusted proxies, and persisting `forgotten.json`.
        if mac_set.is_empty() && !ip_set.is_empty() {
            for row in &dev_rows {
                let ip_hit = (!row.ip.is_empty() && ip_set.iter().any(|ip| ip == &row.ip))
                    || row.ipv6.iter().any(|v6| ip_set.iter().any(|ip| ip == v6));
                if ip_hit {
                    if let Some(nm) = crate::state::normalize_mac(&row.mac) {
                        push_unique(&mut mac_set, nm);
                    }
                }
            }
            if let Some(devs) = pres_lite.as_ref().and_then(|p| p.devs.as_ref()) {
                for (k, entry) in devs {
                    if entry
                        .0
                        .as_ref()
                        .is_some_and(|d| !d.ip.is_empty() && ip_set.iter().any(|ip| ip == &d.ip))
                    {
                        if let Some(nm) = crate::state::normalize_mac(k) {
                            push_unique(&mut mac_set, nm);
                        }
                    }
                }
            }
            let resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
            for ip_s in &ip_set {
                let rec_opt = ip_s
                    .parse::<std::net::Ipv4Addr>()
                    .ok()
                    .and_then(|v4| resolver.record_by_ipv4(v4))
                    .or_else(|| {
                        ip_s.parse::<std::net::Ipv6Addr>()
                            .ok()
                            .and_then(|v6| resolver.record_by_ipv6(v6))
                    });
                if let Some(rec) = rec_opt {
                    push_unique(&mut mac_set, rec.primary_mac.to_string().to_ascii_lowercase());
                    for am in &rec.alias_macs {
                        push_unique(&mut mac_set, am.to_string().to_ascii_lowercase());
                    }
                }
            }
        }

        // Refuse removing any IP or MAC belonging to `trusted_proxies.json`.
        let trusted_proxies =
            crate::write_util::load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        if !trusted_proxies.is_empty() {
            let mut proxy_hit = ip_set
                .iter()
                .any(|ip| crate::write_util::is_trusted_proxy_target(ip, &trusted_proxies));
            if !proxy_hit && !mac_set.is_empty() {
                for row in &dev_rows {
                    if let Some(nm) = crate::state::normalize_mac(&row.mac) {
                        if mac_set.iter().any(|m| m == &nm)
                            && ((!row.ip.is_empty()
                                && crate::write_util::is_trusted_proxy_target(
                                    &row.ip,
                                    &trusted_proxies,
                                ))
                                || row.ipv6.iter().any(|v6| {
                                    crate::write_util::is_trusted_proxy_target(v6, &trusted_proxies)
                                }))
                        {
                            proxy_hit = true;
                            break;
                        }
                    }
                }
            }
            if !proxy_hit && !mac_set.is_empty() {
                if let Some(devs) = pres_lite.as_ref().and_then(|p| p.devs.as_ref()) {
                    for (k, entry) in devs {
                        if let Some(nm) = crate::state::normalize_mac(k) {
                            if mac_set.iter().any(|m| m == &nm)
                                && entry.0.as_ref().is_some_and(|d| {
                                    !d.ip.is_empty()
                                        && crate::write_util::is_trusted_proxy_target(
                                            &d.ip,
                                            &trusted_proxies,
                                        )
                                })
                            {
                                proxy_hit = true;
                                break;
                            }
                        }
                    }
                }
            }
            if !proxy_hit && !mac_set.is_empty() {
                let resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
                for mac_s in &mac_set {
                    if let Ok(mac) = zora_device_id::MacAddr::parse(mac_s) {
                        for rec in resolver.records_for_mac(&mac) {
                            if rec.ipv4s.iter().any(|ip| {
                                crate::write_util::is_trusted_proxy_target(
                                    &ip.to_string(),
                                    &trusted_proxies,
                                )
                            }) || rec.ipv6s.iter().any(|ip| {
                                crate::write_util::is_trusted_proxy_target(
                                    &ip.to_string(),
                                    &trusted_proxies,
                                )
                            }) {
                                proxy_hit = true;
                                break;
                            }
                        }
                    }
                    if proxy_hit {
                        break;
                    }
                }
            }
            if proxy_hit {
                return json!({
                    "success": false,
                    "error": "cannot remove a trusted proxy device",
                });
            }
        }

        let force = match params.get("force") {
            Some(Value::Bool(b)) => *b,
            Some(Value::Number(n)) => n.as_u64() == Some(1),
            Some(Value::String(s)) => {
                let t = s.trim();
                t == "1" || t.eq_ignore_ascii_case("true") || t.eq_ignore_ascii_case("yes")
            }
            _ => false,
        };

        let is_online = {
            let ram = self.traffic_ram.lock().unwrap_or_else(|e| e.into_inner());
            let active_live = ip_set.iter().any(|ip| {
                ram.live.conns.get(ip).copied().unwrap_or(0) > 0
                    || ram
                        .live
                        .bps
                        .get(ip)
                        .and_then(|v| v.0.as_ref())
                        .map(|b| b.dd > 0 || b.du > 0 || b.pd > 0 || b.pu > 0)
                        .unwrap_or(false)
            });
            drop(ram);
            let pres_online = pres_lite
                .as_ref()
                .and_then(|p| p.devs.as_ref())
                .map(|devs| {
                    devs.iter().any(|(m, entry)| {
                        let Some(d) = entry.0.as_ref() else {
                            return false;
                        };
                        if !d.online.unwrap_or(false) {
                            return false;
                        }
                        mac_set.iter().any(|tm| tm.eq_ignore_ascii_case(m))
                            || (!d.ip.is_empty() && ip_set.iter().any(|ip| ip == &d.ip))
                    })
                })
                .unwrap_or(false);
            let dev_online = dev_rows.iter().any(|row| {
                row.online
                    && (mac_set.iter().any(|tm| tm.eq_ignore_ascii_case(&row.mac))
                        || (!row.ip.is_empty() && ip_set.iter().any(|ip| ip == &row.ip))
                        || row.ipv6.iter().any(|v6| ip_set.iter().any(|ip| ip == v6)))
            });
            active_live || pres_online || dev_online
        };
        if is_online && !force {
            return json!({
                "success": false,
                "online": true,
                "error": "device is currently online; disconnect it first or confirm force removal",
            });
        }

        let mut dev_keys: Vec<String> = Vec::new();
        for k in ip_set.iter().chain(mac_set.iter()) {
            push_unique(&mut dev_keys, k.to_ascii_lowercase());
        }

        // 1. Clean RAM live maps and resolver entries.
        {
            let mut ram = self.traffic_ram.lock().unwrap_or_else(|e| e.into_inner());
            let mut removed_any = false;
            for ip in &ip_set {
                removed_any |= ram.live.bps.remove(ip).is_some();
                removed_any |= ram.live.conns.remove(ip).is_some();
                removed_any |= ram.live.capped.remove(ip).is_some();
                if let Some(m) = ram.live.direct_conns.as_mut() {
                    removed_any |= m.remove(ip).is_some();
                }
                if let Some(m) = ram.live.proxy_conns.as_mut() {
                    removed_any |= m.remove(ip).is_some();
                }
            }
            if removed_any {
                ram.generation = ram.generation.wrapping_add(1);
            }
        }
        {
            let mut resolver = self.device_resolver.lock().unwrap_or_else(|e| e.into_inner());
            for mac_s in &mac_set {
                if let Ok(mac) = zora_device_id::MacAddr::parse(mac_s) {
                    for ip_s in &ip_set {
                        if let Ok(ip) = ip_s.parse::<std::net::Ipv4Addr>() {
                            let _ = resolver.remove_ipv4(mac, ip);
                        }
                    }
                    let _ = resolver.forget_mac(mac);
                }
            }
        }

        // 2. Clean flash & tmpfs JSON files (preserving row-level totals & blocked.json).
        let files_removed = self
            .forget_device_from_files(&ip_set, &mac_set, &dev_keys)
            .await;
        // Persist forgotten MACs so stale /tmp/dhcp.leases or /etc/config/dhcp entries
        // cannot resurrect offline devices before lease expiry; auto-clears if truly live again.
        self.mark_macs_forgotten(&mac_set);

        // 3. Clean history.db & logs.db on the blocking pool.
        let (db_traffic_keys, db_app_rows, db_presence_rows, db_alias_rows) = {
            let db_arc = Arc::clone(&self.history_db);
            let ips = ip_set.clone();
            let macs = mac_set.clone();
            let dkeys = dev_keys.clone();
            let dids = dev_ids.clone();
            tokio::task::spawn_blocking(move || {
                let mut guard = db_arc.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(db) = guard.as_mut() {
                    db.forget_device(&ips, &macs, &dkeys, &dids)
                        .unwrap_or((0, 0, 0, 0))
                } else {
                    (0, 0, 0, 0)
                }
            })
            .await
            .unwrap_or((0, 0, 0, 0))
        };
        let (dns_deleted, flow_deleted) =
            self.logs_bridge.delete_device_logs_async(dev_keys.clone()).await;

        self.cache.clear();
        self.summaries.clear();
        self.snapshots.clear();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!(
                "deviceforget: ips={:?} macs={:?} hist_keys={} app_rows={} dns={} flow={} files={}",
                ip_set, mac_set, db_traffic_keys, db_app_rows, dns_deleted, flow_deleted, files_removed
            ),
        );

        json!({
            "success": true,
            "ips": ip_set,
            "macs": mac_set,
            "removed": {
                "files": files_removed,
                "history_traffic_keys": db_traffic_keys,
                "app_rows": db_app_rows,
                "presence_rows": db_presence_rows,
                "alias_rows": db_alias_rows,
                "dns_rows": dns_deleted,
                "flow_rows": flow_deleted,
            }
        })
    }

    pub(crate) fn load_forgotten_macs(&self) -> std::collections::HashSet<String> {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("forgotten.json"));
        let mut out = std::collections::HashSet::new();
        if let Some(m) = doc.as_object() {
            for k in m.keys() {
                if let Some(nm) = crate::state::normalize_mac(k) {
                    out.insert(nm);
                }
            }
        }
        out
    }

    pub(crate) fn mark_macs_forgotten(&self, macs: &[String]) {
        if macs.is_empty() {
            return;
        }
        let path = self.state_path("forgotten.json");
        let lock = state_file_lock(&path);
        let _guard = lock_state_file_sync(&lock);
        let mut obj = crate::write_util::read_json_object_fresh(&path);
        let now = now_unix_secs();
        let mut dirty = false;
        for raw in macs {
            if let Some(nm) = crate::state::normalize_mac(raw) {
                obj.insert(nm, json!(now));
                dirty = true;
            }
        }
        if dirty && write_json_atomic(&path, &Value::Object(obj), 0o600).is_ok() {
            self.invalidate_path(&path);
        }
    }

    pub(crate) fn unforget_macs(&self, macs: &[String]) {
        if macs.is_empty() {
            return;
        }
        let path = self.state_path("forgotten.json");
        if !path.is_file() {
            return;
        }
        let lock = state_file_lock(&path);
        let _guard = lock_state_file_sync(&lock);
        let mut obj = crate::write_util::read_json_object_fresh(&path);
        let before = obj.len();
        for raw in macs {
            if let Some(nm) = crate::state::normalize_mac(raw) {
                obj.remove(&nm);
            }
        }
        if obj.len() != before && write_json_atomic(&path, &Value::Object(obj), 0o600).is_ok() {
            self.invalidate_path(&path);
        }
    }

    async fn mutate_json_file_locked<F>(&self, path: PathBuf, mode: u32, f: F) -> u64
    where
        F: FnOnce(&mut Value) -> u64,
    {
        let lock = state_file_lock(&path);
        let _guard = lock.lock().await;
        if !path.is_file() {
            return 0;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            return 0;
        };
        let Ok(mut val) = serde_json::from_str::<Value>(&raw) else {
            return 0;
        };
        let changed = f(&mut val);
        if changed > 0 && write_json_atomic(&path, &val, mode).is_ok() {
            self.invalidate_path(&path);
            changed
        } else {
            0
        }
    }

    async fn forget_device_from_files(
        &self,
        ips: &[String],
        macs: &[String],
        dev_keys: &[String],
    ) -> u64 {
        let key_set: std::collections::HashSet<String> = dev_keys
            .iter()
            .chain(ips.iter())
            .chain(macs.iter())
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        let ip_set: std::collections::HashSet<&str> =
            ips.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        let mac_set: std::collections::HashSet<String> = macs
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        let mut total_removed = 0u64;

        let remove_map_keys = |map: &mut serde_json::Map<String, Value>,
                               set: &std::collections::HashSet<String>|
         -> u64 {
            let before = map.len();
            map.retain(|k, _| !set.contains(&k.to_ascii_lowercase()));
            before.saturating_sub(map.len()) as u64
        };

        // Live traffic snapshot only (Scheme C keeps traffic_history / appstats / devapps untouched).
        total_removed += self
            .mutate_json_file_locked(self.tmp_path("zora-traffic-live.json"), 0o644, |val| {
                let mut n = 0u64;
                for sect in ["bps", "conns", "direct_conns", "proxy_conns", "capped"] {
                    if let Some(m) = val.get_mut(sect).and_then(Value::as_object_mut) {
                        n += remove_map_keys(m, &key_set);
                    }
                }
                n
            })
            .await;

        // Presence.
        for p in [
            self.tmp_path("zora-presence.json"),
            self.state_path("presence.json"),
        ] {
            total_removed += self
                .mutate_json_file_locked(p, 0o644, |val| {
                    let mut n = 0u64;
                    if let Some(m) = val.get_mut("devs").and_then(Value::as_object_mut) {
                        n += remove_map_keys(m, &mac_set);
                    }
                    if let Some(events) = val.get_mut("events").and_then(Value::as_array_mut) {
                        let before = events.len();
                        events.retain(|ev| {
                            let em = ev
                                .get("mac")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_ascii_lowercase();
                            let ei = ev.get("ip").and_then(Value::as_str).unwrap_or("");
                            !(mac_set.contains(&em) || ip_set.contains(ei))
                        });
                        n += before.saturating_sub(events.len()) as u64;
                    }
                    n
                })
                .await;
        }

        // Custom alias, icon, known device record (user explicitly requested removing these).
        for p in [
            self.state_path("names.json"),
            self.state_path("device_icons.json"),
            self.state_path("known_devices.json"),
        ] {
            total_removed += self
                .mutate_json_file_locked(p, 0o644, |val| {
                    if let Some(m) = val.as_object_mut() {
                        remove_map_keys(m, &key_set)
                    } else {
                        0
                    }
                })
                .await;
        }

        // Device groups membership (including auto_enrolled_macs).
        total_removed += self
            .mutate_json_file_locked(self.state_path("groups.json"), 0o644, |val| {
                let mut n = 0u64;
                if let Some(groups) = val.get_mut("groups").and_then(Value::as_array_mut) {
                    for g in groups {
                        for field in ["macs", "auto_enrolled_macs"] {
                            if let Some(arr) = g.get_mut(field).and_then(Value::as_array_mut) {
                                let before = arr.len();
                                arr.retain(|v| {
                                    let s = v.as_str().unwrap_or("").to_ascii_lowercase();
                                    !mac_set.contains(&s)
                                });
                                n += before.saturating_sub(arr.len()) as u64;
                            }
                        }
                    }
                }
                n
            })
            .await;

        total_removed
    }
}

fn extract_module_id(params: &Value) -> &str {
    params
        .get("id")
        .or_else(|| params.get("module"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
}

fn extract_module_params(params: &Value) -> Result<Value, String> {
    match params.get("params") {
        None | Some(Value::Null) => Ok(json!({})),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return Ok(json!({}));
            }
            match serde_json::from_str::<Value>(t) {
                Ok(v) if v.is_object() => Ok(v),
                Ok(_) => Err("[HTTP 400] module params JSON must be an object".to_string()),
                Err(e) => Err(format!("[HTTP 400] invalid module params JSON: {e}")),
            }
        }
        Some(other) => Ok(other.clone()),
    }
}

#[cfg(test)]
mod wal_and_backup_tests {
    use super::*;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};

    #[tokio::test]
    async fn test_readonly_dispatcher_never_opens_or_truncates_wal() {
        let base = std::env::temp_dir().join(format!(
            "zora-ro-wal-{}-{}",
            std::process::id(),
            next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&base);
        let state = base.join("state");
        let tmp = base.join("tmp");
        let missing_wal = base.join("never-created-wal");
        let existing_wal = base.join("existing-wal");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        fs::create_dir_all(&existing_wal).unwrap();
        let corrupt_tail = b"partial-corrupt-tail-bytes-that-ro-must-not-truncate";
        fs::write(existing_wal.join("delta.wal"), corrupt_tail).unwrap();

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

        let disp1 = ZoraDispatcher::new(
            ZoraConfig {
                state_dir: state.clone(),
                tmp_dir: tmp.clone(),
                wal_dir: missing_wal.clone(),
                run_nft_selfcheck: false,
                read_only: true,
                ..ZoraConfig::default()
            },
            Arc::clone(&geoip),
            Arc::clone(&ebpf),
        );
        assert!(disp1.wal.is_none());
        assert!(!missing_wal.exists(), "--read-only must not create wal_dir");
        assert!(!disp1.wal_status().enabled);
        assert_eq!(disp1.flush_wal_sync("test"), 0);

        let disp2 = ZoraDispatcher::new(
            ZoraConfig {
                state_dir: state,
                tmp_dir: tmp,
                wal_dir: existing_wal.clone(),
                run_nft_selfcheck: false,
                read_only: true,
                ..ZoraConfig::default()
            },
            geoip,
            ebpf,
        );
        assert!(disp2.wal.is_none());
        assert_eq!(
            fs::read(existing_wal.join("delta.wal")).unwrap(),
            corrupt_tail,
            "--read-only must not truncate existing delta.wal"
        );

        let _ = fs::remove_dir_all(&base);
    }
}
