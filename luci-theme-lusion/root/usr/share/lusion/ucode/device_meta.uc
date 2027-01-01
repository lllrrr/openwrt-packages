'use strict';
import * as fs from 'fs';
import {
	norm_mac, upper_mac, read_text, write_atomic, decode_b64url, encode_b64url
} from '/usr/share/lusion/ucode/util.uc';

const NAMES_FILE = '/etc/lusion/device-names';
const META_FILE = '/etc/lusion/device-meta';

const ICONS = {
	auto: true, phone: true, laptop: true, desktop: true, tv: true,
	nas: true, camera: true, speaker: true, printer: true, game: true,
	router: true, iot: true, tablet: true
};
const ACCESS = {
	auto: true, wifi: true, wired: true,
	'2.4g': true, '5g': true, '6g': true
};

function read_names() {
	let out = {};
	let text = read_text(NAMES_FILE);
	for (let line in split(text, '\n')) {
		line = trim(line);
		if (!length(line))
			continue;
		let f = split(line, /\s+/);
		if (length(f) < 2)
			continue;
		let mac = norm_mac(f[0]);
		if (!mac)
			continue;
		let name = decode_b64url(f[1]);
		if (length(name))
			out[uc(mac)] = name;
	}
	return out;
}

function read_meta() {
	let out = {};
	let text = read_text(META_FILE);
	for (let line in split(text, '\n')) {
		line = trim(line);
		if (!length(line))
			continue;
		let f = split(line, /\s+/);
		if (length(f) < 3)
			continue;
		let mac = norm_mac(f[0]);
		if (!mac)
			continue;
		let icon = f[1] == '-' ? 'auto' : lc(f[1]);
		let access = f[2] == '-' ? 'auto' : lc(f[2]);
		if (!ICONS[icon])
			icon = 'auto';
		if (!ACCESS[access])
			access = 'auto';
		if (icon != 'auto' || access != 'auto')
			out[uc(mac)] = { icon: icon, access: access };
	}
	return out;
}

function write_names(map) {
	let macs = sort(keys(map));
	let lines = '';
	for (let mac in macs) {
		let name = map[mac];
		if (length(name))
			lines += sprintf('%s %s\n', mac, encode_b64url(name));
	}
	return write_atomic(NAMES_FILE, lines, 0o600);
}

function write_meta(map) {
	let macs = sort(keys(map));
	let lines = '';
	for (let mac in macs) {
		let m = map[mac];
		let icon = m.icon && m.icon != 'auto' ? m.icon : '-';
		let access = m.access && m.access != 'auto' ? m.access : '-';
		if (icon == '-' && access == '-')
			continue;
		lines += sprintf('%s %s %s\n', mac, icon, access);
	}
	return write_atomic(META_FILE, lines, 0o600);
}

function get_all() {
	let names = read_names();
	let meta = read_meta();
	let out = {}, macs = {}, list = [];
	for (let mac in keys(names))
		macs[mac] = true;
	for (let mac in keys(meta))
		macs[mac] = true;
	for (let mac in keys(macs)) {
		let name = names[mac] ?? '';
		let m = meta[mac] ?? {};
		let icon = m.icon ?? 'auto';
		let access = m.access ?? 'auto';
		if (!length(name) && icon == 'auto' && access == 'auto')
			continue;
		out[mac] = { name: name, icon: icon, access: access };
	}
	return out;
}

function get_one(mac) {
	let m = norm_mac(mac);
	if (!m)
		return null;
	let key = uc(m);
	let all = get_all();
	return all[key] ?? { name: '', icon: 'auto', access: 'auto' };
}

function save(req) {
	if (type(req) != 'object')
		return { ok: false, error: '无效的参数' };
	let mac = norm_mac(req.mac);
	if (!mac)
		return { ok: false, error: '缺少有效的 MAC 地址' };
	let key = uc(mac);
	let names = read_names();
	let meta = read_meta();
	let changed_names = false, changed_meta = false;

	if (exists(req, 'name') && req.name != null) {
		if (type(req.name) != 'string' && req.name != null)
			return { ok: false, error: '设备名称必须为字符串' };
		let name = trim(replace(req.name, /\s+/g, ' '));
		if (length(name) > 64)
			return { ok: false, error: '设备名称不能超过 64 个字符' };
		if (length(name)) {
			names[key] = name;
			changed_names = true;
		} else if (exists(names, key)) {
			delete names[key];
			changed_names = true;
		}
	}

	let cur = meta[key] ?? { icon: 'auto', access: 'auto' };
	let next = { icon: cur.icon ?? 'auto', access: cur.access ?? 'auto' };

	if (exists(req, 'icon') && req.icon != null) {
		if (type(req.icon) != 'string')
			return { ok: false, error: '无效的设备图标' };
		let icon = lc(trim(req.icon));
		if (!length(icon))
			icon = 'auto';
		if (!ICONS[icon])
			return { ok: false, error: '无效的设备图标' };
		if (icon != next.icon) {
			next.icon = icon;
			changed_meta = true;
		}
	}
	if (exists(req, 'access') && req.access != null) {
		if (type(req.access) != 'string')
			return { ok: false, error: '无效的接入方式' };
		let access = lc(trim(req.access));
		if (!length(access))
			access = 'auto';
		if (access == 'ethernet')
			access = 'wired';
		if (access == '2.4ghz')
			access = '2.4g';
		if (access == '5ghz')
			access = '5g';
		if (!ACCESS[access])
			return { ok: false, error: '无效的接入方式' };
		if (access != next.access) {
			next.access = access;
			changed_meta = true;
		}
	}

	if (changed_names && !write_names(names))
		return { ok: false, error: '写入设备名称失败' };
	if (changed_meta) {
		if (next.icon == 'auto' && next.access == 'auto')
			delete meta[key];
		else
			meta[key] = next;
		if (!write_meta(meta))
			return { ok: false, error: '写入设备信息失败' };
	}
	return {
		ok: true,
		mac: mac,
		device: get_one(mac)
	};
}

function trim_spaces(val) {
	return type(val) == 'string' ? trim(val) : '';
}

export { get_all, get_one, save, read_names, read_meta };
