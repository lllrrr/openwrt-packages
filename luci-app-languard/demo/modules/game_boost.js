'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.dom as dom';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.icons as zicons';

var esc = (dom && dom.esc) ? dom.esc : zrpc.esc;
var safeCall = zrpc.safeCall;
var toast = zrpc.toast;
var MODULE_ID = 'zora.game.boost';
var WIDGET_ID = 'game_boost';
var LIVE_POLL_MS = 3000;
var MAX_TARGET_IPS = 32;
var CLOSE_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var TOGGLE_CHECK_SVG = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><polyline points="2.2 6.3 4.8 8.9 9.8 3.2"/></svg>';

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function asArray(v) { return Array.isArray(v) ? v : []; }
function asObject(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function gEl(id) { return (typeof document !== 'undefined' && document) ? document.getElementById(id) : null; }

function unwrapRead(res) {
	if (!res || typeof res !== 'object') return null;
	if (res.success === false || res.ok === false) return null;
	if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) return res.data;
	return res;
}

function responseError(res, fallback) {
	var src = (res && typeof res === 'object' && res.data && typeof res.data === 'object' && res.data.ok === false) ? res.data : res;
	var e = (src && typeof src === 'object') ? (src.error || src.message || src.detail || src.status) : '';
	e = String(e == null ? '' : e).trim();
	return e || fallback;
}

function zConfirm(msg, opts) {
	if (zui && typeof zui.confirm === 'function') return zui.confirm(msg, opts || {});
	return Promise.resolve(typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(msg) : false);
}

function fmtBytes(n) {
	var v = Number(n);
	if (!isFinite(v) || v < 0) return '0 B';
	if (typeof zrpc.fmtBytes === 'function') return zrpc.fmtBytes(v);
	if (v < 1024) return Math.round(v) + ' B';
	if (v < 1048576) return (v / 1024).toFixed(1) + ' KB';
	if (v < 1073741824) return (v / 1048576).toFixed(2) + ' MB';
	return (v / 1073741824).toFixed(2) + ' GB';
}

function fmtMb(n) {
	var v = Number(n);
	if (!isFinite(v) || v <= 0) return '0.00 MB';
	if (v < 10240) return fmtBytes(v);
	return (v / 1048576).toFixed(2) + ' MB';
}

function fmtCount(n) {
	var v = Number(n);
	if (!isFinite(v) || v < 0) return '0';
	if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M';
	if (v >= 10000) return (v / 1000).toFixed(1) + 'k';
	return String(Math.round(v));
}

function fmtNum(n, digits) {
	var v = Number(n);
	if (!isFinite(v)) return '0';
	return digits > 0 ? v.toFixed(digits) : String(Math.round(v));
}

function fmtDuration(sec) {
	var s = Math.max(0, Math.floor(Number(sec) || 0));
	var h = Math.floor(s / 3600);
	var m = Math.floor((s % 3600) / 60);
	var r = s % 60;
	if (h > 0) return h + 'h ' + m + 'm';
	if (m > 0) return m + 'm ' + r + 's';
	return r + 's';
}

function fmtClock(ts) {
	var n = Number(ts);
	if (!isFinite(n) || n <= 0) return '—';
	if (typeof zrpc.fmtTime === 'function') return zrpc.fmtTime(n);
	if (dom && typeof dom.fmtClockHM === 'function') return dom.fmtClockHM(n);
	var d = new Date(n > 1e12 ? n : n * 1000);
	var pad = function(x) { return (x < 10 ? '0' : '') + x; };
	return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function fmtPortRange(minP, maxP) {
	var lo = Number(minP), hi = Number(maxP);
	if (!isFinite(lo) || lo <= 0) return '—';
	if (!isFinite(hi) || hi <= 0 || hi === lo) return ':' + Math.round(lo);
	return ':' + Math.round(lo) + '–' + Math.round(hi);
}

function renderGeoBadgeHtml(ccRaw, geoRaw) {
	var cc = String(ccRaw || '').trim().toUpperCase();
	var geo = String(geoRaw || '').trim();
	if (!cc && !geo) return '';
	var title = (cc && geo) ? (cc + ' · ' + geo) : (geo || cc);
	if (cc && typeof zwidgets !== 'undefined' && zwidgets && typeof zwidgets.formatCountryHtml === 'function') {
		var ccHtml = zwidgets.formatCountryHtml(cc);
		if (ccHtml) {
			return '<span class="badge-pill is-xs" title="' + esc(title) + '">' +
				ccHtml + (geo ? ('<span style="margin-left:4px;">' + esc(geo) + '</span>') : '') +
			'</span>';
		}
	}
	var txt = (cc && geo) ? ('[' + cc + '] ' + geo) : (geo || ('[' + cc + ']'));
	return '<span class="badge-pill is-xs" title="' + esc(title) + '">' + esc(txt) + '</span>';
}

function renderAppTagHtml(appRaw, titleRaw) {
	var app = String(appRaw || '').trim();
	if (!app) return '';
	var icoHtml = (typeof zicons !== 'undefined' && zicons && typeof zicons.appBadgeHTML === 'function')
		? zicons.appBadgeHTML(app, 'game', 13, 'is-micro')
		: '';
	var title = String(titleRaw || app).trim() || app;
	return '<span class="z-tag is-app" title="' + esc(title) + '">' +
		icoHtml +
		'<span class="z-tag-lbl">' + esc(app) + '</span>' +
	'</span>';
}

function renderTagBadgesHtml(labelRaw, appRaw, fallbackRaw) {
	var lbl = String(labelRaw || '').trim();
	var app = String(appRaw || '').trim();
	var fb = String(fallbackRaw || '').trim();
	var appTip = L('Zora AppID 自动识别', 'Auto-identified by Zora AppID');
	var html = '';
	if (lbl) {
		if (app && app === lbl) {
			html += renderAppTagHtml(app, appTip);
		} else {
			html += '<span class="badge-pill is-xs is-accent">' + esc(lbl) + '</span>';
			if (app) html += renderAppTagHtml(app, appTip);
		}
	} else if (app) {
		html += renderAppTagHtml(app, appTip);
	} else if (fb) {
		html += '<span class="badge-pill is-xs">' + esc(fb) + '</span>';
	}
	return html;
}

function normalizeQosConsumer(raw) {
	var o = asObject(raw);
	var kind = String(o.kind || 'none').trim().toLowerCase() || 'none';
	var active = o.active === true;
	var detail = String(o.detail || '').trim() || 'No DSCP-aware QoS shaper detected';
	return { kind: kind, active: active, detail: detail };
}

function qosConsumerMeta(raw) {
	var qc = normalizeQosConsumer(raw);
	if (qc.active) {
		return {
			active: true,
			kind: qc.kind,
			cls: 'is-ok',
			text: qc.detail
		};
	}
	if (qc.kind === 'cake_besteffort') {
		return {
			active: false,
			kind: qc.kind,
			cls: 'is-warn',
			text: L('CAKE besteffort（忽略 DSCP EF），仅打标不排队', 'CAKE besteffort (ignores DSCP EF) — tagging only, no queue priority')
		};
	}
	return {
		active: false,
		kind: qc.kind,
		cls: 'is-warn',
		text: L('未检测到 QoSmate / SQM CAKE (diffserv)，仅打标不排队', 'No QoSmate / SQM CAKE (diffserv) detected — tagging only, no queue priority')
	};
}

function nftStatusMeta(live, cfg) {
	var raw = String((live && live.nft_status) || '').trim().toLowerCase();
	var enabled = live && typeof live.enabled === 'boolean' ? live.enabled : (cfg && typeof cfg.enabled === 'boolean' ? cfg.enabled : true);
	var autoTag = live && typeof live.auto_tag_ef === 'boolean' ? live.auto_tag_ef : (cfg && typeof cfg.auto_tag_ef === 'boolean' ? cfg.auto_tag_ef : true);
	var hasQosField = !!(live && live.qos_consumer && typeof live.qos_consumer === 'object');
	var qc = normalizeQosConsumer(live && live.qos_consumer);
	if (raw === 'disabled' || raw === 'off' || raw === 'inactive' || raw === 'paused' || (!enabled || !autoTag)) {
		return { cls: '', text: L('未启用', 'Disabled'), raw: raw || 'disabled' };
	}
	if (raw === 'unavailable' || raw === 'error' || raw === 'failed' || raw === 'missing' || raw === 'no_nft' || raw === 'no_wan') {
		return { cls: 'is-warn', text: L('不可用', 'Unavailable'), raw: raw };
	}
	if (raw === 'active' || raw === 'ok' || raw === 'enabled' || raw === 'applied' || raw === 'ready') {
		if (hasQosField && !qc.active) {
			return { cls: 'is-warn', text: L('仅打标 EF · 缺少 QoS 队列', 'Tagging EF · No QoS Shaper'), raw: raw };
		}
		return { cls: 'is-ok', text: L('EF 精准加标生效', 'EF Tagging Active'), raw: raw };
	}
	if (raw) return { cls: 'is-warn', text: L('不可用', 'Unavailable') + ' (' + raw + ')', raw: raw };
	return { cls: '', text: L('未启用', 'Disabled'), raw: '' };
}

function isIpv4(s) {
	var str = String(s == null ? '' : s).trim();
	if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(str)) return false;
	var parts = str.split('.');
	for (var i = 0; i < 4; i++) {
		var seg = parts[i];
		if (seg.length > 1 && seg.charCodeAt(0) === 48) return false;
		var n = Number(seg);
		if (!isFinite(n) || n < 0 || n > 255) return false;
	}
	return true;
}

function ipv4ToNum(ip) {
	if (!isIpv4(ip)) return 4294967295;
	var p = ip.split('.');
	return (((Number(p[0]) * 256 + Number(p[1])) * 256 + Number(p[2])) * 256 + Number(p[3]));
}

function parseTargetIps(raw) {
	var parts = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[\s,;，；]+/);
	var out = [], seen = Object.create(null);
	for (var i = 0; i < parts.length; i++) {
		var ip = String(parts[i] == null ? '' : parts[i]).trim();
		if (!ip || !isIpv4(ip) || seen[ip]) continue;
		seen[ip] = true;
		out.push(ip);
		if (out.length >= MAX_TARGET_IPS) break;
	}
	return out;
}

function parseManualIpv4Input(raw) {
	var parts = String(raw == null ? '' : raw).split(/[\s,;，；]+/);
	var valid = [], invalid = [], seen = Object.create(null);
	for (var i = 0; i < parts.length; i++) {
		var tok = parts[i].trim();
		if (!tok) continue;
		if (!isIpv4(tok)) {
			invalid.push(tok);
			continue;
		}
		if (seen[tok]) continue;
		seen[tok] = true;
		valid.push(tok);
	}
	return { valid: valid, invalid: invalid };
}

function normalizeLanDevices(listRes, ctrl) {
	var raw = [];
	if (listRes && Array.isArray(listRes.devices) && listRes.devices.length) {
		raw = listRes.devices;
	} else if (Array.isArray(listRes) && listRes.length) {
		raw = listRes;
	} else if (ctrl && ctrl.cache && Array.isArray(ctrl.cache.devices) && ctrl.cache.devices.length) {
		raw = ctrl.cache.devices;
	} else if (ctrl && ctrl.ov && Array.isArray(ctrl.ov.devInv) && ctrl.ov.devInv.length) {
		raw = ctrl.ov.devInv;
	}
	var byIp = Object.create(null);
	var order = [];
	for (var i = 0; i < raw.length; i++) {
		var d = raw[i];
		if (!d || typeof d !== 'object') continue;
		var ip = String(d.ip || '').trim();
		if (!isIpv4(ip)) continue;
		var rawName = String(d.name || d.alias || '').trim();
		var host = String(d.host || '').trim();
		var vendor = String(d.vendor || '').trim();
		var mac = String(d.mac || '').trim();
		var online = d.online !== false;
		var name = rawName || host || vendor || ip;
		var named = !!(rawName || host);
		var item = {
			ip: ip,
			name: name,
			host: host,
			vendor: vendor,
			mac: mac,
			online: online,
			_named: named
		};
		var prev = byIp[ip];
		if (!prev) {
			byIp[ip] = item;
			order.push(ip);
		} else {
			var preferOnline = item.online && !prev.online;
			var preferName = (item.online === prev.online) && item._named && !prev._named;
			if (preferOnline || preferName) byIp[ip] = item;
		}
	}
	var out = [];
	for (var j = 0; j < order.length; j++) {
		var rec = byIp[order[j]];
		out.push({
			ip: rec.ip,
			name: rec.name,
			host: rec.host,
			vendor: rec.vendor,
			mac: rec.mac,
			online: rec.online
		});
	}
	return out;
}

function renderPickerChipsHtml(picker) {
	var selected = asArray(picker && picker.selected);
	if (!selected.length) {
		return '<span class="zora-field-hint">' + esc(L('未选择特定终端，默认监测全部局域网设备', 'None selected — monitoring all LAN devices by default')) + '</span>';
	}
	var devByIp = (picker && picker.devByIp) || {};
	return selected.map(function(ip) {
		var dev = devByIp[ip];
		var devName = (dev && dev.name && dev.name !== ip) ? dev.name : '';
		var tipParts = [];
		if (devName) tipParts.push(devName);
		tipParts.push(ip);
		if (dev && dev.mac) tipParts.push(dev.mac);
		if (dev && dev.vendor && dev.vendor !== devName) tipParts.push(dev.vendor);
		return '<span class="z-chip" data-gb-sel-ip="' + esc(ip) + '">' +
			'<span title="' + esc(tipParts.join(' · ')) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">' +
				(devName ? (esc(devName) + ' · ') : '') +
				'<span class="mono">' + esc(ip) + '</span>' +
			'</span>' +
			'<button type="button" class="zora-chip-x" data-gb-remove-ip="' + esc(ip) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button>' +
		'</span>';
	}).join('');
}

function renderPickerPoolHtml(picker) {
	var devices = asArray(picker && picker.devices);
	var selected = asArray(picker && picker.selected);
	var selMap = Object.create(null);
	for (var i = 0; i < selected.length; i++) selMap[selected[i]] = true;
	var q = String((picker && picker.filter) || '').trim().toLowerCase();

	var list = [];
	for (var j = 0; j < devices.length; j++) {
		var d = devices[j];
		if (!d || !d.ip) continue;
		if (q) {
			var hay = (String(d.name || '') + ' ' + String(d.host || '') + ' ' + String(d.vendor || '') + ' ' + String(d.ip || '') + ' ' + String(d.mac || '')).toLowerCase();
			if (hay.indexOf(q) === -1) continue;
		}
		list.push(d);
	}
	list.sort(function(a, b) {
		var sa = selMap[a.ip] ? 0 : 1;
		var sb = selMap[b.ip] ? 0 : 1;
		if (sa !== sb) return sa - sb;
		var oa = a.online ? 0 : 1;
		var ob = b.online ? 0 : 1;
		if (oa !== ob) return oa - ob;
		return ipv4ToNum(a.ip) - ipv4ToNum(b.ip);
	});

	if (!list.length) {
		return '<div class="z-empty is-inline" style="width:100%;">' + esc(L('未匹配到局域网设备，可直接输入 IPv4 回车添加', 'No matching LAN devices — enter an IPv4 above to add')) + '</div>';
	}

	return list.map(function(dev) {
		var on = !!selMap[dev.ip];
		var hasName = !!(dev.name && dev.name !== dev.ip);
		var tipParts = [];
		if (hasName) tipParts.push(dev.name);
		tipParts.push(dev.ip);
		if (dev.mac) tipParts.push(dev.mac);
		if (dev.vendor && dev.vendor !== dev.name) tipParts.push(dev.vendor);
		var dotHtml = dev.online
			? '<span class="z-status-dot is-ok" style="background:var(--ok);" aria-hidden="true"></span>'
			: '<span class="z-status-dot is-muted" aria-hidden="true"></span>';
		var labelHtml = hasName
			? ('<span style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(dev.name) + '</span>' +
				'<span class="mono" style="opacity:0.78;flex-shrink:0;">' + esc(dev.ip) + '</span>')
			: ('<span class="mono">' + esc(dev.ip) + '</span>');
		return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-gb-toggle-ip="' + esc(dev.ip) + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(tipParts.join(' · ')) + '">' +
			'<span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span>' +
			dotHtml +
			labelHtml +
		'</button>';
	}).join('');
}

function renderLiveInnerHtml(live, cfg) {
	var lv = asObject(live);
	var cf = asObject(cfg);
	var st = nftStatusMeta(lv, cf);
	var qm = qosConsumerMeta(lv.qos_consumer);
	var wan = String(lv.wan_iface || cf.resolved_wan_iface || cf.wan_iface || 'auto');
	var efPkts = Number(lv.ef_packets || 0);
	var efBytes = Number(lv.ef_bytes || 0);
	var flows = asArray(lv.active_flows);

	var statusBar =
		'<div class="zora-compact-row" style="gap:8px;align-items:center;">' +
			'<div class="zora-compact-main" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
				'<span class="badge-pill ' + st.cls + '"' + (st.raw ? (' title="' + esc(st.raw) + '"') : '') + '>' + esc(st.text) + '</span>' +
				'<span class="badge-pill ' + qm.cls + '" title="' + esc(L('下游 QoS 消费队列实时探测', 'Live downstream QoS consumer probe')) + '">' + esc(L('QoS: ', 'QoS: ') + qm.text) + '</span>' +
				'<span class="micro-pill mono">WAN ' + esc(wan) + '</span>' +
				'<span class="micro-pill mono tabular" title="' + esc(L('累计 EF 命中包数与流量', 'Cumulative EF tagged packets & bytes')) + '">EF ' + esc(fmtCount(efPkts)) + ' pkts · ' + esc(fmtBytes(efBytes)) + '</span>' +
			'</div>' +
			'<span class="zora-muted-note mono" style="font-size:var(--fs-xs);white-space:nowrap;">' + esc(L('3s 实时轮询', '3s live poll')) + '</span>' +
		'</div>';

	var mechanismBar =
		'<div class="zora-compact-row" style="flex-direction:column;align-items:stretch;gap:4px;font-size:var(--fs-xs);">' +
			'<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
				'<span class="zora-muted-note">' + esc(L('QoS 消费端', 'QoS Consumer')) + '</span>' +
				'<span style="font-weight:500;color:' + (qm.active ? 'var(--ok)' : 'var(--warn)') + ';overflow-wrap:anywhere;">' + esc(qm.text) + '</span>' +
			'</div>' +
			'<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
				'<span class="zora-muted-note">' + esc(L('实现方式', 'Mechanism')) + '</span>' +
				'<span class="zora-muted-note" style="overflow-wrap:anywhere;">' + esc(L('直连对局 UDP 精准标 EF (90s 自动过期) · 代理流量与大包更新不参与', 'Direct UDP match flows tagged EF (90s expiry) · Proxied & bulk updates excluded')) + '</span>' +
			'</div>' +
		'</div>';

	var flowsHtml = '';
	if (!flows.length) {
		flowsHtml = '<div class="zora-empty" style="padding:14px 12px;">' + esc(L('等待游戏对局流…', 'Waiting for game match flows…')) + '</div>';
	} else {
		flowsHtml = '<div class="zora-list-stack">' + flows.map(function(f) {
			var srcIp = String(f.src_ip || '—');
			var dstIp = String(f.dst_ip || '—');
			var dport = f.dport != null ? String(f.dport) : '—';
			var txPps = fmtNum(f.tx_pps, 1), rxPps = fmtNum(f.rx_pps, 1);
			var txAvg = fmtNum(f.tx_avg, 0), rxAvg = fmtNum(f.rx_avg, 0);
			var ratio = fmtNum(f.rx_tx_ratio, 2);
			var dur = fmtDuration(f.duration_s);
			var totalBytes = (Number(f.tx_bytes) || 0) + (Number(f.rx_bytes) || 0);
			return '<div class="zora-compact-row" style="align-items:flex-start;">' +
				'<div class="zora-compact-main" style="display:flex;flex-direction:column;gap:4px;min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
						'<strong class="mono tabular" style="font-size:var(--fs-sm);overflow-wrap:anywhere;">' + esc(srcIp + ' → ' + dstIp + ':' + dport) + '</strong>' +
						renderTagBadgesHtml(f.label, f.app_name, f.dst_subnet) +
						renderGeoBadgeHtml(f.geo_cc, f.geo) +
						(f.ef_tagged ? '<span class="badge-pill is-xs is-ok mono">EF</span>' : '') +
						(f.is_sibling ? ('<span class="badge-pill is-xs is-accent">' + esc(L('备用通道', 'Sibling')) + '</span>') : '') +
						(f.fast_path ? ('<span class="badge-pill is-xs is-ok">' + esc(L('秒命中', 'Fast-Path')) + '</span>') : '') +
					'</div>' +
					'<div class="zora-muted-note mono tabular" style="font-size:var(--fs-xs);display:flex;gap:8px;flex-wrap:wrap;">' +
						'<span>' + esc('TX/RX ' + txPps + '/' + rxPps + ' pps') + '</span>' +
						'<span>' + esc('Avg ' + txAvg + '/' + rxAvg + ' B') + '</span>' +
						'<span>' + esc('RX/TX ' + ratio + '×') + '</span>' +
						'<span>' + esc(dur) + '</span>' +
						'<span>' + esc(fmtBytes(totalBytes)) + '</span>' +
					'</div>' +
				'</div>' +
			'</div>';
		}).join('') + '</div>';
	}

	return statusBar + mechanismBar + flowsHtml;
}

function renderLearnedInnerHtml(items) {
	var list = asArray(items);
	if (!list.length) {
		return '<div class="zora-muted-note">' + esc(L('尚未学习到游戏服务器特征，完成对局后自动沉淀', 'No learned game server signatures yet — confirmed match endpoints are recorded automatically')) + '</div>';
	}
	return list.map(function(it) {
		var id = String(it.id || '');
		var subnet = String(it.subnet || '—');
		var ports = fmtPortRange(it.port_min, it.port_max);
		var label = String(it.label || '');
		var appName = String(it.app_name || '').trim();
		var excluded = !!it.excluded;
		var hits = Number(it.hits || 0);
		var txAvg = fmtNum(it.sample_tx_avg, 0);
		var rxAvg = fmtNum(it.sample_rx_avg, 0);
		var placeholder = appName
			? (L('自定义标签（AppID：', 'Custom label (AppID: ') + appName + L('）', ')'))
			: L('备注游戏名称（如：王者荣耀）', 'Game label (e.g. Honor of Kings)');
		return '<div class="zora-compact-row" style="flex-direction:column;align-items:stretch;gap:8px;' + (excluded ? 'opacity:0.72;' : '') + '">' +
			'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;">' +
				'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
					'<strong class="mono tabular" style="font-size:var(--fs-sm);overflow-wrap:anywhere;">' + esc(subnet + ports) + '</strong>' +
					renderTagBadgesHtml(it.label, it.app_name, '') +
					renderGeoBadgeHtml(it.geo_cc, it.geo) +
					'<span class="micro-pill mono tabular">' + esc(L(hits + ' 次命中', hits + ' hits')) + '</span>' +
					'<span class="zora-muted-note mono tabular" style="font-size:var(--fs-xs);">' + esc('TX/RX ' + txAvg + '/' + rxAvg + ' B') + '</span>' +
					(excluded ? ('<span class="badge-pill is-xs is-warn">' + esc(L('已排除', 'Excluded')) + '</span>') : '') +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-ghost is-sm" data-gb-exclude="' + esc(id) + '" data-gb-excluded="' + (excluded ? '1' : '0') + '">' + esc(excluded ? L('恢复', 'Restore') : L('排除', 'Exclude')) + '</button>' +
					'<button type="button" class="btn-ghost is-sm is-danger-txt" data-gb-del="' + esc(id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
				'</div>' +
			'</div>' +
			'<div class="zora-inline-form">' +
				'<input type="text" class="zora-input" data-gb-label-input="' + esc(id) + '" value="' + esc(label) + '" placeholder="' + esc(placeholder) + '" style="min-width:120px;flex:1 1 140px;">' +
				'<button type="button" class="micro-pill" data-gb-label-save="' + esc(id) + '" style="cursor:pointer;">' + esc(L('保存标签', 'Save Label')) + '</button>' +
			'</div>' +
		'</div>';
	}).join('');
}

function renderSessionsInnerHtml(items) {
	var list = asArray(items);
	if (!list.length) {
		return '<div class="zora-muted-note">' + esc(L('暂无最近对局记录', 'No recent match sessions')) + '</div>';
	}
	return list.map(function(s) {
		var when = fmtClock(s.started_at || s.ended_at);
		var dur = fmtDuration(s.duration_s);
		var srcIp = String(s.src_ip || '—');
		var dstIp = String(s.dst_ip || '—');
		var dport = s.dport != null ? String(s.dport) : '—';
		var peakTx = fmtNum(s.peak_tx_pps, 0), peakRx = fmtNum(s.peak_rx_pps, 0);
		var totalBytes = (Number(s.tx_bytes) || 0) + (Number(s.rx_bytes) || 0);
		return '<div class="zora-compact-row" style="align-items:flex-start;flex-wrap:wrap;">' +
			'<div class="zora-compact-main" style="display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 100%;width:100%;">' +
				'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;max-width:100%;">' +
					'<span class="mono tabular" style="font-size:var(--fs-sm);font-weight:600;">' + esc(when) + '</span>' +
					'<span class="micro-pill mono tabular">' + esc(dur) + '</span>' +
					renderTagBadgesHtml(s.label, s.app_name, s.dst_subnet) +
					renderGeoBadgeHtml(s.geo_cc, s.geo) +
					(s.ef_tagged ? '<span class="badge-pill is-xs is-ok mono">EF</span>' : '') +
				'</div>' +
				'<div class="zora-muted-note mono tabular" style="font-size:var(--fs-xs);display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0;overflow-wrap:anywhere;">' +
					'<span style="overflow-wrap:anywhere;">' + esc(srcIp + ' → ' + dstIp + ':' + dport) + '</span>' +
					'<span>' + esc(L('峰值 ', 'Peak ') + peakTx + '/' + peakRx + ' pps') + '</span>' +
					'<span>' + esc(fmtMb(totalBytes)) + '</span>' +
				'</div>' +
			'</div>' +
		'</div>';
	}).join('');
}

function sessionsSignature(list) {
	var arr = asArray(list);
	if (!arr.length) return '0';
	var first = arr[0] || {};
	return arr.length + ':' + String(first.id || first.ended_at || first.started_at || '');
}

function finishSpin(btn, startTs) {
	if (!btn) return;
	var wait = Math.max(0, 420 - (Date.now() - (startTs || 0)));
	setTimeout(function() {
		if (btn.classList) btn.classList.remove('is-spinning');
		btn.disabled = false;
	}, wait);
}

function readModuleAction(action) {
	var p;
	try {
		p = Promise.resolve(zrpc.callModuleRead(MODULE_ID, action, '{}'));
	} catch (err) {
		return Promise.resolve({ success: false, error: (err && err.message) ? err.message : String(err || 'RPC error') });
	}
	return p.then(function(res) {
		return res;
	}, function(err) {
		return { success: false, error: (err && err.message) ? err.message : String(err || 'RPC error') };
	});
}

function setCardPill(pill, toneCls, text) {
	if (!pill) return;
	var lbl = pill.querySelector ? pill.querySelector('.z-status-lbl') : null;
	if (lbl || (pill.classList && pill.classList.contains('z-status'))) {
		pill.className = 'z-status ' + (toneCls || 'is-muted');
		if (lbl) {
			lbl.textContent = text;
		} else {
			pill.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span class="z-status-lbl">' + esc(text) + '</span>';
		}
		return;
	}
	pill.className = 'badge-pill' + (toneCls ? (' ' + toneCls) : '');
	pill.textContent = text;
}

return baseclass.extend({
	id: MODULE_ID,
	widgetId: WIDGET_ID,
	defaultScope: 'local',

	refresh: function(host, btn) {
		var self = this, startTs = Date.now();
		if (!host) return Promise.resolve(false);
		if (!host.data) host.data = {};
		if (host._gbPromise) return host._gbPromise;
		if (typeof zrpc.callModuleRead !== 'function') {
			if (!host.data.game_boost_schema) {
				host.data.game_boost_error = L('模块读取 RPC 不可用', 'module_read RPC unavailable');
			}
			self.renderCard(host);
			return Promise.resolve(false);
		}
		if (btn) {
			btn.disabled = true;
			if (btn.classList) btn.classList.add('is-spinning');
		}
		if (!host.data.game_boost_schema) {
			host.data.game_boost_error = '';
			self.renderCard(host);
		}
		host._gbPromise = readModuleAction('ui_schema').then(function(res) {
			var schema = (res && res.data && typeof res.data === 'object' && !Array.isArray(res.data)) ? res.data : res;
			var valid = !!(res && res.success !== false && res.ok !== false && schema && schema.ok !== false && Number(schema.schema_version) === 1 && schema.card && typeof schema.card === 'object');
			if (!valid) {
				throw new Error(responseError(res, L('模块暂不可用', 'Module temporarily unavailable')));
			}
			host.data.game_boost_schema = schema;
			host.data.game_boost_error = '';
			self.renderCard(host);
			return true;
		}).catch(function(err) {
			if (!host.data.game_boost_schema) {
				host.data.game_boost_error = (err && err.message) ? err.message : String(err || L('读取失败', 'Read failed'));
			}
			self.renderCard(host);
			return false;
		}).finally(function() {
			host._gbPromise = null;
			finishSpin(btn, startTs);
		});
		return host._gbPromise;
	},

	renderCard: function(host) {
		var ov = host && host.ov;
		var byId = (ov && typeof ov.byId === 'function') ? function(id) { return ov.byId(id); } : gEl;
		var box = byId('zora-ext-' + WIDGET_ID + '-body') || byId('zora-gb-body');
		var pill = byId('zora-ext-' + WIDGET_ID + '-pill') || byId('zora-gb-pill');
		if (!box) return;
		var schema = host && host.data ? host.data.game_boost_schema : null;
		var err = host && host.data ? String(host.data.game_boost_error || '').trim() : '';
		if (!schema) {
			if (err) {
				setCardPill(pill, 'is-warn', L('离线', 'Offline'));
				box.innerHTML = '<div class="zora-empty">' + esc(err || L('模块暂不可用', 'Module temporarily unavailable')) + '</div>';
				return;
			}
			setCardPill(pill, 'is-muted', L('连接中…', 'Connecting…'));
			box.innerHTML = '<div class="zora-empty"><div class="spinning">' + esc(L('正在连接游戏加速…', 'Connecting to Game Boost…')) + '</div></div>';
			return;
		}
		if (host && typeof host.renderSduiWidget === 'function') {
			host.renderSduiWidget(WIDGET_ID, schema);
			return;
		}
		var Lref = (typeof window !== 'undefined' && window.L)
			? window.L
			: ((typeof globalThis !== 'undefined' && globalThis.L) ? globalThis.L : null);
		if (Lref && typeof Lref.require === 'function') {
			Promise.resolve(Lref.require('zora.module_sdui')).then(function(sdui) {
				if (sdui && typeof sdui.renderCard === 'function') {
					sdui.renderCard(schema, box, pill, {
						openInspector: function(ip, mac, focusLim) {
							if (ov && typeof ov.openInspector === 'function') ov.openInspector(ip, mac, focusLim);
						}
					});
				}
			}).catch(function() {});
		}
	},

	_stopPoll: function(ctrl) {
		if (ctrl && ctrl._gbPollTimer) {
			clearInterval(ctrl._gbPollTimer);
			ctrl._gbPollTimer = null;
		}
		if (this._pollTimer) {
			clearInterval(this._pollTimer);
			this._pollTimer = null;
		}
		if (ctrl) ctrl._gbPollInFlight = false;
	},

	_isDrawerOpen: function(ctrl, el) {
		if (!el || el.hidden) return false;
		if (typeof el.isConnected === 'boolean' && !el.isConnected) return false;
		if (ctrl && (ctrl._destroyed || ctrl.section !== 'modules' || ctrl._activeModuleConfig !== MODULE_ID)) return false;
		return true;
	},

	_startPoll: function(ctrl, el) {
		var self = this;
		this._stopPoll(ctrl);
		if (!this._isDrawerOpen(ctrl, el) || typeof zrpc.callModuleRead !== 'function') return;
		var timer = setInterval(function() {
			if (!self._isDrawerOpen(ctrl, el)) {
				self._stopPoll(ctrl);
				return;
			}
			if (ctrl && ctrl._gbPollInFlight) return;
			if (ctrl) ctrl._gbPollInFlight = true;
			safeCall(zrpc.callModuleRead(MODULE_ID, 'live', '{}')).then(function(res) {
				if (!self._isDrawerOpen(ctrl, el)) {
					self._stopPoll(ctrl);
					return;
				}
				var lv = unwrapRead(res);
				if (!lv) return;
				if (ctrl && ctrl._gbData) ctrl._gbData.live = lv;
				self._patchLiveView(ctrl, el, lv);
			}).finally(function() {
				if (ctrl) ctrl._gbPollInFlight = false;
			});
		}, LIVE_POLL_MS);
		this._pollTimer = timer;
		if (ctrl) ctrl._gbPollTimer = timer;
	},

	_patchLiveView: function(ctrl, el, lv) {
		var cfg = (ctrl && ctrl._gbData && ctrl._gbData.config) ? ctrl._gbData.config : {};
		var panel = el.querySelector ? el.querySelector('#zora-gb-live-panel') : gEl('zora-gb-live-panel');
		if (panel) panel.innerHTML = renderLiveInnerHtml(lv, cfg);

		var headSt = el.querySelector ? el.querySelector('#zora-gb-head-status') : gEl('zora-gb-head-status');
		var st = nftStatusMeta(lv, cfg);
		if (headSt) {
			headSt.className = 'badge-pill' + (st.cls ? (' ' + st.cls) : '');
			headSt.textContent = st.text;
		}

		var headFlows = el.querySelector ? el.querySelector('#zora-gb-head-flows') : gEl('zora-gb-head-flows');
		var activeCnt = asArray(lv.active_flows).length;
		if (headFlows) {
			headFlows.className = 'badge-pill mono tabular' + (activeCnt > 0 ? ' is-ok' : '');
			headFlows.textContent = L(activeCnt + ' 条对局流', activeCnt + ' active');
		}

		if (Array.isArray(lv.recent_sessions)) {
			var nextSig = sessionsSignature(lv.recent_sessions);
			var prevSig = ctrl ? ctrl._gbSessionsSig : '';
			if (nextSig !== prevSig) {
				if (ctrl) {
					ctrl._gbSessionsSig = nextSig;
					if (ctrl._gbData) ctrl._gbData.sessions = lv.recent_sessions;
				}
				var sessList = el.querySelector ? el.querySelector('#zora-gb-sessions-list') : gEl('zora-gb-sessions-list');
				if (sessList) sessList.innerHTML = renderSessionsInnerHtml(lv.recent_sessions);
				var sessCnt = el.querySelector ? el.querySelector('#zora-gb-sessions-count') : gEl('zora-gb-sessions-count');
				if (sessCnt) sessCnt.textContent = String(lv.recent_sessions.length);
				var clrBtn = el.querySelector ? el.querySelector('#zora-gb-clear-sessions') : gEl('zora-gb-clear-sessions');
				if (clrBtn) clrBtn.disabled = lv.recent_sessions.length === 0;
			}
		}
	},

	closeConfig: function(ctrl, card) {
		this._stopPoll(ctrl);
		if (ctrl && ctrl._activeModuleConfig === MODULE_ID) ctrl._activeModuleConfig = null;
		var el = card || gEl('zora-ext-mod-set-card');
		if (el) {
			el._gbPicker = null;
			el.hidden = true;
			el.innerHTML = '';
		}
	},

	openConfig: function(ctrl, card) {
		var self = this;
		var el = card || gEl('zora-ext-mod-set-card');
		if (!el) return Promise.resolve();
		this._stopPoll(ctrl);
		if (ctrl && typeof ctrl._closeAutoDirectConfig === 'function') ctrl._closeAutoDirectConfig({ keepDrawer: true });
		if (ctrl) ctrl._activeModuleConfig = MODULE_ID;
		el.hidden = false;
		el.innerHTML = '<div class="zora-empty"><div class="spinning">' + esc(L('正在加载游戏加速数据…', 'Loading Game Boost…')) + '</div></div>';
		var reqSeq = ((ctrl && ctrl._gbCfgSeq) || 0) + 1;
		if (ctrl) ctrl._gbCfgSeq = reqSeq;
		if (typeof zrpc.callModuleRead !== 'function') {
			el.innerHTML = '<div class="zora-empty">' + esc(L('模块读取 RPC 不可用', 'module_read RPC unavailable')) + '</div>';
			return Promise.resolve();
		}
		var devListPromise = (typeof zrpc.callList === 'function')
			? safeCall(zrpc.callList('0'))
			: Promise.resolve(null);
		return Promise.all([
			safeCall(zrpc.callModuleRead(MODULE_ID, 'live', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'config_get', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'learned_list', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'sessions_list', '{}')),
			devListPromise
		]).then(function(arr) {
			if (ctrl && (ctrl._destroyed || ctrl.section !== 'modules' || ctrl._gbCfgSeq !== reqSeq || ctrl._activeModuleConfig !== MODULE_ID)) return;
			var liveData = unwrapRead(arr[0]) || {};
			var cfgResp = unwrapRead(arr[1]) || {};
			var cfgData = asObject(cfgResp.config || cfgResp);
			var learnedResp = unwrapRead(arr[2]) || {};
			var sessionsResp = unwrapRead(arr[3]) || {};
			var sessions = Array.isArray(sessionsResp.items) ? sessionsResp.items : asArray(liveData.recent_sessions);
			var lanDevices = normalizeLanDevices(arr[4], ctrl);
			var bundle = {
				live: liveData,
				config: cfgData,
				learned: asArray(learnedResp.items),
				sessions: sessions,
				devices: lanDevices
			};
			if (ctrl) {
				ctrl._gbData = bundle;
				ctrl._gbSessionsSig = sessionsSignature(sessions);
			}
			self.paintConfigCard(ctrl, el, bundle);
			try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
		});
	},

	paintConfigCard: function(ctrl, card, dataInput) {
		var self = this;
		var el = card || gEl('zora-ext-mod-set-card');
		if (!el || (ctrl && (ctrl._destroyed || ctrl.section !== 'modules'))) return;
		var d = asObject(dataInput);
		var live = asObject(d.live);
		var cfg = asObject(d.config);
		var learned = asArray(d.learned);
		var sessions = asArray(d.sessions);
		var st = nftStatusMeta(live, cfg);
		var activeCnt = asArray(live.active_flows).length;

		var enabled = typeof cfg.enabled === 'boolean' ? cfg.enabled : (typeof live.enabled === 'boolean' ? live.enabled : true);
		var autoTagEf = typeof cfg.auto_tag_ef === 'boolean' ? cfg.auto_tag_ef : (typeof live.auto_tag_ef === 'boolean' ? live.auto_tag_ef : true);
		var wanIface = String(cfg.wan_iface != null ? cfg.wan_iface : 'auto');
		var resolvedWan = String(cfg.resolved_wan_iface || live.wan_iface || '').trim();
		var wanPlaceholder = resolvedWan ? ('auto (' + resolvedWan + ')') : 'auto';

		var lanDevices = asArray(d.devices).length ? asArray(d.devices) : normalizeLanDevices(null, ctrl);
		var devByIp = Object.create(null);
		for (var di = 0; di < lanDevices.length; di++) {
			if (lanDevices[di] && lanDevices[di].ip) devByIp[lanDevices[di].ip] = lanDevices[di];
		}
		var picker = {
			selected: parseTargetIps(cfg.target_ips),
			devices: lanDevices,
			devByIp: devByIp,
			filter: ''
		};
		el._gbPicker = picker;
		var selLen = picker.selected.length;

		el.innerHTML =
			'<div class="card-head">' +
				'<div style="min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<h2 class="card-title">' + esc(L('游戏加速', 'Game Boost')) + '</h2>' +
						'<span class="badge-pill' + (st.cls ? (' ' + st.cls) : '') + '" id="zora-gb-head-status">' + esc(st.text) + '</span>' +
						'<span class="badge-pill mono tabular' + (activeCnt > 0 ? ' is-ok' : '') + '" id="zora-gb-head-flows">' + esc(L(activeCnt + ' 条对局流', activeCnt + ' active')) + '</span>' +
					'</div>' +
					'<p class="zora-card-desc">' + esc(L('通过 4 维实时 UDP 特征精准识别直连游戏对局五元组，写入 90 秒动态表打 DSCP EF (46) 标记；需配合下游 QoSmate 或 SQM CAKE (diffserv) 消费队列生效（非外网代理专线）', 'Detects direct UDP game match 5-tuples via 4-dim behavioral fingerprints and tags DSCP EF (46) in a 90s dynamic nft set; requires a downstream QoSmate or SQM CAKE (diffserv) shaper to prioritize packets')) + '</p>' +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-ghost is-sm" id="zora-gb-refresh">' + esc(L('刷新', 'Refresh')) + '</button>' +
					'<button type="button" class="btn-ghost is-sm" id="zora-ext-mod-set-close">' + esc(L('收起', 'Close')) + '</button>' +
				'</div>' +
			'</div>' +
			'<div class="zora-set-stack" style="gap:16px;">' +
				'<section class="zora-set-stack" style="gap:8px;" aria-label="' + esc(L('实时对局监测', 'Live Match Monitor')) + '">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('实时对局监测', 'Live Match Monitor')) + '</span>' +
					'</div>' +
					'<div class="zora-set-stack" id="zora-gb-live-panel" style="gap:8px;">' + renderLiveInnerHtml(live, cfg) + '</div>' +
				'</section>' +

				'<section class="zora-set-stack" style="gap:10px;" aria-label="' + esc(L('规则与范围', 'Rules & Scope')) + '">' +
					'<span class="zora-field-label" style="margin:0;">' + esc(L('规则与范围', 'Rules & Scope')) + '</span>' +
					'<div class="switch-row">' +
						'<div class="switch-info" style="min-width:0;flex:1;">' +
							'<span class="switch-title">' + esc(L('启用监测', 'Enable Game Boost')) + '</span>' +
							'<span class="switch-desc">' + esc(L('自动跟踪局域网游戏对局特征与历史记录', 'Automatically detect LAN game match flows and record history')) + '</span>' +
						'</div>' +
						'<button type="button" class="zora-switch" id="zora-gb-enabled" role="switch" aria-checked="' + String(enabled) + '"></button>' +
					'</div>' +
					'<div class="switch-row">' +
						'<div class="switch-info" style="min-width:0;flex:1;">' +
							'<span class="switch-title">' + esc(L('精准单流 EF 加标（DSCP EF 46 → QoSmate / SQM CAKE）', 'Single-Flow EF Tagging (DSCP EF 46 → QoSmate / SQM CAKE)')) + '</span>' +
							'<span class="switch-desc">' + esc(L('仅将直连游戏对局五元组写入 inet zora_game_boost（90s 自动过期）标 DSCP EF，需下游 QoS 队列消费生效', 'Tags only confirmed direct game 5-tuples with DSCP EF (90s expiry) for downstream QoS prioritization')) + '</span>' +
						'</div>' +
						'<button type="button" class="zora-switch" id="zora-gb-autotag" role="switch" aria-checked="' + String(autoTagEf) + '"></button>' +
					'</div>' +
					'<div class="zora-field" style="gap:8px;width:100%;min-width:0;">' +
						'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;">' +
							'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
								'<span>' + esc(L('监听终端 IP', 'Target Client IPs')) + '</span>' +
								'<span class="badge-pill is-xs mono tabular" id="zora-gb-sel-count"' + (selLen ? '' : ' hidden') + '>' + esc(selLen + ' / ' + MAX_TARGET_IPS) + '</span>' +
							'</div>' +
							'<button type="button" class="btn-ghost is-xs" id="zora-gb-sel-clear"' + (selLen ? '' : ' hidden disabled') + '>' + esc(L('清空（全网）', 'Clear (All LAN)')) + '</button>' +
						'</div>' +
						'<div class="zora-chip-list zora-ag-sel-chips" id="zora-gb-sel-chips">' + renderPickerChipsHtml(picker) + '</div>' +
						'<div class="zora-ag-editor">' +
							'<div style="display:flex;gap:6px;align-items:center;min-width:0;">' +
								'<input type="text" class="zora-input" id="zora-gb-dev-filter" autocomplete="off" style="flex:1 1 auto;min-width:0;" placeholder="' + esc(L('搜索设备名或 IP，亦可输入 IPv4 回车添加…', 'Search device name or IP, or type IPv4 and press Enter…')) + '" aria-label="' + esc(L('搜索局域网设备或输入 IPv4', 'Search LAN devices or enter IPv4')) + '">' +
								'<button type="button" class="btn-ghost is-sm" id="zora-gb-dev-add" style="flex-shrink:0;">' + esc(L('添加', 'Add')) + '</button>' +
							'</div>' +
							'<div class="zora-ag-pool" id="zora-gb-dev-pool" style="max-height:156px;">' + renderPickerPoolHtml(picker) + '</div>' +
						'</div>' +
					'</div>' +
					'<label class="zora-field">' +
						'<span>' + esc(L('WAN 出口接口（默认 auto 自动探测）', 'WAN Egress Interface (default: auto)')) + '</span>' +
						'<input type="text" class="zora-input mono" id="zora-gb-wan" value="' + esc(wanIface) + '" placeholder="' + esc(wanPlaceholder) + '">' +
					'</label>' +
					'<div class="zora-btn-row">' +
						'<button type="button" class="btn-tactile is-primary" id="zora-gb-save">' + esc(L('保存设置', 'Save Settings')) + '</button>' +
					'</div>' +
				'</section>' +

				'<section class="zora-set-stack" style="gap:8px;" aria-label="' + esc(L('已学习对局特征', 'Learned Game Servers')) + '">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('已学习对局特征', 'Learned Game Servers')) + '</span>' +
						'<span class="badge-pill is-xs mono tabular" id="zora-gb-learned-count">' + esc(String(learned.length)) + '</span>' +
					'</div>' +
					'<div class="zora-list-stack" id="zora-gb-learned-list">' + renderLearnedInnerHtml(learned) + '</div>' +
				'</section>' +

				'<section class="zora-set-stack" style="gap:8px;" aria-label="' + esc(L('最近对局记录', 'Recent Match History')) + '">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
						'<div style="display:flex;align-items:center;gap:8px;">' +
							'<span class="zora-field-label" style="margin:0;">' + esc(L('最近对局记录', 'Recent Match History')) + '</span>' +
							'<span class="badge-pill is-xs mono tabular" id="zora-gb-sessions-count">' + esc(String(sessions.length)) + '</span>' +
						'</div>' +
						'<button type="button" class="btn-ghost is-sm is-danger-txt" id="zora-gb-clear-sessions"' + (sessions.length ? '' : ' disabled') + '>' + esc(L('清空记录', 'Clear History')) + '</button>' +
					'</div>' +
					'<div class="zora-list-stack" id="zora-gb-sessions-list">' + renderSessionsInnerHtml(sessions) + '</div>' +
				'</section>' +
			'</div>';

		var bindSwitch = function(id) {
			var sw = gEl(id);
			if (!sw) return null;
			sw.addEventListener('click', function() {
				sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true'));
			});
			return sw;
		};
		var enSw = bindSwitch('zora-gb-enabled');
		var efSw = bindSwitch('zora-gb-autotag');

		var selChipsEl = gEl('zora-gb-sel-chips');
		var selCountEl = gEl('zora-gb-sel-count');
		var selClearBtn = gEl('zora-gb-sel-clear');
		var devFilterEl = gEl('zora-gb-dev-filter');
		var devAddBtn = gEl('zora-gb-dev-add');
		var devPoolEl = gEl('zora-gb-dev-pool');

		var paintPickerHeaderAndChips = function() {
			var p = el._gbPicker;
			if (!p) return;
			var cnt = p.selected.length;
			if (selCountEl) {
				selCountEl.textContent = cnt + ' / ' + MAX_TARGET_IPS;
				selCountEl.hidden = cnt === 0;
			}
			if (selClearBtn) {
				selClearBtn.hidden = cnt === 0;
				selClearBtn.disabled = cnt === 0;
			}
			if (selChipsEl) selChipsEl.innerHTML = renderPickerChipsHtml(p);
		};

		var paintPickerPool = function() {
			var p = el._gbPicker;
			if (!p || !devPoolEl) return;
			devPoolEl.innerHTML = renderPickerPoolHtml(p);
		};

		var paintPickerAll = function() {
			paintPickerHeaderAndChips();
			paintPickerPool();
		};

		var addManualIpsFromFilter = function() {
			var p = el._gbPicker;
			if (!p || !devFilterEl) return;
			var raw = String(devFilterEl.value || '').trim();
			if (!raw) return;
			var parsed = parseManualIpv4Input(raw);
			if (parsed.invalid.length > 0 || !parsed.valid.length) {
				toast(L('请输入有效的 IPv4 地址：', 'Enter a valid IPv4 address: ') + (parsed.invalid[0] || raw), 'danger');
				return;
			}
			var existing = Object.create(null);
			for (var i = 0; i < p.selected.length; i++) existing[p.selected[i]] = true;
			var toAdd = [];
			for (var j = 0; j < parsed.valid.length; j++) {
				if (!existing[parsed.valid[j]]) toAdd.push(parsed.valid[j]);
			}
			if (!toAdd.length) {
				toast(L('该 IP 已在监听列表中', 'IP is already selected'), 'info');
				devFilterEl.value = '';
				p.filter = '';
				paintPickerPool();
				return;
			}
			if (p.selected.length + toAdd.length > MAX_TARGET_IPS) {
				toast(L('最多可选择 ' + MAX_TARGET_IPS + ' 个监听终端 IP', 'At most ' + MAX_TARGET_IPS + ' target client IPs allowed'), 'warn');
				return;
			}
			for (var k = 0; k < toAdd.length; k++) p.selected.push(toAdd[k]);
			devFilterEl.value = '';
			p.filter = '';
			paintPickerAll();
		};

		if (selClearBtn) {
			selClearBtn.addEventListener('click', function() {
				var p = el._gbPicker;
				if (!p || !p.selected.length) return;
				p.selected = [];
				paintPickerAll();
			});
		}

		if (selChipsEl) {
			selChipsEl.addEventListener('click', function(ev) {
				var t = ev && ev.target;
				var rmBtn = (t && t.closest) ? t.closest('[data-gb-remove-ip]') : null;
				if (!rmBtn || !el._gbPicker) return;
				var ip = String(rmBtn.getAttribute('data-gb-remove-ip') || '').trim();
				if (!ip) return;
				el._gbPicker.selected = el._gbPicker.selected.filter(function(x) { return x !== ip; });
				paintPickerAll();
			});
		}

		if (devFilterEl) {
			devFilterEl.addEventListener('input', function() {
				if (!el._gbPicker) return;
				el._gbPicker.filter = String(devFilterEl.value || '');
				paintPickerPool();
			});
			devFilterEl.addEventListener('keydown', function(ev) {
				if (!ev || ev.key !== 'Enter') return;
				ev.preventDefault();
				addManualIpsFromFilter();
			});
		}

		if (devAddBtn) {
			devAddBtn.addEventListener('click', function() {
				addManualIpsFromFilter();
			});
		}

		if (devPoolEl) {
			devPoolEl.addEventListener('click', function(ev) {
				var t = ev && ev.target;
				var pillBtn = (t && t.closest) ? t.closest('[data-gb-toggle-ip]') : null;
				if (!pillBtn || !el._gbPicker) return;
				var ip = String(pillBtn.getAttribute('data-gb-toggle-ip') || '').trim();
				if (!isIpv4(ip)) return;
				var p = el._gbPicker;
				var idx = p.selected.indexOf(ip);
				if (idx >= 0) {
					p.selected.splice(idx, 1);
				} else {
					if (p.selected.length >= MAX_TARGET_IPS) {
						toast(L('最多可选择 ' + MAX_TARGET_IPS + ' 个监听终端 IP', 'At most ' + MAX_TARGET_IPS + ' target client IPs allowed'), 'warn');
						return;
					}
					p.selected.push(ip);
				}
				paintPickerAll();
			});
		}

		var closeBtn = gEl('zora-ext-mod-set-close');
		if (closeBtn) {
			closeBtn.addEventListener('click', function() {
				self._stopPoll(ctrl);
				if (!ctrl || typeof ctrl._closeApConfig !== 'function') self.closeConfig(ctrl, el);
			});
		}

		var refBtn = gEl('zora-gb-refresh');
		if (refBtn) {
			refBtn.addEventListener('click', function() { self.openConfig(ctrl, el); });
		}

		var callWrite = function(action, payload) {
			if (typeof zrpc.callModuleWrite !== 'function') {
				return Promise.reject(new Error(L('模块写入 RPC 不可用', 'module_write RPC unavailable')));
			}
			return Promise.resolve(zrpc.callModuleWrite(MODULE_ID, action, JSON.stringify(payload || {}))).then(function(res) {
				if (!res || res.success === false || res.ok === false || (res.data && res.data.ok === false)) {
					throw new Error(responseError(res, L('操作失败', 'Operation failed')));
				}
				return res;
			});
		};

		var reloadLearned = function() {
			return safeCall(zrpc.callModuleRead(MODULE_ID, 'learned_list', '{}')).then(function(res) {
				if (!self._isDrawerOpen(ctrl, el)) return;
				var parsed = unwrapRead(res) || {};
				var items = asArray(parsed.items);
				if (ctrl && ctrl._gbData) ctrl._gbData.learned = items;
				var box = gEl('zora-gb-learned-list');
				if (box) box.innerHTML = renderLearnedInnerHtml(items);
				var cnt = gEl('zora-gb-learned-count');
				if (cnt) cnt.textContent = String(items.length);
			});
		};

		var reloadLive = function() {
			return safeCall(zrpc.callModuleRead(MODULE_ID, 'live', '{}')).then(function(res) {
				if (!self._isDrawerOpen(ctrl, el)) return;
				var lv = unwrapRead(res);
				if (!lv) return;
				if (ctrl && ctrl._gbData) ctrl._gbData.live = lv;
				self._patchLiveView(ctrl, el, lv);
			});
		};

		var saveBtn = gEl('zora-gb-save');
		if (saveBtn) {
			saveBtn.addEventListener('click', function() {
				var wanEl = gEl('zora-gb-wan');
				var pickedIps = parseTargetIps(el._gbPicker ? el._gbPicker.selected : []);
				var payload = {
					enabled: enSw ? (enSw.getAttribute('aria-checked') === 'true') : true,
					auto_tag_ef: efSw ? (efSw.getAttribute('aria-checked') === 'true') : true,
					wan_iface: (wanEl ? String(wanEl.value || '').trim() : '') || 'auto',
					target_ips: pickedIps
				};
				saveBtn.disabled = true;
				callWrite('config_set', payload).then(function() {
					toast(L('游戏加速配置已保存', 'Game Boost settings saved'), 'ok');
					return Promise.all([
						safeCall(zrpc.callModuleRead(MODULE_ID, 'config_get', '{}')),
						safeCall(zrpc.callModuleRead(MODULE_ID, 'live', '{}'))
					]).then(function(pair) {
						if (!self._isDrawerOpen(ctrl, el)) return;
						var cResp = unwrapRead(pair[0]) || {};
						var nextCfg = asObject(cResp.config || cResp);
						var nextLive = unwrapRead(pair[1]) || {};
						if (ctrl && ctrl._gbData) {
							ctrl._gbData.config = nextCfg;
							ctrl._gbData.live = nextLive;
						}
						if (el._gbPicker && Array.isArray(nextCfg.target_ips)) {
							el._gbPicker.selected = parseTargetIps(nextCfg.target_ips);
							paintPickerAll();
						}
						if (wanEl && nextCfg.resolved_wan_iface) wanEl.placeholder = 'auto (' + nextCfg.resolved_wan_iface + ')';
						self._patchLiveView(ctrl, el, nextLive);
					});
				}).catch(function(err) {
					toast(L('保存失败: ', 'Save failed: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() {
					if (saveBtn) saveBtn.disabled = false;
				});
			});
		}

		var learnedBox = gEl('zora-gb-learned-list');
		if (learnedBox) {
			var saveLabelFor = function(targetId, triggerBtn) {
				if (!targetId) return;
				var inp = null;
				var inputs = learnedBox.querySelectorAll('[data-gb-label-input]');
				for (var i = 0; i < inputs.length; i++) {
					if (inputs[i].getAttribute('data-gb-label-input') === targetId) { inp = inputs[i]; break; }
				}
				var labelVal = inp ? String(inp.value || '').trim() : '';
				if (triggerBtn) triggerBtn.disabled = true;
				callWrite('learned_label', { id: targetId, label: labelVal }).then(function() {
					toast(L('标签已更新', 'Label updated'), 'ok');
					return Promise.all([reloadLearned(), reloadLive()]);
				}).catch(function(err) {
					toast(L('更新标签失败: ', 'Failed to update label: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() {
					if (triggerBtn) triggerBtn.disabled = false;
				});
			};

			learnedBox.addEventListener('click', function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var lblBtn = t.closest('[data-gb-label-save]');
				if (lblBtn) {
					saveLabelFor(lblBtn.getAttribute('data-gb-label-save'), lblBtn);
					return;
				}
				var exBtn = t.closest('[data-gb-exclude]');
				if (exBtn) {
					var exId = exBtn.getAttribute('data-gb-exclude');
					var wasExcluded = exBtn.getAttribute('data-gb-excluded') === '1';
					exBtn.disabled = true;
					callWrite('learned_exclude', { id: exId, excluded: !wasExcluded }).then(function() {
						toast(wasExcluded ? L('已恢复该服务器特征', 'Server signature restored') : L('已排除该服务器特征', 'Server signature excluded'), 'ok');
						return Promise.all([reloadLearned(), reloadLive()]);
					}).catch(function(err) {
						toast(L('更新状态失败: ', 'Update failed: ') + ((err && err.message) || ''), 'danger');
					}).finally(function() {
						exBtn.disabled = false;
					});
					return;
				}
				var delBtn = t.closest('[data-gb-del]');
				if (delBtn) {
					var delId = delBtn.getAttribute('data-gb-del');
					zConfirm(
						L('确认删除该已学习对局特征？', 'Delete this learned server signature?'),
						{ title: L('删除特征', 'Delete Signature'), confirmText: L('删除', 'Delete'), danger: true }
					).then(function(ok) {
						if (!ok || !self._isDrawerOpen(ctrl, el)) return;
						delBtn.disabled = true;
						return callWrite('learned_delete', { id: delId }).then(function() {
							toast(L('已删除服务器特征', 'Signature deleted'), 'ok');
							return Promise.all([reloadLearned(), reloadLive()]);
						}).catch(function(err) {
							toast(L('删除失败: ', 'Delete failed: ') + ((err && err.message) || ''), 'danger');
						}).finally(function() {
							delBtn.disabled = false;
						});
					});
				}
			});

			learnedBox.addEventListener('keydown', function(ev) {
				if (!ev || ev.key !== 'Enter') return;
				var inp = ev.target && ev.target.closest ? ev.target.closest('[data-gb-label-input]') : null;
				if (!inp) return;
				ev.preventDefault();
				saveLabelFor(inp.getAttribute('data-gb-label-input'), null);
			});
		}

		var clrBtn = gEl('zora-gb-clear-sessions');
		if (clrBtn) {
			clrBtn.addEventListener('click', function() {
				zConfirm(
					L('确认清空全部最近对局记录？已学习的游戏服务器特征不会受影响。', 'Clear all recent match sessions? Learned game server signatures are preserved.'),
					{ title: L('清空对局记录', 'Clear Match History'), confirmText: L('清空', 'Clear'), danger: true }
				).then(function(ok) {
					if (!ok || !self._isDrawerOpen(ctrl, el)) return;
					clrBtn.disabled = true;
					return callWrite('sessions_clear', {}).then(function() {
						toast(L('对局记录已清空', 'Match history cleared'), 'ok');
						if (ctrl) {
							ctrl._gbSessionsSig = '0';
							if (ctrl._gbData) ctrl._gbData.sessions = [];
						}
						var sBox = gEl('zora-gb-sessions-list');
						if (sBox) sBox.innerHTML = renderSessionsInnerHtml([]);
						var sCnt = gEl('zora-gb-sessions-count');
						if (sCnt) sCnt.textContent = '0';
					}).catch(function(err) {
						clrBtn.disabled = false;
						toast(L('清空失败: ', 'Clear failed: ') + ((err && err.message) || ''), 'danger');
					});
				});
			});
		}

		this._startPoll(ctrl, el);
	}
});
