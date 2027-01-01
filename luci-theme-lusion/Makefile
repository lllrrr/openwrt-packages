#
# Lusion — a glass-style LuCI theme for OpenWrt / ImmortalWrt
# Licensed under the Apache License 2.0
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-lusion
PKG_VERSION:=0.3.6
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKGARCH:=all

include $(INCLUDE_DIR)/package.mk

define Package/luci-theme-lusion
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=Themes
  TITLE:=Lusion — glass-style LuCI theme
  DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +ucode-mod-socket
  PKGARCH:=all
endef

define Package/luci-theme-lusion/description
  Lusion is a glass-style LuCI theme for OpenWrt / ImmortalWrt 23.05+ (ucode LuCI).
  It ships a read-only home dashboard (traffic, resources, clients, WAN info,
  optional PON optical module), collapsible cards, flat expandable sidebar,
  mobile dock generated from the LuCI menu tree, light/dark/auto modes and a
  wallpaper login page.
endef

define Package/luci-theme-lusion/conffiles
/etc/config/lusion
endef

define Build/Compile
endef

define Package/luci-theme-lusion/install
	$(INSTALL_DIR) $(1)/www/luci-static/lusion
	$(CP) ./htdocs/luci-static/lusion/. $(1)/www/luci-static/lusion/
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/lusion
	$(CP) ./htdocs/luci-static/resources/menu-lusion.js $(1)/www/luci-static/resources/
	$(CP) ./htdocs/luci-static/resources/view/lusion/. $(1)/www/luci-static/resources/view/lusion/
	$(INSTALL_DIR) $(1)/usr/share/ucode/luci/template/themes/lusion
	$(CP) ./ucode/template/themes/lusion/. $(1)/usr/share/ucode/luci/template/themes/lusion/
	$(CP) ./root/. $(1)/
endef

define Package/luci-theme-lusion/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
if [ -z "$$PKG_UPGRADE" ]; then
	[ -x /etc/uci-defaults/85_luci-theme-lusion ] && /etc/uci-defaults/85_luci-theme-lusion
fi
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null
exit 0
endef

define Package/luci-theme-lusion/postrm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
[ "$$1" = upgrade ] && exit 0
uci -q delete luci.themes.Lusion
if [ "$$(uci -q get luci.main.mediaurlbase)" = "/luci-static/lusion" ]; then
	if [ -d /www/luci-static/design ] && [ -f /etc/config/design ]; then
		uci set luci.main.mediaurlbase=/luci-static/design
	elif [ -d /www/luci-static/bootstrap ]; then
		uci set luci.main.mediaurlbase=/luci-static/bootstrap
	elif [ -d /www/luci-static/argon ]; then
		uci set luci.main.mediaurlbase=/luci-static/argon
	else
		uci -q delete luci.main.mediaurlbase
	fi
fi
uci commit luci
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null
exit 0
endef

$(eval $(call BuildPackage,luci-theme-lusion))