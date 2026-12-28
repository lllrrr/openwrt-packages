#!/bin/bash
# Tests for the LuCI self-update shell helper using stubbed curl, jsonfilter
# and package managers. No network access or real package installation occurs.

set -u

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
SCRIPT="$ROOT/root/usr/libexec/switch-manager-update"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"; rm -f /tmp/switch-manager-update.lock' EXIT

FAILURES=0
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
assert_contains() {
	case "$1" in
		*"$2"*) ;;
		*) fail "$3: expected '$2' in output: $1";;
	esac
}
assert_not_contains() {
	case "$1" in
		*"$2"*) fail "$3: unexpected '$2' in output: $1";;
	esac
}
assert_eq() {
	[ "$1" = "$2" ] || fail "$3: expected '$2', got '$1'"
}

# Stubbed tools shared by both package managers.
mkdir -p "$WORK/common" "$WORK/bin-apk" "$WORK/bin-opkg"
cat > "$WORK/common/curl" <<'EOF'
#!/bin/sh
out=""
url=""
while [ $# -gt 0 ]; do
	case "$1" in
		-o) out="$2"; shift 2 ;;
		-H) shift 2 ;;
		--*) shift ;;
		*) url="$1"; shift ;;
	esac
done
printf '%s\n' "$url" >> "$SM_TEST_DOWNLOAD_LOG"
if [ -n "$out" ]; then
	cp "$SM_TEST_PAYLOAD" "$out"
else
	cat "$SM_TEST_FIXTURE"
fi
EOF
cat > "$WORK/common/jsonfilter" <<'EOF'
#!/usr/bin/env python3
import json
import sys

expr = sys.argv[sys.argv.index('-e') + 1]
data = json.load(sys.stdin)
if expr == '@.tag_name':
    print(data.get('tag_name', ''))
elif expr == '@.assets[*].browser_download_url':
    for asset in data.get('assets', []):
        print(asset.get('browser_download_url', ''))
elif expr == '@.assets[*].digest':
    for asset in data.get('assets', []):
        print(asset.get('digest', ''))
else:
    sys.exit(1)
EOF
cat > "$WORK/bin-apk/apk" <<'EOF'
#!/bin/sh
printf 'apk %s\n' "$*" >> "$SM_TEST_CMD_LOG"
if [ "$1" = "info" ] && [ "$2" = "-e" ]; then
	[ -f "$SM_TEST_I18N_FLAG" ]
	exit $?
fi
exit 0
EOF
cat > "$WORK/bin-opkg/opkg" <<'EOF'
#!/bin/sh
printf 'opkg %s\n' "$*" >> "$SM_TEST_CMD_LOG"
if [ "$1" = "list-installed" ]; then
	if [ -f "$SM_TEST_I18N_FLAG" ]; then
		echo "luci-i18n-switch-manager-zh-cn - 1.7.0-r1"
	fi
	exit 0
fi
exit 0
EOF
chmod 755 "$WORK/common/curl" "$WORK/common/jsonfilter" "$WORK/bin-apk/apk" "$WORK/bin-opkg/opkg"
ln -s "$WORK/common/curl" "$WORK/bin-apk/curl"
ln -s "$WORK/common/jsonfilter" "$WORK/bin-apk/jsonfilter"
ln -s "$WORK/common/curl" "$WORK/bin-opkg/curl"
ln -s "$WORK/common/jsonfilter" "$WORK/bin-opkg/jsonfilter"

PAYLOAD="$WORK/payload.apk"
printf 'fake package payload\n' > "$PAYLOAD"
DIGEST=$(sha256sum "$PAYLOAD" | awk '{print $1}')

make_fixture() {
	tag="$1"
	digest="$2"
	output="$3"
	python3 - "$tag" "$digest" > "$output" <<'PY'
import json
import sys

tag, digest = sys.argv[1], sys.argv[2]
names = [
    f"luci-app-switch-manager-{tag}.apk",
    f"luci-app-switch-manager_{tag}_all.ipk",
    f"luci-i18n-switch-manager-zh-cn-{tag}.apk",
    f"luci-i18n-switch-manager-zh-cn_{tag}_all.ipk",
]
assets = []
for name in names:
    assets.append({
        "name": name,
        "browser_download_url":
            f"https://github.com/Arthur97172/luci-app-switch-manager/releases/download/{tag}/{name}",
        "digest": f"sha256:{digest}",
    })
print(json.dumps({"tag_name": tag, "assets": assets}))
PY
}

FIXTURE="$WORK/release.json"
make_fixture "1.8.0-r1" "$DIGEST" "$FIXTURE"
CMD_LOG="$WORK/commands.log"
DL_LOG="$WORK/downloads.log"
I18N_FLAG="$WORK/i18n-installed"

run_helper() {
	pm="$1"; shift
	if [ "$pm" = "apk" ]; then
		bin="$WORK/bin-apk"
	else
		bin="$WORK/bin-opkg"
	fi
	env PATH="$bin:$PATH" \
		SM_TEST_FIXTURE="${SM_FIXTURE:-$FIXTURE}" \
		SM_TEST_PAYLOAD="$PAYLOAD" \
		SM_TEST_CMD_LOG="$CMD_LOG" \
		SM_TEST_DOWNLOAD_LOG="$DL_LOG" \
		SM_TEST_I18N_FLAG="$I18N_FLAG" \
		sh "$SCRIPT" "$@" 2>&1
}

reset_logs() {
	: > "$CMD_LOG"
	: > "$DL_LOG"
	rm -f "$I18N_FLAG"
}

# Invalid action and version are rejected before any network or package work.
reset_logs
out=$(run_helper apk bogus); rc=$?
assert_eq "$rc" 1 "invalid action exit code"
assert_contains "$out" "ERROR=invalid_action" "invalid action"
[ -s "$DL_LOG" ] && fail "invalid action must not call curl"

out=$(run_helper apk install '1.0;rm'); rc=$?
assert_eq "$rc" 1 "invalid version exit code"
assert_contains "$out" "ERROR=invalid_version" "invalid version"
[ -s "$DL_LOG" ] && fail "invalid version must not call curl"

# Check on apk with and without the Chinese language pack.
reset_logs
out=$(run_helper apk check); rc=$?
assert_eq "$rc" 0 "check exit code"
assert_contains "$out" "OK" "check ok line"
assert_contains "$out" "PM=apk" "check pm"
assert_contains "$out" "LATEST=1.8.0-r1" "check latest"
assert_contains "$out" "I18N=0" "check i18n absent"

touch "$I18N_FLAG"
out=$(run_helper apk check); rc=$?
assert_eq "$rc" 0 "check i18n exit code"
assert_contains "$out" "I18N=1" "check i18n present"

# Install newer apk with i18n: both packages are downloaded and passed to apk.
reset_logs
: > "$I18N_FLAG"
out=$(run_helper apk install 1.7.0-r1); rc=$?
assert_eq "$rc" 0 "apk install exit code"
assert_contains "$out" "OK" "apk install ok"
cmd=$(cat "$CMD_LOG")
assert_contains "$cmd" "apk add --allow-untrusted" "apk install command"
assert_contains "$cmd" "luci-app-switch-manager-1.8.0-r1.apk" "apk main asset"
assert_contains "$cmd" "luci-i18n-switch-manager-zh-cn-1.8.0-r1.apk" "apk i18n asset"
downloads=$(cat "$DL_LOG")
assert_contains "$downloads" "/1.8.0-r1/luci-app-switch-manager-1.8.0-r1.apk" "main download URL"
assert_contains "$downloads" "/1.8.0-r1/luci-i18n-switch-manager-zh-cn-1.8.0-r1.apk" "i18n download URL"
[ -e /tmp/switch-manager-update.lock ] || fail "lock file should remain writable"

# Same version: install reports no_update.
reset_logs
out=$(run_helper apk install 1.8.0-r1); rc=$?
assert_eq "$rc" 1 "no update exit code"
assert_contains "$out" "ERROR=no_update" "no update"
assert_not_contains "$(cat "$CMD_LOG")" "apk add" "no package install on no_update"

# Older installed version: downgrade requires explicit confirmation.
reset_logs
out=$(run_helper apk reinstall 2.0.0-r1 0); rc=$?
assert_eq "$rc" 1 "downgrade exit code"
assert_contains "$out" "ERROR=downgrade_required" "downgrade error"
assert_contains "$out" "LATEST=1.8.0-r1" "downgrade latest"
assert_not_contains "$(cat "$CMD_LOG")" "apk add" "no install without allow-downgrade"

# With allow-downgrade=1 the reinstall proceeds.
reset_logs
out=$(run_helper apk reinstall 2.0.0-r1 1); rc=$?
assert_eq "$rc" 0 "force reinstall exit code"
assert_contains "$(cat "$CMD_LOG")" "apk add --allow-untrusted --force-reinstall" "force reinstall flag"

# opkg path uses IPK asset names and plain install / force reinstall.
reset_logs
out=$(run_helper opkg check); rc=$?
assert_eq "$rc" 0 "opkg check exit code"
assert_contains "$out" "PM=opkg" "opkg pm"
touch "$I18N_FLAG"
out=$(run_helper opkg install 1.7.0-r1); rc=$?
assert_eq "$rc" 0 "opkg install exit code"
cmd=$(cat "$CMD_LOG")
assert_contains "$cmd" "opkg install" "opkg install command"
assert_contains "$cmd" "luci-app-switch-manager_1.8.0-r1_all.ipk" "ipk main asset"
assert_contains "$cmd" "luci-i18n-switch-manager-zh-cn_1.8.0-r1_all.ipk" "ipk i18n asset"
assert_not_contains "$cmd" "--allow-untrusted" "opkg should not use apk flags"

# Checksum mismatch aborts before installation.
BAD_FIXTURE="$WORK/bad.json"
make_fixture "1.8.0-r1" "0000000000000000000000000000000000000000000000000000000000000000" "$BAD_FIXTURE"
reset_logs
out=$(SM_FIXTURE="$BAD_FIXTURE" run_helper apk install 1.7.0-r1); rc=$?
assert_eq "$rc" 1 "checksum failure exit code"
assert_contains "$out" "ERROR=checksum_failed" "checksum failure error"
assert_contains "$out" "DETAIL=luci-app-switch-manager-1.8.0-r1.apk" "checksum detail"
assert_not_contains "$(cat "$CMD_LOG")" "apk add" "no install after checksum failure"

if [ "$FAILURES" -eq 0 ]; then
	echo "switch-manager-update: OK"
else
	echo "switch-manager-update: $FAILURES failure(s)"
	exit 1
fi
