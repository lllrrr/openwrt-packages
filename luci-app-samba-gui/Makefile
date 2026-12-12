# This is free software, licensed under the Apache License, Version 2.0 .
#
# luci-app-samba-gui: 图形化 Samba 配置（目录选择器/权限点选联动/用户管理/自动共享）

include $(TOPDIR)/rules.mk

LUCI_TITLE:=Network Shares GUI - 图形化 Samba 配置（含用户管理/自动共享）
LUCI_DEPENDS:=+samba4-server
LUCI_PKGARCH:=all
PKG_VERSION:=1.2.4
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=luci-app-samba-gui

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
