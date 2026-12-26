#!/bin/sh
# Point dnsmasq's upstream at sing-box's direct DNS inbound while the service
# runs, and put the original config back when it stops or is uninstalled.
#
# Two rules keep this from becoming a DNS black hole:
#   1. The original UCI state is backed up once, before the first apply. Restore
#      replays that exact state instead of guessing what to delete.
#   2. A server entry that just points back at our own dns-in port is treated
#      as plugin-managed, never saved as "original". Otherwise restoring it
#      after the core stopped would leave dnsmasq forwarding to a dead port.
#   3. If the restored state has no upstream server, noresolv=1 would make
#      dnsmasq refuse to use resolv.conf as well - so it is cleared in that
#      case. A user-set noresolv=1 with no server is indistinguishable from
#      a broken state, and using resolv.conf is the only safe fallback.

ACTIVE_CONF="/etc/wrtbox/active.json"
BACKUP="/etc/wrtbox/dns-upstream.backup"
TASK_LOG="/tmp/log/wrtbox-tasks.log"
MAGIC="# wrtbox-dns-backup-v1"
LEGACY_PORT="1053"

log_msg() {
	mkdir -p /tmp/log
	printf '[%s] [dns-upstream] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$TASK_LOG" 2>/dev/null || true
	logger -t wrtbox "$1" 2>/dev/null || true
}

# Read the listen_port of the direct DNS inbound from the active config.
# Matching on a "dns" tag plus direct type avoids picking up mixed-in (7890).
get_dns_port() {
	command -v ucode >/dev/null 2>&1 || return 0
	ucode -e '
		let fs = require("fs");
		let raw = fs.readfile(ARGV[0]);
		if (!raw) exit(0);
		let cfg;
		try { cfg = json(raw); } catch (e) { exit(0); }
		if (type(cfg.inbounds) != "array") exit(0);
		for (let ib in cfg.inbounds) {
			if (type(ib) == "object" && ib.type == "direct" && ib.listen_port &&
				type(ib.tag) == "string" && index(ib.tag, "dns") >= 0) {
				print(int(ib.listen_port));
				exit(0);
			}
		}
	' "$ACTIVE_CONF" 2>/dev/null | head -1
}

# The first dnsmasq section is the LAN resolver we need to redirect.
get_dnsmasq_section() {
	uci show dhcp 2>/dev/null | sed -n 's/^dhcp\.\([^.]*\)=dnsmasq$/\1/p' | head -1
}

is_our_server() {
	case "$1" in
	"127.0.0.1#$2"|"127.0.0.1#$LEGACY_PORT") return 0 ;;
	esac
	return 1
}

backup_state() {
	local section="$1" port="$2" noresolv set=0
	noresolv="$(uci -q get "dhcp.$section.noresolv" 2>/dev/null)"
	[ -n "$noresolv" ] && set=1
	{
		printf '%s\n' "$MAGIC"
		printf 'SECTION=%s\n' "$section"
		printf 'PORT=%s\n' "$port"
		printf 'NORESOLV_SET=%s\n' "$set"
		printf 'NORESOLV=%s\n' "${noresolv:-0}"
		printf 'SERVERS_BEGIN\n'
		uci -q get "dhcp.$section.server" 2>/dev/null | while IFS= read -r s; do
			[ -n "$s" ] || continue
			is_our_server "$s" "$port" || printf '%s\n' "$s"
		done
		printf 'SERVERS_END\n'
	} > "$BACKUP"
}

apply() {
	local port section
	port="$(get_dns_port)"
	if [ -z "$port" ]; then
		log_msg "no direct dns inbound in $ACTIVE_CONF; leaving dnsmasq untouched"
		return 0
	fi
	section="$(get_dnsmasq_section)"
	if [ -z "$section" ]; then
		log_msg "no dnsmasq section found; leaving dnsmasq untouched"
		return 0
	fi

	# Already running: refresh the upstream only if the port changed.
	if [ -f "$BACKUP" ] && head -1 "$BACKUP" 2>/dev/null | grep -qF "$MAGIC"; then
		local old_port
		old_port="$(sed -n 's/^PORT=//p' "$BACKUP" | head -1)"
		if [ "$old_port" = "$port" ] &&
			uci -q get "dhcp.$section.server" 2>/dev/null | grep -qF "127.0.0.1#$port"; then
			return 0
		fi
	fi

	[ -f "$BACKUP" ] || backup_state "$section" "$port"
	uci -q delete "dhcp.$section.server"
	uci add_list "dhcp.$section.server"="127.0.0.1#$port"
	uci set "dhcp.$section.noresolv=1"
	uci commit dhcp
	/etc/init.d/dnsmasq restart >/dev/null 2>&1
	log_msg "dnsmasq upstream set to 127.0.0.1#$port"
}

restore() {
	[ -f "$BACKUP" ] || return 0
	if ! head -1 "$BACKUP" 2>/dev/null | grep -qF "$MAGIC"; then
		log_msg "backup has unexpected format; refusing to guess a restore"
		return 1
	fi

	local section port set=0 noresolv count=0
	section="$(sed -n 's/^SECTION=//p' "$BACKUP" | head -1)"
	port="$(sed -n 's/^PORT=//p' "$BACKUP" | head -1)"
	set="$(sed -n 's/^NORESOLV_SET=//p' "$BACKUP" | head -1)"
	noresolv="$(sed -n 's/^NORESOLV=//p' "$BACKUP" | head -1)"
	[ -n "$section" ] || { rm -f "$BACKUP"; return 0; }

	uci -q delete "dhcp.$section.server"
	while IFS= read -r s; do
		[ -n "$s" ] || continue
		uci add_list "dhcp.$section.server=$s"
		count=$((count + 1))
	done <<EOF
$(awk '/^SERVERS_BEGIN$/{f=1;next} /^SERVERS_END$/{f=0} f' "$BACKUP")
EOF

	if [ "$set" = "1" ] && { [ "$noresolv" != "1" ] || [ "$count" -gt 0 ]; }; then
		uci set "dhcp.$section.noresolv=$noresolv"
	else
		uci -q delete "dhcp.$section.noresolv"
	fi
	uci commit dhcp
	/etc/init.d/dnsmasq restart >/dev/null 2>&1
	rm -f "$BACKUP"
	log_msg "dnsmasq upstream restored (original servers: $count)"
}

case "$1" in
apply)  apply ;;
restore) restore ;;
*)
	echo "Usage: $0 {apply|restore}" >&2
	exit 1
	;;
esac
