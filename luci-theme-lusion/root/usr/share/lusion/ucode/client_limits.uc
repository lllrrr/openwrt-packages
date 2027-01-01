'use strict';
import * as fs from 'fs';
import { cursor } from 'uci';
import { connect as ubus_connect } from 'ubus';
import { norm_mac, read_text, run_cmd } from '/usr/share/lusion/ucode/util.uc';

const SQM_CONFIG = 'sqm-npu';
const SQM_CTL = '/usr/sbin/sqm-npu-ctl';
const NPU_CTL_DEV = '/dev/zx279133-ctl';
const CLIENT_LIMITS_CONFIG = 'client_limits';
const CLIENT_LIMITS_PATH = '/etc/config/client_limits';
const MAX_KBPS = 10000000;
const MAX_RATE = MAX_KBPS * 125;
const MIN_RATE = 5506;

function to_uint(value, maximum) {
	if (type(value) == 'int')
		return value >= 0 && value <= maximum ? value : -1;
	if (type(value) == 'double') {
		let n = int(value);
		return n == value && n >= 0 && n <= maximum ? n : -1;
	}
	if (type(value) == 'string') {
		let s = trim(value);
		if (!match(s, /^[0-9]+$/))
			return -1;
		let n = int(s);
		return n >= 0 && n <= maximum ? n : -1;
	}
	return -1;
}

function bytes_to_kbps(value) {
	let n = to_uint(value, MAX_RATE);
	if (n <= 0)
		return 0;
	let k = int((n + 62) / 125);
	if (n >= MIN_RATE && k < 45)
		k = 45;
	return k;
}

/* ZTE Smart SQM keeps host limits in /etc/config/sqm-npu and applies them
 * through sqm-npu-ctl. Only use it when both the control tool and NPU device
 * exist; otherwise fall back to the stock luci.client-limits RPC. */
function sqm_available() {
	try {
		return !!(fs.access(SQM_CTL, 'x') && fs.stat(NPU_CTL_DEV));
	} catch (e) {
		return false;
	}
}

function sqm_rate_set(mac, up_kbps, down_kbps) {
	let res = run_cmd(sprintf('%s host-limit set %s %d %d', SQM_CTL, mac, up_kbps, down_kbps));
	return res.rc == 0;
}

function sqm_raw(mac) {
	let out = { found: false, up_kbps: 0, down_kbps: 0 };
	try {
		let cfg = cursor();
		cfg.foreach(SQM_CONFIG, 'host_limit', function(s) {
			if (out.found || norm_mac(s.mac) != mac)
				return;
			let up = to_uint(s.up_kbps, MAX_KBPS);
			let down = to_uint(s.down_kbps, MAX_KBPS);
			if (up < 0 || down < 0)
				return;
			out.found = true;
			out.up_kbps = up;
			out.down_kbps = down;
		});
	} catch (e) {}
	return out;
}

function read_client_config() {
	let out = {};
	if (!fs.stat(CLIENT_LIMITS_PATH))
		return out;
	try {
		let cfg = cursor();
		cfg.foreach(CLIENT_LIMITS_CONFIG, 'client', function(s) {
			let mac = norm_mac(s.mac);
			if (!mac)
				return;
			/* Connection-only sections written by luci.client-limits have
			 * no upload/download options; treat missing or invalid rate
			 * fields as zero instead of dropping the connection quota. */
			let up = s.upload == null ? 0 : to_uint(s.upload, MAX_RATE);
			let down = s.download == null ? 0 : to_uint(s.download, MAX_RATE);
			let connections = s.connections == null ? 0 : to_uint(s.connections, 65535);
			if (up < 0) up = 0;
			if (down < 0) down = 0;
			if (connections < 0) connections = 0;
			out[uc(mac)] = {
				sid: s['.name'] ?? '',
				upload: up,
				download: down,
				connections: connections
			};
		});
	} catch (e) {}
	return out;
}

function sqm_limits() {
	let policies = {};
	let cfgLimits = read_client_config();
	try {
		let cfg = cursor();
		cfg.foreach(SQM_CONFIG, 'host_limit', function(s) {
			let mac = norm_mac(s.mac);
			if (!mac)
				return;
			let up_k = to_uint(s.up_kbps, MAX_KBPS);
			let down_k = to_uint(s.down_kbps, MAX_KBPS);
			if (up_k < 0 || down_k < 0)
				return;
			let up = up_k * 125, down = down_k * 125;
			if (!up && !down)
				return;
			let key = uc(mac);
			policies[key] = {
				mac: key,
				upload_bytes_per_sec: up,
				download_bytes_per_sec: down,
				connections: 0
			};
		});
	} catch (e) {}

	for (let key in keys(cfgLimits)) {
		let item = cfgLimits[key];
		if (policies[key]) {
			policies[key].connections = item.connections;
		} else if (item.upload > 0 || item.download > 0 || item.connections > 0) {
			policies[key] = {
				mac: key,
				upload_bytes_per_sec: item.upload,
				download_bytes_per_sec: item.download,
				connections: item.connections
			};
		}
	}
	return policies;
}

function fallback_get() {
	try {
		let ubus = ubus_connect();
		if (!ubus)
			return { ok: false, error: '客户端限速接口不可用' };
		let res = ubus.call('luci.client-limits', 'settings', {});
		if (type(res) != 'object' || res == null)
			return { ok: false, error: '客户端限速接口不可用' };
		return res;
	} catch (e) {
		return { ok: false, error: '客户端限速接口不可用' };
	}
}

function fallback_set(mac, up, down, connections) {
	try {
		let ubus = ubus_connect();
		if (!ubus)
			return { ok: false, error: '客户端限速接口不可用' };
		let res = ubus.call('luci.client-limits', 'set', {
			mac: uc(mac),
			upload_bytes_per_sec: up,
			download_bytes_per_sec: down,
			connections: connections
		});
		if (type(res) == 'object' && res != null)
			return res;
	} catch (e) {}
	return { ok: false, error: '客户端限速接口不可用' };
}

function get() {
	if (!sqm_available())
		return fallback_get();
	return { ok: true, limits: sqm_limits(), backend: 'sqm' };
}

function save(req) {
	if (type(req) != 'object')
		return { ok: false, error: '无效的参数' };
	let mac = norm_mac(req.mac);
	if (!mac)
		return { ok: false, error: '缺少有效的 MAC 地址' };
	let up = to_uint(req.upload_bytes_per_sec, MAX_RATE);
	let down = to_uint(req.download_bytes_per_sec, MAX_RATE);
	let connections = req.connections == null ? 0 : to_uint(req.connections, 65535);
	if (up < 0 || down < 0 || connections < 0)
		return { ok: false, error: 'MAC、速度或连接数无效' };
	if ((up > 0 && up < MIN_RATE) || (down > 0 && down < MIN_RATE))
		return { ok: false, error: 'NPU 最小非零速度约 5.6 KB/s（45 kbps），0 表示不限' };

	if (!sqm_available())
		return fallback_set(mac, up, down, connections);

	let up_kbps = bytes_to_kbps(up);
	let down_kbps = bytes_to_kbps(down);
	let prev = sqm_raw(mac);
	let cfgLimits = read_client_config();
	let existing = cfgLimits[uc(mac)];
	let backup = read_text(CLIENT_LIMITS_PATH);

	if (!sqm_rate_set(mac, up_kbps, down_kbps))
		return { ok: false, error: 'SQM 限速下发失败，配置未保存' };

	let sid = (existing && length(existing.sid)) ? existing.sid : 'client_' + replace(lc(mac), /:/g, '');
	let changed = false;
	try {
		if (!fs.stat(CLIENT_LIMITS_PATH)) {
			try { fs.writefile(CLIENT_LIMITS_PATH, ''); } catch (e) {}
		}
		let cfg = cursor();
		let section = cfg.get(CLIENT_LIMITS_CONFIG, sid);
		if (connections > 0) {
			changed = true;
			if (!section)
				cfg.set(CLIENT_LIMITS_CONFIG, sid, 'client');
			cfg.set(CLIENT_LIMITS_CONFIG, sid, 'mac', mac);
			cfg.set(CLIENT_LIMITS_CONFIG, sid, 'upload', '0');
			cfg.set(CLIENT_LIMITS_CONFIG, sid, 'download', '0');
			cfg.set(CLIENT_LIMITS_CONFIG, sid, 'connections', '' + connections);
		} else if (section && existing && (existing.upload > 0 || existing.download > 0 || existing.connections > 0)) {
			changed = true;
			cfg.delete(CLIENT_LIMITS_CONFIG, sid);
		}
		if (changed && !cfg.commit(CLIENT_LIMITS_CONFIG))
			die('commit');
	} catch (e) {
		if (changed) {
			try { fs.writefile(CLIENT_LIMITS_PATH, backup); } catch (e2) {}
			sqm_rate_set(mac, prev.up_kbps, prev.down_kbps);
		}
		return { ok: false, error: '无法保存配置，已尝试恢复原策略' };
	}

	let policy = {
		mac: uc(mac),
		upload_bytes_per_sec: up_kbps * 125,
		download_bytes_per_sec: down_kbps * 125,
		connections: connections,
		applied: true
	};
	return { ok: true, policy: policy };
}

export { get, save };