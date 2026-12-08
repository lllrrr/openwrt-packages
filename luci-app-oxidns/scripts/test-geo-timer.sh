#!/bin/sh
# Behaviour checks for the daily geo updater.
#
# The timer only decides *when* to ask rpcd for the newest geo release; rpcd
# owns the download and the atomic swap (geo data has no digest check). Two
# properties matter and both are easy to get wrong:
#
#   1. `ubus call` exits 0 as soon as the call reaches the method, even when
#      the method answers {"ok":false}. A timer that trusts the exit code
#      would mark a refused day as done and never retry until tomorrow.
#   2. A successful request must be recorded, so the 03:00 window does not
#      fire again on the next minute.
#
# These checks run the real timer for exactly one loop iteration with mocked
# date/ubus/logger, observing the state file and the ubus calls rather than
# just grepping the source.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
TIMER="$REPO_DIR/root/usr/libexec/oxidns-geo-timer"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/nf-geo-timer.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

BIN="$TMP/bin"
STATE="$TMP/state"
MARKER="$STATE/geo-update.state"
mkdir -p "$BIN" "$STATE"

fail() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}

printf '== shell syntax ==\n'
sh -n "$TIMER"
printf 'oxidns-geo-timer syntax OK\n'

printf '== the init script starts the updater ==\n'
grep -q 'oxidns-geo-timer' "$REPO_DIR/root/etc/init.d/oxidns" || \
	fail 'the init script must start the daily geo updater'
printf 'init script wiring present\n'

# Stop the loop after one pass. The timer deliberately sleeps 60s between
# iterations; replacing that with exit 0 keeps all of the decision logic.
sed 's/^\([[:space:]]*\)sleep 60$/\1exit 0/' "$TIMER" > "$TMP/timer"
grep -q '^[[:space:]]*exit 0$' "$TMP/timer" || fail 'could not stop the timer loop'

cat > "$BIN/date" <<'EOF'
#!/bin/sh
case "$1" in
	+%Y-%m-%d) printf '%s\n' "${OXIDNS_TEST_DAY:-2026-12-08}" ;;
	+%H) printf '%s\n' "${OXIDNS_TEST_HOUR:-03}" ;;
	+%M) printf '%s\n' "${OXIDNS_TEST_MINUTE:-05}" ;;
	*) exit 1 ;;
esac
EOF
cat > "$BIN/ubus" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$OXIDNS_TEST_CALLS"
cat "$OXIDNS_TEST_RESPONSE"
exit "${OXIDNS_TEST_UBUS_RC:-0}"
EOF
cat > "$BIN/logger" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$BIN/date" "$BIN/ubus" "$BIN/logger"

run_timer() {
	: > "$TMP/calls"
	OXIDNS_GEO_TIMER_DIR="$STATE" \
	OXIDNS_TEST_CALLS="$TMP/calls" \
	OXIDNS_TEST_RESPONSE="$TMP/response" \
	OXIDNS_TEST_UBUS_RC="${OXIDNS_TEST_UBUS_RC:-0}" \
	OXIDNS_TEST_HOUR="${OXIDNS_TEST_HOUR:-03}" \
	OXIDNS_TEST_DAY="${OXIDNS_TEST_DAY:-2026-12-08}" \
	PATH="$BIN:$PATH" \
	sh "$TMP/timer" >/dev/null 2>&1
}

count_calls() {
	wc -l < "$TMP/calls" | tr -d ' '
}

printf '== a refused update is not recorded as done ==\n'
printf '{"ok":false,"code":"geo_download_busy","message":"busy"}\n' > "$TMP/response"
rm -f "$MARKER"
run_timer
[ "$(count_calls)" = 1 ] || fail 'the timer must call geo_download inside the 03:00 window'
grep -q 'geo_download' "$TMP/calls" || fail 'the timer must call the geo_download method'
[ ! -e "$MARKER" ] || fail 'a refused update must not write the daily marker'
printf 'refusal leaves the day unmarked\n'

printf '== stray ok:true text in an error is still a failure ==\n'
# ubus can emit plain diagnostic text on stderr; a substring check for
# "ok":true would accept this and mark a failed day as done.
printf 'ubus: call failed, expected "ok":true but got {"ok":false}\n' > "$TMP/response"
rm -f "$MARKER"
run_timer
[ "$(count_calls)" = 1 ] || fail 'the timer must still call geo_download'
[ ! -e "$MARKER" ] || fail 'diagnostic text must not be mistaken for success'
printf 'diagnostic text rejected\n'

printf '== an accepted update is recorded ==\n'
printf '{"ok":true,"started":true,"running":true}\n' > "$TMP/response"
run_timer
[ "$(count_calls)" = 1 ] || fail 'the accepted update must call geo_download once'
[ "$(cat "$MARKER")" = '2026-12-08' ] || fail 'the accepted update must write today to the marker'
printf 'acceptance writes the daily marker\n'

printf '== the update runs at most once per day ==\n'
run_timer
[ "$(count_calls)" = 0 ] || fail 'the marker must suppress a second update on the same day'
printf 'daily marker suppresses repeats\n'

printf '== outside the window nothing is requested ==\n'
OXIDNS_TEST_HOUR=04 run_timer
[ "$(count_calls)" = 0 ] || fail 'the timer must stay idle outside the configured hour'
printf 'window respected\n'

printf 'ALL GEO TIMER CHECKS PASSED\n'
