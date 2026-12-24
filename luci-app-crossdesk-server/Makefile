#
# Copyright (C) 2026 OpenWrt CrossDesk Server Contributors
#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-crossdesk-server
PKG_VERSION:=$(if $(CROSSDESK_PKG_VERSION),$(CROSSDESK_PKG_VERSION),1.1.42)
PKG_RELEASE:=$(if $(CROSSDESK_PKG_RELEASE),$(CROSSDESK_PKG_RELEASE),3)

PKG_LICENSE:=MIT
PKG_MAINTAINER:=OpenWrt CrossDesk Contributors

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-crossdesk-server
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for CrossDesk Server
  PKGARCH:=all
  DEPENDS:=+luci-base +crossdesk-server
endef

define Package/luci-app-crossdesk-server/description
  OpenWrt LuCI web management interface for CrossDesk Server and Coturn integration.
endef

define Build/Prepare
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/luci-app-crossdesk-server/install
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-crossdesk-server.json \
		$(1)/usr/share/luci/menu.d/luci-app-crossdesk-server.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-crossdesk-server.json \
		$(1)/usr/share/rpcd/acl.d/luci-app-crossdesk-server.json

	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.crossdesk \
		$(1)/usr/libexec/rpcd/luci.crossdesk

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view
	$(INSTALL_DATA) ./root/www/luci-static/resources/view/crossdesk-server.js \
		$(1)/www/luci-static/resources/view/crossdesk-server.js
endef

define Package/luci-app-crossdesk-server/postinst
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
	/etc/init.d/rpcd reload >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-crossdesk-server/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
	/etc/init.d/rpcd reload >/dev/null 2>&1 || true
fi
exit 0
endef

$(eval $(call BuildPackage,luci-app-crossdesk-server))
