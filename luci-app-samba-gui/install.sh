#!/bin/sh
# luci-app-samba-gui 路由器端安装脚本（在路由器上执行）
#
# 前提: 已安装 samba4-server（大部分带 NAS 功能的固件自带）
# 用法: 把整个目录（含 htdocs/ root/ 和本脚本）传到路由器 /tmp 后执行:
#   sh /tmp/install.sh
#
# 安装内容:
#   /www/luci-static/resources/view/samba-gui.js         主界面
#   /usr/libexec/samba-gui.sh                             辅助脚本(用户管理/目录浏览/自动共享)
#   /usr/share/rpcd/acl.d/luci-app-samba-gui.json         rpcd ACL 授权
#   /usr/share/luci/menu.d/luci-app-samba-gui.json        菜单项 NAS -> 网络共享 GUI
#   /etc/hotplug.d/block/60-samba-gui-autoscan            U盘插拔自动共享

set -e
BASE=$(cd "$(dirname "$0")" && pwd)

echo "1/5 复制 LuCI 界面文件..."
cp -f "$BASE/htdocs/luci-static/resources/view/samba-gui.js" /www/luci-static/resources/view/samba-gui.js

echo "2/5 复制辅助脚本..."
cp -f "$BASE/root/usr/libexec/samba-gui.sh" /usr/libexec/samba-gui.sh
chmod 755 /usr/libexec/samba-gui.sh

echo "3/5 复制 rpcd ACL 与菜单..."
cp -f "$BASE/root/usr/share/rpcd/acl.d/luci-app-samba-gui.json" /usr/share/rpcd/acl.d/luci-app-samba-gui.json
cp -f "$BASE/root/usr/share/luci/menu.d/luci-app-samba-gui.json" /usr/share/luci/menu.d/luci-app-samba-gui.json

echo "4/5 复制热插拔脚本..."
cp -f "$BASE/root/etc/hotplug.d/block/60-samba-gui-autoscan" /etc/hotplug.d/block/60-samba-gui-autoscan
chmod 755 /etc/hotplug.d/block/60-samba-gui-autoscan

echo "5/5 重启 rpcd 并清理 LuCI 缓存..."
rm -rf /tmp/luci-*cache* 2>/dev/null
/etc/init.d/rpcd restart 2>/dev/null || true

echo
echo "安装完成! 浏览器 Ctrl+F5 强制刷新后，进入「NAS -> 网络共享 GUI」。"
echo "注意: 本插件通过 ACL 授权了 mkdir 与用户管理脚本，介意请查看"
echo "      /usr/share/rpcd/acl.d/luci-app-samba-gui.json 与 /usr/libexec/samba-gui.sh"
