//! Milestone 3A write RPCs (11 handlers) on [`ZoraDispatcher`]:
//! notifications (`notifyadd`, `notifydel`, `notifytoggle`, `notifyevents`,
//! `notifychannelset`, `notifytest`), alert & daily report config/dispatch
//! (`alertcfgset`, `dailyreporttest`), auto-ban settings (`autoset`),
//! and trusted proxies (`proxyadd`, `proxydel`).
//!
//! Matches v3 `root/usr/libexec/rpcd/zora.core`, `root/usr/lib/lua/zora/notify.lua`,
//! and `root/usr/lib/lua/zora/traffic.lua` 1:1.

use std::collections::{HashSet, VecDeque};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::params::{param_bool, param_i64, param_str};
use crate::rpc::ZoraDispatcher;
use crate::state::{normalize_ip_or_cidr, now_unix_secs};
use crate::write_util::{
    append_evlog, http_post_json, read_json_object_fresh, validate_external_url, write_json_atomic,
    ParsedCidr,
};

pub(crate) const MAX_NOTIFY_RETRY_QUEUE: usize = 64;
pub(crate) const MAX_NOTIFY_RETRIES: u8 = 3;
pub(crate) const NOTIFY_RETRY_BACKOFF_SECS: [u64; 3] = [30, 120, 300];

#[derive(Debug, Clone)]
pub(crate) struct PendingNotifyRetry {
    pub channel: Value,
    pub event: String,
    pub title: String,
    pub body: String,
    pub attempts: u8,
    pub next_retry_mono: u64,
}

pub(crate) type NotifyRetryQueue = VecDeque<PendingNotifyRetry>;

/// Lightweight clonable context allowing spawned background tasks (e.g. AutoDirect patrol)
/// to dispatch notifications through the dispatcher's shared bounded retry queue.
#[derive(Clone)]
pub(crate) struct NotifyDispatchCtx {
    state_dir: PathBuf,
    read_only: bool,
    run_nft_selfcheck: bool,
    started_at: Instant,
    retry_queue: Arc<Mutex<NotifyRetryQueue>>,
}

impl NotifyDispatchCtx {
    fn mono_secs(&self) -> u64 {
        self.started_at.elapsed().as_secs().saturating_add(1)
    }

    pub(crate) async fn dispatch_event(&self, event: &str, title: &str, body: &str) -> usize {
        if self.read_only || !self.run_nft_selfcheck {
            return 0;
        }
        let mono_now = self.mono_secs();
        dispatch_notify_event_core(
            &self.state_dir,
            &self.retry_queue,
            mono_now,
            event,
            title,
            body,
            |obj, ev, t, b| async move { send_notify_channel(&obj, &ev, &t, &b).await },
        )
        .await
    }
}

fn enqueue_notify_retry(queue: &Mutex<NotifyRetryQueue>, item: PendingNotifyRetry) {
    let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
    while q.len() >= MAX_NOTIFY_RETRY_QUEUE {
        q.pop_front();
    }
    q.push_back(item);
}

async fn dispatch_notify_event_core<F, Fut>(
    state_dir: &Path,
    queue: &Mutex<NotifyRetryQueue>,
    mono_now: u64,
    event: &str,
    title: &str,
    body: &str,
    mut send_fn: F,
) -> usize
where
    F: FnMut(Map<String, Value>, String, String, String) -> Fut,
    Fut: Future<Output = bool>,
{
    let doc = read_json_object_fresh(&state_dir.join(NOTIFY_FILE));
    let ev_enabled = doc
        .get("events")
        .and_then(Value::as_object)
        .and_then(|ev| ev.get(event))
        .and_then(Value::as_bool)
        .unwrap_or_else(|| {
            default_notify_events_map()
                .get(event)
                .and_then(Value::as_bool)
                .unwrap_or(false)
        });
    if !ev_enabled {
        return 0;
    }
    let Some(channels) = doc.get("channels").and_then(Value::as_array) else {
        return 0;
    };
    let mut sent = 0usize;
    for ch in channels {
        let Some(obj) = ch.as_object() else {
            continue;
        };
        if obj.get("enabled").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        if !channel_accepts(obj, event) {
            continue;
        }
        if send_fn(
            obj.clone(),
            event.to_string(),
            title.to_string(),
            body.to_string(),
        )
        .await
        {
            sent += 1;
        } else {
            enqueue_notify_retry(
                queue,
                PendingNotifyRetry {
                    channel: ch.clone(),
                    event: event.to_string(),
                    title: title.to_string(),
                    body: body.to_string(),
                    attempts: 0,
                    next_retry_mono: mono_now.saturating_add(NOTIFY_RETRY_BACKOFF_SECS[0]),
                },
            );
        }
    }
    sent
}

async fn drain_notify_retry_queue_core<F, Fut>(
    tmp_dir: &Path,
    queue: &Mutex<NotifyRetryQueue>,
    mono_now: u64,
    mut send_fn: F,
) -> (usize, usize)
where
    F: FnMut(Map<String, Value>, String, String, String) -> Fut,
    Fut: Future<Output = bool>,
{
    let due: Vec<PendingNotifyRetry> = {
        let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
        if q.is_empty() {
            return (0, 0);
        }
        let mut due_items = Vec::new();
        let mut remaining = VecDeque::with_capacity(q.len());
        while let Some(item) = q.pop_front() {
            if item.next_retry_mono <= mono_now {
                due_items.push(item);
            } else {
                remaining.push_back(item);
            }
        }
        *q = remaining;
        due_items
    };

    let mut delivered = 0usize;
    let mut exhausted = 0usize;
    for mut item in due {
        let Some(obj) = item.channel.as_object() else {
            continue;
        };
        if obj.get("enabled").and_then(Value::as_bool) == Some(false)
            || !channel_accepts(obj, &item.event)
        {
            continue;
        }
        if send_fn(
            obj.clone(),
            item.event.clone(),
            item.title.clone(),
            item.body.clone(),
        )
        .await
        {
            delivered += 1;
        } else {
            item.attempts = item.attempts.saturating_add(1);
            if item.attempts < MAX_NOTIFY_RETRIES {
                let delay = NOTIFY_RETRY_BACKOFF_SECS
                    .get(item.attempts as usize)
                    .copied()
                    .unwrap_or(NOTIFY_RETRY_BACKOFF_SECS[NOTIFY_RETRY_BACKOFF_SECS.len() - 1]);
                item.next_retry_mono = mono_now.saturating_add(delay);
                enqueue_notify_retry(queue, item);
            } else {
                exhausted += 1;
                let ch_label = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .or_else(|| obj.get("type").and_then(Value::as_str))
                    .unwrap_or("unknown");
                append_evlog(
                    tmp_dir,
                    "warn",
                    "notify_drop",
                    &format!(
                        "event={} channel={} dropped after {} retries",
                        item.event, ch_label, item.attempts
                    ),
                );
            }
        }
    }
    (delivered, exhausted)
}

const NOTIFY_FILE: &str = "notify.json";
const ALERT_CFG_FILE: &str = "alert_cfg.json";
const AUTO_CFG_FILE: &str = "auto.json";
const TRUSTED_PROXIES_FILE: &str = "trusted_proxies.json";
const BLOCKED_IPS_FILE: &str = "blocked_ips.json";

const DEFAULT_BARK_ICON: &str =
    "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main/png/openwrt.png";

const NOTIFY_EVENT_NAMES: [&str; 12] = [
    "auto_block",
    "new_device",
    "expire",
    "final_fallback",
    "dep_down",
    "dep_up",
    "daily_report",
    "sys_alert",
    "qos_alert",
    "autodirect_change",
    "autodirect_patrol",
    "app_quota",
];

const REPORT_SECTION_KEYS: [&str; 8] = [
    "traffic",
    "top_clients",
    "autodirect",
    "security",
    "dns_block",
    "proxy_ledger",
    "apps",
    "health",
];

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AlertCfgDoc {
    pub(crate) report_hour: u64,
    pub(crate) report_top: u64,
    pub(crate) report_days: Vec<u64>,
    pub(crate) report_mode: String,
    pub(crate) report_format: String,
    pub(crate) report_sections: AlertSectionsDoc,
    pub(crate) ct_pct: u64,
    pub(crate) mem_avail_mb: u64,
    pub(crate) oom_enabled: bool,
    pub(crate) sys_cooldown_min: u64,
    pub(crate) qos_check_down: bool,
    pub(crate) qos_rt_drop_min: u64,
    pub(crate) qos_cooldown_min: u64,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AlertSectionsDoc {
    traffic: bool,
    top_clients: bool,
    autodirect: bool,
    security: bool,
    dns_block: bool,
    proxy_ledger: bool,
    apps: bool,
    health: bool,
}

impl Default for AlertSectionsDoc {
    fn default() -> Self {
        Self {
            traffic: true,
            top_clients: true,
            autodirect: true,
            security: true,
            dns_block: false,
            proxy_ledger: false,
            apps: false,
            health: false,
        }
    }
}

impl Default for AlertCfgDoc {
    fn default() -> Self {
        Self {
            report_hour: 8,
            report_top: 3,
            report_days: vec![1, 2, 3, 4, 5, 6, 7],
            report_mode: "always".to_string(),
            report_format: "compact".to_string(),
            report_sections: AlertSectionsDoc::default(),
            ct_pct: 80,
            mem_avail_mb: 200,
            oom_enabled: true,
            sys_cooldown_min: 30,
            qos_check_down: true,
            qos_rt_drop_min: 1,
            qos_cooldown_min: 30,
        }
    }
}

fn default_notify_events_map() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("auto_block".to_string(), Value::Bool(true));
    m.insert("new_device".to_string(), Value::Bool(true));
    m.insert("expire".to_string(), Value::Bool(false));
    m.insert("final_fallback".to_string(), Value::Bool(true));
    m.insert("dep_down".to_string(), Value::Bool(true));
    m.insert("dep_up".to_string(), Value::Bool(true));
    m.insert("daily_report".to_string(), Value::Bool(true));
    m.insert("sys_alert".to_string(), Value::Bool(true));
    m.insert("qos_alert".to_string(), Value::Bool(true));
    m.insert("autodirect_change".to_string(), Value::Bool(true));
    m.insert("autodirect_patrol".to_string(), Value::Bool(false));
    m.insert("app_quota".to_string(), Value::Bool(true));
    m
}

fn is_known_notify_event(name: &str) -> bool {
    NOTIFY_EVENT_NAMES.contains(&name)
}

fn parse_u64_val(v: Option<&Value>) -> Option<u64> {
    match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|i| *i >= 0).map(|i| i as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f.floor() as u64)
            }),
        Some(Value::String(s)) => {
            let t = s.trim();
            t.parse::<u64>().ok().or_else(|| {
                t.parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f.floor() as u64)
            })
        }
        _ => None,
    }
}

fn parse_strict_bool(v: Option<&Value>) -> Option<bool> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(Value::Number(n)) => Some(
            n.as_i64()
                .map(|i| i == 1)
                .or_else(|| n.as_u64().map(|u| u == 1))
                .unwrap_or(false),
        ),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            Some(matches!(
                t.to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            ))
        }
        _ => Some(false),
    }
}

fn json_bool_lenient(v: Option<&Value>, fallback: bool) -> bool {
    match v {
        None | Some(Value::Null) => fallback,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n
            .as_i64()
            .map(|x| x != 0)
            .or_else(|| n.as_u64().map(|x| x != 0))
            .or_else(|| n.as_f64().map(|x| x.is_finite() && x != 0.0))
            .unwrap_or(fallback),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return fallback;
            }
            !matches!(
                trimmed.to_ascii_lowercase().as_str(),
                "0" | "false" | "off" | "no"
            )
        }
        _ => true,
    }
}

fn json_clamp_u64(v: Option<&Value>, lo: u64, hi: u64, fallback: u64) -> u64 {
    let parsed = match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .or_else(|| n.as_i64().map(|i| i.max(0) as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite())
                    .map(|f| f.floor().max(0.0) as u64)
            }),
        Some(Value::String(s)) => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .map(|f| f.floor().max(0.0) as u64),
        _ => None,
    };
    parsed.unwrap_or(fallback).clamp(lo, hi)
}

fn norm_report_days(raw: Option<&Value>) -> Vec<u64> {
    let mut nums = Vec::new();
    match raw {
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
                if let Ok(n) = tok.parse::<f64>() {
                    if n.is_finite() {
                        nums.push(n.floor() as i64);
                    }
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(n) = item
                    .as_i64()
                    .or_else(|| {
                        item.as_f64()
                            .filter(|f| f.is_finite())
                            .map(|f| f.floor() as i64)
                    })
                    .or_else(|| item.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
                {
                    nums.push(n);
                }
            }
        }
        Some(Value::Object(map)) => {
            for (k, v) in map {
                if json_bool_lenient(Some(v), false) {
                    if let Ok(n) = k.trim().parse::<i64>() {
                        nums.push(n);
                    }
                }
            }
        }
        _ => return vec![1, 2, 3, 4, 5, 6, 7],
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for n in nums {
        let day = if n == 0 { 7 } else { n };
        if (1..=7).contains(&day) && seen.insert(day as u64) {
            out.push(day as u64);
        }
    }
    out.sort_unstable();
    if out.is_empty() {
        vec![1, 2, 3, 4, 5, 6, 7]
    } else {
        out
    }
}

fn norm_report_mode(raw: Option<&Value>, fallback: &str) -> String {
    match raw
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("anomaly_only" | "anomaly") => "anomaly_only".to_string(),
        Some("always" | "daily") => "always".to_string(),
        _ => fallback.to_string(),
    }
}

fn norm_report_format(raw: Option<&Value>, fallback: &str) -> String {
    match raw
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("detailed" | "detail") => "detailed".to_string(),
        Some("compact") => "compact".to_string(),
        _ => fallback.to_string(),
    }
}

fn apply_report_sections(
    base: &AlertSectionsDoc,
    raw: Option<&Map<String, Value>>,
) -> AlertSectionsDoc {
    let mut out = base.clone();
    let Some(map) = raw else {
        return out;
    };
    for key in REPORT_SECTION_KEYS {
        if let Some(val) = map.get(key) {
            let cur = match key {
                "traffic" => out.traffic,
                "top_clients" => out.top_clients,
                "autodirect" => out.autodirect,
                "security" => out.security,
                "dns_block" => out.dns_block,
                "proxy_ledger" => out.proxy_ledger,
                "apps" => out.apps,
                "health" => out.health,
                _ => false,
            };
            let b = json_bool_lenient(Some(val), cur);
            match key {
                "traffic" => out.traffic = b,
                "top_clients" => out.top_clients = b,
                "autodirect" => out.autodirect = b,
                "security" => out.security = b,
                "dns_block" => out.dns_block = b,
                "proxy_ledger" => out.proxy_ledger = b,
                "apps" => out.apps = b,
                "health" => out.health = b,
                _ => {}
            }
        }
    }
    out
}

fn apply_report_opts(
    cfg: &mut AlertCfgDoc,
    report_opts: Option<&Value>,
) -> Result<(), &'static str> {
    let Some(raw) = report_opts else {
        return Ok(());
    };
    if raw.is_null() {
        return Ok(());
    }
    let parsed_owned: Value;
    let obj = match raw {
        Value::String(s) => {
            if s.trim().is_empty() {
                return Ok(());
            }
            parsed_owned = serde_json::from_str::<Value>(s).map_err(|_| "invalid report_opts")?;
            parsed_owned.as_object().ok_or("invalid report_opts")?
        }
        Value::Object(m) => m,
        _ => return Err("invalid report_opts"),
    };

    if let Some(rd) = obj.get("report_days") {
        if !rd.is_array() && !rd.is_object() && !rd.is_string() {
            return Err("invalid report_days");
        }
        cfg.report_days = norm_report_days(Some(rd));
    }
    if let Some(rm) = obj.get("report_mode") {
        let m = rm
            .as_str()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(m.as_str(), "always" | "anomaly_only" | "anomaly" | "daily") {
            return Err("invalid report_mode");
        }
        cfg.report_mode = norm_report_mode(Some(rm), &cfg.report_mode);
    }
    if let Some(rf) = obj.get("report_format") {
        let f = rf
            .as_str()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(f.as_str(), "compact" | "detailed" | "detail") {
            return Err("invalid report_format");
        }
        cfg.report_format = norm_report_format(Some(rf), &cfg.report_format);
    }
    if let Some(rs) = obj.get("report_sections") {
        let map = rs.as_object().ok_or("invalid report_sections")?;
        cfg.report_sections = apply_report_sections(&cfg.report_sections, Some(map));
    }
    if let Some(rt) = obj.get("report_top") {
        cfg.report_top = json_clamp_u64(Some(rt), 1, 10, cfg.report_top);
    }
    if let Some(rh) = obj.get("report_hour") {
        cfg.report_hour = json_clamp_u64(Some(rh), 0, 23, cfg.report_hour);
    }
    Ok(())
}

/// Extract `[A-Za-z0-9_]+` event tokens matching Lua `gmatch("[%w_]+")`.
fn extract_word_tokens(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            cur.push(ch);
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn channel_id_matches(id_val: Option<&Value>, target: &str) -> bool {
    if target.is_empty() {
        return false;
    }
    match id_val {
        Some(Value::Number(n)) => n.to_string() == target,
        Some(Value::String(s)) => s == target,
        _ => false,
    }
}

fn channel_accepts(ch: &Map<String, Value>, event: &str) -> bool {
    match ch.get("events") {
        None | Some(Value::Null) => true,
        Some(Value::Array(arr)) => {
            if arr.is_empty() {
                return true;
            }
            arr.iter().any(|v| v.as_str() == Some(event))
        }
        Some(Value::Object(map)) => {
            if map.is_empty() {
                return true;
            }
            map.get(event)
                .is_some_and(|v| parse_strict_bool(Some(v)).unwrap_or(false))
        }
        _ => true,
    }
}

async fn send_notify_channel(
    ch: &Map<String, Value>,
    event: &str,
    title: &str,
    body: &str,
) -> bool {
    if ch.get("enabled").and_then(Value::as_bool) == Some(false) {
        return false;
    }
    let ctype = ch.get("type").and_then(Value::as_str).unwrap_or("");
    let res = match ctype {
        "telegram" => {
            let token = ch.get("token").and_then(Value::as_str).unwrap_or("").trim();
            let chat = ch.get("chat").and_then(Value::as_str).unwrap_or("").trim();
            if token.is_empty()
                || chat.is_empty()
                || token
                    .bytes()
                    .any(|b| b <= 0x20 || b == 0x7f || b == b'/' || b == b'?' || b == b'#')
            {
                return false;
            }
            let url = format!("https://api.telegram.org/bot{token}/sendMessage");
            let payload = json!({
                "chat_id": chat,
                "text": format!("{title}\n{body}"),
                "disable_web_page_preview": true,
            });
            http_post_json(&url, &payload, 10).await
        }
        "bark" => {
            let url = ch.get("url").and_then(Value::as_str).unwrap_or("");
            if url.is_empty() {
                return false;
            }
            let icon = ch
                .get("icon")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(DEFAULT_BARK_ICON);
            let payload = json!({
                "title": title,
                "body": body,
                "group": "OpenWrt",
                "icon": icon,
            });
            http_post_json(url, &payload, 10).await
        }
        "webhook" => {
            let url = ch.get("url").and_then(Value::as_str).unwrap_or("");
            if url.is_empty() {
                return false;
            }
            let payload = json!({
                "event": event,
                "title": title,
                "body": body,
                "ts": now_unix_secs(),
            });
            http_post_json(url, &payload, 10).await
        }
        _ => return false,
    };
    matches!(res, Ok((status, _)) if (200..300).contains(&status))
}

impl ZoraDispatcher {
    fn load_notify_fresh(&self) -> (u64, Vec<Value>, Map<String, Value>) {
        let doc = read_json_object_fresh(&self.state_path(NOTIFY_FILE));
        let seq = parse_u64_val(doc.get("seq")).unwrap_or(0);
        let channels = doc
            .get("channels")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut events = default_notify_events_map();
        if let Some(ev_map) = doc.get("events").and_then(Value::as_object) {
            for (k, v) in ev_map {
                if let Some(b) = v.as_bool() {
                    events.insert(k.clone(), Value::Bool(b));
                }
            }
        }
        (seq, channels, events)
    }

    fn save_notify_doc(
        &self,
        seq: u64,
        channels: Vec<Value>,
        events: Map<String, Value>,
    ) -> Result<(), String> {
        let path = self.state_path(NOTIFY_FILE);
        let doc = json!({
            "seq": seq,
            "channels": channels,
            "events": Value::Object(events),
        });
        write_json_atomic(&path, &doc, 0o600)?;
        self.invalidate_path(&path);
        Ok(())
    }

    pub(crate) fn load_alert_cfg_fresh(&self) -> AlertCfgDoc {
        let def = AlertCfgDoc::default();
        let doc = read_json_object_fresh(&self.state_path(ALERT_CFG_FILE));
        AlertCfgDoc {
            report_hour: json_clamp_u64(doc.get("report_hour"), 0, 23, def.report_hour),
            report_top: json_clamp_u64(doc.get("report_top"), 1, 10, def.report_top),
            report_days: norm_report_days(doc.get("report_days")),
            report_mode: norm_report_mode(doc.get("report_mode"), &def.report_mode),
            report_format: norm_report_format(doc.get("report_format"), &def.report_format),
            report_sections: apply_report_sections(
                &def.report_sections,
                doc.get("report_sections").and_then(Value::as_object),
            ),
            ct_pct: json_clamp_u64(doc.get("ct_pct"), 10, 99, def.ct_pct),
            mem_avail_mb: json_clamp_u64(doc.get("mem_avail_mb"), 32, 1500, def.mem_avail_mb),
            oom_enabled: json_bool_lenient(doc.get("oom_enabled"), def.oom_enabled),
            sys_cooldown_min: json_clamp_u64(
                doc.get("sys_cooldown_min"),
                1,
                1440,
                def.sys_cooldown_min,
            ),
            qos_check_down: json_bool_lenient(doc.get("qos_check_down"), def.qos_check_down),
            qos_rt_drop_min: json_clamp_u64(
                doc.get("qos_rt_drop_min"),
                1,
                100_000,
                def.qos_rt_drop_min,
            ),
            qos_cooldown_min: json_clamp_u64(
                doc.get("qos_cooldown_min"),
                1,
                1440,
                def.qos_cooldown_min,
            ),
        }
    }

    // -------------------------------------------------------------------------
    // 1. notifyadd
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_notifyadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("notifyadd") {
            return json!({"success": false, "error": e});
        }
        let raw_type = param_str(params, "type_", "");
        let ctype = if raw_type.trim().is_empty() {
            param_str(params, "type", "")
        } else {
            raw_type
        };
        let ctype = ctype.trim();
        if !matches!(ctype, "telegram" | "bark" | "webhook") {
            return json!({"success": false, "error": "type must be telegram, bark or webhook"});
        }

        let name = param_str(params, "name", "");
        let raw_url = param_str(params, "url", "");
        let token = param_str(params, "token", "");
        let chat = param_str(params, "chat", "");

        let validated_url = if ctype == "telegram" {
            if token.trim().is_empty() || chat.trim().is_empty() {
                return json!({"success": false, "error": "telegram needs a bot token and chat id"});
            }
            if token
                .trim()
                .bytes()
                .any(|b| b <= 0x20 || b == 0x7f || b == b'/' || b == b'?' || b == b'#')
            {
                return json!({"success": false, "error": "invalid telegram bot token"});
            }
            None
        } else {
            if raw_url.trim().is_empty() {
                return json!({"success": false, "error": "a URL is required"});
            }
            match validate_external_url(&raw_url) {
                Ok(u) => Some(u),
                Err(e) => return json!({"success": false, "error": e}),
            }
        };

        let (seq, mut channels, events) = self.load_notify_fresh();
        let max_existing = channels
            .iter()
            .filter_map(|c| parse_u64_val(c.get("id")))
            .max()
            .unwrap_or(0);
        let next_id = seq.max(max_existing).saturating_add(1);

        let mut entry = Map::new();
        entry.insert("id".to_string(), json!(next_id));
        entry.insert("type".to_string(), Value::String(ctype.to_string()));
        entry.insert(
            "name".to_string(),
            Value::String(if name.trim().is_empty() {
                ctype.to_string()
            } else {
                name
            }),
        );
        if let Some(u) = validated_url {
            entry.insert("url".to_string(), Value::String(u));
        }
        if !token.trim().is_empty() {
            entry.insert("token".to_string(), Value::String(token.trim().to_string()));
        }
        if !chat.trim().is_empty() {
            entry.insert("chat".to_string(), Value::String(chat.trim().to_string()));
        }
        entry.insert("enabled".to_string(), Value::Bool(true));
        channels.push(Value::Object(entry));

        if let Err(e) = self.save_notify_doc(next_id, channels, events) {
            return json!({"success": false, "error": e});
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "notify",
            &format!("notifyadd id={next_id} type={ctype}"),
        );
        json!({"success": true, "running": true, "id": next_id})
    }

    // -------------------------------------------------------------------------
    // 2. notifydel
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_notifydel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("notifydel") {
            return json!({"success": false, "error": e});
        }
        let id = param_str(params, "id", "");
        let (seq, mut channels, events) = self.load_notify_fresh();
        let Some(idx) = channels
            .iter()
            .position(|c| channel_id_matches(c.get("id"), &id))
        else {
            return json!({"success": false, "error": "no such channel"});
        };
        channels.remove(idx);
        if let Err(e) = self.save_notify_doc(seq, channels, events) {
            return json!({"success": false, "error": e});
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "notify",
            &format!("notifydel id={id}"),
        );
        json!({"success": true, "running": true})
    }

    // -------------------------------------------------------------------------
    // 3. notifytoggle
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_notifytoggle(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("notifytoggle") {
            return json!({"success": false, "error": e});
        }
        let id = param_str(params, "id", "");
        let enabled = param_bool(params, "enabled", false);
        let (seq, mut channels, events) = self.load_notify_fresh();
        let Some(ch) = channels
            .iter_mut()
            .find(|c| channel_id_matches(c.get("id"), &id))
            .and_then(Value::as_object_mut)
        else {
            return json!({"success": false, "error": "no such channel"});
        };
        ch.insert("enabled".to_string(), Value::Bool(enabled));
        if let Err(e) = self.save_notify_doc(seq, channels, events) {
            return json!({"success": false, "error": e});
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "notify",
            &format!("notifytoggle id={id} enabled={enabled}"),
        );
        json!({"success": true, "running": true})
    }

    // -------------------------------------------------------------------------
    // 4. notifyevents
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_notifyevents(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("notifyevents") {
            return json!({"success": false, "error": e});
        }
        let (seq, channels, mut events) = self.load_notify_fresh();
        let mut modified = false;

        match params.get("events") {
            None | Some(Value::Null) => {}
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                let parsed_json = if trimmed.starts_with('{') || trimmed.starts_with('[') {
                    serde_json::from_str::<Value>(trimmed).ok()
                } else {
                    None
                };
                match parsed_json {
                    Some(Value::Object(map)) => {
                        if map.is_empty() {
                            for ev in NOTIFY_EVENT_NAMES {
                                events.insert(ev.to_string(), Value::Bool(false));
                            }
                        } else {
                            for ev in NOTIFY_EVENT_NAMES {
                                if let Some(v) = map.get(ev) {
                                    let b = parse_strict_bool(Some(v)).unwrap_or(false);
                                    events.insert(ev.to_string(), Value::Bool(b));
                                }
                            }
                        }
                    }
                    Some(Value::Array(arr)) => {
                        let enabled_set: HashSet<String> = arr
                            .iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect();
                        for ev in NOTIFY_EVENT_NAMES {
                            events.insert(ev.to_string(), Value::Bool(enabled_set.contains(ev)));
                        }
                    }
                    _ => {
                        let tokens: HashSet<String> =
                            extract_word_tokens(raw).into_iter().collect();
                        for ev in NOTIFY_EVENT_NAMES {
                            events.insert(ev.to_string(), Value::Bool(tokens.contains(ev)));
                        }
                    }
                }
                modified = true;
            }
            Some(Value::Array(arr)) => {
                let enabled_set: HashSet<String> = arr
                    .iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect();
                for ev in NOTIFY_EVENT_NAMES {
                    events.insert(ev.to_string(), Value::Bool(enabled_set.contains(ev)));
                }
                modified = true;
            }
            Some(Value::Object(map)) => {
                if map.is_empty() {
                    for ev in NOTIFY_EVENT_NAMES {
                        events.insert(ev.to_string(), Value::Bool(false));
                    }
                } else {
                    for ev in NOTIFY_EVENT_NAMES {
                        if let Some(v) = map.get(ev) {
                            let b = parse_strict_bool(Some(v)).unwrap_or(false);
                            events.insert(ev.to_string(), Value::Bool(b));
                        }
                    }
                }
                modified = true;
            }
            Some(_) => {}
        }

        if modified {
            if let Err(e) = self.save_notify_doc(seq, channels, events.clone()) {
                return json!({"success": false, "error": e});
            }
            append_evlog(&self.cfg.tmp_dir, "info", "notify", "notifyevents updated");
        }
        json!({"success": true, "running": true, "events": Value::Object(events)})
    }

    // -------------------------------------------------------------------------
    // 5. notifychannelset
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_notifychannelset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("notifychannelset") {
            return json!({"success": false, "error": e});
        }
        let id = param_str(params, "id", "");
        let (seq, mut channels, events) = self.load_notify_fresh();
        let Some(target) = channels
            .iter_mut()
            .find(|c| channel_id_matches(c.get("id"), &id))
            .and_then(Value::as_object_mut)
        else {
            return json!({"success": false, "error": "no such channel"});
        };

        let raw_events = params.get("events");
        let parsed_list: Option<Vec<String>> = match raw_events {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                let trimmed = s.trim();
                if trimmed.is_empty() || trimmed == "all" {
                    None
                } else if trimmed.starts_with('[') {
                    let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) else {
                        return json!({"success": false, "error": "invalid events filter"});
                    };
                    let mut list = Vec::with_capacity(arr.len());
                    for item in arr {
                        let Some(ev) = item.as_str() else {
                            return json!({"success": false, "error": "invalid events filter"});
                        };
                        list.push(ev.to_string());
                    }
                    Some(list)
                } else if trimmed.starts_with('{') {
                    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) else {
                        return json!({"success": false, "error": "invalid events filter"});
                    };
                    let mut list = Vec::new();
                    for (k, v) in map {
                        if parse_strict_bool(Some(&v)).unwrap_or(false) {
                            list.push(k);
                        }
                    }
                    Some(list)
                } else {
                    Some(extract_word_tokens(trimmed))
                }
            }
            Some(Value::Array(arr)) => {
                let mut list = Vec::with_capacity(arr.len());
                for item in arr {
                    let Some(ev) = item.as_str() else {
                        return json!({"success": false, "error": "invalid events filter"});
                    };
                    list.push(ev.to_string());
                }
                Some(list)
            }
            Some(Value::Object(map)) => {
                let mut list = Vec::new();
                for (k, v) in map {
                    if parse_strict_bool(Some(v)).unwrap_or(false) {
                        list.push(k.clone());
                    }
                }
                Some(list)
            }
            Some(_) => return json!({"success": false, "error": "invalid events filter"}),
        };

        let clean: Vec<String> = if let Some(list) = parsed_list {
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for ev in list {
                if !is_known_notify_event(&ev) {
                    return json!({"success": false, "error": format!("unknown event: {ev}")});
                }
                if seen.insert(ev.clone()) {
                    out.push(ev);
                }
            }
            out.sort_unstable();
            out
        } else {
            Vec::new()
        };

        let target_id = target.get("id").cloned().unwrap_or_else(|| json!(id));
        if clean.is_empty() {
            target.remove("events");
        } else {
            target.insert("events".to_string(), json!(clean));
        }

        if let Err(e) = self.save_notify_doc(seq, channels, events) {
            return json!({"success": false, "error": e});
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "notify",
            &format!("notifychannelset id={id} count={}", clean.len()),
        );
        json!({"success": true, "running": true, "id": target_id, "events": clean})
    }

    // -------------------------------------------------------------------------
    // 6. notifytest & structured notification dispatch + retry queue
    // -------------------------------------------------------------------------
    pub(crate) fn notify_dispatch_ctx(&self) -> NotifyDispatchCtx {
        NotifyDispatchCtx {
            state_dir: self.cfg.state_dir.clone(),
            read_only: self.cfg.read_only,
            run_nft_selfcheck: self.cfg.run_nft_selfcheck,
            started_at: self.started_at,
            retry_queue: Arc::clone(&self.notify_retry_queue),
        }
    }

    /// Send a structured notification event to all enabled channels that accept `event`
    /// when global `events[event]` is true. Transient send failures are queued into the
    /// bounded in-RAM retry queue (`30s -> 120s -> 300s`).
    pub(crate) async fn dispatch_notify_event(&self, event: &str, title: &str, body: &str) -> usize {
        self.notify_dispatch_ctx()
            .dispatch_event(event, title, body)
            .await
    }

    /// Retry due notifications in the bounded in-RAM queue, returning `(delivered, exhausted)`.
    pub(crate) async fn drain_notify_retry_queue(&self, mono_now: u64) -> (usize, usize) {
        if self.cfg.read_only || !self.cfg.run_nft_selfcheck {
            return (0, 0);
        }
        drain_notify_retry_queue_core(
            &self.cfg.tmp_dir,
            &self.notify_retry_queue,
            mono_now,
            |obj, ev, t, b| async move { send_notify_channel(&obj, &ev, &t, &b).await },
        )
        .await
    }

    pub(crate) async fn rpc_notifytest(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("notifytest") {
            return json!({"success": false, "error": e});
        }
        let id = param_str(params, "id", "");
        let (_seq, channels, _events) = self.load_notify_fresh();
        let Some(ch) = channels
            .iter()
            .find(|c| channel_id_matches(c.get("id"), &id))
            .and_then(Value::as_object)
        else {
            return json!({"success": false, "error": "no such channel"});
        };

        let sent = send_notify_channel(
            ch,
            "test",
            "OpenWrt test",
            "This is a test message from luci-app-zora.",
        )
        .await;
        append_evlog(
            &self.cfg.tmp_dir,
            if sent { "info" } else { "warn" },
            "notify",
            &format!("notifytest id={id} sent={sent}"),
        );
        if sent {
            json!({"success": true, "running": true})
        } else {
            json!({
                "success": false,
                "running": true,
                "error": "send failed (check URL/token)",
            })
        }
    }

    // -------------------------------------------------------------------------
    // 7. alertcfgset
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_alertcfgset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("alertcfgset") {
            return json!({"success": false, "error": e});
        }
        let mut cfg = self.load_alert_cfg_fresh();
        cfg.report_hour = json_clamp_u64(params.get("report_hour"), 0, 23, cfg.report_hour);
        cfg.report_top = json_clamp_u64(params.get("report_top"), 1, 10, cfg.report_top);
        cfg.ct_pct = json_clamp_u64(params.get("ct_pct"), 10, 99, cfg.ct_pct);
        cfg.mem_avail_mb = json_clamp_u64(params.get("mem_avail_mb"), 32, 1500, cfg.mem_avail_mb);
        cfg.oom_enabled = json_bool_lenient(params.get("oom_enabled"), cfg.oom_enabled);
        cfg.sys_cooldown_min = json_clamp_u64(
            params.get("sys_cooldown_min"),
            1,
            1440,
            cfg.sys_cooldown_min,
        );
        cfg.qos_check_down = json_bool_lenient(params.get("qos_check_down"), cfg.qos_check_down);
        cfg.qos_rt_drop_min = json_clamp_u64(
            params.get("qos_rt_drop_min"),
            1,
            100_000,
            cfg.qos_rt_drop_min,
        );
        cfg.qos_cooldown_min = json_clamp_u64(
            params.get("qos_cooldown_min"),
            1,
            1440,
            cfg.qos_cooldown_min,
        );

        if let Err(err_msg) = apply_report_opts(&mut cfg, params.get("report_opts")) {
            return json!({"success": false, "error": err_msg});
        }

        let cfg_val = match serde_json::to_value(&cfg) {
            Ok(v) => v,
            Err(e) => {
                return json!({"success": false, "error": format!("encode alert config failed: {e}")})
            }
        };
        let path = self.state_path(ALERT_CFG_FILE);
        if let Err(e) = write_json_atomic(&path, &cfg_val, 0o644) {
            return json!({"success": false, "error": e});
        }
        self.invalidate_path(&path);
        append_evlog(&self.cfg.tmp_dir, "info", "alert", "alertcfgset updated");
        json!({"success": true, "running": true, "config": cfg_val})
    }

    // -------------------------------------------------------------------------
    // 8. dailyreporttest
    // -------------------------------------------------------------------------
    pub(crate) async fn rpc_dailyreporttest(&self) -> Value {
        if let Err(e) = self.ensure_writable("dailyreporttest") {
            return json!({"success": false, "error": e});
        }
        let preview_res = self.rpc_dailyreportpreview(&json!({})).await;
        if preview_res.get("success").and_then(Value::as_bool) != Some(true) {
            return preview_res;
        }
        let title = preview_res
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let body = preview_res
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let day = preview_res
            .get("day")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let preview = preview_res
            .get("preview")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let meta = preview_res
            .get("meta")
            .cloned()
            .unwrap_or_else(|| json!({}));

        let (_seq, channels, events) = self.load_notify_fresh();
        let mut sent = 0u64;
        let global_enabled = events
            .get("daily_report")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if global_enabled {
            for ch in &channels {
                if let Some(obj) = ch.as_object() {
                    if channel_accepts(obj, "daily_report")
                        && send_notify_channel(obj, "daily_report", &title, &body).await
                    {
                        sent = sent.saturating_add(1);
                    }
                }
            }
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "notify",
            &format!("dailyreporttest day={day} sent={sent}"),
        );
        json!({
            "success": true,
            "running": true,
            "sent": sent,
            "title": title,
            "body": body,
            "meta": meta,
            "day": day,
            "preview": preview,
        })
    }

    // -------------------------------------------------------------------------
    // 9. autoset
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_autoset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("autoset") {
            return json!({"success": false, "error": e});
        }
        let path = self.state_path(AUTO_CFG_FILE);
        let mut doc = read_json_object_fresh(&path);

        let mut enabled = doc.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let mut threshold = parse_u64_val(doc.get("threshold")).unwrap_or(5);
        let mut window = parse_u64_val(doc.get("window")).unwrap_or(600);
        let mut ttl = parse_u64_val(doc.get("ttl")).unwrap_or(86400);
        let mut ssh_password = doc
            .get("ssh_password")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let mut ssh_user = doc.get("ssh_user").and_then(Value::as_bool).unwrap_or(true);
        let mut web_auth = doc.get("web_auth").and_then(Value::as_bool).unwrap_or(true);
        let imported = doc
            .get("imported")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        if let Some(b) = parse_strict_bool(params.get("enabled")) {
            enabled = b;
        }
        if let Some(v) = param_i64(params, "threshold") {
            if (1..=100).contains(&v) {
                threshold = v as u64;
            }
        }
        if let Some(v) = param_i64(params, "window") {
            if (60..=86400).contains(&v) {
                window = v as u64;
            }
        }
        if let Some(v) = param_i64(params, "ttl") {
            if (0..=2_592_000).contains(&v) {
                ttl = v as u64;
            }
        }
        if let Some(b) = parse_strict_bool(params.get("ssh_password")) {
            ssh_password = b;
        }
        if let Some(b) = parse_strict_bool(params.get("ssh_user")) {
            ssh_user = b;
        }
        if let Some(b) = parse_strict_bool(params.get("web_auth")) {
            web_auth = b;
        }

        doc.insert("enabled".to_string(), Value::Bool(enabled));
        doc.insert("threshold".to_string(), json!(threshold));
        doc.insert("window".to_string(), json!(window));
        doc.insert("ttl".to_string(), json!(ttl));
        doc.insert("ssh_password".to_string(), Value::Bool(ssh_password));
        doc.insert("ssh_user".to_string(), Value::Bool(ssh_user));
        doc.insert("web_auth".to_string(), Value::Bool(web_auth));
        doc.insert("imported".to_string(), Value::Bool(imported));

        if let Err(e) = write_json_atomic(&path, &Value::Object(doc), 0o644) {
            return json!({"success": false, "error": e});
        }
        self.invalidate_path(&path);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "autoban",
            &format!("autoset enabled={enabled} threshold={threshold} window={window} ttl={ttl}"),
        );
        json!({
            "success": true,
            "running": true,
            "enabled": enabled,
            "threshold": threshold,
            "window": window,
            "ttl": ttl,
            "ssh_password": ssh_password,
            "ssh_user": ssh_user,
            "web_auth": web_auth,
        })
    }

    // -------------------------------------------------------------------------
    // 10. proxyadd
    // -------------------------------------------------------------------------
    pub(crate) async fn rpc_proxyadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("proxyadd") {
            return json!({"success": false, "error": e});
        }
        let raw_ip = param_str(params, "ip", "");
        let Some(norm) = normalize_ip_or_cidr(&raw_ip) else {
            return json!({"success": false, "error": "invalid IP address"});
        };

        let path = self.state_path(TRUSTED_PROXIES_FILE);
        let mut doc = read_json_object_fresh(&path);
        if doc.contains_key(&norm) {
            return json!({"success": true, "running": true, "ip": norm, "duplicate": true});
        }

        doc.insert(norm.clone(), Value::Bool(true));
        if let Err(e) = write_json_atomic(&path, &Value::Object(doc), 0o644) {
            return json!({"success": false, "error": e});
        }
        self.invalidate_path(&path);

        // Non-negotiable invariant: a trusted proxy must never remain in blocked_ips.json
        // or the live kernel `inet zora_block` table.
        let blocked_path = self.state_path(BLOCKED_IPS_FILE);
        let mut removed_any = false;
        if blocked_path.exists() {
            let mut blocked = read_json_object_fresh(&blocked_path);
            let before = blocked.len();
            let new_cidr = ParsedCidr::parse(&norm);
            blocked.retain(|k, _| {
                k != &norm
                    && !new_cidr
                        .zip(ParsedCidr::parse(k))
                        .is_some_and(|(nc, kc)| nc.overlaps(&kc))
            });
            if blocked.len() != before
                && write_json_atomic(&blocked_path, &Value::Object(blocked), 0o644).is_ok()
            {
                self.invalidate_path(&blocked_path);
                removed_any = true;
            }
        }
        if removed_any {
            let _ = self.reconcile_zora_block().await;
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "proxy",
            &format!("proxyadd ip={norm}"),
        );
        json!({"success": true, "running": true, "ip": norm})
    }

    // -------------------------------------------------------------------------
    // 11. proxydel
    // -------------------------------------------------------------------------
    pub(crate) fn rpc_proxydel(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("proxydel") {
            return json!({"success": false, "error": e});
        }
        let raw_ip = param_str(params, "ip", "");
        let Some(norm) = normalize_ip_or_cidr(&raw_ip) else {
            return json!({"success": false, "error": "invalid IP address"});
        };

        let path = self.state_path(TRUSTED_PROXIES_FILE);
        let mut doc = read_json_object_fresh(&path);
        let legacy_key = raw_ip.trim().to_ascii_lowercase();
        let removed = doc.remove(&norm).is_some()
            || (legacy_key != norm && doc.remove(&legacy_key).is_some());
        if !removed {
            return json!({"success": false, "error": "not a trusted proxy"});
        }

        if let Err(e) = write_json_atomic(&path, &Value::Object(doc), 0o644) {
            return json!({"success": false, "error": e});
        }
        self.invalidate_path(&path);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "proxy",
            &format!("proxydel ip={norm}"),
        );
        json!({"success": true, "running": true})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use tokio::sync::watch;
    use zora_ebpf::{EbpfConfig, EbpfRuntime};
    use zora_geoip::{GeoIpConfig, GeoIpManager};

    use crate::rpc::ZoraConfig;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(tag: &str) -> Self {
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let p = std::env::temp_dir().join(format!(
                "zora-write-notify-{tag}-{}-{seq}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&p);
            fs::create_dir_all(&p).unwrap();
            Self(p)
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

    async fn build_dispatcher(state_dir: &Path, tmp_dir: &Path, read_only: bool) -> ZoraDispatcher {
        fs::create_dir_all(state_dir).unwrap();
        fs::create_dir_all(tmp_dir).unwrap();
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
            read_only,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    #[tokio::test]
    async fn test_notify_channel_crud_and_mode_600() {
        let td = TestDir::new("notify-crud");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let d = build_dispatcher(&state, &tmp, false).await;

        // Invalid type / missing fields rejected
        assert_eq!(d.rpc_notifyadd(&json!({"type_": "smtp"}))["success"], false);
        assert_eq!(
            d.rpc_notifyadd(&json!({"type_": "telegram", "token": "abc"}))["success"],
            false
        );
        assert_eq!(
            d.rpc_notifyadd(&json!({"type_": "telegram", "token": "bad/tok", "chat": "1"}))
                ["success"],
            false
        );
        assert_eq!(
            d.rpc_notifyadd(&json!({"type_": "bark", "url": ""}))["success"],
            false
        );

        // Add bark via `type_`, webhook via relaxed `type`, and telegram
        let r1 = d.rpc_notifyadd(&json!({
            "type_": "bark",
            "name": "MyBark",
            "url": "https://api.day.app/SecretKey123/"
        }));
        assert_eq!(r1["success"], true);
        assert_eq!(r1["id"], 1);

        let r2 = d.rpc_notifyadd(&json!({
            "type": "webhook",
            "name": "OpsHook",
            "url": "https://hooks.example.com/v1/alerts?token=xyz"
        }));
        assert_eq!(r2["success"], true);
        assert_eq!(r2["id"], 2);

        let r3 = d.rpc_notifyadd(&json!({
            "type_": "telegram",
            "token": "123456:ABC-DEF_ghi",
            "chat": "-10012345"
        }));
        assert_eq!(r3["success"], true);
        assert_eq!(r3["id"], 3);

        // notify.json must be mode 0o600 because it holds tokens/URLs
        let mode = fs::metadata(state.join("notify.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);

        // Verify cache invalidation + masking via rpc_notifyget
        let got = d.rpc_notifyget();
        assert_eq!(got["channels"].as_array().unwrap().len(), 3);
        assert_eq!(got["channels"][0]["url"], "https://api.day.app/***");
        assert_eq!(got["channels"][2]["name"], "telegram");
        assert_eq!(got["channels"][2]["token"], "***");
        assert_eq!(got["channels"][2]["has_token"], true);

        // Toggle channel 2 off then back on
        let t_off = d.rpc_notifytoggle(&json!({"id": "2", "enabled": "0"}));
        assert_eq!(t_off["success"], true);
        assert_eq!(d.rpc_notifyget()["channels"][1]["enabled"], false);

        let t_on = d.rpc_notifytoggle(&json!({"id": 2, "enabled": true}));
        assert_eq!(t_on["success"], true);
        assert_eq!(d.rpc_notifyget()["channels"][1]["enabled"], true);

        assert_eq!(
            d.rpc_notifytoggle(&json!({"id": "999", "enabled": "1"}))["success"],
            false
        );

        // Delete channel 1
        assert_eq!(d.rpc_notifydel(&json!({"id": "1"}))["success"], true);
        assert_eq!(d.rpc_notifydel(&json!({"id": "1"}))["success"], false);
        assert_eq!(d.rpc_notifyget()["channels"].as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn test_notifyadd_ssrf_rejection() {
        let td = TestDir::new("notify-ssrf");
        let d = build_dispatcher(&td.path().join("state"), &td.path().join("tmp"), false).await;

        for bad_url in [
            "http://127.0.0.1/hook",
            "http://localhost:8080/push",
            "http://192.168.1.1/api",
            "http://10.0.0.5/hook",
            "http://172.16.0.9/hook",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/hook",
            "http://[fe80::1]/hook",
            "http://[fc00::1]/hook",
            "http://2130706433/hook",
            "https://router.lan/push",
            "file:///etc/passwd",
            "ftp://example.com/push",
            "https://user:pass@example.com/hook",
        ] {
            for kind in ["bark", "webhook"] {
                let res = d.rpc_notifyadd(&json!({"type_": kind, "url": bad_url}));
                assert_eq!(
                    res["success"], false,
                    "expected SSRF rejection for {kind} url '{bad_url}'"
                );
            }
        }
    }

    #[tokio::test]
    async fn test_notifyevents_and_notifychannelset() {
        let td = TestDir::new("notify-events");
        let d = build_dispatcher(&td.path().join("state"), &td.path().join("tmp"), false).await;

        assert_eq!(
            d.rpc_notifyadd(&json!({
                "type_": "webhook",
                "name": "Hook",
                "url": "https://hooks.example.com/alerts"
            }))["id"],
            1
        );

        // CSV list enables only listed events
        let ev1 = d.rpc_notifyevents(&json!({"events": "sys_alert,daily_report"}));
        assert_eq!(ev1["success"], true);
        assert_eq!(ev1["events"]["sys_alert"], true);
        assert_eq!(ev1["events"]["daily_report"], true);
        assert_eq!(ev1["events"]["auto_block"], false);

        // Map update merges selectively
        let ev2 = d.rpc_notifyevents(&json!({"events": {"auto_block": true, "sys_alert": false}}));
        assert_eq!(ev2["events"]["auto_block"], true);
        assert_eq!(ev2["events"]["sys_alert"], false);
        assert_eq!(ev2["events"]["daily_report"], true);

        // Empty string disables all
        let ev3 = d.rpc_notifyevents(&json!({"events": ""}));
        assert_eq!(ev3["events"]["daily_report"], false);
        assert_eq!(ev3["events"]["auto_block"], false);

        // notifychannelset: JSON array string dedupes & sorts
        let ch1 = d.rpc_notifychannelset(&json!({
            "id": "1",
            "events": "[\"sys_alert\",\"sys_alert\",\"autodirect_change\"]"
        }));
        assert_eq!(ch1["success"], true);
        assert_eq!(ch1["events"], json!(["autodirect_change", "sys_alert"]));
        assert_eq!(
            d.rpc_notifyget()["channels"][0]["events"],
            json!(["autodirect_change", "sys_alert"])
        );

        // Native JSON array
        let ch2 = d.rpc_notifychannelset(&json!({
            "id": 1,
            "events": ["qos_alert", "daily_report", "qos_alert"]
        }));
        assert_eq!(ch2["success"], true);
        assert_eq!(ch2["events"], json!(["daily_report", "qos_alert"]));

        // Clear with "all", "", and "[]"
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": "all"}))["events"],
            json!([])
        );
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": "sys_alert"}))["events"],
            json!(["sys_alert"])
        );
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": ""}))["events"],
            json!([])
        );
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": "[]"}))["events"],
            json!([])
        );

        // Reject unknown events, malformed JSON, and missing channels
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": "bogus_event"}))["success"],
            false
        );
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": "[not-json"}))["success"],
            false
        );
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "1", "events": "[\"bogus_event\"]"}))["success"],
            false
        );
        assert_eq!(
            d.rpc_notifychannelset(&json!({"id": "999", "events": "all"}))["success"],
            false
        );
    }

    #[tokio::test]
    async fn test_notifytest_and_dailyreporttest() {
        let td = TestDir::new("notify-dispatch");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let d = build_dispatcher(&state, &tmp, false).await;

        // Missing channel
        assert_eq!(
            d.rpc_notifytest(&json!({"id": "1"})).await["success"],
            false
        );

        // Disabled channel fails fast without network
        d.rpc_notifyadd(&json!({
            "type_": "webhook",
            "url": "https://hooks.example.com/test"
        }));
        d.rpc_notifytoggle(&json!({"id": "1", "enabled": "0"}));
        let test_dis = d.rpc_notifytest(&json!({"id": "1"})).await;
        assert_eq!(test_dis["success"], false);
        assert_eq!(test_dis["error"], "send failed (check URL/token)");

        // Even if a private SSRF URL is hand-edited into notify.json, dispatch blocks it
        fs::write(
            state.join("notify.json"),
            json!({
                "seq": 2,
                "channels": [
                    {"id": 1, "type": "webhook", "name": "Filtered", "url": "http://127.0.0.1/ssrf", "enabled": true, "events": ["sys_alert"]},
                    {"id": 2, "type": "bark", "name": "SSRF", "url": "http://127.0.0.1/ssrf", "enabled": true}
                ],
                "events": {"daily_report": true}
            })
            .to_string(),
        )
        .unwrap();
        let test_ssrf = d.rpc_notifytest(&json!({"id": "2"})).await;
        assert_eq!(test_ssrf["success"], false);

        // dailyreporttest composes preview and attempts matching channels (SSRF blocked -> sent=0)
        let dr = d.rpc_dailyreporttest().await;
        assert_eq!(dr["success"], true);
        assert_eq!(dr["sent"], 0);
        assert!(!dr["title"].as_str().unwrap_or("").is_empty());
        assert!(!dr["body"].as_str().unwrap_or("").is_empty());
        assert!(!dr["day"].as_str().unwrap_or("").is_empty());
    }

    #[tokio::test]
    async fn test_alertcfgset_partial_updates_and_report_opts() {
        let td = TestDir::new("alertcfg");
        let d = build_dispatcher(&td.path().join("state"), &td.path().join("tmp"), false).await;

        // Decoupled partial update #1 (only sys alert fields)
        let r1 = d.rpc_alertcfgset(&json!({
            "ct_pct": "90",
            "oom_enabled": "0",
            "sys_cooldown_min": "45"
        }));
        assert_eq!(r1["success"], true);
        assert_eq!(r1["config"]["ct_pct"], 90);
        assert_eq!(r1["config"]["oom_enabled"], false);
        assert_eq!(r1["config"]["sys_cooldown_min"], 45);
        assert_eq!(r1["config"]["report_hour"], 8);
        assert_eq!(r1["config"]["mem_avail_mb"], 200);

        // Decoupled partial update #2 (daily report + report_opts JSON string) preserves #1
        let r2 = d.rpc_alertcfgset(&json!({
            "report_hour": "6",
            "qos_check_down": false,
            "report_opts": "{\"report_days\":[0,1,3,1],\"report_mode\":\"anomaly\",\"report_format\":\"detail\",\"report_sections\":{\"health\":true,\"security\":false},\"report_top\":5}"
        }));
        assert_eq!(r2["success"], true);
        assert_eq!(r2["config"]["ct_pct"], 90);
        assert_eq!(r2["config"]["oom_enabled"], false);
        assert_eq!(r2["config"]["report_hour"], 6);
        assert_eq!(r2["config"]["report_top"], 5);
        assert_eq!(r2["config"]["qos_check_down"], false);
        assert_eq!(r2["config"]["report_days"], json!([1, 3, 7]));
        assert_eq!(r2["config"]["report_mode"], "anomaly_only");
        assert_eq!(r2["config"]["report_format"], "detailed");
        assert_eq!(r2["config"]["report_sections"]["health"], true);
        assert_eq!(r2["config"]["report_sections"]["security"], false);
        assert_eq!(r2["config"]["report_sections"]["traffic"], true);

        // Verify parity with rpc_alertcfgget
        let got = d.rpc_alertcfgget();
        assert_eq!(got["config"], r2["config"]);

        // Clamping bounds
        let r3 = d.rpc_alertcfgset(&json!({
            "ct_pct": 150,
            "mem_avail_mb": 1,
            "qos_rt_drop_min": 0
        }));
        assert_eq!(r3["config"]["ct_pct"], 99);
        assert_eq!(r3["config"]["mem_avail_mb"], 32);
        assert_eq!(r3["config"]["qos_rt_drop_min"], 1);

        // Validation errors reject without corrupting persisted file
        assert_eq!(
            d.rpc_alertcfgset(&json!({"report_opts": "{bad-json"}))["success"],
            false
        );
        assert_eq!(
            d.rpc_alertcfgset(&json!({"report_opts": {"report_mode": "never"}}))["success"],
            false
        );
        assert_eq!(
            d.rpc_alertcfgset(&json!({"report_opts": {"report_format": "xml"}}))["success"],
            false
        );
        assert_eq!(
            d.rpc_alertcfgset(&json!({"report_opts": {"report_sections": "bad"}}))["success"],
            false
        );
        assert_eq!(
            d.rpc_alertcfgset(&json!({"report_opts": {"report_days": 123}}))["success"],
            false
        );
        assert_eq!(d.rpc_alertcfgget()["config"]["report_hour"], 6);
    }

    #[tokio::test]
    async fn test_autoset_partial_updates_and_bounds() {
        let td = TestDir::new("autoset");
        let state = td.path().join("state");
        let d = build_dispatcher(&state, &td.path().join("tmp"), false).await;

        fs::write(
            state.join("auto.json"),
            json!({"imported": true, "threshold": 7}).to_string(),
        )
        .unwrap();

        let r1 = d.rpc_autoset(&json!({
            "enabled": "0",
            "window": "300",
            "ttl": "0",
            "web_auth": false
        }));
        assert_eq!(r1["success"], true);
        assert_eq!(r1["enabled"], false);
        assert_eq!(r1["threshold"], 7);
        assert_eq!(r1["window"], 300);
        assert_eq!(r1["ttl"], 0);
        assert_eq!(r1["ssh_password"], true);
        assert_eq!(r1["web_auth"], false);

        // Out-of-range numeric fields are ignored (preserving previous values)
        let r2 = d.rpc_autoset(&json!({
            "threshold": "999",
            "window": "10",
            "ttl": "-5"
        }));
        assert_eq!(r2["threshold"], 7);
        assert_eq!(r2["window"], 300);
        assert_eq!(r2["ttl"], 0);

        // Verify parity with rpc_autoget (including preserved `imported`)
        let got = d.rpc_autoget();
        assert_eq!(got["enabled"], false);
        assert_eq!(got["threshold"], 7);
        assert_eq!(got["window"], 300);
        assert_eq!(got["ttl"], 0);
        assert_eq!(got["web_auth"], false);
        assert_eq!(got["imported"], true);
    }

    #[tokio::test]
    async fn test_proxyadd_proxydel_validation_and_evlog() {
        let td = TestDir::new("proxies");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let d = build_dispatcher(&state, &tmp, false).await;

        // Pre-seed blocked_ips.json to verify proxyadd unblocks the newly trusted proxy
        fs::write(
            state.join("blocked_ips.json"),
            json!({"192.168.1.5": {"source": "auto"}, "1.2.3.4": {"source": "manual"}}).to_string(),
        )
        .unwrap();

        // Reject invalid IP / CIDR inputs
        for bad in [
            "",
            "not-an-ip",
            "999.1.1.1",
            "1.2.3.4/33",
            "1.2.3.4/-1",
            "2001:db8::1/129",
            "fe80::1%eth0",
            "1.2.3.4/abc",
        ] {
            assert_eq!(
                d.rpc_proxyadd(&json!({"ip": bad})).await["success"],
                false,
                "expected proxyadd rejection for '{bad}'"
            );
            assert_eq!(
                d.rpc_proxydel(&json!({"ip": bad}))["success"],
                false,
                "expected proxydel rejection for '{bad}'"
            );
        }

        let a1 = d.rpc_proxyadd(&json!({"ip": "192.168.1.5"})).await;
        assert_eq!(a1["success"], true);
        assert_eq!(a1["ip"], "192.168.1.5");
        assert!(a1.get("duplicate").is_none());

        // Duplicate detection
        let a1_dup = d.rpc_proxyadd(&json!({"ip": "192.168.1.5"})).await;
        assert_eq!(a1_dup["success"], true);
        assert_eq!(a1_dup["duplicate"], true);

        // CIDR + IPv6 canonicalization
        assert_eq!(
            d.rpc_proxyadd(&json!({"ip": "10.0.0.0/8"})).await["ip"],
            "10.0.0.0/8"
        );
        assert_eq!(
            d.rpc_proxyadd(&json!({"ip": "2001:0DB8::1"})).await["ip"],
            "2001:db8::1"
        );
        assert_eq!(
            d.rpc_proxyadd(&json!({"ip": "FD00::/8"})).await["ip"],
            "fd00::/8"
        );

        // Permissions must be 0o644
        let mode = fs::metadata(state.join("trusted_proxies.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o644);

        // blocked_ips.json must have evicted 192.168.1.5 while keeping 1.2.3.4
        let blocked = read_json_object_fresh(&state.join("blocked_ips.json"));
        assert!(!blocked.contains_key("192.168.1.5"));
        assert!(blocked.contains_key("1.2.3.4"));

        // Verify via rpc_proxylist
        let listed = d.rpc_proxylist();
        assert_eq!(listed["proxies"].as_array().unwrap().len(), 4);

        // Delete existing & non-existing
        assert_eq!(
            d.rpc_proxydel(&json!({"ip": "2001:0db8::1"}))["success"],
            true
        );
        assert_eq!(
            d.rpc_proxydel(&json!({"ip": "2001:db8::1"}))["success"],
            false
        );
        assert_eq!(d.rpc_proxylist()["proxies"].as_array().unwrap().len(), 3);

        // Audit evlog written
        let evlog = fs::read_to_string(tmp.join("zora-events.log")).unwrap();
        assert!(evlog.contains("proxyadd ip=192.168.1.5"));
        assert!(evlog.contains("proxydel ip=2001:db8::1"));
    }

    #[tokio::test]
    async fn test_read_only_mode_rejects_all_11_write_rpcs() {
        let td = TestDir::new("readonly");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let d = build_dispatcher(&state, &tmp, true).await;

        let results = [
            d.rpc_notifyadd(&json!({"type_": "webhook", "url": "https://example.com/a"})),
            d.rpc_notifydel(&json!({"id": "1"})),
            d.rpc_notifytoggle(&json!({"id": "1", "enabled": "1"})),
            d.rpc_notifyevents(&json!({"events": "sys_alert"})),
            d.rpc_notifychannelset(&json!({"id": "1", "events": "all"})),
            d.rpc_notifytest(&json!({"id": "1"})).await,
            d.rpc_alertcfgset(&json!({"report_hour": "9"})),
            d.rpc_dailyreporttest().await,
            d.rpc_autoset(&json!({"enabled": "0"})),
            d.rpc_proxyadd(&json!({"ip": "192.168.1.5"})).await,
            d.rpc_proxydel(&json!({"ip": "192.168.1.5"})),
        ];

        for (idx, res) in results.iter().enumerate() {
            assert_eq!(res["success"], false, "RPC #{idx} must fail in --read-only");
            assert!(
                res["error"].as_str().unwrap_or("").contains("--read-only"),
                "RPC #{idx} error must mention --read-only: {res}"
            );
        }

        // State directory must remain completely empty
        assert_eq!(fs::read_dir(&state).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn test_proxyadd_removes_overlapping_covering_cidrs_from_blocked_ips() {
        let td = TestDir::new("proxy_overlap");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let d = build_dispatcher(&state, &tmp, false).await;

        write_json_atomic(
            &state.join("blocked_ips.json"),
            &json!({
                "192.168.1.0/24": {"since": 100, "note": "covering v4 cidr"},
                "1.2.3.4": {"since": 100, "note": "unrelated v4"},
                "2001:db8::/32": {"since": 100, "note": "covering v6 cidr"},
                "2001:db9::1": {"since": 100, "note": "unrelated v6"}
            }),
            0o644,
        )
        .unwrap();

        let res_v4 = d.rpc_proxyadd(&json!({"ip": "192.168.1.2"})).await;
        assert_eq!(res_v4["success"], true);

        let blocked = read_json_object_fresh(&state.join("blocked_ips.json"));
        assert!(
            !blocked.contains_key("192.168.1.0/24"),
            "covering IPv4 CIDR must be removed when trusted proxy inside it is added"
        );
        assert!(blocked.contains_key("1.2.3.4"));
        assert!(blocked.contains_key("2001:db8::/32"));

        // Verify reconcile_zora_block() rendered updated ruleset without the evicted CIDR
        let nft_after_v4 = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(!nft_after_v4.contains("192.168.1.0/24"));
        assert!(nft_after_v4.contains("1.2.3.4"));

        let res_v6 = d.rpc_proxyadd(&json!({"ip": "2001:db8::1"})).await;
        assert_eq!(res_v6["success"], true);
        let blocked_after_v6 = read_json_object_fresh(&state.join("blocked_ips.json"));
        assert!(
            !blocked_after_v6.contains_key("2001:db8::/32"),
            "covering IPv6 CIDR must be removed when trusted proxy inside it is added"
        );
        assert!(blocked_after_v6.contains_key("2001:db9::1"));
        assert!(blocked_after_v6.contains_key("1.2.3.4"));

        let nft_after_v6 = fs::read_to_string(tmp.join("90-zora-block.nft")).unwrap();
        assert!(!nft_after_v6.contains("2001:db8::/32"));
        assert!(nft_after_v6.contains("2001:db9::1"));
    }

    #[tokio::test]
    async fn test_notify_retry_queue_respects_channel_accepts_backoff_and_cap() {
        let td = TestDir::new("notify-retry-queue");
        let state = td.path().join("state");
        let tmp = td.path().join("tmp");
        let d = build_dispatcher(&state, &tmp, false).await;

        // Configure 3 channels:
        // 1: accepts only `sys_alert`
        // 2: accepts all events (no filter)
        // 3: disabled (must never be attempted or enqueued)
        write_json_atomic(
            &state.join("notify.json"),
            &json!({
                "seq": 3,
                "channels": [
                    {"id": 1, "type": "webhook", "name": "SysOnly", "url": "https://hooks.example.com/sys", "enabled": true, "events": ["sys_alert"]},
                    {"id": 2, "type": "webhook", "name": "AllEvents", "url": "https://hooks.example.com/all", "enabled": true},
                    {"id": 3, "type": "webhook", "name": "DisabledCh", "url": "https://hooks.example.com/dis", "enabled": false}
                ],
                "events": {"auto_block": true, "sys_alert": true}
            }),
            0o600,
        )
        .unwrap();

        // 1. Dispatch `auto_block` with failing sender -> ONLY channel 2 (`AllEvents`) is attempted & enqueued!
        let mut attempted: Vec<String> = Vec::new();
        let sent = dispatch_notify_event_core(
            &state,
            &d.notify_retry_queue,
            100,
            "auto_block",
            "AutoBan",
            "1.2.3.4",
            |obj, _ev, _t, _b| {
                let name = obj["name"].as_str().unwrap_or("").to_string();
                attempted.push(name);
                async { false }
            },
        )
        .await;
        assert_eq!(sent, 0);
        assert_eq!(attempted, vec!["AllEvents"]);

        {
            let q = d.notify_retry_queue.lock().unwrap();
            assert_eq!(q.len(), 1);
            assert_eq!(q[0].event, "auto_block");
            assert_eq!(q[0].attempts, 0);
            assert_eq!(q[0].next_retry_mono, 130); // +30s
        }

        // 2. Drain before backoff deadline (t=129) -> nothing attempted.
        assert_eq!(
            drain_notify_retry_queue_core(&tmp, &d.notify_retry_queue, 129, |_, _, _, _| async {
                true
            })
            .await,
            (0, 0)
        );
        assert_eq!(d.notify_retry_queue.lock().unwrap().len(), 1);

        // 3. Retry #1 at t=130 fails -> re-queued with +120s backoff (t=250).
        assert_eq!(
            drain_notify_retry_queue_core(&tmp, &d.notify_retry_queue, 130, |_, _, _, _| async {
                false
            })
            .await,
            (0, 0)
        );
        {
            let q = d.notify_retry_queue.lock().unwrap();
            assert_eq!(q.len(), 1);
            assert_eq!(q[0].attempts, 1);
            assert_eq!(q[0].next_retry_mono, 250); // 130 + 120
        }

        // 4. Retry #2 at t=250 fails -> re-queued with +300s backoff (t=550).
        assert_eq!(
            drain_notify_retry_queue_core(&tmp, &d.notify_retry_queue, 250, |_, _, _, _| async {
                false
            })
            .await,
            (0, 0)
        );
        {
            let q = d.notify_retry_queue.lock().unwrap();
            assert_eq!(q.len(), 1);
            assert_eq!(q[0].attempts, 2);
            assert_eq!(q[0].next_retry_mono, 550); // 250 + 300
        }

        // 5. Retry #3 at t=550 fails -> exhausted (attempts == 3), evicted, and logged to evlog (`notify_drop`).
        assert_eq!(
            drain_notify_retry_queue_core(&tmp, &d.notify_retry_queue, 550, |_, _, _, _| async {
                false
            })
            .await,
            (0, 1)
        );
        assert!(d.notify_retry_queue.lock().unwrap().is_empty());
        let evlog = fs::read_to_string(tmp.join("zora-events.log")).unwrap_or_default();
        assert!(
            evlog.contains("notify_drop") && evlog.contains("auto_block"),
            "exhausted retry must emit notify_drop evlog: {evlog}"
        );

        // 6. Recovery on retry delivers cleanly.
        let _ = dispatch_notify_event_core(
            &state,
            &d.notify_retry_queue,
            1000,
            "sys_alert",
            "Sys",
            "CT high",
            |_, _, _, _| async { false },
        )
        .await;
        assert_eq!(
            d.notify_retry_queue.lock().unwrap().len(),
            2,
            "both SysOnly and AllEvents accept sys_alert"
        );
        assert_eq!(
            drain_notify_retry_queue_core(&tmp, &d.notify_retry_queue, 1030, |_, _, _, _| async {
                true
            })
            .await,
            (2, 0)
        );
        assert!(d.notify_retry_queue.lock().unwrap().is_empty());

        // 7. Queue cap = 64 drops oldest items when exceeded.
        for i in 0..80usize {
            let _ = dispatch_notify_event_core(
                &state,
                &d.notify_retry_queue,
                2000 + i as u64,
                "auto_block",
                &format!("Ban #{i}"),
                "body",
                |_, _, _, _| async { false },
            )
            .await;
        }
        let q = d.notify_retry_queue.lock().unwrap();
        assert_eq!(q.len(), MAX_NOTIFY_RETRY_QUEUE);
        assert_eq!(q.front().unwrap().title, "Ban #16");
        assert_eq!(q.back().unwrap().title, "Ban #79");
    }
}
