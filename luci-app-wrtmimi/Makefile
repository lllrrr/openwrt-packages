include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wrtmimi
# Version defaults to the build timestamp (YYMMDD_HHMM): whatever time the
# package is built at becomes its version. apk's version grammar forbids '_'
# before digits, so the packaged version swaps it for '.' (261129.1455) while
# release tags keep the underscore form. Pass WRTMIMI_BUILD_VERSION=<v> to pin
# a specific timestamp (CI does this so the tag matches the built package).
WRTMIMI_BUILD_VERSION:=$(if $(WRTMIMI_BUILD_VERSION),$(WRTMIMI_BUILD_VERSION),$(shell date +%y%m%d_%H%M))
PKG_VERSION:=$(subst _,.,$(WRTMIMI_BUILD_VERSION))
# No -r<revision> suffix: the build timestamp alone is the version, so the
# package file is named e.g. luci-app-wrtmimi-261129.1455.apk. Must be defined
# empty explicitly because luci.mk defaults PKG_RELEASE to 1. Two builds
# inside the same minute share one version by design.
PKG_RELEASE:=

LUCI_TITLE:=LuCI support for WrtMiMi (mihomo Community Edition)
LUCI_DESCRIPTION:=Web interface and automation manager for MetaCubeX mihomo Community Edition with independent core management, CDN acceleration, and YAML subscription hot-reload.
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
# mihomo itself is not a package dependency either: the app downloads and
# manages the core binary under /usr/libexec/wrtmimi on its own.
LUCI_DEPENDS:=+luci-base +rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci \
	+curl +ca-bundle +unzip
LUCI_PKGARCH:=all

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=wrtmimi

include $(TOPDIR)/feeds/luci/luci.mk

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
mkdir -p /etc/wrtmimi/profiles /etc/wrtmimi/providers /usr/libexec/wrtmimi /tmp/log
chmod 0755 /etc/init.d/wrtmimi 2>/dev/null || true
chmod 0755 /usr/libexec/wrtmimi/core-manager.sh \
	/usr/libexec/wrtmimi/sub-manager.uc \
	/usr/libexec/wrtmimi/fw4-tun.sh \
	/usr/libexec/wrtmimi/dns-upstream.sh \
	/usr/libexec/wrtmimi/cron-task.sh \
	/usr/libexec/wrtmimi/rotate-log.sh \
	/usr/libexec/wrtmimi/dep-check.sh 2>/dev/null || true
/bin/sh /etc/uci-defaults/99-wrtmimi >/dev/null 2>&1 || true
rm -rf /tmp/luci-indexcache /tmp/luci-modulecache/*
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
# Check the runtime dependencies and install what is missing. The package
# manager still holds its database lock while this script runs, so start it
# detached: dep-check.sh waits for the lock, skips what is already installed,
# and never fails the installation.
if command -v nohup >/dev/null 2>&1; then
	nohup /bin/sh -c 'sleep 3; /usr/libexec/wrtmimi/dep-check.sh ensure' >/dev/null 2>&1 &
else
	/bin/sh -c 'sleep 3; /usr/libexec/wrtmimi/dep-check.sh ensure' >/dev/null 2>&1 &
fi
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/wrtmimi stop >/dev/null 2>&1 || true
/etc/init.d/wrtmimi disable >/dev/null 2>&1 || true
/usr/libexec/wrtmimi/cron-task.sh remove >/dev/null 2>&1 || true
# Restore dnsmasq's original upstream in case stop_service did not run
# (e.g. service not registered in procd). Never leave a dead DNS port behind.
[ -x /usr/libexec/wrtmimi/dns-upstream.sh ] && /usr/libexec/wrtmimi/dns-upstream.sh restore >/dev/null 2>&1 || true
exit 0
endef

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,$(PKG_NAME)))
