#
# Copyright (C) 2026 Arthur97172 <Arthur97172@users.noreply.github.com>
#
# This is free software, licensed under the GNU General Public License v3.0
# (SPDX: GPL-3.0-only).
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-switch-manager
PKG_VERSION:=1.4.0
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

LUCI_TITLE:=LuCI Switch Manager
LUCI_DESCRIPTION:=DSA switch discovery, port, bridge and VLAN management
LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-rtnl +ip-full
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>
LUCI_URL:=https://github.com/Arthur97172/luci-app-switch-manager

# Keep the translation package on the same version as the app package.
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)

# LuCI's CSS minifier (csstidy 1.3) rewrites modern syntax such as custom
# properties, grid and env(). Ship the sources as tested instead.
LUCI_MINIFY_CSS:=0
LUCI_MINIFY_JS:=0

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
