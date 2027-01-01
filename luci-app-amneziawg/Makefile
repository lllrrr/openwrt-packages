#
# Copyright (C) 2026 Arthur97172 <Arthur97172@users.noreply.github.com>
#
# This is free software, licensed under the GNU General Public License v3.0
# (SPDX: GPL-3.0-only).
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-amneziawg
PKG_VERSION:=1.6.6
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

PKG_BUILD_DEPENDS:=luci-base/host

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-amneziawg
	SECTION:=luci
	CATEGORY:=LuCI
	SUBMENU:=3. Applications
	TITLE:=LuCI support for AmneziaWG
	PKGARCH:=all
	DEPENDS:=+luci-base +luci-lib-uqr
endef

define Package/luci-app-amneziawg/description
	Manage AmneziaWG from LuCI: server devices with configs and QR codes,
	stored plain configs, and client network tunnels.
endef

define Package/luci-i18n-amneziawg-zh-cn
	SECTION:=luci
	CATEGORY:=LuCI
	HIDDEN:=1
	TITLE:=AmneziaWG - Simplified Chinese translation
	PKGARCH:=all
	DEPENDS:=luci-app-amneziawg
	DEFAULT:=LUCI_LANG_zh_Hans
endef

define Package/luci-i18n-amneziawg-zh-cn/description
	Simplified Chinese (zh_Hans) translation for luci-app-amneziawg.
endef

define Build/Prepare
endef

define Build/Compile
endef

define Package/luci-app-amneziawg/conffiles
/etc/config/amneziawg
endef

define Package/luci-app-amneziawg/install
	cp -pR $(CURDIR)/root/* $(1)/
	chmod 0755 $(1)/etc/init.d/amneziawg \
		$(1)/etc/uci-defaults/90-amneziawg \
		$(1)/usr/sbin/awg-run \
		$(1)/usr/sbin/awg-manage \
		$(1)/usr/share/amneziawg/tools-update.sh \
		$(1)/usr/share/amneziawg/go-update.sh \
		$(1)/usr/libexec/amneziawg-luci-update \
		$(1)/usr/libexec/amneziawg-luci-update-status \
		$(1)/usr/share/rpcd/ucode/luci.amneziawg_tools
	sh $(CURDIR)/scripts/stamp-release.sh \
		$(1)/www/luci-static/resources/view/amneziawg/base.js \
		"v$(PKG_VERSION)-$(PKG_RELEASE)"
endef

define Package/luci-i18n-amneziawg-zh-cn/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	po2lmo $(CURDIR)/po/zh_Hans/amneziawg.po \
		$(1)/usr/lib/lua/luci/i18n/amneziawg.zh-cn.lmo
endef

define Package/luci-app-amneziawg/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

mkdir -p /etc/amneziawg/configs
chmod 700 /etc/amneziawg /etc/amneziawg/configs
chmod 0755 /etc/init.d/amneziawg /usr/sbin/awg-run /usr/sbin/awg-manage \
	/usr/share/amneziawg/tools-update.sh /usr/share/amneziawg/go-update.sh \
	/usr/libexec/amneziawg-luci-update /usr/libexec/amneziawg-luci-update-status \
	/usr/share/rpcd/ucode/luci.amneziawg_tools

uci -q batch <<-EOF >/dev/null 2>&1
	delete ucitrack.@amneziawg[-1]
	add ucitrack amneziawg
	set ucitrack.@amneziawg[-1].init=amneziawg
	commit ucitrack
EOF

[ -x /usr/bin/amneziawg-go ] && /etc/init.d/amneziawg enable >/dev/null 2>&1

rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
rm -f /tmp/luci-modulecache/*
/etc/init.d/rpcd reload 2>/dev/null || true

exit 0
endef

define Package/luci-app-amneziawg/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/amneziawg disable >/dev/null 2>&1
	/etc/init.d/amneziawg stop >/dev/null 2>&1 || true

	uci -q batch <<-EOF >/dev/null 2>&1
	delete ucitrack.@amneziawg[-1]
	commit ucitrack
EOF
fi

exit 0
endef

define Package/luci-app-amneziawg/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

# opkg runs this script as "postrm remove" on removal but also as
# "postrm upgrade|abort-upgrade|abort-install|disappear ..." while upgrading
# or rolling a failed install back. apk registers it as post-deinstall, which
# only runs on real removal and passes the package version as the argument.
# The cleanup below deletes the configuration and logs every browser out, so
# running it during a self-update wipes the user's settings and freezes the
# progress poll: the destroyed session leaves subsequent RPCs unauthorized.
[ "$${PKG_UPGRADE}" = "1" ] && exit 0
case "$$1" in
	upgrade|abort-upgrade|abort-install|disappear)
		exit 0
		;;
esac

# Same-version reinstall (the "Install update" path when the release is already
# installed) is a remove+install to opkg: it runs postrm as "remove" with no
# PKG_UPGRADE. The self-update worker holds its own lock across the package
# manager call, so an active lock means this is an update, not an uninstall.
if command -v flock >/dev/null 2>&1 && [ -e /tmp/amneziawg-luci-update.lock ]; then
	if ! ( exec 9>/tmp/amneziawg-luci-update.lock && flock -n 9 ) 2>/dev/null; then
		exit 0
	fi
fi
if [ -d /tmp/amneziawg-luci-update.lock.d ]; then
	_awg_pid=$$(cat /tmp/amneziawg-luci-update.lock.d/pid 2>/dev/null)
	[ -n "$$_awg_pid" ] && kill -0 "$$_awg_pid" 2>/dev/null && exit 0
fi

# The UCI server configuration is a conffile so upgrades keep it; a real
# removal deletes it. Stored plain configs in /etc/amneziawg/configs and the
# generated server keys are left in place so no user data is lost.
rm -f /etc/config/amneziawg /etc/config/amneziawg-opkg
rm -f /etc/config/amneziawg.apk-new
if uci -q get firewall.amneziawg_wan >/dev/null 2>&1; then
	uci -q delete firewall.amneziawg_wan
	uci -q commit firewall
	[ -x /etc/init.d/firewall ] && /etc/init.d/firewall reload >/dev/null 2>&1
fi

rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
rm -f /tmp/luci-modulecache/*

ubus_bin=$$(command -v ubus 2>/dev/null)
[ -n "$$ubus_bin" ] || [ ! -x /sbin/ubus ] || ubus_bin=/sbin/ubus
if [ -n "$$ubus_bin" ]; then
	"$$ubus_bin" call session list 2>/dev/null |
		sed -n 's/.*"ubus_rpc_session"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F]\{32\}\)".*/\1/p' |
		sort -u |
		while read -r sid; do
			case "$$sid" in
				00000000000000000000000000000000|"")
					continue
					;;
			esac
			"$$ubus_bin" call session destroy "{\"ubus_rpc_session\":\"$$sid\"}" >/dev/null 2>&1
		done
fi

exit 0
endef

$(eval $(call BuildPackage,luci-app-amneziawg))

$(eval $(call BuildPackage,luci-i18n-amneziawg-zh-cn))
