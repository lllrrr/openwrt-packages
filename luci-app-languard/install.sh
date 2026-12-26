#!/bin/sh
# Zora (zora-core + luci-theme-zora) installer for OpenWrt
# Usage: sh install.sh [--no-start]
set -e
HERE=$(cd "$(dirname "$0")" && pwd); SRC="$HERE/root"; THEME="$HERE/luci-theme-zora"
[ -d "$SRC" ] || { echo "error: root/ directory missing next to this script"; exit 1; }
[ "$(id -u)" = "0" ] || { echo "error: must run as root"; exit 1; }

copy_tree() { [ -d "$1" ] || return 0; mkdir -p "$2"; (cd "$1" && tar -cf - .) | (cd "$2" && tar -xf -); }

echo "==> installing zora-core files"
copy_tree "$SRC" /
if [ -d "$THEME" ]; then
	echo "==> installing luci-theme-zora files"
	copy_tree "$THEME/root" /; copy_tree "$THEME/htdocs" /www; copy_tree "$THEME/ucode" /usr/share/ucode/luci
fi

echo "==> fixing permissions"
chmod 755 /usr/libexec/rpcd/zora.core /usr/libexec/zora-realip /www/cgi-bin/zora-upload \
	/usr/sbin/zora-watch /usr/sbin/zora-daemon /usr/sbin/zora-dnslearn /usr/sbin/zora-autodirect /usr/sbin/zora-update \
	/etc/init.d/zora-watch /etc/init.d/zora-daemon /usr/lib/lua/zora
chmod 644 /usr/lib/lua/zora/*.lua /usr/share/rpcd/acl.d/zora-core.json
chmod 644 /etc/zora/autodirect-priority.txt 2>/dev/null || true

if [ -d "$THEME" ]; then
	for d in /www/luci-static /www/luci-static/resources /www/luci-static/resources/view \
		/usr/share/ucode/luci /usr/share/ucode/luci/template /usr/share/ucode/luci/template/themes; do
		[ -d "$d" ] && chmod 755 "$d" 2>/dev/null || true
	done
	for d in /www/luci-static/zora /www/luci-static/resources/zora /www/luci-static/resources/view/zora /usr/share/ucode/luci/template/themes/zora; do
		[ -d "$d" ] || continue
		find "$d" -type d -exec chmod 755 {} + 2>/dev/null || true
		find "$d" -type f -exec chmod 644 {} + 2>/dev/null || true
	done
	chmod 644 /www/luci-static/resources/menu-zora.js /usr/share/luci/menu.d/luci-theme-zora.json /usr/share/rpcd/acl.d/luci-theme-zora.json 2>/dev/null || true
	chmod 755 /etc/uci-defaults/30_luci-theme-zora 2>/dev/null || true
	if command -v uci >/dev/null 2>&1; then
		echo "==> registering LuCI theme"
		uci -q get luci.themes >/dev/null 2>&1 || uci -q set luci.themes=internal
		uci -q set luci.themes.Zora='/luci-static/zora'; uci -q commit luci
	fi
fi

echo "==> preparing state directory"
mkdir -p /etc/zora /etc/zora/uploads /usr/share/nftables.d/ruleset-post
for f in blocked_ips.json blocked.json names.json; do [ -s "/etc/zora/$f" ] || echo '{}' > "/etc/zora/$f"; done
if [ ! -s /etc/zora/features.json ]; then
	if [ -e /etc/zora/domains.json ] || [ -e /etc/zora/apps.json ] || [ -e /etc/zora/feeds.json ] || [ -e /etc/zora/gameqos.json ] || [ -e /etc/zora/domainblock.json ]; then
		echo '{"profile":"full","adblock":true,"feeds":true,"dns_learn":true,"dns_radar":true,"appid":true,"game_qos":true,"presence":true,"wg":true}' > /etc/zora/features.json
	else
		echo '{"profile":"light","adblock":false,"feeds":false,"dns_learn":false,"dns_radar":false,"appid":false,"game_qos":false,"presence":true,"wg":true}' > /etc/zora/features.json
	fi
fi
chmod 600 /etc/zora/*.json 2>/dev/null || true
ZORA_VER=$(sed -n 's/^return[[:space:]]*"\([^"]*\)".*/\1/p' "$SRC/usr/lib/lua/zora/version.lua" 2>/dev/null | head -n 1)
[ -n "$ZORA_VER" ] && { printf '%s\n' "$ZORA_VER" > /etc/zora/version; chmod 644 /etc/zora/version; }

echo "==> patching LuCI real-IP logger"
lua /usr/libexec/zora-realip >/dev/null 2>&1 && { /etc/init.d/uhttpd restart >/dev/null 2>&1 || true; }

USE_DAEMON=0
[ -f /usr/lib/ucode/lua.so ] && [ -x /usr/bin/ucode ] && [ -x /etc/init.d/zora-daemon ] && USE_DAEMON=1
[ "$USE_DAEMON" = 1 ] && chmod 644 /usr/libexec/rpcd/zora.core || chmod 755 /usr/libexec/rpcd/zora.core
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
[ "$1" = "--no-start" ] && { echo "==> skipping service start (--no-start)"; exit 0; }

echo "==> enabling service"
[ "$USE_DAEMON" = 1 ] && { /etc/init.d/zora-daemon enable >/dev/null 2>&1 || true; /etc/init.d/zora-daemon restart >/dev/null 2>&1 || true; }
/etc/init.d/zora-watch enable >/dev/null 2>&1 || true
/etc/init.d/zora-watch restart >/dev/null 2>&1 || true

sleep 1
if ubus -S call zora.core status >/dev/null 2>&1; then echo "==> OK: zora.core is answering on ubus"
else echo "==> WARN: ubus did not answer yet, check /etc/init.d/rpcd restart"; fi
printf '\nInstalled Zora.\n'
