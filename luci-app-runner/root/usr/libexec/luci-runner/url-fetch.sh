#!/bin/sh
# SPDX-License-Identifier: MIT
# Safe URL downloader with strict IPv4/IPv6 SSRF protection, DNS pinning (--resolve),
# single-hop redirect handling (including ?query), real-time byte watchdog, and format checks.

set -u
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY FTP_PROXY http_proxy https_proxy all_proxy no_proxy ftp_proxy 2>/dev/null || true

MAX_REDIRS=5
CONNECT_TIMEOUT=15
MAX_TIME=300
MAX_FILESIZE=268435456
MAX_RETRIES=2
MIN_FREE_KB=16384

redact_text_urls() {
	awk -v s="$1" 'BEGIN {
		while (match(s, /https?:\/\/[^ \t\r\n"<>\x27]+/)) {
			pre = substr(s, 1, RSTART - 1)
			u = substr(s, RSTART, RLENGTH)
			suf = substr(s, RSTART + RLENGTH)
			if (match(u, /^https?:\/\//)) {
				sch = substr(u, 1, RLENGTH)
				rest = substr(u, RLENGTH + 1)
				split(rest, a, /[\/?#]/)
				if (index(a[1], "@") > 0) {
					sub(/^[^@]*@/, "***@", rest)
					u = sch rest
				}
			}
			has_f = (index(u, "#") > 0)
			no_f = has_f ? substr(u, 1, index(u, "#") - 1) : u
			q_i = index(no_f, "?")
			if (q_i > 0) {
				base = substr(no_f, 1, q_i - 1)
				qs = substr(no_f, q_i + 1)
				n = split(qs, ps, "&")
				out_q = ""
				for (i = 1; i <= n; i++) {
					if (ps[i] == "") continue
					eq = index(ps[i], "=")
					seg = (eq > 0) ? (substr(ps[i], 1, eq) "***") : "***"
					out_q = (out_q == "") ? seg : (out_q "&" seg)
				}
				no_f = (out_q != "") ? (base "?" out_q) : base
			}
			u = has_f ? (no_f "#***") : no_f
			printf "%s%s", pre, u
			s = suf
		}
		printf "%s", s
	}'
}

log_info() {
	printf '[Runner下载] %s\n' "$(redact_text_urls "$1")"
}

log_err() {
	printf '[Runner错误] %s\n' "$(redact_text_urls "$1")" >&2
}

ipv4_to_int() {
	ip="$1"
	o1="${ip%%.*}"
	_ip_r1="${ip#*.}"
	[ "$_ip_r1" != "$ip" ] || return 1
	o2="${_ip_r1%%.*}"
	_ip_r2="${_ip_r1#*.}"
	[ "$_ip_r2" != "$_ip_r1" ] || return 1
	o3="${_ip_r2%%.*}"
	o4="${_ip_r2#*.}"
	[ "$o4" != "$_ip_r2" ] || return 1
	case "$o4" in *.*) return 1 ;; esac
	for oct in "$o1" "$o2" "$o3" "$o4"; do
		case "$oct" in
			''|*[!0-9]*) return 1 ;;
		esac
		[ "$oct" -ge 0 ] && [ "$oct" -le 255 ] || return 1
	done
	echo $(( (o1 << 24) | (o2 << 16) | (o3 << 8) | o4 ))
}

is_ipv4_blocked() {
	ip_int=$(ipv4_to_int "$1") || return 0
	o1=$(( (ip_int >> 24) & 255 ))
	o2=$(( (ip_int >> 16) & 255 ))
	o3=$(( (ip_int >> 8) & 255 ))

	[ "$o1" -eq 0 ] && return 0                                      # 0.0.0.0/8
	[ "$o1" -eq 10 ] && return 0                                     # 10.0.0.0/8
	[ "$o1" -eq 100 ] && [ "$o2" -ge 64 ] && [ "$o2" -le 127 ] && return 0 # 100.64.0.0/10
	[ "$o1" -eq 127 ] && return 0                                    # 127.0.0.0/8
	[ "$o1" -eq 169 ] && [ "$o2" -eq 254 ] && return 0               # 169.254.0.0/16
	[ "$o1" -eq 172 ] && [ "$o2" -ge 16 ] && [ "$o2" -le 31 ] && return 0 # 172.16.0.0/12
	[ "$o1" -eq 192 ] && [ "$o2" -eq 0 ] && [ "$o3" -eq 0 ] && return 0 # 192.0.0.0/24
	[ "$o1" -eq 192 ] && [ "$o2" -eq 0 ] && [ "$o3" -eq 2 ] && return 0 # 192.0.2.0/24
	[ "$o1" -eq 192 ] && [ "$o2" -eq 88 ] && [ "$o3" -eq 99 ] && return 0 # 192.88.99.0/24
	[ "$o1" -eq 192 ] && [ "$o2" -eq 168 ] && return 0               # 192.168.0.0/16
	[ "$o1" -eq 198 ] && [ "$o2" -ge 18 ] && [ "$o2" -le 19 ] && return 0 # 198.18.0.0/15
	[ "$o1" -eq 198 ] && [ "$o2" -eq 51 ] && [ "$o3" -eq 100 ] && return 0 # 198.51.100.0/24
	[ "$o1" -eq 203 ] && [ "$o2" -eq 0 ] && [ "$o3" -eq 113 ] && return 0 # 203.0.113.0/24
	[ "$o1" -ge 224 ] && return 0                                    # 224.0.0.0/4 & 240.0.0.0/4
	return 1
}

# Normalize IPv6 to 8 lowercase 4-hex-digit groups using awk (POSIX/BusyBox compatible)
normalize_ipv6() {
	awk -v raw="$1" '
	BEGIN {
		ip = tolower(raw)
		sub(/%.*/, "", ip)
		if (ip == "") exit 1

		# Convert trailing dotted IPv4 in ::ffff:a.b.c.d to 2 hex groups
		if (match(ip, /[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/)) {
			v4 = substr(ip, RSTART, RLENGTH)
			prefix = substr(ip, 1, RSTART - 1)
			split(v4, oct, ".")
			for (i = 1; i <= 4; i++) {
				if (oct[i] + 0 < 0 || oct[i] + 0 > 255) exit 1
			}
			h1 = sprintf("%02x%02x", oct[1] + 0, oct[2] + 0)
			h2 = sprintf("%02x%02x", oct[3] + 0, oct[4] + 0)
			ip = prefix h1 ":" h2
		}

		dc = index(ip, "::")
		if (dc > 0) {
			left = substr(ip, 1, dc - 1)
			right = substr(ip, dc + 2)
			if (index(right, "::") > 0) exit 1
			nl = (left == "") ? 0 : split(left, L, ":")
			nr = (right == "") ? 0 : split(right, R, ":")
			zeros = 8 - nl - nr
			if (zeros < 1) exit 1
			idx = 0
			for (i = 1; i <= nl; i++) G[++idx] = L[i]
			for (i = 1; i <= zeros; i++) G[++idx] = "0"
			for (i = 1; i <= nr; i++) G[++idx] = R[i]
		} else {
			n = split(ip, G, ":")
			if (n != 8) exit 1
		}

		out = ""
		for (i = 1; i <= 8; i++) {
			if (G[i] !~ /^[0-9a-f][0-9a-f]?[0-9a-f]?[0-9a-f]?$/) exit 1
			while (length(G[i]) < 4) G[i] = "0" G[i]
			out = out (i > 1 ? ":" : "") G[i]
		}
		print out
	}'
}

is_ipv6_blocked() {
	norm=$(normalize_ipv6 "$1") || return 0

	# :: (unspecified) and ::1 (loopback)
	case "$norm" in
		0000:0000:0000:0000:0000:0000:0000:0000|0000:0000:0000:0000:0000:0000:0000:0001)
			return 0 ;;
	esac

	# IPv4-mapped (0000:0000:0000:0000:0000:ffff:xxxx:yyyy) or IPv4-compatible (0000:0000:0000:0000:0000:0000:xxxx:yyyy)
	case "$norm" in
		0000:0000:0000:0000:0000:ffff:*|0000:0000:0000:0000:0000:0000:*)
			tail2=${norm#0000:0000:0000:0000:0000:*:}
			hi=${tail2%%:*}
			lo=${tail2##*:}
			v4=$(printf '%d.%d.%d.%d' \
				$(( 0x${hi%??} )) $(( 0x${hi#??} )) \
				$(( 0x${lo%??} )) $(( 0x${lo#??} )))
			is_ipv4_blocked "$v4" && return 0
			return 1
			;;
	esac

	# Special-purpose IPv6 prefixes
	case "$norm" in
		0064:ff9b:0000:0000:*|0064:ff9b:0001:*) return 0 ;; # NAT64
		0100:0000:0000:0000:*) return 0 ;;                  # Discard 100::/64
		2001:0000:*|2001:0002:*|2001:0db8:*|2002:*) return 0 ;; # Teredo, benchmarking, doc, 6to4
		fc*|fd*) return 0 ;;                                # ULA fc00::/7
		fe8*|fe9*|fea*|feb*) return 0 ;;                    # Link-local fe80::/10
		fec*|fed*|fee*|fef*) return 0 ;;                    # Site-local fec0::/10
		ff*) return 0 ;;                                    # Multicast ff00::/8
	esac

	return 1
}

is_ip_blocked() {
	addr="$1"
	case "$addr" in
		*:*) is_ipv6_blocked "$addr" ;;
		*.*) is_ipv4_blocked "$addr" ;;
		*) return 0 ;;
	esac
}

resolve_host_ips() {
	host="$1"
	case "$host" in
		*:*)
			printf '%s\n' "$host"
			return 0
			;;
		*[!0-9.]*)
			;;
		*.*)
			printf '%s\n' "$host"
			return 0
			;;
	esac

	ips=""
	if command -v getent >/dev/null 2>&1; then
		ips=$(getent ahosts "$host" 2>/dev/null | awk '{print $1}' | sort -u)
	fi
	if [ -z "$ips" ] && command -v nslookup >/dev/null 2>&1; then
		ips=$(nslookup "$host" 2>/dev/null | awk '/^Address( [0-9]+)?: / {print $NF}' | grep -E '^[0-9a-fA-F.:]+$' | sort -u)
	fi
	[ -n "$ips" ] || return 1
	printf '%s\n' "$ips"
	return 0
}

parse_url_parts() {
	url="$1"
	case "$url" in
		*';'*|*[[:space:]]*) return 1 ;;
	esac
	case "$url" in
		http://*)  PARSED_PORT="80"; no_scheme=${url#http://} ;;
		https://*) PARSED_PORT="443"; no_scheme=${url#https://} ;;
		*) return 1 ;;
	esac

	authority=${no_scheme%%/*}
	authority=${authority%%\?*}
	authority=${authority%%\#*}

	case "$authority" in
		""|*@*) return 1 ;;
	esac

	case "$authority" in
		\[*\]:*)
			PARSED_HOST=${authority#\[}
			PARSED_HOST=${PARSED_HOST%%\]*}
			PARSED_PORT=${authority##*:}
			;;
		\[*\])
			PARSED_HOST=${authority#\[}
			PARSED_HOST=${PARSED_HOST%%\]*}
			;;
		*:*)
			PARSED_HOST=${authority%%:*}
			PARSED_PORT=${authority##*:}
			;;
		*)
			PARSED_HOST="$authority"
			;;
	esac

	[ -n "$PARSED_HOST" ] || return 1
	case "$PARSED_HOST" in
		*%*|*[[:space:]]*) return 1 ;;
	esac
	case "$PARSED_PORT" in
		''|*[!0-9]*) return 1 ;;
	esac
	[ "$PARSED_PORT" -ge 1 ] && [ "$PARSED_PORT" -le 65535 ] || return 1
	return 0
}

validate_url_ssrf() {
	url="$1"
	PINNED_IP=""

	if ! parse_url_parts "$url"; then
		log_err "URL 格式无效、协议不受支持或包含非法用户信息。"
		return 1
	fi

	PARSED_HOST=${PARSED_HOST%.}
	[ -n "$PARSED_HOST" ] || {
		log_err "URL 主机名为空或格式无效。"
		return 1
	}
	case "$PARSED_HOST" in
		*..*|*.)
			log_err "URL 主机名包含非法连续点号：$PARSED_HOST"
			return 1
			;;
	esac

	host_lc=$(printf '%s' "$PARSED_HOST" | tr 'A-F' 'a-f')
	PARSED_HOST="$host_lc"
	NORMALIZED_URL=$(awk -v u="$url" -v nh="$host_lc" 'BEGIN {
		si = index(u, "://")
		pre = substr(u, 1, si + 2)
		rest = substr(u, si + 3)
		sl = index(rest, "/")
		qi = index(rest, "?")
		hi = index(rest, "#")
		cut = length(rest) + 1
		if (sl > 0 && sl < cut) cut = sl
		if (qi > 0 && qi < cut) cut = qi
		if (hi > 0 && hi < cut) cut = hi
		auth = substr(rest, 1, cut - 1)
		suffix = substr(rest, cut)
		if (substr(auth, 1, 1) == "[") {
			rb = index(auth, "]")
			p = substr(auth, rb + 1)
			print pre "[" nh "]" p suffix
		} else {
			ci = index(auth, ":")
			p = (ci > 0) ? substr(auth, ci) : ""
			print pre nh p suffix
		}
	}')
	case "$host_lc" in
		localhost|localhost.*|*.localhost|*.local|*.internal|*.home.arpa)
			log_err "安全策略阻止访问本地或内网域名：$PARSED_HOST"
			return 1
			;;
	esac

	# Reject non-standard IPv4 notations (integer, hex, or leading-zero octal octets)
	case "$host_lc" in
		*[!0-9]*) ;;
		*)
			log_err "安全策略阻止使用十进制整数形式的 IP 地址：$PARSED_HOST"
			return 1
			;;
	esac
	case "$host_lc" in
		0x*|*.0x*)
			log_err "安全策略阻止使用十六进制形式的 IP 地址：$PARSED_HOST"
			return 1
			;;
		0[0-9]*.*|*.0[0-9]*)
			if printf '%s' "$host_lc" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; then
				log_err "安全策略阻止使用前导零八进制形式的 IP 地址：$PARSED_HOST"
				return 1
			fi
			;;
	esac

	resolved=$(resolve_host_ips "$PARSED_HOST") || {
		log_err "域名解析失败：$PARSED_HOST"
		return 1
	}

	for ip in $resolved; do
		if is_ip_blocked "$ip"; then
			log_err "安全策略阻止访问受限或内网 IP 地址：$ip ($PARSED_HOST)"
			return 1
		fi
		[ -z "$PINNED_IP" ] && PINNED_IP="$ip"
	done

	[ -n "$PINNED_IP" ] || return 1
	return 0
}

resolve_redirect_url() {
	base_url="$1"
	loc="$2"
	case "$loc" in
		http://*|https://*)
			printf '%s\n' "$loc"
			;;
		//*)
			scheme=${base_url%%://*}
			printf '%s:%s\n' "$scheme" "$loc"
			;;
		\#*)
			base_no_frag=${base_url%%\#*}
			printf '%s%s\n' "$base_no_frag" "$loc"
			;;
		\?*)
			base_no_q=${base_url%%\?*}
			base_no_q=${base_no_q%%\#*}
			printf '%s%s\n' "$base_no_q" "$loc"
			;;
		/*)
			scheme=${base_url%%://*}
			rest=${base_url#*://}
			auth=${rest%%/*}
			auth=${auth%%\?*}
			printf '%s://%s%s\n' "$scheme" "$auth" "$loc"
			;;
		*)
			base_no_q=${base_url%%\?*}
			base_no_q=${base_no_q%%\#*}
			scheme=${base_no_q%%://*}
			rest=${base_no_q#*://}
			case "$rest" in
				*/*) base_dir=${base_no_q%/*} ;;
				*)   base_dir="$base_no_q" ;;
			esac
			printf '%s/%s\n' "$base_dir" "$loc"
			;;
	esac | awk '
	{
		u = $0
		q = ""
		qi = index(u, "?")
		if (qi > 0) { q = substr(u, qi); u = substr(u, 1, qi - 1) }
		else {
			hi = index(u, "#")
			if (hi > 0) { q = substr(u, hi); u = substr(u, 1, hi - 1) }
		}
		si = index(u, "://")
		if (si == 0) { print $0; exit }
		pre = substr(u, 1, si + 2)
		rest = substr(u, si + 3)
		sl = index(rest, "/")
		if (sl == 0) { print pre rest q; exit }
		auth = substr(rest, 1, sl - 1)
		path = substr(rest, sl + 1)
		n = split(path, segs, "/")
		d = 0
		for (i = 1; i <= n; i++) {
			if (segs[i] == "" || segs[i] == ".") continue
			if (segs[i] == "..") { if (d > 0) d--; continue }
			stk[++d] = segs[i]
		}
		npath = ""
		for (i = 1; i <= d; i++) npath = npath "/" stk[i]
		if (npath == "") npath = "/"
		print pre auth npath q
	}'
}

validate_downloaded_format() {
	fpath="$1"
	orig_name="${2:-$1}"
	# shellcheck disable=SC2018,SC2019 # BusyBox tr may lack [:upper:]/[:lower:] classes
	fname_lc=$(printf '%s' "$orig_name" | tr 'A-Z' 'a-z')

	# shellcheck disable=SC2018,SC2019 # BusyBox tr may lack [:upper:]/[:lower:] classes
	head_txt=$(head -c 256 "$fpath" 2>/dev/null | tr 'A-Z' 'a-z')
	case "$head_txt" in
		*"<!doctype html"*|*"<html"*|*"<head>"*)
			log_err "下载内容为 HTML 页面（可能是服务器错误页或登录拦截页），已拒绝保存。"
			return 1
			;;
	esac

	has_nul_header() {
		raw_sz=$(head -c 512 "$1" 2>/dev/null | wc -c | tr -d ' ')
		clean_sz=$(head -c 512 "$1" 2>/dev/null | tr -d '\000' | wc -c | tr -d ' ')
		[ "$raw_sz" != "$clean_sz" ]
	}

	read_magic_hex() {
		_mf="$1"
		_mb="$2"
		if command -v hexdump >/dev/null 2>&1; then
			hexdump -vn "$_mb" -e '1/1 "%02x"' "$_mf" 2>/dev/null
		elif command -v od >/dev/null 2>&1; then
			dd if="$_mf" bs="$_mb" count=1 2>/dev/null | od -An -tx1 | tr -d ' \n'
		elif command -v ucode >/dev/null 2>&1; then
			ucode -e '
				let fs = require("fs");
				let f = fs.open(ARGV[0], "r");
				if (!f) exit(1);
				let d = f.read(+ARGV[1]);
				f.close();
				for (let i = 0; i < length(d); i++) printf("%02x", ord(d, i));
			' "$_mf" "$_mb" 2>/dev/null
		else
			return 1
		fi
	}

	case "$fname_lc" in
		*.sh)
			if has_nul_header "$fpath"; then
				log_err "下载的 .sh 文件包含二进制空字节，格式无效。"
				return 1
			fi
			;;
		*.run)
			magic=$(read_magic_hex "$fpath" 4)
			case "$magic" in
				2321*|7f454c46*) ;;
				*)
					if has_nul_header "$fpath"; then
						log_err "下载的 .run 文件格式无效或已损坏。"
						return 1
					fi
					;;
			esac
			;;
		*.ipk)
			magic2=$(read_magic_hex "$fpath" 2)
			magic7=$(dd if="$fpath" bs=7 count=1 2>/dev/null)
			if [ "$magic2" != "1f8b" ] && [ "$magic7" != "!<arch>" ]; then
				log_err "下载的 .ipk 文件不是有效的 gzip/ar 软件包格式。"
				return 1
			fi
			;;
		*.apk)
			fsize=$(wc -c < "$fpath" 2>/dev/null | tr -d ' ')
			case "$fsize" in
				''|*[!0-9]*) fsize=0 ;;
			esac
			if [ "$fsize" -lt 16 ] 2>/dev/null; then
				log_err "下载的 .apk 文件过小（小于 16 字节），不是有效的 OpenWrt 25.12 APK v3（ADB）软件包。"
				return 1
			fi
			magic4=$(read_magic_hex "$fpath" 4)
			case "$magic4" in
				4144422e|41444200|41444263|41444264|41444201|41444202|41444203) ;;
				*)
					log_err "下载的 .apk 文件不是有效的 OpenWrt 25.12 APK v3（ADB）软件包格式（已拒绝旧版 gzip 或无效文件头）。"
					return 1 ;;
			esac
			;;
		*)
			log_err "不支持的文件扩展名。"
			return 1
			;;
	esac
	return 0
}

validate_http_response() {
	code="$1"
	hdr_file="$2"
	actual_sz="$3"

	if [ "$code" = "200" ]; then
		return 0
	fi
	if [ "$code" = "206" ]; then
		# Only accept 206 if Content-Range covers exact 0-(total-1)/total and matches actual_sz
		cr=$(awk 'BEGIN{IGNORECASE=1} /^Content-Range:/ {sub(/^Content-Range:[ \t]*/, ""); sub(/\r$/, ""); print; exit}' "$hdr_file")
		case "$cr" in
			bytes\ 0-*/*)
				range_part=${cr#bytes 0-}
				end_byte=${range_part%%/*}
				total_byte=${range_part##*/}
				case "$end_byte$total_byte" in
					''|*[!0-9]*)
						log_err "HTTP 206 Content-Range 格式无效：$cr"
						return 1 ;;
				esac
				if [ $((end_byte + 1)) -eq "$total_byte" ] && [ "$actual_sz" -eq "$total_byte" ]; then
					return 0
				fi
				;;
		esac
		log_err "服务器返回部分内容（HTTP 206），未获得完整文件（Content-Range: ${cr:-无}）。"
		return 1
	fi
	return 1
}

# Unit test helpers
case "${1:-}" in
	--check-ip)
		if is_ip_blocked "${2:-}"; then
			echo "BLOCKED"
			exit 0
		else
			echo "ALLOWED"
			exit 1
		fi
		;;
	--check-url)
		validate_url_ssrf "${2:-}"
		rc=$?
		[ "$rc" -eq 0 ] && printf '%s|%s\n' "$PARSED_HOST" "$NORMALIZED_URL"
		exit $rc
		;;
	--check-redirect)
		resolve_redirect_url "${2:-}" "${3:-}"
		exit 0
		;;
	--check-format)
		validate_downloaded_format "${2:-}"
		exit $?
		;;
	--check-http206)
		validate_http_response "206" "${2:-}" "${3:-0}"
		exit $?
		;;
esac

if [ $# -lt 2 ]; then
	log_err "用法: $0 <URL> <输出文件路径> [预期SHA256]"
	exit 2
fi

TARGET_URL="$1"
OUT_FILE="$2"
EXPECTED_SHA256="${3:-}"
PROGRESS_FILE="${4:-}"

if ! command -v curl >/dev/null 2>&1; then
	log_err "系统中未找到 curl 工具，无法执行下载。"
	exit 127
fi

OUT_DIR=$(dirname "$OUT_FILE")
if [ -L "$OUT_DIR" ] || [ -L "$OUT_FILE" ]; then
	log_err "下载目标路径存在非法符号链接，已拒绝下载。"
	exit 10
fi
avail_kb=$(df -k "$OUT_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
case "$avail_kb" in
	''|*[!0-9]*)
		log_err "无法确认目标目录可用空间，为安全起见已拒绝下载。"
		exit 28 ;;
esac
if [ "$avail_kb" -lt "$MIN_FREE_KB" ] 2>/dev/null; then
	log_err "临时目录可用空间不足（仅 ${avail_kb} KB，至少需要 ${MIN_FREE_KB} KB）。"
	exit 28
fi

write_progress() {
	[ -n "$PROGRESS_FILE" ] || return 0
	_wp_dl="${1:-0}"
	_wp_tot="${2:-0}"
	_wp_pct=0
	_wp_ind="true"
	if [ "$_wp_tot" -gt 0 ] 2>/dev/null; then
		_wp_ind="false"
		_wp_pct=$(( (_wp_dl * 100) / _wp_tot ))
		[ "$_wp_pct" -gt 100 ] && _wp_pct=100
	fi
	if ! printf '{"downloaded_bytes":%s,"total_bytes":%s,"percent":%s,"indeterminate":%s,"updated_ts":%s}\n' \
		"$_wp_dl" "$_wp_tot" "$_wp_pct" "$_wp_ind" "$(date +%s)" > "${PROGRESS_FILE}.tmp.$$" 2>/dev/null || \
		! chmod 0600 "${PROGRESS_FILE}.tmp.$$" 2>/dev/null || \
		! mv "${PROGRESS_FILE}.tmp.$$" "$PROGRESS_FILE" 2>/dev/null; then
		rm -f "${PROGRESS_FILE}.tmp.$$" 2>/dev/null || true
	fi
}

get_header_content_length() {
	[ -f "$HDR_FILE" ] || { echo "0"; return 0; }
	_cl=$(awk 'BEGIN{IGNORECASE=1} /^Content-Length:[ 	]*/ {sub(/^Content-Length:[ 	]*/, ""); sub(/\r$/, ""); gsub(/[^0-9]/, "", $0); val=$0} END{if (val != "") print val; else print "0"}' "$HDR_FILE" 2>/dev/null || echo "0")
	case "$_cl" in ''|*[!0-9]*) echo "0" ;; *) echo "$_cl" ;; esac
}

HDR_FILE="${OUT_FILE}.headers"
TMP_FILE="${OUT_FILE}.part"
ERR_FILE="${OUT_FILE}.curlerr"
CODE_FILE="${OUT_FILE}.httpcode"
FIFO_FILE="${OUT_FILE}.fifo"
trap 'rm -f "$HDR_FILE" "$TMP_FILE" "$ERR_FILE" "$CODE_FILE" "$FIFO_FILE"' EXIT

CUR_URL="$TARGET_URL"
HOP=0
DOWNLOADED=0

while [ "$HOP" -le "$MAX_REDIRS" ]; do
	log_info "正在校验目标地址安全性（第 $((HOP + 1)) 跳）..."
	validate_url_ssrf "$CUR_URL" || exit 10

	case "$PINNED_IP" in
		*:*) RESOLVE_PIN="${PARSED_HOST}:${PARSED_PORT}:[${PINNED_IP}]" ;;
		*)   RESOLVE_PIN="${PARSED_HOST}:${PARSED_PORT}:${PINNED_IP}" ;;
	esac
	log_info "已绑定解析目标：$RESOLVE_PIN"

	ATTEMPT=0
	CURL_OK=0
	HTTP_CODE=""

	while [ "$ATTEMPT" -le "$MAX_RETRIES" ]; do
		rm -f "$HDR_FILE" "$TMP_FILE" "$ERR_FILE" "$CODE_FILE" "$FIFO_FILE"
		log_info "开始下载：$CUR_URL（尝试 $((ATTEMPT + 1))/$((MAX_RETRIES + 1))）"

		# Hard pipe byte cap via FIFO + head -c (never exceeds MAX_FILESIZE+1 on disk even for chunked streams)
		mkfifo "$FIFO_FILE" || exit 11
		head -c $((MAX_FILESIZE + 1)) < "$FIFO_FILE" > "$TMP_FILE" &
		HEAD_PID=$!

		write_progress 0 0
		curl -sS --max-redirs 0 \
			--proto '=http,https' \
			--connect-timeout "$CONNECT_TIMEOUT" \
			--max-time "$MAX_TIME" \
			--max-filesize "$MAX_FILESIZE" \
			--noproxy '*' \
			--resolve "$RESOLVE_PIN" \
			-D "$HDR_FILE" \
			-o "$FIFO_FILE" \
			-w '%{http_code}' \
			"$NORMALIZED_URL" > "$CODE_FILE" 2> "$ERR_FILE" &
		CURL_PID=$!
		while kill -0 "$CURL_PID" 2>/dev/null; do
			_p_sz=0
			[ -f "$TMP_FILE" ] && _p_sz=$(wc -c < "$TMP_FILE" 2>/dev/null | tr -d ' ')
			case "$_p_sz" in ''|*[!0-9]*) _p_sz=0 ;; esac
			_p_tot=$(get_header_content_length)
			write_progress "$_p_sz" "$_p_tot"
			sleep 1
		done
		wait "$CURL_PID"
		RC=$?
		wait "$HEAD_PID" 2>/dev/null || true
		rm -f "$FIFO_FILE"
		HTTP_CODE=$(cat "$CODE_FILE" 2>/dev/null || true)
		_p_sz=0
		[ -f "$TMP_FILE" ] && _p_sz=$(wc -c < "$TMP_FILE" 2>/dev/null | tr -d ' ')
		case "$_p_sz" in ''|*[!0-9]*) _p_sz=0 ;; esac
		_p_tot=$(get_header_content_length)
		write_progress "$_p_sz" "$_p_tot"

		CUR_SZ=0
		[ -f "$TMP_FILE" ] && CUR_SZ=$(wc -c < "$TMP_FILE" 2>/dev/null | tr -d ' ')
		if [ -n "$CUR_SZ" ] && [ "$CUR_SZ" -gt "$MAX_FILESIZE" ] 2>/dev/null; then
			log_err "下载过程实际接收字节数超过硬限制（最大 ${MAX_FILESIZE} 字节），已中止。"
			rm -f "$TMP_FILE"
			exit 16
		fi
		if [ "$RC" -eq 0 ]; then
			CURL_OK=1
			break
		fi
		log_err "curl 下载失败（退出码 $RC）：$(cat "$ERR_FILE" 2>/dev/null)"
		ATTEMPT=$((ATTEMPT + 1))
		[ "$ATTEMPT" -le "$MAX_RETRIES" ] && sleep 2
	done

	if [ "$CURL_OK" -ne 1 ]; then
		log_err "多次重试后下载仍失败，已中止。"
		exit 11
	fi

	case "$HTTP_CODE" in
		200|206)
			CUR_SZ=0
			[ -f "$TMP_FILE" ] && CUR_SZ=$(wc -c < "$TMP_FILE" 2>/dev/null | tr -d ' ')
			validate_http_response "$HTTP_CODE" "$HDR_FILE" "${CUR_SZ:-0}" || exit 13
			DOWNLOADED=1
			break
			;;
		301|302|303|307|308)
			LOC_COUNT=$(awk 'BEGIN{IGNORECASE=1; c=0} /^Location:/ {c++} END{print c}' "$HDR_FILE")
			if [ "${LOC_COUNT:-0}" -gt 1 ]; then
				log_err "服务器返回了多个 Location 响应头，存在安全歧义，已拒绝重定向。"
				exit 12
			fi
			LOC=$(awk 'BEGIN{IGNORECASE=1} /^Location:/ {sub(/^Location:[ \t]*/, ""); sub(/\r$/, ""); print; exit}' "$HDR_FILE")
			if [ -z "$LOC" ]; then
				log_err "服务器返回重定向状态码 $HTTP_CODE，但未提供 Location 头。"
				exit 12
			fi
			case "$LOC" in
				*[[:space:]]*)
					log_err "重定向 Location 包含非法空白字符，已拒绝。"
					exit 12
					;;
			esac
			CUR_URL=$(resolve_redirect_url "$CUR_URL" "$LOC")
			HOP=$((HOP + 1))
			;;
		*)
			log_err "服务器返回异常 HTTP 状态码：$HTTP_CODE"
			exit 13
			;;
	esac
done

if [ "$DOWNLOADED" -ne 1 ]; then
	log_err "重定向次数超过限制（最多 $MAX_REDIRS 次）。"
	exit 14
fi

if [ ! -s "$TMP_FILE" ]; then
	log_err "下载的文件为空（0 字节），已拒绝保存。"
	exit 15
fi

FILE_SIZE=$(wc -c < "$TMP_FILE" | tr -d ' ')
if [ "$FILE_SIZE" -gt "$MAX_FILESIZE" ]; then
	log_err "下载文件大小（$FILE_SIZE 字节）超过限制。"
	exit 16
fi

validate_downloaded_format "$TMP_FILE" "$OUT_FILE" || exit 18

if [ -n "$EXPECTED_SHA256" ]; then
	ACTUAL_SHA256=$(sha256sum "$TMP_FILE" | awk '{print $1}')
	EXP_LC=$(printf '%s' "$EXPECTED_SHA256" | tr 'A-F' 'a-f')
	ACT_LC=$(printf '%s' "$ACTUAL_SHA256" | tr 'A-F' 'a-f')
	if [ "$EXP_LC" != "$ACT_LC" ]; then
		log_err "SHA-256 校验失败！预期: $EXP_LC，实际: $ACT_LC"
		exit 17
	fi
	log_info "SHA-256 校验通过：$ACT_LC"
fi

chmod 0600 "$TMP_FILE" || exit 19
mv "$TMP_FILE" "$OUT_FILE" || exit 19
log_info "下载完成，文件大小：$FILE_SIZE 字节。"
exit 0
