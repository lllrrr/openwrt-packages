# SPDX-License-Identifier: Apache-2.0

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-mosdns-ui
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=moyu <xueluoyinhua_5918@foxmail.com>

LUCI_TITLE:=LuCI support for native MosDNS v5
LUCI_DESCRIPTION:=Lightweight native LuCI dashboard and configuration manager for MosDNS v5 (rpcd/ucode + pure SVG charts, zero UCI override, tmpfs ring-buffer metrics).
LUCI_PKGARCH:=all
LUCI_MINIFY_CSS:=0
LUCI_DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +ucode-mod-fs +ucode-mod-digest +curl

include $(firstword $(wildcard $(TOPDIR)/feeds/luci/luci.mk $(TOPDIR)/feeds/luci/luci.mk))

# call BuildPackage - OpenWrt buildroot signature
