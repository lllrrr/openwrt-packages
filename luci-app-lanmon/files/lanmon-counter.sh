#!/bin/bash
# /root/iptv/lanmon-counter.sh — 维护 per-IP nft counter 规则
#
# 原理：
#   fw4 的 forward 链里，`flow add @ft`（offload）排在规则前面：
#     chain forward {
#         ip saddr <ip> iifname br-lan oifname != br-lan counter   ← 插在这里（offload 之前）
#         ip daddr <ip> oifname br-lan iifname != br-lan counter
#         meta l4proto { tcp, udp } flow add @ft   ← offload 在后
#         ...
#     }
#   所以 counter 能统计到所有转发流量，包括随后被 NPU 硬件卸载的。
#
# 口径：只统计「跨网段」流量（LAN ↔ 非 LAN），排除局域网内部互传
#   up   = iifname br-lan → oifname 非 br-lan
#   down = iifname 非 br-lan → oifname br-lan
#
# 用法：由 lanmon 定期调用（幂等，已存在的规则不重复加）

DIR=/var/run/lanmon
STATE=$DIR/counter-ips
mkdir -p "$DIR"

collect_ips() {
	{
		awk '{print $3}' /tmp/dhcp.leases 2>/dev/null
		awk '/^192\.168\.199\./ {print $1}' /proc/net/arp 2>/dev/null
		awk '/^ipv4/ {
			for (i = 1; i <= NF; i++) {
				if ($i ~ /^src=192\.168\.199\./) print substr($i, 5)
				if ($i ~ /^dst=192\.168\.199\./) print substr($i, 5)
			}
		}' /proc/net/nf_conntrack 2>/dev/null
	} | grep -E '^192\.168\.199\.[0-9]+$' | sort -u
}

GW=$(ip -4 addr show br-lan 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1)

collect_ips | grep -v "^${GW}$" > "$STATE.new"

# 已有规则（幂等：只加不存在的，避免重复计数）
nft list chain inet fw4 forward 2>/dev/null | \
	grep -oE 'lanmon-192\.168\.199\.[0-9]+-(up|down)' | sort -u > /tmp/lanmon-existing

added=0
while read -r ip; do
	[ -z "$ip" ] && continue
	[ "$ip" = "$GW" ] && continue

	if ! grep -qx "lanmon-$ip-up" /tmp/lanmon-existing; then
		# 上行：br-lan → 互联网出口（排除 IPTV 专网，它不算用户网速）
		nft insert rule inet fw4 forward ip saddr "$ip" \
			iifname "br-lan" oifname != "br-lan" oifname != "pppoe-iptvwan" \
			counter comment "lanmon-$ip-up" 2>/dev/null && added=$((added + 1))
	fi

	if ! grep -qx "lanmon-$ip-down" /tmp/lanmon-existing; then
		# 下行：互联网出口 → br-lan
		nft insert rule inet fw4 forward ip daddr "$ip" \
			iifname != "br-lan" iifname != "pppoe-iptvwan" oifname "br-lan" \
			counter comment "lanmon-$ip-down" 2>/dev/null && added=$((added + 1))
	fi
done < "$STATE.new"

rm -f /tmp/lanmon-existing
mv -f "$STATE.new" "$STATE" 2>/dev/null

# 每 2 分钟校准：删掉已下线设备的规则
if [ $(( $(date +%s) % 120 )) -lt 2 ]; then
	nft -a list chain inet fw4 forward 2>/dev/null | grep 'lanmon-' | while read -r line; do
		ip=$(echo "$line" | grep -oE 'lanmon-192\.168\.199\.[0-9]+-' | head -1 | sed 's/lanmon-//; s/-$//')
		[ -z "$ip" ] && continue
		grep -qx "$ip" "$STATE" || {
			h=$(echo "$line" | grep -oE 'handle [0-9]+' | cut -d' ' -f2)
			[ -n "$h" ] && nft delete rule inet fw4 forward handle "$h" 2>/dev/null
		}
	done
fi

[ "$added" -gt 0 ] && echo "lanmon-counter: added $added rules ($(wc -l < "$STATE") hosts)"
exit 0