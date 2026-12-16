#!/usr/bin/env ucode
// luci-app-wgmanager 配置自检与修复：只读检查 + 幂等修复
'use strict';

import * as fs from 'fs';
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

function issue(level, code, scope, client, detail, fix) {
	return { level: level, code: code, scope: scope, client: client, detail: detail, fix: fix };
}

function read_text(path) {
	try {
		let t = fs.readfile(path);
		return type(t) == 'string' ? t : null;
	} catch (e) {
		return null;
	}
}

function route_via(subnet, name) {
	let out = run((index(subnet, ':') >= 0 ? 'ip -6 route show ' : 'ip route show ') + subnet);
	return index(out, 'dev ' + name) >= 0;
}

function peer_exists_anywhere(c, pub) {
	if (!length(pub))
		return false;
	for (let iface in wireguard_ifaces(c)) {
		if (peer_of(c, iface.name, pub) != null)
			return true;
	}
	return false;
}

function check_firewall(c, iface, enabled, port, allow_router, out) {
	let name = iface.name;
	let zone = fw_section(c, 'wgmanager_zone_' + name);
	let rule = fw_section(c, 'wgmanager_rule_' + name);
	let wan = fw_section(c, 'wgmanager_fwd_wan_' + name);
	let lan = fw_section(c, 'wgmanager_fwd_lan_' + name);
	let l2wg = fw_section(c, 'wgmanager_fwd_lan2wg_' + name);
	if (!enabled) {
		if (zone != null || rule != null)
			push(out, issue('warn', 'fw_should_be_removed', 'firewall', '', '服务已停用，但仍存在 ' + name + ' 的防火墙段', 'firewall'));
		return;
	}
	if (rule == null) {
		push(out, issue('error', 'fw_rule_missing', 'firewall', '', '缺少 UDP ' + port + ' 放行规则', 'firewall'));
	}
	else if (('' + (rule.dest_port != null ? rule.dest_port : '')) != port) {
		push(out, issue('warn', 'fw_rule_port', 'firewall', '', '放行规则端口与当前监听端口 ' + port + ' 不一致', 'firewall'));
	}
	if (rule != null) {
		if (('' + (rule.src != null ? rule.src : '')) != 'wan')
			push(out, issue('warn', 'fw_rule_src', 'firewall', '', '放行规则的源区域不是 wan', 'firewall'));
		if (('' + (rule.proto != null ? rule.proto : '')) != 'udp')
			push(out, issue('warn', 'fw_rule_proto', 'firewall', '', '放行规则的协议不是 udp', 'firewall'));
	}
	if (zone == null) {
		push(out, issue('error', 'fw_zone_missing', 'firewall', '', '缺少防火墙区域 wgmanager_' + name, 'firewall'));
	}
	else {
		if (zone.forward != 'ACCEPT')
			push(out, issue('error', 'fw_zone_forward', 'firewall', '', '区域 forward 不是 ACCEPT，客户端互通会被拦截', 'firewall'));
		if (zone.masq == '1')
			push(out, issue('warn', 'fw_zone_masq', 'firewall', '', '区域开启了 masq，站点互访会被 SNAT 成隧道地址', 'firewall'));
		let want_input = allow_router ? 'ACCEPT' : 'REJECT';
		if (zone.input != want_input) {
			let d = (!allow_router && zone.input == 'ACCEPT')
				? '区域 input 为 ACCEPT，VPN 客户端可访问路由器服务'
				: '区域 input 为 ' + (zone.input ? zone.input : '(空)') + '，与「允许访问路由器」设置不一致';
			push(out, issue('warn', 'fw_zone_input', 'firewall', '', d, 'firewall'));
		}
		let hit = false;
		for (let n in as_list(zone.network)) {
			if (n == name)
				hit = true;
		}
		if (!hit)
			push(out, issue('warn', 'fw_zone_network', 'firewall', '', '区域未包含接口 ' + name, 'firewall'));
	}
	if (wan == null || lan == null || l2wg == null) {
		let miss = [];
		if (wan == null)
			push(miss, 'wg→wan');
		if (lan == null)
			push(miss, 'wg→lan');
		if (l2wg == null)
			push(miss, 'lan→wg');
		push(out, issue('warn', 'fw_forward_missing', 'firewall', '', '缺少转发规则：' + join('、', miss), 'firewall'));
	}
}

function check_zone_membership(c, iface, out) {
	let name = iface.name;
	let self_sid = 'wgmanager_zone_' + name;
	for (let sid, s in load_all(c, FW)) {
		if (type(s) != 'object' || s['.type'] != 'zone' || sid == self_sid)
			continue;
		for (let n in as_list(s.network)) {
			if (n == name)
				push(out, issue('error', 'iface_in_other_zone', 'firewall', '', '接口 ' + name + ' 同时属于区域 ' + (s.name ? s.name : sid) + '，策略会互相覆盖', ''));
		}
	}
}

function check_instance_overlap(c, iface, out) {
	let mine = [];
	let mine4 = subnet_of(iface_v4(iface));
	let mine6 = subnet6_of(iface_v6(iface));
	if (length(mine4))
		push(mine, mine4);
	if (length(mine6))
		push(mine, mine6);
	if (!length(mine))
		return;
	for (let o in wireguard_ifaces(c)) {
		if (o.name == iface.name)
			continue;
		let other = [];
		let o4 = subnet_of(iface_v4(o));
		let o6 = subnet6_of(iface_v6(o));
		if (length(o4))
			push(other, o4);
		if (length(o6))
			push(other, o6);
		if (length(other) && subnets_conflict(mine, other))
			push(out, issue('error', 'iface_subnet_overlap', 'server', '', '隧道网段与实例 ' + o.name + ' 重叠，路由与 NAT 会互相覆盖', ''));
	}
}

function check_nft(c, iface, enabled, out) {
	let name = iface.name;
	let m = meta_server(c, name);
	let nat = enabled && flag_default_on(m, 'nat');
	let isolate = enabled && m != null && m.sec.isolate_clients == '1';
	let want4 = subnet_of(iface_v4(iface));
	let want6 = subnet6_of(iface_v6(iface));
	let want_nat = nat && (length(want4) || length(want6));
	let path = '/etc/nftables.d/90-wgmanager-' + name + '.nft';
	let text = read_text(path);
	let snat_chain = 'wgmanager_snat_' + name;
	let iso_chain = 'wgmanager_isolate_' + name;
	if (!want_nat && !isolate) {
		if (text != null)
			push(out, issue('warn', 'nft_stale', 'server', '', 'NAT 与客户端隔离均已关闭或服务停用，但仍存在 ' + path, 'snat'));
		return;
	}
	if (text == null) {
		push(out, issue('error', 'nft_missing', 'server', '', '缺少 ' + path, 'snat'));
		return;
	}
	if (want_nat) {
		if (index(text, snat_chain) < 0)
			push(out, issue('error', 'snat_missing', 'server', '', 'NAT 已开启但规则文件中缺少 ' + snat_chain, 'snat'));
		else {
			if (length(want4) && index(text, want4) < 0)
				push(out, issue('warn', 'snat_subnet4', 'server', '', 'NAT 规则中的 IPv4 网段与当前隧道地址不一致', 'snat'));
			if (length(want6) && index(text, want6) < 0)
				push(out, issue('warn', 'snat_subnet6', 'server', '', 'NAT 规则中的 IPv6 网段与当前隧道地址不一致', 'snat'));
		}
	}
	else if (index(text, snat_chain) >= 0) {
		push(out, issue('warn', 'snat_stale', 'server', '', 'NAT 已关闭，但规则文件中仍有 ' + snat_chain, 'snat'));
	}
	if (isolate && index(text, iso_chain) < 0)
		push(out, issue('warn', 'isolate_missing', 'server', '', '客户端隔离已开启，但规则文件中缺少 ' + iso_chain, 'snat'));
	if (!isolate && index(text, iso_chain) >= 0)
		push(out, issue('warn', 'isolate_stale', 'server', '', '客户端隔离已关闭，但规则文件中仍有 ' + iso_chain, 'snat'));
}

function check_runtime(c, iface, enabled, port, out) {
	let name = iface.name;
	if (!enabled)
		return;
	let dump = trim(run('wg show ' + name + ' dump'));
	if (!length(dump)) {
		push(out, issue('warn', 'iface_down', 'runtime', '', '接口未运行（未 ifup 或被停用）', 'ifup'));
		return;
	}
	let lp = trim(run('wg show ' + name + ' listen-port'));
	if (length(lp) && lp != port)
		push(out, issue('warn', 'port_mismatch', 'runtime', '', '运行中的监听端口 ' + lp + ' 与配置 ' + port + ' 不一致', 'ifup'));
	let live = {};
	let lines = split(dump, '\n');
	for (let i = 1; i < length(lines); i++) {
		let f = split(lines[i], '\t');
		if (length(f) >= 1 && length(f[0]))
			live[f[0]] = true;
	}
	for (let p in peers_of(c, name)) {
		if (p.sec.disabled == '1')
			continue;
		let pub = p.sec.public_key ? p.sec.public_key : '';
		let nm = p.sec.description ? p.sec.description : ('peer-' + substr(pub, 0, 8));
		if (!live[pub])
			push(out, issue('warn', 'peer_not_loaded', 'runtime', nm, '客户端未加载到运行态', 'ifup'));
	}
}

function check_clients(c, iface, allow_router, out) {
	let name = iface.name;
	let now = now_ts();
	let tunnel4 = iface_v4(iface);
	let tun4_only = ip_only(tunnel4);
	let seen = {};
	for (let p in peers_of(c, name)) {
		let pub = p.sec.public_key ? p.sec.public_key : '';
		let s = secret_of(c, name, pub);
		let pname = p.sec.description ? p.sec.description : ('peer-' + substr(pub, 0, 8));
		let hosts = client_hosts(p, s);
		if (s == null) {
			push(out, issue('warn', 'peer_unmanaged', 'client', pname, '客户端在 network 中存在但缺少元数据（无私有钥，无法导出配置）', 'adopt'));
		}
		else {
			if (length(s.sec.address) && hosts.host4 != s.sec.address)
				push(out, issue('warn', 'meta_addr_mismatch', 'client', pname, '元数据地址 ' + s.sec.address + ' 与 peer 地址 ' + (length(hosts.host4) ? hosts.host4 : '(空)') + ' 不一致', 'meta_from_peer'));
			if (length(s.sec.address6) && hosts.host6 != s.sec.address6)
				push(out, issue('warn', 'meta_addr6_mismatch', 'client', pname, '元数据 IPv6 地址 ' + s.sec.address6 + ' 与 peer 地址 ' + (length(hosts.host6) ? hosts.host6 : '(空)') + ' 不一致', 'meta_from_peer'));
			if (length(s.sec.name) && length(p.sec.description) && s.sec.name != p.sec.description)
				push(out, issue('info', 'name_mismatch', 'client', pname, '元数据名称 ' + s.sec.name + ' 与 peer 描述不一致', 'meta_from_peer'));
			let exp = client_expires(s.sec);
			if (exp > 0 && exp <= now && p.sec.disabled != '1')
				push(out, issue('warn', 'expired_enabled', 'client', pname, '客户端已到期但仍处于启用状态', 'expire'));
			if (!allow_router && length(tun4_only) && ip_only(s.sec.client_dns ? s.sec.client_dns : '') == tun4_only)
				push(out, issue('warn', 'dns_blocked_client', 'client', pname, '客户端 DNS 指向 ' + tun4_only + '，但未允许访问路由器', ''));
		}
		if (!length(hosts.host4)) {
			push(out, issue('error', 'peer_no_addr', 'client', pname, 'peer 没有可识别的 IPv4 隧道地址（/32）', ''));
		}
		else {
			if (length(tunnel4) && !ip_in_subnet(hosts.host4, tunnel4))
				push(out, issue('warn', 'peer_addr_outside', 'client', pname, '地址 ' + hosts.host4 + ' 不在隧道网段 ' + tunnel4 + ' 内', ''));
			if (seen[hosts.host4] != null)
				push(out, issue('error', 'dup_addr', 'client', pname, '地址 ' + hosts.host4 + ' 与其他客户端重复', ''));
			seen[hosts.host4] = true;
		}
		let remote = remote_subnets_of(p.sec.allowed_ips, hosts.host4, hosts.host6);
		if (length(remote)) {
			if (p.sec.route_allowed_ips != '1')
				push(out, issue('warn', 'route_flag_off', 'client', pname, '声明了对端网段但 route_allowed_ips 未开启', 'route_flag'));
			for (let sn in parse_cidr_list(remote)) {
				if (!route_via(sn, name))
					push(out, issue('error', 'route_missing', 'client', pname, '缺少到 ' + sn + ' 的路由（dev ' + name + '）', 'ifup'));
			}
			let err = subnet_error(c, iface, remote, pub, '', false);
			if (length(err))
				push(out, issue('error', 'subnet_conflict', 'client', pname, err, ''));
		}
	}
	for (let sname, s in load_all(c, META)) {
		if (type(s) != 'object' || s['.type'] != 'client')
			continue;
		let owner = s.interface ? s.interface : '';
		if (length(owner) && owner != name)
			continue;
		let pub = s.public_key ? s.public_key : '';
		if (length(pub) && peer_of(c, name, pub) != null)
			continue;
		if (!length(owner) && peer_exists_anywhere(c, pub))
			continue;
		let nm = s.name ? s.name : ('c_' + substr(pub, 0, 8));
		push(out, issue('warn', 'orphan_meta', 'client', nm, 'peer 已不存在，但元数据仍保留（含私钥），请确认后清理', ''));
	}
}

function collect_issues(c, iface) {
	let out = [];
	if (iface == null) {
		push(out, issue('error', 'iface_missing', 'server', '', '服务器未配置（找不到 WireGuard 接口）', ''));
		return out;
	}
	let enabled = iface.sec.disabled != '1';
	let port = iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT;
	let m = meta_server(c, iface.name);
	let allow_router = flag_default_on(m, 'allow_router');
	check_firewall(c, iface, enabled, port, allow_router, out);
	check_zone_membership(c, iface, out);
	check_instance_overlap(c, iface, out);
	check_nft(c, iface, enabled, out);
	check_runtime(c, iface, enabled, port, out);
	check_clients(c, iface, allow_router, out);
	// DNS 指向路由器隧道地址但未允许访问路由器，客户端会解析失败
	let tun4 = ip_only(iface_v4(iface));
	if (!allow_router && length(tun4) && m != null && ip_only(m.sec.dns ? m.sec.dns : '') == tun4)
		push(out, issue('warn', 'dns_router_blocked', 'server', '', 'DNS 指向 ' + tun4 + '，但未允许客户端访问路由器，域名解析会失败', ''));
	return out;
}

export function check_config(args) {
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	let issues = collect_issues(c, iface);
	return { ok: true, interface: iface != null ? iface.name : '', issues: issues };
}

export function repair_config(args) {
	let c = uci_open();
	let iface = iface_section(c, want_iface(args));
	if (iface == null)
		return { ok: false, error: '服务器未配置，无法修复' };
	let name = iface.name;
	let enabled = iface.sec.disabled != '1';
	let port = iface.sec.listen_port ? iface.sec.listen_port : DEFAULT_PORT;
	let m = meta_server(c, name);
	let nat = flag_default_on(m, 'nat');
	let allow_router = flag_default_on(m, 'allow_router');
	let isolate = m != null && m.sec.isolate_clients == '1';
	let fixed = [];

	let fw_before = fw_digest(c, name);
	apply_firewall(c, name, enabled, port, allow_router);
	if (fw_digest(c, name) != fw_before)
		push(fixed, '防火墙区域与转发规则');
	let nft_path = '/etc/nftables.d/90-wgmanager-' + name + '.nft';
	let nft_before = read_text(nft_path);
	snat_sync(name, subnet_of(iface_v4(iface)), subnet6_of(iface_v6(iface)), enabled && nat, enabled && isolate);
	if ((read_text(nft_path) || '') != (nft_before || ''))
		push(fixed, 'NAT 与隔离规则');

	let now = now_ts();
	for (let p in peers_of(c, name)) {
		let pub = p.sec.public_key ? p.sec.public_key : '';
		let pname = p.sec.description ? p.sec.description : ('peer-' + substr(pub, 0, 8));
		let s = secret_of(c, name, pub);
		if (!length(pub))
			continue;
		if (s == null) {
			// 手工新增的 peer：纳管（没有私钥，仅可管理）
			let hosts = client_hosts(p, null);
			let secret = 'c_' + replace(pub, /[^A-Za-z0-9]/g, '');
			c.set(META, secret, 'client');
			c.set(META, secret, 'interface', name);
			c.set(META, secret, 'name', pname);
			c.set(META, secret, 'public_key', pub);
			if (length(hosts.host4))
				c.set(META, secret, 'address', hosts.host4);
			if (length(hosts.host6))
				c.set(META, secret, 'address6', hosts.host6);
			push(fixed, '纳管客户端 ' + pname);
			continue;
		}
		let hosts = client_hosts(p, s);
		let dirty = false;
		if (length(hosts.host4) && hosts.host4 != (s.sec.address ? s.sec.address : '')) {
			c.set(META, s.name, 'address', hosts.host4);
			dirty = true;
		}
		if (length(hosts.host6) && hosts.host6 != (s.sec.address6 ? s.sec.address6 : '')) {
			c.set(META, s.name, 'address6', hosts.host6);
			dirty = true;
		}
		if (p.sec.description && p.sec.description != (s.sec.name ? s.sec.name : '')) {
			c.set(META, s.name, 'name', p.sec.description);
			dirty = true;
		}
		if (dirty)
			push(fixed, '同步客户端元数据 ' + pname);
		if (length(remote_subnets_of(p.sec.allowed_ips, hosts.host4, hosts.host6)) && p.sec.route_allowed_ips != '1') {
			c.set(NET, p.name, 'route_allowed_ips', '1');
			push(fixed, '开启路由开关 ' + pname);
		}
		let exp = client_expires(s.sec);
		if (exp > 0 && exp <= now && p.sec.disabled != '1') {
			c.set(NET, p.name, 'disabled', '1');
			push(fixed, '禁用已到期客户端 ' + pname);
		}
	}

	c.commit(NET);
	c.commit(META);
	c.commit(FW);
	run('ifup ' + name);
	run('fw4 reload');
	// netifd 配置接口是异步的，等一拍再做复查，避免误报 iface_down
	run('sleep 2');

	let after = collect_issues(c, iface_section(c, name));
	return { ok: true, fixed: fixed, issues: after };
}
