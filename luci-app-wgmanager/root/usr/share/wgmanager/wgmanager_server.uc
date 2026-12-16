#!/usr/bin/env ucode
// luci-app-wgmanager 服务器与实例：状态、设置、多实例增删
'use strict';

import {
	as_list, first_item, ip_only, client_expires, valid_cidr4, valid_cidr6, v6_expand, lower_hex,
	v6_host, v6_prefix4, subnet6_of, v6_client_addr, iface_v4, iface_v6, valid_iface_name,
	sanitize_name, valid_allowed_list, ip_in_subnet, parse_cidr_list, valid_subnet_list,
	cidr4_net, cidr_overlap, subnets_conflict, list_overlap, remote_subnets_of, hosts_of_allowed,
	conf_field, next_client_ip, next_client_ip6, v6_same_prefix, v6_host_free, ip_used,
	next_free_subnet, next_free_port
} from './wgmanager_lib.uc';
import {
	WG_IFACE, NET, META, FW, DEFAULT_ADDR, DEFAULT_PORT, run, uci_open, load_all, now_ts,
	iface_section, wireguard_ifaces, peers_of, peer_of, meta_server, secret_of, genkey, pubkey,
	server_pubkey, iface_ip, iface_ip6, wan_ip6, wan_ip, iface_cidrs, client_hosts, subnet_error,
	subnet_of, want_iface, flag_default_on
} from './wgmanager_store.uc';
import {
	snat_sync, apply_firewall, fw_section, fw_digest
} from './wgmanager_fw.uc';
import {
	respond, fail, pkg_version, read_args
} from './wgmanager_rpc.uc';

export function rpc_status(args) {
	let c = uci_open();
	let iface = iface_section(c, trim(want_iface(args)));
	if (iface == null)
		return { ok: true, exists: false, enabled: false, running: false, peers: [] };

	let runtime = {};
	let dump = trim(run('wg show ' + iface.name + ' dump'));
	if (length(dump)) {
		let lines = split(dump, '\n');
		for (let i = 1; i < length(lines); i++) {
			let f = split(lines[i], '\t');
			if (length(f) < 8)
				continue;
			runtime[f[0]] = {
				endpoint: f[2] == '(none)' ? '' : f[2],
				latest_handshake: int(f[4]),
				rx: int(f[5]),
				tx: int(f[6])
			};
		}
	}

	let peers = [];
	let now = now_ts();
	for (let p in peers_of(c, iface.name)) {
		let pub = p.sec.public_key ? p.sec.public_key : '';
		let rt = runtime[pub];
		let sc = secret_of(c, iface.name, pub);
		let hosts = client_hosts(p, sc);
		let leased = hosts.host4, leased6 = hosts.host6;
		let name = p.sec.description ? p.sec.description : 'peer-' + substr(pub, 0, 8);
		let exp = sc != null ? client_expires(sc.sec) : 0;
		push(peers, {
			pubkey: pub,
			name: name,
			address: leased,
			address6: leased6,
			disabled: p.sec.disabled == '1',
			handshake: rt != null ? rt.latest_handshake : 0,
			rx: rt != null ? rt.rx : 0,
			tx: rt != null ? rt.tx : 0,
			expires: exp,
			expired: exp > 0 && exp <= now,
			client_allowed_ips: sc != null && sc.sec.client_allowed_ips ? sc.sec.client_allowed_ips : '0.0.0.0/0',
			client_dns: sc != null && sc.sec.client_dns ? sc.sec.client_dns : '',
			client_mtu: sc != null && sc.sec.client_mtu ? sc.sec.client_mtu : '',
			remote_subnets: remote_subnets_of(p.sec.allowed_ips, leased, leased6)
		});
	}

	return {
		ok: true,
		exists: true,
		iface: iface.name,
		enabled: iface.sec.disabled != '1',
		running: length(dump) > 0,
		listen_port: iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT,
		address: iface_v4(iface),
		address6: iface_v6(iface),
		server_pubkey: server_pubkey(c, iface),
		peers: peers
	};
}

export function rpc_get_config(args) {
	let want = trim(want_iface(args));
	let c = uci_open();
	let iface = iface_section(c, want);
	let m = meta_server(c, iface != null ? iface.name : want);
	let ms = m != null ? m.sec : {};
	let addr = iface != null ? iface_v4(iface) : '';
	let addr6 = iface != null ? iface_v6(iface) : '';
	let mtu = '';
	if (iface != null && iface.sec.mtu)
		mtu = iface.sec.mtu;
	return {
		ok: true,
		exists: iface != null,
		interface: iface != null ? iface.name : (length(want) ? want : WG_IFACE),
		listen_port: iface != null && iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT,
		address: length(addr) ? addr : DEFAULT_ADDR,
		address6: addr6,
		subnet: length(addr) ? subnet_of(addr) : '',
		subnet6: subnet6_of(addr6),
		dns: ms.dns ? ms.dns : '1.1.1.1',
		endpoint: ms.endpoint ? ms.endpoint : '',
		nat: flag_default_on(m, 'nat'),
		allow_router: flag_default_on(m, 'allow_router'),
		isolate_clients: ms.isolate_clients == '1',
		mtu: mtu,
		lan_cidrs: iface_cidrs('lan'),
		version: pkg_version(),
		enabled: iface != null && iface.sec.disabled != '1'
	};
}

export function rpc_save_server(args) {
	let d = args;
	if (args != null && type(args.data) == 'object')
		d = args.data;
	if (type(d) != 'object')
		fail('参数无效');

	let port = d.listen_port != null ? trim('' + d.listen_port) : DEFAULT_PORT;
	if (!length(port))
		port = DEFAULT_PORT;
	if (!match(port, /^[0-9]+$/) || int(port) < 1 || int(port) > 65535)
		fail('监听端口无效');

	let addr = d.address != null ? trim('' + d.address) : DEFAULT_ADDR;
	if (!valid_cidr4(addr))
		fail('隧道地址需为 CIDR 格式，例如 10.8.0.1/24');
	let p4 = split(addr, '/');
	if (int(p4[1]) != 24)
		fail('IPv4 隧道地址目前仅支持 /24 前缀');

	let addr6 = d.address6 != null ? trim('' + d.address6) : '';
	if (length(addr6)) {
		if (!valid_cidr6(addr6))
			fail('IPv6 隧道地址需为 CIDR 格式，例如 fd00:8::1/64');
		let p6 = split(addr6, '/');
		if (int(p6[1]) != 64)
			fail('IPv6 隧道地址目前仅支持 /64 前缀');
		if (length(v6_expand(p6[0])) != 8)
			fail('IPv6 隧道地址无效');
	}

	let dns = d.dns != null ? trim('' + d.dns) : '';
	let endpoint = d.endpoint != null ? trim('' + d.endpoint) : '';
	let mtu = d.mtu != null ? trim('' + d.mtu) : '';
	if (length(mtu) && (!match(mtu, /^[0-9]+$/) || int(mtu) < 576 || int(mtu) > 1500))
		fail('MTU 需在 576-1500 之间');
	let enabled = d.enabled == true || d.enabled == 1 || d.enabled == '1';
	let nat = d.nat == null ? true : (d.nat == true || d.nat == 1 || d.nat == '1');
	let allow_router = d.allow_router == null ? true : (d.allow_router == true || d.allow_router == 1 || d.allow_router == '1');
	let isolate = d.isolate_clients == true || d.isolate_clients == 1 || d.isolate_clients == '1';

	let want = d.iface != null ? trim('' + d.iface) : '';
	if (length(want) && !valid_iface_name(want))
		fail('实例名只能包含字母、数字和下划线，最长 15 个字符');

	let c = uci_open();
	let iface = iface_section(c, want);
	let name = iface != null ? iface.name : (length(want) ? want : WG_IFACE);
	if (c.get(NET, name) == null) {
		c.set(NET, name, 'interface');
	}
	else {
		let proto = c.get(NET, name, 'proto');
		if (type(proto) == 'string' && length(proto) && proto != 'wireguard')
			fail('接口 ' + name + ' 已存在且不是 WireGuard 接口');
	}
	c.set(NET, name, 'proto', 'wireguard');
	let key = c.get(NET, name, 'private_key');
	if (type(key) != 'string' || !length(key)) {
		let k = genkey();
		if (!length(k))
			fail('生成密钥失败（wireguard-tools 不可用）');
		c.set(NET, name, 'private_key', k);
	}

	// 已有客户端时不允许改隧道网段：已分配的地址、对端路由与 NAT 规则都会失配
	if (iface != null && length(peers_of(c, name))) {
		let old4 = subnet_of(iface_v4(iface));
		let new4 = subnet_of(addr);
		if (length(old4) && old4 != new4)
			fail('已有客户端时不能修改 IPv4 隧道网段，请先删除全部客户端或新建实例');
		let old6 = subnet6_of(iface_v6(iface));
		let new6 = subnet6_of(addr6);
		if (old6 != new6)
			fail('已有客户端时不能修改 IPv6 隧道网段，请先删除全部客户端或新建实例');
	}

	c.set(NET, name, 'listen_port', port);
	c.set(NET, name, 'addresses', length(addr6) ? [ addr, addr6 ] : [ addr ]);
	if (length(mtu))
		c.set(NET, name, 'mtu', mtu);
	else
		c.set(NET, name, 'mtu', '');
	if (enabled)
		c.set(NET, name, 'disabled', '');
	else
		c.set(NET, name, 'disabled', '1');

	snat_sync(name, subnet_of(addr), subnet6_of(addr6), enabled && nat, enabled && isolate);

	let m = meta_server(c, name);
	let msid = m != null ? m.name : (name == WG_IFACE ? 'server' : 'server_' + name);
	c.set(META, msid, 'server');
	c.set(META, msid, 'interface', name);
	c.set(META, msid, 'dns', dns);
	c.set(META, msid, 'endpoint', endpoint);
	c.set(META, msid, 'nat', nat ? '1' : '0');
	c.set(META, msid, 'allow_router', allow_router ? '1' : '0');
	c.set(META, msid, 'isolate_clients', isolate ? '1' : '0');

	apply_firewall(c, name, enabled, port, allow_router);

	c.commit(NET);
	c.commit(META);
	c.commit(FW);

	run('ifup ' + name);
	run('fw4 reload');
	respond({ ok: true, interface: name });
}

export function rpc_list_instances() {
	let c = uci_open();
	let res = [];
	let cur = iface_section(c);
	for (let iface in wireguard_ifaces(c)) {
		let dump = trim(run('wg show ' + iface.name + ' dump'));
		push(res, {
			name: iface.name,
			address: iface_v4(iface),
			address6: iface_v6(iface),
			listen_port: iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT,
			peers: length(peers_of(c, iface.name)),
			enabled: iface.sec.disabled != '1',
			running: length(dump) > 0,
			managed: meta_server(c, iface.name) != null
		});
	}
	return { ok: true, current: cur != null ? cur.name : '', instances: res };
}

export function rpc_create_instance(args) {
	let name = args != null && type(args.name) == 'string' ? trim(args.name) : '';
	if (!valid_iface_name(name))
		fail('实例名只能包含字母、数字和下划线，最长 15 个字符');

	let c = uci_open();
	if (c.get(NET, name) != null)
		fail('接口 ' + name + ' 已存在');

	// 分配网段时避让已有实例与 LAN 网段，避免路由/NAT 互相覆盖
	let addr = next_free_subnet(wireguard_ifaces(c), iface_cidrs('lan'));
	if (!length(addr))
		fail('可用隧道网段已用尽');
	let port = next_free_port(wireguard_ifaces(c));
	if (!length(port))
		fail('可用监听端口已用尽');

	let priv = genkey();
	if (!length(priv))
		fail('生成密钥失败（wireguard-tools 不可用）');

	c.set(NET, name, 'interface');
	c.set(NET, name, 'proto', 'wireguard');
	c.set(NET, name, 'private_key', priv);
	c.set(NET, name, 'listen_port', port);
	c.set(NET, name, 'addresses', [ addr ]);

	let msid = name == WG_IFACE ? 'server' : 'server_' + name;
	c.set(META, msid, 'server');
	c.set(META, msid, 'interface', name);
	c.set(META, msid, 'dns', '');
	c.set(META, msid, 'endpoint', '');
	c.set(META, msid, 'nat', '1');
	c.set(META, msid, 'allow_router', '1');
	c.set(META, msid, 'isolate_clients', '0');

	// 新建实例即建好防火墙区域、放行规则与 NAT，不等用户点保存
	apply_firewall(c, name, true, port, true);
	snat_sync(name, subnet_of(addr), '', true, false);

	c.commit(NET);
	c.commit(META);
	c.commit(FW);
	run('ifup ' + name);
	run('fw4 reload');

	respond({ ok: true, interface: name, address: addr, listen_port: port });
}

export function rpc_delete_instance(args) {
	let name = want_iface(args);
	if (!length(name))
		fail('缺少实例名');
	if (!valid_iface_name(name))
		fail('实例名无效');

	let c = uci_open();
	if (iface_section(c, name) == null)
		fail('实例 ' + name + ' 不存在');

	let pubs = {};
	for (let p in peers_of(c, name)) {
		let pub = p.sec.public_key ? p.sec.public_key : '';
		if (length(pub))
			pubs[pub] = true;
		try {
			c.delete(NET, p.name);
		} catch (e) {}
	}
	try {
		c.delete(NET, name);
	} catch (e) {}

	let m = meta_server(c, name);
	if (m != null) {
		try {
			c.delete(META, m.name);
		} catch (e) {}
	}
	for (let sname, s in load_all(c, META)) {
		if (type(s) != 'object' || s['.type'] != 'client')
			continue;
		let pub = s.public_key ? s.public_key : '';
		let owner = s.interface ? s.interface : '';
		if (owner != name && !pubs[pub])
			continue;
		try {
			c.delete(META, sname);
		} catch (e) {}
	}

	let ids = [
		'wgmanager_rule_' + name,
		'wgmanager_zone_' + name,
		'wgmanager_fwd_wan_' + name,
		'wgmanager_fwd_lan_' + name,
		'wgmanager_fwd_lan2wg_' + name
	];
	if (name == WG_IFACE)
		push(ids, 'wgmanager_rule', 'wgmanager_zone', 'wgmanager_fwd_wan', 'wgmanager_fwd_lan',
			'wgmanager_fwd_lan2wg');
	for (let sname in ids) {
		try {
			c.delete(FW, sname);
		} catch (e) {}
	}

	c.commit(NET);
	c.commit(META);
	c.commit(FW);

	snat_sync(name, '', '', false, false);

	run('ifdown ' + name);
	run('/etc/init.d/network reload');
	run('fw4 reload');

	respond({ ok: true, interface: name });
}

// ---- 配置自检 ----
