include $(TOPDIR)/rules.mk

PKG_NAME:=zora-core
PKG_VERSION:=4.6.1
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=rheatin

LUCI_TITLE:=Zora Core router control, traffic & QoS daemon
# Pure-Rust v4 zorad runtime (no Lua dependency).
# Optional plugins (sing-box, honk, openclash, qosmate, lucky, tcpdump, jq) degrade cleanly at runtime.
LUCI_DEPENDS:=+luci-base +rpcd +nftables +firewall4 +curl
# Arch-specific package: zora-core bundles /usr/sbin/zorad and must match target arch.
LUCI_PKGARCH:=$(ARCH_PACKAGES)

define Package/zora-core/conffiles
/etc/zora/autodirect.json
/etc/zora/autodirect-priority.txt
endef

# luci.mk copies root/ without preserving the execute bit, so restore modes explicitly.
define Package/zora-core/install
	$(call Package/luci/install/template,$(1),.)
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/www/cgi-bin $(1)/etc/init.d
	test -s $(PKG_BUILD_DIR)/root/usr/sbin/zorad || { echo "ERROR: zora-core package requires arch-specific /usr/sbin/zorad (inject build-zorad artifact before compile)"; exit 1; }
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/zorad $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/www/cgi-bin/zora-upload $(1)/www/cgi-bin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/www/cgi-bin/zora-download $(1)/www/cgi-bin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/etc/init.d/zorad $(1)/etc/init.d/
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d $(1)/etc/zora
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/share/rpcd/acl.d/zora-core.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/etc/zora/autodirect.json $(1)/etc/zora/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/etc/zora/autodirect-priority.txt $(1)/etc/zora/
	printf '%s\n' "$(PKG_VERSION)" > $(1)/etc/zora/version
	chmod 644 $(1)/etc/zora/version
endef

include $(TOPDIR)/feeds/luci/luci.mk

define Package/zora-core/postinst
#!/bin/sh
# Runs after package files are unpacked (apk: post-install, opkg: postinst).
cleanup_legacy_v3() {
	for _svc in zora-watch zora-daemon zora-dnslearn; do
		if [ -x "/etc/init.d/$$_svc" ]; then
			"/etc/init.d/$$_svc" stop >/dev/null 2>&1 || true
			"/etc/init.d/$$_svc" disable >/dev/null 2>&1 || true
		fi
		if command -v killall >/dev/null 2>&1; then
			killall "$$_svc" >/dev/null 2>&1 || true
		fi
		rm -f "/etc/init.d/$$_svc" "/usr/sbin/$$_svc" \
			/etc/rc.d/S*"$$_svc" /etc/rc.d/K*"$$_svc" 2>/dev/null || true
	done
	for _p in /proc/[0-9]*; do
		[ -r "$$_p/cmdline" ] || continue
		_pid=$${_p#/proc/}
		[ "$$_pid" = "$$$$" ] && continue
		_cmd=$$(tr '\0' ' ' < "$$_p/cmdline" 2>/dev/null || true)
		case "$$_cmd" in
			*"/usr/sbin/zora-watch"*|*"/usr/sbin/zora-daemon"*|*"/usr/sbin/zora-dnslearn"*)
				kill "$$_pid" >/dev/null 2>&1 || true
				;;
		esac
	done
	rm -f /usr/libexec/rpcd/zora.core /usr/libexec/zora-realip /usr/sbin/zora-autodirect /usr/sbin/zora-update
	rm -rf /usr/lib/lua/zora
}

[ -n "$${IPKG_INSTROOT}" ] || {
	mkdir -p /etc/zora /etc/zora/uploads /usr/share/nftables.d/ruleset-post
	chmod 755 /etc/zora 2>/dev/null || true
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
	chmod 600 /etc/zora/*.json 2>/dev/null || true
	chmod 644 /etc/zora/ui_prefs.json /etc/zora/bing.json /etc/zora/trusted_proxies.json /etc/zora/version /etc/zora/domainblock.* 2>/dev/null || true
	if [ -x /usr/sbin/zorad ]; then
		_zv=$$(/usr/sbin/zorad --version 2>/dev/null | awk '{print $$2}' | head -n 1)
		if [ -n "$$_zv" ]; then
			printf '%s\n' "$$_zv" > /etc/zora/version
			chmod 644 /etc/zora/version 2>/dev/null || true
		fi
	fi
	cleanup_legacy_v3
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true

	# LuCI logs the socket peer as the client; with a trusted proxy in front
	# that is the proxy. Teach its login log to use the forwarded address.
	if [ -x /usr/sbin/zorad ] && /usr/sbin/zorad realip-patch >/dev/null 2>&1; then
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi

	# Never touch fw4 or dnsmasq here (zero LAN interruption).
	/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
	if [ -x /usr/sbin/zorad ] && [ -x /etc/init.d/zorad ] && /usr/sbin/zorad --version >/dev/null 2>&1; then
		/etc/init.d/zorad enable >/dev/null 2>&1 || true
		/etc/init.d/zorad restart >/dev/null 2>&1 || true
	fi

	echo "zora-core: installed"
}
exit 0
endef

define Package/zora-core/prerm
#!/bin/sh
ACTION="$${1:-remove}"

cleanup_legacy_v3() {
	for _svc in zora-watch zora-daemon zora-dnslearn; do
		if [ -x "/etc/init.d/$$_svc" ]; then
			"/etc/init.d/$$_svc" stop >/dev/null 2>&1 || true
			"/etc/init.d/$$_svc" disable >/dev/null 2>&1 || true
		fi
		if command -v killall >/dev/null 2>&1; then
			killall "$$_svc" >/dev/null 2>&1 || true
		fi
		rm -f "/etc/init.d/$$_svc" "/usr/sbin/$$_svc" \
			/etc/rc.d/S*"$$_svc" /etc/rc.d/K*"$$_svc" 2>/dev/null || true
	done
	for _p in /proc/[0-9]*; do
		[ -r "$$_p/cmdline" ] || continue
		_pid=$${_p#/proc/}
		[ "$$_pid" = "$$$$" ] && continue
		_cmd=$$(tr '\0' ' ' < "$$_p/cmdline" 2>/dev/null || true)
		case "$$_cmd" in
			*"/usr/sbin/zora-watch"*|*"/usr/sbin/zora-daemon"*|*"/usr/sbin/zora-dnslearn"*)
				kill "$$_pid" >/dev/null 2>&1 || true
				;;
		esac
	done
	rm -f /usr/libexec/rpcd/zora.core /usr/libexec/zora-realip /usr/sbin/zora-autodirect /usr/sbin/zora-update
	rm -rf /usr/lib/lua/zora
}

restore_realip_dispatcher() {
	_orig=/usr/share/ucode/luci/dispatcher.uc.zora-orig
	_target=/usr/share/ucode/luci/dispatcher.uc
	[ -f "$$_orig" ] && [ ! -L "$$_orig" ] || return 0
	if [ -f "$$_target" ] && ! grep -qF 'zora-realip: real client address' "$$_target" 2>/dev/null; then
		# Target is a newer unpatched LuCI dispatcher; discard stale backup.
		rm -f "$$_orig" 2>/dev/null || true
		return 0
	fi
	if mv -f "$$_orig" "$$_target" 2>/dev/null; then
		[ -x /etc/init.d/uhttpd ] && /etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi
}

[ -n "$${IPKG_INSTROOT}" ] || {
	cleanup_legacy_v3
	if [ -x /etc/init.d/zorad ]; then
		/etc/init.d/zorad stop    >/dev/null 2>&1 || true
		/etc/init.d/zorad disable >/dev/null 2>&1 || true
	fi
	restore_realip_dispatcher

	# Destructive cleanup only on true removal; never during upgrade.
	if [ "$$ACTION" != "upgrade" ]; then
		rm -f /usr/share/nftables.d/ruleset-post/90-zora-block.nft \
		      /usr/share/nftables.d/ruleset-post/92-zora-limit.nft \
		      /etc/zora/appqos.nft /etc/honk/inc/zora.dae \
		      /etc/sysctl.d/99-zora-ipv6.conf
		rm -rf /tmp/zora-* /tmp/zora_*
		nft delete table inet zora_block >/dev/null 2>&1
		nft delete table inet zora_limit >/dev/null 2>&1
		nft delete table inet zora_tag   >/dev/null 2>&1
	fi
}
exit 0
endef

define Package/zora-core/postrm
$(file <$(CURDIR)/postrm)
endef

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,zora-core))
