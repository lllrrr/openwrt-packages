include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI 自动备份：按规则定时备份 OpenWrt 配置，带网页管理界面
LUCI_DEPENDS:=+luci-base +rpcd
LUCI_PKGARCH:=all

PKG_VERSION:=1.0.3
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(TOPDIR)/feeds/luci/luci.mk

$(eval $(call BuildPackage,luci-app-autobackup))
