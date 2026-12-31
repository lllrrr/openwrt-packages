# shellcheck shell=sh
# Common helpers: credentials bridge, JSON, progress, locks, UCI, settings.
# load_api_credentials() (from oxidns-auth) only fills API_USER / API_PASS.
# Every rpcd method that calls the core API must resolve these into
# OXIDNS_API_USER / OXIDNS_API_PASS through this helper; reading the exported
# variables directly sends an empty Basic Auth header to an authenticated
# core, which answers 401 and leaves every metrics panel at zero.
#
# The root-only credential file is the sole credential source. A missing or
# unsafe file resolves to empty credentials; UCI never holds a password.
resolve_api_credentials() {
	load_api_credentials
	if [ "$AUTH_FILE_SAFE" = "1" ] && [ -n "$API_USER" ] && [ -n "$API_PASS" ]; then
		OXIDNS_API_USER="$API_USER"
		OXIDNS_API_PASS="$API_PASS"
	else
		OXIDNS_API_USER=''
		OXIDNS_API_PASS=''
	fi
}

# The rule working copy. Only the operator's own allowlist lives here; the
# dynamic_domain_set provider creates and manages that file itself. The rule
# subscriptions themselves are part of the geo data (the category-ads-all and
# cn tags), which is refreshed by the daily update.
RULES_DIR="${OXIDNS_RULES_DIR:-/etc/oxidns/rules}"

# Prewarm list. Stored in /etc (survives sysupgrade); the read-only template
# ships with the package and is only used to seed a missing list.
PREWARM_DIR="${PREWARM_DIR:-/etc/oxidns}"
PREWARM_FILE="$PREWARM_DIR/prewarm.txt"
PREWARM_DEFAULT_FILE="${PREWARM_DEFAULT_FILE:-/usr/share/oxidns/prewarm.default.txt}"
PREWARM_BIN="${PREWARM_BIN:-/usr/libexec/oxidns-prewarm}"
PREWARM_MAX_BYTES=65536
PREWARM_MAX_LINES=1000

# DNS hijack: the source of truth is the oxidns_hijack* redirect sections in
# /etc/config/firewall (present = enabled). fw4 renders a DNAT redirect with
# no dest_ip as "redirect to :<dest_port>". family=any must be explicit —
# fw4 otherwise defaults to IPv4, which silently leaves IPv6 :53 unhijacked.
FIREWALL_INIT="${OXIDNS_FIREWALL_INIT:-/etc/init.d/firewall}"
HIJACK_SECT_BOTH="oxidns_hijack"
HIJACK_SECT_UDP="oxidns_hijack_udp"
HIJACK_SECT_TCP="oxidns_hijack_tcp"
HIJACK_MARK="oxidns-dns-hijack"

CONFIG_PATH="$DEFAULT_CONFIG_PATH"
WORKING_DIR="$DEFAULT_WORKING_DIR"
SERVICE_NAME="$DEFAULT_SERVICE_NAME"
CORE_REPOSITORY="$DEFAULT_CORE_REPOSITORY"
CORE_BUNDLE="$DEFAULT_CORE_BUNDLE"
LOG_SYSLOG=1
PERSIST_CORE=1
DOWNLOAD_PROXY=""
GITHUB_TOKEN=""
DOWNLOAD_ERROR=""
DOWNLOAD_RC=""

# Central limits / constants (quality: avoid magic numbers scattered in code).
MAX_JSON_FILE_BYTES=262144		# cap for file-backed JSON string values
PROGRESS_MAX_BYTES=262144		# rotate progress logs past this size
PROGRESS_KEEP=1					# rotated progress logs to keep
CONFIG_BACKUP_KEEP=10			# config.yaml.* backups kept under working_dir
DOWNLOAD_MAX_SECONDS=600		# hard timeout for a single download attempt
DOWNLOAD_CONNECT_SECONDS=20	# connection timeout (curl)
DOWNLOAD_MAX_BYTES=268435456	# 256 MiB upper bound for downloaded artifacts
DOWNLOAD_RETRIES=3				# attempts per download (with backoff)
BUILD_INFO_CACHE_TTL=60			# seconds to reuse build-info output
UCI_LOCK_DIR="$CORE_PROGRESS_DIR/uci-operation.lock"
ALLOW_CORE_UPLOAD_DEFAULT=0		# uploaded cores are opt-in (UCI allow_core_upload)

# runtime trust root. A firmware ships a read-only pin manifest built from
# the same fixed hashes used at build time (see pins/runtime-pins.json in the
# downstream firmware kit). When present, core updates resolve the fixed tag
# and require the asset hash to match the pin; GitHub's own asset digest is no
# longer the sole trust root. When absent, updates fail closed unless the
# operator explicitly opts in to unpinned latest via UCI. Geo data follows a
# separate, unpinned data channel driven by the core's download executor.
ALLOW_UNPINNED_RELEASE_DEFAULT=0	# unpinned core updates need explicit opt-in

# fail with a structured JSON error instead of an empty ubus reply when a
# required command is missing.
require_commands() {
	for REQUIRED_CMD in "$@"; do
		if ! command -v "$REQUIRED_CMD" >/dev/null 2>&1; then
			json_error "dependency_missing" "required command is not installed: $REQUIRED_CMD"
			return 1
		fi
	done
	return 0
}

# escape every control character (0x00-0x1f) as \u00XX so file contents,
# progress logs and external command output can never break the JSON envelope.
json_escape_stream() {
	awk 'BEGIN {
		ORS = ""
		for (i = 1; i <= 31; i++)
			ctrl[sprintf("%c", i)] = sprintf("\\u%04x", i);
		ctrl["\t"] = "\\t";
		ctrl["\r"] = "\\r";
		ctrl["\b"] = "\\b";
		ctrl["\f"] = "\\f";
	}
	{
		if (NR > 1)
			printf "\\n";
		for (i = 1; i <= length($0); i++) {
			c = substr($0, i, 1);
			if (c == "\\")
				printf "\\\\";
			else if (c == "\"")
				printf "\\\"";
			else if (c in ctrl)
				printf "%s", ctrl[c];
			else
				printf "%s", c;
		}
	}'
}

json_string() {
	printf '"'
	printf '%s' "$1" | json_escape_stream
	printf '"'
}

# never emit unbounded or symlinked file content into a JSON response.
json_file_string() {
	printf '"'
	if [ -n "$1" ] && [ -f "$1" ] && [ ! -L "$1" ]; then
		FILE_BYTES="$(file_size_bytes "$1" 2>/dev/null || printf '0')"
		case "$FILE_BYTES" in
			''|*[!0-9]*) FILE_BYTES=0 ;;
		esac
		if [ "$FILE_BYTES" -le "$MAX_JSON_FILE_BYTES" ]; then
			json_escape_stream < "$1"
		fi
	fi
	printf '"'
}

# Core API bodies (query records) can exceed MAX_JSON_FILE_BYTES: 500 records
# measured ~787KB on a live core. json_file_string would silently return an
# empty string for them, so stream the body directly with the same escaper.
json_body_file_string() {
	printf '"'
	if [ -n "$1" ] && [ -f "$1" ] && [ ! -L "$1" ]; then
		json_escape_stream < "$1"
	fi
	printf '"'
}

json_bool() {
	if [ "${1:-0}" = "1" ]; then
		printf 'true'
	else
		printf 'false'
	fi
}

json_error() {
	printf '{'
	printf '"ok":false,'
	printf '"code":'
	json_string "$1"
	printf ',"message":'
	json_string "$2"
	printf '}\n'
}

json_detailed_error() {
	CODE="$1"
	MESSAGE="$2"
	STAGE="${3:-}"
	DETAIL="${4:-}"

	printf '{'
	printf '"ok":false,'
	printf '"code":'
	json_string "$CODE"
	printf ',"message":'
	json_string "$MESSAGE"
	if [ -n "$STAGE" ]; then
		printf ',"stage":'
		json_string "$STAGE"
	fi
	if [ -n "$DETAIL" ]; then
		printf ',"detail":'
		json_string "$DETAIL"
	fi
	printf '}\n'
}

# An apply failure after the file was already replaced must still tell the
# caller that the save happened: otherwise the UI keeps the old mtime and the
# next click is reported as a false "configuration changed" conflict.
json_saved_error() {
	CODE="$1"
	MESSAGE="$2"
	DETAIL="${3:-}"

	printf '{'
	printf '"ok":false,'
	printf '"code":'
	json_string "$CODE"
	printf ',"message":'
	json_string "$MESSAGE"
	printf ',"saved":true,"mtime":'
	json_string "$(config_fingerprint "$CONFIG_PATH" 2>/dev/null || printf '')"
	if [ -n "$DETAIL" ]; then
		printf ',"detail":'
		json_string "$DETAIL"
	fi
	printf '}\n'
}

# single redaction implementation used by progress logs, error details and
# any other text that can originate from a tool invocation. The token is never
# placed on a command line (see write_curl_auth_config).
redact_text() {
	awk -v token="$GITHUB_TOKEN" -v proxy="$DOWNLOAD_PROXY" '
		function redact(value, secret,    out, pos) {
			if (secret == "")
				return value;
			out = "";
			while ((pos = index(value, secret)) > 0) {
				out = out substr(value, 1, pos - 1) "[redacted]";
				value = substr(value, pos + length(secret));
			}
			return out value;
		}
		{
			line = redact(redact($0, token), proxy);
			gsub(/[[:cntrl:]]/, " ", line);
			print line;
		}
	'
}

sanitize_progress_text() {
	redact_text
}

# write a curl config file (mode 600) carrying the bearer token so the
# secret is never visible in the process list. Caller must delete the file.
write_curl_auth_config() {
	CURL_CONFIG_FILE="$(mktemp "$TMP_ROOT/oxidns-curl.XXXXXX")" || return 1
	chmod 600 "$CURL_CONFIG_FILE" 2>/dev/null || true
	CONFIG_PROXY="$(printf '%s' "$DOWNLOAD_PROXY" | sed 's/\\/\\\\/g; s/"/\\"/g')"
	CONFIG_TOKEN="$(printf '%s' "$GITHUB_TOKEN" | sed 's/\\/\\\\/g; s/"/\\"/g')"
	{
		if [ -n "$CONFIG_PROXY" ]; then
			printf 'proxy = "%s"\n' "$CONFIG_PROXY"
		fi
		printf 'user-agent = "luci-app-oxidns"\n'
		if [ -n "$CONFIG_TOKEN" ]; then
			printf 'header = "Authorization: Bearer %s"\n' "$CONFIG_TOKEN"
		fi
	} > "$CURL_CONFIG_FILE" || {
		rm -f "$CURL_CONFIG_FILE"
		return 1
	}
	printf '%s' "$CURL_CONFIG_FILE"
}

prepare_core_progress_dir() {
	if [ -L "$CORE_PROGRESS_DIR" ] || { [ -e "$CORE_PROGRESS_DIR" ] && [ ! -d "$CORE_PROGRESS_DIR" ]; }; then
		return 1
	fi
	if [ ! -d "$CORE_PROGRESS_DIR" ]; then
		mkdir "$CORE_PROGRESS_DIR" 2>/dev/null || return 1
	fi
	if command -v chown >/dev/null 2>&1; then
		chown 0:0 "$CORE_PROGRESS_DIR" 2>/dev/null || true
	fi
	chmod 700 "$CORE_PROGRESS_DIR" 2>/dev/null || true
	return 0
}

# progress logs are operation-specific. The core check sets
# PROGRESS_LOG_FILE; never follow a symlinked log.
progress_log_path() {
	printf '%s' "${PROGRESS_LOG_FILE:-$CORE_PROGRESS_LOG}"
}

prepare_core_progress_file() {
	RESET_FILE="${1:-0}"
	ACTIVE_PROGRESS_LOG="$(progress_log_path)"
	prepare_core_progress_dir || return 1
	if [ -L "$ACTIVE_PROGRESS_LOG" ] || { [ -e "$ACTIVE_PROGRESS_LOG" ] && [ ! -f "$ACTIVE_PROGRESS_LOG" ]; }; then
		rm -f "$ACTIVE_PROGRESS_LOG" 2>/dev/null || return 1
	fi
	if [ "$RESET_FILE" = "1" ] || [ ! -e "$ACTIVE_PROGRESS_LOG" ]; then
		: > "$ACTIVE_PROGRESS_LOG" 2>/dev/null || return 1
	fi
	[ ! -L "$ACTIVE_PROGRESS_LOG" ] || return 1
	if command -v chown >/dev/null 2>&1; then
		chown 0:0 "$ACTIVE_PROGRESS_LOG" 2>/dev/null || true
	fi
	chmod 600 "$ACTIVE_PROGRESS_LOG" 2>/dev/null || true
	return 0
}

# cap and rotate progress logs instead of letting them grow forever.
rotate_progress_file_if_needed() {
	ROTATE_LOG="$(progress_log_path)"
	[ -f "$ROTATE_LOG" ] && [ ! -L "$ROTATE_LOG" ] || return 0
	ROTATE_SIZE="$(file_size_bytes "$ROTATE_LOG" 2>/dev/null || printf '0')"
	case "$ROTATE_SIZE" in
		''|*[!0-9]*) return 0 ;;
	esac
	if [ "$ROTATE_SIZE" -gt "$PROGRESS_MAX_BYTES" ]; then
		KEEP_LOG="$ROTATE_LOG.$PROGRESS_KEEP"
		rm -f "$KEEP_LOG" 2>/dev/null || true
		mv "$ROTATE_LOG" "$KEEP_LOG" 2>/dev/null || true
		: > "$ROTATE_LOG" 2>/dev/null || true
		chmod 600 "$ROTATE_LOG" 2>/dev/null || true
	fi
	return 0
}

progress_timestamp() {
	date '+%H:%M:%S' 2>/dev/null || printf '%s' '--:--:--'
}

core_progress_log() {
	PROGRESS_KIND="$1"
	PROGRESS_MESSAGE="$2"
	PROGRESS_TEXT="$(printf '%s' "$PROGRESS_MESSAGE" | sanitize_progress_text)"
	[ -n "$PROGRESS_TEXT" ] || PROGRESS_TEXT="-"
	prepare_core_progress_file 0 || return 0
	rotate_progress_file_if_needed
	ACTIVE_PROGRESS_LOG="$(progress_log_path)"
	printf '[%s] %s %s\n' "$(progress_timestamp)" "$PROGRESS_KIND" "$PROGRESS_TEXT" >> "$ACTIVE_PROGRESS_LOG" 2>/dev/null || true
}

core_progress_command() {
	core_progress_log "command" "+ $1"
}

core_progress_reset() {
	prepare_core_progress_file 1 || return 0
	core_progress_log "info" "$1"
}

pid_is_running() {
	PID_VALUE="$1"
	case "$PID_VALUE" in
		''|*[!0-9]*)
			return 1
			;;
	esac
	kill -0 "$PID_VALUE" 2>/dev/null
}

# R3/R4: shared atomic directory locks. A lock only exists once mkdir
# succeeds, and its pid file is verified before a stale lock is reused.
clear_stale_dir_lock() {
	LOCK_DIR_PATH="$1"
	[ -d "$LOCK_DIR_PATH" ] && [ ! -L "$LOCK_DIR_PATH" ] || return 1
	LOCK_PID="$(sed -n '1p' "$LOCK_DIR_PATH/pid" 2>/dev/null || true)"
	if pid_is_running "$LOCK_PID"; then
		return 1
	fi
	rm -f "$LOCK_DIR_PATH/pid" 2>/dev/null || return 1
	if ! rmdir "$LOCK_DIR_PATH" 2>/dev/null; then
		# Some hardened hosts deny rmdir(2) on tmpfs-like trees; remove the
		# verified, non-symlink lock directory directly as a fallback.
		[ -d "$LOCK_DIR_PATH" ] && [ ! -L "$LOCK_DIR_PATH" ] || return 1
		rm -rf "$LOCK_DIR_PATH" 2>/dev/null || return 1
	fi
	return 0
}

acquire_dir_lock() {
	LOCK_DIR_PATH="$1"
	if mkdir "$LOCK_DIR_PATH" 2>/dev/null || \
		{ clear_stale_dir_lock "$LOCK_DIR_PATH" && mkdir "$LOCK_DIR_PATH" 2>/dev/null; }; then
		# Write the pid and verify it (set -eu must not hide a failed write).
		if printf '%s\n' "$$" > "$LOCK_DIR_PATH/pid" 2>/dev/null &&
			[ "$(sed -n '1p' "$LOCK_DIR_PATH/pid" 2>/dev/null || true)" = "$$" ]; then
			chmod 700 "$LOCK_DIR_PATH" 2>/dev/null || true
			return 0
		fi
		rm -f "$LOCK_DIR_PATH/pid" 2>/dev/null || true
		rmdir "$LOCK_DIR_PATH" 2>/dev/null || {
			[ -d "$LOCK_DIR_PATH" ] && [ ! -L "$LOCK_DIR_PATH" ] && rm -rf "$LOCK_DIR_PATH" 2>/dev/null
		} || true
		return 1
	fi
	return 1
}

release_dir_lock() {
	LOCK_DIR_PATH="$1"
	EXPECTED_PID="${2:-$$}"
	LOCK_PID="$(sed -n '1p' "$LOCK_DIR_PATH/pid" 2>/dev/null || true)"
	# Never remove a lock that belongs to somebody else.
	[ "$LOCK_PID" = "$EXPECTED_PID" ] || return 0
	rm -f "$LOCK_DIR_PATH/pid" 2>/dev/null || true
	rmdir "$LOCK_DIR_PATH" 2>/dev/null || {
		[ -d "$LOCK_DIR_PATH" ] && [ ! -L "$LOCK_DIR_PATH" ] && rm -rf "$LOCK_DIR_PATH" 2>/dev/null
	} || true
	return 0
}

clear_stale_core_lock() {
	clear_stale_dir_lock "$CORE_LOCK_DIR"
}

acquire_core_lock() {
	prepare_core_progress_dir || {
		json_error "core_lock_failed" "failed to prepare core operation lock directory"
		return 1
	}
	if acquire_dir_lock "$CORE_LOCK_DIR"; then
		CORE_LOCK_HELD=1
		return 0
	fi
	core_progress_log "error" "another core operation is already running"
	json_error "core_operation_busy" "another OxiDNS core operation is already running"
	return 1
}

release_core_lock() {
	if [ "${CORE_LOCK_HELD:-0}" = "1" ]; then
		release_dir_lock "$CORE_LOCK_DIR"
		CORE_LOCK_HELD=0
	fi
}

# Single source of truth for the tagged daily warm-rebuild cron line.
# init.d (start/stop) and rpcd prewarm_save both call this helper under the
# same directory lock, so concurrent writes to the crontab cannot lose each
# other's entry; busybox crond re-reads the crontab on mtime change.
OXIDNS_REBUILD_CRON_MARKER='# luci-app-oxidns warm-rebuild'

sync_warm_rebuild_cron() {
	# $1 = enable flag (0|1), $2 = warm keeper binary, $3 = crontab file
	local swrc_enable="$1" swrc_keeper="$2"
	local swrc_cron_dir="${OXIDNS_REBUILD_CRON_DIR:-/etc/crontabs}"
	local swrc_file="${3:-${OXIDNS_REBUILD_CRON_FILE:-$swrc_cron_dir/root}}"
	local swrc_dir swrc_lock swrc_tmp
	swrc_dir="$(dirname "$swrc_file")"
	swrc_lock="${OXIDNS_REBUILD_CRON_LOCK_DIR:-${TMPDIR:-/tmp}/luci-oxidns/rebuild-cron.lock}"
	[ -d "$swrc_dir" ] || mkdir -p "$swrc_dir" 2>/dev/null || return 1
	mkdir -p "${swrc_lock%/*}" 2>/dev/null || return 1
	acquire_dir_lock "$swrc_lock" || return 1
	swrc_tmp="$(mktemp "${TMPDIR:-/tmp}/oxidns-cron.XXXXXX" 2>/dev/null)" || {
		release_dir_lock "$swrc_lock"
		return 1
	}
	if [ -f "$swrc_file" ]; then
		grep -v -F "$OXIDNS_REBUILD_CRON_MARKER" "$swrc_file" > "$swrc_tmp" 2>/dev/null || true
	fi
	if [ "$swrc_enable" = "1" ] && [ -x "$swrc_keeper" ]; then
		printf '0 4 * * * TZ=Asia/Shanghai %s --rebuild %s\n' \
			"$swrc_keeper" "$OXIDNS_REBUILD_CRON_MARKER" >> "$swrc_tmp" 2>/dev/null || {
			rm -f "$swrc_tmp"
			release_dir_lock "$swrc_lock"
			return 1
		}
	fi
	if [ -s "$swrc_tmp" ] || [ ! -s "$swrc_file" ]; then
		mv -f "$swrc_tmp" "$swrc_file" 2>/dev/null || {
			rm -f "$swrc_tmp"
			release_dir_lock "$swrc_lock"
			return 1
		}
	else
		rm -f "$swrc_tmp"
	fi
	release_dir_lock "$swrc_lock"
	return 0
}

# one transaction wrapper for every UCI write path. The callback performs
# only `uci set/delete` calls; commit/revert and the lock happen here.
uci_transaction() {
	TRANSACTION_PACKAGES="$1"
	TRANSACTION_CALLBACK="$2"
	shift 2
	prepare_core_progress_dir || {
		json_error "uci_lock_failed" "cannot prepare the UCI operation lock directory"
		return 1
	}
	if ! acquire_dir_lock "$UCI_LOCK_DIR"; then
		json_error "uci_busy" "another UCI configuration write is in progress"
		return 1
	fi
	UCI_TX_RC=0
	if ! "$TRANSACTION_CALLBACK" "$@"; then
		UCI_TX_RC=1
	else
		for TX_PACKAGE in $TRANSACTION_PACKAGES; do
			if ! uci -q commit "$TX_PACKAGE"; then
				UCI_TX_RC=1
				break
			fi
			# oxidns.main.github_token and download_proxy may carry secrets;
			# keep /etc/config/oxidns root-only like api-auth.env.
			if [ "$TX_PACKAGE" = "oxidns" ]; then
				chmod 600 "${UCI_CONFIG_DIR:-/etc/config}/oxidns" 2>/dev/null || true
			fi
		done
	fi
	if [ "$UCI_TX_RC" -ne 0 ]; then
		for TX_PACKAGE in $TRANSACTION_PACKAGES; do
			uci -q revert "$TX_PACKAGE" >/dev/null 2>&1 || true
		done
	fi
	release_dir_lock "$UCI_LOCK_DIR"
	return "$UCI_TX_RC"
}

run_with_core_lock() {
	acquire_core_lock || return 1
	trap 'release_core_lock' EXIT
	trap 'release_core_lock; exit 1' HUP INT TERM
	if "$@"; then
		CORE_ACTION_RC=0
	else
		CORE_ACTION_RC="$?"
	fi
	release_core_lock
	trap - EXIT HUP INT TERM
	return "$CORE_ACTION_RC"
}

file_size_bytes() {
	[ -f "$1" ] || {
		printf '0'
		return 0
	}
	wc -c < "$1" 2>/dev/null | awk '{ print $1 + 0 }'
}

emit_core_progress() {
	ACTIVE_PROGRESS_LOG="$(progress_log_path)"
	if ! prepare_core_progress_file 0; then
		printf '{"ok":true,"path":'
		json_string "$ACTIVE_PROGRESS_LOG"
		printf ',"mtime":"","size":"0","text":""}\n'
		return 0
	fi
	printf '{"ok":true,"path":'
	json_string "$ACTIVE_PROGRESS_LOG"
	printf ',"mtime":'
	json_string "$(stat_mtime "$ACTIVE_PROGRESS_LOG")"
	printf ',"size":'
	json_string "$(file_size_bytes "$ACTIVE_PROGRESS_LOG")"
	printf ',"text":'
	json_file_string "$ACTIVE_PROGRESS_LOG"
	printf '}\n'
}

uci_get() {
	KEY="$1"
	DEFAULT="$2"
	if command -v uci >/dev/null 2>&1; then
		uci -q get "$UCI_PACKAGE.$UCI_SECTION.$KEY" 2>/dev/null || printf '%s' "$DEFAULT"
	else
		printf '%s' "$DEFAULT"
	fi
}

uci_delete_if_present() {
	UCI_DELETE_KEY="$1"
	uci -q get "$UCI_DELETE_KEY" >/dev/null 2>&1 || return 0
	uci -q delete "$UCI_DELETE_KEY" >/dev/null 2>&1
}

# rpcd methods are read-only with respect to /etc/config/oxidns. UCI section-ID
# enforcement runs only in /etc/init.d/oxidns at service start under a lock.

load_settings() {
	SERVICE_NAME="$DEFAULT_SERVICE_NAME"
	CONFIG_PATH="${OXIDNS_CONFIG_PATH:-$(uci_get config_path "$DEFAULT_CONFIG_PATH")}"
	WORKING_DIR="$(uci_get working_dir "$DEFAULT_WORKING_DIR")"
	CORE_REPOSITORY="$(uci_get core_repository "$DEFAULT_CORE_REPOSITORY")"
	CORE_BUNDLE="$(uci_get core_bundle "$DEFAULT_CORE_BUNDLE")"
	LOG_SYSLOG="$(uci_get log_syslog 1)"
	case "$LOG_SYSLOG" in
		0|off|false|no) LOG_SYSLOG=0 ;;
		*) LOG_SYSLOG=1 ;;
	esac
	PERSIST_CORE="$(uci_get persist_core 1)"
	case "$PERSIST_CORE" in
		0|off|false|no) PERSIST_CORE=0 ;;
		*) PERSIST_CORE=1 ;;
	esac
	DOWNLOAD_PROXY="$(uci_get download_proxy '')"
	GITHUB_TOKEN="$(uci_get github_token '')"
	# DNS hijack target port source: auto reads udp_server/tcp_server listen
	# from config.yaml; manual uses the hijack_port value set in the page.
	HIJACK_PORT_MODE="$(uci_get hijack_port_mode auto)"
	HIJACK_PORT="$(uci_get hijack_port '')"
	# uploading and installing an arbitrary core is opt-in. Default off.
	ALLOW_CORE_UPLOAD="$(uci_get allow_core_upload "$ALLOW_CORE_UPLOAD_DEFAULT")"
	case "$ALLOW_CORE_UPLOAD" in
		1|true|yes|on) ALLOW_CORE_UPLOAD=1 ;;
		*) ALLOW_CORE_UPLOAD=0 ;;
	esac
	# explicit opt-in for unpinned "latest" core/rules updates. Default off.
	ALLOW_UNPINNED_RELEASE="$(uci_get allow_unpinned_release "$ALLOW_UNPINNED_RELEASE_DEFAULT")"
	case "$ALLOW_UNPINNED_RELEASE" in
		1|true|yes|on) ALLOW_UNPINNED_RELEASE=1 ;;
		*) ALLOW_UNPINNED_RELEASE=0 ;;
	esac
	# [API credentials] init.d injects these into the procd service. rpcd is a
	# separate daemon, so its children (oxidns check, core install) need the
	# same values. Precedence: root-only credential file, then already-exported
	# env. Empty/absent stays unset on purpose: oxidns must fail closed instead
	# of running with a weak password.
	resolve_api_credentials
	# Only export non-empty values: an exported-but-empty variable would be
	# seen as "defined" by oxidns and yield an empty credential.
	if [ -n "${OXIDNS_API_USER:-}" ]; then
		export OXIDNS_API_USER
	fi
	if [ -n "${OXIDNS_API_PASS:-}" ]; then
		export OXIDNS_API_PASS
	fi
}

init_script() {
	printf '/etc/init.d/%s' "$SERVICE_NAME"
}

# Boot self-heal companion for rpcd: when the persistent copy of the core
# exists (it survives firmware upgrades via /etc/sysupgrade.conf) but the
# runtime symlinks are gone, recreate them so status/start just works.
service_enabled() {
	INIT="$(init_script)"
	[ -x "$INIT" ] && "$INIT" enabled >/dev/null 2>&1
}

# Single /proc-based PID discovery for the core process: comm is the
# executable name, so one walk of /proc/[0-9]*/comm is exact and needs no
# pidof/pgrep applet. Shared by rpcd status, init.d and service_running().
find_core_pid() {
	for FCP_DIR in /proc/[0-9]*; do
		[ -r "$FCP_DIR/comm" ] || continue
		IFS= read -r FCP_COMM < "$FCP_DIR/comm" 2>/dev/null || continue
		[ "$FCP_COMM" = 'oxidns' ] || continue
		printf '%s' "${FCP_DIR##*/}"
		return
	done
	printf ''
}

service_running() {
	INIT="$(init_script)"
	if [ -x "$INIT" ] && "$INIT" status >/dev/null 2>&1; then
		return 0
	fi
	# Same /proc source as the process cards; no pgrep applet needed.
	[ -n "$(find_core_pid)" ] && return 0
	return 1
}

