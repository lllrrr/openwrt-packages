include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-zora
PKG_VERSION:=4.6.1
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=rheatin

include $(TOPDIR)/include/package.mk

define Package/luci-theme-zora
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=4. Themes
  TITLE:=Zora LuCI theme and telemetry console
  DEPENDS:=+luci-base
  PKGARCH:=all
endef

define Package/luci-theme-zora/description
  Warm dark-glass LuCI theme and Bento telemetry console for Zora Core.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	[ -f $(CURDIR)/LICENSE ] && $(CP) $(CURDIR)/LICENSE $(PKG_BUILD_DIR)/ || true
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/luci-theme-zora/install
	if [ -d $(CURDIR)/root ]; then $(CP) $(CURDIR)/root/. $(1)/; fi
	if [ -d $(CURDIR)/htdocs ]; then \
		$(INSTALL_DIR) $(1)/www; \
		$(CP) $(CURDIR)/htdocs/. $(1)/www/; \
	fi
	if [ -d $(CURDIR)/ucode ]; then \
		$(INSTALL_DIR) $(1)/usr/share/ucode/luci; \
		$(CP) $(CURDIR)/ucode/. $(1)/usr/share/ucode/luci/; \
	fi
	if [ -d $(1)/etc/uci-defaults ]; then \
		chmod 755 $(1)/etc/uci-defaults/*; \
	fi
	find $(1)/www $(1)/usr/share/ucode/luci $(1)/usr/share/luci $(1)/usr/share/rpcd \
		-type d -exec chmod 755 {} + 2>/dev/null || true
	find $(1)/www $(1)/usr/share/ucode/luci $(1)/usr/share/luci $(1)/usr/share/rpcd \
		-type f -exec chmod 644 {} + 2>/dev/null || true
endef

define Package/luci-theme-zora/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	if command -v uci >/dev/null 2>&1 && [ -f /etc/config/luci ]; then
		uci -q get luci.themes >/dev/null 2>&1 || uci -q set luci.themes=internal
		uci -q set luci.themes.Zora='/luci-static/zora'
		uci -q commit luci
	fi
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
	[ -x /etc/init.d/rpcd ] && /etc/init.d/rpcd reload >/dev/null 2>&1 || true
}
exit 0
endef

define Package/luci-theme-zora/prerm
#!/bin/sh
ACTION="$${1:-remove}"
[ -n "$${IPKG_INSTROOT}" ] || {
	if [ "$$ACTION" != "upgrade" ]; then
		if command -v uci >/dev/null 2>&1 && [ -f /etc/config/luci ]; then
			if [ "$$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/zora" ]; then
				uci -q set luci.main.mediaurlbase='/luci-static/bootstrap'
			fi
			uci -q delete luci.themes.Zora
			uci -q commit luci
		fi
		rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
	fi
}
exit 0
endef

$(eval $(call BuildPackage,luci-theme-zora))
