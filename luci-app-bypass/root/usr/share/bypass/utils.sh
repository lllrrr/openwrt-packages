#!/bin/sh
# Copyright (c) 2026 Eugene Chan
# SPDX-License-Identifier: MIT
#
# Shared library for luci-app-bypass. Sourced by app.sh, the nftables backend, the init script and the rpcd api.sh helper.
#
# Conventions mirror openwrt-passwall2/utils.sh but are trimmed: no Lua runtime,
# no i18n indirection, plain-text logging.

CONFIG=bypass
# Runtime state contains NaiveProxy credentials and WireGuard private keys.
# Make every file created by a script sourcing this library private by default;
# explicitly public artifacts (the fw4 include and Direct IP conffile) set their
# own modes after creation.
umask 077
APP_PATH=/usr/share/${CONFIG}
TMP_PATH=/tmp/etc/${CONFIG}
TMP_PATH2=${TMP_PATH}_tmp
LOG_FILE=/tmp/log/${CONFIG}.log
TMP_ACL_PATH=${TMP_PATH}/acl
TMP_BIN_PATH=${TMP_PATH}/bin
TMP_PID_PATH=${TMP_PATH}/pids
BYPASSCORE_CFG=${TMP_PATH}/bypasscore/config.json
BYPASSCORE_CONTROL_SOCKET=${TMP_PATH}/bypasscore/control.sock
# BypassCore builds its DNS/routing snapshot and loads every referenced
# GeoData matcher before it binds the first inbound. On low-power OpenWrt 25
# devices (especially immediately after a package upgrade) this can exceed the
# old 20-second guard even though the process is healthy and still working.
# Keep a finite upper bound so a genuinely hung core still fails closed, while
# allowing a cold GeoData load to finish.
BYPASSCORE_START_TIMEOUT=120

. /lib/functions/network.sh

# ------------------------------------------------------------------------------
# UCI access (plain uci CLI; no libuci-lua needed)
# ------------------------------------------------------------------------------

config_get_type() {
	local ret
	ret=$(uci -q get "${CONFIG}.${1}" 2>/dev/null)
	printf '%s\n' "${ret:-$2}"
}

config_n_get() {
	local ret
	ret=$(uci -q get "${CONFIG}.${1}.${2}" 2>/dev/null)
	printf '%s\n' "${ret:-$3}"
}

config_t_get() {
	local index=${4:-0}
	local ret
	ret=$(uci -q get "${CONFIG}.@${1}[${index}].${2}" 2>/dev/null)
	printf '%s\n' "${ret:-$3}"
}

# Return the node protocol family. Configurations created before the Type field
# existed remain NaiveProxy nodes. Lives here (not app.sh) because rule_update.sh
# and standalone nftables.sh invocations source only this file.
node_type() {
	case "$(config_n_get "$1" node_type naiveproxy)" in
		wireguard) echo wireguard ;;
		*) echo naiveproxy ;;
	esac
}

uint_in_range() {
	local value=$1 minimum=$2 maximum=$3
	case "$value" in ''|*[!0-9]*) return 1 ;; esac
	# Bound the string before shell arithmetic so a manually edited, extremely
	# large UCI value cannot overflow BusyBox ash's integer parser.
	[ "${#value}" -le "${#maximum}" ] || return 1
	[ "$value" -ge "$minimum" ] 2>/dev/null && [ "$value" -le "$maximum" ] 2>/dev/null
}

# Print shunt rule section IDs in the explicit LuCI drag order. Rules without
# an order marker (old configurations or newly added rows) follow the ordered
# rows in their original UCI order.
shunt_rule_sections() {
	local sid order group sequence=0
	for sid in $(uci -q show "$CONFIG" 2>/dev/null | sed -n "s/^${CONFIG}\.\([^.=]*\)=shunt_rules$/\1/p"); do
		order=$(config_n_get "$sid" sort_order)
		case "$order" in
			''|*[!0-9]*) group=1; order=0 ;;
			*) group=0 ;;
		esac
		printf '%s %s %s %s\n' "$group" "$order" "$sequence" "$sid"
		sequence=$((sequence + 1))
	done | sort -n -k1,1 -k2,2 -k3,3 | awk '{ print $4 }'
}

# ------------------------------------------------------------------------------
# State cache (persisted across sub-invocations in $TMP_PATH/var)
# ------------------------------------------------------------------------------

get_cache_var() {
	local key="${1}"
	case "$key" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac
	[ -n "${key}" ] && [ -s "$TMP_PATH/var" ] && {
		awk -v key="$key" -F'"' '$0 ~ ("^" key "=") { value=$2 } END { print value }' "$TMP_PATH/var"
	}
}

# Serialize read/modify/write and replace atomically: fw4 and lifecycle helpers
# use different operation locks but share this state file. fd 5 is reserved for
# this short-lived subshell; readers always see one complete version of var.
write_cache_var() (
	local key=$1 value=$2 operation=$3 tmp
	case "$key" in ''|*[!A-Za-z0-9_]*) return 1 ;; esac
	mkdir -p "$TMP_PATH" || return 1
	exec 5>"$TMP_PATH/cache.lock" || return 1
	flock -x 5 || return 1
	tmp=$(mktemp "$TMP_PATH/.var.XXXXXX") || return 1
	trap 'rm -f "$tmp"' EXIT
	if [ -f "$TMP_PATH/var" ]; then
		sed "/^${key}=/d" "$TMP_PATH/var" > "$tmp" || return 1
	fi
	if [ "$operation" = set ]; then
		printf '%s="%s"\n' "$key" "$value" >> "$tmp" || return 1
	fi
	mv -f "$tmp" "$TMP_PATH/var"
)

set_cache_var() {
	local key=$1 value
	shift
	value=$(printf '%s' "$*" | tr -d '\r\n"')
	[ -n "$value" ] || return 1
	write_cache_var "$key" "$value" set
}

unset_cache_var() {
	write_cache_var "$1" '' unset
}

# Remove one optional pair of URL-style brackets from a host literal.
strip_host_brackets() {
	local host=$1
	case "$host" in
		\[*\]) host=${host#\[}; host=${host%\]} ;;
	esac
	printf '%s\n' "$host"
}

# Format a host for use in a URL authority. Any colon-bearing literal is IPv6
# (including ::1 and IPv4-mapped forms) and must be enclosed exactly once.
host_for_url() {
	local host
	host=$(strip_host_brackets "$1")
	case "$host" in
		*:*) printf '[%s]\n' "$host" ;;
		*) printf '%s\n' "$host" ;;
	esac
}

# ------------------------------------------------------------------------------
# Logging (plain text; i18n is handled in the LuCI JS frontend)
# ------------------------------------------------------------------------------

bound_log_file() {
	local file=$1 maximum=${2:-1048576} keep=${3:-524288} size tmp
	[ -f "$file" ] && [ ! -L "$file" ] || return 0
	size=$(wc -c < "$file" 2>/dev/null)
	[ "${size:-0}" -le "$maximum" ] 2>/dev/null && return 0
	tmp="${file}.trim.$$"
	if tail -c "$keep" "$file" > "$tmp" 2>/dev/null; then
		# Component stderr stays open for the process lifetime. Replacing the
		# inode would strand all later output in an unlinked file.
		cat "$tmp" > "$file"
		rm -f "$tmp"
	else
		rm -f "$tmp"
	fi
}

echolog() {
	mkdir -p "$(dirname "$LOG_FILE")"
	bound_log_file "$LOG_FILE" 1048576 524288
	printf '%b\n' "$*" >>"$LOG_FILE"
}

echolog_date() {
	local d
	d="$(date "+%Y-%m-%d %H:%M:%S")"
	echolog "$d: $*"
}

log() {
	local num="$1"
	shift
	local fmt="$1"
	shift
	local content
	# Substitute printf-style %s/%d when value args are present; otherwise the
	# message is a plain literal string.
	if [ "$#" -gt 0 ]; then
		content=$(printf -- "$fmt" "$@")
	else
		content="$fmt"
	fi
	local indent=""
	if [ "$num" -ge 1 ] 2>/dev/null; then
		local depth=0
		while [ "$depth" -lt "$num" ]; do
			indent="${indent}  "
			depth=$((depth + 1))
		done
		echolog_date "${indent}- ${content}"
	else
		echolog_date "${content}"
	fi
}

clean_log() {
	local logsnum
	[ -r "$LOG_FILE" ] || return 0
	logsnum=$(wc -l <"$LOG_FILE" 2>/dev/null)
	[ "$logsnum" -gt 1000 ] && {
		echo "" > "$LOG_FILE"
		log 0 "Log file too long, cleared."
	}
}

# ------------------------------------------------------------------------------
# Binary / port helpers
# ------------------------------------------------------------------------------

first_type() {
	[ "${1#/}" != "$1" ] && [ -x "$1" ] && echo "$1" && return
	for p in "/bin/$1" "/usr/bin/$1" "${TMP_BIN_PATH:-/tmp}/$1"; do
		[ -x "$p" ] && echo "$p" && return
	done
	command -v "$1" 2>/dev/null || command -v "$2" 2>/dev/null
}

# Identify the installed executable behind a configured path. Package upgrades
# normally replace the inode while a running process keeps executing the old,
# unlinked image; path + device/inode + size + mtime detects that transition
# without hashing multi-megabyte binaries every monitor interval.
binary_fingerprint() {
	local path=$1 resolved metadata
	[ -n "$path" ] && [ -e "$path" ] || return 1
	resolved=$(busybox readlink -f "$path" 2>/dev/null)
	[ -n "$resolved" ] || resolved=$path
	[ -x "$resolved" ] || return 1
	metadata=$(busybox stat -c '%d:%i:%s:%Y' "$resolved" 2>/dev/null) || return 1
	printf '%s:%s\n' "$resolved" "$metadata"
}

# Detect the reliable Linux signal for a replaced running image: procfs appends
# " (deleted)" after the executable's directory entry is unlinked. Do not
# compare procfs and installed-file inode/device values: overlayfs can expose
# different identities for the same live file. Launcher scripts and different
# resolved paths are non-comparable and remain covered by binary_fingerprint().
process_image_current() {
	local name=$1 path=$2 pid installed running
	pid=$(process_pid "$name") || return 0
	[ -n "$path" ] && [ -e "$path" ] || return 1
	installed=$(busybox readlink -f "$path" 2>/dev/null)
	[ -n "$installed" ] || installed=$path
	running=$(busybox readlink "/proc/$pid/exe" 2>/dev/null) || return 0
	case "$running" in
		"$installed") return 0 ;;
		"$installed (deleted)") return 1 ;;
		*) return 0 ;;
	esac
}

# APK replaces packages under an exclusive database transaction lock. A runtime
# executable can already have changed while that transaction is still running,
# so wait for the lock to be released before restarting dependent services.
apk_transaction_active() {
	local lock=/lib/apk/db/lock
	[ -e /lib/apk/db/installed ] && [ -e "$lock" ] || return 1
	exec 8>>"$lock" || return 0
	if flock -xn 8; then
		flock -u 8 2>/dev/null
		exec 8>&-
		return 1
	fi
	exec 8>&-
	return 0
}

# Package post-install hooks run while apk still holds its database lock. A
# service restart from that hook can race the final file replacement (and the
# next package in a multi-package upgrade). Wait in a detached child so the
# package transaction itself can finish and release the lock first. On opkg/
# OpenWrt 24 the detector is inactive and this returns immediately.
wait_for_apk_transaction() {
	local waited=0
	while apk_transaction_active; do
		if [ "$waited" = "0" ]; then
			log 0 "Waiting for the APK package transaction to finish before restarting Bypass."
		elif [ $((waited % 60)) = "0" ]; then
			log 0 "APK package transaction is still active after %s seconds; Bypass restart remains queued." "$waited"
		fi
		sleep 2
		waited=$((waited + 2))
	done
}

check_port_exists() {
	local port=$1
	local protocol=$2
	[ -n "$protocol" ] || protocol="tcp,udp"
	case "$protocol" in tcp|udp|tcp,udp) ;; *) protocol="tcp,udp" ;; esac
	case "$port" in ''|*[!0-9]*) echo 0; return 1 ;; esac
	[ "$port" -ge 1 ] 2>/dev/null && [ "$port" -le 65535 ] 2>/dev/null || {
		echo 0
		return 1
	}

	# /proc/net is stable across BusyBox netstat variants and lets us match the
	# local port exactly instead of relying on column spacing such as ":1088 ".
	# TCP state 0A is LISTEN; UDP state 07 is the unconnected listening socket.
	local hex result=0 file state
	hex=$(printf '%04X' "$port" 2>/dev/null) || { echo 0; return 1; }
	for file in \
		$([ "$protocol" != "udp" ] && echo /proc/net/tcp /proc/net/tcp6) \
		$([ "$protocol" != "tcp" ] && echo /proc/net/udp /proc/net/udp6); do
		[ -r "$file" ] || continue
		case "$file" in */tcp*) state=0A ;; *) state=07 ;; esac
		result=$((result + $(awk -v port="$hex" -v state="$state" '
			NR > 1 && $2 ~ (":" port "$") && $4 == state { count++ }
			END { print count + 0 }
		' "$file" 2>/dev/null)))
	done
	if [ "$result" -gt 0 ] 2>/dev/null || [ -r /proc/net/tcp ]; then
		echo "$result"
		return 0
	fi

	# Fallback for non-/proc development hosts. Scan fields instead of assuming
	# a particular netstat column layout.
	if [ "$protocol" = "tcp" ]; then
		netstat -an -t 2>/dev/null
	elif [ "$protocol" = "udp" ]; then
		netstat -an -u 2>/dev/null
	else
		netstat -an 2>/dev/null
	fi | awk -v port="$port" -v proto="$protocol" '
		BEGIN { count = 0 }
		{
			is_tcp = ($1 ~ /^tcp/); is_udp = ($1 ~ /^udp/)
			if ((proto == "tcp" && !is_tcp) || (proto == "udp" && !is_udp)) next
			if (is_tcp && $0 !~ /LISTEN/) next
			for (i = 1; i <= NF; i++)
				if ($i ~ ("[.:]" port "$") || $i ~ ("[.:]" port "[* ]")) { count++; break }
		}
		END { print count + 0 }
	'
}

# Optional third argument lists ports reserved by configs not yet listening.
get_new_port() {
	local default_start_port=2001 min_port=1 max_port=65535 port=$1
	local reserved=" $3 " start protocol last_get_new_port_auto
	if [ "$1" = "auto" ]; then
		last_get_new_port_auto=$(get_cache_var last_get_new_port_auto)
		if uint_in_range "$last_get_new_port_auto" 1 65534; then
			port=$((last_get_new_port_auto + 1))
		else
			port=$default_start_port
		fi
	fi
	uint_in_range "$port" "$min_port" "$max_port" || port=$default_start_port
	# Normalize decimal UCI input before ash arithmetic (e.g. 01088).
	port=$(printf '%s\n' "$port" | awk '{ printf "%d", $1 }')
	start=$port
	protocol=$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')
	while :; do
		case "$reserved" in
			*" $port "*) ;;
			*)
				if [ "$(check_port_exists "$port" "$protocol")" = "0" ]; then
					[ "$1" = "auto" ] && set_cache_var last_get_new_port_auto "$port"
					echo "$port"
					return 0
				fi
				;;
		esac
		port=$((port + 1))
		[ "$port" -le "$max_port" ] || port=$min_port
		[ "$port" != "$start" ] || break
	done
	log 0 "No free %s port is available." "$protocol"
	return 1
}

# ------------------------------------------------------------------------------
# Process launch and health tracking.
# ------------------------------------------------------------------------------

process_pid() {
	local name=$1 pid
	case "$name" in ''|*[!A-Za-z0-9_.-]*) return 1 ;; esac
	pid=$(cat "$TMP_PID_PATH/${name}.pid" 2>/dev/null)
	case "$pid" in ''|*[!0-9]*) return 1 ;; esac
	kill -0 "$pid" 2>/dev/null || return 1
	# PID files live in /tmp and can outlast a crashed child. Refuse a reused PID
	# when procfs is available instead of signalling an unrelated process.
	if [ -r "/proc/$pid/cmdline" ]; then
		tr '\000' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -Fq "$TMP_BIN_PATH/$name" || return 1
	fi
	echo "$pid"
}

process_alive() {
	process_pid "$1" >/dev/null 2>&1
}

log_component_tail() {
	local name=$1 output=$2
	[ -s "$output" ] || {
		log 1 "%s exited without diagnostic output." "$name"
		return 0
	}
	local filtered="$TMP_PATH/component-tail.$$"
	tail -n 40 "$output" 2>/dev/null | awk '
		/^[[:space:]]*$/ { next }
		{ lines[++n]=$0 }
		END { start=n-11; if (start < 1) start=1; for (i=start; i<=n; i++) print lines[i] }
	' > "$filtered"
	if [ -s "$filtered" ]; then
		while IFS= read -r line; do
			[ -n "$line" ] && log 1 "%s: %s" "$name" "$line"
		done < "$filtered"
	else
		log 1 "%s produced no diagnostic messages (domain-list output suppressed)." "$name"
	fi
	rm -f "$filtered"
}

# wait_for_listener <process-name> <port> <tcp|udp> <seconds> <log-file>
wait_for_listener() {
	local name=$1 port=$2 protocol=$3 timeout=${4:-10} output=$5 elapsed=0 pid exit_status
	while [ "$elapsed" -lt "$timeout" ]; do
		if ! process_alive "$name"; then
			# Immediately after fork(), a busy cold-boot system may expose the
			# child PID before exec() has replaced the shell cmdline. process_pid()
			# deliberately rejects that temporary identity mismatch. Give exec up
			# to two seconds to settle, but only while the recorded PID still lives.
			pid=$(cat "$TMP_PID_PATH/${name}.pid" 2>/dev/null)
			if [ "$elapsed" -ge 2 ] || ! kill -0 "$pid" 2>/dev/null; then
				exit_status=unknown
				case "$pid" in
					''|*[!0-9]*) ;;
					*) wait "$pid" 2>/dev/null; exit_status=$?; [ "$exit_status" = "127" ] && exit_status=unknown ;;
				esac
				log 0 "%s is not running and %s/%s is not listening (status=%s)." "$name" "$protocol" "$port" "$exit_status"
				log_component_tail "$name" "$output"
				return 1
			fi
		else
			[ "$(check_port_exists "$port" "$protocol")" -gt 0 ] 2>/dev/null && return 0
		fi
		if [ "$elapsed" -gt 0 ] && [ $((elapsed % 10)) = "0" ]; then
			log 0 "%s is still starting (%s/%s seconds); waiting for %s/%s." \
				"$name" "$elapsed" "$timeout" "$protocol" "$port"
		fi
		elapsed=$((elapsed + 1))
		sleep 1
	done
	log 0 "%s is alive but did not open %s/%s within %s seconds." "$name" "$protocol" "$port" "$timeout"
	log_component_tail "$name" "$output"
	return 1
}

ln_run() {
	local file_func=$2
	local ln_name=$3
	local output=$4
	shift 4

	if [ "${file_func%%/*}" != "${file_func}" ]; then
		case "$file_func" in
		"${TMP_BIN_PATH}"/*) ;;
		*)
			mkdir -p "$TMP_BIN_PATH"
			ln -sf "${file_func}" "${TMP_BIN_PATH}/${ln_name}" >/dev/null 2>&1
			file_func="${TMP_BIN_PATH}/${ln_name}"
			;;
		esac
		[ -x "${file_func}" ] || {
			log 1 "%s is not executable: %s %s" "${ln_name}" "${file_func}" "$*"
			return 1
		}
	fi
	[ -n "${file_func}" ] && [ -x "${file_func}" ] || {
		log 1 "%s not found, cannot start." "${ln_name}"
		return 1
	}

	mkdir -p "$TMP_PID_PATH" "$(dirname "$output")"
	rm -f "$TMP_PID_PATH/${ln_name}.pid"
	: > "$output"
	# Long-lived children must not retain operation locks inherited from init,
	# NTP hotplug or an API request after those callers have returned. Open the
	# log with O_APPEND so in-place truncation in bound_log_file() never causes
	# subsequent writes to seek back past the old EOF and leave a sparse hole.
	"$file_func" "$@" 5>&- 6>&- 7>&- 8>&- 9>&- >>"$output" 2>&1 &
	local pid=$!
	printf '%s\n' "$pid" > "$TMP_PID_PATH/${ln_name}.pid"
	kill -0 "$pid" 2>/dev/null
}

# Percent-encode a raw URI user-info component. NaiveProxy consumes its server
# credentials from a proxy URI, so reserved characters such as @, :, / and %
# must not be allowed to change the parsed host or password.
uri_encode_userinfo() {
	local value=$1 char encoded="" code LC_ALL=C
	while [ -n "$value" ]; do
		char=${value%"${value#?}"}
		value=${value#?}
		case "$char" in
			[A-Za-z0-9._~-]) encoded="${encoded}${char}" ;;
			*)
				code=$(printf '%d' "'$char" 2>/dev/null) || return 1
				encoded="${encoded}$(printf '%%%02X' "$code")"
				;;
		esac
	done
	printf '%s\n' "$encoded"
}

stop_managed_processes() {
	local pidfile pid name remaining=3
	[ -d "$TMP_PID_PATH" ] || return 0
	for pidfile in "$TMP_PID_PATH"/*.pid; do
		[ -f "$pidfile" ] || continue
		name=${pidfile##*/}; name=${name%.pid}
		pid=$(process_pid "$name") || continue
		kill "$pid" 2>/dev/null
	done
	while [ "$remaining" -gt 0 ]; do
		local alive=0
		for pidfile in "$TMP_PID_PATH"/*.pid; do
			[ -f "$pidfile" ] || continue
			name=${pidfile##*/}; name=${name%.pid}
			process_alive "$name" && alive=1
		done
		[ "$alive" = "0" ] && break
		remaining=$((remaining - 1))
		sleep 1
	done
	for pidfile in "$TMP_PID_PATH"/*.pid; do
		[ -f "$pidfile" ] || continue
		name=${pidfile##*/}; name=${name%.pid}
		pid=$(process_pid "$name") || continue
		kill -9 "$pid" 2>/dev/null
	done
}

# ------------------------------------------------------------------------------
# Host / IP resolution (via the required resolveip package)
# ------------------------------------------------------------------------------

get_host_ip() {
	local family=$1
	local host
	host=$(strip_host_brackets "$2")
	local count=$3
	[ -z "$count" ] && count=3
	local isip=""
	local ip=""
	if [ "$family" = "ipv6" ]; then
		case "$host" in *:*) isip=$host; ip=$host ;; esac
	else
		isip=$(printf '%s\n' "$host" | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$')
		[ -n "$isip" ] && ip=$isip
	fi
	[ -z "$isip" ] && {
		local t=4
		[ "$family" = "ipv6" ] && t=6
		local resolved
		resolved=$(resolveip -$t -t "$count" "$host" 2>/dev/null | awk 'NR==1{print}')
		ip=$resolved
	}
	[ -n "$ip" ] && echo "$ip"
}

# Resolve all A records for a host (DNS round-robin safe). Writes one IP per
# line to stdout (used to populate the bypass_uplink egress set).
resolve_all_ipv4() {
	local host
	host=$(strip_host_brackets "$1")
	[ -z "$host" ] && return 0
	case "$host" in *:*) return 0 ;; esac
	# Match a complete literal, not a hostname containing a dotted-quad label.
	printf '%s\n' "$host" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$' && {
		echo "$host"
		return 0
	}
	resolveip -4 -t 3 "$host" 2>/dev/null | awk '!seen[$0]++'
}

resolve_all_ipv6() {
	local host
	host=$(strip_host_brackets "$1")
	[ -z "$host" ] && return 0
	case "$host" in *:*) printf '%s\n' "$host"; return 0 ;; esac
	printf '%s\n' "$host" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$' && return 0
	resolveip -6 -t 3 "$host" 2>/dev/null | awk '!seen[$0]++'
}

# Find files installed by v2ray-geoip/v2ray-geosite. The configured asset
# directory wins, followed by common package locations and package manifests.
get_geo_asset_path() {
	local name=$1 configured candidate package path
	configured=$(config_t_get global_rules v2ray_location_asset /usr/share/v2ray/)
	configured="${configured%*/}/${name}.dat"
	for candidate in "$configured" \
		"/usr/share/v2ray/${name}.dat" \
		"/usr/share/xray/${name}.dat" \
		"/usr/share/sing-box/${name}.dat"; do
		[ -s "$candidate" ] && { echo "$candidate"; return 0; }
	done
	package="v2ray-${name}"
	if command -v opkg >/dev/null 2>&1; then
		path=$(opkg files "$package" 2>/dev/null | sed -n "/\/${name}\.dat$/p" | head -1)
	elif command -v apk >/dev/null 2>&1; then
		path=$(apk info -L "$package" 2>/dev/null | sed -n "/\/${name}\.dat$/p" | head -1)
	fi
	[ -n "$path" ] && [ -s "$path" ] && echo "$path"
}

# List resolver IPv4 addresses that must remain directly reachable. This
# includes netifd/dnsmasq's current ISP resolvers and explicitly configured
# domestic resolvers, but deliberately excludes the remote/trusted resolver.
get_direct_dns_ipv4() {
	local resolv domestic direct_iface iface_dns
	resolv=/tmp/resolv.conf.d/resolv.conf.auto
	[ -s "$resolv" ] || resolv=/tmp/resolv.conf.auto
	direct_iface=$(config_t_get global_rules direct_egress_interface)
	domestic=$(config_t_get global_dns domestic_dns auto)
	{
		if [ -n "$direct_iface" ] && type network_get_dnsserver >/dev/null 2>&1; then
			type network_flush_cache >/dev/null 2>&1 && network_flush_cache 2>/dev/null
			network_get_dnsserver iface_dns "$direct_iface" 2>/dev/null
			[ -n "$iface_dns" ] && printf '%s\n' "$iface_dns" | grep -E -o '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'
		fi
		grep -E -o '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' "$resolv" 2>/dev/null
		[ "$domestic" = "auto" ] || printf '%s\n' "$domestic" | grep -E -o '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'
	} | grep -v -E '^(0\.0\.0\.0|127\.0\.0\.1)$' | awk '!seen[$0]++'
}

resolve_domestic_dns() {
	local domestic isp_dns
	domestic=$(config_t_get global_dns domestic_dns auto)
	case "$domestic" in
		""|auto)
			isp_dns=$(get_direct_dns_ipv4)
			domestic=$(printf '%s' "$isp_dns" | tr ' ' '\n' | head -2 | tr '\n' ',' | sed 's/,$//')
			[ -z "$domestic" ] && domestic=223.5.5.5
			;;
	esac
	printf '%s\n' "$domestic"
}

host_from_url() {
	local f=$1
	f="${f##http://}"
	f="${f##https://}"
	f="${f##ftp://}"
	f="${f##*:*@}"
	f="${f##*@}"
	f="${f%%/*}"
	echo "${f%%:*}"
}

# ------------------------------------------------------------------------------
# WAN / local IP enumeration
# ------------------------------------------------------------------------------

get_wan_ips() {
	local family=$1
	local NET_ADDR
	local iface
	local INTERFACES
	INTERFACES=$(ubus call network.interface dump 2>/dev/null | jsonfilter -e \
		'@.interface[!(@.interface ~ /lan/) && !(@.l3_device ~ /\./) && @.route[0]].interface' 2>/dev/null)
	for iface in $INTERFACES; do
		local addr
		if [ "$family" = "ip6" ]; then
			network_get_ipaddr6 addr "$iface"
			case "$addr" in
				""|fe80*) continue ;;
			esac
		else
			network_get_ipaddr addr "$iface"
			case "$addr" in
				""|"0.0.0.0") continue ;;
			esac
		fi
		case " $NET_ADDR " in
			*" $addr "*) ;;
			*) NET_ADDR="${NET_ADDR:+$NET_ADDR }$addr" ;;
		esac
	done
	echo "$NET_ADDR"
}

# ------------------------------------------------------------------------------
# GeoData: extract an IP list for a geo code via geoview (mirrors passwall2).
# ------------------------------------------------------------------------------

get_geoip() {
	local geoip_code=$1
	local family=$2
	case "$geoip_code" in ''|*[!A-Za-z0-9_-]*) log 0 "Invalid GeoIP code rejected: %s" "$geoip_code"; return 1 ;; esac
	case "$family" in ipv4|ipv6) ;; *) return 1 ;; esac
	local geo_output_path="$TMP_PATH2/geo_output"
	mkdir -p "$geo_output_path"
	local output_path="${geo_output_path}/geoip-${geoip_code}-${family}"
	[ ! -s "${output_path}" ] && {
		local geoip_path
		geoip_path=$(get_geo_asset_path geoip)
		local bin
		bin=$(first_type "$(config_t_get global_app geoview_file /usr/bin/geoview)" geoview)
		[ -n "$bin" ] && [ -s "$geoip_path" ] || {
			log 0 "GeoIP extraction requires both geoview and geoip.dat; check the configured tool and asset paths."
			return 1
		}
		local flag=""
		case "$family" in
			ipv4) flag="-ipv6=false" ;;
			ipv6) flag="-ipv4=false" ;;
		esac
		if ! ( ulimit -f 32768 2>/dev/null; "$bin" -input "$geoip_path" -list "$geoip_code" $flag -lowmem=true -output "$output_path" ) 2>/dev/null; then
			rm -f "$output_path"
			log 0 "GeoIP extraction [%s/%s] failed or exceeded 16 MiB." "$geoip_code" "$family"
			return 1
		fi
	}
	[ ! -e "$output_path" ] || [ "$(wc -c < "$output_path" 2>/dev/null)" -le 16777216 ] 2>/dev/null || {
		rm -f "$output_path"
		log 0 "GeoIP extraction [%s/%s] exceeds the 16 MiB safety limit." "$geoip_code" "$family"
		return 1
	}
	# Ensure every record ends with a newline. geoview may omit the final
	# newline; a bare cat would then fuse its last CIDR with the next line a
	# caller appends, producing invalid entries such as "223.255.252.0/230.0.0.0/8"
	# (223.255.252.0/23 + 0.0.0.0/8). awk re-emits each line with a guaranteed
	# trailing newline so the batch importer always sees one CIDR per record.
	# This is now a belt-and-braces first line: nft_import_elements() also parses
	# with RS="[ \t\n\r]+" and pre-filters with grep -E, so a fusion can no longer
	# reach nft even if this normalisation is bypassed. Keep it so the collected
	# files stay line-tidy for sort -u and line counting.
	[ ! -s "${output_path}" ] || awk '{print}' "${output_path}"
	return 0
}

# BypassCore is normally a native Linux executable, while some packages use an
# executable launcher. In both cases verify the program identity; merely being
# an ELF file is not enough to mark an arbitrary binary as the required core.
is_bypasscore() {
	local path=$1 target
	[ -e "$path" ] && [ -x "$path" ] || return 1
	target=$(readlink -f "$path" 2>/dev/null)
	[ -n "$target" ] || target=$path
	[ -f "$target" ] || return 1
	"$path" --version 2>/dev/null | grep -q '^BypassCore[[:space:]]'
}

# The LuCI integration consumes schema-5 native WireGuard, NFTSet and
# outbound-aware network probe features from BypassCore.
# Check the machine-readable contract instead of inferring support from a
# version string, so development builds and future versions remain usable.
bypasscore_has_required_features() {
	local path=$1 capabilities feature
	capabilities=$("$path" --capabilities --json 2>/dev/null) || return 1
	for feature in control-unix-http-json raw-dns dns-outbound-tag routing-final-outbound runtime-snapshot-reload ready-status inbound-health dns-result-nftset dns-result-nftset-probe tcp-connect-probe outbound-probe wireguard-client wireguard-key-generation wireguard-handshake-probe url-test-resolver-tag; do
		printf '%s' "$capabilities" | grep -Fq "\"$feature\"" || return 1
	done
	printf '%s' "$capabilities" | grep -Eq '"configSchema"[[:space:]]*:[[:space:]]*([5-9]|[1-9][0-9]+)'
}

# Query the local-only HTTP/JSON control plane exposed by the running core.
# Callers use curl's exit status as the health signal and receive JSON on stdout.
bypasscore_control_request() {
	local method=$1 path=$2 body=$3 socket
	socket=$(get_cache_var BYPASSCORE_CONTROL_SOCKET)
	[ -n "$socket" ] || socket=$BYPASSCORE_CONTROL_SOCKET
	[ -S "$socket" ] || return 1
	case "$method" in
		GET) curl -sS --max-time 5 --unix-socket "$socket" "http://localhost$path" ;;
		POST) curl -sS --max-time 15 --unix-socket "$socket" \
			-H 'Content-Type: application/json' -X POST --data-binary "$body" "http://localhost$path" ;;
		*) return 1 ;;
	esac
}

bypasscore_ready() {
	local response
	response=$(bypasscore_control_request GET /v1/ready) || return 1
	printf '%s' "$response" | grep -Eq '"ready"[[:space:]]*:[[:space:]]*true'
}

bypasscore_nftsets_ready() {
	local response
	response=$(bypasscore_control_request POST /v1/dns/nftsets/probe "") || return 1
	printf '%s' "$response" | grep -Eq '"ready"[[:space:]]*:[[:space:]]*true'
}

wait_for_bypasscore_ready() {
	local attempts=${1:-5}
	while [ "$attempts" -gt 0 ]; do
		bypasscore_ready && return 0
		attempts=$((attempts - 1))
		[ "$attempts" -gt 0 ] && sleep 1
	done
	return 1
}

# ------------------------------------------------------------------------------
# Egress-interface routing helpers (destination-policy-rule strategy).
#
# These install the *routing* half of the egress policy:
#   ip rule  to <OUTBOUND_ENDPOINT_IP> lookup <TABLE>
#   ip route default [via <gw>] dev <iface> table <TABLE>
# and resolve the selected node endpoint's IPv4/IPv6 destinations. This does not alter
# mwan3/PBR packet marks and therefore composes with their policy rules.
#
# NaiveProxy stays root, so its listen mode keeps capabilities.
# ------------------------------------------------------------------------------

# Resolve an OpenWrt logical interface (wan/wan1/usbwan/...) to its current
# L3 device, IPv4 address and gateway.  network.sh reads netifd's runtime state,
# so DHCP, PPPoE and dynamically renamed devices work; UCI's static device/name
# fields are deliberately not used here.
get_egress_runtime() {
	local iface=$1
	EGRESS_DEVICE=""
	EGRESS_GATEWAY=""
	EGRESS_GATEWAY6=""
	EGRESS_LOCAL_IP=""
	EGRESS_LOCAL_IP6=""
	network_flush_cache 2>/dev/null
	network_is_up "$iface" 2>/dev/null || return 1
	network_get_device EGRESS_DEVICE "$iface" 2>/dev/null
	network_get_gateway EGRESS_GATEWAY "$iface" 2>/dev/null
	network_get_gateway6 EGRESS_GATEWAY6 "$iface" 2>/dev/null
	network_get_ipaddr EGRESS_LOCAL_IP "$iface" 2>/dev/null
	network_get_ipaddr6 EGRESS_LOCAL_IP6 "$iface" 2>/dev/null
	[ -n "$EGRESS_DEVICE" ]
}

# setup_egress_routing <logical_iface> <table> <rule_priority> <ipv4_file> <ipv6_file> [label]
#
# Only one outbound node's endpoint destinations are sent to this dedicated table.
# The caller assigns a different table to each selected node, allowing nodes to
# use different WANs without overwriting packet marks owned by mwan3/PBR.

# Check policy-rule priority ownership without deleting anything not recorded
# by this runtime. A table number inside the configured Bypass range is not
# proof of ownership; another PBR package may legitimately use the same range.
reclaim_egress_priority() {
	local ip_cmd=$1 priority=$2
	local conflicts line
	conflicts=$($ip_cmd rule show 2>/dev/null | awk -v p="${priority}:" '$1 == p')
	[ -n "$conflicts" ] || return 0
	while IFS= read -r line; do
		[ -n "$line" ] || continue
		log 0 "Policy-rule priority [%s] is held by: %s" "$priority" "$line"
	done <<-EOF
	$conflicts
	EOF
	return 1
}

setup_egress_routing() {
	local iface=$1 table=$2 priority=$3
	local ipv4_file=${4:-$TMP_PATH/uplink_ips}
	local ipv6_file=${5:-$TMP_PATH/uplink_ips6}
	local label=${6:-Naive}
	[ -z "$iface" ] && return 0
	get_egress_runtime "$iface" || {
		log 0 "%s egress interface [%s] is down or has no L3 device." "$label" "$iface"
		return 1
	}
	[ -s "$ipv4_file" ] || [ -s "$ipv6_file" ] || {
		log 0 "No server address resolved for %s; cannot apply egress interface [%s]." "$label" "$iface"
		return 1
	}

	local foreign_routes foreign_routes6
	foreign_routes=$(ip -o route show table "$table" 2>/dev/null)
	foreign_routes6=$(ip -6 -o route show table "$table" 2>/dev/null)
	if [ -n "$foreign_routes$foreign_routes6" ]; then
		log 0 "Egress route table [%s] already contains foreign routes; choose another table." "$table"
		return 1
	fi
	if ! reclaim_egress_priority "ip" "$priority"; then
		log 0 "IPv4 policy-rule priority [%s] is already in use; choose another base priority." "$priority"
		return 1
	fi
	if ! reclaim_egress_priority "ip -6" "$priority"; then
		log 0 "IPv6 policy-rule priority [%s] is already in use; choose another base priority." "$priority"
		return 1
	fi
	# Some busybox ip builds reject route/rule table IDs above 255 in some
	# subcommands while accepting them in others. Probe the target table with
	# throwaway objects so a capability gap surfaces as a named error instead of
	# a silent abort, and so the fix (a lower naive_egress_table) is actionable.
	local probe_err
	probe_err=$(ip route replace blackhole 198.51.100.255 proto 99 table "$table" 2>&1) || {
		log 0 "ip(8) rejects egress route table [%s]: %s. Set bypass.@global[0].naive_egress_table to a value of 255 or lower (e.g. 100)." "$table" "$probe_err"
		return 1
	}
	ip route del blackhole 198.51.100.255 proto 99 table "$table" 2>/dev/null
	probe_err=$(ip rule add priority "$priority" to 198.51.100.254 lookup "$table" 2>&1) || {
		log 0 "ip(8) rejects egress rule table [%s]: %s. Set bypass.@global[0].naive_egress_table to a value of 255 or lower (e.g. 100)." "$table" "$probe_err"
		return 1
	}
	while ip rule del priority "$priority" to 198.51.100.254 2>/dev/null; do :; done
	if [ -s "$ipv4_file" ] && [ -z "$EGRESS_GATEWAY" ] && \
	   ! ip -4 route show default 2>/dev/null | grep -q " dev $EGRESS_DEVICE\( \|$\)"; then
		log 0 "%s resolved IPv4 addresses, but interface [%s] has no usable IPv4 route." "$label" "$iface"
		return 1
	fi
	if [ -s "$ipv6_file" ] && [ -z "$EGRESS_GATEWAY6" ] && \
	   ! ip -6 route show default 2>/dev/null | grep -q " dev $EGRESS_DEVICE\( \|$\)"; then
		log 0 "%s resolved IPv6 addresses, but interface [%s] has no usable IPv6 route." "$label" "$iface"
		return 1
	fi
	# Record ownership before mutating the table so every failure path can use
	# the common teardown routine without leaking routes or policy rules.
	touch "$TMP_PATH/egress_tables" "$TMP_PATH/egress_rules"
	printf '%s %s\n' "$table" "$iface" >> "$TMP_PATH/egress_tables"
	local route_err="$TMP_PATH/egress_route_err"
	if [ -s "$ipv4_file" ]; then
		if [ -n "$EGRESS_GATEWAY" ]; then
			ip route replace default via "$EGRESS_GATEWAY" dev "$EGRESS_DEVICE" onlink proto 99 table "$table" 2>"$route_err" || \
				ip route replace default via "$EGRESS_GATEWAY" dev "$EGRESS_DEVICE" proto 99 table "$table" 2>"$route_err" || {
				log 0 "Could not install the IPv4 default route for %s into table %s via %s dev %s: %s" \
					"$label" "$table" "$EGRESS_GATEWAY" "$EGRESS_DEVICE" "$(cat "$route_err" 2>/dev/null)"
				teardown_egress_routing
				return 1
			}
		else
			ip route replace default dev "$EGRESS_DEVICE" proto 99 table "$table" 2>"$route_err" || {
				log 0 "Could not install the IPv4 default route for %s into table %s dev %s: %s" \
					"$label" "$table" "$EGRESS_DEVICE" "$(cat "$route_err" 2>/dev/null)"
				teardown_egress_routing
				return 1
			}
		fi
	fi
	if [ -s "$ipv6_file" ]; then
		if [ -n "$EGRESS_GATEWAY6" ]; then
			ip -6 route replace default via "$EGRESS_GATEWAY6" dev "$EGRESS_DEVICE" onlink proto 99 table "$table" 2>"$route_err" || \
				ip -6 route replace default via "$EGRESS_GATEWAY6" dev "$EGRESS_DEVICE" proto 99 table "$table" 2>"$route_err" || {
				log 0 "Could not install the IPv6 default route for %s into table %s via %s dev %s: %s" \
					"$label" "$table" "$EGRESS_GATEWAY6" "$EGRESS_DEVICE" "$(cat "$route_err" 2>/dev/null)"
				teardown_egress_routing
				return 1
			}
		else
			ip -6 route replace default dev "$EGRESS_DEVICE" proto 99 table "$table" 2>"$route_err" || {
				log 0 "Could not install the IPv6 default route for %s into table %s dev %s: %s" \
					"$label" "$table" "$EGRESS_DEVICE" "$(cat "$route_err" 2>/dev/null)"
				teardown_egress_routing
				return 1
			}
		fi
	fi

	local ip installed=0 installed6=0 expected expected6
	expected=$(awk 'NF { n++ } END { print n + 0 }' "$ipv4_file")
	expected6=$(awk 'NF { n++ } END { print n + 0 }' "$ipv6_file")
	while read -r ip; do
		[ -n "$ip" ] || continue
		while ip rule del priority "$priority" to "$ip/32" 2>/dev/null; do :; done
		if ip rule add priority "$priority" to "$ip/32" lookup "$table" 2>/dev/null; then
			printf '4 %s %s %s\n' "$priority" "$ip" "$table" >> "$TMP_PATH/egress_rules"
			installed=$((installed + 1))
		else
			log 0 "Could not install IPv4 egress rule for [%s]." "$ip"
			teardown_egress_routing
			return 1
		fi
	done < "$ipv4_file"
	while read -r ip; do
		[ -n "$ip" ] || continue
		while ip -6 rule del priority "$priority" to "$ip/128" 2>/dev/null; do :; done
		if ip -6 rule add priority "$priority" to "$ip/128" lookup "$table" 2>/dev/null; then
			printf '6 %s %s %s\n' "$priority" "$ip" "$table" >> "$TMP_PATH/egress_rules"
			installed6=$((installed6 + 1))
		else
			log 0 "Could not install IPv6 egress rule for [%s]." "$ip"
			teardown_egress_routing
			return 1
		fi
	done < "$ipv6_file"
	[ "$installed" -eq "$expected" ] && [ "$installed6" -eq "$expected6" ] && \
		[ $((installed + installed6)) -gt 0 ] || {
		log 0 "Egress rule installation incomplete for %s (IPv4 %s/%s, IPv6 %s/%s)." \
			"$label" "$installed" "$expected" "$installed6" "$expected6"
		teardown_egress_routing
		return 1
	}

	local active_ifaces
	active_ifaces=$(get_cache_var EGRESS_IFACES)
	case " $active_ifaces " in
		*" $iface "*) ;;
		*) set_cache_var EGRESS_IFACES "${active_ifaces:+${active_ifaces} }${iface}" ;;
	esac
	log 0 "Egress routing: %s -> %s/%s (IPv4=%s, IPv6=%s, table=%s, priority=%s)." \
		"$label" "$iface" "$EGRESS_DEVICE" "$installed" "$installed6" "$table" "$priority"
}

teardown_egress_routing() {
	local family priority dest table iface
	if [ -s "$TMP_PATH/egress_rules" ]; then
		while read -r family priority dest table; do
			[ -n "$dest" ] && [ -n "$table" ] || continue
			if [ "$family" = "6" ]; then
				while ip -6 rule del priority "$priority" to "$dest/128" 2>/dev/null; do :; done
			else
				while ip rule del priority "$priority" to "$dest/32" 2>/dev/null; do :; done
			fi
		done < "$TMP_PATH/egress_rules"
	fi
	if [ -s "$TMP_PATH/egress_tables" ]; then
		while read -r table iface; do
			[ -n "$table" ] || continue
			ip route flush table "$table" proto 99 2>/dev/null
			ip -6 route flush table "$table" proto 99 2>/dev/null
		done < "$TMP_PATH/egress_tables"
	fi

	# Compatibility cleanup for runtime state created by v1.3.5/v1.3.6 before
	# per-node egress routing was introduced.
	iface=$(get_cache_var EGRESS_IFACE)
	table=$(get_cache_var EGRESS_TABLE)
	priority=$(get_cache_var EGRESS_RULE_PRIORITY)
	[ -z "$priority" ] && priority=900
	if [ -n "$table" ] && [ -s "$TMP_PATH/egress_rule_ips" ]; then
		while read -r dest; do
			[ -n "$dest" ] && while ip rule del priority "$priority" to "$dest/32" 2>/dev/null; do :; done
		done < "$TMP_PATH/egress_rule_ips"
	fi
	if [ -n "$table" ] && [ -s "$TMP_PATH/egress_rule_ips6" ]; then
		while read -r dest; do
			[ -n "$dest" ] && while ip -6 rule del priority "$priority" to "$dest/128" 2>/dev/null; do :; done
		done < "$TMP_PATH/egress_rule_ips6"
	fi
	[ -n "$table" ] && ip route flush table "$table" proto 99 2>/dev/null
	[ -n "$table" ] && ip -6 route flush table "$table" proto 99 2>/dev/null

	[ -n "$(get_cache_var EGRESS_IFACES)${iface}" ] && log 0 "Outbound endpoint egress routing torn down."
	rm -f "$TMP_PATH/egress_rules" "$TMP_PATH/egress_tables" \
		"$TMP_PATH/egress_rule_ips" "$TMP_PATH/egress_rule_ips6"
	unset_cache_var EGRESS_IFACE
	unset_cache_var EGRESS_TABLE
	unset_cache_var EGRESS_RULE_PRIORITY
	unset_cache_var EGRESS_IFACES
}
