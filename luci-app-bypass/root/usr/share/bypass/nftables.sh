#!/bin/sh
# Copyright (c) 2026 Eugene Chan
# SPDX-License-Identifier: MIT
#
# nftables transparent-proxy backend for luci-app-bypass.
#
# One table is managed:
#   table inet bypass        - the redirect/tproxy ruleset + direct-DNS and
#                              bypass_vps sets (filled by static resolution and
#                              BypassCore's native DNS-result writer).
#
# Sources utils.sh (via app.sh) for $REDIR_PORT, $TCP_PROXY_WAY,
# $TCP_REDIR_PORTS and cache helpers.

# app.sh sources this file during service start. Firewall reloads and hotplug
# actions execute it directly, so initialize the shared helpers and reload the
# persisted runtime port/config in that case.
if ! type first_type >/dev/null 2>&1; then
	. ${APP_PATH:-/usr/share/bypass}/utils.sh
fi

load_standalone_config() {
	[ -n "$TCP_PROXY_WAY" ] && return 0
	[ "$(config_t_get global enabled 0)" = "1" ] || return 1
	REDIR_PORT=$(get_cache_var ACL_GLOBAL_redir_port)
	[ -n "$REDIR_PORT" ] || return 1
	TCP_PROXY_WAY=$(config_t_get global_forwarding tcp_proxy_way redirect)
	TCP_NO_REDIR_PORTS=$(config_t_get global_forwarding tcp_no_redir_ports disable)
	UDP_NO_REDIR_PORTS=$(config_t_get global_forwarding udp_no_redir_ports disable)
	TCP_REDIR_PORTS=$(config_t_get global_forwarding tcp_redir_ports 1:65535)
	PROXY_IPV6=$(config_t_get global_forwarding ipv6_tproxy 0)
	ACCEPT_ICMP=$(config_t_get global_forwarding accept_icmp 0)
	CLIENT_PROXY=$(config_t_get global client_proxy 1)
	DNS_REDIRECT=$(config_t_get global dns_redirect 1)
	WRITE_IPSET_DIRECT=$(config_t_get global_rules write_ipset_direct 1)
	ENABLE_GEOVIEW_IP=$(config_t_get global_rules enable_geoview_ip 1)
}

NFT=$(first_type /usr/sbin/nft nft)
NFT_TABLE=bypass
INCLUDE_FILE=/var/etc/bypass.include
NFT_LOCK_FILE=/var/lock/bypass_nft.lock

# fw4 reloads, interface hotplug events, and init restarts can all enter this
# script independently. Serialize mutations of the shared nft table; use fd 7
# because service.init, rule_update.sh, and hotplug reserve fds 8 and 9.
nft_lock() {
	mkdir -p "$(dirname "$NFT_LOCK_FILE")" || return 1
	exec 7>"$NFT_LOCK_FILE" || return 1
	local tries=0
	while ! flock -xn 7; do
		tries=$((tries + 1))
		if [ "$tries" -ge 30 ]; then
			exec 7>&-
			return 1
		fi
		sleep 1
	done
}

nft_unlock() {
	flock -u 7 2>/dev/null
	exec 7>&-
}

# Port-list "1:65535" / "80,443" / "80-90" -> nft range/set syntax helper.
# Returns empty for "disable" (meaning: do not redirect that protocol).
nft_port_expr() {
	local v=$1
	[ "$v" = "disable" ] && { echo ""; return; }
	echo "$v" | grep -qE '^[0-9]+([:-][0-9]+)?(,[0-9]+([:-][0-9]+)?)*$' || {
		log 0 "Invalid port expression rejected: %s" "$v"
		echo ""
		return 1
	}
	# Convert a:b form and comma list into a nft set of ports/ranges.
	echo "$v" | sed -e 's/:/-/g' -e 's/,/, /g'
}

# Apply a ruleset string via a temp file (atomic).
nft_apply() {
	local ruleset=$1
	local tmp="$TMP_PATH2/nft-ruleset.$$" rc
	mkdir -p "$TMP_PATH2"
	printf '%s\n' "$ruleset" > "$tmp" || { rm -f "$tmp"; return 1; }
	$NFT -f "$tmp" 2>>"$LOG_FILE"
	rc=$?
	rm -f "$tmp"
	return "$rc"
}

# Import a potentially large CIDR list with one nft process instead of spawning
# one process per element. Commands are split into moderate-sized batches while
# nft still applies the file as one transaction.
nft_import_elements() {
	local set_name input unique batch
	set_name=$1
	input=$2
	unique="${input}.unique.$$"
	batch="${input}.nft.$$"
	[ -s "$input" ] || return 0
	# Drop anything that is not a valid IPv4/IPv6 address or CIDR. Mirrors the
	# passwall2 defence-in-depth: a fused record such as "223.255.252.0/230.0.0.0/8"
	# (two CIDRs with no separating newline) fails the single-/ rule and is
	# discarded before it can abort "nft -f". Octet range and prefix length are
	# left to nft; this is structural filtering only. The IPv6 branch accepts
	# compressed forms (::, ::1, 2001:db8::/32) and IPv4-mapped tails (::ffff:1.2.3.4)
	# because it allows hex groups, colons and dots with an optional /prefix.
	if ! grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}(/[0-9]{1,2})?$|^([0-9A-Fa-f]{1,4}:)+[0-9A-Fa-f:.]*(/[0-9]{1,3})?$|^[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(/[0-9]{1,3})?$' "$input" \
		| sort -u > "$unique"; then
		rm -f "$unique" "$batch"
		return 1
	fi
	if ! awk -v table="$NFT_TABLE" -v set_name="$set_name" '
		# Treat any run of whitespace as a record separator (passwall2 style) so
		# splitting never depends on a trailing newline: even if grep lets a line
		# through whose final newline is missing, it cannot fuse with the next one.
		BEGIN { RS = "[ \t\n\r]+" }
		NF {
			gsub(/\r/, "")
			# BusyBox awk commonly limits one output record to about 4 KiB. Keep
			# each nft command comfortably below that limit, including IPv6 CIDRs.
			if (count % 32 == 0) {
				if (count > 0) print " }"
				printf "add element inet %s %s { ", table, set_name
			} else {
				printf ", "
			}
			printf "%s", $0
			count++
		}
		END { if (count > 0) print " }" }
	' "$unique" > "$batch"; then
		rm -f "$unique" "$batch"
		return 1
	fi
	$NFT -f "$batch" 2>>"$LOG_FILE"
	local rc=$?
	rm -f "$unique" "$batch"
	return "$rc"
}

# Print the currently usable default-route devices. The names come from the
# kernel rather than UCI because nftables must match the runtime L3 device
# (for example pppoe-wan, not the logical network name wan).
nft_default_route_devices() {
	{ ip -o -4 route show default; ip -o -6 route show default; } 2>/dev/null | \
		awk '{
			for (i = 1; i <= NF; i++)
				if ($i == "dev" && $(i + 1) ~ /^[A-Za-z0-9_.:@+-]+$/)
					print $(i + 1)
		}' | sort -u
}

# Reconcile the named WAN-interface set in one nft transaction. fw4 can invoke
# this backend while an interface is down, leaving the initial set empty; the
# later ifup hotplug action calls this helper after netifd has restored routes.
nft_refresh_wan_device_set() {
	local dev elements="" rc rules="$TMP_PATH2/nft-wan-device-refresh.$$"
	$NFT list set inet ${NFT_TABLE} bypass_wan >/dev/null 2>&1 || return 1
	mkdir -p "$TMP_PATH2" || return 1
	for dev in $(nft_default_route_devices); do
		elements="${elements:+$elements, }\"$dev\""
	done
	{
		printf 'flush set inet %s bypass_wan\n' "$NFT_TABLE"
		[ -n "$elements" ] && \
			printf 'add element inet %s bypass_wan { %s }\n' "$NFT_TABLE" "$elements"
	} > "$rules"
	$NFT -f "$rules" 2>>"$LOG_FILE"
	rc=$?
	rm -f "$rules"
	return "$rc"
}

cleanup_owned_tproxy_routes() {
	if [ "$(get_cache_var TPROXY_IPV4_OWNED)" = "1" ]; then
		while ip rule del priority 998 fwmark 0x10000/0x10000 lookup 20100 2>/dev/null; do :; done
		ip route flush table 20100 proto 99 2>/dev/null
		unset_cache_var TPROXY_IPV4_OWNED
	fi
	if [ "$(get_cache_var TPROXY_IPV6_OWNED)" = "1" ]; then
		while ip -6 rule del priority 998 fwmark 0x10000/0x10000 lookup 20101 2>/dev/null; do :; done
		ip -6 route flush table 20101 proto 99 2>/dev/null
		unset_cache_var TPROXY_IPV6_OWNED
	fi
}

# Refuse to overwrite policy-routing resources which were not created by this
# service.  Fixed table/priority collisions previously caused silent deletion
# of another package's routes during both start and stop.
reserve_tproxy_resources() {
	cleanup_owned_tproxy_routes
	if ip rule show 2>/dev/null | grep -qE '^[[:space:]]*998:' || \
	   [ -n "$(ip route show table 20100 2>/dev/null)" ]; then
		log 0 "TPROXY IPv4 policy priority 998 or table 20100 is already in use; refusing to overwrite it."
		return 1
	fi
	if [ "$PROXY_IPV6" = "1" ] && { \
	   ip -6 rule show 2>/dev/null | grep -qE '^[[:space:]]*998:' || \
	   [ -n "$(ip -6 route show table 20101 2>/dev/null)" ]; }; then
		log 0 "TPROXY IPv6 policy priority 998 or table 20101 is already in use; refusing to overwrite it."
		return 1
	fi
}

nft_start() {
	if ! load_standalone_config; then
		[ -n "$NFT" ] && $NFT delete table inet ${NFT_TABLE} 2>/dev/null
		cleanup_owned_tproxy_routes
		log 0 "Bypass is disabled or has no active redirect port; skip firewall rules."
		return 0
	fi
	[ -z "$NFT" ] && { log 0 "nft not found; cannot install nftables rules."; return 1; }
	mkdir -p "$(dirname "$INCLUDE_FILE")"

	# Drop any prior table first. `delete table` errors if the table doesn't
	# exist yet (first run), so ignore its stderr; this makes the (re)install
	# idempotent without relying on `flush table` (which also errors when the
	# table is absent and would abort the whole ruleset load below).
	$NFT delete table inet ${NFT_TABLE} 2>/dev/null
	# A previous TPROXY table may have left policy routes behind if validation
	# failed before its replacement ruleset was installed.
	cleanup_owned_tproxy_routes

	local tcp_expr tcp_no_expr udp_no_expr
	tcp_expr=$(nft_port_expr "$TCP_REDIR_PORTS") || return 1
	tcp_no_expr=$(nft_port_expr "$TCP_NO_REDIR_PORTS") || return 1
	udp_no_expr=$(nft_port_expr "$UDP_NO_REDIR_PORTS") || return 1

	local mode=$TCP_PROXY_WAY
	local wireguard_active=0
	[ -s "$TMP_PATH/selected_wireguard_nodes" ] && wireguard_active=1
	# naive upstream builds support redir everywhere; tproxy only in builds
	# compiled with it. Treat anything other than tproxy as redirect.
	[ "$mode" = "tproxy" ] || mode=redirect
	# IPv6 transparent proxying is only possible through TPROXY. Enabling it
	# therefore moves the shared IPv4 listener to TPROXY as well.
	[ "$PROXY_IPV6" = "1" ] && mode=tproxy

	# Sets shared with BypassCore (filled at runtime). Keep router-local
	# addresses in a set as well so management traffic is never intercepted.
	local sets local_elements="" local6_elements="" local_ip wan_elements="" wan_elements_line="" dev
	for local_ip in $(ip -o -4 addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u); do
		local_elements="${local_elements:+$local_elements, }$local_ip"
	done
	[ -n "$local_elements" ] || local_elements=127.0.0.1
	for local_ip in $(ip -o -6 addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u); do
		local6_elements="${local6_elements:+$local6_elements, }$local_ip"
	done
	[ -n "$local6_elements" ] || local6_elements=::1
	for dev in $(nft_default_route_devices); do
		wan_elements="${wan_elements:+$wan_elements, }\"$dev\""
	done
	[ -n "$wan_elements" ] && wan_elements_line="elements = { ${wan_elements} }"
	sets=$(cat <<EOF
table inet ${NFT_TABLE} {
	set bypass_local {
		type ipv4_addr
		elements = { ${local_elements} }
	}
	set bypass_local6 {
		type ipv6_addr
		elements = { ${local6_elements} }
	}
	set bypass_wan {
		type ifname
		size 64
		${wan_elements_line}
	}
	set bypass_direct {
		type ipv4_addr
		size 1048576
		flags interval
		auto-merge
	}
	set bypass_direct6 {
		type ipv6_addr
		size 1048576
		flags interval
		auto-merge
	}
	set bypass_dns {
		type ipv4_addr
		size 32
	}
	set bypass_direct_dns {
		type ipv4_addr
		size 65536
		flags interval, timeout
		auto-merge
	}
	set bypass_direct_dns6 {
		type ipv6_addr
		size 65536
		flags interval, timeout
		auto-merge
	}
	set bypass_vps {
		type ipv4_addr
		size 1024
		flags interval, timeout
	}
	set bypass_vps6 {
		type ipv6_addr
		size 1024
		flags interval, timeout
	}
EOF
)

	local wan_accept="iifname @bypass_wan accept"
	local direct_accept="ip daddr @bypass_direct accept"
	local direct6_accept="ip6 daddr @bypass_direct6 accept"
	# Never accept a connection solely because a previous DNS answer placed its
	# destination in bypass_direct_dns. IP addresses are shared by unrelated CDN
	# hostnames, and an IP-only fast path cannot preserve BypassCore's ordered
	# Proxy/Block/Direct domain semantics. The sets are still populated for
	# compatibility and diagnostics, but BypassCore remains the routing authority.
	if { [ "$WRITE_IPSET_DIRECT" = "1" ] || [ "$ENABLE_GEOVIEW_IP" = "1" ]; }; then
		log 0 "Direct DNS/GeoIP NFTSets are informational; ordered traffic decisions remain inside BypassCore."
	fi

	local nat_chain="" tcp_guard6_chain="" udp_guard_chain="" mangle_chain="" mangle6_chain="" tcp_redirect_rule="" icmp_redirect_rule="" dns_redirect_rule="" dns_nat_bypass="" tcp_no_redir_rule="" udp_no_redir_rule=""
	# REDIRECT mode uses NAT PREROUTING for TCP. ICMP hijacking is implemented
	# in the same NAT base chain and makes the router answer matching IPv4 pings,
	# matching Passwall2's nftables behavior without sending ICMP to BypassCore.
	if [ "$CLIENT_PROXY" = "1" ] && [ "$mode" = "redirect" ] && [ -n "$tcp_expr" ]; then
		# This is an inet-family chain. Restrict the IPv4 listener explicitly;
		# otherwise IPv6 TCP can also hit REDIRECT while no IPv6 inbound exists.
		tcp_redirect_rule="meta nfproto ipv4 meta l4proto tcp tcp dport { ${tcp_expr} } redirect to :${REDIR_PORT}"
	fi
	if [ "$CLIENT_PROXY" = "1" ] && [ "$ACCEPT_ICMP" = "1" ]; then
		icmp_redirect_rule="ip protocol icmp redirect"
	fi
	# Build the no-redirect exclusion rule as a standalone variable. The port-set
	# braces must not be embedded inside a ${var:+...} expansion: ash/dash (and
	# bash) close the expansion at the first '}' after the nested ${...}, leaving
	# a dangling "accept}" that breaks the nft ruleset.
	[ -n "$tcp_no_expr" ] && tcp_no_redir_rule="meta l4proto tcp tcp dport { ${tcp_no_expr} } accept"
	[ -n "$udp_no_expr" ] && udp_no_redir_rule="meta l4proto udp udp dport { ${udp_no_expr} } accept"
	if [ "$CLIENT_PROXY" = "1" ] && [ "$DNS_REDIRECT" = "1" ]; then
		# Match Passwall2's DNS Redirect semantics: LAN clients using a hardcoded
		# port-53 resolver are sent to the router's dnsmasq, whose upstream is the
		# validated BypassCore DNS listener. WAN and router-local input are exempted
		# before this rule.
		dns_redirect_rule="meta l4proto { tcp, udp } th dport 53 redirect to :53"
	elif [ -n "$tcp_redirect_rule" ]; then
		# Only TCP can be redirected here when DNS interception is off.
		dns_nat_bypass="tcp dport 53 ip daddr @bypass_dns accept"
	fi
	# Without a selected WireGuard outbound, NaiveProxy's lack of UDP support
	# keeps the strict fail-closed guard. With WireGuard, UDP is sent to the
	# native BypassCore TPROXY listener below and routed by the same rule order.
	local udp_dns_accept=""
	[ "$DNS_REDIRECT" = "1" ] && udp_dns_accept="meta l4proto udp udp dport 53 accept"
	# When IPv6 TPROXY is disabled there is no IPv6 listener.  Fail closed for
	# exactly the TCP ports which would otherwise be proxied, while preserving
	# explicit Direct/No-Redir destinations and local/DNS traffic.
	if [ "$CLIENT_PROXY" = "1" ] && [ "$PROXY_IPV6" != "1" ] && [ -n "$tcp_expr" ]; then
		local tcp_dns_accept=""
		[ "$DNS_REDIRECT" = "1" ] && tcp_dns_accept="meta l4proto tcp tcp dport 53 accept"
		tcp_guard6_chain="chain tcp_guard6 { type filter hook prerouting priority -152; policy accept;
			meta l4proto != tcp accept
			meta nfproto != ipv6 accept
			${wan_accept}
			iif lo accept
			ip6 daddr @bypass_local6 accept
			${direct6_accept}
			${tcp_dns_accept}
			${tcp_no_redir_rule}
			tcp dport { ${tcp_expr} } counter drop comment \"bypass: IPv6 TCP proxying is disabled\"
		}"
		log 0 "IPv6 TProxy is disabled: non-Direct forwarded IPv6 TCP in the proxy port set is blocked to prevent real-egress leakage."
	fi
	if [ "$CLIENT_PROXY" = "1" ] && [ "$wireguard_active" != "1" ]; then
		udp_guard_chain="chain udp_guard { type filter hook prerouting priority -151; policy accept;
			meta l4proto != udp accept
			${wan_accept}
			iif lo accept
			# DHCP broadcast must not depend on the user-editable Direct IP list.
			ip daddr 255.255.255.255 udp sport 68 udp dport 67 accept
			ip daddr @bypass_local accept
			ip6 daddr @bypass_local6 accept
			${direct_accept}
			${direct6_accept}
			${udp_dns_accept}
			${udp_no_redir_rule}
			counter drop comment \"bypass: NaiveProxy has no UDP support\"
		}"
		if [ -n "$udp_no_expr" ]; then
			log 0 "UDP No Redir Ports [%s] go Direct and may expose the real egress IP; other forwarded external UDP is blocked." "$UDP_NO_REDIR_PORTS"
		else
			log 0 "UDP strict mode: forwarded external UDP is blocked to prevent NaiveProxy bypass."
		fi
	elif [ "$CLIENT_PROXY" = "1" ]; then
		log 0 "WireGuard UDP mode: forwarded UDP is routed through BypassCore; NaiveProxy UDP routes fail closed."
		if [ "$PROXY_IPV6" != "1" ]; then
			udp_guard_chain="chain udp_guard6 { type filter hook prerouting priority -151; policy accept;
				meta l4proto != udp accept
				meta nfproto != ipv6 accept
				${wan_accept}
				iif lo accept
				ip6 daddr @bypass_local6 accept
				${direct6_accept}
				${udp_dns_accept}
				${udp_no_redir_rule}
				counter drop comment \"bypass: IPv6 UDP proxying is disabled\"
			}"
		fi
	fi
	if [ -n "$tcp_redirect_rule" ] || [ -n "$icmp_redirect_rule" ] || [ -n "$dns_redirect_rule" ]; then
		nat_chain="chain prerouting { type nat hook prerouting priority -100; policy accept;
			${wan_accept}
			iif lo accept
			ip daddr @bypass_local accept
			${dns_redirect_rule}
			${dns_nat_bypass}
			${direct_accept}
			${tcp_redirect_rule:+$tcp_no_redir_rule}
			${tcp_redirect_rule}
			${icmp_redirect_rule}
		}"
	fi
	# TPROXY is used for TCP when selected globally and independently for UDP
	# whenever a WireGuard node is active.
	local tcp_tproxy_rule="" udp_tproxy_rule="" tcp6_tproxy_rule="" udp6_tproxy_rule=""
	if [ "$CLIENT_PROXY" = "1" ] && [ "$mode" = "tproxy" ] && [ -n "$tcp_expr" ]; then
		tcp_tproxy_rule="meta l4proto tcp tcp dport { ${tcp_expr} } tproxy ip to 127.0.0.1:${REDIR_PORT} meta mark set meta mark | 0x10000 accept"
		[ "$PROXY_IPV6" = "1" ] && \
			tcp6_tproxy_rule="meta l4proto tcp tcp dport { ${tcp_expr} } tproxy ip6 to [::1]:${REDIR_PORT} meta mark set meta mark | 0x10000 accept"
	fi
	if [ "$CLIENT_PROXY" = "1" ] && [ "$wireguard_active" = "1" ]; then
		udp_tproxy_rule="meta l4proto udp tproxy ip to 127.0.0.1:${REDIR_PORT} meta mark set meta mark | 0x10000 accept"
		[ "$PROXY_IPV6" = "1" ] && \
			udp6_tproxy_rule="meta l4proto udp tproxy ip6 to [::1]:${REDIR_PORT} meta mark set meta mark | 0x10000 accept"
	fi
	if [ -n "$tcp_tproxy_rule$udp_tproxy_rule" ]; then
		# Both families have the same active transports. Skip unrelated packets
		# before any named set lookup, including TCP in REDIRECT + WireGuard mode.
		local proto_guard dhcp_bypass="" dns4_bypass="" dns6_bypass=""
		if [ -z "$tcp_tproxy_rule" ]; then
			proto_guard="meta l4proto != udp accept"
		elif [ -z "$udp_tproxy_rule" ]; then
			proto_guard="meta l4proto != tcp accept"
		else
			proto_guard="meta l4proto != { tcp, udp } accept"
		fi
		[ -n "$udp_tproxy_rule" ] && dhcp_bypass="ip daddr 255.255.255.255 udp sport 68 udp dport 67 accept"
		# The protocol guard limits th to TCP/UDP. With DNS interception,
		# leave all port-53 traffic for the later NAT hook.
		if [ "$DNS_REDIRECT" = "1" ]; then
			dns4_bypass="th dport 53 accept"
			dns6_bypass="$dns4_bypass"
		else
			dns4_bypass="th dport 53 ip daddr @bypass_dns accept"
		fi
		mangle_chain="chain tproxy_prerouting { type filter hook prerouting priority mangle; policy accept;
			meta nfproto != ipv4 accept
			${proto_guard}
			${wan_accept}
			iif lo accept
			${dhcp_bypass}
			${dns4_bypass}
			ip daddr @bypass_local accept
			${direct_accept}
			${tcp_tproxy_rule:+$tcp_no_redir_rule}
			${udp_tproxy_rule:+$udp_no_redir_rule}
			${tcp_tproxy_rule}
			${udp_tproxy_rule}
		}"
		if [ "$PROXY_IPV6" = "1" ] && [ -n "$tcp6_tproxy_rule$udp6_tproxy_rule" ]; then
			mangle6_chain="chain tproxy_prerouting6 { type filter hook prerouting priority mangle; policy accept;
				meta nfproto != ipv6 accept
				${proto_guard}
				${wan_accept}
				iif lo accept
				${dns6_bypass}
				ip6 daddr @bypass_local6 accept
				${direct6_accept}
				${tcp6_tproxy_rule:+$tcp_no_redir_rule}
				${udp6_tproxy_rule:+$udp_no_redir_rule}
				${tcp6_tproxy_rule}
				${udp6_tproxy_rule}
			}"
		fi
		# Preserve mwan3/PBR marks in the low bits and reserve one high bit only.
		reserve_tproxy_resources || return 1
		ip rule add priority 998 fwmark 0x10000/0x10000 lookup 20100 2>/dev/null || {
			log 0 "Could not install the TPROXY policy rule."
			return 1
		}
		ip route replace local 0.0.0.0/0 dev lo proto 99 table 20100 2>/dev/null || {
			ip rule del priority 998 fwmark 0x10000/0x10000 lookup 20100 2>/dev/null
			log 0 "Could not install the TPROXY local route."
			return 1
		}
		set_cache_var TPROXY_IPV4_OWNED 1
		if [ "$PROXY_IPV6" = "1" ]; then
			ip -6 rule add priority 998 fwmark 0x10000/0x10000 lookup 20101 2>/dev/null || {
				cleanup_owned_tproxy_routes
				log 0 "Could not install the IPv6 TPROXY policy rule."
				return 1
			}
			ip -6 route replace local ::/0 dev lo proto 99 table 20101 2>/dev/null || {
				ip -6 rule del priority 998 fwmark 0x10000/0x10000 lookup 20101 2>/dev/null
				cleanup_owned_tproxy_routes
				log 0 "Could not install the IPv6 TPROXY local route."
				return 1
			}
			set_cache_var TPROXY_IPV6_OWNED 1
		fi
	fi

	local ruleset="${sets}
	${nat_chain}
	${tcp_guard6_chain}
	${udp_guard_chain}
	${mangle_chain}
	${mangle6_chain}
	}"
	nft_apply "$ruleset" || {
		cleanup_owned_tproxy_routes
		log 0 "nft ruleset apply failed."
		return 1
	}
	# Reconcile once more after the base transaction in case netifd changed the
	# active default route while the ruleset was being assembled.
	nft_refresh_wan_device_set || {
		$NFT delete table inet ${NFT_TABLE} 2>/dev/null
		cleanup_owned_tproxy_routes
		log 0 "WAN interface exemptions could not be loaded; removed the incomplete nftables ruleset."
		return 1
	}

	# Passwall2-style Direct IP List: literal prefixes and geoip:CODE entries are
	# inserted into sets matched before REDIRECT/TPROXY, so they never enter the
	# transparent core. Keep the editable source as an opkg conffile.
	local direct_file=/usr/share/bypass/direct_ip direct4_file="$TMP_PATH2/direct-ip4" direct6_file="$TMP_PATH2/direct-ip6" direct_entry direct_code lan_device
	[ ! -L "$direct_file" ] || {
		$NFT delete table inet ${NFT_TABLE} 2>/dev/null
		cleanup_owned_tproxy_routes
		log 0 "Direct IP List is a symbolic link; firewall setup refused."
		return 1
	}
	[ ! -f "$direct_file" ] || [ "$(wc -c < "$direct_file" 2>/dev/null)" -le 196608 ] 2>/dev/null || {
		$NFT delete table inet ${NFT_TABLE} 2>/dev/null
		cleanup_owned_tproxy_routes
		log 0 "Direct IP List exceeds the 192 KiB safety limit; firewall setup refused."
		return 1
	}
	: > "$direct4_file"
	: > "$direct6_file"
	if [ -s "$direct_file" ]; then
		while IFS= read -r direct_entry || [ -n "$direct_entry" ]; do
			direct_entry=$(printf '%s' "$direct_entry" | sed 's/\r$//;s/^[[:space:]]*//;s/[[:space:]]*$//')
			case "$direct_entry" in
				''|'#'*) continue ;;
				geoip:*)
					direct_code=${direct_entry#geoip:}
					get_geoip "$direct_code" ipv4 >> "$direct4_file" || {
						$NFT delete table inet ${NFT_TABLE} 2>/dev/null
						cleanup_owned_tproxy_routes
						log 0 "Direct IP GeoData entry [%s] could not be loaded; firewall setup refused." "$direct_entry"
						return 1
					}
					get_geoip "$direct_code" ipv6 >> "$direct6_file" || {
						$NFT delete table inet ${NFT_TABLE} 2>/dev/null
						cleanup_owned_tproxy_routes
						log 0 "Direct IP GeoData entry [%s] could not be loaded; firewall setup refused." "$direct_entry"
						return 1
					}
					;;
				*:*) printf '%s\n' "$direct_entry" >> "$direct6_file" ;;
				*) printf '%s\n' "$direct_entry" >> "$direct4_file" ;;
			esac
		done < "$direct_file"
	fi
	# Like current Passwall2, always protect the actual LAN interface prefixes
	# even when the user customizes the static list. Resolve the runtime netifd
	# device instead of relying on the obsolete network.lan.ifname state key.
	network_flush_cache 2>/dev/null
	network_get_device lan_device lan 2>/dev/null
	if [ -n "$lan_device" ]; then
		ip -o -4 addr show dev "$lan_device" 2>/dev/null | awk '{print $4}' >> "$direct4_file"
		ip -o -6 addr show dev "$lan_device" 2>/dev/null | awk '{print $4}' >> "$direct6_file"
	fi
	if ! nft_import_elements bypass_direct "$direct4_file" || \
	   ! nft_import_elements bypass_direct6 "$direct6_file"; then
		$NFT delete table inet ${NFT_TABLE} 2>/dev/null
		cleanup_owned_tproxy_routes
		log 0 "Direct IP List could not be loaded; removed the incomplete nftables ruleset."
		return 1
	fi

	# Pre-populate bypass_vps only for active node server IPs (literal or
	# resolved), so unused node definitions do not consume DNS work or set space.
	# This also protects a future router-OUTPUT implementation from recursion.
	# run_naive_nodes already resolved every selected endpoint into egress_map4/6;
	# reuse those results instead of paying for a second serial resolveip round.
	# Fall back to fresh resolution only when the maps are unavailable (standalone
	# fw4-include invocation before the service has started). All element batches
	# go through nft_import_elements so one nft process applies them, instead of
	# spawning a process per IP.
	local ip node address direct_dns vps4_file vps6_file dns4_file
	vps4_file="$TMP_PATH2/vps-ip4"
	vps6_file="$TMP_PATH2/vps-ip6"
	dns4_file="$TMP_PATH2/dns-ip4"
	: > "$vps4_file"
	: > "$vps6_file"
	: > "$dns4_file"
	if [ -s "$TMP_PATH/egress_map4" ] || [ -s "$TMP_PATH/egress_map6" ]; then
		awk 'NF { print $1 }' "$TMP_PATH/egress_map4" >> "$vps4_file" 2>/dev/null
		awk 'NF { print $1 }' "$TMP_PATH/egress_map6" >> "$vps6_file" 2>/dev/null
	else
		while IFS= read -r node; do
			[ -n "$node" ] || continue
			if [ "$(node_type "$node")" = "wireguard" ]; then
				address=$(config_n_get "$node" peer_address)
			else
				address=$(config_n_get "$node" address)
			fi
			resolve_all_ipv4 "$address" >> "$vps4_file"
			resolve_all_ipv6 "$address" >> "$vps6_file"
		done < "$TMP_PATH/selected_nodes"
	fi
	get_wan_ips ip4 >> "$vps4_file"
	get_wan_ips ip6 >> "$vps6_file"
	nft_import_elements bypass_vps "$vps4_file" || \
		log 0 "bypass_vps population failed; node-server redirection exemption may be incomplete."
	nft_import_elements bypass_vps6 "$vps6_file" || \
		log 0 "bypass_vps6 population failed; node-server redirection exemption may be incomplete."
	direct_dns=$(get_direct_dns_ipv4)
	[ -n "$direct_dns" ] || direct_dns=223.5.5.5
	for ip in $(printf '%s\n' "$direct_dns" | tr ' ' '\n' | awk 'NF' | head -n 32); do
		printf '%s\n' "$ip" >> "$dns4_file"
	done
	if nft_import_elements bypass_dns "$dns4_file"; then
		log 1 "Add direct IPv4 DNS to whitelist: %s" "$(printf '%s' "$direct_dns" | tr '\n' ' ')"
	else
		log 0 "bypass_dns population failed; direct DNS queries may be redirected."
	fi

	# Optionally parse Direct-rule GeoIP entries into informational interval sets.
	# These sets are intentionally not accepted before BypassCore: an IP-only
	# shortcut cannot preserve ordered domain rules or distinguish shared CDN IPs.
	if [ "$ENABLE_GEOVIEW_IP" = "1" ]; then
		local sid ip_rule code geo4_file geo6_file geo4_count geo6_count
		geo4_file="$TMP_PATH2/direct-geoip4"
		geo6_file="$TMP_PATH2/direct-geoip6"
		: > "$geo4_file"
		: > "$geo6_file"
		log 0 "Parsing Direct GeoIP entries into informational nftables sets..."
		for sid in $(shunt_rule_sections); do
			[ "$(config_n_get "$sid" is_default 0)" = "1" ] && continue
			[ "$(config_n_get "$sid" outbound)" = "_direct" ] || continue
			while IFS= read -r ip_rule; do
				case "$ip_rule" in ''|'#'*) continue ;; esac
				case "$ip_rule" in
					geoip:*)
						code=${ip_rule#geoip:}
						get_geoip "$code" ipv4 >> "$geo4_file"
						get_geoip "$code" ipv6 >> "$geo6_file"
						;;
					*:*/*|*:*) printf '%s\n' "$ip_rule" >> "$geo6_file" ;;
					*) printf '%s\n' "$ip_rule" >> "$geo4_file" ;;
				esac
			done <<-EOF
			$(config_n_get "$sid" ip_list)
			EOF
		done
		geo4_count=$(sort -u "$geo4_file" 2>/dev/null | grep -c .)
		geo6_count=$(sort -u "$geo6_file" 2>/dev/null | grep -c .)
		if nft_import_elements bypass_direct_dns "$geo4_file" && nft_import_elements bypass_direct_dns6 "$geo6_file"; then
			log 0 "Direct GeoIP parsing completed: IPv4=%s, IPv6=%s." "$geo4_count" "$geo6_count"
		else
			$NFT flush set inet ${NFT_TABLE} bypass_direct_dns 2>/dev/null
			$NFT flush set inet ${NFT_TABLE} bypass_direct_dns6 2>/dev/null
			log 0 "Direct GeoIP parsing failed; BypassCore remains authoritative."
		fi
	fi

	if ! nft_gen_include; then
		log 0 "Could not persist the fw4 include; refusing to report firewall startup as successful."
		[ -n "${BYPASS_NFT_ACTION:-}" ] && {
			$NFT delete table inet ${NFT_TABLE} 2>/dev/null
			cleanup_owned_tproxy_routes
			return 1
		}
	fi
	log 0 "nftables ruleset installed (mode=%s, redir_port=%s)." "$mode" "$REDIR_PORT"
}

nft_stop() {
	nft_lock || { log 0 "Could not acquire the nftables operation lock for stop."; return 1; }
	# Remove tproxy local-route scaffolding if present.
	cleanup_owned_tproxy_routes
	[ -n "$NFT" ] && $NFT delete table inet ${NFT_TABLE} 2>/dev/null
	rm -f "$INCLUDE_FILE" 2>/dev/null
	log 0 "nftables ruleset removed."
	nft_unlock
}

# Write the fw4 include script so the ruleset survives firewall reloads.
nft_gen_include() {
	local include_tmp="${INCLUDE_FILE}.tmp.$$"
	mkdir -p "$(dirname "$INCLUDE_FILE")" || return 1
	cat <<-EOF > "$include_tmp" || { rm -f "$include_tmp"; return 1; }
		#!/bin/sh
		${APP_PATH}/nftables.sh start
	EOF
	chmod 755 "$include_tmp" 2>/dev/null && mv -f "$include_tmp" "$INCLUDE_FILE" 2>/dev/null || {
		rm -f "$include_tmp"
		return 1
	}
}

# Refresh runtime-derived nftables sets (WAN devices, router-local addresses,
# domestic DNS whitelist, and LAN prefixes) in place after network events.
nft_refresh_runtime_sets() {
	local dev wan_elements="" local_ip local_elements="" local6_elements=""
	local direct_dns dns_elements="" lan_device lan4_file lan6_file rc
	local rules="$TMP_PATH2/nft-runtime-refresh.$$"
	$NFT list set inet ${NFT_TABLE} bypass_wan >/dev/null 2>&1 || return 1
	mkdir -p "$TMP_PATH2" || return 1
	for dev in $(nft_default_route_devices); do
		wan_elements="${wan_elements:+$wan_elements, }\"$dev\""
	done
	for local_ip in $(ip -o -4 addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u); do
		local_elements="${local_elements:+$local_elements, }$local_ip"
	done
	[ -n "$local_elements" ] || local_elements=127.0.0.1
	for local_ip in $(ip -o -6 addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | sort -u); do
		local6_elements="${local6_elements:+$local6_elements, }$local_ip"
	done
	[ -n "$local6_elements" ] || local6_elements=::1
	direct_dns=$(get_direct_dns_ipv4)
	[ -n "$direct_dns" ] || direct_dns=223.5.5.5
	for local_ip in $(printf '%s\n' "$direct_dns" | tr ' ' '\n' | awk 'NF' | head -n 32); do
		dns_elements="${dns_elements:+$dns_elements, }$local_ip"
	done
	{
		printf 'flush set inet %s bypass_wan\n' "$NFT_TABLE"
		[ -n "$wan_elements" ] && \
			printf 'add element inet %s bypass_wan { %s }\n' "$NFT_TABLE" "$wan_elements"
		printf 'flush set inet %s bypass_local\n' "$NFT_TABLE"
		printf 'add element inet %s bypass_local { %s }\n' "$NFT_TABLE" "$local_elements"
		printf 'flush set inet %s bypass_local6\n' "$NFT_TABLE"
		printf 'add element inet %s bypass_local6 { %s }\n' "$NFT_TABLE" "$local6_elements"
		printf 'flush set inet %s bypass_dns\n' "$NFT_TABLE"
		[ -n "$dns_elements" ] && \
			printf 'add element inet %s bypass_dns { %s }\n' "$NFT_TABLE" "$dns_elements"
	} > "$rules"
	$NFT -f "$rules" 2>>"$LOG_FILE"
	rc=$?
	rm -f "$rules"
	[ "$rc" = "0" ] || return "$rc"

	network_flush_cache 2>/dev/null
	network_get_device lan_device lan 2>/dev/null
	if [ -n "$lan_device" ]; then
		lan4_file="$TMP_PATH2/lan-refresh-ip4.$$"
		lan6_file="$TMP_PATH2/lan-refresh-ip6.$$"
		ip -o -4 addr show dev "$lan_device" 2>/dev/null | awk '{print $4}' > "$lan4_file"
		ip -o -6 addr show dev "$lan_device" 2>/dev/null | awk '{print $4}' > "$lan6_file"
		[ -s "$lan4_file" ] && nft_import_elements bypass_direct "$lan4_file"
		[ -s "$lan6_file" ] && nft_import_elements bypass_direct6 "$lan6_file"
		rm -f "$lan4_file" "$lan6_file"
	fi
	return 0
}

# Cheap WAN runtime refresh on hotplug ifup/ifupdate (no full restart).
nft_update_wan_sets() {
	[ -z "$NFT" ] && return 0
	nft_lock || { log 0 "Could not acquire the nftables operation lock for WAN refresh."; return 1; }
	# Reconcile ingress devices, router-local addresses, domestic DNS whitelist,
	# and LAN prefixes. In particular, fw4 may have rebuilt the table while an
	# interface was down, or DHCP/PPPoE/PD renewal may have changed addresses.
	if ! nft_refresh_runtime_sets; then
		log 0 "Could not refresh runtime nftables sets after a network event."
		nft_unlock
		return 1
	fi
	# Re-add current WAN IPs to bypass_vps so the router's own egress stays direct.
	local wan
	for wan in $(get_wan_ips ip4); do
		$NFT add element inet ${NFT_TABLE} bypass_vps "{ $wan }" 2>/dev/null
	done
	for wan in $(get_wan_ips ip6); do
		$NFT add element inet ${NFT_TABLE} bypass_vps6 "{ $wan }" 2>/dev/null
	done
	nft_unlock
}

nft_start_and_resync() {
	nft_lock || { log 0 "Could not acquire the nftables operation lock for start."; return 1; }
	local rc=0
	nft_start || rc=$?
	# A standalone invocation comes from fw4's generated include. The table has
	# just been recreated, so refresh BypassCore's set metadata and invalidate
	# its writer-side TTL dedupe state before accepting later DNS results.
	if [ "$rc" = "0" ] && [ -z "${BYPASS_NFT_ACTION:-}" ] && \
	   [ "$(config_t_get global enabled 0)" = "1" ] && process_alive bypasscore; then
		if ! bypasscore_nftsets_ready; then
			log 0 "Firewall reloaded, but BypassCore could not resynchronize its DNS-result NFTSets."
			rc=1
		fi
	fi
	nft_unlock
	return "$rc"
}

# Dispatch. app.sh sets BYPASS_NFT_ACTION before sourcing; standalone invocations
# continue to use their first argument.
case "${BYPASS_NFT_ACTION:-${1:-start}}" in
	start)        nft_start_and_resync ;;
	stop)         nft_stop ;;
	gen_include)  nft_gen_include ;;
	update_wan_sets) nft_update_wan_sets ;;
esac
