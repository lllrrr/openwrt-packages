#!/bin/sh
# Update amneziawg-tools (awg, watchdog and netifd protocol helper) from
# releases published by Arthur97172/amneziawg-tools-build, or install a
# local awg binary / amneziawg-tools .tar.gz uploaded from LuCI.

PATH=/usr/sbin:/usr/bin:/sbin:/bin

state_file=/var/run/amneziawg-tools-update.state
lock_file=/var/lock/amneziawg-tools-update.lock
log_file=/tmp/amneziawg-tools_update.log
api_url=https://api.github.com/repos/Arthur97172/amneziawg-tools-build/releases/latest
upload_root=/var/run/amneziawg-tools-uploads
upload_limit=33554432

awg_bin=/usr/bin/awg
watchdog_bin=/usr/bin/amneziawg_watchdog
proto_bin=/lib/netifd/proto/amneziawg.sh

outcome=failure
work=''
stage_dir=''
upload_dir=''

log() { printf '%s\n' "$*"; }

normalize_version() { printf '%s' "$1" | sed 's/^[vV]//'; }

regular_file() { [ -f "$1" ] && [ ! -L "$1" ]; }

get_arch() {
	local arch machine
	machine="$(uname -m)"
	if command -v apk >/dev/null 2>&1; then
		arch="$(apk --print-arch 2>/dev/null)"
	elif command -v opkg >/dev/null 2>&1; then
		arch="$(opkg print-architecture 2>/dev/null | awk '$1 == "arch" && $2 != "all" && $2 != "noarch" && $3 >= priority {arch=$2; priority=$3} END {print arch}')"
	fi
	arch=${arch:-$machine}
	printf 'Device architecture: %s\n' "$arch" >&2
	case "$arch" in
		x86_64|x86_64_*|amd64) echo x86_64 ;;
		aarch64_be*|armeb*) return 1 ;;
		aarch64|aarch64_*|arm64) echo aarch64 ;;
		armv7*|armv8l|arm_cortex-a*) echo armv7l ;;
		arm|arm_*)
			case "$machine" in
				armv7*l|armv8l|aarch64) echo armv7l ;;
				*) return 1 ;;
			esac ;;
		mips64el*|mips64le*) echo mips64el-softfloat ;;
		mips64|mips64_*) echo mips64-softfloat ;;
		mipsel*|mipsle*) echo mipsel-softfloat ;;
		mips|mips_*) echo mips-softfloat ;;
		riscv64*) echo riscv64 ;;
		loongarch64*) echo loongarch64 ;;
		*) return 1 ;;
	esac
}

core_version() {
	local output
	output="$("$1" --version 8<&- 9>&- 2>&1)" || return 1
	printf '%s\n' "$output" | sed -nE 's/.*([vV][0-9][0-9A-Za-z._~-]*).*/\1/p' | head -n 1
}

elf_arch() {
	command -v hexdump >/dev/null 2>&1 || return 0
	hexdump -v -n 20 -e '1/1 "%02x"' "$1" 2>/dev/null | cut -c1-12,37-40
}

fetch_url() {
	local url="$1" out="$2" rc
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 20 --max-time 120 -o "$out" "$url" 2>"$work/fetch.log"
		rc=$?
		if [ "$rc" -ne 0 ] && command -v uclient-fetch >/dev/null 2>&1; then
			uclient-fetch -T 30 -q -O "$out" "$url" 2>"$work/fetch.log"
			rc=$?
		fi
	elif command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -T 30 -q -O "$out" "$url" 2>"$work/fetch.log"
		rc=$?
	else
		log 'No download tool found (curl or uclient-fetch required).'
		return 1
	fi
	[ "$rc" -eq 0 ] || tail -n 1 "$work/fetch.log" 2>/dev/null
	return "$rc"
}

prepare_work() {
	[ -n "$work" ] || work="$(mktemp -d /tmp/amneziawg-tools-update.XXXXXX)" || return 1
	chmod 700 "$work" || return 1
}

prepare_stage() {
	mkdir -p /usr/bin || return 1
	stage_dir="$(mktemp -d /usr/bin/.amneziawg-tools.XXXXXX)" || return 1
	chmod 700 "$stage_dir"
}

list_archive() {
	local archive="$1" member
	tar -tzf "$archive" >"$work/list" 2>/dev/null || { log 'Failed to read the archive.'; return 1; }
	while IFS= read -r member; do
		case "$member" in
			''|/*|*..*|*//*) log 'The archive contains an unsafe path.'; return 1 ;;
		esac
	done <"$work/list"
	return 0
}

extract_member() {
	local archive="$1" member="$2" dest="$3"
	[ -n "$member" ] || return 1
	tar -xzOf "$archive" "$member" >"$dest" 2>/dev/null || return 1
	[ -s "$dest" ] || { rm -f "$dest"; return 1; }
	chmod 755 "$dest"
}

extract_archive() {
	local archive="$1" member awg_member='' wd_member='' proto_member=''
	list_archive "$archive" || return 1
	while IFS= read -r member; do
		case "$member" in
			awg|*/awg) awg_member="$member" ;;
			amneziawg_watchdog|*/amneziawg_watchdog) wd_member="$member" ;;
			amneziawg.sh|*/amneziawg.sh) proto_member="$member" ;;
		esac
	done <"$work/list"
	if [ -z "$awg_member" ]; then
		log 'The archive does not contain an awg binary.'
		return 1
	fi
	extract_member "$archive" "$awg_member" "$stage_dir/awg" || { log 'Failed to extract awg from the archive.'; return 1; }
	extract_member "$archive" "$wd_member" "$stage_dir/amneziawg_watchdog" || rm -f "$stage_dir/amneziawg_watchdog"
	extract_member "$archive" "$proto_member" "$stage_dir/amneziawg.sh" || rm -f "$stage_dir/amneziawg.sh"
	return 0
}

install_one() {
	local src="$1" dst="$2" mode="$3" backup="$2.prev" tmp
	mkdir -p "${dst%/*}" || return 1
	tmp="$(mktemp "${dst%/*}/.amneziawg-tools.XXXXXX")" || return 1
	if ! cp "$src" "$tmp" || ! chmod "$mode" "$tmp"; then
		rm -f "$tmp"
		return 1
	fi
	if [ -e "$dst" ]; then
		cp -p "$dst" "$backup" || { rm -f "$tmp"; return 1; }
	fi
	mv -f "$tmp" "$dst" || { rm -f "$tmp"; return 1; }
	return 0
}

restore_awg() {
	if [ -f "$awg_bin.prev" ]; then
		cp -p "$awg_bin.prev" "$awg_bin"
	else
		rm -f "$awg_bin"
	fi
}

install_core() {
	local expected="$1" staged="$2" newver installed sig current_sig
	if ! regular_file "$staged"; then
		log 'The prepared core is missing.'
		return 1
	fi
	chmod 755 "$staged" 2>/dev/null || return 1
	if command -v hexdump >/dev/null 2>&1; then
		sig="$(elf_arch "$staged")"
		current_sig="$(elf_arch /bin/sh)"
		if [ "${sig#7f454c46}" = "$sig" ] || { [ -n "$current_sig" ] && [ "$sig" != "$current_sig" ]; }; then
			log 'The core does not match this device architecture.'
			return 1
		fi
	fi
	newver="$(core_version "$staged")"
	if [ -z "$newver" ]; then
		log 'The new awg binary could not run or reported an unexpected version.'
		return 1
	fi
	if [ -n "$expected" ] && [ "$(normalize_version "$newver")" != "$(normalize_version "$expected")" ]; then
		log "Version mismatch: expected $expected, got $newver."
		return 1
	fi
	log "New amneziawg-tools version: $newver"

	install_one "$staged" "$awg_bin" 755 || { log 'Failed to install /usr/bin/awg.'; return 1; }
	installed="$(core_version "$awg_bin")"
	if [ -z "$installed" ] || [ "$(normalize_version "$installed")" != "$(normalize_version "$newver")" ]; then
		log 'The installed awg binary failed verification; restoring the previous one.'
		restore_awg
		return 1
	fi

	if regular_file "$stage_dir/amneziawg_watchdog"; then
		if install_one "$stage_dir/amneziawg_watchdog" "$watchdog_bin" 755; then
			log "Installed $watchdog_bin"
		else
			log "Warning: failed to install $watchdog_bin"
		fi
	fi
	if regular_file "$stage_dir/amneziawg.sh"; then
		if install_one "$stage_dir/amneziawg.sh" "$proto_bin" 755; then
			log "Installed $proto_bin"
		else
			log "Warning: failed to install $proto_bin"
		fi
	fi

	log ''
	log "amneziawg-tools $installed installed successfully."
	log 'Restart the AmneziaWG service or network interfaces if needed to use the new tools.'
	outcome=finished
	return 0
}

verify_archive_version() {
	local expected="$1"
	# The staged binary is checked in install_core; this helper is only used
	# to produce a clearer log line before old files are replaced.
	:
}

update_core() {
	local force="$1" tag version current arch name asset url id digest actual sums_url expected_hash tag_norm
	log 'Checking for amneziawg-tools updates...'
	prepare_work || return 1
	if ! fetch_url "$api_url" "$work/release.json" ||
	   ! tag="$(jsonfilter -i "$work/release.json" -e '@.tag_name' 2>/dev/null)" || [ -z "$tag" ] || [ "$tag" = "null" ]; then
		log 'Update check failed. Check the network connection or try again later.'
		return 1
	fi
	version="${tag#v}"
	tag_norm="$(normalize_version "$tag")"
	current="$(core_version "$awg_bin" 2>/dev/null)"
	log "Executable path: $awg_bin"
	log "Current amneziawg-tools: ${current:-not installed}"
	log "Latest release: ${tag}"
	if [ -n "$current" ] && [ "$(normalize_version "$current")" = "$tag_norm" ] && [ "$force" != force ]; then
		log ''
		log 'amneziawg-tools is already up to date.'
		outcome=current
		return 0
	fi

	arch="$(get_arch)" || { log 'This device architecture is not supported by the prebuilt tools.'; return 1; }
	name="amneziawg-tools_${version}_linux-${arch}.tar.gz"
	asset="@.assets[@.name=\"$name\"]"
	url="$(jsonfilter -i "$work/release.json" -e "$asset.browser_download_url" 2>/dev/null)"
	if [ -z "$url" ] || [ "$url" = "null" ]; then
		log "No prebuilt package is available for this architecture: $name"
		return 1
	fi
	sums_url="$(jsonfilter -i "$work/release.json" -e '@.assets[@.name="SHA256SUMS"].browser_download_url' 2>/dev/null)"
	[ "$sums_url" = "null" ] && sums_url=''

	log "Downloading: $name"
	log "Download URL: $url"
	if ! fetch_url "$url" "$work/core.tar.gz"; then
		log 'Download failed.'
		return 1
	fi
	if [ -n "$sums_url" ]; then
		if ! fetch_url "$sums_url" "$work/SHA256SUMS"; then
			log 'Failed to download SHA256SUMS.'
			return 1
		fi
		expected_hash="$(awk -v n="$name" '$2 == n || $2 == "*" n {print $1; exit}' "$work/SHA256SUMS")"
		actual="$(sha256sum "$work/core.tar.gz" 2>/dev/null | awk '{print $1}')"
		if [ -z "$expected_hash" ] || [ "$expected_hash" != "$actual" ]; then
			log 'Archive SHA-256 verification failed.'
			return 1
		fi
		log 'Archive SHA-256 verified.'
	else
		log 'Warning: SHA256SUMS asset not found; skipping checksum verification.'
	fi

	prepare_stage || return 1
	extract_archive "$work/core.tar.gz" || return 1
	install_core "$tag" "$stage_dir/awg" || return 1
}

upload_core() {
	local expected="$1" payload size magic actual staged hash_ok=1 v
	payload="$upload_dir/payload"
	log 'Validating the uploaded core...'
	if ! regular_file "$payload" || ! size="$(wc -c <"$payload" 2>/dev/null)" || [ -z "$size" ] || [ "$size" -le 0 ] || [ "$size" -gt "$upload_limit" ]; then
		log 'The uploaded file is missing, empty, or exceeds 32 MiB.'
		return 1
	fi
	if [ -n "$expected" ]; then
		case "$expected" in
			*[!0-9a-fA-F]*)
				log 'Invalid SHA-256 value.'
				return 1 ;;
		esac
		[ "${#expected}" -eq 64 ] || { log 'Invalid SHA-256 value.'; return 1; }
		actual="$(sha256sum "$payload" 2>/dev/null | awk '{print $1}')"
		if [ -z "$actual" ] || [ "$actual" != "$(printf '%s' "$expected" | tr 'A-F' 'a-f')" ]; then
			log 'Uploaded file SHA-256 verification failed.'
			return 1
		fi
		log 'Uploaded file SHA-256 verified.'
	fi
	prepare_stage || return 1
	magic="$(hexdump -v -n 4 -e '1/1 "%02x"' "$payload" 2>/dev/null)"
	case "$magic" in
		7f454c46)
			cp "$payload" "$stage_dir/awg" || { log 'Failed to copy the uploaded core.'; return 1; }
			chmod 755 "$stage_dir/awg" ;;
		1f8b*)
			extract_archive "$payload" || return 1 ;;
		*)
			log 'Select an awg ELF binary or an amneziawg-tools .tar.gz archive.'
			return 1 ;;
	esac
	v="$(core_version "$stage_dir/awg" 2>/dev/null)"
	if [ -z "$v" ]; then
		log 'The uploaded core could not run or reported an unexpected version.'
		return 1
	fi
	log "Uploaded amneziawg-tools version: $v"
	install_core '' "$stage_dir/awg" || return 1
}

cleanup() {
	local rc=$?
	trap - EXIT TERM INT HUP
	[ -z "$work" ] || rm -rf "$work"
	[ -z "$stage_dir" ] || rm -rf "$stage_dir"
	if [ -n "$upload_dir" ]; then
		rm -f "$upload_dir/payload"
		rmdir "$upload_dir" 2>/dev/null
	fi
	printf '%s\n' "$outcome" >"$state_file"
	exit "$rc"
}

run_update() {
	outcome=failure
	work='' stage_dir='' upload_dir=''
	trap cleanup EXIT
	trap 'exit 1' TERM INT HUP
	case "$1" in
		upload)
			case "$2" in ??????) ;; *) return 1 ;; esac
			case "$2" in *[!A-Za-z0-9]*) return 1 ;; esac
			upload_dir="$upload_root/ready.$2"
			[ -d "$upload_dir" ] || return 1
			install -d -m 700 "$upload_root" 2>/dev/null
			exec 8<"$upload_dir" || return 1
			flock -n 8 || return 1
			upload_core "$3" ;;
		force) update_core force ;;
		''|update) update_core '' ;;
		*) return 1 ;;
	esac
}

exec 9>"$lock_file" || exit 1
if ! flock -w 1 9; then
	printf 'A core task is already in progress. Wait for it to finish.\n'
	exit 2
fi
exec >"$log_file" 2>&1
printf 'running\n' >"$state_file" || exit 1
if [ "$1" = --background ]; then
	shift
	run_update "$@" </dev/null &
else
	run_update "$@"
fi
