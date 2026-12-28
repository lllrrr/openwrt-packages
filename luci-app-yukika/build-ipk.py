#!/usr/bin/env python3
"""
Cross-platform (Windows / Linux / macOS) Zero-SDK OpenWrt .ipk packager for luci-app-yukika.
Produces a 100% standard opkg .ipk archive with Unix LF normalization and exact POSIX permissions.
"""

import io
import os
import sys
import tarfile
import time
from pathlib import Path

PKG_NAME = "luci-app-yukika"
PKG_VERSION = "1.2.0"
PKG_ARCH = "all"

EXEC_PATHS = {
    "etc/init.d/yukika",
    "etc/uci-defaults/99-yukika",
    "usr/bin/yukika-update.sh",
    "usr/libexec/rpcd/luci.yukika",
    "usr/share/yukika/gen_config.uc",
    "usr/share/yukika/import_nodes.uc",
    "usr/share/yukika/ping_nodes.uc",
}


def add_bytes_to_tar(tf: tarfile.TarFile, arcname: str, data: bytes, mode: int, mtime: int):
    info = tarfile.TarInfo(name=arcname)
    info.size = len(data)
    info.mode = mode
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    info.mtime = mtime
    tf.addfile(info, io.BytesIO(data))


def add_dir_to_tar(tf: tarfile.TarFile, arcname: str, mtime: int):
    info = tarfile.TarInfo(name=arcname)
    info.type = tarfile.DIRTYPE
    info.mode = 0o755
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    info.mtime = mtime
    tf.addfile(info)


def read_unix_bytes(path: Path) -> bytes:
    raw = path.read_bytes()
    return raw.replace(b"\r\n", b"\n")


def build_ipk(project_dir: Path, out_ipk: Path):
    mtime = int(time.time())
    files_map: dict[str, bytes] = {}

    root_dir = project_dir / "root"
    for p in sorted(root_dir.rglob("*")):
        if p.is_file():
            rel = p.relative_to(root_dir).as_posix()
            files_map[rel] = read_unix_bytes(p)

    htdocs_dir = project_dir / "htdocs"
    for p in sorted(htdocs_dir.rglob("*")):
        if p.is_file():
            rel = "www/" + p.relative_to(htdocs_dir).as_posix()
            files_map[rel] = read_unix_bytes(p)

    # Build data.tar.gz
    data_buf = io.BytesIO()
    seen_dirs = set()
    total_size = 0
    with tarfile.open(fileobj=data_buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        add_dir_to_tar(tf, ".", mtime)
        seen_dirs.add(".")
        for rel, content in sorted(files_map.items()):
            total_size += len(content)
            parts = rel.split("/")[:-1]
            cur = "."
            for part in parts:
                cur = f"{cur}/{part}"
                if cur not in seen_dirs:
                    add_dir_to_tar(tf, cur, mtime)
                    seen_dirs.add(cur)
            mode = 0o755 if rel in EXEC_PATHS else 0o644
            add_bytes_to_tar(tf, f"./{rel}", content, mode, mtime)

    data_tar_gz = data_buf.getvalue()
    installed_kb = max(1, (total_size + 1023) // 1024)

    control_txt = (
        f"Package: {PKG_NAME}\n"
        f"Version: {PKG_VERSION}\n"
        f"Depends: libc, luci-base, sing-box, kmod-tun, curl, ca-bundle, ucode, ucode-mod-uci\n"
        f"Section: luci\n"
        f"Architecture: {PKG_ARCH}\n"
        f"Installed-Size: {installed_kb}\n"
        f"Maintainer: Yukika Project\n"
        f"Description: Minimal low-memory LuCI transparent proxy plugin for ImmortalWrt 24.10+ (fw4/nftables) powered by single-process sing-box 1.12 TUN mode with kernel-level GeoIP direct bypass.\n"
    ).encode("utf-8")

    conffiles_txt = b"/etc/config/yukika\n"

    postinst_txt = (
        "#!/bin/sh\n"
        "[ -n \"${IPKG_INSTROOT}\" ] && exit 0\n"
        "[ -x /etc/uci-defaults/99-yukika ] && /etc/uci-defaults/99-yukika && rm -f /etc/uci-defaults/99-yukika\n"
        "if [ \"$(uci -q get yukika.main.enabled 2>/dev/null)\" = \"1\" ]; then\n"
        "\t/etc/init.d/yukika enable >/dev/null 2>&1 || true\n"
        "\t/etc/init.d/yukika restart >/dev/null 2>&1 || true\n"
        "fi\n"
        "exit 0\n"
    ).encode("utf-8")

    prerm_txt = (
        "#!/bin/sh\n"
        "[ -n \"${IPKG_INSTROOT}\" ] && exit 0\n"
        "/etc/init.d/yukika stop >/dev/null 2>&1 || true\n"
        "/etc/init.d/yukika disable >/dev/null 2>&1 || true\n"
        "sed -i '/# yukika-update/d' /etc/crontabs/root 2>/dev/null || true\n"
        "exit 0\n"
    ).encode("utf-8")

    postrm_txt = (
        "#!/bin/sh\n"
        "[ -n \"${IPKG_INSTROOT}\" ] && exit 0\n"
        "rm -f /tmp/luci-indexcache*\n"
        "rm -rf /tmp/luci-modulecache/*\n"
        "/etc/init.d/rpcd reload >/dev/null 2>&1 || true\n"
        "exit 0\n"
    ).encode("utf-8")

    # Build control.tar.gz
    ctrl_buf = io.BytesIO()
    with tarfile.open(fileobj=ctrl_buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        add_dir_to_tar(tf, ".", mtime)
        add_bytes_to_tar(tf, "./control", control_txt, 0o644, mtime)
        add_bytes_to_tar(tf, "./conffiles", conffiles_txt, 0o644, mtime)
        add_bytes_to_tar(tf, "./postinst", postinst_txt, 0o755, mtime)
        add_bytes_to_tar(tf, "./prerm", prerm_txt, 0o755, mtime)
        add_bytes_to_tar(tf, "./postrm", postrm_txt, 0o755, mtime)
    ctrl_tar_gz = ctrl_buf.getvalue()

    debian_binary = b"2.0\n"

    out_ipk.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(out_ipk, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        add_bytes_to_tar(tf, "./debian-binary", debian_binary, 0o644, mtime)
        add_bytes_to_tar(tf, "./control.tar.gz", ctrl_tar_gz, 0o644, mtime)
        add_bytes_to_tar(tf, "./data.tar.gz", data_tar_gz, 0o644, mtime)

    print(f"Built IPK: {out_ipk} ({out_ipk.stat().st_size} bytes)")


if __name__ == "__main__":
    proj = Path(__file__).resolve().parent
    default_out = proj / "dist" / f"{PKG_NAME}_{PKG_VERSION}_{PKG_ARCH}.ipk"
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else default_out
    build_ipk(proj, target)
