include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-terminal-manager
PKG_VERSION:=1.0.0
PKG_RELEASE:=14
PKGARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LAN Terminal Manager
  DEPENDS:=+lua +libubus-lua +libubox-lua +luci-base +rpcd +nlbwmon
endef

define Package/$(PKG_NAME)/description
 Lightweight LAN terminal monitor with IPv4/IPv6, Wi-Fi metrics,
 traffic statistics, collection modes and managed device profiles.
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/terminal-manager
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./root/etc/config/terminal-manager $(1)/etc/config/terminal-manager

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/terminal-manager $(1)/etc/init.d/terminal-manager

	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_DATA) ./root/usr/libexec/terminal-managerd.lua $(1)/usr/libexec/terminal-managerd.lua

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-terminal-manager.json $(1)/usr/share/luci/menu.d/luci-app-terminal-manager.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-terminal-manager.json $(1)/usr/share/rpcd/acl.d/luci-app-terminal-manager.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/terminal-manager
	$(INSTALL_DATA) ./root/www/luci-static/resources/view/terminal-manager/main.js $(1)/www/luci-static/resources/view/terminal-manager/main.js

	$(INSTALL_DIR) $(1)/www/luci-static/resources/terminal-manager/logos
	$(INSTALL_DATA) ./root/www/luci-static/resources/terminal-manager/logos/*.svg $(1)/www/luci-static/resources/terminal-manager/logos/
	$(INSTALL_DATA) ./root/www/luci-static/resources/terminal-manager/logos/*.png $(1)/www/luci-static/resources/terminal-manager/logos/
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
