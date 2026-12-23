#!/bin/sh
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# Shared RAM-only logging helper for luci-app-fastovpn

FOVPN_LOG_FILE="${FOVPN_LOG_FILE:-/tmp/fastovpn.log}"
FOVPN_STATE_FILE="${FOVPN_STATE_FILE:-/tmp/fastovpn.state}"
FOVPN_STATUS_FILE="${FOVPN_STATUS_FILE:-/tmp/fastovpn.status}"
FOVPN_MGMT_SOCK="${FOVPN_MGMT_SOCK:-/var/run/fastovpn.sock}"

fovpn_log_max_lines() {
	local n=""
	if command -v uci >/dev/null 2>&1; then
		n="$(uci -q get fastovpn.global.log_max_lines 2>/dev/null || true)"
	fi
	case "$n" in
		''|*[!0-9]*) n=500 ;;
	esac
	[ "$n" -lt 100 ] && n=100
	[ "$n" -gt 5000 ] && n=5000
	printf '%s' "$n"
}

fovpn_monitor_enabled() {
	local v=""
	if command -v uci >/dev/null 2>&1; then
		v="$(uci -q get fastovpn.global.log_monitor 2>/dev/null || true)"
	fi
	[ "$v" != "0" ]
}

fovpn_log_trim() {
	local max="${1:-}" lines
	[ -n "$max" ] || max="$(fovpn_log_max_lines)"
	[ -f "$FOVPN_LOG_FILE" ] || return 0
	lines="$(wc -l < "$FOVPN_LOG_FILE" 2>/dev/null || echo 0)"
	case "$lines" in
		''|*[!0-9]*) lines=0 ;;
	esac
	if [ "$lines" -gt "$max" ]; then
		tail -n "$max" "$FOVPN_LOG_FILE" > "${FOVPN_LOG_FILE}.tmp" 2>/dev/null && mv -f "${FOVPN_LOG_FILE}.tmp" "$FOVPN_LOG_FILE"
		chmod 600 "$FOVPN_LOG_FILE" 2>/dev/null || true
	fi
}

fovpn_log() {
	local level="${1:-info}" cat="${2:-op}" tag="${3:-FastOVPN}" msg="${4:-}" ts clean_tag clean_msg
	[ -n "$msg" ] || return 0
	ts="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '1970-01-01 00:00:00')"
	clean_tag="$(printf '%s' "$tag" | tr '\r\n\t' '   ')"
	clean_msg="$(printf '%s' "$msg" | tr '\r\n\t' '   ')"
	(umask 077; printf '%s\t%s\t%s\t%s\t%s\n' "$ts" "$level" "$cat" "$clean_tag" "$clean_msg" >> "$FOVPN_LOG_FILE") 2>/dev/null || true
	fovpn_log_trim
}

fovpn_log_clear() {
	(umask 077; : > "$FOVPN_LOG_FILE") 2>/dev/null || true
}
