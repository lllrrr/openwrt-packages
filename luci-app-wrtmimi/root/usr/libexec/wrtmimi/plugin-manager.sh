#!/bin/sh
# WrtMiMi plugin self-update manager (OpenWrt 25+ / apk).
#
# Two actions, both called from the "About" page through luci.wrtmimi:
#   check   [tag]  query GitHub Releases and record whether a newer build exists
#   install [tag]  download the release packages and install them with apk
#
# Results go to JSON state files the UI polls. TASK_LOCK carries the pid of the
# running instance so the RPC layer can tell a busy worker from a dead one.
# Release metadata comes exclusively from the GitHub releases HTML page
# (with expanded_assets for the download links). Neither api.github.com nor
# releases.atom is used: the API is rate-limited on shared router WAN IPs and
# the Atom feed lags behind the releases page by several minutes.

REPO="OpenSourceVision/luci-app-wrtmimi"
RELEASES_URL="https://github.com/${REPO}/releases"
PLUGIN_MANAGER_REV="6"
TASK_STATE="/tmp/wrtmimi_plugin_task.json"
CHECK_FILE="/tmp/wrtmimi_plugin_check.json"
TASK_LOG="/tmp/log/wrtmimi-tasks.log"
PKG_DIR="/tmp/wrtmimi_plugin"
DEFAULT_CDNS="https://ghfast.top/ https://gh-proxy.com/ https://gh-proxy.org/ https://ghproxy.net/ https://gh.llkk.cc/ https://ghproxy.cc/ https://mirror.ghproxy.com/ https://gh.ddlc.top/ https://v6.gh-proxy.com/ https://edgeone.gh-proxy.com/"

log_task() {
	mkdir -p /tmp/log
	printf '[%s] [plugin] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$TASK_LOG"
}

get_uci() {
	local key="$1" def="$2" val
	val="$(uci -q get "wrtmimi.main.${key}")"
	if [ -n "$val" ]; then printf '%s' "$val"; else printf '%s' "$def"; fi
}

cdn_enabled() {
	[ "$(get_uci cdn_mode auto)" != "off" ]
}

cdn_list() {
	local custom
	custom="$(get_uci cdn_custom '')"
	printf '%s\n%s\n' "$custom" "$DEFAULT_CDNS" | tr ' ' '\n' | awk 'NF && !seen[$0]++'
}

prefix_url() {
	if [ "$1" = "direct" ]; then printf '%s' "$2"; return 0; fi
	case "$1" in
		*%s*) printf '%s' "$1" | sed "s|%s|$2|g" ;;
		*/) printf '%s%s' "$1" "$2" ;;
		*) printf '%s/%s' "$1" "$2" ;;
	esac
}

set_state() {
	ucode -e '
		let fs = require("fs");
		fs.writefile(ARGV[0], sprintf("%J\n", {
			status: ARGV[1],
			message: ARGV[2],
			tag: ARGV[3],
			version: ARGV[4],
			updated_at: time()
		}));
	' "$TASK_STATE" "$1" "$2" "$3" "$4" 2>/dev/null || true
}

# apk-tools 3 packages start with the "ADBd" magic (APKv3 data section), not a
# gzip tar stream, so a tar listing is the wrong validity check here.
valid_apk() {
	[ "$(head -c 4 "$1" 2>/dev/null)" = "ADBd" ]
}

# Installed package version: apk first, opkg fallback, source-build marker last.
installed_version() {
	local v
	v="$(awk '/^P:luci-app-wrtmimi$/{p=1;next} p && /^V:/{sub(/^V:/,""); print; exit}' /lib/apk/db/installed 2>/dev/null)"
	[ -n "$v" ] || v="$(awk '/^Package: luci-app-wrtmimi$/{p=1;next} p && /^Version:/{sub(/^Version:[ \t]*/,""); print; exit}' /usr/lib/opkg/status 2>/dev/null)"
	[ -n "$v" ] || v="$(tr -d '[:space:]' < /usr/libexec/wrtmimi/version 2>/dev/null)"
	printf '%s' "$v"
}

# Resolve the latest stable release (or an explicit tag) straight from the
# releases HTML page. GitHub's Atom feed is cached and lags behind the page
# (observed atom=261226.1328 vs page=261226.1342), hence this is the only source.
fetch_release_page() {
	local tag="$1" page_tmp assets_tmp resolved_tag rec _try ok
	page_tmp="/tmp/wrtmimi_rel.$$.$RANDOM.html"
	assets_tmp="/tmp/wrtmimi_assets.$$.$RANDOM.html"

	ok=0
	for _try in 1 2; do
		if curl -fsSL --connect-timeout 6 --max-time 15 \
			-H 'User-Agent: luci-app-wrtmimi' -H 'Cache-Control: no-cache' \
			"${RELEASES_URL}?nocache=$RANDOM$_try" -o "$page_tmp" 2>/dev/null; then
			ok=1
			break
		fi
	done
	if [ "$ok" != 1 ]; then
		rm -f "$page_tmp"; return 1;
	fi

	resolved_tag="$(ucode -e '
		let fs = require("fs");
		let html = fs.readfile(ARGV[0]) || "";
		let target = ARGV[1];
		let needle = "/releases/tag/";
		let tags = [];
		let off = 0;
		while (true) {
			let rest = substr(html, off);
			let p = index(rest, needle);
			if (p < 0) break;
			let s = substr(rest, p + length(needle));
			let m = match(s, /^([A-Za-z0-9._+-]+)/);
			if (m) push(tags, { tag: m[1], pos: off + p });
			off += p + length(needle);
		}
		if (target != "") {
			for (let i = 0; i < length(tags); i++)
				if (tags[i].tag == target) { print(target); exit(0); }
			exit(0);
		}
		/* The release carrying the "Latest" badge is the newest stable build. */
		let latest = index(html, "Label--success Label--large\">Latest");
		if (latest >= 0) {
			let best = "";
			for (let i = 0; i < length(tags); i++) {
				if (tags[i].pos <= latest) best = tags[i].tag;
				else break;
			}
			if (best != "") { print(best); exit(0); }
		}
		for (let i = 0; i < length(tags); i++) {
			if (match(tags[i].tag, /-(alpha|beta|rc|dev|test)/i) == null) {
				print(tags[i].tag); exit(0);
			}
		}
	' "$page_tmp" "$tag")"
	[ -n "$resolved_tag" ] || { rm -f "$page_tmp"; return 1; }

	# APK links live in the release's expanded_assets fragment; the releases
	# page body also mentions the apk filenames and serves as a fallback.
	for _try in 1 2; do
		curl -fsSL --connect-timeout 6 --max-time 12 -H "User-Agent: luci-app-wrtmimi" \
			"https://github.com/${REPO}/releases/expanded_assets/${resolved_tag}" \
			-o "$assets_tmp" 2>/dev/null && break
	done

	rec="$(ucode -e '
		let fs = require("fs");
		let assets = fs.readfile(ARGV[0]) || "";
		let page = fs.readfile(ARGV[1]) || "";
		let tag = ARGV[2];
		let repo = ARGV[3];
		let sources = (assets != "") ? [assets, page] : [page];
		let main = null, i18n = null;
		for (let s = 0; s < length(sources); s++) {
			let html = sources[s];
			let chunks = split(html, "/releases/download/");
			for (let i = 1; i < length(chunks); i++) {
				let raw = chunks[i];
				let q = index(raw, "\"");
				let seg = (q >= 0) ? substr(raw, 0, q) : raw;
				let p = index(seg, "/");
				if (p < 0) continue;
				let name = substr(seg, p + 1);
				if (match(name, /^luci-app-wrtmimi-[0-9][^\/]*\.apk$/)) {
					let m = match(name, /^luci-app-wrtmimi-([0-9][^-]*)\.apk$/);
					let ver = m ? m[1] : replace(tag, /^[vV]/, "");
					main = { name: name, url: "https://github.com/" + repo + "/releases/download/" + tag + "/" + name, size: 0, version: ver };
				} else if (match(name, /^luci-i18n-wrtmimi-zh-cn-[0-9][^\/]*\.apk$/)) {
					i18n = { name: name, url: "https://github.com/" + repo + "/releases/download/" + tag + "/" + name, size: 0 };
				}
			}
			if (main != null) break;
		}
		/* Release notes on the page embed the install command with apk names. */
		if (main == null) {
			let m = match(page, /luci-app-wrtmimi-([0-9][A-Za-z0-9._-]*)\.apk/);
			if (m) {
				let name = "luci-app-wrtmimi-" + m[1] + ".apk";
				main = { name: name, url: "https://github.com/" + repo + "/releases/download/" + tag + "/" + name, size: 0, version: m[1] };
			}
		}
		if (main == null) exit(0);
		let im = match(page, /luci-i18n-wrtmimi-zh-cn-([0-9][A-Za-z0-9._-]*)\.apk/);
		if (im && i18n == null) {
			let iname = "luci-i18n-wrtmimi-zh-cn-" + im[1] + ".apk";
			i18n = { name: iname, url: "https://github.com/" + repo + "/releases/download/" + tag + "/" + iname, size: 0 };
		}
		printf("%J", { tag: tag, version: main.version, main: main, i18n: i18n });
	' "$assets_tmp" "$page_tmp" "$resolved_tag" "$REPO")"
	rm -f "$page_tmp" "$assets_tmp"
	[ -n "$rec" ] || return 1
	printf '%s' "$rec"
}

# Returns "<source>\t<record>" from the releases page only.
find_release() {
	local tag="$1" res
	res="$(fetch_release_page "$tag")"
	if [ -n "$res" ]; then
		printf 'page\t%s\n' "$res"
		return 0
	fi
	return 1
}

rec_get() {
	ucode -e '
		let d = json(ARGV[0]);
		let k = ARGV[1];
		let v = (k == "main") ? (d.main ? d.main.url : "")
			: (k == "i18n") ? (d.i18n ? d.i18n.url : "")
			: d[k];
		print(v == null ? "" : v);
	' "$1" "$2" 2>/dev/null
}

do_check() {
	local tag="$1" installed hit src rec main_url version has_update
	installed="$(installed_version)"
	set_state "running" "Checking for updates..." "" ""

	hit="$(find_release "$tag")"
	if [ -z "$hit" ]; then
		log_task "update check: no release source reachable"
		ucode -e 'require("fs").writefile(ARGV[0], sprintf("%J\n", { ok: false, error: "No release source reachable. Check the network." }));' "$CHECK_FILE"
		set_state "error" "Check failed: no release source reachable" "" "$installed"
		return 1
	fi
	src="$(printf '%s' "$hit" | cut -f1)"
	rec="$(printf '%s' "$hit" | cut -f2-)"
	log_task "update check: release via ${src}"

	main_url="$(rec_get "$rec" main)"
	version="$(rec_get "$rec" version)"
	if [ -z "$main_url" ]; then
		ucode -e 'require("fs").writefile(ARGV[0], sprintf("%J\n", { ok: false, error: "No release package found for this repository yet." }));' "$CHECK_FILE"
		set_state "error" "Check failed: release has no package" "$tag" ""
		return 1
	fi

	has_update="$(ucode -e '
		let fs = require("fs");
		let d = json(ARGV[0]);
		let installed = ARGV[1];
		let has = false;
		if (installed != "" && d.version != installed) {
			/* apk version -t prints <, = or > to stdout; capture it
			 * instead of letting system() leak into the shell result. */
			function q(s) { return replace(s, /[^0-9A-Za-z._+-]/g, ""); }
			let p = fs.popen(sprintf("apk version -t %s %s 2>/dev/null", q(d.version), q(installed)), "r");
			let out = p ? trim(p.read("all")) : "";
			let rc = p ? p.close() : 1;
			has = (rc == 0 && out == ">");
		}
		d.ok = true;
		d.source = ARGV[2];
		d.installed = installed;
		d.has_update = has;
		d.pending = false;
		d.error = null;
		fs.writefile(ARGV[3], sprintf("%J\n", d));
		print(has ? "1" : "0");
	' "$rec" "$installed" "$src" "$CHECK_FILE" 2>/dev/null)"
	if [ "$has_update" = "1" ]; then
		set_state "done" "Update available" "$(rec_get "$rec" tag)" "$version"
	else
		set_state "done" "Already up to date" "" "$installed"
	fi
	return 0
}

do_install() {
	local tag="$1" hit src rec main_url i18n_url version ok=1 srcs
	set_state "running" "Preparing update..." "$tag" ""

	hit="$(find_release "$tag")"
	if [ -z "$hit" ]; then
		set_state "error" "Install failed: no release source reachable" "$tag" ""
		return 1
	fi
	src="$(printf '%s' "$hit" | cut -f1)"
	rec="$(printf '%s' "$hit" | cut -f2-)"
	main_url="$(rec_get "$rec" main)"
	i18n_url="$(rec_get "$rec" i18n)"
	tag="$(rec_get "$rec" tag)"
	version="$(rec_get "$rec" version)"
	if [ -z "$main_url" ]; then
		set_state "error" "Install failed: release has no package" "$tag" ""
		return 1
	fi

	rm -rf "$PKG_DIR"; mkdir -p "$PKG_DIR"
	set_state "running" "Downloading update..." "$tag" "$version"

	# Direct download only: plugin packages are small and outbound internet is
	# expected to be available.
	srcs="direct"
	local one url dest
	for one in $srcs; do
		url="$(prefix_url "$one" "$main_url")"
		dest="$PKG_DIR/main.apk"
		if curl -fsSL --connect-timeout 10 --max-time 300 -o "$dest" "$url" 2>/dev/null \
		   && valid_apk "$dest"; then
			log_task "downloaded ${main_url##*/} via ${one}"
			main_url=""
			break
		fi
		rm -f "$dest"
	done
	if [ -n "$main_url" ]; then
		set_state "error" "Install failed: download error" "$tag" "$version"
		return 1
	fi
	if [ -n "$i18n_url" ]; then
		for one in $srcs; do
			url="$(prefix_url "$one" "$i18n_url")"
			if curl -fsSL --connect-timeout 10 --max-time 300 -o "$PKG_DIR/i18n.apk" "$url" 2>/dev/null \
			   && valid_apk "$PKG_DIR/i18n.apk"; then
				log_task "downloaded ${i18n_url##*/} via ${one}"
				break
			fi
			rm -f "$PKG_DIR/i18n.apk"
		done
	fi

	set_state "running" "Installing..." "$tag" "$version"
	if apk add --allow-untrusted "$PKG_DIR/main.apk" >/tmp/log/wrtmimi-plugin-install.log 2>&1; then
		ok=0
	fi
	if [ "$ok" = 0 ] && [ -f "$PKG_DIR/i18n.apk" ]; then
		apk add --allow-untrusted "$PKG_DIR/i18n.apk" >>/tmp/log/wrtmimi-plugin-install.log 2>&1 || true
	fi
	rm -rf "$PKG_DIR"
	if [ "$ok" != 0 ]; then
		log_task "install failed: apk add returned non-zero"
		set_state "error" "Install failed: apk add error" "$tag" "$version"
		return 1
	fi

	ucode -e '
		let fs = require("fs");
		fs.writefile(ARGV[0], sprintf("%J\n", { ok: true, pending: false, has_update: false, tag: ARGV[1], version: ARGV[1], installed: ARGV[1], source: "install" }));
	' "$CHECK_FILE" "$version"
	log_task "installed ${tag}"
	set_state "done" "Updated to ${tag}" "$tag" "$(installed_version)"
	return 0
}

case "$1" in
	check) do_check "$2" ;;
	install) do_install "$2" ;;
	diag)
		echo "rev: ${PLUGIN_MANAGER_REV}"
		echo "installed: $(installed_version)"
		echo "metadata: releases page only (no atom, no api.github.com)"
		;;
	*)
		echo "Usage: $0 {check [tag]|install [tag]|diag}" >&2
		exit 1
		;;
esac
