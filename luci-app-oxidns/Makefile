include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-oxidns
# PKG_VERSION is the single user-visible semver for this project.
# It must match the newest entry in CHANGELOG.md and the vX.Y.Z release tag.
PKG_VERSION:=0.5.18
# PKG_RELEASE is the OpenWrt package revision within that semver; it increments
# only for packaging fixes, never for a new user-facing version.
# Domain rules come from the daily-refreshed geo data (core download executor),
# not from a separate baseline package.
PKG_RELEASE:=1

# Ace Editor (htdocs/luci-static/resources/oxidns-ace) is BSD-3-Clause licensed;
# both license texts are shipped in the package metadata.
PKG_LICENSE:=GPL-3.0-or-later AND BSD-3-Clause
PKG_LICENSE_FILES:=LICENSE htdocs/luci-static/resources/oxidns-ace/LICENSE
PKG_MAINTAINER:=NetForgeCN

LUCI_TITLE:=LuCI support for OxiDNS
# v2ray-geoip / v2ray-geosite supply the /usr/share/v2ray/geoip.dat and
# geosite.dat files the shipped config's file-backed providers read. A missing
# file aborts the whole resolver, so a standalone opkg/apk install of this app
# must pull both packages; the firmware kit selects them too, but the
# dependency belongs here rather than in one downstream image.
# bind-dig supplies `dig`, the only DNS client used by the prewarmer. BusyBox
# nslookup is not used because its custom-port flag varies across builds
# (-port vs -p vs unsupported), which made prewarming silently warm nothing.
# curl supplies the HTTPS HEAD readiness probe used by the prewarmer, and
# ca-bundle provides its CA roots. coreutils-stat supplies stat(1) so the
# root-only credential file mode check can report file_safe deterministically.
LUCI_DEPENDS:=+luci-base +rpcd +jsonfilter +uclient-fetch +ca-bundle +oxidns-core +bind-dig +curl +coreutils-stat +v2ray-geoip +v2ray-geosite
LUCI_PKGARCH:=all

define Package/luci-app-oxidns/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] && exit 0
# Both opkg and apk installs run on a live system (/proc/1 present); image
# assembly and offline root creation do not. apk does not export IPKG_INSTROOT.
[ -d /proc/1 ] || exit 0
# apk writes protected /etc/init.d files to *.apk-new on upgrade. This package
# owns /etc/init.d/oxidns, so install the new copy directly and keep it enabled.
if [ -f /etc/init.d/oxidns.apk-new ]; then
	if mv -f /etc/init.d/oxidns.apk-new /etc/init.d/oxidns; then
		chmod 0755 /etc/init.d/oxidns
		/etc/init.d/oxidns enable >/dev/null 2>&1 || true
	else
		# Report the failure but continue the remaining installation steps.
		echo "luci-app-oxidns: failed to install /etc/init.d/oxidns.apk-new" >&2
	fi
fi
# Shared sysupgrade persistence and runtime symlink setup (single source of
# truth for both packages and standalone quick packages).
[ -x /usr/libexec/oxidns-postinst-init ] && /usr/libexec/oxidns-postinst-init
# Runtime invariant: the prewarm port follows config.yaml unless the operator
# sets an explicit override. Clear the built-in 5333 pin.
if command -v uci >/dev/null 2>&1; then
	if [ "$$(uci -q get oxidns.prewarm.port 2>/dev/null)" = "5333" ]; then
		uci -q delete oxidns.prewarm.port 2>/dev/null || true
		uci -q commit oxidns 2>/dev/null || true
		logger -t oxidns "prewarm port follows the listener" 2>/dev/null || true
	fi
fi
rm -f /tmp/luci-indexcache* 2>/dev/null || true
rm -rf /tmp/luci-modulecache/* 2>/dev/null || true
if [ -d /www/luci-static/resources/view/oxidns ]; then
	find /www/luci-static/resources/view/oxidns -type f -name '*.js' -exec touch {} + 2>/dev/null || true
fi
if [ -x /etc/init.d/rpcd ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
# Restart OxiDNS when an upgrade changes /etc/init.d/oxidns: procd keeps the
# previous script definition until restarted. The first install only records
# the digest.
INIT_SCRIPT=/etc/init.d/oxidns
INIT_STAMP=/etc/oxidns/.init-script.sha256
INIT_SHA=""
command -v sha256sum >/dev/null 2>&1 && \
	INIT_SHA="$$(sha256sum "$$INIT_SCRIPT" 2>/dev/null | cut -d' ' -f1)"
if [ -n "$$INIT_SHA" ]; then
	PREV_SHA="$$(cat "$$INIT_STAMP" 2>/dev/null || true)"
	mkdir -p /etc/oxidns 2>/dev/null || true
	printf '%s\n' "$$INIT_SHA" > "$$INIT_STAMP" 2>/dev/null || true
	if [ -n "$$PREV_SHA" ] && [ "$$PREV_SHA" != "$$INIT_SHA" ] && \
		[ -x "$$INIT_SCRIPT" ]; then
		"$$INIT_SCRIPT" restart >/dev/null 2>&1 || true
		logger -t oxidns "init script changed on upgrade; restarted service" 2>/dev/null || true
	fi
fi
# Runtime invariant: every managed DNS hijack redirect sets family=any so both
# IPv4 and IPv6 :53 are covered. Fill in an empty family on our tagged sections
# only; operator-chosen values are left alone. Idempotent.
if command -v uci >/dev/null 2>&1; then
	hijack_changed=0
	for hijack_sect in oxidns_hijack oxidns_hijack_udp oxidns_hijack_tcp; do
		[ "$$(uci -q get "firewall.$$hijack_sect.name" 2>/dev/null || true)" = "oxidns-dns-hijack" ] || continue
		[ -n "$$(uci -q get "firewall.$$hijack_sect.family" 2>/dev/null || true)" ] && continue
		if uci -q set "firewall.$$hijack_sect.family=any"; then
			hijack_changed=1
		fi
	done
	if [ "$$hijack_changed" = "1" ] && uci -q commit firewall; then
		if [ -x /etc/init.d/firewall ]; then
			/etc/init.d/firewall reload >/dev/null 2>&1 || true
		fi
	fi
fi
exit 0
endef

define Package/luci-app-oxidns/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] && exit 0
# See the postinst note: apk (25.12+) does not set IPKG_INSTROOT.
[ -d /proc/1 ] || exit 0
rm -f /tmp/luci-indexcache* 2>/dev/null || true
rm -rf /tmp/luci-modulecache/* 2>/dev/null || true
# Remove system-level registrations created by postinst while preserving
# /etc/oxidns and /var/lib/oxidns operator data for reinstall.
if [ -f /etc/sysupgrade.conf ]; then
	KEEP_TMP="$$(mktemp /tmp/oxidns-sysupgrade.XXXXXX 2>/dev/null)" || KEEP_TMP=""
	if [ -n "$$KEEP_TMP" ]; then
		awk '$$0 != "/etc/oxidns/config.yaml" && $$0 != "/etc/oxidns/prewarm.txt" && $$0 != "/etc/oxidns/rules" && $$0 != "/etc/oxidns/api-auth.env" && $$0 != "/etc/oxidns/core" && $$0 != "/etc/oxidns/webui-backup" && $$0 != "/etc/oxidns/webui-backup.prev" && $$0 != "/etc/oxidns/.init-script.sha256" && $$0 != "/etc/config/oxidns"' \
			/etc/sysupgrade.conf > "$$KEEP_TMP" &&
			mv -f "$$KEEP_TMP" /etc/sysupgrade.conf || rm -f "$$KEEP_TMP"
	fi
fi
rm -f /lib/upgrade/keep.d/luci-app-oxidns /etc/oxidns/.init-script.sha256 2>/dev/null || true
if [ -x /etc/init.d/rpcd ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
