# SPDX-License-Identifier: MIT
include $(TOPDIR)/rules.mk

LUCI_TITLE:=StateData - CPU, memory and disk monitor
LUCI_DESCRIPTION:=Real-time and historical CPU, memory, disk and process monitoring for LuCI
ifeq ($(SDK),1)
LUCI_DEPENDS:=
else
LUCI_DEPENDS:=+luci-base +rpcd +ucode +ucode-mod-fs +ucode-mod-uloop
endif
LUCI_EXTRA_DEPENDS:=luci-base (>=0), rpcd (>=0), ucode (>=0), ucode-mod-fs (>=0), ucode-mod-uloop (>=0)
LUCI_PKGARCH:=all
LUCI_MAINTAINER:=weicaixian86
LUCI_URL:=https://github.com/weicaixian86/luci-app-statedata
LUCI_MINIFY_JS:=0
LUCI_MINIFY_CSS:=0

PKG_NAME:=luci-app-statedata
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT

define Package/luci-app-statedata/postinst
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/statedata enable >/dev/null 2>&1
	/etc/init.d/statedata restart >/dev/null 2>&1
	rm -f /tmp/luci-indexcache.* 2>/dev/null
	rm -rf /tmp/luci-modulecache 2>/dev/null
	/etc/init.d/rpcd reload >/dev/null 2>&1 || true
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
