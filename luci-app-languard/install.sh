#!/bin/sh
# Zora (zora-core + luci-theme-zora + zorad v4) installer for OpenWrt
# Usage: sh install.sh [--theme-only] [--no-start] [--v4|--v3]
set -e

THEME_ONLY=0
NO_START=0
RUNTIME_MODE="auto"
for arg in "$@"; do
	case "$arg" in
		--theme-only) THEME_ONLY=1 ;;
		--no-start)   NO_START=1 ;;
		--v4)         RUNTIME_MODE="v4" ;;
		--v3)         RUNTIME_MODE="v3" ;;
		-h|--help)
			cat <<'EOF'
Usage: sh install.sh [--theme-only] [--no-start] [--v4|--v3]

Options:
  --theme-only  Install only luci-theme-zora (no lua, nftables, curl, or zora-core required)
  --no-start    Install files without enabling or restarting services
  --v4          Force v4 Rust daemon (zorad) mode
  --v3          Force v3 Lua (zora-daemon / rpcd) mode
  -h, --help    Show this help message
EOF
			exit 0
			;;
		*)
			echo "error: unknown option: $arg" >&2
			echo "Usage: sh install.sh [--theme-only] [--no-start] [--v4|--v3]" >&2
			exit 1
			;;
	esac
done

HERE=$(cd "$(dirname "$0")" && pwd)
SRC="$HERE/root"
THEME="$HERE/luci-theme-zora"

[ "$(id -u)" = "0" ] || { echo "error: must run as root" >&2; exit 1; }

copy_tree() { [ -d "$1" ] || return 0; mkdir -p "$2"; (cd "$1" && tar -cf - .) | (cd "$2" && tar -xof -); }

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
		if [ -d "$_src/$_rel" ] && [ ! -L "$_src/$_rel" ]; then
			mkdir -p "${_dst%/}/$_rel"
		elif [ -L "$_src/$_rel" ]; then
			mkdir -p "$(dirname "${_dst%/}/$_rel")"
			cp -Pf "$_src/$_rel" "${_dst%/}/$_rel"
		else
			mkdir -p "$(dirname "${_dst%/}/$_rel")"
			cp -pf "$_src/$_rel" "${_dst%/}/$_rel"
		fi
	done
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
		find "$d" -type d -exec chmod 755 {} + 2>/dev/null || true
		find "$d" -type f -exec chmod 644 {} + 2>/dev/null || true
	done
	chmod 644 /www/luci-static/resources/menu-zora.js \
		/usr/share/luci/menu.d/luci-theme-zora.json \
		/usr/share/rpcd/acl.d/luci-theme-zora.json 2>/dev/null || true
	chmod 755 /etc/uci-defaults/30_luci-theme-zora 2>/dev/null || true

	if command -v uci >/dev/null 2>&1; then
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

# Detect host architecture and optional bundled v4 zorad binary
ARCH=$(detect_arch)
BUNDLED_ZORAD=""
if [ -f "$HERE/bin/zorad-${ARCH}-musl" ]; then
	BUNDLED_ZORAD="$HERE/bin/zorad-${ARCH}-musl"
elif [ -f "$SRC/usr/sbin/zorad" ]; then
	BUNDLED_ZORAD="$SRC/usr/sbin/zorad"
fi

USE_V4=0
ZORAD_SRC=""
case "$RUNTIME_MODE" in
	v4)
		if [ -n "$BUNDLED_ZORAD" ] && test_zorad_bin "$BUNDLED_ZORAD"; then
			USE_V4=1
			ZORAD_SRC="$BUNDLED_ZORAD"
		elif [ -x /usr/sbin/zorad ] && /usr/sbin/zorad --version >/dev/null 2>&1; then
			USE_V4=1
			ZORAD_SRC="/usr/sbin/zorad"
		else
			echo "error: --v4 requested, but no runnable zorad binary found for arch '${ARCH}'" >&2
			echo "       expected: $HERE/bin/zorad-${ARCH}-musl or $SRC/usr/sbin/zorad" >&2
			exit 1
		fi
		;;
	v3)
		USE_V4=0
		;;
	auto)
		if [ -n "$BUNDLED_ZORAD" ] && test_zorad_bin "$BUNDLED_ZORAD"; then
			USE_V4=1
			ZORAD_SRC="$BUNDLED_ZORAD"
		fi
		;;
esac

# Detect package manager for actionable install hints
PKG_MGR="unknown"
if command -v apk >/dev/null 2>&1; then
	PKG_MGR="apk"
elif command -v opkg >/dev/null 2>&1; then
	PKG_MGR="opkg"
fi

if [ "$USE_V4" = "1" ]; then
	echo "==> preflight check (mode: v4 zorad, arch: $ARCH, package manager: $PKG_MGR)"
else
	echo "==> preflight check (mode: v3 lua, arch: $ARCH, package manager: $PKG_MGR)"
fi
NL='
'
MISSING_ITEMS=""
MISSING_PKGS=""

LUA_READY=0
if command -v lua >/dev/null 2>&1 && lua -e 'require "luci.jsonc"; require "nixio.fs"; require "luci.sys"' < /dev/null >/dev/null 2>&1; then
	LUA_READY=1
fi

if [ "$USE_V4" = "0" ]; then
	if ! command -v lua >/dev/null 2>&1; then
		MISSING_ITEMS="${MISSING_ITEMS}  - lua (Lua 5.1 interpreter + luci.jsonc, nixio.fs, luci.sys)${NL}"
		add_pkg "luci-lua-runtime"
	elif [ "$LUA_READY" != "1" ]; then
		_mods=""
		for _m in luci.jsonc nixio.fs luci.sys; do
			lua -e "require '$_m'" < /dev/null >/dev/null 2>&1 || _mods="${_mods:+$_mods, }$_m"
		done
		MISSING_ITEMS="${MISSING_ITEMS}  - Lua modules missing: ${_mods:-luci.jsonc, nixio.fs, luci.sys}${NL}"
		add_pkg "luci-lua-runtime"
	fi
fi

if ! command -v nft >/dev/null 2>&1; then
	MISSING_ITEMS="${MISSING_ITEMS}  - nft (nftables CLI)${NL}"
	add_pkg "nftables"
fi

if [ "$USE_V4" = "0" ] && ! command -v curl >/dev/null 2>&1; then
	MISSING_ITEMS="${MISSING_ITEMS}  - curl${NL}"
	add_pkg "curl"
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
	printf 'Or install only the Zora LuCI theme (zero Lua/nftables/curl dependencies):\n' >&2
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

zora_daemon_ready() {
	_zd="${1:-/usr/sbin/zora-daemon}"
	[ -x /usr/bin/ucode ] \
		&& [ -f /usr/lib/ucode/lua.so ] \
		&& [ -f /usr/lib/ucode/ubus.so ] \
		&& [ -f /usr/lib/ucode/uloop.so ] \
		&& [ -f /usr/lib/ucode/fs.so ] \
		&& [ -f "$_zd" ] \
		&& /usr/bin/ucode -c "$_zd" >/dev/null 2>&1
}

zora_daemon_missing_reason() {
	if [ ! -x /usr/bin/ucode ]; then echo "missing ucode"
	elif [ ! -f /usr/lib/ucode/lua.so ]; then echo "missing ucode-mod-lua"
	elif [ ! -f /usr/lib/ucode/uloop.so ]; then echo "missing ucode-mod-uloop"
	elif [ ! -f /usr/lib/ucode/ubus.so ]; then echo "missing ucode-mod-ubus"
	elif [ ! -f /usr/lib/ucode/fs.so ]; then echo "missing ucode-mod-fs"
	else echo "ucode syntax check failed"
	fi
}

USE_DAEMON=0
if [ "$USE_V4" = "1" ]; then
	note_opt 1 "zorad (${ARCH} pure-Rust + CO-RE eBPF)"
	if command -v curl >/dev/null 2>&1; then
		note_opt 1 "curl"
	else
		note_opt 0 "curl (optional for HTTPS feeds/alerts/updates)"
	fi
	if [ "$LUA_READY" = "1" ]; then
		note_opt 1 "v3 Lua rollback fallback"
	else
		note_opt 0 "lua (optional v3 rollback fallback)"
	fi
elif zora_daemon_ready "$SRC/usr/sbin/zora-daemon"; then
	USE_DAEMON=1
	note_opt 1 "ucode-mod-lua+uloop (fast zora-daemon)"
else
	note_opt 0 "zora-daemon (rpcd exec fallback ($(zora_daemon_missing_reason)))"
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
if [ "$USE_V4" = "1" ] && [ -n "$ZORAD_SRC" ] && [ "$ZORAD_SRC" != "/usr/sbin/zorad" ]; then
	echo "==> installing zorad binary ($ARCH)"
	mkdir -p /usr/sbin
	cp -f "$ZORAD_SRC" /usr/sbin/zorad.new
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
chmod 755 /usr/sbin/zorad /etc/init.d/zorad 2>/dev/null || true
chmod 755 /usr/libexec/rpcd/zora.core /usr/libexec/zora-realip /www/cgi-bin/zora-upload \
	/usr/sbin/zora-watch /usr/sbin/zora-daemon /usr/sbin/zora-dnslearn /usr/sbin/zora-autodirect /usr/sbin/zora-update \
	/etc/init.d/zora-watch /etc/init.d/zora-daemon /usr/lib/lua/zora 2>/dev/null || true
chmod 644 /usr/lib/lua/zora/*.lua /usr/share/rpcd/acl.d/zora-core.json 2>/dev/null || true
chmod 644 /etc/zora/autodirect-priority.txt 2>/dev/null || true

echo "==> preparing state directory"
mkdir -p /etc/zora /etc/zora/uploads /usr/share/nftables.d/ruleset-post
for f in blocked_ips.json blocked.json names.json; do [ -s "/etc/zora/$f" ] || echo '{}' > "/etc/zora/$f"; done
if [ ! -s /etc/zora/features.json ]; then
	if [ -e /etc/zora/domains.json ] || [ -e /etc/zora/apps.json ] || [ -e /etc/zora/feeds.json ] || [ -e /etc/zora/gameqos.json ] || [ -e /etc/zora/domainblock.json ]; then
		echo '{"profile":"full","adblock":true,"feeds":true,"dns_learn":true,"dns_radar":true,"appid":true,"game_qos":true,"presence":true,"wg":true}' > /etc/zora/features.json
	else
		echo '{"profile":"light","adblock":false,"feeds":false,"dns_learn":false,"dns_radar":false,"appid":false,"game_qos":false,"presence":true,"wg":true}' > /etc/zora/features.json
	fi
fi
chmod 600 /etc/zora/*.json 2>/dev/null || true
ZORA_VER=""
if [ "$USE_V4" = "1" ] && [ -x /usr/sbin/zorad ]; then
	ZORA_VER=$(/usr/sbin/zorad --version 2>/dev/null | awk '{print $2}' | head -n 1)
fi
if [ -z "$ZORA_VER" ] && [ -f "$SRC/usr/lib/lua/zora/version.lua" ]; then
	ZORA_VER=$(sed -n 's/^return[[:space:]]*"\([^"]*\)".*/\1/p' "$SRC/usr/lib/lua/zora/version.lua" 2>/dev/null | head -n 1)
fi
if [ -n "$ZORA_VER" ]; then
	printf '%s\n' "$ZORA_VER" > /etc/zora/version
	chmod 644 /etc/zora/version
fi

if command -v lua >/dev/null 2>&1 && [ -f /usr/libexec/zora-realip ]; then
	echo "==> patching LuCI real-IP logger"
	if lua /usr/libexec/zora-realip < /dev/null >/dev/null 2>&1; then
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi
fi

if [ "$USE_V4" = "1" ]; then
	if [ "$NO_START" = "1" ]; then
		echo "==> skipping service start (--no-start)"
		exit 0
	fi
	ZORAD_MODE="primary"
	if [ -r /etc/zora/zorad.conf ]; then
		. /etc/zora/zorad.conf
	fi
	: "${ZORAD_MODE:=primary}"

	if [ "$ZORAD_MODE" = "shadow" ]; then
		echo "==> enabling zorad service (v4 shadow mode; keeping v3 primary on zora.core)"
		if zora_daemon_ready /usr/sbin/zora-daemon && [ -x /etc/init.d/zora-daemon ]; then
			[ -f /usr/libexec/rpcd/zora.core ] && chmod 644 /usr/libexec/rpcd/zora.core 2>/dev/null || true
			/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
			/etc/init.d/zora-daemon enable >/dev/null 2>&1 || true
			/etc/init.d/zora-daemon restart >/dev/null 2>&1 || true
		else
			[ -f /usr/libexec/rpcd/zora.core ] && chmod 755 /usr/libexec/rpcd/zora.core 2>/dev/null || true
			/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
			ubus list zora.core >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
		fi
		if [ -x /etc/init.d/zora-watch ]; then
			/etc/init.d/zora-watch enable >/dev/null 2>&1 || true
			/etc/init.d/zora-watch restart >/dev/null 2>&1 || true
		fi
		/etc/init.d/zorad enable >/dev/null 2>&1 || true
		/etc/init.d/zorad restart >/dev/null 2>&1 || true

		_i=0
		_ok=0
		while [ "$_i" -lt 5 ]; do
			if ubus -S call zora.v4 status >/dev/null 2>&1; then
				_ok=1
				break
			fi
			sleep 1
			_i=$((_i + 1))
		done
		if [ "$_ok" = "1" ]; then
			echo "==> OK: zora.v4 is answering on ubus (zorad v4 shadow)"
		else
			echo "==> WARN: zora.v4 did not answer yet, check /etc/init.d/zorad status_detail"
		fi
		printf '\nInstalled Zora (v4 zorad shadow on zora.v4; v3 Lua remains primary on zora.core).\n'
		exit 0
	fi

	echo "==> enabling zorad service (v4 primary mode)"
	if [ -x /etc/init.d/zora-daemon ]; then
		/etc/init.d/zora-daemon stop >/dev/null 2>&1 || true
		/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
	fi
	if [ -x /etc/init.d/zora-watch ]; then
		/etc/init.d/zora-watch stop >/dev/null 2>&1 || true
		/etc/init.d/zora-watch disable >/dev/null 2>&1 || true
	fi
	[ -f /usr/libexec/rpcd/zora.core ] && chmod 644 /usr/libexec/rpcd/zora.core 2>/dev/null || true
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
	printf '\nInstalled Zora (v4 zorad; instant rollback: /etc/init.d/zorad rollback).\n'
	exit 0
fi

if [ -x /etc/init.d/zorad ]; then
	/etc/init.d/zorad stop >/dev/null 2>&1 || true
	/etc/init.d/zorad disable >/dev/null 2>&1 || true
fi

if zora_daemon_ready /usr/sbin/zora-daemon && [ -x /etc/init.d/zora-daemon ]; then
	USE_DAEMON=1
	chmod 644 /usr/libexec/rpcd/zora.core
else
	USE_DAEMON=0
	echo "==> rpcd exec fallback ($(zora_daemon_missing_reason))"
	if [ -x /etc/init.d/zora-daemon ]; then
		/etc/init.d/zora-daemon stop >/dev/null 2>&1 || true
		/etc/init.d/zora-daemon disable >/dev/null 2>&1 || true
	fi
	chmod 755 /usr/libexec/rpcd/zora.core
fi
/etc/init.d/rpcd reload >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true

if [ "$NO_START" = "1" ]; then
	echo "==> skipping service start (--no-start)"
	exit 0
fi

echo "==> enabling service"
if [ "$USE_DAEMON" = "1" ]; then
	/etc/init.d/zora-daemon enable >/dev/null 2>&1 || true
	/etc/init.d/zora-daemon restart >/dev/null 2>&1 || true
else
	ubus list zora.core >/dev/null 2>&1 || /etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi
/etc/init.d/zora-watch enable >/dev/null 2>&1 || true
/etc/init.d/zora-watch restart >/dev/null 2>&1 || true

sleep 1
if ubus -S call zora.core status >/dev/null 2>&1; then
	echo "==> OK: zora.core is answering on ubus"
else
	echo "==> WARN: ubus did not answer yet, check /etc/init.d/rpcd restart"
fi
printf '\nInstalled Zora.\n'
