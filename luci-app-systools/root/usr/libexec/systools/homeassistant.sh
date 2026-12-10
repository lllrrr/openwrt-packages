#!/bin/sh
# Home Assistant 管理后端脚本
# 支持 HA 容器部署、状态查看、启停、日志、配置备份
#
# 设计约束：
# 1. 容器匹配不能拿 grep "homeassistant" 一把梭：会误匹配 homeassistant-db 之类。
#    先精确匹配，再只接受唯一前缀候选。
# 2. 备份默认落在 /etc（overlay）。HA 的 /config 动辄几百 MB，
#    必须限制保留份数并检查剩余空间，否则写满 overlay 后 LuCI 连配置都存不了。

. /usr/libexec/systools/systools-common.sh

BACKUP_DIR="$(uci -q get systools.global.ha_backup_dir)"
[ -n "$BACKUP_DIR" ] || BACKUP_DIR="/etc/systools/backup/homeassistant"
KEEP_BACKUPS=3
HA_CONFIG_DIR="/root/homeassistant/config"
HA_IMAGE="ghcr.io/home-assistant/home-assistant:stable"

mkdir -p "$BACKUP_DIR"

ha_container_id() {
    local list id n cands

    check_docker || return 1
    list=$(docker ps -a --format '{{.ID}} {{.Names}}' 2>/dev/null)
    [ -n "$list" ] || return 1

    for n in homeassistant home-assistant; do
        id=$(printf '%s\n' "$list" | awk -v n="$n" '$2 == n { print $1; exit }')
        if [ -n "$id" ]; then
            echo "$id"
            return 0
        fi
    done

    for n in homeassistant home-assistant; do
        cands=$(printf '%s\n' "$list" | awk -v n="$n" '
            index($2, n) == 1 && $2 !~ /(db|mysql|mariadb|postgres|esphome|zwave|zigbee)$/ { print $1 }')
        if [ "$(printf '%s' "$cands" | grep -c .)" = "1" ] && [ -n "$cands" ]; then
            echo "$cands"
            return 0
        fi
    done

    return 1
}

get_ha_status() {
    # 三种情况必须分开报：没装 docker / 装了但没跑 / 跑着但没有容器。
    # 原来只看二进制，daemon 没起来时页面提示「没有容器」，用户会去反复点部署。
    if ! check_docker; then
        echo "status=docker_missing"
        echo "running=no"
        return 0
    fi
    if ! docker info >/dev/null 2>&1; then
        echo "status=docker_stopped"
        echo "running=no"
        return 0
    fi

    local container_id status image created stats cpu_usage mem_usage version
    container_id=$(ha_container_id) || true

    if [ -z "$container_id" ]; then
        echo "status=not_found"
        echo "container_id="
        echo "image="
        echo "created="
        echo "cpu_usage="
        echo "mem_usage="
        echo "version="
        echo "running=no"
        return 0
    fi

    status=$(docker inspect -f "{{.State.Status}}" "$container_id" 2>/dev/null)
    image=$(docker inspect -f "{{.Config.Image}}" "$container_id" 2>/dev/null)
    created=$(docker inspect -f "{{.Created}}" "$container_id" 2>/dev/null)

    stats=$(docker stats --no-stream --format "{{.CPUPerc}}|{{.MemUsage}}" "$container_id" 2>/dev/null)
    cpu_usage=$(echo "$stats" | cut -d'|' -f1)
    mem_usage=$(echo "$stats" | cut -d'|' -f2)

    version=$(docker exec "$container_id" python -m homeassistant --version 2>/dev/null | head -1)

    echo "status=$status"
    echo "container_id=$container_id"
    echo "image=$image"
    echo "created=$created"
    echo "cpu_usage=$cpu_usage"
    echo "mem_usage=$mem_usage"
    echo "version=$version"
    if [ "$status" = "running" ]; then
        echo "running=yes"
    else
        echo "running=no"
    fi
}

# 部署一个新容器（仅在不存在时）
deploy_ha() {
    if ! check_docker; then
        log_error "Docker 未安装或未运行"
        return 1
    fi
    if [ -n "$(ha_container_id)" ]; then
        log_error "Home Assistant 容器已存在，无需部署"
        return 1
    fi

    mkdir -p "$HA_CONFIG_DIR"

    local tz
    tz=$(cat /etc/timezone 2>/dev/null)
    [ -n "$tz" ] || tz="UTC"

    echo "正在创建容器（首次会拉取镜像，可能需要几分钟）..."
    if docker run -d --name homeassistant \
        --restart=unless-stopped \
        --network=host \
        -v "$HA_CONFIG_DIR:/config" \
        -e "TZ=$tz" \
        "$HA_IMAGE" 2>&1; then
        echo "Home Assistant 容器已创建，配置目录: $HA_CONFIG_DIR"
        return 0
    fi

    log_error "容器创建失败"
    return 1
}

# 三个动作都要把 docker 的退出码带回去：原来只看 docker 命令有没有输出，
# 容器起不来（镜像丢了、端口被占）界面照样弹「已启动」，刷新后又变回已停止。
start_ha() {
    check_docker || { log_error "Docker 未运行"; return 1; }
    local id out
    id=$(ha_container_id) || { log_error "Home Assistant container not found"; return 1; }
    if out=$(docker start "$id" 2>&1); then
        echo "Home Assistant started"
        return 0
    fi
    log_error "启动失败: ${out:-docker start 返回非 0}"
    return 1
}

stop_ha() {
    check_docker || { log_error "Docker 未运行"; return 1; }
    local id out
    id=$(ha_container_id) || { log_error "Home Assistant container not found"; return 1; }
    if out=$(docker stop "$id" 2>&1); then
        echo "Home Assistant stopped"
        return 0
    fi
    log_error "停止失败: ${out:-docker stop 返回非 0}"
    return 1
}

restart_ha() {
    check_docker || { log_error "Docker 未运行"; return 1; }
    local id out
    id=$(ha_container_id) || { log_error "Home Assistant container not found"; return 1; }
    if out=$(docker restart "$id" 2>&1); then
        echo "Home Assistant restarted"
        return 0
    fi
    log_error "重启失败: ${out:-docker restart 返回非 0}"
    return 1
}

get_ha_logs() {
    check_docker || { log_error "Docker 未运行"; return 1; }
    local lines="${1:-100}" id
    id=$(ha_container_id) || { log_error "Home Assistant container not found"; return 1; }
    docker logs --tail "$lines" "$id" 2>&1
    return 0
}

backup_ha_config() {
    check_docker || { log_error "Docker 未运行"; return 1; }

    local id config_path
    id=$(ha_container_id) || { log_error "Home Assistant container not found"; return 1; }

    config_path=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}' "$id" 2>/dev/null)
    [ -n "$config_path" ] || config_path="$HA_CONFIG_DIR"

    if [ ! -d "$config_path" ]; then
        log_error "HA config directory not found: $config_path"
        return 1
    fi

    # 剩余空间至少要是配置目录的两倍，tar 过程中还需要临时空间
    local need_kb avail_kb
    need_kb=$(du -sk "$config_path" 2>/dev/null | awk '{print $1}')
    avail_kb=$(df -k "$BACKUP_DIR" 2>/dev/null | tail -1 | awk '{print $4}')
    if [ -n "$need_kb" ] && [ -n "$avail_kb" ] && [ "$avail_kb" -lt $((need_kb * 2)) ]; then
        log_error "剩余空间不足（需要约 $((need_kb * 2))KB，可用 ${avail_kb}KB），请清理或改 ha_backup_dir"
        return 1
    fi

    local backup_file
    backup_file="$BACKUP_DIR/ha_config_$(date +%Y%m%d_%H%M%S).tar.gz"

    if ! tar -czf "$backup_file" -C "$(dirname "$config_path")" "$(basename "$config_path")" 2>/dev/null; then
        rm -f "$backup_file"
        log_error "打包失败"
        return 1
    fi

    # 只保留最近 KEEP_BACKUPS 份
    ls -1t "$BACKUP_DIR"/ha_config_*.tar.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | while read -r f; do
        rm -f "$f"
    done

    echo "Backup created: $backup_file"
    echo "Size: $(du -h "$backup_file" | cut -f1)"
    return 0
}

list_backups() {
    if [ ! -d "$BACKUP_DIR" ]; then
        echo "No backups found"
        return 0
    fi

    ls -lh "$BACKUP_DIR"/*.tar.gz 2>/dev/null | sort -r | while read -r line; do
        size=$(echo "$line" | awk '{print $5}')
        date=$(echo "$line" | awk '{print $6}')
        time=$(echo "$line" | awk '{print $7}')
        filename=$(echo "$line" | awk '{print $9}')
        echo "filename|$size|$date $time"
    done
}

get_storage_stats() {
    check_docker || return 1

    local id config_size="0" db_size="0" backup_size="0" free_space="0"

    id=$(ha_container_id) || true
    if [ -n "$id" ]; then
        local config_path
        config_path=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}' "$id" 2>/dev/null)
        if [ -d "$config_path" ]; then
            config_size=$(du -sh "$config_path" 2>/dev/null | cut -f1)
            if [ -f "$config_path/home-assistant_v2.db" ]; then
                db_size=$(du -h "$config_path/home-assistant_v2.db" 2>/dev/null | cut -f1)
            fi
        fi
    fi

    [ -d "$BACKUP_DIR" ] && backup_size=$(du -sh "$BACKUP_DIR" 2>/dev/null | cut -f1)
    free_space=$(df -h "$BACKUP_DIR" 2>/dev/null | tail -1 | awk '{print $4}')

    echo "config_size=$config_size"
    echo "db_size=$db_size"
    echo "backup_size=$backup_size"
    echo "free_space=$free_space"
}

case "$1" in
    status)       get_ha_status ;;
    deploy)       deploy_ha ;;
    start)        start_ha ;;
    stop)         stop_ha ;;
    restart)      restart_ha ;;
    logs)         get_ha_logs "$2" ;;
    backup)       backup_ha_config ;;
    list_backups) list_backups ;;
    storage)      get_storage_stats ;;
    *)
        echo "Usage: $0 {status|deploy|start|stop|restart|logs [lines]|backup|list_backups|storage}"
        exit 1
        ;;
esac
