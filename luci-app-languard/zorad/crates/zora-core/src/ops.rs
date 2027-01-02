//! Pure-Rust Ops & Lifecycle commands (`doctor`, `backup`, `restore`, `diag-bundle`, `update`).
//!
//! Zero new external crate dependencies: uses `sha2`, `flate2`, `rusqlite`, `zora-logs-db`,
//! and our hardened POSIX `ustar` codec. Never reloads `fw4` or `dnsmasq`.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;

use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use zora_logs_db::{BlobStore, LogsDb};

use crate::ctnetlink_bridge::{detect_router_flow_offload, flow_offload_json, DEFAULT_FIREWALL_UCI_PATH};
use crate::history_db::{HistoryDb, HISTORY_DB_FILE};
use crate::logs_bridge::resolve_logs_db_path;
use crate::realip::{patch_dispatcher, DEFAULT_DISPATCHER_PATH};
use crate::state::{
    classify_storage_tier, free_mb_for_path, now_unix_secs, parse_storage_policy_bytes,
    read_meminfo, read_storage_policy, read_string_bounded, resolve_history_db_path, StoragePolicy,
    StorageTier,
};

fn tier_for_path(path: &Path) -> StorageTier {
    let mem_mb = read_meminfo().total_kb / 1024;
    classify_storage_tier(mem_mb, free_mb_for_path(path))
}
use crate::ustar::{read_tar_gz, validate_tar_path, write_tar_gz, TarEntry};
use crate::write_util::{
    is_trusted_proxy_target, load_trusted_proxy_cidrs, next_tmp_seq,
    parse_trusted_proxy_cidrs_from_value, write_bytes_atomic, write_json_atomic, write_text_atomic,
};

pub const BACKUP_SCHEMA_VERSION: u32 = 1;
const USTAR_BLOCK_SIZE: usize = 512;
const BLOBS_DB_FILE: &str = "timeslice-blobs.db";
const MAX_MODULE_DATA_WALK_DEPTH: usize = 16;

/// Optional snapshots and extra config paths included in a `.tar.gz` backup archive.
#[derive(Debug, Default, Clone)]
pub(crate) struct BackupExtras<'a> {
    pub history_snapshot: Option<&'a Path>,
    pub logs_snapshot: Option<&'a Path>,
    pub blobs_snapshot: Option<&'a Path>,
    pub wg_files: Vec<(&'static str, PathBuf)>,
}

/// Destination paths for external WireGuard files restored from `wg/*` archive entries.
#[derive(Debug, Clone)]
pub(crate) struct RestoreTargets {
    pub wg_conf_path: PathBuf,
    pub wg_sb_conf_path: PathBuf,
}

impl Default for RestoreTargets {
    fn default() -> Self {
        Self {
            wg_conf_path: PathBuf::from("/etc/wg-home/wg0.conf"),
            wg_sb_conf_path: PathBuf::from("/etc/wg-home/config.json"),
        }
    }
}

impl RestoreTargets {
    /// Resolve external WireGuard restore destinations for `state_dir`.
    /// When restoring into a non-default sandbox directory (`state_dir != /etc/zora`),
    /// keep `wg/*` files confined under `<state_dir>/wg/` so rehearsal restores never
    /// overwrite live `/etc/wg-home/*` configuration.
    pub(crate) fn for_state_dir(state_dir: &Path) -> Self {
        if state_dir == Path::new("/etc/zora") {
            Self::default()
        } else {
            Self {
                wg_conf_path: state_dir.join("wg").join("wg0.conf"),
                wg_sb_conf_path: state_dir.join("wg").join("config.json"),
            }
        }
    }
}

/// Resolve the destination `history.db` path during restore.
/// When restoring into a non-default sandbox `--state-dir` (e.g. `/tmp/zora-restore-rehearsal`),
/// prevent a default `"/etc/zora/history.db"` entry inside the archived `storage_policy.json`
/// from escaping the sandbox and overwriting live `/etc/zora/*.db` files.
fn resolve_restore_history_db_path(state_dir: &Path, policy: &StoragePolicy) -> PathBuf {
    let trimmed = policy.history_db_path.trim();
    if state_dir != Path::new("/etc/zora") && trimmed == "/etc/zora/history.db" {
        return state_dir.join(HISTORY_DB_FILE);
    }
    resolve_history_db_path(state_dir, policy)
}

/// Compute lowercase hex SHA-256 of bytes.
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Stream a file in 16 KiB chunks to compute its lowercase hex SHA-256 and byte length
/// without holding the full file in RAM.
fn sha256_file_streaming(path: &Path) -> Result<(String, u64), String> {
    let mut f = File::open(path).map_err(|e| format!("open {} failed: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 16 * 1024];
    let mut total = 0u64;
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read {} failed: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok((out, total))
}

fn write_ustar_octal(slot: &mut [u8], val: u64, digits: usize) {
    let s = format!("{val:0width$o}", width = digits);
    let bytes = s.as_bytes();
    let n = bytes.len().min(slot.len().saturating_sub(1));
    slot[..n].copy_from_slice(&bytes[bytes.len() - n..]);
    if n < slot.len() {
        slot[n] = 0;
    }
}

fn split_ustar_stream_path(path: &str) -> Result<(&str, &str), String> {
    if path.len() <= 100 {
        return Ok(("", path));
    }
    for (idx, ch) in path.char_indices() {
        if ch == '/' {
            let prefix = &path[..idx];
            let name = &path[idx + 1..];
            if prefix.len() <= 155 && !name.is_empty() && name.len() <= 100 {
                return Ok((prefix, name));
            }
        }
    }
    Err(format!("path too long for POSIX ustar header: '{path}'"))
}

fn write_ustar_header_stream<W: Write>(
    w: &mut W,
    path: &str,
    mode: u32,
    size: u64,
    mtime: u64,
) -> Result<(), String> {
    let rel = validate_tar_path(path)?;
    let (prefix, name) = split_ustar_stream_path(&rel)?;
    let mut hdr = [0u8; USTAR_BLOCK_SIZE];
    hdr[0..name.len()].copy_from_slice(name.as_bytes());
    write_ustar_octal(&mut hdr[100..108], u64::from(mode & 0o777), 7);
    write_ustar_octal(&mut hdr[108..116], 0, 7);
    write_ustar_octal(&mut hdr[116..124], 0, 7);
    write_ustar_octal(&mut hdr[124..136], size, 11);
    write_ustar_octal(&mut hdr[136..148], mtime, 11);
    hdr[148..156].fill(b' ');
    hdr[156] = b'0';
    hdr[257..263].copy_from_slice(b"ustar\0");
    hdr[263..265].copy_from_slice(b"00");
    hdr[265..269].copy_from_slice(b"root");
    hdr[297..301].copy_from_slice(b"root");
    if !prefix.is_empty() {
        hdr[345..345 + prefix.len()].copy_from_slice(prefix.as_bytes());
    }
    let cksum: u64 = hdr.iter().map(|&b| u64::from(b)).sum();
    let s = format!("{cksum:06o}\0 ");
    hdr[148..156].copy_from_slice(s.as_bytes());
    w.write_all(&hdr)
        .map_err(|e| format!("tar write header failed: {e}"))
}

fn stream_ustar_bytes<W: Write>(
    w: &mut W,
    archive_path: &str,
    mode: u32,
    mtime: u64,
    data: &[u8],
) -> Result<(), String> {
    write_ustar_header_stream(w, archive_path, mode, data.len() as u64, mtime)?;
    w.write_all(data)
        .map_err(|e| format!("tar write data failed: {e}"))?;
    let rem = data.len() % USTAR_BLOCK_SIZE;
    if rem != 0 {
        let pad = [0u8; USTAR_BLOCK_SIZE];
        w.write_all(&pad[..USTAR_BLOCK_SIZE - rem])
            .map_err(|e| format!("tar write pad failed: {e}"))?;
    }
    Ok(())
}

fn stream_ustar_file<W: Write>(
    w: &mut W,
    archive_path: &str,
    mode: u32,
    mtime: u64,
    src_path: &Path,
    expected_size: u64,
) -> Result<(), String> {
    write_ustar_header_stream(w, archive_path, mode, expected_size, mtime)?;
    let mut f = File::open(src_path)
        .map_err(|e| format!("open {} for archive failed: {e}", src_path.display()))?;
    let mut buf = [0u8; 16 * 1024];
    let mut remaining = expected_size;
    while remaining > 0 {
        let to_read = (buf.len() as u64).min(remaining) as usize;
        let n = f
            .read(&mut buf[..to_read])
            .map_err(|e| format!("read {} for archive failed: {e}", src_path.display()))?;
        if n == 0 {
            return Err(format!(
                "source file '{}' shrank during backup streaming",
                src_path.display()
            ));
        }
        w.write_all(&buf[..n])
            .map_err(|e| format!("tar write data failed: {e}"))?;
        remaining -= n as u64;
    }
    let rem = (expected_size as usize) % USTAR_BLOCK_SIZE;
    if rem != 0 {
        let pad = [0u8; USTAR_BLOCK_SIZE];
        w.write_all(&pad[..USTAR_BLOCK_SIZE - rem])
            .map_err(|e| format!("tar write pad failed: {e}"))?;
    }
    Ok(())
}

/// Verify sufficient free space on the filesystem containing `path` (climbing to first existing ancestor).
pub(crate) fn check_free_space_bytes(path: &Path, required_bytes: u64) -> Result<(), String> {
    if required_bytes == 0 {
        return Ok(());
    }
    #[cfg(unix)]
    {
        let mut probe = path;
        while !probe.exists() {
            match probe.parent() {
                Some(p) if p != probe => probe = p,
                _ => return Ok(()),
            }
        }
        let c_path = std::ffi::CString::new(probe.to_string_lossy().as_bytes())
            .map_err(|_| "invalid path for statvfs".to_string())?;
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
        if rc != 0 {
            return Ok(());
        }
        #[allow(clippy::unnecessary_cast)]
        let avail = (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64);
        if avail < required_bytes {
            return Err(format!(
                "insufficient free space at {}: need {} bytes, have {} bytes",
                probe.display(),
                required_bytes,
                avail
            ));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (path, required_bytes);
    }
    Ok(())
}

/// Pure-Rust `doctor` diagnostics (used by both `zorad doctor` CLI and read RPC `doctor`).
pub fn run_doctor(
    state_dir: &Path,
    tmp_dir: &Path,
    conntrack_source: Option<&str>,
    ebpf_active: Option<bool>,
    modules_summary: Option<Value>,
) -> Value {
    let pol = read_storage_policy(state_dir);
    let hist_path = resolve_history_db_path(state_dir, &pol);
    let tier = tier_for_path(&hist_path);
    let hist_dir = hist_path.parent().unwrap_or(state_dir);
    let logs_path = resolve_logs_db_path(tier, hist_dir, tmp_dir);

    let mut checks: Vec<Value> = Vec::new();
    let mut healthy = true;

    // 1. history.db WAL & quick_check(1)
    let hist_check = if hist_path.is_file() {
        match HistoryDb::open_read_only_existing(&hist_path) {
            Some(db) => match db.quick_check_ok() {
                Ok(true) => json!({ "name": "history_db", "ok": true, "path": hist_path.display().to_string(), "detail": "quick_check ok" }),
                Ok(false) => {
                    healthy = false;
                    json!({ "name": "history_db", "ok": false, "path": hist_path.display().to_string(), "detail": "quick_check failed" })
                }
                Err(e) => {
                    healthy = false;
                    json!({ "name": "history_db", "ok": false, "path": hist_path.display().to_string(), "detail": e })
                }
            },
            None => {
                healthy = false;
                json!({ "name": "history_db", "ok": false, "path": hist_path.display().to_string(), "detail": "cannot open read-only" })
            }
        }
    } else {
        json!({ "name": "history_db", "ok": true, "path": hist_path.display().to_string(), "detail": "not initialized yet" })
    };
    checks.push(hist_check);

    // 2. logs.db quick_check
    let logs_check = if logs_path.is_file() {
        match LogsDb::open_read_only(&logs_path).and_then(|db| db.quick_check_ok()) {
            Ok(true) => json!({ "name": "logs_db", "ok": true, "path": logs_path.display().to_string(), "detail": "quick_check ok" }),
            Ok(false) => {
                healthy = false;
                json!({ "name": "logs_db", "ok": false, "path": logs_path.display().to_string(), "detail": "quick_check failed" })
            }
            Err(e) => {
                healthy = false;
                json!({ "name": "logs_db", "ok": false, "path": logs_path.display().to_string(), "detail": e.to_string() })
            }
        }
    } else {
        json!({ "name": "logs_db", "ok": true, "path": logs_path.display().to_string(), "detail": "not initialized yet" })
    };
    checks.push(logs_check);

    // 3. Flow offload detection
    let offload = detect_router_flow_offload(Path::new(DEFAULT_FIREWALL_UCI_PATH));
    checks.push(json!({
        "name": "flow_offload",
        "ok": true,
        "info": flow_offload_json(&offload),
    }));

    // 4. ctnetlink / eBPF telemetry status
    checks.push(json!({
        "name": "telemetry_collectors",
        "ok": true,
        "conntrack_source": conntrack_source.unwrap_or("procfs"),
        "ebpf_active": ebpf_active.unwrap_or(false),
    }));

    // 5. Modules broker status
    let mod_info = modules_summary.unwrap_or_else(|| {
        let mdir = state_dir.join("modules.d");
        let l2_files = fs::read_dir(&mdir)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
                    .count()
            })
            .unwrap_or(0);
        json!({ "l1_count": 1, "l2_manifests": l2_files, "modules_dir": mdir.display().to_string() })
    });
    checks.push(json!({
        "name": "modules",
        "ok": true,
        "info": mod_info,
    }));

    // 6. Proxy core probe (honk / openclash / sing-box)
    let proxy_detected = if Path::new("/etc/honk/config.dae").is_file() {
        "honk"
    } else if Path::new("/etc/openclash").is_dir() {
        "openclash"
    } else if Path::new("/etc/sing-box").is_dir() {
        "singbox"
    } else {
        "none"
    };
    checks.push(json!({
        "name": "proxy_core",
        "ok": true,
        "engine": proxy_detected,
    }));

    // 7. Storage tier / RAM / disk availability
    let mem = read_meminfo();
    let state_ok = state_dir.is_dir();
    if !state_ok {
        healthy = false;
    }
    checks.push(json!({
        "name": "resources",
        "ok": state_ok,
        "storage_tier": format!("{tier:?}").to_ascii_lowercase(),
        "mem_total_kb": mem.total_kb,
        "mem_avail_kb": mem.avail_kb,
        "state_dir": state_dir.display().to_string(),
        "tmp_dir": tmp_dir.display().to_string(),
    }));

    json!({
        "success": true,
        "healthy": healthy,
        "status": if healthy { "ok" } else { "degraded" },
        "version": env!("CARGO_PKG_VERSION"),
        "ts": now_unix_secs(),
        "checks": checks,
    })
}

fn is_safe_flat_component(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_safe_module_data_rel_path(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.ends_with('/') || rel.contains('\\') {
        return false;
    }
    let mut count = 0usize;
    for comp in rel.split('/') {
        if !is_safe_flat_component(comp) {
            return false;
        }
        count += 1;
    }
    count > 0 && count <= MAX_MODULE_DATA_WALK_DEPTH
}

fn is_sensitive_module_data_path(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    let fname = low.rsplit('/').next().unwrap_or(&low);
    fname == "config.json"
        || fname.ends_with(".json")
        || low.contains("key")
        || low.contains("pem")
        || low.contains("ssh")
}

/// Recursively collect regular files under `<base>` (strictly rejecting symlinks),
/// returning `(relative_posix_path, full_src_path, mode)` sorted deterministically.
fn collect_module_data_files(
    base: &Path,
    rel_prefix: &str,
    depth: usize,
    out: &mut Vec<(String, PathBuf, u32)>,
) -> Result<(), String> {
    if depth > MAX_MODULE_DATA_WALK_DEPTH {
        return Ok(());
    }
    let Ok(rd) = fs::read_dir(base) else {
        return Ok(());
    };
    let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        let ft = meta.file_type();
        if ft.is_symlink() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_safe_flat_component(name) {
            continue;
        }
        let rel = if rel_prefix.is_empty() {
            name.to_string()
        } else {
            format!("{rel_prefix}/{name}")
        };
        if ft.is_dir() {
            collect_module_data_files(&p, &rel, depth + 1, out)?;
        } else if ft.is_file() {
            let mode = if is_sensitive_module_data_path(&rel) {
                0o600
            } else {
                #[cfg(unix)]
                {
                    if (meta.permissions().mode() & 0o077) == 0 {
                        0o600
                    } else {
                        0o644
                    }
                }
                #[cfg(not(unix))]
                {
                    0o644
                }
            };
            out.push((rel, p, mode));
        }
    }
    Ok(())
}

/// Consistent online backup of state JSONs + `history.db` (via `VACUUM INTO`) +
/// `logs.db` (via `LogsDb::backup_into`) + `timeslice-blobs.db` (via `BlobStore::backup_into`) +
/// L2 module data/trust keys + WireGuard configs with SHA-256 `manifest.json`, streamed
/// directly to a temporary `.tar.gz` file (constant RAM).
/// Never uses raw `cp` on active WAL databases.
pub fn run_backup(state_dir: &Path, tmp_dir: &Path, out_path: &Path) -> Result<Value, String> {
    if !state_dir.is_dir() {
        return Err(format!("state_dir does not exist: {}", state_dir.display()));
    }
    let stage = tmp_dir.join(format!(
        "zora-backup-stage-{}-{}",
        std::process::id(),
        next_tmp_seq()
    ));
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| format!("create backup staging dir failed: {e}"))?;

    let result = (|| -> Result<Value, String> {
        let pol = read_storage_policy(state_dir);
        let hist_path = resolve_history_db_path(state_dir, &pol);
        let hist_snap = if hist_path.is_file() {
            let snap = stage.join(HISTORY_DB_FILE);
            let mut db = HistoryDb::open_writable(&hist_path)?;
            db.vacuum_into(&snap)?;
            Some(snap)
        } else {
            None
        };

        let tier = tier_for_path(&hist_path);
        let hist_dir = hist_path.parent().unwrap_or(state_dir);
        let logs_path = resolve_logs_db_path(tier, hist_dir, tmp_dir);
        let logs_snap = if logs_path.is_file() {
            let snap = stage.join("logs.db");
            let db = LogsDb::open(zora_logs_db::LogsDbConfig::new(&logs_path))
                .map_err(|e| format!("open logs.db for backup failed: {e}"))?;
            db.backup_into(&snap)
                .map_err(|e| format!("logs.db backup_into failed: {e}"))?;
            Some(snap)
        } else {
            None
        };

        let blobs_path = logs_path
            .parent()
            .unwrap_or(hist_dir)
            .join(BLOBS_DB_FILE);
        let blobs_snap = if blobs_path.is_file() {
            let snap = stage.join(BLOBS_DB_FILE);
            let store = BlobStore::open(&blobs_path)
                .map_err(|e| format!("open timeslice-blobs.db for backup failed: {e}"))?;
            store
                .backup_into(&snap)
                .map_err(|e| format!("timeslice-blobs.db backup_into failed: {e}"))?;
            Some(snap)
        } else {
            None
        };

        let mut wg_files: Vec<(&'static str, PathBuf)> = Vec::new();
        for (name, p) in [
            ("wg0.conf", PathBuf::from("/etc/wg-home/wg0.conf")),
            ("config.json", PathBuf::from("/etc/wg-home/config.json")),
        ] {
            if fs::symlink_metadata(&p)
                .map(|m| m.file_type().is_file())
                .unwrap_or(false)
                && File::open(&p).is_ok()
            {
                wg_files.push((name, p));
            }
        }

        let extras = BackupExtras {
            history_snapshot: hist_snap.as_deref(),
            logs_snapshot: logs_snap.as_deref(),
            blobs_snapshot: blobs_snap.as_deref(),
            wg_files,
        };
        run_backup_with_snapshots(state_dir, tmp_dir, out_path, &extras)
    })();

    let _ = fs::remove_dir_all(&stage);
    result
}

/// Stream a backup `.tar.gz` directly to a temp file beside `out_path` using pre-created
/// consistent snapshots of `history.db`, `logs.db`, `timeslice-blobs.db`, and optional WG files
/// (so RPC callers serialize under their live DB mutexes without opening competing handles).
pub(crate) fn run_backup_with_snapshots(
    state_dir: &Path,
    _tmp_dir: &Path,
    out_path: &Path,
    extras: &BackupExtras<'_>,
) -> Result<Value, String> {
    if !state_dir.is_dir() {
        return Err(format!("state_dir does not exist: {}", state_dir.display()));
    }
    let now = now_unix_secs();

    struct PendingEntry {
        archive_path: String,
        src_path: PathBuf,
        mode: u32,
        size: u64,
    }

    let mut pending: Vec<PendingEntry> = Vec::new();
    let mut manifest_files: Vec<Value> = Vec::new();

    if let Some(snap) = extras.history_snapshot.filter(|p| p.is_file()) {
        let (digest, size) = sha256_file_streaming(snap)?;
        let rel = format!("db/{HISTORY_DB_FILE}");
        manifest_files.push(json!({
            "path": rel,
            "sha256": digest,
            "size": size,
            "mode": 0o644u32,
        }));
        pending.push(PendingEntry {
            archive_path: rel,
            src_path: snap.to_path_buf(),
            mode: 0o644,
            size,
        });
    }

    if let Some(snap) = extras.logs_snapshot.filter(|p| p.is_file()) {
        let (digest, size) = sha256_file_streaming(snap)?;
        manifest_files.push(json!({
            "path": "db/logs.db",
            "sha256": digest,
            "size": size,
            "mode": 0o644u32,
        }));
        pending.push(PendingEntry {
            archive_path: "db/logs.db".to_string(),
            src_path: snap.to_path_buf(),
            mode: 0o644,
            size,
        });
    }

    if let Some(snap) = extras.blobs_snapshot.filter(|p| p.is_file()) {
        let (digest, size) = sha256_file_streaming(snap)?;
        let rel = format!("db/{BLOBS_DB_FILE}");
        manifest_files.push(json!({
            "path": rel,
            "sha256": digest,
            "size": size,
            "mode": 0o644u32,
        }));
        pending.push(PendingEntry {
            archive_path: rel,
            src_path: snap.to_path_buf(),
            mode: 0o644,
            size,
        });
    }

    // State config files under state_dir
    let mut names: Vec<PathBuf> = fs::read_dir(state_dir)
        .map_err(|e| format!("read state_dir failed: {e}"))?
        .flatten()
        .map(|e| e.path())
        .collect();
    names.sort();
    for p in names {
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let Some(fname) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let include = fname.ends_with(".json")
            || matches!(
                fname,
                "version" | "autodirect-priority.txt" | "zorad.conf" | "module-pubkey.hex"
            );
        if !include {
            continue;
        }
        let (digest, size) = sha256_file_streaming(&p)?;
        let rel = format!("state/{fname}");
        let mode = if matches!(fname, "api_tokens.json" | "notify.json" | "wg-peers.json") {
            0o600
        } else {
            0o644
        };
        manifest_files.push(json!({
            "path": rel,
            "sha256": digest,
            "size": size,
            "mode": mode,
        }));
        pending.push(PendingEntry {
            archive_path: rel,
            src_path: p,
            mode,
            size,
        });
    }

    // Optional modules.d/*.json manifests (regular files only)
    let mdir = state_dir.join("modules.d");
    if mdir.is_dir() {
        let mut mfiles: Vec<PathBuf> = fs::read_dir(&mdir)
            .map(|rd| rd.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        mfiles.sort();
        for p in mfiles {
            let Ok(meta) = fs::symlink_metadata(&p) else {
                continue;
            };
            if !meta.file_type().is_file() {
                continue;
            }
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                if !is_safe_flat_component(fname) {
                    continue;
                }
                let (digest, size) = sha256_file_streaming(&p)?;
                let rel = format!("modules.d/{fname}");
                manifest_files.push(json!({
                    "path": rel,
                    "sha256": digest,
                    "size": size,
                    "mode": 0o644u32,
                }));
                pending.push(PendingEntry {
                    archive_path: rel,
                    src_path: p,
                    mode: 0o644,
                    size,
                });
            }
        }
    }

    // Optional module-trusted-keys/*.hex (regular files only)
    let kdir = state_dir.join("module-trusted-keys");
    if fs::symlink_metadata(&kdir)
        .map(|m| m.file_type().is_dir())
        .unwrap_or(false)
    {
        let mut kfiles: Vec<PathBuf> = fs::read_dir(&kdir)
            .map(|rd| rd.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        kfiles.sort();
        for p in kfiles {
            let Ok(meta) = fs::symlink_metadata(&p) else {
                continue;
            };
            if !meta.file_type().is_file() {
                continue;
            }
            if p.extension().and_then(|s| s.to_str()) != Some("hex") {
                continue;
            }
            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                if !is_safe_flat_component(fname) {
                    continue;
                }
                let (digest, size) = sha256_file_streaming(&p)?;
                let rel = format!("module_keys/{fname}");
                manifest_files.push(json!({
                    "path": rel,
                    "sha256": digest,
                    "size": size,
                    "mode": 0o644u32,
                }));
                pending.push(PendingEntry {
                    archive_path: rel,
                    src_path: p,
                    mode: 0o644,
                    size,
                });
            }
        }
    }

    // Optional L2 module persistent data under <state_dir>/modules/<mod_id>/data/
    let mods_root = state_dir.join("modules");
    if fs::symlink_metadata(&mods_root)
        .map(|m| m.file_type().is_dir())
        .unwrap_or(false)
    {
        let mut mod_dirs: Vec<PathBuf> = fs::read_dir(&mods_root)
            .map(|rd| rd.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        mod_dirs.sort();
        for mpath in mod_dirs {
            let Ok(meta) = fs::symlink_metadata(&mpath) else {
                continue;
            };
            if !meta.file_type().is_dir() {
                continue;
            }
            let Some(mod_id) = mpath.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !is_safe_flat_component(mod_id) {
                continue;
            }
            let data_dir = mpath.join("data");
            if !fs::symlink_metadata(&data_dir)
                .map(|m| m.file_type().is_dir())
                .unwrap_or(false)
            {
                continue;
            }
            let mut data_files: Vec<(String, PathBuf, u32)> = Vec::new();
            collect_module_data_files(&data_dir, "", 0, &mut data_files)?;
            for (rel_sub, src_path, mode) in data_files {
                let (digest, size) = sha256_file_streaming(&src_path)?;
                let rel = format!("modules_data/{mod_id}/{rel_sub}");
                manifest_files.push(json!({
                    "path": rel,
                    "sha256": digest,
                    "size": size,
                    "mode": mode,
                }));
                pending.push(PendingEntry {
                    archive_path: rel,
                    src_path,
                    mode,
                    size,
                });
            }
        }
    }

    // Optional WireGuard configs (mode 0o600, regular files only)
    for (name, wg_path) in &extras.wg_files {
        if !matches!(*name, "wg0.conf" | "config.json") {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(wg_path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let (digest, size) = sha256_file_streaming(wg_path)?;
        let rel = format!("wg/{name}");
        manifest_files.push(json!({
            "path": rel,
            "sha256": digest,
            "size": size,
            "mode": 0o600u32,
        }));
        pending.push(PendingEntry {
            archive_path: rel,
            src_path: wg_path.clone(),
            mode: 0o600,
            size,
        });
    }

    let manifest = json!({
        "schema_version": BACKUP_SCHEMA_VERSION,
        "zora_version": env!("CARGO_PKG_VERSION"),
        "created_ts": now,
        "files": manifest_files,
    });
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| format!("serialize backup manifest failed: {e}"))?;

    let parent = out_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("create dir '{}' failed: {e}", parent.display()))?;
    let fname = out_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("zora-backup.tar.gz");
    let tmp_out = parent.join(format!(
        ".{fname}.tmp.{}.{}",
        std::process::id(),
        next_tmp_seq()
    ));

    let write_res = (|| -> Result<u64, String> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let file = opts
            .open(&tmp_out)
            .map_err(|e| format!("create backup temp '{}' failed: {e}", tmp_out.display()))?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("chmod backup temp '{}' failed: {e}", tmp_out.display()))?;

        let bw = BufWriter::with_capacity(16 * 1024, file);
        let mut gz = GzEncoder::new(bw, Compression::default());
        stream_ustar_bytes(&mut gz, "manifest.json", 0o644, now, &manifest_bytes)?;
        for entry in &pending {
            stream_ustar_file(
                &mut gz,
                &entry.archive_path,
                entry.mode,
                now,
                &entry.src_path,
                entry.size,
            )?;
        }
        gz.write_all(&[0u8; USTAR_BLOCK_SIZE * 2])
            .map_err(|e| format!("tar write eof blocks failed: {e}"))?;
        let mut bw = gz.finish().map_err(|e| format!("gzip finish failed: {e}"))?;
        bw.flush()
            .map_err(|e| format!("flush backup temp failed: {e}"))?;
        let file = bw
            .into_inner()
            .map_err(|e| format!("flush backup temp failed: {}", e.error()))?;
        file.sync_all()
            .map_err(|e| format!("fsync backup temp failed: {e}"))?;
        let archive_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
        drop(file);
        fs::rename(&tmp_out, out_path)
            .map_err(|e| format!("rename backup '{}' -> '{}' failed: {e}", tmp_out.display(), out_path.display()))?;
        if let Ok(d) = File::open(parent) {
            let _ = d.sync_all();
        }
        Ok(archive_bytes)
    })();

    let archive_bytes = match write_res {
        Ok(n) => n,
        Err(e) => {
            let _ = fs::remove_file(&tmp_out);
            return Err(e);
        }
    };

    Ok(json!({
        "success": true,
        "out": out_path.display().to_string(),
        "schema_version": BACKUP_SCHEMA_VERSION,
        "files": manifest_files.len(),
        "bytes": archive_bytes,
    }))
}

/// Verified backup archive ready for atomic installation (decompressed & checked once;
/// cleans up its staging directory automatically on drop).
pub(crate) struct VerifiedRestore {
    stage: PathBuf,
    schema_version: u64,
    verified_paths: Vec<(String, u32)>,
    entries_by_path: BTreeMap<String, Vec<u8>>,
    staged_dbs: BTreeMap<String, (PathBuf, u64)>,
}

impl Drop for VerifiedRestore {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.stage);
    }
}

impl VerifiedRestore {
    /// Resolve the effective [`StoragePolicy`] for restore ordering:
    /// prefers `state/storage_policy.json` from the verified archive if present,
    /// falling back to the live `<state_dir>/storage_policy.json`.
    pub(crate) fn effective_storage_policy(&self, state_dir: &Path) -> StoragePolicy {
        if let Some(raw) = self.entries_by_path.get("state/storage_policy.json") {
            let mem_mb = read_meminfo().total_kb / 1024;
            if let Some(pol) = parse_storage_policy_bytes(raw, state_dir, mem_mb) {
                return pol;
            }
        }
        read_storage_policy(state_dir)
    }

    /// Verify sufficient free space on `state_dir` (and external `history.db` / `logs.db` /
    /// `timeslice-blobs.db` / WG mounts) before closing live DB handles or overwriting live files.
    pub(crate) fn check_target_space(
        &self,
        state_dir: &Path,
        tmp_dir: &Path,
        targets: &RestoreTargets,
    ) -> Result<(), String> {
        let pol = self.effective_storage_policy(state_dir);
        let hist_target = resolve_restore_history_db_path(state_dir, &pol);
        let tier = tier_for_path(&hist_target);
        let logs_target =
            resolve_logs_db_path(tier, hist_target.parent().unwrap_or(state_dir), tmp_dir);
        let blobs_target = logs_target
            .parent()
            .unwrap_or(state_dir)
            .join(BLOBS_DB_FILE);
        let hist_rel = format!("db/{HISTORY_DB_FILE}");
        let blobs_rel = format!("db/{BLOBS_DB_FILE}");

        let mut state_bytes = 0u64;
        let mut hist_bytes = 0u64;
        let mut logs_bytes = 0u64;
        let mut blobs_bytes = 0u64;
        let mut wg_conf_bytes = 0u64;
        let mut wg_sb_bytes = 0u64;

        for (rel, _) in &self.verified_paths {
            if rel.starts_with("state/")
                || rel.starts_with("modules.d/")
                || rel.starts_with("module_keys/")
                || rel.starts_with("modules_data/")
            {
                if let Some(data) = self.entries_by_path.get(rel) {
                    state_bytes = state_bytes.saturating_add(data.len() as u64);
                }
            } else if rel == "wg/wg0.conf" {
                if let Some(data) = self.entries_by_path.get(rel) {
                    wg_conf_bytes = wg_conf_bytes.saturating_add(data.len() as u64);
                }
            } else if rel == "wg/config.json" {
                if let Some(data) = self.entries_by_path.get(rel) {
                    wg_sb_bytes = wg_sb_bytes.saturating_add(data.len() as u64);
                }
            } else if rel == &hist_rel {
                if let Some((_, sz)) = self.staged_dbs.get(rel) {
                    hist_bytes = hist_bytes.saturating_add(*sz);
                }
            } else if rel == "db/logs.db" {
                if let Some((_, sz)) = self.staged_dbs.get(rel) {
                    logs_bytes = logs_bytes.saturating_add(*sz);
                }
            } else if rel == &blobs_rel {
                if let Some((_, sz)) = self.staged_dbs.get(rel) {
                    blobs_bytes = blobs_bytes.saturating_add(*sz);
                }
            }
        }

        let hist_parent = hist_target.parent().unwrap_or(state_dir);
        let logs_parent = logs_target.parent().unwrap_or(state_dir);
        let blobs_parent = blobs_target.parent().unwrap_or(state_dir);
        if hist_parent == state_dir {
            state_bytes = state_bytes.saturating_add(hist_bytes);
        } else if hist_bytes > 0 {
            check_free_space_bytes(hist_parent, hist_bytes)?;
        }
        if logs_parent == state_dir {
            state_bytes = state_bytes.saturating_add(logs_bytes);
        } else if logs_bytes > 0 {
            check_free_space_bytes(logs_parent, logs_bytes)?;
        }
        if blobs_parent == state_dir {
            state_bytes = state_bytes.saturating_add(blobs_bytes);
        } else if blobs_bytes > 0 {
            check_free_space_bytes(blobs_parent, blobs_bytes)?;
        }
        if wg_conf_bytes > 0 {
            check_free_space_bytes(
                targets.wg_conf_path.parent().unwrap_or(state_dir),
                wg_conf_bytes,
            )?;
        }
        if wg_sb_bytes > 0 {
            check_free_space_bytes(
                targets.wg_sb_conf_path.parent().unwrap_or(state_dir),
                wg_sb_bytes,
            )?;
        }
        check_free_space_bytes(state_dir, state_bytes)
    }
}

/// Decompress and verify a backup archive ONCE (manifest schema, path safety, SHA-256 of every
/// file, JSON syntax, Trusted-Proxy Lockout Guard, and SQLite `PRAGMA integrity_check` in a
/// private staging dir).
pub(crate) fn prepare_restore(
    state_dir: &Path,
    tmp_dir: &Path,
    in_path: &Path,
) -> Result<VerifiedRestore, String> {
    let f = File::open(in_path).map_err(|e| format!("read backup archive failed: {e}"))?;
    let entries = read_tar_gz(BufReader::new(f))?;
    let mut entries_by_path: BTreeMap<String, Vec<u8>> = entries
        .into_iter()
        .map(|e| (e.path, e.data))
        .collect();

    let manifest_bytes = entries_by_path
        .get("manifest.json")
        .ok_or_else(|| "backup archive missing manifest.json".to_string())?;
    let manifest: Value = serde_json::from_slice(manifest_bytes)
        .map_err(|e| format!("invalid backup manifest.json: {e}"))?;
    let schema_ver = manifest
        .get("schema_version")
        .and_then(Value::as_u64)
        .ok_or_else(|| "manifest.json missing schema_version".to_string())?;
    if schema_ver != u64::from(BACKUP_SCHEMA_VERSION) {
        return Err(format!("unsupported backup schema_version {schema_ver}"));
    }
    let files = manifest
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| "manifest.json missing files array".to_string())?;

    let stage = tmp_dir.join(format!(
        "zora-restore-stage-{}-{}",
        std::process::id(),
        next_tmp_seq()
    ));
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| format!("create restore staging dir failed: {e}"))?;

    let mut verified_paths: Vec<(String, u32)> = Vec::new();
    let mut staged_dbs: BTreeMap<String, (PathBuf, u64)> = BTreeMap::new();
    let hist_rel = format!("db/{HISTORY_DB_FILE}");
    let blobs_rel = format!("db/{BLOBS_DB_FILE}");

    let verify_res = (|| -> Result<(), String> {
        for f in files {
            let rel = f
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "manifest entry missing path".to_string())?;
            let expected_sha = f
                .get("sha256")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("manifest entry '{rel}' missing sha256"))?;
            let mode = f.get("mode").and_then(Value::as_u64).unwrap_or(0o644) as u32 & 0o777;

            // Validate archive entry path category and component safety strictly.
            if let Some(fname) = rel.strip_prefix("state/") {
                if fname.contains('/') || !is_safe_flat_component(fname) {
                    return Err(format!(
                        "unsafe state path in backup archive: '{rel}' (must be flat filename)"
                    ));
                }
            } else if let Some(fname) = rel.strip_prefix("modules.d/") {
                if !fname.ends_with(".json") || !is_safe_flat_component(fname) {
                    return Err(format!("unsafe modules.d path in backup archive: '{rel}'"));
                }
            } else if let Some(fname) = rel.strip_prefix("module_keys/") {
                if !fname.ends_with(".hex") || !is_safe_flat_component(fname) {
                    return Err(format!("unsafe module_keys path in backup archive: '{rel}'"));
                }
            } else if let Some(rest) = rel.strip_prefix("modules_data/") {
                let Some((mod_id, sub_rel)) = rest.split_once('/') else {
                    return Err(format!(
                        "unsafe modules_data path in backup archive: '{rel}'"
                    ));
                };
                if !is_safe_flat_component(mod_id) || !is_safe_module_data_rel_path(sub_rel) {
                    return Err(format!(
                        "unsafe modules_data path in backup archive: '{rel}'"
                    ));
                }
            } else if let Some(fname) = rel.strip_prefix("wg/") {
                if !matches!(fname, "wg0.conf" | "config.json") {
                    return Err(format!("unsafe wg path in backup archive: '{rel}'"));
                }
            } else if rel == hist_rel || rel == "db/logs.db" || rel == blobs_rel {
                // Allowed SQLite DB snapshot entry
            } else {
                return Err(format!("unsupported entry path in backup archive: '{rel}'"));
            }

            let data = entries_by_path
                .get(rel)
                .ok_or_else(|| format!("manifest file '{rel}' missing from archive"))?;
            let actual_sha = sha256_hex(data);
            if !actual_sha.eq_ignore_ascii_case(expected_sha) {
                return Err(format!(
                    "SHA-256 mismatch for '{rel}': expected {expected_sha}, got {actual_sha}"
                ));
            }

            if (rel.starts_with("state/") || rel.starts_with("modules.d/") || rel == "wg/config.json")
                && rel.ends_with(".json")
            {
                let _: Value = serde_json::from_slice(data)
                    .map_err(|e| format!("corrupt JSON in '{rel}': {e}"))?;
            }
            if rel == hist_rel || rel == "db/logs.db" || rel == blobs_rel {
                let staged_db = stage.join(rel.trim_start_matches("db/"));
                let sz = data.len() as u64;
                write_bytes_atomic(&staged_db, data, 0o600)?;
                verify_sqlite_integrity(&staged_db)?;
                // Release DB bytes from RAM now that the verified copy sits in `stage`.
                entries_by_path.remove(rel);
                staged_dbs.insert(rel.to_string(), (staged_db, sz));
            }
            verified_paths.push((rel.to_string(), mode));
        }

        // Trusted-Proxy Lockout Guard: reject restore if archived blocked_ips.json overlaps any
        // active trusted proxy (from archived trusted_proxies.json or live state_dir fallback).
        if let Some(blocked_bytes) = entries_by_path.get("state/blocked_ips.json") {
            let effective_proxies = if let Some(tp_bytes) =
                entries_by_path.get("state/trusted_proxies.json")
            {
                serde_json::from_slice::<Value>(tp_bytes)
                    .map(|v| parse_trusted_proxy_cidrs_from_value(&v))
                    .unwrap_or_default()
            } else {
                load_trusted_proxy_cidrs(&state_dir.join("trusted_proxies.json"))
            };
            if !effective_proxies.is_empty() {
                if let Ok(Value::Object(bmap)) = serde_json::from_slice::<Value>(blocked_bytes) {
                    for ip_str in bmap.keys() {
                        if is_trusted_proxy_target(ip_str, &effective_proxies) {
                            return Err(format!(
                                "restore rejected: blocked_ips.json contains trusted proxy '{ip_str}'"
                            ));
                        }
                    }
                }
            }
        }

        Ok(())
    })();

    if let Err(e) = verify_res {
        let _ = fs::remove_dir_all(&stage);
        return Err(e);
    }

    Ok(VerifiedRestore {
        stage,
        schema_version: schema_ver,
        verified_paths,
        entries_by_path,
        staged_dbs,
    })
}

enum RollbackRecord {
    Existing {
        live_path: PathBuf,
        backup_path: PathBuf,
        mode: u32,
        is_db: bool,
        sidecar_backups: Vec<(PathBuf, PathBuf)>,
    },
    Created {
        live_path: PathBuf,
        is_db: bool,
    },
}

fn snapshot_target_for_rollback(
    rollback_dir: &Path,
    seq: usize,
    live_path: &Path,
    is_db: bool,
) -> Result<RollbackRecord, String> {
    if live_path.is_file() {
        let mode = {
            #[cfg(unix)]
            {
                fs::metadata(live_path)
                    .map(|m| m.permissions().mode() & 0o777)
                    .unwrap_or(0o644)
            }
            #[cfg(not(unix))]
            {
                0o644
            }
        };
        let backup_path = rollback_dir.join(format!("item-{seq}.bak"));
        fs::copy(live_path, &backup_path).map_err(|e| {
            format!(
                "pre-restore rollback snapshot '{}' failed: {e}",
                live_path.display()
            )
        })?;
        let mut sidecar_backups = Vec::new();
        if is_db {
            for (si, suffix) in ["-wal", "-shm", "-journal"].iter().enumerate() {
                let sc = PathBuf::from(format!("{}{}", live_path.display(), suffix));
                if sc.is_file() {
                    let sc_bak = rollback_dir.join(format!("item-{seq}.sc{si}.bak"));
                    if fs::copy(&sc, &sc_bak).is_ok() {
                        sidecar_backups.push((sc, sc_bak));
                    }
                }
            }
        }
        Ok(RollbackRecord::Existing {
            live_path: live_path.to_path_buf(),
            backup_path,
            mode,
            is_db,
            sidecar_backups,
        })
    } else {
        Ok(RollbackRecord::Created {
            live_path: live_path.to_path_buf(),
            is_db,
        })
    }
}

fn execute_rollback(records: &[RollbackRecord]) {
    for rec in records.iter().rev() {
        match rec {
            RollbackRecord::Existing {
                live_path,
                backup_path,
                mode,
                is_db,
                sidecar_backups,
            } => {
                if *is_db {
                    remove_sqlite_sidecars(live_path);
                }
                let _ = copy_file_atomic(backup_path, live_path, *mode);
                for (sc_live, sc_bak) in sidecar_backups {
                    let _ = copy_file_atomic(sc_bak, sc_live, 0o644);
                }
            }
            RollbackRecord::Created { live_path, is_db } => {
                let _ = fs::remove_file(live_path);
                if *is_db {
                    remove_sqlite_sidecars(live_path);
                }
            }
        }
    }
}

/// Atomically install a previously verified [`VerifiedRestore`] after checking free space
/// and capturing a pre-restore rollback snapshot.
pub(crate) fn apply_verified_restore(
    verified: VerifiedRestore,
    state_dir: &Path,
    tmp_dir: &Path,
    targets: &RestoreTargets,
) -> Result<Value, String> {
    fs::create_dir_all(state_dir).map_err(|e| format!("create state_dir failed: {e}"))?;
    verified.check_target_space(state_dir, tmp_dir, targets)?;

    // Parse restored `storage_policy.json` FIRST so DB targets resolve to restored paths.
    let pol = verified.effective_storage_policy(state_dir);
    let hist_target = resolve_restore_history_db_path(state_dir, &pol);
    let tier = tier_for_path(&hist_target);
    let logs_target =
        resolve_logs_db_path(tier, hist_target.parent().unwrap_or(state_dir), tmp_dir);
    let blobs_target = logs_target
        .parent()
        .unwrap_or(state_dir)
        .join(BLOBS_DB_FILE);
    let hist_rel = format!("db/{HISTORY_DB_FILE}");
    let blobs_rel = format!("db/{BLOBS_DB_FILE}");

    enum PlannedWrite<'a> {
        Bytes {
            dest: PathBuf,
            data: &'a [u8],
            mode: u32,
        },
        Sqlite {
            dest: PathBuf,
            staged: &'a Path,
        },
    }

    let mut plan: Vec<PlannedWrite<'_>> = Vec::with_capacity(verified.verified_paths.len());
    for (rel, mode) in &verified.verified_paths {
        if let Some(fname) = rel.strip_prefix("state/") {
            if let Some(data) = verified.entries_by_path.get(rel) {
                let effective_mode = if matches!(fname, "api_tokens.json" | "notify.json" | "wg-peers.json") {
                    0o600
                } else {
                    *mode
                };
                plan.push(PlannedWrite::Bytes {
                    dest: state_dir.join(fname),
                    data: data.as_slice(),
                    mode: effective_mode,
                });
            }
        } else if let Some(fname) = rel.strip_prefix("modules.d/") {
            if let Some(data) = verified.entries_by_path.get(rel) {
                plan.push(PlannedWrite::Bytes {
                    dest: state_dir.join("modules.d").join(fname),
                    data: data.as_slice(),
                    mode: *mode,
                });
            }
        } else if let Some(fname) = rel.strip_prefix("module_keys/") {
            if let Some(data) = verified.entries_by_path.get(rel) {
                plan.push(PlannedWrite::Bytes {
                    dest: state_dir.join("module-trusted-keys").join(fname),
                    data: data.as_slice(),
                    mode: *mode,
                });
            }
        } else if let Some(rest) = rel.strip_prefix("modules_data/") {
            if let Some((mod_id, sub_rel)) = rest.split_once('/') {
                if let Some(data) = verified.entries_by_path.get(rel) {
                    let mut dest = state_dir.join("modules").join(mod_id).join("data");
                    for comp in sub_rel.split('/') {
                        dest.push(comp);
                    }
                    let effective_mode = if is_sensitive_module_data_path(sub_rel) {
                        0o600
                    } else {
                        *mode
                    };
                    plan.push(PlannedWrite::Bytes {
                        dest,
                        data: data.as_slice(),
                        mode: effective_mode,
                    });
                }
            }
        } else if rel == "wg/wg0.conf" {
            if let Some(data) = verified.entries_by_path.get(rel) {
                plan.push(PlannedWrite::Bytes {
                    dest: targets.wg_conf_path.clone(),
                    data: data.as_slice(),
                    mode: 0o600,
                });
            }
        } else if rel == "wg/config.json" {
            if let Some(data) = verified.entries_by_path.get(rel) {
                plan.push(PlannedWrite::Bytes {
                    dest: targets.wg_sb_conf_path.clone(),
                    data: data.as_slice(),
                    mode: 0o600,
                });
            }
        } else if rel == &hist_rel {
            if let Some((staged, _)) = verified.staged_dbs.get(rel) {
                plan.push(PlannedWrite::Sqlite {
                    dest: hist_target.clone(),
                    staged: staged.as_path(),
                });
            }
        } else if rel == "db/logs.db" {
            if let Some((staged, _)) = verified.staged_dbs.get(rel) {
                plan.push(PlannedWrite::Sqlite {
                    dest: logs_target.clone(),
                    staged: staged.as_path(),
                });
            }
        } else if rel == &blobs_rel {
            if let Some((staged, _)) = verified.staged_dbs.get(rel) {
                plan.push(PlannedWrite::Sqlite {
                    dest: blobs_target.clone(),
                    staged: staged.as_path(),
                });
            }
        }
    }

    // Create private 0700 pre-restore rollback dir inside state_dir.
    let rollback_dir = state_dir.join(format!(
        ".restore-rollback.{}.{}.{}",
        std::process::id(),
        now_unix_secs(),
        next_tmp_seq()
    ));
    let _ = fs::remove_dir_all(&rollback_dir);
    fs::create_dir_all(&rollback_dir)
        .map_err(|e| format!("create rollback dir '{}' failed: {e}", rollback_dir.display()))?;
    #[cfg(unix)]
    let _ = fs::set_permissions(&rollback_dir, fs::Permissions::from_mode(0o700));

    let mut rollback_records: Vec<RollbackRecord> = Vec::with_capacity(plan.len());
    for (idx, item) in plan.iter().enumerate() {
        let (dest, is_db) = match item {
            PlannedWrite::Bytes { dest, .. } => (dest.as_path(), false),
            PlannedWrite::Sqlite { dest, .. } => (dest.as_path(), true),
        };
        match snapshot_target_for_rollback(&rollback_dir, idx, dest, is_db) {
            Ok(rec) => rollback_records.push(rec),
            Err(e) => {
                let _ = fs::remove_dir_all(&rollback_dir);
                return Err(e);
            }
        }
    }

    for (applied_count, item) in plan.iter().enumerate() {
        let step_res = match item {
            PlannedWrite::Bytes { dest, data, mode } => write_bytes_atomic(dest, data, *mode),
            PlannedWrite::Sqlite { dest, staged } => {
                // Stage db.incoming + sync_all FIRST, THEN unlink sidecars, THEN atomic rename.
                stage_sqlite_incoming(staged, dest)
                    .and_then(|(incoming, _)| commit_staged_sqlite_incoming(&incoming, dest))
            }
        };
        if let Err(e) = step_res {
            execute_rollback(&rollback_records[..applied_count.saturating_add(1).min(rollback_records.len())]);
            let _ = fs::remove_dir_all(&rollback_dir);
            return Err(format!("restore failed and rolled back cleanly: {e}"));
        }
    }

    let _ = fs::remove_dir_all(&rollback_dir);

    Ok(json!({
        "success": true,
        "dry_run": false,
        "restored_files": verified.verified_paths.len(),
        "schema_version": verified.schema_version,
    }))
}

/// Verified atomic restore from a `zorad backup` `.tar.gz` archive.
/// Verifies `manifest.json` (`schema_version`), SHA-256 of EVERY archived file,
/// Trusted-Proxy Lockout Guard, and `PRAGMA integrity_check` on `history.db`,
/// `logs.db`, and `timeslice-blobs.db` BEFORE writing live state.
pub fn run_restore(
    state_dir: &Path,
    tmp_dir: &Path,
    in_path: &Path,
    dry_run: bool,
) -> Result<Value, String> {
    let targets = RestoreTargets::for_state_dir(state_dir);
    run_restore_with_targets(state_dir, tmp_dir, in_path, dry_run, &targets)
}

pub(crate) fn run_restore_with_targets(
    state_dir: &Path,
    tmp_dir: &Path,
    in_path: &Path,
    dry_run: bool,
    targets: &RestoreTargets,
) -> Result<Value, String> {
    let verified = prepare_restore(state_dir, tmp_dir, in_path)?;
    if dry_run {
        return Ok(json!({
            "success": true,
            "dry_run": true,
            "verified_files": verified.verified_paths.len(),
            "schema_version": verified.schema_version,
        }));
    }
    apply_verified_restore(verified, state_dir, tmp_dir, targets)
}

pub(crate) fn verify_sqlite_integrity(path: &Path) -> Result<(), String> {
    let conn = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(|e| format!("open staged SQLite {} failed: {e}", path.display()))?;
    let mut stmt = conn
        .prepare("PRAGMA integrity_check")
        .map_err(|e| format!("integrity_check prepare failed: {e}"))?;
    let rows: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| format!("integrity_check query failed: {e}"))?
        .filter_map(Result::ok)
        .collect();
    if rows.len() == 1 && rows[0].eq_ignore_ascii_case("ok") {
        Ok(())
    } else {
        Err(format!(
            "SQLite integrity_check failed for {}: {}",
            path.display(),
            rows.join("; ")
        ))
    }
}

pub(crate) fn remove_sqlite_sidecars(db_path: &Path) {
    for suffix in ["-wal", "-shm", "-journal"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{}", db_path.display(), suffix)));
    }
}

/// Stage a verified SQLite file onto `<dst>.with_extension("db.incoming")` (same filesystem):
/// checks free space FIRST, streams the bytes, `sync_all`s, and sets mode `0o644` BEFORE
/// touching the live DB or its `-wal`/`-shm` sidecars.
pub(crate) fn stage_sqlite_incoming(src: &Path, dst: &Path) -> Result<(PathBuf, u64), String> {
    let src_len = fs::metadata(src)
        .map_err(|e| format!("stat source {} failed: {e}", src.display()))?
        .len();
    check_free_space_bytes(dst, src_len)?;
    let parent = dst
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("create dir {} failed: {e}", parent.display()))?;
    let incoming = dst.with_extension("db.incoming");
    let mut reader =
        fs::File::open(src).map_err(|e| format!("open source {} failed: {e}", src.display()))?;
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o644);
    let mut writer = opts
        .open(&incoming)
        .map_err(|e| format!("create incoming {} failed: {e}", incoming.display()))?;
    let copied = match std::io::copy(&mut reader, &mut writer) {
        Ok(n) => n,
        Err(e) => {
            drop(writer);
            let _ = fs::remove_file(&incoming);
            return Err(format!("copy to {} failed: {e}", incoming.display()));
        }
    };
    if let Err(e) = writer.sync_all() {
        drop(writer);
        let _ = fs::remove_file(&incoming);
        return Err(format!("fsync {} failed: {e}", incoming.display()));
    }
    drop(writer);
    #[cfg(unix)]
    let _ = fs::set_permissions(&incoming, fs::Permissions::from_mode(0o644));
    Ok((incoming, copied))
}

/// Commit a staged `<dst>.with_extension("db.incoming")` onto `dst`:
/// removes stale `-wal`/`-shm`/`-journal` sidecars ONLY AFTER staging succeeded,
/// atomically renames `incoming` -> `dst`, and fsyncs the parent directory.
pub(crate) fn commit_staged_sqlite_incoming(incoming: &Path, dst: &Path) -> Result<(), String> {
    remove_sqlite_sidecars(dst);
    if let Err(e) = fs::rename(incoming, dst) {
        let _ = fs::remove_file(incoming);
        return Err(format!("atomic replace {} failed: {e}", dst.display()));
    }
    if let Some(parent) = dst.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Ok(dir_f) = fs::File::open(parent) {
            let _ = dir_f.sync_all();
        }
    }
    Ok(())
}

/// Atomically copy a source file onto `dst` using streaming I/O (constant RAM)
/// via a temporary file in `dst`'s parent directory, `sync_all`, chmod, and `rename`.
pub(crate) fn copy_file_atomic(src: &Path, dst: &Path, mode: u32) -> Result<u64, String> {
    use std::os::unix::fs::PermissionsExt;
    let parent = dst
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("create dir {} failed: {e}", parent.display()))?;
    let fname = dst
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("zora.db");
    let tmp = parent.join(format!(
        ".{fname}.restore.tmp.{}.{}",
        std::process::id(),
        next_tmp_seq()
    ));
    let mut reader =
        fs::File::open(src).map_err(|e| format!("open source {} failed: {e}", src.display()))?;
    let mut writer = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&tmp)
        .map_err(|e| format!("create temp {} failed: {e}", tmp.display()))?;
    let copied = match std::io::copy(&mut reader, &mut writer) {
        Ok(n) => n,
        Err(e) => {
            drop(writer);
            let _ = fs::remove_file(&tmp);
            return Err(format!("copy to {} failed: {e}", tmp.display()));
        }
    };
    if let Err(e) = writer.sync_all() {
        drop(writer);
        let _ = fs::remove_file(&tmp);
        return Err(format!("fsync {} failed: {e}", tmp.display()));
    }
    drop(writer);
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(mode));
    if let Err(e) = fs::rename(&tmp, dst) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("atomic replace {} failed: {e}", dst.display()));
    }
    if let Ok(dir_f) = fs::File::open(parent) {
        let _ = dir_f.sync_all();
    }
    Ok(copied)
}

/// Strictly confine a `backuprestore` `source` path inside `<state_dir>/uploads` or
/// `<state_dir>/backups`, rejecting missing files, `..` traversal, and symlinks escaping those dirs.
pub(crate) fn resolve_confined_backup_source(
    state_dir: &Path,
    raw_source: &str,
) -> Result<PathBuf, String> {
    let trimmed = raw_source.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("source path is required".to_string());
    }
    if trimmed.contains('\\') {
        return Err("source path must not contain backslashes".to_string());
    }
    let raw_path = Path::new(trimmed);
    for comp in raw_path.components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return Err("source path traversal ('..') is forbidden".to_string());
        }
    }

    let uploads_root = state_dir.join("uploads");
    let backups_root = state_dir.join("backups");
    let allowed_roots: Vec<PathBuf> = [&uploads_root, &backups_root]
        .iter()
        .filter_map(|r| r.is_dir().then(|| fs::canonicalize(r).ok()).flatten())
        .collect();
    if allowed_roots.is_empty() {
        return Err("no uploads or backups directory exists".to_string());
    }

    let candidates: Vec<PathBuf> = if raw_path.is_absolute() {
        vec![raw_path.to_path_buf()]
    } else if trimmed.starts_with("uploads/") || trimmed.starts_with("backups/") {
        vec![state_dir.join(raw_path)]
    } else {
        vec![uploads_root.join(raw_path), backups_root.join(raw_path)]
    };

    for cand in candidates {
        let Ok(canon) = fs::canonicalize(&cand) else {
            continue;
        };
        let confined = allowed_roots
            .iter()
            .any(|root| canon.starts_with(root) && canon != *root);
        if !confined {
            return Err(format!(
                "source '{}' escapes allowed uploads/backups directories",
                trimmed
            ));
        }
        if !canon.is_file() {
            return Err(format!("source '{}' is not a regular file", trimmed));
        }
        return Ok(canon);
    }

    Err(format!(
        "backup source '{}' not found inside uploads or backups",
        trimmed
    ))
}

/// Collect a sanitized diagnostic bundle `.tar.gz`, strictly redacting all secrets,
/// API tokens, webhook URLs, and WireGuard private/preshared keys.
pub fn run_diag_bundle(state_dir: &Path, tmp_dir: &Path, out_path: &Path) -> Result<Value, String> {
    let now = now_unix_secs();
    let mut entries: Vec<TarEntry> = Vec::new();

    let doctor = run_doctor(state_dir, tmp_dir, None, None, None);
    let doctor_bytes = serde_json::to_vec_pretty(&doctor)
        .map_err(|e| format!("serialize doctor report failed: {e}"))?;
    entries.push(TarEntry {
        path: "doctor.json".to_string(),
        mode: 0o644,
        mtime: now,
        data: doctor_bytes,
    });

    // Redacted config snapshots
    if let Ok(rd) = fs::read_dir(state_dir) {
        let mut paths: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        paths.sort();
        for p in paths {
            let Some(fname) = p.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            // Never include raw secret text files.
            if matches!(
                fname,
                "honk_secret.txt" | "api_tokens.json" | "wg.key" | "wg_private.key"
            ) {
                continue;
            }
            if !fname.ends_with(".json") && fname != "version" && fname != "zorad.conf" {
                continue;
            }
            let Ok(raw) = fs::read(&p) else {
                continue;
            };
            let data = if fname.ends_with(".json") {
                match serde_json::from_slice::<Value>(&raw) {
                    Ok(mut v) => {
                        redact_secrets_recursive(&mut v);
                        serde_json::to_vec_pretty(&v).unwrap_or_default()
                    }
                    Err(_) => b"<invalid-json>".to_vec(),
                }
            } else {
                redact_text_secrets(&String::from_utf8_lossy(&raw)).into_bytes()
            };
            entries.push(TarEntry {
                path: format!("config/{fname}"),
                mode: 0o644,
                mtime: now,
                data,
            });
        }
    }

    // System procfs snapshots (best-effort)
    for (proc_path, name) in [("/proc/meminfo", "meminfo"), ("/proc/loadavg", "loadavg")] {
        if let Some(txt) = read_string_bounded(Path::new(proc_path), 64 * 1024) {
            entries.push(TarEntry {
                path: format!("proc/{name}"),
                mode: 0o644,
                mtime: now,
                data: txt.into_bytes(),
            });
        }
    }

    // Bounded log tails
    for (log_path, name) in [
        (tmp_dir.join("zora-events.log"), "zora-events.log"),
        (tmp_dir.join("zora-update.log"), "zora-update.log"),
        (state_dir.join("autodirect.log"), "autodirect.log"),
    ] {
        if let Some(txt) = read_string_bounded(&log_path, 128 * 1024) {
            entries.push(TarEntry {
                path: format!("logs/{name}"),
                mode: 0o644,
                mtime: now,
                data: redact_text_secrets(&txt).into_bytes(),
            });
        }
    }

    let mut archive = Vec::new();
    write_tar_gz(&mut archive, &entries)?;
    write_bytes_atomic(out_path, &archive, 0o600)?;
    Ok(json!({
        "success": true,
        "out": out_path.display().to_string(),
        "entries": entries.len(),
        "bytes": archive.len(),
    }))
}

/// Recursively redact secrets, tokens, webhook URLs, passwords, and WireGuard keys in JSON.
pub(crate) fn redact_secrets_recursive(val: &mut Value) {
    match val {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                let low = k.to_ascii_lowercase();
                let is_secret = low.contains("secret")
                    || low.contains("token")
                    || low.contains("password")
                    || low.contains("passwd")
                    || low.contains("private_key")
                    || low.contains("privkey")
                    || low.contains("preshared_key")
                    || low.contains("psk")
                    || low.contains("webhook")
                    || low.contains("bot_token")
                    || low.contains("bark_url")
                    || low.contains("api_key")
                    || low.contains("authorization");
                if is_secret && v.is_string() {
                    *v = json!("***REDACTED***");
                } else {
                    redact_secrets_recursive(v);
                }
            }
        }
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                redact_secrets_recursive(item);
            }
        }
        _ => {}
    }
}

fn redact_text_secrets(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let low = line.to_ascii_lowercase();
        if low.contains("secret")
            || low.contains("token")
            || low.contains("private_key")
            || low.contains("preshared")
            || low.contains("bearer ")
        {
            out.push_str("<redacted-line>\n");
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

/// Pure-Rust SHA-256 verified hot-updater (`zorad update <version>`), retiring
/// `root/usr/sbin/zora-update`. Preserves `/tmp/zora-update.lock` and
/// `/tmp/zora-update-status.json` contract. Never restarts `fw4` or `dnsmasq`.
pub fn run_update(
    raw_version: &str,
    state_dir: &Path,
    tmp_dir: &Path,
    tarball_url_opt: Option<&str>,
    sha_url_opt: Option<&str>,
    dry_run: bool,
) -> Result<Value, String> {
    let ver = raw_version.trim().trim_start_matches('v');
    if !is_valid_semver(ver) {
        return Err(format!("invalid target version: '{raw_version}'"));
    }
    let current = fs::read_to_string(state_dir.join("version"))
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| env!("CARGO_PKG_VERSION").to_string());

    let lock_path = tmp_dir.join("zora-update.lock");
    let status_path = tmp_dir.join("zora-update-status.json");
    let write_status = |state: &str, progress: u32, msg: &str, err: Option<&str>| {
        let mut doc = json!({
            "state": state,
            "progress": progress,
            "target": ver,
            "current": current,
            "message": msg,
            "ts": now_unix_secs(),
        });
        if let Some(e) = err {
            doc["error"] = json!(e);
        }
        let _ = write_json_atomic(&status_path, &doc, 0o644);
    };

    // Exclusive PID lock (stale-safe)
    if let Ok(raw_pid) = fs::read_to_string(&lock_path) {
        if let Ok(pid) = raw_pid.trim().parse::<u32>() {
            if pid > 0 && crate::state::pid_alive(pid) {
                return Err(format!("update already running (pid {pid})"));
            }
        }
        let _ = fs::remove_file(&lock_path);
    }
    {
        let mut lf = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
            .map_err(|e| format!("acquire update lock failed: {e}"))?;
        let _ = writeln!(lf, "{}", std::process::id());
    }

    let outcome = (|| -> Result<Value, String> {
        let base = format!("https://github.com/rheatin/Zora/releases/download/v{ver}");
        let tarball_url = tarball_url_opt
            .map(str::to_string)
            .unwrap_or_else(|| format!("{base}/zora-{ver}.tar.gz"));
        let sha_url = sha_url_opt
            .map(str::to_string)
            .unwrap_or_else(|| format!("{base}/zora-{ver}.tar.gz.sha256"));

        let stage = tmp_dir.join(format!("zora-update-stage-{ver}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&stage);
        fs::create_dir_all(&stage).map_err(|e| format!("create update stage failed: {e}"))?;

        let tgz_path = stage.join(format!("zora-{ver}.tar.gz"));
        let sha_path = stage.join(format!("zora-{ver}.tar.gz.sha256"));

        write_status("downloading", 20, "Downloading release bundle", None);
        fetch_url_or_local(&sha_url, &sha_path)?;
        fetch_url_or_local(&tarball_url, &tgz_path)?;

        write_status("verifying", 45, "Verifying SHA-256 digest", None);
        let sha_txt = fs::read_to_string(&sha_path)
            .map_err(|e| format!("read sha256 file failed: {e}"))?;
        let expected_sha = parse_sha256_file(&sha_txt)?;
        let tgz_bytes = fs::read(&tgz_path)
            .map_err(|e| format!("read release tarball failed: {e}"))?;
        let actual_sha = sha256_hex(&tgz_bytes);
        if !actual_sha.eq_ignore_ascii_case(&expected_sha) {
            return Err(format!(
                "SHA-256 mismatch: expected {expected_sha}, got {actual_sha}"
            ));
        }

        write_status("staging", 65, "Extracting and checking release bundle", None);
        let entries = read_tar_gz(&tgz_bytes[..])?;
        if entries.is_empty() {
            return Err("release archive is empty".to_string());
        }

        let arch = std::env::consts::ARCH;
        let arch_bin = format!("bin/zorad-{arch}-musl");
        let bin_entry = entries
            .iter()
            .find(|e| e.path.ends_with(&arch_bin) || e.path.ends_with("root/usr/sbin/zorad"));

        if dry_run {
            let _ = fs::remove_dir_all(&stage);
            write_status("done", 100, "Dry-run verification succeeded", None);
            return Ok(json!({
                "success": true,
                "dry_run": true,
                "version": ver,
                "sha256": actual_sha,
                "entries": entries.len(),
                "has_binary": bin_entry.is_some(),
            }));
        }

        write_status("installing", 80, "Installing verified files atomically", None);
        // Fail closed if the release archive lacks the target-arch zorad binary.
        let bin = bin_entry.ok_or_else(|| {
            format!("release archive does not contain target binary '{arch_bin}'")
        })?;
        let new_bin = Path::new("/usr/sbin/zorad.new");
        write_bytes_atomic(new_bin, &bin.data, 0o755)?;
        let preflight = Command::new(new_bin)
            .arg("--version")
            .output()
            .map_err(|e| format!("new zorad pre-flight failed: {e}"))?;
        if !preflight.status.success() {
            let _ = fs::remove_file(new_bin);
            return Err("new zorad --version pre-flight exited non-zero".to_string());
        }
        fs::rename(new_bin, Path::new("/usr/sbin/zorad"))
            .map_err(|e| format!("atomic swap /usr/sbin/zorad failed: {e}"))?;

        // Install frontend theme assets, ucode templates, ACLs, menus, init script, and CGI helper
        // (strictly preserving /etc/zora/*.json, and never reloading fw4 or dnsmasq).
        let installed_assets = install_release_assets(&entries, Path::new("/"))?;

        // Write version string, clear stale LuCI index/module caches, and run realip-patch.
        write_text_atomic(&state_dir.join("version"), &format!("{ver}\n"), 0o644)?;
        clear_luci_caches(tmp_dir);
        let _ = patch_dispatcher(Path::new(DEFAULT_DISPATCHER_PATH));

        write_status("restarting", 92, "Reloading Zora services", None);
        let _ = Command::new("/etc/init.d/rpcd").arg("reload").status();
        let _ = Command::new("/etc/init.d/uhttpd").arg("restart").status();
        let _ = Command::new("/etc/init.d/zorad").arg("restart").status();

        let _ = fs::remove_dir_all(&stage);
        write_status("done", 100, "Update complete", None);
        Ok(json!({
            "success": true,
            "version": ver,
            "sha256": actual_sha,
            "entries": entries.len(),
            "installed_assets": installed_assets,
        }))
    })();

    if let Err(ref e) = outcome {
        write_status("error", 100, "Update failed", Some(e));
    }
    let _ = fs::remove_file(&lock_path);
    outcome
}

/// Map a release tarball entry path (with optional `zora-<ver>/` prefix) to its
/// target root-relative destination and file mode. Preserves `/etc/zora/*.json`
/// and existing `/etc/zora/autodirect-priority.txt` (`conffiles`).
fn map_release_asset(entry_path: &str, root: &Path) -> Option<(String, u32)> {
    let trimmed = entry_path.trim_start_matches("./");
    let rel = if let Some((_, rest)) = trimmed.split_once('/') {
        if trimmed.starts_with("root/") || trimmed.starts_with("luci-theme-zora/") {
            trimmed
        } else {
            rest
        }
    } else {
        trimmed
    };

    if let Some(sub) = rel.strip_prefix("luci-theme-zora/htdocs/") {
        if !sub.is_empty() {
            return Some((format!("www/{sub}"), 0o644));
        }
    } else if let Some(sub) = rel.strip_prefix("luci-theme-zora/ucode/") {
        if !sub.is_empty() {
            return Some((format!("usr/share/ucode/luci/{sub}"), 0o644));
        }
    } else if let Some(sub) = rel.strip_prefix("luci-theme-zora/root/") {
        if !sub.is_empty() {
            let mode = if sub.starts_with("etc/uci-defaults/") {
                0o755
            } else {
                0o644
            };
            return Some((sub.to_string(), mode));
        }
    } else if let Some(sub) = rel.strip_prefix("root/") {
        if sub.is_empty()
            || sub == "usr/sbin/zorad"
            || sub == "etc/zora/version"
            || (sub.starts_with("etc/zora/") && sub.ends_with(".json"))
            || (sub == "etc/zora/autodirect-priority.txt" && root.join(sub).exists())
        {
            return None;
        }
        let mode = if sub.starts_with("etc/init.d/")
            || sub.starts_with("www/cgi-bin/")
            || sub.starts_with("usr/sbin/")
            || sub.starts_with("usr/libexec/")
        {
            0o755
        } else {
            0o644
        };
        return Some((sub.to_string(), mode));
    }
    None
}

fn ensure_dir_0755(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("mkdir {} failed: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o755));
    }
    Ok(())
}

fn install_release_assets(entries: &[TarEntry], root: &Path) -> Result<usize, String> {
    let mut count = 0usize;
    for entry in entries {
        let Some((dest_rel, mode)) = map_release_asset(&entry.path, root) else {
            continue;
        };
        let dest = root.join(&dest_rel);
        if let Some(parent) = dest.parent() {
            ensure_dir_0755(parent)?;
        }
        write_bytes_atomic(&dest, &entry.data, mode)?;
        count += 1;
    }
    Ok(count)
}

fn clear_luci_caches(tmp_dir: &Path) {
    let _ = fs::remove_dir_all(tmp_dir.join("luci-modulecache"));
    if let Ok(rd) = fs::read_dir(tmp_dir) {
        for ent in rd.flatten() {
            let name = ent.file_name();
            if name.to_string_lossy().starts_with("luci-indexcache") {
                let _ = fs::remove_file(ent.path());
            }
        }
    }
}

fn fetch_url_or_local(url: &str, dest: &Path) -> Result<(), String> {
    if let Some(local) = url.strip_prefix("file://") {
        let data = fs::read(local).map_err(|e| format!("read local {local} failed: {e}"))?;
        return write_bytes_atomic(dest, &data, 0o644);
    }
    if !url.starts_with("https://") {
        return Err(format!("refusing non-HTTPS update URL: '{url}'"));
    }
    let out = Command::new("curl")
        .args([
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-filesize",
            "67108864",
            "--connect-timeout",
            "10",
            "--max-time",
            "120",
            "-o",
            &dest.display().to_string(),
            "--",
            url,
        ])
        .output()
        .map_err(|e| format!("spawn curl failed: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "download {url} failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

fn parse_sha256_file(raw: &str) -> Result<String, String> {
    let tok = raw
        .split_whitespace()
        .next()
        .ok_or_else(|| "empty sha256 checksum file".to_string())?;
    if tok.len() == 64 && tok.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(tok.to_ascii_lowercase())
    } else {
        Err(format!("invalid sha256 digest: '{tok}'"))
    }
}

fn is_valid_semver(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 3 {
        return false;
    }
    let numeric = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    if !numeric(parts[0]) || !numeric(parts[1]) {
        return false;
    }
    let (patch, pre) = match parts[2].split_once('-') {
        Some((p, r)) => (p, Some(r)),
        None => (parts[2], None),
    };
    if !numeric(patch) {
        return false;
    }
    if let Some(r) = pre {
        if r.is_empty()
            || !r
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use zora_logs_db::{DnsLogRow, LogsDbConfig};

    #[test]
    fn test_backup_restore_and_diag_bundle_redaction_and_doctor() {
        let root = std::env::temp_dir().join(format!("zora-ops-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let state = root.join("state");
        let tmp = root.join("tmp");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&tmp).unwrap();

        write_text_atomic(&state.join("version"), "4.4.0\n", 0o644).unwrap();
        write_json_atomic(
            &state.join("notify.json"),
            &json!({"bark_url": "https://api.day.app/SUPER_SECRET_KEY", "enabled": true}),
            0o600,
        )
        .unwrap();
        write_json_atomic(
            &state.join("wg.json"),
            &json!({"private_key": "WG_PRIVATE_SECRET_KEY", "listen_port": 51820}),
            0o600,
        )
        .unwrap();
        write_json_atomic(
            &state.join("api_tokens.json"),
            &json!({"tokens": [{"hash": "RAW_TOKEN_HASH"}]}),
            0o600,
        )
        .unwrap();

        // Populate both history.db and logs.db (WAL mode).
        let hist_path = state.join(HISTORY_DB_FILE);
        let _hist = HistoryDb::open_writable(&hist_path).unwrap();
        let tier = tier_for_path(&hist_path);
        let logs_path = resolve_logs_db_path(tier, &state, &tmp);
        let mut logs = LogsDb::open(LogsDbConfig::new(&logs_path)).unwrap();
        logs.insert_dns_batch(&[DnsLogRow {
            ts: 1_767_000_000,
            client_key: "192.168.1.10".to_string(),
            domain: "example.com".to_string(),
            qtype: "A".to_string(),
            rcode: 0,
            blocked: false,
            upstream: "dnsmasq".to_string(),
            latency_ms: 1,
        }])
        .unwrap();

        // 1. Doctor passes on healthy DBs.
        let doc = run_doctor(&state, &tmp, Some("procfs"), Some(false), None);
        assert_eq!(doc["healthy"], json!(true));
        assert_eq!(doc["status"], json!("ok"));

        // 2. Backup produces SHA-256 manifest + online VACUUM INTO snapshots.
        let bak_path = root.join("backup.tar.gz");
        let bak_res = run_backup(&state, &tmp, &bak_path).unwrap();
        assert_eq!(bak_res["success"], json!(true));
        assert_eq!(bak_res["schema_version"], json!(1));

        // 3. Restore into a fresh state dir verifies SHA-256 + integrity_check on both DBs.
        let state2 = root.join("state2");
        let tmp2 = root.join("tmp2");
        fs::create_dir_all(&state2).unwrap();
        fs::create_dir_all(&tmp2).unwrap();
        let dry = run_restore(&state2, &tmp2, &bak_path, true).unwrap();
        assert_eq!(dry["dry_run"], json!(true));
        let restored = run_restore(&state2, &tmp2, &bak_path, false).unwrap();
        assert_eq!(restored["success"], json!(true));
        assert!(state2.join(HISTORY_DB_FILE).is_file());

        // 4. Diag-bundle strictly redacts secrets, tokens, and WG private keys.
        let diag_path = root.join("diag.tar.gz");
        run_diag_bundle(&state, &tmp, &diag_path).unwrap();
        let diag_entries = read_tar_gz(&fs::read(&diag_path).unwrap()[..]).unwrap();
        for e in &diag_entries {
            let text = String::from_utf8_lossy(&e.data);
            assert!(!text.contains("SUPER_SECRET_KEY"), "leaked bark secret in {}", e.path);
            assert!(!text.contains("WG_PRIVATE_SECRET_KEY"), "leaked WG key in {}", e.path);
            assert!(!text.contains("RAW_TOKEN_HASH"), "leaked api_tokens in {}", e.path);
        }

        // 5. Pure-Rust update dry-run verifies local file:// tarball + SHA-256!
        let fake_rel = root.join("zora-4.5.0.tar.gz");
        let mut tgz_buf = Vec::new();
        write_tar_gz(
            &mut tgz_buf,
            &[TarEntry {
                path: "root/etc/zora/version".to_string(),
                mode: 0o644,
                mtime: 1,
                data: b"4.5.0\n".to_vec(),
            }],
        )
        .unwrap();
        fs::write(&fake_rel, &tgz_buf).unwrap();
        let fake_sha = root.join("zora-4.5.0.tar.gz.sha256");
        fs::write(&fake_sha, format!("{}  zora-4.5.0.tar.gz\n", sha256_hex(&tgz_buf))).unwrap();

        let upd = run_update(
            "4.5.0",
            &state,
            &tmp,
            Some(&format!("file://{}", fake_rel.display())),
            Some(&format!("file://{}", fake_sha.display())),
            true,
        )
        .unwrap();
        assert_eq!(upd["success"], json!(true));
        assert_eq!(upd["dry_run"], json!(true));

        // 6. Release asset installer deploys frontend, templates, ACLs, init, CGI with exact modes
        // and never overwrites /etc/zora/*.json.
        let install_root = root.join("install-root");
        fs::create_dir_all(install_root.join("etc/zora")).unwrap();
        fs::write(install_root.join("etc/zora/ui_prefs.json"), "{\"lang\":\"zh\"}").unwrap();
        let pkg_entries = [
            TarEntry {
                path: "zora-4.5.2/luci-theme-zora/htdocs/zora-panel.html".to_string(),
                mode: 0o600,
                mtime: 1,
                data: b"<html>panel</html>".to_vec(),
            },
            TarEntry {
                path: "zora-4.5.2/luci-theme-zora/ucode/template/themes/zora/header.ut".to_string(),
                mode: 0o600,
                mtime: 1,
                data: b"header".to_vec(),
            },
            TarEntry {
                path: "zora-4.5.2/root/etc/init.d/zorad".to_string(),
                mode: 0o644,
                mtime: 1,
                data: b"#!/bin/sh\n".to_vec(),
            },
            TarEntry {
                path: "zora-4.5.2/root/usr/share/rpcd/acl.d/zora-core.json".to_string(),
                mode: 0o600,
                mtime: 1,
                data: b"{}".to_vec(),
            },
            TarEntry {
                path: "zora-4.5.2/root/etc/zora/ui_prefs.json".to_string(),
                mode: 0o644,
                mtime: 1,
                data: b"{\"lang\":\"en\"}".to_vec(),
            },
        ];
        let installed = install_release_assets(&pkg_entries, &install_root).unwrap();
        assert_eq!(installed, 4);
        assert!(install_root.join("www/zora-panel.html").is_file());
        assert!(install_root
            .join("usr/share/ucode/luci/template/themes/zora/header.ut")
            .is_file());
        assert!(install_root
            .join("usr/share/rpcd/acl.d/zora-core.json")
            .is_file());
        assert_eq!(
            fs::read_to_string(install_root.join("etc/zora/ui_prefs.json")).unwrap(),
            "{\"lang\":\"zh\"}"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_map_release_asset_preserves_existing_autodirect_priority_conffile() {
        let root = std::env::temp_dir().join(format!(
            "zora-ops-conffile-{}-{}",
            std::process::id(),
            next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("etc/zora")).unwrap();

        let entry_path = "zora-4.5.4/root/etc/zora/autodirect-priority.txt";
        // Missing on disk -> installed cleanly on first deploy.
        assert_eq!(
            map_release_asset(entry_path, &root),
            Some(("etc/zora/autodirect-priority.txt".to_string(), 0o644))
        );
        let default_entries = [TarEntry {
            path: entry_path.to_string(),
            mode: 0o644,
            mtime: 1,
            data: b"default-domain.com\n".to_vec(),
        }];
        assert_eq!(install_release_assets(&default_entries, &root).unwrap(), 1);
        assert_eq!(
            fs::read_to_string(root.join("etc/zora/autodirect-priority.txt")).unwrap(),
            "default-domain.com\n"
        );

        // User edits conffile -> subsequent release asset install must preserve it.
        fs::write(
            root.join("etc/zora/autodirect-priority.txt"),
            "custom-user-domain.org\n",
        )
        .unwrap();
        assert_eq!(map_release_asset(entry_path, &root), None);
        assert_eq!(install_release_assets(&default_entries, &root).unwrap(), 0);
        assert_eq!(
            fs::read_to_string(root.join("etc/zora/autodirect-priority.txt")).unwrap(),
            "custom-user-domain.org\n"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_backup_restore_full_coverage_blobs_l2_data_wg_and_storage_policy_order() {
        let root = std::env::temp_dir().join(format!(
            "zora-ops-fullcov-{}-{}",
            std::process::id(),
            next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&root);
        let state1 = root.join("state1");
        let tmp1 = root.join("tmp1");
        let ext_dir = root.join("ext-storage");
        let wg_src_dir = root.join("wg-src");
        fs::create_dir_all(&state1).unwrap();
        fs::create_dir_all(&tmp1).unwrap();
        fs::create_dir_all(&ext_dir).unwrap();
        fs::create_dir_all(&wg_src_dir).unwrap();

        // Point storage_policy.json to external history_db_path so restore ordering is exercised.
        let ext_hist = ext_dir.join(HISTORY_DB_FILE);
        write_json_atomic(
            &state1.join("storage_policy.json"),
            &json!({ "history_db_path": ext_hist.to_string_lossy() }),
            0o644,
        )
        .unwrap();
        write_json_atomic(&state1.join("wg-peers.json"), &json!({"p1": {"psk": "secret"}}), 0o600)
            .unwrap();
        fs::write(state1.join("module-pubkey.hex"), "a".repeat(64)).unwrap();
        fs::create_dir_all(state1.join("module-trusted-keys")).unwrap();
        fs::write(state1.join("module-trusted-keys").join("k.hex"), "b".repeat(64)).unwrap();
        fs::create_dir_all(state1.join("modules").join("ap-ssh").join("data")).unwrap();
        fs::write(
            state1.join("modules").join("ap-ssh").join("data").join("config.json"),
            "{\"host\":\"192.168.1.2\",\"key\":\"ssh-secret\"}\n",
        )
        .unwrap();

        let wg0_src = wg_src_dir.join("wg0.conf");
        let wg_sb_src = wg_src_dir.join("config.json");
        fs::write(&wg0_src, "[Interface]\nPrivateKey = TOPSECRET\n").unwrap();
        fs::write(&wg_sb_src, "{\"inbounds\":[]}\n").unwrap();

        // Seed history.db at external dir, plus logs.db and timeslice-blobs.db beside logs.db.
        let mut hdb = HistoryDb::open_writable(&ext_hist).unwrap();
        assert!(hdb.get_meta("schema_version").is_some());
        let tier = tier_for_path(&ext_hist);
        let logs_path = resolve_logs_db_path(tier, &ext_dir, &tmp1);
        let logs_db = LogsDb::open(zora_logs_db::LogsDbConfig::new(&logs_path)).unwrap();
        let blobs_path = logs_path.parent().unwrap().join(BLOBS_DB_FILE);
        let mut blob_store = BlobStore::open(&blobs_path).unwrap();
        let blob_payload = br#"{"day":"2026-04-02","slices":[10,20,30]}"#;
        blob_store
            .put("2026-04-02", blob_payload, 1_775_100_000)
            .unwrap();

        // Create consistent online snapshots and archive with BackupExtras.
        let stage = root.join("snap-stage");
        fs::create_dir_all(&stage).unwrap();
        let h_snap = stage.join(HISTORY_DB_FILE);
        let l_snap = stage.join("logs.db");
        let b_snap = stage.join(BLOBS_DB_FILE);
        hdb.vacuum_into(&h_snap).unwrap();
        logs_db.backup_into(&l_snap).unwrap();
        blob_store.backup_into(&b_snap).unwrap();
        drop(blob_store);
        drop(logs_db);
        drop(hdb);

        let bak_path = root.join("full-backup.tar.gz");
        let extras = BackupExtras {
            history_snapshot: Some(&h_snap),
            logs_snapshot: Some(&l_snap),
            blobs_snapshot: Some(&b_snap),
            wg_files: vec![("wg0.conf", wg0_src), ("config.json", wg_sb_src)],
        };
        let bak_res = run_backup_with_snapshots(&state1, &tmp1, &bak_path, &extras).unwrap();
        assert_eq!(bak_res["success"], json!(true));

        // Wipe external DBs so we prove restore writes them to the RESTORED storage_policy path!
        let _ = fs::remove_file(&ext_hist);
        remove_sqlite_sidecars(&ext_hist);
        let _ = fs::remove_file(&logs_path);
        remove_sqlite_sidecars(&logs_path);
        let _ = fs::remove_file(&blobs_path);
        remove_sqlite_sidecars(&blobs_path);

        let state2 = root.join("state2");
        let tmp2 = root.join("tmp2");
        let wg_dst_dir = root.join("wg-dst");
        fs::create_dir_all(&state2).unwrap();
        fs::create_dir_all(&tmp2).unwrap();
        let targets = RestoreTargets {
            wg_conf_path: wg_dst_dir.join("wg0.conf"),
            wg_sb_conf_path: wg_dst_dir.join("config.json"),
        };

        let res = run_restore_with_targets(&state2, &tmp2, &bak_path, false, &targets).unwrap();
        assert_eq!(res["success"], json!(true));

        // 1. storage_policy.json ordering: history.db restored to ext_hist, NOT state2/history.db!
        assert!(ext_hist.is_file(), "history.db must be restored to restored storage_policy path");
        assert!(
            !state2.join(HISTORY_DB_FILE).exists(),
            "history.db must NOT land in default state2/ when archive storage_policy points elsewhere"
        );
        verify_sqlite_integrity(&ext_hist).unwrap();

        // 2. timeslice-blobs.db restored and readable with exact blob payload.
        let expected_logs = resolve_logs_db_path(tier_for_path(&ext_hist), &ext_dir, &tmp2);
        let expected_blobs = expected_logs.parent().unwrap().join(BLOBS_DB_FILE);
        assert!(expected_blobs.is_file(), "timeslice-blobs.db must be restored");
        let ro_blobs = BlobStore::open_read_only(&expected_blobs).unwrap();
        assert_eq!(
            ro_blobs.get("2026-04-02").unwrap().as_deref(),
            Some(blob_payload.as_slice())
        );
        drop(ro_blobs);

        // 3. L2 module persistent data + trust keys restored with strict modes.
        let restored_mod_cfg = state2
            .join("modules")
            .join("ap-ssh")
            .join("data")
            .join("config.json");
        assert_eq!(
            fs::read_to_string(&restored_mod_cfg).unwrap(),
            "{\"host\":\"192.168.1.2\",\"key\":\"ssh-secret\"}\n"
        );
        #[cfg(unix)]
        {
            assert_eq!(
                fs::metadata(&restored_mod_cfg).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(state2.join("wg-peers.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&targets.wg_conf_path)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&targets.wg_sb_conf_path)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        assert_eq!(
            fs::read_to_string(state2.join("module-pubkey.hex")).unwrap(),
            "a".repeat(64)
        );
        assert_eq!(
            fs::read_to_string(state2.join("module-trusted-keys").join("k.hex")).unwrap(),
            "b".repeat(64)
        );
        assert_eq!(
            fs::read_to_string(&targets.wg_conf_path).unwrap(),
            "[Interface]\nPrivateKey = TOPSECRET\n"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_restore_rejects_sha256_tamper_and_corrupt_sqlite() {
        let root = std::env::temp_dir().join(format!(
            "zora-ops-tamper-{}-{}",
            std::process::id(),
            next_tmp_seq()
        ));
        let _ = fs::remove_dir_all(&root);
        let state1 = root.join("state1");
        let tmp1 = root.join("tmp1");
        let state2 = root.join("state2");
        let tmp2 = root.join("tmp2");
        fs::create_dir_all(&state1).unwrap();
        fs::create_dir_all(&tmp1).unwrap();
        fs::create_dir_all(&state2).unwrap();
        fs::create_dir_all(&tmp2).unwrap();

        write_json_atomic(&state1.join("names.json"), &json!({"aa:bb:cc:dd:ee:01": "Original"}), 0o644)
            .unwrap();
        let _hdb = HistoryDb::open_writable(&state1.join(HISTORY_DB_FILE)).unwrap();

        // Seed sentinel live state in state2 that MUST NOT be mutated on rejected restores.
        write_json_atomic(&state2.join("names.json"), &json!({"live": "untouched"}), 0o644).unwrap();
        write_json_atomic(
            &state2.join("trusted_proxies.json"),
            &json!({"10.0.0.5": true}),
            0o644,
        )
        .unwrap();

        let good_bak = root.join("good.tar.gz");
        run_backup(&state1, &tmp1, &good_bak).unwrap();
        let orig_entries = read_tar_gz(&fs::read(&good_bak).unwrap()[..]).unwrap();

        // 1. Tamper 1 byte in state/names.json without updating manifest.json -> SHA-256 mismatch.
        let mut tampered_entries = orig_entries.clone();
        for e in &mut tampered_entries {
            if e.path == "state/names.json" {
                e.data[0] ^= 0x01;
            }
        }
        let tampered_path = root.join("tampered.tar.gz");
        let mut buf = Vec::new();
        write_tar_gz(&mut buf, &tampered_entries).unwrap();
        fs::write(&tampered_path, &buf).unwrap();

        let err1 = run_restore(&state2, &tmp2, &tampered_path, false).unwrap_err();
        assert!(
            err1.contains("SHA-256 mismatch"),
            "expected SHA-256 mismatch error, got: {err1}"
        );
        assert_eq!(
            fs::read_to_string(state2.join("names.json")).unwrap(),
            "{\"live\":\"untouched\"}\n"
        );

        // 2. Replace db/history.db with corrupt header AND update manifest SHA-256 -> integrity_check fails.
        let corrupt_bytes = b"NOT A VALID SQLITE FILE HEADER 1234567890".to_vec();
        let corrupt_sha = sha256_hex(&corrupt_bytes);
        let mut corrupt_entries = orig_entries.clone();
        let hist_rel = format!("db/{HISTORY_DB_FILE}");
        for e in &mut corrupt_entries {
            if e.path == hist_rel {
                e.data = corrupt_bytes.clone();
            } else if e.path == "manifest.json" {
                let mut mf: Value = serde_json::from_slice(&e.data).unwrap();
                if let Some(arr) = mf.get_mut("files").and_then(Value::as_array_mut) {
                    for item in arr.iter_mut() {
                        if item.get("path").and_then(Value::as_str) == Some(hist_rel.as_str()) {
                            item["sha256"] = json!(corrupt_sha);
                            item["size"] = json!(corrupt_bytes.len());
                        }
                    }
                }
                e.data = serde_json::to_vec_pretty(&mf).unwrap();
            }
        }
        let corrupt_path = root.join("corrupt-db.tar.gz");
        let mut buf2 = Vec::new();
        write_tar_gz(&mut buf2, &corrupt_entries).unwrap();
        fs::write(&corrupt_path, &buf2).unwrap();

        let err2 = run_restore(&state2, &tmp2, &corrupt_path, false).unwrap_err();
        assert!(
            err2.contains("SQLite") || err2.contains("integrity_check"),
            "expected SQLite integrity error, got: {err2}"
        );
        assert_eq!(
            fs::read_to_string(state2.join("names.json")).unwrap(),
            "{\"live\":\"untouched\"}\n"
        );

        // 3. Trusted-Proxy Lockout Guard: archive blocking live trusted proxy 10.0.0.5 is rejected.
        let blocked_bytes = b"{\"10.0.0.5\":{\"note\":\"lockout\"}}\n".to_vec();
        let blocked_sha = sha256_hex(&blocked_bytes);
        let manifest = json!({
            "schema_version": BACKUP_SCHEMA_VERSION,
            "zora_version": env!("CARGO_PKG_VERSION"),
            "created_ts": 1_775_000_000u64,
            "files": [
                { "path": "state/blocked_ips.json", "sha256": blocked_sha, "size": blocked_bytes.len(), "mode": 0o644 }
            ]
        });
        let lockout_path = root.join("lockout.tar.gz");
        let mut buf3 = Vec::new();
        write_tar_gz(
            &mut buf3,
            &[
                TarEntry {
                    path: "manifest.json".to_string(),
                    mode: 0o644,
                    mtime: 1,
                    data: serde_json::to_vec(&manifest).unwrap(),
                },
                TarEntry {
                    path: "state/blocked_ips.json".to_string(),
                    mode: 0o644,
                    mtime: 1,
                    data: blocked_bytes,
                },
            ],
        )
        .unwrap();
        fs::write(&lockout_path, &buf3).unwrap();

        let err3 = run_restore(&state2, &tmp2, &lockout_path, false).unwrap_err();
        assert!(
            err3.contains("trusted proxy"),
            "expected trusted proxy lockout error, got: {err3}"
        );
        assert!(!state2.join("blocked_ips.json").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_sandbox_restore_isolates_default_etc_zora_and_wg_targets() {
        let root = std::env::temp_dir().join(format!("zora-ops-sandbox-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sandbox = root.join("rehearsal");
        let tmp_dir = root.join("tmp");
        fs::create_dir_all(&sandbox).unwrap();
        fs::create_dir_all(&tmp_dir).unwrap();

        let pol = StoragePolicy {
            history_db_path: "/etc/zora/history.db".to_string(),
            ..StoragePolicy::default()
        };
        assert_eq!(
            resolve_restore_history_db_path(&sandbox, &pol),
            sandbox.join(HISTORY_DB_FILE)
        );
        let targets = RestoreTargets::for_state_dir(&sandbox);
        assert_eq!(targets.wg_conf_path, sandbox.join("wg").join("wg0.conf"));
        assert_eq!(
            targets.wg_sb_conf_path,
            sandbox.join("wg").join("config.json")
        );

        let prod_targets = RestoreTargets::for_state_dir(Path::new("/etc/zora"));
        assert_eq!(
            prod_targets.wg_conf_path,
            PathBuf::from("/etc/wg-home/wg0.conf")
        );
        assert_eq!(
            prod_targets.wg_sb_conf_path,
            PathBuf::from("/etc/wg-home/config.json")
        );

        // End-to-end sandbox restore with archived storage_policy pointing at /etc/zora/history.db + wg/wg0.conf.
        let src_db_dir = root.join("src_dbs");
        fs::create_dir_all(&src_db_dir).unwrap();
        let src_hist = src_db_dir.join(HISTORY_DB_FILE);
        let hdb = HistoryDb::open_writable(&src_hist).unwrap();
        drop(hdb);
        let hist_bytes = fs::read(&src_hist).unwrap();
        let pol_bytes = br#"{"history_db_path":"/etc/zora/history.db","traffic_1m_days":90}"#.to_vec();
        let wg_bytes = b"[Interface]\nPrivateKey = sandbox-test\n".to_vec();

        let manifest = json!({
            "schema_version": BACKUP_SCHEMA_VERSION,
            "zora_version": env!("CARGO_PKG_VERSION"),
            "created_ts": 1_775_000_000u64,
            "files": [
                { "path": "state/storage_policy.json", "sha256": sha256_hex(&pol_bytes), "size": pol_bytes.len(), "mode": 0o644 },
                { "path": "db/history.db", "sha256": sha256_hex(&hist_bytes), "size": hist_bytes.len(), "mode": 0o644 },
                { "path": "wg/wg0.conf", "sha256": sha256_hex(&wg_bytes), "size": wg_bytes.len(), "mode": 0o600 }
            ]
        });
        let bak_path = root.join("sandbox.tar.gz");
        let mut tar_buf = Vec::new();
        write_tar_gz(
            &mut tar_buf,
            &[
                TarEntry {
                    path: "manifest.json".to_string(),
                    mode: 0o644,
                    mtime: 1,
                    data: serde_json::to_vec(&manifest).unwrap(),
                },
                TarEntry {
                    path: "state/storage_policy.json".to_string(),
                    mode: 0o644,
                    mtime: 1,
                    data: pol_bytes,
                },
                TarEntry {
                    path: "db/history.db".to_string(),
                    mode: 0o644,
                    mtime: 1,
                    data: hist_bytes,
                },
                TarEntry {
                    path: "wg/wg0.conf".to_string(),
                    mode: 0o600,
                    mtime: 1,
                    data: wg_bytes.clone(),
                },
            ],
        )
        .unwrap();
        fs::write(&bak_path, &tar_buf).unwrap();

        let res = run_restore(&sandbox, &tmp_dir, &bak_path, false).unwrap();
        assert_eq!(res["success"], json!(true));
        assert!(sandbox.join(HISTORY_DB_FILE).is_file());
        verify_sqlite_integrity(&sandbox.join(HISTORY_DB_FILE)).unwrap();
        assert_eq!(fs::read(sandbox.join("wg").join("wg0.conf")).unwrap(), wg_bytes);

        let _ = fs::remove_dir_all(&root);
    }
}
