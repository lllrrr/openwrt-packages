#
# Copyright (C) 2026 permails <logo@permails.com>
#
# This is free software, licensed under the Apache License, Version 2.0.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-headscale
PKG_VERSION:=1.26.11
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKG_AUTHOR:=permails <logo@permails.com>
PKG_MAINTAINER:=permails <logo@permails.com>

LUCI_TITLE:=LuCI Support for Headscale Control Server
LUCI_DESCRIPTION:=LuCI web interface for managing the Headscale coordination server.
LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +headscale
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
