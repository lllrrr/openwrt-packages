#!/usr/bin/env ucode
// luci-app-wgmanager 共享层：uci 读写、实例/peer 与密钥元数据、网段判断
'use strict';

import * as fs from 'fs';
import { cursor } from 'uci';
import {
	as_list, first_item, ip_only, client_expires, valid_cidr4, valid_cidr6, v6_expand, lower_hex,
	v6_host, v6_prefix4, subnet6_of, v6_client_addr, iface_v4, iface_v6, valid_iface_name,
	sanitize_name, valid_allowed_list, ip_in_subnet, parse_cidr_list, valid_subnet_list,
	cidr4_net, cidr_overlap, subnets_conflict, list_overlap, remote_subnets_of, hosts_of_allowed,
	conf_field, next_client_ip, next_client_ip6, v6_same_prefix, v6_host_free, ip_used,
	next_free_subnet, next_free_port
} from './wgmanager_lib.uc';

// 与配置结构相关的常量集中在这里，其他模块统一 import，避免各写一份
export const WG_IFACE = 'wg0';
export const NET = 'network';
export const META = 'wgmanager';
export const FW = 'firewall';
export const DEFAULT_ADDR = '10.8.0.1/24';
export const DEFAULT_PORT = '51820';

export function run(cmd) {
	let p = fs.popen(cmd + ' 2>/dev/null', 'r');
	if (p == null)
		return '';
	let out = '', chunk;
	while (true) {
		chunk = p.read(65536);
		if (chunk == null)
			break;
		if (!length(chunk))
			break;
		out += chunk;
	}
	p.close();
	return out;
}

export function uci_open() {
	let c = cursor();
	c.load(NET);
	c.load(FW);
	if (fs.stat('/etc/config/' + META) == null) {
		try {
			fs.writefile('/etc/config/' + META, '');
		} catch (e) {}
	}
	c.load(META);
	return c;
}

export function load_all(c, conf) {
	let all = c.get_all(conf);
	return type(all) == 'object' ? all : {};
}

export function now_ts() {
	let t = trim(run('date +%s'));
	return length(t) ? int(t) : 0;
}

export function iface_section(c, want) {
	let all = load_all(c, NET);
	let fallback = null;
	for (let name, s in all) {
		if (type(s) != 'object' || s['.type'] != 'interface')
			continue;
		if (!valid_iface_name(name))
			continue;
		if (length(want)) {
			if (name == want && s.proto == 'wireguard')
				return { name: name, sec: s };
			continue;
		}
		if (name == WG_IFACE)
			return { name: name, sec: s };
		if (s.proto == 'wireguard' && fallback == null)
			fallback = { name: name, sec: s };
	}
	return length(want) ? null : fallback;
}

export function wireguard_ifaces(c) {
	let all = load_all(c, NET);
	let res = [];
	for (let name, s in all) {
		if (type(s) == 'object' && s['.type'] == 'interface' && s.proto == 'wireguard' && valid_iface_name(name))
			push(res, { name: name, sec: s });
	}
	return res;
}

export function peers_of(c, iface) {
	let all = load_all(c, NET);
	let res = [];
	for (let name, s in all) {
		if (type(s) == 'object' && s['.type'] == 'wireguard_' + iface)
			push(res, { name: name, sec: s });
	}
	return res;
}

export function peer_of(c, iface, pub) {
	for (let p in peers_of(c, iface)) {
		if (p.sec.public_key == pub)
			return p;
	}
	return null;
}

export function meta_server(c, iface) {
	let all = load_all(c, META);
	let sole = null, count = 0;
	for (let name, s in all) {
		if (type(s) != 'object' || s['.type'] != 'server')
			continue;
		count++;
		sole = { name: name, sec: s };
		if (length(iface) && s.interface == iface)
			return { name: name, sec: s };
	}
	if (!length(iface) && count == 1)
		return sole;
	return null;
}

// 默认开启的开关项（NAT、允许访问路由器）：字段未写入按开启处理，仅显式 '0' 视为关闭
export function flag_default_on(m, key) {
	return m == null || m.sec[key] != '0';
}

export function secret_of(c, iface, pub) {
	let all = load_all(c, META);
	for (let name, s in all) {
		if (type(s) != 'object' || s['.type'] != 'client' || s.public_key != pub)
			continue;
		let owner = s.interface ? s.interface : '';
		if (length(owner) && length(iface) && owner != iface)
			continue;
		return { name: name, sec: s };
	}
	return null;
}

export function genkey() {
	return trim(run('wg genkey'));
}

export function pubkey(priv) {
	if (type(priv) != 'string' || !match(trim(priv), /^[A-Za-z0-9+\/]{43}=$/))
		return '';
	return trim(run("printf '%s' '" + trim(priv) + "' | wg pubkey"));
}

// 服务端公钥缓存：私钥不变就不必每次 status 都 fork wg pubkey
export function server_pubkey(c, iface) {
	let priv = iface.sec.private_key ? iface.sec.private_key : '';
	if (!length(priv))
		return '';
	let fp = substr(priv, 0, 6) + ':' + length(priv) + ':' + substr(priv, length(priv) - 6);
	let m = meta_server(c, iface.name);
	if (m != null && m.sec.pub_fp == fp && m.sec.pub_key && length(m.sec.pub_key))
		return m.sec.pub_key;
	let pub = pubkey(priv);
	if (m != null && length(pub)) {
		try {
			c.set(META, m.name, 'pub_fp', fp);
			c.set(META, m.name, 'pub_key', pub);
			c.commit(META);
		} catch (e) {}
	}
	return pub;
}

export function iface_ip(name) {
	let out = run('ubus call network.interface.' + name + ' status');
	if (!length(out))
		return '';
	let j;
	try {
		j = json(out);
	} catch (e) {
		return '';
	}
	let a = j['ipv4-address'];
	if (type(a) == 'array' && length(a) && type(a[0]) == 'object')
		return a[0].address ? a[0].address : '';
	return '';
}

export function iface_ip6(name) {
	let out = run('ubus call network.interface.' + name + ' status');
	if (!length(out))
		return '';
	let j;
	try {
		j = json(out);
	} catch (e) {
		return '';
	}
	let a = j['ipv6-address'];
	if (type(a) == 'array') {
		for (let e in a) {
			if (type(e) != 'object' || !e.address)
				continue;
			let ip = e.address;
			if (substr(ip, 0, 4) == 'fe80')
				continue;
			return ip;
		}
	}
	return '';
}

export function wan_ip6() {
	let ip = iface_ip6('wan6');
	if (!length(ip))
		ip = iface_ip6('wan');
	return ip;
}

export function wan_ip() {
	let ip = iface_ip('wan');
	if (!length(ip))
		ip = iface_ip('lan');
	return ip;
}

// 取接口当前地址（带前缀），用于判断客户端侧子网是否与本机网段冲突
let cidr_cache = {};

export function iface_cidrs(name) {
	if (cidr_cache[name] != null)
		return cidr_cache[name];
	let out = [];
	let raw = run('ubus call network.interface.' + name + ' status');
	if (!length(raw)) {
		cidr_cache[name] = out;
		return out;
	}
	let j;
	try {
		j = json(raw);
	} catch (e) {
		cidr_cache[name] = out;
		return out;
	}
	for (let a in j['ipv4-address'] || []) {
		if (type(a) == 'object' && a.address)
			push(out, a.address + '/' + (a.mask != null ? a.mask : '32'));
	}
	for (let a in j['ipv6-address'] || []) {
		if (type(a) != 'object' || !a.address)
			continue;
		if (substr(a.address, 0, 4) == 'fe80')
			continue;
		push(out, a.address + '/' + (a.mask != null ? a.mask : '128'));
	}
	cidr_cache[name] = out;
	return out;
}

// 客户端自身的隧道地址：以 peer allowed_ips 为准，缺失时回退元数据
export function client_hosts(p, s) {
	return hosts_of_allowed(p != null ? p.sec.allowed_ips : [],
		s != null && s.sec.address ? s.sec.address : '',
		s != null && s.sec.address6 ? s.sec.address6 : '');
}

// 校验客户端侧子网：格式、内部重叠、本机隧道/LAN 网段、其他客户端已声明的网段
export function subnet_error(c, iface, raw, exclude_pub, extra, skip_peers) {
	let list = parse_cidr_list(raw);
	if (!length(list))
		return '';
	if (!valid_subnet_list(raw))
		return '客户端侧子网格式无效，例如 192.168.10.0/24,fd00:10::/64';
	if (list_overlap(list))
		return '客户端侧子网之间存在重叠';
	let local = [];
	for (let a in [ iface_v4(iface), iface_v6(iface) ]) {
		if (length(a))
			push(local, a);
	}
	for (let a in iface_cidrs('lan'))
		push(local, a);
	if (subnets_conflict(list, local))
		return '客户端侧子网与本机隧道网段或 LAN 网段冲突';
	if (!skip_peers) {
		for (let p in peers_of(c, iface.name)) {
			let pub = p.sec.public_key ? p.sec.public_key : '';
			if (length(exclude_pub) && pub == exclude_pub)
				continue;
			let h = client_hosts(p, secret_of(c, iface.name, pub));
			let other = parse_cidr_list(remote_subnets_of(p.sec.allowed_ips, h.host4, h.host6));
			if (subnets_conflict(list, other))
				return '客户端侧子网与其他客户端声明的网段冲突';
		}
	}
	for (let e in as_list(extra)) {
		if (subnets_conflict(list, parse_cidr_list(e)))
			return '客户端侧子网与其他客户端声明的网段冲突';
	}
	return '';
}

export function subnet_of(cidr) {
	if (!valid_cidr4(cidr) && !valid_cidr6(cidr))
		return '';
	let out = run('ipcalc.sh ' + cidr);
	let m = match(out, /NETWORK=([0-9.]+)/);
	let p = match(cidr, /\/([0-9]{1,2})$/);
	if (!m || !p)
		return '';
	return m[1] + '/' + p[1];
}

export function want_iface(args) {
	return args != null && type(args.iface) == 'string' ? trim(args.iface) : '';
}
