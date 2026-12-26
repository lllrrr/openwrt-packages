#!/bin/sh
# =============================================================================
#  luci-app-wrtmimi 一键安装脚本（OpenWrt 25+ / apk）
#
#  CDN 一键安装（脚本和安装包都走 CDN）：
#    wget -qO- https://cdn.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh | sh
#
#  全程直连：
#    wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtmimi/main/install.sh | sh -s -- --direct
#
#  参数：-n 演练、--tag <tag> 指定版本、--cdn <prefix> 指定 CDN、
#        --direct 直连、--no-i18n 跳过中文包、-h 帮助
#  环境变量 WRTMIMI_CDN 与 --cdn 等价。
# =============================================================================

set -u

REPO="OpenSourceVision/luci-app-wrtmimi"
CDN="${WRTMIMI_CDN:-https://ghfast.top/}"
DRY=0
NO_I18N=0
TAG=""

die() { printf '错误：%s\n' "$*" >&2; exit 1; }

usage() {
	cat <<'EOF'
luci-app-wrtmimi 一键安装（OpenWrt 25+ / apk）

用法：
  wget -qO- <raw-url>/install.sh | sh [-s -- 参数...]
  sh install.sh [参数...]

参数：
  -n, --dry-run      演练：只打印动作，不下载、不安装
  --tag <tag>        指定 Release 标签，默认 latest
  --cdn <prefix>     指定 CDN 前缀，默认 https://ghfast.top/
  --direct           不走 CDN，直连 GitHub
  --no-i18n          不安装中文语言包
  -h, --help         显示本帮助
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		-n|--dry-run) DRY=1; shift ;;
		--tag)
			[ $# -ge 2 ] || die "--tag 需要一个版本标签"
			TAG=$2; shift 2 ;;
		--tag=*) TAG=${1#--tag=}; shift ;;
		--cdn)
			[ $# -ge 2 ] || die "--cdn 需要一个 CDN 前缀"
			CDN=$2; shift 2 ;;
		--cdn=*) CDN=${1#--cdn=}; shift ;;
		--direct) CDN=""; shift ;;
		--no-i18n) NO_I18N=1; shift ;;
		-h|--help) usage; exit 0 ;;
		*) die "未知参数：$1（用 -h 查看用法）" ;;
	esac
done

# 把 GitHub 原始地址换成 CDN 地址；CDN 为空时直连
cdn_url() {
	case "$CDN" in
		""|direct) printf '%s' "$1" ;;
		*) printf '%s/%s' "${CDN%/}" "$1" ;;
	esac
}

fetch() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 15 --max-time 120 "$1"
	else
		wget -q -T 20 -O- "$1"
	fi
}

api="https://api.github.com/repos/${REPO}/releases/latest"
[ -n "$TAG" ] && api="https://api.github.com/repos/${REPO}/releases/tags/${TAG}"
api=$(cdn_url "$api")

printf '查询 Release：%s\n' "$api"
json=$(fetch "$api") || die "获取 Release 失败，可换 --cdn https://gh-proxy.com/ 或加 --direct"

apk_urls=$(printf '%s\n' "$json" | awk -F'"' '/"browser_download_url":/ && /\.apk"/ {print $4}')
main_url=$(printf '%s\n' "$apk_urls" | grep -E 'luci-app-wrtmimi-[0-9.]+\.apk$' | head -n 1)
i18n_url=$(printf '%s\n' "$apk_urls" | grep -E 'luci-i18n-wrtmimi-zh-cn-[0-9.]+\.apk$' | head -n 1)
[ -n "$main_url" ] || die "Release 中未找到主包"

tmp="/tmp/wrtmimi-install.$$"
mkdir -p "$tmp" || die "无法创建临时目录"
trap 'rm -rf "$tmp"' EXIT INT TERM

install_one() {
	url=$(cdn_url "$1")
	file=${1##*/}
	if [ "$DRY" = 1 ]; then
		printf '  - 下载 %s\n  - apk add --allow-untrusted /tmp/wrtmimi-install.<pid>/%s\n' "$url" "$file"
		return 0
	fi
	printf '下载：%s\n' "$url"
	fetch "$url" > "$tmp/$file" || die "下载失败：$url"
	tar -tzf "$tmp/$file" >/dev/null 2>&1 || die "不是有效的 apk：$file"
	apk add --allow-untrusted "$tmp/$file" || die "安装失败：$file"
}

install_one "$main_url"
[ "$NO_I18N" = 1 ] || [ -z "$i18n_url" ] || install_one "$i18n_url"

if [ "$DRY" = 0 ] && apk info -e luci-app-wrtmimi >/dev/null 2>&1; then
	printf '完成：打开 LuCI → 服务 → WrtMiMi 即可配置\n'
fi
