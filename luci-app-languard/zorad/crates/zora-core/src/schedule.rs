//! Unified weekly / monthly / one-time block schedule schema, validation, and evaluation.
//!
//! Existing rules without `mode` are treated as `weekly` for backward compatibility.

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};

use crate::params::param_str;

/// Parse the optional `mode` parameter (`weekly` when omitted or empty).
pub(crate) fn normalize_mode(raw: Option<&Value>) -> Result<&'static str, String> {
    match raw {
        None | Some(Value::Null) => Ok("weekly"),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() || t.eq_ignore_ascii_case("weekly") {
                Ok("weekly")
            } else if t.eq_ignore_ascii_case("monthly") {
                Ok("monthly")
            } else if t.eq_ignore_ascii_case("once") {
                Ok("once")
            } else {
                Err(format!(
                    "invalid mode '{t}' (expected weekly, monthly, or once)"
                ))
            }
        }
        Some(_) => Err("invalid mode (expected weekly, monthly, or once)".to_string()),
    }
}

/// Mode of a persisted rule; missing/unknown values fall back to legacy `weekly`.
pub(crate) fn rule_mode(rule: &Value) -> &'static str {
    match rule.get("mode").and_then(Value::as_str).map(str::trim) {
        Some(m) if m.eq_ignore_ascii_case("monthly") => "monthly",
        Some(m) if m.eq_ignore_ascii_case("once") => "once",
        _ => "weekly",
    }
}

fn value_u64(v: &Value) -> Option<u64> {
    match v {
        Value::Number(n) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i >= 0).map(|i| i as u64))
            .or_else(|| {
                n.as_f64()
                    .filter(|f| f.is_finite() && *f >= 0.0)
                    .map(|f| f as u64)
            }),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn parse_hhmm(raw: &str, strict_two_digit_hour: bool) -> Option<(u32, String)> {
    let s = raw.trim();
    let (hh, mm) = s.split_once(':')?;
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

/// Lenient day-of-week parser for existing `schedule.json` rules (`0=Sun..6=Sat`, sorted unique).
pub(crate) fn rule_days(rule: &Value) -> Vec<u32> {
    let mut set = BTreeSet::new();
    let mut add = |v: u64| {
        if v <= 6 {
            set.insert(v as u32);
        }
    };
    match rule.get("days") {
        Some(Value::Array(arr)) => {
            for item in arr {
                match item {
                    Value::Number(_) | Value::String(_) => {
                        if let Some(d) = value_u64(item) {
                            add(d);
                        }
                    }
                    _ => {}
                }
            }
        }
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| !c.is_ascii_digit()) {
                if let Ok(d) = tok.parse::<u64>() {
                    add(d);
                }
            }
        }
        Some(Value::Number(_)) => {
            if let Some(d) = value_u64(rule.get("days").unwrap()) {
                add(d);
            }
        }
        _ => {}
    }
    set.into_iter().collect()
}

/// Lenient day-of-month parser for persisted rules (`1..=31`, sorted unique).
pub(crate) fn rule_month_days(rule: &Value) -> Vec<u32> {
    let mut set = BTreeSet::new();
    let mut add = |v: u64| {
        if (1..=31).contains(&v) {
            set.insert(v as u32);
        }
    };
    match rule.get("month_days") {
        Some(Value::Array(arr)) => {
            for item in arr {
                match item {
                    Value::Number(_) | Value::String(_) => {
                        if let Some(d) = value_u64(item) {
                            add(d);
                        }
                    }
                    _ => {}
                }
            }
        }
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| !c.is_ascii_digit()) {
                if let Ok(d) = tok.parse::<u64>() {
                    add(d);
                }
            }
        }
        Some(Value::Number(_)) => {
            if let Some(d) = value_u64(rule.get("month_days").unwrap()) {
                add(d);
            }
        }
        _ => {}
    }
    set.into_iter().collect()
}

/// Strictly parse `month_days` from ubus params: array of ints or comma-separated string, 1..=31.
pub(crate) fn parse_month_days_strict(raw: Option<&Value>) -> Result<Vec<u32>, String> {
    let mut set = BTreeSet::new();
    let mut push_num = |d: u64| -> Result<(), String> {
        if (1..=31).contains(&d) {
            set.insert(d as u32);
            Ok(())
        } else {
            Err("month_days must be integers between 1 and 31".to_string())
        }
    };
    match raw {
        Some(Value::Array(arr)) => {
            if arr.is_empty() {
                return Err("pick at least one day of month".to_string());
            }
            for item in arr {
                match item {
                    Value::Number(n) => {
                        let d = n
                            .as_u64()
                            .ok_or_else(|| "month_days must be integers between 1 and 31".to_string())?;
                        push_num(d)?;
                    }
                    Value::String(s) => {
                        let t = s.trim();
                        if t.is_empty() || !t.bytes().all(|b| b.is_ascii_digit()) {
                            return Err(
                                "month_days must be integers between 1 and 31".to_string()
                            );
                        }
                        let d: u64 = t
                            .parse()
                            .map_err(|_| "month_days must be integers between 1 and 31".to_string())?;
                        push_num(d)?;
                    }
                    _ => return Err("month_days must be integers between 1 and 31".to_string()),
                }
            }
        }
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return Err("pick at least one day of month".to_string());
            }
            let mut any = false;
            for tok in t.split(|c: char| c == ',' || c.is_whitespace()) {
                if tok.is_empty() {
                    continue;
                }
                if !tok.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("month_days must be integers between 1 and 31".to_string());
                }
                let d: u64 = tok
                    .parse()
                    .map_err(|_| "month_days must be integers between 1 and 31".to_string())?;
                push_num(d)?;
                any = true;
            }
            if !any {
                return Err("pick at least one day of month".to_string());
            }
        }
        Some(Value::Number(_)) => {
            let d = value_u64(raw.unwrap())
                .ok_or_else(|| "month_days must be integers between 1 and 31".to_string())?;
            push_num(d)?;
        }
        None | Some(Value::Null) => return Err("pick at least one day of month".to_string()),
        _ => return Err("month_days must be integers between 1 and 31".to_string()),
    }
    if set.is_empty() {
        return Err("pick at least one day of month".to_string());
    }
    Ok(set.into_iter().collect())
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Previous day-of-month for month-boundary overnight evaluation.
fn prev_month_day(year: i32, month: u32, day: u32) -> u32 {
    if day > 1 {
        return day - 1;
    }
    if month == 1 {
        days_in_month(year - 1, 12)
    } else {
        days_in_month(year, month - 1)
    }
}

#[allow(deprecated)]
fn local_parts(ts: i64) -> (i32, u32, u32, u32, u32, u32) {
    let t = ts as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let ptr = unsafe { libc::localtime_r(&t, &mut tm) };
    if ptr.is_null() {
        return (1970, 1, 1, 0, 0, 4);
    }
    (
        tm.tm_year + 1900,
        (tm.tm_mon + 1).clamp(1, 12) as u32,
        tm.tm_mday.clamp(1, 31) as u32,
        tm.tm_hour.clamp(0, 23) as u32,
        tm.tm_min.clamp(0, 59) as u32,
        tm.tm_wday.clamp(0, 6) as u32,
    )
}

/// Parse `YYYY-MM-DD HH:MM` or `YYYY-MM-DDTHH:MM` in local router timezone.
/// Returns `(unix_ts, normalized "YYYY-MM-DD HH:MM")`.
#[allow(deprecated)]
pub(crate) fn parse_local_datetime(raw: &str) -> Option<(i64, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (date_part, time_part) = if let Some((d, t)) = trimmed.split_once(' ') {
        (d, t.trim())
    } else if let Some((d, t)) = trimmed.split_once('T') {
        (d, t.trim())
    } else {
        return None;
    };
    let dparts: Vec<&str> = date_part.split('-').collect();
    if dparts.len() != 3
        || dparts[0].len() != 4
        || dparts[1].len() != 2
        || dparts[2].len() != 2
        || !dparts
            .iter()
            .all(|p| p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let year: i32 = dparts[0].parse().ok()?;
    let month: u32 = dparts[1].parse().ok()?;
    let day: u32 = dparts[2].parse().ok()?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    if day == 0 || day > days_in_month(year, month) {
        return None;
    }
    let tparts: Vec<&str> = time_part.split(':').collect();
    if tparts.len() != 2
        || tparts[0].len() != 2
        || tparts[1].len() != 2
        || !tparts
            .iter()
            .all(|p| p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let hour: u32 = tparts[0].parse().ok()?;
    let minute: u32 = tparts[1].parse().ok()?;
    if hour > 23 || minute > 59 {
        return None;
    }

    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    tm.tm_year = year - 1900;
    tm.tm_mon = month as i32 - 1;
    tm.tm_mday = day as i32;
    tm.tm_hour = hour as i32;
    tm.tm_min = minute as i32;
    tm.tm_sec = 0;
    tm.tm_isdst = -1;
    let ts = unsafe { libc::mktime(&mut tm) };
    if ts < 0 {
        return None;
    }
    let ts_i = ts as i64;
    let (ly, lm, ld, lh, lmin, _) = local_parts(ts_i);
    if (ly, lm, ld, lh, lmin) != (year, month, day, hour, minute) {
        return None;
    }
    Some((
        ts_i,
        format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}"),
    ))
}

#[allow(deprecated)]
pub(crate) fn format_local_datetime(ts: i64) -> String {
    let (year, month, day, hour, minute, _) = local_parts(ts);
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}")
}

/// Return `(start_ts, end_ts)` for a persisted `once` rule, validating ordering.
pub(crate) fn once_bounds(rule: &Value) -> Option<(i64, i64)> {
    let start = rule
        .get("start_ts")
        .and_then(value_u64)
        .map(|v| v as i64)
        .or_else(|| {
            rule.get("start_at")
                .and_then(Value::as_str)
                .and_then(|s| parse_local_datetime(s).map(|(ts, _)| ts))
        })?;
    let end = rule
        .get("end_ts")
        .and_then(value_u64)
        .map(|v| v as i64)
        .or_else(|| {
            rule.get("end_at")
                .and_then(Value::as_str)
                .and_then(|s| parse_local_datetime(s).map(|(ts, _)| ts))
        })?;
    if end <= start {
        return None;
    }
    Some((start, end))
}

fn rule_enabled(rule: &Value) -> bool {
    rule.get("enabled").and_then(Value::as_bool).unwrap_or(true)
}

/// Evaluate any persisted schedule rule (weekly/monthly/once) at `now_ts`.
pub(crate) fn sched_rule_active(rule: &Value, now_ts: i64) -> bool {
    if !rule_enabled(rule) {
        return false;
    }
    match rule_mode(rule) {
        "once" => once_bounds(rule).is_some_and(|(start, end)| now_ts >= start && now_ts < end),
        "monthly" => {
            let start = rule.get("start").and_then(Value::as_str).unwrap_or("");
            let stop = rule.get("stop").and_then(Value::as_str).unwrap_or("");
            let (Some((s, _)), Some((e, _))) =
                (parse_hhmm(start, false), parse_hhmm(stop, false))
            else {
                return false;
            };
            if s == e {
                return false;
            }
            let month_days = rule_month_days(rule);
            if month_days.is_empty() {
                return false;
            }
            let (year, month, day, hour, minute, _) = local_parts(now_ts);
            let cur = hour * 60 + minute;
            if s < e {
                month_days.contains(&day) && cur >= s && cur < e
            } else {
                let prev_day = prev_month_day(year, month, day);
                (month_days.contains(&day) && cur >= s)
                    || (month_days.contains(&prev_day) && cur < e)
            }
        }
        _ => {
            let start = rule.get("start").and_then(Value::as_str).unwrap_or("");
            let stop = rule.get("stop").and_then(Value::as_str).unwrap_or("");
            let (Some((s, _)), Some((e, _))) =
                (parse_hhmm(start, false), parse_hhmm(stop, false))
            else {
                return false;
            };
            if s == e {
                return false;
            }
            let days = rule_days(rule);
            let (_, _, _, hour, minute, wday) = local_parts(now_ts);
            let cur = hour * 60 + minute;
            if s < e {
                days.contains(&wday) && cur >= s && cur < e
            } else {
                let prev = (wday + 6) % 7;
                (days.contains(&wday) && cur >= s) || (days.contains(&prev) && cur < e)
            }
        }
    }
}

/// `expired` is meaningful for `once` rules (`now >= end_ts`); always false otherwise.
pub(crate) fn sched_rule_expired(rule: &Value, now_ts: i64) -> bool {
    if rule_mode(rule) != "once" {
        return false;
    }
    once_bounds(rule).is_some_and(|(_, end)| now_ts >= end)
}

fn once_public_fields(rule: &Value) -> (String, String, u64, u64) {
    if rule_mode(rule) != "once" {
        return (String::new(), String::new(), 0, 0);
    }
    let bounds = once_bounds(rule);
    let start_at = rule
        .get("start_at")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_local_datetime(s).map(|(_, n)| n).unwrap_or_else(|| s.to_string()))
        .or_else(|| bounds.map(|(s, _)| format_local_datetime(s)))
        .unwrap_or_default();
    let end_at = rule
        .get("end_at")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| parse_local_datetime(s).map(|(_, n)| n).unwrap_or_else(|| s.to_string()))
        .or_else(|| bounds.map(|(_, e)| format_local_datetime(e)))
        .unwrap_or_default();
    let start_ts = rule
        .get("start_ts")
        .and_then(value_u64)
        .or_else(|| bounds.map(|(s, _)| s as u64))
        .unwrap_or(0);
    let end_ts = rule
        .get("end_ts")
        .and_then(value_u64)
        .or_else(|| bounds.map(|(_, e)| e as u64))
        .unwrap_or(0);
    (start_at, end_at, start_ts, end_ts)
}

/// Insert unified mode / monthly / once / expired fields into a public response item.
/// Existing `days`, `start`, `stop`, `enabled`, `active` fields stay managed by callers.
pub(crate) fn insert_sched_mode_fields(item: &mut Map<String, Value>, rule: &Value, now_ts: i64) {
    let mode = rule_mode(rule);
    item.insert("mode".to_string(), Value::String(mode.to_string()));
    item.insert("month_days".to_string(), json!(rule_month_days(rule)));
    let (start_at, end_at, start_ts, end_ts) = once_public_fields(rule);
    item.insert("start_at".to_string(), Value::String(start_at));
    item.insert("end_at".to_string(), Value::String(end_at));
    item.insert("start_ts".to_string(), json!(start_ts));
    item.insert("end_ts".to_string(), json!(end_ts));
    item.insert(
        "expired".to_string(),
        Value::Bool(sched_rule_expired(rule, now_ts)),
    );
}

/// Validated/normalized schedule fields derived from RPC params.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedSchedule {
    pub mode: &'static str,
    pub days: Vec<u32>,
    pub month_days: Vec<u32>,
    pub start: Option<String>,
    pub stop: Option<String>,
    pub start_at: Option<String>,
    pub end_at: Option<String>,
    pub start_ts: Option<u64>,
    pub end_ts: Option<u64>,
}

fn parse_days_params(params: &Value) -> Vec<u32> {
    let mut set = BTreeSet::new();
    let mut add = |v: u64| {
        if v <= 6 {
            set.insert(v as u32);
        }
    };
    match params.get("days") {
        Some(Value::Array(arr)) => {
            for item in arr {
                match item {
                    Value::Number(_) | Value::String(_) => {
                        if let Some(d) = value_u64(item) {
                            add(d);
                        }
                    }
                    _ => {}
                }
            }
        }
        Some(Value::String(s)) => {
            for tok in s.split(|c: char| !c.is_ascii_digit()) {
                if let Ok(d) = tok.parse::<u64>() {
                    add(d);
                }
            }
        }
        Some(Value::Number(_)) => {
            if let Some(d) = value_u64(params.get("days").unwrap()) {
                add(d);
            }
        }
        _ => {}
    }
    set.into_iter().collect()
}

/// Validate and normalize `schedadd` / `schedset` params for weekly/monthly/once modes.
pub(crate) fn parse_schedule_params(params: &Value) -> Result<ParsedSchedule, String> {
    let mode = normalize_mode(params.get("mode"))?;
    match mode {
        "monthly" => {
            let start_raw = param_str(params, "start", "");
            let stop_raw = param_str(params, "stop", "");
            let (Some((sm, start_norm)), Some((em, stop_norm))) =
                (parse_hhmm(&start_raw, true), parse_hhmm(&stop_raw, true))
            else {
                return Err("time must be HH:MM".to_string());
            };
            if sm == em {
                return Err("start and end must differ".to_string());
            }
            let month_days = parse_month_days_strict(params.get("month_days"))?;
            Ok(ParsedSchedule {
                mode,
                days: Vec::new(),
                month_days,
                start: Some(start_norm),
                stop: Some(stop_norm),
                start_at: None,
                end_at: None,
                start_ts: None,
                end_ts: None,
            })
        }
        "once" => {
            let start_raw = param_str(params, "start_at", "");
            let end_raw = param_str(params, "end_at", "");
            let (start_ts, start_norm) = parse_local_datetime(&start_raw)
                .ok_or_else(|| "start_at must be YYYY-MM-DD HH:MM".to_string())?;
            let (end_ts, end_norm) = parse_local_datetime(&end_raw)
                .ok_or_else(|| "end_at must be YYYY-MM-DD HH:MM".to_string())?;
            if end_ts <= start_ts {
                return Err("end_at must be after start_at".to_string());
            }
            Ok(ParsedSchedule {
                mode,
                days: Vec::new(),
                month_days: Vec::new(),
                start: None,
                stop: None,
                start_at: Some(start_norm),
                end_at: Some(end_norm),
                start_ts: Some(start_ts as u64),
                end_ts: Some(end_ts as u64),
            })
        }
        _ => {
            let start_raw = param_str(params, "start", "");
            let stop_raw = param_str(params, "stop", "");
            let (Some((sm, start_norm)), Some((em, stop_norm))) =
                (parse_hhmm(&start_raw, true), parse_hhmm(&stop_raw, true))
            else {
                return Err("time must be HH:MM".to_string());
            };
            if sm == em {
                return Err("start and end must differ".to_string());
            }
            let days = parse_days_params(params);
            if days.is_empty() {
                return Err("pick at least one day".to_string());
            }
            Ok(ParsedSchedule {
                mode: "weekly",
                days,
                month_days: Vec::new(),
                start: Some(start_norm),
                stop: Some(stop_norm),
                start_at: None,
                end_at: None,
                start_ts: None,
                end_ts: None,
            })
        }
    }
}

/// Remove all mode-specific fields before applying a new mode (prevents stale data on `schedset`).
pub(crate) fn clear_mode_fields(rule: &mut Map<String, Value>) {
    for key in [
        "days",
        "start",
        "stop",
        "month_days",
        "start_at",
        "end_at",
        "start_ts",
        "end_ts",
    ] {
        rule.remove(key);
    }
}

/// Write normalized mode fields into a rule object, clearing irrelevant fields first.
pub(crate) fn apply_schedule_fields(rule: &mut Map<String, Value>, parsed: &ParsedSchedule) {
    clear_mode_fields(rule);
    rule.insert("mode".to_string(), Value::String(parsed.mode.to_string()));
    match parsed.mode {
        "monthly" => {
            rule.insert("month_days".to_string(), json!(parsed.month_days));
            if let Some(start) = &parsed.start {
                rule.insert("start".to_string(), Value::String(start.clone()));
            }
            if let Some(stop) = &parsed.stop {
                rule.insert("stop".to_string(), Value::String(stop.clone()));
            }
        }
        "once" => {
            if let Some(start_at) = &parsed.start_at {
                rule.insert("start_at".to_string(), Value::String(start_at.clone()));
            }
            if let Some(end_at) = &parsed.end_at {
                rule.insert("end_at".to_string(), Value::String(end_at.clone()));
            }
            if let Some(start_ts) = parsed.start_ts {
                rule.insert("start_ts".to_string(), json!(start_ts));
            }
            if let Some(end_ts) = parsed.end_ts {
                rule.insert("end_ts".to_string(), json!(end_ts));
            }
        }
        _ => {
            rule.insert("days".to_string(), json!(parsed.days));
            if let Some(start) = &parsed.start {
                rule.insert("start".to_string(), Value::String(start.clone()));
            }
            if let Some(stop) = &parsed.stop {
                rule.insert("stop".to_string(), Value::String(stop.clone()));
            }
        }
    }
}

/// Default display name for unnamed template rules.
pub(crate) fn default_schedule_name(parsed: &ParsedSchedule) -> String {
    if parsed.mode == "once" {
        format!(
            "{} – {}",
            parsed.start_at.as_deref().unwrap_or(""),
            parsed.end_at.as_deref().unwrap_or("")
        )
    } else {
        format!(
            "{}-{}",
            parsed.start.as_deref().unwrap_or(""),
            parsed.stop.as_deref().unwrap_or("")
        )
    }
}

/// Decoupled action bundle executed while a schedule rule is active.
/// Legacy rules omitting `actions` default to `{ block: true }` (inheriting group scope).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ScheduleActions {
    pub block: bool,
    /// Optional scope override (`wan_only` | `infra_only` | `full_isolate`). `None` inherits group scope.
    pub block_scope: Option<&'static str>,
    pub soft_limit_down: f64,
    pub soft_limit_up: f64,
    pub soft_limit_ct: u32,
    pub blocked_apps: Vec<String>,
    pub blocked_app_groups: Vec<String>,
    pub lan_isolate: bool,
}

impl Default for ScheduleActions {
    fn default() -> Self {
        Self {
            block: true,
            block_scope: None,
            soft_limit_down: 0.0,
            soft_limit_up: 0.0,
            soft_limit_ct: 0,
            blocked_apps: Vec::new(),
            blocked_app_groups: Vec::new(),
            lan_isolate: false,
        }
    }
}

impl ScheduleActions {
    pub(crate) fn has_limit(&self) -> bool {
        self.soft_limit_down > 0.0 || self.soft_limit_up > 0.0 || self.soft_limit_ct > 0
    }

    pub(crate) fn has_any_action(&self) -> bool {
        self.block
            || self.has_limit()
            || !self.blocked_apps.is_empty()
            || !self.blocked_app_groups.is_empty()
            || self.lan_isolate
    }

    pub(crate) fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("block".to_string(), Value::Bool(self.block));
        obj.insert(
            "block_scope".to_string(),
            Value::String(self.block_scope.unwrap_or("").to_string()),
        );
        if self.has_limit() {
            obj.insert(
                "soft_limit".to_string(),
                json!({
                    "down_mbps": self.soft_limit_down,
                    "up_mbps": self.soft_limit_up,
                    "ct_limit": self.soft_limit_ct,
                }),
            );
        } else {
            obj.insert("soft_limit".to_string(), Value::Null);
        }
        obj.insert("blocked_apps".to_string(), json!(self.blocked_apps));
        obj.insert(
            "blocked_app_groups".to_string(),
            json!(self.blocked_app_groups),
        );
        obj.insert("lan_isolate".to_string(), Value::Bool(self.lan_isolate));
        Value::Object(obj)
    }
}

fn parse_action_f64(raw: Option<&Value>) -> Result<f64, String> {
    match raw {
        None | Some(Value::Null) => Ok(0.0),
        Some(Value::Number(n)) => n
            .as_f64()
            .filter(|v| v.is_finite() && *v >= 0.0)
            .ok_or_else(|| "invalid rate limit value".to_string()),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                Ok(0.0)
            } else {
                t.parse::<f64>()
                    .ok()
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .ok_or_else(|| "invalid rate limit value".to_string())
            }
        }
        _ => Err("invalid rate limit value".to_string()),
    }
}

fn parse_action_ct(raw: Option<&Value>) -> Result<u32, String> {
    match raw {
        None | Some(Value::Null) => Ok(0),
        Some(Value::Number(n)) => n
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| "invalid ct_limit".to_string()),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                Ok(0)
            } else {
                t.parse::<u32>()
                    .map_err(|_| "invalid ct_limit".to_string())
            }
        }
        _ => Err("invalid ct_limit".to_string()),
    }
}

fn parse_action_scope(raw: Option<&Value>) -> Result<Option<&'static str>, String> {
    match raw {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "" | "inherit" => Ok(None),
            "wan_only" => Ok(Some("wan_only")),
            "infra_only" => Ok(Some("infra_only")),
            "full_isolate" => Ok(Some("full_isolate")),
            other => Err(format!("invalid block_scope '{other}'")),
        },
        _ => Err("invalid block_scope".to_string()),
    }
}

fn parse_action_apps(raw: Option<&Value>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut push = |s: &str| {
        let t = s.trim();
        if !t.is_empty() && t.len() <= 64 && seen.insert(t.to_ascii_lowercase()) {
            out.push(t.to_string());
        }
    };
    match raw {
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push(s);
                }
            }
        }
        Some(Value::String(s)) => {
            for tok in s.split([',', '，', ';', '\n']) {
                push(tok);
            }
        }
        _ => {}
    }
    out.truncate(64);
    out
}

/// Parse `blocked_app_groups` (preset `"preset:<class>"` or custom `"ag_<n>"` group IDs).
/// Accepts a JSON array of strings, a JSON array string, or a comma/newline-delimited string.
/// Keeps safe ASCII IDs (`1..=64`, alphanumeric + `_`, `-`, `:`), deduplicates case-insensitively,
/// and caps at 32 entries.
pub fn parse_action_app_groups(val: Option<&Value>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut push = |s: &str| {
        let t = s.trim();
        let safe = !t.is_empty()
            && t.len() <= 64
            && t.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':'));
        if safe && seen.insert(t.to_ascii_lowercase()) {
            out.push(t.to_string());
        }
    };
    match val {
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push(s);
                }
            }
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') {
                if let Ok(arr) = serde_json::from_str::<Vec<String>>(trimmed) {
                    for item in arr {
                        push(&item);
                    }
                    out.truncate(32);
                    return out;
                }
            }
            for tok in s.split([',', '，', ';', '\n']) {
                push(tok);
            }
        }
        _ => {}
    }
    out.truncate(32);
    out
}

/// Parse optional `actions` param from `schedadd`/`schedset` (JSON object or JSON string).
/// Returns `Ok(None)` when omitted so `schedset` preserves existing actions.
pub(crate) fn parse_schedule_actions_opt(
    raw: Option<&Value>,
) -> Result<Option<ScheduleActions>, String> {
    let Some(val) = raw else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let parsed_owned;
    let obj = match val {
        Value::Object(m) => m,
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            parsed_owned = serde_json::from_str::<Value>(trimmed)
                .map_err(|e| format!("invalid actions JSON: {e}"))?;
            parsed_owned
                .as_object()
                .ok_or_else(|| "actions must be a JSON object".to_string())?
        }
        _ => return Err("actions must be a JSON object or string".to_string()),
    };

    let block = obj
        .get("block")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let block_scope = if block {
        parse_action_scope(obj.get("block_scope"))?
    } else {
        None
    };
    let (soft_limit_down, soft_limit_up, soft_limit_ct) = match obj.get("soft_limit") {
        Some(Value::Object(sl)) => (
            parse_action_f64(sl.get("down_mbps"))?.min(100_000.0),
            parse_action_f64(sl.get("up_mbps"))?.min(100_000.0),
            parse_action_ct(sl.get("ct_limit"))?.min(1_000_000),
        ),
        _ => (0.0, 0.0, 0),
    };
    let blocked_apps = parse_action_apps(obj.get("blocked_apps"));
    let blocked_app_groups = parse_action_app_groups(obj.get("blocked_app_groups"));
    let lan_isolate = obj
        .get("lan_isolate")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let acts = ScheduleActions {
        block,
        block_scope,
        soft_limit_down,
        soft_limit_up,
        soft_limit_ct,
        blocked_apps,
        blocked_app_groups,
        lan_isolate,
    };
    if !acts.has_any_action() {
        return Err("select at least one schedule action".to_string());
    }
    Ok(Some(acts))
}

/// Lenient reader for persisted `schedule.json` rules; legacy rules without `actions` default to WAN block.
pub(crate) fn parse_schedule_actions_lenient(raw: Option<&Value>) -> ScheduleActions {
    match raw {
        None | Some(Value::Null) => ScheduleActions::default(),
        Some(_) => parse_schedule_actions_opt(raw)
            .ok()
            .flatten()
            .unwrap_or_default(),
    }
}

/// Parse a flexible list of positive integer IDs (`[1, 2]`, `"1,2"`, `""`, `null`).
pub(crate) fn parse_id_list_opt(raw: Option<&Value>) -> Option<Vec<u64>> {
    let val = raw?;
    if val.is_null() {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut push_num = |n: u64| {
        if n > 0 && seen.insert(n) {
            out.push(n);
        }
    };
    match val {
        Value::Array(arr) => {
            for item in arr {
                if let Some(n) = value_u64(item) {
                    push_num(n);
                }
            }
        }
        Value::String(s) => {
            for tok in s.split(|c: char| !c.is_ascii_digit()) {
                if let Ok(n) = tok.parse::<u64>() {
                    push_num(n);
                }
            }
        }
        Value::Number(_) => {
            if let Some(n) = value_u64(val) {
                push_num(n);
            }
        }
        _ => return None,
    }
    Some(out)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PolicyPortEntry {
    pub port: String,
    pub proto: &'static str,
    pub direction: &'static str,
    pub note: String,
}

impl PolicyPortEntry {
    pub(crate) fn to_json(&self) -> Value {
        json!({
            "port": self.port,
            "proto": self.proto,
            "direction": self.direction,
            "note": self.note,
        })
    }
}

/// Reusable firewall / shaping / isolation policy stored in `curfew_policies.json`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CurfewPolicy {
    pub name: String,
    pub preset: &'static str,
    pub block: bool,
    pub block_scope: &'static str,
    pub block_action: &'static str,
    pub allow_dhcp: bool,
    pub allow_dns: bool,
    pub allow_ping: bool,
    pub allow_lan_fwd: bool,
    pub allow_local_ports: String,
    pub allow_dests: Vec<String>,
    pub lan_isolate: bool,
    pub soft_limit_down: f64,
    pub soft_limit_up: f64,
    pub soft_limit_ct: u32,
    pub blocked_apps: Vec<String>,
    pub blocked_app_groups: Vec<String>,
    pub ports: Vec<PolicyPortEntry>,
}

impl Default for CurfewPolicy {
    fn default() -> Self {
        Self {
            name: String::new(),
            preset: "",
            block: false,
            block_scope: "wan_only",
            block_action: "reject",
            allow_dhcp: true,
            allow_dns: true,
            allow_ping: true,
            allow_lan_fwd: true,
            allow_local_ports: String::new(),
            allow_dests: Vec::new(),
            lan_isolate: false,
            soft_limit_down: 0.0,
            soft_limit_up: 0.0,
            soft_limit_ct: 0,
            blocked_apps: Vec::new(),
            blocked_app_groups: Vec::new(),
            ports: Vec::new(),
        }
    }
}

impl CurfewPolicy {
    pub(crate) fn has_limit(&self) -> bool {
        self.soft_limit_down > 0.0 || self.soft_limit_up > 0.0 || self.soft_limit_ct > 0
    }

    pub(crate) fn has_any_action(&self) -> bool {
        self.block
            || self.lan_isolate
            || self.has_limit()
            || !self.blocked_apps.is_empty()
            || !self.blocked_app_groups.is_empty()
            || !self.ports.is_empty()
    }

    pub(crate) fn to_schedule_actions(&self) -> ScheduleActions {
        ScheduleActions {
            block: self.block,
            block_scope: if self.block {
                Some(self.block_scope)
            } else {
                None
            },
            soft_limit_down: self.soft_limit_down,
            soft_limit_up: self.soft_limit_up,
            soft_limit_ct: self.soft_limit_ct,
            blocked_apps: self.blocked_apps.clone(),
            blocked_app_groups: self.blocked_app_groups.clone(),
            lan_isolate: self.lan_isolate,
        }
    }

    pub(crate) fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "preset": self.preset,
            "block": self.block,
            "block_scope": self.block_scope,
            "block_action": self.block_action,
            "allow_dhcp": self.allow_dhcp,
            "allow_dns": self.allow_dns,
            "allow_ping": self.allow_ping,
            "allow_lan_fwd": self.allow_lan_fwd,
            "allow_local_ports": self.allow_local_ports,
            "allow_dests": self.allow_dests,
            "lan_isolate": self.lan_isolate,
            "soft_limit": if self.has_limit() {
                json!({
                    "down_mbps": self.soft_limit_down,
                    "up_mbps": self.soft_limit_up,
                    "ct_limit": self.soft_limit_ct,
                })
            } else {
                Value::Null
            },
            "blocked_apps": self.blocked_apps,
            "blocked_app_groups": self.blocked_app_groups,
            "ports": self.ports.iter().map(PolicyPortEntry::to_json).collect::<Vec<_>>(),
        })
    }
}

fn normalize_policy_port_str(raw: &str) -> Option<String> {
    let s = raw.trim();
    if let Ok(p) = s.parse::<u16>() {
        return (p >= 1).then(|| p.to_string());
    }
    let (a, b) = s.split_once('-')?;
    let lo = a.trim().parse::<u16>().ok()?;
    let hi = b.trim().parse::<u16>().ok()?;
    (lo >= 1 && hi > lo).then(|| format!("{lo}-{hi}"))
}

fn parse_policy_ports(raw: Option<&Value>) -> Result<Vec<PolicyPortEntry>, String> {
    let Some(val) = raw else {
        return Ok(Vec::new());
    };
    if val.is_null() {
        return Ok(Vec::new());
    }
    let arr = match val {
        Value::Array(a) => a.clone(),
        Value::String(s) if s.trim().is_empty() => return Ok(Vec::new()),
        Value::String(s) => serde_json::from_str::<Vec<Value>>(s.trim())
            .map_err(|e| format!("invalid ports JSON: {e}"))?,
        _ => return Err("ports must be an array".to_string()),
    };
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let port_raw = obj
            .get("port")
            .and_then(|v| match v {
                Value::String(s) => Some(s.as_str()),
                Value::Number(n) => n.as_u64().map(|_| ""),
                _ => None,
            });
        let port_owned = match (port_raw, obj.get("port")) {
            (Some(""), Some(Value::Number(n))) => n.to_string(),
            (Some(s), _) => s.to_string(),
            _ => continue,
        };
        let Some(port) = normalize_policy_port_str(&port_owned) else {
            return Err(format!("invalid port entry: '{port_owned}'"));
        };
        let proto = match obj
            .get("proto")
            .and_then(Value::as_str)
            .unwrap_or("tcp")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "udp" => "udp",
            "both" | "tcp+udp" | "all" => "both",
            _ => "tcp",
        };
        let direction = match obj
            .get("direction")
            .and_then(Value::as_str)
            .unwrap_or("forward")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "input" => "input",
            "both" | "all" => "both",
            _ => "forward",
        };
        let note = obj
            .get("note")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .chars()
            .take(64)
            .collect::<String>();
        let key = format!("{proto}:{direction}:{port}");
        if seen.insert(key) {
            out.push(PolicyPortEntry {
                port,
                proto,
                direction,
                note,
            });
        }
    }
    out.truncate(64);
    Ok(out)
}

fn parse_policy_dests(raw: Option<&Value>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut push = |s: &str| {
        let t = s.trim();
        if !t.is_empty() && t.len() <= 64 && seen.insert(t.to_string()) {
            out.push(t.to_string());
        }
    };
    match raw {
        Some(Value::Array(arr)) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push(s);
                }
            }
        }
        Some(Value::String(s)) => {
            for tok in s.split([',', '，', ';', ' ', '\n']) {
                push(tok);
            }
        }
        _ => {}
    }
    out.truncate(64);
    out
}

fn parse_curfew_policy_inner(params: &Value, require_action: bool) -> Result<CurfewPolicy, String> {
    let owned;
    let obj = if let Some(Value::Object(m)) = params.get("policy") {
        m
    } else if let Some(Value::String(s)) = params.get("policy") {
        let trimmed = s.trim();
        owned = serde_json::from_str::<Value>(trimmed)
            .map_err(|e| format!("invalid policy JSON: {e}"))?;
        owned
            .as_object()
            .ok_or_else(|| "policy must be a JSON object".to_string())?
    } else if let Some(m) = params.as_object() {
        m
    } else {
        return Err("invalid policy params".to_string());
    };

    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(64)
        .collect::<String>();
    if name.is_empty() {
        return Err("policy name required".to_string());
    }
    let preset = match obj
        .get("preset")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "kids" => "kids",
        "iot" => "iot",
        "guest" => "guest",
        "isolate" => "isolate",
        _ => "",
    };
    let block = obj.get("block").and_then(Value::as_bool).unwrap_or(false);
    let block_scope = parse_action_scope(obj.get("block_scope"))?.unwrap_or("wan_only");
    let block_action = match obj
        .get("block_action")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "drop" => "drop",
        "reject" => "reject",
        _ => {
            if block_scope == "full_isolate" {
                "drop"
            } else {
                "reject"
            }
        }
    };
    let allow_dhcp = obj.get("allow_dhcp").and_then(Value::as_bool).unwrap_or(block_scope != "full_isolate");
    let allow_dns = obj.get("allow_dns").and_then(Value::as_bool).unwrap_or(block_scope != "full_isolate");
    let allow_ping = obj.get("allow_ping").and_then(Value::as_bool).unwrap_or(block_scope == "wan_only");
    let allow_lan_fwd = obj.get("allow_lan_fwd").and_then(Value::as_bool).unwrap_or(block_scope != "full_isolate");
    let allow_local_ports = obj
        .get("allow_local_ports")
        .and_then(Value::as_str)
        .unwrap_or("")
        .split([',', '，', ';', ' '])
        .filter_map(|t| t.trim().parse::<u16>().ok().filter(|p| *p >= 1).map(|p| p.to_string()))
        .collect::<Vec<_>>()
        .join(", ");
    let allow_dests = parse_policy_dests(obj.get("allow_dests"));
    let lan_isolate = obj
        .get("lan_isolate")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let (soft_limit_down, soft_limit_up, soft_limit_ct) = match obj.get("soft_limit") {
        Some(Value::Object(sl)) => (
            parse_action_f64(sl.get("down_mbps"))?.min(100_000.0),
            parse_action_f64(sl.get("up_mbps"))?.min(100_000.0),
            parse_action_ct(sl.get("ct_limit"))?.min(1_000_000),
        ),
        Some(Value::String(s)) if !s.trim().is_empty() => {
            let v: Value = serde_json::from_str(s.trim())
                .map_err(|e| format!("invalid soft_limit JSON: {e}"))?;
            if let Some(sl) = v.as_object() {
                (
                    parse_action_f64(sl.get("down_mbps"))?.min(100_000.0),
                    parse_action_f64(sl.get("up_mbps"))?.min(100_000.0),
                    parse_action_ct(sl.get("ct_limit"))?.min(1_000_000),
                )
            } else {
                (0.0, 0.0, 0)
            }
        }
        _ => (0.0, 0.0, 0),
    };
    let blocked_apps = parse_action_apps(obj.get("blocked_apps"));
    let blocked_app_groups = parse_action_app_groups(obj.get("blocked_app_groups"));
    let ports = parse_policy_ports(obj.get("ports"))?;

    let pol = CurfewPolicy {
        name,
        preset,
        block,
        block_scope,
        block_action,
        allow_dhcp,
        allow_dns,
        allow_ping,
        allow_lan_fwd,
        allow_local_ports,
        allow_dests,
        lan_isolate,
        soft_limit_down,
        soft_limit_up,
        soft_limit_ct,
        blocked_apps,
        blocked_app_groups,
        ports,
    };
    if require_action && !pol.has_any_action() {
        return Err("select at least one policy action".to_string());
    }
    Ok(pol)
}

pub(crate) fn parse_curfew_policy_params(params: &Value) -> Result<CurfewPolicy, String> {
    parse_curfew_policy_inner(params, true)
}

pub(crate) fn parse_curfew_policy_lenient(raw: &Value) -> CurfewPolicy {
    // Allow persisted policies whose last custom app group was detached via `appgroupdel`
    // to keep their name and metadata instead of resetting to an empty default.
    parse_curfew_policy_inner(raw, false).unwrap_or_default()
}

/// Unified group rule binding: `Policy × Time Window` (`always` | `schedule` | `timed`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GroupRule {
    pub id: u64,
    pub policy_id: u64,
    pub when: &'static str,
    pub schedule_id: u64,
    pub until: u64,
}

impl GroupRule {
    pub(crate) fn is_active_at(&self, schedules: &[Value], now_ts: i64) -> bool {
        let now_u64 = now_ts.max(0) as u64;
        match self.when {
            "always" => true,
            "timed" => self.until > now_u64,
            "schedule" => {
                self.schedule_id > 0
                    && schedules.iter().any(|r| {
                        r.get("id").and_then(value_u64) == Some(self.schedule_id)
                            && sched_rule_active(r, now_ts)
                    })
            }
            _ => false,
        }
    }

    pub(crate) fn is_expired_at(&self, now_ts: i64) -> bool {
        self.when == "timed" && self.until > 0 && (now_ts.max(0) as u64) >= self.until
    }

    pub(crate) fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "policy_id": self.policy_id,
            "when": self.when,
            "schedule_id": self.schedule_id,
            "until": self.until,
        })
    }
}

pub(crate) fn parse_group_rules_lenient(raw: Option<&Value>) -> Vec<GroupRule> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(policy_id) = obj.get("policy_id").and_then(value_u64).filter(|&v| v > 0) else {
            continue;
        };
        let id = obj.get("id").and_then(value_u64).unwrap_or(0);
        let when = match obj
            .get("when")
            .and_then(Value::as_str)
            .unwrap_or("always")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "schedule" => "schedule",
            "timed" => "timed",
            _ => "always",
        };
        let schedule_id = obj.get("schedule_id").and_then(value_u64).unwrap_or(0);
        let until = obj.get("until").and_then(value_u64).unwrap_or(0);
        out.push(GroupRule {
            id,
            policy_id,
            when,
            schedule_id,
            until,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_action_app_groups_validation_dedup_and_cap() {
        let from_arr = parse_action_app_groups(Some(&json!([
            " preset:game ",
            "PRESET:GAME",
            "ag_1",
            "ag-2",
            "bad id with space",
            "bad;inject",
            "a".repeat(65),
            ""
        ])));
        assert_eq!(from_arr, vec!["preset:game", "ag_1", "ag-2"]);

        let from_str = parse_action_app_groups(Some(&json!("preset:video, ag_1\npreset:VIDEO")));
        assert_eq!(from_str, vec!["preset:video", "ag_1"]);

        let from_json_str =
            parse_action_app_groups(Some(&json!("[\"preset:social\", \"ag_9\"]")));
        assert_eq!(from_json_str, vec!["preset:social", "ag_9"]);

        let many: Vec<String> = (1..=40).map(|i| format!("ag_{i}")).collect();
        let capped = parse_action_app_groups(Some(&json!(many)));
        assert_eq!(capped.len(), 32);
        assert_eq!(capped.first().map(String::as_str), Some("ag_1"));
        assert_eq!(capped.last().map(String::as_str), Some("ag_32"));
    }

    #[test]
    fn test_parse_curfew_policy_params_blocked_app_groups_only_and_combined() {
        // Policy with blocked_app_groups ONLY (no blocked_apps, no WAN block) must succeed
        let p_only = parse_curfew_policy_params(&json!({
            "policy": {
                "name": "No Games",
                "block": false,
                "blocked_app_groups": ["preset:game", "ag_1"]
            }
        }))
        .expect("blocked_app_groups-only policy must be valid");
        assert!(p_only.has_any_action());
        assert!(p_only.blocked_apps.is_empty());
        assert_eq!(p_only.blocked_app_groups, vec!["preset:game", "ag_1"]);
        assert_eq!(
            p_only.to_json()["blocked_app_groups"],
            json!(["preset:game", "ag_1"])
        );
        let acts = p_only.to_schedule_actions();
        assert!(acts.has_any_action());
        assert_eq!(acts.blocked_app_groups, vec!["preset:game", "ag_1"]);
        assert_eq!(
            acts.to_json()["blocked_app_groups"],
            json!(["preset:game", "ag_1"])
        );

        // Policy combined with blocked_apps + blocked_app_groups
        let p_both = parse_curfew_policy_params(&json!({
            "name": "Study Mode",
            "block": false,
            "blocked_apps": ["Douyin", "Bilibili"],
            "blocked_app_groups": "preset:game, ag_kids"
        }))
        .expect("combined policy must be valid");
        assert_eq!(p_both.blocked_apps, vec!["Douyin", "Bilibili"]);
        assert_eq!(p_both.blocked_app_groups, vec!["preset:game", "ag_kids"]);

        // Empty actions still rejected strictly
        assert!(parse_curfew_policy_params(&json!({
            "name": "Empty Policy",
            "block": false,
            "blocked_apps": [],
            "blocked_app_groups": []
        }))
        .is_err());

        // Lenient reader preserves policy metadata if its last custom group was detached
        let detached = parse_curfew_policy_lenient(&json!({
            "name": "Detached Policy",
            "block": false,
            "blocked_apps": [],
            "blocked_app_groups": []
        }));
        assert_eq!(detached.name, "Detached Policy");
        assert!(detached.blocked_app_groups.is_empty());
        assert!(!detached.has_any_action());

        // ScheduleActions with blocked_app_groups only must also be accepted
        let sched_acts = parse_schedule_actions_opt(Some(&json!({
            "block": false,
            "blocked_app_groups": ["preset:video"]
        })))
        .expect("valid actions")
        .expect("some actions");
        assert!(sched_acts.has_any_action());
        assert_eq!(sched_acts.blocked_app_groups, vec!["preset:video"]);
    }
}
