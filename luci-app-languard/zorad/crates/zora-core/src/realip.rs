//! Pure-Rust LuCI `dispatcher.uc` real-IP patcher (`zorad realip-patch`).
//!
//! Replaces legacy `root/usr/libexec/zora-realip` (Lua + nixio). Makes LuCI's
//! login log record the forwarded client address when a trusted reverse proxy
//! (lucky, nginx, ...) sits in front of `uhttpd`, validated against active
//! `/proc/net/nf_conntrack` flows so untrusted headers cannot be spoofed.

use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Default OpenWrt LuCI ucode dispatcher path.
pub const DEFAULT_DISPATCHER_PATH: &str = "/usr/share/ucode/luci/dispatcher.uc";

/// Marker injected into patched `dispatcher.uc` files.
pub const MARKER: &str = "zora-realip: real client address";

#[cfg(test)]
const NEW_IMPORT: &str =
    "import { readfile, open, stat, glob, lsdir, unlink, basename } from 'fs';";
const SESSION_SETUP_SIG: &str = "function session_setup(user, pass, path) {";
const REMOTE_ADDR_CALL: &str = "http.getenv(\"REMOTE_ADDR\") || \"?\"";
const CLIENT_LOG_CALL: &str = "client_log_addr()";
const SELF_CHECK_NEEDLE: &str = "readfile('/proc/net/nf_conntrack')";

const HELPERS: &str = r"// zora-realip: real client address behind a trusted reverse proxy.
function valid_ip(addr) {
	if (!addr || length(addr) < 2 || length(addr) > 45)
		return false;

	if (index(addr, '.') >= 0) {
		let parts = split(addr, '.');
		if (length(parts) != 4)
			return false;
		for (let p in parts) {
			if (!match(p, /^[0-9]{1,3}$/))
				return false;
			if (length(p) > 1 && substr(p, 0, 1) == '0')
				return false;
			let n = int(p);
			if (n < 0 || n > 255)
				return false;
		}
		return true;
	}

	if (index(addr, ':') < 0 || !match(addr, /^[0-9a-fA-F:]+$/))
		return false;
	let parts = split(addr, ':');
	if (length(parts) < 3 || length(parts) > 9)
		return false;
	let empties = 0;
	for (let p in parts) {
		if (p == '') {
			empties++;
			continue;
		}
		if (length(p) > 4 || !match(p, /^[0-9a-fA-F]+$/))
			return false;
	}
	return empties <= 2 && (empties > 0 || length(parts) == 8);
}

function addr_has_connection(ip, proxy, port) {
	try {
		let ct = readfile('/proc/net/nf_conntrack') || '';
		let want_port = (port && match(port, /^[0-9]{1,5}$/)) ? port : null;

		for (let line in split(ct, '\n')) {
			let src = null;
			let dst = null;
			let dport = null;

			for (let tok in split(line, ' ')) {
				let eq = index(tok, '=');

				if (eq <= 0)
					continue;

				let key = substr(tok, 0, eq);
				let val = substr(tok, eq + 1);

				if (key == 'src') {
					src = val;
					dst = null;
					dport = null;
				} else if (key == 'dst') {
					dst = val;
				} else if (key == 'dport') {
					dport = val;
				}

				if (src == ip && dst == proxy && (!want_port || dport == want_port))
					return true;
			}
		}
	}
	catch (e) { }

	return false;
}

function trusted_entry_enabled(v) {
	return (v === true || v === 1 || v === '1' || v === 'true' || v === 'TRUE' || (type(v) == 'object' && v.enabled !== false));
}

function ipv4_num(ip) {
	let p = split(ip, '.');
	if (length(p) != 4)
		return null;
	let n = 0;
	for (let s in p) {
		if (!match(s, /^[0-9]{1,3}$/))
			return null;
		let v = int(s);
		if (v < 0 || v > 255)
			return null;
		n = (n * 256) + v;
	}
	return n;
}

function ipv6_words(ip) {
	if (index(ip, ':') < 0 || !match(ip, /^[0-9a-fA-F:]+$/))
		return null;
	let halves = split(ip, '::');
	if (length(halves) > 2)
		return null;
	let left = halves[0] != '' ? split(halves[0], ':') : [];
	let right = (length(halves) == 2 && halves[1] != '') ? split(halves[1], ':') : [];
	let missing = 8 - length(left) - length(right);
	if ((length(halves) == 1 && missing != 0) || missing < 0)
		return null;
	let out = [];
	for (let h in left)
		push(out, hex(h));
	for (let i = 0; i < missing; i++)
		push(out, 0);
	for (let h in right)
		push(out, hex(h));
	return out;
}

function cidr_contains(cidr, addr) {
	let slash = index(cidr, '/');
	if (slash <= 0)
		return cidr == addr;
	let net_s = substr(cidr, 0, slash);
	let pfx_s = substr(cidr, slash + 1);
	if (!match(pfx_s, /^[0-9]{1,3}$/))
		return false;
	let pfx = int(pfx_s);
	if (index(net_s, '.') >= 0 && index(addr, '.') >= 0) {
		if (pfx < 0 || pfx > 32)
			return false;
		let an = ipv4_num(addr);
		let nn = ipv4_num(net_s);
		if (an == null || nn == null)
			return false;
		if (pfx == 0)
			return true;
		let shift = 32 - pfx;
		return (an >> shift) == (nn >> shift);
	}
	if (index(net_s, ':') >= 0 && index(addr, ':') >= 0) {
		if (pfx < 0 || pfx > 128)
			return false;
		let aw = ipv6_words(addr);
		let nw = ipv6_words(net_s);
		if (!aw || !nw)
			return false;
		let rem = pfx;
		for (let i = 0; i < 8 && rem > 0; i++) {
			let bits = rem >= 16 ? 16 : rem;
			let shift = 16 - bits;
			if ((aw[i] >> shift) != (nw[i] >> shift))
				return false;
			rem -= bits;
		}
		return true;
	}
	return false;
}

function is_trusted_proxy(trusted, addr) {
	if (type(trusted) != 'object')
		return false;
	let norm = (substr(addr, 0, 7) == '::ffff:' && index(addr, '.') >= 0) ? substr(addr, 7) : addr;
	if (exists(trusted, norm) && trusted_entry_enabled(trusted[norm]))
		return true;
	if (norm != addr && exists(trusted, addr) && trusted_entry_enabled(trusted[addr]))
		return true;
	for (let k, v in trusted) {
		if (!trusted_entry_enabled(v))
			continue;
		if (k == norm || k == addr)
			return true;
		if (index(k, '/') >= 0 && (cidr_contains(k, norm) || (norm != addr && cidr_contains(k, addr))))
			return true;
	}
	return false;
}

function client_log_addr() {
	let addr = http.getenv('REMOTE_ADDR') || '?';

	if (addr == '?')
		return addr;

	try {
		let trusted = json(readfile('/etc/zora/trusted_proxies.json') || '{}');
		if (!trusted || !is_trusted_proxy(trusted, addr))
			return addr;

		let real = null;
		let fwd = http.getenv('HTTP_X_FORWARDED_FOR');
		if (fwd) {
			let parts = split(fwd, ',');
			real = parts[length(parts) - 1];
		}
		if (!real)
			real = http.getenv('HTTP_X_REAL_IP');

		real = real ? trim(real) : null;
		let port = http.getenv('SERVER_PORT') || '';
		if (real && valid_ip(real) && addr_has_connection(real, addr, port))
			return real;
	}
	catch (e) { }

	return addr;
}

function session_setup(user, pass, path) {";

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Result of running [`patch_dispatcher`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RealIpPatchOutcome {
    /// Target already contains [`MARKER`] and no `.zora-orig` backup exists to re-apply from.
    AlreadyPatched,
    /// Target was atomically patched with the expected number of call sites rewritten.
    Patched { call_sites: usize },
}

/// Companion backup path (`<target>.zora-orig`) for a LuCI dispatcher file.
pub fn orig_path(target: &Path) -> PathBuf {
    let mut os = OsString::from(target.as_os_str());
    os.push(".zora-orig");
    PathBuf::from(os)
}

/// Returns `true` if `content` already contains the `zora-realip` patch marker.
pub fn is_patched(content: &str) -> bool {
    content.contains(MARKER)
}

fn validate_regular_or_missing(path: &Path, label: &str) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(format!("{label} is a symlink, refusing: {}", path.display()));
            }
            if !meta.file_type().is_file() {
                return Err(format!(
                    "{label} is not a regular file, refusing: {}",
                    path.display()
                ));
            }
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("cannot stat {label} {}: {e}", path.display())),
    }
}

/// Match `import { ... } from 'fs';` structurally. Pass through unchanged if
/// `readfile` is already imported in any position, otherwise insert it into the
/// named import list.
fn patch_fs_import(source: &str) -> Result<String, String> {
    let mut out = String::with_capacity(source.len() + 16);
    let mut patched = false;

    for segment in source.split_inclusive('\n') {
        if !patched && segment.trim_start().starts_with("import") {
            if let Some(open) = segment.find('{') {
                if let Some(close_rel) = segment[open + 1..].find('}') {
                    let close = open + 1 + close_rel;
                    let tail = segment[close + 1..].trim();
                    let tail_ok = matches!(
                        tail,
                        "from 'fs';" | "from \"fs\";" | "from 'fs'" | "from \"fs\""
                    );
                    if tail_ok {
                        let inner = &segment[open + 1..close];
                        let has_readfile = inner.split(',').any(|n| n.trim() == "readfile");
                        if has_readfile {
                            out.push_str(segment);
                        } else {
                            let trimmed = inner.trim();
                            out.push_str(&segment[..open + 1]);
                            if trimmed.is_empty() {
                                out.push_str(" readfile ");
                            } else {
                                out.push_str(" readfile, ");
                                out.push_str(trimmed);
                                out.push(' ');
                            }
                            out.push_str(&segment[close..]);
                        }
                        patched = true;
                        continue;
                    }
                }
            }
        }
        out.push_str(segment);
    }

    if patched {
        Ok(out)
    } else {
        Err("unexpected dispatcher import line, leaving it alone".to_string())
    }
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut tmp_os = OsString::from(path.as_os_str());
    tmp_os.push(format!(".{}.{seq}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp_os);

    let result = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(libc::O_NOFOLLOW)
            .mode(0o644)
            .open(&tmp)?;
        f.set_permissions(fs::Permissions::from_mode(0o644))?;
        f.write_all(content.as_bytes())?;
        f.flush()?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)?;
        let dir = File::open(parent)?;
        dir.sync_all()?;
        Ok(())
    })();

    if let Err(err) = result {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

/// Patch `target` (typically `/usr/share/ucode/luci/dispatcher.uc`) atomically so
/// LuCI records the conntrack-verified forwarded IP behind a trusted reverse proxy.
///
/// Semantics:
/// - Validates target/backup are regular files (never follows symlinks) and
///   builds/validates the complete patched output before modifying either file.
/// - Unpatched target (fresh install or LuCI upgrade): refreshes `<target>.zora-orig`
///   from the pristine target so upgrades are never downgraded.
/// - Already patched target with `.zora-orig`: re-applies cleanly from `.zora-orig`.
/// - Already patched target without `.zora-orig`: returns `Ok(RealIpPatchOutcome::AlreadyPatched)`.
/// - Validates import line, `session_setup` signature, exact 2 call sites, and self-check.
pub fn patch_dispatcher(target: &Path) -> Result<RealIpPatchOutcome, String> {
    if !validate_regular_or_missing(target, "dispatcher target")? {
        return Err("luci dispatcher not found".to_string());
    }
    let cur = fs::read_to_string(target).map_err(|_| "luci dispatcher not found".to_string())?;
    let orig = orig_path(target);

    let (original_unpatched, mut src) = if !is_patched(&cur) {
        // Stale backup must not be a symlink/non-regular file.
        let _ = validate_regular_or_missing(&orig, "dispatcher backup")?;
        (Some(cur.clone()), cur)
    } else if validate_regular_or_missing(&orig, "dispatcher backup")? {
        let backup = fs::read_to_string(&orig)
            .map_err(|e| format!("cannot read backup {}: {e}", orig.display()))?;
        (None, backup)
    } else {
        return Ok(RealIpPatchOutcome::AlreadyPatched);
    };

    // Build + validate the complete patched content before writing any file.
    src = patch_fs_import(&src)?;

    if !src.contains(SESSION_SETUP_SIG) {
        return Err("session_setup not found, leaving it alone".to_string());
    }
    src = src.replacen(SESSION_SETUP_SIG, HELPERS, 1);

    let calls = src.matches(REMOTE_ADDR_CALL).count();
    if calls != 2 {
        return Err(format!("expected 2 call sites, found {calls}"));
    }
    src = src.replace(REMOTE_ADDR_CALL, CLIENT_LOG_CALL);

    if !src.contains(SELF_CHECK_NEEDLE) || !src.contains(MARKER) {
        return Err("self-check failed, not writing".to_string());
    }

    if let Some(original) = original_unpatched {
        write_atomic(&orig, &original)
            .map_err(|e| format!("cannot write backup {}: {e}", orig.display()))?;
    }
    write_atomic(target, &src).map_err(|e| format!("cannot write dispatcher: {e}"))?;

    Ok(RealIpPatchOutcome::Patched { call_sites: calls })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(tag: &str) -> Self {
            let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "zora-realip-test-{}-{}-{seq}",
                tag,
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_dispatcher(extra_comment: &str) -> String {
        format!(
            "\
// {extra_comment}
import {{ open, stat, glob, lsdir, unlink, basename }} from 'fs';

function session_setup(user, pass, path) {{
\tlet peer1 = http.getenv(\"REMOTE_ADDR\") || \"?\";
\tlet peer2 = http.getenv(\"REMOTE_ADDR\") || \"?\";
\treturn [peer1, peer2];
}}
"
        )
    }

    #[test]
    fn test_realip_fresh_patch_and_orig_backup() {
        let dir = TempDirGuard::new("fresh");
        let target = dir.path().join("dispatcher.uc");
        let original = sample_dispatcher("luci-v1");
        fs::write(&target, &original).unwrap();

        let res = patch_dispatcher(&target).expect("fresh patch must succeed");
        assert_eq!(res, RealIpPatchOutcome::Patched { call_sites: 2 });

        let orig = orig_path(&target);
        assert_eq!(fs::read_to_string(&orig).unwrap(), original);
        assert_eq!(
            fs::symlink_metadata(&target).unwrap().permissions().mode() & 0o777,
            0o644
        );
        assert_eq!(
            fs::symlink_metadata(&orig).unwrap().permissions().mode() & 0o777,
            0o644
        );

        let patched = fs::read_to_string(&target).unwrap();
        assert!(is_patched(&patched));
        assert!(patched.contains(NEW_IMPORT));
        assert!(patched.contains(SELF_CHECK_NEEDLE));
        assert_eq!(patched.matches(REMOTE_ADDR_CALL).count(), 0);
        // 1 helper definition (`function client_log_addr()`) + 2 rewritten call sites.
        assert_eq!(patched.matches(CLIENT_LOG_CALL).count(), 3);
    }

    #[test]
    fn test_realip_idempotent_with_and_without_orig() {
        let dir = TempDirGuard::new("idempotent");
        let target = dir.path().join("dispatcher.uc");
        fs::write(&target, sample_dispatcher("luci-v1")).unwrap();

        let first = patch_dispatcher(&target).unwrap();
        assert_eq!(first, RealIpPatchOutcome::Patched { call_sites: 2 });
        let after_first = fs::read_to_string(&target).unwrap();

        // Re-running with .zora-orig re-applies cleanly and produces identical output.
        let second = patch_dispatcher(&target).unwrap();
        assert_eq!(second, RealIpPatchOutcome::Patched { call_sites: 2 });
        assert_eq!(fs::read_to_string(&target).unwrap(), after_first);

        // Removing .zora-orig on an already-patched target yields AlreadyPatched without error.
        fs::remove_file(orig_path(&target)).unwrap();
        let third = patch_dispatcher(&target).unwrap();
        assert_eq!(third, RealIpPatchOutcome::AlreadyPatched);
        assert_eq!(fs::read_to_string(&target).unwrap(), after_first);
    }

    #[test]
    fn test_realip_upgrade_refreshes_stale_orig() {
        let dir = TempDirGuard::new("upgrade");
        let target = dir.path().join("dispatcher.uc");
        let v1 = sample_dispatcher("luci-v1");
        let v2 = sample_dispatcher("luci-v2-upgraded");

        fs::write(&target, &v1).unwrap();
        assert_eq!(
            patch_dispatcher(&target).unwrap(),
            RealIpPatchOutcome::Patched { call_sites: 2 }
        );
        assert_eq!(fs::read_to_string(orig_path(&target)).unwrap(), v1);

        // Simulate LuCI package upgrade overwriting dispatcher.uc with an unpatched v2 file.
        fs::write(&target, &v2).unwrap();
        assert_eq!(
            patch_dispatcher(&target).unwrap(),
            RealIpPatchOutcome::Patched { call_sites: 2 }
        );

        // .zora-orig MUST be refreshed to v2 and target MUST retain v2 code, not revert to v1.
        assert_eq!(fs::read_to_string(orig_path(&target)).unwrap(), v2);
        let patched_v2 = fs::read_to_string(&target).unwrap();
        assert!(patched_v2.contains("luci-v2-upgraded"));
        assert!(!patched_v2.contains("luci-v1"));
    }

    #[test]
    fn test_realip_accepts_openwrt_2305_2410_2512_readfile_import_positions() {
        let dir = TempDirGuard::new("readfile-import");
        let lines = [
            "import { open, readfile, stat, glob, lsdir, unlink, basename } from 'fs';",
            "import { open, stat, glob, lsdir, unlink, basename, readfile } from 'fs';",
            "import { open, stat, readfile, glob, lsdir, unlink, basename } from 'fs';",
            "import { readfile, open, stat, glob, lsdir, unlink, basename } from 'fs';",
            "import { open, stat } from 'fs';",
        ];
        for (i, line) in lines.iter().enumerate() {
            let target = dir.path().join(format!("dispatcher-{i}.uc"));
            let content = format!(
                "// openwrt\n{line}\n{SESSION_SETUP_SIG}\n\tlet a = {REMOTE_ADDR_CALL};\n\tlet b = {REMOTE_ADDR_CALL};\n}}\n"
            );
            fs::write(&target, &content).unwrap();
            assert_eq!(
                patch_dispatcher(&target).unwrap(),
                RealIpPatchOutcome::Patched { call_sites: 2 },
                "failed for import line {line}"
            );
            let patched = fs::read_to_string(&target).unwrap();
            if line.contains("readfile") {
                assert!(
                    patched.contains(line),
                    "readfile import line was rewritten: {line}"
                );
            } else {
                assert!(patched.contains(
                    "import { readfile, open, stat } from 'fs';"
                ));
            }
        }
    }

    #[test]
    fn test_realip_rejects_missing_bad_and_symlink_inputs_without_clobbering() {
        let dir = TempDirGuard::new("bad");

        // Missing file
        let missing = dir.path().join("nonexistent.uc");
        assert!(patch_dispatcher(&missing)
            .unwrap_err()
            .contains("not found"));

        // Unexpected import line / missing setup / bad call count must not
        // create .zora-orig or alter the target (validate/build before write).
        let bad_import = dir.path().join("bad_import.uc");
        let raw_import = "import * as fs from 'fs';\nfunction session_setup(user, pass, path) {}\n";
        fs::write(&bad_import, raw_import).unwrap();
        assert!(patch_dispatcher(&bad_import)
            .unwrap_err()
            .contains("unexpected dispatcher import"));
        assert_eq!(fs::read_to_string(&bad_import).unwrap(), raw_import);
        assert!(!orig_path(&bad_import).exists());

        let no_setup = dir.path().join("no_setup.uc");
        let raw_setup = format!("{NEW_IMPORT}\nfunction other() {{}}\n");
        fs::write(&no_setup, &raw_setup).unwrap();
        assert!(patch_dispatcher(&no_setup)
            .unwrap_err()
            .contains("session_setup not found"));
        assert_eq!(fs::read_to_string(&no_setup).unwrap(), raw_setup);
        assert!(!orig_path(&no_setup).exists());

        for count in [0usize, 1, 3] {
            let p = dir.path().join(format!("calls_{count}.uc"));
            let calls: String = (0..count)
                .map(|i| format!("\tlet p{i} = {REMOTE_ADDR_CALL};\n"))
                .collect();
            let raw = format!("{NEW_IMPORT}\n{SESSION_SETUP_SIG}\n{calls}}}\n");
            fs::write(&p, &raw).unwrap();
            let err = patch_dispatcher(&p).unwrap_err();
            assert!(
                err.contains(&format!("expected 2 call sites, found {count}")),
                "unexpected err for {count} calls: {err}"
            );
            assert_eq!(fs::read_to_string(&p).unwrap(), raw);
            assert!(!orig_path(&p).exists());
        }

        // Symlink target and symlink backup are refused without following.
        let real = dir.path().join("real.uc");
        fs::write(&real, sample_dispatcher("symlink-target")).unwrap();
        let link = dir.path().join("link.uc");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(patch_dispatcher(&link)
            .unwrap_err()
            .contains("symlink"));
        assert_eq!(fs::read_to_string(&real).unwrap(), sample_dispatcher("symlink-target"));

        let target2 = dir.path().join("dispatcher2.uc");
        fs::write(&target2, sample_dispatcher("symlink-backup")).unwrap();
        let other = dir.path().join("other.uc");
        fs::write(&other, b"sentinel").unwrap();
        std::os::unix::fs::symlink(&other, orig_path(&target2)).unwrap();
        assert!(patch_dispatcher(&target2)
            .unwrap_err()
            .contains("symlink"));
        assert_eq!(fs::read_to_string(&other).unwrap(), "sentinel");
        assert_eq!(
            fs::read_to_string(&target2).unwrap(),
            sample_dispatcher("symlink-backup")
        );
    }

    #[test]
    fn test_realip_helpers_drop_override_and_tighten_validation() {
        assert!(!HELPERS.contains("METHOD_OVERRIDE"));
        assert!(HELPERS.contains("HTTP_X_FORWARDED_FOR"));
        assert!(HELPERS.contains("HTTP_X_REAL_IP"));
        assert!(HELPERS.contains("function valid_ip(addr)"));
        assert!(HELPERS.contains("addr_has_connection(real, addr, port)"));
        assert!(!HELPERS.contains("index(line, pdst)"));
    }
}
