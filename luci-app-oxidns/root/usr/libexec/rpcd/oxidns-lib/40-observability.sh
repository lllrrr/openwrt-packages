# shellcheck shell=sh
# API credentials, upstream/core probe, metrics, recorder, plugin API (C8)
credentials_write_file() {
	command -v auth_write_file >/dev/null 2>&1 && auth_write_file "$1" "$2"
}

credentials_valid_user() {
	command -v auth_valid_user >/dev/null 2>&1 && auth_valid_user "$1"
}

credentials_valid_pass() {
	command -v auth_valid_pass >/dev/null 2>&1 && auth_valid_pass "$1"
}

credentials_random_secret() {
	command -v auth_random_secret >/dev/null 2>&1 && auth_random_secret
}

credentials_random_user() {
	command -v auth_random_user >/dev/null 2>&1 && auth_random_user
}

credentials_masked_user() {
	[ -n "${1:-}" ] || { printf ''; return 0; }
	mu_out="$(printf '%s' "$1" | cut -c1)"
	mu_n=$((${#1} - 1))
	while [ "$mu_n" -gt 0 ]; do
		mu_out="${mu_out}•"
		mu_n=$((mu_n - 1))
	done
	printf '%s' "$mu_out"
}

config_api_tls() {
	[ -r "$CONFIG_PATH" ] || return 1
	awk '
		/^[^[:space:]#][^:]*:/ { top = $0; sub(/:.*/, "", top); second = "" }
		top == "api" && /^[[:space:]]+http:[[:space:]]*[^[:space:]#]/ { second = "short"; next }
		top == "api" && /^[[:space:]]+http:[[:space:]]*$/ { second = "http"; next }
		top == "api" && second == "http" && /^[[:space:]]+ssl:/ { print "1"; exit }
	' "$CONFIG_PATH"
}

emit_credentials_status() {
	load_settings
	load_api_credentials
	FILE_CONFIGURED=0
	# A usable pair needs BOTH values: the startup self-heal regenerates a
	# half-written file, so reporting a one-field file as configured made the
	# page believe credentials exist while the next boot replaced them.
	if [ "$AUTH_FILE_SAFE" = "1" ] && [ -n "$API_USER" ] && [ -n "$API_PASS" ]; then
		FILE_CONFIGURED=1
	fi
	SOURCE="none"
	[ "$FILE_CONFIGURED" = "1" ] && SOURCE="file"
	LISTEN="$(config_api_listen 2>/dev/null || true)"
	TLS="$(config_api_tls 2>/dev/null || true)"
	EXPOSED=0
	case "$LISTEN" in
		''|127.0.0.1:*|localhost:*|'[::1]:'*) EXPOSED=0 ;;
		*) EXPOSED=1 ;;
	esac
	[ "$EXPOSED" = "1" ] && [ -z "$TLS" ] || EXPOSED=0
	printf '{"ok":true,"configured":'
	json_bool "$FILE_CONFIGURED"
	# Additive diagnostic: a present, safe file with only one half present.
	if [ "$AUTH_FILE_SAFE" = "1" ] && { [ -n "$API_USER" ] || [ -n "$API_PASS" ]; } && [ "$FILE_CONFIGURED" != "1" ]; then
		printf ',"file_incomplete":true'
	else
		printf ',"file_incomplete":false'
	fi
	printf ',"source":'; json_string "$SOURCE"
	printf ',"user_masked":'; json_string "$(credentials_masked_user "$API_USER")"
	printf ',"auth_file":'; json_string "$AUTH_FILE"
	printf ',"file_present":'; json_bool "$AUTH_FILE_PRESENT"
	printf ',"file_safe":'; json_bool "$AUTH_FILE_SAFE"
	printf ',"file_mode":'; json_string "$AUTH_FILE_MODE"
	printf ',"api_listen":'; json_string "$LISTEN"
	printf ',"api_tls":'; if [ -n "$TLS" ]; then json_bool 1; else json_bool 0; fi
	printf ',"expose_warning":'; json_bool "$EXPOSED"
	if [ -n "${CRED_RESTART_STATUS:-}" ]; then
		printf ',"core_restart":'; json_string "$CRED_RESTART_STATUS"
		CRED_RESTART_STATUS=""
	fi
	printf '}\n'
}

# The running core receives the credential pair through procd's env table,
# which is fixed when the instance is created. Writing the file alone leaves
# rpcd (which reads the file on every call) and the core (still holding the
# previous env) disagreeing until a manual restart. Restart the service so
# procd rebuilds the instance env from the new file. When the service is not
# running the next start picks the file up anyway, so that is not an error.
# Sets CRED_RESTART_STATUS: not_installed | not_running | restarted | failed.
credentials_restart_core() {
	CRED_RESTART_STATUS="not_installed"
	CR_INIT="$(init_script)"
	[ -x "$CR_INIT" ] && [ -x "$OXIDNS_BIN" ] || return 0
	if ! service_running; then
		CRED_RESTART_STATUS="not_running"
		return 0
	fi
	if "$CR_INIT" restart >/dev/null 2>&1; then
		CRED_RESTART_STATUS="restarted"
		return 0
	fi
	CRED_RESTART_STATUS="failed"
	return 1
}

# `apply=true` issues a fresh pair atomically (write root-only file + restart
# the core so its procd env is rebuilt) and returns the plaintext ONCE in the
# same response. This avoids the old two-step generate -> set preview flow,
# where a copy failure or a dismissed dialog left the operator with no active
# credentials. Without `apply`, the method remains a pure preview generator for
# callers that want to supply their own username/password via credentials_set.
emit_credentials_generate() {
	INPUT="$(cat)"
	GU="$(credentials_random_user)"
	GP="$(credentials_random_secret)"
	[ -n "$GU" ] && [ -n "$GP" ] || {
		json_error "random_failed" "could not generate credentials"
		return 1
	}
	if [ "$(input_bool apply "$INPUT")" = "1" ]; then
		if ! credentials_write_file "$GU" "$GP"; then
			json_error "credentials_write_failed" "failed to write the root-only credential file"
			return 1
		fi
		CRED_RESTART_STATUS=""
		if ! credentials_restart_core; then
			json_error "credentials_rotate_failed" "the credential file was updated, but the OxiDNS service could not be restarted; restart it manually to revoke the old credentials"
			return 1
		fi
		printf '{"ok":true,"username":'; json_string "$GU"
		printf ',"password":'; json_string "$GP"
		printf ',"core_restart":'; json_string "$CRED_RESTART_STATUS"
		printf '}\n'
		return 0
	fi
	printf '{"ok":true,"username":'; json_string "$GU"
	printf ',"password":'; json_string "$GP"
	printf '}\n'
}

emit_credentials_set() {
	INPUT="$(cat)"
	CU="$(input_value username "$INPUT")"
	CP="$(input_value password "$INPUT")"
	if ! credentials_valid_user "$CU"; then
		json_error "invalid_credentials" "username must be 1-64 letters, digits, underscores or hyphens"
		return 1
	fi
	if ! credentials_valid_pass "$CP"; then
		json_error "invalid_credentials" "password must be 8-256 printable characters without spaces, quotes or backslash"
		return 1
	fi
	if ! credentials_write_file "$CU" "$CP"; then
		json_error "credentials_write_failed" "failed to write the root-only credential file"
		return 1
	fi
	CRED_RESTART_STATUS=""
	credentials_restart_core || true
	emit_credentials_status
}

emit_credentials_reveal() {
	load_api_credentials
	# Never hand out half a pair: a complete pair is what the core and the
	# startup self-heal require, and a truncated file is not usable.
	if [ "$AUTH_FILE_SAFE" != "1" ] || [ -z "$API_USER" ] || [ -z "$API_PASS" ]; then
		if [ "$AUTH_FILE_SAFE" = "1" ] && { [ -n "$API_USER" ] || [ -n "$API_PASS" ]; }; then
			json_error "credentials_incomplete" "the credential file is incomplete; save a new pair"
		else
			json_error "credentials_missing" "no credential file is configured"
		fi
		return 1
	fi
	printf '{"ok":true,"username":'; json_string "$API_USER"
	printf ',"password":'; json_string "$API_PASS"
	printf '}\n'
}

# Revocation primitive for the built-in WebUI / management API credentials.
# Deleting the file was never a real revocation: the boot self-heal would
# generate a new pair on the next start and the running core kept its old
# procd env until then. Rotate instead: write a fresh pair atomically, restart
# the service so the core env is rebuilt, then report the new status. There is
# no UCI credential key any more, so nothing else needs cleaning up.
emit_credentials_rotate() {
	RU="$(credentials_random_user)"
	RP="$(credentials_random_secret)"
	[ -n "$RU" ] && [ -n "$RP" ] || {
		json_error "random_failed" "could not generate credentials"
		return 1
	}
	if ! credentials_write_file "$RU" "$RP"; then
		json_error "credentials_write_failed" "failed to write the root-only credential file"
		return 1
	fi
	CRED_RESTART_STATUS=""
	if ! credentials_restart_core; then
		json_error "credentials_rotate_failed" "the credential file was updated, but the OxiDNS service could not be restarted; restart it manually to revoke the old credentials"
		return 1
	fi
	emit_credentials_status
}

# ===== Upstream DNS probe =====
config_upstreams() {
	[ -r "$CONFIG_PATH" ] || return 1
	# Each entry under `upstreams:` may open with any of its keys. The
	# documented form for a named upstream is `- tag: ...` followed by
	# `addr:`, and the earlier parser only recognised `- addr:` -- so every
	# named upstream (the whole CN/abroad groups) was dropped and the probe
	# listed just the untagged leftovers such as forward_internal, i.e. the
	# LAN resolver. Track the dash indent instead of the first key.
	awk '
	function indent(s,   i) { i = 0; while (substr(s, i + 1, 1) == " ") i++; return i }
	function clean(s) {
		sub(/^[[:space:]]*(-[[:space:]]*)?(addr:|bootstrap:|dial_addr:|tag:|type:)[[:space:]]*/, "", s)
		sub(/[[:space:]]*(#.*)?$/, "", s)
		gsub(/^"/, "", s); gsub(/"$/, "", s)
		gsub(/^\047/, "", s); gsub(/\047$/, "", s)
		return s
	}
	# Value of `key:` on one line, for `- key: v`, quoted values and flow
	# style ("- { tag: x, addr: y }"). A bare index() would also match
	# `dial_addr:`, hence the leading boundary.
	function kv(s, key,   v) {
		if (!match(s, "(^|[^A-Za-z0-9_-])" key ":")) return ""
		v = substr(s, RSTART + RLENGTH)
		sub(/[[:space:]]*[,}].*$/, "", v)
		sub(/^[[:space:]]+/, "", v)
		return clean(v)
	}
	/^[^[:space:]#][^:]*:/ {
		top = $0; sub(/:.*/, "", top)
		tag = ""; in_args = 0; in_up = 0; cur = 0; pin = -1; uin = -1
		next
	}
	top != "plugins" { next }
	/^[[:space:]]*#/ { next }
	/^[[:space:]]*-([[:space:]]|$)/ {
		ind = indent($0)
		if (in_up && (uin < 0 || ind >= uin)) {
			if (uin < 0) uin = ind
			n++; cur = n; ptag[n] = tag; utag[n] = ""
			addrs[n] = ""; boots[n] = ""; dials[n] = ""
			utag[cur] = kv($0, "tag")
			addrs[cur] = kv($0, "addr")
			boots[cur] = kv($0, "bootstrap")
			dials[cur] = kv($0, "dial_addr")
			next
		}
		# Anything at the plugin indent starts a new plugin; deeper dashes
		# belong to its args (sequence steps, file lists, ...).
		tag = kv($0, "tag"); in_args = 0; in_up = 0; cur = 0
		pin = ind; uin = -1
		next
	}
	in_up && cur > 0 {
		if (match($0, /^[[:space:]]*addr:/)) { addrs[cur] = kv($0, "addr"); next }
		if (match($0, /^[[:space:]]*bootstrap:/)) { boots[cur] = kv($0, "bootstrap"); next }
		if (match($0, /^[[:space:]]*dial_addr:/)) { dials[cur] = kv($0, "dial_addr"); next }
		if (match($0, /^[[:space:]]*tag:/)) { utag[cur] = kv($0, "tag"); next }
		next
	}
	/^[[:space:]]*args:/ { in_args = 1; next }
	in_args && /^[[:space:]]*upstreams:/ { in_up = 1; uin = -1; next }
	END {
		# Four columns: tag, addr, bootstrap, dial_addr. The core probe needs
		# dial_addr because the config pins the connection IP while keeping
		# the hostname for TLS SNI; probing the hostname alone is a different
		# test and can fail even when the pinned path works.
		# Unit separator, not a tab: tab is IFS whitespace, so `read` would
		# collapse an empty bootstrap and shift dial_addr into the wrong
		# variable on upstreams that only pin a connection IP.
		for (i = 1; i <= n; i++)
			if (addrs[i] != "")
				print ((utag[i] != "") ? ptag[i] "/" utag[i] : ptag[i]) \
					sprintf("%c", 31) addrs[i] sprintf("%c", 31) \
					boots[i] sprintf("%c", 31) dials[i]
	}
	' "$CONFIG_PATH"
}

parse_upstream_addr() {
	pa_addr="$1"
	case "$pa_addr" in
		udp://*) pa_scheme="udp"; pa_rest="${pa_addr#udp://}" ;;
		tcp://*) pa_scheme="tcp"; pa_rest="${pa_addr#tcp://}" ;;
		tls://*) pa_scheme="tls"; pa_rest="${pa_addr#tls://}" ;;
		http://*) pa_scheme="http"; pa_rest="${pa_addr#http://}" ;;
		https://*) pa_scheme="https"; pa_rest="${pa_addr#https://}" ;;
		quic://*) pa_scheme="quic"; pa_rest="${pa_addr#quic://}" ;;
		h3://*) pa_scheme="h3"; pa_rest="${pa_addr#h3://}" ;;
		socks5://*) pa_scheme="socks5"; pa_rest="${pa_addr#socks5://}" ;;
		socks5h://*) pa_scheme="socks5"; pa_rest="${pa_addr#socks5h://}" ;;
		*) pa_scheme="udp"; pa_rest="$pa_addr" ;;
	esac
	pa_hostport="${pa_rest%%/*}"
	case "$pa_hostport" in
		*:*) pa_host="${pa_hostport%:*}"; pa_port="${pa_hostport##*:}" ;;
		*)
			pa_host="$pa_hostport"
			case "$pa_scheme" in
				tls|quic) pa_port="853" ;;
				http) pa_port="80" ;;
				https|h3) pa_port="443" ;;
				*) pa_port="53" ;;
			esac
			;;
	esac
	pa_host="${pa_host#[}"
	pa_host="${pa_host%]}"
	case "$pa_host" in
		''|-*|.*|*..*|*[!A-Za-z0-9._-]*) return 1 ;;
	esac
	case "$pa_port" in
		''|*[!0-9]*) return 1 ;;
	esac
	[ "$pa_port" -ge 1 ] && [ "$pa_port" -le 65535 ] || return 1
	printf '%s\t%s\t%s\n' "$pa_scheme" "$pa_host" "$pa_port"
}

# The core speaks every transport that can appear in config.yaml and probes it
# through the same stack that carries real traffic: same TLS/QUIC client, same
# per-upstream `bootstrap`, same outbound profile. dig cannot: BIND has no QUIC
# client at all and only learned DoH in 9.18 (needs --enable-doh). So DoQ/DoH3
# are probed by the core, and a dig failure that may be a client limitation
# rather than a dead upstream is re-checked by it as well.
core_probe_bin() {
	if [ -x "$OXIDNS_BIN" ]; then
		printf '%s\n' "$OXIDNS_BIN"
		return 0
	fi
	if [ -x "$PERSIST_BIN" ]; then
		printf '%s\n' "$PERSIST_BIN"
		return 0
	fi
	return 1
}

# One field out of the core's --json report. jsonfilter prints the raw value
# with no quotes, so absent and null fields have to become "" here -- a literal
# "null" would otherwise be rendered as a TTL or a latency.
probe_json_field() {
	[ -s "$1" ] || return 0
	command -v jsonfilter >/dev/null 2>&1 || return 0
	pj_value="$(jsonfilter -i "$1" -e "$2" 2>/dev/null | head -n 1)"
	case "$pj_value" in
		null|'') return 0 ;;
	esac
	printf '%s\n' "$pj_value"
}

# --bootstrap takes a literal ip[:port] and refuses anything else, while
# configs in the wild carry "223.5.5.5", "223.5.5.5:53" and, in older files,
# a full URL. Normalise what can be normalised and let the system resolver
# handle the rest instead of failing the whole probe.
normalize_bootstrap_addr() {
	nba_addr="$1"
	case "$nba_addr" in
		'') ;;
		*://*) ;;
		\[*\]:*) printf '%s\n' "$nba_addr" ;;
		*:*:*) ;;
		*:*) printf '%s\n' "$nba_addr" ;;
		*) printf '%s\n' "$nba_addr:53" ;;
	esac
}

# Only feed a literal IP to --dial-addr: it is a connection target, never a
# hostname, and the CLI rejects anything else. Rejecting shell metacharacters
# here also keeps the argument safe when rpcd runs under a minimal ash.
valid_dial_addr() {
	vda_addr="$1"
	[ -n "$vda_addr" ] || return 1
	[ "${#vda_addr}" -le 64 ] || return 1
	case "$vda_addr" in
		*[!]0-9A-Fa-f:.]*) return 1 ;;
	esac
	return 0
}

# Probe one upstream with the core itself.
# Sets cp_status (ok|error), cp_rcode, cp_count, cp_ms, cp_ip and cp_detail.
# Returns 0 when the probe ran (whatever it concluded), 2 when no core binary is
# installed, 3 when the installed core predates the `probe` subcommand
# (OxiDNS 1.7.1) and 1 on a local failure such as a missing temporary file.
core_probe_upstream() {
	cp_addr="$1"
	cp_boot="$2"
	cp_qname="$3"
	cp_qtype="$4"
	cp_dial="$5"
	cp_status="error"
	cp_rcode=""
	cp_count=""
	cp_ms=""
	cp_ip=""
	cp_detail=""
	cp_bin="$(core_probe_bin)" || return 2
	if ! command -v jsonfilter >/dev/null 2>&1; then
		cp_detail="jsonfilter is not installed"
		return 1
	fi
	cp_tmp="$(mktemp "$TMP_ROOT/oxidns-core-probe.XXXXXX" 2>/dev/null)" || {
		cp_detail="cannot create a temporary file"
		return 1
	}
	cp_bs="$(normalize_bootstrap_addr "$cp_boot")"
	set -- probe upstream "$cp_addr" \
		--qname "$cp_qname" --qtype "$cp_qtype" \
		--timeout 5s --serial-samples 1 \
		--pipeline-concurrency 1 --pipeline-rounds 1 --json
	if [ -n "$cp_bs" ]; then
		set -- "$@" --bootstrap "$cp_bs"
	fi
	if [ -n "$cp_dial" ] && valid_dial_addr "$cp_dial"; then
		set -- "$@" --dial-addr "$cp_dial"
	fi
	if "$cp_bin" "$@" >"$cp_tmp" 2>"$cp_tmp.err"; then
		cp_rc=0
	else
		cp_rc=$?
	fi
	cp_verdict="$(probe_json_field "$cp_tmp" '@.serial.verdict')"
	if [ "$cp_rc" -ne 0 ] && [ -z "$cp_verdict" ]; then
		cp_msg="$(tr -d '\r' <"$cp_tmp.err" 2>/dev/null |
			grep -m1 -v '^[[:space:]]*$' | cut -c1-200)"
		case "$cp_msg" in
			*'unrecognized subcommand'*|*'unexpected argument'*)
				rm -f "$cp_tmp" "$cp_tmp.err" 2>/dev/null || true
				return 3
				;;
			# 1.7.1 panics (divide by zero) when the upstream host cannot be
			# resolved, so a crash must not be reported as a dead upstream.
			*panicked*)
				cp_detail="the core probe crashed while resolving the upstream host"
				;;
			*)
				cp_detail="${cp_msg:-the core probe failed}"
				;;
		esac
		rm -f "$cp_tmp" "$cp_tmp.err" 2>/dev/null || true
		return 0
	fi
	cp_rcode="$(probe_json_field "$cp_tmp" '@.serial.results[0].rcode')"
	cp_count="$(probe_json_field "$cp_tmp" '@.serial.results[0].answer_count')"
	cp_ms="$(probe_json_field "$cp_tmp" '@.serial.average_latency_ms')"
	cp_ip="$(probe_json_field "$cp_tmp" '@.target.resolved_ip')"
	cp_msg="$(probe_json_field "$cp_tmp" '@.serial.results[0].error')"
	cp_reserr="$(probe_json_field "$cp_tmp" '@.target.resolution_error')"
	rm -f "$cp_tmp" "$cp_tmp.err" 2>/dev/null || true
	case "$cp_ms" in ''|*[!0-9]*) cp_ms="" ;; esac
	case "$cp_count" in ''|*[!0-9]*) cp_count="" ;; esac
	if [ "$cp_verdict" = "reachable" ]; then
		cp_status="ok"
		cp_detail="core probe: ${cp_count:-?} answer(s)"
		if [ -n "$cp_ip" ]; then
			cp_detail="$cp_detail via $cp_ip"
		fi
		cp_detail="$cp_detail (counts only)"
	else
		cp_status="error"
		if [ -n "$cp_msg" ]; then
			cp_detail="$cp_msg"
		elif [ -n "$cp_reserr" ]; then
			cp_detail="cannot resolve the upstream host: $cp_reserr"
		else
			cp_detail="the core probe returned no parsable verdict"
		fi
	fi
	return 0
}

# Probe an upstream with dig. Sets dp_status (ok|error|unsupported|missing) and
# dp_out, the diagnostic output the answer/TTL/latency columns are read from.
dig_probe() {
	dp_scheme="$1"
	dp_host="$2"
	dp_port="$3"
	dp_addr="$4"
	dp_qname="$5"
	dp_qtype="$6"
	dp_status="ok"
	dp_out=""
	if ! command -v dig >/dev/null 2>&1; then
		dp_status="missing"
		return 0
	fi
	case "$dp_scheme" in
		https)
			# +https=<path> (BIND >= 9.18 built with --enable-doh). The path
			# is part of the endpoint, so it comes from the configured URL;
			# a query string only ever carries the GET-encoded message.
			dp_path="/dns-query"
			dp_rest="${dp_addr#https://}"
			case "$dp_rest" in
				*/*) dp_path="/${dp_rest#*/}" ;;
			esac
			dp_path="${dp_path%%\?*}"
			[ -n "$dp_path" ] || dp_path="/dns-query"
			if dp_out="$(dig +https="$dp_path" "@$dp_host" -p "$dp_port" \
				"$dp_qname" "$dp_qtype" +time=2 +tries=1 \
				+comments +answer +stats 2>&1)"; then
				dp_status="ok"
			else
				dp_status="error"
			fi
			case "$dp_out" in
				*'unrecognized option'*|*'Bad option'*|*'invalid option'*|*'unknown option'*)
					dp_status="unsupported" ;;
			esac
			;;
		tls|tcp)
			dp_flag="+tls"
			[ "$dp_scheme" = "tcp" ] && dp_flag="+tcp"
			if dp_out="$(dig "@$dp_host" -p "$dp_port" "$dp_flag" \
				"$dp_qname" "$dp_qtype" +time=2 +tries=1 \
				+comments +answer +stats 2>&1)"; then
				dp_status="ok"
			else
				dp_status="error"
			fi
			case "$dp_out" in
				*'unrecognized option'*|*'illegal option'*|*'Bad option'*|*'unknown option'*)
					dp_status="unsupported" ;;
			esac
			;;
		*)
			if dp_out="$(dig "@$dp_host" -p "$dp_port" \
				"$dp_qname" "$dp_qtype" +time=2 +tries=1 \
				+comments +answer +stats 2>&1)"; then
				dp_status="ok"
			else
				dp_status="error"
			fi
			;;
	esac
	return 0
}

probe_upstream_one() {
	pu_tag="$1"
	pu_addr="$2"
	pu_boot="$3"
	pu_qname="$4"
	pu_qtype="$5"
	pu_dial="$6"
	pu_status="ok"
	pu_rcode=""
	pu_answer=""
	pu_ttl=""
	pu_ms=""
	pu_detail=""
	pu_scheme=""
	pu_host=""
	pu_port=""
	pu_via=""
	pu_dp_status=""
	pu_dp_out=""
	pu_core_rc=2
	pu_use_core=0

	pu_parsed="$(parse_upstream_addr "$pu_addr" || true)"
	if [ -n "$pu_parsed" ]; then
		pu_scheme="$(printf '%s\n' "$pu_parsed" | cut -f1)"
		pu_host="$(printf '%s\n' "$pu_parsed" | cut -f2)"
		pu_port="$(printf '%s\n' "$pu_parsed" | cut -f3)"
	fi

	case "$pu_scheme" in
		udp|tcp|tls|https)
			dig_probe "$pu_scheme" "$pu_host" "$pu_port" "$pu_addr" \
				"$pu_qname" "$pu_qtype"
			pu_dp_status="$dp_status"
			pu_dp_out="$dp_out"
			case "$pu_dp_status" in
				ok) pu_via="dig" ;;
				unsupported|missing)
					pu_via=""
					pu_use_core=1
					;;
				*)
					pu_via="dig"
					# A literal address that failed is a real failure: the
					# core would only time out on the same socket. A hostname
					# is different -- dig resolves it through the router's own
					# resolver and cannot use the per-upstream bootstrap or the
					# core's outbound profile, so its verdict is suspect.
					pu_host_is_literal=0
					case "$pu_host" in
						*:*) pu_host_is_literal=1 ;;
						*[!0-9.]*) pu_host_is_literal=0 ;;
						*) pu_host_is_literal=1 ;;
					esac
					case "$pu_dp_out" in
						*"couldn't get address"*) pu_via=""; pu_use_core=1 ;;
					esac
					case "$pu_scheme" in
						tls|https)
							if [ "$pu_host_is_literal" = "0" ]; then
								pu_via=""
								pu_use_core=1
							fi
							;;
					esac
					;;
			esac
			;;
		quic|h3)
			pu_use_core=1
			;;
	esac

	if [ "$pu_use_core" = "1" ]; then
		pu_core_rc=0
		core_probe_upstream "$pu_addr" "$pu_boot" "$pu_qname" "$pu_qtype" \
			"$pu_dial" || pu_core_rc=$?
		if [ "$pu_core_rc" = "0" ]; then
			pu_via="core"
			pu_status="$cp_status"
			pu_rcode="$cp_rcode"
			pu_ms="$cp_ms"
			pu_detail="$cp_detail"
			if [ "$pu_status" = "ok" ] && [ "$pu_dp_status" = "error" ]; then
				# Never hide the disagreement: the core reached an upstream
				# that dig could not, so say why dig gave up.
				pu_dig_reason="$(printf '%s\n' "$pu_dp_out" |
					grep -m1 -v '^[[:space:]]*$' | cut -c1-120)"
				pu_detail="$pu_detail; dig said: ${pu_dig_reason:-failed}"
			fi
		fi
	fi

	# The core could not run at all (not installed, too old, no temporary file).
	# A verdict dig did reach is still worth more than "unsupported".
	if [ -z "$pu_via" ]; then
		case "$pu_dp_status" in
			ok|error) pu_via="dig" ;;
		esac
	fi

	if [ -z "$pu_via" ]; then
		pu_status="unsupported"
		case "$pu_scheme" in
			'')
				pu_detail="upstream address could not be parsed"
				;;
			socks5)
				pu_detail="socks5:// entries are proxy settings, not DNS endpoints"
				;;
			http)
				pu_detail="the core only accepts https:// for DoH, so http:// cannot be probed"
				;;
			*)
				case "$pu_core_rc" in
					2)
						pu_detail="dig cannot probe $pu_scheme and the core is not installed"
						;;
					3)
						pu_detail="dig cannot probe $pu_scheme and the installed core has no probe command (OxiDNS 1.7.1 or newer is required)"
						;;
					*)
						pu_detail="${cp_detail:-dig cannot probe $pu_scheme upstreams}"
						;;
				esac
				;;
		esac
	elif [ "$pu_via" = "dig" ]; then
		if [ "$pu_dp_status" = "error" ]; then
			pu_status="error"
		fi
		pu_rcode="$(printf '%s\n' "$pu_dp_out" | awk '/status:/ { for (i = 1; i <= NF; i++) if ($i == "status:") { v = $(i+1); sub(/,$/, "", v); print v; exit } }')"
		pu_ms="$(printf '%s\n' "$pu_dp_out" | awk '/Query time:/ { print $4; exit }')"
		pu_answer="$(printf '%s\n' "$pu_dp_out" | awk -v qt="$pu_qtype" '$4 == qt { print $5; exit }')"
		pu_ttl="$(printf '%s\n' "$pu_dp_out" | awk -v qt="$pu_qtype" '$4 == qt { print $2; exit }')"
		case "$pu_ms" in ''|*[!0-9]*) pu_ms="" ;; esac
		case "$pu_ttl" in ''|*[!0-9]*) pu_ttl="" ;; esac
		if [ "$pu_status" = "ok" ] && [ -z "$pu_rcode" ]; then
			pu_status="error"
		fi
		if [ "$pu_status" = "error" ]; then
			pu_detail="$(printf '%s\n' "$pu_dp_out" | tr '\n' ' ' | cut -c1-200)"
		fi
	fi

	printf '{"tag":'; json_string "$pu_tag"
	printf ',"addr":'; json_string "$pu_addr"
	printf ',"scheme":'; json_string "$pu_scheme"
	printf ',"host":'; json_string "$pu_host"
	printf ',"port":'; json_string "$pu_port"
	printf ',"bootstrap":'; json_string "$pu_boot"
	printf ',"dial_addr":'; json_string "$pu_dial"
	printf ',"status":'; json_string "$pu_status"
	printf ',"rcode":'; json_string "$pu_rcode"
	printf ',"answer":'; json_string "$pu_answer"
	printf ',"ttl":'; json_string "$pu_ttl"
	printf ',"latency_ms":'; json_string "$pu_ms"
	printf ',"detail":'; json_string "$pu_detail"
	printf ',"via":'; json_string "$pu_via"
	printf ',"raw":'; json_string "$pu_dp_out"
	printf '}'
}

emit_upstream_probe() {
	INPUT="$(cat)"
	QUERY_NAME="$(input_value qname "$INPUT")"
	[ -n "$QUERY_NAME" ] || QUERY_NAME="example.com"
	QUERY_TYPE="$(input_value qtype "$INPUT")"
	[ -n "$QUERY_TYPE" ] || QUERY_TYPE="A"
	case "$QUERY_NAME" in
		''|-*|.*|*..*|*[!A-Za-z0-9.-]*) json_error "invalid_query" "qname must contain only letters, digits, dots and hyphens"; return 1 ;;
	esac
	[ "${#QUERY_NAME}" -le 253 ] || { json_error "invalid_query" "qname is too long"; return 1; }
	case "$QUERY_TYPE" in
		A|AAAA) ;;
		*) json_error "invalid_query" "qtype must be A or AAAA"; return 1 ;;
	esac
	load_settings
	UP_TMP="$(mktemp "$TMP_ROOT/oxidns-upstreams.XXXXXX" 2>/dev/null)" || {
		json_error "temp_unavailable" "cannot create a temporary file"
		return 1
	}
	config_upstreams > "$UP_TMP" 2>/dev/null || true
	UP_TOTAL="$(wc -l < "$UP_TMP" 2>/dev/null | awk '{ print $1 + 0 }')"
	UP_TRUNCATED=0
	[ "$UP_TOTAL" -gt 12 ] && UP_TRUNCATED=1
	printf '{"ok":true,"qname":'; json_string "$QUERY_NAME"
	printf ',"qtype":'; json_string "$QUERY_TYPE"
	printf ',"total":%s' "$UP_TOTAL"
	printf ',"limit":12'
	printf ',"truncated":'; json_bool "$UP_TRUNCATED"
	printf ',"upstreams":['
	up_first=1
	sed -n '1,12p' "$UP_TMP" | while IFS="$(printf '\037')" read -r up_tag up_addr up_boot up_dial; do
		[ -n "$up_addr" ] || continue
		[ "$up_first" = "1" ] || printf ','
		up_first=0
		probe_upstream_one "$up_tag" "$up_addr" "$up_boot" "$QUERY_NAME" \
			"$QUERY_TYPE" "$up_dial"
	done
	printf ']}\n'
	rm -f "$UP_TMP" 2>/dev/null || true
}

# ===== Full probe with the core itself =====
# `upstream_probe` above starts with dig and only falls back to the core;
# this path deliberately always uses `oxidns probe upstream`, so DoQ/DoH3 are
# tested by the same client that carries traffic and every row carries the
# core's serial verdict, pipeline verdict, target resolution and recommendation.
valid_upstream_addr() {
	vua_addr="$1"
	[ -n "$vua_addr" ] || return 1
	[ "${#vua_addr}" -le 512 ] || return 1
	case "$vua_addr" in
		-*|*..*) return 1 ;;
	esac
	printf '%s' "$vua_addr" | grep -Eq '^[A-Za-z0-9._:/?=&%+@~-]+$'
}

valid_bootstrap_addr() {
	vba_addr="$1"
	[ -n "$vba_addr" ] || return 1
	[ "${#vba_addr}" -le 128 ] || return 1
	case "$vba_addr" in
		-*|*..*) return 1 ;;
	esac
	printf '%s' "$vba_addr" | grep -Eq '^[A-Za-z0-9._:-]+$'
}

valid_outbound_name() {
	von_name="$1"
	[ -n "$von_name" ] || return 1
	[ "${#von_name}" -le 32 ] || return 1
	case "$von_name" in
		*[!A-Za-z0-9_-]*) return 1 ;;
	esac
	return 0
}

# Run one core probe attempt, parsing its --json report into cpa_* globals.
# $1 addr, $2 report file, $3 stderr file, $4 qname, $5 qtype, $6 timeout,
# $7 bootstrap, $8 dial_addr, $9 outbound, ${10} use_dial (1|0).
# cpa_fatal=1 means the CLI itself could not run (no probe command / crash).
core_probe_full_attempt() {
	cpa_addr="$1"; cpa_tmp="$2"; cpa_err="$3"; cpa_qname="$4"; cpa_qtype="$5"
	cpa_timeout="$6"; cpa_bs="$7"; cpa_dial="$8"; cpa_out="$9"; cpa_use_dial="${10}"
	cpa_fatal=0
	cpa_fatal_detail=""
	cpa_verdict=""; cpa_ms=""; cpa_pipe_ms=""; cpa_pipe_verdict=""
	cpa_pipe_applicable=""; cpa_pipe_success=""; cpa_pipe_total=""
	cpa_pipe_timeout=""; cpa_pipe_mismatch=""; cpa_rcode=""; cpa_count=""
	cpa_result_error=""; cpa_proto=""; cpa_server=""; cpa_port=""
	cpa_ip=""; cpa_source=""; cpa_reserr=""; cpa_rec=""
	set -- probe upstream "$cpa_addr" \
		--qname "$cpa_qname" --qtype "$cpa_qtype" \
		--timeout "$cpa_timeout" --serial-samples 1 \
		--pipeline-concurrency 4 --pipeline-rounds 1 --json
	if [ -n "$cpa_out" ]; then
		set -- "$@" -c "$CONFIG_PATH" --outbound "$cpa_out"
	fi
	if [ -n "$cpa_bs" ]; then
		set -- "$@" --bootstrap "$cpa_bs"
	fi
	if [ "$cpa_use_dial" = "1" ] && [ -n "$cpa_dial" ] && valid_dial_addr "$cpa_dial"; then
		set -- "$@" --dial-addr "$cpa_dial"
	fi
	if "$(core_probe_bin)" "$@" >"$cpa_tmp" 2>"$cpa_err"; then
		cpa_rc=0
	else
		cpa_rc=$?
	fi
	cpa_verdict="$(probe_json_field "$cpa_tmp" '@.serial.verdict')"
	if [ "$cpa_rc" -ne 0 ] && [ -z "$cpa_verdict" ]; then
		cpa_msg="$(tr -d '\r' <"$cpa_err" 2>/dev/null |
			grep -m1 -v '^[[:space:]]*$' | cut -c1-200 || true)"
		case "$cpa_msg" in
			*'unrecognized subcommand'*|*'unexpected argument'*)
				cpa_fatal_detail="the installed core has no probe command (OxiDNS 1.7.1 or newer is required)" ;;
			*panicked*)
				cpa_fatal_detail="the core probe crashed while resolving the upstream host" ;;
			*) cpa_fatal_detail="${cpa_msg:-the core probe failed}" ;;
		esac
		cpa_fatal=1
		return "$cpa_rc"
	fi
	cpa_ms="$(probe_json_field "$cpa_tmp" '@.serial.average_latency_ms')"
	cpa_pipe_ms="$(probe_json_field "$cpa_tmp" '@.pipeline.average_latency_ms')"
	cpa_pipe_verdict="$(probe_json_field "$cpa_tmp" '@.pipeline.verdict')"
	cpa_pipe_applicable="$(probe_json_field "$cpa_tmp" '@.pipeline.applicable')"
	cpa_pipe_success="$(probe_json_field "$cpa_tmp" '@.pipeline.success_count')"
	cpa_pipe_total="$(probe_json_field "$cpa_tmp" '@.pipeline.total_queries')"
	cpa_pipe_timeout="$(probe_json_field "$cpa_tmp" '@.pipeline.timeout_count')"
	cpa_pipe_mismatch="$(probe_json_field "$cpa_tmp" '@.pipeline.mismatch_count')"
	cpa_rcode="$(probe_json_field "$cpa_tmp" '@.serial.results[0].rcode')"
	cpa_count="$(probe_json_field "$cpa_tmp" '@.serial.results[0].answer_count')"
	cpa_result_error="$(probe_json_field "$cpa_tmp" '@.serial.results[0].error')"
	cpa_proto="$(probe_json_field "$cpa_tmp" '@.target.protocol')"
	cpa_server="$(probe_json_field "$cpa_tmp" '@.target.server_name')"
	cpa_port="$(probe_json_field "$cpa_tmp" '@.target.port')"
	cpa_ip="$(probe_json_field "$cpa_tmp" '@.target.resolved_ip')"
	cpa_source="$(probe_json_field "$cpa_tmp" '@.target.resolution_source')"
	cpa_reserr="$(probe_json_field "$cpa_tmp" '@.target.resolution_error')"
	cpa_rec="$(probe_json_field "$cpa_tmp" '@.recommendation' | cut -c1-300)"
	return 0
}

# Emit one JSON row from the core's --json report. No human text on stdout:
# the caller concatenates these rows into an array.
core_probe_full_one() {
	cf_addr="$1"; cf_tag="$2"; cf_dial="$3"; cf_boot="$4"
	cf_out="$5"; cf_qname="$6"; cf_qtype="$7"
	cf_timeout="${8:-5s}"
	# A shell function has no locals here: reset every field so a failed row
	# cannot inherit the previous upstream's verdict.
	cf_status="error"; cf_detail=""
	cf_serial_verdict=""; cf_pipe_verdict=""; cf_pipe_applicable=""
	cf_pipe_success=""; cf_pipe_total=""; cf_pipe_timeout=""; cf_pipe_mismatch=""
	cf_ms=""; cf_pipe_ms=""; cf_rcode=""; cf_count=""; cf_rec=""
	cf_proto=""; cf_server=""; cf_port=""; cf_ip=""; cf_source=""
	cf_fallback=""; cf_answer_ips=""; cf_answer_ttl=""; cf_report="null"
	case "$cf_timeout" in
		''|*[!0-9s]*) cf_timeout="5s" ;;
	esac
	cf_tmp="$(mktemp "$TMP_ROOT/oxidns-core-full.XXXXXX" 2>/dev/null)" || return 1
	cf_bs="$(normalize_bootstrap_addr "$cf_boot")"
	core_probe_full_attempt "$cf_addr" "$cf_tmp" "$cf_tmp.err" \
		"$cf_qname" "$cf_qtype" "$cf_timeout" "$cf_bs" "$cf_dial" "$cf_out" 1
	# A pinned IP can be stale while the hostname still answers. On a timeout,
	# retry once without dial_addr so bootstrap/system resolution gets a say.
	# The UI reports the fallback explicitly instead of hiding the difference.
	if [ "$cf_dial" != "" ] && [ "$cpa_fatal" = "0" ] &&
		[ "$cpa_verdict" != "reachable" ]; then
		case "$cpa_result_error" in
			*timeout*|*timed\ out*)
				core_probe_full_attempt "$cf_addr" "$cf_tmp" "$cf_tmp.err" \
					"$cf_qname" "$cf_qtype" "$cf_timeout" "$cf_bs" "" "$cf_out" 0
				if [ "$cpa_fatal" = "0" ] && [ "$cpa_verdict" = "reachable" ]; then
					cf_fallback="$cf_dial"
				fi
				;;
		esac
	fi
	if [ "$cpa_fatal" = "1" ]; then
		cf_detail="$cpa_fatal_detail"
	else
		cf_serial_verdict="$cpa_verdict"
		cf_pipe_verdict="$cpa_pipe_verdict"
		cf_pipe_applicable="$cpa_pipe_applicable"
		cf_pipe_success="$cpa_pipe_success"
		cf_pipe_total="$cpa_pipe_total"
		cf_pipe_timeout="$cpa_pipe_timeout"
		cf_pipe_mismatch="$cpa_pipe_mismatch"
		cf_ms="$cpa_ms"
		cf_pipe_ms="$cpa_pipe_ms"
		cf_rcode="$cpa_rcode"
		cf_count="$cpa_count"
		cf_proto="$cpa_proto"
		cf_server="$cpa_server"
		cf_port="$cpa_port"
		cf_ip="$cpa_ip"
		cf_source="$cpa_source"
		if [ "$cpa_verdict" = "reachable" ]; then
			cf_status="ok"
		fi
		if [ "$cf_status" = "error" ]; then
			if [ -n "$cpa_result_error" ]; then
				cf_detail="$cpa_result_error"
			elif [ -n "$cpa_reserr" ]; then
				cf_detail="cannot resolve the upstream host: $cpa_reserr"
			else
				cf_detail="$cpa_rec"
			fi
		else
			cf_detail="$cpa_rec"
		fi
	fi
	# The core report counts answers but does not carry the answer addresses.
	# Ask dig for the same qname on the same endpoint so the table can show the
	# resolved addresses; DoQ/DoH3 stay without answers because dig has no
	# QUIC client.
	cf_parsed="$(parse_upstream_addr "$cf_addr" || true)"
	if [ -n "$cf_parsed" ]; then
		cf_scheme="$(printf '%s\n' "$cf_parsed" | cut -f1)"
		cf_host="$(printf '%s\n' "$cf_parsed" | cut -f2)"
		cf_port="$(printf '%s\n' "$cf_parsed" | cut -f3)"
		case "$cf_scheme" in
			udp|tcp|tls|https)
				dig_probe "$cf_scheme" "$cf_host" "$cf_port" "$cf_addr" \
					"$cf_qname" "$cf_qtype"
				if [ "$dp_status" = "ok" ]; then
					cf_answer_ips="$(printf '%s\n' "$dp_out" |
						awk -v qt="$cf_qtype" '$4 == qt && $5 ~ /^[0-9A-Fa-f:.]+$/ { print $5 }')"
					cf_answer_ttl="$(printf '%s\n' "$dp_out" |
						awk -v qt="$cf_qtype" '$4 == qt { print $2; exit }')"
				fi
				;;
		esac
	fi
	# The core's --json report is much richer than the summary columns: pass it
	# through verbatim so the Details panel can show every counter, result and
	# error without having to mirror the report schema in shell.
	if [ "$cpa_fatal" = "0" ] && [ -s "$cf_tmp" ]; then
		cf_report="$(cat "$cf_tmp" 2>/dev/null | tr -d '\r')"
		case "$cf_report" in
			''|'null') cf_report="null" ;;
		esac
	fi
	rm -f "$cf_tmp" "$cf_tmp.err" 2>/dev/null || true
	printf '{"tag":'; json_string "$cf_tag"
	printf ',"addr":'; json_string "$cf_addr"
	printf ',"dial_addr":'; json_string "$cf_dial"
	printf ',"bootstrap":'; json_string "$cf_boot"
	printf ',"outbound":'; json_string "$cf_out"
	printf ',"status":'; json_string "$cf_status"
	printf ',"protocol":'; json_string "$cf_proto"
	printf ',"server_name":'; json_string "$cf_server"
	printf ',"port":'; json_string "$cf_port"
	printf ',"resolved_ip":'; json_string "$cf_ip"
	printf ',"resolution_source":'; json_string "$cf_source"
	printf ',"serial_verdict":'; json_string "$cf_serial_verdict"
	printf ',"pipeline_verdict":'; json_string "$cf_pipe_verdict"
	printf ',"pipeline_applicable":'; json_bool "$([ "$cf_pipe_applicable" = "true" ] && printf 1 || printf 0)"
	printf ',"pipeline_success":'; json_string "$cf_pipe_success"
	printf ',"pipeline_total":'; json_string "$cf_pipe_total"
	printf ',"pipeline_timeouts":'; json_string "$cf_pipe_timeout"
	printf ',"pipeline_mismatches":'; json_string "$cf_pipe_mismatch"
	printf ',"rcode":'; json_string "$cf_rcode"
	printf ',"answer_count":'; json_string "$cf_count"
	printf ',"latency_ms":'; json_string "$cf_ms"
	printf ',"pipeline_latency_ms":'; json_string "$cf_pipe_ms"
	printf ',"recommendation":'; json_string "$cf_rec"
	printf ',"detail":'; json_string "$cf_detail"
	printf ',"fallback_dial":'; json_string "$cf_fallback"
	printf ',"answer_ttl":'; json_string "$cf_answer_ttl"
	printf ',"answer_ips":['
	cf_ips_json="$(printf '%s\n' "$cf_answer_ips" |
		awk 'NF { if (n++) printf ","; printf "\"%s\"", $0 }')"
	printf '%s' "$cf_ips_json"
	printf '],"report":'
	printf '%s' "$cf_report"
	printf '}'
}

emit_core_probe() {
	INPUT="$(cat)"
	CPF_QNAME="$(input_value qname "$INPUT")"
	[ -n "$CPF_QNAME" ] || CPF_QNAME="example.com"
	CPF_QTYPE="$(input_value qtype "$INPUT")"
	[ -n "$CPF_QTYPE" ] || CPF_QTYPE="A"
	case "$CPF_QNAME" in
		''|-*|.*|*..*|*[!A-Za-z0-9.-]*) json_error "invalid_query" "qname must contain only letters, digits, dots and hyphens"; return 1 ;;
	esac
	[ "${#CPF_QNAME}" -le 253 ] || { json_error "invalid_query" "qname is too long"; return 1; }
	case "$CPF_QTYPE" in
		A|AAAA) ;;
		*) json_error "invalid_query" "qtype must be A or AAAA"; return 1 ;;
	esac
	CPF_ADDR="$(input_value addr "$INPUT")"
	CPF_DIAL="$(input_value dial_addr "$INPUT")"
	CPF_BOOT="$(input_value bootstrap "$INPUT")"
	CPF_OUT="$(input_value outbound "$INPUT")"
	CPF_TIMEOUT="$(input_value timeout "$INPUT")"
	[ -n "$CPF_TIMEOUT" ] || CPF_TIMEOUT="5s"
	case "$CPF_TIMEOUT" in
		''|*[!0-9s]*) CPF_TIMEOUT="5s" ;;
	esac
	CPF_TIMEOUT_N="${CPF_TIMEOUT%s}"
	case "$CPF_TIMEOUT_N" in
		''|*[!0-9]*) CPF_TIMEOUT="5s" ;;
	esac
	if [ "$CPF_TIMEOUT_N" -lt 1 ] 2>/dev/null || [ "$CPF_TIMEOUT_N" -gt 30 ] 2>/dev/null; then
		CPF_TIMEOUT="5s"
	fi
	[ -n "$CPF_ADDR" ] && ! valid_upstream_addr "$CPF_ADDR" && {
		json_error "invalid_address" "addr is not a valid upstream address"; return 1
	}
	[ -n "$CPF_DIAL" ] && ! valid_dial_addr "$CPF_DIAL" && {
		json_error "invalid_address" "dial_addr must be a literal IP"; return 1
	}
	[ -n "$CPF_BOOT" ] && ! valid_bootstrap_addr "$CPF_BOOT" && {
		json_error "invalid_address" "bootstrap must be an IP or host with an optional port"; return 1
	}
	[ -n "$CPF_OUT" ] && ! valid_outbound_name "$CPF_OUT" && {
		json_error "invalid_address" "outbound must be a profile name"; return 1
	}
	command -v jsonfilter >/dev/null 2>&1 || {
		json_error "dependency_missing" "jsonfilter is not installed"; return 1
	}
	core_probe_bin >/dev/null 2>&1 || {
		json_error "core_missing" "the OxiDNS core is not installed"; return 1
	}
	load_settings
	CPF_LIMIT="$(input_value limit "$INPUT")"
	[ -n "$CPF_LIMIT" ] || CPF_LIMIT=12
	case "$CPF_LIMIT" in
		''|*[!0-9]*) CPF_LIMIT=12 ;;
	esac
	[ "$CPF_LIMIT" -ge 1 ] 2>/dev/null || CPF_LIMIT=12
	[ "$CPF_LIMIT" -le 24 ] 2>/dev/null || CPF_LIMIT=24

	CPF_TMP="$(mktemp "$TMP_ROOT/oxidns-core-full-upstreams.XXXXXX" 2>/dev/null)" || {
		json_error "temp_unavailable" "cannot create a temporary file"; return 1
	}
	if [ -n "$CPF_ADDR" ]; then
		CPF_MODE="address"
		CPF_TOTAL=1
		printf '%s\037%s\037%s\037%s\n' \
			'manual' "$CPF_ADDR" "$CPF_BOOT" "$CPF_DIAL" > "$CPF_TMP"
	else
		CPF_MODE="config"
		if ! config_upstreams > "$CPF_TMP" 2>/dev/null; then
			rm -f "$CPF_TMP" 2>/dev/null || true
			json_error "config_unavailable" "config.yaml could not be read"
			return 1
		fi
		CPF_TOTAL="$(wc -l < "$CPF_TMP" 2>/dev/null | awk '{ print $1 + 0 }')"
	fi
	CPF_TRUNCATED=0
	[ "$CPF_TOTAL" -gt "$CPF_LIMIT" ] && CPF_TRUNCATED=1
	printf '{"ok":true,"mode":'; json_string "$CPF_MODE"
	printf ',"qname":'; json_string "$CPF_QNAME"
	printf ',"qtype":'; json_string "$CPF_QTYPE"
	printf ',"total":%s' "$CPF_TOTAL"
	printf ',"limit":%s' "$CPF_LIMIT"
	printf ',"truncated":'; json_bool "$CPF_TRUNCATED"
	printf ',"upstreams":['
	cpf_first=1
	sed -n "1,${CPF_LIMIT}p" "$CPF_TMP" | while IFS="$(printf '\037')" read -r cpf_tag cpf_addr cpf_boot cpf_dial; do
		[ -n "$cpf_addr" ] || continue
		[ "$cpf_first" = "1" ] || printf ','
		cpf_first=0
		core_probe_full_one "$cpf_addr" "$cpf_tag" "$cpf_dial" \
			"$cpf_boot" "$CPF_OUT" "$CPF_QNAME" "$CPF_QTYPE" "$CPF_TIMEOUT"
	done
	printf ']}\n'
	rm -f "$CPF_TMP" 2>/dev/null || true
}


# ── Metrics dashboard core API proxy ──────────────────────────────────────
# Read-only proxy to the OxiDNS core API. Credentials never leave rpcd: curl
# reads them from a 0600 file (same pattern as core_api_reload), and the raw
# response body is streamed back as a JSON string. No Prometheus parsing on
# the router: the browser handles text/JSON from these methods.
# Shared authenticated core HTTP transport. Both metrics_core_get and
# metrics_core_req delegate here so address normalisation, credential-file
# handling, curl argv construction and cleanup live in exactly one place.
# $1 method, $2 path (with optional query), $3 body, $4 allowed codes, $5 timeout.
# On success METRICS_BODY_FILE holds the response body file.
metrics_core_http() {
	MCH_METHOD="$1"
	MCH_URL_PATH="$2"
	MCH_BODY="${3:-}"
	MCH_ALLOW="${4:-200}"
	MCH_TIMEOUT="${5:-12}"
	case "$MCH_METHOD" in
		GET|POST|DELETE) ;;
		*) json_error "invalid_method" "unsupported core HTTP method"; return 1 ;;
	esac
	command -v curl >/dev/null 2>&1 || { json_error "curl_missing" "curl is not installed"; return 1; }

	MCH_BASE="$(core_api_base_url)"

	MCH_AUTH="$(mktemp "$TMP_ROOT/oxidns-metrics-auth.XXXXXX")" || {
		json_error "temp_unavailable" "cannot create auth file"; return 1;
	}
	MCH_BODY_FILE=""
	# A killed rpcd worker must not leave the 0600 Basic Auth file (or the
	# request body) in TMP_ROOT.
	trap 'rm -f "$MCH_AUTH" "${MCH_BODY_FILE:-}"' EXIT
	trap 'rm -f "$MCH_AUTH" "${MCH_BODY_FILE:-}"; exit 129' HUP
	trap 'rm -f "$MCH_AUTH" "${MCH_BODY_FILE:-}"; exit 130' INT
	trap 'rm -f "$MCH_AUTH" "${MCH_BODY_FILE:-}"; exit 143' TERM
	chmod 600 "$MCH_AUTH" 2>/dev/null || true
	MCH_U="$(printf '%s' "${OXIDNS_API_USER:-}" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g')"
	MCH_P="$(printf '%s' "${OXIDNS_API_PASS:-}" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g')"
	printf 'user = "%s:%s"\n' "$MCH_U" "$MCH_P" > "$MCH_AUTH"

	# Build curl argv as a real argument list. The old unquoted $MCR_ARGS
	# string word-split on spaces and glob-expanded any auth/body path.
	set -- -sS -K "$MCH_AUTH" -X "$MCH_METHOD" --connect-timeout 2 --max-time "$MCH_TIMEOUT"
	MCH_BODY_FILE=""
	if [ -n "$MCH_BODY" ]; then
		MCH_BODY_FILE="$(mktemp "$TMP_ROOT/oxidns-metrics-req.XXXXXX")" || {
			rm -f "$MCH_AUTH"; json_error "temp_unavailable" "cannot create body file"; return 1;
		}
		printf '%s' "$MCH_BODY" > "$MCH_BODY_FILE"
		set -- "$@" -H 'Content-Type: application/json' --data-binary "@$MCH_BODY_FILE"
	fi
	MCH_OUT="$(mktemp "$TMP_ROOT/oxidns-metrics-body.XXXXXX")" || {
		rm -f "$MCH_AUTH" "$MCH_BODY_FILE"; json_error "temp_unavailable" "cannot create output file"; return 1;
	}
	set -- "$@" -o "$MCH_OUT" -w '%{http_code}'
	MCH_CODE="$(curl "$@" "$MCH_BASE$MCH_URL_PATH" 2>/dev/null || true)"
	rm -f "$MCH_AUTH" "$MCH_BODY_FILE"
	trap - EXIT HUP INT TERM

	MCH_OK=0
	for MCH_C in $MCH_ALLOW; do
		[ "$MCH_CODE" = "$MCH_C" ] && MCH_OK=1 && break
	done
	case "$MCH_CODE" in 401) MCH_OK=0 ;; esac
	if [ "$MCH_OK" -ne 1 ]; then
		rm -f "$MCH_OUT"
		case "$MCH_CODE" in
			401) json_error "api_auth" "core API rejected credentials" ;;
			*)   json_error "api_unavailable" "core API returned HTTP ${MCH_CODE:-none}" ;;
		esac
		return 1
	fi
	METRICS_BODY_FILE="$MCH_OUT"
}

metrics_core_get() {
	resolve_api_credentials
	MCG_PATH="$1"
	MCG_QUERY="${2:-}"
	MCG_URL_PATH="$MCG_PATH"
	[ -z "$MCG_QUERY" ] || MCG_URL_PATH="$MCG_PATH?$MCG_QUERY"
	metrics_core_http GET "$MCG_URL_PATH" "" "200" 12
}

metrics_body_cleanup() {
	rm -f "$METRICS_BODY_FILE" 2>/dev/null || true
	METRICS_BODY_FILE=""
}

# metrics_core_req: generic authenticated request to the OxiDNS core API.
# Arguments: method (GET|POST|DELETE), path (/api/...), query string, JSON body.
# Only used by plugin_api_get / plugin_api_mutate with server-side constructed
# paths and bodies; callers cannot supply arbitrary URLs or methods.
metrics_core_req() {
	resolve_api_credentials
	MCR_METHOD="$1"
	MCR_PATH="$2"
	MCR_QUERY="${3:-}"
	MCR_BODY="${4:-}"
	case "$MCR_PATH" in
		/api/*) ;;
		*) json_error "invalid_path" "core path must start with /api/"; return 1 ;;
	esac
	MCR_URL_PATH="$MCR_PATH"
	[ -z "$MCR_QUERY" ] || MCR_URL_PATH="$MCR_PATH?$MCR_QUERY"
	metrics_core_http "$MCR_METHOD" "$MCR_URL_PATH" "$MCR_BODY" "200 201 202 204" 20
}

# Safe query-string builder: whitelist keys, percent-encode values with a
# strict charset. Prevents header/query injection through RPC parameters.
#
# Stock OpenWrt 25.12 busybox ships WITHOUT the od applet. The previous
# implementation piped values through `od -An -v -tu1`; when od was missing
# the pipeline still exited 0 (the last command, awk, succeeded on empty
# input) and silently produced an empty value for every parameter. Encode in
# awk only: map all 256 byte values with sprintf("%c") under LC_ALL=C, keep
# the unreserved set [A-Za-z0-9._~:-] literal, and percent-encode the rest.
# The value reaches awk through ENVIRON so newlines and arbitrary bytes are
# preserved without temp files or shell printf semantics.
metrics_query_build() {
	MQ_OUT=""
	MQ_FIRST=1
	while [ "$#" -ge 2 ]; do
		MQ_KEY="$1"; MQ_VAL="$2"; shift 2
		[ -z "$MQ_VAL" ] && continue
		MQ_ENC="$(MQ_VAL="$MQ_VAL" LC_ALL=C awk '
			BEGIN {
				for (b = 1; b < 256; b++)
					enc[sprintf("%c", b)] = sprintf("%%%02X", b)
				for (b = 48; b <= 57; b++) delete enc[sprintf("%c", b)]
				for (b = 65; b <= 90; b++) delete enc[sprintf("%c", b)]
				for (b = 97; b <= 122; b++) delete enc[sprintf("%c", b)]
				delete enc["-"]; delete enc["."]; delete enc["_"]
				delete enc["~"]; delete enc[":"]
				s = ENVIRON["MQ_VAL"]
				for (i = 1; i <= length(s); i++) {
					c = substr(s, i, 1)
					printf "%s", (c in enc) ? enc[c] : c
				}
			}')"
		if [ "$MQ_FIRST" = 1 ]; then MQ_OUT="$MQ_KEY=$MQ_ENC"; MQ_FIRST=0
		else MQ_OUT="$MQ_OUT&$MQ_KEY=$MQ_ENC"; fi
	done
	printf '%s' "$MQ_OUT"
}

# metrics_snapshot: raw Prometheus text for the browser to parse.
emit_metrics_snapshot() {
	metrics_core_get "/api/metrics" "" || return 1
	printf '{"ok":true,"text":'
	json_body_file_string "$METRICS_BODY_FILE"
	printf '}\n'
	metrics_body_cleanup
}

# recorder_stats: proxy one stats endpoint with since/until bounds.
# Enforced 24h window matches the core's own validation.
emit_recorder_stats() {
	INPUT="$(cat)"
	RS_KIND="$(input_value kind "$INPUT")"
	case "$RS_KIND" in
		plugins|timeseries|latency|qtype|rcode|top_clients|top_qnames) ;;
		*) json_error "invalid_query" "kind must be one of plugins, timeseries, latency, qtype, rcode, top_clients, top_qnames"; return 1 ;;
	esac
	RS_SINCE="$(input_value since_ms "$INPUT")"
	RS_UNTIL="$(input_value until_ms "$INPUT")"
	RS_QUERY="$(metrics_query_build since_ms "$RS_SINCE" until_ms "$RS_UNTIL" bucket "$(input_value bucket "$INPUT")" buckets "$(input_value buckets "$INPUT")" limit "$(input_value limit "$INPUT")")"
	metrics_core_get "/api/plugins/recorder_main/stats/$RS_KIND" "$RS_QUERY" || return 1
	printf '{"ok":true,"body":'
	json_body_file_string "$METRICS_BODY_FILE"
	printf '}\n'
	metrics_body_cleanup
}

# recorder_records: list query records with optional filters (qname/qtype/
# rcode/status). Returns raw JSON body string for the browser to parse.
emit_recorder_records() {
	INPUT="$(cat)"
	RR_QUERY="$(metrics_query_build limit "$(input_value limit "$INPUT")" cursor "$(input_value cursor "$INPUT")" since_ms "$(input_value since_ms "$INPUT")" until_ms "$(input_value until_ms "$INPUT")" qname "$(input_value qname "$INPUT")" qname_exact "$(input_value qname_exact "$INPUT")" qtype "$(input_value qtype "$INPUT")" client_ip "$(input_value client_ip "$INPUT")" rcode "$(input_value rcode "$INPUT")" rcode_bucket "$(input_value rcode_bucket "$INPUT")" status "$(input_value status "$INPUT")")"
	metrics_core_get "/api/plugins/recorder_main/records" "$RR_QUERY" || return 1
	printf '{"ok":true,"body":'
	json_body_file_string "$METRICS_BODY_FILE"
	printf '}\n'
	metrics_body_cleanup
}

# recorder_record_detail: single record including execution steps, used by
# the domain list to classify each domain into its routing category.
emit_recorder_record_detail() {
	INPUT="$(cat)"
	RD_ID="$(input_value id "$INPUT")"
	case "$RD_ID" in
		''|*[!0-9]*) json_error "invalid_query" "id must be a positive integer"; return 1 ;;
	esac
	metrics_core_get "/api/plugins/recorder_main/records/$RD_ID" "" || return 1
	printf '{"ok":true,"body":'
	json_body_file_string "$METRICS_BODY_FILE"
	printf '}\n'
	metrics_body_cleanup
}

# plugin_api: whitelisted runtime control over OxiDNS plugins.
# $1 = get|mutate. Action -> (method, subpath, query, body) mapping is fully
# decided here so the browser can never choose an arbitrary core URL or method.
emit_plugin_api() {
	PA_ACCESS="$1"
	INPUT="$(cat)"
	PA_ACTION="$(input_value action "$INPUT")"
	PA_TAG="$(input_value tag "$INPUT")"
	PA_SUB="$(input_value sub "$INPUT")"
	PA_METHOD="GET"
	PA_PATH=""
	PA_QUERY=""
	PA_BODY=""

	case "$PA_TAG" in
		''|*[!A-Za-z0-9_-]*)
			json_error "invalid_tag" "plugin tag allows only letters, digits, _ and -"; return 1 ;;
	esac
	# Path segments for cron jobs and cache entry IDs must never contain '.'
	# or '..' (they are interpolated into /jobs/$PA_SUB/run and /entries/$PA_SUB).
	case "$PA_SUB" in
		'') ;;
		'.'|'..'|*..*|*[!A-Za-z0-9_-]*) json_error "invalid_sub" "sub identifier must match [A-Za-z0-9_-]+ and cannot contain dot segments"; return 1 ;;
	esac

	case "$PA_ACCESS" in
		get)
			case "$PA_ACTION" in
				status)
					PA_PATH="/api/plugins/$PA_TAG/status" ;;
				downloads)
					PA_PATH="/api/plugins/$PA_TAG/downloads" ;;
				cron_status)
					PA_PATH="/api/plugins/$PA_TAG/jobs/status" ;;
				rules_get)
					PA_CURSOR="$(input_value cursor "$INPUT")"
					PA_LIMIT="$(input_value limit "$INPUT")"
					# The core uses an opaque cursor (may contain ':' etc.).
					# Never silently drop it to "" — that silently re-served
					# page one. Reject out-of-contract cursors explicitly.
					case "$PA_CURSOR" in
						'') ;;
						*[!A-Za-z0-9._~:-]*)
							json_error "invalid_cursor" "cursor contains unsupported characters"; return 1 ;;
					esac
					[ "${#PA_CURSOR}" -le 128 ] || {
						json_error "invalid_cursor" "cursor is too long"; return 1;
					}
					case "$PA_LIMIT" in ''|*[!0-9]*) PA_LIMIT="" ;; esac
					PA_QUERY="$(metrics_query_build cursor "$PA_CURSOR" limit "$PA_LIMIT")"
					PA_PATH="/api/plugins/$PA_TAG/rules" ;;
				cache_entries)
					PA_LIMIT="$(input_value limit "$INPUT")"
					PA_CURSOR="$(input_value cursor "$INPUT")"
					PA_QNAME="$(input_value qname "$INPUT")"
					PA_ANSWER_IP="$(input_value answer_ip "$INPUT")"
					PA_RTYPE="$(input_value record_type "$INPUT")"
					PA_RSTATUS="$(input_value status "$INPUT")"
					PA_EXPIRED="$(input_value include_expired "$INPUT")"
					case "$PA_LIMIT" in ''|*[!0-9]*) PA_LIMIT="" ;; esac
					[ "${#PA_QNAME}" -le 253 ] || PA_QNAME=""
					case "$PA_ANSWER_IP" in
						''|*[!0-9A-Fa-f.:]*) PA_ANSWER_IP="" ;;
					esac
					[ "${#PA_ANSWER_IP}" -le 64 ] || PA_ANSWER_IP=""
					case "$PA_RTYPE" in ''|*[!A-Za-z0-9_]*) PA_RTYPE="" ;; esac
					case "$PA_RSTATUS" in ''|positive|negative) ;; *) PA_RSTATUS="" ;; esac
					case "$PA_EXPIRED" in true|false) ;; *) PA_EXPIRED="" ;; esac
					# type/status/expired are forwarded for forward compatibility. Cores
					# that do not support them ignore the extra keys; the UI still applies
					# them locally and labels their scope honestly.
					PA_QUERY="$(metrics_query_build limit "$PA_LIMIT" cursor "$PA_CURSOR" qname "$PA_QNAME" answer_ip "$PA_ANSWER_IP" record_type "$PA_RTYPE" status "$PA_RSTATUS" include_expired "$PA_EXPIRED")"
					PA_PATH="/api/plugins/$PA_TAG/entries" ;;
				*)
					json_error "invalid_action" "unknown plugin read action"; return 1 ;;
			esac
			;;
		mutate)
			case "$PA_ACTION" in
				mode)
					PA_MODE="$(input_value mode "$INPUT")"
					case "$PA_MODE" in
						normal|always_true|always_false) ;;
						*) json_error "invalid_mode" "mode must be normal, always_true or always_false"; return 1 ;;
					esac
					PA_METHOD="POST"
					PA_BODY="$(printf '{"mode":%s}' "$(json_string "$PA_MODE")")"
					PA_PATH="/api/plugins/$PA_TAG/mode" ;;
				reload)
					PA_METHOD="POST"
					PA_PATH="/api/plugins/$PA_TAG/reload" ;;
				download)
					PA_INDEX="$(input_value index "$INPUT")"
					case "$PA_INDEX" in
						''|*[!0-9]*) PA_BODY='{}' ;;
						*) PA_BODY="$(printf '{"index":%s}' "$PA_INDEX")" ;;
					esac
					PA_METHOD="POST"
					PA_PATH="/api/plugins/$PA_TAG/download" ;;
				cron_run)
					[ -n "$PA_SUB" ] || { json_error "missing_job" "job name is required"; return 1; }
					PA_METHOD="POST"
					PA_PATH="/api/plugins/$PA_TAG/jobs/$PA_SUB/run" ;;
				rules_set|rules_del)
					PA_TEXT="$(input_value rules_text "$INPUT")"
					[ -n "$PA_TEXT" ] || { json_error "missing_rules" "rules_text is required"; return 1; }
					[ "${#PA_TEXT}" -le 65536 ] || { json_error "rules_too_long" "rules_text exceeds 65536 bytes"; return 1; }
					PA_RULES_FILE="$(mktemp "$TMP_ROOT/oxidns-plugin-rules.XXXXXX")" || {
						json_error "temp_unavailable" "cannot create rules file"; return 1;
					}
					trap 'rm -f "$PA_RULES_FILE" 2>/dev/null || true; exit 1' HUP INT TERM
					printf '%s\n' "$PA_TEXT" > "$PA_RULES_FILE"
					PA_RULES_JSON="["
					PA_FIRST=1
					while IFS= read -r PA_LINE || [ -n "$PA_LINE" ]; do
						[ -n "$PA_LINE" ] || continue
					if [ "$PA_FIRST" = 1 ]; then
						PA_RULES_JSON="$PA_RULES_JSON$(json_string "$PA_LINE")"
						PA_FIRST=0
					else
						PA_RULES_JSON="$PA_RULES_JSON,$(json_string "$PA_LINE")"
					fi
				done < "$PA_RULES_FILE"
				rm -f "$PA_RULES_FILE"
				trap - HUP INT TERM
				PA_RULES_JSON="$PA_RULES_JSON]"
				if [ "$PA_FIRST" = 1 ]; then PA_BODY='{"rules":[]}'
				else PA_BODY="$(printf '{"rules":%s}' "$PA_RULES_JSON")"; fi
					if [ "$PA_ACTION" = "rules_set" ]; then PA_METHOD="POST"
					else PA_METHOD="DELETE"; fi
					PA_PATH="/api/plugins/$PA_TAG/rules" ;;
				rules_clear)
					PA_METHOD="POST"
					PA_PATH="/api/plugins/$PA_TAG/rules/clear" ;;
				cache_delete)
					[ -n "$PA_SUB" ] || { json_error "missing_id" "cache entry id is required"; return 1; }
					PA_METHOD="DELETE"
					PA_PATH="/api/plugins/$PA_TAG/entries/$PA_SUB" ;;
				cache_delete_filter)
					# Two modes, both safe and exact:
					#   ids=<comma-separated entry ids>  -> {"ids":[...]}  (delete exactly the
					#     rows the user can see after type/status/expired filtering)
					#   qname/answer_ip                 -> {"filter":{...}} (server-side match)
					# The core entries API has no type/status server filter, so the UI passes
					# the visible ids for those filters; accepting them here keeps the delete
					# scope identical to what was shown in the confirmation dialog.
					PA_IDS_RAW="$(input_value ids "$INPUT")"
					PA_QNAME="$(input_value qname "$INPUT")"
					PA_ANSWER_IP="$(input_value answer_ip "$INPUT")"
					[ "${#PA_QNAME}" -le 253 ] || PA_QNAME=""
					case "$PA_ANSWER_IP" in
						''|*[!0-9A-Fa-f.:]*) PA_ANSWER_IP="" ;;
					esac
					[ "${#PA_ANSWER_IP}" -le 64 ] || PA_ANSWER_IP=""
					PA_IDS_JSON=""
					if [ -n "$PA_IDS_RAW" ]; then
						PA_ID_LIST=""
						PA_ID_COUNT=0
						OLDIFS="$IFS"; IFS=','
						for PA_ID_PART in $PA_IDS_RAW; do
							IFS="$OLDIFS"
							case "$PA_ID_PART" in
								''|*[!0-9]*) continue ;;
							esac
						[ "$PA_ID_PART" -le 0 ] 2>/dev/null && continue
						# Never silently drop ids past the cap: the UI promised
						# to delete every visible row. Fail closed so the caller
						# can narrow the filter or delete in explicit batches.
						[ "$PA_ID_COUNT" -ge 500 ] && {
							IFS="$OLDIFS"
							json_error "too_many_ids" "at most 500 cache entry ids per request; narrow the filter or delete in batches"
							return 1
						}
						[ -n "$PA_ID_LIST" ] && PA_ID_LIST="$PA_ID_LIST,"
							PA_ID_LIST="$PA_ID_LIST$PA_ID_PART"
							PA_ID_COUNT=$((PA_ID_COUNT + 1))
							IFS=','
						done
						IFS="$OLDIFS"
						[ "$PA_ID_COUNT" -gt 0 ] && PA_IDS_JSON="[$PA_ID_LIST]"
					fi
					if [ -z "$PA_IDS_JSON" ] && [ -z "$PA_QNAME" ] && [ -z "$PA_ANSWER_IP" ]; then
						json_error "missing_filter" "ids, qname or answer_ip is required"; return 1
					fi
					PA_METHOD="POST"
					if [ -n "$PA_IDS_JSON" ]; then
						PA_BODY="$(printf '{"ids":%s}' "$PA_IDS_JSON")"
					else
						PA_FILTER=""
						[ -z "$PA_QNAME" ] || PA_FILTER="$(printf '"qname":%s' "$(json_string "$PA_QNAME")")"
						if [ -n "$PA_ANSWER_IP" ]; then
							[ -z "$PA_FILTER" ] || PA_FILTER="$PA_FILTER,"
							PA_FILTER="$PA_FILTER$(printf '"answer_ip":%s' "$(json_string "$PA_ANSWER_IP")")"
						fi
						PA_BODY="$(printf '{"filter":{%s}}' "$PA_FILTER")"
					fi
					PA_PATH="/api/plugins/$PA_TAG/entries/delete" ;;
				cache_flush)
					# OxiDNS core exposes only GET /flush (no POST variant),
					# so keep GET here to stay compatible. This is a local
					# management action behind a write ACL, not a cacheable
					# public resource.
					PA_METHOD="GET"
					PA_PATH="/api/plugins/$PA_TAG/flush" ;;
				*)
					json_error "invalid_action" "unknown plugin mutate action"; return 1 ;;
			esac
			;;
	esac

	metrics_core_req "$PA_METHOD" "$PA_PATH" "$PA_QUERY" "$PA_BODY" || return 1
	printf '{"ok":true,"body":'
	json_body_file_string "$METRICS_BODY_FILE"
	printf '}\n'
	metrics_body_cleanup
}

# ---------------------------------------------------------------------------
# stats_summary (P3-3 + P3-4): server-side口径 aggregation.
#
# The browser used to parse the raw Prometheus text AND fold two costly口径
# on every client: (1) cache instances, folding cache_warm into the abroad
# tier; (2) region shares over the recorder class tags. Both are now computed
# once here, behind the same 5s cache, and returned as one JSON model. The
# browser still calls metrics_snapshot/recorder_stats for panels that are not
# migrated yet, so this is an additive, per-口径 migration rather than a
# one-shot rewrite.
#
# Aggregation helpers are pure awk over files so they can be unit-tested with
# fixtures without a running core (see scripts/check.sh). No jq dependency:
# stock OpenWrt ships jsonfilter, but the awk path must also work without it.

# stats_summary_tiers_json <prom-file> <config-file>
# Mirrors the frontend tierMetrics()+logicalTiers(): one row per configured
# cache instance, then folds role=warm into role=abroad (Abroad must match the
# pre-split deployment) while keeping warm as its own diagnostic row.
stats_summary_tiers_json() {
	awk -v cfg="$2" '
	function load_sizes(file,    line, cur, sz, matched) {
		delete size
		while ((getline line < file) > 0) {
			sub(/(^|[ \t])#.*$/, "", line)
			matched = 0
			if (match(line, /^([A-Za-z_][A-Za-z0-9_]*):/)) { matched = 1 }
			if (!matched && match(line, /^[[:space:]]*-?[[:space:]]*tag:[[:space:]]*["\x27]?([A-Za-z0-9_-]+)/)) {
				cur = substr(line, RSTART, RLENGTH)
				sub(/.*tag:[[:space:]]*["\x27]?/, "", cur); matched = 1
			}
			if (!matched && match(line, /^[[:space:]]*size:[[:space:]]*[0-9]+/)) {
				sz = substr(line, RSTART, RLENGTH); sub(/.*size:[[:space:]]*/, "", sz)
				if (cur ~ /^cache/) size[cur] = sz + 0
			}
		}
		close(file)
	}
	function role(tag) {
		if (tag ~ /warm/) return "warm"
		if (tag ~ /cn$/) return "cn"
		if (tag ~ /abroad/) return "abroad"
		if (tag ~ /other|local/) return "other"
		return "main"
	}
	function labels(s, L,    n, parts, i, p, eq, k, v) {
		delete L
		n = split(s, parts, ",")
		for (i = 1; i <= n; i++) {
			p = parts[i]; eq = index(p, "="); if (!eq) continue
			k = substr(p, 1, eq-1); v = substr(p, eq+1)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", k)
			gsub(/^"/, "", v); gsub(/"$/, "", v)
			L[k] = v
		}
	}
	function num(s) { s = s + 0; return s }
	function emit(tag, r,    lk, fr, st, ms, en, sz) {
		lk = sum[tag,"lookup"]+0; fr = sum[tag,"fresh"]+0; st = sum[tag,"stale"]+0
		ms = sum[tag,"miss"]+0; en = sum[tag,"entries"]+0; sz = (tag in size) ? size[tag] : 0
		printf "%s{\"tag\":\"%s\",\"role\":\"%s\",\"lookup\":%d,\"fresh\":%d,\"stale\":%d,\"miss\":%d,\"entries\":%d,\"size\":%d,\"usedPct\":%.6f,\"hitRate\":%.6f}", \
			(n++ ? "," : ""), tag, r, lk, fr, st, ms, en, sz, \
			(sz ? en/sz*100 : 0), (lk ? (fr+st)/lk*100 : 0)
	}
	BEGIN { n = 0 }
	{
		line = $0
		if (line ~ /^#/ || line ~ /^[[:space:]]*$/) next
		match(line, /^[a-zA-Z_:][a-zA-Z0-9_:]*/)
		name = substr(line, RSTART, RLENGTH); rest = substr(line, RLENGTH+1)
		tag = ""; kind = ""
		if (substr(rest, 1, 1) == "{") {
			cl = index(rest, "}")
			if (cl > 0) { labels(substr(rest, 2, cl-2), L); tag = L["plugin_tag"]; kind = L["kind"]; rest = substr(rest, cl+1) }
		}
		val = num(rest)
		if (name == "cache_lookup_total") sum[tag,"lookup"] += val
		else if (name == "cache_hit_total") {
			if (kind == "fresh") sum[tag,"fresh"] += val
			else if (kind == "stale") sum[tag,"stale"] += val
		}
		else if (name == "cache_miss_total") sum[tag,"miss"] += val
		else if (name == "cache_entry_count") sum[tag,"entries"] += val
		if (tag ~ /^cache/) seen[tag] = 1
	}
	END {
		load_sizes(cfg)
		order["cache_cn"]=0; order["cache_abroad"]=1; order["cache_other"]=2; order["cache_warm"]=3; order["cache_main"]=9
		# Legacy single cache with no plugin_tag label: fold every unlabelled
		# counter into cache_main (matches frontend metricSum without a tag).
		legacy = 0
		for (t in seen) { if (t == "cache") { legacy = 1; break } }
		if (legacy) { sum["cache_main","lookup"] += sum["cache","lookup"]; sum["cache_main","fresh"] += sum["cache","fresh"]
			sum["cache_main","stale"] += sum["cache","stale"]; sum["cache_main","miss"] += sum["cache","miss"]
			sum["cache_main","entries"] += sum["cache","entries"]; seen["cache_main"] = 1; delete seen["cache"] }
		# tags come from config first, then live Prometheus labels.
		for (t in size) if (t ~ /^cache/) seen[t] = 1
		cnt = 0
		for (t in seen) tags[cnt++] = t
		# sort by canonical order then name
		for (i = 0; i < cnt; i++) for (j = i+1; j < cnt; j++) {
			oi = (tags[i] in order) ? order[tags[i]] : 9
			oj = (tags[j] in order) ? order[tags[j]] : 9
			if (oj < oi || (oj == oi && tags[j] < tags[i])) { tmp = tags[i]; tags[i] = tags[j]; tags[j] = tmp }
		}
		has_abroad = 0; has_warm = 0
		for (i = 0; i < cnt; i++) { if (role(tags[i]) == "abroad") has_abroad = 1; if (role(tags[i]) == "warm") has_warm = 1 }
		printf "["
		for (i = 0; i < cnt; i++) {
			t = tags[i]; r = role(t)
			if (r == "abroad" && has_abroad && has_warm) {
				# merged logical abroad = abroad + warm (pre-split parity)
				at = ""; wt = ""
				for (k = 0; k < cnt; k++) { if (role(tags[k]) == "abroad") at = tags[k]; if (role(tags[k]) == "warm") wt = tags[k] }
				lk = sum[at,"lookup"]+sum[wt,"lookup"]; fr = sum[at,"fresh"]+sum[wt,"fresh"]
				st = sum[at,"stale"]+sum[wt,"stale"]; ms = sum[at,"miss"]+sum[wt,"miss"]
				en = sum[at,"entries"]+sum[wt,"entries"]; sz = (at in size ? size[at]:0) + (wt in size ? size[wt]:0)
				printf "%s{\"tag\":\"%s + %s\",\"role\":\"abroad\",\"lookup\":%d,\"fresh\":%d,\"stale\":%d,\"miss\":%d,\"entries\":%d,\"size\":%d,\"usedPct\":%.6f,\"hitRate\":%.6f,\"members\":[\"%s\",\"%s\"]}", \
					(n++ ? "," : ""), at, wt, lk, fr, st, ms, en, sz, (sz?en/sz*100:0), (lk?(fr+st)/lk*100:0), at, wt
			} else if (r == "warm" && has_abroad && has_warm) {
				continue  # warm is shown as own row below, after all others
			} else emit(t, r)
		}
		if (has_abroad && has_warm) { for (i = 0; i < cnt; i++) if (role(tags[i]) == "warm") emit(tags[i], "warm") }
		printf "]"
	}' "$1" "$2"
}

# stats_summary_region_json <stats-body-file>
# Mirrors the frontend regionShares(): mutually exclusive class tags folded
# into CN / Abroad / Other with cache-vs-request split and shares over total.
stats_summary_region_json() {
	awk '
	function field(o, key,    pat, s) {
		pat = "\"" key "\"[ \t]*:[ \t]*\"([^\"]*)\""
		if (match(o, pat)) { s = substr(o, RSTART, RLENGTH); sub(/^[^:]*:[ \t]*"/, "", s); sub(/"$/, "", s); return s }
		return ""
	}
	function numfield(o, key,    pat, s) {
		pat = "\"" key "\"[ \t]*:[ \t]*-?[0-9]+(\\.[0-9]+)?"
		if (match(o, pat)) { s = substr(o, RSTART, RLENGTH); sub(/^[^:]*:[ \t]*/, "", s); return s + 0 }
		return 0
	}
	{ json = json $0 "\n" }
	function add(tag, v) { cnt[tag] += v }
	END {
		# Top-level total: the query_total that appears before the stats array.
		pre = json; sp = index(pre, "\"stats\""); if (sp > 0) pre = substr(pre, 1, sp)
		total = numfield(pre, "query_total")
		nobj = split(json, objs, "}")
		for (i = 1; i <= nobj; i++) {
			o = objs[i]; tag = field(o, "tag"); if (tag == "") continue
			# The first chunk also carries the top-level query_total (before
			# "stats"), so only read counters that appear AFTER the tag of this
			# record. Otherwise the sample total leaks into the first class tag.
			tp = index(o, "\"tag\"")
			rec = substr(o, tp)
			qt = numfield(rec, "query_total"); ex = numfield(rec, "executed")
			add(tag, (qt > 0 ? qt : ex))
		}
		split("log_cache_cn log_cache_cn_all log_cache_cn_learned", a); for (i in a) cnCache += cnt[a[i]]
		split("log_cn_geo_req log_cn_learned_req log_cn_apple_req", a); for (i in a) cnReq += cnt[a[i]]
		split("log_cache_abroad log_cache_abroad_req", a); for (i in a) abCache += cnt[a[i]]
		abReq = cnt["log_abroad_req"] + 0
		split("log_local log_internal log_cache_internal log_blocked log_security", a); for (i in a) other += cnt[a[i]]
		abTotal = abCache + abReq; cnTotal = cnCache + cnReq
		otherTotal = (other > 0) ? other : ((total > abTotal + cnTotal) ? total - abTotal - cnTotal : 0)
		# One denominator for the donut centre, the routing bar and every
		# share: abroad + cn + other. Never mix the sampler query_total with
		# explicitly summed class buckets (the sample is capped and can be
		# smaller than the bucket sum).
		denom = abTotal + cnTotal + otherTotal
		geo = cnt["log_cn_geo_req"] + 0; learned = cnt["log_cn_learned_req"] + 0
		printf "{\"total\":%d," \
			"\"abroad\":{\"cache\":%d,\"req\":%d,\"total\":%d,\"share\":%.6f,\"cachePct\":%.6f,\"reqPct\":%.6f}," \
			"\"cn\":{\"cache\":%d,\"req\":%d,\"total\":%d,\"share\":%.6f,\"cachePct\":%.6f,\"reqPct\":%.6f,\"geoReq\":%d,\"learnedReq\":%d}," \
			"\"other\":{\"total\":%d,\"share\":%.6f}," \
			"\"found\":{\"cnCache\":%d,\"cnRequest\":%d,\"abroadCache\":%d,\"abroadRequest\":%d,\"other\":%d}}", \
			denom, abCache, abReq, abTotal, (denom?abTotal/denom*100:0), (abTotal?abCache/abTotal*100:0), (abTotal?abReq/abTotal*100:0), \
			cnCache, cnReq, cnTotal, (denom?cnTotal/denom*100:0), (cnTotal?cnCache/cnTotal*100:0), (cnTotal?cnReq/cnTotal*100:0), geo, learned, \
			otherTotal, (denom?otherTotal/denom*100:0), cnCache, cnReq, abCache, abReq, other
	}' "$1"
}

# stats_summary_counters_json <prom-file> <stats-body-file>
# O6: the remaining Prometheus-derived口径s used by the dashboard (plain
# cumulative counters, the blackhole ads/security split and per-upstream
# success/latency) are folded here instead of in the browser. Together with
# tiers + region, one summary call now carries every shared dashboard口径.
# Aggregation stays pure awk over files so it is fixture-testable offline.
stats_summary_counters_json() {
	awk '
	function jstr(s) {
		gsub(/\\/, "\\\\", s)
		gsub(/"/, "\\\"", s)
		return s
	}
	function labels(s, L,    n, parts, i, p, eq, k, v) {
		delete L
		n = split(s, parts, ",")
		for (i = 1; i <= n; i++) {
			p = parts[i]; eq = index(p, "="); if (!eq) continue
			k = substr(p, 1, eq-1); v = substr(p, eq+1)
			gsub(/^[[:space:]]+|[[:space:]]+$/, "", k)
			gsub(/^"/, "", v); gsub(/"$/, "", v)
			L[k] = v
		}
	}
	function field(o, key,    pat, s) {
		pat = "\"" key "\"[ \t]*:[ \t]*\"([^\"]*)\""
		if (match(o, pat)) { s = substr(o, RSTART, RLENGTH); sub(/^[^:]*:[ \t]*"/, "", s); sub(/"$/, "", s); return s }
		return ""
	}
	function numfield(o, key,    pat, s) {
		pat = "\"" key "\"[ \t]*:[ \t]*-?[0-9]+(\\.[0-9]+)?"
		if (match(o, pat)) { s = substr(o, RSTART, RLENGTH); sub(/^[^:]*:[ \t]*/, "", s); return s + 0 }
		return 0
	}
	function emit_total(key, label,    v) {
		v = tot[key] + 0
		printf "%s\"%s\":%d", (emitN++ ? "," : ""), label, v
	}
	{ json = json $0 "\n" }
	{
		line = $0
		if (line ~ /^#/ || line ~ /^[[:space:]]*$/) next
		match(line, /^[a-zA-Z_:][a-zA-Z0-9_:]*/)
		name = substr(line, RSTART, RLENGTH); rest = substr(line, RLENGTH+1)
		delete L
		if (substr(rest, 1, 1) == "{") {
			cl = index(rest, "}")
			if (cl > 0) { labels(substr(rest, 2, cl-2), L); rest = substr(rest, cl+1) }
		}
		val = rest + 0
		if (name == "server_request_total") tot["serverRequests"] += val
		else if (name == "query_total") tot["queryTotal"] += val
		else if (name == "cache_lookup_total") tot["lookup"] += val
		else if (name == "cache_hit_total") {
			if (L["kind"] == "fresh") tot["hitFresh"] += val
			else if (L["kind"] == "stale") tot["hitStale"] += val
		}
		else if (name == "forward_query_total") tot["forwardQuery"] += val
		else if (name == "forward_incomplete_alias_selected_total") tot["incompleteAlias"] += val
		else if (name == "cache_expired_total") tot["expired"] += val
		else if (name == "cache_insert_total") tot["insert"] += val
		else if (name == "cache_entry_count") tot["entries"] += val
		else if (name == "cache_lazy_refresh_total") {
			if (L["result"] == "started") tot["lazyStarted"] += val
			else if (L["result"] == "success") tot["lazySuccess"] += val
		}
		else if (name == "hosts_hit_total") tot["hostsHit"] += val
		else if (name == "hosts_miss_total") tot["hostsMiss"] += val
		else if (name == "reverse_lookup_cache_entries") tot["reverseEntries"] += val
		else if (name == "query_error_total") tot["queryError"] += val
		else if (name == "server_failed_total") tot["serverFailed"] += val
		else if (name == "forward_error_total") tot["forwardError"] += val
		else if (name == "forward_timeout_total") tot["forwardTimeout"] += val
		else if (name == "blackhole_block_total") {
			tot["blackhole"] += val
			promTotal += val
			tag = L["plugin_tag"]
			if (tag ~ /security/i) promSec += val
			else if (tag ~ /block/i) promAds += val
		}
		else if (name == "reload_provider_reload_error_total") tot["reloadError"] += val
		else if (name == "cron_executor_error_total") tot["cronError"] += val
		else if (name == "query_inflight") tot["inflight"] += val
		if (name ~ /^forward_upstream_/) {
			u = L["upstream"]
			if (u != "") {
				if (!(u in upIndex)) upIndex[u] = upCount++
				if (name == "forward_upstream_query_total") up[u,"query"] += val
				else if (name == "forward_upstream_success_total") up[u,"success"] += val
				else if (name == "forward_upstream_error_total") up[u,"error"] += val
				else if (name == "forward_upstream_latency_count") up[u,"latencyCount"] += val
				else if (name == "forward_upstream_latency_sum_ms") up[u,"latencySumMs"] += val
			}
		}
	}
	END {
		# Recorder-side blocking tags take precedence, exactly as the old
		# browser口径 did; Prometheus only fills what the sample missed.
		nobj = split(json, objs, "}")
		for (i = 1; i <= nobj; i++) {
			o = objs[i]; tag = field(o, "tag"); if (tag == "") continue
			tp = index(o, "\"tag\""); rec = substr(o, tp)
			qt = numfield(rec, "query_total"); ex = numfield(rec, "executed")
			c = (qt > 0 ? qt : ex)
			if (tag == "log_blocked") recAds += c
			else if (tag == "log_security") recSec += c
		}
		ads = (recAds ? recAds : promAds)
		sec = (recSec ? recSec : promSec)
		if (!ads && !sec && promTotal > 0) ads = promTotal

		printf "{\"totals\":{"
		emitN = 0
		emit_total("serverRequests", "serverRequests")
		emit_total("queryTotal", "queryTotal")
		emit_total("lookup", "lookup")
		emit_total("hitFresh", "hitFresh")
		emit_total("hitStale", "hitStale")
		emit_total("forwardQuery", "forwardQuery")
		emit_total("incompleteAlias", "incompleteAlias")
		emit_total("expired", "expired")
		emit_total("insert", "insert")
		emit_total("entries", "entries")
		emit_total("lazyStarted", "lazyStarted")
		emit_total("lazySuccess", "lazySuccess")
		emit_total("hostsHit", "hostsHit")
		emit_total("hostsMiss", "hostsMiss")
		emit_total("reverseEntries", "reverseEntries")
		emit_total("queryError", "queryError")
		emit_total("serverFailed", "serverFailed")
		emit_total("forwardError", "forwardError")
		emit_total("forwardTimeout", "forwardTimeout")
		emit_total("blackhole", "blackhole")
		emit_total("reloadError", "reloadError")
		emit_total("cronError", "cronError")
		emit_total("inflight", "inflight")
		printf "},\"blocked\":{\"ads\":%d,\"sec\":%d,\"total\":%d,\"recorded\":%d,\"prom\":%d},", \
			ads, sec, ads+sec, recAds+recSec, promTotal
		printf "\"upstreams\":["
		# Keep first-seen order so the UI table is stable across refreshes.
		for (i = 0; i < upCount; i++) {
			for (u in upIndex) if (upIndex[u] == i) break
			q = up[u,"query"] + 0
			if (!q) continue
			lc = up[u,"latencyCount"] + 0
			ls = up[u,"latencySumMs"] + 0
			printf "%s{\"name\":\"%s\",\"query\":%d,\"success\":%d,\"error\":%d,\"latencyCount\":%d,\"latencySumMs\":%.6f}", \
				(m++ ? "," : ""), jstr(u), q, up[u,"success"]+0, up[u,"error"]+0, lc, ls
		}
		printf "]}"
	}
	' "$1" "$2"
}

# emit_stats_summary: fetch both channels (fixtures override for offline
# tests), aggregate, cache for 5s, emit one JSON document.
emit_stats_summary() {
	INPUT="$(cat)"
	if [ -n "$INPUT" ]; then
		SS_SINCE="$(input_value since_ms "$INPUT")"
		SS_UNTIL="$(input_value until_ms "$INPUT")"
	else
		SS_SINCE=''; SS_UNTIL=''
	fi
	# The dashboard passes its selected range so region shares and the traffic
	# donut use the same window as the recorder stats cards. Omitted parameters
	# keep the 24h default for older callers; invalid windows fail closed with
	# the same <=24h rule the core enforces on /stats/plugins.
	if [ -n "$SS_SINCE" ] || [ -n "$SS_UNTIL" ]; then
		case "$SS_SINCE" in ''|*[!0-9]*) json_error "invalid_range" "since_ms must be an epoch millisecond integer"; return 1 ;; esac
		case "$SS_UNTIL" in ''|*[!0-9]*) json_error "invalid_range" "until_ms must be an epoch millisecond integer"; return 1 ;; esac
		[ "$SS_SINCE" -lt "$SS_UNTIL" ] || { json_error "invalid_range" "since_ms must be less than until_ms"; return 1; }
		[ $((SS_UNTIL - SS_SINCE)) -le 86400000 ] || { json_error "invalid_range" "stats window must not exceed 24 hours"; return 1; }
	else
		SS_NOW_MS=$(( $(date +%s) * 1000 ))
		SS_UNTIL="$SS_NOW_MS"
		SS_SINCE=$(( SS_NOW_MS - 86400000 ))
	fi
	# One rolling cache file keyed by the selected window (minute buckets so
	# repeated UI refreshes in the same minute still hit the 5s TTL). A fixed
	# path keeps /tmp bounded on long-running routers; the embedded `window`
	# field prevents serving a cached 5m document for a 24h request.
	SS_KEY_SINCE=$(( SS_SINCE / 60000 ))
	SS_KEY_UNTIL=$(( SS_UNTIL / 60000 ))
	SS_WINDOW="${SS_KEY_SINCE}:${SS_KEY_UNTIL}"
	SS_CACHE="${OXIDNS_SUMMARY_CACHE:-$TMP_ROOT/oxidns-stats-summary.json}"
	SS_TTL="${OXIDNS_SUMMARY_TTL:-5}"
	SS_NOCACHE="${OXIDNS_NO_SUMMARY_CACHE:-0}"
	if [ "$SS_NOCACHE" != "1" ] && [ -f "$SS_CACHE" ] && [ ! -L "$SS_CACHE" ]; then
		SS_MTIME="$(stat -c %Y "$SS_CACHE" 2>/dev/null || stat -f %m "$SS_CACHE" 2>/dev/null || printf '0')"
		case "$SS_MTIME" in ''|*[!0-9]*) SS_MTIME=0 ;; esac
		SS_NOW="$(date +%s)"
		if [ $((SS_NOW - SS_MTIME)) -lt "$SS_TTL" ] && [ $((SS_NOW - SS_MTIME)) -ge 0 ] && \
			grep -Fq "\"window\":\"$SS_WINDOW\"" "$SS_CACHE" 2>/dev/null; then
			cat "$SS_CACHE"
			return 0
		fi
	fi

	SS_CLEANUP=""
	if [ -n "${OXIDNS_FIXTURE_METRICS:-}" ] && [ -r "$OXIDNS_FIXTURE_METRICS" ]; then
		SS_PROM="$OXIDNS_FIXTURE_METRICS"
	else
		metrics_core_get "/api/metrics" || return 1
		SS_PROM="$METRICS_BODY_FILE"; SS_CLEANUP="$METRICS_BODY_FILE"
	fi
	if [ -n "${OXIDNS_FIXTURE_STATS:-}" ] && [ -r "$OXIDNS_FIXTURE_STATS" ]; then
		SS_STATS="$OXIDNS_FIXTURE_STATS"
	else
		# The core's /stats/plugins endpoint enforces since_ms/until_ms
		# (required, since < until, span <= 24h). Calling it without a window
		# returns HTTP 400, which metrics_core_http reports as api_unavailable.
		metrics_core_get "/api/plugins/recorder_main/stats/plugins" \
			"since_ms=$SS_SINCE&until_ms=$SS_UNTIL" || return 1
		SS_STATS="$METRICS_BODY_FILE"; [ -z "$SS_CLEANUP" ] || [ "$SS_CLEANUP" = "$SS_STATS" ] || SS_CLEANUP="$SS_CLEANUP $METRICS_BODY_FILE"
	fi
	SS_CFG="${OXIDNS_FIXTURE_CONFIG:-${CONFIG_PATH:-/etc/oxidns/config.yaml}}"
	# Only create a throwaway empty config when the real one is unreadable.
	# NEVER redirect into SS_CFG here: it may be the live /etc/oxidns/config.yaml
	# and `: > file` would truncate it (config is read-only on this path).
	if [ ! -r "$SS_CFG" ]; then
		SS_CFG="$TMP_ROOT/oxidns-summary-empty.cfg"
		: > "$SS_CFG" 2>/dev/null || true
	fi

	SS_TIERS="$(stats_summary_tiers_json "$SS_PROM" "$SS_CFG")" || { printf '%s' "$SS_CLEANUP" | xargs -r rm -f 2>/dev/null || true; return 1; }
	SS_REGION="$(stats_summary_region_json "$SS_STATS")" || { printf '%s' "$SS_CLEANUP" | xargs -r rm -f 2>/dev/null || true; return 1; }
	SS_COUNTERS="$(stats_summary_counters_json "$SS_PROM" "$SS_STATS")" || { printf '%s' "$SS_CLEANUP" | xargs -r rm -f 2>/dev/null || true; return 1; }
	[ -n "$SS_CLEANUP" ] && rm -f $SS_CLEANUP 2>/dev/null || true

	SS_OUT="$(mktemp "$TMP_ROOT/oxidns-stats-summary.XXXXXX")" || return 1
	{
		printf '{"ok":true,"window":"%s","ts":%s,"tiers":%s,"region":%s,"counters":%s}\n' \
			"$SS_WINDOW" "$(date +%s)" "$SS_TIERS" "$SS_REGION" "$SS_COUNTERS"
	} > "$SS_OUT"
	# Return the exact document computed for THIS window: a concurrent caller
	# may replace the single rolling cache file between our mv and our read.
	SS_RESPONSE="$(cat "$SS_OUT")"
	if [ "$SS_NOCACHE" = "1" ]; then
		rm -f "$SS_OUT"
	else
		mv -f "$SS_OUT" "$SS_CACHE" 2>/dev/null || rm -f "$SS_OUT"
	fi
	printf '%s\n' "$SS_RESPONSE"
}


