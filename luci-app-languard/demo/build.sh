#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
OUT="$ROOT/demo/dist"

rm -rf "$OUT"
mkdir -p "$OUT/luci-static"

cp "$ROOT/demo/index.html" "$OUT/index.html"
cp "$ROOT/demo/luci-shim.js" "$OUT/luci-shim.js"
cp "$ROOT/demo/mock-data.js" "$OUT/mock-data.js"
cp "$ROOT/demo/_headers" "$OUT/_headers"
cp -R "$ROOT/luci-theme-zora/htdocs/luci-static/zora" "$OUT/luci-static/zora"
cp -R "$ROOT/luci-theme-zora/htdocs/luci-static/resources" "$OUT/luci-static/resources"
if [ -d "$ROOT/demo/modules" ]; then
	mkdir -p "$OUT/luci-static/resources/zora/modules"
	cp -R "$ROOT/demo/modules/." "$OUT/luci-static/resources/zora/modules/"
fi

# Keep static output free of macOS metadata files.
find "$OUT" -name '._*' -exec rm -f {} +

echo "Built static demo at $OUT"
