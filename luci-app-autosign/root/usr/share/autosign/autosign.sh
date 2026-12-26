#!/bin/sh

LOG_FILE="/var/log/autosign.log"
STATUS_FILE="/tmp/autosign_status.txt"
MAX_LOG_LINES=300
CONFIG_NAME="autosign"

. /lib/functions.sh

log() {
	local timestamp=$(date "+%Y-%m-%d %H:%M:%S")
	local msg="[$timestamp] $1"
	mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null
	echo "$msg"
	echo "$msg" >> "$LOG_FILE"
}

sanitize_utf8() {
	tr -d '\000' | LC_ALL=C awk '
	BEGIN {
		for (i = 1; i <= 255; i++) {
			ord[sprintf("%c", i)] = i
		}
	}
	{
		s = $0
		n = length(s)
		out = ""
		i = 1
		while (i <= n) {
			b1 = ord[substr(s, i, 1)]
			if (b1 == 9 || (b1 >= 32 && b1 <= 126)) {
				out = out substr(s, i, 1)
				i++
			} else if (b1 >= 194 && b1 <= 223 && i + 1 <= n) {
				b2 = ord[substr(s, i + 1, 1)]
				if (b2 >= 128 && b2 <= 191) {
					out = out substr(s, i, 2)
					i += 2
				} else {
					i++
				}
			} else if (b1 >= 224 && b1 <= 239 && i + 2 <= n) {
				b2 = ord[substr(s, i + 1, 1)]
				b3 = ord[substr(s, i + 2, 1)]
				if (((b1 == 224 && b2 >= 160 && b2 <= 191) ||
				     (b1 == 237 && b2 >= 128 && b2 <= 159) ||
				     (b1 != 224 && b1 != 237 && b2 >= 128 && b2 <= 191)) &&
				    (b3 >= 128 && b3 <= 191)) {
					out = out substr(s, i, 3)
					i += 3
				} else {
					i++
				}
			} else if (b1 >= 240 && b1 <= 244 && i + 3 <= n) {
				b2 = ord[substr(s, i + 1, 1)]
				b3 = ord[substr(s, i + 2, 1)]
				b4 = ord[substr(s, i + 3, 1)]
				if (((b1 == 240 && b2 >= 144 && b2 <= 191) ||
				     (b1 == 244 && b2 >= 128 && b2 <= 143) ||
				     (b1 >= 241 && b1 <= 243 && b2 >= 128 && b2 <= 191)) &&
				    (b3 >= 128 && b3 <= 191) && (b4 >= 128 && b4 <= 191)) {
					out = out substr(s, i, 4)
					i += 4
				} else {
					i++
				}
			} else {
				i++
			}
		}
		print out
	}'
}

sanitize_snippet() {
	local max_bytes="${1:-200}"
	head -c 1024 | tr -d '\000' | tr '\r\n\t' '   ' | LC_ALL=C awk -v maxb="$max_bytes" '
	BEGIN {
		for (i = 1; i <= 255; i++) {
			ord[sprintf("%c", i)] = i
		}
		out = ""
		out_len = 0
		valid_bytes = 0
		invalid_bytes = 0
	}
	{
		s = $0
		n = length(s)
		i = 1
		while (i <= n && out_len < maxb) {
			b1 = ord[substr(s, i, 1)]
			if (b1 >= 32 && b1 <= 126) {
				if (out_len + 1 > maxb) break
				out = out substr(s, i, 1)
				out_len += 1
				valid_bytes += 1
				i++
			} else if (b1 >= 194 && b1 <= 223 && i + 1 <= n) {
				b2 = ord[substr(s, i + 1, 1)]
				if (b2 >= 128 && b2 <= 191) {
					if (out_len + 2 > maxb) break
					out = out substr(s, i, 2)
					out_len += 2
					valid_bytes += 2
					i += 2
				} else {
					invalid_bytes++
					i++
				}
			} else if (b1 >= 224 && b1 <= 239 && i + 2 <= n) {
				b2 = ord[substr(s, i + 1, 1)]
				b3 = ord[substr(s, i + 2, 1)]
				if (((b1 == 224 && b2 >= 160 && b2 <= 191) ||
				     (b1 == 237 && b2 >= 128 && b2 <= 159) ||
				     (b1 != 224 && b1 != 237 && b2 >= 128 && b2 <= 191)) &&
				    (b3 >= 128 && b3 <= 191)) {
					if (out_len + 3 > maxb) break
					out = out substr(s, i, 3)
					out_len += 3
					valid_bytes += 3
					i += 3
				} else {
					invalid_bytes++
					i++
				}
			} else if (b1 >= 240 && b1 <= 244 && i + 3 <= n) {
				b2 = ord[substr(s, i + 1, 1)]
				b3 = ord[substr(s, i + 2, 1)]
				b4 = ord[substr(s, i + 3, 1)]
				if (((b1 == 240 && b2 >= 144 && b2 <= 191) ||
				     (b1 == 244 && b2 >= 128 && b2 <= 143) ||
				     (b1 >= 241 && b1 <= 243 && b2 >= 128 && b2 <= 191)) &&
				    (b3 >= 128 && b3 <= 191) && (b4 >= 128 && b4 <= 191)) {
					if (out_len + 4 > maxb) break
					out = out substr(s, i, 4)
					out_len += 4
					valid_bytes += 4
					i += 4
				} else {
					invalid_bytes++
					i++
				}
			} else {
				invalid_bytes++
				i++
			}
		}
	}
	END {
		if (invalid_bytes > 0 && invalid_bytes * 2 > valid_bytes) {
			print "[非文本或非 UTF-8 响应，已省略]"
		} else if (out_len > 0) {
			print out
		}
	}'
}

rotate_log() {
	if [ -f "$LOG_FILE" ]; then
		local line_count=$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)
		if [ "$line_count" -gt "$MAX_LOG_LINES" ]; then
			local tmp_log="${LOG_FILE}.tmp"
			tail -n 100 "$LOG_FILE" > "$tmp_log" 2>/dev/null && mv "$tmp_log" "$LOG_FILE"
		fi
	fi
}

json_escape() {
	printf '%s' "$1" | tr '\r' ' ' | sed 's/\\/\\\\/g; s/"/\\"/g' | awk '{printf "%s%s", (NR>1 ? "\\n" : ""), $0}'
}

curl_cfg_escape() {
	printf '%s' "$1" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

update_task_status() {
	local section="$1"
	local status="$2"
	local now=$(date "+%m-%d %H:%M")
	local tmp_status="${STATUS_FILE}.tmp.$$"

	if [ -f "$STATUS_FILE" ]; then
		grep -v "^${section}|" "$STATUS_FILE" > "$tmp_status" 2>/dev/null || true
	else
		: > "$tmp_status"
	fi
	printf '%s|%s|%s\n' "$section" "$status" "$now" >> "$tmp_status"
	mv "$tmp_status" "$STATUS_FILE" 2>/dev/null || rm -f "$tmp_status"
}

send_notify() {
	local title="$1"
	local content="$2"
	local notify_type="$3"
	local token="$4"
	local secret="$5"

	[ -z "$notify_type" ] || [ "$notify_type" = "none" ] && return 0
	[ -z "$token" ] && return 0

	log "发送通知 ($notify_type)"

	local has_curl=0
	command -v curl >/dev/null 2>&1 && has_curl=1

	local j_title j_content j_token
	j_title=$(json_escape "$title")
	j_content=$(json_escape "$content")
	j_token=$(json_escape "$token")

	case "$notify_type" in
		pushplus)
			local payload="{\"token\":\"$j_token\",\"title\":\"$j_title\",\"content\":\"$j_content\",\"template\":\"txt\"}"
			if [ "$has_curl" -eq 1 ]; then
				curl -s -k -m 10 -X POST "http://www.pushplus.plus/send" \
					-H "Content-Type: application/json" \
					--data-raw "$payload" >/dev/null 2>&1
			else
				wget -q -O /dev/null --post-data "$payload" \
					--header "Content-Type: application/json" "http://www.pushplus.plus/send" 2>/dev/null
			fi
			;;
		serverchan)
			if [ "$has_curl" -eq 1 ]; then
				curl -s -k -m 10 -X POST "https://sctapi.ftqq.com/${token}.send" \
					--data-urlencode "title=$title" \
					--data-urlencode "desp=$content" >/dev/null 2>&1
			else
				wget -q -O /dev/null --no-check-certificate --post-data "title=${title}&desp=${content}" \
					"https://sctapi.ftqq.com/${token}.send" 2>/dev/null
			fi
			;;
		telegram)
			if [ -n "$secret" ]; then
				local tg_text="${title}

${content}"
				if [ "$has_curl" -eq 1 ]; then
					curl -s -k -m 10 -X POST "https://api.telegram.org/bot${token}/sendMessage" \
						--data-urlencode "chat_id=$secret" \
						--data-urlencode "text=$tg_text" >/dev/null 2>&1
				else
					wget -q -O /dev/null --no-check-certificate --post-data "chat_id=${secret}&text=${title}%0A%0A${content}" \
						"https://api.telegram.org/bot${token}/sendMessage" 2>/dev/null
				fi
			fi
			;;
		bark)
			if [ "$has_curl" -eq 1 ]; then
				curl -s -k -m 10 -X POST "https://api.day.app/${token}/" \
					--data-urlencode "title=$title" \
					--data-urlencode "body=$content" >/dev/null 2>&1
			else
				local encoded_title=$(printf '%s' "$title" | tr ' ' '+')
				local encoded_content=$(printf '%s' "$content" | tr ' ' '+')
				wget -q -O /dev/null --no-check-certificate "https://api.day.app/${token}/${encoded_title}/${encoded_content}" 2>/dev/null
			fi
			;;
		webhook)
			local wh_payload="{\"title\":\"$j_title\",\"message\":\"$j_content\"}"
			if [ "$has_curl" -eq 1 ]; then
				curl -s -k -m 10 -X POST "$token" \
					-H "Content-Type: application/json" \
					--data-raw "$wh_payload" >/dev/null 2>&1
			else
				wget -q -O /dev/null --no-check-certificate --header "Content-Type: application/json" \
					--post-data "$wh_payload" "$token" 2>/dev/null
			fi
			;;
	esac
}

execute_http_task() {
	local task_id="$1"
	local name="$2"
	local url="$3"
	local method="$4"
	local headers="$5"
	local cookie="$6"
	local data="$7"
	local match_keyword="$8"
	local fail_keyword="$9"
	local retry_count="${10}"
	local retry_interval="${11:-10}"

	[ -z "$method" ] && method="GET"
	[ -z "$retry_count" ] && retry_count=1

	if [ -z "$url" ]; then
		log "[$name] 未填写请求 URL，跳过"
		return 1
	fi

	local attempt=1
	local status_code=1

	while [ "$attempt" -le "$retry_count" ]; do
		log "[$name] 发送请求 ($attempt/$retry_count)"

		local has_curl=0
		command -v curl >/dev/null 2>&1 && has_curl=1

		local exit_code=0
		local http_code=""
		local tmp_base="/tmp/autosign_req.$$"
		local tmp_cfg="${tmp_base}.cfg"
		local tmp_body="${tmp_base}.body"
		local tmp_resp="${tmp_base}.resp"
		local tmp_err="${tmp_base}.err"

		if [ "$has_curl" -eq 1 ]; then
			{
				echo "silent"
				echo "show-error"
				echo "insecure"
				echo "location"
				echo "max-time = 30"
				echo "request = \"$(curl_cfg_escape "$method")\""

				if [ -n "$cookie" ]; then
					echo "header = \"Cookie: $(curl_cfg_escape "$cookie")\""
				fi

				if [ -n "$headers" ]; then
					local old_ifs="$IFS"
					IFS='
'
					for h in $headers; do
						h=$(printf '%s' "$h" | tr -d '\r')
						[ -z "$h" ] && continue
						local h_lower=$(printf '%s' "$h" | tr 'A-Z' 'a-z')
						case "$h_lower" in
							accept-encoding:*) continue ;;
						esac
						echo "header = \"$(curl_cfg_escape "$h")\""
					done
					IFS="$old_ifs"
				fi

				echo "url = \"$(curl_cfg_escape "$url")\""
			} > "$tmp_cfg"

			if [ "$method" = "POST" ] || [ "$method" = "PUT" ]; then
				if [ -n "$data" ]; then
					printf '%s' "$data" > "$tmp_body"
					http_code=$(curl -K "$tmp_cfg" --data-binary "@$tmp_body" -o "$tmp_resp" -w '%{http_code}' 2>"$tmp_err")
					exit_code=$?
				else
					http_code=$(curl -K "$tmp_cfg" -o "$tmp_resp" -w '%{http_code}' 2>"$tmp_err")
					exit_code=$?
				fi
			else
				http_code=$(curl -K "$tmp_cfg" -o "$tmp_resp" -w '%{http_code}' 2>"$tmp_err")
				exit_code=$?
			fi
		else
			# 无 curl 时回退到 wget，使用位置参数避免 eval
			set -- -q -O "$tmp_resp" --no-check-certificate --timeout=30

			if [ -n "$cookie" ]; then
				set -- "$@" --header "Cookie: $cookie"
			fi

			if [ -n "$headers" ]; then
				local old_ifs="$IFS"
				IFS='
'
				for h in $headers; do
					h=$(printf '%s' "$h" | tr -d '\r')
					[ -z "$h" ] && continue
					local h_lower=$(printf '%s' "$h" | tr 'A-Z' 'a-z')
					case "$h_lower" in
						accept-encoding:*) continue ;;
					esac
					set -- "$@" --header "$h"
				done
				IFS="$old_ifs"
			fi

			if [ "$method" = "POST" ] || [ "$method" = "PUT" ]; then
				set -- "$@" --post-data "$data"
			fi

			wget "$@" "$url" 2>"$tmp_err"
			exit_code=$?
			if [ "$exit_code" -eq 0 ]; then
				http_code=200
			else
				http_code=000
			fi
		fi

		# 部分服务端即使未发送 Accept-Encoding 仍会返回 gzip 压缩体，自动解压
		if [ "$exit_code" -eq 0 ] && [ -s "$tmp_resp" ] && command -v gzip >/dev/null 2>&1; then
			if gzip -t "$tmp_resp" 2>/dev/null; then
				gzip -dc "$tmp_resp" > "${tmp_resp}.dec" 2>/dev/null && mv "${tmp_resp}.dec" "$tmp_resp"
			fi
		fi

		local body_snippet=""
		if [ "$exit_code" -ne 0 ] && [ -s "$tmp_err" ]; then
			body_snippet=$(sanitize_snippet 200 < "$tmp_err")
		elif [ -s "$tmp_resp" ]; then
			if command -v iconv >/dev/null 2>&1 && head -c 512 "$tmp_resp" 2>/dev/null | grep -qiE 'encoding=["'\'']?gb(k|2312|18030)|charset=["'\'']?gb(k|2312|18030)'; then
				body_snippet=$(head -c 2048 "$tmp_resp" 2>/dev/null | iconv -f GB18030 -t UTF-8//IGNORE 2>/dev/null | sanitize_snippet 200)
			fi
			[ -z "$body_snippet" ] && body_snippet=$(sanitize_snippet 200 < "$tmp_resp")
		fi

		if [ "$exit_code" -eq 0 ] && [ -n "$http_code" ]; then
			if [ -n "$fail_keyword" ] && [ -f "$tmp_resp" ] && grep -qF -- "$fail_keyword" "$tmp_resp" 2>/dev/null; then
				log "[$name] 命中失效关键词，疑似 Cookie 已过期 (HTTP $http_code)"
				[ -n "$body_snippet" ] && log "[$name] 响应: $body_snippet"
				rm -f "$tmp_cfg" "$tmp_body" "$tmp_resp" "${tmp_resp}.dec" "$tmp_err"
				status_code=2
				break
			fi

			local is_keyword_matched=1
			if [ -n "$match_keyword" ]; then
				if [ ! -f "$tmp_resp" ] || ! grep -qF -- "$match_keyword" "$tmp_resp" 2>/dev/null; then
					is_keyword_matched=0
				fi
			fi

			if [ "$http_code" -ge 200 ] && [ "$http_code" -lt 400 ] && [ "$is_keyword_matched" -eq 1 ]; then
				log "[$name] 成功 (HTTP $http_code)"
				[ -n "$body_snippet" ] && log "[$name] 响应: $body_snippet"
				rm -f "$tmp_cfg" "$tmp_body" "$tmp_resp" "${tmp_resp}.dec" "$tmp_err"
				status_code=0
				break
			else
				log "[$name] 校验未通过 (HTTP $http_code, 关键词匹配=$is_keyword_matched)"
				[ -n "$body_snippet" ] && log "[$name] 响应: $body_snippet"
			fi
		else
			log "[$name] 请求异常 (exit=$exit_code, HTTP=$http_code)"
			[ -n "$body_snippet" ] && log "[$name] 错误: $body_snippet"
		fi

		rm -f "$tmp_cfg" "$tmp_body" "$tmp_resp" "${tmp_resp}.dec" "$tmp_err"

		if [ "$attempt" -lt "$retry_count" ]; then
			log "[$name] $retry_interval 秒后重试"
			sleep "$retry_interval"
		fi
		attempt=$((attempt + 1))
	done

	return "$status_code"
}

execute_script_task() {
	local task_id="$1"
	local name="$2"
	local script_cmd="$3"

	if [ -z "$script_cmd" ]; then
		log "[$name] 未填写脚本命令，跳过"
		return 1
	fi

	log "[$name] 执行脚本"
	local script_out=$(sh -c "$script_cmd" 2>&1)
	local exit_code=$?
	local out_snippet=$(printf '%s' "$script_out" | sanitize_snippet 500)

	if [ "$exit_code" -eq 0 ]; then
		log "[$name] 脚本执行成功"
		[ -n "$out_snippet" ] && log "[$name] 输出: $out_snippet"
		return 0
	else
		log "[$name] 脚本执行失败 (exit=$exit_code)"
		[ -n "$out_snippet" ] && log "[$name] 输出: $out_snippet"
		return 1
	fi
}

run_task() {
	local section="$1"
	local force_enabled="$2"
	local enabled name type url method headers cookie data match_keyword fail_keyword script_cmd

	config_get_bool enabled "$section" enabled 0
	if [ "$force_enabled" != "1" ] && [ "$enabled" -ne 1 ]; then
		return 0
	fi

	config_get name "$section" name "$section"
	config_get type "$section" type "http"
	config_get url "$section" url ""
	config_get method "$section" method "GET"
	config_get headers "$section" headers ""
	config_get cookie "$section" cookie ""
	config_get data "$section" data ""
	config_get match_keyword "$section" match_keyword ""
	config_get fail_keyword "$section" fail_keyword ""
	config_get script_cmd "$section" script_cmd ""

	TOTAL_TASKS=$((TOTAL_TASKS + 1))

	local result=0
	if [ "$type" = "http" ]; then
		execute_http_task "$section" "$name" "$url" "$method" "$headers" "$cookie" "$data" "$match_keyword" "$fail_keyword" "$RETRY_COUNT" "$RETRY_INTERVAL"
		result=$?
	elif [ "$type" = "script" ]; then
		execute_script_task "$section" "$name" "$script_cmd"
		result=$?
	fi

	if [ "$result" -eq 0 ]; then
		SUCCESS_TASKS=$((SUCCESS_TASKS + 1))
		update_task_status "$section" "ok"
		SUMMARY_MSG="${SUMMARY_MSG}
- ${name}: 成功"
	elif [ "$result" -eq 2 ]; then
		FAILED_TASKS=$((FAILED_TASKS + 1))
		EXPIRED_TASKS=$((EXPIRED_TASKS + 1))
		update_task_status "$section" "expired"
		SUMMARY_MSG="${SUMMARY_MSG}
- ${name}: 失败 (疑似 Cookie 已失效)"
	else
		FAILED_TASKS=$((FAILED_TASKS + 1))
		update_task_status "$section" "fail"
		SUMMARY_MSG="${SUMMARY_MSG}
- ${name}: 失败"
	fi
}

do_run() {
	local target_task="${1:-all}"
	local force_mode="$2"

	if [ "$target_task" = "force" ]; then
		target_task="all"
		force_mode="force"
	fi

	rotate_log

	config_load "$CONFIG_NAME"

	local global_enabled random_delay notify_type notify_token notify_secret notify_on_fail
	config_get_bool global_enabled global enabled 0
	config_get random_delay global random_delay 0
	config_get RETRY_COUNT global retry_count 3
	config_get RETRY_INTERVAL global retry_interval 60
	config_get notify_type global notify_type "none"
	config_get notify_token global notify_token ""
	config_get notify_secret global notify_secret ""
	config_get_bool notify_on_fail global notify_on_fail 0

	if [ "$force_mode" != "force" ] && [ "$global_enabled" -ne 1 ]; then
		log "总开关未启用，跳过本次执行"
		exit 0
	fi

	TOTAL_TASKS=0
	SUCCESS_TASKS=0
	FAILED_TASKS=0
	EXPIRED_TASKS=0
	SUMMARY_MSG=""

	if [ "$target_task" != "all" ]; then
		local task_name
		config_get task_name "$target_task" name ""
		if [ -z "$task_name" ]; then
			# 判断 section 是否存在（即使没填 name）
			local task_type
			config_get task_type "$target_task" type ""
			if [ -z "$task_type" ]; then
				log "任务 [$target_task] 不存在，请先保存并应用配置"
				exit 1
			fi
			task_name="$target_task"
		fi

		log "开始执行任务 [$task_name]"

		if [ "$force_mode" != "force" ] && [ "$random_delay" -gt 0 ]; then
			local seed=$(awk 'BEGIN{srand(); print int(rand()*32768)}')
			local delay=$(( seed % random_delay ))
			log "[$task_name] 随机延迟 $delay 秒"
			sleep "$delay"
		fi

		local force_single=0
		[ "$force_mode" = "force" ] && force_single=1
		run_task "$target_task" "$force_single"

		if [ "$TOTAL_TASKS" -eq 0 ]; then
			log "[$task_name] 任务未启用"
		else
			local status_str="失败"
			[ "$SUCCESS_TASKS" -gt 0 ] && status_str="成功"
			[ "$EXPIRED_TASKS" -gt 0 ] && status_str="Cookie 失效"
			log "任务 [$task_name] 结束: $status_str"

			if [ "$notify_on_fail" -ne 1 ] || [ "$FAILED_TASKS" -gt 0 ]; then
				local notify_title="OpenWrt 签到: $task_name ($status_str)"
				local notify_content="任务 $task_name 执行结束: $status_str${SUMMARY_MSG}"
				send_notify "$notify_title" "$notify_content" "$notify_type" "$notify_token" "$notify_secret"
			fi
		fi
	else
		log "开始执行全部任务"

		if [ "$force_mode" != "force" ] && [ "$random_delay" -gt 0 ]; then
			local seed=$(awk 'BEGIN{srand(); print int(rand()*32768)}')
			local delay=$(( seed % random_delay ))
			log "随机延迟 $delay 秒"
			sleep "$delay"
		fi

		config_foreach run_task task

		if [ "$TOTAL_TASKS" -eq 0 ]; then
			log "没有已启用的任务"
		else
			log "全部任务完成: 共 $TOTAL_TASKS 个，成功 $SUCCESS_TASKS，失败 $FAILED_TASKS"

			if [ "$notify_on_fail" -ne 1 ] || [ "$FAILED_TASKS" -gt 0 ]; then
				local notify_title="OpenWrt 签到汇总"
				[ "$EXPIRED_TASKS" -gt 0 ] && notify_title="OpenWrt 签到提醒 (有 Cookie 失效)"
				local notify_content="共 $TOTAL_TASKS 个任务，成功 $SUCCESS_TASKS，失败 $FAILED_TASKS${SUMMARY_MSG}"
				send_notify "$notify_title" "$notify_content" "$notify_type" "$notify_token" "$notify_secret"
			fi
		fi
	fi
	return 0
}

do_testnotify() {
	rotate_log
	config_load "$CONFIG_NAME"

	local notify_type notify_token notify_secret
	config_get notify_type global notify_type "none"
	config_get notify_token global notify_token ""
	config_get notify_secret global notify_secret ""

	if [ -z "$notify_type" ] || [ "$notify_type" = "none" ]; then
		log "未启用消息推送渠道"
		exit 1
	fi
	if [ -z "$notify_token" ]; then
		log "未配置推送 Token / URL"
		exit 1
	fi

	send_notify "OpenWrt 定时签到测试" "消息推送配置正常，发送时间: $(date '+%Y-%m-%d %H:%M:%S')" "$notify_type" "$notify_token" "$notify_secret"
	log "测试推送已发送 ($notify_type)"
}

case "$1" in
	run)
		do_run "$2" "$3"
		;;
	testnotify)
		do_testnotify
		;;
	readlog)
		if [ -f "$LOG_FILE" ]; then
			sanitize_utf8 < "$LOG_FILE"
		fi
		;;
	clearlog)
		mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null
		: > "$LOG_FILE"
		log "日志已清空"
		;;
	*)
		echo "Usage: $0 {run [task_id|all] [force]|testnotify|readlog|clearlog}"
		exit 1
		;;
esac
