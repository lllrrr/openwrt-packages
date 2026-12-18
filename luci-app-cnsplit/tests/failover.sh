#!/bin/sh
# State-machine regression test; no network, firewall or process changes.
set -eu
cd "$(dirname "$0")/.."
. root/usr/share/cnsplit/split-dns.sh
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
touch "$d/dnsowner"
printf 'server=/com/192.168.1.4\n' > "$d/gateway.servers"
dev=br-lan; gw=192.168.1.4; lanip=192.168.1.1; bound="$lanip "
dns_split=1; dns_mode=''; failures=0; resolver=unused; signals=0
split_alive() { return 0; }
ip() { :; }
nft() { :; }
check_upstream() { [ "$health" = good ]; }
kill() { [ "$1" = -HUP ] && [ "$2" = unused ]; signals=$((signals+1)); }
message() { :; }
health=bad; split_reconcile
test "$dns_mode" = local; test ! -s "$d/current.servers"
health=good; split_reconcile
cmp "$d/gateway.servers" "$d/current.servers"
health=bad; split_reconcile
test "$dns_mode" = split; test "$signals" = 2
split_reconcile
test "$dns_mode" = local; test ! -s "$d/current.servers"
health=good; split_reconcile; split_reconcile
test "$signals" = 4; cmp "$d/gateway.servers" "$d/current.servers"
echo 'OK: startup fallback, debounce, DNS failure, recovery and no redundant reload'
