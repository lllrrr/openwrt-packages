include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-cfip
PKG_VERSION:=1.0.1
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-or-later
PKG_MAINTAINER:=cfip

LUCI_TITLE:=LuCI support for Cloudflare IP Optimizer and GitHub Sync
LUCI_DEPENDS:=+luci-base +curl +ca-bundle +jshn
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
