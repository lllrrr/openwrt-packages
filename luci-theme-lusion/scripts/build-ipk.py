#!/usr/bin/env python3
"""
Lusion — build an OpenWrt .ipk (opkg) from this repository without the SDK.

Outputs (in ./dist):
  luci-theme-lusion_<version>-<release>_all.ipk
  luci-theme-lusion-<version>-r<release>.apk  (requires apk-tools 3.x; APK_BIN or apk in PATH)
  lusion-files-v<version>.tar.gz      (data.tar.gz payload, for file-mode installs)
  SHA256SUMS
"""
import hashlib
import io
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")

VERSION = open(os.path.join(ROOT, "root/usr/share/lusion/version")).read().strip()
# Display version may carry a revision suffix such as 0.1.7-r1; package
# managers expect <base version>-<release> / <base>-r<release>.
_m = re.match(r"^(\d+\.\d+\.\d+)-r(\d+)$", VERSION)
if _m:
    VERSION_BASE = _m.group(1)
    RELEASE = _m.group(2)
else:
    VERSION_BASE = VERSION
    RELEASE = "1"
PKG = "luci-theme-lusion"
ARCH = "all"

MAPPINGS = [
    ("root", ""),
    ("htdocs", "www"),
    ("ucode/template", "usr/share/ucode/luci/template"),
]


def collect():
    """Return [(relative_path, abs_source, mode)]."""
    items = []
    for src, prefix in MAPPINGS:
        base = os.path.join(ROOT, src)
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames.sort()
            for fn in sorted(filenames):
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, base)
                if rel.startswith("."):
                    continue
                dest = os.path.join(prefix, rel) if prefix else rel
                dest = dest.replace(os.sep, "/")
                mode = "0755" if os.access(full, os.X_OK) and not fn.endswith(".js") and not fn.endswith(".css") else "0644"
                if fn.endswith((".sh", ".ut")) and src == "root":
                    mode = "0644"
                if fn in ("85_luci-theme-lusion", "luci-arp", "lusion-pon", "lusion-clients", "lusion-pon-zte", "lusion-pon-airoha", "lusion-pon-rtl9617c", "lusion-nat", "lusion-temp", "lusion-update", "lusion-update-json"):
                    mode = "0755"
                items.append((dest, full, mode))
    return items


def esbuild_cmd():
    """Return an esbuild command prefix when minification is available.

    Release/package builds minify CSS/JS by default (local esbuild first,
    then npx). Set LUSION_MINIFY=0 to force readable unminified assets.
    """
    if os.environ.get("LUSION_MINIFY", "1") == "0":
        return None
    env_bin = os.environ.get("ESBUILD_BIN")
    if env_bin:
        return [env_bin]
    found = shutil.which("esbuild")
    if found:
        return [found]
    npx = shutil.which("npx")
    if npx:
        return [npx, "--yes", "esbuild"]
    return None


def minify_items(items):
    """Minify shipped CSS/JS into a temp staging directory (source stays readable)."""
    cmd_prefix = esbuild_cmd()
    if not cmd_prefix:
        print("minify skipped (no esbuild/npx; set ESBUILD_BIN or install esbuild; LUSION_MINIFY=0 disables)")
        return items, None
    tmpdir = tempfile.mkdtemp(prefix="lusion-min-")
    outputs = {}
    out_items = []
    try:
        for dest, src, mode in items:
            if dest.endswith((".css", ".js")):
                if src not in outputs:
                    ext = os.path.splitext(src)[1]
                    out = os.path.join(tmpdir, f"f{len(outputs)}{ext}")
                    r = subprocess.run(cmd_prefix + [src, "--minify", "--charset=utf8", "--log-level=error", "--outfile=" + out],
                                       capture_output=True, text=True)
                    if r.returncode != 0:
                        raise SystemExit(f"minify failed for {src}: {r.stderr.strip()}")
                    outputs[src] = out
                out_items.append((dest, outputs[src], mode))
            else:
                out_items.append((dest, src, mode))
        return out_items, tmpdir
    except Exception:
        shutil.rmtree(tmpdir, ignore_errors=True)
        raise


def tgz_add_bytes(tar, name, data, mode="0644", mtime=None):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = int(mode, 8)
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    info.mtime = mtime or int(time.time())
    tar.addfile(info, io.BytesIO(data))


def build_data_tar(items, files_list):
    buf = io.BytesIO()
    mtime = int(time.time())
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tar:
        dirs = set()
        for dest, src, mode in items:
            parts = dest.split("/")[:-1]
            for i in range(1, len(parts) + 1):
                d = "/".join(parts[:i])
                if d not in dirs:
                    dirs.add(d)
                    di = tarfile.TarInfo("./" + d)
                    di.type = tarfile.DIRTYPE
                    di.mode = 0o755
                    di.uid = di.gid = 0
                    di.uname = di.gname = "root"
                    di.mtime = mtime
                    tar.addfile(di)
            ti = tarfile.TarInfo("./" + dest)
            ti.size = os.path.getsize(src)
            ti.mode = int(mode, 8)
            ti.uid = ti.gid = 0
            ti.uname = ti.gname = "root"
            ti.mtime = mtime
            with open(src, "rb") as fh:
                tar.addfile(ti, fh)
        # generated file list (used by install.sh --files uninstall)
        tgz_add_bytes(tar, "./usr/share/lusion/files.list", files_list.encode(), "0644", mtime)
    return buf.getvalue()


POSTINST = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
if [ -z "$PKG_UPGRADE" ]; then
	[ -x /etc/uci-defaults/85_luci-theme-lusion ] && /etc/uci-defaults/85_luci-theme-lusion
fi
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null
exit 0
"""

POSTRM = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
[ "$1" = upgrade ] && exit 0
uci -q delete luci.themes.Lusion
if [ "$(uci -q get luci.main.mediaurlbase)" = "/luci-static/lusion" ]; then
	if [ -d /www/luci-static/design ] && [ -f /etc/config/design ]; then
		uci set luci.main.mediaurlbase=/luci-static/design
	elif [ -d /www/luci-static/bootstrap ]; then
		uci set luci.main.mediaurlbase=/luci-static/bootstrap
	elif [ -d /www/luci-static/argon ]; then
		uci set luci.main.mediaurlbase=/luci-static/argon
	else
		uci -q delete luci.main.mediaurlbase
	fi
fi
uci commit luci
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null
exit 0
"""


def build_control_tar(installed_size):
    control = f"""Package: {PKG}
Version: {VERSION_BASE}-{RELEASE}
Depends: libc, luci-base
Source: https://github.com/cheneylaw/luci-theme-lusion
SourceName: {PKG}
License: Apache-2.0
Section: luci
SourceDateEpoch: {int(time.time())}
Architecture: {ARCH}
Installed-Size: {installed_size}
Maintainer: cheneylaw <https://github.com/cheneylaw>
Description: Lusion - glass-style LuCI theme (dashboard, PON optical module, mobile dock)
"""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tar:
        tgz_add_bytes(tar, "./control", control.encode())
        tgz_add_bytes(tar, "./conffiles", b"/etc/config/lusion\n")
        tgz_add_bytes(tar, "./postinst", POSTINST.encode(), "0755")
        tgz_add_bytes(tar, "./postrm", POSTRM.encode(), "0755")
    return buf.getvalue()


def build_apk(items, files_list):
    """Build an APKv3 package with the host apk-tools 3.x binary if available."""
    apk_bin = os.environ.get("APK_BIN") or shutil.which("apk")
    if not apk_bin or not os.path.isfile(apk_bin):
        print("skip .apk (apk-tools 3.x not found; set APK_BIN=/path/to/apk to enable)")
        return None

    stage = tempfile.mkdtemp(prefix="lusion-apk-")
    sdir = tempfile.mkdtemp(prefix="lusion-apk-scripts-")
    try:
        os.chmod(stage, 0o755)
        os.chmod(sdir, 0o755)
        for dest, src, mode in items:
            out = os.path.join(stage, dest)
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.copyfile(src, out)
            os.chmod(out, int(mode, 8))
        for dp, _, _ in os.walk(stage):
            os.chmod(dp, 0o755)

        os.makedirs(os.path.join(stage, "usr/share/lusion"), exist_ok=True)
        with open(os.path.join(stage, "usr/share/lusion/files.list"), "w") as fh:
            fh.write(files_list)

        all_files = []
        for dp, _, fns in os.walk(stage):
            for fn in fns:
                rel = os.path.relpath(os.path.join(dp, fn), stage).replace(os.sep, "/")
                all_files.append("/" + rel)

        pkgmeta = os.path.join(stage, "lib/apk/packages")
        os.makedirs(pkgmeta, exist_ok=True)
        with open(os.path.join(pkgmeta, PKG + ".list"), "w") as fh:
            fh.write("\n".join(sorted(all_files)) + "\n")

        conf = "/etc/config/lusion"
        with open(os.path.join(pkgmeta, PKG + ".conffiles"), "w") as fh:
            fh.write(conf + "\n")
        with open(os.path.join(stage, conf.lstrip("/")), "rb") as fh:
            conf_hash = hashlib.sha256(fh.read()).hexdigest()
        with open(os.path.join(pkgmeta, PKG + ".conffiles_static"), "w") as fh:
            fh.write(f"{conf} {conf_hash}\n")

        post_body = POSTINST.split("\n", 1)[1]
        header_body = (
            '#!/bin/sh\n'
            '[ "${IPKG_NO_SCRIPT}" = "1" ] && exit 0\n'
            '[ -s ${IPKG_INSTROOT}/lib/functions.sh ] || exit 0\n'
            '. ${IPKG_INSTROOT}/lib/functions.sh\n'
            'export root="${IPKG_INSTROOT}"\n'
            'export pkgname="%s"\n'
            'add_group_and_user\n'
            'default_postinst\n' % PKG
        )
        post_upgrade = "#!/bin/sh\nexport PKG_UPGRADE=1\n" + header_body.split("\n", 1)[1] + post_body
        pre_deinstall = (
            '#!/bin/sh\n'
            '[ -s "${IPKG_INSTROOT}/lib/functions.sh" ] || exit 0\n'
            '. ${IPKG_INSTROOT}/lib/functions.sh\n'
            'export root="${IPKG_INSTROOT}"\n'
            'export pkgname="%s"\n'
            'default_prerm\n' % PKG
        )
        scripts = {
            "post-install": header_body + post_body,
            "post-upgrade": post_upgrade,
            "pre-deinstall": pre_deinstall,
            "post-deinstall": POSTRM,
        }
        script_paths = {}
        for name, body in scripts.items():
            path = os.path.join(sdir, name)
            with open(path, "w") as fh:
                fh.write(body)
            os.chmod(path, 0o755)
            script_paths[name] = path

        apk_version = f"{VERSION_BASE}-r{RELEASE}"
        apk_name = f"{PKG}-{apk_version}.apk"
        apk_path = os.path.join(DIST, apk_name)
        cmd = [
            apk_bin, "mkpkg",
            "--info", f"name:{PKG}",
            "--info", f"version:{apk_version}",
            "--info", "tags:openwrt:section=luci",
            "--info", "description:Lusion - glass-style LuCI theme (dashboard, PON optical module, mobile dock)",
            "--info", "arch:noarch",
            "--info", "license:Apache-2.0",
            "--info", "origin:https://github.com/cheneylaw/luci-theme-lusion",
            "--info", "url:https://github.com/cheneylaw/luci-theme-lusion",
            "--info", "maintainer:cheneylaw <https://github.com/cheneylaw>",
            "--info", "depends:libc luci-base",
        ]
        for name in ("post-install", "post-upgrade", "pre-deinstall", "post-deinstall"):
            cmd += ["--script", f"{name}:{script_paths[name]}"]
        cmd += ["--files", stage, "--output", apk_path]

        if getattr(os, "geteuid", lambda: 1)() != 0 and shutil.which("unshare"):
            cmd = ["unshare", "-r"] + cmd
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit(f"apk mkpkg failed ({r.returncode}): {r.stderr.strip()}")
        return apk_path
    finally:
        shutil.rmtree(stage, ignore_errors=True)
        shutil.rmtree(sdir, ignore_errors=True)


def ar_member(name, data):
    hdr = f"{name:<16}{int(time.time()):<12}{0:<6}{0:<6}{'100644':<8}{len(data):<10}`\n".encode()
    out = hdr + data
    if len(data) % 2:
        out += b"\n"
    return out


def main():
    os.makedirs(DIST, exist_ok=True)
    items = collect()
    raw_total = sum(os.path.getsize(s) for _, s, _ in items)
    items, min_tmpdir = minify_items(items)
    total = sum(os.path.getsize(s) for _, s, _ in items)
    if total != raw_total:
        print(f"minified assets: {raw_total} -> {total} bytes")
    try:
        # usr/share/lusion/files.list is generated; account for it in the file list too
        rels = [d for d, _, _ in items] + ["usr/share/lusion/files.list"]
        files_list = "\n".join("/" + r for r in sorted(rels)) + "\n"

        data_tar = build_data_tar(items, files_list)
        control_tar = build_control_tar(total // 1024)

        ipk_name = f"{PKG}_{VERSION_BASE}-{RELEASE}_all.ipk"
        ipk_path = os.path.join(DIST, ipk_name)
        with open(ipk_path, "wb") as fh:
            fh.write(b"!<arch>\n")
            fh.write(ar_member("debian-binary", b"2.0\n"))
            fh.write(ar_member("control.tar.gz", control_tar))
            fh.write(ar_member("data.tar.gz", data_tar))

        files_name = f"lusion-files-v{VERSION}.tar.gz"
        files_path = os.path.join(DIST, files_name)
        with open(files_path, "wb") as fh:
            fh.write(data_tar)

        apk_path = build_apk(items, files_list)
    finally:
        if min_tmpdir:
            shutil.rmtree(min_tmpdir, ignore_errors=True)

    sums = {}
    outputs = [ipk_path, files_path]
    if apk_path:
        outputs.insert(1, apk_path)
    for p in outputs:
        sums[os.path.basename(p)] = hashlib.sha256(open(p, "rb").read()).hexdigest()
    with open(os.path.join(DIST, "SHA256SUMS"), "w") as fh:
        for n, h in sums.items():
            fh.write(f"{h}  {n}\n")

    print(f"built {ipk_path} ({os.path.getsize(ipk_path)} bytes, {len(rels)} files)")
    if apk_path:
        print(f"built {apk_path} ({os.path.getsize(apk_path)} bytes)")
    print(f"built {files_path} ({os.path.getsize(files_path)} bytes)")
    for n, h in sums.items():
        print(f"  {h}  {n}")


if __name__ == "__main__":
    main()
