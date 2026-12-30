#!/bin/sh

# 运行日志按天分文件：/tmp/cfpick-YYYYMMDD.log；/tmp/cfpick.log 是指向当日文件的软链。
LOG_PREFIX='/tmp/cfpick'
LOG_LINK="${LOG_PREFIX}.log"
LOG_DAY="$(date +%Y%m%d)"
LOG_FILE="${LOG_PREFIX}-${LOG_DAY}.log"
PERSIST_LOG='/etc/config/cfpick.log'
RESULT_DIR='/tmp/cfpick'
IP_FILE="$RESULT_DIR/result.csv"
# ── 单实例运行锁与会话私有状态目录 ───────────────────────────
# 触发来源(cron 表达式写成 `* 19 * * 4` 时一小时能触发几十次、UI 连点、SSH 手敲)可能同时
# 拉起多个整跑进程。它们共用同一批 passwall worker 节点和同一份中间状态文件，会互相改写
# address、互删完成标记(如 result.csv.tmp.*.done)、互相触发「首完成即停」，最后各自拿到
# 残缺结果；失败路径还会整份还原 passwall 快照，把别人刚写回的 IP 一并抹掉。
# 故：① 整跑入口抢一把单实例锁；② 全部中间状态下沉到按主进程 PID 命名的会话目录 RUN_DIR。
# 共享产物(result.csv / result.csv.N / history.csv / 日志)是给 UI 看的，仍留在原路径。
RUN_LOCK_DIR="$RESULT_DIR/.run.lock"
RUN_PID_FILE="$RESULT_DIR/current_run"
# 按 worker 的运行锁：同一 worker 同时只允许一个任务，不同 worker 可并行探测。
# 全量任务（未选节点）和 replace 额外持有 __all__，与所有任务互斥。
WORKER_LOCK_ROOT="$RESULT_DIR/.worker-locks"
COMMIT_LOCK_DIR="$RESULT_DIR/.commit.lock"
RUN_REGISTRY="$RESULT_DIR/.runs"
# 成功后监测：每个成功 worker 一个后台 monitor 进程（独立于任务运行锁）。
MONITOR_LOCK_ROOT="$RESULT_DIR/.monitor-locks"
MONITOR_STATE_DIR="$RESULT_DIR/.monitor-state"
NT_RELOAD_PENDING="$RESULT_DIR/.passwall.reload"
RUN_DIR=""
IPV4_TXT='/usr/share/cfpick/ip.txt'
IPV6_TXT='/usr/share/cfpick/ipv6.txt'

SCRIPT_DIR='/usr/lib/cfpick/bin'

# 定时任务可只跑部分节点：cfpick.sh <mode> --node=<passwall section> [...]
# 为空 = 全部待测节点（保持旧行为）。
NODE_FILTER=""
node_selected() {
    [ -z "$NODE_FILTER" ] && return 0
    case " $NODE_FILTER " in
        *" $1 "*) return 0 ;;
    esac
    return 1
}

# 迭代模式：单节点候选收敛到 ≤ 此数量即保存结果提前结束（继续复测收益小）。
# 由独立参数 iterate_converge_count（迭代收敛阈值）配置，与下载实测候选数
# download_test_count 无关；node_speed_test 会按配置覆写（缺省 5，上限 100）。
ITERATE_KEEP_MAX=5

# 下载实测快速死亡：起测后 DL_FAST_FAIL_TIME 秒内平均下载不足 DL_FAST_FAIL_BYTES
# 即中止并判失败（curl --speed-limit/--speed-time），别让慢/死 IP 白等满单 IP 时限。
DL_FAST_FAIL_BYTES=1048576
DL_FAST_FAIL_TIME=5
DL_FAST_FAIL_BPS=$((DL_FAST_FAIL_BYTES / DL_FAST_FAIL_TIME))
# 探测用的本地 SOCKS 端口必须避开内核临时端口范围（默认 32768–60999）：
# 路由器繁忙时出站连接会占用 48900/50000+ 这类端口，xray 绑不上端口，
# 整轮探测的每个候选都会失败（表现为丢包 1.00）。放在 32768 以下最稳。
PROBE_PORT_BASE=18000
MONITOR_PORT_BASE=20000
# 并发任务（不同 worker 的复测/测速可以同时跑）不能都从 18000 开始用端口，
# 否则互相抢端口，先报「内核启动失败」再换端口重试，任务日志刷屏。每个任务
# 启动时原子领取一段端口（18000-19999 内，每段 32 个），用完整段才释放。
PROBE_PORT_BLOCK=32
PROBE_PORT_TASK=""
PROBE_PORT_CLAIM=""

# 复测模式（retest）：候选只取当前 result.csv + 各节点当前 address，不重新下载在线列表
RETEST_FROM_RESULT=0

function get_global_config(){
    while [[ "$*" != "" ]]; do
        eval ${1}='`uci get cfpick.global.$1`' 2>/dev/null
        shift
    done
}

function get_servers_config(){
    while [[ "$*" != "" ]]; do
        eval ${1}='`uci get cfpick.servers.$1`' 2>/dev/null
        shift
    done
}

# WARN / ERROR 级别的运行日志额外持久化到单独文件（与 tasklog 同在 /etc/cfpick，
# 单文件按大小滚动，超 1MB 时当前文件改名为 .1 后重新开始）。
WARN_LOG_FILE='/etc/cfpick/warn.log'
ERROR_LOG_FILE='/etc/cfpick/error.log'
LOG_LEVEL_MAX=1048576

_append_level_log(){
    local _f="$1" _line="$2"
    mkdir -p "$(dirname "$_f")" 2>/dev/null
    echo -e "$_line" >>"$_f" 2>/dev/null
    [ "$(wc -c < "$_f" 2>/dev/null || echo 0)" -gt "$LOG_LEVEL_MAX" ] && \
        mv -f "$_f" "${_f}.1" 2>/dev/null
    return 0
}

echolog_lvl() {
    local _lvl="$1"; shift
    local d="$(date "+%Y-%m-%d %H:%M:%S")"
    local _line="$d: [$_lvl] $*"
    log_day_guard
    echo -e "$_line"
    # monitor 拉起的复测链等后台进程会把 stdout 直接 >> 当日日志；此时上面一行
    # 已经落盘，再追加一次会让整段日志每行重复。stdout 与日志文件是同一个文件
    # 时只写一次（/proc 不可用时 -ef 为假，退回原来的双写行为）。
    [ /proc/self/fd/1 -ef "$LOG_FILE" ] || echo -e "$_line" >>"$LOG_FILE"
    case "$_lvl" in
        WARN) _append_level_log "$WARN_LOG_FILE" "$_line" ;;
        ERROR) _append_level_log "$ERROR_LOG_FILE" "$_line" ;;
    esac
}

echolog() { echolog_lvl INFO "$@"; }
echolog_warn() { echolog_lvl WARN "$@"; }
echolog_error() { echolog_lvl ERROR "$@"; }

# ── 按 worker 的运行锁 ────────────────────────────────────────────────
# 任务勾选哪些 worker，就只锁哪些；没勾选（= 全部）或 replace 额外锁 __all__，
# 与任何任务互斥。同一 worker 冲突时后到者直接跳过（不排队）；不同 worker 的
# 任务可以同时探测，下载/写回阶段再用 commit 锁全局排队。
LOCK_CAP=43200

lock_owner_alive() {
    local _pid
    _pid="$(cat "$1/pid" 2>/dev/null)"
    [ -n "$_pid" ] && [ -d "/proc/$_pid" ] && \
        grep -q 'cfpick\.sh' "/proc/$_pid/cmdline" 2>/dev/null
}

# 原子抢一个 mkdir 锁；活着的持有者未超时则返回 1（调用方跳过），死锁/超时自动接管。
lock_take() {
    local _dir="$1" _cap="${2:-$LOCK_CAP}" _pid _started _now _tries=0
    mkdir -p "$(dirname "$_dir")" 2>/dev/null
    while :; do
        if mkdir "$_dir" 2>/dev/null; then
            echo "$$" > "$_dir/pid"
            date +%s > "$_dir/started"
            return 0
        fi
        _pid="$(cat "$_dir/pid" 2>/dev/null)"
        if lock_owner_alive "$_dir"; then
            _started="$(cat "$_dir/started" 2>/dev/null)"
            case "$_started" in ''|*[!0-9]*) _started=0 ;; esac
            _now="$(date +%s)"
            if [ "$_started" -gt 0 ] && [ $((_now - _started)) -gt "$_cap" ]; then
                echolog_warn "锁 ${_dir##*/} 已持有 $((_now - _started))s 超过上限 ${_cap}s（PID ${_pid} 疑似僵死），接管"
            else
                return 1
            fi
        else
            echolog_warn "锁 ${_dir##*/} 为残留（PID ${_pid:-未知} 已不存在），接管"
        fi
        rm -rf "$_dir"
        _tries=$((_tries + 1))
        [ "$_tries" -lt 3 ] || return 1
    done
}

lock_drop() {
    [ "$(cat "$1/pid" 2>/dev/null)" = "$$" ] || return 0
    rm -rf "$1" 2>/dev/null
    return 0
}

WORKER_LOCKS_ACQUIRED=""
ACQUIRED_WORKERS=""
worker_locks_acquire() {
    local _ids="$1" _id
    ACQUIRED_WORKERS=""
    # 固定顺序逐个抢；已被别的任务占用的 worker 只跳过它自己，任务里其余的
    # worker 继续执行。一个都没抢到才整体放弃。
    for _id in $(printf '%s\n' $_ids | sort -u); do
        if lock_take "$WORKER_LOCK_ROOT/$_id.lock" "$LOCK_CAP"; then
            WORKER_LOCKS_ACQUIRED="$WORKER_LOCKS_ACQUIRED $_id"
            ACQUIRED_WORKERS="$ACQUIRED_WORKERS $_id"
        else
            echolog_warn "worker ${_id} 正在被另一个任务使用，本次跳过该 worker（任务里的其余 worker 继续）"
        fi
    done
    WORKER_LOCKS_ACQUIRED="${WORKER_LOCKS_ACQUIRED# }"
    ACQUIRED_WORKERS="${ACQUIRED_WORKERS# }"
    [ -n "$ACQUIRED_WORKERS" ]
}

worker_locks_release() {
    local _id
    for _id in $WORKER_LOCKS_ACQUIRED; do
        lock_drop "$WORKER_LOCK_ROOT/$_id.lock"
    done
    WORKER_LOCKS_ACQUIRED=""
    ACQUIRED_WORKERS=""
}

# 下载实测 + 写回阶段的全局队列：两个不同 worker 的任务可以同时探测，但同一时刻
# 只允许一个做下载/写回，避免互相抢带宽把速度测偏。后到者阻塞等待（A 方案）；
# 停止按钮只停止探测，已经跑完探测的任务仍会排队完成自己的下载和写回。
COMMIT_LOCK_HELD=0
commit_lock_acquire() {
    local _waited=0 _pid _started _now
    [ "$COMMIT_LOCK_HELD" = "1" ] && return 0
    mkdir -p "$RESULT_DIR" 2>/dev/null || return 1
    while :; do
        if mkdir "$COMMIT_LOCK_DIR" 2>/dev/null; then
            echo "$$" > "$COMMIT_LOCK_DIR/pid"
            date +%s > "$COMMIT_LOCK_DIR/started"
            COMMIT_LOCK_HELD=1
            return 0
        fi
        _pid="$(cat "$COMMIT_LOCK_DIR/pid" 2>/dev/null)"
        if lock_owner_alive "$COMMIT_LOCK_DIR"; then
            _started="$(cat "$COMMIT_LOCK_DIR/started" 2>/dev/null)"
            case "$_started" in ''|*[!0-9]*) _started=0 ;; esac
            _now="$(date +%s)"
            if [ "$_started" -gt 0 ] && [ $((_now - _started)) -gt "$LOCK_CAP" ]; then
                echolog_warn "下载锁已持有 $((_now - _started))s 超过上限（PID ${_pid} 疑似僵死），接管"
            else
                _waited=$((_waited + 1))
                if [ $((_waited % 30)) -eq 0 ]; then
                    echolog "等待其他任务完成下载/写回（已等待 ${_waited}s，PID ${_pid}）"
                fi
                [ "$_waited" -ge 14400 ] && {
                    echolog_warn "等待下载锁超过 4 小时，本次放弃"
                    return 1
                }
                sleep 1
                continue
            fi
        else
            echolog_warn "下载锁为残留（PID ${_pid:-未知} 已不存在），接管"
        fi
        rm -rf "$COMMIT_LOCK_DIR"
    done
}

commit_lock_release() {
    [ "$COMMIT_LOCK_HELD" = "1" ] || return 0
    lock_drop "$COMMIT_LOCK_DIR"
    COMMIT_LOCK_HELD=0
    nt_maybe_passwall_reload
}

# 是否还有别的任务在跑（不含自己）。用于 restart 合并与共享日志轮转。
nt_other_runs_active() {
    local _m _pid
    for _m in "$RUN_REGISTRY"/*; do
        [ -e "$_m" ] || continue
        _pid="${_m##*/}"
        [ "$_pid" = "$$" ] && continue
        if [ -d "/proc/$_pid" ] && grep -q 'cfpick\.sh' "/proc/$_pid/cmdline" 2>/dev/null; then
            return 0
        fi
    done
    return 1
}

# passwall restart 会中断其他任务正在用的 run_socks，所以只要还有别的任务在跑就
# 先记一个 pending，等最后一个任务收尾时统一 restart 一次。
nt_maybe_passwall_reload() {
    [ -f "$NT_RELOAD_PENDING" ] || return 0
    nt_other_runs_active && return 0
    rm -f "$NT_RELOAD_PENDING" 2>/dev/null
    /etc/init.d/passwall restart >/dev/null 2>&1 || echolog_warn "警告：passwall restart 失败，配置可能未实时生效"
}

nt_request_passwall_reload() {
    : > "$NT_RELOAD_PENDING" 2>/dev/null
    nt_maybe_passwall_reload
}

# 下载实测期间暂停其他 worker/任务的探测：下载会互相抢带宽，对方在下载时本任务的
# worker 在每次探测前先等一等，对方释放 commit 锁后自动继续。
# worker 的子 shell 里 $$ 仍是主进程 PID，所以锁里额外写一个 owner（worker 真实 PID）：
# owner != $$ 时即使是同一任务的 worker 也要等；只有主进程自己的锁（如内联复测）才跳过。
DOWNLOAD_WAIT_LOGGED=0
# 每轮下载实测的逐 IP 明细（供概览页任务日志使用）。只追加，按行数裁剪；
# history.csv 继续只存每轮最优，两者互不影响。
DOWNLOAD_HISTORY="/etc/cfpick/downloads.tsv"
DOWNLOAD_HISTORY_MAX=50000
wait_while_downloading() {
    local _pid _owner
    [ -d "$COMMIT_LOCK_DIR" ] || { DOWNLOAD_WAIT_LOGGED=0; return 0; }
    _pid="$(cat "$COMMIT_LOCK_DIR/pid" 2>/dev/null)"
    _owner="$(cat "$COMMIT_LOCK_DIR/owner" 2>/dev/null)"
    [ -n "$_owner" ] || _owner="$_pid"
    [ -n "$_owner" ] || { DOWNLOAD_WAIT_LOGGED=0; return 0; }
    [ "$_owner" != "$$" ] || { DOWNLOAD_WAIT_LOGGED=0; return 0; }
    lock_owner_alive "$COMMIT_LOCK_DIR" || { DOWNLOAD_WAIT_LOGGED=0; return 0; }
    if [ "$DOWNLOAD_WAIT_LOGGED" = "0" ]; then
        echolog "下载实测进行中，暂停探测，完成后自动继续"
        DOWNLOAD_WAIT_LOGGED=1
    fi
    while [ -d "$COMMIT_LOCK_DIR" ] && lock_owner_alive "$COMMIT_LOCK_DIR"; do
        [ -f "${RUN_DIR}/.nt_stop" ] && return 1
        sleep 1
    done
    DOWNLOAD_WAIT_LOGGED=0
    echolog "下载完成，继续探测"
    return 0
}

# ── 内核健康门：端口先探、启动后等监听、失败全局暂停 ──────────────────
# 端口被占用或内核没起来时，不能把候选 IP 记成丢包失败：设置本任务的暂停
# 标志，本任务所有 worker/monitor 停止探测；失败方自己换端口重试，等内核真正
# 监听端口后清除标志，大家继续。停止任务时不会无限等。
# 暂停标志放在本会话目录里：并发任务是各自独立的进程和内核，一个任务的端口
# 冲突不该把别的任务一起冻住；同一任务的 worker 共享 RUN_DIR，仍会一起等待。
CORE_PAUSE_LOGGED=0
NT_STARTED_PORT=""

core_pause_path() {
    printf '%s' "${RUN_DIR:-$RESULT_DIR}/.core-pause"
}

# 返回首选端口附近第一个空闲端口（用 python3 实际 bind 探测，不依赖
# cfpick CLI 的新命令；路由器上的 Python 包可能较旧）。
probe_free_port() {
    local _p="$1" _out
    _out=$(python3 -c 'import socket,sys
p=int(sys.argv[1])
for x in range(p, p + 500):
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("127.0.0.1", x))
        print(x)
        break
    except OSError:
        pass
    finally:
        s.close()' "$_p" 2>/dev/null)
    case "$_out" in
        ''|*[!0-9]*) printf '%s' "$_p" ;;
        *) printf '%s' "$_out" ;;
    esac
}

# 等待端口真正可连接（内核/run_socks 启动完成）。
probe_wait_port() {
    local _p="$1" _t="${2:-5}"
    [ -n "$_p" ] || return 1
    python3 -c 'import socket,sys,time
p=int(sys.argv[1]); t=float(sys.argv[2]); d=time.time()+t
while time.time() < d:
    try:
        s = socket.create_connection(("127.0.0.1", p), 0.3)
        s.close()
        sys.exit(0)
    except OSError:
        time.sleep(0.1)
sys.exit(1)' "$_p" "$_t" >/dev/null 2>&1
}

# 原子领取一段本任务专用的探测端口（mkdir 锁，跨任务互斥）。并发任务各占一段，
# 不再全部从 18000 起跳。块号 0..61 → 18000-19983，仍避开临时端口段与 monitor
# 的 20000+ 区间；领取失败（极端并发）退回固定基址，换端口重试仍能兜底。
alloc_probe_port_block() {
    [ -n "$PROBE_PORT_TASK" ] && return 0
    local _root="$RESULT_DIR/.port-claims" _b=0 _dir _owner
    mkdir -p "$_root" 2>/dev/null
    while [ "$_b" -lt 62 ]; do
        _dir="$_root/$_b"
        if mkdir "$_dir" 2>/dev/null; then
            printf '%s\n' "$$" > "$_dir/pid" 2>/dev/null
            PROBE_PORT_CLAIM="$_dir"
            PROBE_PORT_TASK=$((PROBE_PORT_BASE + _b * PROBE_PORT_BLOCK))
            return 0
        fi
        # 持有者已退出（或 PID 被别的进程复用）→ 清掉残留再重试。
        _owner="$(cat "$_dir/pid" 2>/dev/null)"
        if [ -z "$_owner" ]; then
            # mkdir 与写 pid 之间有极短窗口，别误删别的任务刚领的块。
            sleep 1
            _owner="$(cat "$_dir/pid" 2>/dev/null)"
        fi
        if [ -z "$_owner" ] || [ ! -d "/proc/$_owner" ] || \
           ! grep -q 'cfpick\.sh' "/proc/$_owner/cmdline" 2>/dev/null; then
            rm -rf "$_dir" 2>/dev/null
        fi
        _b=$((_b + 1))
    done
    PROBE_PORT_TASK="$PROBE_PORT_BASE"
    return 0
}

release_probe_port_block() {
    [ -n "$PROBE_PORT_CLAIM" ] || return 0
    [ "$(cat "$PROBE_PORT_CLAIM/pid" 2>/dev/null)" = "$$" ] && \
        rm -rf "$PROBE_PORT_CLAIM" 2>/dev/null
    PROBE_PORT_CLAIM=""
    PROBE_PORT_TASK=""
}

# 内核日志尾部：独立内核是 /tmp/etc/passwall/<flag>.log，PassWall 模式
# 的 run_socks 输出在共享 LOG_FILE。
core_log_tail() {
    local _flag="$1" _f="/tmp/etc/passwall/${_flag}.log"
    if [ -s "$_f" ]; then
        tail -n 8 "$_f" 2>/dev/null
    else
        tail -n 8 "$LOG_FILE" 2>/dev/null
    fi | tr '\n' ' '
}

core_pause_set() {
    local _node="$1" _port="$2" _new=0 _pause
    _pause="$(core_pause_path)"
    [ -f "$_pause" ] || _new=1
    printf '%s\t%s\t%s\n' "$$" "$_node" "$_port" > "$_pause" 2>/dev/null
    if [ "$_new" = "1" ]; then
        _tasklog_write event core_error info "" "" "" "" "" \
            "内核启动失败（节点 $(node_label "$_node")，端口 ${_port}），暂停所有探测并换端口重试"
    fi
}

core_pause_clear() {
    local _owner _pause
    _pause="$(core_pause_path)"
    _owner="$(awk -F '\t' 'NR==1{print $1}' "$_pause" 2>/dev/null)"
    [ "$_owner" = "$$" ] || return 0
    rm -f "$_pause" 2>/dev/null
    [ "$CORE_PAUSE_LOGGED" = "1" ] && echolog "内核已恢复监听，继续探测" >/dev/null
    CORE_PAUSE_LOGGED=0
    _tasklog_write event core_ready info "" "" "" "" "" "内核已恢复，继续探测"
    return 0
}

core_pause_wait() {
    local _pause
    _pause="$(core_pause_path)"
    [ -f "$_pause" ] || { CORE_PAUSE_LOGGED=0; return 0; }
    local _owner
    _owner="$(awk -F '\t' 'NR==1{print $1}' "$_pause" 2>/dev/null)"
    if [ -z "$_owner" ] || [ ! -d "/proc/$_owner" ]; then
        rm -f "$_pause" 2>/dev/null
        CORE_PAUSE_LOGGED=0
        return 0
    fi
    if [ "$CORE_PAUSE_LOGGED" = "0" ]; then
        echolog_warn "内核不可用（PID ${_owner}），暂停探测，等待恢复..." >/dev/null
        CORE_PAUSE_LOGGED=1
    fi
    while [ -f "$_pause" ]; do
        if [ -n "${RUN_DIR:-}" ] && [ -f "${RUN_DIR}/.nt_stop" ]; then
            return 1
        fi
        sleep 1
    done
    CORE_PAUSE_LOGGED=0
    echolog "内核已恢复，继续探测" >/dev/null
    return 0
}

# ── 会话目录与活动任务登记 ────────────────────────────────────────────
# 会话目录名用主进程 PID：worker 都是 fork 出来的子 shell，$$ 仍是主进程 PID。
register_run() {
    mkdir -p "$RUN_REGISTRY" 2>/dev/null || return 0
    {
        printf 'pid=%s\n' "$$"
        printf 'dir=%s\n' "$RUN_DIR"
        printf 'mode=%s\n' "$ACTION"
        printf 'started=%s\n' "$(date +%s)"
        printf 'workers=%s\n' "$(echo $RUN_WORKERS | tr ' ' ',')"
    } > "$RUN_REGISTRY/$$"
}

unregister_run() {
    rm -f "$RUN_REGISTRY/$$" 2>/dev/null
}

run_session_create() {
    mkdir -p "$RESULT_DIR" 2>/dev/null || { echolog_error "无法创建 $RESULT_DIR，本次跳过"; return 1; }
    RUN_DIR="$RESULT_DIR/run.$$"
    rm -rf "$RUN_DIR" 2>/dev/null
    if ! mkdir -p "$RUN_DIR" 2>/dev/null; then
        echolog_error "创建会话目录 $RUN_DIR 失败，本次跳过"
        RUN_DIR=""
        return 1
    fi
    echo "$$" > "$RUN_PID_FILE"
    reap_stale_run_dirs
    # 清掉上次被 kill -9 留下的死登记/死 worker 锁，避免面板显示幽灵任务。
    local _m _pid _d
    for _m in "$RUN_REGISTRY"/*; do
        [ -e "$_m" ] || continue
        _pid="${_m##*/}"
        if [ ! -d "/proc/$_pid" ] || ! grep -q 'cfpick\.sh' "/proc/$_pid/cmdline" 2>/dev/null; then
            rm -f "$_m" 2>/dev/null
        fi
    done
    for _d in "$WORKER_LOCK_ROOT"/*.lock; do
        [ -d "$_d" ] || continue
        lock_owner_alive "$_d" || rm -rf "$_d" 2>/dev/null
    done
    register_run
    return 0
}

run_session_destroy() {
    [ -n "$RUN_DIR" ] && rm -rf "$RUN_DIR" 2>/dev/null
    unregister_run
    rm -f "$RUN_PID_FILE" 2>/dev/null
    RUN_DIR=""
}

# 本次任务实际要测的 worker 集合（已应用 --node 过滤）。为空时回退单节点，
# 但回退节点也必须落在所选范围内，绝不偷偷改测用户没选的节点。
run_worker_ids() {
    read_node_ip_map
    local _w _out="" _seen=""
    for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-}; do
        [ -n "$_w" ] || continue
        node_selected "$_w" || continue
        case " $_seen " in *" $_w "*) continue ;; esac
        _seen="$_seen $_w"; _out="$_out $_w"
    done
    if [ -z "$_out" ] && [ -n "${node_test_node:-}" ] && node_selected "$node_test_node"; then
        _out="$node_test_node"
    fi
    echo "${_out# }"
}

# 清掉上次异常退出留下的会话目录（进程已不在），防 /tmp 内存盘被 IP 列表/结果文件撑满。
reap_stale_run_dirs() {
    local _d _p
    for _d in "$RESULT_DIR"/run.*; do
        [ -d "$_d" ] || continue
        _p="${_d##*/run.}"
        [ "$_p" = "$$" ] && continue
        [ -d "/proc/$_p" ] && continue
        rm -rf "$_d" 2>/dev/null
    done
    return 0
}

# ── 成功后监测 ────────────────────────────────────────────────────────
# worker 取得有效结果后，主流程派生一个后台 monitor 进程：每分钟复测一次
# 这个成功结果的延迟。节点配置了 DDNS 域名时按域名测（先解析，测解析出的
# 地址）；其余节点测 result.csv 里该 worker 的最优 IP。连续失败达到阈值就
# 触发该 worker 的复测，monitor 退出，由复测成功后重新拉起新的 monitor。
# worker 被下一次任务占用（worker 锁出现）时 monitor 立即退出。
# 监测进程本身不改写 passwall 配置：普通节点测已写回的 address，DDNS 节点
# 测仍是域名的 address；独立内核模式把解析出的 IP 传给 cfpick core。
MONITOR_NODE=""
MONITOR_FLAG=""
MONITOR_CLEANED=0

# 与 worker 锁不同：存活的 monitor 永远不因“持有太久”被接管（它本来就长期
# 存在）。只有进程已死（kill -9 / 重启）才清掉残留锁。
monitor_lock_take() {
    local _dir="$1" _pid _mtime _age
    mkdir -p "$(dirname "$_dir")" 2>/dev/null
    if mkdir "$_dir" 2>/dev/null; then
        echo "$$" > "$_dir/pid"
        date +%s > "$_dir/started"
        return 0
    fi
    if lock_owner_alive "$_dir"; then
        return 1
    fi
    _pid="$(cat "$_dir/pid" 2>/dev/null)"
    if [ -z "$_pid" ]; then
        # mkdir 与写 pid 之间的窗口：刚创建的锁不当作残留，避免并发清掉。
        _mtime="$(stat -c %Y "$_dir" 2>/dev/null || date -r "$_dir" +%s 2>/dev/null || echo 0)"
        case "$_mtime" in ''|*[!0-9]*) _mtime=0 ;; esac
        _age=0
        [ "$_mtime" -gt 0 ] && _age=$(( $(date +%s) - _mtime ))
        [ "$_age" -lt 10 ] && return 1
    fi
    rm -rf "$_dir" 2>/dev/null
    mkdir "$_dir" 2>/dev/null || return 1
    echo "$$" > "$_dir/pid"
    date +%s > "$_dir/started"
    return 0
}

# 该 worker 在 result.csv 里的最优 IP（按节点 ID 或备注名匹配，与复测候选一致）。
monitor_result_ip() {
    local _id="$1" _label
    _label="$(node_label "$_id")"
    sed -n '2,$p' "$IP_FILE" 2>/dev/null | grep -av '^#' | \
        awk -F, -v n="$_label" -v id="$_id" \
            'NF>=8 && $1!="" && ((NF>=9 && $9!="" && $9==id) || ((NF<9 || $9=="") && $8==n)) {print $1; exit}'
}

# 节点在 node_ip 段里配置的 DDNS 域名（DDNS 总开关关闭时为空）。
monitor_ddns_domain() {
    local _node="$1" _idx _id _dom=""
    [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ] || return 0
    for _idx in $(uci -q show cfpick 2>/dev/null | \
        sed -n "s/^cfpick\.@node_ip\[\([0-9][0-9]*\)\]=node_ip$/\1/p"); do
        _id="$(uci -q get "cfpick.@node_ip[$_idx].node" 2>/dev/null)"
        [ "$_id" = "$_node" ] || continue
        _dom="$(uci -q get "cfpick.@node_ip[$_idx].ddns_domain" 2>/dev/null)"
        break
    done
    printf '%s' "$_dom"
}

# worker 是否仍在待测节点表里（节点页删除后停止监测）。
monitor_node_configured() {
    local _id="$1" _w
    NODE_IP_MAP_LOADED=0
    read_node_ip_map
    for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-}; do
        [ "$_w" = "$_id" ] && return 0
    done
    [ "${node_test_node:-}" = "$_id" ] && return 0
    return 1
}

monitor_has_target() {
    local _dom
    _dom="$(monitor_ddns_domain "$1")"
    [ -n "$_dom" ] && return 0
    [ -n "$(monitor_result_ip "$1")" ]
}

# 经节点当前配置探测一次（不改 address）：独立内核读节点
# 已有 address（普通节点=最优 IP，DDNS 节点=域名）；独立内核模式把传入的
# _ip 写进临时内核配置。成功时 NT_MON_LAT = 平均延迟(ms)，返回 0。
# 参数: $1=node $2=ip（独立内核用，可为空）$3=probe_url $4=timeout $5=probes
#       $6=socks_port $7=flag
NT_MON_LAT=0
nt_monitor_probe() {
    local _W=$1 _ip=$2 _purl=$3 _tmo=$4 _probes=$5 _port=$6 _flag=$7
    NT_MON_LAT=0
    mkdir -p /tmp/etc/passwall 2>/dev/null
    local _fail=0 _sent=0 _recv=0 _lat="" _done=0 _notready=0 _res _code _tpre _rc
    # 明文 http 目标经代理时 time_pretransfer 只到本地握手，改用 time_starttransfer。
    local _tf
    case "$_purl" in http://*) _tf=time_starttransfer ;; *) _tf=time_pretransfer ;; esac
    if ! nt_start_core_with_retry "$_W" "$_ip" "$_port" "$_flag"; then
        return 1
    fi
    _port="${NT_STARTED_PORT:-$_port}"
    while [ "$_fail" = "0" ] && [ "$_done" -lt "$_probes" ]; do
        _res=$(curl -x socks5h://127.0.0.1:${_port} -I -skL \
            --connect-timeout 3 --max-time ${_tmo} \
            -o /dev/null -w "%{http_code}:%{${_tf}}" "${_purl}" 2>/dev/null)
        _rc=$?
        if [ $_rc -eq 7 ]; then
            _notready=$((_notready + 1))
            [ $_notready -ge 10 ] && { _fail=1; break; }
            sleep 1
            continue
        fi
        _notready=0
        _sent=$((_sent + 1))
        _done=$((_done + 1))
        _code="${_res%%:*}"
        _tpre="${_res##*:}"
        case "$_code" in
            200|204|301|302|307|308|40[0-9])
                _recv=$((_recv + 1))
                _lat="${_lat} ${_tpre}"
                ;;
            *) _fail=1 ;;
        esac
    done
    # 清理本次拉起的 SOCKS/内核（与 nt_probe_one_ip 相同）
    /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
    local _pf
    for _pf in /tmp/etc/passwall/*"${_flag}"*_plugin.pid; do
        [ -s "$_pf" ] && kill -9 "$(head -n1 "$_pf")" >/dev/null 2>&1
    done
    busybox pgrep -af "${_flag}" 2>/dev/null | awk '! /cfpick\.sh/{print $1}' | xargs kill -9 >/dev/null 2>&1
    rm -rf /tmp/etc/passwall/*"${_flag}"* 2>/dev/null
    [ "$_fail" = "0" ] || return 1
    [ "$_recv" -ge "$_probes" ] || return 1
    if [ $_recv -gt 0 ]; then
        NT_MON_LAT=$(echo "$_lat" | tr ' ' '\n' | grep -E '^[0-9.]+$' | \
            awk '{s+=$1; n++} END{ if(n>0) printf "%.2f", s/n*1000 }')
        [ -z "$NT_MON_LAT" ] && NT_MON_LAT=0
    fi
    return 0
}

monitor_write_state() {
    local _node=$1 _target=$2 _ip=$3 _lat=$4 _ok=$5 _fails=$6 _tmp
    mkdir -p "$MONITOR_STATE_DIR" 2>/dev/null || return 0
    _tmp="$MONITOR_STATE_DIR/.$_node.$$"
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$_node" "$_target" "$_ip" "$_lat" "$_ok" "$_fails" "$(date +%s)" \
        > "$_tmp" 2>/dev/null && mv -f "$_tmp" "$MONITOR_STATE_DIR/$_node" 2>/dev/null
    rm -f "$_tmp" 2>/dev/null
}

monitor_cleanup() {
    [ "${MONITOR_CLEANED:-0}" = "1" ] && return 0
    MONITOR_CLEANED=1
    local _pf
    if [ -n "${MONITOR_FLAG:-}" ]; then
        /usr/bin/cfpick core stop --flag "$MONITOR_FLAG" >/dev/null 2>&1
        for _pf in /tmp/etc/passwall/*"${MONITOR_FLAG}"*_plugin.pid; do
            [ -s "$_pf" ] && kill -9 "$(head -n1 "$_pf")" >/dev/null 2>&1
        done
        busybox pgrep -af "${MONITOR_FLAG}" 2>/dev/null | awk '! /cfpick\.sh/{print $1}' | xargs kill -9 >/dev/null 2>&1
        rm -rf /tmp/etc/passwall/*"${MONITOR_FLAG}"* 2>/dev/null
    fi
    if [ -n "${MONITOR_NODE:-}" ]; then
        rm -f "$MONITOR_STATE_DIR/$MONITOR_NODE" 2>/dev/null
        lock_drop "$MONITOR_LOCK_ROOT/$MONITOR_NODE.lock"
        echolog "监测 [$(node_label "$MONITOR_NODE" 2>/dev/null)] 结束"
    fi
    return 0
}

# 派生一个后台 monitor；已有存活的 monitor 时不重复启动。
monitor_spawn() {
    local _node="$1" _script="$SCRIPT_DIR/cfpick.sh"
    [ -n "$_node" ] || return 0
    case "${monitor_enabled:-1}" in
        0|no|false|off|OFF|False|No) return 0 ;;
    esac
    [ -x "$_script" ] || return 0
    if [ -d "$WORKER_LOCK_ROOT/$_node.lock" ] && lock_owner_alive "$WORKER_LOCK_ROOT/$_node.lock"; then
        return 0
    fi
    if [ -d "$MONITOR_LOCK_ROOT/$_node.lock" ] && lock_owner_alive "$MONITOR_LOCK_ROOT/$_node.lock"; then
        return 0
    fi
    if command -v start-stop-daemon >/dev/null 2>&1; then
        start-stop-daemon -S -b -x "$_script" -- monitor --node="$_node" \
            </dev/null >>"$LOG_FILE" 2>&1 || return 0
    elif command -v setsid >/dev/null 2>&1; then
        setsid "$_script" monitor --node="$_node" </dev/null >>"$LOG_FILE" 2>&1 &
    else
        ( "$_script" monitor --node="$_node" </dev/null >>"$LOG_FILE" 2>&1 & )
    fi
    echolog "监测 [$(node_label "$_node")] 已启动：每 ${monitor_interval:-60}s 复测一次成功结果（首轮 ${monitor_interval:-60}s 后），连续 ${monitor_failures:-3} 次失败触发复测"
    return 0
}

# 新任务开始测这些 worker 时，结束它们上一轮的后台 monitor。
monitor_stop_for() {
    local _w _d _pid _age
    for _w in $1; do
        _d="$MONITOR_LOCK_ROOT/$_w.lock"
        [ -d "$_d" ] || continue
        if ! lock_owner_alive "$_d"; then
            # 刚 mkdir 还没写 pid 的锁属于正在启动的 monitor，别误删。
            if [ ! -s "$_d/pid" ]; then
                _age="$(stat -c %Y "$_d" 2>/dev/null || date -r "$_d" +%s 2>/dev/null || echo 0)"
                case "$_age" in ''|*[!0-9]*) _age=0 ;; esac
                [ "$_age" -gt 0 ] && [ $(( $(date +%s) - _age )) -lt 10 ] && continue
            fi
            rm -rf "$_d" 2>/dev/null
            continue
        fi
        _pid="$(cat "$_d/pid" 2>/dev/null)"
        [ -n "$_pid" ] || continue
        if kill "$_pid" 2>/dev/null; then
            echolog "监测 [$(node_label "$_w")] 因新任务开始而停止"
        fi
    done
}

# 监测间隔：期间 worker 被新任务占用则返回 1（调用方退出监测）。
# 新启动的 monitor 第一轮探前也走这里——刚写回最优 IP/DDNS 还在传播时立刻探测，
# 一次瞬时超时就会触发整条复测链，等满一个常规间隔再探更稳。
monitor_wait_interval() {
    local _mn="$1" _secs="$2" _elapsed=0
    while [ "$_elapsed" -lt "$_secs" ]; do
        if [ -d "$WORKER_LOCK_ROOT/$_mn.lock" ] && \
           lock_owner_alive "$WORKER_LOCK_ROOT/$_mn.lock"; then
            echolog "监测 [$(node_label "$_mn")] worker 已被新任务触发，退出监测"
            return 1
        fi
        sleep 1
        _elapsed=$((_elapsed + 1))
    done
    return 0
}

# ── 断网判定（稳定参考 IP）────────────────────────────────────────────
# 监测探测失败有两种原因：节点侧真的坏了，或者只是本机断网（光猫/上游掉线、
# WiFi 挤掉线）。后者不该计入失败阈值，更不该触发复测链。用稳定的公共参考
# 地址（netcheck_target，默认阿里 DNS 223.5.5.5）直接判断本机联网——注意
# 这是绕过代理的本机直连探测，参考地址不响应时视本机断网。
# 判定方式：先 ping（ICMP），不通再向该地址发一次 DNS 查询（主流参考地址都
# 是公共 DNS，部分环境禁 ICMP）；两种方式连试两轮都不通才判断网，单次失败可
# 能只是瞬时丢包。返回 0 = 断网，1 = 联网/未启用判定。
NETCHECK_HOST=""
net_offline() {
    [ -n "$NETCHECK_HOST" ] || return 1
    local _i
    for _i in 1 2; do
        ping -c1 -W2 "$NETCHECK_HOST" >/dev/null 2>&1 && return 1
        nslookup one.one.one.one "$NETCHECK_HOST" >/dev/null 2>&1 && return 1
        [ "$_i" = 1 ] && sleep 1
    done
    return 0
}

# net_offline 的 10s 缓存版：断网挂起时每个 worker 的高频探测循环都会过闸门，
# 不缓存的话几千个候选 IP 会把 ping/nslookup 打爆。各进程独立缓存足够。
# 返回值约定与 net_offline 相同：0 = 断网，1 = 在线（调用方按 `&&` 读）。
NET_CHK_TS=0
NET_CHK_OFFLINE=1
net_offline_cached() {
    [ -n "$NETCHECK_HOST" ] || return 1
    local _now
    _now="$(date +%s)"
    if [ $(( _now - NET_CHK_TS )) -lt 10 ]; then
        [ "$NET_CHK_OFFLINE" = "1" ] && return 0 || return 1
    fi
    NET_CHK_TS="$_now"
    # net_offline 约定 0=断网（`&& return 1` 早退那种 shell 惯例），if 会把
    # 0 当真分支，所以这里显式按退出码翻转，别写成 `if net_offline; then`。
    if net_offline; then
        NET_CHK_OFFLINE=1
    else
        NET_CHK_OFFLINE=0
    fi
    [ "$NET_CHK_OFFLINE" = "1" ] && return 0 || return 1
}

# 断网闸门：定时任务和手动任务最终都只在测速这一层拦（cron 层不加）。
# 本机断网时不空跑一堆注定失败的探测，也不把候选全测死：挂在闸门上等网络
# 恢复再继续。任务入口在闸门上保持 worker 锁 → 后续触发直接跳过，不会堆积。
# 返回 0 = 已联网（或未启用判定）；1 = 等待期间收到停止请求。
NT_NET_LOGGED=0
net_wait_online() {
    net_offline_cached || return 0
    if [ "$NT_NET_LOGGED" = "0" ]; then
        NT_NET_LOGGED=1
        echolog_error "稳定参考 ${NETCHECK_HOST} 无响应，判定本机断网，挂起等待网络恢复"
        _tasklog_write event net_wait info "" "" "" "" "" \
            "本机断网（稳定参考 ${NETCHECK_HOST} 无响应），任务挂起等待网络恢复"
    fi
    while net_offline_cached; do
        if [ -n "${RUN_DIR:-}" ] && [ -f "${RUN_DIR}/.nt_stop" ]; then
            echolog "断网等待期间收到停止请求，退出"
            NT_NET_LOGGED=0
            return 1
        fi
        sleep 5
    done
    echolog "网络已恢复，继续测速"
    _tasklog_write event net_ready info "" "" "" "" "" "网络已恢复，任务继续"
    NT_NET_LOGGED=0
    return 0
}

# monitor 入口：cfpick.sh monitor --node=<id>
monitor_worker() {
    local _node="" _x
    for _x in $NODE_FILTER; do _node="$_x"; break; done
    [ -n "$_node" ] || { echolog "monitor 需要 --node"; return 2; }
    MONITOR_NODE="$_node"
    case "${monitor_enabled:-1}" in
        0|no|false|off|OFF|False|No) return 0 ;;
    esac

    local _iv="${monitor_interval:-60}" _max="${monitor_failures:-3}"
    case "$_iv" in ''|*[!0-9]*) _iv=60 ;; esac
    [ "$_iv" -ge 10 ] 2>/dev/null || _iv=10
    [ "$_iv" -le 3600 ] 2>/dev/null || _iv=3600
    case "$_max" in ''|*[!0-9]*) _max=3 ;; esac
    [ "$_max" -ge 1 ] 2>/dev/null || _max=1
    [ "$_max" -le 10 ] 2>/dev/null || _max=10

    if ! monitor_lock_take "$MONITOR_LOCK_ROOT/$_node.lock"; then
        echolog "监测 [$(node_label "$_node")] 已有监测进程，跳过"
        return 0
    fi
    MONITOR_FLAG="mon_$$"
    trap 'monitor_cleanup; exit 0' EXIT INT TERM


    local _purl="${node_test_url:-https://www.google.com/generate_204}"
    local _tmo="${node_test_timeout:-5}" _probes="${node_test_probes:-3}"
    case "$_tmo" in ''|*[!0-9]*) _tmo=5 ;; esac
    [ "$_tmo" -ge 1 ] 2>/dev/null || _tmo=5
    case "$_probes" in ''|*[!0-9]*) _probes=3 ;; esac
    [ "$_probes" -ge 1 ] 2>/dev/null || _probes=3
    [ "$_probes" -le 5 ] 2>/dev/null || _probes=5
    # 每个 monitor 用自己的 PID 派生端口，互不冲突（每次探测结束即释放）。
    local _port=$((MONITOR_PORT_BASE + ($$ % 4000)))

    echolog "监测 [$(node_label "$_node")] 开始：每 ${_iv}s 复测一次成功结果（首轮 ${_iv}s 后），连续 ${_max} 次失败触发复测"
    local _fails=0 _domain _ip _target _result_ip _ok _lat _last_sig="" _sig _first_probe=1
    while :; do
        read_config
        case "${monitor_enabled:-1}" in
            0|no|false|off|OFF|False|No)
                echolog "监测 [$(node_label "$_node")] 已关闭，退出"
                break
                ;;
        esac
        # 每轮循环都重读参考地址：设置页改了目标/开关不用等复测结束才生效。
        case "${netcheck_enabled:-1}" in
            0|no|false|off|OFF|False|No) NETCHECK_HOST="" ;;
            *) NETCHECK_HOST="${netcheck_target:-223.5.5.5}" ;;
        esac
        if net_offline_cached; then
            echolog_error "监测 [$(node_label "$_node")] 稳定参考 ${NETCHECK_HOST} 无响应，判定本机断网，本轮跳过"
            monitor_wait_interval "$_node" "$_iv" || break
            continue
        fi
        if [ -d "$WORKER_LOCK_ROOT/$_node.lock" ] && \
           lock_owner_alive "$WORKER_LOCK_ROOT/$_node.lock"; then
            echolog "监测 [$(node_label "$_node")] worker 已被新任务触发，退出监测"
            break
        fi
        if ! monitor_node_configured "$_node"; then
            echolog "监测 [$(node_label "$_node")] 已从待测节点表移除，退出"
            break
        fi

        # 刚启动的 monitor 先等满一个常规间隔：此时最优 IP 刚写回、DDNS 还在传播，
        # 立刻探测容易因为一次瞬时失败触发整条复测链。等待期间配置变化/worker
        # 被占用都会在回到循环顶部时重新判断。
        if [ "$_first_probe" = "1" ]; then
            _first_probe=0
            monitor_wait_interval "$_node" "$_iv" || break
            continue
        fi

        _domain="$(monitor_ddns_domain "$_node")"
        _ip=""
        _target=""
        if [ -n "$_domain" ]; then
            _ip="$(retest_resolve_host "$_domain" | head -n1)"
            _target="$_domain"
            # DDNS 刚更新时本机 DNS 常有负缓存/延迟：域名解析为空或仍指向旧 IP
            # 时不能当成节点失败，否则 monitor 每分钟触发复测形成死循环。
            # 先测已发布的最优 IP，等域名解析追上来再切回域名。
            _result_ip="$(monitor_result_ip "$_node")"
            if [ -n "$_result_ip" ] && [ "$_ip" != "$_result_ip" ]; then
                if [ -z "$_ip" ]; then
                    echolog_warn "监测 [$(node_label "$_node")] ${_domain} 暂未解析，先测已发布的最优 IP ${_result_ip}"
                else
                    echolog_warn "监测 [$(node_label "$_node")] ${_domain} 解析为 ${_ip}，与最新结果 ${_result_ip} 不一致，先测已发布的最优 IP"
                fi
                _ip="$_result_ip"
            fi
        else
            _ip="$(monitor_result_ip "$_node")"
            _target="$_ip"
        fi
        if [ -z "$_target" ]; then
            echolog "监测 [$(node_label "$_node")] 节点已删除或没有可监测的结果，退出"
            break
        fi
        # 休眠期间可能已经跑完一次短任务：成功结果变了就换目标并清零失败计数。
        _sig="${_target}|${_ip}"
        if [ -n "$_last_sig" ] && [ "$_sig" != "$_last_sig" ]; then
            _fails=0
            echolog "监测 [$(node_label "$_node")] 成功结果已更新（${_target}），失败计数清零"
        fi
        _last_sig="$_sig"

        _ok=-1
        _lat=0
        if [ -z "$_ip" ]; then
            _ok=0
            echolog_warn "监测 [$(node_label "$_node")] ${_target} 域名无解析"
        elif [ -d "$COMMIT_LOCK_DIR" ] && lock_owner_alive "$COMMIT_LOCK_DIR"; then
            echolog "监测 [$(node_label "$_node")] 其他任务正在下载实测，本轮跳过"
        elif ! core_pause_wait; then
            echolog "监测 [$(node_label "$_node")] 等待内核时收到停止，退出"
            break
        elif nt_monitor_probe "$_node" "$_ip" "$_purl" "$_tmo" "$_probes" \
             "$_port" "${MONITOR_FLAG}_$(date +%s)"; then
            _ok=1
            _lat="$NT_MON_LAT"
        else
            _ok=0
        fi

        if [ "$_ok" = "1" ]; then
            _fails=0
            monitor_write_state "$_node" "$_target" "$_ip" "$_lat" 1 0
            echolog "监测 [$(node_label "$_node")] ${_target} 延迟 ${_lat}ms [正常]"
        elif [ "$_ok" = "0" ]; then
            # 探测失败后再复核一次本机联网：网络可能在探测途中掉线。
            if net_offline_cached; then
                echolog_error "监测 [$(node_label "$_node")] ${_target} 失败，但稳定参考 ${NETCHECK_HOST} 也无响应，判定本机断网，本轮不计失败"
            else
                _fails=$((_fails + 1))
                monitor_write_state "$_node" "$_target" "$_ip" 0 0 "$_fails"
                echolog_warn "监测 [$(node_label "$_node")] ${_target} 失败（连续 ${_fails}/${_max} 次）"
                _tasklog_write event monitor_fail info "" "" "" "" "" \
                    "监测 $(node_label "$_node") 失败（连续 ${_fails}/${_max} 次）"
                if [ "$_fails" -ge "$_max" ]; then
                    _tasklog_write event monitor_retest info "" "" "" "" "" \
                        "监测 $(node_label "$_node") 连续 ${_fails} 次失败，触发该 worker 复测"
                    echolog_warn "监测 [$(node_label "$_node")] 连续 ${_max} 次失败，触发快速复测 + 正常复测"
                    # 两遍复测都失败（没有产出新结果）时再来第三轮：改用普通测速
                    # 候选刷新 IP 列表；否则正常复测成功后直接结束。
                    (
                        "$SCRIPT_DIR/cfpick.sh" retest --quick --node="$_node" \
                            </dev/null >>"$LOG_FILE" 2>&1
                        "$SCRIPT_DIR/cfpick.sh" retest --node="$_node" \
                            </dev/null >>"$LOG_FILE" 2>&1
                        if [ $? -ne 0 ]; then
                            echolog_warn "监测 [$(node_label "$_node")] 两轮复测均无新结果，第三轮改为普通测速候选"
                            "$SCRIPT_DIR/cfpick.sh" retest --refresh --node="$_node" \
                                </dev/null >>"$LOG_FILE" 2>&1
                        fi
                    ) &
                    break
                fi
            fi
        fi

        # 等待下一分钟；期间 worker 被任务占用则立即退出，把节点让给任务。
        monitor_wait_interval "$_node" "$_iv" || break
    done
    monitor_cleanup
    return 0
}

# 列出 cfpick 中 ip_list 命名段的编号（list1..listN），按数字升序空格分隔。
function list_section_numbers(){
    uci -q show cfpick 2>/dev/null | \
        sed -n 's/^cfpick\.list\([0-9][0-9]*\)=ip_list$/\1/p' | \
        sort -n | tr '\n' ' ' | sed 's/[[:space:]]*$//'
}

function read_config(){
    get_global_config "enabled" "custom_cron_enabled" "custom_cron" "tl" "tll" "tlr" "ip_source" "custom_ip_file" "custom_allip" "ip_online_url" "ip_online_regions" "node_test_node" "node_test_url" "node_test_count" "node_test_timeout" "node_test_probes" "node_test_threads" "download_test_enabled" "download_test_count" "download_test_size" "download_test_url" "download_test_time" "retest_threshold" "asn_slot_count" "subnet_fail_limit" "iterate_enabled" "iterate_minutes" "iterate_converge_count" "tasklog_retention_days" "standalone_enabled" "standalone_core" "monitor_enabled" "monitor_interval" "monitor_failures" "netcheck_enabled" "netcheck_target"
    get_servers_config "ssr_services" "ssr_enabled" "passwall_enabled" "passwall_services" "passwall2_enabled" "passwall2_services" "bypass_enabled" "bypass_services" "vssr_enabled" "vssr_services" "DNS_enabled" "AliDNS_ip_count" "HOST_enabled" "MosDNS_enabled" "MosDNS_ip_count" "openclash_restart" "AstraDNS_enabled" "AstraDNS_config" "AstraDNS_bin"
    # CM 备选 IP 列表（ip_list 命名段 list1..listN；默认 5 个，操作台可添加更多）
    IP_LIST_NUMS="$(list_section_numbers)"
    [ -n "$IP_LIST_NUMS" ] || IP_LIST_NUMS="1 2 3 4 5"
    local _n
    for _n in $IP_LIST_NUMS; do
        eval "list${_n}_enabled=\$(uci get cfpick.list${_n}.enabled 2>/dev/null)"
        eval "list${_n}_name=\$(uci get cfpick.list${_n}.name 2>/dev/null)"
        eval "list${_n}_regions=\$(uci get cfpick.list${_n}.regions 2>/dev/null)"
        eval "list${_n}_port=\$(uci get cfpick.list${_n}.port 2>/dev/null)"
        # 该列表自己的延迟上限（ms），0/空 = 跟随全局 tl。不同地区标准不同，
        # 例：港日列表 120ms、美欧列表 300ms。
        eval "list${_n}_latency_max=\$(uci get cfpick.list${_n}.latency_max 2>/dev/null)"
    done
}

# 迁移：旧配置只有全局 ip_online_regions、无 ip_list 段时，把它写入 list1 作为默认列表。
# 仅在 ip_source==online 且 list1_regions 为空且 ip_online_regions 非空时执行一次。
function migrate_ip_online_regions(){
    [ "${ip_source:-}" = "online" ] || return 0
    [ -n "${ip_online_regions:-}" ] || return 0
    [ -z "${list1_regions:-}" ] || return 0
    uci set cfpick.list1.enabled='1'
    uci set cfpick.list1.regions="${ip_online_regions}"
    uci commit cfpick
    list1_enabled=1
    list1_regions="${ip_online_regions}"
    echolog "迁移：将旧 ip_online_regions (${ip_online_regions}) 写入 list1 作为默认 CM IP 列表"
}

# 读取 node_ip 段（匿名段）→ 建 nodeid→ip_list 映射，存入 shell 变量 node_ip_list_<nodeid>。
# 用 `uci show` 找 section 索引，再按 `cfpick.@node_ip[N].xxx` 逐项读取。不能依赖
# uci show 的字段顺序：同一个段的 .node / .ip_list 可能任意先后出现，按行顺序解析
# 会漏掉「ip_list 在 node 前面」的段，导致该 worker 静默回退到默认 list1。
# node id 形如 cfg0a1b2c，是合法 shell 变量后缀。
NODE_IP_MAP_LOADED=0
NODE_IP_WORKERS=""
function read_node_ip_map(){
    [ "$NODE_IP_MAP_LOADED" = "1" ] && return 0
    NODE_IP_WORKERS=""
    local idx _node _list
    for idx in $(uci show cfpick 2>/dev/null | \
        sed -n "s/^cfpick\.@node_ip\[\([0-9][0-9]*\)\]=node_ip$/\1/p"); do
        _node="$(uci -q get "cfpick.@node_ip[$idx].node" 2>/dev/null)"
        _list="$(uci -q get "cfpick.@node_ip[$idx].ip_list" 2>/dev/null)"
        _probe="$(uci -q get "cfpick.@node_ip[$idx].probe_url" 2>/dev/null)"
        _dl="$(uci -q get "cfpick.@node_ip[$idx].download_url" 2>/dev/null)"
        [ -n "$_node" ] || continue
        NODE_IP_WORKERS="$NODE_IP_WORKERS $_node"
        eval "node_ip_list_${_node}=\${_list:-}"
        eval "node_ip_probe_${_node}=\${_probe:-}"
        eval "node_ip_dl_${_node}=\${_dl:-}"
    done
    NODE_IP_WORKERS="${NODE_IP_WORKERS# }"
    NODE_IP_MAP_LOADED=1
}

# 计算默认列表 = 数字序第一个 enabled=1 的 ip_list（list1..listN）。无启用则空。
# 必须在主 shell（非 command substitution）里调一次，结果存 DEFAULT_IP_LIST 供 resolve_node_list 复用。
DEFAULT_IP_LIST=""
function compute_default_ip_list(){
    [ -n "$DEFAULT_IP_LIST" ] && return 0
    local _n _e
    for _n in ${IP_LIST_NUMS:-1 2 3 4 5}; do
        eval "_e=\${list${_n}_enabled:-0}"
        if [ "$_e" = "1" ]; then DEFAULT_IP_LIST="list${_n}"; break; fi
    done
}

# 返回某 passwall worker 节点应使用的列表 id（list1..list5），或空（→ 调用方走全量 :443）。
# 优先 node_ip 段显式指派（且该列表 enabled=1）；否则回退 DEFAULT_IP_LIST。
# 本函数无副作用、无 echolog，可在 command substitution 内安全调用。
function resolve_node_list(){
    local nodeid="$1"
    local _v _e
    eval "_v=\${node_ip_list_${nodeid}:-}"
    if [ -n "$_v" ]; then
        eval "_e=\${list${_v#list}_enabled:-0}"
        [ "$_e" = "1" ] && { echo "$_v"; return 0; }
    fi
    echo "$DEFAULT_IP_LIST"
}

# 返回某 worker 所属 CM 列表的延迟上限（ms）；0 = 跟随全局 tl。
# 只在 command substitution 内调用；compute_default_ip_list 幂等，可在子 shell 里补算。
function node_latency_max(){
    local nodeid="$1" _n _v
    compute_default_ip_list
    _n=$(resolve_node_list "$nodeid")
    [ -n "$_n" ] || { echo 0; return 0; }
    eval "_v=\${list${_n#list}_latency_max:-0}"
    case "$_v" in ''|*[!0-9]*) _v=0 ;; esac
    echo "$_v"
}

# 任务日志里的节点显示名：只显示备注名，没有备注名时回退 ID。只读，可在 $() 内调用。
function node_label(){
    local _id="$1" _name
    _name="$(uci -q get "passwall.${_id}.remarks" 2>/dev/null)"
    if [ -n "$_name" ] && [ "$_name" != "$_id" ]; then
        printf '%s' "$_name"
    else
        printf '%s' "$_id"
    fi
}

# ── 每日运行日志 ───────────────────────────────────────────────────
# 每天一个 /tmp/cfpick-YYYYMMDD.log，/tmp/cfpick.log 软链到当天文件；最多保留
# 10 个每日文件。任务日志 (/etc/cfpick/tasklog.tsv) 另外按天保留 30 天。
function ensure_daily_log(){
    local _today _f _count _n
    _today="$(date +%Y%m%d)"
    LOG_DAY="$_today"
    LOG_FILE="${LOG_PREFIX}-${_today}.log"
    if [ -f "$LOG_LINK" ] && [ ! -L "$LOG_LINK" ]; then
        cat "$LOG_LINK" >> "$LOG_FILE" 2>/dev/null
        rm -f "$LOG_LINK" 2>/dev/null
    fi
    ln -sf "$LOG_FILE" "$LOG_LINK" 2>/dev/null
    rm -f "${LOG_LINK}".[0-9] "${LOG_LINK}".[0-9][0-9] 2>/dev/null
    _count=$(ls -1 "${LOG_PREFIX}"-*.log 2>/dev/null | wc -l)
    case "$_count" in ''|*[!0-9]*) _count=0 ;; esac
    if [ "$_count" -gt 10 ] 2>/dev/null; then
        _n=$((_count - 10))
        ls -1 "${LOG_PREFIX}"-*.log 2>/dev/null | sort | head -n "$_n" |             while read -r _f; do rm -f "$_f" 2>/dev/null; done
    fi
}

function log_day_guard(){
    [ -n "${LOG_DAY:-}" ] || { ensure_daily_log; return 0; }
    [ "$(date +%Y%m%d)" = "$LOG_DAY" ] && return 0
    ensure_daily_log
}

# 滚动归档上一次运行的日志，最多保留 5 份（/tmp 内存盘，重启即清，不写 flash）。
# .log.1 = 上一次运行，.log.5 = 最旧；本次运行写 .log 本体。SSH 查看：cat /tmp/cfpick.log.1
function rotate_log_files(){
    local i
    [ -f "$LOG_FILE" ] || return 0
    rm -f "${LOG_FILE}.5"
    for i in 4 3 2 1; do
        [ -f "${LOG_FILE}.$i" ] && mv -f "${LOG_FILE}.$i" "${LOG_FILE}.$((i+1))"
    done
    mv -f "$LOG_FILE" "${LOG_FILE}.1"
}

# 日志超限滚动：单次长跑（迭代模式逐 IP 打进度行）会把 .log 撑到数 MB~数十 MB，
# 拖慢 LuCI 日志页首次加载。超 10MB 就滚动归档（echolog 按路径追加，rename 后自动写新文件）。
# 在 worker 每 IP 循环里调用（每次探测 5~10s 一回，wc -c 开销可忽略）。
function log_size_guard(){
    # 每日一个文件：超过 20MB 时清空当日日志，而不是再滚一个 .1 文件。
    [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 20971520 ] && {
        : > "$LOG_FILE"
        echolog_warn "当日日志超过 20MB，已清空当日日志"
    }
    return 0
}

function rotate_result_files(){
    # 滚动保存result.csv文件，最多保存10个版本
    if [ -f "$IP_FILE" ]; then
        # 删除最旧的文件 (.9)
        [ -f "${IP_FILE}.9" ] && rm -f "${IP_FILE}.9"

        # 从.8到.1逐级重命名
        for i in 8 7 6 5 4 3 2 1; do
            if [ -f "${IP_FILE}.$i" ]; then
                mv "${IP_FILE}.$i" "${IP_FILE}.$((i+1))"
            fi
        done

        # 将当前的result.csv重命名为result.csv.1
        mv "$IP_FILE" "${IP_FILE}.1"
    fi
}

function first_result_ip(){
    sed -n '2,$p' "$1" 2>/dev/null | grep -v '^#' | awk -F, 'NF >= 7 && $1 != "" { print $1; exit }'
}

# 解析主机名当前指向的 IP（一行一个）。优先 resolveip；没有该命令时退回 nslookup。
retest_resolve_host() {
    local host="$1"
    [ -n "$host" ] || return 0
    if command -v resolveip >/dev/null 2>&1; then
        resolveip "$host" 2>/dev/null
        return 0
    fi
    nslookup "$host" 2>/dev/null | awk '
        /^Name:/ { seen=1; next }
        /^Address( [0-9]+)?:/ && seen { print $NF }'
}

# 节点所属 IP 列表允许的地址族（用于复测候选与当前最优 IP 的跨族过滤）：
# 列表勾了 V6 才允许 IPv6，列表含国家码/未限制才允许 IPv4；列表信息缺失时不过滤。
# 参数: $1=nodeid $2=ip；返回 0 表示允许。
retest_node_family() {
    local _node="$1" _ip="$2" _n _regions _want6=0 _rest _is6=0
    case "$_ip" in
        *:*) _is6=1 ;;
        *) _is6=0 ;;
    esac
    _n="$(resolve_node_list "$_node")"
    if [ -z "$_n" ]; then
        return 0
    fi
    eval "_regions=\${list${_n#list}_regions:-}"
    if [ -z "$_regions" ]; then
        return 0
    fi
    case " $(printf '%s' "$_regions" | tr '[:lower:]' '[:upper:]' | tr ',' ' ') " in
        *" V6 "*) _want6=1 ;;
    esac
    _rest=$(printf '%s' "$_regions" | tr '[:lower:]' '[:upper:]' | sed 's/V6//g; s/[[:space:],]//g')
    if [ "$_is6" = "1" ]; then
        [ "$_want6" = "1" ]
    else
        [ -n "$_rest" ]
    fi
}

# ── 复测现有最优 IP（retest 入口）─────────────────────────────
# 不重新下载在线列表：候选 = 各节点当前 address + DDNS 域名当前解析的 IP
# + 当前 result.csv 中该节点的行。用于对「已经优选出来的一小撮 IP」做一轮
# 延迟 + 下载实测，快速确认/重排，不必再拉 1~2 万条 CM 源。
# DDNS 节点的 address 是它自己的域名（不是 IP），若只按 address 取候选会是
# 空的、这些节点每轮都被跳过；所以额外解析 DDNS 域名，把当前发布的 IP 也
# 纳入复测（橙云代理时解析到的是 Cloudflare 节点，不能当候选，故跳过）。
build_retest_list_one() {
    # 注意：不能写成 local nodeid="$1" out="...${nodeid}..." —— shell 会先展开整条 local
    # 命令的所有 RHS 再赋值，${nodeid} 此时还未定义（set -u 下直接报 unbound variable）。
    local nodeid="$1" maxn="$2"
    local out="${RUN_DIR}/retest_ips_${nodeid}.txt"
    local remarks addr dom tmp="${out}.tmp" rows="${out}.rows" keys=" " key
    local lim="${DL_TEST_COUNT:-5}" _kcount=0 _rip _ra _cnt
    case "$lim" in ''|*[!0-9]*) lim=5 ;; esac
    [ "$lim" -ge 1 ] 2>/dev/null || lim=5
    [ "$lim" -le 10 ] 2>/dev/null || lim=10
    remarks=$(uci -q get "passwall.${nodeid}.remarks" 2>/dev/null)
    remarks="${remarks//,/ }"
    addr=$(uci -q get "passwall.${nodeid}.address" 2>/dev/null)
    : > "$tmp" 2>/dev/null || return 1
    # 当前已应用的地址通常就是上次的最优选，放在最前面一起复测；非 IP（域名等）跳过
    case "$addr" in
        ''|*[!0-9a-fA-F:.]*) ;;
        *) echo "$addr" >> "$tmp" ;;
    esac
    # DDNS 节点：address 是域名，用域名当前解析出的 IP 当复测候选（即上次发布的 IP）。
    # 按节点列表的地址族过滤：IPv4 节点丢弃域名解析出的残留 AAAA，V6 节点丢弃 A。
    dom=$(nt_node_ddns_domain "$nodeid" 2>/dev/null)
    if [ -n "$dom" ] && [ "$(uci -q get cfpick.global.ddns_proxied 2>/dev/null)" != "1" ]; then
        retest_resolve_host "$dom" 2>/dev/null | while IFS= read -r _rip; do
            [ -n "$_rip" ] || continue
            retest_node_family "$nodeid" "$_rip" && printf '%s\n' "$_rip"
        done >> "$tmp"
    fi
    if [ -f "$IP_FILE" ] && [ -n "$remarks" ]; then
        sed -n '2,$p' "$IP_FILE" 2>/dev/null | grep -av '^#' | \
            awk -F, -v n="$remarks" -v id="$nodeid" \
                'NF>=8 && $1!="" && ((NF>=9 && $9!="" && $9==id) || ((NF<9 || $9=="") && $8==n)) {print $1}' \
            > "${rows}.raw" 2>/dev/null
        : > "$rows"
        while IFS= read -r _rip; do
            [ -n "$_rip" ] || continue
            retest_node_family "$nodeid" "$_rip" && printf '%s\n' "$_rip" >> "$rows"
        done < "${rows}.raw"
        rm -f "${rows}.raw"
        # 复测也按机房控制：从上次结果（下载速度降序/延迟升序）里选出前 lim 个机房
        # （lim 复用「每节点候选数」设置，即 download_test_count）；IPv6/无 ASN 的
        # IP 按每个 IP 单独算一组。随后把这些机房的全部结果行加入复测候选。
        while IFS= read -r _rip; do
            [ -n "$_rip" ] || continue
            _ra="$(asn_of_ip "$_rip")"
            [ -n "$_ra" ] || _ra="ip:$_rip"
            case "$keys" in *" $_ra "*) continue ;; esac
            [ "$_kcount" -ge "$lim" ] && break
            keys="${keys}${_ra} "
            _kcount=$((_kcount + 1))
        done < "$rows"
        while IFS= read -r _rip; do
            [ -n "$_rip" ] || continue
            _ra="$(asn_of_ip "$_rip")"
            [ -n "$_ra" ] || _ra="ip:$_rip"
            case "$keys" in *" $_ra "*) echo "$_rip" >> "$tmp" ;; esac
        done < "$rows"
        rm -f "$rows"
    fi
    awk '!seen[$0]++' "$tmp" | head -n "$maxn" > "$out"
    rm -f "$tmp"
    _cnt=$(grep -c . "$out" 2>/dev/null)
    case "$_cnt" in ''|*[!0-9]*) _cnt=0 ;; esac
    echolog "复测名单 [$(node_label "$nodeid")]：从上次结果按机房取 top-${lim}，候选 ${_cnt} 个（${_kcount} 个机房）"
    [ -s "$out" ]
}

# 为所有可能的待测节点建复测候选文件。返回 0 = 至少一个节点有候选。
# 节点来源：node_ip 段的 worker + 旧 passwall_services + 单节点回退 node_test_node。
build_retest_ip_lists() {
    local maxn="$1" _w _seen="" _any=0
    for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-} ${node_test_node:-}; do
        [ -n "$_w" ] || continue
        node_selected "$_w" || continue
        case " $_seen " in *" $_w "*) continue ;; esac
        _seen="$_seen $_w"
        build_retest_list_one "$_w" "$maxn" && _any=1
    done
    [ "$_any" = "1" ]
}

# 持久历史：把每次合并的「各节点最优」追加到 /etc/cfpick/history.csv。
# /tmp 下的 result.csv.* 是内存盘（重启即清）且仅 10 份，图表的长期历史依赖此文件。
# 格式与 result.csv 兼容：每块以 "# Speed test time: ..." 开头，其后为该次各节点最优行
# （全局延迟升序中每节点首次出现的行），每次 ≤ 待测节点数行。行数超限尾部修剪。
HISTORY_DIR=/etc/cfpick
HISTORY_MAX_LINES=5000
function append_persistent_history(){
    local mfile="$1"
    [ -f "$mfile" ] || return 0
    # 升级后的首次归档顺手补齐旧历史的 ASN 列；marker 存在后不再扫描。
    history_backfill_asn
    if mkdir -p "$HISTORY_DIR" 2>/dev/null; then
        {
            grep -a '^# Speed test time:' "$mfile" | head -n1
            sed -n '2,$p' "$mfile" | grep -av '^#' | \
                awk -F, 'NF>=8 && $1!="" && $8!="" { k=(NF>=9 && $9!="")?$9:$8; if (!seen[k]++) print }' | \
                asn_annotate_history
        } >> "$HISTORY_DIR/history.csv"
        if [ "$(wc -l < "$HISTORY_DIR/history.csv")" -gt "$HISTORY_MAX_LINES" ]; then
            tail -n "$HISTORY_MAX_LINES" "$HISTORY_DIR/history.csv" \
                > "$HISTORY_DIR/history.csv.new" && mv -f "$HISTORY_DIR/history.csv.new" "$HISTORY_DIR/history.csv"
        fi
        echolog "已归档本次各节点最优到 $HISTORY_DIR/history.csv"
    else
        echolog_warn "警告：$HISTORY_DIR 不可写，本次结果未持久归档"
    fi
}

# ── 任务日志（/etc/cfpick/tasklog.tsv）────────────────────────────
# 每次测速开始/结束和运行中的特殊处理各写一行，供操作台「日志 → 任务日志」读取。
# 与 debian/cfpick/tasklog.py 同格式（制表符分隔，11 列）：
#   时间 kind mode status 最优节点 最优IP 延迟 速度 DDNS 说明 各节点明细
# 明细格式 node|ip|latency|speed|status|method，多条用 ; 分隔；
# status = ok/fail/abnormal，method = writeback/ddns/-。
# 写文件失败只影响这条记录，不能影响测速本身。
TASKLOG_FILE="$HISTORY_DIR/tasklog.tsv"
TASKLOG_RETENTION_DAYS=30
TASKLOG_DDNS_STATUS="-"
TASKLOG_DETAILS=""
TASKLOG_DETAIL_IDS=""

_tasklog_clean(){
    printf '%s' "$1" | tr '\t\r\n' '   '
}

_tasklog_write(){
    local _kind="$1" _mode="$2" _status="$3" _node="$4" _ip="$5" \
        _lat="$6" _spd="$7" _ddns="$8" _msg="$9" _details="${10:-}" _lines
    [ -n "$TASKLOG_FILE" ] || return 0
    mkdir -p "$HISTORY_DIR" 2>/dev/null || return 0
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$(date +'%Y-%m-%d %H:%M:%S')" \
        "$(_tasklog_clean "$_kind")" "$(_tasklog_clean "$_mode")" \
        "$(_tasklog_clean "$_status")" "$(_tasklog_clean "$_node")" \
        "$(_tasklog_clean "$_ip")" "$(_tasklog_clean "$_lat")" \
        "$(_tasklog_clean "$_spd")" "$(_tasklog_clean "$_ddns")" \
        "$(_tasklog_clean "$_msg")" "$(_tasklog_clean "$_details")" \
        >> "$TASKLOG_FILE" 2>/dev/null
    _tasklog_prune
}

# 按天保留：删除时间列早于 30 天前的行；没有超期行时不重写文件。
_tasklog_prune(){
    local _cut _rc _days="${tasklog_retention_days:-$TASKLOG_RETENTION_DAYS}"
    [ -f "$TASKLOG_FILE" ] || return 0
    case "$_days" in ''|*[!0-9]*) _days="$TASKLOG_RETENTION_DAYS" ;; esac
    [ "$_days" -ge 1 ] 2>/dev/null || _days="$TASKLOG_RETENTION_DAYS"
    _cut=$(date -d "@$(( $(date +%s) - _days * 86400 ))" +%Y-%m-%d 2>/dev/null)
    [ -n "$_cut" ] || return 0
    awk -v cut="$_cut" '
        {
            d = substr($0, 1, 10)
            if (d ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ && d < cut) {
                changed = 1
                next
            }
            print
        }
        END { exit changed ? 2 : 0 }
    ' "$TASKLOG_FILE" > "${TASKLOG_FILE}.new" 2>/dev/null
    _rc=$?
    if [ "$_rc" -eq 2 ]; then
        mv -f "${TASKLOG_FILE}.new" "$TASKLOG_FILE" 2>/dev/null
    else
        rm -f "${TASKLOG_FILE}.new" 2>/dev/null
    fi
    return 0
}

# 追加一个节点的本次结果。$1=worker id $2=显示名 $3=ok/fail/abnormal
# $4=IP $5=延迟 $6=速度 $7=writeback/ddns/-
_tasklog_detail(){
    local _id="$1" _name="$2" _status="$3" _ip="$4" _lat="$5" _spd="$6" _method="$7" _entry
    _name=$(printf '%s' "$_name" | tr '|;\t\r\n' '     ')
    case "$_lat" in ''|*[!0-9.]*) _lat=0 ;; esac
    case "$_spd" in ''|*[!0-9.]*) _spd=0 ;; esac
    _entry="${_name}|${_ip}|${_lat}|${_spd}|${_status}|${_method}"
    if [ -n "$TASKLOG_DETAILS" ]; then
        TASKLOG_DETAILS="${TASKLOG_DETAILS};${_entry}"
    else
        TASKLOG_DETAILS="$_entry"
    fi
    TASKLOG_DETAIL_IDS="${TASKLOG_DETAIL_IDS} ${_id}"
}

# 取结果文件最优数据行的「延迟 速度」（tab 分隔）。$1=结果文件
_tasklog_metrics(){
    sed -n '2,$p' "$1" 2>/dev/null | awk -F, '
        /^#/ || NF < 7 || $1 == "" { next }
        { printf "%s\t%s", $5, $6; exit }'
}

# 本次任务的最优行（节点 \t IP \t 延迟 \t 速度）；只统计本次实际测的 worker。
# $1=结果文件  $2=worker id 列表（空格分隔；为空表示不限）
_tasklog_best(){
    # 跳过首行表头，与 first_result_ip 一致。
    sed -n '2,$p' "$1" 2>/dev/null | awk -F, -v ids=" $2 " '
        /^#/ || NF < 7 || $1 == "" { next }
        {
            id = (NF >= 9) ? $9 : ""
            if (ids != "  " && id != "" && index(ids, " " id " ") == 0) next
            node = (NF >= 8 && $8 != "") ? $8 : id
            printf "%s\t%s\t%s\t%s", node, $1, $5, $6
            exit
        }' 2>/dev/null
}

# 任务结束记录。$1=mode  $2=退出码
_tasklog_finish(){
    local _mode="$1" _rc="$2" _status="failed" _msg="" _best="" _tab \
        _node="" _ip="" _lat="" _spd="" _ddns="$TASKLOG_DDNS_STATUS" \
        _id _dname _ok=0 _fail=0 _abn=0 _total=0
    [ "$_rc" -eq 0 ] && _status="ok"
    [ "$_status" != "ok" ] && [ -f "${RUN_DIR}/.user_stop" ] && _status="stopped"
    # 没有明细的 worker（中止/异常）补齐为 abnormal：沿用上一次结果，本次未更新。
    for _id in $RUN_WORKERS; do
        case " $TASKLOG_DETAIL_IDS " in
            *" $_id "*) ;;
            *)
                _dname="$(node_label "$_id")"
                _tasklog_detail "$_id" "$_dname" abnormal "" 0 0 "-"
                ;;
        esac
    done
    # 统计成功 / 失败 / 异常。用 tr+grep 而不是 for 展开：节点名可能带 [] * ?，
    # 未加引号的展开会被当作通配符。
    _total=$(printf '%s\n' "$TASKLOG_DETAILS" | tr ';' '\n' | grep -c .)
    _ok=$(printf '%s\n' "$TASKLOG_DETAILS" | tr ';' '\n' | grep -c '|ok|')
    _fail=$(printf '%s\n' "$TASKLOG_DETAILS" | tr ';' '\n' | grep -c '|fail|')
    _abn=$((_total - _ok - _fail))
    [ "$_abn" -ge 0 ] 2>/dev/null || _abn=0
    local _label="测速"
    [ "$_mode" = "retest" ] && _label="复测"
    [ "$_mode" = "retest_quick" ] && _label="快速复测"
    [ "$_mode" = "retest_refresh" ] && _label="正常测试"
    case "$_status" in
        ok) _msg="${_label}任务成功：成功 ${_ok} · 失败 ${_fail} · 异常 ${_abn}" ;;
        stopped) _msg="${_label}任务已停止：成功 ${_ok} · 失败 ${_fail} · 异常 ${_abn}" ;;
        *) _msg="${_label}任务失败：成功 ${_ok} · 失败 ${_fail} · 异常 ${_abn}" ;;
    esac
    if [ "$_ddns" = "-" ]; then
        if [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ]; then
            _ddns="未写入"
        else
            _ddns="未启用"
        fi
    fi
    # 失败/中止时 result.csv 还是上一次的结果，不能当成本次任务的成绩展示。
    if [ "$_status" = "ok" ] && [ -f "$IP_FILE" ]; then
        _best=$(_tasklog_best "$IP_FILE" "$RUN_WORKERS")
    fi
    if [ -n "$_best" ]; then
        _tab="$(printf '\t')"
        _node="${_best%%"$_tab"*}"; _best="${_best#*"$_tab"}"
        _ip="${_best%%"$_tab"*}"; _best="${_best#*"$_tab"}"
        _lat="${_best%%"$_tab"*}"; _spd="${_best#*"$_tab"}"
    fi
    _tasklog_write result "$_mode" "$_status" "$_node" "$_ip" "$_lat" "$_spd" \
        "$_ddns" "$_msg" "$TASKLOG_DETAILS"
}

# 排序结果数据行，表头保留在首行。
# 默认排序：下载速度（第 6 列）降序，速度相同或都为 0（未做下载实测）时按延迟升序 ——
#   有真实下载速度时“最快=吞吐最高”，没有时自然退化为“最快=延迟最低”。
# 第二参数 mode=latency 时仅按延迟升序排：用于下载实测之前挑出延迟最优的 N 个候选。
# 用 awk 自实现排序，不依赖 sort 的 -k/-n 浮点修饰符（某些 busybox sort 会忽略 -k 键
# 退化为整行字典序，导致选错最优 IP）。
function sort_result(){
    local file="$1"
    local mode="${2:-}"
    [ -s "$file" ] || return 0
    local header
    header=$(sed -n '1p' "$file" 2>/dev/null)
    {
        [ -n "$header" ] && echo "$header"
        sed '1d' "$file" 2>/dev/null | grep -v '^#' | \
        awk -F, -v mode="$mode" '
            { dl[NR]=($6=="")?0:($6+0); lat[NR]=($5=="")?0:($5+0); line[NR]=$0 }
            END {
                n=NR
                for (i=2;i<=n;i++) {
                    dk=dl[i]; lk=lat[i]; b=line[i]; j=i-1
                    while (j>=1 && cmp(dk,lk,dl[j],lat[j],mode)) { dl[j+1]=dl[j]; lat[j+1]=lat[j]; line[j+1]=line[j]; j-- }
                    dl[j+1]=dk; lat[j+1]=lk; line[j+1]=b
                }
                for (i=1;i<=n;i++) print line[i]
            }
            function cmp(dk,lk,dj,lj,mode) {
                if (mode=="latency") return (lk<lj)
                if (dk!=dj) return (dk>dj)
                return (lk<lj)
            }'
    } > "${file}.sorted" 2>/dev/null
    [ -s "${file}.sorted" ] && mv -f "${file}.sorted" "$file" || rm -f "${file}.sorted"
}

# 并发任务共享 result.csv：每次提交只替换本次 worker 的行，其他 worker 的行原样保留。
# 调用方必须已持有 commit 锁（避免两次 awk+mv 互相覆盖）。
# 参数: $1=本次运行的 merged 文件（含表头/数据/时间行） $2=本次 worker 列表
function merge_run_result(){
    local _merged="$1" _workers="$2"
    local _tmp="${RESULT_DIR}/result.csv.merge.$$"
    local _old="${RESULT_DIR}/result.csv.old.$$"
    local _map="${RUN_DIR}/merge_map.$$"
    local _w _name
    : > "$_map"
    for _w in $_workers; do
        _name="$(uci -q get "passwall.${_w}.remarks" 2>/dev/null)"; _name="${_name:-$_w}"
        _name="${_name//,/ }"
        printf '%s,%s\n' "$_w" "$_name" >> "$_map"
    done
    rm -f "$_old"
    if [ -s "$IP_FILE" ]; then
        sed '1d' "$IP_FILE" 2>/dev/null | grep -av '^#' > "$_old"
    fi
    {
        if [ -s "$IP_FILE" ]; then
            sed -n '1p' "$IP_FILE"
        else
            echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码,节点,节点ID"
        fi
        [ -s "$_old" ] && awk -F, '
            NR==FNR { ids[$1]=1; names[$2]=1; next }
            { if (($9 != "" && ($9 in ids)) || ($9 == "" && ($8 in names))) next; print }
        ' "$_map" "$_old"
        sed '1d' "$_merged" 2>/dev/null | grep -av '^#'
    } > "$_tmp"
    sort_result "$_tmp"
    echo "# Speed test time: $(date +'%Y-%m-%d %H:%M:%S')" >> "$_tmp"
    if [ -s "$_tmp" ] && mv -f "$_tmp" "$IP_FILE" 2>/dev/null; then
        rm -f "$_old" "$_map"
        return 0
    fi
    rm -f "$_tmp" "$_old" "$_map"
    return 1
}

# 某个/某些 worker 本次没有可提交结果时，把它们的旧结果行从 result.csv 清除，
# 避免下一轮复测继续拿坏 IP 当候选。其他 worker 的行保留。
clear_result_workers() {
    local _workers="$1" _empty _rc
    [ -n "$_workers" ] || return 0
    _empty="$(mktemp "${RUN_DIR}/result.csv.empty.XXXXXX")" || return 1
    echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码,节点,节点ID" > "$_empty"
    merge_run_result "$_empty" "$_workers"
    _rc=$?
    rm -f "$_empty"
    return $_rc
}

# 从一个或多个在线源下载原始候选列表。源格式: IP:PORT#国家码 (如 1.2.3.4:443#JP)
# 或 IPv6 方括号格式 [2606:4700::1]:443#JP（端口可省略，默认 443）。
# ip_online_url 可用空格/换行分隔多个地址，逐个下载后合并去重；某个源失败或无
# 有效行只跳过它，全部失败才报错。
# 输出两份：
#   ONLINE_RAW_FULL = 全部端口的 IP:PORT#CC 行（去重），供 build_ip_list_file 按各列表的
#                     端口 + 国家过滤（源里通常只有 CF 的 443/8443/2053/2083/2087/2096）；
#   ONLINE_RAW      = 仅 :443、去端口去重的纯 IP，作为「无启用列表」时的兜底候选
#                     （语义与引入端口过滤前一致）。
# 端口/国家白名单过滤由 build_ip_list_file 按各 ip_list 分别做（一次下载、多次过滤）。
# 带下载重试、空检查；行数过低只告警不中止（窄库/单源可能本来就少）。
# 注意:本函数会被 node_speed_test 直接调用(不在 $(...) 内),故 echolog 的 stdout 日志安全；
# 路径不通过 echo 返回,避免被 command substitution 捕获日志行污染变量。
ONLINE_RAW=""
ONLINE_RAW_FULL=""

# 解析一行 IP:PORT#CC / [IPv6]:PORT#CC，输出 address|port|region；认不出不输出。
# IPv6 不带端口时按 443。用 sed 而不是 awk -F:，避免被地址里的冒号拆坏。
parse_online_line(){
    sed -n \
        -e 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\):\([0-9][0-9]*\)#\([A-Za-z0-9][A-Za-z0-9]*\)$/\1|\2|\3/p' \
        -e 's/^\[\([0-9A-Fa-f:.]*\)\]:\([0-9][0-9]*\)#\([A-Za-z0-9][A-Za-z0-9]*\)$/\1|\2|\3/p' \
        -e 's/^\[\([0-9A-Fa-f:.]*\)\]#\([A-Za-z0-9][A-Za-z0-9]*\)$/\1|443|\2/p'
}
# 默认在线源：自己的合并库（CFIP 仓库 Actions 每小时生成，已包含 CM 源及其它
# 优选库），GitHub 不可达时再退到 CM 源。两个地址空格分隔，逐个下载后合并。
DEFAULT_ONLINE_URL="https://raw.githubusercontent.com/urbanescavenger/Cloudflare-IP/main/ip_libs.txt https://zip.cm.edu.kg/all.txt"
function fetch_online_raw(){
    ONLINE_RAW=""; ONLINE_RAW_FULL=""
    local src_list="${ip_online_url:-$DEFAULT_ONLINE_URL}"
    local timeout=30
    local min_lines="${CF_MIN_LINES:-50}"
    local out_full="${RUN_DIR}/ip_online_full.txt"
    local out="${RUN_DIR}/ip_online_raw.txt"
    local parsed="${RUN_DIR}/ip_online_parsed.txt"
    local all_tmp="${RUN_DIR}/ip_online_all.tmp"
    : > "$all_tmp" || { echolog_warn "创建在线 IP 临时文件失败"; return 1; }

    local src tmp ok i n fetched=0
    for src in $src_list; do
        case "$src" in
            http://*|https://*) ;;
            *) echolog_warn "忽略非法在线源地址: $src"; continue ;;
        esac
        tmp="$(mktemp "${RUN_DIR}/ip_online.XXXXXX")" || { echolog_warn "创建临时文件失败，跳过: $src"; continue; }
        echolog "下载在线 IP 列表: $src"
        ok=0
        for i in 1 2 3; do
            if curl -fsSL --max-time "$timeout" -o "$tmp" "$src" 2>/dev/null; then ok=1; break; fi
            [ "$i" = 3 ] || echolog_warn "下载失败(第 $i 次),重试..."
        done
        if [ "$ok" != "1" ]; then
            echolog_warn "下载失败(重试 3 次)，跳过该源: $src"
            rm -f "$tmp"; continue
        fi
        n=$(parse_online_line < "$tmp" | wc -l | tr -d ' ')
        case "$n" in ''|*[!0-9]*) n=0 ;; esac
        if [ "$n" -eq 0 ]; then
            echolog_warn "源无有效 IP:PORT#CC 行，跳过: $src"
            rm -f "$tmp"; continue
        fi
        parse_online_line < "$tmp" >> "$all_tmp"
        fetched=$((fetched + 1))
        echolog "源就绪: $n 行 <- $src"
        rm -f "$tmp"
    done

    if [ "$fetched" -eq 0 ]; then
        echolog_error "在线 IP 列表全部下载失败或为空: $src_list"
        rm -f "$all_tmp"; return 1
    fi

    # 解析结果 address|port|region（跨源去重）
    { sort -u "$all_tmp" || true; } > "${parsed}.tmp"
    mv -f "${parsed}.tmp" "$parsed"
    # 全端口的 IP:PORT#CC 行（IPv6 加方括号）→ ONLINE_RAW_FULL，供各列表按端口 + 国家过滤
    { awk -F'|' '{
          if ($1 ~ /:/) printf "[%s]:%s#%s\n", $1, $2, $3;
          else printf "%s:%s#%s\n", $1, $2, $3
      }' "$parsed" | sort -u || true; } > "${out_full}.tmp"
    # 仅 :443 去端口去重的纯 IP → 无启用列表时的兜底（与端口过滤引入前一致）
    { awk -F'|' '$2 == 443 {print $1}' "$parsed" | sort -u || true; } > "${out}.tmp"

    local lines full_lines
    lines=$(wc -l < "${out}.tmp" | tr -d ' ')
    if [ "$lines" -lt "$min_lines" ]; then
        echolog_warn "在线 :443 IP 行数偏少 ($lines < $min_lines)，继续使用"
    fi

    mkdir -p "$RESULT_DIR"
    full_lines=$(wc -l < "${out_full}.tmp" | tr -d ' ')
    mv -f "${out_full}.tmp" "$out_full"
    mv -f "${out}.tmp" "$out"
    rm -f "$all_tmp"
    ONLINE_RAW_FULL="$out_full"
    ONLINE_RAW="$out"
    echolog "在线 IP 原始列表就绪: $fetched 个源, 全端口 $full_lines 行 -> $out_full (其中 :443 纯 IP $lines 个 -> $out)"
    return 0
}

# ── ASN / 机房表 ──────────────────────────────────────────────
# /usr/share/cfpick/providers.tsv  随包发布的名字表（ASN<TAB>机房名）
# /etc/cfpick/providers.tsv        运行时学习表：新 ASN 自动追加（名字先占位 ASxxxx）
# /etc/cfpick/asn-prefixes.tsv     网段表：CIDR<TAB>ASN<TAB>国家码
# 候选 IP 只有几千个、机房只有几十家；Team Cymru 的返回本身就带网段，所以表里
# 按网段存（一个 /19 覆盖大量 IP），新 IP 命中已有网段时不再查 DNS。
ASN_PROVIDERS_SEED="/usr/share/cfpick/providers.tsv"
ASN_PROVIDERS="/etc/cfpick/providers.tsv"
ASN_CACHE="/etc/cfpick/asn-prefixes.tsv"
ASN_LOCK="/tmp/cfpick/.asn.lock"

asn_tables_init() {
    mkdir -p /etc/cfpick 2>/dev/null
    if [ ! -f "$ASN_PROVIDERS" ]; then
        if [ -s "$ASN_PROVIDERS_SEED" ]; then
            cp -f "$ASN_PROVIDERS_SEED" "$ASN_PROVIDERS" 2>/dev/null
        else
            : > "$ASN_PROVIDERS" 2>/dev/null
        fi
    elif [ -s "$ASN_PROVIDERS_SEED" ]; then
        # 包升级后 seed 里新增的 ASN 名称并入学习表；已有的名字不覆盖。
        awk -F '\t' 'NR==FNR {have[$1]=1; next} !($1 in have) {print}' \
            "$ASN_PROVIDERS" "$ASN_PROVIDERS_SEED" >> "$ASN_PROVIDERS" 2>/dev/null
    fi
    [ -f "$ASN_CACHE" ] || : > "$ASN_CACHE" 2>/dev/null
}

# 在网段表里做最长前缀匹配，返回该网段行的指定字段（2=ASN，3=国家码）。
asn_prefix_field() {
    local _ip="${1:-}" _field="${2:-2}"
    [ -n "$_ip" ] || return 0
    awk -F '\t' -v ip="$_ip" -v want="$_field" '
        function toint(s,a){split(s,a,".");return a[1]*16777216+a[2]*65536+a[3]*256+a[4]}
        BEGIN { if (split(ip,o,".")!=4) exit; v=toint(ip) }
        {
            if ($1=="") next
            if (index($1,"/")>0) { split($1,p,"/"); base=toint(p[1]); len=p[2]+0 }
            else { base=toint($1); len=32 }
            div=2^(32-len)
            if (int(v/div)==int(base/div) && len>best) { best=len; row=$0 }
        }
        END { if (row!="") { split(row,a,"\t"); print a[want] } }
    ' "$ASN_CACHE" 2>/dev/null
}

asn_of_ip() { asn_prefix_field "${1:-}" 2; }

country_of_ip() { asn_prefix_field "${1:-}" 3; }

# 给 history.csv 的行追加 ,ASN,国家码（不改前 9 列的 result.csv 兼容格式）。
# 归档时一次算好，控制台读历史就不用再逐行查网段；升级前的旧行由
# history_backfill_asn 一次性补齐。一次 awk 读完网段表，避免每行 fork。
asn_annotate_history() {
    local _cache="${ASN_CACHE:-/etc/cfpick/asn-prefixes.tsv}"
    [ -s "$_cache" ] || { cat; return 0; }
    awk -F ',' -v cache="$_cache" '
        function toint(s,a){split(s,a,".");return a[1]*16777216+a[2]*65536+a[3]*256+a[4]}
        BEGIN {
            while ((getline line < cache) > 0) {
                if (line == "" || substr(line,1,1) == "#") continue
                split(line, f, "\t")
                if (f[1] == "" || f[2] == "") continue
                n = split(f[1], p, "/")
                nb++
                if (n == 2) { nbv[nb]=toint(p[1]); nl[nb]=p[2]+0 }
                else { nbv[nb]=toint(f[1]); nl[nb]=32 }
                na[nb]=f[2]
                nc[nb]=(f[3]=="" ? "" : f[3])
            }
            close(cache)
        }
        {
            # 时间头等注释行原样保留；已带 ASN 列的行不再重复写。
            if (substr($0,1,1) == "#" || NF >= 11) { print; next }
            if (NF < 8) { print; next }
            v = toint($1)
            best = -1; bi = 0
            for (i = 1; i <= nb; i++) {
                div = 2^(32-nl[i])
                if (int(v/div) == int(nbv[i]/div) && nl[i] > best) { best = nl[i]; bi = i }
            }
            if (bi > 0) { asn=na[bi]; cc=nc[bi] } else { asn=""; cc="" }
            # 8 列旧行没有 node_id：先补一个空列，保证 ASN/国家码始终落在第 10、11 列。
            if (NF == 8) print $0 ",," asn "," cc
            else if (NF == 9) print $0 "," asn "," cc
            else print $0
        }
    '
}

HISTORY_ASN_MARKER="$HISTORY_DIR/.history-asn-v1"

# 升级迁移：把旧 history.csv 中缺 ASN/国家码的行一次性补齐。成功写 marker，
# 之后归档时已经直接带 ASN，读侧不再查网段。marker 存在时是空操作。
history_backfill_asn() {
    local _file="$HISTORY_DIR/history.csv"
    [ -s "$_file" ] || return 0
    [ -e "$HISTORY_ASN_MARKER" ] && return 0
    # 网段表还没学到东西时先不迁移，等首次测速补齐缓存后由归档路径再触发。
    [ -s "$ASN_CACHE" ] || return 1
    local _tmp="${_file}.asn.$$"
    if asn_annotate_history < "$_file" > "$_tmp" 2>/dev/null && [ -s "$_tmp" ]; then
        if mv -f "$_tmp" "$_file" 2>/dev/null; then
            : > "$HISTORY_ASN_MARKER" 2>/dev/null
            return 0
        fi
    fi
    rm -f "$_tmp"
    return 1
}

provider_name() {
    [ -n "${1:-}" ] || return 0
    awk -F '\t' -v a="$1" '$1==a {print $2; exit}' "$ASN_PROVIDERS" 2>/dev/null
}

# ── 每机房延迟通过名额 / 同网段连续失败淘汰 ──────────────────────────
# 每个 worker 的探测循环用 RUN_DIR 下的小文件维护会话内状态（每轮迭代独立）：
#   asn_pass_<flag>   ASN<TAB>已保留数量
#   subnet_fail_<flag> /24网段<TAB>连续失败次数
# 每个机房最多保留 ASN_SLOT_LIMIT 个通过延迟筛选的 IP（当前最优 IP、每机房首个
# 成功 IP、当前最优同机房例外仍生效，它们也占用名额）；同一 /24 网段连续
# SUBNET_FAIL_LIMIT 个 IP 延迟不过就跳过该网段剩余 IP。
subnet_key_of_ip() {
    case "${1:-}" in
        *:*) return 0 ;;                 # IPv6 不做网段淘汰（与 Python 版一致）
        *.*) printf '%s\n' "${1%.*}.0/24" ;;
        *) return 0 ;;
    esac
}

asn_pass_count() {
    local _f="${RUN_DIR}/asn_pass_${1:-}" _n
    [ -s "$_f" ] || { echo 0; return 0; }
    _n=$(awk -F '\t' -v a="${2:-}" '$1==a {print $2+0; exit}' "$_f" 2>/dev/null)
    case "$_n" in ''|*[!0-9]*) _n=0 ;; esac
    echo "$_n"
}

asn_pass_inc() {
    local _f="${RUN_DIR}/asn_pass_${1:-}" _a="${2:-}"
    [ -n "$_a" ] || return 0
    touch "$_f" 2>/dev/null
    awk -F '\t' -v OFS='\t' -v a="$_a" '
        BEGIN { done=0 }
        $1==a { print $1, $2+1; done=1; next }
        { print }
        END { if (!done) print a, 1 }
    ' "$_f" > "${_f}.new" 2>/dev/null && mv -f "${_f}.new" "$_f"
}

subnet_fail_count() {
    local _f="${RUN_DIR}/subnet_fail_${1:-}" _n
    [ -s "$_f" ] || { echo 0; return 0; }
    _n=$(awk -F '\t' -v k="${2:-}" '$1==k {print $2+0; exit}' "$_f" 2>/dev/null)
    case "$_n" in ''|*[!0-9]*) _n=0 ;; esac
    echo "$_n"
}

subnet_fail_update() {
    local _f="${RUN_DIR}/subnet_fail_${1:-}" _k="${2:-}" _v="${3:-0}"
    [ -n "$_k" ] || return 0
    touch "$_f" 2>/dev/null
    awk -F '\t' -v OFS='\t' -v k="$_k" -v v="$_v" '
        BEGIN { done=0 }
        $1==k { print k, v+0; done=1; next }
        { print }
        END { if (!done && v+0 > 0) print k, v+0 }
    ' "$_f" > "${_f}.new" 2>/dev/null && mv -f "${_f}.new" "$_f"
}

# 探测前检查该 IP 是否按规则跳过；输出非空原因表示跳过。
nt_probe_skip_reason() {
    local _flag="${1:-}" _ip="${2:-}" _cur="${3:-}" _key _asn _c
    [ -n "$_cur" ] && [ "$_ip" = "$_cur" ] && return 0
    if [ "${SUBNET_FAIL_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
        _key="$(subnet_key_of_ip "$_ip")"
        if [ -n "$_key" ]; then
            _c="$(subnet_fail_count "$_flag" "$_key")"
            [ "${_c:-0}" -ge "$SUBNET_FAIL_LIMIT" ] 2>/dev/null && {
                echo "网段连续${SUBNET_FAIL_LIMIT}次失败已淘汰"; return 0;
            }
        fi
    fi
    if [ "${ASN_SLOT_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
        _asn="$(asn_of_ip "$_ip")"
        if [ -n "$_asn" ]; then
            _c="$(asn_pass_count "$_flag" "$_asn")"
            [ "${_c:-0}" -ge "$ASN_SLOT_LIMIT" ] 2>/dev/null && {
                echo "机房名额已满(${ASN_SLOT_LIMIT})"; return 0;
            }
        fi
    fi
    return 0
}

# 探测后更新状态：保留 → 机房通过计数 +1、网段连续失败清零；丢弃 → 网段连续失败 +1。
nt_probe_note_result() {
    local _flag="${1:-}" _ip="${2:-}" _keep="${3:-0}" _asn _key _c
    _key="$(subnet_key_of_ip "$_ip")"
    if [ "$_keep" = "1" ]; then
        [ "${SUBNET_FAIL_LIMIT:-0}" -gt 0 ] 2>/dev/null && [ -n "$_key" ] && \
            subnet_fail_update "$_flag" "$_key" 0
        if [ "${ASN_SLOT_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
            _asn="$(asn_of_ip "$_ip")"
            [ -n "$_asn" ] && asn_pass_inc "$_flag" "$_asn"
        fi
    elif [ "${SUBNET_FAIL_LIMIT:-0}" -gt 0 ] 2>/dev/null && [ -n "$_key" ]; then
        _c="$(subnet_fail_count "$_flag" "$_key")"
        subnet_fail_update "$_flag" "$_key" $(( ${_c:-0} + 1 ))
    fi
}

# 人类可读的机房标签：AS63949 Akamai Connected Cloud [JP]；名字未知时只显示 ASxxxx。
asn_label() {
    local _asn _name _cc
    _asn="$(asn_of_ip "${1:-}")"
    [ -n "$_asn" ] || return 0
    _name="$(provider_name "$_asn")"
    _cc="$(country_of_ip "${1:-}")"
    if [ -n "$_name" ]; then
        printf 'AS%s %s' "$_asn" "$_name"
    else
        printf 'AS%s' "$_asn"
    fi
    [ -n "$_cc" ] && printf ' [%s]' "$_cc"
}

# 日志后缀：有 ASN 时输出“（ASxxxx 机房 [国家]）”，否则空。
asn_suffix() {
    local _l
    _l="$(asn_label "${1:-}")"
    [ -n "$_l" ] && printf '（%s）' "$_l"
}

# 从 stdin 读候选（每行 IP 或 IP<TAB>国家码），补全网段表里没有的网段。
# Team Cymru 的 TXT 返回 ASN 和网段，所以表里按网段存（CIDR<TAB>ASN<TAB>国家码）；
# 后续同网段的新 IP 直接命中，不再查 DNS。10 个并发，合并时用 mkdir 锁。
asn_classify_ips() {
    asn_tables_init
    local _tmp _tmpip _ips _raw _line _ip _cc _rev _asn _pfx _res _lock _i=0 _n
    _tmp="$(mktemp /tmp/cfpick/asn-lookup.XXXXXX 2>/dev/null)" || return 0
    _tmpip="${_tmp}.ip"
    _ips="${_tmp}.ips"
    # 未命中任何已知网段的 IP，或命中的网段还没有国家码，才需要查询。
    awk -F '\t' '
        function toint(s,a){split(s,a,".");return a[1]*16777216+a[2]*65536+a[3]*256+a[4]}
        FILENAME==ARGV[1] {
            if ($1=="") next
            nb++
            if (index($1,"/")>0) {split($1,p,"/"); nbv[nb]=toint(p[1]); nl[nb]=p[2]+0}
            else {nbv[nb]=toint($1); nl[nb]=32}
            cc[nb]=$3
            next
        }
        $0!="" {ip=$1; if (ip=="" || done[ip]++) next
            v=toint(ip); best=-1; bi=0
            for (i=1;i<=nb;i++) {div=2^(32-nl[i]); if (int(v/div)==int(nbv[i]/div) && nl[i]>best) {best=nl[i]; bi=i}}
            if (!bi || cc[bi]=="") print
        }' "$ASN_CACHE" - > "$_ips" 2>/dev/null
    _n=$(awk 'END{print NR+0}' "$_ips" 2>/dev/null)
    if [ "$_n" -eq 0 ]; then
        rm -f "$_tmp" "$_ips"
        return 0
    fi
    echolog "ASN 分类：待查 ${_n} 个新 IP（缓存 $(awk 'END{print NR+0}' "$ASN_CACHE" 2>/dev/null) 条）"
    (
        while IFS= read -r _raw; do
            [ -n "$_raw" ] || continue
            _ip="${_raw%%[[:space:]]*}"
            _cc="${_raw#*[[:space:]]}"
            [ "$_cc" = "$_raw" ] && _cc=""
            [ -n "$_ip" ] || continue
            _rev=$(printf '%s' "$_ip" | awk -F. '{print $4"."$3"."$2"."$1}')
            (
                _res=$(nslookup -type=TXT "${_rev}.origin.asn.cymru.com" 2>/dev/null | \
                    sed -n 's/.*text = "\([0-9][0-9]*\) | \([0-9.]*\/[0-9][0-9]*\) |.*/\1 \2/p' | head -n1)
                _asn="${_res%% *}"
                _pfx="${_res#* }"
                [ -n "$_asn" ] || exit 0
                [ -n "$_pfx" ] && [ "$_pfx" != "$_res" ] || _pfx="${_ip}/32"
                # 网段表（一个 /19 覆盖大量 IP）；同时记一条 IP 行仅用于本次分布统计。
                printf '%s\t%s\t%s\n' "$_pfx" "$_asn" "$_cc" >> "$_tmp"
                printf '%s\t%s\t%s\n' "$_ip" "$_asn" "$_cc" >> "$_tmpip"
            ) &
            _i=$((_i + 1))
            [ "$_i" -ge 10 ] && { wait; _i=0; }
        done < "$_ips"
        wait
        # 合并：别的任务可能已经补过同一 IP，跳过重复；新 ASN 追加入机房表。
        _i=0
        while ! mkdir "$ASN_LOCK" 2>/dev/null; do
            _i=$((_i + 1))
            [ "$_i" -gt 30 ] && { rm -rf "$ASN_LOCK" 2>/dev/null; _i=0; }
            sleep 1
        done
        # 合并/重写网段表：新网段追加；已有网段若原本没有国家码，用这次的补齐。
        awk -F '\t' -v OFS='\t' -v cache="$ASN_CACHE" '
            FILENAME==cache { old[$1]=$0; seen[$1]=1; next }
            {
                if ($1 in seen) {
                    split(old[$1], o, "\t");
                    if ((o[3]=="" || o[3]=="?") && $3!="") { print $0; old[$1]="" }
                    next
                }
                if (!done[$1]++) print $0
            }
            END { for (k in old) if (old[k] != "") print old[k] }' \
            "$ASN_CACHE" "$_tmp" > "${ASN_CACHE}.new" 2>/dev/null
        if [ -s "${ASN_CACHE}.new" ]; then
            mv -f "${ASN_CACHE}.new" "$ASN_CACHE" 2>/dev/null
        else
            rm -f "${ASN_CACHE}.new" 2>/dev/null
        fi
        cut -f2 "$_tmp" 2>/dev/null | sort -u | while read -r _asn; do
            [ -n "$_asn" ] || continue
            grep -q "^${_asn}[[:space:]]" "$ASN_PROVIDERS" 2>/dev/null || \
                printf '%s\tAS%s\n' "$_asn" "$_asn" >> "$ASN_PROVIDERS"
        done
        rm -rf "$ASN_LOCK" 2>/dev/null
        echolog "ASN 分类：新增 $(awk 'END{print NR+0}' "$_tmp" 2>/dev/null) 个网段，总 $(awk 'END{print NR+0}' "$ASN_CACHE" 2>/dev/null) 个"
        # 按国家/机房汇总本轮新增 IP（IP 行在 _tmpip），方便判断哪些厂家值得留。
        awk -F '\t' -v prov="$ASN_PROVIDERS" 'FILENAME==prov {n[$1]=$2; next} NF>=2 {k=$3 "\t" $2; c[k]++}
            END {for (k in c) {split(k,a,"\t"); nm=n[a[2]]; if (nm=="") nm="AS" a[2];
                 printf "%d\t%s\t%s\n", c[k], (a[1]==""?"??":a[1]), nm}}' \
            "$ASN_PROVIDERS" "$_tmpip" 2>/dev/null | sort -rn | head -n 10 | \
            while IFS="$(printf '\t')" read -r _cnt _cc _nm; do
                [ -n "$_nm" ] && echolog "ASN 分类：${_cc:-??} ${_nm} × ${_cnt}"
            done
    )
    rm -f "$_tmp" "$_tmpip" "$_ips"
}

asn_classify_files() {
    local _f _map="${RUN_DIR}/ip_cc_map.txt"
    for _f in "$@"; do
        [ -s "$_f" ] && cat "$_f"
    done | awk -v map="$_map" '
        BEGIN { while ((getline l < map) > 0) { n=split(l,a,"\t"); if (n>=2) cc[a[1]]=a[2] } }
        NF { print $0 "\t" cc[$1] }' | asn_classify_ips
}

# 按 listN 的 端口 + regions 从 ONLINE_RAW_FULL 过滤出该列表的候选 IP，写入 RUN_DIR/ip_list_<N>.txt。
# 端口取 listN.port（默认 443，非法值同默认）；regions 为空 = 该端口全部国家。
# 不对过滤后文件再跑行数下限检查（窄国家/冷门端口可能合法 <50 行；
# worker 自己的 [ $total -gt 0 ] 会处理空列表）。
function build_ip_list_file(){
    local n="$1"
    local regions _port
    eval "regions=\${list${n}_regions:-}"
    eval "_port=\${list${n}_port:-}"
    case "$_port" in ''|*[!0-9]*) _port=443 ;; esac
    [ "$_port" -ge 1 ] 2>/dev/null && [ "$_port" -le 65535 ] 2>/dev/null || _port=443
    local out="${RUN_DIR}/ip_list_${n}.txt"
    local full="${ONLINE_RAW_FULL:-}"
    [ -n "$full" ] && [ -f "$full" ] || { echolog_warn "在线原始(带国家码)文件缺失，无法过滤 list${n}"; return 1; }

    local re="" want6=0 _regions_uc
    if [ -n "$regions" ]; then
        _regions_uc=$(printf '%s' "$regions" | tr '[:lower:]' '[:upper:]')
        case " $(printf '%s' "$_regions_uc" | tr ',' ' ') " in
            *" V6 "*) want6=1 ;;
        esac
        # V6 是地址族条件，不是国家码：从国家码正则里剔掉，单独按地址族放行，
        # 这样合并库里 V6 行标 V6 或真实国家码都能被「勾 V6」选中。
        re=$(printf '%s' "$_regions_uc" | sed 's/V6//g; s/^[[:space:],]*//; s/[[:space:],]*$//; s/[[:space:],][[:space:],]*/|/g')
    fi
    local rows
    rows=$(parse_online_line < "$full" | \
        awk -F'|' -v p="$_port" -v re="$re" -v want6="$want6" '
            $2 == p && ((re == "" && want6 == 0) || (re != "" && $3 ~ "^(" re ")$") || (want6 == 1 && $1 ~ /:/)) { print $1 "\t" $3 }')
    printf '%s\n' "$rows" | awk -F'\t' 'NF {print $1}' | sort -u > "$out"
    printf '%s\n' "$rows" | awk -F'\t' 'NF' >> "${RUN_DIR}/ip_cc_map.txt"
    local lines
    lines=$(wc -l < "$out" | tr -d ' ')
    echolog "CM IP 列表 list${n} 就绪: ${lines} 行 (端口 ${_port}, regions: ${regions:-全部}) -> $out"
    return 0
}

function select_ip_file(){
    case "${ip_source:-}" in
        builtin_ipv4)
            echo "$IPV4_TXT"
            ;;
        builtin_ipv6)
            echo "$IPV6_TXT"
            ;;
        custom_file)
            if [ -n "${custom_ip_file:-}" ]; then
                echo "$custom_ip_file"
            else
                echolog_warn "Custom IP list file is empty, fallback to built-in IPv4 list" >/dev/null
                echo "$IPV4_TXT"
            fi
            ;;
        "")
            echo "$IPV4_TXT"
            ;;
        *)
            echolog_warn "Unknown IP list source: ${ip_source}, fallback to built-in IPv4 list" >/dev/null
            echo "$IPV4_TXT"
            ;;
    esac
}

function speed_test(){
    # 会话目录由运行锁建立（run_lock_acquire）；此处只做防御性检查，
    # 避免 RUN_DIR 为空时中间状态落到根目录下。
    [ -n "$RUN_DIR" ] || { echolog_error "内部错误：未持有运行锁就调用 speed_test，中止"; return 1; }
    # 任务触发时间：任务日志和下载明细共用，worker 子 shell 继承。
    NT_RUN_STARTED="$(date '+%Y-%m-%d %H:%M:%S')"
    # 另一个任务正在下载实测时，先别开始探测/拉候选，避免抢带宽把对方测速测偏。
    wait_while_downloading || { echolog "等待对方下载时收到停止，本次中止"; return 1; }
    # 日志只在整次测速入口处理一次：上次运行日志滚动归档为 .log.1~.log.5。
    # 并发任务共用 /tmp/cfpick.log，还有别的任务在跑时不能轮转，否则会把对方
    # 正在写的日志挪走；单任务时保持原来的滚动行为。
    nt_other_runs_active || ensure_daily_log
    # 节点 -> DDNS 域名映射：配置了域名的节点只写 DNS、不回写 passwall。
    nt_build_ddns_map
    # 走节点测速：独立内核（mihomo/Xray）拉起本地 SOCKS，候选 CF IP 写进临时内核配置；
    # 拉本地 SOCKS，curl -I 取 time_pretransfer 测延迟，多 worker 并行、多 probe fail-fast。
    # 结果写回各 passwall worker 节点。
    local _rc=0
    # 候选来源（RETEST_FROM_RESULT）与调度方式（单轮 / 限时迭代）相互独立：
    # 复测同样可以按 iterate_enabled 进入各节点收敛循环，候选取自 retest_ips_<node>.txt。
    if [ "${iterate_enabled:-0}" = "1" ] && [ "${QUICK_RETEST:-0}" != "1" ]; then
        case "${iterate_minutes:-}" in ''|*[!0-9]*) echolog_error "迭代测速时长无效，中止"; return 1 ;; esac
        [ "${iterate_minutes}" -ge 1 ] 2>/dev/null || { echolog_error "迭代测速时长须 ≥1 分钟，中止"; return 1; }
        [ "${RETEST_FROM_RESULT:-0}" = "1" ] && \
            echolog "════ 复测现有最优 IP（候选来自 result.csv / 节点当前 address / DDNS 域名解析，限时迭代，不重新下载在线列表）════"
        iterate_speed_test
        _rc=$?
    elif [ "${RETEST_FROM_RESULT:-0}" = "1" ]; then
        # 复测现有最优 IP：单轮延迟 + 下载实测
        if [ "${QUICK_RETEST:-0}" = "1" ]; then
            echolog "════ 快速复测现有最优 IP（凑够下载候选数即停止延迟探测，随后下载筛选；不进入迭代）════"
        else
            echolog "════ 复测现有最优 IP（一轮延迟 + 下载实测，候选含 DDNS 域名解析，不重新下载在线列表）════"
        fi
        node_speed_test
        _rc=$?
    else
        node_speed_test
        _rc=$?
    fi
    # 持久日志：本次运行结束（无论成败）把 /tmp 日志覆盖到配置同目录，重启不丢
    cp -f "$LOG_FILE" "$PERSIST_LOG" 2>/dev/null
    return $_rc
}

# ── 时间盒迭代测速 ──────────────────────────────────────────
# 计时模式：不与普通模式共用「全局第 N 轮」编排——每个待测节点是一个独立收敛循环
# （见 node_iterate_worker）：第 1 遍测自己的初始候选，此后每遍只保留通过 IP 作为
# 下一遍候选，逐遍收敛出「最稳定基础上延迟最低」的集合，直到 NT_ITER_DEADLINE。
# 整个运行期间各节点中途不写 result.csv、不写回 passwall；计时结束（或 UI 停止）
# 后由 node_speed_test 的合并段一次性取各节点剩余通过集中的最优写回。
function iterate_speed_test(){
    ITERATE_MODE=1
    # RUN_DIR 是本次新建的会话目录，不会残留上次运行的停止标志/收敛候选列表
    NT_ITER_DEADLINE=$(( $(date +%s) + iterate_minutes * 60 ))
    local started=$(date +%s)
    echolog "════ 限时迭代测速开始（时长上限 ${iterate_minutes} 分钟，各待测节点独立收敛）════"
    node_speed_test
    local rc=$?
    echolog "════ 迭代测速结束（累计 $(( $(date +%s) - started ))s，各节点已写回其最终最优 IP）════"
    return $rc
}

# ── 走节点测速 ──────────────────────────────────────────────
# 把每个候选 CF IP 交给本机独立内核，再用 curl
# 经本地 SOCKS 探测（curl -I → time_pretransfer 得毫秒）；不再 run_socks / 改写 address
# 按延迟选最优 IP，测完把最优 IP 留在该节点 address。只测延迟，不测下载带宽。
#
# 多线程：若第三方设置里选了 passwall 节点（passwall_services），这些真节点作并行 worker，
# 每个 worker 通过自己的链路测全部候选 IP、各写各的真最优；并发上限 node_test_threads。
# 不克隆节点（历史 temp-clone 方案因 clone 漏 SNI/Host 字段导致探测全失败已废弃）。
# uci set/commit 经 mkdir 原子锁串行化（多进程并发改 /tmp/.uci/passwall staging 会丢更新）。
NODE_TEST_FLAG_BASE=""
NODE_TEST_NODE=""
NODE_TEST_ORIG_ADDR=""
NODE_TEST_DONE=0
NT_LOCKDIR=""
NT_ORIG_FILE=""
NT_SNAP_FILE=""
NT_SNAPSHOT_REAPPLIED=0

# 测前快照 /etc/config/passwall，测后还原以抹掉 passwall 在测速中途新增的异常节点段
# （passwall 自身 restart/订阅刷新会偶发重建自带 socks 节点；脚本无法控制，靠整份快照兜底）。
nt_snapshot() {
    NT_SNAP_FILE="$(mktemp "${RUN_DIR}/passwall_snap.XXXXXX")" || { echolog_warn "创建 passwall 快照失败"; NT_SNAP_FILE=""; return 1; }
    cp /etc/config/passwall "${NT_SNAP_FILE}" 2>/dev/null || { echolog_warn "快照 /etc/config/passwall 失败"; rm -f "${NT_SNAP_FILE}"; NT_SNAP_FILE=""; return 1; }
}

# 把 node→IP 映射写进 /etc/config/passwall：只改映射里出现的节点，其余行原样输出。
# 并发任务共享 /etc/config/passwall，绝不能整份还原/覆盖别人正在测的节点。
# 调用方须持有 uci 锁。参数: $1 = map 文件（node<TAB>ip）
nt_write_address_map() {
    local _edits="$1" _tmp _um
    [ -s "$_edits" ] || return 1
    # 直写文件前丢掉残留 session delta，否则之后的 uci commit 会把陈旧 address 刷回来。
    uci -q revert passwall 2>/dev/null
    rm -f /etc/config/.cfpick.* 2>/dev/null
    _tmp="$(mktemp /etc/config/.cfpick.XXXXXX)" || { echolog_warn "创建配置临时文件失败"; return 1; }
    _um="$(umask)"; umask 077
    busybox awk 'BEGIN{q=sprintf("%c",39)}
        NR==FNR { ip[$1]=$2; next }
        /^config /{
            if (cur != "" && (cur in ip) && !done[cur]) print "\toption address " q ip[cur] q
            cur=$3; gsub(q,"",cur); done[cur]=0
            print; next
        }
        /^[ \t]*option address /{
            if (cur in ip) {
                match($0,/^[ \t]*/)
                print substr($0,1,RLENGTH) "option address " q ip[cur] q
                done[cur]=1; next
            }
        }
        { print }
        END { if (cur != "" && (cur in ip) && !done[cur]) print "\toption address " q ip[cur] q }' \
        "$_edits" /etc/config/passwall > "$_tmp"
    umask "$_um"
    chmod 600 "$_tmp" 2>/dev/null
    if [ ! -s "$_tmp" ] || ! mv -f "$_tmp" /etc/config/passwall 2>/dev/null; then
        rm -f "$_tmp"
        echolog_warn "警告：写回 /etc/config/passwall 失败"
        return 1
    fi
    return 0
}

# 只还原本次运行的 worker 到测前 address（从 NT_ORIG_FILE 的第三列取原值）。
nt_restore_orig_addresses() {
    local _map _idx _mw _orig _rc
    _map="$(mktemp "${RUN_DIR}/restore_orig.XXXXXX")" || return 1
    if [ -n "${NT_ORIG_FILE}" ] && [ -s "${NT_ORIG_FILE}" ]; then
        while read -r _idx _mw _orig; do
            [ -n "$_mw" ] || continue
            printf '%s\t%s\n' "$_mw" "$_orig" >> "$_map"
        done < "$NT_ORIG_FILE"
    elif [ -n "${NODE_TEST_NODE}" ] && [ -n "${NODE_TEST_ORIG_ADDR}" ]; then
        printf '%s\t%s\n' "$NODE_TEST_NODE" "$NODE_TEST_ORIG_ADDR" > "$_map"
    else
        rm -f "$_map"
        return 1
    fi
    nt_lock_acquire
    nt_write_address_map "$_map"
    _rc=$?
    nt_lock_release
    rm -f "$_map"
    return $_rc
}

# 失败/中断/结果为空：只回滚本次 worker，别的任务正在测的节点不动。
nt_rollback() {
    # 独立内核模式探测不改写 passwall address / 全局节点，失败时没有需要回滚
    # 的配置；不要为此重启一次 passwall。
    [ "${standalone_enabled:-0}" = "1" ] && return 0
    if { [ -z "${NT_ORIG_FILE}" ] || [ ! -s "${NT_ORIG_FILE}" ]; } &&
       { [ -z "${NODE_TEST_NODE}" ] || [ -z "${NODE_TEST_ORIG_ADDR}" ]; }; then
        return 0
    fi
    # 只取 uci 锁（写文件本身的互斥），不排 commit 队列：被停止的任务不能为了回滚
    # 去等另一个任务几分钟的下载。
    if nt_restore_orig_addresses; then
        echolog "已回滚本次 worker 的 passwall address（其余 worker 不动）"
        nt_request_passwall_reload
    else
        echolog_warn "警告：回滚本次 worker 的 address 失败"
    fi
}

# 把各 worker 最优 IP 一次性写进 /etc/config/passwall：以测前快照为底，只替换/补写各 worker
# 段（config nodes/socks '<id>'）里的 option address，其余行原样输出（文件含凭据，格式绝不改），
# 先写同目录临时文件再 mv 覆盖 —— 同目录 rename 是原子的，所以任何时刻被 kill -9，配置要么是
# 测前快照、要么是完整结果，不会再留下「一部分节点写了新 IP、一部分还是旧 IP」的半成品
# （历史事故：停止时进程被杀在 `cp 快照` 与逐节点 `uci set` 之间，5 个节点只写进 2 个）。
# 直写文件绕过了 uci，故写前必须 uci revert 丢掉可能残留的 session delta：否则之后任何
# uci commit（我们自己的、或 passwall 自身的 uci -q commit passwall）都会把陈旧 delta
# 刷回文件，覆盖掉刚写的 IP。
# 参数: $1 = reapply 文件（每行 node<TAB>最优IP）
# 返回 0 = 已按预期落盘（含读回校验后的补写）；1 = 未写入（无节点可写 / 写配置失败）
nt_apply_best_addresses() {
    local _rf="$1"
    local _mw _ip _edits _mismatch="" _count=0
    NT_NO_PASSWALL_RESTART=0
    _edits="$(mktemp "${RUN_DIR}/node_test_edits.XXXXXX")" || { echolog_warn "创建写回清单失败"; return 1; }
    # 守护：被测 worker 须仍在当前 passwall 配置里（防订阅更新重排后把 address 写进空段）。
    # 用当前文件而不是测前快照判断——并发任务可能已经改过其他节点。
    if [ -s "$_rf" ]; then
        while read -r _mw _ip; do
            [ -n "$_mw" ] && [ -n "$_ip" ] || continue
            if grep -q "^config [A-Za-z0-9_]* '${_mw}'" /etc/config/passwall 2>/dev/null; then
                printf '%s\t%s\n' "$_mw" "$_ip" >> "$_edits"
                _count=$((_count + 1))
            else
                echolog_warn "worker ${_mw} 在 passwall 配置中已不存在，跳过写回"
            fi
        done < "$_rf"
    fi
    if [ "$_count" -eq 0 ]; then
        # 没有要写回的节点（全部走 DDNS）：探测期间没有改 passwall，什么都不用做。
        rm -f "$_edits"
        echolog "本次无需写回 passwall（节点均配置 DDNS），不修改 passwall 配置"
        return 0
    fi
    # 探测与 PassWall 脱钩：DDNS 节点的 address 从未被改写，不需要还原；
    # 这里只写非 DDNS 节点本次实测的最优 IP。
    nt_lock_acquire
    if ! nt_write_address_map "$_edits"; then
        nt_lock_release
        rm -f "$_edits"
        echolog_warn "警告：写回 /etc/config/passwall 失败，配置保持测前状态"
        return 1
    fi
    NT_SNAPSHOT_REAPPLIED=1
    # 读回校验（在 restart 之前，确保运行时加载的就是校验过的配置）：有不一致的用 uci 补写一次
    while read -r _mw _ip; do
        [ -n "$_mw" ] && [ -n "$_ip" ] || continue
        [ "$(uci -q get passwall.${_mw}.address 2>/dev/null)" = "$_ip" ] || _mismatch="$_mismatch $_mw"
    done < "$_edits"
    if [ -n "$_mismatch" ]; then
        echolog_warn "警告：worker${_mismatch} 的 address 未按预期落盘，改用 uci 逐节点补写"
        while read -r _mw _ip; do
            case " $_mismatch " in *" $_mw "*) uci set passwall.${_mw}.address="${_ip}" ;; esac
        done < "$_edits"
        uci commit passwall 2>/dev/null
    fi
    nt_lock_release
    rm -f "$_edits"
    return 0
}

node_test_cleanup() {
    [ "${NODE_TEST_CLEANED:-0}" = "1" ] && return
    NODE_TEST_CLEANED=1
    release_probe_port_block
    # 杀本次拉起的临时 SOCKS 进程（按 flag 前缀通配，匹配单节点 + 各多线程 worker，排除脚本自身）
    if [ -n "${NODE_TEST_FLAG_BASE}" ]; then
        local pid_file
        for pid_file in /tmp/etc/passwall/*"${NODE_TEST_FLAG_BASE}"*_plugin.pid; do
            [ -s "$pid_file" ] && kill -9 "$(head -n1 "$pid_file")" >/dev/null 2>&1
        done
        busybox pgrep -af "${NODE_TEST_FLAG_BASE}" 2>/dev/null | awk '! /cfpick\.sh/{print $1}' | xargs kill -9 >/dev/null 2>&1
        rm -rf /tmp/etc/passwall/*"${NODE_TEST_FLAG_BASE}"* 2>/dev/null
    fi
    nt_lock_release
    # 成功路径已由 success 代码自行「还原快照 + 重放 address + restart」并置
    # 测速期间不修改 passwall；失败/中断无需回滚（写回是提交阶段的原子操作）。
    commit_lock_release
    rm -f "${NT_SNAP_FILE}" "${NT_ORIG_FILE}" 2>/dev/null
    # 清理首完成即停用的完成标记、迭代轮次临时结果、轮次 meta 与停止标志（含中断退出残留）；
    # .nt_committing 是「提交阶段勿强杀」标记，正常路径收尾已删，这里兜底中途退出的残留
    rm -f "${RUN_DIR}"/result.csv.tmp.*.done "${RUN_DIR}"/result.csv.tmp.*.end "${RUN_DIR}"/result.csv.tmp.*.pass "${RUN_DIR}"/result.csv.tmp.*.probed "${RUN_DIR}"/result.csv.tmp.*.carry "${RUN_DIR}"/result.csv.tmp.*.union "${RUN_DIR}"/result.csv.tmp.*.meta "${RUN_DIR}"/result.csv.tmp.*.fresh "${RUN_DIR}"/result.csv.tmp.*.dlok "${RUN_DIR}"/result.csv.tmp.*.dlrows* "${RUN_DIR}"/result.csv.tmp.*.pwdl "${RUN_DIR}"/result.csv.tmp.*.pwdlfail "${RUN_DIR}"/asn_seen_* "${RUN_DIR}"/worker_pid_* "${RUN_DIR}/.nt_stop" "${RUN_DIR}/.nt_committing" "${RUN_DIR}/.user_stop" 2>/dev/null
}

# uci staging 是跨进程共享的，这里用一把全局锁（不再放在会话目录里）。
nt_lock_acquire() {
    local _i=0 _pid
    while ! mkdir "${NT_LOCKDIR}" 2>/dev/null; do
        _pid="$(cat "${NT_LOCKDIR}/pid" 2>/dev/null)"
        if [ -z "$_pid" ]; then
            # 旧版本留下的无主目录，或进程在 mkdir 与写 pid 之间被杀。
            rm -rf "${NT_LOCKDIR}" 2>/dev/null
            continue
        fi
        _i=$((_i + 1))
        if [ "$_i" -ge 30 ]; then
            echolog_warn "警告：uci 串行锁等待超 30s，强制接管（疑有 worker 僵死）"
            rm -rf "${NT_LOCKDIR}" 2>/dev/null
            mkdir "${NT_LOCKDIR}" 2>/dev/null
            echo "$$" > "${NT_LOCKDIR}/pid" 2>/dev/null
            return 0
        fi
        # 用整数秒：部分 busybox 未启用浮点 sleep（LEDE 24.10 实测 `sleep 0.1` 直接报错
        # 且不睡眠），会让锁超时瞬间触发。30 次 × 1s = 30s，与提示一致。
        sleep 1
    done
    echo "$$" > "${NT_LOCKDIR}/pid" 2>/dev/null
}
nt_lock_release() {
    [ "$(cat "${NT_LOCKDIR}/pid" 2>/dev/null)" = "$$" ] || return 0
    rm -rf "${NT_LOCKDIR}" 2>/dev/null
}

# ── 独立内核 / DDNS 辅助 ────────────────────────────────────────────────
# 独立内核模式（设置页「独立测速」启用）：用本机 mihomo/Xray 拉起候选 IP 的
# 本地 SOCKS（cfpick core start）。cfpick 会把
# passwall 的 UCI 节点转换成内核配置并打 mark 255；失败（节点类型不兼容、
# 内核未安装等）会明确报错并换端口重试，不再回退 run_socks。
nt_start_node_socks() {
    local _W=$1 _ip=$2 _port=$3 _flag=$4 _newport _rc
    NT_STARTED_PORT=""
    mkdir -p /tmp/etc/passwall 2>/dev/null
    # 先探端口：被占用就换一个；调用方必须用 NT_STARTED_PORT 里的实际端口。
    if [ -n "$_port" ]; then
        _newport=$(probe_free_port "$_port")
        case "$_newport" in ''|*[!0-9]*) _newport="$_port" ;; esac
        if [ "$_newport" != "$_port" ]; then
            echolog_warn "探测端口 ${_port} 已被占用，改用 ${_newport}" >/dev/null
            _port=$_newport
        fi
    fi
    # 测速与 PassWall 脱钩：一律用独立内核（mihomo/Xray）。PassWall 只在
    # 最后写回最优 IP 时使用，不再 run_socks、不改写节点 address、不切全局节点。
    # cfpick core start 内部会等内核真正监听端口，失败返回非 0。
    if ! /usr/bin/cfpick core start --node "$_W" --ip "$_ip" --port "$_port" \
         --core "${standalone_core:-xray}" --flag "$_flag" >>"$LOG_FILE" 2>&1; then
        echolog_warn "独立内核启动失败（节点 ${_W}，端口 ${_port}，内核 ${standalone_core:-xray}）：$(core_log_tail "$_flag")" >/dev/null
        /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
        return 1
    fi
    # 旧版 Python CLI 的 core start 只确认进程拉起；这里再等到端口真正监听，
    # bind 失败/内核秒退会明确报错并换端口重试。
    if ! probe_wait_port "$_port" 6; then
        echolog_warn "独立内核未监听端口 ${_port}（节点 ${_W}）：$(core_log_tail "$_flag")" >/dev/null
        /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
        return 1
    fi
    NT_STARTED_PORT="$_port"
    return 0
}

# 启动内核，失败就换端口重试；期间设置全局暂停标志，其他 worker 等待。
# 成功返回 0，实际端口在 $NT_STARTED_PORT（调用方读取）。
# 注意：探测函数在 $(...) 里调用，这里的 echolog 必须抑制 stdout，否则会污染
# 探测结果；echolog 仍会写 LOG_FILE。
nt_start_core_with_retry() {
    local _W=$1 _ip=$2 _port=$3 _flag=$4 _attempt=0 _delay _rc
    while :; do
        nt_start_node_socks "$_W" "$_ip" "$_port" "$_flag"
        _rc=$?
        if [ "$_rc" -eq 0 ]; then
            NT_STARTED_PORT="${NT_STARTED_PORT:-$_port}"
            core_pause_clear >/dev/null
            return 0
        fi
        if [ "$_rc" -eq 2 ]; then
            echolog_warn "节点 ${_W} 与内核不兼容或内核未安装，跳过该节点（换端口无意义）" >/dev/null
            return 2
        fi
        core_pause_set "$_W" "$_port" >/dev/null
        _attempt=$((_attempt + 1))
        _port=$(probe_free_port "$(( _port + 1 ))")
        case "$_attempt" in
            1) _delay=2 ;;
            2) _delay=4 ;;
            3) _delay=8 ;;
            *) _delay=15 ;;
        esac
        echolog_warn "内核不可用（节点 ${_W}），${_delay}s 后换端口 ${_port} 重试（第 ${_attempt} 次）" >/dev/null
        if [ -n "${RUN_DIR:-}" ] && [ -f "${RUN_DIR}/.nt_stop" ]; then
            core_pause_clear >/dev/null
            return 1
        fi
        sleep "$_delay"
    done
}

# 节点配置了 DDNS 域名时，最优 IP 只写 DNS、不回写 passwall 节点。映射在
# 会话目录里建一次（node<TAB>domain）；结果不依赖 passwall 节点 address。
nt_build_ddns_map() {
    NT_DDNS_MAP="${RUN_DIR}/ddns_domains"
    : > "$NT_DDNS_MAP" 2>/dev/null || { NT_DDNS_MAP=""; return 0; }
    local _sec _node _dom
    for _sec in $(uci -q show cfpick 2>/dev/null | \
            sed -n "s/^\(cfpick\.@node_ip\[[0-9]*\]\)\.node=.*/\1/p"); do
        _node=$(uci -q get "${_sec}.node" 2>/dev/null)
        _dom=$(uci -q get "${_sec}.ddns_domain" 2>/dev/null)
        [ -n "$_node" ] && [ -n "$_dom" ] && printf '%s\t%s\n' "$_node" "$_dom" >> "$NT_DDNS_MAP"
    done
    return 0
}
nt_node_has_ddns() {
    # DDNS 总开关关闭时，即使节点填了域名也照旧写回 passwall。
    [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ] || return 1
    [ -n "${NT_DDNS_MAP:-}" ] && [ -s "$NT_DDNS_MAP" ] || return 1
    awk -F '\t' -v n="$1" '$1 == n { found=1 } END { exit(found ? 0 : 1) }' "$NT_DDNS_MAP"
}
nt_node_ddns_domain() {
    [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ] || return 0
    [ -n "${NT_DDNS_MAP:-}" ] && [ -s "$NT_DDNS_MAP" ] || return 0
    awk -F '\t' -v n="$1" '$1 == n { print $2; exit }' "$NT_DDNS_MAP"
}

# 下载实测的串行性由结构保证：所有 worker 停止后，主进程按 worker 顺序逐个执行
# nt_download_stage；跨任务的下载/写回由 commit_lock 全局排队（后到者等待）。

# 扫描进行中的 worker（全局 NT_RUNNING = 空格分隔的 pid:worker 列表）：
#   .done 存在 → 该 worker 完成且有有效结果，wait 收尸并从 NT_RUNNING 移除，记为停止触发；
#   .end  存在 → 该 worker 完成但无有效结果，wait 收尸并移除（仅释放并发槽，不触发停止）；
#   都没有 → 仍在运行，保留。
# 返回 0 = 检测到 .done（触发首完成即停），1 = 无。
# pid:worker 拆分用 :* 模式（不含 worker id），避免 worker id 含 [] 时 glob 误匹配。
nt_scan_running() {
    local _new="" _t _pid _w _rfile _stop=0
    for _t in $NT_RUNNING; do
        _pid="${_t%%:*}"; _w="${_t#*:}"
        _rfile="${RUN_DIR}/result.csv.tmp.$_w"
        if [ -f "${_rfile}.done" ]; then
            _stop=1
            wait "$_pid" 2>/dev/null
        elif [ -f "${_rfile}.end" ]; then
            wait "$_pid" 2>/dev/null
        else
            _new="${_new:+$_new }$_t"
        fi
    done
    NT_RUNNING="${_new# }"
    [ "$_stop" = "1" ]
}

# 对单个候选 IP 经节点 $_W 探测一次（uci 改 address 或独立内核 → probes 次 curl → 清理）。
# 供普通 worker 与迭代 worker 共用。uci set+commit 经锁串行化；核心启动+探测在锁外并行。
# stdout 输出一行: "keep sent recv loss avg"（keep=1 保留/0 丢弃）；日志不走 stdout。
# 参数: $1=node $2=ip $3=probe_url $4=timeout $5=probes $6=socks_port $7=flag
#       $8=该节点所属列表的延迟上限 ms（0/空 = 跟随全局 tl）
#       $9=当前已发布的最优 IP（该 IP 不过延迟/丢包筛选，直接保留进下载实测）
#       $10=当前 IP 的 ASN（同机房/同厂家的候选也不做延迟筛选）
nt_probe_one_ip() {
    local _W=$1 _ip=$2 _purl=$3 _tmo=$4 _probes=$5 _port=$6 _flag=$7 _cap=${8:-0} _cur=${9:-} _cur_asn=${10:-} _asn=""
    local _seen="${RUN_DIR}/asn_seen_${_flag}"
    # 测速进行中本机断网：不把候选测成假死结果，挂在闸门上等网络恢复；
    # 等待期间收到停止请求则本 IP 按丢弃处理。
    if ! net_wait_online; then
        echo "0 0 0 1.00 0"
        return 0
    fi
    # 拉本地 SOCKS（passwall 重启/异常时可能清掉该目录，缺目录会导致写配置失败）。
    # 端口占用/内核起不来时换端口重试并全局暂停，不能当成候选 IP 失败。
    mkdir -p /tmp/etc/passwall 2>/dev/null
    if ! nt_start_core_with_retry "$_W" "$_ip" "$_port" "$_flag"; then
        echo "0 0 0 1.00 0"
        return 0
    fi
    _port="${NT_STARTED_PORT:-$_port}"
    # 就绪轮询 + 多探测（任一次非成功即 fail=1 并跳出，该 IP 整体丢弃）
    local _sent=0 _recv=0 _lat="" _done=0 _notready=0 _fail=0
    # 明文 http 目标经代理时 time_pretransfer 只到本地握手，改用 time_starttransfer。
    local _tf
    case "$_purl" in http://*) _tf=time_starttransfer ;; *) _tf=time_pretransfer ;; esac
    while [ $_done -lt $_probes ]; do
        local _res _code _tpre _rc
        _res=$(curl -x socks5h://127.0.0.1:${_port} -I -skL \
            --connect-timeout 3 --max-time ${_tmo} \
            -o /dev/null -w "%{http_code}:%{${_tf}}" "${_purl}" 2>/dev/null)
        _rc=$?
        if [ $_rc -eq 7 ]; then
            _notready=$((_notready + 1))
            [ $_notready -ge 10 ] && break
            sleep 1
            continue
        fi
        _notready=0
        _sent=$((_sent + 1))
        _done=$((_done + 1))
        _code="${_res%%:*}"
        _tpre="${_res##*:}"
        case "$_code" in
            200|204|301|302|307|308|40[0-9])
                _recv=$((_recv + 1))
                _lat="${_lat} ${_tpre}"
                ;;
            *)
                _fail=1
                break
                ;;
        esac
    done
    # 清理本次 SOCKS（独立内核用 cfpick 的 pid 精确停掉，下面的 pgrep 再兜底）
    /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
    local _pf
    for _pf in /tmp/etc/passwall/*"${_flag}"*_plugin.pid; do
        [ -s "$_pf" ] && kill -9 "$(head -n1 "$_pf")" >/dev/null 2>&1
    done
    busybox pgrep -af "${_flag}" 2>/dev/null | awk '! /cfpick\.sh/{print $1}' | xargs kill -9 >/dev/null 2>&1
    rm -rf /tmp/etc/passwall/*"${_flag}"* 2>/dev/null
    # 均值/丢包
    local _avg=0 _loss="1.00"
    if [ $_recv -gt 0 ]; then
        _loss=$(awk -v s=$_sent -v r=$_recv 'BEGIN{printf "%.2f", (s-r)/s}')
        _avg=$(echo "$_lat" | tr ' ' '\n' | grep -E '^[0-9.]+$' | awk '{s+=$1; n++} END{ if(n>0) printf "%.2f", s/n*1000 }')
        [ -z "$_avg" ] && _avg=0
    fi
    # 过滤：任一次失败/未完成即丢；否则按 tl/tll/tlr。
    # 例外 1：当前已发布的最优 IP 跳过全部筛选，直接保留进下载实测——它的延迟样本
    # 经常在门槛附近抖动（例如 193ms→448ms），不能因为一次超标就丢掉唯一的高速 IP。
    # 例外 2：每个机房（ASN）保留第一个探测成功的 IP，即使延迟超过门槛——保证每个
    # 机房都至少有一个代表进入下载实测；同机房后续 IP 仍按门槛筛选。
    # 机房所有 IP 都探测失败时一个都留不下，自然被忽略。
    local _keep=1
    if [ -n "$_cur" ] && [ "$_ip" = "$_cur" ]; then
        :
    elif [ $_fail -eq 1 ] || [ $_recv -lt $_probes ]; then
        _keep=0
    else
        _asn="$(asn_of_ip "$_ip")"
        if [ -n "$_asn" ] && ! grep -qxF "$_asn" "$_seen" 2>/dev/null; then
            printf '%s\n' "$_asn" >> "$_seen" 2>/dev/null
        elif [ -n "$_cur_asn" ] && [ "$_asn" = "$_cur_asn" ]; then
            :
        else
            # 列表自带的延迟上限优先；未设置（0）时回退到全局 tl。
            local _tcap="$_cap"
            [ "$_tcap" -gt 0 ] 2>/dev/null || _tcap="${tl:-0}"
            if [ -n "${_tcap:-}" ] && [ "$_tcap" -gt 0 ] 2>/dev/null; then
                [ "$(awk -v v=$_avg -v c=$_tcap 'BEGIN{print (v>c)?1:0}')" = "1" ] && _keep=0
            fi
            if [ -n "${tll:-}" ] && [ "${tll}" -gt 0 ] 2>/dev/null; then
                [ "$(awk -v v=$_avg -v c=$tll 'BEGIN{print (v<c)?1:0}')" = "1" ] && _keep=0
            fi
            if [ -n "${tlr:-}" ]; then
                [ "$(awk -v v=$_loss -v c=$tlr 'BEGIN{print (v>c)?1:0}')" = "1" ] && _keep=0
            fi
        fi
    fi
    echo "${_keep} ${_sent} ${_recv} ${_loss} ${_avg}"
}

# ── Ookla 测速点探测 ─────────────────────────────────────
# 优先用 Ookla 公共测速点做下载实测，CF __down 只作备用。原因：CF 对大流量有
# 未公开的 429 限流（Retry-After 可达 1 小时），而 Ookla 服务器就是给公众测速用的，
# 没有中心限流；服务器列表会按请求方出口 IP 自动本地化，取前几台实测即可。
# 探测时机：worker 延迟探测拿到第一个有效结果时（节点已被证明可用），每节点一次；
# 结果按节点缓存，节点配置（地址/端口/类型/SNI/路径）一变，指纹失效自动重探。
# 缓存格式（制表符分隔）：node  exit_ip  colo  server_url  ts  fingerprint
OOKLA_STATE='/etc/cfpick/state/ookla.tsv'
OOKLA_TTL=604800
OOKLA_PROBE_FILE='random1000x1000.jpg'

# 节点配置指纹：地址/端口/类型/SNI/路径任一变化都会导致指纹变化 → 重新探测。
ookla_fingerprint() {
    local _W=$1
    { uci -q get "passwall.${_W}.address" 2>/dev/null
      uci -q get "passwall.${_W}.port" 2>/dev/null
      uci -q get "passwall.${_W}.type" 2>/dev/null
      uci -q get "passwall.${_W}.tls_serverName" 2>/dev/null
      uci -q get "passwall.${_W}.path" 2>/dev/null
    } | md5sum 2>/dev/null | cut -d' ' -f1
}

# 读取缓存的 Ookla 测速点；指纹不符或超过 TTL 时返回空。
ookla_state_url() {
    local _W=$1 _line _ts _url _fp _now
    [ -s "$OOKLA_STATE" ] || return 0
    _line=$(awk -F'\t' -v n="$_W" '$1==n {l=$0} END{if (l!="") print l}' "$OOKLA_STATE" 2>/dev/null)
    [ -n "$_line" ] || return 0
    _url=$(printf '%s' "$_line" | cut -f4)
    _ts=$(printf '%s' "$_line" | cut -f5)
    _fp=$(printf '%s' "$_line" | cut -f6)
    _now=$(date +%s)
    case "$_ts" in ''|*[!0-9]*) _ts=0 ;; esac
    [ "$_fp" = "$(ookla_fingerprint "$_W")" ] || return 0
    [ $((_now - _ts)) -le "$OOKLA_TTL" ] || return 0
    printf '%s\n' "$_url"
}

# 探测并缓存某节点的 Ookla 测速点。成功打印 URL 并返回 0，失败返回 1。
# 判定：内核起得来 + trace 拿得到出口 + 列表拉得到 + 至少一台 200 且 ≥100KB。
# 参数: $1=node $2=addr $3=socks_port $4=flag
nt_probe_ookla_endpoint() {
    local _W=$1 _addr=$2 _port=$3 _flag=$4
    local _trace _eip _colo _loc _list _u _d _r _code _ttfb _bytes _best='' _bestt=''
    local _same _other _now _fp
    [ -n "$_W" ] && [ -n "$_addr" ] || return 1
    _list="/tmp/ookla_list_${_flag}.xml"
    rm -f "$_list"
    if ! nt_start_core_with_retry "$_W" "$_addr" "$_port" "$_flag"; then
        echolog_warn "Ookla 探测：节点 ${_W} 内核启动失败"
        return 1
    fi
    _port="${NT_STARTED_PORT:-$_port}"
    _trace=$(curl -s -x "socks5h://127.0.0.1:${_port}" --max-time 10 \
        "https://speed.cloudflare.com/cdn-cgi/trace" 2>/dev/null)
    _eip=$(printf '%s\n' "$_trace" | sed -n 's/^ip=//p')
    _colo=$(printf '%s\n' "$_trace" | sed -n 's/^colo=//p')
    _loc=$(printf '%s\n' "$_trace" | sed -n 's/^loc=//p')
    if [ -z "$_eip" ]; then
        echolog_warn "Ookla 探测：节点 ${_W} 无法经代理访问 trace"
        /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
        return 1
    fi
    curl -sL -x "socks5h://127.0.0.1:${_port}" --max-time 15 \
        "https://www.speedtest.net/speedtest-servers-static.php" -o "$_list" 2>/dev/null
    if [ ! -s "$_list" ]; then
        echolog_warn "Ookla 探测：节点 ${_W} 取服务器列表失败"
        /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
        return 1
    fi
    # 同地区（cc == trace.loc）优先，各取前 3 台；列表本身已按出口距离排序。
    _same=$(awk -v loc="$_loc" '{
        u=""; c=""
        if (match($0, /url="[^"]*"/)) u=substr($0,RSTART+5,RLENGTH-6)
        if (match($0, /cc="[A-Z][A-Z]"/)) c=substr($0,RSTART+4,2)
        if (u!="" && c==loc) print u
    }' "$_list" 2>/dev/null | head -3)
    _other=$(awk -v loc="$_loc" '{
        u=""; c=""
        if (match($0, /url="[^"]*"/)) u=substr($0,RSTART+5,RLENGTH-6)
        if (match($0, /cc="[A-Z][A-Z]"/)) c=substr($0,RSTART+4,2)
        if (u!="" && c!=loc) print u
    }' "$_list" 2>/dev/null | head -3)
    for _u in $_same $_other; do
        _d=$(printf '%s' "$_u" | sed 's#/upload.php#/'"${OOKLA_PROBE_FILE}"'#')
        _r=$(curl -sL -x "socks5h://127.0.0.1:${_port}" -o /dev/null --max-time 6 \
            -w "%{http_code} %{time_starttransfer} %{size_download}" "$_d" 2>/dev/null)
        _code=${_r%% *}; _r=${_r#* }; _ttfb=${_r%% *}; _bytes=${_r##* }
        case "$_code" in 2[0-9][0-9]) ;; *) continue ;; esac
        [ "$(awk -v b="${_bytes:-0}" 'BEGIN{print ((b+0)>=100000)?1:0}')" = "1" ] || continue
        if [ -z "$_bestt" ] || [ "$(awk -v a="${_ttfb:-9}" -v b="${_bestt:-9}" 'BEGIN{print ((a+0)<(b+0))?1:0}')" = "1" ]; then
            _best="$_d"; _bestt="$_ttfb"
        fi
    done
    /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
    rm -f "$_list"
    if [ -z "$_best" ]; then
        echolog_warn "Ookla 探测：节点 ${_W} 无可用服务器（出口 ${_eip} ${_colo}）"
        return 1
    fi
    _now=$(date +%s)
    _fp="$(ookla_fingerprint "$_W")"
    mkdir -p "$(dirname "$OOKLA_STATE")" 2>/dev/null
    { awk -F'\t' -v n="$_W" '$1!=n' "$OOKLA_STATE" 2>/dev/null; \
      printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$_W" "$_eip" "$_colo" "$_best" "$_now" "$_fp"; } \
        > "${OOKLA_STATE}.new" 2>/dev/null && mv -f "${OOKLA_STATE}.new" "$OOKLA_STATE"
    echolog "Ookla 探测：节点 ${_W} 出口 ${_eip}（${_colo}）→ ${_best}"
    printf '%s\n' "$_best"
    return 0
}

# ── 下载实测（第二阶段）────────────────────────────────────
# 延迟初筛之后，对延迟最优的 N 个 IP 实测真实下载吞吐：与延迟探测走同一条链路——
# 独立内核拉起本地 SOCKS（候选 IP 写进临时内核配置）→ curl 下载固定大小文件 →
# 取 speed_download（字节/秒）换算 MB/s → 清理 SOCKS。
# 分两阶段的原因：延迟探测便宜，可以覆盖全部候选；真实下载贵，只值得测最有希望的 N 个。
# 结果经全局变量 NT_DL_SPEED 返回（两位小数 MB/s，失败为 0），不用 stdout：
# 本函数内部会 echolog（stdout 也有一份），若用 $(...) 取返回值会把日志混进速度值。
# 失败原因经 NT_DL_DIAG 返回（curl 退出码 / HTTP 状态码 / 已下载字节 / 平均速度），
# 供调用方打印到“下载失败”日志，区分 403/429、TLS 证书（rc 60）、连接重置（rc 56/52）等。
# 参数: $1=node $2=ip $3=download_url $4=max_time $5=socks_port $6=flag
NT_DL_SPEED=0
NT_DL_DIAG=""
nt_download_one_ip() {
    local _W=$1 _ip=$2 _durl=$3 _tmo=$4 _port=$5 _flag=$6
    NT_DL_SPEED=0
    NT_DL_DIAG=""
    mkdir -p /tmp/etc/passwall 2>/dev/null
    # 先删掉同 flag 的旧配置：保证下面校验用的一定是本次刚生成的文件，而不是历史残留
    # （flag 含 PID+IP 序号，正常情况下不会重名，这里再兜一层）。独立内核用 .yaml。
    rm -f "/tmp/etc/passwall/${_flag}.json" "/tmp/etc/passwall/${_flag}.yaml" \
        "/tmp/etc/passwall/${_flag}.json_test.log" 2>/dev/null
    if ! nt_start_core_with_retry "$_W" "$_ip" "$_port" "$_flag"; then
        NT_DL_SPEED=0
        NT_DL_DIAG="core-start-failed"
        return 0
    fi
    _port="${NT_STARTED_PORT:-$_port}"
    # ── 链路校验：证明下载确实经过候选 IP ──
    # 本次生成的客户端配置写在 /tmp/etc/passwall/<flag>.json（独立内核）或
    # <flag>.yaml（mihomo）。这份配置就是本地 SOCKS 进程实际使用的出站配置，其中出站
    # 服务器地址必须是我们刚写入节点 address / 传给 cfpick 的候选 IP。文件缺失或不含该 IP
    # 时，测出的速度与候选 IP 无关，直接判本次失败，绝不把脏速度写进结果。
    local _cfg="/tmp/etc/passwall/${_flag}.json" _verify=1 _verr=""
    [ -s "$_cfg" ] || _cfg="/tmp/etc/passwall/${_flag}.yaml"
    if [ ! -s "$_cfg" ]; then
        _verify=0; _verr="config-missing"
        echolog "下载测速校验失败：内核配置 ${_cfg} 不存在（未生成配置），跳过该 IP"
    elif ! grep -qF -- "$_ip" "$_cfg" 2>/dev/null; then
        _verify=0; _verr="config-ip-mismatch"
        echolog "下载测速校验失败：内核配置未指向候选 IP ${_ip}，跳过该 IP"
    fi
    # 就绪轮询（curl rc 7 = SOCKS 尚未就绪）+ 一次下载测速。--max-time 截断时 curl 返回 28，
    # 但已下载字节数与平均速度仍然有效，故 0 / 28 都接受（前提是 HTTP 2xx 且确实收到数据）。
    local _try=0 _res='' _rc=0 _code='' _bytes=0 _bps=0 _ttfb=0 _total=0 _pf
    while [ "$_verify" = "1" ] && [ $_try -lt 10 ]; do
        _res=$(curl -x socks5h://127.0.0.1:${_port} -sL -o /dev/null \
            --connect-timeout 3 --max-time ${_tmo} \
            --speed-limit ${DL_FAST_FAIL_BPS} --speed-time ${DL_FAST_FAIL_TIME} \
            -w "%{http_code} %{size_download} %{speed_download} %{time_starttransfer} %{time_total}" "${_durl}" 2>/dev/null)
        _rc=$?
        if [ $_rc -eq 7 ]; then
            _try=$((_try + 1))
            sleep 1
            continue
        fi
        break
    done
    # 清理本次 SOCKS（独立内核用 cfpick 的 pid 精确停掉，下面的 pgrep 再兜底）
    /usr/bin/cfpick core stop --flag "$_flag" >/dev/null 2>&1
    for _pf in /tmp/etc/passwall/*"${_flag}"*_plugin.pid; do
        [ -s "$_pf" ] && kill -9 "$(head -n1 "$_pf")" >/dev/null 2>&1
    done
    busybox pgrep -af "${_flag}" 2>/dev/null | awk '! /cfpick\.sh/{print $1}' | xargs kill -9 >/dev/null 2>&1
    rm -rf /tmp/etc/passwall/*"${_flag}"* 2>/dev/null
    [ "$_verify" = "1" ] || { NT_DL_SPEED=0; NT_DL_DIAG="$_verr"; return 0; }
    _code="${_res%% *}"; _res="${_res#* }"
    _bytes="${_res%% *}"; _res="${_res#* }"
    _bps="${_res%% *}"; _res="${_res#* }"
    _ttfb="${_res%% *}"; _total="${_res##* }"
    # 失败诊断：原样记录 curl 退出码 / HTTP 状态 / 已下载字节 / 平均速度，写进“下载失败”日志。
    NT_DL_DIAG="rc=${_rc:-?} http=${_code:-?} bytes=${_bytes:-0} speed=${_bps:-0}"
    case "$_code" in 2[0-9][0-9]) ;; *) NT_DL_SPEED=0; return 0 ;; esac
    case "$_rc" in 0|28) ;; *) NT_DL_SPEED=0; return 0 ;; esac
    # 快速死亡：--speed-limit/--speed-time 在前 5s 平均速度低于 1MB/5s 时主动中止（也是 rc=28，
    # 与 --max-time 截断同码）。此时这段低速不能当有效速度，直接判失败。
    if [ "$_rc" = "28" ] && \
        [ "$(awk -v s="${_bps:-0}" -v lim="$DL_FAST_FAIL_BPS" 'BEGIN{print ((s+0) < (lim+0)) ? 1 : 0}')" = "1" ]; then
        echolog "下载测速快速死亡：${_ip} 平均 ${_bps:-0} 字节/秒（低于 ${DL_FAST_FAIL_BPS} 字节/秒 持续 ${DL_FAST_FAIL_TIME}s），已下载 ${_bytes:-0} 字节，判失败"
        NT_DL_SPEED=0
        return 0
    fi
    # 16KB 下限 + 只算传输窗口：curl 的 speed_download = 字节数/总时间，而总时间包含
    # TCP/TLS 握手和首字节等待（RTT 200–500ms 时代能占九成），小文件会被严重低估。
    # 这里改用 字节数 /(总时间 − 首字节时间)，扣掉建连与 TTFB，只测实际传输那段。
    NT_DL_SPEED=$(awk -v b="${_bytes:-0}" -v s="${_bps:-0}" -v t="${_ttfb:-0}" -v e="${_total:-0}" 'BEGIN{
        if ((b+0) < 16384) { print "0"; exit }
        w = (e+0) - (t+0)
        if (w < 0.005) w = 0
        if (w > 0) { printf "%.2f\n", ((b+0)/w)/1048576; exit }
        if ((s+0) <= 0) { print "0"; exit }
        printf "%.2f\n", (s+0)/1048576
    }')
    return 0
}

# 下载实测阶段：把 worker 结果文件里延迟最优的前 N 行逐 IP 实测下载速度，写入第 6 列
# （下载速度 MB/s）；成功测速时按速度降序重排（速度相同再按延迟升序），下载失败的行剔除。
# 若一个都没测成功（如测试 URL 经该节点不可达），保留原延迟排序结果，不丢延迟阶段的成果。
# 只在所有 worker 停止探测后由 nt_download_stage 调用；主进程顺序执行，天然串行。
# 参数: $1=node $2=result_file $3=node_name $4=count $5=url $6=timeout $7=socks_port $8=flag $9=fallback_url
nt_download_phase() {
    local _W=$1 _rfile=$2 _Wn=$3 _cnt=$4 _durl=$5 _tmo=$6 _port=$7 _flag=$8 _fb=${9:-}
    local _rows="${_rfile}.rows" _out="${_rfile}.dl" _line _ip _spd _hdr
    local _i=0 _j=0 _n _tested=0 _failed=0 _best_ip='' _best_spd=0 _cur="" _curline="" _prevrow="" _first="" _rl="" _rip="" _ra="" _asn_seen="" _asn_reps="" _rep_count=0 _need=0 _best_label=""
    local _core="${_rfile}.core" _test_file="" _topasns="${_rfile}.top5" _testedips="${_rfile}.tested" _stage2="${_rfile}.s2" _cnt2=0
    local _dltmp="${_rfile}.dlrows" _dllat="" _dlloss="" _dlasn="" _dlaname="" _dlcc="" _dlst="" _done_ts="" _run_ts="" _dllines=0
    # 供 nt_download_stage 判断该节点是否需要复测一轮；早退（没有候选行）不算失败。
    NT_DL_FAILED=0
    [ -f "$_rfile" ] || return 0
    _n=$(awk 'END{print NR+0}' "$_rfile" 2>/dev/null)
    [ "$_n" -gt 1 ] || return 0
    # 先按延迟升序排：保证“前 N 个”就是延迟最优的 N 个。上一会话沿用（.prev）或旧
    # result.csv 的行可能是按下载速度排的，不能直接拿来取前 N。
    sort_result "$_rfile" latency
    # 取数据行：跳过表头/注释/空行。不假设表头一定在第 1 行（.prev 恢复等路径可能没有
    # 表头），否则会把第一条数据行当表头丢掉，该节点最优 IP 恰好就在首行。
    # 同时把第 6 列清零：旧会话/上轮沿用的速度不能参与本次排序（只信本次实测值）
    awk -F, -v OFS=, 'NF>=7 && $1!="" && $1 !~ /^#/ && $1 != "IP 地址" {$6="0.00"; print}' \
        "$_rfile" > "$_rows" 2>/dev/null
    _n=$(awk 'END{print NR+0}' "$_rows" 2>/dev/null)
    # 当前已发布的最优 IP 无条件进入下载实测：即使本轮延迟探测把它筛掉（或它根本
    # 不在候选里），也排到最前/补一行，用真实吞吐决定去留。这样一次 448ms 的延迟
    # 抖动不会把稳定 5 MB/s 的 IP 换成一堆 0.26 MB/s 的备用 IP。
    _cur="$(monitor_result_ip "$_W")"
    if [ -n "$_cur" ] && ! retest_node_family "$_W" "$_cur"; then
        echolog_warn "下载测速 [${_Wn}] 当前最优 IP ${_cur} 与节点地址族不匹配，忽略"
        _cur=""
    fi
    if [ -n "$_cur" ]; then
        _curline=$(awk -F, -v ip="$_cur" '$1==ip {print; exit}' "$_rows" 2>/dev/null)
        if [ -n "$_curline" ]; then
            awk -F, -v ip="$_cur" '$1!=ip' "$_rows" > "${_rows}.rest" 2>/dev/null
            { printf '%s\n' "$_curline"; cat "${_rows}.rest" 2>/dev/null; } > "${_rows}.new" 2>/dev/null
            mv -f "${_rows}.new" "$_rows" 2>/dev/null
            rm -f "${_rows}.rest"
            echolog "下载测速 [${_Wn}] 当前最优 IP ${_cur} 跳过延迟筛选，优先实测"
        else
            # 本轮没探测到它：沿用 result.csv 里上次的延迟/丢包，速度清零后补测。
            _prevrow=$(awk -F, -v ip="$_cur" 'NF>=7 && $1==ip {print $1 "," $2 "," $3 "," $4 "," $5 ",0.00," $7; exit}' "$IP_FILE" 2>/dev/null)
            [ -n "$_prevrow" ] || _prevrow="$_cur,0,0,0.00,0,0.00,"
            { printf '%s\n' "$_prevrow"; cat "$_rows" 2>/dev/null; } > "${_rows}.new" 2>/dev/null
            mv -f "${_rows}.new" "$_rows" 2>/dev/null
            echolog "下载测速 [${_Wn}] 当前最优 IP ${_cur} 不在本轮候选内，直接补测"
        fi
        _n=$(awk 'END{print NR+0}' "$_rows" 2>/dev/null)
    fi
    if [ "$_n" -eq 0 ]; then rm -f "$_rows"; return 0; fi

    # 每个机房留一个代表进入下载实测：_rows 已按延迟升序，取每个 ASN 的第一行；
    # 机房所有 IP 延迟探测都失败时它不在 _rows 里，自然被忽略。
    while IFS= read -r _rl; do
        _rip="${_rl%%,*}"
        _ra="$(asn_of_ip "$_rip")"
        [ -n "$_ra" ] || continue
        case " $_asn_seen " in *" $_ra "*) continue ;; esac
        _asn_seen="$_asn_seen $_ra"
        _asn_reps="${_asn_reps}${_asn_reps:+
}$_rl"
    done < "$_rows"
    _rep_count=$(printf '%s\n' "$_asn_reps" | grep -c . 2>/dev/null)
    case "$_rep_count" in ''|*[!0-9]*) _rep_count=0 ;; esac
    if [ "$_rep_count" -gt 0 ]; then
        _first=$(sed -n '1p' "$_rows")
        { printf '%s\n' "$_first" "$_asn_reps"; } | \
            awk -F, 'NF>=7 && !seen[$1]++' > "$_core" 2>/dev/null
        { printf '%s\n' "$_first" "$_asn_reps"; cat "$_rows" 2>/dev/null; } | \
            awk -F, '!seen[$1]++' > "${_rows}.new" 2>/dev/null
        mv -f "${_rows}.new" "$_rows" 2>/dev/null
        _n=$(awk 'END{print NR+0}' "$_rows" 2>/dev/null)
        echolog "下载测速 [${_Wn}] 共 ${_rep_count} 个机房代表优先实测"
    else
        sed -n '1p' "$_rows" > "$_core" 2>/dev/null
    fi
    _test_file="$_rows"
    if [ "${ASN_SLOT_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
        # 每机房名额模式：阶段 1 只测当前最优 + 每机房代表（core），再按代表
        # 实测速度取 top-5 机房，补测这些机房剩余的通过 IP（每机房最多名额数个）。
        _test_file="$_core"
        _cnt=$(grep -c . "$_core" 2>/dev/null)
        case "$_cnt" in ''|*[!0-9]*) _cnt=0 ;; esac
        echolog "下载测速 [${_Wn}] 每机房名额模式：先测当前最优 + ${_rep_count} 个机房代表共 ${_cnt} 个，随后按代表速度补测 top-5 机房的其余通过 IP（每机房最多 ${ASN_SLOT_LIMIT} 个）"
    else
        [ "$_cnt" -ge 1 ] 2>/dev/null || _cnt=5
        _need=$((_rep_count + 1))
        [ "$_cnt" -lt "$_need" ] 2>/dev/null && _cnt=$_need
        [ "$_cnt" -gt "$_n" ] && _cnt=$_n
    fi

    _hdr=$(sed -n '1p' "$_rfile" 2>/dev/null)
    case "$_hdr" in
        'IP 地址'*) ;;
        *) _hdr='IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码' ;;
    esac
    echo "$_hdr" > "$_out"

    echolog "下载测速 [${_Wn}] 开始：对 ${_cnt} 个 IP 实测下载（含当前最优 IP 与各机房代表）（${_durl}${_fb:+，失败回退 ${_fb}}，单 IP 上限 ${_tmo}s，${DL_FAST_FAIL_TIME}s 内不足 $((DL_FAST_FAIL_BYTES / 1048576))MB 即判失败）"
    while IFS= read -r _line; do
        [ -n "$_line" ] || continue
        _i=$((_i + 1))
        if [ "$_i" -le "$_cnt" ]; then
            _ip="${_line%%,*}"
            # 每个 IP 一个独立 flag/config 文件，杜绝复用上一个 IP 的 SOCKS 配置。
            # 本函数只在所有 worker 停止后由主进程顺序调用，不存在并发下载，速度可比。
            # 结果走全局 NT_DL_SPEED（函数内部会 echolog，不能用 $(...) 抓 stdout）。
            nt_download_one_ip "$_W" "$_ip" "$_durl" "$_tmo" "$_port" "${_flag}_${_i}"
            _spd="$NT_DL_SPEED"
            # 优先用 Ookla，失败（服务器临时抽风/超时/非 2xx）再回退 CF __down。
            if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" != "1" ] && \
               [ -n "$_fb" ] && [ "$_fb" != "$_durl" ]; then
                nt_download_one_ip "$_W" "$_ip" "$_fb" "$_tmo" "$_port" "${_flag}_${_i}_fb"
                _spd="$NT_DL_SPEED"
                if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" = "1" ]; then
                    echolog_warn "下载测速 [${_Wn}] ${_i}/${_cnt} - ${_ip} Ookla 失败，已回退备用源"
                fi
            fi
            log_size_guard
            if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" = "1" ]; then
                _tested=$((_tested + 1))
                if [ "$(awk -v a="$_spd" -v b="$_best_spd" 'BEGIN{print ((a+0)>(b+0))?1:0}')" = "1" ]; then
                    _best_spd="$_spd"; _best_ip="$_ip"
                fi
                echo "$_line" | awk -F, -v OFS=, -v s="$_spd" '{$6=s; print}' >> "$_out"
                echolog "下载测速 [${_Wn}] ${_i}/${_cnt} - ${_ip} 速度 ${_spd} MB/s [保留]"
            else
                _failed=$((_failed + 1))
                echolog "下载测速 [${_Wn}] ${_i}/${_cnt} - ${_ip} 下载失败 [丢弃]${NT_DL_DIAG:+（${NT_DL_DIAG}）}"
            fi
            # 记录本轮下载明细（供概览页任务日志）：IP、延迟、丢包、速度、ASN/机房、结果。
            _dllat=$(printf '%s' "$_line" | cut -d, -f5)
            _dlloss=$(printf '%s' "$_line" | cut -d, -f4)
            _dlasn="$(asn_of_ip "$_ip")"
            _dlaname=""
            [ -n "$_dlasn" ] && _dlaname="$(provider_name "$_dlasn")"
            _dlcc="$(country_of_ip "$_ip")"
            if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" = "1" ]; then
                _dlst="ok"
                [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)<1)?1:0}')" = "1" ] && _dlst="slow"
            else
                _dlst="fail"
            fi
            printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
                "$_Wn" "$_W" "$_ip" "$_dllat" "$_dlloss" "$_spd" "$_dlasn" "$_dlaname" "$_dlcc" "$_dlst" \
                >> "$_dltmp" 2>/dev/null
        else
            echo "$_line" >> "$_out"
        fi
    done < "$_test_file"
    if [ "${ASN_SLOT_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
        # 阶段 2：按阶段 1 机房代表的下载速度取 top-5 机房，补测其余通过 IP。
        : > "$_topasns"; : > "$_testedips"; : > "$_stage2"
        if [ -s "$_dltmp" ]; then
            awk -F '\t' '($6+0)>0 && $7!="" { if (!($7 in b) || ($6+0)>b[$7]) b[$7]=$6+0 } END { for (a in b) print b[a] "\t" a }' \
                "$_dltmp" | sort -rn | head -n 5 | cut -f2 > "$_topasns" 2>/dev/null
            cut -f3 "$_dltmp" > "$_testedips" 2>/dev/null
        fi
        while IFS= read -r _line; do
            [ -n "$_line" ] || continue
            _ip="${_line%%,*}"
            grep -qxF "$_ip" "$_testedips" 2>/dev/null && continue
            _ra="$(asn_of_ip "$_ip")"
            # 无 ASN 的 IP（如 IPv6 候选）无法按机房排名，保持原样全部补测。
            if [ -z "$_ra" ] || grep -qxF "$_ra" "$_topasns" 2>/dev/null; then
                printf '%s\n' "$_line" >> "$_stage2"
            fi
        done < "$_rows"
        _cnt2=$(grep -c . "$_stage2" 2>/dev/null)
        case "$_cnt2" in ''|*[!0-9]*) _cnt2=0 ;; esac
        if [ "$_cnt2" -gt 0 ]; then
            echolog "下载测速 [${_Wn}] 补测 top-5 机房其余通过 IP：${_cnt2} 个（机房: $(tr '\n' ' ' < "$_topasns" 2>/dev/null)）"
            while IFS= read -r _line; do
                [ -n "$_line" ] || continue
                _j=$((_j + 1))
                _i=$((_i + 1))
                _ip="${_line%%,*}"
                nt_download_one_ip "$_W" "$_ip" "$_durl" "$_tmo" "$_port" "${_flag}_${_i}"
                _spd="$NT_DL_SPEED"
                if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" != "1" ] && \
                   [ -n "$_fb" ] && [ "$_fb" != "$_durl" ]; then
                    nt_download_one_ip "$_W" "$_ip" "$_fb" "$_tmo" "$_port" "${_flag}_${_i}_fb"
                    _spd="$NT_DL_SPEED"
                    if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" = "1" ]; then
                        echolog_warn "下载测速 [${_Wn}] 补测 ${_j}/${_cnt2} - ${_ip} Ookla 失败，已回退备用源"
                    fi
                fi
                log_size_guard
                if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" = "1" ]; then
                    _tested=$((_tested + 1))
                    if [ "$(awk -v a="$_spd" -v b="$_best_spd" 'BEGIN{print ((a+0)>(b+0))?1:0}')" = "1" ]; then
                        _best_spd="$_spd"; _best_ip="$_ip"
                    fi
                    echo "$_line" | awk -F, -v OFS=, -v s="$_spd" '{$6=s; print}' >> "$_out"
                    echolog "下载测速 [${_Wn}] 补测 ${_j}/${_cnt2} - ${_ip} 速度 ${_spd} MB/s [保留]"
                else
                    _failed=$((_failed + 1))
                    echolog "下载测速 [${_Wn}] 补测 ${_j}/${_cnt2} - ${_ip} 下载失败 [丢弃]${NT_DL_DIAG:+（${NT_DL_DIAG}）}"
                fi
                _dllat=$(printf '%s' "$_line" | cut -d, -f5)
                _dlloss=$(printf '%s' "$_line" | cut -d, -f4)
                _dlasn="$(asn_of_ip "$_ip")"
                _dlaname=""
                [ -n "$_dlasn" ] && _dlaname="$(provider_name "$_dlasn")"
                _dlcc="$(country_of_ip "$_ip")"
                if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" = "1" ]; then
                    _dlst="ok"
                    [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)<1)?1:0}')" = "1" ] && _dlst="slow"
                else
                    _dlst="fail"
                fi
                printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
                    "$_Wn" "$_W" "$_ip" "$_dllat" "$_dlloss" "$_spd" "$_dlasn" "$_dlaname" "$_dlcc" "$_dlst" \
                    >> "$_dltmp" 2>/dev/null
            done < "$_stage2"
        fi
        # 未测到的通过行按速度 0 追加到结果文件，与原流程一致。
        if [ -s "$_dltmp" ]; then cut -f3 "$_dltmp" > "$_testedips" 2>/dev/null; fi
        awk -F, 'FILENAME==ARGV[1]{t[$1]=1; next} NF>=7 && $1!="" && !($1 in t){print}' \
            "$_testedips" "$_rows" >> "$_out" 2>/dev/null
        rm -f "$_topasns" "$_testedips" "$_stage2"
        _cnt=$_i
    fi
    rm -f "$_rows" "$_core"

    # 本轮下载明细落盘（只追加，按行数裁剪）。下载阶段都在 commit 锁内执行，
    # 因此这里不需要额外加锁；history.csv 继续只存每轮最优。
    if [ -s "$_dltmp" ]; then
        if [ -n "$_best_ip" ]; then
            awk -F '\t' -v OFS='\t' -v ip="$_best_ip" '$3==ip {$10="best"} {print}' "$_dltmp" \
                > "${_dltmp}.new" 2>/dev/null && mv -f "${_dltmp}.new" "$_dltmp"
        fi
        _done_ts="$(date '+%Y-%m-%d %H:%M:%S')"
        _run_ts="${NT_RUN_STARTED:-$_done_ts}"
        mkdir -p /etc/cfpick 2>/dev/null
        [ -s "$DOWNLOAD_HISTORY" ] || printf '# run_ts\tdone_ts\tnode\tnode_id\tip\tlatency\tloss\tspeed\tasn\tasn_name\tcc\tstatus\n' >> "$DOWNLOAD_HISTORY" 2>/dev/null
        awk -F '\t' -v OFS='\t' -v rt="$_run_ts" -v dt="$_done_ts" '{print rt, dt, $0}' "$_dltmp" >> "$DOWNLOAD_HISTORY" 2>/dev/null
        _dllines=$(wc -l < "$DOWNLOAD_HISTORY" 2>/dev/null)
        case "$_dllines" in ''|*[!0-9]*) _dllines=0 ;; esac
        if [ "$_dllines" -gt "$DOWNLOAD_HISTORY_MAX" ]; then
            { printf '# run_ts\tdone_ts\tnode\tnode_id\tip\tlatency\tloss\tspeed\tasn\tasn_name\tcc\tstatus\n'; \
              tail -n $((DOWNLOAD_HISTORY_MAX - 1)) "$DOWNLOAD_HISTORY"; } > "${DOWNLOAD_HISTORY}.new" 2>/dev/null && \
                mv -f "${DOWNLOAD_HISTORY}.new" "$DOWNLOAD_HISTORY"
        fi
        rm -f "$_dltmp"
    fi

    if [ "$_tested" -gt 0 ]; then
        # 按下载速度降序（未测到的行速度 0 排在后面，同速度按延迟升序）
        sort_result "$_out"
        mv -f "$_out" "$_rfile"
        # 只有真的下载成功才算该节点本轮有效；延迟通过但下载全挂不能提交。
        : > "${_rfile}.dlok"
        _best_label="$(asn_label "$_best_ip")"
        echolog "下载测速 [${_Wn}] 完成：成功 ${_tested}/${_cnt}，失败 ${_failed}，最优 ${_best_ip} ${_best_spd} MB/s${_best_label:+（$_best_label）}"
    else
        rm -f "$_out" "${_rfile}.dlok"
        echolog_warn "下载测速 [${_Wn}] 未取得任何有效速度（测试 URL 可能经该节点不可达），该节点本轮不视为有效结果"
        NT_DL_FAILED=1
    fi
    return 0
}

# 对单个 worker 的结果文件做下载实测。调用方必须保证此刻所有 worker 都已停止探测/下载，
# 否则其它 worker 的 SOCKS 与探测流量会和本次下载争抢 WAN 带宽，速度数字不可比。
# 参数: $1=node $2=result_file $3=socks_port $4=flag
nt_download_worker() {
    local _W=$1 _rfile=$2 _port=$3 _flag=$4 _Wn
    [ -f "$_rfile" ] || return 0
    # 即使本轮没有通过延迟筛选的 IP，只要还有当前已发布的最优 IP，也要进下载实测。
    [ -n "$(first_result_ip "$_rfile")" ] || \
        [ -n "$(monitor_result_ip "$_W")" ] || return 0
    _Wn="$(uci -q get "passwall.${_W}.remarks" 2>/dev/null)"; _Wn="${_Wn:-${_W}}"
    nt_download_resolve_url "$_W" "$_port" "$_flag"
    nt_download_phase "$_W" "$_rfile" "$_Wn" "${DL_TEST_COUNT:-5}" \
        "$NT_DL_URL" "${DL_TEST_TIME:-10}" "$_port" "$_flag" "$NT_DL_FB"
}

# 解析节点的下载源：设置全局 NT_DL_URL（主源）与 NT_DL_FB（失败回退源，可空）。
# Ookla 优先、CF __down 备用；自定义下载 URL 直接用、不探 Ookla。
nt_download_resolve_url() {
    local _W=$1 _port=$2 _flag=$3 _ook _oaddr _cf _npdl _fb
    eval "_npdl=\${node_ip_dl_${_W}:-}"
    if [ -n "$_npdl" ]; then
        _cf="$_npdl"; _ook=""
    else
        _cf="${DL_TEST_URL:-https://speed.cloudflare.com/__down?bytes=999999}"
        case "$_cf" in
            https://speed.cloudflare.com/__down*)
                _ook="$(ookla_state_url "$_W")"
                if [ -z "$_ook" ]; then
                    _oaddr="$(uci -q get "passwall.${_W}.address" 2>/dev/null)"
                    if [ -n "$_oaddr" ] && nt_probe_ookla_endpoint "$_W" "$_oaddr" "$_port" "${_flag}_probe" >/dev/null 2>&1; then
                        _ook="$(ookla_state_url "$_W")"
                    fi
                fi
                ;;
            *)
                _ook=""
                ;;
        esac
    fi
    # 探测用的 2MB 文件只负责选点；正式测速固定用 4.47MB 文件，窗口更长、更接近
    # 持续吞吐（和 CF 5MB 基准同量级）。缓存里存的是探测 URL，这里统一换文件名。
    _ook=$(printf '%s' "$_ook" | sed 's#/random[0-9]*x[0-9]*\.jpg$#/random1500x1500.jpg#')
    if [ -n "$_ook" ]; then
        _fb="$_cf"
    else
        _ook="$_cf"; _fb=""
    fi
    NT_DL_URL="$_ook"
    NT_DL_FB="$_fb"
}

# 跳过阈值闸门（正常测试与复测共用）：先对每个待测节点的「当前最优 IP」做一次
# 下载实测；超过 RETEST_THRESHOLD（MB/s）的节点本次不再测试（沿用当前结果），
# 并从 NODE_FILTER 中移除；其余节点继续正常测试/复测。全部跳过时返回 0 并置
# RETEST_THRESHOLD_SKIPPED=1（调用方直接结束本次任务，不写回/不改结果）。
nt_retest_threshold_gate() {
    local _w _seen="" _workers="" _cur _old _olat _ospd _spd _ti=0
    local _skipped="" _lbl _total=0 _skip_n=0 _remain="" _act="测速"
    [ "${RETEST_FROM_RESULT:-0}" = "1" ] && _act="复测"
    [ "${DL_TEST_ENABLED:-1}" = "1" ] || return 1
    [ "$(awk -v b="${RETEST_THRESHOLD:-0}" 'BEGIN{print ((b+0)>0)?1:0}')" = "1" ] || return 1
    read_node_ip_map
    if [ "x${passwall_enabled:-0}" = "x1" ]; then
        for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-}; do
            [ -n "$_w" ] || continue
            node_selected "$_w" || continue
            case " $_seen " in *" $_w "*) continue ;; esac
            _seen="$_seen $_w"
            _workers="${_workers}${_workers:+ }$_w"
        done
    fi
    if [ -z "$_workers" ]; then
        _w="${node_test_node:-}"
        if [ -n "$_w" ] && node_selected "$_w"; then _workers="$_w"; fi
    fi
    [ -n "$_workers" ] || return 1
    for _w in $_workers; do
        _total=$((_total + 1))
        _lbl="$(node_label "$_w")"
        _cur="$(monitor_result_ip "$_w")"
        if [ -n "$_cur" ] && ! retest_node_family "$_w" "$_cur"; then
            echolog_warn "${_act}阈值 [${_lbl}]：当前最优 IP ${_cur} 与节点地址族不匹配，忽略并继续${_act}"
            _cur=""
        fi
        if [ -z "$_cur" ]; then
            echolog "${_act}阈值 [${_lbl}]：无当前最优 IP，继续${_act}"
            continue
        fi
        _ti=$((_ti + 1))
        nt_download_resolve_url "$_w" "${PROBE_PORT_TASK:-18000}" "${NODE_TEST_FLAG_BASE}_thr${_ti}"
        _spd=0
        nt_download_one_ip "$_w" "$_cur" "$NT_DL_URL" "${DL_TEST_TIME:-10}" "${PROBE_PORT_TASK:-18000}" "${NODE_TEST_FLAG_BASE}_thr${_ti}_dl"
        _spd="$NT_DL_SPEED"
        if [ "$(awk -v s="$_spd" 'BEGIN{print ((s+0)>0)?1:0}')" != "1" ] && \
           [ -n "$NT_DL_FB" ] && [ "$NT_DL_FB" != "$NT_DL_URL" ]; then
            nt_download_one_ip "$_w" "$_cur" "$NT_DL_FB" "${DL_TEST_TIME:-10}" "${PROBE_PORT_TASK:-18000}" "${NODE_TEST_FLAG_BASE}_thr${_ti}_fb"
            _spd="$NT_DL_SPEED"
        fi
        log_size_guard
        if [ "$(awk -v a="$_spd" -v b="$RETEST_THRESHOLD" 'BEGIN{print ((a+0)>(b+0))?1:0}')" = "1" ]; then
            _oldrow=$(sed -n '2,$p' "$IP_FILE" 2>/dev/null | grep -av '^#' | \
                awk -F, -v n="$_lbl" -v id="$_w" -v ip="$_cur" \
                    'NF>=8 && $1==ip && ((NF>=9 && $9!="" && $9==id) || ((NF<9 || $9=="") && $8==n)) {print; exit}')
            _olat=$(printf '%s' "$_oldrow" | cut -d, -f5)
            _oloss=$(printf '%s' "$_oldrow" | cut -d, -f4)
            _ospd=$(printf '%s' "$_oldrow" | cut -d, -f6)
            case "$_olat" in ''|*[!0-9.]*) _olat=0 ;; esac
            case "$_oloss" in ''|*[!0-9.]*) _oloss=0 ;; esac
            case "$_ospd" in ''|*[!0-9.]*) _ospd=0 ;; esac
            echolog "${_act}阈值 [${_lbl}]：当前最优 IP ${_cur} 实测 ${_spd} MB/s > 阈值 ${RETEST_THRESHOLD} MB/s，跳过本次${_act}，沿用上次结果"
            _tasklog_detail "$_w" "$_lbl" ok "$_cur" "$_olat" "$_ospd" "keep"
            # 跳过的节点本次也做了下载实测：同样写入历史与下载明细（概览任务列表
            # 从 downloads.tsv 读取，缺了它页面上就看不到本轮任务）；快速复测按原规则不写。
            if [ "${QUICK_RETEST:-0}" != "1" ]; then
                _thrhist="${RUN_DIR}/thr_hist_${_w}"
                {
                    echo "# Speed test time: $(date +'%Y-%m-%d %H:%M:%S')"
                    if [ -n "$_oldrow" ]; then
                        printf '%s\n' "$_oldrow" | awk -F, -v OFS=, -v s="$_spd" 'NF>=8 && $1!="" {$6=s; print}'
                    else
                        printf '%s,0,0,0.00,%s,%s,,%s,%s\n' "$_cur" "$_olat" "$_spd" "$_lbl" "$_w"
                    fi
                } > "$_thrhist" 2>/dev/null
                append_persistent_history "$_thrhist"
                rm -f "$_thrhist"
                _dnow="$(date '+%Y-%m-%d %H:%M:%S')"
                _drt="${NT_RUN_STARTED:-$_dnow}"
                _dasn="$(asn_of_ip "$_cur")"
                _daname=""; [ -n "$_dasn" ] && _daname="$(provider_name "$_dasn")"
                _dacc="$(country_of_ip "$_cur")"
                mkdir -p /etc/cfpick 2>/dev/null
                [ -s "$DOWNLOAD_HISTORY" ] || printf '# run_ts\tdone_ts\tnode\tnode_id\tip\tlatency\tloss\tspeed\tasn\tasn_name\tcc\tstatus\n' >> "$DOWNLOAD_HISTORY" 2>/dev/null
                printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
                    "$_drt" "$_dnow" "$_lbl" "$_w" "$_cur" "$_olat" "$_oloss" "$_spd" \
                    "$_dasn" "$_daname" "$_dacc" "best" >> "$DOWNLOAD_HISTORY" 2>/dev/null
                _dllines=$(wc -l < "$DOWNLOAD_HISTORY" 2>/dev/null)
                case "$_dllines" in ''|*[!0-9]*) _dllines=0 ;; esac
                if [ "$_dllines" -gt "$DOWNLOAD_HISTORY_MAX" ]; then
                    { printf '# run_ts\tdone_ts\tnode\tnode_id\tip\tlatency\tloss\tspeed\tasn\tasn_name\tcc\tstatus\n'; \
                      tail -n $((DOWNLOAD_HISTORY_MAX - 1)) "$DOWNLOAD_HISTORY"; } > "${DOWNLOAD_HISTORY}.new" 2>/dev/null && \
                        mv -f "${DOWNLOAD_HISTORY}.new" "$DOWNLOAD_HISTORY"
                fi
            fi
            _skipped="${_skipped}${_skipped:+ }$_w"
        else
            echolog "${_act}阈值 [${_lbl}]：当前最优 IP ${_cur} 实测 ${_spd} MB/s ≤ 阈值 ${RETEST_THRESHOLD} MB/s，继续${_act}"
        fi
    done
    if [ -n "$_skipped" ]; then
        for _w in $_workers; do
            case " $_skipped " in
                *" $_w "*) _skip_n=$((_skip_n + 1)) ;;
                *) _remain="${_remain}${_remain:+ }$_w" ;;
            esac
        done
        if [ -z "$_remain" ]; then
            RETEST_THRESHOLD_SKIPPED=1
            TASKLOG_DDNS_STATUS="沿用"
            echolog "${_act}阈值：全部 ${_skip_n} 个节点的当前最优 IP 均超过阈值 ${RETEST_THRESHOLD} MB/s，本次不${_act}（沿用上次结果）"
            return 0
        fi
        NODE_FILTER="$_remain"
        echolog "${_act}阈值：${_skip_n} 个节点沿用当前结果；继续${_act}: ${_remain}"
    fi
    return 1
}

# ── 单节点完成即提交（历史 + DDNS）─────────────────────────────────
# 多节点任务里每个节点独立：该节点下载实测完成、确认有有效结果（.fresh + .dlok）
# 后立即归档 history.csv 并写该节点的 DDNS（只处理这个节点，cfpick ddns uci-apply
# --node），不必等整个任务结束。result.csv 合并与 passwall 写回仍在收尾统一做；
# 收尾阶段按 early_committed_ids 跳过已提前提交的节点，避免历史/DDNS 重复。
nt_node_early_commit() {
    local _W=${1:-} _rfile=${2:-} _single _nm _nname _cnt
    [ -n "$_W" ] && [ -f "$_rfile" ] || return 0
    [ -f "${_rfile}.fresh" ] && [ -f "${_rfile}.dlok" ] || return 0
    [ -n "$(first_result_ip "$_rfile")" ] || return 0
    [ -f "${RUN_DIR}/early_committed_ids" ] && grep -qxF "$_W" "${RUN_DIR}/early_committed_ids" 2>/dev/null && return 0
    _nm="$(uci -q get "passwall.${_W}.remarks" 2>/dev/null)"; _nm="${_nm:-$_W}"
    _nname="${_nm//,/ }"
    _single="${RUN_DIR}/early_commit_${_W}"
    {
        echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码,节点,节点ID"
        sed -n '2,$p' "$_rfile" 2>/dev/null | grep -av '^#' | \
            awk -F, -v n="$_nname" -v id="$_W" 'NF>=7 && $1!="" && $1!="IP 地址" {print $0 "," n "," id}'
        echo "# Speed test time: $(date +'%Y-%m-%d %H:%M:%S')"
    } > "$_single" 2>/dev/null
    _cnt=$(awk -F, 'NF>=8 && $1!="" && $1!="IP 地址" {c++} END{print c+0}' "$_single" 2>/dev/null)
    case "$_cnt" in ''|*[!0-9]*) _cnt=0 ;; esac
    if [ "$_cnt" -le 0 ]; then
        rm -f "$_single"
        return 0
    fi
    if [ "${QUICK_RETEST:-0}" != "1" ]; then
        append_persistent_history "$_single"
        echolog "提前归档 [${_nm}]：节点已完成，立即写入 history.csv"
    fi
    if [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ] && nt_node_has_ddns "$_W"; then
        echolog "提前写入 DDNS [${_nm}]：节点已完成，立即更新 DNS"
        if /usr/bin/cfpick ddns uci-apply --node "$_W" --result "$_single" >>"$LOG_FILE" 2>&1; then
            echo ok >> "${RUN_DIR}/early_ddns_status"
        else
            echo fail >> "${RUN_DIR}/early_ddns_status"
            echolog_warn "警告：提前 DDNS 写入 [${_nm}] 失败（不影响测速结果）"
        fi
    fi
    printf '%s\n' "$_W" >> "${RUN_DIR}/early_committed_ids"
    rm -f "$_single"
    return 0
}

# 某个 worker 一跑完自己的候选就提前做下载实测：抢全局 commit 锁，其他 worker
# 的探测会在 wait_while_downloading 处暂停让路；主进程收尾时按 .pwdl 标记跳过。
NT_WORKER_DL=0
nt_worker_download() {
    local _W=$1 _rfile=$2 _port=$3 _flag=$4 _self_pid
    [ "${NT_WORKER_DL:-0}" = "1" ] || return 0
    [ "${DL_TEST_ENABLED:-1}" = "1" ] || return 0
    [ -f "$_rfile" ] || return 0
    : > "${RUN_DIR}/.nt_committing" 2>/dev/null
    commit_lock_acquire || return 0
    # 写 owner（worker 真实 PID，由主进程启动后台任务时落盘），让同任务的其它 worker
    # 在 wait_while_downloading 里知道当前是本任务另一个 worker 在下载，需要暂停。
    _self_pid="$(cat "${RUN_DIR}/worker_pid_${_W}" 2>/dev/null)"
    case "$_self_pid" in ''|*[!0-9]*) _self_pid="" ;; esac
    [ -n "$_self_pid" ] && printf '%s\n' "$_self_pid" > "$COMMIT_LOCK_DIR/owner" 2>/dev/null
    # worker 被 TERM/INT 中断时也要释放下载锁，否则主进程收尾会一直等锁。
    trap 'commit_lock_release' EXIT
    NT_DL_FAILED=0
    nt_download_worker "$_W" "$_rfile" "$_port" "$_flag"
    if [ "$NT_DL_FAILED" = "1" ]; then
        : > "${_rfile}.pwdlfail"
    else
        : > "${_rfile}.pwdl"
        # 节点完成即提交：历史 + 该节点 DDNS，不等整个任务收尾。
        nt_node_early_commit "$_W" "$_rfile"
    fi
    commit_lock_release
    trap - EXIT
    return 0
}

# 下载全部失败的节点：等其他 worker 的下载结束后，按现有 result.csv + 节点 address
# 重新完整复测一轮（延迟探测 + 下载实测）。复测拿到有效下载速度才替换原结果；
# 仍全失败则保留上一轮延迟排序结果。
# 参数: $1=idx $2=node $3=origaddr $4=原结果文件 $5=socks_port
nt_retest_failed_worker() {
    local _idx=$1 _W=$2 _orig=$3 _rfile=$4 _port=$5
    local _rf="${RUN_DIR}/retest_ips_${_W}.txt"
    local _tmp="${RUN_DIR}/result.csv.retest.${_W}"
    local _flag="${NODE_TEST_FLAG_BASE}_${_idx}_rt" _wn
    build_retest_list_one "$_W" "${count:-30}" || return 0
    [ -s "$_rf" ] || return 0
    rm -f "$_tmp" 2>/dev/null
    echolog "复测 [${_W}] 开始：该节点下载全部失败，用现有 result.csv/节点地址再测一轮"
    NT_WORKER_DL=0
    node_test_worker "$_idx" "$_W" "$_orig" "$_tmp" "$_rf" \
        "${probe_url:-}" "${timeout:-5}" "${probes:-3}" "$_port" "$_flag" \
        "$(node_latency_max "$_W")"
    if [ -z "$(first_result_ip "$_tmp")" ]; then
        rm -f "$_tmp" "${_tmp}.fresh"
        echolog_warn "复测 [${_W}] 没有通过延迟筛选的 IP，保留上一轮结果"
        return 0
    fi
    _wn="$(uci -q get "passwall.${_W}.remarks" 2>/dev/null)"; _wn="${_wn:-${_W}}"
    NT_DL_FAILED=0
    nt_download_phase "$_W" "$_tmp" "$_wn" "${DL_TEST_COUNT:-5}" \
        "${DL_TEST_URL:-https://speed.cloudflare.com/__down?bytes=999999}" \
        "${DL_TEST_TIME:-10}" "$_port" "${_flag}_dl"
    if [ "$NT_DL_FAILED" != "1" ]; then
        mv -f "$_tmp" "$_rfile"
        [ -f "${_tmp}.fresh" ] && : > "${_rfile}.fresh"
        [ -f "${_tmp}.dlok" ] && : > "${_rfile}.dlok"
        echolog "复测 [${_wn}] 下载成功，已用复测结果替换该节点结果"
        nt_node_early_commit "$_W" "$_rfile"
    else
        rm -f "$_tmp" "${_tmp}.fresh" "${_tmp}.dlok"
        echolog_warn "复测 [${_wn}] 下载仍全部失败，保留上一轮结果"
    fi
    return 0
}

# 下载实测阶段（所有 worker 停止后统一执行）：按映射文件逐 worker 串行实测。
# 与一轮延迟测试分离的原因：worker 还在跑时，其 SOCKS、uci 改写和探测流量都会和下载
# 争抢路由器 WAN 带宽与 CPU，边测边下载会让各 IP 的速度互相污染、无法横向比较。
# 串行由主进程的顺序循环保证，不依赖跨进程锁。
# 参数: $1=worker 映射文件（idx \t node \t origaddr，与 NT_ORIG_FILE 同格式）
nt_download_stage() {
    local _map=$1 _i _W _orig _rfile _failed="" _item _idx _rest
    [ "${DL_TEST_ENABLED:-1}" = "1" ] || return 0
    [ -f "$_map" ] || return 0
    # 下载结果决定各节点写回的最优 IP，与写回同属不可中断的收尾：提前打 .nt_committing，
    # 让 rpcd 的停止逻辑给足宽限（1200s），不要强杀在下载/写回中间。
    : > "${RUN_DIR}/.nt_committing" 2>/dev/null
    if [ -f "${RUN_DIR}/.user_stop" ]; then
        echolog "用户已停止一轮测速，仍继续完成下载实测后再写回退出"
    fi
    echolog "下载实测阶段开始：补齐尚未提前下载的 worker（其余 worker 已在跑完后立即实测）"
    # 不区分停止来源：自动提前停止时其余 worker 也已被协作式停止，它们已通过的 IP
    # 同样实测下载（无有效结果的 worker 由 nt_download_worker 直接跳过）。
    while read -r _i _W _orig; do
        [ -n "$_W" ] || continue
        # 下载阶段收尾不可中断，断网时也只挂在闸门上等网络恢复再继续。
        net_wait_online
        _rfile="${RUN_DIR}/result.csv.tmp.$_W"
        # 该 worker 跑完自己的候选后已经提前下载过：直接跳过，别重复测。
        if [ -f "${_rfile}.pwdl" ]; then
            echolog "下载实测 [$(node_label "$_W")] 已由该 worker 提前完成，跳过"
            rm -f "${_rfile}.pwdl"
            continue
        fi
        # 提前下载全部失败：不再重复下载，交给下面的下载失败复测链。
        if [ -f "${_rfile}.pwdlfail" ]; then
            echolog_warn "下载实测 [$(node_label "$_W")] 提前实测全部失败，稍后复测"
            _failed="$_failed ${_i}:${_W}:${_orig}"
            rm -f "${_rfile}.pwdlfail"
            continue
        fi
        NT_DL_FAILED=0
        nt_download_worker "$_W" "$_rfile" "$((PROBE_PORT_TASK + _i - 1))" "${NODE_TEST_FLAG_BASE}_${_i}_dl"
        if [ "$NT_DL_FAILED" = "1" ]; then
            _failed="$_failed ${_i}:${_W}:${_orig}"
        else
            nt_node_early_commit "$_W" "$_rfile"
        fi
    done < "$_map"

    # 其他 worker 的下载全部结束后，对下载全部失败的节点各完整复测一轮。
    if [ -n "$_failed" ]; then
        if [ -f "${RUN_DIR}/.user_stop" ]; then
            echolog "用户已停止，跳过下载失败节点的复测"
            return 0
        fi
        echolog_warn "下载全部失败的 worker:${_failed}；其他 worker 下载结束后各复测一轮"
        _failed_labels=""
        for _item in $_failed; do
            _rest=${_item#*:}
            _lid=${_rest%%:*}
            _failed_labels="${_failed_labels}${_failed_labels:+、}$(node_label "$_lid")"
        done
        _tasklog_write event download_retest info "" "" "" "" "" \
            "下载全部失败（${_failed_labels}），加测一轮（延迟探测 + 下载实测）"
        for _item in $_failed; do
            _idx=${_item%%:*}
            _rest=${_item#*:}
            _W=${_rest%%:*}
            _orig=${_rest#*:}
            nt_retest_failed_worker "$_idx" "$_W" "$_orig" \
                "${RUN_DIR}/result.csv.tmp.${_W}" "$((PROBE_PORT_TASK + _idx - 1))"
        done
    fi
    return 0
}

# 普通 worker（非迭代模式）：通过节点 $2 的链路测全部候选 IP（$5），保留行写入结果文件 $4。
# ash 子 shell 里 local 可用（已验证）。下载实测不在这里做，见 nt_download_stage。
# 参数: $1=idx $2=node $3=origaddr $4=result_file $5=ip_list $6=probe_url $7=timeout $8=probes $9=socks_port $10=flag $11=列表延迟上限(0=全局)
node_test_worker() {
    local _idx=$1 _W=$2 _orig=$3 _rfile=$4 _ips=$5 _purl=$6 _tmo=$7 _probes=$8 _port=$9 _flag=${10} _tcap=${11:-0}
    local _npurl
    eval "_npurl=\${node_ip_probe_${_W}:-}"; [ -n "$_npurl" ] && _purl="$_npurl"
    local _ip _idx2=0 _kept=0 _total _ookla_tried=0
    # 日志用节点备注名（无 remarks 则回退节点 id）；uci -q get 直读配置，子 shell 可用
    local _Wn
    _Wn="$(uci -q get "passwall.${_W}.remarks" 2>/dev/null)"; _Wn="${_Wn:-${_W}}"
    # 当前已发布的最优 IP：本轮不做延迟/丢包筛选，直接进下载实测。
    local _cur _cur_asn
    _cur="$(monitor_result_ip "$_W")"
    _cur_asn="$(asn_of_ip "$_cur")"
    if [ -z "$_cur_asn" ] && [ -n "$_cur" ]; then
        printf '%s\n' "$_cur" | asn_classify_ips
        _cur_asn="$(asn_of_ip "$_cur")"
    fi
    _total=$(printf '%s\n' "$_ips" | grep -c .)
    echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码" > "$_rfile"
    printf '%s\n' "$_ips" | while read -r _ip; do
        [ -n "$_ip" ] || continue
        # 协作式提前停止：主循环首个有效结果完成后写 .nt_stop，本 worker 跑完当前 IP 即停
        log_size_guard
        [ -f "${RUN_DIR}/.nt_stop" ] && { echolog "worker [${_Wn}] 收到停止信号，跑完当前 IP 即停（已完成 ${_idx2}/${_total}）"; break; }
        wait_while_downloading || { echolog "worker [${_Wn}] 等待下载时收到停止"; break; }
        core_pause_wait || { echolog "worker [${_Wn}] 等待内核时收到停止"; break; }
        _idx2=$((_idx2 + 1))
        local _out _keep _sent _recv _loss _avg _skip=""
        if [ "${ASN_SLOT_LIMIT:-0}" -gt 0 ] 2>/dev/null || [ "${SUBNET_FAIL_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
            _skip="$(nt_probe_skip_reason "$_flag" "$_ip" "$_cur")"
        fi
        if [ -n "$_skip" ]; then
            echolog "进度: 走节点测速 [${_Wn}] ${_idx2}/${_total} ($((_idx2*100/_total))%) - ${_ip} [跳过: ${_skip}]"
            continue
        fi
        _out=$(nt_probe_one_ip "$_W" "$_ip" "$_purl" "$_tmo" "$_probes" "$_port" "$_flag" "$_tcap" "$_cur" "$_cur_asn")
        _keep=${_out%% *}; _out=${_out#* }
        _sent=${_out%% *}; _out=${_out#* }
        _recv=${_out%% *}; _out=${_out#* }
        _loss=${_out%% *}; _avg=${_out#* }
        nt_probe_note_result "$_flag" "$_ip" "$_keep"
        if [ "$_keep" = "1" ]; then
            echo "${_ip},${_sent},${_recv},${_loss},${_avg},0.00," >> "$_rfile"
            _kept=$((_kept + 1))
            # 本次会话确实产出了通过延迟筛选的候选（不是沿用的旧结果）。
            : > "${_rfile}.fresh"
            # 首个有效延迟：节点已被证明可用，这时探一次 Ookla 测速点。
            # 每节点只探一次；缓存按节点配置指纹失效，未修改的节点直接复用。
            # 此时该 worker 的延迟探测内核已停，端口空闲；探测失败不阻塞后续流程。
            if [ "$_ookla_tried" = "0" ]; then
                _ookla_tried=1
                if [ -z "$(ookla_state_url "$_W")" ]; then
                    local _oaddr
                    _oaddr="$(uci -q get "passwall.${_W}.address" 2>/dev/null)"
                    if [ -n "$_oaddr" ]; then
                        echolog "Ookla 探测：节点 [${_Wn}] 首个延迟有效，开始探测测速点"
                        nt_probe_ookla_endpoint "$_W" "$_oaddr" "$_port" "${_flag}_ook" >/dev/null 2>&1
                    fi
                fi
            fi
        fi
        local _st
        _st=$([ "$_keep" = "1" ] && echo "保留" || echo "丢弃")
        echolog "进度: 走节点测速 [${_Wn}] ${_idx2}/${_total} ($((_idx2*100/_total))%) - ${_ip} 延迟 ${_avg}ms 丢包 ${_loss} [${_st}]"
        # 快速复测：凑够下载候选数（download_test_count）即停止延迟探测。
        if [ "${QUICK_STOP_AFTER:-0}" -gt 0 ] 2>/dev/null && \
           [ "$_kept" -ge "${QUICK_STOP_AFTER:-0}" ] 2>/dev/null; then
            echolog "worker [${_Wn}] 已凑够 ${QUICK_STOP_AFTER} 个下载候选，停止延迟探测，进入下载筛选"
            break
        fi
    done
    # 本 worker 结果按延迟升序排（首行即延迟初筛的最优）。
    # 多 worker 并行时：本 worker 一跑完就提前做下载实测（全局 commit 锁串行，
    # 其它 worker 的探测会让路），不再等最慢的 worker；单节点/复测由主进程统一做。
    sort_result "$_rfile" latency
    # 完成标记：有有效结果写 .done（触发首个有效结果即停），否则写 .end（仅释放并发槽）
    if [ -n "$(first_result_ip "$_rfile")" ]; then
        : > "${_rfile}.done"
    else
        : > "${_rfile}.end"
    fi
    nt_worker_download "$_W" "$_rfile" "$_port" "${NODE_TEST_FLAG_BASE}_${_idx}_dl"
}

# 打印某节点最终轮（最近一次落盘）的测速结果：首行节点名，之后逐行一条测速结果：
#   迭代 [节点名] 最终结果（第 N 轮，共 M 条，完整列表见最佳 IP 表）:
#     IP 延迟 Xms 丢包 Y
#     ...
# 日志只列延迟最低的前 ITER_SUMMARY_MAX 条（中止场景一轮可能通过数百条，全量会刷爆
# 日志）；该节点全部通过行已按节点写入 result.csv（最佳 IP 表，前端可见）。
# 无最终轮（.meta 缺失，该节点本轮从未有通过 IP）时不打印，返回 1。
# 参数: $1=节点备注名 $2=结果文件
iterate_log_final_summary(){
    local _nm="$1" _rf="$2" _lp _n
    _lp=$(cat "${_rf}.meta" 2>/dev/null)
    [ -n "$_lp" ] || return 1
    _n=$(sed '1d' "$_rf" 2>/dev/null | awk -F, 'NF>=7 && $1!="" {c++} END{print c+0}')
    echolog "迭代 [${_nm}] 最终结果（第 ${_lp} 轮，共 ${_n} 条，完整列表见最佳 IP 表）:"
    sed '1d' "$_rf" 2>/dev/null | awk -F, 'NF>=7 && $1!="" {print $1, $5, $4, $6}' | head -n 10 | \
        while read -r _ip _avg _loss _spd; do
            case "$_spd" in
                ''|0|0.0|0.00) echolog "  ${_ip} 延迟 ${_avg}ms 丢包 ${_loss}" ;;
                *) echolog "  ${_ip} 延迟 ${_avg}ms 丢包 ${_loss} 下载 ${_spd} MB/s" ;;
            esac
        done
    [ "${_n:-0}" -gt 10 ] && echolog "  ……其余 $((_n - 10)) 条见最佳 IP 表（已按节点写入 result.csv）"
    return 0
}

# 迭代模式 worker：每个待测节点一个独立收敛循环，直到 deadline 或停止标志。
# 候选列表存 RUN_DIR/iterate_cand_<节点>（该节点自己的临时待测 IP 列表）：
#   第 1 轮 = 初始候选（$4），此后每轮只保留通过 IP（按延迟升序）作为下一轮候选，
#   逐轮收敛出「最稳定基础上延迟最低」的集合。到点后留下的就是最稳的 IP。
# 结果文件 $3 启动时先写表头（截断上次运行残留），每轮完成时原子覆盖（首行=该节点当前最优）；
# 中途不写 result.csv、不动 passwall。
# 终止条件：到点 / 停止标志 / 本轮通过数为 0（保留上一轮结果）/ 候选收敛到 ≤ITERATE_KEEP_MAX
# （该阈值来自独立参数 iterate_converge_count，与 download_test_count 无关）。
# 每 IP 之间也检查 deadline/停止标志，到点跑完当前 IP 即停，无全局轮次同步。
# 结束时把最终轮次号写入 $3.meta；最终轮完整测速结果由合并段统一打出（收尾日志逐节点汇总）。
# 参数: $1=idx $2=node $3=result_file $4=ip_list $5=probe_url $6=timeout $7=probes $8=socks_port $9=flag $10=deadline(epoch) $11=列表延迟上限(0=全局)
node_iterate_worker() {
    local _idx=$1 _W=$2 _rfile=$3 _ips=$4 _purl=$5 _tmo=$6 _probes=$7 _port=$8 _flag=$9 _deadline=${10} _tcap=${11:-0}
    local _npurl
    eval "_npurl=\${node_ip_probe_${_W}:-}"; [ -n "$_npurl" ] && _purl="$_npurl"
    local _cand="${RUN_DIR}/iterate_cand_${_W}"
    local _pass=0 _lastpass=0 _kept _ip _list _total _passfile
    # 日志用节点备注名（无 remarks 则回退节点 id）；uci -q get 直读配置，子 shell 可用
    local _Wn
    _Wn="$(uci -q get "passwall.${_W}.remarks" 2>/dev/null)"; _Wn="${_Wn:-${_W}}"
    # 当前已发布的最优 IP：本轮不做延迟/丢包筛选，直接进下载实测。
    local _cur _cur_asn
    _cur="$(monitor_result_ip "$_W")"
    _cur_asn="$(asn_of_ip "$_cur")"
    if [ -z "$_cur_asn" ] && [ -n "$_cur" ]; then
        printf '%s\n' "$_cur" | asn_classify_ips
        _cur_asn="$(asn_of_ip "$_cur")"
    fi
    printf '%s\n' "$_ips" | grep -vE '^[[:space:]]*#|^[[:space:]]*$' > "$_cand"
    # 上一会话（或中断残留）有数据的结果文件先挪到 .prev：本轮若一个 IP 都没通过，
    # 退出时恢复它，避免「第 1 轮全部失败」把上一会话刚写回的最优 IP 清成空表
    if sed -n '2,$p' "$_rfile" 2>/dev/null | grep -v '^#' | grep -q .; then
        mv -f "$_rfile" "${_rfile}.prev"
    fi
    # 无中断残留时，用上一次合并结果（result.csv）中该节点的行初始化 .prev：
    # 每次成功合并都会删除 result.csv.tmp.*，下会话本来无残留可挪；
    # 有了这份 .prev，本会话一个 IP 都没通过时（如节点链路故障）能沿用上一次结果
    if [ ! -f "${_rfile}.prev" ] && [ -f "$IP_FILE" ]; then
        local _pname="${_Wn//,/ }"
        # 从 result.csv 取该节点的旧结果时：① 补上表头（旧实现直接搬数据行，
        # first_result_ip 会把它当表头跳过，丢掉该节点最优 IP）；② 去掉末列节点名，
        # 保持 worker 结果文件 7 列格式（合并段会统一次追加节点名）。
        {
            echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码"
            sed -n '2,$p' "$IP_FILE" 2>/dev/null | grep -av '^#' | \
                awk -F, -v n="$_pname" -v id="$_W" \
                    'NF>=8 && $1!="" && ((NF>=9 && $9!="" && $9==id) || ((NF<9 || $9=="") && $8==n)) {print $1","$2","$3","$4","$5","$6","$7}'
        } > "${_rfile}.prev"
        # 只有表头 = 该节点在 result.csv 里没有旧结果
        [ "$(awk 'END{print NR+0}' "${_rfile}.prev")" -gt 1 ] || rm -f "${_rfile}.prev"
    fi
    # 本轮结果从空表开始，只有通过集落盘时才覆盖；残留文件不再被当作本轮结果合并
    echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码" > "$_rfile"
    rm -f "${_rfile}.meta" 2>/dev/null
    while :; do
        # 到点 / 用户停止（.nt_stop 与 .iter_stop 都查）→ 跑完当前判定即退
        [ -f "${RUN_DIR}/.nt_stop" ] && break
        [ -f "${RUN_DIR}/.iter_stop" ] && break
        [ "$(date +%s)" -ge "$_deadline" ] && break
        _pass=$((_pass + 1))
        _list=$(grep -vE '^[[:space:]]*#|^[[:space:]]*$' "$_cand" 2>/dev/null)
        [ -n "$_list" ] && [ "$(printf '%s\n' "$_list" | grep -c .)" -gt 0 ] || break
        local _idx2=0 _total
        _total=$(printf '%s\n' "$_list" | grep -c .)
        _passfile="${_rfile}.pass"
        # 本轮「已探测过」的 IP 清单（通过与否都记）：轮次被停止/到点截断时，用它区分
        # 「本轮测过了」和「本轮还没轮到」，后者沿用上一轮结果（见轮末合并）
        _probedfile="${_rfile}.probed"
        echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码" > "$_passfile"
        : > "$_probedfile"
        printf '%s\n' "$_list" | while read -r _ip; do
            [ -n "$_ip" ] || continue
            log_size_guard
            [ -f "${RUN_DIR}/.nt_stop" ] && { echolog "迭代 [${_Wn}] 第 ${_pass} 轮收到停止信号，跑完当前 IP 即停"; break; }
            [ -f "${RUN_DIR}/.iter_stop" ] && break
            [ "$(date +%s)" -ge "$_deadline" ] && { echolog "迭代 [${_Wn}] 到达时长上限，跑完当前 IP 即停"; break; }
            wait_while_downloading || { echolog "迭代 [${_Wn}] 等待下载时收到停止"; break; }
            core_pause_wait || { echolog "迭代 [${_Wn}] 等待内核时收到停止"; break; }
            _idx2=$((_idx2 + 1))
            echo "$_ip" >> "$_probedfile"
            local _out _keep _sent _recv _loss _avg _skip=""
            if [ "${ASN_SLOT_LIMIT:-0}" -gt 0 ] 2>/dev/null || [ "${SUBNET_FAIL_LIMIT:-0}" -gt 0 ] 2>/dev/null; then
                _skip="$(nt_probe_skip_reason "${_flag}_p${_pass}" "$_ip" "$_cur")"
            fi
            if [ -n "$_skip" ]; then
                echolog "迭代: [${_Wn}] 第 ${_pass} 轮 ${_idx2}/${_total} ($((_idx2*100/_total))%) - ${_ip} [跳过: ${_skip}]"
                continue
            fi
            _out=$(nt_probe_one_ip "$_W" "$_ip" "$_purl" "$_tmo" "$_probes" "$_port" "${_flag}_p${_pass}" "$_tcap" "$_cur" "$_cur_asn")
            _keep=${_out%% *}; _out=${_out#* }
            _sent=${_out%% *}; _out=${_out#* }
            _recv=${_out%% *}; _out=${_out#* }
            _loss=${_out%% *}; _avg=${_out#* }
            nt_probe_note_result "${_flag}_p${_pass}" "$_ip" "$_keep"
            [ "$_keep" = "1" ] && {
                echo "${_ip},${_sent},${_recv},${_loss},${_avg},0.00," >> "$_passfile"
                : > "${_rfile}.fresh"
            }
            local _st
            _st=$([ "$_keep" = "1" ] && echo "保留" || echo "丢弃")
            echolog "迭代: [${_Wn}] 第 ${_pass} 轮 ${_idx2}/${_total} ($((_idx2*100/_total))%) - ${_ip} 延迟 ${_avg}ms 丢包 ${_loss} [${_st}]"
        done
        # 本轮通过集原子落盘：有数据才覆盖结果文件并收缩候选；全挂则保留上一轮结果并退出。
        # 本轮若被停止/到点截断（只测了部分候选），未测到的 IP 沿用上一轮结果 —— 否则
        # 「拿只测了一半的 IP 排序」会把上一轮里更优、但本轮还没轮到的 IP 直接丢掉，
        # 节点最优 IP 也就漏了（历史现象：停止后某节点最终结果只剩本轮测过的那一小撮）。
        if [ "$(grep -c . "$_passfile" 2>/dev/null)" -gt 1 ]; then
            local _probed _passed _carried=0 _truncated=0
            _passed=$(( $(grep -c . "$_passfile" 2>/dev/null) - 1 ))
            sort_result "$_passfile" latency
            _probed=$(grep -c . "$_probedfile" 2>/dev/null)
            [ "$_probed" -lt "$_total" ] && _truncated=1
            if [ "$_truncated" = "1" ]; then
                # 上一轮结果里「本轮没探测过」的行原样带入（探测过但没通过的不带）
                awk -F, 'NR==FNR { p[$1]=1; next } FNR>1 && $1!="" && $1 !~ /^#/ && !($1 in p) { print }' \
                    "$_probedfile" "$_rfile" > "${_passfile}.carry" 2>/dev/null
                if [ -s "${_passfile}.carry" ]; then
                    _carried=$(grep -c . "${_passfile}.carry" 2>/dev/null)
                    # 沿用行来自上一轮结果文件，已去掉表头，故直接整体并入（不再 sed 1d）
                    {
                        sed -n '1p' "$_passfile"
                        sed '1d' "$_passfile"
                        cat "${_passfile}.carry"
                    } > "${_passfile}.union" 2>/dev/null
                    sort_result "${_passfile}.union" latency
                    mv -f "${_passfile}.union" "$_passfile"
                    echolog "迭代 [${_Wn}] 第 ${_pass} 轮未测完（${_probed}/${_total}），未测到的 ${_carried} 个 IP 沿用上一轮结果"
                fi
                rm -f "${_passfile}.carry"
            fi
            mv -f "$_passfile" "$_rfile"
            # 下一轮候选 = 本轮结果按延迟升序（含沿用的行）→ 每轮都从最优 IP 开始测
            sed -n '2,$p' "$_rfile" 2>/dev/null | grep -v '^#' | awk -F, 'NF>=7 && $1!="" {print $1}' > "${_cand}.new"
            mv -f "${_cand}.new" "$_cand"
            _lastpass=$_pass
            _kept=$(wc -l < "$_cand" | tr -d ' ')
            echolog "迭代 [${_Wn}] 第 ${_pass} 轮完成，通过 ${_passed}/${_total}，下一轮候选 ${_kept} 个"
            # 收敛终止：剩余 ≤ ITERATE_KEEP_MAX 个时不再复测，保存当前结果提前结束。
            # 阈值来自独立的 iterate_converge_count，不随 download_test_count 变化。
            # 仅整轮测完时才判断 —— 被停止/到点截断的轮次候选数偏小，不代表收敛
            if [ "$_truncated" = "0" ] && [ "$_kept" -le "$ITERATE_KEEP_MAX" ]; then
                echolog "迭代 [${_Wn}] 候选收敛至 ${_kept} 个（阈值 ${ITERATE_KEEP_MAX}），保存结果，该节点提前结束"
                break
            fi
        else
            rm -f "$_passfile"
            echolog_warn "迭代 [${_Wn}] 第 ${_pass} 轮全部失败，保留第 $((_pass - 1)) 轮结果，该节点提前结束"
            break
        fi
        [ "$(wc -l < "$_cand" | tr -d ' ')" -eq 0 ] && break
    done
    # 本会话拿到过通过集 → 上一会话残留已无意义；一个都没通过 → 恢复上一会话结果，
    # 使合并段沿用其最优 IP 写回（幂等），而不是报「结果为空，保留原 address」
    if [ "${_lastpass:-0}" -ge 1 ]; then
        rm -f "${_rfile}.prev" 2>/dev/null
    elif [ -f "${_rfile}.prev" ]; then
        mv -f "${_rfile}.prev" "$_rfile"
        echolog_warn "迭代 [${_Wn}] 本会话无通过 IP，沿用上一会话结果"
    fi
    # 迭代收敛后的下载实测：多 worker 并行时本 worker 提前做（commit 锁串行），
    # 不等其它节点到点；单节点/复测仍由主进程统一做。
    # 结束摘要：轮次号落盘（最终轮完整测速结果由合并段统一打出，保证收尾日志逐节点齐全；
    # 不在 worker 退出点打印——提前收敛的节点其结果会被淹没在收尾段之前的进度行里）
    [ "${_lastpass:-0}" -ge 1 ] && echo "${_lastpass}" > "${_rfile}.meta"
    # 完成标记（到点/停止后写，主进程 wait 收尸后合并）
    if [ -n "$(first_result_ip "$_rfile")" ]; then
        : > "${_rfile}.done"
    else
        : > "${_rfile}.end"
    fi
    nt_worker_download "$_W" "$_rfile" "$_port" "${NODE_TEST_FLAG_BASE}_${_idx}_dl"
}

node_speed_test() {
    # 测速与 PassWall 运行时脱钩：只读取 /etc/config/passwall 里的节点链接/类型/
    # address（节点来源），探测和下载全部走独立内核；PassWall 只在写回最优 IP 时使用。
    [ -f /etc/config/passwall ] || { echolog_error "缺少 /etc/config/passwall，无法读取节点配置"; return 1; }

    mkdir -p "$RESULT_DIR"
    # 默认由主进程统一下载；多 worker 并行分支会置 1，让每个 worker 跑完就提前下载。
    NT_WORKER_DL=0

    # 公共参数
    local probe_url="${node_test_url:-https://www.google.com/generate_204}"
    local timeout="${node_test_timeout:-5}"
    case "$timeout" in ''|*[!0-9]*) timeout=5 ;; esac
    local probes="${node_test_probes:-3}"
    case "$probes" in ''|*[!0-9]*) probes=3 ;; esac
    [ "$probes" -ge 1 ] 2>/dev/null || probes=3
    [ "$probes" -le 5 ] 2>/dev/null || probes=5
    local threads="${node_test_threads:-5}"
    case "$threads" in ''|*[!0-9]*) threads=5 ;; esac
    [ "$threads" -ge 0 ] 2>/dev/null || threads=5

    # ── 下载实测（第二阶段）：延迟初筛后，等所有 worker 停止探测，再由主进程按 worker
    # 顺序逐 IP 串行实测：对每个 worker 延迟最优的 N 个 IP 走同一节点链路真实下载固定
    # 大小文件，按实测吞吐（MB/s）重排并选最优。开关缺省为开（老配置
    # 未写入该项时也启用），显式写 0/off 才关闭。
    DL_TEST_ENABLED=1
    case "${download_test_enabled:-1}" in
        0|no|false|off|OFF|False|No) DL_TEST_ENABLED=0 ;;
    esac
    DL_TEST_COUNT="${download_test_count:-5}"
    case "$DL_TEST_COUNT" in ''|*[!0-9]*) DL_TEST_COUNT=5 ;; esac
    [ "$DL_TEST_COUNT" -ge 1 ] 2>/dev/null || DL_TEST_COUNT=5
    # 每个候选要真实下载一个固定大小的文件（默认 999999 字节，硬上限 999999），
    # 候选越多越费流量/时间；下载候选数硬上限 10 个。
    [ "$DL_TEST_COUNT" -le 10 ] 2>/dev/null || DL_TEST_COUNT=10
    # 快速复测（监测失败后的第一遍）：延迟探测凑够 DL_TEST_COUNT 个通过候选
    # 就停止，马上进入下载筛选；0 = 不限制（普通复测）。
    QUICK_STOP_AFTER=0
    [ "${QUICK_RETEST:-0}" = "1" ] && QUICK_STOP_AFTER=$DL_TEST_COUNT
    # 下载源固定为 Cloudflare 测速端点，不再允许自定义链接。Cloudflare 对
    # bytes>=10000000 的请求有未公开限流（HTTP 429，Retry-After 可达 1 小时），
    # 所以大小硬限制在 999999 字节；旧配置的 download_test_url 只用来迁移大小。
    DL_TEST_SIZE="${download_test_size:-}"
    case "$DL_TEST_SIZE" in ''|*[!0-9]*) DL_TEST_SIZE="" ;; esac
    if [ -z "$DL_TEST_SIZE" ]; then
        DL_TEST_SIZE=$(printf '%s' "${download_test_url:-}" | sed -n 's/.*[?&]bytes=\([0-9][0-9]*\).*/\1/p')
    fi
    case "$DL_TEST_SIZE" in ''|*[!0-9]*) DL_TEST_SIZE=999999 ;; esac
    [ "$DL_TEST_SIZE" -ge 16384 ] 2>/dev/null || DL_TEST_SIZE=16384
    [ "$DL_TEST_SIZE" -le 999999 ] 2>/dev/null || DL_TEST_SIZE=999999
    case "${download_test_url:-}" in
        ''|https://speed.cloudflare.com/__down*)
            DL_TEST_URL="https://speed.cloudflare.com/__down?bytes=${DL_TEST_SIZE}" ;;
        *) DL_TEST_URL="${download_test_url}" ;;
    esac
    DL_TEST_TIME="${download_test_time:-10}"
    case "$DL_TEST_TIME" in ''|*[!0-9]*) DL_TEST_TIME=10 ;; esac
    [ "$DL_TEST_TIME" -ge 1 ] 2>/dev/null || DL_TEST_TIME=10
    [ "$DL_TEST_TIME" -le 60 ] 2>/dev/null || DL_TEST_TIME=60
    # 跳过阈值（MB/s）：正常测试与复测都会先对当前最优 IP 做一次下载实测，
    # 超过阈值就不再全量测试/复测（沿用当前结果）；0 = 关闭（总是完整测试）。
    # 默认 10 MB/s。
    RETEST_THRESHOLD=$(awk -v v="${retest_threshold:-10}" 'BEGIN{
        if (v=="" || v+0 != v) v=10; if (v<0) v=0; if (v>100000) v=100000; print v }' 2>/dev/null)
    [ -n "$RETEST_THRESHOLD" ] || RETEST_THRESHOLD=10
    echolog "跳过阈值：${RETEST_THRESHOLD} MB/s（0=关闭；正常测试/复测先测当前最优 IP，超过阈值即沿用上次结果）"
    # 下载实测不在各 worker 内执行：等所有 worker 停止探测后，由主进程按 worker 顺序
    # 逐 IP 串行实测（nt_download_stage），避免下载与仍在探测的 worker 争抢 WAN 带宽。

    # 每机房延迟通过名额：每个机房（ASN）最多保留 N 个通过延迟筛选的 IP 进入下载
    # 实测，收满后跳过该机房剩余候选（当前最优 IP 与每机房首个成功 IP 例外仍生效，
    # 也占用名额）；0 = 不限制（旧行为）。同网段连续失败淘汰：同一 /24 网段连续
    # N 个 IP 延迟不过就跳过该网段剩余候选；0 = 关闭。
    ASN_SLOT_LIMIT="${asn_slot_count:-3}"
    case "$ASN_SLOT_LIMIT" in ''|*[!0-9]*) ASN_SLOT_LIMIT=3 ;; esac
    [ "$ASN_SLOT_LIMIT" -le 10 ] 2>/dev/null || ASN_SLOT_LIMIT=10
    SUBNET_FAIL_LIMIT="${subnet_fail_limit:-5}"
    case "$SUBNET_FAIL_LIMIT" in ''|*[!0-9]*) SUBNET_FAIL_LIMIT=5 ;; esac
    [ "$SUBNET_FAIL_LIMIT" -le 50 ] 2>/dev/null || SUBNET_FAIL_LIMIT=50
    echolog "机房名额：每机房最多 ${ASN_SLOT_LIMIT} 个通过延迟的 IP（0=不限）；同网段连续失败淘汰阈值：${SUBNET_FAIL_LIMIT}（0=关闭，仅 IPv4 /24）"

    # 迭代收敛阈值：独立参数（iterate_converge_count），与下载实测候选数无关。
    # 候选收敛到 ≤ N 个即保存结果、该节点提前结束；下载实测仍按 download_test_count
    # 对延迟最优的那批 IP 单独执行，两者互不覆盖。
    ITERATE_KEEP_MAX="${iterate_converge_count:-5}"
    case "$ITERATE_KEEP_MAX" in ''|*[!0-9]*) ITERATE_KEEP_MAX=5 ;; esac
    [ "$ITERATE_KEEP_MAX" -ge 1 ] 2>/dev/null || ITERATE_KEEP_MAX=1
    [ "$ITERATE_KEEP_MAX" -le 3000 ] 2>/dev/null || ITERATE_KEEP_MAX=3000
    [ "${ITERATE_MODE:-0}" = "1" ] && echolog "迭代收敛阈值：候选 ≤ ${ITERATE_KEEP_MAX} 个即提前结束（与下载实测候选数 ${DL_TEST_COUNT} 相互独立）"

    # ── 候选 IP 来源 ──
    local count="${node_test_count:-30}"
    case "$count" in ''|*[!0-9]*) count=30 ;; esac
    [ "$count" -gt 0 ] || count=30

    local ip_source_mode="file"
    local selected_ip_file=""
    if [ "${RETEST_FROM_RESULT:-0}" = "1" ]; then
        # 复测模式：候选来自当前 result.csv + 各节点当前 address + DDNS 域名解析。
        # 某个 worker 去重后只剩 0/1 个候选时无法择优，一旦这个 IP 失效就会一直
        # 复测失败；这类 worker 退回普通测速来源（在线源会重新下载列表），其余
        # worker 仍按复测的少量候选跑。
        read_node_ip_map
        # 跳过阈值：先测当前最优 IP，超过阈值的节点本次不再复测（沿用上次结果）；
        # 全部跳过时直接结束本次任务，不写回、不改结果。
        NODE_TEST_FLAG_BASE="node_test_$$"
        alloc_probe_port_block
        if nt_retest_threshold_gate; then
            release_probe_port_block
            return 0
        fi
        build_retest_ip_lists "$count"
        # 复测候选很少，同步补全 ASN（约 1s），这样当前 IP 同机房的候选在探测时就能识别。
        asn_classify_files "$RUN_DIR"/retest_ips_*.txt
        local _sparse="" _seen="" _w _rf _rn _before _src _N _n _e _any
        for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-} ${node_test_node:-}; do
            [ -n "$_w" ] || continue
            node_selected "$_w" || continue
            case " $_seen " in *" $_w "*) continue ;; esac
            _seen="$_seen $_w"
            _rf="${RUN_DIR}/retest_ips_${_w}.txt"
            _rn=0
            [ -f "$_rf" ] && _rn=$(grep -cvE '^[[:space:]]*#|^[[:space:]]*$' "$_rf")
            [ "$_rn" -ge 2 ] || _sparse="$_sparse $_w"
        done
        _sparse="${_sparse# }"

        if [ -n "$_sparse" ]; then
            echolog_warn "复测候选不足 2 个的 worker: ${_sparse}；改为普通测速并重新拉取列表 IP"
            _sparse_labels=""
            for _w in $_sparse; do
                _sparse_labels="${_sparse_labels}${_sparse_labels:+、}$(node_label "$_w")"
            done
            _tasklog_write event candidate_refresh info "" "" "" "" "" \
                "复测候选不足 2 个（${_sparse_labels}），清空后改为普通测速重新拉取列表"
            if [ "${ip_source:-}" = "online" ]; then
                migrate_ip_online_regions
                fetch_online_raw || return 1
                compute_default_ip_list
                for _n in ${IP_LIST_NUMS:-1 2 3 4 5}; do
                    eval "_e=\${list${_n}_enabled:-0}"
                    [ "$_e" = "1" ] && build_ip_list_file "$_n"
                done
                for _w in $_sparse; do
                    _N=$(resolve_node_list "$_w")
                    if [ -n "$_N" ]; then
                        _src="${RUN_DIR}/ip_list_${_N#list}.txt"
                    else
                        _src="${ONLINE_RAW:-}"
                    fi
                    [ -n "$_src" ] && [ -f "$_src" ] || continue
                    _rf="${RUN_DIR}/retest_ips_${_w}.txt"
                    _before=$(grep -cvE '^[[:space:]]*#|^[[:space:]]*$' "$_rf" 2>/dev/null)
                    case "$_before" in ''|*[!0-9]*) _before=0 ;; esac
                    grep -vE '^[[:space:]]*#|^[[:space:]]*$' "$_src" | head -n "$count" > "$_rf"
                    echolog_warn "worker [$_w] 复测只有 ${_before} 个候选，已改用普通测速候选（$(grep -cvE '^[[:space:]]*#|^[[:space:]]*$' "$_rf") 个）"
                done
            else
                selected_ip_file="$(select_ip_file)"
                [ -f "$selected_ip_file" ] || { echolog_error "候选 IP 列表文件不存在: $selected_ip_file"; return 1; }
                for _w in $_sparse; do
                    _rf="${RUN_DIR}/retest_ips_${_w}.txt"
                    _before=$(grep -cvE '^[[:space:]]*#|^[[:space:]]*$' "$_rf" 2>/dev/null)
                    case "$_before" in ''|*[!0-9]*) _before=0 ;; esac
                    grep -vE '^[[:space:]]*#|^[[:space:]]*$' "$selected_ip_file" | head -n "$count" > "$_rf"
                    echolog_warn "worker [$_w] 复测只有 ${_before} 个候选，已改用普通测速候选（$(grep -cvE '^[[:space:]]*#|^[[:space:]]*$' "$_rf") 个）"
                done
            fi
            # sparse 回退把候选换成了完整列表：后台补全 ASN，不阻塞探测。
            asn_classify_files "$RUN_DIR"/retest_ips_*.txt >>"$LOG_FILE" 2>&1 &
        fi

        # 兜底：至少一个 worker 有候选，否则中止（与旧行为一致）。
        _any=0
        for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-} ${node_test_node:-}; do
            [ -n "$_w" ] || continue
            node_selected "$_w" || continue
            [ -s "${RUN_DIR}/retest_ips_${_w}.txt" ] && { _any=1; break; }
        done
        [ "$_any" = "1" ] || { echolog_error "复测模式：没有可复测的候选 IP（result.csv 为空、节点 address 不是 IP 且 DDNS 域名无可解析记录），中止"; return 1; }
        echolog "复测模式：候选来自现有 result.csv / 各节点当前 address / DDNS 域名解析，每节点最多 ${count} 个"
        ip_source_mode="retest"
    elif [ "${ip_source:-}" = "online" ]; then
        # online CM 源：一次下载原始列表，按各 ip_list 的 regions 分别过滤成 ip_list_<N>.txt
        migrate_ip_online_regions
        fetch_online_raw || return 1
        compute_default_ip_list
        local _n _e
        for _n in ${IP_LIST_NUMS:-1 2 3 4 5}; do
            eval "_e=\${list${_n}_enabled:-0}"
            [ "$_e" = "1" ] && build_ip_list_file "$_n"
        done
        # 后台补全候选 IP 的 ASN/机房；探测结束时通常已就绪，下载阶段用于同机房保护。
        asn_classify_files "$RUN_DIR"/ip_list_*.txt >>"$LOG_FILE" 2>&1 &
        ip_source_mode="online"
    else
        selected_ip_file="$(select_ip_file)"
        [ -f "$selected_ip_file" ] || { echolog_error "候选 IP 列表文件不存在: $selected_ip_file"; return 1; }
        asn_classify_files "$selected_ip_file" >>"$LOG_FILE" 2>&1 &
        ip_source_mode="file"
    fi

    # 读取 node_ip 段（统一表：每行=待测节点+其 CM 列表）→ NODE_IP_WORKERS + node→ip_list 映射。
    # 所有模式都要读（worker 来源是 node_ip）；仅在线模式才用 per-node 列表过滤。
    read_node_ip_map

    # 取某 worker 的候选 IP（grep 去注释空行 + head -n count）。无 echolog、可在 $(..) 内用。
    # 迭代模式下这只是该 worker 的「初始候选」——worker 内部的收敛循环自己维护缩小后的列表。
    get_worker_ips(){
        local nodeid="$1" src_file=""
        if [ "$ip_source_mode" = "retest" ]; then
            src_file="${RUN_DIR}/retest_ips_${nodeid}.txt"
        elif [ "$ip_source_mode" = "online" ]; then
            local N
            N=$(resolve_node_list "$nodeid")
            if [ -n "$N" ]; then
                src_file="${RUN_DIR}/ip_list_${N#list}.txt"
            else
                src_file="${ONLINE_RAW:-}"   # 无启用列表 → 全量 :443 原始
            fi
        else
            src_file="$selected_ip_file"
        fi
        [ -n "$src_file" ] && [ -f "$src_file" ] || return 1
        grep -vE '^[[:space:]]*#|^[[:space:]]*$' "$src_file" | head -n "$count"
    }

    NODE_TEST_FLAG_BASE="node_test_$$"
    # 每个任务独占一段探测端口，避免并发复测/测速都抢 18000。
    alloc_probe_port_block
    # 正常测试复用复测阈值闸门：先测每个节点当前最优 IP，超过阈值的节点本次
    # 不再全量测速（沿用上次结果）；全部跳过时直接结束，不写回、不改结果。
    # 复测分支在上面已经调用过同一闸门（它需要先读 node_ip 映射），这里只补
    # 正常测试；第三轮刷新候选必须完整重测，不做阈值预测。
    if [ "${RETEST_FROM_RESULT:-0}" != "1" ] && [ "${REFRESH_CANDIDATES:-0}" != "1" ]; then
        if nt_retest_threshold_gate; then
            release_probe_port_block
            return 0
        fi
    fi
    NODE_TEST_DONE=0
    NODE_TEST_CLEANED=0
    NODE_TESTED_WORKERS=""
    trap node_test_cleanup EXIT INT TERM

    # ── 检测 worker：第三方设置「Passwall worker nodes & per-node IP list」表里选的节点 ──
    # 主源 = node_ip 段的 node 字段；兼容旧配置里的 passwall_services 多选。
    local workers_raw=""
    if [ "x${passwall_enabled:-0}" = "x1" ]; then
        local _w _seen=""
        for _w in ${NODE_IP_WORKERS:-} ${passwall_services:-}; do
            [ -n "$_w" ] || continue
            node_selected "$_w" || continue
            case " $_seen " in *" $_w "*) ;; *) _seen="$_seen $_w"; workers_raw="$workers_raw $_w"; ;; esac
        done
    fi

    if [ -n "$workers_raw" ]; then
        # ── 多节点并行路径 ──
        # 校验每个 worker，建 idx→node→origaddr 映射文件
        NT_ORIG_FILE="$(mktemp "${RUN_DIR}/node_test_orig.XXXXXX")" || { echolog_error "创建 worker 映射文件失败"; return 1; }
        # uci staging（/tmp/.uci/passwall）是跨进程共享的，并发任务必须共用一把锁。
        NT_LOCKDIR="$RESULT_DIR/.uci.lock"
        local valid_workers="" widx=0
        for _w in $workers_raw; do
            local wt wa
            wt=$(uci -q get "passwall.${_w}.type" | tr 'A-Z' 'a-z')
            [ -n "$wt" ] || { echolog_warn "worker 节点 $_w 不存在或无 type，跳过"; continue; }
            if [ "$wt" = "socks" ]; then
                echolog_warn "worker 节点 $_w 是 SOCKS 类型，跳过（其 address 即 SOCKS 服务器，替换为 CF IP 会失效）"
                continue
            fi
            wa=$(uci -q get "passwall.${_w}.address")
            [ -n "$wa" ] || { echolog_warn "worker 节点 $_w 未配置 address，跳过"; continue; }
            widx=$((widx + 1))
            printf '%s\t%s\t%s\n' "$widx" "$_w" "$wa" >> "$NT_ORIG_FILE"
            valid_workers="$valid_workers $_w"
        done
        if [ -z "$valid_workers" ]; then
            echolog_warn "第三方设置里的 passwall 节点均不可用，回退单节点串行"
            rm -f "$NT_ORIG_FILE"; NT_ORIG_FILE=""
        else
            echolog "开始走节点测速（多节点并行: ${widx} 个 worker, 每IP探测 ${probes} 次, 超时 ${timeout}s, 并发上限 ${threads}）"
            if [ "$DL_TEST_ENABLED" = "1" ]; then
                echolog "下载实测已启用：所有 worker 完成一轮延迟测试后，逐节点串行实测每个 worker 延迟最优的 ${DL_TEST_COUNT} 个 IP（${DL_TEST_URL}，单 IP 上限 ${DL_TEST_TIME}s），按实测吞吐选最优"
            fi
            echolog "提示：测速期间不改写 passwall address、不切换全局节点；测完只把各 worker 的最优 IP 写回一次"
            # 记录实测过的 worker 集合，供 ip_replace/passwall_best_ip 跳过（保留各节点自己的最优 IP）
            NODE_TESTED_WORKERS="$valid_workers"
            # 测速与 PassWall 脱钩：全部走独立内核，不写节点 address、不切全局节点。
            # 并发上限 + 首个有效结果即停：维持 threads 个并发，轮询各 worker 完成标记；
            # 任一 worker 跑完全部候选 IP 且保留≥1 个有效 IP（写 .done）时，立即终止其余
            # worker，跳到合并阶段按已有（含被杀 worker 的部分）结果排序。无有效结果的
            # worker 完成（写 .end）仅释放并发槽，不触发停止。
            NT_RUNNING=""
            rm -f "${RUN_DIR}/.nt_stop" 2>/dev/null
            local launched=0 _stop=0 _rfile _t _port _wips _wtot
            if [ "${ITERATE_MODE:-0}" = "1" ]; then
                # ── 限时迭代：每个待测节点一个独立收敛循环 ──
                # 无全局轮次、无「首个有效结果即停」；各 worker 内部自维护缩小候选列表，
                # 循环到 NT_ITER_DEADLINE（或停止标志）为止。并发上限不适用，全部同时运行。
                # 结果只在最后合并一次写回（中途不写 result.csv、不动 passwall 结果）。
                echolog "迭代模式：${widx} 个待测节点各跑独立收敛循环至时限，全部同时运行（并发上限不适用）"
                # 每个 worker 收敛/到点后立即做自己的下载实测，不等其它 worker。
                NT_WORKER_DL=1
                for _w in $valid_workers; do
                    launched=$((launched + 1))
                    _rfile="${RUN_DIR}/result.csv.tmp.$_w"
                    rm -f "${_rfile}.done" "${_rfile}.end" "${_rfile}.pass" "${_rfile}.probed" 2>/dev/null
                    # 端口按任务领取的端口段分配：PROBE_PORT_TASK + idx - 1（每 worker 固定端口，复用于其所有 IP；避开临时端口段）
                    _port=$((PROBE_PORT_TASK + launched - 1))
                    _wips=$(get_worker_ips "$_w") || { echolog_warn "worker 节点 $_w 候选 IP 不可用，跳过"; continue; }
                    [ "$(echo "$_wips" | grep -c .)" -gt 0 ] || { echolog_warn "worker 节点 $_w 候选 IP 为空，跳过"; continue; }
                    node_iterate_worker "$launched" "$_w" "$_rfile" "$_wips" "$probe_url" "$timeout" "$probes" "$_port" "${NODE_TEST_FLAG_BASE}_$launched" "$NT_ITER_DEADLINE" \
                        "$(node_latency_max "$_w")" &
                    printf '%s\n' "$!" > "${RUN_DIR}/worker_pid_${_w}" 2>/dev/null
                    NT_RUNNING="${NT_RUNNING:+$NT_RUNNING }$!:${_w}"
                done
                # 各 worker 到点/停止后自行退出，wait 收尸，随后按各自最终通过集合并（仅一次）
                wait
            else
                # ── 普通模式：并发上限 + 首个有效结果即停 ──
                echolog "提示：首个 worker 测出有效结果即终止其余，按已有结果排序"
                # 每个 worker 跑完自己的候选就立即下载，不等其它 worker。
                NT_WORKER_DL=1
                [ "$threads" -ge 1 ] 2>/dev/null || threads=$widx
                for _w in $valid_workers; do
                    [ "$_stop" = "1" ] && break
                    # 达到并发上限：轮询回收已完成 worker 释放空位，或首个有效结果触发停止
                    while [ "$(echo $NT_RUNNING | wc -w)" -ge "$threads" ] && [ "$_stop" != "1" ]; do
                        if nt_scan_running; then _stop=1; break; fi
                        [ "$(echo $NT_RUNNING | wc -w)" -ge "$threads" ] && sleep 1
                    done
                    [ "$_stop" = "1" ] && break
                    launched=$((launched + 1))
                    _rfile="${RUN_DIR}/result.csv.tmp.$_w"
                    rm -f "${_rfile}.done" "${_rfile}.end" "${_rfile}.probed" 2>/dev/null
                    # 端口按任务领取的端口段分配：PROBE_PORT_TASK + idx - 1（每 worker 固定端口，复用于其所有 IP；避开临时端口段）
                    _port=$((PROBE_PORT_TASK + launched - 1))
                    # 按 worker 取其对应 CM IP 列表（在线模式 per-worker；非在线模式共享 selected_ip_file）
                    _wips=$(get_worker_ips "$_w") || { echolog_warn "worker 节点 $_w 候选 IP 不可用，跳过"; continue; }
                    _wtot=$(echo "$_wips" | grep -c .)
                    [ "$_wtot" -gt 0 ] || { echolog_warn "worker 节点 $_w 候选 IP 为空，跳过"; continue; }
                    [ "$_wtot" -lt "$count" ] && echolog_warn "worker 节点 $_w 候选 IP $_wtot < $count（其 CM 列表偏小）"
                    node_test_worker "$launched" "$_w" "" "$_rfile" "$_wips" "$probe_url" "$timeout" "$probes" "$_port" "${NODE_TEST_FLAG_BASE}_$launched" \
                        "$(node_latency_max "$_w")" &
                    printf '%s\n' "$!" > "${RUN_DIR}/worker_pid_${_w}" 2>/dev/null
                    NT_RUNNING="${NT_RUNNING:+$NT_RUNNING }$!:${_w}"
                done
                # 排空仍运行的 worker（无提前停止时正常完成路径）
                while [ -n "$NT_RUNNING" ] && [ "$_stop" != "1" ]; do
                    if nt_scan_running; then _stop=1; break; fi
                    [ -n "$NT_RUNNING" ] && [ "$_stop" != "1" ] && sleep 1
                done
                # 提前停止：写停止标志，其余 worker 跑完当前 IP 自行 break 退出，wait 收尸（不 kill）。
                # 无论用户手动停止还是「首个 worker 完成」的自动提前停止，停止后都不再开启新的
                # 延迟探测；已通过的 IP 由随后的下载阶段逐节点串行完成实测。
                if [ "$_stop" = "1" ]; then
                    if [ -f "${RUN_DIR}/.user_stop" ]; then
                        echolog "用户已停止一轮测速，停止探测后仍会完成各节点已通过 IP 的下载实测"
                    else
                        echolog "首个有效结果 worker 完成，其余 worker 跑完当前 IP 即停，随后串行完成各节点下载实测"
                    fi
                    : > "${RUN_DIR}/.nt_stop"
                    wait  # 各 worker 自行 break → 写 .done/.end → 正常退出，wait 收尸
                fi
            fi
            # worker 的提前下载若被强杀，会留下 owner=本任务 $$ 的锁；此时 worker 都已退出，
            # 清掉它，避免主进程收尾在 commit 锁上白等。
            [ "$(cat "${COMMIT_LOCK_DIR}/pid" 2>/dev/null)" = "$$" ] && \
                rm -rf "${COMMIT_LOCK_DIR}" 2>/dev/null
            NT_RUNNING=""
            # 注意：这里不能删 result.csv.tmp.*.meta——合并段还要读它打逐节点最终结果；
            # .meta 由合并循环逐个删除（随 mwfile），中断残留由 node_test_cleanup 兜底。
            # .fresh 也不能删：合并段靠它判断本次是否真的产出了新结果，删了会让
            # 所有任务都被误判为「沿用旧结果」。它由 node_test_cleanup 在收尾时清理。
            rm -f "${RUN_DIR}"/result.csv.tmp.*.done "${RUN_DIR}"/result.csv.tmp.*.end "${RUN_DIR}"/result.csv.tmp.*.pass "${RUN_DIR}"/result.csv.tmp.*.probed "${RUN_DIR}/.nt_stop" 2>/dev/null
            # 所有 worker 已停止探测 → 进入下载实测阶段（主进程串行，逐 worker 逐 IP）。
            # 必须放在合并/写回之前：下载结果决定各节点写回哪个最优 IP。
            # 下载会互相抢带宽，跨任务也全局串行：后到者在 commit 锁上排队（A 方案）。
            # 排队期间也算「提交阶段」，停止按钮不会强杀，等它完成自己的下载。
            : > "${RUN_DIR}/.nt_committing" 2>/dev/null
            if ! commit_lock_acquire; then
                echolog_warn "未拿到下载锁，本次放弃（保留上一次结果）"
                rm -f "${RUN_DIR}/.nt_stop" 2>/dev/null
                trap node_test_cleanup EXIT INT TERM
                node_test_cleanup; trap - EXIT INT TERM
                return 1
            fi
            nt_download_stage "$NT_ORIG_FILE"
            # ── 提交阶段开始：不可中断 ──
            # 从这里到写回完成是本次运行的「提交点」：此刻若被 SIGINT 打断，EXIT/INT trap 会走
            # 打断提交阶段的原子写回（历史事故：用户点停止 → 20s 后强杀，
            # 正好落在写回段中间）。故屏蔽 INT/TERM，让收尾跑完再退；SIGKILL 屏蔽不掉，但写回
            # 已改成原子替换，被 kill -9 也只会留下测前配置或完整结果。
            # .nt_committing 让 rpcd 的停止逻辑知道「正在提交，别强杀」，与「停止=等到写完」一致。
            trap '' INT TERM
            : > "${RUN_DIR}/.nt_committing"
            # 各 worker 写回各自最优（串行，单进程无锁）
            local merged reapply
            merged="$(mktemp "${RUN_DIR}/result.csv.merged.XXXXXX")"
            reapply="$(mktemp "${RUN_DIR}/node_test_reapply.XXXXXX")"
            echo "IP 地址,已发送,已接收,丢包率,平均延迟,下载速度(MB/s),地区码,节点,节点ID" > "$merged"
            local mi mw morig mwfile mwbest _fresh _any_fresh=0
            while read -r mi mw morig; do
                [ -n "$mw" ] || continue
                mwfile="${RUN_DIR}/result.csv.tmp.$mw"
                _fresh=0
                if [ "${DL_TEST_ENABLED:-1}" = "1" ]; then
                    # 下载实测开启时，必须至少一个候选下载成功；延迟通过但下载全挂不算有效。
                    [ -f "${mwfile}.fresh" ] && [ -f "${mwfile}.dlok" ] && { _fresh=1; _any_fresh=1; }
                else
                    [ -f "${mwfile}.fresh" ] && { _fresh=1; _any_fresh=1; }
                fi
                # 被杀 worker 的部分结果文件未经其自身排序；这里补排，使 first_result_ip
                # 取到该 worker 的最优 IP 写回 passwall address。排序键与 worker 内一致：
                # 有下载实测速度时按速度降序，否则（全 0/未测）按延迟升序。对已完成 worker 幂等。
                sort_result "$mwfile"
                mwbest=$(first_result_ip "$mwfile")
                local mwname
                mwname="$(uci -q get "passwall.${mw}.remarks" 2>/dev/null)"; mwname="${mwname:-$mw}"
                if [ -n "$mwbest" ] && [ "$_fresh" = "1" ]; then
                    if nt_node_has_ddns "$mw"; then
                        echolog "走节点测速完成 [${mwname}]，最优 IP ${mwbest}$(asn_suffix "$mwbest") 将写入 DDNS 域名（不回写 passwall 节点）"
                    else
                        printf '%s\t%s\n' "$mw" "$mwbest" >> "$reapply"
                        echolog "走节点测速完成 [${mwname}]，最优 IP ${mwbest}$(asn_suffix "$mwbest") 待写回 passwall 节点"
                    fi
                elif [ -n "$mwbest" ]; then
                    echolog_warn "走节点测速 [${mwname}] 本次未产出新结果，沿用上一次结果（不重写 address）"
                else
                    echolog_warn "走节点测速 [${mwname}] 结果为空，保留原 address"
                fi
                # 迭代模式：收尾段逐节点打出该节点最终轮（最近一次落盘）的完整测速结果——
                # worker 无论提前收敛还是跑到时限退出，此处统一按「节点名一行 + 逐行结果」汇总
                [ "${ITERATE_MODE:-0}" = "1" ] && iterate_log_final_summary "$mwname" "$mwfile"
                # 任务日志明细：本次该节点选中的 IP、写回方式与该 IP 的延迟/速度。
                local _method="writeback" _met _mlat _mspd _mtab _tdname
                nt_node_has_ddns "$mw" && _method="ddns"
                _tdname="$(node_label "$mw")"
                if [ -n "$mwbest" ] && [ "$_fresh" = "1" ]; then
                    _met=$(_tasklog_metrics "$mwfile")
                    _mtab="$(printf '\t')"
                    _mlat="${_met%%"$_mtab"*}"; _mspd="${_met#*"$_mtab"}"
                    _tasklog_detail "$mw" "$_tdname" ok "$mwbest" "$_mlat" "$_mspd" "$_method"
                elif [ -n "$mwbest" ]; then
                    # 本轮没有新候选，结果只是沿用旧行：记为 abnormal（本次未更新）。
                    _tasklog_detail "$mw" "$_tdname" abnormal "$mwbest" 0 0 "-"
                else
                    _tasklog_detail "$mw" "$_tdname" fail "" 0 0 "-"
                fi
                # awk 过滤丢掉被杀 worker kill -9 中途截断的脏行（NF<7），正常 7 列行等价；
                # 末两列追加节点备注名（逗号替换为空格防 CSV 断列）和 passwall section ID。
                # ID 是稳定主键：复测/历史/DDNS 都按它匹配，改 remarks 不会再把节点认丢。
                local _nname="${mwname//,/ }"
                sed '1d' "$mwfile" 2>/dev/null | \
                    awk -F, -v n="$_nname" -v id="$mw" 'NF>=7 && $1!="" {print $0 "," n "," id}' >> "$merged"
                rm -f "$mwfile" "${mwfile}.meta" "${mwfile}.prev" 2>/dev/null
            done < "$NT_ORIG_FILE"
            # 注意：NT_ORIG_FILE 不能在这里删除——nt_apply_best_addresses 还要用它
            # 还原未写回新最优的 worker（DDNS 节点）到测前 address（通常是域名）。
            # 提前 rm 会让 DDNS 节点停在被探测过的候选 IP 上，并误报“未写入 passwall”。
            # 会话结束时 node_test_cleanup 会统一清理。
            # 没有任何节点在本会话产出通过延迟筛选的新候选（全是沿用的旧结果）：
            # 不再写回/发 DDNS（否则会把已经失效的旧 IP 重新发布），并返回失败，
            # 让监测链进入第三轮“刷新候选”的正常测试。
            if [ "$_any_fresh" != "1" ]; then
                if [ "${QUICK_RETEST:-0}" = "1" ]; then
                    echolog_warn "快速复测没有产出可提交的结果，保留原 result.csv 候选名单"
                else
                    echolog_warn "本次没有产出可提交的结果（延迟或下载全部失败），清除本次 worker 的旧结果"
                    clear_result_workers "$NODE_TESTED_WORKERS"
                fi
                rm -f "$merged" "$reapply"
                trap node_test_cleanup EXIT INT TERM
                node_test_cleanup; trap - EXIT INT TERM
                return 1
            fi
            # 合并结果排序供 UI/图表展示（首行供 DNS/host 用）：有下载实测速度时按实测吞吐
            # 降序（下载最快的节点排前面），未测/速度 0 的行按延迟升序排在后面
            sort_result "$merged"
            if [ -z "$(first_result_ip "$merged")" ]; then
                echolog_warn "走节点测速所有 worker 结果均为空，保留上一次结果"
                rm -f "$merged" "$reapply"
                trap node_test_cleanup EXIT INT TERM   # 先复原信号，回滚路径照旧
                node_test_cleanup; trap - EXIT INT TERM
                return 1
            fi
            echo "# Speed test time: $(date +'%Y-%m-%d %H:%M:%S')" >> "$merged"
            # 已在节点完成时提前提交（历史 + DDNS）的节点不再重复写：从收尾文件里剔除。
            _rest_file="$merged"
            if [ -s "${RUN_DIR}/early_committed_ids" ]; then
                _early_ids=" $(tr '\n' ' ' < "${RUN_DIR}/early_committed_ids" 2>/dev/null) "
                awk -F, -v ids="$_early_ids" '
                    /^#/ { print; next }
                    NF>=9 && index(ids, " " $9 " ") > 0 { next }
                    { print }
                ' "$merged" > "${merged}.rest" 2>/dev/null
                _rest_file="${merged}.rest"
            fi
            _rest_rows=$(awk -F, 'NF>=8 && $1!="" && $1!="IP 地址" {c++} END{print c+0}' "$_rest_file" 2>/dev/null)
            case "$_rest_rows" in ''|*[!0-9]*) _rest_rows=0 ;; esac
            # 快速复测的名单只是本轮的临时数组：不写 result.csv / 不追加历史，
            # 测完即随 $merged 删除，原候选名单原封不动留给随后的正常复测。
            if [ "${QUICK_RETEST:-0}" != "1" ] && [ "$_rest_rows" -gt 0 ]; then
                append_persistent_history "$_rest_file"
            fi
            # ── 写回配置 → 重启生效 → 发布结果 ──
            # 顺序固定：先把配置写全（原子替换 + 读回校验），再 restart 让运行时生效，最后才发布
            # result.csv —— 保证「UI 看到新结果」就一定意味着「各节点已拿到自己的最优 IP」。
            # 还原测前快照同时抹掉 passwall 测速中途新增的异常节点段；全局节点键（node/tcp_node）
            # 在快照里就是测前原值，一次 restart 同时让各 worker 最优 IP + 原始全局节点生效。
            echolog "开始写回：各节点最优 IP 写入 passwall 配置（原子替换，此阶段不可中断，请稍候）"
            if nt_apply_best_addresses "$reapply"; then
                # 只有真的写了非 DDNS 节点的 address 才需要 reload；全 DDNS 时不碰 passwall。
                if [ -s "$reapply" ]; then
                    nt_request_passwall_reload
                fi
            else
                echolog_warn "警告：最优 IP 未写入 passwall 配置，收尾按测前配置回滚"
            fi
            # DDNS：配置了 ddns_domain 的节点，最优 IP 写到 Cloudflare DNS；这些节点
            # 已在上面排除出 passwall 写回清单。节点完成时已提前写过的这里跳过；
            # 尚未提交的节点在收尾统一写。DDNS 失败不影响测速结果。
            if [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ]; then
                _early_ddns_ok=$(grep -c '^ok$' "${RUN_DIR}/early_ddns_status" 2>/dev/null || true)
                case "$_early_ddns_ok" in ''|*[!0-9]*) _early_ddns_ok=0 ;; esac
                _early_ddns_fail=$(grep -c '^fail$' "${RUN_DIR}/early_ddns_status" 2>/dev/null || true)
                case "$_early_ddns_fail" in ''|*[!0-9]*) _early_ddns_fail=0 ;; esac
                if [ "$_early_ddns_fail" -gt 0 ]; then
                    TASKLOG_DDNS_STATUS="有节点失败"
                elif [ "$_early_ddns_ok" -gt 0 ]; then
                    TASKLOG_DDNS_STATUS="已写入"
                fi
                if [ "$_rest_rows" -gt 0 ]; then
                    echolog "开始写入 DDNS：按节点最优 IP 更新 Cloudflare DNS"
                    if /usr/bin/cfpick ddns uci-apply --result "$_rest_file" >>"$LOG_FILE" 2>&1; then
                        [ "$_early_ddns_fail" -eq 0 ] && TASKLOG_DDNS_STATUS="已写入"
                    else
                        TASKLOG_DDNS_STATUS="有节点失败"
                        echolog_warn "警告：DDNS 有节点未完成（明细见上，不影响测速结果）"
                    fi
                else
                    echolog "DDNS：参与本次的节点均已在完成时提前更新，无需重复写入"
                fi
            fi
            # 全量任务才滚动历史；局部任务只替换自己 worker 的行，避免把别的 worker 的结果滚进 .1。
            # 只有本次真正覆盖了全部 worker 才滚动历史；被占用的 worker 跳过后
            # 结果是局部的，滚动会把上一次的完整结果挪进 .1。
            [ "$RUN_IS_FULL" = "1" ] && [ "${QUICK_RETEST:-0}" != "1" ] && rotate_result_files
            if [ "${QUICK_RETEST:-0}" = "1" ]; then
                echolog "快速复测：不写入 result.csv，保留原候选名单供随后的正常复测使用"
            elif ! merge_run_result "$merged" "$NODE_TESTED_WORKERS"; then
                echolog_warn "警告：合并 result.csv 失败，保留上一次结果"
            fi
            rm -f "$merged" "${merged}.rest"
            bestip=$(first_result_ip "$IP_FILE")
            rm -f "$reapply" "${RUN_DIR}/.nt_committing" 2>/dev/null
            trap node_test_cleanup EXIT INT TERM
            if [ -n "$bestip" ]; then
                if [ "${DL_TEST_ENABLED:-1}" = "1" ]; then
                    echolog "走节点测速全部完成，全局最优 IP ${bestip}$(asn_suffix "$bestip")（有下载实测时按实测吞吐排序；已写回各 worker 节点；已清理测速期间 passwall 新增的异常节点）"
                else
                    echolog "走节点测速全部完成，全局最低延迟 IP ${bestip}（已写回各 worker 节点；已清理测速期间 passwall 新增的异常节点）"
                fi
            fi
            NODE_TEST_DONE=1; node_test_cleanup; trap - EXIT INT TERM
            return 0
        fi
    fi

    # ── 单节点串行路径（无第三方 passwall worker 时回退）──
    NODE_TEST_NODE="${node_test_node:-}"
    # 定时任务按节点过滤时，回退的单节点也必须落在所选范围内，否则宁可不跑，
    # 也不能悄悄改测一个用户没选的节点。
    if [ -n "$NODE_FILTER" ] && ! node_selected "$NODE_TEST_NODE"; then
        echolog_warn "所选节点没有可用的 worker（单节点回退 ${NODE_TEST_NODE:-未配置} 不在所选范围），本次跳过"
        return 1
    fi
    [ -n "${NODE_TEST_NODE}" ] || { echolog_error "未选择 passwall 节点，无法走节点测速"; return 1; }
    local node_type
    node_type=$(uci -q get "passwall.${NODE_TEST_NODE}.type" | tr 'A-Z' 'a-z')
    [ -n "${node_type}" ] || { echolog_error "passwall 节点 ${NODE_TEST_NODE} 不存在或无 type"; return 1; }
    if [ "${node_type}" = "socks" ]; then
        echolog_error "走节点测速不支持 SOCKS 类型的 passwall 节点（其 address 即 SOCKS 服务器，替换为 CF IP 会失效），请选择一个 CF-CDN 前置的代理节点"
        return 1
    fi
    NODE_TEST_ORIG_ADDR=$(uci -q get "passwall.${NODE_TEST_NODE}.address")
    [ -n "${NODE_TEST_ORIG_ADDR}" ] || { echolog_error "passwall 节点 ${NODE_TEST_NODE} 未配置 address"; return 1; }

    # 测前快照 /etc/config/passwall：测后还原以抹掉 passwall 测速中途新增的异常节点段

    # uci 串行锁目录：多 worker 路径已在分支内设置；单节点路径此前遗漏，导致
    # nt_lock_acquire 对着空路径 mkdir 失败、每次都空等 30s 才强制接管（每 IP 多 30s）。
    NT_LOCKDIR="$RESULT_DIR/.uci.lock"

    # 单节点候选 IP（按其 node_ip 指派或默认列表；非在线模式共享 selected_ip_file）
    local ip_list total
    ip_list=$(get_worker_ips "${NODE_TEST_NODE}") || { echolog_error "passwall 节点 ${NODE_TEST_NODE} 候选 IP 不可用"; return 1; }
    total=$(echo "$ip_list" | grep -c .)
    [ "$total" -gt 0 ] || { echolog_error "passwall 节点 ${NODE_TEST_NODE} 候选 IP 列表为空"; return 1; }
    [ "$total" -lt "$count" ] && echolog "节点 ${NODE_TEST_NODE} 候选 IP $total < $count（其 CM 列表偏小）"
    NODE_TESTED_WORKERS="${NODE_TEST_NODE}"

    echolog "开始走节点测速（单节点串行: ${NODE_TEST_NODE}, 候选: ${total}, 每IP探测 ${probes} 次, 超时 ${timeout}s）"

    result_tmp="$(mktemp "${RUN_DIR}/result.csv.tmp.XXXXXX")" || { echolog "创建临时测速结果文件失败"; return 1; }
    # 单节点：inline 调用 worker（不 background），端口取本任务领取的端口段、flag=base
    # 下载由主进程的统一阶段处理，worker 内不提前下载。
    NT_WORKER_DL=0
    if [ "${ITERATE_MODE:-0}" = "1" ]; then
        # 限时迭代：该节点跑独立收敛循环到时限，结果文件同路径，末尾统一合并写回（仅一次）
        echolog "迭代模式：节点 ${NODE_TEST_NODE} 独立收敛循环至时限（${NT_ITER_DEADLINE} 截止）"
        node_iterate_worker 1 "${NODE_TEST_NODE}" "$result_tmp" "$ip_list" "$probe_url" "$timeout" "$probes" "$PROBE_PORT_TASK" "${NODE_TEST_FLAG_BASE}" "$NT_ITER_DEADLINE" \
            "$(node_latency_max "${NODE_TEST_NODE}")"
    else
        node_test_worker 1 "${NODE_TEST_NODE}" "${NODE_TEST_ORIG_ADDR}" "$result_tmp" "$ip_list" "$probe_url" "$timeout" "$probes" "$PROBE_PORT_TASK" "${NODE_TEST_FLAG_BASE}" \
            "$(node_latency_max "${NODE_TEST_NODE}")"
    fi

    # 一轮延迟测试已结束（单节点没有并发 worker），进入下载实测阶段：主进程串行逐 IP 实测。
    # 放在写回/摘要之前——下载结果决定写回哪个最优 IP，迭代摘要也要带上实测速度。
    local _dmap="${RUN_DIR}/download_map"
    printf '1\t%s\t\n' "$NODE_TEST_NODE" > "$_dmap" 2>/dev/null
    # 下载/写回阶段全局串行（跨任务排队），避免互抢带宽把速度测偏。
    # 排队期间也算提交阶段，停止不会强杀，仍会完成本次候选的下载。
    : > "${RUN_DIR}/.nt_committing" 2>/dev/null
    if ! commit_lock_acquire; then
        echolog_warn "未拿到下载锁，本次放弃（保留上一次结果）"
        rm -f "$_dmap" "$result_tmp"
        trap node_test_cleanup EXIT INT TERM
        node_test_cleanup; trap - EXIT INT TERM
        return 1
    fi
    [ -s "$_dmap" ] && nt_download_stage "$_dmap"
    rm -f "$_dmap"

    if [ "${ITERATE_MODE:-0}" = "1" ]; then
        # 单节点迭代路径无合并段，最终轮完整测速结果在此打出（多 worker 路径在合并段打）
        local _nm
        _nm="$(uci -q get "passwall.${NODE_TEST_NODE}.remarks" 2>/dev/null)"; _nm="${_nm:-${NODE_TEST_NODE}}"
        iterate_log_final_summary "$_nm" "$result_tmp"
    fi

    # ── 提交阶段开始：不可中断（同多 worker 路径：此刻被 INT 打断会破坏原子写回）──
    trap '' INT TERM
    : > "${RUN_DIR}/.nt_committing"

    _fresh_ok=0
    if [ "${DL_TEST_ENABLED:-1}" = "1" ]; then
        [ -f "${result_tmp}.fresh" ] && [ -f "${result_tmp}.dlok" ] && _fresh_ok=1
    else
        [ -f "${result_tmp}.fresh" ] && _fresh_ok=1
    fi
    if [ "$_fresh_ok" != "1" ]; then
        # 本轮没有产出可提交的结果（没有通过延迟筛选，或下载实测全部失败）。
        local _dname
        _dname="$(node_label "$NODE_TEST_NODE")"
        _tasklog_detail "$NODE_TEST_NODE" "$_dname" fail "" 0 0 "-"
        echolog_warn "本次没有产出可提交的结果（延迟或下载全部失败），清除该节点旧结果"
        clear_result_workers "$NODE_TESTED_WORKERS"
        rm -f "$result_tmp" "${result_tmp}.fresh" "${result_tmp}.dlok"
        trap node_test_cleanup EXIT INT TERM
        node_test_cleanup; trap - EXIT INT TERM
        return 1
    fi
    if [ -z "$(first_result_ip "$result_tmp")" ]; then
        local _dname
        _dname="$(node_label "$NODE_TEST_NODE")"
        _tasklog_detail "$NODE_TEST_NODE" "$_dname" fail "" 0 0 "-"
        echolog_warn "走节点测速结果 IP 数量为 0，整份回滚并保留上一次结果"
        rm -f "$result_tmp"
        trap node_test_cleanup EXIT INT TERM   # 先复原信号，回滚路径照旧
        node_test_cleanup; trap - EXIT INT TERM
        return 1
    fi

    # 数据行末两列追加节点备注名和 passwall section ID（与多 worker 合并段一致；
    # ID 是稳定主键，改 remarks 不会让复测/DDNS 认丢节点）
    local _nm2="${NODE_TEST_NODE}"
    _nm2="$(uci -q get "passwall.${NODE_TEST_NODE}.remarks" 2>/dev/null)"; _nm2="${_nm2//,/ }"; _nm2="${_nm2:-${NODE_TEST_NODE}}"
    awk -F, -v n="$_nm2" -v id="${NODE_TEST_NODE}" \
        'NR==1 {print $0 ",节点,节点ID"; next} NF>=7 && $1!="" && $1 !~ /^#/ {print $0 "," n "," id}' \
        "$result_tmp" > "${result_tmp}.nn" 2>/dev/null \
        && [ -s "${result_tmp}.nn" ] && mv -f "${result_tmp}.nn" "$result_tmp"

    echo "# Speed test time: $(date +'%Y-%m-%d %H:%M:%S')" >> "$result_tmp"

    # ── 写回配置 → 重启生效 → 发布结果（同多 worker 路径：先落盘配置，再发布结果）──
    bestip=$(first_result_ip "$result_tmp")
    local _reapply _ddns_node=0
    _reapply="$(mktemp "${RUN_DIR}/node_test_reapply.XXXXXX")"
    if nt_node_has_ddns "${NODE_TEST_NODE}"; then
        _ddns_node=1
        echolog "节点 ${NODE_TEST_NODE} 配置了 DDNS，最优 IP ${bestip} 写入 DNS，不回写 passwall 节点"
    else
        printf '%s\t%s\n' "${NODE_TEST_NODE}" "${bestip}" > "$_reapply"
        echolog "开始写回：节点 ${NODE_TEST_NODE} 最优 IP ${bestip} 写入 passwall 配置（原子替换，此阶段不可中断，请稍候）"
    fi
    local _tmet _ttab
    _tmet=$(_tasklog_metrics "$result_tmp")
    _ttab="$(printf '\t')"
    _tasklog_detail "$NODE_TEST_NODE" "$(node_label "$NODE_TEST_NODE")" ok "$bestip" \
        "${_tmet%%"$_ttab"*}" "${_tmet#*"$_ttab"}" \
        "$([ "$_ddns_node" = "1" ] && echo ddns || echo writeback)"
    if nt_apply_best_addresses "$_reapply"; then
        # DDNS 节点不写 passwall address，不需要重启。
        if [ "$_ddns_node" != "1" ]; then
            nt_request_passwall_reload
        fi
        [ "$_ddns_node" = "1" ] || \
            echolog "走节点测速完成，最优 IP ${bestip}$(asn_suffix "$bestip") 已写入 passwall 节点 ${NODE_TEST_NODE}（已清理测速期间 passwall 新增的异常节点）"
    else
        echolog_warn "警告：最优 IP 未写入 passwall 配置，收尾按测前配置回滚"
    fi
    rm -f "$_reapply"
    if [ "$(uci -q get cfpick.global.ddns_enabled 2>/dev/null)" = "1" ]; then
        echolog "开始写入 DDNS：按节点最优 IP 更新 Cloudflare DNS"
        if /usr/bin/cfpick ddns uci-apply --result "$result_tmp" >>"$LOG_FILE" 2>&1; then
            TASKLOG_DDNS_STATUS="已写入"
        else
            TASKLOG_DDNS_STATUS="有节点失败"
            echolog_warn "警告：DDNS 有节点未完成（明细见上，不影响测速结果）"
        fi
    fi
    [ "$RUN_IS_FULL" = "1" ] && rotate_result_files
    if ! merge_run_result "$result_tmp" "$NODE_TESTED_WORKERS"; then
        echolog_warn "警告：合并 result.csv 失败，保留上一次结果"
    fi
    rm -f "$result_tmp"
    rm -f "${RUN_DIR}/.nt_committing" 2>/dev/null
    trap node_test_cleanup EXIT INT TERM

    NODE_TEST_DONE=1; node_test_cleanup; trap - EXIT INT TERM
    return 0
}

function ip_replace(){
    # 全局集成（hosts/DNS/其他代理）是共享配置，和下载/写回共用同一把 commit 锁，
    # 避免两个任务同时改 hosts 或 DNS。
    commit_lock_acquire || return 1
    # 获取最快 IP（从合并后的 result.csv 中获取第一个 IP）
    bestip=$(first_result_ip "$IP_FILE")
    if [[ -z "${bestip}" ]]; then
        echolog_warn "走节点测速结果 IP 数量为 0,跳过下面步骤..."
    else
        host_ip
        mosdns_ip
        astra_dns_ip
        alidns_ip
        ssr_best_ip
        vssr_best_ip
        bypass_best_ip
        passwall_best_ip
        passwall2_best_ip
    fi
    commit_lock_release
    return 0
}

function host_ip() {
    if [ "x${HOST_enabled}" == "x1" ] ;then
        get_servers_config "host_domain"
        HOSTS_LINE=$(echo "$host_domain" | sed 's/,/ /g' | sed "s/^/$bestip /g")
        host_domain_first=$(echo "$host_domain" | awk -F, '{print $1}')

        if [ -n "$(grep $host_domain_first /etc/hosts)" ]
        then
            echo $host_domain_first
            sed -i".bak" "/$host_domain_first/d" /etc/hosts
            echo $HOSTS_LINE >> /etc/hosts;
        else
            echo $HOSTS_LINE >> /etc/hosts;
        fi
        /etc/init.d/dnsmasq reload &>/dev/null
        echolog "HOST 完成"
    fi
}

function mosdns_ip() {
    if [ "x${MosDNS_enabled}" == "x1" ] ;then
        # 默认只取1个，除非配置了 MosDNS_ip_count
        count=1
        if [ -n "$MosDNS_ip_count" ] && [ "$MosDNS_ip_count" -gt 1 ]; then
            count=$MosDNS_ip_count
        fi

        # 获取前 count 个 IP，注意结果文件的第一行通常是标题，所以从第2行开始取
        # sed -n "2,$((count + 1))p" 取第2行到第 count+1 行
        # grep -v '^#' 排除注释行（如末尾的时间戳）
        # awk -F, '{print $1}' 提取第一列 IP
        # tr '\n' ' ' 将多行转为空格分隔的一行
        bestips=$(sed -n "2,$((count + 1))p" $IP_FILE | grep -v '^#' | awk -F, '{print $1}' | tr '\n' ' ')

        if [ -n "$(grep 'option cloudflare' /etc/config/mosdns)" ]
        then
            sed -i".bak" "/option cloudflare/d" /etc/config/mosdns
        fi
        if [ -n "$(grep 'list cloudflare_ip' /etc/config/mosdns)" ]
        then
            sed -i".bak" "/list cloudflare_ip/d" /etc/config/mosdns
        fi

        # 写入 option cloudflare '1'
        sed -i '/^$/d' /etc/config/mosdns && echo -e "\toption cloudflare '1'" >> /etc/config/mosdns

        # 循环写入所有 IP
        for ip in $bestips; do
            if [ -n "$ip" ]; then
                 echo -e "\tlist cloudflare_ip '$ip'" >> /etc/config/mosdns
            fi
        done

        /etc/init.d/mosdns restart &>/dev/null
        if [ "x${openclash_restart}" == "x1" ] ;then
            /etc/init.d/openclash restart &>/dev/null
        fi
        echolog "MosDNS 写入完成，已写入IP: $bestips"
    fi
}

function astra_dns_ip() {
    if [ "x${AstraDNS_enabled}" == "x1" ] ;then
        astra_config="${AstraDNS_config:-/etc/astra-dns/named.yaml}"
        astra_bin="${AstraDNS_bin:-/usr/bin/astra-dns}"

        if [ ! -x ${SCRIPT_DIR}/astra-dns.sh ]; then
            echolog_error "astra-dns 写入失败: ${SCRIPT_DIR}/astra-dns.sh 不存在"
            return 1
        fi

        if ${SCRIPT_DIR}/astra-dns.sh --result-csv "$IP_FILE" --config "$astra_config" --bin "$astra_bin" >>$LOG_FILE 2>&1; then
            echolog "astra-dns 写入完成，配置文件: $astra_config"
        else
            echolog_error "astra-dns 写入失败，请检查配置文件路径、二进制路径和 YAML 格式"
            return 1
        fi
    fi
}

function passwall_best_ip(){
    # 走节点测速模式下，每个 passwall worker 在 node_speed_test 里已各自写入其 CM 列表内的最优 IP
    # （见 NODE_TESTED_WORKERS 的逐节点写回）。不再用全局最优 IP 覆写——否则按节点选 CM 列表的意义
    # 被抹掉，且会误把 SOCKS/无 address 等被跳过的无效节点也覆写成 CF IP。故此处保留为 no-op。
    if [ "x${passwall_enabled}" == "x1" ] ;then
        echolog "passwall 各 worker 节点已按各自 CM 列表写入最优 IP，跳过全局覆写"
    fi
}

function passwall2_best_ip(){
    if [ "x${passwall2_enabled}" == "x1" ] ;then
        echolog "设置passwall2 IP"
        for ssrname in $passwall2_services
        do
            echo $ssrname
            uci set passwall2.$ssrname.address="${bestip}"
        done
        uci commit passwall2
    fi
}

function ssr_best_ip(){
    if [ "x${ssr_enabled}" == "x1" ] ;then
        echolog "设置ssr IP"
        for ssrname in $ssr_services
        do
            echo $ssrname
            uci set shadowsocksr.$ssrname.server="${bestip}"
            uci set shadowsocksr.$ssrname.ip="${bestip}"
        done
        uci commit shadowsocksr
    fi
}

function vssr_best_ip(){
    if [ "x${vssr_enabled}" == "x1" ] ;then
        echolog "设置Vssr IP"
        for ssrname in $vssr_services
        do
            echo $ssrname
            uci set vssr.$ssrname.server="${bestip}"
        done
        uci commit vssr
    fi
}

function bypass_best_ip(){
    if [ "x${bypass_enabled}" == "x1" ] ;then
        echolog "设置Bypass IP"
        for ssrname in $bypass_services
        do
            echo $ssrname
            uci set bypass.$ssrname.server="${bestip}"
        done
        uci commit bypass
    fi
}

function alidns_ip(){
    if [ "x${DNS_enabled}" == "x1" ] ;then
        get_servers_config "DNS_type" "app_key" "app_secret" "main_domain" "sub_domain" "line" "AliDNS_ip_count"
        if [ "x${DNS_type}" == "xaliyun" ] ;then
            count=1
            case "$AliDNS_ip_count" in
                ''|*[!0-9]*) count=1 ;;
                *) [ "$AliDNS_ip_count" -gt 1 ] && count=$AliDNS_ip_count ;;
            esac

            bestips=$(sed -n "2,$((count + 1))p" $IP_FILE | grep -v '^#' | awk -F, '{print $1}' | sed '/^$/d' | tr '\n' ' ')
            first_dns_ip=$(echo "$bestips" | awk '{print $1}')
            case "$first_dns_ip" in
                *:*) bestip_is_ipv6=1 ;;
                *) bestip_is_ipv6=0 ;;
            esac

            if [ -z "$bestips" ]; then
                echolog_error "阿里云DNS写入失败: 未找到可写入IP"
                return
            fi

            for sub in $sub_domain
            do
                if ${SCRIPT_DIR}/aliddns.sh "$app_key" "$app_secret" "$main_domain" "$sub" "$line" "$bestip_is_ipv6" $bestips; then
                    echolog "更新域名${sub}阿里云DNS完成，已写入IP: $bestips"
                else
                    echolog_error "更新域名${sub}阿里云DNS失败，请检查上方阿里云API错误信息"
                fi
                sleep 1s
            done
        fi
        echo "aliyun done"
    fi
}

read_config
ensure_daily_log

# 启动参数: <mode> [--node=<passwall section> ...] [--quick]
# 兼容 `--node=id` 与 `--node id` 两种写法；没有 --node 时保持旧行为（全部节点）。
# --quick = 监测失败后的第一遍复测：延迟探测凑够 download_test_count 个候选
# 即停，随即下载筛选；始终忽略 iterate_enabled（单遍，不收敛）。
ACTION=""
QUICK_RETEST=0
REFRESH_CANDIDATES=0
while [ "$#" -gt 0 ]; do
    case "$1" in
        start|test|replace|retest|monitor|history-backfill)
            [ -n "$ACTION" ] || ACTION="$1"
            ;;
        --node=*)
            _node_id="${1#--node=}"
            [ -n "$_node_id" ] && NODE_FILTER="$NODE_FILTER $_node_id"
            ;;
        --node)
            shift
            [ -n "${1:-}" ] && NODE_FILTER="$NODE_FILTER $1"
            ;;
        --quick)
            QUICK_RETEST=1
            ;;
        --refresh)
            # 第三轮：复测两遍都失败后，改用普通测速候选（重新拉取列表）。
            REFRESH_CANDIDATES=1
            ;;
    esac
    shift
done
NODE_FILTER="${NODE_FILTER# }"

# 断网判定目标：netcheck 开关 + 稳定参考地址（默认阿里 DNS 223.5.5.5）。
case "${netcheck_enabled:-1}" in
    0|no|false|off|OFF|False|No) NETCHECK_HOST="" ;;
    *) NETCHECK_HOST="${netcheck_target:-223.5.5.5}" ;;
esac

# 一次性迁移：补齐旧 history.csv 缺失的 ASN 列（升级时由 uci-defaults 调用）。
if [ "$ACTION" = "history-backfill" ]; then
    history_backfill_asn
    exit $?
fi

# 后台监测模式不参与任务锁/会话/写回：它只复测一个成功结果并在失败时触发复测。
if [ "$ACTION" = "monitor" ]; then
    monitor_worker
    exit $?
fi

if [ -n "$ACTION" ] ;then
    # 按 worker 抢锁：同一 worker 只允许一个任务；不同 worker 可并行。
    LOCK_CAP=43200
    if [ "${iterate_enabled:-0}" = "1" ] && [ "${iterate_minutes:-0}" -ge 1 ] 2>/dev/null; then
        LOCK_CAP=$(( iterate_minutes * 60 + 1800 ))
    fi

    RUN_IS_FULL=0
    if [ "$ACTION" = "replace" ]; then
        # replace 不测节点，只读结果、写全局集成；ip_replace 自己拿 commit 锁。
        _saved_filter="$NODE_FILTER"
        NODE_FILTER=""
        RUN_WORKERS="$(run_worker_ids)"
        NODE_FILTER="$_saved_filter"
    else
        _requested_filter="$NODE_FILTER"
        RUN_WORKERS="$(run_worker_ids)"
        if [ -z "$RUN_WORKERS" ]; then
            echolog_error "没有可用的待测 worker（检查「节点」页配置和任务选择的节点），本次跳过"
            exit 1
        fi
        # 逐个抢 worker：被别的任务占用的只跳过它自己，任务里其余 worker 继续。
        if ! worker_locks_acquire "$RUN_WORKERS"; then
            echolog "所选 worker 都在被其他任务使用，本次 $ACTION 跳过"
            exit 1
        fi
        # 断网闸门（挂着等待：期间保持 worker 锁，后续定时/手动触发直接跳过，
        # 不会堆排队列）。等待期间用户停止则放弃本次任务。
        if ! net_wait_online; then
            echolog "本次 $ACTION 已取消"
            worker_locks_release
            exit 0
        fi
        # 这些 worker 马上要重新测速：结束它们上一轮成功后的后台监测。
        monitor_stop_for "$ACQUIRED_WORKERS"
        _want=$(printf '%s\n' $RUN_WORKERS | grep -c .)
        _got=$(printf '%s\n' $ACQUIRED_WORKERS | grep -c .)
        if [ -z "$_requested_filter" ] && [ "$_want" = "$_got" ]; then
            RUN_IS_FULL=1
        fi
        RUN_WORKERS="$ACQUIRED_WORKERS"
        NODE_FILTER="$ACQUIRED_WORKERS"
        echolog "本次实际测试 worker: ${ACQUIRED_WORKERS}"
    fi

    if ! run_session_create; then
        worker_locks_release
        exit 1
    fi
    trap 'worker_locks_release; commit_lock_release; run_session_destroy' EXIT INT TERM

    _task_rc=1
    _tasklog_mode="$ACTION"
    [ "$QUICK_RETEST" = "1" ] && _tasklog_mode="retest_quick"
    [ "$REFRESH_CANDIDATES" = "1" ] && _tasklog_mode="retest_refresh"
    if [ "$ACTION" != "replace" ]; then
        _tw=$(printf '%s\n' $RUN_WORKERS | grep -c .)
        if [ "$QUICK_RETEST" = "1" ]; then
            _start_msg="快速复测开始（${_tw} 个 worker，凑够下载候选即停）"
        elif [ "$REFRESH_CANDIDATES" = "1" ]; then
            _start_msg="第三轮正常测试开始（${_tw} 个 worker，刷新候选 IP）"
        else
            _start_msg="开始测速（${_tw} 个 worker）"
        fi
        _tasklog_write start "$_tasklog_mode" running "" "" "" "" "" "$_start_msg"
    fi
    if [ "$ACTION" == "start" ]; then
        if speed_test; then
            # 正常测试也可能因阈值预测全部沿用上次结果：此时不写回，保持现状。
            if [ "${RETEST_THRESHOLD_SKIPPED:-0}" = "1" ]; then
                _task_rc=0
            else
                ip_replace
                _task_rc=$?
            fi
        else
            _task_rc=$?
        fi
    elif [ "$ACTION" == "test" ]; then
        speed_test
        _task_rc=$?
    elif [ "$ACTION" == "retest" ]; then
        if [ "$REFRESH_CANDIDATES" = "1" ]; then
            # 第三轮：候选改用普通测速来源（在线/内置列表），不再只复测旧 IP。
            RETEST_FROM_RESULT=0
            echolog "════ 第三轮正常测试：候选刷新为普通测速来源（重新拉取 IP 列表）════"
        else
            RETEST_FROM_RESULT=1
        fi
        if speed_test; then
            if [ "${RETEST_THRESHOLD_SKIPPED:-0}" = "1" ]; then
                _task_rc=0
            else
                ip_replace
                _task_rc=$?
            fi
        else
            _task_rc=$?
        fi
    elif [ "$ACTION" == "replace" ]; then
        # replace 只写回结果；断网时 DDNS 写不出去，与测速任务一致地挂起等待。
        if ! net_wait_online; then
            _task_rc=1
        else
            ip_replace
            _task_rc=$?
        fi
    fi
    if [ "$ACTION" != "replace" ]; then
        _tasklog_finish "$_tasklog_mode" "$_task_rc"
    fi
    worker_locks_release
    commit_lock_release
    # 成功后为该 worker 拉起后台监测（失败/停止/局部未成功的节点不监测）。
    # 快速复测之后一定还会跑一次正常复测，不能在这里先拉起 monitor 又被它停掉。
    if [ "$_task_rc" = "0" ] && [ "$ACTION" != "replace" ] && [ "$QUICK_RETEST" != "1" ]; then
        for _w in $RUN_WORKERS; do
            monitor_has_target "$_w" && monitor_spawn "$_w"
        done
    fi
    run_session_destroy
    trap - EXIT INT TERM
    # 把本次任务结果作为退出码：监测链靠它判断「复测是否真的产出了新结果」，
    # 决定是否进入第三轮刷新候选。裸 exit 会总是返回 0，第三轮永远不会触发。
    exit "$_task_rc"
fi