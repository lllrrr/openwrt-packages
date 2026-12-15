#!/bin/sh
# 禁用已到期的 WireGuard 客户端（由 cron 每 5 分钟调用）
ubus call luci.wgmanager enforce_expiry >/dev/null 2>&1
exit 0
