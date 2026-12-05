#!/bin/sh
# 系统工具 - 配置导出 / 导入
# 单独一个脚本，是为了让 LuCI 的 ACL 只授权 /usr/libexec/systools/* 下的程序，
# 不用把 /bin/sh 的 exec 权限开放给插件。

. /usr/libexec/systools/systools-common.sh

EXPORT_DIR="/etc/systools/export"
TMP_DIR="/tmp"
KEEP_BACKUP="/etc/systools/last-import.bak"

usage() {
    echo "用法: $0 {export [文件]} | {import <文件>} | {show <文件>}"
    exit 1
}

do_export() {
    local out="${1:-$EXPORT_DIR/systools-export-$(date +%Y%m%d-%H%M%S).txt}"

    case "$out" in
        *..*) log_error "导出路径不能包含 .."; return 1 ;;
        "$EXPORT_DIR"/*|"$TMP_DIR"/*) ;;
        *) log_error "导出路径必须在 $EXPORT_DIR 或 $TMP_DIR 下"; return 1 ;;
    esac

    mkdir -p "$(dirname "$out")" || return 1

    if uci export systools > "$out" 2>/dev/null && [ -s "$out" ]; then
        log_info "已导出到 $out"
        echo "$out"
        return 0
    fi

    rm -f "$out"
    log_error "导出失败"
    return 1
}

# 导入前先确认文件确实是一份 systools 的 uci 导出，
# 避免把 /etc/config/network 之类灌进 /etc/config/systools（插件配置会被冲成垃圾）
validate_config_file() {
    local src="$1"

    [ -s "$src" ] || { log_error "文件为空: $src"; return 1; }

    if ! grep -q '^config ' "$src"; then
        log_error "不是有效的 UCI 配置：找不到 config 段"
        return 1
    fi
    if ! grep -qE '^config (systools|ipv6|diagnostics|wizard|system|smarthome)( |$)' "$src"; then
        log_error "不是系统工具箱的导出文件（没有 systools 相关配置段）"
        return 1
    fi
    if LC_ALL=C grep -q '[^[:print:][:space:]]' "$src" 2>/dev/null; then
        log_error "文件包含二进制内容，拒绝导入"
        return 1
    fi
    return 0
}

do_import() {
    local src="$1"

    [ -n "$src" ] || { log_error "请指定配置文件"; return 1; }
    [ -f "$src" ] || { log_error "文件不存在: $src"; return 1; }

    # 只允许从导出目录和 /tmp 读：uci import 不看来源，
    # 传进 /etc/config/network 也能「导入成功」，结果是插件配置被整段替换
    case "$src" in
        *..*) log_error "路径不能包含 .."; return 1 ;;
        "$EXPORT_DIR"/*|"$TMP_DIR"/*) ;;
        *) log_error "只能导入 $EXPORT_DIR 或 $TMP_DIR 下的文件"; return 1 ;;
    esac

    validate_config_file "$src" || return 1

    if ! acquire_lock "config_import"; then
        log_error "另一个配置导入正在进行中，请稍后再试"
        return 1
    fi

    mkdir -p "$(dirname "$KEEP_BACKUP")" 2>/dev/null
    uci export systools > "$KEEP_BACKUP" 2>/dev/null

    # 拿不到有效备份就不要动现有配置：回滚时没东西可回
    if [ ! -s "$KEEP_BACKUP" ]; then
        log_error "无法备份当前配置，导入中止"
        release_lock "config_import"
        return 1
    fi

    if uci import systools < "$src" && uci commit systools; then
        log_info "导入成功，原配置已备份到 $KEEP_BACKUP"
        release_lock "config_import"
        return 0
    fi

    log_error "导入失败，正在回滚"
    uci import systools < "$KEEP_BACKUP" && uci commit systools
    release_lock "config_import"
    return 1
}

# 把导出文件内容打到 stdout，供界面直接展示/复制
do_show() {
    local src="$1"
    [ -n "$src" ] || { log_error "请指定文件"; return 1; }
    [ -f "$src" ] || { log_error "文件不存在: $src"; return 1; }

    case "$src" in
        *..*) log_error "路径不能包含 .."; return 1 ;;
        "$EXPORT_DIR"/*|"$TMP_DIR"/*) ;;
        *) log_error "只能读取 $EXPORT_DIR 或 $TMP_DIR 下的文件"; return 1 ;;
    esac

    cat "$src"
}

case "$1" in
    export) do_export "$2" ;;
    import) do_import "$2" ;;
    show)   do_show "$2" ;;
    *)      usage ;;
esac

exit $?
