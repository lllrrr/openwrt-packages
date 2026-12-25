#!/usr/bin/env ucode
'use strict';

/*
 * Passwall2 / sing-box split-traffic monitor.
 * Read-only snapshot pulled from the local sing-box Clash API (127.0.0.1:9090).
 * Reports each active connection's path (direct vs proxy), exit node, per-LAN-device
 * aggregates (name / IP / MAC), proxy group / node latency. The backend is stateless:
 * all live rates (kernel-wide and per-device) are derived client-side from consecutive
 * snapshots. No settings are changed.
 */

import { access, popen, readfile } from 'fs';

const API_HOST = '127.0.0.1';
const API_PORT = '9090';
const API_SECRET = 'pw2monitor2026';

function api_get(path) {
	let url = 'http://' + API_HOST + ':' + API_PORT + path;
	let cmd = 'curl -s -m 5 -H "Authorization: Bearer ' + API_SECRET + '" ' + url;
	let p = popen(cmd, 'r');
	if (!p)
		return null;
	let raw = p.read('all');
	p.close();
	if (!raw || !length(raw))
		return null;
	try {
		return json(raw);
	} catch (e) {
		/* Streaming endpoints (e.g. /traffic) may emit several NDJSON frames; take the first. */
		let lines = split(raw, '\n');
		for (let ln in lines) {
			if (!length(ln))
				continue;
			try {
				return json(ln);
			} catch (e2) {}
		}
		return null;
	}
}

function load_leases() {
	let map = {};
	if (!access('/tmp/dhcp.leases', 'r'))
		return map;
	let lines = split(readfile('/tmp/dhcp.leases'), '\n');
	for (let line in lines) {
		let f = split(line, /[ \t]+/);
		if (length(f) >= 4 && f[2] && f[3] && f[3] != '*')
			map[f[2]] = f[3];
	}
	return map;
}

function load_arp() {
	let map = {};
	if (!access('/proc/net/arp', 'r'))
		return map;
	let lines = split(readfile('/proc/net/arp'), '\n');
	for (let line in lines) {
		let f = split(line, /[ \t]+/);
		if (length(f) >= 4 && f[0] && f[3] && f[0] != 'IP' &&
			f[3] != '00:00:00:00:00:00' && f[3] != 'ff:ff:ff:ff:ff:ff')
			map[f[0]] = f[3];
	}
	return map;
}

function is_direct(chains) {
	if (!chains || length(chains) == 0)
		return true;
	let last = chains[length(chains) - 1];
	return last == 'direct' || last == '_direct';
}

function last_chain(chains) {
	if (!chains || length(chains) == 0)
		return 'direct';
	return chains[length(chains) - 1];
}

function build_connections(data, arp) {
	let out = [];
	let conns = (data && data.connections) || [];
	for (let c in conns) {
		let m = c.metadata || {};
		let chains = c.chains || [];
		let direct = is_direct(chains);
		let src = m.sourceIP || '';
		out[length(out)] = {
			id: c.id || '',
			src: src,
			mac: arp[src] || '',
			host: m.host || m.destinationIP || '',
			dst: m.destinationIP || '',
			port: m.destinationPort || '',
			net: m.network || '',
			rule: c.rule || '',
			node: last_chain(chains),
			direct: direct,
			dl: c.download || 0,
			ul: c.upload || 0
		};
	}
	return out;
}

function aggregate(conns, leases, arp) {
	let summary = {
		total: length(conns),
		proxy: 0,
		direct: 0,
		proxy_dl: 0,
		proxy_ul: 0,
		direct_dl: 0,
		direct_ul: 0
	};
	let devmap = {};
	for (let c in conns) {
		let key = c.src || '?';
		if (!devmap[key])
			devmap[key] = {
				ip: key,
				name: leases[key] || '',
				mac: arp[key] || '',
				proxy_conn: 0,
				direct_conn: 0,
				proxy_dl: 0,
				proxy_ul: 0,
				direct_dl: 0,
				direct_ul: 0
			};
		let d = devmap[key];
		if (c.direct) {
			summary.direct++;
			d.direct_conn++;
			d.direct_dl += c.dl;
			d.direct_ul += c.ul;
			summary.direct_dl += c.dl;
			summary.direct_ul += c.ul;
		} else {
			summary.proxy++;
			d.proxy_conn++;
			d.proxy_dl += c.dl;
			d.proxy_ul += c.ul;
			summary.proxy_dl += c.dl;
			summary.proxy_ul += c.ul;
		}
	}
	let devices = [];
	for (let k in devmap)
		devices[length(devices)] = devmap[k];
	return { summary: summary, devices: devices };
}

function build_nodes(proxies) {
	let groups = [], nodes = [];
	if (!proxies)
		return { groups: groups, nodes: nodes };
	let group_types = { Selector: 1, Fallback: 1, URLTest: 1, Relay: 1, LoadBalance: 1 };
	for (let name in proxies) {
		let p = proxies[name];
		if (!p)
			continue;
		if (group_types[p.type]) {
			groups[length(groups)] = { name: name, now: p.now || '', all: p.all || [] };
		} else {
			let hist = p.history || [];
			let delay = length(hist) ? hist[length(hist) - 1].delay : null;
			nodes[length(nodes)] = { name: name, type: p.type || '', delay: delay };
		}
	}
	return { groups: groups, nodes: nodes };
}

const methods = {
	get_status: {
		call: function() {
			try {
				let now = time();
				let leases = load_leases();
				let arp = load_arp();

				let conn_data = api_get('/connections');
				let proxies_data = api_get('/proxies');
				if (!conn_data)
					return { schema: 1, api_ok: false, now: now };

				let conns = build_connections(conn_data, arp);
				let agg = aggregate(conns, leases, arp);
				let nodes = proxies_data ? build_nodes(proxies_data.proxies) : { groups: [], nodes: [] };

				return {
					schema: 1,
					api_ok: true,
					controller: API_HOST + ':' + API_PORT,
					now: now,
					connections: conns,
					summary: agg.summary,
					devices: agg.devices,
					groups: nodes.groups,
					nodes: nodes.nodes
				};
			} catch (e) {
				return { schema: 1, api_ok: false, error: e + '' };
			}
		}
	}
};

return { 'luci.monitor_passwall2': methods };
