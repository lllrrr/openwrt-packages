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
rm -f  /www/cgi-bin/zora-upload /www/cgi-bin/zora-download
rm -f  /etc/init.d/zorad /etc/init.d/zora-watch /etc/init.d/zora-daemon
rm -f  /etc/rc.d/S*zorad /etc/rc.d/K*zorad
rm -f  /etc/uci-defaults/30_luci-theme-zora
rm -rf /usr/lib/lua/zora
rm -f  /usr/share/rpcd/acl.d/zora-core.json
rm -f  /usr/share/rpcd/acl.d/luci-theme-zora.json
rm -f  /usr/share/luci/menu.d/luci-theme-zora.json
rm -f  /www/zora-panel.html /www/manifest.webmanifest /www/luci-static/resources/menu-zora.js
rm -rf /www/luci-static/zora /www/luci-static/resources/zora /www/luci-static/resources/view/zora
rm -rf /usr/share/ucode/luci/template/themes/zora
rm -f  /usr/share/nftables.d/ruleset-post/90-zora-block.nft
rm -f  /usr/share/nftables.d/ruleset-post/92-zora-limit.nft
rm -f  /etc/honk/inc/zora.dae
rm -f  /etc/sysctl.d/99-zora-ipv6.conf
rm -rf /tmp/zora-* /tmp/zora_* /var/run/zora-*
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
nft delete table inet zora_block >/dev/null 2>&1 || true
nft delete table inet zora_limit >/dev/null 2>&1 || true
nft delete table inet zora_tag   >/dev/null 2>&1 || true
if command -v tc >/dev/null 2>&1; then
	for _p in /sys/class/net/*; do
		_d="${_p#/sys/class/net/}"
		case "$_d" in
			lo|pppoe-*|ppp*|ifb*|dae*|wg*|tun*|tap*|sit*|teql*|honk*|wan*|docker*|veth*) continue ;;
		esac
		if tc qdisc show dev "$_d" 2>/dev/null | grep -q 'qdisc htb 70:.*root'; then
			tc qdisc del dev "$_d" root >/dev/null 2>&1 || true
		fi
		for _prio in 700 701 710 711; do
			tc filter del dev "$_d" parent ffff: prio "$_prio" >/dev/null 2>&1 || true
		done
		if tc qdisc show dev "$_d" 2>/dev/null | grep -q 'qdisc ingress ffff:'; then
			if [ -z "$(tc filter show dev "$_d" ingress 2>/dev/null)" ]; then
				tc qdisc del dev "$_d" ingress >/dev/null 2>&1 || true
			fi
		fi
	done
fi
if [ -d /sys/class/net/ifb-zora-up ] && command -v ip >/dev/null 2>&1; then
	ip link del dev ifb-zora-up >/dev/null 2>&1 || true
fi

echo "==> removing state (blocked lists and names)"
rm -rf /etc/zora

echo "==> reloading services"
/etc/init.d/rpcd restart >/dev/null 2>&1 || true

echo "Removed."
