#!/bin/sh
# Point dnsmasq's upstream at mihomo's direct DNS inbound while the service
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

ACTIVE_CONF="/etc/wrtmimi/active.yaml"
BACKUP="/etc/wrtmimi/dns-upstream.backup"
TASK_LOG="/tmp/log/wrtmimi-tasks.log"
MAGIC="# wrtmimi-dns-backup-v1"
LEGACY_PORT="1053"

log_msg() {
	mkdir -p /tmp/log
	printf '[%s] [dns-upstream] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$TASK_LOG" 2>/dev/null || true
	logger -t wrtmimi "$1" 2>/dev/null || true
}

# Read the listen_port of the direct DNS inbound from the active config.
# Matching on a "dns" tag plus direct type avoids picking up mixed-in (7890).
# Read the listen port of mihomo's DNS server from the active YAML config.
get_dns_port() {
	command -v ucode >/dev/null 2>&1 || return 0
	ucode -e '
		let fs = require("fs");
		let yaml = require("wrtmimi_yaml");
		let raw = fs.readfile(ARGV[0]);
		if (!raw) exit(0);
		let cfg;
		try { cfg = yaml.parse(raw); } catch (e) { exit(0); }
		if (type(cfg) != "object") exit(0);
		let dns = cfg.dns;
		if (type(dns) != "object" || dns.enable == false) exit(0);
		let listen = dns.listen;
		if (type(listen) != "string") exit(0);
		let m = match(trim(listen), /:([0-9]+)$/);
		if (m) print(int(m[1]));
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
	port="${1:-$(get_dns_port)}"
	if [ -z "$port" ]; then
		log_msg "no direct dns inbound in $ACTIVE_CONF; leaving dnsmasq untouched"
		return 0
	fi
	case "$port" in
	''|*[!0-9]*)
		log_msg "invalid dns port '$port'; leaving dnsmasq untouched"
		return 1
		;;
	esac
	# Port 53 belongs to dnsmasq itself: forwarding to it would make the
	# resolver query itself and take DNS down. The active config is
	# normalised to a private port before it gets here, so this is a last
	# line of defence.
	if [ "$port" -lt 1024 ]; then
		log_msg "refusing to forward dnsmasq to privileged port $port"
		return 1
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

PIDFILE="/tmp/wrtmimi_dns_watch.pid"

service_running() {
	ubus -S call service list '{"name":"wrtmimi"}' 2>/dev/null | grep -q '"running":true'
}

# True once the core's DNS inbound is actually listening. The socket table is
# the ground truth: the port is opened only after the whole configuration
# (including any geodata download) has loaded successfully.
dns_port_open() {
	local port="$1"
	[ -n "$port" ] || return 1
	netstat -lntu 2>/dev/null | grep -qE "[:.]${port}[[:space:]]"
}

stop_watch() {
	local pid p cmd
	if [ -f "$PIDFILE" ]; then
		pid="$(cat "$PIDFILE" 2>/dev/null)"
		if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
			kill "$pid" 2>/dev/null || true
		fi
		rm -f "$PIDFILE"
	fi
	# Also sweep a watcher left over from an interrupted run, where the pidfile
	# was overwritten by a newer one or lost across a reboot of the script.
	for p in /proc/[0-9]*; do
		pid="${p#/proc/}"
		[ "$pid" = "$$" ] && continue
		cmd="$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null)"
		case "$cmd" in
		*"/usr/libexec/wrtmimi/dns-upstream.sh watch"*) kill "$pid" 2>/dev/null || true ;;
		esac
	done
}

# Deferred dnsmasq switch. mihomo resolves its geodata/provider hosts through
# the router's resolver while it loads the configuration, before its own DNS
# inbound exists. Pointing dnsmasq at that port up front deadlocks the
# download, and when the core then exits the LAN is left without DNS at all.
# So the switch waits for the port to open, and is undone if the core dies
# afterwards (procd gives up respawning a config it cannot load).
watch() {
	local port section tries=0 miss=0 applied=0

	port="$(get_dns_port)"
	section="$(get_dnsmasq_section)"
	if [ -z "$port" ] || [ -z "$section" ]; then
		log_msg "watch: no dns inbound or no dnsmasq section; leaving dnsmasq untouched"
		return 0
	fi
	echo $$ > "$PIDFILE"

	# Phase 1: wait for the core's DNS inbound (up to two minutes).
	while [ "$tries" -lt 120 ]; do
		if service_running; then
			miss=0
			if dns_port_open "$port"; then
				if apply "$port"; then
					applied=1
				else
					rm -f "$PIDFILE"
					return 0
				fi
				break
			fi
		else
			miss=$((miss + 1))
			# procd respawns a crashing core a few times; once it has been
			# gone this long it is not coming back on its own.
			if [ "$miss" -ge 10 ]; then
				log_msg "core is not running; dnsmasq left unchanged"
				rm -f "$PIDFILE"
				return 0
			fi
		fi
		sleep 1
		tries=$((tries + 1))
	done

	if [ "$applied" != "1" ]; then
		log_msg "core DNS did not come up in time; dnsmasq left unchanged"
		rm -f "$PIDFILE"
		return 0
	fi

	# Phase 2: never leave dnsmasq aimed at a port that stopped listening.
	miss=0
	while :; do
		sleep 2
		if service_running; then
			miss=0
			continue
		fi
		miss=$((miss + 1))
		if [ "$miss" -ge 5 ]; then
			log_msg "core stopped; restoring dnsmasq upstream"
			restore >/dev/null 2>&1
			break
		fi
	done
	rm -f "$PIDFILE"
}

case "$1" in
apply)  apply ;;
restore) restore ;;
watch) watch ;;
stop-watch) stop_watch ;;
*)
	echo "Usage: $0 {apply|restore|watch|stop-watch}" >&2
	exit 1
	;;
esac
