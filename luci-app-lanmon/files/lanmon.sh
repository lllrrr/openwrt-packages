#!/bin/sh
# lanmon - 局域网每主机实时流量采样
#
# 数据源：
#   - 每客户端：nft counter（插在 fw4 forward 的 flow-offload 之前，gen PPE 开也能统计）
#              口径 = LAN ↔ 非 LAN（排除 pppoe-iptvwan 专网）
#   - 接口总量：/proc/net/dev 的 pppoe-wan（100% 准确，含路由器自身流量）
#
# 注意：开 Hardware Offload 时，counter 只能统计"经过 netfilter"的那部分；
#       路由器自身的流量（tailscale/NTP/DDNS）不经过 forward，不体现在每客户端里，
#       所以顶部的「总下行/总上行」用接口级数值（准确），客户端列表只用来看趋势。
LAN="${LAN_PREFIX:-192.168.199.}"
DIR=/var/run/lanmon
mkdir -p "$DIR"
NOW=$(date +%s)
GW="$(ip -4 addr show br-lan 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1)"

COUNTER_SCRIPT=/root/iptv/lanmon-counter.sh
NFTC=/tmp/lanmon-nft.tsv
CONNTS=/tmp/lanmon-conns.tsv

# ---- 每 15 轮（30 秒）维护一次 counter 规则（幂等） ----
STEP=$(cat "$DIR/step" 2>/dev/null || echo 0)
STEP=$(( (STEP + 1) % 15 ))
echo "$STEP" > "$DIR/step"
if [ "$STEP" -eq 1 ] && [ -x "$COUNTER_SCRIPT" ]; then
	"$COUNTER_SCRIPT" >/dev/null 2>&1
fi

# ---- 接口级总量（准确）----
IF_RX=$(awk '/pppoe-wan:/{print $2}' /proc/net/dev 2>/dev/null)
IF_TX=$(awk '/pppoe-wan:/{print $10}' /proc/net/dev 2>/dev/null)
prev_if=""
[ -f "$DIR/if-prev" ] && prev_if=$(cat "$DIR/if-prev")
echo "$NOW $IF_RX $IF_TX" > "$DIR/if-prev"

# ---- 读 nft counter ----
: > "$NFTC"
if command -v nft >/dev/null 2>&1; then
	nft list chain inet fw4 forward 2>/dev/null | grep 'lanmon-' | \
		sed -n 's/.*bytes \([0-9][0-9]*\) comment "lanmon-\([0-9.]*\)-\(up\|down\)".*/\2	\3	\1/p' > "$NFTC"
fi
NFTC_LINES=$(wc -l < "$NFTC" 2>/dev/null || echo 0)

# ---- 连接数（仅参考）----
: > "$CONNTS"
if [ "$NFTC_LINES" -gt 0 ]; then
	awk -v lan="$LAN" '
	{
		s = ""; d = ""
		for (i = 1; i <= NF; i++) {
			if ($i ~ /^src=/ && s == "") s = substr($i, 5)
			if ($i ~ /^dst=/ && d == "") d = substr($i, 5)
		}
		if (substr(s, 1, length(lan)) == lan) c[s]++
		else if (substr(d, 1, length(lan)) == lan) c[d]++
	}
	END { for (h in c) print h "\t" c[h] }' /proc/net/nf_conntrack > "$CONNTS" 2>/dev/null
fi

# ---- 主计算 ----
awk -v lan="$LAN" -v gw="$GW" -v now="$NOW" -v dir="$DIR" -v connfile="$CONNTS" \
    -v ifrx="$IF_RX" -v iftx="$IF_TX" -v previf="$prev_if" '
BEGIN {
	accu = 0; accd = 0
	while ((getline l < (dir "/acc")) > 0) {
		split(l, a, / +/); accu = a[1] + 0; accd = a[2] + 0
	}
	while ((getline l < (dir "/last")) > 0) {
		split(l, a, / +/)
		LRU[a[1]] = a[2] + 0; LRD[a[1]] = a[3] + 0; LZ[a[1]] = a[4] + 0
	}
	while ((getline l < (dir "/counter-prev")) > 0) {
		split(l, a, / +/)
		pts[a[1]] = a[2] + 0; pup[a[1]] = a[3] + 0; pdn[a[1]] = a[4] + 0
	}
	while ((getline l < connfile) > 0) {
		split(l, a, "\t")
		if (a[1] != "") conns[a[1]] = a[2] + 0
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
	# 接口级速率
	if_rate_up = 0; if_rate_dn = 0
	if (previf != "") {
		split(previf, p, / +/)
		dt = now - p[1]
		if (dt > 0) {
			d = ifrx - p[2]; if (d < 0) d = 0; if_rate_dn = d / dt
			d = iftx - p[3]; if (d < 0) d = 0; if_rate_up = d / dt
		}
	}
}

{
	ip = $1; d = $2; b = $3 + 0
	if (ip == "" || ip == gw) next
	if (d == "up") CU[ip] += b
	else             CD[ip] += b
	seen[ip] = 1
}

END {
	n = 0
	for (ip in seen) list[++n] = ip

	cur = dir "/counter-cur.tmp"
	printf "" > cur
	for (i = 1; i <= n; i++) {
		ip = list[i]
		printf "%s %d %d %d\n", ip, now, CU[ip], CD[ip] >> cur
	}
	close(cur)
	system("mv -f " cur " " dir "/counter-prev")

	for (i = 1; i <= n; i++) {
		h = list[i]
		dt = now - pts[h]
		if (dt <= 0) dt = 2
		du = CU[h] - pup[h]; if (du < 0) du = 0
		dd = CD[h] - pdn[h]; if (dd < 0) dd = 0

		if (du == 0 && dd == 0 && LZ[h] < 3) {
			RU[h] = LRU[h]; RD[h] = LRD[h]; LZ[h]++
		} else {
			RU[h] = du / dt; RD[h] = dd / dt
			LZ[h] = 0
			accu += du; accd += dd
		}
		tot_up += RU[h]; tot_dn += RD[h]
		SC[h] = RD[h] + RU[h]
	}

	last = dir "/last.tmp"
	printf "" > last
	for (i = 1; i <= n; i++) {
		h = list[i]
		printf "%s %.0f %.0f %d\n", h, RU[h], RD[h], LZ[h] >> last
	}
	close(last)
	system("mv -f " last " " dir "/last")

	acc = dir "/acc.tmp"
	printf "%.0f %.0f\n", accu, accd > acc
	close(acc)
	system("mv -f " acc " " dir "/acc")

	for (i = 2; i <= n; i++) {
		v = list[i]; j = i - 1
		while (j >= 1 && SC[list[j]] < SC[v]) { list[j + 1] = list[j]; j-- }
		list[j + 1] = v
	}

	# 顶部用接口级（准确）；hosts 用 counter（参考）
	printf "{\"time\":%d,\"total_up\":%.0f,\"total_down\":%.0f,\"if_up\":%.0f,\"if_down\":%.0f,\"cum_up\":%.0f,\"cum_down\":%.0f,\"hosts\":[", \
	       now, tot_up, tot_dn, if_rate_up, if_rate_dn, accu, accd
	for (i = 1; i <= n; i++) {
		h = list[i]
		if (RU[h] == 0 && RD[h] == 0 && !(h in conns)) continue
		if (printed++) printf ","
		printf "{\"ip\":\"%s\",\"mac\":\"%s\",\"host\":\"%s\",\"up\":%.0f,\"down\":%.0f,\"conns\":%d}", \
		       h, (h in mac ? mac[h] : ""), (h in host ? host[h] : ""), RU[h], RD[h], conns[h] + 0
	}
	printf "]}\n"
}' "$NFTC" > "$DIR/state.json.tmp" 2>/dev/null

mv -f "$DIR/state.json.tmp" "$DIR/state.json"

cp -f "$DIR/state.json" /www/lanmon.json.tmp 2>/dev/null && \
	mv -f /www/lanmon.json.tmp /www/lanmon.json 2>/dev/null && \
	chmod 644 /www/lanmon.json 2>/dev/null