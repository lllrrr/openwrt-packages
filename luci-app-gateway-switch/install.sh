#!/bin/sh
# luci-app-gateway-switch 一键安装 / 卸载脚本
# 在路由器上执行：sh install.sh install  /  sh install.sh uninstall
# 也可在电脑上用 ssh 传入执行；会自动把仓库 files/ 下的文件映射到系统路径。

set -e
SRC="$(cd "$(dirname "$0")" && pwd)/files"

die() { echo "[ERROR] $*" >&2; exit 1; }

[ -d "$SRC" ] || die "找不到 files/ 目录：$SRC"

install_app() {
	echo "== 安装 luci-app-gateway-switch =="

	mkdir -p /etc/config /etc/init.d /root \
		/usr/lib/lua/luci/controller \
		/usr/lib/lua/luci/model/cbi \
		/usr/lib/lua/luci/view/gateway_switch

	# UCI 配置（如已存在则不覆盖，保留用户设置）
	if [ -f /etc/config/gateway_switch ]; then
		echo "  /etc/config/gateway_switch 已存在，保留（新默认见 files/etc/config/gateway_switch）"
	else
		cp -f "$SRC/etc/config/gateway_switch" /etc/config/gateway_switch
	fi

	cp -f "$SRC/etc/init.d/gateway-switch" /etc/init.d/gateway-switch
	chmod +x /etc/init.d/gateway-switch

	cp -f "$SRC/root/gateway-switch.sh" /root/gateway-switch.sh
	cp -f "$SRC/root/gateway-auto.sh"  /root/gateway-auto.sh
	cp -f "$SRC/root/proxy-tools.sh"  /root/proxy-tools.sh
	chmod +x /root/gateway-switch.sh /root/gateway-auto.sh /root/proxy-tools.sh

	cp -f "$SRC/usr/lib/lua/luci/gateway_switch_status.lua"      /usr/lib/lua/luci/gateway_switch_status.lua
	cp -f "$SRC/usr/lib/lua/luci/controller/gateway_switch.lua"  /usr/lib/lua/luci/controller/gateway_switch.lua
	cp -f "$SRC/usr/lib/lua/luci/model/cbi/gateway_switch.lua"   /usr/lib/lua/luci/model/cbi/gateway_switch.lua
	cp -f "$SRC/usr/lib/lua/luci/view/gateway_switch/status.htm" /usr/lib/lua/luci/view/gateway_switch/status.htm

	# 注册 cron 守护
	/etc/init.d/gateway-switch enable >/dev/null 2>&1 || true
	/etc/init.d/gateway-switch start  >/dev/null 2>&1 || true

	# 让 LuCI 重新加载
	/etc/init.d/uhttpd restart >/dev/null 2>&1 || true

	echo "== 安装完成 =="
	echo "  页面: http://<路由器IP>/cgi-bin/luci/admin/services/gateway_switch"
	echo "  naoki66 等 SPA 主题需退出重新登录才会看到菜单"
	echo "  查看状态: /root/gateway-switch.sh status"
}

uninstall_app() {
	echo "== 卸载 luci-app-gateway-switch =="

	/etc/init.d/gateway-switch disable >/dev/null 2>&1 || true
	/etc/init.d/gateway-switch stop    >/dev/null 2>&1 || true
	crontab -l 2>/dev/null | grep -v '/root/gateway-auto.sh check' | crontab - 2>/dev/null || true

	rm -f /etc/init.d/gateway-switch
	rm -f /root/gateway-switch.sh /root/gateway-auto.sh /root/proxy-tools.sh
	rm -f /usr/lib/lua/luci/gateway_switch_status.lua
	rm -f /usr/lib/lua/luci/controller/gateway_switch.lua
	rm -f /usr/lib/lua/luci/model/cbi/gateway_switch.lua
	rm -f /usr/lib/lua/luci/view/gateway_switch/status.htm
	rm -rf /usr/lib/lua/luci/view/gateway_switch

	# 注意：保留 /etc/config/gateway_switch、日志、备份、状态文件，方便重装恢复
	echo "== 已卸载（配置/日志/备份已保留）=="
}

case "$1" in
	install)   install_app ;;
	uninstall) uninstall_app ;;
	*)
		echo "用法: $0 <install|uninstall>"
		exit 1
		;;
esac
