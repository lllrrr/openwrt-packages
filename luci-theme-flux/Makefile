include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-flux
PKG_VERSION:=1.3.2
PKG_RELEASE:=1
LUCI_TITLE:=Modern geek telemetry dashboard theme
LUCI_DEPENDS:=+luci-base
# Architecture-independent package. PKGARCH is the OpenWrt-standard variable;
# LUCI_PKGARCH is what luci.mk reads and maps onto PKGARCH at BuildPackage
# time. Keep both explicit and identical so every SDK/fork emits an "all" package.
PKGARCH:=all
LUCI_PKGARCH:=all

# luci.mk minifies every shipped .css with csstidy --template=highest at
# package time.  That pass collapses consecutive @font-face blocks and keeps
# only the last one, silently dropping four of our five offline brand faces
# (only Silkscreen, the final block, survived).  Result: Silkscreen/dot-matrix
# "worked" while Oxanium / Chakra Petch / Orbitron fell back to the system
# font, and the hostname/brand name looked broken on the dashboard.  Disable
# CSS minification so all @font-face declarations survive intact.  Both
# openwrt-24.10 and master luci.mk honour LUCI_MINIFY_CSS?=1.
LUCI_MINIFY_CSS:=0

# i18n: compile po/<lang>/flux.po -> flux.<lang>.lmo and install into
# /usr/lib/lua/luci/i18n/ (handled by luci.mk's po2lmo rules when PO is set).
# Catalogs shipped prebuilt in root/usr/lib/lua/luci/i18n/ are installed too.
PO = flux

# Static resources / fonts: luci.mk's default Package/$(PKG_NAME)/install
# copies PKG_BUILD_DIR/htdocs/* recursively into $(1)$(HTDOCS) with `cp -pR`,
# so htdocs/luci-static/flux/fonts/* lands in $(1)/www/luci-static/flux/fonts/
# with its directory structure and 0644 permissions intact. Do NOT redefine
# Package/luci-theme-flux/install here: luci.mk evaluates BuildPackage at
# include time, and an override would replace its UCI-defaults, luasrc/ucode,
# template and root-file installation. build.js verifies that every font in
# theme/htdocs/luci-static/flux/fonts/ is staged into dist before packaging.
define Package/luci-theme-flux/conffiles
/etc/config/flux
endef

# After install, purge LuCI's compiled view/module caches.  Without this a
# freshly installed .ipk/.apk can white-screen or fail to find the theme because
# stale cached templates from the previous theme are still served.
# IPKG_INSTROOT is non-empty only while assembling an offline image, where the
# caches do not exist; on a live install it is empty and the cleanup runs.
define Package/luci-theme-flux/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
# Ensure the telemetry CGI bridges are executable.  The bridges ship under
# root/www/cgi-bin/ (so luci.mk's cp -pR root/* installs them), but a few
# fork luci.mk variants drop mode bits; chmod defensively on every install.
chmod 755 /www/cgi-bin/flux-* 2>/dev/null
# Regenerate static favicon / touch icons from the saved UCI accent colours
# so WebKit / iOS Chrome & Safari match the desktop SVG favicon.
[ -x /usr/share/flux/gen-icons ] && /usr/share/flux/gen-icons >/dev/null 2>&1 || true
# Apply the bundled cookie-path dispatcher patch (idempotent).  Stock LuCI
# issues the sysauth cookie with path=/cgi-bin/luci, so the browser never
# sends it to the sibling /cgi-bin/flux-api bridge -> every telemetry poll
# returns 401 and the dashboard loops on the login redirect (page keeps
# refreshing forever).  Replace the live dispatcher once, keeping a stock
# backup, only when our migration marker is absent.
if [ -f /usr/share/flux/dispatcher.uc.patched ] &&    [ -f /usr/share/ucode/luci/dispatcher.uc ] &&    ! grep -q FLUX_COOKIE_MIGRATE_V1 /usr/share/ucode/luci/dispatcher.uc 2>/dev/null; then
	cp -f /usr/share/ucode/luci/dispatcher.uc /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak 2>/dev/null
	cp -f /usr/share/flux/dispatcher.uc.patched /usr/share/ucode/luci/dispatcher.uc 2>/dev/null
fi
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/ 2>/dev/null
exit 0
endef

# Safe uninstall: if the active theme still points at flux, fall back to a
# theme that will actually exist after removal (bootstrap) so LuCI keeps its
# styling instead of white-screening.  Same IPKG_INSTROOT guard as postinst;
# apk on 25.12 runs prerm with the same script contract as opkg.
define Package/luci-theme-flux/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ "$$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/flux" ]; then
	uci -q set luci.main.mediaurlbase=/luci-static/bootstrap
	uci -q commit luci
fi
# Restore the stock dispatcher if we had replaced it with the cookie-path patch.
if [ -f /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak ]; then
	mv -f /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak /usr/share/ucode/luci/dispatcher.uc 2>/dev/null
fi
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/ 2>/dev/null
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
