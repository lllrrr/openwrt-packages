//! Supervised `logread -f` watcher and Tokio background scheduler loops.

use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader as TokioBufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::{interval_at, timeout, Duration, Instant as TokioInstant, MissedTickBehavior};
use tracing::{debug, info, warn};

use crate::rpc::ZoraDispatcher;
use crate::state::now_unix_secs;

use super::parsers::{parse_dnsmasq_query_line, parse_logread_line};
use super::AtomicFlagReset;

const WALLPAPER_REFRESH_SECS: u64 = 21_600;
const LOGREAD_RESPAWN_BACKOFF_SECS: u64 = 3;

/// Spawn a supervised `logread -f` child process that feeds LuCI/Dropbear/OpenSSH
/// auth events into `ZoraDispatcher::handle_logread_event`.
fn spawn_logread_watcher(
    dispatcher: Arc<ZoraDispatcher>,
    shutdown: watch::Receiver<bool>,
) -> JoinHandle<()> {
    spawn_logread_watcher_with_cmd(
        dispatcher,
        shutdown,
        "logread".to_string(),
        vec!["-f".to_string()],
    )
}

pub(super) fn spawn_logread_watcher_with_cmd(
    dispatcher: Arc<ZoraDispatcher>,
    mut shutdown: watch::Receiver<bool>,
    program: String,
    args: Vec<String>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let alive_flag = Arc::clone(&dispatcher.logread_alive);
        alive_flag.store(false, Ordering::Release);
        let _exit_guard = AtomicFlagReset(Arc::clone(&alive_flag));

        loop {
            if *shutdown.borrow() {
                break;
            }

            let mut child = match TokioCommand::new(&program)
                .args(&args)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn()
            {
                Ok(c) => c,
                Err(err) => {
                    alive_flag.store(false, Ordering::Release);
                    debug!(program = %program, error = %err, "logread watcher spawn failed; retrying in 3s");
                    tokio::select! {
                        biased;
                        res = shutdown.changed() => {
                            if res.is_err() || *shutdown.borrow() {
                                break;
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_secs(LOGREAD_RESPAWN_BACKOFF_SECS)) => {}
                    }
                    continue;
                }
            };

            let Some(stdout) = child.stdout.take() else {
                let _ = child.start_kill();
                let _ = timeout(Duration::from_millis(50), child.wait()).await;
                alive_flag.store(false, Ordering::Release);
                continue;
            };

            alive_flag.store(true, Ordering::Release);
            let mut lines = TokioBufReader::new(stdout).lines();
            let mut stopping = false;

            loop {
                tokio::select! {
                    biased;
                    res = shutdown.changed() => {
                        if res.is_err() || *shutdown.borrow() {
                            stopping = true;
                            break;
                        }
                    }
                    line_res = lines.next_line() => {
                        match line_res {
                            Ok(Some(line)) => {
                                if let Some(ev) = parse_logread_line(&line) {
                                    let _ = dispatcher.handle_logread_event(&ev).await;
                                } else if let Some(dq) = parse_dnsmasq_query_line(&line) {
                                    dispatcher.handle_dnsmasq_query(&dq);
                                } else {
                                    dispatcher.handle_dnsmasq_reply_line(&line);
                                }
                            }
                            Ok(None) => {
                                break;
                            }
                            Err(err) => {
                                debug!(error = %err, "logread stdout read error");
                                break;
                            }
                        }
                    }
                }
            }

            alive_flag.store(false, Ordering::Release);
            let _ = child.start_kill();
            let _ = timeout(Duration::from_millis(50), child.wait()).await;

            if stopping || *shutdown.borrow() {
                break;
            }

            tokio::select! {
                biased;
                res = shutdown.changed() => {
                    if res.is_err() || *shutdown.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(LOGREAD_RESPAWN_BACKOFF_SECS)) => {}
            }
        }

        debug!("logread watcher stopped cleanly");
    })
}

/// Spawn the in-process Tokio background scheduler loop for `zorad`.
///
/// - When `dispatcher.cfg.read_only` is `true` (`--read-only` shadow mode), stays 100% passive
///   and never writes timer artifacts or WAL files, exiting
///   immediately on `shutdown` with zero filesystem writes.
/// - When writable, runs boot-time `sync` + `schedeval`, a supervised `logread -f` brute-force
///   watcher, 1s base ticker that runs `honkpoll` every 1s while a 1s live viewer is
///   active and every 2s when idle, 10s (`qosrefresh`), 15s (`wanpulsesample` + presence),
///   55s (`tick` + scheduled `zora-autodirect run`), and startup+6h (`wallpaperrefresh`),
///   stopping cleanly in < 100ms on `shutdown` and running the final zero-loss WAL + dirty state
///   checkpoint.
pub fn spawn_background_schedulers(
    dispatcher: Arc<ZoraDispatcher>,
    mut shutdown: watch::Receiver<bool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        if dispatcher.cfg.read_only {
            dispatcher.scheduler_running.store(false, Ordering::Release);
            dispatcher.logread_alive.store(false, Ordering::Release);
            dispatcher.dns_fallback_active.store(false, Ordering::Release);
            info!("background schedulers passive in --read-only shadow mode");
            if !*shutdown.borrow() {
                loop {
                    if shutdown.changed().await.is_err() || *shutdown.borrow() {
                        break;
                    }
                }
            }
            debug!("readonly scheduler shutdown complete");
            return;
        }

        info!("starting in-process Tokio background schedulers (1s base / 2s idle honkpoll + 10s/15s/55s/6h + logread)");
        dispatcher.scheduler_running.store(true, Ordering::Release);
        let _sched_guard = AtomicFlagReset(Arc::clone(&dispatcher.scheduler_running));

        let boot_tick_lock = Arc::new(tokio::sync::Mutex::new(()));
        let (boot_handle, logread_handle, dns_fallback_handle) = if !*shutdown.borrow() {
            // One-shot boot-time sync + schedeval + L2 module auto-start (never blocks startup or shutdown).
            let boot_disp = Arc::clone(&dispatcher);
            let boot_sd = shutdown.clone();
            let boot_lock = Arc::clone(&boot_tick_lock);
            let boot_h = tokio::spawn(async move {
                {
                    let _boot_guard = boot_lock.lock().await;
                    if *boot_sd.borrow() {
                        return;
                    }
                    let sync_res = boot_disp.rpc_sync().await;
                    if sync_res.get("success").and_then(Value::as_bool) != Some(true) {
                        warn!(result = %sync_res, "boot-time sync failed");
                    }
                    if *boot_sd.borrow() {
                        return;
                    }
                    let sched_res = boot_disp.rpc_schedeval().await;
                    if sched_res.get("success").and_then(Value::as_bool) != Some(true) {
                        warn!(result = %sched_res, "boot-time schedeval failed");
                    }
                }
                if !*boot_sd.borrow() {
                    boot_disp.module_broker.start_enabled_l2_modules().await;
                }
            });

            // Supervised in-process `logread -f` brute-force + dnsmasq watcher
            let lr_h = spawn_logread_watcher(Arc::clone(&dispatcher), shutdown.clone());
            // Pure-Rust non-eBPF passive DNS fallback (AF_PACKET cBPF UDP/53) for Linux 5.15 / --no-ebpf
            let dns_h = if dispatcher.cfg.run_nft_selfcheck
                && !dispatcher.ebpf.is_active()
                && dispatcher.feature_enabled(&dispatcher.load_features(), "dns_learn")
            {
                let dns_feature_disp = Arc::clone(&dispatcher);
                let dns_should_capture: Arc<dyn Fn() -> bool + Send + Sync> =
                    Arc::new(move || {
                        let feat = dns_feature_disp.load_features();
                        dns_feature_disp.feature_enabled(&feat, "dns_learn")
                    });
                crate::dns_fallback::spawn_af_packet_dns_fallback_checked(
                    Arc::clone(&dispatcher.ebpf),
                    Arc::clone(&dispatcher.dns_fallback_active),
                    shutdown.clone(),
                    Some(dns_should_capture),
                )
            } else {
                None
            };
            (Some(boot_h), Some(lr_h), dns_h)
        } else {
            (None, None, None)
        };

        let iv15_inflight = Arc::new(AtomicBool::new(false));
        let iv55_inflight = Arc::new(AtomicBool::new(false));
        let wp_inflight = Arc::new(AtomicBool::new(false));
        let mut iv15_handle: Option<JoinHandle<()>> = None;
        let mut iv55_handle: Option<JoinHandle<()>> = None;
        let now_t = TokioInstant::now();
        let mut iv_1s = interval_at(now_t + Duration::from_secs(1), Duration::from_secs(1));
        let mut iv_10s = interval_at(now_t + Duration::from_secs(10), Duration::from_secs(10));
        let mut iv_15s = interval_at(now_t + Duration::from_secs(15), Duration::from_secs(15));
        let mut iv_55s = interval_at(now_t + Duration::from_secs(55), Duration::from_secs(55));
        let mut iv_wp = interval_at(
            now_t + Duration::from_secs(15),
            Duration::from_secs(WALLPAPER_REFRESH_SECS),
        );
        iv_1s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_10s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_15s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_55s.set_missed_tick_behavior(MissedTickBehavior::Skip);
        iv_wp.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut last_poll_ms = dispatcher.mono_ms();

        if !*shutdown.borrow() {
            loop {
                tokio::select! {
                    biased;
                    res = shutdown.changed() => {
                        if res.is_err() || *shutdown.borrow() {
                            break;
                        }
                    }
                    _ = iv_1s.tick() => {
                        // Throttled to once per 60s monotonic inside; normally only an atomic check.
                        dispatcher.refresh_storage_tier_cache(false, None);
                        let now_ms = dispatcher.mono_ms();
                        let want_1s = dispatcher.supports_1s_sampling()
                            && dispatcher.is_1s_demand_active_at(now_ms);
                        let threshold_ms = if want_1s { 850 } else { 1850 };
                        if last_poll_ms == 0
                            || now_ms.saturating_sub(last_poll_ms) >= threshold_ms
                        {
                            last_poll_ms = now_ms;
                            let _ = dispatcher.rpc_honkpoll().await;
                        }
                    }
                    _ = iv_10s.tick() => {
                        let _ = dispatcher.rpc_qosrefresh().await;
                    }
                    _ = iv_15s.tick() => {
                        if iv15_inflight
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                            .is_ok()
                        {
                            let d = Arc::clone(&dispatcher);
                            let inflight = Arc::clone(&iv15_inflight);
                            iv15_handle = Some(tokio::spawn(async move {
                                let _guard = AtomicFlagReset(inflight);
                                let _ = d.rpc_wanpulsesample().await;
                                d.sched_sample_presence(false).await;
                            }));
                        }
                    }
                    _ = iv_55s.tick() => {
                        // Run slow 55s tick (feeds/checkpoints) in a guarded non-overlapping task
                        // mutually excluded with boot sync/schedeval so iv_1s honkpoll never stalls.
                        if iv55_inflight
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                            .is_ok()
                        {
                            let d = Arc::clone(&dispatcher);
                            let inflight = Arc::clone(&iv55_inflight);
                            let tick_lock = Arc::clone(&boot_tick_lock);
                            iv55_handle = Some(tokio::spawn(async move {
                                let _guard = AtomicFlagReset(inflight);
                                let _tick_guard = tick_lock.lock().await;
                                let _ = d.rpc_tick().await;
                                d.sched_maybe_run_autodirect(now_unix_secs());
                            }));
                        }
                    }
                    _ = iv_wp.tick() => {
                        if wp_inflight
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                            .is_ok()
                        {
                            let d = Arc::clone(&dispatcher);
                            let inflight = Arc::clone(&wp_inflight);
                            tokio::spawn(async move {
                                let _guard = AtomicFlagReset(inflight);
                                let res = d.rpc_wallpaperrefresh(&json!({})).await;
                                if res.get("success").and_then(Value::as_bool) != Some(true) {
                                    warn!(result = %res, "scheduled wallpaperrefresh failed");
                                }
                            });
                        }
                    }
                }
            }
        }

        dispatcher.scheduler_running.store(false, Ordering::Release);
        if let Some(h) = boot_handle {
            h.abort();
        }
        if let Some(h) = iv15_handle {
            h.abort();
        }
        if let Some(h) = iv55_handle {
            h.abort();
        }
        if let Some(mut h) = logread_handle {
            tokio::select! {
                _ = &mut h => {}
                _ = tokio::time::sleep(Duration::from_millis(80)) => {
                    h.abort();
                    warn!("logread watcher aborted after 80ms during shutdown");
                }
            }
        }
        if let Some(mut h) = dns_fallback_handle {
            tokio::select! {
                _ = &mut h => {}
                _ = tokio::time::sleep(Duration::from_millis(80)) => {
                    h.abort();
                    warn!("AF_PACKET passive DNS fallback aborted after 80ms during shutdown");
                }
            }
        }
        dispatcher.dns_fallback_active.store(false, Ordering::Release);
        dispatcher.logread_alive.store(false, Ordering::Release);

        // Final zero-loss WAL + dirty flash state checkpoint on graceful shutdown.
        let flushed = dispatcher.flush_wal_sync("shutdown");
        dispatcher.sched_flush_checkpoints(true).await;
        info!(flushed, "background schedulers stopped cleanly");
    })
}
