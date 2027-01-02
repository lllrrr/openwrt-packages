#!/bin/sh
# Zora (zora-core + luci-theme-zora + zorad v4) installer for OpenWrt
# Usage: sh install.sh [--theme-only] [--no-start]
set -e

THEME_ONLY=0
NO_START=0
for arg in "$@"; do
	case "$arg" in
		--theme-only) THEME_ONLY=1 ;;
		--no-start)   NO_START=1 ;;
		-h|--help)
			cat <<'EOF'
Usage: sh install.sh [--theme-only] [--no-start]

Options:
  --theme-only  Install only luci-theme-zora (no nftables, curl, or zora-core required)
  --no-start    Install files without enabling or restarting services
  -h, --help    Show this help message
EOF
			exit 0
			;;
		*)
			echo "error: unknown option: $arg" >&2
			echo "Usage: sh install.sh [--theme-only] [--no-start]" >&2
			exit 1
			;;
	esac
done

HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/root"
THEME="$HERE/luci-theme-zora"

[ "$(id -u)" = "0" ] || { echo "error: must run as root" >&2; exit 1; }

copy_file_root() {
	_cf_src="$1"
	_cf_dst="$2"
	mkdir -p "$(dirname "$_cf_dst")"
	if [ -L "$_cf_src" ]; then
		rm -f "$_cf_dst"
		cp -Pf "$_cf_src" "$_cf_dst"
		chown -h 0:0 "$_cf_dst" 2>/dev/null || true
	else
		cp -f "$_cf_src" "$_cf_dst"
		chown 0:0 "$_cf_dst" 2>/dev/null || true
		if [ -x "$_cf_src" ]; then
			chmod 755 "$_cf_dst" 2>/dev/null || true
		else
			chmod 644 "$_cf_dst" 2>/dev/null || true
		fi
	fi
}

copy_tree() {
	_ct_src="$1"
	_ct_dst="$2"
	[ -d "$_ct_src" ] || return 0
	[ "$_ct_dst" = "/" ] || mkdir -p "$_ct_dst"
	(cd "$_ct_src" && find .) | while IFS= read -r _rel; do
		if [ "$_rel" = "." ]; then continue; fi
		_rel="${_rel#./}"
		_target="${_ct_dst%/}/$_rel"
		if [ -d "$_ct_src/$_rel" ] && [ ! -L "$_ct_src/$_rel" ]; then
			mkdir -p "$_target"
		else
			copy_file_root "$_ct_src/$_rel" "$_target"
		fi
	done
}

copy_root_safe() {
	_src="$1"
	_dst="$2"
	[ -d "$_src" ] || return 0
	(cd "$_src" && find .) | while IFS= read -r _rel; do
		if [ "$_rel" = "." ]; then continue; fi
		_rel="${_rel#./}"
		case "$_rel" in
			usr/sbin/zorad)
				# Avoid ETXTBSY if zorad is running; binary is replaced atomically below.
				continue
				;;
			etc/zora/autodirect.json|etc/zora/autodirect-priority.txt)
				# Preserve existing user configuration on upgrade.
				if [ -e "${_dst%/}/$_rel" ]; then continue; fi
				;;
		esac
		_target="${_dst%/}/$_rel"
		if [ -d "$_src/$_rel" ] && [ ! -L "$_src/$_rel" ]; then
			mkdir -p "$_target"
		else
			copy_file_root "$_src/$_rel" "$_target"
		fi
	done
}

cleanup_legacy_v3() {
	for _svc in zora-watch zora-daemon zora-dnslearn; do
		if [ -x "/etc/init.d/$_svc" ]; then
			"/etc/init.d/$_svc" stop >/dev/null 2>&1 || true
			"/etc/init.d/$_svc" disable >/dev/null 2>&1 || true
		fi
		if command -v killall >/dev/null 2>&1; then
			killall "$_svc" >/dev/null 2>&1 || true
		fi
		rm -f "/etc/init.d/$_svc" "/usr/sbin/$_svc" \
			/etc/rc.d/S*"$_svc" /etc/rc.d/K*"$_svc" 2>/dev/null || true
	done
	for _p in /proc/[0-9]*; do
		[ -r "$_p/cmdline" ] || continue
		_pid=${_p#/proc/}
		[ "$_pid" = "$$" ] && continue
		_cmd=$(tr '\0' ' ' < "$_p/cmdline" 2>/dev/null || true)
		case "$_cmd" in
			*"/usr/sbin/zora-watch"*|*"/usr/sbin/zora-daemon"*|*"/usr/sbin/zora-dnslearn"*)
				kill "$_pid" >/dev/null 2>&1 || true
				;;
		esac
	done
	rm -f /usr/libexec/rpcd/zora.core /usr/libexec/zora-realip /usr/sbin/zora-autodirect /usr/sbin/zora-update
	rm -rf /usr/lib/lua/zora
}

detect_arch() {
	case "$(uname -m 2>/dev/null)" in
		x86_64|amd64) echo "x86_64" ;;
		aarch64|arm64) echo "aarch64" ;;
		*) uname -m 2>/dev/null || echo "unknown" ;;
	esac
}

test_zorad_bin() {
	_bin="$1"
	_ok=1
	[ -f "$_bin" ] || return 1
	if [ -x "$_bin" ] && "$_bin" --version >/dev/null 2>&1; then
		return 0
	fi
	_tmp="/tmp/zorad-preflight.$$"
	if cp "$_bin" "$_tmp" 2>/dev/null && chmod 755 "$_tmp" 2>/dev/null && "$_tmp" --version >/dev/null 2>&1; then
		_ok=0
	fi
	rm -f "$_tmp" 2>/dev/null || true
	return "$_ok"
}

add_pkg() {
	case " $MISSING_PKGS " in
		*" $1 "*) ;;
		*) MISSING_PKGS="${MISSING_PKGS:+$MISSING_PKGS }$1" ;;
	esac
}

install_theme() {
	echo "==> installing luci-theme-zora files"
	copy_tree "$THEME/root" /
	copy_tree "$THEME/htdocs" /www
	copy_tree "$THEME/ucode" /usr/share/ucode/luci

	# uhttpd runs as non-root; enforce 755 dirs and 644 static assets to avoid 403
	for d in /www/luci-static /www/luci-static/resources /www/luci-static/resources/view \
		/usr/share/ucode/luci /usr/share/ucode/luci/template /usr/share/ucode/luci/template/themes \
		/usr/share/luci /usr/share/luci/menu.d /usr/share/rpcd /usr/share/rpcd/acl.d; do
		[ -d "$d" ] && chmod 755 "$d" 2>/dev/null || true
	done
	for d in /www/luci-static/zora /www/luci-static/resources/zora /www/luci-static/resources/view/zora \
		/usr/share/ucode/luci/template/themes/zora; do
		[ -d "$d" ] || continue
		chown -R 0:0 "$d" 2>/dev/null || true
		find "$d" -type d -exec chmod 755 {} + 2>/dev/null || true
		find "$d" -type f -exec chmod 644 {} + 2>/dev/null || true
	done
	chown 0:0 /www/zora-panel.html \
		/www/manifest.webmanifest \
		/www/luci-static/resources/menu-zora.js \
		/usr/share/luci/menu.d/luci-theme-zora.json \
		/usr/share/rpcd/acl.d/luci-theme-zora.json \
		/etc/uci-defaults/30_luci-theme-zora 2>/dev/null || true
	chmod 644 /www/zora-panel.html \
		/www/manifest.webmanifest \
		/www/luci-static/resources/menu-zora.js \
		/usr/share/luci/menu.d/luci-theme-zora.json \
		/usr/share/rpcd/acl.d/luci-theme-zora.json 2>/dev/null || true
	chmod 755 /etc/uci-defaults/30_luci-theme-zora 2>/dev/null || true

	if command -v uci >/dev/null 2>&1 && [ -f /etc/config/luci ]; then
		echo "==> registering LuCI theme"
		uci -q get luci.themes >/dev/null 2>&1 || uci -q set luci.themes=internal
		uci -q set luci.themes.Zora='/luci-static/zora'
		if [ "$1" = "activate" ]; then
			uci -q set luci.main.mediaurlbase='/luci-static/zora'
		fi
		uci -q commit luci
	fi

	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
}

if [ "$THEME_ONLY" = "1" ]; then
	[ -d "$THEME" ] || { echo "error: luci-theme-zora/ directory missing next to this script" >&2; exit 1; }
	install_theme activate
	if [ "$NO_START" = "0" ] && [ -x /etc/init.d/rpcd ]; then
		/etc/init.d/rpcd reload >/dev/null 2>&1 || true
	fi
	printf '\nInstalled luci-theme-zora (theme-only mode; Zora theme activated).\n'
	exit 0
fi

[ -d "$SRC" ] || { echo "error: root/ directory missing next to this script" >&2; exit 1; }

# Detect host architecture and bundled v4 zorad binary
ARCH=$(detect_arch)
BUNDLED_ZORAD=""
if [ -f "$HERE/bin/zorad-${ARCH}-musl" ]; then
	BUNDLED_ZORAD="$HERE/bin/zorad-${ARCH}-musl"
elif [ -f "$SRC/usr/sbin/zorad" ]; then
	BUNDLED_ZORAD="$SRC/usr/sbin/zorad"
fi

ZORAD_SRC=""
if [ -n "$BUNDLED_ZORAD" ] && test_zorad_bin "$BUNDLED_ZORAD"; then
	ZORAD_SRC="$BUNDLED_ZORAD"
elif [ -x /usr/sbin/zorad ] && /usr/sbin/zorad --version >/dev/null 2>&1; then
	ZORAD_SRC="/usr/sbin/zorad"
else
	echo "error: no runnable zorad binary found for arch '${ARCH}'" >&2
	echo "       expected: $HERE/bin/zorad-${ARCH}-musl or $SRC/usr/sbin/zorad" >&2
	exit 1
fi

# Detect package manager for actionable install hints
PKG_MGR="unknown"
if command -v apk >/dev/null 2>&1; then
	PKG_MGR="apk"
elif command -v opkg >/dev/null 2>&1; then
	PKG_MGR="opkg"
fi

echo "==> preflight check (mode: v4 zorad, arch: $ARCH, package manager: $PKG_MGR)"
NL='
'
MISSING_ITEMS=""
MISSING_PKGS=""

if ! command -v nft >/dev/null 2>&1; then
	MISSING_ITEMS="${MISSING_ITEMS}  - nft (nftables CLI)${NL}"
	add_pkg "nftables"
fi

if [ -n "$MISSING_ITEMS" ]; then
	printf '\nerror: required runtime dependencies for zora-core are missing:\n%s\n' "$MISSING_ITEMS" >&2
	case "$PKG_MGR" in
		apk)
			printf 'Install them first with:\n  apk update && apk add %s\n\n' "$MISSING_PKGS" >&2
			;;
		opkg)
			printf 'Install them first with:\n  opkg update && opkg install %s\n\n' "$MISSING_PKGS" >&2
			;;
		*)
			printf 'Install the missing packages (%s) using your package manager:\n' "$MISSING_PKGS" >&2
			printf '  OpenWrt 25.12+ (apk):  apk update && apk add %s\n' "$MISSING_PKGS" >&2
			printf '  OpenWrt <=24.10 (opkg): opkg update && opkg install %s\n\n' "$MISSING_PKGS" >&2
			;;
	esac
	printf 'Or install only the Zora LuCI theme (zero nftables/curl dependencies):\n' >&2
	printf '  sh install.sh --theme-only\n' >&2
	exit 1
fi

# Honest summary of detected vs missing optional plugins
OPT_DETECTED=""
OPT_MISSING=""
note_opt() {
	if [ "$1" = "1" ]; then
		OPT_DETECTED="${OPT_DETECTED:+$OPT_DETECTED, }$2"
	else
		OPT_MISSING="${OPT_MISSING:+$OPT_MISSING, }$2"
	fi
}

note_opt 1 "zorad (${ARCH} pure-Rust + CO-RE eBPF)"
if command -v curl >/dev/null 2>&1; then
	note_opt 1 "curl"
else
	note_opt 0 "curl (optional for HTTPS feeds/alerts/updates)"
fi

if command -v honk-core >/dev/null 2>&1 || [ -x /etc/init.d/honk ] || [ -f /etc/honk/config.dae ]; then
	note_opt 1 "honk"
elif [ -x /etc/init.d/openclash ]; then
	note_opt 1 "openclash"
else
	note_opt 0 "honk/openclash (direct-only mode)"
fi

[ -x /etc/init.d/qosmate ] && note_opt 1 "qosmate" || note_opt 0 "qosmate"
if command -v lucky >/dev/null 2>&1 || [ -x /etc/init.d/lucky ]; then
	note_opt 1 "lucky"
else
	note_opt 0 "lucky"
fi
command -v sing-box >/dev/null 2>&1 && note_opt 1 "sing-box" || note_opt 0 "sing-box"
command -v tcpdump >/dev/null 2>&1 && note_opt 1 "tcpdump" || note_opt 0 "tcpdump"
command -v jq >/dev/null 2>&1 && note_opt 1 "jq" || note_opt 0 "jq"

echo "    optional detected: ${OPT_DETECTED:-none}"
echo "    optional missing:  ${OPT_MISSING:-none}"

echo "==> installing zora-core files"
copy_root_safe "$SRC" /
if [ -n "$ZORAD_SRC" ] && [ "$ZORAD_SRC" != "/usr/sbin/zorad" ]; then
	echo "==> installing zorad binary ($ARCH)"
	mkdir -p /usr/sbin
	cp -f "$ZORAD_SRC" /usr/sbin/zorad.new
	chown 0:0 /usr/sbin/zorad.new 2>/dev/null || true
	chmod 755 /usr/sbin/zorad.new
	if ! /usr/sbin/zorad.new --version >/dev/null 2>&1; then
		rm -f /usr/sbin/zorad.new 2>/dev/null || true
		echo "error: staged /usr/sbin/zorad.new failed --version verification" >&2
		exit 1
	fi
	mv -f /usr/sbin/zorad.new /usr/sbin/zorad
fi
if [ -d "$THEME" ]; then
	install_theme activate
fi

echo "==> fixing permissions"
chown 0:0 /usr/sbin/zorad /etc/init.d/zorad /www/cgi-bin/zora-upload /www/cgi-bin/zora-download \
	/usr/share/rpcd/acl.d/zora-core.json 2>/dev/null || true
chmod 755 /usr/sbin/zorad /etc/init.d/zorad /www/cgi-bin/zora-upload /www/cgi-bin/zora-download 2>/dev/null || true
rm -f /usr/sbin/zora-autodirect /usr/sbin/zora-update 2>/dev/null || true
chmod 644 /usr/share/rpcd/acl.d/zora-core.json /etc/zora/autodirect-priority.txt 2>/dev/null || true

echo "==> preparing state directory"
mkdir -p /etc/zora /etc/zora/uploads /usr/share/nftables.d/ruleset-post
chown -R 0:0 /etc/zora 2>/dev/null || true
chmod 755 /etc/zora 2>/dev/null || true
for f in blocked_ips.json blocked.json names.json; do [ -s "/etc/zora/$f" ] || echo '{}' > "/etc/zora/$f"; done
if [ ! -s /etc/zora/features.json ]; then
	if [ -e /etc/zora/domains.json ] || [ -e /etc/zora/apps.json ] || [ -e /etc/zora/feeds.json ] || [ -e /etc/zora/gameqos.json ] || [ -e /etc/zora/domainblock.json ]; then
		echo '{"profile":"full","adblock":true,"feeds":true,"dns_learn":true,"dns_radar":true,"appid":true,"game_qos":true,"presence":true,"wg":true}' > /etc/zora/features.json
	else
		echo '{"profile":"light","adblock":false,"feeds":false,"dns_learn":false,"dns_radar":false,"appid":false,"game_qos":false,"presence":true,"wg":true}' > /etc/zora/features.json
	fi
fi
chmod 600 /etc/zora/*.json 2>/dev/null || true
chmod 644 /etc/zora/ui_prefs.json /etc/zora/bing.json /etc/zora/trusted_proxies.json /etc/zora/domainblock.* 2>/dev/null || true
ZORA_VER=""
if [ -x /usr/sbin/zorad ]; then
	ZORA_VER=$(/usr/sbin/zorad --version 2>/dev/null | awk '{print $2}' | head -n 1)
fi
if [ -z "$ZORA_VER" ] && [ -f "$HERE/Makefile" ]; then
	ZORA_VER=$(sed -n 's/^PKG_VERSION:=//p' "$HERE/Makefile" 2>/dev/null | head -n 1)
fi
if [ -n "$ZORA_VER" ]; then
	printf '%s\n' "$ZORA_VER" > /etc/zora/version
	chmod 644 /etc/zora/version
fi

if [ -x /usr/sbin/zorad ]; then
	echo "==> patching LuCI real-IP logger"
	if /usr/sbin/zorad realip-patch >/dev/null 2>&1; then
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi
fi

echo "==> stopping/removing legacy v3 services"
cleanup_legacy_v3

if [ "$NO_START" = "1" ]; then
	echo "==> skipping service start (--no-start)"
	exit 0
fi

echo "==> enabling zorad service"
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/zorad enable >/dev/null 2>&1 || true
/etc/init.d/zorad restart >/dev/null 2>&1 || true

_i=0
_ok=0
while [ "$_i" -lt 5 ]; do
	if ubus -S call zora.core status >/dev/null 2>&1; then
		_ok=1
		break
	fi
	sleep 1
	_i=$((_i + 1))
done
if [ "$_ok" = "1" ]; then
	echo "==> OK: zora.core is answering on ubus (zorad v4)"
else
	echo "==> WARN: ubus did not answer yet, check /etc/init.d/zorad status_detail"
fi
printf '\nInstalled Zora (zorad v4).\n'
