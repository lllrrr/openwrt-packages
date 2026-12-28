#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

# 成功时每组只显示一行, 失败时保留原始诊断和退出码.
run_check() {
 name=$1
 shift
 start=$(date +%s.%N)
 status=0
 output=$("$@" 2>&1) || status=$?
 elapsed=$(LC_ALL=C awk -v start="$start" -v end="$(date +%s.%N)" 'BEGIN { printf "%.2fs", end - start }')
 if [ "$status" -ne 0 ]; then
  printf '✘ %12s  %s\n%s\n' "$elapsed" "$name" "$output" >&2
  exit "$status"
 fi
 printf '✔ %12s  %s\n' "$elapsed" "$name"
}

check_shell() {
 for script in install.sh generate-version.sh root/etc/init.d/pulse-traffic \
  root/etc/uci-defaults/90-pulse-migrate root/usr/libexec/pulse-docker root/usr/libexec/pulse-temperature; do
  sh -n "$script" || return 1
 done
}

run_check 'Shell 脚本语法' check_shell
run_check '仪表盘与网络接口' node --test-reporter=spec tests/frontend.test.cjs
if command -v ucode >/dev/null 2>&1; then
 run_check '采样器历史与实时读数' ucode -g 1000 tests/traffic.uc
else
 printf '﹣ %12s  %s\n' '-' '未安装 ucode, 跳过采样器测试'
fi
cd ./tests
run_check '翻译与占位符' python3 -B -m unittest test_i18n
run_check '安装与下载校验' python3 -B -m unittest test_installer
run_check '版本与发布标签' python3 -B -m unittest test_version
