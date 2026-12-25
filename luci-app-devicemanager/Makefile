#
# This is free software, licensed under the GNU General Public License v2.
# See /LICENSE for more information.
# Copyright (C) 2026 @Mige99 
#
include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for Device Manager (device status, speed, ACL and schedule)
LUCI_PKG_CONFLICTS:=luci-app-clientstatus
LUCI_DEPENDS:=+devicemanager +luci-compat
LUCI_PKGARCH:=all

PKG_VERSION:=2.0.0
PKG_RELEASE:=1

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,luci-app-devicemanager))
