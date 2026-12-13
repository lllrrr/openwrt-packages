#!/bin/sh
#
# firewall.sh —— 给 VNT2 虚拟网卡建立防火墙区域并放行转发（OpenWrt）
#
#   作用：把 VNT2 的虚拟网卡放进一个独立的防火墙区域，并放行它与局域网
#         之间的转发，让虚拟网络里的其它节点能访问本路由器的 LAN 子网。
#
#   为什么原来访问不了子网：
#       OpenWrt 是"按区域放行转发"的。虚拟网卡不属于任何区域时，从隧道
#       进来的流量命中不到任何来源区域的转发链，会被默认策略丢掉，表现
#       出来的就是"对端在线、能 ping 通虚拟 IP，却访问不了本机 LAN 里的
#       设备"。上游的第三方插件同样是靠建这个区域加转发规则来打通的。
#
#   设备名怎么填（最容易错的一步）：
#       区域设备选择器里的通配要写成【前缀+】，例如 list device 'vnt+'
#       匹配所有以 vnt 开头的接口。fw4 用 /^([^+]*)(\+)?$/ 判定通配，命中
#       后把「前缀+」转成 nftables 的「前缀*」；若写成 'vnt*'，它会被当成
#       一个具体的设备名，一个接口也匹配不上。iptables（fw3）同样用「前缀+」，
#       所以这一套写法在新老固件上通用。
#
#       但真正坑人的不是符号，而是网卡名本身：vnt 的默认网卡名是 vnt-tun，
#       而有的部署（含自带网页后台的 vnt2_web）实际建出来的是内核默认名
#       tun0 / tap0 —— 名字里根本没有 vnt 这三个字母，此时 'vnt+' 谁也匹配
#       不到，区域里是空的，放行等于没做。所以默认取 'vnt+ tun+ tap+' 三个
#       前缀，并另把当前实际存在的虚拟网卡逐个按名字也加进去，双保险。
#
#   区域名独立命名，不与其它组网插件互相覆盖：
#       上游第三方插件 luci-app-vnt2 用 vnt2_vnt，luci-app-vnt 用 VNT
#
#   用法（由 /etc/init.d/vnt2 与 LuCI 页面调用）：
#     firewall.sh apply    建立 / 更新区域与转发规则，并重载防火墙
#     firewall.sh clear    删除本插件建立的全部区域与规则，并重载防火墙
#     firewall.sh status   打印当前状态（SSH 排查用，页面自己读 UCI 显示）
#
set -u

ZONE_NAME="VNT2"          # 防火墙区域名
ZONE_SID="vnt2webzone"    # /etc/config/firewall 里的 section id
IFACE_NAME="VNT2"         # 老固件（fw3）下用来挂进区域的 network 接口名

# 默认的设备选择器：三个前缀一起取，把 vnt 命名与内核默认命名都覆盖到
DEFAULT_DEVICE="vnt+ tun+ tap+"

# 转发规则定义：UCI 选项名|section id|源区域|目标区域
FW_DEFS="fw_vnt_to_lan|vnt2webfwd_vnt_to_lan|${ZONE_NAME}|lan
fw_lan_to_vnt|vnt2webfwd_lan_to_vnt|lan|${ZONE_NAME}
fw_vnt_to_wan|vnt2webfwd_vnt_to_wan|${ZONE_NAME}|wan
fw_wan_to_vnt|vnt2webfwd_wan_to_vnt|wan|${ZONE_NAME}"

uciget() { uci -q get "$1" 2>/dev/null; }

# 各开关在配置里缺项时使用的默认值
#   （与上游第三方插件 luci-app-vnt2 的默认一致：VNT->LAN、LAN->VNT 开）
default_of() {
	case "$1" in
		fw_manage)     echo 1 ;;
		fw_vnt_to_lan) echo 1 ;;
		fw_lan_to_vnt) echo 1 ;;
		fw_vnt_to_wan) echo 0 ;;
		fw_wan_to_vnt) echo 0 ;;
		*) echo 0 ;;
	esac
}

# 读开关：配置缺项时退回默认值
sw() {
	local v
	v="$(uciget "vnt2.main.$1")"
	[ -z "$v" ] && v="$(default_of "$1")"
	echo "$v"
}

# 区域要绑定的设备选择器：页面上可以改，默认 vnt+ / tun+ / tap+ 三个前缀
device_patterns() {
	local v
	v="$(uciget vnt2.main.fw_device)"
	[ -z "$v" ] && v="$DEFAULT_DEVICE"
	echo "$v"
}

# 当前实际存在的虚拟网卡，逐个按名字列出，作为通配之外的兜底。
#   判据两条：
#     1) 名字以 vnt 开头 —— vnt 默认网卡名 vnt-tun 属这一类；
#     2) /sys/class/net/<if>/tun_flags 存在 —— 这是 tun/tap 驱动特有的
#        属性，凡 tun / tap 接口（含内核默认名 tun0、tap0）都命中，
#        而 bridge / eth / vlan / WireGuard 都没有，不会误纳。
#   只认这两类，不去碰其它接口，免得把不相干的网卡拉进这个区域；
#   一个都测不到时（还没在网页后台建节点）返回空。
detect_vnt_devices() {
	local p
	{
		for p in /sys/class/net/vnt*; do
			[ -d "$p" ] || continue
			printf '%s\n' "${p##*/}"
		done
		for p in /sys/class/net/*; do
			[ -e "$p/tun_flags" ] || continue
			printf '%s\n' "${p##*/}"
		done
	} | sort -u
}

# 是不是 fw4（22.03 起的默认防火墙）
have_fw4() {
	command -v fw4 >/dev/null 2>&1
}

reload_fw() {
	if [ -x /etc/init.d/firewall ]; then
		/etc/init.d/firewall reload >/dev/null 2>&1
	elif command -v fw4 >/dev/null 2>&1; then
		fw4 reload >/dev/null 2>&1
	fi
	return 0
}

apply() {
	local patterns devs d net_dirty first v

	# 总开关关闭时，把已有规则清掉
	if [ "$(sw fw_manage)" = "0" ]; then
		clear
		return 0
	fi

	patterns="$(device_patterns)"
	devs="$(detect_vnt_devices)"
	net_dirty=0

	# 1) 防火墙区域：放行本区域的进 / 出 / 转发，开地址伪装与 MSS 钳制
	uci -q delete "firewall.$ZONE_SID"
	uci set "firewall.$ZONE_SID=zone"
	uci set "firewall.$ZONE_SID.name=$ZONE_NAME"
	uci set "firewall.$ZONE_SID.input=ACCEPT"
	uci set "firewall.$ZONE_SID.output=ACCEPT"
	uci set "firewall.$ZONE_SID.forward=ACCEPT"
	uci set "firewall.$ZONE_SID.masq=1"
	uci set "firewall.$ZONE_SID.mtu_fix=1"

	# 2) 绑定虚拟网卡。set -f 关掉本脚本自己的通配展开，
	#    让「前缀+」这类选择器原样写进 UCI 交给防火墙去匹配。
	set -f
	for d in $patterns; do
		[ -n "$d" ] && uci add_list "firewall.$ZONE_SID.device=$d"
	done
	# 再把实测存在的具体网卡名补进去（与上面的模式重复则跳过）
	for d in $devs; do
		case " $patterns " in *" $d "*) continue ;; esac
		uci add_list "firewall.$ZONE_SID.device=$d"
	done
	set +f

	# 3) 老固件（fw3 / iptables）的区域不认设备通配时，改用一个绑定具体网卡的
	#    网络接口把它挂进区域；fw4 不需要，所以也不去动网络配置。
	if ! have_fw4; then
		first="$(printf '%s\n' "$devs" | head -n1)"
		uci -q delete "network.$IFACE_NAME"
		if [ -n "$first" ]; then
			uci set "network.$IFACE_NAME=interface"
			uci set "network.$IFACE_NAME.proto=none"
			uci set "network.$IFACE_NAME.device=$first"
			uci add_list "firewall.$ZONE_SID.network=$IFACE_NAME"
			net_dirty=1
		fi
	fi

	# 4) 与 lan / wan 的转发规则
	printf '%s\n' "$FW_DEFS" | while IFS='|' read -r key sid src dest; do
		[ -n "$key" ] || continue
		uci -q delete "firewall.$sid"
		v="$(sw "$key")"
		[ "$v" = "1" ] || continue
		uci set "firewall.$sid=forwarding"
		uci set "firewall.$sid.src=$src"
		uci set "firewall.$sid.dest=$dest"
	done

	# 5) 打开内核 IPv4 转发
	sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1

	uci commit firewall >/dev/null 2>&1
	if [ "$net_dirty" = "1" ]; then
		uci commit network >/dev/null 2>&1
		[ -x /etc/init.d/network ] && /etc/init.d/network reload >/dev/null 2>&1
	fi
	reload_fw

	if [ -n "$devs" ]; then
		echo "已应用：区域 $ZONE_NAME，设备 $patterns $devs"
	else
		echo "已应用：区域 $ZONE_NAME，设备 $patterns"
	fi
}

clear() {
	local sid

	uci -q delete "firewall.$ZONE_SID"
	printf '%s\n' "$FW_DEFS" | while IFS='|' read -r key sid _ _; do
		[ -n "$sid" ] && uci -q delete "firewall.$sid"
	done
	uci -q delete "network.$IFACE_NAME"

	uci commit firewall >/dev/null 2>&1
	uci commit network >/dev/null 2>&1
	[ -x /etc/init.d/network ] && /etc/init.d/network reload >/dev/null 2>&1
	reload_fw

	echo "已清除"
}

status() {
	local v d

	echo "设备选择器：$(device_patterns)"

	d="$(detect_vnt_devices | tr '\n' ' ')"
	if [ -n "${d% }" ]; then
		echo "已存在的虚拟网卡：${d% }"
	else
		echo "已存在的虚拟网卡：无（先在网页后台建好配置并启动，网卡才会出现）"
	fi

	if [ -n "$(uciget "firewall.$ZONE_SID.name")" ]; then
		echo "防火墙区域：已建立（名字 $(uciget "firewall.$ZONE_SID.name")，设备：$(uciget "firewall.$ZONE_SID.device")）"
	else
		echo "防火墙区域：未建立"
	fi

	printf '%s\n' "$FW_DEFS" | while IFS='|' read -r key sid src dest; do
		[ -n "$key" ] || continue
		v="$(sw "$key")"
		if [ -n "$(uciget "firewall.$sid")" ]; then
			echo "  $src -> $dest：已放行"
		else
			echo "  $src -> $dest：未放行（开关=$v）"
		fi
	done
}

case "${1:-}" in
	apply)  apply ;;
	clear)  clear ;;
	status) status ;;
	*)
		echo "用法：$0 {apply|clear|status}" >&2
		exit 1
		;;
esac
exit 0
