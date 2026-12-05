#!/bin/sh
# Docker 存储管理后端脚本
#
# 设计约束：
# 1. 格式化是破坏性操作。必须确认目标是「外接/可移动磁盘」且不承载
#    系统挂载点（/、/rom、/overlay、/boot）。原来用 `mountpoint -q /dev/sda1`
#    判断是错的——传设备文件进去恒为假，系统盘也照格不误。
# 2. 迁移失败要把 Docker 拉起来。原逻辑停掉 Docker 后写入失败直接 return，
#    所有容器就那么停着。

. /usr/libexec/systools/systools-common.sh

cleanup() {
    rm -f /tmp/systools_storage_*.log 2>/dev/null
    rm -f /tmp/systools_migrate_*.tmp 2>/dev/null
}
trap cleanup EXIT INT TERM

get_data_root() {
    check_docker || return 1
    local data_root
    data_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
    [ -n "$data_root" ] || data_root="/opt/docker"
    echo "$data_root"
}

backup_config() {
    local backup_dir
    backup_dir="/etc/systools/backup/docker_$(date +%Y%m%d_%H%M%S)"
    mkdir -p "$backup_dir"
    if [ -f "/etc/docker/daemon.json" ]; then
        cp /etc/docker/daemon.json "$backup_dir/daemon.json"
    fi
    echo "$backup_dir"
}

rollback_config() {
    local backup_dir="$1"
    echo "正在回滚配置..."
    if [ -f "$backup_dir/daemon.json" ]; then
        cp "$backup_dir/daemon.json" /etc/docker/daemon.json
    else
        rm -f /etc/docker/daemon.json
    fi
    restart_docker
    echo "配置已回滚"
}

migrate_data_root() {
    if ! acquire_lock "docker_migrate"; then
        log_error "数据迁移正在进行中，请稍后再试"
        return 1
    fi

    local new_path="$1"
    if ! check_docker; then
        release_lock "docker_migrate"
        return 1
    fi
    if [ -z "$new_path" ]; then
        log_error "请指定目标路径"
        release_lock "docker_migrate"
        return 1
    fi

    log_audit "docker_migrate_start" "target_path=$new_path"

    local old_path
    old_path=$(get_data_root)
    echo "当前数据目录: $old_path"
    echo "目标数据目录: $new_path"

    if [ ! -d "$new_path" ]; then
        log_error "目标路径不存在: $new_path"
        echo "请先挂载 U 盘并创建目录"
        release_lock "docker_migrate"
        return 1
    fi

    if ! touch "$new_path/.test_write" 2>/dev/null; then
        log_error "目标路径不可写: $new_path"
        release_lock "docker_migrate"
        return 1
    fi
    rm -f "$new_path/.test_write"

    # 目标不能在原目录内部（会递归复制），原目录也不能在目标内部
    local o_real n_real
    o_real=$(realpath "$old_path" 2>/dev/null || echo "$old_path")
    n_real=$(realpath "$new_path" 2>/dev/null || echo "$new_path")
    case "$n_real/" in
        "$o_real"/*)
            log_error "目标目录不能位于原数据目录内部: $new_path"
            release_lock "docker_migrate"
            return 1
            ;;
    esac
    case "$o_real/" in
        "$n_real"/*)
            log_error "原数据目录不能位于目标目录内部: $old_path"
            release_lock "docker_migrate"
            return 1
            ;;
    esac

    echo "备份当前配置..."
    local backup_dir
    backup_dir=$(backup_config)
    echo "备份目录: $backup_dir"

    echo "停止 Docker 服务..."
    stop_docker
    echo "Docker 已停止"

    if [ -d "$old_path" ]; then
        echo "复制数据到新位置（可能需要一些时间）..."
        if ! cp -a "$old_path"/. "$new_path/" 2>/dev/null; then
            log_error "数据复制失败"
            rollback_config "$backup_dir"
            release_lock "docker_migrate"
            return 1
        fi
        echo "数据复制完成"
    else
        echo "警告: 原数据目录不存在，跳过数据复制"
    fi

    if ! set_json_field "/etc/docker/daemon.json" "data-root" "$new_path"; then
        log_error "写入 daemon.json 失败，迁移中止"
        # 关键：Docker 已经被停掉了，这里必须把它拉回来
        rollback_config "$backup_dir"
        release_lock "docker_migrate"
        log_audit "docker_migrate_failed" "target_path=$new_path"
        return 1
    fi

    if restart_docker; then
        local new_data_root
        new_data_root=$(get_data_root)
        if [ "$new_data_root" = "$new_path" ]; then
            echo "迁移完成，数据目录已切换到 $new_path"
            echo "原数据仍保留在 $old_path（未删除），确认容器正常后可手动清理释放空间"
        else
            echo "警告: 重启成功但当前数据目录显示为 $new_data_root"
        fi

        release_lock "docker_migrate"
        log_audit "docker_migrate_success" "target_path=$new_path"
        rm -rf "$backup_dir"
        return 0
    fi

    log_error "Docker 重启失败"
    rollback_config "$backup_dir"
    release_lock "docker_migrate"
    log_audit "docker_migrate_failed" "target_path=$new_path"
    return 1
}

get_storage_status() {
    # 没装 Docker 也要正常返回，让页面显示「未安装」而不是弹错误
    if ! check_docker; then
        echo "docker=missing"
        echo "data_root="
        return 0
    fi

    local data_root
    data_root=$(get_data_root)
    echo "docker=present"
    echo "data_root=$data_root"

    if [ -d "$data_root" ]; then
        local df_output total used avail use_pct use_num
        df_output=$(df -h "$data_root" 2>/dev/null | tail -1)
        total=$(echo "$df_output" | awk '{print $2}')
        used=$(echo "$df_output" | awk '{print $3}')
        avail=$(echo "$df_output" | awk '{print $4}')
        use_pct=$(echo "$df_output" | awk '{print $5}')

        echo "total=$total"
        echo "used=$used"
        echo "avail=$avail"
        echo "use_pct=$use_pct"

        use_num=$(echo "$use_pct" | tr -d '%')
        if [ "${use_num:-0}" -gt 90 ] 2>/dev/null; then
            echo "low_space_warning=yes"
        else
            echo "low_space_warning=no"
        fi
    fi
}

# ---------------------------------------------------------------- 格式化

# 设备所属的整盘名（sda1 -> sda，mmcblk0p1 -> mmcblk0，nvme0n1p1 -> nvme0n1）
disk_of() {
    local dev="$1" name sysdir
    name=$(basename "$dev")
    sysdir="/sys/class/block/$name"

    [ -d "$sysdir" ] || return 1

    if [ -f "$sysdir/partition" ]; then
        basename "$(dirname "$(readlink -f "$sysdir")")"
    else
        echo "$name"
    fi
}

# 该磁盘是否承载系统关键挂载点
is_system_disk() {
    local disk="$1" mp src base

    for mp in / /rom /overlay /boot /usr /etc; do
        src=$(awk -v m="$mp" '$2 == m { print $1; exit }' /proc/mounts)
        [ -n "$src" ] || continue
        case "$src" in
            /dev/*) ;;
            *) continue ;;
        esac
        base=$(basename "$src")
        if [ -f "/sys/class/block/$base/partition" ]; then
            base=$(basename "$(dirname "$(readlink -f "/sys/class/block/$base")")")
        fi
        [ "$base" = "$disk" ] && return 0
    done

    return 1
}

# 只允许外接/可移动介质：USB 总线、removable=1，或 SD 卡。
# 不能用「mmcblk* 一律放行」：内置 eMMC 也是 mmcblk（通常是 mmcblk0），
# 有些机器上它不承载挂载点（厂商数据分区），一刀切会让人把 eMMC 格掉。
# SD 卡和 eMMC 在 sysfs 里能区分：/sys/class/block/<disk>/device/type 是 SD / MMC。
is_external_disk() {
    local disk="$1" real rem dtype

    real=$(readlink -f "/sys/class/block/$disk" 2>/dev/null)
    case "$real" in
        */usb*) return 0 ;;
    esac

    rem=$(cat "/sys/class/block/$disk/removable" 2>/dev/null)
    [ "$rem" = "1" ] && return 0

    dtype=$(cat "/sys/class/block/$disk/device/type" 2>/dev/null)
    [ "$dtype" = "SD" ] && return 0

    return 1
}

format_disk() {
    local device="$1" confirm="$2"

    if ! acquire_lock "disk_format"; then
        log_error "格式化操作正在进行中，请稍后再试"
        return 1
    fi

    if [ -z "$device" ]; then
        log_error "请指定设备路径"
        release_lock "disk_format"
        return 1
    fi

    case "$device" in
        /dev/*) ;;
        *)
            log_error "设备路径必须形如 /dev/sda1"
            release_lock "disk_format"
            return 1
            ;;
    esac

    if [ ! -b "$device" ]; then
        log_error "设备不存在: $device"
        release_lock "disk_format"
        return 1
    fi

    if [ "$confirm" != "confirm" ]; then
        echo "拒绝执行：格式化会删除设备上的全部数据。"
        echo "如果确认，请执行: $0 format $device confirm"
        release_lock "disk_format"
        return 1
    fi

    local disk
    disk=$(disk_of "$device") || {
        log_error "无法确定 $device 所属磁盘"
        release_lock "disk_format"
        return 1
    }

    if is_system_disk "$disk"; then
        log_error "$disk 承载系统挂载点（/、/overlay、/rom 等），拒绝格式化"
        release_lock "disk_format"
        return 1
    fi

    if ! is_external_disk "$disk"; then
        log_error "$disk 不是外接/可移动磁盘，拒绝格式化"
        release_lock "disk_format"
        return 1
    fi

    if ! command_exists mkfs.ext4; then
        log_error "缺少 mkfs.ext4 工具，请先安装 e2fsprogs"
        release_lock "disk_format"
        return 1
    fi

    echo "格式化设备: $device（磁盘 $disk）"
    echo "警告：将删除该设备上的全部数据"

    # 卸载该磁盘上所有挂载点
    local mp
    for mp in $(awk -v d="/dev/$disk" -v p="/dev/${disk}p" \
        '$1 ~ ("^" d "[0-9]*$") || $1 ~ ("^" p "[0-9]+$") { print $2 }' /proc/mounts); do
        echo "卸载 $mp"
        if ! umount "$mp" 2>/dev/null; then
            log_error "卸载失败: $mp"
            release_lock "disk_format"
            return 1
        fi
    done

    echo "开始格式化为 ext4..."
    if mkfs.ext4 -F "$device" >/dev/null 2>&1; then
        echo "格式化完成: $device"
        release_lock "disk_format"
        return 0
    fi

    log_error "格式化失败"
    release_lock "disk_format"
    return 1
}

get_storage_analysis() {
    check_docker || return 1

    echo "=== 镜像占用空间排行 ==="
    docker images --format "{{.Size}} {{.Repository}}:{{.Tag}}" 2>/dev/null | sort -hr | head -10

    echo ""
    echo "=== 容器占用空间排行 ==="
    docker ps -a --format "{{.Size}} {{.Names}}" 2>/dev/null | sort -hr | head -10
}

# busybox 的 df 不一定支持 -T（不同版本编进去的选项不一样），
# 文件系统类型直接从 /proc/mounts 取，容量再用 POSIX 的 df -h 补。
list_mounts() {
    awk '$3 ~ /^(ext4|ext3|ext2|vfat|exfat|ntfs|ntfs3|f2fs|xfs)$/ && $2 != "/rom" && $2 != "/overlay" { print $2 "|" $3 "|" $1 }'         /proc/mounts 2>/dev/null | while IFS='|' read -r mp fstype src; do
        size=$(df -h "$mp" 2>/dev/null | awk 'NR == 2 { print $2 " " $3 " " $4 " " $5 }')
        [ -n "$size" ] || size="? ? ? ?"
        echo "$src|$mp|$fstype|$size"
    done
}

case "$1" in
    status)   get_storage_status ;;
    migrate)  migrate_data_root "$2" ;;
    mounts)   list_mounts ;;
    format)   format_disk "$2" "$3" ;;
    analysis) get_storage_analysis ;;
    *)
        echo "Usage: $0 {status|migrate <path>|mounts|format <device> confirm|analysis}"
        exit 1
        ;;
esac
