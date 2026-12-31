#!/usr/bin/env bash
# One-command release trigger for luci-app-oxidns.
#
# Usage:
# ./scripts/release-trigger.sh              # next patch version, e.g. 0.3.7 -> 0.3.8
# ./scripts/release-trigger.sh 0.4.0        # explicit semver (must be > current)
# ./scripts/release-trigger.sh --dry-run    # print the plan without changing anything
# ./scripts/release-trigger.sh --no-wait    # push tag and return without watching CI
#
# What it does:
# 1. Verifies branch, clean worktree, gh auth, remote sync and tag availability.
# 2. Bumps PKG_VERSION, CHANGELOG.md, README.md and README.en.md consistently.
# 3. Runs release-check.sh + service-check.sh locally (rolls back on failure).
# 4. Commits, pushes main and the annotated vX.Y.Z tag to the release repo.
# 5. Watches the standalone-release workflow and prints the release URL.

set -euo pipefail

REPO_URL="https://github.com/NetForgeCN/luci-app-oxidns.git"
RELEASE_REPO="NetForgeCN/luci-app-oxidns"
BRANCH="main"
WF="Standalone release (build packages + fetch core)"
GIT_AUTH=(-c 'credential.helper=!gh auth git-credential')

DRY_RUN=0
NO_WAIT=0
TARGET=""
BACKUP=""
COMMITTED=0
RESTORE_ON_FAIL=1

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
info() { printf '==> %s\n' "$*"; }

usage() {
	cat <<'EOF'
Usage: scripts/release-trigger.sh [OPTIONS] [X.Y.Z]

Options:
  --dry-run   Show the release plan, do not modify files or push
  --no-wait   Push the tag but do not wait for the GitHub Actions run
  -h, --help  Show this help
EOF
}

while [ "$#" -gt 0 ]; do
	case "$1" in
		--dry-run) DRY_RUN=1 ;;
		--no-wait) NO_WAIT=1 ;;
		-h|--help) usage; exit 0 ;;
		-*) die "unknown option: $1" ;;
		*)
			[ -z "$TARGET" ] || die "only one version argument is allowed"
			TARGET="${1#v}"
			;;
	esac
	shift
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

for cmd in git gh awk sed date mktemp cp mv; do
	command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd"
done

CURRENT="$(sed -n 's/^PKG_VERSION:=//p' Makefile | head -n 1)"
[[ "$CURRENT" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "invalid PKG_VERSION in Makefile: $CURRENT"

if [ -z "$TARGET" ]; then
	IFS=. read -r MAJOR MINOR PATCH <<< "$CURRENT"
	TARGET="${MAJOR}.${MINOR}.$((10#$PATCH + 1))"
fi
[[ "$TARGET" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "invalid target version: $TARGET"

IFS=. read -r A1 A2 A3 <<< "$CURRENT"
IFS=. read -r B1 B2 B3 <<< "$TARGET"
if ! (( 10#$B1 > 10#$A1 || (10#$B1 == 10#$A1 && 10#$B2 > 10#$A2) || (10#$B1 == 10#$A1 && 10#$B2 == 10#$A2 && 10#$B3 > 10#$A3) )); then
	die "target $TARGET must be greater than current $CURRENT"
fi

CURR_BRANCH="$(git symbolic-ref --short HEAD 2>/dev/null || true)"
[ "$CURR_BRANCH" = "$BRANCH" ] || die "checkout $BRANCH first (currently: ${CURR_BRANCH:-detached HEAD})"
[ -z "$(git status --porcelain)" ] || die "worktree is not clean; commit or stash your changes first"

gh auth status -h github.com >/dev/null 2>&1 || die "gh is not authenticated for github.com (run: gh auth login)"

LOCAL_HEAD="$(git rev-parse HEAD)"
REMOTE_HEAD="$(git "${GIT_AUTH[@]}" ls-remote "$REPO_URL" "refs/heads/$BRANCH" | awk '{print $1}')"
[ -n "$REMOTE_HEAD" ] || die "remote branch $BRANCH not found"
[ "$LOCAL_HEAD" = "$REMOTE_HEAD" ] || die "local HEAD differs from $REPO_URL $BRANCH; sync first (e.g. git fetch && git rebase)"

if git "${GIT_AUTH[@]}" ls-remote --tags "$REPO_URL" "refs/tags/v$TARGET" | grep -q .; then
	die "tag v$TARGET already exists on $REPO_URL"
fi
if gh release view "v$TARGET" --repo "$RELEASE_REPO" >/dev/null 2>&1; then
	die "release v$TARGET already exists"
fi
if git rev-parse -q --verify "refs/tags/v$TARGET" >/dev/null; then
	die "local tag v$TARGET already exists"
fi

TODAY="$(date +%F)"
info "release $CURRENT -> $TARGET ($TODAY) on $BRANCH"

if [ "$DRY_RUN" = 1 ]; then
	cat <<EOF
Dry run complete. Would:
  - bump PKG_VERSION in Makefile to $TARGET
  - convert the newest CHANGELOG.md entry to [$TARGET] - $TODAY
  - sync version examples in README.md / README.en.md
  - run release-check.sh and service-check.sh
  - commit "release: v$TARGET" and push $BRANCH + tag v$TARGET to $REPO_URL
  - trigger workflow: $WF
EOF
	exit 0
fi

restore_on_exit() {
	if [ "$RESTORE_ON_FAIL" = 1 ] && [ -n "$BACKUP" ] && [ -d "$BACKUP" ]; then
		info "release failed; restoring worktree"
		if [ "$COMMITTED" = 1 ]; then
			git reset --mixed HEAD~1 >/dev/null 2>&1 || true
		fi
		for f in Makefile CHANGELOG.md README.md README.en.md; do
			[ -f "$BACKUP/$f" ] && cp -p "$BACKUP/$f" "$ROOT/$f"
		done
	fi
	[ -n "$BACKUP" ] && [ -d "$BACKUP" ] && rm -rf "$BACKUP"
}
trap restore_on_exit EXIT

BACKUP="$(mktemp -d)"
for f in Makefile CHANGELOG.md README.md README.en.md; do
	cp -p "$f" "$BACKUP/$f"
done

replace_in_file() {
	local file="$1" old="$2" new="$3"
	sed "s|$old|$new|g" "$file" > "$file.tmp.$$"
	mv "$file.tmp.$$" "$file"
}

replace_in_file Makefile "^PKG_VERSION:=$CURRENT\$" "PKG_VERSION:=$TARGET"
for f in README.md README.en.md; do
	replace_in_file "$f" "build-luci-package.sh $CURRENT" "build-luci-package.sh $TARGET"
	replace_in_file "$f" "release-trigger.sh $CURRENT" "release-trigger.sh $TARGET"
	replace_in_file "$f" "e.g. $CURRENT ->" "e.g. $TARGET ->"
	replace_in_file "$f" "例如 $CURRENT ->" "例如 $TARGET ->"
	replace_in_file "$f" "git tag v$CURRENT && git push origin v$CURRENT" "git tag v$TARGET && git push origin v$TARGET"
done

if grep -q '^## \[Unreleased\]' CHANGELOG.md; then
	replace_in_file CHANGELOG.md '^## \[Unreleased\]$' "## [$TARGET] - $TODAY"
else
	awk -v ver="$TARGET" -v day="$TODAY" '
		!done && /^\| .*Archive only \|$/ {
			print
			print ""
			print "## [" ver "] - " day
			print ""
			print "### Changed"
			print ""
			print "- Release v" ver "."
			done = 1
			next
		}
		{ print }
		END {
			if (!done) {
				print ""
				print "## [" ver "] - " day
				print ""
				print "### Changed"
				print ""
				print "- Release v" ver "."
			}
		}
	' CHANGELOG.md > "CHANGELOG.md.tmp.$$"
	mv "CHANGELOG.md.tmp.$$" CHANGELOG.md
fi

info "running local validation"
bash scripts/release-check.sh "$TARGET"
bash scripts/service-check.sh

info "committing and pushing $BRANCH"
git add Makefile CHANGELOG.md README.md README.en.md
git commit -m "release: v$TARGET"
COMMITTED=1
git "${GIT_AUTH[@]}" push "$REPO_URL" "HEAD:refs/heads/$BRANCH"
# The branch is now published; a tag failure must not roll back local main.
RESTORE_ON_FAIL=0

info "creating and pushing tag v$TARGET"
git tag -a "v$TARGET" -m "OxiDNS v$TARGET (LuCI packages + verified core)"
git "${GIT_AUTH[@]}" push "$REPO_URL" "refs/tags/v$TARGET"
RESTORE_ON_FAIL=0

if [ "$NO_WAIT" = 1 ]; then
	info "tag pushed; workflow triggered. Check: https://github.com/$RELEASE_REPO/actions"
	exit 0
fi

# GitHub Actions can take a few seconds to surface a newly pushed tag's run.
RUN_ID=""
for attempt in {1..10}; do
	RUN_ID="$(gh run list --repo "$RELEASE_REPO" --workflow "$WF" --limit 10 --json databaseId,headBranch \
		--jq "map(select(.headBranch == \"v$TARGET\")) | .[0].databaseId // empty" || true)"
	[ -n "$RUN_ID" ] && break
	[ "$attempt" -lt 10 ] && sleep 3
done
[ -n "$RUN_ID" ] || die "could not find the workflow run for v$TARGET (check https://github.com/$RELEASE_REPO/actions)"

info "waiting for workflow run $RUN_ID"
gh run watch "$RUN_ID" --repo "$RELEASE_REPO" --exit-status

gh release view "v$TARGET" --repo "$RELEASE_REPO" --json tagName,assets \
	--jq '"release: https://github.com/'"$RELEASE_REPO"'/releases/tag/" + .tagName + " (" + (.assets | length | tostring) + " assets)"'
