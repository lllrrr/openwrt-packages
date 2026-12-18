#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
lib=root/usr/share/cnsplit
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
. "$lib/split-dns.sh"
gw=192.168.1.4; dev=br-lan; mac=02:03:04:05:06:07; subnet=192.168.1.0/24; lanip=192.168.1.1
printf '%s\n' youtube.com test.baidu.com > "$d/direct.dom"
printf '%s\n' baidu.com youtube.com > "$d/proxy.dom"
printf '%s\n' lan ts.net zerotier.test > "$d/keep.dom"
printf '%s\n' cn qq.com baidu.com www.baidu.com > "$d/domains"
unknown=proxy
render_domains "$d/domains" > "$d/local"
render_upstreams > "$d/up"
grep -Fxq 'server=/com/192.168.1.4' "$d/up"
! grep -Fq 'server=/cn/' "$d/up" || exit 1
grep -Fxq 'server=/qq.com/#' "$d/local"
grep -Fxq 'server=/ts.net/#' "$d/local"
grep -Fxq 'server=/youtube.com/#' "$d/local"
grep -Fxq 'server=/test.baidu.com/#' "$d/local"
grep -Fxq 'server=/baidu.com/192.168.1.4' "$d/up"
if grep -E 'server=/(www\.)?baidu.com/' "$d/local" || grep -F 'server=/youtube.com/' "$d/up"; then exit 1; fi
unknown=direct; render_upstreams > "$d/up"
if grep -Fq 'server=/com/' "$d/up"; then exit 1; fi
grep -Fxq 'server=/google.com/192.168.1.4' "$d/up"
if printf '%s\n' 'server=/example.org/1.2.3.4' 'bogus' | awk -v source=1 -f "$lib/domains.awk" >/dev/null; then exit 1; fi
gzip -dc "$lib/domains.gz" | awk -f "$lib/domains.awk" > "$d/list"
grep -Fxq 'baidu.com' "$d/list"
route_dns 'fd00::1, fe80::1' > "$d/dns.nft"
grep -Fq 'ether saddr 02:03:04:05:06:07 return' "$d/dns.nft"
grep -Fq 'ip daddr 192.168.1.1' "$d/dns.nft"
grep -Fq 'ip6 daddr { fd00::1, fe80::1 }' "$d/dns.nft"
echo 'OK: DNS policy, exclusions, domain data and gateway bypass'
