//! Milestone 3A write RPC handlers on [`ZoraDispatcher`]:
//! configuration, preferences, features, icons, device naming/trust,
//! event log control, storage cleanup/policy, backup import, wallpaper,
//! hot update apply, and traffic reset (16 write RPCs).

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::Ipv4Addr;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;

use serde_json::{json, Map, Value};

use crate::params::{param_bool, param_str};
use crate::rpc::ZoraDispatcher;
use crate::state::{
    is_private_or_special_ipv4, local_tm, normalize_ip_or_cidr, normalize_mac,
    normalize_timeslice_bucket_sec, now_unix_secs, pid_alive, read_storage_policy_for_mem,
    read_string_bounded, read_trimmed, snapshot_2s_cap, StoragePolicy,
};
use crate::write_util::{
    append_evlog, http_download_to_file, read_json_object_fresh, read_json_value_fresh,
    resolve_safe_existing_child_path, write_bytes_atomic, write_json_atomic, write_text_atomic,
};

const MAX_PREFS_PAYLOAD_BYTES: usize = 32 * 1024;
const MAX_FEATURES_PAYLOAD_BYTES: usize = 2048;
const MAX_POLICY_PAYLOAD_BYTES: usize = 4096;
const MAX_IMPORT_BYTES: usize = 8 * 1024 * 1024;
const MAX_CUSTOM_ICONS: usize = 128;
const MAX_SVG_BODY_BYTES: usize = 4096;
const WALLPAPER_MAX_BYTES: usize = 8 * 1024 * 1024;
const WALLPAPER_MAX_B64: usize = WALLPAPER_MAX_BYTES.div_ceil(3) * 4;
const BING_API_URL: &str =
    "https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=zh-CN";
const BING_TTL_SECS: u64 = 6 * 3600;
const BING_MIN_BYTES: usize = 20_000;
const BING_STATIC_PATH: &str = "/www/luci-static/zora/bing-daily.jpg";
const CUSTOM_WP_STATIC_PATH: &str = "/www/luci-static/zora/custom-wallpaper.jpg";

const FEATURE_KEYS: [&str; 8] = [
    "adblock",
    "feeds",
    "dns_learn",
    "dns_radar",
    "appid",
    "game_qos",
    "presence",
    "wg",
];

const PREF_KEYS: [&str; 20] = [
    "bento",
    "poll_sec",
    "slow_poll_sec",
    "dns_poll_sec",
    "history_poll_sec",
    "site_probe_sec",
    "evlog_poll_sec",
    "sort",
    "trend_mode",
    "theme_mode",
    "surface",
    "lang",
    "byte_unit",
    "wallpaper",
    "wallpaper_url",
    "palette",
    "palette_custom",
    "iface_colors",
    "site_probes",
    "stun_servers",
];

const ALLOWED_SVG_TAGS: [&str; 8] = [
    "path", "circle", "rect", "line", "polyline", "polygon", "ellipse", "g",
];

const FORBIDDEN_SVG_SUBSTRINGS: [&str; 16] = [
    "<script",
    "javascript:",
    "vbscript:",
    "data:",
    "<foreignobject",
    "<iframe",
    "<object",
    "<embed",
    "<image",
    "<use",
    "<animate",
    "<set",
    "href",
    "xlink:",
    "<!",
    "<?",
];

const VALID_DSCP: [&str; 8] = ["cs5", "ef", "cs4", "af41", "cs0", "af11", "cs2", "cs1"];

/// Safe config keys allowed by `importconfig` mapped to `(filename, file_mode)`.
const SAFE_IMPORT_FILES: [(&str, &str, u32); 40] = [
    ("aliases", "aliases.json", 0o644),
    ("known_devices", "known_devices.json", 0o644),
    ("blocked", "blocked.json", 0o644),
    ("blocked_ips", "blocked_ips.json", 0o644),
    ("groups", "groups.json", 0o644),
    ("schedules", "schedule.json", 0o644),
    ("schedule", "schedule.json", 0o644),
    ("curfew_policies", "curfew_policies.json", 0o644),
    ("limits", "limits.json", 0o644),
    ("forgotten", "forgotten.json", 0o644),
    ("proxy_budget", "proxy_budget.json", 0o644),
    ("ports", "ports.json", 0o644),
    ("whitelist", "whitelist.json", 0o644),
    ("trusted_proxies", "trusted_proxies.json", 0o644),
    ("ui_prefs", "ui_prefs.json", 0o644),
    ("features", "features.json", 0o644),
    ("custom_icons", "custom_icons.json", 0o644),
    ("device_icons", "device_icons.json", 0o644),
    ("notify", "notify.json", 0o600),
    ("alert_cfg", "alert_cfg.json", 0o644),
    ("feeds", "feeds.json", 0o644),
    ("qos", "app_qos.json", 0o644),
    ("app_qos", "app_qos.json", 0o644),
    ("app_quotas", "app_quotas.json", 0o644),
    ("gameqos", "gameqos.json", 0o644),
    ("storage_policy", "storage_policy.json", 0o644),
    ("geoip", "geoip.json", 0o644),
    ("names", "names.json", 0o644),
    ("auto", "auto.json", 0o644),
    ("autodirect", "autodirect.json", 0o644),
    ("arp_guard", "arp_guard.json", 0o644),
    ("inbound", "inbound.json", 0o644),
    ("manual_routes", "manual_routes.json", 0o644),
    ("sample", "sample.json", 0o644),
    ("scan", "scan.json", 0o644),
    ("apps", "apps.json", 0o644),
    ("app_ips", "app_ips.json", 0o644),
    ("domains", "domains.json", 0o644),
    ("panic", "panic.json", 0o644),
    ("tick", "tick.json", 0o644),
];

fn err_resp(msg: impl Into<String>) -> Value {
    json!({
        "success": false,
        "running": true,
        "error": msg.into(),
    })
}

fn feature_default_bool(full: bool, key: &str) -> bool {
    if full {
        true
    } else {
        matches!(key, "presence" | "wg")
    }
}

fn compute_features_profile(obj: &Map<String, Value>) -> &'static str {
    let all_full = FEATURE_KEYS
        .iter()
        .all(|k| obj.get(*k).and_then(Value::as_bool) == Some(true));
    if all_full {
        return "full";
    }
    let all_light = FEATURE_KEYS
        .iter()
        .all(|k| obj.get(*k).and_then(Value::as_bool) == Some(feature_default_bool(false, k)));
    if all_light {
        "light"
    } else {
        "custom"
    }
}

fn utf8_trunc(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn parse_finite_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                trimmed.parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        _ => None,
    }
}

fn parse_allowed_u64(v: &Value, allowed: &[u64]) -> Option<u64> {
    parse_finite_f64(v).and_then(|f| {
        if !(0.0..=1_000_000.0).contains(&f) || f.fract() != 0.0 {
            return None;
        }
        let u = f as u64;
        allowed.contains(&u).then_some(u)
    })
}

fn is_hex_rgb(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7 && b[0] == b'#' && b[1..].iter().all(|c| c.is_ascii_hexdigit())
}

fn is_safe_iface_color_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':' | b'@' | b'/')
        })
}

fn validate_site_probes(arr: &[Value]) -> Option<Vec<Value>> {
    if arr.len() > 16 {
        return None;
    }
    let mut seen: HashSet<&str> = HashSet::with_capacity(arr.len());
    let mut out: Vec<Value> = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object()?;
        let id = obj.get("id").and_then(Value::as_str)?.trim();
        if !(1..=32).contains(&id.len())
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return None;
        }
        let name = obj.get("name").and_then(Value::as_str)?.trim();
        let name_chars = name.chars().count();
        if !(1..=32).contains(&name_chars)
            || name.contains(['<', '>', '"', '\'', '\r', '\n'])
        {
            return None;
        }
        let group = obj.get("group").and_then(Value::as_str)?;
        if !matches!(group, "cn" | "intl") {
            return None;
        }
        let url = obj.get("url").and_then(Value::as_str)?.trim();
        let url_chars = url.chars().count();
        if !(10..=256).contains(&url_chars)
            || url.len() > 256
            || !(url.starts_with("http://") || url.starts_with("https://"))
            || url.chars().any(|c| {
                c.is_whitespace()
                    || c.is_control()
                    || matches!(c, '<' | '>' | '"' | '\'' | '\\')
            })
        {
            return None;
        }
        let enabled = match obj.get("enabled") {
            None => true,
            Some(Value::Bool(b)) => *b,
            _ => return None,
        };
        if !seen.insert(id) {
            continue;
        }
        out.push(json!({
            "id": id,
            "name": name,
            "group": group,
            "url": url,
            "enabled": enabled,
        }));
    }
    Some(out)
}

pub(crate) fn is_valid_stun_host(host: &str) -> bool {
    if !((1..=128).contains(&host.len())
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        && host.bytes().any(|b| b.is_ascii_alphanumeric())
        && !host.starts_with('.')
        && !host.ends_with('.')
        && !host.starts_with('-')
        && !host.ends_with('-')
        && !host.contains(".."))
    {
        return false;
    }

    let lower = host.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".lan")
        || lower.ends_with(".internal")
        || lower.ends_with(".home.arpa")
    {
        return false;
    }

    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return !is_private_or_special_ipv4(&v4);
    }

    // Reject numeric-only / octal / hex / shorthand IPv4 SSRF bypass tricks
    // (e.g. "0x7f000001", "2130706433", "0177.0.0.1", "127.1").
    let all_labels_start_with_digit = host
        .split('.')
        .all(|label| label.as_bytes().first().is_some_and(u8::is_ascii_digit));
    !all_labels_start_with_digit
}

pub(crate) fn parse_stun_port(v: Option<&Value>) -> Option<u16> {
    match v {
        None => Some(3478),
        Some(Value::Number(n)) => n
            .as_u64()
            .filter(|&p| (1..=65535).contains(&p))
            .map(|p| p as u16),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            trimmed.parse::<u16>().ok().filter(|&p| p >= 1)
        }
        _ => None,
    }
}

pub(crate) fn normalize_stun_region(v: Option<&Value>) -> Option<&'static str> {
    let s = v.and_then(Value::as_str)?.trim();
    if s.eq_ignore_ascii_case("CN") {
        Some("CN")
    } else if s.eq_ignore_ascii_case("INTL") {
        Some("INTL")
    } else {
        None
    }
}

fn validate_stun_servers(arr: &[Value]) -> Result<Vec<Value>, String> {
    if arr.len() > 12 {
        return Err("too many stun_servers (max 12)".to_string());
    }
    let mut seen: HashSet<(String, u16)> = HashSet::with_capacity(arr.len());
    let mut out: Vec<Value> = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(obj) = item.as_object() else {
            return Err("invalid stun_servers".to_string());
        };
        let Some(host) = obj
            .get("host")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|h| is_valid_stun_host(h))
        else {
            return Err("invalid stun_servers".to_string());
        };
        let Some(port) = parse_stun_port(obj.get("port")) else {
            return Err("invalid stun_servers".to_string());
        };
        let Some(region) = normalize_stun_region(obj.get("region")) else {
            return Err("invalid stun_servers".to_string());
        };
        let enabled = match obj.get("enabled") {
            None => true,
            Some(Value::Bool(b)) => *b,
            _ => return Err("invalid stun_servers".to_string()),
        };
        if !seen.insert((host.to_ascii_lowercase(), port)) {
            continue;
        }
        out.push(json!({
            "host": host,
            "port": port,
            "region": region,
            "enabled": enabled,
        }));
    }
    Ok(out)
}

fn parse_payload_object(
    params: &Value,
    key: &str,
    max_bytes: usize,
) -> Result<Map<String, Value>, String> {
    match params.get(key) {
        Some(Value::String(s)) => {
            if s.is_empty() || s.len() > max_bytes {
                return Err("invalid payload".to_string());
            }
            match serde_json::from_str::<Value>(s) {
                Ok(Value::Object(m)) => Ok(m),
                _ => Err("invalid json payload".to_string()),
            }
        }
        Some(Value::Object(m)) => {
            let est = serde_json::to_string(m).map(|s| s.len()).unwrap_or(usize::MAX);
            if est > max_bytes {
                return Err("invalid payload".to_string());
            }
            Ok(m.clone())
        }
        _ => Err("invalid payload".to_string()),
    }
}

fn is_valid_custom_icon_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 32
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn is_valid_device_icon_id(icon: &str) -> bool {
    if icon.is_empty() || icon.len() > 64 {
        return false;
    }
    let bytes = icon.as_bytes();
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn is_valid_hex_color(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_viewbox(s: &str) -> bool {
    let parts: Vec<&str> = s.split(' ').collect();
    parts.len() == 4
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

fn has_attr_assignment(lower: &str, prefix: &str) -> bool {
    let bytes = lower.as_bytes();
    let pbytes = prefix.as_bytes();
    if bytes.len() < pbytes.len() + 1 {
        return false;
    }
    for i in 0..=bytes.len() - pbytes.len() {
        if &bytes[i..i + pbytes.len()] == pbytes {
            // Ensure attribute name boundary before prefix
            if i > 0 {
                let prev = bytes[i - 1];
                if prev.is_ascii_alphanumeric() || prev == b'-' || prev == b'_' {
                    continue;
                }
            }
            let mut j = i + pbytes.len();
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'=' {
                return true;
            }
        }
    }
    false
}

fn has_event_handler_attr(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    if bytes.len() < 4 {
        return false;
    }
    for i in 0..bytes.len().saturating_sub(2) {
        if bytes[i] == b'o' && bytes[i + 1] == b'n' {
            if i > 0 {
                let prev = bytes[i - 1];
                if prev.is_ascii_alphanumeric() || prev == b'-' || prev == b'_' {
                    continue;
                }
            }
            let mut j = i + 2;
            let start_word = j;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j == start_word {
                continue;
            }
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'=' {
                return true;
            }
        }
    }
    false
}

/// Strict SVG body validator matching v3 `IDX.valid_svg_body` plus hardened XSS guards.
fn is_valid_svg_body(body: &str) -> bool {
    if body.is_empty() || body.len() > MAX_SVG_BODY_BYTES {
        return false;
    }
    if body.bytes().any(|b| b == 0) {
        return false;
    }
    let lower = body.to_ascii_lowercase();
    for pat in FORBIDDEN_SVG_SUBSTRINGS {
        if lower.contains(pat) {
            return false;
        }
    }
    if has_attr_assignment(&lower, "style") || has_event_handler_attr(&lower) {
        return false;
    }

    let bytes = body.as_bytes();
    let mut i = 0usize;
    let mut open_tags = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            i += 1;
            let is_close = if i < bytes.len() && bytes[i] == b'/' {
                i += 1;
                true
            } else {
                false
            };
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let tag_start = i;
            if i >= bytes.len() || !bytes[i].is_ascii_alphabetic() {
                return false;
            }
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric()
                    || bytes[i] == b'_'
                    || bytes[i] == b'-'
                    || bytes[i] == b':')
            {
                i += 1;
            }
            let tag = body[tag_start..i].to_ascii_lowercase();
            if !ALLOWED_SVG_TAGS.contains(&tag.as_str()) {
                return false;
            }
            if !is_close {
                open_tags += 1;
            }
        } else {
            i += 1;
        }
    }
    open_tags > 0
}

fn normalize_import_ip_or_cidr(raw: &str) -> Option<String> {
    let norm = normalize_ip_or_cidr(raw)?;
    let addr_part = norm.split('/').next().unwrap_or(&norm);
    if addr_part == "0.0.0.0" || addr_part == "::" || norm.ends_with("/0") {
        return None;
    }
    if let Some(stripped) = norm.strip_suffix("/32") {
        if !stripped.contains(':') {
            return Some(stripped.to_string());
        }
    } else if let Some(stripped) = norm.strip_suffix("/128") {
        if stripped.contains(':') {
            return Some(stripped.to_string());
        }
    }
    Some(norm)
}

fn is_valid_domain_token(raw: &str) -> bool {
    let s = raw.trim().trim_end_matches('.');
    if s.is_empty() || s.len() > 253 || !s.contains('.') {
        return false;
    }
    for label in s.split('.') {
        if label.is_empty() || label.len() > 63 {
            return false;
        }
        let bytes = label.as_bytes();
        if bytes[0] == b'-' || bytes[bytes.len() - 1] == b'-' {
            return false;
        }
        if !bytes
            .iter()
            .all(|&b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return false;
        }
    }
    true
}

fn is_valid_semver_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 32 {
        return None;
    }
    let body = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let parts: Vec<&str> = body.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    for p in &parts {
        if p.is_empty() || p.len() > 8 || !p.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    Some(body.to_string())
}

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Strict pure-Rust RFC 4648 base64 decoder (zero external crate dependencies).
fn b64_decode(input: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .collect();
    let (chunks, rem) = clean.as_chunks::<4>();
    if chunks.is_empty() || !rem.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(chunks.len() * 3);
    let total_chunks = chunks.len();
    for (idx, chunk) in chunks.iter().enumerate() {
        let is_last = idx + 1 == total_chunks;
        let v1 = b64_val(chunk[0])?;
        let v2 = b64_val(chunk[1])?;
        let c3 = chunk[2];
        let c4 = chunk[3];
        if !is_last && (c3 == b'=' || c4 == b'=') {
            return None;
        }
        if c3 == b'=' && c4 != b'=' {
            return None;
        }
        let v3 = if c3 == b'=' { 0 } else { b64_val(c3)? };
        let v4 = if c4 == b'=' { 0 } else { b64_val(c4)? };
        let trip =
            ((v1 as u32) << 18) | ((v2 as u32) << 12) | ((v3 as u32) << 6) | (v4 as u32);
        out.push(((trip >> 16) & 0xFF) as u8);
        if c3 != b'=' {
            out.push(((trip >> 8) & 0xFF) as u8);
        }
        if c4 != b'=' {
            out.push((trip & 0xFF) as u8);
        }
    }
    Some(out)
}

fn valid_image_magic(raw: &[u8]) -> bool {
    if raw.len() < 16 {
        return false;
    }
    raw.starts_with(&[0xFF, 0xD8])
        || raw.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
        || (&raw[0..4] == b"RIFF" && &raw[8..12] == b"WEBP")
}

fn stat_file_bytes(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .unwrap_or(0)
}

fn trim_lines_to_limits(lines: &[String], max_lines: usize, max_bytes: usize) -> Vec<String> {
    if lines.is_empty() {
        return Vec::new();
    }
    let n = lines.len();
    let start_i = if max_lines > 0 && n > max_lines {
        n - max_lines
    } else {
        0
    };
    let mut bytes = 0usize;
    let mut first_kept = n - 1;
    for i in (start_i..n).rev() {
        let add = lines[i].len() + 1;
        if max_bytes > 0 && bytes > 0 && bytes + add > max_bytes {
            break;
        }
        bytes += add;
        first_kept = i;
    }
    lines[first_kept..n].to_vec()
}

fn trim_text_log_cap(path: &Path, max_lines: usize, max_bytes: usize) -> bool {
    if stat_file_bytes(path) <= max_bytes as u64 {
        return true;
    }
    let Some(raw) = read_string_bounded(path, 8 * 1024 * 1024) else {
        return true;
    };
    let lines: Vec<String> = raw
        .lines()
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    if lines.len() <= max_lines && raw.len() <= max_bytes {
        return true;
    }
    let kept = trim_lines_to_limits(&lines, max_lines, max_bytes);
    let mut content = kept.join("\n");
    if !content.is_empty() {
        content.push('\n');
    }
    write_text_atomic(path, &content, 0o600).is_ok()
}

fn validate_import_data(data: &mut Map<String, Value>) -> Result<(), String> {
    // Validate blocked (MAC -> object)
    if let Some(val) = data.get("blocked").cloned() {
        let Some(map) = val.as_object() else {
            return Err("invalid blocked table".to_string());
        };
        let mut clean = Map::new();
        for (k, meta) in map {
            let Some(nk) = normalize_mac(k) else {
                return Err("invalid entry in blocked".to_string());
            };
            if !meta.is_object() {
                return Err("invalid entry in blocked".to_string());
            }
            clean.insert(nk, meta.clone());
        }
        data.insert("blocked".to_string(), Value::Object(clean));
    }

    // Validate blocked_ips (IP/CIDR -> object)
    if let Some(val) = data.get("blocked_ips").cloned() {
        let Some(map) = val.as_object() else {
            return Err("invalid blocked_ips table".to_string());
        };
        let mut clean = Map::new();
        for (k, meta) in map {
            let Some(nk) = normalize_import_ip_or_cidr(k) else {
                return Err("invalid entry in blocked_ips".to_string());
            };
            if !meta.is_object() {
                return Err("invalid entry in blocked_ips".to_string());
            }
            clean.insert(nk, meta.clone());
        }
        data.insert("blocked_ips".to_string(), Value::Object(clean));
    }

    // Validate ports
    if let Some(val) = data.get_mut("ports") {
        let Some(map) = val.as_object_mut() else {
            return Err("invalid ports table".to_string());
        };
        if let Some(rules_val) = map.get_mut("rules") {
            let Some(rules) = rules_val.as_array_mut() else {
                return Err("invalid ports rules".to_string());
            };
            for r in rules.iter_mut() {
                let Some(robj) = r.as_object_mut() else {
                    return Err("invalid port rule".to_string());
                };
                let mac_s = robj.get("mac").and_then(Value::as_str).unwrap_or("");
                let Some(nm) = normalize_mac(mac_s) else {
                    return Err("invalid MAC in ports".to_string());
                };
                robj.insert("mac".to_string(), Value::String(nm));
                let proto = robj.get("proto").and_then(Value::as_str).unwrap_or("");
                if proto != "tcp" && proto != "udp" {
                    return Err("invalid proto in ports".to_string());
                }
                let pn = robj.get("port").and_then(parse_finite_f64);
                let Some(p) = pn.filter(|f| *f == f.floor() && (1.0..=65535.0).contains(f)) else {
                    return Err("invalid port number in ports".to_string());
                };
                robj.insert("port".to_string(), json!(p as u16));
            }
        }
    }

    // Validate qos / app_qos
    for qos_key in ["app_qos", "qos"] {
        if let Some(val) = data.get_mut(qos_key) {
            let Some(map) = val.as_object_mut() else {
                return Err(format!("invalid {qos_key} table"));
            };
            if let Some(rules_val) = map.get_mut("rules") {
                let Some(rules) = rules_val.as_array_mut() else {
                    return Err(format!("invalid {qos_key} rules"));
                };
                for r in rules.iter_mut() {
                    let Some(robj) = r.as_object_mut() else {
                        return Err(format!("invalid {qos_key} rule"));
                    };
                    if let Some(ip_v) = robj.get("ip").and_then(Value::as_str) {
                        if !ip_v.is_empty() {
                            let Some(ni) = normalize_import_ip_or_cidr(ip_v) else {
                                return Err(format!("invalid IP in {qos_key}"));
                            };
                            robj.insert("ip".to_string(), Value::String(ni));
                        }
                    }
                    if let Some(app_v) = robj.get("app") {
                        if !app_v.is_null() {
                            let Some(app_s) = app_v.as_str() else {
                                return Err(format!("invalid app name in {qos_key}"));
                            };
                            if app_s.len() > 64
                                || app_s.bytes().any(|b| {
                                    b < 0x20
                                        || b == 0x7f
                                        || matches!(b, b'\\' | b'"' | b';' | b'{' | b'}')
                                })
                            {
                                return Err(format!("invalid app name in {qos_key}"));
                            }
                        }
                    }
                    let action = robj.get("action").and_then(Value::as_str).unwrap_or("");
                    if action != "block"
                        && robj
                            .get("dscp")
                            .and_then(Value::as_str)
                            .is_some_and(|d| !d.is_empty() && !VALID_DSCP.contains(&d))
                    {
                        return Err(format!("invalid dscp in {qos_key}"));
                    }
                }
            }
        }
    }

    // Validate domains
    if let Some(val) = data.get_mut("domains") {
        let Some(map) = val.as_object_mut() else {
            return Err("invalid domains table".to_string());
        };
        if let Some(names_val) = map.get("names").cloned() {
            let Some(names_map) = names_val.as_object() else {
                return Err("invalid domains names".to_string());
            };
            let mut clean = Map::new();
            for (dom, meta) in names_map {
                if !meta.is_object() && !meta.is_string() {
                    return Err("invalid entry in domains".to_string());
                }
                let dl = dom.to_ascii_lowercase();
                if !is_valid_domain_token(&dl) {
                    return Err("invalid domain token in domains".to_string());
                }
                clean.insert(dl, meta.clone());
            }
            map.insert("names".to_string(), Value::Object(clean));
        }
    }

    // Validate custom_icons against SVG XSS
    if let Some(val) = data.get("custom_icons") {
        let Some(map) = val.as_object() else {
            return Err("invalid custom_icons table".to_string());
        };
        if map.len() > MAX_CUSTOM_ICONS {
            return Err("custom icon limit reached".to_string());
        }
        for (k, entry) in map {
            if !is_valid_custom_icon_key(k) {
                return Err("invalid custom icon key".to_string());
            }
            let Some(eobj) = entry.as_object() else {
                return Err("invalid custom icon entry".to_string());
            };
            let body = eobj.get("body").and_then(Value::as_str).unwrap_or("");
            if !is_valid_svg_body(body) {
                return Err("invalid svg body in custom_icons".to_string());
            }
        }
    }

    Ok(())
}

impl ZoraDispatcher {
    // =========================================================================
    // 1. prefsset
    // =========================================================================
    pub(crate) fn rpc_prefsset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("prefsset") {
            return json!({"success": false, "error": e});
        }
        let incoming = match parse_payload_object(params, "payload", MAX_PREFS_PAYLOAD_BYTES) {
            Ok(m) => m,
            Err(e) => return err_resp(e),
        };

        let mut clean = Map::new();
        let mut remove_keys: Vec<String> = Vec::new();
        let mut stun_servers_updated = false;
        for (k, v) in incoming {
            if !PREF_KEYS.contains(&k.as_str()) {
                continue;
            }
            match k.as_str() {
                "poll_sec" => {
                    let Some(n) = parse_finite_f64(&v).filter(|n| (1.0..=30.0).contains(n)) else {
                        return err_resp("invalid poll_sec");
                    };
                    clean.insert(k, json!(n.floor() as u64));
                }
                "slow_poll_sec" => {
                    let Some(n) = parse_allowed_u64(&v, &[5, 15, 30]) else {
                        return err_resp("invalid slow_poll_sec");
                    };
                    clean.insert(k, json!(n));
                }
                "dns_poll_sec" => {
                    let Some(n) = parse_allowed_u64(&v, &[0, 1, 3, 10]) else {
                        return err_resp("invalid dns_poll_sec");
                    };
                    clean.insert(k, json!(n));
                }
                "history_poll_sec" => {
                    let Some(n) = parse_allowed_u64(&v, &[5, 15, 30]) else {
                        return err_resp("invalid history_poll_sec");
                    };
                    clean.insert(k, json!(n));
                }
                "site_probe_sec" => {
                    let Some(n) = parse_allowed_u64(&v, &[0, 15, 30, 60]) else {
                        return err_resp("invalid site_probe_sec");
                    };
                    clean.insert(k, json!(n));
                }
                "evlog_poll_sec" => {
                    let Some(n) = parse_allowed_u64(&v, &[1, 3, 10]) else {
                        return err_resp("invalid evlog_poll_sec");
                    };
                    clean.insert(k, json!(n));
                }
                "bento" => {
                    let valid = match &v {
                        Value::Array(a) => a.len() <= 32,
                        Value::Object(o) => o.len() <= 32,
                        _ => false,
                    };
                    if !valid {
                        return err_resp("invalid bento");
                    }
                    clean.insert(k, v);
                }
                "palette" => {
                    let Some(s) = v.as_str() else {
                        return err_resp("invalid palette");
                    };
                    if !matches!(s, "default" | "contrast" | "colorblind" | "soft" | "custom") {
                        return err_resp("invalid palette");
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
                "palette_custom" => {
                    if v.is_null() {
                        clean.insert(k, Value::Null);
                    } else {
                        let Some(obj) = v.as_object() else {
                            return err_resp("invalid palette_custom");
                        };
                        const KEYS: [&str; 4] = [
                            "direct_down",
                            "proxy_down",
                            "direct_up",
                            "proxy_up",
                        ];
                        if obj.len() != KEYS.len()
                            || !KEYS.iter().all(|key| {
                                obj.get(*key)
                                    .and_then(Value::as_str)
                                    .is_some_and(is_hex_rgb)
                            })
                        {
                            return err_resp("invalid palette_custom");
                        }
                        clean.insert(k, Value::Object(obj.clone()));
                    }
                }
                "iface_colors" => {
                    let Some(obj) = v.as_object() else {
                        return err_resp("invalid iface_colors");
                    };
                    if obj.len() > 32
                        || !obj.iter().all(|(name, color)| {
                            is_safe_iface_color_key(name)
                                && color.as_str().is_some_and(is_hex_rgb)
                        })
                    {
                        return err_resp("invalid iface_colors");
                    }
                    clean.insert(k, Value::Object(obj.clone()));
                }
                "site_probes" => match &v {
                    Value::Null => {
                        remove_keys.push(k);
                    }
                    Value::Array(arr) => {
                        let Some(normalized) = validate_site_probes(arr) else {
                            return err_resp("invalid site_probes");
                        };
                        clean.insert(k, Value::Array(normalized));
                    }
                    _ => return err_resp("invalid site_probes"),
                },
                "stun_servers" => match &v {
                    Value::Null => {
                        remove_keys.push(k);
                        stun_servers_updated = true;
                    }
                    Value::Array(arr) => match validate_stun_servers(arr) {
                        Ok(normalized) => {
                            clean.insert(k, Value::Array(normalized));
                            stun_servers_updated = true;
                        }
                        Err(e) => return err_resp(e),
                    },
                    _ => return err_resp("invalid stun_servers"),
                },
                "surface" => {
                    let Some(s) = v.as_str() else {
                        return err_resp("invalid surface");
                    };
                    if !matches!(s, "flat" | "liquid") {
                        return err_resp("invalid surface");
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
                "lang" => {
                    let Some(s) = v.as_str() else {
                        return err_resp("invalid lang");
                    };
                    if !matches!(s, "auto" | "zh" | "en") {
                        return err_resp("invalid lang");
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
                "byte_unit" => {
                    let Some(s) = v.as_str() else {
                        return err_resp("invalid byte_unit");
                    };
                    if !matches!(s, "si" | "iec") {
                        return err_resp("invalid byte_unit");
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
                "wallpaper" => {
                    let Some(s) = v.as_str() else {
                        return err_resp("invalid wallpaper");
                    };
                    if !matches!(s, "bing" | "solid" | "custom") {
                        return err_resp("invalid wallpaper");
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
                "wallpaper_url" => {
                    let Some(s) = v.as_str() else {
                        return err_resp("invalid wallpaper_url");
                    };
                    if s.len() > 512 {
                        return err_resp("invalid wallpaper_url");
                    }
                    if !s.is_empty() {
                        let scheme_ok = s.starts_with("http://")
                            || s.starts_with("https://")
                            || s.starts_with("/luci-static/");
                        let has_bad = s.bytes().any(|b| {
                            b <= 0x20
                                || b == 0x7f
                                || matches!(b, b'"' | b'\'' | b'(' | b')' | b'\\' | b'<' | b'>')
                        });
                        if !scheme_ok || has_bad {
                            return err_resp("invalid wallpaper_url");
                        }
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
                _ => {
                    let Some(s) = v.as_str() else {
                        return err_resp(format!("invalid {k}"));
                    };
                    if s.len() > 32 {
                        return err_resp(format!("invalid {k}"));
                    }
                    clean.insert(k, Value::String(s.to_string()));
                }
            }
        }

        let path = self.state_path("ui_prefs.json");
        let mut prefs = read_json_object_fresh(&path);
        for (k, v) in clean {
            prefs.insert(k, v);
        }
        for k in remove_keys {
            prefs.remove(&k);
        }
        prefs.insert("updated_at".to_string(), json!(now_unix_secs()));

        let doc = Value::Object(prefs);
        if let Err(e) = write_json_atomic(&path, &doc, 0o644) {
            return err_resp(format!("cannot save prefs: {e}"));
        }
        self.invalidate_path(&path);
        if stun_servers_updated {
            if let Ok(mut g) = self.stun_cache.lock() {
                *g = None;
            }
        }
        append_evlog(&self.cfg.tmp_dir, "info", "action", "prefsset: updated ui_prefs");

        json!({
            "success": true,
            "running": true,
            "prefs": doc,
        })
    }

    // =========================================================================
    // 2. featuresset
    // =========================================================================
    pub(crate) async fn rpc_featuresset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("featuresset") {
            return json!({"success": false, "error": e});
        }

        let incoming_map: Map<String, Value> = match params.get("payload") {
            Some(Value::String(s)) => {
                let trimmed = s.trim();
                if trimmed == "light" || trimmed == "full" {
                    let mut m = Map::new();
                    m.insert("profile".to_string(), Value::String(trimmed.to_string()));
                    m
                } else {
                    match parse_payload_object(params, "payload", MAX_FEATURES_PAYLOAD_BYTES) {
                        Ok(m) => m,
                        Err(e) => return err_resp(e),
                    }
                }
            }
            Some(Value::Object(_)) => {
                match parse_payload_object(params, "payload", MAX_FEATURES_PAYLOAD_BYTES) {
                    Ok(m) => m,
                    Err(e) => return err_resp(e),
                }
            }
            _ => return err_resp("invalid features payload"),
        };

        let path = self.state_path("features.json");
        let existing_markers = [
            "domains.json",
            "apps.json",
            "feeds.json",
            "gameqos.json",
            "domainblock.json",
        ];
        let is_existing = existing_markers.iter().any(|m| self.state_path(m).exists());
        let cur = read_json_object_fresh(&path);
        let old_bool = |k: &str| {
            cur.get(k)
                .and_then(Value::as_bool)
                .unwrap_or_else(|| feature_default_bool(is_existing, k))
        };
        let old_adblock = old_bool("adblock");
        let old_appid = old_bool("appid");
        let old_game_qos = old_bool("game_qos");

        let profile_override = incoming_map
            .get("profile")
            .and_then(Value::as_str)
            .filter(|p| matches!(*p, "light" | "full"));

        let mut out = Map::new();
        for key in FEATURE_KEYS {
            let val = if let Some(b) = incoming_map.get(key).and_then(Value::as_bool) {
                b
            } else if let Some(prof) = profile_override {
                feature_default_bool(prof == "full", key)
            } else {
                cur.get(key)
                    .and_then(Value::as_bool)
                    .unwrap_or_else(|| feature_default_bool(is_existing, key))
            };
            out.insert(key.to_string(), Value::Bool(val));
        }

        let new_adblock = out
            .get("adblock")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let new_appid = out.get("appid").and_then(Value::as_bool).unwrap_or(false);
        let new_game_qos = out
            .get("game_qos")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let profile = compute_features_profile(&out).to_string();
        out.insert("profile".to_string(), Value::String(profile.clone()));
        out.insert("updated_at".to_string(), json!(now_unix_secs()));

        let doc = Value::Object(out);
        if let Err(e) = write_json_atomic(&path, &doc, 0o644) {
            return err_resp(format!("save failed: {e}"));
        }
        self.invalidate_path(&path);
        if new_adblock != old_adblock {
            let _ = self.reconcile_dnsmasq_domains().await;
        }
        if new_appid != old_appid || new_game_qos != old_game_qos {
            let _ = self.reconcile_zora_tag().await;
        }
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("featuresset: profile={profile}"),
        );

        json!({
            "success": true,
            "running": true,
            "ok": true,
            "features": doc,
            "profile": profile,
        })
    }

    // =========================================================================
    // 3. customiconset
    // =========================================================================
    pub(crate) fn rpc_customiconset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("customiconset") {
            return json!({"success": false, "error": e});
        }
        let key = param_str(params, "key", "");
        if !is_valid_custom_icon_key(&key) {
            return err_resp("invalid key");
        }

        let body = match params.get("body") {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            _ => return err_resp("invalid svg body"),
        };

        let path = self.state_path("custom_icons.json");
        if body.is_empty() {
            let mut icons = read_json_object_fresh(&path);
            icons.remove(&key);
            if let Err(e) = write_json_atomic(&path, &Value::Object(icons), 0o644) {
                return err_resp(format!("cannot write custom icons: {e}"));
            }
            self.invalidate_path(&path);
            append_evlog(
                &self.cfg.tmp_dir,
                "info",
                "action",
                &format!("customiconset: deleted {key}"),
            );
            return json!({
                "success": true,
                "running": true,
                "key": key,
                "deleted": true,
            });
        }

        let bg = param_str(params, "bg", "#2C2C2E");
        if !is_valid_hex_color(&bg) {
            return err_resp("invalid bg");
        }
        let vb = param_str(params, "vb", "0 0 24 24");
        if !is_valid_viewbox(&vb) {
            return err_resp("invalid viewBox");
        }
        if !is_valid_svg_body(&body) {
            return err_resp("invalid svg body");
        }

        let label_raw = param_str(params, "label", "");
        let label = utf8_trunc(label_raw.trim(), 40).to_string();
        let is_stroke = param_bool(params, "stroke", false);

        let mut icons = read_json_object_fresh(&path);
        if !icons.contains_key(&key) && icons.len() >= MAX_CUSTOM_ICONS {
            return err_resp("custom icon limit reached");
        }

        let entry = json!({
            "label": label,
            "bg": bg,
            "stroke": is_stroke,
            "body": body,
            "vb": vb,
        });
        icons.insert(key.clone(), entry.clone());
        if let Err(e) = write_json_atomic(&path, &Value::Object(icons), 0o644) {
            return err_resp(format!("cannot write custom icons: {e}"));
        }
        self.invalidate_path(&path);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("customiconset: saved {key}"),
        );

        json!({
            "success": true,
            "running": true,
            "key": key,
            "icon": entry,
        })
    }

    // =========================================================================
    // 4. deviceiconset
    // =========================================================================
    pub(crate) fn rpc_deviceiconset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("deviceiconset") {
            return json!({"success": false, "error": e});
        }
        let Some(mac) = normalize_mac(&param_str(params, "mac", "")) else {
            return err_resp("invalid mac");
        };
        let icon = match params.get("icon") {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            _ => return err_resp("invalid icon"),
        };
        if !icon.is_empty() && !is_valid_device_icon_id(&icon) {
            return err_resp("invalid icon");
        }

        let path = self.state_path("device_icons.json");
        let mut icons = read_json_object_fresh(&path);
        if icon.is_empty() {
            icons.remove(&mac);
        } else {
            icons.insert(mac.clone(), Value::String(icon.clone()));
        }
        if let Err(e) = write_json_atomic(&path, &Value::Object(icons), 0o644) {
            return err_resp(format!("cannot write device icons: {e}"));
        }
        self.invalidate_path(&path);
        let devmeta = self.tmp_path("zora-devmeta.json");
        let _ = fs::remove_file(&devmeta);
        self.invalidate_path(&devmeta);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("deviceiconset: {mac} -> {icon}"),
        );

        json!({
            "success": true,
            "running": true,
            "mac": mac,
            "icon": icon,
        })
    }

    // =========================================================================
    // 5. rename
    // =========================================================================
    pub(crate) fn rpc_rename(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("rename") {
            return json!({"success": false, "error": e});
        }
        let Some(mac) = normalize_mac(&param_str(params, "mac", "")) else {
            return err_resp("invalid MAC");
        };
        let raw_name = param_str(params, "name", "");
        let name: String = raw_name
            .trim()
            .chars()
            .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
            .collect();

        // Update blocked.json host field if this MAC is currently blocked
        let blocked_path = self.state_path("blocked.json");
        let mut blocked = read_json_object_fresh(&blocked_path);
        if let Some(Value::Object(prev)) = blocked.get_mut(&mac) {
            if name.is_empty() {
                prev.remove("host");
            } else {
                prev.insert("host".to_string(), Value::String(name.clone()));
            }
            if let Err(e) = write_json_atomic(&blocked_path, &Value::Object(blocked), 0o644) {
                return err_resp(format!("cannot write state: {e}"));
            }
            self.invalidate_path(&blocked_path);
        }

        // Persist device alias in names.json
        let names_path = self.state_path("names.json");
        let mut names = read_json_object_fresh(&names_path);
        if name.is_empty() {
            names.remove(&mac);
        } else {
            names.insert(mac.clone(), Value::String(name.clone()));
        }
        if let Err(e) = write_json_atomic(&names_path, &Value::Object(names), 0o644) {
            return err_resp(format!("cannot write names: {e}"));
        }
        self.invalidate_path(&names_path);

        // Clear cached devmeta
        let devmeta = self.tmp_path("zora-devmeta.json");
        let _ = fs::remove_file(&devmeta);
        self.invalidate_path(&devmeta);

        // Best-effort update presence name in tmpfs (and legacy flash backup when not SQLite-only).
        let sqlite_only = self.sqlite_only_history();
        let mut presence_paths = vec![self.tmp_path("zora-presence.json")];
        if !sqlite_only {
            presence_paths.push(self.state_path("presence.json"));
        }
        for p_path in presence_paths {
            if let Some(Value::Object(mut doc)) = read_json_value_fresh(&p_path) {
                let mut changed = false;
                if let Some(Value::Object(devs)) = doc.get_mut("devs") {
                    for (k, v) in devs.iter_mut() {
                        if normalize_mac(k).as_deref() == Some(mac.as_str()) {
                            if let Some(dobj) = v.as_object_mut() {
                                dobj.insert("name".to_string(), Value::String(name.clone()));
                                changed = true;
                            }
                        }
                    }
                }
                if changed && write_json_atomic(&p_path, &Value::Object(doc), 0o644).is_ok() {
                    self.invalidate_path(&p_path);
                }
            }
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("rename: {mac} -> {name}"),
        );
        json!({
            "success": true,
            "running": true,
            "mac": mac,
            "name": name,
        })
    }

    // =========================================================================
    // 6. knownadd
    // =========================================================================
    pub(crate) fn rpc_knownadd(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("knownadd") {
            return json!({"success": false, "error": e});
        }
        let Some(mac) = normalize_mac(&param_str(params, "mac", "")) else {
            return err_resp("invalid MAC");
        };

        let known_path = self.state_path("known_devices.json");
        let pending_path = self.state_path("pending.json");
        let mut known = read_json_object_fresh(&known_path);
        let mut pending = read_json_object_fresh(&pending_path);

        let prev_first = known
            .get(&mac)
            .and_then(|v| v.get("first"))
            .and_then(Value::as_u64);
        let pend_first = pending
            .get(&mac)
            .and_then(|v| v.get("first"))
            .and_then(Value::as_u64);
        let first = prev_first.or(pend_first).unwrap_or_else(now_unix_secs);
        let assumed = known
            .get(&mac)
            .and_then(|v| v.get("assumed"))
            .and_then(Value::as_bool)
            .unwrap_or(false);

        known.insert(
            mac.clone(),
            json!({
                "first": first,
                "assumed": assumed,
            }),
        );
        if let Err(e) = write_json_atomic(&known_path, &Value::Object(known), 0o644) {
            return err_resp(format!("cannot save known_devices: {e}"));
        }
        self.invalidate_path(&known_path);

        pending.remove(&mac);
        if let Err(e) = write_json_atomic(&pending_path, &Value::Object(pending), 0o644) {
            return err_resp(format!("cannot save pending: {e}"));
        }
        self.invalidate_path(&pending_path);

        // Clear any pending device block for the trusted MAC
        let blocked_path = self.state_path("blocked.json");
        let mut blocked = read_json_object_fresh(&blocked_path);
        if blocked.remove(&mac).is_some()
            && write_json_atomic(&blocked_path, &Value::Object(blocked), 0o644).is_ok()
        {
            self.invalidate_path(&blocked_path);
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("knownadd: trusted {mac}"),
        );
        json!({
            "success": true,
            "running": true,
            "mac": mac,
        })
    }

    // =========================================================================
    // 7. evlogclear
    // =========================================================================
    pub(crate) fn rpc_evlogclear(&self) -> Value {
        if let Err(e) = self.ensure_writable("evlogclear") {
            return json!({"success": false, "error": e});
        }
        let path = self.tmp_path("zora-events.log");
        if let Err(e) = write_text_atomic(&path, "", 0o600) {
            return err_resp(format!("cannot clear event log: {e}"));
        }
        self.invalidate_path(&path);
        append_evlog(&self.cfg.tmp_dir, "info", "action", "event log cleared");
        json!({
            "success": true,
            "running": true,
            "ok": true,
        })
    }

    // =========================================================================
    // 8. evlogdebug
    // =========================================================================
    pub(crate) fn rpc_evlogdebug(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("evlogdebug") {
            return json!({"success": false, "error": e});
        }
        let enabled = param_bool(params, "enabled", false);
        let flag_path = self.tmp_path("zora-debug.flag");
        if enabled {
            if let Err(e) = write_text_atomic(&flag_path, "1\n", 0o644) {
                return err_resp(format!("cannot enable debug flag: {e}"));
            }
        } else {
            let _ = fs::remove_file(&flag_path);
        }
        self.invalidate_path(&flag_path);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            if enabled {
                "debug logging enabled"
            } else {
                "debug logging disabled"
            },
        );
        json!({
            "success": true,
            "running": true,
            "ok": true,
            "debug": enabled,
        })
    }

    // =========================================================================
    // 9. storageclean
    // =========================================================================
    pub(crate) async fn rpc_storageclean(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("storageclean") {
            return json!({"success": false, "error": e});
        }
        if !param_bool(params, "confirm", false) {
            return err_resp("confirmation required: confirm=yes");
        }
        let target = param_str(params, "target", "").trim().to_ascii_lowercase();
        let db_path = self.active_history_db_path();
        let db_before = crate::history_db::db_total_bytes(&db_path);
        let mut freed = match self.clean_storage_target(&target).await {
            Ok(bytes) => bytes,
            Err(e) => return err_resp(e),
        };
        match target.as_str() {
            "history" | "history_db" | "historydb" | "history-db" | "sqlite" => {
                let _ = self.clear_history_db_target_async(&target).await;
                self.reset_appstats_memory(true);
                let _ = self.reset_traffic_files_inner(false);
                let _ = fs::remove_file(self.tmp_path("zora-presence.json"));
                self.invalidate_path(&self.tmp_path("zora-presence.json"));
            }
            "all" => {
                let _ = self.clear_history_db_target_async("history").await;
                freed = freed.saturating_add(self.logs_bridge.clear_target_async("all").await);
                self.reset_appstats_memory(true);
                let _ = self.reset_traffic_files_inner(false);
            }
            "logs_db" | "logs-db" | "logsdb" | "dns_log" | "dnslog" | "dns-log" | "flow_log"
            | "flowlog" | "flow-log" | "evlog" | "events" => {
                freed = freed.saturating_add(self.logs_bridge.clear_target_async(&target).await);
            }
            "appstats" | "devapps" => {
                let _ = self.clear_history_db_target_async(&target).await;
            }
            "traffic" | "presence" | "proxyledger" => {
                let _ = self.clear_history_db_target_async(&target).await;
                if target == "proxyledger" {
                    // memory already cleared by mutate_app_ledger; keep DB synced via that path.
                }
            }
            _ => {}
        }
        let db_after = crate::history_db::db_total_bytes(&db_path);
        freed = freed.saturating_add(db_before.saturating_sub(db_after));
        self.cache.clear();
        self.summaries.clear();
        self.snapshots.clear();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("storageclean: target={target} freed_bytes={freed}"),
        );
        json!({
            "success": true,
            "running": true,
            "ok": true,
            "target": target,
            "cleaned": true,
            "freed_bytes": freed,
        })
    }

    fn remove_paths_counting(&self, paths: &[PathBuf]) -> u64 {
        let mut freed = 0u64;
        for p in paths {
            let sz = stat_file_bytes(p);
            if sz > 0 || p.exists() {
                let _ = fs::remove_file(p);
                self.invalidate_path(p);
                freed = freed.saturating_add(sz);
            }
        }
        freed
    }

    fn truncate_paths_counting(&self, paths: &[PathBuf]) -> u64 {
        let mut freed = 0u64;
        for p in paths {
            let sz = stat_file_bytes(p);
            if (sz > 0 || p.exists()) && write_text_atomic(p, "", 0o600).is_ok() {
                self.invalidate_path(p);
                freed = freed.saturating_add(sz);
            }
        }
        freed
    }

    async fn clean_storage_target(&self, target: &str) -> Result<u64, String> {
        let sd = &self.cfg.state_dir;
        let td = &self.cfg.tmp_dir;
        let wd = &self.cfg.wal_dir;

        match target {
            "traffic" => {
                let paths = self.traffic_storage_paths();
                let before: u64 = paths.iter().map(|p| stat_file_bytes(p)).sum();
                self.reset_traffic_files_inner(true)?;
                let after: u64 = paths.iter().map(|p| stat_file_bytes(p)).sum();
                Ok(before.saturating_sub(after))
            }
            "presence" => Ok(self.remove_paths_counting(&[
                td.join("zora-presence.json"),
                sd.join("presence.json"),
            ])),
            "devapps" => {
                let appstat = sd.join("appstats.json");
                let appstat_tmp = td.join("zora-appstats.json");
                let dev_tmp = td.join("zora-devapps.json");
                let dev_ckpt = sd.join("devapps.json");
                let dest_tmp = td.join("zora-app-dests.json");
                let before = stat_file_bytes(&appstat)
                    .saturating_add(stat_file_bytes(&appstat_tmp))
                    .saturating_add(stat_file_bytes(&dev_tmp))
                    .saturating_add(stat_file_bytes(&dev_ckpt))
                    .saturating_add(stat_file_bytes(&dest_tmp));
                let had_ledger = appstat.exists()
                    || appstat_tmp.exists()
                    || dev_tmp.exists()
                    || dev_ckpt.exists();
                let today = crate::state::format_local_day(now_unix_secs() as i64);
                let _ = self
                    .mutate_app_ledger(&today, |ledger| {
                        let ch = ledger.clear_app_data();
                        Ok((ch, ch || had_ledger))
                    })
                    .await;
                let _ = fs::remove_file(&dest_tmp);
                self.invalidate_path(&dest_tmp);
                let after = stat_file_bytes(&appstat).saturating_add(stat_file_bytes(&appstat_tmp));
                Ok(before.saturating_sub(after))
            }
            "loginlog" => Ok(self.truncate_paths_counting(&[
                sd.join("login.log"),
                sd.join("block-audit.log"),
            ])),
            "logs" => Ok(self.truncate_paths_counting(&[
                sd.join("login.log"),
                sd.join("block-audit.log"),
                sd.join("autodirect.log"),
                td.join("zora-events.log"),
                td.join("zora-update.log"),
            ])),
            "evlog" | "events" => {
                let p = td.join("zora-events.log");
                let before = stat_file_bytes(&p);
                write_text_atomic(&p, "", 0o600)
                    .map_err(|e| format!("cannot clear event log: {e}"))?;
                self.invalidate_path(&p);
                Ok(before)
            }
            "dnshits" => Ok(self.remove_paths_counting(&[
                sd.join("dnshits.json"),
                td.join("zora-dnshits-cursor.json"),
                td.join("zora-dnshits-cache.json"),
            ])),
            "dns_log" | "dnslog" | "dns-log" => {
                let paths = [
                    td.join("zora-dns-log.jsonl"),
                    sd.join("dns-log.jsonl"),
                    sd.join("dns-log.jsonl.gz"),
                ];
                let before: u64 = paths.iter().map(|p| stat_file_bytes(p)).sum();
                if let Ok(mut g) = self.dns_log.lock() {
                    g.clear(false);
                }
                for p in &paths {
                    if p.exists() {
                        let _ = fs::remove_file(p);
                    }
                    self.invalidate_path(p);
                }
                let after: u64 = paths.iter().map(|p| stat_file_bytes(p)).sum();
                Ok(before.saturating_sub(after))
            }
            "flow_log" | "flowlog" | "flow-log" => {
                let paths = [
                    td.join("zora-flow-log.jsonl"),
                    sd.join("flow-log.jsonl"),
                    sd.join("flow-log.jsonl.gz"),
                ];
                let before: u64 = paths.iter().map(|p| stat_file_bytes(p)).sum();
                if let Ok(mut g) = self.flow_log.lock() {
                    g.clear(false);
                }
                for p in &paths {
                    if p.exists() {
                        let _ = fs::remove_file(p);
                    }
                    self.invalidate_path(p);
                }
                let after: u64 = paths.iter().map(|p| stat_file_bytes(p)).sum();
                Ok(before.saturating_sub(after))
            }
            "wan_pulse" => Ok(self.remove_paths_counting(&[
                td.join("zora-wan-pulse.json"),
                td.join("zora-wan-pulse-mins.json"),
                td.join("zora-wan-pulse-mincur.json"),
                sd.join("wan_pulse.json"),
                sd.join("wan_pulse_mins.json"),
            ])),
            "legacy" => {
                let mut paths = vec![
                    sd.join("fakeip.json"),
                    sd.join("ct_seen.json"),
                    sd.join("honk_pending.json"),
                    sd.join("honk_seen.json"),
                ];
                if self.sqlite_only_history() {
                    paths.extend([
                        sd.join("traffic_history.json"),
                        sd.join("traffic_mins.json"),
                        sd.join("appstats.json"),
                        sd.join("presence.json"),
                    ]);
                }
                Ok(self.remove_paths_counting(&paths))
            }
            "proxyledger" => {
                let appstat = sd.join("appstats.json");
                let appstat_tmp = td.join("zora-appstats.json");
                let before = stat_file_bytes(&appstat).saturating_add(stat_file_bytes(&appstat_tmp));
                let today = crate::state::format_local_day(now_unix_secs() as i64);
                self.mutate_app_ledger(&today, |ledger| {
                    let ch = !ledger.proxy.is_empty()
                        || !ledger.node.is_empty()
                        || !ledger.ph.is_empty()
                        || !ledger.pdays.is_empty();
                    ledger.proxy.clear();
                    ledger.node.clear();
                    ledger.ph.clear();
                    ledger.pdays.clear();
                    Ok((ch, ch))
                })
                .await?;
                let after = stat_file_bytes(&appstat).saturating_add(stat_file_bytes(&appstat_tmp));
                Ok(before.saturating_sub(after))
            }
            "appstats" => {
                let appstat = sd.join("appstats.json");
                let appstat_tmp = td.join("zora-appstats.json");
                let appips = sd.join("app_ips.json");
                let dev_tmp = td.join("zora-devapps.json");
                let dev_ckpt = sd.join("devapps.json");
                let dest_tmp = td.join("zora-app-dests.json");
                let before = stat_file_bytes(&appstat)
                    .saturating_add(stat_file_bytes(&appstat_tmp))
                    .saturating_add(stat_file_bytes(&appips))
                    .saturating_add(stat_file_bytes(&dev_tmp))
                    .saturating_add(stat_file_bytes(&dev_ckpt))
                    .saturating_add(stat_file_bytes(&dest_tmp));
                let had_ledger = appstat.exists()
                    || appstat_tmp.exists()
                    || dev_tmp.exists()
                    || dev_ckpt.exists();
                let today = crate::state::format_local_day(now_unix_secs() as i64);
                self.mutate_app_ledger(&today, |ledger| {
                    // Preserve proxy ledger fields (proxy, node, ph, pdays) only.
                    let ch = ledger.clear_app_data();
                    Ok((ch, ch || had_ledger))
                })
                .await?;
                let _ = fs::remove_file(&dest_tmp);
                self.invalidate_path(&dest_tmp);
                if self.sqlite_only_history() {
                    let _ = fs::remove_file(&appstat);
                    let _ = fs::remove_file(&appstat_tmp);
                    let _ = fs::remove_file(&dev_tmp);
                    let _ = fs::remove_file(&dev_ckpt);
                    self.invalidate_path(&appstat);
                    self.invalidate_path(&appstat_tmp);
                    self.invalidate_path(&dev_tmp);
                    self.invalidate_path(&dev_ckpt);
                }
                write_json_atomic(&appips, &json!({}), 0o644)
                    .map_err(|e| format!("cannot save app_ips: {e}"))?;
                self.invalidate_path(&appips);
                let after = stat_file_bytes(&appstat)
                    .saturating_add(stat_file_bytes(&appstat_tmp))
                    .saturating_add(stat_file_bytes(&appips))
                    .saturating_add(stat_file_bytes(&dev_tmp))
                    .saturating_add(stat_file_bytes(&dev_ckpt))
                    .saturating_add(stat_file_bytes(&dest_tmp));
                Ok(before.saturating_sub(after))
            }
            "timeslice_archive" | "timeslice-archive" => {
                let archive_dir = crate::timeslice::archive_dir_for(sd);
                Ok(crate::timeslice::clear_archive_dir(&archive_dir))
            }
            "wal" => Ok(self.remove_paths_counting(&[
                wd.join("snapshot.bin"),
                wd.join("snapshot.bin.tmp"),
                wd.join("delta.wal"),
                wd.join("delta.wal.tmp"),
            ])),
            "history" | "history_db" | "historydb" | "history-db" | "sqlite" => {
                Ok(self.remove_paths_counting(&[
                    sd.join("appstats.json"),
                    sd.join("devapps.json"),
                    sd.join("traffic_history.json"),
                    sd.join("traffic_mins.json"),
                    sd.join("presence.json"),
                    td.join("zora-appstats.json"),
                    td.join("zora-devapps.json"),
                    td.join("zora-traffic-hist.json"),
                    td.join("zora-traffic-mins.json"),
                    td.join("zora-traffic-mincur.json"),
                    td.join("zora-presence.json"),
                    td.join("zora-app-dests.json"),
                ]))
            }
            "logs_db" | "logs-db" | "logsdb" => Ok(0),
            "all" => {
                let mut total = 0u64;
                for sub in [
                    "traffic",
                    "presence",
                    "devapps",
                    "logs",
                    "dnshits",
                    "dns_log",
                    "flow_log",
                    "wan_pulse",
                    "timeslice_archive",
                    "legacy",
                    "proxyledger",
                    "appstats",
                    "wal",
                ] {
                    total = total
                        .saturating_add(Box::pin(self.clean_storage_target(sub)).await?);
                }
                Ok(total)
            }
            _ => Err(format!("invalid target: {target}")),
        }
    }

    // =========================================================================
    // 10. storagepolicyset
    // =========================================================================
    pub(crate) async fn rpc_storagepolicyset(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("storagepolicyset") {
            return json!({"success": false, "error": e});
        }
        let raw = match parse_payload_object(params, "payload", MAX_POLICY_PAYLOAD_BYTES) {
            Ok(m) => m,
            Err(e) => return err_resp(e),
        };

        let mut pol: StoragePolicy = read_storage_policy_for_mem(
            &self.cfg.state_dir,
            self.mem_total_mb.load(Ordering::Acquire),
        );
        let old_pol = pol.clone();
        for (k, v) in raw {
            if k == "history_db_path" {
                let Some(raw_path) = v.as_str() else {
                    return err_resp("invalid history_db_path: must be a string");
                };
                match crate::state::validate_history_db_path(raw_path, &self.cfg.state_dir) {
                    Ok(p) => {
                        pol.history_db_path = if raw_path.trim().is_empty() {
                            String::new()
                        } else {
                            p.to_string_lossy().into_owned()
                        };
                    }
                    Err(e) => return err_resp(format!("invalid history_db_path: {e}")),
                }
                continue;
            }
            let Some(f) = parse_finite_f64(&v) else {
                return err_resp(format!("invalid value for {k}"));
            };
            let n = if f <= 0.0 {
                0u64
            } else {
                (f + 0.5).floor() as u64
            };
            match k.as_str() {
                "traffic_1m_days" => pol.traffic_1m_days = n.clamp(1, 90),
                "traffic_1h_days" => pol.traffic_1h_days = n.clamp(7, 365),
                "traffic_1d_days" => pol.traffic_1d_days = n.clamp(30, 730),
                "ledger_days" => pol.ledger_days = n.clamp(7, 365),
                "app_days" => pol.app_days = n.clamp(3, 365),
                "presence_days" => pol.presence_days = n.clamp(1, 365),
                "dnshits_days" => pol.dnshits_days = n.clamp(1, 365),
                "wan_pulse_days" => pol.wan_pulse_days = n.clamp(1, 90),
                "log_max_kb" => pol.log_max_kb = n.clamp(64, 16384),
                "evlog_max_lines" => pol.evlog_max_lines = n.clamp(200, 20000),
                "dns_log_max_rows" => pol.dns_log_max_rows = n.clamp(500, 20000),
                "flow_log_max_rows" => pol.flow_log_max_rows = n.clamp(500, 20000),
                "timeslice_1m_hours" => pol.timeslice_1m_hours = n.clamp(0, 48),
                "timeslice_1m_max_flows" => pol.timeslice_1m_max_flows = n.clamp(10, 500),
                "timeslice_archive_days" => pol.timeslice_archive_days = n.clamp(0, 365),
                "timeslice_archive_max_mb" => pol.timeslice_archive_max_mb = n.clamp(16, 2048),
                "timeslice_2s_minutes" => pol.timeslice_2s_minutes = n.clamp(5, 60) as u32,
                "timeslice_bucket_sec" => {
                    pol.timeslice_bucket_sec =
                        normalize_timeslice_bucket_sec(n.min(u32::MAX as u64) as u32)
                }
                _ => return err_resp(format!("unknown policy field: {k}")),
            }
        }

        let path = self.state_path("storage_policy.json");
        let pol_val = match serde_json::to_value(&pol) {
            Ok(v) => v,
            Err(e) => return err_resp(format!("serialize policy failed: {e}")),
        };
        let old_path = self.active_history_db_path();
        let new_path = crate::state::resolve_history_db_path(&self.cfg.state_dir, &pol);
        let path_changed = new_path != old_path;
        if path_changed {
            // Flush all pending RAM/hot telemetry into the current DB before snapshotting it.
            let flush_now = now_unix_secs();
            let mono_now = self.mono_secs();
            self.flush_history_db_async(flush_now, mono_now, true).await;
            let old_val = serde_json::to_value(&old_pol).unwrap_or(Value::Null);
            if let Err(e) = self
                .migrate_history_db_async(&new_path, &path, &pol_val, &old_val)
                .await
            {
                self.invalidate_path(&path);
                return err_resp(format!("history.db migration failed: {e}"));
            }
            self.invalidate_path(&path);
        } else {
            if let Err(e) = write_json_atomic(&path, &pol_val, 0o644) {
                return err_resp(format!("save failed: {e}"));
            }
            self.invalidate_path(&path);
        }
        self.refresh_storage_tier_cache(true, Some(&new_path));

        // Apply immediate retention pruning where applicable
        let mut warnings: Vec<&'static str> = Vec::new();
        let today = crate::state::format_local_day(now_unix_secs() as i64);
        if self
            .mutate_app_ledger(&today, |ledger| {
                let retention = ledger.apply_retention(
                    &today,
                    pol.app_days as usize,
                    pol.ledger_days as usize,
                    self.app_hourly_keep_days(pol.app_days),
                    2000,
                    1500,
                    400,
                    300,
                );
                Ok((retention, retention))
            })
            .await
            .is_err()
        {
            warnings.push("appstat");
        }

        let cap_bytes = (pol.log_max_kb as usize).saturating_mul(1024);
        let login_log = self.state_path("login.log");
        if !trim_text_log_cap(&login_log, 5000, cap_bytes) {
            warnings.push("login_log");
        } else {
            self.invalidate_path(&login_log);
        }
        let audit_log = self.state_path("block-audit.log");
        if !trim_text_log_cap(&audit_log, 1000, cap_bytes) {
            warnings.push("audit_log");
        } else {
            self.invalidate_path(&audit_log);
        }
        let evlog = self.tmp_path("zora-events.log");
        if !trim_text_log_cap(&evlog, pol.evlog_max_lines as usize, cap_bytes) {
            warnings.push("evlog");
        } else {
            self.invalidate_path(&evlog);
        }

        let now = now_unix_secs();
        self.apply_storage_policy_in_ram(&pol);
        if pol.timeslice_archive_days > 0 {
            let archive_dir = crate::timeslice::archive_dir_for(&self.cfg.state_dir);
            let max_bytes = pol.timeslice_archive_max_mb.saturating_mul(1024 * 1024);
            crate::timeslice::prune_archive_dir_with_budget(
                &archive_dir,
                pol.timeslice_archive_days,
                max_bytes,
                now,
            );
        }

        self.apply_history_db_retention_async(now_unix_secs(), pol).await;
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            "storagepolicyset: updated storage policy",
        );

        let mut resp = Map::new();
        resp.insert("success".to_string(), Value::Bool(true));
        resp.insert("running".to_string(), Value::Bool(true));
        resp.insert("ok".to_string(), Value::Bool(true));
        resp.insert("policy".to_string(), pol_val);
        resp.insert("storage".to_string(), self.rpc_storagestatus());
        if !warnings.is_empty() {
            resp.insert("warnings".to_string(), json!(warnings));
        }
        Value::Object(resp)
    }

    /// Apply a [`StoragePolicy`] to all in-RAM ring buffers, caps, and storage-tier cache
    /// (shared by `rpc_storagepolicyset` and `reconcile_after_restore`).
    pub(crate) fn apply_storage_policy_in_ram(&self, pol: &StoragePolicy) {
        if self.cfg.read_only {
            return;
        }
        let hist_path = crate::state::resolve_history_db_path(&self.cfg.state_dir, pol);
        self.refresh_storage_tier_cache(true, Some(&hist_path));

        let mono_now = self.mono_secs();
        if let Ok(mut g) = self.dns_log.lock() {
            g.resize(pol.dns_log_max_rows as usize);
            g.flush_tmp_if_due(mono_now, 0, true, false);
        }
        self.invalidate_path(&self.tmp_path("zora-dns-log.jsonl"));
        if let Ok(mut g) = self.flow_log.lock() {
            g.resize(pol.flow_log_max_rows as usize);
            g.flush_tmp_if_due(mono_now, 0, true, false);
        }
        self.invalidate_path(&self.tmp_path("zora-flow-log.jsonl"));

        let new_2s_cap = snapshot_2s_cap(pol.timeslice_2s_minutes);
        self.snapshot_2s_cap.store(new_2s_cap, Ordering::Relaxed);
        if let Ok(mut g) = self.snapshot_ring.lock() {
            let (max_frames, retain_secs) = self.snapshot_ring_limits(new_2s_cap);
            crate::timeslice::resize_snapshot_ring_with_window(&mut g, max_frames, retain_secs);
        }

        let eff_frames = crate::timeslice::effective_minute_ring_cap_for_bucket(
            pol.timeslice_1m_hours as u32,
            pol.timeslice_archive_days as u32,
            pol.timeslice_bucket_sec,
        );
        if let Ok(mut g) = self.minute_slice_ring.lock() {
            g.set_config(
                eff_frames,
                pol.timeslice_1m_max_flows as usize,
                pol.timeslice_bucket_sec,
            );
            g.save_tmpfs(&self.tmp_path("zora-timeslice-1m.json"));
        }
        self.invalidate_path(&self.tmp_path("zora-timeslice-1m.json"));
    }

    // =========================================================================
    // 11. importconfig
    // =========================================================================
    pub(crate) async fn rpc_importconfig(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("importconfig") {
            return json!({"success": false, "error": e});
        }
        let parsed: Value = match params.get("payload") {
            Some(Value::String(s)) => {
                if s.is_empty() || s.len() > MAX_IMPORT_BYTES {
                    return err_resp("invalid JSON");
                }
                match serde_json::from_str::<Value>(s) {
                    Ok(v) => v,
                    Err(_) => return err_resp("invalid JSON"),
                }
            }
            Some(v @ Value::Object(_)) => {
                let est = serde_json::to_string(v)
                    .map(|s| s.len())
                    .unwrap_or(usize::MAX);
                if est > MAX_IMPORT_BYTES {
                    return err_resp("payload exceeds maximum import size");
                }
                v.clone()
            }
            _ => return err_resp("invalid JSON"),
        };
        let force_overwrite_tp = param_bool(params, "force_overwrite_trusted_proxies", false);
        let mut res = self.importconfig_value(parsed, force_overwrite_tp);
        if res.get("success").and_then(Value::as_bool) == Some(true) {
            let reconciled = self.reconcile_after_restore().await;
            if let Some(obj) = res.as_object_mut() {
                obj.insert("reconciled".to_string(), reconciled);
            }
        }
        res
    }

    fn importconfig_value(&self, parsed: Value, force_overwrite_trusted_proxies: bool) -> Value {
        let Some(root_obj) = parsed.as_object() else {
            return err_resp("invalid JSON");
        };

        // Validate `version` field when present: must be integer 1.
        if let Some(ver) = root_obj.get("version") {
            if ver.as_u64() != Some(1) {
                return err_resp(format!(
                    "unsupported backup version {ver}: expected integer 1"
                ));
            }
        }

        // Support both v3 wrapped `{ "version": 1, "data": { ... } }` and direct safe-key objects
        let mut data: Map<String, Value> = if let Some(d_val) = root_obj.get("data") {
            let Some(d_map) = d_val.as_object() else {
                return err_resp("missing data");
            };
            d_map.clone()
        } else {
            let has_known = SAFE_IMPORT_FILES
                .iter()
                .any(|(k, _, _)| root_obj.contains_key(*k));
            if !has_known {
                return err_resp("missing data");
            }
            root_obj.clone()
        };

        if let Err(e) = validate_import_data(&mut data) {
            return err_resp(e);
        }

        // Trusted-Proxy Lockout Guard:
        // 1. If live trusted_proxies.json has active entries and imported trusted_proxies has zero,
        //    preserve live trusted_proxies.json unless force_overwrite_trusted_proxies == true.
        // 2. Reject import if restored blocked_ips overlaps any effective trusted proxy CIDR.
        let live_proxies =
            crate::write_util::load_trusted_proxy_cidrs(&self.state_path("trusted_proxies.json"));
        let mut preserved_trusted_proxies = false;
        if let Some(tp_val) = data.get("trusted_proxies") {
            let imported_proxies = crate::write_util::parse_trusted_proxy_cidrs_from_value(tp_val);
            if !live_proxies.is_empty()
                && imported_proxies.is_empty()
                && !force_overwrite_trusted_proxies
            {
                data.remove("trusted_proxies");
                preserved_trusted_proxies = true;
            }
        }
        let effective_proxies = if let Some(tp_val) = data.get("trusted_proxies") {
            crate::write_util::parse_trusted_proxy_cidrs_from_value(tp_val)
        } else {
            live_proxies
        };
        if !effective_proxies.is_empty() {
            if let Some(Value::Object(bmap)) = data.get("blocked_ips") {
                for ip_str in bmap.keys() {
                    if crate::write_util::is_trusted_proxy_target(ip_str, &effective_proxies) {
                        return err_resp(format!(
                            "import rejected: blocked_ips contains trusted proxy '{ip_str}'"
                        ));
                    }
                }
            }
        }

        // Preserve live unmasked notify secrets when backup contains masked "***"
        if let Some(Value::Object(notify_obj)) = data.get_mut("notify") {
            if let Some(Value::Array(channels)) = notify_obj.get_mut("channels") {
                let live_notify = read_json_object_fresh(&self.state_path("notify.json"));
                let mut live_by_id: Map<String, Value> = Map::new();
                if let Some(Value::Array(live_chs)) = live_notify.get("channels") {
                    for ch in live_chs {
                        if let Some(id_v) = ch.get("id") {
                            let id_s = match id_v {
                                Value::String(s) => s.clone(),
                                Value::Number(n) => n.to_string(),
                                _ => continue,
                            };
                            live_by_id.insert(id_s, ch.clone());
                        }
                    }
                }
                for ch in channels.iter_mut() {
                    let Some(cobj) = ch.as_object_mut() else {
                        continue;
                    };
                    let id_s = match cobj.get("id") {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Number(n)) => n.to_string(),
                        _ => String::new(),
                    };
                    let live = live_by_id.get(&id_s);
                    if cobj.get("token").and_then(Value::as_str) == Some("***") {
                        if let Some(tok) = live.and_then(|l| l.get("token")).cloned() {
                            cobj.insert("token".to_string(), tok);
                        } else {
                            cobj.remove("token");
                        }
                    }
                    if let Some(u) = cobj.get("url").and_then(Value::as_str) {
                        if u.contains("***") {
                            if let Some(orig) = live.and_then(|l| l.get("url")).cloned() {
                                cobj.insert("url".to_string(), orig);
                            } else {
                                cobj.remove("url");
                            }
                        }
                    }
                }
            }
        }

        // Pre-restore rollback snapshot of every unique target file before mutating live state.
        enum ConfigRollback {
            Existing {
                path: PathBuf,
                bytes: Vec<u8>,
                mode: u32,
            },
            Absent {
                path: PathBuf,
            },
        }

        let mut planned: Vec<(&'static str, PathBuf, &Value, u32)> = Vec::new();
        let mut seen_dests: HashSet<PathBuf> = HashSet::new();
        let mut rollbacks: Vec<ConfigRollback> = Vec::new();

        for &(key, filename, mode) in &SAFE_IMPORT_FILES {
            let Some(val) = data.get(key) else {
                continue;
            };
            if !val.is_object() && !val.is_array() {
                continue;
            }
            let dest = self.state_path(filename);
            if seen_dests.insert(dest.clone()) {
                if dest.is_file() {
                    let bytes = match fs::read(&dest) {
                        Ok(b) => b,
                        Err(e) => {
                            return err_resp(format!(
                                "failed to snapshot existing {filename} before import: {e}"
                            ));
                        }
                    };
                    let orig_mode = {
                        #[cfg(unix)]
                        {
                            fs::metadata(&dest)
                                .map(|m| m.permissions().mode() & 0o777)
                                .unwrap_or(mode)
                        }
                        #[cfg(not(unix))]
                        {
                            mode
                        }
                    };
                    rollbacks.push(ConfigRollback::Existing {
                        path: dest.clone(),
                        bytes,
                        mode: orig_mode,
                    });
                } else {
                    rollbacks.push(ConfigRollback::Absent { path: dest.clone() });
                }
            }
            planned.push((key, dest, val, mode));
        }

        let mut imported = 0usize;
        let mut imported_keys: Vec<String> = Vec::new();
        for (key, dest, val, mode) in planned {
            if let Err(e) = write_json_atomic(&dest, val, mode) {
                // Roll back all previously modified/created files in reverse order.
                for rb in rollbacks.iter().rev() {
                    match rb {
                        ConfigRollback::Existing { path, bytes, mode } => {
                            let _ = write_bytes_atomic(path, bytes, *mode);
                            self.invalidate_path(path);
                        }
                        ConfigRollback::Absent { path } => {
                            let _ = fs::remove_file(path);
                            self.invalidate_path(path);
                        }
                    }
                }
                return err_resp(format!("failed to restore {key} (rolled back): {e}"));
            }
            self.invalidate_path(&dest);
            imported += 1;
            imported_keys.push(key.to_string());
        }

        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("importconfig: restored {imported} config file(s)"),
        );
        let mut resp = Map::new();
        resp.insert("success".to_string(), Value::Bool(true));
        resp.insert("running".to_string(), Value::Bool(true));
        resp.insert("imported".to_string(), json!(imported));
        resp.insert("keys".to_string(), json!(imported_keys));
        if preserved_trusted_proxies {
            resp.insert("preserved_trusted_proxies".to_string(), Value::Bool(true));
        }
        Value::Object(resp)
    }

    // =========================================================================
    // 12. importfile
    // =========================================================================
    pub(crate) async fn rpc_importfile(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("importfile") {
            return json!({"success": false, "error": e});
        }
        let raw_name = param_str(params, "name", "zora-backup.json");
        let name = raw_name.trim();
        if !name.ends_with(".json")
            || name.contains("..")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return err_resp("bad file name");
        }
        let uploads_dir = self.state_path("uploads");
        let path = match resolve_safe_existing_child_path(&uploads_dir, name) {
            Ok(p) => p,
            Err(e) if e.contains("symlink") || e.contains("escapes") => {
                return err_resp("bad file name");
            }
            Err(_) => return err_resp("upload not found"),
        };
        let Some(raw) = read_string_bounded(&path, MAX_IMPORT_BYTES) else {
            return err_resp("upload not found");
        };
        if raw.trim().is_empty() {
            let _ = fs::remove_file(&path);
            return err_resp("upload not found");
        }
        let parsed: Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(_) => {
                let _ = fs::remove_file(&path);
                return err_resp("invalid JSON");
            }
        };
        let force_overwrite_tp = param_bool(params, "force_overwrite_trusted_proxies", false);
        let mut res = self.importconfig_value(parsed, force_overwrite_tp);
        let _ = fs::remove_file(&path);
        self.invalidate_path(&path);
        if res.get("success").and_then(Value::as_bool) == Some(true) {
            let reconciled = self.reconcile_after_restore().await;
            if let Some(obj) = res.as_object_mut() {
                obj.insert("reconciled".to_string(), reconciled);
            }
        }
        res
    }

    // =========================================================================
    // 13. wallpaperrefresh
    // =========================================================================
    pub(crate) async fn rpc_wallpaperrefresh(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wallpaperrefresh") {
            return json!({"success": false, "error": e});
        }
        let force = param_bool(params, "force", false);
        let bing_img = if self.cfg.state_dir == Path::new("/etc/zora") {
            PathBuf::from(BING_STATIC_PATH)
        } else {
            self.state_path("bing-daily.jpg")
        };
        self.wallpaperrefresh_with_paths(force, &bing_img, BING_API_URL)
            .await
    }

    pub(crate) async fn wallpaperrefresh_with_paths(
        &self,
        force: bool,
        bing_img: &Path,
        api_url: &str,
    ) -> Value {
        let meta_path = self.state_path("bing.json");
        let cache_path = self.tmp_path("zora-bing.json");
        let now = now_unix_secs();
        let (y, m, d, _, _) = local_tm(now as i64);
        let today = format!("{y:04}{m:02}{d:02}");

        if !force && stat_file_bytes(bing_img) > 0 {
            if let Some(Value::Object(meta)) = read_json_value_fresh(&meta_path)
                .or_else(|| read_json_value_fresh(&cache_path))
            {
                let ts = meta.get("ts").and_then(Value::as_u64).unwrap_or(0);
                let sd = meta
                    .get("startdate")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if now.saturating_sub(ts) < BING_TTL_SECS && sd == today {
                    let title = meta.get("title").and_then(Value::as_str).unwrap_or("");
                    let copyright = meta.get("copyright").and_then(Value::as_str).unwrap_or("");
                    return json!({
                        "success": true,
                        "running": true,
                        "ready": true,
                        "cached": true,
                        "url": format!("/luci-static/zora/bing-daily.jpg?d={today}"),
                        "title": title,
                        "copyright": copyright,
                        "startdate": today,
                        "ts": ts,
                    });
                }
            }
        }

        let pid = std::process::id();
        let api_tmp = self.tmp_path(&format!("zora-bing-api.{pid}.json"));
        let _ = fs::remove_file(&api_tmp);
        if let Err(e) = http_download_to_file(api_url, &api_tmp, 256 * 1024, 12).await {
            let _ = fs::remove_file(&api_tmp);
            return err_resp(format!("bing api fetch failed: {e}"));
        }
        let api_doc = read_json_value_fresh(&api_tmp);
        let _ = fs::remove_file(&api_tmp);

        let Some(img) = api_doc
            .as_ref()
            .and_then(|d| d.get("images"))
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(Value::as_object)
        else {
            return err_resp("invalid bing metadata");
        };

        let raw_url = img
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if raw_url.is_empty() {
            return err_resp("invalid bing metadata");
        }
        let img_url = if raw_url.starts_with("http://") || raw_url.starts_with("https://") {
            raw_url.to_string()
        } else if raw_url.starts_with('/') {
            format!("https://www.bing.com{raw_url}")
        } else {
            format!("https://www.bing.com/{raw_url}")
        };
        if img_url.bytes().any(|b| b <= 0x20 || b == 0x7f) {
            return err_resp("invalid bing image url");
        }

        let title = img
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let copyright = img
            .get("copyright")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let startdate = img
            .get("startdate")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            .map(str::to_string)
            .unwrap_or(today);

        let img_tmp = self.tmp_path(&format!("zora-bing-img.{pid}.tmp"));
        let _ = fs::remove_file(&img_tmp);
        if let Err(e) =
            http_download_to_file(&img_url, &img_tmp, WALLPAPER_MAX_BYTES as u64, 25).await
        {
            let _ = fs::remove_file(&img_tmp);
            return err_resp(format!("bing image download failed: {e}"));
        }
        let raw_bytes = match fs::read(&img_tmp) {
            Ok(b) => b,
            Err(_) => {
                let _ = fs::remove_file(&img_tmp);
                return err_resp("bing image download failed");
            }
        };
        let _ = fs::remove_file(&img_tmp);
        if raw_bytes.len() <= BING_MIN_BYTES || !raw_bytes.starts_with(&[0xFF, 0xD8]) {
            return err_resp("invalid bing image");
        }

        if let Err(e) = write_bytes_atomic(bing_img, &raw_bytes, 0o644) {
            return err_resp(format!("cannot install bing image: {e}"));
        }
        self.invalidate_path(bing_img);

        let url = format!("/luci-static/zora/bing-daily.jpg?d={startdate}");
        let meta = json!({
            "startdate": startdate,
            "title": title,
            "copyright": copyright,
            "url": url,
            "ts": now,
        });
        let _ = write_json_atomic(&meta_path, &meta, 0o644);
        let _ = write_json_atomic(&cache_path, &meta, 0o644);
        self.invalidate_path(&meta_path);
        self.invalidate_path(&cache_path);
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            &format!("wallpaperrefresh: updated bing daily ({startdate})"),
        );

        json!({
            "success": true,
            "running": true,
            "ready": true,
            "cached": false,
            "url": url,
            "title": title,
            "copyright": copyright,
            "startdate": startdate,
            "ts": now,
        })
    }

    // =========================================================================
    // 14. wallpaperupload
    // =========================================================================
    pub(crate) fn rpc_wallpaperupload(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("wallpaperupload") {
            return json!({"success": false, "error": e});
        }
        let action = param_str(params, "action", "").trim().to_ascii_lowercase();
        let staging = self.tmp_path("zora-custom-wp.b64");
        let wp_path = self.state_path("wallpaper.jpg");
        let mirror_static = self.cfg.state_dir == Path::new("/etc/zora");

        match action.as_str() {
            "clear" => {
                let _ = fs::remove_file(&staging);
                let _ = fs::remove_file(&wp_path);
                self.invalidate_path(&staging);
                self.invalidate_path(&wp_path);
                if mirror_static {
                    let static_p = Path::new(CUSTOM_WP_STATIC_PATH);
                    let _ = fs::remove_file(static_p);
                    self.invalidate_path(static_p);
                }
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "action",
                    "wallpaperupload: cleared custom wallpaper",
                );
                json!({
                    "success": true,
                    "running": true,
                    "custom_ready": false,
                    "custom_url": "",
                    "custom_size": 0,
                })
            }
            "start" | "chunk" => {
                let raw_data = param_str(params, "data", "");
                let clean: String = raw_data
                    .chars()
                    .filter(|c| !matches!(c, ' ' | '\t' | '\r' | '\n'))
                    .collect();
                if !clean
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
                {
                    let _ = fs::remove_file(&staging);
                    return err_resp("invalid base64 data");
                }
                let cur: usize = if action == "chunk" {
                    match fs::symlink_metadata(&staging) {
                        Ok(m) if m.file_type().is_symlink() => {
                            return err_resp("symlink temp file is forbidden");
                        }
                        Ok(m) if m.is_file() => m.len() as usize,
                        _ => return err_resp("upload session missing"),
                    }
                } else {
                    0
                };
                if cur.saturating_add(clean.len()) > WALLPAPER_MAX_B64 {
                    if action == "chunk" {
                        let _ = fs::remove_file(&staging);
                    }
                    return err_resp("wallpaper too large");
                }
                if action == "start" {
                    if let Err(e) = write_text_atomic(&staging, &clean, 0o600) {
                        return err_resp(format!("cannot open temp file: {e}"));
                    }
                } else {
                    #[cfg(unix)]
                    if fs::symlink_metadata(&staging).is_ok_and(|m| m.file_type().is_symlink()) {
                        return err_resp("symlink temp file is forbidden");
                    }
                    let mut opts = OpenOptions::new();
                    opts.append(true);
                    #[cfg(unix)]
                    opts.custom_flags(libc::O_NOFOLLOW);
                    let mut f = match opts.open(&staging) {
                        Ok(f) => f,
                        Err(e) => return err_resp(format!("cannot append temp file: {e}")),
                    };
                    if !clean.is_empty() && f.write_all(clean.as_bytes()).is_err() {
                        let _ = fs::remove_file(&staging);
                        return err_resp("cannot append temp file");
                    }
                    #[cfg(unix)]
                    let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
                }
                self.invalidate_path(&staging);
                json!({
                    "success": true,
                    "running": true,
                    "accepted": clean.len(),
                    "total": cur.saturating_add(clean.len()),
                })
            }
            "commit" => {
                #[cfg(unix)]
                if fs::symlink_metadata(&staging).is_ok_and(|m| m.file_type().is_symlink()) {
                    return err_resp("symlink temp file is forbidden");
                }
                let b64 = read_string_bounded(&staging, WALLPAPER_MAX_B64 + 16).unwrap_or_default();
                let _ = fs::remove_file(&staging);
                self.invalidate_path(&staging);
                if b64.trim().is_empty() {
                    return err_resp("empty upload");
                }
                let Some(raw) = b64_decode(&b64) else {
                    return err_resp("invalid base64 data");
                };
                if raw.len() <= 100 || raw.len() > WALLPAPER_MAX_BYTES {
                    return err_resp("invalid wallpaper size");
                }
                if !valid_image_magic(&raw) {
                    return err_resp("unsupported image format");
                }
                if let Err(e) = write_bytes_atomic(&wp_path, &raw, 0o644) {
                    return err_resp(format!("cannot write wallpaper: {e}"));
                }
                self.invalidate_path(&wp_path);
                if mirror_static {
                    let static_p = Path::new(CUSTOM_WP_STATIC_PATH);
                    if static_p.parent().is_some_and(Path::is_dir) {
                        let _ = write_bytes_atomic(static_p, &raw, 0o644);
                        self.invalidate_path(static_p);
                    }
                }
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "action",
                    &format!("wallpaperupload: saved custom wallpaper ({} bytes)", raw.len()),
                );
                json!({
                    "success": true,
                    "running": true,
                    "custom_ready": true,
                    "custom_url": format!("/luci-static/zora/custom-wallpaper.jpg?t={}", now_unix_secs()),
                    "custom_size": raw.len(),
                })
            }
            _ => err_resp("invalid upload action"),
        }
    }

    // =========================================================================
    // 15. updateapply
    // =========================================================================
    pub(crate) async fn rpc_updateapply(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("updateapply") {
            return json!({"success": false, "error": e});
        }
        let exe = std::env::current_exe()
            .ok()
            .filter(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("/usr/sbin/zorad"));
        self.updateapply_with_bin_args(params, &exe, &["update"])
            .await
    }

    #[cfg(test)]
    pub(crate) async fn updateapply_with_bin(&self, params: &Value, bin_path: &Path) -> Value {
        self.updateapply_with_bin_args(params, bin_path, &[]).await
    }

    async fn updateapply_with_bin_args(
        &self,
        params: &Value,
        bin_path: &Path,
        prefix_args: &[&str],
    ) -> Value {
        let cur = self.current_version();
        let mut raw_tag = param_str(params, "version", "").trim().to_string();
        if raw_tag.is_empty() {
            let chk = self.rpc_updatecheck(&json!({"force": false})).await;
            let has_update = chk
                .get("has_update")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let latest = chk
                .get("latest")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if !has_update || latest.is_empty() {
                let reason = chk
                    .get("error")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("no update available");
                return err_resp(reason);
            }
            raw_tag = latest;
        }

        let Some(ver) = is_valid_semver_tag(&raw_tag) else {
            return err_resp("invalid version tag");
        };

        // Guard against concurrent updates via lock file PID check
        let lock_path = self.tmp_path("zora-update.lock");
        if read_trimmed(&lock_path)
            .and_then(|s| s.parse::<u32>().ok())
            .is_some_and(|lpid| lpid > 0 && pid_alive(lpid))
        {
            return err_resp("update already running");
        }

        if !bin_path.is_file() {
            return json!({
                "success": false,
                "running": true,
                "error": format!("updater binary '{}' not found", bin_path.display()),
                "target": ver,
                "current": cur,
            });
        }

        let status_path = self.tmp_path("zora-update-status.json");
        let start_status = json!({
            "state": "starting",
            "progress": 5,
            "target": ver,
            "current": cur,
            "ts": now_unix_secs(),
            "message": "Starting update",
        });
        let _ = write_json_atomic(&status_path, &start_status, 0o644);
        self.invalidate_path(&status_path);
        if let Ok(mut guard) = self.update_cache.lock() {
            *guard = None;
        }

        let log_path = self.tmp_path("zora-update.log");
        let log_res: Result<(fs::File, fs::File), String> = (|| {
            let mut opts = OpenOptions::new();
            opts.create(true).truncate(true).write(true);
            #[cfg(unix)]
            opts.mode(0o600);
            let f = opts
                .open(&log_path)
                .map_err(|e| format!("cannot open update log: {e}"))?;
            let f_err = f
                .try_clone()
                .map_err(|e| format!("cannot clone update log handle: {e}"))?;
            Ok((f, f_err))
        })();
        let (stdout_file, stderr_file) = match log_res {
            Ok(pair) => pair,
            Err(e) => {
                let fail_status = json!({
                    "state": "error",
                    "progress": 0,
                    "target": ver,
                    "current": cur,
                    "ts": now_unix_secs(),
                    "message": e,
                });
                let _ = write_json_atomic(&status_path, &fail_status, 0o644);
                self.invalidate_path(&status_path);
                return json!({
                    "success": false,
                    "running": true,
                    "error": e,
                    "target": ver,
                    "current": cur,
                });
            }
        };

        let mut cmd = Command::new(bin_path);
        cmd.args(prefix_args)
            .arg(&ver)
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout_file))
            .stderr(Stdio::from(stderr_file));
        #[cfg(unix)]
        {
            // SAFETY: setsid(2) is async-signal-safe and detaches the updater into its own
            // session so restarting zorad inside zora-update never kills the updater.
            unsafe {
                cmd.pre_exec(|| {
                    let _ = libc::setsid();
                    Ok(())
                });
            }
        }

        match cmd.spawn() {
            Ok(mut child) => {
                let _ = std::thread::Builder::new()
                    .name("zora-update-reap".to_string())
                    .spawn(move || {
                        let _ = child.wait();
                    });
                append_evlog(
                    &self.cfg.tmp_dir,
                    "info",
                    "action",
                    &format!("updateapply: started apply {ver} from {cur}"),
                );
                json!({
                    "success": true,
                    "running": true,
                    "started": true,
                    "target": ver,
                    "current": cur,
                })
            }
            Err(e) => {
                let msg = format!("cannot spawn updater: {e}");
                let fail_status = json!({
                    "state": "error",
                    "progress": 0,
                    "target": ver,
                    "current": cur,
                    "ts": now_unix_secs(),
                    "message": msg,
                });
                let _ = write_json_atomic(&status_path, &fail_status, 0o644);
                self.invalidate_path(&status_path);
                json!({
                    "success": false,
                    "running": true,
                    "error": msg,
                    "target": ver,
                    "current": cur,
                })
            }
        }
    }

    // =========================================================================
    // 16. trafficreset
    // =========================================================================
    pub(crate) async fn rpc_trafficreset(&self) -> Value {
        if let Err(e) = self.ensure_writable("trafficreset") {
            return json!({"success": false, "error": e});
        }
        if let Err(e) = self.reset_traffic_files_inner(false) {
            return err_resp(e);
        }
        let _ = self.clear_history_db_target_async("traffic").await;
        self.cache.clear();
        self.summaries.clear();
        self.snapshots.clear();
        append_evlog(
            &self.cfg.tmp_dir,
            "info",
            "action",
            "trafficreset: reset traffic history and tmpfs caches",
        );
        json!({
            "success": true,
            "running": true,
            "ok": true,
            "reset": true,
        })
    }

    fn traffic_storage_paths(&self) -> Vec<PathBuf> {
        let sd = &self.cfg.state_dir;
        let td = &self.cfg.tmp_dir;
        vec![
            sd.join("traffic_history.json"),
            sd.join("traffic_mins.json"),
            td.join("zora-traffic-live.json"),
            td.join("zora-traffic-hist.json"),
            td.join("zora-traffic-mins.json"),
            td.join("zora-traffic-mincur.json"),
            td.join("zora-traffic-honk.json"),
            td.join("zora-honk-seen.json"),
            td.join("zora-traffic-ct.json"),
            td.join("zora-traffic-wan.json"),
            td.join("zora-ct-app.json"),
            td.join("zora-traffic-flush.ts"),
        ]
    }

    pub(crate) fn reset_traffic_files_inner(&self, clean_backups: bool) -> Result<(), String> {
        let empty = json!({
            "hours": {},
            "days": {},
            "updated": now_unix_secs(),
        });
        let sqlite_only = self.sqlite_only_history();
        let hist_tmp = self.tmp_path("zora-traffic-hist.json");
        let hist_flash = self.state_path("traffic_history.json");
        write_json_atomic(&hist_tmp, &empty, 0o644)
            .map_err(|e| format!("cannot reset tmp traffic history: {e}"))?;
        self.invalidate_path(&hist_tmp);
        if !sqlite_only {
            write_json_atomic(&hist_flash, &empty, 0o644)
                .map_err(|e| format!("cannot reset flash traffic history: {e}"))?;
            self.invalidate_path(&hist_flash);
        } else if clean_backups {
            let _ = fs::remove_file(&hist_flash);
            let _ = fs::remove_file(self.state_path("traffic_mins.json"));
            self.invalidate_path(&hist_flash);
            self.invalidate_path(&self.state_path("traffic_mins.json"));
        }

        for p in [
            self.tmp_path("zora-traffic-mins.json"),
            self.tmp_path("zora-traffic-mincur.json"),
            self.tmp_path("zora-traffic-honk.json"),
            self.tmp_path("zora-honk-seen.json"),
            self.tmp_path("zora-traffic-ct.json"),
            self.tmp_path("zora-ct-app.json"),
            self.tmp_path("zora-traffic-wan.json"),
            self.tmp_path("zora-traffic-live.json"),
            self.tmp_path("zora-traffic-flush.ts"),
        ] {
            let _ = fs::remove_file(&p);
            self.invalidate_path(&p);
        }
        if !sqlite_only {
            let _ = fs::remove_file(self.state_path("traffic_mins.json"));
            self.invalidate_path(&self.state_path("traffic_mins.json"));
        }
        self.reset_traffic_ram_state();
        Ok(())
    }

    // =========================================================================
    // 17. API Token Management (tokenlist / tokencreate / tokenrevoke)
    // =========================================================================
    pub(crate) fn rpc_tokenlist(&self) -> Value {
        let path = self.token_file_path();
        let records = match zora_api::TokenStore::list_tokens_in_file(&path) {
            Ok(recs) => recs,
            Err(e) => return err_resp(format!("failed to read API tokens: {e}")),
        };
        let items: Vec<Value> = records
            .into_iter()
            .map(|rec| {
                json!({
                    "id": rec.id,
                    "label": rec.name,
                    "scope": token_scope_api_str(rec.scope),
                    "created_at": rec.created_at,
                    "expires_at": rec.expires_at,
                    "prefix": zora_api::TOKEN_PREFIX,
                })
            })
            .collect();
        json!({
            "success": true,
            "tokens": items,
        })
    }

    pub(crate) fn rpc_tokencreate(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("tokencreate") {
            return err_resp(e);
        }
        let label = param_str(params, "label", "").trim().to_string();
        if label.is_empty()
            || label.chars().count() > MAX_TOKEN_LABEL_CHARS
            || label.chars().any(char::is_control)
        {
            return err_resp("label must be 1..=64 printable characters");
        }

        let scope_raw = param_str(params, "scope", "").trim().to_ascii_lowercase();
        let scope = match scope_raw.as_str() {
            "" | "read_only" | "readonly" | "ro" => zora_api::TokenScope::Readonly,
            "admin" | "rw" => zora_api::TokenScope::Admin,
            _ => return err_resp("scope must be 'read_only' or 'admin'"),
        };

        let expires_at = match params.get("ttl_days") {
            None | Some(Value::Null) => None,
            Some(Value::Number(n)) => match n.as_u64() {
                Some(0) => None,
                Some(days) if days <= MAX_TOKEN_TTL_DAYS => {
                    Some(now_unix_secs().saturating_add(days.saturating_mul(86_400)))
                }
                _ => return err_resp("ttl_days must be between 0 and 3650"),
            },
            Some(Value::String(s)) => {
                let t = s.trim();
                if t.is_empty() {
                    None
                } else {
                    match t.parse::<u64>() {
                        Ok(0) => None,
                        Ok(days) if days <= MAX_TOKEN_TTL_DAYS => {
                            Some(now_unix_secs().saturating_add(days.saturating_mul(86_400)))
                        }
                        _ => return err_resp("ttl_days must be between 0 and 3650"),
                    }
                }
            }
            _ => return err_resp("ttl_days must be between 0 and 3650"),
        };

        let path = self.token_file_path();
        let file_lock = crate::write_util::state_file_lock(&path);
        let _guard = crate::write_util::lock_state_file_sync(&file_lock);
        let store = match zora_api::TokenStore::load_readonly(&path) {
            Ok(s) => s,
            Err(e) => return err_resp(format!("failed to load API tokens: {e}")),
        };
        if store.len() >= MAX_STORED_TOKENS {
            return err_resp("maximum stored token count reached; revoke unused tokens first");
        }
        let created = match store.create_token(label, scope, expires_at) {
            Ok(c) => c,
            Err(e) => return err_resp(format!("failed to create API token: {e}")),
        };
        json!({
            "success": true,
            "id": created.record.id,
            "label": created.record.name,
            "scope": token_scope_api_str(created.record.scope),
            "created_at": created.record.created_at,
            "expires_at": created.record.expires_at,
            "prefix": zora_api::TOKEN_PREFIX,
            "token": created.raw_token,
        })
    }

    pub(crate) fn rpc_tokenrevoke(&self, params: &Value) -> Value {
        if let Err(e) = self.ensure_writable("tokenrevoke") {
            return err_resp(e);
        }
        let id = param_str(params, "id", "").trim().to_string();
        if !is_valid_token_id(&id) {
            return err_resp("invalid token id");
        }
        let path = self.token_file_path();
        let file_lock = crate::write_util::state_file_lock(&path);
        let _guard = crate::write_util::lock_state_file_sync(&file_lock);
        // LuCI ubus is authenticated via LuCI session (like CLI `zorad token revoke`), so allow
        // revoking even the last `:9530` admin token to cleanly disable external API access.
        match zora_api::TokenStore::revoke_token_in_file(&path, &id) {
            Ok(true) => json!({
                "success": true,
                "id": id,
                "revoked": id,
            }),
            Ok(false) => err_resp("token not found"),
            Err(e) => err_resp(format!("failed to revoke API token: {e}")),
        }
    }
}

const MAX_TOKEN_LABEL_CHARS: usize = 64;
const MAX_TOKEN_TTL_DAYS: u64 = 3650;
const MAX_STORED_TOKENS: usize = 64;

fn token_scope_api_str(scope: zora_api::TokenScope) -> &'static str {
    match scope {
        zora_api::TokenScope::Readonly => "read_only",
        zora_api::TokenScope::Admin => "admin",
    }
}

fn is_valid_token_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

// =============================================================================
// Offline Unit Tests (All 16 M3A Config/Storage/Logs/Wallpaper/Update Write RPCs)
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::ZoraConfig;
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
                "zora-wcfg-test-{tag}-{}-{n}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            Self { root }
        }

        fn state_dir(&self) -> PathBuf {
            let p = self.root.join("state");
            fs::create_dir_all(&p).unwrap();
            p
        }

        fn tmp_dir(&self) -> PathBuf {
            let p = self.root.join("tmp");
            fs::create_dir_all(&p).unwrap();
            p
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
            state_dir,
            tmp_dir: tmp_dir.clone(),
            wal_dir: tmp_dir.join(".wal"),
            wal_flush_secs: 120,
            leases_path: tmp_dir.join("dhcp.leases"),
            dhcp_uci_path: tmp_dir.join("uci").join("dhcp"),
            arp_path: tmp_dir.join("arp"),
            conntrack_path: tmp_dir.join("nf_conntrack"),
            wg_conf_path: td.root.join("wg0.conf"),
            wg_sb_conf_path: td.root.join("wg-config.json"),
            wg_sock_path: tmp_dir.join("wg0.sock"),
            rule_file: tmp_dir.join("90-zora-block.nft"),
            dispatcher_uc_path: tmp_dir.join("dispatcher.uc"),
            uci_dir: tmp_dir.join("uci"),
            run_nft_selfcheck: false,
            read_only,
        };
        ZoraDispatcher::new(cfg, geoip, ebpf)
    }

    fn b64_encode(bytes: &[u8]) -> String {
        const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
            let trip = (b0 << 16) | (b1 << 8) | b2;
            out.push(TBL[((trip >> 18) & 0x3F) as usize] as char);
            out.push(TBL[((trip >> 12) & 0x3F) as usize] as char);
            out.push(if chunk.len() > 1 {
                TBL[((trip >> 6) & 0x3F) as usize] as char
            } else {
                '='
            });
            out.push(if chunk.len() > 2 {
                TBL[(trip & 0x3F) as usize] as char
            } else {
                '='
            });
        }
        out
    }

    #[tokio::test]
    async fn test_read_only_rejects_all_16_write_rpcs() {
        let td = TestDir::new("ro");
        let disp = build_dispatcher(&td, true).await;

        let checks = [
            ("prefsset", disp.rpc_prefsset(&json!({"payload": "{}"}))),
            ("featuresset", disp.rpc_featuresset(&json!({"payload": "full"})).await),
            (
                "customiconset",
                disp.rpc_customiconset(&json!({"key": "router", "body": "<path d=\"M0 0\"/>"})),
            ),
            (
                "deviceiconset",
                disp.rpc_deviceiconset(&json!({"mac": "aa:bb:cc:dd:ee:ff", "icon": "phone"})),
            ),
            (
                "rename",
                disp.rpc_rename(&json!({"mac": "aa:bb:cc:dd:ee:ff", "name": "MyPhone"})),
            ),
            (
                "knownadd",
                disp.rpc_knownadd(&json!({"mac": "aa:bb:cc:dd:ee:ff"})),
            ),
            ("evlogclear", disp.rpc_evlogclear()),
            ("evlogdebug", disp.rpc_evlogdebug(&json!({"enabled": true}))),
            (
                "storageclean",
                disp.rpc_storageclean(&json!({"target": "all", "confirm": "yes"}))
                    .await,
            ),
            (
                "storagepolicyset",
                disp.rpc_storagepolicyset(&json!({"payload": "{\"app_days\":14}"}))
                    .await,
            ),
            (
                "importconfig",
                disp.rpc_importconfig(&json!({"payload": {"data": {}}})).await,
            ),
            (
                "importfile",
                disp.rpc_importfile(&json!({"name": "backup.json"})).await,
            ),
            (
                "wallpaperrefresh",
                disp.rpc_wallpaperrefresh(&json!({"force": false})).await,
            ),
            (
                "wallpaperupload",
                disp.rpc_wallpaperupload(&json!({"action": "clear"})),
            ),
            (
                "updateapply",
                disp.rpc_updateapply(&json!({"version": "3.10.2"})).await,
            ),
            ("trafficreset", disp.rpc_trafficreset().await),
        ];

        for (name, res) in checks {
            assert_eq!(
                res.get("success"),
                Some(&Value::Bool(false)),
                "{name} must reject in --read-only mode"
            );
            let err = res.get("error").and_then(Value::as_str).unwrap_or("");
            assert!(
                err.contains("--read-only"),
                "{name} error should mention --read-only, got '{err}'"
            );
        }
    }

    #[tokio::test]
    async fn test_prefsset_validation_and_roundtrip() {
        let td = TestDir::new("prefs");
        let disp = build_dispatcher(&td, false).await;

        let bad_poll = disp.rpc_prefsset(&json!({"payload": "{\"poll_sec\":99}"}));
        assert_eq!(bad_poll["success"], false);

        let bad_url = disp.rpc_prefsset(
            &json!({"payload": {"wallpaper_url": "javascript:alert(1)"}}),
        );
        assert_eq!(bad_url["success"], false);

        let ok = disp.rpc_prefsset(&json!({
            "payload": {
                "poll_sec": 5,
                "lang": "en",
                "wallpaper": "custom",
                "wallpaper_url": "/luci-static/zora/custom-wallpaper.jpg",
                "theme_mode": "dark",
                "bento": ["clients", "gateway"],
                "ignored_unknown": "nope"
            }
        }));
        assert_eq!(ok["success"], true);
        assert_eq!(ok["prefs"]["poll_sec"], 5);
        assert_eq!(ok["prefs"]["lang"], "en");
        assert!(ok["prefs"].get("ignored_unknown").is_none());

        let got = disp.rpc_prefsget();
        assert_eq!(got["prefs"]["theme_mode"], "dark");
        assert!(got["prefs"]["updated_at"].as_u64().unwrap_or(0) > 0);
    }

    #[tokio::test]
    async fn test_prefsset_surface_validation_and_roundtrip() {
        let td = TestDir::new("prefs-surface");
        let disp = build_dispatcher(&td, false).await;

        let ok_liquid = disp.rpc_prefsset(&json!({"payload": {"surface": "liquid"}}));
        assert_eq!(ok_liquid["success"], true);
        assert_eq!(ok_liquid["prefs"]["surface"], "liquid");
        assert_eq!(disp.rpc_prefsget()["prefs"]["surface"], "liquid");

        for bad in [
            json!("glassy"),
            json!(""),
            json!("FLAT"),
            json!(123),
            json!(true),
            json!(null),
        ] {
            let res = disp.rpc_prefsset(&json!({"payload": {"surface": bad}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid surface");
            // Existing persisted preference must remain intact.
            assert_eq!(disp.rpc_prefsget()["prefs"]["surface"], "liquid");
        }

        let ok_flat = disp.rpc_prefsset(&json!({"payload": {"surface": "flat"}}));
        assert_eq!(ok_flat["success"], true);
        assert_eq!(ok_flat["prefs"]["surface"], "flat");
        assert_eq!(disp.rpc_prefsget()["prefs"]["surface"], "flat");
    }

    #[tokio::test]
    async fn test_prefsset_slow_poll_sec_validation() {
        let td = TestDir::new("prefs-slow-poll");
        let disp = build_dispatcher(&td, false).await;

        for valid in [5u64, 15, 30] {
            let res = disp.rpc_prefsset(&json!({"payload": {"slow_poll_sec": valid}}));
            assert_eq!(res["success"], true);
            assert_eq!(res["prefs"]["slow_poll_sec"], valid);
            let got = disp.rpc_prefsget();
            assert_eq!(got["prefs"]["slow_poll_sec"], valid);
        }

        for bad in [json!(0), json!(10), json!(20), json!("abc"), json!(10.5)] {
            let res = disp.rpc_prefsset(&json!({"payload": {"slow_poll_sec": bad}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid slow_poll_sec");
        }
    }

    #[tokio::test]
    async fn test_prefsset_cadence_keys_validation() {
        let td = TestDir::new("prefs-cadence-keys");
        let disp = build_dispatcher(&td, false).await;

        let cases: [(&str, &[u64], Vec<Value>); 4] = [
            (
                "dns_poll_sec",
                &[0, 1, 3, 10],
                vec![json!(2), json!(5), json!(15), json!(-3), json!(3.5), json!("abc")],
            ),
            (
                "history_poll_sec",
                &[5, 15, 30],
                vec![json!(0), json!(10), json!(60), json!(120), json!(15.5), json!("abc")],
            ),
            (
                "site_probe_sec",
                &[0, 15, 30, 60],
                vec![json!(10), json!(45), json!(120), json!(180), json!(30.5), json!("abc")],
            ),
            (
                "evlog_poll_sec",
                &[1, 3, 10],
                vec![json!(0), json!(5), json!(15), json!(-5), json!(5.5), json!("abc")],
            ),
        ];

        for (key, valids, invalids) in cases {
            for &valid in valids {
                let mut map = Map::new();
                map.insert(key.to_string(), json!(valid));
                let res = disp.rpc_prefsset(&json!({"payload": Value::Object(map)}));
                assert_eq!(res["success"], true, "{key}={valid} should succeed");
                assert_eq!(res["prefs"][key], valid);
                let got = disp.rpc_prefsget();
                assert_eq!(got["prefs"][key], valid);
            }
            let expected_err = format!("invalid {key}");
            for bad in invalids {
                let bad_dbg = bad.to_string();
                let mut map = Map::new();
                map.insert(key.to_string(), bad);
                let res = disp.rpc_prefsset(&json!({"payload": Value::Object(map)}));
                assert_eq!(res["success"], false, "{key}={bad_dbg} should fail");
                assert_eq!(res["error"], expected_err);
            }
        }

        let batch = disp.rpc_prefsset(&json!({
            "payload": {
                "dns_poll_sec": 1,
                "history_poll_sec": 5,
                "site_probe_sec": 15,
                "evlog_poll_sec": 1
            }
        }));
        assert_eq!(batch["success"], true);
        let got = disp.rpc_prefsget();
        assert_eq!(got["prefs"]["dns_poll_sec"], 1);
        assert_eq!(got["prefs"]["history_poll_sec"], 5);
        assert_eq!(got["prefs"]["site_probe_sec"], 15);
        assert_eq!(got["prefs"]["evlog_poll_sec"], 1);
    }

    #[tokio::test]
    async fn test_prefsset_palette_custom_and_iface_colors_validation() {
        let td = TestDir::new("prefs-palette");
        let disp = build_dispatcher(&td, false).await;

        for valid in ["default", "contrast", "colorblind", "soft", "custom"] {
            let res = disp.rpc_prefsset(&json!({"payload": {"palette": valid}}));
            assert_eq!(res["success"], true, "palette {valid} should pass");
            assert_eq!(res["prefs"]["palette"], valid);
        }
        for bad in [json!("rainbow"), json!(""), json!("DEFAULT"), json!(1), Value::Null] {
            let res = disp.rpc_prefsset(&json!({"payload": {"palette": bad}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid palette");
        }

        let custom = json!({
            "direct_down": "#112233",
            "proxy_down": "#445566",
            "direct_up": "#AABBCC",
            "proxy_up": "#ddeeff"
        });
        let ok_custom = disp.rpc_prefsset(&json!({"payload": {"palette_custom": custom.clone()}}));
        assert_eq!(ok_custom["success"], true);
        assert_eq!(ok_custom["prefs"]["palette_custom"], custom);
        for bad_custom in [
            json!({"direct_down": "#112233", "proxy_down": "#445566", "direct_up": "#AABBCC"}),
            json!({"direct_down": "112233", "proxy_down": "#445566", "direct_up": "#AABBCC", "proxy_up": "#ddeeff"}),
            json!({"direct_down": "#11223G", "proxy_down": "#445566", "direct_up": "#AABBCC", "proxy_up": "#ddeeff"}),
            json!({"direct_down": "#112233", "proxy_down": "#445566", "direct_up": "#AABBCC", "proxy_up": "#ddeeff", "extra": "#000000"}),
            json!(["#112233", "#445566", "#AABBCC", "#ddeeff"]),
            json!("not-an-object")
        ] {
            let res = disp.rpc_prefsset(&json!({"payload": {"palette_custom": bad_custom}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid palette_custom");
        }
        let cleared = disp.rpc_prefsset(&json!({"payload": {"palette_custom": null}}));
        assert_eq!(cleared["success"], true);
        assert!(cleared["prefs"]["palette_custom"].is_null());

        let iface = json!({
            "pppoe-wan": "#112233",
            "wan2": "#445566",
            "br-lan": "#AABBCC",
            "br-lan.10": "#ddeeff",
            "wg0": "#00AA11"
        });
        let ok_iface = disp.rpc_prefsset(&json!({"payload": {"iface_colors": iface.clone()}}));
        assert_eq!(ok_iface["success"], true);
        assert_eq!(ok_iface["prefs"]["iface_colors"], iface);
        let got = disp.rpc_prefsget();
        assert_eq!(got["prefs"]["iface_colors"], iface);

        let mut too_many = Map::new();
        for i in 0..33 {
            too_many.insert(format!("iface{i}"), json!("#112233"));
        }
        for bad_iface in [
            json!({"pppoe-wan": "red"}),
            json!({"pppoe-wan": "#12345"}),
            json!({"": "#112233"}),
            json!({"bad iface": "#112233"}),
            json!(["pppoe-wan"]),
            Value::Object(too_many)
        ] {
            let res = disp.rpc_prefsset(&json!({"payload": {"iface_colors": bad_iface}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid iface_colors");
        }
        let empty = disp.rpc_prefsset(&json!({"payload": {"iface_colors": {}}}));
        assert_eq!(empty["success"], true);
        assert_eq!(empty["prefs"]["iface_colors"], json!({}));
    }

    #[tokio::test]
    async fn test_prefsset_byte_unit_validation_and_roundtrip() {
        let td = TestDir::new("prefs-byte-unit");
        let disp = build_dispatcher(&td, false).await;

        let si = disp.rpc_prefsset(&json!({"payload": {"byte_unit": "si"}}));
        assert_eq!(si["success"], true);
        assert_eq!(si["prefs"]["byte_unit"], "si");

        let iec = disp.rpc_prefsset(&json!({"payload": {"byte_unit": "iec"}}));
        assert_eq!(iec["success"], true);
        assert_eq!(iec["prefs"]["byte_unit"], "iec");

        for bad in [json!("1024"), json!("gb"), json!(1000), json!(null)] {
            let res = disp.rpc_prefsset(&json!({"payload": {"byte_unit": bad}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid byte_unit");
        }
    }

    #[tokio::test]
    async fn test_prefsset_site_probes_validation_and_roundtrip() {
        let td = TestDir::new("prefs-site-probes");
        let disp = build_dispatcher(&td, false).await;

        // Valid probes: trims whitespace, defaults enabled=true, preserves explicit enabled=false, deduplicates by id (keep first)
        let ok = disp.rpc_prefsset(&json!({
            "payload": {
                "site_probes": [
                    {
                        "id": " cn_baidu ",
                        "name": " 百度 ",
                        "group": "cn",
                        "url": " https://www.baidu.com/favicon.ico "
                    },
                    {
                        "id": "intl-gh",
                        "name": "GitHub",
                        "group": "intl",
                        "url": "https://github.com/favicon.ico",
                        "enabled": false
                    },
                    {
                        "id": "cn_baidu",
                        "name": "Duplicate Ignored",
                        "group": "cn",
                        "url": "https://www.qq.com/favicon.ico",
                        "enabled": false
                    }
                ]
            }
        }));
        assert_eq!(ok["success"], true);
        let expected = json!([
            {
                "id": "cn_baidu",
                "name": "百度",
                "group": "cn",
                "url": "https://www.baidu.com/favicon.ico",
                "enabled": true
            },
            {
                "id": "intl-gh",
                "name": "GitHub",
                "group": "intl",
                "url": "https://github.com/favicon.ico",
                "enabled": false
            }
        ]);
        assert_eq!(ok["prefs"]["site_probes"], expected);
        let got = disp.rpc_prefsget();
        assert_eq!(got["prefs"]["site_probes"], expected);

        // Reject >16 items
        let too_many: Vec<Value> = (0..17)
            .map(|i| {
                json!({
                    "id": format!("p_{i}"),
                    "name": format!("Site {i}"),
                    "group": "cn",
                    "url": format!("https://s{i}.example.com/p")
                })
            })
            .collect();

        // Reject non-array/non-null, >16 items, and malformed entries
        let long_id = "a".repeat(33);
        let long_name = "名".repeat(33);
        let long_url = format!("https://example.com/{}", "x".repeat(240));
        for bad in [
            json!("not-an-array"),
            json!({"id": "x"}),
            json!(123),
            Value::Array(too_many),
            json!(["not-an-object"]),
            json!([{"id": "", "name": "A", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": long_id, "name": "A", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "bad.id", "name": "A", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": "   ", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": long_name, "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": "A<b>", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": "A\"B", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": "A\nB", "group": "cn", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": "A", "group": "other", "url": "https://example.com"}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": "ftp://example.com/a"}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": "https://a"}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": long_url}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": "https://example.com/a b"}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": "https://example.com/a\\b"}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": "https://example.com/<x>"}]),
            json!([{"id": "ok", "name": "A", "group": "cn", "url": "https://example.com", "enabled": "yes"}]),
        ] {
            let res = disp.rpc_prefsset(&json!({"payload": {"site_probes": bad}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid site_probes");
        }

        // Empty array is valid
        let empty_arr = disp.rpc_prefsset(&json!({"payload": {"site_probes": []}}));
        assert_eq!(empty_arr["success"], true);
        assert_eq!(empty_arr["prefs"]["site_probes"], json!([]));

        // Null removes "site_probes" from stored prefs (reset to defaults)
        let reset = disp.rpc_prefsset(&json!({"payload": {"site_probes": null}}));
        assert_eq!(reset["success"], true);
        assert!(reset["prefs"].get("site_probes").is_none());
        let after_reset = disp.rpc_prefsget();
        assert!(after_reset["prefs"].get("site_probes").is_none());
    }

    #[tokio::test]
    async fn test_prefsset_stun_servers_validation_and_roundtrip() {
        let td = TestDir::new("prefs-stun-servers");
        let disp = build_dispatcher(&td, false).await;

        // Seed stun_cache to verify prefsset invalidates it on update
        {
            let mut g = disp.stun_cache.lock().unwrap();
            *g = Some((std::time::Instant::now(), json!({"cached": true})));
        }

        // Valid servers: trims whitespace, defaults port=3478, accepts numeric string port,
        // normalizes region case-insensitively, defaults enabled=true, preserves enabled=false,
        // deduplicates by (host.to_ascii_lowercase(), port) keeping first.
        let ok = disp.rpc_prefsset(&json!({
            "payload": {
                "stun_servers": [
                    {
                        "host": " stun.miwifi.com ",
                        "region": " cn "
                    },
                    {
                        "host": "stun.l.google.com",
                        "port": "19302",
                        "region": "intl",
                        "enabled": false
                    },
                    {
                        "host": "STUN.MIWIFI.COM",
                        "port": 3478,
                        "region": "INTL",
                        "enabled": false
                    },
                    {
                        "host": "stun.miwifi.com",
                        "port": 18000,
                        "region": "CN"
                    }
                ]
            }
        }));
        assert_eq!(ok["success"], true);
        assert!(disp.stun_cache.lock().unwrap().is_none());

        let expected = json!([
            {
                "host": "stun.miwifi.com",
                "port": 3478,
                "region": "CN",
                "enabled": true
            },
            {
                "host": "stun.l.google.com",
                "port": 19302,
                "region": "INTL",
                "enabled": false
            },
            {
                "host": "stun.miwifi.com",
                "port": 18000,
                "region": "CN",
                "enabled": true
            }
        ]);
        assert_eq!(ok["prefs"]["stun_servers"], expected);
        let got = disp.rpc_prefsget();
        assert_eq!(got["prefs"]["stun_servers"], expected);

        // Reject >12 items with explicit error message
        let too_many: Vec<Value> = (0..13)
            .map(|i| {
                json!({
                    "host": format!("stun{i}.example.com"),
                    "port": 3478,
                    "region": "INTL"
                })
            })
            .collect();
        let res_too_many = disp.rpc_prefsset(&json!({"payload": {"stun_servers": too_many}}));
        assert_eq!(res_too_many["success"], false);
        assert_eq!(res_too_many["error"], "too many stun_servers (max 12)");

        // Reject malformed entries and non-array/non-null types
        let long_host = format!("{}.com", "a".repeat(125));
        for bad in [
            json!("not-an-array"),
            json!({"host": "stun.example.com", "region": "INTL"}),
            json!(123),
            json!(["not-an-object"]),
            json!([{"host": "", "region": "CN"}]),
            json!([{"host": "   ", "region": "CN"}]),
            json!([{"host": long_host, "region": "CN"}]),
            json!([{"host": ".stun.example.com", "region": "CN"}]),
            json!([{"host": "stun.example.com.", "region": "CN"}]),
            json!([{"host": "-stun.example.com", "region": "CN"}]),
            json!([{"host": "stun.example.com-", "region": "CN"}]),
            json!([{"host": "stun..example.com", "region": "CN"}]),
            json!([{"host": ".-.", "region": "CN"}]),
            json!([{"host": "stun_bad.example.com", "region": "CN"}]),
            json!([{"host": "stun.example.com:3478", "region": "CN"}]),
            json!([{"host": "stun.example.com/a", "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": 0, "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": 65536, "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": -1, "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": 3478.5, "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": "0", "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": "abc", "region": "CN"}]),
            json!([{"host": "stun.example.com", "port": true, "region": "CN"}]),
            json!([{"host": "stun.example.com"}]),
            json!([{"host": "stun.example.com", "region": "US"}]),
            json!([{"host": "stun.example.com", "region": ""}]),
            json!([{"host": "stun.example.com", "region": 1}]),
            json!([{"host": "stun.example.com", "region": "CN", "enabled": "yes"}]),
            // SSRF guards: loopback, RFC1918, link-local metadata, localhost, internal suffixes, numeric IPv4 tricks
            json!([{"host": "127.0.0.1", "region": "INTL"}]),
            json!([{"host": "192.168.1.1", "region": "CN"}]),
            json!([{"host": "169.254.169.254", "region": "INTL"}]),
            json!([{"host": "10.0.0.1", "region": "CN"}]),
            json!([{"host": "172.16.0.1", "region": "CN"}]),
            json!([{"host": "100.64.0.1", "region": "CN"}]),
            json!([{"host": "0.0.0.0", "region": "INTL"}]),
            json!([{"host": "localhost", "region": "INTL"}]),
            json!([{"host": "LOCALHOST", "region": "INTL"}]),
            json!([{"host": "router.lan", "region": "CN"}]),
            json!([{"host": "nas.local", "region": "CN"}]),
            json!([{"host": "meta.internal", "region": "INTL"}]),
            json!([{"host": "gw.home.arpa", "region": "CN"}]),
            json!([{"host": "0x7f000001", "region": "INTL"}]),
            json!([{"host": "2130706433", "region": "INTL"}]),
            json!([{"host": "0177.0.0.1", "region": "INTL"}]),
        ] {
            let res = disp.rpc_prefsset(&json!({"payload": {"stun_servers": bad}}));
            assert_eq!(res["success"], false);
            assert_eq!(res["error"], "invalid stun_servers");
        }

        // Public IPv4 literal is accepted
        let pub_ip = disp.rpc_prefsset(&json!({
            "payload": {"stun_servers": [{"host": "1.1.1.1", "port": 3478, "region": "INTL"}]}
        }));
        assert_eq!(pub_ip["success"], true);

        // Empty array is valid
        let empty_arr = disp.rpc_prefsset(&json!({"payload": {"stun_servers": []}}));
        assert_eq!(empty_arr["success"], true);
        assert_eq!(empty_arr["prefs"]["stun_servers"], json!([]));

        // Re-seed stun_cache and verify null reset clears both stored pref and stun_cache
        {
            let mut g = disp.stun_cache.lock().unwrap();
            *g = Some((std::time::Instant::now(), json!({"cached": true})));
        }
        let reset = disp.rpc_prefsset(&json!({"payload": {"stun_servers": null}}));
        assert_eq!(reset["success"], true);
        assert!(reset["prefs"].get("stun_servers").is_none());
        assert!(disp.stun_cache.lock().unwrap().is_none());
        let after_reset = disp.rpc_prefsget();
        assert!(after_reset["prefs"].get("stun_servers").is_none());
    }

    #[tokio::test]
    async fn test_featuresset_presets_and_ce17b_override() {
        let td = TestDir::new("feat");
        let disp = build_dispatcher(&td, false).await;

        let full = disp.rpc_featuresset(&json!({"payload": "full"})).await;
        assert_eq!(full["success"], true);
        assert_eq!(full["profile"], "full");
        assert_eq!(full["features"]["adblock"], true);
        assert!(disp.state_path("appqos.nft").exists());

        // CE-17b: light preset with explicit boolean override yields custom profile
        let custom = disp
            .rpc_featuresset(&json!({
                "payload": "{\"profile\":\"light\",\"adblock\":true}"
            }))
            .await;
        assert_eq!(custom["success"], true);
        assert_eq!(custom["profile"], "custom");
        assert_eq!(custom["features"]["adblock"], true);
        assert_eq!(custom["features"]["appid"], false);
        assert_eq!(custom["features"]["wg"], true);

        let got = disp.rpc_featuresget();
        assert_eq!(got["profile"], "custom");
        assert_eq!(got["features"]["adblock"], true);
    }

    #[tokio::test]
    async fn test_customiconset_xss_and_key_validation() {
        let td = TestDir::new("icons");
        let disp = build_dispatcher(&td, false).await;

        // Invalid keys
        for bad_key in [
            "",
            "UpperCase",
            "../evil",
            "a/b",
            "has space",
            "a_very_long_key_name_exceeding_32_characters_total",
        ] {
            let r = disp.rpc_customiconset(&json!({
                "key": bad_key,
                "body": "<path d=\"M0 0h24v24H0z\"/>"
            }));
            assert_eq!(r["success"], false, "must reject key '{bad_key}'");
        }

        // XSS SVG bodies
        for bad_svg in [
            "<script>alert(1)</script>",
            "<path d=\"M0 0\" onload=\"alert(1)\"/>",
            "<path d=\"M0 0\" onclick = \"evil()\"/>",
            "<path d=\"M0 0\" style=\"background:url(javascript:alert(1))\"/>",
            "<a href=\"javascript:alert(1)\"><path d=\"M0 0\"/></a>",
            "<foreignObject><body/></foreignObject>",
            "<iframe src=\"https://evil.example\"/>",
            "<use xlink:href=\"#x\"/>",
            "plain text without tags",
        ] {
            let r = disp.rpc_customiconset(&json!({
                "key": "safe_key",
                "body": bad_svg
            }));
            assert_eq!(r["success"], false, "must reject XSS SVG '{bad_svg}'");
        }

        // Valid save
        let saved = disp.rpc_customiconset(&json!({
            "key": "ext-router_01",
            "label": "Main Router",
            "bg": "#1F2937",
            "stroke": true,
            "vb": "0 0 24 24",
            "body": "<rect x=\"2\" y=\"6\" width=\"20\" height=\"12\" rx=\"2\"/><circle cx=\"7\" cy=\"12\" r=\"1\"/>"
        }));
        assert_eq!(saved["success"], true);
        assert_eq!(saved["icon"]["bg"], "#1F2937");

        let got = disp.rpc_customiconsget();
        assert!(got["icons"].get("ext-router_01").is_some());

        // Delete with empty body
        let del = disp.rpc_customiconset(&json!({"key": "ext-router_01", "body": ""}));
        assert_eq!(del["success"], true);
        assert_eq!(del["deleted"], true);
        let got2 = disp.rpc_customiconsget();
        assert!(got2["icons"].get("ext-router_01").is_none());
    }

    #[tokio::test]
    async fn test_deviceiconset_rename_and_knownadd() {
        let td = TestDir::new("devops");
        let disp = build_dispatcher(&td, false).await;

        let mac = "AA-BB-CC-DD-EE-FF";
        let norm = "aa:bb:cc:dd:ee:ff";

        // Seed blocked, pending, presence
        write_json_atomic(
            &disp.state_path("blocked.json"),
            &json!({ norm: {"ip": "192.168.1.50", "source": "manual"} }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &disp.state_path("pending.json"),
            &json!({ norm: {"ip": "192.168.1.50", "first": 1700000123} }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &disp.tmp_path("zora-presence.json"),
            &json!({"devs": { norm: {"name": "Old"} }}),
            0o644,
        )
        .unwrap();

        // deviceiconset
        assert_eq!(
            disp.rpc_deviceiconset(&json!({"mac": mac, "icon": "../bad"}))["success"],
            false
        );
        let di = disp.rpc_deviceiconset(&json!({"mac": mac, "icon": "ext-laptop"}));
        assert_eq!(di["success"], true);
        assert_eq!(di["mac"], norm);
        let icons = read_json_object_fresh(&disp.state_path("device_icons.json"));
        assert_eq!(icons.get(norm), Some(&json!("ext-laptop")));

        // rename updates names.json, blocked.json, and presence
        let rn = disp.rpc_rename(&json!({"mac": mac, "name": "Studio Mac"}));
        assert_eq!(rn["success"], true);
        assert_eq!(
            read_json_object_fresh(&disp.state_path("names.json")).get(norm),
            Some(&json!("Studio Mac"))
        );
        assert_eq!(
            read_json_object_fresh(&disp.state_path("blocked.json"))
                .get(norm)
                .and_then(|v| v.get("host")),
            Some(&json!("Studio Mac"))
        );
        assert_eq!(
            read_json_object_fresh(&disp.tmp_path("zora-presence.json"))
                .get("devs")
                .and_then(|d| d.get(norm))
                .and_then(|v| v.get("name")),
            Some(&json!("Studio Mac"))
        );

        // knownadd promotes pending -> known and clears device block
        let ka = disp.rpc_knownadd(&json!({"mac": mac}));
        assert_eq!(ka["success"], true);
        let known = read_json_object_fresh(&disp.state_path("known_devices.json"));
        assert_eq!(known[norm]["first"], 1700000123);
        assert!(read_json_object_fresh(&disp.state_path("pending.json"))
            .get(norm)
            .is_none());
        assert!(read_json_object_fresh(&disp.state_path("blocked.json"))
            .get(norm)
            .is_none());
    }

    #[tokio::test]
    async fn test_evlogclear_and_evlogdebug() {
        let td = TestDir::new("evlog");
        let disp = build_dispatcher(&td, false).await;

        append_evlog(&disp.cfg.tmp_dir, "warn", "system", "old entry one");
        append_evlog(&disp.cfg.tmp_dir, "error", "system", "old entry two");

        let dbg_on = disp.rpc_evlogdebug(&json!({"enabled": "1"}));
        assert_eq!(dbg_on["success"], true);
        assert_eq!(dbg_on["debug"], true);
        assert!(disp.tmp_path("zora-debug.flag").exists());

        let cleared = disp.rpc_evlogclear();
        assert_eq!(cleared["success"], true);
        let raw = fs::read_to_string(disp.tmp_path("zora-events.log")).unwrap();
        assert!(!raw.contains("old entry one"));
        assert!(raw.contains("event log cleared"));

        let dbg_off = disp.rpc_evlogdebug(&json!({"enabled": false}));
        assert_eq!(dbg_off["debug"], false);
        assert!(!disp.tmp_path("zora-debug.flag").exists());
    }

    #[tokio::test]
    async fn test_storageclean_and_storagepolicyset() {
        let td = TestDir::new("storage");
        let state = td.state_dir();
        // Seed files across state_dir before first boot (dates relative to now).
        let seed_now = now_unix_secs() as i64;
        let mut pdays_seed = Map::new();
        for off in 1..=8i64 {
            pdays_seed.insert(
                crate::state::format_local_day(seed_now - off * 86_400),
                json!({"g": {"Proxy": off as u64}, "n": {}, "h": {}}),
            );
        }
        let mut hist_seed = Map::new();
        for off in 1..=4i64 {
            hist_seed.insert(
                crate::state::format_local_day(seed_now - off * 86_400),
                json!({"apps": {"A": 1}, "dev": {"192.168.1.2": {"A": 1}}}),
            );
        }
        write_json_atomic(
            &state.join("appstats.json"),
            &json!({
                "apps": {"YouTube": 500},
                "proxy": {"Proxy": 900},
                "pdays": Value::Object(pdays_seed),
                "hist": Value::Object(hist_seed)
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(&state.join("presence.json"), &json!({"devs": {}}), 0o644)
            .unwrap();
        write_json_atomic(&state.join("dnshits.json"), &json!({"hours": {}}), 0o644)
            .unwrap();
        write_json_atomic(&state.join("wan_pulse.json"), &json!({"ts": 1}), 0o644)
            .unwrap();
        write_text_atomic(&state.join("login.log"), "line1\nline2\n", 0o600).unwrap();
        let disp = build_dispatcher(&td, false).await;
        write_bytes_atomic(&disp.cfg.wal_dir.join("delta.wal"), b"wal-bytes", 0o600).unwrap();

        // Require confirm
        let no_confirm = disp.rpc_storageclean(&json!({"target": "all"})).await;
        assert_eq!(no_confirm["success"], false);
        let false_confirm = disp
            .rpc_storageclean(&json!({"target": "all", "confirm": "no"}))
            .await;
        assert_eq!(false_confirm["success"], false);

        // storagepolicyset rejects unknown field and clamps valid fields
        assert_eq!(
            disp.rpc_storagepolicyset(&json!({"payload": {"bogus_field": 5}}))
                .await["success"],
            false
        );
        let pol_res = disp
            .rpc_storagepolicyset(&json!({
                "payload": {"app_days": 1, "ledger_days": 7, "log_max_kb": 999999}
            }))
            .await;
        assert_eq!(pol_res["success"], true);
        assert_eq!(pol_res["policy"]["app_days"], 3); // clamped to min 3
        assert_eq!(pol_res["policy"]["log_max_kb"], 16384); // clamped to max 16384
        // Verify unified ledger migrated, pdays pruned to 7, days pruned to 3
        let today = crate::state::format_local_day(now_unix_secs() as i64);
        let ledger_after_pol = disp.load_ledger_merged_range(&today, None, None);
        assert_eq!(ledger_after_pol.pdays.len(), 7);
        assert_eq!(ledger_after_pol.days.len(), 3);

        // Clean appstats preserves proxyledger
        let cl_app = disp
            .rpc_storageclean(&json!({"target": "appstats", "confirm": "yes"}))
            .await;
        assert_eq!(cl_app["success"], true);
        let ledger_after_app = disp.load_ledger_merged_range(&today, None, None);
        assert!(ledger_after_app.days.is_empty());
        assert_eq!(
            disp.load_proxy_ledger_doc().proxy.get("Proxy").copied(),
            Some(900)
        );
        assert!(!disp.state_path("appstats.json").exists());

        // Clean wal specifically
        let cl_wal = disp
            .rpc_storageclean(&json!({"target": "wal", "confirm": true}))
            .await;
        assert_eq!(cl_wal["success"], true);
        assert!(!disp.cfg.wal_dir.join("delta.wal").exists());

        // Clean all
        let cl_all = disp
            .rpc_storageclean(&json!({"target": "all", "confirm": "yes"}))
            .await;
        assert_eq!(cl_all["success"], true);
        assert!(!disp.state_path("presence.json").exists());
        assert!(!disp.state_path("dnshits.json").exists());
        assert!(!disp.state_path("wan_pulse.json").exists());
        assert_eq!(
            fs::read_to_string(disp.state_path("login.log")).unwrap(),
            ""
        );
    }

    #[tokio::test]
    async fn test_ringlog_storage_policy_resize_and_clean() {
        let td = TestDir::new("ringlog_storage");
        let disp = build_dispatcher(&td, false).await;

        let make_dns = |i: u64| crate::ringlog::DnsLogEntry {
            ts: 1_700_000_000 + i,
            client_ip: "192.168.1.10".to_string(),
            client_name: "laptop".to_string(),
            domain: format!("host{i}.example.com"),
            qtype: "A".to_string(),
            status: "allowed".to_string(),
            rcode: 0,
            answers: vec!["1.1.1.1".to_string()],
            source: "ebpf".to_string(),
        };
        let make_flow = |i: u64| crate::ringlog::FlowLogEntry {
            ts: 1_700_000_000 + i,
            start_ts: 1_700_000_000 + i,
            client_ip: "192.168.1.10".to_string(),
            client_name: "laptop".to_string(),
            domain: format!("flow{i}.example.com"),
            dst_ip: "1.1.1.1".to_string(),
            dst_port: 443,
            proto: "tcp".to_string(),
            app: "Web".to_string(),
            outbound: "DIRECT".to_string(),
            node: String::new(),
            mode: "direct".to_string(),
            up: 100,
            dn: 200,
            bytes: 300,
        };

        // Seed 520 entries into both ring logs and persist tmpfs + flash files
        {
            let mut g = disp.dns_log.lock().unwrap();
            for i in 0..520 {
                g.push(make_dns(i));
            }
            assert!(g.flush_tmp_if_due(1_700_000_600, 0, true, false));
            assert!(g.checkpoint_flash_if_due(1_700_000_600, 0, true, false));
        }
        {
            let mut g = disp.flow_log.lock().unwrap();
            for i in 0..520 {
                g.push(make_flow(i));
            }
            assert!(g.flush_tmp_if_due(1_700_000_600, 0, true, false));
            assert!(g.checkpoint_flash_if_due(1_700_000_600, 0, true, false));
        }

        // storagepolicyset clamps dns_log_max_rows / flow_log_max_rows to 500..=20000 and resizes live rings
        let pol_res = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "dns_log_max_rows": 100,
                    "flow_log_max_rows": 999999,
                    "timeslice_1m_hours": 99,
                    "timeslice_1m_max_flows": 5
                }
            }))
            .await;
        assert_eq!(pol_res["success"], true);
        assert_eq!(pol_res["policy"]["dns_log_max_rows"], 500);
        assert_eq!(pol_res["policy"]["flow_log_max_rows"], 20000);
        assert_eq!(pol_res["policy"]["timeslice_1m_hours"], 48);
        assert_eq!(pol_res["policy"]["timeslice_1m_max_flows"], 10);
        let persisted = crate::state::read_storage_policy(&disp.cfg.state_dir);
        assert_eq!(persisted.dns_log_max_rows, 500);
        assert_eq!(persisted.flow_log_max_rows, 20000);
        assert_eq!(persisted.timeslice_1m_hours, 48);
        assert_eq!(persisted.timeslice_1m_max_flows, 10);
        assert_eq!(disp.dns_log.lock().unwrap().max_rows(), 500);
        assert_eq!(disp.dns_log.lock().unwrap().len(), 500);
        assert_eq!(disp.flow_log.lock().unwrap().max_rows(), 20000);
        assert_eq!(disp.flow_log.lock().unwrap().len(), 520);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().max_frames(), 48 * 60);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().max_flows(), 10);

        // Shrink flow_log_max_rows to 500 and disable timeslice_1m (hours=0) -> resizes/clears live rings;
        // timeslice_1m_max_flows=250 is now accepted within 10..=500.
        let pol_res2 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "flow_log_max_rows": 500,
                    "timeslice_1m_hours": 0,
                    "timeslice_1m_max_flows": 250
                }
            }))
            .await;
        assert_eq!(pol_res2["success"], true);
        assert_eq!(pol_res2["policy"]["flow_log_max_rows"], 500);
        assert_eq!(pol_res2["policy"]["timeslice_1m_hours"], 0);
        assert_eq!(pol_res2["policy"]["timeslice_1m_max_flows"], 250);
        assert_eq!(disp.flow_log.lock().unwrap().len(), 500);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().max_frames(), 0);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().max_flows(), 250);
        assert!(!disp.tmp_path("zora-timeslice-1m.json").exists());

        // Upper clamp for timeslice_1m_max_flows is 500.
        let pol_res2_cap = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_1m_max_flows": 999
                }
            }))
            .await;
        assert_eq!(pol_res2_cap["success"], true);
        assert_eq!(pol_res2_cap["policy"]["timeslice_1m_max_flows"], 500);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().max_flows(), 500);

        // Enable timeslice_archive_days=999 (clamps to 365) while timeslice_1m_hours=0 ->
        // minute_slice_ring automatically keeps ARCHIVE_HOT_RAM_FRAMES + 30 capacity to collect 1m frames
        let arch_dir = crate::timeslice::archive_dir_for(&disp.cfg.state_dir);
        let now_s = crate::state::now_unix_secs();
        let d_today = crate::state::format_local_day(now_s as i64);
        let d_old = crate::state::format_local_day((now_s.saturating_sub(20 * 86400)) as i64);
        fs::create_dir_all(&arch_dir).unwrap();
        fs::write(arch_dir.join(format!("{d_today}.jsonl.gz")), b"recent-gz").unwrap();
        fs::write(arch_dir.join(format!("{d_old}.jsonl.gz")), b"expired-gz").unwrap();

        let pol_res3 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_1m_hours": 0,
                    "timeslice_archive_days": 999
                }
            }))
            .await;
        assert_eq!(pol_res3["success"], true);
        assert_eq!(pol_res3["policy"]["timeslice_archive_days"], 365);
        assert_eq!(
            disp.minute_slice_ring.lock().unwrap().max_frames(),
            crate::timeslice::ARCHIVE_HOT_RAM_FRAMES + 30
        );
        assert!(arch_dir.join(format!("{d_old}.jsonl.gz")).exists());

        // Shrinking timeslice_archive_days to 7 immediately prunes the 20d old archive file
        let pol_res4 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_archive_days": 7
                }
            }))
            .await;
        assert_eq!(pol_res4["success"], true);
        assert_eq!(pol_res4["policy"]["timeslice_archive_days"], 7);
        assert_eq!(pol_res4["policy"]["timeslice_archive_max_mb"], 128);
        assert!(arch_dir.join(format!("{d_today}.jsonl.gz")).exists());
        assert!(!arch_dir.join(format!("{d_old}.jsonl.gz")).exists());

        // timeslice_archive_max_mb clamps 16..=2048 and persists cleanly
        let max_lo = disp
            .rpc_storagepolicyset(&json!({
                "payload": { "timeslice_archive_max_mb": 4 }
            }))
            .await;
        assert_eq!(max_lo["success"], true);
        assert_eq!(max_lo["policy"]["timeslice_archive_max_mb"], 16);
        assert_eq!(
            crate::state::read_storage_policy(&disp.cfg.state_dir).timeslice_archive_max_mb,
            16
        );

        let max_hi = disp
            .rpc_storagepolicyset(&json!({
                "payload": { "timeslice_archive_max_mb": 9999 }
            }))
            .await;
        assert_eq!(max_hi["success"], true);
        assert_eq!(max_hi["policy"]["timeslice_archive_max_mb"], 2048);

        let max_mid = disp
            .rpc_storagepolicyset(&json!({
                "payload": { "timeslice_archive_max_mb": 256 }
            }))
            .await;
        assert_eq!(max_mid["success"], true);
        assert_eq!(max_mid["policy"]["timeslice_archive_max_mb"], 256);
        assert_eq!(
            crate::state::read_storage_policy(&disp.cfg.state_dir).timeslice_archive_max_mb,
            256
        );

        // storageclean target=timeslice_archive deletes remaining archive files and reports freed_bytes
        let cl_arch = disp
            .rpc_storageclean(&json!({"target": "timeslice_archive", "confirm": "yes"}))
            .await;
        assert_eq!(cl_arch["success"], true);
        assert_eq!(cl_arch["freed_bytes"], 9);
        assert!(!arch_dir.join(format!("{d_today}.jsonl.gz")).exists());

        // Disable archive again so subsequent tests see clean defaults
        let pol_res5 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_1m_hours": 0,
                    "timeslice_archive_days": 0
                }
            }))
            .await;
        assert_eq!(pol_res5["policy"]["timeslice_archive_days"], 0);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().max_frames(), 0);

        // storageclean target=dns_log frees tmpfs, plain flash, and gzipped flash files and clears memory
        write_bytes_atomic(&disp.state_path("dns-log.jsonl.gz"), b"gz-dns-bytes", 0o644).unwrap();
        let dns_expected_bytes = stat_file_bytes(&disp.tmp_path("zora-dns-log.jsonl"))
            + stat_file_bytes(&disp.state_path("dns-log.jsonl"))
            + stat_file_bytes(&disp.state_path("dns-log.jsonl.gz"));
        assert!(dns_expected_bytes > 0);
        let cl_dns = disp
            .rpc_storageclean(&json!({"target": "dns_log", "confirm": "yes"}))
            .await;
        assert_eq!(cl_dns["success"], true);
        assert!(cl_dns["freed_bytes"].as_u64().unwrap() >= dns_expected_bytes);
        assert!(disp.dns_log.lock().unwrap().is_empty());
        assert!(!disp.tmp_path("zora-dns-log.jsonl").exists());
        assert!(!disp.state_path("dns-log.jsonl").exists());
        assert!(!disp.state_path("dns-log.jsonl.gz").exists());

        // storageclean target=flowlog (alias) frees tmpfs, plain flash, and gzipped flash files and clears memory
        write_bytes_atomic(&disp.state_path("flow-log.jsonl.gz"), b"gz-flow-bytes", 0o644).unwrap();
        let flow_expected_bytes = stat_file_bytes(&disp.tmp_path("zora-flow-log.jsonl"))
            + stat_file_bytes(&disp.state_path("flow-log.jsonl"))
            + stat_file_bytes(&disp.state_path("flow-log.jsonl.gz"));
        assert!(flow_expected_bytes > 0);
        let cl_flow = disp
            .rpc_storageclean(&json!({"target": "flowlog", "confirm": true}))
            .await;
        assert_eq!(cl_flow["success"], true);
        assert_eq!(
            cl_flow["freed_bytes"].as_u64().unwrap(),
            flow_expected_bytes
        );
        assert!(disp.flow_log.lock().unwrap().is_empty());
        assert!(!disp.tmp_path("zora-flow-log.jsonl").exists());
        assert!(!disp.state_path("flow-log.jsonl").exists());
        assert!(!disp.state_path("flow-log.jsonl.gz").exists());

        // Verify hyphenated aliases and "all" clean both ring logs
        {
            let mut g = disp.dns_log.lock().unwrap();
            g.push(make_dns(999));
            g.flush_tmp_if_due(1_700_000_700, 0, true, false);
        }
        assert_eq!(
            disp.rpc_storageclean(&json!({"target": "dns-log", "confirm": true}))
                .await["success"],
            true
        );
        assert!(disp.dns_log.lock().unwrap().is_empty());

        {
            let mut g = disp.flow_log.lock().unwrap();
            g.push(make_flow(999));
            g.flush_tmp_if_due(1_700_000_700, 0, true, false);
        }
        assert_eq!(
            disp.rpc_storageclean(&json!({"target": "flow-log", "confirm": true}))
                .await["success"],
            true
        );
        assert!(disp.flow_log.lock().unwrap().is_empty());

        {
            let mut g = disp.dns_log.lock().unwrap();
            g.push(make_dns(1000));
            g.flush_tmp_if_due(1_700_000_800, 0, true, false);
        }
        {
            let mut g = disp.flow_log.lock().unwrap();
            g.push(make_flow(1000));
            g.flush_tmp_if_due(1_700_000_800, 0, true, false);
        }
        write_bytes_atomic(&disp.state_path("dns-log.jsonl.gz"), b"gz-all-dns", 0o644).unwrap();
        write_bytes_atomic(&disp.state_path("flow-log.jsonl.gz"), b"gz-all-flow", 0o644).unwrap();
        let cl_all = disp
            .rpc_storageclean(&json!({"target": "all", "confirm": "yes"}))
            .await;
        assert_eq!(cl_all["success"], true);
        assert!(disp.dns_log.lock().unwrap().is_empty());
        assert!(disp.flow_log.lock().unwrap().is_empty());
        assert!(!disp.tmp_path("zora-dns-log.jsonl").exists());
        assert!(!disp.tmp_path("zora-flow-log.jsonl").exists());
        assert!(!disp.state_path("dns-log.jsonl.gz").exists());
        assert!(!disp.state_path("flow-log.jsonl.gz").exists());
    }

    #[tokio::test]
    async fn test_importconfig_and_importfile_traversal_guards() {
        let td = TestDir::new("import");
        let disp = build_dispatcher(&td, false).await;

        // Seed existing secret notify token to verify "***" preservation
        write_json_atomic(
            &disp.state_path("notify.json"),
            &json!({"channels": [{"id": "c1", "type": "bark", "token": "super-secret", "url": "https://api.day.app/REALKEY"}]}),
            0o600,
        )
        .unwrap();

        // importconfig restores safe keys, preserves masked notify secret, ignores unsafe keys
        let imp = disp
            .rpc_importconfig(&json!({
                "payload": {
                    "version": 1,
                    "data": {
                        "aliases": {"aa:bb:cc:dd:ee:ff": "TV"},
                        "ui_prefs": {"lang": "zh"},
                        "notify": {"channels": [{"id": "c1", "type": "bark", "token": "***", "url": "https://api.day.app/***"}]},
                        "evil_path": {"pwn": true}
                    }
                }
            }))
            .await;
        assert_eq!(imp["success"], true);
        assert_eq!(imp["imported"], 3);
        assert!(!disp.state_path("evil_path.json").exists());
        let restored_notify = read_json_object_fresh(&disp.state_path("notify.json"));
        assert_eq!(restored_notify["channels"][0]["token"], "super-secret");
        assert_eq!(
            restored_notify["channels"][0]["url"],
            "https://api.day.app/REALKEY"
        );

        // importconfig rejects SVG XSS inside custom_icons
        let bad_imp = disp
            .rpc_importconfig(&json!({
                "payload": {
                    "data": {
                        "custom_icons": {
                            "evil": {"body": "<script>alert(1)</script>"}
                        }
                    }
                }
            }))
            .await;
        assert_eq!(bad_imp["success"], false);

        // importfile strictly blocks traversal and non-json names
        for bad_name in [
            "../blocked.json",
            "../../etc/passwd.json",
            "sub/backup.json",
            "a\\b.json",
            "backup.txt",
            "..json",
        ] {
            let r = disp.rpc_importfile(&json!({"name": bad_name})).await;
            assert_eq!(r["success"], false, "must reject importfile '{bad_name}'");
        }

        // Valid upload inside state_dir/uploads gets imported and deleted
        let up = disp.state_path("uploads").join("backup-1.json");
        write_json_atomic(
            &up,
            &json!({"version": 1, "data": {"trusted_proxies": {"10.0.0.2": true}}}),
            0o644,
        )
        .unwrap();
        let ok_file = disp.rpc_importfile(&json!({"name": "backup-1.json"})).await;
        assert_eq!(ok_file["success"], true);
        assert_eq!(ok_file["imported"], 1);
        assert!(!up.exists(), "uploaded file must be unlinked after import");
        assert_eq!(
            read_json_object_fresh(&disp.state_path("trusted_proxies.json")).get("10.0.0.2"),
            Some(&Value::Bool(true))
        );
    }

    #[tokio::test]
    async fn test_wallpaperupload_and_wallpaperrefresh_cache() {
        let td = TestDir::new("wp");
        let disp = build_dispatcher(&td, false).await;

        // Build valid minimal JPEG (>100 bytes)
        let mut jpeg = vec![0xFFu8, 0xD8, 0xFF, 0xE0];
        jpeg.extend_from_slice(&[0x42u8; 256]);
        let b64 = b64_encode(&jpeg);
        let mid = b64.len() / 2;

        // Chunk without start fails
        assert_eq!(
            disp.rpc_wallpaperupload(&json!({"action": "chunk", "data": &b64[..mid]}))["success"],
            false
        );

        // Invalid base64 fails
        assert_eq!(
            disp.rpc_wallpaperupload(&json!({"action": "start", "data": "!!!not-base64!!!"}))
                ["success"],
            false
        );

        // Start -> Chunk -> Commit succeeds
        let s = disp.rpc_wallpaperupload(&json!({"action": "start", "data": &b64[..mid]}));
        assert_eq!(s["success"], true);
        let c = disp.rpc_wallpaperupload(&json!({"action": "chunk", "data": &b64[mid..]}));
        assert_eq!(c["success"], true);
        let done = disp.rpc_wallpaperupload(&json!({"action": "commit"}));
        assert_eq!(done["success"], true);
        assert_eq!(done["custom_ready"], true);
        assert_eq!(done["custom_size"], jpeg.len());
        assert_eq!(fs::read(disp.state_path("wallpaper.jpg")).unwrap(), jpeg);

        // Unsupported image format rejected
        let not_img = b64_encode(&[b'A'; 200]);
        assert_eq!(
            disp.rpc_wallpaperupload(&json!({"action": "start", "data": not_img}))["success"],
            true
        );
        assert_eq!(
            disp.rpc_wallpaperupload(&json!({"action": "commit"}))["success"],
            false
        );

        // Clear removes wallpaper
        let clr = disp.rpc_wallpaperupload(&json!({"action": "clear"}));
        assert_eq!(clr["success"], true);
        assert_eq!(clr["custom_ready"], false);
        assert!(!disp.state_path("wallpaper.jpg").exists());

        // wallpaperrefresh returns cached response when today's bing image + meta exist
        let now = now_unix_secs();
        let (y, m, d, _, _) = local_tm(now as i64);
        let today = format!("{y:04}{m:02}{d:02}");
        let bing_img = disp.state_path("bing-daily.jpg");
        write_bytes_atomic(&bing_img, &jpeg, 0o644).unwrap();
        write_json_atomic(
            &disp.state_path("bing.json"),
            &json!({
                "startdate": today,
                "title": "Mountain",
                "copyright": "Bing",
                "ts": now
            }),
            0o644,
        )
        .unwrap();
        let cached = disp.rpc_wallpaperrefresh(&json!({"force": false})).await;
        assert_eq!(cached["success"], true);
        assert_eq!(cached["cached"], true);
        assert_eq!(cached["title"], "Mountain");
    }

    #[tokio::test]
    async fn test_updateapply_and_trafficreset() {
        let td = TestDir::new("upd_tr");
        let disp = build_dispatcher(&td, false).await;

        // Invalid version rejected
        assert_eq!(
            disp.updateapply_with_bin(
                &json!({"version": "3.10.1; rm -rf /"}),
                &td.root.join("missing-updater"),
            )
            .await["success"],
            false
        );

        // Missing updater binary returns clean structured error
        let missing = disp
            .updateapply_with_bin(
                &json!({"version": "v3.11.0"}),
                &td.root.join("no-such-updater"),
            )
            .await;
        assert_eq!(missing["success"], false);
        assert_eq!(missing["target"], "3.11.0");
        assert!(missing["error"]
            .as_str()
            .unwrap_or("")
            .contains("not found"));

        // Mock updater script verifies exact argv: single arg "<version>" (no "apply" prefix, matching v3 system.lua)
        let mock_bin = td.root.join("mock-zora-update");
        let marker = td.root.join("update-args.txt");
        let script = format!(
            "#!/bin/sh\nprintf '%s|%s\\n' \"$#\" \"$1\" > '{}'\nexit 0\n",
            marker.display()
        );
        write_text_atomic(&mock_bin, &script, 0o755).unwrap();
        let ok_upd = disp
            .updateapply_with_bin(&json!({"version": "v3.11.2"}), &mock_bin)
            .await;
        assert_eq!(ok_upd["success"], true);
        assert_eq!(ok_upd["started"], true);
        assert_eq!(ok_upd["target"], "3.11.2");
        let mut got_marker = String::new();
        for _ in 0..40 {
            if let Ok(s) = fs::read_to_string(&marker) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    got_marker = trimmed.to_string();
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(got_marker, "1|3.11.2");

        // trafficreset clears flash + tmpfs traffic files and resets history
        write_json_atomic(
            &disp.state_path("traffic_history.json"),
            &json!({"hours": {"2026-01-01 00": {"du": 100}}, "days": {}}),
            0o644,
        )
        .unwrap();
        write_json_atomic(&disp.tmp_path("zora-traffic-live.json"), &json!({"pts": [1]}), 0o644)
            .unwrap();
        let tr = disp.rpc_trafficreset().await;
        assert_eq!(tr["success"], true);
        assert_eq!(tr["reset"], true);
        assert!(!disp.tmp_path("zora-traffic-live.json").exists());
        // SQLite-only keeps legacy flash backup untouched; hot tmp history is empty and DB cleared.
        assert!(disp.state_path("traffic_history.json").exists());
        let tmp_hist = read_json_object_fresh(&disp.tmp_path("zora-traffic-hist.json"));
        assert!(tmp_hist["hours"].as_object().unwrap().is_empty());
        assert!(tmp_hist["days"].as_object().unwrap().is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_importfile_rejects_symlink_in_uploads() {
        let td = TestDir::new("imp_symlink");
        let disp = build_dispatcher(&td, false).await;

        let outside = td.root.join("outside-backup.json");
        write_json_atomic(
            &outside,
            &json!({"version": 1, "data": {"trusted_proxies": {"10.9.9.9": true}}}),
            0o644,
        )
        .unwrap();

        let uploads = disp.state_path("uploads");
        fs::create_dir_all(&uploads).unwrap();
        let link = uploads.join("evil-link.json");
        std::os::unix::fs::symlink(&outside, &link).unwrap();

        let res = disp.rpc_importfile(&json!({"name": "evil-link.json"})).await;
        assert_eq!(res["success"], false, "importfile must reject symlink in uploads/");
        assert!(outside.exists(), "outside symlink target must never be deleted");
        assert!(
            fs::symlink_metadata(&link).is_ok(),
            "symlink itself must not be unlinked"
        );
        assert!(
            !disp.state_path("trusted_proxies.json").exists(),
            "symlink payload must not be imported"
        );
    }

    #[tokio::test]
    async fn test_storagepolicyset_live_applies_timeslice_2s_and_bucket_sec() {
        let td = TestDir::new("timeslice_scheme_c");
        let disp = build_dispatcher(&td, false).await;

        // Default startup state: 5m 2s ring (150 frames), 60s rollup bucket
        assert_eq!(disp.snapshot_2s_cap.load(Ordering::Relaxed), 150);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().bucket_sec(), 60);

        // Expand 2s ring to 15m (450 frames) and switch rollup bucket to 10s (input 12 snaps to 10)
        let res1 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_2s_minutes": 15,
                    "timeslice_bucket_sec": 12,
                    "timeslice_1m_hours": 6
                }
            }))
            .await;
        assert_eq!(res1["success"], true);
        assert_eq!(res1["policy"]["timeslice_2s_minutes"], 15);
        assert_eq!(res1["policy"]["timeslice_bucket_sec"], 10);
        assert_eq!(disp.snapshot_2s_cap.load(Ordering::Relaxed), 450);
        {
            let mring = disp.minute_slice_ring.lock().unwrap();
            assert_eq!(mring.bucket_sec(), 10);
            assert_eq!(mring.max_frames(), 6 * 360);
        }
        assert_eq!(res1["storage"]["timeslice_1m"]["bucket_sec"], 10);
        assert_eq!(res1["storage"]["timeslice_1m"]["snapshot_2s_minutes"], 15);
        assert_eq!(res1["storage"]["timeslice_1m"]["snapshot_2s_frames"], 0);

        // Seed 300 frames into 2s ring and 1 in-progress 10s tick into rollup ring
        {
            let mut sring = disp.snapshot_ring.lock().unwrap();
            let cap = disp.snapshot_2s_cap.load(Ordering::Relaxed);
            for i in 0..300u64 {
                crate::timeslice::record_tick_snapshot_with_limits(
                    &mut sring,
                    crate::timeslice::TickSnapshot {
                        ts: 10_000 + i * 2,
                        dn_bps: 100,
                        up_bps: 20,
                        ..crate::timeslice::TickSnapshot::default()
                    },
                    cap,
                    50,
                );
            }
            assert_eq!(sring.len(), 300);
        }
        {
            let mut mring = disp.minute_slice_ring.lock().unwrap();
            assert!(!mring.record_tick(
                &crate::timeslice::TickSnapshot {
                    ts: 12_002,
                    dn_bps: 500,
                    up_bps: 100,
                    ..crate::timeslice::TickSnapshot::default()
                },
                None,
            ));
            assert_eq!(mring.len(), 0);
        }

        // Shrink 2s ring back to 5m (clamped from 1 -> 5 => 150 2s cap, 300s retain window, 300 1s ceiling)
        // and switch bucket 10s -> 30s (input 25 snaps to 30):
        // must immediately evict frames older than 300s from newest frame and seal the in-progress 10s frame without restart!
        let res2 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_2s_minutes": 1,
                    "timeslice_bucket_sec": 25
                }
            }))
            .await;
        assert_eq!(res2["success"], true);
        assert_eq!(res2["policy"]["timeslice_2s_minutes"], 5);
        assert_eq!(res2["policy"]["timeslice_bucket_sec"], 30);
        assert_eq!(disp.snapshot_2s_cap.load(Ordering::Relaxed), 150);
        {
            let sring = disp.snapshot_ring.lock().unwrap();
            // Newest ts = 10_598, cutoff = 10_298 -> keeps inclusive 300s span [10_298..=10_598] = 151 2s frames.
            assert_eq!(sring.len(), 151);
            assert_eq!(sring.front().map(|f| f.ts), Some(10_000 + 149 * 2));
            assert_eq!(sring.back().map(|f| f.ts), Some(10_000 + 299 * 2));
        }
        {
            let mring = disp.minute_slice_ring.lock().unwrap();
            assert_eq!(mring.bucket_sec(), 30);
            assert_eq!(mring.max_frames(), 6 * 120);
            assert_eq!(mring.len(), 1);
            let sealed = mring.query_window(12_005, 4).unwrap();
            assert_eq!(sealed.ts, 12_000);
            assert_eq!(sealed.bucket_sec, 10);
        }
        assert_eq!(res2["storage"]["timeslice_1m"]["bucket_sec"], 30);
        assert_eq!(res2["storage"]["timeslice_1m"]["snapshot_2s_minutes"], 5);
        assert_eq!(res2["storage"]["timeslice_1m"]["snapshot_2s_frames"], 151);

        // Verify rpc_snapshotslice reflects live bucket_sec and snapshot_2s_minutes
        let slice = disp
            .rpc_snapshotslice(&json!({ "ts": 12_005, "window_sec": 5 }))
            .await;
        assert_eq!(slice["success"], true);
        assert_eq!(slice["source"], "minute_ring_1m");
        assert_eq!(slice["bucket_sec"], 10);
        assert_eq!(slice["retention"]["bucket_sec"], 30);
        assert_eq!(slice["retention"]["snapshot_2s_minutes"], 5);

        // Upper clamps: 2s minutes > 60 clamps to 60, bucket_sec > 45 snaps to 60
        let res3 = disp
            .rpc_storagepolicyset(&json!({
                "payload": {
                    "timeslice_2s_minutes": 999,
                    "timeslice_bucket_sec": 999
                }
            }))
            .await;
        assert_eq!(res3["success"], true);
        assert_eq!(res3["policy"]["timeslice_2s_minutes"], 60);
        assert_eq!(res3["policy"]["timeslice_bucket_sec"], 60);
        assert_eq!(disp.snapshot_2s_cap.load(Ordering::Relaxed), 1800);
        assert_eq!(disp.minute_slice_ring.lock().unwrap().bucket_sec(), 60);
    }

    #[tokio::test]
    async fn test_storageclean_and_trafficreset_clear_history_db_tables() {
        let td = TestDir::new("historyclean");
        let now = now_unix_secs();
        let today = crate::state::format_local_day(now as i64);
        let hour = crate::state::format_local_hour(now as i64);
        let min_ts = ((now / 60) * 60) as i64;
        let mac = "aa:bb:cc:dd:ee:01";
        let appstats = json!({
            "v": 2, "day": today, "updated": now,
            "days": {
                today.clone(): {
                    "devs": { mac: { "ip": "192.168.1.10", "mac": mac } },
                    "hours": {
                        "09": { mac: { "AppX": { "b": 400, "u": 40, "d": 360, "dd": 360, "du": 40, "pd": 0, "pu": 0, "m": 1 } } }
                    }
                }
            },
            "proxy": {}, "node": {}, "ph": {}, "pdays": {},
            "_min": { "key": "", "k": 0, "devs": {} }
        });
        write_json_atomic(&td.state_dir().join("appstats.json"), &appstats, 0o644).unwrap();
        write_json_atomic(
            &td.state_dir().join("traffic_mins.json"),
            &json!({ "v": 1, "last_flush": now, "pts": [[min_ts, 111, 11, 22, 2]] }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("traffic_history.json"),
            &json!({
                "hours": { hour.clone(): { "dd": 111, "du": 11, "pd": 22, "pu": 2 } },
                "days": { today.clone(): { "dd": 111, "du": 11, "pd": 22, "pu": 2 } }
            }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.state_dir().join("presence.json"),
            &json!({
                "events": [{ "ts": now - 10, "kind": "online", "mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "", "duration_s": 0, "inferred": false }]
            }),
            0o644,
        )
        .unwrap();

        let disp = build_dispatcher(&td, false).await;
        let counts = || {
            let guard = disp.history_db.lock().unwrap();
            let db = guard.as_ref().expect("history db");
            (
                db.load_traffic_mins().len(),
                db.load_traffic_hours().len(),
                db.load_traffic_days().len(),
                db.load_app_ledger_range(None, None).days.len(),
                db.load_presence_events(None, 100).len(),
            )
        };
        assert_eq!(counts(), (1, 1, 1, 1, 1));

        let cl_traffic = disp
            .rpc_storageclean(&json!({"target": "traffic", "confirm": "yes"}))
            .await;
        assert_eq!(cl_traffic["success"], true);
        assert_eq!(counts(), (0, 0, 0, 1, 1));

        let cl_app = disp
            .rpc_storageclean(&json!({"target": "appstats", "confirm": "yes"}))
            .await;
        assert_eq!(cl_app["success"], true);
        assert_eq!(counts(), (0, 0, 0, 0, 1));

        let cl_pres = disp
            .rpc_storageclean(&json!({"target": "presence", "confirm": "yes"}))
            .await;
        assert_eq!(cl_pres["success"], true);
        assert_eq!(counts(), (0, 0, 0, 0, 0));

        // Re-seed all history via tmpfs JSON + checkpoint, then storageclean(all) must clear DB.
        write_json_atomic(
            &td.tmp_dir().join("zora-traffic-mins.json"),
            &json!({ "v": 1, "last_flush": now, "pts": [[min_ts, 333, 33, 66, 6]] }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.tmp_dir().join("zora-traffic-hist.json"),
            &json!({
                "hours": { hour.clone(): { "dd": 333, "du": 33, "pd": 66, "pu": 6 } },
                "days": { today.clone(): { "dd": 333, "du": 33, "pd": 66, "pu": 6 } }
            }),
            0o644,
        )
        .unwrap();
        crate::scheduler::set_appstats_memory_ledger_for_test(
            &disp.cfg.state_dir,
            &disp.cfg.tmp_dir,
            serde_json::from_value(appstats.clone()).unwrap(),
        );
        write_json_atomic(
            &td.tmp_dir().join("zora-presence.json"),
            &json!({
                "events": [{ "ts": now - 5, "kind": "online", "mac": mac, "ip": "192.168.1.10", "name": "Laptop", "vendor": "", "duration_s": 0, "inferred": false }]
            }),
            0o644,
        )
        .unwrap();
        disp.flush_history_db(now, true);
        assert_eq!(counts(), (1, 1, 1, 1, 1));

        let cl_all = disp
            .rpc_storageclean(&json!({"target": "all", "confirm": "yes"}))
            .await;
        assert_eq!(cl_all["success"], true);
        assert_eq!(counts(), (0, 0, 0, 0, 0));

        // Re-seed traffic then trafficreset must clear DB traffic tables (no resurrection).
        write_json_atomic(
            &td.tmp_dir().join("zora-traffic-mins.json"),
            &json!({ "v": 1, "last_flush": now, "pts": [[min_ts, 444, 44, 88, 8]] }),
            0o644,
        )
        .unwrap();
        write_json_atomic(
            &td.tmp_dir().join("zora-traffic-hist.json"),
            &json!({
                "hours": { hour.clone(): { "dd": 444, "du": 44, "pd": 88, "pu": 8 } },
                "days": { today.clone(): { "dd": 444, "du": 44, "pd": 88, "pu": 8 } }
            }),
            0o644,
        )
        .unwrap();
        disp.flush_history_db(now, true);
        let (m, h, d, _, _) = counts();
        assert!(m > 0 && h > 0 && d > 0);
        let reset = disp.rpc_trafficreset().await;
        assert_eq!(reset["success"], true);
        let (m, h, d, _, _) = counts();
        assert_eq!((m, h, d), (0, 0, 0));
        let series = disp.rpc_trafficseries(&json!({"span": "7d"}));
        assert_eq!(series["totals"]["dd"], json!(0));
    }

    #[tokio::test]
    async fn test_storagepolicyset_preserves_1s_frames_within_window_and_trims_older() {
        let td = TestDir::new("storagepolicyset_1s_window");
        let disp = build_dispatcher(&td, false).await;

        // Expand to 15m (450 2s cap -> 900 1s ceiling, 900s window) and seed 400 1s frames.
        let res_expand = disp
            .rpc_storagepolicyset(&json!({
                "payload": { "timeslice_2s_minutes": 15 }
            }))
            .await;
        assert_eq!(res_expand["success"], true);
        {
            let mut sring = disp.snapshot_ring.lock().unwrap();
            for i in 0..400u64 {
                crate::timeslice::record_tick_snapshot_with_limits_and_window(
                    &mut sring,
                    crate::timeslice::TickSnapshot {
                        ts: 20_000 + i,
                        dt_ms: 1000,
                        dn_bytes: 1000,
                        dn_bps: 1000,
                        ..crate::timeslice::TickSnapshot::default()
                    },
                    900,
                    50,
                    900,
                );
            }
            assert_eq!(sring.len(), 400);
        }

        // Shrink policy to 5m (new_2s_cap = 150, 2x ceiling = 300, retain_secs = 300).
        // Must trim frames older than retain_secs while preserving all 300 1s frames within 5m
        // instead of cutting the window in half to 150 frames.
        let res_shrink = disp
            .rpc_storagepolicyset(&json!({
                "payload": { "timeslice_2s_minutes": 5 }
            }))
            .await;
        assert_eq!(res_shrink["success"], true);
        assert_eq!(disp.snapshot_2s_cap.load(Ordering::Relaxed), 150);
        {
            let sring = disp.snapshot_ring.lock().unwrap();
            assert_eq!(sring.len(), 300);
            assert_eq!(sring.front().map(|f| f.ts), Some(20_100));
            assert_eq!(sring.back().map(|f| f.ts), Some(20_399));
        }

        // Also verify sparse frames older than retain_secs are evicted even when count < 2 * new_2s_cap.
        {
            let mut sring = disp.snapshot_ring.lock().unwrap();
            sring.clear();
            // 100 frames at 10s spacing spanning 990s (well below 300-frame ceiling).
            for i in 0..100u64 {
                sring.push_back(crate::timeslice::TickSnapshot {
                    ts: 30_000 + i * 10,
                    dt_ms: 2000,
                    dn_bytes: 200,
                    dn_bps: 100,
                    ..crate::timeslice::TickSnapshot::default()
                });
            }
            assert_eq!(sring.len(), 100);
        }
        let res_sparse = disp
            .rpc_storagepolicyset(&json!({
                "payload": { "timeslice_2s_minutes": 5 }
            }))
            .await;
        assert_eq!(res_sparse["success"], true);
        {
            let sring = disp.snapshot_ring.lock().unwrap();
            // newest = 30_990, cutoff = 30_690 -> keeps [30_690..=30_990] = 31 frames
            assert_eq!(sring.len(), 31);
            assert_eq!(sring.front().map(|f| f.ts), Some(30_690));
            assert_eq!(sring.back().map(|f| f.ts), Some(30_990));
        }
    }

    #[tokio::test]
    async fn test_importconfig_validation_version_trusted_proxy_guard_and_reconcile() {
        let td = TestDir::new("imp_hardening");
        let disp = build_dispatcher(&td, false).await;

        // Seed live trusted proxy so Trusted-Proxy Lockout Guard is tested.
        write_json_atomic(
            &disp.state_path("trusted_proxies.json"),
            &json!({"10.10.0.1": true}),
            0o644,
        )
        .unwrap();

        // 1. Unsupported version: 99 rejected cleanly.
        let bad_ver = disp
            .rpc_importconfig(&json!({
                "payload": {
                    "version": 99,
                    "data": { "ui_prefs": { "lang": "en" } }
                }
            }))
            .await;
        assert_eq!(bad_ver["success"], false);
        assert!(bad_ver["error"]
            .as_str()
            .unwrap_or("")
            .contains("unsupported backup version"));

        // 2. blocked_ips containing live trusted proxy rejected cleanly.
        let bad_tp = disp
            .rpc_importconfig(&json!({
                "payload": {
                    "version": 1,
                    "data": {
                        "blocked_ips": { "10.10.0.1": { "note": "bad" } }
                    }
                }
            }))
            .await;
        assert_eq!(bad_tp["success"], false);
        assert!(bad_tp["error"]
            .as_str()
            .unwrap_or("")
            .contains("trusted proxy"));
        assert!(!disp.state_path("blocked_ips.json").exists());

        // 3. Empty trusted_proxies preserves live proxies unless force_overwrite_trusted_proxies == true,
        //    new keys curfew_policies / limits / forgotten / proxy_budget round-trip, and
        //    post-restore reconcile emits derived nft & dnsmasq files!
        let ok_imp = disp
            .rpc_importconfig(&json!({
                "payload": {
                    "version": 1,
                    "data": {
                        "trusted_proxies": {},
                        "curfew_policies": { "p1": { "name": "Bedtime" } },
                        "limits": { "rules": [{ "ip": "192.168.1.50", "up_mbps": 5, "down_mbps": 10, "enabled": true }] },
                        "forgotten": { "aa:bb:cc:dd:ee:99": 1_775_000_000 },
                        "proxy_budget": { "monthly_gb": 500 },
                        "blocked_ips": { "203.0.113.7": { "note": "scanner" } },
                        "domains": { "enabled": true, "names": { "ads.example.com": { "note": "ad" } }, "allow": {} }
                    }
                }
            }))
            .await;
        assert_eq!(ok_imp["success"], true, "resp={ok_imp}");
        assert_eq!(ok_imp["preserved_trusted_proxies"], true);
        assert_eq!(
            read_json_object_fresh(&disp.state_path("trusted_proxies.json")).get("10.10.0.1"),
            Some(&Value::Bool(true)),
            "live trusted_proxies must be preserved when import has empty trusted_proxies"
        );

        // Verify post-restore reconciliation ran and emitted derived nft + dnsmasq artifacts.
        let rec = ok_imp["reconciled"].as_object().expect("reconciled report missing");
        assert_eq!(rec.get("zora_block").and_then(Value::as_str), Some("ok"));
        assert_eq!(rec.get("zora_limit").and_then(Value::as_str), Some("ok"));
        assert_eq!(rec.get("zora_tag").and_then(Value::as_str), Some("ok"));
        assert_eq!(rec.get("dnsmasq_domains").and_then(Value::as_str), Some("ok"));
        assert!(disp.cfg.rule_file.is_file(), "zora_block rule_file must be emitted");
        assert!(
            disp.state_path("domainblock.servers").is_file(),
            "dnsmasq domainblock.servers must be emitted"
        );
        let servers_txt = fs::read_to_string(disp.state_path("domainblock.servers")).unwrap();
        assert!(servers_txt.contains("ads.example.com"));

        // Verify new keys round-trip through exportconfig as well!
        let exported = disp.rpc_exportconfig();
        assert_eq!(exported["success"], true);
        let edata = exported["data"].as_object().unwrap();
        assert_eq!(edata["curfew_policies"]["p1"]["name"], "Bedtime");
        assert_eq!(edata["limits"]["rules"][0]["ip"], "192.168.1.50");
        assert_eq!(edata["forgotten"]["aa:bb:cc:dd:ee:99"], 1_775_000_000);
        assert_eq!(edata["proxy_budget"]["monthly_gb"], 500);
    }
}
