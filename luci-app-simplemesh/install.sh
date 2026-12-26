#!/bin/sh

set -e

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

echo "Installing luci-app-simplemesh (简单AP) from $SCRIPT_DIR ..."

mkdir -p /etc/config /etc/init.d /etc/uci-defaults /usr/bin /usr/libexec/rpcd \
	/usr/share/luci/menu.d /usr/share/rpcd/acl.d \
	/www/luci-static/resources/view

if [ ! -f /etc/config/simplemesh ]; then
	cp "$SCRIPT_DIR/root/etc/config/simplemesh" /etc/config/simplemesh
else
	echo "Preserving existing /etc/config/simplemesh"
fi

cp "$SCRIPT_DIR/root/etc/init.d/simplemesh" /etc/init.d/simplemesh
cp "$SCRIPT_DIR/root/usr/bin/simplemesh-apply" /usr/bin/simplemesh-apply
cp "$SCRIPT_DIR/root/usr/libexec/rpcd/simplemesh" /usr/libexec/rpcd/simplemesh
cp "$SCRIPT_DIR/root/usr/share/luci/menu.d/luci-app-simplemesh.json" /usr/share/luci/menu.d/luci-app-simplemesh.json
cp "$SCRIPT_DIR/root/usr/share/rpcd/acl.d/luci-app-simplemesh.json" /usr/share/rpcd/acl.d/luci-app-simplemesh.json
cp "$SCRIPT_DIR/htdocs/luci-static/resources/view/simplemesh.js" /www/luci-static/resources/view/simplemesh.js

sed -i 's/\r$//' \
	/etc/config/simplemesh \
	/etc/init.d/simplemesh \
	/usr/bin/simplemesh-apply \
	/usr/libexec/rpcd/simplemesh \
	/usr/share/luci/menu.d/luci-app-simplemesh.json \
	/usr/share/rpcd/acl.d/luci-app-simplemesh.json \
	/www/luci-static/resources/view/simplemesh.js 2>/dev/null || true

chmod 0644 /etc/config/simplemesh \
	/usr/share/luci/menu.d/luci-app-simplemesh.json \
	/usr/share/rpcd/acl.d/luci-app-simplemesh.json \
	/www/luci-static/resources/view/simplemesh.js

chmod 0755 /etc/init.d/simplemesh /usr/bin/simplemesh-apply /usr/libexec/rpcd/simplemesh

/etc/init.d/simplemesh enable
/etc/init.d/simplemesh start
/etc/init.d/rpcd restart >/dev/null 2>&1 || true

rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true

echo "Done! Refresh LuCI and open: 网络 -> 简单AP"
