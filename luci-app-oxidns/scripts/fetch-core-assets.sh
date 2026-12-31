#!/bin/sh
#
# Fetch the pinned upstream OxiDNS core release tarballs and verify every
# byte against the firmware trust root (root/usr/share/oxidns/runtime-pins.json).
#
# This is the independent-release counterpart of oxidns-core/Makefile: it does
# not need a buildroot, an SDK or a Rust toolchain. The core itself is a Rust
# binary that upstream (svenshi/oxidns) publishes prebuilt for musl targets;
# this script fetches those canonical artifacts, verifies their SHA-256 against
# the same pins the device enforces, and stages them as release assets. The
# raw tarball is exactly what the LuCI "Core" page update check and the
# buildroot oxidns-core package consume, so a release built here is usable
# without buddycompile.
#
# Usage:
# scripts/fetch-core-assets.sh --manifest
# Print "arch<TAB>rust_target<TAB>sha256<TAB>binary_sha256" rows decoded
# from runtime-pins.json and exit. No network. Used by offline tests.
# scripts/fetch-core-assets.sh [OUT_DIR] [CORE_TAG]
# Download + verify every supported target into OUT_DIR (default
# dist-core). CORE_TAG defaults to the tag pinned in runtime-pins.json.
# Writes SHA256SUMS.core. Fail closed on any missing/invalid pin.
set -eu

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

PINS="root/usr/share/oxidns/runtime-pins.json"
[ -f "$PINS" ] || { printf 'missing %s\n' "$PINS" >&2; exit 1; }

need_cmd() {
	command -v "$1" >/dev/null 2>&1 || {
		printf 'required command not found: %s\n' "$1" >&2
		exit 1
	}
}

# Decode the trust root once. A format other than 2, or any target without a
# 64-hex archive hash, is a hard error -- never silently widen the trust set.
manifest() {
	need_cmd node
	node -e '
const fs = require("fs");
const pins = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
if (pins.format !== 2 || !pins.core || !pins.core.tag || !pins.core.targets)
  throw new Error("runtime-pins.json: expected format 2 with core.tag and core.targets");
const keys = Object.keys(pins.core.targets);
if (keys.length < 5) throw new Error("runtime-pins.json: fewer than 5 core targets");
for (const key of keys) {
  const t = pins.core.targets[key];
  if (!t.rust_target || !/^[0-9a-fA-F]{64}$/.test(t.sha256 || ""))
    throw new Error(`runtime-pins.json: invalid archive pin for ${key}`);
  const bin = t.binary_sha256 || "";
  if (bin && !/^[0-9a-fA-F]{64}$/.test(bin))
    throw new Error(`runtime-pins.json: invalid binary pin for ${key}`);
  process.stdout.write(`${key}\t${t.rust_target}\t${t.sha256}\t${bin}\n`);
}
' "$PINS"
}

if [ "${1:-}" = "--manifest" ]; then
	manifest
	exit 0
fi

need_cmd node
need_cmd tar
need_cmd awk
if command -v sha256sum >/dev/null 2>&1; then
	sha256_of() { sha256sum "$1" | awk '{ print $1 }'; }
elif command -v shasum >/dev/null 2>&1; then
	sha256_of() { shasum -a 256 "$1" | awk '{ print $1 }'; }
else
	printf 'required command not found: sha256sum (or shasum)\n' >&2
	exit 1
fi

OUT_DIR="${1:-dist-core}"
CORE_TAG="${2:-}"
if [ -z "$CORE_TAG" ]; then
	CORE_TAG="$(node -e '
const fs = require("fs");
const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write(p.core.tag);
' "$PINS")"
fi
case "$CORE_TAG" in
	v*) ;;
	*) CORE_TAG="v$CORE_TAG" ;;
esac

# Never stage artifacts into the repo root or the source tree: doing so could
# overwrite tracked files (including the pins themselves).
mkdir -p "$OUT_DIR"
OUT_ABS="$(cd "$OUT_DIR" && pwd -P)"
ROOT_ABS="$(pwd -P)"
case "$OUT_ABS" in
	"$ROOT_ABS" | "$ROOT_ABS/root" | "$ROOT_ABS/root/"*)
		printf 'ERROR: OUT_DIR must be outside the repo root and root/ tree\n' >&2
		exit 1
		;;
esac
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/fetch-core-assets.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT HUP INT TERM

MANIFEST="$TMP_DIR/manifest.tsv"
manifest > "$MANIFEST"

# Validate an untrusted tar before it is trusted as a release asset: no
# absolute paths, no parent traversal, no links/devices/FIFOs.
validate_tar() {
	archive="$1"
	label="$2"
	listing="$TMP_DIR/$label.list"
	verbose="$TMP_DIR/$label.verbose"
	if ! tar -tzf "$archive" > "$listing" 2>/dev/null; then
		printf 'ERROR: %s is not a readable gzip tar\n' "$label" >&2
		return 1
	fi
	if ! tar -tvzf "$archive" > "$verbose" 2>/dev/null; then
		printf 'ERROR: cannot list %s members with modes\n' "$label" >&2
		return 1
	fi
	if awk '
		{ p = $0; sub(/^\.\//, "", p);
		  if (p ~ /^\// || p ~ /(^|\/)\.\.(\/|$)/ || p ~ /\\/ || p ~ / -> /) bad = 1 }
		END { exit bad ? 0 : 1 }
	' "$listing"; then
		printf 'ERROR: %s contains absolute, traversal or link paths\n' "$label" >&2
		return 1
	fi
	if awk '
		{
			m = $1
			if (m !~ /^[-d][-rwx]{9}$/ || m ~ /[sSStT]/) bad = 1
			size = 0
			for (i = 2; i <= NF; i++)
				if ($i ~ /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/) { size = $(i - 1); break }
			if (size !~ /^[0-9]+$/) bad = 1
			else { total += size; if (total > 268435456) bad = 1 }
		}
		END { exit bad ? 0 : 1 }
	' "$verbose"; then
		printf 'ERROR: %s contains links, devices, special modes or oversized entries\n' "$label" >&2
		return 1
	fi
	# The canonical archive must contain the entry points the device expects.
	# A directory is listed with a trailing slash (webui/), so normalise it.
	normalised="$TMP_DIR/$label.normalised"
	sed 's#/$##' "$listing" | LC_ALL=C sort -u > "$normalised"
	for member in oxidns config.yaml LICENSE webui; do
		grep -qx "$member" "$normalised" || {
			printf 'ERROR: %s is missing expected member %s\n' "$label" "$member" >&2
			return 1
		}
	done
}

download() {
	url="$1"
	out="$2"
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --retry 3 -o "$out" "$url"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -O "$out" "$url"
	else
		printf 'required command not found: curl (or wget)\n' >&2
		return 1
	fi
}

SUM_FILE="$OUT_DIR/SHA256SUMS.core"
: > "$SUM_FILE"
count=0
while IFS="$(printf '\t')" read -r arch rust_target archive_sha binary_sha; do
	[ -n "$arch" ] || continue
	asset="oxidns-$rust_target.tar.gz"
	url="https://github.com/svenshi/oxidns/releases/download/$CORE_TAG/$asset"
	staged="$TMP_DIR/$asset"
	printf 'fetch-core-assets: %s (%s)\n' "$asset" "$CORE_TAG" >&2
	download "$url" "$staged"

	actual="$(sha256_of "$staged")"
	if [ "$actual" != "$archive_sha" ]; then
		printf 'ERROR: %s SHA256 mismatch: expected %s, got %s\n' \
			"$asset" "$archive_sha" "$actual" >&2
		exit 1
	fi
	validate_tar "$staged" "$arch"

	# Where upstream publishes a binary digest, verify the unpacked ELF too.
	if [ -n "$binary_sha" ]; then
		bin_copy="$TMP_DIR/$arch.oxidns"
		tar -xOzf "$staged" oxidns > "$bin_copy" 2>/dev/null || {
			printf 'ERROR: cannot extract oxidns from %s\n' "$asset" >&2
			exit 1
		}
		bin_actual="$(sha256_of "$bin_copy")"
		if [ "$bin_actual" != "$binary_sha" ]; then
			printf 'ERROR: %s binary SHA256 mismatch: expected %s, got %s\n' \
				"$asset" "$binary_sha" "$bin_actual" >&2
			exit 1
		fi
	fi

	cp "$staged" "$OUT_DIR/$asset"
	printf '%s  %s\n' "$actual" "$asset" >> "$SUM_FILE"
	count=$((count + 1))
done < "$MANIFEST"

[ "$count" -ge 5 ] || {
	printf 'ERROR: expected at least 5 core assets, staged %s\n' "$count" >&2
	exit 1
}
(cd "$OUT_DIR" && {
	if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS.core;
	else shasum -a 256 -c SHA256SUMS.core; fi
}) >/dev/null || {
	printf 'ERROR: SHA256SUMS.core self-check failed\n' >&2
	exit 1
}
printf 'fetch-core-assets: staged %s verified core assets in %s\n' "$count" "$OUT_DIR" >&2
