#!/bin/sh
# SPDX-License-Identifier: MIT
# Background task worker with owner-verified locking, stale lock recovery, cancellation handshake,
# flock/dir-lock serialization, cumulative live log size cap, and atomic metadata verification.

set -u

RUNNER_ROOT="${RUNNER_ROOT:-/tmp/luci-runner}"
TASK_ID="${1:-}"
MAX_LIVE_LOG_BYTES="${MAX_LIVE_LOG_BYTES:-5242880}"
TRIM_KEEP_BYTES="${TRIM_KEEP_BYTES:-2097152}"

if [ -z "$TASK_ID" ]; then
	echo "Missing task_id" >&2
	exit 2
fi

TASK_DIR="$RUNNER_ROOT/tasks/$TASK_ID"
META_FILE="$TASK_DIR/meta.json"
META_LOCK_DIR="$TASK_DIR/.meta.lock"
LOG_FILE="$TASK_DIR/output.log"
ARGS_FILE="$TASK_DIR/args.list"
WORK_DIR="$RUNNER_ROOT/work/$TASK_ID"
LOCK_FILE="$RUNNER_ROOT/install.lock"
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)

if [ ! -f "$META_FILE" ]; then
	echo "Task metadata not found: $META_FILE" >&2
	exit 2
fi

umask 077

MY_PID=$$
MY_PGID=$(ps -o pgid= -p "$MY_PID" 2>/dev/null | tr -d ' ')
[ -z "$MY_PGID" ] && MY_PGID="$MY_PID"

get_proc_start() {
	pid="$1"
	if [ -r "/proc/$pid/stat" ]; then
		awk -F')' '{print $NF}' "/proc/$pid/stat" 2>/dev/null | awk '{print $20}' || echo "0"
	else
		echo "0"
	fi
}

PROC_START=$(get_proc_start "$MY_PID")
LOCK_NONCE=$(od -An -N4 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || date +%s)
MY_OWNER="${MY_PID}:${PROC_START}:${LOCK_NONCE}"
LOCK_HELD=0
INSTALL_DIR_LOCK="${LOCK_FILE}.d"
INSTALL_LOCK_HELD=0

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
	[ -n "$cur_start" ] && [ "$cur_start" != "0" ] || return 0
	[ "$cur_start" = "$ostart" ] || return 1
	return 0
}

acquire_dir_lock() {
	ldir="$1"
	max_tries="${2:-100}"
	tries=0
	while [ "$tries" -lt "$max_tries" ]; do
		if mkdir "$ldir" 2>/dev/null; then
			if printf '%s\n' "$MY_OWNER" > "$ldir/owner.tmp" 2>/dev/null && \
			   mv "$ldir/owner.tmp" "$ldir/owner" 2>/dev/null && \
			   [ "$(cat "$ldir/owner" 2>/dev/null)" = "$MY_OWNER" ]; then
				return 0
			fi
			rm -rf "$ldir"
			return 1
		fi
		if [ "$tries" -gt 20 ] && [ $((tries % 10)) -eq 0 ]; then
			if [ -f "$ldir/owner" ]; then
				owner_val=$(cat "$ldir/owner" 2>/dev/null || true)
				if ! is_owner_alive "$owner_val"; then
					rec_lock="${ldir}.recover.lock"
					if mkdir "$rec_lock" 2>/dev/null; then
						if printf '%s\n' "$MY_OWNER" > "$rec_lock/owner.tmp" 2>/dev/null && 						   mv "$rec_lock/owner.tmp" "$rec_lock/owner" 2>/dev/null && 						   [ "$(cat "$rec_lock/owner" 2>/dev/null)" = "$MY_OWNER" ]; then
							fresh_ow=$(cat "$ldir/owner" 2>/dev/null || true)
							if [ -n "$fresh_ow" ] && ! is_owner_alive "$fresh_ow"; then
								stale_dir="${ldir}.stale.${MY_PID}.${tries}"
								if mv "$ldir" "$stale_dir" 2>/dev/null; then
									rm -rf "$stale_dir"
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

release_dir_lock() {
	_rldir="$1"
	if [ -f "$_rldir/owner" ]; then
		_roval=$(cat "$_rldir/owner" 2>/dev/null || true)
		if [ "$_roval" = "$MY_OWNER" ]; then
			rm -rf "$_rldir"
		fi
	fi
}

acquire_meta_lock() {
	LOCK_HELD=0
	if acquire_dir_lock "$META_LOCK_DIR" 100; then
		LOCK_HELD=1
		return 0
	fi
	return 1
}

release_meta_lock() {
	[ "$LOCK_HELD" -eq 1 ] || return 0
	release_dir_lock "$META_LOCK_DIR"
	LOCK_HELD=0
}

json_escape() {
	printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr -d '\n\r'
}

read_meta_str() {
	key="$1"
	if command -v jsonfilter >/dev/null 2>&1; then
		jsonfilter -i "$META_FILE" -e "@.${key}" 2>/dev/null || true
	elif command -v jq >/dev/null 2>&1; then
		jq -r ".${key} // empty" "$META_FILE" 2>/dev/null || true
	else
		sed -n "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$META_FILE" | head -n1
	fi
}

read_meta_num() {
	key="$1"
	if command -v jsonfilter >/dev/null 2>&1; then
		jsonfilter -i "$META_FILE" -e "@.${key}" 2>/dev/null || echo "0"
	elif command -v jq >/dev/null 2>&1; then
		jq -r ".${key} // 0" "$META_FILE" 2>/dev/null || echo "0"
	else
		sed -n "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\([0-9-]*\).*/\1/p" "$META_FILE" | head -n1
	fi
}

read_meta_bool() {
	key="$1"
	if command -v jsonfilter >/dev/null 2>&1; then
		jsonfilter -i "$META_FILE" -e "@.${key}" 2>/dev/null || echo "false"
	elif command -v jq >/dev/null 2>&1; then
		jq -r ".${key} // false" "$META_FILE" 2>/dev/null || echo "false"
	else
		grep -q "\"${key}\"[[:space:]]*:[[:space:]]*true" "$META_FILE" && echo "true" || echo "false"
	fi
}

ACTION=$(read_meta_str "action")
TARGET_FILE=$(read_meta_str "target_file")
TARGET_NAME=$(read_meta_str "target_name")
UPLOAD_ID=$(read_meta_str "upload_id")
ALLOW_UNTRUSTED=$(read_meta_bool "allow_untrusted")
[ "$ALLOW_UNTRUSTED" = "true" ] || ALLOW_UNTRUSTED="false"
redact_url() {
	awk -v u="$1" 'BEGIN {
		if (u == "") { print ""; exit }
		if (match(u, /^https?:\/\//)) {
			pre = substr(u, 1, RLENGTH)
			rest = substr(u, RLENGTH + 1)
			split(rest, a, /[\/?#]/)
			auth = a[1]
			if (index(auth, "@") > 0) {
				sub(/^[^@]*@/, "***@", rest)
				u = pre rest
			}
		}
		has_f = (index(u, "#") > 0)
		no_f = u
		if (has_f) no_f = substr(u, 1, index(u, "#") - 1)
		q_i = index(no_f, "?")
		if (q_i > 0) {
			base = substr(no_f, 1, q_i - 1)
			qs = substr(no_f, q_i + 1)
			n = split(qs, ps, "&")
			out_q = ""
			for (i = 1; i <= n; i++) {
				if (ps[i] == "") continue
				eq = index(ps[i], "=")
				seg = (eq > 0) ? (substr(ps[i], 1, eq) "***") : "***"
				out_q = (out_q == "") ? seg : (out_q "&" seg)
			}
			no_f = (out_q != "") ? (base "?" out_q) : base
		}
		print has_f ? (no_f "#***") : no_f
	}'
}

URL_RAW_FILE="$TASK_DIR/.raw_url"
if [ -f "$URL_RAW_FILE" ]; then
	RAW_URL=$(head -n1 "$URL_RAW_FILE" 2>/dev/null | tr -d '\r\n')
else
	RAW_URL=$(read_meta_str "url")
fi
URL=$(redact_url "$RAW_URL")

is_safe_real_dir() {
	[ -n "$1" ] && [ -d "$1" ] && [ ! -L "$1" ]
}

verify_upload_target_file() {
	case "$UPLOAD_ID" in ''|*[!a-f0-9]*) return 1 ;; esac
	case "$TARGET_NAME" in ''|*/*|*..*) return 1 ;; esac
	is_safe_real_dir "$RUNNER_ROOT" || return 1
	is_safe_real_dir "$RUNNER_ROOT/uploads" || return 1
	is_safe_real_dir "$RUNNER_ROOT/uploads/$UPLOAD_ID" || return 1
	_expected_tf="$RUNNER_ROOT/uploads/$UPLOAD_ID/$TARGET_NAME"
	[ "$TARGET_FILE" = "$_expected_tf" ] || return 1
	[ -f "$TARGET_FILE" ] && [ ! -L "$TARGET_FILE" ] && [ -s "$TARGET_FILE" ] || return 1
	_umeta="$RUNNER_ROOT/uploads/$UPLOAD_ID/meta.json"
	[ -f "$_umeta" ] && [ ! -L "$_umeta" ] || return 1
	_meta_sha=""
	if command -v jsonfilter >/dev/null 2>&1; then
		_meta_sha=$(jsonfilter -i "$_umeta" -e '@.sha256' 2>/dev/null || true)
	elif command -v ucode >/dev/null 2>&1; then
		_meta_sha=$(RUNNER_MF="$_umeta" ucode -e "import * as fs from 'fs'; let m = json(fs.readfile(getenv('RUNNER_MF'))); if (m && m.sha256) print(m.sha256);" 2>/dev/null || true)
	else
		_meta_sha=$(sed -n 's/.*"sha256"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$_umeta" 2>/dev/null | head -n1)
	fi
	_meta_sha=$(printf '%s' "$_meta_sha" | tr 'A-F' 'a-f')
	printf '%s' "$_meta_sha" | grep -qE '^[0-9a-f]{64}$' || return 1
	_actual_sha=$(sha256sum "$TARGET_FILE" 2>/dev/null | awk '{print $1}' | tr 'A-F' 'a-f')
	[ -n "$_actual_sha" ] && [ "$_actual_sha" = "$_meta_sha" ] || return 1
	if [ -n "$EXPECTED_SHA256" ]; then
		_exp_sha=$(printf '%s' "$EXPECTED_SHA256" | tr 'A-F' 'a-f')
		[ "$_actual_sha" = "$_exp_sha" ] || return 1
	fi
	return 0
}
EXPECTED_SHA256=$(read_meta_str "expected_sha256")
CREATED_TS=$(read_meta_num "created_ts")
[ -z "$CREATED_TS" ] && CREATED_TS=$(date +%s)

is_cancel_requested() {
	cur_st=$(read_meta_str "status")
	cur_cr=$(read_meta_bool "cancel_requested")
	[ "$cur_st" = "terminated" ] || [ "$cur_st" = "cancelling" ] || [ "$cur_cr" = "true" ]
}

write_meta_locked() {
	st="$1"
	ec="$2"
	st_ts="$3"
	en_ts="$4"
	msg="$5"
	allow_override_term="${6:-0}"

	acquire_meta_lock || return 1
	if [ "$allow_override_term" -eq 0 ] && is_cancel_requested; then
		release_meta_lock
		return 2
	fi

	tmp_meta="${META_FILE}.tmp.$$"
	cat > "$tmp_meta" <<EOF
{
  "task_id": "$(json_escape "$TASK_ID")",
  "action": "$(json_escape "$ACTION")",
  "status": "$(json_escape "$st")",
  "cancel_requested": $([ "$st" = "terminated" ] && echo "true" || echo "false"),
  "allow_untrusted": $ALLOW_UNTRUSTED,
  "target_name": "$(json_escape "$TARGET_NAME")",
  "target_file": "$(json_escape "$TARGET_FILE")",
  "upload_id": "$(json_escape "$UPLOAD_ID")",
  "url": "$(json_escape "$URL")",
  "expected_sha256": "$(json_escape "$EXPECTED_SHA256")",
  "pid": $MY_PID,
  "pgid": $MY_PGID,
  "proc_start": "$(json_escape "$PROC_START")",
  "exit_code": $ec,
  "created_ts": $CREATED_TS,
  "start_ts": $st_ts,
  "end_ts": $en_ts,
  "message": "$(json_escape "$msg")"
}
EOF
	wrc=$?
	if [ "$wrc" -eq 0 ] && chmod 0600 "$tmp_meta" && mv "$tmp_meta" "$META_FILE"; then
		release_meta_lock
		return 0
	fi
	rm -f "$tmp_meta"
	release_meta_lock
	return 1
}

trim_log_utf8_safe() {
	_src="$1"
	_dst="$2"
	_keep="$3"
	{
		printf '[Runner] 日志超过实时上限，已自动截断早期内容。\n'
		LC_ALL=C tail -c "$_keep" "$_src" 2>/dev/null | LC_ALL=C awk '
		NR == 1 {
			while (length($0) > 0) {
				c = substr($0, 1, 1)
				if (c >= "\200" && c <= "\277")
					$0 = substr($0, 2)
				else
					break
			}
		}
		{ print }'
	} > "$_dst" && chmod 0600 "$_dst" && mv "$_dst" "$_src"
}

enforce_live_log_cap() {
	[ -f "$LOG_FILE" ] || return 0
	lsz=$(wc -c < "$LOG_FILE" 2>/dev/null | tr -d ' ')
	if [ -n "$lsz" ] && [ "$lsz" -gt "$MAX_LIVE_LOG_BYTES" ] 2>/dev/null; then
		tfile="${LOG_FILE}.trim.$$"
		if trim_log_utf8_safe "$LOG_FILE" "$tfile" "$TRIM_KEEP_BYTES"; then
			return 0
		fi
		rm -f "$tfile"
		return 1
	fi
	return 0
}

log_line() {
	enforce_live_log_cap || return 1
	printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG_FILE"
}

# Run command through a real-time cumulative size-capped AWK log writer
# Checks both command exit code and AWK/log write exit code
run_logged_cmd() {
	rc_file="${TASK_DIR}/.cmd_rc.$$"
	rm -f "$rc_file"
	init_sz=0
	if [ -f "$LOG_FILE" ]; then
		init_sz=$(wc -c < "$LOG_FILE" 2>/dev/null | tr -d ' ')
		[ -z "$init_sz" ] && init_sz=0
	fi

	export RUNNER_TRIM_SRC="$LOG_FILE"
	export RUNNER_TRIM_DST="${LOG_FILE}.trim.${MY_PID}"
	export RUNNER_TRIM_KEEP="$TRIM_KEEP_BYTES"
	export RUNNER_UTF8_AWK="NR==1{while(length(\$0)>0){c=substr(\$0,1,1);if(c>=\"\\200\"&&c<=\"\\277\")\$0=substr(\$0,2);else break}}{print}"

	(
		"$@"
		echo $? > "$rc_file"
	) 2>&1 | awk -v logf="$LOG_FILE" -v maxb="$MAX_LIVE_LOG_BYTES" -v keepb="$TRIM_KEEP_BYTES" -v sz="$init_sz" '
	{
		print $0 >> logf
		fflush()
		sz += length($0) + 1
		if (sz > maxb) {
			if (close(logf) != 0) {
				exit 42
			}
			cmd = "{ printf \"[Runner] 日志超过实时上限，已自动截断早期内容。\\n\"; LC_ALL=C tail -c \"$RUNNER_TRIM_KEEP\" \"$RUNNER_TRIM_SRC\" 2>/dev/null | LC_ALL=C awk \"$RUNNER_UTF8_AWK\"; } > \"$RUNNER_TRIM_DST\" && chmod 0600 \"$RUNNER_TRIM_DST\" && mv \"$RUNNER_TRIM_DST\" \"$RUNNER_TRIM_SRC\""
			if (system(cmd) != 0) {
				system("rm -f \"$RUNNER_TRIM_DST\"")
				exit 43
			}
			sz = keepb + 64
		}
	}'
	awk_rc=$?
	cmd_rc=$(cat "$rc_file" 2>/dev/null || echo "1")
	rm -f "$rc_file"

	if [ "$awk_rc" -ne 0 ]; then
		printf '[Runner错误] 日志写入或截断失败（退出码：%d），可能磁盘空间不足。\n' "$awk_rc" >&2
		return 44
	fi
	return "$cmd_rc"
}

START_TS=$(date +%s)
TERMINATED=0

release_install_lock() {
	if command -v flock >/dev/null 2>&1; then
		exec 9>&- 2>/dev/null || true
	elif [ "$INSTALL_LOCK_HELD" -eq 1 ]; then
		release_dir_lock "$INSTALL_DIR_LOCK"
		INSTALL_LOCK_HELD=0
	fi
}

is_dir_in_use_proc() {
	_tw_dir="$1"
	[ -n "$_tw_dir" ] || return 1
	_tw_proc="${RUNNER_PROC_DIR:-/proc}"
	[ -d "$_tw_proc" ] && [ -r "$_tw_proc/self/stat" ] && [ -r "$_tw_proc/self/fd" ] || return 2
	_tw_can=$(readlink -f "$_tw_dir" 2>/dev/null || true)
	[ -n "$_tw_can" ] || return 2
	_tw_base="${_tw_can%/}"
	_tw_raw="${_tw_dir%/}"
	_tw_incomplete=0
	for _tw_p in "$_tw_proc"/[0-9]*; do
		[ -d "$_tw_p" ] || continue
		_tw_k=0
		if [ ! -s "$_tw_p/cmdline" ] && [ -r "$_tw_p/fd" ]; then
			_tw_k=1
		fi
		if [ -L "$_tw_p/cwd" ]; then
			_tw_cwd=$(readlink "$_tw_p/cwd" 2>/dev/null || true)
			if [ -n "$_tw_cwd" ]; then
				_tw_cwd="${_tw_cwd% (deleted)}"
				case "$_tw_cwd" in
					"$_tw_base"|"$_tw_base/"*|"$_tw_raw"|"$_tw_raw/"*) return 0 ;;
				esac
			elif [ "$_tw_k" -eq 0 ] && [ -d "$_tw_p" ]; then
				_tw_incomplete=1
			fi
		elif [ "$_tw_k" -eq 0 ] && [ -d "$_tw_p" ]; then
			_tw_incomplete=1
		fi
		if [ -d "$_tw_p/fd" ]; then
			if [ ! -r "$_tw_p/fd" ] || [ ! -x "$_tw_p/fd" ]; then
				[ -d "$_tw_p" ] && _tw_incomplete=1
				continue
			fi
			for _tw_fd in "$_tw_p"/fd/*; do
				[ -L "$_tw_fd" ] || continue
				_tw_fdt=$(readlink "$_tw_fd" 2>/dev/null || true)
				if [ -n "$_tw_fdt" ]; then
					_tw_fdt="${_tw_fdt% (deleted)}"
					case "$_tw_fdt" in
						"$_tw_base"|"$_tw_base/"*|"$_tw_raw"|"$_tw_raw/"*) return 0 ;;
					esac
				elif [ -L "$_tw_fd" ]; then
					_tw_incomplete=1
				fi
			done
		elif [ "$_tw_k" -eq 0 ] && [ -d "$_tw_p" ]; then
			_tw_incomplete=1
		fi
	done
	[ "$_tw_incomplete" -eq 1 ] && return 2
	return 1
}

safe_remove_work_dir() {
	[ -n "$WORK_DIR" ] || return 0
	[ -d "$WORK_DIR" ] || return 0
	if [ -L "$WORK_DIR" ]; then
		log_line "[Runner警告] 工作目录异常为符号链接，已拒绝删除：$WORK_DIR" || true
		return 1
	fi
	_srw_rc=0
	is_dir_in_use_proc "$WORK_DIR" || _srw_rc=$?
	if [ "$_srw_rc" -ne 1 ]; then
		log_line "[Runner提示] 工作目录仍被进程引用或状态未知，已保留交由后续清理：$WORK_DIR" || true
		return 1
	fi
	rm -rf "$WORK_DIR"
	return 0
}

cleanup_raw_url() {
	if [ -n "${URL_RAW_FILE:-}" ]; then
		rm -f "$URL_RAW_FILE" 2>/dev/null || true
	fi
}

on_term() {
	_ot_rc="${1:-143}"
	TERMINATED=1
	trap - EXIT TERM INT
	log_line "[Runner] 收到终止信号，任务已取消。" || true
	write_meta_locked "terminated" "$_ot_rc" "$START_TS" "$(date +%s)" "任务已被用户终止" 1 || true
	release_meta_lock
	release_install_lock
	safe_remove_work_dir || true
	cleanup_raw_url
	exit "$_ot_rc"
}
trap cleanup_raw_url EXIT
trap 'on_term 143' TERM
trap 'on_term 130' INT

# Startup handshake
if ! acquire_meta_lock; then
	log_line "[Runner错误] 无法获取任务元数据锁，任务中止。" || true
	exit 1
fi
if is_cancel_requested; then
	release_meta_lock
	log_line "[Runner] 任务在启动前已被用户取消。" || true
	write_meta_locked "terminated" 143 "$START_TS" "$(date +%s)" "任务在启动前已取消" 1 || true
	exit 143
fi
release_meta_lock

is_uninstalling() {
	[ -e "$RUNNER_ROOT/.uninstalling" ] || [ -L "$RUNNER_ROOT/.uninstalling" ]
}

if is_uninstalling; then
	log_line "[Runner错误] 系统正在卸载中，已拒绝执行任务。" || true
	write_meta_locked "failed" 1 "$START_TS" "$(date +%s)" "系统正在卸载中，任务已中止" 0 || true
	exit 1
fi

write_meta_locked "starting" -1 "$START_TS" 0 "后台进程已启动，正在初始化..." 0 || exit 143

diagnose_pkg_error() {
	if grep -qiE 'No space left on device|not enough free space|insufficient space' "$LOG_FILE" 2>/dev/null; then
		log_line "[Runner提示] 检测到存储空间不足，请清理 /overlay 或卸载无用软件包后重试。" || true
	fi
	if grep -qiE 'untrusted|signature|BADSIG|public key|NO_PUBKEY|verify' "$LOG_FILE" 2>/dev/null; then
		log_line "[Runner提示] 软件包签名或信任校验未通过（本插件默认不绕过系统签名验证）。" || true
	fi
	if grep -qiE 'incompatible.*architecture|wrong architecture|Architecture.*mismatch|Cannot install package' "$LOG_FILE" 2>/dev/null; then
		log_line "[Runner提示] 软件包架构可能与当前设备不兼容，请核对目标架构。" || true
	fi
	if grep -qiE 'unsatisfied constraints|Cannot satisfy|satisfy_dependencies|missing|dependency' "$LOG_FILE" 2>/dev/null; then
		log_line "[Runner提示] 检测到依赖缺失或冲突，请先更新软件源索引并检查前置依赖。" || true
	fi
}

MIN_FREE_KB=16384

check_free_space_kb() {
	mount_pt="${1:-/overlay}"
	[ -d "$mount_pt" ] || mount_pt="/"
	avail_kb=$(df -k "$mount_pt" 2>/dev/null | awk 'NR==2 {print $4}')
	case "$avail_kb" in
		''|*[!0-9]*) echo "-1" ;;
		*) echo "$avail_kb" ;;
	esac
}

run_with_install_lock() {
	if command -v flock >/dev/null 2>&1; then
		exec 9>"$LOCK_FILE"
		if ! flock -n 9; then
			write_meta_locked "queued" -1 "$START_TS" 0 "等待其他安装任务完成..." 0 || return 2
			log_line "[Runner] 检测到其他安装任务正在运行，当前任务进入排队等待..." || true
			flock 9
		fi
	else
		INSTALL_LOCK_HELD=0
		queued_notified=0
		while ! acquire_dir_lock "$INSTALL_DIR_LOCK" 20; do
			if [ "$queued_notified" -eq 0 ]; then
				write_meta_locked "queued" -1 "$START_TS" 0 "等待其他安装任务完成..." 0 || return 2
				log_line "[Runner] 检测到其他安装任务正在运行，当前任务进入排队等待..." || true
				queued_notified=1
			fi
			if is_uninstalling; then
				return 2
			fi
			acquire_meta_lock || return 2
			if is_cancel_requested; then
				release_meta_lock
				return 2
			fi
			release_meta_lock
		done
		INSTALL_LOCK_HELD=1
	fi

	acquire_meta_lock || {
		release_install_lock
		return 2
	}
	if is_cancel_requested; then
		release_meta_lock
		release_install_lock
		return 2
	fi
	release_meta_lock
	return 0
}

run_task_body() {
	if is_uninstalling; then
		log_line "[Runner错误] 系统正在卸载中，已拒绝执行任务。" || true
		write_meta_locked "failed" 1 "$START_TS" "$(date +%s)" "系统正在卸载中，任务已中止" 0 || true
		return 1
	fi
	case "$ACTION" in
		install_apk|install_ipk)
			run_with_install_lock || {
				TERMINATED=1
				return 143
			}
			START_TS=$(date +%s)
			write_meta_locked "running" -1 "$START_TS" 0 "正在安装软件包..." 0 || {
				release_install_lock
				TERMINATED=1
				return 143
			}
			log_line "[Runner] 开始安装任务：$TARGET_NAME ($ACTION)" || true

			if ! verify_upload_target_file; then
				log_line "[Runner错误] 目标安装包路径校验、符号链接或 SHA-256 校验失败：$TARGET_NAME" || true
				release_install_lock
				return 2
			fi

			pkg_bytes=$(wc -c < "$TARGET_FILE" 2>/dev/null | tr -d ' ')
			case "$pkg_bytes" in ''|*[!0-9]*) pkg_bytes=0 ;; esac
			pkg_kb=$(( (pkg_bytes + 1023) / 1024 ))
			req_kb=$((MIN_FREE_KB + pkg_kb * 2))
			avail_kb=$(check_free_space_kb "/overlay")
			if [ "$avail_kb" -lt 0 ] 2>/dev/null; then
				log_line "[Runner错误] 无法确认目标存储可用空间，为安全起见已终止安装。" || true
				release_install_lock
				return 28
			fi
			log_line "[Runner] 当前可用存储空间：${avail_kb} KB（至少需要 ${req_kb} KB）" || true
			if [ "$avail_kb" -lt "$req_kb" ] 2>/dev/null; then
				log_line "[Runner错误] 可用存储空间不足（仅 ${avail_kb} KB，需要 ${req_kb} KB），已终止安装。" || true
				release_install_lock
				return 28
			fi
			tmp_kb=$(check_free_space_kb "$RUNNER_ROOT")
			if [ "$tmp_kb" -lt 0 ] 2>/dev/null || [ "$tmp_kb" -lt "$MIN_FREE_KB" ] 2>/dev/null; then
				log_line "[Runner错误] /tmp 可用空间不足或无法确认（${tmp_kb} KB），已终止安装。" || true
				release_install_lock
				return 28
			fi

			# Detect self-upgrade of luci-app-runner and detach execution so this task exits cleanly and releases locks
			case "$TARGET_NAME" in
				luci-app-runner[-_]*.apk|luci-app-runner[-_]*.ipk)
					log_line "[Runner] 检测到正在升级 luci-app-runner 本身，准备切换至后台独立进程执行。" || true
					_su_dir="/tmp/luci-runner-selfupgrade"
					_su_log="/tmp/luci-runner-selfupgrade.log"
					if [ -L "$_su_dir" ] || { [ -e "$_su_dir" ] && [ ! -d "$_su_dir" ]; } || [ -L "$_su_log" ]; then
						log_line "[Runner错误] 自升级临时路径异常（存在符号链接或非目录文件），已终止。" || true
						release_install_lock
						return 1
					fi
					rm -rf "$_su_dir" 2>/dev/null || true
					if ! mkdir -p "$_su_dir" || ! chmod 0700 "$_su_dir"; then
						log_line "[Runner错误] 无法创建自升级临时目录：$_su_dir" || true
						release_install_lock
						return 1
					fi
					_su_pkg="$_su_dir/$TARGET_NAME"
					if ! cp "$TARGET_FILE" "$_su_pkg" || ! chmod 0600 "$_su_pkg"; then
						rm -rf "$_su_dir" 2>/dev/null || true
						log_line "[Runner错误] 复制自升级安装包失败。" || true
						release_install_lock
						return 1
					fi
					_su_cmd=""
					if [ "$ACTION" = "install_apk" ]; then
						if ! command -v apk >/dev/null 2>&1; then
							rm -rf "$_su_dir" 2>/dev/null || true
							log_line "[Runner错误] 当前系统不支持 apk 包管理器。" || true
							release_install_lock
							return 127
						fi
						if [ "$ALLOW_UNTRUSTED" = "true" ]; then
							log_line "[Runner警告] 已启用 --allow-untrusted，将在后台自升级中跳过 APK 签名校验！" || true
							_su_cmd="apk add --allow-untrusted"
						else
							_su_cmd="apk add"
						fi
					else
						if ! command -v opkg >/dev/null 2>&1; then
							rm -rf "$_su_dir" 2>/dev/null || true
							log_line "[Runner错误] 当前系统不支持 opkg 包管理器。" || true
							release_install_lock
							return 127
						fi
						_su_cmd="opkg install"
					fi
					_su_script="$_su_dir/run.sh"
					cat > "$_su_script" <<'EOF_SELFUPG'
#!/bin/sh
_dir="/tmp/luci-runner-selfupgrade"
_log="/tmp/luci-runner-selfupgrade.log"
_pkg="$1"
_mode="$2"
_untrusted="$3"
trap 'rm -rf "$_dir" 2>/dev/null || true' EXIT
sleep 2
{
	echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SelfUpgrade] 开始后台自升级：$_pkg"
	if [ "$_mode" = "install_apk" ]; then
		if [ "$_untrusted" = "true" ]; then
			apk add --allow-untrusted "$_pkg"
		else
			apk add "$_pkg"
		fi
	else
		opkg install "$_pkg"
	fi
	_rc=$?
	echo "[$(date '+%Y-%m-%d %H:%M:%S')] [SelfUpgrade] 后台自升级结束（退出代码：$_rc）"
	exit "$_rc"
} > "$_log" 2>&1
EOF_SELFUPG
					chmod 0700 "$_su_script" || {
						rm -rf "$_su_dir" 2>/dev/null || true
						release_install_lock
						return 1
					}
					if command -v setsid >/dev/null 2>&1; then
						setsid sh "$_su_script" "$_su_pkg" "$ACTION" "$ALLOW_UNTRUSTED" </dev/null >/dev/null 2>&1 &
					else
						nohup sh "$_su_script" "$_su_pkg" "$ACTION" "$ALLOW_UNTRUSTED" </dev/null >/dev/null 2>&1 &
					fi
					log_line "[Runner] 已启动后台独立自升级任务（命令：$_su_cmd $_su_pkg）。" || true
					log_line "[Runner] 升级日志将写入：$_su_log" || true
					log_line "[Runner提示] 请等待约 20～30 秒后手动刷新页面查看新版本。" || true
					release_install_lock
					return 0
					;;
			esac

			if [ "$ACTION" = "install_apk" ]; then
				if ! command -v apk >/dev/null 2>&1; then
					log_line "[Runner错误] 当前系统不支持 apk 包管理器。" || true
					release_install_lock
					return 127
				fi
				if [ "$ALLOW_UNTRUSTED" = "true" ]; then
					log_line "[Runner警告] 已启用 --allow-untrusted，将跳过 APK 签名校验！" || true
					log_line "[Runner] 执行命令：apk add --allow-untrusted $TARGET_FILE" || true
					run_logged_cmd apk add --allow-untrusted "$TARGET_FILE"
				else
					log_line "[Runner] 执行命令：apk add $TARGET_FILE" || true
					run_logged_cmd apk add "$TARGET_FILE"
				fi
				RC=$?
			else
				if ! command -v opkg >/dev/null 2>&1; then
					log_line "[Runner错误] 当前系统不支持 opkg 包管理器。" || true
					release_install_lock
					return 127
				fi
				log_line "[Runner] 执行命令：opkg install $TARGET_FILE" || true
				run_logged_cmd opkg install "$TARGET_FILE"
				RC=$?
			fi

			release_install_lock
			if [ "$RC" -ne 0 ]; then
				diagnose_pkg_error
			fi
			return "$RC"
			;;

		run_sh|run_run)
			write_meta_locked "running" -1 "$START_TS" 0 "正在执行脚本..." 0 || {
				TERMINATED=1
				return 143
			}
			log_line "[Runner] 开始执行脚本：$TARGET_NAME ($ACTION)" || true

			if ! verify_upload_target_file; then
				log_line "[Runner错误] 目标脚本路径校验、符号链接或 SHA-256 校验失败：$TARGET_NAME" || true
				return 2
			fi

			tmp_kb=$(check_free_space_kb "$RUNNER_ROOT")
			if [ "$tmp_kb" -lt 0 ] 2>/dev/null || [ "$tmp_kb" -lt "$MIN_FREE_KB" ] 2>/dev/null; then
				log_line "[Runner错误] /tmp 可用空间不足或无法确认（${tmp_kb} KB），已终止执行。" || true
				return 28
			fi

			is_safe_real_dir "$RUNNER_ROOT/work" || {
				if [ -L "$RUNNER_ROOT/work" ] || { [ -e "$RUNNER_ROOT/work" ] && [ ! -d "$RUNNER_ROOT/work" ]; }; then
					log_line "[Runner错误] work 根目录异常或为符号链接。" || true
					return 1
				fi
				mkdir -p "$RUNNER_ROOT/work" && chmod 0700 "$RUNNER_ROOT/work" || return 1
			}
			if [ -L "$WORK_DIR" ]; then
				log_line "[Runner错误] 工作目录异常为符号链接。" || true
				return 1
			fi
			mkdir -p "$WORK_DIR" && chmod 0700 "$WORK_DIR" && [ ! -L "$WORK_DIR" ] && mkdir -p "$WORK_DIR/.worker.lock" && printf '%s\n' "$MY_OWNER" > "$WORK_DIR/.worker.lock/owner" || return 1
			RUN_COPY="$WORK_DIR/$(basename "$TARGET_FILE")"
			if ! cp "$TARGET_FILE" "$RUN_COPY" || ! chmod 0700 "$RUN_COPY"; then
				safe_remove_work_dir || true
				return 1
			fi

			set --
			if [ -f "$ARGS_FILE" ]; then
				while IFS= read -r arg_line || [ -n "$arg_line" ]; do
					case "$arg_line" in
						A:*) set -- "$@" "${arg_line#A:}" ;;
						*)   [ -n "$arg_line" ] && set -- "$@" "$arg_line" ;;
					esac
				done < "$ARGS_FILE"
			fi

			log_line "[Runner] 参数数量：$#，工作目录：$WORK_DIR" || true
			if [ "$ACTION" = "run_sh" ]; then
				run_logged_cmd /bin/sh -c "cd \"\$1\" && shift && exec /bin/sh \"\$@\"" _ "$WORK_DIR" "$RUN_COPY" "$@"
				RC=$?
			else
				run_logged_cmd /bin/sh -c "cd \"\$1\" && shift && exec \"\$@\"" _ "$WORK_DIR" "$RUN_COPY" "$@"
				RC=$?
			fi

			safe_remove_work_dir || true
			return "$RC"
			;;

		download_url)
			write_meta_locked "running" -1 "$START_TS" 0 "正在下载远程文件..." 0 || {
				TERMINATED=1
				return 143
			}
			log_line "[Runner] 开始下载任务：$URL" || true

			tmp_kb=$(check_free_space_kb "$RUNNER_ROOT")
			if [ "$tmp_kb" -lt 0 ] 2>/dev/null || [ "$tmp_kb" -lt "$MIN_FREE_KB" ] 2>/dev/null; then
				log_line "[Runner错误] /tmp 可用空间不足或无法确认（${tmp_kb} KB），已终止下载。" || true
				return 28
			fi

			if ! is_safe_real_dir "$RUNNER_ROOT" || ! is_safe_real_dir "$RUNNER_ROOT/uploads"; then
				log_line "[Runner错误] 上传根目录异常或为符号链接。" || true
				return 1
			fi
			DL_DIR="$RUNNER_ROOT/uploads/$UPLOAD_ID"
			if [ -L "$DL_DIR" ]; then
				log_line "[Runner错误] 下载目标目录异常为符号链接。" || true
				return 1
			fi
			mkdir -p "$DL_DIR" && chmod 0700 "$DL_DIR" && [ ! -L "$DL_DIR" ] || return 1
			DL_FILE="$DL_DIR/$TARGET_NAME"
			PROGRESS_FILE="$TASK_DIR/progress.json"

			run_logged_cmd "$SCRIPT_DIR/url-fetch.sh" "$RAW_URL" "$DL_FILE" "$EXPECTED_SHA256" "$PROGRESS_FILE"
			RC=$?
			rm -f "$URL_RAW_FILE" 
			if [ "$RC" -eq 0 ] && [ -s "$DL_FILE" ]; then
				DL_SIZE=$(wc -c < "$DL_FILE" 2>/dev/null | tr -d ' ')
				DL_SHA=$(sha256sum "$DL_FILE" 2>/dev/null | awk '{print $1}')
				if [ -z "$DL_SIZE" ] || [ "$DL_SIZE" -le 0 ] 2>/dev/null || [ -z "$DL_SHA" ]; then
					log_line "[Runner错误] 下载后文件大小或 SHA-256 校验计算失败。" || true
					rm -rf "$DL_DIR"
					return 19
				fi
				EXT=$(printf '%s' "$TARGET_NAME" | awk -F. '{print tolower($NF)}')
				NOW_TS=$(date +%s)
				TMP_UMETA="$DL_DIR/meta.json.tmp.$$"
				if ! {
					cat > "$TMP_UMETA" <<EOF
{
  "upload_id": "$(json_escape "$UPLOAD_ID")",
  "filename": "$(json_escape "$TARGET_NAME")",
  "ext": "$(json_escape "$EXT")",
  "file_path": "$(json_escape "$DL_FILE")",
  "size": $DL_SIZE,
  "sha256": "$(json_escape "$DL_SHA")",
  "source": "url",
  "url": "$(json_escape "$URL")",
  "status": "ready",
  "confirmed": false,
  "created_ts": $NOW_TS
}
EOF
				} || ! chmod 0600 "$TMP_UMETA" || ! mv "$TMP_UMETA" "$DL_DIR/meta.json" || [ ! -s "$DL_DIR/meta.json" ]; then
					log_line "[Runner错误] 保存下载文件元数据失败。" || true
					rm -rf "$DL_DIR"
					return 20
				fi
				log_line "[Runner] 下载已就绪，文件已保存（SHA-256: $DL_SHA）。如需执行脚本请在界面中确认。" || true
			else
				rm -rf "$DL_DIR"
			fi
			return "$RC"
			;;

		*)
			log_line "[Runner错误] 未知的任务类型：$ACTION" || true
			return 22
			;;
	esac
}

run_task_body
FINAL_RC=$?
END_TS=$(date +%s)

if [ "$TERMINATED" -eq 1 ]; then
	on_term 143
fi

if [ "$FINAL_RC" -eq 0 ]; then
	log_line "[Runner] 任务执行成功（退出代码：0）。" || true
	write_meta_locked "success" 0 "$START_TS" "$END_TS" "执行成功" 0 || exit 143
elif [ "$FINAL_RC" -eq 44 ]; then
	log_line "[Runner错误] 任务日志写入或截断失败。" || true
	write_meta_locked "failed" 44 "$START_TS" "$END_TS" "日志写入或截断失败（可能空间不足）" 0 || exit 143
else
	log_line "[Runner] 任务执行失败（退出代码：$FINAL_RC）。" || true
	write_meta_locked "failed" "$FINAL_RC" "$START_TS" "$END_TS" "执行失败（退出代码：$FINAL_RC）" 0 || exit 143
fi

exit "$FINAL_RC"
