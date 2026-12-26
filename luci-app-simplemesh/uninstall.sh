#!/bin/sh

echo "Uninstalling luci-app-simplemesh (简单AP) ..."

if [ -x /usr/bin/simplemesh-apply ]; then
	/usr/bin/simplemesh-apply --clean >/dev/null 2>&1 || true
fi

if [ -x /etc/init.d/simplemesh ]; then
	/etc/init.d/simplemesh stop >/dev/null 2>&1 || true
	/etc/init.d/simplemesh disable >/dev/null 2>&1 || true
fi

rm -f /etc/init.d/simplemesh \
	/usr/bin/simplemesh-apply \
	/usr/libexec/rpcd/simplemesh \
	/usr/share/luci/menu.d/luci-app-simplemesh.json \
	/usr/share/rpcd/acl.d/luci-app-simplemesh.json \
	/www/luci-static/resources/view/simplemesh.js

/etc/init.d/rpcd restart >/dev/null 2>&1 || true
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true

echo "Uninstalled! (/etc/config/simplemesh and /etc/simplemesh-ap-backup were kept; remove them manually if desired.)"
