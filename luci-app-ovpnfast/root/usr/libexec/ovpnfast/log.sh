#!/bin/sh
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# Shared RAM-only logging helper for luci-app-ovpnfast

OVPNF_LOG_FILE="${OVPNF_LOG_FILE:-/tmp/ovpnfast.log}"
OVPNF_STATE_FILE="${OVPNF_STATE_FILE:-/tmp/ovpnfast.state}"
OVPNF_STATUS_FILE="${OVPNF_STATUS_FILE:-/tmp/ovpnfast.status}"
OVPNF_MGMT_SOCK="${OVPNF_MGMT_SOCK:-/var/run/ovpnfast.sock}"

ovpnf_log_max_lines() {
	local n=""
	if command -v uci >/dev/null 2>&1; then
		n="$(uci -q get ovpnfast.global.log_max_lines 2>/dev/null || true)"
	fi
	case "$n" in
		''|*[!0-9]*) n=500 ;;
	esac
	[ "$n" -lt 100 ] && n=100
	[ "$n" -gt 5000 ] && n=5000
	printf '%s' "$n"
}

ovpnf_monitor_enabled() {
	local v=""
	if command -v uci >/dev/null 2>&1; then
		v="$(uci -q get ovpnfast.global.log_monitor 2>/dev/null || true)"
	fi
	[ "$v" != "0" ]
}

ovpnf_log_trim() {
	local max="${1:-}" lines
	[ -n "$max" ] || max="$(ovpnf_log_max_lines)"
	[ -f "$OVPNF_LOG_FILE" ] || return 0
	lines="$(wc -l < "$OVPNF_LOG_FILE" 2>/dev/null || echo 0)"
	case "$lines" in
		''|*[!0-9]*) lines=0 ;;
	esac
	if [ "$lines" -gt "$max" ]; then
		tail -n "$max" "$OVPNF_LOG_FILE" > "${OVPNF_LOG_FILE}.tmp" 2>/dev/null && mv -f "${OVPNF_LOG_FILE}.tmp" "$OVPNF_LOG_FILE"
		chmod 600 "$OVPNF_LOG_FILE" 2>/dev/null || true
	fi
}

ovpnf_log() {
	local level="${1:-info}" cat="${2:-op}" tag="${3:-OVPNFast}" msg="${4:-}" ts clean_tag clean_msg
	[ -n "$msg" ] || return 0
	ts="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '1970-01-01 00:00:00')"
	clean_tag="$(printf '%s' "$tag" | tr '\r\n\t' '   ')"
	clean_msg="$(printf '%s' "$msg" | tr '\r\n\t' '   ')"
	(umask 077; printf '%s\t%s\t%s\t%s\t%s\n' "$ts" "$level" "$cat" "$clean_tag" "$clean_msg" >> "$OVPNF_LOG_FILE") 2>/dev/null || true
	ovpnf_log_trim
}

ovpnf_log_clear() {
	(umask 077; : > "$OVPNF_LOG_FILE") 2>/dev/null || true
}
