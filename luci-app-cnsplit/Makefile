include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-cnsplit
PKG_VERSION:=1.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-cnsplit
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=IPv4 domestic routing and secondary gateway
  PKGARCH:=all
  DEPENDS:=+luci-base +rpcd-mod-file +firewall4 +ip-full +uclient-fetch +ca-bundle
endef

define Build/Compile
endef

define Package/luci-app-cnsplit/conffiles
/etc/config/cnsplit
endef

define Package/luci-app-cnsplit/install
	$(CP) ./root/* $(1)/
	$(INSTALL_BIN) ./root/etc/init.d/cnsplit $(1)/etc/init.d/cnsplit
	$(INSTALL_BIN) ./root/usr/libexec/cnsplit $(1)/usr/libexec/cnsplit
endef

$(eval $(call BuildPackage,luci-app-cnsplit))
