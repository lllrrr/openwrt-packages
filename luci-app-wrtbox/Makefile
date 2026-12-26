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
# Hard dependencies: pure user-space packages that exist in every feed, so the
# plugin itself is always installable (even on firmware whose kernel ABI does
# not match the kmods feed).
#   luci-base/rpcd/ucode + modules  web UI, rpcd ucode backend, ubus/uci/fs APIs
#   curl + ca-bundle                core download, subscription and rule-set fetch
# Everything that has to match the running kernel (kmod-tun, kmod-veth,
# kmod-sched-*, kmod-nft-tproxy/-socket/-queue, nftables) is NOT a hard
# dependency: the package manager would refuse to install the whole plugin when
# one kmod is missing from the feed. Instead postinst runs dep-check.sh, which
# installs only what is missing and skips what the firmware already provides
# (built-in modules or packages already installed).
# sing-box itself is not a package dependency either: the app downloads and
# manages the core binary under /usr/libexec/wrtbox on its own.
LUCI_DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci \
	+curl +ca-bundle
LUCI_PKGARCH:=all

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=wrtbox

include $(TOPDIR)/feeds/luci/luci.mk

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
mkdir -p /etc/wrtbox/profiles /etc/wrtbox/providers /usr/libexec/wrtbox /tmp/log
chmod 0755 /etc/init.d/wrtbox 2>/dev/null || true
chmod 0755 /usr/libexec/wrtbox/core-manager.sh \
	/usr/libexec/wrtbox/sub-manager.uc \
	/usr/libexec/wrtbox/fw4-tun.sh \
	/usr/libexec/wrtbox/dns-upstream.sh \
	/usr/libexec/wrtbox/cron-task.sh \
	/usr/libexec/wrtbox/rotate-log.sh \
	/usr/libexec/wrtbox/dep-check.sh 2>/dev/null || true
/bin/sh /etc/uci-defaults/99-wrtbox >/dev/null 2>&1 || true
rm -rf /tmp/luci-indexcache /tmp/luci-modulecache/*
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
# Check the runtime dependencies and install what is missing. The package
# manager still holds its database lock while this script runs, so start it
# detached: dep-check.sh waits for the lock, skips what is already installed,
# and never fails the installation.
if command -v nohup >/dev/null 2>&1; then
	nohup /bin/sh -c 'sleep 3; /usr/libexec/wrtbox/dep-check.sh ensure' >/dev/null 2>&1 &
else
	/bin/sh -c 'sleep 3; /usr/libexec/wrtbox/dep-check.sh ensure' >/dev/null 2>&1 &
fi
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/wrtbox stop >/dev/null 2>&1 || true
/etc/init.d/wrtbox disable >/dev/null 2>&1 || true
/usr/libexec/wrtbox/cron-task.sh remove >/dev/null 2>&1 || true
# Restore dnsmasq's original upstream in case stop_service did not run
# (e.g. service not registered in procd). Never leave a dead DNS port behind.
[ -x /usr/libexec/wrtbox/dns-upstream.sh ] && /usr/libexec/wrtbox/dns-upstream.sh restore >/dev/null 2>&1 || true
exit 0
endef

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,$(PKG_NAME)))
