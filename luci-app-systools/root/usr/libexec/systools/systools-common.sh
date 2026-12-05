#!/bin/sh
# System Tools - Common Functions Library
# 系统工具 - 公共函数库
# 所有脚本共享的通用函数

# ==================== 日志 ====================
# 所有日志都写 stderr。stdout 是给前端解析的 key=value 协议，
# 日志混进去会被 parseKV 当成配置项，出现一堆垃圾键。
log_info() {
    echo "[INFO] $(date '+%Y-%m-%d %H:%M:%S') $*" >&2
}

log_warn() {
    echo "[WARN] $(date '+%Y-%m-%d %H:%M:%S') $*" >&2
}

log_error() {
    echo "[ERROR] $(date '+%Y-%m-%d %H:%M:%S') $*" >&2
}

# ==================== 系统信息 ====================

# 获取 OpenWrt 版本
get_openwrt_version() {
    local version
    version=$(cat /etc/openwrt_version 2>/dev/null)
    if [ -z "$version" ]; then
        version=$(grep '^VERSION_ID=' /etc/os-release 2>/dev/null | cut -d'"' -f2)
    fi
    if [ -z "$version" ]; then
        version=$(grep '^DISTRIB_RELEASE=' /etc/openwrt_release 2>/dev/null | cut -d"'" -f2)
    fi
    echo "$version"
}

# 获取包管理器类型（25.12 起是 apk，之前是 opkg）
get_package_manager() {
    if [ -f /lib/apk/db/installed ] && command_exists apk; then
        echo "apk"
    elif command_exists opkg; then
        echo "opkg"
    else
        echo "unknown"
    fi
}

# 获取系统架构
get_architecture() {
    uname -m
}

# ==================== 命令 / 服务 ====================

command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# 服务脚本是否存在
service_exists() {
    [ -x "/etc/init.d/$1" ]
}

# 尽量 reload，不支持再 restart。reload 不会把没变化的接口一起拆掉。
service_reload() {
    local svc="$1"
    service_exists "$svc" || return 0
    if /etc/init.d/"$svc" reload >/dev/null 2>&1; then
        return 0
    fi
    /etc/init.d/"$svc" restart >/dev/null 2>&1
}

# ==================== IP 计算 ====================

# IP 转整数，非法输入返回 1
ip_to_int() {
    local ip="$1"
    local a b c d
    a=$(echo "$ip" | cut -d. -f1)
    b=$(echo "$ip" | cut -d. -f2)
    c=$(echo "$ip" | cut -d. -f3)
    d=$(echo "$ip" | cut -d. -f4)
    case "$a$b$c$d" in
        *[!0-9]*) return 1 ;;
    esac
    [ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] && [ -n "$d" ] || return 1
    echo "$(( (a << 24) + (b << 16) + (c << 8) + d ))"
}

int_to_ip() {
    local num="$1"
    echo "$(( (num >> 24) & 0xFF )).$(( (num >> 16) & 0xFF )).$(( (num >> 8) & 0xFF )).$(( num & 0xFF ))"
}

calc_network() {
    local ip="$1" mask="$2" ip_int mask_int
    ip_int=$(ip_to_int "$ip") || return 1
    mask_int=$(ip_to_int "$mask") || return 1
    int_to_ip "$(( ip_int & mask_int ))"
}

calc_broadcast() {
    local ip="$1" mask="$2" ip_int mask_int
    ip_int=$(ip_to_int "$ip") || return 1
    mask_int=$(ip_to_int "$mask") || return 1
    int_to_ip "$(( ip_int | (0xFFFFFFFF ^ mask_int) ))"
}

# 可用主机数 = 2^host_bits - 2
calc_usable_hosts() {
    local mask="$1" mask_int host_bits temp
    mask_int=$(ip_to_int "$mask") || return 1
    host_bits=0
    temp=$(( 0xFFFFFFFF ^ mask_int ))
    while [ "$temp" -gt 0 ]; do
        host_bits=$(( host_bits + 1 ))
        temp=$(( temp >> 1 ))
    done
    if [ "$host_bits" -le 1 ]; then
        echo 0
    else
        echo "$(( (1 << host_bits) - 2 ))"
    fi
}

# ==================== 校验 ====================

# 验证 IPv4 格式 + 每段范围
is_valid_ip() {
    local ip="$1"
    echo "$ip" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || return 1
    echo "$ip" | awk -F. '{if ($1<=255 && $2<=255 && $3<=255 && $4<=255) exit 0; else exit 1}'
}

# 验证子网掩码：点分十进制 + 二进制必须是连续的 1（255.255.255.0 / 255.255.255.128 合法，
# 255.0.255.0 这种不连续的不合法）
is_valid_netmask() {
    local mask="$1" m bits
    is_valid_ip "$mask" || return 1
    m=$(ip_to_int "$mask") || return 1
    bits=$(( (~m) & 0xFFFFFFFF ))
    [ $(( bits & (bits + 1) )) -eq 0 ] || return 1
    [ "$m" -ne 0 ] || return 1
    return 0
}

# 验证端口号（1-65535）
is_valid_port() {
    local port="$1"
    echo "$port" | grep -qE '^[0-9]+$' || return 1
    [ "$port" -ge 1 ] && [ "$port" -le 65535 ]
}

# 验证 MAC 地址格式
is_valid_mac() {
    local mac="$1"
    echo "$mac" | grep -qE '^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$'
}

# 验证 IPv6 地址（完整或压缩写法都接受）
is_valid_ipv6() {
    local ip="$1"
    echo "$ip" | grep -qE '^(([0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|([0-9A-Fa-f]{1,4}:){1,7}:|([0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|([0-9A-Fa-f]{1,4}:){1,5}(:[0-9A-Fa-f]{1,4}){1,2}|([0-9A-Fa-f]{1,4}:){1,4}(:[0-9A-Fa-f]{1,4}){1,3}|([0-9A-Fa-f]{1,4}:){1,3}(:[0-9A-Fa-f]{1,4}){1,4}|([0-9A-Fa-f]{1,4}:){1,2}(:[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:((:[0-9A-Fa-f]{1,4}){1,6})|:((:[0-9A-Fa-f]{1,4}){1,7}|:))$'
}

# 验证 IPv6 前缀写法 addr/len
is_valid_ipv6_prefix() {
    local v="$1" addr len
    addr=${v%/*}
    len=${v#*/}
    [ "$addr" != "$v" ] || return 1
    echo "$len" | grep -qE '^[0-9]{1,3}$' || return 1
    [ "$len" -ge 0 ] && [ "$len" -le 128 ] || return 1
    is_valid_ipv6 "$addr"
}

# ==================== UCI 辅助 ====================

# 列出某配置文件里指定类型的所有段名（匿名段输出 @type[i]，命名段输出段名）
# 不假设段连续、也不假设每段字段齐全。
uci_sections_of_type() {
    local cfg="$1" type="$2"
    uci show "$cfg" 2>/dev/null | sed -n \
        -e "s/^$cfg\.\(@$type\[[0-9][0-9]*\]\)=$type$/\1/p" \
        -e "s/^$cfg\.\([A-Za-z0-9_][A-Za-z0-9_]*\)=$type$/\1/p"
}

# 按 zone 名查 firewall 里的索引。找不到时返回 1 且不输出，
# 调用方必须判断返回值，不能拿一个默认索引去改别人的 zone。
uci_find_zone() {
    local want="$1" i=0 name
    while [ "$i" -lt 32 ]; do
        name=$(uci -q get "firewall.@zone[$i].name") || return 1
        if [ "$name" = "$want" ]; then
            echo "$i"
            return 0
        fi
        i=$((i + 1))
    done
    return 1
}

# ==================== 备份 ====================

# 备份单个文件，加时间戳后缀
backup_file() {
    local file="$1"
    local backup_suffix="${2:-.bak.$(date +%Y%m%d_%H%M%S)}"

    if [ -f "$file" ]; then
        cp -a "$file" "${file}${backup_suffix}"
        return 0
    fi
    return 1
}

# 把目录内容打包。tar 失败或产物为空一律算失败，
# 不能靠「文件存在」判断——tar 中途失败会留下半截空文件。
backup_tar() {
    local out="$1" src="$2"
    [ -d "$src" ] || return 1
    rm -f "$out"
    tar -czf "$out" -C "$src" . 2>/dev/null || { rm -f "$out"; return 1; }
    [ -s "$out" ] || { rm -f "$out"; return 1; }
    return 0
}

# ==================== JSON ====================

# 安全地修改 JSON 配置中的字段（字符串值），修改前自动备份
set_json_field() {
    local file="$1"
    local field="$2"
    local value="$3"

    if [ -z "$file" ] || [ -z "$field" ]; then
        return 1
    fi

    mkdir -p "$(dirname "$file")"

    if [ -f "$file" ]; then
        backup_file "$file" ".bak.json"
    fi

    # 必须用 jq。之前的 sed 兜底不可靠：busybox sed 不认替换串里的 \n，
    # 值里带引号也会直接把 JSON 写坏。宁可不做，也不要做坏。
    if ! command_exists jq; then
        log_error "缺少 jq，无法安全修改 JSON 配置（opkg/apk 安装 jq 后重试）"
        return 1
    fi

    if [ -f "$file" ]; then
        # --arg 保证 field/value 按字面值传入，不会被当成表达式或 JSON 片段
        if jq --arg f "$field" --arg v "$value" '.[$f] = $v' "$file" > "${file}.tmp" 2>/dev/null; then
            mv "${file}.tmp" "$file"
            return 0
        fi
        rm -f "${file}.tmp"
        if [ -f "${file}.bak.json" ]; then
            mv "${file}.bak.json" "$file"
        fi
        return 1
    fi

    jq -n --arg f "$field" --arg v "$value" '{($f): $v}' > "$file" 2>/dev/null
    return $?
}

# 把 JSON 里的某个键设成字符串数组，或删除该键（value 为空时删除）
set_json_array_field() {
    local file="$1" field="$2" value="$3"

    if ! command_exists jq; then
        log_error "缺少 jq，无法安全修改 JSON 配置"
        return 1
    fi

    mkdir -p "$(dirname "$file")"

    if [ -f "$file" ]; then
        if ! jq empty "$file" >/dev/null 2>&1; then
            log_error "$file 不是合法 JSON，未做修改"
            return 1
        fi
        backup_file "$file" ".bak.json"
    fi

    if [ -z "$value" ]; then
        [ -f "$file" ] || return 0
        if jq --arg f "$field" 'del(.[$f])' "$file" > "${file}.tmp" 2>/dev/null; then
            mv "${file}.tmp" "$file"
            return 0
        fi
    else
        if jq --arg f "$field" --arg v "$value" '.[$f] = [$v]' "$file" > "${file}.tmp" 2>/dev/null; then
            mv "${file}.tmp" "$file"
            return 0
        fi
    fi

    rm -f "${file}.tmp"
    [ -f "${file}.bak.json" ] && mv "${file}.bak.json" "$file"
    return 1
}

# ==================== Docker ====================

check_docker() {
    command_exists docker
}

# 查找 Docker 容器：先精确匹配名字，再前缀匹配。
# 用 awk 做字面比较，避免把容器名当正则（原来的 grep -E 会被 . 等元字符坑）。
find_container() {
    if ! check_docker; then
        return 1
    fi

    local list id pattern
    list=$(docker ps -a --format '{{.ID}} {{.Names}}' 2>/dev/null)
    [ -n "$list" ] || return 1

    for pattern in "$@"; do
        [ -n "$pattern" ] || continue
        id=$(printf '%s\n' "$list" | awk -v p="$pattern" '$2 == p { print $1; exit }')
        if [ -n "$id" ]; then
            echo "$id"
            return 0
        fi
    done

    for pattern in "$@"; do
        [ -n "$pattern" ] || continue
        id=$(printf '%s\n' "$list" | awk -v p="$pattern" 'index($2, p) == 1 { print $1; exit }')
        if [ -n "$id" ]; then
            echo "$id"
            return 0
        fi
    done

    return 1
}

restart_docker() {
    log_info "正在重启 Docker 服务..."

    if service_exists dockerd; then
        /etc/init.d/dockerd restart >/dev/null 2>&1
    elif service_exists docker; then
        /etc/init.d/docker restart >/dev/null 2>&1
    else
        killall dockerd 2>/dev/null
        sleep 2
        dockerd >/dev/null 2>&1 &
    fi

    local wait_count=0
    while ! docker info >/dev/null 2>&1; do
        sleep 2
        wait_count=$((wait_count + 1))
        if [ "$wait_count" -gt 30 ]; then
            log_warn "Docker 启动超时"
            return 1
        fi
    done

    log_info "Docker 服务已重启"
    return 0
}

stop_docker() {
    log_info "正在停止 Docker 服务..."

    if service_exists dockerd; then
        /etc/init.d/dockerd stop >/dev/null 2>&1
    elif service_exists docker; then
        /etc/init.d/docker stop >/dev/null 2>&1
    else
        killall dockerd 2>/dev/null
    fi

    sleep 3
    log_info "Docker 已停止"
}

# 复制目录（包括隐藏文件）
copy_dir_contents() {
    local src="$1" dst="$2"

    [ -d "$src" ] || return 1
    mkdir -p "$dst"
    cp -a "$src"/. "$dst"/ 2>/dev/null
}

# ==================== 并发操作锁 ====================

# 获取并发操作锁（基于 mkdir 原子操作）
acquire_lock() {
    local lock_name="$1"
    local lock_dir="/var/run/systools_${lock_name}.lock"

    [ -n "$lock_name" ] || return 1

    if mkdir "$lock_dir" 2>/dev/null; then
        echo $$ > "$lock_dir/pid"
        return 0
    fi

    local old_pid=""
    if [ -f "$lock_dir/pid" ]; then
        old_pid=$(cat "$lock_dir/pid" 2>/dev/null)
    fi

    # 判断持锁进程是否还活着。只用 kill -0 有两个坑：持有者是别的用户时
    # 返回 EPERM 会被误判成已死；PID 被系统复用时又会误判成还活着。
    # 用 /proc 存在性 + cmdline 关键字双重确认。
    if [ -n "$old_pid" ] && [ -d "/proc/$old_pid" ] && \
       grep -qa "systools" "/proc/$old_pid/cmdline" 2>/dev/null; then
        return 1
    fi

    rm -rf "$lock_dir"
    if mkdir "$lock_dir" 2>/dev/null; then
        echo $$ > "$lock_dir/pid"
        return 0
    fi
    return 1
}

release_lock() {
    local lock_name="$1"
    [ -n "$lock_name" ] || return 1
    rm -rf "/var/run/systools_${lock_name}.lock"
    return 0
}

# 把一段命令放到独立会话里跑，并让它自己接管锁。
# 关键点：锁里的 pid 必须由这个子进程自己写。ash 中子 shell 的 $$ 仍是父进程，
# 父进程退出后锁就被判成陈旧，并发保护等于没有。
# 用法：detach_with_lock <lock_name> <命令> [参数...]
detach_with_lock() {
    local lock_name="$1"
    shift
    local lock_dir="/var/run/systools_${lock_name}.lock"

    if command_exists setsid; then
        setsid sh -c '
            lock="$1"; shift
            echo $$ > "$lock/pid"
            "$@"
            rc=$?
            rm -f "$lock/pid"
            rmdir "$lock" 2>/dev/null
            exit $rc
        ' sh "$lock_dir" "$@" >/dev/null 2>&1 &
    else
        # 没有 setsid 时也必须是新进程：ash 的子 shell 里 $$ 仍是父进程，
        # 直接 ( ... ) & 会把父 PID 写进锁文件，父进程一退出锁就被当成陈旧锁。
        sh -c '
            lock="$1"; shift
            echo $$ > "$lock/pid"
            "$@"
            rc=$?
            rm -f "$lock/pid"
            rmdir "$lock" 2>/dev/null
            exit $rc
        ' sh "$lock_dir" "$@" >/dev/null 2>&1 &
    fi
    return 0
}

# ==================== 审计日志 ====================

# 写入审计日志：stderr + syslog，绝不写 stdout（那是 key=value 协议）
log_audit() {
    local action="$1"
    local details="$2"
    local timestamp
    timestamp=$(date '+%Y-%m-%d %H:%M:%S')

    local msg="[AUDIT] ${timestamp} action=${action} details=\"${details}\""
    echo "$msg" >&2

    if command_exists logger; then
        logger -t systools -p user.info "$msg"
    fi
}
