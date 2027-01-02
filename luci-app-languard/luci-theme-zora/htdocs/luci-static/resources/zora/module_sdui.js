'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.overview.format as F';
'require zora.rpc as zrpc';
'require zora.widgets as zwidgets';

var esc = dom.esc;
var toast = zrpc.toast;
var CLOSE_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var TOGGLE_CHECK_SVG = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><polyline points="2.2 6.3 4.8 8.9 9.8 3.2"/></svg>';
var DEFAULT_MAX_IPS = 32;
var DEFAULT_MAX_MACS = 128;
var SEC_FOLD_TITLE_RE = /最近|历史|规则|明细|Recent|History|Rules|Archive/i;

function isListBlockCollapsible(block) {
	if (typeof block.collapsible === 'boolean') return block.collapsible;
	var t = block.title;
	if (t && typeof t === 'object') {
		return SEC_FOLD_TITLE_RE.test(String(t.zh || '')) || SEC_FOLD_TITLE_RE.test(String(t.en || ''));
	}
	return SEC_FOLD_TITLE_RE.test(pickText(t));
}

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function asArr(v) { return Array.isArray(v) ? v : []; }
function asObj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }

function pickText(val) {
	if (val == null) return '';
	if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
	if (typeof val === 'object') {
		var lang = (typeof zi18n.getLang === 'function') ? zi18n.getLang() : (zi18n.isEn() ? 'en' : 'zh');
		if (val[lang] != null && val[lang] !== '') return String(val[lang]);
		if (val.en != null && val.en !== '') return String(val.en);
		if (val.zh != null && val.zh !== '') return String(val.zh);
	}
	return '';
}

function toneClass(tone) {
	var t = String(tone || '').trim().toLowerCase();
	if (t === 'ok' || t === 'good') return 'is-ok';
	if (t === 'warn') return 'is-warn';
	if (t === 'danger' || t === 'err' || t === 'bad') return 'is-danger';
	if (t === 'accent' || t === 'info') return 'is-accent';
	return '';
}

function toneColorVar(tone) {
	var t = String(tone || '').trim().toLowerCase();
	if (t === 'ok' || t === 'good') return 'var(--ok)';
	if (t === 'warn') return 'var(--warn)';
	if (t === 'danger' || t === 'err' || t === 'bad') return 'var(--danger)';
	if (t === 'accent' || t === 'info') return 'var(--accent)';
	return '';
}

function isIpv4(s) {
	return /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(String(s || '').trim());
}

function normalizeMac(raw) {
	var s = String(raw == null ? '' : raw).trim().toLowerCase();
	if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$|^(?:[0-9a-f]{2}-){5}[0-9a-f]{2}$/.test(s)) return '';
	s = s.replace(/-/g, ':');
	if (s === '00:00:00:00:00:00' || s === 'ff:ff:ff:ff:ff:ff') return '';
	return s;
}

function isMac(s) {
	return !!normalizeMac(s);
}

function ipv4ToNum(ip) {
	if (!isIpv4(ip)) return 0xffffffff;
	var p = String(ip).trim().split('.');
	return (((Number(p[0]) << 24) >>> 0) + (Number(p[1]) << 16) + (Number(p[2]) << 8) + Number(p[3])) >>> 0;
}

function normalizeLanDevices(listRes, ctrl) {
	var raw = [];
	if (listRes && Array.isArray(listRes.devices) && listRes.devices.length) raw = listRes.devices;
	else if (listRes && Array.isArray(listRes.items) && listRes.items.length) raw = listRes.items;
	else if (Array.isArray(listRes) && listRes.length) raw = listRes;
	else if (ctrl && ctrl.cache && Array.isArray(ctrl.cache.devices) && ctrl.cache.devices.length) raw = ctrl.cache.devices;
	else if (ctrl && ctrl.ov && Array.isArray(ctrl.ov.devInv) && ctrl.ov.devInv.length) raw = ctrl.ov.devInv;
	else if (ctrl && ctrl.ov && ctrl.ov.trafficClients && Array.isArray(ctrl.ov.trafficClients.devices) && ctrl.ov.trafficClients.devices.length) raw = ctrl.ov.trafficClients.devices;

	var byKey = Object.create(null);
	var order = [];
	for (var i = 0; i < raw.length; i++) {
		var d = raw[i];
		if (!d || typeof d !== 'object') continue;
		var ip = isIpv4(d.ip) ? String(d.ip).trim() : '';
		var mac = normalizeMac(d.mac);
		if (!ip && !mac) continue;
		var rawName = String(d.alias || d.name || '').trim();
		var host = String(d.host || d.hostname || '').trim();
		var vendor = String(d.vendor || '').trim();
		var online = d.online !== false;
		var name = rawName || host || vendor || ip || mac;
		var named = !!((rawName && rawName !== ip && rawName.toLowerCase() !== mac) || (host && host !== ip && host.toLowerCase() !== mac));
		var key = mac ? ('m:' + mac) : ('i:' + ip);
		var item = { ip: ip, mac: mac, name: name, host: host, vendor: vendor, online: online, _named: named };
		var prev = byKey[key];
		if (!prev) {
			byKey[key] = item;
			order.push(key);
		} else {
			var preferOnline = item.online && !prev.online;
			var preferName = (item.online === prev.online) && item._named && !prev._named;
			var preferIp = (item.online === prev.online) && (item._named === prev._named) && !!item.ip && !prev.ip;
			if (preferOnline || preferName || preferIp) byKey[key] = item;
		}
	}
	var out = [];
	for (var j = 0; j < order.length; j++) {
		var rec = byKey[order[j]];
		out.push({ ip: rec.ip, mac: rec.mac, name: rec.name, host: rec.host, vendor: rec.vendor, online: rec.online });
	}
	return out;
}

function clampPickerMax(f, type) {
	var defMax = type === 'list_mac' ? DEFAULT_MAX_MACS : DEFAULT_MAX_IPS;
	var raw = (f && f.max_items != null) ? f.max_items : (f ? f.max : null);
	var n = Number(raw);
	if (!isFinite(n) || n < 1) return defMax;
	return Math.max(1, Math.min(512, Math.floor(n)));
}

function normalizePickerToken(raw, type) {
	var s = String(raw == null ? '' : raw).trim();
	if (!s) return '';
	if (type === 'list_mac') return normalizeMac(s);
	return isIpv4(s) ? s : '';
}

function parsePickerInitial(raw, type, maxItems) {
	var parts = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[\s,;，；]+/);
	var out = [], seen = Object.create(null);
	for (var i = 0; i < parts.length; i++) {
		var norm = normalizePickerToken(parts[i], type);
		if (!norm || seen[norm]) continue;
		seen[norm] = true;
		out.push(norm);
		if (maxItems > 0 && out.length >= maxItems) break;
	}
	return out;
}

function buildDeviceLookup(lanDevices, type) {
	var isMacMode = type === 'list_mac';
	var map = Object.create(null);
	var list = asArr(lanDevices);
	for (var i = 0; i < list.length; i++) {
		var d = list[i];
		if (!d || typeof d !== 'object') continue;
		var val = isMacMode ? normalizeMac(d.mac) : (isIpv4(d.ip) ? String(d.ip).trim() : '');
		if (!val) continue;
		var prev = map[val];
		if (!prev || (d.online && !prev.online)) map[val] = d;
	}
	return map;
}

function renderPickerChipsHtml(picker, lanDevices) {
	var p = asObj(picker);
	var type = p.type === 'list_mac' ? 'list_mac' : 'list_ip';
	var selected = asArr(p.selected);
	if (!selected.length) {
		var defHint = type === 'list_mac'
			? L('未选择设备，点击下方局域网设备或输入 MAC 添加', 'No devices selected — pick from LAN below or enter a MAC')
			: L('未选择设备，点击下方局域网设备或输入 IPv4 添加', 'No devices selected — pick from LAN below or enter an IPv4');
		return '<span class="zora-field-hint">' + esc(p.emptyHint || defHint) + '</span>';
	}
	var key = String(p.key || '');
	var devMap = buildDeviceLookup(lanDevices, type);
	return selected.map(function(val) {
		var dev = devMap[val];
		var devName = (dev && dev.name && dev.name.toLowerCase() !== val.toLowerCase()) ? dev.name : '';
		var tipParts = [];
		if (devName) tipParts.push(devName);
		if (dev && dev.ip && dev.ip !== val) tipParts.push(dev.ip);
		tipParts.push(val);
		if (dev && dev.mac && dev.mac !== val) tipParts.push(dev.mac);
		if (dev && dev.vendor && dev.vendor !== devName) tipParts.push(dev.vendor);
		return '<span class="z-chip" data-sdui-picker-sel="' + esc(key) + '" data-sdui-picker-val="' + esc(val) + '">' +
			'<span title="' + esc(tipParts.join(' · ')) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">' +
				(devName ? (esc(devName) + ' · ') : '') +
				'<span class="mono">' + esc(val) + '</span>' +
			'</span>' +
			'<button type="button" class="zora-chip-x" data-sdui-picker-rm="' + esc(key) + '" data-sdui-picker-val="' + esc(val) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button>' +
		'</span>';
	}).join('');
}

function renderPickerPoolHtml(picker, lanDevices) {
	var p = asObj(picker);
	var type = p.type === 'list_mac' ? 'list_mac' : 'list_ip';
	var isMacMode = type === 'list_mac';
	var key = String(p.key || '');
	var selected = asArr(p.selected);
	var selMap = Object.create(null);
	for (var i = 0; i < selected.length; i++) selMap[selected[i]] = true;

	var q = String(p.filter || '').trim().toLowerCase();
	var byVal = Object.create(null);
	var vals = [];
	var devs = asArr(lanDevices);
	for (var j = 0; j < devs.length; j++) {
		var d = devs[j];
		if (!d || typeof d !== 'object') continue;
		var val = isMacMode ? normalizeMac(d.mac) : (isIpv4(d.ip) ? String(d.ip).trim() : '');
		if (!val) continue;
		if (q) {
			var hay = (String(d.name || '') + ' ' + String(d.host || '') + ' ' + String(d.vendor || '') + ' ' + String(d.ip || '') + ' ' + String(d.mac || '')).toLowerCase();
			if (hay.indexOf(q) === -1) continue;
		}
		var prev = byVal[val];
		if (!prev) {
			byVal[val] = { dev: d, val: val };
			vals.push(val);
		} else if (d.online && !prev.dev.online) {
			byVal[val] = { dev: d, val: val };
		}
	}

	var list = vals.map(function(v) { return byVal[v]; });
	list.sort(function(a, b) {
		var sa = selMap[a.val] ? 0 : 1, sb = selMap[b.val] ? 0 : 1;
		if (sa !== sb) return sa - sb;
		var oa = a.dev.online ? 0 : 1, ob = b.dev.online ? 0 : 1;
		if (oa !== ob) return oa - ob;
		var na = ipv4ToNum(a.dev.ip), nb = ipv4ToNum(b.dev.ip);
		if (na !== nb) return na - nb;
		return String(a.dev.name || a.val).localeCompare(String(b.dev.name || b.val));
	});

	if (!list.length) {
		var emptyMsg = isMacMode
			? (q ? L('未匹配到局域网设备，可直接输入 MAC 回车添加', 'No matching LAN devices — enter a MAC above to add') : L('暂无局域网设备，可直接输入 MAC 回车添加', 'No LAN devices loaded — enter a MAC above to add'))
			: (q ? L('未匹配到局域网设备，可直接输入 IPv4 回车添加', 'No matching LAN devices — enter an IPv4 above to add') : L('暂无局域网设备，可直接输入 IPv4 回车添加', 'No LAN devices loaded — enter an IPv4 above to add'));
		return '<div class="z-empty is-inline" style="width:100%;">' + esc(emptyMsg) + '</div>';
	}

	return list.map(function(entry) {
		var dev = entry.dev;
		var val = entry.val;
		var on = !!selMap[val];
		var hasName = !!(dev.name && dev.name.toLowerCase() !== val.toLowerCase());
		var tipParts = [];
		if (hasName) tipParts.push(dev.name);
		if (dev.ip && dev.ip !== val) tipParts.push(dev.ip);
		tipParts.push(val);
		if (dev.mac && dev.mac !== val) tipParts.push(dev.mac);
		if (dev.vendor && dev.vendor !== dev.name) tipParts.push(dev.vendor);
		var dotCls = dev.online ? 'z-status-dot is-ok' : 'z-status-dot is-muted';
		var dotStyle = dev.online ? ' style="background:var(--ok);"' : '';
		var dotAndLabel = hasName
			? ('<span class="' + dotCls + '"' + dotStyle + ' aria-hidden="true"></span><span style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(dev.name) + '</span>' +
				'<span class="mono" style="opacity:0.78;flex-shrink:0;">' + esc(val) + '</span>')
			: ('<span class="' + dotCls + '"' + dotStyle + ' aria-hidden="true"></span><span class="mono">' + esc(val) + '</span>');
		return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-sdui-picker-toggle="' + esc(key) + '" data-sdui-picker-val="' + esc(val) + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(tipParts.join(' · ')) + '">' +
			'<span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span>' +
			dotAndLabel +
		'</button>';
	}).join('');
}

function findByAttr(root, attr, val) {
	if (!root || typeof root.querySelectorAll !== 'function') return null;
	var els = root.querySelectorAll('[' + attr + ']');
	for (var i = 0; i < els.length; i++) {
		if (els[i].getAttribute(attr) === val) return els[i];
	}
	return null;
}

function syncPickerDom(cardEl, cur, key, opts) {
	if (!cardEl || !cur || !cur.pickers) return;
	var p = cur.pickers[key];
	if (!p) return;
	if (!(opts && opts.poolOnly)) {
		var hid = findByAttr(cardEl, 'data-sdui-field', key);
		if (hid) hid.value = p.selected.join(', ');
		var cnt = p.selected.length;
		var cntEl = findByAttr(cardEl, 'data-sdui-picker-count', key);
		if (cntEl) {
			cntEl.textContent = cnt + ' / ' + p.max;
			cntEl.hidden = cnt === 0;
		}
		var clrEl = findByAttr(cardEl, 'data-sdui-picker-clear', key);
		if (clrEl) {
			clrEl.hidden = cnt === 0;
			clrEl.disabled = cnt === 0;
		}
		var chipsEl = findByAttr(cardEl, 'data-sdui-picker-chips', key);
		if (chipsEl) chipsEl.innerHTML = renderPickerChipsHtml(p, cur.lanDevices);
	}
	var poolEl = findByAttr(cardEl, 'data-sdui-picker-pool', key);
	if (poolEl) poolEl.innerHTML = renderPickerPoolHtml(p, cur.lanDevices);
}

function refreshPickersForDevices(cardEl, cur) {
	if (!cardEl || !cur || cur.closed || !cur.pickers) return;
	var keys = Object.keys(cur.pickers);
	for (var i = 0; i < keys.length; i++) {
		var key = keys[i];
		var p = cur.pickers[key];
		if (!p) continue;
		var chipsEl = findByAttr(cardEl, 'data-sdui-picker-chips', key);
		if (chipsEl) chipsEl.innerHTML = renderPickerChipsHtml(p, cur.lanDevices);
		var poolEl = findByAttr(cardEl, 'data-sdui-picker-pool', key);
		if (poolEl) poolEl.innerHTML = renderPickerPoolHtml(p, cur.lanDevices);
	}
}

function addPickerManualInput(cardEl, cur, key) {
	if (!cardEl || !cur || !cur.pickers) return;
	var p = cur.pickers[key];
	if (!p) return;
	var inp = findByAttr(cardEl, 'data-sdui-picker-filter', key);
	var raw = String((inp ? inp.value : p.filter) || '').trim();
	if (!raw) return;
	var parts = raw.split(/[\s,;，；]+/);
	var valid = [], invalid = [], seen = Object.create(null);
	for (var i = 0; i < parts.length; i++) {
		var tok = parts[i].trim();
		if (!tok) continue;
		var norm = normalizePickerToken(tok, p.type);
		if (!norm) { invalid.push(tok); continue; }
		if (seen[norm]) continue;
		seen[norm] = true;
		valid.push(norm);
	}
	if (invalid.length > 0 || !valid.length) {
		var bad = invalid[0] || raw;
		toast(p.type === 'list_mac'
			? L('请输入有效的 MAC 地址：' + bad, 'Enter a valid MAC address: ' + bad)
			: L('请输入有效的 IPv4 地址：' + bad, 'Enter a valid IPv4 address: ' + bad), 'warn');
		return;
	}
	var existing = Object.create(null);
	for (var j = 0; j < p.selected.length; j++) existing[p.selected[j]] = true;
	var toAdd = [];
	for (var k = 0; k < valid.length; k++) {
		if (!existing[valid[k]]) toAdd.push(valid[k]);
	}
	if (!toAdd.length) {
		toast(p.type === 'list_mac'
			? L('该 MAC 已在列表中', 'MAC is already selected')
			: L('该 IPv4 已在列表中', 'IPv4 is already selected'), 'info');
		if (inp) inp.value = '';
		p.filter = '';
		syncPickerDom(cardEl, cur, key, { poolOnly: true });
		return;
	}
	if (p.selected.length + toAdd.length > p.max) {
		toast(L('最多可选择 ' + p.max + ' 项', 'At most ' + p.max + ' items allowed'), 'warn');
		return;
	}
	for (var m = 0; m < toAdd.length; m++) p.selected.push(toAdd[m]);
	if (inp) inp.value = '';
	p.filter = '';
	syncPickerDom(cardEl, cur, key);
}

function isSafeInspectIp(s) {
	var v = String(s || '').trim();
	if (!v || v.length > 64) return false;
	return isIpv4(v) || /^[0-9a-fA-F:]{2,45}$/.test(v);
}

function isSafeAction(s) {
	return /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(String(s || '').trim());
}

function unwrapSchema(res) {
	if (!res || typeof res !== 'object') return null;
	if (res.success === false || res.ok === false) return null;
	var data = (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) ? res.data : res;
	if (!data || typeof data !== 'object' || Number(data.schema_version) !== 1) return null;
	return data;
}

function sduiConfirm(message, opts) {
	var o = Object.assign({ message: message }, opts || {});
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.confirm === 'function')
		return window.ZoraShell.confirm(o);
	if (typeof window !== 'undefined' && typeof window.confirm === 'function')
		return Promise.resolve(window.confirm(message));
	return Promise.resolve(true);
}

function renderGeoBadgeInner(txt, geoCc) {
	var cc = String(geoCc || '').trim().toUpperCase();
	if (/^[A-Z]{2}$/.test(cc) && zwidgets && typeof zwidgets.formatCountryHtml === 'function') {
		var svg = (typeof zwidgets.flagSvgHtml === 'function') ? zwidgets.flagSvgHtml(cc) : '';
		if (svg) {
			return '<span class="zora-geo-wrap">' + svg + (txt ? ('<span class="zora-geo-txt">' + esc(txt) + '</span>') : '') + '</span>';
		}
		if (!txt) return zwidgets.formatCountryHtml(cc);
		return zwidgets.formatCountryHtml(cc) + ' ' + esc(txt);
	}
	return esc(txt);
}

function renderBadgesHtml(badges) {
	var arr = asArr(badges);
	if (!arr.length) return '';
	var out = [];
	for (var i = 0; i < arr.length; i++) {
		var item = arr[i];
		if (item == null) continue;
		var isObj = (typeof item === 'object' && !Array.isArray(item));
		var txt = (isObj && item.text !== undefined) ? pickText(item.text) : pickText(item);
		var geoCc = (isObj && item.geo_cc != null) ? String(item.geo_cc).trim() : '';
		if (!txt && !/^[A-Za-z]{2}$/.test(geoCc)) continue;
		var isApp = isObj && (String(item.kind || '').trim().toLowerCase() === 'app' || item.app === true);
		if (isApp && txt) {
			var icoHtml = (zicons && typeof zicons.appBadgeHTML === 'function')
				? zicons.appBadgeHTML(txt, String(item.app_class || ''), 13, 'is-micro')
				: '';
			out.push('<span class="z-tag is-app" title="' + dom.esc(txt) + '">' + icoHtml + '<span class="z-tag-lbl">' + dom.esc(txt) + '</span></span>');
			continue;
		}
		var dscpCls = !geoCc ? F.dscpPillCls(txt, true) : '';
		if (dscpCls) {
			out.push('<span class="badge-pill ' + dscpCls + ' mono">' + dom.esc(txt) + '</span>');
			continue;
		}
		var tc = (isObj && item.tone) ? toneClass(item.tone) : '';
		var inner = renderGeoBadgeInner(txt, geoCc);
		if (tc) {
			out.push('<span class="z-status ' + tc + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + inner + '</span></span>');
		} else {
			out.push('<span class="z-tag">' + inner + '</span>');
		}
	}
	return out.join('');
}

function renderBlocksHtml(blocks, opts) {
	var arr = asArr(blocks);
	if (!arr.length) return '<div class="zora-empty">' + esc(L('暂无数据', 'No data')) + '</div>';
	var canInspect = !!(opts && typeof opts.openInspector === 'function');
	var parts = [];
	for (var i = 0; i < arr.length; i++) {
		var b = asObj(arr[i]);
		var type = String(b.type || '').trim().toLowerCase();
		if (type === 'kpi') {
			var items = asArr(b.items);
			if (!items.length) continue;
			var kpiCols = items.map(function(it) {
				var o = asObj(it);
				var val = pickText(o.value);
				var lbl = pickText(o.label);
				var sub = pickText(o.sub);
				var col = toneColorVar(o.tone);
				return '<div class="zora-sdui-kpi">' +
					'<div class="zora-kpi-val mono tabular" style="font-size:16px;' + (col ? ('color:' + col + ';') : '') + '">' + esc(val || '—') + '</div>' +
					(lbl ? '<div class="zora-kpi-lbl" style="overflow:hidden;text-overflow:ellipsis;">' + esc(lbl) + '</div>' : '') +
					(sub ? '<div class="zora-kpi-sub mono tabular">' + esc(sub) + '</div>' : '') +
				'</div>';
			}).join('');
			parts.push('<div class="zora-sdui-kpis">' + kpiCols + '</div>');
		} else if (type === 'kv') {
			var rows = asArr(b.rows);
			if (!rows.length) continue;
			var kvTitle = pickText(b.title);
			var kvRows = rows.map(function(r) {
				var ro = asObj(r);
				var k = pickText(ro.key);
				var v = pickText(ro.value);
				var col = toneColorVar(ro.tone);
				var monoCls = ro.mono !== false ? ' mono tabular' : '';
				return '<div class="zora-sdui-kv-row">' +
					'<span style="color:var(--ink-muted);flex-shrink:0;max-width:48%;overflow-wrap:anywhere;">' + esc(k) + '</span>' +
					'<span class="' + monoCls.trim() + '" style="color:' + (col || 'var(--ink-primary)') + ';text-align:right;min-width:0;overflow-wrap:anywhere;">' + esc(v || '—') + '</span>' +
				'</div>';
			}).join('');
			parts.push(
				'<div style="display:flex;flex-direction:column;gap:5px;min-width:0;max-width:100%;">' +
					(kvTitle ? '<div class="zora-mod-ver-sec-lbl">' + esc(kvTitle) + '</div>' : '') +
					'<div class="zora-sdui-kv">' + kvRows + '</div>' +
				'</div>'
			);
		} else if (type === 'list') {
			var lTitle = pickText(b.title);
			var lItems = asArr(b.items);
			var lBody = '';
			if (!lItems.length) {
				lBody = '<div class="zora-sdui-empty">' + esc(pickText(b.empty) || L('暂无记录', 'No items')) + '</div>';
			} else {
				lBody = '<div class="zora-sdui-list">' + lItems.map(function(it) {
					var io = asObj(it);
					var title = pickText(io.title);
					var meta = pickText(io.meta);
					var itemBadges = asArr(io.badges);
					var itemGeoCc = (io.geo_cc != null && /^[A-Za-z]{2}$/.test(String(io.geo_cc).trim())) ? String(io.geo_cc).trim().toUpperCase() : '';
					if (itemGeoCc && !itemBadges.some(function(bg) { return bg && typeof bg === 'object' && bg.geo_cc; })) {
						itemBadges = [{ text: pickText(io.geo_label || io.geo_text || ''), geo_cc: itemGeoCc }].concat(itemBadges);
					}
					var badgesHtml = renderBadgesHtml(itemBadges);
					var ip = (canInspect && isSafeInspectIp(io.inspect_ip)) ? String(io.inspect_ip).trim() : '';
					var attrs = ip ? (' data-sdui-inspect-ip="' + esc(ip) + '" role="button" tabindex="0"') : '';
					return '<div class="zora-sdui-row' + (ip ? ' is-interactive' : '') + '"' + attrs + '>' +
						'<div class="zora-mod-ver-info">' +
							'<div class="zora-mod-ver-top">' +
								'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(title || '—') + '</strong>' +
								badgesHtml +
							'</div>' +
							(meta ? '<div class="zora-mod-ver-sub mono">' + esc(meta) + '</div>' : '') +
						'</div>' +
					'</div>';
				}).join('') + '</div>';
			}
			if (lTitle) {
				var lMeta = pickText(b.meta) || String(lItems.length);
				if (isListBlockCollapsible(b)) {
					var foldKey = String(b.key || b.id || ('list_' + i));
					var foldMap = (opts && opts.foldState && typeof opts.foldState === 'object') ? opts.foldState : null;
					var isOpen = (foldMap && Object.prototype.hasOwnProperty.call(foldMap, foldKey)) ? !!foldMap[foldKey] : (b.default_open === true);
					parts.push(
						'<details class="zora-fold zora-sdui-fold" data-sdui-fold="' + esc(foldKey) + '"' + (isOpen ? ' open' : '') + '>' +
							'<summary class="zora-fold-sum">' +
								'<span class="zora-fold-left"><span class="zora-fold-title">' + esc(lTitle) + '</span></span>' +
								'<span class="zora-fold-meta mono tabular"><span>' + esc(lMeta) + '</span><span class="zora-fold-chev" aria-hidden="true">▸</span></span>' +
							'</summary>' +
							'<div class="zora-fold-body">' + lBody + '</div>' +
						'</details>'
					);
				} else {
					parts.push(
						'<div class="zora-mod-ver-sec">' +
							'<div class="zora-sec-head">' +
								'<span class="zora-sec-title">' + esc(lTitle) + '</span>' +
								'<span class="zora-sec-meta mono tabular">' + esc(lMeta) + '</span>' +
							'</div>' +
							lBody +
						'</div>'
					);
				}
			} else {
				parts.push('<div class="zora-mod-ver-sec">' + lBody + '</div>');
			}
		} else if (type === 'badge') {
			var bHtml = renderBadgesHtml(b.items);
			if (bHtml) parts.push('<div class="zora-mod-meta-tags">' + bHtml + '</div>');
		} else if (type === 'empty') {
			parts.push('<div class="z-empty is-inline">' + esc(pickText(b.text) || L('暂无数据', 'No data')) + '</div>');
		}
	}
	if (!parts.length) return '<div class="zora-empty">' + esc(L('暂无数据', 'No data')) + '</div>';
	return '<div class="zora-set-stack" style="gap:10px;min-width:0;max-width:100%;">' + parts.join('') + '</div>';
}

function bindInspectDelegation(el, opts) {
	if (!el || typeof el.addEventListener !== 'function') return;
	el._sduiOpts = opts || null;
	if (el._sduiInspectBound) return;
	el._sduiInspectBound = true;
	var trigger = function(target) {
		var row = target && target.closest ? target.closest('[data-sdui-inspect-ip]') : null;
		if (!row || !el.contains(row)) return;
		var ip = String(row.getAttribute('data-sdui-inspect-ip') || '').trim();
		var curOpts = el._sduiOpts;
		if (ip && isSafeInspectIp(ip) && curOpts && typeof curOpts.openInspector === 'function') {
			curOpts.openInspector(ip, '', false);
		}
	};
	el.addEventListener('click', function(ev) { trigger(ev.target); });
	el.addEventListener('keydown', function(ev) {
		if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
			var row = ev.target && ev.target.closest ? ev.target.closest('[data-sdui-inspect-ip]') : null;
			if (row) { ev.preventDefault(); trigger(row); }
		}
	});
}

function applyStatusPill(pillEl, statusPill) {
	if (!pillEl) return;
	var tc = 'is-muted', txt = '—';
	if (statusPill && typeof statusPill === 'object') {
		tc = toneClass(statusPill.tone) || 'is-muted';
		txt = pickText(statusPill.text) || '—';
	} else if (statusPill != null && String(statusPill) !== '') {
		txt = String(statusPill);
	}
	pillEl.className = 'z-status ' + tc;
	pillEl.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(txt) + '</span>';
}

function renderCard(schema, bodyEl, pillEl, opts) {
	var s = asObj(schema);
	var card = asObj(s.card);
	if (pillEl) applyStatusPill(pillEl, card.status_pill);
	if (!bodyEl) return;
	bodyEl._sduiFoldOpen = bodyEl._sduiFoldOpen || {};
	if (typeof bodyEl.querySelectorAll === 'function') {
		var prevFolds = bodyEl.querySelectorAll('details[data-sdui-fold]');
		for (var fi = 0; fi < prevFolds.length; fi++) {
			var pdet = prevFolds[fi];
			var pkey = pdet.getAttribute('data-sdui-fold');
			if (!pkey) continue;
			var pClosing = (pdet.classList && pdet.classList.contains('is-closing')) || pdet._zoraDetState === 'closing';
			bodyEl._sduiFoldOpen[pkey] = !!(pdet.open && !pClosing);
		}
	}
	var renderOpts = Object.assign({}, opts || {}, { foldState: bodyEl._sduiFoldOpen });
	var nextHtml = renderBlocksHtml(card.blocks, renderOpts);
	if (bodyEl._sduiLastHtml !== nextHtml || !bodyEl.firstElementChild) {
		if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.patchHtmlAnchored === 'function') {
			window.ZoraShell.patchHtmlAnchored(bodyEl, nextHtml);
			bodyEl._sduiLastHtml = nextHtml;
		} else {
			// iOS Safari lacks CSS overflow-anchor; lock height across innerHTML swap and compensate above-viewport height deltas.
			var canAnchor = typeof window !== 'undefined' && typeof bodyEl.getBoundingClientRect === 'function';
			var prevScrollY = canAnchor ? (window.scrollY || window.pageYOffset || 0) : 0;
			var prevH = canAnchor ? (bodyEl.offsetHeight || 0) : 0;
			var rectBottom = (canAnchor && prevH > 0) ? bodyEl.getBoundingClientRect().bottom : 0;
			var isAbove = canAnchor && prevScrollY > 0 && prevH > 0 && rectBottom <= 0;
			var prevMinH = (prevH > 0 && bodyEl.style) ? bodyEl.style.minHeight : '';
			if (prevH > 0 && bodyEl.style) bodyEl.style.minHeight = prevH + 'px';
			bodyEl.innerHTML = nextHtml;
			bodyEl._sduiLastHtml = nextHtml;
			if (prevH > 0 && bodyEl.style) bodyEl.style.minHeight = prevMinH;
			if (canAnchor) {
				var newH = bodyEl.offsetHeight || 0;
				if (isAbove && newH > 0 && newH !== prevH) {
					if (typeof window.scrollBy === 'function') window.scrollBy(0, newH - prevH);
				} else if (prevScrollY > 0 && (window.scrollY || window.pageYOffset || 0) < prevScrollY - 2 && newH >= prevH - 4) {
					if (typeof window.scrollTo === 'function') window.scrollTo(window.scrollX || 0, prevScrollY);
				}
			}
		}
		if (typeof bodyEl.querySelectorAll === 'function') {
			var folds = bodyEl.querySelectorAll('details[data-sdui-fold]');
			for (var fj = 0; fj < folds.length; fj++) {
				(function(det) {
					if (typeof det.addEventListener !== 'function') return;
					det.addEventListener('toggle', function() {
						var fk = det.getAttribute('data-sdui-fold');
						if (!fk) return;
						bodyEl._sduiFoldOpen = bodyEl._sduiFoldOpen || {};
						var closing = (det.classList && det.classList.contains('is-closing')) || det._zoraDetState === 'closing';
						bodyEl._sduiFoldOpen[fk] = !!(det.open && !closing);
						if (typeof window !== 'undefined' && window.ZoraShell && window.ZoraShell.syncScrollFades) {
							window.ZoraShell.syncScrollFades(bodyEl);
						}
					});
				})(folds[fj]);
			}
		}
	}
	bindInspectDelegation(bodyEl, opts);
}

function actionBtnClass(tone) {
	var t = String(tone || '').trim().toLowerCase();
	if (t === 'danger') return 'btn-ghost is-xs is-danger-txt';
	if (t === 'accent' || t === 'ok') return 'btn-tactile is-xs is-primary';
	return 'btn-tactile is-xs';
}

function renderFieldsHtml(fields, actRegistry, pickerMap, lanDevices) {
	var arr = asArr(fields);
	if (!arr.length) return '';
	var rows = [];
	for (var i = 0; i < arr.length; i++) {
		var f = asObj(arr[i]);
		var type = String(f.type || '').trim().toLowerCase();
		var key = String(f.key || '').trim();
		var lbl = pickText(f.label) || key;
		var desc = pickText(f.desc || f.hint);
		if (type === 'action') {
			var actName = String(f.action || '').trim();
			if (!isSafeAction(actName)) continue;
			var actIdx = actRegistry.length;
			actRegistry.push({ label: lbl, action: actName, params: asObj(f.params), tone: f.tone, confirm: f.confirm });
			rows.push(
				'<div class="zora-compact-row" style="justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:var(--surface-recessed);border:1px solid var(--hairline);">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="font-size:var(--fs-sm);font-weight:500;color:var(--ink-primary);">' + esc(lbl) + '</div>' +
						(desc ? '<div class="zora-field-hint">' + esc(desc) + '</div>' : '') +
					'</div>' +
					'<button type="button" class="' + actionBtnClass(f.tone) + '" data-sdui-act-idx="' + actIdx + '">' + esc(pickText(f.button_label) || lbl) + '</button>' +
				'</div>'
			);
			continue;
		}
		if (!key) continue;
		if (type === 'bool') {
			var checked = !!f.value;
			rows.push(
				'<div class="zora-compact-row" style="justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:var(--surface-recessed);border:1px solid var(--hairline);">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="font-size:var(--fs-sm);font-weight:500;color:var(--ink-primary);">' + esc(lbl) + '</div>' +
						(desc ? '<div class="zora-field-hint">' + esc(desc) + '</div>' : '') +
					'</div>' +
					'<button type="button" class="zora-switch" role="switch" aria-checked="' + (checked ? 'true' : 'false') + '" aria-label="' + esc(lbl) + '" data-sdui-field="' + esc(key) + '" data-sdui-type="bool"></button>' +
				'</div>'
			);
		} else if (type === 'select') {
			var curVal = f.value == null ? '' : String(f.value);
			var optsHtml = asArr(f.options).map(function(o) {
				var ov = (o && typeof o === 'object') ? String(o.value != null ? o.value : '') : String(o == null ? '' : o);
				var ol = (o && typeof o === 'object') ? (pickText(o.label) || ov) : ov;
				return '<option value="' + esc(ov) + '"' + (ov === curVal ? ' selected' : '') + '>' + esc(ol) + '</option>';
			}).join('');
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<select class="zora-select" data-sdui-field="' + esc(key) + '" data-sdui-type="select">' + optsHtml + '</select>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		} else if (type === 'number') {
			var nVal = (f.value != null && isFinite(Number(f.value))) ? String(f.value) : '';
			var minAttr = (f.min != null && isFinite(Number(f.min))) ? (' min="' + esc(String(f.min)) + '"') : '';
			var maxAttr = (f.max != null && isFinite(Number(f.max))) ? (' max="' + esc(String(f.max)) + '"') : '';
			var stepAttr = (f.step != null && isFinite(Number(f.step))) ? (' step="' + esc(String(f.step)) + '"') : '';
			var phNum = pickText(f.placeholder);
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<input type="number" class="zora-input tabular" data-sdui-field="' + esc(key) + '" data-sdui-type="number" value="' + esc(nVal) + '"' + minAttr + maxAttr + stepAttr + (phNum ? (' placeholder="' + esc(phNum) + '"') : '') + '>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		} else if (type === 'list_ip' || type === 'list_mac') {
			var maxItems = clampPickerMax(f, type);
			var selected = parsePickerInitial(f.value, type, maxItems);
			var emptyHint = pickText(f.empty) || '';
			var pickerObj = { key: key, type: type, max: maxItems, selected: selected, filter: '', emptyHint: emptyHint };
			if (pickerMap) pickerMap[key] = pickerObj;
			var selLen = selected.length;
			var defPh = type === 'list_mac'
				? L('搜索设备名 / IP / MAC，或输入 aa:bb:cc:dd:ee:ff 回车添加…', 'Search name / IP / MAC, or type aa:bb:cc:dd:ee:ff and press Enter…')
				: L('搜索设备名 / IP / MAC，或输入 IPv4 回车添加…', 'Search name / IP / MAC, or type IPv4 and press Enter…');
			var phVal = pickText(f.placeholder) || defPh;
			var ariaFilter = type === 'list_mac'
				? L('搜索局域网设备或输入 MAC', 'Search LAN devices or enter MAC')
				: L('搜索局域网设备或输入 IPv4', 'Search LAN devices or enter IPv4');
			rows.push(
				'<section class="zora-field" data-sdui-picker="' + esc(key) + '" data-sdui-picker-type="' + type + '" style="gap:8px;width:100%;min-width:0;">' +
					'<input type="hidden" data-sdui-field="' + esc(key) + '" data-sdui-type="' + type + '" data-sdui-max="' + maxItems + '" value="' + esc(selected.join(', ')) + '">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;">' +
						'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
							'<span>' + esc(lbl) + '</span>' +
							'<span class="badge-pill is-xs mono tabular" data-sdui-picker-count="' + esc(key) + '"' + (selLen ? '' : ' hidden') + '>' + esc(selLen + ' / ' + maxItems) + '</span>' +
						'</div>' +
						'<button type="button" class="btn-ghost is-xs" data-sdui-picker-clear="' + esc(key) + '"' + (selLen ? '' : ' hidden disabled') + '>' + esc(L('清空', 'Clear')) + '</button>' +
					'</div>' +
					'<div class="zora-chip-list zora-ag-sel-chips" data-sdui-picker-chips="' + esc(key) + '">' + renderPickerChipsHtml(pickerObj, lanDevices) + '</div>' +
					'<div class="zora-ag-editor">' +
						'<div style="display:flex;gap:6px;align-items:center;min-width:0;">' +
							'<input type="text" class="zora-input" data-sdui-picker-filter="' + esc(key) + '" autocomplete="off" style="flex:1 1 auto;min-width:0;" placeholder="' + esc(phVal) + '" aria-label="' + esc(ariaFilter) + '">' +
							'<button type="button" class="btn-ghost" data-sdui-picker-add="' + esc(key) + '" style="flex-shrink:0;">' + esc(L('添加', 'Add')) + '</button>' +
						'</div>' +
						'<div class="zora-ag-pool" data-sdui-picker-pool="' + esc(key) + '" style="max-height:148px;">' + renderPickerPoolHtml(pickerObj, lanDevices) + '</div>' +
					'</div>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</section>'
			);
		} else {
			var tVal = f.value == null ? '' : String(f.value);
			var phTxt = pickText(f.placeholder);
			rows.push(
				'<label class="zora-field">' +
					'<span>' + esc(lbl) + '</span>' +
					'<input type="text" class="zora-input" data-sdui-field="' + esc(key) + '" data-sdui-type="text" value="' + esc(tVal) + '"' + (phTxt ? (' placeholder="' + esc(phTxt) + '"') : '') + '>' +
					(desc ? '<span class="zora-field-hint">' + esc(desc) + '</span>' : '') +
				'</label>'
			);
		}
	}
	return rows.join('');
}

function renderSectionsHtml(sections, actRegistry) {
	var arr = asArr(sections);
	if (!arr.length) return '';
	var out = [];
	for (var i = 0; i < arr.length; i++) {
		var sec = asObj(arr[i]);
		var title = pickText(sec.title);
		var items = asArr(sec.items);
		var headActHtml = '';
		if (sec.header_action && typeof sec.header_action === 'object') {
			var ha = sec.header_action;
			var haName = String(ha.action || '').trim();
			if (isSafeAction(haName)) {
				var haLbl = pickText(ha.label) || haName;
				var haIdx = actRegistry.length;
				actRegistry.push({ label: haLbl, action: haName, params: asObj(ha.params), tone: ha.tone, confirm: ha.confirm });
				headActHtml = '<button type="button" class="' + actionBtnClass(ha.tone) + '" data-sdui-act-idx="' + haIdx + '">' + esc(haLbl) + '</button>';
			}
		}
		var bodyHtml = '';
		if (!items.length) {
			bodyHtml = '<div class="z-empty is-inline">' + esc(pickText(sec.empty) || L('暂无记录', 'No items')) + '</div>';
		} else {
			bodyHtml = '<div class="zora-mod-ver-list">' + items.map(function(it) {
				var io = asObj(it);
				var itTitle = pickText(io.title);
				var itMeta = pickText(io.meta);
				var badgesHtml = renderBadgesHtml(io.badges);
				var rowActs = asArr(io.actions).map(function(a) {
					var ao = asObj(a);
					var aName = String(ao.action || '').trim();
					if (!isSafeAction(aName)) return '';
					var aLbl = pickText(ao.label) || aName;
					var aIdx = actRegistry.length;
					actRegistry.push({ label: aLbl, action: aName, params: asObj(ao.params), tone: ao.tone, confirm: ao.confirm });
					return '<button type="button" class="' + actionBtnClass(ao.tone) + '" data-sdui-act-idx="' + aIdx + '">' + esc(aLbl) + '</button>';
				}).filter(Boolean).join('');
				return '<div class="zora-mod-ver-row">' +
					'<div class="zora-mod-ver-info">' +
						'<div class="zora-mod-ver-top">' +
							'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(itTitle || '—') + '</strong>' +
							badgesHtml +
						'</div>' +
						(itMeta ? '<div class="zora-mod-ver-sub mono">' + esc(itMeta) + '</div>' : '') +
					'</div>' +
					(rowActs ? '<div class="zora-btn-row" style="flex-shrink:0;">' + rowActs + '</div>' : '') +
				'</div>';
			}).join('') + '</div>';
		}
		out.push(
			'<div class="zora-mod-ver-sec">' +
				'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
					'<div class="zora-mod-ver-sec-lbl">' + esc(title) + '</div>' +
					headActHtml +
				'</div>' +
				bodyHtml +
			'</div>'
		);
	}
	return out.join('');
}

function collectFormPayload(formEl) {
	var payload = {};
	var inputs = formEl ? formEl.querySelectorAll('[data-sdui-field]') : [];
	for (var i = 0; i < inputs.length; i++) {
		var el = inputs[i];
		var key = String(el.getAttribute('data-sdui-field') || '').trim();
		var type = String(el.getAttribute('data-sdui-type') || 'text').trim().toLowerCase();
		if (!key) continue;
		if (type === 'bool') {
			payload[key] = el.getAttribute('aria-checked') === 'true';
		} else if (type === 'number') {
			var raw = String(el.value || '').trim();
			var n = raw === '' ? NaN : Number(raw);
			if (!isFinite(n)) return { error: L('字段「' + key + '」必须是有效数字', 'Field "' + key + '" must be a valid number') };
			var minStr = el.getAttribute('min'), maxStr = el.getAttribute('max');
			if (minStr != null && minStr !== '' && n < Number(minStr))
				return { error: L('字段「' + key + '」不能小于 ' + minStr, 'Field "' + key + '" must be ≥ ' + minStr) };
			if (maxStr != null && maxStr !== '' && n > Number(maxStr))
				return { error: L('字段「' + key + '」不能大于 ' + maxStr, 'Field "' + key + '" must be ≤ ' + maxStr) };
			payload[key] = n;
		} else if (type === 'list_ip' || type === 'list_mac') {
			var rawList = String(el.value || '').trim();
			var maxAttrVal = el.getAttribute('data-sdui-max');
			var maxCap = (maxAttrVal != null && maxAttrVal !== '' && isFinite(Number(maxAttrVal)) && Number(maxAttrVal) > 0) ? Math.floor(Number(maxAttrVal)) : 0;
			var items = [];
			if (rawList) {
				var tokens = rawList.split(/[\s,;，；]+/);
				var seen = Object.create(null);
				for (var j = 0; j < tokens.length; j++) {
					var tok = tokens[j].trim();
					if (!tok) continue;
					if (type === 'list_ip') {
						if (!isIpv4(tok)) return { error: L('无效的 IPv4 地址：' + tok, 'Invalid IPv4 address: ' + tok) };
						if (!seen[tok]) { seen[tok] = true; items.push(tok); }
					} else {
						var normMac = normalizeMac(tok);
						if (!normMac) return { error: L('无效的 MAC 地址：' + tok, 'Invalid MAC address: ' + tok) };
						if (!seen[normMac]) { seen[normMac] = true; items.push(normMac); }
					}
				}
			}
			if (maxCap > 0 && items.length > maxCap) {
				return { error: L('字段「' + key + '」最多允许 ' + maxCap + ' 项', 'Field "' + key + '" allows at most ' + maxCap + ' items') };
			}
			payload[key] = items;
		} else {
			payload[key] = String(el.value == null ? '' : el.value);
		}
	}
	return { payload: payload };
}

function stopStateTimer(st) {
	if (!st) return;
	if (st.timer) { clearTimeout(st.timer); st.timer = null; }
}

function closeConfig(ctrl, cardEl) {
	var target = cardEl || (ctrl && ctrl._sduiCard) || null;
	if (target && target._sduiState) {
		target._sduiState.closed = true;
		target._sduiState.token++;
		stopStateTimer(target._sduiState);
		target._sduiState = null;
	}
	if (ctrl && ctrl._sduiCard === target) ctrl._sduiCard = null;
}

function openConfig(ctrl, cardEl, modMeta) {
	if (!cardEl) return Promise.resolve();
	closeConfig(ctrl, cardEl);
	var meta = asObj(modMeta);
	var modId = String(meta.id || (ctrl && ctrl._activeModuleConfig) || '').trim();
	if (!modId || typeof zrpc.callModuleRead !== 'function') {
		cardEl.innerHTML = '<div class="zora-empty">' + esc(L('模块配置接口不可用', 'Module config RPC unavailable')) + '</div>';
		return Promise.resolve();
	}
	var state = {
		modId: modId,
		meta: meta,
		token: 1,
		closed: false,
		timer: null,
		pollMs: 5000,
		schema: null,
		actions: [],
		lanDevices: normalizeLanDevices(null, ctrl),
		pickers: Object.create(null)
	};
	cardEl._sduiState = state;
	if (ctrl) ctrl._sduiCard = cardEl;

	var isAlive = function() {
		if (state.closed || cardEl._sduiState !== state) return false;
		if (ctrl && (ctrl._destroyed || ctrl.section !== 'modules' || ctrl._activeModuleConfig !== modId)) return false;
		if (cardEl.hidden) return false;
		if (cardEl.isConnected === false) return false;
		return true;
	};

	var inspectOpts = {
		openInspector: function(ip, mac, focusLim) {
			if (ctrl && ctrl.ov && typeof ctrl.ov.openInspector === 'function')
				ctrl.ov.openInspector(ip, mac, focusLim);
		}
	};

	var fetchSchema = function() {
		return Promise.resolve(zrpc.callModuleRead(modId, 'ui_schema', '{}')).then(function(res) {
			var sc = unwrapSchema(res);
			if (!sc) throw new Error((res && (res.error || res.message)) || L('模块未返回有效的 ui_schema v1', 'Module did not return a valid ui_schema v1'));
			return sc;
		});
	};

	var refreshOverviewWidget = function() {
		if (ctrl && ctrl.ov && ctrl.ov.zwidgets && typeof ctrl.ov.zwidgets.refreshSduiByModId === 'function') {
			try { ctrl.ov.zwidgets.refreshSduiByModId(modId); } catch (e) {}
		}
	};

	var schedulePoll = function() {
		stopStateTimer(state);
		if (!isAlive()) return;
		var tok = state.token;
		state.timer = setTimeout(function() {
			state.timer = null;
			if (!isAlive() || state.token !== tok) return;
			fetchSchema().then(function(nextSchema) {
				if (!isAlive() || state.token !== tok) return;
				state.schema = nextSchema;
				state.pollMs = Math.max(2, Number(nextSchema.poll_sec) || 5) * 1000;
				// Patch ONLY live preview + header status pill so user form edits are NEVER clobbered.
				var liveBox = cardEl.querySelector ? cardEl.querySelector('[data-sdui-live-preview]') : null;
				var pillEl = cardEl.querySelector ? cardEl.querySelector('#zora-sdui-cfg-pill') : null;
				renderCard(nextSchema, liveBox, pillEl, inspectOpts);
			}).catch(function() {}).finally(function() {
				if (isAlive() && state.token === tok) schedulePoll();
			});
		}, state.pollMs);
	};

	var paintFull = function(schema) {
		state.schema = schema;
		state.pollMs = Math.max(2, Number(schema.poll_sec) || 5) * 1000;
		var card = asObj(schema.card);
		var cfg = asObj(schema.config);
		var title = pickText(card.title) || String(meta.name || meta.display_name || modId);
		var badge = pickText(card.badge) || (meta.version ? ('v' + String(meta.version)) : 'SDUI');
		var desc = pickText(card.desc) || String(meta.description || '');
		var fields = asArr(cfg.fields);
		var sections = asArr(cfg.sections);
		var writeAction = String(cfg.write_action || '').trim();
		var hasSaveFields = fields.some(function(f) { return f && String(f.type || '').toLowerCase() !== 'action' && f.key; });
		var actions = [];
		var pickers = Object.create(null);
		var fieldsHtml = renderFieldsHtml(fields, actions, pickers, state.lanDevices);
		var sectionsHtml = renderSectionsHtml(sections, actions);
		state.actions = actions;
		state.pickers = pickers;

		var formBlock = '';
		if (fieldsHtml) {
			formBlock =
				'<div class="zora-set-stack" data-sdui-form="1" style="gap:10px;">' +
					fieldsHtml +
					(hasSaveFields && isSafeAction(writeAction)
						? '<div class="zora-btn-row"><button type="button" class="btn-tactile is-primary" data-sdui-submit="1">' + esc(pickText(cfg.submit_label) || L('保存配置', 'Save Config')) + '</button></div>'
						: '') +
				'</div>';
		}

		var liveBlock = (Array.isArray(card.blocks) && card.blocks.length)
			? '<div class="zora-mod-ver-sec">' +
				'<div class="zora-mod-ver-sec-lbl">' + esc(L('实时状态', 'Live Status')) + '</div>' +
				'<div data-sdui-live-preview="1"></div>' +
			'</div>'
			: '';

		var sectionsBlock = sectionsHtml
			? '<div class="zora-set-stack" data-sdui-sections="1" style="gap:12px;">' + sectionsHtml + '</div>'
			: '';

		cardEl.innerHTML =
			'<div class="card-head">' +
				'<div style="min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<h2 class="card-title">' + esc(title) + '</h2>' +
						'<span class="z-status is-muted" id="zora-sdui-cfg-pill"><span class="z-status-dot" aria-hidden="true"></span><span>—</span></span>' +
						(badge ? '<span class="z-tag">' + esc(badge) + '</span>' : '') +
					'</div>' +
					(desc ? '<p class="zora-card-desc">' + esc(desc) + '</p>' : '') +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-ghost is-sm" id="zora-ext-mod-set-close">' + esc(L('收起', 'Close')) + '</button>' +
				'</div>' +
			'</div>' +
			'<div class="zora-set-stack">' +
				liveBlock +
				formBlock +
				sectionsBlock +
			'</div>';

		var liveBox = cardEl.querySelector ? cardEl.querySelector('[data-sdui-live-preview]') : null;
		var pillEl = cardEl.querySelector ? cardEl.querySelector('#zora-sdui-cfg-pill') : null;
		if (liveBox || pillEl) renderCard(schema, liveBox, pillEl, inspectOpts);
	};

	state.isAlive = isAlive;
	state.fetchSchema = fetchSchema;
	state.paintFull = paintFull;
	state.schedulePoll = schedulePoll;
	state.refreshOverviewWidget = refreshOverviewWidget;

	if (!cardEl._sduiClickBound && typeof cardEl.addEventListener === 'function') {
		cardEl._sduiClickBound = true;
		cardEl.addEventListener('click', function(ev) {
			var cur = cardEl._sduiState;
			if (!cur || cur.closed) return;
			var t = ev.target;
			if (!t || !t.closest) return;

			var clrBtn = t.closest('[data-sdui-picker-clear]');
			if (clrBtn && cardEl.contains(clrBtn)) {
				ev.preventDefault();
				var clrKey = clrBtn.getAttribute('data-sdui-picker-clear');
				var clrP = cur.pickers && cur.pickers[clrKey];
				if (!clrP || !clrP.selected.length) return;
				clrP.selected = [];
				syncPickerDom(cardEl, cur, clrKey);
				return;
			}

			var rmBtn = t.closest('[data-sdui-picker-rm]');
			if (rmBtn && cardEl.contains(rmBtn)) {
				ev.preventDefault();
				var rmKey = rmBtn.getAttribute('data-sdui-picker-rm');
				var rmP = cur.pickers && cur.pickers[rmKey];
				if (!rmP) return;
				var rmVal = normalizePickerToken(rmBtn.getAttribute('data-sdui-picker-val'), rmP.type);
				if (!rmVal) return;
				rmP.selected = rmP.selected.filter(function(x) { return x !== rmVal; });
				syncPickerDom(cardEl, cur, rmKey);
				return;
			}

			var togBtn = t.closest('[data-sdui-picker-toggle]');
			if (togBtn && cardEl.contains(togBtn)) {
				ev.preventDefault();
				var togKey = togBtn.getAttribute('data-sdui-picker-toggle');
				var togP = cur.pickers && cur.pickers[togKey];
				if (!togP) return;
				var togVal = normalizePickerToken(togBtn.getAttribute('data-sdui-picker-val'), togP.type);
				if (!togVal) return;
				var pos = togP.selected.indexOf(togVal);
				if (pos >= 0) {
					togP.selected.splice(pos, 1);
				} else {
					if (togP.selected.length >= togP.max) {
						toast(L('最多可选择 ' + togP.max + ' 项', 'At most ' + togP.max + ' items allowed'), 'warn');
						return;
					}
					togP.selected.push(togVal);
				}
				syncPickerDom(cardEl, cur, togKey);
				return;
			}

			var addBtn = t.closest('[data-sdui-picker-add]');
			if (addBtn && cardEl.contains(addBtn)) {
				ev.preventDefault();
				addPickerManualInput(cardEl, cur, addBtn.getAttribute('data-sdui-picker-add'));
				return;
			}

			var sw = t.closest('button.zora-switch[data-sdui-field]');
			if (sw && cardEl.contains(sw)) {
				ev.preventDefault();
				var nextOn = sw.getAttribute('aria-checked') !== 'true';
				sw.setAttribute('aria-checked', nextOn ? 'true' : 'false');
				return;
			}

			var subBtn = t.closest('[data-sdui-submit]');
			if (subBtn && cardEl.contains(subBtn)) {
				ev.preventDefault();
				if (subBtn.disabled) return;
				var cfg = asObj(cur.schema && cur.schema.config);
				var wAct = String(cfg.write_action || '').trim();
				if (!isSafeAction(wAct) || typeof zrpc.callModuleWrite !== 'function') return;
				var formEl = cardEl.querySelector ? cardEl.querySelector('[data-sdui-form]') : null;
				var collected = collectFormPayload(formEl);
				if (collected.error) { toast(collected.error, 'warn'); return; }
				subBtn.disabled = true;
				var tok = cur.token;
				Promise.resolve(zrpc.callModuleWrite(cur.modId, wAct, JSON.stringify(collected.payload))).then(function(res) {
					if (res && (res.success === false || res.ok === false))
						throw new Error(res.error || res.message || L('保存失败', 'Save failed'));
					toast(L('配置已保存', 'Configuration saved'), 'ok');
					cur.refreshOverviewWidget();
					return cur.fetchSchema().then(function(fresh) {
						if (!cur.isAlive() || cur.token !== tok) return;
						cur.paintFull(fresh);
						cur.schedulePoll();
					});
				}).catch(function(err) {
					toast(L('保存失败: ', 'Save failed: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() {
					if (subBtn) subBtn.disabled = false;
				});
				return;
			}

			var actBtn = t.closest('[data-sdui-act-idx]');
			if (actBtn && cardEl.contains(actBtn)) {
				ev.preventDefault();
				if (actBtn.disabled) return;
				var idx = Number(actBtn.getAttribute('data-sdui-act-idx'));
				var act = (isFinite(idx) && idx >= 0 && idx < cur.actions.length) ? cur.actions[idx] : null;
				if (!act || !isSafeAction(act.action) || typeof zrpc.callModuleWrite !== 'function') return;
				var execAct = function() {
					actBtn.disabled = true;
					var tok2 = cur.token;
					return Promise.resolve(zrpc.callModuleWrite(cur.modId, act.action, JSON.stringify(act.params || {}))).then(function(res) {
						if (res && (res.success === false || res.ok === false))
							throw new Error(res.error || res.message || L('操作失败', 'Action failed'));
						toast(L('已执行：' + act.label, 'Completed: ' + act.label), 'ok');
						cur.refreshOverviewWidget();
						return cur.fetchSchema().then(function(fresh) {
							if (!cur.isAlive() || cur.token !== tok2) return;
							cur.paintFull(fresh);
							cur.schedulePoll();
						});
					}).catch(function(err) {
						toast(L('操作失败: ', 'Action failed: ') + ((err && err.message) || ''), 'danger');
					}).finally(function() {
						if (actBtn) actBtn.disabled = false;
					});
				};
				if (act.confirm) {
					var cMsg = (typeof act.confirm === 'boolean')
						? L('确认执行「' + act.label + '」？', 'Confirm "' + act.label + '"?')
						: pickText(act.confirm);
					sduiConfirm(cMsg, {
						title: act.label,
						confirmText: act.label,
						danger: String(act.tone || '').toLowerCase() === 'danger'
					}).then(function(ok) { if (ok && !cur.closed) execAct(); });
				} else {
					execAct();
				}
			}
		});
	}

	if (!cardEl._sduiInputBound && typeof cardEl.addEventListener === 'function') {
		cardEl._sduiInputBound = true;
		cardEl.addEventListener('input', function(ev) {
			var cur = cardEl._sduiState;
			if (!cur || cur.closed) return;
			var t = ev && ev.target;
			var inp = (t && t.closest) ? t.closest('[data-sdui-picker-filter]') : null;
			if (!inp || !cardEl.contains(inp)) return;
			var key = inp.getAttribute('data-sdui-picker-filter');
			var p = cur.pickers && cur.pickers[key];
			if (!p) return;
			p.filter = String(inp.value || '');
			syncPickerDom(cardEl, cur, key, { poolOnly: true });
		});
	}

	if (!cardEl._sduiKeyBound && typeof cardEl.addEventListener === 'function') {
		cardEl._sduiKeyBound = true;
		cardEl.addEventListener('keydown', function(ev) {
			var cur = cardEl._sduiState;
			if (!cur || cur.closed) return;
			if (!ev || ev.key !== 'Enter') return;
			var t = ev.target;
			var inp = (t && t.closest) ? t.closest('[data-sdui-picker-filter]') : null;
			if (!inp || !cardEl.contains(inp)) return;
			ev.preventDefault();
			addPickerManualInput(cardEl, cur, inp.getAttribute('data-sdui-picker-filter'));
		});
	}

	var initTok = state.token;
	if (typeof zrpc.callList === 'function') {
		var listPromise;
		try { listPromise = Promise.resolve(zrpc.callList('0')); } catch (e) { listPromise = null; }
		if (listPromise) {
			listPromise.then(function(listRes) {
				if (!isAlive() || state.token !== initTok) return;
				state.lanDevices = normalizeLanDevices(listRes, ctrl);
				refreshPickersForDevices(cardEl, state);
			}).catch(function() {});
		}
	}

	return fetchSchema().then(function(schema) {
		if (!isAlive() || state.token !== initTok) return;
		paintFull(schema);
		schedulePoll();
	}).catch(function(err) {
		if (!isAlive() || state.token !== initTok) return;
		cardEl.innerHTML = '<div class="zora-empty">' + esc(L('加载模块配置失败: ', 'Failed to load module config: ') + ((err && err.message) || '')) + '</div>';
	});
}

return baseclass.extend({
	pickText: pickText,
	toneClass: toneClass,
	unwrapSchema: unwrapSchema,
	isIpv4: isIpv4,
	normalizeMac: normalizeMac,
	isMac: isMac,
	ipv4ToNum: ipv4ToNum,
	normalizeLanDevices: normalizeLanDevices,
	collectFormPayload: collectFormPayload,
	renderCard: renderCard,
	openConfig: openConfig,
	closeConfig: closeConfig
});
