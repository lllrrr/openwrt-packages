#!/bin/sh
# OxiDNS LuCI app updater for OpenWrt (reusable, follows the latest release).
#
# Run on the router as root:
#   sh oxidns-openwrt-upgrade.sh                    # auto-detect latest release
#   VERSION=0.5.18 sh oxidns-openwrt-upgrade.sh     # pin a specific release
#
# What it does:
#   1. Detects apk (OpenWrt 24.10+/25.12) or opkg (22.03/23.05).
#   2. Resolves the latest release tag from GitHub (unless VERSION is set),
#      downloads sha256sums.txt and derives the exact package filenames from
#      it, so bumping PKG_RELEASE never requires changing this script.
#   3. Downloads luci-app-oxidns and (when published) luci-i18n-oxidns-zh-cn,
#      and verifies both with SHA-256 before installing anything.
#   4. Backs up /etc/oxidns and /etc/config/oxidns to /tmp.
#   5. Installs/upgrades the LuCI packages only, applies any
#      /etc/init.d/oxidns.apk-new, restarts rpcd and oxidns, and clears LuCI
#      caches.
#
# It does NOT touch /etc/oxidns/config.yaml, /etc/oxidns/api-auth.env, the
# OxiDNS core binary under /etc/oxidns/core, or any Geo data. Your API
# listener, credentials, core version and rule data are preserved.
#
# Optional environment overrides (for mirrors or offline verification):
#   REPO    - GitHub owner/repo (default: NetForgeCN/luci-app-oxidns)
#   API     - latest release metadata URL
#   BASE    - release download base URL
#   VERSION - pin X.Y.Z or vX.Y.Z (default: resolve latest)

set -eu

REPO="${REPO:-NetForgeCN/luci-app-oxidns}"
API="${API:-https://api.github.com/repos/${REPO}/releases/latest}"
BASE="${BASE:-https://github.com/${REPO}/releases/download}"

log() { printf '[oxidns-upgrade] %s\n' "$*"; }
die() { printf '[oxidns-upgrade] ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || die "must run as root"
case "$REPO" in
	*[!A-Za-z0-9._/-]*|*..*|/*|*/) die "unexpected REPO '$REPO'" ;;
esac

if command -v apk >/dev/null 2>&1; then
	PM=apk
	EXT=apk
elif command -v opkg >/dev/null 2>&1; then
	PM=opkg
	EXT=ipk
else
	die "neither apk nor opkg found"
fi
log "package manager: $PM ($EXT)"

if command -v wget >/dev/null 2>&1; then
	download() { wget -q -O "$2" "$1" || return 1; }
elif command -v curl >/dev/null 2>&1; then
	download() { curl -fsSL -o "$2" "$1" || return 1; }
else
	die "need wget or curl to download release assets"
fi
command -v sha256sum >/dev/null 2>&1 || die "sha256sum not found"

WORK="$(mktemp -d /tmp/oxidns-upgrade.XXXXXX)"
cd "$WORK"

if [ -z "${VERSION:-}" ]; then
	log "resolving latest release from GitHub API"
	download "$API" "$WORK/latest.json" || \
		die "cannot reach GitHub API; retry with VERSION=<version> sh $0"
	TAG="$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$WORK/latest.json" | head -1)"
	case "$TAG" in
		v[0-9]*.[0-9]*.[0-9]*) ;;
		*) die "unexpected tag_name '${TAG}'; pass VERSION=<version> explicitly" ;;
	esac
	VERSION="${TAG#v}"
else
	VERSION="$(printf '%s' "$VERSION" | sed 's/^v//')"
fi
printf '%s\n' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || \
	die "unexpected VERSION '$VERSION' (expected X.Y.Z or vX.Y.Z)"

log "target release: v${VERSION}"
download "${BASE}/v${VERSION}/sha256sums.txt" "$WORK/sha256sums.txt" || \
	die "cannot download sha256sums.txt for v${VERSION}"

# Derive exact filenames (including -rN) from the signed-off checksum manifest
# rather than hardcoding PKG_RELEASE in this script.
VREG="$(printf '%s' "$VERSION" | sed 's/\./\\./g')"
MAIN="$(grep -E "^[0-9a-fA-F]+[[:space:]]+\*?luci-app-oxidns_${VREG}(-r[0-9]+)?_all\.${EXT}\$" \
	"$WORK/sha256sums.txt" | head -1 | awk '{print $NF}' | sed 's/^\*//' || true)"
[ -n "$MAIN" ] || die "no luci-app-oxidns_${VERSION}[-rN]_all.${EXT} entry in sha256sums.txt"
case "$MAIN" in
	*[!A-Za-z0-9._-]*|*..*|*/*) die "unexpected package name '$MAIN'" ;;
esac

I18N="$(grep -E "^[0-9a-fA-F]+[[:space:]]+\*?luci-i18n-oxidns-zh-cn_${VREG}(-r[0-9]+)?_all\.${EXT}\$" \
	"$WORK/sha256sums.txt" | head -1 | awk '{print $NF}' | sed 's/^\*//' || true)"
if [ -n "$I18N" ]; then
	case "$I18N" in
		*[!A-Za-z0-9._-]*|*..*|*/*) die "unexpected package name '$I18N'" ;;
	esac
fi

: > "$WORK/.verify"
verify_entry() {
	name_reg="$(printf '%s' "$1" | sed 's/\./\\./g')"
	grep -E "^[0-9a-fA-F]+[[:space:]]+\*?${name_reg}\$" "$WORK/sha256sums.txt" | head -1
}

log "downloading $MAIN"
download "${BASE}/v${VERSION}/${MAIN}" "$WORK/${MAIN}" || die "download failed: $MAIN"
verify_entry "$MAIN" > "$WORK/.verify" || die "no SHA-256 entry for $MAIN"
INSTALL_FILES="$WORK/$MAIN"

if [ -n "$I18N" ]; then
	log "downloading $I18N"
	download "${BASE}/v${VERSION}/${I18N}" "$WORK/${I18N}" || die "download failed: $I18N"
	verify_entry "$I18N" >> "$WORK/.verify" || die "no SHA-256 entry for $I18N"
	INSTALL_FILES="$INSTALL_FILES $WORK/$I18N"
fi

sha256sum -c "$WORK/.verify" || die "checksum verification failed"
log "SHA-256 verified"

BACKUP="/tmp/oxidns-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP"
if [ -e /etc/oxidns ]; then
	cp -a /etc/oxidns "$BACKUP/etc-oxidns" || die "backup failed: /etc/oxidns"
fi
if [ -e /etc/config/oxidns ]; then
	cp -a /etc/config/oxidns "$BACKUP/config-oxidns" || die "backup failed: /etc/config/oxidns"
fi
log "config backed up to $BACKUP"

case "$PM" in
	apk)  log "currently installed: $(apk info -v luci-app-oxidns 2>/dev/null || echo none)" ;;
	opkg) log "currently installed: $(opkg list-installed luci-app-oxidns 2>/dev/null || echo none)" ;;
esac

if [ "$PM" = "apk" ]; then
	# shellcheck disable=SC2086
	apk add --allow-untrusted $INSTALL_FILES || die "apk install failed"
else
	# shellcheck disable=SC2086
	opkg install $INSTALL_FILES || die "opkg install failed"
fi

# Safety net: apk keeps protected init scripts as .apk-new; postinst normally
# handles this, but make sure no stale copy is left behind.
if [ -f /etc/init.d/oxidns.apk-new ]; then
	mv -f /etc/init.d/oxidns.apk-new /etc/init.d/oxidns
	chmod 0755 /etc/init.d/oxidns
	/etc/init.d/oxidns enable >/dev/null 2>&1 || true
	log "applied /etc/init.d/oxidns.apk-new"
fi

if [ -x /etc/init.d/rpcd ]; then
	/etc/init.d/rpcd restart >/dev/null 2>&1 || log "warning: rpcd restart failed"
fi
if [ -x /etc/init.d/oxidns ]; then
	/etc/init.d/oxidns restart >/dev/null 2>&1 || log "warning: oxidns restart failed"
fi
rm -f /tmp/luci-indexcache* 2>/dev/null || true
rm -rf /tmp/luci-modulecache/* 2>/dev/null || true

log "upgrade to v${VERSION} done (OxiDNS core, config and credentials untouched)"
log "verify:"
log "  ubus call luci.oxidns stats_summary | head -c 300"
log "  ubus call luci.oxidns status | jsonfilter -e '@.webui.url' -e '@.webui.local_only'"
log "  grep -A4 '^api:' /etc/oxidns/config.yaml"
log "browser: hard-refresh LuCI (Ctrl+F5) to clear cached JS/CSS"
