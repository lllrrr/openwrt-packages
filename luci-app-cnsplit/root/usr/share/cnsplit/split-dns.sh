# Gateway queries always bypass this listener. LAN queries for other DNS servers
# are never intercepted. The primary resolver keeps its WAN/local/VPN settings.
render_domains() {
    awk '
        FILENAME==ARGV[1] || FILENAME==ARGV[2] { if(!direct[$0]++) print "server=/" $0 "/#"; next }
        FILENAME==ARGV[3] { proxy[$0]=1; next }
        {
            s=$0
            do { if (s in proxy || s in direct) next } while (sub(/^[^.]+\./,"",s))
            print "server=/" $0 "/#"
        }
    ' "$d/keep.dom" "$d/direct.dom" "$d/proxy.dom" "$1"
}

render_upstreams() {
    local public="$lib/tlds.txt"
    [ "$unknown" = proxy ] || public="$lib/foreign.txt"
    awk -v gw="$gw" '
        FILENAME==ARGV[1] { keep[$0]=1; next }
        FILENAME==ARGV[4] && /^(cn|top|wang|xn--55qx5d|xn--fiqs8s|xn--io0a7i)$/ { next }
        FILENAME==ARGV[2] { direct[$0]=1; next }
        /^#/ || !NF { next }
        {
            s=$0
            do {
                if(s in keep || (s in direct && (s==$0 || FILENAME==ARGV[4]))) next
            } while (sub(/^[^.]+\./,"",s))
            if(!sent[$0]++) print "server=/" $0 "/" gw
        }
    ' "$d/keep.dom" "$d/direct.dom" "$d/proxy.dom" "$public"
}

route_dns() {
    cat <<EOF
table inet cnsplit_dns {
    chain inbound {
        type nat hook prerouting priority -101; policy accept;
        iifname != "$dev" return
        ether saddr $mac return
        ip saddr $gw return
        ip saddr $subnet ip daddr $lanip meta l4proto { udp, tcp } th dport 53 counter redirect to :10553
EOF
    [ -z "$1" ] || echo "        ip6 daddr { $1 } meta l4proto { udp, tcp } th dport 53 counter redirect to :10553"
    cat <<EOF
    }
    chain guard {
        type filter hook input priority -5; policy accept;
        iifname "$dev" meta l4proto { udp, tcp } th dport 10553 ct original proto-dst != 53 drop
    }
}
EOF
}

load_domains() {
    local file
    for file in "$saved/domains.gz" "$lib/domains.gz"; do
        [ -s "$file" ] || continue
        if gzip -dc "$file" > "$d/unpacked" && awk -f "$lib/domains.awk" "$d/unpacked" > "$d/domains.tmp"; then
            rm -f "$d/unpacked"
            mv "$d/domains.tmp" "$d/domains" || return 1
            wc -l < "$d/domains" > "$d/count"
            return 0
        fi
    done
    return 1
}

fetch_domains() {
    local url
    case "$(get mirror)" in
        cdn) url=https://cdn.jsdelivr.net/gh/felixonmars/dnsmasq-china-list@master/accelerated-domains.china.conf ;;
        *) url=https://raw.githubusercontent.com/felixonmars/dnsmasq-china-list/master/accelerated-domains.china.conf ;;
    esac
    message domain_update '正在下载国内域名库…'
    if (ulimit -f 16384; uclient-fetch -q -T 60 -O "$d/domain.raw" "$url") &&
       awk -v source=1 -f "$lib/domains.awk" "$d/domain.raw" > "$d/domain.next" &&
       [ "$(wc -l < "$d/domain.next")" -ge "$(( $(cat "$d/count" || echo 0) * 8 / 10 ))" ]; then
        mv "$d/domain.next" "$d/domain.ready"
    else
        message domain_update '域名更新失败或规则不完整，保留原库。'
    fi
    rm -f "$d/domain.raw" "$d/domain.next"
}

install_domains() {
    if cmp -s "$d/domain.ready" "$d/domains"; then
        message domain_update "$(date '+%F %R')  国内域名已是当前版本"
    elif mkdir -p "$saved" && gzip -c "$d/domain.ready" > "$saved/domains.new" &&
         mv "$saved/domains.new" "$saved/domains.gz" && mv "$d/domain.ready" "$d/domains"; then
        wc -l < "$d/domains" > "$d/count"
        message domain_update "$(date '+%F %R')  国内域名更新成功"
        split_stop
    else
        message domain_update '域名库保存失败，请检查剩余空间。'
    fi
    rm -f "$d/domain.ready" "$saved/domains.new"
}

split_alive() {
    [ -s "$d/resolver.pid" ] || return 1
    read -r resolver < "$d/resolver.pid"
    case "$resolver" in ''|*[!0-9]*) return 1;; esac
    [ -r "/proc/$resolver/cmdline" ] && tr '\000' '\n' < "/proc/$resolver/cmdline" | grep -Fxq -e "--conf-file=$d/resolver.conf"
}

split_stop() {
    if [ -e "$d/dnsowner" ]; then
        nft delete table inet cnsplit_dns 2>/dev/null
        rm -f "$d/dnsowner"
    fi
    if split_alive; then kill "$resolver" 2>/dev/null; wait "$resolver" 2>/dev/null; fi
    rm -f "$d/resolver.pid"
    dns_mode=''; failures=0; bound=''
}

check_upstream() {
    local host
    for host in www.cloudflare.com www.youtube.com; do
        nslookup -type=A -timeout=3 -retry=1 "$host" "$gw" 2>/dev/null | awk '
            /^Name:/ {answer=1}
            answer && /^Address[^:]*: / && $NF ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && $NF !~ /^(0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.)/ {ok=1}
            END {exit !ok}' && return 0
    done
    return 1
}

split_start() {
    local suffix
    [ -s "$d/domains" ] || load_domains || return 1
    nft list table inet cnsplit_dns >/dev/null 2>&1 && return 1
    suffix=$(uci -q get 'dhcp.@dnsmasq[0].domain' | tr A-Z a-z)
    {
        printf '%s\n' lan local localhost arpa ts.net zerotier.com tailscale.com tailscale.net home internal
        echo "$suffix" | grep -E '^[a-z0-9][a-z0-9.-]*$'
        cat "$d/preserve.dom"
    } > "$d/keep.dom"
    render_upstreams > "$d/gateway.servers" || return 1
    # dnsmasq re-reads only this file after dropping privileges on SIGHUP.
    chmod 711 "$d" || return 1
    : > "$d/current.servers"
    chmod 644 "$d/current.servers" || return 1
    {
        printf '%s\n' 'port=10553' 'no-hosts' 'no-resolv' 'cache-size=0' 'bind-dynamic' "interface=$dev" 'except-interface=lo' 'server=127.0.0.1#53' "servers-file=$d/current.servers" 'pid-file=' 'address=/health.cnsplit.invalid/127.0.0.1'
        cat "$d/dns.conf"
        render_domains "$d/domains"
    } > "$d/resolver.conf" || return 1
    dnsmasq --test --conf-file="$d/resolver.conf" >/dev/null 2>&1 || return 1
    route_dns "$v6" > "$d/redirect.nft"
    nft -c -f "$d/redirect.nft" || return 1
    dnsmasq --keep-in-foreground --conf-file="$d/resolver.conf" &
    resolver=$!
    echo "$resolver" > "$d/resolver.pid"
    local attempt=0
    while [ "$attempt" -lt 10 ]; do
        sleep 1
        split_alive || return 1
        if nslookup -type=A -timeout=2 -retry=1 health.cnsplit.invalid "$lanip:10553" 2>/dev/null | grep -q '127.0.0.1'; then
            bound="$lanip $v6"
            return 0
        fi
        attempt=$((attempt+1))
    done
    return 1
}

split_reconcile() {
    local v6 target note
    [ "$dns_split" = 1 ] || { message dns_state 'DNS 分流已关闭，使用原有解析。'; return 0; }
    v6=$(ip -6 -o addr show dev "$dev" | awk '$3=="inet6" && !/tentative|deprecated/ {split($4,a,"/"); if(a[1] ~ /^[0-9a-f:]+$/) printf "%s%s", n++?", ":"",a[1]}')
    if ! split_alive || [ "$bound" != "$lanip $v6" ] || ! nft list chain inet cnsplit_dns inbound >/dev/null 2>&1; then
        split_stop
        if ! split_start; then
            split_stop
            message dns_state 'DNS 分流启动失败，保留原 DNS。请检查 10553 端口、dnsmasq 和 nft 支持。'
            return 1
        fi
    fi
    if check_upstream; then
        failures=0; target=split
        note="DNS 分流中 · 国内 → 主路由 · 国外 → $gw:53"
    else
        failures=$((failures+1))
        if [ "$dns_mode" = split ] && [ "$failures" -lt 2 ]; then
            message dns_state '旁路由 DNS 首次探测失败，等待复查。'; return 0
        fi
        target=local; note='旁路由 DNS 无应答，已回退主路由解析；IPv4 分流独立运行。'
    fi
    if [ "$target" != "$dns_mode" ]; then
        if [ "$target" = split ]; then cp "$d/gateway.servers" "$d/switch" || return 1
        else : > "$d/switch"; fi
        chmod 644 "$d/switch" && mv "$d/switch" "$d/current.servers" && kill -HUP "$resolver" || return 1
        dns_mode=$target
    fi
    if [ ! -f "$d/dnsowner" ]; then
        if ! nft -f "$d/redirect.nft"; then split_stop; message dns_state 'DNS 规则加载失败，保留原 DNS。'; return 1; fi
        touch "$d/dnsowner"
    fi
    message dns_state "$note"
}
