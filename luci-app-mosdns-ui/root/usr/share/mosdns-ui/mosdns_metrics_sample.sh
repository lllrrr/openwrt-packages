#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# MosDNS v5 分钟级指标采样脚本（纯 /tmp 内存盘环形存储，零闪存高频写入）
# Cron: * * * * * /usr/share/mosdns-ui/mosdns_metrics_sample.sh

LOCK_FILE="/tmp/mosdns_stats.lock"
JSONL_FILE="/tmp/mosdns_stats.jsonl"
PREV_FILE="/tmp/mosdns_stats.prev"
METRICS_URL="http://127.0.0.1:9099/metrics"
MAX_POINTS=1440

exec 9>"$LOCK_FILE"
flock -n 9 || exit 0

PID=$(pidof mosdns 2>/dev/null | awk '{print $1}')
[ -n "$PID" ] || exit 0

STAT_RAW=$(cat "/proc/${PID}/stat" 2>/dev/null) || exit 0
STARTTIME=$(printf '%s\n' "$STAT_RAW" | awk -F') ' '{split($2, a, " "); print a[20]}')
PROC_ID="${PID}_${STARTTIME:-0}"

METRICS=$(curl -fsS --max-time 2 "$METRICS_URL" 2>/dev/null) || exit 0
[ -n "$METRICS" ] || exit 0

NOW=$(date +%s)

CUR_VARS=$(printf '%s\n' "$METRICS" | awk '
function extract_label(line, key,    pat, s) {
    pat = key "=\"[^\"]+\""
    if (match(line, pat)) {
        s = substr(line, RSTART + length(key) + 2, RLENGTH - length(key) - 3)
        return s
    }
    return ""
}
BEGIN {
    total = 0; err = 0; lat_sum = 0; lat_cnt = 0
    hosts = 0; blocked = 0; local_q = 0; fb_local = 0
    remote_q = 0; fb_remote = 0; native_q = 0
    cm_q = 0; cm_hit = 0; cm_lazy = 0; cm_size = 0
    cn_q = 0; cn_hit = 0; cn_lazy = 0; cn_size = 0
}
/^#/ || /^[[:space:]]*$/ { next }
{
    val = $NF + 0
    tag = extract_label($0, "tag")
    if (tag == "") tag = extract_label($0, "name")

    if ($1 ~ /^(mosdns_)?metrics_collector_query_total(\{|$)/) {
        if (tag == "total") total = val
        else if (tag == "hosts") hosts = val
        else if (tag == "ad_block") blocked = val
        else if (tag == "local") local_q = val
        else if (tag == "fallback_local") fb_local = val
        else if (tag == "remote") remote_q = val
        else if (tag == "fallback_remote") fb_remote = val
        else if (tag == "native") native_q = val
    } else if ($1 ~ /^(mosdns_)?metrics_collector_err_total(\{|$)/) {
        if (tag == "total") err = val
    } else if ($1 ~ /^(mosdns_)?metrics_collector_response_latency_millisecond_sum(\{|$)/) {
        if (tag == "total") lat_sum = val
    } else if ($1 ~ /^(mosdns_)?metrics_collector_response_latency_millisecond_count(\{|$)/) {
        if (tag == "total") lat_cnt = val
    } else if ($1 ~ /^(mosdns_)?cache_query_total(\{|$)/) {
        if (tag == "cache_main") cm_q = val
        else if (tag == "cache_native") cn_q = val
    } else if ($1 ~ /^(mosdns_)?cache_hit_total(\{|$)/) {
        if (tag == "cache_main") cm_hit = val
        else if (tag == "cache_native") cn_hit = val
    } else if ($1 ~ /^(mosdns_)?cache_lazy_hit_total(\{|$)/) {
        if (tag == "cache_main") cm_lazy = val
        else if (tag == "cache_native") cn_lazy = val
    } else if ($1 ~ /^(mosdns_)?cache_size_current(\{|$)/) {
        if (tag == "cache_main") cm_size = val
        else if (tag == "cache_native") cn_size = val
    }
}
END {
    printf "CUR_TOTAL=%.0f\n", total
    printf "CUR_ERR=%.0f\n", err
    printf "CUR_LAT_SUM=%.6f\n", lat_sum
    printf "CUR_LAT_CNT=%.0f\n", lat_cnt
    printf "CUR_HOSTS=%.0f\n", hosts
    printf "CUR_BLOCKED=%.0f\n", blocked
    printf "CUR_CN=%.0f\n", local_q + fb_local
    printf "CUR_FOREIGN=%.0f\n", remote_q + fb_remote
    printf "CUR_NATIVE=%.0f\n", native_q
    printf "CUR_CACHE_Q=%.0f\n", cm_q + cn_q
    printf "CUR_CACHE_HIT=%.0f\n", cm_hit + cn_hit
    printf "CUR_LAZY_HIT=%.0f\n", cm_lazy + cn_lazy
    printf "CUR_CM_SIZE=%.0f\n", cm_size
    printf "CUR_CN_SIZE=%.0f\n", cn_size
}
')

eval "$CUR_VARS"

write_prev() {
    cat > "${PREV_FILE}.tmp" <<EOF
PREV_TS=${NOW}
PREV_PROC_ID=${PROC_ID}
PREV_TOTAL=${CUR_TOTAL}
PREV_ERR=${CUR_ERR}
PREV_LAT_SUM=${CUR_LAT_SUM}
PREV_LAT_CNT=${CUR_LAT_CNT}
PREV_HOSTS=${CUR_HOSTS}
PREV_BLOCKED=${CUR_BLOCKED}
PREV_CN=${CUR_CN}
PREV_FOREIGN=${CUR_FOREIGN}
PREV_NATIVE=${CUR_NATIVE}
PREV_CACHE_Q=${CUR_CACHE_Q}
PREV_CACHE_HIT=${CUR_CACHE_HIT}
PREV_LAZY_HIT=${CUR_LAZY_HIT}
EOF
    mv -f "${PREV_FILE}.tmp" "$PREV_FILE"
}

if [ ! -f "$PREV_FILE" ]; then
    write_prev
    if [ "$1" = "--init-sample" ]; then
        LINE="{\"ts\":${NOW},\"total\":0,\"blocked\":0,\"hosts\":0,\"cn\":0,\"foreign\":0,\"native\":0,\"err\":0,\"cache_hit\":0,\"lazy_hit\":0,\"cache_q\":0,\"avg_ms\":0,\"cache_main_size\":${CUR_CM_SIZE},\"cache_native_size\":${CUR_CN_SIZE}}"
        printf '%s\n' "$LINE" > "${JSONL_FILE}.tmp"
        mv -f "${JSONL_FILE}.tmp" "$JSONL_FILE"
    fi
    exit 0
fi

# shellcheck disable=SC1090
. "$PREV_FILE"

RESET=0
if [ "${PREV_PROC_ID:-}" != "$PROC_ID" ]; then
    RESET=1
fi

LINE=$(awk \
    -v ts="$NOW" \
    -v reset="$RESET" \
    -v c_total="$CUR_TOTAL" -v p_total="${PREV_TOTAL:-0}" \
    -v c_err="$CUR_ERR" -v p_err="${PREV_ERR:-0}" \
    -v c_lsum="$CUR_LAT_SUM" -v p_lsum="${PREV_LAT_SUM:-0}" \
    -v c_lcnt="$CUR_LAT_CNT" -v p_lcnt="${PREV_LAT_CNT:-0}" \
    -v c_hosts="$CUR_HOSTS" -v p_hosts="${PREV_HOSTS:-0}" \
    -v c_blocked="$CUR_BLOCKED" -v p_blocked="${PREV_BLOCKED:-0}" \
    -v c_cn="$CUR_CN" -v p_cn="${PREV_CN:-0}" \
    -v c_foreign="$CUR_FOREIGN" -v p_foreign="${PREV_FOREIGN:-0}" \
    -v c_native="$CUR_NATIVE" -v p_native="${PREV_NATIVE:-0}" \
    -v c_cq="$CUR_CACHE_Q" -v p_cq="${PREV_CACHE_Q:-0}" \
    -v c_chit="$CUR_CACHE_HIT" -v p_chit="${PREV_CACHE_HIT:-0}" \
    -v c_lazy="$CUR_LAZY_HIT" -v p_lazy="${PREV_LAZY_HIT:-0}" \
    -v cm_size="$CUR_CM_SIZE" -v cn_size="$CUR_CN_SIZE" '
function delta(cur, prev) {
    if (reset == 1 || cur < prev) return cur
    return cur - prev
}
BEGIN {
    d_total = delta(c_total, p_total)
    d_err = delta(c_err, p_err)
    d_lsum = delta(c_lsum, p_lsum)
    d_lcnt = delta(c_lcnt, p_lcnt)
    d_hosts = delta(c_hosts, p_hosts)
    d_blocked = delta(c_blocked, p_blocked)
    d_cn = delta(c_cn, p_cn)
    d_foreign = delta(c_foreign, p_foreign)
    d_native = delta(c_native, p_native)
    d_cq = delta(c_cq, p_cq)
    d_chit = delta(c_chit, p_chit)
    d_lazy = delta(c_lazy, p_lazy)
    avg_ms = (d_lcnt > 0) ? (d_lsum / d_lcnt) : 0
    printf "{\"ts\":%d,\"total\":%.0f,\"blocked\":%.0f,\"hosts\":%.0f,\"cn\":%.0f,\"foreign\":%.0f,\"native\":%.0f,\"err\":%.0f,\"cache_hit\":%.0f,\"lazy_hit\":%.0f,\"cache_q\":%.0f,\"avg_ms\":%.2f,\"cache_main_size\":%.0f,\"cache_native_size\":%.0f}\n", \
        ts, d_total, d_blocked, d_hosts, d_cn, d_foreign, d_native, d_err, d_chit, d_lazy, d_cq, avg_ms, cm_size, cn_size
}')

write_prev

KEEP=$((MAX_POINTS - 1))
if [ -f "$JSONL_FILE" ]; then
    tail -n "$KEEP" "$JSONL_FILE" > "${JSONL_FILE}.tmp" 2>/dev/null || : > "${JSONL_FILE}.tmp"
else
    : > "${JSONL_FILE}.tmp"
fi
printf '%s\n' "$LINE" >> "${JSONL_FILE}.tmp"
mv -f "${JSONL_FILE}.tmp" "$JSONL_FILE"
