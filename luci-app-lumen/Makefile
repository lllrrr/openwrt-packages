# SPDX-License-Identifier: MIT

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-lumen
PKG_VERSION:=1.2.1
PKG_RELEASE:=9
PKG_LICENSE:=MIT

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-lumen
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI Lightweight Pure-C Edge Gateway (Lumen)
  DEPENDS:=+luci-base +rpcd +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus +libopenssl +libuci +libjson-c +nftables-json +ca-bundle
  DEFAULT:=n
endef

define Package/luci-app-lumen/description
  Ultra-lightweight pure-C11 replacement for Lucky with modern LuCI 25.12
  management (DDNS, SSL Certificates, Reverse Proxy, Port Forwarding, Service &
  Backup, zero extra web port) and .tar.gz backup/restore. Reuses firmware
  builtin OpenSSL 3 / libuci / libjson-c / nftables with zero extra library or
  kmod-nft-fib dependencies. Supports LAN IPv4 -> Public IPv6 port relay
  (epoll + splice zero-copy TCP & stateful UDP), pure nftables WAN/Hairpin DNAT
  & IPv6 forward/DNAT66 (preserving NPU flowtable offload), OpenSSL 3 SNI /
  HTTP / HTTPS / WebSocket reverse proxy with IP/CIDR Whitelist & Blacklist,
  22 native DNS providers + Callback DDNS, and RFC 8555 ACME v2 auto-renewal.
endef

define Package/luci-app-lumen/conffiles
/etc/config/lumen
/etc/lumen/
endef

LUMEN_SRCS := \
	lumend.c \
	relay.c \
	proxy.c \
	crypto_util.c \
	http_client.c \
	dns_cloud_a.c \
	dns_cloud_b.c \
	dns_rest.c \
	cfg_compile.c \
	acme_ddns.c \
	sched.c

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(TARGET_CPPFLAGS) -std=c11 -Wall -Wextra -Os \
		-ffunction-sections -fdata-sections \
		$(addprefix $(PKG_BUILD_DIR)/,$(LUMEN_SRCS)) \
		$(TARGET_LDFLAGS) -Wl,--gc-sections \
		-lssl -lcrypto -luci -ljson-c \
		-o $(PKG_BUILD_DIR)/lumend
endef

define Package/luci-app-lumen/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/lumend $(1)/usr/sbin/lumend

	$(INSTALL_DIR) $(1)/usr/libexec/lumen
	$(INSTALL_BIN) ./root/usr/libexec/lumen/lumen-ctl $(1)/usr/libexec/lumen/lumen-ctl
	$(INSTALL_BIN) ./root/usr/libexec/lumen/fw4-include.sh $(1)/usr/libexec/lumen/fw4-include.sh

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./root/etc/config/lumen $(1)/etc/config/lumen

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/lumen $(1)/etc/init.d/lumen

	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./root/etc/hotplug.d/iface/96-lumen $(1)/etc/hotplug.d/iface/96-lumen

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./root/etc/uci-defaults/99-lumen-ucitrack $(1)/etc/uci-defaults/99-lumen-ucitrack

	$(INSTALL_DIR) $(1)/usr/share/ucitrack
	$(INSTALL_DATA) ./root/usr/share/ucitrack/luci-app-lumen.json $(1)/usr/share/ucitrack/luci-app-lumen.json

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./root/lib/upgrade/keep.d/lumen $(1)/lib/upgrade/keep.d/lumen

	$(INSTALL_DIR) $(1)/etc/lumen/certs $(1)/etc/lumen/accounts $(1)/etc/lumen/state

	$(INSTALL_DIR) $(1)/usr/share/nftables.d/chain-pre/input
	$(INSTALL_DIR) $(1)/usr/share/nftables.d/chain-pre/forward
	$(LN) /var/run/lumen/fw4-input.nft $(1)/usr/share/nftables.d/chain-pre/input/96-lumen.nft
	$(LN) /var/run/lumen/fw4-forward.nft $(1)/usr/share/nftables.d/chain-pre/forward/96-lumen.nft

	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) ./root/usr/share/rpcd/ucode/luci.lumen $(1)/usr/share/rpcd/ucode/luci.lumen

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-lumen.json $(1)/usr/share/luci/menu.d/luci-app-lumen.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-lumen.json $(1)/usr/share/rpcd/acl.d/luci-app-lumen.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/lumen
	$(INSTALL_DATA) ./htdocs/luci-static/resources/lumen/api.js $(1)/www/luci-static/resources/lumen/api.js

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/lumen
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/lumen/ddns.js $(1)/www/luci-static/resources/view/lumen/ddns.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/lumen/certs.js $(1)/www/luci-static/resources/view/lumen/certs.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/lumen/proxy.js $(1)/www/luci-static/resources/view/lumen/proxy.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/lumen/portfwd.js $(1)/www/luci-static/resources/view/lumen/portfwd.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/lumen/system.js $(1)/www/luci-static/resources/view/lumen/system.js
endef

define Package/luci-app-lumen/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /usr/share/nftables.d/chain-pre/input_wan/96-lumen.nft \
	      /usr/share/nftables.d/chain-pre/forward_wan/96-lumen.nft \
	      /usr/libexec/rpcd/luci.lumen \
	      /www/luci-static/resources/view/lumen/overview.js 2>/dev/null || true
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	if [ -x /etc/uci-defaults/99-lumen-ucitrack ]; then
		/etc/uci-defaults/99-lumen-ucitrack && rm -f /etc/uci-defaults/99-lumen-ucitrack
	fi
	/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
	/etc/init.d/lumen enable >/dev/null 2>&1 || true
	/etc/init.d/lumen restart >/dev/null 2>&1 || /etc/init.d/lumen start >/dev/null 2>&1 || true
}
exit 0
endef

define Package/luci-app-lumen/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ "$${PKG_UPGRADE}" != "1" ]; then
	/etc/init.d/lumen stop >/dev/null 2>&1 || true
	/etc/init.d/lumen disable >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-lumen/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ "$${PKG_UPGRADE}" != "1" ]; then
	nft delete table inet lumen >/dev/null 2>&1 || true
	uci -q delete firewall.lumen >/dev/null 2>&1 && uci -q commit firewall >/dev/null 2>&1 || true
	rm -rf /var/run/lumen
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
fi
exit 0
endef

$(eval $(call BuildPackage,luci-app-lumen))
