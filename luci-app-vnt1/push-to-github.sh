#!/bin/sh
#
# push-to-github.sh —— 在本地项目目录提交并推送 luci-app-vnt1 到 GitHub
#
# 放到项目根目录（与 Makefile 同一层），然后在项目根下执行：
#
#   ./push-to-github.sh                       # 默认推送到 ycscg-org/luci-app-vnt1
#   ./push-to-github.sh -r git@github.com:ycscg-org/luci-app-vnt1.git   # 走 SSH
#   ./push-to-github.sh -m "修复版本号显示"    # 自定义提交信息
#   ./push-to-github.sh -f                    # 远端已有提交时覆盖推送
#   ./push-to-github.sh -x                    # 本次推送不含 .github/workflows
#   ./push-to-github.sh -h                    # 查看帮助与认证方式
#
# 脚本只做三件事：补齐 .gitignore → 提交当前目录 → 推送。不改动任何源码内容，
# ipk/、apk/、源码包、.apk-tools/ 等打包产物由 .gitignore 排除，不会进版本库。
#
# 注意：仓库里带有 .github/workflows/ 时，GitHub 要求推送凭据具备 workflow 权限。
# 经典令牌要在创建/编辑时勾选 workflow；细粒度令牌要把 Workflows 设为 Read and write。
# 令牌没这个权限就会被拒（报 refusing to allow ... without `workflow` scope）。
# SSH 推送不在这套令牌范围校验之内，因此加 workflow 权限或改用 SSH 都能解决。
#

set -u

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -f "$SCRIPT_DIR/Makefile" ]; then
	ROOT="$SCRIPT_DIR"
else
	ROOT=$(pwd)
fi

REMOTE="https://github.com/ycscg-org/luci-app-vnt1.git"
BRANCH="main"
MSG=""
FORCE=0
NO_WF=0
WF_PATH=".github/workflows"

usage() {
	cat <<'EOF'
用法：./push-to-github.sh [选项]

  -r, --remote URL   远端地址，默认 https://github.com/ycscg-org/luci-app-vnt1.git
					 也可换成 SSH：git@github.com:ycscg-org/luci-app-vnt1.git
  -b, --branch NAME  分支名，默认 main
  -m, --message TEXT 提交信息，默认按时间自动生成
  -f, --force        远端已有提交时覆盖推送（使用 --force-with-lease，较安全）
  -x, --no-workflow  本次推送不含 .github/workflows（绕过 workflow 权限限制）
					 仅当工作流只出现在尚未推送的顶层提交里可用
  -h, --help         显示本帮助

认证方式（任选一种）：

  1) HTTPS + 令牌（推荐，不用改 git 全局配置）
	 在 https://github.com/settings/tokens 生成经典令牌，勾选 repo 与 workflow 两项权限，然后：
	   GITHUB_TOKEN=你的令牌 ./push-to-github.sh
	 脚本只在本次推送临时把令牌拼进地址，推完立刻恢复为不含令牌的形式。
	 仓库里有 .github/workflows/ 时，漏勾 workflow 会被 GitHub 拒绝，加 -x 或改用 SSH 可绕过。

  2) HTTPS + 记住凭据（一次性配置，之后正常 push 不再输入）
	   git config --global credential.helper store

  3) SSH（不受令牌 workflow 权限限制，推工作流文件也不会被拒）
	 先把本机公钥（~/.ssh/id_ed25519.pub 等）加到 GitHub，再：
	   ./push-to-github.sh -r git@github.com:ycscg-org/luci-app-vnt1.git
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		-r|--remote)
			if [ $# -lt 2 ]; then echo "缺少远端地址" >&2; exit 2; fi
			REMOTE="$2"; shift 2 ;;
		-b|--branch)
			if [ $# -lt 2 ]; then echo "缺少分支名" >&2; exit 2; fi
			BRANCH="$2"; shift 2 ;;
		-m|--message)
			if [ $# -lt 2 ]; then echo "缺少提交信息" >&2; exit 2; fi
			MSG="$2"; shift 2 ;;
		-f|--force)
			FORCE=1; shift ;;
		-x|--no-workflow)
			NO_WF=1; shift ;;
		-h|--help)
			usage; exit 0 ;;
		*)
			echo "未知参数：$1" >&2
			usage; exit 2 ;;
	esac
done

say() { printf '%s\n' "$*"; }

say "项目目录：$ROOT"

# --- 1. 基本校验 -----------------------------------------------------------
if [ ! -f "$ROOT/Makefile" ]; then
	echo "错误：$ROOT 下找不到 Makefile，请在本项目根目录运行本脚本。" >&2
	exit 1
fi
if ! grep -q 'PKG_NAME:=luci-app-vnt1' "$ROOT/Makefile"; then
	say "警告：Makefile 里的 PKG_NAME 不是 luci-app-vnt1，请确认目录是否正确。"
fi
if ! command -v git >/dev/null 2>&1; then
	echo "错误：未找到 git，请先安装 git。" >&2
	exit 1
fi

# --- 2. 补齐 .gitignore（缺了就把打包产物排除掉）---------------------------
if [ ! -f "$ROOT/.gitignore" ]; then
	cat > "$ROOT/.gitignore" <<'EOF'
# 本地打包产物：源码仓库里只留源码，产物不入库
ipk/
*.ipk
apk/
*.apk
.apk-tools/
*-src.tar.gz

# SDK / 编译残留（把本目录直接当包塞进源码树时可能生成）
/.built
/.built_check
/.prepared
/.configured_*
/build_dir/
/.pkgdir/
/.quilt_used

# 编辑器与系统临时文件
*~
*.swp
*.bak
.DS_Store
EOF
	say "已生成 .gitignore（排除 ipk/、apk/、源码包等打包产物）"
fi

# --- 3. 初始化仓库并切到目标分支 -------------------------------------------
if [ ! -d "$ROOT/.git" ]; then
	git -C "$ROOT" init -q
	say "已初始化 git 仓库"
fi

CUR=$(git -C "$ROOT" symbolic-ref --short HEAD 2>/dev/null || true)
if [ "$CUR" != "$BRANCH" ]; then
	if git -C "$ROOT" rev-parse --verify -q HEAD >/dev/null 2>&1; then
		git -C "$ROOT" branch -M "$BRANCH"
	else
		git -C "$ROOT" symbolic-ref HEAD "refs/heads/$BRANCH"
	fi
	say "分支已设为 $BRANCH"
fi

# --- 4. 提交身份（缺了就补上，否则 commit 会失败）--------------------------
git -C "$ROOT" config user.name  >/dev/null 2>&1 || git -C "$ROOT" config user.name  "ycscg"
git -C "$ROOT" config user.email >/dev/null 2>&1 || git -C "$ROOT" config user.email "ycscg@users.noreply.github.com"

# --- 5. 令牌与远端探测 -----------------------------------------------------
# 令牌只用于本次推送与探测远端，不写进全局配置。
TOKEN_URL=""
if [ -n "${GITHUB_TOKEN:-}" ]; then
	case "$REMOTE" in
		https://*) TOKEN_URL="https://x-access-token:${GITHUB_TOKEN}@${REMOTE#https://}" ;;
	esac
fi

probe_url() {
	if [ -n "$TOKEN_URL" ]; then printf '%s' "$TOKEN_URL"; else printf '%s' "$REMOTE"; fi
}

HAS_HEAD=0
git -C "$ROOT" rev-parse --verify -q HEAD >/dev/null 2>&1 && HAS_HEAD=1

# --- 6. 暂存 ---------------------------------------------------------------
git -C "$ROOT" add -A

# --- 6a. 工作流入库状态与远端状态 -------------------------------------------
# 工作流文件是否被跟踪；远端同名分支的真实状态（只在需要时探测，避免多余的网络请求）
WF_TRACKED=0
if [ -n "$(git -C "$ROOT" ls-files -- "$WF_PATH")" ]; then WF_TRACKED=1; fi

# PROBE_OK=1 表示探测成功；此时 RB 为空即远端还没有该分支
PROBE_OK=0
RB=""
if [ "$WF_TRACKED" = 1 ] || [ "$NO_WF" = 1 ]; then
	PB_OUT="${TMPDIR:-/tmp}/luci-app-vnt1-lsremote-$$.log"
	if GIT_TERMINAL_PROMPT=0 git -C "$ROOT" ls-remote --heads "$(probe_url)" "$BRANCH" > "$PB_OUT" 2>/dev/null; then
		PROBE_OK=1
		RB=$(awk 'NR==1{print $1}' "$PB_OUT")
	fi
	rm -f "$PB_OUT"
fi

# --- 6b. -x：把 .github/workflows 从本次推送中摘除 -------------------------
STRIPPED=0
AMENDED=0
if [ "$NO_WF" = 1 ]; then
	if [ "$WF_TRACKED" = 0 ]; then
		say "-x：本仓库未跟踪 $WF_PATH，无需摘除。"
	elif [ "$PROBE_OK" = 0 ]; then
		say "错误：探测远端 $BRANCH 状态失败（网络不可达或需要认证）。"
		say "      -x 要改写提交，必须先确认远端状态，否则可能把已推送的提交改写掉。"
		say "      可先执行 git ls-remote \"$REMOTE\" 自行确认远端状态后重试，"
		say "      或改用：给令牌补 workflow 权限、走 SSH 远端（-r git@github.com:...）。"
		exit 3
	else
		# 确定本次将要推送的提交范围
		if [ -n "$RB" ]; then
			if ! git -C "$ROOT" cat-file -e "$RB" 2>/dev/null; then
				say "错误：远端 $BRANCH 已存在，但本地缺少远端提交对象，无法安全判断。"
				say "      请先执行 git fetch origin 后重试。"
				exit 3
			fi
			RANGE="$RB..HEAD"
		else
			RANGE="HEAD"
		fi

		if [ "$HAS_HEAD" = 0 ]; then
			CNT=0
			NEWEST=""
			HEAD_SHA=""
		else
			HEAD_SHA=$(git -C "$ROOT" rev-parse HEAD)
			CNT=$(git -C "$ROOT" rev-list $RANGE -- "$WF_PATH" 2>/dev/null | wc -l | tr -d ' ')
			NEWEST=$(git -C "$ROOT" rev-list -1 $RANGE -- "$WF_PATH" 2>/dev/null)
		fi

		if [ "$CNT" = 0 ]; then
			# 要推送的提交里没有碰过它：只需把本次暂存的内容从提交里摘出去
			if git -C "$ROOT" cat-file -e "HEAD:$WF_PATH" 2>/dev/null; then
				if [ -n "$(git -C "$ROOT" diff --cached --name-only -- "$WF_PATH")" ]; then
					git -C "$ROOT" reset -q HEAD -- "$WF_PATH"
					STRIPPED=1
					say "-x：已把本次对 $WF_PATH 的改动退出暂存（工作区文件保留），本次提交不含它。"
				else
					say "-x：$WF_PATH 已在版本库里，本次推送不涉及它的改动，无需摘除。"
				fi
			else
				git -C "$ROOT" rm -r -q --cached -- "$WF_PATH"
				STRIPPED=1
				say "-x：已把 $WF_PATH 从本次提交中摘除（文件仍留在本地，未跟踪）。"
			fi
		elif [ "$CNT" = 1 ] && [ "$NEWEST" = "$HEAD_SHA" ]; then
			# 只有最新提交碰过它：先确认这条提交还没推上去，改写它才不是强推
			if [ -n "$RB" ] && git -C "$ROOT" merge-base --is-ancestor HEAD "$RB" 2>/dev/null; then
				say "错误：当前提交已经在远端 $BRANCH 上，改写它等于强推，-x 不适用。"
				say "      请改用：给令牌补 workflow 权限，或改走 SSH 远端（-r git@github.com:...）。"
				exit 3
			fi
			git -C "$ROOT" rm -r -q --cached -- "$WF_PATH"
			AMEND_OUT="${TMPDIR:-/tmp}/luci-app-vnt1-amend-$$.log"
			if git -C "$ROOT" commit --amend --no-edit -q > "$AMEND_OUT" 2>&1; then
				STRIPPED=1
				AMENDED=1
				say "-x：已从最新提交中摘除 $WF_PATH（文件仍留在本地，未跟踪）。"
			else
				# git 的这条提示是跨行的，先摊平成一行再判断
				AMEND_TXT=$(tr '\n' ' ' < "$AMEND_OUT" 2>/dev/null)
				if echo "$AMEND_TXT" | grep -qi 'would make it empty' && git -C "$ROOT" rev-parse --verify -q 'HEAD^' >/dev/null 2>&1; then
					# 这条提交的内容只有工作流：摘掉后它与父提交完全一样，整条撤回更干净
					git -C "$ROOT" reset -q --soft 'HEAD^'
					STRIPPED=1
					AMENDED=1
					say "-x：最新提交只包含 $WF_PATH，已整条撤回（文件仍留在本地，未跟踪）。"
				elif echo "$AMEND_TXT" | grep -qi 'would make it empty'; then
					say "错误：最新提交只包含 $WF_PATH，且它是首个提交，无法改写。"
					say "      请改用：给令牌补 workflow 权限，或改走 SSH 远端（-r git@github.com:...）。"
					git -C "$ROOT" reset -q HEAD -- "$WF_PATH" 2>/dev/null
					rm -f "$AMEND_OUT"
					exit 3
				else
					cat "$AMEND_OUT"
					say "错误：改写提交失败，已中止，未做推送。"
					git -C "$ROOT" reset -q HEAD -- "$WF_PATH" 2>/dev/null
					rm -f "$AMEND_OUT"
					exit 3
				fi
			fi
			rm -f "$AMEND_OUT"
		else
			say "错误：$WF_PATH 涉及 $CNT 个将要推送的提交，且不止最新那一个，-x 摘不干净。"
			say "      只要这些提交会被推送，GitHub 就会拒绝。"
			say "      请改用：给令牌补 workflow 权限，或改走 SSH 远端（-r git@github.com:...）。"
			exit 3
		fi
	fi
fi

# --- 6c. 提交 --------------------------------------------------------------
if [ "$AMENDED" = 1 ]; then
	say "提交已更新（本次不含 $WF_PATH）。"
elif [ "$HAS_HEAD" = 1 ] && git -C "$ROOT" diff --cached --quiet; then
	say "没有新的改动需要提交。"
else
	if [ -z "$MSG" ]; then
		MSG="luci-app-vnt1: $(date '+%Y-%m-%d %H:%M:%S')"
	fi
	git -C "$ROOT" commit -q -m "$MSG"
	if [ "$STRIPPED" = 1 ]; then
		say "已提交：$MSG（本次不含 $WF_PATH）"
	else
		say "已提交：$MSG"
	fi
fi

# --- 7. 推送前提示：本次是否带上了工作流文件 --------------------------------
OUT_WF=""
if [ "$NO_WF" = 0 ] && [ "$WF_TRACKED" = 1 ]; then
	if [ -n "$RB" ] && git -C "$ROOT" cat-file -e "$RB" 2>/dev/null; then
		OUT_WF=$(git -C "$ROOT" rev-list "$RB..HEAD" -- "$WF_PATH" 2>/dev/null | wc -l | tr -d ' ')
	elif [ -z "$RB" ]; then
		OUT_WF=$(git -C "$ROOT" rev-list HEAD -- "$WF_PATH" 2>/dev/null | wc -l | tr -d ' ')
	fi
	if [ -n "$OUT_WF" ] && [ "$OUT_WF" -gt 0 ] 2>/dev/null; then
		say "提示：本次要推的提交里有 $OUT_WF 个改动过 $WF_PATH，令牌需要 workflow 权限，"
		say "      否则会被 GitHub 拒绝。暂时不想给该权限，可加 -x 重跑（本次不推工作流）。"
	fi
fi

# --- 8. 设置远端 -----------------------------------------------------------
if git -C "$ROOT" remote get-url origin >/dev/null 2>&1; then
	git -C "$ROOT" remote set-url origin "$REMOTE"
else
	git -C "$ROOT" remote add origin "$REMOTE"
fi
say "远端 origin：$REMOTE"
say "分支：$BRANCH"

# --- 9. 推送 ---------------------------------------------------------------
EXTRA=""
if [ "$FORCE" = 1 ]; then EXTRA="--force-with-lease"; fi

if [ -n "$TOKEN_URL" ]; then
	say "检测到 GITHUB_TOKEN，本次推送将临时使用令牌。"
	git -C "$ROOT" remote set-url origin "$TOKEN_URL"
fi

OUT="${TMPDIR:-/tmp}/luci-app-vnt1-push-$$.log"
git -C "$ROOT" push -u origin "$BRANCH" $EXTRA > "$OUT" 2>&1
RC=$?
cat "$OUT"

if [ -n "$TOKEN_URL" ]; then git -C "$ROOT" remote set-url origin "$REMOTE"; fi

if [ "$RC" -ne 0 ]; then
	say ""
	if grep -qi 'workflow' "$OUT" && grep -qi 'refusing to allow' "$OUT"; then
		say "推送被 GitHub 拒绝：当前令牌没有 workflow 权限，不能新建或修改 $WF_PATH/ 下的文件。"
		say "仓库、分支、-f 都没问题，缺的就是 workflow 这一项权限，三种办法任选其一："
		say ""
		say "  A. 给现有令牌补权限（最快）"
		say "     打开 https://github.com/settings/tokens，找到这个经典令牌 → Edit → 勾选 workflow"
		say "     （原有的 repo 勾选保留）→ Update token，然后重新运行本脚本。"
		say "     若用的是细粒度令牌，则在仓库权限里把 Workflows 设为 Read and write。"
		say ""
		say "  B. 改走 SSH 推送（不受令牌范围限制，推工作流也不会被拒）"
		say "     ssh-keygen -t ed25519 -C \"ycscg@ROG-2021\"     # 已有密钥可跳过"
		say "     把 ~/.ssh/id_ed25519.pub 加到 https://github.com/settings/keys，然后："
		say "     ./push-to-github.sh -r git@github.com:ycscg-org/luci-app-vnt1.git"
		say ""
		say "  C. 本次先不推工作流，让代码先上去"
		say "     ./push-to-github.sh -x"
		say "     工作流文件会留在本地，之后可用 GitHub 网页上传，或补好权限后再跑一次本脚本。"
		rm -f "$OUT"
		exit "$RC"
	fi
	say "推送失败（退出码 $RC）。常见原因与处理："
	say "  1) 仓库还没创建：先在 https://github.com/organizations/ycscg-org/repositories/new"
	say "     建好 luci-app-vnt1，保持空仓库（不要勾选自动生成 README / .gitignore）。"
	say "  2) 未通过认证：用 GITHUB_TOKEN=... ./push-to-github.sh，"
	say "     或先执行 git config --global credential.helper store 再 push。"
	say "  3) 远端已有提交且与本地不同源：确认后加 -f 覆盖推送。"
	rm -f "$OUT"
	exit "$RC"
fi
rm -f "$OUT"

WEB=$(printf '%s' "$REMOTE" | sed -e 's#^git@github.com:#https://github.com/#' -e 's#\.git$##')
say ""
say "推送完成。"
say "  提交：$(git -C "$ROOT" rev-parse --short HEAD)"
say "  文件：$(git -C "$ROOT" ls-files | wc -l | tr -d ' ') 个"
say "  仓库：$WEB"

if [ "$STRIPPED" = 1 ]; then
	say ""
	say "提醒：$WF_PATH 未随本次推送上传，文件仍留在本地（现在是未跟踪状态）。"
	say "      拿到 workflow 权限（或改用 SSH）后，直接再跑一次 ./push-to-github.sh 就能把它补上。"
fi
