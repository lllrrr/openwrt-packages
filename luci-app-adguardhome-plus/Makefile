#
# Copyright (C) 2026 Arthur97172 <Arthur97172@users.noreply.github.com>
#
# This is free software, licensed under the GNU General Public License v3.0
# (SPDX: GPL-3.0-only).
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-adguardhome-plus
PKG_VERSION:=1.0.7
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-only
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=Arthur97172 <Arthur97172@users.noreply.github.com>

PKG_BUILD_DEPENDS:=luci-base/host

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-adguardhome-plus
	SECTION:=luci
	CATEGORY:=LuCI
	SUBMENU:=3. Applications
	TITLE:=LuCI support for AdGuard Home
	PKGARCH:=all
	DEPENDS:=+luci-base +rpcd-mod-ucode +ucode-mod-uloop +uclient-fetch +jsonfilter +flock +ca-bundle +curl +!(PACKAGE_libustream-openssl||PACKAGE_libustream-wolfssl):libustream-mbedtls +tar
	CONFLICTS:=luci-app-adguardhome
endef

define Package/luci-app-adguardhome-plus/description
	Manage AdGuard Home from LuCI: service settings, core updates,
	YAML configuration, runtime log and backup/restore.
	The AdGuard Home core binary is not included.
endef

define Package/luci-i18n-adguardhome-plus-zh-cn
	SECTION:=luci
	CATEGORY:=LuCI
	HIDDEN:=1
	TITLE:=AdGuard Home - Simplified Chinese translation
	PKGARCH:=all
	DEPENDS:=luci-app-adguardhome-plus
	CONFLICTS:=luci-i18n-adguardhome-zh-cn
	DEFAULT:=LUCI_LANG_zh_Hans
endef

define Package/luci-i18n-adguardhome-plus-zh-cn/description
	Simplified Chinese (zh_Hans) translation for luci-app-adguardhome-plus.
endef

define Build/Prepare
endef

define Build/Compile
endef

define Package/luci-app-adguardhome-plus/conffiles
/etc/config/AdGuardHome
endef

define Package/luci-app-adguardhome-plus/install
	cp -pR $(CURDIR)/root/* $(1)/
	chmod 0755 $(1)/etc/init.d/AdGuardHome \
		$(1)/etc/uci-defaults/40_luci-AdGuardHome \
		$(1)/usr/libexec/adguardhome-update \
		$(1)/usr/libexec/adguardhome-update-status \
		$(1)/usr/share/AdGuardHome/*.sh
	sh $(CURDIR)/scripts/stamp-release.sh \
		$(1)/www/luci-static/resources/view/adguardhome/status.js \
		"v$(PKG_VERSION)-$(PKG_RELEASE)"
endef

define Package/luci-i18n-adguardhome-plus-zh-cn/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	po2lmo $(CURDIR)/po/zh_Hans/adguardhome.po \
		$(1)/usr/lib/lua/luci/i18n/adguardhome.zh-cn.lmo
endef

define Package/luci-app-adguardhome-plus/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

# The default paths moved to lowercase locations:
#   binpath    /opt/AdGuardHome/AdGuardHome      -> /opt/adguardhome/adguardhome
#   configpath /etc/AdGuardHome/AdGuardHome.yaml -> /etc/adguardhome/adguardhome.yaml
#   workdir    /tmp/AdGuardHome                   -> /tmp/adguardhome
#   logfile    /tmp/AdGuardHome.log               -> /tmp/adguardhome.log
# A conffile keeps the old values on upgrade, so move existing files once and
# adopt the new defaults; a customised path is left untouched.
mkdir -p /etc/adguardhome /opt/adguardhome

migrate_binpath() {
	old_bin="$$1"
	new_bin="$$2"
	[ "$$(uci -q get AdGuardHome.AdGuardHome.binpath)" = "$$old_bin" ] || return 0
	for suffix in '' '.backups' '.prev' '.prev.meta' '.prev.new' '.prev.meta.new' '.restore-pending'; do
		src="$$old_bin$$suffix"
		dst="$$new_bin$$suffix"
		[ -e "$$src" ] || [ -L "$$src" ] || continue
		if [ -e "$$dst" ] || [ -L "$$dst" ]; then
			continue
		fi
		mv "$$src" "$$dst"
	done
	if [ ! -e "$$old_bin" ] && [ ! -L "$$old_bin" ]; then
		uci -q set AdGuardHome.AdGuardHome.binpath="$$new_bin"
		uci -q commit AdGuardHome
	fi
}
migrate_binpath /usr/bin/AdGuardHome/AdGuardHome /opt/adguardhome/adguardhome
migrate_binpath /opt/AdGuardHome/AdGuardHome /opt/adguardhome/adguardhome
rmdir /usr/bin/AdGuardHome 2>/dev/null || true
rmdir /opt/AdGuardHome 2>/dev/null || true

new_configpath=/etc/adguardhome/adguardhome.yaml
for old_configpath in /etc/AdGuardHome.yaml /etc/AdGuardHome/AdGuardHome.yaml; do
	[ "$$(uci -q get AdGuardHome.AdGuardHome.configpath)" = "$$old_configpath" ] || continue
	if [ -f "$$old_configpath" ] && [ ! -e "$$new_configpath" ]; then
		mv "$$old_configpath" "$$new_configpath"
	fi
	if [ ! -e "$$old_configpath" ]; then
		uci -q set AdGuardHome.AdGuardHome.configpath="$$new_configpath"
		uci -q commit AdGuardHome
	fi
done
rmdir /etc/AdGuardHome 2>/dev/null || true

if [ "$$(uci -q get AdGuardHome.AdGuardHome.workdir)" = "/tmp/AdGuardHome" ]; then
	if [ -d /tmp/AdGuardHome ] && [ ! -e /tmp/adguardhome ]; then
		mv /tmp/AdGuardHome /tmp/adguardhome
	fi
	if [ ! -e /tmp/AdGuardHome ]; then
		uci -q set AdGuardHome.AdGuardHome.workdir="/tmp/adguardhome"
		uci -q commit AdGuardHome
	fi
fi

if [ "$$(uci -q get AdGuardHome.AdGuardHome.logfile)" = "/tmp/AdGuardHome.log" ]; then
	if [ -f /tmp/AdGuardHome.log ] && [ ! -e /tmp/adguardhome.log ]; then
		mv /tmp/AdGuardHome.log /tmp/adguardhome.log
	fi
	if [ ! -e /tmp/AdGuardHome.log ] || [ -e /tmp/adguardhome.log ]; then
		uci -q set AdGuardHome.AdGuardHome.logfile="/tmp/adguardhome.log"
		uci -q commit AdGuardHome
	fi
fi

# Keep the template's safe filesystem pattern aligned with the moved workdir.
if [ "$$(uci -q get AdGuardHome.AdGuardHome.workdir)" = "/tmp/adguardhome" ]; then
	cfg=$$(uci -q get AdGuardHome.AdGuardHome.configpath 2>/dev/null)
	case "$$cfg" in
		'') cfg=/etc/adguardhome/adguardhome.yaml ;;
		/*) ;;
		*) cfg=/tmp/adguardhome/"$$cfg" ;;
	esac
	if [ -f "$$cfg" ]; then
		sed -i 's#/tmp/AdGuardHome/userfilters/#/tmp/adguardhome/userfilters/#g' "$$cfg"
	fi
fi

/etc/init.d/AdGuardHome enable >/dev/null 2>&1

enable=$$(uci get AdGuardHome.AdGuardHome.enabled 2>/dev/null)
if [ "$$enable" = "1" ]; then
	/etc/init.d/AdGuardHome reload
fi

# Remove the former menu definition when upgrading.
rm -f /usr/share/luci/menu.d/luci-app-adguardhome-js.json
rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
rm -f /tmp/luci-modulecache/*
/etc/init.d/rpcd reload

exit 0
endef

define Package/luci-app-adguardhome-plus/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/AdGuardHome disable
	/etc/init.d/AdGuardHome stop 2>/dev/null || true

	uci -q batch <<-EOF >/dev/null 2>&1
	delete ucitrack.@AdGuardHome[-1]
	commit ucitrack
EOF
fi

exit 0
endef

define Package/luci-app-adguardhome-plus/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0

# opkg runs this script as "postrm remove" on removal but also as
# "postrm upgrade|abort-upgrade|abort-install|disappear ..." while upgrading
# or rolling a failed install back. apk registers it as post-deinstall, which
# only runs on real removal and passes the package version as the argument.
# Only the opkg upgrade/rollback cases must keep the configuration.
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
if command -v flock >/dev/null 2>&1 && [ -e /tmp/adguardhome-luci-update.lock ]; then
	if ! ( exec 9>/tmp/adguardhome-luci-update.lock && flock -n 9 ) 2>/dev/null; then
		exit 0
	fi
fi
if [ -d /tmp/adguardhome-luci-update.lock.d ]; then
	_agh_pid=$$(cat /tmp/adguardhome-luci-update.lock.d/pid 2>/dev/null)
	[ -n "$$_agh_pid" ] && kill -0 "$$_agh_pid" 2>/dev/null && exit 0
fi

# The configuration is registered as a conffile so that upgrades and package
# reinstalls keep it. Removing the package should leave nothing behind.
rm -f /etc/config/AdGuardHome /etc/config/AdGuardHome-opkg
rm -f /etc/config/AdGuardHome.apk-new

# Drop the cached LuCI menus so the Services entry disappears immediately.
rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
rm -f /tmp/luci-modulecache/*

# Invalidate every rpcd session. The browser is signed out on its next request
# and returns to the login page instead of showing a broken menu entry.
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

$(eval $(call BuildPackage,luci-app-adguardhome-plus))

$(eval $(call BuildPackage,luci-i18n-adguardhome-plus-zh-cn))
