#!/bin/sh
# BusyBox-only compatibility gate for the stock OpenWrt 25.12 userland.
#
# Runs the shipped shell helpers with a PATH that contains only BusyBox
# applets and deliberately hides od/base64/openssl (absent on a stock 25.12
# image). Covers the three paths that used to silently break there:
#   - metrics_query_build percent-encoding (no od, byte-wise awk table)
#   - credentials_random_secret / wrapper (no openssl/base64/od, dd+tr loop)
#   - validate_uploaded_binary (no od; dd + cmp against the ELF magic)
# Run directly on a BusyBox host or inside `docker run --rm -v "$PWD:/repo" -w /repo busybox:1.36 sh scripts/busybox-check.sh`.
set -eu

command -v busybox >/dev/null 2>&1 || {
	echo "busybox-check: busybox is required" >&2
	exit 2
}
REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-busybox-check.XXXXXX")"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT HUP INT TERM

command -v awk >/dev/null 2>&1 || { echo "busybox-check: awk missing" >&2; exit 2; }
FNS="$WORK/fns.sh"
LIB_DIR="$REPO/root/usr/libexec/rpcd/oxidns-lib"
OBS="$LIB_DIR/40-observability.sh"
CORE_LIB="$LIB_DIR/20-core.sh"
AUTH="$REPO/root/usr/libexec/oxidns-auth"
awk '/^metrics_query_build\(\) \{/,/^\}/' "$OBS" > "$FNS"
awk '/^validate_uploaded_binary\(\) \{/,/^\}/' "$CORE_LIB" >> "$FNS"
awk '/^auth_random_secret\(\) \{/,/^\}/' "$AUTH" >> "$FNS"
awk '/^credentials_random_secret\(\) \{/,/^\}/' "$OBS" >> "$FNS"
[ -s "$FNS" ] || { echo "busybox-check: could not extract functions" >&2; exit 1; }
grep -q 'ars_rounds' "$FNS" || { echo "FAIL: auth_random_secret lacks the busybox dd/tr fallback" >&2; exit 1; }
grep -q 'cmp -s' "$FNS" || { echo "FAIL: validate_uploaded_binary lacks cmp ELF check" >&2; exit 1; }

mkdir "$WORK/bin"
BB="$(command -v busybox)"
for applet in sh awk sed grep cat dd tr cut cmp mktemp head tail sort wc rm mkdir chmod mv env dirname basename date; do
	ln -s "$BB" "$WORK/bin/$applet"
done
# Keep mktemp's default under the private work dir.
PATH="$WORK/bin"
TMPDIR="$WORK"
TMP_ROOT="$WORK"
export PATH TMPDIR TMP_ROOT

FAIL=0
for tool in od base64 openssl; do
	if command -v "$tool" >/dev/null 2>&1; then
		echo "FAIL: $tool unexpectedly reachable in the BusyBox-only PATH"
		FAIL=1
	else
		echo "ok: $tool hidden"
	fi
done

. "$FNS"

echo "== metrics_query_build (no od) =="
check_q() {
	got="$(metrics_query_build "$1" "$2")"
	if [ "$got" != "$3" ]; then
		echo "FAIL: metrics_query_build $1=$2 -> '$got' (expected '$3')"
		FAIL=1
	fi
}
check_q q 'No Error' 'q=No%20Error'
check_q q 'a b&c' 'q=a%20b%26c'
check_q q 'a+b/c%' 'q=a%2Bb%2Fc%25'
check_q q '"quoted"' 'q=%22quoted%22'
check_q q '*' 'q=%2A'
check_q q 'a.b_c-d~e' 'q=a.b_c-d~e'
check_q cursor '1760000000000:1' 'cursor=1760000000000:1'
check_q q '中文' 'q=%E4%B8%AD%E6%96%87'
check_q q "$(printf 'a\nb')" 'q=a%0Ab'
got="$(metrics_query_build since_ms '' limit 10)"
[ "$got" = "limit=10" ] || { echo "FAIL: empty values must be skipped, got '$got'"; FAIL=1; }
[ "$FAIL" -eq 0 ] && echo "ok: percent-encoding matches on BusyBox-only PATH"

echo "== metrics_query_build call sites (no od) =="
# Extract the exact assignment lines that build query strings in rpcd and run
# them with a stubbed input_value, so all call sites are exercised end-to-end
# on the restricted PATH rather than only the encoder in isolation.
input_value() { eval "v=\${TV_$1-}"; printf '%s' "$v"; }
INPUT='{}'
TV_since_ms='1760000000000'; TV_until_ms='1760003600000'
TV_bucket='60'; TV_buckets='60'; TV_limit='100'
TV_cursor='1760000000000:1'
TV_qname='中文 test*'; TV_qname_exact='true'; TV_qtype='A'; TV_client_ip='::ffff:192.0.2.1'
TV_rcode='NXDOMAIN'; TV_rcode_bucket='2xx'; TV_status='blocked'
TV_answer_ip='2001:db8::1'; TV_record_type='AAAA'; TV_rstatus='negative'; TV_expired='false'
C1="$(sed -n '/^[[:space:]]*RS_QUERY="\$(metrics_query_build /p' "$OBS")"
C2="$(sed -n '/^[[:space:]]*RR_QUERY="\$(metrics_query_build /p' "$OBS")"
C3="$(sed -n '/PA_QUERY="\$(metrics_query_build cursor /p' "$OBS" | head -n 1)"
C4="$(sed -n '/PA_QUERY="\$(metrics_query_build limit /p' "$OBS" | head -n 1)"
for c in C1 C2 C3 C4; do
	eval "cv=\$$c"
	[ -n "$cv" ] || { echo "FAIL: call site $c not found in rpcd"; FAIL=1; }
done
RS_SINCE="$TV_since_ms"; RS_UNTIL="$TV_until_ms"
eval "$C1"
[ "$RS_QUERY" = "since_ms=1760000000000&until_ms=1760003600000&bucket=60&buckets=60&limit=100" ] || { echo "FAIL: recorder_stats query '$RS_QUERY'"; FAIL=1; }
eval "$C2"
EXPECT_RR="limit=100&cursor=1760000000000:1&since_ms=1760000000000&until_ms=1760003600000&qname=%E4%B8%AD%E6%96%87%20test%2A&qname_exact=true&qtype=A&client_ip=::ffff:192.0.2.1&rcode=NXDOMAIN&rcode_bucket=2xx&status=blocked"
[ "$RR_QUERY" = "$EXPECT_RR" ] || { echo "FAIL: recorder_records query '$RR_QUERY'"; FAIL=1; }
PA_CURSOR='1760000000000:1'; PA_LIMIT='50'
eval "$C3"
[ "$PA_QUERY" = "cursor=1760000000000:1&limit=50" ] || { echo "FAIL: rules_get query '$PA_QUERY'"; FAIL=1; }
PA_LIMIT='25'; PA_CURSOR='c:1'; PA_QNAME='a b*'; PA_ANSWER_IP='2001:db8::1'; PA_RTYPE='AAAA'; PA_RSTATUS='negative'; PA_EXPIRED='false'
eval "$C4"
EXPECT_CACHE="limit=25&cursor=c:1&qname=a%20b%2A&answer_ip=2001:db8::1&record_type=AAAA&status=negative&include_expired=false"
[ "$PA_QUERY" = "$EXPECT_CACHE" ] || { echo "FAIL: cache_entries query '$PA_QUERY'"; FAIL=1; }
[ "$FAIL" -eq 0 ] && echo "ok: 4 call sites build expected query strings"

echo "== credentials_random_secret (no openssl/base64/od) =="
s="$(credentials_random_secret)"
if [ "${#s}" -eq 32 ]; then
	case "$s" in
		*[!A-Za-z0-9]*) echo "FAIL: secret has non-alphanumeric characters: $s"; FAIL=1 ;;
		*) echo "ok: 32-char alphanumeric secret generated" ;;
	esac
else
	echo "FAIL: secret length ${#s} (want 32): $s"
	FAIL=1
fi

echo "== validate_uploaded_binary (no od) =="
printf '\177ELF' > "$WORK/elf.bin"
validate_uploaded_binary "$WORK/elf.bin" && echo "ok: ELF magic accepted" || { echo "FAIL: ELF magic rejected"; FAIL=1; }
printf 'NOPE' > "$WORK/bad.bin"
if validate_uploaded_binary "$WORK/bad.bin"; then
	echo "FAIL: non-ELF accepted"
	FAIL=1
else
	echo "ok: non-ELF rejected"
fi
if validate_uploaded_binary "$WORK/missing.bin"; then
	echo "FAIL: missing file accepted"
	FAIL=1
else
	echo "ok: missing file rejected"
fi

if [ "$FAIL" -ne 0 ]; then
	echo "BUSYBOX-CHECK: FAIL"
	exit 1
fi
echo "BUSYBOX-CHECK: PASS"
