#!/bin/sh
# =============================================================================
#  luci-app-wrtmimi 一键安装脚本（OpenWrt 25+ / apk）
#
#  安装包只有几十 KB，直接从 GitHub raw 下载，不走 jsDelivr / CDN：
#    wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtmimi/main/install.sh | sh
#
#  脚本内 APK 地址固定在下方 BASE（GitHub raw main 分支），构建工作流会把
#  APK 同步提交到 dist/ 目录。
#
#  参数：-n 演练、--no-i18n 跳过中文包、-h 帮助
# =============================================================================

set -u

# GitHub raw 上的插件目录（构建后由工作流更新 dist/ 下的 APK）
BASE="${WRTMIMI_BASE:-https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtmimi/main}"
MAIN_APK="dist/luci-app-wrtmimi.apk"
I18N_APK="dist/luci-i18n-wrtmimi-zh-cn.apk"

DRY=0
NO_I18N=0

die() { printf '错误：%s\n' "$*" >&2; exit 1; }

usage() {
	cat <<'EOF'
luci-app-wrtmimi 一键安装（OpenWrt 25+ / apk）

用法：
  wget -qO- <raw-url>/install.sh | sh [-s -- 参数...]
  sh install.sh [参数...]

参数：
  -n, --dry-run      演练：只打印命令，不下载、不安装
  --no-i18n          不安装中文语言包
  -h, --help         显示本帮助

APK 直接从 GitHub raw 下载。
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		-n|--dry-run) DRY=1; shift ;;
		--no-i18n) NO_I18N=1; shift ;;
		-h|--help) usage; exit 0 ;;
		*) die "未知参数：$1（用 -h 查看用法）" ;;
	esac
done

tmp="/tmp/wrtmimi-install.$$"
mkdir -p "$tmp" || die "无法创建临时目录"
trap 'rm -rf "$tmp"' EXIT INT TERM

download() {
	url="$1"
	dest="$2"
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 10 --max-time 120 -o "$dest" "$url" 2>/dev/null
	else
		wget -q -T 30 -O "$dest" "$url" 2>/dev/null
	fi
}

fetch_text() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 10 --max-time 20 "$1" 2>/dev/null
	else
		wget -q -T 20 -O- "$1" 2>/dev/null
	fi
}

# apk-tools 3 的包头是 "ADBd"（APKv3 数据段），不是 gzip tar。
valid_apk() {
	[ "$(head -c 4 "$1" 2>/dev/null)" = "ADBd" ]
}

install_one() {
	rel="$1"
	file=${rel##*/}
	url="$BASE/$rel"
	if [ "$DRY" = 1 ]; then
		printf '  下载 %s\n' "$url"
		printf '  apk add --allow-untrusted /tmp/wrtmimi-install.<pid>/%s\n' "$file"
		return 0
	fi
	printf '下载：%s\n' "$url"
	if ! download "$url" "$tmp/$file" || ! valid_apk "$tmp/$file"; then
		die "下载失败或安装包无效：$url"
	fi
	apk add --allow-untrusted "$tmp/$file" || die "安装失败：$file"
}

ver="$(fetch_text "$BASE/dist/version" | tr -d '\r\n')"
[ -n "$ver" ] && printf '版本：%s\n' "$ver"
install_one "$MAIN_APK"
[ "$NO_I18N" = 1 ] || install_one "$I18N_APK"

if [ "$DRY" = 0 ] && apk info -e luci-app-wrtmimi >/dev/null 2>&1; then
	printf '完成：打开 LuCI → 服务 → WrtMiMi 即可配置\n'
fi
