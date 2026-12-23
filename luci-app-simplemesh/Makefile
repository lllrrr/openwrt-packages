include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-simplemesh
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

LUCI_TITLE:=LuCI support for Simple Mesh Wi-Fi Roaming (802.11k/v/r)
LUCI_DEPENDS:=+luci-base
LUCI_PKGARCH:=all

define Package/luci-app-simplemesh/conffiles
/etc/config/simplemesh
endef

define Package/luci-app-simplemesh/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	chmod 0755 /etc/init.d/simplemesh /etc/uci-defaults/99-luci-app-simplemesh /usr/bin/simplemesh-apply 2>/dev/null || true
	/etc/init.d/simplemesh enable 2>/dev/null || true
	/etc/init.d/simplemesh start >/dev/null 2>&1 || true
	rm -f /tmp/luci-indexcache* 2>/dev/null || true
	rm -rf /tmp/luci-modulecache/* 2>/dev/null || true
	/etc/init.d/rpcd restart 2>/dev/null || true
}
exit 0
endef

define Package/luci-app-simplemesh/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/etc/init.d/simplemesh stop >/dev/null 2>&1 || true
	/etc/init.d/simplemesh disable >/dev/null 2>&1 || true
}
exit 0
endef

ifneq ($(wildcard $(TOPDIR)/feeds/luci/luci.mk),)
include $(TOPDIR)/feeds/luci/luci.mk
else
include $(TOPDIR)/feeds/luci/luci.mk
endif

# call BuildPackage - OpenWrt buildroot signature
