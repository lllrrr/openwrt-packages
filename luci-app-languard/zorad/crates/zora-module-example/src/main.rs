//! Minimal low-privilege L2 reference module binary (hardened runtime).
//!
//! Usage:
//!   zora-module-example --socket /run/user/1000/zora-module-example/module.sock
//!   zora-module-example --manifest
//!
//! The binary exposes only the synthetic `probe/ping/echo/status` actions and
//! never reads host proxy credentials, WireGuard keys, or privileged files.
//! It binds inside a private 0700/0750 directory with a restrictive umask,
//! verifies SO_PEERCRED where supported, and handles each connection in its own
//! thread so one slow client cannot starve others.

use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use zora_module::{
    peer_credentials_supported, set_socket_timeouts, verify_peer_credentials, ModuleContext,
    ZoraModule,
};
use zora_module_example::{
    example_manifest, serve_connection_shared, ExampleModule, MODULE_ID,
};

static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

extern "C" fn handle_shutdown_signal(_sig: libc::c_int) {
    STOP_REQUESTED.store(true, Ordering::SeqCst);
}

fn usage() -> ! {
    eprintln!("usage: zora-module-example [--socket <path>] | [--manifest]");
    std::process::exit(2);
}

fn ensure_not_symlink(path: &Path, label: &str) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "{label} {} must not be a symlink",
            path.display()
        )),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("stat {label} {}: {e}", path.display())),
    }
}

/// Resolve OS-level ancestor symlinks (e.g. OpenWrt `/run -> /var/run -> /tmp/run`)
/// while strictly rejecting symlinks on the module socket directory itself (`parent`)
/// and on the `<id>.sock` path itself.
fn prepare_private_socket_dir(socket: &Path) -> Result<(PathBuf, PathBuf), String> {
    let sock_name = socket
        .file_name()
        .ok_or_else(|| format!("invalid socket path: {}", socket.display()))?;
    let raw_parent = socket
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    // Resolve OS-level symlinks only on ancestors above `raw_parent` (e.g. `/run`),
    // never resolving `raw_parent` (`zora-modules`) or `sock_name` (`<id>.sock`).
    let parent = if let (Some(grand), Some(parent_name)) =
        (raw_parent.parent().filter(|p| !p.as_os_str().is_empty()), raw_parent.file_name())
    {
        if !grand.exists() {
            fs::create_dir_all(grand)
                .map_err(|e| format!("create socket grandparent {}: {e}", grand.display()))?;
        }
        let canon_grand = fs::canonicalize(grand)
            .map_err(|e| format!("resolve socket grandparent {}: {e}", grand.display()))?;
        canon_grand.join(parent_name)
    } else {
        raw_parent.to_path_buf()
    };

    ensure_not_symlink(&parent, "socket parent")?;
    let meta = match fs::symlink_metadata(&parent) {
        Ok(m) => Some(m),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(format!("stat socket dir {}: {e}", parent.display())),
    };
    if let Some(meta) = meta {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(format!(
                "socket parent must be a real directory: {}",
                parent.display()
            ));
        }
        if meta.uid() != unsafe { libc::getuid() } {
            return Err(format!(
                "socket parent {} is owned by uid {}, expected current uid {}",
                parent.display(),
                meta.uid(),
                unsafe { libc::getuid() }
            ));
        }
        let mode = meta.permissions().mode() & 0o777;
        // Require private dir (0700/0750): owner rwx, no group/other write, no other bits.
        if mode & 0o027 != 0 || mode & 0o700 != 0o700 {
            return Err(format!(
                "socket parent {} has mode {:o}; expected private 0700/0750 directory",
                parent.display(),
                mode
            ));
        }
    } else {
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        builder
            .create(&parent)
            .map_err(|e| format!("create socket dir {}: {e}", parent.display()))?;
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("chmod socket dir {}: {e}", parent.display()))?;
    }
    ensure_not_symlink(&parent, "socket parent")?;
    let resolved_socket = parent.join(sock_name);
    ensure_not_symlink(&resolved_socket, "socket path")?;
    Ok((parent, resolved_socket))
}

fn main() {
    let mut args = std::env::args().skip(1);
    let mut socket: Option<PathBuf> = None;
    let mut print_manifest = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--socket" => {
                let Some(path) = args.next() else { usage() };
                socket = Some(PathBuf::from(path));
            }
            "--manifest" => print_manifest = true,
            "-h" | "--help" => usage(),
            other => {
                eprintln!("unknown argument: {other}");
                usage();
            }
        }
    }
    if print_manifest {
        println!(
            "{}",
            serde_json::to_string_pretty(&example_manifest()).expect("manifest serializes")
        );
        return;
    }

    let default_socket = PathBuf::from(format!("/var/run/zora-modules/{MODULE_ID}.sock"));
    let requested_socket = socket.unwrap_or(default_socket);
    // Restrictive umask before creating the private directory and binding the socket.
    unsafe {
        libc::umask(0o077);
        libc::signal(
            libc::SIGTERM,
            handle_shutdown_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            handle_shutdown_signal as *const () as libc::sighandler_t,
        );
    }
    let (_parent, socket) = match prepare_private_socket_dir(&requested_socket) {
        Ok(pair) => pair,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    if let Ok(meta) = fs::symlink_metadata(&socket) {
        if meta.file_type().is_socket() {
            let _ = fs::remove_file(&socket);
        } else {
            eprintln!("refusing to replace non-socket path {}", socket.display());
            std::process::exit(1);
        }
    }
    let listener = match UnixListener::bind(&socket) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("bind {} failed: {e}", socket.display());
            std::process::exit(1);
        }
    };
    if let Err(e) = fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)) {
        eprintln!("chmod socket {} failed: {e}", socket.display());
        let _ = fs::remove_file(&socket);
        std::process::exit(1);
    }
    if let Err(e) = listener.set_nonblocking(true) {
        eprintln!("set_nonblocking failed: {e}");
        let _ = fs::remove_file(&socket);
        std::process::exit(1);
    }

    let mut module = ExampleModule::new();
    let ctx = ModuleContext::new(&socket, MODULE_ID);
    if let Err(e) = module.start(&ctx) {
        eprintln!("module start failed: {e}");
        let _ = fs::remove_file(&socket);
        std::process::exit(1);
    }
    let shared_module = Arc::new(Mutex::new(module));
    let uid = unsafe { libc::getuid() };
    let gid = unsafe { libc::getgid() };
    let verify_creds = peer_credentials_supported();
    eprintln!("zora-module-example listening on {}", socket.display());

    while !STOP_REQUESTED.load(Ordering::Acquire) {
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let mod_ref = Arc::clone(&shared_module);
                std::thread::spawn(move || {
                    if verify_creds {
                        if let Err(e) = verify_peer_credentials(&stream, Some(uid), Some(gid)) {
                            eprintln!("peer rejected: {e}");
                            return;
                        }
                    } else {
                        // Portable stub on macOS: called for parity but never fakes credentials.
                        let _ = verify_peer_credentials(&stream, None, None);
                    }
                    if let Err(e) = set_socket_timeouts(&stream, 2_000) {
                        eprintln!("set stream timeout failed: {e}");
                        return;
                    }
                    match serve_connection_shared(stream, &mod_ref) {
                        Ok(true) => {
                            STOP_REQUESTED.store(true, Ordering::Release);
                        }
                        Ok(false) => {}
                        Err(e) => eprintln!("connection error: {e}"),
                    }
                });
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => {
                eprintln!("accept error: {e}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    drop(listener);
    let _ = fs::remove_file(&socket);
    eprintln!("zora-module-example stopped cleanly");
}
