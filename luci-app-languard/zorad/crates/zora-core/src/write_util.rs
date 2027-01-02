//! Shared atomic persistence, unified trusted-proxy CIDR engine, SSRF/path-traversal guards,
//! bounded tmpfs audit log, and bounded HTTP/subprocess helpers for write RPCs.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::time::{timeout, Duration, Instant};

use crate::state::{now_unix_secs, read_string_bounded};

static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
static STATE_FILE_LOCKS: OnceLock<std::sync::Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> =
    OnceLock::new();

/// Return the shared per-file async mutex for serializing JSON read-modify-write mutations.
pub(crate) fn state_file_lock(path: &std::path::Path) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    let map = STATE_FILE_LOCKS.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(
        guard
            .entry(path.to_path_buf())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
    )
}

/// Acquire a per-file `tokio::sync::Mutex` from synchronous code without panicking when
/// invoked inside a Tokio runtime thread.
pub(crate) fn lock_state_file_sync(
    lock: &Arc<tokio::sync::Mutex<()>>,
) -> Option<tokio::sync::OwnedMutexGuard<()>> {
    if let Ok(g) = Arc::clone(lock).try_lock_owned() {
        return Some(g);
    }
    if tokio::runtime::Handle::try_current().is_err() {
        return Some(Arc::clone(lock).blocking_lock_owned());
    }
    for _ in 0..500 {
        std::thread::sleep(std::time::Duration::from_millis(1));
        if let Ok(g) = Arc::clone(lock).try_lock_owned() {
            return Some(g);
        }
    }
    None
}

/// Monotonic collision-free sequence number for temporary atomic-write paths.
pub(crate) fn next_tmp_seq() -> u64 {
    ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed)
}

const EVLOG_MAX_BYTES: u64 = 512 * 1024;
const MAX_JSON_RW_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_DOMAINS_JSON_RW_BYTES: usize = 32 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const DNS_TIMEOUT_SECS: u64 = 10;

// ---------- Unified Trusted Proxy CIDR Engine ----------

/// Parsed IPv4 or IPv6 address/CIDR normalized so IPv4-mapped IPv6 (`::ffff:0:0/96`)
/// compares identically against IPv4 CIDRs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParsedCidr {
    V4 { net: u32, prefix: u8 },
    V6 { net: u128, prefix: u8 },
}

#[inline]
fn v4_prefix_mask(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else if prefix >= 32 {
        u32::MAX
    } else {
        !0u32 << (32 - prefix)
    }
}

#[inline]
fn v6_prefix_mask(prefix: u8) -> u128 {
    if prefix == 0 {
        0
    } else if prefix >= 128 {
        u128::MAX
    } else {
        !0u128 << (128 - prefix)
    }
}

impl ParsedCidr {
    /// Parse an IPv4, IPv4/CIDR (`0..=32`), IPv6, or IPv6/CIDR (`0..=128`) string.
    /// IPv4-mapped IPv6 (`::ffff:a.b.c.d` or `/96..=128`) is normalized to `ParsedCidr::V4`.
    pub fn parse(s: &str) -> Option<Self> {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (addr_str, prefix_opt) = match trimmed.split_once('/') {
            Some((a, p)) => (a, Some(p)),
            None => (trimmed, None),
        };
        let ip = addr_str.parse::<IpAddr>().ok()?;
        match ip {
            IpAddr::V4(v4) => {
                let prefix = match prefix_opt {
                    Some(p) => {
                        let v = p.parse::<u8>().ok()?;
                        if v > 32 {
                            return None;
                        }
                        v
                    }
                    None => 32,
                };
                let net = u32::from(v4) & v4_prefix_mask(prefix);
                Some(Self::V4 { net, prefix })
            }
            IpAddr::V6(v6) => {
                let prefix = match prefix_opt {
                    Some(p) => {
                        let v = p.parse::<u8>().ok()?;
                        if v > 128 {
                            return None;
                        }
                        v
                    }
                    None => 128,
                };
                if prefix >= 96 {
                    if let Some(v4) = v6.to_ipv4_mapped() {
                        let v4_prefix = prefix - 96;
                        let net = u32::from(v4) & v4_prefix_mask(v4_prefix);
                        return Some(Self::V4 {
                            net,
                            prefix: v4_prefix,
                        });
                    }
                }
                let net = u128::from(v6) & v6_prefix_mask(prefix);
                Some(Self::V6 { net, prefix })
            }
        }
    }

    /// Symmetric overlap check for covering CIDRs without shift overflow on `/0`.
    pub fn overlaps(&self, other: &Self) -> bool {
        match (*self, *other) {
            (
                Self::V4 {
                    net: n1,
                    prefix: p1,
                },
                Self::V4 {
                    net: n2,
                    prefix: p2,
                },
            ) => {
                let mask = v4_prefix_mask(p1.min(p2));
                (n1 & mask) == (n2 & mask)
            }
            (
                Self::V6 {
                    net: n1,
                    prefix: p1,
                },
                Self::V6 {
                    net: n2,
                    prefix: p2,
                },
            ) => {
                let mask = v6_prefix_mask(p1.min(p2));
                (n1 & mask) == (n2 & mask)
            }
            _ => false,
        }
    }
}

/// Parse enabled trusted proxy CIDRs from an in-memory JSON value (`trusted_proxies.json` schema).
/// Entries are treated as enabled for `true`, `1`, `"true"`/`"1"` (case-insensitive),
/// and JSON objects unless `"enabled": false`.
pub fn parse_trusted_proxy_cidrs_from_value(val: &Value) -> Vec<ParsedCidr> {
    let Some(map) = val.as_object() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(map.len());
    for (key, entry) in map {
        let enabled = match entry {
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_u64() == Some(1),
            Value::String(s) => {
                let t = s.trim();
                t.eq_ignore_ascii_case("true") || t == "1"
            }
            Value::Object(m) => m.get("enabled") != Some(&Value::Bool(false)),
            _ => false,
        };
        if enabled {
            if let Some(cidr) = ParsedCidr::parse(key) {
                out.push(cidr);
            }
        }
    }
    out
}

/// Load enabled trusted proxy CIDRs from `trusted_proxies.json`.
/// Entries are treated as enabled for `true`, `1`, `"true"`/`"1"` (case-insensitive),
/// and JSON objects unless `"enabled": false`.
pub fn load_trusted_proxy_cidrs(path: &Path) -> Vec<ParsedCidr> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    let Ok(val) = serde_json::from_reader::<_, Value>(reader) else {
        return Vec::new();
    };
    parse_trusted_proxy_cidrs_from_value(&val)
}

/// Return `true` if `target` (IP or CIDR) overlaps any trusted proxy entry in `proxies`.
pub fn is_trusted_proxy_target(target: &str, proxies: &[ParsedCidr]) -> bool {
    let Some(parsed) = ParsedCidr::parse(target) else {
        return false;
    };
    proxies.iter().any(|p| p.overlaps(&parsed))
}

// ---------- Atomic Persistence ----------

/// Atomically write UTF-8 text (`\r\n` normalized to `\n`) with `sync_all()` + explicit POSIX
/// permissions (`mode`, e.g. `0o644` for dnsmasq-readable files or `0o600` for secrets) + rename.
pub fn write_text_atomic(path: &Path, content: &str, mode: u32) -> Result<(), String> {
    if !content.contains('\r') {
        return write_bytes_atomic(path, content.as_bytes(), mode);
    }
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    write_bytes_atomic(path, normalized.as_bytes(), mode)
}

/// Atomically serialize `val` as compact JSON + trailing newline (`\n`) with `mode`.
pub fn write_json_atomic(path: &Path, val: &Value, mode: u32) -> Result<(), String> {
    let mut s = serde_json::to_string(val).map_err(|e| format!("json serialize failed: {e}"))?;
    s.push('\n');
    write_text_atomic(path, &s, mode)
}

/// Atomically write raw binary bytes (e.g. `.xdb`, wallpaper image) with zero-race permissions,
/// `sync_all`, and atomic rename.
pub fn write_bytes_atomic(path: &Path, bytes: &[u8], mode: u32) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create dir '{}': {e}", parent.display()))?;

    let seq = next_tmp_seq();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("zora");
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(mode);
        let mut f = opts
            .open(&tmp_path)
            .map_err(|e| format!("create temp '{}' failed: {e}", tmp_path.display()))?;
        // Apply exact mode on the open FD before writing bytes (overrides restrictive umask
        // while keeping secrets non-readable by others from creation).
        #[cfg(unix)]
        f.set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|e| format!("chmod temp '{}' failed: {e}", tmp_path.display()))?;
        f.write_all(bytes)
            .map_err(|e| format!("write temp '{}' failed: {e}", tmp_path.display()))?;
        f.sync_all()
            .map_err(|e| format!("fsync temp '{}' failed: {e}", tmp_path.display()))?;
        fs::rename(&tmp_path, path)
            .map_err(|e| format!("rename '{}' -> '{}' failed: {e}", tmp_path.display(), path.display()))?;
        if let Ok(d) = File::open(parent) {
            let _ = d.sync_all();
        }
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

/// Atomically stream bytes through an 8 KiB `BufWriter` into a unique temp file with explicit
/// POSIX permissions, `flush` + `sync_all`, and atomic rename (avoiding large intermediate
/// `Vec<u8>` allocations on hot periodic flushes).
pub fn write_stream_atomic<F>(path: &Path, mode: u32, writer_fn: F) -> Result<(), String>
where
    F: FnOnce(&mut BufWriter<File>) -> Result<(), String>,
{
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create dir '{}': {e}", parent.display()))?;

    let seq = next_tmp_seq();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("zora");
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(mode);
        let f = opts
            .open(&tmp_path)
            .map_err(|e| format!("create temp '{}' failed: {e}", tmp_path.display()))?;
        #[cfg(unix)]
        f.set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|e| format!("chmod temp '{}' failed: {e}", tmp_path.display()))?;
        let mut bw = BufWriter::with_capacity(8 * 1024, f);
        writer_fn(&mut bw)?;
        bw.flush()
            .map_err(|e| format!("flush temp '{}' failed: {e}", tmp_path.display()))?;
        let f = bw
            .into_inner()
            .map_err(|e| format!("flush temp '{}' failed: {}", tmp_path.display(), e.error()))?;
        f.sync_all()
            .map_err(|e| format!("fsync temp '{}' failed: {e}", tmp_path.display()))?;
        fs::rename(&tmp_path, path)
            .map_err(|e| format!("rename '{}' -> '{}' failed: {e}", tmp_path.display(), path.display()))?;
        if let Ok(d) = File::open(parent) {
            let _ = d.sync_all();
        }
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

/// Fresh uncached read of a JSON object file for safe read-modify-write mutations.
pub fn read_json_object_fresh(path: &Path) -> Map<String, Value> {
    let Some(raw) = read_string_bounded(path, MAX_JSON_RW_BYTES) else {
        return Map::new();
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

/// Fresh uncached read of a JSON object file that distinguishes missing files (`Ok(empty)`)
/// from I/O errors, oversized files (> `max_bytes`), non-object roots, and corrupt JSON (`Err`),
/// preventing mutators from silently truncating multi-MB state files like `domains.json`.
pub fn try_read_json_object_fresh(
    path: &Path,
    max_bytes: usize,
) -> Result<Map<String, Value>, String> {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(format!("failed to read {}: {e}", path.display())),
    };
    let meta = file
        .metadata()
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    if meta.len() > max_bytes as u64 {
        return Err(format!(
            "{} exceeds {} MiB limit (refusing to truncate)",
            path.display(),
            max_bytes / (1024 * 1024)
        ));
    }
    let reader = BufReader::new(file);
    match serde_json::from_reader::<_, Value>(reader) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err(format!("{} root is not a JSON object", path.display())),
        Err(e) => Err(format!("failed to parse {}: {e}", path.display())),
    }
}

/// Fresh uncached read of any JSON value file (returns `None` if missing or invalid).
pub fn read_json_value_fresh(path: &Path) -> Option<Value> {
    let raw = read_string_bounded(path, MAX_JSON_RW_BYTES)?;
    serde_json::from_str::<Value>(&raw).ok()
}

// ---------- Hardened SSRF Guard ----------

fn is_forbidden_ssrf_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 100 && (64..=127).contains(&b))
        || (a == 198 && (18..=19).contains(&b))
}

fn is_forbidden_ssrf_v6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    let seg = ip.segments();
    // ULA (fc00::/7), link-local (fe80::/10), documentation (2001:db8::/32).
    if (seg[0] & 0xfe00) == 0xfc00
        || (seg[0] & 0xffc0) == 0xfe80
        || (seg[0] == 0x2001 && seg[1] == 0x0db8)
    {
        return true;
    }
    // 1. IPv4-mapped IPv6 (::ffff:0:0/96)
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_forbidden_ssrf_v4(v4);
    }
    let embedded_v4 = Ipv4Addr::new(
        (seg[6] >> 8) as u8,
        (seg[6] & 0xff) as u8,
        (seg[7] >> 8) as u8,
        (seg[7] & 0xff) as u8,
    );
    // 2. IPv4-compatible IPv6 (::/96, excluding :: and ::1 already handled above)
    if seg[0..6] == [0; 6] {
        return is_forbidden_ssrf_v4(embedded_v4);
    }
    // 3. IPv4-translated IPv6 (::ffff:0:0:0/96)
    if seg[0..4] == [0; 4] && seg[4] == 0xffff && seg[5] == 0 {
        return is_forbidden_ssrf_v4(embedded_v4);
    }
    // 4. NAT64 well-known prefix (64:ff9b::/96)
    if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2..6] == [0; 4] {
        return is_forbidden_ssrf_v4(embedded_v4);
    }
    false
}

fn is_forbidden_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_ssrf_v4(v4),
        IpAddr::V6(v6) => is_forbidden_ssrf_v6(v6),
    }
}

fn parse_valid_port(s: &str) -> Result<u16, String> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("invalid URL port: '{s}'"));
    }
    let port = s
        .parse::<u16>()
        .map_err(|_| format!("invalid URL port: '{s}'"))?;
    if port == 0 {
        return Err("URL port must be 1..=65535".to_string());
    }
    Ok(port)
}

fn is_numeric_label(label: &str) -> bool {
    if label.is_empty() {
        return false;
    }
    if label.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    if let Some(hex) = label.strip_prefix("0x") {
        return !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    false
}

struct ParsedExternalUrl {
    normalized: String,
    resolve_host: String,
    port: u16,
}

fn parse_and_validate_external_url(raw: &str) -> Result<ParsedExternalUrl, String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 2048 {
        return Err("URL must be 1..2048 bytes".to_string());
    }
    if s.bytes()
        .any(|b| b <= 0x20 || b == 0x7f || b == b'\\' || b == b'"' || b == b'\'')
        || s.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("URL contains forbidden characters".to_string());
    }
    let s_lower = s.to_ascii_lowercase();
    if s_lower.contains("%00") || s_lower.contains("%0d") || s_lower.contains("%0a") {
        return Err("URL contains encoded control characters".to_string());
    }

    let (default_port, rest) = if let Some(r) = s.strip_prefix("https://") {
        (443u16, r)
    } else if let Some(r) = s.strip_prefix("http://") {
        (80u16, r)
    } else {
        return Err("URL must start with http:// or https://".to_string());
    };

    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.contains('%') {
        return Err("URL authority is empty or contains forbidden characters".to_string());
    }

    if let Some(after_open) = authority.strip_prefix('[') {
        let Some((inside, after_close)) = after_open.split_once(']') else {
            return Err("malformed IPv6 URL host".to_string());
        };
        let port = if after_close.is_empty() {
            default_port
        } else if let Some(p_str) = after_close.strip_prefix(':') {
            parse_valid_port(p_str)?
        } else {
            return Err("malformed IPv6 URL authority".to_string());
        };
        let v6: Ipv6Addr = inside
            .parse()
            .map_err(|_| format!("invalid IPv6 URL host: {inside}"))?;
        if is_forbidden_ssrf_v6(v6) {
            return Err(format!("forbidden private/loopback IP URL: {inside}"));
        }
        return Ok(ParsedExternalUrl {
            normalized: s.to_string(),
            resolve_host: v6.to_string(),
            port,
        });
    }

    if authority.contains('[') || authority.contains(']') {
        return Err("malformed URL authority brackets".to_string());
    }

    let (host_raw, port) = match authority.split_once(':') {
        Some((h, p_str)) => {
            if p_str.contains(':') {
                return Err("malformed URL host/port".to_string());
            }
            (h, parse_valid_port(p_str)?)
        }
        None => (authority, default_port),
    };

    if host_raw.is_empty() || host_raw.ends_with("..") {
        return Err("URL host is empty or malformed".to_string());
    }

    let resolve_host = host_raw.to_ascii_lowercase();
    let host = resolve_host
        .strip_suffix('.')
        .unwrap_or(&resolve_host)
        .to_string();
    if host.is_empty() || host.len() > 253 {
        return Err("URL host is empty or too long".to_string());
    }

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".lan")
        || host.ends_with(".internal")
    {
        return Err(format!("forbidden local/private host: {host}"));
    }

    let labels: Vec<&str> = host.split('.').collect();
    if labels.iter().any(|l| l.is_empty()) {
        return Err(format!("invalid empty DNS label in host: {host}"));
    }

    // Reject any all-numeric host (decimal, octal, hex, short IPv4 like 127.1 or 0177.0.0.1)
    // unless it is a canonical 4-octet public IPv4 address without trailing dot.
    if labels.iter().copied().all(is_numeric_label) {
        if resolve_host.ends_with('.') || labels.len() != 4 {
            return Err(format!("forbidden numeric IP host: {host}"));
        }
        let v4: Ipv4Addr = host
            .parse()
            .map_err(|_| format!("forbidden numeric IP host: {host}"))?;
        if v4.to_string() != host {
            return Err(format!("forbidden non-canonical IP host: {host}"));
        }
        if is_forbidden_ssrf_v4(v4) {
            return Err(format!("forbidden private/loopback IP URL: {host}"));
        }
        return Ok(ParsedExternalUrl {
            normalized: s.to_string(),
            resolve_host: host,
            port,
        });
    }

    // Enforce strict RFC 1035 hostname label syntax.
    for label in &labels {
        if label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(format!("invalid hostname label in URL: {host}"));
        }
    }

    Ok(ParsedExternalUrl {
        normalized: s.to_string(),
        resolve_host,
        port,
    })
}

/// Validate external HTTP/HTTPS URL with strict SSRF protection matching v3 `feeds.lua`/`geoip.lua`.
pub fn validate_external_url(raw: &str) -> Result<String, String> {
    parse_and_validate_external_url(raw).map(|p| p.normalized)
}

async fn resolve_and_pin_url(url: &str) -> Result<(String, u16, IpAddr), String> {
    let parsed = parse_and_validate_external_url(url)?;
    if let Ok(ip) = parsed.resolve_host.parse::<IpAddr>() {
        if is_forbidden_ssrf_ip(ip) {
            return Err(format!(
                "forbidden private/loopback IP URL: {}",
                parsed.resolve_host
            ));
        }
        return Ok((parsed.resolve_host, parsed.port, ip));
    }

    let lookup_fut = tokio::net::lookup_host((parsed.resolve_host.as_str(), parsed.port));
    let addrs = timeout(Duration::from_secs(DNS_TIMEOUT_SECS), lookup_fut)
        .await
        .map_err(|_| format!("DNS resolution timed out for '{}'", parsed.resolve_host))?
        .map_err(|e| format!("DNS resolution failed for '{}': {e}", parsed.resolve_host))?;

    let mut first_valid: Option<IpAddr> = None;
    for sock in addrs {
        let ip = sock.ip();
        if is_forbidden_ssrf_ip(ip) {
            return Err(format!(
                "DNS for '{}' resolved to forbidden IP {ip}",
                parsed.resolve_host
            ));
        }
        if first_valid.is_none() {
            first_valid = Some(ip);
        }
    }
    let Some(pinned) = first_valid else {
        return Err(format!(
            "DNS resolution returned no addresses for '{}'",
            parsed.resolve_host
        ));
    };
    Ok((parsed.resolve_host, parsed.port, pinned))
}

fn curl_resolve_arg(host: &str, port: u16, ip: IpAddr) -> Option<String> {
    // IPv6 literals connect directly to the validated IP without DNS and contain colons
    // that curl's `--resolve host:port:addr` parser cannot disambiguate before `:port:`.
    if host.parse::<Ipv6Addr>().is_ok() {
        return None;
    }
    let ip_s = match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
    };
    Some(format!("{host}:{port}:{ip_s}"))
}

// ---------- Safe Child Path Resolution ----------

fn validate_child_filename(name: &str) -> Result<&OsStr, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 255 {
        return Err("invalid filename length".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err("filename must not contain path separators".to_string());
    }
    let p = Path::new(trimmed);
    let mut comps = p.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(c)), None) => Ok(c),
        _ => Err("invalid relative filename".to_string()),
    }
}

/// Resolve a single filename strictly inside `base_dir`, rejecting path traversal (`..`, `/`, `\`),
/// rejecting symlinks when the candidate already exists, and verifying canonical `base_dir`
/// containment when `base_dir` exists on disk.
pub fn resolve_safe_child_path(base_dir: &Path, name: &str) -> Result<PathBuf, String> {
    let c = validate_child_filename(name)?;
    let candidate = base_dir.join(c);

    if let Ok(meta) = fs::symlink_metadata(&candidate) {
        if meta.file_type().is_symlink() {
            return Err("symlink child path is forbidden".to_string());
        }
        if let Ok(canon_base) = fs::canonicalize(base_dir) {
            let canon_target = fs::canonicalize(&candidate)
                .map_err(|e| format!("canonicalize '{}' failed: {e}", candidate.display()))?;
            if !canon_target.starts_with(&canon_base) {
                return Err("resolved child path escapes base directory".to_string());
            }
        }
    } else if let Ok(canon_base) = fs::canonicalize(base_dir) {
        if !canon_base.join(c).starts_with(&canon_base) {
            return Err("resolved child path escapes base directory".to_string());
        }
    }

    Ok(candidate)
}

/// Resolve an EXISTING single filename strictly inside `base_dir`, rejecting missing files,
/// symlinks, and any canonicalized path escaping `base_dir`.
pub fn resolve_safe_existing_child_path(base_dir: &Path, name: &str) -> Result<PathBuf, String> {
    let c = validate_child_filename(name)?;
    let canon_base = fs::canonicalize(base_dir)
        .map_err(|e| format!("base dir '{}' unavailable: {e}", base_dir.display()))?;
    let candidate = canon_base.join(c);
    let meta = fs::symlink_metadata(&candidate)
        .map_err(|e| format!("child path '{}' not found: {e}", candidate.display()))?;
    if meta.file_type().is_symlink() {
        return Err("symlink child path is forbidden".to_string());
    }
    let canon_target = fs::canonicalize(&candidate)
        .map_err(|e| format!("canonicalize '{}' failed: {e}", candidate.display()))?;
    if !canon_target.starts_with(&canon_base) {
        return Err("resolved child path escapes base directory".to_string());
    }
    Ok(canon_target)
}

// ---------- Bounded tmpfs Audit Log ----------

/// Append a single structured line to `/tmp/zora-events.log` (`0644`, `O_NOFOLLOW`),
/// rotating/trimming when file size exceeds 512 KiB so tmpfs never grows unbounded.
pub fn append_evlog(tmp_dir: &Path, level: &str, source: &str, msg: &str) {
    let path = tmp_dir.join("zora-events.log");
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if meta.file_type().is_symlink() {
            return;
        }
        if meta.len() > EVLOG_MAX_BYTES {
            let _ = fs::remove_file(&path);
        }
    }
    let clean_msg = msg.replace(['\r', '\n', '\t'], " ");
    let line = json!({
        "ts": now_unix_secs(),
        "level": level,
        "source": source,
        "msg": clean_msg,
    })
    .to_string();
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    opts.custom_flags(libc::O_NOFOLLOW).mode(0o644);
    if let Ok(mut f) = opts.open(&path) {
        let _ = writeln!(f, "{line}");
    }
}

// ---------- Bounded Subprocess & HTTP Helpers ----------

/// Execute an external command with strict timeout; returns `(exit_code, stdout, stderr)`.
pub async fn run_cmd_bounded(
    prog: &str,
    args: &[&str],
    timeout_secs: u64,
) -> Result<(i32, String, String), String> {
    let fut = Command::new(prog).args(args).kill_on_drop(true).output();
    match timeout(Duration::from_secs(timeout_secs.max(1)), fut).await {
        Ok(Ok(out)) => Ok((
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )),
        Ok(Err(e)) => Err(format!("exec '{prog}' failed: {e}")),
        Err(_) => Err(format!("exec '{prog}' timed out after {timeout_secs}s")),
    }
}

fn parse_http_headers(raw: &str) -> Result<(u16, Option<String>), String> {
    let mut last_status: Option<u16> = None;
    let mut last_location: Option<String> = None;
    for raw_line in raw.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.starts_with("HTTP/") {
            let status = line
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse::<u16>().ok());
            if let Some(code) = status {
                last_status = Some(code);
                last_location = None;
            }
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("location") {
                let loc = value.trim();
                if !loc.is_empty() {
                    last_location = Some(loc.to_string());
                }
            }
        }
    }
    let code = last_status.ok_or_else(|| "missing HTTP status line in response".to_string())?;
    Ok((code, last_location))
}

fn normalize_url_path(path: &str) -> String {
    let trailing_slash = path.ends_with('/') || path.ends_with("/.") || path.ends_with("/..");
    let mut segs: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                segs.pop();
            }
            other => segs.push(other),
        }
    }
    let mut out = String::from("/");
    out.push_str(&segs.join("/"));
    if trailing_slash && !out.ends_with('/') {
        out.push('/');
    }
    out
}

fn resolve_redirect_url(base_url: &str, location: &str) -> Result<String, String> {
    let loc = location.trim();
    if loc.is_empty() {
        return Err("redirect missing Location target".to_string());
    }
    if loc.starts_with("http://") || loc.starts_with("https://") {
        return Ok(loc.to_string());
    }
    let (scheme, rest) = if let Some(r) = base_url.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = base_url.strip_prefix("http://") {
        ("http", r)
    } else {
        return Err("invalid base URL scheme for redirect".to_string());
    };
    let split_idx = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..split_idx];
    let tail = &rest[split_idx..];
    let origin = format!("{scheme}://{authority}");

    if loc.starts_with("//") {
        return Ok(format!("{scheme}:{loc}"));
    }
    if loc.starts_with('/') {
        return Ok(format!("{origin}{loc}"));
    }
    if loc
        .split(['/', '?', '#'])
        .next()
        .is_some_and(|first_seg| first_seg.contains(':'))
    {
        // Preserve non-http(s) scheme so `validate_external_url` rejects it explicitly.
        return Ok(loc.to_string());
    }
    if loc.starts_with('?') {
        let base_path = tail.split(['?', '#']).next().unwrap_or("");
        let base_path = if base_path.is_empty() { "/" } else { base_path };
        return Ok(format!("{origin}{base_path}{loc}"));
    }
    if loc.starts_with('#') {
        let without_frag = base_url.split('#').next().unwrap_or(base_url);
        return Ok(format!("{without_frag}{loc}"));
    }
    let base_path = tail.split(['?', '#']).next().unwrap_or("/");
    let dir = match base_path.rfind('/') {
        Some(idx) => &base_path[..=idx],
        None => "/",
    };
    let suffix_idx = loc.find(['?', '#']).unwrap_or(loc.len());
    let loc_path = &loc[..suffix_idx];
    let loc_suffix = &loc[suffix_idx..];
    let merged = normalize_url_path(&format!("{dir}{loc_path}"));
    Ok(format!("{origin}{merged}{loc_suffix}"))
}

/// Bounded HTTP/HTTPS GET download using OpenWrt's system `curl` with DNS pinning (`--resolve`),
/// manual SSRF-validated redirect handling (no `-L`), and chunked streaming cap enforcement.
pub async fn http_download_to_file(
    url: &str,
    dest: &Path,
    max_bytes: u64,
    timeout_secs: u64,
) -> Result<u64, String> {
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("failed to create dir '{}': {e}", parent.display()))?;

    let deadline = Instant::now() + Duration::from_secs(timeout_secs.max(2).saturating_add(5));
    let max_s = max_bytes.to_string();
    let mut current_url = url.to_string();

    for hop in 0..=MAX_REDIRECTS {
        let safe_url = validate_external_url(&current_url)?;
        let (host, port, pinned_ip) = resolve_and_pin_url(&safe_url).await?;
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or_else(|| format!("download timed out after {timeout_secs}s"))?;
        let max_time_s = remaining.as_secs().max(1).to_string();

        let seq = next_tmp_seq();
        let pid = std::process::id();
        let hdr_tmp = parent.join(format!(".zora-dl-hdr.{pid}.{seq}"));
        let body_tmp = parent.join(format!(".zora-dl-body.{pid}.{seq}"));

        // Pre-create private temp files with create_new(true) to eliminate symlink races.
        let mut hdr_opts = OpenOptions::new();
        hdr_opts.write(true).create_new(true);
        #[cfg(unix)]
        hdr_opts.mode(0o600);
        hdr_opts
            .open(&hdr_tmp)
            .map_err(|e| format!("create temp header file failed: {e}"))?;

        let mut body_opts = OpenOptions::new();
        body_opts.write(true).create_new(true);
        #[cfg(unix)]
        body_opts.mode(0o600);
        let std_body_file = match body_opts.open(&body_tmp) {
            Ok(f) => f,
            Err(e) => {
                let _ = fs::remove_file(&hdr_tmp);
                return Err(format!("create temp body file failed: {e}"));
            }
        };

        let hdr_tmp_s = hdr_tmp.to_string_lossy().into_owned();
        let resolve_arg = curl_resolve_arg(&host, port, pinned_ip);

        let mut cmd = Command::new("curl");
        cmd.args([
            "-sS",
            "-g",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
            "--connect-timeout",
            "10",
            "--max-time",
            &max_time_s,
            "--max-filesize",
            &max_s,
            "-D",
            &hdr_tmp_s,
        ]);
        if let Some(ref res_arg) = resolve_arg {
            cmd.args(["--resolve", res_arg]);
        }
        cmd.args(["--", &safe_url])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = fs::remove_file(&hdr_tmp);
                let _ = fs::remove_file(&body_tmp);
                return Err(format!("exec 'curl' failed: {e}"));
            }
        };

        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = fs::remove_file(&hdr_tmp);
            let _ = fs::remove_file(&body_tmp);
            return Err("failed to capture curl stdout".to_string());
        };
        let stderr_opt = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            if let Some(err) = stderr_opt {
                let _ = err.take(8192).read_to_end(&mut buf).await;
            }
            String::from_utf8_lossy(&buf).into_owned()
        });

        let stream_res = timeout(remaining, async {
            let mut limited = stdout.take(max_bytes.saturating_add(1));
            let mut out_file = tokio::fs::File::from_std(std_body_file);
            let mut buf = [0u8; 16 * 1024];
            let mut total: u64 = 0;
            loop {
                let n = limited
                    .read(&mut buf)
                    .await
                    .map_err(|e| format!("read curl stream failed: {e}"))?;
                if n == 0 {
                    break;
                }
                total = total.saturating_add(n as u64);
                if total > max_bytes {
                    return Err(format!(
                        "downloaded stream exceeds limit {max_bytes} bytes"
                    ));
                }
                out_file
                    .write_all(&buf[..n])
                    .await
                    .map_err(|e| format!("write download temp failed: {e}"))?;
            }
            out_file
                .flush()
                .await
                .map_err(|e| format!("flush download temp failed: {e}"))?;
            out_file
                .sync_all()
                .await
                .map_err(|e| format!("fsync download temp failed: {e}"))?;
            Ok(total)
        })
        .await;

        let total_bytes = match stream_res {
            Ok(Ok(n)) => n,
            Ok(Err(e)) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                let _ = fs::remove_file(&hdr_tmp);
                let _ = fs::remove_file(&body_tmp);
                let _ = fs::remove_file(dest);
                return Err(e);
            }
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                let _ = fs::remove_file(&hdr_tmp);
                let _ = fs::remove_file(&body_tmp);
                let _ = fs::remove_file(dest);
                return Err(format!("download timed out after {timeout_secs}s"));
            }
        };

        let wait_rem = deadline
            .checked_duration_since(Instant::now())
            .unwrap_or_else(|| Duration::from_secs(1));
        let exit_status = match timeout(wait_rem, child.wait()).await {
            Ok(Ok(st)) => st,
            Ok(Err(e)) => {
                stderr_task.abort();
                let _ = fs::remove_file(&hdr_tmp);
                let _ = fs::remove_file(&body_tmp);
                let _ = fs::remove_file(dest);
                return Err(format!("wait for curl failed: {e}"));
            }
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                stderr_task.abort();
                let _ = fs::remove_file(&hdr_tmp);
                let _ = fs::remove_file(&body_tmp);
                let _ = fs::remove_file(dest);
                return Err(format!("download timed out after {timeout_secs}s"));
            }
        };

        let err_str = stderr_task.await.unwrap_or_default();
        let hdr_raw = fs::read_to_string(&hdr_tmp).unwrap_or_default();
        let _ = fs::remove_file(&hdr_tmp);

        if !exit_status.success() {
            let code = exit_status.code().unwrap_or(-1);
            let _ = fs::remove_file(&body_tmp);
            let _ = fs::remove_file(dest);
            return Err(format!("download failed (curl rc={code}): {}", err_str.trim()));
        }

        let (http_status, location) = match parse_http_headers(&hdr_raw) {
            Ok(parsed) => parsed,
            Err(e) => {
                let _ = fs::remove_file(&body_tmp);
                let _ = fs::remove_file(dest);
                return Err(e);
            }
        };

        if matches!(http_status, 301 | 302 | 303 | 307 | 308) {
            let _ = fs::remove_file(&body_tmp);
            if hop == MAX_REDIRECTS {
                let _ = fs::remove_file(dest);
                return Err(format!("too many redirects (>{MAX_REDIRECTS})"));
            }
            let Some(loc) = location else {
                let _ = fs::remove_file(dest);
                return Err(format!("redirect {http_status} missing Location header"));
            };
            current_url = resolve_redirect_url(&safe_url, &loc)?;
            continue;
        }

        if !(200..300).contains(&http_status) {
            let _ = fs::remove_file(&body_tmp);
            let _ = fs::remove_file(dest);
            return Err(format!("download failed (HTTP {http_status})"));
        }

        if total_bytes > max_bytes {
            let _ = fs::remove_file(&body_tmp);
            let _ = fs::remove_file(dest);
            return Err(format!(
                "downloaded file {total_bytes} exceeds limit {max_bytes}"
            ));
        }

        if let Err(e) = fs::rename(&body_tmp, dest) {
            let _ = fs::remove_file(&body_tmp);
            let _ = fs::remove_file(dest);
            return Err(format!(
                "rename '{}' -> '{}' failed: {e}",
                body_tmp.display(),
                dest.display()
            ));
        }

        return Ok(total_bytes);
    }

    Err(format!("too many redirects (>{MAX_REDIRECTS})"))
}

/// Bounded HTTP/HTTPS POST JSON helper (for Bark / Telegram / Webhook alerts)
/// with DNS pinning (`--resolve`) and strict protocol restriction.
pub async fn http_post_json(
    url: &str,
    body: &Value,
    timeout_secs: u64,
) -> Result<(u16, String), String> {
    let safe_url = validate_external_url(url)?;
    let (host, port, pinned_ip) = resolve_and_pin_url(&safe_url).await?;
    let payload = serde_json::to_string(body).map_err(|e| format!("json encode failed: {e}"))?;
    let t_s = timeout_secs.max(2).to_string();
    let resolve_arg = curl_resolve_arg(&host, port, pinned_ip);

    let mut args: Vec<&str> = vec![
        "-sS",
        "-g",
        "--proto",
        "=http,https",
        "--proto-redir",
        "=http,https",
        "--max-redirs",
        "0",
        "--connect-timeout",
        "8",
        "--max-time",
        &t_s,
        "-H",
        "Content-Type: application/json",
        "-X",
        "POST",
        "-d",
        &payload,
        "-w",
        "\n%{http_code}",
    ];
    if let Some(ref res_arg) = resolve_arg {
        args.push("--resolve");
        args.push(res_arg);
    }
    args.push("--");
    args.push(&safe_url);

    let (code, out, err) =
        run_cmd_bounded("curl", &args, timeout_secs.saturating_add(5)).await?;
    if code != 0 {
        return Err(format!("HTTP POST failed (curl rc={code}): {}", err.trim()));
    }
    let (resp_body, status_str) = match out.rsplit_once('\n') {
        Some((b, s)) => (b.to_string(), s.trim()),
        None => (String::new(), out.trim()),
    };
    let status = status_str.parse::<u16>().unwrap_or(0);
    Ok((status, resp_body))
}

// ---------- IP / CIDR Interval Coalescing ----------

/// Parse an IPv4 address or CIDR (`1..=32`) into an inclusive `(start, end)` `u32` range.
/// Rejects invalid syntax and `/0` so a malformed rule never becomes a catch-all block.
pub fn parse_v4_cidr_range(raw: &str) -> Option<(u32, u32)> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 43 || s.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return None;
    }
    let (ip, prefix) = match s.split_once('/') {
        Some((a, p)) => {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let plen: u8 = p.parse().ok()?;
            if plen == 0 || plen > 32 {
                return None;
            }
            (a.parse::<Ipv4Addr>().ok()?, plen)
        }
        None => (s.parse::<Ipv4Addr>().ok()?, 32),
    };
    let mask = v4_prefix_mask(prefix);
    let start = u32::from(ip) & mask;
    let end = start | !mask;
    Some((start, end))
}

/// Parse an IPv6 address or CIDR (`1..=128`) into an inclusive `(start, end)` `u128` range.
/// Rejects invalid syntax and `/0` so a malformed rule never becomes a catch-all block.
pub fn parse_v6_cidr_range(raw: &str) -> Option<(u128, u128)> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 43 || s.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return None;
    }
    let (ip, prefix) = match s.split_once('/') {
        Some((a, p)) => {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let plen: u8 = p.parse().ok()?;
            if plen == 0 || plen > 128 {
                return None;
            }
            (a.parse::<Ipv6Addr>().ok()?, plen)
        }
        None => (s.parse::<Ipv6Addr>().ok()?, 128),
    };
    let mask = v6_prefix_mask(prefix);
    let start = u128::from(ip) & mask;
    let end = start | !mask;
    Some((start, end))
}

/// Sort, merge overlapping/adjacent IPv4 ranges, and decompose into minimal exact CIDRs.
/// Single-host entries omit `/32` to match nftables formatting conventions in this repo.
pub fn coalesce_v4_ranges(mut ranges: Vec<(u32, u32)>) -> Vec<String> {
    if ranges.is_empty() {
        return Vec::new();
    }
    ranges.sort_unstable();
    let mut merged: Vec<(u32, u32)> = Vec::with_capacity(ranges.len());
    for (s, e) in ranges {
        if s > e {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if s <= last.1.saturating_add(1) {
                if e > last.1 {
                    last.1 = e;
                }
                continue;
            }
        }
        merged.push((s, e));
    }

    let mut out: Vec<String> = Vec::with_capacity(merged.len());
    for (mut cur, end) in merged {
        while cur <= end {
            let tz = cur.trailing_zeros();
            let rem = end - cur;
            let max_size_bits = if rem == u32::MAX {
                32
            } else {
                31 - (rem + 1).leading_zeros()
            };
            let bits = tz.min(max_size_bits);
            let prefix = (32 - bits) as u8;
            let ip = Ipv4Addr::from(cur);
            if prefix == 32 {
                out.push(ip.to_string());
            } else {
                out.push(format!("{ip}/{prefix}"));
            }
            if bits == 32 {
                break;
            }
            match cur.checked_add(1u32 << bits) {
                Some(next) => cur = next,
                None => break,
            }
        }
    }
    out
}

/// Sort, merge overlapping/adjacent IPv6 ranges, and decompose into minimal exact CIDRs.
/// Single-host entries omit `/128` to match nftables formatting conventions in this repo.
pub fn coalesce_v6_ranges(mut ranges: Vec<(u128, u128)>) -> Vec<String> {
    if ranges.is_empty() {
        return Vec::new();
    }
    ranges.sort_unstable();
    let mut merged: Vec<(u128, u128)> = Vec::with_capacity(ranges.len());
    for (s, e) in ranges {
        if s > e {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if s <= last.1.saturating_add(1) {
                if e > last.1 {
                    last.1 = e;
                }
                continue;
            }
        }
        merged.push((s, e));
    }

    let mut out: Vec<String> = Vec::with_capacity(merged.len());
    for (mut cur, end) in merged {
        while cur <= end {
            let tz = cur.trailing_zeros();
            let rem = end - cur;
            let max_size_bits = if rem == u128::MAX {
                128
            } else {
                127 - (rem + 1).leading_zeros()
            };
            let bits = tz.min(max_size_bits);
            let prefix = (128 - bits) as u8;
            let ip = Ipv6Addr::from(cur);
            if prefix == 128 {
                out.push(ip.to_string());
            } else {
                out.push(format!("{ip}/{prefix}"));
            }
            if bits == 128 {
                break;
            }
            match cur.checked_add(1u128 << bits) {
                Some(next) => cur = next,
                None => break,
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parsed_cidr_overlaps_and_load_trusted_proxies() {
        let host_v4 = ParsedCidr::parse("192.168.1.2").unwrap();
        let net_v4 = ParsedCidr::parse("192.168.1.0/24").unwrap();
        let any_v4 = ParsedCidr::parse("0.0.0.0/0").unwrap();
        let other_v4 = ParsedCidr::parse("10.0.0.1").unwrap();
        assert!(host_v4.overlaps(&net_v4));
        assert!(net_v4.overlaps(&host_v4));
        assert!(host_v4.overlaps(&any_v4));
        assert!(any_v4.overlaps(&host_v4));
        assert!(!host_v4.overlaps(&other_v4));

        let host_v6 = ParsedCidr::parse("2001:db8::1").unwrap();
        let net_v6 = ParsedCidr::parse("2001:db8::/32").unwrap();
        let any_v6 = ParsedCidr::parse("::/0").unwrap();
        let other_v6 = ParsedCidr::parse("2001:db9::1").unwrap();
        assert!(host_v6.overlaps(&net_v6));
        assert!(net_v6.overlaps(&host_v6));
        assert!(host_v6.overlaps(&any_v6));
        assert!(!host_v6.overlaps(&other_v6));
        assert!(!host_v4.overlaps(&host_v6));

        // IPv4-mapped IPv6 normalizes to V4 and overlaps IPv4 CIDRs seamlessly.
        let mapped_v4 = ParsedCidr::parse("::ffff:192.168.1.2").unwrap();
        assert_eq!(mapped_v4, host_v4);
        assert!(mapped_v4.overlaps(&net_v4));
        assert!(net_v4.overlaps(&mapped_v4));
        let mapped_cidr = ParsedCidr::parse("::ffff:192.168.1.0/120").unwrap();
        assert_eq!(mapped_cidr, net_v4);

        // load_trusted_proxy_cidrs handles bool, number 1, string "1"/"true", object notes, and enabled:false.
        let dir = std::env::temp_dir().join(format!(
            "zora-write-util-proxies-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("trusted_proxies.json");
        write_json_atomic(
            &p,
            &json!({
                "192.168.1.2": true,
                "10.0.0.0/24": 1,
                "172.16.0.5": "1",
                "198.51.100.10": {"note": "lucky"},
                "203.0.113.9": {"enabled": false},
                "192.0.2.1": false,
                "2001:db8::/32": "TRUE"
            }),
            0o644,
        )
        .unwrap();

        let proxies = load_trusted_proxy_cidrs(&p);
        assert!(is_trusted_proxy_target("192.168.1.2", &proxies));
        assert!(is_trusted_proxy_target("192.168.1.0/24", &proxies));
        assert!(is_trusted_proxy_target("::ffff:192.168.1.2", &proxies));
        assert!(is_trusted_proxy_target("10.0.0.42", &proxies));
        assert!(is_trusted_proxy_target("172.16.0.5", &proxies));
        assert!(is_trusted_proxy_target("198.51.100.10", &proxies));
        assert!(is_trusted_proxy_target("2001:db8::99", &proxies));
        assert!(!is_trusted_proxy_target("203.0.113.9", &proxies));
        assert!(!is_trusted_proxy_target("192.0.2.1", &proxies));
        assert!(!is_trusted_proxy_target("8.8.8.8", &proxies));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_validate_external_url_ssrf_blocks_private_and_local() {
        assert!(validate_external_url("https://raw.githubusercontent.com/a/b.txt").is_ok());
        assert!(validate_external_url("http://example.com:8080/list.txt").is_ok());
        assert!(validate_external_url("https://1.1.1.1/dns-query").is_ok());
        assert!(validate_external_url("https://[2606:4700:4700::1111]/").is_ok());
        for bad in [
            "",
            "file:///etc/passwd",
            "ftp://example.com/a",
            "http://127.0.0.1/a",
            "http://localhost/a",
            "http://192.168.1.5:9530/api",
            "http://10.0.0.1/x",
            "http://172.16.0.1/x",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/x",
            "http://[fe80::1]/x",
            "http://[fc00::1]/x",
            "http://[2001:db8::1]/x",
            "http://2130706433/",
            "http://0x7f000001/",
            "http://0177.0.0.1/",
            "http://127.1/",
            "http://10.1/",
            "http://127.0x0.0.1/",
            "http://[::1%25lo]/",
            "http://[::127.0.0.1]/",
            "http://[64:ff9b::127.0.0.1]/",
            "http://[::ffff:0:127.0.0.1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://evil.com\\foo",
            "http://user:pass@example.com/",
            "https://router.lan/test",
            "https://svc.internal/test",
            "https://example.com/a b",
            "https://-bad.example.com/",
            "https://bad-.example.com/",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected SSRF rejection for '{bad}'"
            );
        }
    }

    #[test]
    fn test_resolve_safe_child_path_blocks_traversal() {
        let base = Path::new("/etc/zora/uploads");
        assert_eq!(
            resolve_safe_child_path(base, "my-feed.txt").unwrap(),
            PathBuf::from("/etc/zora/uploads/my-feed.txt")
        );
        for bad in ["", "..", ".", "../passwd", "a/b", "a\\b", "x\0y"] {
            assert!(resolve_safe_child_path(base, bad).is_err(), "must reject '{bad}'");
        }
    }

    #[cfg(unix)]
    #[test]
    fn test_resolve_safe_existing_child_path_rejects_symlinks() {
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join(format!(
            "zora-write-util-symlink-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let real_file = dir.join("ok.txt");
        write_text_atomic(&real_file, "hello\n", 0o644).unwrap();
        let resolved = resolve_safe_existing_child_path(&dir, "ok.txt").unwrap();
        assert_eq!(resolved, fs::canonicalize(&real_file).unwrap());

        let evil_link = dir.join("passwd_link");
        symlink("/etc/passwd", &evil_link).unwrap();
        assert!(resolve_safe_existing_child_path(&dir, "passwd_link").is_err());
        assert!(resolve_safe_child_path(&dir, "passwd_link").is_err());
        assert!(resolve_safe_existing_child_path(&dir, "missing.txt").is_err());

        // append_evlog must not follow a symlink at zora-events.log.
        let target_file = dir.join("protected.txt");
        write_text_atomic(&target_file, "unchanged\n", 0o600).unwrap();
        symlink(&target_file, dir.join("zora-events.log")).unwrap();
        append_evlog(&dir, "warn", "test", "should-not-follow");
        assert_eq!(fs::read_to_string(&target_file).unwrap(), "unchanged\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_json_and_text_roundtrip_normalizes_crlf() {
        let dir = std::env::temp_dir().join(format!("zora-write-util-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let p_txt = dir.join("a.txt");
        write_text_atomic(&p_txt, "line1\r\nline2\r\n", 0o644).unwrap();
        let raw = fs::read_to_string(&p_txt).unwrap();
        assert_eq!(raw, "line1\nline2\n");
        #[cfg(unix)]
        {
            let mode = fs::metadata(&p_txt).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o644);
        }

        let p_json = dir.join("b.json");
        write_json_atomic(&p_json, &json!({"ok": true, "n": 42}), 0o600).unwrap();
        #[cfg(unix)]
        {
            let mode_j = fs::metadata(&p_json).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode_j, 0o600);
        }
        let read_back = read_json_object_fresh(&p_json);
        assert_eq!(read_back.get("n"), Some(&json!(42)));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_redirect_url_and_header_parsing() {
        let hdr = "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 302 Found\r\nLocation: ../next/list.txt?v=2\r\n\r\n";
        let (code, loc) = parse_http_headers(hdr).unwrap();
        assert_eq!(code, 302);
        assert_eq!(loc.as_deref(), Some("../next/list.txt?v=2"));

        assert_eq!(
            resolve_redirect_url("https://example.com/a/b/feed.txt", "../next/list.txt?v=2")
                .unwrap(),
            "https://example.com/a/next/list.txt?v=2"
        );
        assert_eq!(
            resolve_redirect_url("https://example.com/a/b", "/root/file").unwrap(),
            "https://example.com/root/file"
        );
        assert_eq!(
            resolve_redirect_url("https://example.com/a", "//cdn.example.com/x").unwrap(),
            "https://cdn.example.com/x"
        );
    }

    #[test]
    fn test_coalesce_v4_and_v6_cidrs() {
        // Exact dup + containment + overlapping + adjacent merge + non-adjacent separation
        let v4_inputs = [
            "198.51.100.4",
            "198.51.100.4",
            "198.51.100.0/24",
            "198.51.100.128/25",
            "203.0.113.0/25",
            "203.0.113.128/25",
            "203.0.113.200",
            "192.0.2.1",
            "192.0.2.3",
            "192.0.2.10/32",
            "192.0.2.11",
            "0.0.0.0/0",
            "255.255.255.254",
            "255.255.255.255",
            "invalid",
        ];
        let v4_ranges: Vec<(u32, u32)> = v4_inputs
            .iter()
            .filter_map(|s| parse_v4_cidr_range(s))
            .collect();
        let eff_v4 = coalesce_v4_ranges(v4_ranges);
        assert_eq!(
            eff_v4,
            vec![
                "192.0.2.1",
                "192.0.2.3",
                "192.0.2.10/31",
                "198.51.100.0/24",
                "203.0.113.0/24",
                "255.255.255.254/31",
            ]
        );

        // Full IPv4 range formed by two adjacent /1s does not overflow
        let full_v4 = coalesce_v4_ranges(vec![
            parse_v4_cidr_range("0.0.0.0/1").unwrap(),
            parse_v4_cidr_range("128.0.0.0/1").unwrap(),
        ]);
        assert_eq!(full_v4, vec!["0.0.0.0/0"]);

        // IPv6 containment + adjacent merge + non-adjacent separation
        let v6_inputs = [
            "2001:db8::1",
            "2001:db8::1/128",
            "2001:db8::/64",
            "2001:db8:0:1::/64",
            "2001:db8:0:3::/64",
            "::/0",
            "bad::ip::1",
        ];
        let v6_ranges: Vec<(u128, u128)> = v6_inputs
            .iter()
            .filter_map(|s| parse_v6_cidr_range(s))
            .collect();
        let eff_v6 = coalesce_v6_ranges(v6_ranges);
        assert_eq!(
            eff_v6,
            vec!["2001:db8::/63", "2001:db8:0:3::/64"]
        );
    }

    #[test]
    fn test_try_read_json_object_fresh_handles_missing_corrupt_and_oversized() {
        let dir = std::env::temp_dir().join(format!(
            "zora-write-util-try-read-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Missing file -> Ok(empty map)
        let missing = dir.join("missing.json");
        let empty = try_read_json_object_fresh(&missing, MAX_DOMAINS_JSON_RW_BYTES).unwrap();
        assert!(empty.is_empty());

        // Valid JSON object within limit -> Ok(map)
        let valid = dir.join("valid.json");
        write_json_atomic(
            &valid,
            &json!({"enabled": true, "names": {"a.com": "1"}}),
            0o644,
        )
        .unwrap();
        let map = try_read_json_object_fresh(&valid, MAX_DOMAINS_JSON_RW_BYTES).unwrap();
        assert_eq!(map.get("enabled"), Some(&json!(true)));

        // Corrupt JSON -> Err
        let corrupt = dir.join("corrupt.json");
        write_text_atomic(&corrupt, "{not valid json", 0o644).unwrap();
        let err_corrupt =
            try_read_json_object_fresh(&corrupt, MAX_DOMAINS_JSON_RW_BYTES).unwrap_err();
        assert!(
            err_corrupt.contains("failed to parse"),
            "unexpected: {err_corrupt}"
        );

        // Non-object JSON root -> Err
        let array_root = dir.join("array.json");
        write_text_atomic(&array_root, "[1, 2, 3]\n", 0o644).unwrap();
        let err_root =
            try_read_json_object_fresh(&array_root, MAX_DOMAINS_JSON_RW_BYTES).unwrap_err();
        assert!(
            err_root.contains("not a JSON object"),
            "unexpected: {err_root}"
        );

        // File exceeding max_bytes -> Err
        let oversized = dir.join("oversized.json");
        write_text_atomic(
            &oversized,
            r#"{"k":"0123456789abcdef0123456789abcdef"}"#,
            0o644,
        )
        .unwrap();
        let err_big = try_read_json_object_fresh(&oversized, 16).unwrap_err();
        assert!(
            err_big.contains("exceeds") && err_big.contains("refusing to truncate"),
            "unexpected: {err_big}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_state_file_lock_serializes_concurrent_rmw_and_ssrf_blocks_fake_ip() {
        // RFC 2544 198.18.0.0/15 Fake-IP range must be rejected by SSRF guard.
        assert!(validate_external_url("http://198.18.0.1/feed.txt").is_err());
        assert!(validate_external_url("https://198.19.255.254/list").is_err());
        assert!(validate_external_url("https://198.20.0.1/list").is_ok());

        let s1 = next_tmp_seq();
        let s2 = next_tmp_seq();
        assert!(s2 > s1);

        let dir = std::env::temp_dir().join(format!(
            "zora-write-util-lock-{}-{}",
            std::process::id(),
            next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("state.json");
        let p_other = dir.join("other.json");
        assert!(Arc::ptr_eq(&state_file_lock(&p), &state_file_lock(&p)));
        assert!(!Arc::ptr_eq(&state_file_lock(&p), &state_file_lock(&p_other)));

        let mut handles = Vec::new();
        for i in 0..16usize {
            let path = p.clone();
            handles.push(tokio::spawn(async move {
                let lock = state_file_lock(&path);
                let _guard = lock.lock().await;
                let mut doc = read_json_object_fresh(&path);
                doc.insert(format!("k{i}"), json!(i));
                write_json_atomic(&path, &Value::Object(doc), 0o644).unwrap();
            }));
        }
        for h in handles {
            h.await.unwrap();
        }
        let final_doc = read_json_object_fresh(&p);
        assert_eq!(final_doc.len(), 16, "concurrent locked RMW must lose zero keys");

        let _ = fs::remove_dir_all(&dir);
    }
}
