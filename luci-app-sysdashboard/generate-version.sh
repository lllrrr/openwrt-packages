#!/bin/sh
# Refresh the version stamp embedded in the System Dashboard view.
# Usage: ./generate-version.sh --write <version> <path-to-index.js>
set -eu

if [ "${1:-}" = "--write" ]; then
	shift
fi

if [ "$#" -ne 2 ]; then
	echo "usage: $0 [--write] <version> <index.js>" >&2
	exit 1
fi

version=$1
file=$2

[ -f "$file" ] || {
	echo "generate-version.sh: no such file: $file" >&2
	exit 1
}

escaped=$(printf '%s' "$version" | sed 's/[&|]/\\&/g')

if ! grep -q '@sysdashboard-version' "$file"; then
	echo "generate-version.sh: version marker not found in $file" >&2
	exit 1
fi

sed -i "s|^var VERSION='[^']*'; // @sysdashboard-version|var VERSION='$escaped'; // @sysdashboard-version|" "$file"
