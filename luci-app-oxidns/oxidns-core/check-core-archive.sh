#!/bin/sh
# Validate an untrusted OxiDNS core release archive and its extracted binary.
#
# This lives in a standalone script rather than inline in oxidns-core/Makefile:
# OpenWrt's package.mk expands Build/Prepare twice through $(eval $(call ...)),
# so awk/shell '$' references written as $$0, $$1, $$i or $$) in the Makefile
# lose their '$' before awk ever sees the program. Keeping the shell logic here
# also lets scripts/check.sh exercise it directly on the host.
#
# Usage:
#   sh check-core-archive.sh check-archive <core.tar.gz>
#   sh check-core-archive.sh check-binary <extracted-oxidns> <rust-target>

set -eu

mode=${1:-}
if [ "$mode" = "check-archive" ]; then
	archive=${2:-}
	[ -n "$archive" ] && [ -f "$archive" ] || {
		printf 'ERROR: core archive not found: %s\n' "$archive" >&2
		exit 1
	}

	listing=$(tar -tzf "$archive" 2>/dev/null) || {
		printf 'ERROR: core archive is not a readable gzip tar\n' >&2
		exit 1
	}
	verbose=$(tar -tvzf "$archive" 2>/dev/null) || {
		printf 'ERROR: cannot list core archive members with modes\n' >&2
		exit 1
	}

	printf '%s\n' "$listing" | awk '
		{ p = $0; sub(/^\.\//, "", p);
		  if (p ~ /^\// || p ~ /(^|\/)\.\.(\/|$)/ || p ~ /\\/ || p ~ / -> /) bad = 1 }
		END { exit bad ? 1 : 0 }
	' || {
		printf 'ERROR: core archive contains unsafe paths or links\n' >&2
		exit 1
	}

	printf '%s\n' "$verbose" | awk '
		{
			m = $1
			if (m !~ /^[-d][-rwx]{9}$/ || m ~ /[sSStT]/) bad = 1
			size = 0
			for (i = 2; i <= NF; i++)
				if ($i ~ /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/) { size = $(i - 1); break }
			if (size !~ /^[0-9]+$/) bad = 1
			else { total += size; if (total > 268435456) bad = 1 }
		}
		END { exit bad ? 1 : 0 }
	' || {
		printf 'ERROR: core archive contains special modes or oversized entries\n' >&2
		exit 1
	}

	normalised=$(printf '%s\n' "$listing" | sed 's#/$##' | LC_ALL=C sort -u)
	for member in oxidns config.yaml LICENSE webui; do
		printf '%s\n' "$normalised" | grep -qx "$member" || {
			printf 'ERROR: core archive is missing expected member %s\n' "$member" >&2
			exit 1
		}
	done
	exit 0
fi

if [ "$mode" = "check-binary" ]; then
	binary=${2:-}
	target=${3:-}
	[ -n "$binary" ] && [ -f "$binary" ] || {
		printf 'ERROR: bundled oxidns binary not found: %s\n' "$binary" >&2
		exit 1
	}

	if command -v file >/dev/null 2>&1; then
		file "$binary" | grep -q 'ELF' || {
			printf 'ERROR: bundled oxidns is not an ELF binary\n' >&2
			exit 1
		}
	fi

	if [ -n "$target" ] && command -v readelf >/dev/null 2>&1; then
		case "$target" in
			x86_64*) expected='X86-64|Advanced Micro Devices|AMD|amd64' ;;
			aarch64*) expected='AArch64|aarch64|ARM64|arm64' ;;
			i686*) expected='Intel 80386|i386|i686|x86' ;;
			arm*) expected='ARM|arm' ;;
			*) exit 0 ;;
		esac
		machine_info=$(readelf -h "$binary" 2>/dev/null || true)
		if printf '%s\n' "$machine_info" | grep -Eqi "$expected"; then
			:
		elif printf '%s\n' "$machine_info" | grep -Eqi 'X86-64|Advanced Micro Devices|AMD|aarch64|ARM64|Intel 80386|i386|i686|ARM'; then
			printf 'ERROR: bundled oxidns ABI does not match %s\n' "$target" >&2
			exit 1
		else
			printf 'WARNING: readelf did not report a recognizable machine type; skipping ABI check for %s\n' "$target" >&2
		fi
	fi
	exit 0
fi

printf 'ERROR: unknown check mode: %s\n' "$mode" >&2
exit 2
