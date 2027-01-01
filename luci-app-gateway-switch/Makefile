include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-gateway-switch
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_LICENSE:=MIT
PKG_MAINTAINER:=OpenWrt user
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-gateway-switch
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Gateway switch (LuCI app)
  DEPENDS:=+luci-base +luci-compat +dnsmasq
  PKGARCH:=all
endef

define Package/luci-app-gateway-switch/description
  One-click switch of the internet egress between the main router and an x86
  bypass router, with optional cron auto-guard that falls back to the main
  router when the bypass router goes offline. Ships a LuCI page under
  Services menu.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./files/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	# pure shell + lua, nothing to compile
endef

define Package/luci-app-gateway-switch/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/etc/config/gateway_switch $(1)/etc/config/gateway_switch

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/etc/init.d/gateway-switch $(1)/etc/init.d/gateway-switch

	$(INSTALL_DIR) $(1)/root
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/gateway-switch.sh $(1)/root/gateway-switch.sh
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/gateway-auto.sh $(1)/root/gateway-auto.sh
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/proxy-tools.sh $(1)/root/proxy-tools.sh

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/usr/lib/lua/luci/gateway_switch_status.lua $(1)/usr/lib/lua/luci/gateway_switch_status.lua

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/controller
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/usr/lib/lua/luci/controller/gateway_switch.lua $(1)/usr/lib/lua/luci/controller/gateway_switch.lua

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/model/cbi
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/usr/lib/lua/luci/model/cbi/gateway_switch.lua $(1)/usr/lib/lua/luci/model/cbi/gateway_switch.lua

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/view/gateway_switch
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/usr/lib/lua/luci/view/gateway_switch/status.htm $(1)/usr/lib/lua/luci/view/gateway_switch/status.htm
endef

$(eval $(call BuildPackage,luci-app-gateway-switch))
