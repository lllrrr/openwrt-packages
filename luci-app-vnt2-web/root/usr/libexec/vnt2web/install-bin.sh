#!/bin/sh
#
# install-bin.sh —— 把上传上来的文件装成指定的 vnt2 程序
#
#   用法：
#     install-bin.sh <源文件> <目标程序名>
#       目标程序名只能是 vnt2_web 或 vnt2_web_mini
#
#   源文件有两种形态，自动识别：
#     · Linux 可执行文件（ELF 魔数）  —— 直接装
#     · 上游发行的整包 zip             —— 只取出目标程序这一个成员装进来
#
#   为什么用 zip 也要省着来：
#     上游每个架构发一个 zip，里面同时有 vnt2_web、vnt2_web_mini、vnt2_cli、
#     vnt2_cli_mini、vnt2_ctrl 五个程序，全解开要十几 MB，小闪存装不下。
#     这里只把用得到的那一个成员写进 /usr/bin，其余成员从头到尾不落盘，
#     所以占用与"自己先解压再传单个文件"完全一样。
#
#   退出码：
#     0 成功；2 参数不对；3 临时目录不可用；4 缺少 unzip；
#     5 压缩包里没有目标程序；6 不是可执行文件也不是压缩包；7 写入失败
#
set -u

SRC="${1:-}"
NAME="${2:-}"

PROG_DIR=/usr/bin

# 源文件转成绝对路径：下面要切到临时目录去解压，相对路径到那时就失效了
if [ -n "$SRC" ]; then
	ABS="$(readlink -f "$SRC" 2>/dev/null)"
	[ -n "$ABS" ] && SRC="$ABS"
fi

# 上传上来的源文件是 /tmp 里的临时文件，无论成功失败都清掉，别留在闪存里
TMPDIR=""
cleanup() {
	[ -n "$TMPDIR" ] && rm -rf "$TMPDIR"
	[ -n "$SRC" ] && rm -f "$SRC"
	:
}
trap cleanup EXIT INT TERM

case "$NAME" in
	vnt2_web|vnt2_web_mini) ;;
	*) echo "不允许的程序名：$NAME" >&2; exit 2 ;;
esac

if [ ! -f "$SRC" ]; then
	echo "没有收到上传的文件（$SRC）" >&2
	exit 2
fi

# 判断文件头，用来认 ELF 与 zip。
#
#   不要用 od / hexdump：OpenWrt 自带的 busybox 默认没有编入 od
#   （BUSYBOX_DEFAULT_OD 为 n），照那种写法会读到空串，把正常的程序文件
#   误判成"既不是可执行程序也不是压缩包"，上传必定失败。这里直接读 4 个
#   字节与已知魔数比对：dd 是 busybox 默认编入的，且 ELF 与 zip 的魔数都
#   不含 NUL 字节，命令替换不会把它们截断。
MAGIC_ELF="$(printf '\177ELF')"

# 读取文件头 4 个字节（原样，不做任何格式化）
head4() {
	dd if="$1" bs=4 count=1 2>/dev/null
}

# 是不是 ELF 可执行文件
is_elf() {
	[ "$(head4 "$1")" = "$MAGIC_ELF" ]
}

# 是不是 zip（头两字节为 PK）
is_zip() {
	local m
	m="$(head4 "$1")"
	[ "${m#PK}" != "$m" ]
}

INST="$SRC"

if ! is_elf "$INST"; then
	# 不是 ELF，那必须是个 zip
	if ! is_zip "$INST"; then
		echo "这个文件既不是 Linux 可执行程序，也不是压缩包，请确认上传的是与路由器架构匹配的 vnt2_web / vnt2_web_mini，或上游发行的整包 zip" >&2
		exit 6
	fi

	if ! command -v unzip >/dev/null 2>&1; then
		echo "上传的是压缩包，但系统里没有 unzip：请先执行 opkg install unzip，或在电脑上解压后只上传所需的那个程序文件" >&2
		exit 4
	fi

	# 列出压缩包里的成员，按"最后一段文件名"精确匹配目标程序。
	# 优先用 zipinfo 形式（只列成员名，最干净）；不支持时退回解析 unzip -l 的列表。
	# 上游包里的成员是平铺的（没有目录），这里仍按 basename 比较，
	# 万一以后带了目录层级也一样能取到。
	LIST="$(unzip -Z1 "$SRC" 2>/dev/null)"
	[ -z "$LIST" ] && LIST="$(unzip -l "$SRC" 2>/dev/null | awk 'NF >= 1 && $1 ~ /^[0-9]+$/ { print $NF }')"

	MEMBER=""
	for m in $LIST; do
		case "${m##*/}" in
			"$NAME") MEMBER="$m"; break ;;
		esac
	done

	if [ -z "$MEMBER" ]; then
		echo "这个压缩包里没有 $NAME。请确认下载的是与路由器架构匹配的整包（文件名形如 vnt2-mipsel-unknown-linux-musl-x.y.z.zip）" >&2
		exit 5
	fi

	TMPDIR="$(mktemp -d /tmp/vnt2zip.XXXXXX 2>/dev/null)" || {
		echo "/tmp 里无法建立临时目录（存储空间不足？）" >&2
		exit 3
	}

	# -j 表示不保留目录层级：只把选中的这一个成员解出来
	if ! ( cd "$TMPDIR" && unzip -o -j "$SRC" "$MEMBER" >/dev/null 2>&1 ); then
		echo "解压 $MEMBER 失败：压缩包可能已损坏" >&2
		exit 5
	fi

	INST="$TMPDIR/${MEMBER##*/}"
fi

if ! is_elf "$INST"; then
	echo "取出的文件不是 Linux 可执行文件（ELF），请确认下载的是 Linux 版程序" >&2
	exit 6
fi

# 同目录先写 .new 再改名：改名是原子操作，即使程序正在运行也能安全替换
if ! cp -f "$INST" "$PROG_DIR/$NAME.new" 2>/dev/null; then
	echo "写入 $PROG_DIR/$NAME 失败，可能是路由器存储空间不足" >&2
	exit 7
fi
chmod 755 "$PROG_DIR/$NAME.new" 2>/dev/null
if ! mv -f "$PROG_DIR/$NAME.new" "$PROG_DIR/$NAME" 2>/dev/null; then
	rm -f "$PROG_DIR/$NAME.new" 2>/dev/null
	echo "替换 $PROG_DIR/$NAME 失败" >&2
	exit 7
fi

exit 0
