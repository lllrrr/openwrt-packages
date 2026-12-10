#!/bin/sh
# IPv6 一键设置后端脚本
# 支持多种 IPv6 模式：Native、6to4、6in4、Relay、禁用
#
# 设计约束（重要）：
# 1. 不碰 firewall.@defaults[0].forward。那是 IPv4/IPv6 共用的默认转发策略，
#    为「关闭 IPv6」把它改成 REJECT 会连带把 IPv4 转发一起断掉。
# 2. 切换模式时先整段删掉 wan6 再重建，避免 6in4 的 peeraddr/ip6addr 之类
#    残留在 native 配置里。
# 3. 网络变更走 reload，不要 restart：restart 会把没变化的 LAN 一起拆掉。

. /usr/libexec/systools/systools-common.sh

BACKUP_DIR="/etc/systools/backup/ipv6"
BACKUP_FILE="$BACKUP_DIR/ipv6_$(date +%Y%m%d_%H%M%S).tar.gz"
LATEST_BACKUP="$BACKUP_DIR/ipv6_latest.tar.gz"

mkdir -p "$BACKUP_DIR"

# 备份 IPv6 相关配置
backup_config() {
    local tmpdir
    tmpdir=$(mktemp -d)

    uci export network > "$tmpdir/network.uci" 2>/dev/null
    uci export dhcp > "$tmpdir/dhcp.uci" 2>/dev/null
    uci export firewall > "$tmpdir/firewall.uci" 2>/dev/null

    # 空导出当成备份成功，恢复时 import 空文件会把配置清空
    if [ ! -s "$tmpdir/network.uci" ]; then
        rm -rf "$tmpdir"
        echo "Backup failed: uci export network 输出为空" >&2
        return 1
    fi

    if backup_tar "$BACKUP_FILE" "$tmpdir"; then
        cp "$BACKUP_FILE" "$LATEST_BACKUP"
        rm -rf "$tmpdir"
        echo "Backup saved: $BACKUP_FILE"
        # 每 apply 一次存一份，不清理的话 overlay 迟早被备份写满
        ls -1t "$BACKUP_DIR"/ipv6_*.tar.gz 2>/dev/null | tail -n +6 | while read -r old; do
            rm -f "$old"
        done
        return 0
    fi

    rm -rf "$tmpdir"
    echo "Backup failed" >&2
    return 1
}

# 从备份恢复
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
    [ -f "$tmpdir/dhcp.uci" ] && uci import dhcp < "$tmpdir/dhcp.uci" 2>/dev/null
    [ -f "$tmpdir/firewall.uci" ] && uci import firewall < "$tmpdir/firewall.uci" 2>/dev/null

    uci commit network
    uci commit dhcp
    uci commit firewall

    rm -rf "$tmpdir"

    service_reload network
    service_reload dnsmasq

    echo "Restored from: $backup_file"
    return 0
}

# 取 WAN 侧全局 IPv6 地址。
# 不能 `ip -6 addr show wan6`：wan6 是 netifd 的逻辑接口名，内核里没有这个 netdev，
# 结果永远是空。先看默认路由走哪个设备，再取那个设备上的全局地址；取不到再问 ubus。
get_wan_ipv6() {
    local dev addr
    dev=$(ip -6 route show default 2>/dev/null \
        | awk '{ for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit } }')

    if [ -n "$dev" ]; then
        addr=$(ip -6 -o addr show dev "$dev" scope global 2>/dev/null \
            | awk '{ print $4 }' | cut -d/ -f1 | head -1)
    fi

    if [ -z "$addr" ] && command_exists ubus && command_exists jsonfilter; then
        addr=$(ubus call network.interface.wan6 status 2>/dev/null \
            | jsonfilter -e '@["ipv6-address"][0].address' 2>/dev/null)
    fi

    echo "$addr"
}

get_status() {
    local mode="disabled"
    local wan6_proto
    wan6_proto=$(uci -q get network.wan6.proto)

    case "$wan6_proto" in
        dhcpv6)
            # relay 模式也建 dhcpv6 的 wan6，靠 ra/dhcpv6 relay 区分
            if [ "$(uci -q get dhcp.lan.ra)" = "relay" ]; then
                mode="relay"
            else
                mode="native"
            fi
            ;;
        6to4) mode="6to4" ;;
        6in4) mode="6in4" ;;
    esac

    local connected="no"
    if [ -n "$(ip -6 route show default 2>/dev/null)" ]; then
        connected="yes"
    fi

    local wan_ip
    wan_ip=$(get_wan_ipv6)

    local lan_prefix
    lan_prefix=$(uci -q get network.globals.ula_prefix)

    echo "mode=$mode"
    echo "connected=$connected"
    echo "wan_ip=$wan_ip"
    echo "lan_prefix=$lan_prefix"
}

# 重建 wan6 段：先删除，避免上一模式的字段残留
reset_wan6() {
    uci -q delete network.wan6
    uci set network.wan6='interface'
    uci set network.wan6.device='@wan'
}

# 把 wan6 挂进 wan 防火墙 zone，否则 v6 流量没有 zone 可走
attach_wan6_to_wan_zone() {
    local idx networks
    idx=$(uci_find_zone "wan") || {
        log_warn "找不到 wan 防火墙 zone，跳过 wan6 绑定"
        return 0
    }
    networks=$(uci -q get "firewall.@zone[$idx].network")
    case " $networks " in
        *" wan6 "*) ;;
        *) uci add_list "firewall.@zone[$idx].network=wan6" ;;
    esac
}

# LAN 侧统一开启 IPv6
lan_ipv6_on() {
    uci set network.lan.ipv6='1'
    uci set network.lan.ip6assign='60'
    uci set dhcp.lan.dhcpv6='server'
    uci set dhcp.lan.ra='server'
    uci set dhcp.lan.ra_management='1'
    uci -q delete dhcp.lan.ndp
}

# 公共收尾：提交 + reload
commit_and_reload() {
    uci commit network
    uci commit dhcp
    uci commit firewall
    service_reload network
    service_reload dnsmasq
    service_reload firewall
}

# ---------------------------------------------------------------- 各模式

apply_native() {
    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    reset_wan6
    uci set network.wan6.proto='dhcpv6'
    uci set network.wan6.reqaddress='try'
    uci set network.wan6.reqprefix='auto'
    # 不再写 ifaceid='::1'：固定接口标识和运营商的地址分配冲突，
    # 部分线路会因此拿不到地址。

    uci -q delete network.wan.ipv6
    lan_ipv6_on
    uci set network.lan.ip6hint='10'

    attach_wan6_to_wan_zone
    commit_and_reload

    release_lock "network_config"
    echo "Native IPv6 (DHCPv6 + PD) enabled"
    return 0
}

apply_6to4() {
    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    reset_wan6
    uci set network.wan6.proto='6to4'

    uci -q delete network.wan.ipv6
    lan_ipv6_on
    uci -q delete network.lan.ip6hint

    attach_wan6_to_wan_zone
    commit_and_reload

    release_lock "network_config"
    echo "6to4 tunnel enabled"
    return 0
}

apply_6in4() {
    local peeraddr="$1"
    local ip6addr="$2"
    local ip6prefix="$3"
    local tunnelid="$4"
    local username="$5"
    local password="$6"

    # 密码可以写成 @/path/to/file，读完即删，避免明文出现在 ps 命令行里。
    # 必须放在所有校验之前：任何一条校验失败都会 return，
    # 文件留在 /tmp 里就等于把明文密码留在了路由器上。
    case "$password" in
        @/*)
            local pwfile="${password#@}"
            if [ -r "$pwfile" ]; then
                password=$(cat "$pwfile")
                # 必须先记住路径再读：读完 password 就被内容覆盖了，
                # 直接写 ${password#@} 会去删一个叫密码内容的文件。
                rm -f "$pwfile"
            else
                log_error "读取密码文件失败: $pwfile"
                return 1
            fi
            ;;
    esac

    if [ -z "$peeraddr" ]; then
        log_error "peer address required"
        return 1
    fi
    if ! is_valid_ip "$peeraddr"; then
        log_error "Invalid peer address format: $peeraddr"
        return 1
    fi
    if [ -n "$ip6addr" ] && ! is_valid_ipv6_prefix "$ip6addr"; then
        log_error "Invalid IPv6 address: $ip6addr (要写成 addr/prefix)"
        return 1
    fi
    if [ -n "$ip6prefix" ] && ! is_valid_ipv6_prefix "$ip6prefix"; then
        log_error "Invalid IPv6 prefix: $ip6prefix"
        return 1
    fi
    if [ -n "$tunnelid" ] && ! echo "$tunnelid" | grep -qE '^[0-9]+$'; then
        log_error "Invalid tunnel id: $tunnelid"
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

    reset_wan6
    uci set network.wan6.proto='6in4'
    uci set network.wan6.peeraddr="$peeraddr"

    [ -n "$ip6addr" ]   && uci set network.wan6.ip6addr="$ip6addr"
    [ -n "$ip6prefix" ] && uci set network.wan6.ip6prefix="$ip6prefix"
    [ -n "$tunnelid" ]  && uci set network.wan6.tunnelid="$tunnelid"
    [ -n "$username" ]  && uci set network.wan6.username="$username"
    [ -n "$password" ]  && uci set network.wan6.password="$password"

    uci -q delete network.wan.ipv6
    lan_ipv6_on
    uci -q delete network.lan.ip6hint

    attach_wan6_to_wan_zone
    commit_and_reload

    release_lock "network_config"
    echo "6in4 tunnel enabled"
    return 0
}

apply_relay() {
    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    reset_wan6
    uci set network.wan6.proto='dhcpv6'
    uci set network.wan6.reqaddress='try'
    uci set network.wan6.reqprefix='auto'

    uci -q delete network.wan.ipv6
    uci set network.lan.ipv6='1'
    uci -q delete network.lan.ip6assign
    uci -q delete network.lan.ip6hint

    # 中继三个都要：ra 给路由通告，dhcpv6 给地址/前缀，ndp 给邻居发现。
    # 少了 ndp，下游能拿到地址但解析不了邻居，表现为「有地址 ping 不通」。
    uci set dhcp.lan.dhcpv6='relay'
    uci set dhcp.lan.ra='relay'
    uci set dhcp.lan.ndp='relay'
    uci -q delete dhcp.lan.ra_management

    uci set dhcp.wan='dhcp'
    uci set dhcp.wan.interface='wan'
    uci set dhcp.wan.ignore='1'
    uci set dhcp.wan.dhcpv6='relay'
    uci set dhcp.wan.ra='relay'
    uci set dhcp.wan.ndp='relay'
    uci set dhcp.wan.master='1'

    attach_wan6_to_wan_zone
    commit_and_reload

    release_lock "network_config"
    echo "IPv6 relay mode enabled"
    return 0
}

apply_disabled() {
    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi
    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    uci -q delete network.wan6
    # relay 模式在 dhcp 里建过一个 master 的 wan 段，不删的话 dnsmasq 还会继续中继
    if [ "$(uci -q get dhcp.wan.master)" = "1" ]; then
        uci -q delete dhcp.wan
    fi
    uci set network.lan.ipv6='0'
    uci -q delete network.lan.ip6assign
    uci -q delete network.lan.ip6hint

    uci set dhcp.lan.dhcpv6='disabled'
    uci set dhcp.lan.ra='disabled'
    uci set dhcp.lan.ndp='disabled'
    uci -q delete dhcp.lan.ra_management

    # 注意：这里不改 firewall.@defaults[0].forward。
    # 那是全局默认转发策略（v4/v6 共用），改成 REJECT 会把 IPv4 转发也关掉；
    # 也不删 ip6tables 选项——那反而是把 v6 防火墙关掉，与本意相反。

    commit_and_reload

    release_lock "network_config"
    echo "IPv6 disabled (IPv4 untouched)"
    return 0
}

case "$1" in
    status)   get_status ;;
    backup)   backup_config ;;
    restore)  restore_config "$2" ;;
    native)   apply_native ;;
    6to4)     apply_6to4 ;;
    6in4)     apply_6in4 "$2" "$3" "$4" "$5" "$6" "$7" ;;
    relay)    apply_relay ;;
    disabled) apply_disabled ;;
    *)
        echo "Usage: $0 {status|backup|restore|native|6to4|6in4|relay|disabled}"
        echo ""
        echo "Commands:"
        echo "  status              Show current IPv6 status"
        echo "  backup              Backup IPv6 configuration"
        echo "  restore [file]      Restore from backup"
        echo "  native              Enable Native IPv6 (DHCPv6 + PD)"
        echo "  6to4                Enable 6to4 tunnel"
        echo "  6in4 <peer> [ip6/prefix] [prefix] [id] [user] [pass]"
        echo "  relay               Enable IPv6 relay mode"
        echo "  disabled            Disable IPv6 (IPv4 forwarding is left alone)"
        exit 1
        ;;
esac
