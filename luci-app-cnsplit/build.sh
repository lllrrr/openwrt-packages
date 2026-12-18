#!/bin/sh
set -eu
cd "$(dirname "$0")"
apk=${APK:-apk}
chmod 755 root/etc/init.d/cnsplit root/usr/libexec/cnsplit
chmod 644 root/etc/config/cnsplit root/usr/share/cnsplit/*
"$apk" mkpkg --info 'name:luci-app-cnsplit' --info 'version:1.1.0-r1' \
    --info 'description:LAN IPv4 policy routing with CN prefixes and split DNS' \
    --info 'arch:noarch' --info 'license:MIT' --info 'origin:luci-app-cnsplit' \
    --info 'depends:luci-base rpcd-mod-file firewall4 ip-full uclient-fetch ca-bundle' \
    --script post-install:post-install --script post-upgrade:post-install \
    --script pre-deinstall:pre-deinstall --script pre-upgrade:pre-deinstall \
    --files root --output luci-app-cnsplit-1.1.0-r1.apk
