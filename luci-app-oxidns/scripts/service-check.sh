#!/bin/sh

set -eu

REPO_DIR="$PWD"
SERVICE_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-service-check.XXXXXX")"
cleanup_service_test() {
	test_rc="$?"
	if [ "$test_rc" -ne 0 ]; then
		for diagnostic in result error events; do
			[ ! -f "$SERVICE_TEST_DIR/$diagnostic" ] || cat "$SERVICE_TEST_DIR/$diagnostic" >&2
		done
	fi
	rm -rf "$SERVICE_TEST_DIR"
}
trap cleanup_service_test EXIT
trap 'exit 1' HUP INT TERM
export REPO_DIR SERVICE_TEST_DIR
# Both the real init script and the rpcd backend source the shared credential
# loader. Point the fixtures at the repository copy so the tests exercise the
# same code path as a device instead of silently losing load_api_credentials.
export OXIDNS_AUTH_LIB="$REPO_DIR/root/usr/libexec/oxidns-auth"
export OXIDNS_RPCD_LIB_DIR="$REPO_DIR/root/usr/libexec/rpcd/oxidns-lib"
# The init script now bootstraps a credential pair before procd starts; keep
# the fixture entirely inside the test dir so no host /etc/oxidns is touched.
export OXIDNS_AUTH_FILE="$SERVICE_TEST_DIR/api-auth.env"
mkdir "$SERVICE_TEST_DIR/bin"
# The rule working copy holds only the operator's own allowlist; the
# dynamic_domain_set provider manages that file itself. Keep the fixture
# local so the service tests do not need /etc writes.
mkdir -p "$SERVICE_TEST_DIR/rules" \
	"$SERVICE_TEST_DIR/prewarm" "$SERVICE_TEST_DIR/work" "$SERVICE_TEST_DIR/webui"

# Model procd retaining the old instance until several state queries have passed.
# sleep advances a fake clock so timeout tests do not wait ten real seconds.
cat > "$SERVICE_TEST_DIR/bin/ubus" <<'EOF'
#!/bin/sh
set -eu
# Accept either `ubus -t 2 call service list ...` or a plain
# `ubus call service list ...`: only the query result matters here.
case "$*" in
	*call*service*list*) ;;
	*) echo "unexpected ubus invocation: $*" >&2; exit 1 ;;
esac
printf 'query\n' >> "$SERVICE_TEST_DIR/events"
case "$SERVICE_TEST_CASE" in
	query_failed) exit 1 ;;
	invalid_json) printf 'not JSON\n'; exit 0 ;;
	invalid_root) printf '[]\n'; exit 0 ;;
	invalid_shape) printf '{"oxidns":{"instances":null}}\n'; exit 0 ;;
	empty_service) printf '{"oxidns":{}}\n'; rm -f "$SERVICE_TEST_DIR/instance"; exit 0 ;;
	empty_instances) printf '{"oxidns":{"instances":{}}}\n'; rm -f "$SERVICE_TEST_DIR/instance"; exit 0 ;;
esac
query_count="$(cat "$SERVICE_TEST_DIR/query-count")"
query_count=$((query_count + 1))
printf '%s\n' "$query_count" > "$SERVICE_TEST_DIR/query-count"
if [ ! -f "$SERVICE_TEST_DIR/instance" ]; then
	printf '{}\n'
elif [ "$SERVICE_TEST_CASE" = timeout ] || [ "$query_count" -eq 1 ]; then
	printf '{"oxidns":{"instances":{"instance1":{"running":false},"instance2":{"running":true}}}}\n'
elif [ "$query_count" -eq 2 ]; then
	# running:false must not be mistaken for an instance that has been removed.
	printf '{"oxidns":{"instances":{"instance1":{"running":false}}}}\n'
else
	rm -f "$SERVICE_TEST_DIR/instance"
	printf '{}\n'
fi
EOF

# Minimal jsonfilter double for these service-list queries, including no-match
# exit status. Use a real jsonfilter when one is available on the test host.
if command -v jsonfilter >/dev/null 2>&1; then
	ln -s "$(command -v jsonfilter)" "$SERVICE_TEST_DIR/bin/jsonfilter"
else
	cat > "$SERVICE_TEST_DIR/bin/jsonfilter" <<'EOF'
#!/usr/bin/env node
const fs = require('fs');
try {
	let expression = null;
	let inputFile = null;
	let typeQuery = false;
	for (let i = 2; i < process.argv.length; i += 1) {
		const arg = process.argv[i];
		if (arg === '-e' || arg === '-t') {
			expression = process.argv[i + 1];
			if (arg === '-t') typeQuery = true;
			i += 1;
		}
		else if (arg === '-i') {
			inputFile = process.argv[i + 1];
			i += 1;
		}
	}
	if (!expression) throw new Error('jsonfilter stub: no expression');
	const value = JSON.parse(fs.readFileSync(inputFile || 0, 'utf8'));
	let matches;
	switch (expression) {
		case '@': matches = [value]; break;
		case '@.oxidns': matches = [value?.oxidns]; break;
		case '@.oxidns.instances': matches = [value?.oxidns?.instances]; break;
		case '@.oxidns.instances[*]':
			matches = Object.values(value?.oxidns?.instances || {}); break;
		default: {
			const wildcard = expression.match(/^@\.([a-z_.]+)\[\*\]\.([a-z_]+)$/);
			if (wildcard) {
				const [, container, field] = wildcard;
				let scope = value;
				for (const part of container.split('.'))
					scope = scope?.[part];
				matches = Object.values(scope || {}).map((item) => item?.[field]);
			} else if (/^@\.[a-z_.]+$/.test(expression)) {
				matches = [expression.slice(2).split('.').reduce((v, k) => v?.[k], value)];
			} else {
				throw new Error('Unexpected query: ' + expression);
			}
		}
	}
	matches = matches.filter(v => v !== undefined);
	if (!matches.length) process.exit(1);
	for (const match of matches) {
		if (typeQuery)
			console.log(match === null ? 'null' : Array.isArray(match) ? 'array' : typeof match);
		else if (match !== null)
			console.log(typeof match === 'string' ? match : JSON.stringify(match));
	}
} catch (error) {
	console.error(error.message);
	process.exit(1);
}
EOF
fi
cat > "$SERVICE_TEST_DIR/bin/sleep" <<'EOF'
#!/bin/sh
set -eu
case "${1:-}" in
	''|*[!0-9]*) echo "unexpected sleep argument: ${1:-}" >&2; exit 1 ;;
esac
printf 'wait\n' >> "$SERVICE_TEST_DIR/events"
clock_value="$(cat "$SERVICE_TEST_DIR/clock")"
printf '%s\n' "$((clock_value + 1))" > "$SERVICE_TEST_DIR/clock"
EOF
cat > "$SERVICE_TEST_DIR/bin/date" <<'EOF'
#!/bin/sh
set -eu
# Only the epoch form is meaningful here: the tested code uses it to compute
# timeouts. The ISO form is tolerated because host tooling that runs under this
# PATH (container/sandbox wrappers around rm, for instance) asks for a
# human-readable timestamp and would otherwise print noise into the results.
case "$*" in
	*+%s*) cat "$SERVICE_TEST_DIR/clock" ;;
	*%Y-%m-%dT%H:%M:%S*) printf '1970-01-01T00:00:00\n' ;;
	*) echo "unexpected date invocation: $*" >&2; exit 1 ;;
esac
EOF
# curl double for the in-process reload path and the post-restart readiness
# probe (/api/health). Unknown cases refuse the connection, so the existing
# config_save tests never silently depend on a live core.
cat > "$SERVICE_TEST_DIR/bin/curl" <<'EOF'
#!/bin/sh
set -eu
out=""
post=0
prev=""
for arg in "$@"; do
	case "$prev" in
		-o) out="$arg" ;;
	esac
	case "$arg" in
		POST) post=1 ;;
	esac
	prev="$arg"
done
url="$prev"
case "$url" in
	*/api/health)
		case "${SERVICE_TEST_CASE:-}" in
			api_not_ready|reload_failed) exit 7 ;;
			*) printf '200\n'; exit 0 ;;
		esac
		;;
	*/api/reload|*/api/reload/status) ;;
	*) echo "unexpected curl URL: $url" >&2; exit 7 ;;
esac
case "${SERVICE_TEST_CASE:-}" in
	reload_ok|reload_failed) ;;
	*) exit 7 ;;
esac
if [ "$post" -eq 1 ]; then
	[ -z "$out" ] || printf '{"ok":true,"action":"reload"}\n' > "$out"
	printf '202\n'
	: > "$SERVICE_TEST_DIR/reload-posted"
	exit 0
fi
if [ ! -e "$SERVICE_TEST_DIR/reload-posted" ]; then
	[ -z "$out" ] || printf '{"status":"idle","pending":false,"in_progress":false,"last_started_ms":100,"last_completed_ms":90,"last_success_ms":90,"last_error":null}\n' > "$out"
elif [ "$SERVICE_TEST_CASE" = reload_failed ]; then
	[ -z "$out" ] || printf '{"status":"failed","pending":false,"in_progress":false,"last_started_ms":200,"last_completed_ms":210,"last_success_ms":90,"last_error":"bad config"}\n' > "$out"
else
	[ -z "$out" ] || printf '{"status":"ok","pending":false,"in_progress":false,"last_started_ms":200,"last_completed_ms":210,"last_success_ms":210,"last_error":null}\n' > "$out"
fi
printf '200\n'
EOF

cat > "$SERVICE_TEST_DIR/bin/logger" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$SERVICE_TEST_DIR/audit"
EOF

cat > "$SERVICE_TEST_DIR/init" <<'EOF'
#!/bin/sh
set -eu
printf '%s\n' "$1" >> "$SERVICE_TEST_DIR/events"
case "$1" in
	stop)
		[ "$SERVICE_TEST_CASE" != stop_failed ] || exit 1
		;;
	start)
		# An early start would reuse the old instance and its log destination.
		[ ! -f "$SERVICE_TEST_DIR/instance" ] || exit 1
		[ "$SERVICE_TEST_CASE" != start_failed ] || exit 1
		config_load() { :; }
		config_get() {
			case "$1" in
				CONFIG_PATH) CONFIG_PATH="$SERVICE_TEST_DIR/config.yaml" ;;
				WORKING_DIR) WORKING_DIR="$SERVICE_TEST_DIR/work" ;;
			esac
		}
		config_get_bool() { LOG_SYSLOG="$SERVICE_TEST_LOG_SYSLOG"; }
		RULES_DIR="$SERVICE_TEST_DIR/rules"
		PREWARM_DIR="$SERVICE_TEST_DIR/prewarm"
		PREWARM_FILE="$PREWARM_DIR/prewarm.txt"
		PREWARM_DEFAULT_FILE="$REPO_DIR/root/usr/share/oxidns/prewarm.default.txt"
		procd_open_instance() { :; }
		procd_close_instance() { :; }
		procd_set_param() { printf '%s\n' "$*" >> "$SERVICE_TEST_DIR/procd-args"; }
		. "$REPO_DIR/root/etc/init.d/oxidns"
		PROG="$SERVICE_TEST_DIR/oxidns"
		start_service
		;;
	*) exit 1 ;;
esac
EOF
# Fixture for prewarm listener detection: the api block declares its own
# listener (":9199") and the DNS plugin declares another, with a quoted type as
# a real-world config may. prewarm must pick the plugin's port, and neither the
# api block nor the quotes may fool it.
printf 'api:\n  listen: ":9199"\nplugins:\n  - tag: udp\n    type: "udp_server"\n    args:\n      listen: "0.0.0.0:5335"\n' > "$SERVICE_TEST_DIR/listen.yaml"
printf '#!/bin/sh\nexit 0\n' > "$SERVICE_TEST_DIR/oxidns"
chmod 755 "$SERVICE_TEST_DIR/init" "$SERVICE_TEST_DIR/oxidns" "$SERVICE_TEST_DIR/bin/"*

# Source the real rpcd backend without dispatching a mutation, then only
# redirect its system paths/validation to fixtures. Exercise real callers.
cat > "$SERVICE_TEST_DIR/drive.sh" <<'EOF'
#!/bin/sh
set -eu
test_mode="$1"
set -- list
RULES_DIR="$SERVICE_TEST_DIR/rules"
PREWARM_DIR="$SERVICE_TEST_DIR/prewarm"
PREWARM_FILE="$PREWARM_DIR/prewarm.txt"
PREWARM_DEFAULT_FILE="$REPO_DIR/root/usr/share/oxidns/prewarm.default.txt"
OXIDNS_CONFIG="$SERVICE_TEST_DIR/listen.yaml"
OXIDNS_CONFIG_LIB="$REPO_DIR/root/usr/libexec/oxidns-config-lib"
OXIDNS_RPCD_LIB_DIR="$REPO_DIR/root/usr/libexec/rpcd/oxidns-lib"
. "$REPO_DIR/root/usr/libexec/rpcd/luci.oxidns" >/dev/null
OXIDNS_BIN="$SERVICE_TEST_DIR/oxidns"
TMP_ROOT="$SERVICE_TEST_DIR"
init_script() { printf '%s\n' "$SERVICE_TEST_DIR/init"; }
load_settings() {
	CONFIG_PATH="$SERVICE_TEST_DIR/config.yaml"
	WORKING_DIR="$SERVICE_TEST_DIR/work"
	# Keep the persistence mode off: fixtures must never write to /etc/oxidns.
	PERSIST_CORE=0
	# Release-path tests use a synthetic fixture instead of a real pinned
	# asset; opt in to unpinned here. The pin policy itself is covered by
	# check.sh and the integration checks.
	ALLOW_UNPINNED_RELEASE=1
}
validate_config_file() { printf 'configuration is valid\n'; }
core_progress_command() { :; }
core_progress_log() { :; }
service_running() { return 0; }
WEBUI_DIR="$SERVICE_TEST_DIR/webui"
	case "$test_mode" in
		prewarm_read) emit_prewarm_read ;;
		reload)
			if core_api_reload; then
				printf '{"ok":true,"status":"%s"}\n' "$AR_STATUS"
			else
				printf '{"ok":false,"status":"%s","detail":' "$AR_STATUS"
				json_string "$AR_DETAIL"
				printf '}\n'
			fi
			;;
		restart|stop) run_service "$test_mode" ;;
	config)
		# Avoid the config backup's unrelated timestamp call in this test.
		rm -f "$SERVICE_TEST_DIR/config.yaml"
		emit_config_save
		;;
	upload)
		load_settings
		CORE_TMP_DIR="$(mktemp -d "$TMP_ROOT/upload.XXXXXX")"
		UPLOAD_PATH="$CORE_TMP_DIR/input"
		mkdir "$CORE_TMP_DIR/unpack"
		cp "$OXIDNS_BIN" "$CORE_TMP_DIR/unpack/oxidns"
		printf '# replacement\n' >> "$CORE_TMP_DIR/unpack/oxidns"
		validate_uploaded_binary() { return 0; }
		# The runtime-pin check is a supply-chain concern exercised by
		# integration-check.sh. This test targets service-restart timing with
		# a synthetic binary, so stub it the same way as the ELF check.
		validate_uploaded_core_pin() { return 0; }
		install_uploaded_core_from_unpack binary "$CORE_TMP_DIR/unpack"
		;;
	release)
		load_settings
		mkdir -p "$SERVICE_TEST_DIR/release"
		cp "$OXIDNS_BIN" "$SERVICE_TEST_DIR/release/oxidns"
		printf '# replacement\n' >> "$SERVICE_TEST_DIR/release/oxidns"
		tar -czf "$SERVICE_TEST_DIR/release.tar.gz" -C "$SERVICE_TEST_DIR/release" oxidns
		require_download_transport() { return 0; }
		download_file() {
			if [ "$1" = 'fixture://archive' ]; then
				cp "$SERVICE_TEST_DIR/release.tar.gz" "$2"
			else
				printf '{}\n' > "$2"
			fi
		}
		select_release_asset() {
			SELECT_TAG=v0.1.0
			SELECT_ASSET_NAME=fixture.tar.gz
			SELECT_URL=fixture://archive
			SELECT_SHA256="$(sha256_file "$SERVICE_TEST_DIR/release.tar.gz")"
		}
		install_core_from_release reinstall v0.1.0 full
		;;
esac
EOF

export PATH="$SERVICE_TEST_DIR/bin:$PATH"
reset_service_case() {
	SERVICE_TEST_CASE="$1"
	SERVICE_TEST_LOG_SYSLOG="$2"
	export SERVICE_TEST_CASE SERVICE_TEST_LOG_SYSLOG
	: > "$SERVICE_TEST_DIR/events"
	: > "$SERVICE_TEST_DIR/audit"
	: > "$SERVICE_TEST_DIR/procd-args"
	rm -f "$SERVICE_TEST_DIR/api-auth.env" "$SERVICE_TEST_DIR/reload-posted"
	: > "$SERVICE_TEST_DIR/instance"
	: > "$SERVICE_TEST_DIR/config.yaml"
	printf '0\n' > "$SERVICE_TEST_DIR/query-count"
	printf '100\n' > "$SERVICE_TEST_DIR/clock"
}
run_service_case() {
	printf '{"content":"test: true","restart":true}' |
		/bin/sh "$SERVICE_TEST_DIR/drive.sh" "$1" > "$SERVICE_TEST_DIR/result" 2> "$SERVICE_TEST_DIR/error"
}
assert_result() {
	node -e "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); if (!($1)) process.exit(1);" "$SERVICE_TEST_DIR/result"
}

for log_setting in 0 1; do
	for caller in restart config upload release; do
		reset_service_case delayed "$log_setting"
		run_service_case "$caller"
		assert_result 'v.ok === true'
		test "$(cat "$SERVICE_TEST_DIR/events")" = "$(printf 'stop\nquery\nwait\nquery\nwait\nquery\nstart')"
		grep -qx "stdout $log_setting" "$SERVICE_TEST_DIR/procd-args"
		grep -qx "stderr $log_setting" "$SERVICE_TEST_DIR/procd-args"
		# Boot self-heal must have created a safe pair before procd env was
		# built, and both placeholders must be injectable to the core.
		[ "$(ls -l "$SERVICE_TEST_DIR/api-auth.env" | cut -c1-10)" = '-rw-------' ]
		grep -q 'env OXIDNS_API_USER=op_[A-Za-z0-9]\{8\} OXIDNS_API_PASS=[A-Za-z0-9]\{32\}$' \
			"$SERVICE_TEST_DIR/procd-args"
	done
done

for state in stopped empty_service empty_instances; do
	reset_service_case "$state" 0
	[ "$state" != stopped ] || rm "$SERVICE_TEST_DIR/instance"
	run_service_case restart
	assert_result 'v.ok === true'
	test "$(cat "$SERVICE_TEST_DIR/events")" = "$(printf 'stop\nquery\nstart')"
done

for failure in timeout query_failed invalid_json invalid_root invalid_shape stop_failed start_failed; do
	for caller in restart config upload release; do
		reset_service_case "$failure" 0
		core_before="$(cat "$SERVICE_TEST_DIR/oxidns")"
		if run_service_case "$caller"; then
			printf 'unexpected success: %s %s\n' "$failure" "$caller" >&2
			exit 1
		fi
		assert_result 'v.ok === false'
		if [ "$failure" = timeout ]; then
			assert_result "JSON.stringify(v).includes('timed out')"
			test "$(cat "$SERVICE_TEST_DIR/clock")" -eq 110
		fi
		if [ "$failure" != start_failed ]; then
			! grep -qx start "$SERVICE_TEST_DIR/events"
			test "$(cat "$SERVICE_TEST_DIR/oxidns")" = "$core_before"
		fi
		case "$caller" in
			restart)
				assert_result "v.code === 'service_failed'"
				grep -q 'service restart failed:' "$SERVICE_TEST_DIR/audit"
				;;
			config) assert_result "v.code === 'service_restart_failed'" ;;
			upload|release)
				if [ "$failure" = start_failed ]; then
					assert_result "v.code === 'service_restart_failed'"
				else
					assert_result "v.code === 'service_stop_failed'"
				fi
				;;
		esac
	done
done

reset_service_case delayed 0
run_service_case stop
assert_result 'v.ok === true'
test "$(cat "$SERVICE_TEST_DIR/events")" = "$(printf 'stop\nquery\nwait\nquery\nwait\nquery')"
reset_service_case delayed 0
printf '' | /bin/sh "$SERVICE_TEST_DIR/drive.sh" prewarm_read > "$SERVICE_TEST_DIR/result" 2> "$SERVICE_TEST_DIR/error"
# The prewarm target must be derived from the core config's `listen:` line:
# port 5335 (not the old hardcoded 5333), server 127.0.0.1 for a wildcard bind,
# protocol auto (UDP first, TCP retry). No field is pinned, so all *_manual
# flags are false and there is no mismatch warning.
assert_result 'v.ok === true && v.protocol === "auto" && v.server === "127.0.0.1" && v.port === "5335" && v.listener_server === "127.0.0.1" && v.listener_port === "5335" && v.protocol_manual === false && v.server_manual === false && v.port_manual === false && v.port_mismatch === false && v.content.includes("github.com") && v.content.includes("chatgpt.com")'

# The core writes last_started_ms and last_completed_ms at different moments.
# A successful in-place reload must be accepted by comparing the completion
# timestamp with the pre-reload baseline, never with the start timestamp.
reset_service_case reload_ok 0
/bin/sh "$SERVICE_TEST_DIR/drive.sh" reload > "$SERVICE_TEST_DIR/result" 2> "$SERVICE_TEST_DIR/error"
assert_result 'v.ok === true && v.status === "ok"'
! grep -qx stop "$SERVICE_TEST_DIR/events"

reset_service_case reload_failed 0
/bin/sh "$SERVICE_TEST_DIR/drive.sh" reload > "$SERVICE_TEST_DIR/result" 2> "$SERVICE_TEST_DIR/error"
assert_result 'v.ok === false && v.status === "error" && v.detail.includes("bad config")'
! grep -qx stop "$SERVICE_TEST_DIR/events"

# A saved file whose hard restart did not bring the core API up must report
# core_api_not_ready while still returning the new mtime (saved:true) so the
# UI can refresh its baseline instead of raising a false device conflict.
reset_service_case api_not_ready 0
if run_service_case config; then
	printf 'api_not_ready config_save unexpectedly succeeded\n' >&2
	exit 1
fi
assert_result 'v.ok === false && v.code === "core_api_not_ready" && v.saved === true && typeof v.mtime === "string"'

printf 'Service restart, reload and prewarm checks passed\n'
