#!/bin/sh
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# Lightweight WireGuard peer connect/disconnect & client DDNS refresh monitor

WGF_LIB_DIR="${WGF_LIB_DIR:-/usr/libexec/wgfast}"
. "${WGF_LIB_DIR}/log.sh"

HANDSHAKE_ONLINE_SEC=180
DDNS_COOLDOWN_SEC=180
TAB="$(printf '\t')"

_ug() { uci -q get "$1" 2>/dev/null || true; }
_is_ip() { case "$1" in *:*) return 0 ;; esac; printf '%s\n' "$1" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; }

_peer_meta() {
	local target="$1" s
	P_NAME=""; P_IP=""; P_EN="1"
	for s in $(uci -q show wgfast 2>/dev/null | sed -n 's/^wgfast\.\([^.=]*\)=peer$/\1/p'); do
		[ "$(_ug "wgfast.${s}.public_key")" = "$target" ] || continue
		P_NAME="$(_ug "wgfast.${s}.name")"; P_IP="$(_ug "wgfast.${s}.tunnel_ip")"
		P_EN="$(_ug "wgfast.${s}.enabled")"; [ -n "$P_EN" ] || P_EN="1"
		return 0
	done
	return 1
}

_prev_state() {
	local target="$1" sp ss sep
	PREV_ST=""; PREV_EP=""
	[ -f "$WGF_STATE_FILE" ] || return 1
	while IFS="$TAB" read -r sp ss sep; do
		[ "$sp" = "$target" ] && { PREV_ST="$ss"; PREV_EP="$sep"; return 0; }
	done < "$WGF_STATE_FILE"
	return 1
}

_refresh_ddns() {
	local iface="$1" pub="$2" now="$3" host port last=0
	host="$(_ug network.wgfast_srv.endpoint_host)"; port="$(_ug network.wgfast_srv.endpoint_port)"
	[ -n "$host" ] && [ -n "$port" ] && ! _is_ip "$host" || return 0
	[ -f "$WGF_DDNS_TS_FILE" ] && last="$(cat "$WGF_DDNS_TS_FILE" 2>/dev/null || echo 0)"
	case "$last" in ''|*[!0-9]*) last=0 ;; esac
	[ "$((now - last))" -ge "$DDNS_COOLDOWN_SEC" ] || return 0
	printf '%s\n' "$now" > "$WGF_DDNS_TS_FILE" 2>/dev/null || true
	if wg set "$iface" peer "$pub" endpoint "${host}:${port}" >/dev/null 2>&1; then
		wgf_log info conn "DDNS Refresh" "Refreshed endpoint for ${iface}: ${host}:${port}"
	else
		wgf_log warn conn "DDNS Refresh" "Failed to refresh endpoint ${host}:${port} on ${iface}"
	fi
}

run_check() {
	wgf_monitor_enabled && command -v wg >/dev/null 2>&1 || return 0
	local srv cli role iface dump now tmp n=0 pub psk ep allowed hs rx tx ka st label
	srv="$(_ug wgfast.server.iface)"; cli="$(_ug wgfast.client.iface)"
	if [ -n "$srv" ]; then role="server"; iface="$srv"
	elif [ -n "$cli" ]; then role="client"; iface="$cli"
	else return 0
	fi
	[ "$(_ug "network.${iface}.disabled")" != "1" ] || return 0
	dump="$(wg show "$iface" dump 2>/dev/null)" || return 0
	[ -n "$dump" ] || return 0

	now="$(date +%s 2>/dev/null || echo 0)"; tmp="${WGF_STATE_FILE}.tmp"; : > "$tmp"
	printf '%s\n' "$dump" | while IFS="$TAB" read -r pub psk ep allowed hs rx tx ka; do
		n=$((n + 1)); [ "$n" -eq 1 ] || [ -z "$pub" ] && continue
		case "$hs" in ''|*[!0-9]*) hs=0 ;; esac
		if [ "$hs" -gt 0 ] && [ "$((now - hs))" -lt "$HANDSHAKE_ONLINE_SEC" ]; then st="online"
		elif [ "$hs" -gt 0 ]; then st="offline"
		else st="never"
		fi
		if [ "$role" = "server" ]; then
			if _peer_meta "$pub"; then [ "$P_EN" = "0" ] && continue; label="${P_NAME:-peer} (${P_IP:-?})"
			else label="peer ${pub}"
			fi
		else
			label="Server (${iface})"
		fi
		if _prev_state "$pub"; then
			[ "$PREV_ST" != "online" ] && [ "$st" = "online" ] && wgf_log info conn "Peer Online" "${label} connected (endpoint ${ep:-unknown})"
			[ "$PREV_ST" = "online" ] && [ "$st" != "online" ] && wgf_log warn conn "Peer Offline" "${label} offline (>${HANDSHAKE_ONLINE_SEC}s without handshake)"
			[ "$st" = "online" ] && [ -n "$ep" ] && [ "$ep" != "(none)" ] && [ -n "$PREV_EP" ] && [ "$PREV_EP" != "(none)" ] && [ "$PREV_EP" != "$ep" ] && \
				wgf_log info conn "Endpoint Changed" "${label} endpoint changed: ${PREV_EP} -> ${ep}"
		elif [ "$st" = "online" ]; then
			wgf_log info conn "Peer Online" "${label} connected (endpoint ${ep:-unknown})"
		fi
		[ "$role" = "client" ] && [ "$st" != "online" ] && _refresh_ddns "$iface" "$pub" "$now"
		printf '%s\t%s\t%s\n' "$pub" "$st" "${ep:-(none)}" >> "$tmp"
	done
	chmod 600 "$tmp" 2>/dev/null || true; mv -f "$tmp" "$WGF_STATE_FILE" 2>/dev/null || true
}

[ "${1:-}" = "--once" ] && { run_check; exit 0; }
while true; do run_check; sleep 60; done
