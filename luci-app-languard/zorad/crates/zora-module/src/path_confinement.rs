//! Path confinement helper.
//!
//! All module file access MUST go through [`ConfinedDir`]. On Linux it uses
//! `openat2(RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS)` when available (Linux 5.6+).
//! On older Linux and macOS it falls back to an `openat` component walk with
//! `O_NOFOLLOW | O_DIRECTORY` at every ancestor fd (plus canonicalized base),
//! which rejects symlinks inside the module root without following them.

use std::ffi::{CString, OsStr};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::{Component, Path, PathBuf};

/// An opened module data directory descriptor. Relative paths are resolved
/// beneath this fd and may never traverse symlinks or escape the root.
pub struct ConfinedDir {
    base: PathBuf,
    base_real: PathBuf,
    root: File,
}

impl std::fmt::Debug for ConfinedDir {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConfinedDir")
            .field("base", &self.base)
            .field("base_real", &self.base_real)
            .finish()
    }
}

impl ConfinedDir {
    /// Open the trusted module root with `O_DIRECTORY | O_NOFOLLOW`.
    pub fn open(base: impl AsRef<Path>) -> io::Result<Self> {
        let base = base.as_ref().to_path_buf();
        let base_real = std::fs::canonicalize(&base)?;
        let cpath = cstring(base.as_os_str())?;
        let fd = unsafe {
            libc::open(
                cpath.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(map_open_err(io::Error::last_os_error(), &base));
        }
        let root = unsafe { File::from_raw_fd(fd) };
        Ok(Self {
            base,
            base_real,
            root,
        })
    }

    pub fn base(&self) -> &Path {
        &self.base
    }

    pub fn base_real(&self) -> &Path {
        &self.base_real
    }

    /// Open a regular relative file for reading with full symlink/traversal
    /// confinement. `O_NONBLOCK` prevents blocking on FIFOs and directories are
    /// rejected after `fstat`.
    pub fn open_read(&self, rel: impl AsRef<Path>) -> io::Result<File> {
        let rel = validate_relative(rel.as_ref())?;
        let file = self.open_confined(
            &rel,
            libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NONBLOCK,
            0,
        )?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("path confinement expected regular file '{}'", rel.display()),
            ));
        }
        Ok(file)
    }

    /// Read a confined relative file entirely.
    pub fn read(&self, rel: impl AsRef<Path>) -> io::Result<Vec<u8>> {
        let mut f = self.open_read(rel)?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)?;
        Ok(buf)
    }

    /// Open/create a confined relative file for writing (`0644`).
    pub fn open_write(&self, rel: impl AsRef<Path>) -> io::Result<File> {
        let rel = validate_relative(rel.as_ref())?;
        let file = self.open_confined(
            &rel,
            libc::O_WRONLY
                | libc::O_CREAT
                | libc::O_TRUNC
                | libc::O_NOFOLLOW
                | libc::O_NONBLOCK
                | libc::O_CLOEXEC,
            0o644,
        )?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("path confinement expected regular file '{}'", rel.display()),
            ));
        }
        Ok(file)
    }

    /// Write a confined relative file.
    pub fn write(&self, rel: impl AsRef<Path>, data: &[u8]) -> io::Result<()> {
        let mut f = self.open_write(rel)?;
        f.write_all(data)?;
        f.flush()
    }

    fn open_confined(&self, rel: &Path, flags: i32, mode: libc::mode_t) -> io::Result<File> {
        #[cfg(target_os = "linux")]
        {
            match openat2_beneath(self.root.as_raw_fd(), rel, flags, mode) {
                Ok(f) => return Ok(f),
                Err(err) if is_openat2_unsupported(&err) => {
                    // Fall through to the portable component walk.
                }
                Err(err) => return Err(map_open_err(err, rel)),
            }
        }
        self.open_fallback_walk(rel, flags, mode)
    }

    /// Portable fallback: duplicate the root fd and walk each component with
    /// `O_NOFOLLOW` (and `O_DIRECTORY` for ancestors), so a symlinked directory or
    /// leaf can never escape the base fd.
    fn open_fallback_walk(&self, rel: &Path, flags: i32, mode: libc::mode_t) -> io::Result<File> {
        let components: Vec<&OsStr> = rel
            .components()
            .map(|c| match c {
                Component::Normal(s) => Ok(s),
                _ => Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "path confinement rejected non-normal component",
                )),
            })
            .collect::<io::Result<Vec<_>>>()?;
        if components.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "empty relative path",
            ));
        }
        let dup_fd = unsafe { libc::fcntl(self.root.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
        if dup_fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut cur = unsafe { File::from_raw_fd(dup_fd) };
        let mut opened: Option<File> = None;
        for (idx, comp) in components.iter().enumerate() {
            let last = idx + 1 == components.len();
            let c = cstring(comp)?;
            let step_flags = if last {
                flags | libc::O_NOFOLLOW
            } else {
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC
            };
            #[allow(clippy::unnecessary_cast)]
            let fd = unsafe { libc::openat(cur.as_raw_fd(), c.as_ptr(), step_flags, mode as libc::c_uint) };
            if fd < 0 {
                // If a symlink was encountered anywhere, report a clear permission error.
                return Err(map_open_err(io::Error::last_os_error(), rel));
            }
            let file = unsafe { File::from_raw_fd(fd) };
            if last {
                opened = Some(file);
            } else {
                cur = file;
            }
        }
        opened.ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "path confinement received empty relative path",
            )
        })
    }
}

fn cstring(s: &OsStr) -> io::Result<CString> {
    CString::new(s.as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains NUL byte"))
}

fn validate_relative(rel: &Path) -> io::Result<PathBuf> {
    // Align with manifest path syntax: UTF-8, relative, no traversal/`.`/empty
    // segments, no backslashes, quotes or control characters.
    let raw = rel.to_str().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "non-UTF-8 relative paths are rejected by path confinement",
        )
    })?;
    if !crate::manifest::is_safe_relative_path(raw) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("path confinement rejected unsafe relative path '{raw}'"),
        ));
    }
    Ok(PathBuf::from(raw))
}

fn map_open_err(err: io::Error, rel: &Path) -> io::Error {
    if err.raw_os_error() == Some(libc::ELOOP) {
        return io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("symlink escape rejected for '{}'", rel.display()),
        );
    }
    if err.raw_os_error() == Some(libc::ENOTDIR) || err.raw_os_error() == Some(libc::EXDEV) {
        return io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("path escapes confined root '{}'", rel.display()),
        );
    }
    err
}

#[cfg(target_os = "linux")]
use std::os::unix::io::RawFd;

#[cfg(target_os = "linux")]
#[repr(C)]
struct OpenHow {
    flags: u64,
    mode: u64,
    resolve: u64,
}

#[cfg(target_os = "linux")]
fn openat2_beneath(
    dirfd: RawFd,
    rel: &Path,
    flags: i32,
    mode: libc::mode_t,
) -> io::Result<File> {
    const RESOLVE_NO_SYMLINKS: u64 = 0x04;
    const RESOLVE_BENEATH: u64 = 0x08;
    let c = cstring(rel.as_os_str())?;
    let how = OpenHow {
        flags: (flags as u32) as u64,
        mode: u64::from(mode),
        resolve: RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS,
    };
    // openat2 may transiently return EAGAIN under path resolution races; retry
    // a few times, then return the error.
    for attempt in 0..3 {
        let rc = unsafe {
            libc::syscall(
                libc::SYS_openat2,
                dirfd,
                c.as_ptr(),
                &how as *const OpenHow,
                std::mem::size_of::<OpenHow>(),
            )
        };
        if rc >= 0 {
            return Ok(unsafe { File::from_raw_fd(rc as RawFd) });
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::EAGAIN) && attempt < 2 {
            continue;
        }
        return Err(err);
    }
    Err(io::Error::new(
        io::ErrorKind::WouldBlock,
        "openat2 remained busy after retries",
    ))
}

#[cfg(target_os = "linux")]
fn is_openat2_unsupported(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(libc::ENOSYS | libc::EINVAL))
}

/// Convenience helper used by module setup to create a confined directory tree
/// under an owned `ConfinedDir` root (each component opened with O_NOFOLLOW).
pub fn ensure_confined_dir(root: &ConfinedDir, rel: &Path) -> io::Result<()> {
    let rel = validate_relative(rel)?;
    let dup_fd = unsafe { libc::fcntl(root.root.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
    if dup_fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let mut cur = unsafe { File::from_raw_fd(dup_fd) };
    for comp in rel.components() {
        let Component::Normal(s) = comp else {
            continue;
        };
        let c = cstring(s)?;
        let fd = unsafe {
            libc::openat(
                cur.as_raw_fd(),
                c.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0,
            )
        };
        if fd >= 0 {
            cur = unsafe { File::from_raw_fd(fd) };
            continue;
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::NotFound {
            return Err(map_open_err(err, &rel));
        }
        let created =
            unsafe { libc::mkdirat(cur.as_raw_fd(), c.as_ptr(), 0o755) };
        if created != 0 {
            let merr = io::Error::last_os_error();
            if merr.kind() != io::ErrorKind::AlreadyExists {
                return Err(merr);
            }
        }
        let fd = unsafe {
            libc::openat(
                cur.as_raw_fd(),
                c.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0,
            )
        };
        if fd < 0 {
            return Err(map_open_err(io::Error::last_os_error(), &rel));
        }
        cur = unsafe { File::from_raw_fd(fd) };
    }
    Ok(())
}
