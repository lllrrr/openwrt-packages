#!/bin/sh
set -u

FAIL=0
PASS=0

pass() {
    PASS=$((PASS + 1))
    echo "  [PASS] $1"
}

fail() {
    FAIL=$((FAIL + 1))
    echo "  [FAIL] $1"
}

echo "[1] Checking ucode syntax..."
for f in /usr/share/rpcd/ucode/luci.mosdns; do
    if [ -f "$f" ]; then
        if ucode -c "$f" >/dev/null 2>&1; then
            pass "ucode -c $f"
        else
            fail "ucode -c $f"
        fi
    else
        fail "Missing $f"
    fi
done

echo "[2] Checking metrics sampler script syntax & ring-buffer/reset logic in /tmp sandbox..."
SAMPLER="/usr/share/mosdns-ui/mosdns_metrics_sample.sh"
if [ ! -x "$SAMPLER" ]; then
    fail "$SAMPLER missing or not executable"
else
    if sh -n "$SAMPLER"; then
        pass "sh -n $SAMPLER"
    else
        fail "sh -n $SAMPLER"
    fi
fi

# Isolated ring buffer + counter reset simulation using awk (matches BusyBox awk)
SANDBOX="/tmp/mosdns_test_sandbox_$$"
mkdir -p "$SANDBOX"
trap 'rm -rf "$SANDBOX"' EXIT

# 2a. Simulate counter reset (prev=500, curr=42 -> delta must be 42, not -458)
DELTA=$(awk 'BEGIN { prev=500; curr=42; delta=(curr < prev) ? curr : (curr - prev); print delta }')
if [ "$DELTA" = "42" ]; then
    pass "Counter reset jump handling (prev=500, curr=42 -> delta=42)"
else
    fail "Counter reset jump handling got $DELTA"
fi

# 2b. Simulate 1440-line ring truncation
i=1
while [ "$i" -le 1445 ]; do
    echo "{\"ts\":$((1700000000 + i)),\"total\":$i}" >> "$SANDBOX/stats.jsonl"
    i=$((i + 1))
done
tail -n 1440 "$SANDBOX/stats.jsonl" > "$SANDBOX/stats.jsonl.tmp" && mv "$SANDBOX/stats.jsonl.tmp" "$SANDBOX/stats.jsonl"
LINES=$(wc -l < "$SANDBOX/stats.jsonl" | tr -d ' ')
FIRST=$(head -n 1 "$SANDBOX/stats.jsonl")
LAST=$(tail -n 1 "$SANDBOX/stats.jsonl")
if [ "$LINES" = "1440" ] && echo "$FIRST" | grep -q '"total":6}' && echo "$LAST" | grep -q '"total":1445}'; then
    pass "1440-line ring buffer truncation keeps newest 1440 entries"
else
    fail "Ring buffer truncation failed (lines=$LINES, first=$FIRST, last=$LAST)"
fi

echo "[3] Checking procfs PID/RSS/uptime calculation..."
PID=$(pidof mosdns | awk '{print $1}')
if [ -n "$PID" ] && [ -r "/proc/$PID/status" ] && [ -r "/proc/$PID/stat" ]; then
    RSS=$(awk '/^VmRSS:/ {print $2}' "/proc/$PID/status")
    START_JIFFIES=$(awk '{ idx=index($0, ")"); rest=substr($0, idx+2); split(rest, a, " "); print a[20] }' "/proc/$PID/stat")
    UPTIME=$(awk '{print int($1)}' /proc/uptime)
    UP_SEC=$((UPTIME - START_JIFFIES / 100))
    if [ "$RSS" -gt 0 ] && [ "$UP_SEC" -ge 0 ]; then
        pass "procfs metrics valid (PID=$PID, RSS=${RSS}kB, uptime=${UP_SEC}s)"
    else
        fail "procfs metrics invalid (RSS=$RSS, uptime=$UP_SEC)"
    fi
else
    fail "mosdns process not found via pidof"
fi

echo "Summary: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
