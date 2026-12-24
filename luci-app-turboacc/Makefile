# SPDX-License-Identifier: GPL-3.0-only
#
# Copyright (C) 2026 Arthur97172

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-turboacc
PKG_VERSION:=1.3.5
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

LUCI_TITLE:=LuCI support for TurboACC
LUCI_DESCRIPTION:=Accelerate the router forwarding path with firewall4 flow offloading, \
	Shortcut-FE, MediaTek HNAT, QCA NSS ECM, full-cone NAT and TCP congestion control. \
	The package is architecture independent and supports both ARM and x86 targets.
LUCI_DEPENDS:=+luci-base +firewall4 +ucode +ucode-mod-fs +ucode-mod-uci
LUCI_PKGARCH:=all
LUCI_URL:=https://github.com/Arthur97172/luci-app-turboacc
LUCI_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

# Post-deinstall hook. Four jobs:
#
# 1. Remove /etc/config/turboacc so a later reinstall starts from defaults
#    instead of restoring the old settings.
#
# 2. Clear LuCI's menu/module caches so the removed page disappears right
#    away instead of staying in a stale menu.
#
# 3. Restart ucitrack, which re-reads /usr/share/ucitrack/ and drops the
#    config.change trigger it had registered from this package's JSON file
#    (the file itself is already gone by now).
#
# 4. Log the web UI out. LuCI sessions live in rpcd's memory (the session ubus
#    object), not on disk, so restarting rpcd is what invalidates them: the
#    browser's stored session id stops resolving and its next request lands on
#    the login page.
#
# apk runs this script synchronously for the package-manager RPC call that
# started the removal, and that call is served by rpcd. Restarting rpcd right
# here would kill the process running the uninstall, so the restart is
# detached with setsid and delayed until the package manager has returned.
#
# This must stay above the luci.mk include: luci.mk calls BuildPackage while
# being included, and BuildPackage reads the Package/<name>/postrm variable at
# that moment.
define Package/luci-app-turboacc/postrm
#!/bin/sh
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
# opkg runs the OLD package's postrm with arg "upgrade" during a version
# upgrade and "remove" on a real removal; apk never runs post-deinstall on
# upgrade (it uses post-upgrade instead), so this guard is right for both.
case "$$1" in *upgrade*) exit 0 ;; esac
# Installing into another root (image build, extroot) must not touch the
# running system.
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /etc/config/turboacc
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
[ -x /etc/init.d/ucitrack ] && /etc/init.d/ucitrack restart >/dev/null 2>&1
if command -v setsid >/dev/null 2>&1; then
	setsid /bin/sh -c 'sleep 2; /etc/init.d/rpcd restart' </dev/null >/dev/null 2>&1 &
else
	( sleep 2; /etc/init.d/rpcd restart ) </dev/null >/dev/null 2>&1 &
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# The buildroot metadata scanner finds packages by grepping their Makefile for
# this line, so it must stay even though luci.mk already calls BuildPackage.
# call BuildPackage - OpenWrt buildroot signature
