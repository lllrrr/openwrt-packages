//! 55s periodic maintenance (`rpc_tick`), adaptive memory watermark enforcement,
//! alerts, checkpoint & ringlog flushing, feeds/OUI/AutoDirect/logevent/probe RPCs.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::net::IpAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
#[cfg(test)]
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use serde::Deserialize;
use serde_json::{json, Map, Value};
#[cfg(test)]
use tokio::process::Command as TokioCommand;
use tracing::{debug, warn};

use crate::params::{param_i64, param_str};
use crate::rpc::{val_u64, BlockedDomainsSnapshot, ZoraDispatcher};
use crate::state::{
    adaptive_memory_limits_for_mem_mb, clean_geo_ip, is_private_or_special_ip, local_tm,
    memory_pressure_label_for_limits, now_unix_secs, proc_find_pid_by_name, read_arp_entries,
    read_dhcp_leases, read_json_typed, read_meminfo, read_proc_self_memory_kb, read_storage_policy,
    read_storage_policy_for_mem, read_string_bounded, read_temp_c, read_u64_file, scan_procs,
    MemoryCredibility, TelemetryTruncation,
};
use crate::write_util::{
    append_evlog, is_trusted_proxy_target, load_trusted_proxy_cidrs, lock_state_file_sync,
    read_json_object_fresh, run_cmd_bounded, state_file_lock, try_read_json_object_fresh,
    validate_external_url, write_json_atomic, write_text_atomic, MAX_DOMAINS_JSON_RW_BYTES,
};

use super::parsers::ParsedLogEvent;
use super::{parse_canonical_ip, round1, AtomicFlagReset, FLASH_CHECKPOINT_SEC};

const RINGLOG_FLASH_CHECKPOINT_SEC: u64 = 3600;
const ADAPTIVE_SOFT_WATERMARK_COOLDOWN_SEC: u64 = 120;
const ADAPTIVE_HARD_WATERMARK_COOLDOWN_SEC: u64 = 60;
const TIMESLICE_ARCHIVE_FLUSH_SEC: u64 = 3600;
const FEED_ERR_BACKOFF_SEC: u64 = 3600;
const LOGIN_LOG_MAX_LINES: usize = 5000;
const HIT_BUF_MAX_LINES: usize = 2048;
pub(super) const PROBE_SYNTHETIC_IP: &str = "192.0.2.254";

#[derive(Debug, Default, Deserialize)]
struct AutoBanCfg {
    enabled: Option<bool>,
    threshold: Option<u64>,
    window: Option<u64>,
    ttl: Option<u64>,
    ssh_password: Option<bool>,
    ssh_user: Option<bool>,
    web_auth: Option<bool>,
}

struct BruteforceBan<'a> {
    now: u64,
    mono_now: u64,
    ip: &'a str,
    kind: &'a str,
    detail: &'a str,
    count: usize,
    ttl: u64,
}

#[derive(Debug, Default, Deserialize)]
struct AlertCfg {
    enabled: Option<bool>,
    mem_pct: Option<f64>,
    ct_pct: Option<f64>,
    temp_c: Option<f64>,
    cooldown_sec: Option<u64>,
}


fn sanitize_pipe_field(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '\r' | '\n' | '\t' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect()
}

fn is_locally_administered_mac(mac: &str) -> bool {
    let Some(first_byte) = mac.split(':').next() else {
        return true;
    };
    u8::from_str_radix(first_byte, 16)
        .map(|b| (b & 0x02) != 0)
        .unwrap_or(true)
}

fn same_ip(a: &str, b: &str) -> bool {
    let ca = clean_geo_ip(a);
    let cb = clean_geo_ip(b);
    if ca.is_empty() || cb.is_empty() {
        return false;
    }
    if ca.eq_ignore_ascii_case(&cb) {
        return true;
    }
    match (ca.parse::<IpAddr>(), cb.parse::<IpAddr>()) {
        (Ok(ia), Ok(ib)) => match (ia, ib) {
            (IpAddr::V4(v4a), IpAddr::V4(v4b)) => v4a == v4b,
            (IpAddr::V6(v6a), IpAddr::V6(v6b)) => v6a == v6b,
            (IpAddr::V4(v4), IpAddr::V6(v6)) | (IpAddr::V6(v6), IpAddr::V4(v4)) => {
                v6.to_ipv4_mapped() == Some(v4)
            }
        },
        _ => false,
    }
}


fn is_loopback_ip(ip: &str) -> bool {
    let cleaned = clean_geo_ip(ip);
    cleaned
        .parse::<IpAddr>()
        .map(|a| a.is_loopback() || a.is_unspecified())
        .unwrap_or(false)
}


fn trim_lines_to_limits(lines: Vec<String>, max_lines: usize, max_bytes: usize) -> Vec<String> {
    let start = lines.len().saturating_sub(max_lines);
    let mut kept = Vec::new();
    let mut bytes = 0usize;
    for line in lines[start..].iter().rev() {
        let need = line.len() + 1;
        if !kept.is_empty() && bytes + need > max_bytes {
            break;
        }
        bytes += need;
        kept.push(line.clone());
    }
    kept.reverse();
    kept
}

fn inspect_uci_dhcp_dnsmasq(dhcp_path: &Path, servers_path: &str) -> (bool, String) {
    let Some(raw) = read_string_bounded(dhcp_path, 128 * 1024) else {
        return (false, String::new());
    };
    let mut in_dnsmasq = false;
    let mut dnsmasq_idx = 0usize;
    let mut serversfile_val = String::new();

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("config ") {
            let stype = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches(['\'', '"']);
            if stype == "dnsmasq" {
                in_dnsmasq = dnsmasq_idx == 0;
                dnsmasq_idx += 1;
            } else {
                in_dnsmasq = false;
            }
        } else if in_dnsmasq {
            let (kw, rest) = match line.split_once(char::is_whitespace) {
                Some(pair) => (pair.0, pair.1.trim()),
                None => continue,
            };
            if kw != "option" && kw != "list" {
                continue;
            }
            let (k_raw, v_raw) = match rest.split_once(char::is_whitespace) {
                Some(pair) => (pair.0, pair.1.trim()),
                None => continue,
            };
            let key = k_raw.trim_matches(['\'', '"']);
            let val = v_raw.trim_matches(['\'', '"']);
            if key == "serversfile" {
                serversfile_val = val.to_string();
            }
        }
    }

    let serversfile_ok = serversfile_val == servers_path;
    let conflict = if !serversfile_val.is_empty() && !serversfile_ok {
        serversfile_val
    } else {
        String::new()
    };
    (serversfile_ok, conflict)
}

fn sighup_dnsmasq() -> bool {
    let procs = scan_procs();
    let Some(pid) = proc_find_pid_by_name(&procs, "dnsmasq") else {
        return false;
    };
    // SIGHUP reloads --servers-file in dnsmasq 2.93 without restarting DNS.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGHUP) == 0 }
}


impl ZoraDispatcher {
    // =========================================================================
    // 4. tick — 55s periodic maintenance (NEVER runs fw4 reload / dnsmasq restart)
    // =========================================================================
    pub(crate) async fn rpc_tick(&self) -> Value {
        if let Err(msg) = self.ensure_writable("tick") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let tick_cfg = read_json_object_fresh(&self.state_path("tick.json"));
        if tick_cfg.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
            return json!({ "success": true, "running": true, "skipped": true });
        }

        let now = now_unix_secs();
        let mono_now = self.mono_secs();
        self.refresh_storage_tier_cache(false, None);

        // 4a. Expire timed bans, auto-enroll unknown LAN MACs into opted-in groups,
        // evaluate active curfew schedules, and enforce app duration quotas (never runs fw4 reload).
        let exp = self.rpc_expire().await;
        let auto_enrolled = self.auto_enroll_unknown_devices().await;
        let sc = self.rpc_schedeval().await;
        let app_quotas = self.evaluate_app_quotas_on_tick(now as i64).await;
        let quota_enf = self.active_quota_enforcement(now as i64);

        // 4a-bis. Refresh scheduled group soft_limit / app_block policies on schedule transitions
        // and self-heal standalone `zora_block` / `zora_limit` tables if kernel table is missing
        // or flushed while rules exist (never touches `fw4`).
        let grp_flags = self.groups_policy_flags();
        if grp_flags.has_sched_limit {
            let _ = self.reconcile_zora_limit().await;
        }
        if grp_flags.has_sched_app {
            let _ = self.reconcile_zora_tag().await;
        }

        if self.cfg.run_nft_selfcheck {
            let has_block_rules = !read_json_object_fresh(&self.state_path("blocked.json")).is_empty()
                || !read_json_object_fresh(&self.state_path("blocked_ips.json")).is_empty()
                || (grp_flags.has_any_lan_isolate && self.has_active_lan_isolate_at(now as i64))
                || !quota_enf.block_macs.is_empty()
                || read_json_object_fresh(&self.state_path("ports.json"))
                    .get("rules")
                    .and_then(Value::as_array)
                    .is_some_and(|rules| {
                        rules
                            .iter()
                            .any(|r| r.get("enabled").and_then(Value::as_bool) != Some(false))
                    });
            if has_block_rules {
                let block_ok = crate::netlink::query_nft_table_summary("zora_block", &[])
                    .map(|s| s.table_exists && s.chains.values().any(|&c| c > 0))
                    .unwrap_or(false);
                if !block_ok {
                    let _ = self.reconcile_zora_block().await;
                }
            }
            if !grp_flags.has_sched_limit {
                let has_limits = grp_flags.has_any_limit
                    || !quota_enf.limits.is_empty()
                    || read_json_object_fresh(&self.state_path("limits.json"))
                        .get("rules")
                        .and_then(Value::as_array)
                        .is_some_and(|r| !r.is_empty());
                if has_limits {
                    let _ = self.reconcile_zora_limit().await;
                }
            }
        }

        // 4b. Auto-resume paused domain adblock when paused_until has elapsed (SIGHUP only).
        // Respect in-process monotonic pause deadline so a +56y NTP jump after a pre-NTP pause
        // never prematurely unpauses adblock (re-anchoring `paused_until` on disk instead).
        let feat = self.load_features();
        let mut adblock_resumed = false;
        if self.feature_enabled(&feat, "adblock") {
            let pause_mono_until = self.adblock_pause_mono_until.load(Ordering::Acquire);
            let (_dom_enabled, pu) = self.read_domain_active_meta();
            if pu > 0 && now >= pu {
                if pause_mono_until > 0 && mono_now < pause_mono_until {
                    let rem = pause_mono_until - mono_now;
                    let dom_path = self.state_path("domains.json");
                    let lock = state_file_lock(&dom_path);
                    let _guard = lock.lock().await;
                    match try_read_json_object_fresh(&dom_path, MAX_DOMAINS_JSON_RW_BYTES) {
                        Ok(mut dom) => {
                            if val_u64(dom.get("paused_until")) > 0 {
                                dom.insert(
                                    "paused_until".to_string(),
                                    json!(now.saturating_add(rem)),
                                );
                                if write_json_atomic(&dom_path, &Value::Object(dom), 0o644).is_ok()
                                {
                                    self.invalidate_path(&dom_path);
                                }
                            }
                        }
                        Err(e) => {
                            warn!(error = %e, "skipping adblock pause re-anchor: failed to read domains.json");
                        }
                    }
                } else {
                    let dom_path = self.state_path("domains.json");
                    let resumed = {
                        let lock = state_file_lock(&dom_path);
                        let _guard = lock.lock().await;
                        match try_read_json_object_fresh(&dom_path, MAX_DOMAINS_JSON_RW_BYTES) {
                            Ok(mut dom) => {
                                let live_pu = val_u64(dom.get("paused_until"));
                                if live_pu > 0 && now >= live_pu {
                                    dom.insert("paused_until".to_string(), json!(0));
                                    self.adblock_pause_mono_until.store(0, Ordering::Release);
                                    if write_json_atomic(&dom_path, &Value::Object(dom), 0o644)
                                        .is_ok()
                                    {
                                        self.invalidate_path(&dom_path);
                                        true
                                    } else {
                                        false
                                    }
                                } else {
                                    false
                                }
                            }
                            Err(e) => {
                                warn!(error = %e, "skipping adblock auto-resume: failed to read domains.json");
                                false
                            }
                        }
                    };
                    if resumed {
                        let _ = self.reconcile_dnsmasq_domains().await;
                        adblock_resumed = true;
                    }
                }
            } else if pu == 0 && pause_mono_until > 0 {
                self.adblock_pause_mono_until.store(0, Ordering::Release);
            }
        }

        // 4c. Enforce adaptive memory watermarks & check system alert thresholds (monotonic cooldowns)
        let (cred, evicted) = self.enforce_adaptive_memory_watermark(mono_now);
        if evicted {
            append_evlog(
                &self.cfg.tmp_dir,
                "warn",
                "scheduler",
                &format!(
                    "zorad rss={}KB exceeded soft limit {}KB (hard={}KB, pressure={})",
                    cred.rss_kb, cred.soft_limit_kb, cred.hard_limit_kb, cred.pressure
                ),
            );
        }
        let alerts_fired = self.sched_check_alerts(now, mono_now);

        // 4d. Refresh due feeds (at most 1 due feed per tick, never fw4 reload / dnsmasq restart)
        let feed_res = self.rpc_feedrefreshdue().await;

        // 4e. Dirty-gated 900s flash checkpoints for traffic, WAN pulse, presence, login.log (and 1h gz ringlogs)
        self.sched_flush_checkpoints(false).await;

        // 4f. Persist tickstate to tmpfs; only write to flash on meaningful state transitions
        let exp_count = exp
            .get("expired")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        let sched_changed = sc
            .get("changed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let tickstate = json!({
            "last": now,
            "ok_at": now,
            "rss_kb": cred.rss_kb,
            "soft_limit_kb": cred.soft_limit_kb,
            "hard_limit_kb": cred.hard_limit_kb,
            "pressure": cred.pressure,
            "alerts_fired": alerts_fired,
        });
        let _ = write_json_atomic(&self.tmp_path("zora-tickstate.json"), &tickstate, 0o644);
        self.last_tick_ok_mono.store(mono_now, Ordering::Release);
        if sched_changed || exp_count > 0 || adblock_resumed || auto_enrolled > 0 {
            let _ = write_json_atomic(&self.state_path("tickstate.json"), &tickstate, 0o644);
        }

        json!({
            "success": true,
            "running": true,
            "expired": exp.get("expired").cloned().unwrap_or_else(|| json!([])),
            "auto_enrolled": auto_enrolled,
            "schedule_changed": sched_changed,
            "active": sc.get("active").cloned().unwrap_or_else(|| json!(0)),
            "app_quotas": app_quotas,
            "adblock_resumed": adblock_resumed,
            "alerts_fired": alerts_fired,
            "feed": feed_res.get("feed").cloned().unwrap_or(Value::Null),
            "memory": cred,
        })
    }

    /// Enforce adaptive MemTotal-scaled RSS watermarks on the scheduler path and return
    /// `(credibility, evicted)`. Eviction runs at most once per cooldown window
    /// (120s soft / 60s hard) so normal 61–90 MiB RSS on 2 GB routers has 0 hits and
    /// sustained pressure never spams `evlog` on every tick.
    pub(crate) fn enforce_adaptive_memory_watermark(&self, now_sec: u64) -> (MemoryCredibility, bool) {
        let total_mb = self.mem_total_mb.load(Ordering::Acquire);
        let (rss_kb, hwm_kb) = read_proc_self_memory_kb();
        let evicted = self.enforce_adaptive_memory_watermark_for(rss_kb, total_mb, now_sec);
        let (soft_limit_kb, hard_limit_kb) = adaptive_memory_limits_for_mem_mb(total_mb);
        let stats = self.ebpf.stats();
        let wal_st = self.wal_status_snapshot();
        let cred = MemoryCredibility {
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
        };
        (cred, evicted)
    }

    /// Deterministic core for adaptive RSS watermark enforcement parameterized by
    /// `(rss_kb, total_mb, now_sec)`. Returns `true` only when cache/WAL trim executed.
    pub(crate) fn enforce_adaptive_memory_watermark_for(
        &self,
        rss_kb: u64,
        total_mb: u64,
        now_sec: u64,
    ) -> bool {
        let (soft_limit_kb, hard_limit_kb) = adaptive_memory_limits_for_mem_mb(total_mb);
        if rss_kb <= soft_limit_kb {
            return false;
        }
        let hard = rss_kb > hard_limit_kb;
        let cooldown = if hard {
            ADAPTIVE_HARD_WATERMARK_COOLDOWN_SEC
        } else {
            ADAPTIVE_SOFT_WATERMARK_COOLDOWN_SEC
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

    pub(super) fn sched_check_alerts(&self, wall_now: u64, mono_now: u64) -> usize {
        let cfg: AlertCfg =
            read_json_typed(&self.state_path("alert_cfg.json")).unwrap_or_default();
        if cfg.enabled == Some(false) {
            return 0;
        }
        let cooldown = cfg.cooldown_sec.unwrap_or(1800).max(60);
        let state_path = self.tmp_path("zora-alert-state.json");
        let mut st = read_json_object_fresh(&state_path);
        let mut fired = 0usize;

        let mut maybe_alert = |key: &str, msg: String| {
            let mut cool_map = self
                .alert_cooldown_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let last_mono = cool_map.get(key).copied().unwrap_or(0);
            if last_mono == 0 || mono_now.saturating_sub(last_mono) >= cooldown {
                append_evlog(&self.cfg.tmp_dir, "warn", "alert", &msg);
                cool_map.insert(key.to_string(), mono_now.max(1));
                st.insert(key.to_string(), json!(wall_now));
                fired += 1;
            }
        };

        let mem = read_meminfo();
        let mem_th = cfg.mem_pct.unwrap_or(90.0);
        if mem.total_kb > 0 && mem.pct >= mem_th {
            maybe_alert(
                "mem_high",
                format!("system memory usage {:.1}% >= {:.1}%", mem.pct, mem_th),
            );
        }

        let ct_cur = read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_count"))
            .unwrap_or(0);
        let ct_max =
            read_u64_file(Path::new("/proc/sys/net/netfilter/nf_conntrack_max")).unwrap_or(0);
        let ct_th = cfg.ct_pct.unwrap_or(85.0);
        if ct_max > 0 {
            let ct_pct = round1((ct_cur as f64) * 100.0 / (ct_max as f64));
            if ct_pct >= ct_th {
                maybe_alert(
                    "ct_high",
                    format!(
                        "conntrack table {:.1}% ({ct_cur}/{ct_max}) >= {:.1}%",
                        ct_pct, ct_th
                    ),
                );
            }
        }

        let temp_th = cfg.temp_c.unwrap_or(80.0);
        if let Some(temp) = read_temp_c() {
            if temp >= temp_th {
                maybe_alert(
                    "temp_high",
                    format!("CPU thermal {:.1}C >= {:.1}C", temp, temp_th),
                );
            }
        }

        if fired > 0 {
            let _ = write_json_atomic(&state_path, &Value::Object(st), 0o644);
        }
        fired
    }

    /// Flush dirty tmpfs datasets (`traffic_history`, `traffic_mins`, `wan_pulse`,
    /// `wan_pulse_mins`, `presence`, `dnshits`, `login.log`) to flash every 900s,
    /// and gzip-compressed ring logs (`dns_log`, `flow_log`) every 3600s (or immediately
    /// when `force == true` on graceful shutdown).
    pub(crate) async fn sched_flush_checkpoints(&self, force: bool) {
        if self.cfg.read_only {
            return;
        }
        let now = now_unix_secs();
        let mono_now = self.mono_secs();
        self.flush_dnshits_tmp_if_due_with_mono(now, mono_now, true);
        let pairs = [
            ("zora-traffic-hist.json", "traffic_history.json"),
            ("zora-traffic-mins.json", "traffic_mins.json"),
            ("zora-wan-pulse.json", "wan_pulse.json"),
            ("zora-wan-pulse-mins.json", "wan_pulse_mins.json"),
            ("zora-presence.json", "presence.json"),
            ("zora-dnshits.json", "dnshits.json"),
        ];
        let sqlite_only = self.sqlite_only_history();
        for (tmp_name, state_name) in pairs {
            if sqlite_only
                && matches!(
                    state_name,
                    "traffic_history.json" | "traffic_mins.json" | "presence.json"
                )
            {
                continue;
            }
            let tmp_p = self.tmp_path(tmp_name);
            let lock = state_file_lock(&tmp_p);
            let _guard = lock.lock().await;
            let mut doc = read_json_object_fresh(&tmp_p);
            if doc.is_empty() {
                continue;
            }
            let dirty = doc.get("dirty").and_then(|v| v.as_bool()).unwrap_or(false);
            let last_mono = self
                .ckpt_flush_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(state_name)
                .copied()
                .unwrap_or(0);
            if !dirty
                || (!force
                    && last_mono > 0
                    && mono_now.saturating_sub(last_mono) < FLASH_CHECKPOINT_SEC)
            {
                continue;
            }
            doc.insert("last_flush".to_string(), json!(now));
            doc.insert("dirty".to_string(), json!(false));
            let state_p = self.state_path(state_name);
            if write_json_atomic(&state_p, &Value::Object(doc.clone()), 0o644).is_ok() {
                let _ = write_json_atomic(&tmp_p, &Value::Object(doc), 0o644);
                self.cache.invalidate(&state_p);
                self.ckpt_flush_mono
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(state_name.to_string(), mono_now.max(1));
            }
        }
        self.flush_login_log_if_due_with_mono(now, mono_now, force);
        self.flush_ringlogs_gz_if_due(mono_now, force);
        self.flush_timeslice_archive_if_due_with_mono(now, mono_now, force);
        self.update_final_watch_at(now, mono_now, &[], force);
        if force {
            let mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            mring.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
            drop(mring);
            self.flush_live_traffic_snapshot();
        }
        self.flush_appstats_and_devapps_with_mono(now, mono_now, force);
        self.flush_history_db_async(now, mono_now, force).await;
        let _ = self.logs_bridge.flush_pending_async().await;
        let logs_prune_due = force || {
            let last_mono = self
                .ckpt_flush_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get("logs_db_prune")
                .copied()
                .unwrap_or(0);
            last_mono == 0 || mono_now.saturating_sub(last_mono) >= FLASH_CHECKPOINT_SEC
        };
        if logs_prune_due {
            let _ = self.logs_bridge.prune_and_vacuum_async(now as i64).await;
            self.ckpt_flush_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert("logs_db_prune".to_string(), mono_now.max(1));
        }
        if force {
            self.logs_bridge.checkpoint_truncate_async().await;
        }
    }

    /// Checkpoint `dns_log` and `flow_log` to gzip-compressed `<name>.jsonl.gz` on flash at
    /// most once per `RINGLOG_FLASH_CHECKPOINT_SEC` (3600s), or immediately when `force` is true.
    /// Always a no-op when `self.cfg.read_only` is true.
    pub(crate) fn flush_ringlogs_gz_if_due(&self, now: u64, force: bool) -> (bool, bool) {
        if self.cfg.read_only {
            return (false, false);
        }
        let dns_flushed = {
            let mut log = self.dns_log.lock().unwrap_or_else(|e| e.into_inner());
            match log.checkpoint_flash_gz_if_due(now, RINGLOG_FLASH_CHECKPOINT_SEC, force) {
                Ok(v) => v,
                Err(e) => {
                    warn!(error = %e, "dns_log gzip flash checkpoint failed");
                    false
                }
            }
        };
        let flow_flushed = {
            let mut log = self.flow_log.lock().unwrap_or_else(|e| e.into_inner());
            match log.checkpoint_flash_gz_if_due(now, RINGLOG_FLASH_CHECKPOINT_SEC, force) {
                Ok(v) => v,
                Err(e) => {
                    warn!(error = %e, "flow_log gzip flash checkpoint failed");
                    false
                }
            }
        };
        (dns_flushed, flow_flushed)
    }

    /// Flush aged 1-minute time-slice frames to daily multi-member gzip archive every 3600s
    /// (leaving [`ARCHIVE_HOT_RAM_FRAMES`] hot in RAM), immediately on safety-valve RAM growth
    /// (`ring.len() > ARCHIVE_HOT_RAM_FRAMES + 60`), or all sealed frames on graceful shutdown
    /// (`force == true`), evicting from RAM only after disk append succeeds.
    #[cfg(test)]
    pub(super) fn flush_timeslice_archive_if_due(&self, now: u64, force: bool) {
        self.flush_timeslice_archive_if_due_with_mono(now, now, force);
    }

    pub(super) fn flush_timeslice_archive_if_due_with_mono(
        &self,
        wall_now: u64,
        mono_now: u64,
        force: bool,
    ) {
        if self.cfg.read_only {
            return;
        }
        let pol = read_storage_policy(&self.cfg.state_dir);
        if pol.timeslice_archive_days == 0 {
            return;
        }
        let bsec = crate::state::normalize_timeslice_bucket_sec(pol.timeslice_bucket_sec);
        let hot_keep_frames = (3600 / bsec as usize).max(1);
        let safety_margin = hot_keep_frames;
        let (ring_len, ring_max) = {
            let mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            (mring.len(), mring.max_frames())
        };
        let safety_valve = ring_len > hot_keep_frames + safety_margin
            || (ring_len > hot_keep_frames
                && ring_max <= hot_keep_frames + safety_margin
                && ring_len >= ring_max.saturating_sub(2));
        let last = self.last_timeslice_archive_ts.load(Ordering::Relaxed);
        if !force
            && !safety_valve
            && last > 0
            && mono_now.saturating_sub(last) < TIMESLICE_ARCHIVE_FLUSH_SEC
        {
            return;
        }
        let pol = read_storage_policy_for_mem(
            &self.cfg.state_dir,
            self.mem_total_mb.load(Ordering::Relaxed),
        );
        let bsec = crate::state::normalize_timeslice_bucket_sec(pol.timeslice_bucket_sec);
        let hot_keep_frames = (3600 / bsec as usize).max(1);
        let keep_hot = if force { 0 } else { hot_keep_frames };
        let frames = {
            let mut mring = self
                .minute_slice_ring
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let min_cap = crate::timeslice::effective_minute_ring_cap_for_bucket(
                pol.timeslice_1m_hours as u32,
                pol.timeslice_archive_days as u32,
                bsec,
            );
            if mring.max_frames() < min_cap || mring.bucket_sec() != bsec {
                mring.set_config(min_cap, pol.timeslice_1m_max_flows as usize, bsec);
            }
            mring.peek_archivable(keep_hot)
        };
        let archive_dir = crate::timeslice::archive_dir_for(&self.cfg.state_dir);
        if let Some(last_ts) = frames.last().map(|f| f.ts) {
            match crate::timeslice::flush_archive_frames(
                &archive_dir,
                &frames,
                crate::timeslice::ARCHIVE_MIN_FREE_BYTES,
            ) {
                Ok(flushed) if flushed > 0 => {
                    let mut mring = self
                        .minute_slice_ring
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    mring.evict_through_ts(last_ts);
                    mring.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
                }
                Ok(_) => {}
                Err(e) => {
                    warn!(
                        dir = %archive_dir.display(),
                        error = %e,
                        frames = frames.len(),
                        "timeslice archive flush failed; keeping frames in hot RAM"
                    );
                    self.last_timeslice_archive_ts
                        .store(mono_now.max(1), Ordering::Relaxed);
                    return;
                }
            }
        }
        crate::timeslice::prune_archive_dir(&archive_dir, pol.timeslice_archive_days, wall_now);
        self.last_timeslice_archive_ts
            .store(mono_now.max(1), Ordering::Relaxed);
    }


    // =========================================================================
    // 5. feedrefreshdue — refresh at most 1 due feed (zero fw4/dnsmasq restarts)
    // =========================================================================
    pub(crate) async fn rpc_feedrefreshdue(&self) -> Value {
        if let Err(msg) = self.ensure_writable("feedrefreshdue") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let feat = self.load_features();
        if !self.feature_enabled(&feat, "feeds") {
            return json!({ "ok": true, "success": true, "running": true, "feed": Value::Null });
        }

        let now = now_unix_secs();
        let mono_now = self.mono_secs();
        let feeds_doc = read_json_object_fresh(&self.state_path("feeds.json"));
        let feeds = feeds_doc
            .get("feeds")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut due_id: Option<String> = None;
        let mut due_name = String::new();
        for fd in feeds {
            let enabled = fd.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
            let interval = val_u64(fd.get("interval"));
            let last = val_u64(fd.get("last"));
            let err_ts = val_u64(fd.get("last_err_ts"));
            let fid = fd
                .get("id")
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .or_else(|| v.as_u64().map(|n| n.to_string()))
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .unwrap_or_default();
            let err_mono = self
                .feed_err_backoff_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&fid)
                .copied()
                .unwrap_or(0);
            let in_backoff = if err_mono > 0 {
                mono_now.saturating_sub(err_mono) < FEED_ERR_BACKOFF_SEC
            } else {
                err_ts > 0 && now >= err_ts && now - err_ts < FEED_ERR_BACKOFF_SEC
            };
            // On RTC-less 1970 boot with a future 2026 `last`, treat feed as due once backoff allows.
            let elapsed_due = last == 0 || now < last || now - last >= interval;
            if enabled && interval > 0 && !in_backoff && elapsed_due && !fid.is_empty() {
                due_name = fd
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                due_id = Some(fid);
                break;
            }
        }

        let Some(fid) = due_id else {
            return json!({ "ok": true, "success": true, "running": true, "feed": Value::Null });
        };

        let res = self.rpc_feedrefresh(&json!({ "id": fid })).await;
        let ok = res.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
        json!({
            "ok": true,
            "success": true,
            "running": true,
            "feed": {
                "id": fid,
                "name": due_name,
                "ok": ok,
                "result": res,
            }
        })
    }

    // =========================================================================
    // 6. ouienrich — rate-limited OUI vendor enrichment (max 2 lookups/call)
    // =========================================================================
    pub(crate) async fn rpc_ouienrich(&self) -> Value {
        if let Err(msg) = self.ensure_writable("ouienrich") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let cache_path = self.state_path("oui_cache.json");
        let mut cache = read_json_object_fresh(&cache_path);

        let mut macs: Vec<String> = Vec::new();
        for a in read_arp_entries(&self.cfg.arp_path) {
            macs.push(a.mac);
        }
        for l in read_dhcp_leases(&self.cfg.leases_path) {
            macs.push(l.mac);
        }
        macs.sort();
        macs.dedup();

        let mut seen_prefix = HashSet::new();
        let mut done = 0usize;
        const MAX_LOOKUPS: usize = 2;
        const OUI_TTL_SECS: u64 = 7 * 86400;

        for mac in macs {
            if done >= MAX_LOOKUPS {
                break;
            }
            if is_locally_administered_mac(&mac) || mac.len() < 8 {
                continue;
            }
            let prefix = &mac[..8];
            if !seen_prefix.insert(prefix.to_string()) {
                continue;
            }
            let fresh = cache
                .get(prefix)
                .and_then(|v| v.get("t"))
                .and_then(|v| v.as_u64())
                .map(|t| now.saturating_sub(t) <= OUI_TTL_SECS)
                .unwrap_or(false);
            if fresh {
                continue;
            }

            let encoded = prefix.replace(':', "%3A");
            let url = format!("https://api.macvendors.com/{encoded}");
            if validate_external_url(&url).is_err() {
                continue;
            }
            let vendor = match run_cmd_bounded("curl", &["-fsS", "-m", "5", &url], 7).await {
                Ok((0, out, _)) => {
                    let s = out.trim();
                    if s.is_empty()
                        || s.len() > 128
                        || s.contains("errors")
                        || s.contains("Too Many")
                    {
                        None
                    } else {
                        Some(s.to_string())
                    }
                }
                _ => None,
            };
            cache.insert(
                prefix.to_string(),
                match vendor {
                    Some(v) => json!({ "v": v, "t": now }),
                    None => json!({ "t": now }),
                },
            );
            done += 1;
        }

        if done > 0 {
            let _ = write_json_atomic(&cache_path, &Value::Object(cache), 0o644);
            self.invalidate_path(&cache_path);
        }

        json!({
            "ok": true,
            "success": true,
            "running": true,
            "oui_lookups": done,
        })
    }

    // =========================================================================
    // 7. logevent — auth log append + brute-force tracking (trusted-proxy safe)
    // =========================================================================
    pub(crate) fn rpc_logevent(&self, params: &Value) -> Value {
        self.logevent_inner(params, true)
    }

    pub(crate) fn logevent_inner(&self, params: &Value, allow_private_ban: bool) -> Value {
        if let Err(msg) = self.ensure_writable("logevent") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let epoch = param_i64(params, "epoch")
            .filter(|&v| v > 0)
            .map(|v| v as u64)
            .unwrap_or(now);
        let kind = sanitize_pipe_field(&param_str(params, "kind", ""));
        let result = sanitize_pipe_field(&param_str(params, "result", ""));
        let ip_raw = param_str(params, "ip", "");
        let ip_trimmed = ip_raw.trim();
        let user = sanitize_pipe_field(&param_str(params, "user", ""));
        let detail = sanitize_pipe_field(&param_str(params, "detail", ""));

        if ip_trimmed.is_empty() {
            return json!({ "success": false, "running": true, "error": "ip required" });
        }
        let Some(parsed_ip) = parse_canonical_ip(ip_trimmed) else {
            return json!({ "success": false, "running": true, "error": "invalid ip" });
        };
        let ip = parsed_ip.to_string();

        if let Err(e) = self.sched_append_login_log(epoch, &kind, &result, &ip, &user, &detail) {
            return json!({ "success": false, "running": true, "error": e });
        }

        let level = if result == "failure" { "warn" } else { "info" };
        let msg = if detail.is_empty() {
            format!("{kind} {result} user={user} ip={ip}")
        } else {
            format!("{kind} {result} user={user} ip={ip} ({detail})")
        };
        append_evlog(&self.cfg.tmp_dir, level, "auth", &msg);

        // Brute-force threshold tracking on failures, with strict trusted-proxy exemption.
        // The in-process `logread -f` watcher passes `allow_private_ban = false` so LAN/private
        // clients are logged without risking self-lockout, while trusted proxies are NEVER banned.
        let mut auto_banned = false;
        let mut trusted_proxy_exempt = false;
        let mut failure_count = 0usize;

        if result == "failure" {
            if self.sched_is_trusted_proxy(&ip) {
                trusted_proxy_exempt = true;
            } else if !is_loopback_ip(&ip)
                && (allow_private_ban || !is_private_or_special_ip(&ip))
            {
                let (banned, cnt) =
                    self.sched_track_bruteforce_with_mono(now, self.mono_secs(), &ip, &kind, &detail);
                auto_banned = banned;
                failure_count = cnt;
            }
        }

        json!({
            "success": true,
            "running": true,
            "auto_banned": auto_banned,
            "trusted_proxy_exempt": trusted_proxy_exempt,
            "failure_count": failure_count,
        })
    }

    pub(crate) async fn handle_logread_event(&self, ev: &ParsedLogEvent) -> Value {
        let res = self
            .logevent_inner_async(
                &json!({
                    "epoch": now_unix_secs(),
                    "kind": ev.kind,
                    "result": ev.result,
                    "ip": ev.ip,
                    "user": ev.user,
                    "detail": ev.detail,
                }),
                false,
            )
            .await;
        if res.get("auto_banned").and_then(Value::as_bool) == Some(true) {
            if let Err(err) = self.reconcile_zora_block().await {
                warn!(ip = %ev.ip, error = %err, "auto-ban nftables sync failed");
            }
        }
        res
    }

    async fn logevent_inner_async(&self, params: &Value, allow_private_ban: bool) -> Value {
        if let Err(msg) = self.ensure_writable("logevent") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let now = now_unix_secs();
        let epoch = param_i64(params, "epoch")
            .filter(|&v| v > 0)
            .map(|v| v as u64)
            .unwrap_or(now);
        let kind = sanitize_pipe_field(&param_str(params, "kind", ""));
        let result = sanitize_pipe_field(&param_str(params, "result", ""));
        let ip_raw = param_str(params, "ip", "");
        let ip_trimmed = ip_raw.trim();
        let user = sanitize_pipe_field(&param_str(params, "user", ""));
        let detail = sanitize_pipe_field(&param_str(params, "detail", ""));

        if ip_trimmed.is_empty() {
            return json!({ "success": false, "running": true, "error": "ip required" });
        }
        let Some(parsed_ip) = parse_canonical_ip(ip_trimmed) else {
            return json!({ "success": false, "running": true, "error": "invalid ip" });
        };
        let ip = parsed_ip.to_string();

        if let Err(e) = self.sched_append_login_log(epoch, &kind, &result, &ip, &user, &detail) {
            return json!({ "success": false, "running": true, "error": e });
        }

        let level = if result == "failure" { "warn" } else { "info" };
        let msg = if detail.is_empty() {
            format!("{kind} {result} user={user} ip={ip}")
        } else {
            format!("{kind} {result} user={user} ip={ip} ({detail})")
        };
        append_evlog(&self.cfg.tmp_dir, level, "auth", &msg);

        let mut auto_banned = false;
        let mut trusted_proxy_exempt = false;
        let mut failure_count = 0usize;

        if result == "failure" {
            if self.sched_is_trusted_proxy(&ip) {
                trusted_proxy_exempt = true;
            } else if !is_loopback_ip(&ip)
                && (allow_private_ban || !is_private_or_special_ip(&ip))
            {
                let (banned, cnt) = self
                    .sched_track_bruteforce_with_mono_async(
                        now,
                        self.mono_secs(),
                        &ip,
                        &kind,
                        &detail,
                    )
                    .await;
                auto_banned = banned;
                failure_count = cnt;
            }
        }

        json!({
            "success": true,
            "running": true,
            "auto_banned": auto_banned,
            "trusted_proxy_exempt": trusted_proxy_exempt,
            "failure_count": failure_count,
        })
    }

    /// Inspect `autodirect.json` and spawn `/usr/sbin/zora-autodirect run` non-blocking once
    /// per day when `enabled == true` and `run_hour` matches the current local hour.
    /// Runs the built-in L1 Rust `AutoDirectEngine` in-process via `spawn_blocking`
    /// (zero shell/jq/curl fork!).
    pub(crate) fn sched_maybe_run_autodirect(&self, now: u64) -> bool {
        if self.cfg.read_only {
            return false;
        }
        let ad_cfg = read_json_object_fresh(&self.state_path("autodirect.json"));
        if ad_cfg.get("enabled").and_then(Value::as_bool) != Some(true) {
            return false;
        }
        let run_hour = ad_cfg
            .get("run_hour")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .filter(|&h| h <= 23)
            .unwrap_or(2) as u32;
        let (y, m, d, now_hour, _) = local_tm(now as i64);
        if now_hour != run_hour {
            return false;
        }
        let today = format!("{y:04}-{m:02}-{d:02}");
        if ad_cfg.get("last_run_day").and_then(Value::as_str) == Some(today.as_str()) {
            return false;
        }
        let lastday_path = self.tmp_path("zora-autodirect-lastday");
        if read_string_bounded(&lastday_path, 64)
            .map(|s| s.trim().to_string())
            .as_deref()
            == Some(today.as_str())
        {
            return false;
        }
        if self
            .autodirect_inflight
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }
        let _ = write_text_atomic(&lastday_path, &format!("{today}\n"), 0o644);
        let inflight = Arc::clone(&self.autodirect_inflight);
        let state_dir = self.cfg.state_dir.clone();
        let tmp_dir = self.cfg.tmp_dir.clone();
        let logs_bridge = Arc::clone(&self.logs_bridge);
        tokio::spawn(async move {
            let _guard = AtomicFlagReset(inflight);
            let engine = crate::autodirect_l1::AutoDirectEngine::new(state_dir, tmp_dir.clone());
            match tokio::task::spawn_blocking(move || engine.run_batch(false)).await {
                Ok(Ok(_)) => {
                    append_evlog(
                        &tmp_dir,
                        "info",
                        "autodirect",
                        "scheduled zora.autodirect (L1) run completed",
                    );
                    logs_bridge.enqueue_evlog(
                        now_unix_secs(),
                        "info",
                        "autodirect",
                        "",
                        "scheduled zora.autodirect (L1) run completed",
                        "{}",
                    );
                }
                Ok(Err(e)) => warn!(error = %e, "scheduled zora.autodirect (L1) run failed"),
                Err(e) => warn!(error = %e, "scheduled zora.autodirect (L1) task join failed"),
            }
        });
        true
    }

    #[cfg(test)]
    pub(crate) fn sched_maybe_run_autodirect_with_bin(&self, now: u64, bin_path: &Path) -> bool {
        if self.cfg.read_only || !bin_path.is_file() {
            return false;
        }
        let is_exec = fs::metadata(bin_path)
            .map(|m| (m.permissions().mode() & 0o111) != 0)
            .unwrap_or(false);
        if !is_exec {
            return false;
        }

        let ad_cfg = read_json_object_fresh(&self.state_path("autodirect.json"));
        if ad_cfg.get("enabled").and_then(Value::as_bool) != Some(true) {
            return false;
        }
        let run_hour = ad_cfg
            .get("run_hour")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .filter(|&h| h <= 23)
            .unwrap_or(2) as u32;

        let (y, m, d, now_hour, _) = local_tm(now as i64);
        if now_hour != run_hour {
            return false;
        }

        let today = format!("{y:04}-{m:02}-{d:02}");
        if ad_cfg.get("last_run_day").and_then(Value::as_str) == Some(today.as_str()) {
            return false;
        }
        let lastday_path = self.tmp_path("zora-autodirect-lastday");
        if read_string_bounded(&lastday_path, 64)
            .map(|s| s.trim().to_string())
            .as_deref()
            == Some(today.as_str())
        {
            return false;
        }

        if self
            .autodirect_inflight
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }

        let _ = write_text_atomic(&lastday_path, &format!("{today}\n"), 0o644);
        let bin_owned = bin_path.to_path_buf();
        let inflight = Arc::clone(&self.autodirect_inflight);
        let tmp_dir = self.cfg.tmp_dir.clone();
        tokio::spawn(async move {
            let _guard = AtomicFlagReset(inflight);
            match TokioCommand::new(&bin_owned)
                .arg("run")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .status()
                .await
            {
                Ok(st) if st.success() => {
                    append_evlog(
                        &tmp_dir,
                        "info",
                        "autodirect",
                        "scheduled zora-autodirect run completed",
                    );
                }
                Ok(st) => {
                    warn!(
                        code = ?st.code(),
                        "scheduled zora-autodirect run exited non-zero"
                    );
                }
                Err(err) => {
                    warn!(error = %err, "failed to spawn scheduled zora-autodirect run");
                }
            }
        });
        true
    }

    fn sched_is_trusted_proxy(&self, ip: &str) -> bool {
        let proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        is_trusted_proxy_target(ip, &proxies)
    }

    fn sched_append_login_log(
        &self,
        epoch: u64,
        kind: &str,
        result: &str,
        ip: &str,
        user: &str,
        detail: &str,
    ) -> Result<(), String> {
        if self.cfg.read_only {
            return Err("read-only mode".to_string());
        }
        fs::create_dir_all(&self.cfg.tmp_dir)
            .map_err(|e| format!("cannot create tmp dir: {e}"))?;
        let tmp_log = self.tmp_path("zora-login.log");
        let flash_log = self.state_path("login.log");
        if !tmp_log.exists() && flash_log.is_file() {
            // Hydrate hot tmpfs buffer from flash checkpoint before the first write so
            // zora-login.log is always a superset of recent login history.
            if let Ok(mut existing) = fs::read_to_string(&flash_log) {
                if !existing.is_empty() && !existing.ends_with('\n') {
                    existing.push('\n');
                }
                let _ = write_text_atomic(&tmp_log, &existing, 0o644);
            }
        }
        {
            let mut f = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&tmp_log)
                .map_err(|e| format!("cannot write log: {e}"))?;
            writeln!(f, "{epoch}|{kind}|{result}|{ip}|{user}|{detail}")
                .map_err(|e| format!("cannot write log: {e}"))?;
            let _ = fs::set_permissions(&tmp_log, fs::Permissions::from_mode(0o644));
        }

        let pol = read_storage_policy(&self.cfg.state_dir);
        let max_bytes = (pol.log_max_kb as usize).saturating_mul(1024);
        let trim_trigger = max_bytes.saturating_add(max_bytes / 6);
        let size = fs::metadata(&tmp_log).map(|m| m.len() as usize).unwrap_or(0);
        if size > trim_trigger || size > (LOGIN_LOG_MAX_LINES + 500) * 32 {
            if let Ok(file) = fs::File::open(&tmp_log) {
                let reader = BufReader::new(file);
                let lines: Vec<String> = reader
                    .lines()
                    .map_while(Result::ok)
                    .filter(|l| !l.is_empty())
                    .collect();
                if lines.len() > LOGIN_LOG_MAX_LINES + 500 || size > trim_trigger {
                    let kept = trim_lines_to_limits(lines, LOGIN_LOG_MAX_LINES, max_bytes);
                    let mut out = kept.join("\n");
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    let _ = write_text_atomic(&tmp_log, &out, 0o644);
                }
            }
        }

        let ckpt_path = self.tmp_path("zora-login-ckpt.json");
        let mut ckpt = read_json_object_fresh(&ckpt_path);
        let prev_flush = val_u64(ckpt.get("last_flush"));
        let last_flush = if prev_flush > 0 {
            prev_flush
        } else {
            now_unix_secs()
        };
        ckpt.insert("dirty".to_string(), json!(true));
        ckpt.insert("last_flush".to_string(), json!(last_flush));
        let _ = write_json_atomic(&ckpt_path, &Value::Object(ckpt), 0o644);
        Ok(())
    }

    /// Checkpoint hot tmpfs `zora-login.log` to flash `login.log` when dirty and either
    /// `force == true` (shutdown) or `>= FLASH_CHECKPOINT_SEC` (900s) have elapsed.
    #[cfg(test)]
    pub(crate) fn flush_login_log_if_due(&self, now: u64, force: bool) -> bool {
        self.flush_login_log_if_due_with_mono(now, now, force)
    }

    pub(crate) fn flush_login_log_if_due_with_mono(
        &self,
        wall_now: u64,
        mono_now: u64,
        force: bool,
    ) -> bool {
        if self.cfg.read_only {
            return false;
        }
        let tmp_log = self.tmp_path("zora-login.log");
        if !tmp_log.is_file() {
            return false;
        }
        let ckpt_path = self.tmp_path("zora-login-ckpt.json");
        let mut ckpt = read_json_object_fresh(&ckpt_path);
        let dirty = ckpt.get("dirty").and_then(|v| v.as_bool()).unwrap_or(false);
        let prev_mono = self.last_login_log_ckpt_mono.load(Ordering::Acquire);
        let due = if prev_mono > 0 {
            mono_now.saturating_sub(prev_mono) >= FLASH_CHECKPOINT_SEC
        } else {
            let last_flush = val_u64(ckpt.get("last_flush"));
            last_flush == 0 || wall_now.saturating_sub(last_flush) >= FLASH_CHECKPOINT_SEC
        };
        if !dirty || (!force && !due) {
            return false;
        }
        let Ok(content) = fs::read_to_string(&tmp_log) else {
            return false;
        };
        if fs::create_dir_all(&self.cfg.state_dir).is_err() {
            return false;
        }
        let flash_log = self.state_path("login.log");
        if write_text_atomic(&flash_log, &content, 0o644).is_err() {
            return false;
        }
        self.last_login_log_ckpt_mono
            .store(mono_now.max(1), Ordering::Release);
        ckpt.insert("dirty".to_string(), json!(false));
        ckpt.insert("last_flush".to_string(), json!(wall_now));
        let _ = write_json_atomic(&ckpt_path, &Value::Object(ckpt), 0o644);
        true
    }

    fn record_bruteforce_hit_and_check(
        &self,
        mono_now: u64,
        ip: &str,
        kind: &str,
    ) -> Option<(usize, Option<u64>)> {
        let cfg: AutoBanCfg =
            read_json_typed(&self.state_path("auto.json")).unwrap_or_default();
        if cfg.enabled == Some(false) {
            return None;
        }
        let kind_enabled = match kind {
            "ssh_password" => cfg.ssh_password.unwrap_or(true),
            "ssh_user" => cfg.ssh_user.unwrap_or(true),
            "web_auth" => cfg.web_auth.unwrap_or(true),
            _ => true,
        };
        if !kind_enabled {
            return None;
        }

        let threshold = cfg.threshold.unwrap_or(5).max(1) as usize;
        let window = cfg.window.unwrap_or(600).max(10);
        let ttl = cfg.ttl.unwrap_or(86400);
        let mono_cutoff = mono_now.saturating_sub(window);

        let count = {
            let mut hits = self
                .bruteforce_hits_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            while hits.front().is_some_and(|(ts, _)| *ts < mono_cutoff) {
                hits.pop_front();
            }
            hits.push_back((mono_now.max(1), ip.to_string()));
            while hits.len() > HIT_BUF_MAX_LINES {
                hits.pop_front();
            }
            hits.iter().filter(|(_, h_ip)| same_ip(h_ip, ip)).count()
        };
        if count < threshold {
            return Some((count, None));
        }
        Some((count, Some(ttl)))
    }

    fn commit_bruteforce_ban_locked(&self, ipstate_path: &Path, ban: BruteforceBan<'_>) {
        let BruteforceBan {
            now,
            mono_now,
            ip,
            kind,
            detail,
            count,
            ttl,
        } = ban;
        let mut ipstate = read_json_object_fresh(ipstate_path);
        let already_manual = ipstate
            .get(ip)
            .and_then(|v| v.get("source"))
            .and_then(|v| v.as_str())
            == Some("manual");
        if !already_manual {
            let reason = if kind.starts_with("ssh") {
                "ssh"
            } else if kind.starts_with("web") {
                "web"
            } else {
                "auto"
            };
            let note = format!("auto: {count} {kind} failures");
            let mut meta = Map::new();
            meta.insert("since".to_string(), json!(now));
            if ttl > 0 {
                meta.insert("expires".to_string(), json!(now.saturating_add(ttl)));
                self.temp_ban_mono_until
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(format!("ip:{ip}"), mono_now.saturating_add(ttl));
            }
            meta.insert("source".to_string(), json!("auto"));
            meta.insert("reason".to_string(), json!(reason));
            meta.insert("note".to_string(), json!(note));
            if !detail.is_empty() {
                let ev: String = detail.chars().take(200).collect();
                meta.insert("evidence".to_string(), json!(ev));
            }
            ipstate.insert(ip.to_string(), Value::Object(meta));
            if write_json_atomic(ipstate_path, &Value::Object(ipstate), 0o644).is_ok() {
                self.invalidate_path(ipstate_path);
            }
            append_evlog(
                &self.cfg.tmp_dir,
                "warn",
                "autoban",
                &format!("auto-banned {ip} after {count} {kind} failures"),
            );
            self.audit_block("ip_auto_ban", "-", Some(ip), &note);
        }

        // Clear hits for this IP after auto-ban
        {
            let mut hits = self
                .bruteforce_hits_mono
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            hits.retain(|(_, h_ip)| !same_ip(h_ip, ip));
        }
    }

    async fn sched_track_bruteforce_with_mono_async(
        &self,
        now: u64,
        mono_now: u64,
        ip: &str,
        kind: &str,
        detail: &str,
    ) -> (bool, usize) {
        let Some((count, ttl_opt)) = self.record_bruteforce_hit_and_check(mono_now, ip, kind)
        else {
            return (false, 0);
        };
        let Some(ttl) = ttl_opt else {
            return (false, count);
        };
        if self.sched_is_trusted_proxy(ip) {
            return (false, 0);
        }
        let ipstate_path = self.state_path("blocked_ips.json");
        let lock = state_file_lock(&ipstate_path);
        let _guard = lock.lock().await;
        self.commit_bruteforce_ban_locked(
            &ipstate_path,
            BruteforceBan {
                now,
                mono_now,
                ip,
                kind,
                detail,
                count,
                ttl,
            },
        );
        (true, count)
    }

    pub(super) fn sched_track_bruteforce_with_mono(
        &self,
        now: u64,
        mono_now: u64,
        ip: &str,
        kind: &str,
        detail: &str,
    ) -> (bool, usize) {
        let Some((count, ttl_opt)) = self.record_bruteforce_hit_and_check(mono_now, ip, kind)
        else {
            return (false, 0);
        };
        let Some(ttl) = ttl_opt else {
            return (false, count);
        };
        // Re-verify trusted proxy right before committing ban (defense in depth).
        if self.sched_is_trusted_proxy(ip) {
            return (false, 0);
        }

        let ipstate_path = self.state_path("blocked_ips.json");
        let lock = state_file_lock(&ipstate_path);
        let _guard = lock_state_file_sync(&lock);
        self.commit_bruteforce_ban_locked(
            &ipstate_path,
            BruteforceBan {
                now,
                mono_now,
                ip,
                kind,
                detail,
                count,
                ttl,
            },
        );
        (true, count)
    }

    // =========================================================================
    // 8. ensure_dnsmasq — reconcile domain files (0644) + SIGHUP (never restart)
    // =========================================================================
    pub(crate) async fn rpc_ensure_dnsmasq(&self) -> Value {
        if let Err(msg) = self.ensure_writable("ensure_dnsmasq") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let _ = self.reconcile_dnsmasq_domains().await;

        let hosts_path = self.state_path("domainblock.hosts");
        let _ = fs::remove_file(&hosts_path);
        let servers_path = self.state_path("domainblock.servers");
        if !servers_path.exists() {
            let _ = write_text_atomic(&servers_path, "", 0o644);
        } else {
            // Enforce 0o644 so non-root dnsmasq can always read the servers-file.
            let _ = fs::set_permissions(&servers_path, fs::Permissions::from_mode(0o644));
        }

        let servers_s = servers_path.to_string_lossy().to_string();
        let (serversfile_ok, conflict) =
            inspect_uci_dhcp_dnsmasq(&self.cfg.dhcp_uci_path, &servers_s);

        // Only signal host dnsmasq when operating against the real system /etc/config.
        // NEVER run `/etc/init.d/dnsmasq restart` here — SIGHUP reloads cleanly without LAN outage.
        let reloaded = if self.cfg.uci_dir == Path::new("/etc/config") {
            sighup_dnsmasq()
        } else {
            false
        };

        json!({
            "success": true,
            "running": true,
            "restarted": false,
            "reloaded": reloaded,
            "serversfile_configured": serversfile_ok,
            "serversfile_conflict": conflict,
            "servers_file": servers_s,
        })
    }

    // =========================================================================
    // 9. probe — synthetic end-to-end login log probe + clean restoration
    // =========================================================================
    pub(crate) async fn rpc_probe(&self) -> Value {
        if let Err(msg) = self.ensure_writable("probe") {
            return json!({ "success": false, "running": true, "error": msg });
        }

        let start = Instant::now();
        let tmp_log = self.tmp_path("zora-login.log");
        let flash_log = self.state_path("login.log");
        let ckpt_path = self.tmp_path("zora-login-ckpt.json");
        let prev_ckpt = read_json_object_fresh(&ckpt_path);
        let prev_dirty = prev_ckpt
            .get("dirty")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let before_src = if tmp_log.exists() {
            &tmp_log
        } else {
            &flash_log
        };
        let before_lines = read_string_bounded(before_src, 2 * 1024 * 1024)
            .map(|s| s.lines().filter(|l| !l.is_empty()).count())
            .unwrap_or(0);

        let now = now_unix_secs();
        let res = self.rpc_logevent(&json!({
            "epoch": now,
            "kind": "web",
            "result": "success",
            "ip": PROBE_SYNTHETIC_IP,
            "user": "probe",
            "detail": "synthetic self-probe",
        }));
        let write_ok = res.get("success").and_then(|v| v.as_bool()).unwrap_or(false);

        let after_raw = read_string_bounded(&tmp_log, 2 * 1024 * 1024).unwrap_or_default();
        let after_lines: Vec<&str> = after_raw.lines().filter(|l| !l.is_empty()).collect();
        let found = write_ok
            && after_lines.len() > before_lines
            && after_lines.iter().any(|l| l.contains(PROBE_SYNTHETIC_IP));

        let mut cleaned = false;
        if found {
            let kept: Vec<&str> = after_lines
                .into_iter()
                .filter(|l| !l.contains(PROBE_SYNTHETIC_IP))
                .collect();
            let mut restored = kept.join("\n");
            if !restored.is_empty() {
                restored.push('\n');
            }
            cleaned = write_text_atomic(&tmp_log, &restored, 0o644).is_ok();
            if cleaned && !prev_dirty {
                let mut ckpt = read_json_object_fresh(&ckpt_path);
                ckpt.insert("dirty".to_string(), json!(false));
                let _ = write_json_atomic(&ckpt_path, &Value::Object(ckpt), 0o644);
            }
        }

        json!({
            "success": true,
            "running": true,
            "ok": found,
            "ip": PROBE_SYNTHETIC_IP,
            "elapsed_ms": start.elapsed().as_millis() as u64,
            "cleaned": cleaned,
        })
    }

    // =========================================================================
    // 10. exportfile — permanently disabled for security (use exportconfig)
    // =========================================================================
    pub(crate) fn rpc_exportfile(&self) -> Value {
        json!({
            "success": false,
            "running": true,
            "error": "exportfile is disabled for security; use exportconfig over authenticated ubus",
        })
    }
}
