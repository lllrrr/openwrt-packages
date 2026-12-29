include $(TOPDIR)/rules.mk

PKG_NAME:=zora-core
PKG_VERSION:=4.3.0
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=rheatin

LUCI_TITLE:=Zora Core router control, traffic & QoS daemon
# Minimal runtime: luci-lua-runtime provides luci.sys and pulls lua, luci.jsonc, nixio, and ucode-mod-lua.
# Optional plugins (sing-box, honk, openclash, qosmate, lucky, tcpdump, jq) degrade cleanly at runtime.
LUCI_DEPENDS:=+luci-base +rpcd +nftables +firewall4 +luci-lua-runtime +lua +luci-lib-jsonc +luci-lib-nixio +curl
LUCI_PKGARCH:=all

define Package/zora-core/conffiles
/etc/zora/autodirect.json
/etc/zora/autodirect-priority.txt
endef

# luci.mk copies root/ without preserving the execute bit, and rpcd refuses to
# run a handler it cannot exec, so restore the modes after the generic install.
define Package/zora-core/install
	$(call Package/luci/install/template,$(1),.)
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd $(1)/usr/libexec $(1)/usr/sbin $(1)/www/cgi-bin $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/zora.core $(1)/usr/libexec/rpcd/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/libexec/zora-realip $(1)/usr/libexec/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-watch $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-daemon $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-dnslearn $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-autodirect $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zora-update $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/www/cgi-bin/zora-upload $(1)/www/cgi-bin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/etc/init.d/zora-watch $(1)/etc/init.d/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/etc/init.d/zora-daemon $(1)/etc/init.d/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/etc/init.d/zorad $(1)/etc/init.d/
	$(INSTALL_DIR) $(1)/usr/lib/lua/zora $(1)/usr/share/rpcd/acl.d $(1)/etc/zora
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/lib/lua/zora/*.lua $(1)/usr/lib/lua/zora/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/share/rpcd/acl.d/zora-core.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/etc/zora/autodirect.json $(1)/etc/zora/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/etc/zora/autodirect-priority.txt $(1)/etc/zora/
endef

include $(TOPDIR)/feeds/luci/luci.mk

define Package/zora-core/postinst
#!/bin/sh
# Runs after package files are unpacked (apk: post-install, opkg: postinst).
[ -n "$${IPKG_INSTROOT}" ] || {
	mkdir -p /etc/zora /etc/zora/uploads /usr/share/nftables.d/ruleset-post
	[ -s /etc/zora/blocked_ips.json ] || echo '{}' > /etc/zora/blocked_ips.json
	[ -s /etc/zora/blocked.json ]     || echo '{}' > /etc/zora/blocked.json
	[ -s /etc/zora/names.json ]       || echo '{}' > /etc/zora/names.json
	if [ ! -s /etc/zora/features.json ]; then
		if [ -e /etc/zora/domains.json ] || [ -e /etc/zora/apps.json ] || [ -e /etc/zora/feeds.json ] || [ -e /etc/zora/gameqos.json ] || [ -e /etc/zora/domainblock.json ]; then
			echo '{"profile":"full","adblock":true,"feeds":true,"dns_learn":true,"dns_radar":true,"appid":true,"game_qos":true,"presence":true,"wg":true}' > /etc/zora/features.json
		else
			echo '{"profile":"light","adblock":false,"feeds":false,"dns_learn":false,"dns_radar":false,"appid":false,"game_qos":false,"presence":true,"wg":true}' > /etc/zora/features.json
		fi
	fi
	chmod 600 /etc/zora/*.json 2>/dev/null

	# LuCI logs the socket peer as the client; with a trusted proxy in front
	# that is the proxy. Teach its login log to use the forwarded address.
	if lua /usr/libexec/zora-realip < /dev/null >/dev/null 2>&1; then
		/etc/init.d/uhttpd restart >/dev/null 2>&1
	fi

	# Never touch fw4 or dnsmasq here (zero LAN interruption).
	_zorad_mode="primary"
	if [ -r /etc/zora/zorad.conf ]; then
		_zorad_mode=$$(sed -n "s/^[[:space:]]*ZORAD_MODE=[\"' ]*\([^\"' #]*\).*/\1/p" /etc/zora/zorad.conf | tail -n 1)
		[ -n "$${_zorad_mode}" ] || _zorad_mode="primary"
	fi
	if [ -x /usr/sbin/zorad ] && [ -x /etc/init.d/zorad ] && [ "$${_zorad_mode}" = "primary" ] && /usr/sbin/zorad --version >/dev/null 2>&1; then
		if [ -x /etc/init.d/zora-daemon ]; then
			/etc/init.d/zora-daemon stop >/dev/null 2>&1 || true
			/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
		fi
		if [ -x /etc/init.d/zora-watch ]; then
			/etc/init.d/zora-watch stop >/dev/null 2>&1 || true
			/etc/init.d/zora-watch disable >/dev/null 2>&1 || true
		fi
		chmod 644 /usr/libexec/rpcd/zora.core 2>/dev/null || true
		/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
		/etc/init.d/zorad enable >/dev/null 2>&1 || true
		/etc/init.d/zorad restart >/dev/null 2>&1 || true
	else
		if [ -x /usr/sbin/zorad ] && [ -x /etc/init.d/zorad ] && [ "$${_zorad_mode}" = "shadow" ] && /etc/init.d/zorad enabled >/dev/null 2>&1; then
			/etc/init.d/zorad restart >/dev/null 2>&1 || true
		fi
		if [ -x /usr/bin/ucode ] && [ -f /usr/lib/ucode/lua.so ] && [ -f /usr/lib/ucode/ubus.so ] && [ -f /usr/lib/ucode/uloop.so ] && [ -f /usr/lib/ucode/fs.so ] && [ -x /etc/init.d/zora-daemon ] && /usr/bin/ucode -c /usr/sbin/zora-daemon >/dev/null 2>&1; then
			chmod 644 /usr/libexec/rpcd/zora.core 2>/dev/null || true
			/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
			/etc/init.d/zora-daemon enable >/dev/null 2>&1 || true
			/etc/init.d/zora-daemon restart >/dev/null 2>&1 || true
		else
			_miss="missing ucode-mod-uloop"
			if [ ! -x /usr/bin/ucode ]; then _miss="missing ucode"
			elif [ ! -f /usr/lib/ucode/lua.so ]; then _miss="missing ucode-mod-lua"
			elif [ ! -f /usr/lib/ucode/uloop.so ]; then _miss="missing ucode-mod-uloop"
			elif [ ! -f /usr/lib/ucode/ubus.so ]; then _miss="missing ucode-mod-ubus"
			elif [ ! -f /usr/lib/ucode/fs.so ]; then _miss="missing ucode-mod-fs"
			else _miss="ucode syntax check failed"
			fi
			echo "zora-core: rpcd exec fallback ($${_miss})"
			if [ -x /etc/init.d/zora-daemon ]; then
				/etc/init.d/zora-daemon stop >/dev/null 2>&1 || true
				/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
			fi
			chmod 755 /usr/libexec/rpcd/zora.core 2>/dev/null || true
			/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
			ubus list zora.core >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
		fi
		/etc/init.d/zora-watch enable >/dev/null 2>&1
		/etc/init.d/zora-watch restart >/dev/null 2>&1
	fi

	echo "zora-core: installed"
}
exit 0
endef

define Package/zora-core/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	if [ -x /etc/init.d/zorad ]; then
		/etc/init.d/zorad stop      >/dev/null 2>&1 || true
		/etc/init.d/zorad disable   >/dev/null 2>&1 || true
	fi
	/etc/init.d/zora-watch stop     >/dev/null 2>&1
	/etc/init.d/zora-watch disable  >/dev/null 2>&1
	/etc/init.d/zora-daemon stop    >/dev/null 2>&1 || true
	/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
	pkill -f '/usr/sbin/zora-dnslearn' >/dev/null 2>&1 || true
	if [ -f /usr/share/ucode/luci/dispatcher.uc.zora-orig ]; then
		mv /usr/share/ucode/luci/dispatcher.uc.zora-orig /usr/share/ucode/luci/dispatcher.uc
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi
	rm -f /usr/share/nftables.d/ruleset-post/90-zora-block.nft \
	      /usr/share/nftables.d/ruleset-post/92-zora-limit.nft \
	      /etc/zora/appqos.nft /etc/honk/inc/zora.dae \
	      /etc/sysctl.d/99-zora-ipv6.conf /tmp/zora-* /tmp/zora_*
	nft delete table inet zora_block >/dev/null 2>&1
	nft delete table inet zora_limit >/dev/null 2>&1
	nft delete table inet zora_tag   >/dev/null 2>&1
	fw4 reload >/dev/null 2>&1
}
exit 0
endef

define Package/zora-core/postrm
$(file <$(CURDIR)/postrm)
endef

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,zora-core))
