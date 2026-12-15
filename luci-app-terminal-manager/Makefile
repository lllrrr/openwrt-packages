include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-terminal-manager
PKG_VERSION:=1.0.0
PKG_RELEASE:=31

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=OpenWrt

LUCI_TITLE:=Lightweight LAN Terminal Manager
LUCI_DEPENDS:=+lua +libubus-lua +libubox-lua +luci-base +rpcd +nlbwmon +ip-bridge
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# The package consists of static LuCI/Lua files; no compilation is required.
