#!/bin/bash
# 无需 SDK，直接在 Linux 上打出 opkg 用的 .ipk（架构 all）
set -e
cd "$(dirname "$0")"
NAME=luci-app-autobackup
VER="$(sed -n 's/^PKG_VERSION:=//p' Makefile)-r$(sed -n 's/^PKG_RELEASE:=//p' Makefile)"
MAINTAINER="${MAINTAINER:-OpenWrt Auto Backup contributors}"
T=$(mktemp -d)
mkdir -p $T/data $T/control
cp -a root/. $T/data/
mkdir -p $T/data/www && cp -a htdocs/. $T/data/www/

SIZE=$(du -sb $T/data | cut -f1)
cat > $T/control/control <<EOT
Package: $NAME
Version: $VER
Depends: libc, luci-base, rpcd
Section: luci
Architecture: all
Installed-Size: $SIZE
Maintainer: $MAINTAINER
Description: LuCI 自动备份：按规则定时备份系统配置，支持保留策略、额外副本目录，网页内可下载/恢复/删除备份
EOT
cat > $T/control/postinst <<'EOT'
#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
[ -s /lib/functions.sh ] || exit 0
. /lib/functions.sh
default_postinst $0 $@
EOT
cat > $T/control/prerm <<'EOT'
#!/bin/sh
[ -n "${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/autobackup disable >/dev/null 2>&1
sed -i '/#autobackup$/d' /etc/crontabs/root 2>/dev/null
exit 0
EOT
chmod 755 $T/control/postinst $T/control/prerm

( cd $T/data    && tar --numeric-owner --owner=0 --group=0 -czf ../data.tar.gz . )
( cd $T/control && tar --numeric-owner --owner=0 --group=0 -czf ../control.tar.gz . )
echo 2.0 > $T/debian-binary
mkdir -p "$OLDPWD/dist"
( cd $T && tar --numeric-owner --owner=0 --group=0 -czf "$OLDPWD/dist/${NAME}_${VER}_all.ipk" ./debian-binary ./data.tar.gz ./control.tar.gz )
rm -rf $T
echo "生成: dist/${NAME}_${VER}_all.ipk"
