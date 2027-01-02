//! RPC dispatch routing, `status`, `modules_snapshot`, `dashboard`, and
//! `UbusHandler` / `RpcDispatcher` trait implementations.

use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader};

use async_trait::async_trait;
use serde_json::{json, Map, Value};
use tracing::debug;
use zora_api::{RpcDispatchError, RpcDispatcher};
use zora_ubus::{UbusHandler, UbusInvokeError};

use crate::params::param_csv;
use crate::state::{local_day_start_ts, now_unix_secs};
use crate::{is_allowed_external, is_write_method};

use super::helpers::val_u64;
use super::ZoraDispatcher;

impl ZoraDispatcher {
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
            // M2 Policy / QoS / Access (14) — rpc_policy.rs / app_quotas.rs
            "grouplist" => Ok(self.rpc_grouplist()),
            "policylist" => Ok(self.rpc_policylist()),
            "schedlist" => Ok(self.rpc_schedlist()),
            "appquotalist" => Ok(self.rpc_appquotalist()),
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
            // Module Broker & Ops Diagnostics (6)
            "module_list" => Ok(self.rpc_module_list()),
            "module_status" => self.rpc_module_status(&params).await,
            "module_read" => self.rpc_module_read(&params).await,
            "doctor" => Ok(self.rpc_doctor()),
            "backuplist" => Ok(self.rpc_backuplist()),
            "tokenlist" => Ok(self.rpc_tokenlist()),
            _ => Err(format!("unknown or disabled RPC method: {method}")),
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
            "backupdelete" => Ok(self.rpc_backupdelete(&params)),
            "tokencreate" => Ok(self.rpc_tokencreate(&params)),
            "tokenrevoke" => Ok(self.rpc_tokenrevoke(&params)),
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
            "proxyledgerprune" => Ok(self.rpc_proxyledgerprune(&params).await),
            "wgrename" => Ok(self.rpc_wgrename(&params)),
            "geoipset" => Ok(self.rpc_geoipset(&params)),
            "geoipdel" => Ok(self.rpc_geoipdel(&params)),
            // M3A Apps / Feeds
            "appdel" => Ok(self.rpc_appdel(&params).await),
            "appseed" => Ok(self.rpc_appseed().await),
            "sigadd" => Ok(self.rpc_sigadd(&params)),
            "sigdel" => Ok(self.rpc_sigdel(&params)),
            "sigrestore" => Ok(self.rpc_sigrestore(&params).await),
            "feedadd" => Ok(self.rpc_feedadd(&params)),
            "feedset" => Ok(self.rpc_feedset(&params)),
            // Module Broker & Device Identity
            "module_write" => self.rpc_module_write(&params).await,
            "module_manage" => self.rpc_module_manage(&params).await,
            "devicemerge" => Ok(self.rpc_devicemerge(&params)),
            "devicemergeundo" => Ok(self.rpc_devicemergeundo(&params)),
            "devicepinmode" => Ok(self.rpc_devicepinmode(&params)),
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
            "backupcreate" => Box::pin(async move { Ok(self.rpc_backupcreate(&params).await) }),
            "backuprestore" => Box::pin(async move { Ok(self.rpc_backuprestore(&params).await) }),
            "importconfig" => Box::pin(async move { Ok(self.rpc_importconfig(&params).await) }),
            "importfile" => Box::pin(async move { Ok(self.rpc_importfile(&params).await) }),
            "deviceforget" => Box::pin(async move { Ok(self.rpc_deviceforget(&params).await) }),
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
            "groupruleadd" => Box::pin(async move { Ok(self.rpc_groupruleadd(&params).await) }),
            "groupruledel" => Box::pin(async move { Ok(self.rpc_groupruledel(&params).await) }),
            "curfew" => Box::pin(async move { Ok(self.rpc_curfew(&params).await) }),
            "curfewsnooze" => Box::pin(async move { Ok(self.rpc_curfewsnooze(&params).await) }),
            "ipadd" => Box::pin(async move { Ok(self.rpc_ipadd(&params).await) }),
            "ipdel" => Box::pin(async move { Ok(self.rpc_ipdel(&params).await) }),
            "ipflush" => Box::pin(async move { Ok(self.rpc_ipflush(&params).await) }),
            "policyadd" => Box::pin(async move { Ok(self.rpc_policyadd(&params).await) }),
            "policyset" => Box::pin(async move { Ok(self.rpc_policyset(&params).await) }),
            "policydel" => Box::pin(async move { Ok(self.rpc_policydel(&params).await) }),
            "schedadd" => Box::pin(async move { Ok(self.rpc_schedadd(&params).await) }),
            "scheddel" => Box::pin(async move { Ok(self.rpc_scheddel(&params).await) }),
            "schedset" => Box::pin(async move { Ok(self.rpc_schedset(&params).await) }),
            "schedtoggle" => Box::pin(async move { Ok(self.rpc_schedtoggle(&params).await) }),
            "schedeval" => Box::pin(async move { Ok(self.rpc_schedeval().await) }),
            "appgroupset" => Box::pin(async move { Ok(self.rpc_appgroupset(&params).await) }),
            "appgroupdel" => Box::pin(async move { Ok(self.rpc_appgroupdel(&params).await) }),
            "appquotaset" => Box::pin(async move { Ok(self.rpc_appquotaset(&params).await) }),
            "appquotadel" => Box::pin(async move { Ok(self.rpc_appquotadel(&params).await) }),
            "appquotabonus" => Box::pin(async move { Ok(self.rpc_appquotabonus(&params).await) }),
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

                let live_flows_params = json!({ "limit": 30, "mode": "all", "proto": "" });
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
    // 10. dashboard
    // =========================================================================
    pub(super) async fn rpc_dashboard(&self) -> Value {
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
            .map_err(|e| parse_http_dispatch_error(&e))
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

    fn resolve_module_ui_root(&self, id: &str) -> Result<std::path::PathBuf, RpcDispatchError> {
        self.module_broker
            .resolve_ui_root(id)
            .map_err(|e| RpcDispatchError::new(e.status, e.message))
    }

    fn state_dir(&self) -> Option<std::path::PathBuf> {
        Some(self.cfg.state_dir.clone())
    }
}

fn parse_http_dispatch_error(raw: &str) -> RpcDispatchError {
    if let Some(rest) = raw.strip_prefix("[HTTP ") {
        if let Some((code_s, msg)) = rest.split_once("] ") {
            if let Ok(code) = code_s.parse::<u16>() {
                if (400..600).contains(&code) {
                    return RpcDispatchError::new(code, msg.to_string());
                }
            }
        }
    }
    RpcDispatchError::new(500, raw.to_string())
}
