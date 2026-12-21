#!/bin/sh
# AdGuard Home 管理中心 - DNS 接管模式管理
# 用法：dns_mode.sh apply|revert|status|status-json
# 说明：自动保存和恢复 DNSMasq 原始设置，关闭服务或切换模式时不会破坏上网。

. /usr/share/adguardhome-lite/common.sh

load_conf

ACTION="${1:-apply}"

get_uci() {
    uci -q get "$1" 2>/dev/null
}

# 保存 DNSMasq 的原始设置，仅在尚未保存时执行一次
save_original() {
    [ "$(get_uci "$CONF.main.old_captured")" = "1" ] && return 0

    old_has_port="0"
    old_port="$(get_uci dhcp.@dnsmasq[0].port)"
    [ -n "$old_port" ] && old_has_port="1"

    uci -q set "$CONF.main.old_has_port=$old_has_port"
    uci -q delete "$CONF.main.old_port"
    [ "$old_has_port" = "1" ] && uci -q set "$CONF.main.old_port=$old_port"

    # OpenBox「DNSMasq 转发」接管期间（all / domains），server/noresolv/resolvfile
    # 都不能用插件旧快照覆盖；插件只备份端口。
    if openbox_dnsmasq_active; then
        uci -q delete "$CONF.main.old_has_noresolv"
        uci -q delete "$CONF.main.old_noresolv"
        uci -q delete "$CONF.main.old_has_resolvfile"
        uci -q delete "$CONF.main.old_resolvfile"
        uci -q delete "$CONF.main.old_has_server"
        uci -q delete "$CONF.main.old_server"
        uci -q set "$CONF.main.old_openbox=1"
    else
        uci -q delete "$CONF.main.old_openbox"

        old_has_noresolv="0"
        old_noresolv="$(get_uci dhcp.@dnsmasq[0].noresolv)"
        [ -n "$old_noresolv" ] && old_has_noresolv="1"

        old_has_resolvfile="0"
        old_resolvfile="$(get_uci dhcp.@dnsmasq[0].resolvfile)"
        [ -n "$old_resolvfile" ] && old_has_resolvfile="1"

        old_has_server="0"
        old_servers="$(get_uci dhcp.@dnsmasq[0].server)"
        [ -n "$old_servers" ] && old_has_server="1"

        uci -q set "$CONF.main.old_has_noresolv=$old_has_noresolv"
        uci -q delete "$CONF.main.old_noresolv"
        [ "$old_has_noresolv" = "1" ] && uci -q set "$CONF.main.old_noresolv=$old_noresolv"

        uci -q set "$CONF.main.old_has_resolvfile=$old_has_resolvfile"
        uci -q delete "$CONF.main.old_resolvfile"
        [ "$old_has_resolvfile" = "1" ] && uci -q set "$CONF.main.old_resolvfile=$old_resolvfile"

        uci -q set "$CONF.main.old_has_server=$old_has_server"
        uci -q delete "$CONF.main.old_server"
        if [ "$old_has_server" = "1" ]; then
            for _s in $old_servers; do
                uci -q add_list "$CONF.main.old_server=$_s"
            done
        fi
    fi

    uci -q set "$CONF.main.old_captured=1"
    uci -q commit "$CONF" 2>/dev/null
}

# 恢复 DNSMasq 原始设置，并清除保存的备份值
restore_original() {
    [ "$(get_uci "$CONF.main.old_captured")" = "1" ] || return 0

    # OpenBox 接管 DNSMasq 期间只还原端口，绝不改写 server/noresolv/resolvfile
    _restore_port_only=0
    [ "$(get_uci "$CONF.main.old_openbox")" = "1" ] && _restore_port_only=1
    openbox_dnsmasq_active && _restore_port_only=1

    if [ "$(get_uci "$CONF.main.old_has_port")" = "1" ]; then
        uci -q set "dhcp.@dnsmasq[0].port=$(get_uci "$CONF.main.old_port")"
    else
        uci -q delete dhcp.@dnsmasq[0].port
    fi

    if [ "$_restore_port_only" = "0" ]; then
        if [ "$(get_uci "$CONF.main.old_has_noresolv")" = "1" ]; then
            uci -q set "dhcp.@dnsmasq[0].noresolv=$(get_uci "$CONF.main.old_noresolv")"
        else
            uci -q delete dhcp.@dnsmasq[0].noresolv
        fi

        if [ "$(get_uci "$CONF.main.old_has_resolvfile")" = "1" ]; then
            uci -q set "dhcp.@dnsmasq[0].resolvfile=$(get_uci "$CONF.main.old_resolvfile")"
        else
            uci -q delete dhcp.@dnsmasq[0].resolvfile
        fi

        uci -q delete dhcp.@dnsmasq[0].server
        if [ "$(get_uci "$CONF.main.old_has_server")" = "1" ]; then
            for _s in $(get_uci "$CONF.main.old_server"); do
                uci -q add_list "dhcp.@dnsmasq[0].server=$_s"
            done
        fi
    fi

    uci -q commit dhcp 2>/dev/null

    uci -q delete "$CONF.main.old_captured"
    uci -q delete "$CONF.main.old_has_port"
    uci -q delete "$CONF.main.old_port"
    uci -q delete "$CONF.main.old_has_noresolv"
    uci -q delete "$CONF.main.old_noresolv"
    uci -q delete "$CONF.main.old_has_resolvfile"
    uci -q delete "$CONF.main.old_resolvfile"
    uci -q delete "$CONF.main.old_has_server"
    uci -q delete "$CONF.main.old_server"
    uci -q delete "$CONF.main.old_openbox"
    uci -q commit "$CONF" 2>/dev/null
}

# 仅清除保存的备份值，不改动 DNSMasq 当前设置
clear_original() {
    uci -q delete "$CONF.main.old_captured"
    uci -q delete "$CONF.main.old_has_port"
    uci -q delete "$CONF.main.old_port"
    uci -q delete "$CONF.main.old_has_noresolv"
    uci -q delete "$CONF.main.old_noresolv"
    uci -q delete "$CONF.main.old_has_resolvfile"
    uci -q delete "$CONF.main.old_resolvfile"
    uci -q delete "$CONF.main.old_has_server"
    uci -q delete "$CONF.main.old_server"
    uci -q delete "$CONF.main.old_openbox"
    uci -q commit "$CONF" 2>/dev/null
}

# OpenBox 接管 DNSMasq 期间，清理历史快照中的上游字段：
# 旧快照可能记录着早已下线的 Clash 端口（如 127.0.0.1#7874），还原时会覆盖 OpenBox 或用户上游。
openbox_sanitize_snapshot() {
    openbox_dnsmasq_active || return 0
    [ "$(get_uci "$CONF.main.old_captured")" = "1" ] || return 0
    [ "$(get_uci "$CONF.main.old_openbox")" = "1" ] && return 0
    [ -z "$(get_uci "$CONF.main.old_has_noresolv")" ] && \
        [ -z "$(get_uci "$CONF.main.old_has_resolvfile")" ] && \
        [ -z "$(get_uci "$CONF.main.old_has_server")" ] && return 0

    uci -q delete "$CONF.main.old_has_noresolv"
    uci -q delete "$CONF.main.old_noresolv"
    uci -q delete "$CONF.main.old_has_resolvfile"
    uci -q delete "$CONF.main.old_resolvfile"
    uci -q delete "$CONF.main.old_has_server"
    uci -q delete "$CONF.main.old_server"
    uci -q set "$CONF.main.old_openbox=1"
    uci -q commit "$CONF" 2>/dev/null
    log_event warn openbox_snapshot_sanitized "检测到 OpenBox 接管 DNSMasq，已清理插件旧快照中的上游字段，避免覆盖 OpenBox 或用户上游。"
}

# OpenBox「DNSMasq 转发」下保证 DNSMasq 链路仍生效：
# - all     ：上游必须指向 OpenBox 内核（noresolv=1 + server=127.0.0.1#端口）；
# - domains ：conf-dir 里要有 OpenBox 的按域名转发规则，且 DNSMasq 默认上游不能被旧快照改死。
# 仅在 OpenBox 内核运行且端口在监听时修复，OpenBox 停止时不动 DNSMasq。
openbox_sync_dnsmasq() {
    [ "$dns_mode" = "takeover" ] || return 0
    openbox_installed || return 0

    _ob_mode="$(openbox_dns_mode)"
    case "$_ob_mode" in
        hijack|tun|redirect|iptables|nftables)
            log_event warn openbox_dns_conflict "OpenBox 当前使用「$_ob_mode」DNS 接管方式，会与「接管 53 端口」冲突；请把 OpenBox 的 DNS 接管改为「DNSMasq 转发」。"
            return 0
            ;;
    esac

    openbox_dnsmasq_active || return 0
    openbox_core_running || return 0
    _ob_up="$(openbox_dns_port)"
    port_listening "$_ob_up" || return 0

    # 清理指向失效本机端口的默认上游（普通条目及 /#/、/./ 通配条目）：
    # 例如从插件「上游」模式切回后残留的 /#/127.0.0.1#5333，或旧 Clash 的 127.0.0.1#7874。
    # 带域名的转发规则（但非 /#/、/./）和外部上游一律保留。
    _ob_pre=0
    _ob_all="$(get_uci dhcp.@dnsmasq[0].server)"
    _ob_kept=""
    for _s in $_ob_all; do
        _drop=0
        case "$_s" in
            '/#/'*|'/./'*) _addr="${_s#/*/}" ;;
            */*) _addr="" ;;
            *) _addr="$_s" ;;
        esac
        if [ -n "$_addr" ]; then
            case "$_addr" in
                127.0.0.1#*|::1#*|localhost#*)
                    _p="${_addr##*#}"
                    case "$_p" in
                        ''|*[!0-9]*) _drop=1 ;;
                        *) port_listening "$_p" || _drop=1 ;;
                    esac
                    ;;
                127.0.0.1|::1|localhost)
                    port_listening 53 || _drop=1
                    ;;
            esac
        fi
        if [ "$_drop" = "1" ]; then
            _ob_pre=1
        else
            _ob_kept="$_ob_kept $_s"
        fi
    done
    if [ "$_ob_pre" = "1" ]; then
        uci -q delete dhcp.@dnsmasq[0].server
        for _s in $_ob_kept; do
            uci -q add_list "dhcp.@dnsmasq[0].server=$_s"
        done
        uci -q commit dhcp 2>/dev/null
        log_event warn openbox_upstream_repaired "OpenBox 接管 DNSMasq 期间，已清理指向失效本机端口的默认上游（原值：$_ob_all）。"
        restart_dnsmasq
        sleep 1
    fi

    if [ "$(openbox_dns_plan)" = "domains" ]; then
        _ob_changed=0
        _ob_fwd="$(openbox_forward_file)"
        _ob_src="$OPENBOX_DATA/dnsmasq-forward.conf"
        if [ -s "$_ob_src" ]; then
            if [ ! -s "$_ob_fwd" ] || ! cmp -s "$_ob_src" "$_ob_fwd" 2>/dev/null; then
                mkdir -p "$(dirname "$_ob_fwd")" 2>/dev/null
                if cp -f "$_ob_src" "$_ob_fwd" 2>/dev/null; then
                    _ob_changed=1
                    log_event warn openbox_forward_repaired "DNSMasq 配置目录缺少 OpenBox 按域名转发规则，已恢复：$_ob_fwd"
                fi
            fi
        elif [ ! -s "$_ob_fwd" ]; then
            log_event warn openbox_forward_missing "OpenBox 为按域名分流，但找不到转发规则（$_ob_fwd 与 $_ob_src 均不存在）。"
        fi

        if ! openbox_default_upstream_ok; then
            _ob_srv="$(get_uci dhcp.@dnsmasq[0].server)"
            _ob_kept=""
            for _s in $_ob_srv; do
                case "$_s" in
                    */*) _ob_kept="$_ob_kept $_s" ;;
                    127.0.0.1#*|::1#*|localhost#*) ;;
                    *) _ob_kept="$_ob_kept $_s" ;;
                esac
            done
            uci -q delete dhcp.@dnsmasq[0].server
            for _s in $_ob_kept; do
                uci -q add_list "dhcp.@dnsmasq[0].server=$_s"
            done
            uci -q set dhcp.@dnsmasq[0].noresolv=0
            if [ -s /tmp/resolv.conf.d/resolv.conf.auto ]; then
                uci -q set dhcp.@dnsmasq[0].resolvfile=/tmp/resolv.conf.d/resolv.conf.auto
            fi
            uci -q commit dhcp 2>/dev/null
            _ob_changed=1
            log_event warn openbox_upstream_repaired "OpenBox 为按域名分流，但 DNSMasq 默认上游被改成不可用（noresolv=1，server：$_ob_srv），已回退到原有上游。"
        fi

        if [ "$_ob_changed" = "1" ]; then
            restart_dnsmasq
            sleep 1
        fi
        return 0
    fi

    _ob_nr="$(get_uci dhcp.@dnsmasq[0].noresolv)"
    _ob_srv="$(get_uci dhcp.@dnsmasq[0].server)"
    if [ "$_ob_nr" = "1" ] && echo "$_ob_srv" | grep -q "127.0.0.1#$_ob_up"; then
        return 0
    fi

    uci -q set dhcp.@dnsmasq[0].noresolv=1
    # 去掉指向失效本机端口的默认上游，保留带域名前缀的转发规则
    _ob_kept=""
    for _s in $_ob_srv; do
        case "$_s" in
            "127.0.0.1#$_ob_up") ;;
            127.0.0.1#*|::1#*|localhost#*)
                case "$_s" in
                    */*) _ob_kept="$_ob_kept $_s" ;;
                esac
                ;;
            *) _ob_kept="$_ob_kept $_s" ;;
        esac
    done
    uci -q delete dhcp.@dnsmasq[0].server
    for _s in $_ob_kept; do
        uci -q add_list "dhcp.@dnsmasq[0].server=$_s"
    done
    uci -q add_list "dhcp.@dnsmasq[0].server=127.0.0.1#$_ob_up"
    uci -q commit dhcp 2>/dev/null
    restart_dnsmasq
    sleep 1
    log_event warn openbox_upstream_repaired "DNSMasq 上游未指向 OpenBox（原值：$_ob_srv），已恢复为 127.0.0.1#$_ob_up 且 noresolv=1。"
}

# 修改 AdGuard Home 配置文件中的 DNS 端口，并确认写入成功
patch_agh_port() {
    [ -s "$configpath" ] || return 0

    yaml_set_scalar "$configpath" "port" "$dnsport" || return 1
    grep -q "^  port: $dnsport$" "$configpath" || return 1
    return 0
}

# 强制 DNSMasq 监听指定端口，并确认 UCI 实际写入成功
set_dnsmasq_port() {
    _want_port="$1"
    uci -q set "dhcp.@dnsmasq[0].port=$_want_port" || return 1
    uci -q commit dhcp 2>/dev/null || return 1
    [ "$(get_uci dhcp.@dnsmasq[0].port)" = "$_want_port" ]
}

# 接管失败时恢复 DNSMasq 并标记未应用，避免半接管导致断网
cancel_dns_mode_apply() {
    log_msg "$1"
    restore_original
    dhcp_option_restore
    dns_redirect_restore
    uci -q set "$CONF.main.mode_applied=none"
    uci -q commit "$CONF" 2>/dev/null
    return 1
}

# 接管 53 / PassWall 前置时 DNSMasq 被移到 1745，不再把自己作为 DNS 下发给 DHCP 客户端，
# 客户端会「拿到 IP 但上不了网」。这里给每个启用的 DHCP 服务段补一条 option 6，
# 指向该网段自身接口的地址；只删除自己补的那条，用户手动配置的保持不动。
# 记录格式为「段名|6,IP」，旧版本只有「6,IP」时按 lan 处理。

# 列出所有 DHCP 服务段（dnsmasq / odhcpd 段的类型不是 dhcp，不会被选中）
dhcp_sections() {
    uci -q show dhcp 2>/dev/null | sed -n 's/^dhcp\.\([^.]*\)=dhcp$/\1/p'
}

# 取 DHCP 段对应接口的 IPv4 地址（该网段的网关地址）
dhcp_section_dns_ip() {
    _if="$(get_uci "dhcp.$1.interface")"
    [ -n "$_if" ] || return 0

    _ip="$(get_uci "network.$_if.ipaddr")"
    _ip="${_ip%%/*}"
    if [ -z "$_ip" ] && have_cmd jsonfilter; then
        _ip="$(ubus call "network.interface.$_if" status 2>/dev/null | jsonfilter -e '@["ipv4-address"][0].address' 2>/dev/null)"
    fi
    if [ -z "$_ip" ]; then
        _dev="$(get_uci "network.$_if.device")"
        [ -n "$_dev" ] || _dev="br-$_if"
        _ip="$(ip -4 addr show dev "$_dev" 2>/dev/null | awk '/inet /{print $2; exit}' | cut -d/ -f1)"
    fi
    echo "$_ip"
}

dhcp_option_present() {
    for _o in $(get_uci "dhcp.$1.dhcp_option"); do
        [ "$_o" = "$2" ] && return 0
    done
    return 1
}

# 段内是否已有其它 6, 开头的 DNS 下发（排除指定值）
dhcp_option_has_dns() {
    _excl="$2"
    for _o in $(get_uci "dhcp.$1.dhcp_option"); do
        case "$_o" in
            6,*) [ "$_o" = "$_excl" ] || return 0 ;;
        esac
    done
    return 1
}

# 兼容旧格式：单值「6,IP」视为 lan 段
added_dhcp_pairs() {
    for _a in $(get_uci "$CONF.main.added_dhcp_option"); do
        case "$_a" in
            *'|'*) echo "$_a" ;;
            *) echo "lan|$_a" ;;
        esac
    done
}

dhcp_option_add() {
    _old_raw="$(get_uci "$CONF.main.added_dhcp_option")"
    _old="$(added_dhcp_pairs)"
    _new=""
    _changed="0"

    for _sec in $(dhcp_sections); do
        [ "$(get_uci "dhcp.$_sec.ignore")" = "1" ] && continue
        _ip="$(dhcp_section_dns_ip "$_sec")"
        [ -n "$_ip" ] || continue
        _want="6,$_ip"
        _key="$_sec|$_want"

        # 该段之前是否由插件补过
        _owned=""
        for _p in $_old; do
            case "$_p" in
                "$_sec|"*) _owned="${_p#*|}" ;;
            esac
        done

        if [ -n "$_owned" ]; then
            if [ "$_owned" = "$_want" ]; then
                # 用户后来自己配了别的 6, 选项时让位，撤掉插件补的
                if dhcp_option_has_dns "$_sec" "$_owned"; then
                    uci -q del_list "dhcp.$_sec.dhcp_option=$_owned" 2>/dev/null
                    _changed="1"
                    log_msg "检测到 $_sec 已有手动配置的 DNS 下发，已移除插件补的那条。"
                    continue
                fi
                _new="$_new $_key"
                continue
            fi
            # 该段地址变化：先撤旧值
            uci -q del_list "dhcp.$_sec.dhcp_option=$_owned" 2>/dev/null
            _changed="1"
        fi

        if dhcp_option_has_dns "$_sec" ""; then
            log_msg "检测到 $_sec 已有 DHCP DNS 下发，保持不动。"
            continue
        fi
        if dhcp_option_present "$_sec" "$_want"; then
            _new="$_new $_key"
            continue
        fi

        uci -q add_list "dhcp.$_sec.dhcp_option=$_want" || continue
        _new="$_new $_key"
        _changed="1"
        log_msg "已为 $_sec 自动下发 DNS（$_want）。"
    done

    # 清理已经不在接管范围内的旧记录（段被删除或改为不接管）
    for _p in $_old; do
        case " $_new " in *" $_p "*) continue ;; esac
        _sec="${_p%%|*}"
        _val="${_p#*|}"
        uci -q get "dhcp.$_sec" >/dev/null 2>&1 || continue
        uci -q del_list "dhcp.$_sec.dhcp_option=$_val" 2>/dev/null
        _changed="1"
    done

    # 记录没变化时不重写 UCI，避免每次应用都产生一次闪存写入；
    # 旧格式（只有 6,IP）会在这次比较中触发一次迁移写入
    if [ "$(echo $_new)" != "$(echo $_old_raw)" ]; then
        uci -q delete "$CONF.main.added_dhcp_option"
        for _p in $_new; do
            uci -q add_list "$CONF.main.added_dhcp_option=$_p"
        done
        uci -q commit "$CONF" 2>/dev/null
    fi

    if [ "$_changed" = "1" ]; then
        uci -q commit dhcp 2>/dev/null
        log_msg "已更新 DHCP DNS 下发，避免客户端拿到 IP 却无法解析。"
        restart_dnsmasq
        sleep 1
    fi
    return 0
}

dhcp_option_restore() {
    _changed="0"
    for _p in $(get_uci "$CONF.main.added_dhcp_option"); do
        case "$_p" in
            *'|'*) _sec="${_p%%|*}"; _val="${_p#*|}" ;;
            *) _sec="lan"; _val="$_p" ;;
        esac
        uci -q get "dhcp.$_sec" >/dev/null 2>&1 || continue
        uci -q del_list "dhcp.$_sec.dhcp_option=$_val" 2>/dev/null
        _changed="1"
    done
    uci -q delete "$CONF.main.added_dhcp_option"
    uci -q commit "$CONF" 2>/dev/null

    if [ "$_changed" = "1" ]; then
        uci -q commit dhcp 2>/dev/null
        log_msg "已移除插件自动下发的 DHCP DNS。"
    fi
    return 0
}

# KuWrt / iStoreOS 25.12 的 DNSMasq 内置「DNS 劫持」（dns_redirect=1）会以 -105 优先级
# 把所有 53 查询送到 DNSMasq(1745)，抢在接管规则之前，导致客户端查询绕过 AdGuard Home。
# 接管 53 / PassWall 前置时关闭它并记录，停止/切换/卸载时还原。
dns_redirect_disable() {
    [ "$(get_uci dhcp.@dnsmasq[0].dns_redirect)" = "1" ] || return 0
    uci -q set "$CONF.main.added_dns_redirect=1"
    uci -q set dhcp.@dnsmasq[0].dns_redirect=0
    uci -q commit dhcp 2>/dev/null
    uci -q commit "$CONF" 2>/dev/null
    log_msg "已关闭 DNSMasq 内置的 DNS 劫持（dns_redirect），避免客户端查询绕过 AdGuard Home。"
    restart_dnsmasq
    sleep 1
}

dns_redirect_restore() {
    [ "$(get_uci "$CONF.main.added_dns_redirect")" = "1" ] || return 0
    uci -q set dhcp.@dnsmasq[0].dns_redirect=1
    uci -q delete "$CONF.main.added_dns_redirect"
    uci -q commit dhcp 2>/dev/null
    uci -q commit "$CONF" 2>/dev/null
    log_msg "已恢复 DNSMasq 内置的 DNS 劫持（dns_redirect）。"
    restart_dnsmasq
    sleep 1
}

# 接管 53 端口模式：Clash 的 DNS 劫持会把设备的 53 查询直接拽到 DNSMasq（1745），
# 从而绕过 AdGuard Home。这里在它的 dstnat 规则之前（priority -101）再加一条
# 重定向，把局域网设备的 DNS 查询统一收回路由器 53 端口，交给 AdGuard Home 过滤。
AGH_NFT_FILE="/etc/nftables.d/30-adguardhome-lite-dns.nft"

# IPv6 仅排除 WAN 默认路由接口，其余接口（LAN/访客/IoT）全部纳入接管
agh_nft_wan_iface() {
    _if="$(ip -6 route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
    [ -n "$_if" ] || _if="$(uci -q get network.wan.device 2>/dev/null)"
    [ -n "$_if" ] || _if="$(uci -q get network.wan.ifname 2>/dev/null)"
    [ -n "$_if" ] || _if="wan"
    echo "$_if"
}

# 只有 fw4 的 nft 表存在时才校验重定向规则；
# fw3 或没有 nft 的固件不做这项判断，避免每次应用都被误判为未生效。
agh_nft_supported() {
    have_cmd nft || return 1
    nft list table inet fw4 >/dev/null 2>&1
}

agh_nft_rule_present() {
    have_cmd nft || return 1
    _rules="$(nft list chain inet fw4 agh_dns_redirect 2>/dev/null)" || return 1
    echo "$_rules" | grep -q 'DNS Redirect v4' || return 1
    echo "$_rules" | grep -q 'DNS Redirect v6' || return 1
    # PassWall 模式不写排除规则，检查时也跳过
    [ "$dns_mode" = "passwall" ] && return 0
    # 配置了排除项就必须真的存在对应规则，否则会误判为已生效
    [ -n "$(bypass_ifaces)" ] && {
        echo "$_rules" | grep -q 'AGH bypass iface to-dnsmasq' || return 1
        echo "$_rules" | grep -q 'AGH bypass iface direct' || return 1
    }
    bypass_clients
    [ -n "$BYPASS_V4" ] && {
        echo "$_rules" | grep -q 'AGH bypass client v4 to-dnsmasq' || return 1
        echo "$_rules" | grep -q 'AGH bypass client v4 direct' || return 1
    }
    [ -n "$BYPASS_V6" ] && {
        echo "$_rules" | grep -q 'AGH bypass client v6 to-dnsmasq' || return 1
        echo "$_rules" | grep -q 'AGH bypass client v6 direct' || return 1
    }
    return 0
}

# 排除规则的 nft 片段：命中的查询直接交给 DNSMasq（接管模式下固定 1745），
# 不进入 AdGuard Home。问路由器本机的查询重定向给 DNSMasq，其余查询直接放行，
# 既不会被 Clash 的 DNS 劫持带走，也不会把排除变成另一种全局劫持。
agh_nft_bypass_lines() {
    _lines=""

    _ifs="$(bypass_ifaces)"
    if [ -n "$_ifs" ]; then
        _set=""
        for _i in $_ifs; do _set="$_set\"$_i\", "; done
        _set="${_set%, }"
        _lines="    iifname { $_set } meta l4proto { tcp, udp } th dport 53 fib daddr type local redirect to :1745 comment \"AGH bypass iface to-dnsmasq\"
    iifname { $_set } meta l4proto { tcp, udp } th dport 53 accept comment \"AGH bypass iface direct\"
"
    fi

    bypass_clients
    if [ -n "$BYPASS_V4" ]; then
        _set=""
        for _c in $BYPASS_V4; do _set="$_set$_c, "; done
        _set="${_set%, }"
        _lines="${_lines}    meta nfproto ipv4 ip saddr { $_set } meta l4proto { tcp, udp } th dport 53 fib daddr type local redirect to :1745 comment \"AGH bypass client v4 to-dnsmasq\"
    meta nfproto ipv4 ip saddr { $_set } meta l4proto { tcp, udp } th dport 53 accept comment \"AGH bypass client v4 direct\"
"
    fi
    if [ -n "$BYPASS_V6" ]; then
        _set=""
        for _c in $BYPASS_V6; do _set="$_set$_c, "; done
        _set="${_set%, }"
        _lines="${_lines}    meta nfproto ipv6 ip6 saddr { $_set } meta l4proto { tcp, udp } th dport 53 fib daddr type local redirect to :1745 comment \"AGH bypass client v6 to-dnsmasq\"
    meta nfproto ipv6 ip6 saddr { $_set } meta l4proto { tcp, udp } th dport 53 accept comment \"AGH bypass client v6 direct\"
"
    fi

    printf '%s' "$_lines"
}

agh_nft_reload() {
    # 注意：部分固件（如 iStoreOS 24.10）的 `fw4 reload` 不会重建整份规则集，
    # 必须走 /etc/init.d/firewall restart 才能让新增/删除的链真正生效。
    if [ -x /etc/init.d/firewall ]; then
        _out=$(/etc/init.d/firewall restart 2>&1)
    elif have_cmd fw4; then
        _out=$(fw4 restart 2>&1)
    else
        return 0
    fi

    if [ $? -ne 0 ]; then
        log_msg "防火墙重载失败：$(echo "$_out" | tail -n 2 | tr '\n' ' ')"
        return 1
    fi
    return 0
}

agh_nft_ensure() {
    [ -d /etc/nftables.d ] || return 0
    have_cmd nft || return 0

    _wan="$(agh_nft_wan_iface)"
    # PassWall 模式不写排除规则：排除的客户端直接落到 PassWall 自己的劫持上，
    # 仍然走 PassWall DNS 分流，只是不经过 AdGuard Home 过滤。
    _bypass=""
    [ "$dns_mode" = "passwall" ] || _bypass="$(agh_nft_bypass_lines)"
    # PassWall 的 DNS 劫持链优先级为 -101，这里必须再靠前一位（-102），
    # 否则同一优先级下谁先生效不确定，查询可能被 PassWall 抢走。
    _prio="-101"
    [ "$dns_mode" = "passwall" ] && _prio="-102"
    _want="# AdGuard Home 管理中心：接管 53 端口时启用，避免被 Clash / PassWall 的 DNS 劫持绕过。
chain agh_dns_redirect {
    type nat hook prerouting priority $_prio; policy accept;
${_bypass}
    meta nfproto ipv4 ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } meta l4proto { tcp, udp } th dport 53 counter redirect to :53 comment \"AdGuard Home DNS Redirect v4\"
    meta nfproto ipv6 iifname != \"$_wan\" meta l4proto { tcp, udp } th dport 53 counter redirect to :53 comment \"AdGuard Home DNS Redirect v6\"
}"

    # 规则写进 /etc/nftables.d 后会被 fw4 整份加载，语法错误会直接拖垮防火墙，
    # 所以先在临时表里用 nft -c 校验，失败就保持原规则不动。
    _check="/tmp/agh_nft_check.$$"
    {
        printf 'table inet agh_check {\n'
        printf '%s\n' "$_want"
        printf '}\n'
    } > "$_check"
    if ! nft -c -f "$_check" >/dev/null 2>&1; then
        log_msg "DNS 重定向规则校验失败（排除接口或客户端写法有误），已跳过本次更新。"
        rm -f "$_check"
        return 1
    fi
    rm -f "$_check"

    _changed="0"
    if [ ! -f "$AGH_NFT_FILE" ] || [ "$(cat "$AGH_NFT_FILE")" != "$_want" ]; then
        printf '%s\n' "$_want" > "$AGH_NFT_FILE"
        _changed="1"
    fi

    # 文件变化或规则不完整时都必须重载，否则旧链不会更新
    if [ "$_changed" = "0" ] && agh_nft_rule_present; then
        return 0
    fi

    # 链已存在但声明（优先级/规则）变化时，restart 会报
    # 「Chain already exists ... with different declaration」并整份规则不重建，
    # 必须先删掉旧链，让 fw4 按新文件重新创建。
    if [ "$_changed" = "1" ]; then
        nft delete chain inet fw4 agh_dns_redirect 2>/dev/null
    fi
    agh_nft_reload
    agh_nft_rule_present && return 0

    sleep 1
    agh_nft_reload
    if ! agh_nft_rule_present; then
        log_msg "DNS 重定向规则未生效：Clash 的劫持可能仍会绕过 AdGuard Home，请检查防火墙状态。"
    fi
}

agh_nft_clear() {
    _had="0"
    [ -f "$AGH_NFT_FILE" ] && _had="1"
    rm -f "$AGH_NFT_FILE"

    # 文件删掉后链可能还留在内核里，直接删掉我们的链，避免残留空链
    if have_cmd nft && nft list chain inet fw4 agh_dns_redirect >/dev/null 2>&1; then
        nft delete chain inet fw4 agh_dns_redirect 2>/dev/null && _had="1"
    fi

    [ "$_had" = "1" ] && agh_nft_reload
    return 0
}

# 判断当前 DNSMasq 是否已经是目标模式
mode_is_applied() {
    [ "$mode_applied" = "$dns_mode" ] || return 1

    case "$dns_mode" in
        upstream)
            [ "$(dnsmasq_port)" = "53" ] || return 1
            [ "$(get_uci dhcp.@dnsmasq[0].noresolv)" = "1" ] || return 1
            echo "$(get_uci dhcp.@dnsmasq[0].server)" | grep -q '127.0.0.1#5333' || return 1
            ;;
        takeover)
            [ "$(dnsmasq_port)" = "1745" ] || return 1
            # 规则可能被防火墙重载或固件脚本清掉，缺失时重新应用，避免静默失去过滤
            agh_nft_supported && { agh_nft_rule_present || return 1; }
            # OpenBox「DNSMasq 转发」下还要确认上游没被旧快照/重启改回 WAN 或 Clash
            openbox_upstream_ok || return 1
            ;;
        passwall)
            [ "$(dnsmasq_port)" = "1745" ] || return 1
            # 收回 53 的规则优先级必须高于 PassWall，规则缺失就重新应用
            agh_nft_supported && { agh_nft_rule_present || return 1; }
            ;;
        openclash)
            openclash_forward_present || return 1
            grep -q "^  port: $dnsport$" "$configpath" || return 1
            # DNSMasq 永远保持 53，绝不跟随劫持端口（避免与 Clash 的 7874 抢端口）
            _dp="$(get_uci dhcp.@dnsmasq[0].port)"
            [ -n "$_dp" ] || _dp="53"
            [ "$_dp" = "53" ] || return 1
            ;;
        clashfirst)
            grep -q "^  port: $dnsport$" "$configpath" || return 1
            [ "$(dnsmasq_port)" = "53" ] || return 1
            # 未安装 Clash 时无法自动写上游，只要端口正确就视为已应用
            if uci -q get openclash.config >/dev/null 2>&1; then
                [ -n "$(get_uci "$CONF.main.oc_agh_sid")" ] || return 1
            fi
            ;;
        none)
            ;;
    esac
    return 0
}

mode_name() {
    case "$dns_mode" in
        takeover) echo "接管 53 端口模式（DNSMasq 移至 1745）" ;;
        passwall) echo "PassWall 前置模式（AGH 53 → PassWall DNS 分流）" ;;
        openclash) echo "Clash 串联模式（已下线）" ;;
        clashfirst) echo "Clash 前置模式（Clash 7874 → AdGuard Home 5335 → 真实 DNS）" ;;
        none) echo "仅面板模式（不接管 DNS）" ;;
        *) echo "DNSMasq 上游模式（AdGuard Home 监听 5333）" ;;
    esac
}

apply_mode() {
    case "$dns_mode" in
        upstream|takeover|none|openclash|clashfirst|passwall) ;;
        *) dns_mode="upstream" ;;
    esac

    # 「Clash 串联」已下线：Clash 写入 dnsmasq 的默认上游排在 conf-dir 前面，
    # strict-order 下查询会被 Clash 先应答，AdGuard Home 实际收不到查询。
    if [ "$dns_mode" = "openclash" ]; then
        log_msg "「Clash 串联」模式已下线（过滤会被 Clash 抢先应答），已切换为「接管 53 端口」。"
        openclash_forward_del
        uci -q set "$CONF.main.dns_mode=takeover"
        uci -q commit "$CONF" 2>/dev/null
        dns_mode="takeover"
        dnsport="53"
    fi

    if ! uci -q get dhcp.@dnsmasq[0] >/dev/null 2>&1; then
        log_msg "未找到 DNSMasq 配置，跳过 DNS 接管设置。"
        patch_agh_port
        uci -q set "$CONF.main.mode_applied=$dns_mode"
        uci -q commit "$CONF" 2>/dev/null
        return 0
    fi

    if [ "$dns_mode" = "takeover" ] || [ "$dns_mode" = "passwall" ]; then
        agh_nft_ensure
    else
        agh_nft_clear
    fi

    # DNSMasq 在 1745 时不会自动下发 DNS，需要给 LAN 的 DHCP 补 option 6；
    # 不再接管时只撤掉插件自己补的那条。
    case "$dns_mode" in
        takeover|passwall)
            dhcp_option_add
            dns_redirect_disable
            ;;
        *)
            dhcp_option_restore
            dns_redirect_restore
            ;;
    esac

    # 上游与接管方式绑定，模式未变时也可能需要纠正（如 PassWall 被关闭后
    # 上游仍指向其已失效的端口），因此每次 apply 都对齐一次。
    sync_agh_upstream

    # OpenBox 协同：先清掉旧快照里会覆盖 OpenBox 的残留上游字段，
    # 再确认 DNSMasq 上游仍指向运行中的 OpenBox（否则静默失去 FakeIP/分流）。
    openbox_sanitize_snapshot
    openbox_sync_dnsmasq

    if mode_is_applied; then
        if ! patch_agh_port; then
            log_msg "无法写入 AdGuard Home DNS 端口，正在恢复 DNSMasq 设置..."
            revert_mode
            return 1
        fi
        log_msg "DNS 接管方式未变化：$(mode_name)，跳过 DNSMasq 修改。"
        return 0
    fi

    # 从「Clash 前置」切到其它模式时，必须先把 Clash 上游还原，
    # 否则 Clash 仍指向 AdGuard Home，而 AdGuard Home 又转给 Clash，形成查询环。
    if [ "$mode_applied" = "clashfirst" ] && [ "$dns_mode" != "clashfirst" ]; then
        clashfirst_clash_restore
        clashfirst_clash_refresh &
    fi

    # 先恢复原始状态，再基于原始状态应用新模式，保证来回切换不叠加。
    # Clash 串联模式不长期接管 DNSMasq 设置，因此不保存/恢复原始值。
    if [ "$dns_mode" = "openclash" ]; then
        [ "$mode_applied" = "openclash" ] || restore_original
    else
        restore_original
        save_original
    fi

    # 端口写入失败时立即取消接管，避免 DNSMasq 与 AdGuard Home 端口不一致导致断网
    if ! patch_agh_port; then
        cancel_dns_mode_apply "无法将 AdGuard Home DNS 端口写为 $dnsport，已取消本次 DNS 接管。"
        return 1
    fi

    case "$dns_mode" in
        upstream)
            if ! set_dnsmasq_port 53; then
                cancel_dns_mode_apply "无法将 DNSMasq 端口写为 53，已取消本次 DNS 接管。"
                return 1
            fi
            # 保留用户自定义的域名转发（server=/domain/ip），只把默认上游换成本机 AGH，
            # 避免像以前一样删掉所有 server 规则，影响其它服务或企业内部域名。
            _kept_servers=""
            for _s in $(get_uci dhcp.@dnsmasq[0].server); do
                case "$_s" in
                    "127.0.0.1#53"|"127.0.0.1#5333"|"127.0.0.1#$clash_dns_port"|"/#/127.0.0.1#5333"|"/./127.0.0.1#5333")
                        continue
                        ;;
                esac
                _kept_servers="$_kept_servers $_s"
            done
            uci -q delete dhcp.@dnsmasq[0].server
            for _s in $_kept_servers; do
                uci -q add_list "dhcp.@dnsmasq[0].server=$_s"
            done
            if dnsmasq_hash_rule_supported; then
                uci -q add_list 'dhcp.@dnsmasq[0].server=/#/127.0.0.1#5333'
            else
                uci -q add_list 'dhcp.@dnsmasq[0].server=/./127.0.0.1#5333'
            fi
            uci -q set dhcp.@dnsmasq[0].noresolv=1
            ;;
        takeover)
            if ! set_dnsmasq_port 1745; then
                cancel_dns_mode_apply "无法将 DNSMasq 端口写为 1745，已取消本次 DNS 接管。"
                return 1
            fi
            ;;
        passwall)
            # 与「接管 53 端口」相同：DNSMasq 让出 53 移到 1745，
            # AdGuard Home 占用 53，上游指向 PassWall 自己的 DNS 做分流。
            if ! set_dnsmasq_port 1745; then
                cancel_dns_mode_apply "无法将 DNSMasq 端口写为 1745，已取消本次 DNS 接管。"
                return 1
            fi
            if ! passwall_enabled; then
                log_msg "PassWall 未启用：查询会经 AdGuard Home 转给本机 DNSMasq（1745），不走 PassWall 分流。"
            fi
            ;;
        clashfirst)
            if ! set_dnsmasq_port 53; then
                cancel_dns_mode_apply "无法将 DNSMasq 端口写为 53，已取消本次 DNS 接管。"
                return 1
            fi
            _oc_rc=0
            clashfirst_clash_apply || _oc_rc=$?
            case "$_oc_rc" in
                0) log_msg "已将 Clash 自定义上游 DNS 设为 127.0.0.1:$dnsport" ;;
                2) log_msg "未检测到 Clash：请手动把 Clash 上游 DNS 设为 127.0.0.1:$dnsport" ;;
                3) log_msg "当前 Clash 不支持自定义上游：请手动把上游 DNS 设为 127.0.0.1:$dnsport" ;;
                *) log_msg "写入 Clash 上游失败：请手动把上游 DNS 设为 127.0.0.1:$dnsport" ;;
            esac

            # 前置模式不改 DNSMasq 转发，只需确保它留在 53
            ensure_clashfirst_chain
            ;;
        none)
            ;;
    esac

    uci -q commit dhcp 2>/dev/null
    uci -q set "$CONF.main.mode_applied=$dns_mode"
    uci -q commit "$CONF" 2>/dev/null

    restart_dnsmasq
    log_msg "已应用 $(mode_name)"
    return 0
}

# 切换接管方式后同步 AdGuard Home 的上游 DNS。
# init.d 的 restart 只跑本脚本，不执行 apply_settings.sh；若不同步，
# 从「PassWall 前置」切回「接管 53」后上游仍指向 PassWall 的端口（此时已无人监听），
# 全网查询会返回 SERVFAIL。
sync_agh_upstream() {
    [ -s "$configpath" ] || return 0
    [ "$upstream_source" = "custom" ] && return 0

    case "$dns_mode" in
        takeover) _up="127.0.0.1:1745" ;;
        openclash) _up="127.0.0.1:$clash_dns_port" ;;
        clashfirst)
            _up="$(dns_crypto_url)"
            [ -n "$_up" ] || _up="$(detect_real_upstream_dns)"
            ;;
        upstream) _up="$(detect_upstream_dns)" ;;
        passwall) _up="$(passwall_upstream_dns)" ;;
        *) _up="127.0.0.1:$(dnsmasq_port)" ;;
    esac
    [ -n "$_up" ] || return 0

    _cur="$(yaml_get_list "$configpath" "upstream_dns")"
    _auto="$(uci -q get "$CONF.main.auto_upstream" 2>/dev/null)"
    if [ "$_cur" = "$_up" ]; then
        # 上游已是目标值，只补齐记录，避免下次判断拿到旧值
        [ "$_auto" = "$_up" ] || uci -q set "$CONF.main.auto_upstream=$_up"
        return 0
    fi

    # 只改插件自己写入的值；用户手填的上游保持不动
    _is_auto=0
    [ -n "$_auto" ] && [ "$_cur" = "$_auto" ] && _is_auto=1
    case "$_cur" in
        "127.0.0.1"|"127.0.0.1:53"|"127.0.0.1:1745"|"127.0.0.1:5335"|"127.0.0.1:$clash_dns_port"|127.0.0.1:114[0-9][0-9]|"223.5.5.5 119.29.29.29")
            _is_auto=1
            ;;
    esac
    _self_ip="$(lan_ipv4)"
    if [ -n "$_self_ip" ]; then
        case "$_cur" in
            "$_self_ip":*) _is_auto=1 ;;
        esac
    fi
    [ "$_is_auto" = "1" ] || return 0

    if yaml_set_list "$configpath" "upstream_dns" "$_up"; then
        uci -q set "$CONF.main.auto_upstream=$_up"
        uci -q commit "$CONF" 2>/dev/null
        log_msg "已根据接管方式同步 AdGuard Home 上游：$_up"
    fi
}

# 客户端视角探测本机 53：查询会先经过 nft 输出链的劫持规则，与局域网客户端的
# 解析路径一致，能发现「DNSMasq 自己那个端口正常、但 53 已经没人应答」的假绿。
probe_dns_53() {
    have_cmd nslookup || return 0
    nslookup -timeout=2 -retry=1 -port=53 www.baidu.com 127.0.0.1 >/dev/null 2>&1
}

# 关停插件后 53 必须有人应答。DNSMasq 在接管期间被挪到劫持端口（如 1745），
# 一旦 Clash 退出、nft 残留劫持规则又被 fw4 reload 清掉，53 就彻底空着，
# 而劫持端口上的 DNSMasq 只能服务自己，全屋客户端全部解析失败。
ensure_dns_on_53() {
    _cur53="$(get_uci dhcp.@dnsmasq[0].port)"
    [ "$_cur53" = "53" ] && return 0
    port_listening 53 && return 0

    # 本机 53 可能被 PassWall/Clash 的 nat_output 规则劫持，此时 nslookup 打到的是
    # 劫持目标而不是 53 自己，直接探必失败或必成功，都会误判；先识别出来再判断。
    _lh53="$(local_dns_hijack_port 53)"
    if [ -n "$_lh53" ]; then
        port_listening "$_lh53" && return 0
    elif probe_dns_53; then
        return 0
    fi

    # 劫持仍在且目标端口有人服务：留在劫持端口是正确的布局，不要挪回 53
    _hj53="$(openclash_hijack_port)"
    if [ -n "$_hj53" ] && [ "$_hj53" != "53" ] && port_listening "$_hj53"; then
        return 0
    fi

    log_event warn dns_53_unserved "53 端口无 DNS 应答且无有效 Clash 劫持，正在把 DNSMasq 恢复到 53（原端口 ${_cur53:-默认}）。"
    set_dnsmasq_port 53 || return 1
    restart_dnsmasq
    sleep 1
    probe_dns_53 || log_event warn dns_53_unserved "DNSMasq 已恢复到 53，但本机解析仍失败，请检查 WAN DNS。"
}

# Clash/OpenClash 停止后往往在 revert 之后才删掉自家 nft 规则（实测 revert 与
# openclash 改写配置相差 11 秒），那时 DNSMasq 还停在劫持端口，53 会彻底空着。
# 这里后台延迟复查一次；仅在仍处于「未接管」状态时动手，避免与重新接管抢端口。
schedule_dns53_recheck() {
    (
        # 必须关掉锁 fd（lock_action 用 8），否则这个子 shell 会把 DNS 接管锁占住
        exec 8>&- 2>/dev/null
        sleep 30
        [ "$(uci -q get "$CONF.main.mode_applied" 2>/dev/null)" = "none" ] || exit 0
        # 复查同样要和 apply/revert 互斥：清掉继承的标记后重新抢锁，抢不到就放弃
        AGH_LOCK_HELD=""
        export AGH_LOCK_HELD
        lock_action || exit 0
        ensure_dns_on_53
    ) >/dev/null 2>&1 &
}

# 保证 DNSMasq 监听 53，唯一例外是 Clash 仍把 53 劫持到某个端口：
# 此时若该端口空闲或由 DNSMasq 占用，就允许 DNSMasq 留在该端口，让劫持链路继续可用。
# 如果劫持目标是 Clash 自己的监听端口，则 DNSMasq 仍回到 53，由 Clash 直接应答。
ensure_safe_dnsmasq_layout() {
    _hj="$(openclash_hijack_port)"
    _cur="$(get_uci dhcp.@dnsmasq[0].port)"
    _bp="0"

    if [ -n "$_hj" ] && [ "$_hj" != "53" ] && [ "$_cur" = "$_hj" ]; then
        # Clash 劫持目标正好由 DNSMasq 监听：这是可用布局，不能把它挪回 53
        :
    elif [ "$_cur" != "53" ]; then
        uci -q set dhcp.@dnsmasq[0].port=53
        uci -q commit dhcp 2>/dev/null
        restart_dnsmasq
        sleep 1
        _cur="53"
        log_msg "DNSMasq 已恢复监听 53。"
    fi

    if [ -z "$_hj" ]; then
        # 本函数只在 revert 里调用，此时 AdGuard Home 已停止接管，
        # 不能再打印「53 → AdGuard Home」，否则排障时会被误导。
        log_msg "未检测到 Clash DNS 劫持，53 由 DNSMasq 直接应答（AdGuard Home 已停止接管）。"
    elif [ "$_hj" = "53" ] || [ "$_hj" = "$dnsport" ]; then
        log_msg "Clash 劫持目标为 $_hj，链路正常。"
    elif [ "$_cur" = "$_hj" ]; then
        log_msg "Clash 把 53 劫持到 $_hj，DNSMasq 在该端口提供服务，解析链路正常。"
    else
        _bp="1"
        log_event warn dns_hijack_conflict "Clash 把 53 直接劫持到 $_hj，查询不再经过 DNSMasq，AdGuard Home 会被绕过。"
        if [ "$_hj" = "$clash_dns_port" ]; then
            log_msg "建议改用「Clash 前置」模式：让 Clash 把上游 DNS 交给 AdGuard Home。"
        fi
    fi

    uci -q set "$CONF.main.agh_bypassed=$_bp"
    uci -q commit "$CONF" 2>/dev/null
}

# Clash 前置模式：检查 Clash 的 DNS 劫持是否开启，
# 未开启时客户端查询不会经过 Clash，AdGuard Home 自然收不到查询。
ensure_clashfirst_chain() {
    _rd="$(get_uci openclash.config.enable_redirect_dns)"
    _bp="0"
    if [ -z "$_rd" ] || [ "$_rd" = "0" ]; then
        _bp="1"
        log_msg "Clash DNS 劫持未开启：请在 Clash 中开启 DNS 劫持，否则查询会绕过 AdGuard Home。"
    fi

    uci -q set "$CONF.main.agh_bypassed=$_bp"
    uci -q commit "$CONF" 2>/dev/null
}

# 恢复后检查上游是否可用：指向已停止的本地端口时自动回退，避免 DNSMasq 无法解析。
repair_dnsmasq_upstream() {
    [ "$(get_uci dhcp.@dnsmasq[0].noresolv)" = "1" ] || return 0

    _servers="$(get_uci dhcp.@dnsmasq[0].server)"
    [ -n "$_servers" ] || return 0

    _alive=0
    for _s in $_servers; do
        case "$_s" in
            127.0.0.1#*|::1#*|localhost#*)
                _p="${_s##*#}"
                port_listening "$_p" && _alive=1
                ;;
            *)
                _alive=1
                ;;
        esac
        [ "$_alive" = "1" ] && break
    done
    [ "$_alive" = "1" ] && return 0

    if port_listening "$clash_dns_port"; then
        log_msg "DNSMasq 上游不可用（$_servers），已切换为 Clash DNS。"
        uci -q delete dhcp.@dnsmasq[0].server
        uci -q add_list "dhcp.@dnsmasq[0].server=127.0.0.1#$clash_dns_port"
    else
        log_msg "DNSMasq 上游不可用（$_servers），已回退到 WAN DNS。"
        uci -q delete dhcp.@dnsmasq[0].server
        uci -q set dhcp.@dnsmasq[0].noresolv=0
        if [ -s /tmp/resolv.conf.d/resolv.conf.auto ]; then
            uci -q set dhcp.@dnsmasq[0].resolvfile=/tmp/resolv.conf.d/resolv.conf.auto
        else
            uci -q delete dhcp.@dnsmasq[0].resolvfile
        fi
    fi

    uci -q commit dhcp 2>/dev/null
    restart_dnsmasq
    sleep 1
}

revert_mode() {
    _had="$(get_uci "$CONF.main.old_captured")"
    _applied="$(get_uci "$CONF.main.mode_applied")"
    _oc="0"
    openclash_forward_present && _oc="1"
    _old_port="$(get_uci dhcp.@dnsmasq[0].port)"

    # 停止服务或切换模式后不再接管 53，移除自建的重定向规则
    agh_nft_clear

    # 只移除插件自己补的 DHCP DNS 下发，用户手动配置的保持不动
    dhcp_option_restore
    dns_redirect_restore

    if [ "$_applied" = "clashfirst" ]; then
        clashfirst_clash_restore
    fi

    if [ "$_applied" = "openclash" ]; then
        # 串联模式未接管 DNSMasq：只移除转发规则并清理可能遗留的备份记录。
        openclash_forward_del
        clear_original
    else
        restore_original
        openclash_forward_del
    fi

    uci -q set "$CONF.main.mode_applied=none"
    uci -q commit "$CONF" 2>/dev/null

    # 这里不再跟随 Clash 的劫持端口：restore_original 已经把 DNSMasq 放回接管前的
    # 端口（通常是 53），若再改成劫持目标（如 1745），等 Clash 一停、nft 规则被 fw4
    # 清掉，53 就彻底空着，全屋断解析（实测：关 AGH 再关 Clash 必现）。
    # Clash 还活着时它的劫持规则会把 53 引到自己的 DNS，本来就能解析；它停下后
    # 53 由 DNSMasq 直接应答，不留空档。
    ensure_safe_dnsmasq_layout

    # 关闭插件后不再有“被绕过”状态，避免面板残留提示
    uci -q set "$CONF.main.agh_bypassed=0"
    uci -q commit "$CONF" 2>/dev/null

    if [ "$_applied" = "clashfirst" ]; then
        # 恢复 Clash 上游后需要重载，否则 Clash 仍指向已停止的 5335
        clashfirst_clash_refresh &
    fi

    _new_port="$(get_uci dhcp.@dnsmasq[0].port)"
    if [ "$_had" = "1" ] || [ "$_oc" = "1" ] || [ "$_old_port" != "$_new_port" ]; then
        # 先修上游再重启：restore_original 已把端口写回 UCI，repair 内部的重启会一并
        # 生效；顺序反过来会连着重启两次，DNS 中断从 4 秒拉长到实测 10 秒。
        repair_dnsmasq_upstream
        restart_dnsmasq
        # 按 DNSMasq 实际端口自检：Clash 劫持布局下 DNSMasq 可能不在 53
        _chk_port="$(get_uci dhcp.@dnsmasq[0].port)"
        [ -n "$_chk_port" ] || _chk_port="53"
        # 等 DNSMasq 真正开始监听再探测，否则刚重启就自检必然失败，误报断网
        _wi=0
        while [ "$_wi" -lt 8 ] && ! port_listening "$_chk_port"; do
            sleep 1
            _wi=$((_wi + 1))
        done
        # 本机查询若被 PassWall/Clash 的 nat_output 规则劫持，127.0.0.1 打的不是
        # DNSMasq，直接探测必然失败，需要先识别出来避免误报断网。
        _lo_hj="$(local_dns_hijack_port "$_chk_port")"
        if [ -n "$_lo_hj" ]; then
            if port_listening "$_lo_hj"; then
                log_msg "本机 DNS 查询被劫持到 :$_lo_hj（PassWall/Clash），由该插件应答，跳过 DNSMasq 自检。"
            else
                log_event warn dns_local_probe_hijacked "本机 DNS 查询被 PassWall/Clash 劫持到未监听的 :$_lo_hj，路由器自身无法解析；DNSMasq 已恢复到端口 $_chk_port，请检查该插件的 DNS 劫持设置。"
            fi
        elif ! nslookup -timeout=2 -retry=1 -port="$_chk_port" www.baidu.com 127.0.0.1 >/dev/null 2>&1; then
            log_event warn dns_revert_failed "DNSMasq（端口 $_chk_port）解析仍失败，请检查 Clash 运行状态或 WAN DNS。"
        fi
        log_msg "已恢复 DNSMasq 原始设置"
    fi

    # 插件的 DNS 转发块已从 Clash 配置里移除，但运行中的 nft 劫持规则要等
    # OpenClash 重建才会更新。必须等 DNSMasq 真正回到 53（上面的 restart_dnsmasq
    # 之后 1745 才变成空端口）再判断，否则劫持目标还活着，会漏掉残留规则：
    # 之后一关 Clash，规则被清掉，53 空着就断网。
    # 残留规则有两处：dstnat（客户端查询）与 nat_output（路由器自身查询）。
    openclash_hijack_drop_stale
    _hj="$(openclash_hijack_port)"
    if [ -n "$_hj" ] && [ "$_hj" != "53" ] && ! port_listening "$_hj"; then
        log_event warn dns_hijack_stale "Clash 仍把 53 劫持到无服务的 :$_hj，让 Clash 重建劫持规则。"
        openclash_rule_refresh
        _i=0
        while [ "$_i" -lt 20 ]; do
            _hj="$(openclash_hijack_port)"
            [ -z "$_hj" ] && break
            [ "$_hj" = "53" ] && break
            port_listening "$_hj" && break
            sleep 1
            _i=$((_i + 1))
        done
    fi

    # 收尾兜底：跟随劫持端口的布局在劫持失效后会留下 53 空档，必须补齐
    ensure_dns_on_53
    # 劫持规则可能在 revert 之后才被 Clash 删掉，DNSMasq 仍停在劫持端口时再复查一次
    [ "$(get_uci dhcp.@dnsmasq[0].port)" = "53" ] || schedule_dns53_recheck
}

json_esc() {
    printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

show_status() {
    echo "dns_mode=$dns_mode"
    echo "mode_applied=$mode_applied"
    echo "agh_dns_port=$dnsport"
    echo "dnsmasq_port=$(get_uci dhcp.@dnsmasq[0].port)"
    echo "dnsmasq_noresolv=$(get_uci dhcp.@dnsmasq[0].noresolv)"
    echo "dnsmasq_server=$(get_uci dhcp.@dnsmasq[0].server)"
    echo "lan_dhcp_option=$(get_uci dhcp.lan.dhcp_option)"
    echo "added_dhcp_option=$(get_uci "$CONF.main.added_dhcp_option")"
    echo "dnsmasq_dns_redirect=$(get_uci dhcp.@dnsmasq[0].dns_redirect)"
    echo "added_dns_redirect=$(get_uci "$CONF.main.added_dns_redirect")"
    echo "clash_dns_port=$clash_dns_port"
    echo "openclash_hijack_port=$(openclash_hijack_port)"
    echo "openclash_redirect=$(get_uci openclash.config.enable_redirect_dns)"
    echo "openclash_custom_dns=$(get_uci openclash.config.enable_custom_dns)"
    echo "agh_bypassed=$(get_uci "$CONF.main.agh_bypassed")"
    echo "openclash_forward=$(openclash_forward_present && echo yes || echo no)"
    echo "passwall_enabled=$(passwall_enabled && echo yes || echo no)"
    if [ "$(uci -q get passwall2.@global[0].enabled 2>/dev/null)" = "1" ]; then
        echo "passwall_dns_redirect=$(get_uci passwall2.@global[0].dns_redirect)"
    else
        echo "passwall_dns_redirect=$(get_uci passwall.@global[0].dns_redirect)"
    fi
    echo "passwall_dns_port=$(passwall_dns_port)"
    echo "openbox_installed=$(openbox_installed && echo yes || echo no)"
    echo "openbox_dns_mode=$(openbox_dns_mode)"
    echo "openbox_dns_plan=$(openbox_dns_plan)"
    echo "openbox_dns_port=$(openbox_dns_port)"
    echo "openbox_core_running=$(openbox_core_running && echo yes || echo no)"
    echo "openbox_owns_dnsmasq=$(openbox_owns_dnsmasq_fields && echo yes || echo no)"
    echo "openbox_state=$(openbox_state)"
    echo "old_openbox=$(get_uci "$CONF.main.old_openbox")"
}

# 与文本输出同源，供外部监控/脚本直接消费，避免解析人读格式
show_status_json() {
    _sj_dnsmasq_port="$(get_uci dhcp.@dnsmasq[0].port)"
    _sj_pw_port="$(passwall_dns_port)"
    _sj_pw_on=0
    passwall_enabled && _sj_pw_on=1
    _sj_pw_redir="$(get_uci passwall.@global[0].dns_redirect)"
    [ "$(uci -q get passwall2.@global[0].enabled 2>/dev/null)" = "1" ] && \
        _sj_pw_redir="$(get_uci passwall2.@global[0].dns_redirect)"
    _sj_ob_inst=0; openbox_installed && _sj_ob_inst=1
    _sj_ob_core=0; openbox_core_running && _sj_ob_core=1
    _sj_ob_owns=0; openbox_owns_dnsmasq_fields && _sj_ob_owns=1

    printf '{"ok":true'
    printf ',"dns_mode":"%s"' "$(json_esc "$dns_mode")"
    printf ',"mode_applied":"%s"' "$(json_esc "$mode_applied")"
    printf ',"agh_dns_port":%s' "${dnsport:-0}"
    printf ',"dnsmasq_port":%s' "${_sj_dnsmasq_port:-0}"
    printf ',"dnsmasq_noresolv":"%s"' "$(json_esc "$(get_uci dhcp.@dnsmasq[0].noresolv)")"
    printf ',"lan_dhcp_option":"%s"' "$(json_esc "$(get_uci dhcp.lan.dhcp_option)")"
    printf ',"added_dhcp_option":"%s"' "$(json_esc "$(get_uci "$CONF.main.added_dhcp_option")")"
    printf ',"dnsmasq_dns_redirect":"%s"' "$(json_esc "$(get_uci dhcp.@dnsmasq[0].dns_redirect)")"
    printf ',"added_dns_redirect":"%s"' "$(json_esc "$(get_uci "$CONF.main.added_dns_redirect")")"
    printf ',"openclash_hijack_port":"%s"' "$(json_esc "$(openclash_hijack_port)")"
    printf ',"agh_bypassed":"%s"' "$(json_esc "$(get_uci "$CONF.main.agh_bypassed")")"
    printf ',"passwall_enabled":%s' "$_sj_pw_on"
    printf ',"passwall_dns_port":%s' "${_sj_pw_port:-0}"
    printf ',"passwall_dns_redirect":"%s"' "$(json_esc "$_sj_pw_redir")"
    printf ',"openbox_installed":%s' "$_sj_ob_inst"
    printf ',"openbox_dns_mode":"%s"' "$(json_esc "$(openbox_dns_mode)")"
    printf ',"openbox_dns_plan":"%s"' "$(json_esc "$(openbox_dns_plan)")"
    printf ',"openbox_dns_port":%s' "$(openbox_dns_port)"
    printf ',"openbox_core_running":%s' "$_sj_ob_core"
    printf ',"openbox_owns_dnsmasq":%s' "$_sj_ob_owns"
    printf ',"openbox_state":"%s"' "$(json_esc "$(openbox_state)")"
    printf '}\n'
}

case "$ACTION" in
    apply|revert)
        # apply 与 revert 会互相覆盖对方的中间结果，必须串行执行
        lock_action || exit 1
        # OpenBox 停止后可能残留 nft 表，误伤 Clash fake-ip；先清理再调整 DNS 接管
        openbox_cleanup_stale_nft
        if [ "$ACTION" = "apply" ]; then
            apply_mode
            _act_rc=$?
        else
            revert_mode
            _act_rc=$?
        fi
        # 透传失败码，调用方（init.d / apply_settings.sh）才能感知并回滚
        exit "$_act_rc"
        ;;
    status) show_status ;;
    status-json) show_status_json ;;
    *)
        echo "用法：$0 apply|revert|status|status-json"
        exit 1
        ;;
esac

exit 0
