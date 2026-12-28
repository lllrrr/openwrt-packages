#!/usr/bin/ucode
'use strict';

import * as uci from 'uci';
import * as fs from 'fs';

function pct_decode(s) {
	if (!s)
		return '';
	s = replace(s, /\+/g, ' ');
	return replace(s, /%([0-9A-Fa-f]{2})/g, (m, hex) => chr(int(hex, 16)));
}

function parse_query(qs) {
	let out = {};
	if (!qs)
		return out;
	for (let pair in split(qs, '&')) {
		if (length(pair) == 0)
			continue;
		let idx = index(pair, '=');
		if (idx < 0) {
			out[lc(pct_decode(pair))] = '1';
		} else {
			let k = lc(pct_decode(substr(pair, 0, idx)));
			let v = pct_decode(substr(pair, idx + 1));
			out[k] = v;
		}
	}
	return out;
}

function split_host_port(hp, default_port) {
	if (substr(hp, 0, 1) == '[') {
		let rb = index(hp, ']');
		if (rb > 1) {
			let h = substr(hp, 1, rb - 1);
			let rest = substr(hp, rb + 1);
			if (substr(rest, 0, 1) == ':' && match(substr(rest, 1), /^[0-9]+$/))
				return { host: h, port: int(substr(rest, 1)) };
			return { host: h, port: default_port };
		}
	}
	let idx = rindex(hp, ':');
	if (idx > 0) {
		let p = substr(hp, idx + 1);
		if (match(p, /^[0-9]+$/))
			return { host: substr(hp, 0, idx), port: int(p) };
	}
	return { host: hp, port: default_port };
}

function parse_uri_parts(uri) {
	let sidx = index(uri, '://');
	if (sidx <= 0)
		return null;
	let scheme = lc(substr(uri, 0, sidx));
	let rest = substr(uri, sidx + 3);

	let frag = '';
	let hidx = index(rest, '#');
	if (hidx >= 0) {
		frag = pct_decode(substr(rest, hidx + 1));
		rest = substr(rest, 0, hidx);
	}

	let qs = '';
	let qidx = index(rest, '?');
	if (qidx >= 0) {
		qs = substr(rest, qidx + 1);
		rest = substr(rest, 0, qidx);
	}

	let authority = rest;
	let slash = index(rest, '/');
	if (slash >= 0) {
		authority = substr(rest, 0, slash);
	}

	let at = rindex(authority, '@');
	if (at < 0)
		return null;
	let userinfo = pct_decode(substr(authority, 0, at));
	let hostport = substr(authority, at + 1);
	let hp = split_host_port(hostport, 443);

	return {
		scheme: scheme,
		userinfo: userinfo,
		host: hp.host,
		port: hp.port,
		query: parse_query(qs),
		remarks: trim(frag)
	};
}

function extract_ws_ed(raw_path) {
	let path = raw_path || '/';
	let ed = '0';
	let qidx = index(path, '?');
	if (qidx < 0)
		return { path: path, ed: ed };
	let base = substr(path, 0, qidx) || '/';
	let qs = substr(path, qidx + 1);
	let kept = [];
	for (let part in split(qs, '&')) {
		let m = match(part, /^ed=([0-9]+)$/);
		if (m)
			ed = m[1];
		else if (length(part) > 0)
			push(kept, part);
	}
	let clean = (length(kept) > 0) ? (base + '?' + join('&', kept)) : base;
	return { path: clean, ed: ed };
}

function parse_number_mbps(val) {
	if (!val)
		return '';
	let m = match(val, /([0-9]+)/);
	return m ? m[1] : '';
}

function parse_bool_insecure(q) {
	for (let k in ['insecure', 'allowinsecure', 'allow_insecure', 'skip-cert-verify', 'skip_cert_verify']) {
		let v = lc(trim(q[k] || ''));
		if (v == '1' || v == 'true' || v == 'yes')
			return '1';
	}
	return '0';
}

function parse_node_uri(line) {
	let s = trim(line || '');
	if (length(s) < 10)
		return null;

	let p = parse_uri_parts(s);
	if (!p || length(p.host) == 0 || p.port <= 0)
		return null;

	let q = p.query;

	if (p.scheme == 'hysteria2' || p.scheme == 'hy2') {
		let pwd = p.userinfo;
		if (length(pwd) == 0)
			return null;
		let insecure = parse_bool_insecure(q);
		let sni = q.sni || q.peer || p.host;
		let obfs_pwd = (lc(q.obfs || '') == 'salamander') ? (q['obfs-password'] || q.obfs_password || '') : '';
		let up = parse_number_mbps(q.upmbps || q.up || '');
		let down = parse_number_mbps(q.downmbps || q.down || '');

		return {
			protocol: 'hysteria2',
			remarks: length(p.remarks) > 0 ? p.remarks : ('Hy2-' + p.host),
			server: p.host,
			port: '' + p.port,
			password: pwd,
			sni: sni,
			up_mbps: up || '15',
			down_mbps: down || '50',
			insecure: insecure,
			obfs_password: obfs_pwd
		};
	}

	if (p.scheme == 'vless') {
		let uuid = p.userinfo;
		if (length(uuid) == 0)
			return null;

		let net = lc(q.type || q.net || 'tcp');
		if (net == 'websocket')
			net = 'ws';
		if (net != 'tcp' && net != 'ws' && net != 'grpc' && net != 'httpupgrade')
			net = 'tcp';

		let sec = lc(q.security || '');
		if (length(sec) == 0)
			sec = (p.port == 80 || p.port == 8080 || p.port == 8880 || p.port == 2052 || p.port == 2082 || p.port == 2086 || p.port == 2095) ? 'none' : 'tls';
		if (sec != 'none' && sec != 'tls' && sec != 'reality')
			sec = 'tls';

		let ws_host = q.host || q.sni || '';
		let sni = q.sni || q.host || p.host;
		let parsed_ws = extract_ws_ed(q.path || '/');
		let ws_path = parsed_ws.path;
		let ws_ed = parsed_ws.ed;

		let insecure = parse_bool_insecure(q);
		let fp = q.fp || (sec == 'reality' ? 'chrome' : '');

		return {
			protocol: 'vless',
			remarks: length(p.remarks) > 0 ? p.remarks : ('VLESS-' + p.host),
			server: p.host,
			port: '' + p.port,
			uuid: uuid,
			flow: q.flow || '',
			security: sec,
			sni: sni,
			insecure: insecure,
			fingerprint: fp,
			pbk: q.pbk || '',
			sid: q.sid || '',
			network: net,
			ws_path: ws_path,
			ws_host: ws_host,
			ws_ed: ws_ed,
			grpc_service: q.servicename || q.service_name || ''
		};
	}

	if (p.scheme == 'trojan') {
		let pwd = p.userinfo;
		if (length(pwd) == 0)
			return null;

		let net = lc(q.type || 'tcp');
		if (net == 'websocket')
			net = 'ws';
		if (net != 'tcp' && net != 'ws' && net != 'grpc')
			net = 'tcp';

		let insecure = parse_bool_insecure(q);
		let sni = q.sni || q.peer || q.host || p.host;

		return {
			protocol: 'trojan',
			remarks: length(p.remarks) > 0 ? p.remarks : ('Trojan-' + p.host),
			server: p.host,
			port: '' + p.port,
			password: pwd,
			sni: sni,
			insecure: insecure,
			fingerprint: q.fp || '',
			network: net,
			ws_path: q.path || '/',
			ws_host: q.host || sni,
			grpc_service: q.servicename || q.service_name || ''
		};
	}

	return null;
}

function try_decode_payload(raw) {
	let txt = trim(raw || '');
	if (length(txt) == 0)
		return '';
	// Already contains clear URI lines?
	if (match(txt, /(vless|hysteria2|hy2|trojan):\/\//i))
		return txt;

	// Strip whitespace and normalize URL-safe Base64
	let clean = replace(txt, /[ \t\r\n]+/g, '');
	clean = replace(clean, /-/g, '+');
	clean = replace(clean, /_/g, '/');
	let rem = length(clean) % 4;
	if (rem == 2) clean += '==';
	else if (rem == 3) clean += '=';

	let decoded = b64dec(clean);
	if (decoded && match(decoded, /(vless|hysteria2|hy2|trojan):\/\//i))
		return decoded;
	return txt;
}

function write_node_uci(cursor, node, group_name, sub_id) {
	let sid = cursor.add('yukika', 'node');
	if (!sid)
		return null;
	cursor.set('yukika', sid, 'group', group_name || '手动添加');
	if (sub_id)
		cursor.set('yukika', sid, 'sub_id', sub_id);
	for (let k in keys(node)) {
		let v = node[k];
		if (v != null && length('' + v) > 0)
			cursor.set('yukika', sid, k, '' + v);
	}
	return sid;
}

function fetch_sub_content(url, insecure) {
	if (!match(url, /^https?:\/\/[^ \t\r\n]+$/))
		return null;
	let tmp = '/tmp/yukika_sub_' + time() + '.txt';
	let argv = [
		'/usr/bin/curl', '-4', '-fsSL',
		'--proto', '=http,https',
		// Standard URI-subscription compatibility UA (required by adaptive subscription endpoints)
		'-A', 'v2rayN/6.45',
		'--connect-timeout', '8',
		'--max-time', '25',
		'-o', tmp
	];
	if (insecure == '1')
		push(argv, '-k');
	push(argv, url);

	let rc = system(argv);
	let data = null;
	if (rc == 0) {
		data = fs.readfile(tmp);
	}
	fs.unlink(tmp);
	return data;
}

function respond(obj) {
	print(sprintf('%J\n', obj));
	exit(0);
}

let action = ARGV[0] || '';
let stdin_raw = fs.stdin.read('all') || '{}';
let params = {};
try {
	params = json(stdin_raw) || {};
} catch (e) {
	params = {};
}

let cursor = uci.cursor();
cursor.load('yukika');

if (action == 'import_links') {
	let raw = params.links || '';
	let payload = try_decode_payload(raw);
	let lines = split(payload, /[\r\n]+/);
	let added = 0;
	let skipped = 0;
	let first_sid = null;

	for (let line in lines) {
		let s = trim(line);
		if (length(s) == 0)
			continue;
		let node = parse_node_uri(s);
		if (node) {
			let sid = write_node_uci(cursor, node, '手动添加', '');
			if (sid) {
				added++;
				if (!first_sid)
					first_sid = sid;
			}
		} else {
			skipped++;
		}
	}

	if (added == 0) {
		respond({
			ok: false,
			added: 0,
			skipped: skipped,
			error: '未解析到有效节点，请确认粘贴的是 vless://、hysteria2://、hy2:// 或 trojan:// 链接。'
		});
	}

	let cur_active = cursor.get('yukika', 'main', 'active_node') || '';
	if (length(cur_active) == 0 && first_sid) {
		cursor.set('yukika', 'main', 'active_node', first_sid);
	}
	cursor.commit('yukika');

	respond({
		ok: true,
		added: added,
		skipped: skipped,
		message: sprintf('成功导入 %d 个节点%s', added, skipped > 0 ? sprintf('（跳过 %d 条不支持/无效行）', skipped) : '')
	});
}

if (action == 'import_sub') {
	let target_sub = trim(params.sub_id || '');
	let subs = [];
	cursor.foreach('yukika', 'subscription', (s) => {
		if (length(target_sub) == 0 || s['.name'] == target_sub)
			push(subs, s);
	});

	if (length(subs) == 0) {
		respond({
			ok: false,
			error: '未找到可用的订阅配置，请先添加订阅地址并保存。'
		});
	}

	let total_added = 0;
	let cur_active = cursor.get('yukika', 'main', 'active_node') || '';
	let active_remarks = '';
	if (length(cur_active) > 0) {
		let an = cursor.get_all('yukika', cur_active);
		if (an)
			active_remarks = an.remarks || '';
	}

	let logs = [];
	let any_ok = false;

	// Pre-collect shunt rules for auto-rebind by remarks + server:port when subscription refreshes
	let all_shunts = [];
	cursor.foreach('yukika', 'shunt_rule', (sr) => {
		push(all_shunts, {
			sid: sr['.name'],
			name: trim(sr.name || sr['.name']),
			node: trim(sr.node || ''),
			node_remarks: trim(sr.node_remarks || ''),
			node_endpoint: trim(sr.node_endpoint || '')
		});
	});

	for (let sub in subs) {
		let sub_id = sub['.name'];
		let sub_name = trim(sub.name || 'EdgeTunnel订阅');
		let sub_url = trim(sub.url || '');
		if (length(sub_url) == 0) {
			push(logs, sub_name + ': 订阅链接为空，已跳过');
			continue;
		}

		let raw = fetch_sub_content(sub_url, sub.insecure || '0');
		if (!raw || length(trim(raw)) == 0) {
			push(logs, sub_name + ': 拉取失败（请检查网络/URL 或勾选跳过证书校验）');
			continue;
		}

		let decoded = try_decode_payload(raw);
		let parsed_nodes = [];
		for (let line in split(decoded, /[\r\n]+/)) {
			let n = parse_node_uri(line);
			if (n)
				push(parsed_nodes, n);
		}

		if (length(parsed_nodes) == 0) {
			push(logs, sub_name + ': 未解析到任何 vless/hy2/trojan 节点（请确认订阅地址返回的是通用节点链接或 Base64 文本格式）');
			continue;
		}

		// Delete ONLY old nodes belonging to this subscription (manual nodes remain 100% untouched)
		let to_delete = [];
		let old_sub_info = {};
		let active_was_in_sub = false;
		cursor.foreach('yukika', 'node', (nd) => {
			if (nd.sub_id == sub_id) {
				push(to_delete, nd['.name']);
				old_sub_info[nd['.name']] = {
					remarks: trim(nd.remarks || ''),
					endpoint: trim(nd.server || '') + ':' + trim(nd.port || '443')
				};
				if (nd['.name'] == cur_active)
					active_was_in_sub = true;
			}
		});
		for (let del_id in to_delete) {
			cursor.delete('yukika', del_id);
		}

		let first_new_sid = null;
		let matched_sid = null;
		let new_by_exact = {};
		let new_by_remarks = {};
		for (let nd in parsed_nodes) {
			let sid = write_node_uci(cursor, nd, sub_name, sub_id);
			if (sid) {
				total_added++;
				if (!first_new_sid)
					first_new_sid = sid;
				let rk = trim(nd.remarks || '');
				let ep = trim(nd.server || '') + ':' + trim(nd.port || '443');
				let exact_key = rk + '|' + ep;
				if (!new_by_exact[exact_key])
					new_by_exact[exact_key] = sid;
				if (length(rk) > 0 && !new_by_remarks[rk])
					new_by_remarks[rk] = sid;
				if (active_was_in_sub && length(active_remarks) > 0 && rk == active_remarks)
					matched_sid = sid;
			}
		}

		if (active_was_in_sub) {
			cur_active = matched_sid || first_new_sid || '';
			cursor.set('yukika', 'main', 'active_node', cur_active);
		} else if (length(cur_active) == 0 && first_new_sid) {
			cur_active = first_new_sid;
			cursor.set('yukika', 'main', 'active_node', cur_active);
		}

		// Auto-rebind shunt rules (prefer exact remarks+endpoint match for duplicate names like SIN-SG)
		for (let sr in all_shunts) {
			let old_inf = old_sub_info[sr.node];
			let was_in_sub = (old_inf != null);
			let want_rk = was_in_sub ? (length(old_inf.remarks) > 0 ? old_inf.remarks : sr.node_remarks) : '';
			let want_ep = was_in_sub ? (length(old_inf.endpoint) > 0 ? old_inf.endpoint : sr.node_endpoint) : '';
			if (!was_in_sub && sr.node == '_proxy' && length(sr.node_remarks) > 0) {
				let exact_k = sr.node_remarks + '|' + sr.node_endpoint;
				if (new_by_exact[exact_k] || new_by_remarks[sr.node_remarks]) {
					want_rk = sr.node_remarks;
					want_ep = sr.node_endpoint;
					was_in_sub = true;
				}
			}
			if (was_in_sub) {
				let nsid = new_by_exact[want_rk + '|' + want_ep] || (length(want_rk) > 0 ? new_by_remarks[want_rk] : null);
				if (nsid) {
					cursor.set('yukika', sr.sid, 'node', nsid);
					cursor.set('yukika', sr.sid, 'node_remarks', want_rk);
					if (length(want_ep) > 0)
						cursor.set('yukika', sr.sid, 'node_endpoint', want_ep);
					sr.node = nsid;
					sr.node_remarks = want_rk;
					sr.node_endpoint = want_ep;
					push(logs, sprintf('  ↳ 分流规则「%s」已自动续接节点：%s', sr.name, want_rk));
				} else {
					cursor.set('yukika', sr.sid, 'node', '_proxy');
					if (length(want_rk) > 0)
						cursor.set('yukika', sr.sid, 'node_remarks', want_rk);
					if (length(want_ep) > 0)
						cursor.set('yukika', sr.sid, 'node_endpoint', want_ep);
					sr.node = '_proxy';
					sr.node_remarks = want_rk;
					sr.node_endpoint = want_ep;
					push(logs, sprintf('  ↳ 分流规则「%s」原节点「%s」已下线，已安全回退默认主代理', sr.name, want_rk || sr.node));
				}
			}
		}

		any_ok = true;
		push(logs, sprintf('%s: 成功更新 %d 个节点', sub_name, length(parsed_nodes)));
	}

	if (any_ok)
		cursor.commit('yukika');

	respond({
		ok: any_ok,
		added: total_added,
		output: join('\n', logs)
	});
}

if (action == 'delete_nodes') {
	let raw_ids = trim(params.node_ids || '');
	if (length(raw_ids) == 0)
		respond({ ok: false, error: '未选择要删除的节点。' });

	let del_map = {};
	for (let id in split(raw_ids, ',')) {
		let s = trim(id);
		if (length(s) > 0)
			del_map[s] = true;
	}

	let cur_active = cursor.get('yukika', 'main', 'active_node') || '';
	let deleted = 0;
	let active_deleted = false;
	let remaining_first = '';

	let to_delete = [];
	cursor.foreach('yukika', 'node', (s) => {
		let sid = s['.name'];
		if (del_map[sid]) {
			push(to_delete, sid);
			if (sid == cur_active)
				active_deleted = true;
		} else if (length(remaining_first) == 0) {
			remaining_first = sid;
		}
	});

	for (let sid in to_delete) {
		cursor.delete('yukika', sid);
		deleted++;
	}

	// Safely reset any shunt_rule that referenced a deleted node back to _proxy
	let shunt_reset = 0;
	cursor.foreach('yukika', 'shunt_rule', (sr) => {
		let ref = trim(sr.node || '');
		if (length(ref) > 0 && del_map[ref]) {
			cursor.set('yukika', sr['.name'], 'node', '_proxy');
			cursor.delete('yukika', sr['.name'], 'node_remarks');
			cursor.delete('yukika', sr['.name'], 'node_endpoint');
			shunt_reset++;
		}
	});

	if (active_deleted) {
		cursor.set('yukika', 'main', 'active_node', remaining_first);
	}
	if (deleted > 0)
		cursor.commit('yukika');

	// Prune deleted IDs from /tmp/yukika_node_delays.json cache
	let cache_path = '/tmp/yukika_node_delays.json';
	let raw_cache = fs.readfile(cache_path);
	if (raw_cache) {
		try {
			let cobj = json(raw_cache) || {};
			for (let sid in to_delete)
				delete cobj[sid];
			fs.writefile(cache_path, sprintf('%J\n', cobj));
		} catch (e) {}
	}

	respond({
		ok: true,
		deleted: deleted,
		active_changed: active_deleted,
		remaining_active: active_deleted ? remaining_first : cur_active
	});
}

respond({ ok: false, error: 'Unknown action: ' + action });
