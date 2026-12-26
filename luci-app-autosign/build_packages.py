#!/usr/bin/env python3
import hashlib
import io
import os
import sys
import tarfile
import time

if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.join(BASE_DIR, "root")
DIST_DIR = os.path.join(BASE_DIR, "dist")
CURRENT_TIME = int(time.time())
VERSION = "1.1.2"
PKG_RELEASE = "1"
MAINTAINER = "shamisen-dev"
REPO_URL = "https://github.com/shamisen-dev/luci-app-autosign"

FILES = [
    "etc/config/autosign",
    "etc/init.d/autosign",
    "usr/share/autosign/autosign.sh",
    "usr/share/luci/menu.d/luci-app-autosign.json",
    "usr/share/rpcd/acl.d/luci-app-autosign.json",
    "www/luci-static/resources/view/autosign/tasks.js",
]

POSTINST = """#!/bin/sh
chmod +x /etc/init.d/autosign
chmod +x /usr/share/autosign/autosign.sh
/etc/init.d/autosign enable
/etc/init.d/autosign reload
rm -f /tmp/luci-indexcache /tmp/luci-modulecache/* 2>/dev/null
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null
exit 0
"""

PRERM = """#!/bin/sh
/etc/init.d/autosign stop
/etc/init.d/autosign disable
exit 0
"""

POSTRM = """#!/bin/sh
rm -f /var/log/autosign.log /tmp/autosign_status.txt
rm -f /tmp/luci-indexcache /tmp/luci-modulecache/* 2>/dev/null
/etc/init.d/rpcd reload 2>/dev/null || /etc/init.d/rpcd restart 2>/dev/null
exit 0
"""


def read_unix(filepath):
    with open(filepath, "rb") as f:
        return f.read().replace(b"\r\n", b"\n")


def add_tar_file(tar, name, data, mode):
    info = tarfile.TarInfo(name=name)
    info.size = len(data)
    info.mtime = CURRENT_TIME
    info.mode = mode
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    info.type = tarfile.REGTYPE
    tar.addfile(info, io.BytesIO(data))


def add_tar_dir(tar, name):
    info = tarfile.TarInfo(name=name)
    info.mtime = CURRENT_TIME
    info.mode = 0o755
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    info.type = tarfile.DIRTYPE
    tar.addfile(info)


def build_run(out_path):
    lines = [
        "#!/bin/sh",
        f"# luci-app-autosign {VERSION}-{PKG_RELEASE}",
        "",
        'ACTION="${1:-install}"',
        "",
        "do_install() {",
        f'    echo "正在安装 luci-app-autosign {VERSION}..."',
        "    mkdir -p /etc/config /etc/init.d /usr/share/autosign \\",
        "        /usr/share/luci/menu.d /usr/share/rpcd/acl.d \\",
        "        /www/luci-static/resources/view/autosign",
        "",
    ]

    for rel_path in FILES:
        full_path = os.path.join(ROOT_DIR, rel_path.replace("/", os.sep))
        content = read_unix(full_path).decode("utf-8").rstrip("\n")
        target = "/" + rel_path
        if rel_path == "etc/config/autosign":
            lines.append(f"    if [ ! -f {target} ]; then")
            lines.append(f"        cat << '__AUTOSIGN_EOF__' > {target}")
            lines.append(content)
            lines.append("__AUTOSIGN_EOF__")
            lines.append("    fi")
        else:
            lines.append(f"    cat << '__AUTOSIGN_EOF__' > {target}")
            lines.append(content)
            lines.append("__AUTOSIGN_EOF__")

    lines.extend([
        "",
        "    chmod 755 /etc/init.d/autosign /usr/share/autosign/autosign.sh",
        "    /etc/init.d/autosign enable",
        "    /etc/init.d/autosign reload",
        "    rm -f /tmp/luci-indexcache /tmp/luci-modulecache/* 2>/dev/null",
        "    /etc/init.d/rpcd restart 2>/dev/null",
        '    echo "安装完成，刷新页面后在「服务 -> 定时签到」中配置。"',
        "    exit 0",
        "}",
        "",
        "do_uninstall() {",
        '    echo "正在卸载 luci-app-autosign..."',
        "    /etc/init.d/autosign stop 2>/dev/null",
        "    /etc/init.d/autosign disable 2>/dev/null",
        "    sed -i '/autosign.sh/d' /etc/crontabs/root 2>/dev/null",
        "    rm -f /usr/share/autosign/autosign.sh",
        "    rmdir /usr/share/autosign 2>/dev/null || true",
        "    rm -rf /www/luci-static/resources/view/autosign",
        "    rm -f /usr/share/luci/menu.d/luci-app-autosign.json \\",
        "          /usr/share/rpcd/acl.d/luci-app-autosign.json \\",
        "          /etc/init.d/autosign /etc/config/autosign \\",
        "          /var/log/autosign.log /tmp/autosign_status.txt",
        "    rm -f /tmp/luci-indexcache /tmp/luci-modulecache/* 2>/dev/null",
        "    /etc/init.d/rpcd restart 2>/dev/null",
        '    echo "卸载完成。"',
        "    exit 0",
        "}",
        "",
        'case "$ACTION" in',
        '    install|dotrun|run|"")',
        "        do_install",
        "        ;;",
        "    uninstall|remove)",
        "        do_uninstall",
        "        ;;",
        "    *)",
        '        echo "Usage: $0 [install|uninstall]"',
        "        exit 1",
        "        ;;",
        "esac",
        "",
    ])

    with open(out_path, "wb") as f:
        f.write("\n".join(lines).encode("utf-8"))


def build_apk(out_path, arch="aarch64"):
    data_buf = io.BytesIO()
    uncompressed_size = 0
    with tarfile.open(fileobj=data_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tar:
        dirs_added = set()
        for rel_path in FILES:
            parts = rel_path.split("/")
            for i in range(1, len(parts)):
                dpath = "/".join(parts[:i])
                if dpath not in dirs_added:
                    dirs_added.add(dpath)
                    add_tar_dir(tar, dpath)

            full_path = os.path.join(ROOT_DIR, rel_path.replace("/", os.sep))
            data = read_unix(full_path)
            uncompressed_size += len(data)
            mode = 0o755 if (rel_path.startswith("etc/init.d/") or rel_path.endswith(".sh")) else 0o644
            add_tar_file(tar, rel_path, data, mode)

    data_tar = data_buf.getvalue()
    data_hash = hashlib.sha256(data_tar).hexdigest()

    pkginfo = (
        f"pkgname = luci-app-autosign\n"
        f"pkgver = {VERSION}-r{PKG_RELEASE}\n"
        f"pkgdesc = Scheduled HTTP and script check-in plugin for OpenWrt LuCI\n"
        f"url = {REPO_URL}\n"
        f"builddate = {CURRENT_TIME}\n"
        f"packager = {MAINTAINER}\n"
        f"size = {uncompressed_size}\n"
        f"arch = {arch}\n"
        f"origin = luci-app-autosign\n"
        f"license = Apache-2.0\n"
        f"datahash = {data_hash}\n"
    ).encode("utf-8")

    ctrl_buf = io.BytesIO()
    with tarfile.open(fileobj=ctrl_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tar:
        add_tar_file(tar, ".PKGINFO", pkginfo, 0o644)
        for name, script in ((".post-install", POSTINST), (".pre-deinstall", PRERM), (".post-deinstall", POSTRM)):
            add_tar_file(tar, name, script.replace("\r\n", "\n").encode("utf-8"), 0o755)

    with open(out_path, "wb") as f:
        f.write(ctrl_buf.getvalue())
        f.write(data_tar)


def build_ipk(out_path, arch="all"):
    control_text = (
        f"Package: luci-app-autosign\n"
        f"Version: {VERSION}-{PKG_RELEASE}\n"
        f"Depends: libc, curl\n"
        f"Architecture: {arch}\n"
        f"Section: luci\n"
        f"Category: LuCI\n"
        f"Title: LuCI support for AutoSign\n"
        f"Maintainer: {MAINTAINER}\n"
        f"Description: Scheduled HTTP and script check-in plugin for OpenWrt LuCI.\n"
    )

    ctrl_buf = io.BytesIO()
    with tarfile.open(fileobj=ctrl_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tar:
        add_tar_file(tar, "./control", control_text.encode("utf-8"), 0o644)
        for name, script in (("postinst", POSTINST), ("prerm", PRERM), ("postrm", POSTRM)):
            add_tar_file(tar, f"./{name}", script.replace("\r\n", "\n").encode("utf-8"), 0o755)

    data_buf = io.BytesIO()
    with tarfile.open(fileobj=data_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tar:
        add_tar_dir(tar, ".")
        dirs_added = set()
        for rel_path in FILES:
            parts = rel_path.split("/")
            for i in range(1, len(parts)):
                dpath = "./" + "/".join(parts[:i])
                if dpath not in dirs_added:
                    dirs_added.add(dpath)
                    add_tar_dir(tar, dpath)

            full_path = os.path.join(ROOT_DIR, rel_path.replace("/", os.sep))
            data = read_unix(full_path)
            mode = 0o755 if (rel_path.startswith("etc/init.d/") or rel_path.endswith(".sh")) else 0o644
            add_tar_file(tar, f"./{rel_path}", data, mode)

    members = [
        ("debian-binary", b"2.0\n", 0o100644),
        ("control.tar.gz", ctrl_buf.getvalue(), 0o100644),
        ("data.tar.gz", data_buf.getvalue(), 0o100644),
    ]
    with open(out_path, "wb") as f:
        f.write(b"!<arch>\n")
        for name, data, mode in members:
            header = (
                f"{name:<16}{CURRENT_TIME:<12}0     0     "
                f"{oct(mode)[2:]:<8}{len(data):<10}\x60\n"
            ).encode("ascii")
            f.write(header)
            f.write(data)
            if len(data) % 2 != 0:
                f.write(b"\n")


def main():
    os.makedirs(DIST_DIR, exist_ok=True)

    run_path = os.path.join(DIST_DIR, f"luci-app-autosign-{VERSION}.run")
    apk_path = os.path.join(DIST_DIR, f"luci-app-autosign-{VERSION}-r{PKG_RELEASE}.apk")
    ipk_path = os.path.join(DIST_DIR, f"luci-app-autosign_{VERSION}-{PKG_RELEASE}_all.ipk")

    build_run(run_path)
    build_apk(apk_path)
    build_ipk(ipk_path)

    for path in (run_path, apk_path, ipk_path):
        print(f"Built {os.path.relpath(path, BASE_DIR)} ({os.path.getsize(path)} bytes)")


if __name__ == "__main__":
    main()
