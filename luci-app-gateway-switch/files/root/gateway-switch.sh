#!/bin/sh
# 一键切换科学上网出口：主路由(本机代理工具) <-> x86 旁路由
# 用法: /root/gateway-switch.sh <on|off|status|rollback>
# 配置来源：/etc/config/gateway_switch
# 代理工具：由 /root/proxy-tools.sh 自动探测并统一管控（只管主路由）

CFG=gateway_switch
GW=$(uci -q get $CFG.main.gateway 2>/dev/null)
[ -z "$GW" ] && GW=192.168.5.2
STATE=/root/.gateway-mode
LOG=/root/gateway-switch.log
BAKDIR=/root/gateway-switch-backups
TOOLS=/root/proxy-tools.sh
TOOLSTATE=/root/.proxy-tools-state

log() { echo "[$(date '+%m-%d %H:%M:%S')] $*" >> "$LOG"; echo "$*"; }
get_mode() { [ -f "$STATE" ] && echo "bypass" || echo "main"; }

case "$1" in
status)
	echo "=== 网关切换状态 ==="
	echo "当前模式: $(get_mode)"
	echo "旁路由地址: $GW"
	echo "旁路由在线: $(ping -c1 -W1 $GW >/dev/null 2>&1 && echo 在线 || echo 离线)"
	echo "本机代理工具:"
	[ -x "$TOOLS" ] && "$TOOLS" list | while IFS='|' read -r key name init en run; do
		printf '  %-14s enable=%s running=%s\n' "$name" "$en" "$run"
	done
	echo "DHCP 下发 option:"
	uci show dhcp.lan | grep -i dhcp_option || echo "  (无覆盖, 网关=主路由)"
	echo "最近日志:"
	tail -8 "$LOG" 2>/dev/null || echo "  (无日志)"
	;;

on)
	if [ "$(get_mode)" = "bypass" ]; then
		log "已经处于旁路由模式，无需重复切换"
		exit 0
	fi
	mkdir -p "$BAKDIR"
	TS=$(date +%Y%m%d-%H%M%S)
	uci export dhcp > "$BAKDIR/dhcp.before-gateway-$TS"
	log "备份完成 -> $BAKDIR/dhcp.before-gateway-$TS  [切旁路由]"

	# 停用主路由全部代理工具，并记录原 enable 状态供切回时恢复
	if [ -x "$TOOLS" ]; then
		"$TOOLS" stop-all "$TOOLSTATE"
	else
		log "未找到 $TOOLS，跳过工具停用"
	fi

	log "DHCP 下发网关/DNS -> $GW"
	uci -q delete dhcp.lan.dhcp_option
	uci add_list dhcp.lan.dhcp_option="3,$GW"
	uci add_list dhcp.lan.dhcp_option="6,$GW"
	uci commit dhcp
	/etc/init.d/dnsmasq restart >/dev/null 2>&1

	echo "bypass" > "$STATE"
	log "切换完成: [旁路由模式]。客户端需重连WiFi或待租约到期后生效。"
	;;

off)
	if [ "$(get_mode)" = "main" ]; then
		log "已经处于主路由模式，无需重复切换"
		exit 0
	fi
	mkdir -p "$BAKDIR"
	TS=$(date +%Y%m%d-%H%M%S)
	uci export dhcp > "$BAKDIR/dhcp.before-main-$TS"
	log "备份完成 -> $BAKDIR/dhcp.before-main-$TS  [切回主路由]"

	log "清除 DHCP 旁路由下发"
	uci -q delete dhcp.lan.dhcp_option
	uci commit dhcp
	/etc/init.d/dnsmasq restart >/dev/null 2>&1

	# 恢复主路由代理工具到切换前的启用状态
	if [ -x "$TOOLS" ]; then
		"$TOOLS" restore-all "$TOOLSTATE"
	else
		log "未找到 $TOOLS，跳过工具恢复"
	fi

	rm -f "$STATE"
	log "切换完成: [主路由模式]。客户端需重连WiFi或待租约到期后生效。"
	;;

rollback)
	latest_dhcp=$(ls -t "$BAKDIR"/dhcp.before-* 2>/dev/null | head -1)
	[ -z "$latest_dhcp" ] && { log "没有找到备份，无法回滚"; exit 1; }
	log "回滚 DHCP <- $latest_dhcp"
	uci restore dhcp "$latest_dhcp" 2>/dev/null || { uci -q delete dhcp.lan.dhcp_option; }
	uci commit dhcp
	/etc/init.d/dnsmasq restart >/dev/null 2>&1
	# 回滚也恢复代理工具
	[ -x "$TOOLS" ] && "$TOOLS" restore-all "$TOOLSTATE"
	rm -f "$STATE"
	log "回滚完成，已回到主路由模式"
	;;

*)
	echo "用法: $0 <on|off|status|rollback>"
	exit 1
	;;
esac
