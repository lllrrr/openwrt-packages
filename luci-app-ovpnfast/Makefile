# Copyright (C) 2026 COFFEELB
# SPDX-License-Identifier: GPL-3.0-only

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-ovpnfast
PKG_VERSION:=1.0.1
PKG_RELEASE:=3

LUCI_TITLE:=LuCI Support for OpenVPN Fast Pairing (OVPNFast)
LUCI_DESCRIPTION:=Simplified OpenWrt OpenVPN (TCP/UDP) hub/spoke and mobile/PC setup with ECDSA PKI, tls-crypt, native CRL revocation, one-click .ovpn export/import, CCD routing, and automatic firewall management.
LUCI_DEPENDS:=+luci-base +openvpn-openssl +openssl-util +jshn
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE

define Package/$(PKG_NAME)/postinst
[ -n "$${IPKG_INSTROOT}" ] || { \
	rm -f /tmp/luci-indexcache.*; rm -rf /tmp/luci-modulecache/; \
	/etc/init.d/rpcd reload 2>/dev/null || true; \
	[ -x /usr/libexec/rpcd/ovpnfast ] && command -v ubus >/dev/null 2>&1 && { \
		for _ in 1 2 3; do ubus list ovpnfast >/dev/null 2>&1 && break; sleep 1; done; \
		ubus list ovpnfast >/dev/null 2>&1 || /etc/init.d/rpcd restart 2>/dev/null || true; \
	}; exit 0; }
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
