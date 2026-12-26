# shellcheck shell=sh
# Config, listen/bootstrap inspection, reload/save, logs (C8)
yaml_scalar_clean() {
	sed 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^"//; s/"$//; s/^'\''//; s/'\''$//'
}

# ===== DNS hijack helpers: parse listen ports from config.yaml =====
# Extract "udp_server <listen>" / "tcp_server <listen>" lines from the
# plugins section. awk matches the first line and exits (no sed|head pipe,
# which can deadlock). Same YAML shape as the upstream svenshi config.
config_dns_listen() {
	[ -r "$CONFIG_PATH" ] || return 1
	awk '
		/^[^[:space:]#][^:]*:/ {
			top = $0;
			sub(/:.*/, "", top);
		}
		top != "plugins" { next }
		/^[[:space:]]*-[[:space:]]/ {
			item_type = "";
			in_args = 0;
			got = 0;
		}
		!got && /^[[:space:]]+type:[[:space:]]*[^[:space:]#]/ {
			t = $0;
			sub(/^[[:space:]]+type:[[:space:]]*/, "", t);
			sub(/[[:space:]].*$/, "", t);
			if (t == "udp_server" || t == "tcp_server")
				item_type = t;
		}
		/^[[:space:]]+args:/ { in_args = 1 }
		item_type != "" && in_args && !got && /^[[:space:]]+listen:[[:space:]]*[^[:space:]#]/ {
			l = $0;
			sub(/^[[:space:]]+listen:[[:space:]]*/, "", l);
			sub(/[[:space:]]*(#.*)?$/, "", l);
			gsub(/"/, "", l);
			print item_type " " l;
			got = 1;
		}
	' "$CONFIG_PATH"
}

# ":53" / "0.0.0.0:53" / "[::]:53" -> 53
hijack_port_of_listen() {
	[ -n "$1" ] || return 1
	L="$(printf '%s' "$1" | yaml_scalar_clean)"
	case "$L" in
		*:*) PORT="${L##*:}" ;;
		*) PORT="$L" ;;
	esac
	case "$PORT" in
		''|*[!0-9]*) return 1 ;;
	esac
	if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
		return 1
	fi
	printf '%s' "$PORT"
}

# Resolve effective DNS ports into DNS_UDP_PORT / DNS_TCP_PORT.
resolve_dns_ports() {
	DNS_UDP_PORT=""
	DNS_TCP_PORT=""
	if [ "${HIJACK_PORT_MODE:-auto}" = "manual" ]; then
		MANUAL_PORT="$(hijack_port_of_listen "${HIJACK_PORT:-}" || true)"
		[ -n "$MANUAL_PORT" ] || return 1
		DNS_UDP_PORT="$MANUAL_PORT"
		DNS_TCP_PORT="$MANUAL_PORT"
		return 0
	fi
	[ -r "$CONFIG_PATH" ] || return 1
	RAW="$(config_dns_listen || true)"
	UDP_LISTEN="$(printf '%s\n' "$RAW" | awk '/^udp_server /{sub(/^udp_server /,"");print;exit}')"
	TCP_LISTEN="$(printf '%s\n' "$RAW" | awk '/^tcp_server /{sub(/^tcp_server /,"");print;exit}')"
	DNS_UDP_PORT="$(hijack_port_of_listen "$UDP_LISTEN" || true)"
	DNS_TCP_PORT="$(hijack_port_of_listen "$TCP_LISTEN" || true)"
	if [ -z "$DNS_UDP_PORT" ] && [ -z "$DNS_TCP_PORT" ]; then
		return 1
	fi
	return 0
}

# ===== Bootstrap-loop warning detection =====
# An encrypted forward upstream addressed by hostname (tls/https/quic/h3)
# needs a dial_addr or bootstrap server when OxiDNS is also the system
# resolver: resolving that hostname goes back through OxiDNS itself, which is
# a loop. This is advisory only (a separate resolver still works), so it must
# never block validate or save. Print one hostname per offending upstream.
config_bootstrap_warnings() {
	CW_FILE="$1"
	[ -r "$CW_FILE" ] || return 0
	awk '
	function flush() {
		if (host != "" && !dial && !bootstrap) print host
		host = ""; dial = 0; bootstrap = 0
	}
	function parse_addr(v) {
		if (v !~ /^[A-Za-z][A-Za-z0-9+.-]*:\/\//) return
		sch = v; sub(/:\/\/.*/, "", sch); sch = tolower(sch)
		if (sch != "tls" && sch != "https" && sch != "quic" && sch != "h3") return
		authority = v; sub(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "", authority)
		sub(/[\/?#].*/, "", authority)
		at = index(authority, "@"); if (at > 0) authority = substr(authority, at + 1)
		if (substr(authority, 1, 1) == "[") return
		h = authority; colon = index(h, ":"); if (colon > 0) h = substr(h, 1, colon - 1)
		if (h == "" || h ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) return
		host = h
	}
	/^[[:space:]]*#/ { next }
	{
		line = $0
		sub(/^[[:space:]]*/, "", line)
		# A new upstream item starts with "- ".
		if (line ~ /^-[[:space:]]/) {
			flush()
			rest = line; sub(/^-[[:space:]]*/, "", rest)
			if (rest ~ /^addr:/) {
				v = rest; sub(/^addr:[[:space:]]*/, "", v); gsub(/["\047]/, "", v); parse_addr(v)
			}
			next
		}
		if (line ~ /^addr:/) {
			v = line; sub(/^addr:[[:space:]]*/, "", v); gsub(/["\047]/, "", v); parse_addr(v)
		} else if (line ~ /^dial_addr:/) {
			dial = 1
		} else if (line ~ /^bootstrap:/) {
			bootstrap = 1
		}
	}
	END { flush() }
	' "$1"
}

# Emit a JSON array of non-blocking bootstrap warnings for a config file.
# A2/A3: collect hosts into a temp file instead of piping into `while` (ash
# runs the loop in a subshell, so BW_SEP never survives to the next item and
# multiple warnings lose their comma); encode each message with json_string
# so quotes/backslashes/control bytes in a host cannot break the RPC JSON.
emit_bootstrap_warnings_json() {
	BW_WARN_FILE="$1"
	[ -r "$BW_WARN_FILE" ] || { printf '[]'; return 0; }
	BW_HOSTS="$(mktemp "$TMP_ROOT/oxidns-bw.XXXXXX")" || { printf '[]'; return 0; }
	config_bootstrap_warnings "$BW_WARN_FILE" > "$BW_HOSTS"
	BW_SEP=""
	printf '['
	while IFS= read -r BW_HOST; do
		[ -n "$BW_HOST" ] || continue
		printf '%s' "$BW_SEP"
		json_string "Encrypted upstream host $BW_HOST has no Dial address or Bootstrap server. When dnsmasq forwards queries to OxiDNS, resolving this host can loop back to OxiDNS."
		BW_SEP=","
	done < "$BW_HOSTS"
	rm -f "$BW_HOSTS"
	printf ']'
}

# ===== DNS hijack helpers: parse listen ports from config.yaml =====
# A firewall redirect is only useful when the target port really has a
# listener. Derive the status from the actual UDP/TCP sockets instead of the
# saved config: a saved-but-unapplied config, a stopped service or a bind
# failure must not show as a healthy hijack. Loopback listeners are valid
# here (fw4 redirects LAN :53 to a local listener), unlike a direct :53
# takeover which needs a LAN-reachable address.
# Fail closed: missing /proc files must never turn into a green state.
dns_port_listening_udp() {
	DNL_PORT="$1"
	DNL_PROC_NET="${OXIDNS_PROC_NET_DIR:-/proc/net}"
	[ -r "$DNL_PROC_NET/udp" ] || return 1
	DNL_HEX="$(awk -v p="$DNL_PORT" 'BEGIN { printf "%04X", p }')"
	[ -n "$DNL_HEX" ] || return 1
	if awk -v p="$DNL_HEX" '
		NR > 1 { split($2, a, ":"); if (toupper(a[2]) == p) { found = 1; exit } }
		END { exit found ? 0 : 1 }
	' "$DNL_PROC_NET/udp"; then
		return 0
	fi
	# ":PORT" may bind the IPv6 wildcard; with bindv6only=0 that socket also
	# accepts IPv4 traffic redirected to a local address.
	[ "$(cat /proc/sys/net/ipv6/bindv6only 2>/dev/null || echo 0)" = "0" ] || return 1
	[ -r "$DNL_PROC_NET/udp6" ] || return 1
	awk -v p="$DNL_HEX" '
		NR > 1 { split($2, a, ":"); if (toupper(a[2]) == p) { found = 1; exit } }
		END { exit found ? 0 : 1 }
	' "$DNL_PROC_NET/udp6"
}

dns_port_listening_tcp() {
	DNL_PORT="$1"
	DNL_PROC_NET="${OXIDNS_PROC_NET_DIR:-/proc/net}"
	[ -r "$DNL_PROC_NET/tcp" ] || return 1
	DNL_HEX="$(awk -v p="$DNL_PORT" 'BEGIN { printf "%04X", p }')"
	[ -n "$DNL_HEX" ] || return 1
	# state 0A = LISTEN
	if awk -v p="$DNL_HEX" '
		NR > 1 { split($2, a, ":"); if (toupper(a[2]) == p && toupper($4) == "0A") { found = 1; exit } }
		END { exit found ? 0 : 1 }
	' "$DNL_PROC_NET/tcp"; then
		return 0
	fi
	[ "$(cat /proc/sys/net/ipv6/bindv6only 2>/dev/null || echo 0)" = "0" ] || return 1
	[ -r "$DNL_PROC_NET/tcp6" ] || return 1
	awk -v p="$DNL_HEX" '
		NR > 1 { split($2, a, ":"); if (toupper(a[2]) == p && toupper($4) == "0A") { found = 1; exit } }
		END { exit found ? 0 : 1 }
	' "$DNL_PROC_NET/tcp6"
}

config_api_listen() {
	[ -r "$CONFIG_PATH" ] || return 1
	awk '
		/^[^[:space:]#][^:]*:/ {
			top = $0;
			sub(/:.*/, "", top);
			second = "";
		}
		top == "api" && /^[[:space:]]+http:[[:space:]]*[^[:space:]#]/ {
			sub(/^[[:space:]]+http:[[:space:]]*/, "", $0);
			print $0;
			exit;
		}
		top == "api" && /^[[:space:]]+http:[[:space:]]*$/ {
			second = "http";
			next;
		}
		top == "api" && second == "http" && /^[[:space:]]+listen:[[:space:]]*/ {
			sub(/^[[:space:]]+listen:[[:space:]]*/, "", $0);
			print $0;
			exit;
		}
	' "$CONFIG_PATH" | yaml_scalar_clean
}

webui_url_from_config() {
	LISTEN="$(config_api_listen || true)"
	[ -n "$LISTEN" ] || return 1
	LISTEN="${LISTEN#http://}"
	LISTEN="${LISTEN#https://}"
	case "$LISTEN" in
		*:*) ;;
		*) return 1 ;;
	esac
	HOST="${LISTEN%:*}"
	PORT="${LISTEN##*:}"
	case "$HOST" in
		''|'0.0.0.0'|'::'|'[::]')
			HOST="127.0.0.1"
			;;
	esac
	[ -n "$PORT" ] || return 1
	printf 'http://%s:%s/' "$HOST" "$PORT"
}


listen_host_from_config() {
	LISTEN="$(config_api_listen || true)"
	[ -n "$LISTEN" ] || return 1
	LISTEN="${LISTEN#http://}"
	LISTEN="${LISTEN#https://}"
	case "$LISTEN" in
		*:*) ;;
		*) return 1 ;;
	esac
	printf '%s' "${LISTEN%:*}"
}

is_loopback_host() {
	case "$1" in
		localhost|127.*|'::1'|'[::1]')
			return 0
			;;
	esac
	return 1
}

is_wildcard_host() {
	case "$1" in
		''|'0.0.0.0'|'::'|'[::]')
			return 0
			;;
	esac
	return 1
}

# Strict dotted-quad check, then require the address to be loopback or RFC1918.
# The prewarmer is a query client pointed at an OxiDNS listener on this box; it
# has no reason to reach a public resolver, and allowing one would turn a saved
# setting into an outbound query amplifier on a device with a public address.
is_private_ipv4() {
	case "$1" in
		'') return 1 ;;
	esac
	# The trailing `|| :` matters: awk exits 1 for a rejected address, and the
	# assignment would otherwise inherit that status and abort the caller under
	# `set -e` (this script runs with set -eu).
	PRIVATE_OCTETS="$(printf '%s' "$1" | awk -F. '
		NF != 4 { exit 1 }
		{
			for (i = 1; i <= 4; i++) {
				if ($i !~ /^[0-9]+$/ || $i + 0 > 255) exit 1
			}
			a = $1 + 0; b = $2 + 0
			if (a == 127) { print "loopback"; exit 0 }
			if (a == 10) { print "rfc1918"; exit 0 }
			if (a == 192 && b == 168) { print "rfc1918"; exit 0 }
			if (a == 172 && b >= 16 && b <= 31) { print "rfc1918"; exit 0 }
			if (a == 169 && b == 254) { print "linklocal"; exit 0 }
			exit 1
		}')" || :
	[ -n "$PRIVATE_OCTETS" ]
}

# The router's own LAN IPv4, so the prewarmer can offer "query myself through
# the LAN interface" on any network. The old code hardcoded 192.168.1.1, which
# silently pointed at nothing (or another device) whenever the LAN subnet was
# not 192.168.1.0/24. Empty result means "unknown"; callers must degrade
# gracefully rather than invent an address.
lan_ipv4_address() {
	LAN_ADDR=""
	if command -v uci >/dev/null 2>&1; then
		LAN_ADDR="$(uci -q get network.lan.ipaddr 2>/dev/null || true)"
		LAN_ADDR="${LAN_ADDR%%/*}"
	fi
	if [ -z "$LAN_ADDR" ] && command -v ip >/dev/null 2>&1; then
		for LAN_DEV in br-lan lan; do
			LAN_ADDR="$(ip -4 addr show "$LAN_DEV" 2>/dev/null \
				| sed -n 's/.*inet \([0-9.]*\)\/.*/\1/p' | head -n 1)"
			if [ -n "$LAN_ADDR" ]; then
				break
			fi
		done
	fi
	if [ -z "$LAN_ADDR" ] || ! is_private_ipv4 "$LAN_ADDR"; then
		LAN_ADDR=""
	fi
	printf '%s' "$LAN_ADDR"
}

# P1: build-info is expensive; cache it briefly. The cache key includes the
# binary mtime so a newly installed core is never reported with stale data.
build_info_json() {
	CACHE_FILE="$CORE_PROGRESS_DIR/build-info.cache"
	if [ -x "$OXIDNS_BIN" ]; then
		if [ -f "$CACHE_FILE" ] && [ ! -L "$CACHE_FILE" ]; then
			CACHE_AGE="$(($(date +%s) - $(stat_mtime "$CACHE_FILE" 2>/dev/null || printf '0')))"
			if [ "$CACHE_AGE" -ge 0 ] && [ "$CACHE_AGE" -lt "$BUILD_INFO_CACHE_TTL" ]; then
				cat "$CACHE_FILE" 2>/dev/null || true
				return 0
			fi
		fi
		BUILD_OUTPUT="$("$OXIDNS_BIN" build-info 2>/dev/null || true)"
		if [ -n "$BUILD_OUTPUT" ] && prepare_core_progress_dir; then
			printf '%s' "$BUILD_OUTPUT" > "$CACHE_FILE" 2>/dev/null || true
			chmod 600 "$CACHE_FILE" 2>/dev/null || true
		fi
		printf '%s' "$BUILD_OUTPUT"
	fi
}

json_value_from_string() {
	KEY="$1"
	JSON="$2"
	if command -v jsonfilter >/dev/null 2>&1; then
		printf '%s' "$JSON" | jsonfilter -e "@.$KEY" 2>/dev/null || true
	else
		VALUE="$(printf '%s' "$JSON" | sed -n "s/.*\"$KEY\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" | sed -n '1p')"
		printf '%s' "$VALUE" | decode_json_escapes
	fi
}

# C4: use jsonfilter when available; otherwise a formatting-tolerant awk
# fallback joins the file into one stream before matching each target object.
detect_rust_target_from_file() {
	TARGET_FILE="$1"
	ARCH="$2"
	[ -r "$TARGET_FILE" ] || return 1
	if command -v jsonfilter >/dev/null 2>&1; then
		TARGET_JSON="$(jsonfilter -i "$TARGET_FILE" -e '@' 2>/dev/null || true)"
		if [ -n "$TARGET_JSON" ]; then
			printf '%s' "$TARGET_JSON" | awk -v arch="$ARCH" '
				{
					gsub(/[\r\n]/, " ");
					stream = stream $0 " ";
				}
				END {
					n = split(stream, parts, /\{[^{}]*\}/);
					for (i = 1; i <= n; i++) {
						obj = parts[i];
						if (obj !~ /"rust_target"/) continue;
						if (index(obj, "\"" arch "\"") == 0) continue;
						if (match(obj, /"rust_target"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
							value = substr(obj, RSTART, RLENGTH);
							gsub(/^.*"/, "", value);
							gsub(/".*$/, "", value);
							print value;
							exit 0;
						}
					}
					exit 1;
				}
			' && return 0
		fi
	fi
	awk -v arch="$ARCH" '
		{
			gsub(/[\r\n]/, " ");
			stream = stream $0 " ";
		}
		END {
			n = split(stream, parts, /\{[^{}]*\}/);
			for (i = 1; i <= n; i++) {
				obj = parts[i];
				if (obj !~ /"rust_target"/) continue;
				if (index(obj, "\"" arch "\"") == 0) continue;
				if (match(obj, /"rust_target"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
					value = substr(obj, RSTART, RLENGTH);
					gsub(/^.*"/, "", value);
					gsub(/".*$/, "", value);
					print value;
					exit 0;
				}
			}
			exit 1;
		}
	' "$TARGET_FILE"
}

detect_rust_target() {
	ARCH="$(uname -m 2>/dev/null || printf unknown)"
	if detect_rust_target_from_file "$TARGETS_FILE" "$ARCH"; then
		return 0
	fi
	case "$ARCH" in
		x86_64|amd64)
			printf 'x86_64-unknown-linux-musl'
			;;
		aarch64|arm64)
			printf 'aarch64-unknown-linux-musl'
			;;
		i386|i686)
			printf 'i686-unknown-linux-musl'
			;;
		armv7l|armv7)
			printf 'armv7-unknown-linux-musleabihf'
			;;
		armv6l|armv6)
			printf 'arm-unknown-linux-musleabihf'
			;;
		armv5*|armv4*)
			printf 'arm-unknown-linux-musleabi'
			;;
		mips)
			printf 'mips-unknown-linux-musl'
			;;
		mipsel|mipsle)
			printf 'mipsel-unknown-linux-musl'
			;;
		*)
			return 1
			;;
	esac
}

# Find the core PID straight from /proc. The kernel sets /proc/<pid>/comm to
# the executable name (oxidns -- six characters, well inside the 16-byte comm
# limit), so matching comm is exact and needs no external applet. Walking
# /proc is the single, universal path: pidof/pgrep are optional BusyBox applets
# that are absent on some firmware builds, and cmdline adds nothing because a
# process whose comm differs from oxidns is not the core we want to measure.
# Process runtime for the status view. The core's /api/metrics exposes
# forward/cache/server counters only, so uptime, CPU and RSS of the running
# binary come from /proc. Linux accounts clock ticks in USER_HZ (100 on most
# targets, but read it from getconf where available); CPU is the average
# since process start. null when the core is not running, so the view can
# tell "idle" from "down".
process_json() {
	PROC_PID="$(find_core_pid)"
	case "$PROC_PID" in
		''|*[!0-9]*) printf 'null'; return ;;
	esac
	# /proc/uptime is virtualised in containers and then disagrees with the
	# boot-relative starttime; wall clock minus /proc/stat btime does not.
	PROC_BTIME="$(awk '/^btime / { print $2; exit }' /proc/stat 2>/dev/null)"
	PROC_NOW="$(date +%s 2>/dev/null)"
	# Drop "pid (comm)" first: the comm field may contain spaces, which would
	# shift every following field.
	PROC_STAT="$(sed 's/^[^)]*) //' "/proc/$PROC_PID/stat" 2>/dev/null)"
	PROC_RSS="$(awk '/^VmRSS:/ { print $2; exit }' "/proc/$PROC_PID/status" 2>/dev/null)"
	[ -n "$PROC_BTIME" ] && [ -n "$PROC_NOW" ] && [ -n "$PROC_STAT" ] && [ -n "$PROC_RSS" ] || {
		printf 'null'
		return
	}
	PROC_HZ=100
	if command -v getconf >/dev/null 2>&1; then
		PROC_HZ="$(getconf CLK_TCK 2>/dev/null || printf '100')"
	fi
	case "$PROC_HZ" in ''|*[!0-9]*) PROC_HZ=100 ;; esac
	# With "pid (comm)" removed, field 3 (state) is $1, so utime is $12,
	# stime $13 and starttime $20.
	set -- $PROC_STAT
	awk -v now="$PROC_NOW" -v btime="$PROC_BTIME" -v ut="${12:-0}" -v st="${13:-0}" -v start="${20:-0}" \
		-v rsskb="$PROC_RSS" -v pid="$PROC_PID" -v hz="$PROC_HZ" 'BEGIN {
		alive = now - btime - start / hz
		if (alive < 1) alive = 1
		printf "{\"pid\":%d,\"uptime_ms\":%.0f,\"cpu_percent\":%.2f,\"memory_mb\":%.1f}", \
			pid, alive * 1000, (ut + st) / hz / alive * 100, rsskb / 1024
	}' 2>/dev/null || printf 'null'
}

emit_status() {
	load_settings
	# S9: status must be side-effect free. Broken runtime links are repaired
	# only by the service start path (init.d restore_core_links) and installs.
	ENABLED=0
	RUNNING=0
	CORE_INSTALLED=0
	WEBUI_INSTALLED=0
	WEBUI_LOCAL_ONLY=0
	WEBUI_WILDCARD=0
	BUILD_JSON="$(build_info_json)"
	CORE_VERSION="$(json_value_from_string version "$BUILD_JSON")"
	CORE_BUNDLE_VALUE="$(json_value_from_string bundle "$BUILD_JSON")"
	CORE_TARGET="$(detect_rust_target 2>/dev/null || printf unknown)"
	WEBUI_URL="$(webui_url_from_config 2>/dev/null || true)"
	WEBUI_LISTEN="$(config_api_listen 2>/dev/null || true)"
	WEBUI_HOST="$(listen_host_from_config 2>/dev/null || true)"

	if [ -x "$OXIDNS_BIN" ]; then CORE_INSTALLED=1; fi
	if [ -d "$WEBUI_DIR" ]; then WEBUI_INSTALLED=1; fi
	if is_loopback_host "$WEBUI_HOST"; then WEBUI_LOCAL_ONLY=1; fi
	if is_wildcard_host "$WEBUI_HOST"; then WEBUI_WILDCARD=1; fi
	if service_enabled; then ENABLED=1; fi
	if service_running; then RUNNING=1; fi

	printf '{'
	printf '"ok":true,'
	printf '"backend":"rpcd",'
	printf '"core":{"installed":'
	json_bool "$CORE_INSTALLED"
	printf ',"version":'
	json_string "$CORE_VERSION"
	printf ',"bundle":'
	json_string "$CORE_BUNDLE_VALUE"
	printf ',"target":'
	json_string "$CORE_TARGET"
	printf ',"binary_path":'
	json_string "$OXIDNS_BIN"
	printf '}'
	printf ',"service":'
	json_string "$SERVICE_NAME"
	printf ',"config_path":'
	json_string "$CONFIG_PATH"
	printf ',"working_dir":'
	json_string "$WORKING_DIR"
	printf ',"service_status":{"running":'
	json_bool "$RUNNING"
	printf ',"enabled":'
	json_bool "$ENABLED"
	printf ',"init_script":'
	json_string "$(init_script)"
	printf '}'
	printf ',"webui":{"installed":'
	json_bool "$WEBUI_INSTALLED"
	printf ',"url":'
	json_string "$WEBUI_URL"
	printf ',"listen":'
	json_string "$WEBUI_LISTEN"
	printf ',"local_only":'
	json_bool "$WEBUI_LOCAL_ONLY"
	printf ',"wildcard":'
	json_bool "$WEBUI_WILDCARD"
	printf ',"path":'
	json_string "$WEBUI_DIR"
	printf '}'
	printf ',"persist":{"enabled":'
	json_bool "$PERSIST_CORE"
	printf ',"core_dir":'
	json_string "$PERSIST_DIR"
	printf ',"binary":'
	json_string "$PERSIST_BIN"
	printf ',"webui":'
	json_string "$PERSIST_WEBUI"
	printf ',"binary_saved":'
	if [ -x "$PERSIST_BIN" ]; then json_bool 1; else json_bool 0; fi
	printf ',"webui_saved":'
	if [ -d "$PERSIST_WEBUI" ]; then json_bool 1; else json_bool 0; fi
	printf '}'
	# S7: rebuild the build object from parsed values through json_string;
	# never inject the raw output of an external binary into the JSON stream.
	printf ',"build":'
	if printf '%s' "$BUILD_JSON" | grep -q '^{'; then
		printf '{"version":'
		json_string "$CORE_VERSION"
		printf ',"bundle":'
		json_string "$CORE_BUNDLE_VALUE"
		printf ',"target":'
		json_string "$(json_value_from_string target "$BUILD_JSON")"
		printf '}'
	else
		printf 'null'
	fi
	printf ',"process":'
	process_json
	printf '}\n'
}

syslog_service_event() {
	command -v logger >/dev/null 2>&1 || return 0
	logger -t luci-app-oxidns "$1" >/dev/null 2>&1 || true
	return 0
}

# procd stop is asynchronous. Starting before the old instance is removed
# reuses it, and procd's instance update retains its stdout/stderr settings.
stop_service_and_wait() {
	local init_path="$1"
	local stop_deadline service_json root_type service_type instances_type instances
	if ! command -v ubus >/dev/null 2>&1 || ! command -v jsonfilter >/dev/null 2>&1; then
		printf 'cannot wait for OxiDNS to stop: ubus and jsonfilter are required\n' >&2
		return 1
	fi
	"$init_path" stop || return 1
	stop_deadline=$(($(date +%s) + 10))
	while :; do
		if ! service_json="$(ubus -t 2 call service list '{"name":"oxidns"}' 2>/dev/null)" ||
			! root_type="$(printf '%s' "$service_json" | jsonfilter -t '@' 2>/dev/null)"; then
			printf 'failed to query OxiDNS service state while stopping\n' >&2
			return 1
		fi
		if [ "$root_type" != object ]; then
			printf 'invalid OxiDNS service state while stopping\n' >&2
			return 1
		fi
		service_type="$(printf '%s' "$service_json" | jsonfilter -t '@.oxidns' 2>/dev/null || true)"
		instances_type="$(printf '%s' "$service_json" | jsonfilter -t '@.oxidns.instances' 2>/dev/null || true)"
		case "$service_type:$instances_type" in
			:|object:|object:object) ;;
			*) printf 'invalid OxiDNS service instance state while stopping\n' >&2; return 1 ;;
		esac
		# Missing service/instances and an empty instances object are all stopped.
		# Keep waiting even for running:false while the old instance still exists.
		instances="$(printf '%s' "$service_json" | jsonfilter -t '@.oxidns.instances[*]' 2>/dev/null || true)"
		[ -n "$instances" ] || return 0
		if [ "$(date +%s)" -ge "$stop_deadline" ]; then
			printf 'timed out waiting for the old OxiDNS service instance to be removed\n' >&2
			return 1
		fi
		sleep 1
	done
}

run_init_action() {
	case "$2" in
		restart)
			stop_service_and_wait "$1" && "$1" start
			;;
		stop)
			stop_service_and_wait "$1"
			;;
		*)
			"$1" "$2"
			;;
	esac
}

run_service() {
	load_settings
	ACTION="$1"
	INIT="$(init_script)"
	case "$ACTION" in
		start|restart|enable)
			if [ ! -x "$OXIDNS_BIN" ]; then
				syslog_service_event "service $ACTION ignored: OxiDNS core is not installed"
				json_error "core_not_installed" "Install the OxiDNS core before using service controls"
				return 1
			fi
			;;
	esac
	if [ ! -x "$INIT" ]; then
		syslog_service_event "service $ACTION failed: init script not found: $INIT"
		json_error "service_unavailable" "init script not found: $INIT"
		return 1
	fi
	SERVICE_OUT="$(mktemp "$TMP_ROOT/luci-oxidns-service.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary service output file"
		return 1
	}
	if run_init_action "$INIT" "$ACTION" >"$SERVICE_OUT" 2>&1; then
		rm -f "$SERVICE_OUT"
		case "$ACTION" in
			start|restart)
				# procd starts the core asynchronously; do not report success
				# until the new process serves the management API, so the
				# metrics/statistics page never hits api_unavailable.
				if ! wait_for_core_api_ready; then
					syslog_service_event "service $ACTION failed: core API not ready: $WAIT_API_DETAIL"
					json_error "core_api_not_ready" "service $ACTION started but the core API is not ready: $WAIT_API_DETAIL"
					return 1
				fi
				;;
		esac
		syslog_service_event "service $ACTION succeeded"
		printf '{"ok":true,"action":'
		json_string "$ACTION"
		printf '}\n'
	else
		MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
		rm -f "$SERVICE_OUT"
		SHORT_MSG="$(printf '%.200s' "${MSG:-service action failed}")"
		syslog_service_event "service $ACTION failed: $SHORT_MSG"
		json_error "service_failed" "${MSG:-service action failed}"
		return 1
	fi
}

# Opaque conflict token for config_save / config_read. Second-resolution
# mtime alone misses a second edit within the same second, so combine mtime,
# byte size and a short SHA-256 of the content. The UI treats this as an
# opaque string and only echoes it back as base_mtime.
config_fingerprint() {
	CF_PATH="$1"
	[ -e "$CF_PATH" ] || return 0
	CF_MTIME="$(stat_mtime "$CF_PATH" 2>/dev/null || printf '0')"
	CF_SIZE="$(file_size_bytes "$CF_PATH" 2>/dev/null || printf '0')"
	CF_SHA=""
	if command -v sha256sum >/dev/null 2>&1; then
		CF_SHA="$(sha256sum "$CF_PATH" 2>/dev/null | awk '{ print substr($1, 1, 16) }' || true)"
	fi
	[ -n "$CF_SHA" ] || CF_SHA="nosha"
	printf '%s-%s-%s' "$CF_MTIME" "$CF_SIZE" "$CF_SHA"
}

# Epoch seconds of a file's mtime; 0 when it cannot be determined.
#
# `stat` is a hard dependency (coreutils-stat), but a stripped image must not
# silently turn every mtime into 0: cache-age comparisons would always look
# stale, and config_save compares mtime to detect an edit made elsewhere --
# with 0 on both sides that check can never fire. So keep a libc-only fallback
# (busybox `date -r FILE`, which stats through libc, not the applet) and
# validate that the winner is numeric: GNU `stat -f` means "filesystem status"
# and would otherwise emit a bare `%m` into the JSON stream.
stat_mtime() {
	[ -e "$1" ] || { printf '0'; return 0; }
	MTIME_VALUE="$(stat -c %Y "$1" 2>/dev/null \
		|| stat -f %m "$1" 2>/dev/null \
		|| date -r "$1" +%s 2>/dev/null \
		|| printf '')"
	case "$MTIME_VALUE" in
		''|*[!0-9]*) printf '0' ;;
		*) printf '%s' "$MTIME_VALUE" ;;
	esac
}

emit_config_read() {
	load_settings
	if [ ! -r "$CONFIG_PATH" ] || [ -L "$CONFIG_PATH" ]; then
		printf '{"ok":false,"code":"config_not_found","message":"configuration file not found or is a symlink","path":'
		json_string "$CONFIG_PATH"
		printf '}\n'
		return 1
	fi
	CONFIG_BYTES="$(file_size_bytes "$CONFIG_PATH")"
	if [ "$CONFIG_BYTES" -gt "$MAX_JSON_FILE_BYTES" ]; then
		json_detailed_error "config_too_large" "configuration file exceeds the readable size limit" "config_read" "path=$CONFIG_PATH size=$CONFIG_BYTES limit=$MAX_JSON_FILE_BYTES"
		return 1
	fi
	printf '{'
	printf '"ok":true,'
	printf '"path":'
	json_string "$CONFIG_PATH"
	printf ',"mtime":'
	json_string "$(config_fingerprint "$CONFIG_PATH")"
	printf ',"content":'
	json_file_string "$CONFIG_PATH"
	printf '}\n'
}

safe_single_line_value() {
	printf '%s' "$1" | awk '
		BEGIN { ok = 1; cr = sprintf("%c", 13) }
		NR > 1 { ok = 0 }
		index($0, cr) { ok = 0 }
		END { exit ok ? 0 : 1 }
	'
}

json_field_string() {
	NAME="$1"
	VALUE="$2"
	printf '"%s":' "$NAME"
	json_string "$VALUE"
}

emit_settings_read() {
	load_settings
	TOKEN_SET=0
	PROXY_SET=0
	if [ -n "$GITHUB_TOKEN" ]; then TOKEN_SET=1; fi
	if [ -n "$DOWNLOAD_PROXY" ]; then PROXY_SET=1; fi
	printf '{'
	printf '"ok":true,'
	json_field_string core_repository "$CORE_REPOSITORY"
	printf ','
	json_field_string core_bundle "$CORE_BUNDLE"
	printf ','
	json_field_string config_path "$CONFIG_PATH"
	printf ','
	json_field_string working_dir "$WORKING_DIR"
	printf ',"log_syslog":'
	json_bool "$LOG_SYSLOG"
	printf ',"persist_core":'
	json_bool "$PERSIST_CORE"
	printf ',"allow_core_upload":'
	json_bool "$ALLOW_CORE_UPLOAD"
	printf ','
	json_field_string download_proxy ""
	printf ','
	json_field_string github_token ''
	printf ',"download_proxy_set":'
	json_bool "$PROXY_SET"
	printf ',"github_token_set":'
	json_bool "$TOKEN_SET"
	# Optional trailing JSON fields, used by settings_save to report whether
	# the running procd instance must be restarted to pick up the new values.
	printf '%s}\n' "${1:-}"
}

settings_value() {
	KEY="$1"
	INPUT="$2"
	VALUE="$(input_value "$KEY" "$INPUT")"
	if ! safe_single_line_value "$VALUE"; then
		return 1
	fi
	printf '%s' "$VALUE"
}

# R6/R12: callbacks perform only uci set/delete. uci_transaction owns the
# lock, commit check and revert-on-failure; no write error is swallowed.
settings_save_apply() {
	uci -q set oxidns.main=settings || return 1
	uci -q set "oxidns.main.core_repository=$REPOSITORY_VALUE" || return 1
	uci -q set "oxidns.main.core_bundle=$BUNDLE_VALUE" || return 1
	uci -q set "oxidns.main.config_path=$CONFIG_VALUE" || return 1
	uci -q set "oxidns.main.working_dir=$WORKING_VALUE" || return 1
	uci -q set "oxidns.main.log_syslog=$LOG_SYSLOG_VALUE" || return 1
	uci -q set "oxidns.main.persist_core=$PERSIST_CORE_VALUE" || return 1
	uci -q set "oxidns.main.allow_core_upload=$ALLOW_UPLOAD_VALUE" || return 1
	uci_delete_if_present oxidns.main.api_base_url || return 1
	uci_delete_if_present oxidns.main.install_mode || return 1
	uci_delete_if_present oxidns.main.service_name || return 1
	uci_delete_if_present oxidns.main.package_feed_url || return 1
	uci_delete_if_present oxidns.main.manifest_url || return 1

	CLEAR_PROXY="$(input_bool clear_download_proxy "$INPUT")"
	if [ "$CLEAR_PROXY" = "1" ]; then
		uci_delete_if_present oxidns.main.download_proxy || return 1
	elif [ -n "$PROXY_VALUE" ]; then
		uci -q set "oxidns.main.download_proxy=$PROXY_VALUE" || return 1
	elif [ -z "$DOWNLOAD_PROXY" ]; then
		uci_delete_if_present oxidns.main.download_proxy || return 1
	fi

	CLEAR_TOKEN="$(input_bool clear_github_token "$INPUT")"
	if [ "$CLEAR_TOKEN" = "1" ]; then
		uci_delete_if_present oxidns.main.github_token || return 1
	elif [ -n "$NEW_TOKEN" ]; then
		uci -q set "oxidns.main.github_token=$NEW_TOKEN" || return 1
	fi
	return 0
}

emit_settings_save() {
	INPUT="$(cat)"
	if ! command -v uci >/dev/null 2>&1; then
		json_error "uci_unavailable" "uci command not found"
		return 1
	fi
	load_settings
	# Snapshot the values the running procd instance was started with. UCI
	# changes alone do not alter -c/-d or stdout/stderr of an active service.
	OLD_CONFIG_PATH="$CONFIG_PATH"
	OLD_WORKING_DIR="$WORKING_DIR"
	OLD_LOG_SYSLOG="$LOG_SYSLOG"

	if ! REPOSITORY_VALUE="$(settings_value core_repository "$INPUT")" ||
		! BUNDLE_VALUE="$(settings_value core_bundle "$INPUT")" ||
		! CONFIG_VALUE="$(settings_value config_path "$INPUT")" ||
		! WORKING_VALUE="$(settings_value working_dir "$INPUT")" ||
		! PROXY_VALUE="$(settings_value download_proxy "$INPUT")"; then
		json_error "invalid_settings" "settings values must be single-line strings"
		return 1
	fi

	[ -n "$REPOSITORY_VALUE" ] || REPOSITORY_VALUE="$DEFAULT_CORE_REPOSITORY"
	[ -n "$BUNDLE_VALUE" ] || BUNDLE_VALUE="$DEFAULT_CORE_BUNDLE"
	[ -n "$CONFIG_VALUE" ] || CONFIG_VALUE="$DEFAULT_CONFIG_PATH"
	[ -n "$WORKING_VALUE" ] || WORKING_VALUE="$DEFAULT_WORKING_DIR"
	LOG_SYSLOG_VALUE="$LOG_SYSLOG"
	if input_has_key log_syslog "$INPUT"; then
		LOG_SYSLOG_VALUE="$(input_value log_syslog "$INPUT")"
		case "$LOG_SYSLOG_VALUE" in
			0|1) ;;
			*)
				json_error "invalid_log_syslog" "log_syslog must be 0 or 1"
				return 1
				;;
		esac
	fi
	PERSIST_CORE_VALUE="$PERSIST_CORE"
	if input_has_key persist_core "$INPUT"; then
		PERSIST_CORE_VALUE="$(input_value persist_core "$INPUT")"
		case "$PERSIST_CORE_VALUE" in
			0|1) ;;
			*)
				json_error "invalid_persist_core" "persist_core must be 0 or 1"
				return 1
				;;
		esac
	fi
	ALLOW_UPLOAD_VALUE="$ALLOW_CORE_UPLOAD"
	if input_has_key allow_core_upload "$INPUT"; then
		ALLOW_UPLOAD_VALUE="$(input_value allow_core_upload "$INPUT")"
		case "$ALLOW_UPLOAD_VALUE" in
			0|1) ;;
			*)
				json_error "invalid_allow_core_upload" "allow_core_upload must be 0 or 1"
				return 1
				;;
		esac
	fi

	if ! valid_repo_slug "$REPOSITORY_VALUE"; then
		json_error "invalid_core_repository" "core_repository must use owner/repo format"
		return 1
	fi
	# Proxy URLs and tokens are stored as single UCI strings and may carry
	# credentials; restrict them to a conservative single-line character set.
	if [ -n "$PROXY_VALUE" ] && ! printf '%s' "$PROXY_VALUE" | grep -Eq '^[][A-Za-z0-9._~:/@!$&()*+,;=%-]+$'; then
		json_error "invalid_download_proxy" "download_proxy must be a single-line proxy URL"
		return 1
	fi

	case "$BUNDLE_VALUE" in
		full|standard|minimal) ;;
		*)
			json_error "invalid_core_bundle" "core_bundle must be one of full, standard, minimal"
			return 1
			;;
	esac
	if ! valid_config_path_setting "$CONFIG_VALUE"; then
		json_error "invalid_config_path" "config_path must be an absolute OxiDNS-related file path"
		return 1
	fi
	if ! valid_working_dir_setting "$WORKING_VALUE"; then
		json_error "invalid_working_dir" "working_dir must be an absolute OxiDNS-related directory path"
		return 1
	fi

	NEW_TOKEN="$(input_value github_token "$INPUT")"
	if [ -n "$NEW_TOKEN" ] && { ! safe_single_line_value "$NEW_TOKEN" || ! printf '%s' "$NEW_TOKEN" | grep -Eq '^[A-Za-z0-9_.-]+$'; }; then
		json_error "invalid_token" "github_token must be a single-line token without spaces or quotes"
		return 1
	fi

	if ! uci_transaction oxidns settings_save_apply; then
		json_error "settings_save_failed" "failed to commit oxidns settings"
		return 1
	fi
	# Report which runtime-sensitive fields changed so the UI can tell the
	# operator to restart OxiDNS instead of claiming the new values are live.
	SETTINGS_RESTART_FIELDS=''
	[ "$CONFIG_VALUE" = "$OLD_CONFIG_PATH" ] || \
		SETTINGS_RESTART_FIELDS="${SETTINGS_RESTART_FIELDS:+$SETTINGS_RESTART_FIELDS,}\"config_path\""
	[ "$WORKING_VALUE" = "$OLD_WORKING_DIR" ] || \
		SETTINGS_RESTART_FIELDS="${SETTINGS_RESTART_FIELDS:+$SETTINGS_RESTART_FIELDS,}\"working_dir\""
	[ "$LOG_SYSLOG_VALUE" = "$OLD_LOG_SYSLOG" ] || \
		SETTINGS_RESTART_FIELDS="${SETTINGS_RESTART_FIELDS:+$SETTINGS_RESTART_FIELDS,}\"log_syslog\""
	SETTINGS_RESTART_REQUIRED=0
	[ -z "$SETTINGS_RESTART_FIELDS" ] || SETTINGS_RESTART_REQUIRED=1
	emit_settings_read ",\"restart_required\":$(json_bool "$SETTINGS_RESTART_REQUIRED"),\"restart_required_fields\":[$SETTINGS_RESTART_FIELDS]"
}

# C1: shared JSON string decoder for the no-jsonfilter fallback. Handles the
# escapes LuCI emits (\n, \t, \r, \", \\, \/) and basic \uXXXX (including
# surrogate pairs) as UTF-8.
decode_json_escapes() {
	# C locale makes awk %c emit raw UTF-8 bytes rather than UTF-8-encoded
	# Latin-1 characters on BusyBox/gawk, so \uXXXX decodes identically on
	# OpenWrt and development hosts.
	LC_ALL=C awk '
		BEGIN { ORS = "" }
		function hexval(c) {
			c = tolower(c);
			return index("0123456789abcdef", c) - 1;
		}
		function codepoint(s,  i, v) {
			v = 0;
			for (i = 1; i <= 4; i++)
				v = v * 16 + hexval(substr(s, i, 1));
			return v;
		}
		function utf8(cp,  s) {
			if (cp < 128) return sprintf("%c", cp);
			if (cp < 2048) return sprintf("%c%c", 192 + int(cp / 64), 128 + cp % 64);
			if (cp < 65536) return sprintf("%c%c%c", 224 + int(cp / 4096),
				128 + int(cp / 64) % 64, 128 + cp % 64);
			return sprintf("%c%c%c%c", 240 + int(cp / 16384),
				128 + int(cp / 4096) % 64, 128 + int(cp / 64) % 64, 128 + cp % 64);
		}
		{
			if (NR > 1) printf "\n";
			s = $0;
			out = "";
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1);
				if (c != "\\") { out = out c; continue; }
				e = substr(s, i + 1, 1);
				if (e == "n") { out = out "\n"; i++; }
				else if (e == "t") { out = out "\t"; i++; }
				else if (e == "r") { out = out "\r"; i++; }
				else if (e == "b") { out = out sprintf("%c", 8); i++; }
				else if (e == "f") { out = out sprintf("%c", 12); i++; }
				else if (e == "\"" || e == "\\" || e == "/") { out = out e; i++; }
				else if (e == "u") {
					hex = substr(s, i + 2, 4);
					if (hex !~ /^[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]$/) {
						out = out "\\u";
						i++;
					} else {
						cp = codepoint(hex);
						i += 5;
						if (cp >= 55296 && cp <= 56319) {
							lowhex = substr(s, i + 3, 4);
							low = -1;
							if (substr(s, i + 1, 2) == "\\u" &&
								lowhex ~ /^[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]$/)
								low = codepoint(lowhex);
							if (low >= 56320 && low <= 57343) {
								cp = 65536 + (cp - 55296) * 1024 + (low - 56320);
								i += 6;
							} else {
								cp = 65533;
							}
						} else if (cp >= 56320 && cp <= 57343) {
							cp = 65533;
						}
						out = out utf8(cp);
					}
				}
				else out = out c;
			}
			printf "%s", out;
		}
	'
}

# A malformed body makes jsonfilter emit nothing, so input_value() cannot tell
# "field missing" from "request unparseable". Check the whole body only when a
# required field came back empty: then config_save can report the real cause
# instead of blaming the configuration content. Empty input stays valid here;
# methods that require a field still return their own missing_* error.
json_body_valid() {
	command -v jsonfilter >/dev/null 2>&1 || return 0
	printf '%s' "$1" | jsonfilter -e '@' >/dev/null 2>&1
}

input_value() {
	KEY="$1"
	INPUT="$2"
	if command -v jsonfilter >/dev/null 2>&1; then
		printf '%s' "$INPUT" | jsonfilter -e "@.$KEY" 2>/dev/null || true
	else
		# Extract the raw JSON string (honouring escaped quotes/backslashes),
		# then decode it with the shared decoder.
		VALUE="$(printf '%s' "$INPUT" | awk -v key="$KEY" '{
			s = $0;
			needle = "\"" key "\"";
			found = 0;
			while ((pos = index(s, needle)) > 0) {
				s = substr(s, pos + length(needle));
				if (s ~ /^[[:space:]]*:/) { found = 1; break; }
			}
			if (!found) next;
			sub(/^[[:space:]]*:[[:space:]]*/, "", s);
			# Numeric / boolean literals are not quoted. Fallback parsing used
			# to skip them, so on devices without jsonfilter every numeric RPC
			# argument (since_ms, until_ms, limit, ...) arrived empty and the
			# recorder stats endpoints answered HTTP 400.
			if (substr(s, 1, 1) != "\"") {
				sub(/[,}].*$/, "", s);
				sub(/[[:space:]]+$/, "", s);
				if (s ~ /^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/ || \
				    s == "true" || s == "false" || s == "null") {
					if (s == "null") s = "";
					print s;
					exit;
				}
				next;
			}
			s = substr(s, 2);
			out = "";
			for (i = 1; i <= length(s); i++) {
				c = substr(s, i, 1);
				if (c == "\\" && i < length(s)) {
					out = out c substr(s, i + 1, 1);
					i++;
				} else if (c == "\"") break;
				else out = out c;
			}
			print out;
			exit;
		}')"
		printf '%s' "$VALUE" | decode_json_escapes
	fi
}

input_has_key() {
	KEY="$1"
	INPUT="$2"
	printf '%s' "$INPUT" | grep -q "\"$KEY\"[[:space:]]*:"
}

input_bool() {
	KEY="$1"
	INPUT="$2"
	VALUE="$(input_value "$KEY" "$INPUT")"
	case "$VALUE" in
		1|true|TRUE|yes|YES|on|ON)
			printf '1'
			;;
		*)
			printf '0'
			;;
	esac
}

path_is_under() {
	CHILD="$1"
	PARENT="$2"
	[ -n "$CHILD" ] && [ -n "$PARENT" ] || return 1
	case "$CHILD" in
		"$PARENT"/*)
			return 0
			;;
	esac
	return 1
}

# S6: resolve symlinks before any path is used for deletion, and reject any
# path that still contains a parent reference or a glob metacharacter.
resolved_path() {
	RESOLVED_PATH_VALUE="$1"
	case "$RESOLVED_PATH_VALUE" in
		/*) ;;
		*) return 1 ;;
	esac
	path_has_parent_ref "$RESOLVED_PATH_VALUE" && return 1
	case "$RESOLVED_PATH_VALUE" in
		*'*'*|*'?'*|*'['*|*']'*) return 1 ;;
	esac
	if printf '%s' "$RESOLVED_PATH_VALUE" | grep -q '[[:cntrl:]]'; then
		return 1
	fi
	if command -v readlink >/dev/null 2>&1 && readlink -f "$RESOLVED_PATH_VALUE" >/dev/null 2>&1; then
		RESOLVED_PATH_VALUE="$(readlink -f "$RESOLVED_PATH_VALUE")"
	fi
	# OpenWrt maps /var -> /tmp with a symlink, so readlink -f rewrites the
	# canonical /var/lib/oxidns into /tmp/lib/oxidns. The allowlists below are
	# written in /var terms, so fold that one known tree back to its /var
	# spelling. Only the oxidns subtree is folded (never /etc, never a symlink
	# that resolves elsewhere), and /tmp/oxidns-* is left untouched.
	case "$RESOLVED_PATH_VALUE" in
		/tmp/lib/oxidns|/tmp/lib/oxidns/*)
			RESOLVED_PATH_VALUE="/var${RESOLVED_PATH_VALUE#/tmp}"
			;;
	esac
	path_has_parent_ref "$RESOLVED_PATH_VALUE" && return 1
	printf '%s' "$RESOLVED_PATH_VALUE"
}

# Exact-name allowlists replace the old "basename merely contains oxidns" rule.
oxidns_named_path() {
	PATH_VALUE="$1"
	RESOLVED="$(resolved_path "$PATH_VALUE")" || return 1
	BASE_NAME="$(basename "$RESOLVED" 2>/dev/null || printf '')"
	DIR_NAME="$(dirname "$RESOLVED" 2>/dev/null || printf '')"
	case "$DIR_NAME/$BASE_NAME" in
		/etc/oxidns/config.yaml|\
		/etc/oxidns/oxidns.yaml|\
		/etc/oxidns/oxidns.yml|\
		/var/lib/oxidns/config.yaml|\
		"$DEFAULT_WORKING_DIR"/config.yaml)
			return 0
			;;
	esac
	return 1
}

safe_remove_config_path() {
	PATH_VALUE="$1"
	oxidns_named_path "$PATH_VALUE" || return 1
	[ ! -d "$PATH_VALUE" ] || return 1
	[ ! -L "$PATH_VALUE" ] || return 1
	return 0
}

# Only the runtime working directory may be removed: never /etc/oxidns (rules
# and prewarm data) and never a top-level filesystem directory.
safe_remove_working_dir() {
	PATH_VALUE="$1"
	RESOLVED="$(resolved_path "$PATH_VALUE")" || return 1
	case "$RESOLVED" in
		/var/lib/oxidns|/var/lib/oxidns/*|/tmp/oxidns-*)
			;;
		*)
			return 1
			;;
	esac
	# Rules and the prewarm list are data, never part of a core cleanup.
	case "$RESOLVED" in
		"$PERSIST_DIR"|"$PERSIST_DIR"/*|"$RULES_DIR"|"$RULES_DIR"/*|\
		"$PREWARM_FILE"|"$PREWARM_DIR"/*|/etc/oxidns|/etc/oxidns/*)
			return 1
			;;
	esac
	# The first pattern already covers /etc/oxidns/...; a second, narrower
	# pattern could never match (shellcheck SC2221/SC2222).
	case "$PATH_VALUE:$RESOLVED" in
		*'/etc/oxidns'*) return 1 ;;
	esac
	return 0
}

path_has_parent_ref() {
	case "$1" in
		..|../*|*/..|*/../*)
			return 0
			;;
	esac
	return 1
}

# R5: runtime path validation is intentionally separate from the deletion
# allowlists (safe_remove_*). Those are conservative on purpose - they guard
# recursive removal during core cleanup - so reusing them here rejected legal
# custom config/work paths. Accept any path inside an OxiDNS-owned data tree,
# but reject parent refs, symlinks, and anything under a system root.
valid_oxidns_data_file() {
	PATH_VALUE="$1"
	case "$PATH_VALUE" in
		/*) ;;
		*) return 1 ;;
	esac
	[ -L "$PATH_VALUE" ] && return 1
	[ -d "$PATH_VALUE" ] && return 1
	RESOLVED="$(resolved_path "$PATH_VALUE")" || return 1
	case "$RESOLVED" in
		/etc/oxidns/*|/var/lib/oxidns/*|/tmp/oxidns-*/*|\
		/srv/oxidns-*/*|/opt/oxidns-*/*)
			return 0
			;;
	esac
	return 1
}

valid_oxidns_data_dir() {
	PATH_VALUE="$1"
	case "$PATH_VALUE" in
		/*) ;;
		*) return 1 ;;
	esac
	[ -L "$PATH_VALUE" ] && return 1
	[ -f "$PATH_VALUE" ] && return 1
	RESOLVED="$(resolved_path "$PATH_VALUE")" || return 1
	case "$RESOLVED" in
		/var/lib/oxidns|/var/lib/oxidns/*|/tmp/oxidns-*|/tmp/oxidns-*/*|\
		/srv/oxidns-*|/srv/oxidns-*/*|/opt/oxidns-*|/opt/oxidns-*/*)
			return 0
			;;
	esac
	return 1
}

valid_config_path_setting() {
	PATH_VALUE="$1"
	path_has_parent_ref "$PATH_VALUE" && return 1
	valid_oxidns_data_file "$PATH_VALUE"
}

valid_working_dir_setting() {
	PATH_VALUE="$1"
	path_has_parent_ref "$PATH_VALUE" && return 1
	valid_oxidns_data_dir "$PATH_VALUE"
}

validate_config_file() {
	FILE="$1"
	load_settings
	if [ ! -x "$OXIDNS_BIN" ]; then
		printf 'oxidns binary not found or not executable: %s' "$OXIDNS_BIN"
		return 1
	fi
	mkdir -p "$WORKING_DIR"
	"$OXIDNS_BIN" check -c "$FILE" -d "$WORKING_DIR" 2>&1
}

emit_config_validate() {
	INPUT="$(cat)"
	CONTENT="$(input_value content "$INPUT")"
	TMP_FILE="$(mktemp "$TMP_ROOT/oxidns-config.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary configuration file"
		return 1
	}
	if input_has_key content "$INPUT"; then
		if [ -z "$CONTENT" ]; then
			rm -f "$TMP_FILE"
			if ! json_body_valid "$INPUT"; then
				json_error "invalid_json" "malformed JSON request body"
				return 1
			fi
			json_error "missing_content" "configuration content is required"
			return 1
		fi
		printf '%s' "$CONTENT" > "$TMP_FILE"
	elif [ -r "$CONFIG_PATH" ]; then
		cp "$CONFIG_PATH" "$TMP_FILE"
	else
		rm -f "$TMP_FILE"
		json_error "config_missing" "no configuration content or file available"
		return 1
	fi
	VALIDATE_BYTES="$(file_size_bytes "$TMP_FILE")"
	if [ "$VALIDATE_BYTES" -gt "$MAX_JSON_FILE_BYTES" ]; then
		rm -f "$TMP_FILE"
		json_detailed_error "config_too_large" "configuration exceeds the readable size limit" "config_validate" "size=$VALIDATE_BYTES limit=$MAX_JSON_FILE_BYTES"
		return 1
	fi
	if OUTPUT="$(validate_config_file "$TMP_FILE")"; then
		printf '{"ok":true,"message":'
		json_string "${OUTPUT:-configuration is valid}"
		printf ',"warnings":'
		emit_bootstrap_warnings_json "$TMP_FILE"
		printf '}\n'
		rm -f "$TMP_FILE"
	else
		rm -f "$TMP_FILE"
		json_error "config_invalid" "$OUTPUT"
		return 1
	fi
}

# Read api.http.listen from config.yaml. A bare ":port" or "0.0.0.0:port"
# binds every interface; callers should prefer loopback for those.
# L6: reuse the single config_api_listen parser so reload/metrics targets
# can never drift from the WebUI URL derived from the same config file.
api_listen_addr() {
	config_api_listen
}

# Normalised base URL ("http://host:port" or "https://host:port") for the core
# management API. Handles an explicit scheme in listen, api.http.ssl and
# wildcard binds (":9199", "0.0.0.0:9199", "[::]:9199").
core_api_base_url() {
	CAB_LISTEN="$(api_listen_addr 2>/dev/null || true)"
	[ -n "$CAB_LISTEN" ] || CAB_LISTEN="127.0.0.1:9199"
	CAB_SCHEME=""
	case "$CAB_LISTEN" in
		https://*) CAB_SCHEME="https"; CAB_LISTEN="${CAB_LISTEN#https://}" ;;
		http://*)  CAB_SCHEME="http";  CAB_LISTEN="${CAB_LISTEN#http://}" ;;
	esac
	if [ -z "$CAB_SCHEME" ]; then
		if [ -n "$(config_api_tls 2>/dev/null || true)" ]; then
			CAB_SCHEME="https"
		else
			CAB_SCHEME="http"
		fi
	fi
	CAB_HOST="${CAB_LISTEN%/}"
	case "$CAB_HOST" in
		:*|0.0.0.0:*|'[::]:'*|'::'*) CAB_HOST="127.0.0.1:${CAB_HOST##*:}" ;;
	esac
	printf '%s://%s' "$CAB_SCHEME" "$CAB_HOST"
}

# Request an in-process reload via POST /api/reload and wait for
# /api/reload/status to settle. Sets AR_STATUS (ok|error|unavailable),
# AR_DETAIL, AR_METHOD ("api") and AR_STATUS_TEXT (the final status JSON).
# Returns 0 only when the running core confirms a successful reload.
core_api_reload() {
	AR_STATUS="unavailable"; AR_DETAIL=""; AR_METHOD="api"; AR_STATUS_TEXT=""
	command -v curl >/dev/null 2>&1 || {
		AR_DETAIL="curl is not installed on the router"; return 1;
	}
	# probe_json_field() reads the status JSON through jsonfilter. Without it
	# every field would look empty and a successful reload would be reported
	# as a failure, so treat it as "API unavailable" and let the caller fall
	# back to a normal service restart instead.
	command -v jsonfilter >/dev/null 2>&1 || {
		AR_DETAIL="jsonfilter is not installed on the router"; return 1;
	}
	[ -x "$OXIDNS_BIN" ] || {
		AR_DETAIL="the OxiDNS core is not installed"; return 1;
	}

	AR_BASE="$(core_api_base_url)"
	AR_HOST="$AR_BASE"

	# Never put the password on the command line: curl reads it from a 0600
	# config file. Basic Auth applies to every /api/* route.
	AR_AUTH="$(mktemp "$TMP_ROOT/oxidns-api-auth.XXXXXX")" || {
		AR_STATUS="error"; AR_DETAIL="cannot create a temporary auth file"; return 1;
	}
	chmod 600 "$AR_AUTH" 2>/dev/null || true
	AR_U="$(printf '%s' "${OXIDNS_API_USER:-}" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g')"
	AR_P="$(printf '%s' "${OXIDNS_API_PASS:-}" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g')"
	printf 'user = "%s:%s"\n' "$AR_U" "$AR_P" > "$AR_AUTH"

	AR_BODY="$(mktemp "$TMP_ROOT/oxidns-api-body.XXXXXX")" || {
		rm -f "$AR_AUTH"; AR_STATUS="error"; AR_DETAIL="cannot create a temporary file"; return 1;
	}
	AR_STATE="$(mktemp "$TMP_ROOT/oxidns-api-state.XXXXXX")" || {
		rm -f "$AR_AUTH" "$AR_BODY"; AR_STATUS="error"; AR_DETAIL="cannot create a temporary file"; return 1;
	}
	AR_CODE="$(mktemp "$TMP_ROOT/oxidns-api-code.XXXXXX")" || {
		rm -f "$AR_AUTH" "$AR_BODY" "$AR_STATE"; AR_STATUS="error"; AR_DETAIL="cannot create a temporary file"; return 1;
	}
	# Signals/early exit must never leave the 0600 Basic Auth file behind.
	# core_api_reload runs in its own rpcd worker; normal returns remove the
	# files explicitly and clear the trap below.
	CORE_API_CLEANUP_FILES="$AR_AUTH $AR_BODY $AR_STATE $AR_CODE"
	trap 'rm -f $CORE_API_CLEANUP_FILES' EXIT
	trap 'rm -f $CORE_API_CLEANUP_FILES; exit 129' HUP
	trap 'rm -f $CORE_API_CLEANUP_FILES; exit 130' INT
	trap 'rm -f $CORE_API_CLEANUP_FILES; exit 143' TERM

	# Snapshot the current reload generation so a stale success is not mistaken
	# for this request (a busy core may still report the previous completion).
	# last_started_ms and last_completed_ms are different timestamps in the
	# core: the former is written when the reload begins, the latter when it
	# finishes. Only the completion timestamp can prove this request settled.
	curl -sS -K "$AR_AUTH" --connect-timeout 2 --max-time 5 -o "$AR_STATE" \
		-w '%{http_code}' "$AR_BASE/api/reload/status" >"$AR_CODE" 2>/dev/null || true
	AR_HTTP="$(cat "$AR_CODE" 2>/dev/null)"
	AR_BEFORE_STARTED="$(probe_json_field "$AR_STATE" '@.last_started_ms')"
	AR_BEFORE_COMPLETED="$(probe_json_field "$AR_STATE" '@.last_completed_ms')"
	if [ "$AR_HTTP" != "200" ]; then
		rm -f "$AR_AUTH" "$AR_BODY" "$AR_STATE" "$AR_CODE"
		trap - EXIT HUP INT TERM
		AR_STATUS="unavailable"
		AR_DETAIL="the core API is not reachable at $AR_HOST (HTTP ${AR_HTTP:-none})"
		return 1
	fi

	curl -sS -K "$AR_AUTH" -X POST --connect-timeout 2 --max-time 5 -o "$AR_BODY" \
		-w '%{http_code}' "$AR_BASE/api/reload" >"$AR_CODE" 2>/dev/null || true
	AR_HTTP="$(cat "$AR_CODE" 2>/dev/null)"
	if [ "$AR_HTTP" != "202" ]; then
		AR_MSG="$(probe_json_field "$AR_BODY" '@.message')"
		[ -n "$AR_MSG" ] || AR_MSG="$(tr -d '\r' <"$AR_BODY" 2>/dev/null | cut -c1-200)"
		rm -f "$AR_AUTH" "$AR_BODY" "$AR_STATE" "$AR_CODE"
		trap - EXIT HUP INT TERM
		AR_STATUS="error"
		case "$AR_HTTP" in
			409) AR_DETAIL="another reload is already in progress; try again shortly" ;;
			401) AR_DETAIL="the core API rejected the configured credentials" ;;
			*)   AR_DETAIL="the core refused the reload (HTTP ${AR_HTTP:-none}): ${AR_MSG:-no detail}" ;;
		esac
		return 1
	fi

	# Poll to completion: a new generation must be registered, a new
	# completion timestamp must appear, then pending and in_progress must both
	# clear. Bounded to ~20s so the RPC cannot hang.
	AR_TRY=0
	while [ "$AR_TRY" -lt 20 ]; do
		AR_TRY=$((AR_TRY + 1))
		sleep 1
		curl -sS -K "$AR_AUTH" --connect-timeout 2 --max-time 5 -o "$AR_STATE" \
			-w '%{http_code}' "$AR_BASE/api/reload/status" >"$AR_CODE" 2>/dev/null || true
		AR_HTTP="$(cat "$AR_CODE" 2>/dev/null)"
		[ "$AR_HTTP" = "200" ] || continue
		AR_STARTED="$(probe_json_field "$AR_STATE" '@.last_started_ms')"
		[ -n "$AR_STARTED" ] && [ "$AR_STARTED" != "$AR_BEFORE_STARTED" ] || continue
		AR_COMPLETED="$(probe_json_field "$AR_STATE" '@.last_completed_ms')"
		[ -n "$AR_COMPLETED" ] && [ "$AR_COMPLETED" != "$AR_BEFORE_COMPLETED" ] || continue
		[ "$(probe_json_field "$AR_STATE" '@.pending')" = "true" ] && continue
		[ "$(probe_json_field "$AR_STATE" '@.in_progress')" = "true" ] && continue
		break
	done
	AR_STATUS_TEXT="$(cat "$AR_STATE" 2>/dev/null)"
	AR_ERROR="$(probe_json_field "$AR_STATE" '@.last_error')"
	AR_SUCCESS="$(probe_json_field "$AR_STATE" '@.last_success_ms')"
	AR_COMPLETED="$(probe_json_field "$AR_STATE" '@.last_completed_ms')"
	rm -f "$AR_AUTH" "$AR_BODY" "$AR_STATE" "$AR_CODE"
	trap - EXIT HUP INT TERM
	# The core records completion and success in the same millisecond on a
	# successful reload; a failed reload updates completion but keeps the old
	# success timestamp and fills last_error.
	if [ -n "$AR_ERROR" ] || [ -z "$AR_COMPLETED" ] ||
		[ "$AR_COMPLETED" = "$AR_BEFORE_COMPLETED" ] || [ -z "$AR_SUCCESS" ] ||
		[ "$AR_SUCCESS" != "$AR_COMPLETED" ]; then
		AR_STATUS="error"
		AR_DETAIL="${AR_ERROR:-the core did not confirm a successful reload}"
		return 1
	fi
	AR_STATUS="ok"
	AR_DETAIL="the core reloaded in place without restarting the DNS service"
	return 0
}

# Wait until a freshly restarted core process actually serves its management
# API with the configured credentials. A hard restart returns as soon as procd
# accepts the start command; without this gate an immediately following UI
# request (e.g. the Metrics tab) hits api_unavailable while the new process is
# still binding its listen address. Sets WAIT_API_DETAIL on failure.
wait_for_core_api_ready() {
	WAIT_API_DETAIL=""
	command -v curl >/dev/null 2>&1 || {
		WAIT_API_DETAIL="curl is not installed on the router"; return 1;
	}
	WAIT_API_BASE="$(core_api_base_url)"
	resolve_api_credentials
	if [ "$AUTH_FILE_SAFE" != "1" ] || [ -z "$OXIDNS_API_USER" ] || [ -z "$OXIDNS_API_PASS" ]; then
		WAIT_API_DETAIL="core API credentials are unavailable"
		return 1
	fi

	WAIT_API_AUTH="$(mktemp "$TMP_ROOT/oxidns-ready-auth.XXXXXX")" || {
		WAIT_API_DETAIL="cannot create a temporary auth file"; return 1
	}
	chmod 600 "$WAIT_API_AUTH" 2>/dev/null || true
	WAIT_API_U="$(printf '%s' "$OXIDNS_API_USER" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g')"
	WAIT_API_P="$(printf '%s' "$OXIDNS_API_PASS" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g')"
	printf 'user = "%s:%s"\n' "$WAIT_API_U" "$WAIT_API_P" > "$WAIT_API_AUTH"

	CORE_API_CLEANUP_FILES="$WAIT_API_AUTH"
	trap 'rm -f $CORE_API_CLEANUP_FILES' EXIT
	trap 'rm -f $CORE_API_CLEANUP_FILES; exit 129' HUP
	trap 'rm -f $CORE_API_CLEANUP_FILES; exit 130' INT
	trap 'rm -f $CORE_API_CLEANUP_FILES; exit 143' TERM

	WAIT_API_CODE="none"
	WAIT_API_TRY=0
	while [ "$WAIT_API_TRY" -lt 20 ]; do
		WAIT_API_TRY=$((WAIT_API_TRY + 1))
		WAIT_API_CODE="$(curl -sS -K "$WAIT_API_AUTH" --connect-timeout 2 --max-time 3 \
			-o /dev/null -w '%{http_code}' "$WAIT_API_BASE/api/health" 2>/dev/null || true)"
		case "$WAIT_API_CODE" in
			2??)
				rm -f "$WAIT_API_AUTH"
				trap - EXIT HUP INT TERM
				return 0
				;;
		esac
		[ "$WAIT_API_TRY" -lt 20 ] && sleep 1
	done
	rm -f "$WAIT_API_AUTH"
	trap - EXIT HUP INT TERM
	WAIT_API_DETAIL="the core API at $WAIT_API_BASE is not ready (HTTP ${WAIT_API_CODE:-none} after ${WAIT_API_TRY}s)"
	return 1
}

emit_service_reload() {
	load_settings
	if core_api_reload; then
		printf '{"ok":true,"action":"reload","method":'
		json_string "$AR_METHOD"
		printf ',"message":'
		json_string "$AR_DETAIL"
		printf ',"status":'
		json_string "$AR_STATUS_TEXT"
		printf '}\n'
	else
		json_detailed_error "reload_failed" "reload failed: $AR_DETAIL" "service_reload" "method=$AR_METHOD"
		return 1
	fi
}

# Serialise configuration writes against each other (and against a second
# rpcd invocation): a lock directory under the shared runtime lock root, same
# primitive as core/UCI operations.
run_with_config_lock() {
	prepare_core_progress_dir || {
		json_error "config_busy" "cannot prepare the configuration lock directory"
		return 1
	}
	if ! acquire_dir_lock "$CORE_PROGRESS_DIR/config-operation.lock"; then
		json_error "config_busy" "another configuration write is in progress"
		return 1
	fi
	trap 'release_dir_lock "$CORE_PROGRESS_DIR/config-operation.lock"' EXIT
	trap 'release_dir_lock "$CORE_PROGRESS_DIR/config-operation.lock"; exit 1' HUP INT TERM
	if "$@"; then
		CONFIG_ACTION_RC=0
	else
		CONFIG_ACTION_RC=$?
	fi
	release_dir_lock "$CORE_PROGRESS_DIR/config-operation.lock"
	trap - EXIT HUP INT TERM
	return "$CONFIG_ACTION_RC"
}

emit_config_save() {
	run_with_config_lock emit_config_save_locked
}

emit_config_save_locked() {
	load_settings
	INPUT="$(cat)"
	CONTENT="$(input_value content "$INPUT")"
	BASE_MTIME="$(input_value base_mtime "$INPUT")"
	# restart is a JSON boolean. input_value only decodes strings, so a
	# plain-awk backend without jsonfilter would silently drop "true" and
	# turn "save and restart" into a save-only operation.
	# Three apply modes: 0 = save only, 1 = hard restart (startup-only settings
	# such as log.level), 2 = fast in-place core reload without dropping DNS.
	# Accept both restart:"reload" (UI) and the legacy reload:true flag.
	RESTART="$(input_value restart "$INPUT")"
	case "$RESTART" in
		1|true) RESTART=1 ;;
		reload) RESTART=2 ;;
		*)
			RESTART="$(input_bool restart "$INPUT")"
			[ "$RESTART" = "1" ] || RESTART="$(input_bool reload "$INPUT")"
			[ "$RESTART" = "1" ] && RESTART=2
			;;
	esac

	if [ -z "$CONTENT" ]; then
		if ! json_body_valid "$INPUT"; then
			json_error "invalid_json" "malformed JSON request body"
			return 1
		fi
		json_error "missing_content" "configuration content is required"
		return 1
	fi
	if [ -n "$BASE_MTIME" ] && [ -e "$CONFIG_PATH" ] && [ "$BASE_MTIME" != "$(config_fingerprint "$CONFIG_PATH")" ]; then
		json_error "config_conflict" "configuration file changed since it was loaded"
		return 1
	fi

	CONFIG_DIR="$(dirname "$CONFIG_PATH")"
	if ! mkdir -p "$CONFIG_DIR" 2>/dev/null; then
		json_detailed_error "config_dir_failed" "cannot create the configuration directory" "config_save" "path=$CONFIG_PATH"
		return 1
	fi
	# Create the staging file in the SAME directory as the target so the final
	# mv is an atomic same-filesystem rename. Putting it under /tmp made the
	# move a cross-filesystem copy that could leave a truncated config.yaml on
	# ENOSPC or an interrupted write.
	TMP_FILE="$(mktemp "$CONFIG_DIR/.config.yaml.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary configuration file"
		return 1
	}
	if ! printf '%s' "$CONTENT" > "$TMP_FILE"; then
		rm -f "$TMP_FILE"
		json_detailed_error "config_write_failed" "cannot write the configuration file" "config_save" "path=$CONFIG_PATH"
		return 1
	fi
	SAVE_BYTES="$(file_size_bytes "$TMP_FILE")"
	if [ "$SAVE_BYTES" -gt "$MAX_JSON_FILE_BYTES" ]; then
		rm -f "$TMP_FILE"
		json_detailed_error "config_too_large" "configuration exceeds the readable size limit" "config_save" "size=$SAVE_BYTES limit=$MAX_JSON_FILE_BYTES"
		return 1
	fi
	if ! OUTPUT="$(validate_config_file "$TMP_FILE")"; then
		rm -f "$TMP_FILE"
		json_error "config_invalid" "$OUTPUT"
		return 1
	fi
	# Capture advisory bootstrap warnings while the temp file still exists;
	# it is moved to CONFIG_PATH below.
	SAVE_WARNINGS="$(emit_bootstrap_warnings_json "$TMP_FILE")"

	if [ -e "$CONFIG_PATH" ] && [ ! -L "$CONFIG_PATH" ]; then
		BACKUP_STAMP="$(date +%Y%m%d%H%M%S).$$"
		if ! mkdir -p "$WORKING_DIR/config-backups" 2>/dev/null ||
			! chmod 700 "$WORKING_DIR/config-backups" 2>/dev/null ||
			! cp "$CONFIG_PATH" "$WORKING_DIR/config-backups/config.yaml.$BACKUP_STAMP" 2>/dev/null ||
			! chmod 600 "$WORKING_DIR/config-backups/config.yaml.$BACKUP_STAMP" 2>/dev/null; then
			rm -f "$TMP_FILE"
			json_detailed_error "config_backup_failed" "cannot back up the existing configuration" "config_save" "path=$CONFIG_PATH backup=$BACKUP_STAMP"
			return 1
		fi
		# Bound backup growth: keep the newest CONFIG_BACKUP_KEEP files.
		ls -1 "$WORKING_DIR/config-backups"/config.yaml.* 2>/dev/null | sort -r |
			sed -n "$((CONFIG_BACKUP_KEEP + 1)),\$p" |
			while IFS= read -r OLD_BACKUP; do
				[ -n "$OLD_BACKUP" ] && rm -f "$OLD_BACKUP" 2>/dev/null || true
			done
	fi
	if ! chmod 600 "$TMP_FILE" 2>/dev/null || ! mv -f "$TMP_FILE" "$CONFIG_PATH"; then
		rm -f "$TMP_FILE"
		json_detailed_error "config_write_failed" "cannot write the configuration file" "config_save" "path=$CONFIG_PATH"
		return 1
	fi

	RESTART_STATUS="not_requested"
	MESSAGE="configuration saved"
	if [ "$RESTART" = "1" ]; then
		# "Save & Restart" must be a real process restart: startup-only
		# settings such as log.level and api.http.listen are not applied by the
		# core's in-place /api/reload. Mirror the built-in WebUI sequence: save
		# to disk (above), stop/start via init, wait for the new process to
		# serve the API, then let the UI reload its state. In-place reload
		# remains available as the separate service_reload RPC.
		INIT="$(init_script)"
		if [ ! -x "$INIT" ]; then
			json_saved_error "service_unavailable" "configuration saved, but init script was not found"
			return 1
		fi
		SERVICE_OUT="$(mktemp "$TMP_ROOT/oxidns-service.XXXXXX")" || {
			json_saved_error "mktemp_unavailable" "configuration saved, but cannot create a temporary service output file"
			return 1
		}
		if ! run_init_action "$INIT" restart >"$SERVICE_OUT" 2>&1; then
			MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
			rm -f "$SERVICE_OUT"
			json_saved_error "service_restart_failed" "configuration saved, but service restart failed: ${MSG:-service restart failed}" "$MSG"
			return 1
		fi
		rm -f "$SERVICE_OUT"
		if ! wait_for_core_api_ready; then
			json_saved_error "core_api_not_ready" "configuration saved and service restarted, but the core API did not become ready: $WAIT_API_DETAIL" "$WAIT_API_DETAIL"
			return 1
		fi
		RESTART_STATUS="restarted"
		MESSAGE="configuration saved and service restarted"
	elif [ "$RESTART" = "2" ]; then
		# "Save & Reload" swaps the runtime config in place without dropping
		# DNS traffic; only fall back to a full restart when the core API
		# itself is unavailable (old core, no curl, not listening).
		if core_api_reload; then
			RESTART_STATUS="reloaded"
			MESSAGE="configuration saved and core reloaded in place"
		elif [ "$AR_STATUS" = "unavailable" ]; then
			INIT="$(init_script)"
			if [ ! -x "$INIT" ]; then
				json_saved_error "service_unavailable" "configuration saved, but init script was not found"
				return 1
			fi
			SERVICE_OUT="$(mktemp "$TMP_ROOT/oxidns-service.XXXXXX")" || {
				json_saved_error "mktemp_unavailable" "configuration saved, but cannot create a temporary service output file"
				return 1
			}
			if ! run_init_action "$INIT" restart >"$SERVICE_OUT" 2>&1; then
				MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
				rm -f "$SERVICE_OUT"
				json_saved_error "service_restart_failed" "configuration saved, but service restart failed: ${MSG:-service restart failed}" "$MSG"
				return 1
			fi
			rm -f "$SERVICE_OUT"
			if ! wait_for_core_api_ready; then
				json_saved_error "core_api_not_ready" "configuration saved and service restarted, but the core API did not become ready: $WAIT_API_DETAIL" "$WAIT_API_DETAIL"
				return 1
			fi
			RESTART_STATUS="restarted"
			MESSAGE="configuration saved and service restarted (in-place reload unavailable: $AR_DETAIL)"
		else
			# The API answered but rejected the reload: do not silently
			# restart, the operator needs to know the new config was rejected.
			json_saved_error "reload_failed" "configuration saved, but the core rejected the reload: $AR_DETAIL" "$AR_DETAIL"
			return 1
		fi
	fi

	printf '{"ok":true,"path":'
	json_string "$CONFIG_PATH"
	printf ',"mtime":'
	json_string "$(config_fingerprint "$CONFIG_PATH")"
	printf ',"restart":'
	json_string "$RESTART_STATUS"
	printf ',"message":'
	json_string "$MESSAGE"
	printf ',"warnings":'
	printf '%s' "${SAVE_WARNINGS:-[]}"
	printf '}\n'
}

emit_log_lines_json() {
	SOURCE="$1"
	FILE="$2"
	printf '{"ok":true,"source":'
	json_string "$SOURCE"
	printf ',"lines":['
	SEP=""
	while IFS= read -r LINE; do
		printf '%s' "$SEP"
		json_string "$LINE"
		SEP=","
	done < "$FILE"
	printf ']}\n'
}

# The core writes one INFO line per query. Depending on the firmware it may
# reach syslog only when `option log_syslog 1` is set, or only land in the
# configured `log.file` (tmpfs on the router). Read the log path from the
# active config so Diagnostics keeps working in both cases.
core_log_file_path() {
	CLF_CONFIG="${CONFIG_PATH:-$DEFAULT_CONFIG_PATH}"
	[ -r "$CLF_CONFIG" ] || return 1
	awk '
		/^log:[[:space:]]*$/ { in_log = 1; next }
		in_log && /^[^[:space:]#]/ { in_log = 0 }
		in_log && /^[[:space:]]+file:[[:space:]]*/ {
			v = $0
			sub(/^[[:space:]]+file:[[:space:]]*/, "", v)
			gsub(/["\047]/, "", v)
			sub(/[[:space:]]+#.*$/, "", v)
			if (v != "") print v
			exit
		}
	' "$CLF_CONFIG" 2>/dev/null
}

read_core_log_file() {
	RCL_LIMIT="$1"
	RCL_OUT="$2"
	RCL_FILE="$(core_log_file_path 2>/dev/null || true)"
	case "$RCL_FILE" in
		/tmp/oxidns*.log|/tmp/oxidns/*.log|/var/log/oxidns*.log|/var/log/oxidns/*.log|/etc/oxidns/*.log|/etc/oxidns/*/*.log) ;;
		*) RCL_FILE="/tmp/oxidns.log" ;;
	esac
	case "$RCL_FILE" in
		*..*) RCL_FILE="/tmp/oxidns.log" ;;
	esac
	[ -n "$RCL_FILE" ] && [ -f "$RCL_FILE" ] && [ ! -L "$RCL_FILE" ] && [ -r "$RCL_FILE" ] || return 1
	tail -n "$RCL_LIMIT" "$RCL_FILE" 2>/dev/null | awk '
		BEGIN {
			esc = sprintf("%c", 27);
			csi = esc "\\[[0-9;?]*[ -/]*[@-~]";
		}
		{ gsub(csi, ""); gsub(/\r/, ""); print; }
	' > "$RCL_OUT"
	return 0
}

read_logread_logs() {
	LIMIT="$1"
	OUT_FILE="$2"
	SCAN_LIMIT="$((LIMIT * 4))"
	: > "$OUT_FILE"
	if ! command -v logread >/dev/null 2>&1; then
		return 1
	fi
	if [ "$SCAN_LIMIT" -lt 100 ]; then
		SCAN_LIMIT=100
	elif [ "$SCAN_LIMIT" -gt 2000 ]; then
		SCAN_LIMIT=2000
	fi

	logread -l "$SCAN_LIMIT" -e oxidns 2>/dev/null | awk '
		BEGIN {
			esc = sprintf("%c", 27);
			csi = esc "\\[[0-9;?]*[ -/]*[@-~]";
		}
		/oxidns\[[0-9]+\]:/ {
			gsub(csi, "");
			gsub(/\r/, "");
			sub(/^.* oxidns\[[0-9]+\]:[[:space:]]*/, "");
			print;
		}
	' | tail -n "$LIMIT" > "$OUT_FILE" || true
}

emit_logs_recent() {
	INPUT="$(cat)"
	LIMIT="$(input_value limit "$INPUT")"
	[ -n "$LIMIT" ] || LIMIT=200
	case "$LIMIT" in
		*[!0-9]*|'') LIMIT=200 ;;
	esac
	load_settings
	TMP_FILE="$(mktemp "$TMP_ROOT/oxidns-logs.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary log file"
		return 1
	}
	LOG_SOURCE="logread"
	LOGREAD_OK=1
	if ! read_logread_logs "$LIMIT" "$TMP_FILE"; then
		LOGREAD_OK=0
	fi
	# With log_syslog=0 the core never reaches logread; every query still goes
	# to log.file. Fall back to that file rather than showing an empty page.
	if [ ! -s "$TMP_FILE" ]; then
		if read_core_log_file "$LIMIT" "$TMP_FILE"; then
			LOG_SOURCE="core-file"
		elif [ "$LOGREAD_OK" -eq 0 ]; then
			rm -f "$TMP_FILE"
			json_error "log_read_failed" "cannot read recent system logs"
			return 1
		fi
	fi
	emit_log_lines_json "$LOG_SOURCE" "$TMP_FILE"
	rm -f "$TMP_FILE"
}

# logs_core: read the core's own structured log ring through its authenticated
# management API (/api/logs). On v1.7.x the core keeps one INFO line per query
# in an in-memory ring and may not mirror it to syslog or log.file, so logread
# and tail of log.file can both be empty while the core has full query logs.
# Returns the raw JSON body as a string; the browser maps entries[].message to
# the same text lines the Diagnostics view already parses.
emit_logs_core() {
	INPUT="$(cat)"
	LC_LIMIT="$(input_value limit "$INPUT")"
	case "$LC_LIMIT" in
		''|*[!0-9]*) LC_LIMIT=200 ;;
	esac
	[ "$LC_LIMIT" -ge 1 ] 2>/dev/null || LC_LIMIT=200
	[ "$LC_LIMIT" -le 2000 ] 2>/dev/null || LC_LIMIT=2000
	metrics_core_get "/api/logs" "limit=$LC_LIMIT" || return 1
	printf '{"ok":true,"body":'
	json_body_file_string "$METRICS_BODY_FILE"
	printf '}\n'
	metrics_body_cleanup
}

