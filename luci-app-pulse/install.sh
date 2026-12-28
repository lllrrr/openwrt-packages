#!/bin/sh
# 安装仓库标记为 Latest 的版本及其全部翻译包.
set -eu

RELEASES='https://api.github.com/repos/w9315273/luci-app-pulse/releases'
fail() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail 'Run this script as root.'
for tool in apk uclient-fetch jsonfilter sha256sum; do
 command -v "$tool" >/dev/null 2>&1 || fail "Required command not found: $tool"
done

work=$(mktemp -d /tmp/pulse-install.XXXXXX)
trap 'rm -rf "$work"' 0
trap 'exit 1' HUP INT TERM

echo 'Getting the latest Pulse release...'
uclient-fetch -q -O "$work/release.json" "$RELEASES/latest" || fail 'Failed to get the latest Pulse release.'
jsonfilter -i "$work/release.json" -e '@.assets[*].name' > "$work/assets" || fail 'No release assets found.'

# 主包必须唯一. 限制文件名字符, 以便安全地用作本地路径和 jsonfilter 查询条件.
grep -E '^luci-app-pulse-[A-Za-z0-9._+~-]+[.]apk$' "$work/assets" > "$work/packages" || fail 'Missing Pulse APK.'
[ "$(wc -l < "$work/packages")" -eq 1 ] || fail 'Ambiguous Pulse APK.'
grep -E '^luci-i18n-pulse-[A-Za-z0-9._+~-]+[.]apk$' "$work/assets" >> "$work/packages" || true
set --
while IFS= read -r name; do
 asset="@.assets[@.name=\"$name\"]"
 asset_id=$(jsonfilter -i "$work/release.json" -e "$asset.id") || fail "Missing asset ID: $name"
 case "$asset_id" in ''|0*|*[!0-9]*) fail "Invalid asset ID: $name" ;; esac
 digest=$(jsonfilter -i "$work/release.json" -e "$asset.digest") || fail "Missing SHA256 digest: $name"
 case "$digest" in sha256:*) checksum=${digest#sha256:} ;; *) fail "Missing SHA256 digest: $name" ;; esac
 [ "${#checksum}" -eq 64 ] || fail "Missing or invalid checksum: $name"
 case "$checksum" in *[!0-9a-fA-F]*) fail "Invalid checksum: $name" ;; esac

 # 通过资产 API 下载, 避开 github.com 过长的响应头导致 uclient-fetch 超时.
 echo "Downloading $name..."
 uclient-fetch -q --header='Accept: application/octet-stream' -O "$work/$name" \
  "$RELEASES/assets/$asset_id" || fail "Download failed: $name"
 printf '%s  %s\n' "$checksum" "$work/$name" | sha256sum -c - || fail "Checksum mismatch: $name"
 set -- "$@" "$work/$name"
done < "$work/packages"

echo 'Installing Pulse...'
apk add --allow-untrusted "$@"
/etc/init.d/pulse-traffic enable
/etc/init.d/pulse-traffic restart
rm -f /tmp/luci-indexcache /tmp/luci-indexcache.* /tmp/luci-modulecache/*
/etc/init.d/rpcd reload
echo 'Done. Refresh LuCI and open Dashboard.'
