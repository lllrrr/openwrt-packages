include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wrtbox
# Version defaults to the build timestamp (YYMMDD_HHMM): whatever time the
# package is built at becomes its version. apk's version grammar forbids '_'
# before digits, so the packaged version swaps it for '.' (261129.1455) while
# release tags keep the underscore form. Pass WRTBOX_BUILD_VERSION=<v> to pin
# a specific timestamp (CI does this so the tag matches the built package).
WRTBOX_BUILD_VERSION:=$(if $(WRTBOX_BUILD_VERSION),$(WRTBOX_BUILD_VERSION),$(shell date +%y%m%d_%H%M))
PKG_VERSION:=$(subst _,.,$(WRTBOX_BUILD_VERSION))
# No -r<revision> suffix: the build timestamp alone is the version, so the
# package file is named e.g. luci-app-wrtbox-261129.1455.apk. Must be defined
# empty explicitly because luci.mk defaults PKG_RELEASE to 1. Two builds
# inside the same minute share one version by design.
PKG_RELEASE:=

LUCI_TITLE:=LuCI support for WRTBox (sing-box Community Edition)
LUCI_DESCRIPTION:=Web interface and automation manager for reF1nd sing-box Community Edition with independent core management, CDN acceleration, and JSON subscription hot-reload.
LUCI_DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci +curl +ca-bundle
LUCI_PKGARCH:=all

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=wrtbox

include $(TOPDIR)/feeds/luci/luci.mk

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
mkdir -p /etc/wrtbox/profiles /usr/libexec/wrtbox /tmp/log
chmod 0755 /etc/init.d/wrtbox 2>/dev/null || true
chmod 0755 /usr/libexec/wrtbox/core-manager.sh \
	/usr/libexec/wrtbox/sub-manager.uc \
	/usr/libexec/wrtbox/fw4-tun.sh \
	/usr/libexec/wrtbox/cron-task.sh 2>/dev/null || true
/bin/sh /etc/uci-defaults/99-wrtbox >/dev/null 2>&1 || true
rm -rf /tmp/luci-indexcache /tmp/luci-modulecache/*
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/wrtbox stop >/dev/null 2>&1 || true
/etc/init.d/wrtbox disable >/dev/null 2>&1 || true
/usr/libexec/wrtbox/cron-task.sh remove >/dev/null 2>&1 || true
exit 0
endef

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,$(PKG_NAME)))
