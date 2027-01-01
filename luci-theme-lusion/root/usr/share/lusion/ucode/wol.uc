'use strict';
import * as socket from 'socket';
import { connect as ubus_connect } from 'ubus';
import { norm_mac } from '/usr/share/lusion/ucode/util.uc';

function broadcast_of(addr, prefix) {
	let p = split(addr, '.');
	if (length(p) != 4)
		return null;
	let m = +prefix;
	if (m < 0 || m > 32)
		m = 24;
	let out = [];
	for (let i = 0; i < 4; i++) {
		let bits = m - i * 8;
		let mask = bits >= 8 ? 255 : (bits <= 0 ? 0 : (0xff << (8 - bits)) & 0xff);
		let oct = (+p[i]) | ((~mask) & 0xff);
		push(out, oct & 0xff);
	}
	return sprintf('%d.%d.%d.%d', out[0], out[1], out[2], out[3]);
}

function lan_broadcasts(iface) {
	let out = [], seen = {}, targets = [];
	let want = type(iface) == 'string' ? trim(iface) : '';
	try {
		let ubus = ubus_connect();
		let dump = ubus ? ubus.call('network.interface', 'dump') : null;
		let list = (dump && type(dump.interface) == 'array') ? dump.interface : [];
		for (let it in list) {
			if (type(it) != 'object')
				continue;
			let dev = it.l3_device || it.device || '';
			if (want && want != dev && want != it.interface)
				continue;
			if (dev == 'lo' || it.interface == 'loopback')
				continue;
			let addrs = it['ipv4-address'];
			if (type(addrs) != 'array')
				continue;
			for (let a in addrs) {
				if (type(a) != 'object' || type(a.address) != 'string')
					continue;
				if (match(a.address, /^127\./))
					continue;
				let b = broadcast_of(a.address, a.mask);
				if (b && !seen[b]) {
					seen[b] = true;
					push(out, b);
				}
			}
		}
	} catch (e) {}
	if (!length(out)) {
		// Fallback for unusual network setups: limited broadcast plus common LAN broadcast.
		push(out, '255.255.255.255');
	}
	let limited = '255.255.255.255';
	if (!seen[limited])
		push(out, limited);
	return out;
}

function hex2num(s) {
	let v = 0;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		let d = index('0123456789abcdef', lc(c));
		if (d < 0)
			return 0;
		v = (v << 4) | d;
	}
	return v;
}

function wake(req) {
	if (type(req) != 'object')
		return { ok: false, error: '无效的参数' };
	let mac = norm_mac(req.mac);
	if (!mac)
		return { ok: false, error: '缺少有效的 MAC 地址' };
	let hex = replace(mac, /:/g, '');
	let pkt = '';
	for (let i = 0; i < 6; i++)
		pkt += chr(255);
	for (let i = 0; i < 16; i++) {
		for (let j = 0; j < 6; j++)
			pkt += chr(hex2num(substr(hex, j * 2, 2)));
	}
	let targets = lan_broadcasts(req.iface);
	let sent = [], errors = [];
	for (let addr in targets) {
		try {
			let s = socket.create(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP);
			if (!s)
				die('socket');
			s.connect({ addr: addr, port: 9 });
			let n = s.send(pkt);
			if (!n || n <= 0)
				die('send failed');
			push(sent, addr);
		} catch (e) {
			push(errors, sprintf('%s: %s', addr, e));
		}
	}
	if (!length(sent))
		return { ok: false, error: '发送网络唤醒包失败：' + join('; ', errors) };
	let out = { ok: true, mac: mac, sent: sent };
	if (type(req.iface) == 'string' && length(trim(req.iface)))
		out.iface = trim(req.iface);
	return out;
}


export { wake };