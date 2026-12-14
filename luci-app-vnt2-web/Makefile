#
# luci-app-vnt2-web —— LuCI 应用包（走 luci.mk 原方式）
#
#   目录约定（由 luci.mk 自动安装）：
#     luasrc/  ->  /usr/lib/lua/luci/
#     root/    ->  /
#
#   包内只有 Lua 控制器、页面、init 脚本和 UCI 配置，不编译任何二进制，
#   因而与架构无关（LUCI_PKGARCH = all）。
#
#   依赖通过 LUCI_DEPENDS 声明：
#     +luci-base  —— LuCI 运行时
#     +socat      —— 本机端口转发，局域网访问网页后台所需
#     +unzip      —— 上传上游整包 zip 时，在设备端自动提取所需的程序文件
#   装机时由 opkg 自动把这些依赖一起装上，使用者无需再手动 opkg install。
#
#   编译前请确认 luci feed 已就绪（提供 luci.mk 与 luci-base）：
#     ./scripts/feeds update luci packages
#     ./scripts/feeds install -a -p luci
#
#   用法：把本目录放到 SDK 的 package/ 下，然后：
#     make package/luci-app-vnt2-web/compile V=s
#
#   注意：luci.mk 会带出 +luci-base 依赖，构建时可能连带编译 luci-base / lucihttp，
#   而 lucihttp 需要 lua.h 与 ucode 头文件（来自 base feed），首次编译前需先补进 SDK。
#
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-vnt2-web
PKG_VERSION:=1.2.15
PKG_RELEASE:=1

PKG_MAINTAINER:=you
PKG_LICENSE:=Apache-2.0

LUCI_TITLE:=LuCI app for VNT2 web client (upload & control)
LUCI_DESCRIPTION:=在 LuCI 中启停并管理自带网页后台的 vnt2_web（完整版）与 vnt2_web_mini（精简版）：可选择版本、上传单个程序文件或上游整包 zip 由设备端自动提取、切换当前使用的版本、启停服务并设置开机自启，给出带固定令牌的网页后台入口（可一键更换令牌），并为虚拟网卡建立独立防火墙区域、放行它与局域网的转发，让组网后的其它节点能访问本路由器的子网。
LUCI_DEPENDS:=+luci-base +socat +unzip
LUCI_PKGARCH:=all

# ---------------------------------------------------------------------------
# apk 包（OpenWrt 25.12 起）额外依赖 —— 只给 make-apk.sh 用，不影响 ipk
#
#   25.12 把 LuCI 后端换成了 ucode：luci-base 里只剩 ucode 版
#   dispatcher/template，不再自带 lua 运行时。本插件是 lua 控制器 +
#   htm 模板，另外还需要：
#     luci-lua-runtime —— lua 版 dispatcher.lua / template.lua / sys.lua，
#                         缺了它页面根本加载不出来
#     luci-lib-nixio   —— 控制器和模板里 require "nixio.fs" 用到的绑定
#   实测官方 x86-64 固件（25.12.6，136 个包）默认只有 luci-base，
#   这两个都不在，所以必须显式声明，由 apk 装机时补齐。
#   24.10 及更早的 opkg 固件自带 lua 版 LuCI，未必有这两个包名，
#   所以不写进 LUCI_DEPENDS，避免影响 ipk 在旧固件上的安装。
# ---------------------------------------------------------------------------
APK_EXTRA_DEPENDS:=luci-lua-runtime luci-lib-nixio

# ---------------------------------------------------------------------------
# 把 /etc/config/vnt2 登记为配置文件：升级覆盖安装时保留你改过的设置
# （监听端口、防火墙开关等），不会被包内默认值冲掉。
#
# 包内新加的选项若在你的旧配置里不存在，脚本读取时按内置默认值处理，
# 因此升级后不重新写一遍配置也能正常工作。
# ---------------------------------------------------------------------------
define Package/luci-app-vnt2-web/conffiles
/etc/config/vnt2
endef

# ---------------------------------------------------------------------------
# 覆盖 luci.mk 自动生成的安装后钩子（postinst）。
#
#   luci.mk 会给每个 LuCI 应用包注入一段默认 postinst，内容为：
#       [ -n "${IPKG_INSTROOT}" ] || { rm -f /tmp/luci-indexcache.*; ... }
#   它不带 shebang。个别固件（部分 QSDK / 定制版）的包管理器以此执行时无法
#   识别，会在安装/升级结尾打印 "Command failed: Not found"；该钩子本身只做
#   清缓存与通知 rpcd，失败不影响包内容和程序运行。
#
#   这里显式定义同名变量，覆盖上面的默认版本：带 shebang、逐步容错，作用相同。
# ---------------------------------------------------------------------------
define Package/luci-app-vnt2-web/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache.* 2>/dev/null
rm -rf /tmp/luci-modulecache 2>/dev/null
if command -v killall >/dev/null 2>&1; then
	killall -HUP rpcd 2>/dev/null
fi
exit 0
endef

# ---------------------------------------------------------------------------
# 卸载钩子（prerm / postrm）
#
#   make-ipk.sh 与 make-apk.sh 会把这两个脚本自己写进包里；这里再定义一份内容
#   相同的，供 SDK（luci.mk）编译路径使用，两条构建路径行为保持一致。
#
#   清理逻辑集中在 /usr/libexec/vnt2web/uninstall.sh 一份里。opkg 的执行顺序是
#   prerm -> 删除包内数据文件 -> postrm，到 postrm 时那个脚本已经被删掉，所以
#   prerm 先把它复制到 /tmp，postrm 再执行这份暂存副本。
#
#   两个脚本都要判断「是不是升级」：opkg 升级覆盖安装时同样会调用旧包的 prerm
#   与 postrm（传参为 "upgrade 新版本"，并把环境变量 PKG_UPGRADE 置 1），不判断
#   就会在每次升级时把用户的配置一起删掉。
# ---------------------------------------------------------------------------
define Package/luci-app-vnt2-web/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
case "$${1:-}" in upgrade) exit 0 ;; esac
[ "$${PKG_UPGRADE:-}" = "1" ] && exit 0

S=/usr/libexec/vnt2web/uninstall.sh
[ -x "$$S" ] || exit 0

rm -f /tmp/vnt2web.uninstall.sh
cp -f "$$S" /tmp/vnt2web.uninstall.sh 2>/dev/null
chmod 755 /tmp/vnt2web.uninstall.sh 2>/dev/null

"$$S" pre
exit 0
endef

define Package/luci-app-vnt2-web/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
case "$${1:-}" in upgrade) exit 0 ;; esac
[ "$${PKG_UPGRADE:-}" = "1" ] && exit 0

[ -e /etc/init.d/vnt2 ] && exit 0

if [ -x /tmp/vnt2web.uninstall.sh ]; then
	/tmp/vnt2web.uninstall.sh post
else
	rm -f /etc/config/vnt2 /etc/config/vnt2-opkg /usr/bin/vnt2_web /usr/bin/vnt2_web_mini
fi
rm -f /tmp/vnt2web.uninstall.sh
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
