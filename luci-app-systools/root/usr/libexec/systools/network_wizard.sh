#!/bin/sh
# 网络向导后端脚本
# 支持 PPPoE、DHCP、静态 IP 三种上网方式
# 支持高级设置：MAC 地址克隆、MTU、DNS 自定义
# 自动备份，失败回滚
#
# 设计约束：
# 1. network.wan.dns 是 UCI list，必须 add_list。用 `uci set` 写空格分隔的字符串，
#    netifd 会把它当成一个 DNS 地址（"1.1.1.1 8.8.8.8"），解析直接失败。
# 2. 高级参数先整体校验、再统一写入。原来边校验边写，校验中途失败会在
#    /tmp/.uci 里留下半套改动，被下一个 commit 顺手带上。
# 3. 改 WAN 用 reload，不用 restart：restart 会把 LAN 一起拆掉，LuCI 会话必断。

. /usr/libexec/systools/systools-common.sh

BACKUP_DIR="/etc/systools/backup/network"
BACKUP_FILE="$BACKUP_DIR/network_$(date +%Y%m%d_%H%M%S).tar.gz"
LATEST_BACKUP="$BACKUP_DIR/network_latest.tar.gz"

mkdir -p "$BACKUP_DIR"

backup_network() {
    local tmpdir
    tmpdir=$(mktemp -d)
    uci export network > "$tmpdir/network.uci" 2>/dev/null
    uci export firewall > "$tmpdir/firewall.uci" 2>/dev/null
    uci export dhcp > "$tmpdir/dhcp.uci" 2>/dev/null

    # 空导出也「备份成功」的话，回滚时 import 一个空文件会把整份配置清掉，
    # 这比没有备份更危险，必须当失败处理。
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

restore_network() {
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

    service_reload network
    service_reload dnsmasq

    echo "Restored from: $backup_file"
    return 0
}

get_status() {
    local wan_proto wan_mac wan_mtu wan_dns
    wan_proto=$(uci -q get network.wan.proto)
    wan_mac=$(uci -q get network.wan.macaddr)
    wan_mtu=$(uci -q get network.wan.mtu)
    # dns 是 list，直接 echo 会输出多行，前端 parseKV 只认单行 key=value
    wan_dns=$(uci -q get network.wan.dns | tr '\n' ' ' | sed 's/ *$//')

    local connected="no"
    if [ -n "$(ip route show default 2>/dev/null)" ]; then
        connected="yes"
    fi

    local lan_ip
    lan_ip=$(uci -q get network.lan.ipaddr)

    echo "wan_proto=$wan_proto"
    echo "connected=$connected"
    echo "lan_ip=$lan_ip"
    echo "wan_mac=$wan_mac"
    echo "wan_mtu=$wan_mtu"
    echo "wan_dns=$wan_dns"
}

# 切换上网方式时清掉上一个模式专属的字段。
# 不清的话 static 的 ipaddr/gateway 会留在 dhcp 配置里，netifd 虽然大多忽略，
# 但界面上 status 会把旧值读出来，用户看到的是「改了没生效」。
clear_proto_fields() {
    local keep="$1"

    [ "$keep" = "static" ] || {
        uci -q delete network.wan.ipaddr
        uci -q delete network.wan.netmask
        uci -q delete network.wan.gateway
        uci -q delete network.wan.broadcast
    }
    [ "$keep" = "pppoe" ] || {
        uci -q delete network.wan.username
        uci -q delete network.wan.password
        uci -q delete network.wan.service
        uci -q delete network.wan.ac
        uci -q delete network.wan.keepalive
    }
}

# ---------------------------------------------------------------- 高级参数

ADV_MAC=""
ADV_MTU=""
ADV_DNS1=""
ADV_DNS2=""

parse_advanced_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            mac=*)  ADV_MAC="${1#mac=}" ;;
            mtu=*)  ADV_MTU="${1#mtu=}" ;;
            dns1=*) ADV_DNS1="${1#dns1=}" ;;
            dns2=*) ADV_DNS2="${1#dns2=}" ;;
        esac
        shift
    done
}

# 只校验，不写任何配置
validate_advanced_args() {
    if [ -n "$ADV_MAC" ] && ! is_valid_mac "$ADV_MAC"; then
        log_error "Invalid MAC address format: $ADV_MAC"
        return 1
    fi

    if [ -n "$ADV_MTU" ]; then
        if ! echo "$ADV_MTU" | grep -qE '^[0-9]+$' || [ "$ADV_MTU" -lt 576 ] || [ "$ADV_MTU" -gt 9000 ]; then
            log_error "Invalid MTU value: $ADV_MTU (must be 576-9000)"
            return 1
        fi
    fi

    if [ -n "$ADV_DNS1" ] && ! is_valid_ip "$ADV_DNS1"; then
        log_error "Invalid DNS address: $ADV_DNS1"
        return 1
    fi
    if [ -n "$ADV_DNS2" ] && ! is_valid_ip "$ADV_DNS2"; then
        log_error "Invalid DNS address: $ADV_DNS2"
        return 1
    fi

    return 0
}

# 校验通过后才调用
apply_advanced_settings() {
    if [ -n "$ADV_MAC" ]; then
        uci set network.wan.macaddr="$ADV_MAC"
    else
        uci -q delete network.wan.macaddr
    fi

    if [ -n "$ADV_MTU" ]; then
        uci set network.wan.mtu="$ADV_MTU"
    else
        uci -q delete network.wan.mtu
    fi

    # DNS 是 list 类型
    uci -q delete network.wan.dns
    if [ -n "$ADV_DNS1" ]; then
        uci add_list network.wan.dns="$ADV_DNS1"
    fi
    if [ -n "$ADV_DNS2" ]; then
        uci add_list network.wan.dns="$ADV_DNS2"
    fi

    if [ -n "$ADV_DNS1" ] || [ -n "$ADV_DNS2" ]; then
        uci set network.wan.peerdns='0'
    else
        # 清空自定义 DNS 时恢复由对端下发，别把用户锁死在空 DNS 上
        uci -q delete network.wan.peerdns
    fi
}

# 密码可以写成 @/path/to/file：脚本读出来就删，避免明文出现在 ps 命令行里
read_password_arg() {
    local v="$1"
    case "$v" in
        @/*)
            local f="${v#@}"
            [ -r "$f" ] || return 1
            cat "$f"
            rm -f "$f"
            ;;
        *)
            echo "$v"
            ;;
    esac
}

# ---------------------------------------------------------------- 上网方式

apply_pppoe() {
    local username="$1"
    local password="$2"
    shift 2

    if [ -z "$username" ] || [ -z "$password" ]; then
        log_error "username and password required"
        return 1
    fi

    password=$(read_password_arg "$password") || {
        log_error "读取密码文件失败"
        return 1
    }
    if [ -z "$password" ]; then
        log_error "password is empty"
        return 1
    fi

    parse_advanced_args "$@"
    if ! validate_advanced_args; then
        return 1
    fi

    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_network; then
        release_lock "network_config"
        return 1
    fi

    clear_proto_fields pppoe
    uci set network.wan.proto='pppoe'
    uci set network.wan.username="$username"
    uci set network.wan.password="$password"

    # 保留原有 WAN 口设备配置，不强制修改（不同设备 WAN 口名不同）
    apply_advanced_settings

    uci commit network
    service_reload network

    release_lock "network_config"
    echo "PPPoE configuration applied"
    return 0
}

apply_dhcp() {
    parse_advanced_args "$@"
    if ! validate_advanced_args; then
        return 1
    fi

    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_network; then
        release_lock "network_config"
        return 1
    fi

    clear_proto_fields dhcp
    uci set network.wan.proto='dhcp'
    apply_advanced_settings

    uci commit network
    service_reload network

    release_lock "network_config"
    echo "DHCP configuration applied"
    return 0
}

apply_static() {
    local ipaddr="$1"
    local gateway="$2"
    local netmask=""
    local dns=""
    shift 2

    if [ -z "$ipaddr" ] || [ -z "$gateway" ]; then
        log_error "IP address and gateway required"
        return 1
    fi

    # 位置参数：第 3 个一律当掩码（可以省略，但不能拿 DNS 顶替），第 4 个才是 DNS。
    # 这样 `static ip gw 255.0.255.0` 会明确报掩码错误，而不是被当成 DNS 静默吞掉。
    # dns1=/dns2= 这类 key=value 直接跟在后面即可。
    if [ $# -gt 0 ] && is_valid_ip "$1"; then
        netmask="$1"
        shift
    fi
    if [ $# -gt 0 ] && is_valid_ip "$1"; then
        dns="$1"
        shift
    fi

    if ! is_valid_ip "$ipaddr"; then
        log_error "Invalid IP address format: $ipaddr"
        return 1
    fi
    if ! is_valid_ip "$gateway"; then
        log_error "Invalid gateway address format: $gateway"
        return 1
    fi
    [ -n "$netmask" ] || netmask="255.255.255.0"
    if ! is_valid_netmask "$netmask"; then
        log_error "Invalid netmask: $netmask（必须是连续的 1，如 255.255.255.0）"
        return 1
    fi
    if [ -n "$dns" ] && ! is_valid_ip "$dns"; then
        log_error "Invalid DNS address format: $dns"
        return 1
    fi

    parse_advanced_args "$@"
    if ! validate_advanced_args; then
        return 1
    fi

    # 旧的单 DNS 参数并入高级参数
    if [ -z "$ADV_DNS1" ] && [ -n "$dns" ]; then
        ADV_DNS1="$dns"
    fi

    # 网关必须在同一子网内，否则配完就上不了网
    local net bc
    net=$(calc_network "$ipaddr" "$netmask") || true
    bc=$(calc_broadcast "$ipaddr" "$netmask") || true
    if [ -n "$net" ] && [ -n "$bc" ]; then
        local gw_int net_int bc_int
        gw_int=$(ip_to_int "$gateway") || gw_int=0
        net_int=$(ip_to_int "$net") || net_int=0
        bc_int=$(ip_to_int "$bc") || bc_int=0
        if [ "$gw_int" -le "$net_int" ] || [ "$gw_int" -ge "$bc_int" ]; then
            log_error "Gateway $gateway 不在 $net/$netmask 网段内"
            return 1
        fi
    fi

    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_network; then
        release_lock "network_config"
        return 1
    fi

    clear_proto_fields static
    uci set network.wan.proto='static'
    uci set network.wan.ipaddr="$ipaddr"
    uci set network.wan.netmask="$netmask"
    uci set network.wan.gateway="$gateway"

    apply_advanced_settings

    uci commit network
    service_reload network

    release_lock "network_config"
    echo "Static IP configuration applied"
    return 0
}

case "$1" in
    status)  get_status ;;
    backup)  backup_network ;;
    restore) restore_network "$2" ;;
    pppoe)   shift; apply_pppoe "$@" ;;
    dhcp)    shift; apply_dhcp "$@" ;;
    static)  shift; apply_static "$@" ;;
    *)
        echo "Usage: $0 {status|backup|restore|pppoe|dhcp|static}"
        echo ""
        echo "Commands:"
        echo "  status              Show current network status"
        echo "  backup              Backup network configuration"
        echo "  restore [file]      Restore from backup (latest if not specified)"
        echo "  pppoe <user> <pass|@file> [mac=xx] [mtu=xx] [dns1=xx] [dns2=xx]"
        echo "  dhcp                [mac=xx] [mtu=xx] [dns1=xx] [dns2=xx]"
        echo "  static <ip> <gw> [mask] [dns]  [mac=xx] [mtu=xx] [dns1=xx] [dns2=xx]"
        exit 1
        ;;
esac
