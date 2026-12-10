#!/bin/sh
set -eu

REPO="${REPO:-sammy0101/luci-app-cfip}"
MIRROR="${MIRROR:-}"

TMP_JSON="/tmp/cfip_rel.$$.json"
TMP_PEM="/tmp/cfip_pub.$$.pem"
TMP_APK="/tmp/luci-app-cfip.$$.apk"

cleanup() {
	rm -f "$TMP_JSON" "$TMP_PEM" "$TMP_APK"
}
trap cleanup EXIT INT TERM

echo "[1/4] Fetching latest release metadata from GitHub..."
wget -qO "$TMP_JSON" "https://api.github.com/repos/${REPO}/releases/latest"

APK_URL="$(awk -F'"' '/"browser_download_url":/ && $4 ~ /\.apk$/ {print $4; exit}' "$TMP_JSON")"
PEM_URL="$(awk -F'"' '/"browser_download_url":/ && $4 ~ /luci-app-cfip\.pem$/ {print $4; exit}' "$TMP_JSON")"

if [ -z "$APK_URL" ]; then
	echo "ERROR: Could not find .apk asset in latest release."
	exit 1
fi

if [ -n "$PEM_URL" ]; then
	echo "[2/4] Importing APK signing public key..."
	mkdir -p /etc/apk/keys
	wget -qO "$TMP_PEM" "${MIRROR}${PEM_URL}"
	if grep -q "BEGIN PUBLIC KEY" "$TMP_PEM"; then
		mv "$TMP_PEM" /etc/apk/keys/luci-app-cfip.pem
		grep -qxF '/etc/apk/keys/luci-app-cfip.pem' /etc/sysupgrade.conf 2>/dev/null || \
			echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
	else
		echo "WARNING: Downloaded .pem file invalid; skipping key import."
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
echo "Done! Refresh LuCI and open: Services -> CF IP 優選"
