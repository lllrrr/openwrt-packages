#!/bin/sh
# Removes zora-core and luci-theme-zora files and state.

[ "$(id -u)" = "0" ] || { echo "error: must run as root"; exit 1; }

echo "==> stopping services"
if [ -x /etc/init.d/zorad ]; then
	/etc/init.d/zorad stop    >/dev/null 2>&1 || true
	/etc/init.d/zorad disable >/dev/null 2>&1 || true
	_w=0
	while [ "$_w" -lt 15 ] && pidof zorad >/dev/null 2>&1; do
		sleep 0.2 2>/dev/null || sleep 1
		_w=$((_w + 1))
	done
fi
/etc/init.d/zora-watch stop     >/dev/null 2>&1 || true
/etc/init.d/zora-watch disable  >/dev/null 2>&1 || true
/etc/init.d/zora-daemon stop    >/dev/null 2>&1 || true
/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
killall zora-dnslearn >/dev/null 2>&1 || true
for _p in /proc/[0-9]*; do
	[ -r "$_p/cmdline" ] || continue
	_pid="${_p#/proc/}"
	[ "$_pid" = "$$" ] && continue
	_cmd=$(tr '\0' ' ' < "$_p/cmdline" 2>/dev/null || true)
	case "$_cmd" in
		*"/usr/sbin/zora-dnslearn"*)
			kill "$_pid" >/dev/null 2>&1 || true
			;;
	esac
done

echo "==> cleaning dnsmasq UCI hooks"
if command -v uci >/dev/null 2>&1; then
	_sf=$(uci -q get dhcp.@dnsmasq[0].serversfile 2>/dev/null || true)
	case "$_sf" in
		/etc/zora/*)
			uci -q delete dhcp.@dnsmasq[0].serversfile || true
			;;
	esac
	uci -q del_list dhcp.@dnsmasq[0].addnhosts='/etc/zora/domainblock.hosts' 2>/dev/null || true
	uci -q commit dhcp || true
fi
killall -HUP dnsmasq 2>/dev/null || true

echo "==> restoring LuCI theme & dispatcher"
if command -v uci >/dev/null 2>&1; then
	if [ "$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/zora" ]; then
		uci -q set luci.main.mediaurlbase='/luci-static/bootstrap'
	fi
	uci -q delete luci.themes.Zora || true
	uci -q commit luci || true
fi
if [ -f /usr/share/ucode/luci/dispatcher.uc.zora-orig ] && [ ! -L /usr/share/ucode/luci/dispatcher.uc.zora-orig ]; then
	if [ -f /usr/share/ucode/luci/dispatcher.uc ] && ! grep -qF 'zora-realip: real client address' /usr/share/ucode/luci/dispatcher.uc 2>/dev/null; then
		rm -f /usr/share/ucode/luci/dispatcher.uc.zora-orig
	else
		mv /usr/share/ucode/luci/dispatcher.uc.zora-orig /usr/share/ucode/luci/dispatcher.uc
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi
fi

echo "==> removing files"
rm -f  /usr/libexec/rpcd/zora.core
rm -f  /usr/libexec/zora-realip
rm -f  /usr/sbin/zorad /usr/sbin/zora-watch /usr/sbin/zora-daemon /usr/sbin/zora-dnslearn /usr/sbin/zora-autodirect /usr/sbin/zora-update
rm -f  /www/cgi-bin/zora-upload
rm -f  /etc/init.d/zorad /etc/init.d/zora-watch /etc/init.d/zora-daemon
rm -f  /etc/rc.d/S*zorad /etc/rc.d/K*zorad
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
rm -rf /tmp/zora-v4-wal /tmp/zora-presence* /tmp/zora-traffic* /tmp/zora-honk* \
	/tmp/zora-dns* /tmp/zora-flow* /tmp/zora-login* /tmp/zora-events* \
	/tmp/zora-timeslice* /tmp/zora-update* /tmp/zora-bing* /tmp/zora-custom-wp* \
	/tmp/zora-proxy* /tmp/zora-wan* /tmp/zora-devapps* /var/run/zora-*
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
nft delete table inet zora_block >/dev/null 2>&1 || true
nft delete table inet zora_limit >/dev/null 2>&1 || true
nft delete table inet zora_tag   >/dev/null 2>&1 || true

echo "==> removing state (blocked lists and names)"
rm -rf /etc/zora

echo "==> reloading services"
/etc/init.d/rpcd restart >/dev/null 2>&1 || true

echo "Removed."
