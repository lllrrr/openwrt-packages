#!/bin/sh
# SPDX-License-Identifier: MIT
# Safe cleanup script with owner-verified global/per-item locks, stale lock recovery, and orphaned work dir cleanup.

set -u

RUNNER_ROOT="${RUNNER_ROOT:-/tmp/luci-runner}"
TASK_TTL_SEC="${TASK_TTL_SEC:-604800}"     # 7 days
UPLOAD_TTL_SEC="${UPLOAD_TTL_SEC:-86400}"  # 24 hours
START_TIMEOUT_SEC="${START_TIMEOUT_SEC:-30}"
MAX_LOG_BYTES="${MAX_LOG_BYTES:-5242880}"  # 5 MiB per finished log
MAX_HISTORY="${MAX_HISTORY:-50}"
CLEANUP_LOCK_DIR="$RUNNER_ROOT/.reserve.lock"

NOW_TS=$(date +%s)
REMOVED_TASKS=0
REMOVED_UPLOADS=0
TRIMMED_LOGS=0
PRESERVED_ANOMALIES=0
ANOMALIES_JSON=""
ANOMALY_COUNT=0
record_anomaly() {
	_aid="$1"; _atype="$2"; _aact="${3:-preserved}"
	PRESERVED_ANOMALIES=$((PRESERVED_ANOMALIES + 1))
	[ "$ANOMALY_COUNT" -ge 50 ] && return 0
	ANOMALY_COUNT=$((ANOMALY_COUNT + 1))
	_entry=$(printf '{"id":"%s","type":"%s","action":"%s"}' "$_aid" "$_atype" "$_aact")
	if [ -z "$ANOMALIES_JSON" ]; then ANOMALIES_JSON="$_entry"; else ANOMALIES_JSON="${ANOMALIES_JSON},${_entry}"; fi
}

MY_PID=$$
get_proc_start() {
	pid="$1"
	if [ -r "/proc/$pid/stat" ]; then
		awk -F')' '{print $NF}' "/proc/$pid/stat" 2>/dev/null | awk '{print $20}' || echo "0"
	else
		echo "0"
	fi
}
LOCK_NONCE=$(od -An -N4 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || date +%s)
MY_OWNER="${MY_PID}:$(get_proc_start "$MY_PID"):${LOCK_NONCE}"

is_owner_alive() {
	owner_str="$1"
	# Strictly require 3-field PID:proc_start:nonce; conservative (alive) on any malformed/missing owner
	[ -n "$owner_str" ] || return 0
	opid="${owner_str%%:*}"
	_ioa_rest="${owner_str#*:}"
	[ "$_ioa_rest" != "$owner_str" ] || return 0
	ostart="${_ioa_rest%%:*}"
	ononce="${_ioa_rest#*:}"
	[ "$ononce" != "$_ioa_rest" ] || return 0
	case "$ononce" in *:*) return 0 ;; esac
	case "$opid" in ''|*[!0-9]*) return 0 ;; esac
	[ "$opid" -gt 1 ] 2>/dev/null || return 0
	case "$ostart" in ''|0|*[!0-9]*) return 0 ;; esac
	case "$ononce" in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac

	kill -0 "$opid" 2>/dev/null || return 1
	[ -r "/proc/$opid/stat" ] || return 0
	pst=$(awk -F')' '{print $NF}' "/proc/$opid/stat" 2>/dev/null | awk '{print $1}')
	if [ "$pst" = "Z" ] || [ "$pst" = "X" ]; then
		return 1
	fi
	cur_start=$(get_proc_start "$opid")
	if [ -z "$cur_start" ] || [ "$cur_start" = "0" ]; then
		return 0
	fi
	[ "$cur_start" = "$ostart" ] || return 1
	return 0
}

acquire_dir_lock() {
	ldir="$1"
	max_tries="${2:-40}"
	tries=0
	while [ "$tries" -lt "$max_tries" ]; do
		if mkdir "$ldir" 2>/dev/null; then
			if printf '%s\n' "$MY_OWNER" > "$ldir/owner.tmp" 2>/dev/null && \
			   mv "$ldir/owner.tmp" "$ldir/owner" 2>/dev/null && \
			   [ "$(cat "$ldir/owner" 2>/dev/null)" = "$MY_OWNER" ]; then
				if [ "$ldir" != "$CLEANUP_LOCK_DIR" ]; then
					CURRENT_ITEM_LOCK="$ldir"
				fi
				return 0
			fi
			rm -rf "$ldir"
			return 1
		fi
		if [ "$tries" -gt 10 ] && [ $((tries % 10)) -eq 0 ]; then
			if [ -f "$ldir/owner" ]; then
				owner_val=$(cat "$ldir/owner" 2>/dev/null || true)
				if ! is_owner_alive "$owner_val"; then
					rec_lock="${ldir}.recover.lock"
					if mkdir "$rec_lock" 2>/dev/null; then
						if printf '%s\n' "$MY_OWNER" > "$rec_lock/owner.tmp" 2>/dev/null && 						   mv "$rec_lock/owner.tmp" "$rec_lock/owner" 2>/dev/null && 						   [ "$(cat "$rec_lock/owner" 2>/dev/null)" = "$MY_OWNER" ]; then
							fresh_ow=$(cat "$ldir/owner" 2>/dev/null || true)
							if [ -n "$fresh_ow" ] && ! is_owner_alive "$fresh_ow"; then
								stale="${ldir}.stale.${MY_PID}.${tries}"
								if mv "$ldir" "$stale" 2>/dev/null; then
									rm -rf "$stale"
								fi
							fi
							release_dir_lock "$rec_lock"
						else
							rm -rf "$rec_lock"
						fi
						continue
					elif [ -f "$rec_lock/owner" ]; then
						rec_ow=$(cat "$rec_lock/owner" 2>/dev/null || true)
						if [ -n "$rec_ow" ] && ! is_owner_alive "$rec_ow"; then
							rstale="${rec_lock}.stale.${MY_PID}.${tries}"
							mv "$rec_lock" "$rstale" 2>/dev/null && rm -rf "$rstale"
						fi
					fi
				fi
			fi
		fi
		tries=$((tries + 1))
		sleep 0.05 2>/dev/null || sleep 1
	done
	return 1
}

CURRENT_ITEM_LOCK=""
release_dir_lock() {
	_rldir="$1"
	if [ -f "$_rldir/owner" ]; then
		_roval=$(cat "$_rldir/owner" 2>/dev/null || true)
		if [ "$_roval" = "$MY_OWNER" ]; then
			rm -rf "$_rldir"
		fi
	fi
	if [ "$CURRENT_ITEM_LOCK" = "$_rldir" ]; then
		CURRENT_ITEM_LOCK=""
	fi
}

if [ -e "$RUNNER_ROOT/.uninstalling" ] || [ -L "$RUNNER_ROOT/.uninstalling" ]; then
	printf '{"ok":false,"error":"系统正在卸载中，已拒绝启动清理。"}\n'
	exit 1
fi
if [ -L "$RUNNER_ROOT" ] || { [ -e "$RUNNER_ROOT" ] && [ ! -d "$RUNNER_ROOT" ]; }; then
	printf '{"ok":false,"error":"运行目录异常或为符号链接，已拒绝清理。"}\n'
	exit 1
fi
mkdir -p "$RUNNER_ROOT" 2>/dev/null || true
if ! acquire_dir_lock "$CLEANUP_LOCK_DIR" 40; then
	printf '{"ok":false,"error":"清理任务正在进行中或无法获取清理锁。"}\n'
	exit 1
fi

FINISHED_INDEX=$(mktemp "${TMPDIR:-/tmp}/runner_cleanup.XXXXXX" 2>/dev/null || echo "${TMPDIR:-/tmp}/runner_cleanup.$$")
cleanup_on_exit() {
	rm -f "$FINISHED_INDEX" "${FINISHED_INDEX}.sorted"
	if [ -n "${CURRENT_ITEM_LOCK:-}" ]; then
		release_dir_lock "$CURRENT_ITEM_LOCK"
		CURRENT_ITEM_LOCK=""
	fi
	if [ -f "$CLEANUP_LOCK_DIR/owner" ] && [ "$(cat "$CLEANUP_LOCK_DIR/owner" 2>/dev/null || true)" = "$MY_OWNER" ]; then
		rm -rf "$CLEANUP_LOCK_DIR"
	fi
}
trap cleanup_on_exit EXIT
trap 'trap - EXIT INT TERM; cleanup_on_exit; exit 130' INT
trap 'trap - EXIT INT TERM; cleanup_on_exit; exit 143' TERM

if [ -e "$RUNNER_ROOT/.uninstalling" ] || [ -L "$RUNNER_ROOT/.uninstalling" ]; then
	printf '{"ok":false,"error":"系统正在卸载中，已中止清理。"}\n'
	exit 1
fi

_iu_match_path() {
	_imp_p="$1"
	_imp_norm="$2"
	_imp_p="${_imp_p% (deleted)}"
	while [ "${_imp_p%/}" != "$_imp_p" ] && [ "$_imp_p" != "/" ]; do
		_imp_p="${_imp_p%/}"
	done
	[ -n "$_imp_p" ] || return 1
	[ "$_imp_p" = "$_imp_norm" ] && return 0
	case "$_imp_p" in
		"${_imp_norm}/"*) return 0 ;;
	esac
	return 1
}

# Returns: 0 = in use, 1 = definitely unused, 2 = unknown / incomplete / error
is_dir_in_use_proc() {
	_iu_raw="$1"
	_iu_proc="${RUNNER_PROC_DIR:-/proc}"
	[ -n "$_iu_raw" ] || return 2
	if [ ! -d "$_iu_proc" ] || [ ! -r "$_iu_proc/self/stat" ] || [ ! -r "$_iu_proc/self/fd" ]; then return 2; fi

	_iu_norm=$(readlink -f "$_iu_raw" 2>/dev/null || true)
	[ -n "$_iu_norm" ] || return 2

	_iu_incomplete=0
	_iu_count=0
	_iu_start_ts=$(date +%s 2>/dev/null || echo 0)
	_iu_timeout="${RUNNER_PROC_SCAN_TIMEOUT:-10}"

	for _iu_pdir in "$_iu_proc"/[0-9]*; do
		[ -d "$_iu_pdir" ] || continue
		_iu_count=$((_iu_count + 1))
		if [ $((_iu_count & 63)) -eq 0 ] && [ "$_iu_start_ts" -gt 0 ] 2>/dev/null; then
			_iu_now_ts=$(date +%s 2>/dev/null || echo 0)
			if [ $((_iu_now_ts - _iu_start_ts)) -ge "$_iu_timeout" ]; then
				return 2
			fi
		fi

		_iu_kthread=0
		if [ ! -s "$_iu_pdir/cmdline" ] && [ -r "$_iu_pdir/fd" ]; then
			_iu_kthread=1
		fi

		if [ -L "$_iu_pdir/cwd" ]; then
			_iu_cwd=$(readlink "$_iu_pdir/cwd" 2>/dev/null || true)
			if [ -n "$_iu_cwd" ]; then
				_iu_match_path "$_iu_cwd" "$_iu_norm" && return 0
			elif [ "$_iu_kthread" -eq 0 ] && [ -d "$_iu_pdir" ]; then
				_iu_incomplete=1
			fi
		elif [ "$_iu_kthread" -eq 0 ] && [ -d "$_iu_pdir" ]; then
			_iu_incomplete=1
		fi

		if [ -d "$_iu_pdir/fd" ]; then
			if [ ! -r "$_iu_pdir/fd" ] || [ ! -x "$_iu_pdir/fd" ]; then
				[ -d "$_iu_pdir" ] && _iu_incomplete=1
				continue
			fi
			for _iu_fd in "$_iu_pdir"/fd/*; do
				[ -L "$_iu_fd" ] || continue
				_iu_fdt=$(readlink "$_iu_fd" 2>/dev/null || true)
				if [ -n "$_iu_fdt" ]; then
					_iu_match_path "$_iu_fdt" "$_iu_norm" && return 0
				elif [ -L "$_iu_fd" ]; then
					_iu_incomplete=1
				fi
			done
		elif [ "$_iu_kthread" -eq 0 ] && [ -d "$_iu_pdir" ]; then
			_iu_incomplete=1
		fi
	done

	[ "$_iu_incomplete" -eq 1 ] && return 2
	return 1
}

safe_remove_work_dir() {
	_srw_wdir="$1"
	_srw_tid="$2"
	[ -n "$_srw_wdir" ] || return 0
	if [ -L "$_srw_wdir" ]; then
		record_anomaly "$_srw_tid" "work_symlink_rejected" "preserved"
		return 1
	fi
	[ -d "$_srw_wdir" ] || return 0
	if [ -L "$RUNNER_ROOT" ] || [ ! -d "$RUNNER_ROOT" ] || [ -L "$RUNNER_ROOT/work" ] || [ ! -d "$RUNNER_ROOT/work" ]; then
		record_anomaly "$_srw_tid" "work_unsafe_root" "preserved"
		return 1
	fi
	_srw_wbase=$(readlink -f "$RUNNER_ROOT/work" 2>/dev/null || true)
	_srw_wcan=$(readlink -f "$_srw_wdir" 2>/dev/null || true)
	if [ -z "$_srw_wbase" ] || [ -z "$_srw_wcan" ]; then
		record_anomaly "$_srw_tid" "work_proc_check_unknown" "preserved"
		return 1
	fi
	case "$_srw_wcan" in
		"${_srw_wbase}/"*) ;;
		*)
			record_anomaly "$_srw_tid" "work_unsafe_path" "preserved"
			return 1 ;;
	esac
	if [ -L "$_srw_wdir/.worker.lock" ]; then
		record_anomaly "$_srw_tid" "work_symlink_rejected" "preserved"
		return 1
	fi
	if [ -f "$_srw_wdir/.worker.lock/owner" ]; then
		_srw_wow=$(cat "$_srw_wdir/.worker.lock/owner" 2>/dev/null || true)
		if is_owner_alive "$_srw_wow"; then
			record_anomaly "$_srw_tid" "work_proc_in_use" "preserved"
			return 1
		fi
	fi
	if ! acquire_dir_lock "$_srw_wdir/.worker.lock" 3; then
		record_anomaly "$_srw_tid" "work_proc_in_use" "preserved"
		return 1
	fi
	is_dir_in_use_proc "$_srw_wdir"
	_srw_rc=$?
	if [ "$_srw_rc" -ne 1 ]; then
		release_dir_lock "$_srw_wdir/.worker.lock"
		if [ "$_srw_rc" -eq 2 ]; then
			record_anomaly "$_srw_tid" "work_proc_check_unknown" "preserved"
		else
			record_anomaly "$_srw_tid" "work_proc_in_use" "preserved"
		fi
		return 1
	fi
	rm -rf "$_srw_wdir"
	if [ -e "$_srw_wdir" ]; then
		release_dir_lock "$_srw_wdir/.worker.lock"
		record_anomaly "$_srw_tid" "work_remove_failed" "preserved"
		return 1
	fi
	return 0
}

is_pg_alive() {
	_pg="$1"
	if [ -z "$_pg" ] || ! [ "$_pg" -gt 1 ] 2>/dev/null; then return 1; fi
	kill -0 "-$_pg" 2>/dev/null || return 1
	if [ -d /proc ]; then
		_found_live=0
		for _sf in /proc/[0-9]*/stat; do
			[ -r "$_sf" ] || continue
			_res=$(awk -F')' -v target="$_pg" '{
				n = split($NF, a, " ")
				if (a[1] != "Z" && a[1] != "X" && a[3] == target) { print "1"; exit }
			}' "$_sf" 2>/dev/null || true)
			if [ "$_res" = "1" ]; then
				_found_live=1
				break
			fi
		done
		if [ "$_found_live" -eq 1 ]; then return 0; else return 1; fi
	fi
	return 0
}

is_pid_alive() {
	_ipid="$1"
	_ipstart="${2:-0}"
	if [ -z "$_ipid" ] || ! [ "$_ipid" -gt 1 ] 2>/dev/null; then return 1; fi
	kill -0 "$_ipid" 2>/dev/null || return 1
	[ -r "/proc/$_ipid/stat" ] || return 0
	_ipst=$(awk -F')' '{print $NF}' "/proc/$_ipid/stat" 2>/dev/null | awk '{print $1}')
	if [ "$_ipst" = "Z" ] || [ "$_ipst" = "X" ]; then
		return 1
	fi
	if [ -n "$_ipstart" ] && [ "$_ipstart" != "0" ]; then
		_icur=$(get_proc_start "$_ipid")
		if [ -z "$_icur" ] || [ "$_icur" = "0" ]; then return 0; fi
		[ "$_icur" = "$_ipstart" ] || return 1
	fi
	return 0
}

read_field() {
	file="$1"
	key="$2"
	if command -v jsonfilter >/dev/null 2>&1; then
		jsonfilter -i "$file" -e "@.${key}" 2>/dev/null || true
	elif command -v jq >/dev/null 2>&1; then
		jq -r ".${key} // empty" "$file" 2>/dev/null || true
	else
		sed -n "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"\?\([^\",}]*\)\"\?.*/\1/p" "$file" | head -n1
	fi
}

validate_meta_json() {
	_mf="$1"
	if command -v jsonfilter >/dev/null 2>&1; then
		jsonfilter -i "$_mf" -e '@' >/dev/null 2>&1 || return 1
	elif command -v jq >/dev/null 2>&1; then
		jq -e 'type == "object"' "$_mf" >/dev/null 2>&1 || return 1
	elif command -v ucode >/dev/null 2>&1; then
		RUNNER_MF="$_mf" ucode -e "import * as fs from 'fs'; let m = json(fs.readfile(getenv('RUNNER_MF'))); exit(type(m) == 'object' ? 0 : 1);" 2>/dev/null || return 1
	fi
	return 0
}

is_deleting_in_use() {
	_chk_ddir="$1"; _chk_wdir="$2"
	_idu_rc=0
	is_dir_in_use_proc "$_chk_ddir" || _idu_rc=$?
	[ "$_idu_rc" -ne 1 ] && return 0
	if [ -n "$_chk_wdir" ] && [ -d "$_chk_wdir" ]; then
		_idu_rc=0
		is_dir_in_use_proc "$_chk_wdir" || _idu_rc=$?
		[ "$_idu_rc" -ne 1 ] && return 0
	fi
	return 1
}

write_delmeta_status() {
	_wdm_file="$1"; _wdm_id="$2"; _wdm_ow="$3"; _wdm_st="$4"; _wdm_tt="$5"; _wdm_tid="$6"; _wdm_wdir="$7"; _wdm_cts="$8"
	if ! printf '{"del_id":"%s","owner":"%s","status":"%s","target_type":"%s","target_id":"%s","work_dir":"%s","created_ts":%s,"updated_ts":%s}\n' "$_wdm_id" "$_wdm_ow" "$_wdm_st" "$_wdm_tt" "$_wdm_tid" "$_wdm_wdir" "$_wdm_cts" "$NOW_TS" > "${_wdm_file}.tmp" 2>/dev/null || ! mv "${_wdm_file}.tmp" "$_wdm_file" 2>/dev/null; then
		rm -f "${_wdm_file}.tmp"
		return 1
	fi
	return 0
}

recover_deleting_dir() {
	_pdir="$1"; _ddir="$2"; _dbase=$(basename "$_ddir")
	_dmeta="${_pdir}/.delmeta.${_dbase}"
	if [ -f "$_dmeta" ]; then
		if validate_meta_json "$_dmeta" 2>/dev/null && grep -q '"del_id"' "$_dmeta" 2>/dev/null; then
			_did=$(read_field "$_dmeta" "del_id")
			_dstatus=$(read_field "$_dmeta" "status")
			_dow=$(read_field "$_dmeta" "owner")
			_dwdir=$(read_field "$_dmeta" "work_dir")
			_dtt=$(read_field "$_dmeta" "target_type")
			_dtid=$(read_field "$_dmeta" "target_id")
			_dcts=$(read_field "$_dmeta" "created_ts")
			if [ "$_dstatus" = "staging" ]; then
				_dage=$((NOW_TS - ${_dcts:-0}))
				if [ "$_dage" -gt 30 ] || ! is_owner_alive "$_dow"; then
					if is_deleting_in_use "$_ddir" "$_dwdir"; then
						record_anomaly "$_dbase" "deleting_proc_in_use" "preserved"
						return 1
					fi
					rm -rf "$_ddir"
					if [ ! -e "$_ddir" ]; then
						if [ -n "$_dwdir" ] && [ -d "$_dwdir" ]; then
							if ! safe_remove_work_dir "$_dwdir" "${_dtid:-$_dbase}"; then
								write_delmeta_status "$_dmeta" "$_did" "$_dow" "work_preserved" "$_dtt" "$_dtid" "$_dwdir" "${_dcts:-$NOW_TS}" || true
								return 1
							fi
						fi
						rm -f "$_dmeta"
						record_anomaly "$_dbase" "deleting_staging_timeout" "removed"
						return 0
					fi
					record_anomaly "$_dbase" "deleting_staging_retry" "preserved"
					return 1
				fi
				record_anomaly "$_dbase" "deleting_staging_active" "preserved"
				return 1
			fi
			if [ "$_dstatus" = "failed" ]; then
				if is_deleting_in_use "$_ddir" "$_dwdir"; then
					record_anomaly "$_dbase" "deleting_proc_in_use" "preserved"
					return 1
				fi
				rm -rf "$_ddir"
				if [ ! -e "$_ddir" ]; then
					if [ -n "$_dwdir" ] && [ -d "$_dwdir" ]; then
						if ! safe_remove_work_dir "$_dwdir" "${_dtid:-$_dbase}"; then
							write_delmeta_status "$_dmeta" "$_did" "$_dow" "work_preserved" "$_dtt" "$_dtid" "$_dwdir" "${_dcts:-$NOW_TS}" || true
							return 1
						fi
					fi
					rm -f "$_dmeta"
					record_anomaly "$_dbase" "deleting_failed" "removed"
					return 0
				fi
				record_anomaly "$_dbase" "deleting_failed_retry" "preserved"
				return 1
			fi
			if is_owner_alive "$_dow"; then
				record_anomaly "$_dbase" "deleting_active" "preserved"
				return 1
			fi
			if is_deleting_in_use "$_ddir" "$_dwdir"; then
				record_anomaly "$_dbase" "deleting_proc_in_use" "preserved"
				return 1
			fi
			rm -rf "$_ddir"
			if [ ! -e "$_ddir" ]; then
				if [ -n "$_dwdir" ] && [ -d "$_dwdir" ]; then
					if ! safe_remove_work_dir "$_dwdir" "${_dtid:-$_dbase}"; then
						write_delmeta_status "$_dmeta" "$_did" "$_dow" "work_preserved" "$_dtt" "$_dtid" "$_dwdir" "${_dcts:-$NOW_TS}" || true
						return 1
					fi
				fi
				rm -f "$_dmeta"
				record_anomaly "$_dbase" "deleting_orphaned" "removed"
				return 0
			fi
			record_anomaly "$_dbase" "deleting_orphaned_retry" "preserved"
			return 1
		else
			_dow=$(cat "$_dmeta" 2>/dev/null || true)
			if is_owner_alive "$_dow"; then
				record_anomaly "$_dbase" "deleting_active" "preserved"
				return 1
			fi
			_rec_rc=0
			is_dir_in_use_proc "$_ddir" || _rec_rc=$?
			if [ "$_rec_rc" -ne 1 ]; then
				record_anomaly "$_dbase" "deleting_proc_in_use" "preserved"
				return 1
			fi
			rm -rf "$_ddir" "$_dmeta"
			record_anomaly "$_dbase" "deleting_orphaned" "removed"
			return 0
		fi
	fi
	if [ -f "$_ddir/.meta.lock/owner" ] && is_owner_alive "$(cat "$_ddir/.meta.lock/owner" 2>/dev/null || true)"; then
		record_anomaly "$_dbase" "deleting_active_lock" "preserved"
		return 1
	fi
	if [ -f "$_ddir/.upload.lock/owner" ] && is_owner_alive "$(cat "$_ddir/.upload.lock/owner" 2>/dev/null || true)"; then
		record_anomaly "$_dbase" "deleting_active_lock" "preserved"
		return 1
	fi
	_rec_rc=0
	is_dir_in_use_proc "$_ddir" || _rec_rc=$?
	if [ "$_rec_rc" -ne 1 ]; then
		record_anomaly "$_dbase" "deleting_proc_in_use" "preserved"
		return 1
	fi
	if [ -n "$(find "$_ddir" -maxdepth 0 -mmin +2 2>/dev/null)" ]; then
		rm -rf "$_ddir"
		record_anomaly "$_dbase" "deleting_orphaned_nometa" "removed"
		return 0
	fi
	return 1
}

cleanup_orphan_delmeta() {
	_pdir="$1"
	for _dm in "$_pdir"/.delmeta..deleting.*; do
		[ -f "$_dm" ] || continue
		_dname="${_dm#"${_pdir}/.delmeta."}"
		[ -d "${_pdir}/${_dname}" ] && continue
		if validate_meta_json "$_dm" 2>/dev/null && grep -q '"del_id"' "$_dm" 2>/dev/null; then
			_dstatus=$(read_field "$_dm" "status")
			_dow=$(read_field "$_dm" "owner")
			_dwdir=$(read_field "$_dm" "work_dir")
			_dtid=$(read_field "$_dm" "target_id")
			if [ "$_dstatus" = "work_preserved" ] && [ -n "$_dwdir" ] && [ -d "$_dwdir" ]; then
				if safe_remove_work_dir "$_dwdir" "${_dtid:-$_dname}"; then
					rm -f "$_dm"
				fi
			elif [ "$_dstatus" = "failed" ] || ! is_owner_alive "$_dow"; then
				if [ -n "$_dwdir" ] && [ -d "$_dwdir" ]; then
					if safe_remove_work_dir "$_dwdir" "${_dtid:-$_dname}"; then
						rm -f "$_dm"
					fi
				else
					rm -f "$_dm"
				fi
			fi
		else
			_dow=$(cat "$_dm" 2>/dev/null || true)
			if ! is_owner_alive "$_dow"; then
				rm -f "$_dm"
			fi
		fi
	done
}

is_active_status() {
	case "$1" in
		starting|queued|running|cancelling) return 0 ;;
		*) return 1 ;;
	esac
}

ACTIVE_UPLOADS=""
ACTIVE_TASKS=""

# 1. Inspect tasks with per-task lock & stale lock recovery
if [ -d "$RUNNER_ROOT/tasks" ]; then
	for tdir in "$RUNNER_ROOT/tasks"/* "$RUNNER_ROOT/tasks"/.deleting.*; do
		[ -d "$tdir" ] || continue
		tid=$(basename "$tdir")
		case "$tid" in
			.deleting.*)
				recover_deleting_dir "$RUNNER_ROOT/tasks" "$tdir" || true
				continue
				;;
		esac
		meta="$tdir/meta.json"

		if [ ! -f "$meta" ]; then
			record_anomaly "$tid" "missing_meta" "preserved"
			ACTIVE_TASKS="$ACTIVE_TASKS $tid "
			continue
		fi

		if ! validate_meta_json "$meta"; then
			record_anomaly "$tid" "corrupt_json" "preserved"
			ACTIVE_TASKS="$ACTIVE_TASKS $tid "
			continue
		fi

		status=$(read_field "$meta" "status")
		pid=$(read_field "$meta" "pid")
		pgid=$(read_field "$meta" "pgid")
		pstart=$(read_field "$meta" "proc_start")
		uid=$(read_field "$meta" "upload_id")
		end_ts=$(read_field "$meta" "end_ts")
		created_ts=$(read_field "$meta" "created_ts")

		# Validate critical metadata fields: preserve task if corrupted/incomplete
		meta_valid=1
		case "$status" in
			starting|queued|running|cancelling|success|failed|terminated) ;;
			*) meta_valid=0 ;;
		esac
		case "${created_ts:-}" in
			''|*[!0-9]*) meta_valid=0 ;;
			*) [ "$created_ts" -gt 0 ] 2>/dev/null || meta_valid=0 ;;
		esac
		case "${pid:-}" in
			''|*[!0-9]*) meta_valid=0 ;;
		esac
		case "${pgid:-}" in
			''|*[!0-9]*) meta_valid=0 ;;
		esac
		case "${pstart:-}" in
			''|*[!0-9]*) meta_valid=0 ;;
		esac
		if [ "${pgid:-0}" -gt 1 ] 2>/dev/null && [ "${pgid:-0}" != "${pid:-0}" ]; then
			meta_valid=0
		fi
		if [ "$meta_valid" -ne 1 ]; then
			record_anomaly "$tid" "invalid_fields" "preserved"
			[ -n "$uid" ] && ACTIVE_UPLOADS="$ACTIVE_UPLOADS $uid "
			ACTIVE_TASKS="$ACTIVE_TASKS $tid "
			continue
		fi

		pg_alive=0
		if [ -n "$pgid" ] && [ "$pgid" -gt 1 ] 2>/dev/null && [ "$pgid" = "$pid" ]; then
			is_pg_alive "$pgid" && pg_alive=1
		fi
		if is_active_status "$status"; then
			starting_grace=0
			if [ "$status" = "starting" ] && [ "${pid:-0}" -le 1 ] 2>/dev/null && [ $((NOW_TS - ${created_ts:-0})) -le "$START_TIMEOUT_SEC" ]; then
				starting_grace=1
			fi
			if is_pid_alive "$pid" "$pstart" || [ "$pg_alive" -eq 1 ] || [ "$starting_grace" -eq 1 ]; then
				[ -n "$uid" ] && ACTIVE_UPLOADS="$ACTIVE_UPLOADS $uid "
				ACTIVE_TASKS="$ACTIVE_TASKS $tid "
				continue
			fi
			# Dead starting/queued/running task: mark failed under .meta.lock so it can be cleaned by TTL/MAX_HISTORY
			if acquire_dir_lock "$tdir/.meta.lock" 5; then
				if command -v ucode >/dev/null 2>&1; then
					RUNNER_META="$meta" RUNNER_NOW="$NOW_TS" ucode -e "import * as fs from 'fs'; let mp = getenv('RUNNER_META'); let m = json(fs.readfile(mp)); m.status = 'failed'; m.end_ts = int(getenv('RUNNER_NOW')); m.message = '后台进程已异常退出或启动超时'; fs.writefile(mp + '.tmp', sprintf('%J\n', m)); fs.rename(mp + '.tmp', mp);" 2>/dev/null || true
				else
					if ! sed "s/\"status\"[[:space:]]*:[[:space:]]*\"[^\"]*\"/\"status\": \"failed\"/; s/\"end_ts\"[[:space:]]*:[[:space:]]*[0-9-]*/\"end_ts\": ${NOW_TS}/" "$meta" > "${meta}.tmp" 2>/dev/null || ! chmod 0600 "${meta}.tmp" || ! mv "${meta}.tmp" "$meta"; then rm -f "${meta}.tmp"; fi
				fi
				release_dir_lock "$tdir/.meta.lock"
				end_ts="$NOW_TS"
			fi
		else
			# Terminal task: still must re-verify PID & process group before TTL or history eviction!
			if is_pid_alive "$pid" "$pstart" || [ "$pg_alive" -eq 1 ]; then
				record_anomaly "$tid" "terminal_pg_alive" "preserved"
				[ -n "$uid" ] && ACTIVE_UPLOADS="$ACTIVE_UPLOADS $uid "
				ACTIVE_TASKS="$ACTIVE_TASKS $tid "
				continue
			fi
		fi

		ref_ts="${end_ts:-0}"
		[ "$ref_ts" -le 0 ] 2>/dev/null && ref_ts="${created_ts:-0}"
		age=$((NOW_TS - ref_ts))

		if [ "$age" -ge "$TASK_TTL_SEC" ]; then
			if acquire_dir_lock "$tdir/.meta.lock" 5; then
				f_pid=$(read_field "$meta" "pid"); f_pgid=$(read_field "$meta" "pgid"); f_ps=$(read_field "$meta" "proc_start")
				if is_pid_alive "$f_pid" "$f_ps" || { [ -n "$f_pgid" ] && [ "$f_pgid" -gt 1 ] 2>/dev/null && [ "$f_pgid" = "$f_pid" ] && is_pg_alive "$f_pgid"; }; then
					release_dir_lock "$tdir/.meta.lock"
					record_anomaly "$tid" "terminal_pg_alive" "preserved"
					ACTIVE_TASKS="$ACTIVE_TASKS $tid "
					continue
				fi
				if is_deleting_in_use "$tdir" "$RUNNER_ROOT/work/$tid"; then
					release_dir_lock "$tdir/.meta.lock"
					record_anomaly "$tid" "work_proc_in_use" "preserved"
					ACTIVE_TASKS="$ACTIVE_TASKS $tid "
					continue
				fi
				del_base=".deleting.${tid}.${MY_PID}"
				del_dir="$RUNNER_ROOT/tasks/${del_base}"
				del_meta="$RUNNER_ROOT/tasks/.delmeta.${del_base}"
				w_dir="$RUNNER_ROOT/work/$tid"
				if write_delmeta_status "$del_meta" "$tid" "$MY_OWNER" "deleting" "task" "$tid" "$w_dir" "$NOW_TS"; then
					if mv "$tdir" "$del_dir" 2>/dev/null; then
						rm -rf "$del_dir"
						if [ ! -e "$del_dir" ]; then
							if safe_remove_work_dir "$w_dir" "$tid"; then
								rm -f "$del_meta"
							else
								write_delmeta_status "$del_meta" "$tid" "$MY_OWNER" "work_preserved" "task" "$tid" "$w_dir" "$NOW_TS" || true
							fi
							REMOVED_TASKS=$((REMOVED_TASKS + 1))
						else
							write_delmeta_status "$del_meta" "$tid" "$MY_OWNER" "failed" "task" "$tid" "$w_dir" "$NOW_TS" || true
						fi
					else
						rm -f "$del_meta"
						release_dir_lock "$tdir/.meta.lock"
					fi
				else
					rm -f "${del_meta}.tmp"
					release_dir_lock "$tdir/.meta.lock"
				fi
			fi
			continue
		fi

		logf="$tdir/output.log"
		if [ -f "$logf" ]; then
			sz=$(wc -c < "$logf" | tr -d ' ')
			if [ "$sz" -gt "$MAX_LOG_BYTES" ]; then
				if tail -c "$MAX_LOG_BYTES" "$logf" > "${logf}.trim" && chmod 0600 "${logf}.trim" && mv "${logf}.trim" "$logf"; then
					TRIMMED_LOGS=$((TRIMMED_LOGS + 1))
				else
					rm -f "${logf}.trim"
				fi
			fi
		fi

		printf '%s %s\n' "${created_ts:-0}" "$tdir" >> "$FINISHED_INDEX"
	done

	if [ -s "$FINISHED_INDEX" ]; then
		SORTED_INDEX="${FINISHED_INDEX}.sorted"
		sort -rn "$FINISHED_INDEX" > "$SORTED_INDEX"
		count=0
		while IFS=' ' read -r _cts dir_path; do
			[ -z "$dir_path" ] && continue
			count=$((count + 1))
			if [ "$count" -gt "$MAX_HISTORY" ]; then
				tid=$(basename "$dir_path")
				if acquire_dir_lock "$dir_path/.meta.lock" 5; then
					f_meta="$dir_path/meta.json"
					f_pid=$(read_field "$f_meta" "pid"); f_pgid=$(read_field "$f_meta" "pgid"); f_ps=$(read_field "$f_meta" "proc_start")
					if is_pid_alive "$f_pid" "$f_ps" || { [ -n "$f_pgid" ] && [ "$f_pgid" -gt 1 ] 2>/dev/null && [ "$f_pgid" = "$f_pid" ] && is_pg_alive "$f_pgid"; }; then
						release_dir_lock "$dir_path/.meta.lock"
						record_anomaly "$tid" "terminal_pg_alive" "preserved"
						continue
					fi
					if is_deleting_in_use "$dir_path" "$RUNNER_ROOT/work/$tid"; then
						release_dir_lock "$dir_path/.meta.lock"
						record_anomaly "$tid" "work_proc_in_use" "preserved"
						continue
					fi
					del_base=".deleting.${tid}.${MY_PID}"
					del_dir="$RUNNER_ROOT/tasks/${del_base}"
					del_meta="$RUNNER_ROOT/tasks/.delmeta.${del_base}"
					w_dir="$RUNNER_ROOT/work/$tid"
					if write_delmeta_status "$del_meta" "$tid" "$MY_OWNER" "deleting" "task" "$tid" "$w_dir" "$NOW_TS"; then
						if mv "$dir_path" "$del_dir" 2>/dev/null; then
							rm -rf "$del_dir"
							if [ ! -e "$del_dir" ]; then
								if safe_remove_work_dir "$w_dir" "$tid"; then
									rm -f "$del_meta"
								else
									write_delmeta_status "$del_meta" "$tid" "$MY_OWNER" "work_preserved" "task" "$tid" "$w_dir" "$NOW_TS" || true
								fi
								REMOVED_TASKS=$((REMOVED_TASKS + 1))
							else
								write_delmeta_status "$del_meta" "$tid" "$MY_OWNER" "failed" "task" "$tid" "$w_dir" "$NOW_TS" || true
							fi
						else
							rm -f "$del_meta"
							release_dir_lock "$dir_path/.meta.lock"
						fi
					else
						rm -f "${del_meta}.tmp"
						release_dir_lock "$dir_path/.meta.lock"
					fi
				fi
			fi
		done < "$SORTED_INDEX"
	fi
	cleanup_orphan_delmeta "$RUNNER_ROOT/tasks"
fi

# 2. Clean expired or incomplete uploads with stale lock recovery
if [ -d "$RUNNER_ROOT/uploads" ]; then
	for udir in "$RUNNER_ROOT/uploads"/* "$RUNNER_ROOT/uploads"/.deleting.*; do
		[ -d "$udir" ] || continue
		uid=$(basename "$udir")
		case "$uid" in
			.deleting.*)
				recover_deleting_dir "$RUNNER_ROOT/uploads" "$udir" || true
				continue
				;;
		esac
		case "$ACTIVE_UPLOADS" in
			*" $uid "*) continue ;;
		esac

		umeta="$udir/meta.json"
		if [ ! -f "$umeta" ]; then
			if acquire_dir_lock "$udir/.upload.lock" 5; then
				if [ -n "$(find "$udir" -maxdepth 0 -mmin +2 2>/dev/null)" ]; then
					del_u="$RUNNER_ROOT/uploads/.deleting.${uid}.${MY_PID}"
					if mv "$udir" "$del_u" 2>/dev/null; then
						rm -rf "$del_u"
						REMOVED_UPLOADS=$((REMOVED_UPLOADS + 1))
					else
						release_dir_lock "$udir/.upload.lock"
					fi
				else
					release_dir_lock "$udir/.upload.lock"
				fi
			fi
			continue
		fi

		cts=$(read_field "$umeta" "created_ts")
		ustatus=$(read_field "$umeta" "status")
		age=$((NOW_TS - ${cts:-0}))
		# Unified session TTL: 3600s for incomplete uploading, UPLOAD_TTL_SEC for ready
		limit="$UPLOAD_TTL_SEC"
		[ "$ustatus" = "uploading" ] && limit=3600
		if [ "$age" -ge "$limit" ]; then
			if acquire_dir_lock "$udir/.upload.lock" 5; then
				del_u="$RUNNER_ROOT/uploads/.deleting.${uid}.${MY_PID}"
				if mv "$udir" "$del_u" 2>/dev/null; then
					rm -rf "$del_u"
					REMOVED_UPLOADS=$((REMOVED_UPLOADS + 1))
				else
					release_dir_lock "$udir/.upload.lock"
				fi
			fi
		fi
	done
	cleanup_orphan_delmeta "$RUNNER_ROOT/uploads"
fi

# 3. Safely clean orphaned work/<tid> directories after verifying no active worker/process/deletion
if [ -d "$RUNNER_ROOT/work" ]; then
	for wdir in "$RUNNER_ROOT/work"/*; do
		[ -d "$wdir" ] || continue
		wtid=$(basename "$wdir")
		case "$ACTIVE_TASKS" in
			*" $wtid "*) continue ;;
		esac
		[ -d "$RUNNER_ROOT/tasks/$wtid" ] && continue
		_del_ref=0
		for _dm in "$RUNNER_ROOT/tasks"/.delmeta..deleting.*; do
			[ -f "$_dm" ] || continue
			if grep -qF -- "$wtid" "$_dm" 2>/dev/null; then
				_del_ref=1; break
			fi
		done
		if [ "$_del_ref" -eq 1 ]; then
			record_anomaly "$wtid" "work_task_deleting" "preserved"
			continue
		fi
		if [ -z "$(find "$wdir" -maxdepth 0 -mmin +2 2>/dev/null)" ]; then
			record_anomaly "$wtid" "work_orphaned_recent" "preserved"
			continue
		fi
		safe_remove_work_dir "$wdir" "$wtid" || true
	done
fi

trap - EXIT INT TERM
cleanup_on_exit
printf '{"ok":true,"removed_tasks":%d,"removed_uploads":%d,"trimmed_logs":%d,"preserved_anomalies":%d,"anomalies":[%s]}\n' \
	"$REMOVED_TASKS" "$REMOVED_UPLOADS" "$TRIMMED_LOGS" "$PRESERVED_ANOMALIES" "$ANOMALIES_JSON"
exit 0
