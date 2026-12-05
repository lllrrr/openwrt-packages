# This is free software, licensed under the MIT License.

include $(TOPDIR)/rules.mk

# 包名不能由目录名推导：本仓库当 feed 拉下来时目录名可能不是 luci-app-systools，
# luci.mk 推导出的包名就会和 .config 里的 CONFIG_PACKAGE_luci-app-systools 对不上。
LUCI_NAME:=luci-app-systools

# 2.0：从 Lua MVC（luasrc + luci-compat）重写为 LuCI JS 视图，不再依赖 luci-compat。
PKG_VERSION:=2.2.0
PKG_RELEASE:=2

PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

LUCI_TITLE:=LuCI System Tools
LUCI_MAINTAINER:=luanmuc <luanmuc@users.noreply.github.com>
LUCI_URL:=https://github.com/luanmuc/luci-app-systools
LUCI_DESCRIPTION:=Toolbox for OpenWrt: internet setup wizard, IPv6 quick setup, \
	side-router mode, device manager with static leases, LAN IP change, \
	port assignment (DSA aware), and a Home Assistant / Docker section \
	(image pull with mirror acceleration, storage migration, network setup). \
	Backend is a set of plain shell scripts that keep working when called \
	from a terminal.

# jq: 修改 /etc/docker/daemon.json 时按 JSON 语义写入，不用 sed 拼字符串。
# curl: Home Assistant 容器状态查询与镜像拉取。
LUCI_DEPENDS:=+luci-base +jq +curl

include $(TOPDIR)/feeds/luci/luci.mk

# 插件会在线更新自己：必须把 /etc/config/systools 声明成 conffiles，
# 否则每次 opkg/apk 覆盖安装都会把用户的配置（IPv6 模式、设备昵称等）重置成默认值。
define Package/luci-app-systools/conffiles
/etc/config/systools
endef

# 末尾这句显式调用不能省：扫描包时只有它会写进 tmp/.packagedeps 的完整元数据
# （包名 + 构建依赖）。少了它虽然多数情况也能按目录名凑合，但依赖是空的。
$(eval $(call BuildPackage,luci-app-systools))
