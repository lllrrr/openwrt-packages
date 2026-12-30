#!/bin/sh
# Single local/CI validation entry point (npm test).
#
# Runs, in order:
#   1. ShellCheck + ESLint (blocking unless LINT_SOFT=1)
#   2. node:test unit suite (test/*.test.mjs)
#   3. scripts/check.sh (architecture invariants + offline fixtures; also runs
#      scripts/luci-client-check.mjs when LUCI_RES and jsdom are available)
#   4. scripts/service-check.sh
#   5. scripts/integration-check.sh
#   6. scripts/release-check.sh (package build + checksum verification)
#
# Environment:
#   LUCI_RES      path to openwrt/luci's luci-base resources (for client checks)
#   SKIP_RELEASE=1  skip step 6 (e.g. when the caller builds release assets)
#   LINT_SOFT=1   report lint findings without failing (discovery phase only)
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v node >/dev/null 2>&1; then
	echo "node is required for the validation suite" >&2
	exit 2
fi
if [ ! -d node_modules/jsdom ] || [ ! -d node_modules/eslint ]; then
	echo "devDependencies missing; run 'npm ci' first" >&2
	exit 2
fi
VERSION="$(sed -n 's/^PKG_VERSION:=//p' Makefile | head -n 1)"
[ -n "$VERSION" ] || { echo "PKG_VERSION missing in Makefile" >&2; exit 1; }

run() {
	printf '\n==> %s\n' "$*"
	"$@"
}

if [ "${LINT_SOFT:-0}" = "1" ]; then
	LINT_RC=0
	npm run lint || LINT_RC=$?
	if [ "$LINT_RC" -ne 0 ]; then
		echo "==> lint findings reported (LINT_SOFT=1, not blocking)" >&2
	fi
else
	run npm run lint
fi

run npm run test:unit
run bash scripts/check.sh
# buddycompile vendors this package with .github/ stripped (pin-sources.py
# ALWAYS_SKIP). Guard that snapshot layout so its "Package static checks" CI
# step cannot regress on an unguarded workflow assertion.
SNAP_T="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-snapshot-check.XXXXXX")"
trap 'rm -rf "$SNAP_T"' HUP INT TERM EXIT
tar -cf - --exclude=.git --exclude=.github --exclude=node_modules . \
	| tar -xf - -C "$SNAP_T"
run bash "$SNAP_T/scripts/check.sh"
run bash scripts/service-check.sh
run bash scripts/integration-check.sh
if [ "${SKIP_RELEASE:-0}" != "1" ]; then
	run bash scripts/release-check.sh "$VERSION" "${DIST_DIR:-dist}"
fi

printf '\n==> all tests passed\n'
