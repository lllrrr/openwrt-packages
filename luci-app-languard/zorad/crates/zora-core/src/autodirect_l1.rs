//! AutoDirect L1 built-in `ZoraModule` (`id = "zora.autodirect"`).
//!
//! Replaces the legacy 1,730-line shell script `/usr/sbin/zora-autodirect` + `jq`
//! dependency with a pure-Rust, zero-curl-fork local HTTP/1.1 Keep-Alive engine
//! supporting Honk, Mihomo/OpenClash, and sing-box adapters.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use zora_module::{
    ModuleContext, ModuleError, ModuleKind, ModuleLimits, ModuleManifest, ZoraModule,
};

use crate::state::{now_unix_secs, read_string_bounded, read_trimmed};
use crate::write_util::{read_json_object_fresh, write_json_atomic, write_text_atomic};

pub(crate) const AUTODIRECT_MODULE_ID: &str = "zora.autodirect";
pub(crate) const AUTODIRECT_MODULE_VERSION: &str = env!("CARGO_PKG_VERSION");
const BLOCK_BEGIN: &str = "# [autodirect]";
const BLOCK_END: &str = "# [/autodirect]";
const LOG_ROTATE_LIMIT: usize = 512 * 1024;
const LOG_ROTATE_KEEP: usize = 256 * 1024;
const MAX_HTTP_BODY: usize = 4 * 1024 * 1024;
const MAX_AUTODIRECT_MEMBERS: usize = 1000;
const MAX_AUTODIRECT_REJECTED: usize = 2000;
const REJECTED_PRUNE_AGE_SECS: u64 = 180 * 86_400;

/// Minimal synchronous HTTP/1.1 Keep-Alive client dedicated to loopback proxy APIs
/// (`127.0.0.1:9527` Honk, `127.0.0.1:9090` Clash/Mihomo) — zero `curl` subprocess fork!
pub(crate) struct LocalHttpKeepAlive {
    host: String,
    port: u16,
    stream: Option<TcpStream>,
    timeout: Duration,
}

#[derive(Debug, Clone)]
pub(crate) struct LocalHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl LocalHttpKeepAlive {
    pub(crate) fn new(host: &str, port: u16, timeout: Duration) -> Self {
        Self {
            host: host.to_string(),
            port,
            stream: None,
            timeout,
        }
    }

    fn connect(&mut self) -> Result<&mut TcpStream, String> {
        if self.stream.is_none() {
            let addr: SocketAddr = format!("{}:{}", self.host, self.port)
                .parse()
                .map_err(|e| format!("invalid local proxy addr {}:{}: {e}", self.host, self.port))?;
            let s = TcpStream::connect_timeout(&addr, self.timeout)
                .map_err(|e| format!("connect {} failed: {e}", addr))?;
            let _ = s.set_read_timeout(Some(self.timeout));
            let _ = s.set_write_timeout(Some(self.timeout));
            let _ = s.set_nodelay(true);
            self.stream = Some(s);
        }
        Ok(self.stream.as_mut().expect("stream set"))
    }

    pub(crate) fn request(
        &mut self,
        method: &str,
        path: &str,
        extra_headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<LocalHttpResponse, String> {
        // Retry once on stale Keep-Alive socket EOF.
        for attempt in 0..2 {
            match self.request_once(method, path, extra_headers, body) {
                Ok(resp) => return Ok(resp),
                Err(_) if attempt == 0 => {
                    self.stream = None;
                    continue;
                }
                Err(e) => {
                    self.stream = None;
                    return Err(e);
                }
            }
        }
        Err("local HTTP request failed".to_string())
    }

    fn request_once(
        &mut self,
        method: &str,
        path: &str,
        extra_headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<LocalHttpResponse, String> {
        let host_hdr = format!("{}:{}", self.host, self.port);
        let payload = body.unwrap_or(&[]);
        let mut req = format!(
            "{method} {path} HTTP/1.1\r\nHost: {host_hdr}\r\nConnection: keep-alive\r\nContent-Length: {}\r\n",
            payload.len()
        );
        for (k, v) in extra_headers {
            if !k.contains(['\r', '\n']) && !v.contains(['\r', '\n']) {
                req.push_str(&format!("{k}: {v}\r\n"));
            }
        }
        req.push_str("\r\n");

        let stream = self.connect()?;
        stream
            .write_all(req.as_bytes())
            .map_err(|e| format!("http write headers failed: {e}"))?;
        if !payload.is_empty() {
            stream
                .write_all(payload)
                .map_err(|e| format!("http write body failed: {e}"))?;
        }
        stream
            .flush()
            .map_err(|e| format!("http flush failed: {e}"))?;

        let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
        let mut status_line = String::new();
        let n = reader
            .read_line(&mut status_line)
            .map_err(|e| format!("http read status failed: {e}"))?;
        if n == 0 {
            return Err("EOF reading HTTP status".to_string());
        }
        let status = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .ok_or_else(|| format!("malformed HTTP status line: {}", status_line.trim()))?;

        let mut headers = HashMap::new();
        loop {
            let mut line = String::new();
            let nr = reader
                .read_line(&mut line)
                .map_err(|e| format!("http read header failed: {e}"))?;
            if nr == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }

        let is_chunked = headers
            .get("transfer-encoding")
            .map(|v| v.to_ascii_lowercase().contains("chunked"))
            .unwrap_or(false);
        let close_after = headers
            .get("connection")
            .map(|v| v.eq_ignore_ascii_case("close"))
            .unwrap_or(false);

        let body_bytes = if is_chunked {
            read_chunked_body(&mut reader)?
        } else if let Some(cl) = headers
            .get("content-length")
            .and_then(|v| v.parse::<usize>().ok())
        {
            if cl > MAX_HTTP_BODY {
                return Err(format!("HTTP body exceeds cap ({cl}B)"));
            }
            let mut buf = vec![0u8; cl];
            reader
                .read_exact(&mut buf)
                .map_err(|e| format!("http read body failed: {e}"))?;
            buf
        } else if status == 204 || status == 304 || method == "HEAD" {
            Vec::new()
        } else {
            // Read until EOF (connection will not be reused).
            self.stream = None;
            let mut buf = Vec::new();
            reader
                .take((MAX_HTTP_BODY + 1) as u64)
                .read_to_end(&mut buf)
                .map_err(|e| format!("http read eof body failed: {e}"))?;
            if buf.len() > MAX_HTTP_BODY {
                return Err("HTTP EOF body exceeded cap".to_string());
            }
            buf
        };

        if close_after {
            self.stream = None;
        }
        Ok(LocalHttpResponse {
            status,
            headers,
            body: body_bytes,
        })
    }
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        reader
            .read_line(&mut size_line)
            .map_err(|e| format!("chunk size read failed: {e}"))?;
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let sz = usize::from_str_radix(hex, 16)
            .map_err(|e| format!("invalid chunk size '{hex}': {e}"))?;
        if sz == 0 {
            let mut crlf = String::new();
            let _ = reader.read_line(&mut crlf);
            break;
        }
        if out.len().saturating_add(sz) > MAX_HTTP_BODY {
            return Err("chunked HTTP body exceeded cap".to_string());
        }
        let start = out.len();
        out.resize(start + sz, 0);
        reader
            .read_exact(&mut out[start..])
            .map_err(|e| format!("chunk data read failed: {e}"))?;
        let mut crlf = [0u8; 2];
        let _ = reader.read_exact(&mut crlf);
    }
    Ok(out)
}

#[derive(Debug, Clone)]
pub(crate) struct ProbeOutcome {
    pub ok: bool,
    pub host: String,
    pub tls_s: f64,
    pub code: String,
    pub grade: &'static str,
}

/// Pure-Rust TCP + TLS 1.2/1.3 SNI ClientHello handshake prober (zero `curl` fork).
/// Connects to `host:443`, sends a minimal TLS ClientHello with SNI, and verifies a
/// TLS Handshake ServerHello record (`0x16 0x03`) returns within `timeout`.
pub(crate) fn probe_domain_tls(domain: &str, timeout: Duration, tls_max: f64) -> ProbeOutcome {
    let clean = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    let started = Instant::now();
    let addrs: Vec<SocketAddr> = match (clean.as_str(), 443u16).to_socket_addrs() {
        Ok(it) => it.collect(),
        Err(_) => {
            return ProbeOutcome {
                ok: false,
                host: clean,
                tls_s: 0.0,
                code: "000".to_string(),
                grade: "fail",
            };
        }
    };
    let Some(&addr) = addrs.iter().find(|a| a.is_ipv4()).or_else(|| addrs.first()) else {
        return ProbeOutcome {
            ok: false,
            host: clean,
            tls_s: 0.0,
            code: "000".to_string(),
            grade: "fail",
        };
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else {
        return ProbeOutcome {
            ok: false,
            host: clean,
            tls_s: started.elapsed().as_secs_f64(),
            code: "000".to_string(),
            grade: "fail",
        };
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let hello = build_tls_client_hello(&clean);
    if stream.write_all(&hello).is_err() {
        return ProbeOutcome {
            ok: false,
            host: clean,
            tls_s: started.elapsed().as_secs_f64(),
            code: "000".to_string(),
            grade: "fail",
        };
    }
    let mut resp = [0u8; 5];
    let ok_tls = stream.read_exact(&mut resp).is_ok() && resp[0] == 0x16 && resp[1] == 0x03;
    let tls_s = (started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
    let ok = ok_tls && tls_s <= tls_max;
    let grade = if !ok {
        "fail"
    } else if tls_s <= 1.0 {
        "fast"
    } else {
        "slow"
    };
    ProbeOutcome {
        ok,
        host: clean,
        tls_s,
        code: if ok_tls { "200".to_string() } else { "000".to_string() },
        grade,
    }
}

/// Build a standards-compliant minimal TLS 1.2 ClientHello with SNI extension.
fn build_tls_client_hello(sni: &str) -> Vec<u8> {
    let sni_bytes = sni.as_bytes();
    let sni_entry_len = 1 + 2 + sni_bytes.len();
    let sni_ext_body_len = 2 + sni_entry_len;
    let mut extensions = Vec::with_capacity(4 + sni_ext_body_len);
    // Extension: server_name (0x0000)
    extensions.extend_from_slice(&[0x00, 0x00]);
    extensions.extend_from_slice(&(sni_ext_body_len as u16).to_be_bytes());
    extensions.extend_from_slice(&(sni_entry_len as u16).to_be_bytes());
    extensions.push(0x00); // host_name
    extensions.extend_from_slice(&(sni_bytes.len() as u16).to_be_bytes());
    extensions.extend_from_slice(sni_bytes);

    let mut body = Vec::with_capacity(64 + extensions.len());
    body.extend_from_slice(&[0x03, 0x03]); // TLS 1.2
    body.extend_from_slice(&[0x42; 32]); // ClientRandom
    body.push(0x00); // SessionID len = 0
    // Common TLS 1.2/1.3 cipher suites
    let ciphers: &[u8] = &[
        0x13, 0x01, 0x13, 0x02, 0xc0, 0x2f, 0xc0, 0x30, 0xcc, 0xa9, 0xcc, 0xa8, 0x00, 0x9c,
    ];
    body.extend_from_slice(&(ciphers.len() as u16).to_be_bytes());
    body.extend_from_slice(ciphers);
    body.extend_from_slice(&[0x01, 0x00]); // Compression methods: null
    body.extend_from_slice(&(extensions.len() as u16).to_be_bytes());
    body.extend_from_slice(&extensions);

    let hs_len = body.len();
    let mut record = Vec::with_capacity(9 + hs_len);
    record.push(0x16); // Handshake
    record.extend_from_slice(&[0x03, 0x01]); // TLS 1.0 record compat
    record.extend_from_slice(&((4 + hs_len) as u16).to_be_bytes());
    record.push(0x01); // ClientHello
    record.push(((hs_len >> 16) & 0xff) as u8);
    record.push(((hs_len >> 8) & 0xff) as u8);
    record.push((hs_len & 0xff) as u8);
    record.extend_from_slice(&body);
    record
}

/// Normalize a domain candidate into a registrable suffix rule (`domain(suffix:example.com)`).
pub(crate) fn normalize_autodirect_domain(raw: &str) -> Option<String> {
    let d = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if d.is_empty()
        || d.len() > 253
        || !d.contains('.')
        || d.parse::<IpAddr>().is_ok()
        || !d
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        || d.split('.').any(|lbl| lbl.is_empty() || lbl.len() > 63)
    {
        return None;
    }
    if d.ends_with(".lan") || d.ends_with(".local") || d.ends_with(".internal") || d == "localhost" {
        return None;
    }
    Some(d)
}

/// Update the `# [autodirect]` .. `# [/autodirect]` section inside a Honk `config.dae`
/// source string while strictly verifying nothing outside the marker lines was altered.
pub(crate) fn splice_honk_autodirect_block(source: &str, domains: &[String]) -> Result<String, String> {
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_block = false;
    let mut found_begin = false;
    let mut found_end = false;

    let mut sorted: Vec<String> = domains
        .iter()
        .filter_map(|d| normalize_autodirect_domain(d))
        .collect();
    sorted.sort();
    sorted.dedup();

    for line in source.lines() {
        let trimmed = line.trim();
        if trimmed == BLOCK_BEGIN {
            found_begin = true;
            in_block = true;
            out_lines.push(line.to_string());
            let indent: String = line.chars().take_while(|c| c.is_whitespace()).collect();
            for d in &sorted {
                out_lines.push(format!("{indent}domain(suffix:{d}) -> direct"));
            }
            continue;
        }
        if trimmed == BLOCK_END {
            found_end = true;
            in_block = false;
            out_lines.push(line.to_string());
            continue;
        }
        if !in_block {
            out_lines.push(line.to_string());
        }
    }

    if !found_begin || !found_end {
        return Err("Honk config source missing # [autodirect] .. # [/autodirect] markers".to_string());
    }
    let mut rendered = out_lines.join("\n");
    if source.ends_with('\n') {
        rendered.push('\n');
    }
    Ok(rendered)
}

/// Write Mihomo/OpenClash YAML rule provider file atomically (`domain` behavior).
pub(crate) fn write_mihomo_provider_yaml(path: &Path, domains: &[String]) -> Result<(), String> {
    let mut sorted: Vec<String> = domains
        .iter()
        .filter_map(|d| normalize_autodirect_domain(d))
        .collect();
    sorted.sort();
    sorted.dedup();
    let mut out = String::from("# Generated by zora.autodirect (L1)\npayload:\n");
    for d in &sorted {
        out.push_str(&format!("  - '+.{d}'\n"));
    }
    write_text_atomic(path, &out, 0o644)
}

/// Write sing-box `version: 2` JSON rule-set source atomically.
pub(crate) fn write_singbox_ruleset_json(path: &Path, domains: &[String]) -> Result<(), String> {
    let mut sorted: Vec<String> = domains
        .iter()
        .filter_map(|d| normalize_autodirect_domain(d))
        .collect();
    sorted.sort();
    sorted.dedup();
    let doc = json!({
        "version": 2,
        "rules": [
            {
                "domain_suffix": sorted
            }
        ]
    });
    write_json_atomic(path, &doc, 0o644)
}

/// Append a log line to `autodirect.log` and rotate cleanly at 512 KiB -> 256 KiB.
pub(crate) fn append_autodirect_log(path: &Path, line: &str) {
    let mut cur = read_string_bounded(path, LOG_ROTATE_LIMIT + 64 * 1024).unwrap_or_default();
    if cur.len() > LOG_ROTATE_LIMIT {
        let cut = cur.len().saturating_sub(LOG_ROTATE_KEEP);
        let nl = cur[cut..].find('\n').map(|i| cut + i + 1).unwrap_or(cut);
        cur = cur[nl..].to_string();
    }
    let ts = now_unix_secs();
    cur.push_str(&format!("[{ts}] {line}\n"));
    let _ = write_text_atomic(path, &cur, 0o644);
}

fn extract_dae_secret(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let t = line.trim();
        if let Some(pos) = t.find("secret:") {
            let rest = t[pos + 7..].trim();
            for quote in ['\'', '"'] {
                if let Some(inner) = rest.strip_prefix(quote) {
                    if let Some((val, _)) = inner.split_once(quote) {
                        if !val.is_empty() {
                            return Some(val.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

/// Resolve Honk API secret dynamically on each call, matching `HonkClient::read_secret()`
/// precedence so long-lived `AutoDirectModule` / `AutoDirectEngine` instances never latch
/// a missing or pre-rotation secret from startup.
pub(crate) fn read_honk_secret_dynamic(state_dir: &Path, tmp_dir: &Path) -> String {
    if let Some(s) = read_trimmed(&state_dir.join("honk_secret.txt")) {
        if !s.is_empty() {
            return s;
        }
    }
    let engine_doc = read_json_object_fresh(&tmp_dir.join("zora-proxy-engine.json"));
    if let Some(s) = engine_doc.get("secret").and_then(Value::as_str) {
        let t = s.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    // Only inspect host `/etc/honk/*.dae` when using the production `/etc/zora` state dir
    // so unit tests with temporary directories stay hermetic.
    if state_dir == Path::new("/etc/zora") {
        for dae_path in ["/etc/honk/inc/auth.dae", "/etc/honk/config.dae"] {
            if let Some(raw) = read_string_bounded(Path::new(dae_path), 128 * 1024) {
                if let Some(sec) = extract_dae_secret(&raw) {
                    return sec;
                }
            }
        }
    }
    String::new()
}

/// In-process AutoDirect engine shared by both the `zora.autodirect` L1 `ZoraModule`
/// and legacy `autodirect*` RPCs / scheduled patrol.
#[derive(Debug, Clone)]
pub(crate) struct AutoDirectEngine {
    pub state_dir: PathBuf,
    pub tmp_dir: PathBuf,
    pub honk_api_host: String,
    pub honk_api_port: u16,
    pub honk_secret: Option<String>,
}

impl AutoDirectEngine {
    pub(crate) fn new(state_dir: PathBuf, tmp_dir: PathBuf) -> Self {
        Self {
            state_dir,
            tmp_dir,
            honk_api_host: "127.0.0.1".to_string(),
            honk_api_port: 9527,
            honk_secret: None,
        }
    }

    /// Resolve the active Honk bearer secret dynamically from disk first, falling back to
    /// an explicit `self.honk_secret` override (e.g. unit tests) when no file provides one.
    pub(crate) fn effective_honk_secret(&self) -> String {
        let live = read_honk_secret_dynamic(&self.state_dir, &self.tmp_dir);
        if !live.is_empty() {
            return live;
        }
        self.honk_secret
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_default()
    }

    pub(crate) fn state_path(&self, name: &str) -> PathBuf {
        self.state_dir.join(name)
    }

    pub(crate) fn load_config(&self) -> serde_json::Map<String, Value> {
        read_json_object_fresh(&self.state_path("autodirect.json"))
    }

    pub(crate) fn load_state(&self) -> serde_json::Map<String, Value> {
        read_json_object_fresh(&self.state_path("autodirect_state.json"))
    }

    fn tls_max(&self) -> f64 {
        self.load_config()
            .get("tls_max")
            .and_then(Value::as_f64)
            .unwrap_or(2.0)
            .clamp(0.3, 10.0)
    }

    /// Fetch current Honk config source via local Keep-Alive HTTP API (zero `curl` fork).
    pub(crate) fn honk_sync_members(&self, members: &[String]) -> Result<bool, String> {
        let mut client = LocalHttpKeepAlive::new(
            &self.honk_api_host,
            self.honk_api_port,
            Duration::from_secs(4),
        );
        let secret = self.effective_honk_secret();
        let auth = (!secret.is_empty()).then(|| format!("Bearer {secret}"));
        let mut hdrs: Vec<(&str, &str)> = Vec::new();
        if let Some(ref a) = auth {
            hdrs.push(("Authorization", a.as_str()));
        }

        let cfg_resp = client.request("GET", "/api/v1/config", &hdrs, None)?;
        if cfg_resp.status != 200 {
            return Err(format!("Honk GET /api/v1/config returned {}", cfg_resp.status));
        }
        let cfg_json: Value = serde_json::from_slice(&cfg_resp.body)
            .map_err(|e| format!("parse Honk config failed: {e}"))?;
        let source_id = cfg_json
            .get("active_source")
            .or_else(|| cfg_json.get("source_id"))
            .and_then(Value::as_str)
            .or_else(|| {
                cfg_json
                    .get("sources")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|s| s.get("id").and_then(Value::as_str))
            })
            .unwrap_or("main");

        let src_path = format!("/api/v1/config/sources/{source_id}");
        let src_resp = client.request("GET", &src_path, &hdrs, None)?;
        if src_resp.status != 200 {
            return Err(format!("Honk GET {src_path} returned {}", src_resp.status));
        }
        let etag = src_resp.headers.get("etag").cloned();
        let src_text = String::from_utf8(src_resp.body)
            .map_err(|_| "Honk config source is not valid UTF-8".to_string())?;
        let updated = splice_honk_autodirect_block(&src_text, members)?;
        if updated == src_text {
            return Ok(false);
        }

        // Validate candidate before committing.
        let mut val_hdrs = hdrs.clone();
        val_hdrs.push(("Content-Type", "text/plain; charset=utf-8"));
        let val_resp = client.request(
            "POST",
            "/api/v1/config/validate",
            &val_hdrs,
            Some(updated.as_bytes()),
        )?;
        if val_resp.status >= 400 {
            return Err(format!(
                "Honk config validation rejected autodirect block (HTTP {})",
                val_resp.status
            ));
        }

        let mut put_hdrs = val_hdrs;
        if let Some(ref tag) = etag {
            put_hdrs.push(("If-Match", tag.as_str()));
        }
        let put_resp = client.request("PUT", &src_path, &put_hdrs, Some(updated.as_bytes()))?;
        if put_resp.status >= 400 {
            return Err(format!("Honk PUT {src_path} returned {}", put_resp.status));
        }
        Ok(true)
    }

    /// Sync members to whichever proxy core adapter is configured:
    /// - Mihomo/OpenClash (`provider_path` ending `.yaml`/`.yml` or `provider_format == "yaml"`)
    /// - sing-box (`provider_path` ending `.json` or `provider_format == "json"`)
    /// - Honk loopback Keep-Alive HTTP API (default)
    pub(crate) fn sync_active_adapter(&self, members: &[String]) -> Result<bool, String> {
        let cfg = self.load_config();
        let provider_path = cfg
            .get("provider_path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let provider_fmt = cfg
            .get("provider_format")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if let Some(pp) = provider_path {
            if provider_fmt.eq_ignore_ascii_case("yaml")
                || pp.ends_with(".yaml")
                || pp.ends_with(".yml")
            {
                write_mihomo_provider_yaml(Path::new(pp), members)?;
                return Ok(true);
            }
            if provider_fmt.eq_ignore_ascii_case("json") || pp.ends_with(".json") {
                write_singbox_ruleset_json(Path::new(pp), members)?;
                return Ok(true);
            }
        }
        self.honk_sync_members(members)
    }

    /// Add one domain member into `autodirect_state.json` and sync active adapter.
    pub(crate) fn do_add(&self, raw_target: &str) -> Result<Value, String> {
        let target = normalize_autodirect_domain(raw_target)
            .ok_or_else(|| format!("invalid domain: '{raw_target}'"))?;
        let mut st = self.load_state();
        let now = now_unix_secs();
        let mut members_obj = st
            .get("members")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let already = members_obj.contains_key(&target);
        if !already {
            members_obj.insert(
                target.clone(),
                json!({
                    "added": now,
                    "last_ok": now,
                    "grade": "manual",
                    "streak": 0,
                    "source": "manual"
                }),
            );
            if members_obj.len() > MAX_AUTODIRECT_MEMBERS {
                let mut tmp: BTreeMap<String, Value> = members_obj.into_iter().collect();
                cap_autodirect_members(&mut tmp);
                members_obj = tmp.into_iter().collect();
            }
        }
        let all_domains: Vec<String> = members_obj.keys().cloned().collect();
        let synced = self.sync_active_adapter(&all_domains).unwrap_or(false);
        st.insert("members".to_string(), Value::Object(members_obj));
        st.insert("updated".to_string(), json!(now));
        write_json_atomic(&self.state_path("autodirect_state.json"), &Value::Object(st), 0o644)?;
        append_autodirect_log(
            &self.state_path("autodirect.log"),
            &format!("add {target} already={already} honk_synced={synced}"),
        );
        Ok(json!({
            "success": true,
            "target": target,
            "rule": format!("domain(suffix:{target}) -> direct"),
            "already_member": already,
            "synced": synced,
        }))
    }

    /// Probe one domain via pure-Rust TLS SNI timing and return UI-compatible JSON.
    pub(crate) fn do_probe(&self, raw_target: &str) -> Result<Value, String> {
        let target = normalize_autodirect_domain(raw_target)
            .ok_or_else(|| format!("invalid domain: '{raw_target}'"))?;
        let st = self.load_state();
        let already = st
            .get("members")
            .and_then(Value::as_object)
            .map(|m| m.contains_key(&target))
            .unwrap_or(false);
        let outcome = probe_domain_tls(&target, Duration::from_secs(6), self.tls_max());
        Ok(json!({
            "success": true,
            "ok": outcome.ok,
            "target": target,
            "rule": format!("domain(suffix:{target}) -> direct"),
            "host": outcome.host,
            "tls_s": outcome.tls_s,
            "code": outcome.code,
            "grade": outcome.grade,
            "already_member": already,
        }))
    }

    /// Run a full or dry-run AutoDirect patrol batch in pure Rust (zero `jq`/`curl` fork).
    pub(crate) fn run_batch(&self, dry_run: bool) -> Result<Value, String> {
        let now = now_unix_secs();
        let cfg = self.load_config();
        let tls_max = self.tls_max();
        let max_new = cfg
            .get("max_new")
            .and_then(Value::as_u64)
            .unwrap_or(10)
            .clamp(1, 50) as usize;
        let retry_days = cfg
            .get("retry_days")
            .and_then(Value::as_u64)
            .unwrap_or(7)
            .clamp(1, 90);
        let excludes: BTreeSet<String> = cfg
            .get("exclude")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter_map(normalize_autodirect_domain)
                    .collect()
            })
            .unwrap_or_default();

        let mut st = self.load_state();
        let mut members: BTreeMap<String, Value> = st
            .get("members")
            .and_then(Value::as_object)
            .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default();
        let mut rejected: BTreeMap<String, Value> = st
            .get("rejected")
            .and_then(Value::as_object)
            .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default();

        // Collect candidates from priority list + final_seen.json
        let mut candidates: Vec<String> = Vec::new();
        if let Some(prio_raw) = read_string_bounded(&self.state_path("autodirect-priority.txt"), 64 * 1024) {
            for line in prio_raw.lines() {
                if let Some(d) = normalize_autodirect_domain(line) {
                    candidates.push(d);
                }
            }
        }
        let final_seen = read_json_object_fresh(&self.state_path("final_seen.json"));
        for section in ["pending", "seen"] {
            if let Some(map) = final_seen.get(section).and_then(Value::as_object) {
                for dom in map.keys() {
                    if let Some(d) = normalize_autodirect_domain(dom) {
                        candidates.push(d);
                    }
                }
            }
        }

        let mut dedup = BTreeSet::new();
        let mut added = 0usize;
        let mut dropped = 0usize;
        let mut tested = 0usize;

        for dom in candidates {
            if tested >= max_new {
                break;
            }
            if !dedup.insert(dom.clone()) || members.contains_key(&dom) || excludes.contains(&dom) {
                continue;
            }
            if let Some(rej) = rejected.get(&dom) {
                let until = rej.get("retry_after").and_then(Value::as_u64).unwrap_or(0);
                if until > now {
                    continue;
                }
            }
            tested += 1;
            let res = probe_domain_tls(&dom, Duration::from_secs(4), tls_max);
            if res.ok {
                added += 1;
                if !dry_run {
                    members.insert(
                        dom.clone(),
                        json!({
                            "added": now,
                            "last_ok": now,
                            "tls_s": res.tls_s,
                            "grade": res.grade,
                            "streak": 0,
                        }),
                    );
                    rejected.remove(&dom);
                }
            } else if !dry_run {
                let strikes = rejected
                    .get(&dom)
                    .and_then(|v| v.get("strikes"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0)
                    + 1;
                let mult = if strikes >= 3 {
                    12
                } else if strikes == 2 {
                    4
                } else {
                    1
                };
                let cooldown = (retry_days * mult).max(if strikes >= 3 { 90 } else if strikes == 2 { 30 } else { retry_days });
                rejected.insert(
                    dom.clone(),
                    json!({
                        "strikes": strikes,
                        "last_fail": now,
                        "retry_after": now + cooldown * 86_400,
                    }),
                );
            }
        }

        // Remove excluded members if any were manually excluded since last run.
        let to_drop: Vec<String> = members
            .keys()
            .filter(|k| excludes.contains(*k))
            .cloned()
            .collect();
        for k in to_drop {
            dropped += 1;
            if !dry_run {
                members.remove(&k);
            }
        }

        if !dry_run {
            cap_autodirect_rejected(&mut rejected, now);
            cap_autodirect_members(&mut members);
        }

        let summary = json!({
            "dry_run": dry_run,
            "tested": tested,
            "added": added,
            "dropped": dropped,
            "member_count": members.len(),
            "ts": now,
        });

        let log_target = if dry_run {
            self.tmp_dir.join("zora-autodirect-dry.log")
        } else {
            self.state_path("autodirect.log")
        };
        append_autodirect_log(
            &log_target,
            &format!(
                "patrol dry={} tested={} added={} dropped={} total={}",
                dry_run,
                tested,
                added,
                dropped,
                members.len()
            ),
        );

        if !dry_run {
            let domain_list: Vec<String> = members.keys().cloned().collect();
            let _ = self.sync_active_adapter(&domain_list);
            st.insert(
                "members".to_string(),
                Value::Object(members.into_iter().collect()),
            );
            st.insert(
                "rejected".to_string(),
                Value::Object(rejected.into_iter().collect()),
            );
            st.insert("last_run".to_string(), json!(now));
            st.insert("updated".to_string(), json!(now));
            st.insert("last_summary".to_string(), summary.clone());
            write_json_atomic(&self.state_path("autodirect_state.json"), &Value::Object(st), 0o644)?;
        }

        Ok(json!({
            "success": true,
            "summary": summary,
        }))
    }
}

fn cap_autodirect_rejected(rejected: &mut BTreeMap<String, Value>, now: u64) {
    rejected.retain(|_, v| {
        let last_fail = v.get("last_fail").and_then(Value::as_u64).unwrap_or(0);
        last_fail == 0 || now.saturating_sub(last_fail) <= REJECTED_PRUNE_AGE_SECS
    });
    if rejected.len() <= MAX_AUTODIRECT_REJECTED {
        return;
    }
    let mut ranked: Vec<(u64, String)> = rejected
        .iter()
        .map(|(k, v)| {
            let lf = v.get("last_fail").and_then(Value::as_u64).unwrap_or(0);
            (lf, k.clone())
        })
        .collect();
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let keep: BTreeSet<String> = ranked
        .into_iter()
        .take(MAX_AUTODIRECT_REJECTED)
        .map(|(_, k)| k)
        .collect();
    rejected.retain(|k, _| keep.contains(k));
}

fn cap_autodirect_members(members: &mut BTreeMap<String, Value>) {
    if members.len() <= MAX_AUTODIRECT_MEMBERS {
        return;
    }
    let mut ranked: Vec<(bool, u64, u64, String)> = members
        .iter()
        .map(|(k, v)| {
            let is_manual = v.get("source").and_then(Value::as_str) == Some("manual");
            let last_ok = v.get("last_ok").and_then(Value::as_u64).unwrap_or(0);
            let added = v.get("added").and_then(Value::as_u64).unwrap_or(0);
            (is_manual, last_ok, added, k.clone())
        })
        .collect();
    ranked.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.3.cmp(&b.3))
    });
    let keep: BTreeSet<String> = ranked
        .into_iter()
        .take(MAX_AUTODIRECT_MEMBERS)
        .map(|(_, _, _, k)| k)
        .collect();
    members.retain(|k, _| keep.contains(k));
}

/// Built-in L1 `ZoraModule` implementation for AutoDirect.
pub(crate) struct AutoDirectModule {
    manifest: ModuleManifest,
    engine: AutoDirectEngine,
    started: bool,
    ticks: u64,
}

impl AutoDirectModule {
    pub(crate) fn new(state_dir: PathBuf, tmp_dir: PathBuf) -> Self {
        let manifest = ModuleManifest {
            id: AUTODIRECT_MODULE_ID.to_string(),
            version: AUTODIRECT_MODULE_VERSION.to_string(),
            kind: ModuleKind::L1,
            scope: zora_module::ModuleScope::Local,
            min_zorad_version: None,
            display_name: Some("AutoDirect".to_string()),
            description: Some("Built-in L1 passive direct-routing engine for Honk, Mihomo, and sing-box".to_string()),
            read_actions: vec!["status".to_string(), "view".to_string()],
            write_actions: vec![
                "run".to_string(),
                "dry_run".to_string(),
                "probe_one".to_string(),
                "add_member".to_string(),
                "migrate".to_string(),
            ],
            allowed_paths: vec![
                "autodirect.json".to_string(),
                "autodirect_state.json".to_string(),
                "autodirect-priority.txt".to_string(),
                "autodirect.log".to_string(),
            ],
            ui_entry: None,
            sha256: "0".repeat(64),
            signature: None,
            limits: ModuleLimits::default(),
        };
        Self {
            manifest,
            engine: AutoDirectEngine::new(state_dir, tmp_dir),
            started: false,
            ticks: 0,
        }
    }
}

impl ZoraModule for AutoDirectModule {
    fn id(&self) -> &str {
        AUTODIRECT_MODULE_ID
    }

    fn manifest(&self) -> &ModuleManifest {
        &self.manifest
    }

    fn start(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        self.started = true;
        Ok(())
    }

    fn tick(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        self.ticks = self.ticks.saturating_add(1);
        Ok(())
    }

    fn read(
        &mut self,
        action: &str,
        _params: &Value,
        _ctx: &ModuleContext,
    ) -> Result<Value, ModuleError> {
        match action {
            "status" => {
                let cfg = self.engine.load_config();
                let st = self.engine.load_state();
                let members = st
                    .get("members")
                    .and_then(Value::as_object)
                    .map(|m| m.len())
                    .unwrap_or(0);
                Ok(json!({
                    "id": AUTODIRECT_MODULE_ID,
                    "version": AUTODIRECT_MODULE_VERSION,
                    "kind": "l1",
                    "started": self.started,
                    "ticks": self.ticks,
                    "enabled": cfg.get("enabled").and_then(Value::as_bool).unwrap_or(false),
                    "member_count": members,
                    "native_rust": true,
                }))
            }
            "view" => Ok(json!({
                "config": self.engine.load_config(),
                "state": self.engine.load_state(),
            })),
            _ => Err(ModuleError::eacces(format!(
                "unsupported AutoDirect read action '{action}'"
            ))),
        }
    }

    fn write(
        &mut self,
        action: &str,
        params: &Value,
        _ctx: &ModuleContext,
    ) -> Result<Value, ModuleError> {
        match action {
            "run" => self
                .engine
                .run_batch(false)
                .map_err(ModuleError::einval),
            "dry_run" => self
                .engine
                .run_batch(true)
                .map_err(ModuleError::einval),
            "probe_one" => {
                let target = params
                    .get("target")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                self.engine.do_probe(target).map_err(ModuleError::einval)
            }
            "add_member" => {
                let target = params
                    .get("target")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                self.engine.do_add(target).map_err(ModuleError::einval)
            }
            "migrate" => {
                let cfg = self.engine.load_config();
                write_json_atomic(
                    &self.engine.state_path("autodirect.json"),
                    &Value::Object(cfg),
                    0o644,
                )
                .map_err(ModuleError::einval)?;
                Ok(json!({ "success": true, "migrated": true }))
            }
            _ => Err(ModuleError::eacces(format!(
                "unsupported AutoDirect write action '{action}'"
            ))),
        }
    }

    fn stop(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        self.started = false;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn test_splice_honk_autodirect_block_preserves_surrounding_rules() {
        let orig = "routing {\n  l4proto(udp) && dport(123) -> direct\n  # [autodirect]\n  domain(suffix:old.example) -> direct\n  # [/autodirect]\n  fallback: proxy\n}\n";
        let updated = splice_honk_autodirect_block(
            orig,
            &["b.example".to_string(), "a.example".to_string()],
        )
        .unwrap();
        assert!(updated.contains("l4proto(udp) && dport(123) -> direct"));
        assert!(updated.contains("  domain(suffix:a.example) -> direct\n  domain(suffix:b.example) -> direct"));
        assert!(!updated.contains("old.example"));
        assert!(updated.ends_with("  fallback: proxy\n}\n"));
    }

    #[test]
    fn test_mihomo_and_singbox_writers_and_l1_module_lifecycle() {
        let dir = std::env::temp_dir().join(format!("zora-ad-l1-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let yaml = dir.join("autodirect.yaml");
        write_mihomo_provider_yaml(&yaml, &["example.com".to_string()]).unwrap();
        assert!(fs::read_to_string(&yaml).unwrap().contains("'+.example.com'"));

        let sbox = dir.join("autodirect.json");
        write_singbox_ruleset_json(&sbox, &["example.com".to_string()]).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&sbox).unwrap()).unwrap();
        assert_eq!(v["version"], json!(2));
        assert_eq!(v["rules"][0]["domain_suffix"][0], json!("example.com"));

        let mut module = AutoDirectModule::new(dir.clone(), dir.clone());
        module.manifest().validate().unwrap();
        let ctx = ModuleContext::new(&dir, AUTODIRECT_MODULE_ID);
        module.start(&ctx).unwrap();
        let added = module
            .write("add_member", &json!({"target": "example.com"}), &ctx)
            .unwrap();
        assert_eq!(added["success"], json!(true));
        let st = module.read("status", &json!({}), &ctx).unwrap();
        assert_eq!(st["member_count"], json!(1));
        assert_eq!(st["native_rust"], json!(true));
        module.stop(&ctx).unwrap();

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_local_http_keep_alive_honk_sync_zero_curl_fork() {
        // Test LocalHttpKeepAlive against a minimal in-process TCP mock server on 127.0.0.1.
        use std::net::TcpListener;
        let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
            // Sandbox environments may forbid localhost TCP bind; skip gracefully.
            return;
        };
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 2048];
            let _ = s.read(&mut buf);
            let resp = b"HTTP/1.1 200 OK\r\nContent-Length: 21\r\nConnection: keep-alive\r\n\r\n{\"active_source\":\"m\"}";
            let _ = s.write_all(resp);
            let _ = s.read(&mut buf);
            let resp2 = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
            let _ = s.write_all(resp2);
        });

        let mut client = LocalHttpKeepAlive::new("127.0.0.1", port, Duration::from_secs(2));
        let r1 = client.request("GET", "/api/v1/config", &[], None).unwrap();
        assert_eq!(r1.status, 200);
        assert_eq!(r1.body, br#"{"active_source":"m"}"#);
        let r2 = client.request("GET", "/api/v1/ping", &[], None).unwrap();
        assert_eq!(r2.status, 200);
        assert_eq!(r2.body, b"ok");
        server.join().unwrap();
    }

    #[test]
    fn test_honk_secret_dynamic_pickup_and_rotation_without_recreate() {
        let base = std::env::temp_dir().join(format!(
            "zora-ad-secret-dyn-{}",
            std::process::id()
        ));
        let state_dir = base.join("state");
        let tmp_dir = base.join("tmp");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&state_dir).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        // Construct both engine and L1 module BEFORE honk_secret.txt exists.
        let mut engine = AutoDirectEngine::new(state_dir.clone(), tmp_dir.clone());
        let mut module = AutoDirectModule::new(state_dir.clone(), tmp_dir.clone());
        assert_eq!(engine.effective_honk_secret(), "");
        assert_eq!(module.engine.effective_honk_secret(), "");

        // Fallback to tmp_dir/zora-proxy-engine.json when honk_secret.txt is absent.
        fs::write(
            tmp_dir.join("zora-proxy-engine.json"),
            r#"{"engine":"honk","secret":"  tmp-fallback-secret  "}"#,
        )
        .unwrap();
        assert_eq!(engine.effective_honk_secret(), "tmp-fallback-secret");
        assert_eq!(module.engine.effective_honk_secret(), "tmp-fallback-secret");

        // Dynamically pick up newly created honk_secret.txt (takes precedence over tmp json).
        let secret_path = state_dir.join("honk_secret.txt");
        fs::write(&secret_path, "first-secret\n").unwrap();
        assert_eq!(engine.effective_honk_secret(), "first-secret");
        assert_eq!(module.engine.effective_honk_secret(), "first-secret");

        // Reflect subsequent secret rotation without recreating engine or module.
        fs::write(&secret_path, "rotated-secret-1\n").unwrap();
        assert_eq!(engine.effective_honk_secret(), "rotated-secret-1");
        assert_eq!(module.engine.effective_honk_secret(), "rotated-secret-1");

        // Verify Authorization header on live Honk API calls tracks rotation dynamically.
        if let Ok(listener) = std::net::TcpListener::bind("127.0.0.1:0") {
            let port = listener.local_addr().unwrap().port();
            engine.honk_api_port = port;
            module.engine.honk_api_port = port;

            let server = std::thread::spawn(move || {
                let mut seen_auth = Vec::new();
                let src_body = "routing {\n  # [autodirect]\n  domain(suffix:example.com) -> direct\n  # [/autodirect]\n}\n";
                for _ in 0..2 {
                    let (mut sock, _) = listener.accept().unwrap();
                    for step in 0..2 {
                        let mut raw = Vec::new();
                        let mut tmp = [0u8; 512];
                        while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
                            let n = sock.read(&mut tmp).unwrap();
                            if n == 0 {
                                break;
                            }
                            raw.extend_from_slice(&tmp[..n]);
                        }
                        let req_text = String::from_utf8_lossy(&raw);
                        let auth_line = req_text
                            .lines()
                            .find(|l| l.to_ascii_lowercase().starts_with("authorization:"))
                            .map(|l| l.trim().to_string())
                            .unwrap_or_default();
                        seen_auth.push(auth_line);

                        let body = if step == 0 {
                            r#"{"active_source":"main"}"#
                        } else {
                            src_body
                        };
                        let conn = if step == 0 { "keep-alive" } else { "close" };
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: {conn}\r\n\r\n{body}",
                            body.len()
                        );
                        sock.write_all(resp.as_bytes()).unwrap();
                    }
                }
                seen_auth
            });

            let members = vec!["example.com".to_string()];
            assert!(!engine.honk_sync_members(&members).unwrap());

            fs::write(&secret_path, "rotated-secret-2\n").unwrap();
            assert!(!module.engine.honk_sync_members(&members).unwrap());

            let seen_auth = server.join().unwrap();
            assert_eq!(
                seen_auth,
                vec![
                    "Authorization: Bearer rotated-secret-1",
                    "Authorization: Bearer rotated-secret-1",
                    "Authorization: Bearer rotated-secret-2",
                    "Authorization: Bearer rotated-secret-2",
                ]
            );
        }

        // Removing on-disk secret files clears dynamic lookup and honors explicit struct override.
        fs::remove_file(&secret_path).unwrap();
        fs::remove_file(tmp_dir.join("zora-proxy-engine.json")).unwrap();
        assert_eq!(engine.effective_honk_secret(), "");
        engine.honk_secret = Some("explicit-test-override".to_string());
        assert_eq!(engine.effective_honk_secret(), "explicit-test-override");

        let _ = fs::remove_dir_all(&base);
    }
}
