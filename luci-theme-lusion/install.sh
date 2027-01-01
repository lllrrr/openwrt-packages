#!/bin/sh
# Lusion — one-line installer for OpenWrt / ImmortalWrt (23.05+, ucode LuCI)
#
# Usage (on the router over SSH):
#   sh install.sh                     install latest release and enable Lusion
#   sh install.sh --version v0.1.0    install a specific release
#   sh install.sh --files             copy files only (skip opkg; for apk / 25.x)
#   sh install.sh --no-enable         install/upgrade but keep the current theme
#   sh install.sh --uninstall         remove Lusion and restore the previous theme
#
# Or directly:
#   wget -qO- https://raw.githubusercontent.com/cheneylaw/luci-theme-lusion/main/install.sh | sh

REPO="cheneylaw/luci-theme-lusion"
PKG="luci-theme-lusion"
RAW_BASE="https://raw.githubusercontent.com/${REPO}/main"

VERSION=""
MODE="auto"      # auto | files
ENABLE=1
UNINSTALL=0

TMP="/tmp/lusion-install.$$"

log() { printf '\033[1;35m[lusion]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[lusion]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[lusion]\033[0m %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
	case "$1" in
		--version|-v)
			VERSION="$2"; shift 2 ;;
		--version=*)
			VERSION="${1#*=}"; shift ;;
		--files)
			MODE="files"; shift ;;
		--no-enable)
			ENABLE=0; shift ;;
		--uninstall)
			UNINSTALL=1; shift ;;
		-h|--help)
			sed -n '2,14p' "$0" 2>/dev/null || true
			exit 0 ;;
		*)
			die "未知参数: $1（使用 --help 查看用法）" ;;
	esac
done

# Normalise version: "0.1.0" -> "v0.1.0", "v0.1.0" stays
if [ -n "$VERSION" ]; then
	case "$VERSION" in
		v*) TAG="$VERSION"; VER="${VERSION#v}" ;;
		*) TAG="v$VERSION"; VER="$VERSION" ;;
	esac
else
	TAG=""
	VER=""
fi

fetch() {
	# fetch <url> <dest>
	url="$1"; out="$2"
	if command -v curl >/dev/null 2>&1; then
		curl -fL --connect-timeout 15 -o "$out" "$url" 2>/dev/null && return 0
	fi
	if command -v wget >/dev/null 2>&1; then
		if wget -q -O "$out" "$url" 2>/dev/null; then return 0; fi
		if wget -q --no-check-certificate -O "$out" "$url" 2>/dev/null; then return 0; fi
	fi
	return 1
}

fetch_str() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsL --connect-timeout 15 "$1" 2>/dev/null && return 0
	fi
	if command -v wget >/dev/null 2>&1; then
		wget -qO- "$1" 2>/dev/null && return 0
	fi
	return 1
}

refresh_luci() {
	# Only clear LuCI caches; restarting rpcd would invalidate login sessions
	# and can leave some firmware builds unable to log in until reboot.
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null
}

restore_theme() {
	uci -q delete luci.themes.Lusion
	if [ "$(uci -q get luci.main.mediaurlbase)" = "/luci-static/lusion" ]; then
		if [ -d /www/luci-static/design ] && [ -f /etc/config/design ]; then
			uci set luci.main.mediaurlbase=/luci-static/design
		elif [ -d /www/luci-static/bootstrap ]; then
			uci set luci.main.mediaurlbase=/luci-static/bootstrap
		elif [ -d /www/luci-static/argon ]; then
			uci set luci.main.mediaurlbase=/luci-static/argon
		else
			uci -q delete luci.main.mediaurlbase
		fi
	fi
	uci commit luci
}

do_uninstall() {
	log "正在卸载 Lusion ..."
	if command -v opkg >/dev/null 2>&1 && opkg list-installed 2>/dev/null | grep -q "^${PKG} "; then
		opkg remove "$PKG"
	else
		if [ -f /usr/share/lusion/files.list ]; then
			while read -r f; do
				case "$f" in
					/www/luci-static/lusion/*|/www/luci-static/resources/menu-lusion.js|/www/luci-static/resources/view/lusion/*|/usr/share/ucode/luci/template/themes/lusion/*|/usr/libexec/lusion-*|/etc/uci-defaults/85_luci-theme-lusion|/usr/share/luci/menu.d/luci-theme-lusion.json|/usr/share/rpcd/acl.d/luci-theme-lusion.json|/usr/share/lusion/*|/lib/upgrade/keep.d/luci-theme-lusion)
						rm -f "$f" ;;
				esac
			done < /usr/share/lusion/files.list
		fi
		rm -rf /www/luci-static/lusion /www/luci-static/resources/view/lusion /usr/share/ucode/luci/template/themes/lusion /usr/share/lusion 2>/dev/null
		rm -f /www/luci-static/resources/menu-lusion.js /usr/libexec/lusion-* /etc/uci-defaults/85_luci-theme-lusion \
		      /usr/share/luci/menu.d/luci-theme-lusion.json /usr/share/rpcd/acl.d/luci-theme-lusion.json /lib/upgrade/keep.d/luci-theme-lusion 2>/dev/null
	fi
	restore_theme
	refresh_luci
	log "已卸载 Lusion，主题已切回原默认主题（/etc/config/lusion 与自定义壁纸目录保留）。"
	exit 0
}

[ "$UNINSTALL" = 1 ] && do_uninstall

mkdir -p "$TMP" || die "无法创建临时目录 $TMP"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT INT TERM

log "Lusion 安装器 — 仓库: https://github.com/${REPO}"

# Resolve version when installing "latest"
if [ -z "$TAG" ]; then
	API="https://api.github.com/repos/${REPO}/releases/latest"
	LATEST=$(fetch_str "$API" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)
	if [ -n "$LATEST" ]; then
		TAG="$LATEST"; VER="${LATEST#v}"
	fi
fi

USE_OPKG=0
if [ "$MODE" != "files" ] && command -v opkg >/dev/null 2>&1; then
	USE_OPKG=1
fi

if [ "$USE_OPKG" = 1 ]; then
	if [ -n "$VER" ]; then
		case "$VER" in
			*-r[0-9]*) PKG_VER="${VER%-r*}"; PKG_REL="${VER##*-r}" ;;
			*) PKG_VER="$VER"; PKG_REL="1" ;;
		esac
		IPK_URL="https://github.com/${REPO}/releases/download/${TAG}/${PKG}_${PKG_VER}-${PKG_REL}_all.ipk"
	else
		IPK_URL="https://github.com/${REPO}/releases/latest/download/${PKG}_latest_all.ipk"
	fi
	IPK="$TMP/${PKG}.ipk"
	log "下载安装包: $IPK_URL"
	fetch "$IPK_URL" "$IPK" || die "下载失败，请检查网络或指定 --version，例如 --version v0.1.0"
	[ -s "$IPK" ] || die "安装包为空"
	log "使用 opkg 安装 ..."
	opkg install "$IPK" || die "opkg 安装失败（若提示已安装相同版本，请使用 --files 覆盖安装）"
else
	if [ -n "$VER" ]; then
		FILES_URL="https://github.com/${REPO}/releases/download/${TAG}/lusion-files-v${VER}.tar.gz"
	else
		FILES_URL="https://github.com/${REPO}/releases/latest/download/lusion-files-latest.tar.gz"
	fi
	FILES="$TMP/lusion-files.tar.gz"
	log "下载文件包: $FILES_URL"
	fetch "$FILES_URL" "$FILES" || die "下载失败，请检查网络或指定 --version，例如 --version v0.1.0"
	[ -s "$FILES" ] || die "文件包为空"
	log "以文件方式安装（适用于 apk 固件 / 无 opkg 环境）..."
	( cd / && tar -xzf "$FILES" ) || die "解压失败（需要足够空间与 / 写权限）"
	chmod 755 /usr/libexec/lusion-* /etc/uci-defaults/85_luci-theme-lusion 2>/dev/null
fi

# Register / enable
if [ "$ENABLE" = 1 ]; then
	if [ -x /etc/uci-defaults/85_luci-theme-lusion ]; then
		/etc/uci-defaults/85_luci-theme-lusion
	else
		uci -q get luci.themes.Lusion >/dev/null 2>&1 || uci set luci.themes.Lusion=/luci-static/lusion
		uci set luci.main.mediaurlbase=/luci-static/lusion
		uci commit luci
	fi
else
	uci -q get luci.themes.Lusion >/dev/null 2>&1 || uci set luci.themes.Lusion=/luci-static/lusion
	uci commit luci
fi

refresh_luci

INSTALLED_VER=$(cat /usr/share/lusion/version 2>/dev/null || echo "?")
log "Lusion v${INSTALLED_VER} 安装完成。"
if [ "$ENABLE" = 1 ]; then
	log "请刷新浏览器（建议强制刷新）并重新登录一次，然后打开  http://<路由器IP>/cgi-bin/luci/  、或直接访问 /cgi-bin/luci/admin/lusion/overview"
else
	log "已注册主题 luci.themes.Lusion，可在 系统 → 系统 → 语言和界面 中手动切换。"
fi
log "卸载命令: sh install.sh --uninstall"
exit 0