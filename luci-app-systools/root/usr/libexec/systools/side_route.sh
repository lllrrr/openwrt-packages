#!/bin/sh
# 旁路由模式切换脚本
# 自动检测网络环境，一键切换旁路由模式
#
# 设计约束：
# 1. 进入旁路由前只备份一次（pre_side_route.tar.gz）。重复点「启用」时，
#    当前配置已经是旁路由状态，再备份会把旁路由配置当成「原始配置」，
#    之后 disable 恢复回来还是旁路由，人就被困住了。所以已在旁路由模式时直接拒绝。
# 2. 找不到 wan zone 时不能拿一个默认索引去改，可能改到 guest/lan 的 masq。
# 3. network.lan.dns 是 list，必须 add_list。

. /usr/libexec/systools/systools-common.sh

BACKUP_DIR="/etc/systools/backup/side_route"
BACKUP_FILE="$BACKUP_DIR/side_route_$(date +%Y%m%d_%H%M%S).tar.gz"
LATEST_BACKUP="$BACKUP_DIR/side_route_latest.tar.gz"
PRE_BACKUP="$BACKUP_DIR/pre_side_route.tar.gz"
MODE_FILE="/etc/systools/side_route_mode"

mkdir -p "$BACKUP_DIR"

backup_config() {
    local tmpdir
    tmpdir=$(mktemp -d)

    uci export network > "$tmpdir/network.uci" 2>/dev/null
    uci export firewall > "$tmpdir/firewall.uci" 2>/dev/null
    uci export dhcp > "$tmpdir/dhcp.uci" 2>/dev/null

    if [ ! -s "$tmpdir/network.uci" ]; then
        rm -rf "$tmpdir"
        echo "Backup failed: uci export network 输出为空" >&2
        return 1
    fi

    if backup_tar "$BACKUP_FILE" "$tmpdir"; then
        cp "$BACKUP_FILE" "$LATEST_BACKUP"
        rm -rf "$tmpdir"
        echo "Backup saved: $BACKUP_FILE"
        return 0
    fi

    rm -rf "$tmpdir"
    echo "Backup failed" >&2
    return 1
}

restore_config() {
    local backup_file="$1"
    [ -n "$backup_file" ] || backup_file="$LATEST_BACKUP"

    if [ ! -f "$backup_file" ]; then
        echo "No backup found" >&2
        return 1
    fi

    local tmpdir
    tmpdir=$(mktemp -d)
    tar -xzf "$backup_file" -C "$tmpdir" 2>/dev/null || {
        rm -rf "$tmpdir"
        echo "Backup file is broken" >&2
        return 1
    }

    [ -f "$tmpdir/network.uci" ] && uci import network < "$tmpdir/network.uci" 2>/dev/null
    [ -f "$tmpdir/firewall.uci" ] && uci import firewall < "$tmpdir/firewall.uci" 2>/dev/null
    [ -f "$tmpdir/dhcp.uci" ] && uci import dhcp < "$tmpdir/dhcp.uci" 2>/dev/null

    uci commit network
    uci commit firewall
    uci commit dhcp

    rm -rf "$tmpdir"
    rm -f "$MODE_FILE"

    echo "Restored from: $backup_file"
    return 0
}

get_status() {
    local lan_ip gateway dhcp_enabled masq_status ip_forward wan_zone_idx

    lan_ip=$(uci -q get network.lan.ipaddr)
    gateway=$(ip route show default 2>/dev/null | awk '{print $3}' | head -1)

    dhcp_enabled=$(uci -q get dhcp.lan.ignore)
    [ "$dhcp_enabled" = "1" ] && dhcp_enabled="no" || dhcp_enabled="yes"

    masq_status="unknown"
    if wan_zone_idx=$(uci_find_zone "wan"); then
        masq_status=$(uci -q get "firewall.@zone[$wan_zone_idx].masq")
        [ "$masq_status" = "1" ] && masq_status="enabled" || masq_status="disabled"
    fi

    ip_forward=$(cat /proc/sys/net/ipv4/ip_forward 2>/dev/null)
    [ "$ip_forward" = "1" ] && ip_forward="enabled" || ip_forward="disabled"

    local mode="normal"
    [ -f "$MODE_FILE" ] && mode="side_route"

    echo "mode=$mode"
    echo "lan_ip=$lan_ip"
    echo "gateway=$gateway"
    echo "dhcp_enabled=$dhcp_enabled"
    echo "masq_status=$masq_status"
    echo "ip_forward=$ip_forward"
}

detect_network() {
    local lan_ip gateway dns

    lan_ip=$(uci -q get network.lan.ipaddr)
    gateway=$(ip route show default 2>/dev/null | awk '{print $3}' | head -1)

    # dns 是 list：先压成一行再取第一个，避免多行输出让 $1 取到多条
    dns=$(uci -q get network.wan.dns | tr '\n' ' ' | awk '{print $1}')
    [ -n "$dns" ] || dns="$gateway"

    echo "lan_ip=$lan_ip"
    echo "gateway=$gateway"
    echo "dns=$dns"
}

enable_side_route() {
    if [ -f "$MODE_FILE" ]; then
        log_error "已经处于旁路由模式，无需重复启用（如需重来请先恢复普通路由）"
        echo "ALREADY_SIDE_ROUTE"
        return 1
    fi

    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi

    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    local lan_ip gateway dns detect_output
    detect_output=$(detect_network)
    lan_ip=$(echo "$detect_output" | grep "^lan_ip=" | cut -d= -f2)
    gateway=$(echo "$detect_output" | grep "^gateway=" | cut -d= -f2)
    dns=$(echo "$detect_output" | grep "^dns=" | cut -d= -f2)

    if [ -z "$lan_ip" ] || [ -z "$gateway" ]; then
        log_error "Cannot detect network configuration"
        release_lock "network_config"
        return 1
    fi

    # 这份是「进入旁路由之前」的配置，只在这里写一次
    cp "$BACKUP_FILE" "$PRE_BACKUP"

    echo "Detected: LAN IP=$lan_ip, Gateway=$gateway, DNS=$dns"

    # 1. 关闭 WAN
    uci set network.wan.proto='none'
    uci set network.wan.auto='0'

    # 2. 关闭 DHCPv4 / DHCPv6
    uci set dhcp.lan.ignore='1'
    uci set dhcp.lan.dhcpv6='disabled'
    uci set dhcp.lan.ra='disabled'

    # 3. LAN 侧默认网关 / DNS（DNS 是 list）
    uci set network.lan.gateway="$gateway"
    uci -q delete network.lan.dns
    [ -n "$dns" ] && uci add_list network.lan.dns="$dns"

    # 4. 关 WAN 口 masq，避免双重 NAT。找不到 wan zone 就跳过，绝不猜索引。
    local wan_zone_idx
    if wan_zone_idx=$(uci_find_zone "wan"); then
        # 值里不能再套一层引号：uci 会把引号当值的一部分存进去
        uci set "firewall.@zone[$wan_zone_idx].masq=0"
    else
        log_warn "找不到 wan zone，跳过 masq 调整"
    fi

    # 5. 打开转发
    echo 1 > /proc/sys/net/ipv4/ip_forward 2>/dev/null
    uci set firewall.@defaults[0].forward='ACCEPT'

    uci commit network
    uci commit dhcp
    uci commit firewall

    echo "side_route" > "$MODE_FILE"

    service_reload network
    service_reload dnsmasq
    service_reload firewall

    release_lock "network_config"
    echo "Side route mode enabled"
    echo "LAN IP: $lan_ip"
    echo "Gateway: $gateway"
    echo "DHCP: disabled"
    return 0
}

disable_side_route() {
    if [ ! -f "$PRE_BACKUP" ]; then
        log_error "没有进入旁路由前的备份，无法恢复（请手动检查网络配置）"
        echo "NO_PRE_BACKUP"
        return 1
    fi

    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi

    if ! restore_config "$PRE_BACKUP"; then
        release_lock "network_config"
        return 1
    fi

    service_reload network
    service_reload dnsmasq
    service_reload firewall

    # 恢复成功才清掉，失败时留着还能再试
    rm -f "$PRE_BACKUP"

    release_lock "network_config"
    echo "Normal router mode restored"
    return 0
}

case "$1" in
    status)  get_status ;;
    detect)  detect_network ;;
    backup)  backup_config ;;
    restore)
        if restore_config "$2"; then
            service_reload network
            service_reload dnsmasq
            service_reload firewall
        else
            exit 1
        fi
        ;;
    enable)  enable_side_route ;;
    disable) disable_side_route ;;
    *)
        echo "Usage: $0 {status|detect|backup|restore|enable|disable}"
        echo ""
        echo "Commands:"
        echo "  status    Show current mode and status"
        echo "  detect    Detect current network environment"
        echo "  backup    Backup current configuration"
        echo "  restore   Restore from backup"
        echo "  enable    Switch to side route mode"
        echo "  disable   Switch back to normal router mode"
        exit 1
        ;;
esac
