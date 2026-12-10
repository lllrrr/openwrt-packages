#!/bin/sh
# 设备管理脚本
# 功能：设备列表（含离线静态绑定）、备注名管理、静态 IP 绑定
#
# 设计约束：
# 1. host 段可能是匿名段（@host[i]），也可能是命名段（config host 'myhost'）。
#    只匹配 @host[i] 会漏掉命名段，同一个 MAC 每点一次绑定就多一条。
# 2. 静态绑定必须落在 LAN 子网内，且不能和已有绑定/网关地址冲突。
# 3. 应用单条绑定用 dnsmasq reload，不要 restart，否则全网 DHCP 抖一下。

. /usr/libexec/systools/systools-common.sh

BACKUP_DIR="/etc/systools/backup/device_manager"
LOG_TAG="systools-device-manager"

log() {
    logger -t "$LOG_TAG" "$1" 2>/dev/null
    echo "$1" >&2
}

backup_config() {
    log "备份配置..."
    mkdir -p "$BACKUP_DIR" || { log "错误：无法创建备份目录 $BACKUP_DIR"; return 1; }

    # 备份失败就不能往下走：撤销点没建起来，后面改坏了没法回滚
    if [ -s /etc/config/dhcp ]; then
        cp /etc/config/dhcp "$BACKUP_DIR/dhcp.backup" 2>/dev/null
        [ -s "$BACKUP_DIR/dhcp.backup" ] || { log "错误：dhcp 备份失败"; return 1; }
    else
        log "错误：/etc/config/dhcp 不存在或为空，无法备份"
        return 1
    fi

    if [ -s /etc/config/systools ]; then
        cp /etc/config/systools "$BACKUP_DIR/systools.backup" 2>/dev/null
        [ -s "$BACKUP_DIR/systools.backup" ] || { log "错误：systools 备份失败"; return 1; }
    fi

    log "配置备份完成"
    return 0
}

rollback_config() {
    log "回滚配置..."

    if [ -f "$BACKUP_DIR/dhcp.backup" ]; then
        cp "$BACKUP_DIR/dhcp.backup" /etc/config/dhcp
        service_reload dnsmasq
        log "DHCP 配置已回滚"
    fi

    if [ -f "$BACKUP_DIR/systools.backup" ]; then
        cp "$BACKUP_DIR/systools.backup" /etc/config/systools
        log "systools 配置已回滚"
    fi

    log "配置回滚完成"
}

mac_lower() {
    echo "$1" | tr 'A-Z' 'a-z'
}

mac_safe_name() {
    mac_lower "$1" | tr ':' '_'
}

nickname_of() {
    uci -q get "systools.device_$(mac_safe_name "$1").nickname"
}

# 该 MAC 是否已有静态绑定；有则把段名打到 stdout
find_host_section() {
    local want="$1" sec m
    want=$(mac_lower "$want")
    for sec in $(uci_sections_of_type dhcp host); do
        m=$(uci -q get "dhcp.$sec.mac")
        [ -n "$m" ] || continue
        if [ "$(mac_lower "$m")" = "$want" ]; then
            echo "$sec"
            return 0
        fi
    done
    return 1
}

# 备注名是用户随手填的，里面带 | 或换行会把前端按 | 切的表格整行错位
kv_safe() {
    printf '%s' "$1" | tr -d '\r\n' | tr '|' '/'
}

# 输出格式：ip|mac|名称|接口|是否静态
get_device_list() {
    local seen
    seen=$(mktemp)

    grep -v "IP address" /proc/net/arp 2>/dev/null | while read -r ip hwtype flags mac mask iface; do
        case "$ip" in
            ''|0.0.0.0) continue ;;
        esac
        [ -n "$mac" ] && [ "$mac" != "00:00:00:00:00:00" ] || continue

        local lower hostname display static
        lower=$(mac_lower "$mac")

        hostname=$(grep -i "$lower" /tmp/dhcp.leases 2>/dev/null | awk '{print $4}' | head -1)
        [ -n "$hostname" ] || hostname="未知设备"

        display=$(nickname_of "$lower")
        [ -n "$display" ] || display="$hostname"

        static="否"
        find_host_section "$lower" >/dev/null && static="是"

        echo "$lower" >> "$seen"
        echo "$ip|$mac|$(kv_safe "$display")|$iface|$static"
    done

    # 离线设备：只在 dhcp 里有静态绑定、但当前不在 ARP 表里的，
    # 也要列出来，否则用户没法取消一条已经离线的绑定。
    local sec m ip name note
    for sec in $(uci_sections_of_type dhcp host); do
        m=$(uci -q get "dhcp.$sec.mac")
        [ -n "$m" ] || continue
        lower=$(mac_lower "$m")
        grep -qx "$lower" "$seen" 2>/dev/null && continue

        ip=$(uci -q get "dhcp.$sec.ip")
        [ -n "$ip" ] || ip="—"

        name=$(nickname_of "$lower")
        if [ -z "$name" ]; then
            name=$(uci -q get "dhcp.$sec.name")
        fi
        [ -n "$name" ] || name="静态绑定"

        echo "$ip|$m|$(kv_safe "$name")|离线|是"
    done

    rm -f "$seen"
}

set_nickname() {
    local mac="$1" nickname="$2"

    if [ -z "$mac" ]; then
        log "错误：MAC 地址不能为空"
        return 1
    fi
    if ! is_valid_mac "$mac"; then
        log "错误：MAC 地址格式不正确"
        return 1
    fi

    local safe
    safe=$(mac_safe_name "$mac")

    if ! backup_config; then
        return 1
    fi

    if [ -z "$nickname" ]; then
        uci -q delete "systools.device_$safe"
        uci commit systools
        log "设备 $mac 备注名已清除"
        return 0
    fi

    uci set "systools.device_$safe=systools"
    uci set "systools.device_$safe.nickname=$nickname"
    uci set "systools.device_$safe.mac=$(mac_lower "$mac")"
    uci commit systools

    log "设备 $mac 备注名已设置为: $nickname"
    return 0
}

# 校验目标 IP 是否可安全绑定到该 MAC
validate_static_ip() {
    local mac="$1" ip="$2"

    local lan_ip lan_mask net bc
    lan_ip=$(uci -q get network.lan.ipaddr)
    lan_mask=$(uci -q get network.lan.netmask)

    if [ -n "$lan_ip" ]; then
        [ -n "$lan_mask" ] || lan_mask="255.255.255.0"
        net=$(calc_network "$lan_ip" "$lan_mask") || net=""
        bc=$(calc_broadcast "$lan_ip" "$lan_mask") || bc=""

        if [ -n "$net" ] && [ -n "$bc" ]; then
            local ip_int net_int bc_int
            ip_int=$(ip_to_int "$ip") || ip_int=""
            net_int=$(ip_to_int "$net") || net_int=""
            bc_int=$(ip_to_int "$bc") || bc_int=""
            if [ -z "$ip_int" ] || [ -z "$net_int" ] || [ -z "$bc_int" ]; then
                log "错误：无法换算 $ip 的网段，拒绝绑定"
                return 1
            fi
            if [ "$ip_int" -le "$net_int" ] || [ "$ip_int" -ge "$bc_int" ]; then
                log "错误：$ip 不在 LAN 网段 $net/$lan_mask 内"
                return 1
            fi
        fi

        if [ "$ip" = "$lan_ip" ]; then
            log "错误：$ip 是路由器自己的地址"
            return 1
        fi
    fi

    # 不能和别的 MAC 已绑定的地址冲突
    local sec m hip
    for sec in $(uci_sections_of_type dhcp host); do
        m=$(uci -q get "dhcp.$sec.mac")
        [ -n "$m" ] || continue
        [ "$(mac_lower "$m")" = "$(mac_lower "$mac")" ] && continue
        hip=$(uci -q get "dhcp.$sec.ip")
        if [ "$hip" = "$ip" ]; then
            log "错误：$ip 已经绑定给 $m"
            return 1
        fi
    done

    return 0
}

set_static_ip() {
    local mac="$1" ip="$2" enable="$3"

    if [ -z "$mac" ] || [ -z "$ip" ]; then
        log "错误：MAC 地址和 IP 地址不能为空"
        return 1
    fi
    if ! is_valid_ip "$ip"; then
        log "错误：IP 地址格式不正确"
        return 1
    fi
    if ! is_valid_mac "$mac"; then
        log "错误：MAC 地址格式不正确"
        return 1
    fi

    local lower sec
    lower=$(mac_lower "$mac")

    if ! acquire_lock "network_config"; then
        log "错误：有其他网络配置操作正在进行中"
        return 1
    fi

    if [ "$enable" = "1" ] || [ "$enable" = "true" ]; then
        if ! validate_static_ip "$lower" "$ip"; then
            release_lock "network_config"
            return 1
        fi
    fi

    # 校验都过了才留快照，否则一次无效操作就把上一次的撤销点冲掉
    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    sec=$(find_host_section "$lower" || true)

    if [ "$enable" = "1" ] || [ "$enable" = "true" ]; then
        if [ -n "$sec" ]; then
            uci set "dhcp.$sec.ip=$ip"
            uci set "dhcp.$sec.leasetime=infinite"
            log "设备 $lower 静态绑定已更新: $ip"
        else
            uci add dhcp host >/dev/null
            uci set "dhcp.@host[-1].name=static_$(mac_safe_name "$lower")"
            uci set "dhcp.@host[-1].mac=$lower"
            uci set "dhcp.@host[-1].ip=$ip"
            uci set "dhcp.@host[-1].leasetime=infinite"
            log "设备 $lower 已绑定静态 IP: $ip"
        fi
        uci commit dhcp
        service_reload dnsmasq
    else
        if [ -n "$sec" ]; then
            uci delete "dhcp.$sec"
            uci commit dhcp
            service_reload dnsmasq
            log "设备 $lower 静态绑定已移除"
        else
            log "设备 $lower 没有找到静态绑定条目"
        fi
    fi

    release_lock "network_config"
    return 0
}

# 这个动作只做提交与生效。以前这里又 backup_config 了一次，
# 而前端 set-static 之后必跟一次 apply：备份刚写下就被改后的状态覆盖，
# 「撤销上一次操作」实际回滚到的是改完的样子，等于空操作。
apply_config() {
    log "应用设备管理配置..."
    uci commit dhcp
    uci commit systools
    service_reload dnsmasq
    log "设备管理配置应用完成"
}

case "$1" in
    list)
        get_device_list
        ;;
    set-nickname)
        set_nickname "$2" "$3"
        ;;
    set-static)
        set_static_ip "$2" "$3" "$4"
        ;;
    apply)
        apply_config
        ;;
    rollback)
        rollback_config
        ;;
    *)
        echo "用法: $0 {list|set-nickname|set-static|apply|rollback}"
        echo "  list                      - 列出所有设备（含离线静态绑定）"
        echo "  set-nickname <mac> <name> - 设置设备备注名"
        echo "  set-static <mac> <ip> <enable> - 设置静态IP绑定"
        echo "  apply                     - 应用配置"
        echo "  rollback                  - 回滚到上一次操作前"
        exit 1
        ;;
esac
