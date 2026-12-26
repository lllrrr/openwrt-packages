#!/bin/sh
# Keep the core log under a hard size cap.
#
# The core holds the file open in append mode for its entire lifetime, so the
# rotation has to rewrite the same inode: an mv would leave the process writing
# into an unlinked file and the newly created log would stay empty. tail + cat
# keeps the open descriptor pointing at the live data.
#
# Called from start_service and once an hour from the crontab entry that
# cron-task.sh maintains, because a long-running instance would otherwise grow
# the file inside tmpfs (RAM) without bound.

CORE_LOG="/tmp/log/sing-box.log"
MAX_SIZE=1048576
KEEP_SIZE=524288

[ -f "$CORE_LOG" ] || exit 0

size="$(wc -c < "$CORE_LOG" 2>/dev/null || echo 0)"
[ "${size:-0}" -gt "$MAX_SIZE" ] || exit 0

tmp="/tmp/.sing-box.log.tail"
if ! tail -c "$KEEP_SIZE" "$CORE_LOG" > "$tmp" 2>/dev/null; then
	rm -f "$tmp"
	exit 1
fi
cat "$tmp" > "$CORE_LOG"
rm -f "$tmp"
exit 0
