#!/bin/sh
# =============================================================================
#  luci-app-wrtmimi 一键卸载
#
#    wget -qO- https://fastly.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@latest/uninstall.sh | sh
#
#  直接卸载插件与全部运行文件：内核、配置、订阅、计划任务、nft 表、缓存。
#  依赖包（kmod-* / nftables）保留。
# =============================================================================

set -u

[ "$(id -u)" = 0 ] || { echo "需要 root 权限运行"; exit 1; }

# 1. 停止服务与内核进程
[ -x /etc/init.d/wrtmimi ] && {
	/etc/init.d/wrtmimi stop </dev/null >/dev/null 2>&1
	/etc/init.d/wrtmimi disable </dev/null >/dev/null 2>&1
}
ubus call service delete '{"name":"wrtmimi"}' >/dev/null 2>&1

for _p in /proc/[0-9]*; do
	_exe=$(readlink "$_p/exe" 2>/dev/null) || continue
	case "$_exe" in
	/usr/libexec/wrtmimi/*) kill -9 "${_p#/proc/}" 2>/dev/null ;;
	esac
done

# 2. 恢复 dnsmasq 上游，清理 nft 表与计划任务
[ -x /usr/libexec/wrtmimi/dns-upstream.sh ] &&
	/usr/libexec/wrtmimi/dns-upstream.sh restore </dev/null >/dev/null 2>&1
command -v nft >/dev/null 2>&1 && nft delete table inet wrtmimi_tun >/dev/null 2>&1
[ -f /etc/crontabs/root ] && sed -i '/# wrtmimi-auto-/d' /etc/crontabs/root 2>/dev/null

# 3. 卸载软件包（先删翻译包，再删主包）
if command -v apk >/dev/null 2>&1; then
	for _pkg in luci-i18n-wrtmimi-zh-cn luci-app-wrtmimi; do
		apk del "$_pkg" </dev/null >/dev/null 2>&1
	done
fi
if command -v opkg >/dev/null 2>&1; then
	for _pkg in luci-i18n-wrtmimi-zh-cn luci-app-wrtmimi; do
		opkg remove "$_pkg" --force-depends </dev/null >/dev/null 2>&1
	done
fi

# 4. 删除运行文件与残留
rm -rf /usr/libexec/wrtmimi /etc/wrtmimi /etc/config/wrtmimi \
	/www/luci-static/resources/view/wrtmimi /www/luci-static/resources/wrtmimi.css \
	/tmp/log/mihomo.log /tmp/.mihomo.log.tail \
	/tmp/luci-indexcache /tmp/luci-modulecache

# 全盘兜底：清掉任何名字含 wrtmimi 的残留（保留安装包 *.apk）
find / \( -path /proc -o -path /sys -o -path /dev -o -path /overlay \
	-o -path /mnt -o -path /media \) -prune \
	-o -iname '*wrtmimi*' -print 2>/dev/null | while IFS= read -r _f; do
	[ "$_f" = "$0" ] && continue
	case "$_f" in *.apk|*.ipk) continue ;; esac
	rm -rf "$_f" 2>/dev/null
done

# 5. 刷新服务
/etc/init.d/rpcd reload </dev/null >/dev/null 2>&1
/etc/init.d/cron reload </dev/null >/dev/null 2>&1

echo "卸载完成，请强制刷新浏览器（Ctrl+F5）或重启路由器。"
