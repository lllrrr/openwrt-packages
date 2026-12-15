#!/bin/sh
# SPDX-License-Identifier: MIT
# M0 heartbeat collector. The M1 collector will replace the payload with
# CPU, memory, disk and process samples while keeping this file's contract.

LIVE_DIR=/tmp/statedata
LIVE_FILE="$LIVE_DIR/live.json"

mkdir -p "$LIVE_DIR" || exit 1

interval=$(uci -q get statedata.main.realtime_interval)
case "$interval" in
	''|*[!0-9]*) interval=2 ;;
esac
[ "$interval" -ge 1 ] && [ "$interval" -le 10 ] || interval=2

while :; do
	ts=$(date +%s)
	tmp="$LIVE_DIR/.live.json.$$"
	printf '{"ts":%s,"source":"statedata-collector","version":"0.1.0"}\n' "$ts" > "$tmp" || exit 1
	mv -f "$tmp" "$LIVE_FILE" || exit 1
	sleep "$interval"
done
