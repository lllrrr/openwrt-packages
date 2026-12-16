include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for PortWeaver
LUCI_DEPENDS:=+luci-base
LUCI_PKGARCH:=all

PKG_NAME:=luci-app-portweaver
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

define Build/Prepare/luci-app-portweaver
	@test -s htdocs/luci-static/resources/view/portweaver/config.js && \
		test -s htdocs/luci-static/resources/view/portweaver/async/portweaver-taplo.js || { \
		echo "Missing LuCI assets. Run pnpm package:generate and use dist/package/$(PKG_NAME), or use the prebuilt 'package' branch feed (see README)." >&2; \
		exit 1; \
	}
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
