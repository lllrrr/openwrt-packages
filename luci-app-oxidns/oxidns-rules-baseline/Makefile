#
# Copyright (C) 2026 NetForgeCN
#
# This is free software, licensed under the GNU General Public License v3 or later.
# See /LICENSE for more information.
#
# Ships a baseline copy of every rule subscription used by OxiDNS so a fresh
# install (or a device whose rule files were wiped) can start without any
# network access:
#
#   /usr/share/oxidns/rules-baseline/   read-only, replaced on package upgrade
#   /etc/oxidns/rules/                  working copy, seeded from the baseline
#                                       by /etc/init.d/oxidns when a file is
#                                       missing, updated at runtime by the
#                                       LuCI "Rules" page
#
# Why this package exists: domain_set / adguard_rule abort the whole OxiDNS
# process when a referenced file is missing or contains an unparsable line,
# and every download/reload path runs after plugin initialisation. Without a
# local copy the first boot depends on the upstream rule archives being reachable.
#
# The archive is produced by scripts/build-rules-baseline.sh and published as
# a release asset (tag rules-v<version>) on this repository.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=oxidns-rules-baseline
PKG_VERSION:=2026.12.05.0154
# r2: the payload shrank from five lists to two. The archive is unchanged, so
# without a release bump apk keeps the installed copy -- which still installs the
# three dropped lists -- and fresh images and upgraded routers end up with
# different file sets. The nightly rules job bumps PKG_VERSION as well; this bump
# covers the case where it has not run yet.
PKG_RELEASE:=2
PKGARCH:=all

# SPDX expression: the bundled lists are GPL-3.0-or-later (AdGuard) and
# WTFPL (dnsmasq-china-list). The MIT/0BSD lists were removed with ads_extra.
# The license texts are the ones the archive builder reads, kept at the repo
# root in rules-baseline/LICENSES (this package directory has no copy of them).
PKG_LICENSE:=GPL-3.0-or-later AND WTFPL
PKG_LICENSE_FILES:=../rules-baseline/LICENSES/AdGuardSDNSFilter.LICENSE \
	../rules-baseline/LICENSES/dnsmasq-china-list.LICENSE
PKG_MAINTAINER:=NetForgeCN

PKG_SOURCE:=oxidns-rules-baseline-$(PKG_VERSION).tar.gz
PKG_SOURCE_URL:=https://github.com/NetForgeCN/luci-app-oxidns/releases/download/rules-v$(PKG_VERSION)/
PKG_HASH:=02c1cb124aadddeebd95f9d1f3b2ec6c7a74b924487573c2328380ccdee6ff65

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/oxidns-rules-baseline
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=DNS
  TITLE:=OxiDNS built-in rule subscriptions baseline
  URL:=https://github.com/NetForgeCN/luci-app-oxidns
  PKGARCH:=all
endef

define Package/oxidns-rules-baseline/description
  Bundled baseline of the OxiDNS rule subscriptions (China domain list and
  AdGuard hostlist). The three standalone ad domain lists were removed because
  the geosite category-ads-all dat already merges those sources. Installed to
  /usr/share/oxidns/rules-baseline and used to seed /etc/oxidns/rules when
  files are missing, so the DNS service starts without downloading anything.
  Runtime updates are handled by the LuCI "Rules" page.
endef

define Build/Compile
endef

# The archive has exactly one top-level directory (oxidns-rules-baseline/), so
# strip it explicitly instead of relying on the default unpack behaviour. Unpack
# into $(PKG_BUILD_DIR)/src rather than $(PKG_BUILD_DIR) itself: the package
# staging directory ($(1) in the install rule) lives *inside* PKG_BUILD_DIR, so
# copying "$(PKG_BUILD_DIR)/." into "$(1)/usr/share/..." is a copy into itself.
define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)/src
	$(TAR) -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR)/src --strip-components=1
endef

define Package/oxidns-rules-baseline/install
	$(INSTALL_DIR) $(1)/usr/share/oxidns/rules-baseline
	# Install only the files that are shipped and validated: the two lists
	# OxiDNS loads, plus the manifest/checksum/version metadata and licenses.
	$(INSTALL_DATA) \
		$(PKG_BUILD_DIR)/src/adguard-hostlist.txt \
		$(PKG_BUILD_DIR)/src/cn-domains.txt \
		$(PKG_BUILD_DIR)/src/VERSION \
		$(PKG_BUILD_DIR)/src/MANIFEST.txt \
		$(PKG_BUILD_DIR)/src/SHA256SUMS \
		$(1)/usr/share/oxidns/rules-baseline/
	$(CP) $(PKG_BUILD_DIR)/src/LICENSES $(1)/usr/share/oxidns/rules-baseline/
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/90-oxidns-rules $(1)/etc/uci-defaults/90-oxidns-rules
endef

# Seed the working copy at install time as well, so the files exist before the
# service is ever started (and on installs where the service is disabled).
# Existing files are never overwritten: /etc/oxidns/rules may already hold a
# newer set fetched from the Rules page.
define Package/oxidns-rules-baseline/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT:-}" ] && exit 0
mkdir -p /etc/oxidns/rules 2>/dev/null || exit 0
for rule_file in adguard-hostlist.txt cn-domains.txt; do
	if [ ! -s "/etc/oxidns/rules/$$rule_file" ] && \
	   [ -s "/usr/share/oxidns/rules-baseline/$$rule_file" ]; then
		cp "/usr/share/oxidns/rules-baseline/$$rule_file" "/etc/oxidns/rules/$$rule_file"
	fi
done
if [ ! -s /etc/oxidns/rules/.installed-version ] && \
   [ -s /usr/share/oxidns/rules-baseline/VERSION ]; then
	cp /usr/share/oxidns/rules-baseline/VERSION /etc/oxidns/rules/.installed-version
fi
exit 0
endef

$(eval $(call BuildPackage,oxidns-rules-baseline))
