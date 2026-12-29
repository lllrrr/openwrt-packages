#!/bin/sh
# get-zora.sh — Guided remote CLI installer for Zora (OpenWrt)
# Usage:
#   sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
#   sh -c "$(wget -qO- https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
set -e

REPO_URL="https://github.com/rheatin/Zora"
API_LATEST="https://api.github.com/repos/rheatin/Zora/releases/latest"
RAW_VERSION_URL="https://raw.githubusercontent.com/rheatin/Zora/main/root/usr/lib/lua/zora/version.lua"
MODE="" REQ_VER="" MIRROR="" AUTO_YES=0 WORK="" FETCHER=""
RUNTIME_FLAG="" NO_START_FLAG="" V4_ELIGIBLE=0 PKG_UPDATED=0
FETCH_ERR="" STAGE="" VER=""

usage() {
	cat <<'EOF'
Zora Guided Installer for OpenWrt (apk & opkg)

Usage:
  sh get-zora.sh [options]
  sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)" -- [options]

Options:
  --theme-only         Install only luci-theme-zora (zero Lua/nftables/curl required)
  --full               Install full console (zora-core + luci-theme-zora)
  --v4                 Force v4 Rust daemon (zorad) mode
  --v3                 Force v3 Lua (zora-daemon / rpcd) mode
  --no-start           Install files without enabling or restarting services
  --uninstall          Remove Zora and restore Bootstrap LuCI theme
  --version <vX.Y.Z>   Install a specific release version (default: latest)
  --mirror <prefix>    GitHub download mirror prefix (e.g. https://ghfast.top/)
  -y, --yes            Non-interactive mode (auto-confirm dependency install)
  -h, --help           Show this help message
EOF
}

die() { echo "error: $1" >&2; exit 1; }
cleanup() { [ -n "$WORK" ] && [ -d "$WORK" ] && rm -rf "$WORK" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

while [ $# -gt 0 ]; do
	case "$1" in
		--theme-only) MODE="theme"; shift ;;
		--full)       MODE="full"; shift ;;
		--v4)         RUNTIME_FLAG="--v4"; shift ;;
		--v3)         RUNTIME_FLAG="--v3"; shift ;;
		--no-start)   NO_START_FLAG="--no-start"; shift ;;
		--uninstall)  MODE="uninstall"; shift ;;
		--version)    [ $# -ge 2 ] || die "--version requires a value"; REQ_VER="${2#v}"; shift 2 ;;
		--version=*)  REQ_VER="${1#--version=}"; REQ_VER="${REQ_VER#v}"; shift ;;
		--mirror)     [ $# -ge 2 ] || die "--mirror requires a URL prefix"; MIRROR="$2"; shift 2 ;;
		--mirror=*)   MIRROR="${1#--mirror=}"; shift ;;
		-y|--yes)     AUTO_YES=1; shift ;;
		-h|--help)    usage; exit 0 ;;
		--)           shift; break ;;
		*)            die "unknown option: $1 (try --help)" ;;
	esac
done

[ -z "$REQ_VER" ] || printf '%s' "$REQ_VER" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$' || die "invalid --version: $REQ_VER (expected X.Y.Z)"
if [ -n "$MIRROR" ]; then
	case "$MIRROR" in http://*|https://*) ;; *) die "invalid --mirror prefix: $MIRROR" ;; esac
	case "$MIRROR" in */) ;; *) MIRROR="${MIRROR}/" ;; esac
fi
[ "$(id -u)" = "0" ] || die "must run as root on OpenWrt"

detect_fetcher() {
	if command -v curl >/dev/null 2>&1; then FETCHER="curl"
	elif command -v wget >/dev/null 2>&1; then FETCHER="wget"
	elif command -v uclient-fetch >/dev/null 2>&1; then FETCHER="uclient-fetch"
	elif [ "$MODE" = "uninstall" ]; then FETCHER="none"
	else die "no HTTP client found (need curl, wget, or uclient-fetch)"
	fi
}

mirror_url() { [ -n "$MIRROR" ] && printf '%s%s' "$MIRROR" "$1" || printf '%s' "$1"; }
fetch_to() {
	case "$FETCHER" in
		curl)          curl -fsSL --connect-timeout 10 --max-time 120 -o "$2" "$1" ;;
		wget)          wget -q -T 30 -O "$2" "$1" ;;
		uclient-fetch) uclient-fetch -q -T 30 -O "$2" "$1" ;;
		*)             return 1 ;;
	esac
}

resolve_latest_version() {
	_lat=$(mirror_url "${REPO_URL}/releases/latest"); _ver=""
	if [ "$FETCHER" = "curl" ]; then
		_eff=$(curl -fsSLI --connect-timeout 10 --max-time 20 -o /dev/null -w '%{url_effective}' "$_lat" 2>/dev/null || true)
		_ver=$(printf '%s' "$_eff" | sed -n 's|.*/releases/tag/v\{0,1\}\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*|\1|p' | head -n 1)
	fi
	if [ -z "$_ver" ] && fetch_to "$_lat" "$WORK/latest.html" 2>/dev/null; then
		_ver=$(grep -oE '/releases/tag/v?[0-9]+\.[0-9]+\.[0-9]+' "$WORK/latest.html" 2>/dev/null | head -n 1 | sed 's|.*/v\{0,1\}||')
	fi
	if [ -z "$_ver" ] && fetch_to "$API_LATEST" "$WORK/latest.json" 2>/dev/null; then
		_ver=$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"v\{0,1\}\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' "$WORK/latest.json" | head -n 1)
	fi
	if [ -z "$_ver" ] && fetch_to "$(mirror_url "$RAW_VERSION_URL")" "$WORK/version.lua" 2>/dev/null; then
		_ver=$(sed -n 's/^return[[:space:]]*"\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' "$WORK/version.lua" 2>/dev/null | head -n 1)
	fi
	rm -f "$WORK/latest.html" "$WORK/latest.json" "$WORK/version.lua" 2>/dev/null || true
	[ -n "$_ver" ] || return 1
	printf '%s' "$_ver"
}

has_tty() { ( : < /dev/tty && : > /dev/tty ) 2>/dev/null; }
ask_tty() { printf '%s' "$1" > /dev/tty; IFS= read -r REPLY < /dev/tty || REPLY=""; }

pkg_install() {
	case "$PKG_MGR" in
		apk)
			if [ "$PKG_UPDATED" = "0" ]; then
				apk update || return 1
				PKG_UPDATED=1
			fi
			apk add "$@"
			;;
		opkg)
			if [ "$PKG_UPDATED" = "0" ]; then
				opkg update || return 1
				PKG_UPDATED=1
			fi
			opkg install "$@"
			;;
		*)
			return 1
			;;
	esac
}

offline_uninstall() {
	echo "==> stopping services"
	if [ -x /etc/init.d/zorad ]; then
		/etc/init.d/zorad stop    >/dev/null 2>&1 || true
		/etc/init.d/zorad disable >/dev/null 2>&1 || true
	fi
	/etc/init.d/zora-watch stop     >/dev/null 2>&1 || true
	/etc/init.d/zora-watch disable  >/dev/null 2>&1 || true
	/etc/init.d/zora-daemon stop    >/dev/null 2>&1 || true
	/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
	killall zora-dnslearn >/dev/null 2>&1 || true
	for _p in /proc/[0-9]*; do
		[ -r "$_p/cmdline" ] || continue
		_pid="${_p#/proc/}"
		[ "$_pid" = "$$" ] && continue
		_cmd=$(tr '\0' ' ' < "$_p/cmdline" 2>/dev/null || true)
		case "$_cmd" in
			*"/usr/sbin/zora-dnslearn"*)
				kill "$_pid" >/dev/null 2>&1 || true
				;;
		esac
	done

	echo "==> cleaning dnsmasq UCI hooks"
	if command -v uci >/dev/null 2>&1; then
		_sf=$(uci -q get dhcp.@dnsmasq[0].serversfile 2>/dev/null || true)
		case "$_sf" in
			/etc/zora/*) uci -q delete dhcp.@dnsmasq[0].serversfile || true ;;
		esac
		uci -q del_list dhcp.@dnsmasq[0].addnhosts='/etc/zora/domainblock.hosts' 2>/dev/null || true
		uci -q commit dhcp || true
	fi
	killall -HUP dnsmasq 2>/dev/null || true

	echo "==> restoring LuCI theme & dispatcher"
	if command -v uci >/dev/null 2>&1; then
		if [ "$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/zora" ]; then
			uci -q set luci.main.mediaurlbase='/luci-static/bootstrap'
		fi
		uci -q delete luci.themes.Zora || true
		uci -q commit luci || true
	fi
	if [ -f /usr/share/ucode/luci/dispatcher.uc.zora-orig ]; then
		mv /usr/share/ucode/luci/dispatcher.uc.zora-orig /usr/share/ucode/luci/dispatcher.uc
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi

	echo "==> removing files"
	rm -f  /usr/libexec/rpcd/zora.core /usr/libexec/zora-realip
	rm -f  /usr/sbin/zorad /usr/sbin/zora-watch /usr/sbin/zora-daemon /usr/sbin/zora-dnslearn /usr/sbin/zora-autodirect /usr/sbin/zora-update
	rm -f  /www/cgi-bin/zora-upload
	rm -f  /etc/init.d/zorad /etc/init.d/zora-watch /etc/init.d/zora-daemon /etc/rc.d/S*zorad /etc/rc.d/K*zorad
	rm -f  /etc/uci-defaults/30_luci-theme-zora
	rm -rf /usr/lib/lua/zora
	rm -f  /usr/share/rpcd/acl.d/zora-core.json /usr/share/rpcd/acl.d/luci-theme-zora.json /usr/share/luci/menu.d/luci-theme-zora.json
	rm -f  /www/luci-static/resources/menu-zora.js
	rm -rf /www/luci-static/zora /www/luci-static/resources/zora /www/luci-static/resources/view/zora /usr/share/ucode/luci/template/themes/zora
	rm -f  /usr/share/nftables.d/ruleset-post/90-zora-block.nft /usr/share/nftables.d/ruleset-post/92-zora-limit.nft
	rm -f  /etc/honk/inc/zora.dae /etc/sysctl.d/99-zora-ipv6.conf
	rm -rf /tmp/zora-v4-wal /tmp/zora-presence* /tmp/zora-traffic* /tmp/zora-honk* \
		/tmp/zora-dns* /tmp/zora-flow* /tmp/zora-login* /tmp/zora-events* \
		/tmp/zora-timeslice* /tmp/zora-update* /tmp/zora-bing* /tmp/zora-custom-wp* \
		/tmp/zora-proxy* /tmp/zora-wan* /tmp/zora-devapps* /var/run/zora-* \
		/tmp/luci-indexcache* /tmp/luci-modulecache
	nft delete table inet zora_block >/dev/null 2>&1 || true
	nft delete table inet zora_limit >/dev/null 2>&1 || true
	nft delete table inet zora_tag   >/dev/null 2>&1 || true
	rm -rf /etc/zora
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
}

# ---------- Step 1: Read-only Environment Probe ----------
probe_deps() {
	MISSING_PKGS=""; MISSING_DESC=""; OPT_DEPS_PKGS=""; OPT_DEPS_DESC=""; DAEMON_OK=0
	V4_ELIGIBLE=0
	case "$(uname -m 2>/dev/null)" in
		x86_64|amd64|aarch64|arm64)
			if [ "$RUNTIME_FLAG" != "--v3" ]; then V4_ELIGIBLE=1; fi
			;;
	esac

	if [ "$V4_ELIGIBLE" = "1" ]; then
		if ! command -v nft >/dev/null 2>&1; then
			MISSING_PKGS="${MISSING_PKGS:+$MISSING_PKGS }nftables"; MISSING_DESC="${MISSING_DESC:+$MISSING_DESC, }nft"
		fi
		if ! command -v curl >/dev/null 2>&1; then
			OPT_DEPS_PKGS="${OPT_DEPS_PKGS:+$OPT_DEPS_PKGS }curl"; OPT_DEPS_DESC="${OPT_DEPS_DESC:+$OPT_DEPS_DESC, }curl"
		fi
		if [ ! -f /etc/ssl/certs/ca-certificates.crt ] && [ ! -f /etc/ssl/cert.pem ]; then
			OPT_DEPS_PKGS="${OPT_DEPS_PKGS:+$OPT_DEPS_PKGS }ca-bundle"; OPT_DEPS_DESC="${OPT_DEPS_DESC:+$OPT_DEPS_DESC, }ca-bundle"
		fi
		if [ -x /usr/sbin/zorad ] && /usr/sbin/zorad --version >/dev/null 2>&1; then
			DAEMON_NOTE="zorad v4 (installed; Rust + CO-RE eBPF)"
		else
			DAEMON_NOTE="zorad v4 (static musl Rust + CO-RE eBPF)"
		fi
	else
		if ! command -v lua >/dev/null 2>&1 || ! lua -e 'require "luci.jsonc"; require "nixio.fs"; require "luci.sys"' < /dev/null >/dev/null 2>&1; then
			MISSING_PKGS="${MISSING_PKGS:+$MISSING_PKGS }luci-lua-runtime"; MISSING_DESC="${MISSING_DESC:+$MISSING_DESC, }lua/luci-lua-runtime"
		fi
		if ! command -v nft >/dev/null 2>&1; then
			MISSING_PKGS="${MISSING_PKGS:+$MISSING_PKGS }nftables"; MISSING_DESC="${MISSING_DESC:+$MISSING_DESC, }nft"
		fi
		if ! command -v curl >/dev/null 2>&1; then
			MISSING_PKGS="${MISSING_PKGS:+$MISSING_PKGS }curl"; MISSING_DESC="${MISSING_DESC:+$MISSING_DESC, }curl"
		fi
		if [ -x /usr/bin/ucode ] && [ -f /usr/lib/ucode/lua.so ] && [ -f /usr/lib/ucode/ubus.so ] && [ -f /usr/lib/ucode/uloop.so ] && [ -f /usr/lib/ucode/fs.so ]; then
			DAEMON_OK=1; DAEMON_NOTE="zora-daemon ready (ucode + lua/ubus/uloop/fs)"
		elif [ ! -x /usr/bin/ucode ]; then DAEMON_NOTE="rpcd exec fallback (missing ucode)"
		elif [ ! -f /usr/lib/ucode/lua.so ]; then DAEMON_NOTE="rpcd exec fallback (missing ucode-mod-lua)"
		elif [ ! -f /usr/lib/ucode/uloop.so ]; then DAEMON_NOTE="rpcd exec fallback (missing ucode-mod-uloop)"
		elif [ ! -f /usr/lib/ucode/ubus.so ]; then DAEMON_NOTE="rpcd exec fallback (missing ucode-mod-ubus)"
		else DAEMON_NOTE="rpcd exec fallback (missing ucode-mod-fs)"
		fi
	fi
}

DISTRO=$(uname -sr)
if [ -r /etc/openwrt_release ]; then
	_d=$(sed -n "s/^DISTRIB_DESCRIPTION=['\"]*\([^'\"]*\)['\"]*/\1/p" /etc/openwrt_release | head -n 1)
	if [ -n "$_d" ]; then DISTRO="$_d"; fi
fi
PKG_MGR="unknown"; PKG_ARCH=""
if command -v apk >/dev/null 2>&1; then PKG_MGR="apk"; PKG_ARCH=$(apk --print-arch 2>/dev/null || true)
elif command -v opkg >/dev/null 2>&1; then PKG_MGR="opkg"; PKG_ARCH=$(opkg print-architecture 2>/dev/null | awk '{a=$2} END{print a}')
fi
ARCH="$(uname -m)${PKG_ARCH:+ ($PKG_ARCH)}"
RAM_MB=$(awk '/^MemTotal:/ { printf "%d", int($2/1024) }' /proc/meminfo 2>/dev/null || echo "?")
LAN_IP=$(uci -q get network.lan.ipaddr 2>/dev/null | awk '{print $1}' | cut -d/ -f1)
[ -n "$LAN_IP" ] || LAN_IP="192.168.1.1"
CUR_ZORA="not installed"
if [ -f /etc/zora/version ]; then CUR_ZORA="v$(tr -d ' \t\r\n' < /etc/zora/version 2>/dev/null) (full)"
elif [ -f /www/luci-static/zora/cascade.css ]; then CUR_ZORA="theme-only"
fi

OPT_FOUND=""; OPT_ABSENT=""
chk_opt() { [ "$1" = "1" ] && OPT_FOUND="${OPT_FOUND:+$OPT_FOUND, }$2" || OPT_ABSENT="${OPT_ABSENT:+$OPT_ABSENT, }$2"; }
if command -v honk-core >/dev/null 2>&1 || [ -x /etc/init.d/honk ] || [ -f /etc/honk/config.dae ]; then chk_opt 1 "honk"
elif [ -x /etc/init.d/openclash ]; then chk_opt 1 "openclash"
elif command -v sing-box >/dev/null 2>&1; then chk_opt 1 "sing-box"
else chk_opt 0 "honk/openclash/sing-box"
fi
[ -x /etc/init.d/qosmate ] && chk_opt 1 "qosmate" || chk_opt 0 "qosmate"
if command -v lucky >/dev/null 2>&1 || [ -x /etc/init.d/lucky ]; then chk_opt 1 "lucky"; else chk_opt 0 "lucky"; fi
command -v tcpdump >/dev/null 2>&1 && chk_opt 1 "tcpdump" || chk_opt 0 "tcpdump"
command -v jq >/dev/null 2>&1 && chk_opt 1 "jq" || chk_opt 0 "jq"

detect_fetcher
probe_deps

if [ -n "$MISSING_DESC" ]; then
	DEPS_LINE="missing: $MISSING_DESC"
elif [ "$V4_ELIGIBLE" = "1" ]; then
	DEPS_LINE="all present (nft; zorad v4 requires no Lua)"
else
	DEPS_LINE="all present (lua, nft, curl)"
fi
if [ -n "$OPT_DEPS_DESC" ]; then
	DEPS_LINE="${DEPS_LINE} (recommended optional missing: ${OPT_DEPS_DESC})"
fi

printf '\n=== Zora Environment Probe ===\n'
printf '  %-16s %s\n' "System:"      "$DISTRO"
printf '  %-16s %s\n' "Arch / RAM:"  "$ARCH · ${RAM_MB} MB"
printf '  %-16s %s\n' "Pkg Manager:" "$PKG_MGR (http: $FETCHER)"
printf '  %-16s %s\n' "LAN IP:"      "$LAN_IP"
printf '  %-16s %s\n' "Zora Status:" "$CUR_ZORA"
printf '  %-16s %s\n' "Core Deps:"   "$DEPS_LINE"
printf '  %-16s %s\n' "RPC Backend:" "$DAEMON_NOTE"
printf '  %-16s %s\n' "Plugins (+):" "${OPT_FOUND:-none}"
printf '  %-16s %s\n' "Plugins (-):" "${OPT_ABSENT:-none}"
printf '\n'

# ---------- Step 2: Guided Mode Selection & Dependency Install ----------
if [ -z "$MODE" ]; then
	if [ "$AUTO_YES" = "1" ]; then MODE="full"
	elif has_tty; then
		printf 'Select installation mode:\n'
		printf '  [1] Theme Only (luci-theme-zora) — Zero Lua, styles LuCI immediately\n'
		printf '  [2] Full Console (zora-core + luci-theme-zora) — Dashboard, Traffic, AppID, Access Control\n'
		printf '  [3] Uninstall Zora & restore Bootstrap theme\n'
		ask_tty 'Choice [1-3] (default 2): '
		case "$REPLY" in 1) MODE="theme" ;; ""|2) MODE="full" ;; 3) MODE="uninstall" ;; *) die "invalid selection: $REPLY" ;; esac
	else
		die "non-interactive session: pass --theme-only, --full, or --uninstall"
	fi
fi

if [ "$MODE" = "uninstall" ] && [ "$AUTO_YES" != "1" ] && has_tty; then
	ask_tty 'Remove Zora files, state (/etc/zora), and restore Bootstrap theme? [y/N]: '
	case "$REPLY" in y|Y|yes|YES) ;; *) echo "Cancelled."; exit 0 ;; esac
fi

if [ "$MODE" = "full" ] && [ -n "$MISSING_PKGS" ]; then
	echo "Missing required packages for Full Console: $MISSING_PKGS"
	_do_inst=0
	if [ "$AUTO_YES" = "1" ]; then _do_inst=1
	elif has_tty; then
		ask_tty "Install ($MISSING_PKGS) via $PKG_MGR now? [y/N]: "
		case "$REPLY" in y|Y|yes|YES) _do_inst=1 ;; esac
	fi
	if [ "$_do_inst" = "1" ]; then
		if ! pkg_install $MISSING_PKGS; then
			if [ "$V4_ELIGIBLE" = "1" ]; then
				echo "warning: failed to install ($MISSING_PKGS) via $PKG_MGR; continuing best-effort" >&2
			else
				die "failed to install required packages ($MISSING_PKGS) via $PKG_MGR"
			fi
		fi
		detect_fetcher; probe_deps
		if [ -n "$MISSING_PKGS" ]; then
			if [ "$V4_ELIGIBLE" = "1" ]; then
				echo "warning: core dependency still missing: $MISSING_DESC" >&2
			else
				die "required dependencies still missing: $MISSING_DESC"
			fi
		fi
	elif [ "$V4_ELIGIBLE" = "1" ]; then
		echo "warning: skipped installing ($MISSING_PKGS); continuing best-effort" >&2
	else
		echo "Skipped dependency install. Re-run with --theme-only or install ($MISSING_PKGS) first."
		exit 0
	fi
fi

if [ "$MODE" = "full" ] && [ "$V4_ELIGIBLE" = "1" ] && [ -n "$OPT_DEPS_PKGS" ]; then
	echo "Recommended optional packages for HTTPS feeds/alerts/updates: $OPT_DEPS_PKGS"
	_do_opt=0
	if [ "$AUTO_YES" = "1" ]; then _do_opt=1
	elif has_tty; then
		ask_tty "Install recommended packages ($OPT_DEPS_PKGS) via $PKG_MGR now? [y/N]: "
		case "$REPLY" in y|Y|yes|YES) _do_opt=1 ;; esac
	fi
	if [ "$_do_opt" = "1" ]; then
		if pkg_install $OPT_DEPS_PKGS; then
			detect_fetcher; probe_deps
		else
			echo "warning: optional packages ($OPT_DEPS_PKGS) unavailable; continuing v4 install" >&2
		fi
	fi
fi

# ---------- Step 3: Fetch Release + Mandatory SHA-256 Verification ----------
fetch_and_extract_release() {
	FETCH_ERR=""; STAGE=""
	if ! command -v sha256sum >/dev/null 2>&1; then
		FETCH_ERR="sha256sum is required for release verification"
		return 1
	fi
	WORK=$(mktemp -d /tmp/zora-get.XXXXXX) || { FETCH_ERR="failed to create temp directory"; return 1; }
	if [ -n "$REQ_VER" ]; then
		VER="$REQ_VER"
	else
		VER=$(resolve_latest_version) || { FETCH_ERR="failed to resolve latest release tag (pass --version X.Y.Z or --mirror <prefix>)"; return 1; }
	fi
	echo "==> target version: v${VER}"

	TAR_NAME="zora-${VER}.tar.gz"; SHA_NAME="${TAR_NAME}.sha256"
	TAR_URL=$(mirror_url "${REPO_URL}/releases/download/v${VER}/${TAR_NAME}")
	SHA_URL=$(mirror_url "${REPO_URL}/releases/download/v${VER}/${SHA_NAME}")

	echo "==> downloading ${TAR_NAME} and checksum"
	if ! fetch_to "$SHA_URL" "$WORK/$SHA_NAME"; then
		FETCH_ERR="failed to download ${SHA_NAME}"
		return 1
	fi
	if ! fetch_to "$TAR_URL" "$WORK/$TAR_NAME"; then
		FETCH_ERR="failed to download ${TAR_NAME}"
		return 1
	fi

	echo "==> verifying SHA-256 checksum"
	DIGEST=$(awk 'NR==1 { print $1 }' "$WORK/$SHA_NAME" 2>/dev/null | tr 'A-F' 'a-f')
	if ! printf '%s' "$DIGEST" | grep -qE '^[0-9a-f]{64}$'; then
		FETCH_ERR="invalid SHA-256 checksum file"
		return 1
	fi
	printf '%s  %s\n' "$DIGEST" "$TAR_NAME" > "$WORK/$SHA_NAME"
	if ! (cd "$WORK" && sha256sum -c "$SHA_NAME" >/dev/null 2>&1); then
		FETCH_ERR="SHA-256 verification failed"
		return 1
	fi

	EXTRACT="$WORK/extract"; mkdir -p "$EXTRACT"
	if ! tar -xzof "$WORK/$TAR_NAME" -C "$EXTRACT"; then
		FETCH_ERR="failed to extract ${TAR_NAME}"
		return 1
	fi
	if [ -f "$EXTRACT/zora-${VER}/install.sh" ]; then STAGE="$EXTRACT/zora-${VER}"
	elif [ -f "$EXTRACT/install.sh" ]; then STAGE="$EXTRACT"
	else
		for _d in "$EXTRACT"/*; do
			if [ -f "$_d/install.sh" ]; then STAGE="$_d"; break; fi
		done
	fi
	if [ -z "$STAGE" ]; then
		FETCH_ERR="unexpected release archive layout"
		return 1
	fi
	return 0
}

if [ "$MODE" = "uninstall" ]; then
	if fetch_and_extract_release; then
		sh "$STAGE/uninstall.sh"
	else
		echo "==> release download unavailable (${FETCH_ERR:-offline}); running built-in offline uninstall" >&2
		offline_uninstall
	fi
else
	fetch_and_extract_release || die "$FETCH_ERR"
	case "$MODE" in
		theme) sh "$STAGE/install.sh" --theme-only $NO_START_FLAG ;;
		full)  sh "$STAGE/install.sh" $RUNTIME_FLAG $NO_START_FLAG ;;
	esac
fi

# ---------- Step 4: Honest Finish Summary ----------
printf '\n=== Zora Summary ===\n'
printf '  %-16s %s\n' "LuCI URL:" "http://${LAN_IP}/cgi-bin/luci/"
if [ "$MODE" = "uninstall" ]; then
	printf '  %-16s %s\n' "Status:" "Uninstalled (Bootstrap theme restored)"
elif [ "$MODE" = "theme" ]; then
	printf '  %-16s %s\n' "Active Mode:" "Theme-Only (luci-theme-zora v${VER})"
	printf '  %-16s %s\n' "Note:" "Zero Lua/core backend installed; re-run with --full anytime."
else
	probe_deps
	_zorad_mode=""
	if [ -r /etc/zora/zorad.conf ]; then
		_zorad_mode=$(sed -n 's/^[[:space:]]*ZORAD_MODE=["'\'']*\([a-z]*\)["'\'']*.*/\1/p' /etc/zora/zorad.conf 2>/dev/null | tail -n 1)
	fi
	if [ "$RUNTIME_FLAG" != "--v3" ] && [ -x /usr/sbin/zorad ] && [ -x /etc/init.d/zorad ] && /usr/sbin/zorad --version >/dev/null 2>&1; then
		if [ "$_zorad_mode" = "shadow" ]; then
			_active="Full Console v${VER} (zorad v4 shadow + v3 Lua primary)"
		else
			_active="Full Console v${VER} (zorad v4 Rust + CO-RE eBPF)"
		fi
	elif [ "$DAEMON_OK" = "1" ] && [ -x /usr/sbin/zora-daemon ] && /usr/bin/ucode -c /usr/sbin/zora-daemon >/dev/null 2>&1; then
		_active="Full Console v${VER} (zora-daemon)"
	else
		_active="Full Console v${VER} (${DAEMON_NOTE})"
	fi
	printf '  %-16s %s\n' "Active Mode:" "$_active"
	printf '  %-16s %s\n' "Plugins:" "detected: ${OPT_FOUND:-none}; missing: ${OPT_ABSENT:-none} (optional, degrade cleanly)"
fi
printf '\n'
