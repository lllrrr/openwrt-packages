# luci-app-cf-optimize — Cloudflare 节点优选 LuCI 插件
#
# 自包含 Makefile（不依赖 luci feed 的 luci.mk），可直接放进 OpenWrt/ImmortalWrt SDK 的
# package/ 目录编译为 .ipk（OpenWrt 24.10 / opkg）或 .apk（ImmortalWrt 25.12 / apk）。
#
# 安装路径约定：root/ → / ，htdocs/ → /www/（与仓库目录结构一致）。
# 运行依赖已按旁路由（ImmortalWrt 25.12.2）实测的 apk list -I 核对：
#   ucode / ucode-mod-fs / ucode-mod-uci（render_status.uc 与 rpcd 插件的 import）
#   rpcd / rpcd-mod-ucode（rpcd ucode 插件加载）
#   curl（健康检查 / CloudflareST 下载 / Telegram 推送）
#   ip-full（ip netns / link / neigh / route，直连命名空间；ip-tiny 不含 netns）
#   ca-bundle（curl 走 HTTPS 的 CA 证书）
#   本插件用 pid 锁文件（/tmp/cf-optimize.lock）实现互斥，不使用 flock，故无需 coreutils-flock。
#   CloudflareST 二进制不打进包（保持 PKGARCH:=all 通用全架构），首次安装后在页面「参数与定时 → 检查更新」下载。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-cf-optimize
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_MAINTAINER:=fu5502
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=Cloudflare 节点优选
  URL:=https://github.com/fu5502/luci-app-cf-optimize
  DEPENDS:=+luci-base +ucode +ucode-mod-fs +ucode-mod-uci +rpcd +rpcd-mod-ucode +curl +ip-full +ca-bundle
  PKGARCH:=all
endef

define Package/$(PKG_NAME)/description
  在路由器上运行 CloudflareST 测速，在 LuCI「服务 → CF 节点优选」统一展示状态与历史；
  只做测速与状态展示，不修改任何代理（Open-Box / mihomo）的配置、文件、节点与分流。
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/cf_optimize
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./htdocs $(PKG_BUILD_DIR)/
	$(CP) ./root $(PKG_BUILD_DIR)/
endef

define Build/Configure
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/www
	$(CP) $(PKG_BUILD_DIR)/htdocs/* $(1)/www/
	$(CP) $(PKG_BUILD_DIR)/root/* $(1)/
	chmod 0755 $(1)/root/cf_optimize/cf-autoupdate.sh $(1)/usr/share/cf_optimize/render_status.uc
endef

define Package/$(PKG_NAME)/postinst
[ -n "$${IPKG_INSTROOT}" ] || { \
	rm -f /tmp/luci-indexcache.*; \
	rm -rf /tmp/luci-modulecache/; \
	chmod +x /root/cf_optimize/cf-autoupdate.sh /usr/share/cf_optimize/render_status.uc 2>/dev/null; \
	/etc/init.d/rpcd restart 2>/dev/null; \
	/etc/init.d/uhttpd reload 2>/dev/null; \
	exit 0; \
}
endef

define Package/$(PKG_NAME)/postrm
[ -n "$${IPKG_INSTROOT}" ] || { \
	rm -f /tmp/luci-indexcache.*; \
	rm -rf /tmp/luci-modulecache/; \
	/etc/init.d/rpcd restart 2>/dev/null; \
	/etc/init.d/uhttpd reload 2>/dev/null; \
	exit 0; \
}
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
