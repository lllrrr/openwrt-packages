#!/usr/bin/env ucode
// luci-app-wgmanager 防火墙托管：fw4 区域/转发段、nftables NAT 与客户端隔离链
'use strict';

import * as fs from 'fs';
import { valid_iface_name } from './wgmanager_lib.uc';
import {
	WG_IFACE, NET, META, FW, DEFAULT_ADDR, DEFAULT_PORT, run, uci_open, load_all, now_ts,
	iface_section, wireguard_ifaces, peers_of, peer_of, meta_server, secret_of, genkey, pubkey,
	server_pubkey, iface_ip, iface_ip6, wan_ip6, wan_ip, iface_cidrs, client_hosts, subnet_error,
	subnet_of, want_iface
} from './wgmanager_store.uc';

// 按实例生成 nftables 片段：NAT（隧道网段出非 wg 接口）与客户端隔离
export function snat_sync(ifname, subnet, subnet6, enable, isolate) {
	if (!valid_iface_name(ifname))
		return;
	const path = '/etc/nftables.d/90-wgmanager-' + ifname + '.nft';
	if (ifname == WG_IFACE) {
		try {
			fs.unlink('/etc/nftables.d/90-wgmanager.nft');
		} catch (e) {}
	}
	let body = '';
	if (enable && (length(subnet) || length(subnet6))) {
		let rules = '';
		if (length(subnet))
			rules += '\tip saddr ' + subnet + ' oifname != "' + ifname + '" masquerade comment "wgmanager: NAT tunnel subnet"\n';
		if (length(subnet6))
			rules += '\tip6 saddr ' + subnet6 + ' oifname != "' + ifname + '" masquerade comment "wgmanager: NAT tunnel subnet v6"\n';
		body += 'chain wgmanager_snat_' + ifname + ' {\n' +
			'\ttype nat hook postrouting priority srcnat; policy accept;\n' +
			rules +
			'}\n';
	}
	if (isolate) {
		body += 'chain wgmanager_isolate_' + ifname + ' {\n' +
			'\ttype filter hook forward priority filter - 1; policy accept;\n' +
			'\tiifname "' + ifname + '" oifname "' + ifname + '" ct state established,related accept\n' +
			'\tiifname "' + ifname + '" oifname "' + ifname + '" drop comment "wgmanager: client isolation"\n' +
			'}\n';
	}
	if (length(body)) {
		run('mkdir -p /etc/nftables.d');
		fs.writefile(path, body);
	}
	else {
		try {
			fs.unlink(path);
		} catch (e) {}
	}
	// fw4 reload 不会回收已从 include 移除的链，这里显式删除
	if (index(body, 'wgmanager_snat_' + ifname) < 0)
		run('nft delete chain inet fw4 wgmanager_snat_' + ifname);
	if (index(body, 'wgmanager_isolate_' + ifname) < 0)
		run('nft delete chain inet fw4 wgmanager_isolate_' + ifname);
}

export function apply_firewall(c, name, enabled, port, allow_router) {
	let rule = 'wgmanager_rule_' + name;
	let zone = 'wgmanager_zone_' + name;
	let zname = 'wgmanager_' + name;
	let fwd_wan = 'wgmanager_fwd_wan_' + name;
	let fwd_lan = 'wgmanager_fwd_lan_' + name;
	let fwd_l2wg = 'wgmanager_fwd_lan2wg_' + name;
	if (enabled) {
		c.set(FW, rule, 'rule');
		c.set(FW, rule, 'name', 'Allow-WireGuard-' + name);
		c.set(FW, rule, 'src', 'wan');
		c.set(FW, rule, 'proto', 'udp');
		c.set(FW, rule, 'dest_port', port);
		c.set(FW, rule, 'target', 'ACCEPT');

		c.set(FW, zone, 'zone');
		c.set(FW, zone, 'name', zname);
		c.set(FW, zone, 'input', allow_router ? 'ACCEPT' : 'REJECT');
		c.set(FW, zone, 'output', 'ACCEPT');
		c.set(FW, zone, 'forward', 'ACCEPT');
		// NAT 由 /etc/nftables.d 的自定义链按隧道网段处理；
		// zone masq 会 SNAT 所有出 wg 的流量（含站点互访），这里固定关闭
		c.set(FW, zone, 'masq', '0');
		c.set(FW, zone, 'network', [ name ]);

		c.set(FW, fwd_wan, 'forwarding');
		c.set(FW, fwd_wan, 'src', zname);
		c.set(FW, fwd_wan, 'dest', 'wan');

		c.set(FW, fwd_lan, 'forwarding');
		c.set(FW, fwd_lan, 'src', zname);
		c.set(FW, fwd_lan, 'dest', 'lan');

		// 本机 LAN 主动访问客户端侧子网（site-to-site）
		c.set(FW, fwd_l2wg, 'forwarding');
		c.set(FW, fwd_l2wg, 'src', 'lan');
		c.set(FW, fwd_l2wg, 'dest', zname);
	}
	else {
		let dels = [ rule, zone, fwd_wan, fwd_lan, fwd_l2wg ];
		for (let sname in dels) {
			try {
				c.delete(FW, sname);
			} catch (e) {}
		}
	}
	if (name == WG_IFACE) {
		let legacy = [ 'wgmanager_rule', 'wgmanager_zone', 'wgmanager_fwd_wan', 'wgmanager_fwd_lan',
			'wgmanager_fwd_lan2wg' ];
		for (let sname in legacy) {
			try {
				c.delete(FW, sname);
			} catch (e) {}
		}
	}
}

export function fw_section(c, sid) {
	let all = load_all(c, FW);
	let s = all[sid];
	return type(s) == 'object' ? s : null;
}

export function fw_digest(c, name) {
	return sprintf('%J', [
		fw_section(c, 'wgmanager_rule_' + name),
		fw_section(c, 'wgmanager_zone_' + name),
		fw_section(c, 'wgmanager_fwd_wan_' + name),
		fw_section(c, 'wgmanager_fwd_lan_' + name),
		fw_section(c, 'wgmanager_fwd_lan2wg_' + name)
	]);
}
