# Copyright (C) 2026, wn2try
# This is free software, licensed under AGPL-3.0-or-later.

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-ptb
PKG_VERSION:=1.1.0

PKG_LICENSE:=AGPL-3.0-or-later
PKG_MAINTAINER:=wn2try

LUCI_TITLE:=LuCI support for PTB Proxy Bypass (nftables)
LUCI_DEPENDS:=+luci-base +firewall4 +nftables-json +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-uloop +rpcd-mod-ucode
LUCI_PKGARCH:=all

define Package/luci-app-ptb/conffiles
/etc/config/ptb
endef

define Package/luci-app-ptb/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/etc/init.d/ptb stop >/dev/null 2>&1 || true
	/etc/init.d/ptb disable >/dev/null 2>&1 || true
	uci -q delete firewall.ptb && uci commit firewall >/dev/null 2>&1 || true
	rm -f /tmp/luci-indexcache.* >/dev/null 2>&1 || true
}
exit 0
endef

define Build/Compile/ptb_version
	mkdir -p $(PKG_BUILD_DIR)/root/usr/share/ucode/ptb
	printf '%s\n' "$(PKG_VERSION)" > $(PKG_BUILD_DIR)/root/usr/share/ucode/ptb/version
endef
Hooks/Compile/Post += Build/Compile/ptb_version

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
