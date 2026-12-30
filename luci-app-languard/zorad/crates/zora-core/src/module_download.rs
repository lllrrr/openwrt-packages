//! Hardened remote module catalog fetching, safe `.tar.gz` extraction,
//! `statvfs` free-space preflight, trusted Ed25519 keyring, and OpenWrt procd management.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Cursor, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use zora_module::{
    is_safe_https_url, is_valid_module_id, sha256_hex, validate_catalog, validate_manifest,
    CatalogIndex, Ed25519Verifier, ErrorCode, ModuleError, ModuleManifest, Verifier,
    MAX_ARCHIVE_BYTES, MAX_CATALOG_BYTES, MAX_UNPACKED_BYTES, PACKAGE_MAX_FILES,
    PACKAGE_MAX_FILE_BYTES,
};

use crate::ustar::read_tar_gz_with_limits;
use crate::write_util::{write_json_atomic, write_text_atomic};

pub(crate) const OFFICIAL_MODULES_CATALOG_URL: &str =
    "https://github.com/rheatin/zora-modules/releases/latest/download/index.json";

/// Official Ed25519 public key for `rheatin/zora-modules` CI-signed releases.
pub(crate) const OFFICIAL_MODULES_PUBKEY_HEX: &str =
    "129768ad90d3dd27d9a506db8582173d838ccc80ad597949a817f017cc11698b";

pub(crate) const MAX_CATALOG_SOURCES: usize = 8;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct CatalogSource {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub official: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pubkey_hex: Option<String>,
}

pub(crate) fn official_catalog_source() -> CatalogSource {
    CatalogSource {
        id: "official".to_string(),
        name: "Official".to_string(),
        url: OFFICIAL_MODULES_CATALOG_URL.to_string(),
        enabled: true,
        official: true,
        pubkey_hex: None,
    }
}

pub(crate) fn make_source_id(url: &str) -> String {
    let hash = sha256_hex(url.trim().as_bytes());
    format!("src_{}", &hash[..8])
}

fn is_valid_source_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 48
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

pub(crate) fn default_source_name(url: &str) -> String {
    let rest = url.trim().strip_prefix("https://").unwrap_or("");
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
    if !host.is_empty() && host.len() <= 80 && !host.chars().any(char::is_control) {
        host.to_string()
    } else {
        "Custom".to_string()
    }
}

pub(crate) fn normalize_pubkey_hex(raw: Option<&str>) -> Result<Option<String>, ModuleError> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let lower = s.to_ascii_lowercase();
    if lower.len() != 64 || Ed25519Verifier::from_hex(&lower).is_err() {
        return Err(ModuleError::einval(
            "pubkey_hex must be a valid 64-char hex Ed25519 public key",
        ));
    }
    Ok(Some(lower))
}

fn primary_catalog_url(sources: &[CatalogSource]) -> String {
    if let Some(custom) = sources.iter().find(|s| s.id == "custom" && s.enabled) {
        return custom.url.clone();
    }
    if let Some(first_enabled) = sources.iter().find(|s| s.enabled) {
        return first_enabled.url.clone();
    }
    OFFICIAL_MODULES_CATALOG_URL.to_string()
}

const L2_SOCKET_REAL_DIR: &str = "/tmp/run/zora-modules";
const STATIC_UI_BASE_DIR: &str = "/www/luci-static/zora-modules";
const LUCI_MODULES_DIR: &str = "/www/luci-static/resources/zora/modules";
const MAX_LUCI_JS_BYTES: u64 = 256 * 1024;
const INIT_DIR: &str = "/etc/init.d";

static STAGE_NONCE: AtomicU64 = AtomicU64::new(1);

/// Load all trusted Ed25519 verifiers:
/// 1. `<state_dir>/module-pubkey.hex` (admin override / custom single key)
/// 2. `<state_dir>/module-trusted-keys/*.hex` (additional community / self-hosted keys)
/// 3. Embedded official `rheatin/zora-modules` public key
pub(crate) fn load_trusted_verifiers(state_dir: &Path) -> Vec<Ed25519Verifier> {
    let mut out = Vec::new();
    let mut push_hex = |raw: &str| {
        if let Ok(v) = Ed25519Verifier::from_hex(raw.trim()) {
            out.push(v);
        }
    };
    if let Ok(raw) = fs::read_to_string(state_dir.join("module-pubkey.hex")) {
        push_hex(&raw);
    }
    let key_dir = state_dir.join("module-trusted-keys");
    if let Ok(entries) = fs::read_dir(&key_dir) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.extension().and_then(|s| s.to_str()) == Some("hex") {
                if let Ok(raw) = fs::read_to_string(&p) {
                    push_hex(&raw);
                }
            }
        }
    }
    push_hex(OFFICIAL_MODULES_PUBKEY_HEX);
    out
}

/// Return Ed25519 verifiers scoped to a single catalog source.
/// Official source trusts ONLY the embedded official key; custom sources trust
/// `load_trusted_verifiers(state_dir)` plus an optional per-source `pubkey_hex`.
pub(crate) fn verifiers_for_source(state_dir: &Path, src: &CatalogSource) -> Vec<Ed25519Verifier> {
    if src.official {
        return Ed25519Verifier::from_hex(OFFICIAL_MODULES_PUBKEY_HEX)
            .into_iter()
            .collect();
    }
    let mut out = load_trusted_verifiers(state_dir);
    if let Some(pk) = src.pubkey_hex.as_deref() {
        if let Ok(v) = Ed25519Verifier::from_hex(pk.trim()) {
            out.push(v);
        }
    }
    out
}

/// Read configured multi-source catalogs from `<state_dir>/module_catalog.json`.
/// Always pins `"official"` first, migrates legacy `{ "url": "https://..." }`
/// into `[official, custom]`, filters invalid/non-HTTPS URLs, deduplicates,
/// and caps at `MAX_CATALOG_SOURCES`.
pub(crate) fn read_catalog_sources(state_dir: &Path) -> Vec<CatalogSource> {
    let path = state_dir.join("module_catalog.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return vec![official_catalog_source()];
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return vec![official_catalog_source()];
    };

    if let Some(arr) = val.get("sources").and_then(serde_json::Value::as_array) {
        let mut official = official_catalog_source();
        if let Some(saved_off) = arr.iter().find_map(|item| {
            let s = serde_json::from_value::<CatalogSource>(item.clone()).ok()?;
            if s.id.trim() == "official" || s.url.trim() == OFFICIAL_MODULES_CATALOG_URL {
                Some(s)
            } else {
                None
            }
        }) {
            official.enabled = saved_off.enabled;
        }
        let mut out = vec![official];
        let mut seen_ids = HashSet::from(["official".to_string()]);
        let mut seen_urls = HashSet::from([OFFICIAL_MODULES_CATALOG_URL.to_string()]);

        for item in arr {
            if out.len() >= MAX_CATALOG_SOURCES {
                break;
            }
            let Ok(src) = serde_json::from_value::<CatalogSource>(item.clone()) else {
                continue;
            };
            let url = src.url.trim();
            if !is_safe_https_url(url) || url == OFFICIAL_MODULES_CATALOG_URL {
                continue;
            }
            let id_trim = src.id.trim();
            if id_trim == "official" {
                continue;
            }
            let id = if is_valid_source_id(id_trim) {
                id_trim.to_string()
            } else {
                make_source_id(url)
            };
            if seen_ids.contains(&id) || seen_urls.contains(url) {
                continue;
            }
            seen_ids.insert(id.clone());
            seen_urls.insert(url.to_string());
            let name_trim = src.name.trim();
            let name = if !name_trim.is_empty()
                && name_trim.len() <= 80
                && !name_trim.chars().any(char::is_control)
            {
                name_trim.to_string()
            } else {
                default_source_name(url)
            };
            let pubkey_hex = normalize_pubkey_hex(src.pubkey_hex.as_deref()).ok().flatten();
            out.push(CatalogSource {
                id,
                name,
                url: url.to_string(),
                enabled: src.enabled,
                official: false,
                pubkey_hex,
            });
        }
        return out;
    }

    // Seamless migration for legacy `{ "url": "https://..." }`.
    let mut out = vec![official_catalog_source()];
    if let Some(url) = val.get("url").and_then(serde_json::Value::as_str) {
        let trimmed = url.trim();
        if is_safe_https_url(trimmed) && trimmed != OFFICIAL_MODULES_CATALOG_URL {
            out.push(CatalogSource {
                id: "custom".to_string(),
                name: "Custom".to_string(),
                url: trimmed.to_string(),
                enabled: true,
                official: false,
                pubkey_hex: None,
            });
        }
    }
    out
}

/// Normalize, validate, and atomically persist `<state_dir>/module_catalog.json` (`0644`).
pub(crate) fn save_catalog_sources(
    state_dir: &Path,
    sources: &[CatalogSource],
) -> Result<Vec<CatalogSource>, ModuleError> {
    let mut official = official_catalog_source();
    if let Some(saved_off) = sources
        .iter()
        .find(|s| s.id.trim() == "official" || s.url.trim() == OFFICIAL_MODULES_CATALOG_URL)
    {
        official.enabled = saved_off.enabled;
    }

    let mut normalized = vec![official];
    let mut seen_ids = HashSet::from(["official".to_string()]);
    let mut seen_urls = HashSet::from([OFFICIAL_MODULES_CATALOG_URL.to_string()]);

    for src in sources {
        let id_trim = src.id.trim();
        let url_trim = src.url.trim();
        if id_trim == "official" || url_trim == OFFICIAL_MODULES_CATALOG_URL {
            continue;
        }
        if !is_safe_https_url(url_trim) {
            return Err(ModuleError::einval(
                "catalog source url must be a valid https:// URL",
            ));
        }
        let pubkey_hex = normalize_pubkey_hex(src.pubkey_hex.as_deref())?;
        let id = if id_trim.is_empty() {
            make_source_id(url_trim)
        } else if is_valid_source_id(id_trim) {
            id_trim.to_string()
        } else {
            return Err(ModuleError::einval(format!(
                "invalid catalog source id '{id_trim}'"
            )));
        };
        let name_trim = src.name.trim();
        if name_trim.len() > 80 || name_trim.chars().any(char::is_control) {
            return Err(ModuleError::einval("invalid catalog source name"));
        }
        let name = if name_trim.is_empty() {
            default_source_name(url_trim)
        } else {
            name_trim.to_string()
        };
        if seen_ids.contains(&id) || seen_urls.contains(url_trim) {
            continue;
        }
        if normalized.len() >= MAX_CATALOG_SOURCES {
            return Err(ModuleError::einval(format!(
                "maximum of {MAX_CATALOG_SOURCES} catalog sources allowed"
            )));
        }
        seen_ids.insert(id.clone());
        seen_urls.insert(url_trim.to_string());
        normalized.push(CatalogSource {
            id,
            name,
            url: url_trim.to_string(),
            enabled: src.enabled,
            official: false,
            pubkey_hex,
        });
    }

    let primary_url = primary_catalog_url(&normalized);
    write_json_atomic(
        &state_dir.join("module_catalog.json"),
        &json!({
            "url": &primary_url,
            "sources": &normalized,
        }),
        0o644,
    )
    .map_err(|e| ModuleError::eio(format!("persist module_catalog.json: {e}")))?;
    Ok(normalized)
}

pub(crate) fn read_catalog_url(state_dir: &Path) -> String {
    primary_catalog_url(&read_catalog_sources(state_dir))
}

pub(crate) fn save_catalog_url(state_dir: &Path, url: &str) -> Result<String, ModuleError> {
    let trimmed = url.trim();
    let mut sources = read_catalog_sources(state_dir);
    if trimmed.is_empty() || trimmed == OFFICIAL_MODULES_CATALOG_URL {
        sources.retain(|s| s.id != "custom");
        if let Some(off) = sources.first_mut() {
            off.enabled = true;
        }
        save_catalog_sources(state_dir, &sources)?;
        return Ok(OFFICIAL_MODULES_CATALOG_URL.to_string());
    }
    if !is_safe_https_url(trimmed) {
        return Err(ModuleError::einval(
            "catalog url must be a valid https:// URL",
        ));
    }
    if let Some(existing) = sources.iter_mut().find(|s| s.id == "custom") {
        existing.url = trimmed.to_string();
        existing.enabled = true;
    } else if let Some(dup) = sources.iter_mut().find(|s| s.url == trimmed) {
        dup.enabled = true;
    } else {
        if sources.len() >= MAX_CATALOG_SOURCES {
            return Err(ModuleError::einval(format!(
                "maximum of {MAX_CATALOG_SOURCES} catalog sources allowed"
            )));
        }
        sources.push(CatalogSource {
            id: "custom".to_string(),
            name: "Custom".to_string(),
            url: trimmed.to_string(),
            enabled: true,
            official: false,
            pubkey_hex: None,
        });
    }
    save_catalog_sources(state_dir, &sources)?;
    Ok(trimmed.to_string())
}

/// Fetch HTTPS bytes via system `curl --proto =https` (zero TLS crate bloat).
pub(crate) fn fetch_https_bytes(
    url: &str,
    max_bytes: usize,
    timeout_secs: u64,
) -> Result<Vec<u8>, ModuleError> {
    if !is_safe_https_url(url) {
        return Err(ModuleError::einval("only valid https:// URLs are allowed"));
    }
    let output = Command::new("curl")
        .args([
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "-fsSL",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "8",
            "--max-time",
            &timeout_secs.clamp(3, 120).to_string(),
            "--max-filesize",
            &max_bytes.to_string(),
            "--",
            url,
        ])
        .output()
        .map_err(|e| ModuleError::eio(format!("spawn curl failed: {e}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let msg = stderr.trim();
        return Err(ModuleError::eio(if msg.is_empty() {
            format!("HTTPS download failed (exit {})", output.status)
        } else {
            format!("HTTPS download failed: {msg}")
        }));
    }
    if output.stdout.len() > max_bytes {
        return Err(ModuleError::einval(format!(
            "downloaded payload exceeds limit ({} > {max_bytes} bytes)",
            output.stdout.len()
        )));
    }
    Ok(output.stdout)
}

/// Download, parse, validate, and verify a remote `CatalogIndex` (`index.json`).
/// Returns `(index, signature_verified)`.
pub(crate) fn fetch_and_verify_catalog(
    url: &str,
    verifiers: &[Ed25519Verifier],
    allow_unsigned: bool,
) -> Result<(CatalogIndex, bool), ModuleError> {
    let bytes = fetch_https_bytes(url, MAX_CATALOG_BYTES, 20)?;
    parse_and_verify_catalog(&bytes, verifiers, allow_unsigned)
}

pub(crate) fn parse_and_verify_catalog(
    bytes: &[u8],
    verifiers: &[Ed25519Verifier],
    allow_unsigned: bool,
) -> Result<(CatalogIndex, bool), ModuleError> {
    if bytes.len() > MAX_CATALOG_BYTES {
        return Err(ModuleError::einval("catalog exceeds 1 MiB limit"));
    }
    let index: CatalogIndex = serde_json::from_slice(bytes)
        .map_err(|e| ModuleError::einval(format!("invalid catalog JSON: {e}")))?;
    validate_catalog(&index)?;
    let verified = match index.signature.as_deref() {
        Some(_) => {
            if verifiers.is_empty() {
                return Err(ModuleError::esignature(
                    "catalog is signed but no trusted public key is configured",
                ));
            }
            let ok = verifiers.iter().any(|v| index.verify_signature(v).is_ok());
            if !ok {
                return Err(ModuleError::esignature(
                    "catalog Ed25519 signature verification failed",
                ));
            }
            true
        }
        None if allow_unsigned => false,
        None => {
            return Err(ModuleError::esignature(
                "catalog index is unsigned (fail-closed)",
            ));
        }
    };
    Ok((index, verified))
}

/// Check available disk space on the filesystem containing `path` (best-effort ancestor lookup).
pub(crate) fn check_free_space(path: &Path, required_bytes: u64) -> Result<(), ModuleError> {
    let mut probe = path;
    while !probe.exists() {
        match probe.parent() {
            Some(p) if p != probe => probe = p,
            _ => return Ok(()),
        }
    }
    let c_path = std::ffi::CString::new(probe.to_string_lossy().as_bytes())
        .map_err(|_| ModuleError::einval("invalid path for statvfs"))?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return Ok(());
    }
    #[allow(clippy::unnecessary_cast)]
    let avail = (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64);
    if avail < required_bytes {
        return Err(ModuleError::new(
            ErrorCode::Eio,
            format!(
                "insufficient free space at {}: need {} MiB, have {} MiB",
                probe.display(),
                required_bytes / (1024 * 1024),
                avail / (1024 * 1024)
            ),
        ));
    }
    Ok(())
}

/// Create a unique private staging directory under `base` (auto-cleaned by caller).
pub(crate) fn create_stage_dir(base: &Path, id: &str) -> Result<PathBuf, ModuleError> {
    let nonce = STAGE_NONCE.fetch_add(1, Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = base.join(format!("zora-mod-stage-{id}-{}-{ts}-{nonce}", std::process::id()));
    fs::create_dir_all(&dir)
        .map_err(|e| ModuleError::from_io("create module stage dir", e))?;
    let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    Ok(dir)
}

/// Verify `archive_bytes` SHA-256 and extract safely into `stage_dir` using `ustar`.
pub(crate) fn verify_and_extract_archive(
    archive_bytes: &[u8],
    expected_archive_sha256: &str,
    stage_dir: &Path,
) -> Result<usize, ModuleError> {
    if archive_bytes.is_empty() || archive_bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err(ModuleError::einval("archive size out of bounds"));
    }
    let got_sha = sha256_hex(archive_bytes);
    if !expected_archive_sha256.is_empty()
        && !got_sha.eq_ignore_ascii_case(expected_archive_sha256)
    {
        return Err(ModuleError::new(
            ErrorCode::Einval,
            format!(
                "archive sha256 mismatch (expected {expected_archive_sha256}, got {got_sha})"
            ),
        ));
    }
    let entries = read_tar_gz_with_limits(
        Cursor::new(archive_bytes),
        PACKAGE_MAX_FILES,
        PACKAGE_MAX_FILE_BYTES as usize,
        MAX_UNPACKED_BYTES as usize,
    )
    .map_err(ModuleError::einval)?;
    if entries.is_empty() {
        return Err(ModuleError::einval("module archive is empty"));
    }
    let mut written = 0usize;
    for entry in entries {
        let dest = stage_dir.join(&entry.path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| ModuleError::from_io("create extracted parent dir", e))?;
        }
        let is_exec = (entry.mode & 0o111) != 0 || entry.path.starts_with("bin/");
        let mode = if is_exec { 0o755 } else { 0o644 };
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(libc::O_NOFOLLOW)
            .mode(mode)
            .open(&dest)
            .map_err(|e| ModuleError::from_io("create extracted file", e))?;
        f.write_all(&entry.data)
            .map_err(|e| ModuleError::from_io("write extracted file", e))?;
        let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(mode));
        written += 1;
    }
    Ok(written)
}

/// Derive a safe OpenWrt procd init script name: `zora-mod-<id>`.
pub(crate) fn procd_service_name(id: &str) -> String {
    format!("zora-mod-{}", id.replace('.', "-"))
}

/// Render standardized hardened procd init script for an installed L2 module.
pub(crate) fn render_procd_init_script(id: &str, state_dir: &Path, binary_rel: &str) -> String {
    let mod_root = state_dir.join("modules").join(id);
    let bin_path = mod_root.join(binary_rel);
    let data_dir = mod_root.join("data");
    let sock_path = format!("{L2_SOCKET_REAL_DIR}/{id}.sock");
    format!(
        "#!/bin/sh /etc/rc.common\n\
         START=96\n\
         USE_PROCD=1\n\
         \n\
         start_service() {{\n\
         \tmkdir -p {L2_SOCKET_REAL_DIR} \"{data}\"\n\
         \tchmod 700 {L2_SOCKET_REAL_DIR} \"{data}\"\n\
         \tprocd_open_instance\n\
         \tprocd_set_param command \"{bin}\" \\\n\
         \t\t--socket \"{sock}\" \\\n\
         \t\t--data-dir \"{data}\"\n\
         \tprocd_set_param nice 5\n\
         \tprocd_set_param respawn 3600 5 5\n\
         \tprocd_set_param stdout 1\n\
         \tprocd_set_param stderr 1\n\
         \tprocd_close_instance\n\
         }}\n",
        data = data_dir.display(),
        bin = bin_path.display(),
        sock = sock_path,
    )
}

/// Find the primary executable under `<mod_dir>/bin/`.
pub(crate) fn detect_l2_binary_rel(mod_dir: &Path) -> Option<String> {
    let bin_dir = mod_dir.join("bin");
    let entries = fs::read_dir(&bin_dir).ok()?;
    for ent in entries.flatten() {
        let p = ent.path();
        if p.is_file() {
            if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                return Some(format!("bin/{name}"));
            }
        }
    }
    None
}

/// True only on OpenWrt hosts where `/etc/rc.common` exists.
pub(crate) fn is_openwrt_procd_host() -> bool {
    Path::new("/etc/rc.common").is_file() && Path::new(INIT_DIR).is_dir()
}

pub(crate) fn install_and_control_procd(
    id: &str,
    state_dir: &Path,
    op: &str,
) -> Result<(), ModuleError> {
    if !is_valid_module_id(id) {
        return Err(ModuleError::einval("invalid module id"));
    }
    if !is_openwrt_procd_host() {
        return Ok(());
    }
    let init_path = PathBuf::from(INIT_DIR).join(procd_service_name(id));
    match op {
        "install_and_start" => {
            let mod_dir = state_dir.join("modules").join(id);
            if let Some(bin_rel) = detect_l2_binary_rel(&mod_dir) {
                let script = render_procd_init_script(id, state_dir, &bin_rel);
                write_text_atomic(&init_path, &script, 0o755)
                    .map_err(|e| ModuleError::eio(format!("write procd script: {e}")))?;
                let _ = Command::new(&init_path).arg("enable").status();
                let _ = Command::new(&init_path).arg("restart").status();
            }
        }
        "start" | "restart" | "stop" | "enable" | "disable" => {
            if init_path.is_file() {
                let _ = Command::new(&init_path).arg(op).status();
            }
        }
        "remove" if init_path.is_file() => {
            let _ = Command::new(&init_path).arg("stop").status();
            let _ = Command::new(&init_path).arg("disable").status();
            let _ = fs::remove_file(&init_path);
        }
        _ => {}
    }
    Ok(())
}

/// Returns `true` ONLY when `<mod_dir>/manifest.json` parses, validates, and
/// verifies strictly against `OFFICIAL_MODULES_PUBKEY_HEX`.
/// Never accepts unsigned manifests or custom/third-party keys.
pub(crate) fn is_official_verified_module_dir(mod_dir: &Path) -> bool {
    let Ok(raw) = fs::read(mod_dir.join("manifest.json")) else {
        return false;
    };
    let Ok(manifest) = serde_json::from_slice::<ModuleManifest>(&raw) else {
        return false;
    };
    if validate_manifest(&manifest).is_err() {
        return false;
    }
    let Ok(official_verifier) = Ed25519Verifier::from_hex(OFFICIAL_MODULES_PUBKEY_HEX) else {
        return false;
    };
    official_verifier.verify(&manifest).is_ok()
}

/// Validate a flat LuCI JS module filename (`<name>.js`, lowercase/digit/underscore).
pub(crate) fn is_valid_luci_js_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".js") else {
        return false;
    };
    !stem.is_empty()
        && stem.len() <= 48
        && stem
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// Detect the first valid `luci/<stem>.js` bundled inside an officially signed installed module.
/// Returns `None` unless `is_official_verified_module_dir(mod_dir)` is `true`.
pub(crate) fn detect_luci_module_name(mod_dir: &Path) -> Option<String> {
    if !is_official_verified_module_dir(mod_dir) {
        return None;
    }
    let luci_dir = mod_dir.join("luci");
    let rd = fs::read_dir(&luci_dir).ok()?;
    let mut names: Vec<String> = rd
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_valid_luci_js_name(n))
        .collect();
    names.sort();
    let first = names.into_iter().next()?;
    let path = luci_dir.join(&first);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_LUCI_JS_BYTES {
        return None;
    }
    let stem = first.strip_suffix(".js")?;
    Some(format!("zora.modules.{stem}"))
}

/// Atomically copy verified `luci/<name>.js` assets from `mod_dir/luci/` into `luci_root` (`0644`).
/// Strictly gated by `is_official_verified_module_dir(mod_dir)` — returns `Ok(Vec::new())`
/// without touching `luci_root` for unsigned or third-party signed modules.
/// Rejects symlinks, subdirectories, invalid filenames, and files > 256 KiB.
pub(crate) fn sync_luci_assets_to(
    mod_dir: &Path,
    luci_root: &Path,
) -> Result<Vec<String>, ModuleError> {
    if !is_official_verified_module_dir(mod_dir) {
        return Ok(Vec::new());
    }
    let luci_dir = mod_dir.join("luci");
    if !luci_dir.is_dir() {
        return Ok(Vec::new());
    }
    let rd = fs::read_dir(&luci_dir)
        .map_err(|e| ModuleError::from_io("read module luci dir", e))?;
    let mut files = Vec::new();
    for ent in rd.flatten() {
        let name = ent
            .file_name()
            .into_string()
            .map_err(|_| ModuleError::einval("non-UTF8 filename in luci/"))?;
        if !is_valid_luci_js_name(&name) {
            return Err(ModuleError::einval(format!(
                "invalid luci asset filename '{name}'"
            )));
        }
        let src = ent.path();
        let meta = fs::symlink_metadata(&src)
            .map_err(|e| ModuleError::from_io("stat luci asset", e))?;
        if !meta.file_type().is_file() {
            return Err(ModuleError::einval(format!(
                "luci asset '{name}' must be a regular file"
            )));
        }
        if meta.len() > MAX_LUCI_JS_BYTES {
            return Err(ModuleError::einval(format!(
                "luci asset '{name}' exceeds {MAX_LUCI_JS_BYTES} bytes"
            )));
        }
        let bytes = fs::read(&src).map_err(|e| ModuleError::from_io("read luci asset", e))?;
        files.push((name, bytes));
    }
    if files.is_empty() {
        return Ok(Vec::new());
    }
    fs::create_dir_all(luci_root)
        .map_err(|e| ModuleError::from_io("create luci modules dir", e))?;
    let _ = fs::set_permissions(luci_root, fs::Permissions::from_mode(0o755));
    let mut installed = Vec::with_capacity(files.len());
    for (name, bytes) in files {
        let dst = luci_root.join(&name);
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| ModuleError::einval(format!("luci asset '{name}' must be valid UTF-8")))?;
        write_text_atomic(&dst, text, 0o644)
            .map_err(|e| ModuleError::eio(format!("write luci asset '{name}': {e}")))?;
        installed.push(name);
    }
    Ok(installed)
}

pub(crate) fn sync_luci_assets(mod_dir: &Path) -> Result<Vec<String>, ModuleError> {
    if !is_openwrt_procd_host() {
        return Ok(Vec::new());
    }
    sync_luci_assets_to(mod_dir, Path::new(LUCI_MODULES_DIR))
}

/// Remove only the exact `luci/<name>.js` files belonging to `mod_dir` from `luci_root`.
pub(crate) fn remove_luci_assets_from(mod_dir: &Path, luci_root: &Path) {
    let luci_dir = mod_dir.join("luci");
    let Ok(rd) = fs::read_dir(&luci_dir) else {
        return;
    };
    for ent in rd.flatten() {
        let Ok(name) = ent.file_name().into_string() else {
            continue;
        };
        if !is_valid_luci_js_name(&name) {
            continue;
        }
        let target = luci_root.join(name);
        if target.is_file() {
            let _ = fs::remove_file(&target);
        }
    }
}

pub(crate) fn remove_luci_assets(mod_dir: &Path) {
    if is_openwrt_procd_host() {
        remove_luci_assets_from(mod_dir, Path::new(LUCI_MODULES_DIR));
    }
}

/// Remove installed module payload while preserving `data/` unless `purge_data` is true.
pub(crate) fn uninstall_module_files(
    state_dir: &Path,
    id: &str,
    purge_data: bool,
) -> Result<(), ModuleError> {
    if !is_valid_module_id(id) {
        return Err(ModuleError::einval("invalid module id"));
    }
    let _ = install_and_control_procd(id, state_dir, "remove");
    let manifest_d = state_dir.join("modules.d").join(format!("{id}.json"));
    if manifest_d.exists() {
        fs::remove_file(&manifest_d)
            .map_err(|e| ModuleError::from_io("remove modules.d manifest", e))?;
    }
    let mod_dir = state_dir.join("modules").join(id);
    remove_luci_assets(&mod_dir);
    if mod_dir.exists() {
        if purge_data {
            fs::remove_dir_all(&mod_dir)
                .map_err(|e| ModuleError::from_io("purge module dir", e))?;
        } else {
            for sub in ["bin", "ui", "luci", "fixtures"] {
                let p = mod_dir.join(sub);
                if p.exists() {
                    let _ = fs::remove_dir_all(&p);
                }
            }
            let mf = mod_dir.join("manifest.json");
            if mf.exists() {
                let _ = fs::remove_file(&mf);
            }
        }
    }
    let prev_dir = state_dir.join("modules").join(".prev").join(id);
    if prev_dir.exists() {
        let _ = fs::remove_dir_all(&prev_dir);
    }
    let ui_dir = PathBuf::from(STATIC_UI_BASE_DIR).join(id);
    if ui_dir.exists() {
        let _ = fs::remove_dir_all(&ui_dir);
    }
    Ok(())
}

/// Returns `true` if a previous version exists in `<state_dir>/modules/.prev/<id>`.
pub(crate) fn has_prev_version(state_dir: &Path, id: &str) -> bool {
    is_valid_module_id(id) && state_dir.join("modules").join(".prev").join(id).is_dir()
}

/// Read non-empty `version` from `<state_dir>/modules/.prev/<id>/manifest.json`.
pub(crate) fn read_prev_version(state_dir: &Path, id: &str) -> Option<String> {
    if !is_valid_module_id(id) {
        return None;
    }
    let manifest_path = state_dir
        .join("modules")
        .join(".prev")
        .join(id)
        .join("manifest.json");
    let raw = fs::read_to_string(&manifest_path).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    val.get("version")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Current host arch mapped to catalog artifact keys (`x86_64` / `aarch64`).
pub(crate) const fn host_arch() -> &'static str {
    std::env::consts::ARCH
}

#[cfg(test)]
mod tests {
    use super::*;
    use zora_module::{ModuleKind, ModuleLimits, ModuleScope};

    // Valid RFC 8032 Ed25519 public key (distinct from OFFICIAL_MODULES_PUBKEY_HEX).
    const ALT_PUBKEY_HEX: &str =
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";

    fn unique_tmp(tag: &str) -> PathBuf {
        let nonce = STAGE_NONCE.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "zora-mod-dl-{tag}-{}-{nonce}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_legacy_catalog_url_migration_and_save_validation() {
        let dir = unique_tmp("legacy");

        // Legacy `{ "url": "https://..." }` migrates to `[official, custom]`.
        fs::write(
            dir.join("module_catalog.json"),
            r#"{"url":"https://legacy.example/index.json"}"#,
        )
        .unwrap();
        let migrated = read_catalog_sources(&dir);
        assert_eq!(migrated.len(), 2);
        assert_eq!(migrated[0], official_catalog_source());
        assert_eq!(migrated[1].id, "custom");
        assert_eq!(migrated[1].name, "Custom");
        assert_eq!(migrated[1].url, "https://legacy.example/index.json");
        assert!(migrated[1].enabled);
        assert!(!migrated[1].official);
        assert_eq!(read_catalog_url(&dir), "https://legacy.example/index.json");

        // Invalid non-HTTPS legacy URL falls back to official only.
        fs::write(
            dir.join("module_catalog.json"),
            r#"{"url":"http://insecure.example/index.json"}"#,
        )
        .unwrap();
        let fallback = read_catalog_sources(&dir);
        assert_eq!(fallback, vec![official_catalog_source()]);
        assert_eq!(read_catalog_url(&dir), OFFICIAL_MODULES_CATALOG_URL);

        // save_catalog_sources rejects non-HTTPS, invalid pubkey_hex, and > MAX_CATALOG_SOURCES.
        let bad_http = vec![CatalogSource {
            id: "bad".into(),
            name: "Bad".into(),
            url: "http://bad.example/index.json".into(),
            enabled: true,
            official: false,
            pubkey_hex: None,
        }];
        assert!(save_catalog_sources(&dir, &bad_http).is_err());

        let bad_key = vec![CatalogSource {
            id: "badkey".into(),
            name: "BadKey".into(),
            url: "https://good.example/index.json".into(),
            enabled: true,
            official: false,
            pubkey_hex: Some("not-a-valid-hex-key".into()),
        }];
        assert!(save_catalog_sources(&dir, &bad_key).is_err());

        let mut too_many = vec![official_catalog_source()];
        for i in 0..MAX_CATALOG_SOURCES {
            too_many.push(CatalogSource {
                id: format!("src_{i}"),
                name: format!("Mirror {i}"),
                url: format!("https://m{i}.example/index.json"),
                enabled: true,
                official: false,
                pubkey_hex: None,
            });
        }
        assert!(save_catalog_sources(&dir, &too_many).is_err());

        // Preserves official.enabled=false while pinning official URL/flag and forcing custom official=false.
        let mut off_disabled = official_catalog_source();
        off_disabled.enabled = false;
        off_disabled.url = "https://hijack.example/index.json".into();
        let saved = save_catalog_sources(
            &dir,
            &[
                off_disabled,
                CatalogSource {
                    id: "community".into(),
                    name: "Community".into(),
                    url: "https://community.example/index.json".into(),
                    enabled: true,
                    official: true,
                    pubkey_hex: Some(ALT_PUBKEY_HEX.to_ascii_uppercase()),
                },
            ],
        )
        .unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(saved[0].id, "official");
        assert!(saved[0].official);
        assert!(!saved[0].enabled);
        assert_eq!(saved[0].url, OFFICIAL_MODULES_CATALOG_URL);
        assert_eq!(saved[1].id, "community");
        assert!(!saved[1].official);
        assert_eq!(saved[1].pubkey_hex.as_deref(), Some(ALT_PUBKEY_HEX));

        let reloaded = read_catalog_sources(&dir);
        assert_eq!(reloaded, saved);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_verifiers_for_source_scopes_official_vs_custom() {
        let dir = unique_tmp("verifiers");
        fs::write(dir.join("module-pubkey.hex"), ALT_PUBKEY_HEX).unwrap();

        let off_verifiers = verifiers_for_source(&dir, &official_catalog_source());
        assert_eq!(off_verifiers.len(), 1, "official source must trust only official pubkey");

        let custom_src = CatalogSource {
            id: "community".into(),
            name: "Community".into(),
            url: "https://community.example/index.json".into(),
            enabled: true,
            official: false,
            pubkey_hex: Some(ALT_PUBKEY_HEX.into()),
        };
        let custom_verifiers = verifiers_for_source(&dir, &custom_src);
        assert_eq!(custom_verifiers.len(), 3);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_official_only_luci_js_hot_delivery_guard() {
        let dir = unique_tmp("luci-guard");
        let mod_dir = dir.join("modules/zora.community.demo");
        let luci_root = dir.join("www-modules");
        fs::create_dir_all(mod_dir.join("luci")).unwrap();
        fs::write(mod_dir.join("luci/demo_ui.js"), b"'use strict';\n").unwrap();

        // 1. Missing manifest.json -> rejected.
        assert!(!is_official_verified_module_dir(&mod_dir));
        assert_eq!(detect_luci_module_name(&mod_dir), None);
        assert!(sync_luci_assets_to(&mod_dir, &luci_root).unwrap().is_empty());
        assert!(!luci_root.exists());

        // 2. Valid unsigned manifest.json -> rejected.
        let mut mf = ModuleManifest {
            id: "zora.community.demo".into(),
            version: "1.0.0".into(),
            kind: ModuleKind::L2,
            scope: ModuleScope::Local,
            min_zorad_version: None,
            display_name: Some("Demo".into()),
            description: Some("Unsigned demo".into()),
            read_actions: vec!["status".into()],
            write_actions: vec![],
            allowed_paths: vec!["data".into()],
            ui_entry: None,
            sha256: "a".repeat(64),
            signature: None,
            limits: ModuleLimits::default(),
        };
        fs::write(mod_dir.join("manifest.json"), serde_json::to_vec(&mf).unwrap()).unwrap();
        assert!(!is_official_verified_module_dir(&mod_dir));
        assert_eq!(detect_luci_module_name(&mod_dir), None);
        assert!(sync_luci_assets_to(&mod_dir, &luci_root).unwrap().is_empty());
        assert!(!luci_root.exists());

        // 3. Non-official signature (even if custom pubkey exists in state_dir) -> rejected.
        fs::write(dir.join("module-pubkey.hex"), ALT_PUBKEY_HEX).unwrap();
        mf.signature = Some(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155\
             5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
                .into(),
        );
        fs::write(mod_dir.join("manifest.json"), serde_json::to_vec(&mf).unwrap()).unwrap();
        assert!(!is_official_verified_module_dir(&mod_dir));
        assert_eq!(detect_luci_module_name(&mod_dir), None);
        assert!(sync_luci_assets_to(&mod_dir, &luci_root).unwrap().is_empty());
        assert!(!luci_root.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_read_prev_version_reads_manifest_accurately() {
        let dir = unique_tmp("prev-ver");
        let id = "zora.ap.ssh";

        // Missing directory or invalid module ID returns None.
        assert_eq!(read_prev_version(&dir, id), None);
        assert_eq!(read_prev_version(&dir, "../escape"), None);

        let prev_dir = dir.join("modules").join(".prev").join(id);
        fs::create_dir_all(&prev_dir).unwrap();
        assert!(has_prev_version(&dir, id));
        assert_eq!(read_prev_version(&dir, id), None);

        // Malformed JSON or empty/whitespace version returns None.
        fs::write(prev_dir.join("manifest.json"), b"{not-json").unwrap();
        assert_eq!(read_prev_version(&dir, id), None);

        fs::write(prev_dir.join("manifest.json"), r#"{"id":"zora.ap.ssh","version":"   "}"#).unwrap();
        assert_eq!(read_prev_version(&dir, id), None);

        // Valid manifest returns trimmed non-empty version string.
        fs::write(
            prev_dir.join("manifest.json"),
            r#"{"id":"zora.ap.ssh","version":"0.1.1"}"#,
        )
        .unwrap();
        assert_eq!(read_prev_version(&dir, id), Some("0.1.1".to_string()));

        let _ = fs::remove_dir_all(&dir);
    }
}
