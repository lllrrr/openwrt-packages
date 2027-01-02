#
# Copyright (C) 2026 Arthur97172 <Arthur97172@users.noreply.github.com>
#
# This is free software, licensed under the GNU General Public License v3.0
# (SPDX: GPL-3.0-only).
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=System Dashboard - Lightweight OpenWrt system monitoring
LUCI_DEPENDS:=+luci-base +rpcd-mod-luci +rpcd-mod-file +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uloop
LUCI_URL:=https://github.com/Arthur97172/luci-app-sysdashboard
LUCI_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

# Keep the package namespace independent of the checkout directory name.
LUCI_NAME:=luci-app-sysdashboard
LUCI_BASENAME:=sysdashboard

PKG_NAME:=luci-app-sysdashboard
PKG_VERSION:=2.1.0
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

ifeq ($(strip $(PKG_VERSION)),)
  $(error System Dashboard version must not be empty)
endif

define Build/Prepare/luci-app-sysdashboard
	$(SHELL) $(CURDIR)/generate-version.sh --write "$(PKG_VERSION)" $(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/sysdashboard/index.js
endef

# Maintainer scripts must be defined before luci.mk: it calls BuildPackage,
# which snapshots the hooks into the package build commands at that point.
define Package/luci-app-sysdashboard/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

# Make sure the directory for the shortcut list exists.
mkdir -p /etc/sysdashboard

chmod 0755 /usr/libexec/sysdashboard-luci-update \
	/usr/libexec/sysdashboard-luci-update-status \
	/usr/share/rpcd/ucode/luci.sysdashboard_tools 2>/dev/null

/etc/init.d/sysdashboard-traffic enable >/dev/null 2>&1
/etc/init.d/sysdashboard-traffic restart >/dev/null 2>&1

rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache/
/etc/init.d/rpcd reload 2>/dev/null

exit 0
endef

define Package/luci-app-sysdashboard/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/sysdashboard-traffic stop 2>/dev/null || true
	/etc/init.d/sysdashboard-traffic disable 2>/dev/null || true
fi

exit 0
endef

define Package/luci-app-sysdashboard/postrm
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

# Same-version reinstall (the "Install update" path when the release is already
# installed) is a remove+install to opkg: it runs postrm as "remove" with no
# PKG_UPGRADE. The self-update worker holds its own lock across the package
# manager call, so an active lock means this is an update, not an uninstall.
if command -v flock >/dev/null 2>&1 && [ -e /tmp/sysdashboard-luci-update.lock ]; then
	if ! ( exec 9>/tmp/sysdashboard-luci-update.lock && flock -n 9 ) 2>/dev/null; then
		exit 0
	fi
fi
if [ -d /tmp/sysdashboard-luci-update.lock.d ]; then
	_sd_pid=$$(cat /tmp/sysdashboard-luci-update.lock.d/pid 2>/dev/null)
	[ -n "$$_sd_pid" ] && kill -0 "$$_sd_pid" 2>/dev/null && exit 0
fi

# The System Dashboard keeps no mandatory configuration file, but remove
# everything the package may have written, including the package manager
# leftovers.
rm -f /etc/config/luci-app-sysdashboard /etc/config/luci-app-sysdashboard-opkg
rm -f /etc/config/luci-app-sysdashboard.apk-new /etc/config/luci-app-sysdashboard-opkg.apk-new
rm -f /etc/config/sysdashboard /etc/config/sysdashboard-opkg /etc/config/sysdashboard.apk-new

# Drop runtime state and cached LuCI data so the menu disappears immediately.
rm -f /tmp/luci-indexcache /tmp/luci-indexcache.* /tmp/sysdashboard-traffic.*
rm -rf /tmp/luci-modulecache/

# Invalidate every rpcd session: the browser is signed out on its next request
# instead of showing a broken sysdashboard entry. The destroy runs two seconds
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
