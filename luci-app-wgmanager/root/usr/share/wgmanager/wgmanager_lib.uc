#!/usr/bin/env ucode
// luci-app-wgmanager 纯函数库
// 只放不依赖 uci / 文件系统 / 外部命令的函数，便于 host 侧单元测试
'use strict';

export function as_list(v) {
	if (v == null)
		return [];
	if (type(v) == 'array')
		return v;
	return [ v ];
}

export function first_item(v) {
	let l = as_list(v);
	return length(l) ? l[0] : '';
}

export function ip_only(cidr) {
	let m = match(cidr, /^([0-9.]+)/);
	return m ? m[1] : cidr;
}

export function client_expires(sec) {
	let v = sec.expires != null ? trim('' + sec.expires) : '';
	if (!length(v) || !match(v, /^[0-9]+$/))
		return 0;
	return int(v);
}

export function valid_cidr4(s) {
	if (type(s) != 'string')
		return false;
	let m = match(s, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\/([0-9]{1,2})$/);
	if (!m)
		return false;
	for (let i = 1; i <= 4; i++) {
		let n = int(m[i]);
		if (n < 0 || n > 255)
			return false;
	}
	let p = int(m[5]);
	return p >= 0 && p <= 32;
}

export function valid_cidr6(s) {
	if (type(s) != 'string')
		return false;
	let p = split(s, '/');
	if (length(p) != 2)
		return false;
	let addr = p[0], plen = p[1];
	if (!match(plen, /^[0-9]{1,3}$/))
		return false;
	let bits = int(plen);
	if (bits < 0 || bits > 128)
		return false;
	if (!length(addr) || !match(addr, /^[0-9a-fA-F:]+$/))
		return false;
	let dbl = index(addr, '::');
	let left = '', right = '';
	if (dbl >= 0) {
		left = substr(addr, 0, dbl);
		right = substr(addr, dbl + 2);
		if (index(right, '::') >= 0)
			return false;
	}
	else {
		left = addr;
	}
	let gl = 0, gr = 0;
	if (length(left)) {
		for (let seg in split(left, ':')) {
			if (!match(seg, /^[0-9a-fA-F]{1,4}$/))
				return false;
			gl++;
		}
	}
	if (length(right)) {
		for (let seg in split(right, ':')) {
			if (!match(seg, /^[0-9a-fA-F]{1,4}$/))
				return false;
			gr++;
		}
	}
	if (dbl < 0)
		return gl + gr == 8;
	return gl + gr <= 7;
}

export function v6_expand(addr) {
	let dbl = index(addr, '::');
	if (dbl < 0) {
		let g = split(addr, ':');
		return length(g) == 8 ? g : [];
	}
	let left = [], right = [];
	if (dbl > 0)
		left = split(substr(addr, 0, dbl), ':');
	let rest = substr(addr, dbl + 2);
	if (length(rest))
		right = split(rest, ':');
	let fill = 8 - length(left) - length(right);
	if (fill < 1)
		return [];
	let res = [];
	for (let i = 0; i < length(left); i++)
		push(res, left[i]);
	for (let i = 0; i < fill; i++)
		push(res, '0');
	for (let i = 0; i < length(right); i++)
		push(res, right[i]);
	return res;
}

export function lower_hex(s) {
	let out = '';
	for (let i = 0; i < length(s); i++) {
		let ch = substr(s, i, 1);
		let k = index('ABCDEF', ch);
		out += (k >= 0 ? substr('abcdef', k, 1) : ch);
	}
	return out;
}

export function v6_host(addr) {
	let p = split(addr, '/');
	let g = v6_expand(p[0]);
	if (length(g) != 8)
		return '';
	let h = lower_hex(g[7]);
	while (length(h) > 1 && substr(h, 0, 1) == '0')
		h = substr(h, 1);
	return h;
}

export function v6_prefix4(addr) {
	let p = split(addr, '/');
	let g = v6_expand(p[0]);
	if (length(g) != 8)
		return '';
	let out = [];
	for (let i = 0; i < 4; i++)
		push(out, lower_hex(g[i]));
	return join(':', out);
}

export function subnet6_of(addr6) {
	if (!length(addr6))
		return '';
	let pre = v6_prefix4(addr6);
	return length(pre) ? pre + '::/64' : '';
}

export function v6_client_addr(server_addr6, host) {
	let pre = v6_prefix4(server_addr6);
	if (!length(pre) || !length(host))
		return '';
	let g = split(pre, ':');
	while (length(g) > 1 && g[length(g) - 1] == '0')
		pop(g);
	let base = join(':', g);
	if (base == '0')
		return '::' + host;
	return base + '::' + host;
}

export function iface_v4(iface) {
	for (let a in as_list(iface.sec.addresses)) {
		if (index(a, ':') < 0)
			return a;
	}
	return '';
}

export function iface_v6(iface) {
	for (let a in as_list(iface.sec.addresses)) {
		if (index(a, ':') >= 0)
			return a;
	}
	return '';
}

export function valid_iface_name(s) {
	if (type(s) != 'string')
		return false;
	s = trim(s);
	if (!length(s) || length(s) > 15)
		return false;
	return match(s, /^[A-Za-z0-9_]+$/) != null;
}

export function sanitize_name(s) {
	if (type(s) != 'string')
		return '';
	s = trim(s);
	if (length(s) > 32)
		s = substr(s, 0, 32);
	return s;
}

export function valid_allowed_list(s) {
	if (type(s) != 'string')
		return false;
	s = trim(s);
	if (!length(s))
		return false;
	for (let part in split(s, ',')) {
		part = trim(part);
		if (index(part, ':') >= 0) {
			if (!valid_cidr6(part))
				return false;
		}
		else if (!valid_cidr4(part)) {
			return false;
		}
	}
	return true;
}

export function ip_in_subnet(ip, cidr) {
	let m = match(cidr, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.[0-9]{1,3}\/([0-9]{1,2})$/);
	if (!m)
		return false;
	if (int(m[4]) < 24)
		return false;
	let prefix = m[1] + '.' + m[2] + '.' + m[3] + '.';
	return substr(ip, 0, length(prefix)) == prefix;
}

// ---- site-to-site：客户端侧子网（对端子网）----

export function parse_cidr_list(s) {
	let out = [];
	if (type(s) != 'string')
		return out;
	for (let part in split(s, ',')) {
		part = trim(part);
		if (length(part))
			push(out, part);
	}
	return out;
}

export function valid_subnet_list(s) {
	if (s == null)
		return true;
	if (type(s) != 'string')
		return false;
	if (!length(trim(s)))
		return true;
	for (let part in split(s, ',')) {
		part = trim(part);
		if (!length(part))
			return false;
		if (index(part, ':') >= 0) {
			if (!valid_cidr6(part))
				return false;
		}
		else if (!valid_cidr4(part)) {
			return false;
		}
	}
	return true;
}

function ip4_int(addr) {
	let m = match(addr, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m)
		return -1;
	let v = 0;
	for (let i = 1; i <= 4; i++) {
		let n = int(m[i]);
		if (n > 255)
			return -1;
		v = v * 256 + n;
	}
	return v;
}

export function cidr4_net(cidr) {
	if (type(cidr) != 'string' || !valid_cidr4(cidr))
		return '';
	let p = split(cidr, '/');
	let v = ip4_int(p[0]);
	if (v < 0)
		return '';
	let bits = int(p[1]);
	let block = 1;
	for (let i = 0; i < 32 - bits; i++)
		block *= 2;
	let net = int(v / block) * block;
	return int(net / 16777216) % 256 + '.' + int(net / 65536) % 256 + '.' +
		int(net / 256) % 256 + '.' + net % 256 + '/' + bits;
}

function v6_hex128(cidr) {
	let p = split(cidr, '/');
	let g = v6_expand(p[0]);
	if (length(g) != 8)
		return '';
	let out = '';
	for (let seg in g) {
		let h = lower_hex(seg);
		while (length(h) < 4)
			h = '0' + h;
		out += h;
	}
	return out;
}

function hex_prefix_equal(a, b, bits) {
	if (length(a) != 32 || length(b) != 32)
		return false;
	let full = int(bits / 4);
	if (substr(a, 0, full) != substr(b, 0, full))
		return false;
	let rem = bits % 4;
	if (rem == 0)
		return true;
	let va = index('0123456789abcdef', substr(a, full, 1));
	let vb = index('0123456789abcdef', substr(b, full, 1));
	if (va < 0 || vb < 0)
		return false;
	let div = 1;
	for (let i = 0; i < 4 - rem; i++)
		div *= 2;
	return int(va / div) == int(vb / div);
}

export function cidr_overlap(a, b) {
	if (type(a) != 'string' || type(b) != 'string')
		return false;
	let a6 = index(a, ':') >= 0, b6 = index(b, ':') >= 0;
	if (a6 != b6)
		return false;
	if (a6) {
		if (!valid_cidr6(a) || !valid_cidr6(b))
			return false;
		let ha = v6_hex128(a), hb = v6_hex128(b);
		let pa = int(split(a, '/')[1]), pb = int(split(b, '/')[1]);
		return hex_prefix_equal(ha, hb, pa < pb ? pa : pb);
	}
	if (!valid_cidr4(a) || !valid_cidr4(b))
		return false;
	let pa = int(split(a, '/')[1]), pb = int(split(b, '/')[1]);
	let bits = pa < pb ? pa : pb;
	let block = 1;
	for (let i = 0; i < 32 - bits; i++)
		block *= 2;
	return int(ip4_int(split(a, '/')[0]) / block) == int(ip4_int(split(b, '/')[0]) / block);
}

// outer 是否完整包含 inner（同族、outer 前缀更短且网络位一致）
export function cidr_contains(outer, inner) {
	if (type(outer) != 'string' || type(inner) != 'string')
		return false;
	let o6 = index(outer, ':') >= 0, i6 = index(inner, ':') >= 0;
	if (o6 != i6)
		return false;
	if (o6) {
		if (!valid_cidr6(outer) || !valid_cidr6(inner))
			return false;
		let po = int(split(outer, '/')[1]), pi = int(split(inner, '/')[1]);
		if (po > pi)
			return false;
		return hex_prefix_equal(v6_hex128(outer), v6_hex128(inner), po);
	}
	if (!valid_cidr4(outer) || !valid_cidr4(inner))
		return false;
	let po = int(split(outer, '/')[1]), pi = int(split(inner, '/')[1]);
	if (po > pi)
		return false;
	let block = 1;
	for (let i = 0; i < 32 - po; i++)
		block *= 2;
	return int(ip4_int(split(cidr4_net(outer), '/')[0]) / block) ==
		int(ip4_int(split(cidr4_net(inner), '/')[0]) / block);
}

// 需要额外维护路由的网段：allowed_ips 中不在隧道网段内的部分（隧道内主机由接口网段路由覆盖）
export function peer_route_cidrs(allowed, tunnel) {
	let out = [];
	for (let a in as_list(allowed)) {
		a = trim('' + a);
		if (!valid_cidr4(a) && !valid_cidr6(a))
			continue;
		let inside = false;
		for (let t in as_list(tunnel)) {
			if (cidr_contains(trim('' + t), a)) {
				inside = true;
				break;
			}
		}
		if (inside)
			continue;
		let net = valid_cidr4(a) ? cidr4_net(a) : a;
		if (length(net))
			push(out, net);
	}
	return uniq(out);
}

export function subnets_conflict(lista, listb) {
	for (let a in as_list(lista)) {
		for (let b in as_list(listb)) {
			if (cidr_overlap(trim('' + a), trim('' + b)))
				return true;
		}
	}
	return false;
}

export function list_overlap(list) {
	let l = as_list(list);
	for (let i = 0; i < length(l); i++) {
		for (let j = i + 1; j < length(l); j++) {
			if (cidr_overlap(trim('' + l[i]), trim('' + l[j])))
				return true;
		}
	}
	return false;
}

// 从 peer 的 allowed_ips 中剔除客户端自身地址，剩下的就是对端子网
export function remote_subnets_of(allowed, host4, host6) {
	let out = [];
	for (let a in as_list(allowed)) {
		a = trim('' + a);
		if (!length(a))
			continue;
		if (length(host4) && a == host4 + '/32')
			continue;
		if (length(host6) && a == host6 + '/128')
			continue;
		push(out, a);
	}
	return join(',', out);
}

// 取客户端隧道地址：以 peer 的 allowed_ips 为准（/32 与 /128），缺失时回退元数据
export function hosts_of_allowed(allowed, fallback4, fallback6) {
	let host4 = '', host6 = '';
	for (let a in as_list(allowed)) {
		a = trim('' + a);
		if (!length(a))
			continue;
		let p = split(a, '/');
		let bits = length(p) > 1 ? p[1] : '';
		if (index(a, ':') >= 0) {
			if (!length(host6) && bits == '128')
				host6 = lower_hex(trim(p[0]));
		}
		else if (!length(host4) && bits == '32') {
			host4 = ip_only(a);
		}
	}
	if (!length(host4) && type(fallback4) == 'string')
		host4 = trim(fallback4);
	if (!length(host6) && type(fallback6) == 'string')
		host6 = trim(fallback6);
	return { host4: host4, host6: host6 };
}

// 服务端 peer 的 allowed_ips = 客户端隧道地址 + 客户端侧子网
export function peer_allowed(host4, host6, raw) {
	let out = [];
	if (length(host4))
		push(out, host4 + '/32');
	if (length(host6))
		push(out, host6 + '/128');
	for (let s in parse_cidr_list(raw))
		push(out, s);
	return out;
}

export function conf_field(text, key) {	for (let line in split(text, '\n')) {
		let t = trim(line);
		let eq = index(t, '=');
		if (eq < 0)
			continue;
		if (trim(substr(t, 0, eq)) == key)
			return trim(substr(t, eq + 1));
	}
	return '';
}

export function next_client_ip(iface, peers) {
	let saddr = iface_v4(iface);
	let m = match(saddr, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.[0-9]{1,3}\//);
	if (!m)
		return '';
	let prefix = m[1] + '.' + m[2] + '.' + m[3];
	let used = {};
	// 服务器自身地址也算占用，避免分给客户端
	let self = ip_only(saddr);
	if (length(self))
		used[self] = true;
	for (let p in peers) {
		let ip = ip_only(first_item(p.sec.allowed_ips));
		if (length(ip))
			used[ip] = true;
	}
	for (let i = 2; i < 255; i++) {
		let ip = prefix + '.' + i;
		if (used[ip] == null)
			return ip;
	}
	return '';
}

export function next_client_ip6(iface, peers) {
	let saddr = iface_v6(iface);
	if (!length(saddr))
		return '';
	let pre = v6_prefix4(saddr);
	if (!length(pre))
		return '';
	let used = {};
	let self_host = v6_host(saddr);
	if (length(self_host))
		used[self_host] = true;
	for (let p in peers) {
		for (let a in as_list(p.sec.allowed_ips)) {
			if (index(a, ':') < 0)
				continue;
			let h = v6_host(a);
			if (length(h))
				used[h] = true;
		}
	}
	for (let i = 2; i < 0xffff; i++) {
		let h = sprintf('%x', i);
		if (used[h] == null)
			return v6_client_addr(saddr, h);
	}
	return '';
}

export function v6_same_prefix(a, b) {
	let pa = v6_prefix4(a), pb = v6_prefix4(b);
	return length(pa) && pa == pb;
}

export function v6_host_free(iface, peers, host) {
	if (!length(host))
		return false;
	if (v6_host(iface_v6(iface)) == host)
		return false;
	for (let p in peers) {
		for (let a in as_list(p.sec.allowed_ips)) {
			if (index(a, ':') >= 0 && v6_host(a) == host)
				return false;
		}
	}
	return true;
}

export function ip_used(peers, ip) {
	for (let p in peers) {
		if (ip_only(first_item(p.sec.allowed_ips)) == ip)
			return true;
	}
	return false;
}

export function next_free_subnet(ifaces, extra) {
	let used = {};
	for (let iface in ifaces) {
		for (let a in as_list(iface.sec.addresses)) {
			let m = match(a, /^10\.([0-9]{1,3})\./);
			if (m)
				used[int(m[1])] = true;
		}
	}
	// 额外网段（本机 LAN 等）也要避让
	for (let a in as_list(extra)) {
		let m = match(trim('' + a), /^10\.([0-9]{1,3})\./);
		if (m)
			used[int(m[1])] = true;
	}
	for (let k = 8; k < 60; k++) {
		if (used[k] == null)
			return '10.' + k + '.0.1/24';
	}
	return '';
}

export function next_free_port(ifaces) {
	let max = 0;
	for (let iface in ifaces) {
		let p = iface.sec.listen_port ? int(iface.sec.listen_port) : 51820;
		if (p > max)
			max = p;
	}
	if (max <= 0)
		return '51820';
	if (max + 1 > 65535)
		return '';
	return '' + (max + 1);
}
