include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-languard
PKG_VERSION:=2.39.0
PKG_RELEASE:=1

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE
PKG_MAINTAINER:=rheatin

LUCI_TITLE:=LuCI app for LAN access control
# sing-box 是 WireGuard 页签的运行时依赖:端点本身就是它,加 peer 也靠它签钥匙
LUCI_DEPENDS:=+luci-base +rpcd +nftables +firewall4 +coreutils +coreutils-sleep +bash +sing-box
LUCI_PKGARCH:=all

define Package/luci-app-languard/conffiles
endef

# luci.mk copies root/ without preserving the execute bit, and rpcd refuses to
# run a handler it cannot exec, so restore the modes after the generic install.
define Package/luci-app-languard/install
	$(call Package/luci/install/template,$(1),.)
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd $(1)/usr/sbin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/luci.languard $(1)/usr/libexec/rpcd/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/languard-watch $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/usr/sbin/languard-autodirect $(1)/usr/sbin/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/root/etc/init.d/languard $(1)/etc/init.d/
	# 后端拆出的模块:luci.mk 只拷贝 root/ 的目录结构,文件权限要显式设置
	$(INSTALL_DIR) $(1)/usr/lib/lua/languard
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/root/usr/lib/lua/languard/*.lua $(1)/usr/lib/lua/languard/
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
$(eval $(call BuildPackage,luci-app-languard))
