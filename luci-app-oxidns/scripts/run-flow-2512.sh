#!/bin/sh
# Run flow-check-2512.sh against a real OpenWrt rootfs, setting up the chroot
# bits it needs. One command instead of remembering the bind mounts.
#
# Usage: run-flow-2512.sh [unpacked-rootfs]
#        OPENWRT_DIR=<build tree> run-flow-2512.sh
#
# Rootfs discovery (no argument): the packed image first
# (bin/targets/*/*/rootfs.tar.gz, exactly what a user flashes), then an
# unpacked build-tree root (staging_dir/target-*/root-*). The staging root is
# the second choice because it is not fully populated -- applet links such as
# /bin/stat appear later -- and this test needs the shipped layout.
#
# Needs root (chroot + bind mounts). In a user namespace, `unshare -r` is
# enough. Exit codes: 0 pass, 1 failure, 2 no rootfs / no privileges.
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT="${1:-${OPENWRT_ROOT:-}}"
TMPROOT=""

if [ -z "$ROOT" ] && [ -n "${OPENWRT_DIR:-}" ]; then
	# Prefer the container/targz rootfs, then any *rootfs.tar.gz: the packaged
	# image is exactly what a user flashes, unlike a partially populated build
	# tree root.
	for pat in targz-rootfs.tar.gz rootfs.tar.gz; do
		TGZ="$(ls "$OPENWRT_DIR"/bin/targets/*/*/*"$pat" 2>/dev/null | head -n 1)"
		if [ -n "$TGZ" ]; then break; fi
	done
	if [ -n "$TGZ" ]; then
		TMPROOT="$(mktemp -d)"
		ROOT="$TMPROOT/root"
		mkdir -p "$ROOT"
		if ! tar xzf "$TGZ" -C "$ROOT"; then
			echo "FAIL: could not unpack $TGZ" >&2
			rm -rf "$TMPROOT"
			exit 1
		fi
		echo "using the packed image: $TGZ"
	fi
fi
if [ -z "$ROOT" ] && [ -n "${OPENWRT_DIR:-}" ]; then
	for d in "$OPENWRT_DIR"/staging_dir/target-*/root-*; do
		if [ -d "$d" ]; then
			ROOT="$d"
			echo "using the build tree root: $d (may be incomplete)" >&2
			break
		fi
	done
fi
if [ -z "$ROOT" ]; then
	echo "SKIP: no rootfs. Pass an unpacked rootfs dir, or set OPENWRT_DIR to a" >&2
	echo "      build tree with bin/targets/*/*/rootfs.tar.gz." >&2
	exit 2
fi
[ -x "$ROOT/bin/busybox" ] || { echo "missing $ROOT/bin/busybox" >&2; exit 2; }

if [ "$(id -u)" != 0 ]; then
	echo "SKIP: chroot needs root; re-run with sudo, or 'unshare -r'." >&2
	if [ -n "$TMPROOT" ]; then rm -rf "$TMPROOT"; fi
	exit 2
fi

mounts=""
for f in null zero urandom random; do
	[ -e "$ROOT/dev/$f" ] || : > "$ROOT/dev/$f"
	if mount --bind "/dev/$f" "$ROOT/dev/$f" 2>/dev/null; then
		mounts="$mounts $f"
	fi
done
if mount -t proc proc "$ROOT/proc" 2>/dev/null; then
	mounts="$mounts proc"
fi

cleanup() {
	for f in $mounts; do
		if [ "$f" = proc ]; then
			umount "$ROOT/proc" 2>/dev/null || true
		else
			umount "$ROOT/dev/$f" 2>/dev/null || true
		fi
	done
	rm -f "$ROOT/tmp/flow-check-2512.sh" 2>/dev/null || true
	if [ -n "$TMPROOT" ]; then rm -rf "$TMPROOT"; fi
}
trap cleanup EXIT HUP INT TERM

cp "$HERE/flow-check-2512.sh" "$ROOT/tmp/flow-check-2512.sh"
chmod +x "$ROOT/tmp/flow-check-2512.sh"

# Optional: overlay the working tree's packaged files on the image, so this
# tests the code under review instead of whatever the image happened to be
# built from. Set OXIDNS_SRC to the repository root.
if [ -n "${OXIDNS_SRC:-}" ] && [ -d "$OXIDNS_SRC/root" ]; then
	( cd "$OXIDNS_SRC/root" && tar cf - . ) | ( cd "$ROOT" && tar xf - )
	echo "overlaid $OXIDNS_SRC/root onto the image"
fi

# A downloaded rootfs has no OxiDNS core, so validate_config_file() would stop
# at "binary not found" and the config_save / backup / conflict assertions
# would either fail or pass for the wrong reason. Install a minimal `check`
# stub only when the real binary is absent; a booted device is left untouched.
if [ ! -x "$ROOT/usr/bin/oxidns" ]; then
	mkdir -p "$ROOT/usr/bin"
	cat > "$ROOT/usr/bin/oxidns" <<'OXIDNS_STUB'
#!/bin/sh
# flow-check stub: accepts well-formed configs, rejects the malformed sample.
[ "${1:-}" = "check" ] || exit 1
FILE=""
while [ "$#" -gt 0 ]; do
	if [ "$1" = "-c" ]; then shift; FILE="${1:-}"; break; fi
	shift
done
[ -n "$FILE" ] && [ -r "$FILE" ] || exit 1
if grep -q '\[unclosed' "$FILE"; then
	echo 'YAML parse error: unclosed flow sequence'
	exit 1
fi
echo 'configuration is valid'
OXIDNS_STUB
	chmod +x "$ROOT/usr/bin/oxidns"
	echo "installed oxidns check stub (no core binary in this rootfs)"
fi

# stat and uci are part of the shipped image; a partial build root may lack
# them. Report that here instead of failing later with a vague message.
for tool in stat uci; do
	if ! chroot "$ROOT" /bin/sh -c "command -v $tool" >/dev/null 2>&1; then
		echo "FAIL: $tool is missing from $ROOT (use the packed image, not a partial build root)" >&2
		exit 1
	fi
done
# Credential generation reads /dev/urandom; without it the test would report a
# confusing random_failed instead of the real cause.
if ! chroot "$ROOT" /bin/sh -c 'test -r /dev/urandom'; then
	echo "FAIL: /dev/urandom is not reachable inside $ROOT; cannot test credential generation" >&2
	exit 1
fi

rc=0
chroot "$ROOT" /bin/sh /tmp/flow-check-2512.sh || rc=$?
exit "$rc"
