//! M3A Proxy, WireGuard, GeoIP, and Scan write RPCs (`impl ZoraDispatcher`)
//! with 1:1 v3 Lua schema & parameter parity (`zora.core`, `modules.lua`,
//! `proxy.lua`, `wg.lua`, `geoip.lua`).
//!
//! Safety invariants:
//! - Every mutating RPC checks `self.ensure_writable("<name>")` first.
//! - All state writes are atomic (`write_json_atomic` / `write_text_atomic`)
//!   with explicit POSIX modes (`0o600` for key-bearing WG files, `0o644` for
//!   config/state files) followed by `self.invalidate_path(&path)`.
//! - NEVER invokes `fw4 reload` or restarts LAN services on a scheduled/write path.
//! - NEVER deletes GeoIP files outside `state_dir/ipdb/`.
//! - Validates all remote URLs via `validate_external_url` (SSRF guard).

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UnixStream};
use tokio::process::Command;
use tokio::time::{sleep, timeout, Duration, Instant};
use zora_geoip::{inspect_xdb, IpFamily};

use crate::params::{param_csv, param_json_obj, param_str};
use crate::rpc::{is_non_proxy_ob, ZoraDispatcher};
use crate::state::{
    now_unix_secs, pid_alive, proc_find_pid_by_cmdline, read_arp_entries, read_dhcp_leases,
    read_string_bounded, read_uci_option, read_uci_section_exists, scan_procs, udp_port_listening,
};
use crate::write_util::{
    append_evlog, http_download_to_file, is_trusted_proxy_target, load_trusted_proxy_cidrs,
    read_json_object_fresh, resolve_safe_child_path, run_cmd_bounded, validate_external_url,
    write_json_atomic, write_text_atomic,
};

const MAX_GEOIP_DL_BYTES: u64 = 128 * 1024 * 1024;
const GEOIP_DL_TIMEOUT_SECS: u64 = 180;
const LOOPBACK_HTTP_TIMEOUT: Duration = Duration::from_secs(3);
const UAPI_TIMEOUT: Duration = Duration::from_secs(2);
const WG_INIT_SCRIPT: &str = "/etc/init.d/wg-home";
const WG_GO_INIT_SCRIPT: &str = "/etc/init.d/wg-go";
const AUTODIRECT_BIN: &str = "/usr/sbin/zora-autodirect";

fn rc_d_has_start_link(rc_dir: &Path, service_name: &str) -> bool {
    let Ok(entries) = fs::read_dir(rc_dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(s) = name.to_str() else {
            continue;
        };
        if s.starts_with('S') && s.ends_with(service_name) && s.len() > 1 + service_name.len() {
            let mid = &s[1..s.len() - service_name.len()];
            if mid.bytes().all(|b| b.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

/// Fast, zero-fork WireGuard boot-autostart probe.
pub(crate) fn probe_wg_autostart_enabled(uci_dir: &Path) -> bool {
    let rc_dir = Path::new("/etc/rc.d");
    if Path::new(WG_INIT_SCRIPT).exists() {
        return rc_d_has_start_link(rc_dir, "wg-home");
    }
    if Path::new(WG_GO_INIT_SCRIPT).exists() {
        return rc_d_has_start_link(rc_dir, "wg-go");
    }
    if Path::new("/sys/class/net/wg0").exists() {
        let net_uci = uci_dir.join("network");
        if read_uci_section_exists(&net_uci, "wg0") {
            return read_uci_option(&net_uci, "wg0", "disabled")
                .as_deref()
                .map(str::trim)
                != Some("1");
        }
    }
    false
}

static GEOIP_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

struct GeoIpPreset {
    id: &'static str,
    family: IpFamily,
    filename: &'static str,
    url: &'static str,
}

const GEOIP_PRESETS: &[GeoIpPreset] = &[
    GeoIpPreset {
        id: "ip2region_v4",
        family: IpFamily::V4,
        filename: "ip2region_v4.xdb",
        url: "https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb",
    },
    GeoIpPreset {
        id: "ip2region_v6",
        family: IpFamily::V6,
        filename: "ip2region_v6.xdb",
        url: "https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v6.xdb",
    },
];

impl ZoraDispatcher {
    // =========================================================================
    // 1. proxyselect
    // =========================================================================
    pub(crate) async fn rpc_proxyselect(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("proxyselect") {
            return json!({"success": false, "error": e});
        }

        let group = param_str(params, "group", "").trim().to_string();
        let node = param_str(params, "node", "").trim().to_string();
        if group.is_empty() || group.len() > 128 || has_ctrl_line_chars(&group) {
            return err_running("invalid group");
        }
        if node.is_empty() || node.len() > 128 || has_ctrl_line_chars(&node) {
            return err_running("invalid node");
        }

        let info = self.honk.detect_engine().await;
        if info.engine == "none" {
            return err_running("未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核");
        }

        let has_clash = !info.clash_addr.is_empty();
        let res = if info.engine == "honk" {
            if !info.api_addr.is_empty() {
                match self
                    .select_honk_native(&info.api_addr, &info.secret, &group, &node)
                    .await
                {
                    Ok(()) => Ok(()),
                    Err((native_err, allow_clash_fallback)) => {
                        if allow_clash_fallback && has_clash {
                            select_via_clash(&info.clash_addr, &info.secret, &group, &node).await
                        } else {
                            Err(native_err)
                        }
                    }
                }
            } else if has_clash {
                select_via_clash(&info.clash_addr, &info.secret, &group, &node).await
            } else {
                Err("honk api unavailable".to_string())
            }
        } else {
            let clash_target = if has_clash {
                info.clash_addr.as_str()
            } else {
                info.api_addr.as_str()
            };
            if clash_target.is_empty() {
                Err("clash api unavailable".to_string())
            } else {
                select_via_clash(clash_target, &info.secret, &group, &node).await
            }
        };

        match res {
            Ok(()) => {
                self.snapshots.clear();
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "proxyselect",
                    &format!("engine={} group={} node={}", info.engine, group, node),
                );
                json!({
                    "success": true,
                    "running": true,
                    "group": group,
                    "node": node,
                    "engine": info.engine,
                    "message": "ok",
                })
            }
            Err(msg) => err_running(msg),
        }
    }

    async fn select_honk_native(
        &self,
        api_addr: &str,
        secret: &str,
        group: &str,
        node: &str,
    ) -> Result<(), (String, bool)> {
        let (nodes_res, groups_res) = tokio::join!(
            self.honk.http_get_json(api_addr, "/api/v1/nodes", secret),
            self.honk.http_get_json(api_addr, "/api/v1/groups", secret),
        );

        let g_lower = group.to_ascii_lowercase();
        let n_lower = node.to_ascii_lowercase();

        let mut node_id: Option<String> = None;
        if let Ok(ndoc) = nodes_res {
            if let Some(arr) = ndoc.get("nodes").and_then(Value::as_array) {
                let mut ci_hit: Option<String> = None;
                for item in arr {
                    let Some(obj) = item.as_object() else { continue };
                    let id = val_id_str(obj.get("id"));
                    let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
                    if id.is_empty() || name.is_empty() {
                        continue;
                    }
                    if name == node {
                        node_id = Some(id);
                        break;
                    }
                    if ci_hit.is_none() && name.to_ascii_lowercase() == n_lower {
                        ci_hit = Some(id);
                    }
                }
                if node_id.is_none() {
                    node_id = ci_hit;
                }
            }
        }

        let mut group_id: Option<String> = None;
        let mut node_as_group_id: Option<String> = None;
        if let Ok(gdoc) = groups_res {
            let arr = gdoc
                .get("groups")
                .and_then(Value::as_array)
                .or_else(|| gdoc.as_array());
            if let Some(groups) = arr {
                let mut g_ci: Option<String> = None;
                let mut ng_ci: Option<String> = None;
                for item in groups {
                    let Some(obj) = item.as_object() else { continue };
                    let id = val_id_str(obj.get("id"));
                    let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
                    if id.is_empty() || name.is_empty() {
                        continue;
                    }
                    if name == group {
                        group_id = Some(id.clone());
                    } else if g_ci.is_none() && name.to_ascii_lowercase() == g_lower {
                        g_ci = Some(id.clone());
                    }
                    if name == node {
                        node_as_group_id = Some(id);
                    } else if ng_ci.is_none() && name.to_ascii_lowercase() == n_lower {
                        ng_ci = Some(id);
                    }
                }
                if group_id.is_none() {
                    group_id = g_ci;
                }
                if node_as_group_id.is_none() {
                    node_as_group_id = ng_ci;
                }
            }
        }

        let Some(gid) = group_id else {
            return Err((format!("group not found: {group}"), true));
        };

        let mut member_id = node_id.or(node_as_group_id);
        if member_id.is_none() {
            let detail_path = format!("/api/v1/groups/{}", url_encode(&gid));
            if let Ok(detail) = self.honk.http_get_json(api_addr, &detail_path, secret).await {
                if let Some(members) = detail.get("members").and_then(Value::as_array) {
                    for mem in members {
                        let Some(obj) = mem.as_object() else { continue };
                        let mid = val_id_str(obj.get("id"));
                        let mname = obj.get("name").and_then(Value::as_str).unwrap_or("");
                        if !mid.is_empty() && (mname == node || mname.to_ascii_lowercase() == n_lower) {
                            member_id = Some(mid);
                            break;
                        }
                    }
                }
            }
        }

        let Some(mid) = member_id else {
            return Err((format!("node not found: {node}"), true));
        };

        let sel_path = format!("/api/v1/groups/{}/selection", url_encode(&gid));
        let body = json!({ "member_id": mid, "network": "both" });
        match http_put_json_loopback(api_addr, &sel_path, secret, &body).await {
            Ok((200 | 204, _)) => Ok(()),
            Ok((0, msg)) => Err((msg, true)),
            Ok((code, resp)) => Err((parse_api_error(&resp, code), false)),
            Err(msg) => Err((msg, true)),
        }
    }

    // =========================================================================
    // 2. proxybudgetset
    // =========================================================================
    pub(crate) fn rpc_proxybudgetset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("proxybudgetset") {
            return json!({"success": false, "error": e});
        }

        let payload_obj = match extract_payload_object(params, 4096, &["kind", "name"]) {
            Ok(obj) => obj,
            Err(msg) => return err_running(msg),
        };

        let kind = payload_obj
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if kind != "node" && kind != "group" {
            return err_running("kind must be node or group");
        }

        let name = payload_obj
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() || name.len() > 128 || has_ctrl_line_chars(&name) {
            return err_running("invalid name");
        }

        let mult = match payload_obj.get("mult") {
            None | Some(Value::Null) => 1.0,
            Some(v) => match parse_finite_f64(v) {
                Some(n) if (0.1..=20.0).contains(&n) => n,
                _ => return err_running("mult must be 0.1..20"),
            },
        };

        let limit_gb = match payload_obj.get("limit_gb") {
            None | Some(Value::Null) => 0.0,
            Some(v) => match parse_finite_f64(v) {
                Some(n) if (0.0..=100_000.0).contains(&n) => n,
                _ => return err_running("limit_gb must be 0..100000"),
            },
        };

        let path = self.state_path("proxy_budget.json");
        let mut doc = read_json_object_fresh(&path);
        ensure_object_field(&mut doc, "nodes");
        ensure_object_field(&mut doc, "groups");

        let bucket_key = if kind == "node" { "nodes" } else { "groups" };
        if let Some(bucket) = doc.get_mut(bucket_key).and_then(Value::as_object_mut) {
            bucket.insert(
                name.clone(),
                json!({ "mult": mult, "limit_gb": limit_gb }),
            );
        }

        let doc_val = Value::Object(doc);
        if let Err(e) = write_json_atomic(&path, &doc_val, 0o644) {
            return err_running(format!("cannot save proxy budget: {e}"));
        }
        self.invalidate_path(&path);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "proxybudgetset",
            &format!("{kind}:{name} mult={mult} limit_gb={limit_gb}"),
        );

        json!({
            "success": true,
            "running": true,
            "budgets": doc_val,
            "entry": {
                "kind": kind,
                "name": name,
                "mult": mult,
                "limit_gb": limit_gb,
            },
        })
    }

    // =========================================================================
    // 3. proxyledgerprune
    // =========================================================================
    pub(crate) fn rpc_proxyledgerprune(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("proxyledgerprune") {
            return json!({"success": false, "error": e});
        }

        let mode = param_str(params, "mode", "").trim().to_ascii_lowercase();
        if mode != "stale" && mode != "all" {
            return err_running("mode must be stale or all");
        }

        let appstat_path = self.state_path("appstats.json");
        let appstat_tmp = self.tmp_path("zora-appstats.json");
        let mut st = read_json_object_fresh(&self.appstats_read_path());

        if mode == "all" {
            let rg = obj_len(st.get("proxy"));
            let rn = obj_len(st.get("node"));
            let rh = obj_len(st.get("ph"));
            st.insert("proxy".to_string(), json!({}));
            st.insert("node".to_string(), json!({}));
            st.insert("ph".to_string(), json!({}));
            st.insert("pdays".to_string(), json!({}));

            if let Err(e) = write_json_atomic(&appstat_path, &Value::Object(st), 0o644) {
                return err_running(format!("cannot save appstats: {e}"));
            }
            let _ = fs::remove_file(&appstat_tmp);
            self.invalidate_path(&appstat_path);
            self.invalidate_path(&appstat_tmp);
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "proxyledgerprune",
                &format!("mode=all removed_groups={rg} removed_nodes={rn} removed_hosts={rh}"),
            );
            return json!({
                "success": true,
                "running": true,
                "ok": true,
                "mode": "all",
                "removed": rg + rn,
                "removed_groups": rg,
                "removed_nodes": rn,
                "removed_hosts": rh,
            });
        }

        // mode == "stale": prune non-proxy outbounds and zero-byte counters across
        // proxy/node/ph/pdays, plus non-proxy keys in proxy_budget.json.
        let removed_groups = prune_stale_counter_map(st.get_mut("proxy"));
        let removed_nodes = prune_stale_counter_map(st.get_mut("node"));
        let mut removed_hosts = prune_ph_map(st.get_mut("ph"));

        if let Some(pdays) = st.get_mut("pdays").and_then(Value::as_object_mut) {
            for pd in pdays.values_mut() {
                let Some(pd_obj) = pd.as_object_mut() else { continue };
                let _ = prune_stale_counter_map(pd_obj.get_mut("g"));
                let _ = prune_stale_counter_map(pd_obj.get_mut("n"));
                removed_hosts += prune_ph_map(pd_obj.get_mut("h"));
            }
        }

        if let Err(e) = write_json_atomic(&appstat_path, &Value::Object(st), 0o644) {
            return err_running(format!("cannot save appstats: {e}"));
        }
        let _ = fs::remove_file(&appstat_tmp);
        self.invalidate_path(&appstat_path);
        self.invalidate_path(&appstat_tmp);

        let bpath = self.state_path("proxy_budget.json");
        let mut removed_budgets = 0usize;
        if bpath.exists() {
            let mut bdoc = read_json_object_fresh(&bpath);
            removed_budgets += prune_non_proxy_keys(bdoc.get_mut("groups"));
            removed_budgets += prune_non_proxy_keys(bdoc.get_mut("nodes"));
            if removed_budgets > 0 {
                let _ = write_json_atomic(&bpath, &Value::Object(bdoc), 0o644);
                self.invalidate_path(&bpath);
            }
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "proxyledgerprune",
            &format!(
                "mode=stale removed_groups={removed_groups} removed_nodes={removed_nodes} removed_hosts={removed_hosts} removed_budgets={removed_budgets}"
            ),
        );

        json!({
            "success": true,
            "running": true,
            "ok": true,
            "mode": "stale",
            "removed": removed_groups + removed_nodes,
            "removed_groups": removed_groups,
            "removed_nodes": removed_nodes,
            "removed_hosts": removed_hosts,
            "removed_budgets": removed_budgets,
        })
    }

    // =========================================================================
    // 4. autodirectact
    // =========================================================================
    pub(crate) async fn rpc_autodirectact(&self, params: &Value) -> Value {
        self.rpc_autodirectact_inner(params, None).await
    }

    async fn rpc_autodirectact_inner(
        &self,
        params: &Value,
        autodirect_override: Option<bool>,
    ) -> Value {
        if let Err(e) = self.ensure_writable("autodirectact") {
            return json!({"success": false, "error": e});
        }

        let action = param_str(params, "action", "").trim().to_ascii_lowercase();
        let cpath = self.state_path("autodirect.json");

        match action.as_str() {
            "set_config" => {
                let target_obj = if params.get("target").is_some() {
                    match extract_payload_object_key(params, "target", 8192) {
                        Ok(obj) => obj,
                        Err(msg) => return err_running(msg),
                    }
                } else {
                    match params.as_object() {
                        Some(obj) => obj.clone(),
                        None => return err_running("invalid config payload"),
                    }
                };

                let mut raw = read_json_object_fresh(&cpath);
                if let Some(en) = target_obj.get("enabled") {
                    match parse_strict_bool(en) {
                        Some(b) => {
                            raw.insert("enabled".to_string(), Value::Bool(b));
                        }
                        None => return err_running("invalid enabled value"),
                    }
                }

                let num_specs: &[(&str, f64, f64, bool)] = &[
                    ("run_hour", 0.0, 23.0, true),
                    ("max_new", 1.0, 200.0, true),
                    ("retest_max", 0.0, 100.0, true),
                    ("retry_days", 1.0, 90.0, true),
                    ("tls_max", 0.5, 30.0, false),
                    ("probe_timeout", 3.0, 60.0, true),
                ];
                for &(key, lo, hi, is_int) in num_specs {
                    if let Some(v) = target_obj.get(key) {
                        let Some(n) = parse_finite_f64(v) else {
                            return err_running(format!("invalid {key}"));
                        };
                        let clamped = n.clamp(lo, hi);
                        let out_val = if is_int {
                            json!(clamped.round() as i64)
                        } else {
                            json!((clamped * 100.0).round() / 100.0)
                        };
                        raw.insert(key.to_string(), out_val);
                    }
                }

                if let Some(excl) = target_obj.get("exclude") {
                    let Some(arr) = excl.as_array() else {
                        return err_running("invalid exclude list");
                    };
                    let norm = normalize_autodirect_exclude(arr);
                    raw.insert("exclude".to_string(), json!(norm));
                }

                for gkey in ["source_group", "target_group"] {
                    if let Some(gv) = target_obj.get(gkey) {
                        let Some(gs) = gv.as_str().filter(|s| valid_honk_group(s)) else {
                            return err_running(format!("invalid {gkey}"));
                        };
                        raw.insert(gkey.to_string(), Value::String(gs.to_string()));
                    }
                }

                if let Some(pv) = target_obj.get("provider_name") {
                    let Some(ps) = pv.as_str() else {
                        return err_running("invalid provider_name");
                    };
                    let trimmed = ps.trim();
                    if trimmed.is_empty() {
                        raw.remove("provider_name");
                    } else if valid_provider_name(trimmed) {
                        raw.insert(
                            "provider_name".to_string(),
                            Value::String(trimmed.to_string()),
                        );
                    } else {
                        return err_running("invalid provider_name");
                    }
                }

                if let Some(ppv) = target_obj.get("provider_path") {
                    let Some(pps) = ppv.as_str() else {
                        return err_running("invalid provider_path");
                    };
                    let trimmed = pps.trim();
                    if trimmed.is_empty() {
                        raw.remove("provider_path");
                    } else {
                        match crate::rpc_policy::validate_provider_path_on_disk(trimmed) {
                            Ok(valid) => {
                                raw.insert("provider_path".to_string(), Value::String(valid));
                            }
                            Err(msg) => return err_running(format!("invalid provider_path: {msg}")),
                        }
                    }
                }

                let normalized = normalize_autodirect_cfg(&raw);
                if let Err(e) = write_json_atomic(&cpath, &normalized, 0o644) {
                    return err_running(format!("cannot save autodirect config: {e}"));
                }
                self.invalidate_path(&cpath);
                append_evlog(&self.cfg.tmp_dir, "info", "autodirectact", "set_config");
                json!({
                    "success": true,
                    "running": true,
                    "config": normalized,
                    "enabled": normalized["enabled"],
                    "run_hour": normalized["run_hour"],
                })
            }

            "set_enabled" | "toggle" => {
                let mut raw = read_json_object_fresh(&cpath);
                let cur_enabled = raw.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                let new_val = if action == "toggle" {
                    match params.get("target") {
                        None | Some(Value::Null) => !cur_enabled,
                        Some(Value::String(s)) if s.trim().is_empty() => !cur_enabled,
                        Some(v) => match parse_strict_bool(v) {
                            Some(b) => b,
                            None => return err_running("invalid enabled value"),
                        },
                    }
                } else {
                    match params.get("target").and_then(parse_strict_bool) {
                        Some(b) => b,
                        None => return err_running("invalid enabled value"),
                    }
                };
                raw.insert("enabled".to_string(), Value::Bool(new_val));
                let normalized = normalize_autodirect_cfg(&raw);
                if let Err(e) = write_json_atomic(&cpath, &normalized, 0o644) {
                    return err_running(format!("cannot save autodirect config: {e}"));
                }
                self.invalidate_path(&cpath);
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "autodirectact",
                    &format!("{action} enabled={new_val}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "ok": true,
                    "action": action,
                    "enabled": new_val,
                })
            }

            "set_hour" => {
                let raw_h = param_str(params, "target", "").trim().to_string();
                if raw_h.is_empty() || !raw_h.bytes().all(|b| b.is_ascii_digit()) {
                    return err_running("invalid run_hour");
                }
                let Ok(hr) = raw_h.parse::<u64>() else {
                    return err_running("invalid run_hour");
                };
                if hr > 23 {
                    return err_running("run_hour must be 0..23");
                }
                let mut raw = read_json_object_fresh(&cpath);
                raw.insert("run_hour".to_string(), json!(hr));
                let normalized = normalize_autodirect_cfg(&raw);
                if let Err(e) = write_json_atomic(&cpath, &normalized, 0o644) {
                    return err_running(format!("cannot save autodirect config: {e}"));
                }
                self.invalidate_path(&cpath);
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "autodirectact",
                    &format!("set_hour run_hour={hr}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "ok": true,
                    "action": "set_hour",
                    "run_hour": hr,
                })
            }

            "ignore" => {
                let target = param_str(params, "target", "").trim().to_string();
                if !valid_safe_target(&target) {
                    return err_running("invalid target");
                }
                let lower = target.to_ascii_lowercase();
                let fpath = self.state_path("final_seen.json");
                let ftmp = self.tmp_path("zora-final-seen.json");
                let mut fw = read_json_object_fresh(&self.final_seen_read_path());
                ensure_object_field(&mut fw, "seen");
                ensure_object_field(&mut fw, "pending");
                fw.entry("hour".to_string()).or_insert_with(|| json!(0));
                if let Some(seen) = fw.get_mut("seen").and_then(Value::as_object_mut) {
                    seen.remove(&target);
                    seen.remove(&lower);
                }
                if let Some(pend) = fw.get_mut("pending").and_then(Value::as_object_mut) {
                    pend.remove(&target);
                    pend.remove(&lower);
                }
                if let Err(e) = write_json_atomic(&fpath, &Value::Object(fw), 0o644) {
                    return err_running(format!("cannot save final_seen: {e}"));
                }
                let _ = fs::remove_file(&ftmp);
                self.invalidate_path(&fpath);
                self.invalidate_path(&ftmp);

                // Also remove from priority queue (no-op if file missing).
                let dequeued = match self.remove_autodirect_priority_entry(&lower) {
                    Ok(v) => v,
                    Err(e) => return err_running(e),
                };

                // Persist domain ignores in autodirect.json exclude so nightly runs never re-probe/promote them.
                let mut excluded_added = false;
                if valid_domain_token(&lower) {
                    let cfg_path = self.state_path("autodirect.json");
                    let mut raw_cfg = read_json_object_fresh(&cfg_path);
                    let mut excludes: Vec<String> = raw_cfg
                        .get("exclude")
                        .and_then(Value::as_array)
                        .map(|a| normalize_autodirect_exclude(a))
                        .unwrap_or_default();
                    if !excludes.iter().any(|d| d == &lower) {
                        excludes.push(lower.clone());
                        excludes.sort();
                        raw_cfg.insert(
                            "exclude".to_string(),
                            Value::Array(excludes.into_iter().map(Value::String).collect()),
                        );
                        if let Err(e) = write_json_atomic(&cfg_path, &Value::Object(raw_cfg), 0o644)
                        {
                            return err_running(format!("cannot save autodirect config: {e}"));
                        }
                        self.invalidate_path(&cfg_path);
                        excluded_added = true;
                    }
                }

                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "autodirectact",
                    &format!("ignore target={target} dequeued={dequeued} excluded={excluded_added}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "action": "ignore",
                    "target": target,
                    "dequeued": dequeued,
                    "excluded": excluded_added,
                })
            }

            "prioritize" | "promote" | "add" | "unprioritize" | "remove" => {
                let autodirect_ok = match autodirect_override {
                    Some(v) => v,
                    None => {
                        let engine = self.honk.detect_engine().await;
                        self.probe_autodirect_adapter(&engine).await.writable
                    }
                };
                if !autodirect_ok {
                    return err_running("autodirect unavailable");
                }
                let target = param_str(params, "target", "").trim().to_ascii_lowercase();
                if !valid_domain_token(&target) {
                    return err_running("invalid domain target");
                }
                let is_add = matches!(action.as_str(), "prioritize" | "promote" | "add");
                let pri_path = self.state_path("autodirect-priority.txt");
                let existing = read_string_bounded(&pri_path, 512 * 1024).unwrap_or_default();
                let mut lines: Vec<String> = Vec::new();
                let mut exists = false;
                for raw_line in existing.lines() {
                    let clean = raw_line.trim_end_matches('\r');
                    let trimmed = clean.trim();
                    if !trimmed.is_empty()
                        && !trimmed.starts_with('#')
                        && trimmed.eq_ignore_ascii_case(&target)
                    {
                        exists = true;
                        if is_add {
                            lines.push(clean.to_string());
                        }
                    } else {
                        lines.push(clean.to_string());
                    }
                }
                if is_add && !exists {
                    lines.push(target.clone());
                }
                let mut body = lines.join("\n");
                if !body.is_empty() {
                    body.push('\n');
                }
                if let Err(e) = write_text_atomic(&pri_path, &body, 0o644) {
                    return err_running(format!("cannot write priority file: {e}"));
                }
                self.invalidate_path(&pri_path);

                // If removing, also clean target from autodirect_state.json members if present.
                if action == "remove" {
                    let st_path = self.state_path("autodirect_state.json");
                    if st_path.exists() {
                        let mut ad_st = read_json_object_fresh(&st_path);
                        let removed = ad_st
                            .get_mut("members")
                            .and_then(Value::as_object_mut)
                            .and_then(|m| m.remove(&target))
                            .is_some();
                        if removed {
                            ad_st.insert("updated".to_string(), json!(now_unix_secs()));
                            let _ = write_json_atomic(&st_path, &Value::Object(ad_st), 0o644);
                            self.invalidate_path(&st_path);
                        }
                    }
                }

                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "autodirectact",
                    &format!("{action} target={target}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "action": action,
                    "target": target,
                })
            }

            "probe_one" => {
                let target = param_str(params, "target", "").trim().to_ascii_lowercase();
                if !valid_domain_token(&target) || target.parse::<IpAddr>().is_ok() {
                    return err_running("invalid domain target");
                }
                if !Path::new(AUTODIRECT_BIN).exists() {
                    return err_running("未安装 /usr/sbin/zora-autodirect");
                }
                if is_autodirect_running() {
                    return err_running("AutoDirect 正在运行中，请稍候");
                }
                let (subcmd, timeout_secs) = ("probe", 30);
                let (code, stdout, stderr) =
                    match run_cmd_bounded(AUTODIRECT_BIN, &[subcmd, &target], timeout_secs).await {
                        Ok(res) => res,
                        Err(e) => return err_running(e),
                    };
                let line = stdout
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("")
                    .trim();
                let parsed: Value = match serde_json::from_str::<Value>(line) {
                    Ok(v) if v.is_object() => v,
                    _ => {
                        let detail = stderr.trim();
                        let msg = if !detail.is_empty() {
                            format!(
                                "zora-autodirect {subcmd} failed (rc={code}): {}",
                                detail.chars().take(200).collect::<String>()
                            )
                        } else {
                            format!("zora-autodirect {subcmd} returned invalid json (rc={code})")
                        };
                        return err_running(msg);
                    }
                };
                if parsed.get("success").and_then(Value::as_bool) != Some(true) {
                    let msg = parsed
                        .get("error")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("zora-autodirect {subcmd} failed (rc={code})"));
                    return err_running(msg);
                }
                let ok = parsed.get("ok").and_then(Value::as_bool).unwrap_or(false);
                let grade = parsed.get("grade").and_then(Value::as_str).unwrap_or("");
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "autodirectact",
                    &format!("probe_one target={target} ok={ok} grade={grade}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "probe": parsed,
                })
            }
            "add_member" => {
                let target = param_str(params, "target", "").trim().to_ascii_lowercase();
                if !valid_domain_token(&target) || target.parse::<IpAddr>().is_ok() {
                    return err_running("invalid domain target");
                }
                self.add_autodirect_member(&target).await
            }

            "route_to" => {
                let target = param_str(params, "target", "").trim().to_ascii_lowercase();
                if !valid_domain_token(&target) || target.parse::<IpAddr>().is_ok() {
                    return err_running("invalid domain target");
                }
                let group = param_str(params, "group", "").trim().to_string();
                if group.is_empty()
                    || group.len() > 128
                    || group.bytes().any(|b| b < 0x20 || b == 0x7f)
                {
                    return err_running("invalid group");
                }
                let engine = self.honk.detect_engine().await;
                let raw_cfg = read_json_object_fresh(&cpath);
                let ad_cfg = normalize_autodirect_cfg(&raw_cfg);
                let target_group = ad_cfg
                    .get("target_group")
                    .and_then(Value::as_str)
                    .unwrap_or("AutoDirect");
                if group == target_group
                    || (engine.engine != "honk"
                        && engine.engine != "none"
                        && group.eq_ignore_ascii_case("direct"))
                {
                    let mut res = self.add_autodirect_member(&target).await;
                    if res.get("success").and_then(Value::as_bool) == Some(true) {
                        res["action"] = json!("route_to");
                        res["group"] = json!(group);
                        // Clear any prior manual route override so state stays consistent.
                        let mpath = self.state_path("manual_routes.json");
                        if mpath.exists() {
                            let mut mr = read_json_object_fresh(&mpath);
                            if mr.remove(&target).is_some() {
                                let _ = write_json_atomic(&mpath, &Value::Object(mr), 0o644);
                                self.invalidate_path(&mpath);
                            }
                        }
                    }
                    return res;
                }

                if engine.engine != "honk" && engine.engine != "none" {
                    return err_running(format!(
                        "{} 暂仅支持分流至直连（AutoDirect / DIRECT），不支持自定义规则组 '{group}'",
                        engine.label
                    ));
                }

                if !valid_honk_group(&group) {
                    return err_running("invalid group");
                }

                if engine.engine == "none" {
                    return err_running("未检测到代理内核");
                }

                let rule = format!("domain(full: {target}) -> {group}");
                if let Err(e) = self.apply_honk_manual_route(&target, &group).await {
                    return err_running(e);
                }

                // Persist manual route map so autodirectview filters it out.
                let mpath = self.state_path("manual_routes.json");
                let mut mr = read_json_object_fresh(&mpath);
                mr.insert(target.clone(), Value::String(group.clone()));
                if let Err(e) = write_json_atomic(&mpath, &Value::Object(mr), 0o644) {
                    return err_running(format!("cannot save manual_routes: {e}"));
                }
                self.invalidate_path(&mpath);

                let dequeued = self.cleanup_autodirect_candidate(&target);
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "autodirectact",
                    &format!("route_to target={target} group={group} rule={rule} dequeued={dequeued}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "action": "route_to",
                    "target": target,
                    "group": group,
                    "rule": rule,
                    "dequeued": dequeued,
                })
            }

            "run" | "dry_run" => {
                if !Path::new(AUTODIRECT_BIN).exists() {
                    return err_running("未安装 /usr/sbin/zora-autodirect");
                }
                if is_autodirect_running() {
                    return err_running("AutoDirect 正在运行中，请稍候");
                }
                let (subcmd, log_path, append) = if action == "run" {
                    ("run", self.state_path("autodirect.log"), true)
                } else {
                    ("dry", self.tmp_path("zora-autodirect-dry.log"), false)
                };
                #[cfg(unix)]
                if fs::symlink_metadata(&log_path).is_ok_and(|m| m.file_type().is_symlink()) {
                    return err_running("refused: autodirect log path is a symlink");
                }
                let mut opts = fs::OpenOptions::new();
                opts.create(true)
                    .write(true)
                    .append(append)
                    .truncate(!append);
                #[cfg(unix)]
                opts.custom_flags(libc::O_NOFOLLOW).mode(0o644);
                let log_file = opts.open(&log_path);
                let Ok(lf) = log_file else {
                    return err_running("cannot open autodirect log file");
                };
                let Ok(lf_err) = lf.try_clone() else {
                    return err_running("cannot clone autodirect log handle");
                };
                let spawn_res = Command::new(AUTODIRECT_BIN)
                    .arg(subcmd)
                    .stdin(Stdio::null())
                    .stdout(Stdio::from(lf))
                    .stderr(Stdio::from(lf_err))
                    .spawn();
                match spawn_res {
                    Ok(mut child) => {
                        tokio::spawn(async move {
                            let _ = child.wait().await;
                        });
                        append_evlog(
                            &self.cfg.tmp_dir,
                            "info",
                            "autodirectact",
                            &format!("started {subcmd}"),
                        );
                        json!({
                            "success": true,
                            "running": true,
                            "started": true,
                            "action": action,
                        })
                    }
                    Err(e) => err_running(format!("failed to start zora-autodirect: {e}")),
                }
            }

            _ => err_running("invalid action"),
        }
    }

    // =========================================================================
    // 5. wgadd
    // =========================================================================
    pub(crate) async fn rpc_wgadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wgadd") {
            return json!({"success": false, "error": e});
        }
        if let Err(resp) = self.ensure_wg_enabled() {
            return resp;
        }

        let mut name = sanitize_peer_name(&param_str(params, "name", ""));
        let mut backend = match self.load_wg_backend() {
            Ok(b) => b,
            Err(e) => return err_running(e),
        };

        let (priv_key, pub_key) = match generate_wg_keypair().await {
            Ok(pair) => pair,
            Err(e) => return err_running(e),
        };

        let Some((ip, subnet)) = alloc_wg_peer_ip(&backend.addresses(), &backend.peers()) else {
            return err_running("no free address left in the tunnel subnet");
        };
        if name.is_empty() {
            let last_octet = ip.rsplit('.').next().unwrap_or("2");
            name = format!("device-{last_octet}");
        }

        let aips = vec![format!("{ip}/32")];
        backend.add_peer(WgFullPeer {
            public_key: pub_key.clone(),
            preshared_key: None,
            allowed_ips: aips.clone(),
            endpoint: None,
            persistent_keepalive: None,
        });

        if let Err(e) = self.save_wg_backend(&backend) {
            return err_running(e);
        }

        // Best-effort UAPI hot-apply if wireguard-go socket is live.
        if self.cfg.wg_sock_path.exists() {
            let _ = uapi_apply_peer(&self.cfg.wg_sock_path, &pub_key, &aips, false).await;
        }

        let peers_path = self.state_path("wg-peers.json");
        let mut meta = read_json_object_fresh(&peers_path);
        ensure_object_field(&mut meta, "peers");
        if let Some(pm) = meta.get_mut("peers").and_then(Value::as_object_mut) {
            pm.insert(pub_key.clone(), json!({ "name": name }));
        }
        let server_pub = meta
            .get("server_public_key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if let Err(e) = write_json_atomic(&peers_path, &Value::Object(meta), 0o600) {
            return err_running(format!("writing wg-peers.json failed: {e}"));
        }
        self.invalidate_path(&peers_path);

        let listen_port = backend.listen_port().unwrap_or(443);
        let mtu = backend.mtu();
        let mut conf_lines = vec![
            "[Interface]".to_string(),
            format!("PrivateKey = {priv_key}"),
            format!("Address = {ip}/32"),
            "DNS = 192.168.1.1".to_string(),
        ];
        if let Some(m) = mtu {
            conf_lines.push(format!("MTU = {m}"));
        }
        conf_lines.push(String::new());
        conf_lines.push("[Peer]".to_string());
        conf_lines.push(format!("PublicKey = {server_pub}"));
        conf_lines.push(format!("Endpoint = :{listen_port}"));
        conf_lines.push(format!("AllowedIPs = 192.168.1.0/24, {subnet}"));
        conf_lines.push("PersistentKeepalive = 25".to_string());
        conf_lines.push(String::new());
        let client_config = conf_lines.join("\n");

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "wgadd",
            &format!("peer={name} ip={ip}/32"),
        );

        json!({
            "success": true,
            "running": true,
            "name": name,
            "public_key": pub_key,
            "private_key": priv_key,
            "address": format!("{ip}/32"),
            "config": client_config,
        })
    }

    // =========================================================================
    // 6. wgdel
    // =========================================================================
    pub(crate) async fn rpc_wgdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wgdel") {
            return json!({"success": false, "error": e});
        }
        if let Err(resp) = self.ensure_wg_enabled() {
            return resp;
        }

        let pubkey = read_pubkey_param(params);
        if !valid_wg_pubkey(&pubkey) {
            return err_running("bad public key");
        }

        let mut backend = match self.load_wg_backend() {
            Ok(b) => b,
            Err(e) => return err_running(e),
        };
        if !backend.remove_peer(&pubkey) {
            return err_running("peer not found");
        }
        if let Err(e) = self.save_wg_backend(&backend) {
            return err_running(e);
        }

        if self.cfg.wg_sock_path.exists() {
            let _ = uapi_apply_peer(&self.cfg.wg_sock_path, &pubkey, &[], true).await;
        }

        let peers_path = self.state_path("wg-peers.json");
        if peers_path.exists() {
            let mut meta = read_json_object_fresh(&peers_path);
            if let Some(pm) = meta.get_mut("peers").and_then(Value::as_object_mut) {
                pm.remove(&pubkey);
            }
            let _ = write_json_atomic(&peers_path, &Value::Object(meta), 0o600);
            self.invalidate_path(&peers_path);
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "wgdel",
            &format!("removed pubkey={pubkey}"),
        );

        json!({
            "success": true,
            "running": true,
            "removed": pubkey,
        })
    }

    // =========================================================================
    // 7. wgpeerips
    // =========================================================================
    pub(crate) async fn rpc_wgpeerips(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wgpeerips") {
            return json!({"success": false, "error": e});
        }
        if let Err(resp) = self.ensure_wg_enabled() {
            return resp;
        }

        let pubkey = read_pubkey_param(params);
        if !valid_wg_pubkey(&pubkey) {
            return err_running("bad public key");
        }

        let raw_ips = param_csv(params, "allowed_ips");
        if raw_ips.is_empty() {
            return err_running("allowed_ips must not be empty");
        }

        let mut norm: Vec<String> = Vec::with_capacity(raw_ips.len());
        let mut seen: HashSet<String> = HashSet::new();
        for item in &raw_ips {
            let Some(cidr) = validate_cidr4(item) else {
                return err_running(format!("invalid IPv4 CIDR in allowed_ips: {item}"));
            };
            if seen.insert(cidr.clone()) {
                norm.push(cidr);
            }
        }

        let mut backend = match self.load_wg_backend() {
            Ok(b) => b,
            Err(e) => return err_running(e),
        };
        if !backend.set_peer_allowed_ips(&pubkey, &norm) {
            return err_running("peer not found");
        }
        if let Err(e) = self.save_wg_backend(&backend) {
            return err_running(e);
        }

        if self.cfg.wg_sock_path.exists() {
            let _ = uapi_apply_peer(&self.cfg.wg_sock_path, &pubkey, &norm, false).await;
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "wgpeerips",
            &format!("pubkey={pubkey} allowed_ips={}", norm.join(",")),
        );

        json!({
            "success": true,
            "running": true,
            "public_key": pubkey,
            "allowed_ips": norm,
        })
    }

    // =========================================================================
    // 8. wgrename
    // =========================================================================
    pub(crate) fn rpc_wgrename(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wgrename") {
            return json!({"success": false, "error": e});
        }
        if let Err(resp) = self.ensure_wg_enabled() {
            return resp;
        }

        let pubkey = read_pubkey_param(params);
        if !valid_wg_pubkey(&pubkey) {
            return err_running("bad public key");
        }

        let name = sanitize_peer_name(&param_str(params, "name", ""));
        let backend = match self.load_wg_backend() {
            Ok(b) => b,
            Err(e) => return err_running(e),
        };
        if !backend.has_peer(&pubkey) {
            return err_running("peer not found");
        }

        let peers_path = self.state_path("wg-peers.json");
        let mut meta = read_json_object_fresh(&peers_path);
        ensure_object_field(&mut meta, "peers");
        if let Some(pm) = meta.get_mut("peers").and_then(Value::as_object_mut) {
            if name.is_empty() {
                pm.remove(&pubkey);
            } else {
                pm.insert(pubkey.clone(), json!({ "name": name }));
            }
        }
        if let Err(e) = write_json_atomic(&peers_path, &Value::Object(meta), 0o600) {
            return err_running(format!("writing the names file failed: {e}"));
        }
        self.invalidate_path(&peers_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "wgrename",
            &format!("pubkey={pubkey} name={name}"),
        );

        json!({
            "success": true,
            "running": true,
            "public_key": pubkey,
            "name": name,
        })
    }

    // =========================================================================
    // 9. wgset
    // =========================================================================
    pub(crate) async fn rpc_wgset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wgset") {
            return json!({"success": false, "error": e});
        }
        if let Err(resp) = self.ensure_wg_enabled() {
            return resp;
        }

        let mut backend = match self.load_wg_backend() {
            Ok(b) => b,
            Err(e) => return err_running(e),
        };

        let mut changed = false;
        let mut port_changed = false;
        let mut addr_changed = false;
        let mut mtu_changed = false;

        if let Some(pv) = non_empty_param(params, "listen_port") {
            let Some(port) = parse_strict_u16(pv).filter(|&p| p >= 1) else {
                return err_running("listen_port must be an integer between 1 and 65535");
            };
            backend.set_listen_port(port);
            changed = true;
            port_changed = true;
        }

        if let Some(av) = non_empty_param(params, "address") {
            let addr_raw = av.as_str().unwrap_or("");
            let Some(norm) = validate_cidr4(addr_raw) else {
                return err_running("address must be a single IPv4 CIDR, e.g. 10.66.0.1/24");
            };
            backend.set_address(norm);
            changed = true;
            addr_changed = true;
        }

        if let Some(mv) = non_empty_param(params, "mtu") {
            let Some(mtu) = parse_strict_u16(mv).filter(|&m| (1280..=1500).contains(&m)) else {
                return err_running("mtu must be an integer between 1280 and 1500");
            };
            backend.set_mtu(mtu);
            changed = true;
            mtu_changed = true;
        }

        if !changed {
            return err_running("nothing to change: no fields provided");
        }

        if let Err(e) = self.save_wg_backend(&backend) {
            return err_running(e);
        }

        if port_changed && self.cfg.wg_sock_path.exists() {
            if let Some(port) = backend.listen_port() {
                let _ = uapi_set_raw(
                    &self.cfg.wg_sock_path,
                    &format!("set=1\nlisten_port={port}\n\n"),
                )
                .await;
            }
        }

        if addr_changed || mtu_changed {
            let peers_path = self.state_path("wg-peers.json");
            let mut meta = read_json_object_fresh(&peers_path);
            ensure_object_field(&mut meta, "peers");
            if addr_changed {
                meta.insert("address".to_string(), json!(backend.addresses()));
            }
            if mtu_changed {
                meta.insert("mtu".to_string(), json!(backend.mtu()));
            }
            if let Err(e) = write_json_atomic(&peers_path, &Value::Object(meta), 0o600) {
                return err_running(format!("writing wg-peers.json failed: {e}"));
            }
            self.invalidate_path(&peers_path);
        }

        let port = backend.listen_port();
        let listening = port.map(udp_port_listening).unwrap_or(false);
        let procs = scan_procs();
        let service_running = self.cfg.wg_sock_path.exists()
            || Path::new("/sys/class/net/wg0").exists()
            || proc_find_pid_by_cmdline(&procs, "wireguard-go").is_some()
            || proc_find_pid_by_cmdline(&procs, "wg-home/config.json").is_some();

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "wgset",
            &format!(
                "engine={} port={:?} mtu={:?}",
                backend.engine_name(),
                port,
                backend.mtu()
            ),
        );

        json!({
            "success": true,
            "running": true,
            "engine": backend.engine_name(),
            "listen_port": port,
            "addresses": backend.addresses(),
            "mtu": backend.mtu(),
            "listening": listening,
            "service_running": service_running,
            "enabled": probe_wg_autostart_enabled(&self.cfg.uci_dir),
        })
    }

    // =========================================================================
    // 10. wgservice
    // =========================================================================
    pub(crate) async fn rpc_wgservice(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wgservice") {
            return json!({"success": false, "error": e});
        }
        if let Err(resp) = self.ensure_wg_enabled() {
            return resp;
        }

        let action = param_str(params, "action", "").trim().to_ascii_lowercase();
        if !matches!(
            action.as_str(),
            "start" | "stop" | "restart" | "reload" | "enable" | "disable"
        ) {
            return err_running(format!("unknown service action: {action}"));
        }

        if !Path::new(WG_INIT_SCRIPT).exists() {
            return err_running(format!("{WG_INIT_SCRIPT} not found"));
        }

        match run_cmd_bounded(WG_INIT_SCRIPT, &[action.as_str()], 15).await {
            Ok((0, _out, _err)) => {
                self.snapshots.clear();
                let port = self
                    .load_wg_backend()
                    .ok()
                    .and_then(|b| b.listen_port());
                let listening = port.map(udp_port_listening).unwrap_or(false);
                let procs = scan_procs();
                let service_running = self.cfg.wg_sock_path.exists()
                    || Path::new("/sys/class/net/wg0").exists()
                    || proc_find_pid_by_cmdline(&procs, "wireguard-go").is_some()
                    || proc_find_pid_by_cmdline(&procs, "wg-home/config.json").is_some();
                let enabled = probe_wg_autostart_enabled(&self.cfg.uci_dir);

                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "wgservice",
                    &format!("action={action} listening={listening} enabled={enabled}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "action": action,
                    "listening": listening,
                    "service_running": service_running,
                    "enabled": enabled,
                })
            }
            Ok((code, _out, err)) => {
                let detail = err.trim();
                let msg = if detail.is_empty() {
                    format!("{WG_INIT_SCRIPT} {action} exited with code {code}")
                } else {
                    format!("{WG_INIT_SCRIPT} {action} failed (rc={code}): {detail}")
                };
                err_running(msg)
            }
            Err(e) => err_running(e),
        }
    }

    // =========================================================================
    // 11. geoipset
    // =========================================================================
    pub(crate) fn rpc_geoipset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("geoipset") {
            return json!({"success": false, "error": e});
        }

        let cfg_obj = match extract_payload_object(params, 4096, &["v4_path", "v6_path"]) {
            Ok(obj) => obj,
            Err(msg) => return err_running(msg),
        };

        let cfg_path = self.state_path("geoip.json");
        let cur = read_json_object_fresh(&cfg_path);
        let mut new_v4 = cur
            .get("v4_path")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let mut new_v6 = cur
            .get("v6_path")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();

        if let Some(v) = cfg_obj.get("v4_path") {
            let Some(s) = v.as_str() else {
                return err_running("v4_path: invalid path");
            };
            match validate_geoip_custom_path(s, IpFamily::V4) {
                Ok(p) => new_v4 = p,
                Err(e) => return err_running(format!("v4_path: {e}")),
            }
        }
        if let Some(v) = cfg_obj.get("v6_path") {
            let Some(s) = v.as_str() else {
                return err_running("v6_path: invalid path");
            };
            match validate_geoip_custom_path(s, IpFamily::V6) {
                Ok(p) => new_v6 = p,
                Err(e) => return err_running(format!("v6_path: {e}")),
            }
        }

        let saved = json!({
            "v4_path": new_v4,
            "v6_path": new_v6,
        });
        if let Err(e) = write_json_atomic(&cfg_path, &saved, 0o644) {
            return err_running(format!("failed to save geoip config: {e}"));
        }
        self.invalidate_path(&cfg_path);
        self.geoip.close_all();

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "geoipset",
            &format!("v4_path={new_v4} v6_path={new_v6}"),
        );

        json!({
            "success": true,
            "running": true,
            "config": saved,
        })
    }

    // =========================================================================
    // 12. geoipdownload
    // =========================================================================
    pub(crate) async fn rpc_geoipdownload(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("geoipdownload") {
            return json!({"success": false, "error": e});
        }

        let mut preset_id = param_str(params, "id", "").trim().to_string();
        if preset_id.is_empty() {
            preset_id = param_str(params, "preset_id", "").trim().to_string();
        }
        let custom_url = param_str(params, "url", "").trim().to_string();

        let (dl_id, url, expected_family, preset_filename) =
            if !preset_id.is_empty() && !preset_id.eq_ignore_ascii_case("custom") {
                let Some(pr) = GEOIP_PRESETS.iter().find(|p| p.id == preset_id) else {
                    return err_running(format!("unknown preset: {preset_id}"));
                };
                (
                    pr.id.to_string(),
                    pr.url.to_string(),
                    Some(pr.family),
                    pr.filename.to_string(),
                )
            } else if !custom_url.is_empty() {
                let safe = match validate_external_url(&custom_url) {
                    Ok(u) => u,
                    Err(e) => return err_running(e),
                };
                ("custom".to_string(), safe, None, String::new())
            } else {
                return err_running("preset_id or custom_url required");
            };

        // Always enforce SSRF guard even on preset URLs.
        let safe_url = match validate_external_url(&url) {
            Ok(u) => u,
            Err(e) => return err_running(e),
        };

        let dl_status_path = self.tmp_path("zora-geoip-dl.json");
        let now = now_unix_secs();
        let existing_dl = read_json_object_fresh(&dl_status_path);
        if existing_dl.get("state").and_then(Value::as_str) == Some("downloading") {
            let ts = existing_dl
                .get("ts")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if ts > 0 && now.saturating_sub(ts) <= 600 {
                return err_running("another GeoIP download is already in progress");
            }
        }

        let expected_fam_str = expected_family.map(family_str).unwrap_or("");
        let _ = write_json_atomic(
            &dl_status_path,
            &json!({
                "state": "downloading",
                "id": dl_id,
                "url": safe_url,
                "family": expected_fam_str,
                "ts": now,
                "error": "",
            }),
            0o644,
        );
        self.invalidate_path(&dl_status_path);

        let seq = GEOIP_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_file = self.tmp_path(&format!(
            "zora-geoip-dl-{}-{}-{seq}.xdb",
            std::process::id(),
            now
        ));

        if let Err(e) =
            http_download_to_file(&safe_url, &tmp_file, MAX_GEOIP_DL_BYTES, GEOIP_DL_TIMEOUT_SECS)
                .await
        {
            let _ = fs::remove_file(&tmp_file);
            self.write_geoip_dl_error(&dl_status_path, &dl_id, expected_fam_str, &e);
            return err_running(e);
        }

        // Verify 256-byte .xdb header BEFORE atomic install into state_dir/ipdb.
        let info = match inspect_xdb(&tmp_file) {
            Ok(i) if i.ok => i,
            Ok(_) => {
                let _ = fs::remove_file(&tmp_file);
                let msg = "invalid xdb file".to_string();
                self.write_geoip_dl_error(&dl_status_path, &dl_id, expected_fam_str, &msg);
                return err_running(msg);
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp_file);
                let msg = format!("invalid xdb header: {e}");
                self.write_geoip_dl_error(&dl_status_path, &dl_id, expected_fam_str, &msg);
                return err_running(msg);
            }
        };

        if let Some(exp) = expected_family {
            if info.family != exp {
                let _ = fs::remove_file(&tmp_file);
                let msg = format!(
                    "expected {} xdb, got {}",
                    family_str(exp),
                    family_str(info.family)
                );
                self.write_geoip_dl_error(&dl_status_path, &dl_id, family_str(exp), &msg);
                return err_running(msg);
            }
        }

        let fname = if !preset_filename.is_empty() {
            preset_filename
        } else if info.family == IpFamily::V6 {
            "custom_v6.xdb".to_string()
        } else {
            "custom_v4.xdb".to_string()
        };

        let managed_dir = self.state_path("ipdb");
        let target = match resolve_safe_child_path(&managed_dir, &fname) {
            Ok(p) => p,
            Err(e) => {
                let _ = fs::remove_file(&tmp_file);
                self.write_geoip_dl_error(&dl_status_path, &dl_id, family_str(info.family), &e);
                return err_running(e);
            }
        };

        if let Err(e) = install_binary_atomic(&tmp_file, &target, 0o644) {
            let _ = fs::remove_file(&tmp_file);
            self.write_geoip_dl_error(&dl_status_path, &dl_id, family_str(info.family), &e);
            return err_running(e);
        }

        self.geoip.close_all();
        self.invalidate_path(&target);

        let target_str = target.to_string_lossy().into_owned();
        let fam_str = family_str(info.family);
        let _ = write_json_atomic(
            &dl_status_path,
            &json!({
                "state": "done",
                "id": dl_id,
                "family": fam_str,
                "path": target_str,
                "size": info.size,
                "version": info.version,
                "ts": now_unix_secs(),
                "error": "",
            }),
            0o644,
        );
        self.invalidate_path(&dl_status_path);

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "geoipdownload",
            &format!("id={dl_id} family={fam_str} path={target_str} size={}", info.size),
        );

        json!({
            "success": true,
            "running": true,
            "id": dl_id,
            "family": fam_str,
            "path": target_str,
            "size": info.size,
            "version": info.version,
            "url": safe_url,
        })
    }

    fn write_geoip_dl_error(&self, path: &Path, dl_id: &str, family: &str, reason: &str) {
        let _ = write_json_atomic(
            path,
            &json!({
                "state": "error",
                "id": dl_id,
                "family": family,
                "ts": now_unix_secs(),
                "error": reason,
            }),
            0o644,
        );
        self.invalidate_path(path);
    }

    // =========================================================================
    // 13. geoipdel
    // =========================================================================
    pub(crate) fn rpc_geoipdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("geoipdel") {
            return json!({"success": false, "error": e});
        }

        let target = param_str(params, "target", "").trim().to_string();
        if target.is_empty() {
            return err_running("target required");
        }

        let managed_dir = self.state_path("ipdb");
        let targets: Vec<PathBuf> = match target.as_str() {
            "ip2region_v4" => vec![managed_dir.join("ip2region_v4.xdb")],
            "ip2region_v6" => vec![managed_dir.join("ip2region_v6.xdb")],
            "custom_v4" => vec![managed_dir.join("custom_v4.xdb")],
            "custom_v6" => vec![managed_dir.join("custom_v6.xdb")],
            "v4" => vec![
                managed_dir.join("ip2region_v4.xdb"),
                managed_dir.join("custom_v4.xdb"),
            ],
            "v6" => vec![
                managed_dir.join("ip2region_v6.xdb"),
                managed_dir.join("custom_v6.xdb"),
            ],
            _ => {
                if target.contains("..") || target.contains('\\') || target.contains('\0') {
                    return err_running("refused: path traversal not allowed");
                }
                let managed_prefix = format!("{}/", managed_dir.to_string_lossy().trim_end_matches('/'));
                let fname = if let Some(rest) = target.strip_prefix(&managed_prefix) {
                    rest
                } else if !target.contains('/') {
                    target.as_str()
                } else {
                    return err_running(format!(
                        "refused: only files inside {} can be deleted",
                        managed_dir.display()
                    ));
                };

                if !valid_managed_xdb_filename(fname) {
                    return err_running("refused: invalid managed xdb filename");
                }
                match resolve_safe_child_path(&managed_dir, fname) {
                    Ok(p) => vec![p],
                    Err(_) => return err_running("refused: invalid managed xdb filename"),
                }
            }
        };

        if fs::symlink_metadata(&managed_dir)
            .is_ok_and(|m| m.file_type().is_symlink() || !m.is_dir())
        {
            return err_running("refused: managed ipdb directory is not a regular directory");
        }
        let Ok(canon_state) = fs::canonicalize(&self.cfg.state_dir) else {
            return err_running("file not found");
        };
        let Ok(canon_managed) = fs::canonicalize(&managed_dir) else {
            return err_running("file not found");
        };
        if !canon_managed.starts_with(&canon_state) {
            return err_running("refused: managed ipdb directory escapes state directory");
        }

        let mut deleted: Vec<String> = Vec::new();
        let mut deleted_set: HashSet<String> = HashSet::new();
        for p in &targets {
            let Ok(meta) = fs::symlink_metadata(p) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                return err_running("refused: symlink cannot be deleted");
            }
            if !meta.is_file() {
                continue;
            }
            let Ok(canon_target) = fs::canonicalize(p) else {
                return err_running("refused: invalid managed xdb path");
            };
            if !canon_target.starts_with(&canon_managed) {
                return err_running("refused: path escapes managed ipdb directory");
            }
            if fs::remove_file(&canon_target).is_ok() {
                let ps = p.to_string_lossy().into_owned();
                deleted_set.insert(ps.clone());
                deleted_set.insert(canon_target.to_string_lossy().into_owned());
                deleted.push(ps);
                self.invalidate_path(p);
                self.invalidate_path(&canon_target);
            }
        }

        if deleted.is_empty() {
            return err_running("file not found");
        }

        // Clear config pointers if they referenced a deleted managed file.
        let cfg_path = self.state_path("geoip.json");
        if cfg_path.exists() {
            let mut cur = read_json_object_fresh(&cfg_path);
            let mut changed = false;
            for key in ["v4_path", "v6_path"] {
                if cur
                    .get(key)
                    .and_then(Value::as_str)
                    .is_some_and(|p| deleted_set.contains(p))
                {
                    cur.insert(key.to_string(), Value::String(String::new()));
                    changed = true;
                }
            }
            if changed {
                let _ = write_json_atomic(&cfg_path, &Value::Object(cur), 0o644);
                self.invalidate_path(&cfg_path);
            }
        }

        self.geoip.close_all();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "geoipdel",
            &format!("deleted={}", deleted.join(",")),
        );

        json!({
            "success": true,
            "running": true,
            "deleted": deleted,
        })
    }

    // =========================================================================
    // 14. scan
    // =========================================================================
    pub(crate) async fn rpc_scan(&self) -> Value {
        if let Err(e) = self.ensure_writable("scan") {
            return json!({"success": false, "error": e});
        }

        // Bounded non-disruptive ARP / DHCP neighbor inventory (never interrupts LAN).
        let arp_entries = read_arp_entries(&self.cfg.arp_path);
        let lease_entries = read_dhcp_leases(&self.cfg.leases_path);
        let mut discovered_macs: HashSet<String> = HashSet::new();
        for a in &arp_entries {
            discovered_macs.insert(a.mac.clone());
        }
        for l in &lease_entries {
            discovered_macs.insert(l.mac.clone());
        }
        let neighbors_count = discovered_macs.len();

        let auto_cfg = self.load_auto_scan_cfg();
        if !auto_cfg.enabled {
            return json!({
                "success": true,
                "running": true,
                "scanned": false,
                "banned": [],
                "expired": 0,
                "neighbors": neighbors_count,
            });
        }

        let banned = self.scan_login_failures(&auto_cfg).await;
        let expired = self.expire_auto_bans(&auto_cfg).await;

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "scan",
            &format!(
                "banned={} expired={} neighbors={neighbors_count}",
                banned.len(),
                expired
            ),
        );

        json!({
            "success": true,
            "running": true,
            "scanned": true,
            "banned": banned,
            "expired": expired,
            "threshold": auto_cfg.threshold,
            "window": auto_cfg.window,
            "ttl": auto_cfg.ttl,
            "neighbors": neighbors_count,
        })
    }

    // =========================================================================
    // Internal helpers on ZoraDispatcher
    // =========================================================================

    fn ensure_wg_enabled(&self) -> Result<(), Value> {
        let feat = self.load_features();
        if !self.feature_enabled(&feat, "wg") {
            return Err(err_running("WireGuard module is disabled"));
        }
        Ok(())
    }

    fn load_wg_backend(&self) -> Result<WgBackend, String> {
        if let Some(raw) = read_string_bounded(&self.cfg.wg_conf_path, 256 * 1024) {
            let mut conf = parse_wg_ini_full(&raw);
            if conf.addresses.is_empty() || conf.mtu.is_none() {
                let meta = read_json_object_fresh(&self.state_path("wg-peers.json"));
                if conf.addresses.is_empty() {
                    if let Some(arr) = meta.get("address").and_then(Value::as_array) {
                        for item in arr {
                            if let Some(s) = item.as_str().filter(|s| !s.trim().is_empty()) {
                                conf.addresses.push(s.trim().to_string());
                            }
                        }
                    } else if let Some(s) = meta.get("address").and_then(Value::as_str) {
                        if !s.trim().is_empty() {
                            conf.addresses.push(s.trim().to_string());
                        }
                    }
                    if conf.addresses.is_empty() {
                        conf.addresses.push("10.66.0.1/24".to_string());
                    }
                }
                if conf.mtu.is_none() {
                    conf.mtu = meta
                        .get("mtu")
                        .and_then(parse_strict_u16);
                }
            }
            return Ok(WgBackend::Ini(conf));
        }

        if let Some(raw) = read_string_bounded(&self.cfg.wg_sb_conf_path, 512 * 1024) {
            let doc: Value = serde_json::from_str(&raw)
                .map_err(|_| "wg-home config is missing or unreadable".to_string())?;
            let has_wg_ep = doc
                .get("endpoints")
                .and_then(Value::as_array)
                .map(|eps| {
                    eps.iter()
                        .any(|e| e.get("type").and_then(Value::as_str) == Some("wireguard"))
                })
                .unwrap_or(false);
            if !has_wg_ep {
                return Err("no wireguard endpoint in the wg-home config".to_string());
            }
            return Ok(WgBackend::SingBox(doc));
        }

        Err("no WireGuard engine detected".to_string())
    }

    fn save_wg_backend(&self, backend: &WgBackend) -> Result<(), String> {
        match backend {
            WgBackend::Ini(conf) => {
                let text = format_wg_ini_full(conf);
                write_text_atomic(&self.cfg.wg_conf_path, &text, 0o600)
                    .map_err(|e| format!("writing wg0.conf failed: {e}"))?;
                self.invalidate_path(&self.cfg.wg_conf_path);
                Ok(())
            }
            WgBackend::SingBox(doc) => {
                write_json_atomic(&self.cfg.wg_sb_conf_path, doc, 0o600)
                    .map_err(|e| format!("writing wg-home config failed: {e}"))?;
                self.invalidate_path(&self.cfg.wg_sb_conf_path);
                Ok(())
            }
        }
    }

    fn load_auto_scan_cfg(&self) -> AutoScanCfg {
        let doc = read_json_object_fresh(&self.state_path("auto.json"));
        AutoScanCfg {
            enabled: doc.get("enabled").and_then(Value::as_bool).unwrap_or(true),
            threshold: doc
                .get("threshold")
                .and_then(Value::as_u64)
                .unwrap_or(5)
                .clamp(1, 100),
            window: doc
                .get("window")
                .and_then(Value::as_u64)
                .unwrap_or(600)
                .clamp(60, 86400),
            ttl: doc
                .get("ttl")
                .and_then(Value::as_u64)
                .unwrap_or(86400)
                .min(2_592_000),
            ssh_password: doc
                .get("ssh_password")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            ssh_user: doc.get("ssh_user").and_then(Value::as_bool).unwrap_or(true),
            web_auth: doc.get("web_auth").and_then(Value::as_bool).unwrap_or(true),
        }
    }

    async fn scan_login_failures(&self, cfg: &AutoScanCfg) -> Vec<String> {
        let now = now_unix_secs();
        let scan_path = self.state_path("scan.json");
        let mut sc = read_json_object_fresh(&scan_path);
        let cutoff = now.saturating_sub(cfg.window);

        let mut kept_hits: Map<String, Value> = Map::new();
        if let Some(hits) = sc.get("hits").and_then(Value::as_object) {
            for (ip, h) in hits {
                let first = h.get("first").and_then(Value::as_u64).unwrap_or(0);
                if now.saturating_sub(first) < cfg.window {
                    kept_hits.insert(ip.clone(), h.clone());
                }
            }
        }

        let mut fresh_counted: Map<String, Value> = Map::new();
        if let Some(counted) = sc.get("counted").and_then(Value::as_object) {
            for (k, v) in counted {
                let ts = v.as_u64().unwrap_or(0);
                if ts >= cutoff {
                    fresh_counted.insert(k.clone(), json!(ts));
                }
            }
        }

        let mut patterns: Vec<&str> = Vec::new();
        if cfg.ssh_password {
            patterns.push("Bad password attempt");
            patterns.push("Max auth tries reached");
        }
        if cfg.ssh_user {
            patterns.push("Login attempt for nonexistent user");
        }
        if cfg.web_auth {
            patterns.push("failed login");
        }

        if patterns.is_empty() {
            sc.insert("last".to_string(), json!(now));
            sc.insert("hits".to_string(), Value::Object(kept_hits));
            sc.insert("counted".to_string(), Value::Object(fresh_counted));
            let _ = write_json_atomic(&scan_path, &Value::Object(sc), 0o644);
            self.invalidate_path(&scan_path);
            return Vec::new();
        }

        let trusted = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        for pat in &patterns {
            let Ok((0, out, _)) = run_cmd_bounded("logread", &["-e", pat], 3).await else {
                continue;
            };
            let lines: Vec<&str> = out.lines().collect();
            let start = lines.len().saturating_sub(400);
            for &line in &lines[start..] {
                let Some(mut norm) = extract_log_ip(line) else {
                    continue;
                };
                if is_trusted_proxy_target(&norm, &trusted) {
                    if let Some(fwd) = extract_forwarded_ip(line) {
                        norm = fwd;
                    }
                }
                if is_trusted_proxy_target(&norm, &trusted) {
                    continue;
                }
                let key = format!("{norm}@{}@{line}", line.len());
                if fresh_counted.contains_key(&key) {
                    continue;
                }
                fresh_counted.insert(key, json!(now));
                if let Some(entry) = kept_hits.get_mut(&norm).and_then(Value::as_object_mut) {
                    let prev = entry.get("count").and_then(Value::as_u64).unwrap_or(0);
                    entry.insert("count".to_string(), json!(prev + 1));
                } else {
                    let evidence: String = line.chars().take(240).collect();
                    kept_hits.insert(
                        norm,
                        json!({
                            "count": 1,
                            "first": now,
                            "reason": classify_fail_reason(line),
                            "line": evidence,
                        }),
                    );
                }
            }
        }

        let ip_path = self.state_path("blocked_ips.json");
        let mut ip_state = read_json_object_fresh(&ip_path);
        let mut banned: Vec<String> = Vec::new();

        for (ip, h) in &kept_hits {
            let count = h.get("count").and_then(Value::as_u64).unwrap_or(0);
            if count >= cfg.threshold
                && !ip_state.contains_key(ip)
                && !is_trusted_proxy_target(ip, &trusted)
            {
                let reason = h.get("reason").and_then(Value::as_str).unwrap_or("auto");
                let evidence = h.get("line").and_then(Value::as_str).unwrap_or("");
                ip_state.insert(
                    ip.clone(),
                    json!({
                        "since": now,
                        "note": format!("auto: {count} failed logins"),
                        "source": "auto",
                        "reason": reason,
                        "evidence": evidence,
                    }),
                );
                banned.push(ip.clone());
            }
        }

        if !banned.is_empty() {
            let _ = write_json_atomic(&ip_path, &Value::Object(ip_state), 0o644);
            self.invalidate_path(&ip_path);
            for ip in &banned {
                kept_hits.remove(ip);
                // Live nft element update ONLY — NEVER invoke fw4 reload!
                let set_name = if ip.contains(':') {
                    "blocked_ip6"
                } else {
                    "blocked_ip4"
                };
                let elem = format!("{{ {ip} }}");
                let _ = run_cmd_bounded(
                    "nft",
                    &["add", "element", "inet", "zora_block", set_name, &elem],
                    2,
                )
                .await;
            }
        }

        sc.insert("last".to_string(), json!(now));
        sc.insert("hits".to_string(), Value::Object(kept_hits));
        sc.insert("counted".to_string(), Value::Object(fresh_counted));
        let _ = write_json_atomic(&scan_path, &Value::Object(sc), 0o644);
        self.invalidate_path(&scan_path);
        banned
    }

    async fn expire_auto_bans(&self, cfg: &AutoScanCfg) -> usize {
        if cfg.ttl == 0 {
            return 0;
        }
        let now = now_unix_secs();
        let ip_path = self.state_path("blocked_ips.json");
        if !ip_path.exists() {
            return 0;
        }
        let mut ip_state = read_json_object_fresh(&ip_path);
        let mut removed: Vec<String> = Vec::new();

        for (ip, meta) in &ip_state {
            let is_auto = meta.get("source").and_then(Value::as_str) == Some("auto");
            if !is_auto {
                continue;
            }
            let since = meta.get("since").and_then(Value::as_u64).unwrap_or(now);
            if now.saturating_sub(since) > cfg.ttl {
                removed.push(ip.clone());
            }
        }

        if removed.is_empty() {
            return 0;
        }
        for ip in &removed {
            ip_state.remove(ip);
            let set_name = if ip.contains(':') {
                "blocked_ip6"
            } else {
                "blocked_ip4"
            };
            let elem = format!("{{ {ip} }}");
            let _ = run_cmd_bounded(
                "nft",
                &["delete", "element", "inet", "zora_block", set_name, &elem],
                2,
            )
            .await;
        }

        let _ = write_json_atomic(&ip_path, &Value::Object(ip_state), 0o644);
        self.invalidate_path(&ip_path);
        removed.len()
    }
}

// =============================================================================
// Shared Pure Helpers
// =============================================================================

fn err_running(msg: impl Into<String>) -> Value {
    json!({
        "success": false,
        "running": true,
        "error": msg.into(),
    })
}

fn has_ctrl_line_chars(s: &str) -> bool {
    s.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

fn val_id_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn obj_len(v: Option<&Value>) -> usize {
    v.and_then(Value::as_object).map(Map::len).unwrap_or(0)
}

fn ensure_object_field(doc: &mut Map<String, Value>, key: &str) {
    let needs_init = !doc.get(key).is_some_and(Value::is_object);
    if needs_init {
        doc.insert(key.to_string(), Value::Object(Map::new()));
    }
}

fn parse_finite_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}

fn parse_strict_bool(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => match n.as_i64() {
            Some(1) => Some(true),
            Some(0) => Some(false),
            _ => None,
        },
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "1" | "true" => Some(true),
            "0" | "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn parse_strict_u16(v: &Value) -> Option<u16> {
    match v {
        Value::Number(n) => n.as_u64().and_then(|u| u16::try_from(u).ok()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() || !t.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            t.parse::<u16>().ok()
        }
        _ => None,
    }
}

fn non_empty_param<'a>(params: &'a Value, key: &str) -> Option<&'a Value> {
    match params.get(key) {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(v) => Some(v),
    }
}

fn extract_payload_object(
    params: &Value,
    max_len: usize,
    direct_keys: &[&str],
) -> Result<Map<String, Value>, String> {
    if params.get("payload").is_some() {
        return extract_payload_object_key(params, "payload", max_len);
    }
    if let Some(obj) = params.as_object() {
        if direct_keys.iter().any(|k| obj.contains_key(*k)) {
            return Ok(obj.clone());
        }
    }
    Err("invalid payload".to_string())
}

fn extract_payload_object_key(
    params: &Value,
    key: &str,
    max_len: usize,
) -> Result<Map<String, Value>, String> {
    if let Some(Value::String(s)) = params.get(key) {
        if s.is_empty() || s.len() > max_len {
            return Err("invalid payload".to_string());
        }
    }
    match param_json_obj(params, key) {
        Some(Value::Object(m)) => Ok(m),
        _ => Err("invalid JSON".to_string()),
    }
}

// ---------- Loopback HTTP/1.1 PUT client for proxyselect ----------

fn url_encode(s: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn is_loopback_host_port(addr: &str) -> bool {
    let trimmed = addr.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return false;
    }
    let host = if let Some(rest) = trimmed.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        trimmed.split(':').next().unwrap_or("")
    };
    let hl = host.to_ascii_lowercase();
    if hl == "localhost" {
        return true;
    }
    match hl.parse::<IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => false,
    }
}

async fn http_put_json_loopback(
    addr: &str,
    path: &str,
    secret: &str,
    body: &Value,
) -> Result<(u16, String), String> {
    if !is_loopback_host_port(addr) {
        return Err(format!("refused non-loopback proxy api address: {addr}"));
    }
    let payload = serde_json::to_string(body).map_err(|e| format!("json encode failed: {e}"))?;
    let mut req = format!(
        "PUT {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        payload.len()
    );
    if !secret.is_empty() {
        req.push_str("Authorization: Bearer ");
        req.push_str(secret);
        req.push_str("\r\n");
    }
    req.push_str("\r\n");
    req.push_str(&payload);

    let fut = async {
        let mut stream = TcpStream::connect(addr)
            .await
            .map_err(|e| format!("connect {addr} failed: {e}"))?;
        let _ = stream.set_nodelay(true);
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("write request failed: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("flush request failed: {e}"))?;

        let mut raw = Vec::with_capacity(512);
        let mut buf = [0u8; 4096];
        loop {
            let n = stream
                .read(&mut buf)
                .await
                .map_err(|e| format!("read response failed: {e}"))?;
            if n == 0 {
                break;
            }
            let remaining = (64 * 1024usize).saturating_sub(raw.len());
            if remaining == 0 {
                break;
            }
            raw.extend_from_slice(&buf[..n.min(remaining)]);
        }

        let resp_str = String::from_utf8_lossy(&raw);
        let (hdr, body_part) = resp_str.split_once("\r\n\r\n").unwrap_or((&resp_str, ""));
        let status_code = hdr
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(0);
        Ok((status_code, body_part.trim().to_string()))
    };

    timeout(LOOPBACK_HTTP_TIMEOUT, fut)
        .await
        .map_err(|_| "proxy api request timed out".to_string())?
}

fn parse_api_error(resp: &str, code: u16) -> String {
    if !resp.is_empty() {
        if let Ok(doc) = serde_json::from_str::<Value>(resp) {
            for key in ["error", "message"] {
                if let Some(v) = doc.get(key) {
                    if let Some(s) = v.as_str().filter(|s| !s.is_empty()) {
                        return s.to_string();
                    }
                    if let Some(s) = v
                        .get("message")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        return s.to_string();
                    }
                }
            }
        }
        if resp.len() <= 160 {
            return resp.to_string();
        }
    }
    format!("HTTP {code:03}")
}

async fn select_via_clash(
    clash_addr: &str,
    secret: &str,
    group: &str,
    node: &str,
) -> Result<(), String> {
    let path = format!("/proxies/{}", url_encode(group));
    let body = json!({ "name": node });
    let (code, resp) = http_put_json_loopback(clash_addr, &path, secret, &body).await?;
    if code == 200 || code == 204 {
        Ok(())
    } else {
        Err(parse_api_error(&resp, code))
    }
}

struct LoopbackHttpResp {
    status: u16,
    etag: Option<String>,
    body: String,
}

async fn http_req_loopback(
    addr: &str,
    method: &str,
    path: &str,
    secret: &str,
    extra_headers: &[(&str, &str)],
    body: Option<&Value>,
    req_timeout: Duration,
) -> Result<LoopbackHttpResp, String> {
    const MAX_RESP_BYTES: usize = 2 * 1024 * 1024 + 16 * 1024;
    if !is_loopback_host_port(addr) {
        return Err(format!("refused non-loopback proxy api address: {addr}"));
    }
    let payload = match body {
        Some(v) => Some(serde_json::to_string(v).map_err(|e| format!("json encode failed: {e}"))?),
        None => None,
    };
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nAccept: application/json\r\nConnection: close\r\n");
    if !secret.is_empty() {
        req.push_str("Authorization: Bearer ");
        req.push_str(secret);
        req.push_str("\r\n");
    }
    for (k, v) in extra_headers {
        req.push_str(k);
        req.push_str(": ");
        req.push_str(v);
        req.push_str("\r\n");
    }
    if let Some(ref p) = payload {
        req.push_str("Content-Type: application/json\r\nContent-Length: ");
        req.push_str(&p.len().to_string());
        req.push_str("\r\n");
    }
    req.push_str("\r\n");
    if let Some(ref p) = payload {
        req.push_str(p);
    }

    let fut = async {
        let mut stream = TcpStream::connect(addr)
            .await
            .map_err(|e| format!("connect {addr} failed: {e}"))?;
        let _ = stream.set_nodelay(true);
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|e| format!("write request failed: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("flush request failed: {e}"))?;

        let mut raw = Vec::with_capacity(4096);
        let mut buf = [0u8; 8192];
        let mut hdr_end: Option<usize> = None;
        let mut content_length: Option<usize> = None;
        let mut is_chunked = false;
        let mut status = 0u16;
        let mut etag: Option<String> = None;

        loop {
            let n = stream
                .read(&mut buf)
                .await
                .map_err(|e| format!("read response failed: {e}"))?;
            if n > 0 {
                let remaining = MAX_RESP_BYTES.saturating_sub(raw.len());
                if remaining == 0 {
                    return Err("proxy api response too large".to_string());
                }
                raw.extend_from_slice(&buf[..n.min(remaining)]);
            }
            if hdr_end.is_none() {
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    hdr_end = Some(pos);
                    let hdr_str = String::from_utf8_lossy(&raw[..pos]);
                    let mut lines = hdr_str.split("\r\n");
                    if let Some(sl) = lines.next() {
                        status = sl
                            .split_whitespace()
                            .nth(1)
                            .and_then(|s| s.parse::<u16>().ok())
                            .unwrap_or(0);
                    }
                    for line in lines {
                        if let Some((hk, hv)) = line.split_once(':') {
                            let hkt = hk.trim();
                            let hvt = hv.trim();
                            if hkt.eq_ignore_ascii_case("content-length") {
                                content_length = hvt.parse::<usize>().ok();
                            } else if hkt.eq_ignore_ascii_case("transfer-encoding") {
                                is_chunked |= hvt
                                    .split(',')
                                    .any(|t| t.trim().eq_ignore_ascii_case("chunked"));
                            } else if hkt.eq_ignore_ascii_case("etag") && !hvt.is_empty() {
                                etag = Some(hvt.to_string());
                            }
                        }
                    }
                }
            }
            if let Some(he) = hdr_end {
                let body_bytes = &raw[he + 4..];
                if is_chunked
                    && (body_bytes == b"0\r\n\r\n" || body_bytes.ends_with(b"\r\n0\r\n\r\n"))
                {
                    break;
                }
                if let Some(cl) = content_length {
                    if body_bytes.len() >= cl {
                        break;
                    }
                }
            }
            if n == 0 {
                break;
            }
        }

        let Some(he) = hdr_end else {
            return Err("malformed proxy api response".to_string());
        };
        let raw_body = &raw[he + 4..];
        let decoded = if is_chunked {
            crate::honk::decode_chunked(raw_body)
                .map_err(|e| format!("chunked decode failed: {e}"))?
        } else if let Some(cl) = content_length {
            if raw_body.len() < cl {
                return Err("truncated proxy api response".to_string());
            }
            raw_body[..cl].to_vec()
        } else {
            raw_body.to_vec()
        };
        Ok(LoopbackHttpResp {
            status,
            etag,
            body: String::from_utf8_lossy(&decoded).trim().to_string(),
        })
    };

    timeout(req_timeout, fut)
        .await
        .map_err(|_| "proxy api request timed out".to_string())?
}

fn is_honk_full_domain_rule_for(line: &str, domain: &str) -> bool {
    let t = line.trim();
    let Some(rest) = t.strip_prefix("domain(") else {
        return false;
    };
    let Some((inner, after)) = rest.split_once(')') else {
        return false;
    };
    if !after.trim_start().starts_with("->") {
        return false;
    }
    let Some(d) = inner.trim().strip_prefix("full:") else {
        return false;
    };
    d.trim().eq_ignore_ascii_case(domain)
}

fn upsert_manual_route_block(src: &str, domain: &str, group: &str) -> Result<String, String> {
    let dom = domain.trim().to_ascii_lowercase();
    if !valid_domain_token(&dom) || dom.parse::<IpAddr>().is_ok() {
        return Err("invalid domain target".to_string());
    }
    let grp = group.trim();
    if !valid_honk_group(grp) {
        return Err("invalid group".to_string());
    }
    const START_MARK: &str = "# [zora-manual-routes]";
    const END_MARK: &str = "# [/zora-manual-routes]";
    let rule = format!("domain(full: {dom}) -> {grp}");

    let has_trailing_nl = src.ends_with('\n');
    let lines: Vec<&str> = src.lines().collect();
    let start_idx = lines.iter().position(|l| l.trim() == START_MARK);
    let end_idx = lines.iter().position(|l| l.trim() == END_MARK);

    let out_lines: Vec<String> = match (start_idx, end_idx) {
        (Some(si), Some(ei)) if si < ei => {
            let indent = &lines[si][..lines[si].len() - lines[si].trim_start().len()];
            let mut buf = Vec::with_capacity(lines.len() + 1);
            for l in &lines[..=si] {
                buf.push((*l).to_string());
            }
            for l in &lines[si + 1..ei] {
                if !is_honk_full_domain_rule_for(l, &dom) {
                    buf.push((*l).to_string());
                }
            }
            buf.push(format!("{indent}{rule}"));
            for l in &lines[ei..] {
                buf.push((*l).to_string());
            }
            buf
        }
        (Some(_), _) | (_, Some(_)) => {
            return Err("malformed # [zora-manual-routes] markers in honk config".to_string());
        }
        (None, None) => {
            let anchor_idx = lines
                .iter()
                .position(|l| l.trim() == "# [autodirect]")
                .or_else(|| {
                    lines.iter().position(|l| {
                        let t = l.trim();
                        t.starts_with("dport(80, 443)")
                            && t.contains("->")
                            && t.contains("Final")
                    })
                })
                .ok_or_else(|| {
                    "cannot find # [autodirect] or dport(80, 443) -> Final anchor in honk config"
                        .to_string()
                })?;
            let indent = &lines[anchor_idx]
                [..lines[anchor_idx].len() - lines[anchor_idx].trim_start().len()];
            let mut buf = Vec::with_capacity(lines.len() + 3);
            for l in &lines[..anchor_idx] {
                buf.push((*l).to_string());
            }
            buf.push(format!("{indent}{START_MARK}"));
            buf.push(format!("{indent}{rule}"));
            buf.push(format!("{indent}{END_MARK}"));
            for l in &lines[anchor_idx..] {
                buf.push((*l).to_string());
            }
            buf
        }
    };

    let mut out = out_lines.join("\n");
    if has_trailing_nl {
        out.push('\n');
    }
    Ok(out)
}

// ---------- Proxy ledger prune helpers ----------

fn is_zero_counter(v: &Value) -> bool {
    match v {
        Value::Number(n) => n.as_u64() == Some(0) || n.as_f64() == Some(0.0),
        Value::Null => true,
        _ => false,
    }
}

fn prune_stale_counter_map(val: Option<&mut Value>) -> usize {
    let Some(map) = val.and_then(Value::as_object_mut) else {
        return 0;
    };
    let before = map.len();
    map.retain(|k, v| !is_non_proxy_ob(k) && !is_zero_counter(v));
    before.saturating_sub(map.len())
}

fn prune_non_proxy_keys(val: Option<&mut Value>) -> usize {
    let Some(map) = val.and_then(Value::as_object_mut) else {
        return 0;
    };
    let before = map.len();
    map.retain(|k, _| !is_non_proxy_ob(k));
    before.saturating_sub(map.len())
}

fn prune_ph_map(val: Option<&mut Value>) -> usize {
    let Some(ph) = val.and_then(Value::as_object_mut) else {
        return 0;
    };
    let mut rm_hosts: Vec<String> = Vec::new();
    for (host, entry) in ph.iter_mut() {
        let Some(eobj) = entry.as_object_mut() else {
            continue;
        };
        for field in ["g", "n"] {
            if let Some(sub) = eobj.get_mut(field) {
                match sub {
                    Value::Object(m) => {
                        m.retain(|k, v| !is_non_proxy_ob(k) && !is_zero_counter(v));
                    }
                    Value::String(s) if is_non_proxy_ob(s) => {
                        *sub = Value::Object(Map::new());
                    }
                    _ => {}
                }
            }
        }
        let g_empty = eobj
            .get("g")
            .and_then(Value::as_object)
            .is_none_or(Map::is_empty);
        let n_empty = eobj
            .get("n")
            .and_then(Value::as_object)
            .is_none_or(Map::is_empty);
        if g_empty && n_empty {
            rm_hosts.push(host.clone());
        }
    }
    let count = rm_hosts.len();
    for host in rm_hosts {
        ph.remove(&host);
    }
    count
}

// ---------- AutoDirect helpers ----------

pub(crate) fn valid_honk_group(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 64
        && !v.bytes().any(|b| b <= 0x20 || b == 0x7f)
}

fn valid_domain_token(s: &str) -> bool {
    if s.is_empty() || s.len() > 128 || !s.contains('.') || s.contains("..") {
        return false;
    }
    let bytes = s.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() || !bytes[bytes.len() - 1].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'.' || *b == b'-')
}

fn valid_safe_target(s: &str) -> bool {
    if s.is_empty() || s.len() > 128 || s.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return false;
    }
    valid_domain_token(&s.to_ascii_lowercase()) || s.parse::<IpAddr>().is_ok()
}

fn normalize_autodirect_exclude(arr: &[Value]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in arr {
        let Some(raw) = item.as_str() else { continue };
        let s = raw.trim().to_ascii_lowercase();
        if valid_domain_token(&s) && seen.insert(s.clone()) {
            out.push(s);
        }
    }
    out
}

impl ZoraDispatcher {
    fn cleanup_autodirect_candidate(&self, target: &str) -> bool {
        let dequeued = self
            .remove_autodirect_priority_entry(target)
            .unwrap_or(false);
        let fpath = self.state_path("final_seen.json");
        let ftmp = self.tmp_path("zora-final-seen.json");
        if fpath.exists() || ftmp.exists() {
            let mut fw = read_json_object_fresh(&self.final_seen_read_path());
            let mut changed = false;
            if let Some(pend) = fw.get_mut("pending").and_then(Value::as_object_mut) {
                changed |= pend.remove(target).is_some();
            }
            if let Some(seen) = fw.get_mut("seen").and_then(Value::as_object_mut) {
                changed |= seen.remove(target).is_some();
            }
            if changed {
                let _ = write_json_atomic(&fpath, &Value::Object(fw), 0o644);
                let _ = fs::remove_file(&ftmp);
                self.invalidate_path(&fpath);
                self.invalidate_path(&ftmp);
            }
        }
        dequeued
    }

    async fn add_autodirect_member(&self, target: &str) -> Value {
        if !Path::new(AUTODIRECT_BIN).exists() {
            return err_running("未安装 /usr/sbin/zora-autodirect");
        }
        if is_autodirect_running() {
            return err_running("AutoDirect 正在运行中，请稍候");
        }
        let (code, stdout, stderr) = match run_cmd_bounded(AUTODIRECT_BIN, &["add", target], 20).await
        {
            Ok(res) => res,
            Err(e) => return err_running(e),
        };
        let line = stdout
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("")
            .trim();
        let parsed: Value = match serde_json::from_str::<Value>(line) {
            Ok(v) if v.is_object() => v,
            _ => {
                let detail = stderr.trim();
                let msg = if !detail.is_empty() {
                    format!(
                        "zora-autodirect add failed (rc={code}): {}",
                        detail.chars().take(200).collect::<String>()
                    )
                } else {
                    format!("zora-autodirect add returned invalid json (rc={code})")
                };
                return err_running(msg);
            }
        };
        if parsed.get("success").and_then(Value::as_bool) != Some(true) {
            let msg = parsed
                .get("error")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("zora-autodirect add failed (rc={code})"));
            return err_running(msg);
        }
        let rule = parsed
            .get("rule")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let already = parsed
            .get("already_member")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.invalidate_path(&self.state_path("autodirect_state.json"));
        let dequeued = self.cleanup_autodirect_candidate(target);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "autodirectact",
            &format!(
                "add_member target={target} rule={rule} already_member={already} dequeued={dequeued}"
            ),
        );
        json!({
            "success": true,
            "running": true,
            "target": parsed.get("target").cloned().unwrap_or_else(|| json!(target)),
            "rule": rule,
            "already_member": already,
            "dequeued": dequeued,
        })
    }

    async fn apply_honk_manual_route(&self, domain: &str, group: &str) -> Result<(), String> {
        let info = self.honk.detect_engine().await;
        let api_addr = if !info.api_addr.is_empty() {
            info.api_addr
        } else {
            "127.0.0.1:9527".to_string()
        };
        let secret = {
            let s = self.honk.read_secret();
            if !s.is_empty() { s } else { info.secret }
        };

        // 1. Find main config source id.
        let cfg_resp = http_req_loopback(
            &api_addr,
            "GET",
            "/api/v1/config",
            &secret,
            &[],
            None,
            Duration::from_secs(5),
        )
        .await?;
        if !(200..300).contains(&cfg_resp.status) {
            return Err(format!(
                "GET /api/v1/config failed: {}",
                parse_api_error(&cfg_resp.body, cfg_resp.status)
            ));
        }
        let cfg_doc: Value = serde_json::from_str(&cfg_resp.body)
            .map_err(|e| format!("invalid /api/v1/config json: {e}"))?;
        let sources = cfg_doc
            .get("sources")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .ok_or_else(|| "honk config has no sources".to_string())?;
        let src_obj = sources
            .iter()
            .find(|s| s.get("kind").and_then(Value::as_str) == Some("main"))
            .unwrap_or(&sources[0]);
        let src_id = src_obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "honk config source missing id".to_string())?
            .to_string();

        // 2. Fetch source content + ETag.
        let src_path = format!("/api/v1/config/sources/{}", url_encode(&src_id));
        let src_resp = http_req_loopback(
            &api_addr,
            "GET",
            &src_path,
            &secret,
            &[],
            None,
            Duration::from_secs(5),
        )
        .await?;
        if !(200..300).contains(&src_resp.status) {
            return Err(format!(
                "GET {src_path} failed: {}",
                parse_api_error(&src_resp.body, src_resp.status)
            ));
        }
        let src_doc: Value = serde_json::from_str(&src_resp.body)
            .map_err(|e| format!("invalid source json: {e}"))?;
        let content = src_doc
            .get("content")
            .and_then(Value::as_str)
            .ok_or_else(|| "honk config source missing content".to_string())?;
        let etag = src_resp
            .etag
            .or_else(|| {
                src_doc
                    .get("etag")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "honk config source missing ETag".to_string())?;

        // 3. Upsert domain(full: <domain>) -> <group> inside # [zora-manual-routes].
        let new_content = upsert_manual_route_block(content, domain, group)?;

        // 4. Validate before writing.
        let val_body = json!({
            "mode": "full",
            "sources": [{"id": src_id, "content": new_content}],
        });
        let val_resp = http_req_loopback(
            &api_addr,
            "POST",
            "/api/v1/config/validate",
            &secret,
            &[],
            Some(&val_body),
            Duration::from_secs(10),
        )
        .await?;
        if !(200..300).contains(&val_resp.status) {
            return Err(format!(
                "honk config validate failed: {}",
                parse_api_error(&val_resp.body, val_resp.status)
            ));
        }
        let val_doc: Value = serde_json::from_str(&val_resp.body)
            .map_err(|e| format!("invalid validate json: {e}"))?;
        if val_doc.get("valid").and_then(Value::as_bool) != Some(true) {
            let reason = parse_api_error(&val_resp.body, val_resp.status);
            return Err(format!("honk config validation rejected: {reason}"));
        }

        // 5. Commit source with If-Match and wait for operation completion.
        let put_body = json!({ "content": new_content });
        let put_resp = http_req_loopback(
            &api_addr,
            "PUT",
            &src_path,
            &secret,
            &[("If-Match", &etag)],
            Some(&put_body),
            Duration::from_secs(10),
        )
        .await?;
        if !(200..300).contains(&put_resp.status) {
            return Err(format!(
                "PUT {src_path} failed: {}",
                parse_api_error(&put_resp.body, put_resp.status)
            ));
        }

        let op_id = if !put_resp.body.is_empty() {
            serde_json::from_str::<Value>(&put_resp.body)
                .ok()
                .and_then(|doc| {
                    ["operation_id", "op", "id", "operation"]
                        .iter()
                        .find_map(|k| match doc.get(*k) {
                            Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
                            Some(Value::Object(o)) => o
                                .get("id")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string),
                            _ => None,
                        })
                })
        } else {
            None
        };

        if let Some(op) = op_id {
            let op_path = format!("/api/v1/operations/{}", url_encode(&op));
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                let op_resp = http_req_loopback(
                    &api_addr,
                    "GET",
                    &op_path,
                    &secret,
                    &[],
                    None,
                    Duration::from_secs(5),
                )
                .await?;
                if !(200..300).contains(&op_resp.status) {
                    return Err(format!(
                        "GET {op_path} failed: {}",
                        parse_api_error(&op_resp.body, op_resp.status)
                    ));
                }
                let op_doc: Value = serde_json::from_str(&op_resp.body)
                    .map_err(|e| format!("invalid operation json: {e}"))?;
                let finished = match op_doc.get("finished_at") {
                    Some(Value::Null) | None => false,
                    Some(Value::String(s)) => !s.is_empty(),
                    Some(_) => true,
                };
                if finished {
                    let has_err = match op_doc.get("error") {
                        Some(Value::Null) | None => false,
                        Some(Value::String(s)) => !s.is_empty(),
                        Some(_) => true,
                    };
                    if has_err {
                        let msg = op_doc
                            .get("error")
                            .map(|v| {
                                v.as_str()
                                    .map(str::to_string)
                                    .unwrap_or_else(|| v.to_string())
                            })
                            .unwrap_or_default();
                        return Err(format!("honk apply failed: {msg}"));
                    }
                    break;
                }
                if Instant::now() >= deadline {
                    return Err("honk apply operation timed out".to_string());
                }
                sleep(Duration::from_millis(250)).await;
            }
        }
        Ok(())
    }

    fn remove_autodirect_priority_entry(&self, target: &str) -> Result<bool, String> {
        let pri_path = self.state_path("autodirect-priority.txt");
        if !pri_path.exists() {
            return Ok(false);
        }
        let existing = read_string_bounded(&pri_path, 512 * 1024).unwrap_or_default();
        let mut lines: Vec<String> = Vec::new();
        let mut removed = false;
        for raw_line in existing.lines() {
            let clean = raw_line.trim_end_matches('\r');
            let trimmed = clean.trim();
            if !trimmed.is_empty()
                && !trimmed.starts_with('#')
                && trimmed.eq_ignore_ascii_case(target)
            {
                removed = true;
            } else {
                lines.push(clean.to_string());
            }
        }
        if !removed {
            return Ok(false);
        }
        let mut body = lines.join("\n");
        if !body.is_empty() {
            body.push('\n');
        }
        write_text_atomic(&pri_path, &body, 0o644)
            .map_err(|e| format!("cannot write priority file: {e}"))?;
        self.invalidate_path(&pri_path);
        Ok(true)
    }
}

fn valid_provider_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

pub(crate) fn normalize_autodirect_cfg(raw: &Map<String, Value>) -> Value {
    let enabled = raw.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let source_group = raw
        .get("source_group")
        .and_then(Value::as_str)
        .filter(|s| valid_honk_group(s))
        .unwrap_or("Final")
        .to_string();
    let target_group = raw
        .get("target_group")
        .and_then(Value::as_str)
        .filter(|s| valid_honk_group(s))
        .unwrap_or("AutoDirect")
        .to_string();
    let exclude = raw
        .get("exclude")
        .and_then(Value::as_array)
        .map(|a| normalize_autodirect_exclude(a))
        .unwrap_or_default();

    let clamp_i64 = |key: &str, lo: i64, hi: i64, def: i64| -> i64 {
        raw.get(key)
            .and_then(parse_finite_f64)
            .map(|f| (f.round() as i64).clamp(lo, hi))
            .unwrap_or(def)
    };
    let tls_max = raw
        .get("tls_max")
        .and_then(parse_finite_f64)
        .map(|f| (f.clamp(0.5, 30.0) * 100.0).round() / 100.0)
        .unwrap_or(5.0);

    let mut obj = Map::new();
    obj.insert("enabled".to_string(), json!(enabled));
    obj.insert("source_group".to_string(), json!(source_group));
    obj.insert("target_group".to_string(), json!(target_group));
    obj.insert("exclude".to_string(), json!(exclude));
    obj.insert("run_hour".to_string(), json!(clamp_i64("run_hour", 0, 23, 2)));
    obj.insert("max_new".to_string(), json!(clamp_i64("max_new", 1, 200, 40)));
    obj.insert("retest_max".to_string(), json!(clamp_i64("retest_max", 0, 100, 10)));
    obj.insert("retry_days".to_string(), json!(clamp_i64("retry_days", 1, 90, 7)));
    obj.insert("tls_max".to_string(), json!(tls_max));
    obj.insert(
        "probe_timeout".to_string(),
        json!(clamp_i64("probe_timeout", 3, 60, 12)),
    );
    if let Some(pn) = raw
        .get("provider_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| valid_provider_name(s))
    {
        obj.insert("provider_name".to_string(), Value::String(pn.to_string()));
    }
    if let Some(pp) = raw
        .get("provider_path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| crate::rpc_policy::valid_provider_path(s))
    {
        obj.insert("provider_path".to_string(), Value::String(pp.to_string()));
    }
    Value::Object(obj)
}

fn is_autodirect_running() -> bool {
    if let Some(raw_pid) = read_string_bounded(Path::new("/var/run/zora-autodirect.lock/pid"), 32) {
        if let Ok(pid) = raw_pid.trim().parse::<u32>() {
            if pid > 0 && pid_alive(pid) {
                return true;
            }
        }
    }
    let procs = scan_procs();
    proc_find_pid_by_cmdline(&procs, "zora-autodirect").is_some()
}

// ---------- WireGuard backend, validation, keygen & UAPI ----------

#[derive(Debug, Clone)]
struct WgFullPeer {
    public_key: String,
    preshared_key: Option<String>,
    allowed_ips: Vec<String>,
    endpoint: Option<String>,
    persistent_keepalive: Option<u16>,
}

#[derive(Debug, Clone, Default)]
struct WgFullIni {
    private_key: String,
    listen_port: Option<u16>,
    addresses: Vec<String>,
    mtu: Option<u16>,
    peers: Vec<WgFullPeer>,
}

enum WgBackend {
    Ini(WgFullIni),
    SingBox(Value),
}

impl WgBackend {
    fn engine_name(&self) -> &'static str {
        match self {
            Self::Ini(_) => "wireguard-go",
            Self::SingBox(_) => "sing-box",
        }
    }

    fn listen_port(&self) -> Option<u16> {
        match self {
            Self::Ini(c) => c.listen_port,
            Self::SingBox(doc) => sb_wg_ep(doc)
                .and_then(|e| e.get("listen_port"))
                .and_then(parse_strict_u16),
        }
    }

    fn mtu(&self) -> Option<u16> {
        match self {
            Self::Ini(c) => c.mtu,
            Self::SingBox(doc) => sb_wg_ep(doc)
                .and_then(|e| e.get("mtu"))
                .and_then(parse_strict_u16),
        }
    }

    fn addresses(&self) -> Vec<String> {
        match self {
            Self::Ini(c) => c.addresses.clone(),
            Self::SingBox(doc) => sb_wg_ep(doc)
                .and_then(|e| e.get("address"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default(),
        }
    }

    fn peers(&self) -> Vec<WgFullPeer> {
        match self {
            Self::Ini(c) => c.peers.clone(),
            Self::SingBox(doc) => sb_wg_ep(doc)
                .and_then(|e| e.get("peers"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            let pk = p.get("public_key").and_then(Value::as_str)?;
                            let aips = p
                                .get("allowed_ips")
                                .and_then(Value::as_array)
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|x| x.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default();
                            Some(WgFullPeer {
                                public_key: pk.to_string(),
                                preshared_key: p
                                    .get("pre_shared_key")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                allowed_ips: aips,
                                endpoint: None,
                                persistent_keepalive: None,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }
    }

    fn has_peer(&self, pubkey: &str) -> bool {
        self.peers().iter().any(|p| p.public_key == pubkey)
    }

    fn add_peer(&mut self, peer: WgFullPeer) {
        match self {
            Self::Ini(c) => c.peers.push(peer),
            Self::SingBox(doc) => {
                if let Some(ep) = sb_wg_ep_mut(doc) {
                    if !ep.get("peers").is_some_and(Value::is_array) {
                        ep.insert("peers".to_string(), json!([]));
                    }
                    if let Some(arr) = ep.get_mut("peers").and_then(Value::as_array_mut) {
                        arr.push(json!({
                            "public_key": peer.public_key,
                            "allowed_ips": peer.allowed_ips,
                        }));
                    }
                }
            }
        }
    }

    fn remove_peer(&mut self, pubkey: &str) -> bool {
        match self {
            Self::Ini(c) => {
                let before = c.peers.len();
                c.peers.retain(|p| p.public_key != pubkey);
                c.peers.len() < before
            }
            Self::SingBox(doc) => {
                if let Some(arr) = sb_wg_ep_mut(doc)
                    .and_then(|e| e.get_mut("peers"))
                    .and_then(Value::as_array_mut)
                {
                    let before = arr.len();
                    arr.retain(|p| p.get("public_key").and_then(Value::as_str) != Some(pubkey));
                    return arr.len() < before;
                }
                false
            }
        }
    }

    fn set_peer_allowed_ips(&mut self, pubkey: &str, allowed_ips: &[String]) -> bool {
        match self {
            Self::Ini(c) => {
                for p in &mut c.peers {
                    if p.public_key == pubkey {
                        p.allowed_ips = allowed_ips.to_vec();
                        return true;
                    }
                }
                false
            }
            Self::SingBox(doc) => {
                if let Some(arr) = sb_wg_ep_mut(doc)
                    .and_then(|e| e.get_mut("peers"))
                    .and_then(Value::as_array_mut)
                {
                    for p in arr {
                        if p.get("public_key").and_then(Value::as_str) == Some(pubkey) {
                            if let Some(obj) = p.as_object_mut() {
                                obj.insert("allowed_ips".to_string(), json!(allowed_ips));
                                return true;
                            }
                        }
                    }
                }
                false
            }
        }
    }

    fn set_listen_port(&mut self, port: u16) {
        match self {
            Self::Ini(c) => c.listen_port = Some(port),
            Self::SingBox(doc) => {
                if let Some(ep) = sb_wg_ep_mut(doc) {
                    ep.insert("listen_port".to_string(), json!(port));
                }
            }
        }
    }

    fn set_address(&mut self, cidr: String) {
        match self {
            Self::Ini(c) => c.addresses = vec![cidr],
            Self::SingBox(doc) => {
                if let Some(ep) = sb_wg_ep_mut(doc) {
                    ep.insert("address".to_string(), json!([cidr]));
                }
            }
        }
    }

    fn set_mtu(&mut self, mtu: u16) {
        match self {
            Self::Ini(c) => c.mtu = Some(mtu),
            Self::SingBox(doc) => {
                if let Some(ep) = sb_wg_ep_mut(doc) {
                    ep.insert("mtu".to_string(), json!(mtu));
                }
            }
        }
    }
}

fn sb_wg_ep(doc: &Value) -> Option<&Map<String, Value>> {
    doc.get("endpoints")?
        .as_array()?
        .iter()
        .find_map(|e| {
            let obj = e.as_object()?;
            (obj.get("type").and_then(Value::as_str) == Some("wireguard")).then_some(obj)
        })
}

fn sb_wg_ep_mut(doc: &mut Value) -> Option<&mut Map<String, Value>> {
    doc.get_mut("endpoints")?
        .as_array_mut()?
        .iter_mut()
        .find_map(|e| {
            let obj = e.as_object_mut()?;
            (obj.get("type").and_then(Value::as_str) == Some("wireguard")).then_some(obj)
        })
}

fn parse_wg_ini_full(raw: &str) -> WgFullIni {
    let mut conf = WgFullIni::default();
    let mut section = String::new();
    let mut cur_peer: Option<WgFullPeer> = None;

    for raw_line in raw.lines() {
        let line = raw_line
            .split('#')
            .next()
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if let Some(p) = cur_peer.take() {
                if !p.public_key.is_empty() {
                    conf.peers.push(p);
                }
            }
            section = line[1..line.len() - 1].trim().to_ascii_lowercase();
            if section == "peer" {
                cur_peer = Some(WgFullPeer {
                    public_key: String::new(),
                    preshared_key: None,
                    allowed_ips: Vec::new(),
                    endpoint: None,
                    persistent_keepalive: None,
                });
            }
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if section == "interface" {
                match key.as_str() {
                    "privatekey" => conf.private_key = val.to_string(),
                    "listenport" => conf.listen_port = val.parse().ok(),
                    "address" => {
                        for a in val.split(',').map(str::trim).filter(|x| !x.is_empty()) {
                            conf.addresses.push(a.to_string());
                        }
                    }
                    "mtu" => conf.mtu = val.parse().ok(),
                    _ => {}
                }
            } else if section == "peer" {
                if let Some(ref mut p) = cur_peer {
                    match key.as_str() {
                        "publickey" => p.public_key = val.to_string(),
                        "presharedkey" if !val.is_empty() => p.preshared_key = Some(val.to_string()),
                        "allowedips" => {
                            for a in val.split(',').map(str::trim).filter(|x| !x.is_empty()) {
                                p.allowed_ips.push(a.to_string());
                            }
                        }
                        "endpoint" if !val.is_empty() => p.endpoint = Some(val.to_string()),
                        "persistentkeepalive" => p.persistent_keepalive = val.parse().ok(),
                        _ => {}
                    }
                }
            }
        }
    }
    if let Some(p) = cur_peer.take() {
        if !p.public_key.is_empty() {
            conf.peers.push(p);
        }
    }
    conf
}

fn format_wg_ini_full(conf: &WgFullIni) -> String {
    let mut lines = vec!["[Interface]".to_string()];
    if !conf.private_key.is_empty() {
        lines.push(format!("PrivateKey = {}", conf.private_key));
    }
    if let Some(port) = conf.listen_port {
        lines.push(format!("ListenPort = {port}"));
    }
    if !conf.addresses.is_empty() {
        lines.push(format!("Address = {}", conf.addresses.join(", ")));
    }
    if let Some(mtu) = conf.mtu {
        lines.push(format!("MTU = {mtu}"));
    }
    for p in &conf.peers {
        if p.public_key.is_empty() {
            continue;
        }
        lines.push(String::new());
        lines.push("[Peer]".to_string());
        lines.push(format!("PublicKey = {}", p.public_key));
        if let Some(psk) = p.preshared_key.as_deref().filter(|s| !s.is_empty()) {
            lines.push(format!("PresharedKey = {psk}"));
        }
        if !p.allowed_ips.is_empty() {
            lines.push(format!("AllowedIPs = {}", p.allowed_ips.join(", ")));
        }
        if let Some(ep) = p.endpoint.as_deref().filter(|s| !s.is_empty()) {
            lines.push(format!("Endpoint = {ep}"));
        }
        if let Some(ka) = p.persistent_keepalive.filter(|&k| k > 0) {
            lines.push(format!("PersistentKeepalive = {ka}"));
        }
    }
    lines.push(String::new());
    lines.join("\n")
}

fn read_pubkey_param(params: &Value) -> String {
    let k = param_str(params, "pubkey", "").trim().to_string();
    if !k.is_empty() {
        k
    } else {
        param_str(params, "public_key", "").trim().to_string()
    }
}

fn valid_wg_pubkey(k: &str) -> bool {
    let bytes = k.as_bytes();
    if bytes.len() != 44 || bytes[43] != b'=' {
        return false;
    }
    bytes[..43]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/')
}

fn sanitize_peer_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cleaned.trim().chars().take(48).collect()
}

fn validate_cidr4(raw: &str) -> Option<String> {
    let s = raw.trim();
    let (ip_str, plen_str) = s.split_once('/')?;
    if plen_str.is_empty() || !plen_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let ip: Ipv4Addr = ip_str.parse().ok()?;
    let plen: u8 = plen_str.parse().ok()?;
    if plen > 32 {
        return None;
    }
    Some(format!("{ip}/{plen}"))
}

fn alloc_wg_peer_ip(addrs: &[String], peers: &[WgFullPeer]) -> Option<(String, String)> {
    let first = addrs.first().map(String::as_str).unwrap_or("10.66.0.1/24");
    let (ip_str, plen_str) = first.split_once('/')?;
    let base_ip: Ipv4Addr = ip_str.parse().ok()?;
    let plen: u32 = plen_str.parse().ok()?;
    if !(8..=30).contains(&plen) {
        return None;
    }
    let base = u32::from(base_ip);
    let size = 1u32 << (32 - plen);
    let net = base - (base % size);

    let mut used: HashSet<u32> = HashSet::new();
    used.insert(base);
    for p in peers {
        for a in &p.allowed_ips {
            if let Some(ip_part) = a.split('/').next() {
                if let Ok(pip) = ip_part.parse::<Ipv4Addr>() {
                    used.insert(u32::from(pip));
                }
            }
        }
    }

    for candidate in (net + 1)..=(net + size - 2) {
        if !used.contains(&candidate) {
            let ip_out = Ipv4Addr::from(candidate).to_string();
            let subnet_out = format!("{}/{plen}", Ipv4Addr::from(net));
            return Some((ip_out, subnet_out));
        }
    }
    None
}

async fn generate_wg_keypair() -> Result<(String, String), String> {
    let (code, out, err) = run_cmd_bounded("wg", &["genkey"], 5)
        .await
        .map_err(|_| "WireGuard keypair generation failed: wg binary unavailable".to_string())?;
    if code != 0 {
        return Err(format!(
            "WireGuard keypair generation failed: wg genkey rc={code} {}",
            err.trim()
        ));
    }
    let priv_key = out.trim().to_string();
    if !valid_wg_pubkey(&priv_key) {
        return Err("WireGuard keypair generation failed: invalid private key".to_string());
    }

    let pub_fut = async {
        let mut child = Command::new("wg")
            .arg("pubkey")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("exec 'wg pubkey' failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let mut input = priv_key.clone();
            input.push('\n');
            stdin
                .write_all(input.as_bytes())
                .await
                .map_err(|e| format!("write to wg pubkey failed: {e}"))?;
        }
        let output = child
            .wait_with_output()
            .await
            .map_err(|e| format!("wg pubkey wait failed: {e}"))?;
        if !output.status.success() {
            return Err("wg pubkey failed".to_string());
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    };

    let pub_key = timeout(Duration::from_secs(5), pub_fut)
        .await
        .map_err(|_| "wg pubkey timed out".to_string())??;
    if !valid_wg_pubkey(&pub_key) {
        return Err("WireGuard keypair generation failed: invalid public key".to_string());
    }
    Ok((priv_key, pub_key))
}

fn b64_to_hex_32(s: &str) -> Option<String> {
    if !valid_wg_pubkey(s) {
        return None;
    }
    let val = |b: u8| -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let bytes = s.as_bytes();
    let mut raw = Vec::with_capacity(32);
    for chunk in bytes.as_chunks::<4>().0 {
        let v0 = val(chunk[0])? as u32;
        let v1 = val(chunk[1])? as u32;
        let p2 = chunk[2] == b'=';
        let p3 = chunk[3] == b'=';
        let v2 = if p2 { 0 } else { val(chunk[2])? as u32 };
        let v3 = if p3 { 0 } else { val(chunk[3])? as u32 };
        let n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        raw.push(((n >> 16) & 0xff) as u8);
        if !p2 {
            raw.push(((n >> 8) & 0xff) as u8);
        }
        if !p3 {
            raw.push((n & 0xff) as u8);
        }
    }
    if raw.len() != 32 {
        return None;
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut hex = String::with_capacity(64);
    for b in raw {
        hex.push(HEX[(b >> 4) as usize] as char);
        hex.push(HEX[(b & 0x0f) as usize] as char);
    }
    Some(hex)
}

async fn uapi_set_raw(sock_path: &Path, payload: &str) -> Result<(), String> {
    let fut = async {
        let mut stream = UnixStream::connect(sock_path)
            .await
            .map_err(|e| format!("uapi connect failed: {e}"))?;
        stream
            .write_all(payload.as_bytes())
            .await
            .map_err(|e| format!("uapi write failed: {e}"))?;
        stream
            .flush()
            .await
            .map_err(|e| format!("uapi flush failed: {e}"))?;
        let mut buf = [0u8; 512];
        let n = stream
            .read(&mut buf)
            .await
            .map_err(|e| format!("uapi read failed: {e}"))?;
        let resp = String::from_utf8_lossy(&buf[..n]);
        if resp.contains("errno=0") {
            Ok(())
        } else {
            Err(format!("uapi rejected update: {}", resp.trim()))
        }
    };
    timeout(UAPI_TIMEOUT, fut)
        .await
        .map_err(|_| "uapi timed out".to_string())?
}

async fn uapi_apply_peer(
    sock_path: &Path,
    pubkey: &str,
    allowed_ips: &[String],
    remove: bool,
) -> Result<(), String> {
    let Some(hex) = b64_to_hex_32(pubkey) else {
        return Err("bad peer public key".to_string());
    };
    let mut payload = format!("set=1\npublic_key={hex}\n");
    if remove {
        payload.push_str("remove=true\n");
    } else {
        payload.push_str("replace_allowed_ips=true\n");
        for a in allowed_ips {
            payload.push_str("allowed_ip=");
            payload.push_str(a);
            payload.push('\n');
        }
    }
    payload.push('\n');
    uapi_set_raw(sock_path, &payload).await
}

// ---------- GeoIP helpers ----------

fn family_str(f: IpFamily) -> &'static str {
    match f {
        IpFamily::V4 => "v4",
        IpFamily::V6 => "v6",
    }
}

fn validate_geoip_custom_path(raw: &str, expected: IpFamily) -> Result<String, String> {
    let p = raw.trim();
    if p.is_empty() {
        return Ok(String::new());
    }
    if p.len() > 512 || !p.starts_with('/') {
        return Err("path must be an absolute path".to_string());
    }
    if p.contains("..") {
        return Err("path must not contain ..".to_string());
    }
    if p.bytes().any(|b| {
        b <= 0x20
            || b == 0x7f
            || matches!(
                b,
                b';' | b'&'
                    | b'|'
                    | b'$'
                    | b'`'
                    | b'<'
                    | b'>'
                    | b'\\'
                    | b'\''
                    | b'"'
                    | b'*'
                    | b'?'
                    | b'{'
                    | b'}'
                    | b'['
                    | b']'
                    | b'('
                    | b')'
            )
    }) {
        return Err("path contains disallowed characters".to_string());
    }
    let info = inspect_xdb(Path::new(p)).map_err(|e| e.to_string())?;
    if !info.ok {
        return Err("invalid xdb file".to_string());
    }
    if info.family != expected {
        return Err(format!(
            "expected {} xdb, got {}",
            family_str(expected),
            family_str(info.family)
        ));
    }
    Ok(p.to_string())
}

fn valid_managed_xdb_filename(fname: &str) -> bool {
    if fname.is_empty() || fname.contains('/') || !fname.ends_with(".xdb") {
        return false;
    }
    let bytes = fname.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Atomically install a downloaded binary file across potential filesystem boundaries
/// (e.g. tmpfs `/tmp` -> overlayfs `/etc/zora/ipdb`) with `sync_all` + `chmod` + `rename`.
fn install_binary_atomic(src: &Path, dst: &Path, mode: u32) -> Result<(), String> {
    let parent = dst
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create dir '{}': {e}", parent.display()))?;

    let seq = GEOIP_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let fname = dst
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("geoip.xdb");
    let tmp_dst = parent.join(format!(".{fname}.tmp.{}.{seq}", std::process::id()));

    let res = (|| -> Result<(), String> {
        if fs::rename(src, &tmp_dst).is_err() {
            let mut rf = File::open(src)
                .map_err(|e| format!("cannot read downloaded file: {e}"))?;
            let mut wf = File::create(&tmp_dst)
                .map_err(|e| format!("cannot create staging file: {e}"))?;
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = rf
                    .read(&mut buf)
                    .map_err(|e| format!("read downloaded file failed: {e}"))?;
                if n == 0 {
                    break;
                }
                wf.write_all(&buf[..n])
                    .map_err(|e| format!("write staging file failed (disk full?): {e}"))?;
            }
            let _ = fs::remove_file(src);
        }
        #[cfg(unix)]
        fs::set_permissions(&tmp_dst, fs::Permissions::from_mode(mode))
            .map_err(|e| format!("chmod staging file failed: {e}"))?;
        let sync_f = File::open(&tmp_dst)
            .map_err(|e| format!("open staging file for fsync failed: {e}"))?;
        sync_f
            .sync_all()
            .map_err(|e| format!("fsync staging file failed: {e}"))?;
        fs::rename(&tmp_dst, dst)
            .map_err(|e| format!("atomic rename failed: {e}"))?;
        Ok(())
    })();

    if res.is_err() {
        let _ = fs::remove_file(&tmp_dst);
    }
    res
}

// ---------- Login-attack scan helpers ----------

struct AutoScanCfg {
    enabled: bool,
    threshold: u64,
    window: u64,
    ttl: u64,
    ssh_password: bool,
    ssh_user: bool,
    web_auth: bool,
}

fn classify_fail_reason(line: &str) -> &'static str {
    if line.contains("dropbear") {
        "ssh"
    } else if line.contains("luci")
        || line.contains("uhttpd")
        || line.contains("nginx")
        || line.contains("rpc")
    {
        "web"
    } else {
        "auto"
    }
}

fn extract_log_ip(line: &str) -> Option<String> {
    let idx = line.find("from ")?;
    let rest = line[idx + 5..].trim_start();
    if let Some(after) = rest.strip_prefix('<') {
        let end = after.find('>')?;
        return parse_host_strip_port(&after[..end]);
    }
    if let Some(after) = rest.strip_prefix('[') {
        let end = after.find(']')?;
        return after[..end].parse::<IpAddr>().ok().map(|ip| ip.to_string());
    }
    let tok = rest.split_whitespace().next()?;
    parse_host_strip_port(tok.trim_end_matches([',', ';']))
}

fn parse_host_strip_port(tok: &str) -> Option<String> {
    if let Ok(ip) = tok.parse::<IpAddr>() {
        return Some(ip.to_string());
    }
    if let Some((host, port)) = tok.rsplit_once(':') {
        if port.bytes().all(|b| b.is_ascii_digit()) && !port.is_empty() {
            if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
                return Some(ip.to_string());
            }
        }
    }
    None
}

fn extract_forwarded_ip(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    let pos = lower
        .find("x-forwarded-for")
        .map(|i| i + "x-forwarded-for".len())
        .or_else(|| lower.find("x-real-ip").map(|i| i + "x-real-ip".len()))?;
    let rest = line[pos..].trim_start_matches([':', ' ', '\t']);
    let tok = rest
        .split([' ', '\t', '"', '\''])
        .next()?
        .rsplit(',')
        .next()?
        .trim()
        .trim_end_matches([',', ';']);
    tok.parse::<IpAddr>().ok().map(|ip| ip.to_string())
}

// =============================================================================
// Unit Tests (isolated temp directories — zero host mutation)
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::net::TcpListener;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager, HEADER_LEN};

    use crate::rpc::ZoraConfig;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(tag: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "zora-m3a-{tag}-{}-{seq}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn make_dispatcher(state_dir: &Path, tmp_dir: &Path, read_only: bool) -> ZoraDispatcher {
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
            ..ZoraConfig::default()
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    fn write_synthetic_xdb(path: &Path, ip_version: u16) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut buf = vec![0u8; HEADER_LEN + 64];
        buf[0..2].copy_from_slice(&3u16.to_le_bytes()); // xdb v3
        buf[4..8].copy_from_slice(&1_700_000_000u32.to_le_bytes());
        buf[16..18].copy_from_slice(&ip_version.to_le_bytes());
        fs::write(path, &buf).unwrap();
    }

    const TEST_PUBKEY_1: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    const TEST_PUBKEY_2: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=";

    fn write_sample_wg_conf(path: &Path) {
        let conf = format!(
            "[Interface]\nPrivateKey = {TEST_PUBKEY_1}\nListenPort = 51820\nAddress = 10.66.0.1/24\nMTU = 1420\n\n[Peer]\nPublicKey = {TEST_PUBKEY_2}\nAllowedIPs = 10.66.0.2/32\n"
        );
        fs::write(path, conf).unwrap();
    }

    #[tokio::test]
    async fn test_read_only_rejects_all_14_write_rpcs() {
        let sd = TestDir::new("ro-state");
        let td = TestDir::new("ro-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), true).await;

        let results = vec![
            ("proxyselect", disp.rpc_proxyselect(&json!({"group": "G", "node": "N"})).await),
            ("proxybudgetset", disp.rpc_proxybudgetset(&json!({"kind": "node", "name": "HK", "mult": 1.5}))),
            ("proxyledgerprune", disp.rpc_proxyledgerprune(&json!({"mode": "stale"}))),
            ("autodirectact", disp.rpc_autodirectact(&json!({"action": "toggle"})).await),
            ("autodirectact:probe_one", disp.rpc_autodirectact(&json!({"action": "probe_one", "target": "cdn.example.com"})).await),
            ("autodirectact:add_member", disp.rpc_autodirectact(&json!({"action": "add_member", "target": "cdn.example.com"})).await),
            ("wgadd", disp.rpc_wgadd(&json!({"name": "phone"})).await),
            ("wgdel", disp.rpc_wgdel(&json!({"pubkey": TEST_PUBKEY_2})).await),
            ("wgpeerips", disp.rpc_wgpeerips(&json!({"pubkey": TEST_PUBKEY_2, "allowed_ips": "10.66.0.2/32"})).await),
            ("wgrename", disp.rpc_wgrename(&json!({"pubkey": TEST_PUBKEY_2, "name": "laptop"}))),
            ("wgset", disp.rpc_wgset(&json!({"listen_port": 51821})).await),
            ("wgservice", disp.rpc_wgservice(&json!({"action": "restart"})).await),
            ("geoipset", disp.rpc_geoipset(&json!({"v4_path": ""}))),
            ("geoipdownload", disp.rpc_geoipdownload(&json!({"id": "ip2region_v4"})).await),
            ("geoipdel", disp.rpc_geoipdel(&json!({"target": "ip2region_v4"}))),
            ("scan", disp.rpc_scan().await),
        ];

        for (name, res) in results {
            assert_eq!(res["success"], false, "{name} must fail in --read-only");
            let err = res["error"].as_str().unwrap_or("");
            assert!(
                err.contains("--read-only"),
                "{name} error must mention --read-only, got: {err}"
            );
        }
    }

    #[tokio::test]
    async fn test_proxyselect_clash_loopback_and_validation() {
        let sd = TestDir::new("psel-state");
        let td = TestDir::new("psel-tmp");

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            req
        });

        fs::write(
            td.path().join("zora-proxy-engine.json"),
            json!({
                "engine": "openclash",
                "label": "OpenClash",
                "api": format!("http://{addr}"),
                "clash_api": format!("http://{addr}"),
                "secret": "tok123",
            })
            .to_string(),
        )
        .unwrap();

        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        // Invalid group/node rejected
        let bad = disp
            .rpc_proxyselect(&json!({"group": "", "node": "HK-01"}))
            .await;
        assert_eq!(bad["success"], false);

        let ok = disp
            .rpc_proxyselect(&json!({"group": "Proxy Group", "node": "HK-01"}))
            .await;
        assert_eq!(ok["success"], true);
        assert_eq!(ok["group"], "Proxy Group");
        assert_eq!(ok["node"], "HK-01");

        let captured = server_task.await.unwrap();
        assert!(captured.starts_with("PUT /proxies/Proxy%20Group HTTP/1.1"));
        assert!(captured.contains("Authorization: Bearer tok123"));
        assert!(captured.contains(r#"{"name":"HK-01"}"#));
    }

    #[tokio::test]
    async fn test_proxybudgetset_persists_and_validates() {
        let sd = TestDir::new("pbud-state");
        let td = TestDir::new("pbud-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        // Invalid kind / mult / limit_gb
        assert_eq!(
            disp.rpc_proxybudgetset(&json!({"kind": "bad", "name": "HK"}))["success"],
            false
        );
        assert_eq!(
            disp.rpc_proxybudgetset(&json!({"kind": "node", "name": "HK", "mult": 50}))["success"],
            false
        );
        assert_eq!(
            disp.rpc_proxybudgetset(&json!({"kind": "node", "name": "HK", "limit_gb": -1}))["success"],
            false
        );

        // Stringified ubus payload
        let r1 = disp.rpc_proxybudgetset(&json!({
            "payload": r#"{"kind":"node","name":"HK-01","mult":2.0,"limit_gb":500}"#
        }));
        assert_eq!(r1["success"], true);
        assert_eq!(r1["entry"]["name"], "HK-01");
        assert_eq!(r1["budgets"]["nodes"]["HK-01"]["mult"], 2.0);
        assert_eq!(r1["budgets"]["nodes"]["HK-01"]["limit_gb"], 500.0);

        // Direct JSON object for group
        let r2 = disp.rpc_proxybudgetset(&json!({
            "kind": "group",
            "name": "Media",
            "mult": 1.5,
            "limit_gb": 100
        }));
        assert_eq!(r2["success"], true);

        let on_disk = read_json_object_fresh(&sd.path().join("proxy_budget.json"));
        assert_eq!(on_disk["nodes"]["HK-01"]["limit_gb"], 500.0);
        assert_eq!(on_disk["groups"]["Media"]["mult"], 1.5);
    }

    #[tokio::test]
    async fn test_proxyledgerprune_stale_and_all() {
        let sd = TestDir::new("pprune-state");
        let td = TestDir::new("pprune-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        fs::write(
            sd.path().join("appstats.json"),
            json!({
                "proxy": { "Proxy": 1000, "direct": 500, "ZeroGroup": 0 },
                "node": { "HK-01": 800, "block": 200, "ZeroNode": 0 },
                "ph": {
                    "keep.example.com": { "g": { "Proxy": 1000, "direct": 50 }, "n": { "HK-01": 800 } },
                    "drop.example.com": { "g": { "direct": 100 }, "n": { "block": 10 } }
                },
                "pdays": {
                    "2026-12-28": {
                        "g": { "Proxy": 1000, "direct": 50 },
                        "n": { "HK-01": 800, "ZeroNode": 0 },
                        "h": { "drop.example.com": { "g": { "direct": 50 }, "n": {} } }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            sd.path().join("proxy_budget.json"),
            json!({
                "groups": { "Proxy": { "mult": 1.0, "limit_gb": 100 }, "direct": { "mult": 1.0, "limit_gb": 0 } },
                "nodes": { "HK-01": { "mult": 1.5, "limit_gb": 50 }, "block": { "mult": 1.0, "limit_gb": 0 } }
            })
            .to_string(),
        )
        .unwrap();

        assert_eq!(
            disp.rpc_proxyledgerprune(&json!({"mode": "invalid"}))["success"],
            false
        );

        let rs = disp.rpc_proxyledgerprune(&json!({"mode": "stale"}));
        assert_eq!(rs["success"], true);
        assert_eq!(rs["mode"], "stale");
        assert_eq!(rs["removed_groups"], 2);
        assert_eq!(rs["removed_nodes"], 2);
        assert_eq!(rs["removed_hosts"], 2);
        assert_eq!(rs["removed_budgets"], 2);

        let after_stale = read_json_object_fresh(&sd.path().join("appstats.json"));
        assert!(after_stale["proxy"].get("Proxy").is_some());
        assert!(after_stale["proxy"].get("direct").is_none());
        assert!(after_stale["node"].get("HK-01").is_some());
        assert!(after_stale["ph"].get("keep.example.com").is_some());
        assert!(after_stale["ph"].get("drop.example.com").is_none());

        let ra = disp.rpc_proxyledgerprune(&json!({"mode": "all"}));
        assert_eq!(ra["success"], true);
        assert_eq!(ra["mode"], "all");
        assert_eq!(ra["removed_groups"], 1);
        assert_eq!(ra["removed_nodes"], 1);
        assert_eq!(ra["removed_hosts"], 1);

        let after_all = read_json_object_fresh(&sd.path().join("appstats.json"));
        assert_eq!(after_all["proxy"].as_object().unwrap().len(), 0);
        assert_eq!(after_all["node"].as_object().unwrap().len(), 0);
        assert_eq!(after_all["ph"].as_object().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn test_autodirectact_actions_and_atomic_state() {
        let sd = TestDir::new("ad-state");
        let td = TestDir::new("ad-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        // Invalid action rejected
        assert_eq!(
            disp.rpc_autodirectact(&json!({"action": "reboot"})).await["success"],
            false
        );

        // Toggle enabled false -> true -> false
        let t1 = disp.rpc_autodirectact(&json!({"action": "toggle"})).await;
        assert_eq!(t1["success"], true);
        assert_eq!(t1["enabled"], true);

        let t2 = disp.rpc_autodirectact(&json!({"action": "toggle"})).await;
        assert_eq!(t2["success"], true);
        assert_eq!(t2["enabled"], false);

        // Promote / prioritize & remove / unprioritize (with AutoDirect available)
        let p1 = disp
            .rpc_autodirectact_inner(
                &json!({"action": "promote", "target": "CDN.Example.COM"}),
                Some(true),
            )
            .await;
        assert_eq!(p1["success"], true);
        let pri = fs::read_to_string(sd.path().join("autodirect-priority.txt")).unwrap();
        assert!(pri.contains("cdn.example.com"));

        // Seed autodirect_state.json and verify remove cleans both files
        fs::write(
            sd.path().join("autodirect_state.json"),
            r#"{"members":{"cdn.example.com":{"ts":1}},"rejected":{}}"#,
        )
        .unwrap();
        let rm = disp
            .rpc_autodirectact_inner(
                &json!({"action": "remove", "target": "cdn.example.com"}),
                Some(true),
            )
            .await;
        assert_eq!(rm["success"], true);
        let pri_after = fs::read_to_string(sd.path().join("autodirect-priority.txt")).unwrap();
        assert!(!pri_after.contains("cdn.example.com"));
        let st_after = read_json_object_fresh(&sd.path().join("autodirect_state.json"));
        assert!(st_after["members"].get("cdn.example.com").is_none());

        // Ignore removes from final_seen + priority queue and adds domain to exclude
        fs::write(
            sd.path().join("autodirect-priority.txt"),
            "skip.example.org\nkeep.example.net\n",
        )
        .unwrap();
        fs::write(
            sd.path().join("final_seen.json"),
            r#"{"hour":1,"seen":{"skip.example.org":1},"pending":{"skip.example.org":2}}"#,
        )
        .unwrap();
        let ig = disp
            .rpc_autodirectact(&json!({"action": "ignore", "target": "skip.example.org"}))
            .await;
        assert_eq!(ig["success"], true);
        assert_eq!(ig["dequeued"], true);
        assert_eq!(ig["excluded"], true);
        let fw = read_json_object_fresh(&sd.path().join("final_seen.json"));
        assert!(fw["seen"].get("skip.example.org").is_none());
        assert!(fw["pending"].get("skip.example.org").is_none());
        let pri_ig = fs::read_to_string(sd.path().join("autodirect-priority.txt")).unwrap();
        assert!(!pri_ig.contains("skip.example.org"));
        assert!(pri_ig.contains("keep.example.net"));
        let ad_cfg_ig = read_json_object_fresh(&sd.path().join("autodirect.json"));
        assert!(ad_cfg_ig["exclude"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_str() == Some("skip.example.org")));

        // set_config clamps and persists
        let sc = disp
            .rpc_autodirectact(&json!({
                "action": "set_config",
                "target": r#"{"enabled":true,"run_hour":4,"max_new":999,"exclude":["bad","good.example.com"]}"#
            }))
            .await;
        assert_eq!(sc["success"], true);
        assert_eq!(sc["enabled"], true);
        assert_eq!(sc["run_hour"], 4);
        assert_eq!(sc["config"]["max_new"], 200);
        assert_eq!(sc["config"]["exclude"], json!(["good.example.com"]));
    }

    #[tokio::test]
    async fn test_autodirectact_rejects_priority_actions_when_unavailable() {
        let sd = TestDir::new("ad-unavail-state");
        let td = TestDir::new("ad-unavail-tmp");
        // Pin non-Honk engine so capabilities.autodirect is deterministically false on any host
        fs::write(
            td.path().join("zora-proxy-engine.json"),
            r#"{"engine":"openclash","label":"OpenClash"}"#,
        )
        .unwrap();
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        for action in ["prioritize", "promote", "add", "unprioritize", "remove"] {
            let res = disp
                .rpc_autodirectact(&json!({"action": action, "target": "cdn.example.com"}))
                .await;
            assert_eq!(res["success"], false, "action={action} should fail");
            assert_eq!(res["running"], true, "action={action} should set running");
            assert_eq!(res["error"], "autodirect unavailable");
        }
        assert!(!sd.path().join("autodirect-priority.txt").exists());

        // Config/ignore actions remain allowed even when AutoDirect is unavailable
        let ig = disp
            .rpc_autodirectact(&json!({"action": "ignore", "target": "skip.example.org"}))
            .await;
        assert_eq!(ig["success"], true);
        let hr = disp
            .rpc_autodirectact(&json!({"action": "set_hour", "target": "5"}))
            .await;
        assert_eq!(hr["success"], true);
        assert_eq!(hr["run_hour"], 5);

        // Non-Honk route_to custom non-direct group returns a clean error without hitting Honk :9527
        let rt_bad = disp
            .rpc_autodirectact(&json!({
                "action": "route_to",
                "target": "cdn.example.com",
                "group": "Streaming"
            }))
            .await;
        assert_eq!(rt_bad["success"], false);
        assert!(rt_bad["error"].as_str().unwrap_or("").contains("OpenClash"));
    }

    #[tokio::test]
    async fn test_proxyselect_mihomo_singbox_utf8_emoji_group_and_provider_cfg() {
        let sd = TestDir::new("psel-utf8-state");
        let td = TestDir::new("psel-utf8-tmp");

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            let mut reqs = Vec::new();
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).await.unwrap();
                reqs.push(String::from_utf8_lossy(&buf[..n]).to_string());
                sock.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                    .await
                    .unwrap();
            }
            reqs
        });

        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        for (engine, label) in [("mihomo", "Mihomo"), ("singbox", "sing-box")] {
            fs::write(
                td.path().join("zora-proxy-engine.json"),
                json!({
                    "engine": engine,
                    "label": label,
                    "api": format!("http://{addr}"),
                    "clash_api": format!("http://{addr}"),
                    "secret": "sec-utf8",
                })
                .to_string(),
            )
            .unwrap();
            disp.invalidate_path(&td.path().join("zora-proxy-engine.json"));

            let res = disp
                .rpc_proxyselect(&json!({"group": "🚀 节点选择", "node": "🇯🇵 JP-01"}))
                .await;
            assert_eq!(res["success"], true);
            assert_eq!(res["engine"], engine);
        }

        let reqs = server_task.await.unwrap();
        for captured in reqs {
            assert!(
                captured.starts_with(
                    "PUT /proxies/%F0%9F%9A%80%20%E8%8A%82%E7%82%B9%E9%80%89%E6%8B%A9 HTTP/1.1"
                ),
                "unexpected request line: {captured}"
            );
            assert!(captured.contains("Authorization: Bearer sec-utf8"));
            assert!(captured.contains(r#"{"name":"🇯🇵 JP-01"}"#));
        }

        // Optional provider_name & provider_path in set_config (and clearing restores 10-field shape)
        let sc1 = disp
            .rpc_autodirectact(&json!({
                "action": "set_config",
                "target": {
                    "provider_name": "zora-autodirect",
                    "provider_path": "/etc/zora/providers/autodirect.yaml"
                }
            }))
            .await;
        assert_eq!(sc1["success"], true);
        assert_eq!(sc1["config"]["provider_name"], "zora-autodirect");
        assert_eq!(
            sc1["config"]["provider_path"],
            "/etc/zora/providers/autodirect.yaml"
        );
        assert_eq!(sc1["config"].as_object().unwrap().len(), 12);

        // Reject path traversal
        let sc_bad = disp
            .rpc_autodirectact(&json!({
                "action": "set_config",
                "target": { "provider_path": "/etc/../tmp/evil.yaml" }
            }))
            .await;
        assert_eq!(sc_bad["success"], false);

        // Empty strings clear optional fields back to 10-field canonical object
        let sc2 = disp
            .rpc_autodirectact(&json!({
                "action": "set_config",
                "target": { "provider_name": "", "provider_path": "" }
            }))
            .await;
        assert_eq!(sc2["success"], true);
        assert_eq!(sc2["config"].as_object().unwrap().len(), 10);
    }

    #[tokio::test]
    async fn test_autodirectact_probe_one_and_add_member_validation() {
        let sd = TestDir::new("ad-probe-state");
        let td = TestDir::new("ad-probe-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        for action in ["probe_one", "add_member", "route_to"] {
            for bad in ["", "localhost", "foo..bar.com", "a.com;id", "1.2.3.4", "https://a.com", "-a.com"] {
                let res = disp
                    .rpc_autodirectact(&json!({"action": action, "target": bad, "group": "Dev"}))
                    .await;
                assert_eq!(res["success"], false, "action={action} bad={bad:?} should fail");
                assert_eq!(res["running"], true, "action={action} bad={bad:?} should set running");
                assert_eq!(
                    res["error"], "invalid domain target",
                    "action={action} bad={bad:?} unexpected error"
                );
            }
        }
        for bad_grp in ["", "Dev Group", "Dev\n#bad"] {
            let res = disp
                .rpc_autodirectact(&json!({"action": "route_to", "target": "ok.example.com", "group": bad_grp}))
                .await;
            assert_eq!(res["success"], false, "group={bad_grp:?} should fail");
            assert_eq!(res["error"], "invalid group");
        }
    }

    #[test]
    fn test_upsert_manual_route_block() {
        // Creates markers right above # [autodirect]
        let base = "routing {\n    # [autodirect]\n    domain(suffix: cn.example) -> AutoDirect\n    dport(80, 443) -> Final\n}\n";
        let r1 = upsert_manual_route_block(base, "App.Example.com", "Dev").unwrap();
        let expected_r1 = "routing {\n    # [zora-manual-routes]\n    domain(full: app.example.com) -> Dev\n    # [/zora-manual-routes]\n    # [autodirect]\n    domain(suffix: cn.example) -> AutoDirect\n    dport(80, 443) -> Final\n}\n";
        assert_eq!(r1, expected_r1);

        // Appends second rule and preserves first
        let r2 = upsert_manual_route_block(&r1, "video.example.org", "Video").unwrap();
        assert!(r2.contains("    domain(full: app.example.com) -> Dev\n"));
        assert!(r2.contains("    domain(full: video.example.org) -> Video\n"));

        // Replaces existing rule for same domain without duplicating
        let r3 = upsert_manual_route_block(&r2, "APP.EXAMPLE.COM", "direct").unwrap();
        assert_eq!(r3.matches("app.example.com").count(), 1);
        assert!(r3.contains("    domain(full: app.example.com) -> direct\n"));
        assert!(r3.contains("    domain(full: video.example.org) -> Video\n"));

        // Falls back to dport(80, 443) -> Final when # [autodirect] is absent
        let no_ad = "routing {\n    dport(80, 443) -> Final\n}\n";
        let r4 = upsert_manual_route_block(no_ad, "ai.example.net", "AI").unwrap();
        assert!(r4.contains("    # [zora-manual-routes]\n    domain(full: ai.example.net) -> AI\n    # [/zora-manual-routes]\n    dport(80, 443) -> Final\n"));

        // Errors if neither marker nor anchor exists
        assert!(upsert_manual_route_block("routing {\n    fallback: proxy\n}\n", "a.b", "Dev").is_err());

        // Errors on malformed markers
        assert!(upsert_manual_route_block("# [zora-manual-routes]\n# [autodirect]\n", "a.b", "Dev").is_err());
    }

    #[tokio::test]
    async fn test_wgrename_wgpeerips_wgdel_and_wgset_validation() {
        let sd = TestDir::new("wg-state");
        let td = TestDir::new("wg-tmp");
        write_sample_wg_conf(&sd.path().join("wg0.conf"));
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        // wgrename validates pubkey & peer presence, writes 0o600 wg-peers.json
        assert_eq!(
            disp.rpc_wgrename(&json!({"pubkey": "bad", "name": "x"}))["success"],
            false
        );
        let rn = disp.rpc_wgrename(&json!({"pubkey": TEST_PUBKEY_2, "name": "My\nPhone"}));
        assert_eq!(rn["success"], true);
        assert_eq!(rn["name"], "My Phone");
        let peers_mode = fs::metadata(sd.path().join("wg-peers.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(peers_mode, 0o600);

        // wgpeerips validates CIDRs
        assert_eq!(
            disp.rpc_wgpeerips(&json!({"pubkey": TEST_PUBKEY_2, "allowed_ips": "10.66.0.2"}))
                .await["success"],
            false
        );
        let pips = disp
            .rpc_wgpeerips(&json!({
                "pubkey": TEST_PUBKEY_2,
                "allowed_ips": "10.66.0.2/32, 192.168.10.0/24"
            }))
            .await;
        assert_eq!(pips["success"], true);
        assert_eq!(
            pips["allowed_ips"],
            json!(["10.66.0.2/32", "192.168.10.0/24"])
        );

        // wgset validates port 1..=65535, CIDR address, MTU 1280..=1500
        assert_eq!(
            disp.rpc_wgset(&json!({"listen_port": 0})).await["success"],
            false
        );
        assert_eq!(
            disp.rpc_wgset(&json!({"listen_port": 70000})).await["success"],
            false
        );
        assert_eq!(
            disp.rpc_wgset(&json!({"mtu": 1279})).await["success"],
            false
        );
        assert_eq!(
            disp.rpc_wgset(&json!({"mtu": 1501})).await["success"],
            false
        );
        assert_eq!(
            disp.rpc_wgset(&json!({"address": "not-a-cidr"})).await["success"],
            false
        );
        assert_eq!(disp.rpc_wgset(&json!({})).await["success"], false);

        let ws = disp
            .rpc_wgset(&json!({
                "listen_port": 51822,
                "address": "10.77.0.1/24",
                "mtu": 1380
            }))
            .await;
        assert_eq!(ws["success"], true);
        assert_eq!(ws["listen_port"], 51822);
        assert_eq!(ws["mtu"], 1380);
        assert_eq!(ws["addresses"], json!(["10.77.0.1/24"]));
        let conf_mode = fs::metadata(sd.path().join("wg0.conf"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(conf_mode, 0o600);

        // wgdel removes peer cleanly
        let dl = disp.rpc_wgdel(&json!({"pubkey": TEST_PUBKEY_2})).await;
        assert_eq!(dl["success"], true);
        assert_eq!(dl["removed"], TEST_PUBKEY_2);
        // Second delete reports peer not found
        assert_eq!(
            disp.rpc_wgdel(&json!({"pubkey": TEST_PUBKEY_2})).await["success"],
            false
        );
    }

    #[tokio::test]
    async fn test_wgservice_action_allowlist() {
        let sd = TestDir::new("wgsvc-state");
        let td = TestDir::new("wgsvc-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        for bad in ["", "status", "start;id", "../bin/sh"] {
            let r = disp.rpc_wgservice(&json!({"action": bad})).await;
            assert_eq!(r["success"], false, "must reject wgservice action '{bad}'");
            assert!(
                r["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("unknown service action"),
                "unexpected error for '{bad}': {r}"
            );
        }

        for allowed in ["enable", "disable"] {
            let r = disp.rpc_wgservice(&json!({"action": allowed})).await;
            assert!(
                !r["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("unknown service action"),
                "wgservice allowlist must accept '{allowed}': {r}"
            );
        }

        // Verify zero-fork rc.d start-link scanner directly
        let rc_dir = td.path().join("rc.d");
        fs::create_dir_all(&rc_dir).unwrap();
        assert!(!rc_d_has_start_link(&rc_dir, "wg-home"));
        fs::write(rc_dir.join("K10wg-home"), "").unwrap();
        assert!(!rc_d_has_start_link(&rc_dir, "wg-home"));
        fs::write(rc_dir.join("S99wg-home"), "").unwrap();
        assert!(rc_d_has_start_link(&rc_dir, "wg-home"));
        assert!(!rc_d_has_start_link(&rc_dir, "wg-go"));
    }

    #[tokio::test]
    async fn test_geoipset_validates_xdb_and_persists() {
        let sd = TestDir::new("geo-state");
        let td = TestDir::new("geo-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        let v4_path = sd.path().join("ipdb").join("test_v4.xdb");
        let v6_path = sd.path().join("ipdb").join("test_v6.xdb");
        write_synthetic_xdb(&v4_path, 4);
        write_synthetic_xdb(&v6_path, 6);

        // Reject family mismatch (v6 file supplied for v4_path)
        let bad_fam = disp.rpc_geoipset(&json!({
            "v4_path": v6_path.to_string_lossy().to_string()
        }));
        assert_eq!(bad_fam["success"], false);

        // Reject path traversal
        let bad_trav = disp.rpc_geoipset(&json!({ "v4_path": "/etc/../tmp/a.xdb" }));
        assert_eq!(bad_trav["success"], false);

        // Valid paths persist to geoip.json
        let ok = disp.rpc_geoipset(&json!({
            "v4_path": v4_path.to_string_lossy().to_string(),
            "v6_path": v6_path.to_string_lossy().to_string(),
        }));
        assert_eq!(ok["success"], true);
        let saved = read_json_object_fresh(&sd.path().join("geoip.json"));
        assert_eq!(saved["v4_path"], v4_path.to_string_lossy().to_string());
        assert_eq!(saved["v6_path"], v6_path.to_string_lossy().to_string());
    }

    #[tokio::test]
    async fn test_geoipdel_managed_only_guard() {
        let sd = TestDir::new("geodel-state");
        let td = TestDir::new("geodel-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        let managed = sd.path().join("ipdb").join("ip2region_v4.xdb");
        let external = td.path().join("lucky-ip2region_v4.xdb");
        write_synthetic_xdb(&managed, 4);
        write_synthetic_xdb(&external, 4);

        // Configure v4_path pointing to managed file
        let _ = disp.rpc_geoipset(&json!({
            "v4_path": managed.to_string_lossy().to_string()
        }));

        // MUST refuse external paths (e.g. Lucky or arbitrary temp path) and traversal
        for forbidden in [
            "/etc/config/lucky.daji/ipdb/ip2region_v4.xdb",
            external.to_string_lossy().as_ref(),
            "../ip2region_v4.xdb",
            "not-an-xdb.txt",
        ] {
            let r = disp.rpc_geoipdel(&json!({"target": forbidden}));
            assert_eq!(r["success"], false, "must refuse deleting '{forbidden}'");
            assert!(external.exists(), "external file must never be deleted");
        }

        // Deleting managed target succeeds and clears geoip.json pointer
        let ok = disp.rpc_geoipdel(&json!({"target": "ip2region_v4"}));
        assert_eq!(ok["success"], true);
        assert!(!managed.exists());
        let saved = read_json_object_fresh(&sd.path().join("geoip.json"));
        assert_eq!(saved["v4_path"], "");
    }

    #[tokio::test]
    async fn test_geoipdownload_ssrf_rejection() {
        let sd = TestDir::new("geodl-state");
        let td = TestDir::new("geodl-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        for bad_url in [
            "http://127.0.0.1/ip.xdb",
            "http://localhost/ip.xdb",
            "http://192.168.1.1/ip.xdb",
            "http://10.0.0.1/ip.xdb",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/ip.xdb",
            "file:///etc/passwd",
            "ftp://example.com/ip.xdb",
            "http://2130706433/ip.xdb",
        ] {
            let r = disp.rpc_geoipdownload(&json!({"url": bad_url})).await;
            assert_eq!(r["success"], false, "SSRF guard must reject '{bad_url}'");
        }

        let bad_preset = disp
            .rpc_geoipdownload(&json!({"id": "unknown_preset"}))
            .await;
        assert_eq!(bad_preset["success"], false);

        // id="custom" must fall through to custom URL SSRF validation (not "unknown preset: custom")
        let custom_ssrf = disp
            .rpc_geoipdownload(&json!({"id": "custom", "url": "http://127.0.0.1/ip.xdb"}))
            .await;
        assert_eq!(custom_ssrf["success"], false);
        assert!(
            !custom_ssrf["error"]
                .as_str()
                .unwrap_or("")
                .contains("unknown preset"),
            "id='custom' must reach SSRF validation, got: {custom_ssrf}"
        );
    }

    #[tokio::test]
    async fn test_scan_disabled_and_enabled_non_disruptive() {
        let sd = TestDir::new("scan-state");
        let td = TestDir::new("scan-tmp");
        fs::write(
            td.path().join("arp"),
            "IP address HW type Flags HW address Mask Device\n192.168.1.20 0x1 0x2 aa:bb:cc:dd:ee:01 * br-lan\n",
        )
        .unwrap();
        fs::write(
            sd.path().join("auto.json"),
            r#"{"enabled":false,"threshold":5,"window":600,"ttl":86400}"#,
        )
        .unwrap();

        let disp = make_dispatcher(sd.path(), td.path(), false).await;
        let disabled = disp.rpc_scan().await;
        assert_eq!(disabled["success"], true);
        assert_eq!(disabled["scanned"], false);
        assert_eq!(disabled["neighbors"], 1);

        // Re-enable and verify scan completes cleanly and writes scan.json
        fs::write(
            sd.path().join("auto.json"),
            r#"{"enabled":true,"threshold":5,"window":600,"ttl":86400}"#,
        )
        .unwrap();
        let enabled = disp.rpc_scan().await;
        assert_eq!(enabled["success"], true);
        assert_eq!(enabled["scanned"], true);
        assert_eq!(enabled["neighbors"], 1);
        assert!(sd.path().join("scan.json").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_geoipdel_rejects_symlink_ipdb_dir_and_install_atomic_syncs() {
        let sd = TestDir::new("geodel-sym-state");
        let td = TestDir::new("geodel-sym-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        let outside_dir = td.path().join("outside-ipdb");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside_xdb = outside_dir.join("ip2region_v4.xdb");
        write_synthetic_xdb(&outside_xdb, 4);

        // Symlink state_dir/ipdb -> outside_dir; geoipdel must refuse and keep outside_xdb intact.
        std::os::unix::fs::symlink(&outside_dir, sd.path().join("ipdb")).unwrap();
        let res = disp.rpc_geoipdel(&json!({"target": "ip2region_v4"}));
        assert_eq!(res["success"], false, "geoipdel must reject symlinked ipdb dir");
        assert!(outside_xdb.exists(), "outside xdb must never be deleted");

        // Same-filesystem atomic install succeeds with sync_all before rename.
        let src = td.path().join("src.xdb");
        let dst = td.path().join("dst.xdb");
        write_synthetic_xdb(&src, 4);
        install_binary_atomic(&src, &dst, 0o644).unwrap();
        assert!(!src.exists());
        assert!(dst.exists());
    }

    #[tokio::test]
    async fn test_autodirect_provider_config_hardening_and_route_to_parity() {
        let sd = TestDir::new("ad-hardening-state");
        let td = TestDir::new("ad-hardening-tmp");
        let disp = make_dispatcher(sd.path(), td.path(), false).await;

        // 1. set_config rejects provider_path outside /etc/zora/providers/ or with bad chars
        for bad_path in [
            "/etc/passwd",
            "/etc/mihomo/providers/autodirect.yaml",
            "/etc/zora/providers/../passwd",
            "/etc/zora/providers/./autodirect.yaml",
            "/etc/zora/providers/",
            "autodirect.yaml",
            "/etc/zora/providers/a\"b.yaml",
            "/etc/zora/providers/a\\b.yaml",
            "/etc/zora/providers/a;id.yaml",
            "/etc/zora/providers/a$x.yaml",
            "/etc/zora/providers/a b.yaml",
        ] {
            let res = disp
                .rpc_autodirectact(&json!({
                    "action": "set_config",
                    "target": { "provider_path": bad_path }
                }))
                .await;
            assert_eq!(
                res["success"], false,
                "set_config must reject provider_path={bad_path:?}"
            );
        }

        // 2. set_config rejects invalid provider_name
        let long_name = "a".repeat(65);
        for bad_name in ["bad name", "a/b", "..", ".", "a;id", "a\"b", long_name.as_str()] {
            let res = disp
                .rpc_autodirectact(&json!({
                    "action": "set_config",
                    "target": { "provider_name": bad_name }
                }))
                .await;
            assert_eq!(
                res["success"], false,
                "set_config must reject provider_name={bad_name:?}"
            );
        }

        // 3. normalize_autodirect_cfg strips invalid provider_path & provider_name
        let mut raw_bad = Map::new();
        raw_bad.insert("provider_path".to_string(), json!("/etc/passwd"));
        raw_bad.insert("provider_name".to_string(), json!("bad/name"));
        let norm_bad = normalize_autodirect_cfg(&raw_bad);
        assert!(norm_bad.get("provider_path").is_none());
        assert!(norm_bad.get("provider_name").is_none());

        let mut raw_ok = Map::new();
        raw_ok.insert(
            "provider_path".to_string(),
            json!("/etc/zora/providers/custom.yaml"),
        );
        raw_ok.insert("provider_name".to_string(), json!("zora_custom.1"));
        let norm_ok = normalize_autodirect_cfg(&raw_ok);
        assert_eq!(
            norm_ok["provider_path"],
            "/etc/zora/providers/custom.yaml"
        );
        assert_eq!(norm_ok["provider_name"], "zora_custom.1");

        // 4. route_to parity when engine == "none"
        let long_grp = "g".repeat(129);
        for bad_grp in ["", "Dev\x07", "Dev\t1", "Dev\x7f", "Proxy Group", long_grp.as_str()] {
            let res = disp
                .rpc_autodirectact(&json!({
                    "action": "route_to",
                    "target": "ok.example.com",
                    "group": bad_grp
                }))
                .await;
            assert_eq!(res["success"], false, "group={bad_grp:?} must fail");
            assert_eq!(res["error"], "invalid group", "group={bad_grp:?}");
        }

        // engine == "none" with group == "DIRECT" must NOT delegate to add_autodirect_member
        let none_direct = disp
            .rpc_autodirectact(&json!({
                "action": "route_to",
                "target": "ok.example.com",
                "group": "DIRECT"
            }))
            .await;
        assert_eq!(none_direct["success"], false);
        assert_eq!(none_direct["error"], "未检测到代理内核");

        // 5. route_to parity for Mihomo and sing-box
        for (engine, label) in [("mihomo", "Mihomo"), ("singbox", "sing-box")] {
            fs::write(
                td.path().join("zora-proxy-engine.json"),
                json!({
                    "engine": engine,
                    "label": label,
                    "api": "http://127.0.0.1:9",
                    "clash_api": "http://127.0.0.1:9"
                })
                .to_string(),
            )
            .unwrap();
            disp.invalidate_path(&td.path().join("zora-proxy-engine.json"));

            // Space/UTF-8 custom groups return friendly non-Honk error (not "invalid group")
            for custom_grp in ["Proxy Group", "🚀 节点选择", "Streaming"] {
                let res = disp
                    .rpc_autodirectact(&json!({
                        "action": "route_to",
                        "target": "ok.example.com",
                        "group": custom_grp
                    }))
                    .await;
                assert_eq!(res["success"], false);
                let err = res["error"].as_str().unwrap_or("");
                assert!(
                    err.contains(label) && err.contains(custom_grp),
                    "expected friendly {label} error for {custom_grp:?}, got: {err}"
                );
            }

            // group == "DIRECT" / "direct" delegates to add_autodirect_member (not custom-group error)
            let direct_res = disp
                .rpc_autodirectact(&json!({
                    "action": "route_to",
                    "target": "ok.example.com",
                    "group": "direct"
                }))
                .await;
            let direct_err = direct_res["error"].as_str().unwrap_or("");
            assert!(
                !direct_err.contains("不支持自定义规则组"),
                "{engine} direct must delegate to add_autodirect_member, got: {direct_res}"
            );
        }
    }
}
