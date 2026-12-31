#!/bin/sh
# ShellCheck gate for all tracked POSIX shell scripts (host tooling and
# device-side rpcd / warm-keeper / lock libraries).
set -eu

if ! command -v shellcheck >/dev/null 2>&1; then
	echo "shellcheck is required (apt install shellcheck / brew install shellcheck)" >&2
	exit 2
fi

cd "$(dirname "$0")/.."
set --
for f in scripts/*.sh root/usr/libexec/oxidns-* root/usr/libexec/rpcd/luci.oxidns \
	root/usr/libexec/rpcd/oxidns-lib/*.sh root/etc/init.d/oxidns \
	oxidns-core/root/usr/libexec/oxidns-postinst-init; do
	[ -f "$f" ] || continue
	set -- "$@" "$f"
done
printf 'shellcheck: %s files\n' "$#"
exec shellcheck "$@"
