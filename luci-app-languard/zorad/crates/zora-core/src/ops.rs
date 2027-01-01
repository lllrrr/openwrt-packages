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
use zora_logs_db::LogsDb;

use crate::ctnetlink_bridge::{detect_router_flow_offload, flow_offload_json, DEFAULT_FIREWALL_UCI_PATH};
use crate::history_db::{HistoryDb, HISTORY_DB_FILE};
use crate::logs_bridge::resolve_logs_db_path;
use crate::realip::{patch_dispatcher, DEFAULT_DISPATCHER_PATH};
use crate::state::{
    classify_storage_tier, free_mb_for_path, now_unix_secs, read_meminfo, read_storage_policy,
    read_string_bounded, resolve_history_db_path, StorageTier,
};

fn tier_for_path(path: &Path) -> StorageTier {
    let mem_mb = read_meminfo().total_kb / 1024;
    classify_storage_tier(mem_mb, free_mb_for_path(path))
}
use crate::ustar::{read_tar_gz, validate_tar_path, write_tar_gz, TarEntry};
use crate::write_util::{next_tmp_seq, write_bytes_atomic, write_json_atomic, write_text_atomic};

pub const BACKUP_SCHEMA_VERSION: u32 = 1;
const USTAR_BLOCK_SIZE: usize = 512;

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

/// Consistent online backup of state JSONs + `history.db` (via `VACUUM INTO`) +
/// `logs.db` (via `LogsDb::backup_into`) with SHA-256 `manifest.json`, streamed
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

        run_backup_with_snapshots(
            state_dir,
            tmp_dir,
            out_path,
            hist_snap.as_deref(),
            logs_snap.as_deref(),
        )
    })();

    let _ = fs::remove_dir_all(&stage);
    result
}

/// Stream a backup `.tar.gz` directly to a temp file beside `out_path` using pre-created
/// consistent snapshots of `history.db` and `logs.db` (so RPC callers serialize under their
/// live DB mutexes without opening competing handles).
pub(crate) fn run_backup_with_snapshots(
    state_dir: &Path,
    _tmp_dir: &Path,
    out_path: &Path,
    history_snap: Option<&Path>,
    logs_snap: Option<&Path>,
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

    if let Some(snap) = history_snap.filter(|p| p.is_file()) {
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

    if let Some(snap) = logs_snap.filter(|p| p.is_file()) {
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
            || matches!(fname, "version" | "autodirect-priority.txt" | "zorad.conf");
        if !include {
            continue;
        }
        let (digest, size) = sha256_file_streaming(&p)?;
        let rel = format!("state/{fname}");
        let mode = if fname == "api_tokens.json" || fname == "notify.json" {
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

    // Optional modules.d/*.json manifests
    let mdir = state_dir.join("modules.d");
    if mdir.is_dir() {
        let mut mfiles: Vec<PathBuf> = fs::read_dir(&mdir)
            .map(|rd| rd.flatten().map(|e| e.path()).collect())
            .unwrap_or_default();
        mfiles.sort();
        for p in mfiles {
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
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
    /// Verify sufficient free space on `state_dir` (and external `history.db` / `logs.db` mounts)
    /// before closing live DB handles or overwriting live files.
    pub(crate) fn check_target_space(&self, state_dir: &Path, tmp_dir: &Path) -> Result<(), String> {
        let pol = read_storage_policy(state_dir);
        let hist_target = resolve_history_db_path(state_dir, &pol);
        let tier = tier_for_path(&hist_target);
        let logs_target =
            resolve_logs_db_path(tier, hist_target.parent().unwrap_or(state_dir), tmp_dir);

        let mut state_bytes = 0u64;
        let mut hist_bytes = 0u64;
        let mut logs_bytes = 0u64;
        for (rel, _) in &self.verified_paths {
            if rel.starts_with("state/") || rel.starts_with("modules.d/") {
                if let Some(data) = self.entries_by_path.get(rel) {
                    state_bytes = state_bytes.saturating_add(data.len() as u64);
                }
            } else if rel == &format!("db/{HISTORY_DB_FILE}") {
                if let Some((_, sz)) = self.staged_dbs.get(rel) {
                    hist_bytes = hist_bytes.saturating_add(*sz);
                }
            } else if rel == "db/logs.db" {
                if let Some((_, sz)) = self.staged_dbs.get(rel) {
                    logs_bytes = logs_bytes.saturating_add(*sz);
                }
            }
        }

        let hist_parent = hist_target.parent().unwrap_or(state_dir);
        let logs_parent = logs_target.parent().unwrap_or(state_dir);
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
        check_free_space_bytes(state_dir, state_bytes)
    }
}

/// Decompress and verify a backup archive ONCE (manifest schema, SHA-256 of every file,
/// JSON syntax, and SQLite `PRAGMA integrity_check` in a private staging dir).
pub(crate) fn prepare_restore(
    _state_dir: &Path,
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
            let data = entries_by_path
                .get(rel)
                .ok_or_else(|| format!("manifest file '{rel}' missing from archive"))?;
            let actual_sha = sha256_hex(data);
            if !actual_sha.eq_ignore_ascii_case(expected_sha) {
                return Err(format!(
                    "SHA-256 mismatch for '{rel}': expected {expected_sha}, got {actual_sha}"
                ));
            }

            if rel.starts_with("state/") && rel.ends_with(".json") {
                let _: Value = serde_json::from_slice(data)
                    .map_err(|e| format!("corrupt JSON in '{rel}': {e}"))?;
            }
            if rel == hist_rel || rel == "db/logs.db" {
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

/// Atomically install a previously verified [`VerifiedRestore`] after checking free space.
pub(crate) fn apply_verified_restore(
    verified: VerifiedRestore,
    state_dir: &Path,
    tmp_dir: &Path,
) -> Result<Value, String> {
    fs::create_dir_all(state_dir).map_err(|e| format!("create state_dir failed: {e}"))?;
    verified.check_target_space(state_dir, tmp_dir)?;

    let pol = read_storage_policy(state_dir);
    let hist_target = resolve_history_db_path(state_dir, &pol);
    let tier = tier_for_path(&hist_target);
    let logs_target =
        resolve_logs_db_path(tier, hist_target.parent().unwrap_or(state_dir), tmp_dir);
    let hist_rel = format!("db/{HISTORY_DB_FILE}");

    for (rel, mode) in &verified.verified_paths {
        if let Some(fname) = rel.strip_prefix("state/") {
            if let Some(data) = verified.entries_by_path.get(rel) {
                write_bytes_atomic(&state_dir.join(fname), data, *mode)?;
            }
        } else if let Some(fname) = rel.strip_prefix("modules.d/") {
            if let Some(data) = verified.entries_by_path.get(rel) {
                let mdir = state_dir.join("modules.d");
                fs::create_dir_all(&mdir)
                    .map_err(|e| format!("create modules.d failed: {e}"))?;
                write_bytes_atomic(&mdir.join(fname), data, *mode)?;
            }
        } else if rel == &hist_rel {
            if let Some((staged, _)) = verified.staged_dbs.get(rel) {
                remove_sqlite_sidecars(&hist_target);
                copy_file_atomic(staged, &hist_target, 0o644)?;
            }
        } else if rel == "db/logs.db" {
            if let Some((staged, _)) = verified.staged_dbs.get(rel) {
                remove_sqlite_sidecars(&logs_target);
                copy_file_atomic(staged, &logs_target, 0o644)?;
            }
        }
    }

    Ok(json!({
        "success": true,
        "dry_run": false,
        "restored_files": verified.verified_paths.len(),
        "schema_version": verified.schema_version,
    }))
}

/// Verified atomic restore from a `zorad backup` `.tar.gz` archive.
/// Verifies `manifest.json` (`schema_version`), SHA-256 of EVERY archived file,
/// and `PRAGMA integrity_check` on `history.db` and `logs.db` BEFORE writing live state.
pub fn run_restore(
    state_dir: &Path,
    tmp_dir: &Path,
    in_path: &Path,
    dry_run: bool,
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
    apply_verified_restore(verified, state_dir, tmp_dir)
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
}
