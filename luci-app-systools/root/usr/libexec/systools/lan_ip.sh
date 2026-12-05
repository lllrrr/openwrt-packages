#!/bin/sh
# LAN IP 地址修改后端脚本
# 修改路由器 LAN 口 IP 地址和子网掩码
# 完善的校验、回滚、并发安全机制
#
# 设计约束：
# 1. 改 LAN 网段时必须同时调整 DHCP 的 start 和 limit。
#    只改 start、limit 保持 150，小网段（/25 等）会算出 start+limit 超出网段，
#    dnsmasq 报 bad dhcp-range 直接不启动，LAN 里所有设备都拿不到地址。
# 2. 后台重启网络的子进程必须自己写锁的 pid。ash 中子 shell 的 $$ 还是父进程，
#    父进程一退出锁就被判成陈旧，并发保护形同虚设。

. /usr/libexec/systools/systools-common.sh

# ========== 工具 ==========

cleanup_old_backups() {
    local file_pattern="$1"
    local keep_count="${2:-5}"
    local count=0

    ls -1t "$file_pattern" 2>/dev/null | while read -r f; do
        count=$((count + 1))
        if [ "$count" -gt "$keep_count" ]; then
            rm -f "$f" 2>/dev/null
        fi
    done
}

# ========== 配置读取 ==========

get_lan_config() {
    local ipaddr netmask
    ipaddr=$(uci -q get network.lan.ipaddr)
    netmask=$(uci -q get network.lan.netmask)
    echo "ipaddr=${ipaddr:-N/A}"
    echo "netmask=${netmask:-N/A}"
}

get_wan_config() {
    local ipaddr netmask proto
    proto=$(uci -q get network.wan.proto)
    if [ "$proto" != "static" ]; then
        echo "proto=$proto"
        return 0
    fi
    ipaddr=$(uci -q get network.wan.ipaddr)
    netmask=$(uci -q get network.wan.netmask)
    echo "proto=static"
    echo "ipaddr=${ipaddr:-}"
    echo "netmask=${netmask:-}"
}

check_wan_lan_conflict() {
    local lan_ip="$1" lan_mask="$2"
    local wan_ip wan_mask wan_proto lan_network wan_network wan_config

    wan_config=$(get_wan_config)
    wan_proto=$(echo "$wan_config" | grep "^proto=" | cut -d= -f2)
    [ "$wan_proto" = "static" ] || return 0

    wan_ip=$(echo "$wan_config" | grep "^ipaddr=" | cut -d= -f2)
    wan_mask=$(echo "$wan_config" | grep "^netmask=" | cut -d= -f2)
    [ -n "$wan_ip" ] && [ -n "$wan_mask" ] || return 0

    lan_network=$(calc_network "$lan_ip" "$lan_mask") || return 0
    wan_network=$(calc_network "$wan_ip" "$wan_mask") || return 0

    if [ "$lan_network" = "$wan_network" ]; then
        log_error "LAN网段与WAN网段冲突: $lan_network"
        return 1
    fi
    return 0
}

# ========== 校验 ==========

validate_lan_ip() {
    local ip="$1"

    if ! is_valid_ip "$ip"; then
        log_error "IP地址格式无效: $ip"
        return 1
    fi
    if [ "$ip" = "0.0.0.0" ]; then
        log_error "不能使用 0.0.0.0 作为LAN IP"
        return 1
    fi
    if [ "$ip" = "255.255.255.255" ]; then
        log_error "不能使用广播地址作为LAN IP"
        return 1
    fi
    if echo "$ip" | grep -q '^127\.'; then
        log_error "不能使用回环地址作为LAN IP"
        return 1
    fi

    local first_octet
    first_octet=$(echo "$ip" | cut -d. -f1)
    case "$first_octet" in
        *[!0-9]*) return 1 ;;
    esac
    if [ "$first_octet" -ge 224 ] 2>/dev/null && [ "$first_octet" -le 239 ] 2>/dev/null; then
        log_error "不能使用组播地址作为LAN IP"
        return 1
    fi
    return 0
}

validate_netmask() {
    local mask="$1" usable

    if ! is_valid_netmask "$mask"; then
        log_error "子网掩码无效: $mask（必须是连续的 1，如 255.255.255.0）"
        return 1
    fi

    # /31、/32 没有可用主机地址，不能当 LAN 网段
    usable=$(calc_usable_hosts "$mask") || usable=0
    if [ "$usable" -lt 2 ]; then
        log_error "子网掩码 $mask 太小，没有可用主机地址"
        return 1
    fi

    return 0
}

is_network_or_broadcast() {
    local ip="$1" mask="$2" network broadcast

    network=$(calc_network "$ip" "$mask") || return 0
    broadcast=$(calc_broadcast "$ip" "$mask") || return 0

    if [ "$ip" = "$network" ]; then
        log_error "IP地址 $ip 是网络地址，不能作为LAN IP"
        return 0
    fi
    if [ "$ip" = "$broadcast" ]; then
        log_error "IP地址 $ip 是广播地址，不能作为LAN IP"
        return 0
    fi
    return 1
}

# ========== DHCP 同步 ==========

# 调整 DHCP 地址池，使其落在新 LAN 网段内。
# start 和 limit 一起算：limit = 从 start 到最后一个可用地址的数量。
# 只做 uci set，不 commit。
adjust_dhcp_pool() {
    local new_ip="$1" new_mask="$2" old_ip="$3" old_mask="$4"
    local new_network old_network dhcp_ignore usable_hosts

    # 没有 dhcp.lan 段就建一个，不能因为段缺失就把旧地址池留在新网段外面
    if ! uci -q get dhcp.lan >/dev/null 2>&1; then
        log_info "未找到dhcp.lan配置，自动创建"
        uci set dhcp.lan='dhcp'
        uci set dhcp.lan.interface='lan'
    fi

    dhcp_ignore=$(uci -q get dhcp.lan.ignore)
    if [ "$dhcp_ignore" = "1" ]; then
        log_info "DHCP已禁用，跳过DHCP调整"
        return 0
    fi

    new_network=$(calc_network "$new_ip" "$new_mask") || return 0
    old_network=$(calc_network "$old_ip" "$old_mask") || return 0
    [ "$new_network" = "$old_network" ] && return 0

    usable_hosts=$(calc_usable_hosts "$new_mask") || return 0
    if [ "$usable_hosts" -lt 2 ]; then
        log_info "子网可用主机数不足，跳过DHCP调整"
        return 0
    fi

    local new_start
    if [ "$usable_hosts" -ge 100 ]; then
        new_start=100
    elif [ "$usable_hosts" -ge 10 ]; then
        new_start=$(( usable_hosts / 2 ))
    else
        new_start=2
    fi

    # clamp 到 [2, usable_hosts]
    [ "$new_start" -lt 2 ] && new_start=2
    if [ "$new_start" -ge "$usable_hosts" ]; then
        new_start=$(( usable_hosts - 1 ))
    fi
    [ "$new_start" -lt 1 ] && new_start=1

    local max_limit new_limit old_limit
    max_limit=$(( usable_hosts - new_start + 1 ))
    [ "$max_limit" -lt 1 ] && max_limit=1

    old_limit=$(uci -q get dhcp.lan.limit)
    case "$old_limit" in
        ''|*[!0-9]*) new_limit=150 ;;
        *) new_limit="$old_limit" ;;
    esac
    [ "$new_limit" -gt "$max_limit" ] && new_limit=$max_limit
    [ "$new_limit" -lt 1 ] && new_limit=1

    log_info "DHCP网段变化，地址池 start=$new_start limit=$new_limit（可用 $usable_hosts）"

    if ! uci set dhcp.lan.start="$new_start"; then
        log_error "设置DHCP起始偏移失败"
        return 1
    fi
    if ! uci set dhcp.lan.limit="$new_limit"; then
        log_error "设置DHCP地址数量失败"
        return 1
    fi
    return 0
}

# ========== 主功能 ==========

apply_lan_ip() {
    local new_ip="$1"
    local new_mask="${2:-255.255.255.0}"
    local current_ip current_mask old_ip old_mask

    log_info "开始修改LAN IP: $new_ip / $new_mask"

    current_ip=$(uci -q get network.lan.ipaddr)
    current_mask=$(uci -q get network.lan.netmask)
    old_ip="$current_ip"
    old_mask="$current_mask"

    if [ "$new_ip" = "$current_ip" ] && [ "$new_mask" = "$current_mask" ]; then
        log_info "新配置与当前配置相同，无需修改"
        echo "SAME"
        return 0
    fi

    if ! acquire_lock "lan_ip"; then
        log_error "另一个网络配置操作正在进行中，请稍后再试"
        echo "LOCKED"
        return 1
    fi

    trap 'release_lock "lan_ip"' EXIT

    if ! validate_lan_ip "$new_ip"; then
        echo "INVALID_IP"
        return 1
    fi
    if ! validate_netmask "$new_mask"; then
        echo "INVALID_MASK"
        return 1
    fi
    if is_network_or_broadcast "$new_ip" "$new_mask"; then
        echo "INVALID_SPECIAL"
        return 1
    fi
    if ! check_wan_lan_conflict "$new_ip" "$new_mask"; then
        echo "WAN_LAN_CONFLICT"
        return 1
    fi

    local backup_suffix
    backup_suffix=".bak.lanip.$(date +%Y%m%d_%H%M%S)"
    backup_file /etc/config/network "$backup_suffix"
    backup_file /etc/config/dhcp "$backup_suffix"
    cleanup_old_backups "/etc/config/network.bak.lanip.*" 5
    cleanup_old_backups "/etc/config/dhcp.bak.lanip.*" 5

    if ! uci set network.lan.ipaddr="$new_ip"; then
        log_error "设置LAN IP失败"
        echo "UCI_ERROR"
        return 1
    fi
    if ! uci set network.lan.netmask="$new_mask"; then
        log_error "设置子网掩码失败，回滚network配置"
        uci revert network
        echo "UCI_ERROR"
        return 1
    fi

    if ! adjust_dhcp_pool "$new_ip" "$new_mask" "$old_ip" "$old_mask"; then
        log_error "调整DHCP失败，回滚所有配置"
        uci revert network
        uci revert dhcp
        echo "DHCP_ERROR"
        return 1
    fi

    if ! uci commit network; then
        log_error "提交network配置失败，回滚所有配置"
        uci revert network
        uci revert dhcp
        echo "COMMIT_ERROR"
        return 1
    fi
    if ! uci commit dhcp; then
        log_warn "DHCP配置提交失败，但LAN IP已生效，请手动检查DHCP设置"
    fi

    log_info "LAN IP配置已更新，正在重启网络..."

    # 重启会拆掉当前 LAN，必须放到独立会话里跑，响应先返回。
    # detach_with_lock 里由子进程自己写锁 pid，父进程退出后锁不会立刻失效。
    trap - EXIT
    detach_with_lock "lan_ip" sh -c '
        sleep 2
        /etc/init.d/network restart >/dev/null 2>&1
        /etc/init.d/firewall reload >/dev/null 2>&1
    '

    echo "SUCCESS"
    return 0
}

case "$1" in
    status)
        get_lan_config
        ;;
    apply)
        if [ -z "$2" ]; then
            echo "用法: $0 apply <ip_address> [netmask]"
            exit 1
        fi
        apply_lan_ip "$2" "${3:-255.255.255.0}"
        ;;
    *)
        echo "用法: $0 {status|apply}"
        echo "  status  - 显示当前LAN IP配置"
        echo "  apply   - 应用新的LAN IP配置"
        exit 1
        ;;
esac

exit 0
