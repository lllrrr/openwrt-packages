#!/bin/sh
# 内置过期检查循环：由 procd 守护本脚本，每 60 秒禁用一次已到期客户端。
# 不依赖系统 cron。
sleep 5
while true; do
	ubus call luci.wgmanager enforce_expiry >/dev/null 2>&1 || true
	sleep 60
done
