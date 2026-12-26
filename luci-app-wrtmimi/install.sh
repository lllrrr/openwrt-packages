#!/bin/sh
# =============================================================================
#  luci-app-wrtmimi 一键安装脚本（OpenWrt 25+ / apk）
#
#  一键安装（自动选最快源：握手 → 过滤 → 测速 → 最快者下载，直连兜底）：
#    wget -qO- https://cdn.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh | sh
#
#  脚本自身也可从其它 jsDelivr 镜像拉取（同路径 /gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh）：
#    https://fastly.jsdelivr.net/  https://gcore.jsdelivr.net/  https://testingcf.jsdelivr.net/
#  jsDelivr 只镜像仓库文件，不能代理 Release 元数据或 APK 资产，因此不在下方 CDN 候选源中。
#
#  参数：-n 演练、--tag <tag> 指定版本、--cdn <prefix> 指定 CDN、
#        --direct 只直连、--no-i18n 跳过中文包、-h 帮助
#  环境变量 WRTMIMI_CDN 与 --cdn 等价。
# =============================================================================

set -u

REPO="OpenSourceVision/luci-app-wrtmimi"
# 候选源："-" 代表直连 GitHub，其余为 gh 前缀代理 CDN。
SOURCES="${WRTMIMI_CDN:+$WRTMIMI_CDN -}"
SOURCES="${SOURCES:-https://gh-proxy.org/ https://v4.gh-proxy.org/ https://v6.gh-proxy.org/ https://cdn.gh-proxy.org/ https://gh-proxy.com/ https://ghfast.top/ https://ghproxy.net/ https://ghproxy.cc/ https://gh.llkk.cc/ https://ghproxy.link/ -}"
DRY=0
NO_I18N=0
TAG=""

die() { printf '错误：%s\n' "$*" >&2; exit 1; }

usage() {
	cat <<'EOF'
luci-app-wrtmimi 一键安装（OpenWrt 25+ / apk）

用法：
  wget -qO- <raw-url>/install.sh | sh [-s -- 参数...]
  sh install.sh [参数...]

参数：
  -n, --dry-run      演练：只打印动作，不下载、不安装
  --tag <tag>        指定 Release 标签，默认 latest
  --cdn <prefix>     指定 CDN 前缀（替换默认 CDN 列表，仍保留直连兜底）
  --direct           只直连 GitHub，不走 CDN
  --no-i18n          不安装中文语言包
  -h, --help         显示本帮助

选源流程：先对所有源握手，留下可达的再逐个测速，
用最快的源下载；单个安装包下载失败时按其余可达源回退。
默认候选：gh-proxy.org · v4.gh-proxy.org · v6.gh-proxy.org ·
cdn.gh-proxy.org · gh-proxy.com · ghfast.top · ghproxy.net ·
ghproxy.cc · gh.llkk.cc · ghproxy.link · 直连 GitHub。
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		-n|--dry-run) DRY=1; shift ;;
		--tag)
			[ $# -ge 2 ] || die "--tag 需要一个版本标签"
			TAG=$2; shift 2 ;;
		--tag=*) TAG=${1#--tag=}; shift ;;
		--cdn)
			[ $# -ge 2 ] || die "--cdn 需要一个 CDN 前缀"
			SOURCES="$2 -"; shift 2 ;;
		--cdn=*) SOURCES="${1#--cdn=} -"; shift ;;
		--direct) SOURCES="-"; shift ;;
		--no-i18n) NO_I18N=1; shift ;;
		-h|--help) usage; exit 0 ;;
		*) die "未知参数：$1（用 -h 查看用法）" ;;
	esac
done

src_url() {
	if [ "$1" = "-" ]; then printf '%s' "$2"; else printf '%s/%s' "${1%/}" "$2"; fi
}

src_label() {
	if [ "$1" = "-" ]; then printf '直连'; else printf '%s' "${1%/}"; fi
}

fetch() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 15 --max-time 120 "$1"
	else
		wget -q -T 20 -O- "$1"
	fi
}

# 安装包下载比 JSON 拉取更宽容：github.com 的对象节点连接可能偏慢，
# 失败还有下一源兜底。
download() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 20 --max-time 300 "$1"
	else
		wget -q -T 30 -O- "$1"
	fi
}

# 握手：HEAD / --spider，短超时，只判断源是否可达。
probe() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsIL --connect-timeout 4 --max-time 8 "$1" >/dev/null 2>&1
	else
		wget --spider -q -T 8 "$1" 2>/dev/null
	fi
}

# 测速：把 $1 下载到 $2，输出耗时（秒）；失败返回非 0。
speed_probe() {
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 5 --max-time 20 -o "$2" -w '%{time_total}' "$1" 2>/dev/null
	else
		_start=$(date +%s)
		wget -q -T 20 -O "$2" "$1" 2>/dev/null || return 1
		echo $(( $(date +%s) - _start ))
	fi
}

# Release metadata comes directly from the GitHub releases HTML page
# (plus expanded_assets for the download links), never api.github.com:
# its anonymous quota is 60 requests/hour per egress IP, and releases.atom
# can lag behind the releases page by several minutes, so the page is the
# only metadata source.
meta="https://github.com/${REPO}/releases"
[ -n "$TAG" ] && meta="https://github.com/${REPO}/releases/expanded_assets/${TAG}"

tmp="/tmp/wrtmimi-install.$$"
mkdir -p "$tmp" || die "无法创建临时目录"
trap 'rm -rf "$tmp"' EXIT INT TERM

# 1) 握手：留下可达的源
printf '握手探测：\n'
ALIVE=""
for src in $SOURCES; do
	if probe "$(src_url "$src" "$meta")"; then
		ALIVE="$ALIVE $src"
		printf '  可达：%s\n' "$(src_label "$src")"
	else
		printf '  不可达：%s\n' "$(src_label "$src")"
	fi
done
[ -n "$ALIVE" ] || die "所有源握手失败，请检查网络，或用 --cdn <prefix> 指定加速前缀"

# 2) 测速：对可达源各拉一次 Release 元数据计时，最快者胜出（内容顺便复用）
printf '测速：\n'
BEST=""
BEST_T=""
BEST_META=""
_i=0
for src in $ALIVE; do
	_i=$((_i + 1))
	t=$(speed_probe "$(src_url "$src" "$meta")" "$tmp/rel-$_i.meta") || {
		printf '  %s：失败\n' "$(src_label "$src")"
		continue
	}
	printf '  %s：%s s\n' "$(src_label "$src")" "$t"
	if [ -z "$BEST_T" ] || awk "BEGIN{exit !($t < $BEST_T)}"; then
		BEST_T=$t
		BEST=$src
		BEST_META=$(cat "$tmp/rel-$_i.meta")
	fi
done
[ -n "$BEST" ] || die "获取 Release 失败：所有源测速都失败，请检查网络"
printf '选用最快源：%s（%s s）\n' "$(src_label "$BEST")" "$BEST_T"

# 下载顺序：最快的在前，其余可达源按序回退
DL_ORDER=$BEST
for src in $ALIVE; do
	[ "$src" = "$BEST" ] && continue
	DL_ORDER="$DL_ORDER $src"
done

# 3) 解析 tag 与资产名，构造标准下载地址
if [ -z "$TAG" ]; then
	resolved_tag=$(
		printf '%s\n' "$BEST_META" | awk '
			{
				rest = $0
				while (match(rest, /\/releases\/tag\/[A-Za-z0-9._+-]+/)) {
					t = substr(rest, RSTART, RLENGTH)
					sub(/.*\/releases\/tag\//, "", t)
					if (t !~ /-(alpha|beta|rc|dev|test)/) last = t
					rest = substr(rest, RSTART + RLENGTH)
				}
				if (last != "" && index($0, "Label--success Label--large\">Latest") > 0) {
					print last
					found = 1
					exit
				}
			}
			END { if (!found && last != "") print last }
		'
	)
	[ -n "$resolved_tag" ] || die "无法从 Release 列表解析版本号"
	assets=""
	for src in $DL_ORDER; do
		assets="$(fetch "$(src_url "$src" "https://github.com/${REPO}/releases/expanded_assets/${resolved_tag}")" 2>/dev/null)" && break
	done
	[ -n "$assets" ] || die "获取 Release 资产列表失败"
else
	resolved_tag="$TAG"
	assets="$BEST_META"
fi

names=$(printf '%s\n' "$assets" | tr '"' '\n' | grep -F "/releases/download/${resolved_tag}/" | sed "s|.*/releases/download/${resolved_tag}/||")
main_name=$(printf '%s\n' "$names" | grep -E '^luci-app-wrtmimi-[0-9.]+\.apk$' | head -n 1)
i18n_name=$(printf '%s\n' "$names" | grep -E '^luci-i18n-wrtmimi-zh-cn-[0-9.]+\.apk$' | head -n 1)
[ -n "$main_name" ] || die "Release 中未找到主包"
main_url="https://github.com/${REPO}/releases/download/${resolved_tag}/${main_name}"
i18n_url=""
[ -z "$i18n_name" ] || i18n_url="https://github.com/${REPO}/releases/download/${resolved_tag}/${i18n_name}"

# apk-tools 3 的包头是 "ADBd"（APKv3 数据段），不是 gzip tar。
valid_apk() {
	[ "$(head -c 4 "$1" 2>/dev/null)" = "ADBd" ]
}

install_one() {
	file=${1##*/}
	if [ "$DRY" = 1 ]; then
		for src in $DL_ORDER; do
			printf '  - 下载 %s\n' "$(src_url "$src" "$1")"
		done
		printf '  - apk add --allow-untrusted /tmp/wrtmimi-install.<pid>/%s\n' "$file"
		return 0
	fi

	# 校验放在换源循环里：某个源返回 200 却给了无效内容（HTML 错误页、
	# 截断文件）时，不能直接失败，要继续试下一个源。
	ok=0
	for src in $DL_ORDER; do
		url=$(src_url "$src" "$1")
		printf '下载：%s\n' "$url"
		if download "$url" > "$tmp/$file" && valid_apk "$tmp/$file"; then
			ok=1
			break
		fi
		rm -f "$tmp/$file"
		printf '该源失败，换下一个源\n' >&2
	done
	[ "$ok" = 1 ] || die "下载失败（所有可达源都试过）：$file"

	apk add --allow-untrusted "$tmp/$file" || die "安装失败：$file"
}

install_one "$main_url"
[ "$NO_I18N" = 1 ] || [ -z "$i18n_url" ] || install_one "$i18n_url"

if [ "$DRY" = 0 ] && apk info -e luci-app-wrtmimi >/dev/null 2>&1; then
	printf '完成：打开 LuCI → 服务 → WrtMiMi 即可配置\n'
fi
