'use strict';
import * as fs from 'fs';

const MAC_RE = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
const IPV4_RE = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/;

function norm_mac(mac) {
	if (type(mac) != 'string')
		return null;
	let s = lc(trim(mac));
	return length(s) && match(s, MAC_RE) ? s : null;
}

function upper_mac(mac) {
	let m = norm_mac(mac);
	return m ? uc(m) : null;
}

function valid_ipv4(ip) {
	if (type(ip) != 'string')
		return false;
	let m = match(trim(ip), IPV4_RE);
	if (!m)
		return false;
	for (let i = 1; i <= 4; i++) {
		let n = +m[i];
		if (n < 0 || n > 255 || (length(m[i]) > 1 && substr(m[i], 0, 1) == '0'))
			return false;
	}
	return true;
}

function ip2int(ip) {
	let parts = split(ip, '.');
	if (length(parts) != 4)
		return 0;
	return ((+parts[0] & 255) << 24) | ((+parts[1] & 255) << 16) | ((+parts[2] & 255) << 8) | (+parts[3] & 255);
}

function int2ip(n) {
	return sprintf('%d.%d.%d.%d', (n >> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
}

function ip_in_net(ip, addr, mask) {
	if (!valid_ipv4(ip) || !valid_ipv4(addr))
		return false;
	let m = 32;
	if (mask != null && mask != '' && match('' + mask, /^[0-9]+$/))
		m = +mask;
	if (m < 0 || m > 32)
		m = 24;
	if (m == 0)
		return true;
	let shift = 32 - m;
	let netmask = shift == 32 ? 0 : (0xffffffff << shift) & 0xffffffff;
	return ((ip2int(ip) & netmask) == (ip2int(addr) & netmask));
}

function read_text(path) {
	try {
		let d = fs.readfile(path);
		return type(d) == 'string' ? d : '';
	} catch (e) {
		return '';
	}
}

function write_atomic(path, data, mode) {
	let dir = fs.dirname(path);
	try {
		if (dir && dir != '/')
			fs.mkdir(dir);
	} catch (e) {}
	let tmp = sprintf('%s.tmp.%d', path, int(time() * 1000) % 1000000);
	if (!fs.writefile(tmp, data)) {
		try { fs.unlink(tmp); } catch (e) {}
		return false;
	}
	try { fs.chmod(tmp, mode ?? 0o600); } catch (e) {}
	if (!fs.rename(tmp, path)) {
		try { fs.unlink(tmp); } catch (e) {}
		return false;
	}
	return true;
}

function parse_bool(v, dflt) {
	if (type(v) == 'boolean')
		return v;
	if (type(v) == 'string') {
		let s = lc(trim(v));
		if (s == '1' || s == 'true' || s == 'yes' || s == 'on')
			return true;
		if (s == '0' || s == 'false' || s == 'no' || s == 'off')
			return false;
	}
	if (type(v) == 'int' || type(v) == 'double')
		return v != 0;
	return dflt ?? false;
}

function decode_b64url(s) {
	const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
	if (type(s) != 'string')
		return '';
	s = replace(s, /=+$/, '');
	let out = '', buf = 0, bits = 0;
	for (let i = 0; i < length(s); i++) {
		let idx = index(ALPH, substr(s, i, 1));
		if (idx < 0)
			continue;
		buf = (buf << 6) | idx;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out += chr((buf >> bits) & 0xff);
		}
	}
	return trim(out);
}

function encode_b64url(s) {
	const ALPH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
	if (type(s) != 'string')
		s = '' + s;
	let out = '', buf = 0, bits = 0;
	for (let i = 0; i < length(s); i++) {
		let c = ord(substr(s, i, 1)) & 0xff;
		buf = (buf << 8) | c;
		bits += 8;
		while (bits >= 6) {
			bits -= 6;
			out += substr(ALPH, (buf >> bits) & 63, 1);
		}
	}
	if (bits > 0)
		out += substr(ALPH, (buf << (6 - bits)) & 63, 1);
	return out;
}

function run_cmd(cmd) {
	let p = fs.popen(cmd + ' 2>/dev/null', 'r');
	if (!p)
		return { rc: -1, out: '' };
	let out = p.read('all') ?? '';
	let rc = p.close();
	return { rc: rc ?? 0, out: type(out) == 'string' ? out : '' };
}

function respond(obj) {
	print(sprintf('%J', obj), '\n');
	exit(0);
}

export {
	norm_mac, upper_mac, valid_ipv4, ip2int, int2ip, ip_in_net,
	read_text, write_atomic, parse_bool, decode_b64url, encode_b64url,
	run_cmd, respond
};
