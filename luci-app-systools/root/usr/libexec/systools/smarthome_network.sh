#!/bin/sh
# 智能家居网络设置脚本
# 管理常用端口、mDNS、UPnP 等
#
# 安全默认：端口放行只针对 LAN（局域网）。要暴露到公网必须同时给出
# 来源 IP 白名单，否则一律拒绝 —— 一键把 8123/1883/1880 挂到公网，
# 等于把没认证的服务直接交出去。

. /usr/libexec/systools/systools-common.sh

COMMON_PORTS="8123|Home Assistant|tcp
1883|MQTT|tcp
8883|MQTT SSL|tcp
8080|Zigbee2MQTT|tcp
1880|Node-RED|tcp
6052|ESPHome|tcp"

firewall_rule_indices() {
    uci show firewall 2>/dev/null | sed -n 's/^firewall\.@rule\[\([0-9][0-9]*\)\]=rule$/\1/p'
}

check_port_open() {
    local port="$1"
    local proto="${2:-tcp}"

    local idx rn rd rp
    for idx in $(firewall_rule_indices); do
        rn=$(uci -q get "firewall.@rule[$idx].name")
        case "$rn" in
            smarthome_*) ;;
            *) continue ;;
        esac
        rd=$(uci -q get "firewall.@rule[$idx].dest_port")
        rp=$(uci -q get "firewall.@rule[$idx].proto")
        if [ "$rd" = "$port" ] && [ "$rp" = "$proto" ]; then
            echo "open"
            return 0
        fi
    done

    echo "closed"
    return 1
}

# 用 printf 而不是 echo：echo 的换行会被 tr -c 变成下划线，
# 规则名变成 smarthome_Home_Assistant__8123_tcp_lan 这种带双下划线的怪样子。
sanitize_name() {
    printf '%s' "$1" | tr -c 'A-Za-z0-9_.-' '_'
}

# open_port <port> [proto] [name] [src] [src_ip]
open_port() {
    local port="$1"
    local proto="${2:-tcp}"
    local name="${3:-port-$port}"
    local src="${4:-lan}"
    local src_ip="$5"

    if ! is_valid_port "$port"; then
        log_error "Invalid port number: $port"
        return 1
    fi
    case "$proto" in
        tcp|udp|tcpudp) ;;
        *) log_error "Invalid proto: $proto"; return 1 ;;
    esac
    case "$src" in
        lan|wan) ;;
        *) log_error "Invalid src: $src (lan|wan)"; return 1 ;;
    esac

    if [ "$src" = "wan" ] && [ -z "$src_ip" ]; then
        log_error "放行到 WAN 必须指定来源 IP 白名单（src_ip）"
        return 1
    fi
    if [ -n "$src_ip" ] && ! is_valid_ip "$src_ip"; then
        log_error "Invalid src_ip: $src_ip"
        return 1
    fi

    local rule_name
    rule_name="smarthome_$(sanitize_name "$name")_${port}_${proto}_${src}"

    local idx existing
    for idx in $(firewall_rule_indices); do
        existing=$(uci -q get "firewall.@rule[$idx].name")
        if [ "$existing" = "$rule_name" ]; then
            echo "Port already open"
            return 0
        fi
    done

    uci add firewall rule >/dev/null 2>&1
    uci set "firewall.@rule[-1].name=$rule_name"
    uci set "firewall.@rule[-1].src=$src"
    uci set "firewall.@rule[-1].proto=$proto"
    uci set "firewall.@rule[-1].dest_port=$port"
    uci set "firewall.@rule[-1].target=ACCEPT"
    if [ -n "$src_ip" ]; then
        uci set "firewall.@rule[-1].src_ip=$src_ip"
    fi
    uci commit firewall

    service_reload firewall

    echo "Port $port opened ($src)"
    return 0
}

close_port() {
    local port="$1"
    local proto="${2:-tcp}"

    if ! is_valid_port "$port"; then
        log_error "Invalid port number: $port"
        return 1
    fi

    # 倒序删除，低索引不会因删除而位移
    local deleted=0 idx rn rp rd
    for idx in $(firewall_rule_indices | sort -rn); do
        rn=$(uci -q get "firewall.@rule[$idx].name")
        case "$rn" in
            smarthome_*) ;;
            *) continue ;;
        esac
        rp=$(uci -q get "firewall.@rule[$idx].proto")
        rd=$(uci -q get "firewall.@rule[$idx].dest_port")
        if [ "$rd" = "$port" ] && [ "$rp" = "$proto" ]; then
            uci delete "firewall.@rule[$idx]"
            deleted=$((deleted + 1))
        fi
    done

    if [ "$deleted" -gt 0 ]; then
        uci commit firewall
        service_reload firewall
        echo "Port $port closed ($deleted rules removed)"
        return 0
    fi

    echo "Port rule not found"
    return 1
}

list_ports() {
    while IFS='|' read -r port name proto; do
        [ -n "$port" ] || continue
        local status
        status=$(check_port_open "$port" "$proto")
        echo "$port|$name|$proto|$status"
    done <<EOF
$COMMON_PORTS
EOF
}

check_mdns() {
    if service_exists umdns && /etc/init.d/umdns running 2>/dev/null; then
        echo "running"
        echo "service=umdns"
        return 0
    fi
    if service_exists avahi-daemon && /etc/init.d/avahi-daemon running 2>/dev/null; then
        echo "running"
        echo "service=avahi-daemon"
        return 0
    fi
    echo "stopped"
    echo "service=none"
    return 1
}

enable_mdns() {
    if service_exists umdns; then
        /etc/init.d/umdns enable 2>/dev/null
        /etc/init.d/umdns start 2>/dev/null
        echo "mDNS enabled (umdns)"
        return 0
    fi
    if service_exists avahi-daemon; then
        /etc/init.d/avahi-daemon enable 2>/dev/null
        /etc/init.d/avahi-daemon start 2>/dev/null
        echo "mDNS enabled (avahi-daemon)"
        return 0
    fi
    log_error "No mDNS service found"
    return 1
}

# 禁用时不看当前是否 running：已经停掉但设了开机自启的，重启后还会起来
disable_mdns() {
    local found=0
    if service_exists umdns; then
        /etc/init.d/umdns stop 2>/dev/null
        /etc/init.d/umdns disable 2>/dev/null
        found=1
    fi
    if service_exists avahi-daemon; then
        /etc/init.d/avahi-daemon stop 2>/dev/null
        /etc/init.d/avahi-daemon disable 2>/dev/null
        found=1
    fi
    if [ "$found" = "1" ]; then
        echo "mDNS disabled"
    else
        echo "No mDNS service installed"
    fi
    return 0
}

check_upnp() {
    if service_exists miniupnpd && /etc/init.d/miniupnpd running 2>/dev/null; then
        echo "running"
        echo "service=miniupnpd"
        return 0
    fi
    echo "stopped"
    echo "service=none"
    return 1
}

enable_upnp() {
    if ! service_exists miniupnpd; then
        log_error "miniupnpd not found"
        return 1
    fi
    /etc/init.d/miniupnpd enable 2>/dev/null
    /etc/init.d/miniupnpd start 2>/dev/null
    echo "UPnP enabled"
    return 0
}

disable_upnp() {
    if service_exists miniupnpd; then
        /etc/init.d/miniupnpd stop 2>/dev/null
        /etc/init.d/miniupnpd disable 2>/dev/null
        echo "UPnP disabled"
    else
        echo "miniupnpd not installed"
    fi
    return 0
}

case "$1" in
    ports_list)   list_ports ;;
    port_open)    open_port "$2" "$3" "$4" "$5" "$6" ;;
    port_close)   close_port "$2" "$3" ;;
    mdns_status)  check_mdns ;;
    mdns_enable)  enable_mdns ;;
    mdns_disable) disable_mdns ;;
    upnp_status)  check_upnp ;;
    upnp_enable)  enable_upnp ;;
    upnp_disable) disable_upnp ;;
    *)
        echo "Usage: $0 {ports_list|port_open <port> [proto] [name] [lan|wan] [src_ip]|port_close <port> [proto]|mdns_status|mdns_enable|mdns_disable|upnp_status|upnp_enable|upnp_disable}"
        exit 1
        ;;
esac
