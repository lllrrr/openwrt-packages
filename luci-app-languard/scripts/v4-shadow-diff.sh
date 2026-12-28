#!/bin/sh
# v4-shadow-diff.sh — Verify zorad --read-only shadow instance (zora.v4) vs v3 Lua (zora.core).
# Usage on router:
#   sh scripts/v4-shadow-diff.sh
# Or via SSH stdin:
#   ssh -p 8622 root@192.168.1.5 'sh -s' < scripts/v4-shadow-diff.sh

set -u

V3_OBJ="${V3_OBJ:-zora.core}"
V4_OBJ="${V4_OBJ:-zora.v4}"
HTTP_HEALTH_URL="${HTTP_HEALTH_URL:-http://127.0.0.1:9530/api/v1/health}"
RSS_BUDGET_KB="${RSS_BUDGET_KB:-12288}"
HWM_BUDGET_KB="${HWM_BUDGET_KB:-18432}"

PASS=0
WARN=0
FAIL=0

WORK=$(mktemp -d /tmp/zora-shadow-diff.XXXXXX 2>/dev/null) || {
	echo "ERROR: failed to create temp directory under /tmp" >&2
	exit 1
}
cleanup() { rm -rf "$WORK" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

ok()   { PASS=$((PASS + 1)); printf '  [PASS] %s\n' "$1"; }
warn() { WARN=$((WARN + 1)); printf '  [WARN] %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  [FAIL] %s\n' "$1"; }
info() { printf '  [INFO] %s\n' "$1"; }

find_proc_pid() {
	_target="$1"
	for _dp in /proc/[0-9]*/cmdline; do
		[ -r "$_dp" ] || continue
		_pid=${_dp#/proc/}
		_pid=${_pid%/cmdline}
		case "$_pid" in ''|*[!0-9]*) continue ;; esac
		[ "$_pid" = "$$" ] && continue
		_arg0=$(tr '\0' '\n' < "$_dp" 2>/dev/null | head -n 1)
		case "$_arg0" in
			"$_target"|*/"$_target")
				echo "$_pid"
				return 0
				;;
		esac
	done
	return 1
}

# Prepare optional Lua JSON comparator (uses OpenWrt built-in luci.jsonc; zero extra deps)
HAS_LUA_JSON=0
if command -v lua >/dev/null 2>&1 && lua -e 'require("luci.jsonc")' < /dev/null >/dev/null 2>&1; then
	HAS_LUA_JSON=1
	cat <<'LUA' > "$WORK/diff.lua"
local jsonc = require("luci.jsonc")

local function read_all(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local s = f:read("*a")
	f:close()
	return s
end

local function is_array(t)
	if type(t) ~= "table" then return false end
	local n = 0
	for k, _ in pairs(t) do
		if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then
			return false
		end
		n = n + 1
	end
	return n == #t
end

local function jtype(v)
	local tv = type(v)
	if tv == "table" then
		if next(v) == nil then return "empty_table" end
		return is_array(v) and "array" or "object"
	end
	return tv
end

local volatile = {
	ts = true, now = true, uptime = true, uptime_s = true,
	generated_at = true, timestamp = true, elapsed_ms = true,
	mem_free_kb = true, mem_avail_kb = true, mem_used_kb = true,
	load1 = true, load5 = true, load15 = true, cpu_pct = true,
	rx_bps = true, tx_bps = true, direct_in_bps = true, direct_out_bps = true,
	proxy_in_bps = true, proxy_out_bps = true, sample_ts = true
}

local mode = arg[1]
if mode == "ebpf" then
	local raw = read_all(arg[2])
	local d = raw and jsonc.parse(raw)
	if type(d) ~= "table" then
		print("PARSE_ERR")
		os.exit(2)
	end
	local att = ""
	if type(d.attached) == "table" then
		local items = {}
		for _, a in ipairs(d.attached) do
			items[#items + 1] = type(a) == "table" and ((a.name or "?") .. ":" .. (a.mode or "?")) or tostring(a)
		end
		att = table.concat(items, ",")
	end
	print(string.format(
		"success=%s active=%s degraded=%s attached=[%s] l2=%s l3=%s dns_sent=%s ip_entries=%s/%s pressure=%s",
		tostring(d.success),
		tostring(d.active),
		tostring(d.degraded_reason or "none"),
		att,
		tostring(d.l2_packets or 0),
		tostring(d.l3_packets or 0),
		tostring(d.dns_events_sent or 0),
		tostring(d.ip_map_entries or 0),
		tostring(d.ip_map_capacity or 0),
		tostring(type(d.memory) == "table" and d.memory.pressure or "unknown")
	))
	os.exit(d.success == true and 0 or 1)
end

local raw3 = read_all(arg[2])
local raw4 = read_all(arg[3])
local d3 = raw3 and jsonc.parse(raw3)
local d4 = raw4 and jsonc.parse(raw4)

if type(d3) ~= "table" then
	print("FAIL:v3_invalid_json")
	os.exit(2)
end
if type(d4) ~= "table" then
	print("FAIL:v4_invalid_json")
	os.exit(2)
end

if d4.success == false or (d3.success == true and d4.success ~= true) then
	print(string.format("FAIL:success_mismatch(v3=%s,v4=%s)", tostring(d3.success), tostring(d4.success)))
	os.exit(2)
end

local only3, only4, tmism, drifts = {}, {}, {}, {}
local keys3, keys4 = {}, {}
for k in pairs(d3) do keys3[#keys3 + 1] = k end
for k in pairs(d4) do keys4[#keys4 + 1] = k end
table.sort(keys3)
table.sort(keys4)

for _, k in ipairs(keys3) do
	if d4[k] == nil then
		only3[#only3 + 1] = k
	else
		local t3, t4 = jtype(d3[k]), jtype(d4[k])
		local compat = (t3 == t4)
			or ((t3 == "empty_table") and (t4 == "array" or t4 == "object"))
			or ((t4 == "empty_table") and (t3 == "array" or t3 == "object"))
		if not compat then
			tmism[#tmism + 1] = string.format("%s(%s!=%s)", k, t3, t4)
		elseif not volatile[k] then
			if t3 == "number" and t4 == "number" then
				local diff = math.abs(d3[k] - d4[k])
				local denom = math.max(1, math.abs(d3[k]), math.abs(d4[k]))
				if diff > 0 and (diff / denom) > 0.05 then
					drifts[#drifts + 1] = string.format("%s:%s->%s", k, tostring(d3[k]), tostring(d4[k]))
				end
			elseif t3 == "boolean" and d3[k] ~= d4[k] then
				drifts[#drifts + 1] = string.format("%s:%s->%s", k, tostring(d3[k]), tostring(d4[k]))
			elseif t3 == "array" or t4 == "array" then
				local l3 = (type(d3[k]) == "table") and #d3[k] or 0
				local l4 = (type(d4[k]) == "table") and #d4[k] or 0
				if l3 ~= l4 then
					drifts[#drifts + 1] = string.format("#%s:%d->%d", k, l3, l4)
				end
			end
		end
	end
end

for _, k in ipairs(keys4) do
	if d3[k] == nil then
		only4[#only4 + 1] = k
	end
end

local parts = {}
if #only3 > 0 then parts[#parts + 1] = "missing_in_v4=[" .. table.concat(only3, ",") .. "]" end
if #only4 > 0 then parts[#parts + 1] = "extra_in_v4=[" .. table.concat(only4, ",") .. "]" end
if #tmism > 0 then parts[#parts + 1] = "type_diff=[" .. table.concat(tmism, ",") .. "]" end
if #drifts > 0 then
	local shown = {}
	for i = 1, math.min(#drifts, 6) do shown[i] = drifts[i] end
	if #drifts > 6 then shown[#shown + 1] = "+" .. tostring(#drifts - 6) .. "_more" end
	parts[#parts + 1] = "drift=[" .. table.concat(shown, ", ") .. "]"
end

if #only3 > 0 or #tmism > 0 then
	print("WARN:" .. table.concat(parts, " "))
	os.exit(1)
elseif #parts > 0 then
	print("OK_DRIFT:" .. table.concat(parts, " "))
	os.exit(0)
else
	print("OK:exact_schema_parity")
	os.exit(0)
end
LUA
fi

printf '====================================================================\n'
printf ' Zora v4 Shadow Verification (%s vs %s)\n' "$V3_OBJ" "$V4_OBJ"
printf '====================================================================\n'

# ----------------------------------------------------------------------------
# 1. Process, --read-only flag & M4 Memory Budget Check
# ----------------------------------------------------------------------------
printf '\n[1/5] Process & Memory Budget (VmRSS <= %s kB, VmHWM <= %s kB)\n' "$RSS_BUDGET_KB" "$HWM_BUDGET_KB"
ZORAD_PID=$(find_proc_pid zorad || true)
ZORAD_CMD=""
if [ -z "$ZORAD_PID" ]; then
	fail "zorad process is not running"
else
	ok "zorad is running (PID $ZORAD_PID)"
	ZORAD_CMD=$(tr '\0' ' ' < "/proc/$ZORAD_PID/cmdline" 2>/dev/null || true)
	case " $ZORAD_CMD " in
		*" --read-only "*)
			ok "zorad cmdline includes --read-only"
			;;
		*)
			warn "zorad cmdline does not show --read-only: $ZORAD_CMD"
			;;
	esac

	RSS_KB=$(awk '/^VmRSS:/ {print $2}' "/proc/$ZORAD_PID/status" 2>/dev/null || echo 0)
	HWM_KB=$(awk '/^VmHWM:/ {print $2}' "/proc/$ZORAD_PID/status" 2>/dev/null || echo 0)
	THREADS=$(awk '/^Threads:/ {print $2}' "/proc/$ZORAD_PID/status" 2>/dev/null || echo 0)
	case "$RSS_KB" in ''|*[!0-9]*) RSS_KB=0 ;; esac
	case "$HWM_KB" in ''|*[!0-9]*) HWM_KB=0 ;; esac

	info "VmRSS=${RSS_KB} kB, VmHWM=${HWM_KB} kB, Threads=${THREADS}"
	if [ "$RSS_KB" -gt 0 ] && [ "$RSS_KB" -le "$RSS_BUDGET_KB" ]; then
		ok "VmRSS ${RSS_KB} kB <= ${RSS_BUDGET_KB} kB budget"
	else
		fail "VmRSS ${RSS_KB} kB exceeds ${RSS_BUDGET_KB} kB budget (or unreadable)"
	fi
	if [ "$HWM_KB" -gt 0 ] && [ "$HWM_KB" -le "$HWM_BUDGET_KB" ]; then
		ok "VmHWM ${HWM_KB} kB <= ${HWM_BUDGET_KB} kB budget"
	else
		fail "VmHWM ${HWM_KB} kB exceeds ${HWM_BUDGET_KB} kB budget (or unreadable)"
	fi
fi

# ----------------------------------------------------------------------------
# 2. eBPF Telemetry & honk Coexistence Check
# ----------------------------------------------------------------------------
printf '\n[2/5] eBPF Telemetry (%s ebpfstats) & honk Coexistence\n' "$V4_OBJ"
EBPF_OUT="$WORK/ebpfstats.json"
if ubus call "$V4_OBJ" ebpfstats '{}' < /dev/null > "$EBPF_OUT" 2>"$WORK/ebpf.err"; then
	if [ "$HAS_LUA_JSON" = "1" ]; then
		_esum=$(lua "$WORK/diff.lua" ebpf "$EBPF_OUT" < /dev/null 2>&1)
		_erc=$?
		if [ "$_erc" -eq 0 ]; then
			ok "ebpfstats: $_esum"
		else
			fail "ebpfstats returned non-success: $_esum"
		fi
	elif grep -q '"success"[[:space:]]*:[[:space:]]*true' "$EBPF_OUT"; then
		_act=$(sed -n 's/.*"active"[[:space:]]*:[[:space:]]*\([a-z]*\).*/\1/p' "$EBPF_OUT" | head -n 1)
		ok "ebpfstats succeeded (active=${_act:-unknown})"
	else
		fail "ebpfstats did not report success: true"
	fi
else
	fail "ubus call $V4_OBJ ebpfstats failed: $(tr '\n' ' ' < "$WORK/ebpf.err")"
fi

HONK_PID=$(find_proc_pid honk-core || find_proc_pid honk || true)
if [ -n "$HONK_PID" ]; then
	ok "honk is still running (PID $HONK_PID) alongside zorad eBPF"
elif [ -x /etc/init.d/honk ] || [ -f /etc/honk/config.dae ]; then
	fail "honk is configured on this router but process is NOT running!"
else
	info "honk not installed on this host (skipped coexistence check)"
fi

# ----------------------------------------------------------------------------
# 3. Read-Only RPC Parity Diff (zora.core vs zora.v4)
# ----------------------------------------------------------------------------
printf '\n[3/5] Read-Only RPC Parity (%s vs %s)\n' "$V3_OBJ" "$V4_OBJ"

if ! ubus list "$V3_OBJ" < /dev/null >/dev/null 2>&1; then
	fail "ubus object '$V3_OBJ' is not registered"
fi
if ! ubus list "$V4_OBJ" < /dev/null >/dev/null 2>&1; then
	fail "ubus object '$V4_OBJ' is not registered"
fi

RPCS="capabilities syshealth dashboard ingressradar trafficlive liveflows proxymap devicetimeline dnsradar prefsget iplist feedlist applist qoslist"
for rpc in $RPCS; do
	_payload='{}'
	[ "$rpc" = "trafficlive" ] && _payload='{"range":"today"}'
	_f3="$WORK/v3_${rpc}.json"
	_f4="$WORK/v4_${rpc}.json"
	_e3="$WORK/v3_${rpc}.err"
	_e4="$WORK/v4_${rpc}.err"

	_rc3=0
	ubus call "$V3_OBJ" "$rpc" "$_payload" < /dev/null > "$_f3" 2>"$_e3" || _rc3=$?
	_rc4=0
	ubus call "$V4_OBJ" "$rpc" "$_payload" < /dev/null > "$_f4" 2>"$_e4" || _rc4=$?

	if [ "$_rc4" -ne 0 ]; then
		fail "$rpc: $V4_OBJ call failed (rc=$_rc4: $(tr '\n' ' ' < "$_e4"))"
		continue
	fi
	if [ "$_rc3" -ne 0 ]; then
		warn "$rpc: $V3_OBJ call failed (rc=$_rc3), $V4_OBJ succeeded"
		continue
	fi

	if [ "$HAS_LUA_JSON" = "1" ]; then
		_res=$(lua "$WORK/diff.lua" diff "$_f3" "$_f4" < /dev/null 2>&1)
		_drc=$?
		case "$_drc" in
			0)
				ok "$rpc: $_res"
				;;
			1)
				warn "$rpc: $_res"
				;;
			*)
				fail "$rpc: $_res"
				;;
		esac
	elif command -v jq >/dev/null 2>&1; then
		_s4=$(jq -r '.success // "null"' "$_f4" < /dev/null 2>/dev/null || echo "err")
		_k3=$(jq -c 'keys | sort' "$_f3" < /dev/null 2>/dev/null || echo "err")
		_k4=$(jq -c 'keys | sort' "$_f4" < /dev/null 2>/dev/null || echo "err")
		if [ "$_s4" = "false" ] || [ "$_k4" = "err" ]; then
			fail "$rpc: invalid response or success=false on $V4_OBJ"
		elif [ "$_k3" = "$_k4" ]; then
			ok "$rpc: keys match (jq)"
		else
			warn "$rpc: key diff v3=$_k3 vs v4=$_k4"
		fi
	else
		if grep -q '"success"[[:space:]]*:[[:space:]]*false' "$_f4"; then
			fail "$rpc: $V4_OBJ returned success=false"
		elif [ -s "$_f4" ]; then
			ok "$rpc: non-empty JSON response (install lua or jq for deep key diff)"
		else
			fail "$rpc: empty response from $V4_OBJ"
		fi
	fi
done

# ----------------------------------------------------------------------------
# 4. External HTTP Health Endpoint Check
# ----------------------------------------------------------------------------
printf '\n[4/5] HTTP API Health (%s)\n' "$HTTP_HEALTH_URL"
case " $ZORAD_CMD " in
	*" --no-http "*)
		info "HTTP transport disabled (--no-http); skipping health check"
		;;
	*)
		_hbody=""
		if command -v curl >/dev/null 2>&1; then
			_hbody=$(curl -fsS --connect-timeout 3 --max-time 5 "$HTTP_HEALTH_URL" < /dev/null 2>"$WORK/http.err" || true)
		elif command -v wget >/dev/null 2>&1; then
			_hbody=$(wget -q -T 5 -O - "$HTTP_HEALTH_URL" < /dev/null 2>"$WORK/http.err" || true)
		else
			warn "neither curl nor wget available to probe $HTTP_HEALTH_URL"
		fi
		if [ -n "$_hbody" ]; then
			if printf '%s' "$_hbody" | grep -q '"ok"[[:space:]]*:[[:space:]]*true' \
				&& printf '%s' "$_hbody" | grep -q '"service"[[:space:]]*:[[:space:]]*"zorad"'; then
				ok "HTTP health OK: $_hbody"
			else
				fail "HTTP health unexpected body: $_hbody"
			fi
		elif command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1; then
			fail "HTTP health probe failed: $(tr '\n' ' ' < "$WORK/http.err")"
		fi
		;;
esac

# ----------------------------------------------------------------------------
# 5. --read-only Write Guard Verification
# ----------------------------------------------------------------------------
printf '\n[5/5] Read-Only Write Guard Verification (%s)\n' "$V4_OBJ"
for wrpc in ipadd prefsset rename; do
	_werr="$WORK/write_${wrpc}.err"
	_wout="$WORK/write_${wrpc}.out"
	_wrc=0
	ubus call "$V4_OBJ" "$wrpc" '{}' < /dev/null > "$_wout" 2>"$_werr" || _wrc=$?
	_emsg=$(tr '\n' ' ' < "$_werr")
	if [ "$_wrc" -ne 0 ] && printf '%s' "$_emsg" | grep -qi 'permission denied'; then
		ok "$wrpc rejected with Permission denied (rc=$_wrc)"
	elif [ "$_wrc" -ne 0 ]; then
		warn "$wrpc rejected (rc=$_wrc) but stderr was: $_emsg"
	else
		fail "$wrpc SUCCEEDED in --read-only mode! (output: $(head -c 160 "$_wout"))"
	fi
done

# ----------------------------------------------------------------------------
# Summary
# ----------------------------------------------------------------------------
printf '\n====================================================================\n'
printf ' Summary: PASS=%d  WARN=%d  FAIL=%d\n' "$PASS" "$WARN" "$FAIL"
printf '====================================================================\n'
[ "$FAIL" -eq 0 ]
