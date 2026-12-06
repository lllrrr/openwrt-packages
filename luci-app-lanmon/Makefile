include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-lanmon
PKG_VERSION:=1.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-lanmon
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LAN realtime per-host traffic monitor
  DEPENDS:=+luci-base +nftables-json
  PKGARCH:=all
endef

define Package/luci-app-lanmon/description
 Real-time per-host LAN traffic monitor. Uses per-IP nftables counters
 inserted before flow-offload, so statistics stay accurate even with
 hardware acceleration enabled; plus a WAN interface total from
 /proc/net/dev. Pure busybox shell, no Python.
endef

define Build/Compile
endef

define Package/luci-app-lanmon/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) ./files/lanmon.sh $(1)/usr/bin/lanmon.sh
	$(INSTALL_BIN) ./files/lanmon-counter.sh $(1)/usr/bin/lanmon-counter.sh
	$(INSTALL_BIN) ./files/lanmon-daemon.sh $(1)/usr/bin/lanmon-daemon.sh
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/lanmon.init $(1)/etc/init.d/lanmon
	$(INSTALL_DIR) $(1)/etc/rc.d
	$(LN) ../init.d/lanmon $(1)/etc/rc.d/S99lanmon
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files/luci.lanmon $(1)/usr/libexec/rpcd/luci.lanmon
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/lanmon
	$(INSTALL_DATA) ./files/overview.js $(1)/www/luci-static/resources/view/lanmon/overview.js
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./files/menu.json $(1)/usr/share/luci/menu.d/luci-app-lanmon.json
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files/acl.json $(1)/usr/share/rpcd/acl.d/luci-app-lanmon.json
endef

$(eval $(call BuildPackage,luci-app-lanmon))
