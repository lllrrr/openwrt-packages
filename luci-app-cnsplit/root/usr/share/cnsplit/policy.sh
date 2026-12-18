#!/bin/sh
elements() {
    awk 'NR==1 {printf "elements = { "} {printf "%s%s", NR==1?"":", ",$0} END {if(NR) print " };"}' "$1"
}

policy() {
    cat <<EOF
table ip cnsplit {
    set reserved {
        type ipv4_addr; flags interval; auto-merge;
        elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4, $subnet }
    }
    set direct { type ipv4_addr; flags interval; auto-merge; $(elements "$d/direct") }
    set proxy { type ipv4_addr; flags interval; auto-merge; $(elements "$d/proxy") }
    set cn { type ipv4_addr; flags interval; auto-merge; $(elements "$d/cn") }
    set direct_dns { type ipv4_addr; flags timeout; timeout 6h; size 65536; }
    set proxy_dns { type ipv4_addr; flags timeout; timeout 6h; size 65536; }
    chain forward_gw {
        counter meta mark set 0x40000000
    }
    chain classify {
        type filter hook prerouting priority -90; policy accept;
        iifname != "$dev" return
        ether saddr $mac counter return
        ip saddr $gw return
        ip saddr != $subnet return
        meta mark != 0 return
        ct direction reply return
        ct status dnat return
        ip daddr @reserved return
        ip daddr @direct counter return
        ip daddr @direct_dns counter return
        ip daddr @proxy counter goto forward_gw
        ip daddr @proxy_dns counter goto forward_gw
        ip daddr @cn counter return
        goto forward_gw
    }
    chain no_redirect {
        type filter hook output priority 0; policy accept;
        oifname "$dev" ip daddr $subnet icmp type redirect counter drop
    }
}
EOF
}
