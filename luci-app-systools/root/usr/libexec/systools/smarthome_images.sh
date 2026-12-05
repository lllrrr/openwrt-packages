#!/bin/sh
# Docker 镜像管理后端脚本

. /usr/libexec/systools/systools-common.sh

cleanup() {
    rm -f /tmp/systools_pull_*.log 2>/dev/null
}
trap cleanup EXIT INT TERM

MIRROR_CHANGED=0

get_mirror_url() {
    local mirror_source="$1"
    local custom_mirror="$2"

    case "$mirror_source" in
        aliyun)  echo "https://registry.cn-hangzhou.aliyuncs.com" ;;
        netease) echo "https://hub-mirror.c.163.com" ;;
        ustc)    echo "https://docker.mirrors.ustc.edu.cn" ;;
        custom)  echo "$custom_mirror" ;;
        *)       echo "" ;;
    esac
}

# 配置镜像加速。
# 不能用 sed 拼 JSON：busybox sed 不认替换串里的 \n，插入的是字面 n，
# daemon.json 立刻变成非法 JSON，dockerd 下次启动直接失败（所有容器一起挂）。
configure_mirror() {
    local mirror_source="$1"
    local custom_mirror="$2"
    local daemon_json="/etc/docker/daemon.json"
    local mirror_url=""

    case "$mirror_source" in
        official|'')
            mirror_url=""
            ;;
        custom)
            mirror_url="$custom_mirror"
            case "$mirror_url" in
                http://*|https://*) ;;
                *)
                    log_error "自定义镜像地址要以 http:// 或 https:// 开头"
                    return 1
                    ;;
            esac
            ;;
        *)
            mirror_url=$(get_mirror_url "$mirror_source" "$custom_mirror")
            ;;
    esac

    if ! command_exists jq; then
        log_error "缺少 jq，无法安全修改 daemon.json"
        return 1
    fi

    mkdir -p /etc/docker

    if [ -f "$daemon_json" ]; then
        if ! jq empty "$daemon_json" >/dev/null 2>&1; then
            log_error "$daemon_json 不是合法 JSON，未做任何修改"
            return 1
        fi
    fi

    # 没变化就不重启 Docker
    local current
    current=$(jq -r '."registry-mirrors"[0] // ""' "$daemon_json" 2>/dev/null)
    if [ "$current" = "$mirror_url" ]; then
        MIRROR_CHANGED=0
        return 0
    fi

    if [ -z "$mirror_url" ]; then
        if [ -f "$daemon_json" ]; then
            set_json_array_field "$daemon_json" "registry-mirrors" "" || return 1
        fi
    else
        set_json_array_field "$daemon_json" "registry-mirrors" "$mirror_url" || return 1
    fi

    MIRROR_CHANGED=1
    return 0
}

pull_image() {
    if ! acquire_lock "docker_pull"; then
        log_error "镜像拉取正在进行中，请稍后再试"
        return 1
    fi

    local image_name="$1"
    local mirror_source="$2"
    local custom_mirror="$3"

    if [ -z "$image_name" ]; then
        log_error "镜像名称不能为空"
        release_lock "docker_pull"
        return 1
    fi

    if ! check_docker; then
        log_error "Docker 未安装或未运行"
        release_lock "docker_pull"
        return 1
    fi

    log_audit "docker_pull_start" "image=$image_name"

    echo "开始拉取镜像: $image_name"
    echo "镜像源: ${mirror_source:-official}"

    # 改 daemon.json 之前留一份回滚副本：加速地址不可用时 dockerd 会直接起不来，
    # 不退回旧配置的话，机器上所有容器都跟着停，重启也不会自己好。
    local daemon_json="/etc/docker/daemon.json" daemon_saved=""
    if [ -f "$daemon_json" ]; then
        daemon_saved=$(mktemp /tmp/systools_daemon.XXXXXX)
        cp "$daemon_json" "$daemon_saved" 2>/dev/null || daemon_saved=""
    fi

    if ! configure_mirror "$mirror_source" "$custom_mirror"; then
        [ -n "$daemon_saved" ] && rm -f "$daemon_saved"
        release_lock "docker_pull"
        return 1
    fi

    if [ "$MIRROR_CHANGED" = "1" ]; then
        echo "镜像加速配置已更新，重启 Docker..."
        if ! restart_docker; then
            log_error "Docker 重启失败，正在回滚 daemon.json"
            if [ -n "$daemon_saved" ]; then
                cp "$daemon_saved" "$daemon_json"
                if restart_docker; then
                    log_warn "已回滚到原 daemon.json，Docker 恢复运行"
                else
                    log_error "回滚后 Docker 仍无法启动，请检查 $daemon_json 与容器配置"
                fi
            else
                rm -f "$daemon_json"
                restart_docker || log_error "移除 daemon.json 后 Docker 仍无法启动"
            fi
            [ -n "$daemon_saved" ] && rm -f "$daemon_saved"
            release_lock "docker_pull"
            return 1
        fi
    fi
    [ -n "$daemon_saved" ] && rm -f "$daemon_saved"

    echo "正在拉取镜像，请稍候..."

    if docker pull "$image_name" 2>&1; then
        release_lock "docker_pull"
        log_audit "docker_pull_success" "image=$image_name"
        echo "镜像拉取成功: $image_name"
        return 0
    fi

    release_lock "docker_pull"
    log_audit "docker_pull_failed" "image=$image_name"
    log_error "镜像拉取失败: $image_name"
    return 1
}

list_images() {
    check_docker || return 1
    docker images --format "{{.Repository}}|{{.Tag}}|{{.ID}}|{{.Size}}|{{.CreatedSince}}" 2>/dev/null
}

get_image_info() {
    local image_id="$1"

    check_docker || return 1
    if [ -z "$image_id" ]; then
        log_error "Image ID required"
        return 1
    fi

    local repo size created
    repo=$(docker inspect -f "{{.RepoTags}}" "$image_id" 2>/dev/null | sed 's/\[//;s/\]//')
    size=$(docker inspect -f "{{.Size}}" "$image_id" 2>/dev/null)
    created=$(docker inspect -f "{{.Created}}" "$image_id" 2>/dev/null)

    if [ -n "$size" ]; then
        size=$(echo "$size" | awk '{printf "%.2f MB", $1/1024/1024}')
    fi

    echo "id=$image_id"
    echo "repo=$repo"
    echo "size=$size"
    echo "created=$created"
}

remove_image() {
    local image_id="$1"

    check_docker || return 1
    if [ -z "$image_id" ]; then
        log_error "Image ID required"
        return 1
    fi

    local containers
    containers=$(docker ps -a --filter "ancestor=$image_id" --format "{{.ID}}" 2>/dev/null)

    if [ -n "$containers" ]; then
        log_error "Image is in use by containers, please remove containers first"
        return 1
    fi

    if docker rmi "$image_id" 2>/dev/null; then
        echo "Image removed: $image_id"
        return 0
    fi

    log_error "Failed to remove image"
    return 1
}

prune_images() {
    check_docker || return 1

    local count
    count=$(docker images -f "dangling=true" -q 2>/dev/null | wc -l | tr -d ' ')

    if [ "$count" -eq 0 ]; then
        echo "No dangling images to clean"
        return 0
    fi

    docker image prune -f 2>/dev/null
    echo "Cleaned $count dangling images"
    return 0
}

get_image_stats() {
    check_docker || return 1

    local total_count total_size
    total_count=$(docker images -q 2>/dev/null | wc -l | tr -d ' ')
    # 用 --format 拿字段，不按列号猜（docker system df 的列序会随版本变）
    total_size=$(docker system df --format '{{.Type}}|{{.Size}}' 2>/dev/null \
        | awk -F'|' '$1 == "Images" { print $2; exit }')

    echo "total_count=$total_count"
    echo "total_size=${total_size:-unknown}"
}

case "$1" in
    pull)   pull_image "$2" "$3" "$4" ;;
    list)   list_images ;;
    info)   get_image_info "$2" ;;
    remove) remove_image "$2" ;;
    prune)  prune_images ;;
    stats)  get_image_stats ;;
    *)
        echo "Usage: $0 {pull <image> [mirror] [custom_mirror]|list|info <id>|remove <id>|prune|stats}"
        exit 1
        ;;
esac
