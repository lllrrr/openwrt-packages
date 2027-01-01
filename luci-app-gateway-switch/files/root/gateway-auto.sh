#!/bin/sh
# 旁路由在线自动切换守护（cron 每分钟调用 check）
# 配置来源：/etc/config/gateway_switch
# 用法: /root/gateway-auto.sh <check|enable|disable|status>

CFG=gateway_switch
GW=$(uci -q get $CFG.main.gateway 2>/dev/null)
[ -z "$GW" ] && GW=192.168.5.2
FAIL_LIMIT=$(uci -q get $CFG.main.fail_limit 2>/dev/null)
[ -z "$FAIL_LIMIT" ] && FAIL_LIMIT=2
OK_LIMIT=$(uci -q get $CFG.main.ok_limit 2>/dev/null)
[ -z "$OK_LIMIT" ] && OK_LIMIT=2
PROBE_DNS=$(uci -q get $CFG.main.probe_dns 2>/dev/null)
[ -z "$PROBE_DNS" ] && PROBE_DNS=1

SWITCH=/root/gateway-switch.sh
MODE=/root/.gateway-mode
DIR=/root/.gateway-auto-state
LOCK=/root/.gateway-auto.lock
LOG=/root/gateway-auto.log

mkdir -p "$DIR"

log() { echo "[$(date '+%m-%d %H:%M:%S')] $*" >> "$LOG"; echo "$*"; }
get_mode() { [ -f "$MODE" ] && echo bypass || echo main; }
is_enabled() { [ "$(uci -q get $CFG.main.auto_enabled 2>/dev/null)" = "1" ]; }
read_num() {
    v=$(cat "$1" 2>/dev/null)
    case "$v" in
        ''|*[!0-9]*) echo 0 ;;
        *) echo "$v" ;;
    esac
}

probe() {
    if [ "$PROBE_DNS" = "1" ]; then
        ping -c 2 -W 2 "$GW" >/dev/null 2>&1 || return 1
        nslookup -timeout=2 www.baidu.com "$GW" >/dev/null 2>&1 || return 1
    else
        ping -c 3 -W 2 "$GW" >/dev/null 2>&1 || return 1
    fi
    return 0
}

do_check() {
    is_enabled || return 0
    ok_limit=$OK_LIMIT
    fail_limit=$FAIL_LIMIT
    [ "$1" = "force" ] && { ok_limit=1; fail_limit=1; }
    cur=$(get_mode)

    if probe; then
        ok=$(( $(read_num "$DIR/ok") + 1 ))
        echo "$ok" > "$DIR/ok"
        echo 0 > "$DIR/fail"
        if [ "$cur" = "main" ] && [ "$ok" -ge "$ok_limit" ]; then
            log "旁路由连续 ${ok} 次在线 -> 切到旁路由，关闭主路由 OpenClash"
            "$SWITCH" on >> "$LOG" 2>&1
            echo 0 > "$DIR/ok"
            echo 0 > "$DIR/fail"
        fi
    else
        fail=$(( $(read_num "$DIR/fail") + 1 ))
        echo "$fail" > "$DIR/fail"
        echo 0 > "$DIR/ok"
        if [ "$cur" = "bypass" ] && [ "$fail" -ge "$fail_limit" ]; then
            log "旁路由连续 ${fail} 次离线 -> 切回主路由，恢复 OpenClash"
            "$SWITCH" off >> "$LOG" 2>&1
            echo 0 > "$DIR/fail"
            echo 0 > "$DIR/ok"
        elif [ "$cur" = "main" ]; then
            stamp=$(date +%Y%m%d%H%M)
            if [ "$(uci get openclash.config.enable 2>/dev/null)" != "1" ]; then
                uci set openclash.config.enable=1
                uci commit openclash
                [ ! -f "$DIR/heal-enable-$stamp" ] && { log "旁路由离线：修复 openclash.enable=1"; touch "$DIR/heal-enable-$stamp"; }
            fi
            if ! /etc/init.d/openclash status >/dev/null 2>&1; then
                /etc/init.d/openclash start >/dev/null 2>&1
                [ ! -f "$DIR/heal-start-$stamp" ] && { log "旁路由离线：主路由 OpenClash 未运行，已尝试启动"; touch "$DIR/heal-start-$stamp"; }
            fi
        fi
    fi
}

status() {
    echo "=== 网关自动切换 ==="
    if is_enabled; then echo "自动守护: 已启用 (cron 每分钟)"; else echo "自动守护: 已禁用"; fi
    echo "旁路由地址: $GW"
    echo "判定阈值: 在线 $OK_LIMIT 次 / 离线 $FAIL_LIMIT 次 / DNS探测 $PROBE_DNS"
    echo "当前模式: $(get_mode)"
    if probe; then echo "旁路由探测: 在线"; else echo "旁路由探测: 离线"; fi
    echo "连续在线: $(read_num "$DIR/ok")  连续离线: $(read_num "$DIR/fail")"
    echo "cron 条目: $(crontab -l 2>/dev/null | grep -c 'gateway-auto.sh check')"
    echo "最近日志:"
    tail -12 "$LOG" 2>/dev/null || echo "  (无)"
}

case "$1" in
check)
    exec 9>"$LOCK" || exit 1
    flock -n 9 || exit 0
    do_check
    ;;
enable)
    exec 9>"$LOCK" || exit 1
    flock -n 9 || exit 0
    uci set $CFG.main.auto_enabled=1
    uci commit $CFG
    echo 0 > "$DIR/ok"
    echo 0 > "$DIR/fail"
    rm -f /root/.gateway-auto-enabled
    log "自动守护已启用：旁路在线则用旁路并停主路由 OpenClash；旁路掉线则切回主路由并恢复 OpenClash"
    do_check force
    ;;
disable)
    exec 9>"$LOCK" || exit 1
    flock -n 9 || exit 0
    uci set $CFG.main.auto_enabled=0
    uci commit $CFG
    echo 0 > "$DIR/ok"
    echo 0 > "$DIR/fail"
    log "自动守护已禁用（当前网络模式保持不变）"
    ;;
status)
    status
    ;;
*)
    echo "用法: $0 <check|enable|disable|status>"
    exit 1
    ;;
esac
