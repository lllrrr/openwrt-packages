#
# This is free software, licensed under the MIT.
# See /LICENSE for more information.
# Copyright (C) 2026 Mige99 
#


include $(TOPDIR)/rules.mk

PKG_NAME:=devicemanager
PKG_VERSION:=2.0.0
PKG_RELEASE:=1

PKG_MAINTAINER:=Mige99
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

include $(INCLUDE_DIR)/package.mk

define Package/devicemanager
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Device Manager Daemon
  CONFLICTS:=clientstatus
  DEPENDS:=
endef

define Package/devicemanager/description
  LAN device management daemon: multi-source online/offline detection
  (conntrack, ARP, DHCP leases, WiFi association, ICMP), real-time
  per-device speed, internet access control and weekly schedule
  enforcement (fw4/nftables).
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) $(EXTRA_CFLAGS) \
		$(TARGET_LDFLAGS) $(EXTRA_LDFLAGS) \
		-o $(PKG_BUILD_DIR)/devicemanager \
		$(PKG_BUILD_DIR)/devicemanager.c
endef

define Package/devicemanager/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/devicemanager $(1)/usr/bin/devicemanager

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/devicemanager.init $(1)/etc/init.d/devicemanager
	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) ./files/devicemanager-sched.sh $(1)/usr/libexec/devicemanager-sched.sh

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/devicemanager.conf $(1)/etc/config/devicemanager
endef

$(eval $(call BuildPackage,devicemanager))
