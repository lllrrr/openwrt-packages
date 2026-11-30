#!/bin/sh
/etc/init.d/autobackup disable >/dev/null 2>&1
sed -i '/#autobackup$/d' /etc/crontabs/root 2>/dev/null
rm -f /usr/bin/autobackup.sh /etc/init.d/autobackup /usr/libexec/rpcd/autobackup \
  /usr/share/luci/menu.d/luci-app-autobackup.json /usr/share/rpcd/acl.d/luci-app-autobackup.json
rm -rf /www/luci-static/resources/view/autobackup
( sleep 3; /etc/init.d/rpcd restart ) </dev/null >/dev/null 2>&1 &
 rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
echo "已卸载（保留 /etc/config/autobackup 和已有备份文件）"
