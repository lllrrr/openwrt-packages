#!/bin/sh
# Removes zora-core and luci-theme-zora files and state.

[ "$(id -u)" = "0" ] || { echo "error: must run as root"; exit 1; }

echo "==> stopping service"
/etc/init.d/zora-watch stop     >/dev/null 2>&1 || true
/etc/init.d/zora-watch disable  >/dev/null 2>&1 || true
/etc/init.d/zora-daemon stop    >/dev/null 2>&1 || true
/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
pkill -f '/usr/sbin/zora-dnslearn' >/dev/null 2>&1 || true

echo "==> restoring LuCI theme & dispatcher"
if command -v uci >/dev/null 2>&1; then
	if [ "$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/zora" ]; then
		uci -q set luci.main.mediaurlbase='/luci-static/bootstrap'
	fi
	uci -q delete luci.themes.Zora
	uci -q commit luci
fi
if [ -f /usr/share/ucode/luci/dispatcher.uc.zora-orig ]; then
	mv /usr/share/ucode/luci/dispatcher.uc.zora-orig /usr/share/ucode/luci/dispatcher.uc
	/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
fi

echo "==> removing files"
rm -f  /usr/libexec/rpcd/zora.core
rm -f  /usr/libexec/zora-realip
rm -f  /usr/sbin/zora-watch /usr/sbin/zora-daemon /usr/sbin/zora-dnslearn /usr/sbin/zora-autodirect /usr/sbin/zora-update
rm -f  /www/cgi-bin/zora-upload
rm -f  /etc/init.d/zora-watch /etc/init.d/zora-daemon
rm -f  /etc/uci-defaults/30_luci-theme-zora
rm -rf /usr/lib/lua/zora
rm -f  /usr/share/rpcd/acl.d/zora-core.json
rm -f  /usr/share/rpcd/acl.d/luci-theme-zora.json
rm -f  /usr/share/luci/menu.d/luci-theme-zora.json
rm -f  /www/luci-static/resources/menu-zora.js
rm -rf /www/luci-static/zora /www/luci-static/resources/zora /www/luci-static/resources/view/zora
rm -rf /usr/share/ucode/luci/template/themes/zora
rm -f  /usr/share/nftables.d/ruleset-post/90-zora-block.nft
rm -f  /usr/share/nftables.d/ruleset-post/92-zora-limit.nft
rm -f  /etc/honk/inc/zora.dae
rm -f  /etc/sysctl.d/99-zora-ipv6.conf
rm -f  /tmp/zora-* /tmp/zora_*
nft delete table inet zora_block >/dev/null 2>&1 || true
nft delete table inet zora_limit >/dev/null 2>&1 || true
nft delete table inet zora_tag   >/dev/null 2>&1 || true

echo "==> removing state (blocked lists and names)"
rm -rf /etc/zora

echo "==> reloading services"
fw4 reload >/dev/null 2>&1 || true
/etc/init.d/rpcd restart >/dev/null 2>&1 || true

echo "Removed."
