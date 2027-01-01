//! Strictly read-only M2 Policy, QoS, Groups, Schedules, Ports, and Access Control RPCs
//! (`impl ZoraDispatcher` methods) with 1:1 v3 Lua parity.
//!
//! STRICT INVARIANT: No method in this module ever writes to `/etc/zora/*`, `/tmp/zora-*`,
//! `nftables`, `uci`, `dnsmasq`, or `honk`.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

use crate::honk::{
    extract_cmdline_flag_value, parse_yaml_scalar, singbox_config_candidates, ProxyEngineInfo,
};
use crate::rpc::{parse_cake_qdisc, val_u64, ZoraDispatcher};
use crate::schedule::{insert_sched_mode_fields, rule_days, rule_mode, sched_rule_active};
use crate::state::{
    clean_geo_ip, de_opt_bool, de_opt_u64_lenient, de_string_or_default, detect_wan_dev,
    normalize_mac, now_unix_secs, pid_alive, proc_find_pid_by_cmdline, proc_matches_name,
    read_dhcp_leases, read_json_typed, read_string_bounded, read_trimmed, read_uci_static_hosts,
    scan_procs, DhcpLease, MaybeObj, StaticHostEntry,
};

const CMD_TIMEOUT: Duration = Duration::from_millis(1500);
const MAX_CONNTRACK_BYTES: usize = 4 * 1024 * 1024;
const MAX_MARKED_FLOWS: usize = 30;
const MAX_POLICY_PORTS: usize = 16;

const PORT_PRESETS: &[(&str, &str, &str, &str)] = &[
    (
        "iot",
        "tcp/23 tcp/445 tcp/3389 tcp/8080",
        "forward",
        "Block common IoT telnet/SMB/RDP/HTTP-alt ports",
    ),
    (
        "smb",
        "tcp/445 tcp/139",
        "forward",
        "Block SMB/NetBIOS file sharing ports",
    ),
    (
        "remote",
        "tcp/22 tcp/3389 tcp/5900",
        "forward",
        "Block remote desktop and SSH ports",
    ),
    (
        "router_admin",
        "tcp/22 tcp/80 tcp/443 tcp/8622 tcp/9530 tcp/1443",
        "input",
        "Block router admin ports (SSH/LuCI/Panel/Proxy)",
    ),
];

impl ZoraDispatcher {
    // =========================================================================
    // 1. grouplist
    // =========================================================================
    pub(crate) fn rpc_grouplist(&self) -> Value {
        self.build_grouplist_at(now_unix_secs() as i64)
    }

    pub(crate) fn build_grouplist_at(&self, now_ts: i64) -> Value {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("groups.json"));
        let sched_doc = self
            .cache
            .load_object_or_empty(&self.state_path("schedule.json"));
        let sched_rules: Vec<Value> = sched_doc
            .get("rules")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let pol_map = self.load_curfew_policies_map();
        let (leases, statics) = self.load_lease_and_static_maps();
        let now_u64 = now_ts.max(0) as u64;
        let mut out = Vec::new();

        if let Some(groups) = doc.get("groups").and_then(Value::as_array) {
            for grp in groups {
                let Some(obj) = grp.as_object() else {
                    continue;
                };
                let macs: Vec<String> = obj
                    .get("macs")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();

                let mut mac_norm_set: HashSet<String> = HashSet::with_capacity(macs.len());
                let mut members = Vec::with_capacity(macs.len());
                for mac in &macs {
                    let key = normalize_mac(mac).unwrap_or_else(|| mac.to_ascii_lowercase());
                    mac_norm_set.insert(key.clone());
                    let lease = leases.get(&key);
                    let stat = statics.get(&key);
                    let host = stat
                        .and_then(|s| non_empty(&s.host))
                        .or_else(|| lease.and_then(|l| non_empty(&l.host)));
                    let ip = lease
                        .and_then(|l| non_empty(&l.ip))
                        .or_else(|| stat.and_then(|s| non_empty(&s.ip)));

                    let mut member = Map::new();
                    member.insert("mac".to_string(), Value::String(mac.clone()));
                    if let Some(h) = host {
                        member.insert("host".to_string(), Value::String(h.to_string()));
                    }
                    if let Some(addr) = ip {
                        member.insert("ip".to_string(), Value::String(addr.to_string()));
                    }
                    members.push(Value::Object(member));
                }

                let schedules = obj
                    .get("schedules")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let policy = normalize_policy(obj.get("policy"), "wan_only");

                let preset = crate::rpc_write_firewall::sanitize_group_preset(obj.get("preset"));
                let allow_dests =
                    crate::rpc_write_firewall::parse_group_allow_dests_lenient(obj.get("allow_dests"));
                let soft_limit =
                    crate::rpc_write_firewall::parse_group_soft_limit_lenient(obj.get("soft_limit"));
                let blocked_apps = crate::rpc_write_firewall::parse_group_blocked_apps_lenient(
                    obj.get("blocked_apps"),
                );
                let app_block_mode =
                    crate::rpc_write_firewall::parse_group_app_block_mode_lenient(
                        obj.get("app_block_mode"),
                    );
                let lan_isolate_mode =
                    crate::rpc_write_firewall::parse_group_lan_isolate_mode_lenient(
                        obj.get("lan_isolate_mode"),
                    );
                let auto_enroll_unknown = obj
                    .get("auto_enroll_unknown")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let mut auto_enrolled_seen = HashSet::new();
                let auto_enrolled_macs: Vec<String> = obj
                    .get("auto_enrolled_macs")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .filter_map(normalize_mac)
                            .filter(|m| mac_norm_set.contains(m) && auto_enrolled_seen.insert(m.clone()))
                            .collect()
                    })
                    .unwrap_or_default();
                let auto_enrolled_count = auto_enrolled_macs.len();

                let raw_snooze = val_u64_opt(obj.get("curfew_snooze_until")).unwrap_or(0);
                let (curfew_snooze_until, snooze_remaining_min) = if raw_snooze > now_u64 {
                    (raw_snooze, (raw_snooze - now_u64).div_ceil(60))
                } else {
                    (0, 0)
                };

                let schedule_active = self.group_schedule_active_now(grp, &sched_rules, now_ts);
                let schedule_block_active =
                    self.group_schedule_block_active_now(grp, &sched_rules, now_ts);
                let policy_block_active =
                    self.group_policy_block_active_now(grp, &pol_map, &sched_rules, now_ts);
                let eff_scope = self.group_effective_block_scope(grp, &sched_rules, now_ts);
                let eff_soft_limit = self.group_effective_soft_limit(grp, &sched_rules, now_ts);
                let eff_blocked_apps = self.group_effective_blocked_apps(grp, &sched_rules, now_ts);
                let eff_lan_isolate = self.group_effective_lan_isolate(grp, &sched_rules, now_ts);
                let soft_limit_active = eff_soft_limit.is_some();
                let app_block_active = !eff_blocked_apps.is_empty();
                let lan_isolate_active = eff_lan_isolate;
                let block_mode =
                    crate::rpc_write_firewall::parse_group_block_mode_lenient(obj.get("block_mode"));
                let policy_ids =
                    crate::schedule::parse_id_list_opt(obj.get("policy_ids")).unwrap_or_default();
                let bound_policies: Vec<Value> = policy_ids
                    .iter()
                    .filter_map(|pid| {
                        pol_map
                            .get(pid)
                            .map(|p| json!({ "id": pid, "name": p.name }))
                    })
                    .collect();
                let mut sched_name_by_id: HashMap<u64, String> = HashMap::new();
                for sr in &sched_rules {
                    if let Some(sid) = sr.get("id").and_then(|v| v.as_u64()) {
                        let nm = sr.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                        sched_name_by_id.insert(sid, nm);
                    }
                }
                let snoozed_now = now_u64 < curfew_snooze_until;
                let rules_pub: Vec<Value> = crate::schedule::parse_group_rules_lenient(obj.get("rules"))
                    .into_iter()
                    .filter(|r| !r.is_expired_at(now_ts))
                    .map(|r| {
                        let pol_name = pol_map.get(&r.policy_id).map(|p| p.name.clone()).unwrap_or_default();
                        let pol_block = pol_map.get(&r.policy_id).is_some_and(|p| p.block);
                        let sched_name = if r.when == "schedule" {
                            sched_name_by_id.get(&r.schedule_id).cloned().unwrap_or_default()
                        } else {
                            String::new()
                        };
                        let active = !snoozed_now && r.is_active_at(&sched_rules, now_ts);
                        let rem_min = if r.when == "timed" && r.until > now_u64 {
                            (r.until - now_u64).div_ceil(60)
                        } else {
                            0
                        };
                        json!({
                            "id": r.id,
                            "policy_id": r.policy_id,
                            "policy_name": pol_name,
                            "policy_block": pol_block,
                            "when": r.when,
                            "schedule_id": r.schedule_id,
                            "schedule_name": sched_name,
                            "until": r.until,
                            "remaining_min": rem_min,
                            "active": active,
                        })
                    })
                    .collect();

                let mut item = Map::new();
                if let Some(id) = obj.get("id").filter(|v| !v.is_null()) {
                    item.insert("id".to_string(), id.clone());
                }
                if let Some(name) = obj.get("name").filter(|v| !v.is_null()) {
                    item.insert("name".to_string(), name.clone());
                }
                let count = macs.len();
                item.insert("macs".to_string(), json!(macs));
                item.insert("members".to_string(), Value::Array(members));
                item.insert("count".to_string(), json!(count));
                item.insert("rules".to_string(), Value::Array(rules_pub));
                item.insert("schedules".to_string(), Value::Array(schedules));
                item.insert("policy_ids".to_string(), json!(policy_ids));
                item.insert("bound_policies".to_string(), Value::Array(bound_policies));
                item.insert("policy".to_string(), policy);
                item.insert("preset".to_string(), Value::String(preset.to_string()));
                item.insert("block_mode".to_string(), Value::String(block_mode.to_string()));
                item.insert(
                    "policy_block_active".to_string(),
                    Value::Bool(policy_block_active),
                );
                item.insert("allow_dests".to_string(), json!(allow_dests));
                item.insert("soft_limit".to_string(), soft_limit.to_json());
                item.insert("blocked_apps".to_string(), json!(blocked_apps));
                item.insert(
                    "app_block_mode".to_string(),
                    Value::String(app_block_mode.to_string()),
                );
                item.insert(
                    "lan_isolate_mode".to_string(),
                    Value::String(lan_isolate_mode.to_string()),
                );
                item.insert(
                    "auto_enroll_unknown".to_string(),
                    Value::Bool(auto_enroll_unknown),
                );
                item.insert(
                    "auto_enrolled_count".to_string(),
                    json!(auto_enrolled_count),
                );
                item.insert("auto_enrolled_macs".to_string(), json!(auto_enrolled_macs));
                item.insert(
                    "curfew_snooze_until".to_string(),
                    json!(curfew_snooze_until),
                );
                item.insert(
                    "snooze_remaining_min".to_string(),
                    json!(snooze_remaining_min),
                );
                item.insert("schedule_active".to_string(), Value::Bool(schedule_active));
                item.insert(
                    "schedule_block_active".to_string(),
                    Value::Bool(schedule_block_active),
                );
                item.insert(
                    "effective_block_scope".to_string(),
                    Value::String(eff_scope.to_string()),
                );
                item.insert(
                    "effective_soft_limit".to_string(),
                    match eff_soft_limit {
                        Some((up, down, ct)) => json!({
                            "up_mbps": up,
                            "down_mbps": down,
                            "ct_limit": ct,
                        }),
                        None => Value::Null,
                    },
                );
                item.insert(
                    "effective_blocked_apps".to_string(),
                    json!(eff_blocked_apps),
                );
                item.insert(
                    "effective_lan_isolate".to_string(),
                    Value::Bool(eff_lan_isolate),
                );
                item.insert(
                    "soft_limit_active".to_string(),
                    Value::Bool(soft_limit_active),
                );
                item.insert(
                    "app_block_active".to_string(),
                    Value::Bool(app_block_active),
                );
                item.insert(
                    "lan_isolate_active".to_string(),
                    Value::Bool(lan_isolate_active),
                );
                out.push(Value::Object(item));
            }
        }

        json!({
            "success": true,
            "running": true,
            "groups": out,
        })
    }

    // =========================================================================
    // 2. policylist + schedlist
    // =========================================================================
    pub(crate) fn rpc_policylist(&self) -> Value {
        let doc = crate::write_util::read_json_object_fresh(&self.state_path("curfew_policies.json"));
        let raw_policies = doc
            .get("policies")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        json!({
            "success": true,
            "running": true,
            "policies": self.build_curfew_public_policies(&raw_policies),
        })
    }

    pub(crate) fn rpc_schedlist(&self) -> Value {
        self.build_schedlist_at(now_unix_secs() as i64)
    }

    fn build_schedlist_at(&self, now_ts: i64) -> Value {
        let sched_doc = self
            .cache
            .load_object_or_empty(&self.state_path("schedule.json"));
        let groups_doc = self
            .cache
            .load_object_or_empty(&self.state_path("groups.json"));

        let mut bound_by_sid: HashMap<String, Vec<String>> = HashMap::new();
        let pol_map = self.load_curfew_policies_map();
        if let Some(groups) = groups_doc.get("groups").and_then(Value::as_array) {
            for grp in groups {
                let Some(obj) = grp.as_object() else {
                    continue;
                };
                let gname = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let mut seen_s = HashSet::new();
                for rule in crate::schedule::parse_group_rules_lenient(grp.get("rules")) {
                    if rule.when == "schedule" && rule.schedule_id > 0 {
                        let k = rule.schedule_id.to_string();
                        if seen_s.insert(k.clone()) && !gname.is_empty() {
                            bound_by_sid.entry(k).or_default().push(gname.clone());
                        }
                    }
                }
                if let Some(sids) = obj.get("schedules").and_then(Value::as_array) {
                    for sid in sids {
                        let Some(k) = norm_sched_id_key(sid) else {
                            continue;
                        };
                        if seen_s.insert(k.clone()) {
                            let entry = bound_by_sid.entry(k).or_default();
                            if !gname.is_empty() {
                                entry.push(gname.clone());
                            }
                        }
                    }
                }
            }
        }

        let mut out = Vec::new();
        if let Some(rules) = sched_doc.get("rules").and_then(Value::as_array) {
            for rule in rules {
                let Some(obj) = rule.as_object() else {
                    continue;
                };
                let mac = obj
                    .get("mac")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                let is_template = mac.is_none();
                let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                let active = sched_rule_active(rule, now_ts);
                let rk = obj.get("id").and_then(norm_sched_id_key).unwrap_or_default();
                let bound_groups = bound_by_sid.get(&rk).cloned().unwrap_or_default();

                let mut item = Map::new();
                if let Some(id) = obj.get("id").filter(|v| !v.is_null()) {
                    item.insert("id".to_string(), id.clone());
                }
                if let Some(m) = mac {
                    item.insert("mac".to_string(), Value::String(m.to_string()));
                }
                if let Some(name) = obj.get("name").filter(|v| !v.is_null()) {
                    item.insert("name".to_string(), name.clone());
                }
                if rule_mode(rule) == "weekly" {
                    item.insert("days".to_string(), json!(rule_days(rule)));
                }
                if let Some(sv) = obj.get("start").filter(|v| !v.is_null()) {
                    item.insert("start".to_string(), sv.clone());
                }
                if let Some(ev) = obj.get("stop").filter(|v| !v.is_null()) {
                    item.insert("stop".to_string(), ev.clone());
                }
                item.insert("enabled".to_string(), Value::Bool(enabled));
                item.insert("active".to_string(), Value::Bool(active));
                item.insert("is_template".to_string(), Value::Bool(is_template));
                item.insert("bound_groups".to_string(), json!(bound_groups));
                let pids = crate::schedule::parse_id_list_opt(rule.get("policy_ids"))
                    .unwrap_or_default();
                let pnames: Vec<String> = pids
                    .iter()
                    .filter_map(|pid| pol_map.get(pid).map(|p| p.name.clone()))
                    .collect();
                item.insert("policy_ids".to_string(), json!(pids));
                item.insert("policy_names".to_string(), json!(pnames));
                item.insert(
                    "actions".to_string(),
                    crate::schedule::parse_schedule_actions_lenient(rule.get("actions")).to_json(),
                );
                insert_sched_mode_fields(&mut item, rule, now_ts);
                out.push(Value::Object(item));
            }
        }

        json!({
            "success": true,
            "running": true,
            "rules": out,
        })
    }

    // =========================================================================
    // 3. portlist
    // =========================================================================
    pub(crate) fn rpc_portlist(&self) -> Value {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("ports.json"));
        let leases = self.load_lease_map();
        let mut out = Vec::new();

        if let Some(rules) = doc.get("rules").and_then(Value::as_array) {
            for rule in rules {
                let Some(obj) = rule.as_object() else {
                    continue;
                };
                let mac_raw = obj.get("mac").and_then(Value::as_str).unwrap_or("");
                let mac_key =
                    normalize_mac(mac_raw).unwrap_or_else(|| mac_raw.to_ascii_lowercase());
                let host = leases.get(&mac_key).and_then(|l| non_empty(&l.host));
                let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);

                let mut item = Map::new();
                if let Some(id) = obj.get("id").filter(|v| !v.is_null()) {
                    item.insert("id".to_string(), id.clone());
                }
                if let Some(mac) = obj.get("mac").filter(|v| !v.is_null()) {
                    item.insert("mac".to_string(), mac.clone());
                }
                if let Some(proto) = obj.get("proto").filter(|v| !v.is_null()) {
                    item.insert("proto".to_string(), proto.clone());
                }
                if let Some(port) = obj.get("port").filter(|v| !v.is_null()) {
                    item.insert("port".to_string(), port.clone());
                }
                let direction = crate::rpc_write_firewall::parse_strict_direction(obj.get("direction"))
                    .unwrap_or("forward");
                item.insert(
                    "direction".to_string(),
                    Value::String(direction.to_string()),
                );
                if let Some(note) = obj.get("note").filter(|v| !v.is_null()) {
                    item.insert("note".to_string(), note.clone());
                }
                item.insert("enabled".to_string(), Value::Bool(enabled));
                if let Some(h) = host {
                    item.insert("host".to_string(), Value::String(h.to_string()));
                }
                out.push(Value::Object(item));
            }
        }

        let count = out.len();
        json!({
            "success": true,
            "running": true,
            "rules": out,
            "count": count,
        })
    }

    // =========================================================================
    // 4. portpresets
    // =========================================================================
    pub(crate) fn rpc_portpresets(&self) -> Value {
        let presets: Vec<Value> = PORT_PRESETS
            .iter()
            .map(|(name, ports, direction, description)| {
                json!({
                    "name": name,
                    "ports": ports,
                    "direction": direction,
                    "description": description,
                })
            })
            .collect();
        json!({
            "success": true,
            "running": true,
            "presets": presets,
        })
    }

    // =========================================================================
    // 5. qoslist
    // =========================================================================
    pub(crate) fn rpc_qoslist(&self) -> Value {
        self.build_qoslist_at(now_unix_secs() as i64)
    }

    fn build_qoslist_at(&self, now_ts: i64) -> Value {
        let qos_doc = self
            .cache
            .load_object_or_empty(&self.state_path("app_qos.json"));
        let app_ips_doc = self
            .cache
            .load_object_or_empty(&self.state_path("app_ips.json"));

        let mut out = Vec::new();
        if let Some(rules) = qos_doc.get("rules").and_then(Value::as_array) {
            for rule in rules {
                let Some(obj) = rule.as_object() else {
                    continue;
                };
                let action = obj
                    .get("action")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("dscp");
                let is_blk = action == "block";
                let app = obj.get("app").and_then(Value::as_str).unwrap_or("");
                let ips = if app.is_empty() {
                    0usize
                } else {
                    match app_ips_doc.get(app) {
                        Some(Value::Array(arr)) => arr.len(),
                        Some(Value::Object(map)) => map.len(),
                        _ => 0,
                    }
                };

                let raw_sched = obj.get("schedule").filter(|v| !v.is_null());
                let norm_sched = if is_blk {
                    raw_sched.and_then(normalize_qos_schedule)
                } else {
                    None
                };
                let schedule_str = norm_sched
                    .as_ref()
                    .map(format_qos_schedule)
                    .unwrap_or_default();
                let active_now = if !is_blk {
                    true
                } else {
                    match norm_sched.as_ref() {
                        Some(s) => is_qos_schedule_active_at(s, now_ts),
                        None => true,
                    }
                };

                let mut item = Map::new();
                if let Some(id) = obj.get("id").filter(|v| !v.is_null()) {
                    item.insert("id".to_string(), id.clone());
                }
                if let Some(ip) = obj.get("ip").filter(|v| !v.is_null()) {
                    item.insert("ip".to_string(), ip.clone());
                }
                if let Some(app_v) = obj.get("app").filter(|v| !v.is_null()) {
                    item.insert("app".to_string(), app_v.clone());
                }
                if let Some(dscp) = (!is_blk)
                    .then(|| obj.get("dscp"))
                    .flatten()
                    .filter(|v| !v.is_null())
                {
                    item.insert("dscp".to_string(), dscp.clone());
                }
                item.insert("action".to_string(), Value::String(action.to_string()));
                if let Some(sv) = raw_sched.filter(|_| is_blk) {
                    item.insert("schedule".to_string(), sv.clone());
                }
                item.insert("schedule_str".to_string(), Value::String(schedule_str));
                item.insert("active_now".to_string(), Value::Bool(active_now));
                item.insert("ips".to_string(), json!(ips));
                out.push(Value::Object(item));
            }
        }

        json!({
            "success": true,
            "running": true,
            "rules": out,
            "levels": qos_levels_json(),
        })
    }

    // =========================================================================
    // 6. gameqosget
    // =========================================================================
    pub(crate) async fn rpc_gameqosget(&self) -> Value {
        let cfg = self
            .cache
            .load_object_or_empty(&self.state_path("gameqos.json"));
        let enabled = cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        let interval = val_u64_opt(cfg.get("interval")).unwrap_or(10);
        let extra_ports = cfg
            .get("extra_ports")
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or_else(|| json!([]));
        let cfg_mode = cfg.get("mode").and_then(Value::as_str);
        let cfg_max_len = val_u64_opt(cfg.get("max_len"));

        let mut out_devs = Vec::new();
        if let Some(devs) = cfg.get("devices").and_then(Value::as_array) {
            for d in devs {
                let Some(obj) = d.as_object() else {
                    continue;
                };
                let dev_mode = obj
                    .get("mode")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                let mode = dev_mode
                    .and_then(normalize_game_mode)
                    .or_else(|| cfg_mode.and_then(normalize_game_mode))
                    .unwrap_or("or");
                let max_len = val_u64_opt(obj.get("max_len"))
                    .or(cfg_max_len)
                    .unwrap_or(512);
                let dscp = obj
                    .get("dscp")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| matches!(s.as_str(), "ef" | "cs4" | "af41" | "cs0" | "cs1"))
                    .unwrap_or_else(|| "ef".to_string());
                let raw_ep = obj
                    .get("extra_ports")
                    .filter(|v| !v.is_null())
                    .or_else(|| {
                        (dscp == "ef")
                            .then(|| cfg.get("extra_ports").filter(|v| !v.is_null()))
                            .flatten()
                    });
                let ep_str = format_game_extra_ports(raw_ep);

                let mut item = Map::new();
                if let Some(ip) = obj.get("ip").filter(|v| !v.is_null()) {
                    item.insert("ip".to_string(), ip.clone());
                }
                if let Some(name) = obj.get("name").filter(|v| !v.is_null()) {
                    item.insert("name".to_string(), name.clone());
                }
                item.insert("dscp".to_string(), Value::String(dscp));
                if let Some(note) = obj
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    item.insert("note".to_string(), Value::String(note.to_string()));
                }
                item.insert("mode".to_string(), Value::String(mode.to_string()));
                item.insert("max_len".to_string(), json!(max_len));
                item.insert("extra_ports".to_string(), Value::String(ep_str));
                out_devs.push(Value::Object(item));
            }
        }

        let hits: Map<String, Value> = if self.cfg.run_nft_selfcheck {
            let raw = run_cmd_bounded(
                "nft",
                &["list", "chain", "inet", "zora_tag", "post"],
                CMD_TIMEOUT,
            )
            .await;
            parse_gameqos_nft_hits(&raw)
                .into_iter()
                .map(|(k, v)| (k, json!(v)))
                .collect()
        } else {
            Map::new()
        };

        json!({
            "success": true,
            "running": true,
            "enabled": enabled,
            "devices": out_devs,
            "extra_ports": extra_ports,
            "interval": interval,
            "hits": Value::Object(hits),
        })
    }

    // =========================================================================
    // 7. tagview
    // =========================================================================
    pub(crate) async fn rpc_tagview(&self) -> Value {
        let (rules, classes, qos_engine, qdisc, diffserv, dscp_aware) = if self.cfg.run_nft_selfcheck {
            let wan_dev = detect_wan_dev();
            let tc_class_args = ["-s", "class", "show", "dev", wan_dev.as_str()];
            let tc_qdisc_args = ["-s", "qdisc", "show", "dev", wan_dev.as_str()];
            let (nft_raw, tc_class_raw, tc_qdisc_raw) = tokio::join!(
                run_cmd_bounded("nft", &["list", "table", "inet", "zora_tag"], CMD_TIMEOUT),
                run_cmd_bounded("tc", &tc_class_args, CMD_TIMEOUT),
                run_cmd_bounded("tc", &tc_qdisc_args, CMD_TIMEOUT),
            );
            let (cls, eng, qd, ds, aware) =
                parse_tagview_qos_queues(&tc_qdisc_raw, &tc_class_raw);
            (parse_tagview_nft_rules(&nft_raw), cls, eng, qd, ds, aware)
        } else {
            (Vec::new(), Vec::new(), "none", "none", String::new(), false)
        };

        let lan_info = self.read_lan_info();
        let dns_ips: HashMap<String, MaybeObj<DnsIpSlim>> =
            read_json_typed(&self.tmp_path("zora-dns-ips.json")).unwrap_or_default();

        let raw_ct = read_string_bounded(&self.cfg.conntrack_path, MAX_CONNTRACK_BYTES)
            .unwrap_or_default();

        let (dscp_list, total_flows, mut marked_flows, marked_total) = parse_tagview_conntrack(
            &raw_ct,
            |ip| lan_info.is_lan_client(ip),
            |rem_ip| {
                if let Some(host) = self
                    .ebpf
                    .dns_lookup(rem_ip)
                    .map(|s| s.host)
                    .filter(|h| !h.is_empty())
                {
                    return host;
                }
                if let Some(h) = dns_ips
                    .get(rem_ip)
                    .and_then(|e| e.0.as_ref())
                    .map(|e| e.h.as_str())
                    .filter(|s| !s.is_empty())
                {
                    return h.to_string();
                }
                String::new()
            },
        );

        let marked_flows_json: Vec<Value> = marked_flows
            .drain(..)
            .map(|flow| {
                let geo_ip = clean_geo_ip(&flow.dst);
                let geo = self.geoip.short(&geo_ip);
                json!({
                    "dscp": flow.dscp,
                    "dscp_name": flow.dscp_name,
                    "proto": flow.proto,
                    "src": flow.src,
                    "dst": flow.dst,
                    "dport": flow.dport,
                    "domain": flow.domain,
                    "bytes": flow.bytes,
                    "geo": geo,
                })
            })
            .collect();

        json!({
            "success": true,
            "running": true,
            "rules": rules,
            "classes": classes,
            "qos_engine": qos_engine,
            "qdisc": qdisc,
            "diffserv": diffserv,
            "dscp_aware": dscp_aware,
            "dscp": dscp_list,
            "total_flows": total_flows,
            "marked_total": marked_total,
            "marked_flows": marked_flows_json,
        })
    }

    // =========================================================================
    // 8. wllist
    // =========================================================================
    pub(crate) fn rpc_wllist(&self) -> Value {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("whitelist.json"));
        let (leases, statics) = self.load_lease_and_static_maps();
        let mut out = Vec::new();

        if let Some(macs) = doc.get("macs").and_then(Value::as_array) {
            for mac_val in macs {
                let Some(mac) = mac_val.as_str() else {
                    continue;
                };
                let key = normalize_mac(mac).unwrap_or_else(|| mac.to_ascii_lowercase());
                let lease = leases.get(&key);
                let stat = statics.get(&key);
                let host = stat
                    .and_then(|s| non_empty(&s.host))
                    .or_else(|| lease.and_then(|l| non_empty(&l.host)));
                let ip = lease
                    .and_then(|l| non_empty(&l.ip))
                    .or_else(|| stat.and_then(|s| non_empty(&s.ip)));

                let mut item = Map::new();
                item.insert("mac".to_string(), Value::String(mac.to_string()));
                if let Some(h) = host {
                    item.insert("host".to_string(), Value::String(h.to_string()));
                }
                if let Some(addr) = ip {
                    item.insert("ip".to_string(), Value::String(addr.to_string()));
                }
                out.push(Value::Object(item));
            }
        }

        let count = out.len();
        json!({
            "success": true,
            "running": true,
            "macs": out,
            "count": count,
        })
    }

    // =========================================================================
    // 9. knownlist
    // =========================================================================
    pub(crate) fn rpc_knownlist(&self) -> Value {
        let known_doc = self
            .cache
            .load_object_or_empty(&self.state_path("known_devices.json"));
        let pending_doc = self
            .cache
            .load_object_or_empty(&self.state_path("pending.json"));

        let known_map = known_doc.as_object();
        let trusted = known_map.map(Map::len).unwrap_or(0);
        let known_norm: HashSet<String> = known_map
            .map(|m| {
                m.keys()
                    .map(|k| normalize_mac(k).unwrap_or_else(|| k.to_ascii_lowercase()))
                    .collect()
            })
            .unwrap_or_default();

        let mut rows: Vec<(u64, String, Value)> = Vec::new();
        if let Some(pending_map) = pending_doc.as_object() {
            for (mac, meta) in pending_map {
                let norm = normalize_mac(mac).unwrap_or_else(|| mac.to_ascii_lowercase());
                if known_map.is_some_and(|km| km.contains_key(mac)) || known_norm.contains(&norm) {
                    continue;
                }
                let Some(obj) = meta.as_object() else {
                    continue;
                };
                let first = val_u64(obj.get("first"));
                let mut item = Map::new();
                item.insert("mac".to_string(), Value::String(mac.clone()));
                if let Some(ip) = obj.get("ip").filter(|v| !v.is_null()) {
                    item.insert("ip".to_string(), ip.clone());
                }
                if let Some(host) = obj
                    .get("host")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    item.insert("host".to_string(), Value::String(host.to_string()));
                }
                if let Some(fv) = obj.get("first").filter(|v| !v.is_null()) {
                    item.insert("first".to_string(), fv.clone());
                }
                rows.push((first, mac.clone(), Value::Object(item)));
            }
        }

        rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let pending: Vec<Value> = rows.into_iter().map(|(_, _, v)| v).collect();
        let pending_count = pending.len();

        json!({
            "success": true,
            "running": true,
            "trusted": trusted,
            "pending": pending,
            "pending_count": pending_count,
        })
    }

    // =========================================================================
    // 10. proxylist
    // =========================================================================
    pub(crate) fn rpc_proxylist(&self) -> Value {
        let doc = self
            .cache
            .load_object_or_empty(&self.state_path("trusted_proxies.json"));
        let mut keys: Vec<&str> = doc
            .as_object()
            .map(|m| m.keys().map(String::as_str).collect())
            .unwrap_or_default();
        keys.sort_unstable();

        let proxies: Vec<Value> = keys.into_iter().map(|ip| json!({ "ip": ip })).collect();
        json!({
            "success": true,
            "running": true,
            "proxies": proxies,
        })
    }

    // =========================================================================
    // 11. autoget
    // =========================================================================
    pub(crate) fn rpc_autoget(&self) -> Value {
        let cfg: AutoCfgSlim = read_json_typed(&self.state_path("auto.json")).unwrap_or_default();
        json!({
            "success": true,
            "running": true,
            "enabled": cfg.enabled.unwrap_or(true),
            "threshold": cfg.threshold.unwrap_or(5),
            "window": cfg.window.unwrap_or(600),
            "ttl": cfg.ttl.unwrap_or(86400),
            "ssh_password": cfg.ssh_password.unwrap_or(true),
            "ssh_user": cfg.ssh_user.unwrap_or(true),
            "web_auth": cfg.web_auth.unwrap_or(true),
            "imported": cfg.imported.unwrap_or(false),
        })
    }

    // =========================================================================
    // 12. autodirectview
    // =========================================================================
    pub(crate) async fn rpc_autodirectview(&self) -> Value {
        let engine = self.honk.detect_engine().await;
        let ad_info = self.probe_autodirect_adapter(&engine).await;

        let empty_map = Map::new();
        let raw_ad_cfg = self
            .cache
            .load_object_or_empty(&self.state_path("autodirect.json"));
        let ad_cfg = crate::rpc_write_proxy_wg::normalize_autodirect_cfg(
            raw_ad_cfg.as_object().unwrap_or(&empty_map),
        );
        let enabled = ad_cfg
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let run_hour = val_u64(ad_cfg.get("run_hour"));

        let dry_path = self.tmp_path("zora-autodirect-dry.log");
        let dry_ts = fs::metadata(&dry_path)
            .ok()
            .map(|m| m.mtime().max(0) as u64)
            .unwrap_or(0);
        let dry_info = json!({
            "running": is_autodirect_running(),
            "ts": dry_ts,
            "log": tail_lines(&dry_path, 20),
        });

        if engine.engine == "none" {
            return json!({
                "success": true,
                "running": true,
                "available": false,
                "writable": false,
                "mounted": false,
                "adapter": "none",
                "provider_name": "",
                "provider_path": "",
                "provider_format": "",
                "mount_hint": "",
                "singbox_version": "",
                "engine": "none",
                "engine_label": engine.label,
                "reason": "未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核，暂无兜底分流数据",
                "enabled": enabled,
                "run_hour": run_hour,
                "config": ad_cfg,
                "dry_run": dry_info,
                "groups": [],
                "candidates": [],
                "priorities": [],
                "manual_routes": {},
                "last_run": {},
            });
        }

        let groups = self.honk.fetch_group_names(&engine).await;
        let (pri_list, pri_set) = read_priority_lines(&self.state_path("autodirect-priority.txt"));
        let fw = self
            .cache
            .load_object_or_empty(&self.final_seen_read_path());
        let fw_seen = fw.get("seen").and_then(Value::as_object);
        let fw_pending = fw.get("pending").and_then(Value::as_object);
        let st = self
            .cache
            .load_object_or_empty(&self.appstats_read_path());
        let ad_st = self
            .cache
            .load_object_or_empty(&self.state_path("autodirect_state.json"));
        let manual_routes = self
            .cache
            .load_object_or_empty(&self.state_path("manual_routes.json"));
        let manual_route_set: HashSet<String> = manual_routes
            .as_object()
            .map(|m| {
                m.keys()
                    .map(|k| k.trim().to_ascii_lowercase())
                    .filter(|k| !k.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        let is_seen = |k: &str| {
            fw_seen
                .and_then(|s| s.get(k))
                .is_some_and(|v| !v.is_null() && *v != Value::Bool(false))
        };

        // Filter out domains already promoted to AutoDirect members or explicitly excluded.
        let mut member_suffixes: Vec<String> = Vec::new();
        let mut member_fulls: HashSet<String> = HashSet::new();
        if let Some(members) = ad_st.get("members").and_then(Value::as_object) {
            for k in members.keys() {
                let kt = k.trim();
                if let Some(inner) = kt
                    .strip_prefix("domain(suffix:")
                    .and_then(|s| s.strip_suffix(')'))
                {
                    let d = inner.trim().to_ascii_lowercase();
                    if !d.is_empty() {
                        member_suffixes.push(d);
                    }
                } else if let Some(inner) = kt
                    .strip_prefix("domain(full:")
                    .and_then(|s| s.strip_suffix(')'))
                {
                    let d = inner.trim().to_ascii_lowercase();
                    if !d.is_empty() {
                        member_fulls.insert(d);
                    }
                } else if !kt.is_empty() {
                    member_fulls.insert(kt.to_ascii_lowercase());
                }
            }
        }
        let exclude_suffixes: Vec<String> = ad_cfg
            .get("exclude")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let host_in_suffix_list = |host: &str, list: &[String]| {
            let h = host.trim().to_ascii_lowercase();
            list.iter().any(|suf| {
                h == *suf
                    || h.strip_suffix(suf.as_str())
                        .is_some_and(|pre| pre.ends_with('.'))
            })
        };
        let is_handled = |host: &str| {
            let h = host.trim().to_ascii_lowercase();
            is_seen(host)
                || manual_route_set.contains(&h)
                || member_fulls.contains(&h)
                || host_in_suffix_list(&h, &member_suffixes)
                || host_in_suffix_list(&h, &exclude_suffixes)
        };

        let mut cand_map: HashMap<String, (u64, u64)> = HashMap::new();
        if let Some(pend) = fw_pending {
            for (target, e) in pend {
                if is_handled(target) || !e.is_object() {
                    continue;
                }
                let bytes = val_u64(e.get("b"));
                let hits = val_u64(e.get("n")).max(1);
                cand_map.insert(target.clone(), (bytes, hits));
            }
        }

        let source_group = ad_cfg
            .get("source_group")
            .and_then(Value::as_str)
            .unwrap_or("Final");
        let is_src_group = |g: &str| {
            g.eq_ignore_ascii_case("final")
                || g.eq_ignore_ascii_case("match")
                || g.eq_ignore_ascii_case(source_group)
        };

        if let Some(ph) = st.get("ph").and_then(Value::as_object) {
            for (host, e0) in ph {
                if is_handled(host) {
                    continue;
                }
                let Some(e0_obj) = e0.as_object() else {
                    continue;
                };
                let fb = match e0_obj.get("g") {
                    Some(Value::Object(gmap)) => gmap
                        .iter()
                        .filter(|(g, _)| is_src_group(g))
                        .fold(0u64, |acc, (_, v)| acc.saturating_add(val_u64(Some(v)))),
                    Some(Value::String(gs)) if is_src_group(gs) => val_u64(e0_obj.get("b")),
                    _ => 0,
                };
                if fb > 0 {
                    cand_map
                        .entry(host.clone())
                        .and_modify(|cur| cur.0 = cur.0.max(fb))
                        .or_insert((fb, 1));
                }
            }
        }

        let mut cand_vec: Vec<(String, u64, u64)> = cand_map
            .into_iter()
            .map(|(domain, (bytes, hits))| (domain, bytes, hits))
            .collect();
        cand_vec.sort_by(|a, b| {
            Reverse(a.1)
                .cmp(&Reverse(b.1))
                .then_with(|| Reverse(a.2).cmp(&Reverse(b.2)))
                .then_with(|| a.0.cmp(&b.0))
        });
        cand_vec.truncate(40);
        let candidates: Vec<Value> = cand_vec
            .into_iter()
            .map(|(domain, bytes, hits)| {
                let in_priority = host_in_priority(&domain, &pri_set);
                json!({
                    "domain": domain,
                    "bytes": bytes,
                    "hits": hits,
                    "in_priority": in_priority,
                })
            })
            .collect();

        let updated = val_u64(ad_st.get("updated"));
        let members_count = ad_st
            .get("members")
            .and_then(Value::as_object)
            .map_or(0, Map::len);
        let rejected_count = ad_st
            .get("rejected")
            .and_then(Value::as_object)
            .map_or(0, Map::len);
        let log_lines = tail_lines(&self.state_path("autodirect.log"), 15);

        let lr = ad_st.get("last_run").and_then(Value::as_object);
        let mut lr_ts = lr.map_or(0, |o| val_u64(o.get("ts")));
        let mut lr_status = lr
            .and_then(|o| o.get("status"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut lr_error = lr
            .and_then(|o| o.get("error"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut lr_added = lr.map_or(0, |o| val_u64(o.get("added")));
        let mut lr_dropped = lr.map_or(0, |o| val_u64(o.get("dropped")));
        let mut lr_tested = lr.map_or(0, |o| val_u64(o.get("tested")));
        let mut lr_consec_fail = lr.map_or(0, |o| val_u64(o.get("consecutive_failures")));

        let lr_missing_or_empty =
            lr.is_none_or(Map::is_empty) || (lr_status.is_empty() && lr_error.is_empty());
        if lr_missing_or_empty {
            match ad_st.get("last_summary") {
                Some(Value::String(s)) => {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        if lr_status.is_empty() {
                            lr_status = "warn".to_string();
                        }
                        if lr_error.is_empty() {
                            lr_error = trimmed.to_string();
                        }
                        if lr_ts == 0 {
                            lr_ts = updated;
                        }
                    }
                }
                Some(Value::Object(ls)) => {
                    if lr_ts == 0 {
                        lr_ts = val_u64(ls.get("ts"));
                    }
                    if lr_status.is_empty() {
                        if let Some(s) = ls.get("status").and_then(Value::as_str) {
                            lr_status = s.to_string();
                        }
                    }
                    if lr_error.is_empty() {
                        if let Some(e) = ["error", "summary", "reason", "msg"]
                            .iter()
                            .find_map(|k| {
                                ls.get(*k)
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.is_empty())
                            })
                        {
                            lr_error = e.to_string();
                        }
                    }
                    if lr_added == 0 {
                        lr_added = val_u64(ls.get("added"));
                    }
                    if lr_dropped == 0 {
                        lr_dropped = val_u64(ls.get("dropped"));
                    }
                    if lr_tested == 0 {
                        lr_tested = val_u64(ls.get("tested"));
                    }
                    if lr_consec_fail == 0 {
                        lr_consec_fail = val_u64(ls.get("consecutive_failures"));
                    }
                }
                _ => {}
            }
        }

        json!({
            "success": true,
            "running": true,
            "available": true,
            "writable": ad_info.writable,
            "mounted": ad_info.mounted,
            "adapter": ad_info.adapter,
            "provider_name": ad_info.provider_name,
            "provider_path": ad_info.provider_path,
            "provider_format": ad_info.provider_format,
            "mount_hint": ad_info.mount_hint,
            "singbox_version": ad_info.singbox_version,
            "engine": engine.engine,
            "engine_label": engine.label,
            "reason": ad_info.reason,
            "enabled": enabled,
            "run_hour": run_hour,
            "config": ad_cfg,
            "dry_run": dry_info,
            "groups": groups,
            "candidates": candidates,
            "priorities": pri_list,
            "manual_routes": *manual_routes,
            "last_run": {
                "updated": updated,
                "members_count": members_count,
                "rejected_count": rejected_count,
                "log": log_lines,
                "ts": lr_ts,
                "status": lr_status,
                "error": lr_error,
                "added": lr_added,
                "dropped": lr_dropped,
                "tested": lr_tested,
                "consecutive_failures": lr_consec_fail,
            },
        })
    }

    // =========================================================================
    // 13. autodirectstatus + zero-restart adapter inspection
    // =========================================================================
    pub(crate) async fn rpc_autodirectstatus(&self) -> Value {
        let engine = self.honk.detect_engine().await;
        let info = self.probe_autodirect_adapter(&engine).await;
        json!({
            "success": true,
            "running": true,
            "engine": info.engine,
            "engine_label": info.engine_label,
            "adapter": info.adapter,
            "writable": info.writable,
            "mounted": info.mounted,
            "provider_name": info.provider_name,
            "provider_path": info.provider_path,
            "provider_format": info.provider_format,
            "mount_hint": info.mount_hint,
            "reason": info.reason,
            "singbox_version": info.singbox_version,
            "script_installed": info.script_installed,
            "jq_installed": info.jq_installed,
        })
    }

    pub(crate) async fn probe_autodirect_adapter(
        &self,
        engine_info: &ProxyEngineInfo,
    ) -> AutoDirectAdapterInfo {
        let empty_map = Map::new();
        let raw_ad_cfg = self
            .cache
            .load_object_or_empty(&self.state_path("autodirect.json"));
        let raw_ad_map = raw_ad_cfg.as_object().unwrap_or(&empty_map);
        let ad_cfg = crate::rpc_write_proxy_wg::normalize_autodirect_cfg(raw_ad_map);
        let target_group = ad_cfg
            .get("target_group")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("AutoDirect");
        let cfg_provider_name = ad_cfg
            .get("provider_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let cfg_provider_path = raw_ad_map
            .get("provider_path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        // AutoDirect now runs in-process as built-in L1 Rust module `zora.autodirect`
        // (zero shell script / jq / curl hard dependency; legacy flags kept true for API parity).
        let script_installed = true;
        let jq_installed = true;

        match engine_info.engine.as_str() {
            "honk" => {
                let writable = script_installed && jq_installed;
                let reason = if !script_installed {
                    "未安装 /usr/sbin/zora-autodirect".to_string()
                } else if !jq_installed {
                    "未安装 jq，AutoDirect 无法自动写入规则".to_string()
                } else {
                    String::new()
                };
                AutoDirectAdapterInfo {
                    engine: engine_info.engine.clone(),
                    engine_label: engine_info.label.clone(),
                    adapter: "honk_api".to_string(),
                    writable,
                    mounted: true,
                    provider_name: target_group.to_string(),
                    provider_path: "/api/v1/config/sources/main".to_string(),
                    provider_format: "dae".to_string(),
                    mount_hint: String::new(),
                    reason,
                    singbox_version: String::new(),
                    script_installed,
                    jq_installed,
                }
            }
            "mihomo" | "openclash" => {
                let preferred_name = cfg_provider_name.unwrap_or("zora-autodirect");
                let providers = self.honk.fetch_clash_rule_providers(engine_info).await;
                let matched_name = providers
                    .as_ref()
                    .and_then(|m| match_mihomo_rule_provider(m, preferred_name))
                    .map(|m| m.name);
                let lookup_name = matched_name.as_deref().unwrap_or(preferred_name);
                let yaml_hint = find_active_mihomo_provider_info(lookup_name);
                build_mihomo_adapter_info(
                    &engine_info.engine,
                    &engine_info.label,
                    providers.as_ref(),
                    yaml_hint,
                    preferred_name,
                    cfg_provider_path,
                    script_installed,
                    jq_installed,
                )
            }
            "singbox" => {
                let preferred_name = cfg_provider_name.unwrap_or("zora-autodirect");
                let mut sb_ver = self
                    .honk
                    .fetch_clash_version(engine_info)
                    .await
                    .and_then(|v| {
                        v.get("version")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_string())
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_default();
                let singbox_bin = Path::new("/usr/bin/sing-box").exists()
                    || Path::new("/usr/local/bin/sing-box").exists();
                if sb_ver.is_empty() && singbox_bin {
                    let raw = run_cmd_bounded("sing-box", &["version"], CMD_TIMEOUT).await;
                    if let Some(first) = raw.lines().find(|l| !l.trim().is_empty()) {
                        sb_ver = first.trim().to_string();
                    }
                }
                let matched_rs = find_active_singbox_ruleset(preferred_name);
                build_singbox_adapter_info(
                    &engine_info.engine,
                    &engine_info.label,
                    &sb_ver,
                    matched_rs,
                    preferred_name,
                    cfg_provider_path,
                    script_installed,
                    jq_installed,
                    singbox_bin,
                )
            }
            _ => AutoDirectAdapterInfo {
                engine: engine_info.engine.clone(),
                engine_label: engine_info.label.clone(),
                adapter: "none".to_string(),
                writable: false,
                mounted: false,
                provider_name: String::new(),
                provider_path: String::new(),
                provider_format: String::new(),
                mount_hint: String::new(),
                reason: "未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核".to_string(),
                singbox_version: String::new(),
                script_installed,
                jq_installed,
            },
        }
    }

    // =========================================================================
    // Shared Read-Only Lookup Helpers
    // =========================================================================
    fn load_lease_map(&self) -> HashMap<String, DhcpLease> {
        let mut map = HashMap::new();
        for lease in read_dhcp_leases(&self.cfg.leases_path) {
            map.insert(lease.mac.clone(), lease);
        }
        map
    }

    fn load_lease_and_static_maps(
        &self,
    ) -> (HashMap<String, DhcpLease>, HashMap<String, StaticHostEntry>) {
        let leases = self.load_lease_map();
        let mut statics = HashMap::new();
        for entry in read_uci_static_hosts(&self.cfg.dhcp_uci_path) {
            statics.insert(entry.mac.clone(), entry);
        }
        (leases, statics)
    }
}

// =============================================================================
// Zero-Restart AutoDirect Adapter Inspection Helpers
// =============================================================================

#[derive(Debug, Clone)]
pub(crate) struct AutoDirectAdapterInfo {
    pub engine: String,
    pub engine_label: String,
    pub adapter: String,
    pub writable: bool,
    pub mounted: bool,
    pub provider_name: String,
    pub provider_path: String,
    pub provider_format: String,
    pub mount_hint: String,
    pub reason: String,
    pub singbox_version: String,
    pub script_installed: bool,
    pub jq_installed: bool,
}

pub(crate) const ALLOWED_PROVIDER_ROOT: &str = "/etc/zora/providers";
const DEFAULT_MIHOMO_PROVIDER_PATH: &str = "/etc/zora/providers/autodirect.yaml";
const DEFAULT_SINGBOX_PROVIDER_PATH: &str = "/etc/zora/providers/autodirect.json";

fn validate_provider_path_syntax(path: &str, allowed_root: &Path) -> Result<Vec<String>, String> {
    let root_raw = allowed_root.to_string_lossy();
    let root_trimmed = root_raw.trim_end_matches('/');
    if root_trimmed.is_empty() || !root_trimmed.starts_with('/') {
        return Err("allowed provider root must be an absolute path".to_string());
    }
    let confinement_msg = || {
        format!("provider path must be a regular non-symlink file strictly under {root_trimmed}/")
    };
    if path.is_empty() || path.len() > 256 {
        return Err(confinement_msg());
    }
    if path.bytes().any(|b| {
        b <= 0x20
            || b == 0x7f
            || matches!(b, b'"' | b'\'' | b'\\' | b';' | b'|' | b'$' | b'`')
    }) || path.chars().any(char::is_whitespace)
    {
        return Err(format!(
            "{} (disallowed characters)",
            confinement_msg()
        ));
    }
    let prefix = format!("{root_trimmed}/");
    let Some(rel) = path.strip_prefix(&prefix) else {
        return Err(confinement_msg());
    };
    if rel.is_empty() || path.ends_with('/') {
        return Err(confinement_msg());
    }
    let mut segs = Vec::new();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!(
                "{} (invalid path component)",
                confinement_msg()
            ));
        }
        segs.push(seg.to_string());
    }
    Ok(segs)
}

/// Strictly validate that a provider path is syntactically confined under `/etc/zora/providers/`
/// with no traversal, quotes, backslashes, whitespace, control, or shell meta-characters.
pub(crate) fn valid_provider_path(path: &str) -> bool {
    validate_provider_path_syntax(path, Path::new(ALLOWED_PROVIDER_ROOT)).is_ok()
}

/// Validate a provider path syntactically AND against the filesystem under `allowed_root`,
/// rejecting symlinks (at root, any existing ancestor, or target), non-regular targets,
/// and canonical path escapes outside `allowed_root`.
pub(crate) fn validate_provider_path_in_root(
    path: &str,
    allowed_root: &Path,
) -> Result<PathBuf, String> {
    let segs = validate_provider_path_syntax(path, allowed_root)?;
    let root_trimmed = allowed_root
        .to_string_lossy()
        .trim_end_matches('/')
        .to_string();
    let confinement_msg = || {
        format!("provider path must be a regular non-symlink file strictly under {root_trimmed}/")
    };
    let root_path = PathBuf::from(&root_trimmed);

    match fs::symlink_metadata(&root_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                return Err(format!(
                    "{} (provider root is a symlink or not a directory)",
                    confinement_msg()
                ));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(PathBuf::from(path));
        }
        Err(e) => {
            return Err(format!("{} ({e})", confinement_msg()));
        }
    }

    let canon_root =
        fs::canonicalize(&root_path).map_err(|e| format!("{} ({e})", confinement_msg()))?;

    let mut cur = root_path;
    let last_idx = segs.len() - 1;
    for (idx, seg) in segs.iter().enumerate() {
        cur.push(seg);
        let is_target = idx == last_idx;
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!("{} (symlink rejected)", confinement_msg()));
                }
                if is_target {
                    if !meta.file_type().is_file() {
                        return Err(format!("{} (not a regular file)", confinement_msg()));
                    }
                    let canon_target = fs::canonicalize(&cur)
                        .map_err(|e| format!("{} ({e})", confinement_msg()))?;
                    if !canon_target.starts_with(&canon_root) || canon_target == canon_root {
                        return Err(format!(
                            "{} (canonical path escapes allowed root)",
                            confinement_msg()
                        ));
                    }
                } else {
                    if !meta.file_type().is_dir() {
                        return Err(format!(
                            "{} (ancestor is not a directory)",
                            confinement_msg()
                        ));
                    }
                    let canon_dir = fs::canonicalize(&cur)
                        .map_err(|e| format!("{} ({e})", confinement_msg()))?;
                    if !canon_dir.starts_with(&canon_root) {
                        return Err(format!(
                            "{} (ancestor escapes allowed root)",
                            confinement_msg()
                        ));
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Target or intermediate directory does not exist yet;
                // every existing ancestor up to allowed_root has been verified.
                break;
            }
            Err(e) => {
                return Err(format!("{} ({e})", confinement_msg()));
            }
        }
    }

    Ok(PathBuf::from(path))
}

/// Validate a provider path on disk strictly under `/etc/zora/providers/`.
pub(crate) fn validate_provider_path_on_disk(path: &str) -> Result<String, String> {
    validate_provider_path_in_root(path, Path::new(ALLOWED_PROVIDER_ROOT))
        .map(|p| p.to_string_lossy().into_owned())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MihomoRuleProviderMatch {
    pub name: String,
    pub behavior: Option<String>,
    pub format: Option<String>,
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MihomoYamlProviderHint {
    pub path: Option<String>,
    pub behavior: Option<String>,
    pub format: Option<String>,
}

fn normalize_mihomo_behavior(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "domain" => Some("domain"),
        "classical" => Some("classical"),
        _ => None,
    }
}

fn normalize_mihomo_format(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "yaml" | "yml" | "yamlrule" => Some("yaml"),
        "text" | "textrule" => Some("text"),
        _ => None,
    }
}

fn normalize_mihomo_ext_format(ext: &str) -> Option<&'static str> {
    match ext.trim().to_ascii_lowercase().as_str() {
        "yaml" | "yml" => Some("yaml"),
        "text" | "txt" => Some("text"),
        _ => None,
    }
}

fn is_autodirect_alias(name: &str, preferred: &str) -> bool {
    let n = name.trim();
    n.eq_ignore_ascii_case(preferred)
        || n.eq_ignore_ascii_case("zora-autodirect")
        || n.eq_ignore_ascii_case("zora_autodirect")
        || n.eq_ignore_ascii_case("autodirect")
}

/// Match a `vehicleType == "File"` rule provider from Clash `/providers/rules`,
/// preserving raw `behavior`, `format`, and `path` for strict validation.
pub(crate) fn match_mihomo_rule_provider(
    providers: &Map<String, Value>,
    preferred_name: &str,
) -> Option<MihomoRuleProviderMatch> {
    let mut fallback: Option<MihomoRuleProviderMatch> = None;
    for (name, val) in providers {
        let Some(obj) = val.as_object() else {
            continue;
        };
        let vtype = obj
            .get("vehicleType")
            .and_then(Value::as_str)
            .unwrap_or("");
        if !vtype.eq_ignore_ascii_case("file") {
            continue;
        }
        let behavior = obj
            .get("behavior")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let format = obj
            .get("format")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let path = obj
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let matched = MihomoRuleProviderMatch {
            name: name.clone(),
            behavior,
            format,
            path,
        };
        if name.eq_ignore_ascii_case(preferred_name) {
            return Some(matched);
        }
        if fallback.is_none() && is_autodirect_alias(name, preferred_name) {
            fallback = Some(matched);
        }
    }
    fallback
}

/// Extract `(path, behavior, format)` for `rule-providers.<provider_name>` from a Mihomo/Clash YAML.
pub(crate) fn extract_yaml_rule_provider_info(
    raw_yaml: &str,
    provider_name: &str,
) -> Option<MihomoYamlProviderHint> {
    let mut in_rp = false;
    let mut rp_indent: Option<usize> = None;
    let mut in_target = false;
    let mut found_target = false;
    let mut found_path: Option<String> = None;
    let mut found_fmt: Option<String> = None;
    let mut found_behavior: Option<String> = None;

    for raw_line in raw_yaml.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
        if !in_rp {
            if indent == 0 {
                if let Some(rest) = trimmed.strip_prefix("rule-providers:") {
                    let after = parse_yaml_scalar(rest);
                    if after.is_empty() {
                        in_rp = true;
                    }
                }
            }
            continue;
        }

        if indent == 0 {
            break;
        }

        let prov_indent = match rp_indent {
            Some(i) => i,
            None => {
                rp_indent = Some(indent);
                indent
            }
        };

        if indent == prov_indent {
            if found_target {
                break;
            }
            if let Some((k_raw, _)) = trimmed.split_once(':') {
                let k = parse_yaml_scalar(k_raw);
                in_target = is_autodirect_alias(&k, provider_name);
                if in_target {
                    found_target = true;
                }
            } else {
                in_target = false;
            }
        } else if in_target && indent > prov_indent {
            if let Some((k_raw, v_raw)) = trimmed.split_once(':') {
                let k = k_raw.trim();
                let v = parse_yaml_scalar(v_raw);
                if k == "path" && !v.is_empty() {
                    found_path = Some(v);
                } else if k == "format" && !v.is_empty() {
                    found_fmt = Some(v);
                } else if k == "behavior" && !v.is_empty() {
                    found_behavior = Some(v);
                }
            }
        }
    }

    if found_target && (found_path.is_some() || found_fmt.is_some() || found_behavior.is_some()) {
        Some(MihomoYamlProviderHint {
            path: found_path,
            behavior: found_behavior,
            format: found_fmt,
        })
    } else {
        None
    }
}

fn find_active_mihomo_provider_info(provider_name: &str) -> Option<MihomoYamlProviderHint> {
    let procs = scan_procs();
    let mut paths: Vec<PathBuf> = Vec::new();
    for p in &procs {
        let cl = p.cmdline.to_ascii_lowercase();
        if proc_matches_name(p, "mihomo") || cl.contains("openclash") || cl.contains("nikki") {
            if let Some(f) = extract_cmdline_flag_value(&p.cmdline, "-f") {
                paths.push(PathBuf::from(f));
            }
            if let Some(d) = extract_cmdline_flag_value(&p.cmdline, "-d") {
                paths.push(PathBuf::from(&d).join("config.yaml"));
                paths.push(PathBuf::from(d).join("config.yml"));
            }
        }
    }
    paths.push(PathBuf::from("/etc/nikki/run/config.yaml"));
    paths.push(PathBuf::from("/etc/mihomo/config.yaml"));
    paths.push(PathBuf::from("/etc/mihomo/config.yml"));
    paths.push(PathBuf::from("/var/run/mihomo/config.yaml"));
    if let Ok(entries) = fs::read_dir("/etc/openclash/config") {
        let mut oc_files: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.extension().and_then(|e| e.to_str()).is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml")
                })
            })
            .collect();
        oc_files.sort();
        paths.extend(oc_files.into_iter().take(8));
    }

    for path in paths {
        if let Some(raw) = read_string_bounded(&path, 512 * 1024) {
            if let Some(found) = extract_yaml_rule_provider_info(&raw, provider_name) {
                return Some(found);
            }
        }
    }
    None
}

pub(crate) fn build_mihomo_mount_hint(provider_name: &str, provider_path: &str) -> String {
    format!(
        "# Mihomo v1.19+: set SAFE_PATHS=/etc/zora/providers\nrule-providers:\n  {provider_name}:\n    type: file\n    behavior: domain\n    format: yaml\n    path: {provider_path}\nrules:\n  - RULE-SET,{provider_name},DIRECT"
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_mihomo_adapter_info(
    engine: &str,
    engine_label: &str,
    providers: Option<&Map<String, Value>>,
    yaml_hint: Option<MihomoYamlProviderHint>,
    preferred_name: &str,
    cfg_provider_path: Option<&str>,
    script_installed: bool,
    jq_installed: bool,
) -> AutoDirectAdapterInfo {
    build_mihomo_adapter_info_in_root(
        engine,
        engine_label,
        providers,
        yaml_hint,
        preferred_name,
        cfg_provider_path,
        script_installed,
        jq_installed,
        Path::new(ALLOWED_PROVIDER_ROOT),
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_mihomo_adapter_info_in_root(
    engine: &str,
    engine_label: &str,
    providers: Option<&Map<String, Value>>,
    yaml_hint: Option<MihomoYamlProviderHint>,
    preferred_name: &str,
    cfg_provider_path: Option<&str>,
    script_installed: bool,
    jq_installed: bool,
    allowed_root: &Path,
) -> AutoDirectAdapterInfo {
    let matched = providers.and_then(|m| match_mihomo_rule_provider(m, preferred_name));
    let (mounted, provider_name, api_beh, api_fmt, api_path) = match matched {
        Some(m) => (true, m.name, m.behavior, m.format, m.path),
        None => (false, preferred_name.to_string(), None, None, None),
    };
    let (yaml_path, yaml_beh, yaml_fmt) = match yaml_hint {
        Some(h) => (h.path, h.behavior, h.format),
        None => (None, None, None),
    };
    let provider_path = cfg_provider_path
        .map(str::to_string)
        .or(api_path)
        .or(yaml_path)
        .unwrap_or_else(|| DEFAULT_MIHOMO_PROVIDER_PATH.to_string());

    if mounted {
        let raw_behavior = api_beh.or(yaml_beh);
        let norm_behavior = raw_behavior.as_deref().and_then(normalize_mihomo_behavior);

        let raw_format = api_fmt.or(yaml_fmt);
        let path_ext = Path::new(&provider_path)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase());
        let is_mrs_ext = path_ext.as_deref() == Some("mrs");
        let norm_format = if is_mrs_ext {
            None
        } else {
            match raw_format.as_deref() {
                Some(rf) => normalize_mihomo_format(rf),
                None => path_ext.as_deref().and_then(normalize_mihomo_ext_format),
            }
        };

        let Some(valid_format) = norm_format.filter(|_| norm_behavior.is_some()) else {
            let beh_disp = raw_behavior.as_deref().unwrap_or("unknown");
            let fmt_disp = if is_mrs_ext && raw_format.is_none() {
                ".mrs"
            } else {
                raw_format
                    .as_deref()
                    .or(path_ext.as_deref())
                    .unwrap_or("unknown")
            };
            let reason = format!(
                "Unsupported Mihomo rule-provider behavior/format (behavior={beh_disp}, format={fmt_disp}); only behavior=domain|classical and format=yaml|text are supported"
            );
            let provider_format = norm_format
                .map(str::to_string)
                .unwrap_or_else(|| raw_format.or(path_ext).unwrap_or_default());
            return AutoDirectAdapterInfo {
                engine: engine.to_string(),
                engine_label: engine_label.to_string(),
                adapter: "mihomo_rule_provider".to_string(),
                writable: false,
                mounted: true,
                provider_name,
                provider_path,
                provider_format,
                mount_hint: String::new(),
                reason,
                singbox_version: String::new(),
                script_installed,
                jq_installed,
            };
        };

        let provider_format = valid_format.to_string();

        if let Err(path_err) = validate_provider_path_in_root(&provider_path, allowed_root) {
            return AutoDirectAdapterInfo {
                engine: engine.to_string(),
                engine_label: engine_label.to_string(),
                adapter: "mihomo_rule_provider".to_string(),
                writable: false,
                mounted: true,
                provider_name,
                provider_path,
                provider_format,
                mount_hint: String::new(),
                reason: path_err,
                singbox_version: String::new(),
                script_installed,
                jq_installed,
            };
        }

        let writable = script_installed && jq_installed;
        let reason = if !script_installed {
            "未安装 /usr/sbin/zora-autodirect".to_string()
        } else if !jq_installed {
            "未安装 jq，AutoDirect 无法自动写入规则".to_string()
        } else {
            String::new()
        };
        AutoDirectAdapterInfo {
            engine: engine.to_string(),
            engine_label: engine_label.to_string(),
            adapter: "mihomo_rule_provider".to_string(),
            writable,
            mounted: true,
            provider_name,
            provider_path,
            provider_format,
            mount_hint: String::new(),
            reason,
            singbox_version: String::new(),
            script_installed,
            jq_installed,
        }
    } else {
        let hint_path = if validate_provider_path_syntax(&provider_path, allowed_root).is_ok() {
            provider_path.as_str()
        } else {
            DEFAULT_MIHOMO_PROVIDER_PATH
        };
        let provider_format = yaml_fmt
            .as_deref()
            .and_then(normalize_mihomo_format)
            .unwrap_or("yaml")
            .to_string();
        let mount_hint = build_mihomo_mount_hint(&provider_name, hint_path);
        let reason = format!(
            "{engine_label} 未挂载本地 file rule-provider '{provider_name}'（请在配置中挂载后即可零重启自动分流）"
        );
        AutoDirectAdapterInfo {
            engine: engine.to_string(),
            engine_label: engine_label.to_string(),
            adapter: "mihomo_rule_provider".to_string(),
            writable: false,
            mounted: false,
            provider_name,
            provider_path,
            provider_format,
            mount_hint,
            reason,
            singbox_version: String::new(),
            script_installed,
            jq_installed,
        }
    }
}

/// Parse first `MAJOR.MINOR` semver pair from a sing-box version string (e.g.
/// `"1.11.4"`, `"sing-box version 1.10.0-beta.1"`, `"v1.9.7"`).
pub(crate) fn parse_singbox_semver(raw: &str) -> Option<(u32, u32)> {
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'.' {
                let major_str = &raw[start..i];
                i += 1;
                let min_start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i > min_start {
                    if let (Ok(maj), Ok(min)) =
                        (major_str.parse::<u32>(), raw[min_start..i].parse::<u32>())
                    {
                        return Some((maj, min));
                    }
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

pub(crate) fn singbox_supports_fsnotify(ver: (u32, u32)) -> bool {
    ver.0 > 1 || (ver.0 == 1 && ver.1 >= 10)
}

/// Scan sing-box JSON `route.rule_set[]` for a `type == "local"` AutoDirect rule_set.
/// Returns `(tag, path, format)`.
pub(crate) fn find_singbox_autodirect_ruleset(
    doc: &Value,
    preferred_name: &str,
) -> Option<(String, String, String)> {
    let arr = doc.get("route")?.get("rule_set")?.as_array()?;
    let mut fallback: Option<(String, String, String)> = None;
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        if obj.get("type").and_then(Value::as_str) != Some("local") {
            continue;
        }
        let tag = obj
            .get("tag")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let path = obj
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let fmt = obj
            .get("format")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| s == "source" || s == "binary")
            .unwrap_or_else(|| "source".to_string());
        let resolved_tag = if tag.is_empty() {
            preferred_name.to_string()
        } else {
            tag.to_string()
        };
        let resolved_path = path.to_string();
        if !tag.is_empty() && tag.eq_ignore_ascii_case(preferred_name) {
            return Some((resolved_tag, resolved_path, fmt));
        }
        if fallback.is_none()
            && (is_autodirect_alias(tag, preferred_name)
                || path.starts_with("/etc/zora/providers/"))
        {
            fallback = Some((resolved_tag, resolved_path, fmt));
        }
    }
    fallback
}

fn find_active_singbox_ruleset(preferred_name: &str) -> Option<(String, String, String)> {
    let procs = scan_procs();
    let paths = singbox_config_candidates(&procs);

    for path in paths {
        if let Some(raw) = read_string_bounded(&path, 1024 * 1024) {
            if let Ok(doc) = serde_json::from_str::<Value>(&raw) {
                if let Some(found) = find_singbox_autodirect_ruleset(&doc, preferred_name) {
                    return Some(found);
                }
            }
        }
    }
    None
}

pub(crate) fn build_singbox_mount_hint(provider_name: &str, provider_path: &str) -> String {
    serde_json::to_string_pretty(&json!({
        "route": {
            "rule_set": [{
                "tag": provider_name,
                "type": "local",
                "format": "source",
                "path": provider_path,
            }],
            "rules": [{
                "rule_set": [provider_name],
                "outbound": "direct",
            }],
        }
    }))
    .unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_singbox_adapter_info(
    engine: &str,
    engine_label: &str,
    singbox_version: &str,
    matched_ruleset: Option<(String, String, String)>,
    preferred_name: &str,
    cfg_provider_path: Option<&str>,
    script_installed: bool,
    jq_installed: bool,
    singbox_bin_installed: bool,
) -> AutoDirectAdapterInfo {
    build_singbox_adapter_info_in_root(
        engine,
        engine_label,
        singbox_version,
        matched_ruleset,
        preferred_name,
        cfg_provider_path,
        script_installed,
        jq_installed,
        singbox_bin_installed,
        Path::new(ALLOWED_PROVIDER_ROOT),
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_singbox_adapter_info_in_root(
    engine: &str,
    engine_label: &str,
    singbox_version: &str,
    matched_ruleset: Option<(String, String, String)>,
    preferred_name: &str,
    cfg_provider_path: Option<&str>,
    script_installed: bool,
    jq_installed: bool,
    singbox_bin_installed: bool,
    allowed_root: &Path,
) -> AutoDirectAdapterInfo {
    let parsed_ver = parse_singbox_semver(singbox_version);
    let (mounted, provider_name, rs_path, provider_format) = match matched_ruleset {
        Some((tag, path, fmt)) => (true, tag, Some(path), fmt),
        None => (false, preferred_name.to_string(), None, "source".to_string()),
    };
    let provider_path = cfg_provider_path
        .map(str::to_string)
        .or(rs_path)
        .unwrap_or_else(|| DEFAULT_SINGBOX_PROVIDER_PATH.to_string());
    let hint_path = if validate_provider_path_syntax(&provider_path, allowed_root).is_ok() {
        provider_path.as_str()
    } else {
        DEFAULT_SINGBOX_PROVIDER_PATH
    };

    match parsed_ver {
        None => {
            let mount_hint = if mounted {
                String::new()
            } else {
                build_singbox_mount_hint(&provider_name, hint_path)
            };
            return AutoDirectAdapterInfo {
                engine: engine.to_string(),
                engine_label: engine_label.to_string(),
                adapter: "singbox_rule_set".to_string(),
                writable: false,
                mounted,
                provider_name,
                provider_path,
                provider_format,
                mount_hint,
                reason: "Unable to determine sing-box version; sing-box >= 1.10 is required for fsnotify auto-reload of local rule_set".to_string(),
                singbox_version: singbox_version.to_string(),
                script_installed,
                jq_installed,
            };
        }
        Some(v) if !singbox_supports_fsnotify(v) => {
            let mount_hint = if mounted {
                String::new()
            } else {
                build_singbox_mount_hint(&provider_name, hint_path)
            };
            let ver_trimmed = singbox_version.trim();
            let ver_display = ver_trimmed
                .strip_prefix("sing-box")
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(ver_trimmed);
            return AutoDirectAdapterInfo {
                engine: engine.to_string(),
                engine_label: engine_label.to_string(),
                adapter: "singbox_rule_set".to_string(),
                writable: false,
                mounted,
                provider_name,
                provider_path,
                provider_format,
                mount_hint,
                reason: format!(
                    "sing-box {ver_display} < 1.10 does not support fsnotify auto-reload for local rule_set; upgrade to >= 1.10"
                ),
                singbox_version: singbox_version.to_string(),
                script_installed,
                jq_installed,
            };
        }
        Some(_) => {}
    }

    if mounted {
        if let Err(path_err) = validate_provider_path_in_root(&provider_path, allowed_root) {
            return AutoDirectAdapterInfo {
                engine: engine.to_string(),
                engine_label: engine_label.to_string(),
                adapter: "singbox_rule_set".to_string(),
                writable: false,
                mounted: true,
                provider_name,
                provider_path,
                provider_format,
                mount_hint: String::new(),
                reason: path_err,
                singbox_version: singbox_version.to_string(),
                script_installed,
                jq_installed,
            };
        }
        let needs_sb_bin = provider_format == "binary" && !singbox_bin_installed;
        let writable = script_installed && jq_installed && !needs_sb_bin;
        let reason = if needs_sb_bin {
            "sing-box 二进制未安装，无法编译 binary 格式 rule_set".to_string()
        } else if !script_installed {
            "未安装 /usr/sbin/zora-autodirect".to_string()
        } else if !jq_installed {
            "未安装 jq，AutoDirect 无法自动写入规则".to_string()
        } else {
            String::new()
        };
        AutoDirectAdapterInfo {
            engine: engine.to_string(),
            engine_label: engine_label.to_string(),
            adapter: "singbox_rule_set".to_string(),
            writable,
            mounted: true,
            provider_name,
            provider_path,
            provider_format,
            mount_hint: String::new(),
            reason,
            singbox_version: singbox_version.to_string(),
            script_installed,
            jq_installed,
        }
    } else {
        let mount_hint = build_singbox_mount_hint(&provider_name, hint_path);
        let reason = format!(
            "sing-box 未挂载本地 rule_set '{provider_name}'（请在 route.rule_set 中挂载 type=local 指向 {hint_path}）"
        );
        AutoDirectAdapterInfo {
            engine: engine.to_string(),
            engine_label: engine_label.to_string(),
            adapter: "singbox_rule_set".to_string(),
            writable: false,
            mounted: false,
            provider_name,
            provider_path,
            provider_format,
            mount_hint,
            reason,
            singbox_version: singbox_version.to_string(),
            script_installed,
            jq_installed,
        }
    }
}

// =============================================================================
// Internal Typed Deserializers & Pure Helpers
// =============================================================================

#[derive(Debug, Default, Deserialize)]
struct AutoCfgSlim {
    #[serde(default, deserialize_with = "de_opt_bool")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    threshold: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    window: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_u64_lenient")]
    ttl: Option<u64>,
    #[serde(default, deserialize_with = "de_opt_bool")]
    ssh_password: Option<bool>,
    #[serde(default, deserialize_with = "de_opt_bool")]
    ssh_user: Option<bool>,
    #[serde(default, deserialize_with = "de_opt_bool")]
    web_auth: Option<bool>,
    #[serde(default, deserialize_with = "de_opt_bool")]
    imported: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
struct DnsIpSlim {
    #[serde(default, deserialize_with = "de_string_or_default")]
    h: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct QosSchedule {
    start: String,
    stop: String,
    days: Vec<u32>,
}

#[derive(Debug, Clone)]
struct MarkedFlow {
    dscp: u64,
    dscp_name: String,
    proto: String,
    src: String,
    dst: String,
    dport: u16,
    domain: String,
    bytes: u64,
}

#[derive(Debug, Clone)]
struct DscpAgg {
    dscp: u64,
    name: String,
    marked: bool,
    count: u64,
}

#[derive(Debug, Clone, Copy)]
struct ScopeDefault {
    scope: &'static str,
    action: &'static str,
    allow_dhcp: bool,
    allow_dns: bool,
    allow_ping: bool,
    allow_lan_fwd: bool,
}

fn scope_default(scope: &str) -> Option<ScopeDefault> {
    match scope {
        "wan_only" => Some(ScopeDefault {
            scope: "wan_only",
            action: "reject",
            allow_dhcp: true,
            allow_dns: true,
            allow_ping: true,
            allow_lan_fwd: true,
        }),
        "infra_only" => Some(ScopeDefault {
            scope: "infra_only",
            action: "reject",
            allow_dhcp: true,
            allow_dns: true,
            allow_ping: false,
            allow_lan_fwd: true,
        }),
        "full_isolate" => Some(ScopeDefault {
            scope: "full_isolate",
            action: "drop",
            allow_dhcp: false,
            allow_dns: false,
            allow_ping: false,
            allow_lan_fwd: false,
        }),
        _ => None,
    }
}

fn non_empty(s: &str) -> Option<&str> {
    (!s.is_empty()).then_some(s)
}

fn val_u64_opt(v: Option<&Value>) -> Option<u64> {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f as u64)
            }),
        Some(Value::String(s)) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn val_bool_opt(v: Option<&Value>) -> Option<bool> {
    match v {
        Some(Value::Bool(b)) => Some(*b),
        Some(Value::Number(n)) => match n.as_i64() {
            Some(1) => Some(true),
            Some(0) => Some(false),
            _ => None,
        },
        Some(Value::String(s)) => match s.as_str() {
            "1" | "true" => Some(true),
            "0" | "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn norm_policy_ports(raw: Option<&Value>) -> String {
    let mut seen = HashSet::new();
    let mut list: Vec<u16> = Vec::new();
    let mut add_tok = |tok: &str| {
        if let Some(n) = tok
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|&n| n >= 1 && seen.insert(n))
        {
            list.push(n);
        }
    };
    match raw {
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
                if !tok.is_empty() {
                    add_tok(tok);
                }
            }
        }
        Some(Value::Array(arr)) => {
            for v in arr {
                match v {
                    Value::Number(n) => add_tok(&n.to_string()),
                    Value::String(s) => add_tok(s),
                    _ => {}
                }
            }
        }
        _ => {}
    }
    list.sort_unstable();
    list.truncate(MAX_POLICY_PORTS);
    list.iter()
        .map(u16::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

/// Exact v3 `devices.lua` `norm_policy(raw, default_scope)`.
fn normalize_policy(raw: Option<&Value>, default_scope: &str) -> Value {
    let ds = scope_default(default_scope).unwrap_or_else(|| scope_default("wan_only").unwrap());
    let owned_obj: Option<Value> = match raw {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if scope_default(trimmed).is_some() {
                Some(json!({ "scope": trimmed }))
            } else if !trimmed.is_empty() {
                serde_json::from_str::<Value>(trimmed)
                    .ok()
                    .filter(Value::is_object)
            } else {
                None
            }
        }
        _ => None,
    };

    let map = match (&owned_obj, raw) {
        (Some(Value::Object(m)), _) => Some(m),
        (None, Some(Value::Object(m))) => Some(m),
        _ => None,
    };

    let def = map
        .and_then(|m| m.get("scope"))
        .and_then(Value::as_str)
        .and_then(scope_default)
        .unwrap_or(ds);

    let act = map
        .and_then(|m| m.get("action"))
        .and_then(Value::as_str)
        .filter(|&a| a == "drop" || a == "reject")
        .unwrap_or(def.action);

    if def.scope == "full_isolate" {
        return json!({
            "scope": "full_isolate",
            "action": act,
            "allow_dhcp": false,
            "allow_dns": false,
            "allow_ping": false,
            "allow_lan_fwd": false,
            "allow_local_ports": "",
        });
    }

    let bv = |key: &str, fallback: bool| -> bool {
        map.and_then(|m| val_bool_opt(m.get(key)))
            .unwrap_or(fallback)
    };

    let allow_dhcp = if def.scope == "wan_only" {
        true
    } else {
        bv("allow_dhcp", def.allow_dhcp)
    };
    let allow_dns = bv("allow_dns", def.allow_dns);
    let allow_ping = if def.scope == "wan_only" {
        true
    } else {
        bv("allow_ping", def.allow_ping)
    };
    let allow_lan_fwd = bv("allow_lan_fwd", def.allow_lan_fwd);
    let allow_local_ports = if def.scope == "infra_only" {
        norm_policy_ports(map.and_then(|m| m.get("allow_local_ports")))
    } else {
        String::new()
    };

    json!({
        "scope": def.scope,
        "action": act,
        "allow_dhcp": allow_dhcp,
        "allow_dns": allow_dns,
        "allow_ping": allow_ping,
        "allow_lan_fwd": allow_lan_fwd,
        "allow_local_ports": allow_local_ports,
    })
}

fn norm_sched_id_key(v: &Value) -> Option<String> {
    match v {
        Value::Number(n) => Some(
            n.as_i64()
                .map(|i| i.to_string())
                .or_else(|| n.as_u64().map(|u| u.to_string()))
                .unwrap_or_else(|| n.to_string()),
        ),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else if let Ok(i) = trimmed.parse::<i64>() {
                Some(i.to_string())
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    }
}

/// Convert a Unix timestamp to local `(wday, hour, min)` where `wday` is `0=Sun..6=Sat`.
#[allow(deprecated)]
fn local_wday_hm(ts: i64) -> (u32, u32, u32) {
    let t = ts as libc::time_t;
    let mut out: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut out) };
    if ptr.is_null() {
        return (0, 0, 0);
    }
    (
        out.tm_wday.clamp(0, 6) as u32,
        out.tm_hour.clamp(0, 23) as u32,
        out.tm_min.clamp(0, 59) as u32,
    )
}

fn parse_hm_minutes(raw: &str, strict_two_digit_hour: bool) -> Option<(u32, String)> {
    let trimmed = raw.trim();
    let (hh, mm) = trimmed.split_once(':')?;
    if mm.len() != 2 || !mm.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let valid_h_len = if strict_two_digit_hour {
        hh.len() == 2
    } else {
        (1..=2).contains(&hh.len())
    };
    if !valid_h_len || !hh.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let h: u32 = hh.parse().ok()?;
    let m: u32 = mm.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some((h * 60 + m, format!("{h:02}:{m:02}")))
}

fn qos_levels_json() -> Value {
    json!({
        "cs5": "1:11",
        "ef": "1:11",
        "cs4": "1:12",
        "af41": "1:12",
        "cs0": "1:13",
        "af11": "1:14",
        "cs2": "1:14",
        "cs1": "1:15",
    })
}

fn normalize_qos_days(raw: &Value) -> Option<Vec<u32>> {
    let mut seen = HashSet::new();
    let mut days = Vec::new();
    match raw {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            for tok in trimmed.split(',') {
                let ts = tok.trim();
                if ts.is_empty() || !ts.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                let d: u32 = ts.parse().ok()?;
                if !(1..=7).contains(&d) {
                    return None;
                }
                if seen.insert(d) {
                    days.push(d);
                }
            }
        }
        Value::Array(arr) => {
            if arr.is_empty() {
                return None;
            }
            for item in arr {
                let d = val_u64_opt(Some(item)).and_then(|v| u32::try_from(v).ok())?;
                if !(1..=7).contains(&d) {
                    return None;
                }
                if seen.insert(d) {
                    days.push(d);
                }
            }
        }
        _ => return None,
    }
    if days.is_empty() {
        return None;
    }
    days.sort_unstable();
    Some(days)
}

/// Exact v3 `devapps.lua` `normalize_schedule` (ISO weekdays `1=Mon..7=Sun`).
fn normalize_qos_schedule(raw: &Value) -> Option<QosSchedule> {
    let (start_raw, stop_raw, days_raw): (&str, &str, Option<Value>) = match raw {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("always") {
                return None;
            }
            let (win, d_opt) = match trimmed.split_once('@') {
                Some((w, d)) => (w.trim(), Some(Value::String(d.to_string()))),
                None => (trimmed, None),
            };
            let (st, en) = win.split_once('-')?;
            if en.contains('-') {
                return None;
            }
            (st.trim(), en.trim(), d_opt)
        }
        Value::Object(map) => {
            let st = map.get("start").and_then(Value::as_str)?;
            let en = map
                .get("stop")
                .or_else(|| map.get("end"))
                .and_then(Value::as_str)?;
            let d_opt = map.get("days").filter(|v| !v.is_null()).cloned();
            (st, en, d_opt)
        }
        _ => return None,
    };

    let (start_min, start_fmt) = parse_hm_minutes(start_raw, true)?;
    let (stop_min, stop_fmt) = parse_hm_minutes(stop_raw, true)?;
    if start_min == stop_min {
        return None;
    }

    let days = match days_raw {
        Some(ref dv) => normalize_qos_days(dv)?,
        None => vec![1, 2, 3, 4, 5, 6, 7],
    };

    Some(QosSchedule {
        start: start_fmt,
        stop: stop_fmt,
        days,
    })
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

fn is_qos_schedule_active_at(sched: &QosSchedule, now_ts: i64) -> bool {
    let (Some((start_min, _)), Some((stop_min, _))) = (
        parse_hm_minutes(&sched.start, true),
        parse_hm_minutes(&sched.stop, true),
    ) else {
        return true;
    };
    if start_min == stop_min {
        return true;
    }
    let (wday, hour, min) = local_wday_hm(now_ts);
    let iso_wday = if wday == 0 { 7 } else { wday };
    let prev_wday = if iso_wday == 1 { 7 } else { iso_wday - 1 };
    let cur_min = hour * 60 + min;

    if start_min < stop_min {
        sched.days.contains(&iso_wday) && (start_min..stop_min).contains(&cur_min)
    } else {
        (sched.days.contains(&iso_wday) && cur_min >= start_min)
            || (sched.days.contains(&prev_wday) && cur_min < stop_min)
    }
}

fn normalize_game_mode(mode: &str) -> Option<&'static str> {
    match mode {
        "both" | "or" => Some("or"),
        "and" => Some("and"),
        "small" => Some("small"),
        "ports" => Some("ports"),
        _ => None,
    }
}

fn format_game_extra_ports(raw: Option<&Value>) -> String {
    match raw {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => {
            let mut parts = Vec::new();
            for item in arr {
                let s = match item {
                    Value::String(st) => st.trim().to_string(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                };
                if !s.is_empty() {
                    parts.push(s);
                }
            }
            parts.join(", ")
        }
        _ => String::new(),
    }
}

fn dscp_name(dscp: u64) -> String {
    match dscp {
        0 => "cs0".to_string(),
        8 => "cs1".to_string(),
        10 => "af11".to_string(),
        12 => "af12".to_string(),
        14 => "af13".to_string(),
        16 => "cs2".to_string(),
        18 => "af21".to_string(),
        20 => "af22".to_string(),
        22 => "af23".to_string(),
        24 => "cs3".to_string(),
        26 => "af31".to_string(),
        28 => "af32".to_string(),
        30 => "af33".to_string(),
        32 => "cs4".to_string(),
        34 => "af41".to_string(),
        36 => "af42".to_string(),
        38 => "af43".to_string(),
        40 => "cs5".to_string(),
        44 => "cs6".to_string(),
        46 => "ef".to_string(),
        48 => "cs7".to_string(),
        _ => format!("0x{dscp:02x}"),
    }
}

fn tc_class_name(cls: &str) -> String {
    match cls {
        "1:11" => "realtime (highest)".to_string(),
        "1:12" => "high".to_string(),
        "1:13" => "default".to_string(),
        "1:14" => "low".to_string(),
        "1:15" => "bulk (lowest)".to_string(),
        _ => cls.to_string(),
    }
}

async fn run_cmd_bounded(prog: &str, args: &[&str], limit: Duration) -> String {
    let fut = Command::new(prog).args(args).output();
    match timeout(limit, fut).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

fn extract_quoted_after<'a>(line: &'a str, marker: &str) -> Option<&'a str> {
    let idx = line.find(marker)?;
    let rest = &line[idx + marker.len()..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn extract_counter_packets(line: &str) -> Option<(u64, u64)> {
    let idx = line.find("counter packets ")?;
    let mut toks = line[idx + "counter packets ".len()..].split_whitespace();
    let pkts: u64 = toks.next()?.parse().ok()?;
    let bytes = match toks.next() {
        Some("bytes") => toks.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
        _ => 0,
    };
    Some((pkts, bytes))
}

fn parse_gameqos_nft_hits(raw: &str) -> BTreeMap<String, u64> {
    let mut hits: BTreeMap<String, u64> = BTreeMap::new();
    for line in raw.lines() {
        let Some(tag) = extract_quoted_after(line, "comment \"game:") else {
            continue;
        };
        let Some((pkts, _)) = extract_counter_packets(line) else {
            continue;
        };
        *hits.entry(tag.to_string()).or_insert(0) += pkts;
    }
    hits
}

fn extract_nft_cls(line: &str) -> Option<String> {
    if let Some(tok) = line
        .split_once("ip dscp set ")
        .and_then(|(_, rest)| rest.split_whitespace().next())
    {
        return Some(tok.to_string());
    }
    if let Some((_, rest)) = line.split_once("meta priority set ") {
        let tok: String = rest
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == ':')
            .collect();
        if !tok.is_empty() {
            return Some(tok);
        }
    }
    None
}

fn parse_tagview_nft_rules(raw: &str) -> Vec<Value> {
    let mut rules = Vec::new();
    for line in raw.lines() {
        let Some(cm) = extract_quoted_after(line, "comment \"") else {
            continue;
        };
        let Some((pkts, bytes)) = extract_counter_packets(line) else {
            continue;
        };
        let mut item = Map::new();
        item.insert("tag".to_string(), Value::String(cm.to_string()));
        item.insert("packets".to_string(), json!(pkts));
        item.insert("bytes".to_string(), json!(bytes));
        if let Some(cls) = extract_nft_cls(line) {
            item.insert("cls".to_string(), Value::String(cls));
        }
        rules.push(Value::Object(item));
    }
    rules
}

fn parse_tagview_qos_queues(
    qdisc_raw: &str,
    class_raw: &str,
) -> (Vec<Value>, &'static str, &'static str, String, bool) {
    let hfsc_classes = parse_tagview_tc_classes(class_raw);
    if !hfsc_classes.is_empty() {
        return (hfsc_classes, "qosmate", "hfsc", String::new(), true);
    }
    if let Some(cake) = parse_cake_qdisc(qdisc_raw) {
        let cls: Vec<Value> = cake
            .tins
            .into_iter()
            .map(|t| {
                json!({
                    "cls": t.cls,
                    "name": t.name,
                    "packets": t.pkts,
                    "bytes": t.bytes,
                    "drops": t.drops,
                    "av_delay": t.av_delay,
                    "pk_delay": t.pk_delay,
                })
            })
            .collect();
        return (cls, "sqm", "cake", cake.mode, cake.dscp_aware);
    }
    (Vec::new(), "none", "none", String::new(), false)
}

fn parse_tagview_tc_classes(raw: &str) -> Vec<Value> {
    let mut classes: HashMap<String, (String, u64, u64)> = HashMap::new();
    let mut pending: Option<String> = None;

    for line in raw.lines() {
        if let Some(idx) = line.find("class hfsc ") {
            let rest = &line[idx + "class hfsc ".len()..];
            let cls: String = rest
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == ':')
                .collect();
            if !cls.is_empty() {
                classes
                    .entry(cls.clone())
                    .or_insert_with(|| (tc_class_name(&cls), 0, 0));
                pending = Some(cls);
                continue;
            }
        }
        if let Some(idx) = line.find("Sent ") {
            let mut toks = line[idx + "Sent ".len()..].split_whitespace();
            let b = toks.next().and_then(|s| s.parse::<u64>().ok());
            let kw1 = toks.next();
            let p = toks.next().and_then(|s| s.parse::<u64>().ok());
            let kw2 = toks.next();
            let (Some(bytes), Some("bytes"), Some(pkts), Some("pkt")) = (b, kw1, p, kw2) else {
                continue;
            };
            let Some(cls) = pending.take() else {
                continue;
            };
            if let Some(entry) = classes.get_mut(&cls) {
                entry.1 = pkts;
                entry.2 = bytes;
            }
        }
    }

    let mut clist: Vec<(String, String, u64, u64)> = classes
        .into_iter()
        .filter(|(id, _)| id != "1:" && id != "1:1")
        .map(|(id, (name, packets, bytes))| (id, name, packets, bytes))
        .collect();
    clist.sort_by(|a, b| a.0.cmp(&b.0));

    clist
        .into_iter()
        .map(|(cls, name, packets, bytes)| {
            json!({
                "cls": cls,
                "name": name,
                "packets": packets,
                "bytes": bytes,
            })
        })
        .collect()
}

fn parse_tagview_conntrack<F, D>(
    raw: &str,
    is_lan: F,
    mut resolve_domain: D,
) -> (Vec<Value>, u64, Vec<MarkedFlow>, u64)
where
    F: Fn(&str) -> bool,
    D: FnMut(&str) -> String,
{
    let mut marks: HashMap<u64, DscpAgg> = HashMap::new();
    let mut total_flows: u64 = 0;
    let mut marked_total: u64 = 0;
    let mut marked_flows: Vec<MarkedFlow> = Vec::new();

    for line in raw.lines() {
        let mark_val = line.split_whitespace().find_map(|tok| {
            tok.strip_prefix("mark=")
                .and_then(|rest| rest.parse::<u64>().ok())
        });
        let Some(m) = mark_val else {
            continue;
        };

        total_flows += 1;
        let dscp = m % 64;
        let dn = dscp_name(dscp);
        let is_marked = (m - dscp) >= 128;

        let entry = marks.entry(dscp).or_insert_with(|| DscpAgg {
            dscp,
            name: dn.clone(),
            marked: is_marked,
            count: 0,
        });
        entry.count += 1;

        if dscp == 0 {
            continue;
        }

        let mut tokens = line.split_whitespace();
        let (Some("ipv4"), Some("2"), Some(proto)) = (tokens.next(), tokens.next(), tokens.next())
        else {
            continue;
        };

        let mut s_ip: Option<&str> = None;
        let mut d_ip: Option<&str> = None;
        let mut rs_ip: Option<&str> = None;
        let mut rd_ip: Option<&str> = None;
        let mut s_port: u16 = 0;
        let mut d_port: u16 = 0;
        let mut rd_port: u16 = 0;
        let mut tot_bytes: u64 = 0;

        let mut src_count: u8 = 0;
        let mut got_orig_sport = false;
        let mut got_orig_dport = false;
        let mut got_rep_dport = false;

        for tok in tokens {
            if let Some(v) = tok.strip_prefix("src=") {
                src_count += 1;
                if src_count == 1 {
                    s_ip = Some(v);
                } else if src_count == 2 {
                    rs_ip = Some(v);
                }
            } else if let Some(v) = tok.strip_prefix("dst=") {
                if src_count <= 1 && d_ip.is_none() {
                    d_ip = Some(v);
                } else if src_count >= 2 && rd_ip.is_none() {
                    rd_ip = Some(v);
                }
            } else if let Some(v) = tok.strip_prefix("sport=") {
                if src_count <= 1 && !got_orig_sport {
                    s_port = v.parse().unwrap_or(0);
                    got_orig_sport = true;
                }
            } else if let Some(v) = tok.strip_prefix("dport=") {
                if src_count <= 1 && !got_orig_dport {
                    d_port = v.parse().unwrap_or(0);
                    got_orig_dport = true;
                } else if src_count >= 2 && !got_rep_dport {
                    rd_port = v.parse().unwrap_or(0);
                    got_rep_dport = true;
                }
            } else if let Some(b) = tok.strip_prefix("bytes=").and_then(|v| v.parse::<u64>().ok()) {
                tot_bytes = tot_bytes.saturating_add(b);
            }
        }

        let (Some(orig_src), Some(orig_dst)) = (s_ip, d_ip) else {
            continue;
        };

        let (client_ip, rem_ip, rem_port) = if is_lan(orig_src) {
            (orig_src, orig_dst, d_port)
        } else if is_lan(orig_dst) {
            (
                orig_dst,
                orig_src,
                if s_port > 0 { s_port } else { d_port },
            )
        } else if let Some(rep_s) = rs_ip.filter(|&ip| is_lan(ip)) {
            (
                rep_s,
                rd_ip.unwrap_or(orig_src),
                if rd_port > 0 { rd_port } else { s_port },
            )
        } else {
            (orig_src, orig_dst, d_port)
        };

        let domain = resolve_domain(rem_ip);
        marked_total += 1;
        marked_flows.push(MarkedFlow {
            dscp,
            dscp_name: dn,
            proto: proto.to_string(),
            src: client_ip.to_string(),
            dst: rem_ip.to_string(),
            dport: rem_port,
            domain,
            bytes: tot_bytes,
        });
    }

    let mut dscp_vec: Vec<DscpAgg> = marks.into_values().collect();
    dscp_vec.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.dscp.cmp(&b.dscp)));
    let dscp_json: Vec<Value> = dscp_vec
        .into_iter()
        .map(|d| {
            json!({
                "dscp": d.dscp,
                "name": d.name,
                "marked": d.marked,
                "count": d.count,
            })
        })
        .collect();

    marked_flows.sort_by(|a, b| {
        Reverse(a.bytes)
            .cmp(&Reverse(b.bytes))
            .then_with(|| Reverse(a.dscp).cmp(&Reverse(b.dscp)))
            .then_with(|| a.dst.cmp(&b.dst))
    });
    marked_flows.truncate(MAX_MARKED_FLOWS);

    (dscp_json, total_flows, marked_flows, marked_total)
}

fn tail_lines(path: &Path, limit: usize) -> Vec<String> {
    if limit == 0 {
        return Vec::new();
    }
    let Some(raw) = read_string_bounded(path, 256 * 1024) else {
        return Vec::new();
    };
    let lines: Vec<String> = raw.lines().map(str::to_string).collect();
    if lines.len() <= limit {
        lines
    } else {
        lines[lines.len() - limit..].to_vec()
    }
}

fn read_priority_lines(path: &Path) -> (Vec<String>, HashSet<String>) {
    let mut list = Vec::new();
    let mut set = HashSet::new();
    let Some(raw) = read_string_bounded(path, 256 * 1024) else {
        return (list, set);
    };
    for line in raw.lines() {
        let s = line.trim_end_matches('\r').trim();
        if !s.is_empty() && !s.starts_with('#') {
            set.insert(s.to_ascii_lowercase());
            list.push(s.to_string());
        }
    }
    (list, set)
}

fn host_in_priority(host: &str, pri_set: &HashSet<String>) -> bool {
    let h = host.to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    if pri_set.contains(&h) {
        return true;
    }
    let mut rest = h.as_str();
    while let Some((_, suffix)) = rest.split_once('.') {
        if pri_set.contains(suffix) {
            return true;
        }
        rest = suffix;
    }
    false
}

fn is_autodirect_running() -> bool {
    if read_trimmed(Path::new("/var/run/zora-autodirect.lock/pid"))
        .and_then(|pid_s| pid_s.parse::<u32>().ok())
        .is_some_and(pid_alive)
    {
        return true;
    }
    proc_find_pid_by_cmdline(&scan_procs(), "zora-autodirect").is_some()
}

// =============================================================================
// Unit Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{DnsSample, EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    static POLICY_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TestDir {
        root: PathBuf,
    }

    impl TestDir {
        fn new(tag: &str) -> Self {
            let n = POLICY_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "zora-policy-test-{tag}-{}-{n}",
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

    async fn build_policy_dispatcher(state_dir: &Path, tmp_dir: &Path) -> ZoraDispatcher {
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
            dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
            uci_dir: tmp_dir.join("uci"),
            run_nft_selfcheck: false,
            read_only: false,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    /// Construct a Unix timestamp for a specific local `(year, month, day, hour, min)`.
    #[allow(deprecated)]
    fn make_local_ts(year: i32, month: i32, day: i32, hour: i32, min: i32) -> i64 {
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        tm.tm_year = year - 1900;
        tm.tm_mon = month - 1;
        tm.tm_mday = day;
        tm.tm_hour = hour;
        tm.tm_min = min;
        tm.tm_sec = 0;
        tm.tm_isdst = -1;
        unsafe { libc::mktime(&mut tm) as i64 }
    }

    #[tokio::test]
    async fn test_rpc_grouplist_policy_normalization_and_members() {
        let dir = TestDir::new("grouplist");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(tmp.join("uci")).unwrap();

        fs::write(
            tmp.join("dhcp.leases"),
            "1700000000 aa:bb:cc:dd:ee:01 192.168.1.101 lease-phone *\n\
             1700000000 aa:bb:cc:dd:ee:02 192.168.1.102 * *\n",
        )
        .unwrap();
        fs::write(
            tmp.join("uci").join("dhcp"),
            "config host\n\
             \toption name 'static-phone'\n\
             \toption mac 'AA:BB:CC:DD:EE:01'\n\
             \toption ip '192.168.1.51'\n\
             config host\n\
             \toption name 'iot-cam'\n\
             \toption mac 'aa:bb:cc:dd:ee:03'\n\
             \toption ip '192.168.1.53'\n",
        )
        .unwrap();
        fs::write(
            state.join("groups.json"),
            json!({
                "seq": 3,
                "groups": [
                    {
                        "id": 1,
                        "name": "Kids",
                        "macs": ["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:03"],
                        "schedules": [1, 2],
                        "policy": { "scope": "wan_only", "allow_dhcp": false, "allow_dns": false }
                    },
                    {
                        "id": 2,
                        "name": "IoT",
                        "macs": ["aa:bb:cc:dd:ee:02"],
                        "policy": {
                            "scope": "infra_only",
                            "action": "drop",
                            "allow_ping": "1",
                            "allow_local_ports": "8080, 53, 8080, 443, invalid, 70000"
                        }
                    },
                    {
                        "id": 3,
                        "name": "Quarantine",
                        "macs": [],
                        "policy": "full_isolate"
                    }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;
        let res = disp.rpc_grouplist();
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        let groups = res["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 3);

        // Group 1: wan_only forces allow_dhcp=true & allow_ping=true, honors allow_dns=false
        assert_eq!(groups[0]["count"], 2);
        assert_eq!(groups[0]["schedules"], json!([1, 2]));
        assert_eq!(groups[0]["members"][0]["host"], "static-phone");
        assert_eq!(groups[0]["members"][0]["ip"], "192.168.1.101");
        assert_eq!(groups[0]["members"][1]["host"], "iot-cam");
        assert_eq!(groups[0]["members"][1]["ip"], "192.168.1.53");
        assert_eq!(groups[0]["policy"]["scope"], "wan_only");
        assert_eq!(groups[0]["policy"]["action"], "reject");
        assert_eq!(groups[0]["policy"]["allow_dhcp"], true);
        assert_eq!(groups[0]["policy"]["allow_dns"], false);
        assert_eq!(groups[0]["policy"]["allow_ping"], true);
        assert_eq!(groups[0]["policy"]["allow_local_ports"], "");

        // Group 2: infra_only sorts & dedups allow_local_ports
        assert_eq!(groups[1]["policy"]["scope"], "infra_only");
        assert_eq!(groups[1]["policy"]["action"], "drop");
        assert_eq!(groups[1]["policy"]["allow_ping"], true);
        assert_eq!(groups[1]["policy"]["allow_local_ports"], "53,443,8080");
        assert!(groups[1]["members"][0].get("host").is_none());
        assert_eq!(groups[1]["members"][0]["ip"], "192.168.1.102");

        // Group 3: full_isolate string shorthand
        assert_eq!(groups[2]["policy"]["scope"], "full_isolate");
        assert_eq!(groups[2]["policy"]["action"], "drop");
        assert_eq!(groups[2]["policy"]["allow_dhcp"], false);
        assert_eq!(groups[2]["policy"]["allow_dns"], false);
        assert_eq!(groups[2]["policy"]["allow_lan_fwd"], false);
    }

    #[tokio::test]
    async fn test_rpc_schedlist_overnight_and_bound_groups() {
        let dir = TestDir::new("schedlist");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        // 2026-12-28 is Monday (tm_wday = 1), 2026-12-29 is Tuesday (tm_wday = 2)
        let mon_2330 = make_local_ts(2026, 12, 28, 23, 30);
        let tue_0630 = make_local_ts(2026, 12, 29, 6, 30);
        let tue_0700 = make_local_ts(2026, 12, 29, 7, 0);
        let mon_1400 = make_local_ts(2026, 12, 28, 14, 0);

        fs::write(
            state.join("groups.json"),
            json!({
                "groups": [
                    { "id": 1, "name": "Kids", "macs": [], "schedules": [1, 1, 2] },
                    { "id": 2, "name": "Tablets", "macs": [], "schedules": ["1"] }
                ]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("schedule.json"),
            json!({
                "seq": 3,
                "rules": [
                    { "id": 1, "name": "Bedtime", "days": [1], "start": "23:00", "stop": "07:00" },
                    { "id": 2, "mac": "aa:bb:cc:dd:ee:01", "name": "Study", "days": [1], "start": "13:00", "stop": "15:00", "enabled": true },
                    { "id": 3, "mac": "", "name": "Disabled", "days": [0,1,2,3,4,5,6], "start": "00:00", "stop": "23:59", "enabled": false }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;

        // Monday 23:30: Bedtime (overnight) active, Study inactive, Disabled inactive
        let r1 = disp.build_schedlist_at(mon_2330);
        assert_eq!(r1["success"], true);
        assert_eq!(r1["running"], true);
        let rules1 = r1["rules"].as_array().unwrap();
        assert_eq!(rules1.len(), 3);
        assert_eq!(rules1[0]["is_template"], true);
        assert!(rules1[0].get("mac").is_none());
        assert_eq!(rules1[0]["enabled"], true);
        assert_eq!(rules1[0]["active"], true);
        assert_eq!(rules1[0]["bound_groups"], json!(["Kids", "Tablets"]));
        assert_eq!(rules1[1]["is_template"], false);
        assert_eq!(rules1[1]["mac"], "aa:bb:cc:dd:ee:01");
        assert_eq!(rules1[1]["active"], false);
        assert_eq!(rules1[1]["bound_groups"], json!(["Kids"]));
        assert_eq!(rules1[2]["is_template"], true);
        assert!(rules1[2].get("mac").is_none());
        assert_eq!(rules1[2]["enabled"], false);
        assert_eq!(rules1[2]["active"], false);

        // Tuesday 06:30: Monday overnight window still active via previous weekday
        let r2 = disp.build_schedlist_at(tue_0630);
        assert_eq!(r2["rules"][0]["active"], true);

        // Tuesday 07:00: half-open end boundary -> inactive
        let r3 = disp.build_schedlist_at(tue_0700);
        assert_eq!(r3["rules"][0]["active"], false);

        // Monday 14:00: Study active, Bedtime inactive
        let r4 = disp.build_schedlist_at(mon_1400);
        assert_eq!(r4["rules"][0]["active"], false);
        assert_eq!(r4["rules"][1]["active"], true);
    }

    #[tokio::test]
    async fn test_rpc_portlist_and_portpresets() {
        let dir = TestDir::new("ports");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        fs::write(
            tmp.join("dhcp.leases"),
            "1700000000 aa:bb:cc:dd:ee:10 192.168.1.110 nas-box *\n",
        )
        .unwrap();
        fs::write(
            state.join("ports.json"),
            json!({
                "seq": 2,
                "rules": [
                    { "id": 1, "mac": "aa:bb:cc:dd:ee:10", "proto": "tcp", "port": 445, "note": "preset:smb" },
                    { "id": 2, "mac": "aa:bb:cc:dd:ee:99", "proto": "udp", "port": 53, "enabled": false }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;

        let pl = disp.rpc_portlist();
        assert_eq!(pl["success"], true);
        assert_eq!(pl["running"], true);
        assert_eq!(pl["count"], 2);
        assert_eq!(pl["rules"][0]["enabled"], true);
        assert_eq!(pl["rules"][0]["direction"], "forward");
        assert_eq!(pl["rules"][0]["host"], "nas-box");
        assert_eq!(pl["rules"][1]["enabled"], false);
        assert_eq!(pl["rules"][1]["direction"], "forward");
        assert!(pl["rules"][1].get("host").is_none());

        let pp = disp.rpc_portpresets();
        assert_eq!(pp["success"], true);
        assert_eq!(pp["running"], true);
        let presets = pp["presets"].as_array().unwrap();
        assert_eq!(presets.len(), 4);
        let map: HashMap<&str, &str> = presets
            .iter()
            .map(|p| (p["name"].as_str().unwrap(), p["ports"].as_str().unwrap()))
            .collect();
        assert_eq!(map.get("iot"), Some(&"tcp/23 tcp/445 tcp/3389 tcp/8080"));
        assert_eq!(map.get("smb"), Some(&"tcp/445 tcp/139"));
        assert_eq!(map.get("remote"), Some(&"tcp/22 tcp/3389 tcp/5900"));
        assert_eq!(
            map.get("router_admin"),
            Some(&"tcp/22 tcp/80 tcp/443 tcp/8622 tcp/9530 tcp/1443")
        );
        let admin = presets.iter().find(|p| p["name"] == "router_admin").unwrap();
        assert_eq!(admin["direction"], "input");
        assert_eq!(
            admin["description"],
            "Block router admin ports (SSH/LuCI/Panel/Proxy)"
        );
    }

    #[tokio::test]
    async fn test_rpc_qoslist_dscp_block_schedule_and_levels() {
        let dir = TestDir::new("qoslist");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        // 2026-12-28 is Monday (ISO weekday 1)
        let mon_2230 = make_local_ts(2026, 12, 28, 22, 30);
        let mon_1200 = make_local_ts(2026, 12, 28, 12, 0);

        fs::write(
            state.join("app_ips.json"),
            json!({
                "Steam": ["1.1.1.1", "2.2.2.2", "3.3.3.3"],
                "TikTok": ["4.4.4.4"]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("app_qos.json"),
            json!({
                "seq": 3,
                "rules": [
                    { "id": 1, "ip": "192.168.1.50", "app": "Steam", "dscp": "cs5" },
                    {
                        "id": 2,
                        "ip": "192.168.1.60",
                        "app": "TikTok",
                        "dscp": "block",
                        "action": "block",
                        "schedule": { "start": "22:00", "stop": "07:00", "days": [1, 2, 3, 4, 5] }
                    },
                    {
                        "id": 3,
                        "app": "TikTok",
                        "action": "block"
                    }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;

        let res_night = disp.build_qoslist_at(mon_2230);
        assert_eq!(res_night["success"], true);
        assert_eq!(res_night["running"], true);
        assert_eq!(res_night["levels"]["cs5"], "1:11");
        assert_eq!(res_night["levels"]["ef"], "1:11");
        assert_eq!(res_night["levels"]["cs4"], "1:12");
        assert_eq!(res_night["levels"]["af41"], "1:12");
        assert_eq!(res_night["levels"]["cs0"], "1:13");
        assert_eq!(res_night["levels"]["af11"], "1:14");
        assert_eq!(res_night["levels"]["cs2"], "1:14");
        assert_eq!(res_night["levels"]["cs1"], "1:15");

        let rules = res_night["rules"].as_array().unwrap();
        assert_eq!(rules.len(), 3);

        // Rule 1: default action "dscp", keeps dscp, no schedule, active_now=true
        assert_eq!(rules[0]["action"], "dscp");
        assert_eq!(rules[0]["dscp"], "cs5");
        assert!(rules[0].get("schedule").is_none());
        assert_eq!(rules[0]["schedule_str"], "");
        assert_eq!(rules[0]["active_now"], true);
        assert_eq!(rules[0]["ips"], 3);

        // Rule 2: block with schedule -> omits dscp, includes schedule + schedule_str
        assert_eq!(rules[1]["action"], "block");
        assert!(rules[1].get("dscp").is_none());
        assert_eq!(rules[1]["schedule_str"], "22:00-07:00@1,2,3,4,5");
        assert_eq!(rules[1]["active_now"], true);
        assert_eq!(rules[1]["ips"], 1);

        // Rule 3: block without schedule -> always active
        assert_eq!(rules[2]["action"], "block");
        assert!(rules[2].get("dscp").is_none());
        assert_eq!(rules[2]["schedule_str"], "");
        assert_eq!(rules[2]["active_now"], true);

        // Monday 12:00 -> Rule 2 outside window
        let res_noon = disp.build_qoslist_at(mon_1200);
        assert_eq!(res_noon["rules"][1]["active_now"], false);
        assert_eq!(res_noon["rules"][2]["active_now"], true);
    }

    #[tokio::test]
    async fn test_rpc_gameqosget_and_nft_hit_parser() {
        let dir = TestDir::new("gameqos");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        fs::write(
            state.join("gameqos.json"),
            json!({
                "enabled": true,
                "mode": "both",
                "extra_ports": ["3074", "27015-27030"],
                "interval": 15,
                "devices": [
                    { "ip": "192.168.1.50", "name": "PS5", "mode": "both", "max_len": 400 },
                    { "ip": "192.168.1.51", "name": "PC", "dscp": "CS4", "note": "Moonlight", "mode": "and", "extra_ports": "udp/3074" }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;
        let res = disp.rpc_gameqosget().await;
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["enabled"], true);
        assert_eq!(res["interval"], 15);
        assert_eq!(res["hits"], json!({}));

        let devs = res["devices"].as_array().unwrap();
        assert_eq!(devs.len(), 2);
        assert_eq!(devs[0]["dscp"], "ef");
        assert!(devs[0].get("note").is_none());
        assert_eq!(devs[0]["mode"], "or");
        assert_eq!(devs[0]["max_len"], 400);
        assert_eq!(devs[0]["extra_ports"], "3074, 27015-27030");
        assert_eq!(devs[1]["dscp"], "cs4");
        assert_eq!(devs[1]["note"], "Moonlight");
        assert_eq!(devs[1]["mode"], "and");
        assert_eq!(devs[1]["max_len"], 512);
        assert_eq!(devs[1]["extra_ports"], "udp/3074");

        // Verify nft hit parser directly (including multi-tier game:{dscp}:... comments)
        let nft_sample = "\
            \tip saddr 192.168.1.50 udp length <= 400 counter packets 12 bytes 3000 ip dscp set cs5 comment \"game:192.168.1.50\"\n\
            \tip saddr 192.168.1.50 udp dport 3074 counter packets 8 bytes 1600 ip dscp set cs5 comment \"game:192.168.1.50\"\n\
            \tip saddr 192.168.1.51 counter packets 5 bytes 500 ip dscp set ef comment \"game:pc\"\n\
            \tip saddr 192.168.1.51 udp dport 47984-48010 ip dscp set cs4 counter packets 9 bytes 900 comment \"game:cs4:udp-ports:192.168.1.51\"\n";
        let hits = parse_gameqos_nft_hits(nft_sample);
        assert_eq!(hits.get("192.168.1.50"), Some(&20));
        assert_eq!(hits.get("pc"), Some(&5));
        assert_eq!(hits.get("cs4:udp-ports:192.168.1.51"), Some(&9));
    }

    #[tokio::test]
    async fn test_rpc_tagview_conntrack_and_parsers() {
        let dir = TestDir::new("tagview");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let now = now_unix_secs();

        // Populate DNS fallback file + eBPF DNS sample
        fs::write(
            tmp.join("zora-dns-ips.json"),
            json!({
                "1.1.1.1": { "h": "one.one.one.one", "t": now }
            })
            .to_string(),
        )
        .unwrap();

        // Conntrack lines:
        // 1) mark=0 -> cs0, marked=false
        // 2) mark=168 (128+40) -> cs5, marked=true, bytes=3000+7000=10000
        // 3) mark=174 (128+46) -> ef, marked=true, bytes=500+1500=2000
        fs::write(
            tmp.join("nf_conntrack"),
            "ipv4     2 tcp      6 100 src=192.168.1.10 dst=9.9.9.9 sport=40000 dport=443 packets=1 bytes=100 src=9.9.9.9 dst=192.168.1.10 sport=443 dport=40000 packets=1 bytes=100 mark=0 use=2\n\
             ipv4     2 udp     17  29 src=192.168.1.50 dst=1.1.1.1 sport=51000 dport=3074 packets=10 bytes=3000 src=1.1.1.1 dst=192.168.1.50 sport=3074 dport=51000 packets=12 bytes=7000 mark=168 use=2\n\
             ipv4     2 udp     17  29 src=192.168.1.50 dst=8.8.8.8 sport=52000 dport=443 packets=4 bytes=500 src=8.8.8.8 dst=192.168.1.50 sport=443 dport=52000 packets=6 bytes=1500 mark=174 use=2\n",
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;
        disp.ebpf.restore_dns_sample(DnsSample {
            ip: "8.8.8.8".to_string(),
            host: "dns.google".to_string(),
            cnames: vec![],
            ts: now,
            ifindex: 2,
        });

        let res = disp.rpc_tagview().await;
        assert_eq!(res["success"], true);
        assert_eq!(res["running"], true);
        assert_eq!(res["total_flows"], 3);
        assert_eq!(res["marked_total"], 2);
        assert_eq!(res["dscp"].as_array().unwrap().len(), 3);

        let flows = res["marked_flows"].as_array().unwrap();
        assert_eq!(flows.len(), 2);
        // Sorted by bytes desc: 1.1.1.1 (10000) before 8.8.8.8 (2000)
        assert_eq!(flows[0]["dst"], "1.1.1.1");
        assert_eq!(flows[0]["dscp"], 40);
        assert_eq!(flows[0]["dscp_name"], "cs5");
        assert_eq!(flows[0]["bytes"], 10000);
        assert_eq!(flows[0]["domain"], "one.one.one.one");
        assert!(flows[0].get("geo").is_some());

        assert_eq!(flows[1]["dst"], "8.8.8.8");
        assert_eq!(flows[1]["dscp"], 46);
        assert_eq!(flows[1]["dscp_name"], "ef");
        assert_eq!(flows[1]["bytes"], 2000);
        assert_eq!(flows[1]["domain"], "dns.google");

        // Verify nft rule & tc class parsers directly
        let nft_rules = parse_tagview_nft_rules(
            "ip saddr 192.168.1.50 counter packets 10 bytes 2048 ip dscp set cs5 comment \"game:ps5\"\n\
             ip daddr 1.1.1.1 counter packets 3 bytes 120 meta priority set 1:12 comment \"prio\"\n",
        );
        assert_eq!(nft_rules.len(), 2);
        assert_eq!(nft_rules[0]["tag"], "game:ps5");
        assert_eq!(nft_rules[0]["packets"], 10);
        assert_eq!(nft_rules[0]["bytes"], 2048);
        assert_eq!(nft_rules[0]["cls"], "cs5");
        assert_eq!(nft_rules[1]["cls"], "1:12");

        let tc_classes = parse_tagview_tc_classes(
            "class hfsc 1: root\n Sent 999 bytes 9 pkt\n\
             class hfsc 1:1 parent 1:\n Sent 999 bytes 9 pkt\n\
             class hfsc 1:13 parent 1:1\n Sent 5000 bytes 50 pkt\n\
             class hfsc 1:11 parent 1:1\n Sent 1200 bytes 12 pkt\n",
        );
        assert_eq!(tc_classes.len(), 2);
        assert_eq!(tc_classes[0]["cls"], "1:11");
        assert_eq!(tc_classes[0]["name"], "realtime (highest)");
        assert_eq!(tc_classes[0]["bytes"], 1200);
        assert_eq!(tc_classes[0]["packets"], 12);
        assert_eq!(tc_classes[1]["cls"], "1:13");
        assert_eq!(tc_classes[1]["name"], "default");

        let cake_qdisc = "\
qdisc cake 8001: root refcnt 2 bandwidth 50Mbit diffserv4 nat
 Sent 53964000 bytes 50290 pkt (dropped 12, overlimits 0 requeues 0)
                  Bulk  Best Effort        Video        Voice
  pk_delay          2ms         15ms          4ms        350us
  av_delay        400us          3ms        800us         90us
  pkts             1200        45000         3200          890
  bytes         1500000     50000000      2400000        64000
  drops               0           12            0            0
";
        let (cake_cls, eng, qd, ds, aware) = parse_tagview_qos_queues(cake_qdisc, "");
        assert_eq!(eng, "sqm");
        assert_eq!(qd, "cake");
        assert_eq!(ds, "diffserv4");
        assert!(aware);
        assert_eq!(cake_cls.len(), 4);
        assert_eq!(cake_cls[0]["cls"], "cake:voice");
        assert_eq!(cake_cls[0]["name"], "realtime (highest)");
        assert_eq!(cake_cls[3]["cls"], "cake:bulk");
    }

    #[tokio::test]
    async fn test_rpc_wllist_knownlist_proxylist_autoget_and_autodirectview() {
        let dir = TestDir::new("access");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(tmp.join("uci")).unwrap();

        fs::write(
            tmp.join("dhcp.leases"),
            "1700000000 aa:bb:cc:dd:ee:01 192.168.1.20 lease-mac *\n",
        )
        .unwrap();
        fs::write(
            tmp.join("uci").join("dhcp"),
            "config host\n\
             \toption name 'static-mac'\n\
             \toption mac 'aa:bb:cc:dd:ee:01'\n\
             \toption ip '192.168.1.10'\n",
        )
        .unwrap();

        // whitelist
        fs::write(
            state.join("whitelist.json"),
            json!({ "macs": ["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02"] }).to_string(),
        )
        .unwrap();

        // known + pending
        fs::write(
            state.join("known_devices.json"),
            json!({
                "aa:bb:cc:dd:ee:01": { "first": 1000, "assumed": false },
                "aa:bb:cc:dd:ee:02": true
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("pending.json"),
            json!({
                "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.20", "first": 9999 },
                "aa:bb:cc:dd:ee:03": { "ip": "192.168.1.30", "host": "guest-a", "first": 2000 },
                "aa:bb:cc:dd:ee:04": { "ip": "192.168.1.40", "first": 3000 }
            })
            .to_string(),
        )
        .unwrap();

        // trusted proxies
        fs::write(
            state.join("trusted_proxies.json"),
            json!({
                "192.168.1.5": true,
                "10.0.0.2": true,
                "192.168.1.1": true
            })
            .to_string(),
        )
        .unwrap();

        // autodirect priority + dry log
        fs::write(
            state.join("autodirect-priority.txt"),
            "# comment\nexample.com\n\nfoo.cn\n",
        )
        .unwrap();
        fs::write(tmp.join("zora-autodirect-dry.log"), "line1\nline2\n").unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;

        // 8. wllist
        let wl = disp.rpc_wllist();
        assert_eq!(wl["success"], true);
        assert_eq!(wl["running"], true);
        assert_eq!(wl["count"], 2);
        assert_eq!(wl["macs"][0]["host"], "static-mac");
        assert_eq!(wl["macs"][0]["ip"], "192.168.1.20");
        assert!(wl["macs"][1].get("host").is_none());

        // 9. knownlist (skips already-trusted aa:..:01, sorts desc by first then asc by mac)
        let kl = disp.rpc_knownlist();
        assert_eq!(kl["success"], true);
        assert_eq!(kl["running"], true);
        assert_eq!(kl["trusted"], 2);
        assert_eq!(kl["pending_count"], 2);
        assert_eq!(kl["pending"][0]["mac"], "aa:bb:cc:dd:ee:04");
        assert_eq!(kl["pending"][0]["first"], 3000);
        assert!(kl["pending"][0].get("host").is_none());
        assert_eq!(kl["pending"][1]["mac"], "aa:bb:cc:dd:ee:03");
        assert_eq!(kl["pending"][1]["host"], "guest-a");

        // 10. proxylist (sorted lexicographically)
        let px = disp.rpc_proxylist();
        assert_eq!(px["success"], true);
        assert_eq!(px["running"], true);
        assert_eq!(
            px["proxies"],
            json!([
                { "ip": "10.0.0.2" },
                { "ip": "192.168.1.1" },
                { "ip": "192.168.1.5" }
            ])
        );

        // 11. autoget defaults (missing auto.json)
        let ag_def = disp.rpc_autoget();
        assert_eq!(ag_def["success"], true);
        assert_eq!(ag_def["running"], true);
        assert_eq!(ag_def["enabled"], true);
        assert_eq!(ag_def["threshold"], 5);
        assert_eq!(ag_def["window"], 600);
        assert_eq!(ag_def["ttl"], 86400);
        assert_eq!(ag_def["ssh_password"], true);
        assert_eq!(ag_def["ssh_user"], true);
        assert_eq!(ag_def["web_auth"], true);
        assert_eq!(ag_def["imported"], false);

        // autoget with custom ttl=0 (never expire) and disabled flags
        fs::write(
            state.join("auto.json"),
            json!({
                "enabled": false,
                "threshold": 10,
                "ttl": 0,
                "web_auth": false,
                "imported": true
            })
            .to_string(),
        )
        .unwrap();
        let ag_custom = disp.rpc_autoget();
        assert_eq!(ag_custom["enabled"], false);
        assert_eq!(ag_custom["threshold"], 10);
        assert_eq!(ag_custom["window"], 600);
        assert_eq!(ag_custom["ttl"], 0);
        assert_eq!(ag_custom["ssh_password"], true);
        assert_eq!(ag_custom["web_auth"], false);
        assert_eq!(ag_custom["imported"], true);

        // 12. autodirectview has all v3 fields, normalized 10-field config, dry_run & priorities
        let adv = disp.rpc_autodirectview().await;
        assert_eq!(adv["success"], true);
        assert_eq!(adv["running"], true);
        for key in [
            "available",
            "writable",
            "engine",
            "engine_label",
            "reason",
            "enabled",
            "run_hour",
            "config",
            "dry_run",
            "groups",
            "candidates",
            "priorities",
            "last_run",
        ] {
            assert!(adv.get(key).is_some(), "missing autodirectview key: {key}");
        }
        assert_eq!(adv["dry_run"]["log"], json!(["line1", "line2"]));
        assert_eq!(adv["run_hour"], 2);
        assert_eq!(adv["config"]["enabled"], false);
        assert_eq!(adv["config"]["source_group"], "Final");
        assert_eq!(adv["config"]["target_group"], "AutoDirect");
        assert_eq!(adv["config"]["exclude"], json!([]));
        assert_eq!(adv["config"]["run_hour"], 2);
        assert_eq!(adv["config"]["max_new"], 40);
        assert_eq!(adv["config"]["retest_max"], 10);
        assert_eq!(adv["config"]["retry_days"], 7);
        assert_eq!(adv["config"]["tls_max"], 5.0);
        assert_eq!(adv["config"]["probe_timeout"], 12);

        // When a proxy engine is active, priorities are populated
        fs::write(
            tmp.join("zora-proxy-engine.json"),
            r#"{"engine":"openclash","label":"OpenClash"}"#,
        )
        .unwrap();
        disp.invalidate_path(&tmp.join("zora-proxy-engine.json"));
        let adv_active = disp.rpc_autodirectview().await;
        assert_eq!(adv_active["available"], true);
        assert_eq!(adv_active["writable"], false);
        assert_eq!(adv_active["engine"], "openclash");
        assert_eq!(adv_active["engine_label"], "OpenClash");
        assert_eq!(adv_active["priorities"], json!(["example.com", "foo.cn"]));
    }

    #[tokio::test]
    async fn test_rpc_autodirectview_full_parity() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dir = TestDir::new("autodirect-parity");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        // Start a mock Honk API returning /api/v1/groups
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let srv = tokio::spawn(async move {
            let body = r#"{"groups":[{"name":"Final"},{"name":"AutoDirect"},{"name":"CustomSrc"},{"name":"bad group"},"Final"]}"#;
            for _ in 0..3 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        fs::write(
            tmp.join("zora-proxy-engine.json"),
            json!({
                "engine": "honk",
                "label": "Honk",
                "api": format!("http://{addr}")
            })
            .to_string(),
        )
        .unwrap();

        // Partial config -> should fill remaining 9 defaults
        fs::write(
            state.join("autodirect.json"),
            json!({ "source_group": "CustomSrc" }).to_string(),
        )
        .unwrap();

        fs::write(
            state.join("autodirect-priority.txt"),
            "# comment\nexample.com\nexact.org\n",
        )
        .unwrap();
        fs::write(state.join("autodirect.log"), "run line 1\nrun line 2\n").unwrap();

        // final_seen: seen excludes seen.example.com; pending has overlap + tie-break candidates
        fs::write(
            state.join("final_seen.json"),
            json!({
                "seen": { "seen.example.com": 1700000000 },
                "pending": {
                    "seen.example.com": { "b": 999999, "n": 99 },
                    "sub.example.com": { "b": 1000, "n": 5 },
                    "tie-b.net": { "b": 5000, "n": 2 },
                    "tie-a.net": { "b": 5000, "n": 2 },
                    "tie-hits.net": { "b": 5000, "n": 4 }
                }
            })
            .to_string(),
        )
        .unwrap();

        // appstats.ph: object g sums Final+Match+CustomSrc; string g matches Match; non-matching ignored
        fs::write(
            state.join("appstats.json"),
            json!({
                "ph": {
                    "seen.example.com": { "g": "Final", "b": 888888 },
                    "sub.example.com": { "g": { "Final": 4000, "CustomSrc": 2000, "Direct": 99999 }, "b": 105999 },
                    "exact.org": { "g": "Match", "b": 7000 },
                    "direct-only.com": { "g": "Direct", "b": 50000 }
                }
            })
            .to_string(),
        )
        .unwrap();

        // Case 1: explicit last_run with consecutive_failures
        fs::write(
            state.join("autodirect_state.json"),
            json!({
                "updated": 1700000100,
                "members": { "a.com": 1, "b.com": 2 },
                "rejected": { "r.com": 1 },
                "last_run": {
                    "ts": 1700000099,
                    "status": "fail",
                    "error": "probe timeout",
                    "added": 1,
                    "dropped": 2,
                    "tested": 10,
                    "consecutive_failures": 3
                }
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;
        let v1 = disp.rpc_autodirectview().await;
        assert_eq!(v1["success"], true);
        assert_eq!(v1["available"], true);
        assert_eq!(v1["engine"], "honk");
        assert_eq!(v1["engine_label"], "Honk");
        assert_eq!(v1["groups"], json!(["AutoDirect", "CustomSrc", "Final"]));
        assert_eq!(v1["config"]["source_group"], "CustomSrc");
        assert_eq!(v1["config"]["target_group"], "AutoDirect");
        assert_eq!(v1["config"]["run_hour"], 2);
        assert_eq!(v1["config"]["max_new"], 40);
        assert_eq!(v1["config"].as_object().unwrap().len(), 10);

        // Candidates sorted by (bytes DESC, hits DESC, domain ASC):
        // 1. exact.org: 7000, hits 1, in_priority true (exact match)
        // 2. sub.example.com: max(1000, 4000+2000)=6000, hits 5 (preserved from pending), in_priority true (subdomain match)
        // 3. tie-hits.net: 5000, hits 4, in_priority false
        // 4. tie-a.net: 5000, hits 2, in_priority false
        // 5. tie-b.net: 5000, hits 2, in_priority false
        assert_eq!(
            v1["candidates"],
            json!([
                { "domain": "exact.org", "bytes": 7000, "hits": 1, "in_priority": true },
                { "domain": "sub.example.com", "bytes": 6000, "hits": 5, "in_priority": true },
                { "domain": "tie-hits.net", "bytes": 5000, "hits": 4, "in_priority": false },
                { "domain": "tie-a.net", "bytes": 5000, "hits": 2, "in_priority": false },
                { "domain": "tie-b.net", "bytes": 5000, "hits": 2, "in_priority": false }
            ])
        );

        assert_eq!(v1["last_run"]["updated"], 1700000100);
        assert_eq!(v1["last_run"]["members_count"], 2);
        assert_eq!(v1["last_run"]["rejected_count"], 1);
        assert_eq!(v1["last_run"]["ts"], 1700000099);
        assert_eq!(v1["last_run"]["status"], "fail");
        assert_eq!(v1["last_run"]["error"], "probe timeout");
        assert_eq!(v1["last_run"]["added"], 1);
        assert_eq!(v1["last_run"]["dropped"], 2);
        assert_eq!(v1["last_run"]["tested"], 10);
        assert_eq!(v1["last_run"]["consecutive_failures"], 3);
        assert_eq!(v1["last_run"]["log"], json!(["run line 1", "run line 2"]));

        // Case 2: last_run absent, last_summary is a non-empty string
        fs::write(
            state.join("autodirect_state.json"),
            json!({
                "updated": 1700000200,
                "members": {},
                "rejected": {},
                "last_summary": "honk api unreachable"
            })
            .to_string(),
        )
        .unwrap();
        disp.invalidate_path(&state.join("autodirect_state.json"));
        let v2 = disp.rpc_autodirectview().await;
        assert_eq!(v2["last_run"]["status"], "warn");
        assert_eq!(v2["last_run"]["error"], "honk api unreachable");
        assert_eq!(v2["last_run"]["ts"], 1700000200);

        // Case 3: last_run empty object, last_summary is an object with summary + consecutive_failures
        fs::write(
            state.join("autodirect_state.json"),
            json!({
                "updated": 1700000300,
                "members": {},
                "rejected": {},
                "last_run": {},
                "last_summary": {
                    "ts": 1700000290,
                    "status": "degraded",
                    "summary": "partial reload",
                    "added": 4,
                    "dropped": 1,
                    "tested": 12,
                    "consecutive_failures": 2
                }
            })
            .to_string(),
        )
        .unwrap();
        disp.invalidate_path(&state.join("autodirect_state.json"));
        let v3 = disp.rpc_autodirectview().await;
        assert_eq!(v3["last_run"]["ts"], 1700000290);
        assert_eq!(v3["last_run"]["status"], "degraded");
        assert_eq!(v3["last_run"]["error"], "partial reload");
        assert_eq!(v3["last_run"]["added"], 4);
        assert_eq!(v3["last_run"]["dropped"], 1);
        assert_eq!(v3["last_run"]["tested"], 12);
        assert_eq!(v3["last_run"]["consecutive_failures"], 2);

        // Case 4: filters out AutoDirect member-covered subdomains and excluded domains
        fs::write(
            state.join("autodirect_state.json"),
            json!({
                "updated": 1700000400,
                "members": {
                    "domain(suffix: xboxlive.com)": { "via": "title.mgt.xboxlive.com" },
                    "domain(full: exact-direct.test)": {}
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("autodirect.json"),
            json!({
                "enabled": true,
                "source_group": "CustomSrc",
                "target_group": "AutoDirect",
                "exclude": ["skip-me.test"]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            state.join("manual_routes.json"),
            json!({ "Routed-By-Hand.Test": "Dev" }).to_string(),
        )
        .unwrap();
        fs::write(
            state.join("appstats.json"),
            json!({
                "ph": {
                    "title.mgt.xboxlive.com": { "g": "Final", "b": 99999 },
                    "exact-direct.test": { "g": "Final", "b": 88888 },
                    "sub.skip-me.test": { "g": "Final", "b": 77777 },
                    "routed-by-hand.test": { "g": "Final", "b": 66666 },
                    "still-found.test": { "g": "Final", "b": 1234 }
                }
            })
            .to_string(),
        )
        .unwrap();
        disp.invalidate_path(&state.join("autodirect_state.json"));
        disp.invalidate_path(&state.join("autodirect.json"));
        disp.invalidate_path(&state.join("manual_routes.json"));
        disp.invalidate_path(&state.join("appstats.json"));
        let v_filtered = disp.rpc_autodirectview().await;
        let filtered_doms: Vec<&str> = v_filtered["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["domain"].as_str())
            .collect();
        assert!(!filtered_doms.contains(&"title.mgt.xboxlive.com"));
        assert!(!filtered_doms.contains(&"exact-direct.test"));
        assert!(!filtered_doms.contains(&"sub.skip-me.test"));
        assert!(!filtered_doms.contains(&"routed-by-hand.test"));
        assert!(filtered_doms.contains(&"still-found.test"));

        srv.await.unwrap();
    }

    #[test]
    fn test_mihomo_and_singbox_autodirect_adapter_helpers() {
        // 1. Mihomo provider matching & YAML path extraction
        let provs = json!({
            "remote-cn": { "vehicleType": "HTTP", "behavior": "domain", "format": "yaml" },
            "zora_autodirect": { "vehicleType": "File", "behavior": "domain", "format": "text" }
        });
        assert_eq!(
            match_mihomo_rule_provider(provs.as_object().unwrap(), "zora-autodirect"),
            Some(MihomoRuleProviderMatch {
                name: "zora_autodirect".to_string(),
                behavior: Some("domain".to_string()),
                format: Some("text".to_string()),
                path: None,
            })
        );

        let provs_http_only = json!({
            "zora-autodirect": { "vehicleType": "HTTP", "behavior": "domain", "format": "yaml" }
        });
        assert_eq!(
            match_mihomo_rule_provider(provs_http_only.as_object().unwrap(), "zora-autodirect"),
            None
        );

        let yaml = "\
rule-providers:
  other:
    type: http
    path: ./other.yaml
  zora-autodirect:
    type: file
    behavior: domain
    format: yaml
    path: /etc/zora/providers/custom-ad.yaml # comment
rules:
  - RULE-SET,zora-autodirect,DIRECT
";
        assert_eq!(
            extract_yaml_rule_provider_info(yaml, "zora-autodirect"),
            Some(MihomoYamlProviderHint {
                path: Some("/etc/zora/providers/custom-ad.yaml".to_string()),
                behavior: Some("domain".to_string()),
                format: Some("yaml".to_string()),
            })
        );

        let mounted = build_mihomo_adapter_info(
            "mihomo",
            "Mihomo",
            provs.as_object(),
            Some(MihomoYamlProviderHint {
                path: Some("/etc/zora/providers/custom-ad.yaml".to_string()),
                behavior: Some("domain".to_string()),
                format: Some("yaml".to_string()),
            }),
            "zora-autodirect",
            None,
            true,
            true,
        );
        assert_eq!(mounted.adapter, "mihomo_rule_provider");
        assert!(mounted.mounted);
        assert!(mounted.writable);
        assert_eq!(mounted.provider_name, "zora_autodirect");
        assert_eq!(mounted.provider_path, "/etc/zora/providers/custom-ad.yaml");
        assert_eq!(mounted.provider_format, "text");
        assert!(mounted.mount_hint.is_empty());

        let unmounted = build_mihomo_adapter_info(
            "mihomo",
            "Nikki",
            provs_http_only.as_object(),
            None,
            "zora-autodirect",
            None,
            true,
            true,
        );
        assert!(!unmounted.mounted);
        assert!(!unmounted.writable);
        assert!(unmounted.mount_hint.contains("RULE-SET,zora-autodirect,DIRECT"));
        assert!(unmounted
            .mount_hint
            .contains("SAFE_PATHS=/etc/zora/providers"));
        assert!(!unmounted
            .mount_hint
            .contains("or place file under Mihomo home dir"));
        assert!(unmounted
            .mount_hint
            .contains("path: /etc/zora/providers/autodirect.yaml"));
        assert!(!unmounted.reason.is_empty());

        // 2. sing-box semver & fsnotify >= 1.10
        assert_eq!(parse_singbox_semver("1.9.7"), Some((1, 9)));
        assert!(!singbox_supports_fsnotify((1, 9)));
        assert_eq!(
            parse_singbox_semver("sing-box version 1.10.0-beta.1"),
            Some((1, 10))
        );
        assert!(singbox_supports_fsnotify((1, 10)));
        assert_eq!(parse_singbox_semver("v1.11.4"), Some((1, 11)));
        assert!(singbox_supports_fsnotify((1, 11)));
        assert!(singbox_supports_fsnotify((2, 0)));

        // 3. sing-box rule_set matching + mounted / unmounted / version < 1.10
        let sb_doc = json!({
            "route": {
                "rule_set": [
                    { "tag": "geosite-cn", "type": "remote", "format": "binary", "url": "https://example.invalid/cn.srs" },
                    { "tag": "zora-autodirect", "type": "local", "format": "source", "path": "/etc/zora/providers/autodirect.json" }
                ]
            }
        });
        let found_rs = find_singbox_autodirect_ruleset(&sb_doc, "zora-autodirect");
        assert_eq!(
            found_rs,
            Some((
                "zora-autodirect".to_string(),
                "/etc/zora/providers/autodirect.json".to_string(),
                "source".to_string()
            ))
        );

        let sb_ok = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.11.4",
            found_rs.clone(),
            "zora-autodirect",
            None,
            true,
            true,
            false,
        );
        assert_eq!(sb_ok.adapter, "singbox_rule_set");
        assert!(sb_ok.mounted);
        assert!(sb_ok.writable);
        assert_eq!(sb_ok.singbox_version, "1.11.4");

        // Binary format requires sing-box binary
        let sb_bin_missing = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.11.4",
            Some((
                "zora-autodirect".to_string(),
                "/etc/zora/providers/autodirect.srs".to_string(),
                "binary".to_string(),
            )),
            "zora-autodirect",
            None,
            true,
            true,
            false,
        );
        assert!(sb_bin_missing.mounted);
        assert!(!sb_bin_missing.writable);

        // sing-box < 1.10 rejects writable even when mounted
        let sb_old = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.9.8",
            found_rs,
            "zora-autodirect",
            None,
            true,
            true,
            true,
        );
        assert!(sb_old.mounted);
        assert!(!sb_old.writable);
        assert!(sb_old.reason.contains("1.9.8"));
        assert!(sb_old.reason.contains("< 1.10"));

        // Unmounted sing-box provides JSON mount_hint
        let sb_unmounted = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.11.4",
            None,
            "zora-autodirect",
            None,
            true,
            true,
            true,
        );
        assert!(!sb_unmounted.mounted);
        assert!(!sb_unmounted.writable);
        assert!(sb_unmounted.mount_hint.contains("\"rule_set\""));
        assert!(sb_unmounted.mount_hint.contains("zora-autodirect"));
    }

    #[test]
    fn test_provider_path_validation_confinement_and_symlinks() {
        // Syntactic rejections
        for bad in [
            "",
            "/etc/zora/providers",
            "/etc/zora/providers/",
            "/etc/zora/providers-evil/a.yaml",
            "autodirect.yaml",
            "./autodirect.yaml",
            "providers/autodirect.yaml",
            "/etc/passwd",
            "/etc/mihomo/providers/autodirect.yaml",
            "/etc/zora/providers/../passwd",
            "/etc/zora/providers/sub/../../passwd",
            "/etc/zora/providers/./autodirect.yaml",
            "/etc/zora/providers//autodirect.yaml",
            "/etc/zora/providers/sub/",
            "/etc/zora/providers/a\"b.yaml",
            "/etc/zora/providers/a'b.yaml",
            "/etc/zora/providers/a\\b.yaml",
            "/etc/zora/providers/a b.yaml",
            "/etc/zora/providers/a\tb.yaml",
            "/etc/zora/providers/a\nb.yaml",
            "/etc/zora/providers/a\rb.yaml",
            "/etc/zora/providers/a\x07b.yaml",
            "/etc/zora/providers/a\x7fb.yaml",
            "/etc/zora/providers/a;id.yaml",
            "/etc/zora/providers/a|id.yaml",
            "/etc/zora/providers/a$HOME.yaml",
            "/etc/zora/providers/a`id`.yaml",
        ] {
            assert!(
                !valid_provider_path(bad),
                "valid_provider_path must reject {bad:?}"
            );
        }

        // > 256 bytes rejected
        let too_long = format!("/etc/zora/providers/{}.yaml", "a".repeat(250));
        assert!(!valid_provider_path(&too_long));

        // Valid paths under /etc/zora/providers/
        assert!(valid_provider_path("/etc/zora/providers/autodirect.yaml"));
        assert!(valid_provider_path("/etc/zora/providers/sub/autodirect.json"));

        // Filesystem / symlink / regular-file validation in isolated TestDir
        let dir = TestDir::new("provider-confinement");
        let root = dir.path().join("providers");
        let outside = dir.path().join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let regular = root.join("autodirect.yaml");
        fs::write(&regular, "payload:\n").unwrap();
        assert!(
            validate_provider_path_in_root(&regular.to_string_lossy(), &root).is_ok(),
            "existing regular file under root must pass"
        );

        // New (not-yet-existing) filename under root and nested subdir must pass
        let new_file = root.join("fresh.json");
        assert!(validate_provider_path_in_root(&new_file.to_string_lossy(), &root).is_ok());
        let nested_new = root.join("sub").join("fresh.yaml");
        assert!(validate_provider_path_in_root(&nested_new.to_string_lossy(), &root).is_ok());

        // Directory target must be rejected
        let sub_dir = root.join("adir");
        fs::create_dir_all(&sub_dir).unwrap();
        assert!(validate_provider_path_in_root(&sub_dir.to_string_lossy(), &root).is_err());

        // Outside file rejected
        let ext_file = outside.join("secret.yaml");
        fs::write(&ext_file, "secret").unwrap();
        assert!(validate_provider_path_in_root(&ext_file.to_string_lossy(), &root).is_err());

        #[cfg(unix)]
        {
            // Symlink target pointing outside root -> rejected
            let sym_out = root.join("sym-out.yaml");
            std::os::unix::fs::symlink(&ext_file, &sym_out).unwrap();
            assert!(validate_provider_path_in_root(&sym_out.to_string_lossy(), &root).is_err());

            // Symlink target pointing inside root -> rejected
            let sym_in = root.join("sym-in.yaml");
            std::os::unix::fs::symlink(&regular, &sym_in).unwrap();
            assert!(validate_provider_path_in_root(&sym_in.to_string_lossy(), &root).is_err());

            // Dangling symlink target -> rejected
            let sym_dangling = root.join("sym-dangling.yaml");
            std::os::unix::fs::symlink(outside.join("nonexistent.yaml"), &sym_dangling).unwrap();
            assert!(
                validate_provider_path_in_root(&sym_dangling.to_string_lossy(), &root).is_err()
            );

            // Symlink parent directory -> rejected (even for non-existent child)
            let sym_parent = root.join("sym-parent");
            std::os::unix::fs::symlink(&outside, &sym_parent).unwrap();
            let under_sym_parent = sym_parent.join("new.yaml");
            assert!(
                validate_provider_path_in_root(&under_sym_parent.to_string_lossy(), &root).is_err()
            );

            // Symlinked allowed_root -> rejected
            let sym_root = dir.path().join("sym-providers");
            std::os::unix::fs::symlink(&outside, &sym_root).unwrap();
            let under_sym_root = sym_root.join("autodirect.yaml");
            assert!(
                validate_provider_path_in_root(&under_sym_root.to_string_lossy(), &sym_root)
                    .is_err()
            );

            // Mounted Mihomo & sing-box adapters reject symlink target -> mounted=true, writable=false
            let provs = json!({
                "zora-autodirect": {
                    "vehicleType": "File",
                    "behavior": "domain",
                    "format": "YamlRule",
                    "path": sym_out.to_string_lossy().to_string(),
                }
            });
            let m_sym = build_mihomo_adapter_info_in_root(
                "mihomo",
                "Mihomo",
                provs.as_object(),
                None,
                "zora-autodirect",
                None,
                true,
                true,
                &root,
            );
            assert!(m_sym.mounted);
            assert!(!m_sym.writable);
            assert!(m_sym.reason.contains("symlink"));

            let sb_sym = build_singbox_adapter_info_in_root(
                "singbox",
                "sing-box",
                "1.14.12",
                Some((
                    "zora-autodirect".to_string(),
                    sym_out.to_string_lossy().to_string(),
                    "source".to_string(),
                )),
                "zora-autodirect",
                None,
                true,
                true,
                true,
                &root,
            );
            assert!(sb_sym.mounted);
            assert!(!sb_sym.writable);
            assert!(sb_sym.reason.contains("symlink"));
        }
    }

    #[test]
    fn test_mihomo_strict_behavior_format_and_path_validation() {
        let mk_provs = |beh: Option<&str>, fmt: Option<&str>, path: Option<&str>| {
            let mut obj = Map::new();
            obj.insert("vehicleType".to_string(), json!("File"));
            if let Some(b) = beh {
                obj.insert("behavior".to_string(), json!(b));
            }
            if let Some(f) = fmt {
                obj.insert("format".to_string(), json!(f));
            }
            if let Some(p) = path {
                obj.insert("path".to_string(), json!(p));
            }
            let mut m = Map::new();
            m.insert("zora-autodirect".to_string(), Value::Object(obj));
            m
        };

        // behavior="ipcidr" -> mounted=true, writable=false
        let p_ipcidr = mk_provs(
            Some("ipcidr"),
            Some("yaml"),
            Some("/etc/zora/providers/autodirect.yaml"),
        );
        let r_ipcidr = build_mihomo_adapter_info(
            "mihomo",
            "Mihomo",
            Some(&p_ipcidr),
            None,
            "zora-autodirect",
            None,
            true,
            true,
        );
        assert!(r_ipcidr.mounted);
        assert!(!r_ipcidr.writable);
        assert!(r_ipcidr.reason.contains("ipcidr"));

        // missing/unknown behavior -> mounted=true, writable=false
        let p_nobeh = mk_provs(None, Some("yaml"), Some("/etc/zora/providers/autodirect.yaml"));
        let r_nobeh = build_mihomo_adapter_info(
            "mihomo",
            "Mihomo",
            Some(&p_nobeh),
            None,
            "zora-autodirect",
            None,
            true,
            true,
        );
        assert!(r_nobeh.mounted);
        assert!(!r_nobeh.writable);

        // format="mrs" and format="MrsRule" -> mounted=true, writable=false, NEVER coerced to yaml
        for bad_fmt in ["mrs", "MrsRule", "mrsrule", "json"] {
            let p = mk_provs(
                Some("domain"),
                Some(bad_fmt),
                Some("/etc/zora/providers/autodirect.mrs"),
            );
            let r = build_mihomo_adapter_info(
                "mihomo",
                "Mihomo",
                Some(&p),
                None,
                "zora-autodirect",
                None,
                true,
                true,
            );
            assert!(r.mounted, "format={bad_fmt} should be mounted");
            assert!(!r.writable, "format={bad_fmt} must not be writable");
            assert_ne!(
                r.provider_format, "yaml",
                "format={bad_fmt} must never be coerced to yaml"
            );
            assert!(r.reason.contains("Unsupported Mihomo rule-provider"));
        }

        // .mrs path extension with absent format -> mounted=true, writable=false
        let p_mrs_ext = mk_provs(Some("domain"), None, Some("/etc/zora/providers/autodirect.mrs"));
        let r_mrs_ext = build_mihomo_adapter_info(
            "mihomo",
            "Mihomo",
            Some(&p_mrs_ext),
            None,
            "zora-autodirect",
            None,
            true,
            true,
        );
        assert!(r_mrs_ext.mounted);
        assert!(!r_mrs_ext.writable);
        assert_ne!(r_mrs_ext.provider_format, "yaml");

        // Supported combinations: domain/classical x YamlRule/TextRule/yaml/yml/text -> writable=true
        for (beh, fmt, expected_norm) in [
            ("domain", "YamlRule", "yaml"),
            ("Domain", "yaml", "yaml"),
            ("domain", "yml", "yaml"),
            ("domain", "TextRule", "text"),
            ("Classical", "text", "text"),
            ("classical", "TextRule", "text"),
        ] {
            let p = mk_provs(
                Some(beh),
                Some(fmt),
                Some("/etc/zora/providers/autodirect.yaml"),
            );
            let r = build_mihomo_adapter_info(
                "mihomo",
                "Mihomo",
                Some(&p),
                None,
                "zora-autodirect",
                None,
                true,
                true,
            );
            assert!(r.mounted, "beh={beh} fmt={fmt} should be mounted");
            assert!(r.writable, "beh={beh} fmt={fmt} should be writable: {}", r.reason);
            assert_eq!(r.provider_format, expected_norm);
        }

        // Mounted provider with path outside /etc/zora/providers/ -> mounted=true, writable=false
        let p_outside = mk_provs(
            Some("domain"),
            Some("YamlRule"),
            Some("/etc/mihomo/providers/autodirect.yaml"),
        );
        let r_outside = build_mihomo_adapter_info(
            "mihomo",
            "Mihomo",
            Some(&p_outside),
            None,
            "zora-autodirect",
            None,
            true,
            true,
        );
        assert!(r_outside.mounted);
        assert!(!r_outside.writable);
        assert!(r_outside.reason.contains("/etc/zora/providers/"));
    }

    #[test]
    fn test_singbox_version_fail_closed_and_mount_hint_escaping() {
        let valid_rs = Some((
            "zora-autodirect".to_string(),
            "/etc/zora/providers/autodirect.json".to_string(),
            "source".to_string(),
        ));

        // Unknown version -> writable=false, reason distinguishes unknown version (no "< 1.10")
        for unk_ver in ["", "   ", "dev-snapshot"] {
            let r = build_singbox_adapter_info(
                "singbox",
                "sing-box",
                unk_ver,
                valid_rs.clone(),
                "zora-autodirect",
                None,
                true,
                true,
                true,
            );
            assert!(r.mounted);
            assert!(!r.writable);
            assert!(
                r.reason.contains("Unable to determine sing-box version"),
                "unexpected unknown-version reason: {}",
                r.reason
            );
            assert!(
                !r.reason.contains("< 1.10"),
                "unknown-version reason must not contain '< 1.10': {}",
                r.reason
            );
        }

        // Known < 1.10 -> writable=false with version + "< 1.10"
        let r_old = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.9.7",
            valid_rs.clone(),
            "zora-autodirect",
            None,
            true,
            true,
            true,
        );
        assert!(r_old.mounted);
        assert!(!r_old.writable);
        assert!(r_old.reason.contains("1.9.7"));
        assert!(r_old.reason.contains("< 1.10"));

        // >= 1.10 (1.14.12) -> writable=true
        let r_ok = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.14.12",
            valid_rs,
            "zora-autodirect",
            None,
            true,
            true,
            true,
        );
        assert!(r_ok.mounted);
        assert!(r_ok.writable);
        assert!(r_ok.reason.is_empty());

        // Mounted sing-box with path outside /etc/zora/providers/ -> mounted=true, writable=false
        let r_outside = build_singbox_adapter_info(
            "singbox",
            "sing-box",
            "1.14.12",
            Some((
                "zora-autodirect".to_string(),
                "/etc/sing-box/autodirect.json".to_string(),
                "source".to_string(),
            )),
            "zora-autodirect",
            None,
            true,
            true,
            true,
        );
        assert!(r_outside.mounted);
        assert!(!r_outside.writable);
        assert!(r_outside.reason.contains("/etc/zora/providers/"));

        // build_singbox_mount_hint properly JSON-escapes quotes, backslashes, and newlines
        let tricky_name = "bad\"name\\with\nline";
        let tricky_path = "/etc/zora/providers/a\"b\\c\nd.json";
        let hint = build_singbox_mount_hint(tricky_name, tricky_path);
        let parsed: Value = serde_json::from_str(&hint).expect("mount_hint must be valid JSON");
        assert_eq!(parsed["route"]["rule_set"][0]["tag"], tricky_name);
        assert_eq!(parsed["route"]["rule_set"][0]["path"], tricky_path);
        assert_eq!(parsed["route"]["rules"][0]["rule_set"][0], tricky_name);
        assert_eq!(parsed["route"]["rules"][0]["outbound"], "direct");
    }

    #[tokio::test]
    async fn test_rpc_autodirectstatus_mihomo_mounted_vs_unmounted() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dir = TestDir::new("ad-status-mihomo");
        let state = dir.path().join("state");
        let tmp = dir.path().join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();

        let mounted_body = r#"{"providers":{"zora-autodirect":{"vehicleType":"File","behavior":"domain","format":"yaml"}}}"#;
        let unmounted_body = r#"{"providers":{"other":{"vehicleType":"HTTP","behavior":"domain"}}}"#;

        let srv = tokio::spawn(async move {
            for body in [mounted_body, unmounted_body] {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        fs::write(
            tmp.join("zora-proxy-engine.json"),
            json!({
                "engine": "mihomo",
                "label": "Mihomo",
                "api": format!("http://{addr}"),
                "clash_api": format!("http://{addr}")
            })
            .to_string(),
        )
        .unwrap();

        let disp = build_policy_dispatcher(&state, &tmp).await;

        let s1 = disp.rpc_autodirectstatus().await;
        assert_eq!(s1["success"], true);
        assert_eq!(s1["running"], true);
        assert_eq!(s1["engine"], "mihomo");
        assert_eq!(s1["engine_label"], "Mihomo");
        assert_eq!(s1["adapter"], "mihomo_rule_provider");
        assert_eq!(s1["mounted"], true);
        assert_eq!(s1["provider_name"], "zora-autodirect");
        assert_eq!(s1["provider_format"], "yaml");
        assert_eq!(s1["mount_hint"], "");
        assert!(s1["script_installed"].is_boolean());
        assert!(s1["jq_installed"].is_boolean());

        let s2 = disp.rpc_autodirectstatus().await;
        assert_eq!(s2["success"], true);
        assert_eq!(s2["adapter"], "mihomo_rule_provider");
        assert_eq!(s2["mounted"], false);
        assert_eq!(s2["writable"], false);
        assert!(s2["mount_hint"]
            .as_str()
            .unwrap()
            .contains("RULE-SET,zora-autodirect,DIRECT"));

        srv.await.unwrap();
    }
}
