include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for side-router traffic split (chnroute + nftables)
LUCI_DEPENDS:=+luci-base +nftables-json +curl +ip-full +ca-bundle
LUCI_PKGARCH:=all

PKG_NAME:=luci-app-sidebypass
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

define Package/$(PKG_NAME)/conffiles
/etc/config/sidebypass
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
