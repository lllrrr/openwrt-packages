#!/usr/bin/ucode
'use strict';

// On-demand v2rayN-style Real-Connection Latency tester for luci-app-yukika (zero resident RAM)
// Spawns one temporary sing-box bound to WAN with GOMEMLIMIT=16MiB, tests https://www.google.com/generate_204
// through each requested node in parallel, caches results in /tmp/yukika_node_delays.json, and exits immediately.

import * as uci from 'uci';
import * as fs from 'fs';

const CACHE_FILE = '/tmp/yukika_node_delays.json';

function read_cmd(cmd) {
	let p = fs.popen(cmd, 'r');
	if (!p)
		return '';
	let out = p.read('all') || '';
	p.close();
	return trim(out);
}

function get_wan_iface() {
	let dev = read_cmd("ip route show default 2>/dev/null | awk '!/yukika/{for(i=1;i<=NF;i++) if($i==\"dev\"){print $(i+1); exit}}'");
	return length(dev) > 0 ? dev : 'eth0';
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
		let parsed = extract_ws_ed(raw_path, int(node.ws_ed || '0'));
		let tr = { type: 'ws', path: parsed.path };
		let ws_host = trim(node.ws_host || node.sni || '');
		if (length(ws_host) > 0)
			tr.headers = { Host: ws_host };
		if (parsed.ed > 0) {
			tr.max_early_data = parsed.ed;
			tr.early_data_header_name = 'Sec-WebSocket-Protocol';
		}
		return tr;
	}
	if (net == 'grpc')
		return { type: 'grpc', service_name: trim(node.grpc_service || '') };
	if (net == 'httpupgrade') {
		let tr = { type: 'httpupgrade', path: trim(node.ws_path || '/') };
		let host = trim(node.ws_host || node.sni || '');
		if (length(host) > 0)
			tr.host = host;
		return tr;
	}
	return null;
}

function build_outbound(node, tag, wan_if) {
	let proto = lc(trim(node.protocol || 'hysteria2'));
	let server = trim(node.server || '');
	let port = int(node.port || '443');
	let sni = trim(node.sni || '') || trim(node.ws_host || '') || server;
	let insecure = (node.insecure == '1');
	let fp = trim(node.fingerprint || '');

	if (length(server) == 0 || port <= 0)
		return null;

	let ob = null;

	if (proto == 'hysteria2' || proto == 'hy2') {
		let pwd = node.password || '';
		if (length(pwd) == 0)
			return null;
		ob = {
			type: 'hysteria2',
			tag: tag,
			server: server,
			server_port: port,
			password: pwd,
			tls: { enabled: true, server_name: sni, insecure: insecure }
		};
		let up = int(node.up_mbps || '0');
		let down = int(node.down_mbps || '0');
		if (up > 0) ob.up_mbps = up;
		if (down > 0) ob.down_mbps = down;
		if (length(node.obfs_password || '') > 0)
			ob.obfs = { type: 'salamander', password: node.obfs_password };
	} else if (proto == 'vless') {
		let uuid = trim(node.uuid || '');
		if (length(uuid) == 0)
			return null;
		ob = {
			type: 'vless',
			tag: tag,
			server: server,
			server_port: port,
			uuid: uuid
		};
		if (length(trim(node.flow || '')) > 0)
			ob.flow = trim(node.flow);
		let sec = lc(trim(node.security || 'tls'));
		if (sec == 'tls') {
			let tls_obj = { enabled: true, server_name: sni, insecure: insecure };
			if (length(fp) > 0)
				tls_obj.utls = { enabled: true, fingerprint: fp };
			ob.tls = tls_obj;
		} else if (sec == 'reality') {
			let pbk = trim(node.pbk || '');
			if (length(pbk) == 0)
				return null;
			ob.tls = {
				enabled: true,
				server_name: sni,
				utls: { enabled: true, fingerprint: (length(fp) > 0) ? fp : 'chrome' },
				reality: { enabled: true, public_key: pbk, short_id: trim(node.sid || '') }
			};
		}
		let tr = build_transport(node);
		if (tr != null)
			ob.transport = tr;
	} else if (proto == 'trojan') {
		let pwd = node.password || '';
		if (length(pwd) == 0)
			return null;
		let tls_obj = { enabled: true, server_name: sni, insecure: insecure };
		if (length(fp) > 0)
			tls_obj.utls = { enabled: true, fingerprint: fp };
		ob = {
			type: 'trojan',
			tag: tag,
			server: server,
			server_port: port,
			password: pwd,
			tls: tls_obj
		};
		let tr = build_transport(node);
		if (tr != null)
			ob.transport = tr;
	}

	if (ob != null) {
		if (length(wan_if) > 0)
			ob.bind_interface = wan_if;
		// Bypass live Yukika sing-box auto_redirect output chain (0x2024 = 8228)
		ob.routing_mark = 8228;
	}
	return ob;
}

function load_cache() {
	let raw = fs.readfile(CACHE_FILE);
	if (!raw)
		return {};
	try {
		return json(raw) || {};
	} catch (e) {
		return {};
	}
}

function save_cache(obj) {
	fs.writefile(CACHE_FILE, sprintf('%J\n', obj));
}

function respond(obj) {
	print(sprintf('%J\n', obj));
	exit(0);
}

let stdin_raw = fs.stdin.read('all') || '{}';
let params = {};
try {
	params = json(stdin_raw) || {};
} catch (e) {
	params = {};
}

let target_raw = trim(params.node_id || '');
let target_set = {};
let has_target = false;
if (length(target_raw) > 0) {
	for (let tid in split(target_raw, ',')) {
		let s = trim(tid);
		if (length(s) > 0) {
			target_set[s] = true;
			has_target = true;
		}
	}
}

let cursor = uci.cursor();
cursor.load('yukika');

let main = cursor.get_all('yukika', 'main') || {};
let local_dns = trim(main.local_dns || '223.5.5.5');
let wan_if = get_wan_iface();

let nodes = [];
let valid_ids = {};
cursor.foreach('yukika', 'node', (s) => {
	valid_ids[s['.name']] = true;
	if (!has_target || target_set[s['.name']])
		push(nodes, s);
});

let cache = load_cache();
// Prune deleted node IDs from cache
for (let k in keys(cache)) {
	if (!valid_ids[k])
		delete cache[k];
}

if (length(nodes) == 0) {
	save_cache(cache);
	respond({ ok: false, error: '没有可测速的节点。', delays: cache });
}

let now_ts = read_cmd("date '+%H:%M:%S'");
let inbounds = [];
let outbounds = [];
let rules = [];
let jobs = [];
let base_port = 18200 + (time() % 500);

for (let i = 0; i < length(nodes); i++) {
	let nd = nodes[i];
	let sid = nd['.name'];
	let in_tag = 'in-' + i;
	let out_tag = 'out-' + i;
	let port = base_port + i;
	let ob = build_outbound(nd, out_tag, wan_if);
	if (!ob) {
		cache[sid] = { ok: false, ms: -1, ts: now_ts };
		continue;
	}
	push(inbounds, {
		type: 'socks',
		tag: in_tag,
		listen: '127.0.0.1',
		listen_port: port
	});
	push(outbounds, ob);
	push(rules, { inbound: in_tag, outbound: out_tag });
	push(jobs, { idx: i, sid: sid, port: port });
}

if (length(jobs) == 0) {
	save_cache(cache);
	respond({ ok: true, delays: cache });
}

let work_dir = '/tmp/yukika_ping_' + time();
fs.mkdir(work_dir, 448);
let cfg_path = work_dir + '/cfg.json';

let ping_cfg = {
	log: { level: 'error' },
	dns: {
		servers: [
			{ tag: 'dns_local', type: 'udp', server: local_dns, server_port: 53 }
		],
		final: 'dns_local',
		strategy: 'ipv4_only'
	},
	inbounds: inbounds,
	outbounds: outbounds,
	route: {
		auto_detect_interface: true,
		default_domain_resolver: { server: 'dns_local', strategy: 'ipv4_only' },
		rules: rules
	}
};

fs.writefile(cfg_path, sprintf('%.2J\n', ping_cfg));
system(['/bin/chmod', '600', cfg_path]);

// Build parallel shell runner using numeric job indices only (zero shell injection surface)
let sh_lines = [
	'#!/bin/sh',
	'SB_PID=""',
	'cleanup() { [ -n "$SB_PID" ] && kill -9 "$SB_PID" 2>/dev/null || true; }',
	'trap cleanup EXIT INT TERM',
	'GOMEMLIMIT=48MiB GOGC=50 /usr/bin/sing-box run -c "' + cfg_path + '" >/dev/null 2>&1 &',
	'SB_PID=$!',
	'usleep 450000 2>/dev/null || sleep 1',
	'CURL_PIDS=""'
];

for (let j in jobs) {
	let out_f = work_dir + '/r_' + j.idx;
	push(sh_lines,
		'(res=$(curl -4 -s -o /dev/null --proxy socks5h://127.0.0.1:' + j.port +
		' --connect-timeout 3 --max-time 4 -w "%{http_code} %{time_starttransfer}" http://www.gstatic.com/generate_204 2>/dev/null); ' +
		'echo "$res" > "' + out_f + '") &',
		'CURL_PIDS="$CURL_PIDS $!"'
	);
}

push(sh_lines,
	'for p in $CURL_PIDS; do wait "$p" 2>/dev/null || true; done',
	'kill "$SB_PID" 2>/dev/null || true',
	'usleep 150000 2>/dev/null || true',
	'kill -9 "$SB_PID" 2>/dev/null || true',
	'wait "$SB_PID" 2>/dev/null || true',
	'SB_PID=""'
);

let sh_path = work_dir + '/run.sh';
fs.writefile(sh_path, join('\n', sh_lines) + '\n');
system(['/bin/sh', sh_path]);

// Parse probe results
for (let j in jobs) {
	let raw = trim(fs.readfile(work_dir + '/r_' + j.idx) || '');
	let parts = split(raw, /[ \t]+/);
	let code = int(parts[0] || '0');
	let sec = +parts[1] || 0;
	if (code >= 200 && code < 500 && sec > 0) {
		let ms = int(sec * 1000 + 0.5);
		cache[j.sid] = { ok: true, ms: ms, ts: now_ts };
	} else {
		cache[j.sid] = { ok: false, ms: -1, ts: now_ts };
	}
}

system(['/bin/rm', '-rf', work_dir]);
save_cache(cache);

respond({ ok: true, delays: cache });
