#
# LuCI WireGuard Manager (wg-easy style)
#
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wgmanager
PKG_VERSION:=1.1.0
PKG_RELEASE:=10

PKG_LICENSE:=Apache-2.0
PKGARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-wgmanager
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=WireGuard Manager (wg-easy style)
  DEPENDS:=+luci-base +luci-lib-uqr +wireguard-tools +kmod-wireguard \
	+ucode +ucode-mod-fs +ucode-mod-uci
  PKGARCH:=all
endef

define Package/luci-app-wgmanager/description
  Manage a WireGuard server and its clients from LuCI, similar to wg-easy.
  Generates key pairs, client QR codes and keeps configuration in UCI.
endef

define Build/Compile
endef

define Package/luci-app-wgmanager/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_DIR) $(1)/usr/share/wgmanager
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/wgmanager
	$(INSTALL_CONF) ./root/etc/config/wgmanager $(1)/etc/config/
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-wgmanager.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-wgmanager.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.wgmanager $(1)/usr/libexec/rpcd/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_lib.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_store.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_fw.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_check.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_server.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_client.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_apply.uc $(1)/usr/share/wgmanager/
	$(INSTALL_BIN) ./root/usr/share/wgmanager/wg-apply.sh $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_backup.uc $(1)/usr/share/wgmanager/
	$(INSTALL_DATA) ./root/usr/share/wgmanager/wgmanager_rpc.uc $(1)/usr/share/wgmanager/
	$(INSTALL_BIN) ./root/usr/share/wgmanager/expire-daemon.sh $(1)/usr/share/wgmanager/
	$(INSTALL_BIN) ./root/etc/init.d/wgmanager $(1)/etc/init.d/wgmanager
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/wgmanager/overview.js $(1)/www/luci-static/resources/view/wgmanager/
	echo "$(PKG_VERSION)-r$(PKG_RELEASE)" > $(1)/usr/share/wgmanager/version
endef

define Package/luci-app-wgmanager/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
rm -f /tmp/luci-indexcache.*
/etc/init.d/wgmanager enable >/dev/null 2>&1 || true
/etc/init.d/wgmanager restart >/dev/null 2>&1 || true
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
exit 0
endef

define Package/luci-app-wgmanager/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
/etc/init.d/wgmanager stop >/dev/null 2>&1 || true
/etc/init.d/wgmanager disable >/dev/null 2>&1 || true
exit 0
endef

$(eval $(call BuildPackage,luci-app-wgmanager))
