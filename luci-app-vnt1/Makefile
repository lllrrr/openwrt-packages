#
# Copyright (C) 2008-2014 The LuCI Team <luci@lists.subsignal.org>
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

PKG_VERSION:=1.2.16
# 1.2.16-1 -> 1.2.16-2：修复页面“当前版本”被空缓存占住不显示的问题
# 1.2.16-2 -> 1.2.16-3：原“通断检测”并入看门狗（参数更全），旧配置自动迁移
# 1.2.16-3 -> 1.2.16-4：修复加密相关（aes_cbc 模式选不到密钥输入框、空模式/空压缩值被当作参数传给程序导致启动失败）
# 1.2.16-4 -> 1.2.16-5：新增“自动填报本机LAN网段”（默认开启、页面可关，启动时探测 br-lan 网段写入 auto_localadd 并作为 -o 上报）；连接信息区显示服务端忽略的冲突子网
# 1.2.16-5 -> 1.2.16-6：修复“自动填报本机LAN网段”相关页面报错（auto_localadd 为列表时拼接失败），启动脚本改用标量写入 uci
# 1.2.16-6 -> 1.2.16-7：修复“自动填报本机LAN网段”勾选状态保存后不显示的问题（原 cfgvalue 覆盖误用 CBI 里并不存在的 self.cfg 字段，取到的是整张选项表，Flag 判定永远不等于 "1"）
# 1.2.16-7 -> 1.2.16-8：新增“本机上报网段被服务端忽略”的页面提示（状态栏自动显示冲突/被停用的网段，冲突时并指出对端节点虚拟IP）
# 1.2.16-8 -> 1.2.16-9：修复 clibin 未配置时读不到冲突状态（回落到 /usr/bin/vnt-cli、程序在内存时用 /tmp/vnt-cli）；“本机设备信息”里把 Ignored subnets 显示为中文；冲突状态增加运行日志兜底来源（兼容不输出该行的较早客户端，需开启日志）
# 1.2.16-9 -> 1.2.16-10：状态栏新增“插件版本”显示（读 opkg/apk 已安装数据库，带 release，如 1.2.16-10）；vnt-cli“当前版本”旁补显安装包版本（二进制自报的版本号里没有 release，装的是哪个修订包从包数据库取）；启动日志同步打印插件版本与 vnt-cli 安装包版本
# 1.2.16-11 -> 1.2.16-12：删除“自动联网下载客户端/服务端程序”与页面“上传程序”功能，同时去掉“最新版本”显示（它查的是上游二代程序 v2.x，与 vnts1 服务端不兼容）；原“上传程序”菜单位置改为“看门狗设置”，看门狗各项参数从“高级设置”迁入该页
# 1.2.16-10 -> 1.2.16-11：状态栏显示“运行程序”实际路径（取自运行中进程，而不是配置里写的路径），并在“运行中的程序版本”与“安装包版本”不一致时红字告警（常见于打包含的二进制没按新源码重新编译、或配置路径被 /tmp 旧副本覆盖）；版本缓存改为绑定“程序路径+身份(大小,mtime)”，程序被替换后缓存自动失效，不再被旧版本号长期占住
# 1.2.16-12 -> 1.2.16-13：内容与 -12 相同（仅重新打包）
# 1.2.16-13 -> 1.2.16-14：设备ID 加固——“设备ID”改为必填（留空时客户端会自行生成一个可能变化的ID，配合固定IP会注册失败）；“手动指定”固定IP时禁止单独修改设备ID（该IP在服务端仍绑定着原设备ID，改ID会被判为IP已占用而拒绝注册，只改IP不动ID则安全）；启动脚本在设备ID为空时输出提示日志
# 1.2.16-14 -> 1.2.16-15：设备ID 改为按本机 LAN 网卡 MAC 固定生成并写入 uci —— 新增“自动生成设备ID（按LAN网卡MAC）”开关（默认开启），启动时探测 LAN 接口(br-lan/network.lan 指定接口)的 MAC，生成 mac-aabbccddeeff 形式的设备ID写入 vnt1.@vnt-cli[0].desvice_id，各设备天然不重复、无需手工填写；关闭该开关后沿用页面上手工填写的设备ID；页面“基本设置”显示当前设备ID
# 1.2.16-15 -> 1.2.16-16：修复两处“配置写法与页面控件不匹配”引起的保存问题——设备ID 在“自动生成设备ID”模式下不再误报“不能为空”；vnt_forward 由 uci 列表（list）改回空格分隔的单个字符串（新旧配置自动迁移），页面“访问控制”恢复默认三项勾选
# 1.2.16-16 -> 1.2.16-17：设备ID 不再允许在“基本设置”里修改 —— 取消页面上的设备ID控件，改由启动脚本始终按本机 LAN 网卡 MAC 生成，并在“连接信息 → 本机设备信息”里以“设备ID：mac-xxxxxxxxxxxx（自动生成）”只读展示（显示在设备名称下一行）；“基本设置”的“自动填报本机LAN网段”下方新增“自动应用其他节点上报的子网路由”（默认开启，关闭时启动脚本向客户端传 --no-peer-route，此时只路由手动设置的对端网段）；“vnts服务器地址”从“高级设置”移到“基本设置”的 Token 上方；“连接信息”删除“原版/表格式”显示模式选项，只保留表格式（原版模式刷新设备列表后会跳到基本设置页面）
# 1.2.16-17 -> 1.2.16-18：新增“客户端对等中继”开关（默认开启）——“传输模式”下方可关闭本机为其他节点转发数据的能力，关闭时启动脚本向客户端传 --no-client-relay（旧版程序不支持该参数时自动回退并记日志）
# 1.2.16-18 -> 1.2.16-19：修复安装/升级 vnt-cli 软件包时报 “Child killed by signal 15 / vnt-cli.postinst returned -1”（不影响功能，但看着像失败）——启动/停止脚本清理残留进程由 ps|grep 模糊匹配改为 pidof 按程序名精确匹配，避免把 opkg 正在执行的 .../vnt-cli.postinst 自身一起杀掉；同时修掉 ps|grep 'vnts' 会连带匹配到命令行含 “vnts1.地址:端口” 的 vnt-cli 进程、把客户端一并杀掉的问题
# 1.2.16-21 -> 1.2.16-22：看门狗默认值调整，加快服务端重启后的重连 —— 检测间隔默认 15 秒（范围 15-120）、重启后冷却默认 3 秒（范围 3-10）、退避上限默认 480 秒（退避序列 15→30→60→120→240→480）
# 1.2.16-22 -> 1.2.16-23：修复安装后钩子与启动脚本对程序文件执行 chmod 触发 overlayfs 把整个程序复制进可写层、白占闪存的问题（chmod 改为仅在缺少可执行位时执行）
# 1.2.16-23 -> 1.2.16-24：看门狗“检测间隔”“重启后冷却”由输入框（Value）改为下拉框（ListValue），与“连续失败次数/退避上限/ ping 包数”等参数写法保持一致，修复取消勾选看门狗后这两项仍误报“必选项值为空”的问题；同时把“重启后冷却”的最小值由 3 秒放宽到 1 秒（表单选项与看门狗脚本下限同步调整）
PKG_RELEASE:=25

LUCI_TITLE:=LuCI support for vnt (with watchdog)
LUCI_DEPENDS:=+kmod-tun +luci-compat
LUCI_PKGARCH:=all

# ---------------------------------------------------------------------------
# apk 包（OpenWrt 25.12 起）额外依赖 —— 只给 make-apk.sh 用，不影响 ipk
#
#   25.12 把 LuCI 后端换成了 ucode：luci-base 里只剩 ucode 版
#   dispatcher/template，不再自带 lua 运行时。本插件是 lua 控制器 +
#   CBI 模型 + htm 模板，另外还需要：
#     luci-lua-runtime —— lua 版 dispatcher.lua / template.lua / sys.lua，
#                         缺了它页面根本加载不出来
#     luci-lib-nixio   —— 控制器和 CBI 模型里 require "nixio" 用到的绑定
#   这两项只在 apk 包里声明，不进 LUCI_DEPENDS，
#   避免影响 24.10 及更早 opkg 固件上的安装（那些固件自带 lua 版 LuCI）。
# ---------------------------------------------------------------------------
APK_EXTRA_DEPENDS:=luci-lua-runtime luci-lib-nixio

PKG_NAME:=luci-app-vnt1

define Package/$(PKG_NAME)/prerm
#!/bin/sh
if [ -f /etc/config/vnt1 ] ; then
  echo "备份vnt配置文件/etc/config/vnt1到/tmp/vnt1_backup"
  echo "不重启设备之前再次安装luci-app-vnt1 配置不丢失,不用重新配置"
  mv -f /etc/config/vnt1 /tmp/vnt1_backup
fi
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -x /etc/init.d/vnt1 ] || chmod +x /etc/init.d/vnt1
[ -x /usr/bin/vnt1-watchdog ] || chmod +x /usr/bin/vnt1-watchdog
if [ -f /tmp/vnt1_backup ] ; then
  echo "发现vnt备份配置文件/tmp/vnt1_backup，开始恢复到/etc/config/vnt1"
  mv -f /tmp/vnt1_backup /etc/config/vnt1
fi
if [ -x /etc/init.d/vnt1 ] && [ "$$(uci -q get vnt1.@vnt-cli[0].enabled)" = "1" ]; then
	/etc/init.d/vnt1 restart >/dev/null 2>&1
fi
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
