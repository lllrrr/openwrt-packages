#
# Copyright (C) 2026 YourName
#
# This is free software, licensed under the Apache License, Version 2.0.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-pushplus
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_MAINTAINER:=YourName
PKG_LICENSE:=MIT

# 纯脚本 + Lua 界面插件，无二进制编译产物，架构无关，可在 x86_64 / aarch64 等通用安装
LUCI_TITLE:=PushPlus 路由器状态推送
LUCI_DEPENDS:=+curl +luci-compat
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
