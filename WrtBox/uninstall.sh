#!/bin/sh
# =============================================================================
#  luci-app-wrtbox 彻底卸载脚本
#
#  路由器上远程一键执行（SSH 里直接贴）：
#    wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtbox/main/uninstall.sh | sh
#    wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtbox/main/uninstall.sh | sh -s -- --dry-run
#
#  已经下载到本地时：
#    sh uninstall.sh            交互确认后执行
#    sh uninstall.sh -y         不询问
#    sh uninstall.sh -n         演练：只打印动作，不修改系统
#
#  参数：
#    -y, --yes          不再询问，直接执行（非交互环境必须加）
#    -n, --dry-run      演练模式
#    -k, --keep-config  保留 /etc/wrtbox（订阅、active.json）与 /etc/config/wrtbox
#    -b, --backup       删除前把 /etc/wrtbox 打包到 /root/wrtbox-backup-<时间>.tar.gz
#    -h, --help         显示帮助
#
#  === 为什么需要它 ===
#  apk/opkg 只回收自己登记的文件，下面这些运行时产物不会被它碰：
#    /etc/wrtbox                     订阅 JSON、active.json、内核版本缓存
#    /usr/libexec/wrtbox/sing-box    内核二进制（通常 20–60 MB）
#    /etc/crontabs/root              订阅自动更新与日志轮转写入的 "# wrtbox-auto-*" 行
#    nft inet wrtbox_tun             TUN 入站专用的独立防火墙表
#    dnsmasq 上游                    插件运行时临时指向 sing-box 的 DNS 入站，
#                                    stop/卸载时按备份恢复原状（见 dns-upstream.sh）
#    /tmp/wrtbox*                    下载缓冲、锁文件、任务状态
#  另外中文翻译是独立包（luci-i18n-wrtbox-zh-cn），只删主包会把它留在系统里，
#  脚本会把两个包一起卸掉。
#  脚本按「查环境 → 停服务 → 清网络与计划任务 → 卸包 → 按清单扫残留
#  → 全盘兜底扫描 → 刷新并自检」七步走，最后逐条复查（含全盘复查），
#  一个不剩才返回 0。依赖包（kmod-* / nftables）不动，安装包（*.apk）保留。
#
#  注意：/etc/sing-box 不属于本插件（配置模板里的 cache_file.path 与 providers.path
#  会在激活时被重写到 /etc/wrtbox），不会被删除。
# =============================================================================

set -u

PKG=luci-app-wrtbox
CORE_DIR=/usr/libexec/wrtbox
CORE_BIN=$CORE_DIR/sing-box
DATA_DIR=/etc/wrtbox
UCI_FILE=/etc/config/wrtbox
CRON_FILE=/etc/crontabs/root
NFT_TABLE=wrtbox_tun

YES=0
DRY=0
KEEP=0
BACKUP=0
FAIL=0
PM=none

usage() {
	cat <<'EOF'
luci-app-wrtbox 卸载脚本

用法：
  sh uninstall.sh [-y] [-n] [-k] [-b]

参数：
  -y, --yes          不再询问，直接执行
  -n, --dry-run      演练模式：只打印要删除的内容，不动系统
  -k, --keep-config  保留 /etc/wrtbox 与 /etc/config/wrtbox
  -b, --backup       删除前备份 /etc/wrtbox 到 /root
  -h, --help         显示本帮助

示例：
  wget -qO- <raw-url>/uninstall.sh | sh                  # 交互确认
  wget -qO- <raw-url>/uninstall.sh | sh -s -- -y         # 无人值守
  wget -qO- <raw-url>/uninstall.sh | sh -s -- -n         # 先演练
EOF
}

# ---------------------------------------------------------------- 输出helpers
info() { printf '%s\n' "$*"; }
step() { printf '\n[%s] %s\n' "$1" "$2"; }
warn() { printf '  ! %s\n' "$*"; }
ok()   { printf '  + %s\n' "$*"; }

# 执行一条命令；演练模式只打印。返回命令的真实退出码（演练恒为 0）。
run() {
	if [ "$DRY" = 1 ]; then
		printf '  - %s\n' "$*"
		return 0
	fi
	# apk 在没有本地索引缓存时会刷一屏 "WARNING: opening from cache ..."，
	# 与卸载结果无关，过滤掉以免盖住真正的输出。
	"$@" 2>&1 | grep -v 'WARNING: opening from cache' | sed 's/^/    /'
	return $?
}

# 删除路径：带危险路径白名单保护，删完复查是否真的消失
del() {
	_p=$1
	[ -e "$_p" ] || [ -L "$_p" ] || return 0
	case "$_p" in
	""|/|/etc|/usr|/tmp|/root|/www|/etc/config|/etc/init.d|/etc/rc.d|/usr/libexec|/usr/share|/usr/lib|/tmp/log)
		warn "拒绝删除受保护路径：$_p"
		return 1
		;;
	esac
	if [ "$DRY" = 1 ]; then
		printf '  - rm -rf %s\n' "$_p"
		return 0
	fi
	rm -rf "$_p"
	if [ -e "$_p" ] || [ -L "$_p" ]; then
		warn "删除失败（可能被占用）：$_p"
		FAIL=1
	fi
	return 0
}

confirm() {
	[ "$YES" = 1 ] && return 0
	[ "$DRY" = 1 ] && return 0
	# /dev/tty 存在但不可打开也常见（ssh 未分配 pty），必须真正试开一次
	if ( : ) </dev/tty 2>/dev/null; then
		printf '%s [y/N] ' "$1" >/dev/tty
		read -r _ans </dev/tty || _ans=
	elif [ -t 0 ]; then
		printf '%s [y/N] ' "$1"
		read -r _ans || _ans=
	else
		printf '非交互环境：请加 -y 明确确认后再执行（或用 -n 先演练）。\n' >&2
		exit 2
	fi
	case "$_ans" in
	y|Y|yes|YES) return 0 ;;
	*) printf '已取消，系统未做任何修改。\n'; exit 1 ;;
	esac
}

# 若脚本自身位于包目录里（有人把副本放到 /usr/libexec/wrtbox），先复制到 /tmp
# 再执行，否则第 5 步把该目录整体删掉时，正在被 shell 读取的脚本会中途消失。
case "$0" in
/usr/libexec/wrtbox/*)
	_tmp=/tmp/.wrtbox-uninstall.$$.sh
	if cp -f "$0" "$_tmp" 2>/dev/null; then
		chmod 0700 "$_tmp"
		exec /bin/sh "$_tmp" "$@"
	fi
	;;
esac

# ---------------------------------------------------------------- 参数解析
while [ $# -gt 0 ]; do
	case "$1" in
	-y|--yes) YES=1 ;;
	-n|--dry-run|--dryrun) DRY=1 ;;
	-k|--keep-config|--keep-data) KEEP=1 ;;
	-b|--backup) BACKUP=1 ;;
	-h|--help) usage; exit 0 ;;
	*) printf '未知参数：%s\n\n' "$1"; usage; exit 2 ;;
	esac
	shift
done

# ---------------------------------------------------------------- [1/7] 环境
step 1/7 "检查运行环境"

if [ "$(id -u)" != 0 ]; then
	printf '需要 root 权限运行。\n' >&2
	exit 2
fi

if command -v apk >/dev/null 2>&1; then
	PM=apk
elif command -v opkg >/dev/null 2>&1; then
	PM=opkg
fi

# 本插件会拆成两个包：主包 + 独立的中文翻译包 luci-i18n-wrtbox-zh-cn。
# 只删主包会把翻译和 /usr/lib/lua/luci/i18n/wrtbox.zh-cn.lmo 留在系统里。
installed_pkgs() {
	case "$PM" in
	apk)
		apk info 2>/dev/null | grep -E '^luci-(app|i18n)-wrtbox' | sed 's/-[0-9][0-9.]*$//'
		;;
	opkg)
		opkg list-installed 2>/dev/null | awk '$1 ~ /^luci-(app|i18n)-wrtbox/ {print $1}'
		;;
	esac
}

pkg_installed() {
	[ -n "$(installed_pkgs)" ]
}

if pkg_installed; then
	ok "已安装：$(installed_pkgs | tr '\n' ' ')（包管理器：$PM）"
else
	ok "$PKG 未被 $PM 登记，将只清理运行残留"
fi

if [ -d "$CORE_DIR" ] || [ -d "$DATA_DIR" ]; then
	_sz=$(du -sk "$CORE_DIR" "$DATA_DIR" 2>/dev/null | awk '{s+=$1} END {print s+0}')
	ok "运行时数据：$(( _sz / 1024 )) MB"
fi

if [ -x "$CORE_BIN" ] && command -v ubus >/dev/null 2>&1 &&
	ubus -S call service list '{"name":"wrtbox"}' 2>/dev/null | grep -q '"running":true'; then
	ok "服务正在运行，先停止"
else
	ok "服务未在运行"
fi

[ "$DRY" = 1 ] && warn "演练模式：以下动作全部只打印，不会执行"
confirm "确认彻底卸载 $PKG（含内核二进制与全部配置）？" || exit 1

# ---------------------------------------------------------------- [2/7] 停服务
step 2/7 "停止服务与内核进程"

if [ -x /etc/init.d/wrtbox ]; then
	run /etc/init.d/wrtbox stop
	run /etc/init.d/wrtbox disable
fi

# procd 里若还有实例，直接删掉，避免卸包过程中被 respawn 拽起来。
# 服务没在跑时 ubus 会抛 "Not found"，先查再删，别把正常情况刷成红色错误。
if command -v ubus >/dev/null 2>&1 && ubus list 2>/dev/null | grep -qx wrtbox; then
	run ubus call service delete '{"name":"wrtbox"}'
fi

# 兜底：只杀可执行文件位于本插件目录下的 sing-box，绝不误伤系统自带或其他位置的 sing-box
for _d in /proc/[0-9]*; do
	[ -d "$_d" ] || continue
	_exe=$(readlink "$_d/exe" 2>/dev/null) || continue
	case "$_exe" in
	"$CORE_BIN"|"$CORE_BIN (deleted)")
		_pid=${_d#/proc/}
		if [ "$DRY" = 1 ]; then
			printf '  - kill %s（%s）\n' "$_pid" "$_exe"
		else
			kill "$_pid" 2>/dev/null || true
		fi
		;;
	esac
done

if [ "$DRY" != 1 ]; then
	# 给 procd/内核留出退出时间，仍有残留就强杀
	_i=0
	while [ "$_i" -lt 3 ]; do
		_alive=0
		for _d in /proc/[0-9]*; do
			[ -d "$_d" ] || continue
			_exe=$(readlink "$_d/exe" 2>/dev/null) || continue
			case "$_exe" in
			"$CORE_BIN"|"$CORE_BIN (deleted)") _alive=1 ;;
			esac
		done
		[ "$_alive" = 0 ] && break
		_i=$((_i + 1))
		sleep 1
	done
	for _d in /proc/[0-9]*; do
		[ -d "$_d" ] || continue
		_exe=$(readlink "$_d/exe" 2>/dev/null) || continue
		case "$_exe" in
		"$CORE_BIN"|"$CORE_BIN (deleted)") kill -9 "${_d#/proc/}" 2>/dev/null || true ;;
		esac
	done
fi
ok "服务已停止"

# 插件接管过 dnsmasq 上游（指向 sing-box 的 DNS 入站）。卸包前必须恢复原状，
# 否则 2020 端口随内核消失后，全 LAN DNS 会指向死端口。stop_service 已尝试
# 恢复一次，这里再兜底一次（服务未在 procd 注册时 stop_service 不会执行）。
if [ -x /usr/libexec/wrtbox/dns-upstream.sh ]; then
	if [ "$DRY" = 1 ]; then
		printf '  - /usr/libexec/wrtbox/dns-upstream.sh restore\n'
	else
		/usr/libexec/wrtbox/dns-upstream.sh restore >/dev/null 2>&1 || true
	fi
fi

# ---------------------------------------------------------------- [3/7] 网络与计划任务
step 3/7 "清理防火墙表与计划任务"

if command -v nft >/dev/null 2>&1; then
	if nft list table inet "$NFT_TABLE" >/dev/null 2>&1; then
		run nft delete table inet "$NFT_TABLE"
		ok "已删除 nft 表 inet $NFT_TABLE"
	else
		ok "nft 表 inet $NFT_TABLE 不存在，跳过"
	fi
else
	ok "系统无 nft，跳过"
fi

# cron 里即使保留配置也要删：指向的 sub-manager.uc 马上就不存在了
if [ -f "$CRON_FILE" ] && grep -q '# wrtbox-auto-' "$CRON_FILE" 2>/dev/null; then
	if [ "$DRY" = 1 ]; then
		printf '  - 从 %s 删除 # wrtbox-auto-* 行\n' "$CRON_FILE"
	else
		_tmp_cron="/tmp/.wrtbox-cron.$$"
		grep -v '# wrtbox-auto-' "$CRON_FILE" > "$_tmp_cron"
		cat "$_tmp_cron" > "$CRON_FILE"
		rm -f "$_tmp_cron"
	fi
	[ -x /etc/init.d/cron ] && run /etc/init.d/cron reload
	ok "已清除订阅自动更新与日志轮转计划任务"
else
	ok "计划任务无 wrtbox 条目，跳过"
fi

# ---------------------------------------------------------------- [4/7] 卸包
step 4/7 "卸载软件包"

# 顺序很关键：luci-i18n-wrtbox-* 依赖主包，apk 不允许先删被依赖者
# （会报 "the following packages are not removed due to: ..." 然后整批作废），
# 因此翻译包必须排在主包前面。
_pkgs=
for _p in $(installed_pkgs); do
	case "$_p" in luci-i18n-*) _pkgs="$_pkgs $_p" ;; esac
done
for _p in $(installed_pkgs); do
	case "$_p" in luci-i18n-*) ;; *) _pkgs="$_pkgs $_p" ;; esac
done
_pkgs=${_pkgs# }

if [ -n "$_pkgs" ]; then
	for _p in $_pkgs; do
		case "$PM" in
		apk)
			run apk del "$_p"
			if [ "$DRY" != 1 ] && apk info -e "$_p" >/dev/null 2>&1; then
				run apk del --force-broken-world "$_p"
			fi
			;;
		opkg)
			run opkg remove "$_p" --force-depends
			if [ "$DRY" != 1 ] && opkg list-installed 2>/dev/null | grep -q "^$_p "; then
				run opkg remove "$_p" --force-depends --force-removal-of-dependent-packages
			fi
			;;
		esac
	done

	if [ "$DRY" = 1 ]; then
		ok "演练模式，跳过卸载结果校验"
	elif [ -n "$(installed_pkgs)" ]; then
		warn "包管理器仍认为这些包存在：$(installed_pkgs | tr '\n' ' ')"
		warn "文件会在下一步强制清理；如需清空数据库记录，请手动执行：apk del <包名> 或 opkg remove <包名>"
		FAIL=1
	else
		ok "已从 $PM 卸载：$(echo $_pkgs)"
	fi
else
	ok "无需卸载（未登记）"
fi

# ---------------------------------------------------------------- [5/7] 残留
step 5/7 "清理残留文件"

if [ "$KEEP" = 1 ]; then
	ok "保留 $DATA_DIR 与 $UCI_FILE（--keep-config）"
fi

if [ "$BACKUP" = 1 ] && [ -d "$DATA_DIR" ]; then
	_bk="/root/wrtbox-backup-$(date +%Y%m%d_%H%M).tar.gz"
	if [ "$DRY" = 1 ]; then
		printf '  - tar -czf %s -C /etc wrtbox\n' "$_bk"
	else
		if tar -czf "$_bk" -C /etc wrtbox 2>/dev/null; then
			ok "已备份到 $_bk"
		else
			warn "备份失败，为避免丢数据已中止。可加 -k 保留配置或手动备份后重试"
			exit 1
		fi
	fi
fi

# 内核二进制与全部运行时脚本（最大的那块空间在这里）
del "$CORE_DIR"

if [ "$KEEP" != 1 ]; then
	del "$DATA_DIR"
	del "$UCI_FILE"
fi

# 包内文件：正常情况下 apk/opkg 已删掉，这里兜底（换过包管理器、手动删过 DB 等场景）
del /etc/init.d/wrtbox
del /etc/uci-defaults/99-wrtbox
del /etc/hotplug.d/firewall/99-wrtbox
del /usr/share/luci/menu.d/luci-app-wrtbox.json
del /usr/share/rpcd/acl.d/luci-app-wrtbox.json
del /usr/share/rpcd/ucode/wrtbox.uc
del /www/luci-static/resources/view/wrtbox
del /www/luci-static/resources/wrtbox.css

# 启动链接与包数据库残留（apk 的包文件清单、opkg 的 info 目录）
for _f in /etc/rc.d/S*wrtbox /etc/rc.d/K*wrtbox \
	/usr/lib/lua/luci/i18n/wrtbox.*.lmo \
	/usr/lib/opkg/info/luci-app-wrtbox.* /usr/lib/opkg/info/luci-i18n-wrtbox.* \
	/lib/apk/packages/luci-app-wrtbox.* /lib/apk/packages/luci-i18n-wrtbox*; do
	del "$_f"
done

# 临时文件、日志、uci 暂存与 procd 锁
# 注意别用 /tmp/.wrtbox* —— 那会连脚本自拷贝（正被 shell 读取）一起删掉
for _f in /tmp/wrtbox* /tmp/.wrtbox-cron.* /tmp/log/wrtbox-*.log \
	/tmp/.uci/wrtbox /tmp/lock/procd_wrtbox.lock \
	"$DATA_DIR/dns-upstream.backup"; do
	del "$_f"
done

ok "文件清理完成"

# ---------------------------------------------------------------- [6/7] 兜底
step 6/7 "全盘兜底扫描"

# 上面是「已知路径」清单。这里再按名字全盘搜一遍，把版本升级后新增的文件、
# 或用户手动放到别处的副本一并收掉；伪文件系统与外部挂载不进入。
_hits=/tmp/.uninst-hits.$$
find / \
	\( -path /proc -o -path /sys -o -path /dev -o -path /overlay \
	-o -path /mnt -o -path /media \) -prune \
	-o -iname '*wrtbox*' -print >"$_hits" 2>/dev/null

_swept=0
while IFS= read -r _hit; do
	[ -n "$_hit" ] || continue
	case "$_hit" in
	"$_hits") continue ;;
	/tmp/.wrtbox-uninstall.*) continue ;;  # 脚本自拷贝（正被 shell 读取）
	/root/wrtbox-backup-*) continue ;;     # -b 生成的备份，永远保留
	*.apk|*.ipk)
		# 这是安装包本身，不是插件产物；留着方便重装，别替用户删
		printf '  · 保留安装包 %s（要彻底清空请手动删除）\n' "$_hit"
		continue
		;;
	esac
	[ -e "$_hit" ] || [ -L "$_hit" ] || continue
	[ "$DRY" = 1 ] || printf '  - 清理 %s\n' "$_hit"
	del "$_hit"
	_swept=$((_swept + 1))
done <"$_hits"
rm -f "$_hits"

if [ "$_swept" = 0 ]; then
	ok "清单之外没有发现其他 wrtbox 文件"
else
	ok "兜底清理 $_swept 项"
fi

# ---------------------------------------------------------------- [7/7] 刷新
step 7/7 "刷新 LuCI 并自检"

if [ "$DRY" = 1 ]; then
	printf '  - rm -rf /tmp/luci-indexcache /tmp/luci-modulecache\n'
	printf '  - /etc/init.d/rpcd reload\n'
	printf '\n演练结束：以上为将要执行的完整动作，未做任何修改。\n'
	printf '正式执行请去掉 -n。\n'
	exit 0
fi

rm -rf /tmp/luci-indexcache /tmp/luci-modulecache

if [ -x /etc/init.d/rpcd ]; then
	run /etc/init.d/rpcd reload
	ok "rpcd 已重载，ucode 后端对象随之释放"
fi
if [ -x /etc/init.d/cron ]; then
	run /etc/init.d/cron reload
fi

# 自检：逐条复查，任何残留都算失败
_left=0
check_gone() {
	if [ -e "$1" ] || [ -L "$1" ]; then
		warn "残留：$1"
		_left=$((_left + 1))
	fi
}

check_gone "$CORE_DIR"
check_gone /etc/init.d/wrtbox
check_gone /etc/uci-defaults/99-wrtbox
check_gone /etc/hotplug.d/firewall/99-wrtbox
check_gone /usr/share/rpcd/ucode/wrtbox.uc
check_gone /usr/share/rpcd/acl.d/luci-app-wrtbox.json
check_gone /usr/share/luci/menu.d/luci-app-wrtbox.json
check_gone /www/luci-static/resources/view/wrtbox
check_gone /www/luci-static/resources/wrtbox.css
[ "$KEEP" = 1 ] || check_gone "$DATA_DIR"
[ "$KEEP" = 1 ] || check_gone "$UCI_FILE"

if pkg_installed; then
	warn "包管理器记录仍在：$(installed_pkgs | tr '\n' ' ')"
	_left=$((_left + 1))
fi

if command -v nft >/dev/null 2>&1 && nft list table inet "$NFT_TABLE" >/dev/null 2>&1; then
	warn "nft 表 inet $NFT_TABLE 仍在"
	_left=$((_left + 1))
fi

if [ -f "$CRON_FILE" ] && grep -q '# wrtbox-auto-' "$CRON_FILE" 2>/dev/null; then
	warn "crontab 仍有 wrtbox 条目"
	_left=$((_left + 1))
fi

# 终极复查：全盘再搜一遍，连名字都不该剩
_rest=$(find / \
	\( -path /proc -o -path /sys -o -path /dev -o -path /overlay \
	-o -path /mnt -o -path /media \) -prune \
	-o -iname '*wrtbox*' -print 2>/dev/null |
	grep -v -e '^/tmp/\.wrtbox-uninstall\.' -e '^/root/wrtbox-backup-' -e '\.apk$' -e '\.ipk$')
if [ -n "$_rest" ]; then
	warn "全盘仍有以下路径："
	printf '%s\n' "$_rest" | sed 's/^/      /'
	_left=$((_left + 1))
fi

printf '\n'
if [ "$_left" = 0 ] && [ "$FAIL" = 0 ]; then
	printf '卸载完成，未发现残留。\n'
	printf '  LuCI 菜单可能仍显示到下次刷新缓存，强制刷新浏览器（Ctrl+F5）或重启即可。\n'
	[ "$KEEP" = 1 ] && printf '  已保留配置：%s\n' "$DATA_DIR"
	exit 0
fi

printf '卸载基本完成，但有 %s 处需要留意（见上方 ! 行）。\n' "$_left"
printf '  建议重启一次路由器，未释放的空间会随重启彻底回收：reboot\n'
exit 1
