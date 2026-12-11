#
# Copyright (C) 2026 Arthur97172 <Arthur97172@users.noreply.github.com>
#
# This is free software, licensed under the GNU General Public License v3.0
# (SPDX: GPL-3.0-only).
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=System Dashboard - Lightweight OpenWrt system monitoring
LUCI_DEPENDS:=+luci-base +rpcd-mod-luci +rpcd-mod-file +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uloop

PKG_NAME:=luci-app-dashboard
PKG_VERSION:=1.2.5
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

ifeq ($(strip $(PKG_VERSION)),)
  $(error Dashboard version must not be empty)
endif

define Build/Prepare/luci-app-dashboard
	$(SHELL) $(CURDIR)/generate-version.sh --write "$(PKG_VERSION)" $(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dashboard/index.js
endef

# Maintainer scripts must be defined before luci.mk: it calls BuildPackage,
# which snapshots the hooks into the package build commands at that point.
define Package/luci-app-dashboard/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

/etc/init.d/dashboard-traffic enable >/dev/null 2>&1
/etc/init.d/dashboard-traffic restart >/dev/null 2>&1

rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache/
/etc/init.d/rpcd reload 2>/dev/null

exit 0
endef

define Package/luci-app-dashboard/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/dashboard-traffic stop 2>/dev/null || true
	/etc/init.d/dashboard-traffic disable 2>/dev/null || true
fi

exit 0
endef

define Package/luci-app-dashboard/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

# opkg runs this as "remove" on real removal but also as
# "upgrade|abort-upgrade|abort-install|disappear" while upgrading or rolling a
# failed install back (with PKG_UPGRADE=1). apk registers it as post-deinstall,
# which only runs on real removal. Only a real removal must delete the
# configuration and sign the user out.
[ "$${PKG_UPGRADE}" = "1" ] && exit 0
case "$$1" in
	upgrade|abort-upgrade|abort-install|disappear)
		exit 0
		;;
esac

# The dashboard keeps no mandatory configuration file, but remove everything
# any version of it may have written, including the package manager leftovers.
rm -f /etc/config/luci-app-dashboard /etc/config/luci-app-dashboard-opkg
rm -f /etc/config/luci-app-dashboard.apk-new /etc/config/luci-app-dashboard-opkg.apk-new
rm -f /etc/config/dashboard /etc/config/dashboard-opkg /etc/config/dashboard.apk-new
rm -f /etc/config/home-dashboard /etc/config/pulse

# Drop runtime state and cached LuCI data so the menu disappears immediately.
rm -f /tmp/luci-indexcache /tmp/luci-indexcache.* /tmp/dashboard-traffic.*
rm -rf /tmp/luci-modulecache/

# Invalidate every rpcd session: the browser is signed out on its next request
# instead of showing a broken dashboard entry. The destroy runs two seconds
# later in the background so that an uninstall started from the LuCI package
# page still gets its response back before the session disappears.
(
	sleep 2
	ubus_bin=$$(command -v ubus 2>/dev/null)
	[ -n "$$ubus_bin" ] || [ ! -x /sbin/ubus ] || ubus_bin=/sbin/ubus
	[ -n "$$ubus_bin" ] || exit 0
	"$$ubus_bin" call session list 2>/dev/null |
		sed -n 's/.*"ubus_rpc_session"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F]\{32\}\)".*/\1/p' |
		sort -u |
		while read -r sid; do
			case "$$sid" in
				00000000000000000000000000000000|"")
					continue
					;;
			esac
			"$$ubus_bin" call session destroy "{\"ubus_rpc_session\":\"$$sid\"}" >/dev/null 2>&1
		done
) </dev/null >/dev/null 2>&1 &

exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
