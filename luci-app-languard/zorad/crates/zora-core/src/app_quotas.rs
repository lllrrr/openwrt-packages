//! Parental-control daily application duration quotas (`/etc/zora/app_quotas.json`).
//!
//! Uses explicit, user-curated **Custom App Groups** (`app_groups`, e.g. "游戏组", "社交组",
//! "儿童防沉迷") backed by Zora's existing app catalog (`apps.json` + observed ledger apps),
//! plus optional extra per-rule apps so users can combine any group(s) with individual apps
//! without relying on brittle automatic category guessing.
//!
//! Enforcement integrates declaratively with existing standalone reconcilers
//! (`zora_tag` app_block, `zora_limit` rate limit, `zora_block` device block) and
//! notification channels without ever running `fw4 reload` or `dnsmasq restart`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::params::{param_bool, param_str};
use crate::rpc::ZoraDispatcher;
use crate::state::{format_local_day, local_tm, normalize_mac, now_unix_secs, read_dhcp_leases};
use crate::write_util::{
    append_evlog, is_trusted_proxy_target, load_trusted_proxy_cidrs, read_json_object_fresh,
    try_read_json_object_fresh, write_json_atomic,
};

pub(crate) const APP_QUOTAS_FILE: &str = "app_quotas.json";
const MAX_APP_GROUPS: usize = 64;
const MAX_QUOTA_RULES: usize = 128;
const MAX_RULE_APPS: usize = 128;
const MAX_RULE_GROUPS: usize = 16;

/// Canonical AppID preset categories in deterministic UI display order.
const PRESET_APP_CATEGORIES: &[(&str, &str, &str)] = &[
    ("game", "游戏", "Games"),
    ("video", "视频", "Video"),
    ("social", "社交", "Social"),
    ("music", "音乐", "Music"),
    ("shopping", "购物", "Shopping"),
    ("work", "办公", "Work"),
    ("ai", "AI 工具", "AI"),
    ("cloud", "云盘", "Cloud"),
    ("dev", "开发", "Dev"),
];

fn is_safe_preset_class(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 48
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn format_extra_preset_class(cls: &str) -> (String, String) {
    match cls {
        "other" => ("其他".to_string(), "Other".to_string()),
        "web" => ("网页".to_string(), "Web".to_string()),
        "download" | "p2p" => ("下载".to_string(), "Download".to_string()),
        "news" => ("资讯".to_string(), "News".to_string()),
        "finance" => ("金融".to_string(), "Finance".to_string()),
        "edu" | "education" => ("教育".to_string(), "Education".to_string()),
        _ => {
            let label = cls
                .split(['_', '-'])
                .filter(|p| !p.is_empty())
                .map(|p| {
                    let mut chars = p.chars();
                    match chars.next() {
                        Some(first) => {
                            let mut s = first.to_uppercase().to_string();
                            s.push_str(chars.as_str());
                            s
                        }
                        None => String::new(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ");
            let fallback = if label.is_empty() {
                cls.to_string()
            } else {
                label
            };
            (fallback.clone(), fallback)
        }
    }
}

fn build_preset_groups_from_catalog(
    catalog: &[(String, String)],
) -> (Vec<Value>, HashMap<String, Vec<String>>) {
    let mut by_class: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (app_name, raw_cls) in catalog {
        let name = app_name.trim();
        let cls = raw_cls.trim().to_ascii_lowercase();
        if name.is_empty() || !is_safe_preset_class(&cls) {
            continue;
        }
        by_class.entry(cls).or_default().insert(name.to_string());
    }

    let mut out_json: Vec<Value> = Vec::new();
    let mut id_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut emitted: HashSet<String> = HashSet::new();

    for &(cls, zh, en) in PRESET_APP_CATEGORIES {
        if let Some(apps_set) = by_class.get(cls) {
            if apps_set.is_empty() {
                continue;
            }
            let apps: Vec<String> = apps_set.iter().cloned().collect();
            let id = format!("preset:{cls}");
            out_json.push(json!({
                "id": id,
                "class": cls,
                "name": zh,
                "name_en": en,
                "preset": true,
                "apps": apps,
            }));
            id_map.insert(id, apps);
            emitted.insert(cls.to_string());
        }
    }

    for (cls, apps_set) in by_class {
        if apps_set.is_empty() || emitted.contains(&cls) {
            continue;
        }
        let (zh, en) = format_extra_preset_class(&cls);
        let apps: Vec<String> = apps_set.into_iter().collect();
        let id = format!("preset:{cls}");
        out_json.push(json!({
            "id": id,
            "class": cls,
            "name": zh,
            "name_en": en,
            "preset": true,
            "apps": apps,
        }));
        id_map.insert(id, apps);
    }

    (out_json, id_map)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct AppGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub apps: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct AppQuotaRule {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// `"device"` (single MAC) or `"group"` (device group id from `groups.json`).
    pub target_type: String,
    /// Canonical lowercase MAC (`aa:bb:cc:dd:ee:ff`) or device group ID.
    pub target: String,
    /// Custom app group IDs from `app_groups` (e.g. `["ag_games"]`, `["ag_kids"]`).
    #[serde(default)]
    pub app_groups: Vec<String>,
    /// Optional explicit extra app names (e.g. `["王者荣耀", "小红书"]`).
    #[serde(default)]
    pub apps: Vec<String>,
    /// Daily active-minute budget (`5..=1440`).
    pub daily_limit_min: u32,
    /// Warning notification threshold in percent (`0` = off, or `50..=99`).
    #[serde(default = "default_warn_pct")]
    pub warn_pct: u8,
    /// Exceeded action: `"app_block"` | `"limit"` | `"block"` | `"notify"`.
    #[serde(default = "default_action")]
    pub action: String,
    /// Rate limit in kbps when `action == "limit"` (`16..=100000`).
    #[serde(default = "default_limit_kbps")]
    pub limit_kbps: u32,
    /// Active ISO weekdays (`1=Mon..=7=Sun`). Empty means every day.
    #[serde(default)]
    pub days: Vec<u8>,
    /// Local calendar day (`YYYY-MM-DD`) to which `bonus_min` applies.
    #[serde(default)]
    pub bonus_day: String,
    /// Temporary extra minutes granted for `bonus_day` (`0..=720`).
    #[serde(default)]
    pub bonus_min: u32,
}

fn default_true() -> bool {
    true
}

fn default_warn_pct() -> u8 {
    80
}

fn default_action() -> String {
    "app_block".to_string()
}

fn default_limit_kbps() -> u32 {
    128
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct AppQuotaDoc {
    #[serde(default = "default_ver")]
    pub v: u32,
    #[serde(default)]
    pub app_groups: Vec<AppGroup>,
    #[serde(default)]
    pub rules: Vec<AppQuotaRule>,
}

fn default_ver() -> u32 {
    1
}

/// Active kernel enforcement derived from exceeded app-duration quota rules.
/// Recomputed from scratch on every reconcile (never appended).
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct ActiveQuotaEnforcement {
    /// `(device_ipv4, app_name)` pairs injected into `zora_tag` app-block chains.
    pub app_blocks: BTreeSet<(String, String)>,
    /// `device_ipv4 -> rate_mbps` soft rate limits injected into `zora_limit`.
    pub limits: BTreeMap<String, f64>,
    /// `mac -> optional resolved_ip` temporary wan-only blocks injected into `zora_block`.
    pub block_macs: BTreeMap<String, Option<String>>,
}

impl ActiveQuotaEnforcement {
    fn fp_tag(&self) -> String {
        self.app_blocks
            .iter()
            .map(|(ip, app)| format!("{ip}={app}"))
            .collect::<Vec<_>>()
            .join("|")
    }

    fn fp_limit(&self) -> String {
        self.limits
            .iter()
            .map(|(ip, mbps)| format!("{ip}={:.4}", mbps))
            .collect::<Vec<_>>()
            .join("|")
    }

    fn fp_block(&self) -> String {
        self.block_macs
            .keys()
            .cloned()
            .collect::<Vec<_>>()
            .join("|")
    }
}

#[derive(Default)]
struct QuotaRuntimeState {
    day: String,
    notified: HashSet<String>,
    fp_tag: String,
    fp_limit: String,
    fp_block: String,
}

fn quota_runtime_map() -> &'static Mutex<HashMap<PathBuf, QuotaRuntimeState>> {
    static MAP: OnceLock<Mutex<HashMap<PathBuf, QuotaRuntimeState>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn iso_wday_from_ts(ts: i64) -> u8 {
    let (_, _, _, _, wday) = local_tm(ts);
    // local_tm wday: 0=Sun, 1=Mon..6=Sat -> ISO 1=Mon..7=Sun
    if wday == 0 {
        7
    } else {
        wday as u8
    }
}

fn is_safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 32
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_safe_app_label(s: &str) -> bool {
    let t = s.trim();
    !t.is_empty() && t.chars().count() <= 64 && !t.chars().any(|c| c.is_control())
}

fn sanitize_label(s: &str, max_chars: usize) -> String {
    s.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect()
}

fn parse_str_list(raw: Option<&Value>, max_items: usize) -> Vec<String> {
    let Some(val) = raw else {
        return Vec::new();
    };
    let mut out = Vec::new();
    match val {
        Value::Array(arr) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let t = s.trim();
                    if !t.is_empty() {
                        out.push(t.to_string());
                    }
                }
                if out.len() >= max_items {
                    break;
                }
            }
        }
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') {
                if let Ok(arr) = serde_json::from_str::<Vec<String>>(trimmed) {
                    for item in arr {
                        let t = item.trim();
                        if !t.is_empty() {
                            out.push(t.to_string());
                        }
                        if out.len() >= max_items {
                            break;
                        }
                    }
                    return out;
                }
            }
            for part in s.split([',', '\n']) {
                let t = part.trim();
                if !t.is_empty() {
                    out.push(t.to_string());
                }
                if out.len() >= max_items {
                    break;
                }
            }
        }
        _ => {}
    }
    out
}

fn parse_days_list(raw: Option<&Value>) -> Result<Vec<u8>, String> {
    let Some(val) = raw else {
        return Ok(Vec::new());
    };
    if val.is_null() {
        return Ok(Vec::new());
    }
    let mut set = BTreeSet::new();
    match val {
        Value::Array(arr) => {
            for item in arr {
                let n = item
                    .as_u64()
                    .or_else(|| item.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
                    .ok_or_else(|| "days must contain integers 1..7".to_string())?;
                if !(1..=7).contains(&n) {
                    return Err(format!("invalid weekday {n} (expected 1..7)"));
                }
                set.insert(n as u8);
            }
        }
        Value::String(s) => {
            for part in s.split([',', ' ']) {
                let t = part.trim();
                if t.is_empty() {
                    continue;
                }
                let n: u64 = t
                    .parse()
                    .map_err(|_| format!("invalid weekday '{t}' (expected 1..7)"))?;
                if !(1..=7).contains(&n) {
                    return Err(format!("invalid weekday {n} (expected 1..7)"));
                }
                set.insert(n as u8);
            }
        }
        _ => return Err("days must be an array or comma-separated string".to_string()),
    }
    Ok(set.into_iter().collect())
}

fn parse_u32_param(params: &Value, key: &str, default: u32) -> u32 {
    let Some(v) = params.get(key) else {
        return default;
    };
    if let Some(n) = v.as_u64() {
        return n.min(u32::MAX as u64) as u32;
    }
    if let Some(s) = v.as_str() {
        if let Ok(n) = s.trim().parse::<u32>() {
            return n;
        }
    }
    default
}

/// Resolve the deduplicated set of matched app names for a rule from its bound
/// custom `app_groups` plus any explicit extra `apps`.
pub(crate) fn resolve_rule_apps(
    rule: &AppQuotaRule,
    app_groups: &HashMap<String, &AppGroup>,
) -> BTreeSet<String> {
    let mut matched = BTreeSet::new();
    for gid in &rule.app_groups {
        if let Some(grp) = app_groups.get(gid) {
            for app in &grp.apps {
                let t = app.trim();
                if !t.is_empty() {
                    matched.insert(t.to_string());
                }
            }
        }
    }
    for app in &rule.apps {
        let t = app.trim();
        if !t.is_empty() {
            matched.insert(t.to_string());
        }
    }
    matched
}

struct EvaluatedRule {
    rule: AppQuotaRule,
    target_name: String,
    member_macs: Vec<String>,
    app_group_names: Vec<String>,
    resolved_apps: BTreeSet<String>,
    used_min: u32,
    effective_limit_min: u32,
    pct: u32,
    active_today: bool,
    status: &'static str, // "ok" | "warn" | "exceeded" | "inactive"
}

impl ZoraDispatcher {
    fn try_load_app_quotas_doc(&self) -> Result<AppQuotaDoc, String> {
        let path = self.state_path(APP_QUOTAS_FILE);
        let obj = try_read_json_object_fresh(&path, 8 * 1024 * 1024)?;
        if obj.is_empty() {
            return Ok(AppQuotaDoc {
                v: 1,
                app_groups: Vec::new(),
                rules: Vec::new(),
            });
        }
        serde_json::from_value(Value::Object(obj))
            .map_err(|e| format!("failed to parse {}: {e}", path.display()))
    }

    pub(crate) fn load_app_quotas_doc(&self) -> AppQuotaDoc {
        match self.try_load_app_quotas_doc() {
            Ok(doc) => doc,
            Err(e) => {
                tracing::warn!(error = %e, "app_quotas.json corrupt or unreadable; using empty fallback");
                AppQuotaDoc {
                    v: 1,
                    app_groups: Vec::new(),
                    rules: Vec::new(),
                }
            }
        }
    }

    fn save_app_quotas_doc(&self, doc: &AppQuotaDoc) -> Result<(), String> {
        let path = self.state_path(APP_QUOTAS_FILE);
        let val = serde_json::to_value(doc).map_err(|e| format!("serialize app_quotas: {e}"))?;
        write_json_atomic(&path, &val, 0o600)?;
        self.invalidate_path(&path);
        Ok(())
    }

    /// Build a canonical lowercase `mac -> ipv4` map from live devices and DHCP leases.
    fn build_mac_to_ipv4_map(&self) -> HashMap<String, String> {
        let mut map = HashMap::new();
        for l in read_dhcp_leases(&self.cfg.leases_path) {
            if let Some(m) = normalize_mac(&l.mac) {
                if !l.ip.is_empty() && l.ip.contains('.') && !l.ip.contains(':') {
                    map.insert(m, l.ip);
                }
            }
        }
        for dev in self.collect_devices_readonly() {
            if let Some(m) = normalize_mac(&dev.mac) {
                if !dev.ip.is_empty() && dev.ip.contains('.') && !dev.ip.contains(':') {
                    map.insert(m, dev.ip);
                }
            }
        }
        map
    }

    fn evaluate_quota_rules(
        &self,
        doc: &AppQuotaDoc,
        now_ts: i64,
    ) -> (String, Vec<(String, String)>, Vec<EvaluatedRule>) {
        let today = format_local_day(now_ts);
        let wday = iso_wday_from_ts(now_ts);

        let matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let mut catalog_map: BTreeMap<String, String> = matcher.app_catalog().into_iter().collect();

        let ledger = self.load_ledger_merged_range(&today, Some(&today), Some(&today));
        let dev_rows = ledger
            .days
            .get(&today)
            .map(|d| d.device_rows())
            .unwrap_or_default();

        // Build lookup maps: MAC -> { app -> mins } (plus IP fallback for ledger keys stored by IP)
        // and surface any ledger-observed app names into the UI picker catalog.
        let mut mins_by_key: HashMap<String, HashMap<String, u64>> = HashMap::new();
        for (dev_key, apps) in dev_rows {
            let norm_key = normalize_mac(&dev_key).unwrap_or(dev_key);
            let slot = mins_by_key.entry(norm_key).or_default();
            for (app, row) in apps {
                catalog_map.entry(app.clone()).or_default();
                if row.m > 0 {
                    *slot.entry(app).or_insert(0) += row.m;
                }
            }
        }
        // Also ensure any apps already saved inside user custom groups appear in catalog.
        for grp in &doc.app_groups {
            for app in &grp.apps {
                catalog_map.entry(app.clone()).or_default();
            }
        }

        let app_group_map: HashMap<String, &AppGroup> =
            doc.app_groups.iter().map(|g| (g.id.clone(), g)).collect();

        let groups_doc = read_json_object_fresh(&self.state_path("groups.json"));
        let names_doc = read_json_object_fresh(&self.state_path("names.json"));
        let mac_to_ip = self.build_mac_to_ipv4_map();

        let mut dev_group_map: HashMap<String, (String, Vec<String>)> = HashMap::new();
        if let Some(arr) = groups_doc.get("groups").and_then(Value::as_array) {
            for g in arr {
                let Some(gid) = g.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let gname = g
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(gid)
                    .to_string();
                let mut macs = Vec::new();
                if let Some(marr) = g.get("macs").and_then(Value::as_array) {
                    for mv in marr {
                        if let Some(m) = mv.as_str().and_then(normalize_mac) {
                            macs.push(m);
                        }
                    }
                }
                dev_group_map.insert(gid.to_string(), (gname, macs));
            }
        }

        let mut out = Vec::with_capacity(doc.rules.len());
        for rule in &doc.rules {
            let (target_name, member_macs) = if rule.target_type == "group" {
                match dev_group_map.get(&rule.target) {
                    Some((gn, ms)) => (gn.clone(), ms.clone()),
                    None => (rule.target.clone(), Vec::new()),
                }
            } else {
                let mac = normalize_mac(&rule.target).unwrap_or_else(|| rule.target.clone());
                let name = names_doc
                    .get(&mac)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| mac.clone());
                (name, vec![mac])
            };

            let app_group_names: Vec<String> = rule
                .app_groups
                .iter()
                .map(|gid| {
                    app_group_map
                        .get(gid)
                        .map(|g| g.name.clone())
                        .unwrap_or_else(|| gid.clone())
                })
                .collect();

            let resolved_apps = resolve_rule_apps(rule, &app_group_map);
            let mut used_u64 = 0u64;
            let mut seen_keys: HashSet<String> = HashSet::new();
            for mac in &member_macs {
                if seen_keys.insert(mac.clone()) {
                    if let Some(amap) = mins_by_key.get(mac) {
                        for app in &resolved_apps {
                            if let Some(&m) = amap.get(app) {
                                used_u64 = used_u64.saturating_add(m);
                            }
                        }
                    }
                }
                if let Some(ip) = mac_to_ip.get(mac) {
                    if seen_keys.insert(ip.clone()) {
                        if let Some(amap) = mins_by_key.get(ip) {
                            for app in &resolved_apps {
                                if let Some(&m) = amap.get(app) {
                                    used_u64 = used_u64.saturating_add(m);
                                }
                            }
                        }
                    }
                }
            }

            let bonus_active = if rule.bonus_day == today {
                rule.bonus_min
            } else {
                0
            };
            let eff_limit = rule.daily_limit_min.saturating_add(bonus_active).max(1);
            let used_min = used_u64.min(u32::MAX as u64) as u32;
            let pct = ((used_min as u64).saturating_mul(100) / (eff_limit as u64)).min(999) as u32;
            let active_today =
                rule.enabled && (rule.days.is_empty() || rule.days.contains(&wday));
            let status = if !active_today {
                "inactive"
            } else if used_min >= eff_limit {
                "exceeded"
            } else if rule.warn_pct > 0 && pct >= rule.warn_pct as u32 {
                "warn"
            } else {
                "ok"
            };

            out.push(EvaluatedRule {
                rule: rule.clone(),
                target_name,
                member_macs,
                app_group_names,
                resolved_apps,
                used_min,
                effective_limit_min: eff_limit,
                pct,
                active_today,
                status,
            });
        }

        let app_catalog: Vec<(String, String)> = catalog_map.into_iter().collect();
        (today, app_catalog, out)
    }

    /// Compute active kernel enforcement across all exceeded app-duration quotas.
    /// Never blocks whitelisted devices or trusted reverse proxies.
    pub(crate) fn active_quota_enforcement(&self, now_ts: i64) -> ActiveQuotaEnforcement {
        let doc = self.load_app_quotas_doc();
        if doc.rules.is_empty() {
            return ActiveQuotaEnforcement::default();
        }
        let (_, _, evals) = self.evaluate_quota_rules(&doc, now_ts);
        let mac_to_ip = self.build_mac_to_ipv4_map();
        let trusted_proxies = load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));

        let mut enf = ActiveQuotaEnforcement::default();
        for ev in evals {
            if ev.status != "exceeded" {
                continue;
            }
            match ev.rule.action.as_str() {
                "app_block" => {
                    for mac in &ev.member_macs {
                        if self.whitelist_has_fresh(mac) {
                            continue;
                        }
                        let Some(ip) = mac_to_ip.get(mac) else {
                            continue;
                        };
                        if is_trusted_proxy_target(ip, &trusted_proxies) {
                            continue;
                        }
                        for app in &ev.resolved_apps {
                            enf.app_blocks.insert((ip.clone(), app.clone()));
                        }
                    }
                }
                "limit" => {
                    let mbps = ((ev.rule.limit_kbps.max(16) as f64) / 1000.0).max(0.016);
                    for mac in &ev.member_macs {
                        if self.whitelist_has_fresh(mac) {
                            continue;
                        }
                        let Some(ip) = mac_to_ip.get(mac) else {
                            continue;
                        };
                        if is_trusted_proxy_target(ip, &trusted_proxies) {
                            continue;
                        }
                        enf.limits
                            .entry(ip.clone())
                            .and_modify(|cur| {
                                if mbps < *cur {
                                    *cur = mbps;
                                }
                            })
                            .or_insert(mbps);
                    }
                }
                "block" => {
                    for mac in &ev.member_macs {
                        if self.whitelist_has_fresh(mac) {
                            continue;
                        }
                        let ip = mac_to_ip.get(mac).cloned();
                        if let Some(ref ip_s) = ip {
                            if is_trusted_proxy_target(ip_s, &trusted_proxies) {
                                continue;
                            }
                        }
                        enf.block_macs.insert(mac.clone(), ip);
                    }
                }
                _ => {} // "notify" -> alert only
            }
        }
        enf
    }

    /// Periodic 55s `tick` evaluator: sends deduplicated warn/exceeded notifications and
    /// reconciles only the standalone nftables tables whose quota enforcement changed.
    pub(crate) async fn evaluate_app_quotas_on_tick(&self, now_ts: i64) -> Value {
        if self.cfg.read_only {
            return json!({ "skipped": true });
        }
        let doc = self.load_app_quotas_doc();
        let (today, _, evals) = self.evaluate_quota_rules(&doc, now_ts);
        let enf = self.active_quota_enforcement(now_ts);

        let new_tag_fp = enf.fp_tag();
        let new_lim_fp = enf.fp_limit();
        let new_blk_fp = enf.fp_block();

        let (tag_changed, lim_changed, blk_changed, pending_alerts) = {
            let mut map = quota_runtime_map()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = map.entry(self.cfg.state_dir.clone()).or_default();
            if st.day != today {
                st.day = today.clone();
                st.notified.clear();
            }
            let mut alerts: Vec<(String, String)> = Vec::new();
            for ev in &evals {
                if !ev.active_today {
                    continue;
                }
                let label = if !ev.rule.name.is_empty() {
                    ev.rule.name.clone()
                } else {
                    ev.target_name.clone()
                };
                if ev.status == "warn" {
                    let k = format!("{}|{}|warn", today, ev.rule.id);
                    if st.notified.insert(k) {
                        alerts.push((
                            format!("Zora 应用时长预警: {label}"),
                            format!(
                                "对象: {} · 今日已用 {}m / {}m ({}%)",
                                ev.target_name, ev.used_min, ev.effective_limit_min, ev.pct
                            ),
                        ));
                    }
                } else if ev.status == "exceeded" {
                    let k = format!("{}|{}|exceeded", today, ev.rule.id);
                    if st.notified.insert(k) {
                        let act_txt = match ev.rule.action.as_str() {
                            "app_block" => "已触发应用阻断",
                            "limit" => "已触发设备限速",
                            "block" => "已触发设备断网(至次日00:00)",
                            _ => "仅提醒",
                        };
                        alerts.push((
                            format!("Zora 应用时长超额: {label}"),
                            format!(
                                "对象: {} · 今日已用 {}m / {}m · 动作: {act_txt}",
                                ev.target_name, ev.used_min, ev.effective_limit_min
                            ),
                        ));
                    }
                }
            }
            let tc = st.fp_tag != new_tag_fp;
            let lc = st.fp_limit != new_lim_fp;
            let bc = st.fp_block != new_blk_fp;
            st.fp_tag = new_tag_fp;
            st.fp_limit = new_lim_fp;
            st.fp_block = new_blk_fp;
            (tc, lc, bc, alerts)
        };

        let mut sent = 0usize;
        for (title, body) in pending_alerts {
            sent += self.dispatch_notify_event("app_quota", &title, &body).await;
            append_evlog(&self.cfg.tmp_dir, "warn", "app_quota", &format!("{title} | {body}"));
        }

        if tag_changed {
            let _ = self.reconcile_zora_tag().await;
        }
        if lim_changed {
            let _ = self.reconcile_zora_limit().await;
        }
        if blk_changed {
            let _ = self.reconcile_zora_block().await;
        }

        let exceeded_count = evals.iter().filter(|e| e.status == "exceeded").count();
        json!({
            "rules": evals.len(),
            "exceeded": exceeded_count,
            "alerts_sent": sent,
            "reconciled": {
                "zora_tag": tag_changed,
                "zora_limit": lim_changed,
                "zora_block": blk_changed,
            }
        })
    }

    async fn reconcile_all_quota_tables(&self) {
        let now_ts = now_unix_secs() as i64;
        let enf = self.active_quota_enforcement(now_ts);
        let new_tag_fp = enf.fp_tag();
        let new_lim_fp = enf.fp_limit();
        let new_blk_fp = enf.fp_block();
        {
            let mut map = quota_runtime_map()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let st = map.entry(self.cfg.state_dir.clone()).or_default();
            st.fp_tag = new_tag_fp;
            st.fp_limit = new_lim_fp;
            st.fp_block = new_blk_fp;
        }
        let _ = self.reconcile_zora_tag().await;
        let _ = self.reconcile_zora_limit().await;
        let _ = self.reconcile_zora_block().await;
    }

    /// Typed preset category map keyed by lowercase `"preset:<class>"` -> sorted app names.
    /// Derived from the streamed AppID catalog (`apps.json`, the authoritative source of app
    /// classes; ledger-only apps without a class are excluded). 100% read-only safe.
    pub(crate) fn preset_app_groups_map(&self) -> HashMap<String, Vec<String>> {
        let matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let catalog = matcher.app_catalog();
        build_preset_groups_from_catalog(&catalog).1
    }

    /// Build JSON `preset_groups` derived from the AppID catalog (`apps.json`).
    /// Only categories with at least 1 app are included, in canonical display order.
    pub(crate) fn build_preset_app_groups(&self) -> Vec<Value> {
        let matcher = self.summaries.apps_matcher(&self.state_path("apps.json"));
        let catalog = matcher.app_catalog();
        build_preset_groups_from_catalog(&catalog).0
    }

    /// Dynamically resolve app group IDs (`"preset:<class>"` or custom `"ag_<n>"`) into
    /// individual app names, deduplicating case-insensitively while preserving first-seen casing.
    /// 100% read-only safe.
    pub(crate) fn resolve_app_group_ids(&self, group_ids: &[String]) -> Vec<String> {
        if group_ids.is_empty() {
            return Vec::new();
        }
        let mut preset_map: Option<HashMap<String, Vec<String>>> = None;
        let mut custom_doc: Option<AppQuotaDoc> = None;

        let mut seen: HashSet<String> = HashSet::new();
        let mut out: Vec<String> = Vec::new();
        let mut push_app = |app: &str| {
            let t = app.trim();
            if !t.is_empty() && seen.insert(t.to_ascii_lowercase()) {
                out.push(t.to_string());
            }
        };

        for raw_id in group_ids {
            let gid = raw_id.trim();
            if gid.is_empty() {
                continue;
            }
            let lower = gid.to_ascii_lowercase();
            if lower.starts_with("preset:") {
                let pmap = preset_map.get_or_insert_with(|| self.preset_app_groups_map());
                if let Some(apps) = pmap.get(&lower) {
                    for app in apps {
                        push_app(app);
                    }
                }
            } else {
                let doc = custom_doc.get_or_insert_with(|| self.load_app_quotas_doc());
                if let Some(grp) = doc.app_groups.iter().find(|g| g.id == gid) {
                    for app in &grp.apps {
                        push_app(app);
                    }
                }
            }
        }
        out
    }

    // =========================================================================
    // RPC 1 (Read-Only): appquotalist
    // =========================================================================
    pub(crate) fn rpc_appquotalist(&self) -> Value {
        let now_ts = now_unix_secs() as i64;
        let doc = self.load_app_quotas_doc();
        let (today, app_catalog, evals) = self.evaluate_quota_rules(&doc, now_ts);
        let preset_groups = self.build_preset_app_groups();
        let pol_map = self.load_curfew_policies_map();

        let all_apps: Vec<String> = app_catalog.iter().map(|(n, _)| n.clone()).collect();
        let catalog_out: Vec<Value> = app_catalog
            .into_iter()
            .map(|(name, class)| json!({ "name": name, "class": class }))
            .collect();

        let app_groups_out: Vec<Value> = doc
            .app_groups
            .iter()
            .map(|g| {
                let bound_rules: Vec<String> = doc
                    .rules
                    .iter()
                    .filter(|r| r.app_groups.iter().any(|gid| gid == &g.id))
                    .map(|r| {
                        if !r.name.is_empty() {
                            r.name.clone()
                        } else {
                            r.id.clone()
                        }
                    })
                    .collect();
                let bound_policies = pol_map
                    .values()
                    .filter(|p| p.blocked_app_groups.iter().any(|gid| gid == &g.id))
                    .count();
                json!({
                    "id": g.id,
                    "name": g.name,
                    "apps": g.apps,
                    "bound_rules": bound_rules,
                    "bound_policies": bound_policies,
                })
            })
            .collect();

        let rules_out: Vec<Value> = evals
            .into_iter()
            .map(|ev| {
                let bonus_today = if ev.rule.bonus_day == today {
                    ev.rule.bonus_min
                } else {
                    0
                };
                let resolved_list: Vec<String> = ev.resolved_apps.iter().cloned().collect();
                json!({
                    "id": ev.rule.id,
                    "name": ev.rule.name,
                    "enabled": ev.rule.enabled,
                    "target_type": ev.rule.target_type,
                    "target": ev.rule.target,
                    "target_name": ev.target_name,
                    "app_groups": ev.rule.app_groups,
                    "app_group_names": ev.app_group_names,
                    "apps": ev.rule.apps,
                    "resolved_apps": resolved_list,
                    "resolved_apps_count": ev.resolved_apps.len(),
                    "daily_limit_min": ev.rule.daily_limit_min,
                    "bonus_min": bonus_today,
                    "effective_limit_min": ev.effective_limit_min,
                    "used_min": ev.used_min,
                    "pct": ev.pct,
                    "warn_pct": ev.rule.warn_pct,
                    "action": ev.rule.action,
                    "limit_kbps": ev.rule.limit_kbps,
                    "days": ev.rule.days,
                    "active_today": ev.active_today,
                    "status": ev.status,
                })
            })
            .collect();

        json!({
            "success": true,
            "running": true,
            "day": today,
            "apps": all_apps,
            "app_catalog": catalog_out,
            "preset_groups": preset_groups,
            "app_groups": app_groups_out,
            "rules": rules_out,
        })
    }

    // =========================================================================
    // RPC 2 (Write): appgroupset — create or update a reusable custom app group
    // =========================================================================
    pub(crate) async fn rpc_appgroupset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("appgroupset") {
            return json!({ "success": false, "error": e });
        }

        let mut doc = match self.try_load_app_quotas_doc() {
            Ok(d) => d,
            Err(e) => {
                tracing::warn!(error = %e, "refusing to overwrite corrupt app_quotas.json");
                return json!({ "success": false, "error": e });
            }
        };
        let raw_id = param_str(params, "id", "").trim().to_string();
        let id = if raw_id.is_empty() {
            let mut next = doc.app_groups.len() + 1;
            loop {
                let cand = format!("ag_{next}");
                if !doc.app_groups.iter().any(|g| g.id == cand) {
                    break cand;
                }
                next += 1;
            }
        } else if is_safe_id(&raw_id) {
            raw_id
        } else {
            return json!({ "success": false, "error": "invalid app group id" });
        };

        let name = sanitize_label(&param_str(params, "name", ""), 64);
        if name.is_empty() {
            return json!({ "success": false, "error": "app group name is required" });
        }

        let mut apps: Vec<String> = Vec::new();
        for a in parse_str_list(params.get("apps"), MAX_RULE_APPS) {
            if !is_safe_app_label(&a) {
                return json!({ "success": false, "error": format!("invalid app name '{a}'") });
            }
            if !apps.contains(&a) {
                apps.push(a);
            }
        }
        if apps.is_empty() {
            return json!({
                "success": false,
                "error": "select at least one app for the group"
            });
        }

        let existing_pos = doc.app_groups.iter().position(|g| g.id == id);
        if existing_pos.is_none() && doc.app_groups.len() >= MAX_APP_GROUPS {
            return json!({ "success": false, "error": "custom app group limit reached (max 64)" });
        }

        let grp = AppGroup {
            id: id.clone(),
            name: name.clone(),
            apps,
        };
        if let Some(idx) = existing_pos {
            doc.app_groups[idx] = grp;
        } else {
            doc.app_groups.push(grp);
        }

        if let Err(e) = self.save_app_quotas_doc(&doc) {
            return json!({ "success": false, "error": e });
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "app_quota",
            &format!("appgroupset id={id} name={name}"),
        );
        // Always reconcile `zora_tag` (even with 0 quota rules) so Curfew Policies
        // referencing this custom group via `blocked_app_groups` update immediately.
        self.reconcile_all_quota_tables().await;
        let mut res = self.rpc_appquotalist();
        if let Some(obj) = res.as_object_mut() {
            obj.insert("id".to_string(), Value::String(id));
        }
        res
    }

    // =========================================================================
    // RPC 3 (Write): appgroupdel — delete a custom app group safely
    // =========================================================================
    pub(crate) async fn rpc_appgroupdel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("appgroupdel") {
            return json!({ "success": false, "error": e });
        }
        let id = param_str(params, "id", "").trim().to_string();
        if !is_safe_id(&id) {
            return json!({ "success": false, "error": "invalid app group id" });
        }

        let mut doc = match self.try_load_app_quotas_doc() {
            Ok(d) => d,
            Err(e) => {
                tracing::warn!(error = %e, "refusing to overwrite corrupt app_quotas.json");
                return json!({ "success": false, "error": e });
            }
        };
        if !doc.app_groups.iter().any(|g| g.id == id) {
            return json!({ "success": false, "error": "app group not found" });
        }

        // Refuse deletion if any quota rule relies exclusively on this group (no other groups or apps).
        for r in &doc.rules {
            if r.app_groups.iter().any(|gid| gid == &id) {
                let remaining_groups = r.app_groups.iter().filter(|gid| gid.as_str() != id).count();
                if remaining_groups == 0 && r.apps.is_empty() {
                    let rlabel = if !r.name.is_empty() { &r.name } else { &r.id };
                    return json!({
                        "success": false,
                        "error": format!("app group is the only app scope on quota rule '{rlabel}'; edit or delete that rule first")
                    });
                }
            }
        }

        doc.app_groups.retain(|g| g.id != id);
        for r in &mut doc.rules {
            r.app_groups.retain(|gid| gid != &id);
        }

        if let Err(e) = self.save_app_quotas_doc(&doc) {
            return json!({ "success": false, "error": e });
        }

        // Cleanly detach the deleted group from any curfew policy that referenced it
        // (never block deletion solely because a curfew policy references this group).
        let pol_path = self.state_path("curfew_policies.json");
        if pol_path.exists() {
            let mut pol_doc = read_json_object_fresh(&pol_path);
            let mut pol_dirty = false;
            if let Some(policies) = pol_doc.get_mut("policies").and_then(Value::as_array_mut) {
                for pol in policies.iter_mut() {
                    if let Some(arr) = pol
                        .get_mut("blocked_app_groups")
                        .and_then(Value::as_array_mut)
                    {
                        let before = arr.len();
                        arr.retain(|v| v.as_str().is_none_or(|s| s.trim() != id.as_str()));
                        if arr.len() != before {
                            pol_dirty = true;
                        }
                    }
                }
            }
            if pol_dirty {
                if let Err(e) = write_json_atomic(&pol_path, &Value::Object(pol_doc), 0o600) {
                    return json!({
                        "success": false,
                        "error": format!("cannot update curfew_policies: {e}")
                    });
                }
                self.invalidate_path(&pol_path);
            }
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "app_quota",
            &format!("appgroupdel id={id}"),
        );
        self.reconcile_all_quota_tables().await;
        self.rpc_appquotalist()
    }

    // =========================================================================
    // RPC 4 (Write): appquotaset
    // =========================================================================
    pub(crate) async fn rpc_appquotaset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("appquotaset") {
            return json!({ "success": false, "error": e });
        }

        let mut doc = match self.try_load_app_quotas_doc() {
            Ok(d) => d,
            Err(e) => {
                tracing::warn!(error = %e, "refusing to overwrite corrupt app_quotas.json");
                return json!({ "success": false, "error": e });
            }
        };
        let raw_id = param_str(params, "id", "").trim().to_string();
        let id = if raw_id.is_empty() {
            let mut next = doc.rules.len() + 1;
            loop {
                let cand = format!("q_{next}");
                if !doc.rules.iter().any(|r| r.id == cand) {
                    break cand;
                }
                next += 1;
            }
        } else if is_safe_id(&raw_id) {
            raw_id
        } else {
            return json!({ "success": false, "error": "invalid quota id" });
        };

        let target_type = param_str(params, "target_type", "device")
            .trim()
            .to_ascii_lowercase();
        if target_type != "device" && target_type != "group" {
            return json!({ "success": false, "error": "target_type must be 'device' or 'group'" });
        }

        let raw_target = param_str(params, "target", "").trim().to_string();
        let target = if target_type == "device" {
            match normalize_mac(&raw_target) {
                Some(m) => m,
                None => return json!({ "success": false, "error": "invalid device MAC" }),
            }
        } else if is_safe_id(&raw_target) {
            raw_target
        } else {
            return json!({ "success": false, "error": "invalid group id" });
        };

        let mut app_groups: Vec<String> = Vec::new();
        for gid in parse_str_list(params.get("app_groups"), MAX_RULE_GROUPS) {
            if !is_safe_id(&gid) || !doc.app_groups.iter().any(|g| g.id == gid) {
                return json!({ "success": false, "error": format!("unknown custom app group '{gid}'") });
            }
            if !app_groups.contains(&gid) {
                app_groups.push(gid);
            }
        }

        let mut apps: Vec<String> = Vec::new();
        for a in parse_str_list(params.get("apps"), MAX_RULE_APPS) {
            if !is_safe_app_label(&a) {
                return json!({ "success": false, "error": format!("invalid app name '{a}'") });
            }
            if !apps.contains(&a) {
                apps.push(a);
            }
        }

        if app_groups.is_empty() && apps.is_empty() {
            return json!({
                "success": false,
                "error": "select at least one custom app group or specific app"
            });
        }

        let daily_limit_min = parse_u32_param(params, "daily_limit_min", 60);
        if !(5..=1440).contains(&daily_limit_min) {
            return json!({
                "success": false,
                "error": "daily_limit_min must be between 5 and 1440"
            });
        }

        let warn_pct = parse_u32_param(params, "warn_pct", 80).min(100) as u8;
        if warn_pct != 0 && !(50..=99).contains(&warn_pct) {
            return json!({
                "success": false,
                "error": "warn_pct must be 0 (off) or 50..99"
            });
        }

        let action = param_str(params, "action", "app_block")
            .trim()
            .to_ascii_lowercase();
        if !matches!(action.as_str(), "app_block" | "limit" | "block" | "notify") {
            return json!({
                "success": false,
                "error": "action must be app_block, limit, block, or notify"
            });
        }

        let limit_kbps = parse_u32_param(params, "limit_kbps", 128).clamp(16, 100_000);
        let days = match parse_days_list(params.get("days")) {
            Ok(d) => d,
            Err(e) => return json!({ "success": false, "error": e }),
        };
        let enabled = param_bool(params, "enabled", true);
        let name = sanitize_label(&param_str(params, "name", ""), 64);

        let existing_pos = doc.rules.iter().position(|r| r.id == id);
        if existing_pos.is_none() && doc.rules.len() >= MAX_QUOTA_RULES {
            return json!({ "success": false, "error": "quota rule limit reached (max 128)" });
        }

        let (prev_bonus_day, prev_bonus_min) = existing_pos
            .map(|idx| (doc.rules[idx].bonus_day.clone(), doc.rules[idx].bonus_min))
            .unwrap_or_default();

        let rule = AppQuotaRule {
            id: id.clone(),
            name,
            enabled,
            target_type,
            target,
            app_groups,
            apps,
            daily_limit_min,
            warn_pct,
            action,
            limit_kbps,
            days,
            bonus_day: prev_bonus_day,
            bonus_min: prev_bonus_min,
        };

        if let Some(idx) = existing_pos {
            doc.rules[idx] = rule;
        } else {
            doc.rules.push(rule);
        }

        if let Err(e) = self.save_app_quotas_doc(&doc) {
            return json!({ "success": false, "error": e });
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "app_quota",
            &format!("appquotaset id={id} limit={daily_limit_min}m"),
        );
        self.reconcile_all_quota_tables().await;
        let mut res = self.rpc_appquotalist();
        if let Some(obj) = res.as_object_mut() {
            obj.insert("id".to_string(), Value::String(id));
        }
        res
    }

    // =========================================================================
    // RPC 5 (Write): appquotadel
    // =========================================================================
    pub(crate) async fn rpc_appquotadel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("appquotadel") {
            return json!({ "success": false, "error": e });
        }
        let id = param_str(params, "id", "").trim().to_string();
        if !is_safe_id(&id) {
            return json!({ "success": false, "error": "invalid quota id" });
        }
        let mut doc = match self.try_load_app_quotas_doc() {
            Ok(d) => d,
            Err(e) => {
                tracing::warn!(error = %e, "refusing to overwrite corrupt app_quotas.json");
                return json!({ "success": false, "error": e });
            }
        };
        let before = doc.rules.len();
        doc.rules.retain(|r| r.id != id);
        if doc.rules.len() == before {
            return json!({ "success": false, "error": "quota rule not found" });
        }
        if let Err(e) = self.save_app_quotas_doc(&doc) {
            return json!({ "success": false, "error": e });
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "app_quota",
            &format!("appquotadel id={id}"),
        );
        self.reconcile_all_quota_tables().await;
        self.rpc_appquotalist()
    }

    // =========================================================================
    // RPC 6 (Write): appquotabonus
    // =========================================================================
    pub(crate) async fn rpc_appquotabonus(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("appquotabonus") {
            return json!({ "success": false, "error": e });
        }
        let id = param_str(params, "id", "").trim().to_string();
        if !is_safe_id(&id) {
            return json!({ "success": false, "error": "invalid quota id" });
        }
        let reset = param_bool(params, "reset", false);
        let add_min = parse_u32_param(params, "add_min", 30).min(720);
        let today = format_local_day(now_unix_secs() as i64);

        let mut doc = match self.try_load_app_quotas_doc() {
            Ok(d) => d,
            Err(e) => {
                tracing::warn!(error = %e, "refusing to overwrite corrupt app_quotas.json");
                return json!({ "success": false, "error": e });
            }
        };
        let Some(rule) = doc.rules.iter_mut().find(|r| r.id == id) else {
            return json!({ "success": false, "error": "quota rule not found" });
        };

        if reset {
            rule.bonus_day.clear();
            rule.bonus_min = 0;
        } else {
            if rule.bonus_day != today {
                rule.bonus_day = today.clone();
                rule.bonus_min = 0;
            }
            rule.bonus_min = rule.bonus_min.saturating_add(add_min).min(720);
        }

        if let Err(e) = self.save_app_quotas_doc(&doc) {
            return json!({ "success": false, "error": e });
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "app_quota",
            &format!(
                "appquotabonus id={id} reset={reset} bonus_min={}",
                doc.rules
                    .iter()
                    .find(|r| r.id == id)
                    .map(|r| r.bonus_min)
                    .unwrap_or(0)
            ),
        );
        self.reconcile_all_quota_tables().await;
        self.rpc_appquotalist()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
    use std::fs;
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    async fn make_quota_disp(tag: &str) -> (PathBuf, ZoraDispatcher) {
        let root = std::env::temp_dir().join(format!(
            "zora-app-quotas-test-{}-{}-{}",
            tag,
            std::process::id(),
            now_unix_secs()
        ));
        let _ = fs::remove_dir_all(&root);
        let state = root.join("state");
        let tmp = root.join("tmp");
        let wal = root.join("wal");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();
        fs::create_dir_all(&wal).unwrap();

        fs::write(
            tmp.join("zora-lan.json"),
            r#"{"primary_dev":"br-lan","primary_ip":"192.168.1.5","devs":["br-lan"],"subnets":[{"ip":"192.168.1.5","plen":24,"cidr":"192.168.1.0/24"}]}"#,
        )
        .unwrap();
        fs::write(
            tmp.join("arp"),
            "IP address       HW type     Flags       HW address            Mask     Device\n\
192.168.1.101    0x1         0x2         aa:bb:cc:dd:ee:01     *        br-lan\n\
192.168.1.102    0x1         0x2         aa:bb:cc:dd:ee:02     *        br-lan\n",
        )
        .unwrap();
        fs::write(
            state.join("apps.json"),
            serde_json::to_string(&json!({
                "apps": [
                    { "name": "王者荣耀", "class": "game", "sigs": [{ "host": "pvp.qq.com" }] },
                    { "name": "和平精英", "class": "game", "sigs": [{ "host": "gp.qq.com" }] },
                    { "name": "小红书", "class": "social", "sigs": [{ "host": "xiaohongshu.com" }] },
                    { "name": "微信", "class": "social", "sigs": [{ "host": "weixin.qq.com" }] },
                    { "name": "QQ音乐", "class": "music", "sigs": [{ "host": "y.qq.com" }] }
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            state.join("app_ips.json"),
            serde_json::to_string(&json!({
                "王者荣耀": ["119.29.29.29"],
                "和平精英": ["119.29.29.30"],
                "小红书": ["180.76.76.76"]
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            state.join("groups.json"),
            serde_json::to_string(&json!({
                "groups": [
                    { "id": "kids", "name": "Kids", "macs": ["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02"] }
                ]
            }))
            .unwrap(),
        )
        .unwrap();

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
        let geoip = Arc::new(GeoIpManager::new(GeoIpConfig::default()));
        let cfg = ZoraConfig {
            state_dir: state,
            tmp_dir: tmp.clone(),
            wal_dir: wal,
            arp_path: tmp.join("arp"),
            leases_path: tmp.join("dhcp.leases"),
            conntrack_path: tmp.join("nf_conntrack"),
            rule_file: tmp.join("90-zora-block.nft"),
            run_nft_selfcheck: false,
            read_only: false,
            ..ZoraConfig::default()
        };
        (root, ZoraDispatcher::new(cfg, geoip, ebpf))
    }

    fn seed_ledger(disp: &ZoraDispatcher, ledger: Value) {
        let ledger_doc: crate::app_ledger::AppLedgerDoc =
            serde_json::from_value(ledger).expect("valid ledger json");
        let mut db_guard = disp.history_db.lock().unwrap();
        db_guard
            .as_mut()
            .expect("history_db active")
            .flush_checkpoint_payload(
                crate::history_db::HistoryFlushPayload {
                    mins: Vec::new(),
                    hours: Vec::new(),
                    days: Vec::new(),
                    ledger: Some(ledger_doc),
                    events: Vec::new(),
                    presence_doc: None,
                },
                now_unix_secs(),
                &crate::state::StoragePolicy::default(),
                true,
            )
            .expect("seed ledger into history_db");
    }

    #[tokio::test]
    async fn test_custom_app_groups_mixed_quotas_bonus_and_delete_guard() {
        let (root, disp) = make_quota_disp("custom_groups").await;
        let today = format_local_day(now_unix_secs() as i64);

        // Device 01: 王者荣耀 45m, 和平精英 20m, 小红书 25m, 微信 10m, QQ音乐 15m
        seed_ledger(
            &disp,
            json!({
                "v": 2,
                "day": today,
                "days": {
                    today.clone(): {
                        "devs": {
                            "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.101", "mac": "aa:bb:cc:dd:ee:01" }
                        },
                        "hours": {
                            "14": {
                                "aa:bb:cc:dd:ee:01": {
                                    "王者荣耀": { "b": 500000, "u": 100000, "d": 400000, "dd": 400000, "du": 100000, "m": 45 },
                                    "和平精英": { "b": 200000, "u": 50000, "d": 150000, "dd": 150000, "du": 50000, "m": 20 },
                                    "小红书":   { "b": 800000, "u": 100000, "d": 700000, "dd": 700000, "du": 100000, "m": 25 },
                                    "微信":     { "b": 100000, "u": 30000, "d": 70000, "dd": 70000, "du": 30000, "m": 10 },
                                    "QQ音乐":   { "b": 300000, "u": 30000, "d": 270000, "dd": 270000, "du": 30000, "m": 15 }
                                }
                            }
                        }
                    }
                }
            }),
        );

        // 1. User creates 3 custom groups: 游戏组, 社交组, 儿童防沉迷 (game + social + music)
        assert_eq!(
            disp.rpc_appgroupset(&json!({
                "id": "ag_games",
                "name": "游戏组",
                "apps": ["王者荣耀", "和平精英"]
            }))
            .await["success"],
            json!(true)
        );
        assert_eq!(
            disp.rpc_appgroupset(&json!({
                "id": "ag_social",
                "name": "社交组",
                "apps": ["小红书", "微信"]
            }))
            .await["success"],
            json!(true)
        );
        assert_eq!(
            disp.rpc_appgroupset(&json!({
                "id": "ag_kids",
                "name": "儿童防沉迷",
                "apps": ["王者荣耀", "小红书", "QQ音乐"]
            }))
            .await["success"],
            json!(true)
        );

        // Quota 1: 游戏组 (45 + 20 = 65m >= 60m -> exceeded, app_block)
        let r1 = disp
            .rpc_appquotaset(&json!({
                "id": "q_games",
                "name": "游戏限时",
                "target_type": "device",
                "target": "aa:bb:cc:dd:ee:01",
                "app_groups": ["ag_games"],
                "daily_limit_min": 60,
                "warn_pct": 80,
                "action": "app_block"
            }))
            .await;
        assert_eq!(r1["success"], json!(true));

        // Quota 2: 社交组 (25 + 10 = 35m / 40m = 87% -> warn, limit)
        let r2 = disp
            .rpc_appquotaset(&json!({
                "id": "q_social",
                "name": "社交预警",
                "target_type": "device",
                "target": "aa:bb:cc:dd:ee:01",
                "app_groups": ["ag_social"],
                "daily_limit_min": 40,
                "warn_pct": 80,
                "action": "limit",
                "limit_kbps": 256
            }))
            .await;
        assert_eq!(r2["success"], json!(true));

        // Quota 3: 儿童防沉迷组 + 组外应用 和平精英 (45 + 25 + 15 + 20 = 105m >= 90m -> exceeded, limit)
        let r3 = disp
            .rpc_appquotaset(&json!({
                "id": "q_kids",
                "name": "儿童防沉迷",
                "target_type": "group",
                "target": "kids",
                "app_groups": ["ag_kids"],
                "apps": ["和平精英"],
                "daily_limit_min": 90,
                "action": "limit",
                "limit_kbps": 128
            }))
            .await;
        assert_eq!(r3["success"], json!(true));

        let rules = r3["rules"].as_array().unwrap();
        let rg = rules.iter().find(|r| r["id"] == "q_games").unwrap();
        let rs = rules.iter().find(|r| r["id"] == "q_social").unwrap();
        let rk = rules.iter().find(|r| r["id"] == "q_kids").unwrap();
        assert_eq!(rg["used_min"], json!(65));
        assert_eq!(rg["status"], json!("exceeded"));
        assert_eq!(rs["used_min"], json!(35));
        assert_eq!(rs["status"], json!("warn"));
        assert_eq!(rk["used_min"], json!(105));
        assert_eq!(rk["resolved_apps_count"], json!(4));
        assert_eq!(rk["status"], json!("exceeded"));

        // Verify derived enforcement: q_games blocks both games on .101; q_kids limits .101 & .102
        let enf = disp.active_quota_enforcement(now_unix_secs() as i64);
        assert!(enf.app_blocks.contains(&("192.168.1.101".into(), "王者荣耀".into())));
        assert!(enf.app_blocks.contains(&("192.168.1.101".into(), "和平精英".into())));
        assert!(enf.limits.contains_key("192.168.1.101"));
        assert!(enf.limits.contains_key("192.168.1.102"));

        // Deleting ag_games while it's the sole scope of q_games must be rejected cleanly
        let del_blocked = disp.rpc_appgroupdel(&json!({ "id": "ag_games" })).await;
        assert_eq!(del_blocked["success"], json!(false));

        // Grant +30m bonus to q_games -> limit 90m > 65m -> immediately unblocked!
        let rb = disp
            .rpc_appquotabonus(&json!({ "id": "q_games", "add_min": 30 }))
            .await;
        assert_eq!(rb["success"], json!(true));
        let enf2 = disp.active_quota_enforcement(now_unix_secs() as i64);
        assert!(enf2.app_blocks.is_empty());

        // Delete q_games & q_kids -> ag_games can now be deleted and limits clear!
        assert_eq!(disp.rpc_appquotadel(&json!({ "id": "q_games" })).await["success"], json!(true));
        assert_eq!(disp.rpc_appquotadel(&json!({ "id": "q_kids" })).await["success"], json!(true));
        assert_eq!(disp.rpc_appgroupdel(&json!({ "id": "ag_games" })).await["success"], json!(true));
        let enf3 = disp.active_quota_enforcement(now_unix_secs() as i64);
        assert!(enf3.limits.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_app_quotas_nft_reconcilers_and_safety_guards() {
        let (root, disp) = make_quota_disp("nft_guards").await;
        let today = format_local_day(now_unix_secs() as i64);

        seed_ledger(
            &disp,
            json!({
                "v": 2,
                "day": today,
                "days": {
                    today.clone(): {
                        "devs": {
                            "aa:bb:cc:dd:ee:01": { "ip": "192.168.1.101", "mac": "aa:bb:cc:dd:ee:01" },
                            "aa:bb:cc:dd:ee:02": { "ip": "192.168.1.102", "mac": "aa:bb:cc:dd:ee:02" }
                        },
                        "hours": {
                            "15": {
                                "aa:bb:cc:dd:ee:01": {
                                    "王者荣耀": { "b": 900000, "u": 100000, "d": 800000, "dd": 800000, "du": 100000, "m": 90 }
                                },
                                "aa:bb:cc:dd:ee:02": {
                                    "王者荣耀": { "b": 900000, "u": 100000, "d": 800000, "dd": 800000, "du": 100000, "m": 90 }
                                }
                            }
                        }
                    }
                }
            }),
        );

        // Rule 1: device 01 -> action=app_block -> zora_tag emits drop rule for .101 + 119.29.29.29
        let _ = disp
            .rpc_appquotaset(&json!({
                "id": "q_tag",
                "target_type": "device",
                "target": "aa:bb:cc:dd:ee:01",
                "apps": "王者荣耀",
                "daily_limit_min": 60,
                "action": "app_block"
            }))
            .await;
        let (tag_nft, _, _, blk_cnt) = disp.build_zora_tag_ruleset(None);
        assert!(blk_cnt >= 1, "expected zora_tag block rule, got:\n{tag_nft}");
        assert!(tag_nft.contains("192.168.1.101"));
        assert!(tag_nft.contains("119.29.29.29"));

        // Rule 2: device 02 -> action=block -> render_zora_block_nft emits MAC without mutating blocked.json
        let _ = disp
            .rpc_appquotaset(&json!({
                "id": "q_blk",
                "target_type": "device",
                "target": "aa:bb:cc:dd:ee:02",
                "apps": ["王者荣耀"],
                "daily_limit_min": 60,
                "action": "block"
            }))
            .await;
        let rendered = disp.render_zora_block_nft();
        assert_eq!(rendered.mac_count, 1);
        assert!(rendered
            .script
            .unwrap_or_default()
            .contains("aa:bb:cc:dd:ee:02"));
        assert!(!disp.state_path("blocked.json").exists());

        // Safety guard 1: Whitelisting device 02 immediately exempts it
        fs::write(
            disp.state_path("whitelist.json"),
            serde_json::to_string(&json!({ "macs": ["aa:bb:cc:dd:ee:02"] })).unwrap(),
        )
        .unwrap();
        let enf_wl = disp.active_quota_enforcement(now_unix_secs() as i64);
        assert!(!enf_wl.block_macs.contains_key("aa:bb:cc:dd:ee:02"));

        // Safety guard 2: Trusted proxy IP (.101) is NEVER blocked by app_block
        fs::write(
            disp.state_path("trusted_proxies.json"),
            serde_json::to_string(&json!({ "192.168.1.101": true })).unwrap(),
        )
        .unwrap();
        let enf_tp = disp.active_quota_enforcement(now_unix_secs() as i64);
        assert!(enf_tp.app_blocks.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_preset_app_groups_resolve_and_bound_policies() {
        let (root, disp) = make_quota_disp("preset_groups").await;

        // Extend apps.json with an extra non-canonical class ("other") to verify ordering & formatting
        fs::write(
            disp.state_path("apps.json"),
            serde_json::to_string(&json!({
                "apps": [
                    { "name": "王者荣耀", "class": "game", "sigs": [{ "host": "pvp.qq.com" }] },
                    { "name": "和平精英", "class": "game", "sigs": [{ "host": "gp.qq.com" }] },
                    { "name": "小红书", "class": "social", "sigs": [{ "host": "xiaohongshu.com" }] },
                    { "name": "微信", "class": "social", "sigs": [{ "host": "weixin.qq.com" }] },
                    { "name": "QQ音乐", "class": "music", "sigs": [{ "host": "y.qq.com" }] },
                    { "name": "MiscTool", "class": "other", "sigs": [{ "host": "misc.example" }] }
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        disp.summaries.clear();

        // Create a custom group with overlapping app name (case-insensitive dedup check)
        let cg = disp
            .rpc_appgroupset(&json!({
                "id": "ag_1",
                "name": "自定义组",
                "apps": ["misctool", "YouTube"]
            }))
            .await;
        assert_eq!(cg["success"], json!(true));

        // Seed a curfew policy referencing ag_1 and preset:game
        fs::write(
            disp.state_path("curfew_policies.json"),
            serde_json::to_string(&json!({
                "seq": 1,
                "policies": [{
                    "id": 1,
                    "name": "Kids App Block",
                    "block": false,
                    "blocked_apps": [],
                    "blocked_app_groups": ["preset:game", "ag_1"]
                }]
            }))
            .unwrap(),
        )
        .unwrap();

        let list = disp.rpc_appquotalist();
        assert_eq!(list["success"], json!(true));

        // Verify preset_groups canonical order: game -> social -> music -> other (empty categories omitted)
        let presets = list["preset_groups"].as_array().expect("preset_groups array");
        let preset_ids: Vec<&str> = presets
            .iter()
            .filter_map(|p| p["id"].as_str())
            .collect();
        assert_eq!(
            preset_ids,
            vec!["preset:game", "preset:social", "preset:music", "preset:other"]
        );
        assert_eq!(presets[0]["class"], json!("game"));
        assert_eq!(presets[0]["name"], json!("游戏"));
        assert_eq!(presets[0]["name_en"], json!("Games"));
        assert_eq!(presets[0]["preset"], json!(true));
        assert_eq!(presets[0]["apps"], json!(["和平精英", "王者荣耀"]));
        assert_eq!(presets[3]["name"], json!("其他"));
        assert_eq!(presets[3]["name_en"], json!("Other"));

        // Verify custom group reports bound_policies == 1 alongside bound_rules
        let app_groups = list["app_groups"].as_array().unwrap();
        assert_eq!(app_groups[0]["id"], json!("ag_1"));
        assert_eq!(app_groups[0]["bound_policies"], json!(1));
        assert_eq!(app_groups[0]["bound_rules"], json!([]));

        // Verify resolve_app_group_ids expands preset + custom & deduplicates case-insensitively
        let resolved = disp.resolve_app_group_ids(&[
            "preset:other".to_string(),
            "ag_1".to_string(),
            "preset:game".to_string(),
            "ag_missing".to_string(),
        ]);
        assert_eq!(resolved, vec!["MiscTool", "YouTube", "和平精英", "王者荣耀"]);

        // Deleting ag_1 succeeds (not blocked by curfew policy) and detaches ag_1 from curfew_policies.json
        let del = disp.rpc_appgroupdel(&json!({ "id": "ag_1" })).await;
        assert_eq!(del["success"], json!(true));
        let pol_doc = read_json_object_fresh(&disp.state_path("curfew_policies.json"));
        assert_eq!(
            pol_doc["policies"][0]["blocked_app_groups"],
            json!(["preset:game"])
        );

        let _ = fs::remove_dir_all(&root);
    }
}
