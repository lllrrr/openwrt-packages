include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-terminal-manager
PKG_VERSION:=1.0.0
PKG_RELEASE:=38

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=OpenWrt

LUCI_TITLE:=Lightweight LAN Terminal Manager
LUCI_DEPENDS:=+lua +libubus-lua +libubox-lua +luci-base +rpcd +nlbwmon +ip-bridge
LUCI_PKGARCH:=all

define Package/luci-app-terminal-manager/install
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/terminal-manager $(1)/etc/init.d/terminal-manager
	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) ./root/usr/libexec/terminal-managerd.lua $(1)/usr/libexec/terminal-managerd.lua
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage
