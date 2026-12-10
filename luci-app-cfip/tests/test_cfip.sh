#!/bin/sh
set -eu

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP_TEST_DIR="/tmp/cfip_test.$$"
mkdir -p "$TMP_TEST_DIR/bin" "$TMP_TEST_DIR/run" "$TMP_TEST_DIR/etc"

cleanup() {
	rm -rf "$TMP_TEST_DIR"
}
trap cleanup EXIT INT TERM

# Create lightweight OpenWrt UCI/jshn/jsonfilter mocks for host CI testing
cat > "$TMP_TEST_DIR/bin/uci" <<'EOF'
#!/bin/sh
# Minimal mock reading/writing key=value file at $MOCK_UCI_FILE (supports escaped \n for multiline values)
[ "${1:-}" = "-q" ] && shift
cmd="${1:-}"; shift || true
arg="${1:-}"; shift || true
if [ "$cmd" = "get" ] && [ -f "${MOCK_UCI_FILE:-}" ]; then
	key="${arg#cfip.main.}"
	awk -F'=' -v k="$key" '$1 == k {
		v = substr($0, length(k) + 2)
		gsub(/\\n/, "\n", v)
		print v
	}' "$MOCK_UCI_FILE"
elif [ "$cmd" = "set" ] && [ -n "${MOCK_UCI_FILE:-}" ]; then
	key="${arg%%=*}"
	val="${arg#*=}"
	key="${key#cfip.main.}"
	esc="$(printf '%s' "$val" | awk '{ gsub(/\r/,""); printf "%s%s", (NR>1?"\\n":""), $0 }')"
	tmp="${MOCK_UCI_FILE}.tmp.$$"
	touch "$MOCK_UCI_FILE"
	awk -F'=' -v k="$key" '$1 != k' "$MOCK_UCI_FILE" > "$tmp"
	printf '%s=%s\n' "$key" "$esc" >> "$tmp"
	mv "$tmp" "$MOCK_UCI_FILE"
elif [ "$cmd" = "commit" ]; then
	exit 0
fi
EOF
chmod +x "$TMP_TEST_DIR/bin/uci"

cat > "$TMP_TEST_DIR/bin/jsonfilter" <<'EOF'
#!/bin/sh
# Minimal jsonfilter mock using node for host test runner
file=""
expr=""
while [ $# -gt 0 ]; do
	case "$1" in
		-i) file="$2"; shift 2 ;;
		-e) expr="$2"; shift 2 ;;
		*) shift ;;
	esac
done
node -e '
const fs = require("fs");
const raw = process.argv[1] ? fs.readFileSync(process.argv[1], "utf8") : fs.readFileSync(0, "utf8");
const obj = JSON.parse(raw);
const path = process.argv[2].replace(/^@\./, "").split(".");
let cur = obj;
for (const p of path) { if (cur && p in cur) cur = cur[p]; else process.exit(1); }
if (typeof cur === "object") console.log(JSON.stringify(cur));
else console.log(String(cur));
' "$file" "$expr"
EOF
chmod +x "$TMP_TEST_DIR/bin/jsonfilter"

mkdir -p "$TMP_TEST_DIR/libubox"
cat > "$TMP_TEST_DIR/libubox/jshn.sh" <<'EOF'
_JSHN_FILE=""
json_init() {
	_JSHN_FILE="/tmp/jshn_mock.$$.js"
	echo "const root = {}; const stack = [root];" > "$_JSHN_FILE"
}
json_add_string() {
	node -e 'console.log("stack[stack.length-1]["+JSON.stringify(process.argv[1])+"]="+JSON.stringify(process.argv[2])+";")' "$1" "$2" >> "$_JSHN_FILE"
}
json_add_int() {
	node -e 'console.log("stack[stack.length-1]["+JSON.stringify(process.argv[1])+"]="+Number(process.argv[2])+";")' "$1" "$2" >> "$_JSHN_FILE"
}
json_add_boolean() {
	node -e 'console.log("stack[stack.length-1]["+JSON.stringify(process.argv[1])+"]="+(process.argv[2]==="1"?"true":"false")+";")' "$1" "$2" >> "$_JSHN_FILE"
}
json_add_array() {
	node -e 'console.log("{ const a=[]; stack[stack.length-1]["+JSON.stringify(process.argv[1])+"]=a; stack.push(a); }")' "$1" >> "$_JSHN_FILE"
}
json_close_array() {
	echo "stack.pop();" >> "$_JSHN_FILE"
}
json_add_object() {
	node -e 'console.log("{ const o={}; if(Array.isArray(stack[stack.length-1])) stack[stack.length-1].push(o); else stack[stack.length-1]["+JSON.stringify(process.argv[1])+"]=o; stack.push(o); }")' "$1" >> "$_JSHN_FILE"
}
json_close_object() {
	echo "stack.pop();" >> "$_JSHN_FILE"
}
json_dump() {
	echo "console.log(JSON.stringify(root));" >> "$_JSHN_FILE"
	node "$_JSHN_FILE"
	rm -f "$_JSHN_FILE"
}
EOF

export PATH="$TMP_TEST_DIR/bin:$PATH"
export CFIP_RUN_DIR="$TMP_TEST_DIR/run"
export CFIP_LOG_FILE="$TMP_TEST_DIR/cfip.log"
export CFIP_LOCK_DIR="$TMP_TEST_DIR/cfip.lock"
export MOCK_UCI_FILE="$TMP_TEST_DIR/uci.kv"

# Patch jshn path dynamically in sourced test script copies
sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/common.sh" > "$TMP_TEST_DIR/common.sh"
sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/probe.sh" > "$TMP_TEST_DIR/probe.sh"
sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/gh_sync.sh" > "$TMP_TEST_DIR/gh_sync.sh"
cp "$REPO_ROOT/root/usr/libexec/cfip/sources.sh" "$TMP_TEST_DIR/sources.sh"

# shellcheck disable=SC1091
. "$TMP_TEST_DIR/common.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/sources.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/probe.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/gh_sync.sh"

# Test 1: Mixed source auto-detection (IP, IP:PORT#note, [IPv6]:PORT, CIDR, URL) & deduplication
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
out=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
	esac
	prev="$arg"
done
printf '1.0.0.1:443#SG\n104.16.0.0/13\n[2606:4700::1]:443#US\n' > "$out"
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

printf 'include_cf_v4=0\ninclude_cf_v6=0\ncustom_ips=# comment\\n1.1.1.1:443#HK\\n1.1.1.1\\n104.16.0.0/13 # cf\\nhttps://example.com/list.txt # sub\\nbad_entry\n' > "$MOCK_UCI_FILE"
SRC_OUT="$TMP_TEST_DIR/src.txt"
if ! cfip_collect_sources "$SRC_OUT"; then
	echo "FAIL Test 1: cfip_collect_sources returned non-zero"
	cat "$CFIP_LOG_FILE" || true
	exit 1
fi
LINE_COUNT="$(wc -l < "$SRC_OUT" | tr -d ' ')"
if [ "$LINE_COUNT" != "4" ]; then
	echo "FAIL Test 1: expected 4 unique sources, got $LINE_COUNT"
	cat "$SRC_OUT"
	exit 1
fi
echo "PASS Test 1: mixed source auto-detection (IP:PORT, IPv6, CIDR, URL) & deduplication"

# Test 2: Token redaction in logs
export CFIP_SECRET_TOKEN="super_secret_token_999"
cfip_log INFO "Uploading with token super_secret_token_999 and github_pat_ABC123XYZ"
if grep -q "super_secret_token_999" "$CFIP_LOG_FILE" || grep -q "github_pat_ABC123XYZ" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 2: secret leaked in log!"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
echo "PASS Test 2: token redaction"

# Test 3: Circuit breaker (empty CSV must return non-zero and preserve existing output)
EXISTING_OUT="$TMP_TEST_DIR/best_ips.txt"
echo "1.1.1.1" > "$EXISTING_OUT"
EMPTY_CSV="$TMP_TEST_DIR/empty.csv"
echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區" > "$EMPTY_CSV"
if cfip_format_results "$EMPTY_CSV" 10 "ip_only" "$TMP_TEST_DIR/new.txt" "$TMP_TEST_DIR/new.json"; then
	echo "FAIL Test 3: empty CSV should trigger circuit breaker failure"
	exit 1
fi
if [ "$(cat "$EXISTING_OUT")" != "1.1.1.1" ]; then
	echo "FAIL Test 3: existing output was modified"
	exit 1
fi
echo "PASS Test 3: circuit breaker protects existing output"

# Test 4: GitHub Sync skips unchanged content and uploads valid JSON on change
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
out=""
method="GET"
data_file=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-X) method="$arg" ;;
		--data-binary) data_file="${arg#@}" ;;
	esac
	prev="$arg"
done
if [ "$method" = "GET" ]; then
	b64="$(printf '1.1.1.1\n' | base64 | tr -d '\r\n')"
	printf '{"sha":"abc1234","content":"%s"}\n' "$b64" > "$out"
	printf '200'
else
	if ! node -e 'const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!o.content||!o.sha||!o.branch) process.exit(1);' "$data_file"; then
		printf '{"message":"invalid payload"}\n' > "$out"
		printf '400'
		exit 0
	fi
	printf '{"commit":{"sha":"deadbeef12345"}}\n' > "$out"
	printf '201'
fi
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

cat > "$MOCK_UCI_FILE" <<EOF
github_enabled=1
github_repo=owner/repo
github_branch=main
github_path=best_ips.txt
github_token=github_pat_TEST123456
skip_unchanged=1
EOF

set +e
cfip_sync_github "$EXISTING_OUT"
RC=$?
set -e
if [ "$RC" != "2" ]; then
	echo "FAIL Test 4a: expected skip_unchanged return code 2, got $RC"
	exit 1
fi

echo "1.0.0.1" > "$EXISTING_OUT"
set +e
cfip_sync_github "$EXISTING_OUT"
RC=$?
set -e
if [ "$RC" != "0" ]; then
	echo "FAIL Test 4b: expected upload return code 0, got $RC"
	exit 1
fi
echo "PASS Test 4: GitHub sync sha check, skip unchanged, and PUT upload"

# Test 5: Strict in-memory AWK Shell Sort (descending speed, ascending latency tie-break)
VALID_CSV="$TMP_TEST_DIR/valid.csv"
cat > "$VALID_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.107,4,4,0.00%,217.12,9.34,DUB
172.64.78.141,4,4,0.00%,231.46,25.93,DUB
172.64.78.30,4,4,0.00%,263.97,40.61,SIN
172.64.78.208,4,4,0.00%,173.46,22.59,LAX
172.64.78.31,4,4,0.00%,190.00,40.61,SIN
EOF
if ! cfip_format_results "$VALID_CSV" 5 "ip_comment" "$TMP_TEST_DIR/fmt.txt" "$TMP_TEST_DIR/fmt.json" 1; then
	echo "FAIL Test 5: cfip_format_results failed on valid CSV"
	exit 1
fi
FIRST_LINE="$(head -n 1 "$TMP_TEST_DIR/fmt.txt")"
if [ "$FIRST_LINE" != "172.64.78.31#SIN(新加坡):190ms | 40.61 MB/s" ]; then
	echo "FAIL Test 5: expected 172.64.78.31 (40.61 MB/s, 190ms) ranked 1st, got: $FIRST_LINE"
	cat "$TMP_TEST_DIR/fmt.txt"
	exit 1
fi
SECOND_LINE="$(sed -n '2p' "$TMP_TEST_DIR/fmt.txt")"
if [ "$SECOND_LINE" != "172.64.78.30#SIN(新加坡):264ms | 40.61 MB/s" ]; then
	echo "FAIL Test 5: expected 172.64.78.30 (40.61 MB/s, 264ms) ranked 2nd, got: $SECOND_LINE"
	cat "$TMP_TEST_DIR/fmt.txt"
	exit 1
fi
THIRD_LINE="$(sed -n '3p' "$TMP_TEST_DIR/fmt.txt")"
if [ "$THIRD_LINE" != "172.64.78.141#DUB(都柏林):231ms | 25.93 MB/s" ]; then
	echo "FAIL Test 5: expected 172.64.78.141 ranked 3rd, got: $THIRD_LINE"
	cat "$TMP_TEST_DIR/fmt.txt"
	exit 1
fi
LAST_LINE="$(sed -n '5p' "$TMP_TEST_DIR/fmt.txt")"
if [ "$LAST_LINE" != "172.64.78.107#DUB(都柏林):217ms | 9.34 MB/s" ]; then
	echo "FAIL Test 5: expected lowest speed 9.34 MB/s ranked 5th, got: $LAST_LINE"
	cat "$TMP_TEST_DIR/fmt.txt"
	exit 1
fi
echo "PASS Test 5: pure AWK Shell Sort strict speed descending sort & tie-breaking"

# Test 6: GitHub proxy preset/custom selection & direct proxy env scrubbing
cat > "$MOCK_UCI_FILE" <<EOF
github_proxy_preset=https://ghfast.top
github_api_proxy=https://custom.example.com
EOF
if [ "$(cfip_get_github_proxy)" != "https://ghfast.top" ]; then
	echo "FAIL Test 6a: expected preset https://ghfast.top"
	exit 1
fi

cat > "$MOCK_UCI_FILE" <<EOF
github_proxy_preset=custom
github_api_proxy=https://custom.example.com
EOF
if [ "$(cfip_get_github_proxy)" != "https://custom.example.com" ]; then
	echo "FAIL Test 6b: expected custom https://custom.example.com"
	exit 1
fi

export http_proxy="http://127.0.0.1:7890"
export https_proxy="http://127.0.0.1:7890"
cfip_direct_enter 0
if [ -n "${http_proxy:-}" ] || [ -n "${https_proxy:-}" ]; then
	echo "FAIL Test 6c: proxy env vars were not scrubbed"
	exit 1
fi
echo "PASS Test 6: GitHub proxy preset/custom resolution & direct env scrubbing"

# Test 7: Zero-speed (0.00 MB/s / N/A) rows are filtered when valid rows exist
MIXED_CSV="$TMP_TEST_DIR/mixed.csv"
cat > "$MIXED_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.68.13.149,4,4,0.00%,1.80,0.00,N/A
104.16.1.1,4,4,0.00%,35.0,18.20,HKG
104.16.2.2,4,4,0.00%,41.0,15.40,HKG
EOF
if ! cfip_format_results "$MIXED_CSV" 2 "ip_only" "$TMP_TEST_DIR/mix.txt" "$TMP_TEST_DIR/mix.json" 1; then
	echo "FAIL Test 7: cfip_format_results failed on mixed CSV"
	exit 1
fi
if grep -q "172.68.13.149" "$TMP_TEST_DIR/mix.txt" || [ "$(wc -l < "$TMP_TEST_DIR/mix.txt" | tr -d ' ')" != "2" ]; then
	echo "FAIL Test 7: 0.00 MB/s row should be filtered out"
	cat "$TMP_TEST_DIR/mix.txt"
	exit 1
fi
echo "PASS Test 7: zero-speed (0.00 MB/s / N/A) filtering"

# Test 8: Official live CIDR fetch & fallback
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
out=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
	esac
	prev="$arg"
done
printf '104.16.0.0/13\n172.64.0.0/13\n198.41.128.0/17\n' > "$out"
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"
printf 'include_cf_v4=1\ninclude_cf_v6=0\n' > "$MOCK_UCI_FILE"
LIVE_OUT="$TMP_TEST_DIR/live.txt"
cfip_collect_sources "$LIVE_OUT"
if [ "$(wc -l < "$LIVE_OUT" | tr -d ' ')" != "3" ]; then
	echo "FAIL Test 8a: expected 3 live CIDRs from mocked ips-v4"
	cat "$LIVE_OUT"
	exit 1
fi

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
exit 1
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"
FALLBACK_OUT="$TMP_TEST_DIR/fallback.txt"
cfip_collect_sources "$FALLBACK_OUT"
if [ "$(wc -l < "$FALLBACK_OUT" | tr -d ' ')" -lt "10" ]; then
	echo "FAIL Test 8b: expected fallback to built-in IPv4 CIDRs"
	cat "$FALLBACK_OUT"
	exit 1
fi
echo "PASS Test 8: official Cloudflare ips-v4 live sync & offline fallback"

# Test 9: cfst HTTPing + cfcolo sanitization + Pass 1 (-dd, no -sl) vs Pass 2 (full scan)
MOCK_CFST="$TMP_TEST_DIR/bin/mock_cfst"
ARGS_LOG="$TMP_TEST_DIR/cfst_args.txt"
cat > "$MOCK_CFST" <<'EOF'
#!/bin/sh
printf '%s\n' "$@" > "$CFST_ARGS_LOG"
out=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
	esac
	prev="$arg"
done
printf 'IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码\n172.64.72.216,4,4,0.00%%,166.32,22.88,SJC\n' > "$out"
EOF
chmod +x "$MOCK_CFST"
export CFST_ARGS_LOG="$ARGS_LOG"

if ! cfip_probe_cfst "$SRC_OUT" "$TMP_TEST_DIR/cfst_p1.csv" "$MOCK_CFST" 100 1 250 5 "https://speed.cloudflare.com/__down?bytes=50000000" 10 0 " nrt, sin , sjc " 0 1 whitelist; then
	echo "FAIL Test 9a: cfip_probe_cfst Pass 1 (-dd) failed"
	exit 1
fi
if ! grep -qxF -- "-dd" "$ARGS_LOG" || grep -qxF -- "-sl" "$ARGS_LOG" || ! grep -qxF -- "-httping" "$ARGS_LOG" || ! grep -qxF -- "NRT,SIN,SJC" "$ARGS_LOG"; then
	echo "FAIL Test 9a: Pass 1 should pass -dd, -httping, NRT,SIN,SJC and omit -sl"
	cat "$ARGS_LOG"
	exit 1
fi

if ! cfip_probe_cfst "$SRC_OUT" "$TMP_TEST_DIR/cfst_p2.csv" "$MOCK_CFST" 100 1 250 5 "https://speed.cloudflare.com/__down?bytes=50000000" 10 0 " nrt, sin , sjc " 0 0 whitelist; then
	echo "FAIL Test 9b: cfip_probe_cfst Pass 2 (full scan) failed"
	exit 1
fi
if grep -qxF -- "-dd" "$ARGS_LOG" || ! grep -qxF -- "-sl" "$ARGS_LOG" || ! grep -qxF -- "-dn" "$ARGS_LOG"; then
	echo "FAIL Test 9b: Pass 2 should omit -dd and pass -sl and -dn"
	cat "$ARGS_LOG"
	exit 1
fi
echo "PASS Test 9: cfst Pass 1 (-dd latency-only) & Pass 2 (full scan) args"

# Test 10: Log auto-clears when size exceeds CFIP_MAX_LOG_BYTES
export CFIP_MAX_LOG_BYTES=100
: > "$CFIP_LOG_FILE"
cfip_log INFO "OLD_ENTRY_SHOULD_BE_CLEARED_012345678901234567890123456789012345678901234567890123456789"
cfip_log INFO "NEW_ENTRY_AFTER_ROTATION"
if grep -q "OLD_ENTRY_SHOULD_BE_CLEARED" "$CFIP_LOG_FILE" || ! grep -q "NEW_ENTRY_AFTER_ROTATION" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 10: log auto-clear did not trigger on byte threshold"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
echo "PASS Test 10: log auto-clear on byte limit"

# Test 11: Custom domain & WebSocket 403 filtering rejects 403, keeps 101/200, and logs both Passed & Rejected
export CFIP_MAX_LOG_BYTES=5242880
: > "$CFIP_LOG_FILE"
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
resolve=""
prev=""
for arg in "$@"; do
	case "$prev" in
		--resolve) resolve="$arg" ;;
	esac
	prev="$arg"
done
case "$resolve" in
	*:1.1.1.1) printf '403'; exit 0 ;;
	*:1.0.0.1) printf '101'; exit 28 ;;
	*) printf '200'; exit 0 ;;
esac
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

DOM_CSV="$TMP_TEST_DIR/dom.csv"
cat > "$DOM_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
1.1.1.1,4,4,0.00%,20.0,90.00,HKG
1.0.0.1,4,4,0.00%,35.0,80.00,NRT
104.16.1.1,4,4,0.00%,45.0,70.00,SJC
EOF
if ! cfip_verify_domain_csv "$DOM_CSV" "https://ws.example.com/ws" 1 2 0 "" 1 0 0; then
	echo "FAIL Test 11: cfip_verify_domain_csv returned non-zero"
	exit 1
fi
if grep -q "1.1.1.1" "$DOM_CSV" || ! grep -q "1.0.0.1" "$DOM_CSV" || ! grep -q "104.16.1.1" "$DOM_CSV"; then
	echo "FAIL Test 11: expected 1.1.1.1 (403) rejected and 1.0.0.1 (101+exit28)/104.16.1.1 kept"
	cat "$DOM_CSV"
	exit 1
fi
if ! grep -q "Rejected 1.1.1.1" "$CFIP_LOG_FILE" || ! grep -q "Passed 1.0.0.1" "$CFIP_LOG_FILE" || ! grep -q "Passed 104.16.1.1" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 11: expected both Passed and Rejected entries in log"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
echo "PASS Test 11: custom domain WS 403 filtering & detailed Passed/Rejected logs"

# Test 12: /24 subnet expansion (unlimited mode 0) & CSV deduplicated merge
EXP_IN="$TMP_TEST_DIR/exp_in.csv"
cat > "$EXP_IN" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
103.31.4.213,4,4,0.00%,217.17,12.51,ORD
103.31.4.99,4,4,0.00%,220.00,10.00,ORD
172.65.90.30,4,4,0.00%,263.97,40.61,SIN
EOF
EXP_OUT="$TMP_TEST_DIR/exp_ips.txt"
cfip_expand_subnets_24 "$EXP_IN" "$EXP_OUT" 0
if [ "$(wc -l < "$EXP_OUT" | tr -d ' ')" != "508" ]; then
	echo "FAIL Test 12a: expected 508 expanded IPs for two /24 subnets, got $(wc -l < "$EXP_OUT")"
	exit 1
fi

EXTRA_CSV="$TMP_TEST_DIR/extra.csv"
cat > "$EXTRA_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
103.31.4.213,4,4,0.00%,215.00,13.00,ORD
172.65.90.12,4,4,0.00%,210.00,38.00,SIN
EOF
MERGED_CSV="$TMP_TEST_DIR/merged.csv"
cfip_merge_csv "$EXP_IN" "$EXTRA_CSV" "$MERGED_CSV"
if [ "$(wc -l < "$MERGED_CSV" | tr -d ' ')" != "5" ]; then
	echo "FAIL Test 12b: expected header + 4 unique rows in merged CSV"
	cat "$MERGED_CSV"
	exit 1
fi
echo "PASS Test 12: /24 subnet expansion (unlimited) & deduplicated CSV merge"

# Test 13: Auto-save newly discovered golden /24 subnets to UCI custom_ips (unlimited mode 0, deduplicated)
printf 'custom_ips=103.31.4.0/24\n' > "$MOCK_UCI_FILE"
RES_JSON="$TMP_TEST_DIR/fmt.json"
cfip_save_discovered_subnets "$RES_JSON" 0
SAVED_IPS="$(cfip_uci_get custom_ips '')"
if ! printf '%s\n' "$SAVED_IPS" | grep -qxF "103.31.4.0/24" || \
   ! printf '%s\n' "$SAVED_IPS" | grep -qxF "172.64.78.0/24"; then
	echo "FAIL Test 13a: expected both existing 103.31.4.0/24 and new 172.64.78.0/24"
	printf '%s\n' "$SAVED_IPS"
	exit 1
fi
SAVED_CNT="$(printf '%s\n' "$SAVED_IPS" | wc -l | tr -d ' ')"
if [ "$SAVED_CNT" != "2" ]; then
	echo "FAIL Test 13b: expected exactly 2 deduplicated /24 subnets, got $SAVED_CNT"
	printf '%s\n' "$SAVED_IPS"
	exit 1
fi
echo "PASS Test 13: auto-save discovered golden /24 subnets to custom_ips (unlimited)"

# Test 14: Pass 1 (-dd) domain/WS check keeps 0.00 MB/s rows when filter_zero=0 and rejects 403 (unlimited)
DD_CSV="$TMP_TEST_DIR/dd.csv"
cat > "$DD_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
1.1.1.1,4,4,0.00%,20.00,0.00,
1.0.0.1,4,4,0.00%,35.00,0.00,
104.16.1.1,4,4,0.00%,45.00,0.00,
EOF
if ! cfip_verify_domain_csv "$DD_CSV" "https://ws.example.com/ws" 1 10 0 "" 0 0 0; then
	echo "FAIL Test 14: Pass 1 -dd domain verification failed"
	exit 1
fi
if grep -q "1.1.1.1" "$DD_CSV" || ! grep -q "1.0.0.1" "$DD_CSV" || ! grep -q "104.16.1.1" "$DD_CSV"; then
	echo "FAIL Test 14: expected 1.1.1.1 (403) rejected and 0.00 MB/s Pass 1 rows (1.0.0.1, 104.16.1.1) kept"
	cat "$DD_CSV"
	exit 1
fi
echo "PASS Test 14: Pass 1 (-dd) domain/WS 403 pre-filter preserves 0.00 MB/s rows"

# Test 15: Pre-expand saved /24 CIDRs in Pass 1 (unlimited) while leaving broader CIDRs (/13) intact
PRE_IN="$TMP_TEST_DIR/pre_in.txt"
PRE_OUT="$TMP_TEST_DIR/pre_out.txt"
printf '104.16.0.0/13\n172.65.90.0/24\n1.1.1.1\n' > "$PRE_IN"
cfip_pre_expand_saved_24 "$PRE_IN" "$PRE_OUT" 0
if [ "$(wc -l < "$PRE_OUT" | tr -d ' ')" != "256" ] || ! grep -qxF "104.16.0.0/13" "$PRE_OUT" || ! grep -qxF "172.65.90.254" "$PRE_OUT"; then
	echo "FAIL Test 15: expected /13 + 254 IPs + 1.1.1.1 = 256 lines"
	wc -l "$PRE_OUT"
	exit 1
fi
echo "PASS Test 15: pre-expand saved /24 CIDRs in Pass 1 (unlimited)"

# Test 16: Deduplicate Pass 1 CSV to 1 representative IP per /24 before domain check
D24_CSV="$TMP_TEST_DIR/d24.csv"
cat > "$D24_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.65.90.10,4,4,0.00%,180.00,0.00,
172.65.90.11,4,4,0.00%,181.00,0.00,
172.65.90.12,4,4,0.00%,182.00,0.00,
103.31.4.213,4,4,0.00%,210.00,0.00,
172.64.72.45,4,4,0.00%,220.00,0.00,
EOF
cfip_dedup_by_24 "$D24_CSV"
if [ "$(wc -l < "$D24_CSV" | tr -d ' ')" != "4" ]; then
	echo "FAIL Test 16: expected header + 3 unique /24 representatives, got $(wc -l < "$D24_CSV")"
	cat "$D24_CSV"
	exit 1
fi
echo "PASS Test 16: Pass 1 deduplicates to 1 representative IP per /24 subnet"

# Test 17: Colo blacklist mode converts excluded PoPs into remaining global whitelist for cfst
BL_RES="$(cfip_build_cfcolo_from_blacklist "HKG,MFM,DME,LED,MSQ")"
case ",${BL_RES}," in
	*,HKG,*|*,MFM,*|*,DME,*|*,LED,*|*,MSQ,*)
		echo "FAIL Test 17a: blacklisted PoPs should not appear in output"
		exit 1
		;;
	*,NRT,*|*,SIN,*|*,SJC,*|*,ORD,*)
		;;
	*)
		echo "FAIL Test 17b: expected allowed global PoPs in output"
		exit 1
		;;
esac
if ! cfip_probe_cfst "$SRC_OUT" "$TMP_TEST_DIR/cfst_bl.csv" "$MOCK_CFST" 100 1 250 0 "https://speed.cloudflare.com/__down?bytes=50000000" 10 0 "HKG,MFM" 0 1 blacklist; then
	echo "FAIL Test 17c: cfip_probe_cfst blacklist mode failed"
	exit 1
fi
BL_ARG="$(awk '/^-cfcolo$/{getline; print; exit}' "$ARGS_LOG")"
case ",${BL_ARG}," in
	*,HKG,*|*,MFM,*)
		echo "FAIL Test 17d: -cfcolo should exclude HKG,MFM in blacklist mode"
		exit 1
		;;
esac
echo "PASS Test 17: global colo blacklist mode exclusion"

# Test 18: pass2_delay sanitization clamps bounds [0, 300] and handles non-numeric input
if [ "$(cfip_sanitize_delay "" 15)" != "15" ] || \
   [ "$(cfip_sanitize_delay "abc" 15)" != "15" ] || \
   [ "$(cfip_sanitize_delay "-5" 15)" != "15" ] || \
   [ "$(cfip_sanitize_delay "0" 15)" != "0" ] || \
   [ "$(cfip_sanitize_delay "25" 15)" != "25" ] || \
   [ "$(cfip_sanitize_delay "999" 15)" != "300" ]; then
	echo "FAIL Test 18: cfip_sanitize_delay bounds check failed"
	exit 1
fi
echo "PASS Test 18: pass2_delay sanitization [0..300]"

# Test 19: speed_url preset/custom/legacy resolution
printf 'speed_url=https://legacy.example.com/file.bin\n' > "$MOCK_UCI_FILE"
if [ "$(cfip_get_speed_url)" != "https://legacy.example.com/file.bin" ]; then
	echo "FAIL Test 19a: expected legacy speed_url fallback"
	exit 1
fi

printf 'speed_url_preset=https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg\nspeed_url=https://custom.example.com/test.bin\n' > "$MOCK_UCI_FILE"
if [ "$(cfip_get_speed_url)" != "https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg" ]; then
	echo "FAIL Test 19b: expected Parallels preset URL"
	exit 1
fi

printf 'speed_url_preset=custom\nspeed_url=https://custom.example.com/test.bin\n' > "$MOCK_UCI_FILE"
if [ "$(cfip_get_speed_url)" != "https://custom.example.com/test.bin" ]; then
	echo "FAIL Test 19c: expected custom speed_url"
	exit 1
fi
echo "PASS Test 19: speed_url preset/custom/legacy resolution"

# Test 20: Zero-speed IP extraction, fallback URL selection, and prefer-nonzero merge
P_CSV="$TMP_TEST_DIR/primary_z.csv"
cat > "$P_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.57,4,4,0.00%,219.55,0.00,N/A
172.64.78.31,4,4,0.00%,190.00,25.50,SIN
141.101.90.105,4,4,0.00%,210.00,0.00,N/A
EOF
Z_IPS="$TMP_TEST_DIR/z_ips.txt"
cfip_extract_zero_speed_ips "$P_CSV" "$Z_IPS"
if [ "$(wc -l < "$Z_IPS" | tr -d ' ')" != "2" ] || grep -q "172.64.78.31" "$Z_IPS"; then
	echo "FAIL Test 20a: expected exactly 2 zero-speed IPs"
	cat "$Z_IPS"
	exit 1
fi

ALT1="$(cfip_pick_fallback_speed_url "https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg")"
if [ -z "$ALT1" ] || [ "$ALT1" = "https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg" ]; then
	echo "FAIL Test 20b: fallback URL should skip already-tried v17 URL"
	exit 1
fi

R_CSV="$TMP_TEST_DIR/retry_z.csv"
cat > "$R_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.57,4,4,0.00%,221.00,18.40,HEL
141.101.90.105,4,4,0.00%,212.00,31.20,TPE
EOF
M_CSV="$TMP_TEST_DIR/merged_z.csv"
cfip_merge_prefer_nonzero "$P_CSV" "$R_CSV" "$M_CSV"
if [ "$(wc -l < "$M_CSV" | tr -d ' ')" != "4" ] || ! grep -q "172.64.78.57,.*18.40,HEL" "$M_CSV" || ! grep -q "172.64.78.31,.*25.50,SIN" "$M_CSV"; then
	echo "FAIL Test 20c: cfip_merge_prefer_nonzero did not replace 0.00 rows properly"
	cat "$M_CSV"
	exit 1
fi
echo "PASS Test 20: zero-speed IP extraction, fallback URL rotation, and prefer-nonzero merge"

# Test 21: Smart cross-host fallback URL selection, pre-flight alive check, & header-only CSV detection
PAR_V17="https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg"
SMART_ALT1="$(cfip_pick_fallback_speed_url "$PAR_V17")"
if [ "$(cfip_url_host "$SMART_ALT1")" = "download.parallels.com" ]; then
	echo "FAIL Test 21a: smart fallback selected same host download.parallels.com ($SMART_ALT1)"
	exit 1
fi

ALL_OTHER_HOSTS="https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg|https://down2.178965.xyz/download/200MB.zip|https://cfspeed.520131420.xyz/200mb.bin|https://speed.cloudflare.com/__down?bytes=99999999|https://w.7rs.net/speedtest/?bytes=209715200"
SMART_ALT_LAST="$(cfip_pick_fallback_speed_url "$ALL_OTHER_HOSTS")"
if [ "$(cfip_url_host "$SMART_ALT_LAST")" != "download.parallels.com" ]; then
	echo "FAIL Test 21b: expected fallback to secondary Parallels URL only after distinct hosts exhausted, got $SMART_ALT_LAST"
	exit 1
fi

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
last=""
for arg in "$@"; do
	last="$arg"
done
case "$last" in
	*403*|*down2.178965.xyz*) printf '429' ;;
	*) printf '206' ;;
esac
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

if cfip_check_speed_url_alive "https://down2.178965.xyz/download/200MB.zip" "1.0.0.1" 1 0 ""; then
	echo "FAIL Test 21c: pre-flight check should reject HTTP 429 URL"
	exit 1
fi
if ! cfip_check_speed_url_alive "https://cfspeed.520131420.xyz/200mb.bin" "1.0.0.1" 1 0 ""; then
	echo "FAIL Test 21d: pre-flight check should accept HTTP 206 URL"
	exit 1
fi

HDR_ONLY_CFST="$TMP_TEST_DIR/bin/hdr_only_cfst"
cat > "$HDR_ONLY_CFST" <<'EOF'
#!/bin/sh
out=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
	esac
	prev="$arg"
done
printf 'IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码\n' > "$out"
EOF
chmod +x "$HDR_ONLY_CFST"
if cfip_probe_cfst "$SRC_OUT" "$TMP_TEST_DIR/hdr_only.csv" "$HDR_ONLY_CFST" 100 1 250 0 "$PAR_V17" 10 0 "" 0 0 whitelist; then
	echo "FAIL Test 21e: cfip_probe_cfst should fail on header-only CSV (0 data rows)"
	exit 1
fi
echo "PASS Test 21: smart cross-host URL rotation, pre-flight check, & header-only CSV rejection"

# Test 22: cfip_run_probe smart retry skips Parallels + unhealthy URL, preserves httping/cfcolo, & uses exact deficit -dn
RETRY_CFST="$TMP_TEST_DIR/bin/retry_cfst"
RETRY_CALLS="$TMP_TEST_DIR/retry_calls.log"
: > "$RETRY_CALLS"
export RETRY_CALLS
cat > "$RETRY_CFST" <<'EOF'
#!/bin/sh
out=""
url=""
dn=""
httping="0"
cfcolo=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-url) url="$arg" ;;
		-dn) dn="$arg" ;;
		-cfcolo) cfcolo="$arg" ;;
	esac
	[ "$arg" = "-httping" ] && httping="1"
	prev="$arg"
done
printf '%s|%s|%s|%s\n' "$url" "$dn" "$httping" "$cfcolo" >> "$RETRY_CALLS"
case "$url" in
	*parallels.com*)
		cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.31,4,4,0.00%,190.00,25.50,SIN
172.64.78.57,4,4,0.00%,205.00,0.00,N/A
172.64.78.58,4,4,0.00%,215.00,0.00,N/A
CSV
		;;
	*)
		cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.57,4,4,0.00%,205.00,33.20,NRT
172.64.78.58,4,4,0.00%,215.00,19.10,SIN
CSV
		;;
esac
EOF
chmod +x "$RETRY_CFST"

cat > "$MOCK_UCI_FILE" <<EOF
probe_mode=cfst
cfst_bin=${RETRY_CFST}
direct_connect=0
auto_expand_24=0
httping=1
colo_mode=whitelist
cfcolo=NRT,SIN
auto_switch_speed_url=1
speed_url_preset=${PAR_V17}
filter_zero_speed=1
top_n=10
output_format=ip_only
EOF

SRC_T22="$TMP_TEST_DIR/src_t22.txt"
printf '172.64.78.31\n172.64.78.57\n172.64.78.58\n' > "$SRC_T22"
if ! cfip_run_probe "$SRC_T22" "$TMP_TEST_DIR/t22_out.txt" "$TMP_TEST_DIR/t22_out.json"; then
	echo "FAIL Test 22: cfip_run_probe failed"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
RETRY_LINE="$(sed -n '2p' "$RETRY_CALLS")"
case "$RETRY_LINE" in
	"https://cfspeed.520131420.xyz/200mb.bin|2|1|NRT,SIN") ;;
	*)
		echo "FAIL Test 22: expected smart retry on cfspeed with dn=2, httping=1, cfcolo=NRT,SIN; got: $RETRY_LINE"
		cat "$RETRY_CALLS"
		exit 1
		;;
esac
if ! grep -qxF "172.64.78.57" "$TMP_TEST_DIR/t22_out.txt"; then
	echo "FAIL Test 22: expected retried IP 172.64.78.57 in final output"
	cat "$TMP_TEST_DIR/t22_out.txt"
	exit 1
fi
echo "PASS Test 22: smart retry skips same-host/429 URL, uses exact deficit -dn, & preserves httping/cfcolo"

# Test 23: cfip_run_probe does NOT re-test trailing 0.00 rows beyond -dn quota (repro: -dn 60 with 60 ok / 100 total)
: > "$RETRY_CALLS"
: > "$CFIP_LOG_FILE"
CAP_CFST="$TMP_TEST_DIR/bin/cap_cfst"
cat > "$CAP_CFST" <<'EOF'
#!/bin/sh
out=""
url=""
dn=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-url) url="$arg" ;;
		-dn) dn="$arg" ;;
	esac
	prev="$arg"
done
printf '%s|%s\n' "$url" "$dn" >> "$RETRY_CALLS"
awk 'BEGIN {
	print "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码"
	for (i = 1; i <= 60; i++) {
		printf "172.64.78.%d,4,4,0.00%%,%.2f,%.2f,SJC\n", i, 100 + i, 10 + (i * 0.5)
	}
	for (i = 61; i <= 100; i++) {
		printf "172.64.78.%d,4,4,0.00%%,%.2f,0.00,N/A\n", i, 100 + i
	}
}' > "$out"
EOF
chmod +x "$CAP_CFST"

cat > "$MOCK_UCI_FILE" <<EOF
probe_mode=cfst
cfst_bin=${CAP_CFST}
direct_connect=0
auto_expand_24=0
httping=0
auto_switch_speed_url=1
speed_url_preset=${PAR_V17}
verify_domain=https://ws.example.com/ws
verify_ws=0
filter_zero_speed=1
top_n=20
output_format=ip_only
EOF

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
printf '200'
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

if ! cfip_run_probe "$SRC_T22" "$TMP_TEST_DIR/t23_out.txt" "$TMP_TEST_DIR/t23_out.json"; then
	echo "FAIL Test 23: cfip_run_probe failed"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
CALL_CNT="$(wc -l < "$RETRY_CALLS" | tr -d ' ')"
if [ "$CALL_CNT" != "1" ]; then
	echo "FAIL Test 23: expected exactly 1 cfst call when -dn 60 achieved 60 valid rows, got $CALL_CNT"
	cat "$RETRY_CALLS"
	exit 1
fi
echo "PASS Test 23: -dn quota satisfied (60/60) skips trailing untested 0.00 rows without false retry"

# Test 24: auto_expand_24=1 skips redundant Pass 2 domain HTTP check after Pass 1 already verified /24 subnets
: > "$CFIP_LOG_FILE"
CURL_CALLS_LOG="$TMP_TEST_DIR/curl_calls.log"
: > "$CURL_CALLS_LOG"
export CURL_CALLS_LOG

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
resolve=""
prev=""
for arg in "$@"; do
	case "$prev" in
		--resolve) resolve="$arg" ;;
	esac
	prev="$arg"
done
printf '%s\n' "$resolve" >> "$CURL_CALLS_LOG"
printf '101'
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

TWO_PASS_CFST="$TMP_TEST_DIR/bin/two_pass_cfst"
cat > "$TWO_PASS_CFST" <<'EOF'
#!/bin/sh
out=""
dd="0"
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
	esac
	[ "$arg" = "-dd" ] && dd="1"
	prev="$arg"
done
if [ "$dd" = "1" ]; then
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.10,4,4,0.00%,150.00,0.00,SJC
CSV
else
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码
172.64.78.130,4,4,0.00%,145.00,25.00,SJC
172.64.78.137,4,4,0.00%,148.00,20.00,SJC
CSV
fi
EOF
chmod +x "$TWO_PASS_CFST"

cat > "$MOCK_UCI_FILE" <<EOF
probe_mode=cfst
cfst_bin=${TWO_PASS_CFST}
direct_connect=0
auto_expand_24=1
pass2_delay=0
httping=0
auto_switch_speed_url=0
speed_url_preset=${PAR_V17}
verify_domain=https://oto.swim.qzz.io
verify_ws=1
filter_zero_speed=1
top_n=10
output_format=ip_only
EOF

SRC_T24="$TMP_TEST_DIR/src_t24.txt"
printf '172.64.78.10\n' > "$SRC_T24"
if ! cfip_run_probe "$SRC_T24" "$TMP_TEST_DIR/t24_out.txt" "$TMP_TEST_DIR/t24_out.json"; then
	echo "FAIL Test 24: cfip_run_probe failed"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
CURL_CNT="$(wc -l < "$CURL_CALLS_LOG" | tr -d ' ')"
if [ "$CURL_CNT" != "1" ] || ! grep -q "skipping redundant domain check" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 24: expected only 1 domain verification call (Pass 1) and Pass 2 skip, got $CURL_CNT calls"
	cat "$CURL_CALLS_LOG"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
echo "PASS Test 24: Pass 2 skips redundant domain HTTP check after Pass 1 WS/domain verification"
