# Complete Project Codebase
Generated on: Sat Jan  2 16:41:42 UTC 2027

## File: tests/test_cfip.sh
````sh
#!/bin/sh
set -eu

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP_TEST_DIR="/tmp/cfip_test.$$"
mkdir -p "$TMP_TEST_DIR/bin" "$TMP_TEST_DIR/run" "$TMP_TEST_DIR/etc" "$TMP_TEST_DIR/tmp"

cleanup() {
	rm -rf "$TMP_TEST_DIR"
}
trap cleanup EXIT INT TERM

cat > "$TMP_TEST_DIR/bin/uci" <<'EOF'
#!/bin/sh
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
export CFIP_APK_KEY_FILE="$TMP_TEST_DIR/etc/apk/keys/luci-app-cfip.pem"
export CFIP_SYSUPGRADE_FILE="$TMP_TEST_DIR/etc/sysupgrade.conf"
export CFIP_INIT_CFIP="$TMP_TEST_DIR/etc/init.d/cfip"
export CFIP_INIT_RPCD="$TMP_TEST_DIR/etc/init.d/rpcd"
export CFIP_TMP_DIR="$TMP_TEST_DIR/tmp"

sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/common.sh" > "$TMP_TEST_DIR/common.sh"
sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/probe.sh" > "$TMP_TEST_DIR/probe.sh"
sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/gh_sync.sh" > "$TMP_TEST_DIR/gh_sync.sh"
sed "s|/usr/share/libubox/jshn.sh|$TMP_TEST_DIR/libubox/jshn.sh|g" "$REPO_ROOT/root/usr/libexec/cfip/update.sh" > "$TMP_TEST_DIR/update.sh"
cp "$REPO_ROOT/root/usr/libexec/cfip/sources.sh" "$TMP_TEST_DIR/sources.sh"

# shellcheck disable=SC1091
. "$TMP_TEST_DIR/common.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/sources.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/probe.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/gh_sync.sh"
# shellcheck disable=SC1091
. "$TMP_TEST_DIR/update.sh"

# Test 1: Mixed source auto-detection & deduplication
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
out=""
prev=""
for arg in "$@"; do
	case "$prev" in -o) out="$arg" ;; esac
	prev="$arg"
done
printf '1.0.0.1:443#SG\n104.16.0.0/13\n[2606:4700::1]:443#US\n' > "$out"
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

printf 'include_cf_v4=0\ninclude_cf_v6=0\ncustom_ips=# comment\\n1.1.1.1:443#HK\\n1.1.1.1\\n104.16.0.0/13 # cf\\nhttps://example.com/list.txt # sub\\nbad_entry\n' > "$MOCK_UCI_FILE"
SRC_OUT="$TMP_TEST_DIR/src.txt"
if ! cfip_collect_sources "$SRC_OUT"; then
	echo "FAIL Test 1: cfip_collect_sources returned non-zero"
	exit 1
fi
LINE_COUNT="$(wc -l < "$SRC_OUT" | tr -d ' ')"
if [ "$LINE_COUNT" != "4" ]; then
	echo "FAIL Test 1: expected 4 unique sources, got $LINE_COUNT"
	exit 1
fi
echo "PASS Test 1: mixed source auto-detection (IP:PORT, IPv6, CIDR, URL) & deduplication"

# Test 2: Token redaction in logs
export CFIP_SECRET_TOKEN="super_secret_token_999"
cfip_log INFO "Uploading with token super_secret_token_999 and github_pat_ABC123XYZ"
if grep -q "super_secret_token_999" "$CFIP_LOG_FILE" || grep -q "github_pat_ABC123XYZ" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 2: secret leaked in log!"
	exit 1
fi
echo "PASS Test 2: token redaction"

# Test 3: Circuit breaker
EXISTING_OUT="$TMP_TEST_DIR/best_ips.txt"
echo "1.1.1.1" > "$EXISTING_OUT"
EMPTY_CSV="$TMP_TEST_DIR/empty.csv"
echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區" > "$EMPTY_CSV"
if cfip_format_results "$EMPTY_CSV" 10 "ip_only" "$TMP_TEST_DIR/new.txt" "$TMP_TEST_DIR/new.json"; then
	echo "FAIL Test 3: empty CSV should trigger circuit breaker failure"
	exit 1
fi
echo "PASS Test 3: circuit breaker protects existing output"

# Test 4: Pure AWK Shell Sort (descending speed, ascending latency tie-break)
VALID_CSV="$TMP_TEST_DIR/valid.csv"
cat > "$VALID_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.107,4,4,0.00%,217.12,9.34,DUB
172.64.78.141,4,4,0.00%,231.46,25.93,DUB
172.64.78.30,4,4,0.00%,263.97,40.61,SIN
172.64.78.208,4,4,0.00%,173.46,22.59,LAX
172.64.78.31,4,4,0.00%,190.00,40.61,SIN
EOF
if ! cfip_format_results "$VALID_CSV" 5 "ip_comment" "$TMP_TEST_DIR/fmt.txt" "$TMP_TEST_DIR/fmt.json" 1; then
	echo "FAIL Test 4: cfip_format_results failed on valid CSV"
	exit 1
fi
FIRST_LINE="$(head -n 1 "$TMP_TEST_DIR/fmt.txt")"
if [ "$FIRST_LINE" != "172.64.78.31#SIN(新加坡):190ms | 40.61 MB/s" ]; then
	echo "FAIL Test 4: expected 172.64.78.31 ranked 1st, got: $FIRST_LINE"
	exit 1
fi
echo "PASS Test 4: pure AWK Shell Sort strict speed descending sort & tie-breaking"

# Test 5: /24 subnet expansion & deduplicated CSV merge
EXP_IN="$TMP_TEST_DIR/exp_in.csv"
cat > "$EXP_IN" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
103.31.4.213,4,4,0.00%,217.17,12.51,ORD
103.31.4.99,4,4,0.00%,220.00,10.00,ORD
172.65.90.30,4,4,0.00%,263.97,40.61,SIN
EOF
EXP_OUT="$TMP_TEST_DIR/exp_ips.txt"
cfip_expand_subnets_24 "$EXP_IN" "$EXP_OUT" 0
if [ "$(wc -l < "$EXP_OUT" | tr -d ' ')" != "508" ]; then
	echo "FAIL Test 5: expected 508 expanded IPs for two /24 subnets"
	exit 1
fi
echo "PASS Test 5: /24 subnet expansion & deduplication"

# Test 6: Pass 2 and Pass 3 merge (replaces TCP ping latency/colo with Pass 2 true HTTP latency/colo)
PASS2_RAW="$TMP_TEST_DIR/p2_raw.csv"
cat > "$PASS2_RAW" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,148.50,0.00,NRT
172.64.78.20,4,4,0.00%,152.00,0.00,KIX
EOF
PASS3_RAW="$TMP_TEST_DIR/p3_raw.csv"
cat > "$PASS3_RAW" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,88.00,42.50,N/A
172.64.78.20,4,4,0.00%,92.00,31.20,N/A
EOF
MERGED_OUT="$TMP_TEST_DIR/p2_p3_merged.csv"
cfip_merge_pass2_pass3 "$PASS2_RAW" "$PASS3_RAW" "$MERGED_OUT"
LINE1="$(sed -n '2p' "$MERGED_OUT")"
if [ "$LINE1" != "172.64.78.10,4,4,0.00%,148.50,42.50,NRT" ]; then
	echo "FAIL Test 6: expected merged row to have Pass 2 HTTP latency (148.50) + Pass 3 download speed (42.50) + colo (NRT), got: $LINE1"
	cat "$MERGED_OUT"
	exit 1
fi
echo "PASS Test 6: Pass 2 HTTP latency/colo + Pass 3 download speed seamless merge"

# Test 7: Full 3-Pass Pipeline Execution & Cooldown checks before Pass 2 and Pass 3
THREE_PASS_LOG="$TMP_TEST_DIR/3pass_calls.log"
: > "$THREE_PASS_LOG"
export THREE_PASS_LOG

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
printf '101'
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

MOCK_3PASS_CFST="$TMP_TEST_DIR/bin/mock_3pass_cfst"
cat > "$MOCK_3PASS_CFST" <<'EOF'
#!/bin/sh
out=""
url=""
dd="0"
httping="0"
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-url) url="$arg" ;;
	esac
	[ "$arg" = "-dd" ] && dd="1"
	[ "$arg" = "-httping" ] && httping="1"
	prev="$arg"
done
printf '%s|%s|%s\n' "$dd" "$httping" "$url" >> "$THREE_PASS_LOG"
if [ "$url" = "https://speed.cloudflare.com/__down?bytes=0" ]; then
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,150.00,0.00,NRT
172.64.78.20,4,4,0.00%,160.00,0.00,KIX
CSV
else
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,90.00,38.50,N/A
172.64.78.20,4,4,0.00%,95.00,29.80,N/A
CSV
fi
EOF
chmod +x "$MOCK_3PASS_CFST"

WORKER_URL="https://speed.myworker.com/cfip-secret/200mb.bin"
cat > "$MOCK_UCI_FILE" <<EOF
probe_mode=cfst
cfst_bin=${MOCK_3PASS_CFST}
direct_connect=0
auto_expand_24=1
pass2_delay=1
httping=1
colo_mode=blacklist
cfcolo=HKG,MFM
auto_switch_speed_url=0
speed_url_preset=${WORKER_URL}
verify_domain=https://ws.example.com/ws
verify_ws=1
filter_zero_speed=1
top_n=10
output_format=ip_comment
EOF

SRC_T7="$TMP_TEST_DIR/src_t7.txt"
printf '172.64.78.0/24\n' > "$SRC_T7"
if ! cfip_run_probe "$SRC_T7" "$TMP_TEST_DIR/t7_out.txt" "$TMP_TEST_DIR/t7_out.json"; then
	echo "FAIL Test 7: cfip_run_probe 3-pass execution failed"
	cat "$CFIP_LOG_FILE"
	exit 1
fi

if ! grep -q "before Pass 2 depth scan" "$CFIP_LOG_FILE" || ! grep -q "before Pass 3 download test" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 7: expected cooldown logs both before Pass 2 and before Pass 3"
	cat "$CFIP_LOG_FILE"
	exit 1
fi

FINAL_TXT="$(head -n 1 "$TMP_TEST_DIR/t7_out.txt")"
if [ "$FINAL_TXT" != "172.64.78.10#NRT(東京):150ms | 38.50 MB/s" ]; then
	echo "FAIL Test 7: expected final output to have Pass 2 HTTP latency (150ms) + Pass 3 speed (38.50 MB/s) + NRT(東京), got: $FINAL_TXT"
	cat "$TMP_TEST_DIR/t7_out.txt"
	exit 1
fi
echo "PASS Test 7: full 3-Pass pipeline verified with dual cooldowns (before Pass 2 & Pass 3)"

# Test 8: Manual GitHub sync force flag & insecure proxy rejection
T8_FILE="$TMP_TEST_DIR/t8_best.txt"
printf '1.1.1.1\n' > "$T8_FILE"
cat > "$MOCK_UCI_FILE" <<'EOF'
github_enabled=0
github_repo=owner/repo
github_branch=main
github_path=best_ips.txt
github_token=ghp_testtoken123456
github_upload_proxy=http://insecure.example.com
EOF
if cfip_sync_github "$T8_FILE" 1; then
	echo "FAIL Test 8: insecure http:// github_upload_proxy should be rejected"
	exit 1
fi

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
out=""
method="GET"
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-X) method="$arg" ;;
	esac
	prev="$arg"
done
if [ "$method" = "PUT" ]; then
	printf '{"commit":{"sha":"abcdef1234567"}}' > "$out"
	printf '200'
else
	printf '{"sha":"oldsha","content":""}' > "$out"
	printf '200'
fi
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"
cat > "$MOCK_UCI_FILE" <<'EOF'
github_enabled=0
github_repo=owner/repo
github_branch=main
github_path=best_ips.txt
github_token=ghp_testtoken123456
github_upload_proxy=https://secure-proxy.example.com
skip_unchanged=0
EOF
if ! cfip_sync_github "$T8_FILE" 1; then
	echo "FAIL Test 8: forced manual sync with https:// proxy should succeed even when github_enabled=0"
	exit 1
fi
echo "PASS Test 8: manual GitHub sync force=1 and HTTPS proxy validation"

# Test 9: Pass 2 failure does not trigger fallback; no TCPing downgrade; Pass 3 fallback preserves Pass 2 colo/latency
T9_CALLS="$TMP_TEST_DIR/t9_calls.log"
: > "$T9_CALLS"
export T9_CALLS
MOCK_T9_CFST="$TMP_TEST_DIR/bin/mock_t9_cfst"
cat > "$MOCK_T9_CFST" <<'EOF'
#!/bin/sh
out=""
url=""
src=""
httping="0"
colo=""
prev=""
for arg in "$@"; do
	case "$prev" in
		-f) src="$arg" ;;
		-o) out="$arg" ;;
		-url) url="$arg" ;;
		-cfcolo) colo="$arg" ;;
	esac
	[ "$arg" = "-httping" ] && httping="1"
	prev="$arg"
done
printf '%s|%s|%s\n' "$httping" "$colo" "$url" >> "$T9_CALLS"
case "$src" in
	*expand24*)
		printf 'IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區\n' > "$out"
		exit 1
		;;
	*pass1_src*)
		cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,142.00,0.00,NRT
CSV
		;;
	*)
		cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,85.00,33.00,N/A
CSV
		;;
esac
EOF
chmod +x "$MOCK_T9_CFST"

cat > "$MOCK_UCI_FILE" <<EOF
probe_mode=cfst
cfst_bin=${MOCK_T9_CFST}
direct_connect=0
auto_expand_24=1
pass2_delay=0
httping=1
colo_mode=whitelist
cfcolo=NRT
auto_switch_speed_url=1
speed_url_preset=https://fail.example.com/200mb.bin
verify_domain=
filter_zero_speed=1
top_n=5
output_format=ip_comment
EOF
SRC_T9="$TMP_TEST_DIR/src_t9.txt"
printf '172.64.78.0/24\n' > "$SRC_T9"
if cfip_run_probe "$SRC_T9" "$TMP_TEST_DIR/t9_out.txt" "$TMP_TEST_DIR/t9_out.json"; then
	echo "FAIL Test 9: Pass 2 failure should trigger circuit breaker without TCPing downgrade or full-CIDR fallback"
	exit 1
fi
T9_COUNT="$(wc -l < "$T9_CALLS" | tr -d ' ')"
if [ "$T9_COUNT" != "2" ]; then
	echo "FAIL Test 9: expected exactly 2 cfst invocations (Pass 1 + Pass 2, no TCPing fallback, no smart retry), got $T9_COUNT"
	cat "$T9_CALLS"
	exit 1
fi

cat > "$MOCK_T9_CFST" <<'EOF'
#!/bin/sh
out=""
url=""
dd="0"
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-url) url="$arg" ;;
	esac
	[ "$arg" = "-dd" ] && dd="1"
	prev="$arg"
done
if [ "$url" = "https://speed.cloudflare.com/__down?bytes=0" ]; then
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,142.00,0.00,NRT
CSV
elif [ "$dd" = "1" ]; then
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,142.00,0.00,NRT
CSV
elif [ "$url" = "https://fail.example.com/200mb.bin" ]; then
	printf 'IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區\n' > "$out"
	exit 1
else
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,75.00,45.20,N/A
CSV
fi
EOF
chmod +x "$MOCK_T9_CFST"
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
printf '200'
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"
if ! cfip_run_probe "$SRC_T9" "$TMP_TEST_DIR/t9_ok.txt" "$TMP_TEST_DIR/t9_ok.json"; then
	echo "FAIL Test 9b: Pass 3 fallback retry should succeed"
	exit 1
fi
T9_LINE="$(head -n 1 "$TMP_TEST_DIR/t9_ok.txt")"
if [ "$T9_LINE" != "172.64.78.10#NRT(東京):142ms | 45.20 MB/s" ]; then
	echo "FAIL Test 9b: expected Pass 2 latency (142ms) & colo (NRT(東京)) preserved after fallback retry, got: $T9_LINE"
	exit 1
fi
echo "PASS Test 9: no TCPing downgrade, Pass 2 failure isolation, and Pass 3 fallback merge"

# Test 10: IPv6 CIDR sampling, wss:// verify_domain, and curl probe port/status handling
SRC_T10="$TMP_TEST_DIR/src_t10.txt"
printf '2400:cb00::/32\n104.16.0.0/13\n' > "$SRC_T10"
SAMP_T10="$TMP_TEST_DIR/samp_t10.txt"
cfip_sample_candidates_from_sources "$SRC_T10" "$SAMP_T10" 8
if ! grep -q ':' "$SAMP_T10" || ! grep -q '\.' "$SAMP_T10"; then
	echo "FAIL Test 10: expected both IPv6 and IPv4 candidates sampled from mixed CIDRs"
	cat "$SAMP_T10"
	exit 1
fi

RESOLVE_LOG="$TMP_TEST_DIR/curl_resolve.log"
: > "$RESOLVE_LOG"
export RESOLVE_LOG
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
prev=""
res=""
for arg in "$@"; do
	case "$prev" in --resolve) res="$arg" ;; esac
	prev="$arg"
done
printf '%s\n' "$res" >> "$RESOLVE_LOG"
case "$res" in
	*:104.16.0.1) printf '403 0.050 5000000' ;;
	*) printf '200 0.120 10485760' ;;
esac
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"
CURL_SRC="$TMP_TEST_DIR/curl_src.txt"
printf '104.16.0.1\n104.16.0.2\n' > "$CURL_SRC"
CURL_CSV="$TMP_TEST_DIR/curl_raw.csv"
cfip_probe_curl "$CURL_SRC" "$CURL_CSV" 1 500 0 "https://custom.example.com:8443/test.bin" 5 0 "" "" "blacklist"
if ! grep -q 'custom.example.com:8443:' "$RESOLVE_LOG"; then
	echo "FAIL Test 10: cfip_probe_curl should use custom port 8443 in --resolve"
	exit 1
fi
if grep -q '104.16.0.1' "$CURL_CSV" || ! grep -q '104.16.0.2' "$CURL_CSV"; then
	echo "FAIL Test 10: cfip_probe_curl should reject HTTP 403 (104.16.0.1) and keep HTTP 200 (104.16.0.2)"
	cat "$CURL_CSV"
	exit 1
fi

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
for arg in "$@"; do last="$arg"; done
case "$last" in
	https://ws.example.com/chat) printf '101' ;;
	*) printf '000' ;;
esac
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"
VFY_CSV="$TMP_TEST_DIR/vfy.csv"
cat > "$VFY_CSV" <<'EOF'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
104.16.0.2,4,4,0.00%,120.00,10.00,SJC
EOF
if ! cfip_verify_domain_csv "$VFY_CSV" "wss://ws.example.com/chat" 1 5 0 "" 1 0 0; then
	echo "FAIL Test 10: wss:// verify_domain should map to https:// and pass HTTP 101"
	exit 1
fi
echo "PASS Test 10: IPv6 CIDR sampling, curl port/status validation, and wss:// verification"

# Test 11: auto_expand_24=0 STILL separates probe (CF trace + WS) from download (Worker URL only gets lowest-latency candidates)
: > "$THREE_PASS_LOG"
: > "$CFIP_LOG_FILE"
CURL_T11_LOG="$TMP_TEST_DIR/curl_t11.log"
: > "$CURL_T11_LOG"
export CURL_T11_LOG

cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
res=""
prev=""
for arg in "$@"; do
	case "$prev" in --resolve) res="$arg" ;; esac
	prev="$arg"
done
printf '%s\n' "$res" >> "$CURL_T11_LOG"
case "$res" in
	*:172.64.78.10) printf '403' ;;
	*) printf '101' ;;
esac
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

cat > "$MOCK_3PASS_CFST" <<'EOF'
#!/bin/sh
out=""
url=""
dd="0"
httping="0"
dn="0"
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
		-url) url="$arg" ;;
		-dn) dn="$arg" ;;
	esac
	[ "$arg" = "-dd" ] && dd="1"
	[ "$arg" = "-httping" ] && httping="1"
	prev="$arg"
done
printf '%s|%s|%s|%s\n' "$dd" "$httping" "$dn" "$url" >> "$THREE_PASS_LOG"
if [ "$dd" = "1" ]; then
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.10,4,4,0.00%,140.00,0.00,NRT
172.64.78.20,4,4,0.00%,155.00,0.00,KIX
CSV
else
	cat > "$out" <<'CSV'
IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區
172.64.78.20,4,4,0.00%,92.00,44.80,N/A
CSV
fi
EOF
chmod +x "$MOCK_3PASS_CFST"

cat > "$MOCK_UCI_FILE" <<EOF
probe_mode=cfst
cfst_bin=${MOCK_3PASS_CFST}
direct_connect=0
auto_expand_24=0
pass2_delay=1
httping=1
colo_mode=blacklist
cfcolo=HKG,MFM
auto_switch_speed_url=0
speed_url_preset=${WORKER_URL}
verify_domain=https://ws.example.com/ws
verify_ws=1
filter_zero_speed=1
top_n=2
output_format=ip_comment
EOF

SRC_T11="$TMP_TEST_DIR/src_t11.txt"
printf '172.64.78.10\n172.64.78.20\n' > "$SRC_T11"
if ! cfip_run_probe "$SRC_T11" "$TMP_TEST_DIR/t11_out.txt" "$TMP_TEST_DIR/t11_out.json"; then
	echo "FAIL Test 11: cfip_run_probe (auto_expand_24=0 separated mode) failed"
	cat "$CFIP_LOG_FILE"
	exit 1
fi

T11_C1="$(sed -n '1p' "$THREE_PASS_LOG")"
T11_C2="$(sed -n '2p' "$THREE_PASS_LOG")"
T11_CNT="$(wc -l < "$THREE_PASS_LOG" | tr -d ' ')"
if [ "$T11_CNT" != "2" ] || [ "$T11_C1" != "1|1|0|https://speed.cloudflare.com/__down?bytes=0" ] || [ "$T11_C2" != "0|0|1|${WORKER_URL}" ]; then
	echo "FAIL Test 11: expected Pass 1 (-dd -httping on CF 0-byte) then Pass 2 (download-only -dn 1 on Worker); got count=$T11_CNT, c1=$T11_C1, c2=$T11_C2"
	cat "$THREE_PASS_LOG"
	exit 1
fi
if ! grep -q "before Pass 2 download test" "$CFIP_LOG_FILE" || ! grep -q "Skipping redundant post-download domain check" "$CFIP_LOG_FILE"; then
	echo "FAIL Test 11: expected cooldown before Pass 2 download test and skip of redundant post-download domain check"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
T11_LINE="$(head -n 1 "$TMP_TEST_DIR/t11_out.txt")"
if [ "$T11_LINE" != "172.64.78.20#KIX(大阪):155ms | 44.80 MB/s" ]; then
	echo "FAIL Test 11: expected 172.64.78.20 (403-rejected 172.64.78.10 excluded) with Pass 1 HTTP latency 155ms, got: $T11_LINE"
	cat "$TMP_TEST_DIR/t11_out.txt"
	exit 1
fi
echo "PASS Test 11: auto_expand_24=0 separated 2-Pass pipeline protects Worker quota and preserves HTTPing/WS verification"

# Test 12: LuCI check_update (direct & mirror) + version comparison + self_update flow
if ! cfip_ver_gt "1.0.10" "1.0.2" || cfip_ver_gt "1.0.2" "1.0.10" || cfip_ver_gt "1.0.5" "1.0.5-r1" || ! cfip_ver_gt "1.0.6-r1" "1.0.5-r2"; then
	echo "FAIL Test 12a: cfip_ver_gt numeric semver check failed"
	exit 1
fi

APK_LOG="$TMP_TEST_DIR/apk_calls.log"
: > "$APK_LOG"
export APK_LOG
cat > "$TMP_TEST_DIR/bin/apk" <<'EOF'
#!/bin/sh
if [ "${1:-}" = "list" ]; then
	printf 'luci-app-cfip 1.0.2-r1\n'
	exit 0
fi
printf '%s\n' "$*" >> "$APK_LOG"
exit 0
EOF
chmod +x "$TMP_TEST_DIR/bin/apk"

UPD_CURL_LOG="$TMP_TEST_DIR/upd_curl.log"
: > "$UPD_CURL_LOG"
export UPD_CURL_LOG
cat > "$TMP_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
out=""
url=""
prev=""
for arg in "$@"; do
	case "$prev" in -o) out="$arg" ;; esac
	case "$arg" in http://*|https://*) url="$arg" ;; esac
	prev="$arg"
done
printf '%s\n' "$url" >> "$UPD_CURL_LOG"
case "$url" in
	*api.github.com*)
		printf '{"tag_name":"v1.0.10","assets":[{"browser_download_url":"https://github.com/sammy0101/luci-app-cfip/releases/download/v1.0.10/luci-app-cfip-1.0.10-r1.apk"},{"browser_download_url":"https://github.com/sammy0101/luci-app-cfip/releases/download/v1.0.10/luci-app-cfip.pem"}]}' > "$out"
		;;
	*releases/latest*)
		printf '<a href="/sammy0101/luci-app-cfip/releases/tag/v1.0.10">v1.0.10</a>' > "$out"
		;;
	*expanded_assets*)
		printf '<a href="/sammy0101/luci-app-cfip/releases/download/v1.0.10/luci-app-cfip-1.0.10-r1.apk">apk</a><a href="/sammy0101/luci-app-cfip/releases/download/v1.0.10/luci-app-cfip.pem">pem</a>' > "$out"
		;;
	*.pem)
		printf -- '-----BEGIN PUBLIC KEY-----\nMOCK\n-----END PUBLIC KEY-----\n' > "$out"
		;;
	*.apk)
		printf 'MOCK_APK_BYTES' > "$out"
		;;
esac
EOF
chmod +x "$TMP_TEST_DIR/bin/curl"

: > "$MOCK_UCI_FILE"
DIRECT_UPD_JSON="$(cfip_check_update)"
if [ "$(printf '%s' "$DIRECT_UPD_JSON" | jsonfilter -e '@.has_update')" != "true" ] || \
   [ "$(printf '%s' "$DIRECT_UPD_JSON" | jsonfilter -e '@.latest_version')" != "1.0.10" ] || \
   [ "$(printf '%s' "$DIRECT_UPD_JSON" | jsonfilter -e '@.current_version')" != "1.0.2" ]; then
	echo "FAIL Test 12b: direct cfip_check_update failed: $DIRECT_UPD_JSON"
	exit 1
fi

: > "$UPD_CURL_LOG"
printf 'github_proxy_preset=https://ghfast.top\n' > "$MOCK_UCI_FILE"
MIRROR_UPD_JSON="$(cfip_check_update)"
MIRROR_APK_URL="$(printf '%s' "$MIRROR_UPD_JSON" | jsonfilter -e '@.apk_url')"
if ! grep -q '^https://ghfast\.top/https://github\.com/sammy0101/luci-app-cfip/releases/latest' "$UPD_CURL_LOG"; then
	echo "FAIL Test 12c: mirror mode did not query github.com via ghfast.top"
	cat "$UPD_CURL_LOG"
	exit 1
fi
case "$MIRROR_APK_URL" in
	https://ghfast.top/https://github.com/*.apk) ;;
	*)
		echo "FAIL Test 12c: expected mirror-prefixed apk_url, got: $MIRROR_APK_URL"
		exit 1
		;;
esac

touch "$CFIP_SYSUPGRADE_FILE"
if ! cfip_run_self_update; then
	echo "FAIL Test 12d: cfip_run_self_update failed"
	cat "$CFIP_LOG_FILE"
	exit 1
fi
if [ ! -f "$CFIP_APK_KEY_FILE" ] || ! grep -qxF "$CFIP_APK_KEY_FILE" "$CFIP_SYSUPGRADE_FILE"; then
	echo "FAIL Test 12d: expected signing public key imported & persisted in sysupgrade.conf"
	exit 1
fi
if ! grep -q '^add --no-network ' "$APK_LOG"; then
	echo "FAIL Test 12d: expected apk add --no-network execution"
	cat "$APK_LOG"
	exit 1
fi
if [ "$(jsonfilter -i "$CFIP_UPDATE_STATE_FILE" -e '@.status')" != "done" ] || \
   [ "$(jsonfilter -i "$CFIP_UPDATE_STATE_FILE" -e '@.latest_version')" != "1.0.10" ]; then
	echo "FAIL Test 12d: expected update_state.json status=done, latest_version=1.0.10"
	cat "$CFIP_UPDATE_STATE_FILE"
	exit 1
fi
echo "PASS Test 12: LuCI check_update (direct & mirror), semver comparison, & self_update flow"

````

## File: install-mirror.sh
````sh
#!/bin/sh
set -eu

REPO="${REPO:-sammy0101/luci-app-cfip}"
MIRROR="${MIRROR:-https://ghfast.top/}"
MIRROR_POOL="${MIRROR} https://gh-proxy.org/ https://gh-proxy.com/ https://ghproxy.net/"

TMP_HTML="/tmp/cfip_rel.$$.html"
TMP_ASSETS="/tmp/cfip_assets.$$.html"
TMP_MAKE="/tmp/cfip_mk.$$"
TMP_PEM="/tmp/cfip_pub.$$.pem"
TMP_APK="/tmp/luci-app-cfip.$$.apk"

cleanup() {
	rm -f "$TMP_HTML" "$TMP_ASSETS" "$TMP_MAKE" "$TMP_PEM" "$TMP_APK"
}
trap cleanup EXIT INT TERM

ACTIVE_MIRROR=""
TAG=""
APK_URL=""
PEM_URL=""

echo "[1/4] Resolving latest release via GitHub mirror..."
for cand_m in $MIRROR_POOL; do
	m="${cand_m%/}/"
	if wget -qO "$TMP_HTML" "${m}https://github.com/${REPO}/releases/latest" 2>/dev/null; then
		TAG="$(awk '
		match($0, /releases\/tag\/(v?[0-9][0-9A-Za-z._-]*)/) {
			s = substr($0, RSTART + 13, RLENGTH - 13)
			sub(/["'\''?#].*/, "", s)
			if (s != "") { print s; exit }
		}' "$TMP_HTML")"
		if [ -n "$TAG" ]; then
			ACTIVE_MIRROR="$m"
			break
		fi
	fi
done

if [ -n "$TAG" ] && [ -n "$ACTIVE_MIRROR" ]; then
	if wget -qO "$TMP_ASSETS" "${ACTIVE_MIRROR}https://github.com/${REPO}/releases/expanded_assets/${TAG}" 2>/dev/null; then
		APK_PATH="$(awk -v repo="$REPO" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+\\.apk") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$TMP_ASSETS")"
		PEM_PATH="$(awk -v repo="$REPO" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+/luci-app-cfip\\.pem") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$TMP_ASSETS")"
		[ -n "$APK_PATH" ] && APK_URL="https://github.com${APK_PATH}"
		[ -n "$PEM_PATH" ] && PEM_URL="https://github.com${PEM_PATH}"
	fi
	if [ -z "$APK_URL" ]; then
		VER="${TAG#v}"
		APK_URL="https://github.com/${REPO}/releases/download/${TAG}/luci-app-cfip-${VER}-r1.apk"
		PEM_URL="https://github.com/${REPO}/releases/download/${TAG}/luci-app-cfip.pem"
	fi
fi

if [ -z "$APK_URL" ]; then
	for cand_m in $MIRROR_POOL; do
		m="${cand_m%/}/"
		if wget -qO "$TMP_MAKE" "${m}https://raw.githubusercontent.com/${REPO}/main/Makefile" 2>/dev/null; then
			VER="$(awk -F':=' '/^PKG_VERSION:=/{gsub(/[[:space:]]/, "", $2); print $2; exit}' "$TMP_MAKE")"
			REL="$(awk -F':=' '/^PKG_RELEASE:=/{gsub(/[[:space:]]/, "", $2); print $2; exit}' "$TMP_MAKE")"
			if [ -n "$VER" ]; then
				ACTIVE_MIRROR="$m"
				APK_URL="https://github.com/${REPO}/releases/download/v${VER}/luci-app-cfip-${VER}-r${REL:-1}.apk"
				PEM_URL="https://github.com/${REPO}/releases/download/v${VER}/luci-app-cfip.pem"
				break
			fi
		fi
	done
fi

if [ -z "$APK_URL" ] || [ -z "$ACTIVE_MIRROR" ]; then
	echo "ERROR: Failed to resolve latest release via all GitHub mirrors."
	exit 1
fi

echo "Using mirror: ${ACTIVE_MIRROR}"

if [ -n "$PEM_URL" ]; then
	echo "[2/4] Importing APK signing public key..."
	mkdir -p /etc/apk/keys
	if wget -qO "$TMP_PEM" "${ACTIVE_MIRROR}${PEM_URL}" 2>/dev/null && grep -q "BEGIN PUBLIC KEY" "$TMP_PEM"; then
		mv "$TMP_PEM" /etc/apk/keys/luci-app-cfip.pem
		grep -qxF '/etc/apk/keys/luci-app-cfip.pem' /etc/sysupgrade.conf 2>/dev/null || \
			echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
	else
		echo "WARNING: Downloaded .pem file invalid or unavailable; skipping key import."
	fi
fi

echo "[3/4] Downloading package: ${APK_URL}"
wget -O "$TMP_APK" "${ACTIVE_MIRROR}${APK_URL}"

echo "[4/4] Installing package via apk..."
apk update
if [ -f /etc/apk/keys/luci-app-cfip.pem ] && [ -n "$PEM_URL" ]; then
	apk add "$TMP_APK"
else
	apk add --allow-untrusted "$TMP_APK"
fi

/etc/init.d/rpcd reload >/dev/null 2>&1 || true
/etc/init.d/cfip enable >/dev/null 2>&1 || true
/etc/init.d/cfip reload >/dev/null 2>&1 || /etc/init.d/cfip start >/dev/null 2>&1 || true
echo "Done! Refresh LuCI and open: Services -> CF IP 優選"

````

## File: Makefile
````/Makefile
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-cfip
PKG_VERSION:=1.0.1
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-or-later
PKG_MAINTAINER:=cfip

LUCI_TITLE:=LuCI support for Cloudflare IP Optimizer and GitHub Sync
LUCI_DEPENDS:=+luci-base +curl +ca-bundle +jshn
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature

````

## File: .github/workflows/combine-code.yml
````yml
name: Generate All Codebase to MD

on:
  push:
    branches:
      - main
    paths-ignore:
      - 'combined_project_code.md' # 避免此檔案自身更新引發無限循環
  workflow_dispatch: # 支援在 GitHub 網頁上手動觸發執行

permissions:
  contents: write

jobs:
  build:
    runs-on: ubuntu-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Combine All Files into MD
        run: |
          OUT_FILE="combined_project_code.md"
          echo "# Complete Project Codebase" > "$OUT_FILE"
          echo "Generated on: $(date)" >> "$OUT_FILE"
          echo "" >> "$OUT_FILE"

          # 遍歷專案內的所有檔案，排除依賴、Git 歷史、打包產物及二進位檔案
          find . -type f \
            -not -path "*/node_modules/*" \
            -not -path "*/.git/*" \
            -not -path "*/dist/*" \
            -not -name "package-lock.json" \
            -not -name "yarn.lock" \
            -not -name "pnpm-lock.yaml" \
            -not -name "$OUT_FILE" \
            -not -name "*.png" \
            -not -name "*.jpg" \
            -not -name "*.jpeg" \
            -not -name "*.gif" \
            -not -name "*.ico" \
            -not -name "*.woff*" \
            -not -name "*.ttf" | while read -r file; do
              
              # 取得相對路徑與副檔名
              rel_path="${file#./}"
              ext="${file##*.}"
              
              # 如果無副檔名，清除變數避免格式混亂
              if [ "$ext" = "$rel_path" ]; then
                ext=""
              fi
              
              # 寫入檔案標題
              echo "## File: $rel_path" >> "$OUT_FILE"
              # 使用四個反單引號（````）包裹，防止內部程式碼的三個反單引號造成排版衝突
              echo "\`\`\`\`$ext" >> "$OUT_FILE"
              cat "$file" >> "$OUT_FILE"
              echo "" >> "$OUT_FILE"
              echo "\`\`\`\`" >> "$OUT_FILE"
              echo "" >> "$OUT_FILE"
          done

      - name: Commit and Push changes
        run: |
          git config --local user.email "github-actions[bot]@users.noreply.github.com"
          git config --local user.name "github-actions[bot]"
          git add combined_project_code.md
          
          if git diff --staged --quiet; then
            echo "No changes in codebase."
          else
            git commit -m "docs: auto-generate complete codebase [skip ci]"
            git push origin main
          fi

````

## File: .github/workflows/ci.yml
````yml
name: Build & Test luci-app-cfip

on:
  workflow_dispatch:
    inputs:
      publish_release:
        description: "Publish GitHub Release after build"
        required: false
        type: boolean
        default: false
      release_tag:
        description: "Release tag (e.g. v1.0.2; leave empty to use Makefile PKG_VERSION)"
        required: false
        type: string
        default: ""
      openwrt_version:
        description: "OpenWrt SDK version (use 'latest' for newest stable release)"
        required: false
        type: string
        default: "latest"

permissions:
  contents: write

env:
  OPENWRT_FALLBACK_VERSION: "25.12.7"
  OPENWRT_TARGET: "x86"
  OPENWRT_SUBTARGET: "64"
  PKG_NAME: "luci-app-cfip"

jobs:
  lint-and-test:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Install lint and test dependencies
        run: |
          sudo apt-get update
          sudo apt-get install -y shellcheck jq nodejs dash

      - name: Validate JSON files (menu.d & acl.d)
        run: |
          jq empty root/usr/share/luci/menu.d/luci-app-cfip.json
          jq empty root/usr/share/rpcd/acl.d/luci-app-cfip.json

      - name: Syntax check LuCI JS view
        run: |
          node --check htdocs/luci-static/resources/view/cfip/main.js

      - name: Syntax check and lint shell scripts
        run: |
          for f in install.sh install-mirror.sh root/etc/init.d/cfip root/etc/uci-defaults/99_cfip root/usr/libexec/rpcd/luci.cfip root/usr/libexec/cfip/*.sh tests/test_cfip.sh; do
            echo "Checking $f"
            dash -n "$f"
          done
          shellcheck -s dash install.sh install-mirror.sh root/usr/libexec/rpcd/luci.cfip root/usr/libexec/cfip/*.sh tests/test_cfip.sh

      - name: Run unit and circuit-breaker tests
        run: |
          dash tests/test_cfip.sh

  build-apk:
    needs: lint-and-test
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          path: src-repo

      - name: Install OpenWrt SDK prerequisites
        run: |
          sudo apt-get update
          sudo apt-get install -y build-essential clang flex bison g++ gawk gcc-multilib \
            gettext git libncurses5-dev libssl-dev python3-setuptools rsync swig \
            unzip zlib1g-dev file wget zstd jq openssl

      - name: Resolve latest OpenWrt SDK version
        env:
          INPUT_OPENWRT_VER: ${{ inputs.openwrt_version }}
        run: |
          VER="${INPUT_OPENWRT_VER:-latest}"
          if [ -z "$VER" ] || [ "$VER" = "latest" ]; then
            VER="$(curl -fsSL --http1.1 --retry 3 --retry-delay 2 "https://downloads.openwrt.org/.versions.json" 2>/dev/null | jq -r '.stable_version // empty' 2>/dev/null || true)"
            if [ -z "$VER" ]; then
              VER="$(curl -fsSL --http1.1 --retry 3 --retry-delay 2 "https://downloads.openwrt.org/releases/" 2>/dev/null | grep -Eo 'href="[0-9]+\.[0-9]+\.[0-9]+/' | sed -E 's/^href="([^/]+)\//\1/' | sort -V | tail -n 1 || true)"
            fi
            if [ -z "$VER" ]; then
              VER="${OPENWRT_FALLBACK_VERSION}"
            fi
          fi
          if ! printf '%s' "$VER" | grep -Eq '^[0-9]+\.[0-9]+(\.[0-9]+)?(-rc[0-9]+)?$'; then
            echo "ERROR: Invalid resolved OpenWrt version '$VER'"
            exit 1
          fi
          echo "OPENWRT_VER=${VER}" >> "$GITHUB_ENV"
          echo "Resolved OpenWrt SDK version: ${VER}"

      - name: Download and verify OpenWrt ${{ env.OPENWRT_VER }} x86/64 SDK
        run: |
          BASE_URL="https://downloads.openwrt.org/releases/${OPENWRT_VER}/targets/${OPENWRT_TARGET}/${OPENWRT_SUBTARGET}"
          curl -fsSL --http1.1 --retry 5 --retry-delay 3 --retry-all-errors "${BASE_URL}/sha256sums" -o sha256sums
          SDK_TAR=$(awk '/openwrt-sdk-.*-x86-64.*\.(tar\.zst|tar\.xz)$/{print $2; exit}' sha256sums | sed 's/^\*//')
          if [ -z "$SDK_TAR" ]; then
            echo "Failed to resolve SDK filename from sha256sums"
            exit 1
          fi
          echo "Resolved SDK: ${SDK_TAR}"
          EXPECTED_SHA=$(awk -v f="${SDK_TAR}" '$2 == f || $2 == "*" f {print $1; exit}' sha256sums)
          if [ -z "$EXPECTED_SHA" ]; then
            echo "Failed to resolve SHA256 for ${SDK_TAR}"
            exit 1
          fi
          curl -fsSL --http1.1 --retry 5 --retry-delay 3 --retry-all-errors --connect-timeout 15 --max-time 600 "${BASE_URL}/${SDK_TAR}" -o "${SDK_TAR}"
          echo "${EXPECTED_SHA}  ${SDK_TAR}" | sha256sum -c -
          mkdir -p openwrt-sdk
          tar -xf "${SDK_TAR}" -C openwrt-sdk --strip-components=1
          rm -f "${SDK_TAR}"

      - name: Configure feeds and stage luci-app-cfip
        env:
          INPUT_RELEASE_TAG: ${{ inputs.release_tag }}
        run: |
          cd openwrt-sdk
          ./scripts/feeds update base packages luci
          ./scripts/feeds install -a
          mkdir -p "package/${PKG_NAME}"
          rsync -a --exclude='.git' --exclude='.github' --exclude='tests' --exclude='install.sh' --exclude='install-mirror.sh' ../src-repo/ "package/${PKG_NAME}/"
          RAW_TAG="${INPUT_RELEASE_TAG}"
          if [ -z "$RAW_TAG" ] && [ "${GITHUB_REF#refs/tags/}" != "$GITHUB_REF" ]; then
            RAW_TAG="${GITHUB_REF#refs/tags/}"
          fi
          if [ -n "$RAW_TAG" ]; then
            BUILD_VER="${RAW_TAG#v}"
            if ! printf '%s' "$BUILD_VER" | grep -Eq '^[0-9]+(\.[0-9]+)*(-r[0-9]+)?$'; then
              echo "ERROR: Invalid version from tag '$RAW_TAG'"
              exit 1
            fi
            BUILD_VER="${BUILD_VER%%-r*}"
            sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=${BUILD_VER}/" "package/${PKG_NAME}/Makefile"
          fi
          FINAL_VER=$(awk -F':=' '/^PKG_VERSION:=/{print $2; exit}' "package/${PKG_NAME}/Makefile")
          echo "RESOLVED_TAG=v${FINAL_VER}" >> "$GITHUB_ENV"
          echo "Building package version: ${FINAL_VER}"
          chmod +x "package/${PKG_NAME}/root/etc/init.d/cfip"
          chmod +x "package/${PKG_NAME}/root/etc/uci-defaults/99_cfip"
          chmod +x "package/${PKG_NAME}/root/usr/libexec/rpcd/luci.cfip"
          chmod +x "package/${PKG_NAME}/root/usr/libexec/cfip/"*.sh

      - name: Build APK package
        run: |
          cd openwrt-sdk
          cat > .config <<EOF
          CONFIG_ALL_NONSHARED=n
          CONFIG_ALL_KMODS=n
          CONFIG_ALL=n
          CONFIG_AUTOREMOVE=n
          CONFIG_PACKAGE_${PKG_NAME}=m
          EOF
          make defconfig
          make "package/${PKG_NAME}/compile" -j"$(nproc)" V=s
          mkdir -p ../dist
          find bin/ -type f \( -name "${PKG_NAME}*.apk" -o -name "${PKG_NAME}*.ipk" \) -exec cp -v {} ../dist/ \;
          ls -la ../dist/
          if ! ls ../dist/${PKG_NAME}*.apk >/dev/null 2>&1; then
            echo "ERROR: No .apk package produced!"
            exit 1
          fi

      - name: Sign APK package with OpenWrt apk adbsign
        env:
          APK_SIGN_KEY: ${{ secrets.APK_SIGN_KEY }}
        run: |
          APK_BIN="$(pwd)/openwrt-sdk/staging_dir/host/bin/apk"
          if [ ! -x "$APK_BIN" ]; then
            echo "ERROR: host apk tool not found at $APK_BIN"
            exit 1
          fi
          KEY_DIR="$(pwd)/sign_keys"
          PUB_DIR="$(pwd)/pub_keys"
          mkdir -p "$KEY_DIR" "$PUB_DIR"
          chmod 0700 "$KEY_DIR"
          if [ -n "$APK_SIGN_KEY" ]; then
            printf '%s\n' "$APK_SIGN_KEY" > "${KEY_DIR}/private.pem"
            echo "Using persistent APK_SIGN_KEY from GitHub Secrets"
          else
            echo "WARNING: secrets.APK_SIGN_KEY is not set; generating ephemeral keypair for this build"
            openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out "${KEY_DIR}/private.pem"
          fi
          chmod 0600 "${KEY_DIR}/private.pem"
          openssl pkey -in "${KEY_DIR}/private.pem" -pubout -out "${PUB_DIR}/luci-app-cfip.pem"
          cp "${PUB_DIR}/luci-app-cfip.pem" dist/luci-app-cfip.pem
          for pkg in dist/${PKG_NAME}*.apk; do
            echo "Signing $pkg..."
            "$APK_BIN" adbsign --allow-untrusted --sign-key "${KEY_DIR}/private.pem" "$pkg"
            VERIFY_OUT="$("$APK_BIN" verify --keys-dir "$PUB_DIR" "$pkg" 2>&1)"
            echo "$VERIFY_OUT"
            if printf '%s' "$VERIFY_OUT" | grep -qiE 'UNTRUSTED|ERROR|bad signature'; then
              echo "ERROR: Signature verification failed for $pkg"
              exit 1
            fi
          done
          rm -rf "$KEY_DIR"

      - name: Upload APK & Public Key Artifact
        uses: actions/upload-artifact@v4
        with:
          name: luci-app-cfip-openwrt-${{ env.OPENWRT_VER }}
          path: dist/*

      - name: Publish GitHub Release
        if: ${{ startsWith(github.ref, 'refs/tags/v') || inputs.publish_release }}
        uses: softprops/action-gh-release@v2
        with:
          tag_name: ${{ startsWith(github.ref, 'refs/tags/v') && github.ref_name || env.RESOLVED_TAG }}
          files: dist/*
          generate_release_notes: true

````

## File: install.sh
````sh
#!/bin/sh
set -eu

REPO="${REPO:-sammy0101/luci-app-cfip}"
MIRROR="${MIRROR:-}"
if [ -n "$MIRROR" ]; then
	MIRROR="${MIRROR%/}/"
fi

TMP_JSON="/tmp/cfip_rel.$$.json"
TMP_HTML="/tmp/cfip_rel.$$.html"
TMP_ASSETS="/tmp/cfip_assets.$$.html"
TMP_PEM="/tmp/cfip_pub.$$.pem"
TMP_APK="/tmp/luci-app-cfip.$$.apk"

cleanup() {
	rm -f "$TMP_JSON" "$TMP_HTML" "$TMP_ASSETS" "$TMP_PEM" "$TMP_APK"
}
trap cleanup EXIT INT TERM

APK_URL=""
PEM_URL=""

echo "[1/4] Fetching latest release metadata from GitHub..."
if wget -qO "$TMP_JSON" "${MIRROR}https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null; then
	APK_URL="$(awk -F'"' '/"browser_download_url":/ && $4 ~ /\.apk$/ {print $4; exit}' "$TMP_JSON")"
	PEM_URL="$(awk -F'"' '/"browser_download_url":/ && $4 ~ /luci-app-cfip\.pem$/ {print $4; exit}' "$TMP_JSON")"
fi

if [ -z "$APK_URL" ]; then
	if wget -qO "$TMP_HTML" "${MIRROR}https://github.com/${REPO}/releases/latest" 2>/dev/null; then
		TAG="$(awk '
		match($0, /releases\/tag\/(v?[0-9][0-9A-Za-z._-]*)/) {
			s = substr($0, RSTART + 13, RLENGTH - 13)
			sub(/["'\''?#].*/, "", s)
			if (s != "") { print s; exit }
		}' "$TMP_HTML")"
		if [ -n "$TAG" ]; then
			if wget -qO "$TMP_ASSETS" "${MIRROR}https://github.com/${REPO}/releases/expanded_assets/${TAG}" 2>/dev/null; then
				APK_PATH="$(awk -v repo="$REPO" '
				match($0, "/" repo "/releases/download/[^\"'\''<> ]+\\.apk") {
					print substr($0, RSTART, RLENGTH); exit
				}' "$TMP_ASSETS")"
				PEM_PATH="$(awk -v repo="$REPO" '
				match($0, "/" repo "/releases/download/[^\"'\''<> ]+/luci-app-cfip\\.pem") {
					print substr($0, RSTART, RLENGTH); exit
				}' "$TMP_ASSETS")"
				[ -n "$APK_PATH" ] && APK_URL="https://github.com${APK_PATH}"
				[ -n "$PEM_PATH" ] && PEM_URL="https://github.com${PEM_PATH}"
			fi
			if [ -z "$APK_URL" ]; then
				VER="${TAG#v}"
				APK_URL="https://github.com/${REPO}/releases/download/${TAG}/luci-app-cfip-${VER}-r1.apk"
				PEM_URL="https://github.com/${REPO}/releases/download/${TAG}/luci-app-cfip.pem"
			fi
		fi
	fi
fi

if [ -z "$APK_URL" ]; then
	echo "ERROR: Could not find .apk asset in latest release."
	exit 1
fi

if [ -n "$PEM_URL" ]; then
	echo "[2/4] Importing APK signing public key..."
	mkdir -p /etc/apk/keys
	if wget -qO "$TMP_PEM" "${MIRROR}${PEM_URL}" 2>/dev/null && grep -q "BEGIN PUBLIC KEY" "$TMP_PEM"; then
		mv "$TMP_PEM" /etc/apk/keys/luci-app-cfip.pem
		grep -qxF '/etc/apk/keys/luci-app-cfip.pem' /etc/sysupgrade.conf 2>/dev/null || \
			echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
	else
		echo "WARNING: Downloaded .pem file invalid or unavailable; skipping key import."
	fi
fi

echo "[3/4] Downloading package: ${APK_URL}"
wget -O "$TMP_APK" "${MIRROR}${APK_URL}"

echo "[4/4] Installing package via apk..."
apk update
if [ -f /etc/apk/keys/luci-app-cfip.pem ] && [ -n "$PEM_URL" ]; then
	apk add "$TMP_APK"
else
	apk add --allow-untrusted "$TMP_APK"
fi

/etc/init.d/rpcd reload >/dev/null 2>&1 || true
/etc/init.d/cfip enable >/dev/null 2>&1 || true
/etc/init.d/cfip reload >/dev/null 2>&1 || /etc/init.d/cfip start >/dev/null 2>&1 || true
echo "Done! Refresh LuCI and open: Services -> CF IP 優選"

````

## File: root/usr/libexec/rpcd/luci.cfip
````cfip
#!/bin/sh

# shellcheck disable=SC1091
. /usr/share/libubox/jshn.sh
# shellcheck disable=SC1091
. /usr/libexec/cfip/common.sh
# shellcheck disable=SC1091
. /usr/libexec/cfip/update.sh

cfip_download_cfst() {
	local arch="$1"
	local bin_path proxy dl_url tmp_tgz tmp_dir extracted found_files

	case "$arch" in
		amd64|arm64|armv7|armv6|armv5|386|mips|mipsle|mips64|mips64le) ;;
		*)
			json_init
			json_add_boolean "ok" 0
			json_add_string "message" "Unsupported architecture"
			json_dump
			return 0
			;;
	esac

	bin_path="$(cfip_uci_get cfst_bin '/usr/bin/cfst')"
	proxy="$(cfip_get_github_proxy)"

	dl_url="https://github.com/XIU2/CloudflareSpeedTest/releases/latest/download/cfst_linux_${arch}.tar.gz"
	if [ -n "$proxy" ]; then
		dl_url="${proxy%/}/${dl_url}"
	fi

	tmp_tgz="/tmp/cfst_dl.$$.tar.gz"
	tmp_dir="/tmp/cfst_ext.$$"
	mkdir -p "$tmp_dir" "$(dirname "$bin_path")"

	if ! curl -fsSL --connect-timeout 15 --max-time 120 "$dl_url" -o "$tmp_tgz" >/dev/null 2>&1; then
		rm -rf "$tmp_tgz" "$tmp_dir"
		cfip_log ERROR "Failed to download cfst ($arch) from $dl_url"
		json_init
		json_add_boolean "ok" 0
		json_add_string "message" "Download failed; check network or proxy"
		json_dump
		return 0
	fi

	if ! tar -xzf "$tmp_tgz" -C "$tmp_dir" >/dev/null 2>&1; then
		rm -rf "$tmp_tgz" "$tmp_dir"
		cfip_log ERROR "Failed to extract cfst archive"
		json_init
		json_add_boolean "ok" 0
		json_add_string "message" "Archive extraction failed"
		json_dump
		return 0
	fi

	extracted="$(find "$tmp_dir" -type f \( -name "cfst" -o -name "CloudflareST" \) | head -n 1)"
	if [ -z "$extracted" ]; then
		extracted="$(find "$tmp_dir" -type f -name "cfst_*" ! -name "*.sh" ! -name "*.txt" ! -name "*.md" ! -name "*.csv" ! -name "*.tar.gz" | head -n 1)"
	fi

	if [ -z "$extracted" ]; then
		found_files="$(find "$tmp_dir" -type f | tr '\n' ' ')"
		cfip_log ERROR "cfst binary not found in archive; files: ${found_files:-none}"
		rm -rf "$tmp_tgz" "$tmp_dir"
		json_init
		json_add_boolean "ok" 0
		json_add_string "message" "cfst binary not found in archive (${found_files:-empty})"
		json_dump
		return 0
	fi

	chmod 0755 "$extracted"
	mv "$extracted" "$bin_path"
	rm -rf "$tmp_tgz" "$tmp_dir"
	cfip_log INFO "Installed cfst ($arch) to $bin_path via ${proxy:-direct}"

	json_init
	json_add_boolean "ok" 1
	json_add_string "message" "Installed cfst ($arch) to $bin_path"
	json_dump
}

case "$1" in
	list)
		cat <<-EOF
		{
			"get_status": {},
			"get_results": {},
			"get_log": {},
			"run_now": {},
			"stop_now": {},
			"sync_github": {},
			"download_cfst": { "arch": "str" },
			"clear_log": {},
			"check_update": {},
			"get_update_status": {},
			"self_update": {}
		}
		EOF
		;;
	call)
		read -r input || true
		case "$2" in
			get_status)
				cfip_reconcile_stale_state
				cfst_bin="$(cfip_uci_get cfst_bin '/usr/bin/cfst')"
				out_file="$(cfip_uci_get output_file '/etc/cfip/best_ips.txt')"
				direct_connect="$(cfip_uci_get direct_connect '1')"
				case "$direct_connect" in
					1|true) direct_connect=1 ;;
					*) direct_connect=0 ;;
				esac
				wan_dev="$(cfip_detect_wan_dev)"
				pkg_version="$(cfip_get_installed_version)"
				cfst_ready=0
				[ -x "$cfst_bin" ] && cfst_ready=1

				running=0
				phase="idle"
				last_run=""
				last_count=0
				last_sync_status="never"
				last_sync_time=""
				last_error=""

				if [ -s "$CFIP_STATE_FILE" ]; then
					running="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.running' 2>/dev/null || echo 0)"
					[ "$running" = "true" ] && running=1
					[ "$running" = "false" ] && running=0
					phase="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.phase' 2>/dev/null || echo 'idle')"
					last_run="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_run' 2>/dev/null || echo '')"
					last_count="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_count' 2>/dev/null || echo 0)"
					case "$last_count" in ''|*[!0-9]*) last_count=0 ;; esac
					last_sync_status="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_status' 2>/dev/null || echo 'never')"
					last_sync_time="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_sync_time' 2>/dev/null || echo '')"
					last_error="$(jsonfilter -i "$CFIP_STATE_FILE" -e '@.last_error' 2>/dev/null || echo '')"
				fi

				json_init
				json_add_boolean "running" "$running"
				json_add_string "phase" "$phase"
				json_add_string "pkg_version" "$pkg_version"
				json_add_boolean "cfst_ready" "$cfst_ready"
				json_add_string "cfst_bin" "$cfst_bin"
				json_add_string "output_file" "$out_file"
				json_add_boolean "direct_connect" "$direct_connect"
				json_add_string "wan_dev" "$wan_dev"
				json_add_string "last_run" "$last_run"
				json_add_int "last_count" "${last_count:-0}"
				json_add_string "last_sync_status" "$last_sync_status"
				json_add_string "last_sync_time" "$last_sync_time"
				json_add_string "last_error" "$last_error"
				json_dump
				;;
			get_results)
				if [ -s "$CFIP_RESULTS_FILE" ]; then
					cat "$CFIP_RESULTS_FILE"
				else
					echo '{"updated_at":"","count":0,"items":[]}'
				fi
				;;
			get_log)
				content=""
				if [ -f "$CFIP_LOG_FILE" ]; then
					content="$(tail -n 250 "$CFIP_LOG_FILE" 2>/dev/null || true)"
				fi
				json_init
				json_add_string "log" "$content"
				json_dump
				;;
			run_now)
				/usr/libexec/cfip/run.sh force </dev/null >/dev/null 2>&1 &
				json_init
				json_add_boolean "started" 1
				json_add_string "message" "Optimization started in background"
				json_dump
				;;
			stop_now)
				cfip_stop_task
				json_init
				json_add_boolean "ok" 1
				json_add_string "message" "Optimization task stopped"
				json_dump
				;;
			sync_github)
				/usr/libexec/cfip/run.sh sync_only </dev/null >/dev/null 2>&1 &
				json_init
				json_add_boolean "started" 1
				json_add_string "message" "GitHub sync started in background"
				json_dump
				;;
			download_cfst)
				req_arch="$(printf '%s' "$input" | jsonfilter -e '@.arch' 2>/dev/null || true)"
				[ -z "$req_arch" ] && req_arch="$(cfip_uci_get cfst_arch 'amd64')"
				cfip_download_cfst "$req_arch"
				;;
			clear_log)
				: > "$CFIP_LOG_FILE" 2>/dev/null || true
				json_init
				json_add_boolean "ok" 1
				json_dump
				;;
			check_update)
				cfip_check_update
				;;
			get_update_status)
				if [ -s "$CFIP_UPDATE_STATE_FILE" ]; then
					cat "$CFIP_UPDATE_STATE_FILE"
				else
					echo '{"updating":false,"status":"idle","current_version":"","latest_version":"","message":""}'
				fi
				;;
			self_update)
				/usr/libexec/cfip/update.sh apply </dev/null >/dev/null 2>&1 &
				json_init
				json_add_boolean "started" 1
				json_add_string "message" "Update started in background"
				json_dump
				;;
			*)
				echo '{"error":"Method not found"}'
				;;
		esac
		;;
esac

````

## File: root/usr/libexec/cfip/update.sh
````sh
#!/bin/sh

export CFIP_UPDATE_REPO="${CFIP_UPDATE_REPO:-sammy0101/luci-app-cfip}"
export CFIP_UPDATE_STATE_FILE="${CFIP_RUN_DIR:-/var/run/cfip}/update_state.json"
export CFIP_UPDATE_LOCK_DIR="${CFIP_RUN_DIR:-/var/run/cfip}/update.lock"
export CFIP_APK_KEY_FILE="${CFIP_APK_KEY_FILE:-/etc/apk/keys/luci-app-cfip.pem}"
export CFIP_SYSUPGRADE_FILE="${CFIP_SYSUPGRADE_FILE:-/etc/sysupgrade.conf}"
export CFIP_INIT_CFIP="${CFIP_INIT_CFIP:-/etc/init.d/cfip}"
export CFIP_INIT_RPCD="${CFIP_INIT_RPCD:-/etc/init.d/rpcd}"
export CFIP_TMP_DIR="${CFIP_TMP_DIR:-/tmp}"

cfip_get_installed_version() {
	local ver=""
	if command -v apk >/dev/null 2>&1; then
		ver="$(apk list --installed --manifest luci-app-cfip 2>/dev/null | awk '$1 == "luci-app-cfip" { print $2; exit }' || true)"
		if [ -z "$ver" ]; then
			ver="$(apk list -I luci-app-cfip 2>/dev/null | awk '
			/^luci-app-cfip-/ {
				s = $1
				sub(/^luci-app-cfip-/, "", s)
				print s
				exit
			}' || true)"
		fi
	fi
	ver="${ver#v}"
	ver="${ver%%-r*}"
	printf '%s' "${ver:-unknown}"
}

cfip_ver_gt() {
	local a="${1#v}"
	local b="${2#v}"
	a="${a%%-r*}"
	b="${b%%-r*}"
	[ -z "$a" ] && return 1
	case "$b" in
		''|unknown) return 0 ;;
	esac
	awk -v a="$a" -v b="$b" '
	BEGIN {
		na = split(a, pa, ".")
		nb = split(b, pb, ".")
		n = (na > nb) ? na : nb
		for (i = 1; i <= n; i++) {
			va = (i <= na) ? (pa[i] + 0) : 0
			vb = (i <= nb) ? (pb[i] + 0) : 0
			if (va > vb) exit 0
			if (va < vb) exit 1
		}
		exit 1
	}'
}

cfip_apply_gh_proxy() {
	local url="$1"
	local proxy="$2"
	if [ -n "$proxy" ] && [ -n "$url" ]; then
		printf '%s/%s' "${proxy%/}" "$url"
	else
		printf '%s' "$url"
	fi
}

cfip_write_update_state() {
	local updating="$1"
	local status="$2"
	local cur_ver="$3"
	local latest_ver="$4"
	local msg="$5"
	local tmp_file="${CFIP_UPDATE_STATE_FILE}.tmp.$$"

	case "$updating" in
		1|true) updating=1 ;;
		*) updating=0 ;;
	esac

	cfip_init_dirs
	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_boolean "updating" "$updating"
	json_add_string "status" "$status"
	json_add_string "current_version" "$cur_ver"
	json_add_string "latest_version" "$latest_ver"
	json_add_string "message" "$(cfip_redact_text "$msg")"
	json_dump > "$tmp_file"
	mv "$tmp_file" "$CFIP_UPDATE_STATE_FILE"
}

cfip_resolve_release_from_html() {
	local repo="$1"
	local proxy="$2"
	local out_file="$3"
	local tmp_html="${CFIP_RUN_DIR}/upd_rel.$$.html"
	local tmp_assets="${CFIP_RUN_DIR}/upd_assets.$$.html"
	local rel_url tag assets_url apk_path pem_path apk_url="" pem_url="" ver

	rel_url="$(cfip_apply_gh_proxy "https://github.com/${repo}/releases/latest" "$proxy")"
	if ! curl -fsSL --connect-timeout 10 --max-time 25 "$rel_url" -o "$tmp_html" 2>/dev/null || [ ! -s "$tmp_html" ]; then
		rm -f "$tmp_html" "$tmp_assets"
		return 1
	fi

	tag="$(awk '
	match($0, /releases\/tag\/(v?[0-9][0-9A-Za-z._-]*)/) {
		s = substr($0, RSTART + 13, RLENGTH - 13)
		sub(/["'\''?#<].*/, "", s)
		if (s != "") { print s; exit }
	}' "$tmp_html")"

	if [ -z "$tag" ]; then
		rm -f "$tmp_html" "$tmp_assets"
		return 1
	fi

	assets_url="$(cfip_apply_gh_proxy "https://github.com/${repo}/releases/expanded_assets/${tag}" "$proxy")"
	if curl -fsSL --connect-timeout 10 --max-time 25 "$assets_url" -o "$tmp_assets" 2>/dev/null && [ -s "$tmp_assets" ]; then
		apk_path="$(awk -v repo="$repo" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+\\.apk") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$tmp_assets")"
		pem_path="$(awk -v repo="$repo" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+/luci-app-cfip\\.pem") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$tmp_assets")"
		[ -n "$apk_path" ] && apk_url="https://github.com${apk_path}"
		[ -n "$pem_path" ] && pem_url="https://github.com${pem_path}"
	fi

	if [ -z "$apk_url" ]; then
		ver="${tag#v}"
		apk_url="https://github.com/${repo}/releases/download/${tag}/luci-app-cfip-${ver}-r1.apk"
		pem_url="https://github.com/${repo}/releases/download/${tag}/luci-app-cfip.pem"
	fi

	rm -f "$tmp_html" "$tmp_assets"
	printf '%s|%s|%s\n' "${tag#v}" "$apk_url" "$pem_url" > "$out_file"
	return 0
}

cfip_resolve_release_from_api() {
	local repo="$1"
	local proxy="$2"
	local out_file="$3"
	local tmp_json="${CFIP_RUN_DIR}/upd_rel.$$.json"
	local api_url tag apk_url pem_url

	api_url="$(cfip_apply_gh_proxy "https://api.github.com/repos/${repo}/releases/latest" "$proxy")"
	if ! curl -fsSL --connect-timeout 10 --max-time 20 "$api_url" -o "$tmp_json" 2>/dev/null || [ ! -s "$tmp_json" ]; then
		rm -f "$tmp_json"
		return 1
	fi

	tag="$(jsonfilter -i "$tmp_json" -e '@.tag_name' 2>/dev/null || true)"
	apk_url="$(awk -F'"' '{
		for (i = 1; i <= NF; i++) {
			if ($i == "browser_download_url" && (i + 2) <= NF && $(i + 2) ~ /\.apk$/) {
				print $(i + 2); exit
			}
		}
	}' "$tmp_json")"
	pem_url="$(awk -F'"' '{
		for (i = 1; i <= NF; i++) {
			if ($i == "browser_download_url" && (i + 2) <= NF && $(i + 2) ~ /luci-app-cfip\.pem$/) {
				print $(i + 2); exit
			}
		}
	}' "$tmp_json")"

	rm -f "$tmp_json"
	if [ -z "$tag" ] || [ -z "$apk_url" ]; then
		return 1
	fi

	printf '%s|%s|%s\n' "${tag#v}" "$apk_url" "$pem_url" > "$out_file"
	return 0
}

cfip_resolve_latest_release() {
	local repo="${1:-$CFIP_UPDATE_REPO}"
	local proxy="${2:-}"
	local out_file="$3"

	cfip_init_dirs
	if [ -n "$proxy" ]; then
		cfip_resolve_release_from_html "$repo" "$proxy" "$out_file" && return 0
		cfip_resolve_release_from_api "$repo" "$proxy" "$out_file" && return 0
	else
		cfip_resolve_release_from_api "$repo" "" "$out_file" && return 0
		cfip_resolve_release_from_html "$repo" "" "$out_file" && return 0
	fi
	return 1
}

cfip_check_update() {
	local repo="$CFIP_UPDATE_REPO"
	local proxy cur_ver res_file raw_line latest_ver raw_apk raw_pem apk_url pem_url has_update=0

	cur_ver="$(cfip_get_installed_version)"
	proxy="$(cfip_get_github_proxy)"
	cfip_init_dirs
	res_file="${CFIP_RUN_DIR}/upd_check.$$.txt"

	if ! cfip_resolve_latest_release "$repo" "$proxy" "$res_file"; then
		rm -f "$res_file"
		# shellcheck disable=SC1091
		. /usr/share/libubox/jshn.sh
		json_init
		json_add_boolean "ok" 0
		json_add_string "current_version" "$cur_ver"
		json_add_string "mirror" "$proxy"
		json_add_string "message" "Failed to fetch release info; check network or GitHub mirror"
		json_dump
		return 0
	fi

	raw_line="$(cat "$res_file" 2>/dev/null || true)"
	rm -f "$res_file"

	latest_ver="$(printf '%s' "$raw_line" | awk -F'|' '{print $1}')"
	raw_apk="$(printf '%s' "$raw_line" | awk -F'|' '{print $2}')"
	raw_pem="$(printf '%s' "$raw_line" | awk -F'|' '{print $3}')"
	apk_url="$(cfip_apply_gh_proxy "$raw_apk" "$proxy")"
	pem_url="$(cfip_apply_gh_proxy "$raw_pem" "$proxy")"

	if cfip_ver_gt "$latest_ver" "$cur_ver"; then
		has_update=1
	fi

	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_boolean "ok" 1
	json_add_boolean "has_update" "$has_update"
	json_add_string "current_version" "$cur_ver"
	json_add_string "latest_version" "$latest_ver"
	json_add_string "apk_url" "$apk_url"
	json_add_string "pem_url" "$pem_url"
	json_add_string "mirror" "$proxy"
	json_add_string "message" "$([ "$has_update" = "1" ] && printf 'New version available: v%s' "$latest_ver" || printf 'Already up to date (v%s)' "$cur_ver")"
	json_dump
}

cfip_run_self_update() {
	local repo="$CFIP_UPDATE_REPO"
	local proxy cur_ver res_file raw_line latest_ver raw_apk raw_pem apk_url pem_url
	local tmp_pem tmp_apk lock_pid_file old_pid key_ok=0 rc=1

	cfip_init_dirs
	lock_pid_file="${CFIP_UPDATE_LOCK_DIR}/pid"
	if ! mkdir "$CFIP_UPDATE_LOCK_DIR" 2>/dev/null; then
		if [ -f "$lock_pid_file" ]; then
			old_pid="$(cat "$lock_pid_file" 2>/dev/null || true)"
			if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
				return 0
			fi
		fi
		rm -rf "$CFIP_UPDATE_LOCK_DIR"
		mkdir "$CFIP_UPDATE_LOCK_DIR" 2>/dev/null || return 1
	fi
	printf '%s\n' "$$" > "$lock_pid_file"

	cur_ver="$(cfip_get_installed_version)"
	proxy="$(cfip_get_github_proxy)"
	res_file="${CFIP_RUN_DIR}/upd_apply.$$.txt"
	tmp_pem="${CFIP_TMP_DIR}/cfip_upd_pub.$$.pem"
	tmp_apk="${CFIP_TMP_DIR}/luci-app-cfip-upd.$$.apk"

	cfip_write_update_state 1 "checking" "$cur_ver" "" "Checking latest release via ${proxy:-direct}..."
	if ! cfip_resolve_latest_release "$repo" "$proxy" "$res_file"; then
		cfip_log ERROR "Self-update check failed (mirror=${proxy:-direct})"
		cfip_write_update_state 0 "failed" "$cur_ver" "" "Failed to resolve latest release; check network or mirror"
		rm -f "$res_file" "$tmp_pem" "$tmp_apk"
		rm -rf "$CFIP_UPDATE_LOCK_DIR"
		return 1
	fi

	raw_line="$(cat "$res_file" 2>/dev/null || true)"
	latest_ver="$(printf '%s' "$raw_line" | awk -F'|' '{print $1}')"
	raw_apk="$(printf '%s' "$raw_line" | awk -F'|' '{print $2}')"
	raw_pem="$(printf '%s' "$raw_line" | awk -F'|' '{print $3}')"
	apk_url="$(cfip_apply_gh_proxy "$raw_apk" "$proxy")"
	pem_url="$(cfip_apply_gh_proxy "$raw_pem" "$proxy")"

	cfip_write_update_state 1 "downloading" "$cur_ver" "$latest_ver" "Downloading luci-app-cfip v${latest_ver}..."
	cfip_log INFO "Self-update downloading v${latest_ver} from ${apk_url}"

	if [ -n "$pem_url" ]; then
		if curl -fsSL --connect-timeout 10 --max-time 30 "$pem_url" -o "$tmp_pem" 2>/dev/null && grep -q "BEGIN PUBLIC KEY" "$tmp_pem"; then
			mkdir -p "$(dirname "$CFIP_APK_KEY_FILE")"
			mv "$tmp_pem" "$CFIP_APK_KEY_FILE"
			if [ -f "$CFIP_SYSUPGRADE_FILE" ]; then
				grep -qxF "$CFIP_APK_KEY_FILE" "$CFIP_SYSUPGRADE_FILE" 2>/dev/null || \
					printf '%s\n' "$CFIP_APK_KEY_FILE" >> "$CFIP_SYSUPGRADE_FILE"
			fi
			key_ok=1
		fi
	fi

	if ! curl -fsSL --connect-timeout 15 --max-time 120 "$apk_url" -o "$tmp_apk" 2>/dev/null || [ ! -s "$tmp_apk" ]; then
		cfip_log ERROR "Self-update failed to download APK from $apk_url"
		cfip_write_update_state 0 "failed" "$cur_ver" "$latest_ver" "APK download failed; check network or GitHub mirror"
		rm -f "$res_file" "$tmp_pem" "$tmp_apk"
		rm -rf "$CFIP_UPDATE_LOCK_DIR"
		return 1
	fi

	cfip_write_update_state 1 "installing" "$cur_ver" "$latest_ver" "Installing v${latest_ver} via apk..."
	if [ "$key_ok" = "1" ] && [ -f "$CFIP_APK_KEY_FILE" ]; then
		if apk add --no-network "$tmp_apk" >/dev/null 2>&1 || { apk update >/dev/null 2>&1 && apk add "$tmp_apk" >/dev/null 2>&1; }; then
			rc=0
		fi
	else
		if apk add --no-network --allow-untrusted "$tmp_apk" >/dev/null 2>&1 || { apk update >/dev/null 2>&1 && apk add --allow-untrusted "$tmp_apk" >/dev/null 2>&1; }; then
			rc=0
		fi
	fi

	rm -f "$res_file" "$tmp_pem" "$tmp_apk"
	rm -rf "$CFIP_UPDATE_LOCK_DIR"

	if [ "$rc" -eq 0 ]; then
		cfip_log INFO "Self-updated luci-app-cfip from v${cur_ver} to v${latest_ver} via ${proxy:-direct}"
		cfip_write_update_state 0 "done" "$latest_ver" "$latest_ver" "Updated to v${latest_ver}"
		[ -x "$CFIP_INIT_CFIP" ] && "$CFIP_INIT_CFIP" reload >/dev/null 2>&1 || true
		[ -x "$CFIP_INIT_RPCD" ] && "$CFIP_INIT_RPCD" reload >/dev/null 2>&1 || true
		return 0
	else
		cfip_log ERROR "Self-update apk installation failed for v${latest_ver}"
		cfip_write_update_state 0 "failed" "$cur_ver" "$latest_ver" "apk add failed; check system storage or log"
		return 1
	fi
}

case "${1:-}" in
	apply)
		SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
		# shellcheck disable=SC1091
		. "${SCRIPT_DIR}/common.sh"
		trap 'rm -rf "$CFIP_UPDATE_LOCK_DIR"' EXIT INT TERM
		cfip_run_self_update
		;;
esac

````

## File: root/usr/libexec/cfip/gh_sync.sh
````sh
#!/bin/sh

cfip_sync_github() {
	local file_path="$1"
	local force="${2:-0}"
	local enabled repo branch remote_path token proxy commit_msg skip_unchanged

	enabled="$(cfip_uci_get github_enabled '0')"
	if [ "$enabled" != "1" ] && [ "$force" != "1" ]; then
		cfip_log INFO "GitHub sync is disabled; skipping upload"
		return 0
	fi

	repo="$(cfip_uci_get github_repo '')"
	branch="$(cfip_uci_get github_branch 'main')"
	remote_path="$(cfip_uci_get github_path 'best_ips.txt')"
	token="$(cfip_uci_get github_token '')"
	proxy="$(cfip_uci_get github_upload_proxy '')"
	commit_msg="$(cfip_uci_get commit_message 'chore(cfip): update best Cloudflare IPs')"
	skip_unchanged="$(cfip_uci_get skip_unchanged '1')"

	export CFIP_SECRET_TOKEN="$token"

	if [ ! -s "$file_path" ]; then
		cfip_log ERROR "Circuit breaker: refusing to upload empty or missing file ($file_path)"
		return 1
	fi

	if [ -z "$repo" ] || [ -z "$token" ] || [ -z "$remote_path" ]; then
		cfip_log ERROR "GitHub sync config incomplete (repo, path, or token missing)"
		return 1
	fi

	remote_path="${remote_path#/}"
	local api_base="https://api.github.com"
	if [ -n "$proxy" ]; then
		case "$proxy" in
			https://*)
				api_base="${proxy%/}"
				;;
			*)
				cfip_log ERROR "Refusing insecure github_upload_proxy (must use https://): $proxy"
				return 1
				;;
		esac
	fi

	local api_url="${api_base}/repos/${repo}/contents/${remote_path}"
	local hdr_file="${CFIP_RUN_DIR}/gh_headers.$$"
	local get_body="${CFIP_RUN_DIR}/gh_get.$$.json"
	local put_body="${CFIP_RUN_DIR}/gh_put.$$.json"
	local put_resp="${CFIP_RUN_DIR}/gh_resp.$$.json"

	cat > "$hdr_file" <<-EOF
		Accept: application/vnd.github+json
		Authorization: Bearer ${token}
		X-GitHub-Api-Version: 2022-11-28
		User-Agent: luci-app-cfip/1.0
	EOF
	chmod 0600 "$hdr_file"

	local local_b64
	local_b64="$(cfip_base64_encode < "$file_path" | tr -d '\r\n')"

	local get_code existing_sha="" remote_b64=""
	get_code="$(curl -sS --connect-timeout 10 --max-time 30 -o "$get_body" -w '%{http_code}' -H @"$hdr_file" "${api_url}?ref=${branch}" 2>/dev/null || true)"
	get_code="$(printf '%s' "$get_code" | tr -cd '0-9' | cut -c1-3)"
	[ -z "$get_code" ] && get_code="000"

	if [ "$get_code" = "200" ]; then
		existing_sha="$(jsonfilter -i "$get_body" -e '@.sha' 2>/dev/null || true)"
		remote_b64="$(jsonfilter -i "$get_body" -e '@.content' 2>/dev/null | tr -d '\r\n' || true)"
		if [ "$skip_unchanged" = "1" ] && [ -n "$remote_b64" ] && [ "$remote_b64" = "$local_b64" ]; then
			cfip_log INFO "Remote GitHub file ($repo:$remote_path) unchanged; skipping commit"
			rm -f "$hdr_file" "$get_body" "$put_body" "$put_resp"
			return 2
		fi
	elif [ "$get_code" != "404" ]; then
		cfip_log ERROR "GitHub GET failed with HTTP $get_code for ${repo}/${remote_path}"
		rm -f "$hdr_file" "$get_body" "$put_body" "$put_resp"
		return 1
	fi

	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_string "message" "$commit_msg"
	json_add_string "content" "$local_b64"
	json_add_string "branch" "$branch"
	if [ -n "$existing_sha" ]; then
		json_add_string "sha" "$existing_sha"
	fi
	json_dump > "$put_body"

	local put_code
	put_code="$(curl -sS --connect-timeout 10 --max-time 30 -X PUT -o "$put_resp" -w '%{http_code}' \
		-H @"$hdr_file" -H "Content-Type: application/json" \
		--data-binary "@$put_body" "$api_url" 2>/dev/null || true)"
	put_code="$(printf '%s' "$put_code" | tr -cd '0-9' | cut -c1-3)"
	[ -z "$put_code" ] && put_code="000"

	rm -f "$hdr_file" "$get_body" "$put_body"

	if [ "$put_code" = "200" ] || [ "$put_code" = "201" ]; then
		local new_sha
		new_sha="$(jsonfilter -i "$put_resp" -e '@.commit.sha' 2>/dev/null | cut -c1-7 || true)"
		cfip_log INFO "Uploaded $file_path to GitHub $repo ($branch:$remote_path) commit=${new_sha}"
		rm -f "$put_resp"
		return 0
	else
		local err_msg
		err_msg="$(jsonfilter -i "$put_resp" -e '@.message' 2>/dev/null || echo 'unknown error')"
		cfip_log ERROR "GitHub PUT failed (HTTP $put_code): $err_msg"
		rm -f "$put_resp"
		return 1
	fi
}

````

## File: root/usr/libexec/cfip/probe.sh
````sh
#!/bin/sh

CFIP_GLOBAL_COLOS="HKG,MFM,TPE,KHH,NRT,KIX,FUK,OKA,ICN,SIN,KUL,JHB,KCH,BKK,CNX,URT,MNL,CEB,CRK,CGY,CGK,DPS,JOG,MLG,HAN,SGN,DAD,PNH,VTE,BWN,GUM,ULN,DEL,BOM,BLR,MAA,HYD,CCU,AMD,PNQ,COK,CNN,CJB,IXC,JAI,LKO,PAT,BBI,AGR,KNU,NAG,BDQ,UDR,AIP,LUH,JRG,TEZ,DAC,CGP,CMB,MLE,KTM,PBH,ISB,KHI,LHE,NQZ,FRU,DYU,PKX,SHA,CAN,SZX,FUO,FOC,HAK,SJW,TNA,TAO,KHN,KWE,HGH,CZX,KMG,CGO,TYN,CSX,DLC,CKG,XFN,JXG,XIY,TEN,HYN,ACX,LYA,AVA,LHW,WUH,CGD,SJC,LAX,SFO,SMF,SAN,SEA,PDX,LAS,PHX,DEN,SLC,ABQ,HNL,ANC,ORD,DFW,IAH,AUS,SAT,OKC,MCI,STL,OMA,MSP,FSD,MEM,BNA,IAD,EWR,JFK,BOS,PHL,PIT,CLE,CMH,CVG,DTW,IND,CLT,RDU,ATL,MIA,TPA,JAX,TLH,BGR,ORF,RIC,YYZ,YUL,YVR,YYC,YWG,YXE,YHZ,MEX,GDL,QRO,MTY,GUA,SJU,KIN,SDQ,STI,BGI,LHR,MAN,DUB,AMS,BRU,LUX,CDG,LYS,MRS,BOD,FRA,MUC,DUS,TXL,HAM,STR,ZRH,GVA,VIE,BTS,PRG,WAW,WRO,BUD,OTP,SOF,BEG,ZAG,LJU,SKP,TIA,PRN,ATH,SKG,MAD,BCN,LIS,MXP,FCO,PMO,MLA,LCA,CPH,ARN,GOT,OSL,HEL,KEF,TLL,RIX,VNO,KBP,KIV,IST,ADB,TBS,ALA,AKX,DME,LED,MSQ,GRU,GIG,VCP,BSB,CNF,CWB,POA,FLN,FOR,REC,SSA,BEL,MAO,GYN,VIX,CGB,PMW,UDI,RAO,SJP,SJK,SOD,QWJ,ARU,CFC,XAP,JOI,NVT,JDO,CAW,EZE,COR,NQN,SCL,ARI,ASU,BOG,MDE,CLO,BAQ,LIM,UIO,GYE,LPB,PTY,SJO,TGU,SAP,GEO,PBM,POS,GND,DXB,DOH,BAH,KWI,MCT,DMM,RUH,JED,AMM,BEY,TLV,HFA,ZDM,BGW,BSR,EBL,ISU,NJF,XNH,GYD,LLK,EVN,JNB,CPT,DUR,GBE,WDH,HRE,MPM,LUN,LLW,TNR,MRU,RUN,NBO,MBA,DAR,KGL,EBB,ADD,JIB,CAI,ALG,ORN,AAE,CZL,TUN,ACC,LOS,DKR,ABJ,ASK,OUA,DLA,FIH,LAD,SYD,MEL,BNE,PER,ADL,CBR,HBA,AKL,CHC,SUV,PPT,NOU"

# 官方 0-byte 延遲探針，帶完整 CF-RAY 機房標頭且不消耗流量與 Worker 額度
CFIP_HTTPING_PROBE_URL="https://speed.cloudflare.com/__down?bytes=0"

CFIP_SPEED_URL_POOL="https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg
https://down2.178965.xyz/download/200MB.zip
https://cfspeed.520131420.xyz/200mb.bin
https://speed.cloudflare.com/__down?bytes=99999999
https://w.7rs.net/speedtest/200MiB.test
https://download.parallels.com/desktop/v18/18.0.1-53056/ParallelsDesktop-18.0.1-53056.dmg
https://download.parallels.com/desktop/v15/15.1.5-47309/ParallelsDesktop-15.1.5-47309.dmg"

cfip_sanitize_cfcolo() {
	printf '%s' "$1" | awk '{ s = toupper($0); gsub(/[^A-Z,]/, "", s); gsub(/,,*/, ",", s); gsub(/^,|,$/, "", s); printf "%s", s }'
}

cfip_sanitize_delay() {
	local val="${1:-15}"
	local def="${2:-15}"
	case "$val" in
		''|*[!0-9]*)
			printf '%s' "$def"
			return 0
			;;
	esac
	if [ "$val" -gt 300 ]; then
		printf '300'
	else
		printf '%s' "$val"
	fi
}

cfip_url_host() {
	printf '%s' "$1" | awk -F/ '{print tolower($3)}' | awk -F: '{print $1}'
}

cfip_url_port() {
	local hp port
	hp="$(printf '%s' "$1" | awk -F/ '{print $3}')"
	port="${hp#*:}"
	if [ "$port" != "$hp" ] && [ -n "$port" ]; then
		printf '%s' "$port"
	else
		case "$1" in
			http://*) printf '80' ;;
			*) printf '443' ;;
		esac
	fi
}

cfip_calc_test_dn() {
	local top_n="${1:-10}"
	local has_verify="${2:-0}"
	local dn
	if [ "$has_verify" = "1" ]; then
		dn=$((top_n * 2 + 20))
		[ "$dn" -lt 50 ] && dn=50
	else
		dn=$((top_n + 15))
		[ "$dn" -lt 25 ] && dn=25
	fi
	printf '%s' "$dn"
}

cfip_pick_fallback_speed_url() {
	local tried_pipe="$1"
	local tried_hosts=""
	local cand cand_host old_ifs u u_host

	old_ifs="$IFS"
	IFS='|'
	for u in $tried_pipe; do
		[ -z "$u" ] && continue
		u_host="$(cfip_url_host "$u")"
		[ -n "$u_host" ] && tried_hosts="${tried_hosts}|${u_host}"
	done
	IFS="$old_ifs"

	# Pass 1: strictly prefer a different provider/host first
	for cand in $CFIP_SPEED_URL_POOL; do
		case "|${tried_pipe}|" in
			*"|${cand}|"*) continue ;;
		esac
		cand_host="$(cfip_url_host "$cand")"
		case "${tried_hosts}|" in
			*"|${cand_host}|"*) continue ;;
		esac
		printf '%s' "$cand"
		return 0
	done

	# Pass 2: only fall back to a same-host alternate URL after all distinct hosts are exhausted
	for cand in $CFIP_SPEED_URL_POOL; do
		case "|${tried_pipe}|" in
			*"|${cand}|"*) continue ;;
			*)
				printf '%s' "$cand"
				return 0
				;;
		esac
	done
	return 1
}

cfip_check_speed_url_alive() {
	local url="$1"
	local probe_ip="${2:-}"
	local trusted="${3:-0}"
	local direct_connect="${4:-1}"
	local wan_dev="${5:-}"
	local host port curl_cmd real_curl code resolve_ip

	command -v curl >/dev/null 2>&1 || return 0
	host="$(cfip_url_host "$url")"
	port="$(cfip_url_port "$url")"

	curl_cmd="curl"
	real_curl="$(command -v curl 2>/dev/null || true)"
	if [ "$direct_connect" = "1" ] && [ -n "$real_curl" ] && ln -sf "$real_curl" "${CFIP_RUN_DIR}/cfip_curl" 2>/dev/null; then
		curl_cmd="${CFIP_RUN_DIR}/cfip_curl"
	fi

	set -- -sS -o /dev/null --connect-timeout 2 --max-time 4 -r 0-65535 -w '%{http_code}'
	if [ -n "$probe_ip" ] && [ -n "$host" ]; then
		resolve_ip="$probe_ip"
		case "$probe_ip" in
			*:*) resolve_ip="[$probe_ip]" ;;
		esac
		set -- "$@" --resolve "${host}:${port}:${resolve_ip}"
	fi
	if [ "$direct_connect" = "1" ]; then
		set -- "$@" --noproxy '*'
		if [ -n "$wan_dev" ]; then
			set -- "$@" --interface "$wan_dev"
		fi
	fi

	code="$("$curl_cmd" "$@" "$url" 2>/dev/null || true)"
	rm -f "${CFIP_RUN_DIR}/cfip_curl"
	code="$(printf '%s' "$code" | tr -cd '0-9' | cut -c1-3)"
	[ -z "$code" ] && code="000"

	case "$code" in
		200|206|301|302|307|308)
			return 0
			;;
		403|404|410|429|5*)
			cfip_log WARN "Pre-flight check rejected fallback URL $url (HTTP $code)"
			return 1
			;;
		000)
			if [ "$trusted" = "1" ]; then
				cfip_log WARN "Pre-flight check failed on fallback URL $url via known-good IP $probe_ip (HTTP 000)"
				return 1
			fi
			return 0
			;;
		*)
			return 0
			;;
	esac
}

cfip_extract_zero_speed_ips() {
	local csv_file="$1"
	local out_file="$2"
	local max_n="${3:-0}"
	[ -s "$csv_file" ] || { : > "$out_file"; return 1; }
	awk -F',' -v max_n="$max_n" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		spd = $6; gsub(/^[[:space:]]+|[[:space:]]+$/, "", spd)
		if (ip != "" && (spd + 0) <= 0 && !(ip in seen)) {
			if (max_n > 0 && cnt >= max_n) next
			seen[ip] = 1
			cnt++
			print ip
		}
	}' "$csv_file" > "$out_file"
	[ -s "$out_file" ]
}

cfip_merge_prefer_nonzero() {
	local primary_csv="$1"
	local retry_csv="$2"
	local out_csv="$3"

	awk -F',' '
	FNR == 1 && NR == 1 { hdr = $0; next }
	FNR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		spd = $6 + 0
		if (!(ip in best_line) || (spd > best_spd[ip])) {
			if (!(ip in best_line)) order[++cnt] = ip
			best_line[ip] = $0
			best_spd[ip] = spd
		}
	}
	END {
		if (hdr != "") print hdr
		for (i = 1; i <= cnt; i++) {
			print best_line[order[i]]
		}
	}' "$primary_csv" "$retry_csv" > "$out_csv"
}

cfip_merge_pass2_pass3() {
	local probe_csv="$1"
	local dl_csv="$2"
	local out_csv="$3"

	awk -F',' '
	BEGIN { OFS="," }
	NR == FNR {
		if (FNR == 1) next
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip != "") {
			p2_loss[ip] = $4
			p2_lat[ip] = $5
			p2_colo[ip] = $7
		}
		next
	}
	FNR == 1 { print; next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		if (ip in p2_loss && p2_loss[ip] != "") $4 = p2_loss[ip]
		if (ip in p2_lat && p2_lat[ip] != "") $5 = p2_lat[ip]
		if (ip in p2_colo && p2_colo[ip] != "" && p2_colo[ip] != "N/A" && p2_colo[ip] != "CURL") $7 = p2_colo[ip]
		print
	}' "$probe_csv" "$dl_csv" > "$out_csv"
}

cfip_extract_top_candidates() {
	local raw_csv="$1"
	local out_file="$2"
	local max_n="$3"

	awk -F',' -v max_n="$max_n" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip != "" && !(ip in seen)) {
			seen[ip] = 1
			cnt++
			print ip
			if (cnt >= max_n) exit
		}
	}' "$raw_csv" > "$out_file"
	[ -s "$out_file" ]
}

cfip_build_cfcolo_from_blacklist() {
	local bl="$1"
	awk -v global="$CFIP_GLOBAL_COLOS" -v block="$bl" '
	BEGIN {
		nb = split(block, b, ",")
		for (i = 1; i <= nb; i++) {
			if (b[i] != "") bad[b[i]] = 1
		}
		ng = split(global, g, ",")
		out = ""
		for (j = 1; j <= ng; j++) {
			if (g[j] != "" && !(g[j] in bad)) {
				out = (out == "") ? g[j] : (out "," g[j])
			}
		}
		printf "%s", out
	}'
}

cfip_filter_csv_by_colo() {
	local csv_file="$1"
	local cfcolo="$2"
	local colo_mode="${3:-whitelist}"
	local out_csv="${csv_file}.colo.$$"

	cfcolo="$(cfip_sanitize_cfcolo "$cfcolo")"
	[ -z "$cfcolo" ] && return 0
	[ -s "$csv_file" ] || return 0

	if [ "$colo_mode" = "blacklist" ]; then
		awk -F',' -v list="$cfcolo" '
		BEGIN {
			n = split(list, arr, ",")
			for (i = 1; i <= n; i++) {
				if (arr[i] != "") bad[arr[i]] = 1
			}
		}
		NR == 1 { print; next }
		{
			gsub(/\r/, "", $0)
			c = toupper($7)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", c)
			if (c != "" && c != "N/A" && !(c in bad)) print
		}' "$csv_file" > "$out_csv"
	else
		awk -F',' -v list="$cfcolo" '
		BEGIN {
			n = split(list, arr, ",")
			for (i = 1; i <= n; i++) {
				if (arr[i] != "") allow[arr[i]] = 1
			}
		}
		NR == 1 { print; next }
		{
			gsub(/\r/, "", $0)
			c = toupper($7)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", c)
			if (c != "" && c != "N/A" && (c in allow)) print
		}' "$csv_file" > "$out_csv"
	fi
	mv "$out_csv" "$csv_file"
}

cfip_sample_candidates_from_sources() {
	local source_file="$1"
	local sample_file="$2"
	local max_samples="${3:-64}"

	awk -v max_n="$max_samples" '
	BEGIN {
		srand()
		for (i = 0; i < 16; i++) {
			h = sprintf("%x", i)
			hexval[h] = i
			hexval[toupper(h)] = i
		}
	}
	function ip2int(ip,    a, n, i) {
		n = split(ip, a, ".")
		if (n != 4) return -1
		for (i = 1; i <= 4; i++) {
			if (a[i] < 0 || a[i] > 255) return -1
		}
		return ((a[1] * 256 + a[2]) * 256 + a[3]) * 256 + a[4]
	}
	function int2ip(v,    b1, b2, b3, b4) {
		b4 = v % 256; v = int(v / 256)
		b3 = v % 256; v = int(v / 256)
		b2 = v % 256; v = int(v / 256)
		b1 = v % 256
		return b1 "." b2 "." b3 "." b4
	}
	function parse_v6_nibbles(addr, nib,    parts, left, right, nl, nr, missing, i, j, idx, g, pad) {
		for (i = 1; i <= 32; i++) nib[i] = 0
		if (index(addr, "::") > 0) {
			split(addr, parts, "::")
			nl = (parts[1] != "") ? split(parts[1], left, ":") : 0
			nr = (parts[2] != "") ? split(parts[2], right, ":") : 0
			missing = 8 - nl - nr
			if (missing < 0) return 0
			idx = 0
			for (i = 1; i <= nl; i++) g[++idx] = left[i]
			for (i = 1; i <= missing; i++) g[++idx] = "0"
			for (i = 1; i <= nr; i++) g[++idx] = right[i]
		} else {
			idx = split(addr, g, ":")
		}
		if (idx != 8) return 0
		for (i = 1; i <= 8; i++) {
			pad = g[i]
			while (length(pad) < 4) pad = "0" pad
			if (length(pad) > 4) return 0
			for (j = 1; j <= 4; j++) {
				c = substr(pad, j, 1)
				if (!(c in hexval)) return 0
				nib[(i - 1) * 4 + j] = hexval[c]
			}
		}
		return 1
	}
	function sample_v6_cidr(addr, prefix,    nib, fixed_nibs, rem_bits, step, base_n, i, out, gstr) {
		if (!parse_v6_nibbles(addr, nib)) return ""
		if (prefix < 0 || prefix > 128) return ""
		fixed_nibs = int(prefix / 4)
		rem_bits = prefix % 4
		if (rem_bits > 0 && fixed_nibs < 32) {
			step = 1
			for (i = 0; i < (4 - rem_bits); i++) step = step * 2
			base_n = int(nib[fixed_nibs + 1] / step) * step
			nib[fixed_nibs + 1] = base_n + int(rand() * step)
			i = fixed_nibs + 2
		} else {
			i = fixed_nibs + 1
		}
		for (; i <= 32; i++) {
			nib[i] = int(rand() * 16)
		}
		if (prefix < 128 && nib[32] == 0) nib[32] = 1
		out = ""
		for (i = 1; i <= 8; i++) {
			gstr = sprintf("%x%x%x%x", nib[(i-1)*4+1], nib[(i-1)*4+2], nib[(i-1)*4+3], nib[(i-1)*4+4])
			sub(/^0+/, "", gstr)
			if (gstr == "") gstr = "0"
			out = (i == 1) ? gstr : (out ":" gstr)
		}
		return out
	}
	{
		if ($0 != "") entries[++e_cnt] = $0
	}
	END {
		if (e_cnt == 0) exit
		for (e = 1; e <= e_cnt; e++) {
			line = entries[e]
			if (index(line, "/") == 0) {
				e_type[e] = "single"
				e_left[e] = 1
			} else if (index(line, ":") > 0) {
				split(line, parts, "/")
				e_type[e] = "v6cidr"
				e_addr[e] = parts[1]
				e_pref[e] = parts[2] + 0
				e_left[e] = (e_pref[e] >= 128) ? 1 : 6
			} else {
				split(line, parts, "/")
				base = ip2int(parts[1])
				prefix = parts[2] + 0
				if (base < 0 || prefix < 8 || prefix > 32) {
					e_left[e] = 0
					continue
				}
				host_bits = 32 - prefix
				span = 1
				for (i = 0; i < host_bits; i++) span = span * 2
				e_type[e] = "v4cidr"
				e_start[e] = int(base / span) * span
				e_span[e] = span
				e_left[e] = (span > 16) ? 6 : span
				e_idx[e] = 0
			}
		}

		progress = 1
		while (cnt < max_n && progress) {
			progress = 0
			for (e = 1; e <= e_cnt && cnt < max_n; e++) {
				if (e_left[e] <= 0) continue
				progress = 1
				e_left[e]--
				cand = ""
				if (e_type[e] == "single") {
					cand = entries[e]
				} else if (e_type[e] == "v4cidr") {
					span = e_span[e]
					offset = (span > 4) ? (1 + int(rand() * (span - 2))) : e_idx[e]
					e_idx[e]++
					cand = int2ip(e_start[e] + offset)
				} else if (e_type[e] == "v6cidr") {
					cand = sample_v6_cidr(e_addr[e], e_pref[e])
				}
				if (cand != "" && !(cand in seen)) {
					seen[cand] = 1
					list[++cnt] = cand
				}
			}
		}

		for (i = 1; i <= cnt; i++) {
			print list[i]
		}
	}' "$source_file" > "$sample_file"
}

cfip_pre_expand_saved_24() {
	local source_file="$1"
	local out_file="$2"
	local max_nets="${3:-0}"

	awk -v max_n="$max_nets" '
	{
		line = $0
		if (line ~ /^([0-9]{1,3}\.){3}0\/24$/) {
			if (max_n <= 0 || net_cnt < max_n) {
				net_cnt++
				split(line, a, "/")
				split(a[1], o, ".")
				net = o[1] "." o[2] "." o[3]
				for (h = 1; h <= 254; h++) {
					print net "." h
				}
				next
			}
		}
		print line
	}' "$source_file" > "$out_file"
}

cfip_dedup_by_24() {
	local csv_file="$1"
	local out_csv="${csv_file}.d24.$$"

	awk -F',' '
	NR == 1 { print; next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) {
			split(ip, o, ".")
			net = o[1] "." o[2] "." o[3]
			if (net in seen) next
			seen[net] = 1
		} else {
			if (ip in seen) next
			seen[ip] = 1
		}
		print
	}' "$csv_file" > "$out_csv"
	mv "$out_csv" "$csv_file"
}

cfip_probe_cfst() {
	local source_file="$1"
	local raw_csv="$2"
	local cfst_bin="$3"
	local threads="$4"
	local min_latency="$5"
	local max_latency="$6"
	local min_speed="$7"
	local speed_url="$8"
	local top_n="$9"
	local httping="${10:-0}"
	local cfcolo="${11:-}"
	local has_verify="${12:-0}"
	local disable_dl="${13:-0}"
	local colo_mode="${14:-whitelist}"
	local debug_file="${15:-}"
	local override_dn="${16:-0}"
	local test_dn cfst_log cfst_rc last_line effective_cfcolo colo_desc row_cnt effective_url

	cfcolo="$(cfip_sanitize_cfcolo "$cfcolo")"
	effective_cfcolo="$cfcolo"
	colo_desc="all"
	if [ -n "$cfcolo" ]; then
		httping="1"
		if [ "$colo_mode" = "blacklist" ]; then
			effective_cfcolo="$(cfip_build_cfcolo_from_blacklist "$cfcolo")"
			colo_desc="blacklist(${cfcolo})"
		else
			colo_desc="whitelist(${cfcolo})"
		fi
	fi

	effective_url="$speed_url"
	if [ "$disable_dl" = "1" ] && [ "$httping" = "1" ]; then
		effective_url="$CFIP_HTTPING_PROBE_URL"
	fi

	set -- -f "$source_file" -n "$threads" -tl "$max_latency" -url "$effective_url" -o "$raw_csv"
	if [ "${min_latency:-0}" -gt 0 ] 2>/dev/null; then
		set -- "$@" -tll "$min_latency"
	fi

	if [ "$disable_dl" = "1" ]; then
		set -- "$@" -dd
		cfip_log INFO "Running CloudflareST (latency-only -dd): $cfst_bin -n $threads -tll $min_latency -tl $max_latency httping=$httping colo=$colo_desc probe_url=$effective_url (direct=$CFIP_DIRECT_ACTIVE)"
	else
		if [ "${override_dn:-0}" -gt 0 ] 2>/dev/null; then
			test_dn="$override_dn"
		else
			test_dn="$(cfip_calc_test_dn "$top_n" "$has_verify")"
		fi
		set -- "$@" -dn "$test_dn"
		if awk -v s="$min_speed" 'BEGIN{exit (s+0 > 0) ? 0 : 1}'; then
			set -- "$@" -sl "$min_speed"
		fi
		[ -n "$debug_file" ] && set -- "$@" -debug
		cfip_log INFO "Running CloudflareST: $cfst_bin -n $threads -tll $min_latency -tl $max_latency -dn $test_dn httping=$httping colo=$colo_desc url=$effective_url (direct=$CFIP_DIRECT_ACTIVE)"
	fi

	if [ "$httping" = "1" ]; then
		set -- "$@" -httping
		if [ -n "$effective_cfcolo" ]; then
			set -- "$@" -cfcolo "$effective_cfcolo"
		fi
	fi

	cfst_log="${raw_csv}.cfst_log.$$"
	"$cfst_bin" "$@" > "$cfst_log" 2>&1
	cfst_rc=$?

	if [ -n "$debug_file" ] && [ -s "$cfst_log" ]; then
		tr '\r' '\n' < "$cfst_log" | grep '\[调试\]' | head -n 5 > "$debug_file" 2>/dev/null || true
	fi

	row_cnt="$(cfip_count_csv_rows "$raw_csv" 0)"
	if [ "$cfst_rc" -ne 0 ] || [ ! -s "$raw_csv" ] || [ "$row_cnt" -eq 0 ]; then
		last_line="$(tr '\r' '\n' < "$cfst_log" 2>/dev/null | grep -v '^[[:space:]]*$' | tail -n 3 | tr '\n' ' ' | sed 's/[[:space:]][[:space:]]*/ /g')"
		cfip_log WARN "CloudflareST output (0 matches or error): ${last_line:-none}"
		rm -f "$cfst_log"
		return 1
	fi

	rm -f "$cfst_log"
	return 0
}

cfip_probe_curl() {
	local source_file="$1"
	local raw_csv="$2"
	local min_latency="$3"
	local max_latency="$4"
	local min_speed="$5"
	local speed_url="$6"
	local top_n="$7"
	local direct_connect="${8:-1}"
	local wan_dev="${9:-}"
	local cfcolo="${10:-}"
	local colo_mode="${11:-whitelist}"
	local sample_file="${raw_csv}.samples.$$"
	local tmp_unsorted="${raw_csv}.unsorted.$$"
	local hdr_tmp="${raw_csv}.hdr.$$"
	local host port curl_cmd real_curl

	cfcolo="$(cfip_sanitize_cfcolo "$cfcolo")"

	host="$(cfip_url_host "$speed_url")"
	port="$(cfip_url_port "$speed_url")"
	if [ -z "$host" ]; then
		host="speed.cloudflare.com"
	fi

	curl_cmd="curl"
	real_curl="$(command -v curl 2>/dev/null || true)"
	if [ "$direct_connect" = "1" ] && [ -n "$real_curl" ] && ln -sf "$real_curl" "${CFIP_RUN_DIR}/cfip_curl" 2>/dev/null; then
		curl_cmd="${CFIP_RUN_DIR}/cfip_curl"
	fi

	cfip_sample_candidates_from_sources "$source_file" "$sample_file" 48
	: > "$tmp_unsorted"

	cfip_log INFO "Running built-in curl probe against $(wc -l < "$sample_file") candidates (host=$host, port=$port, colo_mode=$colo_mode, cfcolo=${cfcolo:-all}, direct=$direct_connect, wan=${wan_dev:-auto})"

	while IFS= read -r ip; do
		[ -z "$ip" ] && continue
		[ -f "${CFIP_RUN_DIR}/stop_requested" ] && break
		local resolve_ip="$ip"
		case "$ip" in
			*:*) resolve_ip="[$ip]" ;;
		esac

		: > "$hdr_tmp"
		set -- -sS -D "$hdr_tmp" -o /dev/null --connect-timeout 2 --max-time 5 \
			--resolve "${host}:${port}:${resolve_ip}" \
			-w '%{http_code} %{time_starttransfer} %{speed_download}'
		if [ "$direct_connect" = "1" ]; then
			set -- "$@" --noproxy '*'
			if [ -n "$wan_dev" ]; then
				set -- "$@" --interface "$wan_dev"
			fi
		fi

		local metrics ttfb_s speed_bps lat_ms speed_mbs
		metrics="$("$curl_cmd" "$@" "$speed_url" 2>/dev/null || true)"
		[ -z "$metrics" ] && metrics="000 9.999 0"

		local code ray_colo parsed_colo
		code="$(printf '%s' "$metrics" | awk '{print $1}')"
		ttfb_s="$(printf '%s' "$metrics" | awk '{print $2}')"
		speed_bps="$(printf '%s' "$metrics" | awk '{print $3}')"
		ray_colo="CURL"
		if [ -s "$hdr_tmp" ]; then
			parsed_colo="$(awk -F'-' 'tolower($0) ~ /^cf-ray:/ { gsub(/\r/, "", $NF); gsub(/[[:space:]]+/, "", $NF); print toupper($NF); exit }' "$hdr_tmp")"
			[ -n "$parsed_colo" ] && ray_colo="$parsed_colo"
		fi

		if [ -n "$cfcolo" ]; then
			if [ "$colo_mode" = "blacklist" ]; then
				case ",${cfcolo}," in
					*,"${ray_colo}",*) continue ;;
				esac
			else
				case ",${cfcolo}," in
					*,"${ray_colo}",*) ;;
					*) continue ;;
				esac
			fi
		fi

		case "$code" in
			2*)
				lat_ms="$(awk -v t="$ttfb_s" 'BEGIN{printf "%.2f", t * 1000}')"
				speed_mbs="$(awk -v b="$speed_bps" 'BEGIN{printf "%.2f", b / 1048576}')"
				if awk -v l="$lat_ms" -v tll="$min_latency" -v ml="$max_latency" -v sp="$speed_mbs" -v ms="$min_speed" \
					'BEGIN{exit ((l + 0 >= tll + 0) && (l + 0 <= ml + 0) && (sp + 0 >= ms + 0)) ? 0 : 1}'; then
					printf '%s,1,1,0.00%%,%s,%s,%s\n' "$ip" "$lat_ms" "$speed_mbs" "$ray_colo" >> "$tmp_unsorted"
				fi
				;;
		esac
	done < "$sample_file"

	printf 'IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地區\n' > "$raw_csv"
	if [ -s "$tmp_unsorted" ]; then
		awk -F',' '
		{
			n++
			ip[n] = $1; sent[n] = $2; recv[n] = $3; loss[n] = $4; lat[n] = $5 + 0; spd[n] = $6 + 0; colo[n] = $7
		}
		END {
			for (gap = int(n / 2); gap > 0; gap = int(gap / 2)) {
				for (i = gap + 1; i <= n; i++) {
					t_ip = ip[i]; t_sent = sent[i]; t_recv = recv[i]; t_loss = loss[i]; t_lat = lat[i]; t_spd = spd[i]; t_colo = colo[i]
					for (j = i; j > gap; j -= gap) {
						p_spd = spd[j - gap]; p_lat = lat[j - gap]
						if (p_spd < t_spd || (p_spd == t_spd && p_lat > t_lat)) {
							ip[j] = ip[j - gap]; sent[j] = sent[j - gap]; recv[j] = recv[j - gap]
							loss[j] = loss[j - gap]; lat[j] = lat[j - gap]; spd[j] = spd[j - gap]; colo[j] = colo[j - gap]
						} else {
							break
						}
					}
					ip[j] = t_ip; sent[j] = t_sent; recv[j] = t_recv; loss[j] = t_loss; lat[j] = t_lat; spd[j] = t_spd; colo[j] = t_colo
				}
			}
			for (k = 1; k <= n; k++) {
				printf "%s,%s,%s,%s,%.2f,%.2f,%s\n", ip[k], sent[k], recv[k], loss[k], lat[k], spd[k], colo[k]
			}
		}' "$tmp_unsorted" | head -n "$((top_n + 25))" >> "$raw_csv"
	fi

	rm -f "$sample_file" "$tmp_unsorted" "$hdr_tmp" "${CFIP_RUN_DIR}/cfip_curl"
	[ "$(cfip_count_csv_rows "$raw_csv" 0)" -gt 0 ]
}

cfip_verify_domain_csv() {
	local raw_csv="$1"
	local verify_url="$2"
	local verify_ws="${3:-1}"
	local top_n="${4:-10}"
	local direct_connect="${5:-1}"
	local wan_dev="${6:-}"
	local filter_zero="${7:-1}"
	local max_keep="${8:-0}"
	local max_checked="${9:-0}"

	verify_url="$(printf '%s' "$verify_url" | awk '{ gsub(/^[[:space:]]+|[[:space:]]+$/, ""); print }')"
	[ -z "$verify_url" ] && return 0

	case "$verify_url" in
		wss://*) verify_url="https://${verify_url#wss://}" ;;
		ws://*) verify_url="http://${verify_url#ws://}" ;;
		http://*|https://*) ;;
		*) verify_url="https://${verify_url}" ;;
	esac

	local v_host v_port
	v_host="$(cfip_url_host "$verify_url")"
	v_port="$(cfip_url_port "$verify_url")"

	if [ -z "$v_host" ]; then
		cfip_log WARN "Invalid verify_domain URL ($verify_url); skipping domain verification"
		return 0
	fi

	local curl_cmd="curl"
	local real_curl
	real_curl="$(command -v curl 2>/dev/null || true)"
	if [ "$direct_connect" = "1" ] && [ -n "$real_curl" ] && ln -sf "$real_curl" "${CFIP_RUN_DIR}/cfip_curl" 2>/dev/null; then
		curl_cmd="${CFIP_RUN_DIR}/cfip_curl"
	fi

	local out_csv="${raw_csv}.verified.$$"
	local vdir="${CFIP_RUN_DIR}/vfy.$$"
	local line_no=0 kept=0 checked=0 rejected=0
	local cand_idx=0 batch_start=1 in_flight=0 pids=""
	local batch_size=6
	local line ip spd resolve_ip code check_label
	local i c_ip c_line c_code p stop_early=0

	if [ "${max_checked:-0}" -gt 0 ] 2>/dev/null; then
		batch_size=1
	fi

	mkdir -p "$vdir"
	: > "$out_csv"
	check_label="domain"
	[ "$verify_ws" = "1" ] && check_label="domain/WS"

	cfip_log INFO "Verifying candidates against custom domain: $verify_url (ws_upgrade=$verify_ws, filter_zero=$filter_zero, concurrency=$batch_size)"

	while IFS= read -r line; do
		[ -f "${CFIP_RUN_DIR}/stop_requested" ] && break
		line_no=$((line_no + 1))
		if [ "$line_no" -eq 1 ]; then
			printf '%s\n' "$line" > "$out_csv"
			continue
		fi

		ip="$(printf '%s' "$line" | awk -F',' '{gsub(/\r|^[[:space:]]+|[[:space:]]+$/,"",$1); print $1}')"
		spd="$(printf '%s' "$line" | awk -F',' '{gsub(/\r|^[[:space:]]+|[[:space:]]+$/,"",$6); print $6}')"
		[ -z "$ip" ] && continue

		if [ "$filter_zero" = "1" ] && awk -v s="$spd" 'BEGIN{exit ((s+0) <= 0) ? 0 : 1}'; then
			continue
		fi

		if [ "$max_keep" -gt 0 ] 2>/dev/null && [ "$kept" -ge "$max_keep" ]; then
			break
		fi
		if [ "$max_checked" -gt 0 ] 2>/dev/null && [ "$checked" -ge "$max_checked" ]; then
			break
		fi

		cand_idx=$((cand_idx + 1))
		printf '%s\n' "$ip" > "${vdir}/ip.${cand_idx}"
		printf '%s\n' "$line" > "${vdir}/line.${cand_idx}"

		resolve_ip="$ip"
		case "$ip" in
			*:*) resolve_ip="[$ip]" ;;
		esac

		set -- -sS -o /dev/null --connect-timeout 2 --max-time 3 \
			--resolve "${v_host}:${v_port}:${resolve_ip}" \
			-w '%{http_code}'
		if [ "$verify_ws" = "1" ]; then
			set -- "$@" --http1.1 \
				-H "Connection: Upgrade" \
				-H "Upgrade: websocket" \
				-H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
				-H "Sec-WebSocket-Version: 13"
		fi
		if [ "$direct_connect" = "1" ]; then
			set -- "$@" --noproxy '*'
			if [ -n "$wan_dev" ]; then
				set -- "$@" --interface "$wan_dev"
			fi
		fi

		if [ "$batch_size" -le 1 ]; then
			c_code="$("$curl_cmd" "$@" "$verify_url" 2>/dev/null || true)"
			c_code="$(printf '%s' "$c_code" | tr -cd '0-9' | cut -c1-3)"
			[ -z "$c_code" ] && c_code="000"
			printf '%s' "$c_code" > "${vdir}/code.${cand_idx}"
			in_flight=1
		else
			(
				code="$("$curl_cmd" "$@" "$verify_url" 2>/dev/null || true)"
				code="$(printf '%s' "$code" | tr -cd '0-9' | cut -c1-3)"
				[ -z "$code" ] && code="000"
				printf '%s' "$code" > "${vdir}/code.${cand_idx}"
			) &
			pids="${pids} $!"
			in_flight=$((in_flight + 1))
		fi

		if [ "$in_flight" -ge "$batch_size" ]; then
			for p in $pids; do
				wait "$p" 2>/dev/null || true
			done
			pids=""
			in_flight=0
			i="$batch_start"
			while [ "$i" -le "$cand_idx" ]; do
				c_ip="$(cat "${vdir}/ip.${i}" 2>/dev/null || true)"
				c_line="$(cat "${vdir}/line.${i}" 2>/dev/null || true)"
				c_code="$(cat "${vdir}/code.${i}" 2>/dev/null || echo '000')"
				checked=$((checked + 1))
				case "$c_code" in
					101|2*|3*|400|404|405|426)
						printf '%s\n' "$c_line" >> "$out_csv"
						kept=$((kept + 1))
						cfip_log INFO "Passed $c_ip during $check_label check (HTTP $c_code on $verify_url)"
						;;
					*)
						rejected=$((rejected + 1))
						cfip_log WARN "Rejected $c_ip during $check_label check (HTTP $c_code on $verify_url)"
						;;
				esac
				if [ "$max_keep" -gt 0 ] 2>/dev/null && [ "$kept" -ge "$max_keep" ]; then
					stop_early=1
					break
				fi
				if [ "$max_checked" -gt 0 ] 2>/dev/null && [ "$checked" -ge "$max_checked" ]; then
					stop_early=1
					break
				fi
				i=$((i + 1))
			done
			batch_start=$((cand_idx + 1))
			[ "$stop_early" -eq 1 ] && break
		fi
	done < "$raw_csv"

	if [ "$in_flight" -gt 0 ] && [ "$stop_early" -eq 0 ]; then
		for p in $pids; do
			wait "$p" 2>/dev/null || true
		done
		i="$batch_start"
		while [ "$i" -le "$cand_idx" ]; do
			if [ "$max_keep" -gt 0 ] 2>/dev/null && [ "$kept" -ge "$max_keep" ]; then
				break
			fi
			if [ "$max_checked" -gt 0 ] 2>/dev/null && [ "$checked" -ge "$max_checked" ]; then
				break
			fi
			c_ip="$(cat "${vdir}/ip.${i}" 2>/dev/null || true)"
			c_line="$(cat "${vdir}/line.${i}" 2>/dev/null || true)"
			c_code="$(cat "${vdir}/code.${i}" 2>/dev/null || echo '000')"
			checked=$((checked + 1))
			case "$c_code" in
				101|2*|3*|400|404|405|426)
					printf '%s\n' "$c_line" >> "$out_csv"
					kept=$((kept + 1))
					cfip_log INFO "Passed $c_ip during $check_label check (HTTP $c_code on $verify_url)"
					;;
				*)
					rejected=$((rejected + 1))
					cfip_log WARN "Rejected $c_ip during $check_label check (HTTP $c_code on $verify_url)"
					;;
			esac
			i=$((i + 1))
		done
	fi

	rm -rf "$vdir" "${CFIP_RUN_DIR}/cfip_curl"
	mv "$out_csv" "$raw_csv"
	cfip_log INFO "Domain verification complete: checked=$checked, passed=$kept, rejected=$rejected (target_top=$top_n)"
	[ "$kept" -gt 0 ]
}

cfip_count_csv_rows() {
	local csv_file="$1"
	local filter_zero="${2:-1}"
	[ -s "$csv_file" ] || { echo 0; return 0; }
	awk -F',' -v fz="$filter_zero" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "") next
		spd = $6; gsub(/^[[:space:]]+|[[:space:]]+$/, "", spd)
		if (fz == "1" && (spd + 0) <= 0) next
		c++
	}
	END { print c + 0 }' "$csv_file"
}

cfip_expand_subnets_24() {
	local csv_file="$1"
	local out_file="$2"
	local max_nets="${3:-0}"

	awk -F',' -v max_n="$max_nets" '
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) {
			split(ip, o, ".")
			net = o[1] "." o[2] "." o[3]
			if (!(net in seen_net)) {
				if (max_n > 0 && net_cnt >= max_n) next
				seen_net[net] = 1
				net_cnt++
				for (h = 1; h <= 254; h++) {
					print net "." h
				}
			}
		}
	}' "$csv_file" > "$out_file"
	[ -s "$out_file" ]
}

cfip_merge_csv() {
	local primary_csv="$1"
	local extra_csv="$2"
	local out_csv="$3"

	awk -F',' '
	FNR == 1 && NR == 1 { print; next }
	FNR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "" || (ip in seen)) next
		seen[ip] = 1
		print
	}' "$primary_csv" "$extra_csv" > "$out_csv"
}

cfip_save_discovered_subnets() {
	local out_json="$1"
	local max_total="${2:-0}"
	[ -s "$out_json" ] || return 0

	local cur_custom existing_nets new_nets added_count total_nets
	cur_custom="$(cfip_uci_get custom_ips '')"

	existing_nets="$(printf '%s\n' "$cur_custom" | awk '
	{
		gsub(/\r/, "", $0)
		sub(/#.*/, "", $0)
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
		if ($0 ~ /^([0-9]{1,3}\.){3}0\/24$/) print $0
	}')"

	total_nets="$(printf '%s\n' "$existing_nets" | awk 'NF{c++} END{print c+0}')"
	if [ "$max_total" -gt 0 ] 2>/dev/null && [ "$total_nets" -ge "$max_total" ]; then
		cfip_log INFO "Auto-save skipped: custom_ips already has $total_nets /24 subnets (limit=$max_total)"
		return 0
	fi

	new_nets="$(awk -F'"' -v exist="$existing_nets" -v cur_cnt="$total_nets" -v max_n="$max_total" '
	BEGIN {
		n_ex = split(exist, arr, "\n")
		for (i = 1; i <= n_ex; i++) {
			if (arr[i] != "") seen[arr[i]] = 1
		}
	}
	{
		for (i = 1; i <= NF; i++) {
			if ($i == "ip" && $(i+1) ~ /^:[[:space:]]*$/ && (i + 2) <= NF) {
				ip = $(i+2)
				if (ip ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/) {
					split(ip, o, ".")
					net = o[1] "." o[2] "." o[3] ".0/24"
					if (!(net in seen) && (max_n <= 0 || (cur_cnt + add_cnt) < max_n)) {
						seen[net] = 1
						add_cnt++
						print net
					}
				}
			}
		}
	}' "$out_json")"

	[ -z "$new_nets" ] && return 0

	added_count="$(printf '%s\n' "$new_nets" | awk 'NF{c++} END{print c+0}')"
	local updated_custom
	if [ -n "$cur_custom" ]; then
		updated_custom="$(printf '%s\n%s' "$cur_custom" "$new_nets")"
	else
		updated_custom="$new_nets"
	fi

	if uci set "cfip.main.custom_ips=${updated_custom}" 2>/dev/null && uci commit cfip 2>/dev/null; then
		if [ -f /etc/config/cfip ]; then
			chmod 0600 /etc/config/cfip 2>/dev/null || true
		fi
		cfip_log INFO "Auto-saved $added_count new golden /24 subnets to custom_ips: $(printf '%s' "$new_nets" | tr '\n' ' ')"
	else
		cfip_log WARN "Failed to save newly discovered /24 subnets to UCI"
	fi
}

cfip_format_results() {
	local raw_csv="$1"
	local top_n="$2"
	local out_format="$3"
	local out_txt="$4"
	local out_json="$5"
	local filter_zero="${6:-1}"
	local clean_rows="${raw_csv}.rows.$$"

	awk -F',' -v max_n="$top_n" -v fz="$filter_zero" '
	BEGIN {
		# Asia Pacific
		city["HKG"]="香港"; city["MFM"]="澳門"; city["TPE"]="台北"; city["KHH"]="高雄"
		city["NRT"]="東京"; city["KIX"]="大阪"; city["FUK"]="福岡"; city["OKA"]="沖繩"
		city["ICN"]="首爾"; city["SIN"]="新加坡"; city["KUL"]="吉隆坡"; city["JHB"]="新山"
		city["KCH"]="古晉"; city["BKK"]="曼谷"; city["CNX"]="清邁"; city["URT"]="素叻他尼"
		city["MNL"]="馬尼拉"; city["CEB"]="宿霧"; city["CRK"]="克拉克"; city["CGY"]="卡加延德奧羅"
		city["CGK"]="雅加達"; city["DPS"]="峇里島"; city["JOG"]="日惹"; city["MLG"]="瑪琅"
		city["HAN"]="河內"; city["SGN"]="胡志明市"; city["DAD"]="峴港"; city["PNH"]="金邊"
		city["VTE"]="永珍"; city["BWN"]="斯里巴加灣"; city["GUM"]="關島"; city["ULN"]="烏蘭巴托"
		city["DEL"]="新德里"; city["BOM"]="孟買"; city["BLR"]="班加羅爾"; city["MAA"]="清奈"
		city["HYD"]="海得拉巴"; city["CCU"]="加爾各答"; city["AMD"]="艾哈邁達巴德"; city["PNQ"]="浦那"
		city["COK"]="柯枝"; city["CNN"]="坎努爾"; city["CJB"]="哥印拜陀"; city["IXC"]="昌迪加爾"
		city["JAI"]="齋浦爾"; city["LKO"]="勒克瑙"; city["PAT"]="巴特那"; city["BBI"]="布巴內什瓦爾"
		city["AGR"]="阿格拉"; city["KNU"]="坎普爾"; city["NAG"]="那格浦爾"; city["BDQ"]="巴羅達"
		city["UDR"]="烏代浦"; city["AIP"]="賈朗達爾"; city["LUH"]="盧迪亞納"; city["JRG"]="桑巴爾普爾"
		city["TEZ"]="提茲普爾"; city["DAC"]="達卡"; city["CGP"]="吉大港"; city["CMB"]="可倫坡"
		city["MLE"]="馬列"; city["KTM"]="加德滿都"; city["PBH"]="廷布"; city["ISB"]="伊斯蘭馬巴德"
		city["KHI"]="喀拉蚩"; city["LHE"]="拉合爾"; city["NQZ"]="阿斯塔納"; city["FRU"]="比什凱克"
		city["DYU"]="杜尚別"; city["PKX"]="北京"; city["SHA"]="上海"; city["CAN"]="廣州"
		city["SZX"]="深圳"; city["FUO"]="佛山"; city["FOC"]="福州"; city["HAK"]="海口"
		city["SJW"]="衡水"; city["TNA"]="濟南"; city["TAO"]="青島"; city["KHN"]="南昌"
		city["KWE"]="貴陽"; city["HGH"]="紹興"; city["CZX"]="常州"; city["KMG"]="昆明"
		city["CGO"]="鄭州"; city["TYN"]="陽泉"; city["CSX"]="長沙"; city["DLC"]="大連"
		city["CKG"]="重慶"; city["XFN"]="襄陽"; city["JXG"]="嘉興"; city["XIY"]="寶雞"
		city["TEN"]="銅仁"; city["HYN"]="台州"; city["ACX"]="興義"; city["LYA"]="洛陽"
		city["AVA"]="安順"; city["LHW"]="蘭州"; city["WUH"]="武漢"; city["CGD"]="常德"
		# North America
		city["SJC"]="聖荷西"; city["LAX"]="洛杉磯"; city["SFO"]="舊金山"; city["SMF"]="沙加緬度"
		city["SAN"]="聖地牙哥"; city["SEA"]="西雅圖"; city["PDX"]="波特蘭"; city["LAS"]="拉斯維加斯"
		city["PHX"]="鳳凰城"; city["DEN"]="丹佛"; city["SLC"]="鹽湖城"; city["ABQ"]="阿爾伯克基"
		city["HNL"]="檀香山"; city["ANC"]="安克拉治"; city["ORD"]="芝加哥"; city["DFW"]="達拉斯"
		city["IAH"]="休士頓"; city["AUS"]="奧斯汀"; city["SAT"]="聖安東尼奧"; city["OKC"]="奧克拉荷馬市"
		city["MCI"]="堪薩斯城"; city["STL"]="聖路易斯"; city["OMA"]="奧馬哈"; city["MSP"]="明尼阿波利斯"
		city["FSD"]="蘇福爾斯"; city["MEM"]="孟菲斯"; city["BNA"]="納許維爾"; city["IAD"]="華盛頓"
		city["EWR"]="紐瓦克"; city["JFK"]="紐約"; city["BOS"]="波士頓"; city["PHL"]="費城"
		city["PIT"]="匹茲堡"; city["CLE"]="克里夫蘭"; city["CMH"]="哥倫布"; city["CVG"]="辛辛那提"
		city["DTW"]="底特律"; city["IND"]="印第安納波利斯"; city["CLT"]="夏洛特"; city["RDU"]="羅利達勒姆"
		city["ATL"]="亞特蘭大"; city["MIA"]="邁阿密"; city["TPA"]="坦帕"; city["JAX"]="傑克遜維爾"
		city["TLH"]="塔拉哈西"; city["BGR"]="班戈"; city["ORF"]="諾福克"; city["RIC"]="里奇蒙"
		city["YYZ"]="多倫多"; city["YUL"]="蒙特婁"; city["YVR"]="溫哥華"; city["YYC"]="卡加利"
		city["YWG"]="溫尼伯"; city["YXE"]="薩斯卡通"; city["YHZ"]="哈利法克斯"; city["MEX"]="墨西哥城"
		city["GDL"]="瓜達拉哈拉"; city["QRO"]="克雷塔羅"; city["MTY"]="蒙特雷"; city["GUA"]="瓜地馬拉市"
		city["SJU"]="聖胡安"; city["KIN"]="京斯敦"; city["SDQ"]="聖多明哥"; city["STI"]="聖地牙哥(多)"
		city["BGI"]="布里奇敦"
		# Europe
		city["LHR"]="倫敦"; city["MAN"]="曼徹斯特"; city["DUB"]="都柏林"; city["AMS"]="阿姆斯特丹"
		city["BRU"]="布魯塞爾"; city["LUX"]="盧森堡"; city["CDG"]="巴黎"; city["LYS"]="里昂"
		city["MRS"]="馬賽"; city["BOD"]="波爾多"; city["FRA"]="法蘭克福"; city["MUC"]="慕尼黑"
		city["DUS"]="杜塞道夫"; city["TXL"]="柏林"; city["HAM"]="漢堡"; city["STR"]="斯圖加特"
		city["ZRH"]="蘇黎世"; city["GVA"]="日內瓦"; city["VIE"]="維也納"; city["BTS"]="布拉提斯拉瓦"
		city["PRG"]="布拉格"; city["WAW"]="華沙"; city["WRO"]="弗羅茨瓦夫"; city["BUD"]="布達佩斯"
		city["OTP"]="布加勒斯特"; city["SOF"]="索菲亞"; city["BEG"]="貝爾格萊德"; city["ZAG"]="薩格勒布"
		city["LJU"]="盧比安納"; city["SKP"]="斯科普里"; city["TIA"]="地拉那"; city["PRN"]="普里斯提納"
		city["ATH"]="雅典"; city["SKG"]="塞薩洛尼基"; city["MAD"]="馬德里"; city["BCN"]="巴塞隆納"
		city["LIS"]="里斯本"; city["MXP"]="米蘭"; city["FCO"]="羅馬"; city["PMO"]="巴勒莫"
		city["MLA"]="瓦萊塔"; city["LCA"]="尼科西亞"; city["CPH"]="哥本哈根"; city["ARN"]="斯德哥爾摩"
		city["GOT"]="哥德堡"; city["OSL"]="奧斯陸"; city["HEL"]="赫爾辛基"; city["KEF"]="雷克雅維克"
		city["TLL"]="塔林"; city["RIX"]="里加"; city["VNO"]="維爾紐斯"; city["KBP"]="基輔"
		city["KIV"]="基希涅夫"; city["IST"]="伊斯坦堡"; city["ADB"]="伊茲密爾"; city["TBS"]="第比利斯"
		city["ALA"]="阿拉木圖"; city["AKX"]="阿克托貝"; city["DME"]="莫斯科"; city["LED"]="聖彼得堡"
		city["MSQ"]="明斯克"
		# Latin America & Caribbean
		city["GRU"]="聖保羅"; city["GIG"]="里約熱內盧"; city["VCP"]="坎皮納斯"; city["BSB"]="巴西利亞"
		city["CNF"]="貝洛奧里藏特"; city["CWB"]="庫里提巴"; city["POA"]="阿雷格里港"; city["FLN"]="弗洛里亞諾波利斯"
		city["FOR"]="福塔雷薩"; city["REC"]="勒西菲"; city["SSA"]="薩爾瓦多"; city["BEL"]="貝倫"
		city["MAO"]="馬瑙斯"; city["GYN"]="戈亞尼亞"; city["VIX"]="維多利亞"; city["CGB"]="庫亞巴"
		city["PMW"]="帕爾馬斯"; city["UDI"]="烏貝蘭迪亞"; city["RAO"]="里貝朗普雷圖"; city["SJP"]="聖若澤杜里奧普雷圖"
		city["SJK"]="聖若澤杜斯坎普斯"; city["SOD"]="索羅卡巴"; city["QWJ"]="亞美利加納"; city["ARU"]="阿拉薩圖巴"
		city["CFC"]="卡薩多爾"; city["XAP"]="沙佩科"; city["JOI"]="若因維利"; city["NVT"]="廷博"
		city["JDO"]="北茹阿澤魯"; city["CAW"]="坎普斯"; city["EZE"]="布宜諾斯艾利斯"; city["COR"]="哥多華"
		city["NQN"]="內烏肯"; city["SCL"]="聖地牙哥(智)"; city["ARI"]="阿里卡"; city["ASU"]="亞松森"
		city["BOG"]="波哥大"; city["MDE"]="麥德林"; city["CLO"]="卡利"; city["BAQ"]="巴蘭基亞"
		city["LIM"]="利馬"; city["UIO"]="基多"; city["GYE"]="瓜亞基爾"; city["LPB"]="拉巴斯"
		city["PTY"]="巴拿馬城"; city["SJO"]="聖荷西(哥)"; city["TGU"]="德古西加巴"; city["SAP"]="聖佩德羅蘇拉"
		city["GEO"]="喬治敦"; city["PBM"]="帕拉馬里博"; city["POS"]="西班牙港"; city["GND"]="聖喬治"
		# Middle East & Africa
		city["DXB"]="杜拜"; city["DOH"]="杜哈"; city["BAH"]="麥納瑪"; city["KWI"]="科威特城"
		city["MCT"]="馬斯喀特"; city["DMM"]="達曼"; city["RUH"]="利雅德"; city["JED"]="吉達"
		city["AMM"]="安曼"; city["BEY"]="貝魯特"; city["TLV"]="特拉維夫"; city["HFA"]="海法"
		city["ZDM"]="拉馬拉"; city["BGW"]="巴格達"; city["BSR"]="巴斯拉"; city["EBL"]="艾比爾"
		city["ISU"]="蘇萊曼尼亞"; city["NJF"]="納傑夫"; city["XNH"]="納西里耶"; city["GYD"]="巴庫"
		city["LLK"]="阿斯塔拉"; city["EVN"]="葉里溫"; city["JNB"]="約翰尼斯堡"; city["CPT"]="開普敦"
		city["DUR"]="德班"; city["GBE"]="嘉柏隆里"; city["WDH"]="溫荷克"; city["HRE"]="哈拉雷"
		city["MPM"]="馬布多"; city["LUN"]="路沙卡"; city["LLW"]="里朗威"; city["TNR"]="安塔那那利佛"
		city["MRU"]="路易港"; city["RUN"]="聖但尼"; city["NBO"]="奈洛比"; city["MBA"]="蒙巴薩"
		city["DAR"]="三蘭港"; city["KGL"]="吉佳利"; city["EBB"]="坎帕拉"; city["ADD"]="阿迪斯阿貝巴"
		city["JIB"]="吉布地"; city["CAI"]="開羅"; city["ALG"]="阿爾及爾"; city["ORN"]="瓦赫蘭"
		city["AAE"]="安納巴"; city["CZL"]="君士坦丁"; city["TUN"]="突尼斯"; city["ACC"]="阿克拉"
		city["LOS"]="拉哥斯"; city["DKR"]="達卡"; city["ABJ"]="阿比讓"; city["ASK"]="雅穆蘇克羅"
		city["OUA"]="瓦加杜古"; city["DLA"]="杜阿拉"; city["FIH"]="金夏沙"; city["LAD"]="羅安達"
		# Oceania
		city["SYD"]="雪梨"; city["MEL"]="墨爾本"; city["BNE"]="布里斯本"; city["PER"]="伯斯"
		city["ADL"]="阿德萊德"; city["CBR"]="坎培拉"; city["HBA"]="荷巴特"; city["AKL"]="奧克蘭"
		city["CHC"]="基督城"; city["SUV"]="蘇瓦"; city["PPT"]="大溪地"; city["NOU"]="努美阿"
	}
	NR == 1 { next }
	{
		gsub(/\r/, "", $0)
		ip = $1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", ip)
		if (ip == "" || (ip !~ /^([0-9]{1,3}\.){3}[0-9]{1,3}$/ && ip !~ /^[0-9A-Fa-f:]+$/)) next
		loss = $4; gsub(/^[[:space:]]+|[[:space:]]+$/, "", loss)
		lat = $5 + 0
		spd = $6 + 0
		colo = $7; gsub(/^[[:space:]]+|[[:space:]]+$/, "", colo)
		if (spd > 0) nonzero++
		raw_cnt++
		raw_ip[raw_cnt] = ip
		raw_loss[raw_cnt] = loss
		raw_lat[raw_cnt] = lat
		raw_spd[raw_cnt] = spd
		raw_colo[raw_cnt] = colo
	}
	END {
		n = 0
		for (i = 1; i <= raw_cnt; i++) {
			if (fz == "1" && nonzero > 0 && raw_spd[i] <= 0) continue
			n++
			r_ip[n] = raw_ip[i]
			r_loss[n] = raw_loss[i]
			r_lat[n] = raw_lat[i]
			r_spd[n] = raw_spd[i]
			r_colo[n] = raw_colo[i]
		}

		# Pure AWK Shell Sort: speed descending, latency ascending
		for (gap = int(n / 2); gap > 0; gap = int(gap / 2)) {
			for (i = gap + 1; i <= n; i++) {
				t_ip = r_ip[i]; t_loss = r_loss[i]; t_lat = r_lat[i]; t_spd = r_spd[i]; t_colo = r_colo[i]
				for (j = i; j > gap; j -= gap) {
					p_spd = r_spd[j - gap]; p_lat = r_lat[j - gap]
					if (p_spd < t_spd || (p_spd == t_spd && p_lat > t_lat)) {
						r_ip[j] = r_ip[j - gap]; r_loss[j] = r_loss[j - gap]; r_lat[j] = r_lat[j - gap]
						r_spd[j] = r_spd[j - gap]; r_colo[j] = r_colo[j - gap]
					} else {
						break
					}
				}
				r_ip[j] = t_ip; r_loss[j] = t_loss; r_lat[j] = t_lat; r_spd[j] = t_spd; r_colo[j] = t_colo
			}
		}

		limit = (n < max_n) ? n : max_n
		for (k = 1; k <= limit; k++) {
			c_up = toupper(r_colo[k])
			if (c_up != "" && c_up != "N/A" && c_up != "CURL") {
				c_fmt = (c_up in city) ? (c_up "(" city[c_up] ")") : c_up
			} else {
				c_fmt = r_colo[k]
			}
			printf "%d|%s|%s|%.2f|%.2f|%s\n", k, r_ip[k], r_loss[k], r_lat[k], r_spd[k], c_fmt
		}
	}' "$raw_csv" > "$clean_rows"

	local valid_count
	valid_count="$(wc -l < "$clean_rows" 2>/dev/null || echo 0)"
	if [ "$valid_count" -eq 0 ]; then
		rm -f "$clean_rows"
		return 1
	fi

	if awk -F'|' '($4 + 0) < 1.0 { found=1 } END { exit (found ? 0 : 1) }' "$clean_rows"; then
		cfip_log WARN "Detected sub-1ms latency; traffic may still be hitting local proxy (e.g. honk/dae requires pname rule)"
	fi

	case "$out_format" in
		csv)
			printf 'rank,ip,loss,latency_ms,speed_mbs,colo\n' > "$out_txt"
			awk -F'|' '{printf "%s,%s,%s,%s,%s,%s\n", $1, $2, $3, $4, $5, $6}' "$clean_rows" >> "$out_txt"
			;;
		ip_comment)
			awk -F'|' '{
				lat_int = sprintf("%.0f", $4 + 0)
				if ($6 != "" && $6 != "N/A" && $6 != "CURL") {
					printf "%s#%s:%sms | %s MB/s\n", $2, $6, lat_int, $5
				} else {
					printf "%s#%sms | %s MB/s\n", $2, lat_int, $5
				}
			}' "$clean_rows" > "$out_txt"
			;;
		ip_only|*)
			awk -F'|' '{print $2}' "$clean_rows" > "$out_txt"
			;;
	esac

	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_string "updated_at" "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '')"
	json_add_int "count" "$valid_count"
	json_add_array "items"
	while IFS='|' read -r rank ip loss lat spd colo; do
		json_add_object ""
		json_add_int "rank" "$rank"
		json_add_string "ip" "$ip"
		json_add_string "loss" "$loss"
		json_add_string "latency_ms" "$lat"
		json_add_string "speed_mbs" "$spd"
		json_add_string "colo" "$colo"
		json_close_object
	done < "$clean_rows"
	json_close_array
	json_dump > "$out_json"

	rm -f "$clean_rows"
	return 0
}

cfip_run_probe() {
	local source_file="$1"
	local out_txt="$2"
	local out_json="$3"

	local probe_mode cfst_bin threads min_latency max_latency min_speed filter_zero speed_url top_n out_format
	local direct_connect direct_nft wan_dev httping colo_mode cfcolo verify_domain verify_ws auto_expand pass2_delay auto_save auto_switch has_verify
	probe_mode="$(cfip_uci_get probe_mode 'auto')"
	cfst_bin="$(cfip_uci_get cfst_bin '/usr/bin/cfst')"
	threads="$(cfip_uci_get threads '200')"
	min_latency="$(cfip_uci_get min_latency '1')"
	max_latency="$(cfip_uci_get max_latency '250')"
	min_speed="$(cfip_uci_get min_speed '0')"
	filter_zero="$(cfip_uci_get filter_zero_speed '1')"
	speed_url="$(cfip_get_speed_url)"
	top_n="$(cfip_uci_get top_n '10')"
	out_format="$(cfip_uci_get output_format 'ip_only')"
	direct_connect="$(cfip_uci_get direct_connect '1')"
	direct_nft="$(cfip_uci_get direct_nft_bypass '1')"
	httping="$(cfip_uci_get httping '0')"
	colo_mode="$(cfip_uci_get colo_mode 'blacklist')"
	cfcolo="$(cfip_sanitize_cfcolo "$(cfip_uci_get cfcolo '')")"
	verify_domain="$(cfip_uci_get verify_domain '')"
	verify_ws="$(cfip_uci_get verify_ws '1')"
	auto_expand="$(cfip_uci_get auto_expand_24 '1')"
	pass2_delay="$(cfip_sanitize_delay "$(cfip_uci_get pass2_delay '15')" 15)"
	auto_save="$(cfip_uci_get auto_save_24 '0')"
	auto_switch="$(cfip_uci_get auto_switch_speed_url '1')"
	wan_dev=""
	has_verify=0
	[ -n "$verify_domain" ] && has_verify=1

	if [ "$direct_connect" = "1" ]; then
		wan_dev="$(cfip_detect_wan_dev)"
		cfip_log INFO "Direct connect enabled (wan_dev=${wan_dev:-none}, nft_bypass=$direct_nft)"
		cfip_direct_enter "$direct_nft"
	fi

	local raw_csv="${CFIP_RUN_DIR}/probe_raw.$$.csv"
	local raw_csv2="${CFIP_RUN_DIR}/probe_raw2.$$.csv"
	local pass1_src="${CFIP_RUN_DIR}/pass1_src.$$.txt"
	local retry_src="${CFIP_RUN_DIR}/retry_src.$$.txt"
	local debug_out="${CFIP_RUN_DIR}/cfst_dbg.$$.log"
	local ok=1 used_cfst=0 pass1_dd=0 pass1_domain_verified=0 pass1_domain_rejected=0
	local pass2_failed=0 pass2_merged=0 pass3_dn="$top_n"

	cfip_pre_expand_saved_24 "$source_file" "$pass1_src" 0
	cp "$pass1_src" "$retry_src"

	# === Pass 1: Latency / HTTPing / Colo probe via official CF endpoint (0 speed_url hits) ===
	case "$probe_mode" in
		cfst)
			if [ -x "$cfst_bin" ]; then
				used_cfst=1
				pass1_dd=1
				if cfip_probe_cfst "$pass1_src" "$raw_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$httping" "$cfcolo" "$has_verify" 1 "$colo_mode"; then
					ok=0
				else
					cfip_log ERROR "Pass 1 CloudflareST scan produced 0 matches"
				fi
			else
				cfip_log ERROR "cfst binary not found or not executable: $cfst_bin"
				ok=1
			fi
			;;
		curl)
			cfip_probe_curl "$source_file" "$raw_csv" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$direct_connect" "$wan_dev" "$cfcolo" "$colo_mode" && ok=0
			;;
		auto|*)
			if [ -x "$cfst_bin" ]; then
				used_cfst=1
				pass1_dd=1
				if cfip_probe_cfst "$pass1_src" "$raw_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$httping" "$cfcolo" "$has_verify" 1 "$colo_mode"; then
					ok=0
				else
					cfip_log ERROR "Pass 1 CloudflareST scan produced 0 matches"
				fi
			else
				cfip_log WARN "cfst not found at $cfst_bin, falling back to built-in curl probe"
				cfip_probe_curl "$source_file" "$raw_csv" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$top_n" "$direct_connect" "$wan_dev" "$cfcolo" "$colo_mode" && ok=0
			fi
			;;
	esac
	rm -f "$pass1_src"

	if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		rm -f "$retry_src" "$raw_csv" "$raw_csv2" "$debug_out"
		[ "$direct_connect" = "1" ] && cfip_direct_leave
		return 1
	fi

	# === Separated Probe (optional /24 expansion) -> Targeted Download on lowest-latency candidates ===
	if [ "$ok" -eq 0 ] && [ "$used_cfst" = "1" ] && [ "$pass1_dd" = "1" ]; then
		local target_dn dl_ready=0
		target_dn="$(cfip_calc_test_dn "$top_n" "$has_verify")"

		if [ "$auto_expand" = "1" ]; then
			if [ "$has_verify" = "1" ]; then
				cfip_dedup_by_24 "$raw_csv"
				cfip_log INFO "Pass 1: running domain/WS pre-filter across $(cfip_count_csv_rows "$raw_csv" 0) unique /24 subnets (ws_upgrade=$verify_ws)"
				if cfip_verify_domain_csv "$raw_csv" "$verify_domain" "$verify_ws" "$top_n" "$direct_connect" "$wan_dev" 0 0 0; then
					pass1_domain_verified=1
				else
					cfip_log ERROR "All Pass 1 candidates rejected by custom domain verification ($verify_domain)"
					pass1_domain_rejected=1
					ok=1
				fi
			fi

			if [ "$ok" -eq 0 ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
				local pass1_cnt
				pass1_cnt="$(cfip_count_csv_rows "$raw_csv" 0)"
				if [ "$pass1_cnt" -gt 0 ]; then
					local expand_src="${CFIP_RUN_DIR}/expand24.$$.txt"
					if ! cfip_expand_subnets_24 "$raw_csv" "$expand_src" 0; then
						cp "$source_file" "$expand_src"
					fi

					local exp_total
					exp_total="$(wc -l < "$expand_src" 2>/dev/null || echo 0)"
					cfip_log INFO "Pass 1 kept $pass1_cnt verified subnets ($exp_total expanded IPs)"

					if [ "$pass2_delay" -gt 0 ]; then
						cfip_log INFO "Cooldown: waiting ${pass2_delay}s before Pass 2 depth scan to avoid rate-limiting"
						sleep "$pass2_delay"
					fi

					if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
						rm -f "$expand_src" "$retry_src" "$raw_csv" "$raw_csv2" "$debug_out"
						[ "$direct_connect" = "1" ] && cfip_direct_leave
						return 1
					fi

					cfip_log INFO "Pass 2: scanning all $exp_total expanded IPs with CloudflareST HTTPing & colo filter via official 0-byte trace (speed_url requests = 0)"
					: > "$debug_out"
					cfip_probe_cfst "$expand_src" "$raw_csv2" "$cfst_bin" "$threads" "$min_latency" "$max_latency" 0 "$CFIP_HTTPING_PROBE_URL" 0 1 "$cfcolo" 0 1 "$colo_mode" "$debug_out" || true

					local p2_cnt
					p2_cnt="$(cfip_count_csv_rows "$raw_csv2" 0)"
					if [ "$p2_cnt" -gt 0 ]; then
						[ "$p2_cnt" -lt "$target_dn" ] && target_dn="$p2_cnt"
						pass3_dn="$target_dn"
						cfip_log INFO "Pass 2 finished: $p2_cnt verified IPs passed colo & latency filters. Selecting top $target_dn lowest-latency candidates for Pass 3 download test."
						dl_ready=1
					else
						cfip_log ERROR "Pass 2 depth scan produced 0 valid IPs matching colo/HTTPing criteria"
						pass2_failed=1
						ok=1
					fi
					rm -f "$expand_src"
				else
					pass2_failed=1
					ok=1
				fi
			fi
		else
			# auto_expand_24=0: separated 2-Pass mode (Pass 1 latency/colo/WS on CF endpoints -> Pass 2 targeted download on lowest-latency Top candidates)
			if [ "$has_verify" = "1" ]; then
				cfip_log INFO "Pass 1: running domain/WS pre-filter (target_keep=$target_dn, ws_upgrade=$verify_ws) before download test"
				if cfip_verify_domain_csv "$raw_csv" "$verify_domain" "$verify_ws" "$top_n" "$direct_connect" "$wan_dev" 0 "$target_dn" 0; then
					pass1_domain_verified=1
				else
					cfip_log ERROR "All Pass 1 candidates rejected by custom domain verification ($verify_domain)"
					pass1_domain_rejected=1
					ok=1
				fi
			fi

			if [ "$ok" -eq 0 ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
				local p1_ready_cnt
				p1_ready_cnt="$(cfip_count_csv_rows "$raw_csv" 0)"
				if [ "$p1_ready_cnt" -gt 0 ]; then
					cp "$raw_csv" "$raw_csv2"
					[ "$p1_ready_cnt" -lt "$target_dn" ] && target_dn="$p1_ready_cnt"
					pass3_dn="$target_dn"
					cfip_log INFO "Pass 1 finished (/24 expansion disabled): $p1_ready_cnt verified IPs ready. Selecting top $target_dn lowest-latency candidates for Pass 2 download test."
					dl_ready=1
				else
					pass2_failed=1
					ok=1
				fi
			fi
		fi

		if [ "$dl_ready" -eq 1 ] && [ "$ok" -eq 0 ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
			local pass3_src="${CFIP_RUN_DIR}/pass3_src.$$.txt"
			local raw_csv3="${CFIP_RUN_DIR}/probe_raw3.$$.csv"
			local dl_pass_label="Pass 3"
			[ "$auto_expand" != "1" ] && dl_pass_label="Pass 2"

			if [ "$target_dn" -gt 0 ] && cfip_extract_top_candidates "$raw_csv2" "$pass3_src" "$target_dn"; then
				cp "$pass3_src" "$retry_src"

				if [ "$pass2_delay" -gt 0 ]; then
					cfip_log INFO "Cooldown: waiting ${pass2_delay}s before ${dl_pass_label} download test to avoid rate-limiting"
					sleep "$pass2_delay"
				fi

				if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
					rm -f "$raw_csv2" "$pass3_src" "$retry_src" "$raw_csv" "$debug_out"
					[ "$direct_connect" = "1" ] && cfip_direct_leave
					return 1
				fi

				cfip_log INFO "${dl_pass_label}: executing targeted download speed test on $(wc -l < "$pass3_src") candidates using $speed_url"
				: > "$debug_out"
				if cfip_probe_cfst "$pass3_src" "$raw_csv3" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$speed_url" "$target_dn" 0 "" "$has_verify" 0 "$colo_mode" "$debug_out" "$target_dn"; then
					cfip_merge_pass2_pass3 "$raw_csv2" "$raw_csv3" "$raw_csv"
					pass2_merged=1
					local p3_tot p3_ok
					p3_tot="$(cfip_count_csv_rows "$raw_csv" 0)"
					p3_ok="$(cfip_count_csv_rows "$raw_csv" 1)"
					cfip_log INFO "${dl_pass_label} finished: total_download_slots=$p3_tot, speed_ok_rows=$p3_ok (speed_url quota preserved)"
					if [ "$p3_ok" -eq 0 ] && [ -s "$debug_out" ]; then
						local dbg_msg
						dbg_msg="$(tr '\n' ' ' < "$debug_out" | sed 's/[[:space:]][[:space:]]*/ /g')"
						cfip_log WARN "cfst debug details: $dbg_msg"
					fi
				else
					cfip_log ERROR "${dl_pass_label} download test produced 0 valid results"
					ok=1
				fi
				rm -f "$raw_csv3" "$pass3_src"
			else
				cfip_log ERROR "Probe phase produced 0 candidates for download test"
				pass2_failed=1
				ok=1
			fi
		fi
	fi

	# Smart cross-host fallback speed_url retry for failed download slots within targeted budget
	if [ "$used_cfst" = "1" ] && [ "$auto_switch" = "1" ] && [ "$pass1_domain_rejected" = "0" ] && [ "$pass2_failed" = "0" ] && [ ! -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		local tried_urls="$speed_url"
		local target_dn
		target_dn="$(cfip_calc_test_dn "$top_n" "$has_verify")"
		local retry_round=0
		local url_probes=0
		while [ "$retry_round" -lt 3 ] && [ "$url_probes" -lt 6 ]; do
			[ -f "${CFIP_RUN_DIR}/stop_requested" ] && break
			local need_full_retry=0
			local deficit=0
			if [ "$ok" -ne 0 ] || [ ! -s "$raw_csv" ] || [ "$(cfip_count_csv_rows "$raw_csv" 0)" -eq 0 ]; then
				need_full_retry=1
			else
				local tot_now ok_now effective_dn
				tot_now="$(cfip_count_csv_rows "$raw_csv" 0)"
				ok_now="$(cfip_count_csv_rows "$raw_csv" 1)"
				effective_dn="$target_dn"
				[ "$tot_now" -lt "$effective_dn" ] && effective_dn="$tot_now"
				deficit=$((effective_dn - ok_now))
				if [ "$deficit" -le 0 ]; then
					break
				fi
			fi

			local alt_url
			alt_url="$(cfip_pick_fallback_speed_url "$tried_urls" || true)"
			[ -z "$alt_url" ] && break
			tried_urls="${tried_urls}|${alt_url}"
			url_probes=$((url_probes + 1))

			local probe_ip="" probe_trusted=0
			if [ "$need_full_retry" -eq 0 ] && [ -s "$raw_csv" ]; then
				probe_ip="$(awk -F',' 'NR>1{gsub(/\r|^[[:space:]]+|[[:space:]]+$/,"",$1); if($1!="" && ($6+0)>0){print $1; exit}}' "$raw_csv")"
				[ -n "$probe_ip" ] && probe_trusted=1
			fi
			if ! cfip_check_speed_url_alive "$alt_url" "$probe_ip" "$probe_trusted" "$direct_connect" "$wan_dev"; then
				continue
			fi

			retry_round=$((retry_round + 1))

			local retry_csv="${CFIP_RUN_DIR}/probe_retry.$$.csv"
			local zero_ips="${CFIP_RUN_DIR}/zero_ips.$$.txt"
			local merged_csv="${CFIP_RUN_DIR}/probe_merged.$$.csv"
			: > "$debug_out"

			if [ "$need_full_retry" -eq 1 ]; then
				[ -s "$retry_src" ] || break
				cfip_log WARN "Speed test failed or hit quota; smart retry (#$retry_round) with alternate provider URL: $alt_url"
				if [ "$pass1_dd" = "1" ] && [ -s "$raw_csv2" ]; then
					if cfip_probe_cfst "$retry_src" "$retry_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$alt_url" "$pass3_dn" 0 "" "$has_verify" 0 "$colo_mode" "$debug_out" "$pass3_dn"; then
						cfip_merge_pass2_pass3 "$raw_csv2" "$retry_csv" "$raw_csv"
						pass2_merged=1
						ok=0
						cfip_log INFO "Smart fallback scan #$retry_round finished: total_rows=$(cfip_count_csv_rows "$raw_csv" 0), speed_ok_rows=$(cfip_count_csv_rows "$raw_csv" 1)"
					fi
				else
					if cfip_probe_cfst "$retry_src" "$retry_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$alt_url" "$top_n" "$httping" "$cfcolo" "$has_verify" 0 "$colo_mode" "$debug_out"; then
						mv "$retry_csv" "$raw_csv"
						ok=0
						cfip_log INFO "Smart fallback scan #$retry_round finished: total_rows=$(cfip_count_csv_rows "$raw_csv" 0), speed_ok_rows=$(cfip_count_csv_rows "$raw_csv" 1)"
					fi
				fi
			else
				if cfip_extract_zero_speed_ips "$raw_csv" "$zero_ips" "$deficit"; then
					local z_lines
					z_lines="$(wc -l < "$zero_ips" 2>/dev/null || echo 0)"
					cfip_log WARN "Detected $z_lines failed download slots (deficit=$deficit of target -dn $target_dn); smart re-test (#$retry_round) with alternate provider URL: $alt_url"
					local r_httping="$httping" r_colo="$cfcolo"
					if [ "$pass2_merged" = "1" ]; then
						r_httping=0
						r_colo=""
					fi
					if cfip_probe_cfst "$zero_ips" "$retry_csv" "$cfst_bin" "$threads" "$min_latency" "$max_latency" "$min_speed" "$alt_url" "$z_lines" "$r_httping" "$r_colo" "$has_verify" 0 "$colo_mode" "$debug_out" "$z_lines"; then
						cfip_merge_prefer_nonzero "$raw_csv" "$retry_csv" "$merged_csv"
						if [ "$pass2_merged" = "1" ] && [ -s "$raw_csv2" ]; then
							cfip_merge_pass2_pass3 "$raw_csv2" "$merged_csv" "$raw_csv"
							rm -f "$merged_csv"
						else
							mv "$merged_csv" "$raw_csv"
						fi
						cfip_log INFO "Smart fallback retry #$retry_round merged: speed_ok_rows=$(cfip_count_csv_rows "$raw_csv" 1)"
					fi
				else
					rm -f "$zero_ips"
					break
				fi
			fi

			rm -f "$retry_csv" "$zero_ips" "$merged_csv"
		done
	fi
	rm -f "$retry_src" "$raw_csv2"

	if [ -f "${CFIP_RUN_DIR}/stop_requested" ]; then
		rm -f "$raw_csv" "$debug_out"
		[ "$direct_connect" = "1" ] && cfip_direct_leave
		return 1
	fi

	# Post-download colo enforcement
	if [ "$ok" -eq 0 ] && [ "$used_cfst" = "1" ] && [ -n "$cfcolo" ]; then
		cfip_filter_csv_by_colo "$raw_csv" "$cfcolo" "$colo_mode"
	fi

	if [ "$ok" -eq 0 ] && [ "$filter_zero" = "1" ]; then
		local nonzero_cnt
		nonzero_cnt="$(cfip_count_csv_rows "$raw_csv" 1)"
		if [ "$nonzero_cnt" -eq 0 ]; then
			cfip_log ERROR "All $(cfip_count_csv_rows "$raw_csv" 0) candidates failed download speed test even after smart fallback URL retries"
			ok=1
		fi
	fi

	if [ "$ok" -eq 0 ] && [ "$has_verify" = "1" ]; then
		if [ "$pass1_domain_verified" = "1" ]; then
			cfip_log INFO "Skipping redundant post-download domain check (candidates already verified during probe stage)"
		else
			if ! cfip_verify_domain_csv "$raw_csv" "$verify_domain" "$verify_ws" "$top_n" "$direct_connect" "$wan_dev" "$filter_zero" 0 0; then
				cfip_log ERROR "All candidates rejected by custom domain verification ($verify_domain)"
				ok=1
			fi
		fi
	fi

	if [ "$direct_connect" = "1" ]; then
		cfip_direct_leave
	fi

	if [ "$ok" -ne 0 ]; then
		rm -f "$raw_csv" "$debug_out"
		return 1
	fi

	cfip_format_results "$raw_csv" "$top_n" "$out_format" "$out_txt" "$out_json" "$filter_zero"
	local fmt_rc=$?
	rm -f "$raw_csv" "$debug_out"

	if [ "$fmt_rc" -eq 0 ] && [ "$auto_save" = "1" ]; then
		cfip_save_discovered_subnets "$out_json" 0
	fi

	return "$fmt_rc"
}

````

## File: root/usr/libexec/cfip/sources.sh
````sh
#!/bin/sh

CFIP_OFFICIAL_V4_URL="https://www.cloudflare.com/ips-v4"
CFIP_OFFICIAL_V6_URL="https://www.cloudflare.com/ips-v6"

CFIP_BUILTIN_V4="173.245.48.0/20
103.21.244.0/22
103.22.200.0/22
103.31.4.0/22
141.101.64.0/18
108.162.192.0/18
190.93.240.0/20
188.114.96.0/20
197.234.240.0/22
198.41.128.0/17
162.158.0.0/15
104.16.0.0/13
104.24.0.0/14
172.64.0.0/13
131.0.72.0/22"

CFIP_BUILTIN_V6="2400:cb00::/32
2606:4700::/32
2803:f800::/32
2405:b500::/32
2405:8100::/32
2a06:98c0::/29
2c0f:f248::/32"

cfip_normalize_ip_lines() {
	awk '
	{
		gsub(/\r/, "", $0)
		sub(/#.*/, "", $0)
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
		if ($0 == "") next
		split($0, parts, /[[:space:],;]+/)
		cand = parts[1]
		gsub(/^"+|"+$/, "", cand)
		if (cand ~ /^\[[0-9A-Fa-f:]+\](:[0-9]+)?$/) {
			sub(/^\[/, "", cand)
			sub(/\](:[0-9]+)?$/, "", cand)
		} else if (cand ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]+$/) {
			sub(/:[0-9]+$/, "", cand)
		}
		if (cand ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}(\/[0-9]{1,2})?$/ || (index(cand, ":") > 0 && cand ~ /^[0-9A-Fa-f:]+(\/[0-9]{1,3})?$/)) {
			if (!(cand in seen)) {
				seen[cand] = 1
				print cand
			}
		}
	}'
}

cfip_parse_mixed_sources() {
	local ip_out="$1"
	local url_out="$2"
	local bad_out="$3"

	awk -v ip_f="$ip_out" -v url_f="$url_out" -v bad_f="$bad_out" '
	{
		gsub(/\r/, "", $0)
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
		if ($0 == "" || $0 ~ /^#/) next
		sub(/[[:space:]]+#.*$/, "", $0)
		gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
		if ($0 == "") next
		split($0, parts, /[[:space:],;]+/)
		cand = parts[1]
		gsub(/^"+|"+$/, "", cand)
		if (cand ~ /^https?:\/\/[^[:space:]]+$/) {
			print cand >> url_f
			next
		}
		sub(/#.*/, "", cand)
		if (cand == "") next
		if (cand ~ /^\[[0-9A-Fa-f:]+\](:[0-9]+)?$/) {
			sub(/^\[/, "", cand)
			sub(/\](:[0-9]+)?$/, "", cand)
		} else if (cand ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]+$/) {
			sub(/:[0-9]+$/, "", cand)
		}
		if (cand ~ /^([0-9]{1,3}\.){3}[0-9]{1,3}(\/[0-9]{1,2})?$/ || (index(cand, ":") > 0 && cand ~ /^[0-9A-Fa-f:]+(\/[0-9]{1,3})?$/)) {
			print cand >> ip_f
		} else {
			print cand >> bad_f
		}
	}'
}

cfip_fetch_official_list() {
	local url="$1"
	local fallback_text="$2"
	local target_file="$3"
	local label="$4"
	local tmp_dl="${target_file}.off.$$"
	local tmp_norm="${target_file}.norm.$$"

	if curl -fsSL --connect-timeout 5 --max-time 12 "$url" -o "$tmp_dl" 2>/dev/null; then
		cfip_normalize_ip_lines < "$tmp_dl" > "$tmp_norm"
		local n
		n="$(wc -l < "$tmp_norm" 2>/dev/null || echo 0)"
		if [ "$n" -ge 3 ]; then
			cat "$tmp_norm" >> "$target_file"
			cfip_log INFO "Synced official $label list from $url ($n CIDRs)"
			rm -f "$tmp_dl" "$tmp_norm"
			return 0
		fi
	fi

	rm -f "$tmp_dl" "$tmp_norm"
	printf '%s\n' "$fallback_text" >> "$target_file"
	cfip_log WARN "Failed to fetch live $label list ($url); using built-in fallback"
	return 0
}

cfip_collect_sources() {
	local out_file="$1"
	local raw_file="${out_file}.raw.$$"
	local url_file="${out_file}.urls.$$"
	local bad_file="${out_file}.bad.$$"
	local include_v4 include_v6 custom_ips legacy_urls url tmp_dl bad_entry

	: > "$raw_file"
	: > "$url_file"
	: > "$bad_file"

	include_v4="$(cfip_uci_get include_cf_v4 '1')"
	include_v6="$(cfip_uci_get include_cf_v6 '0')"
	custom_ips="$(cfip_uci_get custom_ips '')"
	legacy_urls="$(cfip_uci_get_list source_urls)"

	if [ "$include_v4" = "1" ]; then
		cfip_fetch_official_list "$CFIP_OFFICIAL_V4_URL" "$CFIP_BUILTIN_V4" "$raw_file" "Cloudflare IPv4"
	fi

	if [ "$include_v6" = "1" ]; then
		cfip_fetch_official_list "$CFIP_OFFICIAL_V6_URL" "$CFIP_BUILTIN_V6" "$raw_file" "Cloudflare IPv6"
	fi

	if [ -n "$custom_ips" ]; then
		printf '%s\n' "$custom_ips" | cfip_parse_mixed_sources "$raw_file" "$url_file" "$bad_file"
	fi

	if [ -n "$legacy_urls" ]; then
		for url in $legacy_urls; do
			printf '%s\n' "$url" >> "$url_file"
		done
	fi

	if [ -s "$bad_file" ]; then
		while IFS= read -r bad_entry; do
			[ -z "$bad_entry" ] && continue
			cfip_log WARN "Ignored unrecognized source entry: $bad_entry"
		done < "$bad_file"
	fi

	if [ -s "$url_file" ]; then
		local uniq_urls="${out_file}.uurls.$$"
		awk '!seen[$0]++' "$url_file" > "$uniq_urls"
		while IFS= read -r url; do
			[ -z "$url" ] && continue
			case "$url" in
				http://*|https://*)
					tmp_dl="${out_file}.dl.$$"
					if curl -fsSL --connect-timeout 10 --max-time 25 "$url" -o "$tmp_dl" 2>/dev/null; then
						cat "$tmp_dl" >> "$raw_file"
						printf '\n' >> "$raw_file"
						cfip_log INFO "Fetched remote IP source: $url"
					else
						cfip_log WARN "Failed to fetch remote IP source: $url"
					fi
					rm -f "$tmp_dl"
					;;
				*)
					cfip_log WARN "Ignored invalid source URL scheme: $url"
					;;
			esac
		done < "$uniq_urls"
		rm -f "$uniq_urls"
	fi

	cfip_normalize_ip_lines < "$raw_file" > "$out_file"
	rm -f "$raw_file" "$url_file" "$bad_file"

	local count
	count="$(wc -l < "$out_file" 2>/dev/null || echo 0)"
	cfip_log INFO "Collected $count unique IP/CIDR source entries"
	[ "$count" -gt 0 ]
}

````

## File: root/usr/libexec/cfip/common.sh
````sh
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

````

## File: root/usr/libexec/cfip/run.sh
````sh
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

````

## File: root/usr/share/rpcd/acl.d/luci-app-cfip.json
````json
{
	"luci-app-cfip": {
		"description": "Grant access to Cloudflare IP Optimizer LuCI control and status",
		"read": {
			"ubus": {
				"luci.cfip": [
					"get_status",
					"get_results",
					"get_log",
					"check_update",
					"get_update_status"
				]
			},
			"uci": [ "cfip" ]
		},
		"write": {
			"ubus": {
				"luci.cfip": [
					"run_now",
					"stop_now",
					"sync_github",
					"download_cfst",
					"clear_log",
					"self_update"
				]
			},
			"uci": [ "cfip" ]
		}
	}
}

````

## File: root/usr/share/luci/menu.d/luci-app-cfip.json
````json
{
	"admin/services/cfip": {
		"title": "CF IP 優選",
		"order": 60,
		"action": {
			"type": "view",
			"path": "cfip/main"
		},
		"depends": {
			"acl": [ "luci-app-cfip" ],
			"uci": { "cfip": true }
		}
	}
}

````

## File: root/etc/init.d/cfip
````d/cfip
#!/bin/sh /etc/rc.common

START=95
STOP=10
USE_PROCD=1

CRON_FILE="/etc/crontabs/root"
CRON_TAG="# luci-app-cfip"

_ensure_permissions() {
	if [ -f /etc/config/cfip ]; then
		chmod 0600 /etc/config/cfip
	fi
	mkdir -p /etc/cfip /var/run/cfip /var/log
}

_notify_cron() {
	if [ -x /usr/bin/crontab ]; then
		/usr/bin/crontab "$CRON_FILE" >/dev/null 2>&1 || true
	fi
	if [ -d /etc/crontabs ]; then
		printf 'root\n' > /etc/crontabs/cron.update 2>/dev/null || true
	fi
	/etc/init.d/cron restart >/dev/null 2>&1 || /etc/init.d/cron start >/dev/null 2>&1 || true
}

_sync_cron() {
	local enabled cron_enabled cron_preset cron_expr expr tmp_cron
	config_load cfip
	config_get enabled main enabled '1'
	config_get cron_enabled main cron_enabled '0'
	config_get cron_preset main cron_preset '0 */6 * * *'
	config_get cron_expr main cron_expr ''

	if [ "$cron_preset" = "custom" ]; then
		expr="$cron_expr"
	else
		expr="$cron_preset"
	fi

	mkdir -p /etc/crontabs
	touch "$CRON_FILE"
	tmp_cron="/tmp/cfip_cron.$$"
	grep -vF "$CRON_TAG" "$CRON_FILE" > "$tmp_cron" 2>/dev/null || true

	if [ "$enabled" = "1" ] && [ "$cron_enabled" = "1" ] && [ -n "$expr" ]; then
		printf '%s /usr/libexec/cfip/run.sh >/dev/null 2>&1 %s\n' "$expr" "$CRON_TAG" >> "$tmp_cron"
	fi

	if ! cmp -s "$tmp_cron" "$CRON_FILE" 2>/dev/null; then
		mv "$tmp_cron" "$CRON_FILE"
		chmod 0600 "$CRON_FILE" 2>/dev/null || true
		_notify_cron
	else
		rm -f "$tmp_cron"
	fi
}

start_service() {
	_ensure_permissions
	_sync_cron
}

stop_service() {
	local tmp_cron
	if [ -f "$CRON_FILE" ]; then
		tmp_cron="/tmp/cfip_cron.$$"
		grep -vF "$CRON_TAG" "$CRON_FILE" > "$tmp_cron" 2>/dev/null || true
		if ! cmp -s "$tmp_cron" "$CRON_FILE" 2>/dev/null; then
			mv "$tmp_cron" "$CRON_FILE"
			chmod 0600 "$CRON_FILE" 2>/dev/null || true
			_notify_cron
		else
			rm -f "$tmp_cron"
		fi
	fi
}

reload_service() {
	_ensure_permissions
	_sync_cron
}

service_triggers() {
	procd_add_reload_trigger "cfip"
}

````

## File: root/etc/config/cfip
````/root/etc/config/cfip
config cfip 'main'
	option enabled '1'
	option direct_connect '1'
	option direct_nft_bypass '1'
	option direct_iface ''
	option probe_mode 'auto'
	option cfst_bin '/usr/bin/cfst'
	option cfst_arch 'amd64'
	option httping '0'
	option colo_mode 'blacklist'
	option cfcolo ''
	option verify_domain ''
	option verify_ws '1'
	option auto_expand_24 '1'
	option pass2_delay '15'
	option auto_save_24 '0'
	option speed_url_preset 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg'
	option speed_url 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg'
	option auto_switch_speed_url '1'
	option threads '200'
	option min_latency '1'
	option max_latency '250'
	option min_speed '0'
	option filter_zero_speed '1'
	option top_n '10'
	option output_format 'ip_only'
	option output_file '/etc/cfip/best_ips.txt'
	option include_cf_v4 '1'
	option include_cf_v6 '0'
	option custom_ips ''
	option cron_enabled '0'
	option cron_preset '0 */6 * * *'
	option cron_expr '0 */6 * * *'
	option github_proxy_preset ''
	option github_api_proxy ''
	option github_enabled '0'
	option github_repo ''
	option github_branch 'main'
	option github_path 'best_ips.txt'
	option github_token ''
	option github_upload_proxy ''
	option commit_message 'chore(cfip): update best Cloudflare IPs'
	option skip_unchanged '1'

````

## File: root/etc/uci-defaults/99_cfip
````/root/etc/uci-defaults/99_cfip
#!/bin/sh

chmod 0600 /etc/config/cfip 2>/dev/null || true
mkdir -p /etc/cfip /var/run/cfip

if ! uci -q get ucitrack.@cfip[0] >/dev/null 2>&1; then
	uci -q batch <<-EOF
		add ucitrack cfip
		set ucitrack.@cfip[-1].init='cfip'
		commit ucitrack
	EOF
fi

/etc/init.d/cfip enable >/dev/null 2>&1 || true
/etc/init.d/cfip start >/dev/null 2>&1 || true
/etc/init.d/rpcd reload >/dev/null 2>&1 || true

exit 0

````

## File: GLOSSARY.md
````md
# Domain Glossary (`luci-app-cfip`)

| 術語 (Term) | 定義 (Definition) | 對應檔案 / UCI 鍵名 |
| :--- | :--- | :--- |
| **IP Source (IP 源)** | 提供候選 Cloudflare IP / CIDR 的來源（內建官方 IPv4/IPv6 段、本地自訂文字清單、遠端 HTTP/HTTPS 訂閱 URL）。 | `/usr/libexec/cfip/sources.sh`, `cfip.main.custom_ips`, `cfip.main.source_urls` |
| **Probe Engine (測速引擎)** | 執行延遲測試與下載頻寬篩選的核心模組，支援 `CloudflareST (cfst)` 與內建 `curl` 降級模式。 | `/usr/libexec/cfip/probe.sh`, `cfip.main.probe_mode` |
| **Best IP List (優選清單)** | 依延遲與速度排序並截取前 `top_n` 筆有效 IP 後生成的最終產物。 | `/etc/cfip/best_ips.txt`, `/var/run/cfip/results.json` |
| **Circuit Breaker (熔斷保護)** | 當優選結果為 0 筆有效 IP 時，保留舊有清單並中止 GitHub 遠端覆蓋的安全機制。 | `/usr/libexec/cfip/run.sh` |
| **GitHub Sync (遠端同步)** | 透過 GitHub REST Contents API（含遠端 `sha` 查詢與差異略過）將優選清單推送至指定倉庫分支。 | `/usr/libexec/cfip/gh_sync.sh` |
| **APK Package (25.12 套件)** | 符合 OpenWrt 25.12+ `apk-tools v3` 規範的可安裝套件檔。 | `luci-app-cfip-*.apk` |

````

## File: README.md
````md
# luci-app-cfip (OpenWrt / ImmortalWrt 25.12+)

專為 **OpenWrt 25.12.6+** 與 **ImmortalWrt 25.12.x**（`apk` 套件系統與現代純 JS LuCI）設計的 Cloudflare 優選 IP 插件。支援混合 IP 源自動識別、強制直連防代理繞過、自訂網域 WebSocket `403` 篩選、定時優選與結果自動推送至 GitHub 倉庫。

> 註：OpenWrt / ImmortalWrt **24.10 及更早版本**使用 `opkg`（`.ipk` 格式），無法直接安裝 `.apk`。

---

## 功能特色

- **現代 LuCI 前端**：純 JavaScript (`L.form` / `L.Poll`) + `rpcd` `ubus` 後端，不依賴 `luci-compat`。
- **強制直連防代理繞過**：
  - 自動清除代理環境變數、綁定真實 WAN 出口介面（`ubus` 自動偵測或手動指定）。
  - 以 `cgroupv2 + nftables + ip rule` 僅針對測速進程繞過本機代理插件（OpenClash / Passwall / Passwall2 / HomeProxy / Nikki），不影響 LAN 設備；建立規則前自動冪等清理異常中斷殘留規則。
  - 針對 `honk` / `dae` 等 eBPF 代理提供 `cfst` / `cfip_curl` 專屬進程名隔離。
- **探測與下載完全分離（保護測速源與 Worker 額度）**：
  - **CloudflareST (`cfst`)**：介面一鍵下載/更新（支援全架構），內建 6 組 GitHub 下載加速鏡像與自定義地址。
  - **分離測速管線**：無論是否開啟「自動展開 `/24`」，前段延遲（Ping / HTTPing）、機房篩選（`-cfcolo`）與自訂網域 WS 驗證**一律先走 Cloudflare 官方 0 流量端點 / 驗證網域**；通過後才抽取延遲最低的少量 Top 候選 IP，使用你指定的測速 URL（如自建 Worker）實測下載頻寬。
  - **自建 Cloudflare Workers 助手**：測速 URL 欄位旁附設 **`?`** 按鈕，提供免改代碼版 `worker.js`（環境變數設定 `SECRET_PATH`）、隨機路徑產生器與一鍵複製教學（註：大流量非 HTML 傳輸存在遭 Cloudflare 封鎖網域之風險，請勿綁定主力網域，相關風險須自行承擔）。
  - **智慧跨源換源重測**：出現下載失敗或配額/限流時，自動依 `-dn` 實際測速缺口計算失敗數量（不誤判未測速的 `0.00` 候選列），跳過同主機來源並先以輕量預檢排除 `403`/`404`/`429`/`5xx` 失效源。
  - **內建 `curl` 備援模式**：無需外部二進制檔即可透過 `curl --resolve --interface` 測試 TLS TTFB、下載速度並解析 `CF-RAY` 機房。
  - **HTTPing 與機房對照表**：支援 `-httping` 與 `-cfcolo` 黑/白名單篩選，輸入框旁附設 **`?`** 互動視窗（含 300+ 個全球機房中英文代碼，支援搜尋、點擊勾選與一鍵排除不支援 AI 地區）。
- **自訂網域 / WebSocket 403 驗證與 `/24` 深度展開**：
  - 可填入自己的網域或 WebSocket 端點（例如 `https://your.domain.com/ws` 或 `wss://your.domain.com/ws`），於下載測速前自動剔除邊緣回傳 `403` / `5xx` / 超時的不可用 IP（正確認別 `101 Switching Protocols`）。
  - 開啟「自動展開 `/24`」時走 **3 輪精篩**（Pass 1 子網探針 + WS 預驗 → Pass 2 展開 `/24` 全量走官方 0 流量端點 → Pass 3 抽取 Top 候選下載測速）；關閉時走 **2 輪分離**（Pass 1 直接走官方端點測延遲與 WS 驗證 → Pass 2 抽取 Top 候選下載測速）。
  - 可選擇自動將通過驗證的新發現黃金 `/24` 網段去重寫入「自訂 IP 源」。
- **統一 IP 源管理**：
  - 勾選官方段時優先從 `https://www.cloudflare.com/ips-v4` / `ips-v6` 即時拉取最新網段（離線自動降級內建備份）。
  - 單一輸入框自動識別混用的單一 IP、`IP:PORT#備註`、`[IPv6]:PORT#備註`、CIDR 網段與 `http(s)://` 遠端訂閱網址，自動拉取合併去重。
- **彈性輸出格式**：支援純 IP、完整 CSV，以及帶中文機房標籤格式：`104.21.231.10#SEA(西雅圖):348ms | 27.76 MB/s`。
- **定時自動優選與 GitHub 同步**：
  - 透過 `crond` 依自訂週期執行，並以輕量 `curl` 呼叫 GitHub Contents REST API（無需安裝 `git`），自動取得檔案 `sha` 並在內容無變化時略過提交。
  - 下載加速鏡像與 API 上傳反代完全隔離，避免 PAT Token 傳送給第三方公開下載站。
- **安全與日誌保護**：
  - UCI 設定檔權限鎖定 `0600`，日誌自動將 Token 遮罩為 `<REDACTED>`。
  - **熔斷保護**：若無任何有效通過驗證的 IP，保留本地舊名單並中止覆蓋 GitHub。
  - 底部「運行日誌」支援智慧捲動至最底、旁附「清空日誌」按鈕，且檔案超過 **5MB** 時自動清空重置。

---

## 安裝與升級方式（OpenWrt / ImmortalWrt 25.12+）

### 方式 A：SSH 一鍵全自動安裝與升級（推薦，提供直連版與鏡像版）

在路由器 SSH 執行以下短指令（自動匯入公鑰、安裝/升級最新 `.apk` 並清除 `/tmp/` 暫存檔）：

- **直連版**（路由器可直接連通 GitHub）：
```sh
wget -qO- "https://raw.githubusercontent.com/sammy0101/luci-app-cfip/main/install.sh" | sh
```

- **鏡像加速版**（無法直連 GitHub / 需透過加速鏡像，內建 `ghfast.top` / `gh-proxy` 多節點備援且免除 API 依賴）：
```sh
wget -qO- "https://ghfast.top/https://raw.githubusercontent.com/sammy0101/luci-app-cfip/main/install-mirror.sh" | sh
```

> 若想自訂鏡像站，也可執行：`MIRROR="https://gh-proxy.org/" sh` 搭配上述腳本。

---

### 方式 B：LuCI 網頁「上傳套件」直接安裝

> 導入一次簽名公鑰後，未來升級新版 `.apk` 皆可直接在 **LuCI → 系統 → 軟體套件 → 上傳套件** 安裝，不再出現 `UNTRUSTED signature` 錯誤。

#### 1. 在路由器 SSH 導入簽名公鑰（僅需執行一次）

```sh
mkdir -p /etc/apk/keys
wget -O /etc/apk/keys/luci-app-cfip.pem "https://github.com/sammy0101/luci-app-cfip/releases/latest/download/luci-app-cfip.pem"
echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
```

#### 2. LuCI 網頁直接安裝

1. 前往 [sammy0101/luci-app-cfip Releases](https://github.com/sammy0101/luci-app-cfip/releases) 下載最新 `luci-app-cfip-*.apk`。
2. 進入 OpenWrt LuCI：**系統 → 軟體套件 → 上傳套件**，選擇 `.apk` 上傳並安裝。
3. 重新整理瀏覽器（若升級後沒看到新欄位，按 `F12` → Network 勾選 `Disable cache` 後按 `F5`，或使用無痕視窗），即可於 **服務 → CF IP 優選** 開啟介面。

---

### 方式 C：手動上傳 `/tmp/` 後 SSH 安裝（免導入公鑰）

上傳 `.apk` 至路由器 `/tmp/` 後執行（安裝成功後自動刪除 `/tmp/` 暫存檔）：

```sh
apk update && apk add --force-reinstall --allow-untrusted /tmp/luci-app-cfip-*.apk && rm -f /tmp/luci-app-cfip-*.apk && /etc/init.d/rpcd reload
```

---

## 代理插件直連相容設定

- **OpenClash / Passwall / Passwall2 / HomeProxy / Nikki（`nftables` 類）**：保持本插件「強制直連測速」與「cgroupv2 + nftables 代理鏈旁路」開啟即可自動繞過（若日誌提示缺乏核心模組，請執行 `apk update && apk add kmod-nft-socket`）。
- **`honk` / `dae`（eBPF 內核層透明代理）**：因 eBPF 攔截位置早於 `nftables`，請在 `honk` / `dae` 的 `routing { ... }` 規則**最上方**加入以下一行，精準放行測速進程直連（不影響 LAN 與系統其他 `curl` 流量）：

```text
pname(cfst, cfip_curl) -> direct(must)
```

---

## GitHub 同步 Token 權限設定

### 推薦：Fine-grained personal access tokens（最小權限）
1. **Repository access**：選 `Only select repositories` → 僅授權存放優選 IP 的目標倉庫。
2. **Permissions → Repository permissions**：將 **`Contents`** 設為 **`Read and write`**（其餘保持 `No access`）。

### 相容：Tokens (classic)
- **目標倉庫為公開（Public）**：只勾選 `repo` 底下的 **`public_repo`**。
- **目標倉庫為私人（Private）**：勾選最上方主框 **`repo`**。

---

## 解除安裝

```sh
apk del luci-app-cfip
```

---

## 維護者發版與簽章設定

1. 生成一次 ECDSA P-256 私鑰：
   ```sh
   openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out cfip-private.pem
   ```
2. 前往 [sammy0101/luci-app-cfip Secrets 設定](https://github.com/sammy0101/luci-app-cfip/settings/secrets/actions) → **New repository secret**，建立名為 `APK_SIGN_KEY` 的 Secret 並貼上私鑰完整內容。
3. 前往 GitHub **Actions → Build & Test luci-app-cfip → Run workflow**：
   - 勾選 `Publish GitHub Release after build`，並於 `release_tag` 填入遞增版號（例如 `v1.0.10`），CI 會自動同步更新 `PKG_VERSION`、執行單元測試、編譯並簽章 `.apk`、連同 `luci-app-cfip.pem` 一併發佈至 Release。

---

## 開發與測試

```sh
dash tests/test_cfip.sh
```

````

## File: htdocs/luci-static/resources/view/cfip/main.js
````js
'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
'require poll';

var callGetStatus = rpc.declare({
	object: 'luci.cfip',
	method: 'get_status',
	expect: {}
});

var callGetResults = rpc.declare({
	object: 'luci.cfip',
	method: 'get_results',
	expect: {}
});

var callGetLog = rpc.declare({
	object: 'luci.cfip',
	method: 'get_log',
	expect: {}
});

var callRunNow = rpc.declare({
	object: 'luci.cfip',
	method: 'run_now',
	expect: {}
});

var callStopNow = rpc.declare({
	object: 'luci.cfip',
	method: 'stop_now',
	expect: {}
});

var callSyncGithub = rpc.declare({
	object: 'luci.cfip',
	method: 'sync_github',
	expect: {}
});

var callDownloadCfst = rpc.declare({
	object: 'luci.cfip',
	method: 'download_cfst',
	params: ['arch'],
	expect: {}
});

var callClearLog = rpc.declare({
	object: 'luci.cfip',
	method: 'clear_log',
	expect: {}
});

var callCheckUpdate = rpc.declare({
	object: 'luci.cfip',
	method: 'check_update',
	expect: {}
});

var callGetUpdateStatus = rpc.declare({
	object: 'luci.cfip',
	method: 'get_update_status',
	expect: {}
});

var callSelfUpdate = rpc.declare({
	object: 'luci.cfip',
	method: 'self_update',
	expect: {}
});

var WORKER_CODE = [
	"// Cloudflare Workers 測速端點（免改代碼版：所有設定皆透過 Worker 環境變數注入）",
	"// 必填環境變數 (Settings -> Variables and Secrets):",
	"//   SECRET_PATH  : 專屬私密路徑（例如 /cfip-speed-9a7c2e1b）",
	"// 選填環境變數:",
	"//   DEFAULT_MB   : 預設測速檔案大小 MiB（預設 200）",
	"//   MAX_MB       : ?bytes= 參數允許上限 MiB（預設 1024）",
	"",
	"const CHUNK_SIZE = 1024 * 1024; // 1 MiB 靜態分塊",
	"",
	"// Isolate 冷啟動時一次性生成 1 MiB 不可壓縮偽隨機資料（避免全 0 資料被壓縮導致測速失真）",
	"const STATIC_CHUNK = new Uint8Array(CHUNK_SIZE);",
	"(() => {",
	"  const view = new Uint32Array(STATIC_CHUNK.buffer);",
	"  let x = 0x9e3779b9;",
	"  for (let i = 0; i < view.length; i++) {",
	"    x ^= x << 13;",
	"    x ^= x >>> 17;",
	"    x ^= x << 5;",
	"    view[i] = x;",
	"  }",
	"})();",
	"",
	"function normalizeSecretPath(raw) {",
	"  const trimmed = String(raw || '').trim();",
	"  if (!trimmed) return null;",
	"  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;",
	"}",
	"",
	"function parsePositiveInt(raw, fallback) {",
	"  const n = Number(raw);",
	"  if (!Number.isFinite(n) || n <= 0) return fallback;",
	"  return Math.floor(n);",
	"}",
	"",
	"function parseTotalBytes(url, defaultBytes, maxBytes) {",
	"  const raw = url.searchParams.get('bytes');",
	"  if (!raw) return defaultBytes;",
	"  const n = Number(raw);",
	"  if (!Number.isFinite(n) || n <= 0) return defaultBytes;",
	"  return Math.min(Math.max(Math.floor(n), 1024), maxBytes);",
	"}",
	"",
	"function parseRange(rangeHeader, totalBytes) {",
	"  if (!rangeHeader) return null;",
	"  const match = /^bytes=(\\d*)-(\\d*)$/i.exec(rangeHeader.trim());",
	"  if (!match) return null;",
	"",
	"  const startStr = match[1];",
	"  const endStr = match[2];",
	"  if (startStr === '' && endStr === '') return null;",
	"",
	"  let start;",
	"  let end;",
	"  if (startStr === '') {",
	"    const suffixLen = Number(endStr);",
	"    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { invalid: true };",
	"    start = Math.max(0, totalBytes - suffixLen);",
	"    end = totalBytes - 1;",
	"  } else {",
	"    start = Number(startStr);",
	"    end = endStr === '' ? totalBytes - 1 : Math.min(Number(endStr), totalBytes - 1);",
	"  }",
	"",
	"  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalBytes || start > end) {",
	"    return { invalid: true };",
	"  }",
	"  return { invalid: false, start, end };",
	"}",
	"",
	"function createSliceStream(startByte, lengthBytes) {",
	"  let pos = startByte;",
	"  let remaining = lengthBytes;",
	"  let cancelled = false;",
	"",
	"  return new ReadableStream({",
	"    pull(controller) {",
	"      if (cancelled || remaining <= 0) {",
	"        controller.close();",
	"        return;",
	"      }",
	"      const offsetInChunk = pos % CHUNK_SIZE;",
	"      const take = Math.min(remaining, CHUNK_SIZE - offsetInChunk);",
	"      const slice = (offsetInChunk === 0 && take === CHUNK_SIZE)",
	"        ? STATIC_CHUNK",
	"        : STATIC_CHUNK.subarray(offsetInChunk, offsetInChunk + take);",
	"",
	"      controller.enqueue(slice);",
	"      pos += take;",
	"      remaining -= take;",
	"",
	"      if (remaining <= 0) {",
	"        controller.close();",
	"      }",
	"    },",
	"    cancel() {",
	"      cancelled = true;",
	"    }",
	"  });",
	"}",
	"",
	"export default {",
	"  async fetch(request, env) {",
	"    if (request.method !== 'GET' && request.method !== 'HEAD') {",
	"      return new Response('Method Not Allowed', { status: 405 });",
	"    }",
	"",
	"    const secretPath = normalizeSecretPath(env && env.SECRET_PATH);",
	"    if (!secretPath) {",
	"      return new Response('Missing SECRET_PATH environment variable', { status: 503 });",
	"    }",
	"",
	"    const url = new URL(request.url);",
	"    if (url.pathname !== secretPath) {",
	"      return new Response('Not Found', { status: 404 });",
	"    }",
	"",
	"    const maxMb = parsePositiveInt(env && env.MAX_MB, 1024);",
	"    const defaultMb = Math.min(parsePositiveInt(env && env.DEFAULT_MB, 200), maxMb);",
	"    const maxBytes = maxMb * 1024 * 1024;",
	"    const defaultBytes = defaultMb * 1024 * 1024;",
	"",
	"    const totalBytes = parseTotalBytes(url, defaultBytes, maxBytes);",
	"    const range = parseRange(request.headers.get('Range'), totalBytes);",
	"",
	"    if (range && range.invalid) {",
	"      return new Response('Range Not Satisfiable', {",
	"        status: 416,",
	"        headers: {",
	"          'Content-Range': `bytes */${totalBytes}`,",
	"          'Cache-Control': 'no-store, no-transform'",
	"        }",
	"      });",
	"    }",
	"",
	"    const start = range ? range.start : 0;",
	"    const end = range ? range.end : totalBytes - 1;",
	"    const contentLength = end - start + 1;",
	"    const status = range ? 206 : 200;",
	"",
	"    const headers = {",
	"      'Content-Type': 'application/octet-stream',",
	"      'Content-Length': String(contentLength),",
	"      'Accept-Ranges': 'bytes',",
	"      'Cache-Control': 'no-store, no-transform',",
	"      'X-Content-Type-Options': 'nosniff'",
	"    };",
	"    if (range) {",
	"      headers['Content-Range'] = `bytes ${start}-${end}/${totalBytes}`;",
	"    }",
	"",
	"    if (request.method === 'HEAD') {",
	"      return new Response(null, { status, headers });",
	"    }",
	"",
	"    const body = createSliceStream(start, contentLength);",
	"    return new Response(body, { status, headers });",
	"  }",
	"};"
].join('\n');

var AI_UNSUPPORTED_COLOS = [
	'HKG', 'MFM', 'DME', 'LED', 'MSQ',
	'PKX', 'SHA', 'CAN', 'SZX', 'FUO', 'FOC', 'HAK', 'SJW', 'TNA', 'TAO',
	'KHN', 'KWE', 'HGH', 'CZX', 'KMG', 'CGO', 'TYN', 'CSX', 'DLC', 'CKG',
	'XFN', 'JXG', 'XIY', 'TEN', 'HYN', 'ACX', 'LYA', 'AVA', 'LHW', 'WUH', 'CGD'
];

var COLO_GROUPS = [
	{
		region: '亞太地區（含台灣/日本/韓國/東南亞/南亞/港澳/中國大陸）',
		items: [
			['HKG', '香港'], ['MFM', '澳門'], ['TPE', '台北'], ['KHH', '高雄'],
			['NRT', '東京'], ['KIX', '大阪'], ['FUK', '福岡'], ['OKA', '沖繩'],
			['ICN', '首爾'], ['SIN', '新加坡'], ['KUL', '吉隆坡'], ['JHB', '新山'],
			['KCH', '古晉'], ['BKK', '曼谷'], ['CNX', '清邁'], ['URT', '素叻他尼'],
			['MNL', '馬尼拉'], ['CEB', '宿霧'], ['CRK', '克拉克'], ['CGY', '卡加延德奧羅'],
			['CGK', '雅加達'], ['DPS', '峇里島'], ['JOG', '日惹'], ['MLG', '瑪琅'],
			['HAN', '河內'], ['SGN', '胡志明市'], ['DAD', '峴港'], ['PNH', '金邊'],
			['VTE', '永珍'], ['BWN', '斯里巴加灣'], ['GUM', '關島'], ['ULN', '烏蘭巴托'],
			['DEL', '新德里'], ['BOM', '孟買'], ['BLR', '班加羅爾'], ['MAA', '清奈'],
			['HYD', '海得拉巴'], ['CCU', '加爾各答'], ['AMD', '艾哈邁達巴德'], ['PNQ', '浦那'],
			['COK', '柯枝'], ['CNN', '坎努爾'], ['CJB', '哥印拜陀'], ['IXC', '昌迪加爾'],
			['JAI', '齋浦爾'], ['LKO', '勒克瑙'], ['PAT', '巴特那'], ['BBI', '布巴內什瓦爾'],
			['AGR', '阿格拉'], ['KNU', '坎普爾'], ['NAG', '那格浦爾'], ['BDQ', '巴羅達'],
			['UDR', '烏代浦'], ['AIP', '賈朗達爾'], ['LUH', '盧迪亞納'], ['JRG', '桑巴爾普爾'],
			['TEZ', '提茲普爾'], ['DAC', '達卡'], ['CGP', '吉大港'], ['CMB', '可倫坡'],
			['MLE', '馬列'], ['KTM', '加德滿都'], ['PBH', '廷布'], ['ISB', '伊斯蘭馬巴德'],
			['KHI', '喀拉蚩'], ['LHE', '拉合爾'], ['NQZ', '阿斯塔納'], ['FRU', '比什凱克'],
			['DYU', '杜尚別'], ['PKX', '北京'], ['SHA', '上海'], ['CAN', '廣州'],
			['SZX', '深圳'], ['FUO', '佛山'], ['FOC', '福州'], ['HAK', '海口'],
			['SJW', '衡水'], ['TNA', '濟南'], ['TAO', '青島'], ['KHN', '南昌'],
			['KWE', '貴陽'], ['HGH', '紹興'], ['CZX', '常州'], ['KMG', '昆明'],
			['CGO', '鄭州'], ['TYN', '陽泉'], ['CSX', '長沙'], ['DLC', '大連'],
			['CKG', '重慶'], ['XFN', '襄陽'], ['JXG', '嘉興'], ['XIY', '寶雞'],
			['TEN', '銅仁'], ['HYN', '台州'], ['ACX', '興義'], ['LYA', '洛陽'],
			['AVA', '安順'], ['LHW', '蘭州'], ['WUH', '武漢'], ['CGD', '常德']
		]
	},
	{
		region: '北美洲（美國/加拿大/墨西哥/加勒比）',
		items: [
			['SJC', '聖荷西'], ['LAX', '洛杉磯'], ['SFO', '舊金山'], ['SMF', '沙加緬度'],
			['SAN', '聖地牙哥'], ['SEA', '西雅圖'], ['PDX', '波特蘭'], ['LAS', '拉斯維加斯'],
			['PHX', '鳳凰城'], ['DEN', '丹佛'], ['SLC', '鹽湖城'], ['ABQ', '阿爾伯克基'],
			['HNL', '檀香山'], ['ANC', '安克拉治'], ['ORD', '芝加哥'], ['DFW', '達拉斯'],
			['IAH', '休士頓'], ['AUS', '奧斯汀'], ['SAT', '聖安東尼奧'], ['OKC', '奧克拉荷馬市'],
			['MCI', '堪薩斯城'], ['STL', '聖路易斯'], ['OMA', '奧馬哈'], ['MSP', '明尼阿波利斯'],
			['FSD', '蘇福爾斯'], ['MEM', '孟菲斯'], ['BNA', '納許維爾'], ['IAD', '華盛頓'],
			['EWR', '紐瓦克'], ['JFK', '紐約'], ['BOS', '波士頓'], ['PHL', '費城'],
			['PIT', '匹茲堡'], ['CLE', '克里夫蘭'], ['CMH', '哥倫布'], ['CVG', '辛辛那提'],
			['DTW', '底特律'], ['IND', '印第安納波利斯'], ['CLT', '夏洛特'], ['RDU', '羅利達勒姆'],
			['ATL', '亞特蘭大'], ['MIA', '邁阿密'], ['TPA', '坦帕'], ['JAX', '傑克遜維爾'],
			['TLH', '塔拉哈西'], ['BGR', '班戈'], ['ORF', '諾福克'], ['RIC', '里奇蒙'],
			['YYZ', '多倫多'], ['YUL', '蒙特婁'], ['YVR', '溫哥華'], ['YYC', '卡加利'],
			['YWG', '溫尼伯'], ['YXE', '薩斯卡通'], ['YHZ', '哈利法克斯'], ['MEX', '墨西哥城'],
			['GDL', '瓜達拉哈拉'], ['QRO', '克雷塔羅'], ['MTY', '蒙特雷'], ['GUA', '瓜地馬拉市'],
			['SJU', '聖胡安'], ['KIN', '京斯敦'], ['SDQ', '聖多明哥'], ['STI', '聖地牙哥(多)'],
			['BGI', '布里奇敦']
		]
	},
	{
		region: '歐洲地區（含西歐/北歐/東歐/俄/白俄）',
		items: [
			['LHR', '倫敦'], ['MAN', '曼徹斯特'], ['DUB', '都柏林'], ['AMS', '阿姆斯特丹'],
			['BRU', '布魯塞爾'], ['LUX', '盧森堡'], ['CDG', '巴黎'], ['LYS', '里昂'],
			['MRS', '馬賽'], ['BOD', '波爾多'], ['FRA', '法蘭克福'], ['MUC', '慕尼黑'],
			['DUS', '杜塞道夫'], ['TXL', '柏林'], ['HAM', '漢堡'], ['STR', '斯圖加特'],
			['ZRH', '蘇黎世'], ['GVA', '日內瓦'], ['VIE', '維也納'], ['BTS', '布拉提斯拉瓦'],
			['PRG', '布拉格'], ['WAW', '華沙'], ['WRO', '弗羅茨瓦夫'], ['BUD', '布達佩斯'],
			['OTP', '布加勒斯特'], ['SOF', '索菲亞'], ['BEG', '貝爾格萊德'], ['ZAG', '薩格勒布'],
			['LJU', '盧比安納'], ['SKP', '斯科普里'], ['TIA', '地拉那'], ['PRN', '普里斯提納'],
			['ATH', '雅典'], ['SKG', '塞薩洛尼基'], ['MAD', '馬德里'], ['BCN', '巴塞隆納'],
			['LIS', '里斯本'], ['MXP', '米蘭'], ['FCO', '羅馬'], ['PMO', '巴勒莫'],
			['MLA', '瓦萊塔'], ['LCA', '尼科西亞'], ['CPH', '哥本哈根'], ['ARN', '斯德哥爾摩'],
			['GOT', '哥德堡'], ['OSL', '奧斯陸'], ['HEL', '赫爾辛基'], ['KEF', '雷克雅維克'],
			['TLL', '塔林'], ['RIX', '里加'], ['VNO', '維爾紐斯'], ['KBP', '基輔'],
			['KIV', '基希涅夫'], ['IST', '伊斯坦堡'], ['ADB', '伊茲密爾'], ['TBS', '第比利斯'],
			['ALA', '阿拉木圖'], ['AKX', '阿克托貝'], ['DME', '莫斯科'], ['LED', '聖彼得堡'],
			['MSQ', '明斯克']
		]
	},
	{
		region: '拉丁美洲與加勒比',
		items: [
			['GRU', '聖保羅'], ['GIG', '里約熱內盧'], ['VCP', '坎皮納斯'], ['BSB', '巴西利亞'],
			['CNF', '貝洛奧里藏特'], ['CWB', '庫里提巴'], ['POA', '阿雷格里港'], ['FLN', '弗洛里亞諾波利斯'],
			['FOR', '福塔雷薩'], ['REC', '勒西菲'], ['SSA', '薩爾瓦多'], ['BEL', '貝倫'],
			['MAO', '馬瑙斯'], ['GYN', '戈亞尼亞'], ['VIX', '維多利亞'], ['CGB', '庫亞巴'],
			['PMW', '帕爾馬斯'], ['UDI', '烏貝蘭迪亞'], ['RAO', '里貝朗普雷圖'], ['SJP', '聖若澤杜里奧普雷圖'],
			['SJK', '聖若澤杜斯坎普斯'], ['SOD', '索羅卡巴'], ['QWJ', '亞美利加納'], ['ARU', '阿拉薩圖巴'],
			['CFC', '卡薩多爾'], ['XAP', '沙佩科'], ['JOI', '若因維利'], ['NVT', '廷博'],
			['JDO', '北茹阿澤魯'], ['CAW', '坎普斯'], ['EZE', '布宜諾斯艾利斯'], ['COR', '哥多華'],
			['NQN', '內烏肯'], ['SCL', '聖地牙哥(智)'], ['ARI', '阿里卡'], ['ASU', '亞松森'],
			['BOG', '波哥大'], ['MDE', '麥德林'], ['CLO', '卡利'], ['BAQ', '巴蘭基亞'],
			['LIM', '利馬'], ['UIO', '基多'], ['GYE', '瓜亞基爾'], ['LPB', '拉巴斯'],
			['PTY', '巴拿馬城'], ['SJO', '聖荷西(哥)'], ['TGU', '德古西加巴'], ['SAP', '聖佩德羅蘇拉'],
			['GEO', '喬治敦'], ['PBM', '帕拉馬里博'], ['POS', '西班牙港'], ['GND', '聖喬治']
		]
	},
	{
		region: '中東地區',
		items: [
			['DXB', '杜拜'], ['DOH', '杜哈'], ['BAH', '麥納瑪'], ['KWI', '科威特城'],
			['MCT', '馬斯喀特'], ['DMM', '達曼'], ['RUH', '利雅德'], ['JED', '吉達'],
			['AMM', '安曼'], ['BEY', '貝魯特'], ['TLV', '特拉維夫'], ['HFA', '海法'],
			['ZDM', '拉馬拉'], ['BGW', '巴格達'], ['BSR', '巴斯拉'], ['EBL', '艾比爾'],
			['ISU', '蘇萊曼尼亞'], ['NJF', '納傑夫'], ['XNH', '納西里耶'], ['GYD', '巴庫'],
			['LLK', '阿斯塔拉'], ['EVN', '葉里溫']
		]
	},
	{
		region: '非洲地區',
		items: [
			['JNB', '約翰尼斯堡'], ['CPT', '開普敦'], ['DUR', '德班'], ['GBE', '嘉柏隆里'],
			['WDH', '溫荷克'], ['HRE', '哈拉雷'], ['MPM', '馬布多'], ['LUN', '路沙卡'],
			['LLW', '里朗威'], ['TNR', '安塔那那利佛'], ['MRU', '路易港'], ['RUN', '聖但尼'],
			['NBO', '奈洛比'], ['MBA', '蒙巴薩'], ['DAR', '三蘭港'], ['KGL', '吉佳利'],
			['EBB', '坎帕拉'], ['ADD', '阿迪斯阿貝巴'], ['JIB', '吉布地'], ['CAI', '開羅'],
			['ALG', '阿爾及爾'], ['ORN', '瓦赫蘭'], ['AAE', '安納巴'], ['CZL', '君士坦丁'],
			['TUN', '突尼斯'], ['ACC', '阿克拉'], ['LOS', '拉哥斯'], ['DKR', '達卡'],
			['ABJ', '阿比讓'], ['ASK', '雅穆蘇克羅'], ['OUA', '瓦加杜古'], ['DLA', '杜阿拉'],
			['FIH', '金夏沙'], ['LAD', '羅安達']
		]
	},
	{
		region: '大洋洲',
		items: [
			['SYD', '雪梨'], ['MEL', '墨爾本'], ['BNE', '布里斯本'], ['PER', '伯斯'],
			['ADL', '阿德萊德'], ['CBR', '坎培拉'], ['HBA', '荷巴特'], ['AKL', '奧克蘭'],
			['CHC', '基督城'], ['SUV', '蘇瓦'], ['PPT', '大溪地'], ['NOU', '努美阿']
		]
	}
];

function generateRandomSecretPath() {
	var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
	var out = '/cfip-speed-';
	var i;
	if (window.crypto && window.crypto.getRandomValues) {
		var buf = new Uint8Array(12);
		window.crypto.getRandomValues(buf);
		for (i = 0; i < buf.length; i++)
			out += chars.charAt(buf[i] % chars.length);
		return out;
	}
	for (i = 0; i < 12; i++)
		out += chars.charAt(Math.floor(Math.random() * chars.length));
	return out;
}

function copyTextWithFeedback(text, targetEl, btnEl, origLabel) {
	function onSuccess() {
		if (btnEl) {
			btnEl.textContent = _('已複製！');
			window.setTimeout(function() {
				btnEl.textContent = origLabel;
			}, 2000);
		}
	}
	function fallbackCopy() {
		if (!targetEl)
			return false;
		targetEl.focus();
		targetEl.select();
		if (typeof targetEl.setSelectionRange === 'function')
			targetEl.setSelectionRange(0, text.length);
		try {
			if (document.execCommand('copy')) {
				onSuccess();
				return true;
			}
		} catch (e) {}
		ui.addNotification(null, E('p', _('自動複製受限，已全選文字，請按 Ctrl+C 手動複製。')), 'info');
		return false;
	}
	if (navigator.clipboard && window.isSecureContext) {
		navigator.clipboard.writeText(text).then(onSuccess).catch(fallbackCopy);
	} else {
		fallbackCopy();
	}
}

function showWorkerModal() {
	var secretPathInput = E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'readonly': 'readonly',
		'style': 'flex:1 1 auto; min-width:180px; font-family:monospace;',
		'value': generateRandomSecretPath()
	});

	var testCmdPre = E('pre', {
		'style': 'margin:6px 0 0 0; padding:8px 10px; background:#1e1e1e; color:#d4d4d4; border-radius:4px; font-size:12px; line-height:1.45; white-space:pre-wrap; overflow-wrap:anywhere;'
	}, '');

	function updateTestCmd() {
		var p = secretPathInput.value;
		testCmdPre.textContent =
			'curl -sS -D - -o /dev/null -r 0-65535 "https://speed.yourdomain.com' + p + '"\n' +
			'# 預期應回傳 HTTP 206 及 content-range: bytes 0-65535/209715200';
	}
	updateTestCmd();

	var copyPathBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-action',
		'click': function(ev) {
			ev.preventDefault();
			copyTextWithFeedback(secretPathInput.value, secretPathInput, copyPathBtn, _('複製路徑'));
		}
	}, _('複製路徑'));

	var regenPathBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'click': function(ev) {
			ev.preventDefault();
			secretPathInput.value = generateRandomSecretPath();
			updateTestCmd();
		}
	}, _('換一組'));

	var codeArea = E('textarea', {
		'readonly': 'readonly',
		'rows': '15',
		'style': 'width:100%; box-sizing:border-box; font-family:monospace; font-size:12px; line-height:1.45; padding:10px; background:#1e1e1e; color:#d4d4d4; border:1px solid #444; border-radius:4px; resize:vertical; white-space:pre;'
	}, WORKER_CODE);

	var copyCodeBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-positive',
		'click': function(ev) {
			ev.preventDefault();
			copyTextWithFeedback(WORKER_CODE, codeArea, copyCodeBtn, _('一鍵複製 Worker 代碼'));
		}
	}, _('一鍵複製 Worker 代碼'));

	ui.showModal(_('自建 Cloudflare Workers 測速端點（免改代碼版・免費額度教學）'), [
		E('div', { 'style': 'max-height:70vh; overflow-y:auto; padding-right:4px; overscroll-behavior:contain;' }, [
			E('div', { 'style': 'margin:0 0 10px 0; padding:8px 10px; border-left:4px solid #c82333; background:rgba(200,35,51,0.1); border-radius:3px; line-height:1.55;' }, [
				E('strong', { 'style': 'color:#dc3545;' }, _('⚠️ 風險提示（封網域風險自行承擔）：')),
				E('span', {}, _('透過 Cloudflare Workers 傳輸大量非 HTML 二進制測速串流（尤其搭配 *.dpdns.org 等免費二級域名）可能觸發 Cloudflare 條款（Section 2.8）或網路濫用風控，導致該網域或端點遭 HTTP 403 封鎖（Website Access Blocked）。請勿綁定重要主力網域；採用自建測速即代表相關封鎖風險由使用者自行承擔，日常建議優先使用內建的 Parallels / 社群 CDN 測速源。'))
			]),
			E('p', { 'style': 'margin-top:0; margin-bottom:8px;' },
				_('此 Worker 腳本所有設定皆改為讀取 Cloudflare 環境變數，貼上部署一次後代碼永遠不用修改。本插件已將「延遲 / HTTPing / 網域 WS 探測」與「大檔下載測速」完全分離：前段探測一律走 Cloudflare 官方端點，最後僅抽取延遲最低的少量候選 IP 呼叫你的 Worker 下載（無論是否開啟「自動展開 /24」，每次都只消耗約 25–60 次請求，免費額度每日 10 萬次完全夠用）。')),
			E('h4', { 'style': 'margin:10px 0 6px 0;' }, _('部署步驟（4 步完成）')),
			E('ol', { 'style': 'margin:0 0 10px 18px; padding:0; line-height:1.6;' }, [
				E('li', {}, _('登入 Cloudflare Dashboard → Workers & Pages → Create → Start with Hello World! → Deploy → 點擊 Edit code，清空並貼上下方 worker.js 代碼後點擊 Deploy。')),
				E('li', {}, [
					_('進入該 Worker 的 '),
					E('strong', {}, 'Settings → Variables and Secrets → Add'),
					_('，新增變數 '),
					E('code', {}, 'SECRET_PATH'),
					_('（建議類型選 Secret），貼入隨機私密路徑（可選另加 '),
					E('code', {}, 'DEFAULT_MB'),
					_(' 預設 200、'),
					E('code', {}, 'MAX_MB'),
					_(' 預設 1024）：')
				]),
				E('div', { 'style': 'display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin:6px 0 8px 0;' }, [
					secretPathInput, copyPathBtn, regenPathBtn
				]),
				E('li', {}, [
					_('進入 '),
					E('strong', {}, 'Settings → Domains & Routes → Add → Custom Domain'),
					_('，綁定獨立測速子網域（例如 '),
					E('code', {}, 'speed.yourdomain.com'),
					_('，切勿使用 *.workers.dev，亦勿使用主力網域或 *.dpdns.org 等高風控免費域名）。')
				]),
				E('li', {}, [
					_('回到本插件：將「下載測速 URL 來源」設為「自定義測速 URL」，填入 '),
					E('code', {}, 'https://speed.yourdomain.com' + _('（加上你的 SECRET_PATH）')),
					_(' 即可（已內建分離測速保護，無論是否展開 /24 皆不會消耗多餘額度）。')
				])
			]),
			E('div', { 'style': 'display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin:10px 0 6px 0;' }, [
				E('strong', {}, _('Worker 完整代碼（worker.js，直接貼上即可）')),
				copyCodeBtn
			]),
			codeArea,
			E('h4', { 'style': 'margin:12px 0 4px 0;' }, _('SSH 快速驗證指令（部署後執行）')),
			testCmdPre
		]),
		E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-apply',
				'click': ui.hideModal
			}, _('關閉視窗'))
		])
	]);
}

function getAllSupportedAiColos() {
	var all = [];
	COLO_GROUPS.forEach(function(grp) {
		grp.items.forEach(function(pair) {
			if (AI_UNSUPPORTED_COLOS.indexOf(pair[0]) === -1 && all.indexOf(pair[0]) === -1)
				all.push(pair[0]);
		});
	});
	return all;
}

function parseColoList(val) {
	return String(val || '')
		.toUpperCase()
		.split(',')
		.map(function(s) { return s.replace(/[^A-Z]/g, ''); })
		.filter(function(s) { return s.length > 0; });
}

function setInputValue(inputEl, newVal) {
	if (!inputEl)
		return;
	inputEl.value = newVal;
	inputEl.dispatchEvent(new Event('input', { bubbles: true }));
	inputEl.dispatchEvent(new Event('change', { bubbles: true }));
}

function getFormOptionValue(formMap, sectionId, optionName, fallbackVal) {
	if (formMap && typeof formMap.lookupOption === 'function') {
		var opts = formMap.lookupOption(optionName, sectionId);
		if (opts && opts[0] && typeof opts[0].formvalue === 'function') {
			var fv = opts[0].formvalue(sectionId);
			if (fv !== undefined && fv !== null && fv !== '')
				return String(fv);
		}
	}
	var el = document.getElementById('widget.cbid.cfip.' + sectionId + '.' + optionName);
	if (el) {
		if (el.value !== undefined && el.value !== '')
			return String(el.value);
		var inner = el.querySelector('select, input[type="hidden"], input');
		if (inner && inner.value !== undefined && inner.value !== '')
			return String(inner.value);
	}
	var saved = uci.get('cfip', sectionId, optionName);
	if (saved !== undefined && saved !== null && saved !== '')
		return String(saved);
	return fallbackVal;
}

function getCurrentColoMode(formMap) {
	return getFormOptionValue(formMap, 'main', 'colo_mode', 'blacklist');
}

function showColoModal(inputEl, formMap) {
	var mode = getCurrentColoMode(formMap);
	var isBlacklist = (mode === 'blacklist');
	var badgeEls = [];
	var groupContainers = [];

	function refreshBadges() {
		var selected = parseColoList(inputEl ? inputEl.value : '');
		badgeEls.forEach(function(entry) {
			var active = selected.indexOf(entry.code) !== -1;
			entry.btn.style.background = active ? (isBlacklist ? '#c82333' : '#0069d9') : '';
			entry.btn.style.color = active ? '#fff' : '';
			entry.btn.style.borderColor = active ? (isBlacklist ? '#bd2130' : '#0062cc') : '#555';
		});
	}

	var searchInput = E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'style': 'width:100%; box-sizing:border-box; margin-bottom:10px;',
		'placeholder': _('搜尋機房代碼或城市名稱（例如 NRT、東京、HKG、倫敦）...'),
		'input': function() {
			var q = String(searchInput.value || '').trim().toUpperCase();
			groupContainers.forEach(function(gc) {
				var visibleCount = 0;
				gc.items.forEach(function(item) {
					var match = !q || item.searchKey.indexOf(q) !== -1;
					item.btn.style.display = match ? '' : 'none';
					if (match)
						visibleCount++;
				});
				gc.el.style.display = (visibleCount > 0) ? '' : 'none';
			});
		}
	});

	var groupNodes = COLO_GROUPS.map(function(grp) {
		var itemRefs = [];
		var btns = grp.items.map(function(pair) {
			var code = pair[0];
			var city = pair[1];
			var label = code + ' ' + city;
			var btn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'style': 'margin:0; padding:5px 10px; font-size:13px; line-height:1.4; border:1px solid #555; transition:none; transform:none; box-shadow:none;',
				'click': function() {
					var list = parseColoList(inputEl ? inputEl.value : '');
					var idx = list.indexOf(code);
					if (idx === -1)
						list.push(code);
					else
						list.splice(idx, 1);
					setInputValue(inputEl, list.join(','));
					refreshBadges();
				}
			}, label);
			badgeEls.push({ code: code, btn: btn });
			itemRefs.push({ btn: btn, searchKey: label.toUpperCase() });
			return btn;
		});

		var grpDiv = E('div', { 'style': 'margin-bottom:14px;' }, [
			E('h4', { 'style': 'margin:6px 0 8px 0;' }, _(grp.region) + ' (' + grp.items.length + ')'),
			E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:6px;' }, btns)
		]);
		groupContainers.push({ el: grpDiv, items: itemRefs });
		return grpDiv;
	});

	refreshBadges();

	var quickBtns = [];
	if (isBlacklist) {
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() {
				setInputValue(inputEl, AI_UNSUPPORTED_COLOS.join(','));
				refreshBadges();
			}
		}, _('一鍵排除不支援 AI 地區 (港/澳/中/俄/白)')));
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				setInputValue(inputEl, 'HKG,MFM');
				refreshBadges();
			}
		}, _('僅排除港澳 (HKG,MFM)')));
	} else {
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				setInputValue(inputEl, 'NRT,KIX,ICN,SIN,TPE,SJC,LAX,ORD');
				refreshBadges();
			}
		}, _('填入常用非香港 (日/韓/新/台/美)')));
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'click': function() {
				setInputValue(inputEl, getAllSupportedAiColos().join(','));
				refreshBadges();
			}
		}, _('一鍵勾選全球支援 AI 地區')));
	}
	quickBtns.push(E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-reset',
		'click': function() {
			setInputValue(inputEl, '');
			refreshBadges();
		}
	}, _('清空全部')));

	ui.showModal(_('Cloudflare 全球機房代碼表 (-cfcolo)'), [
		E('p', { 'style': 'margin-bottom:8px;' },
			isBlacklist
				? _('目前為【黑名單模式】：紅色標記的機房將被排除，其餘全球機房全數收錄（留空代表全部允許）。')
				: _('目前為【白名單模式】：藍色標記的機房將被保留（留空代表全部允許）。')),
		searchInput,
		E('div', { 'style': 'margin-bottom:10px; display:flex; gap:8px; flex-wrap:wrap;' }, quickBtns),
		E('div', {
			'style': 'max-height:52vh; overflow-y:auto; padding:6px 8px 6px 2px; overscroll-behavior:contain; transform:translateZ(0); backface-visibility:hidden;'
		}, groupNodes),
		E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-positive',
				'click': ui.hideModal
			}, _('完成並關閉'))
		])
	]);
}

function formatPhase(phase) {
	var map = {
		idle: _('空閒待命'),
		collecting_sources: _('正在抓取與合併 IP 源...'),
		probing: _('正在進行延遲與下載測速...'),
		syncing: _('正在上傳至 GitHub...')
	};
	return map[phase] || phase || _('未知');
}

function formatSyncStatus(st) {
	var map = {
		never: _('尚未執行'),
		success: _('上傳成功'),
		unchanged: _('內容無變化（已略過）'),
		failed: _('上傳失敗（請檢視日誌）'),
		disabled: _('未啟用遠端同步'),
		skipped_empty: _('已觸發熔斷保護（保留舊清單）')
	};
	return map[st] || st || _('未知');
}

function formatDirectText(st) {
	if (!st || !st.direct_connect)
		return _('已關閉（跟隨系統預設路由）');
	var wan = st.wan_dev ? st.wan_dev : _('自動偵測');
	return _('已啟用強制直連（WAN: %s + cgroupv2/nft 旁路）').format(wan);
}

function formatVersionText(curVer, latestVer, hasUpdate) {
	var curStr = (curVer && curVer !== 'unknown') ? ('v' + curVer) : _('未知');
	if (hasUpdate && latestVer)
		return curStr + ' → ' + _('發現新版 v%s').format(latestVer);
	if (latestVer)
		return curStr + ' (' + _('已是最新') + ')';
	return curStr;
}

function formatUpdateProgress(st) {
	var map = {
		checking: _('正在檢查版本...'),
		downloading: _('正在下載更新包...'),
		installing: _('正在安裝更新...')
	};
	return map[st] || _('正在更新...');
}

function renderResultsRows(tbody, data) {
	while (tbody.firstChild)
		tbody.removeChild(tbody.firstChild);

	var items = (data && Array.isArray(data.items)) ? data.items : [];
	if (items.length === 0) {
		tbody.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td center', 'colspan': '6' }, _('尚無優選結果，請點擊上方「立即執行優選並同步」按鈕。'))
		]));
		return;
	}

	items.forEach(function(item) {
		tbody.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, String(item.rank || '')),
			E('td', { 'class': 'td' }, E('code', {}, String(item.ip || ''))),
			E('td', { 'class': 'td' }, String(item.latency_ms || '-') + ' ms'),
			E('td', { 'class': 'td' }, String(item.loss || '-')),
			E('td', { 'class': 'td' }, String(item.speed_mbs || '-') + ' MB/s'),
			E('td', { 'class': 'td' }, String(item.colo || '-'))
		]));
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('cfip'),
			callGetStatus(),
			callGetResults(),
			callGetLog(),
			callGetUpdateStatus()
		]);
	},

	render: function(data) {
		var statusData = data[1] || {};
		var resultsData = data[2] || {};
		var logData = data[3] || {};
		var updData = data[4] || {};

		var isRunning = !!statusData.running;
		var isStopping = false;
		var optimisticUntil = 0;
		var cachedLatestVer = '';
		var cachedHasUpdate = false;
		var updatePollTimer = null;

		var statusStateEl = E('strong', {}, formatPhase(statusData.phase));
		var pkgVerEl = E('span', {}, formatVersionText(statusData.pkg_version, '', false));
		var engineEl = E('span', {}, statusData.cfst_ready ? _('CloudflareST 就緒') : _('未安裝 cfst（將自動使用 curl 備援）'));
		var directEl = E('span', {}, formatDirectText(statusData));
		var lastRunEl = E('span', {}, statusData.last_run || _('尚未執行'));
		var countEl = E('span', {}, String(statusData.last_count || 0));
		var syncEl = E('span', {}, formatSyncStatus(statusData.last_sync_status) + (statusData.last_sync_time ? (' (' + statusData.last_sync_time + ')') : ''));
		var errEl = E('span', { 'style': 'color:#c00;' }, statusData.last_error || '');

		var lastLogText = (logData && logData.log) || '';
		var logBoxEl = E('pre', {
			'style': 'max-height:320px; overflow:auto; padding:12px; background:#1e1e1e; color:#d4d4d4; border-radius:4px; font-size:14px; line-height:1.5; margin:0; white-space:pre-wrap; overflow-wrap:anywhere;'
		}, lastLogText || _('（目前尚無日誌紀錄）'));

		var tbody = E('tbody', {});
		renderResultsRows(tbody, resultsData);

		var runBtn, syncBtn, checkUpdBtn, doUpdBtn, m, s, o;

		function warnUnsavedProxy(actionLabel) {
			var curProxyPreset = getFormOptionValue(m, 'main', 'github_proxy_preset', '');
			var savedProxyPreset = String(uci.get('cfip', 'main', 'github_proxy_preset') || '');
			var curApiProxy = getFormOptionValue(m, 'main', 'github_api_proxy', '');
			var savedApiProxy = String(uci.get('cfip', 'main', 'github_api_proxy') || '');
			if (curProxyPreset !== savedProxyPreset || curApiProxy !== savedApiProxy) {
				ui.addNotification(null, E('p', _('提醒：GitHub 下載反代鏡像變更尚未「儲存並套用」，本次%s仍會使用已儲存的設定。').format(actionLabel)), 'warning');
			}
		}

		function startUpdatePolling() {
			if (updatePollTimer)
				return;
			updatePollTimer = window.setInterval(function() {
				callGetUpdateStatus().then(function(st) {
					if (!st)
						return;
					if (st.updating) {
						doUpdBtn.style.display = '';
						doUpdBtn.disabled = true;
						checkUpdBtn.disabled = true;
						doUpdBtn.textContent = formatUpdateProgress(st.status);
						return;
					}
					window.clearInterval(updatePollTimer);
					updatePollTimer = null;
					checkUpdBtn.disabled = false;
					if (st.status === 'done') {
						doUpdBtn.style.display = 'none';
						pkgVerEl.textContent = formatVersionText(st.latest_version || st.current_version, st.latest_version, false);
						pkgVerEl.style.color = '';
						pkgVerEl.style.fontWeight = '';
						ui.addNotification(null, E('p', _('已成功更新至 v%s，頁面將在 2 秒後自動重新載入...').format(st.latest_version || st.current_version)), 'info');
						window.setTimeout(function() {
							window.location.reload();
						}, 1800);
					} else if (st.status === 'failed') {
						doUpdBtn.disabled = false;
						doUpdBtn.textContent = cachedLatestVer ? _('立即更新 (v%s)').format(cachedLatestVer) : _('重試更新');
						ui.addNotification(null, E('p', String(st.message || _('更新失敗'))), 'error');
					}
				}).catch(function() {});
			}, 1500);
		}

		function syncRunButtonState() {
			if (isRunning) {
				runBtn.textContent = isStopping ? _('正在停止...') : _('停止優選任務');
				runBtn.className = 'btn cbi-button cbi-button-negative';
				runBtn.style.backgroundColor = '#c82333';
				runBtn.style.borderColor = '#bd2130';
				runBtn.style.color = '#fff';
				runBtn.disabled = isStopping;
				if (syncBtn)
					syncBtn.disabled = true;
			} else {
				runBtn.textContent = _('立即執行優選並同步');
				runBtn.className = 'btn cbi-button cbi-button-apply';
				runBtn.style.backgroundColor = '';
				runBtn.style.borderColor = '';
				runBtn.style.color = '';
				runBtn.disabled = false;
				if (syncBtn)
					syncBtn.disabled = false;
			}
		}

		function applyStatusUpdate(st, r, lg) {
			var nextLog = (lg && lg.log) || '';
			statusStateEl.textContent = formatPhase(st.phase);
			if (st.pkg_version && !cachedHasUpdate)
				pkgVerEl.textContent = formatVersionText(st.pkg_version, cachedLatestVer, false);
			engineEl.textContent = st.cfst_ready ? _('CloudflareST 就緒') : _('未安裝 cfst（將自動使用 curl 備援）');
			directEl.textContent = formatDirectText(st);
			lastRunEl.textContent = st.last_run || _('尚未執行');
			countEl.textContent = String(st.last_count || 0);
			syncEl.textContent = formatSyncStatus(st.last_sync_status) + (st.last_sync_time ? (' (' + st.last_sync_time + ')') : '');
			errEl.textContent = st.last_error || '';

			if (st.running) {
				isRunning = true;
				optimisticUntil = 0;
			} else if (Date.now() >= optimisticUntil) {
				isRunning = false;
				isStopping = false;
			}
			syncRunButtonState();

			renderResultsRows(tbody, r);
			if (nextLog !== lastLogText) {
				var wasAtBottom = (logBoxEl.scrollHeight - logBoxEl.scrollTop - logBoxEl.clientHeight) < 40;
				lastLogText = nextLog;
				logBoxEl.textContent = nextLog || _('（目前尚無日誌紀錄）');
				if (wasAtBottom)
					logBoxEl.scrollTop = logBoxEl.scrollHeight;
			}
		}

		runBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-apply',
			'click': function(ev) {
				ev.preventDefault();
				if (isRunning) {
					if (isStopping)
						return;
					isStopping = true;
					optimisticUntil = 0;
					syncRunButtonState();
					callStopNow().then(function() {
						ui.addNotification(null, E('p', _('已停止背景優選任務。')), 'info');
						isRunning = false;
						isStopping = false;
						syncRunButtonState();
						return Promise.all([callGetStatus(), callGetResults(), callGetLog()]).then(function(res) {
							applyStatusUpdate(res[0] || {}, res[1] || {}, res[2] || {});
						});
					}).catch(function(err) {
						isStopping = false;
						syncRunButtonState();
						ui.addNotification(null, E('p', _('停止失敗: ') + String((err && err.message) || err)), 'error');
					});
				} else {
					isRunning = true;
					isStopping = false;
					optimisticUntil = Date.now() + 3000;
					syncRunButtonState();
					callRunNow().then(function() {
						ui.addNotification(null, E('p', _('已啟動背景優選任務，可隨時點擊紅色「停止優選任務」按鈕中止。')), 'info');
					}).catch(function(err) {
						isRunning = false;
						optimisticUntil = 0;
						syncRunButtonState();
						ui.addNotification(null, E('p', _('啟動失敗: ') + String((err && err.message) || err)), 'error');
					});
				}
			}
		}, _('立即執行優選並同步'));

		syncBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function(ev) {
				ev.preventDefault();
				if (isRunning)
					return;
				isRunning = true;
				isStopping = false;
				optimisticUntil = Date.now() + 3000;
				syncRunButtonState();
				callSyncGithub().then(function() {
					ui.addNotification(null, E('p', _('已啟動 GitHub 上傳任務。')), 'info');
				}).catch(function(err) {
					isRunning = false;
					optimisticUntil = 0;
					syncRunButtonState();
					ui.addNotification(null, E('p', _('啟動失敗: ') + String((err && err.message) || err)), 'error');
				});
			}
		}, _('僅上傳現有清單至 GitHub'));

		syncRunButtonState();

		var dlBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			'click': ui.createHandlerFn(this, function() {
				var arch = getFormOptionValue(m, 'main', 'cfst_arch', 'amd64');
				var curBin = getFormOptionValue(m, 'main', 'cfst_bin', '/usr/bin/cfst');
				var savedBin = String(uci.get('cfip', 'main', 'cfst_bin') || '/usr/bin/cfst');
				warnUnsavedProxy(_('下載'));
				if (curBin !== savedBin) {
					ui.addNotification(null, E('p', _('提醒：CloudflareST 路徑變更尚未「儲存並套用」，本次下載仍會安裝到已儲存的路徑。')), 'warning');
				}
				ui.addNotification(null, E('p', _('正在下載 CloudflareST (%s)...').format(arch)), 'info');
				return callDownloadCfst(arch).then(function(res) {
					if (res && res.ok)
						ui.addNotification(null, E('p', String(res.message)), 'info');
					else
						ui.addNotification(null, E('p', String((res && res.message) || _('下載失敗'))), 'error');
				});
			})
		}, _('下載 / 更新 CloudflareST'));

		checkUpdBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				ev.preventDefault();
				warnUnsavedProxy(_('檢查更新'));
				checkUpdBtn.disabled = true;
				checkUpdBtn.textContent = _('正在檢查...');
				callCheckUpdate().then(function(res) {
					checkUpdBtn.disabled = false;
					checkUpdBtn.textContent = _('檢查更新');
					if (!res || !res.ok) {
						ui.addNotification(null, E('p', String((res && res.message) || _('檢查更新失敗'))), 'error');
						return;
					}
					cachedLatestVer = String(res.latest_version || '');
					cachedHasUpdate = !!res.has_update;
					pkgVerEl.textContent = formatVersionText(res.current_version, cachedLatestVer, cachedHasUpdate);
					var viaText = res.mirror ? _('（透過鏡像 %s）').format(res.mirror) : _('（直連 GitHub）');
					if (cachedHasUpdate) {
						pkgVerEl.style.color = '#28a745';
						pkgVerEl.style.fontWeight = 'bold';
						doUpdBtn.textContent = _('立即更新 (v%s)').format(cachedLatestVer);
						doUpdBtn.disabled = false;
						doUpdBtn.style.display = '';
						ui.addNotification(null, E('p', _('發現新版本 v%s（目前 v%s）%s，請點擊「立即更新」按鈕。').format(cachedLatestVer, res.current_version, viaText)), 'info');
					} else {
						pkgVerEl.style.color = '';
						pkgVerEl.style.fontWeight = '';
						doUpdBtn.style.display = 'none';
						ui.addNotification(null, E('p', _('目前已是最新版本 v%s %s。').format(res.current_version, viaText)), 'info');
					}
				}).catch(function(err) {
					checkUpdBtn.disabled = false;
					checkUpdBtn.textContent = _('檢查更新');
					ui.addNotification(null, E('p', _('檢查更新失敗: ') + String((err && err.message) || err)), 'error');
				});
			}
		}, _('檢查更新'));

		doUpdBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'style': 'display:none;',
			'click': function(ev) {
				ev.preventDefault();
				warnUnsavedProxy(_('更新'));
				doUpdBtn.disabled = true;
				checkUpdBtn.disabled = true;
				doUpdBtn.textContent = _('正在啟動更新...');
				callSelfUpdate().then(function() {
					ui.addNotification(null, E('p', _('已啟動背景更新任務，安裝完成後將自動重整頁面...')), 'info');
					startUpdatePolling();
				}).catch(function(err) {
					doUpdBtn.disabled = false;
					checkUpdBtn.disabled = false;
					doUpdBtn.textContent = cachedLatestVer ? _('立即更新 (v%s)').format(cachedLatestVer) : _('立即更新');
					ui.addNotification(null, E('p', _('啟動更新失敗: ') + String((err && err.message) || err)), 'error');
				});
			}
		}, _('立即更新'));

		if (updData && updData.updating) {
			cachedLatestVer = String(updData.latest_version || '');
			doUpdBtn.style.display = '';
			doUpdBtn.disabled = true;
			checkUpdBtn.disabled = true;
			doUpdBtn.textContent = formatUpdateProgress(updData.status);
			startUpdatePolling();
		}

		var clearLogBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'click': ui.createHandlerFn(this, function() {
				return callClearLog().then(function() {
					lastLogText = '';
					logBoxEl.textContent = _('（日誌已清空）');
				});
			})
		}, _('清空日誌'));

		var statusSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('即時運行狀態')),
			E('div', { 'class': 'table' }, [
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left', 'style': 'width:25%' }, _('目前階段')),
					E('div', { 'class': 'td left' }, statusStateEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('套件版本')),
					E('div', { 'class': 'td left' }, pkgVerEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('測速引擎狀態')),
					E('div', { 'class': 'td left' }, engineEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('直連防代理繞過')),
					E('div', { 'class': 'td left' }, directEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('上次優選時間 / 數量')),
					E('div', { 'class': 'td left' }, [ lastRunEl, ' / ', countEl, ' IPs' ])
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('GitHub 同步狀態')),
					E('div', { 'class': 'td left' }, [ syncEl, ' ', errEl ])
				])
			]),
			E('div', { 'style': 'margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;' }, [
				runBtn, syncBtn, dlBtn, checkUpdBtn, doUpdBtn
			])
		]);

		m = new form.Map('cfip', _('Cloudflare IP 優選與 GitHub 同步'),
			_('自動收集官方與自訂 IP 源進行延遲/速度篩選，輸出優選清單並定時推送至 GitHub 倉庫。'));

		s = m.section(form.NamedSection, 'main', 'cfip', _('參數設定'));
		s.anonymous = true;
		s.addremove = false;

		s.tab('general', _('基礎與測速設定'));
		s.tab('sources', _('IP 源管理'));
		s.tab('schedule', _('定時任務'));
		s.tab('github', _('GitHub 自動上傳'));

		o = s.taboption('general', form.Flag, 'enabled', _('啟用優選插件'));
		o.rmempty = false;

		o = s.taboption('general', form.Flag, 'direct_connect', _('強制直連測速（繞過本機代理插件）'),
			_('強烈建議開啟：清除代理環境變數、綁定 WAN 實體出口，避免經由 OpenClash / Passwall / HomeProxy 測速導致失真。'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('general', form.Flag, 'direct_nft_bypass', _('啟用 cgroupv2 + nftables 代理鏈旁路'),
			_('僅對測速進程生效（不影響 LAN 設備），自動對代理插件 output 鏈插入臨時 return 並繞過 TUN。'));
		o.depends('direct_connect', '1');
		o.default = '1';

		o = s.taboption('general', form.Value, 'direct_iface', _('指定直連 WAN 介面名稱（留空自動偵測）'),
			_('預設留空會自動取得 network.interface.wan 實體介面（如 pppoe-wan、eth1）。'));
		o.depends('direct_connect', '1');
		o.placeholder = 'auto';

		o = s.taboption('general', form.ListValue, 'probe_mode', _('測速引擎模式'));
		o.value('auto', _('自動（優先 CloudflareST，無二進制則自動用 curl）'));
		o.value('cfst', _('強制使用 CloudflareST'));
		o.value('curl', _('僅使用內建輕量 curl'));

		o = s.taboption('general', form.ListValue, 'cfst_arch', _('CloudflareST 目標架構'));
		o.value('amd64', 'x86_64 (amd64)');
		o.value('arm64', 'ARM64 (aarch64)');
		o.value('armv7', 'ARMv7');
		o.value('armv6', 'ARMv6');
		o.value('armv5', 'ARMv5');
		o.value('386', 'x86 (32-bit)');
		o.value('mips', 'MIPS (Big-Endian)');
		o.value('mipsle', 'MIPS (Little-Endian)');
		o.value('mips64', 'MIPS64 (Big-Endian)');
		o.value('mips64le', 'MIPS64 (Little-Endian)');

		o = s.taboption('general', form.ListValue, 'github_proxy_preset', _('GitHub 下載反代鏡像（用於下載 CloudflareST 與檢查/更新本插件）'),
			_('若路由器直連 github.com 緩慢或失敗，可選擇鏡像加速；此反代將同時套用於 CloudflareST 下載與 LuCI 檢查更新（不會用於傳送 PAT Token）。'));
		o.value('', _('不使用反代（直連 / 走路由器預設網路）'));
		o.value('https://ghfast.top', 'ghfast.top（韓國首爾節點）');
		o.value('https://gh-proxy.org', 'gh-proxy.org（gh-proxy 官方新網域）');
		o.value('https://gh-proxy.com', 'gh-proxy.com（高穩定公益鏡像）');
		o.value('https://ghproxy.net', 'ghproxy.net（高可用公益鏡像）');
		o.value('https://cdn.gh-proxy.com', 'cdn.gh-proxy.com（CDN 加速節點）');
		o.value('https://ghfile.geekertao.top', 'ghfile.geekertao.top（通用加速鏡像）');
		o.value('custom', _('自定義反代地址'));

		o = s.taboption('general', form.Value, 'github_api_proxy', _('自定義 GitHub 下載反代地址'));
		o.depends('github_proxy_preset', 'custom');
		o.placeholder = 'https://your-gh-proxy.example.com';

		o = s.taboption('general', form.Value, 'cfst_bin', _('CloudflareST 執行檔路徑'));
		o.default = '/usr/bin/cfst';

		o = s.taboption('general', form.Flag, 'httping', _('啟用 HTTPing 延遲測速（支援機房黑/白名單過濾）'),
			_('開啟後改用 HTTP 協定測速。HTTPing 與機房過濾一律走 Cloudflare 官方 0 流量端點（speed.cloudflare.com/__down?bytes=0），不會消耗自建 Worker 或下載測速源的請求額度。'));
		o.default = '0';

		o = s.taboption('general', form.ListValue, 'colo_mode', _('機房過濾模式'));
		o.depends('httping', '1');
		o.value('blacklist', _('黑名單模式（排除下方填入的機房，其餘全球機房全部允許）'));
		o.value('whitelist', _('白名單模式（僅保留下方填入的機房）'));
		o.default = 'blacklist';

		o = s.taboption('general', form.Value, 'cfcolo', _('機房代碼列表 (-cfcolo，留空不限地區)'),
			_('點擊右側「?」按鈕可開啟全球 300+ 機房表並一鍵排除不支援 AI 的地區；多個代碼以英文逗號分隔。'));
		o.depends('httping', '1');
		o.placeholder = 'HKG,MFM,DME,LED,MSQ';
		o.renderWidget = function(section_id, option_index, cfgvalue) {
			var widget = form.Value.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
			var inputEl = (widget.tagName === 'INPUT') ? widget : (widget.querySelector('input') || widget);
			var helpBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-left:6px; min-width:30px; font-weight:bold; flex:0 0 auto;',
				'title': _('檢視 Cloudflare 全球機房代碼表'),
				'click': function(ev) {
					ev.preventDefault();
					showColoModal(inputEl, m);
				}
			}, '?');
			return E('div', { 'style': 'display:flex; align-items:center; flex-wrap:nowrap;' }, [
				widget,
				helpBtn
			]);
		};

		o = s.taboption('general', form.Value, 'verify_domain', _('自訂驗證網域 / URL（過濾 403 不可用 IP）'),
			_('填入你自己的網域或 WebSocket 端點（如 https://your.domain.com/ws）。會在進入下載測速前先以真實 TLS SNI 實測，自動剔除回傳 403 的 IP。'));
		o.placeholder = 'https://your.domain.com/ws';

		o = s.taboption('general', form.Flag, 'verify_ws', _('驗證時模擬 WebSocket Upgrade 握手'),
			_('所有候選 IP 皆會在延遲篩選階段優先完成網域連通性與 WebSocket 驗證，通過後才抽取最低延遲節點進行下載測速，不需在下載後重複驗證以大幅提速。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'top_n', _('輸出優選 IP 數量'));
		o.datatype = 'range(1,200)';
		o.default = '10';

		o = s.taboption('general', form.Flag, 'auto_expand_24', _('自動展開命中 /24 子網深度優選（3 輪精篩）'),
			_('開啟後執行三輪分離管線（Pass 1 初篩 /24 子網並做 WS 預驗 → Pass 2 展開 /24 全量 254 IP 走官方端點精測 HTTPing 與機房 → Pass 3 抽取最低延遲 Top 候選下載測速）；關閉時則執行兩輪分離管線（Pass 1 直接走官方端點測延遲與 WS 驗證 → Pass 2 抽取最低延遲 Top 候選下載測速）。兩種模式皆只對最終候選 IP 發起下載請求，全面保護測速源與 Worker 額度。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'pass2_delay', _('各輪啟動前冷卻延遲 (秒，防限流)'),
			_('在進入第 2 輪全量精篩或下載測速輪次前各暫停指定秒數，建議設為 10–20 秒避免短時高頻限流（0 表示不延遲）。'));
		o.datatype = 'range(0,300)';
		o.default = '15';

		o = s.taboption('general', form.Flag, 'auto_save_24', _('自動將新發現的黃金 /24 網段加入「自訂 IP 源」'),
			_('開啟後每次掃描若有新的 /24 網段通過所有驗證，會自動去重並全部新增至「IP 源管理 → 自訂 IP 源」。'));
		o.default = '0';

		o = s.taboption('general', form.ListValue, 'output_format', _('本地與上傳清單格式'));
		o.value('ip_only', _('純 IP（每行一個）'));
		o.value('ip_comment', _('IP#節點(城市):延遲 | 速度（如 104.21.231.10#SEA(西雅圖):348ms | 27.76 MB/s）'));
		o.value('csv', _('完整 CSV（含排名/延遲/丟包/速度）'));

		o = s.taboption('general', form.Value, 'output_file', _('本地輸出檔案路徑'));
		o.default = '/etc/cfip/best_ips.txt';

		o = s.taboption('general', form.Value, 'min_latency', _('最小平均延遲下限 (ms，過濾本機代理迴環)'),
			_('設為 1 可自動過濾小於 1 ms 的本機代理迴環假延遲；設為 0 則不限制。'));
		o.datatype = 'uinteger';
		o.default = '1';

		o = s.taboption('general', form.Value, 'max_latency', _('最大平均延遲上限 (ms)'));
		o.datatype = 'uinteger';
		o.default = '250';

		o = s.taboption('general', form.Value, 'min_speed', _('最低下載速度下限 (MB/s，0 表示不限)'));
		o.datatype = 'ufloat';
		o.default = '0';

		o = s.taboption('general', form.Flag, 'filter_zero_speed', _('過濾下載失敗（0.00 MB/s / N/A）節點'),
			_('開啟後只要有有效下載測速結果，會自動排除下載速度為 0.00 MB/s 的失敗 IP。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'threads', _('延遲測速並發線程數'));
		o.datatype = 'range(1,1000)';
		o.default = '200';

		o = s.taboption('general', form.ListValue, 'speed_url_preset', _('下載測速 URL 來源（須為 Cloudflare CDN）'),
			_('僅可使用套用 Cloudflare CDN 的網址（Steam / Microsoft / Apple 不走 Cloudflare CDN 會回 403）。推薦 Parallels 或社群 200MB 源；若欲自建 Worker 請點擊右側「?」查看教學與腳本（有封鎖網域風險，請自行承擔）。'));
		o.value('https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg', _('Parallels v17 官方 DMG (Cloudflare CDN 300MB・推薦)'));
		o.value('https://download.parallels.com/desktop/v18/18.0.1-53056/ParallelsDesktop-18.0.1-53056.dmg', _('Parallels v18 官方 DMG (Cloudflare CDN ~300MB+)'));
		o.value('https://download.parallels.com/desktop/v15/15.1.5-47309/ParallelsDesktop-15.1.5-47309.dmg', _('Parallels v15 官方 DMG (Cloudflare CDN 200MB)'));
		o.value('https://w.7rs.net/speedtest/200MiB.test', _('CloudflareST 官方收錄 Workers 測速 (w.7rs.net 200MiB)'));
		o.value('https://down2.178965.xyz/download/200MB.zip', _('CloudflareST 官方收錄 CDN 測速 (down2.178965.xyz 200MB)'));
		o.value('https://cfspeed.520131420.xyz/200mb.bin', _('CloudflareST 官方收錄 CDN 測速 (cfspeed 200MB)'));
		o.value('https://speed.cloudflare.com/__down?bytes=99999999', _('Cloudflare 官方測速 (95MB，有每日總流量配額限制)'));
		o.value('custom', _('自定義測速 URL'));
		o.default = 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg';
		o.renderWidget = function(section_id, option_index, cfgvalue) {
			var widget = form.ListValue.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
			var helpBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-left:6px; min-width:30px; font-weight:bold; flex:0 0 auto;',
				'title': _('檢視自建 Cloudflare Workers 測速端點代碼與教學'),
				'click': function(ev) {
					ev.preventDefault();
					showWorkerModal();
				}
			}, '?');
			return E('div', { 'style': 'display:flex; align-items:center; flex-wrap:nowrap;' }, [
				widget,
				helpBtn
			]);
		};

		o = s.taboption('general', form.Value, 'speed_url', _('自定義下載測速 URL'));
		o.depends('speed_url_preset', 'custom');
		o.default = 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg';

		o = s.taboption('general', form.Flag, 'auto_switch_speed_url', _('出現 0 MB/s 或配額滿時智慧換源重測'),
			_('建議開啟：偵測到 0.00 MB/s 或 429/403 配額限制時，自動跳過同主機網址並優先切換至不同來源（先預檢可用性再針對失敗 IP 重測，最多輪替 3 個跨源備援）。'));
		o.default = '1';

		o = s.taboption('sources', form.Flag, 'include_cf_v4', _('包含 Cloudflare 官方即時 IPv4 段'),
			_('優先從官方 https://www.cloudflare.com/ips-v4 即時抓取最新列表，離線或失敗時自動降級內建清單。'));
		o.default = '1';

		o = s.taboption('sources', form.Flag, 'include_cf_v6', _('包含 Cloudflare 官方即時 IPv6 段'),
			_('優先從官方 https://www.cloudflare.com/ips-v6 即時抓取最新列表，離線或失敗時自動降級內建清單。'));
		o.default = '0';

		o = s.taboption('sources', form.TextValue, 'custom_ips', _('自訂 IP 源（自動識別 IP / CIDR / 訂閱 URL）'),
			_('每行輸入一筆，可自由混用 IP（1.1.1.1 / 1.1.1.1:443#備註）、CIDR 網段或遠端訂閱網址（https://...），支援以 # 開頭的註解。'));
		o.rows = 10;
		o.placeholder = '104.16.0.0/13\n1.1.1.1\nhttps://example.com/cf_ips.txt';

		o = s.taboption('schedule', form.Flag, 'cron_enabled', _('啟用定時自動優選'));
		o.rmempty = false;

		o = s.taboption('schedule', form.ListValue, 'cron_preset', _('執行週期'));
		o.value('*/30 * * * *', _('每 30 分鐘一次'));
		o.value('0 * * * *', _('每 1 小時一次'));
		o.value('0 */3 * * *', _('每 3 小時一次'));
		o.value('0 */6 * * *', _('每 6 小時一次'));
		o.value('0 */12 * * *', _('每 12 小時一次'));
		o.value('0 4 * * *', _('每天凌晨 04:00'));
		o.value('custom', _('自訂 Cron 表達式'));

		o = s.taboption('schedule', form.Value, 'cron_expr', _('自訂 Cron 表達式'));
		o.depends('cron_preset', 'custom');
		o.placeholder = '0 */4 * * *';

		o = s.taboption('github', form.Flag, 'github_enabled', _('優選後自動上傳至 GitHub'));
		o.rmempty = false;

		o = s.taboption('github', form.Value, 'github_repo', _('目標倉庫 (owner/repo)'));
		o.placeholder = 'yourname/cf-best-ips';

		o = s.taboption('github', form.Value, 'github_branch', _('目標分支 (Branch)'));
		o.default = 'main';

		o = s.taboption('github', form.Value, 'github_path', _('倉庫內目標檔案路徑'));
		o.default = 'best_ips.txt';

		o = s.taboption('github', form.Value, 'github_token', _('GitHub Fine-grained PAT Token'),
			_('需具備目標倉庫 Contents Read & Write 權限；儲存在 /etc/config/cfip (0600)。'));
		o.password = true;

		o = s.taboption('github', form.Value, 'commit_message', _('Git Commit 訊息'));
		o.default = 'chore(cfip): update best Cloudflare IPs';

		o = s.taboption('github', form.Value, 'github_upload_proxy', _('自建 GitHub API 反代地址 (可選)'),
			_('僅建議填寫自建的 api.github.com 反代（如 Cloudflare Workers）。切勿將 PAT Token 傳送給第三方公開下載站。'));
		o.placeholder = 'https://your-api-proxy.example.com';

		o = s.taboption('github', form.Flag, 'skip_unchanged', _('內容無變化時略過提交'));
		o.default = '1';

		var resultsSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('最新優選 IP 清單（依下載速度由高到低排序）')),
			E('table', { 'class': 'table' }, [
				E('thead', {}, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('排名')),
						E('th', { 'class': 'th' }, _('IP 位址')),
						E('th', { 'class': 'th' }, _('平均延遲')),
						E('th', { 'class': 'th' }, _('丟包率')),
						E('th', { 'class': 'th' }, _('下載速度')),
						E('th', { 'class': 'th' }, _('節點 / 來源'))
					])
				]),
				tbody
			])
		]);

		var logSection = E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;' }, [
				E('h3', { 'style': 'margin:0;' }, _('運行日誌（超過 5MB 自動清除 / 機密 Token 已遮罩）')),
				clearLogBtn
			]),
			logBoxEl
		]);

		poll.add(function() {
			return Promise.all([
				callGetStatus(),
				callGetResults(),
				callGetLog()
			]).then(function(res) {
				applyStatusUpdate(res[0] || {}, res[1] || {}, res[2] || {});
			});
		}, 3);

		return m.render().then(function(formEl) {
			var container = E('div', { 'class': 'cbi-map' }, [
				statusSection,
				formEl,
				resultsSection,
				logSection
			]);
			window.requestAnimationFrame(function() {
				logBoxEl.scrollTop = logBoxEl.scrollHeight;
			});
			return container;
		});
	}
});

````

