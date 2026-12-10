#!/bin/sh

export CFIP_RUN_DIR="${CFIP_RUN_DIR:-/var/run/cfip}"
export CFIP_LOG_FILE="${CFIP_LOG_FILE:-/var/log/cfip.log}"
export CFIP_STATE_FILE="${CFIP_RUN_DIR}/state.json"
export CFIP_RESULTS_FILE="${CFIP_RUN_DIR}/results.json"
export CFIP_LOCK_DIR="${CFIP_LOCK_DIR:-/var/lock/cfip.lock}"
export CFIP_BYPASS_HOOKS_FILE="${CFIP_RUN_DIR}/bypass_chains.txt"
export CFIP_MAX_LOG_BYTES="${CFIP_MAX_LOG_BYTES:-5242880}"
export CFIP_DIRECT_ACTIVE="none"

cfip_init_dirs() {
	mkdir -p "$CFIP_RUN_DIR" "$(dirname "$CFIP_LOG_FILE")" "$(dirname "$CFIP_LOCK_DIR")"
}

cfip_redact_text() {
	local text="$1"
	local secret="${CFIP_SECRET_TOKEN:-}"
	printf '%s' "$text" | awk -v tok="$secret" '
	{
		line = $0
		if (tok != "" && length(tok) > 3) {
			while ((idx = index(line, tok)) > 0) {
				line = substr(line, 1, idx - 1) "<REDACTED>" substr(line, idx + length(tok))
			}
		}
		gsub(/(github_pat_|ghp_|gho_|ghu_|ghs_)[A-Za-z0-9_]+/, "<REDACTED>", line)
		gsub(/Authorization:[[:space:]]*(Bearer|token)[[:space:]]+[^[:space:]]+/, "Authorization: Bearer <REDACTED>", line)
		print line
	}'
}

cfip_log() {
	local level="$1"
	shift
	local msg="$*"
	local ts safe_msg fsize
	cfip_init_dirs
	ts="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'unknown-time')"

	if [ -f "$CFIP_LOG_FILE" ]; then
		fsize="$(wc -c < "$CFIP_LOG_FILE" 2>/dev/null || echo 0)"
		if [ "${fsize:-0}" -ge "$CFIP_MAX_LOG_BYTES" ]; then
			: > "$CFIP_LOG_FILE"
			printf '[%s] [INFO] Log exceeded %s bytes and was auto-cleared\n' "$ts" "$CFIP_MAX_LOG_BYTES" >> "$CFIP_LOG_FILE"
		fi
	fi

	safe_msg="$(cfip_redact_text "$msg")"
	printf '[%s] [%s] %s\n' "$ts" "$level" "$safe_msg" >> "$CFIP_LOG_FILE"
}

cfip_uci_get() {
	local key="$1"
	local def="${2:-}"
	local val
	val="$(uci -q get "cfip.main.${key}" 2>/dev/null || true)"
	if [ -n "$val" ]; then
		printf '%s' "$val"
	else
		printf '%s' "$def"
	fi
}

cfip_uci_get_list() {
	local key="$1"
	uci -q get "cfip.main.${key}" 2>/dev/null || true
}

cfip_get_github_proxy() {
	local preset custom
	preset="$(cfip_uci_get github_proxy_preset '')"
	custom="$(cfip_uci_get github_api_proxy '')"
	case "$preset" in
		"")
			if [ -n "$custom" ]; then
				printf '%s' "$custom"
			fi
			;;
		custom)
			printf '%s' "$custom"
			;;
		*)
			printf '%s' "$preset"
			;;
	esac
}

cfip_get_speed_url() {
	local preset custom
	preset="$(cfip_uci_get speed_url_preset '')"
	custom="$(cfip_uci_get speed_url 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg')"
	case "$preset" in
		""|custom)
			printf '%s' "$custom"
			;;
		*)
			printf '%s' "$preset"
			;;
	esac
}

cfip_detect_wan_dev() {
	local iface dev
	iface="$(cfip_uci_get direct_iface '')"
	if [ -n "$iface" ] && [ "$iface" != "auto" ]; then
		printf '%s' "$iface"
		return 0
	fi
	if command -v ubus >/dev/null 2>&1 && command -v jsonfilter >/dev/null 2>&1; then
		dev="$(ubus call network.interface.wan status 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null || true)"
		if [ -z "$dev" ]; then
			dev="$(ubus call network.interface.wan status 2>/dev/null | jsonfilter -e '@.device' 2>/dev/null || true)"
		fi
		if [ -n "$dev" ]; then
			printf '%s' "$dev"
			return 0
		fi
	fi
	if command -v ip >/dev/null 2>&1; then
		dev="$(ip -4 route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev" && $(i+1) !~ /^(tun|utun|tap|mihomo|sing)/){print $(i+1); exit}}')"
		if [ -n "$dev" ]; then
			printf '%s' "$dev"
			return 0
		fi
	fi
	printf ''
}

cfip_cleanup_proxy_chain_hooks() {
	command -v nft >/dev/null 2>&1 || return 0
	cfip_init_dirs
	local hooks_src fam tbl chn h
	hooks_src="${CFIP_BYPASS_HOOKS_FILE}.scan.$$"
	if [ -s "$CFIP_BYPASS_HOOKS_FILE" ]; then
		cp "$CFIP_BYPASS_HOOKS_FILE" "$hooks_src"
	else
		nft list chains 2>/dev/null | awk '
		/^table / { fam=$2; tbl=$3; next }
		/^[[:space:]]*chain / { chn=$2; next }
		/hook output/ {
			if (tbl != "fw4" && tbl != "cfip_direct") {
				print fam " " tbl " " chn
			}
		}' > "$hooks_src"
	fi
	while read -r fam tbl chn; do
		[ -z "$fam" ] && continue
		nft -a list chain "$fam" "$tbl" "$chn" 2>/dev/null | \
			awk '/cfip_direct_bypass/ { for(i=1;i<=NF;i++) if($i=="handle") print $(i+1) }' | \
			while read -r h; do
				[ -n "$h" ] && nft delete rule "$fam" "$tbl" "$chn" handle "$h" 2>/dev/null || true
			done
	done < "$hooks_src"
	rm -f "$hooks_src" "$CFIP_BYPASS_HOOKS_FILE"
}

cfip_direct_enter() {
	local nft_bypass="$1"
	CFIP_DIRECT_ACTIVE="env"
	unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY ftp_proxy FTP_PROXY || true

	[ "$nft_bypass" = "1" ] || return 0
	command -v nft >/dev/null 2>&1 || return 0
	if [ ! -w /sys/fs/cgroup/cgroup.procs ]; then
		cfip_log WARN "/sys/fs/cgroup/cgroup.procs not writable; cgroupv2 bypass inactive"
		return 0
	fi

	cfip_cleanup_proxy_chain_hooks
	nft delete table inet cfip_direct 2>/dev/null || true
	if command -v ip >/dev/null 2>&1; then
		while ip -4 rule del fwmark 0x6366 lookup main 2>/dev/null; do :; done
		while ip -6 rule del fwmark 0x6366 lookup main 2>/dev/null; do :; done
	fi

	local cg_dir="/sys/fs/cgroup/cfip_direct"
	mkdir -p "$cg_dir" 2>/dev/null || return 0
	if printf '%s\n' "$$" > "${cg_dir}/cgroup.procs" 2>/dev/null; then
		local cg_rel cg_level
		cg_rel="$(awk -F: '$1 == "0" {print $3; exit}' /proc/self/cgroup 2>/dev/null || true)"
		cg_level="$(printf '%s' "$cg_rel" | awk -F'/' '{print NF - 1}')"
		if [ -z "$cg_level" ] || [ "$cg_level" -lt 1 ]; then
			cg_level=1
		fi

		if nft -f - <<EOF 2>/dev/null
table inet cfip_direct {
	chain out_route {
		type route hook output priority mangle + 10; policy accept;
		socket cgroupv2 level ${cg_level} "cfip_direct" meta mark set 0x6366 accept
	}
}
EOF
		then
			nft list chains 2>/dev/null | awk '
			/^table / { fam=$2; tbl=$3; next }
			/^[[:space:]]*chain / { chn=$2; next }
			/hook output/ {
				if (tbl != "fw4" && tbl != "cfip_direct") {
					print fam " " tbl " " chn
				}
			}' > "$CFIP_BYPASS_HOOKS_FILE"

			local hooked=0 fam tbl chn
			while read -r fam tbl chn; do
				[ -z "$fam" ] && continue
				if nft insert rule "$fam" "$tbl" "$chn" socket cgroupv2 level "${cg_level}" '"cfip_direct"' return comment '"cfip_direct_bypass"' 2>/dev/null; then
					hooked=$((hooked + 1))
				fi
			done < "$CFIP_BYPASS_HOOKS_FILE"

			if command -v ip >/dev/null 2>&1; then
				ip -4 rule add pref 50 fwmark 0x6366 lookup main 2>/dev/null || true
				ip -6 rule add pref 50 fwmark 0x6366 lookup main 2>/dev/null || true
			fi
			CFIP_DIRECT_ACTIVE="cgroupv2_nft"
			cfip_log INFO "Direct bypass active: cgroupv2 (level=${cg_level}), hooked ${hooked} proxy output chains + ip rule"
		else
			printf '%s\n' "$$" > /sys/fs/cgroup/cgroup.procs 2>/dev/null || true
			rmdir "$cg_dir" 2>/dev/null || true
			cfip_log WARN "nftables socket cgroupv2 unsupported (install kmod-nft-socket if proxy intercepts cfst)"
		fi
	fi
}

cfip_direct_leave() {
	cfip_cleanup_proxy_chain_hooks
	if [ -w /sys/fs/cgroup/cgroup.procs ]; then
		printf '%s\n' "$$" > /sys/fs/cgroup/cgroup.procs 2>/dev/null || true
	fi
	rmdir /sys/fs/cgroup/cfip_direct 2>/dev/null || true
	if command -v nft >/dev/null 2>&1; then
		nft delete table inet cfip_direct 2>/dev/null || true
	fi
	if command -v ip >/dev/null 2>&1; then
		while ip -4 rule del fwmark 0x6366 lookup main 2>/dev/null; do :; done
		while ip -6 rule del fwmark 0x6366 lookup main 2>/dev/null; do :; done
	fi
	CFIP_DIRECT_ACTIVE="none"
}

cfip_base64_encode() {
	if command -v base64 >/dev/null 2>&1; then
		if base64 -w 0 </dev/null >/dev/null 2>&1; then
			base64 -w 0
		else
			base64 | tr -d '\n'
		fi
	elif command -v openssl >/dev/null 2>&1; then
		openssl base64 -A
	else
		awk '
		BEGIN {
			b64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
			for (i = 0; i < 256; i++) ord[sprintf("%c", i)] = i
		}
		{
			data = data $0 "\n"
		}
		END {
			n = length(data)
			out = ""
			for (i = 1; i <= n; i += 3) {
				c1 = ord[substr(data, i, 1)]
				c2 = (i + 1 <= n) ? ord[substr(data, i + 1, 1)] : 0
				c3 = (i + 2 <= n) ? ord[substr(data, i + 2, 1)] : 0
				v = c1 * 65536 + c2 * 256 + c3
				out = out substr(b64, int(v / 262144) + 1, 1)
				out = out substr(b64, (int(v / 4096) % 64) + 1, 1)
				out = out ((i + 1 <= n) ? substr(b64, (int(v / 64) % 64) + 1, 1) : "=")
				out = out ((i + 2 <= n) ? substr(b64, (v % 64) + 1, 1) : "=")
			}
			printf "%s", out
		}'
	fi
}

cfip_write_state() {
	local running="$1"
	local phase="$2"
	local last_run="$3"
	local last_count="$4"
	local last_sync_status="$5"
	local last_sync_time="$6"
	local last_error="$7"
	local tmp_file="${CFIP_STATE_FILE}.tmp.$$"

	case "$running" in
		1|true) running=1 ;;
		*) running=0 ;;
	esac
	case "$last_count" in
		''|*[!0-9]*) last_count=0 ;;
	esac

	cfip_init_dirs
	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_boolean "running" "$running"
	json_add_string "phase" "$phase"
	json_add_string "last_run" "$last_run"
	json_add_int "last_count" "$last_count"
	json_add_string "last_sync_status" "$last_sync_status"
	json_add_string "last_sync_time" "$last_sync_time"
	json_add_string "last_error" "$(cfip_redact_text "$last_error")"
	json_dump > "$tmp_file"
	mv "$tmp_file" "$CFIP_STATE_FILE"
}

cfip_acquire_lock() {
	local pid_file="${CFIP_LOCK_DIR}/pid"
	if mkdir "$CFIP_LOCK_DIR" 2>/dev/null; then
		printf '%s\n' "$$" > "$pid_file"
		return 0
	fi
	if [ ! -s "$pid_file" ]; then
		sleep 1
	fi
	if [ -f "$pid_file" ]; then
		local old_pid
		old_pid="$(cat "$pid_file" 2>/dev/null || true)"
		if [ -z "$old_pid" ] || ! kill -0 "$old_pid" 2>/dev/null; then
			rm -rf "$CFIP_LOCK_DIR"
			if mkdir "$CFIP_LOCK_DIR" 2>/dev/null; then
				printf '%s\n' "$$" > "$pid_file"
				return 0
			fi
		fi
	elif [ -d "$CFIP_LOCK_DIR" ]; then
		rm -rf "$CFIP_LOCK_DIR"
		if mkdir "$CFIP_LOCK_DIR" 2>/dev/null; then
			printf '%s\n' "$$" > "$pid_file"
			return 0
		fi
	fi
	return 1
}

cfip_release_lock() {
	local owner_pid="${1:-}"
	if [ -n "$owner_pid" ] && [ -f "${CFIP_LOCK_DIR}/pid" ]; then
		local cur_pid
		cur_pid="$(cat "${CFIP_LOCK_DIR}/pid" 2>/dev/null || true)"
		if [ -n "$cur_pid" ] && [ "$cur_pid" != "$owner_pid" ]; then
			return 0
		fi
	fi
	rm -rf "$CFIP_LOCK_DIR"
}

cfip_collect_descendants() {
	local root_pid="$1"
	[ -n "$root_pid" ] || return 0
	cat /proc/[0-9]*/status 2>/dev/null | awk -v root="$root_pid" '
	BEGIN {
		target[root] = 1
	}
	/^Pid:/ { pid = $2 }
	/^PPid:/ {
		ppid = $2
		if (pid != "" && ppid != "") parent[pid] = ppid
	}
	END {
		changed = 1
		while (changed) {
			changed = 0
			for (p in parent) {
				if (!(p in target) && (parent[p] in target)) {
					target[p] = 1
					changed = 1
				}
			}
		}
		for (p in target) {
			if (p != root) print p
		}
	}'
}

cfip_reconcile_stale_state() {
	[ -s "$CFIP_STATE_FILE" ] || return 0
	local running pid_file run_pid=""
	running="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.running' 2>/dev/null || echo 0)"
	if [ "$running" != "1" ] && [ "$running" != "true" ]; then
		return 0
	fi
	pid_file="${CFIP_LOCK_DIR}/pid"
	if [ -f "$pid_file" ]; then
		run_pid="$(cat "$pid_file" 2>/dev/null || true)"
	fi
	if [ -n "$run_pid" ] && kill -0 "$run_pid" 2>/dev/null; then
		return 0
	fi

	if [ -d /sys/fs/cgroup/cfip_direct ] || [ -s "$CFIP_BYPASS_HOOKS_FILE" ]; then
		cfip_direct_leave
	fi
	cfip_release_lock
	rm -f "${CFIP_RUN_DIR}/stop_requested"

	local prev_run prev_cnt prev_sync prev_sync_ts
	prev_run="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_run' 2>/dev/null || echo '')"
	prev_cnt="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_count' 2>/dev/null || echo '0')"
	prev_sync="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_status' 2>/dev/null || echo 'never')"
	prev_sync_ts="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_time' 2>/dev/null || echo '')"
	cfip_write_state 0 "idle" "${prev_run:-}" "${prev_cnt:-0}" "${prev_sync:-never}" "${prev_sync_ts:-}" "Previous task exited unexpectedly"
	cfip_log WARN "Cleared stale running state (process ${run_pid:-unknown} no longer exists)"
}

cfip_stop_task() {
	local pid_file="${CFIP_LOCK_DIR}/pid"
	local run_pid="" desc_pids="" cg_pids="" p waited=0

	cfip_init_dirs
	: > "${CFIP_RUN_DIR}/stop_requested"

	if [ -f "$pid_file" ]; then
		run_pid="$(cat "$pid_file" 2>/dev/null || true)"
	fi

	if [ -n "$run_pid" ] && kill -0 "$run_pid" 2>/dev/null; then
		desc_pids="$(cfip_collect_descendants "$run_pid")"
		if [ -r /sys/fs/cgroup/cfip_direct/cgroup.procs ]; then
			cg_pids="$(cat /sys/fs/cgroup/cfip_direct/cgroup.procs 2>/dev/null || true)"
			desc_pids="${desc_pids} ${cg_pids}"
		fi
		for p in $desc_pids; do
			[ -n "$p" ] && [ "$p" != "$$" ] && kill -TERM "$p" 2>/dev/null || true
		done
		kill -TERM "$run_pid" 2>/dev/null || true

		while [ "$waited" -lt 3 ] && kill -0 "$run_pid" 2>/dev/null; do
			sleep 1
			waited=$((waited + 1))
		done

		if kill -0 "$run_pid" 2>/dev/null; then
			for p in $desc_pids; do
				[ -n "$p" ] && [ "$p" != "$$" ] && kill -KILL "$p" 2>/dev/null || true
			done
			kill -KILL "$run_pid" 2>/dev/null || true
			sleep 1
		else
			for p in $desc_pids; do
				[ -n "$p" ] && [ "$p" != "$$" ] && kill -0 "$p" 2>/dev/null && kill -KILL "$p" 2>/dev/null || true
			done
		fi
	fi

	cfip_direct_leave
	cfip_release_lock
	rm -f "${CFIP_RUN_DIR}/stop_requested"

	local prev_run prev_cnt prev_sync prev_sync_ts
	prev_run="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_run' 2>/dev/null || echo '')"
	prev_cnt="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_count' 2>/dev/null || echo '0')"
	prev_sync="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_status' 2>/dev/null || echo 'never')"
	prev_sync_ts="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_time' 2>/dev/null || echo '')"
	cfip_write_state 0 "idle" "${prev_run:-}" "${prev_cnt:-0}" "${prev_sync:-never}" "${prev_sync_ts:-}" "Stopped by user"
	cfip_log WARN "Task stopped manually by user"
}
