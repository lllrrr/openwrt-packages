









#!/bin/sh
# PushPlus 推送主守护脚本
. /lib/functions.sh
. /etc/pushplus/pushplus_api.sh

LEASE_FILE="/tmp/dhcp.leases"
CACHE_DIR="/tmp/pushplus"
ONLINE_CACHE="$CACHE_DIR/online.cache"
FIRSTSEEN="$CACHE_DIR/firstseen.cache"
mkdir -p "$CACHE_DIR"
touch "$ONLINE_CACHE" "$FIRSTSEEN"

mac_norm() { echo "$1" | tr 'A-Z' 'a-z' | tr -d '[:space:]'; }

# 取 MAC 对应别名；命中输出别名并返回 0，否则返回 1
get_alias() {
	local mac="$1" sec m a
	m=$(mac_norm "$mac")
	for sec in $(uci -q show pushplus 2>/dev/null | grep -oE '@macalias\[[0-9]+\]' | sort -u); do
		a=$(uci -q get "pushplus.$sec.mac" 2>/dev/null)
		[ -z "$a" ] && continue
		[ "$(mac_norm "$a")" = "$m" ] || continue
		uci -q get "pushplus.$sec.alias" 2>/dev/null
		return 0
	done
	return 1
}

# 记录/读取设备首次上线时间（epoch）
first_seen() {
	local mac="$1" now="$2" line stored
	line=$(grep -i "^$mac=" "$FIRSTSEEN" 2>/dev/null)
	if [ -z "$line" ]; then
		echo "$mac=$now" >> "$FIRSTSEEN"
		echo "$now"
	else
		stored=${line#*=}
		echo "${stored:-$now}"
	fi
}

fmt_duration() {
	local s="$1" d h m
	[ "$s" -lt 0 ] && s=0
	d=$((s/86400)); h=$(((s%86400)/3600)); m=$(((s%3600)/60))
	if [ "$d" -gt 0 ]; then echo "${d}天${h}时${m}分"
	elif [ "$h" -gt 0 ]; then echo "${h}时${m}分"
	else echo "${m}分"; fi
}

get_router_ip() {
	ip -4 addr show br-lan 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -n1
}

# 采集在线设备，输出 TSV：名称 别名 MAC IP 接口 秒数 时长文本
collect_devices() {
	local now nip nmac niface state expiry ip name alias fs sec
	now=$(date +%s)
	ip neigh show 2>/dev/null | while read nip _ nmac _ niface state; do
		case "$state" in
			REACHABLE|STALE|DELAY) ;;
			*) continue ;;
		esac
		[ -z "$nmac" ] && continue
		set -- $(awk -v m="$(mac_norm "$nmac")" 'tolower($2)==m{print $1,$3,$4; exit}' "$LEASE_FILE" 2>/dev/null)
		expiry=$1; ip=$2; name=$3
		[ -z "$ip" ] && ip="$nip"
		[ -z "$name" ] && name="未知设备"
		alias=$(get_alias "$nmac")
		if [ -n "$alias" ]; then name="$alias"; fi
		fs=$(first_seen "$(mac_norm "$nmac")" "$now")
		sec=$((now - fs)); [ "$sec" -lt 0 ] && sec=0
		[ -z "$niface" ] && niface="lan"
		printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "${alias:-}" "$nmac" "$ip" "$niface" "$sec" "$(fmt_duration "$sec")"
	done
}

# 定时推送：路由器 IP + 在线设备清单
cron_push() {
	local router_ip dev_count dev_list rows
	router_ip=$(get_router_ip)
	dev_list=$(collect_devices)
	dev_count=$(echo "$dev_list" | grep -c .)
	rows=$(echo "$dev_list" | while IFS='	' read name alias mac ip iface sec dur; do
		[ -z "$mac" ] && continue
		printf '<tr><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td></tr>' \
			"$name" "$mac" "$ip" "$iface" "$dur"
	done)
	[ -z "$rows" ] && rows='<tr><td colspan="5">暂无在线设备</td></tr>'

	local msg="<h3>路由器定时推送</h3>
<p>路由器 IP：${router_ip:-未知}<br>在线设备总数：${dev_count} 台</p>
<table border=\"1\" cellspacing=\"0\" cellpadding=\"6\" style=\"border-collapse:collapse\">
<thead><tr><th>设备名称</th><th>MAC</th><th>IP</th><th>接口</th><th>在线时间</th></tr></thead>
<tbody>${rows}</tbody></table>"

	send_pushplus "【定时推送】路由器在线状态" "$msg"
}

# 上下线检测：对比新旧 MAC 集合
scan_devices() {
	local old new
	old=$(cat "$ONLINE_CACHE" 2>/dev/null)
	new=$(collect_devices)
	echo "$new" > "$ONLINE_CACHE"

	# 上线
	echo "$new" | while IFS='	' read name alias mac ip iface sec dur; do
		[ -z "$mac" ] && continue
		if ! echo "$old" | grep -qi "^[^	]*	[^	]*	$mac	"; then
			send_pushplus "✅ 设备上线提醒" \
				"<h3>设备上线</h3>设备名：${name}<br>MAC：${mac}<br>IP：${ip}<br>接口：${iface}"
		fi
	done

	# 下线
	echo "$old" | while IFS='	' read name alias mac ip iface sec dur; do
		[ -z "$mac" ] && continue
		if ! echo "$new" | grep -qi "^[^	]*	[^	]*	$mac	"; then
			send_pushplus "❌ 设备下线提醒" \
				"<h3>设备下线</h3>设备名：${name}<br>MAC：${mac}<br>IP：${ip}"
			grep -v -i "^$(mac_norm "$mac")=" "$FIRSTSEEN" > "$FIRSTSEEN.tmp" 2>/dev/null \
				&& mv "$FIRSTSEEN.tmp" "$FIRSTSEEN"
		fi
	done
}

# 日志监听：Web / SSH 登录
watch_login() {
	logread -f 2>/dev/null | while read log; do
		case "$log" in
			*"luci:"*"login"*|*"luci-login"*)
				user=$(echo "$log" | grep -oE 'user [^ ]+' | cut -d' ' -f2)
				srcip=$(echo "$log" | grep -oE 'from [^ ]+' | cut -d' ' -f2)
				[ -z "$user" ] && user="-"
				[ -z "$srcip" ] && srcip="-"
				send_pushplus "🔐 Web 后台登录" \
					"<h3>Web 登录提醒</h3>用户：${user}<br>来源 IP：${srcip}<br>日志：${log}"
			;;
			*"sshd:"*"Accepted password"*|*"sshd:"*"Accepted publickey"*)
				user=$(echo "$log" | grep -oE 'for [^ ]+' | cut -d' ' -f2)
				srcip=$(echo "$log" | grep -oE 'from [^ ]+' | cut -d' ' -f2)
				[ -z "$user" ] && user="-"
				[ -z "$srcip" ] && srcip="-"
				send_pushplus "🔐 SSH 登录" \
					"<h3>SSH 登录提醒</h3>用户：${user}<br>来源 IP：${srcip}<br>日志：${log}"
			;;
		esac
	done
}

# Web 页面取数入口：/etc/pushplus/pushplus.sh devices
case "$1" in
	devices) collect_devices; exit 0 ;;
esac

config_load pushplus
config_get enable pushplus enable 0
[ "$enable" = "1" ] || exit 0
config_get cron_interval pushplus cron_interval 0
config_get notify_online pushplus notify_online 1
config_get notify_offline pushplus notify_offline 1
config_get notify_login pushplus notify_login 1

[ "$notify_login" = "1" ] && watch_login &

if [ "$notify_online" = "1" ] || [ "$notify_offline" = "1" ]; then
	while true; do
		scan_devices
		sleep 30
	done &
fi

case "$cron_interval" in
	''|*[!0-9]*) ;;
	*)
		if [ "$cron_interval" -gt 0 ]; then
			sec=$((cron_interval * 3600))
			while true; do
				cron_push
				sleep "$sec"
			done &
		fi
		;;
esac

wait
