#!/bin/sh
# Behaviour checks for the Geo download entry point.
#
# Geo data is a data channel. The defaults are GitHub releases/latest
# pointers: GitHub redirects them to the newest published release at fetch
# time, there is no release-API lookup, and no SHA-256 pin is required or
# verified. These checks run the real emit_geo_download() from rpcd against
# mocked dependencies and assert the URLs handed to the download job.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
RPCD="$REPO_DIR/root/usr/libexec/rpcd/luci.oxidns"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/nf-geo-latest.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

LATEST_IP="https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geoip.dat"
LATEST_SITE="https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geosite.dat"
CUSTOM_IP="https://example.org/geoip.dat"
CUSTOM_SITE="https://example.org/geosite.dat"
LEGACY_IP="https://github.com/NetForgeCN/v2ray-rules-dat/releases/download/202611280340/geoip.dat"
LEGACY_SITE="https://github.com/NetForgeCN/v2ray-rules-dat/releases/download/202611280340/geosite.dat"

fail() {
	printf 'FAIL: %s\n' "$*" >&2
	exit 1
}

printf '== shell syntax ==\n'
sh -n "$RPCD"
printf 'rpcd syntax OK\n'

# Pull just the two functions under test out of the real rpcd.
awk '/^emit_geo_download\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD" > "$TMP/emit.sh"
awk '/^run_geo_download_job\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD" > "$TMP/job.sh"
awk '/^geo_is_legacy_default\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD" > "$TMP/legacy.sh"
grep -q '^emit_geo_download()' "$TMP/emit.sh" || fail 'cannot extract emit_geo_download'
grep -q '^run_geo_download_job()' "$TMP/job.sh" || fail 'cannot extract run_geo_download_job'
grep -q '^geo_is_legacy_default()' "$TMP/legacy.sh" || fail 'cannot extract geo_is_legacy_default'

printf '== the defaults are releases/latest pointers ==\n'
grep -q "DEFAULT_GEOIP_URL=.*releases/latest/download/geoip.dat" "$RPCD" || \
	fail 'the GeoIP default is not a releases/latest pointer'
grep -q "DEFAULT_GEOSITE_URL=.*releases/latest/download/geosite.dat" "$RPCD" || \
	fail 'the GeoSite default is not a releases/latest pointer'
grep -q 'releases/download/\$DEFAULT_GEO_TAG' "$RPCD" && \
	fail 'the default URL is still built from a dated tag'
printf 'defaults OK\n'

printf '== the download path is API-free and digest-free ==\n'
grep -q 'geo_resolve_latest\|geo_apply_latest' "$TMP/emit.sh" && \
	fail 'emit_geo_download still queries the release API'
grep -q 'valid_sha256\|GEO_PIN\|sha256_file' "$TMP/emit.sh" && \
	fail 'emit_geo_download still performs SHA-256 work'
grep -q 'sha256_file\|valid_sha256' "$TMP/job.sh" && \
	fail 'the download job still verifies a digest'
grep -q 'GEO_MIN_BYTES' "$TMP/job.sh" || \
	fail 'the download job lost its truncated-payload guard'
printf 'download path OK\n'

# A runner with every external dependency mocked. The real emit_geo_download()
# is sourced, so the URLs it computes are the ones the job actually receives.
cat > "$TMP/runner.sh" <<'RUNNER'
#!/bin/sh
set -eu
unset GEOIP_SHA256 GEOSITE_SHA256
mkdir -p "$NF_RESULT"
GEO_LOCK_DIR="$NF_LOCK_DIR"
GEO_RUNNING_FILE="$NF_RUNNING_FILE"
GEO_PROGRESS_LOG="$NF_PROGRESS_LOG"
DEFAULT_GEOIP_URL="$NF_LATEST_IP"
DEFAULT_GEOSITE_URL="$NF_LATEST_SITE"
DEFAULT_GEO_DIR="$NF_GEO_DIR"
load_settings() {
	GEOIP_URL="$NF_IP_URL"
	GEOSITE_URL="$NF_SITE_URL"
	# The real migration helper: dated legacy UCI values become defaults.
	if geo_is_legacy_default "$GEOIP_URL" geoip.dat; then GEOIP_URL=""; fi
	if geo_is_legacy_default "$GEOSITE_URL" geosite.dat; then GEOSITE_URL=""; fi
	GEO_DIR="$NF_GEO_DIR"
}
geo_running() { return 1; }
json_error() { printf 'ERR %s %s\n' "$1" "$2" >&2; return 1; }
valid_geo_url() { case "$1" in http://*|https://*) return 0 ;; *) return 1 ;; esac; }
valid_geo_dir() { return 0; }
input_bool() { printf '1'; }
require_commands() { return 0; }
acquire_dir_lock() { mkdir -p "$1"; return 0; }
release_dir_lock() { return 0; }
require_download_transport() { return 0; }
prepare_core_progress_file() { return 0; }
core_progress_log() { :; }
geo_job_cleanup() { :; }
download_file() { printf '%s\n' "$1" >> "$NF_RESULT/api"; return 1; }
run_geo_download_job() {
	printf '%s\n' "$2" > "$NF_RESULT/ip"
	printf '%s\n' "$3" > "$NF_RESULT/site"
	printf '%s\n' "$1" > "$NF_RESULT/dir"
}
. "$NF_LEGACY"
. "$NF_EMIT"
printf '{"restart":true}' > "$NF_RESULT/input"
emit_geo_download < "$NF_RESULT/input"
wait "$GEO_CHILD_PID"
printf 'DONE\n'
RUNNER
sh -n "$TMP/runner.sh" || fail 'the mock runner has a syntax error'

run_case() {
	name="$1"; ip="$2"; site="$3"; want_ip="$4"; want_site="$5"
	dir="$TMP/$name"
	mkdir -p "$dir/result"
	env \
		NF_RESULT="$dir/result" \
		NF_LOCK_DIR="$dir/lock" \
		NF_RUNNING_FILE="$dir/geo.running" \
		NF_PROGRESS_LOG="$dir/geo-progress.log" \
		NF_GEO_DIR="$dir/geo" \
		NF_EMIT="$TMP/emit.sh" \
		NF_LEGACY="$TMP/legacy.sh" \
		NF_LATEST_IP="$LATEST_IP" \
		NF_LATEST_SITE="$LATEST_SITE" \
		NF_IP_URL="$ip" \
		NF_SITE_URL="$site" \
		sh "$TMP/runner.sh" > "$dir/out" 2> "$dir/err" || {
			cat "$dir/err" >&2
			fail "$name: emit_geo_download did not accept a request without a digest"
		}
	grep -q '"ok":true' "$dir/out" || fail "$name: no ok response"
	grep -q '^DONE$' "$dir/out" || fail "$name: the background job did not finish"
	[ -s "$dir/err" ] && { cat "$dir/err" >&2; fail "$name: unexpected stderr"; }
	[ -f "$dir/result/ip" ] || fail "$name: the job never received a GeoIP URL"
	[ -f "$dir/result/site" ] || fail "$name: the job never received a GeoSite URL"
	[ "$(cat "$dir/result/ip")" = "$want_ip" ] || \
		fail "$name: GeoIP URL is $(cat "$dir/result/ip")"
	[ "$(cat "$dir/result/site")" = "$want_site" ] || \
		fail "$name: GeoSite URL is $(cat "$dir/result/site")"
	[ ! -e "$dir/result/api" ] || \
		fail "$name: the download path unexpectedly fetched a URL outside the job"
	printf '%s OK\n' "$name"
}

printf '== both sides follow releases/latest ==\n'
run_case default '' '' "$LATEST_IP" "$LATEST_SITE"

printf '== a custom side keeps its URL, the other still follows latest ==\n'
run_case custom-ip "$CUSTOM_IP" '' "$CUSTOM_IP" "$LATEST_SITE"
run_case custom-site '' "$CUSTOM_SITE" "$LATEST_IP" "$CUSTOM_SITE"

printf '== the legacy-URL migration only matches dated defaults ==\n'
cat > "$TMP/legacy-check.sh" <<'CHECK'
#!/bin/sh
set -eu
. "$NF_LEGACY"
check() {
	if geo_is_legacy_default "$1" "$2"; then got=0; else got=1; fi
	[ "$got" = "$3" ] || {
		printf 'FAIL: %s (%s) expected rc %s, got %s\n' "$1" "$2" "$3" "$got" >&2
		exit 1
	}
}
BASE="https://github.com/NetForgeCN/v2ray-rules-dat/releases/download"
check "$BASE/202611280340/geoip.dat" geoip.dat 0
check "$BASE/202612080705/geosite.dat" geosite.dat 0
check "$NF_LATEST_IP" geoip.dat 1
check "$NF_LATEST_SITE" geosite.dat 1
check "$NF_CUSTOM_IP" geoip.dat 1
check "$BASE/202611280340/geoip.dat" geosite.dat 1
check "$BASE/2026112803/geoip.dat" geoip.dat 1
check "$BASE/abcdefghijkl/geoip.dat" geoip.dat 1
printf 'migration matcher OK\n'
CHECK
env NF_LEGACY="$TMP/legacy.sh" NF_LATEST_IP="$LATEST_IP" \
	NF_LATEST_SITE="$LATEST_SITE" NF_CUSTOM_IP="$CUSTOM_IP" \
	sh "$TMP/legacy-check.sh" || fail 'the legacy URL matcher is wrong'

printf '== dated legacy UCI values follow latest after a sysupgrade ==\n'
run_case legacy "$LEGACY_IP" "$LEGACY_SITE" "$LATEST_IP" "$LATEST_SITE"

printf '\nALL GEO LATEST CHECKS PASSED\n'
