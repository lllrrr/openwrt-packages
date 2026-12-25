#!/bin/sh
# 单 peer 增量下发：wg set / remove + 路由维护
# 成功输出 ok；失败输出 fail: <原因> 并以非 0 退出，由调用方回退 ifup
set -u

spec="${1:-}"
[ -n "$spec" ] && [ -r "$spec" ] || { echo "fail: spec"; exit 1; }

dev=''
op='set'
pub=''
psk=''
ka=''
allowed=''
route_add=''
route_del=''

while read -r key val; do
	[ -n "$key" ] || continue
	case "$key" in
		dev) dev="$val" ;;
		op) op="$val" ;;
		pub) pub="$val" ;;
		psk) psk="$val" ;;
		keepalive) ka="$val" ;;
		allowed) allowed="$val" ;;
		route_add) route_add="$val" ;;
		route_del) route_del="$val" ;;
	esac
done < "$spec"

[ -n "$dev" ] && [ -n "$pub" ] || { echo "fail: spec incomplete"; exit 1; }
[ -e "/sys/class/net/$dev" ] || { echo "fail: no device $dev"; exit 1; }

# 与页面 RPC、到期守护进程串行化，避免并发覆盖 peer 列表
i=0
while ! mkdir /var/lock/wgmanager.lock 2>/dev/null; do
	i=$((i + 1))
	[ "$i" -ge 5 ] && { echo "fail: lock busy"; exit 1; }
	sleep 1
done
trap 'rmdir /var/lock/wgmanager.lock 2>/dev/null' EXIT INT TERM

if [ "$op" = "remove" ]; then
	wg set "$dev" peer "$pub" remove || { echo "fail: wg set remove"; exit 1; }
else
	set -- wg set "$dev" peer "$pub" allowed-ips "$allowed"
	[ -n "$psk" ] && set -- "$@" preshared-key "$psk"
	[ -n "$ka" ] && set -- "$@" persistent-keepalive "$ka"
	"$@" || { echo "fail: wg set"; exit 1; }
fi

for c in $route_del; do
	case "$c" in
		*:*) ip -6 route del "$c" dev "$dev" 2>/dev/null ;;
		*) ip route del "$c" dev "$dev" 2>/dev/null ;;
	esac
done

# 路由失败说明对端子网不可达，交由调用方 ifup 回退，避免"能握手不能通"
for c in $route_add; do
	case "$c" in
		*:*) ip -6 route replace "$c" dev "$dev" || { echo "fail: route add $c"; exit 1; } ;;
		*) ip route replace "$c" dev "$dev" || { echo "fail: route add $c"; exit 1; } ;;
	esac
done

echo ok
