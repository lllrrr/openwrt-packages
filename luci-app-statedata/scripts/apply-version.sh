#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
. scripts/version.sh

raw=${1-}
version=$(sd_normalize_version "$raw") || {
	echo "ERROR: invalid version: $raw" >&2
	exit 1
}

sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=${version}/" Makefile
sed -i "s/^const VERSION = '[^']*';/const VERSION = '${version}';/" \
	root/usr/lib/statedata/collector.uc \
	root/usr/share/rpcd/ucode/luci.statedata
sed -i "s|^\"Project-Id-Version: luci-app-statedata [^\\\\]*\\\\n\"|\"Project-Id-Version: luci-app-statedata ${version}\\\\n\"|" i18n/zh_Hans.po

printf '%s\n' "$version"
