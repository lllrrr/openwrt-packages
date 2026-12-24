#!/bin/sh
# Auto-download and install RustDesk Server official binaries

LOG_TAG="rustdeskd-update"
BIN_DIR="/usr/bin"
TMP_ZIP="/tmp/rustdesk-server.zip"
TMP_DIR="/tmp/rustdesk-server-extract"
TMP_API="/tmp/rustdesk-release.json"
PID_FILE="/tmp/rustdeskd_update.pid"
STATUS_FILE="/tmp/rustdeskd_update.status"
RELEASE_API="https://api.github.com/repos/rustdesk/rustdesk-server/releases/latest"
TARGET_COMP="${1:-all}"

case "$TARGET_COMP" in
	all|hbbs|hbbr)
		;;
	*)
		echo "Error: Invalid component '$TARGET_COMP'. Expected all, hbbs, or hbbr."
		exit 1
		;;
esac

log() {
	logger -t "$LOG_TAG" "$1"
	echo "$1"
}

# Prevent concurrent update runs
if [ -f "$PID_FILE" ]; then
	OLD_PID=$(cat "$PID_FILE" 2>/dev/null)
	if [ -n "$OLD_PID" ] && [ "$OLD_PID" != "$$" ] && kill -0 "$OLD_PID" 2>/dev/null; then
		log "Error: Update is already running (PID: $OLD_PID)."
		exit 1
	fi
fi

UPDATED_OK=0
cleanup() {
	rm -f "$PID_FILE" "$TMP_API" "$TMP_ZIP"
	rm -rf "$TMP_DIR"
	if [ "$UPDATED_OK" -ne 1 ]; then
		echo "error" > "$STATUS_FILE"
	fi
}

echo "$$" > "$PID_FILE"
echo "running" > "$STATUS_FILE"
trap cleanup EXIT INT TERM

# 1. Detect Architecture
ARCH=$(uname -m)
case "$ARCH" in
	x86_64)
		TARGET_ARCH="amd64"
		;;
	aarch64)
		TARGET_ARCH="arm64v8"
		;;
	armv7l|armv8l)
		TARGET_ARCH="armv7"
		;;
	i386|i686)
		TARGET_ARCH="i386"
		;;
	*)
		log "Error: Architecture $ARCH is not supported by official RustDesk binary releases."
		exit 1
		;;
esac

log "Detected architecture: $ARCH -> $TARGET_ARCH"

# 2. Get download URL
log "Fetching latest release info from GitHub..."
rm -f "$TMP_API"
CURL_ERR=$(curl -fsSL --connect-timeout 10 --max-time 20 "$RELEASE_API" -o "$TMP_API" 2>&1)
if [ $? -ne 0 ] || [ ! -s "$TMP_API" ]; then
	log "Error: Failed to fetch release info from GitHub${CURL_ERR:+: $CURL_ERR}"
	exit 1
fi

DOWNLOAD_URL=$(grep "browser_download_url.*linux-${TARGET_ARCH}\.zip" "$TMP_API" | cut -d '"' -f 4 | head -n 1)
rm -f "$TMP_API"

if [ -z "$DOWNLOAD_URL" ]; then
	log "Error: Could not find download URL for $TARGET_ARCH."
	exit 1
fi

log "Download URL: $DOWNLOAD_URL"

# 3. Download
log "Downloading..."
rm -f "$TMP_ZIP"
CURL_ERR=$(curl -fsSL --connect-timeout 15 --speed-limit 1024 --speed-time 30 --max-time 300 "$DOWNLOAD_URL" -o "$TMP_ZIP" 2>&1)
if [ $? -ne 0 ] || [ ! -s "$TMP_ZIP" ]; then
	log "Error: Failed to download zip file${CURL_ERR:+: $CURL_ERR}"
	exit 1
fi

# 4. Extract
log "Extracting..."
rm -rf "$TMP_DIR"
mkdir -p "$TMP_DIR"
unzip -q -o "$TMP_ZIP" -d "$TMP_DIR"
if [ $? -ne 0 ]; then
	log "Error: Failed to extract zip file."
	exit 1
fi

# The zip contains a folder named something like amd64/, arm64v8/, so we find hbbs and hbbr inside it
HBBS_FILE=$(find "$TMP_DIR" -name "hbbs" -type f | head -n 1)
HBBR_FILE=$(find "$TMP_DIR" -name "hbbr" -type f | head -n 1)

if [ -z "$HBBS_FILE" ] || [ -z "$HBBR_FILE" ]; then
	log "Error: Could not find hbbs or hbbr inside the extracted archive."
	exit 1
fi

# 5. Stop service if running
/etc/init.d/rustdeskd stop 2>/dev/null

# 6. Install
log "Installing binaries ($TARGET_COMP) to $BIN_DIR..."
if [ "$TARGET_COMP" = "all" ] || [ "$TARGET_COMP" = "hbbs" ]; then
	if ! mv -f "$HBBS_FILE" "$BIN_DIR/hbbs"; then
		log "Error: Failed to install hbbs to $BIN_DIR."
		exit 1
	fi
	chmod +x "$BIN_DIR/hbbs"
fi
if [ "$TARGET_COMP" = "all" ] || [ "$TARGET_COMP" = "hbbr" ]; then
	if ! mv -f "$HBBR_FILE" "$BIN_DIR/hbbr"; then
		log "Error: Failed to install hbbr to $BIN_DIR."
		exit 1
	fi
	chmod +x "$BIN_DIR/hbbr"
fi

# Clean up
rm -rf "$TMP_DIR" "$TMP_ZIP"

# 7. Start service
/etc/init.d/rustdeskd start 2>/dev/null

UPDATED_OK=1
echo "success" > "$STATUS_FILE"
log "Update completed successfully!"
exit 0
