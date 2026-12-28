#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Zero-SDK OpenWrt / ImmortalWrt 24.10 .ipk packager for Linux / WSL
# Produces a standard opkg .ipk archive (gzipped tar of debian-binary, control.tar.gz, data.tar.gz)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_NAME="luci-app-yukika"
PKG_VERSION="1.2.0"
PKG_ARCH="all"
OUT_DIR="${1:-$SCRIPT_DIR/dist}"
OUT_IPK="$OUT_DIR/${PKG_NAME}_${PKG_VERSION}_${PKG_ARCH}.ipk"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

DATA_DIR="$WORK_DIR/data"
CTRL_DIR="$WORK_DIR/control"
mkdir -p "$DATA_DIR/www" "$CTRL_DIR" "$OUT_DIR"

# Copy rootfs payload
cp -a "$SCRIPT_DIR/root/." "$DATA_DIR/"
# Copy LuCI static resources under /www/
cp -a "$SCRIPT_DIR/htdocs/." "$DATA_DIR/www/"

# Ensure Unix LF line endings and proper executable bits
chmod 755 \
	"$DATA_DIR/etc/init.d/yukika" \
	"$DATA_DIR/etc/uci-defaults/99-yukika" \
	"$DATA_DIR/usr/bin/yukika-update.sh" \
	"$DATA_DIR/usr/libexec/rpcd/luci.yukika" \
	"$DATA_DIR/usr/share/yukika/gen_config.uc" \
	"$DATA_DIR/usr/share/yukika/import_nodes.uc" \
	"$DATA_DIR/usr/share/yukika/ping_nodes.uc"
chmod 644 \
	"$DATA_DIR/etc/config/yukika" \
	"$DATA_DIR/etc/sysctl.d/99-yukika-tune.conf" \
	"$DATA_DIR/usr/share/luci/menu.d/luci-app-yukika.json" \
	"$DATA_DIR/usr/share/rpcd/acl.d/luci-app-yukika.json" \
	"$DATA_DIR/www/luci-static/resources/view/yukika/main.js"

INSTALLED_SIZE=$(du -sk "$DATA_DIR" | awk '{print $1}')

cat > "$CTRL_DIR/control" <<EOF
Package: ${PKG_NAME}
Version: ${PKG_VERSION}
Depends: libc, luci-base, sing-box, kmod-tun, curl, ca-bundle, ucode, ucode-mod-uci
Section: luci
Architecture: ${PKG_ARCH}
Installed-Size: ${INSTALLED_SIZE}
Maintainer: Yukika Project
Description: Minimal low-memory LuCI transparent proxy plugin for ImmortalWrt 24.10+ (fw4/nftables) powered by single-process sing-box 1.12 TUN mode with kernel-level GeoIP direct bypass.
EOF

cat > "$CTRL_DIR/conffiles" <<'EOF'
/etc/config/yukika
EOF

cat > "$CTRL_DIR/postinst" <<'EOF'
#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
[ -x /etc/uci-defaults/99-yukika ] && /etc/uci-defaults/99-yukika && rm -f /etc/uci-defaults/99-yukika
if [ "$(uci -q get yukika.main.enabled 2>/dev/null)" = "1" ]; then
	/etc/init.d/yukika enable >/dev/null 2>&1 || true
	/etc/init.d/yukika restart >/dev/null 2>&1 || true
fi
exit 0
EOF

cat > "$CTRL_DIR/prerm" <<'EOF'
#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/yukika stop >/dev/null 2>&1 || true
/etc/init.d/yukika disable >/dev/null 2>&1 || true
sed -i '/# yukika-update/d' /etc/crontabs/root 2>/dev/null || true
exit 0
EOF

cat > "$CTRL_DIR/postrm" <<'EOF'
#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache*
rm -rf /tmp/luci-modulecache/*
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
exit 0
EOF

chmod 755 "$CTRL_DIR/postinst" "$CTRL_DIR/prerm" "$CTRL_DIR/postrm"

printf '2.0\n' > "$WORK_DIR/debian-binary"

(cd "$DATA_DIR" && tar --numeric-owner --owner=0 --group=0 -czf "$WORK_DIR/data.tar.gz" .)
(cd "$CTRL_DIR" && tar --numeric-owner --owner=0 --group=0 -czf "$WORK_DIR/control.tar.gz" .)
(cd "$WORK_DIR" && tar --numeric-owner --owner=0 --group=0 -czf "$OUT_IPK" ./debian-binary ./control.tar.gz ./data.tar.gz)

echo "Built IPK successfully: $OUT_IPK"
ls -lh "$OUT_IPK"
