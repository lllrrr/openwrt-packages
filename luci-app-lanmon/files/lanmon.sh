#!/bin/sh
# lanmon - 局域网每主机实时流量采样
#
# 统计口径：
#   只统计「一端在局域网、另一端不在局域网」的流 —— 即真正的互联网上/下行。
#   - 局域网内部互转（含网关给 LAN 转发，例如 msd_lite 推 IPTV）不计入，避免一条流被算两次
#   - 网关自身的流量也自然不在列表里（它的流两端都不是 LAN）
#
# 抗抖动：
#   硬件卸载后，驱动的 conntrack 统计是批量回写的，偶尔会出现「这一轮计数完全没变」。
#   此时沿用上一次的速率（最多 3 轮 = 6 秒），避免页面每几秒闪一下 0。
#
# 输出：/var/run/lanmon/state.json + /www/lanmon.json（均原子替换）
LAN="${LAN_PREFIX:-192.168.199.}"
DIR=/var/run/lanmon
mkdir -p "$DIR"
NOW=$(date +%s)
# 网关自身地址：它转发的流量不算“客户端”流量，避免上下行对称、总量翻倍
GW="$(ip -4 addr show br-lan 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1)"

awk -v lan="$LAN" -v gw="$GW" -v now="$NOW" -v dir="$DIR" '
function islan(ip) { return substr(ip, 1, length(lan)) == lan }

BEGIN {
	accu = 0; accd = 0
	while ((getline l < (dir "/acc")) > 0) {
		split(l, a, / +/); accu = a[1] + 0; accd = a[2] + 0
	}
	# 上一轮的平滑状态：ip lru lrd zeros
	while ((getline l < (dir "/last")) > 0) {
		split(l, a, / +/)
		LRU[a[1]] = a[2] + 0; LRD[a[1]] = a[3] + 0; LZ[a[1]] = a[4] + 0
	}
	while ((getline l < "/proc/net/arp") > 0) {
		n = split(l, f, / +/)
		if (f[1] ~ /^[0-9]+\./) mac[f[1]] = f[4]
	}
	while ((getline l < "/tmp/dhcp.leases") > 0) {
		n = split(l, f, / +/)
		if (n >= 4 && f[3] ~ /^[0-9]+\./) {
			if (f[4] != "*") host[f[3]] = f[4]
			if (!(f[3] in mac)) mac[f[3]] = f[2]
		}
	}
	while ((getline l < (dir "/prev")) > 0) {
		split(l, f, / +/)
		pts[f[2]] = f[1] + 0; pu[f[2]] = f[3] + 0
		pd[f[2]] = f[4] + 0;  pc[f[2]] = f[5] + 0
	}
}

/^ipv[46]/ {
	t = 0
	for (i = 1; i <= NF; i++) {
		if ($i ~ /^src=/)        s[++t] = substr($i, 5)
		else if ($i ~ /^dst=/)   d[t]   = substr($i, 5)
		else if ($i ~ /^bytes=/) b[t]   = substr($i, 7) + 0
	}
	# 一条 conntrack 行 = 一个连接的两条 tuple：
	#   tuple1 = 原始方向（局域网客户端发起时，src 就是该客户端）
	#   tuple2 = 应答方向（NAT 之后 dst 是 WAN 地址，所以不能按 tuple 判 LAN）
	# 因此必须按「连接」归属：上行取 tuple1，下行取 tuple2，都算给同一个客户端。
	if (t < 2 || b[1] == "" || b[2] == "") next

	ls1 = islan(s[1]); ld1 = islan(d[1])

	if (ls1 && !ld1) {
		# 客户端 → 互联网（NAT 出站）
		if (s[1] != gw) { up[s[1]] += b[1]; dn[s[1]] += b[2]; cnt[s[1]]++ }
	} else if (!ls1 && ld1) {
		# 互联网 → 客户端（端口映射/回连）
		if (d[1] != gw) { up[d[1]] += b[2]; dn[d[1]] += b[1]; cnt[d[1]]++ }
	} else if (ls1 && ld1) {
		# 局域网内部：
		#   网关 ←→ 客户端（例如 msd_lite 给机顶盒推流）→ 只记在客户端名下
		#   客户端 ←→ 客户端 → 各自记自己那一份
		if (s[1] == gw && d[1] != gw) {
			dn[d[1]] += b[1]; up[d[1]] += b[2]; cnt[d[1]]++
		} else if (d[1] == gw && s[1] != gw) {
			up[s[1]] += b[1]; dn[s[1]] += b[2]; cnt[s[1]]++
		} else if (s[1] != gw && d[1] != gw) {
			up[s[1]] += b[1]; dn[s[1]] += b[2]; cnt[s[1]]++
			dn[d[1]] += b[1]; up[d[1]] += b[2]; cnt[d[1]]++
		}
	}
	# 两端都不是局域网（组播、网关自身连接）→ 不计
}

END {
	cur = dir "/cur.tmp"
	printf "" > cur
	for (h in up) printf "%d %s %d %d %d\n", now, h, up[h], dn[h] + 0, cnt[h] + 0 >> cur
	for (h in dn) if (!(h in up)) printf "%d %s 0 %d %d\n", now, h, dn[h], cnt[h] + 0 >> cur
	close(cur)
	system("mv -f " cur " " dir "/cur && cp -f " dir "/cur " dir "/prev")

	n = 0
	for (h in up) list[++n] = h
	for (h in dn) if (!(h in up)) list[++n] = h

	last = dir "/last.tmp"
	printf "" > last

	for (i = 1; i <= n; i++) {
		h = list[i]
		dt = now - pts[h]
		if (dt <= 0) dt = 2
		du = up[h] - pu[h]; if (du < 0) du = 0
		dd = dn[h] - pd[h]; if (dd < 0) dd = 0

		if (du == 0 && dd == 0 && LZ[h] < 3) {
			# 计数未回写：沿用上一次速率，最多 3 轮
			RU[h] = LRU[h]; RD[h] = LRD[h]; LZ[h]++
		} else {
			RU[h] = du / dt; RD[h] = dd / dt
			LZ[h] = 0
			accu += du; accd += dd
		}
		RC[h] = cnt[h] + 0
		tot_up += RU[h]; tot_dn += RD[h]
		SC[h] = RD[h] + RU[h]
		printf "%s %.0f %.0f %d\n", h, RU[h], RD[h], LZ[h] >> last
	}
	close(last)
	system("mv -f " last " " dir "/last")

	acc = dir "/acc.tmp"
	printf "%.0f %.0f\n", accu, accd > acc
	close(acc)
	system("mv -f " acc " " dir "/acc")

	# 按速率降序
	for (i = 2; i <= n; i++) {
		v = list[i]; j = i - 1
		while (j >= 1 && SC[list[j]] < SC[v]) { list[j + 1] = list[j]; j-- }
		list[j + 1] = v
	}

	printf "{\"time\":%d,\"total_up\":%.0f,\"total_down\":%.0f,\"cum_up\":%.0f,\"cum_down\":%.0f,\"hosts\":[", \
	       now, tot_up, tot_dn, accu, accd
	for (i = 1; i <= n; i++) {
		h = list[i]
		if (RU[h] == 0 && RD[h] == 0 && RC[h] == 0) continue
		if (printed++) printf ","
		printf "{\"ip\":\"%s\",\"mac\":\"%s\",\"host\":\"%s\",\"up\":%.0f,\"down\":%.0f,\"conns\":%d}", \
		       h, (h in mac ? mac[h] : ""), (h in host ? host[h] : ""), RU[h], RD[h], RC[h]
	}
	printf "]}\n"
}' /proc/net/nf_conntrack > "$DIR/state.json.tmp" 2>/dev/null

mv -f "$DIR/state.json.tmp" "$DIR/state.json"

# 页面兜底通道：原子替换，避免浏览器读到半个 JSON
cp -f "$DIR/state.json" /www/lanmon.json.tmp 2>/dev/null && \
	mv -f /www/lanmon.json.tmp /www/lanmon.json 2>/dev/null && \
	chmod 644 /www/lanmon.json 2>/dev/null
