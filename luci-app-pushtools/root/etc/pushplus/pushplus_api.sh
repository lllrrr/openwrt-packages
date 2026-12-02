#!/bin/sh
# PushPlus 接口封装
# 文档：http://www.pushplus.plus/doc/

# send_pushplus <标题> <HTML 内容>
send_pushplus() {
	local title="$1"
	local content="$2"
	local token topic

	config_load pushplus
	config_get token pushplus token ""
	config_get topic pushplus topic ""

	[ -z "$token" ] && return 1

	local args="--data-urlencode token=${token}
		--data-urlencode title=${title}
		--data-urlencode content=${content}
		--data-urlencode template=html"

	[ -n "$topic" ] && args="${args} --data-urlencode topic=${topic}"

	# 失败静默重试一次
	curl -fsS --max-time 10 -X POST "http://www.pushplus.plus/send" $args >/dev/null 2>&1 \
		|| curl -fsS --max-time 10 -X POST "http://www.pushplus.plus/send" $args >/dev/null 2>&1
}
