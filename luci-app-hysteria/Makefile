include $(TOPDIR)/rules.mk

PKG_NAME:=luci-proto-hysteria
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_LICENSE:=MIT
PKG_MAINTAINER:=luunarrr

include $(INCLUDE_DIR)/package.mk

# luci-mod-status is a dependency because the realtime graphs tab does not
# work without it. admin/status/realtime is the node of that package. When the
# package is absent, the dispatcher makes the path from the menu entry of this
# package alone, and a node that is made in that way has no title.
# ui.menu.getChildren() skips every node without a title, so the tab is absent
# from the sidebar with no message, and only a person who knows the URL reaches
# the page.
define Package/luci-proto-hysteria
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=2. Protocols
  TITLE:=Support for Hysteria2 PPP
  PKGARCH:=all
  DEPENDS:=+luci-base +luci-mod-status +hysteria2-ppp
endef

define Package/luci-proto-hysteria/description
  LuCI protocol support for Hysteria2 PPP.

  Adds a Hysteria2 PPP protocol to Network -> Interfaces, backed by the netifd
  protocol handler shipped in hysteria2-ppp. The link is then an ordinary
  OpenWrt interface: it can be brought up and down, assigned to a firewall
  zone, and given routing metrics like any other protocol.
endef

define Build/Compile
endef

# svg/hysteria-bandwidth.svg is the frame that the realtime tab draws on. The
# package ships a frame of its own because svg/bandwidth.svg of luci-mod-status
# has two polylines only: a stacked chart needs one shape for each link, and the
# link count is a runtime fact. The file itself says the rest.
#
# acl.d/luci-proto-hysteria.json holds the grants that let a LuCI session use
# the two ubus objects that the pages call. "hysteria" is shipped by
# hysteria2-ppp and is read-only: no method on it changes anything.
# "connectivity" is the daemon connectivityd: its list and status are in the
# read grant, and its recheck, which starts a measurement, is a write grant in a
# group of its own.
define Package/luci-proto-hysteria/install
	$(INSTALL_DIR) $(1)/www/luci-static/resources/protocol
	$(INSTALL_DATA) ./htdocs/luci-static/resources/protocol/hysteria.js \
		$(1)/www/luci-static/resources/protocol/hysteria.js

	# Shared by the protocol class and the status page: the reason strings and
	# the judgement about what counts as a degraded bundle. One copy, so the
	# interface list and the status page cannot disagree about the same router.
	$(INSTALL_DATA) ./htdocs/luci-static/resources/hysteria.js \
		$(1)/www/luci-static/resources/hysteria.js

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/hysteria
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/hysteria/multilink.js \
		$(1)/www/luci-static/resources/view/hysteria/multilink.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/hysteria/realtime.js \
		$(1)/www/luci-static/resources/view/hysteria/realtime.js

	$(INSTALL_DIR) $(1)/www/luci-static/resources/svg
	$(INSTALL_DATA) ./htdocs/luci-static/resources/svg/hysteria-bandwidth.svg \
		$(1)/www/luci-static/resources/svg/hysteria-bandwidth.svg

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-proto-hysteria.json \
		$(1)/usr/share/luci/menu.d/luci-proto-hysteria.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-proto-hysteria.json \
		$(1)/usr/share/rpcd/acl.d/luci-proto-hysteria.json
endef

$(eval $(call BuildPackage,luci-proto-hysteria))
