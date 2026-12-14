#!/bin/sh
#
# uninstall.sh —— 卸载清理：把插件装上去之后新增的东西全部撤掉
#
#   为什么单独需要它：
#     包管理器只负责删「包清单里列出的文件」。本插件运行期间还会额外产生下面几类
#     东西，它们都不在清单里，卸载后会原样留在闪存上：
#       1) /etc/config/vnt2   —— 登记成了配置文件，被改过之后 opkg 与 apk 都会刻意
#                                保留（这是包管理器的既定行为），不会跟着一起删
#       2) /etc/vnt2/         —— 服务启动时创建的目录，里面有网页后台的固定令牌
#       3) /usr/bin/vnt2_web* —— 用户在页面里上传的程序，十几 MB，占闪存的大头
#       4) firewall / network —— 插件建立的 VNT2 区域、四条转发规则与接口条目
#       5) /etc/rc.d 下的软链接 —— 开着开机自启时由 init 脚本生成的，同样不在清单里
#     只装不删，路由器就回不到装插件之前的状态。
#
#   两个动作，分别在卸载的两个阶段执行：
#     pre   卸载刚开始、包内文件还在时执行（ipk 的 prerm、apk 的 pre-deinstall）。
#           停服务、取消开机自启 —— 这一步必须趁 /etc/init.d/vnt2 还在。
#     post  包文件已被删除之后执行（ipk 的 postrm、apk 的 post-deinstall）。
#           删配置、删上传的程序、撤防火墙、清运行期数据。
#
#   两个动作各自独立完成，不依赖包内其它任何文件，所以 control 脚本既可以直接
#   调用本脚本（prerm 阶段包内文件还在），也可以先把它复制到 /tmp 再执行
#   ——postrm 阶段包内文件已被删除，只剩这条路子。
#
#   升级安装时不要执行本脚本，否则会把用户的配置一起删掉。这个判断放在调用方
#   （control 脚本）里：opkg 升级时会用参数 upgrade、环境变量 PKG_UPGRADE 给出
#   信号；apk 的升级走 pre-upgrade / post-upgrade，根本不会触发 deinstall 钩子。
#
#   需要手动排查时可以单独执行：
#     /usr/libexec/vnt2web/uninstall.sh pre
#     /usr/libexec/vnt2web/uninstall.sh post
#
set -u

# 程序目录与允许上传的两个程序名（与 install-bin.sh 保持一致）
PROG_DIR=/usr/bin
PROG_NAMES="vnt2_web vnt2_web_mini"

# 防火墙区域、四条转发规则的 section id 前缀、老固件下挂进区域的接口名
#   （与 firewall.sh 保持一致）
FW_ZONE_SID=vnt2webzone
FW_FWD_PREFIX=vnt2webfwd_
NET_IFACE=VNT2

# 令牌等运行期数据目录（与 init 脚本、控制器一致）
CONF_RUN_DIR=/etc/vnt2

# 上传与运行期间留下的临时文件
TMP_FILES="/tmp/vnt2_web.upload /tmp/vnt2.install.log /tmp/vnt2.firewall.log"

log() {
	echo "vnt2: $*"
}

# 按名字结束残留进程：init 脚本已经被删时，这是唯一能停掉程序的办法。
#   （procd 的服务实例在 post 阶段用 ubus 撤掉，这里只管进程本身）
kill_progs() {
	local n p

	command -v pidof >/dev/null 2>&1 || return 0

	for n in $PROG_NAMES; do
		for p in $(pidof "$n" 2>/dev/null); do
			kill "$p" 2>/dev/null
		done
	done

	# 给进程一点退出时间，仍在运行的按 PID 强制结束
	sleep 1
	for n in $PROG_NAMES; do
		for p in $(pidof "$n" 2>/dev/null); do
			kill -9 "$p" 2>/dev/null
		done
	done

	return 0
}

# ---------------------------------------------------------------------------
# pre —— 停服务、取消开机自启（必须趁 /etc/init.d/vnt2 还在时做）
# ---------------------------------------------------------------------------
do_pre() {
	if [ -x /etc/init.d/vnt2 ]; then
		/etc/init.d/vnt2 stop >/dev/null 2>&1
		/etc/init.d/vnt2 disable >/dev/null 2>&1
	fi

	# disable 生成的是 /etc/rc.d 下的软链接，属于运行时产物、不在包清单里，
	#   包管理器不会删；留着会变成开机时找不到脚本的报错来源。
	rm -f /etc/rc.d/*vnt2* 2>/dev/null

	kill_progs

	log "已停止服务"
	return 0
}

# ---------------------------------------------------------------------------
# post —— 删配置、程序、防火墙规则与运行期数据
# ---------------------------------------------------------------------------
do_post() {
	# 1) 撤掉插件建立的防火墙区域、四条转发规则，以及老固件下挂进区域的那个接口。
	#    这些 section id 都是插件自己起的名字，按名字精确删除，不碰别的包。
	uci -q delete "firewall.$FW_ZONE_SID" 2>/dev/null
	for sid in $(uci -q show firewall 2>/dev/null \
			| sed -n "s/^firewall\.\(${FW_FWD_PREFIX}[a-z_]*\)=.*\$/\1/p"); do
		uci -q delete "firewall.$sid" 2>/dev/null
	done
	uci -q delete "network.$NET_IFACE" 2>/dev/null
	uci -q commit firewall >/dev/null 2>&1
	uci -q commit network >/dev/null 2>&1

	# 2) 删除插件配置。opkg 与 apk 都会保留「被用户改过」的配置文件，只能自己删；
	#    顺带清掉它们留下的新版默认副本（opkg 的 -opkg、apk 的 .apk-new）。
	rm -f /etc/config/vnt2 /etc/config/vnt2-opkg /etc/config/vnt2.apk-new

	# 3) 删除用户在页面上传进来的程序，以及写入失败可能留下的半截文件
	for n in $PROG_NAMES; do
		rm -f "$PROG_DIR/$n" "$PROG_DIR/$n.new"
	done

	# 4) 删除运行期目录：网页后台的固定令牌，以及程序自己写进去的组网配置
	rm -rf "$CONF_RUN_DIR"

	# 5) 清掉上传与运行期间留下的临时文件
	for f in $TMP_FILES; do
		rm -f "$f"
	done

	# 6) 让撤销立即生效：重载防火墙；清 LuCI 缓存，使菜单与页面立刻消失
	[ -x /etc/init.d/firewall ] && /etc/init.d/firewall reload >/dev/null 2>&1
	rm -f /tmp/luci-indexcache.* 2>/dev/null
	rm -rf /tmp/luci-modulecache 2>/dev/null
	[ -x /etc/init.d/rpcd ] && /etc/init.d/rpcd reload >/dev/null 2>&1

	log "已清除配置、程序与防火墙规则"
	return 0
}

case "${1:-}" in
	pre)  do_pre ;;
	post) do_post ;;
	*)
		echo "用法：$0 {pre|post}" >&2
		exit 1
		;;
esac
exit 0
