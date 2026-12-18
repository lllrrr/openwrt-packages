#!/bin/sh
# Post-install flow test for OxiDNS on a real OpenWrt rootfs.
#
# Covers the four things a user does right after installing the package, and
# the four that used to take DNS down when they broke:
#   1. generate credentials   (Settings -> API credentials -> Generate)
#   2. save them              (the "save these now" dialog -> credentials_set)
#   3. read them back         (credentials_status / credentials_reveal)
#   4. replace the config     (config_read -> edit -> config_save)
# plus prewarm read/save/run.
#
# It must run *inside* the target rootfs (chroot / booted device) as root, so
# that uci, the real paths (/etc/oxidns, /var -> /tmp) and the file modes are
# the ones the device uses. Nothing here touches the network except prewarm,
# which is expected to fail without a listener and is asserted as such.
#
# Usage: flow-check-2512.sh [--keep]
#   --keep   leave the generated credentials and replaced config in place
# Exit codes: 0 pass, 1 failure, 2 prerequisites missing.

set -u

RPC=/usr/libexec/rpcd/luci.oxidns
CONF=/etc/oxidns/config.yaml
AUTHDIR=/etc/oxidns
AUTHF=$AUTHDIR/api-auth.env
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1

PASS=0
FAIL=0
ok() { echo "ok   $*"; PASS=$((PASS + 1)); }
bad() { echo "FAIL $*"; FAIL=$((FAIL + 1)); }
has() { case "$1" in *"$2"*) return 0 ;; esac; return 1; }
call() { printf '%s' "${2:-}" | "$RPC" call "$1"; }
# JSON string body for a file. Escape one character at a time instead of using
# gsub() replacement strings: OpenWrt 25.12's busybox awk interprets the
# backslashes there differently from gawk/mawk, so the old version silently
# left double quotes unescaped. jsonfilter then rejected the body with
# "expected comment" and config_save answered missing_content -- four bogus
# failures that looked like a broken backend.
file_json() {
	awk '
		BEGIN { bs = sprintf("%c", 92) }
		{
			line = $0
			out = ""
			for (i = 1; i <= length(line); i++) {
				c = substr(line, i, 1)
				if (c == bs)
					out = out bs bs
				else if (c == "\"")
					out = out bs "\""
				else if (c == "\t")
					out = out bs "t"
				else if (c == "\r")
					out = out bs "r"
				else
					out = out c
			}
			if (NR > 1)
				printf "%sn", bs
			printf "%s", out
		}
	' "$1"
}
field() { printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p"; }

[ -f "$RPC" ] || { echo "missing $RPC (run inside the target rootfs)" >&2; exit 2; }
[ -x "$RPC" ] || { echo "$RPC is not executable" >&2; exit 2; }
command -v uci >/dev/null 2>&1 || { echo "uci not found" >&2; exit 2; }
command -v stat >/dev/null 2>&1 || { echo "stat not found" >&2; exit 2; }

WORK="$(mktemp -d)"
ORIG_CONF="$WORK/config.yaml.orig"
cp "$CONF" "$ORIG_CONF" 2>/dev/null || : 
HAD_AUTH=0
[ -f "$AUTHF" ] && { HAD_AUTH=1; cp "$AUTHF" "$WORK/api-auth.orig"; }

restore() {
	[ "$KEEP" = 1 ] && return 0
	cp "$ORIG_CONF" "$CONF" 2>/dev/null || :
	if [ "$HAD_AUTH" = 1 ]; then
		cp "$WORK/api-auth.orig" "$AUTHF" 2>/dev/null || :
	else
		rm -f "$AUTHF"
	fi
	rm -rf "$WORK"
}
trap restore EXIT HUP INT TERM

echo "== 0. baseline =="
rm -f "$AUTHF"
S0="$(call credentials_status)"
echo "$S0"
if has "$S0" '"configured":false' && has "$S0" '"source":"none"'; then
	ok "fresh install reports no credentials"
else
	bad "fresh install should report configured=false"
fi

echo
echo "== 1. generate (Settings -> Generate) =="
GEN="$(call credentials_generate)"
echo "$GEN"
guser="$(field "$GEN" username)"
gpass="$(field "$GEN" password)"
if has "$GEN" '"ok":true' && [ -n "$guser" ] && [ -n "$gpass" ]; then
	ok "generate returned a username and password"
else
	bad "generate failed: $GEN"
fi
case "$guser" in
	op_[A-Za-z0-9]*) ok "username shape: $guser" ;;
	*) bad "unexpected username: $guser" ;;
esac
if [ "${#gpass}" -eq 32 ]; then
	case "$gpass" in
		*[!A-Za-z0-9]*) bad "password is not alphanumeric" ;;
		*) ok "password is 32 alphanumeric characters" ;;
	esac
else
	bad "password length ${#gpass} (want 32)"
fi

echo
echo "== 2. set (the save dialog -> credentials_set) =="
SET="$(printf '{"username":"%s","password":"%s"}' "$guser" "$gpass" | "$RPC" call credentials_set)"
echo "$SET"
if has "$SET" '"configured":true'; then ok "credentials_set reports configured"; else bad "credentials_set did not configure"; fi
if has "$SET" '"source":"file"'; then ok "source=file"; else bad "source is not file"; fi
case "$(field "$SET" file_mode)" in
	600|0600) ok "status reports mode 600" ;;
	*) bad "status reports mode $(field "$SET" file_mode) (want 600)" ;;
esac
if [ -f "$AUTHF" ]; then
	ok "credential file exists: $(ls -l "$AUTHF")"
	perms="$(ls -l "$AUTHF" | cut -c1-10)"
	[ "$perms" = "-rw-------" ] && ok "on-disk permissions are 0600" || bad "on-disk permissions are $perms"
else
	bad "credential file was not written"
fi

# A saved credential file only helps if the running core is rebuilt with it.
# rpcd must report what restart it attempted, and when it restarted a live
# core the new pair must authenticate the API (old procd env would 401).
case "$SET" in
	*'"core_restart":"restarted"'*)
		ok "credentials_set restarted the core"
		if command -v curl >/dev/null 2>&1; then
			code="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 \
				-u "$guser:$gpass" http://127.0.0.1:9199/api/metrics 2>/dev/null || printf '000')"
			if [ "$code" = "200" ]; then
				ok "core API accepts the new credentials after rotation"
			else
				bad "core API rejected the new credentials after rotation (HTTP ${code:-none})"
			fi
		fi
		;;
	*'"core_restart":"not_running"'*|*'"core_restart":"not_installed"'*)
		ok "core restart not applicable (service not running in this environment)"
		;;
	*'"core_restart":"failed"'*)
		bad "credentials_set could not restart the running core"
		;;
	*)
		bad "credentials_set status lacks core_restart state: $(printf '%s' "$SET" | cut -c1-200)"
		;;
esac

echo
echo "== 3. read back (status + reveal) =="
S1="$(call credentials_status)"
echo "$S1"
has "$S1" '"configured":true' && ok "status: configured" || bad "status still unconfigured"
! has "$S1" '"fingerprint"' && ok "status does not expose a credential fingerprint" || bad "status still exposes a credential fingerprint"
has "$S1" '"user_masked":' && ! has "$S1" "\"$guser\"" && ok "status does not leak the full username" || bad "status leaks the username"
REV="$(call credentials_reveal)"
echo "$REV"
if has "$REV" "\"username\":\"$guser\"" && has "$REV" "\"password\":\"$gpass\""; then
	ok "reveal returns exactly what was generated"
else
	bad "reveal does not match the generated credentials"
fi

# The daemon reads the same file through the shared loader; if the two ever
# disagree every API call 401s while the UI still shows credentials saved.
echo
echo "== 4. the service-side loader reads the same values =="
(. /usr/libexec/oxidns-auth && load_api_credentials && \
	[ -n "$API_USER" ] && [ "$API_USER" = "$guser" ] && [ "$API_PASS" = "$gpass" ]) \
	&& ok "oxidns-auth loader agrees with the file" \
	|| bad "oxidns-auth loader disagrees with the written file"

echo
echo "== 5. config_read =="
CR="$(call config_read)"
if has "$CR" '"ok":true' && has "$CR" '"content":'; then
	ok "config_read returned the current configuration"
else
	bad "config_read failed: $(printf '%s' "$CR" | cut -c1-200)"
fi
base_mtime="$(field "$CR" mtime)"
[ -n "$base_mtime" ] && ok "config_read reports mtime $base_mtime" || bad "config_read has no mtime"

echo
echo "== 6. config_save (replace the configuration) =="
cp "$CONF" "$WORK/new.yaml"
printf '\n# flow-check marker %s\n' "$$" >> "$WORK/new.yaml"
BODY="$(file_json "$WORK/new.yaml")"
SAVE="$(printf '{"content":"%s","base_mtime":"%s","restart":false}' "$BODY" "$base_mtime" | "$RPC" call config_save)"
echo "$SAVE" | cut -c1-300
if has "$SAVE" '"ok":true'; then ok "config_save accepted a full replacement"; else bad "config_save failed"; fi
grep -q "flow-check marker $$" "$CONF" && ok "the new content is on disk" || bad "the new content was not written"
WD="$(uci -q get oxidns.main.working_dir)"; [ -n "$WD" ] || WD=/var/lib/oxidns
backups="$(ls "$WD/config-backups" 2>/dev/null | wc -l | tr -d ' ')"
[ "$backups" -ge 1 ] && ok "previous configuration was backed up ($backups file(s))" || bad "no backup was created"

echo
echo "== 7. stale mtime must not clobber concurrent edits =="
CONFLICT="$(printf '{"content":"%s","base_mtime":"%s"}' "$BODY" "1" | "$RPC" call config_save)"
echo "$CONFLICT" | cut -c1-200
has "$CONFLICT" 'config_conflict' && ok "stale base_mtime rejected" || bad "stale base_mtime was accepted"

echo
echo "== 8. invalid configuration must be refused, file untouched =="
before_sum="$(sha256sum "$CONF" | cut -d' ' -f1)"
INVALID="$(printf '{"content":"a: [unclosed\\n  - b: : :\\n","restart":false}' | "$RPC" call config_save)"
echo "$INVALID" | cut -c1-200
has "$INVALID" 'config_invalid' && ok "invalid YAML rejected" || bad "invalid YAML was accepted"
after_sum="$(sha256sum "$CONF" | cut -d' ' -f1)"
[ "$before_sum" = "$after_sum" ] && ok "configuration file unchanged after a rejected save" || bad "rejected save still modified the file"

echo
echo "== 9. prewarm read/save/run =="
PR="$(call prewarm_read)"
echo "$PR" | cut -c1-300
has "$PR" '"ok":true' && ok "prewarm_read" || bad "prewarm_read failed"
PS="$(printf '{"enabled":true,"protocol":"udp","server":"127.0.0.1","port":"5334","interval":"3000"}' | "$RPC" call prewarm_save)"
echo "$PS" | cut -c1-300
has "$PS" '"ok":true' && ok "prewarm_save accepted the settings" || bad "prewarm_save failed"
[ "$(uci -q get oxidns.prewarm.port)" = "5334" ] && ok "prewarm settings landed in uci (port 5334)" || bad "prewarm port not persisted: $(uci -q get oxidns.prewarm.port)"
PR2="$(call prewarm_read)"
has "$PR2" '"port":"5334"' && ok "prewarm_read reflects the saved port" || bad "prewarm_read did not reflect the saved port"
# port=0 means "follow the core config": the option is deleted and the read
# resolves to the detected listener port instead of the old pinned 5334.
PS2="$(printf '{"enabled":true,"protocol":"auto","server":"","port":0,"interval":"1200"}' | "$RPC" call prewarm_save)"
PR3="$(call prewarm_read)"
[ -z "$(uci -q get oxidns.prewarm.port)" ] && ok "port=0 clears the pinned port (follow config)" || bad "port=0 did not clear uci port: $(uci -q get oxidns.prewarm.port)"
has "$PR3" '"protocol":"auto"' && ok "protocol auto persisted" || bad "protocol auto not reflected"
has "$PR3" '"port_manual":false' && ok "port_manual false after auto" || bad "port_manual still true after auto"
RUN="$(call prewarm_run)"
echo "$RUN" | cut -c1-300
if has "$RUN" '"ok":true'; then
	ok "prewarm_run completed against a live listener"
elif has "$RUN" 'prewarm_run_failed' || has "$RUN" 'dependency_missing'; then
	# No OxiDNS listener inside this chroot; a structured error is correct.
	ok "prewarm_run fails closed with a structured error when nothing listens"
else
	bad "prewarm_run returned an unexpected reply: $(printf '%s' "$RUN" | cut -c1-200)"
fi

echo
echo "== 10. nothing above may have dropped the credentials =="
S2="$(call credentials_status)"
has "$S2" '"configured":true' && ok "credentials survive the config replacement" || bad "credentials were lost after config_save"
REV2="$(call credentials_reveal)"
has "$REV2" "\"password\":\"$gpass\"" && ok "reveal still returns the same password" || bad "password changed after config_save"

echo
if [ "$FAIL" -eq 0 ]; then
	echo "FLOW-CHECK: PASS ($PASS checks)"
	exit 0
fi
echo "FLOW-CHECK: FAIL ($FAIL of $((PASS + FAIL)))"
exit 1
