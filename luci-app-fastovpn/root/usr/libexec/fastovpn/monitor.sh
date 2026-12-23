#!/bin/sh
# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only
# Lightweight OpenVPN peer connect/disconnect & endpoint change monitor (status-version 2)

FOVPN_LIB_DIR="${FOVPN_LIB_DIR:-/usr/libexec/fastovpn}"
. "${FOVPN_LIB_DIR}/log.sh"

TAB="$(printf '\t')"
_ug() { uci -q get "$1" 2>/dev/null || true; }

_peer_label() {
	local id="$1" name ip
	name="$(_ug "fastovpn.${id}.name")"
	ip="$(_ug "fastovpn.${id}.tunnel_ip")"
	if [ -n "$name" ] || [ -n "$ip" ]; then
		printf '%s (%s)' "${name:-$id}" "${ip:-?}"
	else
		printf '%s' "$id"
	fi
}

_prev_lookup() {
	local target="$1" sid sip sep
	PREV_FOUND=0; PREV_EP=""
	[ -f "$FOVPN_STATE_FILE" ] || return 1
	while IFS="$TAB" read -r sid sip sep; do
		if [ "$sid" = "$target" ]; then
			PREV_FOUND=1; PREV_EP="$sep"
			return 0
		fi
	done < "$FOVPN_STATE_FILE"
	return 1
}

run_check() {
	fovpn_monitor_enabled || return 0
	local srv cli role iface tmp cur_list cn real_addr virt_ip label sid sip sep
	srv="$(_ug fastovpn.server.iface)"
	cli="$(_ug fastovpn.client.iface)"
	if [ -n "$srv" ]; then role="server"; iface="$srv"
	elif [ -n "$cli" ]; then role="client"; iface="$cli"
	else return 0
	fi

	[ "$role" = "server" ] && [ "$(_ug fastovpn.server.enabled)" = "0" ] && return 0
	[ "$role" = "client" ] && [ "$(_ug fastovpn.client.enabled)" = "0" ] && return 0
	[ "$role" = "server" ] || return 0
	[ -f "$FOVPN_STATUS_FILE" ] || return 0

	tmp="${FOVPN_STATE_FILE}.tmp"
	: > "$tmp"

	cur_list="$(awk -F',' '$1 == "CLIENT_LIST" && $2 != "" { print $2 "\t" $4 "\t" $3 }' "$FOVPN_STATUS_FILE" 2>/dev/null || true)"
	if [ -n "$cur_list" ]; then
		printf '%s\n' "$cur_list" | while IFS="$TAB" read -r cn virt_ip real_addr; do
			[ -n "$cn" ] || continue
			label="$(_peer_label "$cn")"
			if _prev_lookup "$cn"; then
				if [ -n "$real_addr" ] && [ -n "$PREV_EP" ] && [ "$PREV_EP" != "$real_addr" ]; then
					fovpn_log info conn "Endpoint Changed" "${label} endpoint changed: ${PREV_EP} -> ${real_addr}"
				fi
			else
				fovpn_log info conn "Peer Online" "${label} connected (endpoint ${real_addr:-unknown}, IP ${virt_ip:-?})"
			fi
			printf '%s\t%s\t%s\n' "$cn" "${virt_ip:--}" "${real_addr:--}" >> "$tmp"
		done
	fi

	# Detect peers that were previously online and are now absent
	if [ -f "$FOVPN_STATE_FILE" ]; then
		while IFS="$TAB" read -r sid sip sep; do
			[ -n "$sid" ] || continue
			if ! awk -F'\t' -v id="$sid" '$1 == id { found=1 } END { exit (found ? 0 : 1) }' "$tmp" 2>/dev/null; then
				label="$(_peer_label "$sid")"
				fovpn_log warn conn "Peer Offline" "${label} disconnected (was ${sep:-unknown})"
			fi
		done < "$FOVPN_STATE_FILE"
	fi

	chmod 600 "$tmp" 2>/dev/null || true
	mv -f "$tmp" "$FOVPN_STATE_FILE" 2>/dev/null || true
}

[ "${1:-}" = "--once" ] && { run_check; exit 0; }
while true; do
	run_check
	sleep 30
done
