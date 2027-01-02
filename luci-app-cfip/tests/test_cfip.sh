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
