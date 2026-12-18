#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
lib=root/usr/share/cnsplit
test -s "$lib/policy.sh"
. "$lib/policy.sh"
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
dev=br-lan gw=192.168.1.4 mac=02:03:04:05:06:07 subnet=192.168.1.0/24
printf '1.0.0.0/24\n' > "$d/cn"
printf '8.8.8.8\n' > "$d/direct"
printf '1.0.0.1\n' > "$d/proxy"
policy > "$d/out"
awk '/iifname !=/ {a=NR} /ether saddr 02:03/ {b=NR} /ip saddr 192.168.1.4 / {c=NR} /ip daddr @reserved/ {r=NR} /ip daddr @direct / {e=NR} /ip daddr @direct_dns/ {f=NR} /ip daddr @proxy / {g=NR} /ip daddr @proxy_dns/ {h=NR} /ip daddr @cn / {i=NR} /goto forward_gw/ {j=NR} END {exit !(a && b && c && a<b && b<r && c<r && r<e && e<f && f<g && g<h && h<i && i<j)}' "$d/out"
grep -Fq '100.64.0.0/10' "$d/out"
grep -Fq 'meta mark != 0' "$d/out"
grep -Fq 'ip saddr != 192.168.1.0/24' "$d/out"
grep -Fq 'ct direction reply' "$d/out"
grep -Fq '8.8.8.8' "$d/out"
echo 'OK: policy order and bypasses'
