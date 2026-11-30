#!/bin/sh
# 在路由器上直接安装（opkg / apk 通用）：解压本目录后执行 sh install.sh
cd "$(dirname "$0")" || exit 1
[ -d root ] && [ -d htdocs ] || { echo "请在完整解压后的目录里运行"; exit 1; }
cp -af root/. /
cp -af htdocs/. /www/
chmod +x /usr/bin/autobackup.sh /etc/init.d/autobackup /usr/libexec/rpcd/autobackup /etc/uci-defaults/90-autobackup
sh /etc/uci-defaults/90-autobackup; rm -f /etc/uci-defaults/90-autobackup
echo "安装完成：重新登录 LuCI，在 系统 → Auto Backup 中设置。"
