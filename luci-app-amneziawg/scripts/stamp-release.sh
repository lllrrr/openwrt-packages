#!/bin/sh
# Stamp the build version into base.js so the UI footer shows it.
# Called from the package install target.

set -eu

if [ "$#" -ne 2 ]; then
	echo "usage: $0 <base.js> <version>" >&2
	exit 1
fi

file="$1"
version="$2"

if [ ! -f "$file" ]; then
	echo "stamp-release: missing $file" >&2
	exit 1
fi

sed -i "s/^var pluginVersion = '[^']*';$/var pluginVersion = '$version';/" "$file"

if ! grep -q "^var pluginVersion = '$version';$" "$file"; then
	echo "stamp-release: could not stamp $file" >&2
	exit 1
fi
