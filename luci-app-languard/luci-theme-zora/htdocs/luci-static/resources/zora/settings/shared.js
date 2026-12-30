'use strict';
'require baseclass';
'require rpc';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';

var esc = dom.esc, pad2 = dom.pad2, asArr = dom.asArr, copyText = dom.copyText;
var triggerTransientAnim = dom.triggerTransientAnim;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, fmtTime = zrpc.fmtTime, toast = zrpc.toast;

var TOGGLE_CHECK_SVG = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2.2 6.3 4.8 8.9 9.8 3.2"/></svg>';
var CLOSE_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var AD_TRASH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
var UPLOAD_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
var OK_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
var ERR_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var COPY_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function Tf(key, vars, zhFb, enFb) {
	var out = zi18n.t(key, vars);
	if (out !== key) return out;
	var fb = zi18n.isEn() ? enFb : zhFb;
	if (vars && typeof vars === 'object') {
		fb = String(fb).replace(/\{([a-zA-Z0-9_]+)\}/g, function(full, name) {
			return Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null ? String(vars[name]) : full;
		});
	}
	return fb;
}

function fmtNum(n) { var v = Number(n) || 0; return v.toLocaleString ? v.toLocaleString('en-US') : String(v); }
function fmtRemaining(expTs, nowSec) {
	var left = Math.max(0, Math.floor(Number(expTs) - nowSec));
	if (left <= 0) return '';
	if (left < 60) return L('剩余 <1m', '<1m left');
	if (left < 3600) { var m = Math.ceil(left / 60); return L('剩余 ' + m + 'm', m + 'm left'); }
	if (left < 86400) { var h = Math.round(left / 3600); return L('剩余 ' + h + 'h', h + 'h left'); }
	var d = Math.round(left / 86400); return L('剩余 ' + d + 'd', d + 'd left');
}
function formatAgo(ts) {
	var n = Number(ts) || 0;
	if (n <= 0) return L('从未', 'Never');
	var diff = Math.max(0, Math.floor(Date.now() / 1000) - n);
	if (diff < 60) return L(diff + '秒前', diff + 's ago');
	if (diff < 3600) { var m = Math.floor(diff / 60); return L(m + '分钟前', m + 'm ago'); }
	if (diff < 86400) { var h = Math.floor(diff / 3600); return L(h + '小时前', h + 'h ago'); }
	var days = Math.floor(diff / 86400);
	return L(days + '天前', days + 'd ago');
}

/* ---- Declarative HTML & DOM Micro-Builders ---- */
function gEl(id) { return dom.byId(id); }
function gVal(id) { var e = gEl(id); return e ? e.value : ''; }
function gTrim(id) { return String(gVal(id) || '').trim(); }
function onClick(id, fn) { var e = gEl(id); if (e) e.addEventListener('click', function() { fn(e); }); return e; }
function emptyBox(text, cls) { return dom.emptyState(text, null, null, cls || 'zora-empty'); }
function actBtn(label, cls, attrs) {
	var a = Object.assign({ type: 'button', 'class': cls || 'btn-tactile' }, attrs || {});
	return dom.el('button', a, esc(label));
}
function switchBtn(id, checked, attrs) {
	var a = Object.assign({ type: 'button', 'class': 'zora-switch', role: 'switch', 'aria-checked': String(!!checked) }, attrs || {});
	if (id) a.id = id;
	return dom.el('button', a, '');
}
function checkPill(id, checked, label, style) {
	return '<label class="zora-check-pill' + (checked ? ' is-on' : '') + '"' + (style ? ' style="' + style + '"' : '') + '>' +
		'<input type="checkbox" id="' + esc(id) + '"' + (checked ? ' checked' : '') + '><span>' + esc(label) + '</span></label>';
}
function fieldRow(label, ctrlHtml, opts) {
	var o = typeof opts === 'string' ? { cls: opts } : (opts || {});
	return '<label class="zora-field' + (o.cls ? ' ' + o.cls : '') + '"' + (o.style ? ' style="' + o.style + '"' : '') + '>' +
		'<span>' + esc(label) + '</span>' + ctrlHtml +
		(o.hint ? '<span class="zora-field-hint">' + esc(o.hint) + '</span>' : '') + '</label>';
}
function numField(label, id, val, min, max, opts) {
	var o = opts || {};
	var a = { type: 'number', 'class': 'zora-input' + (o.cls ? ' ' + o.cls : ''), value: val == null ? '' : val };
	if (id) a.id = id;
	if (min != null) a.min = min;
	if (max != null) a.max = max;
	if (o.step != null) a.step = o.step;
	if (o.placeholder != null) a.placeholder = o.placeholder;
	if (o.dataF) a['data-f'] = o.dataF;
	if (o.disabled) a.disabled = true;
	return fieldRow(label, dom.el('input', a));
}
function toggleRow(title, desc, rightHtml, opts) {
	var o = opts || {};
	return '<div class="switch-row"' + (o.rowAttrs ? ' ' + o.rowAttrs : '') + '><div class="switch-info">' +
		'<span class="switch-title">' + (o.rawTitle ? title : esc(title)) + '</span>' +
		'<span class="switch-desc' + (o.descCls ? ' ' + o.descCls : '') + '"' + (o.descAttrs || '') + '>' + (o.rawDesc ? desc : esc(desc)) + '</span>' +
		'</div>' + rightHtml + '</div>';
}
function secCard(title, desc, bodyHtml, opts) {
	var o = opts || {};
	var titleH = '<h2 class="card-title">' + esc(title) + '</h2>';
	var descH = desc ? ('<p class="' + (o.descCls || 'zora-card-desc') + '"' + (o.descId ? ' id="' + esc(o.descId) + '"' : '') + '>' + esc(desc) + '</p>') : '';
	var leftH = o.badges
		? ('<div style="min-width:0;flex:1;"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' + titleH + o.badges + '</div>' + descH + '</div>')
		: ('<div>' + titleH + descH + '</div>');
	var a = { 'class': 'bento-card zora-set-card' };
	if (o.id) a.id = o.id;
	if (o.style) a.style = o.style;
	var inner = '<div class="card-head"' + (o.headStyle ? ' style="' + o.headStyle + '"' : '') + '>' + leftH + (o.right || '') + '</div>' +
		(o.noStack ? bodyHtml : ('<div class="zora-set-stack">' + bodyHtml + '</div>'));
	return dom.el('article', a, inner);
}
function segBtns(items, attrName, activeVal) {
	return items.map(function(it) {
		var on = String(it.v) === String(activeVal);
		return '<button type="button" class="seg-btn' + (on ? ' is-active' : '') + '" ' + attrName + '="' + esc(it.v) + '"' +
			(it.pressed ? ' aria-pressed="' + (on ? 'true' : 'false') + '"' : '') + '>' + (it.raw ? it.l : esc(it.l)) + '</button>';
	}).join('');
}
function downloadBlob(filename, content, mime) {
	var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
	var url = URL.createObjectURL(blob), a = document.createElement('a');
	a.href = url; a.download = filename;
	document.body.appendChild(a); a.click(); document.body.removeChild(a);
	setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}
function copyWithToast(text, okMsg, failMsg) {
	if (!text) return;
	copyText(text, function() { toast(okMsg, 'ok'); }, function() { toast(failMsg, 'warn'); });
}
function runBtn(btn, taskFn, onOk, errFallback, keepDisabled) {
	btn.disabled = true;
	return Promise.resolve().then(taskFn).then(function(res) {
		if (res && res.success === false) throw new Error(res.error || errFallback);
		if (onOk) onOk(res);
		if (!keepDisabled) btn.disabled = false;
	}).catch(function(e) {
		btn.disabled = false;
		toast((e && e.message) || errFallback, 'danger');
	});
}
function bindSwitch(sw, rpcFn, onOk, errFallback) {
	if (!sw) return;
	var busy = false;
	sw.addEventListener('click', function() {
		if (busy || sw.disabled) return;
		var prev = sw.getAttribute('aria-checked') === 'true', next = !prev;
		busy = true; sw.setAttribute('aria-checked', String(next));
		Promise.resolve(rpcFn(next)).then(function(res) {
			if (res && res.success === false) throw new Error(res.error || errFallback);
			if (onOk) onOk(next, res);
		}).catch(function(e) {
			sw.setAttribute('aria-checked', String(prev));
			toast((e && e.message) || errFallback, 'danger');
		}).finally(function() { busy = false; });
	});
}

var _fallbackUpdateCheck = rpc.declare({ object: 'zora.core', method: 'updatecheck', params: ['force'] });
var _fallbackUpdateApply = rpc.declare({ object: 'zora.core', method: 'updateapply', params: ['version'] });
var _fallbackUpdateStatus = rpc.declare({ object: 'zora.core', method: 'updatestatus' });
var _fallbackStorageStatus = rpc.declare({ object: 'zora.core', method: 'storagestatus' });
var _fallbackStorageClean = rpc.declare({ object: 'zora.core', method: 'storageclean', params: ['target', 'confirm'] });

function zConfirm(message, opts) {
	var o = Object.assign({ message: message }, opts || {});
	if (window.ZoraShell && typeof window.ZoraShell.confirm === 'function') return window.ZoraShell.confirm(o);
	return Promise.resolve(window.confirm(message));
}
function callUpdateCheck(force) { return typeof zrpc.callUpdateCheck === 'function' ? zrpc.callUpdateCheck(force) : _fallbackUpdateCheck(force); }
function callUpdateApply(tag) { return typeof zrpc.callUpdateApply === 'function' ? zrpc.callUpdateApply(tag) : _fallbackUpdateApply(tag); }
function callUpdateStatus() { return typeof zrpc.callUpdateStatus === 'function' ? zrpc.callUpdateStatus() : _fallbackUpdateStatus(); }
function callStorageStatus() { return typeof zrpc.callStorageStatus === 'function' ? zrpc.callStorageStatus() : _fallbackStorageStatus(); }
function callStorageClean(target) {
	if (typeof zrpc.callStorageClean === 'function') return zrpc.callStorageClean(target, 'yes');
	return _fallbackStorageClean(target, 'yes').then(function(res) {
		if (!res || res.success === false) return Promise.reject(new Error((res && res.error) || L('清理失败', 'Cleanup failed')));
		return res;
	});
}

var SECTION_IDS = ['appearance', 'guard', 'feeds', 'qos', 'wg', 'notify', 'modules', 'system', 'logs'];
function getSections() {
	return [
		{ id: 'appearance', label: L('外观', 'Appearance') }, { id: 'guard', label: L('防护', 'Guard') },
		{ id: 'feeds', label: L('订阅', 'Feeds') }, { id: 'qos', label: L('流控', 'QoS') },
		{ id: 'wg', label: L('隧道', 'Tunnel') }, { id: 'notify', label: L('通知', 'Alerts') },
		{ id: 'modules', label: L('模块', 'Modules') },
		{ id: 'system', label: L('系统', 'System') }, { id: 'logs', label: L('日志', 'Logs') }
	];
}
function normalizeSection(raw) {
	var s = String(raw || '').toLowerCase();
	if (s === 'tunnel') s = 'wg';
	if (s === 'alerts') s = 'notify';
	return SECTION_IDS.indexOf(s) !== -1 ? s : 'appearance';
}
function normalizeLogsSubtab(raw) {
	var s = String(raw || '').trim().toLowerCase();
	if (s === 'dns' || s === 'dnslog' || s === 'dns_log') return 'dns';
	if (s === 'flows' || s === 'flow' || s === 'flowlog' || s === 'flow_log') return 'flows';
	return 'events';
}

function cleanGeo(raw) {
	if (!raw) return '';
	var s = String(raw).trim();
	var sep = s.indexOf('|') !== -1 ? '|' : (s.indexOf('·') !== -1 ? '·' : '');
	var parts = sep ? s.split(sep) : s.split(/\s+/), out = [];
	for (var i = 0; i < parts.length; i++) {
		var t = parts[i].trim();
		if (!t || t === '0' || t === '0.0' || t.toLowerCase() === 'null' || (out.length && out[out.length - 1] === t)) continue;
		out.push(t);
	}
	return out.slice(0, 3).join(sep === '·' ? ' · ' : ' ');
}
function formatGeoText(raw, cc) {
	var cleaned = cleanGeo(raw);
	if (!cleaned) return '';
	return (zwidgets && typeof zwidgets.formatGeoFlag === 'function') ? zwidgets.formatGeoFlag(cleaned, cc) : cleaned;
}
function formatGeoHtml(raw, cc) {
	var cleaned = cleanGeo(raw);
	if (!cleaned) return '';
	return (zwidgets && typeof zwidgets.formatGeoHtml === 'function') ? zwidgets.formatGeoHtml(cleaned, cc) : esc(formatGeoText(cleaned, cc));
}

function readLocalCadence(key, allowed, fallback) {
	try {
		var raw = localStorage.getItem(key);
		if (raw !== null && raw !== '') {
			var v = Number(raw);
			if (allowed.indexOf(v) !== -1) return v;
			try { localStorage.setItem(key, String(fallback)); } catch (e2) {}
		}
	} catch (e) {}
	return fallback;
}
function getSlowPollSec() {
	if (typeof zrpc.getSlowPollIntervalSec === 'function') return zrpc.getSlowPollIntervalSec();
	return readLocalCadence('zora_slow_poll_sec', [5, 15, 30], 15);
}
function setSlowPollSec(sec) {
	if (typeof zrpc.setSlowPollIntervalSec === 'function') return zrpc.setSlowPollIntervalSec(sec);
	var n = Number(sec), v = (n === 5 || n === 15 || n === 30) ? n : 15;
	try { localStorage.setItem('zora_slow_poll_sec', String(v)); } catch (e) {}
	if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ slow_poll_sec: v });
	window.dispatchEvent(new CustomEvent('zora:slow-poll-changed', { detail: { sec: v } }));
	window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'slow_poll_sec', sec: v, fromSetter: true } }));
	return v;
}
function getDnsPollSec() {
	if (typeof zrpc.getDnsPollSec === 'function') return zrpc.getDnsPollSec();
	return readLocalCadence('zora_dns_poll_sec', [0, 1, 3, 10], 3);
}
function setDnsPollSec(sec) {
	if (typeof zrpc.setDnsPollSec === 'function') return zrpc.setDnsPollSec(sec);
	var n = Number(sec), v = (n === 0 || n === 1 || n === 3 || n === 10) ? n : 3;
	try { localStorage.setItem('zora_dns_poll_sec', String(v)); } catch (e) {}
	if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ dns_poll_sec: v });
	window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'dns_poll_sec', sec: v, fromSetter: true } }));
	return v;
}
function getHistoryPollSec() {
	if (typeof zrpc.getHistoryPollSec === 'function') return zrpc.getHistoryPollSec();
	return readLocalCadence('zora_history_poll_sec', [5, 15, 30], 15);
}
function setHistoryPollSec(sec) {
	if (typeof zrpc.setHistoryPollSec === 'function') return zrpc.setHistoryPollSec(sec);
	var n = Number(sec), v = (n === 5 || n === 15 || n === 30) ? n : 15;
	try { localStorage.setItem('zora_history_poll_sec', String(v)); } catch (e) {}
	if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ history_poll_sec: v });
	window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'history_poll_sec', sec: v, fromSetter: true } }));
	return v;
}
function getSiteProbeSec() {
	if (typeof zrpc.getSiteProbeSec === 'function') return zrpc.getSiteProbeSec();
	return readLocalCadence('zora_site_probe_sec', [0, 15, 30, 60], 30);
}
function setSiteProbeSec(sec) {
	if (typeof zrpc.setSiteProbeSec === 'function') return zrpc.setSiteProbeSec(sec);
	var n = Number(sec), v = (n === 0 || n === 15 || n === 30 || n === 60) ? n : 30;
	try { localStorage.setItem('zora_site_probe_sec', String(v)); } catch (e) {}
	if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ site_probe_sec: v });
	window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'site_probe_sec', sec: v, fromSetter: true } }));
	return v;
}
function getEvlogPollSec() {
	if (typeof zrpc.getEvlogPollSec === 'function') return zrpc.getEvlogPollSec();
	return readLocalCadence('zora_evlog_poll_sec', [1, 3, 10], 3);
}
function setEvlogPollSec(sec) {
	if (typeof zrpc.setEvlogPollSec === 'function') return zrpc.setEvlogPollSec(sec);
	var n = Number(sec), v = (n === 1 || n === 3 || n === 10) ? n : 3;
	try { localStorage.setItem('zora_evlog_poll_sec', String(v)); } catch (e) {}
	if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ evlog_poll_sec: v });
	window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'evlog_poll_sec', sec: v, fromSetter: true } }));
	return v;
}

function setCollapseOpen(el, open) {
	if (!el) return;
	var on = !!open;
	el.classList.toggle('is-open', on);
	el.setAttribute('aria-hidden', on ? 'false' : 'true');
	if (on) {
		if (el.removeAttribute) el.removeAttribute('inert');
		try { el.inert = false; } catch (e) {}
	} else {
		el.setAttribute('inert', '');
		try { el.inert = true; } catch (e) {}
	}
}

/* ---- Lightweight eager math/parser helpers (kept in shared so settings.js can
   stay a thin lazy orchestrator without eagerly requiring tab modules). ---- */
function clampColorNum(v, min, max) {
	var n = Number(v);
	if (!isFinite(n)) return min;
	return n < min ? min : (n > max ? max : n);
}
function rgbToHex(r, g, b) {
	var h2 = function(v) {
		var n = Math.round(clampColorNum(v, 0, 255));
		var s = n.toString(16).toUpperCase();
		return s.length < 2 ? ('0' + s) : s;
	};
	return '#' + h2(r) + h2(g) + h2(b);
}
function hexToRgb(hex) {
	var s = String(hex == null ? '' : hex).trim();
	if (!/^#[0-9a-fA-F]{6}$/.test(s)) return null;
	var n = parseInt(s.slice(1), 16);
	return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHsv(r, g, b) {
	var rr = clampColorNum(r, 0, 255) / 255, gg = clampColorNum(g, 0, 255) / 255, bb = clampColorNum(b, 0, 255) / 255;
	var max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb), d = max - min, h = 0;
	if (d > 0) {
		if (max === rr) h = ((gg - bb) / d) % 6;
		else if (max === gg) h = (bb - rr) / d + 2;
		else h = (rr - gg) / d + 4;
		h *= 60;
		if (h < 0) h += 360;
	}
	return { h: clampColorNum(h, 0, 360), s: clampColorNum(max > 0 ? d / max : 0, 0, 1), v: clampColorNum(max, 0, 1) };
}
function hsvToRgb(h, s, v) {
	var hh = clampColorNum(h, 0, 360) % 360;
	if (hh < 0) hh += 360;
	var ss = clampColorNum(s, 0, 1), vv = clampColorNum(v, 0, 1);
	var c = vv * ss, x = c * (1 - Math.abs(((hh / 60) % 2) - 1)), m = vv - c;
	var r = 0, g = 0, b = 0;
	if (hh < 60) { r = c; g = x; b = 0; }
	else if (hh < 120) { r = x; g = c; b = 0; }
	else if (hh < 180) { r = 0; g = c; b = x; }
	else if (hh < 240) { r = 0; g = x; b = c; }
	else if (hh < 300) { r = x; g = 0; b = c; }
	else { r = c; g = 0; b = x; }
	return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}
function hsvToHex(h, s, v) {
	var c = hsvToRgb(h, s, v);
	return rgbToHex(c.r, c.g, c.b);
}
function hexToHsv(hex) {
	var c = hexToRgb(hex);
	if (!c) return { h: 0, s: 0, v: 0 };
	return rgbToHsv(c.r, c.g, c.b);
}

function normGameMode(m) {
	if (m === 'both' || m === 'or') return 'or';
	if (m === 'and' || m === 'small' || m === 'ports') return m;
	return 'or';
}

function parseGameExprPreview(mode, maxLen, rawExpr) {
	var m = normGameMode(mode), mlStr = String(maxLen == null ? '' : maxLen).trim(), ml = 0;
	if (m !== 'ports') {
		if (!/^\d+$/.test(mlStr) || Number(mlStr) > 1500)
			return { ok: false, error: L('小包阈值需为 0-1500 的整数', 'Threshold must be an integer 0-1500') };
		ml = Number(mlStr);
	}
	var fmtBranch = function(b) {
		var proto = (b.proto || 'udp').toUpperCase(), parts = [];
		if (b.lenVal != null) parts.push(proto + ' ' + (b.lenOp || '<') + ' ' + b.lenVal + 'B');
		if (b.posPorts.length) parts.push((parts.length ? '' : (proto + ' ')) + L('端口 ', 'port ') + b.posPorts.join(', '));
		if (b.negPorts.length) parts.push((parts.length ? '' : (proto + ' ')) + L('端口 ≠ ', 'port ≠ ') + b.negPorts.join(', '));
		return parts.length ? parts.join(L(' 且 ', ' AND ')) : proto;
	};
	if (m === 'small') {
		if (ml <= 0) return { ok: true, rules: [], text: L('阈值为 0，不会生成游戏优先规则', 'Threshold is 0; no rules generated') };
		var smRule = { proto: 'udp', lenOp: '<', lenVal: ml, posPorts: [], negPorts: [] };
		return { ok: true, rules: [smRule], text: L('1 条规则：', '1 rule: ') + fmtBranch(smRule) };
	}
	var expr = String(rawExpr == null ? '' : rawExpr).trim(), parsedBranches = [];
	if (expr) {
		var rawBranches = expr.replace(/(^|\s)OR(?=\s|$)/gi, '$1|').split('|');
		for (var bi = 0; bi < rawBranches.length; bi++) {
			var brStr = rawBranches[bi].trim();
			if (!brStr) return { ok: false, error: L('OR / | 两侧不能为空', 'Empty branch around | or OR') };
			var clauses = brStr.replace(/(^|\s)AND(?=\s|$)/gi, '$1&').split('&');
			var br = { proto: null, lenOp: null, lenVal: null, posPorts: [], negPorts: [] };
			for (var ci = 0; ci < clauses.length; ci++) {
				var clStr = clauses[ci].trim();
				if (!clStr) return { ok: false, error: L('AND / & 两侧不能为空', 'Empty predicate around & or AND') };
				var toks = clStr.replace(/\blen\s*(<=?)\s*(\d+)\b/gi, 'len$1$2').replace(/\b(tcp|udp):\s+(?=!|\d)/gi, '$1:').split(/[\s,]+/).filter(Boolean);
				if (!toks.length) return { ok: false, error: L('AND / & 两侧不能为空', 'Empty predicate around & or AND') };
				for (var ti = 0; ti < toks.length; ti++) {
					var tok = toks[ti];
					if (/^len/i.test(tok)) {
						var lm = tok.match(/^len(<=?)(\d+)$/i);
						if (!lm) return { ok: false, error: L('包长语法无效，请使用 len<N 或 len<=N (64-1500): ', 'Invalid length predicate, use len<N or len<=N (64-1500): ') + tok };
						var lv = Number(lm[2]);
						if (lv < 64 || lv > 1500) return { ok: false, error: L('包长上限需在 64-1500 之间: ', 'Length limit must be 64-1500: ') + tok };
						br.lenOp = lm[1]; br.lenVal = lv; continue;
					}
					var neg = false, body = tok, tokProto = null, leadNeg = body.match(/^(!=?)(.+)$/);
					if (leadNeg && /^(?:tcp|udp):/i.test(leadNeg[2])) { neg = true; body = leadNeg[2]; }
					var colonIdx = body.indexOf(':');
					if (colonIdx !== -1) {
						var pfx = body.slice(0, colonIdx).toLowerCase();
						if (pfx !== 'tcp' && pfx !== 'udp') return { ok: false, error: L('仅支持 udp: 或 tcp: 协议前缀: ', 'Only udp: or tcp: prefix supported: ') + tok };
						tokProto = pfx; body = body.slice(colonIdx + 1);
					}
					if (!neg) {
						if (body.indexOf('!=') === 0) { neg = true; body = body.slice(2); }
						else if (body.indexOf('!') === 0) { neg = true; body = body.slice(1); }
					}
					var pm = body.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
					if (!pm) return { ok: false, error: L('端口或表达式无效 (1-65535): ', 'Invalid port or expression (1-65535): ') + tok };
					var lo = Number(pm[1]), hi = pm[2] ? Number(pm[2]) : lo;
					if (lo < 1 || hi > 65535 || lo > hi) return { ok: false, error: L('端口范围无效 (1-65535): ', 'Invalid port range (1-65535): ') + tok };
					var effProto = tokProto || br.proto || 'udp';
					if (br.proto && br.proto !== effProto) return { ok: false, error: L('同一 AND 分支不能混用 tcp: 和 udp:，请用 | 或 OR 拆开', 'Cannot mix tcp: and udp: in the same AND branch; split with | or OR') };
					br.proto = effProto;
					var pText = pm[2] ? (lo + '-' + hi) : String(lo);
					(neg ? br.negPorts : br.posPorts).push(pText);
				}
			}
			if (!br.proto) br.proto = 'udp';
			parsedBranches.push(br);
		}
	}
	var rules = [];
	if (m === 'and') {
		if (parsedBranches.length) {
			for (var ai = 0; ai < parsedBranches.length; ai++) {
				var ab = parsedBranches[ai];
				if (ab.lenVal == null && ml > 0) { ab.lenOp = '<'; ab.lenVal = ml; }
				rules.push(ab);
			}
		} else if (ml > 0) rules.push({ proto: 'udp', lenOp: '<', lenVal: ml, posPorts: [], negPorts: [] });
	} else if (m === 'or') {
		if (ml > 0) rules.push({ proto: 'udp', lenOp: '<', lenVal: ml, posPorts: [], negPorts: [] });
		for (var oi = 0; oi < parsedBranches.length; oi++) rules.push(parsedBranches[oi]);
	} else rules = parsedBranches;
	if (!rules.length) return {
		ok: true, rules: [],
		text: m === 'ports' ? L('尚未填写端口表达式（不会为该设备生成规则）', 'No port expression set (no rules for this device)') : L('当前条件为空，不会生成规则', 'Empty conditions; no rules generated')
	};
	var head = rules.length === 1 ? L('1 条规则：', '1 rule: ') : L(rules.length + ' 条规则 (OR)：', rules.length + ' rules (OR): ');
	return { ok: true, rules: rules, text: head + rules.map(fmtBranch).join(L(' ｜ ', ' | ')) };
}

return baseclass.extend({
	esc: esc,
	pad2: pad2,
	asArr: asArr,
	copyText: copyText,
	triggerTransientAnim: triggerTransientAnim,
	safeCall: safeCall,
	fmtBytes: fmtBytes,
	fmtTime: fmtTime,
	toast: toast,
	L: L,
	Tf: Tf,

	TOGGLE_CHECK_SVG: TOGGLE_CHECK_SVG,
	CLOSE_SVG: CLOSE_SVG,
	AD_TRASH_SVG: AD_TRASH_SVG,
	UPLOAD_SVG: UPLOAD_SVG,
	OK_SVG: OK_SVG,
	ERR_SVG: ERR_SVG,
	COPY_SVG: COPY_SVG,

	fmtNum: fmtNum,
	fmtRemaining: fmtRemaining,
	formatAgo: formatAgo,
	cleanGeo: cleanGeo,
	formatGeoText: formatGeoText,
	formatGeoHtml: formatGeoHtml,
	zConfirm: zConfirm,
	setCollapseOpen: setCollapseOpen,

	gEl: gEl,
	gVal: gVal,
	gTrim: gTrim,
	onClick: onClick,
	emptyBox: emptyBox,
	actBtn: actBtn,
	switchBtn: switchBtn,
	checkPill: checkPill,
	fieldRow: fieldRow,
	numField: numField,
	toggleRow: toggleRow,
	secCard: secCard,
	segBtns: segBtns,
	downloadBlob: downloadBlob,
	copyWithToast: copyWithToast,
	runBtn: runBtn,
	bindSwitch: bindSwitch,

	clampColorNum: clampColorNum,
	rgbToHex: rgbToHex,
	hexToRgb: hexToRgb,
	rgbToHsv: rgbToHsv,
	hsvToRgb: hsvToRgb,
	hsvToHex: hsvToHex,
	hexToHsv: hexToHsv,
	normGameMode: normGameMode,
	parseGameExprPreview: parseGameExprPreview,

	SECTION_IDS: SECTION_IDS,
	getSections: getSections,
	normalizeSection: normalizeSection,
	normalizeLogsSubtab: normalizeLogsSubtab,

	readLocalCadence: readLocalCadence,
	getSlowPollSec: getSlowPollSec,
	setSlowPollSec: setSlowPollSec,
	getDnsPollSec: getDnsPollSec,
	setDnsPollSec: setDnsPollSec,
	getHistoryPollSec: getHistoryPollSec,
	setHistoryPollSec: setHistoryPollSec,
	getSiteProbeSec: getSiteProbeSec,
	setSiteProbeSec: setSiteProbeSec,
	getEvlogPollSec: getEvlogPollSec,
	setEvlogPollSec: setEvlogPollSec,

	callUpdateCheck: callUpdateCheck,
	callUpdateApply: callUpdateApply,
	callUpdateStatus: callUpdateStatus,
	callStorageStatus: callStorageStatus,
	callStorageClean: callStorageClean
});
