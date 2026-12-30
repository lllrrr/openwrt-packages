//! Atomic package installer and rollback manager (fail-closed by default).
//!
//! Layout below an install root:
//! - `<root>/.staging/<id>` — staging directory before activation
//! - `<root>/<id>` — active module package
//! - `<root>/.prev/<id>` — previous active package for automatic rollback
//!
//! Package digest: SHA-256 over all payload files except root `manifest.json`,
//! sorted by UTF-8 relative path and framed as
//! `len(path)||path||exec_bit||len(bytes)||bytes` (u64 big-endian lengths;
//! `exec_bit` is 1 when any 0o111 mode bit is set). Duplicate paths are rejected.
//!
//! Security hardening:
//! - source traversal uses `openat` with `O_NOFOLLOW` / `O_NONBLOCK` / `fstat`
//!   and strict depth/file-count/per-file/total-byte caps (no path TOCTOU or
//!   unbounded RAM reads),
//! - signature verification is required by default; unsigned packages require
//!   the explicit `.allow_unsigned(true)` development opt-in,
//! - signing material is verified before any `.staging` directory is created.

use std::collections::BTreeMap;
use std::ffi::{CStr, CString};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sha2::{Digest, Sha256};

use crate::error::ModuleError;
use crate::manifest::{is_safe_relative_path, is_valid_module_id, ModuleManifest};
use crate::verifier::{hex_encode, Verifier};

pub const PACKAGE_MAX_DEPTH: usize = 16;
pub const PACKAGE_MAX_FILES: usize = 256;
pub const PACKAGE_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const PACKAGE_MAX_TOTAL_BYTES: usize = 8 * 1024 * 1024;

/// Compute the canonical package digest including the executable bit (0o111).
/// Returns `EINVAL` on duplicate payload paths instead of overwriting silently.
pub fn package_sha256(files: &[(String, Vec<u8>, u32)]) -> Result<String, ModuleError> {
    let mut sorted: BTreeMap<&str, (&[u8], u32)> = BTreeMap::new();
    for (path, bytes, mode) in files {
        if sorted
            .insert(path.as_str(), (bytes.as_slice(), *mode))
            .is_some()
        {
            return Err(ModuleError::einval(format!(
                "duplicate package path '{path}' in digest input"
            )));
        }
    }
    let mut hasher = Sha256::new();
    for (path, (bytes, mode)) in sorted {
        hasher.update((path.len() as u64).to_be_bytes());
        hasher.update(path.as_bytes());
        hasher.update([u8::from(mode & 0o111 != 0)]);
        hasher.update((bytes.len() as u64).to_be_bytes());
        hasher.update(bytes);
    }
    Ok(hex_encode(&hasher.finalize()))
}

struct ReadState {
    files: usize,
    total_bytes: usize,
}

struct DirGuard(*mut libc::DIR);

impl Drop for DirGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
}

fn path_cstring(path: &Path) -> Result<CString, ModuleError> {
    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| ModuleError::einval("path contains NUL byte"))
}

fn open_dir_nofollow(path: &Path, context: &str) -> Result<File, ModuleError> {
    let c = path_cstring(path)?;
    let fd = unsafe {
        libc::open(
            c.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        let err = std::io::Error::last_os_error();
        if matches!(err.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) {
            return Err(ModuleError::einval(format!(
                "{context}: not a real directory (symlink rejected): {}",
                path.display()
            )));
        }
        return Err(ModuleError::from_io(context, err));
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn open_dir_at(dirfd: libc::c_int, name: &CString) -> Result<File, ModuleError> {
    let fd = unsafe {
        libc::openat(
            dirfd,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ELOOP) {
            return Err(ModuleError::einval("symlinks are not allowed in module packages"));
        }
        return Err(ModuleError::from_io("openat package directory", err));
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn open_file_at(dirfd: libc::c_int, name: &CString) -> Result<File, ModuleError> {
    let fd = unsafe {
        libc::openat(
            dirfd,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ELOOP) {
            return Err(ModuleError::einval("symlinks are not allowed in module packages"));
        }
        return Err(ModuleError::from_io("openat package file", err));
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn fstatat_kind(dirfd: libc::c_int, name: &CString) -> Result<libc::mode_t, ModuleError> {
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::fstatat(
            dirfd,
            name.as_ptr(),
            &mut st,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if rc != 0 {
        return Err(ModuleError::from_io(
            "fstatat package entry",
            std::io::Error::last_os_error(),
        ));
    }
    Ok(st.st_mode & libc::S_IFMT)
}

fn read_package_tree(source_dir: &Path, out: &mut Vec<(String, Vec<u8>, u32)>) -> Result<(), ModuleError> {
    let root = open_dir_nofollow(source_dir, "open package source")?;
    let mut state = ReadState {
        files: 0,
        total_bytes: 0,
    };
    read_dir_fd(
        root.as_raw_fd(),
        "",
        0,
        &mut state,
        out,
    )?;
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(())
}

fn read_dir_fd(
    dirfd: libc::c_int,
    prefix: &str,
    depth: usize,
    state: &mut ReadState,
    out: &mut Vec<(String, Vec<u8>, u32)>,
) -> Result<(), ModuleError> {
    if depth > PACKAGE_MAX_DEPTH {
        return Err(ModuleError::einval(format!(
            "package nesting exceeds maximum depth {PACKAGE_MAX_DEPTH}"
        )));
    }
    let dup = unsafe { libc::fcntl(dirfd, libc::F_DUPFD_CLOEXEC, 0) };
    if dup < 0 {
        return Err(ModuleError::from_io(
            "dup directory fd",
            std::io::Error::last_os_error(),
        ));
    }
    let dir = unsafe { libc::fdopendir(dup) };
    if dir.is_null() {
        let err = std::io::Error::last_os_error();
        unsafe {
            libc::close(dup);
        }
        return Err(ModuleError::from_io("fdopendir package dir", err));
    }
    let _guard = DirGuard(dir);

    loop {
        let entry = unsafe { libc::readdir(dir) };
        if entry.is_null() {
            break;
        }
        let name_bytes = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if name_bytes == b"." || name_bytes == b".." {
            continue;
        }
        let name = std::str::from_utf8(name_bytes).map_err(|_| {
            ModuleError::einval(format!(
                "non-UTF-8 package entry name under '{}' is rejected",
                if prefix.is_empty() { "<root>" } else { prefix }
            ))
        })?;
        // Reject raw path separators directly; do not rewrite '\' into '/'.
        if name.contains('/') || name.contains('\\') {
            return Err(ModuleError::einval(format!(
                "package entry name contains path separator: '{name}'"
            )));
        }
        let rel = if prefix.is_empty() {
            name.to_string()
        } else {
            format!("{prefix}/{name}")
        };
        if !is_safe_relative_path(&rel) {
            return Err(ModuleError::einval(format!(
                "unsafe path in package: '{rel}'"
            )));
        }
        let cname = CString::new(name_bytes)
            .map_err(|_| ModuleError::einval("package entry name contains NUL"))?;
        let kind = fstatat_kind(dirfd, &cname)?;
        if kind == libc::S_IFLNK {
            return Err(ModuleError::einval(format!(
                "symlinks are not allowed in module packages: '{rel}'"
            )));
        }
        if kind == libc::S_IFDIR {
            if depth >= PACKAGE_MAX_DEPTH {
                return Err(ModuleError::einval(format!(
                    "package nesting exceeds maximum depth {PACKAGE_MAX_DEPTH}"
                )));
            }
            let child = open_dir_at(dirfd, &cname)?;
            let meta = child.metadata().map_err(|e| {
                ModuleError::from_io("fstat package directory", e)
            })?;
            if !meta.is_dir() {
                return Err(ModuleError::einval(format!(
                    "special or changed entry is not allowed: '{rel}'"
                )));
            }
            read_dir_fd(child.as_raw_fd(), &rel, depth + 1, state, out)?;
            continue;
        }
        if kind != libc::S_IFREG {
            return Err(ModuleError::einval(format!(
                "special files (FIFO/device/socket) are not allowed in packages: '{rel}'"
            )));
        }
        if state.files >= PACKAGE_MAX_FILES {
            return Err(ModuleError::einval(format!(
                "package file count exceeds maximum {PACKAGE_MAX_FILES}"
            )));
        }
        let file = open_file_at(dirfd, &cname)?;
        let meta = file
            .metadata()
            .map_err(|e| ModuleError::from_io("fstat package file", e))?;
        // TOCTOU guard: verify the opened fd is still a regular file.
        if !meta.is_file() {
            return Err(ModuleError::einval(format!(
                "package entry is not a regular file: '{rel}'"
            )));
        }
        let remaining = PACKAGE_MAX_TOTAL_BYTES.saturating_sub(state.total_bytes);
        let per_file_cap = PACKAGE_MAX_FILE_BYTES as usize;
        let read_cap = remaining.min(per_file_cap);
        let mut bytes = Vec::new();
        let mut reader = file.take((read_cap as u64).saturating_add(1));
        reader
            .read_to_end(&mut bytes)
            .map_err(|e| ModuleError::from_io("read package file", e))?;
        if bytes.len() > read_cap {
            if remaining <= per_file_cap {
                return Err(ModuleError::einval(format!(
                    "package exceeds total byte cap of {PACKAGE_MAX_TOTAL_BYTES} bytes (entry '{rel}')"
                )));
            }
            return Err(ModuleError::einval(format!(
                "package file '{rel}' exceeds per-file cap of {PACKAGE_MAX_FILE_BYTES} bytes"
            )));
        }
        state.total_bytes = state.total_bytes.saturating_add(bytes.len());
        state.files += 1;
        let mode = meta.permissions().mode() & 0o777;
        out.push((rel, bytes, mode));
    }
    Ok(())
}

fn ensure_real_dir(path: &Path, mode: u32) -> Result<(), ModuleError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(ModuleError::einval(format!(
                    "refusing non-directory/symlink path {}",
                    path.display()
                )));
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if let Some(parent) = path.parent() {
                if !parent.as_os_str().is_empty() && parent != path {
                    ensure_real_dir(parent, 0o755)?;
                }
            }
            fs::create_dir(path).map_err(|e| ModuleError::from_io("create directory", e))?;
            fs::set_permissions(path, fs::Permissions::from_mode(mode))
                .map_err(|e| ModuleError::from_io("chmod directory", e))?;
            Ok(())
        }
        Err(err) => Err(ModuleError::from_io("symlink_metadata directory", err)),
    }
}

fn sync_dir(path: &Path) -> Result<(), ModuleError> {
    let dir = open_dir_nofollow(path, "open directory for fsync")?;
    dir.sync_all()
        .map_err(|e| ModuleError::from_io("fsync directory", e))
}

fn remove_real_dir(path: &Path, context: &str) -> Result<(), ModuleError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(ModuleError::einval(format!(
                    "{context}: refusing non-directory/symlink {}",
                    path.display()
                )));
            }
            fs::remove_dir_all(path).map_err(|e| ModuleError::from_io(context, e))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(ModuleError::from_io(context, err)),
    }
}

fn path_state(path: &Path) -> Result<Option<bool>, ModuleError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(ModuleError::einval(format!(
                    "refusing symlink path {}",
                    path.display()
                )));
            }
            Ok(Some(meta.is_dir()))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(ModuleError::from_io("symlink_metadata", err)),
    }
}

fn combine_err(
    primary: ModuleError,
    context: &str,
    secondary: Result<(), ModuleError>,
) -> ModuleError {
    match secondary {
        Ok(()) => primary,
        Err(sec) => ModuleError::new(
            primary.code,
            format!("{}; {context} failed: {}", primary.message, sec),
        ),
    }
}

fn write_staged_file(
    path: &Path,
    bytes: &[u8],
    mode: u32,
) -> Result<(), ModuleError> {
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)
        .map_err(|e| ModuleError::from_io("create staged file", e))?;
    f.write_all(bytes)
        .map_err(|e| ModuleError::from_io("write staged file", e))?;
    f.sync_all()
        .map_err(|e| ModuleError::from_io("fsync staged file", e))?;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
        .map_err(|e| ModuleError::from_io("chmod staged file", e))?;
    Ok(())
}

fn write_staged_files(
    staging: &Path,
    files: &[(String, Vec<u8>, u32)],
    manifest: &ModuleManifest,
) -> Result<(), ModuleError> {
    ensure_real_dir(staging, 0o755)?;
    for (rel, bytes, mode) in files {
        if rel == "manifest.json" {
            continue;
        }
        if !is_safe_relative_path(rel) {
            return Err(ModuleError::einval(format!(
                "invalid payload path '{rel}'"
            )));
        }
        let dest = staging.join(rel);
        if let Some(parent) = dest.parent() {
            ensure_real_dir(parent, 0o755)?;
        }
        let safe_mode = if mode & 0o111 != 0 { 0o755 } else { 0o644 };
        write_staged_file(&dest, bytes, safe_mode)?;
    }
    let manifest_json = serde_json::to_vec_pretty(manifest)
        .map_err(|e| ModuleError::einval(format!("serialize manifest failed: {e}")))?;
    write_staged_file(&staging.join("manifest.json"), &manifest_json, 0o644)?;
    sync_dir(staging)?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallReport {
    pub id: String,
    pub version: String,
    pub active_dir: PathBuf,
    pub prev_dir: Option<PathBuf>,
    pub files_installed: usize,
}

pub struct PackageInstaller {
    root: PathBuf,
    verifier: Option<Arc<dyn Verifier>>,
    require_signature: bool,
}

impl PackageInstaller {
    /// Fail-closed default: signed packages are required and a configured
    /// `Verifier` must validate them. Use `.allow_unsigned(true)` only for
    /// explicit development/test opt-in.
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            verifier: None,
            require_signature: true,
        }
    }

    pub fn with_verifier(mut self, verifier: Arc<dyn Verifier>) -> Self {
        self.verifier = Some(verifier);
        self
    }

    /// Explicit development/test opt-in for unsigned packages.
    pub fn allow_unsigned(mut self, allow: bool) -> Self {
        self.require_signature = !allow;
        self
    }

    /// Explicit signature requirement toggle (prefer fail-closed default or
    /// `allow_unsigned(true)` in tests/dev).
    pub fn require_signature(mut self, required: bool) -> Self {
        self.require_signature = required;
        self
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn staging_dir(&self, id: &str) -> PathBuf {
        self.root.join(".staging").join(id)
    }

    pub fn active_dir(&self, id: &str) -> PathBuf {
        self.root.join(id)
    }

    pub fn prev_dir(&self, id: &str) -> PathBuf {
        self.root.join(".prev").join(id)
    }

    /// Atomically install a package directory. Signature/digest/manifest checks
    /// happen before staging; the current active package is backed up to
    /// `.prev/<id>`, staging is renamed into place, then `hello_check` runs
    /// against the new active directory with automatic rollback on failure.
    pub fn install_from_dir<F>(
        &self,
        source_dir: &Path,
        hello_check: F,
    ) -> Result<InstallReport, ModuleError>
    where
        F: FnOnce(&Path) -> Result<(), ModuleError>,
    {
        let mut all_files = Vec::new();
        read_package_tree(source_dir, &mut all_files)?;
        let manifest_bytes = all_files
            .iter()
            .find(|(p, _, _)| p == "manifest.json")
            .map(|(_, b, _)| b.clone())
            .ok_or_else(|| ModuleError::enoent("package is missing manifest.json"))?;
        let manifest: ModuleManifest = serde_json::from_slice(&manifest_bytes)
            .map_err(|e| ModuleError::einval(format!("invalid manifest.json: {e}")))?;
        manifest.validate()?;

        let payload: Vec<(String, Vec<u8>, u32)> = all_files
            .iter()
            .filter(|(p, _, _)| p != "manifest.json")
            .map(|(p, b, m)| (p.clone(), b.clone(), *m))
            .collect();
        let digest = package_sha256(&payload)?;
        if !manifest.sha256.eq_ignore_ascii_case(&digest) {
            return Err(ModuleError::einval(format!(
                "package sha256 mismatch: manifest {} != computed {digest}",
                manifest.sha256
            )));
        }

        // Reject missing signature before delegating to a verifier; signed
        // packages without a configured verifier also fail closed.
        match (manifest.signature.as_deref(), self.verifier.as_ref()) {
            (None, _) if self.require_signature => {
                return Err(ModuleError::esignature(
                    "unsigned package rejected: signature is required by default; call allow_unsigned(true) explicitly only for development/test packages",
                ));
            }
            (None, _) => {}
            (Some(_), None) => {
                return Err(ModuleError::esignature(
                    "signed package requires a configured Verifier",
                ));
            }
            (Some(_), Some(verifier)) => {
                verifier.verify(&manifest)?;
            }
        }

        ensure_real_dir(&self.root, 0o755)?;
        let staging_base = self.root.join(".staging");
        let prev_base = self.root.join(".prev");
        ensure_real_dir(&staging_base, 0o755)?;
        ensure_real_dir(&prev_base, 0o755)?;
        let staging = staging_base.join(&manifest.id);
        if path_state(&staging)?.is_some() {
            remove_real_dir(&staging, "clean stale staging")?;
        }
        if let Err(err) = write_staged_files(&staging, &all_files, &manifest) {
            let cleanup = remove_real_dir(&staging, "cleanup staging after write failure");
            return Err(combine_err(err, "staging cleanup", cleanup));
        }
        if let Err(err) = sync_dir(&staging_base) {
            let cleanup = remove_real_dir(&staging, "cleanup staging after sync failure");
            return Err(combine_err(err, "staging cleanup", cleanup));
        }

        let active = self.root.join(&manifest.id);
        let prev = prev_base.join(&manifest.id);
        if let Err(err) = remove_real_dir(&prev, "clean stale .prev") {
            let cleanup = remove_real_dir(&staging, "cleanup staging after .prev failure");
            return Err(combine_err(err, "staging cleanup", cleanup));
        }
        let had_active = match path_state(&active)? {
            Some(true) => true,
            Some(false) => {
                let cleanup = remove_real_dir(&staging, "cleanup staging after active validation");
                return Err(combine_err(
                    ModuleError::einval(format!(
                        "active module path is not a directory: {}",
                        active.display()
                    )),
                    "staging cleanup",
                    cleanup,
                ));
            }
            None => false,
        };
        if had_active {
            if let Err(err) = fs::rename(&active, &prev) {
                let cleanup = remove_real_dir(&staging, "cleanup staging after backup failure");
                return Err(combine_err(
                    ModuleError::from_io("backup active module to .prev", err),
                    "staging cleanup",
                    cleanup,
                ));
            }
            if let Err(err) = sync_dir(&self.root).and_then(|()| sync_dir(&prev_base)) {
                // Restore active package before returning the fsync error.
                let rollback = fs::rename(&prev, &active)
                    .map_err(|e| ModuleError::from_io("restore active after sync failure", e));
                let cleanup = remove_real_dir(&staging, "cleanup staging after sync failure");
                let combined = combine_err(err, "rollback active", rollback);
                return Err(combine_err(combined, "staging cleanup", cleanup));
            }
        }
        if let Err(err) = fs::rename(&staging, &active) {
            let rollback = if had_active {
                fs::rename(&prev, &active)
                    .map_err(|e| ModuleError::from_io("rollback .prev to active", e))
            } else {
                Ok(())
            };
            let cleanup = remove_real_dir(&staging, "cleanup staging after activate failure");
            let combined = combine_err(
                ModuleError::from_io("activate staged module", err),
                "rollback .prev",
                rollback,
            );
            return Err(combine_err(combined, "staging cleanup", cleanup));
        }
        if let Err(err) = sync_dir(&self.root).and_then(|()| sync_dir(&staging_base)) {
            let cleanup_new = remove_real_dir(&active, "remove failed activation");
            let rollback = if had_active {
                fs::rename(&prev, &active)
                    .map_err(|e| ModuleError::from_io("rollback .prev after sync failure", e))
            } else {
                Ok(())
            };
            let combined = combine_err(err, "rollback activation", cleanup_new);
            let combined = combine_err(combined, "rollback .prev", rollback);
            return Err(combined);
        }

        if let Err(check_err) = hello_check(&active) {
            // Automatic rollback to `.prev` (or remove a failed first install).
            let mut rollback_err: Option<ModuleError> = None;
            if let Err(e) = remove_real_dir(&active, "remove failed hello package") {
                rollback_err = Some(e);
            }
            if had_active {
                if let Err(e) = fs::rename(&prev, &active) {
                    let e = ModuleError::from_io("rollback .prev after hello failure", e);
                    rollback_err = Some(match rollback_err {
                        None => e,
                        Some(prev) => ModuleError::new(
                            prev.code,
                            format!("{}; also rollback failed: {}", prev.message, e),
                        ),
                    });
                }
            }
            let sync_res = if had_active {
                sync_dir(&self.root).and_then(|()| sync_dir(&prev_base))
            } else {
                sync_dir(&self.root)
            };
            if let Err(e) = sync_res {
                rollback_err = Some(match rollback_err {
                    None => e,
                    Some(prev) => ModuleError::new(
                        prev.code,
                        format!("{}; also rollback fsync failed: {}", prev.message, e),
                    ),
                });
            }
            return match rollback_err {
                None => Err(ModuleError::new(
                    check_err.code,
                    format!("hello check failed; rolled back: {}", check_err.message),
                )),
                Some(re) => Err(ModuleError::new(
                    check_err.code,
                    format!(
                        "hello check failed ({}); rollback error: {}",
                        check_err.message, re
                    ),
                )),
            };
        }

        Ok(InstallReport {
            id: manifest.id.clone(),
            version: manifest.version.clone(),
            active_dir: active,
            prev_dir: had_active.then_some(prev),
            files_installed: payload.len(),
        })
    }

    /// Roll back `<root>/<id>` to `<root>/.prev/<id>`. The replaced package is
    /// moved under `.staging/<id>.failed` for inspection.
    pub fn rollback(&self, id: &str) -> Result<(), ModuleError> {
        if !is_valid_module_id(id) {
            return Err(ModuleError::einval(format!("invalid module id '{id}'")));
        }
        let active = self.root.join(id);
        let prev = self.root.join(".prev").join(id);
        match path_state(&prev)? {
            Some(true) => {}
            Some(false) => {
                return Err(ModuleError::enoent(format!(
                    "previous package is not a directory for '{id}'"
                )));
            }
            None => {
                return Err(ModuleError::enoent(format!(
                    "no previous package available for '{id}'"
                )));
            }
        }
        let staging_base = self.root.join(".staging");
        ensure_real_dir(&staging_base, 0o755)?;
        let failed = staging_base.join(format!("{id}.failed"));
        remove_real_dir(&failed, "clean stale failed package")?;
        let had_active = match path_state(&active)? {
            Some(true) => true,
            Some(false) => {
                return Err(ModuleError::einval(format!(
                    "active package is not a directory: {}",
                    active.display()
                )));
            }
            None => false,
        };
        if had_active {
            fs::rename(&active, &failed)
                .map_err(|e| ModuleError::from_io("move active to failed", e))?;
            sync_dir(&staging_base)?;
            sync_dir(&self.root)?;
        }
        if let Err(err) = fs::rename(&prev, &active) {
            let restore = if had_active {
                fs::rename(&failed, &active)
                    .map_err(|e| ModuleError::from_io("restore failed package", e))
            } else {
                Ok(())
            };
            return Err(combine_err(
                ModuleError::from_io("restore previous package", err),
                "restore active after rollback failure",
                restore,
            ));
        }
        sync_dir(&self.root)?;
        if let Some(parent) = prev.parent() {
            sync_dir(parent)?;
        }
        Ok(())
    }
}
