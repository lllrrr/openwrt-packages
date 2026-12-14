#!/bin/sh
#
# make-ipk.sh —— 不依赖 OpenWrt SDK 的 ipk 打包脚本（luci-app-vnt2-web）
#
#   本插件是纯脚本包（控制器 + 页面 + init + 三个 shell 脚本 + UCI 配置），
#   不含任何需要编译的程序，所以可以直接在电脑上打成 ipk，无需 OpenWrt 源码树。
#
#   注意：OpenWrt 的 .ipk 不是 Debian 的 ar 归档，而是
#   【一个 gzip 压缩的 tar】，里面放三个成员：
#     ./debian-binary   固定内容 2.0
#     ./data.tar.gz     实际安装的文件（顶层 ./etc/...、./usr/...）
#     ./control.tar.gz  控制信息（control、postinst、prerm、postrm、conffiles）
#   用 ar 打出来的包 opkg 会报 "pkg_init_from_file: Malformed package file"。
#
#   用法：
#     ./make-ipk.sh [输出目录]
#
set -eu

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
# 源码目录：源码与脚本分放两层时用 luci-app-vnt2-web/ 子目录；
# 把本脚本直接放进仓库根（源码就在同一层）时，用当前目录。
if [ -d "$SELF_DIR/luci-app-vnt2-web" ]; then
	SRC="$SELF_DIR/luci-app-vnt2-web"
else
	SRC="$SELF_DIR"
fi
OUTDIR="${1:-$SELF_DIR/ipk}"

PKG=luci-app-vnt2-web

[ -d "$SRC" ] || { echo "找不到源码目录：$SRC" >&2; exit 1; }

# 版本号以源码里的 Makefile 为准（单一真源）；读不到时用内置兜底值
VER="$(sed -n 's/^PKG_VERSION:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
REL="$(sed -n 's/^PKG_RELEASE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$VER" ] || VER=1.2.10
[ -n "$REL" ] || REL=1

# 依赖同样以 Makefile 的 LUCI_DEPENDS 为准（单一真源）：
# 把 "+a +b +c" 转成 control 里要的 "a, b, c"；读不到时用兜底值。
DEPS="$(sed -n 's/^LUCI_DEPENDS:=//p' "$SRC/Makefile" 2>/dev/null | head -n1 \
	| sed -e 's/#.*//' | tr -d '+' | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */, /g')"
[ -n "$DEPS" ] || DEPS="luci-base, socat, unzip"

# tar 参数：固定所有者与时间戳、按名排序，gzip 一律 -n（不带时间戳），
# 这样同一份源码每次打出来的 ipk 逐字节相同，便于核对“包内容有没有变”。
# 时间戳用 @epoch 这种不含空格的写法：TAROPT 后面是 $TAROPT 展开（不加引号），
# 写成 "2026-01-01 00:00:00" 会被 shell 按空格拆成两段，tar 会把 00:00:00
# 当成一个待打包的文件名而报 "Cannot stat"。
TAROPT="--format=gnu --numeric-owner --owner=0 --group=0 --sort=name --mtime=@1767225600"

mkdir -p "$OUTDIR"
# 输出目录绝对化：打包那步在子 shell 里 cd 进 WORK 后才重定向，
# 相对路径会变成“相对 WORK”，包会写进临时目录随后被清理。
OUTDIR="$(cd "$OUTDIR" && pwd)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT INT TERM

# ---------------------------------------------------------------------------
# data：实际安装的文件。目录权限显式设为 755 —— 用默认 umask 建出来的目录是 700，
# 装到设备上会变成一堆进不去的目录。
# ---------------------------------------------------------------------------
DATA="$WORK/data"
mkdir -p "$DATA/usr/lib/lua/luci/controller" \
         "$DATA/usr/lib/lua/luci/view" \
         "$DATA/etc/config" \
         "$DATA/etc/init.d" \
         "$DATA/usr/libexec/vnt2web"

chmod 755 "$DATA" "$DATA/usr" "$DATA/usr/lib" "$DATA/usr/lib/lua" "$DATA/usr/lib/lua/luci" \
          "$DATA/usr/lib/lua/luci/controller" "$DATA/usr/lib/lua/luci/view" \
          "$DATA/etc" "$DATA/etc/config" "$DATA/etc/init.d" \
          "$DATA/usr/libexec" "$DATA/usr/libexec/vnt2web"

cp -f "$SRC/luasrc/controller/vnt2.lua" "$DATA/usr/lib/lua/luci/controller/vnt2.lua"
cp -f "$SRC/luasrc/view/vnt2.htm"       "$DATA/usr/lib/lua/luci/view/vnt2.htm"

cp -f "$SRC/root/etc/config/vnt2"                    "$DATA/etc/config/vnt2"
cp -f "$SRC/root/etc/init.d/vnt2"                    "$DATA/etc/init.d/vnt2"
cp -f "$SRC/root/usr/libexec/vnt2web/firewall.sh"    "$DATA/usr/libexec/vnt2web/firewall.sh"
cp -f "$SRC/root/usr/libexec/vnt2web/install-bin.sh" "$DATA/usr/libexec/vnt2web/install-bin.sh"
cp -f "$SRC/root/usr/libexec/vnt2web/uninstall.sh"   "$DATA/usr/libexec/vnt2web/uninstall.sh"

chmod 644 "$DATA/usr/lib/lua/luci/controller/vnt2.lua" \
          "$DATA/usr/lib/lua/luci/view/vnt2.htm" \
          "$DATA/etc/config/vnt2"
chmod 755 "$DATA/etc/init.d/vnt2" \
          "$DATA/usr/libexec/vnt2web/firewall.sh" \
          "$DATA/usr/libexec/vnt2web/install-bin.sh" \
          "$DATA/usr/libexec/vnt2web/uninstall.sh"

# Installed-Size：按已安装文件的总字节数换算成 KB
isize="$(du -sk "$DATA" | awk '{print $1}')"

# 打成 data.tar.gz（顶层用 ./ 结构）
( cd "$DATA" && tar $TAROPT -cf - . | gzip -n - > "$WORK/data.tar.gz" )

# ---------------------------------------------------------------------------
# control：控制信息
# ---------------------------------------------------------------------------
CTRL="$WORK/control"
mkdir -p "$CTRL"
chmod 755 "$CTRL"

cat > "$CTRL/control" <<EOF
Package: $PKG
Version: $VER-$REL
Depends: $DEPS
Source: package/$PKG
SourceName: $PKG
License: Apache-2.0
Section: luci
Architecture: all
Installed-Size: $isize
Description: LuCI app for VNT2 web client (upload and control)
 在 LuCI 中启停并管理自带网页后台的 vnt2_web（完整版）与 vnt2_web_mini（精简版）：
 可上传单个程序文件，或直接把上游按架构发行的整包 zip 交给设备端自动提取所需程序，
 切换当前使用的版本，启停服务并设置开机自启，给出带固定令牌的网页后台入口（支持一键更换
 令牌），并为虚拟网卡建立独立的防火墙区域与转发规则，让组网后的其它节点能访问本路由器的
 局域网子网。
EOF

# /etc/config/vnt2 登记为配置文件：升级覆盖安装时保留用户改过的设置。
# 包内新增的选项在旧配置里可能不存在，脚本读取时都带默认值，因此不必重写配置。
cat > "$CTRL/conffiles" <<'EOF'
/etc/config/vnt2
EOF

cat > "$CTRL/postinst" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
rm -f /tmp/luci-indexcache.* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
if command -v killall >/dev/null 2>&1; then
	killall -HUP rpcd 2>/dev/null
fi
exit 0
EOF
chmod 755 "$CTRL/postinst"

# ---------------------------------------------------------------------------
# 卸载钩子：prerm / postrm
#
#   本插件在运行期间还会往 /etc/config、/usr/bin、/etc/vnt2 以及 firewall 里写东西，
#   这些都不在包清单里，包管理器不会删：prerm 负责「停」，postrm 负责「清」。
#   两者都调用 /usr/libexec/vnt2web/uninstall.sh，真正的清理逻辑只保留那一份。
#
#   为什么 postrm 要先把脚本复制到 /tmp：
#     opkg 的执行顺序是 prerm -> 删除包内数据文件 -> postrm。
#     到 postrm 时 /usr/libexec/vnt2web/uninstall.sh 已经被删掉了，只能执行暂存副本。
#
#   为什么两个脚本都要判断「是不是升级」：
#     opkg 升级覆盖安装时同样会调用旧包的 prerm 与 postrm（传参 "upgrade 新版本"，
#     并把环境变量 PKG_UPGRADE 置 1）。不判断的话，每次升级都会把用户的配置删掉。
# ---------------------------------------------------------------------------
cat > "$CTRL/prerm" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
case "${1:-}" in upgrade) exit 0 ;; esac
[ "${PKG_UPGRADE:-}" = "1" ] && exit 0

S=/usr/libexec/vnt2web/uninstall.sh
[ -x "$S" ] || exit 0

# 暂存到 /tmp，供后面执行的 postrm 使用（那时包内文件已经没了）
rm -f /tmp/vnt2web.uninstall.sh
cp -f "$S" /tmp/vnt2web.uninstall.sh 2>/dev/null
chmod 755 /tmp/vnt2web.uninstall.sh 2>/dev/null

"$S" pre
exit 0
EOF
chmod 755 "$CTRL/prerm"

cat > "$CTRL/postrm" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
case "${1:-}" in upgrade) exit 0 ;; esac
[ "${PKG_UPGRADE:-}" = "1" ] && exit 0

# 升级时旧包的 postrm 先于文件删除执行，此刻 init 脚本还在，据此再挡一道
[ -e /etc/init.d/vnt2 ] && exit 0

if [ -x /tmp/vnt2web.uninstall.sh ]; then
	/tmp/vnt2web.uninstall.sh post
else
	# prerm 没能把清理脚本暂存过来时的兜底：至少删掉配置与上传的程序
	rm -f /etc/config/vnt2 /etc/config/vnt2-opkg /usr/bin/vnt2_web /usr/bin/vnt2_web_mini
fi
rm -f /tmp/vnt2web.uninstall.sh
exit 0
EOF
chmod 755 "$CTRL/postrm"

( cd "$CTRL" && tar $TAROPT -cf - . | gzip -n - > "$WORK/control.tar.gz" )

# ---------------------------------------------------------------------------
# 收尾：debian-binary + 两个 tar.gz，再整体 gzip 成 ipk
# ---------------------------------------------------------------------------
printf '2.0\n' > "$WORK/debian-binary"
chmod 644 "$WORK/debian-binary"

OUT="$OUTDIR/${PKG}_${VER}-${REL}_all.ipk"
( cd "$WORK" && tar $TAROPT -cf - ./debian-binary ./data.tar.gz ./control.tar.gz | gzip -n - > "$OUT" )

echo "已生成：$OUT"
echo "内容清单："
tar tzf "$OUT"
