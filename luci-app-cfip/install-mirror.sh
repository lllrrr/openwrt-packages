#!/bin/sh
set -eu

REPO="${REPO:-sammy0101/luci-app-cfip}"
MIRROR="${MIRROR:-https://ghfast.top/}"
MIRROR_POOL="${MIRROR} https://gh-proxy.org/ https://gh-proxy.com/ https://ghproxy.net/"

TMP_HTML="/tmp/cfip_rel.$$.html"
TMP_ASSETS="/tmp/cfip_assets.$$.html"
TMP_MAKE="/tmp/cfip_mk.$$"
TMP_PEM="/tmp/cfip_pub.$$.pem"
TMP_APK="/tmp/luci-app-cfip.$$.apk"

cleanup() {
	rm -f "$TMP_HTML" "$TMP_ASSETS" "$TMP_MAKE" "$TMP_PEM" "$TMP_APK"
}
trap cleanup EXIT INT TERM

ACTIVE_MIRROR=""
TAG=""
APK_URL=""
PEM_URL=""

echo "[1/4] Resolving latest release via GitHub mirror..."
for cand_m in $MIRROR_POOL; do
	m="${cand_m%/}/"
	if wget -qO "$TMP_HTML" "${m}https://github.com/${REPO}/releases/latest" 2>/dev/null; then
		TAG="$(awk '
		match($0, /releases\/tag\/(v?[0-9][0-9A-Za-z._-]*)/) {
			s = substr($0, RSTART + 13, RLENGTH - 13)
			sub(/["'\''?#].*/, "", s)
			if (s != "") { print s; exit }
		}' "$TMP_HTML")"
		if [ -n "$TAG" ]; then
			ACTIVE_MIRROR="$m"
			break
		fi
	fi
done

if [ -n "$TAG" ] && [ -n "$ACTIVE_MIRROR" ]; then
	if wget -qO "$TMP_ASSETS" "${ACTIVE_MIRROR}https://github.com/${REPO}/releases/expanded_assets/${TAG}" 2>/dev/null; then
		APK_PATH="$(awk -v repo="$REPO" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+\\.apk") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$TMP_ASSETS")"
		PEM_PATH="$(awk -v repo="$REPO" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+/luci-app-cfip\\.pem") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$TMP_ASSETS")"
		[ -n "$APK_PATH" ] && APK_URL="https://github.com${APK_PATH}"
		[ -n "$PEM_PATH" ] && PEM_URL="https://github.com${PEM_PATH}"
	fi
	if [ -z "$APK_URL" ]; then
		VER="${TAG#v}"
		APK_URL="https://github.com/${REPO}/releases/download/${TAG}/luci-app-cfip-${VER}-r1.apk"
		PEM_URL="https://github.com/${REPO}/releases/download/${TAG}/luci-app-cfip.pem"
	fi
fi

if [ -z "$APK_URL" ]; then
	for cand_m in $MIRROR_POOL; do
		m="${cand_m%/}/"
		if wget -qO "$TMP_MAKE" "${m}https://raw.githubusercontent.com/${REPO}/main/Makefile" 2>/dev/null; then
			VER="$(awk -F':=' '/^PKG_VERSION:=/{gsub(/[[:space:]]/, "", $2); print $2; exit}' "$TMP_MAKE")"
			REL="$(awk -F':=' '/^PKG_RELEASE:=/{gsub(/[[:space:]]/, "", $2); print $2; exit}' "$TMP_MAKE")"
			if [ -n "$VER" ]; then
				ACTIVE_MIRROR="$m"
				APK_URL="https://github.com/${REPO}/releases/download/v${VER}/luci-app-cfip-${VER}-r${REL:-1}.apk"
				PEM_URL="https://github.com/${REPO}/releases/download/v${VER}/luci-app-cfip.pem"
				break
			fi
		fi
	done
fi

if [ -z "$APK_URL" ] || [ -z "$ACTIVE_MIRROR" ]; then
	echo "ERROR: Failed to resolve latest release via all GitHub mirrors."
	exit 1
fi

echo "Using mirror: ${ACTIVE_MIRROR}"

if [ -n "$PEM_URL" ]; then
	echo "[2/4] Importing APK signing public key..."
	mkdir -p /etc/apk/keys
	if wget -qO "$TMP_PEM" "${ACTIVE_MIRROR}${PEM_URL}" 2>/dev/null && grep -q "BEGIN PUBLIC KEY" "$TMP_PEM"; then
		mv "$TMP_PEM" /etc/apk/keys/luci-app-cfip.pem
		grep -qxF '/etc/apk/keys/luci-app-cfip.pem' /etc/sysupgrade.conf 2>/dev/null || \
			echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
	else
		echo "WARNING: Downloaded .pem file invalid or unavailable; skipping key import."
	fi
fi

echo "[3/4] Downloading package: ${APK_URL}"
wget -O "$TMP_APK" "${ACTIVE_MIRROR}${APK_URL}"

echo "[4/4] Installing package via apk..."
apk update
if [ -f /etc/apk/keys/luci-app-cfip.pem ] && [ -n "$PEM_URL" ]; then
	apk add "$TMP_APK"
else
	apk add --allow-untrusted "$TMP_APK"
fi

/etc/init.d/rpcd reload >/dev/null 2>&1 || true
/etc/init.d/cfip enable >/dev/null 2>&1 || true
/etc/init.d/cfip reload >/dev/null 2>&1 || /etc/init.d/cfip start >/dev/null 2>&1 || true
echo "Done! Refresh LuCI and open: Services -> CF IP 優選"
