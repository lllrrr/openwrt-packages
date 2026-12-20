#!/bin/sh
#
# make-src.sh —— 打可分发的源码包（luci-app-vnt1）
#
#   包内顶层目录固定为 luci-app-vnt1，**不带版本号**：
#     - 解压后可直接放进 SDK 的 package/ 目录编译；
#     - 也可以整份覆盖到 git 工作区，不会因为目录名不同而多出一层。
#   版本号只出现在压缩包的文件名上。
#
#   用法：
#     ./make-src.sh [输出目录]     默认输出到脚本所在目录
#
#   说明：脚本用 GNU tar 的 --sort=name / --mtime 固定打包顺序与时间戳，
#   gzip 用 -n 去掉时间戳，因此同一份源码重复打包逐字节一致，便于核对
#   “这次到底改了没有”。在 Linux（GNU tar）上直接运行即可。
#
set -eu

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"

# 源码目录：源码与脚本分放两层时用 luci-app-vnt1/ 子目录；
# 把脚本放进仓库根（源码就在同一层）时，用当前目录。
if [ -d "$SELF_DIR/luci-app-vnt1" ]; then
	SRC="$SELF_DIR/luci-app-vnt1"
else
	SRC="$SELF_DIR"
fi
OUTDIR="${1:-$SELF_DIR}"

PKG=luci-app-vnt1

[ -f "$SRC/Makefile" ] || { echo "找不到源码目录（缺少 Makefile）：$SRC" >&2; exit 1; }

# 版本号以源码里的 Makefile 为准（单一真源）
VER="$(sed -n 's/^PKG_VERSION:=//p' "$SRC/Makefile" | head -n1)"
[ -n "$VER" ] || VER=0

# 固定所有者与时间戳、按名排序，保证可复现
TAROPT="--format=gnu --numeric-owner --sort=name --mtime=@1767225600"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT INT TERM

DST="$WORK/$PKG"
mkdir -p "$DST/luasrc/controller" "$DST/luasrc/model/cbi" "$DST/luasrc/view/vnt1" \
         "$DST/root/etc/config" "$DST/root/etc/init.d" \
         "$DST/root/etc/uci-defaults" "$DST/root/usr/bin"

# 逐个显式列出要进包的文件：ipk/、apk/、历史压缩包、编辑器临时文件都不会被带进去。
cp -f "$SRC/Makefile" "$DST/Makefile"
cp -f "$SRC/README.md" "$DST/README.md"

# 仓库自带的打包脚本与忽略清单，有就一起放进去（没有也不报错）
for f in .gitignore make-ipk.sh make-src.sh make-apk.sh push-to-github.sh; do
	if [ -f "$SRC/$f" ]; then
		cp -f "$SRC/$f" "$DST/$f"
		case "$f" in
			*.sh) chmod 755 "$DST/$f" ;;
		esac
	fi
done

# GitHub 云编译工作流（有就一起放进去，没有也不报错）
if [ -f "$SRC/.github/workflows/main.yml" ]; then
	mkdir -p "$DST/.github/workflows"
	cp -f "$SRC/.github/workflows/main.yml" "$DST/.github/workflows/main.yml"
	chmod 644 "$DST/.github/workflows/main.yml"
fi

cp -f "$SRC/luasrc/controller/vnt1.lua" "$DST/luasrc/controller/vnt1.lua"

cp -f "$SRC/luasrc/model/cbi/vnt1.lua"     "$DST/luasrc/model/cbi/vnt1.lua"
cp -f "$SRC/luasrc/model/cbi/vnt1_log.lua" "$DST/luasrc/model/cbi/vnt1_log.lua"
cp -f "$SRC/luasrc/model/cbi/vnt1_log2.lua" "$DST/luasrc/model/cbi/vnt1_log2.lua"

for v in vnt-cli_log vnt_all vnt_cmd vnt_info vnt_list vnt_route vnt_status vnts_log; do
	cp -f "$SRC/luasrc/view/vnt1/$v.htm" "$DST/luasrc/view/vnt1/$v.htm"
done

cp -f "$SRC/root/etc/config/vnt1"            "$DST/root/etc/config/vnt1"
cp -f "$SRC/root/etc/init.d/vnt1"            "$DST/root/etc/init.d/vnt1"
cp -f "$SRC/root/etc/uci-defaults/luci-vnt1" "$DST/root/etc/uci-defaults/luci-vnt1"
cp -f "$SRC/root/usr/bin/vnt1-watchdog"      "$DST/root/usr/bin/vnt1-watchdog"

# 权限固定：数据文件 644，可执行脚本 755
chmod 644 "$DST/Makefile" "$DST/README.md" \
          "$DST/luasrc/controller/vnt1.lua" \
          "$DST/luasrc/model/cbi/vnt1.lua" \
          "$DST/luasrc/model/cbi/vnt1_log.lua" \
          "$DST/luasrc/model/cbi/vnt1_log2.lua" \
          "$DST/root/etc/config/vnt1"
chmod 644 "$DST"/luasrc/view/vnt1/*.htm
chmod 755 "$DST/root/etc/init.d/vnt1" \
          "$DST/root/etc/uci-defaults/luci-vnt1" \
          "$DST/root/usr/bin/vnt1-watchdog"

mkdir -p "$OUTDIR"
# 输出目录必须绝对化：下面在子 shell 里 cd 进 WORK 之后才做重定向，
# 相对路径会被当成“相对 WORK”，包写进临时目录随即被清理。
OUTDIR="$(cd "$OUTDIR" && pwd)"
OUT="$OUTDIR/${PKG}-${VER}-src.tar.gz"

# 打包时进入 WORK，只打这一个顶层目录，绝不把 WORK 的随机路径写进包里。
# 成员名特意不带 "./" 前缀（写成 $PKG 而不是 ./$PKG）：GNU tar 的
# --strip-components 按路径分量计数，带 "./" 时第一层分量是那个点，
# 用户执行 --strip-components=1 覆盖到已有工作区时会平白多出一层目录。
( cd "$WORK" && tar $TAROPT -cf - "$PKG" | gzip -n - > "$OUT" )

echo "已生成：$OUT"
echo "包内顶层目录：$PKG（不带版本号，解压即可用）"
echo "内容清单："
tar tzf "$OUT"
