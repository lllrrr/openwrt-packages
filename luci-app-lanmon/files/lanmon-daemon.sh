#!/bin/sh
# lanmon 守护进程：每 2 秒采样一次
# 累计值放在 /var/run/lanmon/acc（tmpfs），重启服务不清零、重启设备才清零
mkdir -p /var/run/lanmon
while true; do
	/usr/bin/lanmon.sh
	sleep 2
done
