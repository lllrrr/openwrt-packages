# SPDX-License-Identifier: Apache-2.0
#
# luci-app-monitor_passwall2 — Passwall2 / sing-box 分流监控面板（只读）
#
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-monitor_passwall2
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_MAINTAINER:=ywgf88
PKG_LICENSE:=Apache-2.0

LUCI_TITLE:=Passwall2 / sing-box 分流监控
LUCI_DESCRIPTION:=只读展示 Passwall2/sing-box 活跃连接走向、出口节点、按设备流量与实时速率、节点延迟；仅读取运行状态，不修改配置。
LUCI_DEPENDS:=+luci-base

include $(TOPDIR)/luci.mk

# call BuildPackage - OpenWrt buildroot signature
