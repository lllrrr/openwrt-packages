//! M3B Write RPCs: QoS/DSCP (`qosadd`, `qosdel`, `gameqosset`), per-device rate & soft
//! conntrack limits (`limitset`, `limitdel`), IPv6 control (`ipv6set`), and Dnsmasq domain
//! blocker (`domainadd`, `domaindel`, `domainallow`, `domainallowdel`, `domaintoggle`,
//! `domainpause`, `domaintogglelog`) plus declarative `inet zora_limit`, `inet zora_tag`,
//! and `dnsmasq` reconcilers with 1:1 v3 Lua parity.
//!
//! NON-NEGOTIABLE ROUTER SAFETY INVARIANTS:
//! - NEVER run `fw4 reload` or `dnsmasq restart`. Only `SIGHUP` dnsmasq and atomic standalone
//!   `nft -f` on `inet zora_limit` / `inet zora_tag`.
//! - ALWAYS write dnsmasq-readable files with POSIX mode `0o644` and LF (`\n`) line endings.
//! - Recompute derived nftables / honk / dnsmasq artifacts from scratch on every apply so
//!   deleting a rule removes every derived entry.
//! - Gate kernel `nft` / `uci` / `sysctl` / `kill` invocations on `self.cfg.run_nft_selfcheck`
//!   so offline unit tests never touch the host kernel or processes.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Map, Value};

use crate::netlink;
use crate::nft_batch::{
    apply_nft_script, check_nft_script, clamp_nft_meta_length, clamp_nft_rate_bytes,
    sanitize_nft_comment_bounded, sanitize_nft_line_comment, unload_nft_table,
    validate_nft_v4_elements, validate_nft_v6_elements, NftFamily, MAX_NFT_IDENT_LEN,
};
use crate::params::{param_bool, param_i64, param_str};
use crate::rpc::{LanInfo, ZoraDispatcher};
use crate::tc_limit::{mbps_to_kbps, reconcile_tc_limits, DeviceLimitSpec, TcApplyOutcome};
use crate::state::{
    detect_wan_dev, normalize_ip_or_cidr, normalize_ip_or_cidr_family, normalize_mac,
    now_unix_secs, proc_find_pid_by_name, read_string_bounded, read_uci_option, scan_procs,
};
use crate::write_util::{
    append_evlog, is_trusted_proxy_target, load_trusted_proxy_cidrs, read_json_object_fresh,
    run_cmd_bounded, state_file_lock, try_read_json_object_fresh, write_json_atomic,
    write_stream_atomic, write_text_atomic, ParsedCidr, MAX_DOMAINS_JSON_RW_BYTES,
};

const VALID_DSCP: &[&str] = &["ef", "cs5", "cs4", "af41", "cs0", "af11", "cs2", "cs1"];
const GAME_DSCP: &str = "ef";
const MAX_MANUAL_DOMAINS: usize = 5000;
const MAX_PAUSE_SECS: i64 = 86400 * 7;
const BYPASS_INC_PATH: &str = "/etc/honk/inc/zora.dae";
const SYSCTL_IPV6_PATH: &str = "/etc/sysctl.d/99-zora-ipv6.conf";

fn applied_nft_scripts() -> &'static Mutex<HashMap<PathBuf, String>> {
    static APPLIED: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    APPLIED.get_or_init(|| Mutex::new(HashMap::new()))
}

impl ZoraDispatcher {
    // =========================================================================
    // 1. limitset — Per-device bandwidth & soft conntrack cap upsert
    // =========================================================================
    pub(crate) async fn rpc_limitset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("limitset") {
            return json!({"success": false, "error": e});
        }

        let lan = self.read_lan_info();
        let ip_raw = param_str(params, "ip", "");
        let Some(ip) = valid_lan_ip(&ip_raw, &lan) else {
            return err_json("invalid LAN IP");
        };

        let up = match parse_nonneg_finite(params.get("up_mbps"), 0.0) {
            Ok(v) => v,
            Err(_) => {
                return err_json("up_mbps, down_mbps and ct_limit must be finite non-negative numbers");
            }
        };
        let dn = match parse_nonneg_finite(params.get("down_mbps"), 0.0) {
            Ok(v) => v,
            Err(_) => {
                return err_json("up_mbps, down_mbps and ct_limit must be finite non-negative numbers");
            }
        };
        let ct_raw = match parse_nonneg_finite(params.get("ct_limit"), 0.0) {
            Ok(v) => v,
            Err(_) => {
                return err_json("up_mbps, down_mbps and ct_limit must be finite non-negative numbers");
            }
        };
        let ct = ct_raw.floor() as u64;
        if ct > 0 && self.is_trusted_proxy(&ip) {
            return err_json("cannot set conntrack limit on trusted proxy");
        }

        let enabled = param_bool(params, "enabled", true);
        let start = param_str(params, "start", "").trim().to_string();
        let stop = param_str(params, "stop", "").trim().to_string();
        if !start.is_empty() && hm_to_min(&start).is_none() {
            return err_json("invalid start time (HH:MM)");
        }
        if !stop.is_empty() && hm_to_min(&stop).is_none() {
            return err_json("invalid stop time (HH:MM)");
        }

        let day_list = parse_limit_days(params.get("days"));
        let mac_raw = param_str(params, "mac", "");
        let mac = if mac_raw.trim().is_empty() {
            String::new()
        } else {
            normalize_mac(&mac_raw).unwrap_or_else(|| mac_raw.trim().to_string())
        };
        let note: String = param_str(params, "note", "").chars().take(64).collect();

        let limits_path = self.state_path("limits.json");
        let mut cfg = read_json_object_fresh(&limits_path);
        let mut rules: Vec<Value> = cfg
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let entry = json!({
            "ip": ip,
            "mac": mac,
            "up_mbps": up,
            "down_mbps": dn,
            "ct_limit": ct,
            "days": day_list,
            "start": start,
            "stop": stop,
            "enabled": enabled,
            "note": note,
        });

        let mut replaced = false;
        for slot in &mut rules {
            if slot.get("ip").and_then(Value::as_str) == Some(ip.as_str()) {
                *slot = entry.clone();
                replaced = true;
                break;
            }
        }
        if !replaced {
            rules.push(entry.clone());
        }
        cfg.insert("rules".to_string(), Value::Array(rules));

        if let Err(e) = write_json_atomic(&limits_path, &Value::Object(cfg), 0o644) {
            return err_json(&format!("cannot save limits: {e}"));
        }
        self.invalidate_path(&limits_path);

        if ct == 0 {
            self.clear_capped_ip(&ip);
        }

        let applied = self.reconcile_zora_limit().await.is_ok();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "limitset",
            &format!("limitset ip={ip} up={up} down={dn} ct={ct} enabled={enabled}"),
        );

        json!({
            "success": true,
            "running": true,
            "rule": entry,
            "applied": applied,
        })
    }

    // =========================================================================
    // 2. limitdel — Remove per-device limit rule and reconcile inet zora_limit
    // =========================================================================
    pub(crate) async fn rpc_limitdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("limitdel") {
            return json!({"success": false, "error": e});
        }

        let ip_raw = param_str(params, "ip", "");
        let Some(ip) = normalize_ip_addr(&ip_raw) else {
            return err_json("invalid IP");
        };

        let limits_path = self.state_path("limits.json");
        let mut cfg = read_json_object_fresh(&limits_path);
        let rules: Vec<Value> = cfg
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let before = rules.len();
        let keep: Vec<Value> = rules
            .into_iter()
            .filter(|r| r.get("ip").and_then(Value::as_str) != Some(ip.as_str()))
            .collect();
        if keep.len() == before {
            return err_json("no such rule");
        }

        cfg.insert("rules".to_string(), Value::Array(keep));
        if let Err(e) = write_json_atomic(&limits_path, &Value::Object(cfg), 0o644) {
            return err_json(&format!("cannot save limits: {e}"));
        }
        self.invalidate_path(&limits_path);

        self.clear_capped_ip(&ip);
        let applied = self.reconcile_zora_limit().await.is_ok();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "limitdel",
            &format!("limitdel ip={ip}"),
        );

        json!({
            "success": true,
            "running": true,
            "ip": ip,
            "applied": applied,
        })
    }

    // =========================================================================
    // 3. qosadd — Add per-app / per-device DSCP or scheduled block rule
    // =========================================================================
    pub(crate) async fn rpc_qosadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("qosadd") {
            return json!({"success": false, "error": e});
        }

        let ip_raw = param_str(params, "ip", "").trim().to_string();
        let app_raw = param_str(params, "app", "").trim().to_string();
        if ip_raw.is_empty() && app_raw.is_empty() {
            return err_json("pick a device, an app, or both");
        }

        let ip = if ip_raw.is_empty() {
            String::new()
        } else {
            match normalize_ip_or_cidr(&ip_raw) {
                Some(norm) => norm,
                None => return err_json("invalid IP address or CIDR"),
            }
        };

        if !app_raw.is_empty() && !is_valid_app_name(&app_raw) {
            return err_json("invalid app name");
        }

        let dscp_raw = param_str(params, "dscp", "").trim().to_ascii_lowercase();
        let is_block = dscp_raw == "block";
        let dscp = if is_block {
            None
        } else if dscp_raw.is_empty() {
            Some("cs1".to_string())
        } else if is_valid_dscp(&dscp_raw) {
            Some(dscp_raw)
        } else {
            return err_json("unknown class");
        };

        if is_block && !ip.is_empty() && self.is_trusted_proxy(&ip) {
            return err_json("cannot block trusted proxy");
        }

        let norm_sched = if is_block {
            match params.get("schedule").filter(|v| !v.is_null()) {
                Some(Value::String(s)) if s.trim().is_empty() => None,
                Some(v) => match normalize_qos_schedule_strict(v) {
                    Ok(opt) => opt,
                    Err(e) => return err_json(&e),
                },
                None => None,
            }
        } else {
            None
        };
        let sched_str = norm_sched
            .as_ref()
            .map(format_qos_schedule)
            .unwrap_or_default();
        let sched_val = norm_sched.as_ref().map(qos_schedule_to_json);

        let qos_path = self.state_path("app_qos.json");
        let mut doc = read_json_object_fresh(&qos_path);
        let mut seq = doc.get("seq").and_then(Value::as_u64).unwrap_or(0);
        let mut rules: Vec<Value> = doc
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        for existing in &mut rules {
            let e_ip = existing.get("ip").and_then(Value::as_str).unwrap_or("");
            let e_app = existing.get("app").and_then(Value::as_str).unwrap_or("");
            if e_ip == ip && e_app == app_raw {
                let e_action = existing
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("dscp");
                if is_block && e_action == "block" {
                    let eid = existing.get("id").cloned().unwrap_or(json!(0));
                    if let Some(obj) = existing.as_object_mut() {
                        if let Some(sv) = sched_val.clone() {
                            obj.insert("schedule".to_string(), sv);
                        } else {
                            obj.remove("schedule");
                        }
                    }
                    doc.insert("seq".to_string(), json!(seq));
                    doc.insert("rules".to_string(), Value::Array(rules));
                    if let Err(e) = write_json_atomic(&qos_path, &Value::Object(doc), 0o644) {
                        return err_json(&format!("cannot save app_qos: {e}"));
                    }
                    self.invalidate_path(&qos_path);
                    let applied = self.reconcile_zora_tag().await.is_ok();
                    append_evlog(
                        &self.cfg.tmp_dir,
                        "info",
                        "qosadd",
                        &format!("qosadd updated block rule id={eid} ip={ip} app={app_raw}"),
                    );
                    let mut resp = Map::new();
                    resp.insert("success".to_string(), Value::Bool(true));
                    resp.insert("running".to_string(), Value::Bool(true));
                    resp.insert("id".to_string(), eid);
                    resp.insert("updated".to_string(), Value::Bool(true));
                    resp.insert("applied".to_string(), Value::Bool(applied));
                    if let Some(sv) = sched_val {
                        resp.insert("schedule".to_string(), sv);
                    }
                    resp.insert("schedule_str".to_string(), Value::String(sched_str));
                    return Value::Object(resp);
                }
                return err_json("that rule already exists");
            }
        }

        seq += 1;
        let mut rule = Map::new();
        rule.insert("id".to_string(), json!(seq));
        rule.insert("ip".to_string(), Value::String(ip.clone()));
        rule.insert("app".to_string(), Value::String(app_raw.clone()));
        if let Some(ref d) = dscp {
            rule.insert("dscp".to_string(), Value::String(d.clone()));
        }
        rule.insert(
            "action".to_string(),
            Value::String(if is_block { "block" } else { "dscp" }.to_string()),
        );
        if let Some(ref sv) = sched_val {
            rule.insert("schedule".to_string(), sv.clone());
        }
        rules.push(Value::Object(rule));
        doc.insert("seq".to_string(), json!(seq));
        doc.insert("rules".to_string(), Value::Array(rules));

        if let Err(e) = write_json_atomic(&qos_path, &Value::Object(doc), 0o644) {
            return err_json(&format!("cannot save app_qos: {e}"));
        }
        self.invalidate_path(&qos_path);

        let applied = self.reconcile_zora_tag().await.is_ok();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "qosadd",
            &format!(
                "qosadd id={seq} ip={ip} app={app_raw} action={}",
                if is_block {
                    "block"
                } else {
                    dscp.as_deref().unwrap_or("cs1")
                }
            ),
        );

        let mut resp = Map::new();
        resp.insert("success".to_string(), Value::Bool(true));
        resp.insert("running".to_string(), Value::Bool(true));
        resp.insert("id".to_string(), json!(seq));
        resp.insert("applied".to_string(), Value::Bool(applied));
        if let Some(sv) = sched_val {
            resp.insert("schedule".to_string(), sv);
        }
        resp.insert("schedule_str".to_string(), Value::String(sched_str));
        Value::Object(resp)
    }

    // =========================================================================
    // 4. qosdel — Delete per-app / per-device QoS rule and reconcile zora_tag
    // =========================================================================
    pub(crate) async fn rpc_qosdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("qosdel") {
            return json!({"success": false, "error": e});
        }

        let id = param_str(params, "id", "").trim().to_string();
        if id.is_empty() {
            return err_json("no such rule");
        }

        let qos_path = self.state_path("app_qos.json");
        let mut doc = read_json_object_fresh(&qos_path);
        let rules: Vec<Value> = doc
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let before = rules.len();
        let keep: Vec<Value> = rules
            .into_iter()
            .filter(|r| json_val_id_string(r.get("id")).as_deref() != Some(id.as_str()))
            .collect();
        if keep.len() == before {
            return err_json("no such rule");
        }

        doc.insert("rules".to_string(), Value::Array(keep));
        if let Err(e) = write_json_atomic(&qos_path, &Value::Object(doc), 0o644) {
            return err_json(&format!("cannot save app_qos: {e}"));
        }
        self.invalidate_path(&qos_path);

        let applied = self.reconcile_zora_tag().await.is_ok();
        append_evlog(&self.cfg.tmp_dir, "info", "qosdel", &format!("qosdel id={id}"));

        json!({
            "success": true,
            "running": true,
            "id": id,
            "applied": applied,
        })
    }

    // =========================================================================
    // 5. gameqosset — Configure Game QoS devices/ports/dry-run and reconcile
    // =========================================================================
    pub(crate) async fn rpc_gameqosset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("gameqosset") {
            return json!({"success": false, "error": e});
        }

        let path = self.state_path("gameqos.json");
        let mut cfg = read_json_object_fresh(&path);
        cfg.entry("enabled".to_string())
            .or_insert(Value::Bool(false));
        cfg.entry("devices".to_string())
            .or_insert_with(|| Value::Array(Vec::new()));
        cfg.entry("extra_ports".to_string())
            .or_insert_with(|| Value::Array(Vec::new()));

        let is_dry = param_bool(params, "dry_run", false);

        if let Some(en_v) = params.get("enabled") {
            if !en_v.is_null() && !matches!(en_v, Value::String(s) if s.trim().is_empty()) {
                cfg.insert(
                    "enabled".to_string(),
                    Value::Bool(param_bool(params, "enabled", false)),
                );
            }
        }

        let cfg_mode = cfg
            .get("mode")
            .and_then(Value::as_str)
            .and_then(normalize_game_mode)
            .unwrap_or("or");

        if let Some(devs_raw) = params.get("devices").filter(|v| !v.is_null()) {
            let parsed_devs = match parse_game_devices(devs_raw, cfg_mode) {
                Ok(d) => d,
                Err(e) => return err_json(&e),
            };
            cfg.insert("devices".to_string(), Value::Array(parsed_devs));
        }

        if let Some(ep_raw) = params.get("extra_ports").filter(|v| !v.is_null()) {
            let parsed = match parse_game_expr_value(ep_raw) {
                Ok(p) => p,
                Err(e) => return err_json(&e),
            };
            let stored = if parsed.branches.is_empty() {
                Value::Array(Vec::new())
            } else if parsed.branches.len() == 1
                && parsed.branches[0].proto == "udp"
                && parsed.branches[0].len_val.is_none()
                && parsed.branches[0].neg.is_empty()
            {
                Value::Array(
                    parsed.branches[0]
                        .pos
                        .iter()
                        .cloned()
                        .map(Value::String)
                        .collect(),
                )
            } else {
                Value::String(format_game_expr(&parsed))
            };
            cfg.insert("extra_ports".to_string(), stored);
        }

        let mut updated_interval: Option<u64> = None;
        if let Some(iv) = param_i64(params, "interval") {
            if (3..=300).contains(&iv) {
                let iv_u = iv as u64;
                cfg.insert("interval".to_string(), json!(iv_u));
                updated_interval = Some(iv_u);
            }
        }

        if is_dry {
            let (body, game_rules, _, _) = self.build_zora_tag_ruleset(Some(&cfg));
            let (nft_valid, nft_error) = if self.cfg.run_nft_selfcheck {
                match check_nft_script(&body, 10).await {
                    Ok(()) => (true, String::new()),
                    Err(e) => (false, e),
                }
            } else {
                (true, String::new())
            };

            return json!({
                "success": true,
                "running": true,
                "dry_run": true,
                "nft_valid": nft_valid,
                "nft_error": nft_error,
                "game_rules": game_rules,
                "devices": cfg.get("devices").cloned().unwrap_or_else(|| json!([])),
                "script": body,
            });
        }

        if let Some(iv_u) = updated_interval {
            let _ = write_text_atomic(&self.state_path("qos_interval"), &iv_u.to_string(), 0o644);
        }

        let mut auto_enabled_feature = false;
        let enabled_now = cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        if enabled_now {
            let feat_path = self.state_path("features.json");
            let mut feat = read_json_object_fresh(&feat_path);
            if feat.get("game_qos").and_then(Value::as_bool) == Some(false) {
                feat.insert("game_qos".to_string(), Value::Bool(true));
                if write_json_atomic(&feat_path, &Value::Object(feat), 0o644).is_ok() {
                    self.invalidate_path(&feat_path);
                    auto_enabled_feature = true;
                }
            }
        }

        let devices_out = cfg.get("devices").cloned().unwrap_or_else(|| json!([]));
        if let Err(e) = write_json_atomic(&path, &Value::Object(cfg), 0o644) {
            return err_json(&format!("cannot save gameqos: {e}"));
        }
        self.invalidate_path(&path);

        let applied = self.reconcile_zora_tag().await.is_ok();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "gameqosset",
            &format!("gameqosset enabled={enabled_now} applied={applied}"),
        );

        let mut resp = Map::new();
        resp.insert("success".to_string(), Value::Bool(true));
        resp.insert("running".to_string(), Value::Bool(true));
        resp.insert("enabled".to_string(), Value::Bool(enabled_now));
        resp.insert("devices".to_string(), devices_out);
        resp.insert("applied".to_string(), Value::Bool(applied));
        if auto_enabled_feature {
            resp.insert("auto_enabled_feature".to_string(), Value::Bool(true));
        }
        Value::Object(resp)
    }

    // =========================================================================
    // 6. ipv6set — Toggle WAN/LAN IPv6 safely (NO fw4 reload, NO dnsmasq restart)
    // =========================================================================
    pub(crate) async fn rpc_ipv6set(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("ipv6set") {
            return json!({"success": false, "error": e});
        }

        let on = param_bool_aliases(params, &["on_", "on", "enabled"], false);
        let wan_dev = self.resolve_wan_dev();
        let phys_dev = read_uci_option(&self.cfg.uci_dir.join("network"), "wan", "device")
            .and_then(|d| sanitize_dev(&d));

        let mut sc_lines = vec![
            format!("net.ipv6.conf.{wan_dev}.disable_ipv6={}", if on { 0 } else { 1 }),
            format!("net.ipv6.conf.{wan_dev}.accept_ra={}", if on { 2 } else { 0 }),
        ];
        if let Some(ref pdev) = phys_dev {
            if pdev != &wan_dev {
                sc_lines.push(format!(
                    "net.ipv6.conf.{pdev}.accept_ra={}",
                    if on { 2 } else { 0 }
                ));
            }
        }
        let sysctl_body = format!("{}\n", sc_lines.join("\n"));

        let sysctl_path = if self.cfg.run_nft_selfcheck {
            PathBuf::from(SYSCTL_IPV6_PATH)
        } else {
            self.state_path("99-zora-ipv6.conf")
        };

        if let Err(e) = write_text_atomic(&sysctl_path, &sysctl_body, 0o644) {
            return err_json(&format!("failed to write sysctl config: {e}"));
        }

        if self.cfg.run_nft_selfcheck {
            if on {
                // Ensure WAN zone forward policy is REJECT via UCI commit only (never `fw4 reload`!).
                if let Ok((0, fw_out, _)) = run_cmd_bounded("uci", &["-q", "show", "firewall"], 5).await {
                    if let Some(wan_sec) = find_uci_wan_firewall_section(&fw_out) {
                        let cur_fwd = read_uci_option(
                            &self.cfg.uci_dir.join("firewall"),
                            &wan_sec,
                            "forward",
                        )
                        .unwrap_or_default();
                        if cur_fwd != "REJECT" {
                            let kv = format!("firewall.{wan_sec}.forward=REJECT");
                            let _ = run_cmd_bounded("uci", &["set", &kv], 5).await;
                            let _ = run_cmd_bounded("uci", &["commit", "firewall"], 5).await;
                        }
                    }
                }
                for kv in [
                    "network.wan.ipv6=auto",
                    "network.wan6=interface",
                    "network.wan6.device=@wan",
                    "network.wan6.proto=dhcpv6",
                    "network.wan6.reqaddress=try",
                    "network.wan6.reqprefix=auto",
                ] {
                    let _ = run_cmd_bounded("uci", &["set", kv], 5).await;
                }
                let _ = run_cmd_bounded("uci", &["commit", "network"], 5).await;

                for kv in [
                    "dhcp.lan.ra=server",
                    "dhcp.lan.dhcpv6=server",
                    "dhcp.lan.ndp=disabled",
                    "dhcp.lan.ra_default=1",
                    "dhcp.@dnsmasq[0].filter_aaaa=0",
                ] {
                    let _ = run_cmd_bounded("uci", &["set", kv], 5).await;
                }
                let _ = run_cmd_bounded("uci", &["commit", "dhcp"], 5).await;
            } else {
                let _ = run_cmd_bounded("uci", &["set", "network.wan.ipv6=0"], 5).await;
                let _ = run_cmd_bounded("uci", &["-q", "delete", "network.wan6"], 5).await;
                let _ = run_cmd_bounded("uci", &["commit", "network"], 5).await;

                for kv in [
                    "dhcp.lan.ra=disabled",
                    "dhcp.lan.dhcpv6=disabled",
                    "dhcp.lan.ndp=disabled",
                    "dhcp.@dnsmasq[0].filter_aaaa=1",
                ] {
                    let _ = run_cmd_bounded("uci", &["set", kv], 5).await;
                }
                let _ = run_cmd_bounded("uci", &["-q", "delete", "dhcp.lan.ra_default"], 5).await;
                let _ = run_cmd_bounded("uci", &["commit", "dhcp"], 5).await;
            }

            let _ = run_cmd_bounded("sysctl", &["-p", &sysctl_path.to_string_lossy()], 5).await;
            if on {
                let _ = run_cmd_bounded("ubus", &["call", "network", "reload"], 5).await;
                let _ = run_cmd_bounded("ifup", &["wan6"], 5).await;
            } else {
                let _ = run_cmd_bounded("ifdown", &["wan6"], 5).await;
                let _ = run_cmd_bounded("ubus", &["call", "network", "reload"], 5).await;
            }
            let _ = run_cmd_bounded("/etc/init.d/odhcpd", &["reload"], 5).await;
            // SIGHUP dnsmasq only — never `dnsmasq restart`.
            let _ = self.sighup_dnsmasq().await;
        }

        self.snapshots.clear();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "ipv6set",
            &format!("ipv6set enabled={on} wan_dev={wan_dev}"),
        );

        json!({
            "success": true,
            "running": true,
            "enabled": on,
            "wan_dev": wan_dev,
            "sysctl_path": sysctl_path.to_string_lossy(),
        })
    }

    // =========================================================================
    // 7. domainadd — Add manual blocked domain and reconcile dnsmasq
    // =========================================================================
    pub(crate) async fn rpc_domainadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domainadd") {
            return json!({"success": false, "error": e});
        }

        let raw_name = first_non_empty_param(params, &["name", "domain"]);
        let norm = match validate_domain(&raw_name) {
            Ok(d) => d,
            Err(_) => return err_json("not a domain"),
        };
        let note = param_str(params, "note", "").trim().to_string();

        let domains_path = self.state_path("domains.json");
        let mut doc = match load_domains_doc(&domains_path) {
            Ok(d) => d,
            Err(e) => return err_json(&e),
        };

        if let Some((_, parent)) = norm.split_once('.') {
            if let Some(parent_allow) = match_suffix_map(&doc.allow, parent) {
                return err_json(&format!(
                    "domain is shadowed by parent allowlist: {parent_allow}"
                ));
            }
        }

        let cleared_allow = doc.allow.remove(&norm).is_some();
        if doc.names.contains_key(&norm) {
            if cleared_allow {
                if let Err(e) = save_domains_doc(&domains_path, &doc) {
                    return err_json(&format!("cannot save domains: {e}"));
                }
                self.invalidate_path(&domains_path);
                let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
            }
            return json!({
                "success": true,
                "running": true,
                "domain": norm,
                "duplicate": true,
            });
        }

        let manual_cnt = doc.names.values().filter(|v| !is_feed_raw(v)).count();
        if manual_cnt >= MAX_MANUAL_DOMAINS {
            return err_json("domain list is full");
        }

        let mut entry = Map::new();
        entry.insert("since".to_string(), json!(now_unix_secs()));
        entry.insert("source".to_string(), Value::String("manual".to_string()));
        if !note.is_empty() {
            entry.insert("note".to_string(), Value::String(note));
        }
        doc.names.insert(norm.clone(), Value::Object(entry));

        if let Err(e) = save_domains_doc(&domains_path, &doc) {
            return err_json(&format!("cannot save domains: {e}"));
        }
        self.invalidate_path(&domains_path);
        let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domainadd",
            &format!("domainadd domain={norm}"),
        );

        json!({
            "success": true,
            "running": true,
            "domain": norm,
        })
    }

    // =========================================================================
    // 8. domaindel — Remove blocked domain and reconcile dnsmasq
    // =========================================================================
    pub(crate) async fn rpc_domaindel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domaindel") {
            return json!({"success": false, "error": e});
        }

        let raw_name = first_non_empty_param(params, &["name", "domain"]);
        let norm = normalize_domain_loose(&raw_name);
        if norm.is_empty() {
            return err_json("not in the list");
        }

        let domains_path = self.state_path("domains.json");
        let mut doc = match load_domains_doc(&domains_path) {
            Ok(d) => d,
            Err(e) => return err_json(&e),
        };
        if doc.names.remove(&norm).is_none() {
            return err_json("not in the list");
        }

        if let Err(e) = save_domains_doc(&domains_path, &doc) {
            return err_json(&format!("cannot save domains: {e}"));
        }
        self.invalidate_path(&domains_path);
        let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domaindel",
            &format!("domaindel domain={norm}"),
        );

        json!({
            "success": true,
            "running": true,
            "domain": norm,
        })
    }

    // =========================================================================
    // 9. domainallow — Add persistent allowlist override (shadows feed entries)
    // =========================================================================
    pub(crate) async fn rpc_domainallow(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domainallow") {
            return json!({"success": false, "error": e});
        }

        let raw_name = first_non_empty_param(params, &["name", "domain"]);
        let norm = match validate_domain(&raw_name) {
            Ok(d) => d,
            Err(_) => return err_json("not a domain"),
        };
        let note = param_str(params, "note", "").trim().to_string();

        let domains_path = self.state_path("domains.json");
        let mut doc = match load_domains_doc(&domains_path) {
            Ok(d) => d,
            Err(e) => return err_json(&e),
        };

        let mut allow_entry = Map::new();
        allow_entry.insert("since".to_string(), json!(now_unix_secs()));
        if !note.is_empty() {
            allow_entry.insert("note".to_string(), Value::String(note));
        }
        doc.allow.insert(norm.clone(), Value::Object(allow_entry));

        // Keep feed-sourced entries shadowed in `names` so `domainallowdel` restores blocking immediately.
        let had_block = doc.names.contains_key(&norm);
        if had_block && doc.names.get(&norm).is_some_and(|v| !is_feed_raw(v)) {
            doc.names.remove(&norm);
        }

        if let Err(e) = save_domains_doc(&domains_path, &doc) {
            return err_json(&format!("cannot save domains: {e}"));
        }
        self.invalidate_path(&domains_path);
        let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domainallow",
            &format!("domainallow name={norm} removed_block={had_block}"),
        );

        json!({
            "success": true,
            "running": true,
            "name": norm,
            "removed_block": had_block,
            "count": doc.names.len(),
            "allow_count": doc.allow.len(),
        })
    }

    // =========================================================================
    // 10. domainallowdel — Remove allowlist entry and reconcile dnsmasq
    // =========================================================================
    pub(crate) async fn rpc_domainallowdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domainallowdel") {
            return json!({"success": false, "error": e});
        }

        let raw_name = first_non_empty_param(params, &["name", "domain"]);
        let norm = normalize_domain_loose(&raw_name);
        let domains_path = self.state_path("domains.json");
        let mut doc = match load_domains_doc(&domains_path) {
            Ok(d) => d,
            Err(e) => return err_json(&e),
        };
        doc.allow.remove(&norm);

        if let Err(e) = save_domains_doc(&domains_path, &doc) {
            return err_json(&format!("cannot save domains: {e}"));
        }
        self.invalidate_path(&domains_path);
        let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domainallowdel",
            &format!("domainallowdel name={norm}"),
        );

        json!({
            "success": true,
            "running": true,
            "name": norm,
            "allow_count": doc.allow.len(),
        })
    }

    // =========================================================================
    // 11. domaintoggle — Enable/disable domain blocker (supports `on_` and `on`)
    // =========================================================================
    pub(crate) async fn rpc_domaintoggle(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domaintoggle") {
            return json!({"success": false, "error": e});
        }

        let enabled = param_bool_aliases(params, &["on_", "on", "enabled"], true);
        let domains_path = self.state_path("domains.json");
        let mut doc = match load_domains_doc(&domains_path) {
            Ok(d) => d,
            Err(e) => return err_json(&e),
        };
        doc.enabled = enabled;
        if enabled {
            doc.paused_until = 0;
        }

        if let Err(e) = save_domains_doc(&domains_path, &doc) {
            return err_json(&format!("cannot save domains: {e}"));
        }
        self.invalidate_path(&domains_path);
        let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
        let _ = fs::remove_file(self.tmp_path("zora-dnshits-cache.json"));
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domaintoggle",
            &format!("domaintoggle enabled={enabled}"),
        );

        json!({
            "success": true,
            "running": true,
            "enabled": doc.enabled,
            "paused_until": doc.paused_until,
        })
    }

    // =========================================================================
    // 12. domainpause — Temporarily pause (or resume when seconds <= 0)
    // =========================================================================
    pub(crate) async fn rpc_domainpause(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domainpause") {
            return json!({"success": false, "error": e});
        }

        let secs = param_i64(params, "seconds")
            .or_else(|| param_i64(params, "secs"))
            .unwrap_or(0);
        let domains_path = self.state_path("domains.json");
        let mut doc = match load_domains_doc(&domains_path) {
            Ok(d) => d,
            Err(e) => return err_json(&e),
        };

        let now = now_unix_secs();
        doc.paused_until = if secs <= 0 {
            self.adblock_pause_mono_until
                .store(0, std::sync::atomic::Ordering::Release);
            0
        } else {
            let dur = secs.min(MAX_PAUSE_SECS) as u64;
            self.adblock_pause_mono_until.store(
                self.mono_secs().saturating_add(dur),
                std::sync::atomic::Ordering::Release,
            );
            now.saturating_add(dur)
        };

        if let Err(e) = save_domains_doc(&domains_path, &doc) {
            return err_json(&format!("cannot save domains: {e}"));
        }
        self.invalidate_path(&domains_path);
        let _ = self.reconcile_dnsmasq_domains_with_doc(&doc).await;
        let _ = fs::remove_file(self.tmp_path("zora-dnshits-cache.json"));
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domainpause",
            &format!("domainpause seconds={secs} paused_until={}", doc.paused_until),
        );

        json!({
            "success": true,
            "running": true,
            "paused": doc.paused_until > 0,
            "paused_until": doc.paused_until,
            "enabled": doc.enabled,
        })
    }

    // =========================================================================
    // 13. domaintogglelog — Toggle dnsmasq logqueries (`on_` and `on`, SIGHUP only)
    // =========================================================================
    pub(crate) async fn rpc_domaintogglelog(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("domaintogglelog") {
            return json!({"success": false, "error": e});
        }

        let enabled = param_bool_aliases(params, &["on_", "on", "enabled"], true);
        if self.cfg.run_nft_selfcheck {
            let kv = format!("dhcp.@dnsmasq[0].logqueries={}", if enabled { "1" } else { "0" });
            let _ = run_cmd_bounded("uci", &["set", &kv], 5).await;
            let _ = run_cmd_bounded("uci", &["commit", "dhcp"], 5).await;
            let _ = self.sighup_dnsmasq().await;
        }
        let _ = fs::remove_file(self.tmp_path("zora-dnshits-cache.json"));
        self.snapshots.clear();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "domaintogglelog",
            &format!("domaintogglelog enabled={enabled}"),
        );

        json!({
            "success": true,
            "running": true,
            "enabled": enabled,
        })
    }

    // =========================================================================
    // Reconciler 1: standalone `table inet zora_limit` (rate + hysteresis ct cap)
    // =========================================================================
    pub(crate) async fn reconcile_zora_limit(&self) -> Result<Value, String> {
        self.reconcile_zora_limit_at(now_unix_secs() as i64).await
    }

    pub(crate) async fn reconcile_zora_limit_at(&self, now: i64) -> Result<Value, String> {
        let limit_nft = self.limit_nft_path();
        let nft_lock = state_file_lock(&limit_nft);
        let _nft_guard = nft_lock.lock().await;

        let limits_path = self.state_path("limits.json");
        let cfg = read_json_object_fresh(&limits_path);
        let explicit_rules = cfg
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let lan = self.read_lan_info();
        let mut rules = self.merge_group_soft_limits(&explicit_rules, &lan, now);

        // Merge exceeded app-duration quota rate limits declaratively (never mutates limits.json).
        let quota_enf = self.active_quota_enforcement(now);
        for (ip, mbps) in quota_enf.limits {
            if let Some(existing) = rules
                .iter_mut()
                .find(|r| r.get("ip").and_then(Value::as_str) == Some(ip.as_str()))
            {
                let sched_active = limit_rule_schedule_active(existing, now);
                if let Some(obj) = existing.as_object_mut() {
                    if sched_active {
                        let cur_up = val_as_f64(obj.get("up_mbps"));
                        let cur_dn = val_as_f64(obj.get("down_mbps"));
                        let new_up = if cur_up > 0.0 { cur_up.min(mbps) } else { mbps };
                        let new_dn = if cur_dn > 0.0 { cur_dn.min(mbps) } else { mbps };
                        obj.insert("up_mbps".to_string(), json!(new_up));
                        obj.insert("down_mbps".to_string(), json!(new_dn));
                    } else {
                        // Do not accidentally activate a disabled/inactive entry's ct_limit.
                        obj.insert("up_mbps".to_string(), json!(mbps));
                        obj.insert("down_mbps".to_string(), json!(mbps));
                        obj.remove("ct_limit");
                        obj.remove("days");
                        obj.remove("start");
                        obj.remove("stop");
                    }
                    obj.insert("enabled".to_string(), json!(true));
                }
            } else {
                rules.push(json!({
                    "ip": ip,
                    "up_mbps": mbps,
                    "down_mbps": mbps,
                    "enabled": true,
                    "note": "app_quota",
                }));
            }
        }

        // Load live conns & capped map from RAM and evaluate 85% hysteresis soft conntrack cap.
        let live = self.current_live_traffic();
        let live_exists = live.ts > 0
            || !live.conns.is_empty()
            || !live.capped.is_empty()
            || self.tmp_path("zora-traffic-live.json").is_file();

        let conns: HashMap<String, u64> = live.conns.clone();

        let mut capped: BTreeSet<String> = live
            .capped
            .iter()
            .filter(|(_, v)| **v)
            .map(|(k, _)| k.clone())
            .collect();

        let trusted_proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        let mut cap_changed = false;
        let mut rule_ips = HashSet::new();
        for r in &rules {
            let Some(ip) = r.get("ip").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                continue;
            };
            rule_ips.insert(ip.to_string());
            let ct_lim = val_as_u64(r.get("ct_limit"));
            if ct_lim > 0
                && !is_trusted_proxy_target(ip, &trusted_proxies)
                && limit_rule_schedule_active(r, now)
            {
                if let Some(&c) = conns.get(ip) {
                    if !capped.contains(ip) && c >= ct_lim {
                        capped.insert(ip.to_string());
                        cap_changed = true;
                    } else if capped.contains(ip)
                        && c <= ((ct_lim as f64) * 0.85).floor() as u64
                    {
                        capped.remove(ip);
                        cap_changed = true;
                    }
                }
            } else if capped.remove(ip) {
                cap_changed = true;
            }
        }
        // Drop stale capped entries for deleted rules.
        let stale: Vec<String> = capped
            .iter()
            .filter(|ip| !rule_ips.contains(*ip))
            .cloned()
            .collect();
        for s in stale {
            capped.remove(&s);
            cap_changed = true;
        }

        if cap_changed && live_exists {
            self.replace_live_capped_set(&capped);
        }

        // Attach known sibling IPv6 addresses for MAC/IPv4 limit rules so dual-stack
        // clients cannot bypass per-device limits over IPv6.
        let (v6_by_mac, v6_by_v4) = self.collect_device_ipv6_maps();
        if !v6_by_mac.is_empty() || !v6_by_v4.is_empty() {
            for r in &mut rules {
                let Some(obj) = r.as_object_mut() else {
                    continue;
                };
                let raw_ip = obj.get("ip").and_then(Value::as_str).unwrap_or("");
                if raw_ip.contains(':') {
                    continue;
                }
                let mut sibs: Vec<String> = obj
                    .get("ipv6")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                if let Some(mac) = obj.get("mac").and_then(Value::as_str).and_then(normalize_mac) {
                    if let Some(list) = v6_by_mac.get(&mac) {
                        for v6 in list {
                            if !sibs.contains(v6) {
                                sibs.push(v6.clone());
                            }
                        }
                    }
                }
                if let Some(list) = v6_by_v4.get(raw_ip) {
                    for v6 in list {
                        if !sibs.contains(v6) {
                            sibs.push(v6.clone());
                        }
                    }
                }
                if !sibs.is_empty() {
                    obj.insert("ipv6".to_string(), json!(sibs));
                }
            }
        }

        let specs = collect_active_device_limit_specs(&rules, &lan, now);
        let tc_enabled = self.cfg.run_nft_selfcheck && !self.cfg.read_only;
        let ebpf_ifaces: BTreeSet<String> = self
            .ebpf
            .attached_ingress_ifaces()
            .into_iter()
            .collect();
        let net_uci_path = self.cfg.uci_dir.join("network");
        let tc_outcome = if tc_enabled {
            let specs_bg = specs;
            let lan_bg = lan.clone();
            tokio::task::spawn_blocking(move || {
                reconcile_tc_limits(&specs_bg, &lan_bg, true, &ebpf_ifaces, &net_uci_path)
            })
            .await
            .unwrap_or_else(|e| TcApplyOutcome {
                uplink_active: false,
                downlink_active: false,
                mode: "nft_fallback",
                reason: Some(format!("tc worker failed: {e}")),
                lan_devs: lan.devs.clone(),
            })
        } else {
            reconcile_tc_limits(&specs, &lan, false, &ebpf_ifaces, &net_uci_path)
        };
        let skip = TcSkipFlags {
            skip_fwd_up: tc_outcome.uplink_active,
            skip_down: tc_outcome.downlink_active,
        };

        let (maybe_script, active_cnt) =
            build_limit_nft_script(&rules, &lan, now, &capped, &limit_nft, skip);

        let Some(script) = maybe_script else {
            self.has_active_nft_up_limits
                .store(false, std::sync::atomic::Ordering::Release);
            *self
                .nft_up_drop_prev
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = None;
            applied_nft_scripts()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&limit_nft);
            let _ = unload_nft_table(
                NftFamily::Inet,
                "zora_limit",
                Some(&limit_nft),
                self.cfg.run_nft_selfcheck,
                10,
            )
            .await?;
            return Ok(json!({
                "active_rules": 0,
                "capped_count": capped.len(),
                "removed": true,
                "applied": true,
                "path": limit_nft.to_string_lossy(),
                "script": "",
                "shaper": tc_outcome.mode,
                "tc_uplink": tc_outcome.uplink_active,
                "tc_downlink": tc_outcome.downlink_active,
                "tc_reason": tc_outcome.reason,
            }));
        };

        let applied = if self.cfg.run_nft_selfcheck {
            self.apply_nft_script_atomic("zora_limit", &limit_nft, &script)
                .await?
        } else {
            if fs::read_to_string(&limit_nft).ok().as_deref() != Some(script.as_str()) {
                write_text_atomic(&limit_nft, &script, 0o644)?;
            }
            true
        };

        let has_nft_up = !tc_outcome.uplink_active && script.contains("zora-lim:up:");
        self.has_active_nft_up_limits
            .store(has_nft_up, std::sync::atomic::Ordering::Release);
        if !has_nft_up {
            *self
                .nft_up_drop_prev
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = None;
        }

        Ok(json!({
            "active_rules": active_cnt,
            "capped_count": capped.len(),
            "removed": false,
            "applied": applied,
            "path": limit_nft.to_string_lossy(),
            "script": script,
            "shaper": tc_outcome.mode,
            "tc_uplink": tc_outcome.uplink_active,
            "tc_downlink": tc_outcome.downlink_active,
            "tc_reason": tc_outcome.reason,
        }))
    }

    /// Inspect whether any active uplink/downlink bandwidth limit rules apply at `now`
    /// (for 55s `tc` self-heal checks; strictly read-only).
    pub(crate) fn active_bandwidth_limit_dirs_at(&self, now: i64) -> (bool, bool, Vec<String>) {
        let cfg = read_json_object_fresh(&self.state_path("limits.json"));
        let explicit_rules = cfg
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let lan = self.read_lan_info();
        let rules = self.merge_group_soft_limits(&explicit_rules, &lan, now);
        let specs = collect_active_device_limit_specs(&rules, &lan, now);
        let quota_enf = self.active_quota_enforcement(now);
        let has_quota_bw = quota_enf.limits.values().any(|&m| mbps_to_kbps(m) > 0);
        let has_up = has_quota_bw || specs.iter().any(|s| s.up_kbps > 0);
        let has_down = has_quota_bw || specs.iter().any(|s| s.down_kbps > 0);
        (has_up, has_down, lan.devs)
    }

    fn merge_group_soft_limits(
        &self,
        explicit_rules: &[Value],
        lan: &LanInfo,
        now: i64,
    ) -> Vec<Value> {
        let groups_doc = read_json_object_fresh(&self.state_path("groups.json"));
        let Some(groups) = groups_doc.get("groups").and_then(Value::as_array) else {
            return explicit_rules.to_vec();
        };
        let sched_doc = read_json_object_fresh(&self.state_path("schedule.json"));
        let sched_rules = sched_doc
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let pol_map = self.load_curfew_policies_map();
        let any_pol_limit = pol_map.values().any(|p| p.has_limit());
        let any_sched_limit = sched_rules
            .iter()
            .any(|r| crate::schedule::parse_schedule_actions_lenient(r.get("actions")).has_limit());
        let any_candidate = any_pol_limit
            || any_sched_limit
            || groups.iter().any(|g| {
                let sl =
                    crate::rpc_write_firewall::parse_group_soft_limit_lenient(g.get("soft_limit"));
                sl.mode != "off" && sl.has_any_limit()
            });
        if !any_candidate {
            return explicit_rules.to_vec();
        }
        let resolver = self.build_group_ip_resolver();
        let (v6_by_mac, _) = self.collect_device_ipv6_maps();

        let tighter_f64 = |a: f64, b: f64| -> f64 {
            if a > 0.0 && b > 0.0 {
                a.min(b)
            } else if a > 0.0 {
                a
            } else {
                b
            }
        };
        let tighter_u64 = |a: u64, b: u64| -> u64 {
            if a > 0 && b > 0 {
                a.min(b)
            } else if a > 0 {
                a
            } else {
                b
            }
        };

        let mut grp_by_ip: BTreeMap<String, (f64, f64, u64)> = BTreeMap::new();
        for grp in groups {
            let Some((up, down, ct)) = self.group_effective_soft_limit(grp, &sched_rules, now)
            else {
                continue;
            };
            let Some(macs) = grp.get("macs").and_then(Value::as_array) else {
                continue;
            };
            for m_val in macs {
                let Some(raw_mac) = m_val.as_str() else {
                    continue;
                };
                if let Some(ip) = resolver.resolve_lan_ipv4(raw_mac, lan) {
                    grp_by_ip
                        .entry(ip)
                        .and_modify(|cur| {
                            cur.0 = tighter_f64(cur.0, up);
                            cur.1 = tighter_f64(cur.1, down);
                            cur.2 = tighter_u64(cur.2, u64::from(ct));
                        })
                        .or_insert((up, down, u64::from(ct)));
                }
                if let Some(norm_mac) = normalize_mac(raw_mac) {
                    if let Some(v6s) = v6_by_mac.get(&norm_mac) {
                        for v6 in v6s {
                            grp_by_ip
                                .entry(v6.clone())
                                .and_modify(|cur| {
                                    cur.0 = tighter_f64(cur.0, up);
                                    cur.1 = tighter_f64(cur.1, down);
                                    cur.2 = tighter_u64(cur.2, u64::from(ct));
                                })
                                .or_insert((up, down, u64::from(ct)));
                        }
                    }
                }
            }
        }

        if grp_by_ip.is_empty() {
            return explicit_rules.to_vec();
        }

        let mut merged: Vec<Value> = Vec::with_capacity(explicit_rules.len() + grp_by_ip.len());
        let mut consumed_ips: HashSet<String> = HashSet::new();
        for r in explicit_rules {
            let raw_ip = r.get("ip").and_then(Value::as_str).unwrap_or("");
            if let Some(ip) = valid_lan_ip(raw_ip, lan) {
                if limit_rule_schedule_active(r, now) {
                    if let Some(&(g_up, g_dn, g_ct)) = grp_by_ip.get(&ip) {
                        let mut obj = r.as_object().cloned().unwrap_or_default();
                        let e_up = val_as_f64(obj.get("up_mbps"));
                        let e_dn = val_as_f64(obj.get("down_mbps"));
                        let e_ct = val_as_u64(obj.get("ct_limit"));
                        obj.insert("up_mbps".to_string(), json!(tighter_f64(e_up, g_up)));
                        obj.insert("down_mbps".to_string(), json!(tighter_f64(e_dn, g_dn)));
                        obj.insert("ct_limit".to_string(), json!(tighter_u64(e_ct, g_ct)));
                        merged.push(Value::Object(obj));
                        consumed_ips.insert(ip);
                        continue;
                    }
                }
            }
            merged.push(r.clone());
        }

        for (ip, (up, dn, ct)) in grp_by_ip {
            if consumed_ips.contains(&ip) {
                continue;
            }
            merged.push(json!({
                "ip": ip,
                "up_mbps": up,
                "down_mbps": dn,
                "ct_limit": ct,
                "enabled": true,
                "days": [],
                "start": "",
                "stop": "",
            }));
        }
        merged
    }

    // =========================================================================
    // Reconciler 2: standalone `table inet zora_tag` (postrouting -160 + cs0 wash)
    // =========================================================================
    pub(crate) async fn reconcile_zora_tag(&self) -> Result<Value, String> {
        self.reconcile_zora_tag_at(now_unix_secs() as i64).await
    }

    pub(crate) async fn reconcile_zora_tag_at(&self, now: i64) -> Result<Value, String> {
        let qos_nft = self.state_path("appqos.nft");
        let nft_lock = state_file_lock(&qos_nft);
        let _nft_guard = nft_lock.lock().await;
        let (script, game_rules, dscp_cnt, block_cnt) = self.build_zora_tag_ruleset_at(None, now);

        let applied = if self.cfg.run_nft_selfcheck {
            let ok = self
                .apply_nft_script_atomic("zora_tag", &qos_nft, &script)
                .await?;
            self.reconcile_honk_bypass().await;
            ok
        } else {
            if fs::read_to_string(&qos_nft).ok().as_deref() != Some(script.as_str()) {
                write_text_atomic(&qos_nft, &script, 0o644)?;
            }
            true
        };

        Ok(json!({
            "path": qos_nft.to_string_lossy(),
            "applied": applied,
            "game_rules": game_rules,
            "dscp_rules": dscp_cnt,
            "block_rules": block_cnt,
            "script": script,
        }))
    }

    // =========================================================================
    // Reconciler 3: Dnsmasq `domainblock.servers` (0644 + SIGHUP)
    // =========================================================================
    pub(crate) async fn reconcile_dnsmasq_domains(&self) -> Result<Value, String> {
        let domains_path = self.state_path("domains.json");
        let doc = load_domains_doc(&domains_path)?;
        self.reconcile_dnsmasq_domains_with_doc(&doc).await
    }

    pub(crate) async fn reconcile_dnsmasq_domains_with_doc(
        &self,
        doc: &DomainsDoc,
    ) -> Result<Value, String> {
        let domains_path = self.state_path("domains.json");
        let now = now_unix_secs();

        let feat = self.load_features();
        let adblock_enabled = self.feature_enabled(&feat, "adblock");
        let active = adblock_enabled && is_domains_active(doc, now);

        let upstream = self.detect_dnsmasq_upstream();
        let skipped_parents = if active {
            compute_skipped_parents(&doc.names, &doc.allow, &upstream)
        } else {
            HashSet::new()
        };

        let (servers_text, blocked_cnt, skipped_cnt) =
            render_dnsmasq_servers(doc, active, &upstream, &skipped_parents);

        let servers_path = self.state_path("domainblock.servers");
        write_text_atomic(&servers_path, &servers_text, 0o644)?;
        self.invalidate_path(&servers_path);

        // Remove stale legacy domainblock.hosts and /tmp/hosts mirror if present.
        let hosts_path = self.state_path("domainblock.hosts");
        if fs::remove_file(&hosts_path).is_ok() {
            self.invalidate_path(&hosts_path);
        }
        let live_hosts = self.tmp_path("hosts").join("zora-domainblock.hosts");
        if fs::remove_file(&live_hosts).is_ok() {
            self.invalidate_path(&live_hosts);
        }

        // Update sidecar `domains.meta.json` so read-only `adguardstatus` / `domainlist` stay synced.
        let meta = compute_domains_meta(
            &domains_path,
            doc,
            now,
            &upstream,
            active.then_some(skipped_cnt),
        );
        let meta_path = self.state_path("domains.meta.json");
        let _ = write_json_atomic(&meta_path, &meta, 0o644);
        self.invalidate_path(&meta_path);

        let _ = fs::remove_file(self.tmp_path("zora-dnshits-cache.json"));

        let sighup_sent = if self.cfg.run_nft_selfcheck {
            self.sighup_dnsmasq().await
        } else {
            false
        };

        Ok(json!({
            "active": active,
            "blocked_count": blocked_cnt,
            "skipped_parent": skipped_cnt,
            "upstream": upstream,
            "servers_path": servers_path.to_string_lossy(),
            "sighup_sent": sighup_sent,
        }))
    }

    // =========================================================================
    // Internal Helpers on ZoraDispatcher
    // =========================================================================

    fn limit_nft_path(&self) -> PathBuf {
        if self.cfg.run_nft_selfcheck {
            self.cfg
                .rule_file
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("/usr/share/nftables.d/ruleset-post"))
                .join("92-zora-limit.nft")
        } else {
            self.state_path("92-zora-limit.nft")
        }
    }

    fn resolve_wan_dev(&self) -> String {
        if self.cfg.run_nft_selfcheck {
            return sanitize_dev(&detect_wan_dev()).unwrap_or_else(|| "pppoe-wan".to_string());
        }
        let net_uci = self.cfg.uci_dir.join("network");
        if let Some(proto) = read_uci_option(&net_uci, "wan", "proto") {
            if proto.eq_ignore_ascii_case("pppoe") {
                return "pppoe-wan".to_string();
            }
        }
        if let Some(dev) = read_uci_option(&net_uci, "wan", "device")
            .or_else(|| read_uci_option(&net_uci, "wan", "ifname"))
            .and_then(|d| sanitize_dev(&d))
        {
            if dev != "lo" && !dev.starts_with('@') {
                return dev;
            }
        }
        "pppoe-wan".to_string()
    }

    fn is_trusted_proxy(&self, ip: &str) -> bool {
        let proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        is_trusted_proxy_target(ip, &proxies)
    }

    fn trusted_proxy_v4_list(&self) -> Vec<String> {
        let proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        let mut out: Vec<String> = proxies
            .into_iter()
            .filter_map(|cidr| match cidr {
                ParsedCidr::V4 { net, prefix } => {
                    let addr = Ipv4Addr::from(net);
                    if prefix == 32 {
                        Some(addr.to_string())
                    } else {
                        Some(format!("{addr}/{prefix}"))
                    }
                }
                ParsedCidr::V6 { .. } => None,
            })
            .collect();
        out.sort();
        out.dedup();
        out
    }

    fn trusted_proxy_v6_list(&self) -> Vec<String> {
        let proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        let mut out: Vec<String> = proxies
            .into_iter()
            .filter_map(|cidr| match cidr {
                ParsedCidr::V6 { net, prefix } => {
                    let addr = Ipv6Addr::from(net);
                    if prefix == 128 {
                        Some(addr.to_string())
                    } else {
                        Some(format!("{addr}/{prefix}"))
                    }
                }
                ParsedCidr::V4 { .. } => None,
            })
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// Resolve known non-link-local unicast IPv6 addresses per device (by MAC and by sibling IPv4),
    /// strictly skipping whitelisted MACs and trusted proxies.
    fn collect_device_ipv6_maps(&self) -> (HashMap<String, Vec<String>>, HashMap<String, Vec<String>>) {
        let mut by_mac: HashMap<String, Vec<String>> = HashMap::new();
        let mut by_v4: HashMap<String, Vec<String>> = HashMap::new();
        let devs = self.collect_devices_readonly();
        if devs.iter().all(|d| d.ipv6.is_empty()) {
            return (by_mac, by_v4);
        }
        let wl_doc = read_json_object_fresh(&self.state_path("whitelist.json"));
        let whitelist: HashSet<String> = wl_doc
            .get("macs")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().and_then(normalize_mac))
                    .collect()
            })
            .unwrap_or_default();
        let proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));

        for d in devs {
            if d.ipv6.is_empty() {
                continue;
            }
            if !d.mac.is_empty() && whitelist.contains(&d.mac) {
                continue;
            }
            if !d.ip.is_empty() && is_trusted_proxy_target(&d.ip, &proxies) {
                continue;
            }
            let mut v6s: Vec<String> = Vec::new();
            for raw6 in &d.ipv6 {
                let Some(IpAddr::V6(v6)) = valid_lan_ip_any(raw6) else {
                    continue;
                };
                // Skip link-local fe80::/10 so NDP/RA/DHCPv6 control traffic is never limited/blocked.
                let seg0 = v6.segments()[0];
                if (0xfe80..=0xfebf).contains(&seg0) {
                    continue;
                }
                let s6 = v6.to_string();
                if is_trusted_proxy_target(&s6, &proxies) {
                    continue;
                }
                if !v6s.contains(&s6) {
                    v6s.push(s6);
                }
            }
            if v6s.is_empty() {
                continue;
            }
            if !d.mac.is_empty() {
                by_mac.insert(d.mac, v6s.clone());
            }
            if !d.ip.is_empty() {
                by_v4.insert(d.ip, v6s);
            }
        }
        (by_mac, by_v4)
    }

    fn clear_capped_ip(&self, ip: &str) {
        self.clear_live_capped_ip(ip);
    }

    fn detect_dnsmasq_upstream(&self) -> String {
        for raw in read_uci_dnsmasq_servers(&self.cfg.uci_dir.join("dhcp")) {
            if raw
                .chars()
                .any(|c| c.is_control() || matches!(c, '\'' | '"' | '/' | '\\' | ';'))
            {
                continue;
            }
            for tok in raw.split_whitespace() {
                if let Some(valid) = validate_dnsmasq_upstream(tok) {
                    return valid;
                }
            }
        }
        if self.cfg.run_nft_selfcheck {
            for rf in [
                Path::new("/tmp/resolv.conf.d/resolv.conf.auto"),
                Path::new("/tmp/resolv.conf.auto"),
            ] {
                if let Some(content) = read_string_bounded(rf, 64 * 1024) {
                    for line in content.lines() {
                        let trimmed = line.trim();
                        if let Some(valid) = trimmed
                            .strip_prefix("nameserver")
                            .and_then(|rest| rest.split_whitespace().next())
                            .and_then(validate_dnsmasq_upstream)
                        {
                            return valid;
                        }
                    }
                }
            }
        }
        String::new()
    }

    async fn sighup_dnsmasq(&self) -> bool {
        let procs = scan_procs();
        let mut signaled = false;
        if let Some(pid) = proc_find_pid_by_name(&procs, "dnsmasq") {
            if pid > 1 {
                let rc = unsafe { libc::kill(pid as libc::pid_t, libc::SIGHUP) };
                if rc == 0 {
                    signaled = true;
                }
            }
        }
        if !signaled {
            if let Ok((0, _, _)) = run_cmd_bounded("killall", &["-HUP", "dnsmasq"], 5).await {
                signaled = true;
            }
        }
        signaled
    }

    async fn apply_nft_script_atomic(
        &self,
        table_name: &str,
        target_path: &Path,
        script: &str,
    ) -> Result<bool, String> {
        let disk_matches = fs::read_to_string(target_path).ok().as_deref() == Some(script);
        let cache_matches = applied_nft_scripts()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(target_path)
            .is_some_and(|prev| prev == script);
        // Only skip re-applying when on-disk + cached script match AND the kernel
        // table still exists with active rules (so an external flush or firewall reload self-heals).
        if disk_matches
            && cache_matches
            && netlink::query_nft_table_summary(table_name, &[])
                .map(|s| s.table_exists && s.chains.values().any(|&c| c > 0))
                .unwrap_or(false)
        {
            return Ok(true);
        }

        apply_nft_script(script, Some(target_path), true, 10).await?;
        applied_nft_scripts()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(target_path.to_path_buf(), script.to_string());
        Ok(true)
    }

    fn render_honk_bypass_config(&self) -> String {
        let feat = self.load_features();
        let appid_on = self.feature_enabled(&feat, "appid");
        if !appid_on {
            return "routing {\n    # zora: appid disabled\n}\n".to_string();
        }
        let qos_doc = read_json_object_fresh(&self.state_path("app_qos.json"));
        let app_ips = read_json_object_fresh(&self.state_path("app_ips.json"));
        let mut want: BTreeSet<String> = BTreeSet::new();
        if let Some(rules) = qos_doc.get("rules").and_then(Value::as_array) {
            for r in rules {
                let action = r.get("action").and_then(Value::as_str).unwrap_or("dscp");
                let app = r.get("app").and_then(Value::as_str).unwrap_or("");
                if action != "block" && !app.is_empty() {
                    if let Some(list) = app_ips.get(app).and_then(Value::as_array) {
                        for item in list {
                            if let Some(valid) = item.as_str().and_then(validate_honk_bypass_entry) {
                                want.insert(valid);
                            }
                        }
                    }
                }
            }
        }
        if want.is_empty() {
            "routing {\n    # zora: no per-app QoS addresses learned yet\n}\n".to_string()
        } else {
            let joined: Vec<&str> = want.iter().map(String::as_str).collect();
            format!(
                "routing {{\n    # zora: per-app QoS direct bypass\n    dip({}) && !dport(53) -> direct(must)\n}}\n",
                joined.join(", ")
            )
        }
    }

    async fn reconcile_honk_bypass(&self) {
        let body = self.render_honk_bypass_config();
        let inc_path = Path::new(BYPASS_INC_PATH);
        let prev = read_string_bounded(inc_path, 512 * 1024).unwrap_or_default();
        if prev == body {
            return;
        }
        if write_text_atomic(inc_path, &body, 0o644).is_ok() {
            let procs = scan_procs();
            if let Some(pid) = proc_find_pid_by_name(&procs, "honk-core") {
                if pid > 1 {
                    let _ = unsafe { libc::kill(pid as libc::pid_t, libc::SIGHUP) };
                }
            } else {
                let _ = run_cmd_bounded("killall", &["-HUP", "honk-core"], 5).await;
            }
        }
    }

    pub(crate) fn build_zora_tag_ruleset(
        &self,
        game_cfg_override: Option<&Map<String, Value>>,
    ) -> (String, Vec<String>, usize, usize) {
        self.build_zora_tag_ruleset_at(game_cfg_override, now_unix_secs() as i64)
    }

    pub(crate) fn build_zora_tag_ruleset_at(
        &self,
        game_cfg_override: Option<&Map<String, Value>>,
        now: i64,
    ) -> (String, Vec<String>, usize, usize) {
        let feat = self.load_features();
        let app_feat_on = self.feature_enabled(&feat, "appid");
        let game_feat_on =
            game_cfg_override.is_some() || self.feature_enabled(&feat, "game_qos");

        if !app_feat_on && !game_feat_on {
            return (
                "# generated by zora - do not edit\n\ntable inet zora_tag\ndelete table inet zora_tag\n"
                    .to_string(),
                Vec::new(),
                0,
                0,
            );
        }

        let apps_doc = read_json_object_fresh(&self.state_path("apps.json"));
        let app_ids = extract_app_id_map(&apps_doc);

        let mut set_defs: Vec<String> = Vec::new();
        let mut block_lines: Vec<String> = Vec::new();
        let mut dscp_lines: Vec<String> = Vec::new();

        if app_feat_on {
            let qos_doc = read_json_object_fresh(&self.state_path("app_qos.json"));
            let app_ips_doc = read_json_object_fresh(&self.state_path("app_ips.json"));
            let mut rules = qos_doc
                .get("rules")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();

            // Merge exceeded app-duration quota `app_block` entries declaratively (never mutates app_qos.json).
            let quota_enf = self.active_quota_enforcement(now);
            for (ip, app) in quota_enf.app_blocks {
                rules.push(json!({
                    "ip": ip,
                    "app": app,
                    "action": "block",
                }));
            }

            let mut used_apps: BTreeSet<String> = BTreeSet::new();
            let mut active_rules: Vec<&Value> = Vec::new();

            for r in &rules {
                let action = r.get("action").and_then(Value::as_str).unwrap_or("dscp");
                let is_active = if action == "block" {
                    r.get("schedule")
                        .filter(|v| !v.is_null())
                        .and_then(|v| normalize_qos_schedule_strict(v).ok().flatten())
                        .map(|s| is_qos_schedule_active_at(&s, now))
                        .unwrap_or(true)
                } else {
                    true
                };
                if !is_active {
                    continue;
                }
                if let Some(app) = r.get("app").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    used_apps.insert(app.to_string());
                }
                active_rules.push(r);
            }

            // Collect active group targeted app-block rules (skipping trusted proxies & whitelist).
            let mut grp_app_blocks: BTreeSet<(String, String)> = BTreeSet::new();
            let mut grp_app_blocks_v6: BTreeSet<(String, String)> = BTreeSet::new();
            let (dev_v6_by_mac, dev_v6_by_v4) = self.collect_device_ipv6_maps();
            let groups_doc = read_json_object_fresh(&self.state_path("groups.json"));
            if let Some(groups) = groups_doc.get("groups").and_then(Value::as_array) {
                let sched_doc = read_json_object_fresh(&self.state_path("schedule.json"));
                let sched_rules = sched_doc
                    .get("rules")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let pol_map = self.load_curfew_policies_map();
                let any_pol_app = pol_map
                    .values()
                    .any(|p| !p.blocked_apps.is_empty() || !p.blocked_app_groups.is_empty());
                let any_sched_app = sched_rules.iter().any(|r| {
                    let acts = crate::schedule::parse_schedule_actions_lenient(r.get("actions"));
                    !acts.blocked_apps.is_empty() || !acts.blocked_app_groups.is_empty()
                });
                let any_app_grp = any_pol_app
                    || any_sched_app
                    || groups.iter().any(|g| {
                        let mode = crate::rpc_write_firewall::parse_group_app_block_mode_lenient(
                            g.get("app_block_mode"),
                        );
                        mode != "off"
                            && !crate::rpc_write_firewall::parse_group_blocked_apps_lenient(
                                g.get("blocked_apps"),
                            )
                            .is_empty()
                    });
                if any_app_grp {
                    let lan = self.read_lan_info();
                    let resolver = self.build_group_ip_resolver();
                    for grp in groups {
                        let apps = self.group_effective_blocked_apps(grp, &sched_rules, now);
                        if apps.is_empty() {
                            continue;
                        }
                        let Some(macs) = grp.get("macs").and_then(Value::as_array) else {
                            continue;
                        };
                        for m_val in macs {
                            let Some(raw_mac) = m_val.as_str() else {
                                continue;
                            };
                            if let Some(ip) = resolver.resolve_lan_ipv4(raw_mac, &lan) {
                                for app in &apps {
                                    used_apps.insert(app.clone());
                                    grp_app_blocks.insert((ip.clone(), app.clone()));
                                }
                            }
                            if let Some(norm_mac) = normalize_mac(raw_mac) {
                                if let Some(v6s) = dev_v6_by_mac.get(&norm_mac) {
                                    for v6 in v6s {
                                        for app in &apps {
                                            used_apps.insert(app.clone());
                                            grp_app_blocks_v6.insert((v6.clone(), app.clone()));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Also gather static IPv4 & IPv6 CIDR signatures from `apps.json` (`sigs[].ip`) so apps
            // configured with static IP signatures work in `zora_tag` even before `app_ips.json` learns them.
            let mut app_sig_ips: HashMap<String, Vec<String>> = HashMap::new();
            let mut app_sig_ips_v6: HashMap<String, Vec<String>> = HashMap::new();
            if let Some(apps_arr) = apps_doc.get("apps").and_then(Value::as_array) {
                for app_obj in apps_arr {
                    let Some(name) = app_obj
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    else {
                        continue;
                    };
                    if let Some(sigs) = app_obj.get("sigs").and_then(Value::as_array) {
                        let key = name.to_ascii_lowercase();
                        let entry = app_sig_ips.entry(key.clone()).or_default();
                        let entry_v6 = app_sig_ips_v6.entry(key).or_default();
                        for sig in sigs {
                            if let Some(raw_ip) = sig.get("ip").and_then(Value::as_str) {
                                if let Some(norm6) = normalize_ipv6_or_cidr(raw_ip) {
                                    entry_v6.push(norm6);
                                } else if let Some(norm) = normalize_ip_or_cidr(raw_ip) {
                                    if !norm.contains(':') && !norm.ends_with("/0") {
                                        entry.push(norm);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let mut app_set_names: HashMap<String, String> = HashMap::new();
            let mut app_set_names_v6: HashMap<String, String> = HashMap::new();
            let mut used_set_names: HashSet<String> = HashSet::new();
            for app in &used_apps {
                let mut raw_ips: Vec<String> = app_ips_doc
                    .get(app)
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .filter_map(normalize_ip_or_cidr)
                            .filter(|s| !s.contains(':') && !s.ends_with("/0"))
                            .collect()
                    })
                    .unwrap_or_default();
                if let Some(sig_v4s) = app_sig_ips.get(&app.to_ascii_lowercase()) {
                    raw_ips.extend(sig_v4s.iter().cloned());
                }
                let ips = validate_nft_v4_elements(&raw_ips).unwrap_or_default();
                if !ips.is_empty() {
                    let base = set_name_for(app, &app_ids);
                    let mut sname = base.clone();
                    let mut suffix = 2u32;
                    while !used_set_names.insert(sname.clone()) {
                        let tail = format!("_{suffix}");
                        let max_base = MAX_NFT_IDENT_LEN.saturating_sub(tail.len());
                        sname = format!("{}{}", &base[..base.len().min(max_base)], tail);
                        suffix = suffix.saturating_add(1);
                    }
                    set_defs.push(format!(
                        "\tset {sname} {{\n\t\ttype ipv4_addr\n\t\tflags interval\n\t\telements = {{ {} }}\n\t}}",
                        ips.join(", ")
                    ));
                    app_set_names.insert(app.clone(), sname);
                }

                let mut raw_ips_v6: Vec<String> = app_ips_doc
                    .get(app)
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .filter_map(normalize_ipv6_or_cidr)
                            .collect()
                    })
                    .unwrap_or_default();
                if let Some(sig_v6s) = app_sig_ips_v6.get(&app.to_ascii_lowercase()) {
                    raw_ips_v6.extend(sig_v6s.iter().cloned());
                }
                let ips_v6 = validate_nft_v6_elements(&raw_ips_v6).unwrap_or_default();
                if !ips_v6.is_empty() {
                    let base = set_name_for(app, &app_ids);
                    let max_v6_base = MAX_NFT_IDENT_LEN.saturating_sub(3);
                    let base_v6 = format!("{}_v6", &base[..base.len().min(max_v6_base)]);
                    let mut sname_v6 = base_v6.clone();
                    let mut suffix = 2u32;
                    while !used_set_names.insert(sname_v6.clone()) {
                        let tail = format!("_{suffix}_v6");
                        let max_b = MAX_NFT_IDENT_LEN.saturating_sub(tail.len());
                        sname_v6 = format!("{}{}", &base[..base.len().min(max_b)], tail);
                        suffix = suffix.saturating_add(1);
                    }
                    set_defs.push(format!(
                        "\tset {sname_v6} {{\n\t\ttype ipv6_addr\n\t\tflags interval\n\t\telements = {{ {} }}\n\t}}",
                        ips_v6.join(", ")
                    ));
                    app_set_names_v6.insert(app.clone(), sname_v6);
                }
            }

            let trusted_proxies =
                load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
            for r in active_rules {
                let rip_parsed = r
                    .get("ip")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .and_then(normalize_ip_or_cidr_family)
                    .filter(|(s, _)| !s.ends_with("/0"));
                let raw_app = r.get("app").and_then(Value::as_str).unwrap_or("");
                let rapp = sanitize_nft_comment(raw_app);
                let action = r.get("action").and_then(Value::as_str).unwrap_or("dscp");
                let raw_dscp = r
                    .get("dscp")
                    .and_then(Value::as_str)
                    .unwrap_or("cs1")
                    .to_ascii_lowercase();
                let dscp = if is_valid_dscp(&raw_dscp) {
                    raw_dscp
                } else {
                    "cs1".to_string()
                };
                let matched_set = if !raw_app.is_empty() {
                    app_set_names.get(raw_app).or_else(|| app_set_names.get(&rapp))
                } else {
                    None
                };
                let matched_set_v6 = if !raw_app.is_empty() {
                    app_set_names_v6
                        .get(raw_app)
                        .or_else(|| app_set_names_v6.get(&rapp))
                } else {
                    None
                };

                // Helper closure to emit a single IPv6 device/app rule cleanly.
                let emit_v6_rule = |client_v6: Option<&str>,
                                    allow_placeholder: bool,
                                    block_lines: &mut Vec<String>,
                                    dscp_lines: &mut Vec<String>| {
                    let mut conds6: Vec<String> = Vec::new();
                    if let Some(ip6) = client_v6 {
                        conds6.push(format!("ip6 saddr {ip6}"));
                    }
                    if !raw_app.is_empty() {
                        if let Some(sname6) = matched_set_v6 {
                            conds6.push(format!("ip6 daddr @{sname6}"));
                        } else if allow_placeholder {
                            conds6.push("ip6 daddr ::/128".to_string());
                        } else {
                            return;
                        }
                    }
                    if conds6.is_empty() {
                        return;
                    }
                    let label6 = sanitize_nft_comment(&format!(
                        "{}{}",
                        if rapp.is_empty() { "device" } else { &rapp },
                        client_v6.map(|i| format!("@{i}")).unwrap_or_default()
                    ));
                    if action == "block" {
                        if client_v6
                            .is_some_and(|ip6| is_trusted_proxy_target(ip6, &trusted_proxies))
                        {
                            return;
                        }
                        let cmt6 = sanitize_nft_comment(&format!("block:{label6}"));
                        block_lines.push(format!(
                            "\t\t{} counter drop comment \"{cmt6}\"",
                            conds6.join(" ")
                        ));
                        if let (Some(ip6), Some(sname6)) = (client_v6, matched_set_v6) {
                            block_lines.push(format!(
                                "\t\tip6 saddr @{sname6} ip6 daddr {ip6} counter drop comment \"{cmt6}\""
                            ));
                        }
                    } else {
                        let cmt6 = sanitize_nft_comment(&format!("qos:{label6}"));
                        dscp_lines.push(format!(
                            "\t\t{} ip6 dscp set {dscp} counter comment \"{cmt6}\"",
                            conds6.join(" ")
                        ));
                    }
                };

                match rip_parsed {
                    // Explicit IPv6 device/CIDR-scoped rule.
                    Some((ref ip6_s, true)) => {
                        emit_v6_rule(
                            Some(ip6_s.as_str()),
                            true,
                            &mut block_lines,
                            &mut dscp_lines,
                        );
                    }
                    // IPv4-scoped rule or app-wide rule (None).
                    other => {
                        let rip = other.map(|(ip4, _)| ip4);
                        let mut conds: Vec<String> = Vec::new();
                        if let Some(ref ip_s) = rip {
                            conds.push(format!("ip saddr {ip_s}"));
                        }
                        if !raw_app.is_empty() {
                            if let Some(sname) = matched_set {
                                conds.push(format!("ip daddr @{sname}"));
                            } else if rip.is_some() || matched_set_v6.is_none() {
                                conds.push("ip daddr 0.0.0.0/32".to_string());
                            }
                        }
                        if !conds.is_empty() {
                            let label = sanitize_nft_comment(&format!(
                                "{}{}",
                                if rapp.is_empty() { "device" } else { &rapp },
                                rip.as_ref().map(|i| format!("@{i}")).unwrap_or_default()
                            ));
                            if action == "block" {
                                if !rip.as_deref().is_some_and(|ip_s| {
                                    is_trusted_proxy_target(ip_s, &trusted_proxies)
                                }) {
                                    let cmt = sanitize_nft_comment(&format!("block:{label}"));
                                    block_lines.push(format!(
                                        "\t\t{} counter drop comment \"{cmt}\"",
                                        conds.join(" ")
                                    ));
                                    if let Some(ref ip_s) = rip {
                                        if let Some(sname) = matched_set {
                                            block_lines.push(format!(
                                                "\t\tip saddr @{sname} ip daddr {ip_s} counter drop comment \"{cmt}\""
                                            ));
                                        }
                                    }
                                }
                            } else {
                                let cmt = sanitize_nft_comment(&format!("qos:{label}"));
                                dscp_lines.push(format!(
                                    "\t\t{} ip dscp set {dscp} counter comment \"{cmt}\"",
                                    conds.join(" ")
                                ));
                            }
                        }

                        // Matching IPv6 emission for app-wide rules or IPv4 devices with known sibling IPv6s.
                        if let Some(ref ip4) = rip {
                            if let Some(sibs) = dev_v6_by_v4.get(ip4) {
                                for sib_v6 in sibs {
                                    emit_v6_rule(
                                        Some(sib_v6.as_str()),
                                        false,
                                        &mut block_lines,
                                        &mut dscp_lines,
                                    );
                                }
                            }
                        } else if matched_set_v6.is_some() {
                            emit_v6_rule(None, false, &mut block_lines, &mut dscp_lines);
                        }
                    }
                }
            }

            // Emit merged group targeted app-block rules (comment "qos:grp-app@<ip>").
            for (ip_s, raw_app) in grp_app_blocks {
                if is_trusted_proxy_target(&ip_s, &trusted_proxies) {
                    continue;
                }
                let rapp = sanitize_nft_comment(&raw_app);
                let matched_set = app_set_names
                    .get(&raw_app)
                    .or_else(|| app_set_names.get(&rapp));
                let cmt = sanitize_nft_comment(&format!("qos:grp-app@{ip_s}"));
                if let Some(sname) = matched_set {
                    block_lines.push(format!(
                        "\t\tip saddr {ip_s} ip daddr @{sname} counter drop comment \"{cmt}\""
                    ));
                    block_lines.push(format!(
                        "\t\tip saddr @{sname} ip daddr {ip_s} counter drop comment \"{cmt}\""
                    ));
                } else {
                    block_lines.push(format!(
                        "\t\tip saddr {ip_s} ip daddr 0.0.0.0/32 counter drop comment \"{cmt}\""
                    ));
                }
            }
            for (ip6_s, raw_app) in grp_app_blocks_v6 {
                if is_trusted_proxy_target(&ip6_s, &trusted_proxies) {
                    continue;
                }
                let rapp = sanitize_nft_comment(&raw_app);
                let matched_set_v6 = app_set_names_v6
                    .get(&raw_app)
                    .or_else(|| app_set_names_v6.get(&rapp));
                let cmt = sanitize_nft_comment(&format!("qos:grp-app@{ip6_s}"));
                if let Some(sname6) = matched_set_v6 {
                    block_lines.push(format!(
                        "\t\tip6 saddr {ip6_s} ip6 daddr @{sname6} counter drop comment \"{cmt}\""
                    ));
                    block_lines.push(format!(
                        "\t\tip6 saddr @{sname6} ip6 daddr {ip6_s} counter drop comment \"{cmt}\""
                    ));
                } else {
                    block_lines.push(format!(
                        "\t\tip6 saddr {ip6_s} ip6 daddr ::/128 counter drop comment \"{cmt}\""
                    ));
                }
            }
        }

        let owned_game_cfg;
        let game_cfg = match game_cfg_override {
            Some(c) => c,
            None => {
                owned_game_cfg = read_json_object_fresh(&self.state_path("gameqos.json"));
                &owned_game_cfg
            }
        };
        let game_active =
            game_feat_on && game_cfg.get("enabled").and_then(Value::as_bool) == Some(true);

        if !game_active && dscp_lines.is_empty() && block_lines.is_empty() {
            return (
                "# generated by zora - do not edit\n\ntable inet zora_tag\ndelete table inet zora_tag\n"
                    .to_string(),
                Vec::new(),
                0,
                0,
            );
        }

        let mut lines: Vec<String> = vec![
            "# generated by zora - do not edit".to_string(),
            String::new(),
            "table inet zora_tag".to_string(),
            "delete table inet zora_tag".to_string(),
            String::new(),
            "table inet zora_tag {".to_string(),
        ];

        lines.extend(set_defs);

        let block_cnt = block_lines.len();
        if !block_lines.is_empty() {
            let tp_v4 = self.trusted_proxy_v4_list();
            let tp_v6 = self.trusted_proxy_v6_list();
            lines.push(String::new());
            lines.push("\tchain pre {".to_string());
            lines.push("\t\ttype filter hook prerouting priority -160; policy accept;".to_string());
            for tp in tp_v4 {
                lines.push(format!("\t\tip saddr {tp} return"));
                lines.push(format!("\t\tip daddr {tp} return"));
            }
            for tp in tp_v6 {
                lines.push(format!("\t\tip6 saddr {tp} return"));
                lines.push(format!("\t\tip6 daddr {tp} return"));
            }
            lines.extend(block_lines);
            lines.push("\t}".to_string());
        }

        let dscp_cnt = dscp_lines.len();
        let mut game_rules: Vec<String> = Vec::new();
        if game_active || !dscp_lines.is_empty() {
            let wan_dev = self.resolve_wan_dev();
            lines.push(String::new());
            lines.push("\tchain post {".to_string());
            lines.push("\t\ttype filter hook postrouting priority -160; policy accept;".to_string());
            lines.push(format!("\t\toifname != \"{wan_dev}\" return"));
            lines.push("\t\tip dscp set cs0".to_string());
            lines.push("\t\tip6 dscp set cs0".to_string());

            if game_active {
                let (post_game_lines, emitted_game_rules) =
                    render_game_qos_rules(game_cfg, &apps_doc);
                lines.extend(post_game_lines);
                game_rules = emitted_game_rules;
            }

            lines.extend(dscp_lines);
            lines.push("\t}".to_string());
        }

        lines.push("}".to_string());
        (format!("{}\n", lines.join("\n")), game_rules, dscp_cnt, block_cnt)
    }
}

// =============================================================================
// Pure Domain / QoS / Limit / IP Validation & Rendering Helpers
// =============================================================================

fn err_json(msg: &str) -> Value {
    json!({"success": false, "error": msg})
}

fn param_bool_aliases(params: &Value, keys: &[&str], default: bool) -> bool {
    for k in keys {
        if let Some(v) = params.get(*k) {
            if !v.is_null() && !matches!(v, Value::String(s) if s.trim().is_empty()) {
                return param_bool(params, k, default);
            }
        }
    }
    default
}

fn first_non_empty_param(params: &Value, keys: &[&str]) -> String {
    for k in keys {
        let s = param_str(params, k, "");
        if !s.trim().is_empty() {
            return s;
        }
    }
    String::new()
}

fn val_as_u64(v: Option<&Value>) -> u64 {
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

fn val_as_f64(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()).unwrap_or(0.0),
        Some(Value::String(s)) => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .unwrap_or(0.0),
        _ => 0.0,
    }
}

fn json_val_id_string(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn parse_nonneg_finite(v: Option<&Value>, default: f64) -> Result<f64, String> {
    match v {
        None | Some(Value::Null) => Ok(default),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return Ok(default);
            }
            let n: f64 = t
                .parse()
                .map_err(|_| "not a finite non-negative number".to_string())?;
            if n.is_finite() && n >= 0.0 {
                Ok(n)
            } else {
                Err("must be finite and non-negative".to_string())
            }
        }
        Some(Value::Number(num)) => {
            let n = num
                .as_f64()
                .ok_or_else(|| "not a finite number".to_string())?;
            if n.is_finite() && n >= 0.0 {
                Ok(n)
            } else {
                Err("must be finite and non-negative".to_string())
            }
        }
        _ => Err("invalid numeric value".to_string()),
    }
}

fn sanitize_dev(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() || t.len() > 32 {
        return None;
    }
    if t.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
    {
        Some(t.to_string())
    } else {
        None
    }
}

fn sanitize_nft_comment(raw: &str) -> String {
    sanitize_nft_comment_bounded(raw)
}

fn normalize_ipv4(raw: &str) -> Option<String> {
    raw.trim().parse::<Ipv4Addr>().ok().map(|ip| ip.to_string())
}

fn normalize_ip_addr(raw: &str) -> Option<String> {
    let mut trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(inner) = rest.strip_suffix(']') {
            trimmed = inner.trim();
        }
    }
    trimmed.parse::<IpAddr>().ok().map(|ip| ip.to_string())
}

fn normalize_ipv6_or_cidr(raw: &str) -> Option<String> {
    let (norm, is_v6) = normalize_ip_or_cidr_family(raw)?;
    if is_v6 && !norm.ends_with("/0") {
        Some(norm)
    } else {
        None
    }
}

fn valid_lan_ip_any(s: &str) -> Option<IpAddr> {
    let mut trimmed = s.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(inner) = rest.strip_suffix(']') {
            trimmed = inner.trim();
        }
    }
    let addr: IpAddr = trimmed.parse().ok()?;
    match addr {
        IpAddr::V4(v4) => {
            let [a, _, _, _] = v4.octets();
            if a == 0 || a == 127 || a >= 224 {
                return None;
            }
            Some(IpAddr::V4(v4))
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.to_ipv4_mapped().is_some()
            {
                return None;
            }
            Some(IpAddr::V6(v6))
        }
    }
}

fn normalize_ip_any(raw: &str) -> Option<String> {
    valid_lan_ip_any(raw).map(|ip| ip.to_string())
}

/// Strictly validate an `app_ips.json` element for `reconcile_honk_bypass`:
/// must be a canonical IPv4 or IPv4/CIDR (non-`/0`, non-unspecified) with zero
/// control chars/braces/parens, and must not overlap the RFC 2544 fake-IP range (`198.18.0.0/15`).
fn validate_honk_bypass_entry(raw: &str) -> Option<String> {
    if raw
        .chars()
        .any(|c| c.is_control() || matches!(c, '{' | '}' | '(' | ')' | ',' | ';'))
    {
        return None;
    }
    let norm = normalize_ip_or_cidr(raw)?;
    if norm.contains(':') {
        return None;
    }
    let parsed = ParsedCidr::parse(&norm)?;
    if matches!(parsed, ParsedCidr::V4 { prefix: 0, .. } | ParsedCidr::V4 { net: 0, .. }) {
        return None;
    }
    let fake_ip = ParsedCidr::V4 {
        net: u32::from(Ipv4Addr::new(198, 18, 0, 0)),
        prefix: 15,
    };
    if parsed.overlaps(&fake_ip) {
        return None;
    }
    Some(norm)
}

/// Strictly validate a dnsmasq upstream token as `<IpAddr>` or `<IpAddr>#<u16>`.
/// Rejects quotes, spaces, control characters, `/`, port 0, and malformed values.
fn validate_dnsmasq_upstream(raw: &str) -> Option<String> {
    if raw.is_empty()
        || raw
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\'' | '"' | '/' | '\\' | ';'))
    {
        return None;
    }
    if let Some((ip_s, port_s)) = raw.split_once('#') {
        if port_s.is_empty() || !port_s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let ip: IpAddr = ip_s.parse().ok()?;
        let port: u16 = port_s.parse().ok()?;
        if port == 0 {
            return None;
        }
        Some(format!("{ip}#{port}"))
    } else {
        let ip: IpAddr = raw.parse().ok()?;
        Some(ip.to_string())
    }
}

fn valid_lan_ip(raw: &str, lan: &LanInfo) -> Option<String> {
    let addr = valid_lan_ip_any(raw)?;
    let norm = addr.to_string();
    if norm == lan.primary_ip {
        return None;
    }
    Some(norm)
}

fn is_valid_dscp(s: &str) -> bool {
    VALID_DSCP.contains(&s)
}

fn is_valid_app_name(app: &str) -> bool {
    !app.is_empty()
        && app.len() <= 64
        && !app
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | '"' | ';' | '{' | '}' | '$' | '`' | '#'))
}

fn hm_to_min(s: &str) -> Option<u32> {
    let trimmed = s.trim();
    let (hh, mm) = trimmed.split_once(':')?;
    if !(1..=2).contains(&hh.len()) || mm.len() != 2 {
        return None;
    }
    if !hh.bytes().all(|b| b.is_ascii_digit()) || !mm.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let h: u32 = hh.parse().ok()?;
    let m: u32 = mm.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some(h * 60 + m)
}

#[allow(deprecated)]
fn local_iso_wday_hm(ts: i64) -> (u32, u32, u32) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return (1, 0, 0);
    }
    let iso_wday = if out.tm_wday == 0 {
        7
    } else {
        out.tm_wday.clamp(1, 6) as u32
    };
    (
        iso_wday,
        out.tm_hour.clamp(0, 23) as u32,
        out.tm_min.clamp(0, 59) as u32,
    )
}

/// CE-14: maps day `0` -> `7` (Sunday), deduplicates and preserves valid `1..=7`.
fn parse_limit_days(raw: Option<&Value>) -> Vec<u32> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_day = |n: i64| {
        let d = if n == 0 { 7 } else { n };
        if (1..=7).contains(&d) {
            let du = d as u32;
            if seen.insert(du) {
                out.push(du);
            }
        }
    };
    match raw {
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(n) = item
                    .as_i64()
                    .or_else(|| item.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
                {
                    push_day(n);
                }
            }
        }
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| !c.is_ascii_digit()) {
                if let Ok(n) = tok.parse::<i64>() {
                    push_day(n);
                }
            }
        }
        Some(Value::Number(num)) => {
            if let Some(n) = num.as_i64() {
                push_day(n);
            }
        }
        _ => {}
    }
    out
}

fn limit_rule_schedule_active(r: &Value, now: i64) -> bool {
    if r.get("enabled").and_then(Value::as_bool) == Some(false) {
        return false;
    }
    let start_s = r.get("start").and_then(Value::as_str).unwrap_or("");
    let stop_s = r.get("stop").and_then(Value::as_str).unwrap_or("");
    let (Some(start_m), Some(stop_m)) = (hm_to_min(start_s), hm_to_min(stop_s)) else {
        return true;
    };
    if start_m == stop_m {
        return true;
    }
    let (wday_iso, hour, min) = local_iso_wday_hm(now);
    let yday_iso = if wday_iso == 1 { 7 } else { wday_iso - 1 };
    let cur_m = hour * 60 + min;
    let days = parse_limit_days(r.get("days"));
    let day_in = |target: u32| days.is_empty() || days.contains(&target);

    if start_m < stop_m {
        day_in(wday_iso) && cur_m >= start_m && cur_m < stop_m
    } else {
        (cur_m >= start_m && day_in(wday_iso)) || (cur_m < stop_m && day_in(yday_iso))
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct TcSkipFlags {
    skip_fwd_up: bool,
    skip_down: bool,
}

fn collect_active_device_limit_specs(
    rules: &[Value],
    lan: &LanInfo,
    now: i64,
) -> Vec<DeviceLimitSpec> {
    let mut specs = Vec::new();
    let mut seen_primary: HashSet<String> = HashSet::new();
    for r in rules {
        let raw_ip = r.get("ip").and_then(Value::as_str).unwrap_or("");
        let Some(primary_addr) = valid_lan_ip_any(raw_ip) else {
            continue;
        };
        let primary_str = primary_addr.to_string();
        if primary_str == lan.primary_ip {
            continue;
        }
        if !limit_rule_schedule_active(r, now) {
            continue;
        }
        let up_kbps = mbps_to_kbps(val_as_f64(r.get("up_mbps")));
        let down_kbps = mbps_to_kbps(val_as_f64(r.get("down_mbps")));
        if up_kbps == 0 && down_kbps == 0 {
            continue;
        }
        if !seen_primary.insert(primary_str.clone()) {
            continue;
        }
        let mut ipv6_addrs = Vec::new();
        if let Some(v6_arr) = r.get("ipv6").and_then(Value::as_array) {
            for item in v6_arr {
                if let Some(raw6) = item.as_str() {
                    if let Some(IpAddr::V6(v6)) = valid_lan_ip_any(raw6) {
                        let v6_str = v6.to_string();
                        if v6_str != primary_str && !ipv6_addrs.contains(&v6_str) {
                            ipv6_addrs.push(v6_str);
                        }
                    }
                }
            }
        }
        specs.push(DeviceLimitSpec {
            ip: primary_str,
            ipv6_addrs,
            up_kbps,
            down_kbps,
        });
    }
    specs
}

/// Parse `nft list table inet zora_limit` output and sum cumulative dropped bytes per normalized
/// client IP across all `comment "zora-lim:up:<ip>"` rules (`limit_fwd` + `limit_in`).
pub(crate) fn parse_zora_limit_up_drop_bytes(nft_out: &str) -> HashMap<String, u64> {
    const TAG_PREFIX: &str = "comment \"zora-lim:up:";
    const COUNTER_PREFIX: &str = "counter packets ";

    let mut out: HashMap<String, u64> = HashMap::new();
    for line in nft_out.lines() {
        let Some(tag_pos) = line.find(TAG_PREFIX) else {
            continue;
        };
        let after_tag = &line[tag_pos + TAG_PREFIX.len()..];
        let Some(end_quote) = after_tag.find('"') else {
            continue;
        };
        let ip = LanInfo::normalize_ip(&after_tag[..end_quote]);
        if ip.is_empty() {
            continue;
        }
        let prefix = &line[..tag_pos];
        let Some(cnt_pos) = prefix.rfind(COUNTER_PREFIX) else {
            continue;
        };
        let mut toks = prefix[cnt_pos + COUNTER_PREFIX.len()..].split_whitespace();
        let _pkts = toks.next();
        let bytes_kw = toks.next();
        let bytes_val = toks.next();
        if bytes_kw == Some("bytes") {
            if let Some(b) = bytes_val.and_then(|s| s.parse::<u64>().ok()) {
                let entry = out.entry(ip).or_insert(0);
                *entry = entry.saturating_add(b);
            }
        }
    }
    out
}

/// Compute positive per-IP dropped-byte deltas from `prev` to `cur` and update `prev`.
/// - First sample (`prev` is `None`): baseline-only (returns empty map so pre-existing table
///   counters never subtract historical lifetime drops from the current tick).
/// - Monotonic growth (`cur >= prev`): `cur - prev`.
/// - Table reload reset (`cur < prev`) or newly added rule after baseline: `cur`.
pub(crate) fn compute_nft_up_drop_deltas(
    prev: &mut Option<HashMap<String, u64>>,
    cur: &HashMap<String, u64>,
) -> HashMap<String, u64> {
    let Some(prev_map) = prev.as_mut() else {
        *prev = Some(cur.clone());
        return HashMap::new();
    };
    let mut deltas = HashMap::new();
    for (ip, &cur_bytes) in cur {
        let delta = match prev_map.get(ip).copied() {
            Some(p) if cur_bytes >= p => cur_bytes - p,
            Some(_) | None => cur_bytes,
        };
        if delta > 0 {
            deltas.insert(ip.clone(), delta);
        }
    }
    prev_map.clear();
    prev_map.extend(cur.iter().map(|(k, &v)| (k.clone(), v)));
    deltas
}

fn build_limit_nft_script(
    rules: &[Value],
    lan: &LanInfo,
    now: i64,
    capped: &BTreeSet<String>,
    limit_nft_path: &Path,
    skip: TcSkipFlags,
) -> (Option<String>, usize) {
    let mut devs: Vec<String> = lan
        .devs
        .iter()
        .filter_map(|d| sanitize_dev(d))
        .collect();
    if devs.is_empty() {
        devs.push(sanitize_dev(&lan.primary_dev).unwrap_or_else(|| "br-lan".to_string()));
    }
    devs.sort();
    devs.dedup();

    let mut rips: Vec<String> = Vec::new();
    if let Some(rip) = normalize_ipv4(&lan.primary_ip) {
        rips.push(rip);
    }
    if rips.is_empty() {
        rips.push("192.168.1.1".to_string());
    }

    let dev_expr = if devs.len() == 1 {
        format!("\"{}\"", devs[0])
    } else {
        let q: Vec<String> = devs.iter().map(|d| format!("\"{d}\"")).collect();
        format!("{{ {} }}", q.join(", "))
    };
    let rip_expr = if rips.len() == 1 {
        rips[0].clone()
    } else {
        format!("{{ {} }}", rips.join(", "))
    };

    let mut fwd_lines: Vec<String> = Vec::new();
    let mut in_lines: Vec<String> = Vec::new();
    let mut out_lines: Vec<String> = Vec::new();
    let mut has_v6_fwd = false;
    let mut has_v6_in = false;
    let mut has_v6_out = false;
    let mut seen_target_ips: HashSet<String> = HashSet::new();
    let mut active_cnt = 0usize;

    for r in rules {
        let raw_ip = r.get("ip").and_then(Value::as_str).unwrap_or("");
        let Some(primary_addr) = valid_lan_ip_any(raw_ip) else {
            continue;
        };
        let primary_str = primary_addr.to_string();
        if primary_str == lan.primary_ip {
            continue;
        }
        if !limit_rule_schedule_active(r, now) {
            continue;
        }
        let up = val_as_f64(r.get("up_mbps"));
        let dn = val_as_f64(r.get("down_mbps"));
        let ct_lim = val_as_u64(r.get("ct_limit"));

        let mut targets: Vec<IpAddr> = vec![primary_addr];
        if let Some(v6_arr) = r.get("ipv6").and_then(Value::as_array) {
            for item in v6_arr {
                if let Some(raw6) = item.as_str() {
                    if let Some(IpAddr::V6(v6)) = valid_lan_ip_any(raw6) {
                        targets.push(IpAddr::V6(v6));
                    }
                }
            }
        }

        let primary_capped = capped.contains(&primary_str);
        for target in targets {
            let ip = target.to_string();
            if !seen_target_ips.insert(ip.clone()) {
                continue;
            }
            let is_capped = primary_capped || capped.contains(&ip);
            match target {
                IpAddr::V4(_) => {
                    if ct_lim > 0 && is_capped {
                        fwd_lines.push(format!(
                            "\t\tip saddr {ip} ct state new counter drop comment \"zora-ctcap:{ip}\""
                        ));
                        in_lines.push(format!(
                            "\t\tiifname {dev_expr} ip saddr {ip} ip daddr != {rip_expr} ct state new counter drop comment \"zora-ctcap:{ip}\""
                        ));
                        active_cnt += 1;
                    }
                    if let Some((bps, burst)) = clamp_nft_rate_bytes(up) {
                        if !skip.skip_fwd_up {
                            fwd_lines.push(format!(
                                "\t\tip saddr {ip} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:up:{ip}\""
                            ));
                        }
                        in_lines.push(format!(
                            "\t\tiifname {dev_expr} ip saddr {ip} ip daddr != {rip_expr} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:up:{ip}\""
                        ));
                        active_cnt += 1;
                    }
                    if !skip.skip_down {
                        if let Some((bps, burst)) = clamp_nft_rate_bytes(dn) {
                            fwd_lines.push(format!(
                                "\t\tip daddr {ip} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:dn:{ip}\""
                            ));
                            out_lines.push(format!(
                                "\t\toifname {dev_expr} ip daddr {ip} ip saddr != {rip_expr} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:dn:{ip}\""
                            ));
                            active_cnt += 1;
                        }
                    }
                }
                IpAddr::V6(_) => {
                    if ct_lim > 0 && is_capped {
                        fwd_lines.push(format!(
                            "\t\tip6 saddr {ip} ct state new counter drop comment \"zora-ctcap:{ip}\""
                        ));
                        in_lines.push(format!(
                            "\t\tiifname {dev_expr} ip6 saddr {ip} ct state new counter drop comment \"zora-ctcap:{ip}\""
                        ));
                        has_v6_fwd = true;
                        has_v6_in = true;
                        active_cnt += 1;
                    }
                    if let Some((bps, burst)) = clamp_nft_rate_bytes(up) {
                        if !skip.skip_fwd_up {
                            fwd_lines.push(format!(
                                "\t\tip6 saddr {ip} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:up:{ip}\""
                            ));
                            has_v6_fwd = true;
                        }
                        in_lines.push(format!(
                            "\t\tiifname {dev_expr} ip6 saddr {ip} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:up:{ip}\""
                        ));
                        has_v6_in = true;
                        active_cnt += 1;
                    }
                    if !skip.skip_down {
                        if let Some((bps, burst)) = clamp_nft_rate_bytes(dn) {
                            fwd_lines.push(format!(
                                "\t\tip6 daddr {ip} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:dn:{ip}\""
                            ));
                            out_lines.push(format!(
                                "\t\toifname {dev_expr} ip6 daddr {ip} limit rate over {bps} bytes/second burst {burst} bytes counter drop comment \"zora-lim:dn:{ip}\""
                            ));
                            has_v6_fwd = true;
                            has_v6_out = true;
                            active_cnt += 1;
                        }
                    }
                }
            }
        }
    }

    if active_cnt == 0 {
        return (None, 0);
    }

    let mut lines: Vec<String> = vec![
        "# Generated by zorad (zora-core) - do not edit by hand".to_string(),
        format!(
            "# Revert: rm {} && nft delete table inet zora_limit",
            sanitize_nft_line_comment(&limit_nft_path.display().to_string())
        ),
        String::new(),
        "table inet zora_limit".to_string(),
        "delete table inet zora_limit".to_string(),
        String::new(),
        "table inet zora_limit {".to_string(),
        "\tchain limit_fwd {".to_string(),
        "\t\ttype filter hook forward priority -2; policy accept;".to_string(),
    ];
    if !fwd_lines.is_empty() {
        lines.push(
            "\t\tip saddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12 } ip daddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return"
                .to_string(),
        );
        if has_v6_fwd {
            lines.push("\t\tip6 daddr { ::1, fe80::/10, ff00::/8 } return".to_string());
        }
        lines.extend(fwd_lines);
    }
    lines.push("\t}".to_string());
    lines.push("\tchain limit_in {".to_string());
    lines.push("\t\ttype filter hook input priority -2; policy accept;".to_string());
    if !in_lines.is_empty() {
        lines.push(
            "\t\tip daddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return"
                .to_string(),
        );
        if has_v6_in {
            lines.push("\t\tip6 daddr { ::1, fe80::/10, ff00::/8 } return".to_string());
        }
        lines.extend(in_lines);
    }
    lines.push("\t}".to_string());
    lines.push("\tchain limit_out {".to_string());
    lines.push("\t\ttype filter hook output priority -2; policy accept;".to_string());
    if !out_lines.is_empty() {
        lines.push(
            "\t\tip saddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return"
                .to_string(),
        );
        if has_v6_out {
            lines.push("\t\tip6 saddr { ::1, fe80::/10, ff00::/8 } return".to_string());
        }
        lines.extend(out_lines);
    }
    lines.push("\t}".to_string());
    lines.push("}".to_string());

    (Some(format!("{}\n", lines.join("\n"))), active_cnt)
}

// =============================================================================
// QoS Schedule Helpers (1:1 parity with v3 `devapps.lua`)
// =============================================================================

#[derive(Debug, Clone)]
struct QosSchedule {
    start: String,
    stop: String,
    days: Vec<u32>,
}

fn parse_hm_strict(raw: &str) -> Option<(u32, String)> {
    let t = raw.trim();
    let (hh, mm) = t.split_once(':')?;
    if hh.len() != 2 || mm.len() != 2 {
        return None;
    }
    if !hh.bytes().all(|b| b.is_ascii_digit()) || !mm.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let h: u32 = hh.parse().ok()?;
    let m: u32 = mm.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some((h * 60 + m, format!("{h:02}:{m:02}")))
}

fn normalize_qos_days_strict(raw: &Value) -> Result<Vec<u32>, String> {
    let mut seen = HashSet::new();
    let mut days = Vec::new();
    match raw {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Err("invalid schedule days".to_string());
            }
            for tok in trimmed.split(',') {
                let ts = tok.trim();
                if ts.is_empty() || !ts.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("invalid schedule days".to_string());
                }
                let d: u32 = ts
                    .parse()
                    .map_err(|_| "invalid schedule days".to_string())?;
                if !(1..=7).contains(&d) {
                    return Err("invalid schedule days (expected 1..7)".to_string());
                }
                if seen.insert(d) {
                    days.push(d);
                }
            }
        }
        Value::Array(arr) => {
            if arr.is_empty() {
                return Err("invalid schedule days".to_string());
            }
            for item in arr {
                let d = val_as_u64(Some(item)) as u32;
                if !(1..=7).contains(&d) {
                    return Err("invalid schedule days (expected 1..7)".to_string());
                }
                if seen.insert(d) {
                    days.push(d);
                }
            }
        }
        _ => return Err("invalid schedule days".to_string()),
    }
    if days.is_empty() {
        return Err("invalid schedule days".to_string());
    }
    days.sort_unstable();
    Ok(days)
}

fn normalize_qos_schedule_strict(raw: &Value) -> Result<Option<QosSchedule>, String> {
    let (start_raw, stop_raw, days_raw): (&str, &str, Option<Value>) = match raw {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("always") {
                return Ok(None);
            }
            let (win, d_opt) = match trimmed.split_once('@') {
                Some((w, d)) => (w.trim(), Some(Value::String(d.to_string()))),
                None => (trimmed, None),
            };
            let Some((st, en)) = win.split_once('-') else {
                return Err("invalid schedule format (expected HH:MM-HH:MM[@1,2,...])".to_string());
            };
            if en.contains('-') {
                return Err("invalid schedule format".to_string());
            }
            (st.trim(), en.trim(), d_opt)
        }
        Value::Object(map) => {
            let st = map
                .get("start")
                .and_then(Value::as_str)
                .ok_or_else(|| "schedule missing start".to_string())?;
            let en = map
                .get("stop")
                .or_else(|| map.get("end"))
                .and_then(Value::as_str)
                .ok_or_else(|| "schedule missing stop".to_string())?;
            let d_opt = map.get("days").filter(|v| !v.is_null()).cloned();
            (st, en, d_opt)
        }
        _ => return Err("invalid schedule type".to_string()),
    };

    let (start_min, start_fmt) =
        parse_hm_strict(start_raw).ok_or_else(|| "invalid schedule start (HH:MM)".to_string())?;
    let (stop_min, stop_fmt) =
        parse_hm_strict(stop_raw).ok_or_else(|| "invalid schedule stop (HH:MM)".to_string())?;
    if start_min == stop_min {
        return Err("schedule start and stop cannot be identical".to_string());
    }

    let days = match days_raw {
        Some(ref dv) => normalize_qos_days_strict(dv)?,
        None => vec![1, 2, 3, 4, 5, 6, 7],
    };

    Ok(Some(QosSchedule {
        start: start_fmt,
        stop: stop_fmt,
        days,
    }))
}

fn format_qos_schedule(sched: &QosSchedule) -> String {
    let dstr = sched
        .days
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!("{}-{}@{dstr}", sched.start, sched.stop)
}

fn qos_schedule_to_json(sched: &QosSchedule) -> Value {
    json!({
        "start": sched.start,
        "stop": sched.stop,
        "days": sched.days,
    })
}

fn is_qos_schedule_active_at(sched: &QosSchedule, now: i64) -> bool {
    let (Some((start_min, _)), Some((stop_min, _))) =
        (parse_hm_strict(&sched.start), parse_hm_strict(&sched.stop))
    else {
        return true;
    };
    if start_min == stop_min {
        return true;
    }
    let (iso_wday, hour, min) = local_iso_wday_hm(now);
    let prev_wday = if iso_wday == 1 { 7 } else { iso_wday - 1 };
    let cur_min = hour * 60 + min;

    if start_min < stop_min {
        sched.days.contains(&iso_wday) && (start_min..stop_min).contains(&cur_min)
    } else {
        (sched.days.contains(&iso_wday) && cur_min >= start_min)
            || (sched.days.contains(&prev_wday) && cur_min < stop_min)
    }
}

// =============================================================================
// Game QoS Expression Parser & Renderer (1:1 parity with v3 `zora.core`)
// =============================================================================

#[derive(Debug, Clone)]
struct GameBranch {
    proto: String,
    len_op: Option<String>,
    len_val: Option<u32>,
    pos: Vec<String>,
    neg: Vec<String>,
}

#[derive(Debug, Default)]
struct ParsedGameExpr {
    branches: Vec<GameBranch>,
}

fn normalize_game_mode(m: &str) -> Option<&'static str> {
    match m.trim() {
        "both" | "or" => Some("or"),
        "and" => Some("and"),
        "small" => Some("small"),
        "ports" => Some("ports"),
        _ => None,
    }
}

fn merge_ports(arr: &[String]) -> Vec<String> {
    let mut ranges: Vec<(u16, u16)> = Vec::new();
    for p in arr {
        let s = p.trim();
        if let Some((lo_s, hi_s)) = s.split_once('-') {
            if let (Ok(lo), Ok(hi)) = (lo_s.parse::<u16>(), hi_s.parse::<u16>()) {
                if lo >= 1 && lo <= hi {
                    ranges.push((lo, hi));
                }
            }
        } else if let Ok(n) = s.parse::<u16>() {
            if n >= 1 {
                ranges.push((n, n));
            }
        }
    }
    ranges.sort_unstable();
    let mut out: Vec<String> = Vec::new();
    let mut cur: Option<(u16, u16)> = None;
    for (lo, hi) in ranges {
        match cur {
            None => cur = Some((lo, hi)),
            Some((clo, chi)) if u32::from(lo) <= u32::from(chi) + 1 => {
                cur = Some((clo, chi.max(hi)));
            }
            Some((clo, chi)) => {
                out.push(if clo == chi {
                    clo.to_string()
                } else {
                    format!("{clo}-{chi}")
                });
                cur = Some((lo, hi));
            }
        }
    }
    if let Some((clo, chi)) = cur {
        out.push(if clo == chi {
            clo.to_string()
        } else {
            format!("{clo}-{chi}")
        });
    }
    out
}

fn replace_word_ci(input: &str, word: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    let tokens: Vec<&str> = input.split_whitespace().collect();
    for (i, tok) in tokens.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        if tok.eq_ignore_ascii_case(word) {
            out.push_str(replacement);
        } else {
            out.push_str(tok);
        }
    }
    out
}

fn parse_game_expr_value(raw: &Value) -> Result<ParsedGameExpr, String> {
    let s = match raw {
        Value::Null => return Ok(ParsedGameExpr::default()),
        Value::String(st) => st.clone(),
        Value::Array(arr) => {
            let mut parts = Vec::new();
            for item in arr {
                let p = match item {
                    Value::String(st) => st.trim().to_string(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                };
                if !p.is_empty() {
                    parts.push(p);
                }
            }
            parts.join(", ")
        }
        _ => return Err("invalid expression type".to_string()),
    };
    parse_game_expr_str(&s)
}

fn parse_game_expr_str(raw: &str) -> Result<ParsedGameExpr, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(ParsedGameExpr::default());
    }
    let norm_or = replace_word_ci(trimmed, "or", "|");
    let mut branches = Vec::new();

    for raw_br in norm_or.split('|') {
        let br_str = raw_br.trim();
        if br_str.is_empty() {
            return Err("empty OR branch".to_string());
        }
        let norm_and = replace_word_ci(br_str, "and", "&");
        let mut has_udp = false;
        let mut has_tcp = false;
        let mut len_op: Option<String> = None;
        let mut len_val: Option<u32> = None;
        let mut pos_set: BTreeSet<String> = BTreeSet::new();
        let mut neg_set: BTreeSet<String> = BTreeSet::new();

        for raw_cl in norm_and.split('&') {
            let cl = raw_cl.trim();
            if cl.is_empty() {
                return Err("empty AND clause".to_string());
            }
            let mut tok_n = 0usize;
            for tok in cl.split(|c: char| c == ',' || c.is_whitespace()).filter(|s| !s.is_empty()) {
                tok_n += 1;
                let low = tok.to_ascii_lowercase();
                if let Some(after_len) = low.strip_prefix("len") {
                    let (op, num_s) = if let Some(n) = after_len.strip_prefix("<=") {
                        ("<=", n)
                    } else if let Some(n) = after_len.strip_prefix('<') {
                        ("<", n)
                    } else {
                        return Err(format!("invalid length: {tok}"));
                    };
                    let n: u32 = num_s
                        .parse()
                        .map_err(|_| format!("invalid length: {tok}"))?;
                    if !(64..=1500).contains(&n) {
                        return Err(format!("invalid length: {tok}"));
                    }
                    let eff_new = if op == "<" { n - 1 } else { n };
                    let eff_cur = len_val.map(|v| {
                        if len_op.as_deref() == Some("<") {
                            v - 1
                        } else {
                            v
                        }
                    });
                    if eff_cur.is_none_or(|c| eff_new < c) {
                        len_op = Some(op.to_string());
                        len_val = Some(n);
                    }
                } else {
                    let mut rest = tok;
                    if let Some((pfx, body)) = tok.split_once(':') {
                        if pfx.eq_ignore_ascii_case("udp") {
                            has_udp = true;
                            rest = body;
                        } else if pfx.eq_ignore_ascii_case("tcp") {
                            has_tcp = true;
                            rest = body;
                        }
                    }
                    if has_udp && has_tcp {
                        return Err(
                            "cannot mix tcp and udp in the same AND branch (use | or OR)"
                                .to_string(),
                        );
                    }
                    if rest.starts_with('=') {
                        return Err(format!("invalid port: {tok}"));
                    }
                    let (negated, port_s) = if let Some(r) = rest.strip_prefix("!=") {
                        (true, r)
                    } else if let Some(r) = rest.strip_prefix('!') {
                        (true, r)
                    } else {
                        (false, rest)
                    };
                    let norm_p = if let Some((lo_s, hi_s)) = port_s.split_once('-') {
                        let lo: u16 = lo_s
                            .parse()
                            .map_err(|_| format!("invalid port range: {tok}"))?;
                        let hi: u16 = hi_s
                            .parse()
                            .map_err(|_| format!("invalid port range: {tok}"))?;
                        if lo < 1 || lo > hi {
                            return Err(format!("invalid port range: {tok}"));
                        }
                        if lo == hi {
                            lo.to_string()
                        } else {
                            format!("{lo}-{hi}")
                        }
                    } else {
                        let n: u16 = port_s
                            .parse()
                            .map_err(|_| format!("invalid port: {tok}"))?;
                        if n < 1 {
                            return Err(format!("invalid port: {tok}"));
                        }
                        n.to_string()
                    };
                    if negated {
                        neg_set.insert(norm_p);
                    } else {
                        pos_set.insert(norm_p);
                    }
                }
            }
            if tok_n == 0 {
                return Err("empty AND clause".to_string());
            }
        }

        let pos = merge_ports(&pos_set.into_iter().collect::<Vec<_>>());
        let neg = merge_ports(&neg_set.into_iter().collect::<Vec<_>>());
        if len_val.is_none() && pos.is_empty() && neg.is_empty() {
            return Err("empty expression branch".to_string());
        }
        branches.push(GameBranch {
            proto: if has_tcp { "tcp" } else { "udp" }.to_string(),
            len_op,
            len_val,
            pos,
            neg,
        });
    }

    Ok(ParsedGameExpr { branches })
}

fn format_game_expr(parsed: &ParsedGameExpr) -> String {
    let mut bparts = Vec::new();
    for br in &parsed.branches {
        let mut clauses = Vec::new();
        let pfx = if br.proto == "tcp" { "tcp:" } else { "" };
        if let Some(lv) = br.len_val {
            clauses.push(format!("len{}{lv}", br.len_op.as_deref().unwrap_or("<")));
        }
        let mut plist = Vec::new();
        for p in &br.pos {
            plist.push(format!("{pfx}{p}"));
        }
        for p in &br.neg {
            plist.push(format!("{pfx}!{p}"));
        }
        if !plist.is_empty() {
            clauses.push(plist.join(", "));
        }
        if !clauses.is_empty() {
            bparts.push(clauses.join(" & "));
        }
    }
    bparts.join(" | ")
}

fn normalize_game_dscp(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ef" => Some("ef"),
        "cs4" => Some("cs4"),
        "af41" => Some("af41"),
        "cs0" => Some("cs0"),
        "cs1" => Some("cs1"),
        _ => None,
    }
}

fn sanitize_game_note(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(64)
        .collect()
}

fn render_game_branch(ip: &str, dscp: &str, br: &GameBranch, tag: &str) -> String {
    let l4 = if br.proto.is_empty() {
        "udp"
    } else {
        br.proto.as_str()
    };
    let set_expr = |parts: &[String], op: &str| -> Option<String> {
        let merged = merge_ports(parts);
        if merged.is_empty() {
            return None;
        }
        let body = if merged.len() == 1 {
            merged[0].clone()
        } else {
            format!("{{ {} }}", merged.join(", "))
        };
        Some(format!("{l4} dport {op}{body}"))
    };

    let fam = if ip.contains(':') { "ip6" } else { "ip" };
    let mut parts = vec![format!("{fam} saddr {ip}"), format!("meta l4proto {l4}")];
    if let Some(lv) = br.len_val.filter(|&v| v > 0) {
        parts.push(format!(
            "meta length {} {lv}",
            br.len_op.as_deref().unwrap_or("<")
        ));
    }
    if let Some(pe) = set_expr(&br.pos, "") {
        parts.push(pe);
    }
    if let Some(ne) = set_expr(&br.neg, "!= ") {
        parts.push(ne);
    }
    parts.push(format!("{fam} dscp set {dscp}"));
    parts.push(format!("counter comment \"{}\"", sanitize_nft_comment(tag)));
    parts.join(" ")
}

fn parse_game_devices(raw: &Value, default_mode: &str) -> Result<Vec<Value>, String> {
    let normalized_val: Value = match raw {
        Value::String(s) if s.trim_start().starts_with('[') => {
            serde_json::from_str(s).unwrap_or_else(|_| raw.clone())
        }
        _ => raw.clone(),
    };

    let mut clean_devs = Vec::new();
    let mut seen_ip_dscp: HashSet<(String, String)> = HashSet::new();

    match normalized_val {
        Value::Array(arr) => {
            for item in arr {
                match item {
                    Value::Object(obj) => {
                        let raw_ip = obj.get("ip").and_then(Value::as_str).unwrap_or("");
                        if raw_ip.trim().is_empty() {
                            continue;
                        }
                        let Some(nip) = normalize_ip_any(raw_ip) else {
                            return Err(format!("invalid device IP: {raw_ip}"));
                        };
                        let dscp = match obj.get("dscp") {
                            None | Some(Value::Null) => GAME_DSCP,
                            Some(Value::String(s)) if s.trim().is_empty() => GAME_DSCP,
                            Some(Value::String(s)) => normalize_game_dscp(s)
                                .ok_or_else(|| format!("invalid dscp: {s}"))?,
                            Some(other) => return Err(format!("invalid dscp: {other}")),
                        };
                        if !seen_ip_dscp.insert((nip.clone(), dscp.to_string())) {
                            return Err(format!("duplicate device rule: {nip} ({dscp})"));
                        }
                        let mode = match obj.get("mode").and_then(Value::as_str) {
                            Some(m) if !m.trim().is_empty() => normalize_game_mode(m)
                                .ok_or_else(|| format!("invalid mode: {m}"))?,
                            _ => default_mode,
                        };
                        let mut entry = Map::new();
                        entry.insert("ip".to_string(), Value::String(nip));
                        if let Some(name) = obj.get("name").and_then(Value::as_str) {
                            entry.insert("name".to_string(), Value::String(name.to_string()));
                        }
                        entry.insert("dscp".to_string(), Value::String(dscp.to_string()));
                        if let Some(note_raw) = obj.get("note").and_then(Value::as_str) {
                            let note = sanitize_game_note(note_raw);
                            if !note.is_empty() {
                                entry.insert("note".to_string(), Value::String(note));
                            }
                        }
                        entry.insert("mode".to_string(), Value::String(mode.to_string()));
                        if let Some(ml_v) = obj.get("max_len").filter(|v| !v.is_null()) {
                            let is_empty_str =
                                matches!(ml_v, Value::String(s) if s.trim().is_empty());
                            if !is_empty_str {
                                let ml = parse_nonneg_finite(Some(ml_v), -1.0)
                                    .map_err(|_| format!("invalid max_len: {ml_v}"))?;
                                if ml > 1500.0 {
                                    return Err(format!("invalid max_len: {ml_v}"));
                                }
                                entry.insert("max_len".to_string(), json!(ml.floor() as u64));
                            }
                        }
                        if let Some(ep_v) = obj.get("extra_ports").filter(|v| !v.is_null()) {
                            let parsed = parse_game_expr_value(ep_v)?;
                            entry.insert(
                                "extra_ports".to_string(),
                                Value::String(format_game_expr(&parsed)),
                            );
                        } else {
                            entry.insert("extra_ports".to_string(), Value::String(String::new()));
                        }
                        clean_devs.push(Value::Object(entry));
                    }
                    Value::String(s) => {
                        if s.trim().is_empty() {
                            continue;
                        }
                        let Some(nip) = normalize_ip_any(&s) else {
                            return Err(format!("invalid device IP: {s}"));
                        };
                        if !seen_ip_dscp.insert((nip.clone(), GAME_DSCP.to_string())) {
                            return Err(format!("duplicate device rule: {nip} ({GAME_DSCP})"));
                        }
                        clean_devs.push(json!({
                            "ip": nip,
                            "dscp": GAME_DSCP,
                            "mode": default_mode,
                            "extra_ports": "",
                        }));
                    }
                    other => {
                        return Err(format!("invalid device IP: {other}"));
                    }
                }
            }
        }
        Value::String(s) => {
            for ip in s
                .split(|c: char| c == ',' || c.is_whitespace())
                .filter(|p| !p.is_empty())
            {
                let Some(nip) = normalize_ip_any(ip) else {
                    return Err(format!("invalid device IP: {ip}"));
                };
                if seen_ip_dscp.insert((nip.clone(), GAME_DSCP.to_string())) {
                    clean_devs.push(json!({
                        "ip": nip,
                        "dscp": GAME_DSCP,
                        "mode": default_mode,
                        "extra_ports": "",
                    }));
                }
            }
        }
        _ => return Err("invalid devices parameter".to_string()),
    }

    Ok(clean_devs)
}

fn render_game_qos_rules(
    cfg: &Map<String, Value>,
    apps_doc: &Map<String, Value>,
) -> (Vec<String>, Vec<String>) {
    let mut lines: Vec<String> = Vec::new();
    let mut game_rules: Vec<String> = Vec::new();

    let mut udp_set: BTreeSet<String> = BTreeSet::new();
    let mut tcp_set: BTreeSet<String> = BTreeSet::new();

    if let Some(apps) = apps_doc.get("apps").and_then(Value::as_array) {
        for app in apps {
            if app.get("class").and_then(Value::as_str) != Some("game") {
                continue;
            }
            if let Some(sigs) = app.get("sigs").and_then(Value::as_array) {
                for sig in sigs {
                    let dp = sig.get("dport").and_then(Value::as_str).unwrap_or("").trim();
                    if dp.is_empty() || dp == "80" || dp == "443" {
                        continue;
                    }
                    let target = if sig.get("proto").and_then(Value::as_str) == Some("udp") {
                        &mut udp_set
                    } else {
                        &mut tcp_set
                    };
                    if let Some((lo_s, hi_s)) = dp.split_once('-') {
                        if let (Ok(lo), Ok(hi)) = (lo_s.parse::<u16>(), hi_s.parse::<u16>()) {
                            if lo >= 1 && lo <= hi {
                                target.insert(if lo == hi {
                                    lo.to_string()
                                } else {
                                    format!("{lo}-{hi}")
                                });
                            }
                        }
                    } else if let Ok(n) = dp.parse::<u16>() {
                        if n >= 1 {
                            target.insert(n.to_string());
                        }
                    }
                }
            }
        }
    }

    let mut global_extra_branches: Vec<GameBranch> = Vec::new();
    if let Some(ep) = cfg.get("extra_ports") {
        if let Ok(gparsed) = parse_game_expr_value(ep) {
            for br in gparsed.branches {
                if br.len_val.is_some_and(|v| v > 0) || !br.neg.is_empty() {
                    global_extra_branches.push(br);
                } else {
                    let tgt = if br.proto == "tcp" {
                        &mut tcp_set
                    } else {
                        &mut udp_set
                    };
                    for p in br.pos {
                        tgt.insert(p);
                    }
                }
            }
        }
    }

    let app_udp_pos = merge_ports(&udp_set.into_iter().collect::<Vec<_>>());
    let app_tcp_pos = merge_ports(&tcp_set.into_iter().collect::<Vec<_>>());

    // Category baseline DSCP tagging (matching TAG_DSCP = { realtime = "ef", bulk = "cs1" }).
    lines.push(
        "\t\tmeta l4proto tcp tcp dport { 873, 22, 21 } ip dscp set cs1 counter comment \"cat:bulk\""
            .to_string(),
    );
    lines.push(
        "\t\tmeta l4proto udp udp dport { 53, 123 } ip dscp set ef counter comment \"cat:realtime\""
            .to_string(),
    );
    lines.push(
        "\t\tmeta l4proto tcp tcp dport { 873, 22, 21 } ip6 dscp set cs1 counter comment \"cat:bulk6\""
            .to_string(),
    );
    lines.push(
        "\t\tmeta l4proto udp udp dport { 53, 123 } ip6 dscp set ef counter comment \"cat:realtime6\""
            .to_string(),
    );

    let cfg_mode = cfg
        .get("mode")
        .and_then(Value::as_str)
        .and_then(normalize_game_mode)
        .unwrap_or("or");
    let cfg_max_len = cfg
        .get("max_len")
        .and_then(Value::as_u64)
        .map(|v| u32::from(clamp_nft_meta_length(v)))
        .unwrap_or(512);

    if let Some(devs) = cfg.get("devices").and_then(Value::as_array) {
        let mut seen_rule: HashSet<String> = HashSet::new();
        for dev in devs {
            let Some(ip) = dev
                .get("ip")
                .and_then(Value::as_str)
                .and_then(normalize_ip_any)
            else {
                continue;
            };
            let dscp = dev
                .get("dscp")
                .and_then(Value::as_str)
                .and_then(normalize_game_dscp)
                .unwrap_or(GAME_DSCP);
            let is_ef = dscp == GAME_DSCP;
            let tag_pfx = if is_ef {
                "game:".to_string()
            } else {
                format!("game:{dscp}:")
            };
            let mode = dev
                .get("mode")
                .and_then(Value::as_str)
                .and_then(normalize_game_mode)
                .unwrap_or(cfg_mode);
            let max_len = dev
                .get("max_len")
                .and_then(Value::as_u64)
                .map(|v| u32::from(clamp_nft_meta_length(v)))
                .unwrap_or(cfg_max_len);
            let branches = dev
                .get("extra_ports")
                .and_then(|v| parse_game_expr_value(v).ok())
                .map(|p| p.branches)
                .unwrap_or_default();

            let mut emit_branch = |br: &GameBranch, tag: &str| {
                if !br.len_val.is_some_and(|v| v > 0) && br.pos.is_empty() && br.neg.is_empty() {
                    return;
                }
                let key = format!(
                    "{ip}|{dscp}|{}|{}|{}|{}|{}",
                    br.proto,
                    br.len_op.as_deref().unwrap_or(""),
                    br.len_val.map(|v| v.to_string()).unwrap_or_default(),
                    br.pos.join(","),
                    br.neg.join(",")
                );
                if !seen_rule.insert(key) {
                    return;
                }
                let rule = render_game_branch(&ip, dscp, br, tag);
                lines.push(format!("\t\t{rule}"));
                game_rules.push(rule);
            };

            let branch_tag = |br: &GameBranch| -> String {
                let l4 = if br.proto.is_empty() {
                    "udp"
                } else {
                    br.proto.as_str()
                };
                if br.len_val.is_some() && (!br.pos.is_empty() || !br.neg.is_empty()) {
                    format!("{tag_pfx}{l4}-and:{ip}")
                } else if br.len_val.is_some() {
                    format!("{tag_pfx}{l4}:{ip}")
                } else if !br.neg.is_empty() && br.pos.is_empty() {
                    format!("{tag_pfx}{l4}-except:{ip}")
                } else if l4 == "tcp" {
                    format!("{tag_pfx}tcp:{ip}")
                } else {
                    format!("{tag_pfx}udp-ports:{ip}")
                }
            };

            match mode {
                "small" => {
                    if max_len > 0 {
                        let br = GameBranch {
                            proto: "udp".to_string(),
                            len_op: Some("<".to_string()),
                            len_val: Some(max_len),
                            pos: Vec::new(),
                            neg: Vec::new(),
                        };
                        emit_branch(&br, &format!("{tag_pfx}udp:{ip}"));
                    }
                }
                "and" => {
                    let src_branches: &[GameBranch] = if !branches.is_empty() {
                        &branches
                    } else if is_ef {
                        &global_extra_branches
                    } else {
                        &[]
                    };
                    if !src_branches.is_empty() {
                        for br in src_branches {
                            let mut lop = br.len_op.clone();
                            let mut lval = br.len_val;
                            if max_len > 0 {
                                let eff_cur = lval.map(|v| {
                                    if lop.as_deref() == Some("<") {
                                        v - 1
                                    } else {
                                        v
                                    }
                                });
                                if eff_cur.is_none_or(|c| max_len - 1 < c) {
                                    lop = Some("<".to_string());
                                    lval = Some(max_len);
                                }
                            }
                            let ebr = GameBranch {
                                proto: br.proto.clone(),
                                len_op: lop,
                                len_val: lval,
                                pos: br.pos.clone(),
                                neg: br.neg.clone(),
                            };
                            let tag = format!("{tag_pfx}{}-and:{ip}", ebr.proto);
                            emit_branch(&ebr, &tag);
                        }
                    } else if is_ef && !app_udp_pos.is_empty() {
                        let br = GameBranch {
                            proto: "udp".to_string(),
                            len_op: (max_len > 0).then(|| "<".to_string()),
                            len_val: (max_len > 0).then_some(max_len),
                            pos: app_udp_pos.clone(),
                            neg: Vec::new(),
                        };
                        emit_branch(&br, &format!("{tag_pfx}udp-and:{ip}"));
                    } else if max_len > 0 {
                        let br = GameBranch {
                            proto: "udp".to_string(),
                            len_op: Some("<".to_string()),
                            len_val: Some(max_len),
                            pos: Vec::new(),
                            neg: Vec::new(),
                        };
                        emit_branch(&br, &format!("{tag_pfx}udp-and:{ip}"));
                    }
                }
                "ports" => {
                    let mut neg_only_udp = false;
                    let mut neg_only_tcp = false;
                    let lists: [&[GameBranch]; 2] = if is_ef {
                        [branches.as_slice(), global_extra_branches.as_slice()]
                    } else {
                        [branches.as_slice(), &[]]
                    };
                    for list in lists {
                        for br in list {
                            emit_branch(br, &branch_tag(br));
                            if !br.neg.is_empty() && br.pos.is_empty() && br.len_val.is_none() {
                                if br.proto == "tcp" {
                                    neg_only_tcp = true;
                                } else {
                                    neg_only_udp = true;
                                }
                            }
                        }
                    }
                    // Auto-inject AppID game ports ONLY for EF tier; non-EF (video/bulk) must never tag game ports.
                    if is_ef && !app_udp_pos.is_empty() && !neg_only_udp {
                        let br = GameBranch {
                            proto: "udp".to_string(),
                            len_op: None,
                            len_val: None,
                            pos: app_udp_pos.clone(),
                            neg: Vec::new(),
                        };
                        emit_branch(&br, &format!("{tag_pfx}udp-ports:{ip}"));
                    }
                    if is_ef && !app_tcp_pos.is_empty() && !neg_only_tcp {
                        let br = GameBranch {
                            proto: "tcp".to_string(),
                            len_op: None,
                            len_val: None,
                            pos: app_tcp_pos.clone(),
                            neg: Vec::new(),
                        };
                        emit_branch(&br, &format!("{tag_pfx}tcp:{ip}"));
                    }
                }
                _ => {
                    // Default "or"
                    if max_len > 0 {
                        let br = GameBranch {
                            proto: "udp".to_string(),
                            len_op: Some("<".to_string()),
                            len_val: Some(max_len),
                            pos: Vec::new(),
                            neg: Vec::new(),
                        };
                        emit_branch(&br, &format!("{tag_pfx}udp:{ip}"));
                    }
                    for br in &branches {
                        emit_branch(br, &branch_tag(br));
                    }
                    if is_ef {
                        for br in &global_extra_branches {
                            emit_branch(br, &branch_tag(br));
                        }
                        if !app_udp_pos.is_empty() {
                            let br = GameBranch {
                                proto: "udp".to_string(),
                                len_op: None,
                                len_val: None,
                                pos: app_udp_pos.clone(),
                                neg: Vec::new(),
                            };
                            emit_branch(&br, &format!("{tag_pfx}udp-ports:{ip}"));
                        }
                        if !app_tcp_pos.is_empty() {
                            let br = GameBranch {
                                proto: "tcp".to_string(),
                                len_op: None,
                                len_val: None,
                                pos: app_tcp_pos.clone(),
                                neg: Vec::new(),
                            };
                            emit_branch(&br, &format!("{tag_pfx}tcp:{ip}"));
                        }
                    }
                }
            }
        }
    }

    (lines, game_rules)
}

fn extract_app_id_map(apps_doc: &Map<String, Value>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(apps) = apps_doc.get("apps").and_then(Value::as_array) {
        for app in apps {
            if let (Some(name), Some(id)) = (
                app.get("name").and_then(Value::as_str),
                json_val_id_string(app.get("id")),
            ) {
                out.insert(name.to_string(), id);
            }
        }
    }
    out
}

fn set_name_for(app: &str, app_ids: &HashMap<String, String>) -> String {
    if let Some(id) = app_ids.get(app) {
        let clean: String = id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .take(MAX_NFT_IDENT_LEN.saturating_sub(3))
            .collect();
        if !clean.is_empty() {
            return format!("s_a{clean}");
        }
    }
    let mut h: u64 = 0;
    for b in app.bytes() {
        h = (h * 31 + u64::from(b)) % 100_000;
    }
    format!("s_a{h}")
}

fn read_uci_dnsmasq_servers(dhcp_uci_path: &Path) -> Vec<String> {
    let Some(raw) = read_string_bounded(dhcp_uci_path, 128 * 1024) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut dnsmasq_idx = 0usize;
    let mut in_target = false;
    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("config ") {
            let stype = rest
                .split_whitespace()
                .next()
                .map(unquote_uci_tok)
                .unwrap_or_default();
            if stype == "dnsmasq" {
                in_target = dnsmasq_idx == 0;
                dnsmasq_idx += 1;
            } else {
                in_target = false;
            }
        } else if in_target {
            let rest = line
                .strip_prefix("list ")
                .or_else(|| line.strip_prefix("option "));
            if let Some(body) = rest {
                let mut parts = body.splitn(2, char::is_whitespace);
                let key = parts.next().map(unquote_uci_tok).unwrap_or_default();
                let val = parts
                    .next()
                    .map(|v| unquote_uci_tok(v.trim()))
                    .unwrap_or_default();
                if key == "server" && !val.is_empty() {
                    out.push(val);
                }
            }
        }
    }
    out
}

fn unquote_uci_tok(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('\'') && t.ends_with('\'')) || (t.starts_with('"') && t.ends_with('"')))
    {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn find_uci_wan_firewall_section(uci_show_out: &str) -> Option<String> {
    for line in uci_show_out.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("firewall.") {
            if let Some((sec, tail)) = rest.split_once('.') {
                if (tail == "name='wan'" || tail == "name=wan")
                    && sec.bytes().all(|b| {
                        b.is_ascii_alphanumeric() || matches!(b, b'_' | b'@' | b'[' | b']')
                    })
                {
                    return Some(sec.to_string());
                }
            }
        }
    }
    None
}

// =============================================================================
// Domain Blocker Store, Strict Validation, & Dnsmasq File Renderers
// =============================================================================

pub(crate) struct DomainsDoc {
    pub(crate) enabled: bool,
    pub(crate) paused_until: u64,
    pub(crate) names: Map<String, Value>,
    pub(crate) allow: Map<String, Value>,
}

fn load_domains_doc(path: &Path) -> Result<DomainsDoc, String> {
    let mut obj = try_read_json_object_fresh(path, MAX_DOMAINS_JSON_RW_BYTES)?;
    let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let paused_until = val_as_u64(obj.get("paused_until"));
    let names = match obj.remove("names") {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    let allow = match obj.remove("allow") {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    Ok(DomainsDoc {
        enabled,
        paused_until,
        names,
        allow,
    })
}

#[derive(serde::Serialize)]
struct DomainsDocRef<'a> {
    enabled: bool,
    paused_until: u64,
    names: &'a Map<String, Value>,
    allow: &'a Map<String, Value>,
}

fn save_domains_doc(path: &Path, doc: &DomainsDoc) -> Result<(), String> {
    let payload = DomainsDocRef {
        enabled: doc.enabled,
        paused_until: doc.paused_until,
        names: &doc.names,
        allow: &doc.allow,
    };
    write_stream_atomic(path, 0o644, |bw| {
        serde_json::to_writer(&mut *bw, &payload)
            .map_err(|e| format!("json serialize failed: {e}"))?;
        bw.write_all(b"\n")
            .map_err(|e| format!("write newline failed: {e}"))?;
        Ok(())
    })
}

fn is_feed_raw(raw: &Value) -> bool {
    match raw {
        Value::String(_) | Value::Number(_) => true,
        Value::Object(m) => m.get("source").and_then(Value::as_str) == Some("feed"),
        _ => false,
    }
}

fn is_domains_active(doc: &DomainsDoc, now: u64) -> bool {
    if !doc.enabled {
        return false;
    }
    !(doc.paused_until > 0 && now < doc.paused_until)
}

fn normalize_domain_loose(raw: &str) -> String {
    raw.trim()
        .to_ascii_lowercase()
        .trim_end_matches('.')
        .to_string()
}

/// Strictly validate a DNS domain name:
/// - ASCII labels only, contains `.`, length 4..=253
/// - Rejects spaces, wildcards (`*`), control characters, IP literals, and local/reserved TLDs.
fn validate_domain(raw: &str) -> Result<String, String> {
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("domain contains control characters".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty domain".to_string());
    }
    if trimmed.contains('*') || trimmed.bytes().any(|b| b.is_ascii_whitespace()) {
        return Err("domain contains wildcards or whitespace".to_string());
    }
    let norm = trimmed
        .strip_suffix('.')
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    if norm.len() < 4 || norm.len() > 253 {
        return Err("domain length must be 4..=253".to_string());
    }
    if !norm.contains('.') {
        return Err("domain must contain a dot".to_string());
    }
    if norm.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return Err("IP literals are not valid domains".to_string());
    }
    let mut last_label = "";
    for label in norm.split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err("invalid domain label length".to_string());
        }
        if label.starts_with('-') || label.ends_with('-') {
            return Err("domain label cannot start or end with hyphen".to_string());
        }
        if !label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("domain must use ASCII labels only".to_string());
        }
        last_label = label;
    }
    if !(2..=24).contains(&last_label.len())
        || !last_label.bytes().all(|b| b.is_ascii_alphabetic())
    {
        return Err("invalid TLD".to_string());
    }
    if matches!(last_label, "lan" | "local" | "arpa" | "localhost") {
        return Err("local/reserved TLD not allowed".to_string());
    }
    Ok(norm)
}

fn match_suffix_map<'a>(map: &Map<String, Value>, domain: &'a str) -> Option<&'a str> {
    if map.is_empty() || domain.is_empty() {
        return None;
    }
    let mut cur = domain;
    loop {
        if map.contains_key(cur) {
            return Some(cur);
        }
        let dot = cur.find('.')?;
        cur = &cur[dot + 1..];
        if cur.is_empty() {
            return None;
        }
    }
}

/// O(|allow| * depth) ancestor scan: when no upstream DNS server is available, any blocked parent
/// domain that has a more-specific child in `allow` must be skipped so the allowed child resolves.
fn compute_skipped_parents(
    names: &Map<String, Value>,
    allow: &Map<String, Value>,
    upstream: &str,
) -> HashSet<String> {
    let mut skipped = HashSet::new();
    if !upstream.is_empty() || allow.is_empty() {
        return skipped;
    }
    let mut has_child_allow = HashSet::new();
    for al in allow.keys() {
        let Ok(valid_al) = validate_domain(al) else {
            continue;
        };
        let mut cur = valid_al.as_str();
        while let Some((_, parent)) = cur.split_once('.') {
            if !parent.is_empty() {
                has_child_allow.insert(parent.to_string());
            }
            cur = parent;
        }
    }
    for parent in has_child_allow {
        if names.contains_key(&parent) && match_suffix_map(allow, &parent).is_none() {
            skipped.insert(parent);
        }
    }
    skipped
}

fn render_dnsmasq_servers(
    doc: &DomainsDoc,
    active: bool,
    upstream: &str,
    skipped_parents: &HashSet<String>,
) -> (String, usize, usize) {
    if !active {
        return (
            "# generated by zora - disabled or paused\n".to_string(),
            0,
            0,
        );
    }

    let mut keys: Vec<&String> = doc.names.keys().collect();
    keys.sort();

    let mut servers = String::from("# generated by zora - edits are lost on the next refresh\n");
    let mut blocked_cnt = 0usize;
    let mut skipped_cnt = 0usize;
    let mut seen_names: HashSet<String> = HashSet::new();

    for name in keys {
        let Ok(valid_name) = validate_domain(name) else {
            continue;
        };
        if !seen_names.insert(valid_name.clone()) {
            continue;
        }
        if match_suffix_map(&doc.allow, &valid_name).is_some()
            || match_suffix_map(&doc.allow, name).is_some()
        {
            continue;
        }
        if skipped_parents.contains(&valid_name) || skipped_parents.contains(name) {
            skipped_cnt += 1;
            continue;
        }
        servers.push_str("server=/");
        servers.push_str(&valid_name);
        servers.push_str("/\n");
        blocked_cnt += 1;
    }

    let valid_upstream = if doc.allow.is_empty() {
        None
    } else {
        validate_dnsmasq_upstream(upstream)
    };
    if let Some(valid_upstream) = valid_upstream {
        let mut akeys: Vec<&String> = doc.allow.keys().collect();
        akeys.sort();
        let mut seen_allow: HashSet<String> = HashSet::new();
        for al in akeys {
            let Ok(valid_al) = validate_domain(al) else {
                continue;
            };
            if !seen_allow.insert(valid_al.clone()) {
                continue;
            }
            if match_suffix_map(&doc.names, &valid_al).is_some()
                || match_suffix_map(&doc.names, al).is_some()
            {
                servers.push_str("server=/");
                servers.push_str(&valid_al);
                servers.push('/');
                servers.push_str(&valid_upstream);
                servers.push('\n');
            }
        }
    }

    (servers, blocked_cnt, skipped_cnt)
}

fn compute_domains_meta(
    domains_path: &Path,
    doc: &DomainsDoc,
    now: u64,
    upstream: &str,
    rendered_skipped: Option<usize>,
) -> Value {
    let mut manual_cnt = 0u64;
    let mut feed_cnt = 0u64;
    let mut feed_counts: BTreeMap<String, u64> = BTreeMap::new();

    for raw in doc.names.values() {
        match raw {
            Value::String(s) => {
                feed_cnt += 1;
                if !s.is_empty() {
                    *feed_counts.entry(s.clone()).or_insert(0) += 1;
                }
            }
            Value::Number(n) => {
                feed_cnt += 1;
                *feed_counts.entry(n.to_string()).or_insert(0) += 1;
            }
            Value::Object(m) => {
                if m.get("source").and_then(Value::as_str) == Some("feed") {
                    feed_cnt += 1;
                } else {
                    manual_cnt += 1;
                }
                if let Some(fid) = json_val_id_string(m.get("feed")) {
                    *feed_counts.entry(fid).or_insert(0) += 1;
                }
            }
            _ => manual_cnt += 1,
        }
    }

    let sp_no_ups = compute_skipped_parents(&doc.names, &doc.allow, "").len();
    let sp = rendered_skipped.unwrap_or(if upstream.is_empty() { sp_no_ups } else { 0 });

    let (src_mtime, src_size, src_ino) = fs::metadata(domains_path)
        .map(|m| (m.mtime(), m.size(), m.ino()))
        .unwrap_or((0, 0, 0));

    json!({
        "enabled": doc.enabled,
        "paused_until": doc.paused_until,
        "count": doc.names.len(),
        "manual_count": manual_cnt,
        "feed_count": feed_cnt,
        "allow_count": doc.allow.len(),
        "feed_counts": feed_counts,
        "skipped_parent": sp,
        "skipped_parent_no_ups": sp_no_ups,
        "src_mtime": src_mtime,
        "src_size": src_size,
        "src_ino": src_ino,
        "src_file": domains_path.to_string_lossy(),
        "updated": now,
    })
}

// =============================================================================
// Unit Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-m3b-test-{tag}-{}-{n}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("state")).unwrap();
            fs::create_dir_all(root.join("tmp")).unwrap();
            fs::create_dir_all(root.join("uci")).unwrap();
            Self { root }
        }

        fn state_dir(&self) -> PathBuf {
            self.root.join("state")
        }

        fn tmp_dir(&self) -> PathBuf {
            self.root.join("tmp")
        }

        fn uci_dir(&self) -> PathBuf {
            self.root.join("uci")
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    async fn build_dispatcher(td: &TestDir, read_only: bool) -> ZoraDispatcher {
        let state_dir = td.state_dir();
        let tmp_dir = td.tmp_dir();
        let geo_cfg = GeoIpConfig {
            cfg_file: state_dir.join("geoip.json"),
            managed_dir: state_dir.join("ipdb"),
            dl_status_file: tmp_dir.join("zora-geoip-dl.json"),
            v4_candidates: vec![],
            v6_candidates: vec![],
            overlay_path: state_dir.clone(),
        };
        let geoip = Arc::new(GeoIpManager::new(geo_cfg));

        let (_tx, rx) = watch::channel(false);
        let ebpf_cfg = EbpfConfig {
            enabled: false,
            ..EbpfConfig::default()
        };
        let ebpf = Arc::new(EbpfRuntime::start(ebpf_cfg, rx).await);

        let cfg = ZoraConfig {
            state_dir: state_dir.clone(),
            tmp_dir: tmp_dir.clone(),
            wal_dir: tmp_dir.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp_dir.join("dhcp.leases"),
            dhcp_uci_path: td.uci_dir().join("dhcp"),
            arp_path: tmp_dir.join("arp"),
            conntrack_path: tmp_dir.join("nf_conntrack"),
            wg_conf_path: state_dir.join("wg0.conf"),
            wg_sb_conf_path: state_dir.join("wg-config.json"),
            wg_sock_path: tmp_dir.join("wg0.sock"),
            rule_file: tmp_dir.join("90-zora-block.nft"),
            dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
            uci_dir: td.uci_dir(),
            run_nft_selfcheck: false,
            read_only,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    #[tokio::test]
    async fn test_read_only_rejects_all_13_write_rpcs() {
        let td = TestDir::new("readonly");
        let d = build_dispatcher(&td, true).await;

        let checks = vec![
            ("limitset", d.rpc_limitset(&json!({"ip": "192.168.1.50", "up_mbps": 10})).await),
            ("limitdel", d.rpc_limitdel(&json!({"ip": "192.168.1.50"})).await),
            ("qosadd", d.rpc_qosadd(&json!({"ip": "192.168.1.50", "dscp": "ef"})).await),
            ("qosdel", d.rpc_qosdel(&json!({"id": "1"})).await),
            ("gameqosset", d.rpc_gameqosset(&json!({"enabled": true})).await),
            ("ipv6set", d.rpc_ipv6set(&json!({"on_": "1"})).await),
            ("domainadd", d.rpc_domainadd(&json!({"name": "ads.example.com"})).await),
            ("domaindel", d.rpc_domaindel(&json!({"name": "ads.example.com"})).await),
            ("domainallow", d.rpc_domainallow(&json!({"name": "good.example.com"})).await),
            ("domainallowdel", d.rpc_domainallowdel(&json!({"name": "good.example.com"})).await),
            ("domaintoggle", d.rpc_domaintoggle(&json!({"on_": "0"})).await),
            ("domainpause", d.rpc_domainpause(&json!({"seconds": 300})).await),
            ("domaintogglelog", d.rpc_domaintogglelog(&json!({"on_": "1"})).await),
        ];

        for (name, res) in checks {
            assert_eq!(res["success"], false, "{name} must fail in --read-only mode");
            let err = res["error"].as_str().unwrap_or("");
            assert!(
                err.contains("--read-only") && err.contains(name),
                "{name} unexpected error: {err}"
            );
        }
    }

    #[tokio::test]
    async fn test_limitset_limitdel_and_reconcile_zora_limit() {
        let td = TestDir::new("limits");
        let d = build_dispatcher(&td, false).await;

        // Invalid inputs rejected cleanly.
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "192.168.1.1", "up_mbps": 10})).await["success"],
            false
        );
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "127.0.0.1", "up_mbps": 10})).await["success"],
            false
        );
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "192.168.1.50", "up_mbps": -5})).await["success"],
            false
        );
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "192.168.1.50", "start": "25:00"})).await["success"],
            false
        );

        // Valid limitset with CE-14 day 0 -> 7 mapping.
        let res = d
            .rpc_limitset(&json!({
                "ip": "192.168.1.50",
                "mac": "AA-BB-CC-DD-EE-FF",
                "up_mbps": 10,
                "down_mbps": 20,
                "ct_limit": 500,
                "days": "0,1,5",
                "enabled": true,
                "note": "nas"
            }))
            .await;
        assert_eq!(res["success"], true);
        assert_eq!(res["rule"]["days"], json!([7, 1, 5]));
        assert_eq!(res["rule"]["mac"], json!("aa:bb:cc:dd:ee:ff"));

        let nft_path = td.state_dir().join("92-zora-limit.nft");
        let script = fs::read_to_string(&nft_path).unwrap();
        assert!(!script.contains('\r'));
        assert!(script.contains("table inet zora_limit"));
        assert!(script.contains("delete table inet zora_limit"));
        assert!(script.contains("chain limit_fwd"));
        assert!(script.contains("chain limit_in"));
        assert!(script.contains("chain limit_out"));
        assert!(script.contains("zora-lim:up:192.168.1.50"));
        assert!(script.contains("zora-lim:dn:192.168.1.50"));
        assert!(script.contains("1250000 bytes/second burst 187500 bytes"));
        assert!(script.contains("2500000 bytes/second burst 375000 bytes"));

        // Reconcile result exposes shaper status (offline tests use nft_fallback, 0 tc subprocesses).
        let rec = d.reconcile_zora_limit().await.unwrap();
        assert_eq!(rec["shaper"], json!("nft_fallback"));
        assert_eq!(rec["tc_uplink"], json!(false));
        assert_eq!(rec["tc_downlink"], json!(false));

        // Deleting removes both persisted rule and generated nft artifact.
        let del = d.rpc_limitdel(&json!({"ip": "192.168.1.50"})).await;
        assert_eq!(del["success"], true);
        assert!(!nft_path.exists());
        assert_eq!(
            d.rpc_limitdel(&json!({"ip": "192.168.1.50"})).await["success"],
            false
        );
    }

    #[tokio::test]
    async fn test_reconcile_zora_limit_conntrack_hysteresis() {
        let td = TestDir::new("ct-hysteresis");
        let d = build_dispatcher(&td, false).await;

        let res = d
            .rpc_limitset(&json!({
                "ip": "192.168.1.88",
                "up_mbps": 0,
                "down_mbps": 0,
                "ct_limit": 100
            }))
            .await;
        assert_eq!(res["success"], true);

        let set_live = |conns: u64, capped: bool| {
            let mut ram = d.traffic_ram.lock().unwrap();
            ram.live.ts = now_unix_secs();
            ram.live.conns = HashMap::from([("192.168.1.88".to_string(), conns)]);
            ram.live.capped = if capped {
                HashMap::from([("192.168.1.88".to_string(), true)])
            } else {
                HashMap::new()
            };
            ram.generation = ram.generation.wrapping_add(1);
        };
        // 1) Reach high watermark (100 >= 100) -> cap engages.
        set_live(100, false);
        let rec1 = d.reconcile_zora_limit().await.unwrap();
        assert_eq!(rec1["capped_count"], 1);
        assert!(rec1["script"]
            .as_str()
            .unwrap()
            .contains("zora-ctcap:192.168.1.88"));

        // 2) Drop to 90 (inside hysteresis band > 85) -> remains capped.
        set_live(90, true);
        let rec2 = d.reconcile_zora_limit().await.unwrap();
        assert_eq!(rec2["capped_count"], 1);
        assert!(rec2["script"]
            .as_str()
            .unwrap()
            .contains("zora-ctcap:192.168.1.88"));

        // 3) Drop to 85 (<= floor(100 * 0.85)) -> cap releases.
        set_live(85, true);
        let rec3 = d.reconcile_zora_limit().await.unwrap();
        assert_eq!(rec3["capped_count"], 0);
        assert_eq!(rec3["removed"], true);
    }

    #[tokio::test]
    async fn test_qosadd_qosdel_and_reconcile_zora_tag() {
        let td = TestDir::new("qos-tag");
        let d = build_dispatcher(&td, false).await;

        // Seed trusted proxy, apps, and app_ips.
        write_json_atomic(
            &td.state_dir().join("trusted_proxies.json"),
            &json!({"192.168.1.2": true}),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("apps.json"),
            &json!({"apps": [{"id": 7, "name": "YouTube", "class": "video"}]}),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("app_ips.json"),
            &json!({"YouTube": ["142.250.1.10", "142.250.1.11"]}),
            0o644,
        )
        .unwrap();

        // Reject invalid DSCP class.
        assert_eq!(
            d.rpc_qosadd(&json!({"ip": "192.168.1.60", "dscp": "cs7"})).await["success"],
            false
        );
        // Reject blocking a trusted proxy.
        assert_eq!(
            d.rpc_qosadd(&json!({"ip": "192.168.1.2", "dscp": "block"})).await["success"],
            false
        );

        // Add DSCP rule (af41) + verify generated `inet zora_tag`.
        let r1 = d
            .rpc_qosadd(&json!({"ip": "192.168.1.60", "app": "YouTube", "dscp": "af41"}))
            .await;
        assert_eq!(r1["success"], true);
        let id1 = r1["id"].as_u64().unwrap();

        let nft = fs::read_to_string(td.state_dir().join("appqos.nft")).unwrap();
        assert!(!nft.contains('\r'));
        assert!(nft.contains("table inet zora_tag"));
        assert!(nft.contains("type filter hook postrouting priority -160; policy accept;"));
        assert!(nft.contains("oifname != \"pppoe-wan\" return"));
        assert!(nft.contains("ip dscp set cs0"));
        assert!(nft.contains("ip6 dscp set cs0"));
        assert!(nft.contains("set s_a7"));
        // Adjacent /32s (142.250.1.10, 142.250.1.11) coalesce cleanly into 142.250.1.10/31
        // so `flags interval` sets never hit conflicting intervals.
        assert!(nft.contains("142.250.1.10/31"));
        assert!(nft.contains("ip saddr 192.168.1.60 ip daddr @s_a7 ip dscp set af41 counter comment \"qos:YouTube@192.168.1.60\""));

        // Reconciling again with identical rules must skip rewriting appqos.nft to avoid flash wear.
        let nft_path = td.state_dir().join("appqos.nft");
        let ino_before = fs::metadata(&nft_path).unwrap().ino();
        assert_eq!(d.reconcile_zora_tag().await.unwrap()["applied"], true);
        assert_eq!(fs::metadata(&nft_path).unwrap().ino(), ino_before);

        // Add block rule for non-proxy device and verify trusted proxy bypass in chain pre.
        let r2 = d
            .rpc_qosadd(&json!({"ip": "192.168.1.61", "app": "YouTube", "dscp": "block"}))
            .await;
        assert_eq!(r2["success"], true);
        let id2 = r2["id"].as_u64().unwrap();
        let nft2 = fs::read_to_string(td.state_dir().join("appqos.nft")).unwrap();
        assert!(nft2.contains("chain pre"));
        assert!(nft2.contains("ip saddr 192.168.1.2 return"));
        assert!(nft2.contains("ip daddr 192.168.1.2 return"));
        assert!(nft2.contains("comment \"block:YouTube@192.168.1.61\""));

        // Delete both rules and confirm `inet zora_tag` recomputes cleanly without stale rules.
        assert_eq!(d.rpc_qosdel(&json!({"id": id1})).await["success"], true);
        assert_eq!(d.rpc_qosdel(&json!({"id": id2})).await["success"], true);
        let nft_after = fs::read_to_string(td.state_dir().join("appqos.nft")).unwrap();
        assert!(!nft_after.contains("s_a7"));
        assert!(!nft_after.contains("192.168.1.60"));
        assert!(nft_after.contains("delete table inet zora_tag"));
    }

    #[tokio::test]
    async fn test_gameqosset_and_dry_run_reconcile_zora_tag() {
        let td = TestDir::new("gameqos");
        let d = build_dispatcher(&td, false).await;

        // Invalid expressions & duplicate IPs rejected.
        assert_eq!(
            d.rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [{"ip": "192.168.1.70", "extra_ports": "udp:3074 & tcp:8080"}]
            }))
            .await["success"],
            false
        );
        assert_eq!(
            d.rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [{"ip": "192.168.1.70"}, {"ip": "192.168.1.70"}]
            }))
            .await["success"],
            false
        );

        // Dry run does not write gameqos.json.
        let dry = d
            .rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [{"ip": "192.168.1.70", "mode": "and", "max_len": 400, "extra_ports": "udp:3074-3079"}],
                "dry_run": true
            }))
            .await;
        assert_eq!(dry["success"], true);
        assert_eq!(dry["dry_run"], true);
        assert_eq!(dry["nft_valid"], true);
        assert!(!td.state_dir().join("gameqos.json").exists());
        let dry_script = dry["script"].as_str().unwrap();
        assert!(dry_script.contains("oifname != \"pppoe-wan\" return"));
        assert!(dry_script.contains("ip dscp set cs0"));
        assert!(dry_script.contains("ip dscp set ef"));

        // Real apply writes gameqos.json, qos_interval, and appqos.nft.
        let apply = d
            .rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [{"ip": "192.168.1.70", "name": "PS5", "mode": "or", "max_len": 512, "extra_ports": "udp:3074 | tcp:8080-8090"}],
                "interval": 15
            }))
            .await;
        assert_eq!(apply["success"], true);
        assert_eq!(apply["enabled"], true);
        assert_eq!(
            fs::read_to_string(td.state_dir().join("qos_interval")).unwrap(),
            "15"
        );
        let nft = fs::read_to_string(td.state_dir().join("appqos.nft")).unwrap();
        assert!(nft.contains("oifname != \"pppoe-wan\" return"));
        assert!(nft.contains("ip dscp set cs0"));
        assert!(nft.contains("ip6 dscp set cs0"));
        assert!(nft.contains("ip saddr 192.168.1.70 meta l4proto udp meta length < 512 ip dscp set ef"));
        assert!(nft.contains("ip saddr 192.168.1.70 meta l4proto udp udp dport 3074 ip dscp set ef"));
        assert!(nft.contains("ip saddr 192.168.1.70 meta l4proto tcp tcp dport 8080-8090 ip dscp set ef"));
    }

    #[tokio::test]
    async fn test_gameqosset_custom_dscp_tiers_multitier_note_and_non_ef_game_port_guard() {
        let td = TestDir::new("gameqos_custom_dscp");
        let d = build_dispatcher(&td, false).await;

        // Seed apps.json with a class="game" entry so we can prove EF injects game ports
        // while non-EF (cs4/af41/cs0/cs1) NEVER injects Steam/game ports.
        write_json_atomic(
            &td.state_dir().join("apps.json"),
            &json!({
                "apps": [{
                    "id": "steam",
                    "name": "Steam",
                    "class": "game",
                    "sigs": [
                        { "proto": "udp", "dport": "27015-27030" },
                        { "proto": "tcp", "dport": "27036" }
                    ]
                }]
            }),
            0o644,
        )
        .unwrap();

        // Reject invalid DSCP values cleanly.
        for bad in [json!("cs5"), json!("bogus"), json!(46)] {
            let res = d
                .rpc_gameqosset(&json!({
                    "enabled": true,
                    "devices": [{"ip": "192.168.1.80", "dscp": bad, "mode": "ports", "extra_ports": "udp:47984"}]
                }))
                .await;
            assert_eq!(res["success"], false, "must reject invalid dscp {bad}: {res}");
        }

        // Exact (ip, dscp) duplicate rejected (including case-insensitive match).
        let dup = d
            .rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [
                    {"ip": "192.168.1.80", "dscp": "CS4", "mode": "ports", "extra_ports": "udp:47984"},
                    {"ip": "192.168.1.80", "dscp": "cs4", "mode": "ports", "extra_ports": "udp:47985"}
                ]
            }))
            .await;
        assert_eq!(dup["success"], false, "duplicate (ip, dscp) must be rejected: {dup}");

        // Multiple DSCP tiers on the SAME IP allowed (cs4 + af41 + cs0 + cs1 + default ef),
        // with note control-char stripping and 64-char capping.
        let long_note = format!("  Moonlight\n\t{}", "x".repeat(80));
        let apply = d
            .rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [
                    {"ip": "192.168.1.80", "dscp": "CS4", "mode": "ports", "extra_ports": "udp:47984-48010", "note": long_note},
                    {"ip": "192.168.1.80", "dscp": "af41", "mode": "ports", "extra_ports": "udp:5000"},
                    {"ip": "192.168.1.80", "dscp": "cs0", "mode": "ports", "extra_ports": "tcp:8443"},
                    {"ip": "192.168.1.80", "dscp": "cs1", "mode": "ports", "extra_ports": "tcp:51413", "note": "PT"},
                    {"ip": "192.168.1.81", "mode": "ports", "extra_ports": "udp:3074"}
                ]
            }))
            .await;
        assert_eq!(apply["success"], true, "multi-tier apply failed: {apply}");
        let devs = apply["devices"].as_array().unwrap();
        assert_eq!(devs.len(), 5);
        assert_eq!(devs[0]["dscp"], "cs4");
        let saved_note = devs[0]["note"].as_str().unwrap();
        assert_eq!(saved_note.chars().count(), 64);
        assert!(!saved_note.chars().any(|c| c.is_control()));
        assert!(saved_note.starts_with("Moonlight"));
        assert_eq!(devs[1]["dscp"], "af41");
        assert_eq!(devs[2]["dscp"], "cs0");
        assert_eq!(devs[3]["dscp"], "cs1");
        assert_eq!(devs[3]["note"], "PT");
        assert_eq!(devs[4]["dscp"], "ef");

        let nft = fs::read_to_string(td.state_dir().join("appqos.nft")).unwrap();
        assert!(nft.contains("ip saddr 192.168.1.80 meta l4proto udp udp dport 47984-48010 ip dscp set cs4 counter comment \"game:cs4:udp-ports:192.168.1.80\""));
        assert!(nft.contains("ip saddr 192.168.1.80 meta l4proto udp udp dport 5000 ip dscp set af41 counter comment \"game:af41:udp-ports:192.168.1.80\""));
        assert!(nft.contains("ip saddr 192.168.1.80 meta l4proto tcp tcp dport 8443 ip dscp set cs0 counter comment \"game:cs0:tcp:192.168.1.80\""));
        assert!(nft.contains("ip saddr 192.168.1.80 meta l4proto tcp tcp dport 51413 ip dscp set cs1 counter comment \"game:cs1:tcp:192.168.1.80\""));

        // Non-EF device (192.168.1.80) MUST NOT get Steam/game ports (27015-27030 or 27036)!
        for line in nft.lines() {
            if line.contains("ip saddr 192.168.1.80") {
                assert!(
                    !line.contains("27015-27030") && !line.contains("27036"),
                    "non-EF device rule must never inject apps.json game ports: {line}"
                );
            }
        }
        // EF device (192.168.1.81) DOES still receive apps.json game ports with legacy comment prefix!
        assert!(nft.contains("ip saddr 192.168.1.81 meta l4proto udp udp dport 27015-27030 ip dscp set ef counter comment \"game:udp-ports:192.168.1.81\""));
        assert!(nft.contains("ip saddr 192.168.1.81 meta l4proto tcp tcp dport 27036 ip dscp set ef counter comment \"game:tcp:192.168.1.81\""));
    }

    #[tokio::test]
    async fn test_domain_crud_allowlist_override_and_0644_mode() {
        let td = TestDir::new("domains");
        let d = build_dispatcher(&td, false).await;

        // Seed a feed-sourced domain entry to test allowlist shadowing.
        write_json_atomic(
            &td.state_dir().join("domains.json"),
            &json!({
                "enabled": true,
                "paused_until": 0,
                "names": {"feed-ad.example.com": "1"},
                "allow": {}
            }),
            0o644,
        )
        .unwrap();

        // Strict domain validation rejections.
        for bad in [
            "",
            "localhost",
            "*.ads.example.com",
            "bad domain.com",
            "bad\ndomain.com",
            "router.lan",
            "192.168.1.10",
            "-bad.example.com",
            &format!("{}.com", "a".repeat(252)),
        ] {
            assert_eq!(
                d.rpc_domainadd(&json!({"name": bad})).await["success"],
                false,
                "must reject invalid domain '{bad}'"
            );
        }

        // Add manual domain.
        let add = d
            .rpc_domainadd(&json!({"name": "ADS.Example.COM.", "note": "tracker"}))
            .await;
        assert_eq!(add["success"], true);
        assert_eq!(add["domain"], "ads.example.com");

        // Duplicate returns duplicate: true.
        let dup = d
            .rpc_domainadd(&json!({"name": "ads.example.com"}))
            .await;
        assert_eq!(dup["success"], true);
        assert_eq!(dup["duplicate"], true);

        let hosts_path = td.state_dir().join("domainblock.hosts");
        let servers_path = td.state_dir().join("domainblock.servers");

        // Verify POSIX mode 0o644, LF line endings, and no redundant domainblock.hosts!
        assert!(!hosts_path.exists());
        assert_eq!(
            fs::metadata(&servers_path).unwrap().permissions().mode() & 0o777,
            0o644
        );
        let servers = fs::read_to_string(&servers_path).unwrap();
        assert!(!servers.contains('\r'));
        assert!(servers.contains("server=/ads.example.com/\n"));
        assert!(servers.contains("server=/feed-ad.example.com/\n"));

        // Allowlisting a feed entry shadows it in hosts/servers while keeping it in names.
        let al = d
            .rpc_domainallow(&json!({"name": "feed-ad.example.com", "note": "needed"}))
            .await;
        assert_eq!(al["success"], true);
        assert_eq!(al["removed_block"], true);
        let servers_after_allow = fs::read_to_string(&servers_path).unwrap();
        assert!(!servers_after_allow.contains("server=/feed-ad.example.com/"));

        // Removing allowlist immediately restores feed blocking.
        let al_del = d
            .rpc_domainallowdel(&json!({"name": "feed-ad.example.com"}))
            .await;
        assert_eq!(al_del["success"], true);
        let servers_restored = fs::read_to_string(&servers_path).unwrap();
        assert!(servers_restored.contains("server=/feed-ad.example.com/\n"));

        // Delete manual domain removes it from hosts/servers.
        assert_eq!(
            d.rpc_domaindel(&json!({"name": "ads.example.com"})).await["success"],
            true
        );
        let servers_after_del = fs::read_to_string(&servers_path).unwrap();
        assert!(!servers_after_del.contains("ads.example.com"));
    }

    #[tokio::test]
    async fn test_domain_allowlist_upstream_override_and_skipped_parent() {
        let td = TestDir::new("domains-upstream");
        let d = build_dispatcher(&td, false).await;

        assert_eq!(
            d.rpc_domainadd(&json!({"name": "example.com"})).await["success"],
            true
        );
        assert_eq!(
            d.rpc_domainallow(&json!({"name": "api.example.com"})).await["success"],
            true
        );

        // Without upstream DNS, parent `example.com` is skipped so `api.example.com` still resolves.
        let servers_no_ups =
            fs::read_to_string(td.state_dir().join("domainblock.servers")).unwrap();
        assert!(!servers_no_ups.contains("server=/example.com/"));

        // With upstream DNS configured in UCI dhcp, parent is blocked and child gets upstream override.
        write_text_atomic(
            &td.uci_dir().join("dhcp"),
            "config dnsmasq\n\tlist server '127.0.0.1#5399'\n",
            0o644,
        )
        .unwrap();
        let rec = d.reconcile_dnsmasq_domains().await.unwrap();
        assert_eq!(rec["upstream"], "127.0.0.1#5399");
        let servers_with_ups =
            fs::read_to_string(td.state_dir().join("domainblock.servers")).unwrap();
        assert!(servers_with_ups.contains("server=/example.com/\n"));
        assert!(servers_with_ups.contains("server=/api.example.com/127.0.0.1#5399\n"));
    }

    #[tokio::test]
    async fn test_domaintoggle_domainpause_and_domaintogglelog_aliases() {
        let td = TestDir::new("domain-toggle-pause");
        let d = build_dispatcher(&td, false).await;

        assert_eq!(
            d.rpc_domainadd(&json!({"name": "ads.example.com"})).await["success"],
            true
        );
        let servers_path = td.state_dir().join("domainblock.servers");
        let hosts_path = td.state_dir().join("domainblock.hosts");
        assert!(!hosts_path.exists());

        // Pause for 600s -> servers file writes disabled/paused header.
        let p = d.rpc_domainpause(&json!({"seconds": 600})).await;
        assert_eq!(p["success"], true);
        assert_eq!(p["paused"], true);
        assert!(fs::read_to_string(&servers_path)
            .unwrap()
            .contains("disabled or paused"));

        // Resume with seconds=0 -> restores blocked entry.
        let r = d.rpc_domainpause(&json!({"seconds": 0})).await;
        assert_eq!(r["success"], true);
        assert_eq!(r["paused"], false);
        assert!(fs::read_to_string(&servers_path)
            .unwrap()
            .contains("server=/ads.example.com/"));

        // domaintoggle supports both `on_` and `on` aliases.
        let off = d.rpc_domaintoggle(&json!({"on": false})).await;
        assert_eq!(off["success"], true);
        assert_eq!(off["enabled"], false);
        assert!(fs::read_to_string(&servers_path)
            .unwrap()
            .contains("disabled or paused"));

        let on = d.rpc_domaintoggle(&json!({"on_": "1"})).await;
        assert_eq!(on["success"], true);
        assert_eq!(on["enabled"], true);
        assert!(fs::read_to_string(&servers_path)
            .unwrap()
            .contains("server=/ads.example.com/"));

        // domaintogglelog supports both `on_` and `on`.
        assert_eq!(
            d.rpc_domaintogglelog(&json!({"on_": "1"})).await["enabled"],
            true
        );
        assert_eq!(
            d.rpc_domaintogglelog(&json!({"on": "0"})).await["enabled"],
            false
        );
    }

    #[tokio::test]
    async fn test_ipv6set_on_and_off_aliases() {
        let td = TestDir::new("ipv6");
        let d = build_dispatcher(&td, false).await;

        let on = d.rpc_ipv6set(&json!({"on": true})).await;
        assert_eq!(on["success"], true);
        assert_eq!(on["enabled"], true);
        let sysctl_path = td.state_dir().join("99-zora-ipv6.conf");
        assert_eq!(
            fs::metadata(&sysctl_path).unwrap().permissions().mode() & 0o777,
            0o644
        );
        let body_on = fs::read_to_string(&sysctl_path).unwrap();
        assert!(!body_on.contains('\r'));
        assert!(body_on.contains("net.ipv6.conf.pppoe-wan.disable_ipv6=0\n"));
        assert!(body_on.contains("net.ipv6.conf.pppoe-wan.accept_ra=2\n"));

        let off = d.rpc_ipv6set(&json!({"on_": "0"})).await;
        assert_eq!(off["success"], true);
        assert_eq!(off["enabled"], false);
        let body_off = fs::read_to_string(&sysctl_path).unwrap();
        assert!(body_off.contains("net.ipv6.conf.pppoe-wan.disable_ipv6=1\n"));
        assert!(body_off.contains("net.ipv6.conf.pppoe-wan.accept_ra=0\n"));
    }

    #[tokio::test]
    async fn test_trusted_proxy_covering_cidr_rejects_qosadd_limitset_and_renders_chain_pre() {
        let td = TestDir::new("trusted-proxy-cidr");
        let d = build_dispatcher(&td, false).await;

        // Seed trusted_proxies.json with bool, numeric `1`, object value, disabled object, and IPv6.
        write_json_atomic(
            &td.state_dir().join("trusted_proxies.json"),
            &json!({
                "192.168.1.2": { "note": "lucky reverse proxy" },
                "10.50.0.0/24": 1,
                "172.16.9.9": { "enabled": false },
                "2001:db8:cafe::1": true
            }),
            0o644,
        )
        .unwrap();

        // Covering CIDRs that overlap `192.168.1.2` MUST be rejected in `qosadd` block rules.
        for covering in [
            "192.168.1.2",
            "192.168.1.0/24",
            "0.0.0.0/0",
            "10.50.0.42",
            "10.50.0.0/16",
            "2001:db8:cafe::/48",
            "::/0",
        ] {
            let r = d
                .rpc_qosadd(&json!({"ip": covering, "dscp": "block"}))
                .await;
            assert_eq!(
                r["success"], false,
                "qosadd block must reject covering CIDR '{covering}' overlapping trusted proxy"
            );
        }

        // Disabled trusted proxy entry is NOT protected.
        assert_eq!(
            d.rpc_qosadd(&json!({"ip": "172.16.9.9", "dscp": "block"}))
                .await["success"],
            true
        );

        // `limitset` with ct_limit > 0 MUST reject trusted proxies (exact & CIDR-covered),
        // while ct_limit == 0 (no conntrack drop) remains allowed.
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "192.168.1.2", "ct_limit": 200}))
                .await["success"],
            false
        );
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "10.50.0.77", "ct_limit": 200}))
                .await["success"],
            false
        );
        assert_eq!(
            d.rpc_limitset(&json!({"ip": "192.168.1.2", "up_mbps": 50, "ct_limit": 0}))
                .await["success"],
            true
        );

        // Directly inject a covering CIDR block rule into app_qos.json and verify
        // `build_zora_tag_ruleset` skips it AND emits object/`1` trusted proxies in `chain pre`.
        write_json_atomic(
            &td.state_dir().join("app_qos.json"),
            &json!({
                "seq": 3,
                "rules": [
                    {"id": 1, "ip": "192.168.1.0/24", "app": "", "action": "block"},
                    {"id": 2, "ip": "0.0.0.0/0", "app": "", "action": "block"},
                    {"id": 3, "ip": "192.168.99.50", "app": "", "action": "block"}
                ]
            }),
            0o644,
        )
        .unwrap();
        let (script, _, _, block_cnt) = d.build_zora_tag_ruleset(None);
        assert_eq!(block_cnt, 1);
        assert!(!script.contains("block:device@192.168.1.0/24"));
        assert!(!script.contains("block:device@0.0.0.0/0"));
        assert!(script.contains("block:device@192.168.99.50"));
        assert!(script.contains("ip saddr 192.168.1.2 return"));
        assert!(script.contains("ip daddr 192.168.1.2 return"));
        assert!(script.contains("ip saddr 10.50.0.0/24 return"));
        assert!(script.contains("ip daddr 10.50.0.0/24 return"));
        assert!(!script.contains("172.16.9.9 return"));
    }

    #[tokio::test]
    async fn test_reconcile_honk_bypass_filters_injected_app_ips() {
        let td = TestDir::new("honk-bypass-sanitize");
        let d = build_dispatcher(&td, false).await;

        write_json_atomic(
            &td.state_dir().join("app_qos.json"),
            &json!({
                "seq": 1,
                "rules": [
                    {"id": 1, "ip": "", "app": "YouTube", "action": "dscp", "dscp": "af41"}
                ]
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("app_ips.json"),
            &json!({
                "YouTube": [
                    "142.250.1.10",
                    "142.250.2.0/24",
                    "198.18.0.5",
                    "198.18.1.0/24",
                    "1.2.3.4) -> block\nrouting {",
                    "5.6.7.8\n} # inject",
                    "9.9.9.9; id",
                    "2001:db8::1",
                    "not-an-ip"
                ]
            }),
            0o644,
        )
        .unwrap();

        let body = d.render_honk_bypass_config();
        assert!(body.contains("dip(142.250.1.10, 142.250.2.0/24) && !dport(53) -> direct(must)"));
        assert!(!body.contains("198.18."));
        assert!(!body.contains("1.2.3.4"));
        assert!(!body.contains("5.6.7.8"));
        assert!(!body.contains("9.9.9.9"));
        assert!(!body.contains("2001:db8"));
        assert!(!body.contains("inject"));
    }

    #[tokio::test]
    async fn test_render_dnsmasq_files_and_upstream_filter_injected_entries() {
        let td = TestDir::new("dnsmasq-sanitize");
        let d = build_dispatcher(&td, false).await;

        let mut names = Map::new();
        names.insert("ads.example.com".to_string(), json!("manual"));
        names.insert("parent.example.org".to_string(), json!("manual"));
        names.insert(
            "evil.com\naddress=/#/1.2.3.4".to_string(),
            json!("manual"),
        );
        names.insert("slash/inject.com".to_string(), json!("manual"));
        names.insert("*.wildcard.example.com".to_string(), json!("manual"));
        names.insert("bad domain.com".to_string(), json!("manual"));

        let mut allow = Map::new();
        allow.insert("good.parent.example.org".to_string(), json!(true));
        allow.insert(
            "bad.parent.example.org/1.2.3.4\naddress=/#/9.9.9.9".to_string(),
            json!(true),
        );

        let doc = DomainsDoc {
            enabled: true,
            paused_until: 0,
            names,
            allow,
        };
        let skipped = compute_skipped_parents(&doc.names, &doc.allow, "127.0.0.1#5399");
        let (servers, blocked_cnt, _) =
            render_dnsmasq_servers(&doc, true, "127.0.0.1#5399", &skipped);

        assert_eq!(blocked_cnt, 2);
        assert!(servers.contains("server=/ads.example.com/\n"));
        assert!(servers.contains("server=/parent.example.org/\n"));
        assert!(servers.contains("server=/good.parent.example.org/127.0.0.1#5399\n"));
        assert!(!servers.contains("address=/#/"));
        assert!(!servers.contains("slash/inject"));
        assert!(!servers.contains("wildcard"));
        assert!(!servers.contains("bad domain"));

        // Invalid upstream passed directly to render_dnsmasq_servers must not emit server overrides.
        let (servers_bad_ups, _, _) =
            render_dnsmasq_servers(&doc, true, "1.1.1.1\naddress=/#/2.2.2.2", &skipped);
        assert!(!servers_bad_ups.contains("address=/#/"));
        assert!(!servers_bad_ups.contains("good.parent.example.org/1.1.1.1"));

        // detect_dnsmasq_upstream must reject injected tokens and accept only <IpAddr>[#<u16>].
        write_text_atomic(
            &td.uci_dir().join("dhcp"),
            "config dnsmasq\n\tlist server '/example.com/1.1.1.1'\n\tlist server '1.1.1.1\"bad'\n\tlist server '1.1.1.1#0'\n\tlist server '1.1.1.1#99999'\n\tlist server 'not-an-ip#53'\n\tlist server '9.9.9.9#5353'\n",
            0o644,
        )
        .unwrap();
        assert_eq!(d.detect_dnsmasq_upstream(), "9.9.9.9#5353");

        // Defense-in-depth app name and nft comment sanitization.
        assert!(!is_valid_app_name("bad$app"));
        assert!(!is_valid_app_name("bad`app"));
        assert!(!is_valid_app_name("bad#app"));
        assert_eq!(sanitize_nft_comment("ok$bad`#name"), "okbadname");
    }

    #[tokio::test]
    async fn test_corrupt_domains_json_refuses_mutation_without_truncating() {
        let td = TestDir::new("domains-corrupt");
        let d = build_dispatcher(&td, false).await;

        let domains_path = td.state_dir().join("domains.json");
        let servers_path = td.state_dir().join("domainblock.servers");
        let sentinel_domains = "{corrupt-domains-json";
        let sentinel_servers = "# sentinel\nserver=/keep.example.com/\n";
        write_text_atomic(&domains_path, sentinel_domains, 0o644).unwrap();
        write_text_atomic(&servers_path, sentinel_servers, 0o644).unwrap();

        let checks = vec![
            ("domainadd", d.rpc_domainadd(&json!({"name": "ads.example.com"})).await),
            ("domaindel", d.rpc_domaindel(&json!({"name": "ads.example.com"})).await),
            ("domainallow", d.rpc_domainallow(&json!({"name": "good.example.com"})).await),
            ("domainallowdel", d.rpc_domainallowdel(&json!({"name": "good.example.com"})).await),
            ("domaintoggle", d.rpc_domaintoggle(&json!({"on": false})).await),
            ("domainpause", d.rpc_domainpause(&json!({"seconds": 300})).await),
        ];

        for (name, res) in checks {
            assert_eq!(
                res["success"], false,
                "{name} must reject corrupt domains.json"
            );
            let err = res["error"].as_str().unwrap_or("");
            assert!(
                err.contains("failed to parse"),
                "{name} unexpected error: {err}"
            );
        }

        assert!(d.reconcile_dnsmasq_domains().await.is_err());
        assert_eq!(fs::read_to_string(&domains_path).unwrap(), sentinel_domains);
        assert_eq!(fs::read_to_string(&servers_path).unwrap(), sentinel_servers);
    }

    #[test]
    fn test_validate_honk_bypass_entry_rejects_catchall_zero() {
        assert_eq!(validate_honk_bypass_entry("0.0.0.0/0"), None);
        assert_eq!(validate_honk_bypass_entry("0.0.0.0"), None);
        assert_eq!(validate_honk_bypass_entry("198.18.0.1"), None);
        assert_eq!(
            validate_honk_bypass_entry("1.1.1.1").as_deref(),
            Some("1.1.1.1")
        );
        assert_eq!(
            validate_honk_bypass_entry("203.0.113.0/24").as_deref(),
            Some("203.0.113.0/24")
        );
    }

    #[test]
    fn test_build_limit_nft_script_emits_ipv4_and_ipv6_rules() {
        // valid_lan_ip_any accepts valid LAN IPv4 and unicast IPv6, rejects special/loopback/multicast.
        assert_eq!(
            valid_lan_ip_any("192.168.1.50"),
            Some("192.168.1.50".parse().unwrap())
        );
        assert_eq!(
            valid_lan_ip_any("2001:db8:1::50"),
            Some("2001:db8:1::50".parse().unwrap())
        );
        assert_eq!(
            valid_lan_ip_any("[fd00::50]"),
            Some("fd00::50".parse().unwrap())
        );
        assert_eq!(valid_lan_ip_any("127.0.0.1"), None);
        assert_eq!(valid_lan_ip_any("::1"), None);
        assert_eq!(valid_lan_ip_any("::"), None);
        assert_eq!(valid_lan_ip_any("ff02::1"), None);

        let lan = LanInfo::new(
            "br-lan".to_string(),
            "192.168.1.1".to_string(),
            vec!["br-lan".to_string()],
            vec!["192.168.1.0/24".to_string()],
        );
        let rules = vec![
            json!({
                "ip": "192.168.1.50",
                "ipv6": ["2001:db8:1::50"],
                "up_mbps": 10,
                "down_mbps": 20,
                "ct_limit": 200,
                "enabled": true,
            }),
            json!({
                "ip": "fd12:3456:789a::99",
                "up_mbps": 8,
                "down_mbps": 16,
                "ct_limit": 150,
                "enabled": true,
            }),
        ];
        let mut capped = BTreeSet::new();
        capped.insert("192.168.1.50".to_string());
        capped.insert("fd12:3456:789a::99".to_string());

        let nft_path = Path::new("/tmp/92-zora-limit.nft");
        let (maybe_script, active_cnt) = build_limit_nft_script(
            &rules,
            &lan,
            1_767_000_000,
            &capped,
            nft_path,
            TcSkipFlags::default(),
        );
        let script = maybe_script.expect("limit script must be generated");
        // 3 devices (v4 + sibling v6 + explicit v6) x 3 rules (ctcap + up + dn) = 9
        assert_eq!(active_cnt, 9);

        // IPv4 rules intact (exact decimal bytes/second)
        assert!(script.contains("ip saddr 192.168.1.50 ct state new counter drop comment \"zora-ctcap:192.168.1.50\""));
        assert!(script.contains("ip saddr 192.168.1.50 limit rate over 1250000 bytes/second burst 187500 bytes counter drop comment \"zora-lim:up:192.168.1.50\""));
        assert!(script.contains("ip daddr 192.168.1.50 limit rate over 2500000 bytes/second burst 375000 bytes counter drop comment \"zora-lim:dn:192.168.1.50\""));

        // Sibling IPv6 rules emitted cleanly alongside IPv4
        assert!(script.contains("ip6 saddr 2001:db8:1::50 ct state new counter drop comment \"zora-ctcap:2001:db8:1::50\""));
        assert!(script.contains("iifname \"br-lan\" ip6 saddr 2001:db8:1::50 ct state new counter drop comment \"zora-ctcap:2001:db8:1::50\""));
        assert!(script.contains("ip6 saddr 2001:db8:1::50 limit rate over 1250000 bytes/second burst 187500 bytes counter drop comment \"zora-lim:up:2001:db8:1::50\""));
        assert!(script.contains("ip6 daddr 2001:db8:1::50 limit rate over 2500000 bytes/second burst 375000 bytes counter drop comment \"zora-lim:dn:2001:db8:1::50\""));
        assert!(script.contains("oifname \"br-lan\" ip6 daddr 2001:db8:1::50 limit rate over 2500000 bytes/second burst 375000 bytes counter drop comment \"zora-lim:dn:2001:db8:1::50\""));

        // Explicit IPv6 rule emitted cleanly
        assert!(script.contains("ip6 saddr fd12:3456:789a::99 ct state new counter drop comment \"zora-ctcap:fd12:3456:789a::99\""));
        assert!(script.contains("ip6 saddr fd12:3456:789a::99 limit rate over 1000000 bytes/second burst 150000 bytes counter drop comment \"zora-lim:up:fd12:3456:789a::99\""));
        assert!(script.contains("ip6 daddr fd12:3456:789a::99 limit rate over 2000000 bytes/second burst 300000 bytes counter drop comment \"zora-lim:dn:fd12:3456:789a::99\""));

        // IPv6 local/link-local/multicast bypass guards emitted in all chains
        assert!(script.contains("ip6 daddr { ::1, fe80::/10, ff00::/8 } return"));
        assert!(script.contains("ip6 saddr { ::1, fe80::/10, ff00::/8 } return"));
    }

    #[test]
    fn test_build_limit_nft_script_tc_skip_flags_and_fallback() {
        let lan = LanInfo::new(
            "br-lan".to_string(),
            "192.168.1.1".to_string(),
            vec!["br-lan".to_string()],
            vec!["192.168.1.0/24".to_string()],
        );
        let rules = vec![
            json!({
                "ip": "192.168.1.50",
                "ipv6": ["2001:db8:1::50"],
                "up_mbps": 2.0,
                "down_mbps": 4.0,
                "ct_limit": 200,
                "enabled": true,
            }),
            json!({
                "ip": "192.168.1.1",
                "up_mbps": 1.0,
                "down_mbps": 1.0,
                "enabled": true,
            }),
            json!({
                "ip": "192.168.1.60",
                "up_mbps": 0,
                "down_mbps": 0,
                "ct_limit": 100,
                "enabled": true,
            }),
            json!({
                "ip": "192.168.1.70",
                "up_mbps": 5.0,
                "down_mbps": 5.0,
                "enabled": false,
            }),
        ];
        let mut capped = BTreeSet::new();
        capped.insert("192.168.1.50".to_string());

        // collect_active_device_limit_specs keeps active dual-stack device, skips router/disabled/ct-only.
        let specs = collect_active_device_limit_specs(&rules, &lan, 1_767_000_000);
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].ip, "192.168.1.50");
        assert_eq!(specs[0].ipv6_addrs, vec!["2001:db8:1::50".to_string()]);
        assert_eq!(specs[0].up_kbps, 2000);
        assert_eq!(specs[0].down_kbps, 4000);

        let nft_path = Path::new("/tmp/92-zora-limit.nft");

        // Case 1: Scheme B TC active on both uplink and downlink.
        let (maybe_tc, _) = build_limit_nft_script(
            &rules,
            &lan,
            1_767_000_000,
            &capped,
            nft_path,
            TcSkipFlags {
                skip_fwd_up: true,
                skip_down: true,
            },
        );
        let tc_script = maybe_tc.expect("script kept for limit_in upload guard + ctcap");
        let fwd_block = tc_script
            .split("chain limit_fwd {")
            .nth(1)
            .and_then(|s| s.split("chain limit_in {").next())
            .unwrap();
        let in_block = tc_script
            .split("chain limit_in {")
            .nth(1)
            .and_then(|s| s.split("chain limit_out {").next())
            .unwrap();
        let out_block = tc_script.split("chain limit_out {").nth(1).unwrap();

        // limit_fwd omits zora-lim:up: and zora-lim:dn:, keeps zora-ctcap:.
        assert!(!fwd_block.contains("zora-lim:up:"));
        assert!(!fwd_block.contains("zora-lim:dn:"));
        assert!(fwd_block.contains("zora-ctcap:192.168.1.50"));
        assert!(fwd_block.contains("zora-ctcap:2001:db8:1::50"));

        // limit_out omits zora-lim:dn:.
        assert!(!out_block.contains("zora-lim:dn:"));

        // limit_in keeps zora-lim:up: (honk TPROXY upload guard) AND zora-ctcap:.
        assert!(in_block.contains("zora-lim:up:192.168.1.50"));
        assert!(in_block.contains("zora-lim:up:2001:db8:1::50"));
        assert!(in_block.contains("250000 bytes/second burst 37500 bytes"));
        assert!(in_block.contains("zora-ctcap:192.168.1.50"));
        assert!(in_block.contains("zora-ctcap:2001:db8:1::50"));

        // Case 2: Fallback mode (skip_fwd_up: false, skip_down: false) emits all rules in bytes/second.
        let (maybe_fb, _) = build_limit_nft_script(
            &rules,
            &lan,
            1_767_000_000,
            &capped,
            nft_path,
            TcSkipFlags::default(),
        );
        let fb_script = maybe_fb.expect("fallback script must be generated");
        let fb_fwd = fb_script
            .split("chain limit_fwd {")
            .nth(1)
            .and_then(|s| s.split("chain limit_in {").next())
            .unwrap();
        let fb_out = fb_script.split("chain limit_out {").nth(1).unwrap();
        assert!(fb_fwd.contains("250000 bytes/second burst 37500 bytes counter drop comment \"zora-lim:up:192.168.1.50\""));
        assert!(fb_fwd.contains("500000 bytes/second burst 75000 bytes counter drop comment \"zora-lim:dn:192.168.1.50\""));
        assert!(fb_out.contains("500000 bytes/second burst 75000 bytes counter drop comment \"zora-lim:dn:192.168.1.50\""));

        // Case 3: Downlink-only rule with TC downlink active and no ct_limit produces no nft script.
        let dn_only = vec![json!({
            "ip": "192.168.1.80",
            "up_mbps": 0.0,
            "down_mbps": 10.0,
            "enabled": true,
        })];
        let (maybe_none, cnt) = build_limit_nft_script(
            &dn_only,
            &lan,
            1_767_000_000,
            &BTreeSet::new(),
            nft_path,
            TcSkipFlags {
                skip_fwd_up: false,
                skip_down: true,
            },
        );
        assert!(maybe_none.is_none());
        assert_eq!(cnt, 0);
    }

    #[tokio::test]
    async fn test_build_zora_tag_ruleset_emits_ipv6_dscp_appblock_and_game_qos() {
        let td = TestDir::new("zora-tag-ipv6");
        let d = build_dispatcher(&td, false).await;

        // Seed trusted proxy (both IPv4 and IPv6), apps with static v4+v6 sigs, and learned v4+v6 app_ips.
        write_json_atomic(
            &td.state_dir().join("trusted_proxies.json"),
            &json!({"192.168.1.2": true, "fd00::2": true}),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("apps.json"),
            &json!({
                "apps": [
                    {
                        "id": 9,
                        "name": "Zoom",
                        "class": "video",
                        "sigs": [
                            { "ip": "170.114.0.0/16" },
                            { "ip": "2620:123:2000::/48" }
                        ]
                    },
                    {
                        "id": 11,
                        "name": "TikTok",
                        "class": "social"
                    }
                ]
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("app_ips.json"),
            &json!({
                "Zoom": ["2620:123:2001::10", "2620:123:2001::11"],
                "TikTok": ["161.117.0.1", "2606:4700:10::1"]
            }),
            0o644,
        )
        .unwrap();

        // App-wide DSCP EF for Zoom (should emit both v4 and v6 DSCP rules),
        // device-scoped IPv6 block for TikTok, and reject blocking trusted IPv6 proxy.
        assert_eq!(
            d.rpc_qosadd(&json!({"ip": "fd00::2", "app": "TikTok", "dscp": "block"}))
                .await["success"],
            false
        );
        assert_eq!(
            d.rpc_qosadd(&json!({"app": "Zoom", "dscp": "ef"}))
                .await["success"],
            true
        );
        assert_eq!(
            d.rpc_qosadd(&json!({"ip": "2001:db8:1::60", "app": "TikTok", "dscp": "block"}))
                .await["success"],
            true
        );
        assert_eq!(
            d.rpc_qosadd(&json!({"ip": "2001:db8:1::61", "app": "Zoom", "dscp": "af41"}))
                .await["success"],
            true
        );

        // Configure Game QoS with both IPv4 and IPv6 gaming devices.
        let game_res = d
            .rpc_gameqosset(&json!({
                "enabled": true,
                "devices": [
                    {"ip": "192.168.1.70", "mode": "ports", "extra_ports": "udp:3074"},
                    {"ip": "2001:db8:1::70", "mode": "or", "max_len": 512, "extra_ports": "udp:3074 | tcp:8080-8090"}
                ]
            }))
            .await;
        assert_eq!(game_res["success"], true, "gameqosset failed: {game_res}");

        let (script, game_rules, dscp_cnt, block_cnt) = d.build_zora_tag_ruleset(None);
        assert!(dscp_cnt >= 3, "expected v4 + v6 + device v6 DSCP rules, got {dscp_cnt}");
        assert!(block_cnt >= 2, "expected forward + reverse IPv6 app-block rules, got {block_cnt}");
        assert!(
            game_rules.iter().any(|r| r.contains("ip6 saddr 2001:db8:1::70")),
            "expected IPv6 game rule in game_rules: {game_rules:?}"
        );

        // 1) IPv6 sets with `type ipv6_addr` + `flags interval` alongside IPv4 sets.
        assert!(script.contains("set s_a9 {\n\t\ttype ipv4_addr\n\t\tflags interval"));
        assert!(script.contains("set s_a9_v6 {\n\t\ttype ipv6_addr\n\t\tflags interval"));
        assert!(script.contains("2620:123:2000::/48"));
        assert!(script.contains("2620:123:2001::10/127"));
        assert!(script.contains("set s_a11_v6 {\n\t\ttype ipv6_addr\n\t\tflags interval"));
        assert!(script.contains("2606:4700:10::1"));

        // 2) Trusted proxy IPv6 bypass + IPv6 device-scoped App-Block in `chain pre`.
        assert!(script.contains("ip6 saddr fd00::2 return"));
        assert!(script.contains("ip6 daddr fd00::2 return"));
        assert!(script.contains("ip6 saddr 2001:db8:1::60 ip6 daddr @s_a11_v6 counter drop comment \"block:TikTok@2001:db8:1::60\""));
        assert!(script.contains("ip6 saddr @s_a11_v6 ip6 daddr 2001:db8:1::60 counter drop comment \"block:TikTok@2001:db8:1::60\""));

        // 3) Baseline `ip6 dscp set cs0` wash precedes IPv6 Game QoS and AppID DSCP rules.
        let wash_pos = script
            .find("ip6 dscp set cs0")
            .expect("ip6 dscp set cs0 wash missing");
        let app_v6_pos = script
            .find("ip6 daddr @s_a9_v6 ip6 dscp set ef counter comment \"qos:Zoom\"")
            .expect("IPv6 app-wide DSCP rule missing");
        let dev_v6_pos = script
            .find("ip6 saddr 2001:db8:1::61 ip6 daddr @s_a9_v6 ip6 dscp set af41 counter comment \"qos:Zoom@2001:db8:1::61\"")
            .expect("IPv6 device-scoped DSCP rule missing");
        let game_v6_pos = script
            .find("ip6 saddr 2001:db8:1::70 meta l4proto udp meta length < 512 ip6 dscp set ef")
            .expect("IPv6 Game QoS small-packet branch missing");
        assert!(script.contains("ip6 saddr 2001:db8:1::70 meta l4proto udp udp dport 3074 ip6 dscp set ef"));
        assert!(script.contains("ip6 saddr 2001:db8:1::70 meta l4proto tcp tcp dport 8080-8090 ip6 dscp set ef"));
        assert!(wash_pos < game_v6_pos, "ip6 dscp wash must precede Game QoS");
        assert!(wash_pos < app_v6_pos, "ip6 dscp wash must precede AppID DSCP");
        assert!(wash_pos < dev_v6_pos, "ip6 dscp wash must precede device IPv6 DSCP");
    }

    #[test]
    fn test_parse_zora_limit_up_drop_bytes_and_deltas() {
        let nft_out = r#"
table inet zora_limit {
	chain limit_fwd {
		type filter hook forward priority filter - 2; policy accept;
		ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, 255.255.255.255 } return
		ip saddr 192.168.1.91 limit rate over 250000 bytes/second burst 37500 bytes counter packets 1000 bytes 1500000 drop comment "zora-lim:up:192.168.1.91"
		ip daddr 192.168.1.91 limit rate over 500000 bytes/second burst 75000 bytes counter packets 500 bytes 750000 drop comment "zora-lim:dn:192.168.1.91"
		ip saddr 192.168.1.91 ct state new counter packets 12 bytes 720 drop comment "zora-ctcap:192.168.1.91"
		ip6 saddr 2001:db8:0:0::91 limit rate over 250000 bytes/second burst 37500 bytes counter packets 40 bytes 60000 drop comment "zora-lim:up:2001:db8:0:0::91"
	}

	chain limit_in {
		type filter hook input priority filter - 2; policy accept;
		iifname "br-lan" ip saddr 192.168.1.91 ip daddr != 192.168.1.5 limit rate over 250000 bytes/second burst 37500 bytes counter packets 20 bytes 30000 drop comment "zora-lim:up:192.168.1.91"
	}
}
"#;
        let parsed = parse_zora_limit_up_drop_bytes(nft_out);
        // Sums limit_fwd (1_500_000) + limit_in (30_000), ignoring zora-lim:dn and zora-ctcap.
        assert_eq!(parsed.get("192.168.1.91"), Some(&1_530_000));
        // IPv6 address normalized via LanInfo::normalize_ip.
        assert_eq!(parsed.get("2001:db8::91"), Some(&60_000));
        assert_eq!(parsed.len(), 2);

        // Delta tracking: cold baseline -> monotonic growth -> counter reset on table reload -> new IP.
        let mut prev: Option<HashMap<String, u64>> = None;
        let d0 = compute_nft_up_drop_deltas(&mut prev, &parsed);
        assert!(d0.is_empty(), "first sight must only record baseline");

        let mut cur1 = HashMap::new();
        cur1.insert("192.168.1.91".to_string(), 2_030_000);
        cur1.insert("2001:db8::91".to_string(), 60_000);
        let d1 = compute_nft_up_drop_deltas(&mut prev, &cur1);
        assert_eq!(d1.get("192.168.1.91"), Some(&500_000));
        assert!(!d1.contains_key("2001:db8::91"));

        // Table reload resets 192.168.1.91 counter below previous value, and adds 192.168.1.92.
        let mut cur2 = HashMap::new();
        cur2.insert("192.168.1.91".to_string(), 120_000);
        cur2.insert("192.168.1.92".to_string(), 45_000);
        let d2 = compute_nft_up_drop_deltas(&mut prev, &cur2);
        assert_eq!(d2.get("192.168.1.91"), Some(&120_000));
        assert_eq!(d2.get("192.168.1.92"), Some(&45_000));
    }
}
