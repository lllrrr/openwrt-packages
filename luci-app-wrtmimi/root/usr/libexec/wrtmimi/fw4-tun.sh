#!/bin/sh
# Manage isolated nftables table (inet wrtmimi_tun) when the active mihomo YAML enables TUN

NFT_TABLE="wrtmimi_tun"
ACTIVE_CONF="/etc/wrtmimi/active.yaml"

clean_rules() {
	if command -v nft >/dev/null 2>&1; then
		nft delete table inet "$NFT_TABLE" 2>/dev/null || true
	fi
}

apply_rules() {
	clean_rules
	command -v nft >/dev/null 2>&1 || return 0
	[ -s "$ACTIVE_CONF" ] || return 0

	local tun_ifaces
	tun_ifaces="$(ucode -e '
		let fs = require("fs");
		let yaml = require("wrtmimi_yaml");
		let raw = fs.readfile(ARGV[0]);
		if (!raw) exit(0);
		let cfg;
		try { cfg = yaml.parse(raw); } catch (e) { exit(0); }
		if (type(cfg) != "object") exit(0);
		let tun = cfg.tun;
		if (type(tun) != "object" || tun.enable != true) exit(0);
		let iface = tun.device || "tun0";
		if (match(iface, /^[a-zA-Z0-9_.-]{1,15}$/)) print(iface + "\n");
	' "$ACTIVE_CONF" 2>/dev/null)"

	[ -z "$tun_ifaces" ] && return 0

	{
		echo "table inet ${NFT_TABLE} {"
		echo "  chain input {"
		echo "    type filter hook input priority filter - 5; policy accept;"
		for iface in $tun_ifaces; do
			echo "    iifname \"${iface}\" accept"
		done
		echo "  }"
		echo "  chain forward {"
		echo "    type filter hook forward priority filter - 5; policy accept;"
		for iface in $tun_ifaces; do
			echo "    iifname \"${iface}\" accept"
			echo "    oifname \"${iface}\" accept"
		done
		echo "  }"
		echo "}"
	} | nft -f - 2>/dev/null || true
}

case "$1" in
	apply)
		apply_rules
		;;
	clean)
		clean_rules
		;;
	*)
		echo "Usage: $0 {apply|clean}" >&2
		exit 1
		;;
esac
