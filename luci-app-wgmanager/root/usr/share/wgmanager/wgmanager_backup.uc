#!/usr/bin/env ucode
// luci-app-wgmanager 备份与恢复：整实例导出、校验后恢复
'use strict';

import {
	as_list, first_item, ip_only, client_expires, valid_cidr4, valid_cidr6, v6_expand, lower_hex,
	v6_host, v6_prefix4, subnet6_of, v6_client_addr, iface_v4, iface_v6, valid_iface_name,
	sanitize_name, valid_allowed_list, ip_in_subnet, parse_cidr_list, valid_subnet_list,
	cidr4_net, cidr_overlap, subnets_conflict, list_overlap, remote_subnets_of, hosts_of_allowed,
	conf_field, next_client_ip, next_client_ip6, v6_same_prefix, v6_host_free, ip_used,
	next_free_subnet, next_free_port,
	peer_allowed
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

export function rpc_export_backup(args) {
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('服务器未配置，暂无可备份的内容');
	let m = meta_server(c, iface.name);
	let ms = m != null ? m.sec : {};
	let clients = [];
	for (let p in peers_of(c, iface.name)) {
		let pub = p.sec.public_key ? p.sec.public_key : '';
		let s = secret_of(c, iface.name, pub);
		let hosts = client_hosts(p, s);
		let cip = hosts.host4, cip6 = hosts.host6;
		push(clients, {
			name: p.sec.description ? p.sec.description : '',
			public_key: pub,
			private_key: s != null && s.sec.private_key ? s.sec.private_key : '',
			preshared_key: p.sec.preshared_key ? p.sec.preshared_key : '',
			address: cip,
			address6: cip6,
			expires: s != null ? client_expires(s.sec) : 0,
			client_allowed_ips: s != null && s.sec.client_allowed_ips ? s.sec.client_allowed_ips : '0.0.0.0/0',
			client_dns: s != null && s.sec.client_dns ? s.sec.client_dns : '',
			client_mtu: s != null && s.sec.client_mtu ? s.sec.client_mtu : '',
			remote_subnets: remote_subnets_of(p.sec.allowed_ips, cip, cip6),
			disabled: p.sec.disabled == '1'
		});
	}
	let addr4x = iface_v4(iface);
	let addr6x = iface_v6(iface);
	respond({
		ok: true,
		backup: {
			version: 1,
			server: {
				interface: iface.name,
				private_key: iface.sec.private_key ? iface.sec.private_key : '',
				listen_port: iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT,
				address: length(addr4x) ? addr4x : DEFAULT_ADDR,
				address6: addr6x,
				mtu: iface.sec.mtu ? iface.sec.mtu : '',
				disabled: iface.sec.disabled == '1',
				dns: ms.dns ? ms.dns : '',
				endpoint: ms.endpoint ? ms.endpoint : '',
				nat: flag_default_on(m, 'nat'),
				allow_router: flag_default_on(m, 'allow_router'),
				isolate_clients: ms.isolate_clients == '1'
			},
			clients: clients
		}
	});
}

function clear_clients(c, iface_name) {
	let pubs = {};
	for (let p in peers_of(c, iface_name)) {
		let pub = p.sec.public_key ? p.sec.public_key : '';
		if (length(pub))
			pubs[pub] = true;
		try {
			c.delete(NET, p.name);
		} catch (e) {}
	}
	let all = load_all(c, META);
	for (let sname, s in all) {
		if (type(s) != 'object' || s['.type'] != 'client')
			continue;
		let pub = s.public_key ? s.public_key : '';
		if (!pubs[pub])
			continue;
		try {
			c.delete(META, sname);
		} catch (e) {}
	}
}

export function rpc_import_backup(args) {
	let raw = args != null && type(args.data) == 'string' ? args.data : '';
	if (!length(trim(raw)))
		fail('备份内容为空');
	let bk;
	try {
		bk = json(raw);
	} catch (e) {
		fail('备份内容不是合法的 JSON');
	}
	if (type(bk) != 'object' || type(bk.server) != 'object')
		fail('备份格式不正确：缺少 server 段');

	let sv = bk.server;
	let priv = sv.private_key != null ? trim('' + sv.private_key) : '';
	if (!match(priv, /^[A-Za-z0-9+\/]{43}=$/))
		fail('备份中的服务器私钥无效');
	let port = sv.listen_port != null ? trim('' + sv.listen_port) : DEFAULT_PORT;
	if (!length(port))
		port = DEFAULT_PORT;
	if (!match(port, /^[0-9]+$/) || int(port) < 1 || int(port) > 65535)
		fail('备份中的监听端口无效');
	let addr = sv.address != null ? trim('' + sv.address) : DEFAULT_ADDR;
	if (!valid_cidr4(addr))
		fail('备份中的隧道地址无效');
	let p4b = split(addr, '/');
	if (int(p4b[1]) != 24)
		fail('备份中的 IPv4 隧道地址仅支持 /24 前缀');
	let addr6b = sv.address6 != null ? trim('' + sv.address6) : '';
	if (length(addr6b)) {
		if (!valid_cidr6(addr6b))
			fail('备份中的 IPv6 隧道地址无效');
		let p6b = split(addr6b, '/');
		if (int(p6b[1]) != 64)
			fail('备份中的 IPv6 隧道地址仅支持 /64 前缀');
		if (length(v6_expand(p6b[0])) != 8)
			fail('备份中的 IPv6 隧道地址无效');
	}
	let mtu = sv.mtu != null ? trim('' + sv.mtu) : '';
	if (length(mtu) && (!match(mtu, /^[0-9]+$/) || int(mtu) < 576 || int(mtu) > 1500))
		fail('备份中的 MTU 无效');
	let enabled = !(sv.disabled == true || sv.disabled == '1' || sv.disabled == 1);
	let nat = sv.nat == null ? true : (sv.nat == true || sv.nat == '1' || sv.nat == 1);
	let allow_router = sv.allow_router == null ? true : (sv.allow_router == true || sv.allow_router == '1' || sv.allow_router == 1);
	let isolate = sv.isolate_clients == true || sv.isolate_clients == '1' || sv.isolate_clients == 1;
	let dns = sv.dns != null ? trim('' + sv.dns) : '';
	let endpoint = sv.endpoint != null ? trim('' + sv.endpoint) : '';

	let want = want_iface(args);
	if (length(want) && !valid_iface_name(want))
		fail('实例名只能包含字母、数字和下划线，最长 15 个字符');

	let c = uci_open();
	let iface = iface_section(c, want);
	let name = iface != null ? iface.name : (length(want) ? want : WG_IFACE);
	if (c.get(NET, name) == null) {
		c.set(NET, name, 'interface');
		c.set(NET, name, 'proto', 'wireguard');
	}
	else {
		let cproto = c.get(NET, name, 'proto');
		if (type(cproto) == 'string' && length(cproto) && cproto != 'wireguard')
			fail('接口 ' + name + ' 已存在且不是 WireGuard 接口');
	}
	clear_clients(c, name);

	c.set(NET, name, 'proto', 'wireguard');
	c.set(NET, name, 'private_key', priv);
	c.set(NET, name, 'listen_port', port);
	c.set(NET, name, 'addresses', length(addr6b) ? [ addr, addr6b ] : [ addr ]);
	c.set(NET, name, 'mtu', length(mtu) ? mtu : '');
	c.set(NET, name, 'disabled', enabled ? '' : '1');

	let m = meta_server(c, name);
	let msid = m != null ? m.name : (name == WG_IFACE ? 'server' : 'server_' + name);
	c.set(META, msid, 'server');
	c.set(META, msid, 'interface', name);
	c.set(META, msid, 'dns', dns);
	c.set(META, msid, 'endpoint', endpoint);
	c.set(META, msid, 'nat', nat ? '1' : '0');
	c.set(META, msid, 'allow_router', allow_router ? '1' : '0');
	c.set(META, msid, 'isolate_clients', isolate ? '1' : '0');

	let clients = type(bk.clients) == 'array' ? bk.clients : [];
	let count = 0;
	let now = now_ts();
	let used = [];
	let seen_pub = {}, seen_addr = {}, seen_addr6 = {};
	let server4 = ip_only(addr);
	let server6 = v6_host(addr6b);
	let iface_ref = { name: name, sec: { addresses: length(addr6b) ? [ addr, addr6b ] : [ addr ] } };
	for (let cl in clients) {
		if (type(cl) != 'object')
			continue;
		let cpriv = cl.private_key != null ? trim('' + cl.private_key) : '';
		let cpk = cl.public_key != null ? trim('' + cl.public_key) : '';
		if (match(cpriv, /^[A-Za-z0-9+\/]{43}=$/))
			cpk = pubkey(cpriv);
		if (!match(cpk, /^[A-Za-z0-9+\/]{43}=$/))
			continue;
		let cip = cl.address != null ? ip_only(trim('' + cl.address)) : '';
		if (!length(cip))
			continue;
		let cip6 = '';
		if (cl.address6 != null) {
			let t6 = trim('' + cl.address6);
			let h6 = v6_host(t6);
			if (length(h6))
				cip6 = v6_client_addr(t6, h6);
		}
		let cpsk = cl.preshared_key != null ? trim('' + cl.preshared_key) : '';
		if (length(cpsk) && !match(cpsk, /^[A-Za-z0-9+\/]{43}=$/))
			cpsk = '';
		let cname = sanitize_name(cl.name);
		if (!length(cname))
			cname = 'restored-' + (count + 1);
		let cips = cl.client_allowed_ips != null ? trim('' + cl.client_allowed_ips) : '';
		if (!valid_allowed_list(cips))
			cips = '0.0.0.0/0';
		let cdns = cl.client_dns != null ? trim('' + cl.client_dns) : '';
		let cmtu = cl.client_mtu != null ? trim('' + cl.client_mtu) : '';
		if (length(cmtu) && (!match(cmtu, /^[0-9]+$/) || int(cmtu) < 576 || int(cmtu) > 1500))
			fail('客户端 ' + cname + '：备份中的 MTU 无效');
		let cexp = 0;
		if (cl.expires != null && match('' + cl.expires, /^[0-9]+$/))
			cexp = int(cl.expires);
		let cdis = cl.disabled == true || cl.disabled == '1' || cl.disabled == 1;
		let cremote = cl.remote_subnets != null ? trim('' + cl.remote_subnets) : '';

		// 备份内容同样要做校验：地址越界/重复、公钥重复都说明备份已损坏
		if (seen_pub[cpk] != null)
			fail('客户端 ' + cname + '：公钥与其他客户端重复');
		seen_pub[cpk] = true;
		if (!ip_in_subnet(cip, addr))
			fail('客户端 ' + cname + '：地址 ' + cip + ' 不在隧道网段 ' + addr + ' 内');
		if (length(server4) && cip == server4)
			fail('客户端 ' + cname + '：地址 ' + cip + ' 与服务器地址冲突');
		if (seen_addr[cip] != null)
			fail('客户端 ' + cname + '：地址 ' + cip + ' 与其他客户端重复');
		seen_addr[cip] = true;
		if (length(cip6)) {
			if (!length(addr6b))
				cip6 = '';
			else if (!v6_same_prefix(cip6, addr6b))
				fail('客户端 ' + cname + '：IPv6 地址前缀与隧道网段 ' + addr6b + ' 不一致');
			else {
				let h6 = v6_host(cip6);
				if (length(server6) && h6 == server6)
					fail('客户端 ' + cname + '：IPv6 地址与服务器地址冲突');
				if (seen_addr6[h6] != null)
					fail('客户端 ' + cname + '：IPv6 地址与其他客户端重复');
				seen_addr6[h6] = true;
				cip6 = v6_client_addr(addr6b, h6);
			}
		}

		let cerr = subnet_error(c, iface_ref, cremote, '', used, true);
		if (length(cerr))
			fail('客户端 ' + cname + '：' + cerr);

		let sid = c.add(NET, 'wireguard_' + name);
		if (type(sid) != 'string' || !length(sid))
			fail('恢复客户端失败');
		c.set(NET, sid, 'description', cname);
		c.set(NET, sid, 'public_key', cpk);
		c.set(NET, sid, 'allowed_ips', peer_allowed(cip, cip6, cremote));
		c.set(NET, sid, 'route_allowed_ips', '1');
		c.set(NET, sid, 'persistent_keepalive', '25');
		if (length(cpsk))
			c.set(NET, sid, 'preshared_key', cpsk);
		if (cdis || (cexp > 0 && cexp <= now))
			c.set(NET, sid, 'disabled', '1');

		let secret = 'c_' + replace(cpk, /[^A-Za-z0-9]/g, '');
		c.set(META, secret, 'client');
		c.set(META, secret, 'interface', name);
		c.set(META, secret, 'name', cname);
		c.set(META, secret, 'public_key', cpk);
		c.set(META, secret, 'private_key', cpriv);
		c.set(META, secret, 'address', cip);
		if (length(cip6))
			c.set(META, secret, 'address6', cip6);
		c.set(META, secret, 'client_allowed_ips', cips);
		if (length(cdns))
			c.set(META, secret, 'client_dns', cdns);
		if (length(cmtu))
			c.set(META, secret, 'client_mtu', cmtu);
		else
			c.set(META, secret, 'client_mtu', '');
		if (cexp > 0)
			c.set(META, secret, 'expires', '' + cexp);
		if (length(cpsk))
			c.set(META, secret, 'preshared_key', cpsk);
		if (length(cremote))
			push(used, cremote);
		count++;
	}

	apply_firewall(c, name, enabled, port, allow_router);
	snat_sync(name, subnet_of(addr), subnet6_of(addr6b), enabled && nat, enabled && isolate);

	c.commit(NET);
	c.commit(META);
	c.commit(FW);

	run('ifup ' + name);
	run('fw4 reload');

	respond({ ok: true, clients: count });
}
