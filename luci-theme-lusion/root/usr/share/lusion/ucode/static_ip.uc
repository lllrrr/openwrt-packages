'use strict';
import * as fs from 'fs';
import { cursor } from 'uci';
import {
	norm_mac, valid_ipv4, ip2int, ip_in_net, read_text, run_cmd
} from '/usr/share/lusion/ucode/util.uc';

const DHCP_PATH = '/etc/config/dhcp';

function trim_spaces(val) {
	return type(val) == 'string' ? trim(val) : '';
}

function valid_hostname(val) {
	if (type(val) != 'string')
		return false;
	if (!length(val))
		return true;
	return !!match(val, /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/);
}

function mac_list(val) {
	let out = [];
	if (type(val) == 'array') {
		for (let item in val) {
			if (type(item) == 'string') {
				for (let part in split(trim(item), /\s+/))
					if (length(part))
						push(out, lc(part));
			}
		}
	} else if (type(val) == 'string') {
		for (let part in split(trim(val), /\s+/))
			if (length(part))
				push(out, lc(part));
	}
	return out;
}

function find_host(cfg, mac) {
	let found = null;
	cfg.foreach('dhcp', 'host', function(s) {
		if (found)
			return;
		let macs = mac_list(s.mac);
		for (let m in macs) {
			if (m == mac) {
				found = {
					sid: s['.name'],
					macs: macs,
					multi_mac: length(macs) > 1,
					ip: trim_spaces(s.ip),
					name: trim_spaces(s.name)
				};
				break;
			}
		}
	});
	return found;
}

function check_conflict(cfg, ip, mac) {
	let conflict = null;
	cfg.foreach('dhcp', 'host', function(s) {
		if (conflict)
			return;
		if (type(s.ip) != 'string' || trim(s.ip) != ip)
			return;
		let macs = mac_list(s.mac), self = false;
		for (let m in macs)
			if (m == mac) { self = true; break; }
		if (!self) {
			let who = trim_spaces(s.name) || macs[0] || '其他设备';
			conflict = sprintf('IP %s 已被静态租约「%s」占用', ip, who);
		}
	});
	return conflict;
}

function mask_to_prefix(mask) {
	if (!valid_ipv4(mask))
		return null;
	let n = ip2int(mask), count = 0;
	for (let i = 0; i < 32; i++)
		if ((n >> i) & 1)
			count++;
	return count;
}

function lan_info(cfg) {
	let raw = cfg.get('network', 'lan', 'ipaddr');
	if (type(raw) == 'array' && length(raw))
		raw = raw[0];
	let addr = '', prefix = 24;
	if (type(raw) == 'string') {
		let parts = split(trim(raw), '/');
		addr = parts[0];
		if (length(parts) > 1 && match(parts[1], /^[0-9]+$/))
			prefix = +parts[1];
	}
	let maskVal = cfg.get('network', 'lan', 'netmask');
	if (type(maskVal) == 'array' && length(maskVal))
		maskVal = maskVal[0];
	if (type(maskVal) == 'string' && valid_ipv4(trim(maskVal))) {
		let mp = mask_to_prefix(trim(maskVal));
		if (mp != null)
			prefix = mp;
	}
	if (prefix < 0 || prefix > 32)
		prefix = 24;
	if (!valid_ipv4(addr))
		return null;
	return { ip: addr, prefix: prefix };
}

function lan_ip(cfg) {
	let info = lan_info(cfg);
	return info ? info.ip : null;
}

function active_lease_conflict(ip, mac) {
	let text = read_text('/tmp/dhcp.leases');
	for (let line in split(text, '\n')) {
		let f = split(trim(line), /\s+/);
		if (length(f) < 4)
			continue;
		let expiry = +f[0], leaseMac = lc(f[1]), leaseIp = f[2], host = f[3];
		if (!valid_ipv4(leaseIp) || leaseIp != ip)
			continue;
		if (expiry != 0 && expiry <= time())
			continue;
		if (leaseMac == mac)
			continue;
		let who = host != '*' && length(host) ? host : uc(leaseMac);
		return sprintf('IP %s 正被设备「%s」使用（MAC %s），请更换其他地址', ip, who, uc(leaseMac));
	}
	return null;
}

function arp_conflict(ip, mac) {
	let lines = split(read_text('/proc/net/arp'), '\n');
	for (let i = 1; i < length(lines); i++) {
		let f = split(trim(lines[i]), /\s+/);
		if (length(f) < 4 || f[0] != ip || f[2] == '0x0')
			continue;
		let amac = lc(f[3]);
		if (amac == mac || !norm_mac(amac))
			continue;
		return sprintf('IP %s 已被其他在线设备占用（MAC %s）', ip, uc(amac));
	}
	return null;
}

function check_ip(cfg, ip, mac) {
	let info = lan_info(cfg);
	if (info) {
		if (!ip_in_net(ip, info.ip, info.prefix))
			return sprintf('IP 不在 LAN 网段内（%s/%d）', info.ip, info.prefix);
		let ipn = ip2int(ip);
		let mask = info.prefix == 0 ? 0 : ((0xffffffff << (32 - info.prefix)) & 0xffffffff);
		let hostmask = info.prefix == 0 ? 0xffffffff : ((1 << (32 - info.prefix)) - 1);
		let network = ipn & mask;
		let broadcast = network | hostmask;
		if (ipn == network)
			return '不能使用网络地址，请填写网段内的主机地址';
		if (ipn == broadcast)
			return '不能使用广播地址，请填写网段内的主机地址';
		if (ip == info.ip)
			return '不能使用路由器 LAN 地址，请更换其他地址';
		let gw = trim_spaces(cfg.get('network', 'lan', 'gateway'));
		if (valid_ipv4(gw) && gw == ip)
			return '不能使用 LAN 网关地址，请更换其他地址';
	}
	let conflict = check_conflict(cfg, ip, mac);
	if (conflict)
		return conflict;
	conflict = active_lease_conflict(ip, mac);
	if (conflict)
		return conflict;
	return arp_conflict(ip, mac);
}

function binding_of(cfg, mac) {
	let host = find_host(cfg, mac);
	if (!host)
		return {
			bound: false, source: 'none', multi_mac: false,
			ip: '', name: '', gateway_mode: 'inherit',
			dns_mode: 'inherit', dns: ''
		};
	return {
		bound: true, source: 'dhcp', multi_mac: host.multi_mac,
		ip: host.ip, name: host.name, gateway_mode: 'inherit',
		dns_mode: 'inherit', dns: ''
	};
}

function result(cfg, mac, extra) {
	let binding = binding_of(cfg, mac);
	let out = {
		ok: true,
		mode: 'dhcp',
		dg_enabled: false,
		lan_ip: lan_ip(cfg),
		presets: [ { id: 'inherit', label: '默认网关', address: '' } ],
		gateways: [ { id: 'inherit', label: '默认网关', address: '' } ],
		dns_presets: [ { id: 'inherit', label: '默认 DNS', address: '' } ],
		binding: binding
	};
	if (type(extra) == 'object') {
		for (let k in keys(extra))
			out[k] = extra[k];
	}
	return out;
}

function reload_dnsmasq() {
	run_cmd('/etc/init.d/dnsmasq reload');
}

function get(req) {
	let mac = norm_mac(req && req.mac);
	if (!mac)
		return { ok: false, error: '缺少有效的 MAC 地址' };
	let cfg = cursor();
	return result(cfg, mac);
}

function save(req) {
	let mac = norm_mac(req && req.mac);
	if (!mac)
		return { ok: false, error: '缺少有效的 MAC 地址' };

	let cfg = cursor();
	let action = (req.action == 'delete') ? 'delete' : 'save';

	if (action == 'delete') {
		let host = find_host(cfg, mac);
		if (!host)
			return result(cfg, mac, { message: '设备当前没有静态 IP 绑定' });

		let backup = read_text(DHCP_PATH);
		if (host.multi_mac) {
			let remain = [];
			for (let m in host.macs)
				if (m != mac)
					push(remain, m);
			if (length(remain))
				cfg.set('dhcp', host.sid, 'mac', remain);
			else
				cfg.delete('dhcp', host.sid);
		} else {
			cfg.delete('dhcp', host.sid);
		}
		if (!cfg.commit('dhcp')) {
			try { fs.writefile(DHCP_PATH, backup); } catch (e) {}
			return { ok: false, error: '写入 DHCP 配置失败' };
		}
		reload_dnsmasq();
		return result(cfg, mac, { message: '已取消静态 IP 绑定，设备将恢复动态获取' });
	}

	let ip = trim_spaces(req.ip);
	if (!valid_ipv4(ip))
		return { ok: false, error: '请输入有效的 IPv4 地址（例如 192.168.123.100）' };
	let name = trim_spaces(req.name);
	if (!valid_hostname(name))
		return { ok: false, error: '主机名仅支持英文字母、数字和短横线（-），可留空' };

	let conflict = check_ip(cfg, ip, mac);
	if (conflict)
		return { ok: false, error: conflict };

	let host = find_host(cfg, mac);
	if (host && host.multi_mac) {
		if (host.ip != ip || (length(name) && host.name != name))
			return { ok: false, error: '该 MAC 属于多 MAC 静态租约，请前往「DHCP/DNS」页面单独调整' };
		return result(cfg, mac, { message: '静态 IP 未变化' });
	}

	let backup = read_text(DHCP_PATH);
	let changed = false;
	if (host) {
		if (host.ip != ip) {
			cfg.set('dhcp', host.sid, 'ip', ip);
			changed = true;
		}
		if (length(name) && host.name != name) {
			cfg.set('dhcp', host.sid, 'name', name);
			changed = true;
		}
	} else {
		let sid = cfg.add('dhcp', 'host');
		if (!sid)
			return { ok: false, error: '无法创建 DHCP 静态租约' };
		cfg.set('dhcp', sid, 'mac', mac);
		cfg.set('dhcp', sid, 'ip', ip);
		if (length(name))
			cfg.set('dhcp', sid, 'name', name);
		changed = true;
	}
	if (!changed)
		return result(cfg, mac, { message: '静态 IP 未变化' });
	if (!cfg.commit('dhcp')) {
		try { fs.writefile(DHCP_PATH, backup); } catch (e) {}
		return { ok: false, error: '写入 DHCP 配置失败' };
	}
	reload_dnsmasq();
	return result(cfg, mac, { message: '静态 IP 已保存' });
}

export { get, save };
