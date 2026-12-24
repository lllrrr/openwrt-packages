# shellcheck shell=sh
# Download, version pins, core install/update/upload/remove (C8)
read_error_detail_file() {
	DETAIL_FILE="$1"
	[ -r "$DETAIL_FILE" ] && [ ! -L "$DETAIL_FILE" ] || return 0
	# S5: reuse the same redactor as progress logs.
	redact_text < "$DETAIL_FILE" | tail -c 1200
}

set_download_error_from_file() {
	ERROR_FILE="$1"
	ERROR_RC="$2"
	ERROR_TOOL="$3"
	ERROR_DETAIL="$(read_error_detail_file "$ERROR_FILE" 2>/dev/null || true)"
	ERROR_DETAIL="$(printf '%s' "$ERROR_DETAIL" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
	[ -n "$ERROR_DETAIL" ] || ERROR_DETAIL="$ERROR_TOOL exited with code $ERROR_RC"
	DOWNLOAD_RC="$ERROR_RC"
	DOWNLOAD_ERROR="$ERROR_TOOL exited with code $ERROR_RC: $ERROR_DETAIL"
	ERROR_HINT="$(download_error_hint "$ERROR_DETAIL" "$ERROR_RC")"
	if [ -n "$ERROR_HINT" ]; then
		core_progress_log "hint" "$ERROR_HINT"
		DOWNLOAD_ERROR="$DOWNLOAD_ERROR (hint: $ERROR_HINT)"
	fi
	rm -f "$ERROR_FILE"
}

# Turn a transport's stderr into the one sentence that actually helps. On a
# router the resolver and the downloader are the same box, so the most common
# failure is self-inflicted: curl prints bare "(6) Could not resolve host" and
# nothing tells the operator that the fix is a working upstream resolver or a
# download_proxy. Kept transport-agnostic on purpose -- the stderr patterns
# below appear in curl, wget and uclient-fetch output.
download_error_hint() {
	HINT_DETAIL="$1"
	HINT_RC="$2"
	# Order matters. curl reports a failed proxy lookup as
	# "(5) Could not resolve proxy: ...", which would fall into the generic
	# "Could not resolve" branch, so the proxy cases must be tested first.
	case "$HINT_DETAIL" in
		*"(5)"*|*"Could not resolve proxy"*|*"Could not resolve the proxy"*)
			printf '%s' "download_proxy could not be resolved. Check the proxy host in Settings."
			return 0
			;;
	esac
	case "$HINT_DETAIL" in
		*"(6)"*|*"Could not resolve host"*|*"Could not resolve "*|*"Name or service not known"*|*"bad address"*|*"Temporary failure in name resolution"*)
			printf '%s' "DNS resolution failed, so the download host was never reached. Check the WAN/DNS this router uses; if OxiDNS is the only resolver here, let it forward upstream names or set download_proxy in Settings and retry."
			return 0
			;;
		*"(7)"*|*"Connection refused"*|*"Failed to connect"*|*"Connection timed out"*)
			printf '%s' "TCP connection failed. Check download_proxy/host/port and that outbound HTTPS is allowed."
			return 0
			;;
		*"(28)"*|*"Operation timed out"*|*"timed out"*)
			printf '%s' "The download timed out. Retry, or set a download_proxy closer to the upstream."
			return 0
			;;
		# curl -f turns any HTTP >= 400 into "(22) ... returned error: <code>",
		# so match the code as it actually appears, not as a status line.
		*"rate limit"*|*"error: 403"*|*"(403)"*|*"403 Forbidden"*|*"error: 429"*|*"(429)"*)
			printf '%s' "The upstream API refused the request (HTTP 403/429, often a rate limit). Set github_token in Settings and retry."
			return 0
			;;
		*"error: 404"*|*"(404)"*|*"404 Not Found"*)
			printf '%s' "The upstream returned HTTP 404. Check the repository, tag and asset name in Settings."
			return 0
			;;
		*"error: 5"*)
			printf '%s' "The upstream returned a 5xx error. This is usually transient; retry later."
			return 0
			;;
	esac
	case "$HINT_RC" in
		5) printf '%s' "download_proxy could not be resolved. Check the proxy host in Settings." ;;
		6) printf '%s' "DNS resolution failed. Check the WAN/DNS of this router, or set download_proxy in Settings." ;;
		*) printf '' ;;
	esac
}

run_download_command() {
	DOWNLOAD_TOOL="$1"
	DOWNLOAD_DISPLAY="$2"
	DOWNLOAD_OUT="$3"
	shift 3
	DOWNLOAD_ERR_FILE="$(mktemp "$TMP_ROOT/oxidns-download.XXXXXX")" || return 1
	DOWNLOAD_DONE_FILE="$(mktemp "$TMP_ROOT/oxidns-download-done.XXXXXX")" || { rm -f "$DOWNLOAD_ERR_FILE"; return 1; }
	rm -f "$DOWNLOAD_DONE_FILE"
	DOWNLOAD_PARENT_PID="$$"
	core_progress_command "$DOWNLOAD_DISPLAY"
	case "$-" in
		*e*) DOWNLOAD_RESTORE_ERREXIT=1 ;;
		*) DOWNLOAD_RESTORE_ERREXIT=0 ;;
	esac
	set +e
	DOWNLOAD_LAST_SIZE=""
	DOWNLOAD_MONITOR_DEADLINE="$(($(date +%s) + DOWNLOAD_MAX_SECONDS + 60))"
	(
		trap 'exit 0' HUP INT TERM
		while [ ! -f "$DOWNLOAD_DONE_FILE" ]; do
			# R7: the monitor can never loop forever, even if its parent dies.
			[ "$(date +%s)" -ge "$DOWNLOAD_MONITOR_DEADLINE" ] && exit 0
			kill -0 "$DOWNLOAD_PARENT_PID" 2>/dev/null || exit 0
			if [ -f "$DOWNLOAD_OUT" ]; then
				DOWNLOAD_SIZE="$(file_size_bytes "$DOWNLOAD_OUT")"
				if [ "$DOWNLOAD_SIZE" != "$DOWNLOAD_LAST_SIZE" ]; then
					core_progress_log "progress" "$DOWNLOAD_TOOL downloaded $DOWNLOAD_SIZE bytes"
					DOWNLOAD_LAST_SIZE="$DOWNLOAD_SIZE"
				fi
			fi
			sleep 1
		done
	) &
	DOWNLOAD_MONITOR_PID="$!"
	"$@" >/dev/null 2>"$DOWNLOAD_ERR_FILE"
	DOWNLOAD_CMD_RC="$?"
	: > "$DOWNLOAD_DONE_FILE"
	kill "$DOWNLOAD_MONITOR_PID" 2>/dev/null || true
	wait "$DOWNLOAD_MONITOR_PID" 2>/dev/null || true
	rm -f "$DOWNLOAD_DONE_FILE"
	if [ "$DOWNLOAD_RESTORE_ERREXIT" = "1" ]; then
		set -e
	else
		set +e
	fi
	if [ "$DOWNLOAD_CMD_RC" -eq 0 ]; then
		DOWNLOAD_BYTES="$(file_size_bytes "$DOWNLOAD_OUT")"
		if [ "$DOWNLOAD_BYTES" -gt "$DOWNLOAD_MAX_BYTES" ]; then
			rm -f "$DOWNLOAD_ERR_FILE"
			DOWNLOAD_RC=1
			DOWNLOAD_ERROR="$DOWNLOAD_TOOL download exceeds the ${DOWNLOAD_MAX_BYTES}-byte limit"
			core_progress_log "error" "$DOWNLOAD_ERROR"
			return 1
		fi
		rm -f "$DOWNLOAD_ERR_FILE"
		DOWNLOAD_ERROR=""
		DOWNLOAD_RC=0
		core_progress_log "success" "$DOWNLOAD_TOOL download complete: $DOWNLOAD_BYTES bytes"
		return 0
	fi
	set_download_error_from_file "$DOWNLOAD_ERR_FILE" "$DOWNLOAD_CMD_RC" "$DOWNLOAD_TOOL"
	core_progress_log "error" "$DOWNLOAD_ERROR"
	return "$DOWNLOAD_CMD_RC"
}

# S5: token and proxy are passed to curl through a mode-600 config file, never
# on the command line. Transports without a config-file option refuse to run
# with a token instead of leaking it in argv.
download_file() {
	URL="$1"
	OUT="$2"
	MAX_BYTES="${3:-$DOWNLOAD_MAX_BYTES}"
	DOWNLOAD_ERROR=""
	DOWNLOAD_RC=""
	DOWNLOAD_ATTEMPT=1
	while [ "$DOWNLOAD_ATTEMPT" -le "$DOWNLOAD_RETRIES" ]; do
		rm -f "$OUT"
		if command -v curl >/dev/null 2>&1; then
			AUTH_CONFIG="$(write_curl_auth_config)" || {
				DOWNLOAD_RC=1
				DOWNLOAD_ERROR="cannot create curl authentication config"
				return 1
			}
			DL_RC=0
			run_download_command curl "curl -fsSL -K [auth-config] -o $OUT $URL (attempt $DOWNLOAD_ATTEMPT)" \
				"$OUT" curl -fsSL --connect-timeout "$DOWNLOAD_CONNECT_SECONDS" \
				--max-time "$DOWNLOAD_MAX_SECONDS" --max-filesize "$MAX_BYTES" \
				--retry 1 -K "$AUTH_CONFIG" -o "$OUT" "$URL" || DL_RC="$?"
			rm -f "$AUTH_CONFIG"
		elif [ -n "$GITHUB_TOKEN" ] || [ -n "$DOWNLOAD_PROXY" ]; then
			DOWNLOAD_RC=1
			DOWNLOAD_ERROR="curl is required when a github_token or download_proxy is configured"
			core_progress_log "error" "$DOWNLOAD_ERROR"
			return 1
		elif command -v uclient-fetch >/dev/null 2>&1; then
			DL_RC=0
			run_download_command uclient-fetch "uclient-fetch -T $DOWNLOAD_MAX_SECONDS -O $OUT $URL (attempt $DOWNLOAD_ATTEMPT)" \
				"$OUT" uclient-fetch -T "$DOWNLOAD_MAX_SECONDS" -O "$OUT" "$URL" || DL_RC="$?"
		elif command -v wget >/dev/null 2>&1; then
			DL_RC=0
			run_download_command wget "wget -T $DOWNLOAD_MAX_SECONDS -O $OUT $URL (attempt $DOWNLOAD_ATTEMPT)" \
				"$OUT" wget -T "$DOWNLOAD_MAX_SECONDS" -O "$OUT" "$URL" || DL_RC="$?"
		else
			DOWNLOAD_RC=127
			DOWNLOAD_ERROR="none of curl, uclient-fetch, or wget is installed"
			core_progress_log "error" "$DOWNLOAD_ERROR"
			return 1
		fi
		DOWNLOAD_RC="$DL_RC"
		if [ "$DL_RC" -eq 0 ]; then
			DOWNLOAD_BYTES="$(file_size_bytes "$OUT")"
			if [ "$DOWNLOAD_BYTES" -gt "$MAX_BYTES" ]; then
				DOWNLOAD_ERROR="download exceeds the ${MAX_BYTES}-byte limit"
				DOWNLOAD_RC=1
			else
				return 0
			fi
		fi
		DOWNLOAD_ATTEMPT=$((DOWNLOAD_ATTEMPT + 1))
		if [ "$DOWNLOAD_ATTEMPT" -le "$DOWNLOAD_RETRIES" ]; then
			core_progress_log "warn" "download attempt failed; retrying ($DOWNLOAD_ATTEMPT/$DOWNLOAD_RETRIES)"
			sleep 1
		fi
	done
	return 1
}

require_download_transport() {
	if [ -n "$DOWNLOAD_PROXY" ] && ! command -v curl >/dev/null 2>&1; then
		core_progress_log "error" "download_proxy requires curl, but curl is not installed"
		json_detailed_error "download_proxy_requires_curl" "download_proxy is configured, but curl is not installed; install curl or clear download_proxy" "prepare_download" "download_proxy only works with curl on OpenWrt"
		return 1
	fi
	if [ -n "$GITHUB_TOKEN" ] && ! command -v curl >/dev/null 2>&1; then
		json_detailed_error "token_requires_curl" "github_token is configured, but curl is not installed; install curl or clear github_token" "prepare_download" "the token is passed via a mode-600 curl config file"
		return 1
	fi
	return 0
}

sha256_file() {
	sha256sum "$1" 2>/dev/null | awk '{ print $1 }'
}

asset_name_for_bundle() {
	BUNDLE="$1"
	RUST_TARGET="$2"
	case "$BUNDLE" in
		full)
			printf 'oxidns-%s.tar.gz' "$RUST_TARGET"
			;;
		standard|minimal)
			printf 'oxidns-%s-%s.tar.gz' "$BUNDLE" "$RUST_TARGET"
			;;
		*)
			return 1
			;;
	esac
}

# Repository slugs are interpolated into the GitHub API path. Restrict them to
# one owner/repo pair so "..", extra path segments or odd characters can never
# redirect release lookups to another API path.
valid_repo_slug() {
	vrs_slug="${1:-}"
	case "$vrs_slug" in
		''|*..*|*/*/*|*[!A-Za-z0-9_./-]*) return 1 ;;
		*/*) ;;
		*) return 1 ;;
	esac
	vrs_owner="${vrs_slug%%/*}"
	vrs_repo="${vrs_slug#*/}"
	case "$vrs_owner" in
		''|.*|*.|-*|*-) return 1 ;;
	esac
	case "$vrs_repo" in
		''|.*|*.) return 1 ;;
	esac
	[ "${#vrs_owner}" -le 39 ] && [ "${#vrs_repo}" -le 100 ]
}

release_api_url() {
	REPOSITORY="$1"
	TARGET="$2"
	if [ "$TARGET" = "latest" ]; then
		printf '%s/repos/%s/releases/latest' "$GITHUB_API_BASE" "$REPOSITORY"
	else
		printf '%s/repos/%s/releases/tags/%s' "$GITHUB_API_BASE" "$REPOSITORY" "$TARGET"
	fi
}

version_tag() {
	VERSION="$1"
	case "$VERSION" in
		v*) printf '%s' "$VERSION" ;;
		*) printf 'v%s' "$VERSION" ;;
	esac
}

# R5: numeric semver-style comparison. Prints -1, 0 or 1.
version_cmp() {
	awk -v a="$1" -v b="$2" '
		function split_version(v, arr,    n, tmp, i, j) {
			sub(/^[vV]/, "", v);
			n = split(v, tmp, /[^0-9]+/);
			j = 0;
			for (i = 1; i <= n; i++)
				if (tmp[i] != "") arr[++j] = tmp[i] + 0;
			return j;
		}
		BEGIN {
			na = split_version(a, A);
			nb = split_version(b, B);
			n = (na > nb ? na : nb);
			for (i = 1; i <= n; i++) {
				ai = (i <= na ? A[i] : 0);
				bi = (i <= nb ? B[i] : 0);
				if (ai > bi) { print 1; exit }
				if (ai < bi) { print -1; exit }
			}
			print 0;
		}'
}

# R5: version-aware sort. sort -V where available, numeric segment sort else.
version_sort() {
	if command -v sort >/dev/null 2>&1 && sort -V </dev/null >/dev/null 2>&1; then
		sort -V
	else
		awk '{ lines[NR] = $0 }
		END {
			# insertion sort, ascending by numeric version segments. Callers
			# take `tail -n 1` to pick the highest version, so the order must
			# be ascending -- the old `version_less(lines[j], key)` test sorted
			# DESCENDING and made `tail -n 1` return the oldest tag.
			for (i = 2; i <= NR; i++) {
				key = lines[i]; j = i - 1;
				while (j >= 1 && version_less(key, lines[j])) {
					lines[j + 1] = lines[j]; j--;
				}
				lines[j + 1] = key;
			}
			for (i = 1; i <= NR; i++) print lines[i];
		}
		function segments(v, arr,    n, tmp, i, k) {
			sub(/^[vV]/, "", v);
			n = split(v, tmp, /[^0-9]+/); k = 0;
			for (i = 1; i <= n; i++) if (tmp[i] != "") arr[++k] = tmp[i] + 0;
			return k;
		}
		function version_less(a, b,    na, nb, n, i, ai, bi, A, B) {
			na = segments(a, A); nb = segments(b, B);
			n = (na > nb ? na : nb);
			for (i = 1; i <= n; i++) {
				ai = (i <= na ? A[i] : 0); bi = (i <= nb ? B[i] : 0);
				if (ai < bi) return 1;
				if (ai > bi) return 0;
			}
			return 0;
		}'
	fi
}

select_release_asset() {
	RELEASE_FILE="$1"
	WANT_ASSET="$2"

	SELECT_TAG=""
	SELECT_ASSET_NAME=""
	SELECT_URL=""
	SELECT_SHA256=""
	SELECT_SIZE=""

	if ! command -v jsonfilter >/dev/null 2>&1; then
		return 2
	fi

	SELECT_TAG="$(jsonfilter -i "$RELEASE_FILE" -e '@.tag_name' 2>/dev/null || true)"
	[ -n "$SELECT_TAG" ] || return 1

	require_commands mktemp || return 1
	NAME_FILE="$(mktemp "$TMP_ROOT/oxidns-asset-name.XXXXXX")" || return 1
	URL_FILE="$(mktemp "$TMP_ROOT/oxidns-asset-url.XXXXXX")" || { rm -f "$NAME_FILE"; return 1; }
	DIGEST_FILE="$(mktemp "$TMP_ROOT/oxidns-asset-digest.XXXXXX")" || { rm -f "$NAME_FILE" "$URL_FILE"; return 1; }
	SIZE_FILE="$(mktemp "$TMP_ROOT/oxidns-asset-size.XXXXXX")" || { rm -f "$NAME_FILE" "$URL_FILE" "$DIGEST_FILE"; return 1; }
	SELECT_FILE="$(mktemp "$TMP_ROOT/oxidns-asset-selected.XXXXXX")" || { rm -f "$NAME_FILE" "$URL_FILE" "$DIGEST_FILE" "$SIZE_FILE"; return 1; }

	if ! jsonfilter -i "$RELEASE_FILE" -e '@.assets[*].name' > "$NAME_FILE" 2>/dev/null ||
		! jsonfilter -i "$RELEASE_FILE" -e '@.assets[*].browser_download_url' > "$URL_FILE" 2>/dev/null ||
		! jsonfilter -i "$RELEASE_FILE" -e '@.assets[*].digest' > "$DIGEST_FILE" 2>/dev/null ||
		! jsonfilter -i "$RELEASE_FILE" -e '@.assets[*].size' > "$SIZE_FILE" 2>/dev/null; then
		rm -f "$NAME_FILE" "$URL_FILE" "$DIGEST_FILE" "$SIZE_FILE" "$SELECT_FILE"
		return 1
	fi

	if ! awk -v want="$WANT_ASSET" -v url_file="$URL_FILE" -v digest_file="$DIGEST_FILE" -v size_file="$SIZE_FILE" '
		BEGIN {
			while ((getline url < url_file) > 0)
				urls[++url_count] = url;
			while ((getline digest < digest_file) > 0)
				digests[++digest_count] = digest;
			while ((getline size < size_file) > 0)
				sizes[++size_count] = size;
		}
		{
			idx++;
			if ($0 == want) {
				print $0;
				print urls[idx];
				print digests[idx];
				print sizes[idx];
				found = 1;
				exit;
			}
		}
		END {
			exit found ? 0 : 1;
		}
	' "$NAME_FILE" > "$SELECT_FILE"; then
		rm -f "$NAME_FILE" "$URL_FILE" "$DIGEST_FILE" "$SIZE_FILE" "$SELECT_FILE"
		return 1
	fi

	SELECT_ASSET_NAME="$(sed -n '1p' "$SELECT_FILE")"
	SELECT_URL="$(sed -n '2p' "$SELECT_FILE")"
	SELECT_SHA256="$(sed -n '3p' "$SELECT_FILE" | sed 's/^sha256://')"
	SELECT_SIZE="$(sed -n '4p' "$SELECT_FILE")"
	rm -f "$NAME_FILE" "$URL_FILE" "$DIGEST_FILE" "$SIZE_FILE" "$SELECT_FILE"
	[ -n "$SELECT_ASSET_NAME" ] && [ -n "$SELECT_URL" ]
}

valid_sha256() {
	printf '%s' "$1" | grep -Eq '^[0-9a-fA-F]{64}$'
}

# T1: read a scalar field from the read-only runtime pin manifest.
# Usage: runtime_pin_get <jsonfilter-expression> ; prints the value on stdout,
# returns 1 when the manifest or jsonfilter is unavailable or the field is empty.
# The manifest is supplier-controlled, read-only firmware content -- never
# accepted from upload or UCI.
runtime_pin_get() {
	[ -r "$RUNTIME_PINS_FILE" ] || return 1
	command -v jsonfilter >/dev/null 2>&1 || return 1
	PIN_VALUE="$(jsonfilter -i "$RUNTIME_PINS_FILE" -e "$1" 2>/dev/null || true)"
	[ -n "$PIN_VALUE" ] || return 1
	PIN_VALUE="$(printf '%s' "$PIN_VALUE" | tr -d '"' | tr -d '\n')"
	[ -n "$PIN_VALUE" ] || return 1
	printf '%s' "$PIN_VALUE"
}

# Map a Rust target to the short, jsonfilter-friendly key used in
# runtime-pins.json format 2 (core.targets.<key>). Keys avoid '.'/'-' so a
# plain jsonfilter path expression can address them on every rpcd build.
runtime_pin_target_key() {
	case "${1:-}" in
		x86_64-unknown-linux-musl) printf 'x86_64' ;;
		aarch64-unknown-linux-musl) printf 'aarch64' ;;
		i686-unknown-linux-musl) printf 'i386' ;;
		armv7-unknown-linux-musleabihf) printf 'armv7' ;;
		arm-unknown-linux-musleabihf) printf 'armv6' ;;
		*) return 1 ;;
	esac
}

# Read a per-target core pin field (sha256 / binary_sha256). Format 2 keeps
# one entry per published architecture. A legacy format-1 manifest only ever
# pinned the x86_64 asset, so its top-level core.<field> is accepted only on
# x86_64; other targets fail closed instead of comparing against a foreign
# architecture's hash.
runtime_pin_core_field() {
	RPCF_FIELD="$1"
	RPCF_TARGET="$2"
	RPCF_KEY="$(runtime_pin_target_key "$RPCF_TARGET" 2>/dev/null || true)"
	[ -n "$RPCF_KEY" ] || return 1
	RPCF_VALUE="$(runtime_pin_get "@.core.targets.${RPCF_KEY}.${RPCF_FIELD}" || true)"
	if [ -z "$RPCF_VALUE" ] && [ "$RPCF_KEY" = "x86_64" ]; then
		RPCF_VALUE="$(runtime_pin_get "@.core.${RPCF_FIELD}" || true)"
	fi
	[ -n "$RPCF_VALUE" ] || return 1
	printf '%s' "$RPCF_VALUE"
}

# P4 A-21: only the five architectures that oxidns-core/Makefile actually
# builds and runtime-pins.json pins have published release assets. Runtime
# detection still reports mips/armv5 (status shows them), but install/update
# must reject them early with unsupported_target instead of asking GitHub for
# an asset that does not exist. Both the static list and the shipped manifest
# must agree.
rust_target_is_published() {
	case "${1:-}" in
		x86_64-unknown-linux-musl|aarch64-unknown-linux-musl|i686-unknown-linux-musl|armv7-unknown-linux-musleabihf|arm-unknown-linux-musleabihf) ;;
		*) return 1 ;;
	esac
	# A shipped manifest that lacks the target also rejects it; a missing
	# manifest is handled by the pin policy (fail closed unless opted in).
	if [ -r "$RUNTIME_PINS_FILE" ]; then
		grep -qE "\"rust_target\"[[:space:]]*:[[:space:]]*\"$1\"" "$RUNTIME_PINS_FILE" 2>/dev/null || return 1
	fi
	return 0
}

# T1: resolve the update policy for a release channel (core/rules).
# Sets (global, for the caller): RUNTIME_PIN_TAG, RUNTIME_PIN_SHA256,
# RUNTIME_PIN_TARGET.
# Returns 0 when pinned, 1 when the operator opted in to unpinned latest,
# 2 when neither a valid pin nor an explicit opt-in exists (fail closed).
runtime_pin_policy() {
	CHANNEL="$1"
	# Default-off even when a caller has not run load_settings (set -u safety).
	ALLOW_UNPINNED_RELEASE="${ALLOW_UNPINNED_RELEASE:-0}"
	RUNTIME_PIN_TAG=""
	RUNTIME_PIN_SHA256=""
	RUNTIME_PIN_TARGET="${RUST_TARGET:-}"
	if [ "$CHANNEL" = "core" ] && [ -z "$RUNTIME_PIN_TARGET" ]; then
		RUNTIME_PIN_TARGET="$(detect_rust_target 2>/dev/null || true)"
	fi
	if [ "$CHANNEL" = "core" ]; then
		RUNTIME_PIN_TAG="$(runtime_pin_get "@.core.tag" || true)"
		[ -n "$RUNTIME_PIN_TARGET" ] && \
			RUNTIME_PIN_SHA256="$(runtime_pin_core_field sha256 "$RUNTIME_PIN_TARGET" || true)"
	else
		RUNTIME_PIN_TAG="$(runtime_pin_get "@.${CHANNEL}.tag" || true)"
		RUNTIME_PIN_SHA256="$(runtime_pin_get "@.${CHANNEL}.sha256" || true)"
	fi
	valid_sha256 "$RUNTIME_PIN_SHA256" || RUNTIME_PIN_SHA256=""
	if [ -n "$RUNTIME_PIN_TAG" ] && [ -n "$RUNTIME_PIN_SHA256" ]; then
		return 0
	fi
	if [ "$ALLOW_UNPINNED_RELEASE" = "1" ]; then
		return 1
	fi
	return 2
}

# R8: never pipe tar into awk without checking tar's exit status. Both listings
# are written to temp files first and their return codes are verified.
validate_safe_archive() {
	ARCHIVE="$1"
	LIST_FILE="$(mktemp "$TMP_ROOT/oxidns-tar-list.XXXXXX")" || return 1
	VERBOSE_FILE="$(mktemp "$TMP_ROOT/oxidns-tar-verbose.XXXXXX")" || { rm -f "$LIST_FILE"; return 1; }
	RC=0
	tar -tzf "$ARCHIVE" > "$LIST_FILE" 2>/dev/null || RC=1
	if [ "$RC" -eq 0 ]; then
		awk '
			{
				path = $0;
				while (path ~ /^\.\//)
					sub(/^\.\//, "", path);
				while (path ~ /\/$/)
					sub(/\/$/, "", path);
				if (path == "" || path ~ /^\//)
					bad = 1;
				n = split(path, parts, "/");
				for (i = 1; i <= n; i++) {
					if (parts[i] == "" || parts[i] == "..")
						bad = 1;
				}
			}
			END { exit bad ? 1 : 0 }
		' "$LIST_FILE" || RC=1
	fi
	if [ "$RC" -eq 0 ]; then
		tar -tvzf "$ARCHIVE" > "$VERBOSE_FILE" 2>/dev/null || RC=1
	fi
	if [ "$RC" -eq 0 ]; then
		awk '
			{
				type = substr($0, 1, 1);
				if (type != "-" && type != "d")
					bad = 1;
			}
			END { exit bad ? 1 : 0 }
		' "$VERBOSE_FILE" || RC=1
	fi
	rm -f "$LIST_FILE" "$VERBOSE_FILE"
	return "$RC"
}

valid_ipv4() {
	printf '%s' "$1" | awk -F. '
		NF != 4 { exit 1 }
		{
			for (i = 1; i <= 4; i++) {
				if ($i !~ /^[0-9]+$/ || $i < 0 || $i > 255)
					exit 1;
			}
		}
	'
}

lan_ipv4_from_uci() {
	command -v uci >/dev/null 2>&1 || return 1
	LAN_IP="$(uci -q get network.lan.ipaddr 2>/dev/null || true)"
	if valid_ipv4 "$LAN_IP"; then
		printf '%s' "$LAN_IP"
		return 0
	fi
	return 1
}

lan_ipv4_from_interface() {
	IFACE="${1:-br-lan}"
	command -v ip >/dev/null 2>&1 || return 1
	ip -4 addr show dev "$IFACE" 2>/dev/null | awk '
		/ inet / {
			addr = $2;
			sub(/\/.*/, "", addr);
			print addr;
			exit;
		}
	'
}

default_api_listen() {
	LAN_IP="$(lan_ipv4_from_uci 2>/dev/null || true)"
	if [ -z "$LAN_IP" ]; then
		LAN_IP="$(lan_ipv4_from_interface br-lan 2>/dev/null || true)"
	fi
	if ! valid_ipv4 "$LAN_IP"; then
		# S3: never fall back to a wildcard bind. A failed LAN probe must
		# not silently expose the authenticated API (and webui) on every
		# interface, including WAN.
		LAN_IP="127.0.0.1"
		syslog_service_event "LAN address probe failed; API default listen fell back to loopback"
	fi
	printf '%s:9199' "$LAN_IP"
}

write_openwrt_default_config() {
	SOURCE_FILE="$1"
	OUT_FILE="$2"
	DEFAULT_LISTEN="$(default_api_listen)"
	awk -v default_listen="$DEFAULT_LISTEN" '
		BEGIN {
			top = "";
			second = "";
			third = "";
			listen_done = 0;
			root_done = 0;
		}
		/^[^[:space:]#][^:]*:/ {
			top = $0;
			sub(/:.*/, "", top);
			second = "";
			third = "";
		}
		top == "api" && /^[[:space:]][[:space:]]http:[[:space:]]*$/ {
			second = "http";
			third = "";
			print;
			next;
		}
		top == "api" && second == "http" && /^[[:space:]][[:space:]][[:space:]][[:space:]]webui:[[:space:]]*$/ {
			third = "webui";
			print;
			next;
		}
		top == "api" && second == "http" && /^[[:space:]][[:space:]][[:space:]][[:space:]]listen:[[:space:]]*/ {
			print "    listen: \"" default_listen "\"";
			listen_done = 1;
			next;
		}
		top == "api" && second == "http" && third == "webui" && /^[[:space:]][[:space:]][[:space:]][[:space:]][[:space:]][[:space:]]root:[[:space:]]*/ {
			print "      root: \"/usr/share/oxidns/webui\"";
			root_done = 1;
			next;
		}
		{ print }
		END {
			if (!listen_done || !root_done)
				exit 42;
		}
	' "$SOURCE_FILE" > "$OUT_FILE"
}

core_install_error() {
	ERROR_CODE="$1"
	ERROR_MESSAGE="$2"
	ERROR_STAGE="${3:-}"
	ERROR_DETAIL="${4:-}"
	rm -rf "${CORE_TMP_DIR:-}" 2>/dev/null || true
	core_progress_log "error" "$ERROR_CODE: $ERROR_MESSAGE"
	[ -n "$ERROR_STAGE" ] && core_progress_log "error" "stage=$ERROR_STAGE"
	[ -n "$ERROR_DETAIL" ] && core_progress_log "error" "$ERROR_DETAIL"
	json_detailed_error "$ERROR_CODE" "$ERROR_MESSAGE" "$ERROR_STAGE" "$ERROR_DETAIL"
	return 1
}

# Install the unpacked core binary and webui. With persistence enabled the
# files live under /etc/oxidns/core (kept across sysupgrade via
# /etc/sysupgrade.conf) and the runtime paths become symlinks into the
# persistent area. Sets CORE_WEBUI_INSTALLED to 1 when webui files were laid
# down. Requires CORE_TMP_DIR to point at the caller's temp directory.
# R1: rollback support. Everything that will be replaced is copied (or its
# symlink target recorded) before the first change. Restoring is best-effort
# but never deletes the only good copy.

backup_core_files() {
	CORE_ROLLBACK_DIR="$CORE_TMP_DIR/rollback"
	mkdir -p "$CORE_ROLLBACK_DIR" 2>/dev/null || return 1
	: > "$CORE_ROLLBACK_DIR/state" 2>/dev/null || return 1
	if [ -f "$PERSIST_BIN" ] && [ ! -L "$PERSIST_BIN" ]; then
		cp "$PERSIST_BIN" "$CORE_ROLLBACK_DIR/persist.bin" 2>/dev/null && \
			printf 'persist_bin\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -f "$OXIDNS_BIN" ] && [ ! -L "$OXIDNS_BIN" ]; then
		cp "$OXIDNS_BIN" "$CORE_ROLLBACK_DIR/runtime.bin" 2>/dev/null && \
			printf 'runtime_bin\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -L "$OXIDNS_BIN" ]; then
		readlink "$OXIDNS_BIN" > "$CORE_ROLLBACK_DIR/runtime.link" 2>/dev/null && \
			printf 'runtime_link\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -d "$PERSIST_WEBUI" ] && [ ! -L "$PERSIST_WEBUI" ]; then
		mkdir -p "$CORE_ROLLBACK_DIR/persist.webui" 2>/dev/null || return 1
		cp -R "$PERSIST_WEBUI/." "$CORE_ROLLBACK_DIR/persist.webui/" 2>/dev/null && \
			printf 'persist_webui\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -L "$PERSIST_WEBUI" ]; then
		readlink "$PERSIST_WEBUI" > "$CORE_ROLLBACK_DIR/persist.link" 2>/dev/null && \
			printf 'persist_link\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -d "$WEBUI_DIR" ] && [ ! -L "$WEBUI_DIR" ]; then
		mkdir -p "$CORE_ROLLBACK_DIR/runtime.webui" 2>/dev/null || return 1
		cp -R "$WEBUI_DIR/." "$CORE_ROLLBACK_DIR/runtime.webui/" 2>/dev/null && \
			printf 'runtime_webui\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -L "$WEBUI_DIR" ]; then
		readlink "$WEBUI_DIR" > "$CORE_ROLLBACK_DIR/webui.link" 2>/dev/null && \
			printf 'webui_link\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	if [ -f "$CONFIG_PATH" ] && [ ! -L "$CONFIG_PATH" ]; then
		cp "$CONFIG_PATH" "$CORE_ROLLBACK_DIR/config.yaml" 2>/dev/null && \
			printf 'config\n' >> "$CORE_ROLLBACK_DIR/state" || return 1
	fi
	CORE_CONFIG_WAS_INSTALLED=0
	return 0
}

restore_core_files() {
	[ -d "$CORE_ROLLBACK_DIR" ] && [ -f "$CORE_ROLLBACK_DIR/state" ] || return 1
	core_progress_log "error" "rolling back the previous core installation"
	rm -f "$OXIDNS_BIN" "$PERSIST_BIN" 2>/dev/null || true
	[ -L "$WEBUI_DIR" ] || rm -rf "$WEBUI_DIR" 2>/dev/null || true
	[ -L "$PERSIST_WEBUI" ] || rm -rf "$PERSIST_WEBUI" 2>/dev/null || true
	while read -r ITEM; do
		case "$ITEM" in
			persist_bin)
				mkdir -p "$(dirname "$PERSIST_BIN")" 2>/dev/null || true
				cp "$CORE_ROLLBACK_DIR/persist.bin" "$PERSIST_BIN" 2>/dev/null || true
				chmod 755 "$PERSIST_BIN" 2>/dev/null || true
				;;
			runtime_bin)
				mkdir -p "$(dirname "$OXIDNS_BIN")" 2>/dev/null || true
				cp "$CORE_ROLLBACK_DIR/runtime.bin" "$OXIDNS_BIN" 2>/dev/null || true
				chmod 755 "$OXIDNS_BIN" 2>/dev/null || true
				;;
			runtime_link)
				TARGET="$(cat "$CORE_ROLLBACK_DIR/runtime.link" 2>/dev/null || true)"
				[ -n "$TARGET" ] && ln -sfn "$TARGET" "$OXIDNS_BIN" 2>/dev/null || true
				;;
			persist_webui)
				mkdir -p "$PERSIST_WEBUI" 2>/dev/null || true
				cp -R "$CORE_ROLLBACK_DIR/persist.webui/." "$PERSIST_WEBUI/" 2>/dev/null || true
				;;
			runtime_webui)
				mkdir -p "$WEBUI_DIR" 2>/dev/null || true
				cp -R "$CORE_ROLLBACK_DIR/runtime.webui/." "$WEBUI_DIR/" 2>/dev/null || true
				;;
			persist_link)
				TARGET="$(cat "$CORE_ROLLBACK_DIR/persist.link" 2>/dev/null || true)"
				[ -n "$TARGET" ] && ln -sfn "$TARGET" "$PERSIST_WEBUI" 2>/dev/null || true
				;;
			webui_link)
				TARGET="$(cat "$CORE_ROLLBACK_DIR/webui.link" 2>/dev/null || true)"
				[ -n "$TARGET" ] && ln -sfn "$TARGET" "$WEBUI_DIR" 2>/dev/null || true
				;;
			config)
				mkdir -p "$(dirname "$CONFIG_PATH")" 2>/dev/null || true
				cp "$CORE_ROLLBACK_DIR/config.yaml" "$CONFIG_PATH" 2>/dev/null || true
				;;
		esac
	done < "$CORE_ROLLBACK_DIR/state"
	if [ "$CORE_CONFIG_WAS_INSTALLED" = "1" ]; then
		# No previous config existed: remove the one this install created.
		rm -f "$CONFIG_PATH" 2>/dev/null || true
	fi
	rm -f "$CORE_PROGRESS_DIR/build-info.cache" 2>/dev/null || true
	return 0
}

# Install the unpacked core binary and webui. With persistence enabled the
# files live under /etc/oxidns/core (kept across sysupgrade via
# /etc/sysupgrade.conf) and the runtime paths become symlinks into the
# persistent area. Sets CORE_WEBUI_INSTALLED to 1 when webui files were laid
# down. Requires CORE_TMP_DIR to point at the caller's temp directory.
# R1: no `rm` before `mv` - new files are staged and swapped atomically.
install_core_files() {
	UNPACK_DIR="$1"
	CORE_WEBUI_INSTALLED=0

	if [ "$PERSIST_CORE" = "1" ]; then
		core_progress_command "install -m 755 $UNPACK_DIR/oxidns $PERSIST_BIN"
		mkdir -p "$PERSIST_DIR" "$WORKING_DIR" || return 1
		cp "$UNPACK_DIR/oxidns" "$CORE_TMP_DIR/oxidns.new" || return 1
		chmod 755 "$CORE_TMP_DIR/oxidns.new" || return 1
		mv -f "$CORE_TMP_DIR/oxidns.new" "$PERSIST_BIN" || return 1

		core_progress_command "ln -sf $PERSIST_BIN $OXIDNS_BIN"
		mkdir -p "$(dirname "$OXIDNS_BIN")" || return 1
		ln -sfn "$PERSIST_BIN" "$OXIDNS_BIN" || return 1

		if [ -d "$UNPACK_DIR/webui" ]; then
			core_progress_command "copy webui files to $PERSIST_WEBUI"
			WEBUI_TMP="$CORE_TMP_DIR/webui.new"
			rm -rf "$WEBUI_TMP"
			mkdir -p "$WEBUI_TMP" || return 1
			cp -R "$UNPACK_DIR/webui/." "$WEBUI_TMP/" || return 1
			if [ -L "$PERSIST_WEBUI" ]; then
				WEBUI_VERSION_DIR="$PERSIST_DIR/.webui.new.$$"
				rm -rf "$WEBUI_VERSION_DIR"
				mv "$WEBUI_TMP" "$WEBUI_VERSION_DIR" || return 1
				ln -sfn "$WEBUI_VERSION_DIR" "$PERSIST_WEBUI" || return 1
			else
				[ ! -e "$PERSIST_WEBUI" ] || mv "$PERSIST_WEBUI" "$CORE_TMP_DIR/webui.old" || return 1
				mv "$WEBUI_TMP" "$PERSIST_WEBUI" || return 1
			fi

			core_progress_command "ln -sfn $PERSIST_WEBUI $WEBUI_DIR"
			mkdir -p "$(dirname "$WEBUI_DIR")" || return 1
			ln -sfn "$PERSIST_WEBUI" "$WEBUI_DIR" || return 1
			CORE_WEBUI_INSTALLED=1
		fi
	else
		core_progress_command "install -m 755 $UNPACK_DIR/oxidns $OXIDNS_BIN"
		mkdir -p "$(dirname "$OXIDNS_BIN")" "$WORKING_DIR" || return 1
		cp "$UNPACK_DIR/oxidns" "$CORE_TMP_DIR/oxidns.new" || return 1
		chmod 755 "$CORE_TMP_DIR/oxidns.new" || return 1
		mv -f "$CORE_TMP_DIR/oxidns.new" "$OXIDNS_BIN" || return 1

		if [ -d "$UNPACK_DIR/webui" ]; then
			core_progress_command "copy webui files to $WEBUI_DIR"
			WEBUI_TMP="$CORE_TMP_DIR/webui.new"
			rm -rf "$WEBUI_TMP"
			mkdir -p "$WEBUI_TMP" || return 1
			cp -R "$UNPACK_DIR/webui/." "$WEBUI_TMP/" || return 1
			if [ -L "$WEBUI_DIR" ]; then
				WEBUI_VERSION_DIR="$(dirname "$WEBUI_DIR")/.oxidns-webui.new.$$"
				rm -rf "$WEBUI_VERSION_DIR"
				mv "$WEBUI_TMP" "$WEBUI_VERSION_DIR" || return 1
				ln -sfn "$WEBUI_VERSION_DIR" "$WEBUI_DIR" || return 1
			else
				[ ! -e "$WEBUI_DIR" ] || mv "$WEBUI_DIR" "$CORE_TMP_DIR/webui.old" || return 1
				mv "$WEBUI_TMP" "$WEBUI_DIR" || return 1
			fi
			CORE_WEBUI_INSTALLED=1
		fi
	fi
	# P1: invalidate the build-info cache after replacing the binary.
	rm -f "$CORE_PROGRESS_DIR/build-info.cache" 2>/dev/null || true
	return 0
}

install_core_from_release() {
	ACTION="$1"
	RELEASE_TARGET="$2"
	REQUEST_BUNDLE="$3"
	load_settings
	require_download_transport || return 1
	if ! require_commands tar sha256sum mktemp; then
		return 1
	fi

	if ! valid_repo_slug "$CORE_REPOSITORY"; then
		core_progress_log "error" "invalid core_repository: $CORE_REPOSITORY"
		json_error "invalid_core_repository" "core_repository must use owner/repo format"
		return 1
	fi

	core_progress_command "uname -m"
	if ! RUST_TARGET="$(detect_rust_target 2>/dev/null)" || ! rust_target_is_published "$RUST_TARGET"; then
		core_progress_log "error" "unsupported CPU architecture"
		json_error "unsupported_target" "current CPU architecture does not match a published OxiDNS Linux musl release"
		return 1
	fi
	core_progress_log "info" "target=$RUST_TARGET"
	if ! ASSET_NAME="$(asset_name_for_bundle "$REQUEST_BUNDLE" "$RUST_TARGET")"; then
		core_progress_log "error" "unsupported bundle: $REQUEST_BUNDLE"
		json_error "unsupported_core_bundle" "core bundle must be one of full, standard, minimal"
		return 1
	fi
	core_progress_log "info" "repository=$CORE_REPOSITORY bundle=$REQUEST_BUNDLE asset=$ASSET_NAME"

	CORE_TMP_DIR="$(mktemp -d "$TMP_ROOT/oxidns-core.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary core work directory"
		return 1
	}
	RELEASE_FILE="$CORE_TMP_DIR/release.json"
	ARCHIVE_FILE="$CORE_TMP_DIR/$ASSET_NAME"
	UNPACK_DIR="$CORE_TMP_DIR/unpack"

	# T1: pinned updates resolve the supplier-fixed tag; no pin + no opt-in
	# fails closed, so the GitHub "latest" pointer is not the sole trust root.
	# "reinstall" intentionally keeps the current version tag and is allowed
	# under the same policy (its hash is still checked against the pin).
	POLICY_RC=0
	runtime_pin_policy core || POLICY_RC=$?
	if [ "$POLICY_RC" -eq 2 ]; then
		core_install_error "release_pin_required" "core updates require a firmware runtime pin for target $RUST_TARGET or allow_unpinned_release=1" "verify_runtime_pin" "asset=$ASSET_NAME target=$RUST_TARGET pins=$RUNTIME_PINS_FILE"
		return 1
	fi
	if [ "$POLICY_RC" -eq 0 ]; then
		RELEASE_TARGET="$(version_tag "$RUNTIME_PIN_TAG")"
		core_progress_log "info" "pinned core release: $RELEASE_TARGET"
		syslog_service_event "core release pinned to $RELEASE_TARGET (asset=$ASSET_NAME)"
	else
		core_progress_log "warn" "unpinned core update: trust root is GitHub releases/latest"
		syslog_service_event "WARNING unpinned core update via releases/latest (asset=$ASSET_NAME)"
	fi

	RELEASE_URL="$(release_api_url "$CORE_REPOSITORY" "$RELEASE_TARGET")"

	core_progress_log "info" "fetch release metadata: $RELEASE_URL"
	if ! download_file "$RELEASE_URL" "$RELEASE_FILE"; then
		core_install_error "release_fetch_failed" "failed to fetch OxiDNS release metadata" "download_metadata" "repository=$CORE_REPOSITORY release=$RELEASE_TARGET url=$RELEASE_URL; ${DOWNLOAD_ERROR:-unknown download error}"
		return 1
	fi
	core_progress_command "jsonfilter release metadata for $ASSET_NAME"
	set +e
	select_release_asset "$RELEASE_FILE" "$ASSET_NAME"
	SELECT_RELEASE_RC="$?"
	set -e
	if [ "$SELECT_RELEASE_RC" -ne 0 ]; then
		if [ "$SELECT_RELEASE_RC" -eq 2 ]; then
			SELECT_RELEASE_DETAIL="jsonfilter is not installed or unavailable; wanted asset=$ASSET_NAME repository=$CORE_REPOSITORY release=$RELEASE_TARGET"
		else
			SELECT_RELEASE_DETAIL="wanted asset=$ASSET_NAME repository=$CORE_REPOSITORY release=$RELEASE_TARGET"
		fi
		core_install_error "release_asset_not_found" "selected OxiDNS release does not contain the required archive" "select_release_asset" "$SELECT_RELEASE_DETAIL"
		return 1
	fi
	core_progress_log "success" "selected release=$SELECT_TAG asset=$SELECT_ASSET_NAME size=${SELECT_SIZE:-unknown}"
	if ! valid_sha256 "$SELECT_SHA256"; then
		core_install_error "release_digest_missing" "selected OxiDNS release asset does not include a valid SHA256 digest" "verify_release_digest" "asset=$SELECT_ASSET_NAME digest=${SELECT_SHA256:-missing}"
		return 1
	fi
	# T1: the firmware pin is authoritative. A pinned tag whose asset digest
	# drifted (e.g. a rewritten release) is rejected before any bytes are
	# downloaded from the mutable API response.
	if [ "$POLICY_RC" -eq 0 ] && [ "$SELECT_SHA256" != "$RUNTIME_PIN_SHA256" ]; then
		core_install_error "release_pin_mismatch" "core asset digest does not match the firmware runtime pin" "verify_runtime_pin" "asset=$SELECT_ASSET_NAME release=$SELECT_SHA256 pin=$RUNTIME_PIN_SHA256"
		syslog_service_event "BLOCKED core asset digest/pin mismatch: $SELECT_ASSET_NAME"
		return 1
	fi
	core_progress_log "info" "download archive: $SELECT_URL"
	if ! download_file "$SELECT_URL" "$ARCHIVE_FILE"; then
		core_install_error "core_download_failed" "failed to download OxiDNS core archive" "download_archive" "asset=$SELECT_ASSET_NAME url=$SELECT_URL; ${DOWNLOAD_ERROR:-unknown download error}"
		return 1
	fi

	core_progress_command "sha256sum $ARCHIVE_FILE"
	ACTUAL_SHA256="$(sha256_file "$ARCHIVE_FILE" || true)"
	if [ -z "$ACTUAL_SHA256" ] || [ "$ACTUAL_SHA256" != "$SELECT_SHA256" ]; then
		core_install_error "core_checksum_failed" "OxiDNS core archive SHA256 does not match the release digest" "verify_checksum" "asset=$SELECT_ASSET_NAME expected=$SELECT_SHA256 actual=${ACTUAL_SHA256:-missing}"
		return 1
	fi
	core_progress_log "success" "checksum verified: $ACTUAL_SHA256"
	core_progress_command "tar -tzf $ARCHIVE_FILE"
	if ! validate_safe_archive "$ARCHIVE_FILE"; then
		core_install_error "core_archive_unsafe" "OxiDNS core archive contains unsafe paths or links" "validate_archive" "asset=$SELECT_ASSET_NAME"
		return 1
	fi

	mkdir -p "$UNPACK_DIR"
	TAR_OUT="$(mktemp "$TMP_ROOT/oxidns-tar.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary tar output file"
		return 1
	}
	core_progress_command "tar -xzf $ARCHIVE_FILE -C $UNPACK_DIR"
	if ! tar -xzf "$ARCHIVE_FILE" -C "$UNPACK_DIR" >"$TAR_OUT" 2>&1; then
		TAR_DETAIL="$(read_error_detail_file "$TAR_OUT" 2>/dev/null || true)"
		rm -f "$TAR_OUT"
		core_install_error "core_unpack_failed" "failed to unpack OxiDNS core archive" "unpack_archive" "${TAR_DETAIL:-tar extraction failed}"
		return 1
	fi
	rm -f "$TAR_OUT"
	if [ ! -f "$UNPACK_DIR/oxidns" ]; then
		core_install_error "core_archive_invalid" "OxiDNS core archive does not contain an oxidns binary" "install_files" "asset=$SELECT_ASSET_NAME"
		return 1
	fi
	core_progress_log "success" "archive unpacked"

	CONFIG_TMP=""
	if [ ! -e "$CONFIG_PATH" ]; then
		if [ ! -f "$UNPACK_DIR/config.yaml" ]; then
			core_install_error "core_archive_invalid" "OxiDNS core archive does not contain config.yaml" "install_files" "asset=$SELECT_ASSET_NAME"
			return 1
		fi
		CONFIG_TMP="$CORE_TMP_DIR/config.yaml.openwrt"
		core_progress_command "adapt config.yaml for OpenWrt defaults"
		if ! write_openwrt_default_config "$UNPACK_DIR/config.yaml" "$CONFIG_TMP"; then
			core_install_error "default_config_unsupported" "release config.yaml cannot be adapted for OpenWrt defaults" "install_files" "config=$UNPACK_DIR/config.yaml"
			return 1
		fi
	fi

	SERVICE_RESTART="not_requested"
	SERVICE_WAS_RUNNING=0
	if service_running; then SERVICE_WAS_RUNNING=1; fi
	INIT="$(init_script)"
	if [ "$SERVICE_WAS_RUNNING" = "1" ] && [ -x "$INIT" ]; then
		core_progress_command "$INIT stop"
		SERVICE_OUT="$(mktemp "$TMP_ROOT/oxidns-service.XXXXXX")" || {
			core_install_error "mktemp_unavailable" "cannot create a temporary service output file" "restart_service"
			return 1
		}
		if ! run_init_action "$INIT" stop >"$SERVICE_OUT" 2>&1; then
			MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
			rm -f "$SERVICE_OUT"
			core_install_error "service_stop_failed" "core was not replaced because the service could not be stopped" "stop_service" "${MSG:-service stop failed}"
			return 1
		fi
		rm -f "$SERVICE_OUT"
	fi

	# R1: snapshot everything that is about to be replaced.
	if ! backup_core_files; then
		core_install_error "core_backup_failed" "cannot back up the current core before replacement" "backup_core" "dir=$CORE_TMP_DIR"
		return 1
	fi
	# R4: helper to bring the pre-existing service back after any rollback.
	# The service was stopped above only when it was running beforehand, so
	# restoring it here keeps release installs consistent with the upload path.
	restore_service_after_rollback() {
		if [ "$SERVICE_WAS_RUNNING" = "1" ] && [ -x "$INIT" ]; then
			"$INIT" start >/dev/null 2>&1 || true
		fi
	}

	core_progress_command "install core files"
	if ! install_core_files "$UNPACK_DIR"; then
		restore_core_files || true
		restore_service_after_rollback
		core_install_error "core_install_failed" "failed to install the new core files; previous core restored" "install_files" "asset=$SELECT_ASSET_NAME"
		return 1
	fi

	if [ -n "$CONFIG_TMP" ]; then
		core_progress_command "install default config to $CONFIG_PATH"
		if ! mkdir -p "$(dirname "$CONFIG_PATH")" || ! mv "$CONFIG_TMP" "$CONFIG_PATH"; then
			restore_core_files || true
			restore_service_after_rollback
			core_install_error "config_install_failed" "failed to install the default configuration; previous core restored" "install_files" "config=$CONFIG_PATH"
			return 1
		fi
		CORE_CONFIG_WAS_INSTALLED=1
	elif [ -f "$UNPACK_DIR/config.yaml" ]; then
		core_progress_command "copy config example to $WORKING_DIR/config.yaml.example"
		cp "$UNPACK_DIR/config.yaml" "$WORKING_DIR/config.yaml.example" 2>/dev/null || true
	fi

	CONFIG_CHECK_OK=0
	core_progress_command "$OXIDNS_BIN check -c $CONFIG_PATH -d $WORKING_DIR"
	if CONFIG_CHECK_OUTPUT="$(validate_config_file "$CONFIG_PATH" 2>&1)"; then
		CONFIG_CHECK_OK=1
		core_progress_log "success" "$CONFIG_CHECK_OUTPUT"
	else
		CONFIG_CHECK_OUTPUT="${CONFIG_CHECK_OUTPUT:-configuration check failed}"
		core_progress_log "error" "$CONFIG_CHECK_OUTPUT"
		# R1: never report success when the new core cannot load the config.
		# R4: also restart the previously running service after restoring.
		restore_core_files || true
		restore_service_after_rollback
		core_install_error "config_check_failed" "the new core failed the configuration check; previous core restored" "config_check" "${CONFIG_CHECK_OUTPUT:-config check failed}"
		return 1
	fi
	if [ "$SERVICE_WAS_RUNNING" = "1" ] && [ -x "$INIT" ]; then
		SERVICE_OUT="$(mktemp "$TMP_ROOT/oxidns-service.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary service output file"
		return 1
	}
		core_progress_command "$INIT start"
		if "$INIT" start >"$SERVICE_OUT" 2>&1; then
			SERVICE_RESTART="requested"
			core_progress_log "success" "service restarted"
		else
			MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
			rm -f "$SERVICE_OUT"
			restore_core_files || true
			if [ -x "$INIT" ]; then
				"$INIT" start >/dev/null 2>&1 || true
			fi
			core_install_error "service_restart_failed" "the new core failed to restart; previous core restored" "restart_service" "${MSG:-service restart failed}"
			return 1
		fi
		rm -f "$SERVICE_OUT"
	fi

	rm -rf "$CORE_TMP_DIR"
	core_progress_log "success" "core $ACTION completed: version=$SELECT_TAG bundle=$REQUEST_BUNDLE target=$RUST_TARGET"
	printf '{"ok":true,"action":'
	json_string "$ACTION"
	printf ',"version":'
	json_string "$SELECT_TAG"
	printf ',"bundle":'
	json_string "$REQUEST_BUNDLE"
	printf ',"target":'
	json_string "$RUST_TARGET"
	printf ',"asset":'
	json_string "$SELECT_ASSET_NAME"
	printf ',"binary_path":'
	json_string "$OXIDNS_BIN"
	printf ',"webui_path":'
	json_string "$WEBUI_DIR"
	printf ',"service_restart":'
	json_string "$SERVICE_RESTART"
	printf ',"config_check":{"ok":'
	json_bool "$CONFIG_CHECK_OK"
	printf ',"message":'
	json_string "$CONFIG_CHECK_OUTPUT"
	printf '}}\n'
}

emit_core_install_locked() {
	load_settings
	core_progress_reset "install OxiDNS core"
	if [ -x "$OXIDNS_BIN" ]; then
		core_progress_log "error" "core already installed"
		json_error "core_already_installed" "OxiDNS core is already installed; use repair reinstall instead"
		return 1
	fi
	install_core_from_release install latest "$CORE_BUNDLE"
}

emit_core_install() {
	run_with_core_lock emit_core_install_locked
}

emit_core_reinstall_locked() {
	load_settings
	core_progress_reset "repair reinstall OxiDNS core"
	BUILD_JSON="$(build_info_json)"
	CURRENT_VERSION="$(json_value_from_string version "$BUILD_JSON")"
	CURRENT_BUNDLE="$(json_value_from_string bundle "$BUILD_JSON")"
	if [ ! -x "$OXIDNS_BIN" ] || [ -z "$CURRENT_VERSION" ]; then
		core_progress_log "error" "core is not installed or cannot report its version"
		json_error "core_not_installed" "OxiDNS core is not installed or cannot report its version"
		return 1
	fi
	core_progress_log "info" "current_version=$CURRENT_VERSION current_bundle=${CURRENT_BUNDLE:-$CORE_BUNDLE}"
	[ -n "$CURRENT_BUNDLE" ] || CURRENT_BUNDLE="$CORE_BUNDLE"
	install_core_from_release reinstall "$(version_tag "$CURRENT_VERSION")" "$CURRENT_BUNDLE"
}

emit_core_reinstall() {
	run_with_core_lock emit_core_reinstall_locked
}

emit_core_update_check() {
	load_settings
	require_download_transport || return 1
	require_commands mktemp || return 1
	PROGRESS_LOG_FILE="$CORE_PROGRESS_DIR/core-check.log"
	core_progress_reset "check OxiDNS core updates"

	if ! valid_repo_slug "$CORE_REPOSITORY"; then
		json_error "invalid_core_repository" "core_repository must use owner/repo format"
		return 1
	fi

	BUILD_JSON="$(build_info_json)"
	CURRENT_VERSION="$(json_value_from_string version "$BUILD_JSON")"
	if [ -z "$CURRENT_VERSION" ]; then
		json_error "core_not_installed" "OxiDNS core is not installed or cannot report its version"
		return 1
	fi

	if ! RUST_TARGET="$(detect_rust_target 2>/dev/null)" || ! rust_target_is_published "$RUST_TARGET"; then
		json_error "unsupported_target" "current CPU architecture does not match a published OxiDNS Linux musl release"
		return 1
	fi
	if ! ASSET_NAME="$(asset_name_for_bundle "$CORE_BUNDLE" "$RUST_TARGET")"; then
		json_error "unsupported_core_bundle" "core bundle must be one of full, standard, minimal"
		return 1
	fi

	# T1: the check path must obey the same runtime-pin trust policy as the
	# install path. Otherwise a pinned deployment (ALLOW_UNPINNED_RELEASE=0)
	# would query releases/latest and advertise an update that update can
	# never install. Mirror runtime_pin_policy from install_core_from_release:
	#   rc=2 -> no pin and no opt-in: do not query latest at all
	#   rc=0 -> pinned: check the pinned tag, not the mutable latest pointer
	#   rc=1 -> explicit opt-in without pin: keep the latest behaviour
	POLICY_RC=0
	runtime_pin_policy core || POLICY_RC=$?
	if [ "$POLICY_RC" -eq 2 ]; then
		printf '{"ok":true'
		printf ',"current_version":'
		json_string "$CURRENT_VERSION"
		printf ',"latest_version":'
		json_string ""
		printf ',"update_available":false'
		printf ',"update_check":"disabled_by_pin_policy"'
		printf ',"reason":'
		json_string "core updates are pinned by firmware; set allow_unpinned_release=1 to enable latest checks"
		printf ',"repository":'
		json_string "$CORE_REPOSITORY"
		printf ',"bundle":'
		json_string "$CORE_BUNDLE"
		printf ',"target":'
		json_string "$RUST_TARGET"
		printf '}\n'
		core_progress_log "info" "update check disabled by runtime pin policy"
		return 0
	fi
	CHECK_RELEASE="latest"
	if [ "$POLICY_RC" -eq 0 ]; then
		CHECK_RELEASE="$(version_tag "$RUNTIME_PIN_TAG")"
		core_progress_log "info" "pinned update check: $CHECK_RELEASE"
	fi

	RELEASE_URL="$(release_api_url "$CORE_REPOSITORY" "$CHECK_RELEASE")"
	RELEASE_FILE="$(mktemp "$TMP_ROOT/oxidns-update-check.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary release metadata file"
		return 1
	}
	if ! download_file "$RELEASE_URL" "$RELEASE_FILE"; then
		rm -f "$RELEASE_FILE"
		json_detailed_error "release_fetch_failed" "failed to fetch OxiDNS release metadata" "download_metadata" "repository=$CORE_REPOSITORY url=$RELEASE_URL; ${DOWNLOAD_ERROR:-unknown download error}"
		return 1
	fi
	set +e
	select_release_asset "$RELEASE_FILE" "$ASSET_NAME"
	SELECT_RC="$?"
	set -e
	rm -f "$RELEASE_FILE"
	if [ "$SELECT_RC" -ne 0 ]; then
		json_detailed_error "release_asset_not_found" "latest release does not contain the required archive" "select_release_asset" "wanted asset=$ASSET_NAME repository=$CORE_REPOSITORY"
		return 1
	fi

	LATEST_VERSION="$(version_tag "$SELECT_TAG")"
	CURRENT_TAG="$(version_tag "$CURRENT_VERSION")"
	VERSION_ORDER="$(version_cmp "$LATEST_VERSION" "$CURRENT_TAG")"
	UPDATE_AVAILABLE=0
	if [ "$VERSION_ORDER" = "1" ]; then
		UPDATE_AVAILABLE=1
	fi

	printf '{"ok":true'
	printf ',"current_version":'
	json_string "$CURRENT_VERSION"
	printf ',"latest_version":'
	json_string "$LATEST_VERSION"
	printf ',"update_available":'
	json_bool "$UPDATE_AVAILABLE"
	printf ',"update_check":'
	if [ "$POLICY_RC" -eq 0 ]; then
		json_string "pinned"
	else
		json_string "latest"
	fi
	printf ',"repository":'
	json_string "$CORE_REPOSITORY"
	printf ',"bundle":'
	json_string "$CORE_BUNDLE"
	printf ',"target":'
	json_string "$RUST_TARGET"
	printf ',"asset":'
	json_string "$SELECT_ASSET_NAME"
	printf ',"asset_size":'
	json_string "$SELECT_SIZE"
	printf '}\n'
}

emit_core_update_locked() {
	load_settings
	core_progress_reset "update OxiDNS core"
	if [ ! -x "$OXIDNS_BIN" ]; then
		core_progress_log "error" "core is not installed"
		json_error "core_not_installed" "OxiDNS core is not installed; use install instead of update"
		return 1
	fi
	core_progress_log "info" "updating OxiDNS core to latest release"
	install_core_from_release update latest "$CORE_BUNDLE"
}

emit_core_update() {
	run_with_core_lock emit_core_update_locked
}

upload_core_error() {
	ERROR_CODE="$1"
	ERROR_MESSAGE="$2"
	ERROR_STAGE="${3:-}"
	ERROR_DETAIL="${4:-}"
	rm -rf "${CORE_TMP_DIR:-}" 2>/dev/null || true
	# S1: only ever remove a path that still passes the strict upload check.
	if [ -n "${UPLOAD_PATH:-}" ] && valid_upload_path "$UPLOAD_PATH"; then
		rm -f "$UPLOAD_PATH" 2>/dev/null || true
	fi
	core_progress_log "error" "$ERROR_CODE: $ERROR_MESSAGE"
	[ -n "$ERROR_STAGE" ] && core_progress_log "error" "stage=$ERROR_STAGE"
	[ -n "$ERROR_DETAIL" ] && core_progress_log "error" "$ERROR_DETAIL"
	json_detailed_error "$ERROR_CODE" "$ERROR_MESSAGE" "$ERROR_STAGE" "$ERROR_DETAIL"
	return 1
}

# S1: strip the exact prefix, then require a single safe basename. A shell
# case of /tmp/oxidns-core-upload-* also matches paths containing '/', so
# "../" traversal from cgi-io uploads was possible.
UPLOAD_PREFIX="/tmp/oxidns-core-upload-"
valid_upload_path() {
	UPLOAD_VALUE="$1"
	[ -n "$UPLOAD_VALUE" ] || return 1
	case "$UPLOAD_VALUE" in
		"$UPLOAD_PREFIX"*) ;;
		*) return 1 ;;
	esac
	SUFFIX="${UPLOAD_VALUE#"$UPLOAD_PREFIX"}"
	[ -n "$SUFFIX" ] || return 1
	case "$SUFFIX" in
		-*) return 1 ;;
	esac
	case "$SUFFIX" in
		*'/'*|*'..'*|*'*'*|*'?'*|*'['*|*']'*) return 1 ;;
	esac
	if printf '%s' "$SUFFIX" | grep -q '[[:cntrl:]]'; then
		return 1
	fi
	# Reject a symlinked parent directory as well as a symlinked upload file.
	UPLOAD_PARENT="$(dirname "$UPLOAD_VALUE" 2>/dev/null || printf '')"
	[ "$UPLOAD_PARENT" = "/tmp" ] || return 1
	[ ! -L "$UPLOAD_PARENT" ] || return 1
	[ -f "$UPLOAD_VALUE" ] && [ ! -L "$UPLOAD_VALUE" ] || return 1
	return 0
}

# S2: static validation only. NEVER execute an uploaded binary as root during
# validation or reporting; service restart is the only intended execution.
#
# The ELF magic is compared with `dd | cmp` against a 4-byte reference file
# rather than parsed out of `od -An -tx1` output. OpenWrt 25.12 ships a busybox
# that does not build the od or base64 applets and this package does not depend
# on coreutils-od, so the previous implementation read an empty MAGIC string on
# every stock image and rejected every upload with "not an ELF binary".
# `dd` and `cmp` are part of the base image and always available.
validate_uploaded_binary() {
	BIN="$1"
	[ -f "$BIN" ] && [ ! -L "$BIN" ] || return 1
	ELF_REF="$(mktemp "$TMP_ROOT/oxidns-elf-magic.XXXXXX" 2>/dev/null)" || return 1
	if ! printf '\177ELF' > "$ELF_REF" 2>/dev/null; then
		rm -f "$ELF_REF"
		return 1
	fi
	if dd if="$BIN" bs=4 count=1 2>/dev/null | cmp -s - "$ELF_REF"; then
		rm -f "$ELF_REF"
		return 0
	fi
	rm -f "$ELF_REF"
	return 1
}

# T2: an uploaded core is executed as root. When the firmware ships a runtime
# pin with core.binary_sha256, the unpacked ELF must match it byte-for-byte.
# Format-2 manifests also pin the exact release archive (core.targets.<key>.sha256)
# for every published architecture, so an archive upload whose bytes match that
# target's pinned archive is an equally strong, supplier-controlled trust root
# on targets where no standalone binary digest is published. Only archives that
# already passed validate_safe_archive reach this check. No pin => fail closed
# for upload (the opt-in allow_core_upload alone is not sufficient).
validate_uploaded_core_pin() {
	BIN="$1"
	PIN_ARCHIVE_PATH="${2:-}"
	PIN_UPLOAD_KIND="${3:-binary}"
	UPLOAD_BIN_SHA="$(sha256_file "$BIN" 2>/dev/null || true)"
	if ! valid_sha256 "$UPLOAD_BIN_SHA"; then
		syslog_service_event "BLOCKED core upload: cannot compute binary sha256"
		return 1
	fi
	UPLOAD_TARGET="$(detect_rust_target 2>/dev/null || true)"
	if [ -z "$UPLOAD_TARGET" ]; then
		syslog_service_event "BLOCKED core upload: unsupported CPU architecture (sha=$UPLOAD_BIN_SHA)"
		return 1
	fi
	PIN_BIN_SHA="$(runtime_pin_core_field binary_sha256 "$UPLOAD_TARGET" || true)"
	if valid_sha256 "$PIN_BIN_SHA" && [ "$UPLOAD_BIN_SHA" = "$PIN_BIN_SHA" ]; then
		syslog_service_event "core upload accepted: binary sha256 $UPLOAD_BIN_SHA matches firmware pin"
		return 0
	fi
	if [ "$PIN_UPLOAD_KIND" = "archive" ] && valid_upload_path "$PIN_ARCHIVE_PATH"; then
		UPLOAD_ARCHIVE_SHA="$(sha256_file "$PIN_ARCHIVE_PATH" 2>/dev/null || true)"
		PIN_ARCHIVE_SHA="$(runtime_pin_core_field sha256 "$UPLOAD_TARGET" || true)"
		if valid_sha256 "$UPLOAD_ARCHIVE_SHA" && valid_sha256 "$PIN_ARCHIVE_SHA" &&
			[ "$UPLOAD_ARCHIVE_SHA" = "$PIN_ARCHIVE_SHA" ]; then
			syslog_service_event "core upload accepted: archive sha256 $UPLOAD_ARCHIVE_SHA matches firmware pin for $UPLOAD_TARGET"
			return 0
		fi
	fi
	syslog_service_event "BLOCKED core upload: binary sha256 $UPLOAD_BIN_SHA does not match firmware pin for target $UPLOAD_TARGET"
	return 1
}

# Optional plain-text metadata inside an uploaded archive. Absent/invalid
# metadata is reported as "unknown" instead of executing the binary.
uploaded_metadata_value() {
	UNPACK_DIR="$1"
	FIELD="$2"
	META_FILE=""
	case "$FIELD" in
		VERSION) META_FILE="$UNPACK_DIR/VERSION" ;;
		BUNDLE) META_FILE="$UNPACK_DIR/BUNDLE" ;;
		*) return 0 ;;
	esac
	if [ -f "$META_FILE" ] && [ ! -L "$META_FILE" ]; then
		VALUE="$(sed -n '1p' "$META_FILE" 2>/dev/null | cut -c1-128)"
		case "$VALUE" in
			''|*[!A-Za-z0-9._+-]*) return 0 ;;
		esac
		printf '%s' "$VALUE"
	fi
	return 0
}

install_uploaded_core_from_unpack() {
	UPLOAD_KIND="$1"
	UNPACK_DIR="$2"
	HAS_WEBUI=0
	CONFIG_CHECK_OK=0
	CONFIG_CHECK_OUTPUT=""
	SERVICE_RESTART="not_requested"

	if [ ! -f "$UNPACK_DIR/oxidns" ]; then
		upload_core_error "uploaded_core_invalid" "uploaded archive does not contain an oxidns binary" "validate_uploaded_core" "expected file: oxidns"
		return 1
	fi
	core_progress_command "validate uploaded oxidns binary"
	if ! validate_uploaded_binary "$UNPACK_DIR/oxidns"; then
		upload_core_error "uploaded_core_invalid" "uploaded oxidns file is not a static ELF binary" "validate_uploaded_core" "only the ELF magic header is checked; the binary is never executed during validation"
		return 1
	fi
	core_progress_log "success" "uploaded binary passed static ELF validation (not executed)"

	# T2: root executes this binary after install. Require it to match the
	# firmware's supplier-controlled pin before any files are replaced.
	if ! validate_uploaded_core_pin "$UNPACK_DIR/oxidns" "${3:-}" "$UPLOAD_KIND"; then
		upload_core_error "upload_pin_mismatch" "uploaded core does not match the firmware runtime pin; install aborted" "verify_runtime_pin" "pins=$RUNTIME_PINS_FILE"
		return 1
	fi
	core_progress_log "success" "uploaded core binary matches firmware runtime pin"

	CONFIG_TMP=""
	if [ ! -e "$CONFIG_PATH" ] && [ -f "$UNPACK_DIR/config.yaml" ]; then
		CONFIG_TMP="$CORE_TMP_DIR/config.yaml.openwrt"
		core_progress_command "adapt uploaded config.yaml for OpenWrt defaults"
		if ! write_openwrt_default_config "$UNPACK_DIR/config.yaml" "$CONFIG_TMP"; then
			upload_core_error "default_config_unsupported" "uploaded config.yaml cannot be adapted for OpenWrt defaults" "install_files" "config=$UNPACK_DIR/config.yaml"
			return 1
		fi
	fi

	SERVICE_WAS_RUNNING=0
	if service_running; then SERVICE_WAS_RUNNING=1; fi
	INIT="$(init_script)"
	if [ "$SERVICE_WAS_RUNNING" = "1" ] && [ -x "$INIT" ]; then
		core_progress_command "$INIT stop"
		SERVICE_OUT="$(mktemp "$TMP_ROOT/oxidns-service.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary service output file"
		return 1
	}
		if ! run_init_action "$INIT" stop >"$SERVICE_OUT" 2>&1; then
			MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
			rm -f "$SERVICE_OUT"
			upload_core_error "service_stop_failed" "core was not replaced because the service could not be stopped" "stop_service" "${MSG:-service stop failed}"
			return 1
		fi
		rm -f "$SERVICE_OUT"
	fi

	if ! backup_core_files; then
		upload_core_error "core_backup_failed" "cannot back up the current core before replacement" "backup_core" "dir=$CORE_TMP_DIR"
		return 1
	fi
	core_progress_command "install core files"
	if ! install_core_files "$UNPACK_DIR"; then
		restore_core_files || true
		upload_core_error "core_install_failed" "failed to install the uploaded core; previous core restored" "install_files" "kind=$UPLOAD_KIND"
		return 1
	fi
	HAS_WEBUI="$CORE_WEBUI_INSTALLED"

	if [ -n "$CONFIG_TMP" ]; then
		core_progress_command "install default config to $CONFIG_PATH"
		if ! mkdir -p "$(dirname "$CONFIG_PATH")" || ! mv "$CONFIG_TMP" "$CONFIG_PATH"; then
			restore_core_files || true
			upload_core_error "config_install_failed" "failed to install the default configuration; previous core restored" "install_files" "config=$CONFIG_PATH"
			return 1
		fi
		CORE_CONFIG_WAS_INSTALLED=1
	elif [ -f "$UNPACK_DIR/config.yaml" ]; then
		core_progress_command "copy config example to $WORKING_DIR/config.yaml.example"
		cp "$UNPACK_DIR/config.yaml" "$WORKING_DIR/config.yaml.example" 2>/dev/null || true
	fi

	if [ -e "$CONFIG_PATH" ]; then
		core_progress_command "$OXIDNS_BIN check -c $CONFIG_PATH -d $WORKING_DIR"
		if CONFIG_CHECK_OUTPUT="$(validate_config_file "$CONFIG_PATH" 2>&1)"; then
			CONFIG_CHECK_OK=1
			core_progress_log "success" "$CONFIG_CHECK_OUTPUT"
		else
			CONFIG_CHECK_OUTPUT="${CONFIG_CHECK_OUTPUT:-configuration check failed}"
			core_progress_log "error" "$CONFIG_CHECK_OUTPUT"
			restore_core_files || true
			if [ "$SERVICE_WAS_RUNNING" = "1" ] && [ -x "$INIT" ]; then
				"$INIT" start >/dev/null 2>&1 || true
			fi
			upload_core_error "config_check_failed" "the uploaded core failed the configuration check; previous core restored" "config_check" "$CONFIG_CHECK_OUTPUT"
			return 1
		fi
	else
		CONFIG_CHECK_OUTPUT="configuration file is not installed"
		core_progress_log "error" "$CONFIG_CHECK_OUTPUT"
	fi

	if [ "$SERVICE_WAS_RUNNING" = "1" ] && [ -x "$INIT" ]; then
		SERVICE_OUT="$(mktemp "$TMP_ROOT/oxidns-service.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary service output file"
		return 1
	}
		core_progress_command "$INIT start"
		if "$INIT" start >"$SERVICE_OUT" 2>&1; then
			SERVICE_RESTART="requested"
			core_progress_log "success" "service restarted"
		else
			MSG="$(read_error_detail_file "$SERVICE_OUT" 2>/dev/null || true)"
			rm -f "$SERVICE_OUT"
			restore_core_files || true
			"$INIT" start >/dev/null 2>&1 || true
			upload_core_error "service_restart_failed" "core installed, but service restart failed; previous core restored" "restart_service" "${MSG:-service restart failed}"
			return 1
		fi
		rm -f "$SERVICE_OUT"
	fi

	# S2: read optional plain-text metadata; otherwise report "unknown".
	# Never call build-info on the uploaded binary here.
	VERSION="$(uploaded_metadata_value "$UNPACK_DIR" VERSION)"
	BUNDLE="$(uploaded_metadata_value "$UNPACK_DIR" BUNDLE)"
	[ -n "$VERSION" ] || VERSION="unknown"
	[ -n "$BUNDLE" ] || BUNDLE="unknown"
	if [ -n "${UPLOAD_PATH:-}" ] && valid_upload_path "$UPLOAD_PATH"; then
		rm -f "$UPLOAD_PATH" 2>/dev/null || true
	fi
	rm -rf "$CORE_TMP_DIR"
	core_progress_log "success" "uploaded core installed: version=${VERSION:-unknown} bundle=${BUNDLE:-unknown}"
	printf '{"ok":true,"action":"upload_install","kind":'
	json_string "$UPLOAD_KIND"
	printf ',"version":'
	json_string "$VERSION"
	printf ',"bundle":'
	json_string "$BUNDLE"
	printf ',"binary_path":'
	json_string "$OXIDNS_BIN"
	printf ',"webui_installed":'
	json_bool "$HAS_WEBUI"
	printf ',"webui_path":'
	json_string "$WEBUI_DIR"
	printf ',"service_restart":'
	json_string "$SERVICE_RESTART"
	printf ',"config_check":{"ok":'
	json_bool "$CONFIG_CHECK_OK"
	printf ',"message":'
	json_string "$CONFIG_CHECK_OUTPUT"
	printf '}}\n'
}

emit_core_upload_install_locked() {
	load_settings
	core_progress_reset "install uploaded OxiDNS core"
	INPUT="$(cat)"
	UPLOAD_PATH="$(input_value path "$INPUT")"
	core_progress_log "info" "uploaded_path=${UPLOAD_PATH:-missing}"

	# S2: default-deny. Enabling this grants root code execution from an
	# uploaded file, so it needs explicit UCI opt-in AND the separate ACL.
	if [ "$ALLOW_CORE_UPLOAD" != "1" ]; then
		json_detailed_error "core_upload_disabled" "core uploads are disabled; set allow_core_upload=1 and grant the core-upload ACL group" "validate_uploaded_core" "allow_core_upload=$ALLOW_CORE_UPLOAD"
		return 1
	fi
	# `od` is intentionally NOT required: OpenWrt 25.12's busybox has no od
	# applet, and the ELF magic check no longer needs it (dd + cmp instead).
	if ! require_commands tar mktemp sha256sum dd cmp; then
		return 1
	fi

	if ! valid_upload_path "$UPLOAD_PATH"; then
		core_progress_log "error" "invalid upload path"
		json_detailed_error "invalid_upload_path" "uploaded file must be a readable /tmp/oxidns-core-upload-* file" "validate_uploaded_core" "path=${UPLOAD_PATH:-missing}"
		return 1
	fi

	CORE_TMP_DIR="$(mktemp -d "$TMP_ROOT/oxidns-core-upload.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary upload work directory"
		return 1
	}
	UNPACK_DIR="$CORE_TMP_DIR/unpack"
	mkdir -p "$UNPACK_DIR"

	core_progress_command "tar -tzf $UPLOAD_PATH"
	if tar -tzf "$UPLOAD_PATH" >/dev/null 2>&1; then
		if ! validate_safe_archive "$UPLOAD_PATH"; then
			upload_core_error "uploaded_archive_unsafe" "uploaded archive contains unsafe paths or links" "validate_archive" "archive=$UPLOAD_PATH"
			return 1
		fi
		TAR_OUT="$(mktemp "$TMP_ROOT/oxidns-upload-tar.XXXXXX")" || {
		upload_core_error "mktemp_unavailable" "cannot create a temporary tar output file" "unpack_archive"
		return 1
	}
		core_progress_command "tar -xzf $UPLOAD_PATH -C $UNPACK_DIR"
		if ! tar -xzf "$UPLOAD_PATH" -C "$UNPACK_DIR" >"$TAR_OUT" 2>&1; then
			TAR_DETAIL="$(read_error_detail_file "$TAR_OUT" 2>/dev/null || true)"
			rm -f "$TAR_OUT"
			upload_core_error "uploaded_archive_unpack_failed" "failed to unpack uploaded OxiDNS archive" "unpack_archive" "${TAR_DETAIL:-tar extraction failed}"
			return 1
		fi
		rm -f "$TAR_OUT"
		install_uploaded_core_from_unpack "archive" "$UNPACK_DIR" "$UPLOAD_PATH"
		return $?
	fi

	core_progress_command "cp $UPLOAD_PATH $UNPACK_DIR/oxidns"
	if ! cp "$UPLOAD_PATH" "$UNPACK_DIR/oxidns"; then
		upload_core_error "upload_copy_failed" "cannot stage the uploaded binary" "validate_uploaded_core" "path=$UPLOAD_PATH"
		return 1
	fi
	install_uploaded_core_from_unpack "binary" "$UNPACK_DIR" "$UPLOAD_PATH"
}

emit_core_upload_install() {
	run_with_core_lock emit_core_upload_install_locked
}

emit_core_remove_locked() {
	INPUT="$(cat)"
	load_settings
	core_progress_reset "remove OxiDNS core"
	REMOVE_CONFIG="$(input_bool remove_config "$INPUT")"
	REMOVE_WORKDIR="$(input_bool remove_workdir "$INPUT")"
	CONFIG_REMOVED=0
	WORKDIR_REMOVED=0
	CONFIG_BACKUP=""

	if [ "$REMOVE_CONFIG" = "1" ] && ! safe_remove_config_path "$CONFIG_PATH"; then
		core_progress_log "error" "refusing unsafe config path: $CONFIG_PATH"
		json_detailed_error "unsafe_config_path" "refusing to delete unsafe configuration path" "remove_config" "config=$CONFIG_PATH"
		return 1
	fi
	if [ "$REMOVE_WORKDIR" = "1" ] && ! safe_remove_working_dir "$WORKING_DIR"; then
		core_progress_log "error" "refusing unsafe working directory: $WORKING_DIR"
		json_detailed_error "unsafe_working_dir" "refusing to delete unsafe working directory" "remove_working_dir" "working_dir=$WORKING_DIR"
		return 1
	fi
	if [ "$REMOVE_WORKDIR" = "1" ] && [ "$REMOVE_CONFIG" != "1" ] && path_is_under "$CONFIG_PATH" "$WORKING_DIR" && [ -e "$CONFIG_PATH" ]; then
		CONFIG_BACKUP="$(mktemp "$TMP_ROOT/oxidns-config-preserve.XXXXXX")" || {
		json_error "mktemp_unavailable" "cannot create a temporary config backup file"
		return 1
	}
		core_progress_command "preserve $CONFIG_PATH before removing $WORKING_DIR"
		if cp "$CONFIG_PATH" "$CONFIG_BACKUP" 2>/dev/null; then
			:
		else
			rm -f "$CONFIG_BACKUP"
			CONFIG_BACKUP=""
			core_progress_log "error" "failed to preserve config before removing working directory"
			json_detailed_error "config_preserve_failed" "failed to preserve configuration before removing working directory" "remove_working_dir" "config=$CONFIG_PATH working_dir=$WORKING_DIR"
			return 1
		fi
	fi

	INIT="$(init_script)"
	if [ -x "$INIT" ]; then
		core_progress_command "$INIT stop"
		"$INIT" stop >/dev/null 2>&1 || true
		core_progress_command "$INIT disable"
		"$INIT" disable >/dev/null 2>&1 || true
	fi
	core_progress_command "rm -f $OXIDNS_BIN"
	rm -f "$OXIDNS_BIN" || {
		json_detailed_error "core_remove_failed" "cannot remove the OxiDNS binary" "remove_binary" "path=$OXIDNS_BIN"
		return 1
	}
	core_progress_command "rm -rf $WEBUI_DIR"
	rm -rf "$WEBUI_DIR" || {
		json_detailed_error "core_remove_failed" "cannot remove the web UI" "remove_webui" "path=$WEBUI_DIR"
		return 1
	}
	# The init script links $WORKING_DIR/webui at $WEBUI_DIR so the core's own
	# updater writes into the served tree (upstream f37dbbd). Removing the core
	# must not leave that link dangling behind.
	UPGRADE_WEBUI_PATH="$WORKING_DIR/webui"
	if [ -L "$UPGRADE_WEBUI_PATH" ] && [ "$(readlink "$UPGRADE_WEBUI_PATH")" = "$WEBUI_DIR" ]; then
		core_progress_command "rm -f $UPGRADE_WEBUI_PATH"
		rm -f "$UPGRADE_WEBUI_PATH"
	fi
	core_progress_command "rm -rf $PERSIST_DIR"
	rm -rf "$PERSIST_DIR" || {
		json_detailed_error "core_remove_failed" "cannot remove the persistent core directory" "remove_persist" "path=$PERSIST_DIR"
		return 1
	}

	if [ "$REMOVE_CONFIG" = "1" ]; then
		core_progress_command "rm -f $CONFIG_PATH"
		rm -f "$CONFIG_PATH" || {
			json_detailed_error "core_remove_failed" "cannot remove the configuration file" "remove_config" "path=$CONFIG_PATH"
			return 1
		}
		CONFIG_REMOVED=1
	fi
	if [ "$REMOVE_WORKDIR" = "1" ]; then
		core_progress_command "rm -rf $WORKING_DIR"
		rm -rf "$WORKING_DIR" || {
			json_detailed_error "core_remove_failed" "cannot remove the working directory" "remove_workdir" "path=$WORKING_DIR"
			return 1
		}
		WORKDIR_REMOVED=1
	fi
	if [ -n "$CONFIG_BACKUP" ] && [ -f "$CONFIG_BACKUP" ]; then
		core_progress_command "restore preserved config to $CONFIG_PATH"
		if ! mkdir -p "$(dirname "$CONFIG_PATH")" || ! mv "$CONFIG_BACKUP" "$CONFIG_PATH"; then
			json_detailed_error "core_remove_failed" "cannot restore the preserved configuration" "restore_config" "path=$CONFIG_PATH"
			return 1
		fi
	fi
	core_progress_log "success" "core removed"
	printf '{"ok":true,"action":"remove","binary_path":'
	json_string "$OXIDNS_BIN"
	printf ',"webui_path":'
	json_string "$WEBUI_DIR"
	printf ',"config_path":'
	json_string "$CONFIG_PATH"
	printf ',"working_dir":'
	json_string "$WORKING_DIR"
	printf ',"config_removed":'
	json_bool "$CONFIG_REMOVED"
	printf ',"working_dir_removed":'
	json_bool "$WORKDIR_REMOVED"
	printf ',"config_preserved":'
	if [ "$CONFIG_REMOVED" = "1" ]; then json_bool 0; else json_bool 1; fi
	printf ',"working_dir_preserved":'
	if [ "$WORKDIR_REMOVED" = "1" ]; then json_bool 0; else json_bool 1; fi
	printf '}\n'
}

emit_core_remove() {
	run_with_core_lock emit_core_remove_locked
}


# Port the OxiDNS core actually listens on, read from its own config. The
# prewarm target must match it; the old fixed default (5333) did not match the
# config.yaml shipped in the image (listen ":5335") and warmed a closed port.
