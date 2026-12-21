#!/bin/sh
#
# Build an OpenWrt 25.12 native .apk (apk-tools 3.x ADB container, "ADBd"
# header) from a staged rootfs, using the same `apk mkpkg` call OpenWrt's
# include/package-pack.mk uses. This is the format QiuSimons/luci-app-daeuniverse
# publishes; unlike the legacy gzip-tar concatenation in build-luci-package.sh,
# ADB packages can be indexed into packages.adb and carry real metadata.
#
# Usage:
#   build-apk-mkpkg.sh <apk-tool> <output.apk> <name> <version-rN> \
#       <arch> <description> <url> <license> <origin> <maintainer> \
#       <depends-space-separated> <files-dir> <scripts-dir>
#
# <scripts-dir> may contain post-install / post-upgrade / post-deinstall
# (and pre-* ) files; each existing one is passed via --script.
#
# No signing: OpenWrt's own build here is unsigned too, matching dae. Devices
# install unsigned third-party apks with `apk add --allow-untrusted`.
#
# Reproducibility: SOURCE_DATE_EPOCH (or 1980-01-01) normalises every staged
# file's mtime before mkpkg records it.
set -eu

need() { command -v "$1" >/dev/null 2>&1 || { echo "build-apk-mkpkg: missing $1" >&2; exit 1; }; }
need tar

apk_tool="${1:?usage: build-apk-mkpkg.sh <apk-tool> <out> ...}"
output="${2:?}"
name="${3:?}"
pkgver="${4:?}"
arch="${5:?}"
description="${6:-}"
url="${7:-}"
license="${8:-}"
origin="${9:-}"
maintainer="${10:-}"
depends="${11:-}"
files_dir="${12:?}"
scripts_dir="${13:-}"

[ -x "$apk_tool" ] || { echo "build-apk-mkpkg: not executable: $apk_tool" >&2; exit 1; }
[ -d "$files_dir" ] || { echo "build-apk-mkpkg: no files dir: $files_dir" >&2; exit 1; }
mkdir -p "$(dirname "$output")"

epoch="${SOURCE_DATE_EPOCH:-315532800}"
case "$epoch" in ''|*[!0-9]*) echo "build-apk-mkpkg: bad SOURCE_DATE_EPOCH" >&2; exit 1 ;; esac
touch_stamp="$(date -u -r "$epoch" +%Y%m%d%H%M.%S 2>/dev/null || date -u -d "@$epoch" +%Y%m%d%H%M.%S)"
find "$files_dir" -exec touch -h -t "$touch_stamp" {} + 2>/dev/null || true

# Mirror package-pack.mk: arch noarch for all-architecture LuCI packages.
[ "$arch" = "all" ] && arch="noarch"

set --
set -- "$@" mkpkg
set -- "$@" --info "name:$name"
set -- "$@" --info "version:$pkgver"
set -- "$@" --info "description:$description"
set -- "$@" --info "arch:$arch"
[ -n "$license" ]    && set -- "$@" --info "license:$license"
[ -n "$origin" ]     && set -- "$@" --info "origin:$origin"
[ -n "$url" ]        && set -- "$@" --info "url:$url"
[ -n "$maintainer" ] && set -- "$@" --info "maintainer:$maintainer"
[ -n "$depends" ]    && set -- "$@" --info "depends:$depends"

if [ -n "$scripts_dir" ] && [ -d "$scripts_dir" ]; then
	# The staged control dir uses apk's dot-prefixed names (.post-install);
	# OpenWrt's staging uses bare names. Accept both.
	for hook in pre-install post-install pre-upgrade post-upgrade pre-deinstall post-deinstall; do
		script_file=""
		[ -f "$scripts_dir/$hook" ] && script_file="$scripts_dir/$hook"
		[ -z "$script_file" ] && [ -f "$scripts_dir/.$hook" ] && script_file="$scripts_dir/.$hook"
		[ -n "$script_file" ] || continue
		chmod 755 "$script_file"
		set -- "$@" --script "$hook:$script_file"
	done
fi

set -- "$@" --files "$files_dir"
set -- "$@" --output "$output"

# fakeroot (when available) makes payload files root-owned on an unprivileged
# CI runner; without it apk still builds a valid package, just owned by the
# build user. OpenWrt's host apk is glibc-linked, so LD_PRELOAD works here.
if command -v fakeroot >/dev/null 2>&1; then
	fakeroot -- "$apk_tool" "$@"
else
	"$apk_tool" "$@"
fi

[ -f "$output" ] || { echo "build-apk-mkpkg: no output produced" >&2; exit 1; }
printf 'build-apk-mkpkg: wrote %s\n' "$output"
