#!/bin/sh
# ============================================================================
# dep-check.sh - make sure the runtime packages the sing-box core needs exist.
#
# "ensure" walks the list below and for every package:
#   installed        -> skip, nothing to do
#   in the feed      -> install it
#   not in the feed  -> skip (module built into the firmware kernel, or this
#                       firmware simply does not ship it); never fails
#
# It must never break the plugin install, so every failure is logged and the
# exit code stays 0. A package manager holds its database lock while postinst
# runs, so installs are retried while the lock is busy.
#
#   dep-check.sh check    print "ok/miss/n/a <pkg>" lines (read-only)
#   dep-check.sh ensure   install what is missing, log the outcome
# ============================================================================

LOG_FILE=/tmp/log/wrtbox-tasks.log
INSTALL_LOG=/tmp/log/wrtbox-dep-install.log
STAMP=/etc/wrtbox/.deps-ok
LOCK_WAIT=45
LOCK_STEP=3

# Packages the sing-box core needs at runtime. Keep in sync with README.
#   kmod-tun                        tun inbound (/dev/net/tun)
#   kmod-inet-diag                  process-name route rules
#   kmod-veth                       ebpf inbound: isolated TC veth pair
#   kmod-sched-core + kmod-sched    ebpf inbound: TC clsact/ingress + cls_*/act_*
#   kmod-nft-tproxy/-socket/-queue  imported tproxy / socket / nfqueue configs
#   nftables                        fw4-tun.sh writes an isolated nft table
PKGS="kmod-tun kmod-inet-diag kmod-veth kmod-sched-core kmod-sched kmod-nft-tproxy kmod-nft-socket kmod-nft-queue nftables"

log_line() {
	mkdir -p /tmp/log
	printf '[%s] [deps] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >>"$LOG_FILE" 2>/dev/null
	logger -t wrtbox-deps "$1" 2>/dev/null
}

mark_ok() {
	mkdir -p /etc/wrtbox 2>/dev/null
	# Record the kernel the check was valid for: after a firmware upgrade the
	# kmod ABI changes and the modules have to be verified again.
	printf '%s\n' "$(uname -r)" >"$STAMP" 2>/dev/null
}

detect_pm() {
	if command -v apk >/dev/null 2>&1; then
		echo apk
	elif command -v opkg >/dev/null 2>&1; then
		echo opkg
	fi
}

is_installed() {
	case "$PM" in
	apk) apk info -e "$1" >/dev/null 2>&1 ;;
	opkg) opkg list-installed "$1" 2>/dev/null | grep -q "^$1 " ;;
	*) return 1 ;;
	esac
}

# Is the package offered by the configured feeds at all?
is_available() {
	case "$PM" in
	apk) apk search -x "$1" 2>/dev/null | grep -q "^$1-" ;;
	opkg) opkg list "$1" 2>/dev/null | grep -q "^$1 " ;;
	*) return 1 ;;
	esac
}

refresh_index() {
	case "$PM" in
	apk) apk update >/dev/null 2>&1 ;;
	opkg) opkg update >/dev/null 2>&1 ;;
	esac
}

# One install attempt; sets RC and OUT for the caller.
try_install() {
	case "$PM" in
	apk) OUT="$(apk add "$1" 2>&1)"; RC=$? ;;
	opkg) OUT="$(opkg install "$1" 2>&1)"; RC=$? ;;
	*) OUT="no package manager"; RC=1 ;;
	esac
}

# Retry only while the database lock is held by the enclosing install.
install_with_retry() {
	pkg="$1"
	waited=0
	while [ "$waited" -lt "$LOCK_WAIT" ]; do
		try_install "$pkg"
		if [ "$RC" -eq 0 ] && is_installed "$pkg"; then
			return 0
		fi
		case "$OUT" in
		*[Ll]ock*|*busy*) ;;
		*) printf '%s\n' "$OUT" >>"$INSTALL_LOG" 2>/dev/null; return 1 ;;
		esac
		sleep "$LOCK_STEP"
		waited=$((waited + LOCK_STEP))
	done
	printf '%s\n' "$OUT" >>"$INSTALL_LOG" 2>/dev/null
	return 1
}

cmd_check() {
	PM="$(detect_pm)"
	[ -z "$PM" ] && { echo "error no-package-manager"; return 0; }
	for pkg in $PKGS; do
		if is_installed "$pkg"; then
			echo "ok $pkg"
		elif is_available "$pkg"; then
			echo "miss $pkg"
		else
			echo "n/a $pkg"
		fi
	done
	return 0
}

cmd_ensure() {
	PM="$(detect_pm)"
	[ -z "$PM" ] && { log_line "ERROR: no apk/opkg on this firmware, cannot verify dependencies"; return 0; }

	missing=""
	for pkg in $PKGS; do
		is_installed "$pkg" || missing="$missing $pkg"
	done
	[ -z "$missing" ] && { mark_ok; log_line "All runtime dependencies already installed"; return 0; }

	missing="$(echo $missing)"
	log_line "Missing dependencies: $missing"

	refreshed=0
	installed=""
	skipped=""
	failed=""
	for pkg in $missing; do
		if ! is_available "$pkg" && [ "$refreshed" -eq 0 ]; then
			# The index may just be stale on a fresh firmware.
			refresh_index
			refreshed=1
		fi
		if ! is_available "$pkg"; then
			# Built into the kernel, or not shipped by this firmware: leave it.
			skipped="$skipped $pkg"
			continue
		fi
		if install_with_retry "$pkg"; then
			installed="$installed $pkg"
		else
			failed="$failed $pkg"
		fi
	done

	[ -n "$installed" ] && log_line "Installed: $(echo $installed)"
	[ -n "$skipped" ] && log_line "Skipped (not in feed / built-in): $(echo $skipped)"
	[ -n "$failed" ] && log_line "WARN: could not install, left as is: $(echo $failed)"

	# Mark the environment as settled so the service does not retry on every
	# start; a failed install leaves the stamp out on purpose.
	[ -z "$failed" ] && mark_ok
	return 0
}

case "$1" in
check) cmd_check ;;
ensure) cmd_ensure ;;
*)
	echo "Usage: $0 {check|ensure}" >&2
	exit 1
	;;
esac
