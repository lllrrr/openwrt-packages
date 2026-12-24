#!/bin/sh
#
# make-ipk.sh —— 不依赖 OpenWrt SDK 的 ipk 打包脚本（luci-app-vnt1）
#
#   本插件是纯脚本包（Lua 控制器 + CBI 模型 + htm 视图 + init 脚本 + 看门狗 + UCI 配置），
#   不含任何需要编译的程序，所以可以直接在电脑上打成 ipk，无需 OpenWrt 源码树。
#
#   注意：OpenWrt 的 .ipk 不是 Debian 的 ar 归档，而是
#   【一个 gzip 压缩的 tar】，里面放三个成员：
#     ./debian-binary   固定内容 2.0
#     ./data.tar.gz     实际安装的文件（顶层 ./etc/...、./usr/...）
#     ./control.tar.gz  控制信息（control、postinst、prerm）
#   用 ar 打出来的包 opkg 会报 "pkg_init_from_file: Malformed package file"。
#
#   用法：
#     ./make-ipk.sh [输出目录]      # 默认输出到本目录下的 ipk/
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
OUTDIR="${1:-$SELF_DIR/ipk}"

# 包名以 Makefile 的 PKG_NAME 为准（单一真源）
PKG="$(sed -n 's/^PKG_NAME:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$PKG" ] || PKG=luci-app-vnt1
[ -d "$SRC" ] || { echo "找不到源码目录：$SRC" >&2; exit 1; }

# 版本号同样以源码里的 Makefile 为准；读不到时用内置兜底值
VER="$(sed -n 's/^PKG_VERSION:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
REL="$(sed -n 's/^PKG_RELEASE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$VER" ] || VER=1.2.16
[ -n "$REL" ] || REL=1

# 依赖以 Makefile 的 LUCI_DEPENDS 为准（单一真源）：
# 把 "+a +b" 转成 control 里要的 "a, b"；读不到时用兜底值。
DEPS="$(sed -n 's/^LUCI_DEPENDS:=//p' "$SRC/Makefile" 2>/dev/null | head -n1 \
	| sed -e 's/#.*//' | tr -d '+' | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */, /g')"
[ -n "$DEPS" ] || DEPS="kmod-tun, luci-compat"

TITLE="$(sed -n 's/^LUCI_TITLE:=//p' "$SRC/Makefile" 2>/dev/null | head -n1)"
[ -n "$TITLE" ] || TITLE="LuCI support for vnt (with watchdog)"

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
#
# 路径映射（与 luci.mk 的规则一致）：
#   luasrc/controller/ -> /usr/lib/lua/luci/controller/
#   luasrc/model/cbi/  -> /usr/lib/lua/luci/model/cbi/
#   luasrc/view/vnt1/  -> /usr/lib/lua/luci/view/vnt1/
#   root/              -> /（etc、usr 直接落到设备根下）
# ---------------------------------------------------------------------------
DATA="$WORK/data"
mkdir -p "$DATA/usr/lib/lua/luci/controller" \
         "$DATA/usr/lib/lua/luci/model/cbi" \
         "$DATA/usr/lib/lua/luci/view/vnt1" \
         "$DATA/etc/config" \
         "$DATA/etc/init.d" \
         "$DATA/etc/uci-defaults" \
         "$DATA/usr/bin"

chmod 755 "$DATA" \
          "$DATA/usr" "$DATA/usr/bin" \
          "$DATA/usr/lib" "$DATA/usr/lib/lua" "$DATA/usr/lib/lua/luci" \
          "$DATA/usr/lib/lua/luci/controller" "$DATA/usr/lib/lua/luci/model" \
          "$DATA/usr/lib/lua/luci/model/cbi" "$DATA/usr/lib/lua/luci/view" \
          "$DATA/usr/lib/lua/luci/view/vnt1" \
          "$DATA/etc" "$DATA/etc/config" "$DATA/etc/init.d" "$DATA/etc/uci-defaults"

# ---- Lua 控制器 ----
cp -f "$SRC/luasrc/controller/vnt1.lua" "$DATA/usr/lib/lua/luci/controller/vnt1.lua"

# ---- CBI 模型（主配置页、客户端日志页、服务端日志页）----
cp -f "$SRC/luasrc/model/cbi/vnt1.lua"     "$DATA/usr/lib/lua/luci/model/cbi/vnt1.lua"
cp -f "$SRC/luasrc/model/cbi/vnt1_log.lua" "$DATA/usr/lib/lua/luci/model/cbi/vnt1_log.lua"
cp -f "$SRC/luasrc/model/cbi/vnt1_log2.lua" "$DATA/usr/lib/lua/luci/model/cbi/vnt1_log2.lua"

# ---- htm 视图（逐个显式列出，避免把编辑器临时文件带进包）----
for v in vnt-cli_log vnt_all vnt_cmd vnt_info vnt_list vnt_route vnt_status vnts_log; do
	cp -f "$SRC/luasrc/view/vnt1/$v.htm" "$DATA/usr/lib/lua/luci/view/vnt1/$v.htm"
done

# ---- root/ 下的运行期文件 ----
cp -f "$SRC/root/etc/config/vnt1"              "$DATA/etc/config/vnt1"
cp -f "$SRC/root/etc/init.d/vnt1"              "$DATA/etc/init.d/vnt1"
cp -f "$SRC/root/etc/uci-defaults/luci-vnt1"   "$DATA/etc/uci-defaults/luci-vnt1"
cp -f "$SRC/root/usr/bin/vnt1-watchdog"        "$DATA/usr/bin/vnt1-watchdog"
# ---- 权限：数据文件 644，可执行脚本 755 ----
chmod 644 "$DATA/usr/lib/lua/luci/controller/vnt1.lua" \
          "$DATA/usr/lib/lua/luci/model/cbi/vnt1.lua" \
          "$DATA/usr/lib/lua/luci/model/cbi/vnt1_log.lua" \
          "$DATA/usr/lib/lua/luci/model/cbi/vnt1_log2.lua" \
          "$DATA/etc/config/vnt1"
chmod 644 "$DATA"/usr/lib/lua/luci/view/vnt1/*.htm
chmod 755 "$DATA/etc/init.d/vnt1" \
          "$DATA/etc/uci-defaults/luci-vnt1" \
          "$DATA/usr/bin/vnt1-watchdog"

# Installed-Size：按已安装文件的总字节数换算成 KB
isize="$(du -sk "$DATA" | awk '{print $1}')"

# 打成 data.tar.gz（顶层用 ./ 结构）
( cd "$DATA" && tar $TAROPT -cf - . | gzip -n - > "$WORK/data.tar.gz" )

# ---------------------------------------------------------------------------
# control：控制信息
#
#   不声明 conffiles：与 Makefile 里既有的做法保持一致 —— 配置的保留交给
#   prerm/postinst 这一对钩子（卸载时把 /etc/config/vnt1 备份到 /tmp，
#   再次安装时恢复），因此这里不再额外登记 conffiles，
#   免得两套机制叠加。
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
Description: $TITLE
 在 LuCI 中配置并运行 vnt 客户端（vnt-cli）与服务端（vnts），并在客户端侧提供看门狗：
 定时读取 vnt-cli 的连接状态，发现服务端重启后客户端卡在 Connecting 状态时自动重启客户端
 恢复连接；支持连接状态、ping、两者兼顾三种检测方式，支持指数退避（15→30→60→120→240→480 秒封顶）。
EOF

# postinst：内容与 Makefile 中的 Package/$(PKG_NAME)/postinst 一致，
# 另外补上首次安装时执行 uci-defaults 与清理 LuCI 缓存（菜单即时出现）。
# IPKG_INSTROOT 非空表示这是离线解包构建（Image 构建时），此时不执行这些动作。
cat > "$CTRL/postinst" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
[ -x /etc/init.d/vnt1 ] || chmod +x /etc/init.d/vnt1
[ -x /usr/bin/vnt1-watchdog ] || chmod +x /usr/bin/vnt1-watchdog
if [ -f /tmp/vnt1_backup ] ; then
  echo "发现vnt备份配置文件/tmp/vnt1_backup，开始恢复到/etc/config/vnt1"
  mv -f /tmp/vnt1_backup /etc/config/vnt1
fi
# 首次安装时执行 uci-defaults（登记 ucitrack、清理 LuCI 缓存），执行后按惯例删除
if [ -x /etc/uci-defaults/luci-vnt1 ]; then
	/etc/uci-defaults/luci-vnt1 >/dev/null 2>&1
	rm -f /etc/uci-defaults/luci-vnt1
fi
rm -f /tmp/luci-indexcache.* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
# 插件升级会替换 /etc/init.d/vnt1 与看门狗脚本，正在运行的实例仍是旧脚本拉起的，
# 这里主动重启一次，避免“插件升级了、必须手工点重启才生效”。
# 重启放到后台并延迟执行，不同步等待：钩子同步等待期间可能被安装前端或安装超时
# 机制发送 SIGTERM，opkg 便报 “Child killed by signal 15 / ...postinst returned -1”。
if [ -x /etc/init.d/vnt1 ] && [ "$(uci -q get vnt1.@vnt-cli[0].enabled)" = "1" ]; then
	if command -v setsid >/dev/null 2>&1; then
		setsid sh -c 'sleep 3; /etc/init.d/vnt1 restart' >/dev/null 2>&1 &
	else
		( sleep 3; /etc/init.d/vnt1 restart ) >/dev/null 2>&1 &
	fi
fi
exit 0
EOF
chmod 755 "$CTRL/postinst"

# prerm：内容与 Makefile 中的 Package/$(PKG_NAME)/prerm 一致 ——
# 卸载（含升级覆盖安装）时先把配置挪到 /tmp，避免用户设置丢失。
cat > "$CTRL/prerm" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
if [ -f /etc/config/vnt1 ] ; then
  echo "备份vnt配置文件/etc/config/vnt1到/tmp/vnt1_backup"
  echo "不重启设备之前再次安装luci-app-vnt1 配置不丢失,不用重新配置"
  mv -f /etc/config/vnt1 /tmp/vnt1_backup
fi
exit 0
EOF
chmod 755 "$CTRL/prerm"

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
