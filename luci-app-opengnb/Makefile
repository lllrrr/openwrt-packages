# SPDX-License-Identifier: Apache-2.0
#
# Copyright 2026 Charles Chan <hollidgelongsun157@gmail.com>
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for OpenGNB
LUCI_DEPENDS:=+luci-base +opengnb

PKG_MAINTAINER:=Charles Chan <hollidgelongsun157@gmail.com>
PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE

include $(if $(wildcard $(CURDIR)/$(TOPDIR)/feeds/luci/luci.mk),$(CURDIR)/../../luci.mk,$(TOPDIR)/feeds/luci/luci.mk)

# call BuildPackage - OpenWrt buildroot signature
