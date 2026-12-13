include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-easynet
PKG_VERSION:=1.5.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT AND LGPL-3.0-only
PKG_FLAGS:=nonshared

include $(INCLUDE_DIR)/package.mk

# Preserve the upstream static binaries exactly, including their SHA-256.
RSTRIP:=:

define Package/luci-app-easynet
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=EasyNet HQ gateway
  DEPENDS:=@TARGET_x86_64 +luci-base +rpcd-mod-ucode +ucode-mod-uci +ucode-mod-fs +ucode-mod-socket +firewall4 +wireguard-tools +kmod-wireguard +kmod-tun
endef

define Package/luci-app-easynet/conffiles
/etc/config/easynet
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/luci-app-easynet/install
	$(INSTALL_DIR) $(1)
	$(CP) ./root/* $(1)/
	$(INSTALL_DIR) $(1)/usr/lib/easynet
	$(INSTALL_BIN) ./vendor/easytier-core ./vendor/easytier-cli $(1)/usr/lib/easynet/
	$(INSTALL_DATA) ./vendor/LICENSE.EasyTier ./vendor/COPYING $(1)/usr/lib/easynet/
	chmod 0755 $(1)/etc/init.d/easynet $(1)/usr/lib/easynet/control $(1)/usr/lib/easynet/et-start
	chmod 0600 $(1)/etc/config/easynet
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./post-install $(1)/etc/uci-defaults/99-easynet
endef

define Package/luci-app-easynet/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
[ "$$1" = upgrade ] && exit 0
if [ "$$(uci -q get easynet.main.enabled)" = 1 ]; then
    echo 'Disable EasyNet and apply before removal.' >&2
    exit 1
fi
endef

$(eval $(call BuildPackage,luci-app-easynet))
