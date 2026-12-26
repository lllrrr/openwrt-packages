#!/bin/sh
# WRTBox core manager for reF1nd/sing-box-releases.
#
# The core binary always lives at CORE_PATH on flash. One switch (UCI
# cdn_mode) drives both the update check and the installer: with acceleration
# on, every configured CDN is raced and the fastest one serves the metadata
# and the archive; with it off, the direct GitHub endpoint is used on its own.
# The binary is swapped atomically and rolled back when it cannot be used.

REPO="reF1nd/sing-box-releases"
# Bump whenever the installer logic changes; printed by `diag` so the running
# revision on a device can be identified without guessing.
CORE_MANAGER_REV="9"
API_URL="https://api.github.com/repos/${REPO}/releases?per_page=25"
ATOM_URL="https://github.com/${REPO}/releases.atom"
CORE_PATH="/usr/libexec/wrtbox/sing-box"
CORE_BACKUP="/tmp/wrtbox-sing-box.bak"
ACTIVE_CONF="/etc/wrtbox/active.json"
DEFAULT_CDNS="https://ghfast.top/ https://gh-proxy.com/ https://gh-proxy.org/ https://ghproxy.net/ https://gh.llkk.cc/ https://ghproxy.cc/ https://mirror.ghproxy.com/ https://gh.ddlc.top/ https://v6.gh-proxy.com/ https://edgeone.gh-proxy.com/"
TASK_STATE="/tmp/wrtbox_core_task.json"
TASK_LOCK="/tmp/wrtbox_core_update.lock"
TASK_LOG="/tmp/log/wrtbox-tasks.log"
SOURCE_CACHE="/tmp/wrtbox_sources"
SOURCE_TTL=3600
RELEASE_CACHE="/tmp/wrtbox_release.json"
RELEASE_TTL=600
# A core uninstall stops the service and deletes the binary. Remember that it
# was running so the next install can resume it. This is a plain file rather
# than UCI because committing UCI fires procd's reload trigger; the timestamp
# keeps a stale flag from starting the service days later.
RESUME_FLAG="/etc/wrtbox/.resume-after-install"
RESUME_TTL=3600

log_task() {
	mkdir -p /tmp/log
	if [ -f "$TASK_LOG" ] && [ "$(wc -c < "$TASK_LOG" 2>/dev/null || echo 0)" -gt 524288 ]; then
		tail -n 300 "$TASK_LOG" > "${TASK_LOG}.tmp" && mv -f "${TASK_LOG}.tmp" "$TASK_LOG"
	fi
	printf '[%s] [core] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$TASK_LOG"
}

set_task_state() {
	local status="$1"
	local progress="$2"
	local message="$3"
	ucode -e '
		let fs = require("fs");
		fs.writefile(ARGV[0], sprintf("%J\n", {
			status: ARGV[1],
			progress: int(ARGV[2]),
			message: ARGV[3],
			updated_at: time()
		}));
	' "$TASK_STATE" "$status" "$progress" "$message" 2>/dev/null || true
}

get_uci() {
	local key="$1"
	local def="$2"
	local val
	val="$(uci -q get "wrtbox.main.${key}")"
	if [ -n "$val" ]; then
		printf '%s' "$val"
	else
		printf '%s' "$def"
	fi
}

json_get() {
	printf '%s' "$1" | ucode -e '
		let fs = require("fs");
		let d = json(fs.stdin.read("all"));
		let v = d[ARGV[0]];
		print((v == null) ? "" : v);
	' "$2" 2>/dev/null
}

detect_arch() {
	local machine has_avx2
	machine="$(uname -m)"
	case "$machine" in
		x86_64|amd64)
			has_avx2=0
			if grep -qE '(^| )avx2( |$)' /proc/cpuinfo 2>/dev/null; then
				has_avx2=1
			fi
			if [ "$has_avx2" -eq 1 ]; then
				echo "amd64-v3"
			else
				echo "amd64-v1"
			fi
			;;
		aarch64|arm64)
			echo "arm64"
			;;
		armv7l|armv7*)
			echo "armv7"
			;;
		armv6l|armv6*)
			echo "armv6"
			;;
		i386|i686)
			echo "386"
			;;
		mips64*)
			echo "mips64"
			;;
		mips*)
			if command -v apk >/dev/null 2>&1 && apk --print-arch 2>/dev/null | grep -q 'mipsel'; then
				echo "mipsle"
			else
				echo "mips"
			fi
			;;
		riscv64)
			echo "riscv64"
			;;
		*)
			echo "$machine"
			;;
	esac
}

# Prefix the raw URL with a mirror. "direct" means no acceleration.
prefix_url() {
	if [ "$1" = "direct" ]; then
		printf '%s' "$2"
		return 0
	fi
	case "$1" in
		*%s*)
			printf '%s' "$1" | sed "s|%s|$2|g"
			;;
		*/)
			printf '%s%s' "$1" "$2"
			;;
		*)
			printf '%s/%s' "$1" "$2"
			;;
	esac
}

# CDN acceleration is a two-state switch (uci cdn_mode): "auto" is on, "off"
# is direct. Both the update check and the installer go through these helpers,
# so the switch means exactly the same thing in both paths:
#   on  -> race every configured CDN, use the fastest, never touch direct
#   off -> use the direct GitHub endpoint alone, no probing at all
cdn_enabled() {
	[ "$(get_uci cdn_mode auto)" != "off" ]
}

# All configured mirrors, with the user-pinned prefix first.
cdn_list() {
	local custom
	custom="$(get_uci cdn_custom '')"
	printf '%s\n%s\n' "$custom" "$DEFAULT_CDNS" | tr ' ' '\n' | awk 'NF && !seen[$0]++'
}

# Race the release feed through every configured CDN in parallel and print
# "<latency_ms>\t<source>" lines sorted by latency. The cache key carries the
# mode and custom prefix, so changing the switch invalidates it. Pass 1 to
# force a fresh full probe for diagnostics: that measures mirrors even when
# acceleration is off and never writes the shared cache.
probe_sources() {
	local force="${1:-0}" now cached cts ctag tag tmp i prefix url res code ranked best

	if [ "$force" != 1 ] && ! cdn_enabled; then
		return 0
	fi

	tag="on:$(get_uci cdn_custom '')"
	[ "$force" = 1 ] && tag="probe"
	now="$(date +%s)"

	if [ "$force" != 1 ] && [ -f "$SOURCE_CACHE" ]; then
		cached="$(sed -n '1p' "$SOURCE_CACHE" 2>/dev/null)"
		cts="${cached%% *}"
		ctag="${cached##* }"
		case "$cts" in ''|*[!0-9]*) cts=0 ;; esac
		if [ "$ctag" = "$tag" ] && [ $((now - cts)) -lt "$SOURCE_TTL" ] && \
		   [ "$(wc -l < "$SOURCE_CACHE" 2>/dev/null || echo 0)" -gt 1 ]; then
			sed -n '2,$p' "$SOURCE_CACHE"
			return 0
		fi
	fi

	tmp="/tmp/wrtbox_probe_$$"
	rm -rf "$tmp"
	mkdir -p "$tmp"
	i=0
	for prefix in $(cdn_list); do
		i=$((i + 1))
		(
			url="$(prefix_url "$prefix" "$ATOM_URL")"
			res="$(curl -fsSL -o /dev/null -w '%{http_code} %{time_total}' \
				--connect-timeout 4 --max-time 6 -H "User-Agent: luci-app-wrtbox" \
				"$url" 2>/dev/null)"
			code="$(printf '%s' "$res" | awk '{ print $1 }')"
			case "$code" in
				''|*[!0-9]*) code=0 ;;
			esac
			if [ "$code" -ge 200 ] && [ "$code" -lt 400 ]; then
				printf '%s\t%s\n' "$(printf '%s' "$res" | awk '{ printf "%d", $2 * 1000 }')" "$prefix" > "${tmp}/${i}"
			fi
		) &
	done
	wait

	if [ -n "$(ls -A "$tmp" 2>/dev/null)" ]; then
		ranked="$(cat "${tmp}"/* 2>/dev/null | sort -n)"
		log_task "CDN latency probe: ${i} mirrors raced in parallel"
		printf '%s\n' "$ranked" | awk -F'\t' '{ printf "  %s  %s ms\n", $2, $1 }' | \
			while IFS= read -r line; do log_task "$line"; done
		best="$(printf '%s\n' "$ranked" | head -n 1)"
		log_task "CDN feed fastest: $(printf '%s' "$best" | cut -f2) ($(printf '%s' "$best" | cut -f1) ms)"
		if [ "$force" = 1 ]; then
			printf '%s\n' "$ranked"
		else
			{
				printf '%s %s\n' "$now" "$tag"
				printf '%s\n' "$ranked"
			} > "$SOURCE_CACHE"
			printf '%s\n' "$ranked"
		fi
		rm -rf "$tmp"
		return 0
	fi

	# No CDN answered: never cache an empty result, otherwise the next call
	# would be stuck for a whole TTL.
	rm -rf "$tmp"
	rm -f "$SOURCE_CACHE"
	log_task "source probe: no CDN mirror reachable"
	return 1
}

# The single source list shared by the update check and the core installer.
#   off -> "direct", nothing else, no probing
#   on  -> every CDN ranked by the feed probe, fastest first
# Direct GitHub is never appended when acceleration is on: mirrors only. When
# no CDN could be measured, fail instead of handing the caller eleven mirrors
# to try in turn - that serial fallback made a failed check take minutes.
ordered_sources() {
	local probed
	if ! cdn_enabled; then
		printf 'direct\n'
		return 0
	fi
	probed="$(probe_sources | awk '{ print $2 }')"
	[ -n "$probed" ] || return 1
	printf '%s\n' "$probed"
}

top_sources() {
	ordered_sources | awk 'NR <= 3'
}

# Measure every CDN against the real asset, in two stages:
#   1. handshake - a tiny parallel range request weeds out dead mirrors fast
#   2. speed test - each surviving mirror is measured on its own, with the
#      full WAN link, because the real download uses one source only.
# A single fully-parallel race splits the link ten ways and under-reports every
# mirror (measured: 114 KB/s parallel vs 367 KB/s alone for the same mirror),
# which also scrambles the ranking below the winner. Serial-only is accurate
# but wastes time waiting out dead mirrors (22s on the test device); the
# handshake removes those first. Every mirror, excluded ones included, is
# written to the task log with its status and measured speed.
rank_asset_sources() {
	local url="$1"
	local dir="/tmp/wrtbox_speed_$$"
	local i=0 count=0 alive=0 prefix code res u list ranked best best_kb
	local speed tt kb

	cdn_enabled || return 0
	list="$(cdn_list)"

	rm -rf "$dir"
	mkdir -p "$dir" || return 1
	for prefix in $list; do count=$((count + 1)); done
	log_task "CDN handshake: ${count} mirrors, tiny range in parallel"

	# Stage 1: parallel handshake. Only 2xx/3xx mirrors survive.
	i=0
	for prefix in $list; do
		i=$((i + 1))
		(
			u="$(prefix_url "$prefix" "$url")"
			res="$(curl -fsSL -r 0-1023 -o /dev/null -w '%{http_code} %{time_total}' \
				--connect-timeout 3 --max-time 4 \
				-H "User-Agent: luci-app-wrtbox" "$u" 2>/dev/null)"
			code="$(printf '%s' "$res" | awk '{ print $1 }')"
			case "$code" in ''|*[!0-9]*) code=0 ;; esac
			if [ "$code" -ge 200 ] && [ "$code" -lt 400 ]; then
				printf '%s\t%s\n' "$(printf '%s' "$res" | awk '{ printf "%d", $2 * 1000 }')" "$prefix" > "$dir/ok.$i"
			else
				printf '%s\t%s\n' "$code" "$prefix" > "$dir/bad.$i"
			fi
		) &
	done
	wait

	i=0
	for prefix in $list; do
		i=$((i + 1))
		if [ -f "$dir/ok.$i" ]; then
			alive=$((alive + 1))
			log_task "  ${prefix}  OK  ($(cut -f1 "$dir/ok.$i") ms to first byte)"
		else
			code="$(cut -f1 "$dir/bad.$i" 2>/dev/null)"
			if [ "${code:-0}" = "0" ]; then
				log_task "  ${prefix}  0 KB/s  (excluded: unreachable / timeout)"
			else
				log_task "  ${prefix}  0 KB/s  (excluded: http ${code})"
			fi
		fi
	done
	log_task "CDN speed test: ${alive} alive mirrors, one at a time (full bandwidth)"

	# Stage 2: serial bandwidth measurement on the surviving mirrors only.
	i=0
	for prefix in $list; do
		i=$((i + 1))
		[ -f "$dir/ok.$i" ] || continue
		u="$(prefix_url "$prefix" "$url")"
		res="$(curl -fsSL -r 0-524287 -o /dev/null \
			-w '%{http_code} %{speed_download} %{time_total}' \
			--connect-timeout 3 --max-time 5 \
			-H "User-Agent: luci-app-wrtbox" "$u" 2>/dev/null)"
		code="$(printf '%s' "$res" | awk '{ print $1 }')"
		speed="$(printf '%s' "$res" | awk '{ printf "%d", $2 }')"
		tt="$(printf '%s' "$res" | awk '{ print $3 }')"
		case "$code" in ''|*[!0-9]*) code=0 ;; esac
		case "$speed" in ''|*[!0-9]*) speed=0 ;; esac
		[ -n "$tt" ] || tt=0
		kb="$(awk -v s="$speed" 'BEGIN{ printf "%.0f", s/1024 }')"
		if [ "$code" -ge 200 ] && [ "$code" -lt 400 ] && [ "$speed" -gt 0 ]; then
			printf '%s\t%s\n' "$speed" "$prefix" > "$dir/speed.$i"
			log_task "  ${prefix}  ${kb} KB/s  (${tt}s)"
		else
			log_task "  ${prefix}  0 KB/s  (speed test failed / http ${code}, ${tt}s)"
		fi
	done

	ranked="$(cat "$dir"/speed.* 2>/dev/null | sort -rn)"
	if [ -n "$ranked" ]; then
		best="$(printf '%s\n' "$ranked" | head -n 1)"
		best_kb="$(awk -v s="$(printf '%s' "$best" | cut -f1)" 'BEGIN{ printf "%.0f", s/1024 }')"
		log_task "CDN fastest: $(printf '%s' "$best" | cut -f2) (${best_kb} KB/s)"
		printf '%s\n' "$ranked" | cut -f2
	else
		log_task "CDN speed test: no mirror served the range, falling back to feed-probe order"
	fi
	rm -rf "$dir"
}

get_current_version() {
	if [ -x "$CORE_PATH" ]; then
		"$CORE_PATH" version 2>/dev/null | awk '/sing-box version/{print $3; exit}'
	fi
}

service_running() {
	ubus -S call service list '{"name":"wrtbox"}' 2>/dev/null | grep -q '"running":true'
}

wait_running() {
	local n=0
	while [ "$n" -lt 8 ]; do
		service_running && return 0
		sleep 1
		n=$((n + 1))
	done
	return 1
}

resume_flag_valid() {
	[ -f "$RESUME_FLAG" ] || return 1
	local ts now
	ts="$(cat "$RESUME_FLAG" 2>/dev/null)"
	case "$ts" in
		''|*[!0-9]*) rm -f "$RESUME_FLAG"; return 1 ;;
	esac
	now="$(date +%s)"
	if [ $((now - ts)) -gt "$RESUME_TTL" ]; then
		rm -f "$RESUME_FLAG"
		return 1
	fi
	return 0
}

restore_backup_core() {
	[ -f "$CORE_BACKUP" ] || return 1
	cp -f "$CORE_BACKUP" "$CORE_PATH" || return 1
	chmod 0755 "$CORE_PATH"
	return 0
}

# Emit a resolved release as JSON: source tag arch asset_name url
print_release_json() {
	ucode -e '
		let tag = ARGV[0];
		let arch = ARGV[1];
		let asset_name = ARGV[2];
		let download_url = ARGV[3];
		let source = ARGV[4];
		printf("%J\n", {
			ok: true,
			source: source,
			tag: tag,
			published_at: "",
			arch: arch,
			asset_name: asset_name,
			size: 0,
			download_url: download_url
		});
	' "$2" "$3" "$4" "$5" "$1"
}

fetch_via_atom() {
	local target_tag="$1"
	local arch="$2"
	local prefix="$3"
	local atom_tmp="$4"
	local assets_tmp="$5"
	local atom_url exp_raw exp_url resolved_tag

	atom_url="$(prefix_url "$prefix" "$ATOM_URL")"
	if ! curl -fsSL --connect-timeout 6 --max-time 12 -H "User-Agent: luci-app-wrtbox" "$atom_url" -o "$atom_tmp" 2>/dev/null; then
		log_task "atom: cannot fetch ${atom_url}"
		return 1
	fi
	if ! grep -q '<entry>' "$atom_tmp" 2>/dev/null; then
		log_task "atom: unexpected payload from ${prefix}"
		return 1
	fi

	resolved_tag="$(ucode -e '
		let fs = require("fs");
		let xml = fs.readfile(ARGV[0]) || "";
		let target = ARGV[1];
		let entries = [];
		let chunks = split(xml, "<entry>");

		for (let i = 1; i < length(chunks); i++) {
			let raw = chunks[i];
			let e = index(raw, "</entry>");
			let body = (e >= 0) ? substr(raw, 0, e) : raw;
			let tag = "";

			let p = index(body, "Repository/");
			if (p >= 0) {
				let rest = substr(body, p + 11);
				let q = index(rest, "</id>");
				let idpart = (q >= 0) ? substr(rest, 0, q) : rest;
				let s = index(idpart, "/");
				if (s >= 0 && s + 1 < length(idpart))
					tag = substr(idpart, s + 1);
			}

			if (tag == "") continue;

			let pre = (match(tag, /-(alpha|beta|rc|dev|test)/i) != null)
				|| (index(body, "testing</code>") >= 0)
				|| (index(body, "testing&lt;/code&gt;") >= 0);

			push(entries, { tag: tag, pre: pre });
		}

		if (length(entries) == 0) exit(1);

		if (target != "") {
			for (let it in entries)
				if (it.tag == target) { print(target); exit(0); }
			exit(1);
		}

		for (let it in entries)
			if (!it.pre) { print(it.tag); exit(0); }
		exit(1);
	' "$atom_tmp" "$target_tag")"

	[ -n "$resolved_tag" ] || return 1

	exp_raw="https://github.com/${REPO}/releases/expanded_assets/${resolved_tag}"
	exp_url="$(prefix_url "$prefix" "$exp_raw")"

	if curl -fsSL --connect-timeout 6 --max-time 10 -H "User-Agent: luci-app-wrtbox" "$exp_url" -o "$assets_tmp" 2>/dev/null && \
	   grep -q '/releases/download/' "$assets_tmp" 2>/dev/null; then
		ucode -e '
			let fs = require("fs");
			let html = fs.readfile(ARGV[0]) || "";
			let tag = ARGV[1];
			let arch = ARGV[2];
			let repo = ARGV[3];

			let chunks = split(html, "/releases/download/");
			let names = [];

			for (let i = 1; i < length(chunks); i++) {
				let raw = chunks[i];
				let q = index(raw, "\"");
				let seg = (q >= 0) ? substr(raw, 0, q) : raw;
				let s = index(seg, "/");
				if (s < 0) continue;
				let name = substr(seg, s + 1);
				if (name == "" || index(names, name) >= 0) continue;
				push(names, name);
			}

			function scoreAsset(name, arch) {
				let low = lc(name);
				if (!match(low, /linux/)) return -1;
				if (!match(low, /\.tar\.gz$/)) return -1;
				if (match(low, /android|windows|darwin|macos|ios/)) return -1;

				let s = 0;
				if (arch == "amd64-v3") {
					if (!match(low, /amd64|x86_64/)) return -1;
					if (match(low, /amd64[-_]?v3/)) s += 100;
					else if (match(low, /amd64[-_]?v1/)) s += 30;
					else s += 60;
				} else if (arch == "amd64-v1") {
					if (!match(low, /amd64|x86_64/)) return -1;
					if (match(low, /amd64[-_]?v3/)) return -1;
					if (match(low, /amd64[-_]?v1/)) s += 100;
					else s += 80;
				} else if (arch == "arm64") {
					if (!match(low, /arm64|aarch64/)) return -1;
					s += 90;
				} else if (arch == "armv7") {
					if (!match(low, /armv7/)) return -1;
					s += 90;
				} else {
					if (!match(low, arch)) return -1;
					s += 80;
				}
				if (match(low, /musl/)) s += 20;
				else if (match(low, /purego/)) s += 15;
				else if (match(low, /glibc/)) s -= 20;
				return s;
			}

			let best = "";
			let bestScore = -1;
			for (let n in names) {
				let sc = scoreAsset(n, arch);
				if (sc > bestScore) {
					bestScore = sc;
					best = n;
				}
			}

			if (best == "") exit(1);

			printf("%J\n", {
				ok: true,
				source: "atom",
				tag: tag,
				published_at: "",
				arch: arch,
				asset_name: best,
				size: 0,
				download_url: "https://github.com/" + repo + "/releases/download/" + tag + "/" + best
			});
		' "$assets_tmp" "$resolved_tag" "$arch" "$REPO" && return 0
	fi

	# Deterministic asset names when the mirror blocks expanded_assets.
	local ver="${resolved_tag#v}"
	local cands=""
	case "$arch" in
		amd64-v3)
			cands="sing-box-${ver}-linux-amd64v3-musl.tar.gz sing-box-${ver}-linux-amd64v3-purego.tar.gz sing-box-${ver}-linux-amd64-musl.tar.gz sing-box-${ver}-linux-amd64-purego.tar.gz"
			;;
		amd64-v1)
			cands="sing-box-${ver}-linux-amd64-musl.tar.gz sing-box-${ver}-linux-amd64-purego.tar.gz"
			;;
		arm64)
			cands="sing-box-${ver}-linux-arm64-musl.tar.gz sing-box-${ver}-linux-arm64-purego.tar.gz"
			;;
		*)
			cands="sing-box-${ver}-linux-${arch}-musl.tar.gz sing-box-${ver}-linux-${arch}-purego.tar.gz sing-box-${ver}-linux-${arch}.tar.gz"
			;;
	esac

	local cand raw_dl probe_dl
	for cand in $cands; do
		raw_dl="https://github.com/${REPO}/releases/download/${resolved_tag}/${cand}"
		probe_dl="$(prefix_url "$prefix" "$raw_dl")"
		if curl -fsIL --connect-timeout 4 --max-time 6 -H "User-Agent: luci-app-wrtbox" "$probe_dl" >/dev/null 2>&1 || \
		   curl -fsSL -r 0-0 -o /dev/null --connect-timeout 4 --max-time 6 -H "User-Agent: luci-app-wrtbox" "$probe_dl" >/dev/null 2>&1; then
			print_release_json "atom-probe" "$resolved_tag" "$arch" "$cand" "$raw_dl"
			return 0
		fi
	done

	# Mirrors frequently reject HEAD/range probes yet still serve the file, so
	# hand the first candidate to the downloader instead of failing outright.
	cand="$(printf '%s\n' $cands | head -n 1)"
	raw_dl="https://github.com/${REPO}/releases/download/${resolved_tag}/${cand}"
	log_task "atom: asset probe failed, trying ${cand} anyway"
	print_release_json "atom-guess" "$resolved_tag" "$arch" "$cand" "$raw_dl"
	return 0
}

# Resolve the newest stable release (or an explicit tag) to a release and
# asset. Prints JSON.
fetch_release_info() {
	local target_tag="$1"
	local arch api_tmp atom_tmp assets_tmp prefix url rc tr_first
	arch="$(detect_arch)"
	api_tmp="/tmp/wrtbox_api_$$.json"
	atom_tmp="/tmp/wrtbox_atom_$$.xml"
	assets_tmp="/tmp/wrtbox_assets_$$.html"

	if ! command -v curl >/dev/null 2>&1; then
		ucode -e 'printf("%J\n", { ok: false, error: "curl is not installed on this device" });'
		return 1
	fi

	rc=1
	# The atom feed is reachable through the mirrors while api.github.com is
	# commonly blocked, so the feed is tried first.
	for prefix in $(top_sources); do
		if fetch_via_atom "$target_tag" "$arch" "$prefix" "$atom_tmp" "$assets_tmp"; then
			rc=0
			log_task "release metadata resolved via ${prefix} (tag ${target_tag:-latest})"
			break
		fi
	done

	for prefix in $(top_sources); do
		[ "$rc" -eq 0 ] && break
		url="$(prefix_url "$prefix" "$API_URL")"
		curl -fsSL --connect-timeout 6 --max-time 15 \
			-H "Accept: application/vnd.github+json" -H "User-Agent: luci-app-wrtbox" \
			"$url" -o "$api_tmp" 2>/dev/null || continue
		[ -s "$api_tmp" ] || continue
		tr_first="$(tr -d ' \t\r\n' < "$api_tmp" | head -c 1)"
		[ "$tr_first" = "[" ] || continue
		ucode -e '
			let fs = require("fs");
			let raw = fs.readfile(ARGV[0]) || "[]";
			let target_tag = ARGV[1];
			let arch = ARGV[2];

			let releases;
			try {
				releases = json(raw);
			} catch (e) {
				printf("%J\n", { ok: false, error: "Invalid JSON from GitHub API" });
				exit(1);
			}

			let chosen = null;
			for (let r in releases) {
				if (r.draft) continue;
				if (target_tag != "") {
					if (r.tag_name == target_tag) { chosen = r; break; }
					continue;
				}
				if (r.prerelease || match(r.tag_name, /-(alpha|beta|rc|dev|test)/i) != null)
					continue;
				chosen = r;
				break;
			}

			if (!chosen) {
				printf("%J\n", { ok: false, error: "No stable release found" });
				exit(1);
			}

			function scoreAsset(name, arch) {
				let low = lc(name);
				if (!match(low, /linux/) || !match(low, /\.tar\.gz$/)) return -1;
				if (match(low, /android|windows|darwin|macos|ios|sha256|\.sig$/)) return -1;

				let s = 0;
				if (arch == "amd64-v3") {
					if (!match(low, /amd64|x86_64/)) return -1;
					if (match(low, /amd64[-_]?v3/)) s += 100;
					else if (match(low, /amd64[-_]?v1/)) s += 30;
					else s += 60;
				} else if (arch == "amd64-v1") {
					if (!match(low, /amd64|x86_64/)) return -1;
					if (match(low, /amd64[-_]?v3/)) return -1;
					if (match(low, /amd64[-_]?v1/)) s += 100;
					else s += 80;
				} else if (arch == "arm64") {
					if (!match(low, /arm64|aarch64/)) return -1;
					s += 90;
				} else if (arch == "armv7") {
					if (!match(low, /armv7/)) return -1;
					s += 90;
				} else {
					if (!match(low, arch)) return -1;
					s += 80;
				}
				if (match(low, /musl/)) s += 20;
				else if (match(low, /purego/)) s += 15;
				else if (match(low, /glibc/)) s -= 20;
				return s;
			}

			let best = null;
			let bestScore = -1;
			for (let a in (chosen.assets || [])) {
				let sc = scoreAsset(a.name, arch);
				if (sc > bestScore) {
					bestScore = sc;
					best = a;
				}
			}

			if (!best) {
				printf("%J\n", { ok: false, error: "No matching linux .tar.gz asset found for arch " + arch + " in tag " + chosen.tag_name });
				exit(1);
			}

			printf("%J\n", {
				ok: true,
				source: "github-api",
				tag: chosen.tag_name,
				published_at: chosen.published_at || "",
				arch: arch,
				asset_name: best.name,
				size: best.size || 0,
				download_url: best.browser_download_url
			});
		' "$api_tmp" "$target_tag" "$arch"
		rc=$?
		[ "$rc" -eq 0 ] && break
	done

	rm -f "$api_tmp" "$atom_tmp" "$assets_tmp"

	if [ "$rc" -ne 0 ]; then
		log_task "release metadata: every source failed (tag ${target_tag:-latest})"
		if cdn_enabled; then
			ucode -e 'printf("%J\n", { ok: false, error: "No CDN mirror reachable. Check the network or turn off CDN acceleration." });'
		else
			ucode -e 'printf("%J\n", { ok: false, error: "Failed to fetch release metadata. Check network connectivity." });'
		fi
		return 1
	fi
	return 0
}

# Print a byte count as "12.3" (megabytes, one decimal) without bc.
fmt_mb() {
	local b="${1:-0}"
	case "$b" in ''|*[!0-9]*) b=0;; esac
	printf '%d.%d' $(( b / 1048576 )) $(( (b % 1048576) * 10 / 1048576 ))
}

# Download the asset, walking the switch-selected source list until one works.
# Prints the URL that succeeded.
#
# curl runs in the background while we watch the file grow, so the progress
# bar follows the transfer instead of sitting on a single milestone until the
# whole archive lands (a slow mirror used to look like a hung task).
download_asset() {
	local raw_url="$1"
	local dest="$2"
	local total="${3:-0}"
	local label="$4"
	local prefix url rc cpid cur last_cur last_pct idle pct msg order measured fallback

	case "$total" in ''|*[!0-9]*) total=0;; esac

	# One switch selects the whole chain. With acceleration on, measure every
	# CDN against the real asset and download from the fastest; the feed-probe
	# order follows as a fallback for mirrors that refuse range requests. With
	# it off, go straight to direct GitHub - no probing, no "measuring" message.
	if cdn_enabled; then
		set_task_state "running" 30 "Checking and measuring all CDN mirrors..."
		measured="$(rank_asset_sources "$raw_url")"
		fallback="$(ordered_sources 2>/dev/null)"
		order="$( { printf '%s\n' "$measured"; printf '%s\n' "$fallback"; } | awk 'NF && !seen[$0]++' )"
	else
		order="direct"
	fi

	if [ -z "$order" ]; then
		log_task "no CDN mirror available; cannot download"
		return 1
	fi

	log_task "Download source order: $(printf '%s\n' "$order" | head -n 5 | tr '\n' ' ')"

	for prefix in $order; do
		url="$(prefix_url "$prefix" "$raw_url")"
		log_task "Download attempt: ${url}"
		rm -f "$dest"

		# --retry rides out transient mirror hiccups; the stall watchdog below
		# aborts a frozen transfer, so --max-time can stay generous enough for
		# slow-but-working links to finish.
		curl -fSL --retry 2 --retry-delay 1 \
			--connect-timeout 10 --speed-time 60 --speed-limit 512 --max-time 1800 \
			-H "User-Agent: luci-app-wrtbox" \
			"$url" -o "$dest" 2>/dev/null &
		cpid=$!

		last_cur=0
		last_pct=-1
		idle=0
		while kill -0 "$cpid" 2>/dev/null; do
			sleep 3
			cur="$(stat -c %s "$dest" 2>/dev/null || echo 0)"
			case "$cur" in ''|*[!0-9]*) cur=0;; esac

			if [ "$total" -gt 0 ]; then
				pct=$(( 30 + cur * 38 / total ))
			else
				# Unknown asset size: creep forward one point per half megabyte.
				pct=$(( 30 + cur / 524288 ))
			fi
			[ "$pct" -gt 68 ] && pct=68
			[ "$pct" -lt 30 ] && pct=30

			if [ "$pct" -ne "$last_pct" ]; then
				# Size first: the label is the long part, and the UI ellipsises
				# the tail of this line, so the numbers stay visible.
				if [ "$total" -gt 0 ]; then
					msg="Downloading $(fmt_mb "$cur")/$(fmt_mb "$total") MB · ${label}"
				else
					msg="Downloading $(fmt_mb "$cur") MB · ${label}"
				fi
				set_task_state "running" "$pct" "$msg"
				last_pct="$pct"
			fi

			if [ "$cur" -gt "$last_cur" ]; then
				last_cur="$cur"
				idle=0
			else
				idle=$(( idle + 3 ))
				if [ "$idle" -ge 90 ]; then
					log_task "Download stalled for ${idle}s at ${cur} bytes: ${url}"
					kill "$cpid" 2>/dev/null
					break
				fi
			fi
		done

		wait "$cpid" 2>/dev/null
		rc=$?

		if [ "$rc" -eq 0 ] && [ -s "$dest" ] && tar -tzf "$dest" >/dev/null 2>&1; then
			printf '%s' "$url"
			return 0
		fi
		log_task "Download failed: ${url} (rc=${rc}, $(fmt_mb "$(stat -c %s "$dest" 2>/dev/null || echo 0)") MB)"
	done

	rm -f "$dest"
	return 1
}

fail_task() {
	set_task_state "error" 0 "$1"
	log_task "ERROR: $1"
	printf '{"ok":false,"error":"%s"}\n' "$1"
}

install_core() {
	local req_tag="$1"
	local info tag asset_name raw_url source_url new_bin old_tag work_dir archive_file
	local asset_size tmp_kb target_kb was_running config_ok archive_kb avail_kb need_kb

	if [ -f "$TASK_LOCK" ]; then
		local old_pid
		old_pid="$(cat "$TASK_LOCK" 2>/dev/null)"
		if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
			echo '{"ok":false,"error":"Another core update is already in progress"}'
			return 1
		fi
	fi
	echo "$$" > "$TASK_LOCK"
	trap 'rm -f "$TASK_LOCK"' EXIT

	set_task_state "running" 8 "Resolving release..."
	log_task "Starting core install/update (tag=${req_tag:-latest})"

	info="$(fetch_release_info "$req_tag")"
	if [ $? -ne 0 ]; then
		local msg
		msg="$(json_get "$info" error)"
		[ -n "$msg" ] || msg="Failed to resolve release metadata"
		fail_task "$msg"
		return 1
	fi

	tag="$(json_get "$info" tag)"
	asset_name="$(json_get "$info" asset_name)"
	raw_url="$(json_get "$info" download_url)"
	if [ -z "$tag" ] || [ -z "$asset_name" ] || [ -z "$raw_url" ]; then
		fail_task "Release metadata is incomplete"
		return 1
	fi

	mkdir -p /usr/libexec/wrtbox
	tmp_kb="$(df -k /tmp | awk 'NR==2{print $4}')"
	target_kb="$(df -k /usr/libexec/wrtbox | awk 'NR==2{print $4}')"
	if [ "${tmp_kb:-0}" -lt 40960 ]; then
		fail_task "Insufficient /tmp free space (${tmp_kb}KB < 40MB)"
		return 1
	fi
	if [ "${target_kb:-0}" -lt 30720 ]; then
		fail_task "Insufficient flash space at /usr/libexec/wrtbox (${target_kb}KB < 30MB)"
		return 1
	fi

	work_dir="/tmp/wrtbox_core_$$"
	archive_file="${work_dir}/${asset_name}"
	mkdir -p "$work_dir"

	set_task_state "running" 30 "Downloading ${asset_name}..."
	asset_size="$(json_get "$info" size)"
	source_url="$(download_asset "$raw_url" "$archive_file" "$asset_size" "$asset_name")"
	if [ -z "$source_url" ]; then
		rm -rf "$work_dir"
		fail_task "Failed to download ${asset_name} from all sources"
		return 1
	fi
	log_task "Downloaded ${asset_name} from ${source_url}"

	set_task_state "running" 70 "Extracting and verifying binary..."
	archive_kb="$(du -k "$archive_file" 2>/dev/null | awk '{print $1}')"
	avail_kb="$(df -k /tmp | awk 'NR==2{print $4}')"
	need_kb=$(( ${archive_kb:-0} * 3 + 8192 ))
	if [ "${avail_kb:-0}" -lt "$need_kb" ]; then
		rm -rf "$work_dir"
		fail_task "Insufficient /tmp space to extract (need about ${need_kb}KB, ${avail_kb}KB free)"
		return 1
	fi
	if ! tar -xzf "$archive_file" -C "$work_dir" 2>/dev/null; then
		avail_kb="$(df -k /tmp | awk 'NR==2{print $4}')"
		rm -rf "$work_dir"
		if [ "${avail_kb:-0}" -lt 4096 ]; then
			fail_task "No space left on /tmp while extracting (${avail_kb}KB free)"
		else
			fail_task "Archive extraction failed (corrupted .tar.gz)"
		fi
		return 1
	fi

	new_bin="$(find "$work_dir" -type f -name 'sing-box' | head -n 1)"
	if [ -z "$new_bin" ]; then
		rm -rf "$work_dir"
		fail_task "sing-box executable not found inside archive"
		return 1
	fi

	chmod 0755 "$new_bin"
	local ver_out
	ver_out="$("$new_bin" version 2>&1)"
	if [ $? -ne 0 ]; then
		rm -rf "$work_dir"
		fail_task "Binary verification failed (incompatible ABI/arch)"
		return 1
	fi

	config_ok=1
	if [ -s "$ACTIVE_CONF" ]; then
		config_ok=0
		if "$new_bin" check -c "$ACTIVE_CONF" >/dev/null 2>&1; then
			config_ok=1
		elif [ -x "$CORE_PATH" ] && ! "$CORE_PATH" check -c "$ACTIVE_CONF" >/dev/null 2>&1; then
			# The active config is rejected by the old core as well: keep going.
			config_ok=1
			log_task "WARN: active config is invalid for the current core too, skipping compatibility check"
		fi
	fi
	if [ "$config_ok" -ne 1 ]; then
		rm -rf "$work_dir"
		fail_task "New core rejected the active configuration; existing core kept"
		return 1
	fi

	set_task_state "running" 85 "Installing ${tag}..."
	was_running=0
	if service_running; then
		was_running=1
		/etc/init.d/wrtbox stop >/dev/null 2>&1 || true
	fi

	old_tag="$(get_uci core_tag '')"
	rm -f "$CORE_BACKUP"
	[ -f "$CORE_PATH" ] && cp -f "$CORE_PATH" "$CORE_BACKUP" 2>/dev/null

	if ! cp -f "$new_bin" "${CORE_PATH}.new" 2>/dev/null || ! chmod 0755 "${CORE_PATH}.new"; then
		rm -f "${CORE_PATH}.new"
		rm -rf "$work_dir"
		[ "$was_running" -eq 1 ] && /etc/init.d/wrtbox start >/dev/null 2>&1 || true
		fail_task "Failed to stage the new core binary"
		return 1
	fi

	if ! mv -f "${CORE_PATH}.new" "$CORE_PATH"; then
		rm -f "${CORE_PATH}.new"
		restore_backup_core || true
		rm -rf "$work_dir"
		[ "$was_running" -eq 1 ] && /etc/init.d/wrtbox start >/dev/null 2>&1 || true
		fail_task "Failed to replace the core binary"
		return 1
	fi

	chmod 0755 "$CORE_PATH"
	rm -rf "$work_dir"

	if [ "$was_running" -eq 1 ]; then
		set_task_state "running" 95 "Restarting service..."
		/etc/init.d/wrtbox start >/dev/null 2>&1 || true
		if ! wait_running; then
			log_task "ERROR: service did not start with ${tag}, rolling back"
			/etc/init.d/wrtbox stop >/dev/null 2>&1 || true
			if restore_backup_core; then
				[ -n "$old_tag" ] && uci set "wrtbox.main.core_tag=$old_tag" && uci commit wrtbox
				/etc/init.d/wrtbox start >/dev/null 2>&1 || true
				fail_task "Service failed to start with ${tag}; previous core restored"
			else
				fail_task "Service failed to start with ${tag} and rollback failed"
			fi
			return 1
		fi
	fi

	uci set "wrtbox.main.core_tag=$tag"
	uci commit wrtbox

	# A previous uninstall stopped the service to remove the binary. Now that
	# a working core is installed again, resume it. Best-effort: the install
	# already succeeded and there is no backup core to roll back to, so a
	# service that cannot start (for example a bad config) must not turn the
	# task into a failure. An upgrade that was already running is handled by
	# the was_running branch above; here we only avoid starting it twice.
	if resume_flag_valid; then
		if service_running; then
			log_task "Service already running after install; clearing resume flag"
		else
			set_task_state "running" 95 "Resuming service..."
			/etc/init.d/wrtbox start >/dev/null 2>&1 || true
			if wait_running; then
				log_task "Service resumed after core reinstall"
			else
				log_task "WARN: service did not resume after core reinstall; start it manually"
			fi
		fi
		rm -f "$RESUME_FLAG"
	fi

	set_task_state "success" 100 "Installed ${tag} successfully"
	log_task "Successfully installed ${tag} to ${CORE_PATH}"
	printf '{"ok":true,"tag":"%s","core_path":"%s"}\n' "$tag" "$CORE_PATH"
	return 0
}

uninstall_core() {
	local was_running=0
	if [ -f "$TASK_LOCK" ]; then
		local old_pid
		old_pid="$(cat "$TASK_LOCK" 2>/dev/null)"
		if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
			echo '{"ok":false,"error":"Another core operation is in progress"}'
			return 1
		fi
	fi

	if service_running; then
		was_running=1
		/etc/init.d/wrtbox stop >/dev/null 2>&1 || true
	fi

	rm -f "$CORE_PATH" "${CORE_PATH}.new" "$CORE_BACKUP"
	uci -q delete wrtbox.main.core_tag || true
	uci commit wrtbox

	# Only a running service creates a resume intent. A second uninstall with
	# the service already stopped means the user does not want it brought back.
	if [ "$was_running" -eq 1 ]; then
		mkdir -p /etc/wrtbox
		date +%s > "$RESUME_FLAG"
		log_task "Service was running; will resume it after the next core install"
	else
		rm -f "$RESUME_FLAG"
	fi
	set_task_state "idle" 0 ""
	log_task "Uninstalled core binary from ${CORE_PATH}"

	printf '{"ok":true,"core_path":"%s"}\n' "$CORE_PATH"
	return 0
}

# Resolve the release for the check button. The result is cached so
# opening the overview page does not trigger a synchronous network round trip,
# which would block the whole rpcd event loop for every other RPC.
cmd_check() {
	local tag="$1"
	local force="$2"
	local cache ts now out

	cache="$RELEASE_CACHE"

	if [ -z "$tag" ] && [ "$force" != "1" ] && [ -s "$cache" ]; then
		ts="$(sed -n '1p' "$cache" 2>/dev/null)"
		case "$ts" in
			''|*[!0-9]*) ts=0 ;;
		esac
		now="$(date +%s)"
		if [ $((now - ts)) -lt "$RELEASE_TTL" ]; then
			sed -n '2,$p' "$cache"
			return 0
		fi
	fi

	out="$(fetch_release_info "$tag")"
	printf '%s\n' "$out"

	# Do not cache explicit tags and failures. ucode's %J prints the object
	# with a space after each colon, so the success marker has to match that
	# form as well; matching only the compact spelling silently disabled the
	# cache and every check hit the network again.
	if [ -z "$tag" ]; then
		case "$out" in
			*'"ok":true'*|*'"ok": true'*)
				{
					date +%s
					printf '%s\n' "$out"
				} > "$cache"
				;;
			*)
				rm -f "$cache"
				;;
		esac
	fi

	return 0
}

# Diagnostic helper: probe every CDN and report its feed latency. This runs
# even with acceleration off, so mirrors can be compared before enabling it;
# it never touches the download path or the shared probe cache.
test_cdn() {
	local results
	results="$(probe_sources 1)"
	ucode -e '
		let lines = split(ARGV[0] || "", "\n");
		let results = [];
		for (let i = 0; i < length(lines); i++) {
			let line = trim(lines[i]);
			if (line == "") continue;
			let parts = split(line, "\t");
			if (length(parts) < 2) continue;
			push(results, { source: parts[1], latency_ms: int(parts[0]) });
		}
		printf("%J\n", { ok: length(results) > 0, results: results });
	' "$results"
}

# One-shot diagnostics covering everything that can block a core install.
diag() {
	local res
	printf 'core-manager revision: %s\n' "$CORE_MANAGER_REV"
	printf 'curl: %s\n' "$(command -v curl 2>/dev/null || echo MISSING)"
	if command -v curl >/dev/null 2>&1; then
		curl --version 2>/dev/null | head -n 1
	fi
	printf 'repo: %s\n' "$REPO"
	printf 'arch: %s\n' "$(detect_arch)"
	printf 'core path: %s\n' "$CORE_PATH"
	if [ -x "$CORE_PATH" ]; then
		printf 'core version: %s\n' "$(get_current_version)"
	fi
	printf '/tmp free: %sKB\n' "$(df -k /tmp | awk 'NR==2{print $4}')"
	printf 'flash free: %sKB\n' "$(df -k /usr/libexec/wrtbox 2>/dev/null | awk 'NR==2{print $4}')"

	printf '\nCDN mirrors (feed latency):\n'
	res="$(probe_sources 1)"
	if [ -n "$res" ]; then
		printf '%s\n' "$res" | awk -F'\t' '{ printf "  %sms\t%s\n", $1, $2 }'
	else
		printf '  none reachable\n'
	fi

	printf '\nrelease resolution (stable):\n'
	fetch_release_info '' | sed 's/^/  /' || true
	printf '\n'
}

case "$1" in
	arch)
		detect_arch
		;;
	version)
		get_current_version
		;;
	check)
		cmd_check "${2:-}" "${3:-}"
		;;
	install)
		install_core "$2"
		;;
	uninstall)
		uninstall_core
		;;
	test_cdn)
		test_cdn
		;;
	diag)
		diag
		;;
	*)
		echo "Usage: $0 {arch|version|check [tag] [force]|install [tag]|uninstall|test_cdn|diag}" >&2
		exit 1
		;;
esac
