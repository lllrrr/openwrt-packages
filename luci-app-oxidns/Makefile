include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-oxidns
# PKG_VERSION is the single user-visible semver for this project (C9).
# It must match the newest entry in CHANGELOG.md and the vX.Y.Z release tag.
PKG_VERSION:=0.4.3
# PKG_RELEASE is the OpenWrt package revision within that semver; it increments
# only for packaging fixes, never for a new user-facing version.
# r35: the rule subscriptions moved into the geo data, so the baseline package
# and its Rules page are gone. Geo data is now fetched by the core's download
# executor on a daily cron job; the LuCI Geo page, rpcd methods and shell timer
# have been removed as well.
PKG_RELEASE:=1

# Ace Editor (htdocs/luci-static/resources/oxidns-ace) is BSD-3-Clause licensed;
# both license texts are shipped in the package metadata.
PKG_LICENSE:=GPL-3.0-or-later AND BSD-3-Clause
PKG_LICENSE_FILES:=LICENSE htdocs/luci-static/resources/oxidns-ace/LICENSE
PKG_MAINTAINER:=NetForgeCN

LUCI_TITLE:=LuCI support for OxiDNS
# oxidns-rules-baseline used to be a hard dependency: the rule files were a
# load-time requirement of the domain_set / adguard_rule providers, and a
# missing file aborts the whole resolver. The geo data now carries the same
# domains (the category-ads-all and cn tags) and is refreshed by the daily
# update, so no separate rule package is needed any more.
# v2ray-geoip / v2ray-geosite supply the /usr/share/v2ray/geoip.dat and
# geosite.dat files the shipped config's file-backed providers read. A missing
# file aborts the whole resolver, so a standalone opkg/apk install of this app
# must pull both packages; the firmware kit selects them too, but the
# dependency belongs here rather than in one downstream image.
# bind-dig supplies `dig`, the only DNS client used by the prewarmer. BusyBox
# nslookup is not used because its custom-port flag varies across builds
# (-port vs -p vs unsupported), which made prewarming silently warm nothing.
# curl supplies the HTTPS HEAD probe (cp.cloudflare.com/generate_204) used by
# the prewarmer's startup readiness gate: the first pass waits for dae's proxy
# to come up instead of burning 150 queries on 2s timeouts. Without curl the
# gate degrades to an ungated first pass; depending on it keeps the gate active
# on a normal firmware build. ca-bundle (already listed) provides the CA roots
# the HTTPS probe needs.
# coreutils-stat supplies a real stat(1): stock OpenWrt busybox has NO stat
# applet, and the root-only API credential file mode check needs it to report
# file_safe deterministically. oxidns-auth keeps an `ls -ld` fallback for
# stripped images, but depending on stat keeps generate/reveal working on a
# normal firmware build.
LUCI_DEPENDS:=+luci-base +rpcd +jsonfilter +uclient-fetch +ca-bundle +oxidns-core +bind-dig +curl +coreutils-stat +v2ray-geoip +v2ray-geosite
LUCI_PKGARCH:=all

define Package/luci-app-oxidns/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] && exit 0
# OpenWrt 25.12 installs with apk, which does NOT export IPKG_INSTROOT: it
# chroots into the target root and runs the script there instead. Without a
# second guard the image builder would execute the uci/firewall fixups below
# while assembling firmware. /proc is only mounted on a live system, so this
# distinguishes a real install/upgrade from an offline one.
[ -d /proc/1 ] || exit 0
# apk treats /etc/init.d/* as protected: on upgrade the new script is written as
# /etc/init.d/oxidns.apk-new while the old copy keeps running, so every fix in it
# (the rule-seeding logic above all) would silently never reach an installed
# system. This package owns the file -- there is nothing for the administrator to
# merge -- so take the new copy and make sure it stays enabled.
if [ -f /etc/init.d/oxidns.apk-new ]; then
	if mv -f /etc/init.d/oxidns.apk-new /etc/init.d/oxidns; then
		chmod 0755 /etc/init.d/oxidns
		/etc/init.d/oxidns enable >/dev/null 2>&1 || true
	else
		# Report the failure but still run the persistence/relink migrations
		# below: an apk-new move failure must not skip them silently.
		echo "luci-app-oxidns: failed to install /etc/init.d/oxidns.apk-new" >&2
	fi
fi
# Keep the core binary, webui and configuration across firmware upgrades.
# Create /etc/sysupgrade.conf when the image lacks it (older/custom builds)
# instead of silently skipping persistence, and also register the paths in
# /lib/upgrade/keep.d, which sysupgrade reads for every installed package.
KEEP_CONF=/etc/sysupgrade.conf
[ -e "$$KEEP_CONF" ] || : > "$$KEEP_CONF" 2>/dev/null || KEEP_CONF=""
if [ -n "$$KEEP_CONF" ]; then
	for entry in /etc/oxidns /etc/config/oxidns; do
		grep -qxF "$$entry" "$$KEEP_CONF" 2>/dev/null || \
			echo "$$entry" >> "$$KEEP_CONF"
	done
fi
if [ -d /lib/upgrade/keep.d ]; then
	printf '%s\n' /etc/oxidns /etc/config/oxidns > /lib/upgrade/keep.d/luci-app-oxidns 2>/dev/null || true
fi
# After a firmware upgrade the persistent core survives; just relink it so the
# service starts again without re-downloading anything.
if [ -x /etc/oxidns/core/oxidns ] && [ ! -x /usr/bin/oxidns ]; then
	mkdir -p /usr/bin
	ln -sf /etc/oxidns/core/oxidns /usr/bin/oxidns
fi
if [ -d /etc/oxidns/core/webui ] && [ ! -d /usr/share/oxidns/webui ]; then
	mkdir -p /usr/share/oxidns
	ln -sfn /etc/oxidns/core/webui /usr/share/oxidns/webui
fi
# Migrate the prewarm port: older builds pinned 5333 in uci while the shipped
# config.yaml listens on 5335, so warming hit a closed port. Dropping the stale
# value makes the port follow the listener again; any other explicit value is
# left alone.
if command -v uci >/dev/null 2>&1; then
	if [ "$$(uci -q get oxidns.prewarm.port 2>/dev/null)" = "5333" ]; then
		uci -q delete oxidns.prewarm.port 2>/dev/null || true
		uci -q commit oxidns 2>/dev/null || true
		logger -t oxidns "prewarm port no longer pinned to 5333; it follows the listener" 2>/dev/null || true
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
# Restart OxiDNS when this upgrade changed /etc/init.d/oxidns. The running
# procd instance keeps the old script definition (prewarm seeding, env
# injection, healing) until restarted, so compare against the digest recorded
# by the previous postinst. First install only records the digest.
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
# fw4 treats a redirect without `family` as IPv4 unless `family any` is set
# explicitly. Old hijack sections written without it hijacked IPv4 :53 only.
# Patch only our own tagged sections and only when family is empty; a user-
# chosen value is left alone. Idempotent.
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
if [ -x /etc/init.d/rpcd ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
