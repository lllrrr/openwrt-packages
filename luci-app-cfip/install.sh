#!/bin/sh
set -eu

REPO="${REPO:-sammy0101/luci-app-cfip}"
MIRROR="${MIRROR:-}"
if [ -n "$MIRROR" ]; then
	MIRROR="${MIRROR%/}/"
fi

TMP_JSON="/tmp/cfip_rel.$$.json"
TMP_HTML="/tmp/cfip_rel.$$.html"
TMP_ASSETS="/tmp/cfip_assets.$$.html"
TMP_PEM="/tmp/cfip_pub.$$.pem"
TMP_APK="/tmp/luci-app-cfip.$$.apk"

cleanup() {
	rm -f "$TMP_JSON" "$TMP_HTML" "$TMP_ASSETS" "$TMP_PEM" "$TMP_APK"
}
trap cleanup EXIT INT TERM

APK_URL=""
PEM_URL=""

echo "[1/4] Fetching latest release metadata from GitHub..."
if wget -qO "$TMP_JSON" "${MIRROR}https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null; then
	APK_URL="$(awk -F'"' '/"browser_download_url":/ && $4 ~ /\.apk$/ {print $4; exit}' "$TMP_JSON")"
	PEM_URL="$(awk -F'"' '/"browser_download_url":/ && $4 ~ /luci-app-cfip\.pem$/ {print $4; exit}' "$TMP_JSON")"
fi

if [ -z "$APK_URL" ]; then
	if wget -qO "$TMP_HTML" "${MIRROR}https://github.com/${REPO}/releases/latest" 2>/dev/null; then
		TAG="$(awk '
		match($0, /releases\/tag\/(v?[0-9][0-9A-Za-z._-]*)/) {
			s = substr($0, RSTART + 13, RLENGTH - 13)
			sub(/["'\''?#].*/, "", s)
			if (s != "") { print s; exit }
		}' "$TMP_HTML")"
		if [ -n "$TAG" ]; then
			if wget -qO "$TMP_ASSETS" "${MIRROR}https://github.com/${REPO}/releases/expanded_assets/${TAG}" 2>/dev/null; then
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
	fi
fi

if [ -z "$APK_URL" ]; then
	echo "ERROR: Could not find .apk asset in latest release."
	exit 1
fi

if [ -n "$PEM_URL" ]; then
	echo "[2/4] Importing APK signing public key..."
	mkdir -p /etc/apk/keys
	if wget -qO "$TMP_PEM" "${MIRROR}${PEM_URL}" 2>/dev/null && grep -q "BEGIN PUBLIC KEY" "$TMP_PEM"; then
		mv "$TMP_PEM" /etc/apk/keys/luci-app-cfip.pem
		grep -qxF '/etc/apk/keys/luci-app-cfip.pem' /etc/sysupgrade.conf 2>/dev/null || \
			echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
	else
		echo "WARNING: Downloaded .pem file invalid or unavailable; skipping key import."
	fi
fi

echo "[3/4] Downloading package: ${APK_URL}"
wget -O "$TMP_APK" "${MIRROR}${APK_URL}"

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
