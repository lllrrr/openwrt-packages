# Prewarm, warm-keeper status, DNS hijack (C8)
detect_listener_port() {
	LP_CFG="${OXIDNS_CONFIG:-}"
	[ -n "$LP_CFG" ] || LP_CFG="$(uci -q get oxidns.main.config_path 2>/dev/null || true)"
	[ -n "$LP_CFG" ] || LP_CFG=/etc/oxidns/config.yaml
	config_detect_listener_port "$LP_CFG"
}

# Server derived from the same DNS listener's `listen:` line (shared library,
# audit fix O1). Together with detect_listener_port() this lets one
# config.yaml line drive every prewarm target field.
detect_listener_server() {
	LP_CFG="${OXIDNS_CONFIG:-}"
	[ -n "$LP_CFG" ] || LP_CFG="$(uci -q get oxidns.main.config_path 2>/dev/null || true)"
	[ -n "$LP_CFG" ] || LP_CFG=/etc/oxidns/config.yaml
	config_detect_listener_server "$LP_CFG"
}

# The cache's stale window. The prewarm period must stay below this value or
# entries expire before the next pass and leave a cold gap.
detect_lazy_cache_ttl() {
	LP_CFG="${OXIDNS_CONFIG:-}"
	[ -n "$LP_CFG" ] || LP_CFG="$(uci -q get oxidns.main.config_path 2>/dev/null || true)"
	[ -n "$LP_CFG" ] || LP_CFG=/etc/oxidns/config.yaml
	config_detect_lazy_cache_ttl "$LP_CFG"
}

load_prewarm_settings() {
	PREWARM_ENABLED=1
	PREWARM_PROTOCOL=auto
	PREWARM_SERVER=
	PREWARM_PORT=
	PREWARM_PROTOCOL_MANUAL=0
	PREWARM_SERVER_MANUAL=0
	PREWARM_PORT_MANUAL=0
	PREWARM_LISTENER_PORT=""
	PREWARM_LISTENER_SERVER=""
	PREWARM_LAZY_TTL=""
	PREWARM_PORT_MISMATCH=0
	PREWARM_INTERVAL=300
	PREWARM_WARM_KEEPER=1
	# Listener detection does not need uci, and must run before the uci guard:
	# these are the fallback values when the uci fields are left empty.
	PREWARM_LISTENER_PORT="$(detect_listener_port 2>/dev/null || true)"
	PREWARM_LISTENER_SERVER="$(detect_listener_server 2>/dev/null || true)"
	PREWARM_LAZY_TTL="$(detect_lazy_cache_ttl 2>/dev/null || true)"
	if [ -z "$PREWARM_LISTENER_PORT" ] && command -v logger >/dev/null 2>&1; then
		# A config with a DNS server listener whose listen: line our minimal
		# YAML scanner cannot parse would silently fall back to the stock port;
		# say so in the log instead of mis-targeting prewarm unnoticed.
		PREWARM_CFG_PATH="${OXIDNS_CONFIG:-}"
		[ -n "$PREWARM_CFG_PATH" ] || PREWARM_CFG_PATH="$(uci -q get oxidns.main.config_path 2>/dev/null || true)"
		[ -n "$PREWARM_CFG_PATH" ] || PREWARM_CFG_PATH=/etc/oxidns/config.yaml
		if [ -r "$PREWARM_CFG_PATH" ] && grep -q 'type:[[:space:]]*[a-z0-9_]*_server' "$PREWARM_CFG_PATH" 2>/dev/null; then
			logger -t luci-oxidns "prewarm: no DNS listener listen: line could be parsed from $PREWARM_CFG_PATH; using fallback port 5335" 2>/dev/null || true
		fi
	fi
	[ -n "$PREWARM_LISTENER_PORT" ] || PREWARM_LISTENER_PORT=5335
	[ -n "$PREWARM_LISTENER_SERVER" ] || PREWARM_LISTENER_SERVER=127.0.0.1

	# No config_load here: that is a /lib/functions.sh helper, and an rpcd object
	# script does not source it. Calling it aborted load_prewarm_settings with
	# "config_load: not found" under `set -e`, so prewarm_read / prewarm_save
	# returned an empty reply (HTTP 500 in LuCI) on every device. The uci reads
	# below are the only consumers; the call added nothing.
	if command -v uci >/dev/null 2>&1; then
		PREWARM_ENABLED="$(uci -q get oxidns.prewarm.enabled 2>/dev/null || printf '1')"
		# Phase-2 switch, independent of phase 1. Unset = follow enabled (legacy).
		PREWARM_WARM_KEEPER="$(uci -q get oxidns.prewarm.warm_keeper 2>/dev/null || printf '')"
		# Empty/unset protocol|server|port means "follow the core config".
		PREWARM_PROTOCOL="$(uci -q get oxidns.prewarm.protocol 2>/dev/null || true)"
		PREWARM_SERVER="$(uci -q get oxidns.prewarm.server 2>/dev/null || true)"
		PREWARM_PORT="$(uci -q get oxidns.prewarm.port 2>/dev/null || true)"
		PREWARM_INTERVAL="$(uci -q get oxidns.prewarm.interval 2>/dev/null || printf '300')"
	fi

	case "$PREWARM_ENABLED" in
		0|1) ;;
		*) PREWARM_ENABLED=1 ;;
	esac
	case "$PREWARM_WARM_KEEPER" in
		0|1) ;;
		*) PREWARM_WARM_KEEPER="$PREWARM_ENABLED" ;;
	esac
	# A legacy install may still hold protocol=udp; keep it valid. Explicit
	# empty falls back to auto (UDP first, TCP retry on a fully failed pass).
	[ -n "$PREWARM_PROTOCOL" ] || PREWARM_PROTOCOL=auto
	[ "$PREWARM_PROTOCOL" = "auto" ] || PREWARM_PROTOCOL_MANUAL=1
	case "$PREWARM_PROTOCOL" in
		auto|udp|tcp) ;;
		*) PREWARM_PROTOCOL=auto ;;
	esac
	if [ -n "$PREWARM_SERVER" ]; then
		PREWARM_SERVER_MANUAL=1
		# Any loopback/private IPv4 is accepted: the LAN subnet is not always
		# 192.168.1.0/24, and pinning that literal made the "LAN address" choice
		# point at the wrong host on most networks.
		if ! is_private_ipv4 "$PREWARM_SERVER"; then
			PREWARM_SERVER="$PREWARM_LISTENER_SERVER"
		fi
	else
		PREWARM_SERVER="$PREWARM_LISTENER_SERVER"
	fi
	case "$PREWARM_PORT" in
		''|*[!0-9]*) PREWARM_PORT="$PREWARM_LISTENER_PORT" ;;
		*)
			if [ "$PREWARM_PORT" -lt 1 ] || [ "$PREWARM_PORT" -gt 65535 ]; then
				PREWARM_PORT="$PREWARM_LISTENER_PORT"
			else
				PREWARM_PORT_MANUAL=1
			fi
			;;
	esac
	[ -n "$PREWARM_PORT" ] || PREWARM_PORT=5335
	# Only warn when the operator pinned a port that differs from the listener;
	# an empty (auto) port always tracks the listener by definition.
	if [ "$PREWARM_PORT_MANUAL" = "1" ] && [ "$PREWARM_PORT" != "$PREWARM_LISTENER_PORT" ]; then
		PREWARM_PORT_MISMATCH=1
	fi
	case "$PREWARM_INTERVAL" in
		''|*[!0-9]*) PREWARM_INTERVAL=300 ;;
		*)
			if [ "$PREWARM_INTERVAL" -ne 0 ] && [ "$PREWARM_INTERVAL" -lt 60 ]; then
				PREWARM_INTERVAL=300
			elif [ "$PREWARM_INTERVAL" -gt 86400 ]; then
				PREWARM_INTERVAL=86400
			fi
			;;
	esac
}

prewarm_input_number() {
	KEY="$1"
	INPUT="$2"
	if command -v jsonfilter >/dev/null 2>&1; then
		printf '%s' "$INPUT" | jsonfilter -e "@.$KEY" 2>/dev/null || true
	else
		printf '%s' "$INPUT" | sed -n "s/.*\"$KEY\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\\1/p"
	fi
}

prewarm_input_content() {
	# input_value already uses jsonfilter when available and the shared escape
	# decoder otherwise, so saved newlines/unicode survive either path.
	input_value content "$1"
}

prewarm_content_path() {
	if [ -r "$PREWARM_FILE" ]; then
		printf '%s' "$PREWARM_FILE"
	elif [ -r "$PREWARM_DEFAULT_FILE" ]; then
		printf '%s' "$PREWARM_DEFAULT_FILE"
	fi
}

emit_prewarm_read() {
	load_prewarm_settings
	printf '{'
	printf '"ok":true,'
	printf '"enabled":'
	json_bool "$PREWARM_ENABLED"
	printf ',"warm_keeper":'
	json_bool "$PREWARM_WARM_KEEPER"
	printf ',"protocol":'
	json_string "$PREWARM_PROTOCOL"
	printf ',"server":'
	json_string "$PREWARM_SERVER"
	printf ',"lan_address":'
	json_string "$(lan_ipv4_address)"
	printf ',"port":'
	json_string "$PREWARM_PORT"
	# Manual flags tell the UI whether a field was pinned or auto-derived, so
	# it can render a read-only "follow config" summary and keep overrides in
	# an advanced section without losing the operator's explicit choice.
	printf ',"protocol_manual":'
	json_bool "$PREWARM_PROTOCOL_MANUAL"
	printf ',"server_manual":'
	json_bool "$PREWARM_SERVER_MANUAL"
	printf ',"port_manual":'
	json_bool "$PREWARM_PORT_MANUAL"
	# The listener these values track, plus the cache stale window. The UI
	# warns when interval >= lazy_cache_ttl (a cold gap) or port is pinned to
	# a different port than the listener (warms nothing).
	printf ',"listener_port":'
	json_string "$PREWARM_LISTENER_PORT"
	printf ',"listener_server":'
	json_string "$PREWARM_LISTENER_SERVER"
	printf ',"lazy_cache_ttl":'
	json_string "$PREWARM_LAZY_TTL"
	printf ',"port_mismatch":'
	json_bool "$PREWARM_PORT_MISMATCH"
	printf ',"interval":'
	json_string "$PREWARM_INTERVAL"
	printf ',"content":'
	CONTENT_PATH="$(prewarm_content_path)"
	if [ -n "$CONTENT_PATH" ]; then
		json_file_string "$CONTENT_PATH"
	else
		json_string ''
	fi
	printf '}\n'
}

# Read-only snapshot of the phase-2 Warm Keeper's on-disk state. All files
# live under /var/lib/oxidns/warm-keeper and are written atomically by the
# keeper daemon, so a partial read is harmless. Missing files (keeper never
# ran yet) are reported as zero values rather than an error, so the UI can
# show an "idle" state on a fresh install.
emit_warm_keeper_status() {
	WKSD_STATE_DIR="${OXIDNS_WK_STATE_DIR:-/var/lib/oxidns/warm-keeper}"
	WKSD_HEALTH="$(cat "$WKSD_STATE_DIR/health.state" 2>/dev/null || printf 'DOWN')"
	case "$WKSD_HEALTH" in
		READY|DEGRADED|DOWN) ;;
		*) WKSD_HEALTH=DOWN ;;
	esac
	# UCI switch and procd instance state are shown separately: a process may be
	# running while disabled (self-gated), so "running" alone is misleading.
	WKSD_ENABLED=1
	if command -v uci >/dev/null 2>&1; then
		WKSD_ENABLED="$(uci -q get oxidns.prewarm.warm_keeper 2>/dev/null || true)"
		[ -n "$WKSD_ENABLED" ] || WKSD_ENABLED="$(uci -q get oxidns.prewarm.enabled 2>/dev/null || printf '1')"
	fi
	case "$WKSD_ENABLED" in
		0|1) ;;
		*) WKSD_ENABLED=1 ;;
	esac
	WKSD_RUNNING=0
	WKSD_BIN="/usr/libexec/oxidns-warm-keeper"
	for WKSD_PROC in /proc/[0-9]*; do
		[ -r "$WKSD_PROC/cmdline" ] || continue
		# Exact argv element match: a substring test also matches `grep` or
		# `cp` commands that merely mention the path in their arguments.
		if tr '\0' '\n' < "$WKSD_PROC/cmdline" 2>/dev/null | \
			awk -v want="$WKSD_BIN" '$0 == want { found = 1 } END { exit !found }'; then
			WKSD_RUNNING=1; break
		fi
	done
	# Health sub-checks are written by the keeper on every cycle.
	WKSD_LOCAL=0; WKSD_TCP=0; WKSD_UDP=0; WKSD_PASSES=0
	if [ -r "$WKSD_STATE_DIR/health.detail" ]; then
		WKSD_HD="$(cat "$WKSD_STATE_DIR/health.detail" 2>/dev/null)"
		case "$WKSD_HD" in *local=1*) WKSD_LOCAL=1 ;; esac
		case "$WKSD_HD" in *tcp=1*) WKSD_TCP=1 ;; esac
		case "$WKSD_HD" in *udp=1*) WKSD_UDP=1 ;; esac
		WKSD_PASSES="$(printf '%s' "$WKSD_HD" | sed -n 's/.*passes=\([0-9][0-9]*\).*/\1/p' | head -1)"
	fi
	case "$WKSD_PASSES" in ''|*[!0-9]*) WKSD_PASSES=0 ;; esac
	# Last cold-expiry run: date<TAB>dropped<TAB>ok.
	WKSD_EXPIRY_DATE=''; WKSD_EXPIRY_DROPPED=0; WKSD_EXPIRY_OK=0; WKSD_EXPIRY_STATE=''
	if [ -r "$WKSD_STATE_DIR/expiry.state" ]; then
		WKSD_EXPIRY_LINE="$(cat "$WKSD_STATE_DIR/expiry.state" 2>/dev/null)"
		WKSD_EXPIRY_DATE="$(printf '%s' "$WKSD_EXPIRY_LINE" | cut -f1)"
		WKSD_EXPIRY_DROPPED="$(printf '%s' "$WKSD_EXPIRY_LINE" | cut -f2)"
		WKSD_EXPIRY_OK="$(printf '%s' "$WKSD_EXPIRY_LINE" | cut -f3)"
		WKSD_EXPIRY_STATE="$(printf '%s' "$WKSD_EXPIRY_LINE" | cut -f4)"
	fi
	case "$WKSD_EXPIRY_DROPPED" in ''|*[!0-9]*) WKSD_EXPIRY_DROPPED=0 ;; esac
	case "$WKSD_EXPIRY_OK" in ''|*[!0-9]*) WKSD_EXPIRY_OK=0 ;; esac
	case "$WKSD_EXPIRY_STATE" in COMPLETE|PARTIAL) ;; *) WKSD_EXPIRY_STATE='' ;; esac
	WKSD_ACTIVE=0; WKSD_PROMOTED=0; WKSD_HEAT=0
	[ -f "$WKSD_STATE_DIR/active.txt" ] && \
		WKSD_ACTIVE="$(wc -l < "$WKSD_STATE_DIR/active.txt" 2>/dev/null | awk '{print $1+0}')"
	[ -f "$WKSD_STATE_DIR/promoted.txt" ] && \
		WKSD_PROMOTED="$(wc -l < "$WKSD_STATE_DIR/promoted.txt" 2>/dev/null | awk '{print $1+0}')"
	[ -f "$WKSD_STATE_DIR/heat.tsv" ] && \
		WKSD_HEAT="$(wc -l < "$WKSD_STATE_DIR/heat.tsv" 2>/dev/null | awk '{print $1+0}')"

	# metrics.json is written with tmp+mv by the keeper. Extract scalars defensively.
	WKSD_LAST_OK=0; WKSD_LAST_TOTAL=0; WKSD_LAST_PREFLUSH=0; WKSD_LAST_PLANNED=0; WKSD_LAST_TS=0
	WKSD_LAST_STAGE=''; WKSD_LAST_REASON=''
	if [ -r "$WKSD_STATE_DIR/metrics.json" ]; then
		WKSD_METRICS="$(cat "$WKSD_STATE_DIR/metrics.json" 2>/dev/null)"
		WKSD_LAST_OK="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"ok"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)"
		WKSD_LAST_TOTAL="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"total"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)"
		WKSD_LAST_PREFLUSH="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"preflush"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)"
		WKSD_LAST_PLANNED="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"preflush_planned"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)"
		WKSD_LAST_TS="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"ts"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)"
		# stage/reason are fixed ASCII tokens written by the keeper. Whitelist
		# them before emitting into JSON so a corrupted file cannot break it.
		WKSD_LAST_STAGE="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"stage"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
		WKSD_LAST_REASON="$(printf '%s' "$WKSD_METRICS" | sed -n 's/.*"reason"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
		case "$WKSD_LAST_STAGE" in warm|health|discover|build) ;; *) WKSD_LAST_STAGE='' ;; esac
		case "$WKSD_LAST_REASON" in gate_down|api_auth|recorder_partial|discover_failed|build_failed|warm_failed|'') ;; *) WKSD_LAST_REASON='' ;; esac
	fi
	for WKSD_V in WKSD_LAST_OK WKSD_LAST_TOTAL WKSD_LAST_PREFLUSH WKSD_LAST_PLANNED WKSD_LAST_TS; do
		case "$(eval "printf '%s' \"\$$WKSD_V\"")" in
			''|*[!0-9]*) eval "$WKSD_V=0" ;;
		esac
	done

	# Domain samples: promoted pool and the hottest heat candidates. Cap each
	# at 12 entries so a large pool cannot inflate the ubus reply. Domains are
	# validated to a safe charset before json_string encodes them.
	WKSD_PROMOTED_JSON=''
	if [ -f "$WKSD_STATE_DIR/promoted.txt" ]; then
		WKSD_PROMOTED_JSON="$(awk '
			{ sub(/\r$/, ""); gsub(/^[[:space:]]+|[[:space:]]+$/, ""); if ($0=="" || substr($0,1,1)=="#") next
			  if ($0 ~ /^[A-Za-z0-9._-]+$/) { printf "%s\"%s\"", (n++ ? "," : ""), tolower($0) }
			  if (n>=12) exit }' "$WKSD_STATE_DIR/promoted.txt")"
	fi
	WKSD_HEAT_JSON=''
	if [ -f "$WKSD_STATE_DIR/heat.tsv" ]; then
		WKSD_HEAT_JSON="$(awk -F'\t' '
			{ d=$1; gsub(/^[[:space:]]+|[[:space:]]+$/, "", d)
			  if (d=="" || d !~ /^[A-Za-z0-9._-]+$/) next
			  h=0.5*($2+0)+0.3*($3+0)+0.2*($4+0)
			  printf "%.2f\t%s\n", h, tolower(d) }
		' "$WKSD_STATE_DIR/heat.tsv" | sort -t "$(printf '\t')" -k1,1nr | head -12 | awk -F'\t' '
			{ printf "%s{\"name\":\"%s\",\"heat\":%s}", (n++ ? "," : ""), $2, $1 }')"
	fi

	printf '{'
	printf '"ok":true,'
	printf '"enabled":%s,"running":%s' "$WKSD_ENABLED" "$WKSD_RUNNING"
	printf ',"health":'
	json_string "$WKSD_HEALTH"
	printf ',"health_local":%s,"health_tcp":%s,"health_udp":%s,"health_passes":%s' \
		"$WKSD_LOCAL" "$WKSD_TCP" "$WKSD_UDP" "$WKSD_PASSES"
	printf ',"active":%s,"promoted":%s,"heat_candidates":%s' \
		"${WKSD_ACTIVE:-0}" "${WKSD_PROMOTED:-0}" "${WKSD_HEAT:-0}"
	printf ',"last_warm_ok":%s,"last_warm_total":%s,"last_preflush":%s,"last_preflush_planned":%s,"last_run":%s' \
		"${WKSD_LAST_OK:-0}" "${WKSD_LAST_TOTAL:-0}" "${WKSD_LAST_PREFLUSH:-0}" \
		"${WKSD_LAST_PLANNED:-0}" "${WKSD_LAST_TS:-0}"
	printf ',"last_stage":'
	json_string "$WKSD_LAST_STAGE"
	printf ',"last_reason":'
	json_string "$WKSD_LAST_REASON"
	printf ',"last_expiry_date":'
	json_string "$WKSD_EXPIRY_DATE"
	printf ',"last_expiry_dropped":%s,"last_expiry_ok":%s,"last_expiry_state":' \
		"$WKSD_EXPIRY_DROPPED" "$WKSD_EXPIRY_OK"
	json_string "$WKSD_EXPIRY_STATE"
	printf ',"promoted_domains":[%s],"top_heat":[%s]' \
		"$WKSD_PROMOTED_JSON" "$WKSD_HEAT_JSON"
	printf '}\n'
}

# R6/R12: no `|| true` on uci set; uci_transaction reverts on failure.
# An empty protocol/server/port means "follow the core config", so those
# options are deleted rather than written as an empty string.
prewarm_save_apply() {
	if ! uci -q get oxidns.prewarm >/dev/null 2>&1; then
		NEW_SECTION="$(uci -q add oxidns prewarm)" || return 1
		uci -q rename "oxidns.$NEW_SECTION=prewarm" || return 1
	fi
	uci -q set "oxidns.prewarm.enabled=$ENABLED_VALUE" || return 1
	uci -q set "oxidns.prewarm.warm_keeper=$WARM_KEEPER_VALUE" || return 1
	if [ "$CLEAR_PROTOCOL" = "1" ]; then
		uci -q delete oxidns.prewarm.protocol || return 1
	else
		uci -q set "oxidns.prewarm.protocol=$PROTOCOL_VALUE" || return 1
	fi
	if [ "$CLEAR_SERVER" = "1" ]; then
		uci -q delete oxidns.prewarm.server || return 1
	else
		uci -q set "oxidns.prewarm.server=$SERVER_VALUE" || return 1
	fi
	if [ "$CLEAR_PORT" = "1" ]; then
		uci -q delete oxidns.prewarm.port || return 1
	else
		uci -q set "oxidns.prewarm.port=$PORT_VALUE" || return 1
	fi
	uci -q set "oxidns.prewarm.interval=$INTERVAL_VALUE" || return 1
	return 0
}

emit_prewarm_save() {
	INPUT="$(cat)"
	if ! command -v uci >/dev/null 2>&1; then
		json_error "uci_unavailable" "uci command not found"
		return 1
	fi
	load_prewarm_settings

	CLEAR_PROTOCOL=0
	CLEAR_SERVER=0
	CLEAR_PORT=0
	ENABLED_VALUE="$(input_value enabled "$INPUT")"
	[ -n "$ENABLED_VALUE" ] || ENABLED_VALUE="$PREWARM_ENABLED"
	WARM_KEEPER_VALUE="$(input_value warm_keeper "$INPUT")"
	[ -n "$WARM_KEEPER_VALUE" ] || WARM_KEEPER_VALUE="$PREWARM_WARM_KEEPER"
	# Only an explicit empty string means "follow config". An absent key keeps
	# the current value, so partial RPC callers cannot silently reset fields.
	if input_has_key protocol "$INPUT"; then
		PROTOCOL_VALUE="$(input_value protocol "$INPUT")"
		[ "$PROTOCOL_VALUE" = "auto" ] && CLEAR_PROTOCOL=1
	else
		PROTOCOL_VALUE="$PREWARM_PROTOCOL"
	fi
	if input_has_key server "$INPUT"; then
		SERVER_VALUE="$(input_value server "$INPUT")"
		[ -z "$SERVER_VALUE" ] && CLEAR_SERVER=1
	else
		SERVER_VALUE="$PREWARM_SERVER"
	fi
	# Port is declared as a number in the RPC schema, so "follow config" is
	# signalled with 0 rather than an empty string. An absent key keeps current.
	if input_has_key port "$INPUT"; then
		PORT_VALUE="$(prewarm_input_number port "$INPUT")"
		if [ -z "$PORT_VALUE" ] || [ "$PORT_VALUE" = "0" ]; then
			CLEAR_PORT=1
		fi
	else
		PORT_VALUE="$PREWARM_PORT"
	fi
	INTERVAL_VALUE="$(prewarm_input_number interval "$INPUT")"
	[ -n "$INTERVAL_VALUE" ] || INTERVAL_VALUE="$PREWARM_INTERVAL"
	CONTENT_VALUE="$(prewarm_input_content "$INPUT")"

	if input_has_key enabled "$INPUT"; then
		case "$ENABLED_VALUE" in
			0|1|true|false) ;;
			*)
				json_error "invalid_prewarm_enabled" "enabled must be true or false"
				return 1
				;;
		esac
		case "$ENABLED_VALUE" in
			1|true) ENABLED_VALUE=1 ;;
			*) ENABLED_VALUE=0 ;;
		esac
	fi
	if input_has_key warm_keeper "$INPUT"; then
		case "$WARM_KEEPER_VALUE" in
			0|1|true|false) ;;
			*)
				json_error "invalid_warm_keeper" "warm_keeper must be true or false"
				return 1
				;;
		esac
		case "$WARM_KEEPER_VALUE" in
			1|true) WARM_KEEPER_VALUE=1 ;;
			*) WARM_KEEPER_VALUE=0 ;;
		esac
	fi
	case "$PROTOCOL_VALUE" in
		auto|udp|tcp) ;;
		*)
			json_error "invalid_prewarm_protocol" "protocol must be auto, udp or tcp"
			return 1
			;;
	esac
	# An empty server/port is an explicit "follow config" and is valid; only a
	# pinned value must be a private IPv4 / a legal port.
	if [ "$CLEAR_SERVER" != "1" ] && ! is_private_ipv4 "$SERVER_VALUE"; then
		json_error "invalid_prewarm_server" "server must be 127.0.0.1 or a private LAN IPv4 address of this device"
		return 1
	fi
	if [ "$CLEAR_PORT" != "1" ]; then
		case "$PORT_VALUE" in
			''|*[!0-9]*) PORT_VALUE="" ;;
		esac
		if [ -z "$PORT_VALUE" ] || [ "$PORT_VALUE" -lt 1 ] || [ "$PORT_VALUE" -gt 65535 ]; then
			json_error "invalid_prewarm_port" "port must be between 1 and 65535"
			return 1
		fi
	fi
	case "$INTERVAL_VALUE" in
		''|*[!0-9]*) INTERVAL_VALUE="" ;;
	esac
	# 0 = run once; otherwise enforce the documented 60..86400 range so the
	# error text matches what is actually accepted.
	if [ -z "$INTERVAL_VALUE" ] || \
		{ [ "$INTERVAL_VALUE" -ne 0 ] && \
		  { [ "$INTERVAL_VALUE" -lt 60 ] || [ "$INTERVAL_VALUE" -gt 86400 ]; }; }; then
		json_error "invalid_prewarm_interval" "interval must be 0 or between 60 and 86400 seconds"
		return 1
	fi

	CONTENT_BYTES="$(printf '%s' "$CONTENT_VALUE" | wc -c 2>/dev/null || printf '0')"
	if [ "$CONTENT_BYTES" -gt "$PREWARM_MAX_BYTES" ]; then
		json_error "prewarm_list_too_large" "prewarm list exceeds ${PREWARM_MAX_BYTES} bytes"
		return 1
	fi

	if ! mkdir -p "$PREWARM_DIR" 2>/dev/null; then
		json_error "prewarm_dir_unavailable" "cannot create $PREWARM_DIR"
		return 1
	fi
	TMP_FILE="$(mktemp "$PREWARM_DIR/.prewarm.txt.XXXXXX" 2>/dev/null)" || {
		json_error "mktemp_unavailable" "cannot create a temporary prewarm file"
		return 1
	}
	chmod 600 "$TMP_FILE" 2>/dev/null || true
	if ! printf '%s' "$CONTENT_VALUE" | tr -d '\r' | \
		awk 'BEGIN { ORS = "\n" } { print }' > "$TMP_FILE"; then
		rm -f "$TMP_FILE"
		json_error "prewarm_write_failed" "cannot write prewarm list"
		return 1
	fi
	LINE_COUNT="$(wc -l < "$TMP_FILE" 2>/dev/null | awk '{ print $1 + 0 }')"
	if [ "$LINE_COUNT" -gt "$PREWARM_MAX_LINES" ]; then
		rm -f "$TMP_FILE"
		json_error "prewarm_list_too_long" "prewarm list exceeds ${PREWARM_MAX_LINES} lines"
		return 1
	fi

	# Install the list first and roll it back if the UCI commit fails. The
	# previous order committed UCI first, so a failed mv left settings and
	# domain list out of sync with no way to undo the committed UCI change.
	PREWARM_BACKUP=""
	if [ -e "$PREWARM_FILE" ] && [ ! -L "$PREWARM_FILE" ]; then
		PREWARM_BACKUP="$(mktemp "$PREWARM_DIR/.prewarm.bak.XXXXXX" 2>/dev/null)" || {
			PREWARM_BACKUP=""
			rm -f "$TMP_FILE"
			json_error "prewarm_save_failed" "cannot back up the current prewarm list"
			return 1
		}
		if ! cp "$PREWARM_FILE" "$PREWARM_BACKUP" 2>/dev/null || 			! chmod 600 "$PREWARM_BACKUP" 2>/dev/null; then
			rm -f "$TMP_FILE" "$PREWARM_BACKUP"
			json_error "prewarm_save_failed" "cannot back up the current prewarm list"
			return 1
		fi
	fi
	if ! chmod 600 "$TMP_FILE" 2>/dev/null || ! mv -f "$TMP_FILE" "$PREWARM_FILE"; then
		rm -f "$TMP_FILE" "$PREWARM_BACKUP"
		json_error "prewarm_save_failed" "cannot install the prewarm list"
		return 1
	fi
	if ! uci_transaction oxidns prewarm_save_apply; then
		if [ -n "$PREWARM_BACKUP" ]; then
			mv -f "$PREWARM_BACKUP" "$PREWARM_FILE" 2>/dev/null || rm -f "$PREWARM_BACKUP"
		else
			rm -f "$PREWARM_FILE" 2>/dev/null || true
		fi
		json_error "prewarm_save_failed" "cannot commit prewarm settings"
		return 1
	fi
	[ -n "$PREWARM_BACKUP" ] && rm -f "$PREWARM_BACKUP" 2>/dev/null || true

	# Reply with the effective target: a cleared field resolves to the listener
	# derived from config.yaml, so the UI can show exactly what will be used.
	[ "$CLEAR_PROTOCOL" = "1" ] && PROTOCOL_VALUE=auto
	[ "$CLEAR_SERVER" = "1" ] && SERVER_VALUE="$PREWARM_LISTENER_SERVER"
	[ "$CLEAR_PORT" = "1" ] && PORT_VALUE="$PREWARM_LISTENER_PORT"
	printf '{'
	printf '"ok":true,'
	printf '"enabled":'
	json_bool "$ENABLED_VALUE"
	printf ',"warm_keeper":'
	json_bool "$WARM_KEEPER_VALUE"
	printf ',"protocol":'
	json_string "$PROTOCOL_VALUE"
	printf ',"server":'
	json_string "$SERVER_VALUE"
	printf ',"port":'
	json_string "$PORT_VALUE"
	printf ',"interval":'
	json_string "$INTERVAL_VALUE"
	printf '}\n'
}

emit_prewarm_run() {
	if [ ! -x "$PREWARM_BIN" ]; then
		json_error "prewarm_unavailable" "prewarm helper is not installed"
		return 1
	fi
	# C3: report missing helper dependencies as structured errors instead of
	# an empty reply or a generic failure. dig is the only DNS client used by
	# the prewarmer; it comes from the hard bind-dig package dependency.
	require_commands mktemp awk sort wc find logger dig || return 1
	if ! PREWARM_OUTPUT="$("$PREWARM_BIN" --once 2>&1)"; then
		case "$PREWARM_OUTPUT" in
			*dependency_missing*)
				json_error "dependency_missing" "${PREWARM_OUTPUT:-a prewarm dependency is missing}"
				;;
			*prewarm_lock_busy*)
				# Single-flight lock held by the daemon loop or the keeper:
				# a second manual pass would only double the upstream load.
				json_error "prewarm_busy" "another prewarm pass is already running"
				;;
			*)
				json_error "prewarm_run_failed" "${PREWARM_OUTPUT:-prewarm pass failed}"
				;;
		esac
		return 1
	fi
	# Parse the helper's summary line so the UI can display answered/total
	# instead of a bare ok:true. Missing fields fall back to 0/empty.
	PR_ANSWERED=0; PR_TOTAL=0; PR_FAILED=0; PR_PROTOCOL=""; PR_SERVER=""; PR_PORT=""
	PR_SUMMARY="$(printf '%s\n' "$PREWARM_OUTPUT" | sed -n 's/.*prewarm_summary: answered=\([0-9][0-9]*\) total=\([0-9][0-9]*\) failed=\([0-9][0-9]*\) protocol=\([a-z][a-z]*\) server=\([^ ]*\) port=\([^ ]*\).*/\1 \2 \3 \4 \5 \6/p' | tail -n 1)"
	if [ -n "$PR_SUMMARY" ]; then
		set -- $PR_SUMMARY
		PR_ANSWERED="${1:-0}"; PR_TOTAL="${2:-0}"; PR_FAILED="${3:-0}"
		PR_PROTOCOL="${4:-}"; PR_SERVER="${5:-}"; PR_PORT="${6:-}"
	fi
	printf '{"ok":true,"answered":%s,"total":%s,"failed":%s,"protocol":' "$PR_ANSWERED" "$PR_TOTAL" "$PR_FAILED"
	json_string "$PR_PROTOCOL"
	printf ',"server":'
	json_string "$PR_SERVER"
	printf ',"port":'
	json_string "$PR_PORT"
	printf '}\n'
}


# ===== DNS hijack (fw4 redirect: LAN :53 -> local OxiDNS listener) =====
# Source of truth is the oxidns_hijack* sections in /etc/config/firewall.

hijack_managed_sections() {
	for SECT in "$HIJACK_SECT_BOTH" "$HIJACK_SECT_UDP" "$HIJACK_SECT_TCP"; do
		if uci -q get "firewall.$SECT" >/dev/null 2>&1 && \
			[ "$(uci -q get "firewall.$SECT.name" 2>/dev/null || true)" = "$HIJACK_MARK" ]; then
			printf '%s\n' "$SECT"
		fi
	done
}

# fw4 treats a redirect without family as IPv4 unless explicitly "any".
hijack_family_covers_ipv6() {
	case "$(uci -q get "firewall.$1.family" 2>/dev/null || true)" in
		any | all | '*') return 0 ;;
		*4*) return 1 ;;
		*6*) return 0 ;;
		*) return 1 ;;
	esac
}

hijack_add_section() {
	SECT="$1"; PROTO="$2"; PORT="$3"
	uci -q set "firewall.$SECT=redirect" || return 1
	uci -q set "firewall.$SECT.name=$HIJACK_MARK" || return 1
	uci -q set "firewall.$SECT.src=lan" || return 1
	uci -q set "firewall.$SECT.proto=$PROTO" || return 1
	uci -q set "firewall.$SECT.family=any" || return 1
	uci -q set "firewall.$SECT.src_dport=53" || return 1
	uci -q set "firewall.$SECT.dest_port=$PORT" || return 1
	uci -q set "firewall.$SECT.target=DNAT" || return 1
}

hijack_firewall_reload() {
	if [ -x "$FIREWALL_INIT" ]; then
		"$FIREWALL_INIT" reload >/dev/null 2>&1
		return $?
	fi
	return 1
}

# Emit the status fields (caller wraps in {"ok":true,...}).
emit_hijack_status() {
	RELOADED="${1:-}"
	SECT_JSON=""; ENABLED=0; IPV6=0
	for SECT in $(hijack_managed_sections); do
		SECT_JSON="$SECT_JSON\"$SECT\","
		ENABLED=1
	done
	if [ "$ENABLED" = "1" ]; then
		IPV6=1
		for SECT in $(hijack_managed_sections); do
			if ! hijack_family_covers_ipv6 "$SECT"; then
				IPV6=0
				break
			fi
		done
	fi
	SECT_JSON="${SECT_JSON%,}"
	UDP_JSON="null"; [ -n "$DNS_UDP_PORT" ] && UDP_JSON="$DNS_UDP_PORT"
	TCP_JSON="null"; [ -n "$DNS_TCP_PORT" ] && TCP_JSON="$DNS_TCP_PORT"
	WARN_JSON="null"; [ "$RELOADED" = "0" ] && WARN_JSON='"firewall_reload_failed"'
	case "${HIJACK_PORT_MODE:-auto}" in
		manual) MODE_JSON='"manual"' ;;
		*) MODE_JSON='"auto"' ;;
	esac
	MANUAL_JSON="null"
	if [ "$MODE_JSON" = '"manual"' ]; then
		MP="$(hijack_port_of_listen "${HIJACK_PORT:-}" || true)"
		[ -n "$MP" ] && MANUAL_JSON="$MP"
	fi
	# Live listener status: UDP and TCP on the resolved target ports. A null
	# means the port could not be resolved; false means no live socket was
	# found (service stopped, not applied, or bind failure).
	LISTEN_UDP_JSON="null"; LISTEN_TCP_JSON="null"
	LISTEN_STATE="unknown"
	if [ -n "$DNS_UDP_PORT" ]; then
		if dns_port_listening_udp "$DNS_UDP_PORT"; then
			LISTEN_UDP_JSON="true"
		else
			LISTEN_UDP_JSON="false"
		fi
	fi
	if [ -n "$DNS_TCP_PORT" ]; then
		if dns_port_listening_tcp "$DNS_TCP_PORT"; then
			LISTEN_TCP_JSON="true"
		else
			LISTEN_TCP_JSON="false"
		fi
	fi
	if [ "$LISTEN_UDP_JSON" != "null" ] && [ "$LISTEN_TCP_JSON" != "null" ]; then
		if [ "$LISTEN_UDP_JSON" = "true" ] && [ "$LISTEN_TCP_JSON" = "true" ]; then
			LISTEN_STATE="listening"
		elif [ "$LISTEN_UDP_JSON" = "false" ] && [ "$LISTEN_TCP_JSON" = "false" ]; then
			LISTEN_STATE="not_listening"
		else
			LISTEN_STATE="partial"
		fi
	elif [ "$LISTEN_UDP_JSON" = "true" ] || [ "$LISTEN_TCP_JSON" = "true" ]; then
		LISTEN_STATE="partial"
	elif [ "$LISTEN_UDP_JSON" = "false" ] || [ "$LISTEN_TCP_JSON" = "false" ]; then
		LISTEN_STATE="not_listening"
	fi
	printf '"enabled":%s,"udp_port":%s,"tcp_port":%s,"port_mode":%s,"manual_port":%s,"ipv6":%s,"sections":[%s],"reloaded":%s,"warn":%s,"listening":{"udp":%s,"tcp":%s,"state":"%s"}}' \
		"$ENABLED" "$UDP_JSON" "$TCP_JSON" "$MODE_JSON" "$MANUAL_JSON" "$IPV6" "$SECT_JSON" "${RELOADED:-null}" "$WARN_JSON" \
		"$LISTEN_UDP_JSON" "$LISTEN_TCP_JSON" "$LISTEN_STATE"
}

emit_hijack_get() {
	if ! command -v uci >/dev/null 2>&1; then
		json_error "uci_unavailable" "uci command not found"
		return 1
	fi
	load_settings
	resolve_dns_ports || true
	printf '{"ok":true,'
	emit_hijack_status
	printf '\n'
}

# R6/R10: both UCI packages are changed in one transaction. A uci set or
# commit failure emits an error; a firewall reload failure keeps the committed
# state and is reported through the explicit `warn` field so the UI can tell
# the user the rules apply on the next reload/reboot.
hijack_save_apply() {
	if [ "$PORT_MODE" = "manual" ]; then
		uci -q set "oxidns.main.hijack_port_mode=manual" || return 1
		uci -q set "oxidns.main.hijack_port=$MANUAL_PORT" || return 1
	else
		uci_delete_if_present oxidns.main.hijack_port_mode || return 1
		uci_delete_if_present oxidns.main.hijack_port || return 1
	fi
	for SECT in $(hijack_managed_sections); do
		uci_delete_if_present "firewall.$SECT" || return 1
	done
	if [ "$ENABLED" = "1" ]; then
		if [ -n "$DNS_UDP_PORT" ] && [ "$DNS_UDP_PORT" = "$DNS_TCP_PORT" ]; then
			hijack_add_section "$HIJACK_SECT_BOTH" "tcp udp" "$DNS_UDP_PORT" || return 1
		else
			if [ -n "$DNS_UDP_PORT" ]; then
				hijack_add_section "$HIJACK_SECT_UDP" "udp" "$DNS_UDP_PORT" || return 1
			fi
			if [ -n "$DNS_TCP_PORT" ]; then
				hijack_add_section "$HIJACK_SECT_TCP" "tcp" "$DNS_TCP_PORT" || return 1
			fi
		fi
	fi
	return 0
}

emit_hijack_save() {
	INPUT="$(cat)"
	if ! command -v uci >/dev/null 2>&1; then
		json_error "uci_unavailable" "uci command not found"
		return 1
	fi
	load_settings
	ENABLED="$(input_bool enabled "$INPUT")"

	PORT_MODE="$(input_value port_mode "$INPUT")"
	PORT_INPUT="$(input_value port "$INPUT")"
	case "$PORT_MODE" in
		manual) ;;
		auto | '') PORT_MODE="auto" ;;
		*)
			json_error "invalid_port_mode" "port_mode must be auto or manual"
			return 1
			;;
	esac
	MANUAL_PORT=""
	if [ "$PORT_MODE" = "manual" ]; then
		MANUAL_PORT="$(hijack_port_of_listen "$PORT_INPUT" || true)"
		if [ -z "$MANUAL_PORT" ]; then
			json_error "invalid_hijack_port" "hijack port must be a number between 1 and 65535"
			return 1
		fi
	fi
	# Use the requested values directly instead of re-reading committed UCI;
	# this keeps the whole write in a single transaction.
	HIJACK_PORT_MODE="$PORT_MODE"
	HIJACK_PORT="$MANUAL_PORT"
	DNS_UDP_PORT=""; DNS_TCP_PORT=""
	if [ "$HIJACK_PORT_MODE" = "manual" ] || [ -r "$CONFIG_PATH" ]; then
		resolve_dns_ports || true
	fi
	if [ "$ENABLED" = "1" ] && [ -z "$DNS_UDP_PORT" ] && [ -z "$DNS_TCP_PORT" ]; then
		if [ "$HIJACK_PORT_MODE" = "manual" ]; then
			json_error "no_dns_listen" "manual hijack port is unusable"
		else
			json_error "no_dns_listen" "could not resolve a udp_server/tcp_server listen port from config.yaml"
		fi
		return 1
	fi

	if ! uci_transaction "oxidns firewall" hijack_save_apply; then
		json_error "hijack_save_failed" "failed to commit hijack settings"
		return 1
	fi
	# A reload failure is reported explicitly in the warn field; the UCI state
	# is still valid and can be applied by a later firewall restart.
	RELOADED=1
	hijack_firewall_reload || RELOADED=0
	printf '{"ok":true,'
	emit_hijack_status "$RELOADED"
	printf '\n'
}

# ===== API credentials (root-only file, no plaintext in UCI) =====
# Credential primitives live in the shared /usr/libexec/oxidns-auth loader
# (sourced above). Keep thin wrappers so the rpcd method names stay stable
# while there is exactly ONE implementation of validation, randomness and
# atomic same-directory writes -- the two copies had already started to drift
# on validation rules. If the library is missing the wrappers fail closed.
