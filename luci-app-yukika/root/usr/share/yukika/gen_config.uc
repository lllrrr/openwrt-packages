#!/usr/bin/ucode
'use strict';

import * as uci from 'uci';
import * as fs from 'fs';

const RULES_DIR = '/usr/share/yukika/rules';

const PRIVATE_EXCLUDE_CIDRS = [
	'10.0.0.0/8',
	'100.64.0.0/10',
	'127.0.0.0/8',
	'169.254.0.0/16',
	'172.16.0.0/12',
	'192.168.0.0/16',
	'224.0.0.0/4',
	'240.0.0.0/4',
	'fc00::/7',
	'fe80::/10'
];

function split_list(raw) {
	if (!raw)
		return [];
	let out = [];
	let items = (type(raw) == 'array') ? raw : split(raw, /[ \t\r\n,]+/);
	for (let item in items) {
		let s = trim(item);
		if (length(s) > 0 && substr(s, 0, 1) != '#')
			push(out, s);
	}
	return out;
}

function clean_domain_list(raw) {
	let out = [];
	let seen = {};
	for (let item in split_list(raw)) {
		let d = replace(item, /^[a-zA-Z]+:\/\//, '');
		let slash = index(d, '/');
		if (slash >= 0)
			d = substr(d, 0, slash);
		d = trim(d);
		if (length(d) > 0 && !seen[d]) {
			seen[d] = true;
			push(out, d);
		}
	}
	return out;
}

function is_ip(val) {
	return match(val, /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) != null ||
	       index(val, ':') >= 0;
}

function normalize_cidr(ip) {
	if (index(ip, '/') >= 0)
		return ip;
	if (index(ip, ':') >= 0)
		return ip + '/128';
	return ip + '/32';
}

function parse_host_port(str, default_port) {
	let s = trim(str || '');
	if (length(s) == 0)
		return { host: '223.5.5.5', port: default_port };
	s = replace(s, /^[a-zA-Z]+:\/\//, '');
	let m = match(s, /^\[([^\]]+)\]:([0-9]+)$/);
	if (m)
		return { host: m[1], port: int(m[2]) };
	let parts = split(s, ':');
	if (length(parts) == 2 && match(parts[1], /^[0-9]+$/))
		return { host: parts[0], port: int(parts[1]) };
	return { host: s, port: default_port };
}

function file_ok(path) {
	let st = fs.stat(path);
	return st != null && st.size > 0;
}

function extract_ws_ed(path, fallback_ed) {
	let ed = fallback_ed || 0;
	let qidx = index(path, '?');
	if (qidx < 0)
		return { path: path, ed: ed };
	let base = substr(path, 0, qidx) || '/';
	let qs = substr(path, qidx + 1);
	let kept = [];
	for (let part in split(qs, '&')) {
		let m = match(part, /^ed=([0-9]+)$/);
		if (m) {
			if (ed <= 0)
				ed = int(m[1]);
		} else if (length(part) > 0) {
			push(kept, part);
		}
	}
	let clean = (length(kept) > 0) ? (base + '?' + join('&', kept)) : base;
	return { path: clean, ed: ed };
}

function build_transport(node) {
	let net = lc(trim(node.network || 'tcp'));
	if (net == 'ws') {
		let raw_path = trim(node.ws_path || '/');
		if (length(raw_path) == 0)
			raw_path = '/';
		let parsed_ws = extract_ws_ed(raw_path, int(node.ws_ed || '0'));
		let path = parsed_ws.path;
		let ed = parsed_ws.ed;
		let tr = {
			type: 'ws',
			path: path
		};
		let ws_host = trim(node.ws_host || node.sni || '');
		if (length(ws_host) > 0)
			tr.headers = { Host: ws_host };
		if (ed > 0) {
			tr.max_early_data = ed;
			tr.early_data_header_name = 'Sec-WebSocket-Protocol';
		}
		return tr;
	}
	if (net == 'grpc') {
		return {
			type: 'grpc',
			service_name: trim(node.grpc_service || '')
		};
	}
	if (net == 'httpupgrade') {
		let tr = {
			type: 'httpupgrade',
			path: trim(node.ws_path || '/')
		};
		let host = trim(node.ws_host || node.sni || '');
		if (length(host) > 0)
			tr.host = host;
		return tr;
	}
	return null;
}

function build_proxy_outbound(node, ob_tag) {
	let tag = ob_tag || 'proxy';
	let proto = lc(trim(node.protocol || 'hysteria2'));
	let server = trim(node.server || '');
	let port = int(node.port || '443');
	let sni = trim(node.sni || '') || trim(node.ws_host || '') || server;
	let insecure = (node.insecure == '1');
	let fp = trim(node.fingerprint || '');

	if (length(server) == 0 || port <= 0) {
		warn('Yukika: node (' + tag + ') server or port is empty\n');
		return null;
	}

	if (proto == 'hysteria2' || proto == 'hy2') {
		let password = node.password || '';
		if (length(password) == 0) {
			warn('Yukika: Hysteria2 (' + tag + ') password is empty\n');
			return null;
		}
		let ob = {
			type: 'hysteria2',
			tag: tag,
			server: server,
			server_port: port,
			password: password,
			tls: {
				enabled: true,
				server_name: sni,
				insecure: insecure
			}
		};
		let up_mbps = int(node.up_mbps || '0');
		let down_mbps = int(node.down_mbps || '0');
		let obfs_pwd = node.obfs_password || '';
		if (up_mbps > 0)
			ob.up_mbps = up_mbps;
		if (down_mbps > 0)
			ob.down_mbps = down_mbps;
		if (length(obfs_pwd) > 0) {
			ob.obfs = {
				type: 'salamander',
				password: obfs_pwd
			};
		}
		return ob;
	}

	if (proto == 'vless') {
		let uuid = trim(node.uuid || '');
		if (length(uuid) == 0) {
			warn('Yukika: VLESS (' + tag + ') UUID is empty\n');
			return null;
		}
		let ob = {
			type: 'vless',
			tag: tag,
			server: server,
			server_port: port,
			uuid: uuid
		};
		let flow = trim(node.flow || '');
		if (length(flow) > 0)
			ob.flow = flow;

		let sec = lc(trim(node.security || 'tls'));
		if (sec == 'tls') {
			let tls_obj = {
				enabled: true,
				server_name: sni,
				insecure: insecure
			};
			if (length(fp) > 0) {
				tls_obj.utls = {
					enabled: true,
					fingerprint: fp
				};
			}
			ob.tls = tls_obj;
		} else if (sec == 'reality') {
			let pbk = trim(node.pbk || '');
			if (length(pbk) == 0) {
				warn('Yukika: VLESS Reality (' + tag + ') public key (pbk) is empty\n');
				return null;
			}
			ob.tls = {
				enabled: true,
				server_name: sni,
				utls: {
					enabled: true,
					fingerprint: (length(fp) > 0) ? fp : 'chrome'
				},
				reality: {
					enabled: true,
					public_key: pbk,
					short_id: trim(node.sid || '')
				}
			};
		}

		let tr = build_transport(node);
		if (tr != null)
			ob.transport = tr;

		return ob;
	}

	if (proto == 'trojan') {
		let password = node.password || '';
		if (length(password) == 0) {
			warn('Yukika: Trojan (' + tag + ') password is empty\n');
			return null;
		}
		let tls_obj = {
			enabled: true,
			server_name: sni,
			insecure: insecure
		};
		if (length(fp) > 0) {
			tls_obj.utls = {
				enabled: true,
				fingerprint: fp
			};
		}
		let ob = {
			type: 'trojan',
			tag: tag,
			server: server,
			server_port: port,
			password: password,
			tls: tls_obj
		};
		let tr = build_transport(node);
		if (tr != null)
			ob.transport = tr;
		return ob;
	}

	warn('Yukika: unsupported protocol (' + tag + '): ' + proto + '\n');
	return null;
}

let out_path = ARGV[0] || '/var/etc/yukika/config.json';

let cursor = uci.cursor();
let main = cursor.get_all('yukika', 'main') || {};
let rules_cfg = cursor.get_all('yukika', 'rules') || {};

// Index all configured nodes for active_node & on-demand shunt_rule resolution
let nodes_by_id = {};
let nodes_by_remarks = {};
let first_node = null;
cursor.foreach('yukika', 'node', (s) => {
	let sid = s['.name'];
	nodes_by_id[sid] = s;
	let rk = trim(s.remarks || '');
	if (length(rk) > 0 && !nodes_by_remarks[rk])
		nodes_by_remarks[rk] = sid;
	if (!first_node)
		first_node = s;
});

// Resolve active node (or fallback to first configured node)
let active_id = trim(main.active_node || '');
let active_node = (length(active_id) > 0 && nodes_by_id[active_id]) ? nodes_by_id[active_id] : first_node;
if (!active_node) {
	warn('Yukika: no proxy node configured\n');
	exit(1);
}

let proxy_outbound = build_proxy_outbound(active_node, 'proxy');
if (!proxy_outbound)
	exit(1);

// Resolve enabled custom shunt rules (on-demand: ONLY referenced nodes are added as outbounds)
let extra_outbounds = [];
let extra_outbounds_map = {};
let shunt_rules_resolved = [];

cursor.foreach('yukika', 'shunt_rule', (sr) => {
	if (sr.enabled == '0')
		return;
	let domains = clean_domain_list(sr.domains);
	let ips = split_list(sr.ips);
	if (length(domains) == 0 && length(ips) == 0)
		return;

	let rule_name = trim(sr.name || sr['.name']);
	let raw_target = trim(sr.node || '_proxy');
	let node_remarks = trim(sr.node_remarks || '');

	let action = 'route';
	let outbound = 'proxy';
	let dns_server = 'dns_remote';

	if (raw_target == '_direct') {
		outbound = 'direct';
		dns_server = 'dns_local';
	} else if (raw_target == '_reject') {
		action = 'reject';
		outbound = null;
		dns_server = null;
	} else if (raw_target == '_proxy' || length(raw_target) == 0) {
		outbound = 'proxy';
		dns_server = 'dns_remote';
	} else {
		let t_node = nodes_by_id[raw_target];
		if (!t_node && length(node_remarks) > 0 && nodes_by_remarks[node_remarks]) {
			t_node = nodes_by_id[nodes_by_remarks[node_remarks]];
		}
		if (!t_node) {
			warn('Yukika: shunt rule "' + rule_name + '" target node missing, falling back to main proxy\n');
			outbound = 'proxy';
		} else if (t_node['.name'] == active_node['.name']) {
			outbound = 'proxy';
		} else {
			let ob_tag = 'shunt_' + t_node['.name'];
			if (!extra_outbounds_map[ob_tag]) {
				let ob = build_proxy_outbound(t_node, ob_tag);
				if (ob != null) {
					extra_outbounds_map[ob_tag] = ob;
					push(extra_outbounds, ob);
					outbound = ob_tag;
				} else {
					warn('Yukika: shunt rule "' + rule_name + '" outbound build failed, falling back to main proxy\n');
					outbound = 'proxy';
				}
			} else {
				outbound = ob_tag;
			}
		}
		dns_server = 'dns_remote';
	}

	let cidrs = [];
	for (let ip in ips)
		push(cidrs, normalize_cidr(ip));

	push(shunt_rules_resolved, {
		name: rule_name,
		action: action,
		outbound: outbound,
		dns_server: dns_server,
		domains: domains,
		cidrs: cidrs
	});
});

let mode = main.mode || 'cn_whitelist';
let log_level = main.log_level || 'warn';
let raw_tun = trim(main.tun_name || 'yukika0');
let tun_name = match(raw_tun, /^[a-zA-Z0-9_-]{1,15}$/) ? raw_tun : 'yukika0';
let tun_mtu = int(main.tun_mtu || '1500');
if (tun_mtu < 1280 || tun_mtu > 9000)
	tun_mtu = 1500;
let tun_stack = main.tun_stack || 'system';
let auto_redirect = (main.auto_redirect != '0');
let udp_mode = main.udp_mode || 'direct';
let mixed_port = int(main.mixed_port || '1070');
let dns_port = int(main.dns_port || '5353');
let filter_aaaa = (main.filter_aaaa != '0');
let game_direct_boost = (main.game_direct_boost != '0');

let local_dns = parse_host_port(main.local_dns || '223.5.5.5', 53);
let remote_dns_type = lc(trim(main.remote_dns_type || 'tcp'));
let remote_dns_server = trim(main.remote_dns_server || '8.8.8.8');
let remote_dns_path = trim(main.remote_dns_path || '/dns-query');
if (substr(remote_dns_path, 0, 1) != '/')
	remote_dns_path = '/' + remote_dns_path;

// Safeguard: Cloudflare Workers / Pages (EdgeTunnel VLESS-WS/HTTPUpgrade) forbid outbound dial to 1.1.1.1 / 1.0.0.1
let active_proto = lc(trim(active_node.protocol || 'hysteria2'));
let active_net = lc(trim(active_node.network || 'tcp'));
if (active_proto == 'vless' && (active_net == 'ws' || active_net == 'httpupgrade')) {
	let rhost = lc(parse_host_port(remote_dns_server, 53).host);
	if (rhost == '1.1.1.1' || rhost == '1.0.0.1' || rhost == 'cloudflare-dns.com' || rhost == 'one.one.one.one') {
		warn('Yukika: EdgeTunnel/WS node cannot dial Cloudflare DNS (' + remote_dns_server + '); auto-falling back to 8.8.8.8\n');
		remote_dns_server = '8.8.8.8';
	}
}

let custom_direct_domains = clean_domain_list(rules_cfg.custom_direct_domains);
let custom_direct_ips = split_list(rules_cfg.custom_direct_ips);
let custom_proxy_domains = clean_domain_list(rules_cfg.custom_proxy_domains);

let has_geoip_cn = file_ok(RULES_DIR + '/geoip-cn.srs');
let has_geosite_cn = file_ok(RULES_DIR + '/geosite-cn.srs');
let has_geosite_gfw = file_ok(RULES_DIR + '/geosite-gfw.srs');

// Build DNS servers (sing-box 1.12 native schema)
let dns_strategy = filter_aaaa ? 'ipv4_only' : 'prefer_ipv4';

let dns_local_obj = {
	tag: 'dns_local',
	type: 'udp',
	server: local_dns.host,
	server_port: local_dns.port
};

let dns_remote_obj;
if (remote_dns_type == 'https') {
	dns_remote_obj = {
		tag: 'dns_remote',
		type: 'https',
		server: remote_dns_server,
		server_port: 443,
		path: remote_dns_path,
		detour: 'proxy'
	};
} else {
	let rhp = parse_host_port(remote_dns_server, 53);
	dns_remote_obj = {
		tag: 'dns_remote',
		type: 'tcp',
		server: rhp.host,
		server_port: rhp.port,
		detour: 'proxy'
	};
}
if (!is_ip(dns_remote_obj.server))
	dns_remote_obj.domain_resolver = 'dns_local';

// Build DNS rules (custom shunt rules > custom proxy > custom direct > geosite)
let dns_rules = [];

for (let sr in shunt_rules_resolved) {
	if (length(sr.domains) > 0 && sr.dns_server) {
		push(dns_rules, {
			domain_suffix: sr.domains,
			server: sr.dns_server,
			strategy: dns_strategy
		});
	}
}

if (length(custom_proxy_domains) > 0) {
	push(dns_rules, {
		domain_suffix: custom_proxy_domains,
		server: 'dns_remote',
		strategy: dns_strategy
	});
}

if (game_direct_boost && length(custom_direct_domains) > 0) {
	push(dns_rules, {
		domain_suffix: custom_direct_domains,
		server: 'dns_local',
		strategy: dns_strategy
	});
}

let dns_final = 'dns_remote';
if (mode == 'gfwlist') {
	if (has_geosite_gfw) {
		push(dns_rules, {
			rule_set: ['geosite-gfw'],
			server: 'dns_remote',
			strategy: dns_strategy
		});
	}
	dns_final = 'dns_local';
} else {
	if (has_geosite_cn) {
		push(dns_rules, {
			rule_set: ['geosite-cn'],
			server: 'dns_local',
			strategy: dns_strategy
		});
	}
	dns_final = 'dns_remote';
}

let tun_inbound = {
	type: 'tun',
	tag: 'tun-in',
	interface_name: tun_name,
	address: ['172.19.0.1/30'],
	mtu: tun_mtu,
	auto_route: true,
	auto_redirect: auto_redirect,
	strict_route: false,
	stack: tun_stack,
	udp_timeout: '60s'
};

// When auto_redirect is disabled (pure auto_route TUN mode), exclude private ranges explicitly
if (!auto_redirect) {
	tun_inbound.route_exclude_address = PRIVATE_EXCLUDE_CIDRS;
}

// Kernel-level zero-copy bypass for direct GeoIP subnets (0ms overhead & FullCone NAT)
if (has_geoip_cn) {
	tun_inbound.route_exclude_address_set = ['geoip-cn'];
}

// Build Route rules & rule_set (sing-box 1.12 native action schema)
// NOTE: Hijack dns-in directly, then sniff, then hijack verified port-53 DNS (both UDP & TCP)
// (prevents sing-box<->dnsmasq TCP/53 feedback loops, blocks non-DNS bad-rdata spam, and never touches non-53 binary TCP protocols)
let route_rules = [
	{ inbound: 'dns-in', action: 'hijack-dns' },
	{ action: 'sniff' },
	{ protocol: 'dns', port: 53, action: 'hijack-dns' }
];

if (mixed_port > 0) {
	push(route_rules, {
		inbound: 'mixed-in',
		outbound: 'proxy'
	});
}

push(route_rules, { ip_is_private: true, outbound: 'direct' });

// Custom per-site shunt rules (highest priority after LAN/private & mixed-in; ONLY listed domains/IPs match)
for (let sr in shunt_rules_resolved) {
	let is_proxy_target = (sr.action == 'route' && sr.outbound != 'direct');
	if (length(sr.domains) > 0) {
		if (sr.action == 'reject') {
			push(route_rules, {
				domain_suffix: sr.domains,
				action: 'reject'
			});
		} else {
			if (is_proxy_target && udp_mode == 'direct') {
				push(route_rules, {
					network: 'udp',
					port: 443,
					domain_suffix: sr.domains,
					action: 'reject'
				});
			}
			push(route_rules, {
				domain_suffix: sr.domains,
				outbound: sr.outbound
			});
		}
	}
	if (length(sr.cidrs) > 0) {
		if (sr.action == 'reject') {
			push(route_rules, {
				ip_cidr: sr.cidrs,
				action: 'reject'
			});
		} else {
			if (is_proxy_target && udp_mode == 'direct') {
				push(route_rules, {
					network: 'udp',
					port: 443,
					ip_cidr: sr.cidrs,
					action: 'reject'
				});
			}
			push(route_rules, {
				ip_cidr: sr.cidrs,
				outbound: sr.outbound
			});
		}
	}
}

if (length(custom_proxy_domains) > 0) {
	push(route_rules, {
		domain_suffix: custom_proxy_domains,
		outbound: 'proxy'
	});
}

if (game_direct_boost && length(custom_direct_domains) > 0) {
	push(route_rules, {
		domain_suffix: custom_direct_domains,
		outbound: 'direct'
	});
}

if (game_direct_boost && length(custom_direct_ips) > 0) {
	let cidrs = [];
	for (let cip in custom_direct_ips)
		push(cidrs, normalize_cidr(cip));
	push(route_rules, {
		ip_cidr: cidrs,
		outbound: 'direct'
	});
}

let rule_sets = [];
let cn_sets = [];
if (has_geosite_cn) {
	push(rule_sets, {
		tag: 'geosite-cn',
		type: 'local',
		format: 'binary',
		path: RULES_DIR + '/geosite-cn.srs'
	});
	push(cn_sets, 'geosite-cn');
}
if (has_geoip_cn) {
	push(rule_sets, {
		tag: 'geoip-cn',
		type: 'local',
		format: 'binary',
		path: RULES_DIR + '/geoip-cn.srs'
	});
	push(cn_sets, 'geoip-cn');
}

if (length(cn_sets) > 0) {
	push(route_rules, {
		rule_set: cn_sets,
		outbound: 'direct'
	});
}

// Overseas UDP policy:
// - 'direct' (matches Windows v2rayN system-proxy behavior): reject overseas QUIC UDP/443 so browsers
//   use TCP/443 over proxy immediately, and send all other non-DNS UDP (Discord Voice, STUN) direct via WAN.
// - 'proxy': tunnel all overseas UDP through the active proxy node.
if (udp_mode == 'direct') {
	push(route_rules, {
		network: 'udp',
		port: 443,
		action: 'reject'
	});
	push(route_rules, {
		network: 'udp',
		outbound: 'direct'
	});
}

let route_final = 'proxy';
if (mode == 'gfwlist') {
	if (has_geosite_gfw) {
		push(rule_sets, {
			tag: 'geosite-gfw',
			type: 'local',
			format: 'binary',
			path: RULES_DIR + '/geosite-gfw.srs'
		});
		push(route_rules, {
			rule_set: ['geosite-gfw'],
			outbound: 'proxy'
		});
	}
	route_final = 'direct';
}

let inbounds = [
	{
		type: 'direct',
		tag: 'dns-in',
		listen: '127.0.0.1',
		listen_port: dns_port
	},
	tun_inbound
];

if (mixed_port > 0) {
	push(inbounds, {
		type: 'mixed',
		tag: 'mixed-in',
		listen: '0.0.0.0',
		listen_port: mixed_port
	});
}

let outbounds = [
	proxy_outbound
];
for (let ob in extra_outbounds) {
	push(outbounds, ob);
}
push(outbounds, {
	type: 'direct',
	tag: 'direct'
});

let cfg = {
	log: {
		level: log_level,
		timestamp: true
	},
	dns: {
		servers: [dns_local_obj, dns_remote_obj],
		rules: dns_rules,
		final: dns_final,
		strategy: dns_strategy,
		independent_cache: true
	},
	inbounds: inbounds,
	outbounds: outbounds,
	route: {
		auto_detect_interface: true,
		default_domain_resolver: {
			server: 'dns_local',
			strategy: dns_strategy
		},
		rules: route_rules,
		rule_set: rule_sets,
		final: route_final
	}
};

let fd = fs.open(out_path, 'w');
if (!fd) {
	warn('Yukika: failed to open output path: ' + out_path + '\n');
	exit(1);
}
fd.write(sprintf('%.2J\n', cfg));
fd.close();
exit(0);
