#!/bin/sh
# 网口管理后端脚本
# 支持网口 WAN/LAN 分配、配置备份、恢复默认、倒计时确认
#
# 通用性要求（重要）：不允许出现任何机型特判。
# 「恢复默认」的端口来源按顺序取：
#   1) /etc/board.json（OpenWrt 首次启动由 config_generate 生成，是各机型的权威默认）
#   2) 首次安装时保存的 network 出厂快照 network_factory.tar.gz
#   3) 都拿不到就拒绝执行，绝不写死 lan1..lan4 / eth1 —— 那在别的机型上直接断网。

. /usr/libexec/systools/systools-common.sh

BACKUP_DIR="/etc/systools/backup/port_manager"
BACKUP_FILE="$BACKUP_DIR/network_$(date +%Y%m%d_%H%M%S).tar.gz"
LATEST_BACKUP="$BACKUP_DIR/network_latest.tar.gz"
FACTORY_BACKUP="$BACKUP_DIR/network_factory.tar.gz"
ROLLBACK_MARKER="/var/run/systools_port_manager_rollback"
ROLLBACK_SECONDS=180
CONFIRM_MARKER="/var/run/systools_port_manager_confirmed"
# /var/run 是 tmpfs，重启就没了。倒计时进程也活不过重启，
# 所以「改了端口没确认就重启 → 永久失联」必须靠落盘的标记 + 开机钩子兜住。
PERSIST_MARKER="/etc/systools/port_rollback_pending"

mkdir -p "$BACKUP_DIR" /etc/systools

# 导出的文件名必须是 network：uci -c <dir> 只认这个文件名，
# 写成 network.uci 的话按目录读永远读不到，出厂快照分支等于失效。
export_network() {
    uci export network > "$1/network" 2>/dev/null && [ -s "$1/network" ]
}

backup_config() {
    local tmpdir
    tmpdir=$(mktemp -d)
    export_network "$tmpdir" || {
        rm -rf "$tmpdir"
        log_error "Backup failed: uci export network 输出为空"
        return 1
    }

    if backup_tar "$BACKUP_FILE" "$tmpdir"; then
        cp "$BACKUP_FILE" "$LATEST_BACKUP"
        rm -rf "$tmpdir"
        log_info "Backup saved: $BACKUP_FILE"
        # 只留最近 10 份：每次改端口都存一份，久了会把 overlay 写满
        ls -1t "$BACKUP_DIR"/network_2*.tar.gz 2>/dev/null | tail -n +11 | while read -r old; do
            rm -f "$old"
        done
        return 0
    fi

    rm -rf "$tmpdir"
    log_error "Backup failed"
    return 1
}

restore_config() {
    local backup_file="$1"
    [ -n "$backup_file" ] || backup_file="$LATEST_BACKUP"

    if [ ! -f "$backup_file" ]; then
        log_error "No backup found"
        return 1
    fi

    local tmpdir src=""
    tmpdir=$(mktemp -d)
    tar -xzf "$backup_file" -C "$tmpdir" 2>/dev/null || {
        rm -rf "$tmpdir"
        log_error "Backup file is broken"
        return 1
    }

    # network 是当前格式，network.uci 兼容老版本存下来的快照
    [ -f "$tmpdir/network" ] && src="$tmpdir/network"
    [ -n "$src" ] || { [ -f "$tmpdir/network.uci" ] && src="$tmpdir/network.uci"; }

    if [ -n "$src" ]; then
        uci import network < "$src" 2>/dev/null || log_warn "uci import 报错，继续提交"
    else
        rm -rf "$tmpdir"
        log_error "备份里没有 network 配置"
        return 1
    fi

    uci commit network
    rm -rf "$tmpdir"

    log_info "Restored from: $backup_file"
    return 0
}

# 首次安装时调用，把出厂 network 配置存档（不覆盖已有快照）
save_factory() {
    [ -f "$FACTORY_BACKUP" ] && return 0
    local tmpdir
    tmpdir=$(mktemp -d)
    export_network "$tmpdir" || {
        rm -rf "$tmpdir"
        log_warn "Factory snapshot failed: uci export network 输出为空"
        return 1
    }
    if backup_tar "$FACTORY_BACKUP" "$tmpdir"; then
        rm -rf "$tmpdir"
        log_info "Factory network snapshot saved: $FACTORY_BACKUP"
        return 0
    fi
    rm -rf "$tmpdir"
    log_warn "Factory snapshot failed"
    return 1
}

# ---------------------------------------------------------------- 端口发现

# 从 /etc/board.json 读出该机型的面板口（lan + wan），保持原顺序、去重
board_ports() {
    [ -r /etc/board.json ] || return 0
    command_exists jq || return 0

    jq -r '
      [ (.network.lan.ports // [])[]
      , (.network.wan.ports // [])[]
      , ((.network.wan.device // "") | select(. != ""))
      , ((.network.lan.ifname // "") | split(" ") | .[])
      , ((.network.wan.ifname // "") | split(" ") | .[])
      ] | .[] | select(. != "")' /etc/board.json 2>/dev/null | awk '!seen[$0]++'
}

get_physical_ports() {
    local list p
    list=$(board_ports)

    if [ -n "$list" ]; then
        for p in $list; do
            [ -e "/sys/class/net/$p" ] && printf '%s ' "$p"
        done
        echo
        return 0
    fi

    # 没有 board.json（很老的固件）才退回 sysfs 探测
    for iface in /sys/class/net/*; do
        local name
        name=$(basename "$iface")
        case "$name" in
            lo|br-*|veth*|docker*|wg*|tun*|tap*|imq*|ifb*|teql*|gre*|ip6tnl*|sit*|ipip*|ppp*|*.1q|*.1ad)
                continue
                ;;
        esac
        if [ -e "$iface/device" ] || echo "$name" | grep -qE '^(lan|wan|port)[0-9]*$'; then
            printf '%s ' "$name"
        fi
    done
    echo
}

# br-lan 对应的 config device 段索引；没有则返回 1
br_lan_device_index() {
    local i=0 name
    while [ "$i" -lt 32 ]; do
        name=$(uci -q get "network.@device[$i].name") || return 1
        if [ "$name" = "br-lan" ]; then
            echo "$i"
            return 0
        fi
        i=$((i + 1))
    done
    return 1
}

get_lan_ports() {
    local idx ports
    if idx=$(br_lan_device_index); then
        ports=$(uci -q get "network.@device[$idx].ports")
    fi
    if [ -z "$ports" ]; then
        ports=$(uci -q get network.lan.ifname)
    fi
    echo "$ports"
}

get_wan_port() {
    local p
    p=$(uci -q get network.wan.device)
    [ -n "$p" ] || p=$(uci -q get network.wan.ifname)
    echo "$p"
}

# ---------------------------------------------------------------- 状态

get_status() {
    echo "===PORT_MANAGER_STATUS==="
    local all_ports lan_ports wan_port

    all_ports=$(get_physical_ports)
    lan_ports=$(get_lan_ports)
    wan_port=$(get_wan_port)

    # 去掉尾部/重复空白，避免 key=value 里多出空字段
    all_ports=$(printf '%s' "$all_ports" | tr -s ' \t' ' ' | sed 's/^ //;s/ $//')
    lan_ports=$(printf '%s' "$lan_ports" | tr '\n\t' '  ' | tr -s ' ' | sed 's/^ //;s/ $//')
    wan_port=$(printf '%s' "$wan_port" | tr -d '\n\t' | sed 's/ //g')

    echo "all_ports=$all_ports"
    echo "lan_ports=$lan_ports"
    echo "wan_port=$wan_port"

    for port in $all_ports; do
        local role="unused"
        [ "$port" = "$wan_port" ] && role="wan"
        for lp in $lan_ports; do
            [ "$port" = "$lp" ] && role="lan"
        done

        local speed="unknown" carrier="down"
        [ -f "/sys/class/net/$port/speed" ] && speed=$(cat "/sys/class/net/$port/speed" 2>/dev/null)
        if [ -f "/sys/class/net/$port/carrier" ]; then
            [ "$(cat /sys/class/net/$port/carrier 2>/dev/null)" = "1" ] && carrier="up"
        fi

        echo "port_${port}_role=$role"
        echo "port_${port}_speed=$speed"
        echo "port_${port}_carrier=$carrier"
    done

    if [ -f "$ROLLBACK_MARKER" ] || [ -f "$PERSIST_MARKER" ]; then
        echo "pending_rollback=yes"
        echo "rollback_time=$(cat "$ROLLBACK_MARKER" 2>/dev/null || cat "$PERSIST_MARKER" 2>/dev/null)"
    else
        echo "pending_rollback=no"
    fi

    echo "===END_STATUS==="
}

# ---------------------------------------------------------------- 应用

apply_config() {
    local lan_ports="$1"
    local wan_port="$2"
    local lp

    if [ -z "$lan_ports" ] || [ -z "$wan_port" ]; then
        log_error "Missing parameters: lan_ports and wan_port are required"
        return 1
    fi

    if [ "$(echo "$lan_ports" | wc -w)" -lt 1 ]; then
        log_error "At least one LAN port is required"
        return 1
    fi

    for lp in $lan_ports; do
        if [ "$lp" = "$wan_port" ]; then
            log_error "WAN port cannot be the same as LAN port"
            return 1
        fi
    done

    # 端口必须真实存在，写进不存在的网口等于把设备锁在门外
    for lp in $lan_ports $wan_port; do
        if [ ! -e "/sys/class/net/$lp" ]; then
            log_error "网口不存在: $lp"
            return 1
        fi
    done

    if ! acquire_lock "network_config"; then
        log_error "Another network configuration operation is in progress"
        return 1
    fi

    if ! backup_config; then
        release_lock "network_config"
        return 1
    fi

    log_info "Applying port configuration: LAN=$lan_ports WAN=$wan_port"

    # 1. LAN 桥
    local idx
    if idx=$(br_lan_device_index); then
        uci -q delete "network.@device[$idx].ports"
        for lp in $lan_ports; do
            uci add_list "network.@device[$idx].ports=$lp"
        done
        # 已有 devices 段也补一次 type：有的固件里 br-lan 段没有显式 type，
        # 少了它 DSA 机型上 bridge 不会被创建，LAN 直接不通
        uci set "network.@device[$idx].type=bridge"
        uci set network.lan.device='br-lan'
        uci -q delete network.lan.ifname
        uci -q delete network.lan.type
    elif uci -q get network.lan.ifname >/dev/null 2>&1; then
        # 旧语法：interface 自带 ifname + type bridge
        uci set network.lan.ifname="$lan_ports"
        uci set network.lan.type='bridge'
        uci -q delete network.lan.device
    else
        # 既没有 br-lan device 也没有 ifname：新建 device 段
        uci add network device >/dev/null 2>&1
        uci set 'network.@device[-1].name=br-lan'
        uci set 'network.@device[-1].type=bridge'
        for lp in $lan_ports; do
            uci add_list "network.@device[-1].ports=$lp"
        done
        uci set network.lan.device='br-lan'
        uci -q delete network.lan.ifname
        uci -q delete network.lan.type
    fi

    # 2. WAN
    uci set network.wan.device="$wan_port"
    uci -q delete network.wan.ifname

    # 3. WAN6：@wan 别名引用时不用改
    if uci -q get network.wan6 >/dev/null 2>&1; then
        local wan6_device
        wan6_device=$(uci -q get network.wan6.device)
        case "$wan6_device" in
            @wan|'') ;;
            *) uci set network.wan6.device="$wan_port" ;;
        esac
        uci -q delete network.wan6.ifname
    fi

    uci commit network

    # 回滚标记 + 倒计时。落盘一份：倒计时进程活不过重启，
    # 要是改完端口没确认就重启，开机钩子靠它把配置撤回去。
    echo "$(( $(date +%s) + ROLLBACK_SECONDS ))" > "$ROLLBACK_MARKER"
    cp "$ROLLBACK_MARKER" "$PERSIST_MARKER" 2>/dev/null
    rm -f "$CONFIRM_MARKER"

    if command_exists setsid; then
        setsid sh -c 'sleep '"$ROLLBACK_SECONDS"'; [ -f "$1" ] || "$2" rollback >/dev/null 2>&1' \
            sh "$CONFIRM_MARKER" "$0" >/dev/null 2>&1 &
    else
        ( sleep "$ROLLBACK_SECONDS"; [ -f "$CONFIRM_MARKER" ] || "$0" rollback >/dev/null 2>&1 ) >/dev/null 2>&1 &
    fi

    # 重启放独立会话，让调用方先拿到响应；锁交给子进程续持
    detach_with_lock "network_config" sh -c '/etc/init.d/network restart >/dev/null 2>&1'

    log_info "Port configuration applied, network restarting"
    return 0
}

confirm_config() {
    touch "$CONFIRM_MARKER"
    rm -f "$ROLLBACK_MARKER" "$PERSIST_MARKER"
    log_info "Configuration confirmed, rollback cancelled"
    return 0
}

rollback_config() {
    # 正好有人在应用新配置时不插手：那份配置有自己的标记和倒计时
    if ! acquire_lock "network_config"; then
        log_warn "Skip rollback: another network operation is running"
        return 1
    fi
    if restore_config; then
        rm -f "$ROLLBACK_MARKER" "$CONFIRM_MARKER" "$PERSIST_MARKER"
        # 重启必须交给子进程：同步 restart 会把发起这次调用的那个 LuCI 请求一起
        # 打断，界面只会显示「请求失败」，其实配置早就回滚好了。
        # 锁也跟着交给子进程，这里不能再 release，否则重启期间别人能并发改端口。
        detach_with_lock "network_config" sh -c '/etc/init.d/network restart >/dev/null 2>&1'
        log_info "Configuration rolled back"
        return 0
    fi
    release_lock "network_config"
    return 0
}

# 开机钩子（由 /etc/init.d/systools 在 network 启动前调用）：
# 只要还留着未确认的标记，就说明上次改端口后没来得及确认（含直接断电/重启），
# 这时立即撤回到改动前的备份。此时网络还没起来，不需要再 restart。
boot_check() {
    [ -f "$PERSIST_MARKER" ] || return 0

    # 标记里的时间戳已经过期（超过倒计时）或是脏数据，一律按未确认处理
    log_warn "检测到未确认的端口变更，开机自动回滚"
    if restore_config "$LATEST_BACKUP"; then
        rm -f "$ROLLBACK_MARKER" "$CONFIRM_MARKER" "$PERSIST_MARKER"
        log_info "端口配置已在开机阶段回滚"
    else
        # 备份坏了也不能一直卡着标记，否则每次开机都白跑一遍
        rm -f "$ROLLBACK_MARKER" "$PERSIST_MARKER"
        log_error "开机回滚失败：没有可用备份"
    fi
    return 0
}

# 从出厂快照里取端口分配
default_ports_from_factory() {
    [ -f "$FACTORY_BACKUP" ] || return 1

    local tmpdir lan="" wan="" i=0 name
    tmpdir=$(mktemp -d)
    tar -xzf "$FACTORY_BACKUP" -C "$tmpdir" 2>/dev/null || { rm -rf "$tmpdir"; return 1; }

    # 新快照文件名是 network，老快照是 network.uci；uci -c 只认前者
    if [ ! -f "$tmpdir/network" ] && [ -f "$tmpdir/network.uci" ]; then
        mv "$tmpdir/network.uci" "$tmpdir/network"
    fi
    [ -f "$tmpdir/network" ] || { rm -rf "$tmpdir"; return 1; }

    while name=$(uci -q -c "$tmpdir" get "network.@device[$i].name"); do
        if [ "$name" = "br-lan" ]; then
            lan=$(uci -q -c "$tmpdir" get "network.@device[$i].ports")
        fi
        i=$((i + 1))
        [ "$i" -lt 64 ] || break
    done
    [ -n "$lan" ] || lan=$(uci -q -c "$tmpdir" get network.lan.ifname)
    wan=$(uci -q -c "$tmpdir" get network.wan.device)
    [ -n "$wan" ] || wan=$(uci -q -c "$tmpdir" get network.wan.ifname)

    rm -rf "$tmpdir"

    [ -n "$lan" ] && [ -n "$wan" ] || return 1
    echo "$lan|$wan"
}

default_ports_from_board() {
    [ -r /etc/board.json ] || return 1
    command_exists jq || return 1

    local lan wan
    lan=$(jq -r '[(.network.lan.ports // [])[]] | join(" ")' /etc/board.json 2>/dev/null)
    wan=$(jq -r '(.network.wan.device // ((.network.wan.ports // [])[0] // ""))' /etc/board.json 2>/dev/null)

    [ -n "$lan" ] || lan=$(jq -r '(.network.lan.ifname // "")' /etc/board.json 2>/dev/null)
    [ -n "$wan" ] || wan=$(jq -r '(.network.wan.ifname // "")' /etc/board.json 2>/dev/null)

    [ -n "$lan" ] && [ -n "$wan" ] || return 1
    echo "$lan|$wan"
}

# 恢复默认端口：按 board.json -> 出厂快照 的顺序，都拿不到就拒绝
restore_default() {
    local pair lan wan

    if pair=$(default_ports_from_board); then
        :
    elif pair=$(default_ports_from_factory); then
        :
    else
        log_error "无法确定本机默认端口（缺 /etc/board.json 和出厂快照），请在界面手动分配"
        echo "NO_DEFAULT"
        return 1
    fi

    lan=${pair%%|*}
    wan=${pair#*|}

    log_info "Restoring default ports from system config: LAN=$lan WAN=$wan"
    apply_config "$lan" "$wan"
    return $?
}

case "$1" in
    status)       get_status ;;
    apply)        apply_config "$2" "$3" ;;
    restore)
        if ! acquire_lock "network_config"; then
            log_error "Another network configuration operation is in progress"
            exit 1
        fi
        # 恢复完必须应用一次，否则 uci 是旧配置、内核还是新配置
        if restore_config "$2"; then
            detach_with_lock "network_config" sh -c '/etc/init.d/network restart >/dev/null 2>&1'
        else
            release_lock "network_config"
            exit 1
        fi
        ;;
    default)      restore_default ;;
    confirm)      confirm_config ;;
    rollback)     rollback_config ;;
    boot-check)   boot_check ;;
    save-factory) save_factory ;;
    *)
        echo "Usage: $0 {status|apply <lan_ports> <wan_port>|restore [backup_file]|default|confirm|rollback|boot-check|save-factory}"
        exit 1
        ;;
esac
