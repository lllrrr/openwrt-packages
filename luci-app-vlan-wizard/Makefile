include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-vlan-wizard
PKG_VERSION:=1.5
PKG_RELEASE:=1
PKG_MAINTAINER:=WorkBuddy
LUCI_TITLE:=VLAN 配置向导（宽带/IPTV 单线复用）
LUCI_DESCRIPTION:=图形化一键配置 802.1Q VLAN、宽带拨号与 IPTV 单线复用，自带配置备份与回滚
LUCI_DEPENDS:=+luci-compat
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
