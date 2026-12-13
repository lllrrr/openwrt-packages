#!/bin/sh

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "${SCRIPT_DIR}/common.sh"
# shellcheck disable=SC1091
. "${SCRIPT_DIR}/sources.sh"
# shellcheck disable=SC1091
. "${SCRIPT_DIR}/probe.sh"
# shellcheck disable=SC1091
. "${SCRIPT_DIR}/gh_sync.sh"

MODE="${1:-full}"

cfip_init_dirs
cfip_reconcile_stale_state

if ! cfip_acquire_lock; then
	cfip_log WARN "Another cfip task is already running; skipping"
	exit 0
fi

rm -f "${CFIP_RUN_DIR}/stop_requested"

OUTPUT_FILE="$(cfip_uci_get output_file '/etc/cfip/best_ips.txt')"
mkdir -p "$(dirname "$OUTPUT_FILE")"

PREV_LAST_RUN="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_run' 2>/dev/null || echo '')"
PREV_COUNT="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_count' 2>/dev/null || echo '0')"
PREV_SYNC_STATUS="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_status' 2>/dev/null || echo 'never')"
PREV_SYNC_TIME="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_time' 2>/dev/null || echo '')"
STATE_FINALIZED=0

# shellcheck disable=SC2329
cfip_cleanup_run() {
	cfip_direct_leave
	if [ "$STATE_FINALIZED" -eq 0 ]; then
		if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
			cfip_write_state 0 "idle" "$PREV_LAST_RUN" "$PREV_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" "Stopped by user"
		else
			cfip_write_state 0 "idle" "$PREV_LAST_RUN" "$PREV_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" "Task interrupted"
		fi
	fi
	rm -f "${CFIP_RUN_DIR}/stop_requested"
	cfip_release_lock "$$"
}
trap cfip_cleanup_run EXIT INT TERM

if [ "$MODE" = "sync_only" ]; then
	cfip_write_state 1 "syncing" "$PREV_LAST_RUN" "$PREV_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" ""
	cfip_log INFO "Starting manual GitHub sync of $OUTPUT_FILE"
	if cfip_sync_github "$OUTPUT_FILE" 1; then
		SYNC_RC=0
		SYNC_STATUS="success"
		SYNC_TIME="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
		LAST_ERR=""
	else
		SYNC_RC=$?
		if [ "$SYNC_RC" -eq 2 ]; then
			SYNC_STATUS="unchanged"
			SYNC_TIME="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
			LAST_ERR=""
		else
			SYNC_STATUS="failed"
			SYNC_TIME="$PREV_SYNC_TIME"
			LAST_ERR="GitHub sync failed; check log"
		fi
	fi
	cfip_write_state 0 "idle" "$PREV_LAST_RUN" "$PREV_COUNT" "$SYNC_STATUS" "$SYNC_TIME" "$LAST_ERR"
	STATE_FINALIZED=1
	exit 0
fi

ENABLED="$(cfip_uci_get enabled '1')"
if [ "$ENABLED" != "1" ] && [ "$MODE" != "force" ]; then
	cfip_log INFO "cfip is disabled in UCI; exiting"
	STATE_FINALIZED=1
	exit 0
fi

if [ "$MODE" = "full" ]; then
	cfip_log INFO "Starting scheduled cfip optimization run"
fi

cfip_write_state 1 "collecting_sources" "$PREV_LAST_RUN" "$PREV_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" ""

SRC_FILE="${CFIP_RUN_DIR}/sources.$$.txt"
TMP_OUT="${CFIP_RUN_DIR}/best_ips.$$.tmp"
TMP_JSON="${CFIP_RUN_DIR}/results.$$.tmp.json"

if ! cfip_collect_sources "$SRC_FILE"; then
	cfip_log ERROR "No IP sources available; aborting"
	cfip_write_state 0 "idle" "$PREV_LAST_RUN" "$PREV_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" "No IP sources available"
	STATE_FINALIZED=1
	rm -f "$SRC_FILE"
	exit 1
fi

if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
	rm -f "$SRC_FILE"
	exit 0
fi

cfip_write_state 1 "probing" "$PREV_LAST_RUN" "$PREV_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" ""

if ! cfip_run_probe "$SRC_FILE" "$TMP_OUT" "$TMP_JSON"; then
	if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		rm -f "$SRC_FILE" "$TMP_OUT" "$TMP_JSON"
		exit 0
	fi
	cfip_log ERROR "Circuit breaker triggered: 0 valid IPs found. Keeping existing $OUTPUT_FILE and skipping GitHub sync"
	cfip_write_state 0 "idle" "$PREV_LAST_RUN" "$PREV_COUNT" "skipped_empty" "$PREV_SYNC_TIME" "0 valid IPs found; previous list preserved"
	STATE_FINALIZED=1
	rm -f "$SRC_FILE" "$TMP_OUT" "$TMP_JSON"
	exit 1
fi

rm -f "$SRC_FILE"

if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
	rm -f "$TMP_OUT" "$TMP_JSON"
	exit 0
fi

NEW_COUNT="$(jsonfilter -i "$TMP_JSON" -e '@.count' 2>/dev/null || echo '0')"
case "$NEW_COUNT" in ''|*[!0-9]*) NEW_COUNT=0 ;; esac
if [ "$NEW_COUNT" -le 0 ] || [ ! -s "$TMP_OUT" ]; then
	cfip_log ERROR "Circuit breaker triggered: invalid output count ($NEW_COUNT)"
	cfip_write_state 0 "idle" "$PREV_LAST_RUN" "$PREV_COUNT" "skipped_empty" "$PREV_SYNC_TIME" "Invalid output count"
	STATE_FINALIZED=1
	rm -f "$TMP_OUT" "$TMP_JSON"
	exit 1
fi

mv "$TMP_OUT" "$OUTPUT_FILE"
mv "$TMP_JSON" "$CFIP_RESULTS_FILE"
NOW_TS="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
cfip_log INFO "Updated $OUTPUT_FILE with $NEW_COUNT best IPs"

cfip_write_state 1 "syncing" "$NOW_TS" "$NEW_COUNT" "$PREV_SYNC_STATUS" "$PREV_SYNC_TIME" ""

GH_ENABLED="$(cfip_uci_get github_enabled '0')"
SYNC_STATUS="$PREV_SYNC_STATUS"
SYNC_TIME="$PREV_SYNC_TIME"
LAST_ERR=""

if [ "$GH_ENABLED" = "1" ]; then
	cfip_sync_github "$OUTPUT_FILE" 0
	SYNC_RC=$?
	if [ "$SYNC_RC" -eq 0 ]; then
		SYNC_STATUS="success"
		SYNC_TIME="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
	elif [ "$SYNC_RC" -eq 2 ]; then
		SYNC_STATUS="unchanged"
		SYNC_TIME="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
	else
		SYNC_STATUS="failed"
		LAST_ERR="GitHub upload failed; see log"
	fi
else
	SYNC_STATUS="disabled"
fi

cfip_write_state 0 "idle" "$NOW_TS" "$NEW_COUNT" "$SYNC_STATUS" "$SYNC_TIME" "$LAST_ERR"
STATE_FINALIZED=1
exit 0
