//! Pure-Rust Ops & Lifecycle commands (`doctor`, `backup`, `restore`, `diag-bundle`, `update`).
//!
//! Zero new external crate dependencies: uses `sha2`, `flate2`, `rusqlite`, `zora-logs-db`,
//! and our hardened POSIX `ustar` codec. Never reloads `fw4` or `dnsmasq`.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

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
use crate::ustar::{read_tar_gz, write_tar_gz, TarEntry};
use crate::write_util::{write_bytes_atomic, write_json_atomic, write_text_atomic};

pub const BACKUP_SCHEMA_VERSION: u32 = 1;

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
/// `logs.db` (via `LogsDb::backup_into`) with SHA-256 `manifest.json`.
/// Never uses raw `cp` on active WAL databases.
pub fn run_backup(state_dir: &Path, tmp_dir: &Path, out_path: &Path) -> Result<Value, String> {
    if !state_dir.is_dir() {
        return Err(format!("state_dir does not exist: {}", state_dir.display()));
    }
    let now = now_unix_secs();
    let stage = tmp_dir.join(format!("zora-backup-stage-{}-{now}", std::process::id()));
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| format!("create backup staging dir failed: {e}"))?;

    let result = (|| -> Result<Value, String> {
        let mut entries: Vec<TarEntry> = Vec::new();
        let mut manifest_files: Vec<Value> = Vec::new();

        // 1. Online consistent snapshot of history.db via VACUUM INTO
        let pol = read_storage_policy(state_dir);
        let hist_path = resolve_history_db_path(state_dir, &pol);
        if hist_path.is_file() {
            let snap = stage.join(HISTORY_DB_FILE);
            let mut db = HistoryDb::open_writable(&hist_path)?;
            db.vacuum_into(&snap)?;
            let data = fs::read(&snap).map_err(|e| format!("read history snapshot failed: {e}"))?;
            let digest = sha256_hex(&data);
            manifest_files.push(json!({
                "path": format!("db/{HISTORY_DB_FILE}"),
                "sha256": digest,
                "size": data.len(),
                "mode": 0o644u32,
            }));
            entries.push(TarEntry {
                path: format!("db/{HISTORY_DB_FILE}"),
                mode: 0o644,
                mtime: now,
                data,
            });
        }

        // 2. Online consistent snapshot of logs.db via LogsDb::backup_into
        let tier = tier_for_path(&hist_path);
        let hist_dir = hist_path.parent().unwrap_or(state_dir);
        let logs_path = resolve_logs_db_path(tier, hist_dir, tmp_dir);
        if logs_path.is_file() {
            let snap = stage.join("logs.db");
            let db = LogsDb::open(zora_logs_db::LogsDbConfig::new(&logs_path))
                .map_err(|e| format!("open logs.db for backup failed: {e}"))?;
            db.backup_into(&snap)
                .map_err(|e| format!("logs.db backup_into failed: {e}"))?;
            let data = fs::read(&snap).map_err(|e| format!("read logs snapshot failed: {e}"))?;
            let digest = sha256_hex(&data);
            manifest_files.push(json!({
                "path": "db/logs.db",
                "sha256": digest,
                "size": data.len(),
                "mode": 0o644u32,
            }));
            entries.push(TarEntry {
                path: "db/logs.db".to_string(),
                mode: 0o644,
                mtime: now,
                data,
            });
        }

        // 3. State config files under state_dir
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
            let data = fs::read(&p).map_err(|e| format!("read {} failed: {e}", p.display()))?;
            let rel = format!("state/{fname}");
            let mode = if fname == "api_tokens.json" || fname == "notify.json" {
                0o600
            } else {
                0o644
            };
            let digest = sha256_hex(&data);
            manifest_files.push(json!({
                "path": rel,
                "sha256": digest,
                "size": data.len(),
                "mode": mode,
            }));
            entries.push(TarEntry {
                path: rel,
                mode,
                mtime: now,
                data,
            });
        }

        // 4. Optional modules.d/*.json manifests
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
                    let data = fs::read(&p).map_err(|e| format!("read module manifest failed: {e}"))?;
                    let rel = format!("modules.d/{fname}");
                    let digest = sha256_hex(&data);
                    manifest_files.push(json!({
                        "path": rel,
                        "sha256": digest,
                        "size": data.len(),
                        "mode": 0o644u32,
                    }));
                    entries.push(TarEntry {
                        path: rel,
                        mode: 0o644,
                        mtime: now,
                        data,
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
        entries.insert(
            0,
            TarEntry {
                path: "manifest.json".to_string(),
                mode: 0o644,
                mtime: now,
                data: manifest_bytes,
            },
        );

        let mut archive_buf = Vec::new();
        write_tar_gz(&mut archive_buf, &entries)?;
        write_bytes_atomic(out_path, &archive_buf, 0o600)?;
        Ok(json!({
            "success": true,
            "out": out_path.display().to_string(),
            "schema_version": BACKUP_SCHEMA_VERSION,
            "files": manifest_files.len(),
            "bytes": archive_buf.len(),
        }))
    })();

    let _ = fs::remove_dir_all(&stage);
    result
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
    let raw = fs::read(in_path).map_err(|e| format!("read backup archive failed: {e}"))?;
    let entries = read_tar_gz(&raw[..])?;
    let by_path: std::collections::BTreeMap<&str, &TarEntry> =
        entries.iter().map(|e| (e.path.as_str(), e)).collect();

    let manifest_entry = by_path
        .get("manifest.json")
        .ok_or_else(|| "backup archive missing manifest.json".to_string())?;
    let manifest: Value = serde_json::from_slice(&manifest_entry.data)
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
        now_unix_secs()
    ));
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| format!("create restore staging dir failed: {e}"))?;

    let result = (|| -> Result<Value, String> {
        // 1. Verify EVERY listed file's SHA-256 and validate JSON / SQLite integrity in staging.
        let mut verified_paths: Vec<(String, u32)> = Vec::new();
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
            let entry = by_path
                .get(rel)
                .ok_or_else(|| format!("manifest file '{rel}' missing from archive"))?;
            let actual_sha = sha256_hex(&entry.data);
            if !actual_sha.eq_ignore_ascii_case(expected_sha) {
                return Err(format!(
                    "SHA-256 mismatch for '{rel}': expected {expected_sha}, got {actual_sha}"
                ));
            }

            if rel.starts_with("state/") && rel.ends_with(".json") {
                let _: Value = serde_json::from_slice(&entry.data)
                    .map_err(|e| format!("corrupt JSON in '{rel}': {e}"))?;
            }
            if rel == format!("db/{HISTORY_DB_FILE}") || rel == "db/logs.db" {
                let staged_db = stage.join(rel.trim_start_matches("db/"));
                write_bytes_atomic(&staged_db, &entry.data, 0o600)?;
                verify_sqlite_integrity(&staged_db)?;
            }
            verified_paths.push((rel.to_string(), mode));
        }

        if dry_run {
            return Ok(json!({
                "success": true,
                "dry_run": true,
                "verified_files": verified_paths.len(),
                "schema_version": schema_ver,
            }));
        }

        // 2. Atomically install verified files (cleaning stale -wal/-shm before swapping DBs).
        fs::create_dir_all(state_dir).map_err(|e| format!("create state_dir failed: {e}"))?;
        let pol = read_storage_policy(state_dir);
        let hist_target = resolve_history_db_path(state_dir, &pol);
        let tier = tier_for_path(&hist_target);
        let logs_target =
            resolve_logs_db_path(tier, hist_target.parent().unwrap_or(state_dir), tmp_dir);

        for (rel, mode) in &verified_paths {
            let entry = by_path[rel.as_str()];
            if let Some(fname) = rel.strip_prefix("state/") {
                write_bytes_atomic(&state_dir.join(fname), &entry.data, *mode)?;
            } else if let Some(fname) = rel.strip_prefix("modules.d/") {
                let mdir = state_dir.join("modules.d");
                fs::create_dir_all(&mdir)
                    .map_err(|e| format!("create modules.d failed: {e}"))?;
                write_bytes_atomic(&mdir.join(fname), &entry.data, *mode)?;
            } else if rel == &format!("db/{HISTORY_DB_FILE}") {
                remove_sqlite_sidecars(&hist_target);
                write_bytes_atomic(&hist_target, &entry.data, 0o644)?;
            } else if rel == "db/logs.db" {
                remove_sqlite_sidecars(&logs_target);
                write_bytes_atomic(&logs_target, &entry.data, 0o644)?;
            }
        }

        Ok(json!({
            "success": true,
            "dry_run": false,
            "restored_files": verified_paths.len(),
            "schema_version": schema_ver,
        }))
    })();

    let _ = fs::remove_dir_all(&stage);
    result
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
        now_unix_secs()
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
/// target root-relative destination and file mode. Preserves `/etc/zora/*.json`.
fn map_release_asset(entry_path: &str) -> Option<(String, u32)> {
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
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o755));
    }
    Ok(())
}

fn install_release_assets(entries: &[TarEntry], root: &Path) -> Result<usize, String> {
    let mut count = 0usize;
    for entry in entries {
        let Some((dest_rel, mode)) = map_release_asset(&entry.path) else {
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
            "--connect-timeout",
            "10",
            "--max-time",
            "120",
            "-o",
            &dest.display().to_string(),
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
}
