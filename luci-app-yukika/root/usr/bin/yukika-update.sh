#!/bin/sh
# SPDX-License-Identifier: MIT
# Yukika Rule Update Engine (run-once, zero background resident process)
# Supports:
#   1) Native Sing-Box .srs binary rule sets (geoip-cn, geosite-cn, geosite-gfw) [Recommended, minimal RAM]
#   2) Text lists (gfwlist, chnroute, chnroute6, chnlist) compiled on-the-fly via `sing-box rule-set compile`

set -u

RULES_DIR="/usr/share/yukika/rules"
LOCK_DIR="/tmp/yukika-update.lock"
TMP_DIR="/tmp/yukika-update.$$"
NO_RELOAD=0

[ "${1:-}" = "--no-reload" ] && NO_RELOAD=1

# Upstream native .srs URLs (MetaCubeX sing-box ruleset mirrors)
SRS_GEOIP_CN_URL="https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geoip/cn.srs"
SRS_GEOSITE_CN_URL="https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/cn.srs"
SRS_GEOSITE_GFW_URL="https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/gfw.srs"

# Upstream raw text list URLs (used when source_mode='text')
TXT_CHNROUTE_URL="https://raw.githubusercontent.com/misakaio/chnroutes2/master/chnroutes.txt"
TXT_CHNROUTE6_URL="https://raw.githubusercontent.com/gaoyifan/china-operator-ip/ip-lists/china6.txt"
TXT_CHNLIST_URL="https://raw.githubusercontent.com/felixonmars/dnsmasq-china-list/master/accelerated-domains.china.conf"
TXT_GFWLIST_URL="https://raw.githubusercontent.com/gfwlist/gfwlist/master/gfwlist.txt"

log() {
	logger -t yukika-update "$1"
	echo "[$(date '+%H:%M:%S')] $1"
}

cleanup() {
	rm -rf "$TMP_DIR" "$LOCK_DIR"
}
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
	log "Another yukika-update instance is already running; exiting."
	exit 0
fi
trap cleanup EXIT INT TERM

mkdir -p "$RULES_DIR" "$TMP_DIR"

SOURCE_MODE=$(uci -q get yukika.rules.source_mode || echo "srs")
GH_PROXY=$(uci -q get yukika.rules.gh_proxy || echo "")

# Validate and normalize gh_proxy (strictly http:// or https:// only)
if [ -n "$GH_PROXY" ]; then
	case "$GH_PROXY" in
		http://*|https://*)
			case "$GH_PROXY" in
				*/) ;;
				*) GH_PROXY="${GH_PROXY}/" ;;
			esac
			;;
		*)
			log "WARN: Ignoring invalid gh_proxy scheme (must be http:// or https://)"
			GH_PROXY=""
			;;
	esac
fi

fetch_file() {
	local raw_url="$1"
	local dest="$2"
	local cdn_url primary_url secondary_url

	cdn_url=$(echo "$raw_url" | sed -E 's#^https://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+)$#https://cdn.jsdelivr.net/gh/\1/\2@\3/\4#')

	if [ -n "$GH_PROXY" ]; then
		# User explicitly specified a GitHub mirror prefix
		if curl -4 -fsSL --connect-timeout 5 --max-time 15 "${GH_PROXY}${raw_url}" -o "$dest" 2>/dev/null; then
			[ -s "$dest" ] && return 0
		fi
	fi

	# Smart ordering: if Yukika proxy is running, try raw GitHub first; otherwise try fast jsDelivr CDN first
	if pgrep -f '/usr/bin/sing-box run -c /var/etc/yukika/config.json' >/dev/null 2>&1; then
		primary_url="$raw_url"
		secondary_url="$cdn_url"
	else
		primary_url="$cdn_url"
		secondary_url="$raw_url"
	fi

	if [ -n "$primary_url" ] && curl -4 -fsSL --connect-timeout 5 --max-time 15 "$primary_url" -o "$dest" 2>/dev/null; then
		[ -s "$dest" ] && return 0
	fi

	if [ -n "$secondary_url" ] && [ "$secondary_url" != "$primary_url" ]; then
		log "Primary source failed, trying fallback: $secondary_url"
		if curl -4 -fsSL --connect-timeout 5 --max-time 15 "$secondary_url" -o "$dest" 2>/dev/null; then
			[ -s "$dest" ] && return 0
		fi
	fi

	return 1
}

install_srs() {
	local src="$1"
	local dst="$2"
	local min_bytes="${3:-512}"
	local sz
	sz=$(wc -c < "$src" 2>/dev/null || echo 0)
	if [ "$sz" -lt "$min_bytes" ]; then
		log "Validation failed for $(basename "$dst"): size=${sz}B (< ${min_bytes}B)"
		return 1
	fi
	mv -f "$src" "$dst"
	log "Updated $(basename "$dst") (${sz} bytes)"
	return 0
}

update_srs_mode() {
	local ok=0

	log "Mode: native .srs binary rule-sets"
	if fetch_file "$SRS_GEOIP_CN_URL" "$TMP_DIR/geoip-cn.srs" && \
	   install_srs "$TMP_DIR/geoip-cn.srs" "$RULES_DIR/geoip-cn.srs" 1024; then
		ok=$((ok + 1))
	else
		log "ERROR: Failed to update geoip-cn.srs"
		return 1
	fi

	if fetch_file "$SRS_GEOSITE_CN_URL" "$TMP_DIR/geosite-cn.srs" && \
	   install_srs "$TMP_DIR/geosite-cn.srs" "$RULES_DIR/geosite-cn.srs" 1024; then
		ok=$((ok + 1))
	else
		log "ERROR: Failed to update geosite-cn.srs"
		return 1
	fi

	if fetch_file "$SRS_GEOSITE_GFW_URL" "$TMP_DIR/geosite-gfw.srs" && \
	   install_srs "$TMP_DIR/geosite-gfw.srs" "$RULES_DIR/geosite-gfw.srs" 512; then
		ok=$((ok + 1))
	else
		log "WARN: Failed to update geosite-gfw.srs (optional in cn_whitelist mode)"
	fi

	return 0
}

compile_ip_srs() {
	local out_srs="$1"
	shift
	awk '
		BEGIN { print "{\"version\":2,\"rules\":[{\"ip_cidr\":["; first=1 }
		/^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
		{
			gsub(/\r/, "")
			if ($1 ~ /^[0-9a-fA-F:.]+\/[0-9]+$/) {
				if (!first) printf ","
				printf "\"%s\"", $1
				first=0
			}
		}
		END { print "]}]}" }
	' "$@" > "$TMP_DIR/ip.json"
	sing-box rule-set compile "$TMP_DIR/ip.json" -o "$out_srs"
	rm -f "$TMP_DIR/ip.json"
}

compile_chnlist_srs() {
	local src="$1"
	local out_srs="$2"
	awk -F'/' '
		BEGIN { print "{\"version\":2,\"rules\":[{\"domain_suffix\":["; first=1 }
		/^server=\// && NF>=3 {
			d=$2
			gsub(/\r/, "", d)
			if (d ~ /^[a-zA-Z0-9.-]+$/) {
				if (!first) printf ","
				printf "\"%s\"", d
				first=0
			}
		}
		END { print "]}]}" }
	' "$src" > "$TMP_DIR/chnlist.json"
	sing-box rule-set compile "$TMP_DIR/chnlist.json" -o "$out_srs"
	rm -f "$TMP_DIR/chnlist.json"
}

compile_gfwlist_srs() {
	local src="$1"
	local out_srs="$2"
	# Decode base64 gfwlist and extract domain suffixes cleanly
	base64 -d "$src" 2>/dev/null | awk '
		BEGIN { print "{\"version\":2,\"rules\":[{\"domain_suffix\":["; first=1 }
		/^!/ || /^\[/ || /^@@/ || /^[[:space:]]*$/ { next }
		{
			line=$0
			gsub(/\r/, "", line)
			sub(/^(\|\|?|\.)+/, "", line)
			sub(/^https?:\/\//, "", line)
			sub(/\/.*$/, "", line)
			sub(/:[0-9]+$/, "", line)
			if (line ~ /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/ && !(line in seen)) {
				seen[line]=1
				if (!first) printf ","
				printf "\"%s\"", tolower(line)
				first=0
			}
		}
		END { print "]}]}" }
	' > "$TMP_DIR/gfwlist.json"
	sing-box rule-set compile "$TMP_DIR/gfwlist.json" -o "$out_srs"
	rm -f "$TMP_DIR/gfwlist.json"
}

update_text_mode() {
	log "Mode: text lists (chnroute + chnroute6 + chnlist + gfwlist) -> compile .srs"

	if ! fetch_file "$TXT_CHNROUTE_URL" "$TMP_DIR/chnroute.txt"; then
		log "ERROR: Failed to fetch chnroute"
		return 1
	fi
	if ! fetch_file "$TXT_CHNROUTE6_URL" "$TMP_DIR/chnroute6.txt"; then
		log "WARN: Failed to fetch chnroute6; compiling IPv4 chnroute only"
		: > "$TMP_DIR/chnroute6.txt"
	fi
	if compile_ip_srs "$TMP_DIR/geoip-cn.srs" "$TMP_DIR/chnroute.txt" "$TMP_DIR/chnroute6.txt"; then
		install_srs "$TMP_DIR/geoip-cn.srs" "$RULES_DIR/geoip-cn.srs" 1024 || return 1
	else
		log "ERROR: Failed to compile geoip-cn.srs"
		return 1
	fi
	rm -f "$TMP_DIR/chnroute.txt" "$TMP_DIR/chnroute6.txt"

	if ! fetch_file "$TXT_CHNLIST_URL" "$TMP_DIR/chnlist.conf"; then
		log "ERROR: Failed to fetch chnlist"
		return 1
	fi
	if compile_chnlist_srs "$TMP_DIR/chnlist.conf" "$TMP_DIR/geosite-cn.srs"; then
		install_srs "$TMP_DIR/geosite-cn.srs" "$RULES_DIR/geosite-cn.srs" 1024 || return 1
	else
		log "ERROR: Failed to compile geosite-cn.srs"
		return 1
	fi
	rm -f "$TMP_DIR/chnlist.conf"

	if fetch_file "$TXT_GFWLIST_URL" "$TMP_DIR/gfwlist.b64"; then
		if compile_gfwlist_srs "$TMP_DIR/gfwlist.b64" "$TMP_DIR/geosite-gfw.srs"; then
			install_srs "$TMP_DIR/geosite-gfw.srs" "$RULES_DIR/geosite-gfw.srs" 512 || true
		fi
		rm -f "$TMP_DIR/gfwlist.b64"
	else
		log "WARN: Failed to fetch gfwlist"
	fi

	return 0
}

log "Starting Yukika rule update..."

if [ "$SOURCE_MODE" = "text" ]; then
	update_text_mode || exit 1
else
	update_srs_mode || exit 1
fi

date '+%Y-%m-%d %H:%M:%S' > "$RULES_DIR/.last_update"
log "All rules updated successfully."

if [ "$NO_RELOAD" -eq 0 ]; then
	if pgrep -f '/usr/bin/sing-box run -c /var/etc/yukika/config.json' >/dev/null 2>&1; then
		log "Reloading Yukika service to apply updated rules..."
		YUKIKA_KEEP_DNSMASQ=1 /etc/init.d/yukika restart >/dev/null 2>&1 || true
	fi
fi

exit 0
