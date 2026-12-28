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
