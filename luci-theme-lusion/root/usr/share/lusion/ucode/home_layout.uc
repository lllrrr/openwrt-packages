'use strict';
import { cursor } from 'uci';

const CONFIG = 'lusion';
const SECTION = 'main';
const OPTION = 'home_order';
const WIDTH_OPTION = 'home_widths';
const DEFAULT_ORDER = [ 'path', 'traffic', 'resources', 'clients', 'waninfo', 'pon', 'wifi', 'ports' ];
const DEFAULT_WIDTHS = {
	path: 12, traffic: 8, resources: 4, clients: 8,
	waninfo: 4, pon: 8, wifi: 4, ports: 12
};
const VALID = {
	path: true, traffic: true, resources: true, clients: true,
	waninfo: true, pon: true, wifi: true, ports: true
};

function normalize(raw) {
	let items = [];
	if (type(raw) == 'array')
		items = raw;
	else if (type(raw) == 'string')
		items = split(raw, ',');
	let out = [], seen = {};
	for (let item in items) {
		if (type(item) != 'string')
			continue;
		let id = trim(item);
		if (!VALID[id] || seen[id])
			continue;
		seen[id] = true;
		push(out, id);
	}
	for (let id in DEFAULT_ORDER) {
		if (!seen[id])
			push(out, id);
	}
	return out;
}

function normalize_widths(raw) {
	let widths = {};
	for (let id in DEFAULT_ORDER)
		widths[id] = DEFAULT_WIDTHS[id];
	if (type(raw) == 'string') {
		for (let item in split(raw, ',')) {
			if (type(item) != 'string')
				continue;
			let parts = split(trim(item), ':');
			if (length(parts) != 2)
				continue;
			let id = trim(parts[0]);
			let w = trim(parts[1]);
			if (!VALID[id] || (w != '4' && w != '8' && w != '12'))
				continue;
			widths[id] = (w == '12') ? 12 : ((w == '8') ? 8 : 4);
		}
	}
	return widths;
}

function join_widths(widths) {
	let parts = [];
	for (let id in DEFAULT_ORDER)
		push(parts, id + ':' + widths[id]);
	return join(',', parts);
}

function get() {
	let cfg = cursor();
	let raw = cfg.get(CONFIG, SECTION, OPTION);
	let rawWidths = cfg.get(CONFIG, SECTION, WIDTH_OPTION);
	return { ok: true, order: normalize(raw), widths: normalize_widths(rawWidths) };
}

function save(req) {
	if (type(req) != 'object')
		return { ok: false, error: '无效的参数' };
	let raw = req.order;
	if (type(raw) != 'array' && type(raw) != 'string')
		return { ok: false, error: '无效的首页布局' };
	let order = normalize(raw);
	let cfg = cursor();
	if (cfg.get(CONFIG, SECTION) == null)
		return { ok: false, error: '缺少主题主配置' };
	let hasWidths = (type(req.widths) == 'string' && trim(req.widths) != '');
	let widthsRaw = cfg.get(CONFIG, SECTION, WIDTH_OPTION);
	let widths = normalize_widths(hasWidths ? req.widths : widthsRaw);
	cfg.set(CONFIG, SECTION, OPTION, join(',', order));
	if (hasWidths)
		cfg.set(CONFIG, SECTION, WIDTH_OPTION, join_widths(widths));
	if (!cfg.commit(CONFIG))
		return { ok: false, error: '写入主题配置失败' };
	return { ok: true, order: order, widths: widths };
}

export { get, save };
