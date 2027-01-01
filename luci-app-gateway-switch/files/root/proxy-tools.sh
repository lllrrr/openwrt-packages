#!/bin/sh
# 主路由代理工具适配层（只管主路由自己装的工具；旁路由是它自己的事情，不碰）
# 自动探测本机已安装的科学上网工具，提供统一 status / probe / start / stop / stop-all / restore-all
# 用法:
#   proxy-tools.sh probe                     列出本机工具: key|init|name
#   proxy-tools.sh status <type> [init]      输出 1=运行中 0=停止
#   proxy-tools.sh start  <type> [init]      启用并启动
#   proxy-tools.sh stop   <type> [init]      停用并关闭
#   proxy-tools.sh list                      人类可读清单(含 enable/running)
#   proxy-tools.sh stop-all [bak]            记录各工具 enable 状态到 bak 后全部停用
#   proxy-tools.sh restore-all [bak]         按 bak 恢复 enable 状态并启动

LOG=/root/gateway-switch.log
log() { echo "[$(date '+%m-%d %H:%M:%S')] $*" >> "$LOG" 2>/dev/null; echo "$*"; }

# 返回某工具的 UCI enable 路径（用于读写启用状态）；无 UCI 的返回空
enable_path() {
	case "$1" in
		openclash|mihomo) echo "openclash.config.enable" ;;
		passwall2)        echo "passwall2.@global[0].enabled" ;;
		passwall)         echo "passwall.@global[0].enabled" ;;
		homeproxy)        echo "homeproxy.config.disabled|1" ;;  # 反向字段: disabled=1 表示停用
		shadowssr|ssrplus) echo "" ;;
		xray)             echo "" ;;
		v2ray)            echo "" ;;
		singbox)          echo "" ;;
		dae)              echo "" ;;
		*)                echo "" ;;
	esac
}

# 取工具 enable 值(1/0)：优先 UCI 字段，否则用 /etc/init.d enabled
get_enable() {
	type=$1; init=${2:-$1}
	spec=$(enable_path "$type")
	if [ -n "$spec" ]; then
		path=${spec%%|*}; invert=${spec#*|}
		v=$(uci -q get "$path" 2>/dev/null)
		[ -z "$v" ] && v=0
		if [ "$invert" = "1" ]; then
			# disabled 字段：1 表示停用 -> enable=0
			[ "$v" = "1" ] && echo 0 || echo 1
		else
			echo "$v"
		fi
	else
		/etc/init.d/"$init" enabled >/dev/null 2>&1 && echo 1 || echo 0
	fi
}

# 生成某工具某操作的命令字符串
tool_cmd() {
	type=$1; op=$2; init=${3:-$1}
	spec=$(enable_path "$type")
	path=${spec%%|*}; invert=${spec#*|}
	case "$type" in
		openclash|mihomo)
			case $op in
				status) echo "/etc/init.d/$init status >/dev/null 2>&1 && echo 1 || (pgrep -f 'clash|mihomo' >/dev/null && echo 1 || echo 0)" ;;
				on)     [ -n "$path" ] && echo "uci set $path=1; uci commit ${path%%.*}; /etc/init.d/$init start >/dev/null 2>&1" || echo "/etc/init.d/$init enable; /etc/init.d/$init start >/dev/null 2>&1" ;;
				off)    [ -n "$path" ] && echo "uci set $path=0; uci commit ${path%%.*}; /etc/init.d/$init stop >/dev/null 2>&1" || echo "/etc/init.d/$init stop >/dev/null 2>&1; /etc/init.d/$init disable" ;;
			esac ;;
		homeproxy)
			case $op in
				status) echo "pgrep -f 'sing-box|homeproxy' >/dev/null && echo 1 || echo 0" ;;
				on)     echo "uci -q delete homeproxy.config.disabled; uci commit homeproxy; /etc/init.d/$init start >/dev/null 2>&1" ;;
				off)    echo "uci set homeproxy.config.disabled=1; uci commit homeproxy; /etc/init.d/$init stop >/dev/null 2>&1" ;;
			esac ;;
		passwall|passwall2)
			case $op in
				status) echo "pgrep -f 'passwall|sing-box|xray|v2ray' >/dev/null && echo 1 || echo 0" ;;
				on)     [ -n "$path" ] && echo "uci set $path=1; uci commit ${path%%.*}; /etc/init.d/$init start >/dev/null 2>&1" || echo "/etc/init.d/$init start >/dev/null 2>&1" ;;
				off)    [ -n "$path" ] && echo "uci set $path=0; uci commit ${path%%.*}; /etc/init.d/$init stop >/dev/null 2>&1" || echo "/etc/init.d/$init stop >/dev/null 2>&1" ;;
			esac ;;
		*)
			case $op in
				status) echo "/etc/init.d/$init status >/dev/null 2>&1 && echo 1 || echo 0" ;;
				on)     echo "/etc/init.d/$init enable >/dev/null 2>&1; /etc/init.d/$init start >/dev/null 2>&1" ;;
				off)    echo "/etc/init.d/$init stop >/dev/null 2>&1; /etc/init.d/$init disable >/dev/null 2>&1" ;;
			esac ;;
	esac
}

# 探测本机已安装的工具，输出: key|init|name
do_probe() {
	for t in openclash passwall2 passwall homeproxy shadowssr ssrplus xray v2ray singbox dae mihomo; do
		init=$t
		case $t in
			shadowssr) [ -x /etc/init.d/shadowsocksr ] && init=shadowsocksr ;;
			singbox)   [ -x /etc/init.d/sing-box ] && init=sing-box ;;
		esac
		[ -x /etc/init.d/"$init" ] || continue
		case $t in
			openclash)  name="OpenClash" ;;
			passwall2)  name="PassWall2" ;;
			passwall)   name="PassWall" ;;
			homeproxy)  name="HomeProxy" ;;
			shadowssr)  name="ShadowSocksR" ;;
			ssrplus)    name="SSR Plus" ;;
			xray)       name="Xray" ;;
			v2ray)      name="V2Ray" ;;
			singbox)    name="sing-box" ;;
			dae)        name="dae" ;;
			mihomo)     name="Mihomo" ;;
			*)          name="$t" ;;
		esac
		printf '%s|%s|%s\n' "$t" "$init" "$name"
	done | sort -u
}

do_list() {
	do_probe | while IFS='|' read -r key init name; do
		en=$(get_enable "$key" "$init")
		run=$(eval "$(tool_cmd "$key" status "$init")" 2>/dev/null | tr -d '\r' | grep -oE '[01]' | head -1)
		[ -z "$run" ] && run=0
		printf '%s|%s|%s|%s|%s\n' "$key" "$name" "$init" "$en" "$run"
	done
}

do_status_human() {
	echo "=== 本机代理工具探测 ==="
	n=0
	do_list | while IFS='|' read -r key name init en run; do
		n=$((n+1))
		printf '  %-12s %-14s enable=%s running=%s\n' "$key" "$name" "$en" "$run"
	done
	[ "$(do_probe | wc -l)" -eq 0 ] && echo "  (未探测到已安装的代理工具)"
}

# 停用全部，保存原 enable 状态
do_stop_all() {
	bak=${1:-/root/.proxy-tools-state}
	: > "$bak"
	do_probe | while IFS='|' read -r key init name; do
		en=$(get_enable "$key" "$init")
		echo "$key|$init|$en" >> "$bak"
		if [ "$en" = "1" ]; then log "停用主路由代理工具: $name ($key)"; fi
		eval "$(tool_cmd "$key" off "$init")" >/dev/null 2>&1
	done
	log "主路由代理工具已全部停用，原状态保存到 $bak"
}

# 恢复全部
do_restore_all() {
	bak=${1:-/root/.proxy-tools-state}
	[ ! -f "$bak" ] && { log "无工具状态备份 $bak，跳过恢复"; return; }
	while IFS='|' read -r key init en; do
		[ -z "$key" ] && continue
		[ ! -x /etc/init.d/"$init" ] && continue
		if [ "$en" = "1" ]; then
			eval "$(tool_cmd "$key" on "$init")" >/dev/null 2>&1
			log "恢复主路由代理工具: $key (enable=1, 已启动)"
		else
			eval "$(tool_cmd "$key" off "$init")" >/dev/null 2>&1
		fi
	done < "$bak"
	log "主路由代理工具状态已按 $bak 恢复"
}

case "$1" in
	probe)       do_probe ;;
	list)        do_list ;;
	status)      eval "$(tool_cmd "$2" status "$3")" 2>/dev/null | tr -d '\r' | grep -oE '[01]' | head -1 ;;
	start)       eval "$(tool_cmd "$2" on "$3")" >/dev/null 2>&1; echo ok ;;
	stop)        eval "$(tool_cmd "$2" off "$3")" >/dev/null 2>&1; echo ok ;;
	stop-all)    do_stop_all "$2" ;;
	restore-all) do_restore_all "$2" ;;
	*)           echo "usage: $0 <probe|list|status|start|stop|stop-all|restore-all> [type] [init]" >&2; exit 1 ;;
esac
