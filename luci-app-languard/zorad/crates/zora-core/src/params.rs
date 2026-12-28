//! Relaxed parameter extraction supporting both OpenWrt stringified ubus
//! arguments (`"30"`, `"1"`, `"0"`, `payload: "{\"a\":1}"`) and native JSON
//! (`30`, `true`, `false`, `payload: {"a": 1}`).

use serde_json::Value;

/// Extract a string parameter, falling back to `default` when missing, null, or empty.
pub fn param_str(v: &Value, key: &str, default: &str) -> String {
    match v.get(key) {
        Some(Value::String(s)) => {
            if s.is_empty() {
                default.to_string()
            } else {
                s.clone()
            }
        }
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => {
            if *b {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        _ => default.to_string(),
    }
}

/// Extract an unsigned integer parameter from either a JSON number or a numeric string.
pub fn param_usize(v: &Value, key: &str, default: usize) -> usize {
    match v.get(key) {
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64() {
                usize::try_from(u).unwrap_or(default)
            } else if let Some(i) = n.as_i64() {
                if i >= 0 {
                    usize::try_from(i).unwrap_or(default)
                } else {
                    default
                }
            } else if let Some(f) = n.as_f64() {
                if f.is_finite() && f >= 0.0 && f <= (usize::MAX as f64) {
                    f as usize
                } else {
                    default
                }
            } else {
                default
            }
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return default;
            }
            if let Ok(u) = trimmed.parse::<usize>() {
                return u;
            }
            if let Ok(f) = trimmed.parse::<f64>() {
                if f.is_finite() && f >= 0.0 && f <= (usize::MAX as f64) {
                    return f as usize;
                }
            }
            default
        }
        _ => default,
    }
}

/// Extract an optional signed 64-bit integer from a JSON number or numeric string.
pub fn param_i64(v: &Value, key: &str) -> Option<i64> {
    match v.get(key) {
        Some(Value::Number(n)) => n.as_i64().or_else(|| {
            n.as_f64()
                .filter(|f| f.is_finite() && *f >= i64::MIN as f64 && *f <= i64::MAX as f64)
                .map(|f| f as i64)
        }),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            trimmed.parse::<i64>().ok().or_else(|| {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite() && *f >= i64::MIN as f64 && *f <= i64::MAX as f64)
                    .map(|f| f as i64)
            })
        }
        _ => None,
    }
}

/// Extract a boolean parameter from bool, `1`/`0`, `"1"`/`"0"`, `"true"`/`"false"`, etc.
pub fn param_bool(v: &Value, key: &str, default: bool) -> bool {
    match v.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64() {
                u != 0
            } else if let Some(i) = n.as_i64() {
                i != 0
            } else if let Some(f) = n.as_f64() {
                f.is_finite() && f != 0.0
            } else {
                default
            }
        }
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => true,
            "0" | "false" | "no" | "off" => false,
            _ => default,
        },
        _ => default,
    }
}

/// Extract a JSON object parameter from either a nested JSON object or a JSON-encoded string.
pub fn param_json_obj(v: &Value, key: &str) -> Option<Value> {
    match v.get(key) {
        Some(obj @ Value::Object(_)) => Some(obj.clone()),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            match serde_json::from_str::<Value>(trimmed) {
                Ok(obj @ Value::Object(_)) => Some(obj),
                _ => None,
            }
        }
        _ => None,
    }
}

/// Extract a list of string tokens from either a CSV string (`"a,b,c"`) or a JSON array.
pub fn param_csv(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|item| item.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect(),
        Some(Value::String(s)) => s
            .split(',')
            .map(|part| part.trim().to_string())
            .filter(|part| !part.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}
