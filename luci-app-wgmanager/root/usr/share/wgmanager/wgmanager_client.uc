#!/usr/bin/env ucode
// luci-app-wgmanager 客户端：增删改、启停、配置导入导出、到期检查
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
	subnet_of, want_iface
} from './wgmanager_store.uc';
import {
	snat_sync, apply_firewall, fw_section, fw_digest
} from './wgmanager_fw.uc';
import {
	apply_add, apply_update, apply_remove
} from './wgmanager_apply.uc';
import {
	respond, fail, pkg_version, read_args
} from './wgmanager_rpc.uc';


// 运行态下发：优先单 peer 增量（不影响其他在线客户端），未运行或失败时才 ifup
function apply_runtime(iface, op, pub, allowed, old_allowed, psk) {
	let ok;
	if (op == 'remove')
		ok = apply_remove(iface, pub, old_allowed);
	else if (length(join(',', as_list(old_allowed))))
		ok = apply_update(iface, pub, allowed, old_allowed, psk);
	else
		ok = apply_add(iface, pub, allowed, psk);
	if (!ok)
		run('ifup ' + iface.name);
}


function build_client_conf(c, iface_name, pub) {
	let iface = iface_section(c, iface_name);
	let s = secret_of(c, iface_name, pub);
	if (iface == null || s == null)
		return '';
	let m = meta_server(c, iface_name);
	let dns = m != null ? (m.sec.dns ? m.sec.dns : '') : '';
	if (s.sec.client_dns && length(s.sec.client_dns))
		dns = s.sec.client_dns;
	let allowed = '0.0.0.0/0';
	if (s.sec.client_allowed_ips && length(s.sec.client_allowed_ips))
		allowed = s.sec.client_allowed_ips;
	let endpoint = m != null ? (m.sec.endpoint ? m.sec.endpoint : '') : '';
	let port = iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT;
	if (!length(endpoint)) {
		endpoint = wan_ip();
		if (!length(endpoint))
			endpoint = wan_ip6();
	}
	if (length(endpoint) && index(endpoint, ':') >= 0 && substr(endpoint, 0, 1) != '[')
		endpoint = '[' + endpoint + ']';
	let server_pub = server_pubkey(c, iface);
	let hosts = client_hosts(peer_of(c, iface_name, pub), s);
	let lines = [];
	push(lines, '[Interface]');
	push(lines, 'PrivateKey = ' + (s.sec.private_key ? s.sec.private_key : ''));
	let addr_line = length(hosts.host4) ? hosts.host4 + '/32' : '';
	if (length(hosts.host6))
		addr_line += (length(addr_line) ? ', ' : '') + hosts.host6 + '/128';
	push(lines, 'Address = ' + addr_line);
	if (length(dns))
		push(lines, 'DNS = ' + dns);
	let cmtu = s.sec.client_mtu ? trim('' + s.sec.client_mtu) : '';
	if (length(cmtu))
		push(lines, 'MTU = ' + cmtu);
	push(lines, '');
	push(lines, '[Peer]');
	push(lines, 'PublicKey = ' + server_pub);
	if (s.sec.preshared_key && length(s.sec.preshared_key))
		push(lines, 'PresharedKey = ' + s.sec.preshared_key);
	if (length(endpoint))
		push(lines, 'Endpoint = ' + endpoint + ':' + port);
	push(lines, 'AllowedIPs = ' + allowed);
	push(lines, 'PersistentKeepalive = 25');
	return join('\n', lines) + '\n';
}

export function rpc_add_client(args) {
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('请先在页面上保存服务器配置');

	let peers = peers_of(c, iface.name);
	let ip = next_client_ip(iface, peers);
	if (!length(ip))
		fail('地址池已满（最多 253 个客户端）');
	let ip6 = '';
	if (length(iface_v6(iface))) {
		ip6 = next_client_ip6(iface, peers);
		if (!length(ip6))
			fail('IPv6 地址池已用尽');
	}

	let priv = genkey();
	let pub = pubkey(priv);
	if (!length(priv) || !length(pub))
		fail('生成客户端密钥失败');

	let psk = trim(run('wg genpsk'));
	let name = sanitize_name(args != null ? args.name : '');
	if (!length(name))
		name = 'client-' + ip;

	let remote = trim(args != null && args.remote_subnets != null ? '' + args.remote_subnets : '');
	let err = subnet_error(c, iface, remote, '', '', false);
	if (length(err))
		fail(err);

	let ips = trim(args != null && args.allowed_ips != null ? '' + args.allowed_ips : '');
	if (!length(ips))
		ips = '0.0.0.0/0';
	if (!valid_allowed_list(ips))
		fail('AllowedIPs 格式无效，例如 0.0.0.0/0 或 192.168.5.0/24,10.8.0.0/24');
	let dns = trim(args != null && args.dns != null ? '' + args.dns : '');
	let exp_raw = args != null && args.expires != null ? trim('' + args.expires) : '';
	if (length(exp_raw) && !match(exp_raw, /^[0-9]+$/))
		fail('到期时间格式无效');
	let expires = length(exp_raw) ? int(exp_raw) : 0;
	let cmtu = trim(args != null && args.mtu != null ? '' + args.mtu : '');
	if (length(cmtu) && (!match(cmtu, /^[0-9]+$/) || int(cmtu) < 576 || int(cmtu) > 1500))
		fail('客户端 MTU 需在 576-1500 之间');

	let sid = c.add(NET, 'wireguard_' + iface.name);
	if (type(sid) != 'string' || !length(sid))
		fail('写入客户端失败');

	c.set(NET, sid, 'description', name);
	c.set(NET, sid, 'public_key', pub);
	let allowed = peer_allowed(ip, ip6, remote);
	c.set(NET, sid, 'allowed_ips', allowed);
	c.set(NET, sid, 'route_allowed_ips', '1');
	c.set(NET, sid, 'persistent_keepalive', '25');
	if (length(psk))
		c.set(NET, sid, 'preshared_key', psk);

	let secret = 'c_' + replace(pub, /[^A-Za-z0-9]/g, '');
	c.set(META, secret, 'client');
	c.set(META, secret, 'interface', iface.name);
	c.set(META, secret, 'name', name);
	c.set(META, secret, 'public_key', pub);
	c.set(META, secret, 'private_key', priv);
	c.set(META, secret, 'address', ip);
	if (length(ip6))
		c.set(META, secret, 'address6', ip6);
	if (length(psk))
		c.set(META, secret, 'preshared_key', psk);
	c.set(META, secret, 'client_allowed_ips', ips);
	c.set(META, secret, 'client_dns', dns);
	c.set(META, secret, 'client_mtu', cmtu);
	c.set(META, secret, 'expires', expires > 0 ? '' + expires : '');
	if (expires > 0 && expires <= now_ts())
		c.set(NET, sid, 'disabled', '1');

	c.commit(NET);
	c.commit(META);
	apply_runtime(iface, 'add', pub, allowed, [], psk);

	respond({
		ok: true,
		name: name,
		address: ip,
		address6: ip6,
		public_key: pub,
		config: build_client_conf(c, iface.name, pub)
	});
}

export function rpc_del_client(args) {
	let pub = args != null && type(args.pubkey) == 'string' ? args.pubkey : '';
	if (!length(pub))
		fail('缺少公钥');
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('服务器未配置');
	let p = peer_of(c, iface.name, pub);
	if (p == null)
		fail('客户端不存在');
	let old_allowed = p.sec.allowed_ips ? p.sec.allowed_ips : [];
	c.delete(NET, p.name);
	let s = secret_of(c, iface.name, pub);
	if (s != null) {
		try {
			c.delete(META, s.name);
		} catch (e) {}
	}
	c.commit(NET);
	c.commit(META);
	apply_runtime(iface, 'remove', pub, [], old_allowed, '');
	respond({ ok: true });
}

export function rpc_toggle_client(args) {
	let pub = args != null && type(args.pubkey) == 'string' ? args.pubkey : '';
	let disabled = args != null && (args.disabled == true || args.disabled == 1 || args.disabled == '1');
	if (!length(pub))
		fail('缺少公钥');
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('服务器未配置');
	let p = peer_of(c, iface.name, pub);
	if (p == null)
		fail('客户端不存在');
	if (!disabled) {
		let s = secret_of(c, iface.name, pub);
		let exp = s != null ? client_expires(s.sec) : 0;
		if (exp > 0 && exp <= now_ts())
			fail('客户端已到期，请先延长有效期再启用');
	}
	let allowed = p.sec.allowed_ips ? p.sec.allowed_ips : [];
	let psk = p.sec.preshared_key ? p.sec.preshared_key : '';
	c.set(NET, p.name, 'disabled', disabled ? '1' : '');
	c.commit(NET);
	if (disabled)
		apply_runtime(iface, 'remove', pub, [], allowed, '');
	else
		apply_runtime(iface, 'add', pub, allowed, [], psk);
	respond({ ok: true });
}

export function rpc_export_client(args) {
	let pub = args != null && type(args.pubkey) == 'string' ? args.pubkey : '';
	if (!length(pub))
		fail('缺少公钥');
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('服务器未配置');
	let conf = build_client_conf(c, iface.name, pub);
	if (!length(conf))
		fail('该客户端没有保存的私钥，无法导出');
	respond({ ok: true, config: conf });
}

export function rpc_update_client(args) {
	let pub = args != null && type(args.pubkey) == 'string' ? args.pubkey : '';
	if (!length(pub))
		fail('缺少公钥');
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('服务器未配置');
	let p = peer_of(c, iface.name, pub);
	if (p == null)
		fail('客户端不存在');
	let s = secret_of(c, iface.name, pub);
	if (s == null)
		fail('该客户端缺少私钥记录，无法编辑');

	let name = sanitize_name(args.name);
	let ips = trim(args.allowed_ips != null ? '' + args.allowed_ips : '');
	if (!length(ips))
		ips = '0.0.0.0/0';
	if (!valid_allowed_list(ips))
		fail('AllowedIPs 格式无效，例如 0.0.0.0/0 或 192.168.5.0/24,10.8.0.0/24');
	let dns = trim(args.dns != null ? '' + args.dns : '');
	let exp_raw = args.expires != null ? trim('' + args.expires) : '';
	if (length(exp_raw) && !match(exp_raw, /^[0-9]+$/))
		fail('到期时间格式无效');
	let expires = length(exp_raw) ? int(exp_raw) : 0;
	let cmtu = trim(args.mtu != null ? '' + args.mtu : '');
	if (length(cmtu) && (!match(cmtu, /^[0-9]+$/) || int(cmtu) < 576 || int(cmtu) > 1500))
		fail('客户端 MTU 需在 576-1500 之间');

	let remote = trim(args.remote_subnets != null ? '' + args.remote_subnets : '');
	let err = subnet_error(c, iface, remote, pub, '', false);
	if (length(err))
		fail(err);

	if (length(name)) {
		c.set(NET, p.name, 'description', name);
		c.set(META, s.name, 'name', name);
	}
	let hosts = client_hosts(p, s);
	let old_allowed = p.sec.allowed_ips ? p.sec.allowed_ips : [];
	let allowed = peer_allowed(hosts.host4, hosts.host6, remote);
	c.set(NET, p.name, 'allowed_ips', allowed);
	c.set(NET, p.name, 'route_allowed_ips', '1');
	c.set(META, s.name, 'interface', iface.name);
	c.set(META, s.name, 'client_allowed_ips', ips);
	c.set(META, s.name, 'client_dns', dns);
	c.set(META, s.name, 'client_mtu', cmtu);
	c.set(META, s.name, 'expires', expires > 0 ? '' + expires : '');

	let now = now_ts();
	if (expires > 0 && expires <= now)
		c.set(NET, p.name, 'disabled', '1');

	c.commit(NET);
	c.commit(META);

	// 已禁用/已到期的客户端不能重新加回运行态；其余走单 peer 增量下发
	let off = p.sec.disabled == '1' || (expires > 0 && expires <= now);
	if (off)
		apply_runtime(iface, 'remove', pub, [], old_allowed, '');
	else
		apply_runtime(iface, 'update', pub, allowed, old_allowed,
			p.sec.preshared_key ? p.sec.preshared_key : '');

	respond({ ok: true, config: build_client_conf(c, iface.name, pub) });
}

export function rpc_enforce_expiry(args) {
	let want = want_iface(args);
	let c = uci_open();
	let ifaces = [];
	if (length(want)) {
		let one = iface_section(c, want);
		if (one != null)
			push(ifaces, one);
	}
	else {
		ifaces = wireguard_ifaces(c);
	}
	let now = now_ts();
	let changed = 0;
	let dirty = [];
	for (let iface in ifaces) {
		let hit = 0;
		let items = [];
		for (let sname, s in load_all(c, META)) {
			if (type(s) != 'object' || s['.type'] != 'client')
				continue;
			let owner = s.interface ? s.interface : '';
			if (length(owner) && owner != iface.name)
				continue;
			let exp = client_expires(s);
			if (exp <= 0 || exp > now)
				continue;
			let pub = s.public_key ? s.public_key : '';
			let p = peer_of(c, iface.name, pub);
			if (p == null || p.sec.disabled == '1')
				continue;
			c.set(NET, p.name, 'disabled', '1');
			push(items, { pub: pub, allowed: p.sec.allowed_ips ? p.sec.allowed_ips : [] });
			hit++;
		}
		if (hit) {
			changed += hit;
			push(dirty, { name: iface.name, items: items });
		}
	}
	if (changed) {
		c.commit(NET);
		for (let d in dirty) {
			let iface = iface_section(c, d.name);
			let fallback = iface == null;
			if (iface != null) {
				for (let it in d.items) {
					// 单 peer 移除，避免一次性 ifup 踢掉所有在线客户端
					if (!apply_remove(iface, it.pub, it.allowed))
						fallback = true;
				}
			}
			if (fallback)
				run('ifup ' + d.name);
		}
	}
	respond({ ok: true, changed: changed });
}

export function rpc_import_client(args) {
	let text = args != null && type(args.config) == 'string' ? args.config : '';
	if (!length(trim(text)))
		fail('配置内容为空');

	let priv = conf_field(text, 'PrivateKey');
	if (!match(priv, /^[A-Za-z0-9+\/]{43}=$/))
		fail('PrivateKey 无效');
	let pub = pubkey(priv);
	if (!length(pub))
		fail('无法从私钥推导公钥');
	let psk = conf_field(text, 'PresharedKey');
	if (length(psk) && !match(psk, /^[A-Za-z0-9+\/]{43}=$/))
		fail('PresharedKey 无效');

	let addr_parts = split(conf_field(text, 'Address'), ',');
	let want = '', want6 = '', want6_full = '';
	for (let a in addr_parts) {
		a = trim(a);
		if (index(a, ':') >= 0) {
			if (!length(want6)) {
				want6 = v6_host(a);
				want6_full = a;
			}
		}
		else if (!length(want)) {
			want = ip_only(a);
		}
	}
	let allowed = conf_field(text, 'AllowedIPs');
	if (!length(allowed))
		allowed = '0.0.0.0/0';
	if (!valid_allowed_list(allowed))
		fail('配置中的 AllowedIPs 无效');
	let dns = conf_field(text, 'DNS');
	let imtu = trim(conf_field(text, 'MTU'));
	if (length(imtu) && (!match(imtu, /^[0-9]+$/) || int(imtu) < 576 || int(imtu) > 1500))
		imtu = '';

	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		fail('请先在页面上保存服务器配置');
	if (peer_of(c, iface.name, pub) != null)
		fail('该客户端已存在');

	let server_addr = iface_v4(iface);
	let peers = peers_of(c, iface.name);
	let ip = '';
	if (length(want) && ip_in_subnet(want, server_addr) && !ip_used(peers, want))
		ip = want;
	else
		ip = next_client_ip(iface, peers);
	if (!length(ip))
		fail('无法分配隧道地址');

	let ip6 = '';
	let saddr6 = iface_v6(iface);
	if (length(saddr6)) {
		// 配置里的 IPv6 地址前缀一致且未被占用时沿用，否则重新分配
		if (length(want6) && length(want6_full) && v6_same_prefix(want6_full, saddr6) &&
			v6_host_free(iface, peers, want6))
			ip6 = v6_client_addr(saddr6, want6);
		else {
			ip6 = next_client_ip6(iface, peers);
			if (!length(ip6))
				fail('IPv6 地址池已用尽');
		}
	}

	let name = sanitize_name(args.name);
	if (!length(name))
		name = 'imported-' + ip;

	let remote = trim(args.remote_subnets != null ? '' + args.remote_subnets : '');
	let err = subnet_error(c, iface, remote, '', '', false);
	if (length(err))
		fail(err);

	let sid = c.add(NET, 'wireguard_' + iface.name);
	if (type(sid) != 'string' || !length(sid))
		fail('写入客户端失败');
	c.set(NET, sid, 'description', name);
	c.set(NET, sid, 'public_key', pub);
	let peer_ips = peer_allowed(ip, ip6, remote);
	c.set(NET, sid, 'allowed_ips', peer_ips);
	c.set(NET, sid, 'route_allowed_ips', '1');
	c.set(NET, sid, 'persistent_keepalive', '25');
	if (length(psk))
		c.set(NET, sid, 'preshared_key', psk);

	let secret = 'c_' + replace(pub, /[^A-Za-z0-9]/g, '');
	c.set(META, secret, 'client');
	c.set(META, secret, 'interface', iface.name);
	c.set(META, secret, 'name', name);
	c.set(META, secret, 'public_key', pub);
	c.set(META, secret, 'private_key', priv);
	c.set(META, secret, 'address', ip);
	if (length(ip6))
		c.set(META, secret, 'address6', ip6);
	c.set(META, secret, 'client_allowed_ips', allowed);
	if (length(dns))
		c.set(META, secret, 'client_dns', dns);
	c.set(META, secret, 'client_mtu', imtu);
	if (length(psk))
		c.set(META, secret, 'preshared_key', psk);

	c.commit(NET);
	c.commit(META);
	apply_runtime(iface, 'add', pub, peer_ips, [], psk);

	respond({
		ok: true,
		name: name,
		address: ip,
		public_key: pub,
		config: build_client_conf(c, iface.name, pub)
	});
}
