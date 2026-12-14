#!/bin/sh
#
# make-apk.sh —— 给 OpenWrt 25.12 及以上（apk 包管理器）打包 .apk
#
#   背景：OpenWrt 从 25.12 起把包管理器从 opkg 换成了 APK（Alpine Package Keeper），
#   安装包格式也随之从 .ipk 变成 .apk。两者结构完全不同，互不通用：
#
#     .ipk （24.10 及更早）：一个 gzip 过的 tar，内含 debian-binary、data.tar.gz、control.tar.gz
#     .apk （25.12 起）    ：apk-tools 3.x 的 ADB 容器，元数据与文件数据分块存放
#
#   本插件是纯脚本包（控制器 + 页面 + init + 三个 shell 脚本 + UCI 配置），
#   不含需要编译的程序，所以可以不打 OpenWrt SDK，直接用 apk 官方自带的
#   mkpkg 子命令在本地把包造出来。生成的就是设备端 apk 能直接安装的 ADB 格式，
#   与官方仓库里的 .apk 同一种容器（同为 "ADBd" 头、deflate 压缩）。
#
#   关于签名：apk 默认只信任官方密钥签名的包。本地自造的包没有签名，
#   安装时要显式放行（相当于 ipk 时代的“来源不受信”）：
#     apk add --allow-untrusted /tmp/luci-app-vnt2-web-*.apk
#
#   用法：
#     ./make-apk.sh [输出目录]      # 默认输出到本目录下的 apk/
#
set -eu

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
# 源码目录：脚本在仓库根（源码就在同一层）时用当前目录；
# 源码与脚本分放两层时用 luci-app-vnt2-web/ 子目录。
if [ -d "$SELF_DIR/luci-app-vnt2-web" ]; then
	SRC="$SELF_DIR/luci-app-vnt2-web"
else
	SRC="$SELF_DIR"
fi
OUTDIR="${1:-$SELF_DIR/apk}"

PKG=luci-app-vnt2-web
ARCH=noarch

[ -d "$SRC" ] || { echo "找不到源码目录：$SRC" >&2; exit 1; }

# 版本号以源码里的 Makefile 为准（单一真源）；读不到时用内置兜底值。
# apk 的版本写法是 <版本>-r<修订>（如 1.2.11-r1），与 ipk 的 1.2.11-1 不同。
VER="$(sed -n 's/^PKG_VERSION:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
REL="$(sed -n 's/^PKG_RELEASE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$VER" ] || VER=1.2.11
[ -n "$REL" ] || REL=1
PKGVER="${VER}-r${REL}"

# 依赖同样以 Makefile 的 LUCI_DEPENDS 为准（单一真源）。
# apk 的 depend 列表用【空格】分隔（逗号分隔会被当成一个包名）；
# Makefile 里写的是 "+luci-base +socat +unzip"，这里转成 "luci-base socat unzip"。
DEPS="$(sed -n 's/^LUCI_DEPENDS:=//p' "$SRC/Makefile" 2>/dev/null | head -n1 \
	| sed -e 's/#.*//' | tr -d '+' | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */ /g')"
[ -n "$DEPS" ] || DEPS="luci-base socat unzip"

# apk 专属的额外依赖，取自 Makefile 的 APK_EXTRA_DEPENDS（同样以 Makefile 为准）。
# 25.12 的 luci-base 只带 ucode 后端，luci 的 lua 插件还需要 lua 运行时；
# 插件里 require "nixio.fs" 还需要 nixio 绑定。这两项只在 apk 包里声明。
EXTRA="$(sed -n 's/^APK_EXTRA_DEPENDS:=//p' "$SRC/Makefile" 2>/dev/null | head -n1 \
	| sed -e 's/#.*//' | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */ /g')"
[ -n "$EXTRA" ] && DEPS="$DEPS $EXTRA"

TITLE="$(sed -n 's/^LUCI_TITLE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$TITLE" ] || TITLE="LuCI app for VNT2 web client"

URL="https://github.com/ycscg-org/luci-app-vnt2-web"
LICENSE="Apache-2.0"
MAINTAINER="ycscg"

# ---------------------------------------------------------------------------
# 一、准备 apk 工具（提供 mkpkg 子命令）
#
#   apk-tools 3.x 才带 mkpkg 和 ADB 容器；apk-tools 2.x（如 Alpine 3.22 的
#   2.14.x）只有旧格式，不能用。系统里没有 apk 时，自动取 Alpine edge 的
#   静态版 apk-tools-static，解出其中的 apk.static 放进本地缓存。
# ---------------------------------------------------------------------------
CACHE="$SELF_DIR/.apk-tools"

have_cmd() { command -v "$1" >/dev/null 2>&1; }

fetch() { # fetch <url> <输出文件>
	if have_cmd curl; then curl -fsSL --max-time 180 -o "$2" "$1"
	elif have_cmd wget; then wget -q -O "$2" "$1"
	else echo "需要 curl 或 wget 来下载 apk-tools" >&2; return 1
	fi
}

extract_static() { # extract_static <apk-tools-static.apk> <输出 apk.static>
	python3 - "$1" "$2" <<'PY'
import sys, zlib, io, tarfile
src, out = sys.argv[1], sys.argv[2]
data = open(src, 'rb').read()
pos, found = 0, False
# apk-tools-static 是 apk v2 格式：多个 gzip 流首尾相接，逐个解压找 sbin/apk.static
while pos < len(data):
    d = zlib.decompressobj(16 + zlib.MAX_WBITS)
    try:
        chunk = d.decompress(data[pos:]); chunk += d.flush()
    except Exception:
        break
    consumed = len(data[pos:]) - len(d.unused_data)
    if consumed == 0:
        break
    pos += consumed
    try:
        tf = tarfile.open(fileobj=io.BytesIO(chunk))
    except Exception:
        continue
    for m in tf.getmembers():
        if m.isfile() and m.name.endswith('apk.static'):
            with open(out, 'wb') as f:
                f.write(tf.extractfile(m).read())
            found = True
    if found:
        break
if not found:
    sys.exit(1)
PY
}

APK=""
if have_cmd apk; then
	APK="$(command -v apk)"
else
	mkdir -p "$CACHE"
	if [ ! -x "$CACHE/apk.static" ]; then
		BASE="https://dl-cdn.alpinelinux.org/alpine/edge/main/x86_64"
		echo "本地没有 apk 工具，尝试从 $BASE 获取 apk-tools-static ..."
		NAME="$( (fetch "$BASE/" /dev/stdout) 2>/dev/null \
			| grep -o 'apk-tools-static-[0-9][0-9A-Za-z._-]*\.apk' | sort -u | tail -n1)"
		[ -n "$NAME" ] || NAME="apk-tools-static-3.0.12-r0.apk"
		fetch "$BASE/$NAME" "$CACHE/$NAME"
		have_cmd python3 || { echo "需要 python3 来解出 apk.static" >&2; exit 1; }
		extract_static "$CACHE/$NAME" "$CACHE/apk.static"
		chmod 755 "$CACHE/apk.static"
		rm -f "$CACHE/$NAME"
	fi
	APK="$CACHE/apk.static"
fi

# 生成包内文件属主必须是 root:root；apk.static 是静态二进制，
# fakeroot 的 LD_PRELOAD 对它无效，所以改用“用户命名空间里当 root”的办法：
# 以 root 运行，或用 unshare -r（无需密码），再不行才退回 sudo。
run_root() {
	if [ "$(id -u)" = 0 ]; then
		"$@"
	elif unshare -r true 2>/dev/null; then
		unshare -r "$@"
	elif have_cmd sudo; then
		sudo "$@"
	else
		echo "需要 root 权限设置文件属主：请用 sudo 运行，或安装 util-linux(unshare)" >&2
		return 1
	fi
}

# ---------------------------------------------------------------------------
# 二、搭出包内要安装的文件树
#
#   注意路径映射：仓库里的 root/ 目录对应设备的根 /，即
#   root/etc/... -> 包内 etc/...；luasrc/ 是编译后的 Lua 源码目录，
#   在源码树里由 Makefile 安装到 /usr/lib/lua/luci/ 下。
#   目录权限显式 755：默认 umask 建出来的是 700，装到设备上会进不去。
# ---------------------------------------------------------------------------
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT INT TERM

FILES="$WORK/files"
mkdir -p "$FILES/etc/config" \
         "$FILES/etc/init.d" \
         "$FILES/usr/libexec/vnt2web" \
         "$FILES/usr/lib/lua/luci/controller" \
         "$FILES/usr/lib/lua/luci/view"

chmod 755 "$FILES" "$FILES/etc" "$FILES/etc/config" "$FILES/etc/init.d" \
          "$FILES/usr" "$FILES/usr/libexec" "$FILES/usr/libexec/vnt2web" \
          "$FILES/usr/lib" "$FILES/usr/lib/lua" "$FILES/usr/lib/lua/luci" \
          "$FILES/usr/lib/lua/luci/controller" "$FILES/usr/lib/lua/luci/view"

cp -f "$SRC/root/etc/config/vnt2"                    "$FILES/etc/config/vnt2"
cp -f "$SRC/root/etc/init.d/vnt2"                    "$FILES/etc/init.d/vnt2"
cp -f "$SRC/root/usr/libexec/vnt2web/firewall.sh"    "$FILES/usr/libexec/vnt2web/firewall.sh"
cp -f "$SRC/root/usr/libexec/vnt2web/install-bin.sh" "$FILES/usr/libexec/vnt2web/install-bin.sh"
cp -f "$SRC/root/usr/libexec/vnt2web/uninstall.sh"   "$FILES/usr/libexec/vnt2web/uninstall.sh"
cp -f "$SRC/luasrc/controller/vnt2.lua"              "$FILES/usr/lib/lua/luci/controller/vnt2.lua"
cp -f "$SRC/luasrc/view/vnt2.htm"                    "$FILES/usr/lib/lua/luci/view/vnt2.htm"

chmod 644 "$FILES/etc/config/vnt2" \
          "$FILES/usr/lib/lua/luci/controller/vnt2.lua" \
          "$FILES/usr/lib/lua/luci/view/vnt2.htm"
chmod 755 "$FILES/etc/init.d/vnt2" \
          "$FILES/usr/libexec/vnt2web/firewall.sh" \
          "$FILES/usr/libexec/vnt2web/install-bin.sh" \
          "$FILES/usr/libexec/vnt2web/uninstall.sh"

# 固定时间戳：mkpkg 会把文件 mtime 写进包，cp 出来的是当下时间，
# 不统一的话同一份源码每打一次包都不一样。固定后便于核对“包内容有没有变”。
find "$FILES" -exec touch -h -d @1767225600 {} + 2>/dev/null \
	|| find "$FILES" -exec touch -h -t 202601010000.00 {} + 2>/dev/null \
	|| true

# ---------------------------------------------------------------------------
# 三、安装后脚本
#
#   对应 ipk 里的 postinst：装完清掉 LuCI 的页面缓存并让 rpcd 重读，
#   否则新装的菜单要等重启才出现（沿用 ipk 版本里已在用的做法）。
#   IPKG_INSTROOT 非空表示这是离线解包构建，不要真执行。
# ---------------------------------------------------------------------------
POSTINST="$WORK/post-install.sh"
cat > "$POSTINST" <<'EOS'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
rm -f /tmp/luci-indexcache.* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
if command -v killall >/dev/null 2>&1; then
	killall -HUP rpcd 2>/dev/null
fi
exit 0
EOS

# ---------------------------------------------------------------------------
# 三之二、卸载脚本（对应 ipk 里的 prerm / postrm）
#
#   apk 的脚本类型把 deinstall 与 upgrade 分开了：升级安装走 pre/post-upgrade，
#   不会触发 deinstall 钩子，所以这里不需要判断「是不是升级」。
#
#   两个阶段仍有先后：
#     pre-deinstall   包内文件还在时执行 —— 停服务、取消开机自启
#     post-deinstall  包内文件已清掉之后执行 —— 删配置、程序、防火墙规则
#   清理逻辑只保留在 /usr/libexec/vnt2web/uninstall.sh 一份里，因此沿用与 ipk
#   相同的做法：pre-deinstall 阶段把脚本复制到 /tmp，post-deinstall 阶段调用
#   那份暂存副本（此时包内文件已被清掉，只能这样）。
# ---------------------------------------------------------------------------
PRE_DEINSTALL="$WORK/pre-deinstall.sh"
cat > "$PRE_DEINSTALL" <<'EOS'
#!/bin/sh
S=/usr/libexec/vnt2web/uninstall.sh
[ -x "$S" ] || exit 0

rm -f /tmp/vnt2web.uninstall.sh
cp -f "$S" /tmp/vnt2web.uninstall.sh 2>/dev/null
chmod 755 /tmp/vnt2web.uninstall.sh 2>/dev/null

"$S" pre
exit 0
EOS

POST_DEINSTALL="$WORK/post-deinstall.sh"
cat > "$POST_DEINSTALL" <<'EOS'
#!/bin/sh
if [ -x /tmp/vnt2web.uninstall.sh ]; then
	/tmp/vnt2web.uninstall.sh post
else
	# 没能把清理脚本暂存过来时的兜底：至少删掉配置与上传的程序
	rm -f /etc/config/vnt2 /etc/config/vnt2.apk-new /usr/bin/vnt2_web /usr/bin/vnt2_web_mini
fi
rm -f /tmp/vnt2web.uninstall.sh
exit 0
EOS

OUT="$OUTDIR/${PKG}-${PKGVER}.apk"
mkdir -p "$OUTDIR"
# 输出目录绝对化：下面会在子 shell 里 cd 进 WORK 后才写文件，
# 相对路径会被当成“相对 WORK”，包写进临时目录随即被清理。
OUTDIR="$(cd "$OUTDIR" && pwd)"
OUT="$OUTDIR/${PKG}-${PKGVER}.apk"

# ---------------------------------------------------------------------------
# 四、用 mkpkg 造包
#
#   --compat=3.0.0_pre1  ：生成最保守的 APKv3 兼容格式，兼容较早的 3.0.x
#   --compression=deflate：与 OpenWrt 官方仓库的包一致（zlib/deflate）；
#                          写成 none 包会大一倍，写成 zstd 需要设备带 libzstd
#   -I depends           ：多个依赖用空格分隔
#   -s post-install      ：安装后脚本
#   -s pre-deinstall     ：卸载开始（包内文件还在）时执行
#   -s post-deinstall    ：包内文件删完之后执行，负责清掉包清单之外的残留
#   -F files             ：从该目录收集要安装的文件（相对当前目录）
# ---------------------------------------------------------------------------
( cd "$WORK" && run_root "$APK" mkpkg \
	--no-xattrs \
	--compat=3.0.0_pre1 \
	--compression=deflate \
	-I "name:$PKG" \
	-I "version:$PKGVER" \
	-I "arch:$ARCH" \
	-I "description:$TITLE" \
	-I "url:$URL" \
	-I "license:$LICENSE" \
	-I "origin:$PKG" \
	-I "maintainer:$MAINTAINER" \
	-I "depends:$DEPS" \
	-s "post-install:$POSTINST" \
	-s "pre-deinstall:$PRE_DEINSTALL" \
	-s "post-deinstall:$POST_DEINSTALL" \
	-F files \
	-o "$OUT" )

echo "已生成：$OUT"
echo

# ---------------------------------------------------------------------------
# 五、自检：把包里的元数据打出来，确认关键项没写错
# ---------------------------------------------------------------------------
echo "包内元数据："
"$APK" adbdump "$OUT" 2>/dev/null | sed -n '1,30p' || echo "（adbdump 不可用，已跳过）"
