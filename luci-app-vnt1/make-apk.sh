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
#   本插件是纯脚本包（Lua 控制器 + CBI 模型 + htm 视图 + init 脚本 + 看门狗 + UCI 配置），
#   不含需要编译的程序，所以可以不打 OpenWrt SDK，直接用 apk 官方自带的
#   mkpkg 子命令在本地把包造出来。生成的就是设备端 apk 能直接安装的 ADB 格式，
#   与官方仓库里的 .apk 同一种容器（同为 "ADBd" 头、deflate 压缩）。
#
#   关于签名：apk 默认只信任官方密钥签名的包。本地自造的包没有签名，
#   安装时要显式放行（相当于 ipk 时代的“来源不受信”）：
#     apk add --allow-untrusted /tmp/luci-app-vnt1-*.apk
#
#   用法：
#     ./make-apk.sh [输出目录]      # 默认输出到本目录下的 apk/
#
set -eu

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
# 源码目录：脚本放在仓库根、与源码同层时用当前目录；
# 源码与脚本分放两层时用 luci-app-vnt1/ 子目录。
if [ -d "$SELF_DIR/luci-app-vnt1" ]; then
	SRC="$SELF_DIR/luci-app-vnt1"
else
	SRC="$SELF_DIR"
fi
OUTDIR="${1:-$SELF_DIR/apk}"

PKG="$(sed -n 's/^PKG_NAME:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$PKG" ] || PKG=luci-app-vnt1
ARCH=noarch

[ -d "$SRC" ] || { echo "找不到源码目录：$SRC" >&2; exit 1; }

# 版本号以源码里的 Makefile 为准（单一真源）；读不到时用内置兜底值。
# apk 的版本写法是 <版本>-r<修订>（如 1.2.16-r1），与 ipk 的 1.2.16-1 不同。
VER="$(sed -n 's/^PKG_VERSION:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
REL="$(sed -n 's/^PKG_RELEASE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$VER" ] || VER=1.2.16
[ -n "$REL" ] || REL=1
PKGVER="${VER}-r${REL}"

# 依赖同样以 Makefile 的 LUCI_DEPENDS 为准（单一真源）。
# apk 的 depend 列表用【空格】分隔（逗号分隔会被当成一个包名）；
# Makefile 里写的是 "+kmod-tun +luci-compat"，这里转成 "kmod-tun luci-compat"。
DEPS="$(sed -n 's/^LUCI_DEPENDS:=//p' "$SRC/Makefile" 2>/dev/null | head -n1 \
	| sed -e 's/#.*//' | tr -d '+' | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */ /g')"
[ -n "$DEPS" ] || DEPS="kmod-tun luci-compat"

# apk 专属的额外依赖，取自 Makefile 的 APK_EXTRA_DEPENDS（同样以 Makefile 为准）。
# 25.12 的 luci-base 只带 ucode 后端，luci 的 lua 插件还需要 lua 运行时；
# 控制器和视图里 require "nixio" 还需要 luci-lib-nixio。这两项只在 apk 包里声明，
# 不进 LUCI_DEPENDS，避免影响 24.10 及更早 opkg 固件上的安装。
EXTRA="$(sed -n 's/^APK_EXTRA_DEPENDS:=//p' "$SRC/Makefile" 2>/dev/null | head -n1 \
	| sed -e 's/#.*//' | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */ /g')"
[ -n "$EXTRA" ] && DEPS="$DEPS $EXTRA"

TITLE="$(sed -n 's/^LUCI_TITLE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$TITLE" ] || TITLE="LuCI support for vnt (with watchdog)"

URL="https://github.com/ycscg/luci-app-vnt1"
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
# 以 root 运行，或用 unshare -r（无需密码）。
run_root() {
	if [ "$(id -u)" = 0 ]; then
		"$@"
	elif unshare -r true 2>/dev/null; then
		unshare -r "$@"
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
mkdir -p "$FILES/usr/lib/lua/luci/controller" \
         "$FILES/usr/lib/lua/luci/model/cbi" \
         "$FILES/usr/lib/lua/luci/view/vnt1" \
         "$FILES/etc/config" \
         "$FILES/etc/init.d" \
         "$FILES/etc/uci-defaults" \
         "$FILES/usr/bin"

chmod 755 "$FILES" "$FILES/etc" "$FILES/etc/config" "$FILES/etc/init.d" \
          "$FILES/etc/uci-defaults" "$FILES/usr" "$FILES/usr/bin" \
          "$FILES/usr/lib" "$FILES/usr/lib/lua" "$FILES/usr/lib/lua/luci" \
          "$FILES/usr/lib/lua/luci/controller" "$FILES/usr/lib/lua/luci/model" \
          "$FILES/usr/lib/lua/luci/model/cbi" "$FILES/usr/lib/lua/luci/view" \
          "$FILES/usr/lib/lua/luci/view/vnt1"

# ---- Lua 控制器 ----
cp -f "$SRC/luasrc/controller/vnt1.lua" "$FILES/usr/lib/lua/luci/controller/vnt1.lua"

# ---- CBI 模型 ----
cp -f "$SRC/luasrc/model/cbi/vnt1.lua"     "$FILES/usr/lib/lua/luci/model/cbi/vnt1.lua"
cp -f "$SRC/luasrc/model/cbi/vnt1_log.lua" "$FILES/usr/lib/lua/luci/model/cbi/vnt1_log.lua"
cp -f "$SRC/luasrc/model/cbi/vnt1_log2.lua" "$FILES/usr/lib/lua/luci/model/cbi/vnt1_log2.lua"

# ---- htm 视图 ----
for v in vnt-cli_log vnt_all vnt_cmd vnt_info vnt_list vnt_route vnt_status vnts_log; do
	cp -f "$SRC/luasrc/view/vnt1/$v.htm" "$FILES/usr/lib/lua/luci/view/vnt1/$v.htm"
done

# ---- root/ 运行期文件 ----
cp -f "$SRC/root/etc/config/vnt1"              "$FILES/etc/config/vnt1"
cp -f "$SRC/root/etc/init.d/vnt1"              "$FILES/etc/init.d/vnt1"
cp -f "$SRC/root/etc/uci-defaults/luci-vnt1"   "$FILES/etc/uci-defaults/luci-vnt1"
cp -f "$SRC/root/usr/bin/vnt1-watchdog"        "$FILES/usr/bin/vnt1-watchdog"
chmod 644 "$FILES/etc/config/vnt1" \
          "$FILES/usr/lib/lua/luci/controller/vnt1.lua" \
          "$FILES/usr/lib/lua/luci/model/cbi/vnt1.lua" \
          "$FILES/usr/lib/lua/luci/model/cbi/vnt1_log.lua" \
          "$FILES/usr/lib/lua/luci/model/cbi/vnt1_log2.lua"
chmod 644 "$FILES"/usr/lib/lua/luci/view/vnt1/*.htm
chmod 755 "$FILES/etc/init.d/vnt1" \
          "$FILES/etc/uci-defaults/luci-vnt1" \
          "$FILES/usr/bin/vnt1-watchdog"

# 固定时间戳：mkpkg 会把文件 mtime 写进包，cp 出来的是当下时间，
# 不统一的话同一份源码每打一次包都不一样。固定后便于核对“包内容有没有变”。
find "$FILES" -exec touch -h -d @1767225600 {} + 2>/dev/null \
	|| find "$FILES" -exec touch -h -t 202601010000.00 {} + 2>/dev/null \
	|| true

# ---------------------------------------------------------------------------
# 三、安装后脚本
#
#   对应 ipk 里的 postinst：装完清掉 LuCI 的页面缓存并让 rpcd 重读，
#   否则新装的菜单要等重启才出现。
#   IPKG_INSTROOT 非空表示这是离线解包构建，不要真执行。
# ---------------------------------------------------------------------------
POSTINST="$WORK/post-install.sh"
cat > "$POSTINST" <<'EOS'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
[ -x /etc/init.d/vnt1 ] || chmod +x /etc/init.d/vnt1
[ -x /usr/bin/vnt1-watchdog ] || chmod +x /usr/bin/vnt1-watchdog
if [ -f /tmp/vnt1_backup ] ; then
  echo "发现vnt备份配置文件/tmp/vnt1_backup，开始恢复到/etc/config/vnt1"
  mv -f /tmp/vnt1_backup /etc/config/vnt1
fi
# 执行 uci-defaults，注册 ucitrack 并清理缓存
if [ -x /etc/uci-defaults/luci-vnt1 ]; then
	/etc/uci-defaults/luci-vnt1 >/dev/null 2>&1
	rm -f /etc/uci-defaults/luci-vnt1
fi
rm -f /tmp/luci-indexcache.* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
# 插件升级会替换 /etc/init.d/vnt1 与看门狗脚本，正在运行的实例仍是旧脚本拉起的，
# 这里主动重启一次，避免“插件升级了、必须手工点重启才生效”。
if [ -x /etc/init.d/vnt1 ] && [ "$(uci -q get vnt1.@vnt-cli[0].enabled)" = "1" ]; then
	/etc/init.d/vnt1 restart >/dev/null 2>&1
fi
exit 0
EOS

# ---------------------------------------------------------------------------
# 卸载钩子
#
#   pre-deinstall   包内文件还在时执行 —— 备份配置到 /tmp（与 ipk prerm 行为完全一致）
#   post-deinstall  包内文件已清掉之后执行 —— 无额外清理逻辑
# ---------------------------------------------------------------------------
PRE_DEINSTALL="$WORK/pre-deinstall.sh"
cat > "$PRE_DEINSTALL" <<'EOS'
#!/bin/sh
if [ -f /etc/config/vnt1 ] ; then
  echo "备份vnt配置文件/etc/config/vnt1到/tmp/vnt1_backup"
  mv -f /etc/config/vnt1 /tmp/vnt1_backup
fi
exit 0
EOS

POST_DEINSTALL="$WORK/post-deinstall.sh"
cat > "$POST_DEINSTALL" <<'EOS'
#!/bin/sh
exit 0
EOS

OUT="$OUTDIR/${PKG}-${PKGVER}.apk"
mkdir -p "$OUTDIR"
# 输出目录绝对化：下面在子 shell 里 cd 进 WORK 后才写文件，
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
#   -s post-deinstall    ：包内文件删完之后执行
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
