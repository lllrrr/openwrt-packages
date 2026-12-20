# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wgfast
PKG_VERSION:=1.0.1
PKG_RELEASE:=3

LUCI_TITLE:=LuCI Support for WireGuard Fast Pairing (WGFast)
LUCI_DESCRIPTION:=Simplified OpenWrt WireGuard hub/spoke and mobile/PC setup with one-click export, import, automatic LAN zone binding, WAN port rule, and SNAT management.
LUCI_DEPENDS:=+luci-base +wireguard-tools +kmod-wireguard +jshn
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
