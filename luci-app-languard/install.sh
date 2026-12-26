#!/bin/sh
# Zora (zora-core + luci-theme-zora) installer for OpenWrt
# Usage: sh install.sh [--no-start]

set -e
HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/root"
THEME="$HERE/luci-theme-zora"

[ -d "$SRC" ] || { echo "error: root/ directory missing next to this script"; exit 1; }
[ "$(id -u)" = "0" ] || { echo "error: must run as root"; exit 1; }

echo "==> installing zora-core files"
(cd "$SRC" && tar -cf - .) | (cd / && tar -xf -)

if [ -d "$THEME" ]; then
	echo "==> installing luci-theme-zora files"
	if [ -d "$THEME/root" ]; then
		(cd "$THEME/root" && tar -cf - .) | (cd / && tar -xf -)
	fi
	if [ -d "$THEME/htdocs" ]; then
		mkdir -p /www
		(cd "$THEME/htdocs" && tar -cf - .) | (cd /www && tar -xf -)
	fi
	if [ -d "$THEME/ucode" ]; then
		mkdir -p /usr/share/ucode/luci
		(cd "$THEME/ucode" && tar -cf - .) | (cd /usr/share/ucode/luci && tar -xf -)
	fi
fi

echo "==> fixing permissions"
chmod 755 /usr/libexec/rpcd/zora.core
chmod 755 /usr/libexec/zora-realip
chmod 755 /usr/sbin/zora-watch /usr/sbin/zora-dnslearn /usr/sbin/zora-autodirect /usr/sbin/zora-update
chmod 755 /www/cgi-bin/zora-upload
chmod 755 /etc/init.d/zora-watch
chmod 755 /usr/lib/lua/zora
chmod 644 /usr/lib/lua/zora/*.lua
chmod 644 /usr/share/rpcd/acl.d/zora-core.json
chmod 644 /etc/zora/autodirect-priority.txt 2>/dev/null || true

if [ -d "$THEME" ]; then
	for d in /www/luci-static /www/luci-static/resources /www/luci-static/resources/view \
		/usr/share/ucode/luci /usr/share/ucode/luci/template /usr/share/ucode/luci/template/themes; do
		[ -d "$d" ] && chmod 755 "$d" 2>/dev/null || true
	done
	for d in /www/luci-static/zora /www/luci-static/resources/zora /www/luci-static/resources/view/zora \
		/usr/share/ucode/luci/template/themes/zora; do
		if [ -d "$d" ]; then
			find "$d" -type d -exec chmod 755 {} + 2>/dev/null || true
			find "$d" -type f -exec chmod 644 {} + 2>/dev/null || true
		fi
	done
	chmod 644 /www/luci-static/resources/menu-zora.js 2>/dev/null || true
	chmod 644 /usr/share/luci/menu.d/luci-theme-zora.json 2>/dev/null || true
	chmod 644 /usr/share/rpcd/acl.d/luci-theme-zora.json 2>/dev/null || true
	chmod 755 /etc/uci-defaults/30_luci-theme-zora 2>/dev/null || true
	if command -v uci >/dev/null 2>&1; then
		echo "==> registering LuCI theme"
		uci -q get luci.themes >/dev/null 2>&1 || uci -q set luci.themes=internal
		uci -q set luci.themes.Zora='/luci-static/zora'
		uci -q commit luci
	fi
fi

echo "==> preparing state directory"
mkdir -p /etc/zora /etc/zora/uploads /usr/share/nftables.d/ruleset-post
[ -s /etc/zora/blocked_ips.json ] || echo '{}' > /etc/zora/blocked_ips.json
[ -s /etc/zora/blocked.json ]     || echo '{}' > /etc/zora/blocked.json
[ -s /etc/zora/names.json ]       || echo '{}' > /etc/zora/names.json
if [ ! -s /etc/zora/features.json ]; then
	if [ -e /etc/zora/domains.json ] || [ -e /etc/zora/apps.json ] || [ -e /etc/zora/feeds.json ] || [ -e /etc/zora/gameqos.json ] || [ -e /etc/zora/domainblock.json ]; then
		echo '{"profile":"full","adblock":true,"feeds":true,"dns_learn":true,"dns_radar":true,"appid":true,"game_qos":true,"presence":true,"wg":true}' > /etc/zora/features.json
	else
		echo '{"profile":"light","adblock":false,"feeds":false,"dns_learn":false,"dns_radar":false,"appid":false,"game_qos":false,"presence":true,"wg":true}' > /etc/zora/features.json
	fi
fi
chmod 600 /etc/zora/*.json 2>/dev/null || true
ZORA_VER=$(sed -n 's/^return[[:space:]]*"\([^"]*\)".*/\1/p' "$SRC/usr/lib/lua/zora/version.lua" 2>/dev/null | head -n 1)
if [ -n "$ZORA_VER" ]; then
	printf '%s\n' "$ZORA_VER" > /etc/zora/version
	chmod 644 /etc/zora/version
fi

echo "==> patching LuCI real-IP logger"
if lua /usr/libexec/zora-realip >/dev/null 2>&1; then
	/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
fi

echo "==> registering rpcd plugin"
/etc/init.d/rpcd restart >/dev/null 2>&1 || true

if [ "$1" = "--no-start" ]; then
	echo "==> skipping service start (--no-start)"
	exit 0
fi

echo "==> enabling service"
/etc/init.d/zora-watch enable >/dev/null 2>&1 || true
/etc/init.d/zora-watch restart >/dev/null 2>&1 || true

sleep 1
if ubus -S call zora.core status >/dev/null 2>&1; then
	echo "==> OK: zora.core is answering on ubus"
else
	echo "==> WARN: ubus did not answer yet, check /etc/init.d/rpcd restart"
fi

echo
echo "Installed Zora."
