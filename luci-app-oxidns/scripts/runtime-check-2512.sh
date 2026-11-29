#!/bin/sh
# Runtime verification against a real OpenWrt 25.12 rootfs.
#
# Extracts the shipped functions verbatim from an unpacked image root and runs
# them with ONLY the busybox applets that image contains on PATH. This proves
# the 25.12 code paths work without od / base64 / openssl.
#
# Usage: runtime-check-2512.sh <unpacked-rootfs-dir>
set -u

ROOT="${1:?usage: runtime-check-2512.sh <unpacked-rootfs-dir>}"
SRC="$ROOT/usr/libexec/rpcd/luci.oxidns"
BB="$ROOT/bin/busybox"
LOADER="$ROOT/lib/ld-musl-x86_64.so.1"
WORK="$(mktemp -d)"
WRAP="$WORK/bin"
FNS="$WORK/fns.sh"
FAIL=0

[ -f "$SRC" ] || { echo "missing $SRC"; exit 1; }
[ -x "$BB" ] || { echo "missing $BB"; exit 1; }
[ -f "$LOADER" ] || { echo "missing $LOADER"; exit 1; }

mkdir -p "$WRAP"
for applet in dd tr cut cmp mktemp sha256sum head tail cat wc test printf date sort rm uniq; do
	cat >"$WRAP/$applet" <<EOF
#!/bin/sh
exec "$LOADER" --library-path "$ROOT/lib" "$BB" $applet "\$@"
EOF
	chmod +x "$WRAP/$applet"
done

# Pull the two shipped functions out of the installed rpcd script verbatim.
awk '/^validate_uploaded_binary\(\) \{/,/^\}/' "$SRC" >"$FNS"
awk '/^credentials_random_secret\(\) \{/,/^\}/' "$SRC" >>"$FNS"
awk '/^credentials_random_user\(\) \{/,/^\}/' "$SRC" >>"$FNS"
[ -s "$FNS" ] || { echo "FAIL: could not extract functions from $SRC"; exit 1; }
grep -q 'crs_rounds' "$FNS" || { echo "FAIL: shipped script lacks the busybox random branch"; exit 1; }
grep -q 'cmp -s' "$FNS" || { echo "FAIL: shipped script lacks the cmp ELF check"; exit 1; }

# From here on only the image's busybox applets are reachable.
PATH="$WRAP"
export PATH
TMP_ROOT="$WORK"
export TMP_ROOT

echo "== busybox only, host tools hidden =="
for tool in od base64 openssl; do
	if command -v "$tool" >/dev/null 2>&1; then
		echo "FAIL: $tool unexpectedly reachable"
		FAIL=$((FAIL + 1))
	else
		echo "ok: $tool absent (as on a stock 25.12 image)"
	fi
done

. "$FNS"

echo "== credentials_random_secret x200 =="
i=0
bad=0
short=0
long=0
: >"$WORK/secrets"
while [ "$i" -lt 200 ]; do
	s="$(credentials_random_secret)"
	n=$(printf '%s' "$s" | wc -c)
	[ "$n" -eq 0 ] && short=$((short + 1))
	[ "$n" -gt 0 ] && [ "$n" -lt 32 ] && short=$((short + 1))
	[ "$n" -gt 32 ] && long=$((long + 1))
	case "$s" in
		*[!A-Za-z0-9]*) bad=$((bad + 1)) ;;
	esac
	printf '%s\n' "$s" >>"$WORK/secrets"
	i=$((i + 1))
done
uniq_n=$(sort -u "$WORK/secrets" | wc -l)
echo "empty/short=$short too_long=$long non_alnum=$bad distinct=$uniq_n/200"
[ "$short" -eq 0 ] || { echo "FAIL: some secrets were shorter than 32 chars"; FAIL=$((FAIL + 1)); }
[ "$long" -eq 0 ] || { echo "FAIL: some secrets exceeded 32 chars"; FAIL=$((FAIL + 1)); }
[ "$bad" -eq 0 ] || { echo "FAIL: secret charset outside [A-Za-z0-9]"; FAIL=$((FAIL + 1)); }
[ "$uniq_n" -ge 199 ] || { echo "FAIL: secrets are not random enough"; FAIL=$((FAIL + 1)); }
[ "$FAIL" -eq 0 ] && echo "ok: 200/200 secrets are 32-char alphanumeric and unique"

echo "== validate_uploaded_binary =="
if validate_uploaded_binary "$BB"; then
	echo "ok: real ELF accepted"
else
	echo "FAIL: real ELF rejected"
	FAIL=$((FAIL + 1))
fi
printf 'not an elf at all\n' >"$WORK/plain.txt"
if validate_uploaded_binary "$WORK/plain.txt"; then
	echo "FAIL: plain text accepted as ELF"
	FAIL=$((FAIL + 1))
else
	echo "ok: plain text rejected"
fi
printf 'ELF' >"$WORK/trunc.bin"
if validate_uploaded_binary "$WORK/trunc.bin"; then
	echo "FAIL: 3-byte prefix accepted as ELF"
	FAIL=$((FAIL + 1))
else
	echo "ok: truncated magic rejected"
fi
printf '\177ELGgarbage' >"$WORK/near.bin"
if validate_uploaded_binary "$WORK/near.bin"; then
	echo "FAIL: wrong 4th byte accepted"
	FAIL=$((FAIL + 1))
else
	echo "ok: wrong 4th byte rejected"
fi
if validate_uploaded_binary "$WORK/does-not-exist"; then
	echo "FAIL: missing file accepted"
	FAIL=$((FAIL + 1))
else
	echo "ok: missing file rejected"
fi

echo "== credentials_random_user =="
u="$(credentials_random_user)"
case "$u" in
	op_*) case "$u" in *[!A-Za-z0-9_]*) echo "FAIL: bad username charset: $u"; FAIL=$((FAIL + 1)) ;; *) echo "ok: username shape $u" ;; esac ;;
	*) echo "FAIL: unexpected username: $u"; FAIL=$((FAIL + 1)) ;;
esac

rm -rf "$WORK"
if [ "$FAIL" -eq 0 ]; then
	echo "RUNTIME-CHECK: PASS"
	exit 0
fi
echo "RUNTIME-CHECK: FAIL ($FAIL)"
exit 1
