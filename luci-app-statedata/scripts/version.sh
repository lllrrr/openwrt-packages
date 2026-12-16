#!/bin/sh

# Version normalization shared by CI and local checks.
# Input must match ^[vV]?[0-9A-Za-z._-]+$; at most one leading v/V is removed.
sd_normalize_version() {
	raw=${1-}
	case "$raw" in
		''|*[!0-9A-Za-z._-]*) return 1 ;;
	esac
	case "$raw" in
		[vV]*) raw=${raw#?} ;;
	esac
	[ -n "$raw" ] || return 1
	printf '%s\n' "$raw"
}

sd_release_tag() {
	printf '%s\n' "$1"
}

sd_makefile_version() {
	sed -n 's/^PKG_VERSION:=//p' Makefile | head -n1
}

sd_artifact_name() {
	printf 'luci-app-statedata_%s-all.apk\n' "$1"
}
