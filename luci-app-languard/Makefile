include $(TOPDIR)/rules.mk

PKG_NAME:=zora-core
PKG_VERSION:=3.6.0
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=rheatin

LUCI_TITLE:=Zora Core router control, traffic & QoS daemon
# sing-box 是 WireGuard 页签的运行时依赖:端点本身就是它,加 peer 也靠它签钥匙
LUCI_DEPENDS:=+luci-base +rpcd +nftables +firewall4 +coreutils +coreutils-sleep +bash +sing-box +jq +curl
LUCI_PKGARCH:=all

define Package/zora-core/conffiles
/etc/zora/autodirect.json
/etc/zora/autodirect-priority.txt
endef

# luci.mk copies root/ without preserving the execute bit, and rpcd refuses to
# run a handler it cannot exec, so restore the modes after the generic install.
define Package/zora-core/install
	$(call Package/luci/install/template,$(1),.)
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd $(1)/usr/libexec $(1)/usr/sbin $(1)/www/cgi-bin $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/zora.core $(1)/usr/libexec/rpcd/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/libexec/zora-realip $(1)/usr/libexec/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-watch $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-dnslearn $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-autodirect $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-update $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/www/cgi-bin/zora-upload $(1)/www/cgi-bin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/etc/init.d/zora-watch $(1)/etc/init.d/
	$(INSTALL_DIR) $(1)/usr/lib/lua/zora $(1)/usr/share/rpcd/acl.d $(1)/etc/zora
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/lib/lua/zora/*.lua $(1)/usr/lib/lua/zora/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/share/rpcd/acl.d/zora-core.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/etc/zora/autodirect.json $(1)/etc/zora/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/etc/zora/autodirect-priority.txt $(1)/etc/zora/
endef

include $(TOPDIR)/feeds/luci/luci.mk

define Package/zora-core/postinst
$(file <$(CURDIR)/postinst)
endef

define Package/zora-core/prerm
$(file <$(CURDIR)/prerm)
endef

define Package/zora-core/postrm
$(file <$(CURDIR)/postrm)
endef

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,zora-core))
