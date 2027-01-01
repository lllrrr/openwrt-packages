'use strict';
import * as fs from 'fs';
import { connect as ubus_connect } from 'ubus';
import { cursor } from 'uci';
import {
	norm_mac, valid_ipv4, ip2int, ip_in_net, read_text, decode_b64url
} from '/usr/share/lusion/ucode/util.uc';

const CTRACK = '/proc/net/nf_conntrack';
const CTRACK_MAX = '/proc/sys/net/netfilter/nf_conntrack_max';
const LEASES = '/tmp/dhcp.leases';
const NAMES_FILE = '/etc/lusion/device-names';
const META_FILE = '/etc/lusion/device-meta';

// Module-level caches. When loaded by rpcd-mod-ucode this survives across
// calls, so repeated 3-second polls avoid re-reading static metadata and can
// compute per-flow rate deltas from the previous sample.
let bus = null;
function ubus() {
	try {
		if (!bus)
			bus = ubus_connect();
		return bus;
	} catch (e) {
		bus = null;
		return null;
	}
}

let lan_cache = { at: 0, info: null };
let host_cache = { at: 0, map: {} };
let meta_cache = { at: 0, names: {}, meta: {} };
let snap = { at: 0, data: null };
let prev = { at: 0, flows: {} };
let ip_local_cache = {};

function now() {
	return time();
}

function call_bus(obj, method, args) {
	try {
		let b = ubus();
		if (!b)
			return null;
		return b.call(obj, method, args ?? {});
	} catch (e) {
		bus = null;
		return null;
	}
}

function read_names_meta(t) {
	if (meta_cache.at && t - meta_cache.at < 3)
		return;
	let names = {}, meta = {};
	let text = read_text(NAMES_FILE);
	for (let line in split(text, '\n')) {
		line = trim(line);
		if (!length(line))
			continue;
		let f = split(line, /\s+/);
		if (length(f) < 2)
			continue;
		let mac = norm_mac(f[0]);
		if (!mac)
			continue;
		let name = decode_b64url(f[1]);
		if (length(name))
			names[uc(mac)] = name;
	}
	text = read_text(META_FILE);
	for (let line in split(text, '\n')) {
		line = trim(line);
		if (!length(line))
			continue;
		let f = split(line, /\s+/);
		if (length(f) < 3)
			continue;
		let mac = norm_mac(f[0]);
		if (!mac)
			continue;
		meta[uc(mac)] = {
			icon: f[1] == '-' ? 'auto' : lc(f[1]),
			access: f[2] == '-' ? 'auto' : lc(f[2])
		};
	}
	meta_cache = { at: t, names: names, meta: meta };
}

function read_leases(t) {
	let ip_lease = {}, mac_lease = {};
	let text = read_text(LEASES);
	for (let line in split(text, '\n')) {
		line = trim(line);
		if (!length(line))
			continue;
		let f = split(line, /\s+/);
		if (length(f) < 4)
			continue;
		let mac = norm_mac(f[1]), ip = f[2], name = f[3];
		if (!mac || !valid_ipv4(ip) || name == '*')
			continue;
		ip_lease[ip] = { mac: uc(mac), hostname: name };
		mac_lease[uc(mac)] = { ip: ip, hostname: name };
	}
	return { ips: ip_lease, macs: mac_lease };
}

function add_host(map, ip, mac, name) {
	if (!mac || !valid_ipv4(ip))
		return;
	let umac = uc(mac);
	let item = map[ip] ?? {
		ip: ip, mac: umac, hostname: name || '',
		ipaddrs: [ ip ], ip6addrs: []
	};
	item.mac = umac;
	item.hostname = item.hostname || name || '';
	map[ip] = item;
}

function read_hosts(t) {
	if (host_cache.at && t - host_cache.at < 15)
		return host_cache.map;
	let map = {};
	let leases = read_leases(t);
	for (let ip in leases.ips) {
		let r = leases.ips[ip];
		map[ip] = {
			ip: ip, mac: r.mac, hostname: r.hostname || '',
			ipaddrs: [ ip ], ip6addrs: []
		};
	}
	// ARP cache gives currently active L2 neighbours without another rpcd call.
	let arp = read_text('/proc/net/arp');
	for (let line in split(arp, '\n')) {
		line = trim(line);
		if (!length(line) || index(line, 'IP address') == 0)
			continue;
		let f = split(line, /\s+/);
		if (length(f) < 4 || f[3] == '0x0')
			continue;
		let mac = norm_mac(f[3]);
		if (!mac || mac == '00:00:00:00:00:00')
			continue;
		let lease = leases.ips[f[0]] ?? null;
		add_host(map, f[0], mac, lease ? lease.hostname : '');
	}
	// Static DHCP leases / hosts also act as host hints when ARP expired.
	try {
		let cfg = cursor();
		cfg.load('dhcp');
		cfg.foreach('dhcp', 'host', function(s) {
			let ip = trim(cfg.get('dhcp', s, 'ip') || '');
			let name = trim(cfg.get('dhcp', s, 'name') || '');
			let macs = trim(cfg.get('dhcp', s, 'mac') || '');
			for (let m in split(macs, /\s+/)) {
				let mac = norm_mac(m);
				if (mac)
					add_host(map, ip, mac, name);
			}
		});
	} catch (e) {}
	host_cache = { at: t, map: map };
	return map;
}

function is_lan_ip(ip, info) {
	if (!length(ip) || !info || !info.lan || !info.lan.ip)
		return false;
	if (exists(ip_local_cache, ip))
		return ip_local_cache[ip];
	let v = ip_in_net(ip, info.lan.ip, info.lan.prefix);
	ip_local_cache[ip] = v;
	return v;
}

function read_lan(t) {
	if (lan_cache.at && t - lan_cache.at < 30)
		return lan_cache.info;
	let dump = call_bus('network.interface', 'dump') ?? {};
	let ifs = type(dump.interface) == 'array' ? dump.interface : [];
	let router_ips = {}, lan = { ip: '', prefix: 24, iface: 'lan', dev: 'br-lan', mac: '' };
	let fallback = null;
	for (let it in ifs) {
		if (type(it) != 'object')
			continue;
		let addrs = type(it['ipv4-address']) == 'array' ? it['ipv4-address'] : [];
		for (let a in addrs) {
			if (type(a) != 'object' || type(a.address) != 'string')
				continue;
			router_ips[a.address] = true;
			let info = { ip: a.address, prefix: +a.mask || 24, iface: it.interface || '', dev: it.l3_device || it.device || '' };
			if (it.interface == 'lan')
				lan = info;
			else if (!fallback && (it.proto == 'static' || match(a.address, /^192\.168\.|^10\.|^172\.(1[6-9]|2[0-9]|3[01])\./)))
				fallback = info;
		}
	}
	if (!lan.ip && fallback)
		lan = fallback;
	try {
		lan.mac = uc(trim(fs.readfile('/sys/class/net/' + lan.dev + '/address') ?? ''));
	} catch (e) {}
	let info = { lan: lan, router_ips: router_ips };
	ip_local_cache = {};
	lan_cache = { at: t, info: info };
	return info;
}

// Fast path for the common TCP/UDP conntrack line layout. Offloaded flows omit
// the timeout/state columns, so locate the first tuple instead of assuming
// fixed indexes. This keeps parsing O(1) per token and avoids the generic
// key=value scan for every line (the main cost on large conntrack tables).
const RE_CT_FULL = /^(ipv4|ipv6)\s+[0-9]+\s+(tcp|udp)\s+[0-9]+\s+([0-9]+)\s+([A-Z_]+)?\s*src=([^\s]+)\s+dst=([^\s]+)\s+sport=([0-9]+)\s+dport=([0-9]+)\s+packets=([0-9]+)\s+bytes=([0-9]+)\s+src=([^\s]+)\s+dst=([^\s]+)\s+sport=([0-9]+)\s+dport=([0-9]+)\s+packets=([0-9]+)\s+bytes=([0-9]+)/;
const RE_CT_OFFLOAD = /^(ipv4|ipv6)\s+[0-9]+\s+(tcp|udp)\s+[0-9]+\s+src=([^\s]+)\s+dst=([^\s]+)\s+sport=([0-9]+)\s+dport=([0-9]+)\s+packets=([0-9]+)\s+bytes=([0-9]+)\s+src=([^\s]+)\s+dst=([^\s]+)\s+sport=([0-9]+)\s+dport=([0-9]+)\s+packets=([0-9]+)\s+bytes=([0-9]+)/;

function parse_line_generic(line, lan_info) {
	line = trim(line);
	if (!length(line))
		return null;
	let f = split(line, /\s+/);
	if (length(f) < 7)
		return null;
	let proto = lc(f[2]);
	let start = 4;
	while (start < length(f) && substr(f[start], 0, 4) != 'src=')
		start++;
	if (start >= length(f) - 1)
		return null;
	let timeout = 0;
	let raw_state = '';
	if (start > 4)
		timeout = +f[4] || 0;
	if (start > 5 && index(f[5], '=') < 0 && substr(f[5], 0, 1) != '[')
		raw_state = uc(f[5]);
	let assured = index(line, '[ASSURED]') >= 0;
	let unreplied = index(line, '[UNREPLIED]') >= 0;
	let t0 = null, t1 = null;
	if (start + 5 < length(f) && substr(f[start + 2], 0, 6) == 'sport='
	    && substr(f[start], 0, 4) == 'src=' && substr(f[start + 1], 0, 4) == 'dst=') {
		t0 = {
			src: substr(f[start], 4), dst: substr(f[start + 1], 4),
			sport: +substr(f[start + 2], 6), dport: +substr(f[start + 3], 6),
			packets: +substr(f[start + 4], 8), bytes: +substr(f[start + 5], 6)
		};
		if (start + 11 < length(f) && substr(f[start + 6], 0, 4) == 'src='
		    && substr(f[start + 7], 0, 4) == 'dst=' && substr(f[start + 8], 0, 6) == 'sport=') {
			t1 = {
				src: substr(f[start + 6], 4), dst: substr(f[start + 7], 4),
				sport: +substr(f[start + 8], 6), dport: +substr(f[start + 9], 6),
				packets: +substr(f[start + 10], 8), bytes: +substr(f[start + 11], 6)
			};
		}
	} else {
		// ICMP/ICMPv6 and unusual protocols: fall back to key=value parsing.
		let cur = null;
		for (let i = start; i < length(f); i++) {
			let tok = f[i];
			if (substr(tok, 0, 1) == '[')
				continue;
			let eq = index(tok, '=');
			if (eq < 1)
				continue;
			let k = substr(tok, 0, eq), v = substr(tok, eq + 1);
			if (k == 'src') {
				if (cur && cur.src) {
					cur = null;
				}
				if (!cur) {
					cur = { src: v, dst: '', sport: null, dport: null, packets: 0, bytes: 0 };
					if (!t0) t0 = cur;
					else if (!t1) t1 = cur;
				} else {
					cur.src = v;
				}
			} else if (cur && k == 'dst') cur.dst = v;
			else if (cur && (k == 'sport' || k == 'dport' || k == 'packets' || k == 'bytes'))
				cur[k] = +v;
		}
	}
	if (!t0 || !t0.src || !length(t0.dst ?? ''))
		return null;
	let grp = 'other';
	if (proto == 'tcp') {
		if (raw_state == 'ESTABLISHED') grp = 'established';
		else if (raw_state == 'TIME_WAIT' || raw_state == 'CLOSE_WAIT' || raw_state == 'FIN_WAIT' || raw_state == 'LAST_ACK' || raw_state == 'CLOSE') grp = 'closing';
	} else if (proto == 'udp') {
		grp = assured ? 'established' : 'other';
	}
	return {
		proto: proto, raw_state: raw_state, state: raw_state || 'ACTIVE', state_group: grp,
		assured: assured, timeout: timeout,
		src: t0.src, sport: t0.sport ?? null, dst: t0.dst, dport: t0.dport ?? null,
		r_src: t1 ? t1.src : null, r_sport: t1 ? (t1.sport ?? null) : null,
		r_dst: t1 ? t1.dst : null, r_dport: t1 ? (t1.dport ?? null) : null,
		tx_bytes: t0.bytes ?? 0, rx_bytes: t1 ? (t1.bytes ?? 0) : 0,
		tx_packets: t0.packets ?? 0, rx_packets: t1 ? (t1.packets ?? 0) : 0
	};
}

function parse_line(line, lan_info) {
	line = trim(line);
	if (!length(line))
		return null;
	let m = match(line, RE_CT_FULL);
	let proto = '', timeout = 0, raw_state = '';
	let s1 = '', d1 = '', sp1 = null, dp1 = null, pk1 = 0, by1 = 0;
	let s2 = '', d2 = '', sp2 = null, dp2 = null, pk2 = 0, by2 = 0;
	if (m) {
		proto = m[2];
		timeout = +m[3] || 0;
		raw_state = m[4] ? uc(m[4]) : '';
		s1 = m[5]; d1 = m[6]; sp1 = +m[7]; dp1 = +m[8]; pk1 = +m[9]; by1 = +m[10];
		s2 = m[11]; d2 = m[12]; sp2 = +m[13]; dp2 = +m[14]; pk2 = +m[15]; by2 = +m[16];
	} else {
		m = match(line, RE_CT_OFFLOAD);
		if (!m)
			return parse_line_generic(line, lan_info);
		proto = m[2];
		s1 = m[3]; d1 = m[4]; sp1 = +m[5]; dp1 = +m[6]; pk1 = +m[7]; by1 = +m[8];
		s2 = m[9]; d2 = m[10]; sp2 = +m[11]; dp2 = +m[12]; pk2 = +m[13]; by2 = +m[14];
	}
	let assured = index(line, '[ASSURED]') >= 0;
	let unreplied = index(line, '[UNREPLIED]') >= 0;
	let grp = 'other';
	if (proto == 'tcp') {
		if (raw_state == 'ESTABLISHED') grp = 'established';
		else if (raw_state == 'TIME_WAIT' || raw_state == 'CLOSE_WAIT' || raw_state == 'FIN_WAIT' || raw_state == 'LAST_ACK' || raw_state == 'CLOSE') grp = 'closing';
	} else if (proto == 'udp') {
		grp = assured ? 'established' : 'other';
	}
	return {
		proto: proto, raw_state: raw_state, state: raw_state || 'ACTIVE', state_group: grp,
		assured: assured, timeout: timeout,
		src: s1, sport: sp1, dst: d1, dport: dp1,
		r_src: s2 || null, r_sport: s2 ? sp2 : null,
		r_dst: s2 ? d2 : null, r_dport: s2 ? dp2 : null,
		tx_bytes: by1, rx_bytes: s2 ? by2 : 0,
		tx_packets: pk1, rx_packets: s2 ? pk2 : 0
	};
}

function device_for_ip(ip, lan_info, host_map, names, meta) {
	let router_ips = lan_info.router_ips;
	if (router_ips[ip]) {
		let mac = lan_info.lan.mac || '';
		let nm = mac ? (names[mac] || '') : '';
		let im = mac ? (meta[mac] ?? null) : null;
		return {
			key: '__router__', ip: lan_info.lan.ip || ip, mac: mac || null,
			name: nm || '路由器自身', icon: 'router',
			is_router: true, is_client: false
		};
	}
	let h = host_map[ip] ?? null;
	let mac = h && h.mac ? uc(h.mac) : '';
	if (!h && !is_lan_ip(ip, lan_info))
		return null;
	let nm = (mac && names[mac]) || (h && h.hostname) || ip;
	let im = mac ? (meta[mac] ?? null) : null;
	let icon = (im && im.icon && im.icon != 'auto') ? im.icon : null;
	return {
		key: mac || ip, ip: ip, mac: mac || null, name: nm, icon: icon,
		is_router: false, is_client: true
	};
}

const SERVICES = {
	'20': 'ftp-data', '21': 'ftp', '22': 'ssh', '23': 'telnet', '25': 'smtp', '53': 'dns',
	'67': 'dhcp', '68': 'dhcp', '80': 'http', '110': 'pop3', '123': 'ntp', '139': 'netbios',
	'143': 'imap', '161': 'snmp', '389': 'ldap', '443': 'https', '445': 'smb', '465': 'smtps',
	'587': 'submission', '636': 'ldaps', '853': 'dot', '993': 'imaps', '995': 'pop3s',
	'1080': 'socks', '1194': 'openvpn', '1900': 'ssdp', '3128': 'proxy', '3389': 'rdp',
	'3478': 'stun', '5228': 'gcm', '5353': 'mdns', '5355': 'llmnr', '7890': 'clash',
	'7891': 'clash', '8080': 'http-alt', '8443': 'https-alt', '9090': 'web', '51820': 'wireguard'
};

function device_for_ip_cached(ip, cache, lan_info, host_map, names, meta) {
	if (!exists(cache, ip)) {
		let d = device_for_ip(ip, lan_info, host_map, names, meta);
		cache[ip] = d === null ? false : d;
		return d;
	}
	let d = cache[ip];
	return d === false ? null : d;
}

function guess_service(proto, port) {
	if (port == null)
		return null;
	if (proto == 'icmp' || proto == 'icmpv6')
		return proto;
	return SERVICES[+port] ?? null;
}

function max_int(a, b) {
	return a > b ? a : b;
}

function build_snapshot(t) {
	let text = read_text(CTRACK);
	let max = +trim(read_text(CTRACK_MAX)) || 0;
	let lan_info = read_lan(t);
	let host_map = read_hosts(t);
	read_names_meta(t);
	let names = meta_cache.names, meta = meta_cache.meta;

	let rows = [], summary = {
		total: 0, max: max, tcp: 0, tcp_established: 0, tcp_closing: 0,
		udp: 0, udp_assured: 0, other: 0, client_count: 0, remote_count: 0
	};
	let device_aggs = {}, clients = {}, remotes = {};
	let lines = split(text, '\n');
	let count = 0;
	let new_flows = {};
	let dev_ip_cache = {};
	let dt = prev.at ? (t - prev.at) : 0;
	let have_prev = prev.at > 0 && dt > 0 && dt < 120;
	let rate_ready = have_prev;

	for (let line in lines) {
		if (count >= 8192)
			break;
		let r = parse_line(line, lan_info);
		if (!r)
			continue;
		count++;
		summary.total++;
		if (r.proto == 'tcp') {
			summary.tcp++;
			if (r.state_group == 'established') summary.tcp_established++;
			else if (r.state_group == 'closing') summary.tcp_closing++;
		} else if (r.proto == 'udp') {
			summary.udp++;
			if (r.assured) summary.udp_assured++;
		} else {
			summary.other++;
		}

		let dev = device_for_ip_cached(r.src, dev_ip_cache, lan_info, host_map, names, meta);
		let direction = 'out', client = dev;
		if (!client) {
			let d2 = device_for_ip_cached(r.dst, dev_ip_cache, lan_info, host_map, names, meta);
			if (d2) {
				client = d2;
				direction = 'in';
			}
		} else if (!dev.is_client && dev.is_router) {
			let d2 = device_for_ip_cached(r.dst, dev_ip_cache, lan_info, host_map, names, meta);
			if (d2 && d2.is_client) {
				client = d2;
				direction = 'in';
			}
		}
		if (!client)
			client = {
				key: r.src, ip: r.src, mac: null, name: r.src,
				icon: null, is_router: false, is_client: false
			};

		let tx_bytes = r.tx_bytes, rx_bytes = r.rx_bytes;
		let tx_packets = r.tx_packets, rx_packets = r.rx_packets;
		if (direction == 'in') {
			let tb = tx_bytes; tx_bytes = rx_bytes; rx_bytes = tb;
			let tp = tx_packets; tx_packets = rx_packets; rx_packets = tp;
		}
		let key = r.proto + '|' + r.src + '|' + (r.sport ?? '') + '|' + r.dst + '|' + (r.dport ?? '') + '|' + direction;
		let tx_bps = 0, rx_bps = 0;
		if (have_prev) {
			let old = prev.flows[key];
			if (old) {
				tx_bps = max_int(0, int((tx_bytes - old.tx) / dt));
				rx_bps = max_int(0, int((rx_bytes - old.rx) / dt));
			}
		}
		new_flows[key] = { tx: tx_bytes, rx: rx_bytes };
		r._tx_bps = tx_bps;
		r._rx_bps = rx_bps;
		r.device = client;
		r.direction = direction;
		r.bytes = tx_bytes + rx_bytes;
		r.packets = tx_packets + rx_packets;
		r.tx_bytes = tx_bytes;
		r.rx_bytes = rx_bytes;
		let remote_ip = direction == 'in' ? r.src : r.dst;
		let remote_port = direction == 'in' ? r.sport : r.dport;
		if (remote_ip != client.ip && !lan_info.router_ips[remote_ip] && !is_lan_ip(remote_ip, lan_info))
			remotes[remote_ip] = true;
		r.remote_ip = remote_ip;
		r.remote_port = remote_port;
		r.service = guess_service(r.proto, remote_port);

		let agg = device_aggs[client.key];
		if (!agg) {
			agg = {
				key: client.key, ip: client.ip, mac: client.mac, name: client.name,
				icon: client.icon, is_router: client.is_router, is_client: client.is_client,
				count: 0, tcp: 0, udp: 0
			};
			device_aggs[client.key] = agg;
		}
		agg.count++;
		if (r.proto == 'tcp') agg.tcp++;
		else if (r.proto == 'udp') agg.udp++;
		if (client.is_client)
			clients[client.key] = true;
		push(rows, r);
	}
	summary.client_count = length(keys(clients));
	summary.remote_count = length(keys(remotes));

	let devs = [];
	for (let k in keys(device_aggs))
		push(devs, device_aggs[k]);
	devs = sort(devs, function(a, b) {
		if (b.count != a.count) return b.count - a.count;
		return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
	});
	return {
		time: int(t), summary: summary, rows: rows, devices: devs,
		lan: lan_info.lan, router_ips: lan_info.router_ips,
		rate_ready: rate_ready, flows: new_flows
	};
}


function get_snapshot() {
	let t = now();
	if (snap.at && t - snap.at < 2 && snap.data)
		return { t: snap.at, data: snap.data };
	let data = build_snapshot(t);
	snap = { at: t, data: data };
	prev = { at: t, flows: data.flows ?? {} };
	return { t: t, data: data };
}

function entry_matches(r, args) {
	let dev = r.device;
	if (args.proto && lc(args.proto) != 'all' && r.proto != lc(args.proto))
		return false;
	if (args.state && lc(args.state) != 'all') {
		let st = lc(args.state);
		if (st == 'established' || st == 'closing' || st == 'other') {
			if (r.state_group != st) return false;
		} else if (lc(r.state) != st) {
			return false;
		}
	}
	let ip = type(args.ip) == 'string' ? trim(args.ip) : '';
	if (length(ip)) {
		if (ip == '__router__') {
			if (!dev.is_router) return false;
		} else if (r.src != ip && r.dst != ip && dev.ip != ip && (dev.mac ?? '') != lc(ip))
			return false;
	}
	let q = type(args.q) == 'string' ? lc(trim(args.q)) : '';
	if (length(q)) {
		let hay = lc(sprintf('%s %s %s:%s %s:%s %s %s %s %s %s',
			dev.name ?? '', dev.mac ?? '', r.src, r.sport ?? '', r.dst, r.dport ?? '',
			r.proto, r.state, r.service ?? '', dev.ip ?? '', r.remote_ip ?? ''));
		if (index(hay, q) < 0)
			return false;
	}
	return true;
}

function entry_json(r) {
	let dev = r.device;
	return {
		proto: r.proto, state: r.state, state_group: r.state_group,
		src_ip: r.src, src_port: r.sport, dst_ip: r.dst, dst_port: r.dport,
		service: r.service, device_name: dev.name ?? '', device_mac: dev.mac ?? null,
		device_icon: dev.icon ?? null, is_router: !!dev.is_router,
		timeout: r.timeout, bytes: r.bytes, packets: r.packets,
		_tx_bps: r._tx_bps, _rx_bps: r._rx_bps, _direction: r.direction, _dev: dev
	};
}

// Native array sort without a comparator is dramatically cheaper than calling
// back into ucode for every comparison. Encode the ordering keys as a
// fixed-width string and reverse the ascending result.
function sort_weight_desc(list, weight) {
	let n = length(list);
	if (n < 2)
		return list;
	let keys = [], map = {};
	for (let i = 0; i < n; i++) {
		let it = list[i];
		let w = weight == 'bytes' ? (it.bytes || 0)
			: (weight == 'count' ? (it.count || 0) : (it.bps || 0));
		let k = sprintf('%015d%08d%05d', w, it.count || 0, i);
		keys[i] = k;
		map[k] = it;
	}
	keys = sort(keys);
	let out = [];
	for (let i = n - 1; i >= 0; i--)
		push(out, map[keys[i]]);
	return out;
}

function top_rows(rows, limit) {
	let n = length(rows);
	if (!n)
		return [];
	let keys = [], map = {};
	for (let i = 0; i < n; i++) {
		let r = rows[i];
		let rank = r.state_group == 'established' ? 2 : (r.state_group == 'closing' ? 0 : 1);
		let k = sprintf('%d%015d%09d%05d', rank, r.bytes || 0, r.timeout || 0, i);
		keys[i] = k;
		map[k] = r;
	}
	keys = sort(keys);
	let out = [];
	let stop = limit < n ? limit : n;
	for (let i = n - 1; i >= n - stop; i--)
		push(out, map[keys[i]]);
	return out;
}

function build_graph(rows, args, data) {
	let group_by = type(args.group_by) == 'string' ? lc(trim(args.group_by)) : 'ip';
	if (group_by != 'ip' && group_by != 'ip_port' && group_by != 'subnet')
		group_by = 'ip';
	let scope = type(args.scope) == 'string' ? lc(trim(args.scope)) : 'external';
	if (scope != 'all')
		scope = 'external';
	let weight = type(args.weight) == 'string' ? lc(trim(args.weight)) : 'rate';
	if (weight != 'bytes' && weight != 'count')
		weight = 'rate';

	let left = {}, right = {}, edges = {};
	let lan = data.lan;
	let is_router = data.router_ips;
	let total_devices = 0, total_targets = 0, total_edges = 0;

	for (let r in rows) {
		let dev = r.device;
		if (!dev || (!dev.is_client && !dev.is_router))
			continue;
		let target_ip = r.remote_ip || '';
		if (!target_ip)
			continue;
		let target_local = is_router[target_ip] || is_lan_ip(target_ip, data);
		if (scope == 'external' && (target_local || target_ip == dev.ip))
			continue;
		let rkey, rlabel, rsublabel, rfilter, rscope;
		if (group_by == 'ip_port') {
			let port = r.remote_port ?? '';
			rkey = target_ip + ':' + port;
			rlabel = target_ip + (r.service ? ' · ' + r.service : '');
			rsublabel = r.service ?? '';
			rfilter = target_ip + (port !== '' ? ':' + port : '');
		} else if (group_by == 'subnet') {
			if (index(target_ip, ':') >= 0) {
				let p = split(target_ip, ':');
				rkey = p[0] + ':' + p[1] + '::/64';
			} else {
				let p = split(target_ip, '.');
				rkey = sprintf('%s.%s.%s.0/24', p[0], p[1], p[2]);
			}
			rlabel = rkey;
			rsublabel = '';
			rfilter = rkey;
		} else {
			rkey = target_ip;
			rlabel = target_ip;
			rsublabel = r.service ?? '';
			rfilter = target_ip;
		}
		rscope = target_local ? 'lan' : 'wan';

		let lk = dev.key || dev.ip;
		let ln = left[lk];
		if (!ln) {
			ln = {
				id: lk, name: dev.name ?? (dev.ip || lk), ip: dev.ip || '',
				mac: dev.mac ?? null, icon: dev.icon ?? null, is_router: !!dev.is_router,
				count: 0, tcp: 0, udp: 0, other: 0, bytes: 0, rx_bps: 0, tx_bps: 0, bps: 0,
				targets: {}, services: {}
			};
			left[lk] = ln;
		}
		ln.count++;
		if (r.proto == 'tcp') ln.tcp++;
		else if (r.proto == 'udp') ln.udp++;
		else ln.other++;
		ln.bytes += r.bytes;
		ln.rx_bps += r._rx_bps || 0;
		ln.tx_bps += r._tx_bps || 0;
		ln.targets[rkey] = true;
		if (r.service) ln.services[r.service] = true;

		let rn = right[rkey];
		if (!rn) {
			rn = {
				id: 't:' + rkey, label: rlabel, sublabel: rsublabel, ip: target_ip,
				scope: rscope, filter_q: rfilter, count: 0, tcp: 0, udp: 0, other: 0,
				bytes: 0, rx_bps: 0, tx_bps: 0, devices: {}, services: {},
				offload: false, inbound: false
			};
			right[rkey] = rn;
		}
		rn.count++;
		if (r.proto == 'tcp') rn.tcp++;
		else if (r.proto == 'udp') rn.udp++;
		else rn.other++;
		rn.bytes += r.bytes;
		rn.rx_bps += r._rx_bps || 0;
		rn.tx_bps += r._tx_bps || 0;
		rn.devices[lk] = true;
		rn.inbound = r.direction == 'in' ? true : rn.inbound;
		if (r.service) rn.services[r.service] = true;

		let ek = lk + '|' + rkey;
		let ed = edges[ek];
		if (!ed) {
			ed = {
				id: 'e:' + ek, source: lk, target: 't:' + rkey, target_filter_q: rfilter,
				count: 0, tcp: 0, udp: 0, other: 0, offload: false, inbound: false,
				bytes: 0, rx_bytes: 0, tx_bytes: 0, rx_bps: 0, tx_bps: 0, services: {},
				closing: 0
			};
			edges[ek] = ed;
		}
		ed.count++;
		if (r.proto == 'tcp') ed.tcp++;
		else if (r.proto == 'udp') ed.udp++;
		else ed.other++;
		ed.bytes += r.bytes;
		ed.rx_bytes += r.rx_bytes;
		ed.tx_bytes += r.tx_bytes;
		ed.rx_bps += r._rx_bps || 0;
		ed.tx_bps += r._tx_bps || 0;
		ed.inbound = r.direction == 'in' ? true : ed.inbound;
		if (r.state_group == 'closing') ed.closing++;
		if (r.service) ed.services[r.service] = true;
	}

	let left_list = [];
	for (let k in keys(left)) {
		let n = left[k];
		n.targets = length(keys(n.targets));
		n.bps = n.rx_bps + n.tx_bps;
		delete n.services;
		push(left_list, n);
	}
	let right_list = [];
	for (let k in keys(right)) {
		let n = right[k];
		n.devices = length(keys(n.devices));
		let svcs = [];
		for (let s in keys(n.services))
			if (length(s)) push(svcs, s);
		n.services = svcs;
		n.bps = n.rx_bps + n.tx_bps;
		push(right_list, n);
	}
	let edge_list = [];
	for (let k in keys(edges)) {
		let e = edges[k];
		let svcs = [];
		for (let s in keys(e.services))
			if (length(s)) push(svcs, s);
		e.services = svcs;
		e.bps = e.rx_bps + e.tx_bps;
		e.status = e.bps > 0 ? (e.rx_bps >= e.tx_bps ? 'downloading' : 'uploading')
			: (e.closing && e.closing == e.count ? 'closing' : 'established');
		delete e.closing;
		push(edge_list, e);
	}

	left_list = sort_weight_desc(left_list, weight);
	right_list = sort_weight_desc(right_list, weight);
	edge_list = sort_weight_desc(edge_list, weight);
	total_devices = length(left_list);
	total_targets = length(right_list);
	total_edges = length(edge_list);
	// Bound graph payload and drawing cost; the list view remains complete.
	if (length(left_list) > 64) left_list = slice(left_list, 0, 64);
	if (length(right_list) > 96) right_list = slice(right_list, 0, 96);
	if (length(edge_list) > 160) edge_list = slice(edge_list, 0, 160);
	let keepL = {}, keepR = {};
	for (let n in left_list) keepL[n.id] = true;
	for (let n in right_list) keepR[n.id] = true;
	let keptEdges = [];
	for (let e in edge_list)
		if (keepL[e.source] && keepR[e.target])
			push(keptEdges, e);
	edge_list = keptEdges;

	let has_bytes = false, has_rate = false;
	for (let r in rows) {
		if (r.bytes > 0) has_bytes = true;
		if ((r._rx_bps || 0) + (r._tx_bps || 0) > 0) has_rate = true;
	}
	return {
		nodes: { left: left_list, right: right_list },
		edges: edge_list,
		meta: {
			group_by: group_by, effective_scope: scope, weight: weight,
			has_bytes: has_bytes, rate_ready: !!data.rate_ready, has_rate: has_rate,
			has_offload: false, total_devices: total_devices,
			total_targets: total_targets, total_edges: total_edges,
			hidden_devices: total_devices - length(left_list),
			hidden_targets: total_targets - length(right_list),
			from_local_fallback: false
		}
	};
}

function query(args) {
	args = type(args) == 'object' ? args : {};
	let got = get_snapshot();
	let data = got.data;
	let matched = 0, filtered = [];
	for (let r in data.rows) {
		if (entry_matches(r, args))
			push(filtered, r);
	}
	matched = length(filtered);
	let limit = args.limit != null ? +args.limit : 200;
	if (!(limit > 0)) limit = 200;
	if (limit > 500) limit = 500;
	let entries = [];
	for (let r in top_rows(filtered, limit)) {
		let e = entry_json(r);
		delete e._tx_bps; delete e._rx_bps; delete e._direction; delete e._dev;
		push(entries, e);
	}
	let out = {
		time: data.time,
		summary: data.summary,
		devices: data.devices,
		devices_total: length(data.devices),
		matched: matched,
		limit: limit,
		entries: entries
	};
	let view = type(args.view) == 'string' ? lc(trim(args.view)) : 'list';
	if (view == 'graph' || view == 'both')
		out.graph = build_graph(filtered, args, data);
	return out;
}

export { query };