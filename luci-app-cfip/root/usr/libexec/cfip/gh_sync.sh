#!/bin/sh

cfip_sync_github() {
	local file_path="$1"
	local force="${2:-0}"
	local enabled repo branch remote_path token proxy commit_msg skip_unchanged

	enabled="$(cfip_uci_get github_enabled '0')"
	if [ "$enabled" != "1" ] && [ "$force" != "1" ]; then
		cfip_log INFO "GitHub sync is disabled; skipping upload"
		return 0
	fi

	repo="$(cfip_uci_get github_repo '')"
	branch="$(cfip_uci_get github_branch 'main')"
	remote_path="$(cfip_uci_get github_path 'best_ips.txt')"
	token="$(cfip_uci_get github_token '')"
	proxy="$(cfip_uci_get github_upload_proxy '')"
	commit_msg="$(cfip_uci_get commit_message 'chore(cfip): update best Cloudflare IPs')"
	skip_unchanged="$(cfip_uci_get skip_unchanged '1')"

	export CFIP_SECRET_TOKEN="$token"

	if [ ! -s "$file_path" ]; then
		cfip_log ERROR "Circuit breaker: refusing to upload empty or missing file ($file_path)"
		return 1
	fi

	if [ -z "$repo" ] || [ -z "$token" ] || [ -z "$remote_path" ]; then
		cfip_log ERROR "GitHub sync config incomplete (repo, path, or token missing)"
		return 1
	fi

	remote_path="${remote_path#/}"
	local api_base="https://api.github.com"
	if [ -n "$proxy" ]; then
		case "$proxy" in
			https://*)
				api_base="${proxy%/}"
				;;
			*)
				cfip_log ERROR "Refusing insecure github_upload_proxy (must use https://): $proxy"
				return 1
				;;
		esac
	fi

	local api_url="${api_base}/repos/${repo}/contents/${remote_path}"
	local hdr_file="${CFIP_RUN_DIR}/gh_headers.$$"
	local get_body="${CFIP_RUN_DIR}/gh_get.$$.json"
	local put_body="${CFIP_RUN_DIR}/gh_put.$$.json"
	local put_resp="${CFIP_RUN_DIR}/gh_resp.$$.json"

	cat > "$hdr_file" <<-EOF
		Accept: application/vnd.github+json
		Authorization: Bearer ${token}
		X-GitHub-Api-Version: 2022-11-28
		User-Agent: luci-app-cfip/1.0
	EOF
	chmod 0600 "$hdr_file"

	local local_b64
	local_b64="$(cfip_base64_encode < "$file_path" | tr -d '\r\n')"

	local get_code existing_sha="" remote_b64=""
	get_code="$(curl -sS --connect-timeout 10 --max-time 30 -o "$get_body" -w '%{http_code}' -H @"$hdr_file" "${api_url}?ref=${branch}" 2>/dev/null || true)"
	get_code="$(printf '%s' "$get_code" | tr -cd '0-9' | cut -c1-3)"
	[ -z "$get_code" ] && get_code="000"

	if [ "$get_code" = "200" ]; then
		existing_sha="$(jsonfilter -i "$get_body" -e '@.sha' 2>/dev/null || true)"
		remote_b64="$(jsonfilter -i "$get_body" -e '@.content' 2>/dev/null | tr -d '\r\n' || true)"
		if [ "$skip_unchanged" = "1" ] && [ -n "$remote_b64" ] && [ "$remote_b64" = "$local_b64" ]; then
			cfip_log INFO "Remote GitHub file ($repo:$remote_path) unchanged; skipping commit"
			rm -f "$hdr_file" "$get_body" "$put_body" "$put_resp"
			return 2
		fi
	elif [ "$get_code" != "404" ]; then
		cfip_log ERROR "GitHub GET failed with HTTP $get_code for ${repo}/${remote_path}"
		rm -f "$hdr_file" "$get_body" "$put_body" "$put_resp"
		return 1
	fi

	# shellcheck disable=SC1091
	. /usr/share/libubox/jshn.sh
	json_init
	json_add_string "message" "$commit_msg"
	json_add_string "content" "$local_b64"
	json_add_string "branch" "$branch"
	if [ -n "$existing_sha" ]; then
		json_add_string "sha" "$existing_sha"
	fi
	json_dump > "$put_body"

	local put_code
	put_code="$(curl -sS --connect-timeout 10 --max-time 30 -X PUT -o "$put_resp" -w '%{http_code}' \
		-H @"$hdr_file" -H "Content-Type: application/json" \
		--data-binary "@$put_body" "$api_url" 2>/dev/null || true)"
	put_code="$(printf '%s' "$put_code" | tr -cd '0-9' | cut -c1-3)"
	[ -z "$put_code" ] && put_code="000"

	rm -f "$hdr_file" "$get_body" "$put_body"

	if [ "$put_code" = "200" ] || [ "$put_code" = "201" ]; then
		local new_sha
		new_sha="$(jsonfilter -i "$put_resp" -e '@.commit.sha' 2>/dev/null | cut -c1-7 || true)"
		cfip_log INFO "Uploaded $file_path to GitHub $repo ($branch:$remote_path) commit=${new_sha}"
		rm -f "$put_resp"
		return 0
	else
		local err_msg
		err_msg="$(jsonfilter -i "$put_resp" -e '@.message' 2>/dev/null || echo 'unknown error')"
		cfip_log ERROR "GitHub PUT failed (HTTP $put_code): $err_msg"
		rm -f "$put_resp"
		return 1
	fi
}
