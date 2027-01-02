#!/bin/sh

export CFIP_UPDATE_REPO="${CFIP_UPDATE_REPO:-sammy0101/luci-app-cfip}"
export CFIP_UPDATE_STATE_FILE="${CFIP_RUN_DIR:-/var/run/cfip}/update_state.json"
export CFIP_UPDATE_LOCK_DIR="${CFIP_RUN_DIR:-/var/run/cfip}/update.lock"
export CFIP_APK_KEY_FILE="${CFIP_APK_KEY_FILE:-/etc/apk/keys/luci-app-cfip.pem}"
export CFIP_SYSUPGRADE_FILE="${CFIP_SYSUPGRADE_FILE:-/etc/sysupgrade.conf}"
export CFIP_INIT_CFIP="${CFIP_INIT_CFIP:-/etc/init.d/cfip}"
export CFIP_INIT_RPCD="${CFIP_INIT_RPCD:-/etc/init.d/rpcd}"
export CFIP_TMP_DIR="${CFIP_TMP_DIR:-/tmp}"

cfip_get_installed_version() {
	local ver=""
	if command -v apk >/dev/null 2>&1; then
		ver="$(apk list --installed --manifest luci-app-cfip 2>/dev/null | awk '$1 == "luci-app-cfip" { print $2; exit }' || true)"
		if [ -z "$ver" ]; then
			ver="$(apk list -I luci-app-cfip 2>/dev/null | awk '
			/^luci-app-cfip-/ {
				s = $1
				sub(/^luci-app-cfip-/, "", s)
				print s
				exit
			}' || true)"
		fi
	fi
	ver="${ver#v}"
	ver="${ver%%-r*}"
	printf '%s' "${ver:-unknown}"
}

cfip_ver_gt() {
	local a="${1#v}"
	local b="${2#v}"
	a="${a%%-r*}"
	b="${b%%-r*}"
	[ -z "$a" ] && return 1
	case "$b" in
		''|unknown) return 0 ;;
	esac
	awk -v a="$a" -v b="$b" '
	BEGIN {
		na = split(a, pa, ".")
		nb = split(b, pb, ".")
		n = (na > nb) ? na : nb
		for (i = 1; i <= n; i++) {
			va = (i <= na) ? (pa[i] + 0) : 0
			vb = (i <= nb) ? (pb[i] + 0) : 0
			if (va > vb) exit 0
			if (va < vb) exit 1
		}
		exit 1
	}'
}

cfip_apply_gh_proxy() {
	local url="$1"
	local proxy="$2"
	if [ -n "$proxy" ] && [ -n "$url" ]; then
		printf '%s/%s' "${proxy%/}" "$url"
	else
		printf '%s' "$url"
	fi
}

cfip_write_update_state() {
	local updating="$1"
	local status="$2"
	local cur_ver="$3"
	local latest_ver="$4"
	local msg="$5"
	local tmp_file="${CFIP_UPDATE_STATE_FILE}.tmp.$$"

	case "$updating" in
		1|true) updating=1 ;;
		*) updating=0 ;;
	esac

	cfip_init_dirs
	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_boolean "updating" "$updating"
	json_add_string "status" "$status"
	json_add_string "current_version" "$cur_ver"
	json_add_string "latest_version" "$latest_ver"
	json_add_string "message" "$(cfip_redact_text "$msg")"
	json_dump > "$tmp_file"
	mv "$tmp_file" "$CFIP_UPDATE_STATE_FILE"
}

cfip_resolve_release_from_html() {
	local repo="$1"
	local proxy="$2"
	local out_file="$3"
	local tmp_html="${CFIP_RUN_DIR}/upd_rel.$$.html"
	local tmp_assets="${CFIP_RUN_DIR}/upd_assets.$$.html"
	local rel_url tag assets_url apk_path pem_path apk_url="" pem_url="" ver

	rel_url="$(cfip_apply_gh_proxy "https://github.com/${repo}/releases/latest" "$proxy")"
	if ! curl -fsSL --connect-timeout 10 --max-time 25 "$rel_url" -o "$tmp_html" 2>/dev/null || [ ! -s "$tmp_html" ]; then
		rm -f "$tmp_html" "$tmp_assets"
		return 1
	fi

	tag="$(awk '
	match($0, /releases\/tag\/(v?[0-9][0-9A-Za-z._-]*)/) {
		s = substr($0, RSTART + 13, RLENGTH - 13)
		sub(/["'\''?#<].*/, "", s)
		if (s != "") { print s; exit }
	}' "$tmp_html")"

	if [ -z "$tag" ]; then
		rm -f "$tmp_html" "$tmp_assets"
		return 1
	fi

	assets_url="$(cfip_apply_gh_proxy "https://github.com/${repo}/releases/expanded_assets/${tag}" "$proxy")"
	if curl -fsSL --connect-timeout 10 --max-time 25 "$assets_url" -o "$tmp_assets" 2>/dev/null && [ -s "$tmp_assets" ]; then
		apk_path="$(awk -v repo="$repo" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+\\.apk") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$tmp_assets")"
		pem_path="$(awk -v repo="$repo" '
		match($0, "/" repo "/releases/download/[^\"'\''<> ]+/luci-app-cfip\\.pem") {
			print substr($0, RSTART, RLENGTH); exit
		}' "$tmp_assets")"
		[ -n "$apk_path" ] && apk_url="https://github.com${apk_path}"
		[ -n "$pem_path" ] && pem_url="https://github.com${pem_path}"
	fi

	if [ -z "$apk_url" ]; then
		ver="${tag#v}"
		apk_url="https://github.com/${repo}/releases/download/${tag}/luci-app-cfip-${ver}-r1.apk"
		pem_url="https://github.com/${repo}/releases/download/${tag}/luci-app-cfip.pem"
	fi

	rm -f "$tmp_html" "$tmp_assets"
	printf '%s|%s|%s\n' "${tag#v}" "$apk_url" "$pem_url" > "$out_file"
	return 0
}

cfip_resolve_release_from_api() {
	local repo="$1"
	local proxy="$2"
	local out_file="$3"
	local tmp_json="${CFIP_RUN_DIR}/upd_rel.$$.json"
	local api_url tag apk_url pem_url

	api_url="$(cfip_apply_gh_proxy "https://api.github.com/repos/${repo}/releases/latest" "$proxy")"
	if ! curl -fsSL --connect-timeout 10 --max-time 20 "$api_url" -o "$tmp_json" 2>/dev/null || [ ! -s "$tmp_json" ]; then
		rm -f "$tmp_json"
		return 1
	fi

	tag="$(jsonfilter -i "$tmp_json" -e '@.tag_name' 2>/dev/null || true)"
	apk_url="$(awk -F'"' '{
		for (i = 1; i <= NF; i++) {
			if ($i == "browser_download_url" && (i + 2) <= NF && $(i + 2) ~ /\.apk$/) {
				print $(i + 2); exit
			}
		}
	}' "$tmp_json")"
	pem_url="$(awk -F'"' '{
		for (i = 1; i <= NF; i++) {
			if ($i == "browser_download_url" && (i + 2) <= NF && $(i + 2) ~ /luci-app-cfip\.pem$/) {
				print $(i + 2); exit
			}
		}
	}' "$tmp_json")"

	rm -f "$tmp_json"
	if [ -z "$tag" ] || [ -z "$apk_url" ]; then
		return 1
	fi

	printf '%s|%s|%s\n' "${tag#v}" "$apk_url" "$pem_url" > "$out_file"
	return 0
}

cfip_resolve_latest_release() {
	local repo="${1:-$CFIP_UPDATE_REPO}"
	local proxy="${2:-}"
	local out_file="$3"

	cfip_init_dirs
	if [ -n "$proxy" ]; then
		cfip_resolve_release_from_html "$repo" "$proxy" "$out_file" && return 0
		cfip_resolve_release_from_api "$repo" "$proxy" "$out_file" && return 0
	else
		cfip_resolve_release_from_api "$repo" "" "$out_file" && return 0
		cfip_resolve_release_from_html "$repo" "" "$out_file" && return 0
	fi
	return 1
}

cfip_check_update() {
	local repo="$CFIP_UPDATE_REPO"
	local proxy cur_ver res_file raw_line latest_ver raw_apk raw_pem apk_url pem_url has_update=0

	cur_ver="$(cfip_get_installed_version)"
	proxy="$(cfip_get_github_proxy)"
	cfip_init_dirs
	res_file="${CFIP_RUN_DIR}/upd_check.$$.txt"

	if ! cfip_resolve_latest_release "$repo" "$proxy" "$res_file"; then
		rm -f "$res_file"
		# shellcheck disable=SC1091
		. /usr/share/libubox/jshn.sh
		json_init
		json_add_boolean "ok" 0
		json_add_string "current_version" "$cur_ver"
		json_add_string "mirror" "$proxy"
		json_add_string "message" "Failed to fetch release info; check network or GitHub mirror"
		json_dump
		return 0
	fi

	raw_line="$(cat "$res_file" 2>/dev/null || true)"
	rm -f "$res_file"

	latest_ver="$(printf '%s' "$raw_line" | awk -F'|' '{print $1}')"
	raw_apk="$(printf '%s' "$raw_line" | awk -F'|' '{print $2}')"
	raw_pem="$(printf '%s' "$raw_line" | awk -F'|' '{print $3}')"
	apk_url="$(cfip_apply_gh_proxy "$raw_apk" "$proxy")"
	pem_url="$(cfip_apply_gh_proxy "$raw_pem" "$proxy")"

	if cfip_ver_gt "$latest_ver" "$cur_ver"; then
		has_update=1
	fi

	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_boolean "ok" 1
	json_add_boolean "has_update" "$has_update"
	json_add_string "current_version" "$cur_ver"
	json_add_string "latest_version" "$latest_ver"
	json_add_string "apk_url" "$apk_url"
	json_add_string "pem_url" "$pem_url"
	json_add_string "mirror" "$proxy"
	json_add_string "message" "$([ "$has_update" = "1" ] && printf 'New version available: v%s' "$latest_ver" || printf 'Already up to date (v%s)' "$cur_ver")"
	json_dump
}

cfip_run_self_update() {
	local repo="$CFIP_UPDATE_REPO"
	local proxy cur_ver res_file raw_line latest_ver raw_apk raw_pem apk_url pem_url
	local tmp_pem tmp_apk lock_pid_file old_pid key_ok=0 rc=1

	cfip_init_dirs
	lock_pid_file="${CFIP_UPDATE_LOCK_DIR}/pid"
	if ! mkdir "$CFIP_UPDATE_LOCK_DIR" 2>/dev/null; then
		if [ -f "$lock_pid_file" ]; then
			old_pid="$(cat "$lock_pid_file" 2>/dev/null || true)"
			if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
				return 0
			fi
		fi
		rm -rf "$CFIP_UPDATE_LOCK_DIR"
		mkdir "$CFIP_UPDATE_LOCK_DIR" 2>/dev/null || return 1
	fi
	printf '%s\n' "$$" > "$lock_pid_file"

	cur_ver="$(cfip_get_installed_version)"
	proxy="$(cfip_get_github_proxy)"
	res_file="${CFIP_RUN_DIR}/upd_apply.$$.txt"
	tmp_pem="${CFIP_TMP_DIR}/cfip_upd_pub.$$.pem"
	tmp_apk="${CFIP_TMP_DIR}/luci-app-cfip-upd.$$.apk"

	cfip_write_update_state 1 "checking" "$cur_ver" "" "Checking latest release via ${proxy:-direct}..."
	if ! cfip_resolve_latest_release "$repo" "$proxy" "$res_file"; then
		cfip_log ERROR "Self-update check failed (mirror=${proxy:-direct})"
		cfip_write_update_state 0 "failed" "$cur_ver" "" "Failed to resolve latest release; check network or mirror"
		rm -f "$res_file" "$tmp_pem" "$tmp_apk"
		rm -rf "$CFIP_UPDATE_LOCK_DIR"
		return 1
	fi

	raw_line="$(cat "$res_file" 2>/dev/null || true)"
	latest_ver="$(printf '%s' "$raw_line" | awk -F'|' '{print $1}')"
	raw_apk="$(printf '%s' "$raw_line" | awk -F'|' '{print $2}')"
	raw_pem="$(printf '%s' "$raw_line" | awk -F'|' '{print $3}')"
	apk_url="$(cfip_apply_gh_proxy "$raw_apk" "$proxy")"
	pem_url="$(cfip_apply_gh_proxy "$raw_pem" "$proxy")"

	cfip_write_update_state 1 "downloading" "$cur_ver" "$latest_ver" "Downloading luci-app-cfip v${latest_ver}..."
	cfip_log INFO "Self-update downloading v${latest_ver} from ${apk_url}"

	if [ -n "$pem_url" ]; then
		if curl -fsSL --connect-timeout 10 --max-time 30 "$pem_url" -o "$tmp_pem" 2>/dev/null && grep -q "BEGIN PUBLIC KEY" "$tmp_pem"; then
			mkdir -p "$(dirname "$CFIP_APK_KEY_FILE")"
			mv "$tmp_pem" "$CFIP_APK_KEY_FILE"
			if [ -f "$CFIP_SYSUPGRADE_FILE" ]; then
				grep -qxF "$CFIP_APK_KEY_FILE" "$CFIP_SYSUPGRADE_FILE" 2>/dev/null || \
					printf '%s\n' "$CFIP_APK_KEY_FILE" >> "$CFIP_SYSUPGRADE_FILE"
			fi
			key_ok=1
		fi
	fi

	if ! curl -fsSL --connect-timeout 15 --max-time 120 "$apk_url" -o "$tmp_apk" 2>/dev/null || [ ! -s "$tmp_apk" ]; then
		cfip_log ERROR "Self-update failed to download APK from $apk_url"
		cfip_write_update_state 0 "failed" "$cur_ver" "$latest_ver" "APK download failed; check network or GitHub mirror"
		rm -f "$res_file" "$tmp_pem" "$tmp_apk"
		rm -rf "$CFIP_UPDATE_LOCK_DIR"
		return 1
	fi

	cfip_write_update_state 1 "installing" "$cur_ver" "$latest_ver" "Installing v${latest_ver} via apk..."
	if [ "$key_ok" = "1" ] && [ -f "$CFIP_APK_KEY_FILE" ]; then
		if apk add --no-network "$tmp_apk" >/dev/null 2>&1 || { apk update >/dev/null 2>&1 && apk add "$tmp_apk" >/dev/null 2>&1; }; then
			rc=0
		fi
	else
		if apk add --no-network --allow-untrusted "$tmp_apk" >/dev/null 2>&1 || { apk update >/dev/null 2>&1 && apk add --allow-untrusted "$tmp_apk" >/dev/null 2>&1; }; then
			rc=0
		fi
	fi

	rm -f "$res_file" "$tmp_pem" "$tmp_apk"
	rm -rf "$CFIP_UPDATE_LOCK_DIR"

	if [ "$rc" -eq 0 ]; then
		cfip_log INFO "Self-updated luci-app-cfip from v${cur_ver} to v${latest_ver} via ${proxy:-direct}"
		cfip_write_update_state 0 "done" "$latest_ver" "$latest_ver" "Updated to v${latest_ver}"
		[ -x "$CFIP_INIT_CFIP" ] && "$CFIP_INIT_CFIP" reload >/dev/null 2>&1 || true
		[ -x "$CFIP_INIT_RPCD" ] && "$CFIP_INIT_RPCD" reload >/dev/null 2>&1 || true
		return 0
	else
		cfip_log ERROR "Self-update apk installation failed for v${latest_ver}"
		cfip_write_update_state 0 "failed" "$cur_ver" "$latest_ver" "apk add failed; check system storage or log"
		return 1
	fi
}

case "${1:-}" in
	apply)
		SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
		# shellcheck disable=SC1091
		. "${SCRIPT_DIR}/common.sh"
		trap 'rm -rf "$CFIP_UPDATE_LOCK_DIR"' EXIT INT TERM
		cfip_run_self_update
		;;
esac
