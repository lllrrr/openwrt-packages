//! System capabilities, health, selfcheck, IPv6, feeds, GeoIP, WireGuard,
//! tunnels, eBPF stats, and CPU telemetry RPC handlers.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::{IpAddr, Ipv6Addr};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};
use tracing::debug;
use tokio::process::Command;
use tokio::time::{timeout, Duration};

use crate::honk::ProxyEngineInfo;
use crate::netlink;
use crate::state::{
    detect_wan_dev, detect_wan_devs, extract_ep_ip, is_private_or_special_ip,
    is_private_or_special_ipv6, list_sys_net_devs, now_unix_secs, parse_uci_interface_ipv4,
    parse_wg_ini, proc_find_pid_by_cmdline, proc_find_pid_by_name, read_conntrack_stat,
    read_gateway_static, read_loadavg, read_meminfo, read_string_bounded, read_sys_br_ports,
    read_sys_net_attr, read_temp_c, read_u64_file, read_uci_option, read_uptime_secs,
    read_wg_uapi_socket, scan_procs, statvfs_storage, udp_port_listening, ProcEntry,
};

use super::helpers::{
    check_dnssec_proxy, count_ipv4_tokens, extract_nft_block, ifindex_to_name, ipv4_network_cidr,
    json_id_opt, make_opt_svc, make_req_svc, parse_cake_qdisc, parse_proc_stat_cpu,
    parse_tc_dir_ex, probe_https_proxy_readonly, probe_socks_http_readonly,
    read_global_ipv6_prefer_netlink, read_wg_live_ipv4, run_nft_list_table,
    run_nft_list_zora_block, val_u64,
};
use super::ZoraDispatcher;

impl ZoraDispatcher {
    // =========================================================================
    // 2. capabilities
    // =========================================================================
    pub(super) async fn rpc_capabilities(&self) -> Value {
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
        let qosmate_from_sys = net_devs
            .iter()
            .any(|d| d.starts_with("ifb-") && !d.starts_with("ifb-zora"));
        let qosmate = qosmate_from_cache || qosmate_from_sys;
        let sqm_installed =
            Path::new("/etc/init.d/sqm").exists() || Path::new("/etc/config/sqm").exists();
        let sqm_ifb = net_devs.iter().any(|d| d.starts_with("ifb4"));
        let sqm_uci_enabled = read_uci_option(&self.cfg.uci_dir.join("sqm"), "@queue[0]", "enabled")
            .map(|v| v == "1")
            .unwrap_or(false);
        let sqm = sqm_ifb || (sqm_installed && sqm_uci_enabled);
        let qos_engine = if qosmate {
            "qosmate"
        } else if sqm {
            "sqm"
        } else {
            "none"
        };
        let sqm_dep_status = if sqm {
            "running"
        } else if sqm_installed {
            "stopped"
        } else {
            "missing"
        };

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

        let feat = self.load_features();
        let proxy_active = p.engine != "none";
        let ad_info = self.probe_autodirect_adapter(p).await;
        let autodirect = ad_info.writable;
        let autodirect_reason = ad_info.reason.clone();

        let domain_log = read_uci_option(&self.cfg.uci_dir.join("dhcp"), "@dnsmasq[0]", "logqueries")
            .map(|v| v == "1")
            .unwrap_or(false);

        let dns_fallback = self.dns_fallback_active();
        let dnsmasq_reply_fallback = domain_log && self.logread_alive();
        let legacy_dns_file = self.tmp_path("zora-dns-ips.json").exists();
        let (dns_learn, dns_learn_reason) = if !self.feature_enabled(&feat, "dns_learn") {
            (false, "被动 DNS 学习已在功能模块中关闭".to_string())
        } else if self.ebpf.is_active() || dns_fallback || dnsmasq_reply_fallback || legacy_dns_file
        {
            (true, String::new())
        } else {
            (
                false,
                "被动 DNS 学习未运行（请检查 zorad 运行状态或启用 dnsmasq 查询日志）".to_string(),
            )
        };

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

        let mem_mb = self.mem_total_mb.load(std::sync::atomic::Ordering::Acquire);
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
        } else if dns_fallback {
            "af_packet"
        } else if dnsmasq_reply_fallback {
            "dnsmasq"
        } else if legacy_dns_file {
            "fallback"
        } else {
            "none"
        };
        let dns_learn_dep_status = if dns_learn {
            "running"
        } else {
            "stopped"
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

        let mut caps_out = json!({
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
        });
        if let Some(obj) = caps_out.as_object_mut() {
            obj.insert("sqm".to_string(), json!(sqm));
            obj.insert("qos_engine".to_string(), json!(qos_engine));
            obj.insert("qos_active".to_string(), json!(qosmate || sqm));
            if let Some(deps) = obj.get_mut("deps").and_then(Value::as_object_mut) {
                deps.insert("sqm".to_string(), json!({ "status": sqm_dep_status }));
            }
            obj.insert("supports_1s_sampling".to_string(), json!(self.supports_1s_sampling()));
            obj.insert(
                "live_sample_sec".to_string(),
                json!(if !self.supports_1s_sampling() { 2 } else { self.active_live_sample_sec() }),
            );
            obj.insert("sqlite_only".to_string(), json!(self.sqlite_only_history()));
            obj.insert(
                "history_mode".to_string(),
                json!(if self.sqlite_only_history() { "sqlite" } else { "json" }),
            );
            obj.insert("storage_tier".to_string(), json!(self.storage_tier()));
            let active_path = self.active_history_db_path();
            let configured_path = self.configured_history_db_path();
            obj.insert(
                "history_db_path".to_string(),
                json!(active_path.to_string_lossy()),
            );
            obj.insert(
                "active_history_db_path".to_string(),
                json!(active_path.to_string_lossy()),
            );
            obj.insert(
                "configured_history_db_path".to_string(),
                json!(configured_path.to_string_lossy()),
            );
            obj.insert(
                "restart_required".to_string(),
                json!(active_path != configured_path),
            );
            obj.insert(
                "logs_db_path".to_string(),
                json!(self.logs_bridge.path().to_string_lossy()),
            );
            obj.insert(
                "logs_db_active".to_string(),
                json!(self.logs_bridge.is_active()),
            );
            obj.insert(
                "logs_db_tier".to_string(),
                json!(self.logs_bridge.tier_str()),
            );
            let offload = crate::ctnetlink_bridge::detect_router_flow_offload(
                std::path::Path::new(crate::ctnetlink_bridge::DEFAULT_FIREWALL_UCI_PATH),
            );
            obj.insert(
                "flow_offload".to_string(),
                crate::ctnetlink_bridge::flow_offload_json(&offload),
            );
            let ct_src = self
                .ctnetlink
                .lock()
                .map(|c| c.active_source())
                .unwrap_or("procfs");
            obj.insert("conntrack_source".to_string(), json!(ct_src));
        }
        caps_out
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
        let wp_mono = self
            .last_wan_pulse_mono
            .load(std::sync::atomic::Ordering::Acquire);
        let wp_fresh = if wp_mono > 0 {
            self.mono_secs().saturating_sub(wp_mono) <= 300
        } else {
            wp_ts > 0 && now.abs_diff(wp_ts) <= 300
        };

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
        let if6_all = read_string_bounded(Path::new("/proc/net/if_inet6"), 64 * 1024)
            .map(|raw| parse_if_inet6_global(&raw))
            .unwrap_or_default();
        let mut wan_v6_entries: Vec<&IfInet6Entry> =
            if6_all.iter().filter(|e| e.dev == wan_dev).collect();
        for d in &wan_devs {
            if d != &wan_dev {
                wan_v6_entries.extend(if6_all.iter().filter(|e| e.dev == *d));
            }
        }
        let wan_ip6_list: Vec<String> = {
            let mut list = Vec::new();
            let mut seen = HashSet::new();
            for e in &wan_v6_entries {
                let cidr = e.cidr();
                if seen.insert(cidr.clone()) {
                    list.push(cidr);
                }
            }
            list
        };
        let lan_v6_entry = if6_all
            .iter()
            .find(|e| e.dev == lan_dev)
            .or_else(|| {
                lan_info
                    .devs
                    .iter()
                    .find_map(|d| if6_all.iter().find(|e| e.dev == *d))
            });
        let lan_ip6 = lan_v6_entry.map(IfInet6Entry::cidr).unwrap_or_default();
        let wan_ip6_prefix = lan_v6_entry
            .or_else(|| wan_v6_entries.iter().copied().find(|e| e.prefix_len < 128))
            .or_else(|| wan_v6_entries.first().copied())
            .map(|e| ipv6_network_prefix(e.addr, e.prefix_len))
            .unwrap_or_default();
        let wan_ip6 = wp
            .as_ref()
            .and_then(|d| d.get("wan_ip6"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| wan_v6_entries.first().map(|e| e.addr.to_string()))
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

        let ifb_qm = format!("ifb-{wan_dev}");
        let ifb_sqm = format!("ifb4{wan_dev}");
        let (wan_has_hfsc, wan_cake, qos_up, qos_down) = if !wan_dev.is_empty() {
            let down_ifb = if net_devs.iter().any(|d| d == &ifb_qm) {
                Some(ifb_qm.as_str())
            } else if net_devs.iter().any(|d| d == &ifb_sqm) {
                Some(ifb_sqm.as_str())
            } else {
                None
            };
            let ((hfsc, cake, up), down) = tokio::join!(
                parse_tc_dir_ex(&wan_dev, "up"),
                async {
                    if let Some(d_ifb) = down_ifb {
                        parse_tc_dir_ex(d_ifb, "down").await.2
                    } else {
                        Vec::new()
                    }
                }
            );
            (hfsc, cake, up, down)
        } else {
            (false, None, Vec::new(), Vec::new())
        };
        let sqm_active = wan_cake.is_some();
        let qos_ok = !qos_up.is_empty() || !qos_down.is_empty() || wan_has_hfsc || sqm_active;
        let qm_installed = Path::new("/etc/init.d/qosmate").exists()
            || Path::new("/etc/config/qosmate").exists();
        let sqm_installed_sys =
            Path::new("/etc/init.d/sqm").exists() || Path::new("/etc/config/sqm").exists();
        let qos_installed = qos_ok || qm_installed || sqm_installed_sys;
        let qos_svc = if !qos_installed {
            json!({
                "id": "qosmate", "name": "qosmate", "label": "QoS (QoSmate / SQM)",
                "ok": true, "installed": false, "optional": true,
                "state": "not_installed", "detail": "未安装（可选）"
            })
        } else if qos_ok && !wan_has_hfsc && sqm_active {
            let cake_info = wan_cake.as_ref().expect("sqm_active");
            let mode_lbl = if cake_info.mode.is_empty() {
                "cake"
            } else {
                cake_info.mode.as_str()
            };
            let detail = if cake_info.dscp_aware {
                format!("active ({mode_lbl})")
            } else {
                format!("{mode_lbl} (no DSCP)")
            };
            json!({
                "id": "qosmate", "name": "sqm", "label": format!("SQM (CAKE {mode_lbl})"),
                "ok": true, "installed": true, "optional": true,
                "state": "running", "detail": detail
            })
        } else if qos_ok {
            json!({
                "id": "qosmate", "name": "qosmate", "label": "QoSmate (HFSC+CAKE)",
                "ok": true, "installed": true, "optional": true,
                "state": "running", "detail": "active"
            })
        } else {
            json!({
                "id": "qosmate", "name": if qm_installed { "qosmate" } else { "sqm" },
                "label": if qm_installed { "QoSmate (HFSC+CAKE)" } else { "SQM (CAKE)" },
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
        let watch_detail = if primary_sched {
            format!("zorad (pid {})", std::process::id())
        } else if self.cfg.read_only {
            "read-only shadow".to_string()
        } else {
            "stopped".to_string()
        };
        let watch_svc = make_req_svc("zorawatch", "Zora Watcher", primary_sched, watch_detail);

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
        let dns_servers = self.collect_upstream_dns_servers();
        let proxy_dns = if proxy_active {
            probe_proxy_dns(&engine_info.engine)
        } else {
            None
        };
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
        let lan_vlans = self.build_lan_vlans(&lan_dev, &lan_info.devs);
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
            "lan_vlans": lan_vlans,
            "lan_subnets": lan_info.subnets,
            "lan_phys": lan_phys,
            "lan_ip": lan_info.primary_ip,
            "lan_ip6": lan_ip6,
            "lan_mac": lan_mac,
            "wan_dev": &wan_dev,
            "wan_devs": &wan_devs,
            "wan_phys": wan_phys,
            "wan_up": wan_up,
            "wan_ip": wan_ip,
            "wan_ip6": wan_ip6,
            "wan_ip6_list": wan_ip6_list,
            "wan_ip6_prefix": wan_ip6_prefix,
            "wan_isp": wan_isp,
            "wan_loc": wan_loc,
            "wan_geo": wan_geo,
            "wan_latency_ms": wan_latency_ms,
            "wan_loss_pct": wan_loss_pct,
            "wan_latency": wan_latency,
            "dnssec_proxy": dnssec_proxy,
            "dns_servers": dns_servers,
            "proxy_dns": proxy_dns,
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

    /// Build `gateway.lan_vlans` for every extra LAN interface (`dev != lan_dev`), probing IPv4
    /// addresses via zero-fork rtnetlink `RTM_GETADDR` first with a zero-fork UCI fallback.
    pub(crate) fn build_lan_vlans(&self, lan_dev: &str, lan_devs: &[String]) -> Vec<Value> {
        let extra_devs: Vec<&String> = lan_devs
            .iter()
            .filter(|d| d.as_str() != lan_dev)
            .collect();
        if extra_devs.is_empty() {
            return Vec::new();
        }

        // 1. Live kernel IPv4 addresses via zero-fork rtnetlink RTM_GETADDR (Linux).
        let mut dev_ipv4: HashMap<String, (String, String)> = HashMap::new();
        if let Ok(addrs) = netlink::dump_ipv4_addrs() {
            for a in addrs {
                let dev = ifindex_to_name(a.ifindex);
                if !dev.is_empty() {
                    let subnet = ipv4_network_cidr(&a.addr, u32::from(a.prefix_len));
                    dev_ipv4.entry(dev).or_insert((a.addr, subnet));
                }
            }
        }

        // 2. Zero-fork UCI /etc/config/network fallback for devices absent from netlink.
        if extra_devs.iter().any(|d| !dev_ipv4.contains_key(d.as_str())) {
            if let Some(uci_raw) =
                read_string_bounded(&self.cfg.uci_dir.join("network"), 128 * 1024)
            {
                for (dev, (ip, plen)) in parse_uci_interface_ipv4(&uci_raw) {
                    let subnet = ipv4_network_cidr(&ip, u32::from(plen));
                    dev_ipv4.entry(dev).or_insert((ip, subnet));
                }
            }
        }

        // 3. Zero-fork zora-lan.json cache fallback if per-device subnet metadata was cached.
        if extra_devs.iter().any(|d| !dev_ipv4.contains_key(d.as_str())) {
            if let Some(doc) = self.cache.load(&self.tmp_path("zora-lan.json")) {
                if let Some(arr) = doc.get("subnets").and_then(Value::as_array) {
                    for s in arr {
                        let Some(dev) = s.get("dev").and_then(Value::as_str).filter(|d| !d.is_empty()) else {
                            continue;
                        };
                        let ip = s.get("ip").and_then(Value::as_str).unwrap_or("");
                        let plen = s.get("plen").and_then(Value::as_u64).unwrap_or(24).min(32) as u32;
                        let subnet = s
                            .get("cidr")
                            .and_then(Value::as_str)
                            .filter(|c| !c.is_empty())
                            .map(str::to_string)
                            .unwrap_or_else(|| {
                                if ip.is_empty() {
                                    String::new()
                                } else {
                                    ipv4_network_cidr(ip, plen)
                                }
                            });
                        if !ip.is_empty() || !subnet.is_empty() {
                            dev_ipv4
                                .entry(dev.to_string())
                                .or_insert((ip.to_string(), subnet));
                        }
                    }
                }
            }
        }

        extra_devs
            .into_iter()
            .map(|dev| {
                let (ip, subnet) = dev_ipv4
                    .get(dev.as_str())
                    .cloned()
                    .unwrap_or_default();
                json!({
                    "dev": dev,
                    "ip": ip,
                    "subnet": subnet,
                    "label": lan_vlan_label(dev),
                })
            })
            .collect()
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
        let ebpf_st = primary_sched.then(|| self.ebpf.stats());
        add(
            "watcher",
            primary_sched,
            if let Some(st) = ebpf_st {
                let ebpf_summary = if st.active {
                    let n = st.attached.len();
                    let unit = if n == 1 { "iface" } else { "ifaces" };
                    format!("eBPF active ({n} {unit})")
                } else if self.dns_fallback_active() {
                    "eBPF fallback (AF_PACKET)".to_string()
                } else {
                    "eBPF fallback".to_string()
                };
                format!(
                    "zorad scheduler (pid {}) · {ebpf_summary}",
                    std::process::id()
                )
            } else if self.cfg.read_only {
                "read-only shadow mode".to_string()
            } else {
                "not running".to_string()
            },
            if primary_sched {
                ""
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
                "/usr/sbin/zorad realip-patch && /etc/init.d/uhttpd restart"
            },
            None,
        );

        let procs = scan_procs();
        let inproc_logread = !self.cfg.read_only && self.logread_alive();
        add(
            "logread",
            inproc_logread,
            if inproc_logread {
                format!("zorad logread -f watcher (pid {})", std::process::id())
            } else if self.cfg.read_only {
                "disabled in read-only shadow mode".to_string()
            } else {
                "not running".to_string()
            },
            if inproc_logread {
                ""
            } else {
                "/etc/init.d/zorad restart"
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
            let tick_mono = self
                .last_tick_ok_mono
                .load(std::sync::atomic::Ordering::Acquire);
            let age = if tick_mono > 0 {
                Some(self.mono_secs().saturating_sub(tick_mono))
            } else {
                ok_at.map(|t| now.abs_diff(t))
            };
            let tick_fresh = age.map(|a| a <= 300).unwrap_or(false);
            let sqlite_only = self.sqlite_only_history();
            let appstat_age = if sqlite_only {
                None
            } else {
                let appstat_path = self.appstats_read_path();
                std::fs::metadata(&appstat_path)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| now.abs_diff(d.as_secs()))
            };
            let appstat_fresh = if sqlite_only {
                true
            } else {
                appstat_age.map(|a| a <= 600).unwrap_or(true)
            };
            let fresh = tick_fresh && appstat_fresh;
            let detail = match (sqlite_only, age, appstat_age) {
                (true, Some(a), _) => {
                    format!("last tick {} min ago (sqlite_only)", a / 60)
                }
                (_, Some(a), Some(sa)) if !appstat_fresh => {
                    format!("tick {} min ago, appstats.json stale ({} min ago)", a / 60, sa / 60)
                }
                (_, Some(a), Some(sa)) => {
                    format!("last tick {} min ago, appstats.json {} min ago", a / 60, sa / 60)
                }
                (_, Some(a), None) => format!("last successful tick {} min ago", a / 60),
                (_, None, _) => "never recorded a successful tick".to_string(),
            };
            let restart_hint = "/etc/init.d/zorad restart";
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

        // dep_probes #1: proxyengine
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

        // dep_probes #2: qosmate / SQM CAKE
        let qos_doc = self
            .cache
            .load_object_or_empty(&self.state_path("app_qos.json"));
        let n_qos = qos_doc
            .get("rules")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        let qos_installed = Path::new("/etc/init.d/qosmate").exists()
            || Path::new("/etc/config/qosmate").exists()
            || Path::new("/etc/init.d/sqm").exists()
            || Path::new("/etc/config/sqm").exists();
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
            let wan_dev = detect_wan_dev();
            let sqm_cake = if !okq && self.cfg.run_nft_selfcheck && !wan_dev.is_empty() {
                tokio::process::Command::new("tc")
                    .args(["-s", "qdisc", "show", "dev", wan_dev.as_str()])
                    .output()
                    .await
                    .ok()
                    .filter(|o| o.status.success())
                    .and_then(|o| parse_cake_qdisc(&String::from_utf8_lossy(&o.stdout)))
            } else {
                None
            };
            let (probe_ok, detail, hint) = if okq {
                (true, format!("{n_qos} QoS rule(s), qosmate tables present"), "")
            } else if let Some(ref cake) = sqm_cake {
                let m = if cake.mode.is_empty() { "cake" } else { cake.mode.as_str() };
                if cake.dscp_aware {
                    (true, format!("{n_qos} QoS rule(s), SQM CAKE ({m}) active"), "")
                } else {
                    (
                        false,
                        format!("{n_qos} QoS rule(s), SQM CAKE is in {m} mode (ignores DSCP)"),
                        "switch SQM script to layer_cake.qos (diffserv) to consume DSCP tags",
                    )
                }
            } else {
                (
                    false,
                    format!("{n_qos} QoS rule(s) but no qosmate dscptag or CAKE diffserv queue found"),
                    "DSCP tags are still written to inet zora_tag; install QoSmate or enable SQM (CAKE diffserv) to shape egress queues",
                )
            };
            add(
                "qosmate",
                probe_ok,
                detail,
                hint,
                Some(json!({ "optional": true, "installed": qos_installed || probe_ok })),
            );
        }

        // dep_probes #3: dnsmasq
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
    pub(super) fn rpc_feedlist(&self) -> Value {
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
    pub(super) fn rpc_feedpresets(&self) -> Value {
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
    pub(super) fn rpc_geoipstatus(&self) -> Value {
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
        // live wg0 IPv4 -> wg-peers.json `address` -> ["10.66.0.1/24"].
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
    pub(super) async fn rpc_tunnelsget(&self) -> Value {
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

    fn compute_cpu_pct(&self, now: u64, load1_str: &str, cpu_cores: usize) -> f64 {
        let stat_raw = read_string_bounded(Path::new("/proc/stat"), 4096);
        self.compute_cpu_pct_from_stat(stat_raw.as_deref(), now, load1_str, cpu_cores)
    }

    pub(super) fn compute_cpu_pct_from_stat(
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

    fn collect_upstream_dns_servers(&self) -> Vec<Value> {
        let uci_entries = read_string_bounded(&self.cfg.dhcp_uci_path, 128 * 1024)
            .map(|raw| parse_uci_dnsmasq_servers(&raw))
            .unwrap_or_default();

        let resolv_candidates = [
            self.tmp_path("resolv.conf.d/resolv.conf.auto"),
            self.tmp_path("resolv.conf.auto"),
            PathBuf::from("/etc/resolv.conf"),
        ];
        let mut resolv_external: Vec<DnsServerEntry> = Vec::new();
        let mut resolv_loopback: Vec<DnsServerEntry> = Vec::new();
        for rf in &resolv_candidates {
            if let Some(raw) = read_string_bounded(rf, 32 * 1024) {
                let parsed = parse_resolv_dns_servers(&raw);
                if parsed.is_empty() {
                    continue;
                }
                let all_loopback = parsed.iter().all(|e| is_loopback_dns_addr(&e.addr));
                if !all_loopback {
                    resolv_external = parsed;
                    break;
                } else if resolv_loopback.is_empty() {
                    resolv_loopback = parsed;
                }
            }
        }

        let mut merged: Vec<DnsServerEntry> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut push_unique = |entries: Vec<DnsServerEntry>| {
            for e in entries {
                if seen.insert(e.addr.clone()) {
                    merged.push(e);
                }
            }
        };

        let uci_has_external = uci_entries.iter().any(|e| !is_loopback_dns_addr(&e.addr));
        if uci_has_external || !resolv_external.is_empty() {
            push_unique(
                uci_entries
                    .into_iter()
                    .filter(|e| !is_loopback_dns_addr(&e.addr))
                    .collect(),
            );
            push_unique(resolv_external);
        } else {
            push_unique(uci_entries);
            push_unique(resolv_loopback);
        }

        merged
            .into_iter()
            .map(|e| {
                json!({
                    "addr": e.addr,
                    "family": e.family,
                    "iface": e.iface,
                    "source": e.source,
                })
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DnsServerEntry {
    addr: String,
    family: &'static str,
    iface: String,
    source: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct IfInet6Entry {
    dev: String,
    addr: Ipv6Addr,
    prefix_len: u8,
    deprecated: bool,
}

impl IfInet6Entry {
    fn cidr(&self) -> String {
        format!("{}/{}", self.addr, self.prefix_len)
    }
}

fn is_loopback_dns_addr(addr: &str) -> bool {
    addr.parse::<IpAddr>()
        .map(|ip| match ip {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => v6.is_loopback(),
        })
        .unwrap_or(false)
}

/// Parse `resolv.conf` / `resolv.conf.auto` nameserver entries, tracking `# Interface <iface>`.
/// Deduplicates preserving order and skips loopback (`127.*` / `::1`) unless no external servers exist.
fn parse_resolv_dns_servers(raw: &str) -> Vec<DnsServerEntry> {
    let mut external = Vec::new();
    let mut loopback = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut current_iface = String::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(comment) = trimmed.strip_prefix('#') {
            let c = comment.trim_start();
            if let Some(rest) = c
                .get(..9)
                .filter(|p| p.eq_ignore_ascii_case("interface"))
                .and_then(|_| c.get(9..))
                .filter(|r| r.starts_with(char::is_whitespace))
            {
                if let Some(iface) = rest.split_whitespace().next() {
                    current_iface = iface.to_string();
                }
            }
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        if parts.next() != Some("nameserver") {
            continue;
        }
        let Some(raw_tok) = parts.next() else {
            continue;
        };
        let raw_addr = raw_tok.split('#').next().unwrap_or(raw_tok);
        let (host, zone) = match raw_addr.split_once('%') {
            Some((h, z)) if !z.is_empty() => (h, Some(z)),
            _ => (raw_addr, None),
        };
        let Ok(ip) = host.parse::<IpAddr>() else {
            continue;
        };
        let (family, is_lo) = match ip {
            IpAddr::V4(v4) => ("v4", v4.is_loopback()),
            IpAddr::V6(v6) => ("v6", v6.is_loopback()),
        };
        let addr = match zone {
            Some(z) => format!("{ip}%{z}"),
            None => ip.to_string(),
        };
        if !seen.insert(addr.clone()) {
            continue;
        }
        let entry = DnsServerEntry {
            addr,
            family,
            iface: current_iface.clone(),
            source: "resolv",
        };
        if is_lo {
            loopback.push(entry);
        } else {
            external.push(entry);
        }
    }

    if external.is_empty() {
        loopback
    } else {
        external
    }
}

fn unquote_uci_val(s: &str) -> &str {
    let t = s.trim();
    if let Some(rest) = t.strip_prefix('\'') {
        if let Some(end) = rest.find('\'') {
            return &rest[..end];
        }
    } else if let Some(rest) = t.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return &rest[..end];
        }
    }
    t
}

/// Parse plain IP / IP#port `option server` and `list server` entries from `/etc/config/dhcp` `@dnsmasq[0]`,
/// skipping domain-scoped `/domain/` rules.
fn parse_uci_dnsmasq_servers(raw: &str) -> Vec<DnsServerEntry> {
    let mut external = Vec::new();
    let mut loopback = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut dnsmasq_idx = 0usize;
    let mut in_target = false;

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line
            .strip_prefix("config")
            .filter(|r| r.starts_with(char::is_whitespace))
        {
            let stype = rest
                .split_whitespace()
                .next()
                .map(unquote_uci_val)
                .unwrap_or("");
            if stype == "dnsmasq" {
                in_target = dnsmasq_idx == 0;
                dnsmasq_idx += 1;
            } else {
                in_target = false;
            }
            continue;
        }
        if !in_target {
            continue;
        }
        let body = line
            .strip_prefix("list")
            .or_else(|| line.strip_prefix("option"))
            .filter(|r| r.starts_with(char::is_whitespace));
        let Some(body) = body else {
            continue;
        };
        let mut parts = body.trim_start().splitn(2, char::is_whitespace);
        let key = parts.next().map(unquote_uci_val).unwrap_or("");
        if key != "server" {
            continue;
        }
        let val = parts.next().map(unquote_uci_val).unwrap_or("");
        for tok in val.split_whitespace() {
            if tok.is_empty() || tok.contains('/') {
                continue;
            }
            let (addr_port, iface) = match tok.split_once('@') {
                Some((a, i)) => (a, i),
                None => (tok, ""),
            };
            let (host_raw, port_opt) = match addr_port.split_once('#') {
                Some((h, p)) => match p.parse::<u16>() {
                    Ok(port) if port > 0 => (h, Some(port)),
                    _ => continue,
                },
                None => (addr_port, None),
            };
            let host = host_raw
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .unwrap_or(host_raw);
            let Ok(ip) = host.parse::<IpAddr>() else {
                continue;
            };
            let (family, is_plain_lo) = match ip {
                IpAddr::V4(v4) => ("v4", v4.is_loopback() && port_opt.is_none()),
                IpAddr::V6(v6) => ("v6", v6.is_loopback() && port_opt.is_none()),
            };
            let addr = match port_opt {
                Some(p) => format!("{ip}#{p}"),
                None => ip.to_string(),
            };
            if !seen.insert(addr.clone()) {
                continue;
            }
            let entry = DnsServerEntry {
                addr,
                family,
                iface: iface.to_string(),
                source: "uci",
            };
            if is_plain_lo {
                loopback.push(entry);
            } else {
                external.push(entry);
            }
        }
    }

    if external.is_empty() {
        loopback
    } else {
        external
    }
}

/// Parse `/proc/net/if_inet6` extracting global unicast IPv6 addresses with their prefix lengths,
/// skipping link-local (`fe80::`), ULA (`fc00::/7`), loopback (`::1`), and non-global scopes.
fn parse_if_inet6_global(raw: &str) -> Vec<IfInet6Entry> {
    let mut out = Vec::new();
    let mut seen: HashSet<(String, Ipv6Addr, u8)> = HashSet::new();
    for line in raw.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let hex = cols[0];
        if hex.len() != 32 || !hex.is_ascii() {
            continue;
        }
        let Ok(prefix_len) = u8::from_str_radix(cols[2], 16) else {
            continue;
        };
        if prefix_len > 128 {
            continue;
        }
        let Ok(scope) = u8::from_str_radix(cols[3], 16) else {
            continue;
        };
        // Scope 0x00 is RT_SCOPE_UNIVERSE (global unicast).
        if scope != 0 {
            continue;
        }
        let flags = u8::from_str_radix(cols[4], 16).unwrap_or(0);
        let dev = cols[5];
        let mut bytes = [0u8; 16];
        let mut ok = true;
        for (i, slot) in bytes.iter_mut().enumerate() {
            match u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16) {
                Ok(b) => *slot = b,
                Err(_) => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        let addr = Ipv6Addr::from(bytes);
        if is_private_or_special_ipv6(&addr) {
            continue;
        }
        if !seen.insert((dev.to_string(), addr, prefix_len)) {
            continue;
        }
        out.push(IfInet6Entry {
            dev: dev.to_string(),
            addr,
            prefix_len,
            deprecated: (flags & 0x20) != 0,
        });
    }
    // Prefer non-deprecated addresses first while preserving kernel listing order within each group.
    out.sort_by_key(|e| e.deprecated);
    out
}

fn ipv6_network_prefix(addr: Ipv6Addr, prefix_len: u8) -> String {
    let plen = prefix_len.min(128);
    let mask = if plen == 0 { 0u128 } else { !0u128 << (128 - plen) };
    let net = Ipv6Addr::from(u128::from(addr) & mask);
    format!("{net}/{plen}")
}

const MAX_PROXY_DNS_UPSTREAMS: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProxyDnsUpstream {
    name: String,
    addr: String,
    host: String,
    proto: &'static str,
    route: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProxyDnsInfo {
    engine: &'static str,
    label: &'static str,
    bind: String,
    upstreams: Vec<ProxyDnsUpstream>,
}

impl ProxyDnsInfo {
    fn to_json(&self) -> Value {
        json!({
            "engine": self.engine,
            "label": self.label,
            "bind": self.bind,
            "upstreams": self
                .upstreams
                .iter()
                .map(|u| {
                    json!({
                        "name": u.name,
                        "addr": u.addr,
                        "host": u.host,
                        "proto": u.proto,
                        "route": u.route,
                    })
                })
                .collect::<Vec<_>>(),
        })
    }
}

fn classify_dns_proto(scheme_lower: &str) -> &'static str {
    match scheme_lower {
        "https" => "DoH",
        "tls" => "DoT",
        "quic" => "DoQ",
        "tcp" => "TCP",
        "udp" => "UDP",
        "h3" => "DoH3",
        _ => "DNS",
    }
}

fn is_pseudo_dns_addr(raw: &str) -> bool {
    let s = raw.trim().to_ascii_lowercase();
    s.is_empty()
        || matches!(
            s.as_str(),
            "local" | "system" | "fakeip" | "dhcp" | "hosts" | "predefined" | "tailscale"
        )
        || s.starts_with("rcode://")
        || s.starts_with("dhcp://")
        || s.starts_with("fakeip://")
}

/// Sanitize a DNS upstream URL/address by stripping `user:pass@`, `?query`, and `#fragment`,
/// returning `(sanitized_addr, safe_host, proto)`.
fn parse_safe_dns_endpoint(raw: &str) -> Option<(String, String, &'static str)> {
    let trimmed = raw.trim();
    if is_pseudo_dns_addr(trimmed) {
        return None;
    }
    let no_qf = trimmed.split(['?', '#']).next().unwrap_or("").trim();
    if no_qf.is_empty() {
        return None;
    }

    let (scheme_opt, rest) = match no_qf.split_once("://") {
        Some((sc, r))
            if !sc.is_empty()
                && sc
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.')) =>
        {
            (Some(sc.to_ascii_lowercase()), r)
        }
        _ => (None, no_qf),
    };

    let (authority_raw, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };

    let authority = authority_raw
        .rsplit_once('@')
        .map(|(_, h)| h)
        .unwrap_or(authority_raw)
        .trim();
    if authority.is_empty() {
        return None;
    }

    let host = if let Some(inner) = authority.strip_prefix('[') {
        let close = inner.find(']')?;
        inner[..close].trim()
    } else if authority.parse::<Ipv6Addr>().is_ok()
        || authority.bytes().filter(|&b| b == b':').count() > 1
    {
        authority
    } else if let Some((h, _port)) = authority.split_once(':') {
        h.trim()
    } else {
        authority
    };
    if host.is_empty() {
        return None;
    }

    let (proto, addr) = match scheme_opt {
        Some(sc) => {
            let p = classify_dns_proto(&sc);
            (p, format!("{sc}://{authority}{path}"))
        }
        None => ("DNS", format!("{authority}{path}")),
    };

    Some((addr, host.to_string(), proto))
}

fn strip_dae_comment(line: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double && ch == '\\' {
            escaped = true;
            continue;
        }
        if !in_double && ch == '\'' {
            in_single = !in_single;
            continue;
        }
        if !in_single && ch == '"' {
            in_double = !in_double;
            continue;
        }
        if !in_single && !in_double && ch == '#' {
            return &line[..idx];
        }
    }
    line
}

fn count_unquoted_braces(line: &str) -> (usize, usize) {
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut opens = 0usize;
    let mut closes = 0usize;
    for ch in line.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double && ch == '\\' {
            escaped = true;
            continue;
        }
        if !in_double && ch == '\'' {
            in_single = !in_single;
            continue;
        }
        if !in_single && ch == '"' {
            in_double = !in_double;
            continue;
        }
        if !in_single && !in_double {
            if ch == '{' {
                opens += 1;
            } else if ch == '}' {
                closes += 1;
            }
        }
    }
    (opens, closes)
}

fn unquote_trimmed(s: &str) -> &str {
    let t = s.trim().trim_end_matches([',', ';']).trim();
    if let Some(inner) = t.strip_prefix('\'').and_then(|x| x.strip_suffix('\'')) {
        inner
    } else if let Some(inner) = t.strip_prefix('"').and_then(|x| x.strip_suffix('"')) {
        inner
    } else {
        t
    }
}

fn parse_honk_upstream_entry(line: &str) -> Option<ProxyDnsUpstream> {
    let (name_raw, rest_raw) = line.split_once(':')?;
    let name = name_raw.trim();
    if name.is_empty()
        || name.contains(char::is_whitespace)
        || name.contains('{')
        || name.contains('}')
    {
        return None;
    }
    let rest = rest_raw.trim();
    let (url_raw, after) = if let Some(q) = rest.chars().next().filter(|&c| c == '\'' || c == '"') {
        let body = &rest[q.len_utf8()..];
        let end = body.find(q)?;
        (&body[..end], &body[end + q.len_utf8()..])
    } else if let Some((u, _)) = rest.split_once("->") {
        (u.trim(), &rest[u.len()..])
    } else {
        (rest.trim_end_matches([',', ';']).trim(), "")
    };
    let route = after
        .trim()
        .strip_prefix("->")
        .map(|r| {
            r.trim()
                .trim_end_matches([',', ';'])
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches(['\'', '"'])
                .to_string()
        })
        .unwrap_or_default();

    let (addr, host, proto) = parse_safe_dns_endpoint(url_raw)?;
    Some(ProxyDnsUpstream {
        name: name.to_string(),
        addr,
        host,
        proto,
        route,
    })
}

fn parse_honk_dns(raw: &str) -> Option<ProxyDnsInfo> {
    let mut depth = 0usize;
    let mut in_dns = false;
    let mut in_upstream = false;
    let mut pending_dns = false;
    let mut pending_upstream = false;
    let mut bind = String::new();
    let mut upstreams: Vec<ProxyDnsUpstream> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();

    for raw_line in raw.lines() {
        let line = strip_dae_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        let (opens, closes) = count_unquoted_braces(line);

        if !in_dns {
            if depth == 0 {
                if let Some(before) = line.split_once('{').map(|(b, _)| b.trim()) {
                    if before == "dns" || (before.is_empty() && pending_dns) {
                        in_dns = true;
                        pending_dns = false;
                    }
                } else {
                    pending_dns = line == "dns";
                }
            }
            depth = depth.saturating_add(opens).saturating_sub(closes);
            if depth == 0 {
                in_dns = false;
                in_upstream = false;
            }
            continue;
        }

        if !in_upstream && depth == 1 {
            if let Some(before) = line.split_once('{').map(|(b, _)| b.trim()) {
                if before == "upstream" || (before.is_empty() && pending_upstream) {
                    in_upstream = true;
                    pending_upstream = false;
                }
            } else if line == "upstream" {
                pending_upstream = true;
            } else {
                pending_upstream = false;
                if let Some((k, v)) = line.split_once(':') {
                    if k.trim() == "bind" && bind.is_empty() {
                        let b = unquote_trimmed(v);
                        if !b.is_empty() {
                            bind = b.to_string();
                        }
                    }
                }
            }
        } else if in_upstream && depth == 2 && opens == 0 && closes <= 1 {
            let entry_line = if closes == 1 {
                line.trim_end_matches('}').trim()
            } else {
                line
            };
            if !entry_line.is_empty() && upstreams.len() < MAX_PROXY_DNS_UPSTREAMS {
                if let Some(u) = parse_honk_upstream_entry(entry_line) {
                    if seen.insert((u.name.clone(), u.addr.clone())) {
                        upstreams.push(u);
                    }
                }
            }
        }

        depth = depth.saturating_add(opens).saturating_sub(closes);
        if depth < 2 {
            in_upstream = false;
        }
        if depth == 0 {
            in_dns = false;
            pending_upstream = false;
        }
    }

    if upstreams.is_empty() {
        return None;
    }
    Some(ProxyDnsInfo {
        engine: "honk",
        label: "Honk",
        bind,
        upstreams,
    })
}

fn parse_singbox_dns(raw: &str) -> Option<ProxyDnsInfo> {
    let doc: Value = serde_json::from_str(raw).ok()?;
    let dns = doc.get("dns")?;
    let servers = dns.get("servers")?.as_array()?;
    let bind = dns
        .get("listen")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let mut upstreams: Vec<ProxyDnsUpstream> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();

    for srv in servers {
        if upstreams.len() >= MAX_PROXY_DNS_UPSTREAMS {
            break;
        }
        let tag = srv
            .get("tag")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let detour = srv
            .get("detour")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");

        let raw_addr = if let Some(addr) = srv
            .get("address")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            addr.to_string()
        } else {
            let ty = srv
                .get("type")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if matches!(
                ty.as_str(),
                "local" | "fakeip" | "dhcp" | "hosts" | "rcode" | "predefined" | "tailscale"
            ) {
                continue;
            }
            let Some(server) = srv
                .get("server")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            if server.contains("://") {
                server.to_string()
            } else {
                let port = srv.get("server_port").and_then(Value::as_u64);
                let path = srv
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let scheme = match ty.as_str() {
                    "https" | "h3" | "tls" | "quic" | "tcp" | "udp" => ty.as_str(),
                    _ => "",
                };
                let host_part = if server.parse::<Ipv6Addr>().is_ok()
                    && (port.is_some() || !scheme.is_empty())
                {
                    format!("[{server}]")
                } else {
                    server.to_string()
                };
                let port_part = port.map(|p| format!(":{p}")).unwrap_or_default();
                let path_part = if matches!(scheme, "https" | "h3") && !path.is_empty() {
                    if path.starts_with('/') {
                        path.to_string()
                    } else {
                        format!("/{path}")
                    }
                } else {
                    String::new()
                };
                if scheme.is_empty() {
                    format!("{host_part}{port_part}")
                } else {
                    format!("{scheme}://{host_part}{port_part}{path_part}")
                }
            }
        };

        let Some((addr, host, proto)) = parse_safe_dns_endpoint(&raw_addr) else {
            continue;
        };
        let name = if tag.is_empty() {
            host.clone()
        } else {
            tag.to_string()
        };
        if seen.insert((name.clone(), addr.clone())) {
            upstreams.push(ProxyDnsUpstream {
                name,
                addr,
                host,
                proto,
                route: detour.to_string(),
            });
        }
    }

    if upstreams.is_empty() {
        return None;
    }
    Some(ProxyDnsInfo {
        engine: "singbox",
        label: "sing-box",
        bind,
        upstreams,
    })
}

fn strip_yaml_inline_comment(line: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut prev_ws = true;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            prev_ws = false;
            continue;
        }
        if in_double && ch == '\\' {
            escaped = true;
            prev_ws = false;
            continue;
        }
        if !in_double && ch == '\'' {
            in_single = !in_single;
            prev_ws = false;
            continue;
        }
        if !in_single && ch == '"' {
            in_double = !in_double;
            prev_ws = false;
            continue;
        }
        if !in_single && !in_double && ch == '#' && prev_ws {
            return &line[..idx];
        }
        prev_ws = ch.is_whitespace();
    }
    line
}

fn parse_openclash_dns(
    raw: &str,
    engine: &'static str,
    label: &'static str,
) -> Option<ProxyDnsInfo> {
    let mut in_dns = false;
    let mut dns_child_indent: Option<usize> = None;
    let mut section: Option<&'static str> = None;
    let mut section_indent = 0usize;
    let mut bind = String::new();
    let mut upstreams: Vec<ProxyDnsUpstream> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();

    let mut push_item = |raw_item: &str, sec: &'static str| {
        if upstreams.len() >= MAX_PROXY_DNS_UPSTREAMS {
            return;
        }
        let cleaned = unquote_trimmed(raw_item);
        let Some((addr, host, proto)) = parse_safe_dns_endpoint(cleaned) else {
            return;
        };
        if seen.insert((sec.to_string(), addr.clone())) {
            upstreams.push(ProxyDnsUpstream {
                name: sec.to_string(),
                addr,
                host,
                proto,
                route: sec.to_string(),
            });
        }
    };

    for raw_line in raw.lines() {
        let stripped = strip_yaml_inline_comment(raw_line);
        let trimmed = stripped.trim();
        if trimmed.is_empty() {
            continue;
        }
        let indent = raw_line
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .map(|c| if c == '\t' { 2 } else { 1 })
            .sum::<usize>();

        if !in_dns {
            if indent == 0 && trimmed == "dns:" {
                in_dns = true;
                dns_child_indent = None;
                section = None;
            }
            continue;
        }

        if indent == 0 {
            break;
        }

        if let Some(item_rest) = trimmed.strip_prefix('-') {
            if item_rest.is_empty() || item_rest.starts_with(char::is_whitespace) {
                if let Some(sec) = section {
                    if indent >= section_indent {
                        let item = item_rest.trim();
                        if !item.is_empty() {
                            push_item(item, sec);
                        }
                    }
                }
                continue;
            }
        }

        let child_indent = *dns_child_indent.get_or_insert(indent);
        if indent != child_indent {
            if indent < child_indent {
                section = None;
            }
            continue;
        }

        section = None;
        if let Some((k_raw, v_raw)) = trimmed.split_once(':') {
            let key = k_raw.trim();
            let val = v_raw.trim();
            if key == "listen" && bind.is_empty() && !val.is_empty() {
                let b = unquote_trimmed(val);
                if !b.is_empty() {
                    bind = b.to_string();
                }
            } else if key == "nameserver" || key == "fallback" {
                let sec = if key == "nameserver" {
                    "nameserver"
                } else {
                    "fallback"
                };
                if let Some(inner) = val.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
                    for elem in inner.split(',') {
                        let e = elem.trim();
                        if !e.is_empty() {
                            push_item(e, sec);
                        }
                    }
                } else if val.is_empty() {
                    section = Some(sec);
                    section_indent = indent;
                }
            }
        }
    }

    if upstreams.is_empty() {
        return None;
    }
    Some(ProxyDnsInfo {
        engine,
        label,
        bind,
        upstreams,
    })
}

/// Strictly read-only file probe for the active proxy engine's upstream DNS configuration.
fn probe_proxy_dns(engine: &str) -> Option<Value> {
    match engine {
        "honk" => {
            for path in ["/etc/honk/config.dae", "/etc/dae/config.dae"] {
                if let Some(raw) = read_string_bounded(Path::new(path), 256 * 1024) {
                    if let Some(info) = parse_honk_dns(&raw) {
                        return Some(info.to_json());
                    }
                }
            }
            None
        }
        "singbox" => {
            for path in [
                "/etc/sing-box/config.json",
                "/var/run/homeproxy/sing-box-c.json",
                "/var/run/sing-box/config.json",
            ] {
                if let Some(raw) = read_string_bounded(Path::new(path), 512 * 1024) {
                    if let Some(info) = parse_singbox_dns(&raw) {
                        return Some(info.to_json());
                    }
                }
            }
            None
        }
        "openclash" => {
            if let Some(cfg_path) =
                read_uci_option(Path::new("/etc/config/openclash"), "config", "config_path")
                    .filter(|p| !p.trim().is_empty())
            {
                if let Some(raw) = read_string_bounded(Path::new(cfg_path.trim()), 512 * 1024) {
                    if let Some(info) = parse_openclash_dns(&raw, "openclash", "OpenClash") {
                        return Some(info.to_json());
                    }
                }
            }
            let dir = Path::new("/etc/openclash/config");
            if let Ok(entries) = fs::read_dir(dir) {
                let mut paths: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.extension().and_then(|e| e.to_str()).is_some_and(|ext| {
                            ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml")
                        })
                    })
                    .collect();
                paths.sort();
                for p in paths.into_iter().take(8) {
                    if let Some(raw) = read_string_bounded(&p, 512 * 1024) {
                        if let Some(info) = parse_openclash_dns(&raw, "openclash", "OpenClash") {
                            return Some(info.to_json());
                        }
                    }
                }
            }
            None
        }
        "mihomo" => {
            for path in [
                "/etc/nikki/run/config.yaml",
                "/etc/mihomo/config.yaml",
                "/etc/mihomo/config.yml",
                "/var/run/mihomo/config.yaml",
            ] {
                if let Some(raw) = read_string_bounded(Path::new(path), 512 * 1024) {
                    if let Some(info) = parse_openclash_dns(&raw, "mihomo", "Mihomo") {
                        return Some(info.to_json());
                    }
                }
            }
            None
        }
        _ => None,
    }
}

/// Derive a clean human label for an extra LAN interface (`br-lan.10` -> `"VLAN 10"`,
/// `br-guest` -> `"br-guest"`).
pub(crate) fn lan_vlan_label(dev: &str) -> String {
    if let Some((_, suffix)) = dev.rsplit_once('.') {
        if !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
            return format!("VLAN {suffix}");
        }
    }
    dev.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lan_vlan_label() {
        assert_eq!(lan_vlan_label("br-lan.10"), "VLAN 10");
        assert_eq!(lan_vlan_label("eth0.100"), "VLAN 100");
        assert_eq!(lan_vlan_label("br-lan.1"), "VLAN 1");
        assert_eq!(lan_vlan_label("br-guest"), "br-guest");
        assert_eq!(lan_vlan_label("vlan20"), "vlan20");
        assert_eq!(lan_vlan_label("br-lan."), "br-lan.");
        assert_eq!(lan_vlan_label("br-lan.iot"), "br-lan.iot");
    }

    #[test]
    fn test_parse_resolv_dns_servers_multi_iface_and_dedup() {
        let raw = "\
# Generated by netifd
# Interface wan
nameserver 202.96.209.5
nameserver 202.96.209.133
nameserver 202.96.209.5
# Unrelated comment should keep wan6 below intact
# Interface wan6
nameserver 240e:005a::6666
nameserver 240e:5a::6666
nameserver 240e:5b::6666
nameserver 127.0.0.1
nameserver ::1
";
        let got = parse_resolv_dns_servers(raw);
        assert_eq!(
            got,
            vec![
                DnsServerEntry {
                    addr: "202.96.209.5".into(),
                    family: "v4",
                    iface: "wan".into(),
                    source: "resolv",
                },
                DnsServerEntry {
                    addr: "202.96.209.133".into(),
                    family: "v4",
                    iface: "wan".into(),
                    source: "resolv",
                },
                DnsServerEntry {
                    addr: "240e:5a::6666".into(),
                    family: "v6",
                    iface: "wan6".into(),
                    source: "resolv",
                },
                DnsServerEntry {
                    addr: "240e:5b::6666".into(),
                    family: "v6",
                    iface: "wan6".into(),
                    source: "resolv",
                },
            ]
        );
    }

    #[test]
    fn test_parse_resolv_dns_servers_loopback_fallback() {
        let raw = "\
search lan
nameserver 127.0.0.1
nameserver ::1
nameserver 127.0.0.1
";
        let got = parse_resolv_dns_servers(raw);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].addr, "127.0.0.1");
        assert_eq!(got[0].family, "v4");
        assert_eq!(got[1].addr, "::1");
        assert_eq!(got[1].family, "v6");
    }

    #[test]
    fn test_parse_uci_dnsmasq_servers_option_list_and_domain_skip() {
        let raw = "\
config dnsmasq
\toption domainneeded '1'
\toption server '223.5.5.5 119.29.29.29#53' # primary
\tlist server '/cn/223.5.5.5'
\tlist server '/local/'
\tlist server '2400:3200::1#5353'
\tlist server '127.0.0.1#5335'
\tlist server '223.5.5.5'

config dnsmasq 'secondary'
\tlist server '9.9.9.9'

config dhcp 'lan'
\tlist server '8.8.4.4'
";
        let got = parse_uci_dnsmasq_servers(raw);
        assert_eq!(
            got,
            vec![
                DnsServerEntry {
                    addr: "223.5.5.5".into(),
                    family: "v4",
                    iface: String::new(),
                    source: "uci",
                },
                DnsServerEntry {
                    addr: "119.29.29.29#53".into(),
                    family: "v4",
                    iface: String::new(),
                    source: "uci",
                },
                DnsServerEntry {
                    addr: "2400:3200::1#5353".into(),
                    family: "v6",
                    iface: String::new(),
                    source: "uci",
                },
                DnsServerEntry {
                    addr: "127.0.0.1#5335".into(),
                    family: "v4",
                    iface: String::new(),
                    source: "uci",
                },
            ]
        );
    }

    #[test]
    fn test_parse_if_inet6_global_extracts_prefix_and_skips_special() {
        let raw = "\
00000000000000000000000000000001 01 80 10 80 lo
fe80000000000000021122fffe334455 05 40 20 80 br-lan
fd123456789a00000000000000000001 05 40 00 80 br-lan
2408823ca61683700000000000000001 05 40 00 80 br-lan
2408823ca61683000000000000000002 09 40 00 20 pppoe-wan
2408823ca6168300123456789abcdef0 09 40 00 80 pppoe-wan
2408823ca61683000000000000000001 09 80 00 80 pppoe-wan
";
        let got = parse_if_inet6_global(raw);
        assert_eq!(got.len(), 4);
        assert_eq!(got[0].dev, "br-lan");
        assert_eq!(got[0].cidr(), "2408:823c:a616:8370::1/64");
        assert_eq!(
            ipv6_network_prefix(got[0].addr, got[0].prefix_len),
            "2408:823c:a616:8370::/64"
        );
        // Active pppoe-wan entries precede the deprecated one.
        assert_eq!(got[1].dev, "pppoe-wan");
        assert_eq!(got[1].cidr(), "2408:823c:a616:8300:1234:5678:9abc:def0/64");
        assert_eq!(got[2].dev, "pppoe-wan");
        assert_eq!(got[2].cidr(), "2408:823c:a616:8300::1/128");
        assert_eq!(got[3].dev, "pppoe-wan");
        assert_eq!(got[3].cidr(), "2408:823c:a616:8300::2/64");
        assert!(got[3].deprecated);
    }

    #[test]
    fn test_parse_honk_dns_real_config_with_ipv6_routes_and_comments() {
        let raw = "\
global {
    lan_interface: br-lan
    # bind inside global must not be confused with dns.bind
    bind: '0.0.0.0:9999'
}

dns {
    bind: '127.0.0.1:5399' # local dns listener
    # upstream DNS servers
    upstream {
        isp_dns: 'udp://221.6.4.66:53' -> direct # ISP IPv4
        fast_dns: 'https://1.1.1.1/dns-query' -> auto
        alt_dns: 'tls://8.8.8.8:853' # no explicit route
        isp_dns6: 'udp://[2408:8000:aaaa::]:53' -> direct
        q_dns: 'quic://dns.adguard.com:784' -> proxy
        h3_dns: 'h3://dns.google/dns-query' -> auto
        tcp_dns: 'tcp://9.9.9.9:53'
        # commented_out: 'udp://4.2.2.1:53' -> direct
    }
    routing {
        request {
            qtype(https) -> reject
            fallback: fast_dns
        }
    }
}
";
        let info = parse_honk_dns(raw).expect("honk dns should parse");
        assert_eq!(info.engine, "honk");
        assert_eq!(info.label, "Honk");
        assert_eq!(info.bind, "127.0.0.1:5399");
        assert_eq!(info.upstreams.len(), 7);

        assert_eq!(
            info.upstreams[0],
            ProxyDnsUpstream {
                name: "isp_dns".into(),
                addr: "udp://221.6.4.66:53".into(),
                host: "221.6.4.66".into(),
                proto: "UDP",
                route: "direct".into(),
            }
        );
        assert_eq!(
            info.upstreams[1],
            ProxyDnsUpstream {
                name: "fast_dns".into(),
                addr: "https://1.1.1.1/dns-query".into(),
                host: "1.1.1.1".into(),
                proto: "DoH",
                route: "auto".into(),
            }
        );
        assert_eq!(
            info.upstreams[2],
            ProxyDnsUpstream {
                name: "alt_dns".into(),
                addr: "tls://8.8.8.8:853".into(),
                host: "8.8.8.8".into(),
                proto: "DoT",
                route: String::new(),
            }
        );
        assert_eq!(
            info.upstreams[3],
            ProxyDnsUpstream {
                name: "isp_dns6".into(),
                addr: "udp://[2408:8000:aaaa::]:53".into(),
                host: "2408:8000:aaaa::".into(),
                proto: "UDP",
                route: "direct".into(),
            }
        );
        assert_eq!(info.upstreams[4].proto, "DoQ");
        assert_eq!(info.upstreams[4].host, "dns.adguard.com");
        assert_eq!(info.upstreams[5].proto, "DoH3");
        assert_eq!(info.upstreams[5].host, "dns.google");
        assert_eq!(info.upstreams[6].proto, "TCP");
        assert_eq!(info.upstreams[6].host, "9.9.9.9");

        // Verify JSON output shape matches contract.
        let v = info.to_json();
        assert_eq!(v["engine"], "honk");
        assert_eq!(v["label"], "Honk");
        assert_eq!(v["bind"], "127.0.0.1:5399");
        assert_eq!(v["upstreams"][0]["name"], "isp_dns");
        assert_eq!(v["upstreams"][3]["host"], "2408:8000:aaaa::");
    }

    #[test]
    fn test_parse_honk_dns_caps_at_16_upstreams() {
        let mut lines = vec![
            "dns {".to_string(),
            "  bind: '127.0.0.1:5399'".to_string(),
            "  upstream {".to_string(),
        ];
        for i in 1..=25 {
            lines.push(format!("    u{i}: 'udp://198.51.100.{i}:53' -> direct"));
        }
        lines.push("  }".to_string());
        lines.push("}".to_string());
        let raw = lines.join("\n");
        let info = parse_honk_dns(&raw).expect("honk dns should parse");
        assert_eq!(info.upstreams.len(), MAX_PROXY_DNS_UPSTREAMS);
        assert_eq!(info.upstreams[0].name, "u1");
        assert_eq!(info.upstreams[15].name, "u16");
    }

    #[test]
    fn test_parse_singbox_dns_legacy_and_typed_servers() {
        let raw = r#"{
          "dns": {
            "servers": [
              { "tag": "cf-doh", "address": "https://1.1.1.1/dns-query", "detour": "proxy" },
              { "tag": "alidns", "address": "223.5.5.5", "detour": "direct" },
              { "tag": "typed-dot", "type": "tls", "server": "8.8.8.8", "server_port": 853, "detour": "proxy" },
              { "tag": "typed-v6-doh", "type": "https", "server": "2606:4700:4700::1111", "server_port": 443, "path": "/dns-query", "detour": "auto" },
              { "tag": "block-rcode", "address": "rcode://success" },
              { "tag": "sys-local", "address": "local" },
              { "tag": "fake", "type": "fakeip" }
            ]
          }
        }"#;
        let info = parse_singbox_dns(raw).expect("singbox dns should parse");
        assert_eq!(info.engine, "singbox");
        assert_eq!(info.label, "sing-box");
        assert_eq!(info.upstreams.len(), 4);

        assert_eq!(info.upstreams[0].name, "cf-doh");
        assert_eq!(info.upstreams[0].addr, "https://1.1.1.1/dns-query");
        assert_eq!(info.upstreams[0].host, "1.1.1.1");
        assert_eq!(info.upstreams[0].proto, "DoH");
        assert_eq!(info.upstreams[0].route, "proxy");

        assert_eq!(info.upstreams[1].name, "alidns");
        assert_eq!(info.upstreams[1].addr, "223.5.5.5");
        assert_eq!(info.upstreams[1].host, "223.5.5.5");
        assert_eq!(info.upstreams[1].proto, "DNS");
        assert_eq!(info.upstreams[1].route, "direct");

        assert_eq!(info.upstreams[2].name, "typed-dot");
        assert_eq!(info.upstreams[2].addr, "tls://8.8.8.8:853");
        assert_eq!(info.upstreams[2].host, "8.8.8.8");
        assert_eq!(info.upstreams[2].proto, "DoT");
        assert_eq!(info.upstreams[2].route, "proxy");

        assert_eq!(info.upstreams[3].name, "typed-v6-doh");
        assert_eq!(
            info.upstreams[3].addr,
            "https://[2606:4700:4700::1111]:443/dns-query"
        );
        assert_eq!(info.upstreams[3].host, "2606:4700:4700::1111");
        assert_eq!(info.upstreams[3].proto, "DoH");
        assert_eq!(info.upstreams[3].route, "auto");
    }

    #[test]
    fn test_parse_openclash_dns_nameserver_and_fallback() {
        let raw = "\
port: 7890
dns:
  enable: true
  listen: 0.0.0.0:7874 # openclash dns port
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5 # alidns
    - 'https://dns.alidns.com/dns-query'
    - 2400:3200::1
    - system
  fallback:
    - https://1.1.1.1/dns-query#Proxy
    - tls://8.8.8.8:853
    - quic://dns.adguard.com:784
  fallback-filter:
    geoip: true
    domain:
      - '+.google.com'
proxies:
  - name: demo
";
        let info = parse_openclash_dns(raw, "openclash", "OpenClash")
            .expect("openclash dns should parse");
        assert_eq!(info.engine, "openclash");
        assert_eq!(info.label, "OpenClash");
        assert_eq!(info.bind, "0.0.0.0:7874");
        assert_eq!(info.upstreams.len(), 6);

        assert_eq!(info.upstreams[0].addr, "223.5.5.5");
        assert_eq!(info.upstreams[0].host, "223.5.5.5");
        assert_eq!(info.upstreams[0].proto, "DNS");
        assert_eq!(info.upstreams[0].route, "nameserver");

        assert_eq!(info.upstreams[1].addr, "https://dns.alidns.com/dns-query");
        assert_eq!(info.upstreams[1].host, "dns.alidns.com");
        assert_eq!(info.upstreams[1].proto, "DoH");

        assert_eq!(info.upstreams[2].addr, "2400:3200::1");
        assert_eq!(info.upstreams[2].host, "2400:3200::1");
        assert_eq!(info.upstreams[2].proto, "DNS");

        assert_eq!(info.upstreams[3].addr, "https://1.1.1.1/dns-query");
        assert_eq!(info.upstreams[3].host, "1.1.1.1");
        assert_eq!(info.upstreams[3].proto, "DoH");
        assert_eq!(info.upstreams[3].route, "fallback");

        assert_eq!(info.upstreams[4].addr, "tls://8.8.8.8:853");
        assert_eq!(info.upstreams[4].proto, "DoT");
        assert_eq!(info.upstreams[5].proto, "DoQ");
    }

    #[test]
    fn test_proxy_dns_strips_credentials_queries_and_fragments_safely() {
        let honk_raw = "\
dns {
    bind: '127.0.0.1:5399'
    upstream {
        priv_doh: 'https://user:secret@1.1.1.1/dns-query?token=xyz#fragsecret' -> auto
        v6_doh: 'https://admin:p@ssword@[2606:4700:4700::1111]:443/dns-query?api_key=999' -> proxy
    }
}
";
        let honk_info = parse_honk_dns(honk_raw).expect("honk cred test should parse");
        let honk_json = honk_info.to_json().to_string();
        for forbidden in ["user", "secret", "xyz", "fragsecret", "admin", "p@ssword", "api_key", "999"] {
            assert!(
                !honk_json.contains(forbidden),
                "honk output must not leak `{forbidden}`: {honk_json}"
            );
        }
        assert_eq!(honk_info.upstreams[0].addr, "https://1.1.1.1/dns-query");
        assert_eq!(honk_info.upstreams[0].host, "1.1.1.1");
        assert_eq!(honk_info.upstreams[0].proto, "DoH");
        assert_eq!(
            honk_info.upstreams[1].addr,
            "https://[2606:4700:4700::1111]:443/dns-query"
        );
        assert_eq!(honk_info.upstreams[1].host, "2606:4700:4700::1111");

        let sb_raw = r#"{
          "dns": {
            "servers": [
              { "tag": "priv", "address": "https://user:secret@1.1.1.1/dns-query?token=xyz", "detour": "proxy" }
            ]
          }
        }"#;
        let sb_info = parse_singbox_dns(sb_raw).expect("singbox cred test should parse");
        let sb_json = sb_info.to_json().to_string();
        assert!(!sb_json.contains("secret") && !sb_json.contains("xyz") && !sb_json.contains("user"));
        assert_eq!(sb_info.upstreams[0].addr, "https://1.1.1.1/dns-query");
        assert_eq!(sb_info.upstreams[0].host, "1.1.1.1");

        let oc_raw = "\
dns:
  nameserver:
    - https://user:secret@1.1.1.1/dns-query?token=xyz
";
        let oc_info = parse_openclash_dns(oc_raw, "openclash", "OpenClash")
            .expect("openclash cred test should parse");
        let oc_json = oc_info.to_json().to_string();
        assert!(!oc_json.contains("secret") && !oc_json.contains("xyz") && !oc_json.contains("user"));
        assert_eq!(oc_info.upstreams[0].addr, "https://1.1.1.1/dns-query");
        assert_eq!(oc_info.upstreams[0].host, "1.1.1.1");

        assert!(probe_proxy_dns("none").is_none());
    }
}
