#!/usr/bin/env bash
set -eu

cd "$(dirname "$0")/.."

if [ -n "${PYTHON:-}" ]; then
	PY="$PYTHON"
elif command -v python3 >/dev/null 2>&1; then
	PY=python3
elif command -v python >/dev/null 2>&1; then
	PY=python
else
	echo "ERROR: python3/python is required" >&2
	exit 1
fi

if ! command -v node >/dev/null 2>&1; then
	echo "ERROR: node is required" >&2
	exit 1
fi

fail() {
	echo "ERROR: $*" >&2
	exit 1
}

assert_eq() {
	expected=$1
	actual=$2
	label=$3
	[ "$actual" = "$expected" ] || fail "$label: expected '$expected', got '$actual'"
}

# shellcheck source=../scripts/version.sh
. scripts/version.sh

echo "== UTF-8 no BOM =="
"$PY" tests/check_utf8.py

echo "== Version normalization =="
for raw in 0.0.1 v0.0.1 V0.0.1; do
	assert_eq "0.0.1" "$(sd_normalize_version "$raw")" "normalize $raw"
done
assert_eq "2.0.0-rc1" "$(sd_normalize_version "v2.0.0-rc1")" "normalize rc"
for raw in "" "v" "V" "0.0.1 beta" "/0.0.1" "v0/0.1" "v0.0.1;rm"; do
	if sd_normalize_version "$raw" >/dev/null 2>&1; then
		fail "invalid version accepted: '$raw'"
	fi
done
assert_eq "0.0.1" "$(sd_release_tag 0.0.1)" "release tag"
assert_eq "luci-app-statedata_0.0.1-all.apk" "$(sd_artifact_name 0.0.1)" "artifact name"
printf '%s' "$(sd_artifact_name 0.0.1)" | grep -Eq '^luci-app-statedata_[0-9A-Za-z._-]+-all\.apk$' \
	|| fail "artifact filename does not match the fixed rule"

makefile_version=$(sd_makefile_version)
[ -n "$makefile_version" ] || fail "Makefile PKG_VERSION is missing"
assert_eq "$makefile_version" "$(sd_normalize_version "$makefile_version")" "Makefile PKG_VERSION"
collector_version=$(sed -n "s/^const VERSION = '\([^']*\)';.*/\1/p" root/usr/lib/statedata/collector.uc | tr -d '\r')
assert_eq "$makefile_version" "$collector_version" "collector VERSION"
rpc_version=$(sed -n "s/^const VERSION = '\([^']*\)';.*/\1/p" root/usr/share/rpcd/ucode/luci.statedata | tr -d '\r')
assert_eq "$makefile_version" "$rpc_version" "rpc VERSION"
grep -Fq "\"Project-Id-Version: luci-app-statedata $makefile_version\\n\"" i18n/zh_Hans.po \
	|| fail "PO Project-Id-Version does not match PKG_VERSION"

echo "== Version override script =="
vtest=$(mktemp -d)
mkdir -p "$vtest/scripts" "$vtest/i18n" "$vtest/root/usr/lib/statedata" "$vtest/root/usr/share/rpcd/ucode"
cp scripts/version.sh scripts/apply-version.sh "$vtest/scripts/"
cp Makefile "$vtest/"
cp i18n/zh_Hans.po "$vtest/i18n/"
cp root/usr/lib/statedata/collector.uc "$vtest/root/usr/lib/statedata/"
cp root/usr/share/rpcd/ucode/luci.statedata "$vtest/root/usr/share/rpcd/ucode/"
(cd "$vtest" && sh scripts/apply-version.sh 0.0.3 >/dev/null)
assert_eq "0.0.3" "$(sed -n 's/^PKG_VERSION:=//p' "$vtest/Makefile" | tr -d '\r')" "override PKG_VERSION"
assert_eq "0.0.3" "$(sed -n "s/^const VERSION = '\([^']*\)';.*/\1/p" "$vtest/root/usr/lib/statedata/collector.uc" | tr -d '\r')" "override collector VERSION"
assert_eq "0.0.3" "$(sed -n "s/^const VERSION = '\([^']*\)';.*/\1/p" "$vtest/root/usr/share/rpcd/ucode/luci.statedata" | tr -d '\r')" "override rpc VERSION"
grep -Fq "\"Project-Id-Version: luci-app-statedata 0.0.3\\n\"" "$vtest/i18n/zh_Hans.po" \
	|| fail "override PO Project-Id-Version failed"
(cd "$vtest" && sh scripts/apply-version.sh v0.04 >/dev/null)
assert_eq "0.04" "$(sed -n 's/^PKG_VERSION:=//p' "$vtest/Makefile" | tr -d '\r')" "normalize override version"
if (cd "$vtest" && sh scripts/apply-version.sh '../0.1' >/dev/null 2>&1); then
	fail "invalid override version accepted"
fi
rm -rf "$vtest"

echo "== Main package and built-in lmo =="
grep -q '^LUCI_PKGARCH:=all$' Makefile || fail "LUCI_PKGARCH:=all is missing"
grep -q 'po2lmo' Makefile || fail "po2lmo hook is missing"
grep -q 'luci-app-statedata.zh-cn.lmo' Makefile || fail "zh-cn lmo target is missing"
[ -s i18n/zh_Hans.po ] || fail "i18n/zh_Hans.po is missing or empty"
if grep -q 'luci-i18n-statedata' Makefile; then
	fail "Makefile still produces a separate i18n package"
fi

echo "== Workflow rules =="
wf=.github/workflows/build.yml
for needle in \
	'version:' \
	'版本号（例如 0.0.2；不需要 v 前缀）' \
	'Release 描述（可选，默认留空）' \
	'发布为预发布（Pre-release）' \
	"openwrt: '25.12.0'" \
	'sd_normalize_version' \
	'scripts/apply-version.sh "$VERSION"' \
	'SHA256SUMS' \
	'sha256sum -c SHA256SUMS' \
	'--draft' \
	'--draft=false' \
	'gh release upload "$TAG"' \
	'--title "$VERSION"' \
	'--json tagName,name,isDraft,assets' \
	'assert data["name"] == version' \
	'--notes-file release-notes.md' \
	"date '+%z'" \
	'+0800' \
	'Asia/Shanghai'; do
	grep -Fq -- "$needle" "$wf" || fail "workflow is missing: $needle"
done
if grep -Fq 'Update Makefile first' "$wf"; then
	fail "workflow must not require a manual Makefile version bump"
fi
if grep -Eq '^  push:' "$wf"; then
	fail "workflow must not run on push"
fi
if grep -Fq 'Release tag' "$wf"; then
	fail "workflow still exposes the old 'Release tag' input"
fi
if grep -Fq -- '--generate-notes' "$wf"; then
	fail "workflow must not auto-generate release notes"
fi
if grep -Fq -- '--cleanup-tag' "$wf"; then
	fail "workflow must not use --cleanup-tag for draft cleanup"
fi
if grep -Fq 'tagName,title' "$wf"; then
	fail "gh release view has no 'title' JSON field; use 'name'"
fi
if grep -Fq 'data["title"]' "$wf"; then
	fail "draft release JSON uses 'name', not 'title'"
fi

echo "== SHA256SUMS =="
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
file=$(sd_artifact_name 0.0.1)
printf 'apk-content\n' > "$tmp/$file"
(
	cd "$tmp"
	sha256sum "$file" > SHA256SUMS
	sha256sum -c SHA256SUMS >/dev/null
	grep -Fq "$file" SHA256SUMS
)
grep -Fq 'SHA256SUMS' "$wf" || fail "workflow does not upload SHA256SUMS"

echo "== Asia/Shanghai +0800 =="
offset=$(TZ=Asia/Shanghai date '+%z' 2>/dev/null || true)
if [ "$offset" != "+0800" ]; then
	offset=$("$PY" -c "import datetime, zoneinfo; print(datetime.datetime.now(zoneinfo.ZoneInfo('Asia/Shanghai')).strftime('%z'))")
fi
assert_eq "+0800" "$offset" "Asia/Shanghai offset"

echo "== README structure =="
[ "$(grep -c '^## ' README.md)" -eq 4 ] || fail "README.md must have exactly four sections"
for heading in '插件简介' '安装' '卸载' '感谢'; do
	grep -q "^## $heading$" README.md || fail "README.md is missing section: $heading"
done

echo "== JS, PO and helper tests =="
node --check htdocs/luci-static/resources/view/statedata/main.js
node tests/js/main.test.js
"$PY" tests/check_po.py

echo "All checks passed."
