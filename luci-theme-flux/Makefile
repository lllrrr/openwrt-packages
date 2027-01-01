# luci-theme-flux — OpenWrt / ImmortalWrt / LEDE package Makefile
#
# This file makes the repository itself buildable: drop the cloned repo into
# an OpenWrt source tree as `feeds/luci/themes/luci-theme-flux` (or
# `package/luci-theme-flux`), run `./scripts/feeds install luci-theme-flux`,
# then select it in `make menuconfig` under LuCI -> Themes.
#
# Design notes
#   - Pure static theme: no compiler, no Node, no po2lmo required.  The two
#     bundled bundles (flux.js / flux.css) and the compiled .lmo catalogs are
#     committed under theme/ and installed verbatim.
#   - We deliberately build on rules.mk + package.mk instead of luci.mk.
#     luci.mk expects an OpenWrt-style `src/` C-source directory (which this
#     repo does not have) and recompiles PO catalogs with the host po2lmo;
#     depending on it made the package fail on some forks.  package.mk is
#     present in every supported SDK and gives a stable BuildPackage contract.
#   - PKGARCH:=all: the package is architecture-independent, so one build
#     installs on every target.
#   - conffiles / postinst / prerm mirror the CI-built dist package exactly.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-flux
PKG_VERSION:=1.3.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILE:=LICENSE
PKGARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/luci-theme-flux
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Modern geek telemetry dashboard theme
  DEPENDS:=+luci-base
  PKGARCH:=all
endef

define Package/luci-theme-flux/description
 A modern, responsive, telemetry-style LuCI dashboard theme with native
 CGI/ubus bridges, live WAN/LAN/radio/client telemetry, a persistent settings
 drawer, English and Simplified Chinese catalogs, and both ucode (24.10+) and
 classic Lua (23.05) view templates.
endef

define Package/luci-theme-flux/conffiles
/etc/config/flux
endef

# No source compilation: stage the committed static tree into PKG_BUILD_DIR.
define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./theme/. $(PKG_BUILD_DIR)/
	$(CP) ./scripts/dispatcher.uc.patched $(PKG_BUILD_DIR)/dispatcher.uc.patched
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/luci-theme-flux/install
	$(INSTALL_DIR) $(1)/www/luci-static/flux
	$(CP) $(PKG_BUILD_DIR)/htdocs/luci-static/flux/. $(1)/www/luci-static/flux/

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/flux
	$(CP) $(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/flux/dashboard.js $(1)/www/luci-static/resources/view/flux/

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/view/themes/flux
	$(CP) $(PKG_BUILD_DIR)/luasrc/view/themes/flux/*.htm $(1)/usr/lib/lua/luci/view/themes/flux/

	$(INSTALL_DIR) $(1)/usr/share/ucode/luci/template/themes/flux
	$(CP) $(PKG_BUILD_DIR)/template/themes/flux/*.ut $(1)/usr/share/ucode/luci/template/themes/flux/

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/luci/menu.d/luci-theme-flux.json $(1)/usr/share/luci/menu.d/

	$(INSTALL_DIR) $(1)/www/cgi-bin
	$(CP) $(PKG_BUILD_DIR)/cgi-bin/flux-api $(1)/www/cgi-bin/
	$(CP) $(PKG_BUILD_DIR)/cgi-bin/flux-client $(1)/www/cgi-bin/
	$(CP) $(PKG_BUILD_DIR)/cgi-bin/flux-settings $(1)/www/cgi-bin/
	$(CP) $(PKG_BUILD_DIR)/cgi-bin/flux-snapshot-native.sh $(1)/www/cgi-bin/
	$(CP) $(PKG_BUILD_DIR)/cgi-bin/flux-wireless $(1)/www/cgi-bin/
	$(CP) $(PKG_BUILD_DIR)/cgi-bin/flux-upgrade $(1)/www/cgi-bin/
	chmod 0755 $(1)/www/cgi-bin/flux-*

	$(INSTALL_DIR) $(1)/etc/config
	$(CP) $(PKG_BUILD_DIR)/root/etc/config/flux $(1)/etc/config/

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(CP) $(PKG_BUILD_DIR)/root/etc/uci-defaults/30-luci-theme-flux $(1)/etc/uci-defaults/

	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	$(CP) $(PKG_BUILD_DIR)/root/usr/lib/lua/luci/i18n/flux.en.lmo $(1)/usr/lib/lua/luci/i18n/
	$(CP) $(PKG_BUILD_DIR)/root/usr/lib/lua/luci/i18n/flux.zh_Hans.lmo $(1)/usr/lib/lua/luci/i18n/

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/rpcd/acl.d/luci-theme-flux.json $(1)/usr/share/rpcd/acl.d/

	$(INSTALL_DIR) $(1)/usr/share/flux
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/flux/version $(1)/usr/share/flux/
	$(CP) $(PKG_BUILD_DIR)/root/usr/share/flux/gen-icons $(1)/usr/share/flux/
	$(CP) $(PKG_BUILD_DIR)/dispatcher.uc.patched $(1)/usr/share/flux/
endef

# After install, purge LuCI's compiled view/module caches so a fresh install
# cannot white-screen on stale templates from a previously selected theme.
# IPKG_INSTROOT is non-empty only during offline image assembly; on a live
# opkg/apk install it is empty, so the cleanup and the one-time dispatcher
# migration run on the device.
define Package/luci-theme-flux/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
chmod 755 /www/cgi-bin/flux-* 2>/dev/null
[ -x /usr/share/flux/gen-icons ] && /usr/share/flux/gen-icons >/dev/null 2>&1 || true
if [ -f /usr/share/flux/dispatcher.uc.patched ] && \
   [ -f /usr/share/ucode/luci/dispatcher.uc ] && \
   ! grep -q FLUX_COOKIE_MIGRATE_V1 /usr/share/ucode/luci/dispatcher.uc 2>/dev/null; then
	cp -f /usr/share/ucode/luci/dispatcher.uc /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak 2>/dev/null
	cp -f /usr/share/flux/dispatcher.uc.patched /usr/share/ucode/luci/dispatcher.uc 2>/dev/null
fi
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/ 2>/dev/null
exit 0
endef

define Package/luci-theme-flux/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ "$$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/flux" ]; then
	uci -q set luci.main.mediaurlbase=/luci-static/bootstrap
	uci -q commit luci
fi
if [ -f /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak ]; then
	mv -f /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak /usr/share/ucode/luci/dispatcher.uc 2>/dev/null
fi
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/ 2>/dev/null
exit 0
endef

$(eval $(call BuildPackage,luci-theme-flux))
