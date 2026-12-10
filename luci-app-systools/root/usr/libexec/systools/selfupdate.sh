#!/bin/sh
#
# 系统工具箱 - 在线更新
#
# 用法：
#   selfupdate.sh status                     看本地版本和包格式，不联网
#   selfupdate.sh check                      联网查最新版本
#   selfupdate.sh install <文件> <sha256> <大小>
#
# 清单优先走 gh-proxy / ghproxy 的 raw 反代：它们没有 jsDelivr 那种 @main
# 长缓存，刚发版也能立刻看到新版本；反代都不通再退 jsDelivr 三域名，
# 最后直连 raw.githubusercontent。想换源就设 UPDATE_BASE，比如指向自己的反代：
#   UPDATE_BASE=https://example.com/gh/luanmuc/luci-app-systools@main/dist
#
# 包一定要过 sha256 校验才会装，校验不过直接删掉退出。

set -u

PKG=luci-app-systools
REPO=luanmuc/luci-app-systools
DIST_DIR=/tmp/systools-update

MIRRORS="gcore.jsdelivr.net fastly.jsdelivr.net cdn.jsdelivr.net"
RAW_PROXIES="https://gh-proxy.com https://ghproxy.net"

log() { echo "$*"; }
err() { echo "$*" >&2; }

# ---------------------------------------------------------------- 并发锁
#
# 这个脚本故意不 source systools-common.sh：它要能在「库正被替换」的时候
# 也能跑起来，所以锁自己实现一份，行为和 common.sh 里的一致。
LOCK_DIR=/var/run/systools_selfupdate.lock

lock_acquire() {
	if mkdir "$LOCK_DIR" 2>/dev/null; then
		echo $$ > "$LOCK_DIR/pid"
		return 0
	fi
	_old=$(cat "$LOCK_DIR/pid" 2>/dev/null)
	# 持锁进程还活着（且确实是本插件进程）就认输；PID 被复用、进程已死
	# 或者锁目录是上次断电留下的，都按陈旧锁处理。
	if [ -n "${_old:-}" ] && [ -d "/proc/$_old" ] && \
	   grep -qa "systools" "/proc/$_old/cmdline" 2>/dev/null; then
		return 1
	fi
	rm -rf "$LOCK_DIR"
	if mkdir "$LOCK_DIR" 2>/dev/null; then
		echo $$ > "$LOCK_DIR/pid"
		return 0
	fi
	return 1
}

lock_release() {
	rm -rf "$LOCK_DIR"
}

# ---------------------------------------------------------------- 本地状态

pkg_format() {
	if [ -f /lib/apk/db/installed ] && command -v apk >/dev/null 2>&1; then
		echo apk
	else
		echo ipk
	fi
}

local_version() {
	_v=

	if [ -f /usr/lib/opkg/status ]; then
		_v=$(awk -v p="$PKG" '
			$1 == "Package:" { cur = $2 }
			cur == p && $1 == "Version:" { print $2; exit }
		' /usr/lib/opkg/status)
	fi

	if [ -z "$_v" ] && [ -f /lib/apk/db/installed ]; then
		_v=$(awk -v p="$PKG" '
			/^P:/ { cur = substr($0, 3) }
			cur == p && /^V:/ { print substr($0, 3); exit }
		' /lib/apk/db/installed)
	fi

	if [ -z "$_v" ] && command -v opkg >/dev/null 2>&1; then
		_v=$(opkg list-installed "$PKG" 2>/dev/null | awk '{ print $3; exit }')
	fi

	echo "$_v"
}

# ---------------------------------------------------------------- 网络

fetch() {
	# fetch <url> <输出文件>
	# 固件里一般有 curl；万一没有（精简版固件），退到 uclient-fetch / wget
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 6 --retry 2 --retry-delay 2 \
			--max-time 120 -o "$2" "$1" 2>/dev/null
		return $?
	fi
	if command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -q -O "$2" "$1" 2>/dev/null
		return $?
	fi
	if command -v wget >/dev/null 2>&1; then
		wget -q -O "$2" "$1" 2>/dev/null
		return $?
	fi
	return 1
}

# 依次试各个源，成功就把「实际用的基址」打到 stdout
fetch_manifest() {
	_fmt=$1
	_out=$2

	if [ -n "${UPDATE_BASE:-}" ]; then
		if fetch "$UPDATE_BASE/manifest-$_fmt.json" "$_out"; then
			echo "$UPDATE_BASE"
			return 0
		fi
		err "从自定义源 $UPDATE_BASE 取 manifest 失败"
		return 1
	fi

	# raw 反代优先：jsDelivr 的 @main 路径有长缓存，发版后可能十几小时还是旧清单
	for _p in $RAW_PROXIES; do
		_base="$_p/https://raw.githubusercontent.com/$REPO/main/dist"
		if fetch "$_base/manifest-$_fmt.json" "$_out"; then
			echo "$_base"
			return 0
		fi
	done

	for _m in $MIRRORS; do
		_base="https://$_m/gh/$REPO@main/dist"
		if fetch "$_base/manifest-$_fmt.json" "$_out"; then
			echo "$_base"
			return 0
		fi
	done

	# 直连 raw，国内通常不通，留着兜底
	_base="https://raw.githubusercontent.com/$REPO/main/dist"
	if fetch "$_base/manifest-$_fmt.json" "$_out"; then
		echo "$_base"
		return 0
	fi

	return 1
}

# 下载包：包名带版本号，每个版本都是新路径，CDN 缓存不影响，多源只是为了防单点
# 用法：fetch_pkg <清单用的基址> <文件名> <输出文件>，成功时把实际基址打到 stdout
fetch_pkg() {
	_base0=$1
	_f=$2
	_out=$3
	_seen=0

	for _b in "$_base0" \
		"https://gh-proxy.com/https://raw.githubusercontent.com/$REPO/main/dist" \
		"https://ghproxy.net/https://raw.githubusercontent.com/$REPO/main/dist" \
		"https://gcore.jsdelivr.net/gh/$REPO@main/dist" \
		"https://fastly.jsdelivr.net/gh/$REPO@main/dist" \
		"https://cdn.jsdelivr.net/gh/$REPO@main/dist" \
		"https://raw.githubusercontent.com/$REPO/main/dist"; do
		[ -n "$_b" ] || continue
		# 清单基址已经在第一位试过，后面同样的地址不再试第二遍
		if [ "$_seen" = 1 ] && [ "$_b" = "$_base0" ]; then
			continue
		fi
		_seen=1
		if fetch "$_b/$_f" "$_out"; then
			echo "$_b"
			return 0
		fi
	done

	return 1
}

# 版本号归一：opkg/apk 里装的是 2.1.0-10，而发布清单惯用 2.1.0-r10。
# 两者是同一个版本，比较前先抹平，否则更新页永远「无法比较」。
norm_ver() {
	# 统一成 X.Y.Z-rN 这种形式（opkg 装出来是 X.Y.Z-N，清单里是 -rN）
	echo "$1" | sed 's/^\(.*[0-9.]\)-\([0-9][0-9]*\)$/\1-r\2/'
}

json_val() {
	# json_val <键> <文件>
	sed -n 's/.*"'"$1"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$2" | head -1
}

json_num() {
	sed -n 's/.*"'"$1"'"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$2" | head -1
}


# 版本比较：ver_gt A B，A 比 B 新时返回 0。
# 只处理 OpenWrt 常见的 x.y.z-rN 形式；认不出来的版本号由调用方兜底处理。
# 目的是别让本地自己编的高版本被「更新」成 CDN 上的低版本。
ver_gt() {
	awk -v a="$(norm_ver "$1")" -v b="$(norm_ver "$2")" 'BEGIN {
		if (a !~ /^[0-9]+(\.[0-9]+)*(-r[0-9]+)?$/ || b !~ /^[0-9]+(\.[0-9]+)*(-r[0-9]+)?$/)
			exit 1
		split(a, A, "-r"); split(b, B, "-r")
		na = split(A[1], X, "."); nb = split(B[1], Y, ".")
		n = (na > nb ? na : nb)
		for (i = 1; i <= n; i++) {
			x = (i <= na ? X[i] + 0 : 0)
			y = (i <= nb ? Y[i] + 0 : 0)
			if (x > y) exit 0
			if (x < y) exit 1
		}
		ra = (A[2] == "" ? 0 : A[2] + 0)
		rb = (B[2] == "" ? 0 : B[2] + 0)
		if (ra > rb) exit 0
		exit 1
	}'
}

# ---------------------------------------------------------------- 动作

cmd_status() {
	echo "installed=$(local_version)"
	echo "pkgfmt=$(pkg_format)"
	echo "repo=$REPO"
	if [ -n "${UPDATE_BASE:-}" ]; then
		echo "source=$UPDATE_BASE"
	else
		echo "source=jsdelivr"
	fi
}

cmd_check() {
	_fmt=$(pkg_format)
	_local=$(local_version)
	_dir=${DIST_DIR}
	mkdir -p "$_dir" || { err "无法创建临时目录 $_dir"; exit 1; }

	_man="$_dir/manifest-$_fmt.json"
	_base=$(fetch_manifest "$_fmt" "$_man") || {
		err "更新源全部不可达（jsDelivr 三域名 + gh-proxy 都试过了）"
		exit 1
	}

	_ver=$(json_val version "$_man")
	_file=$(json_val file "$_man")
	_sha=$(json_val sha256 "$_man")
	_size=$(json_num size "$_man")

	if [ -z "$_ver" ] || [ -z "$_file" ] || [ -z "$_sha" ]; then
		err "manifest 内容不完整：$(head -c 200 "$_man")"
		exit 1
	fi

	echo "installed=$_local"
	echo "latest=$_ver"
	echo "file=$_file"
	echo "sha256=$_sha"
	echo "size=$_size"
	echo "base=$_base"
	if [ -z "$_local" ]; then
		echo "update=yes"
	elif [ "$(norm_ver "$_ver")" = "$(norm_ver "$_local")" ]; then
		echo "update=no"
	elif ver_gt "$_ver" "$_local"; then
		echo "update=yes"
	elif ver_gt "$_local" "$_ver"; then
		# 本地版本比 CDN 还新（自己编的包），不提示更新，避免降级
		echo "update=no"
	else
		# 版本号不是标准形式，比不了就按「不一样就是有更新」处理
		echo "update=yes"
	fi
}

cmd_install() {
	_file=${1:-}
	_sha=${2:-}
	_size=${3:-0}

	[ -n "$_file" ] && [ -n "$_sha" ] || { err "用法: selfupdate.sh install <文件> <sha256> <大小>"; exit 1; }
	case "$_file" in
		-*|*/*|*..*|*[!A-Za-z0-9._-]*) err "文件名不合法：$_file"; exit 1 ;;
	esac

	# 连点两下「立即更新」会同时下同一份包、同时 apk add，
	# 后一个装的是前一个刚删/覆盖到一半的文件。用和网络配置同一套锁。
	if ! lock_acquire; then
		err "另一个更新进程正在进行中，请稍后再试"
		exit 1
	fi
	trap 'lock_release' EXIT

	_fmt=$(pkg_format)
	_dir=${DIST_DIR}
	mkdir -p "$_dir" || { err "无法创建临时目录 $_dir"; exit 1; }
	_pkg="$_dir/$_file"

	_base=$(fetch_manifest "$_fmt" "$_dir/manifest-$_fmt.json") || {
		err "更新源全部不可达，安装中止"
		exit 1
	}
	_man_sha=$(json_val sha256 "$_dir/manifest-$_fmt.json")
	if [ "$_man_sha" != "$_sha" ]; then
		err "manifest 里的 sha256 与界面传来的不一致，安装中止"
		exit 1
	fi

	rm -f "$_pkg"
	_src=$(fetch_pkg "$_base" "$_file" "$_pkg") || {
		err "下载失败：所有源都试过了"
		exit 1
	}
	log "下载自 $_src/$_file"

	_got=$(sha256sum "$_pkg" 2>/dev/null | awk '{ print $1 }')
	if [ "$_got" != "$_sha" ]; then
		rm -f "$_pkg"
		err "sha256 校验不通过（期望 $_sha，实际 ${_got:-空}），已删除下载的文件"
		exit 1
	fi

	if [ "$_size" -gt 0 ] 2>/dev/null; then
		_actual=$(wc -c < "$_pkg" | tr -d ' ')
		if [ "$_actual" != "$_size" ]; then
			rm -f "$_pkg"
			err "文件大小不对（期望 $_size，实际 $_actual），已删除"
			exit 1
		fi
	fi

	log "校验通过，开始安装"
	case "$_fmt" in
		apk)
			# apk-tools 没有 --force-reinstall（那是 opkg 的选项），带上会直接
			# "unrecognized option" 退出。升级到新版本用普通 add 即可；
			# 同版本覆盖靠 --force-overwrite。
			apk add --allow-untrusted --force-overwrite --clean-protected "$_pkg" 2>&1 || {
				err "apk 安装失败（如提示已安装，可先 apk del luci-app-systools 再更新）"
				exit 1
			}
			;;
		*)
			opkg install --force-reinstall "$_pkg" 2>&1 || {
				err "opkg 安装失败"
				exit 1
			}
			;;
	esac

	# 装完清 LuCI 的索引/模块缓存，不然页面还会拿旧的 js
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null
	# ACL 有变化时只清缓存不够，rpcd 要重载才会重新读 acl.d
	[ -x /etc/init.d/rpcd ] && /etc/init.d/rpcd reload >/dev/null 2>&1

	echo "installed_now=$(local_version)"
	echo "done=yes"
}

case "${1:-status}" in
	status) cmd_status ;;
	check) cmd_check ;;
	install) shift; cmd_install "$@" ;;
	*) err "未知动作：$1"; err "可用：status | check | install <文件> <sha256> <大小>"; exit 1 ;;
esac
