'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.palette as zpalette';

var esc = dom.esc, pad2 = dom.pad2, asArr = dom.asArr, copyText = dom.copyText;
var triggerTransientAnim = dom.triggerTransientAnim;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, fmtTime = zrpc.fmtTime, toast = zrpc.toast;

/* wait until Overview/Gateway consumers render iface colors before exposing this UI;
   palette.js helpers and the backend iface_colors schema stay ready for that wiring. */
var ENABLE_IFACE_COLOR_UI = false;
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
var DEFAULT_STUN_SERVERS = [
	{ host: 'stun.chat.bilibili.com', port: 3478, region: 'CN', enabled: true, builtin: true },
	{ host: 'stun.miwifi.com', port: 3478, region: 'CN', enabled: true, builtin: true },
	{ host: 'stun.douyucdn.cn', port: 18000, region: 'CN', enabled: true, builtin: true },
	{ host: 'stun.voipbuster.com', port: 3478, region: 'INTL', enabled: true, builtin: true },
	{ host: 'stun.cloudflare.com', port: 3478, region: 'INTL', enabled: true, builtin: true },
	{ host: 'stun.l.google.com', port: 19302, region: 'INTL', enabled: true, builtin: true }
];
var DEFAULT_STUN_MAP = {};
DEFAULT_STUN_SERVERS.forEach(function(s) { DEFAULT_STUN_MAP[s.host.toLowerCase() + ':' + s.port] = s; });
var MAX_STUN_SERVERS = 12;

function isValidStunHost(host) {
	if (typeof host !== 'string') return false;
	var h = host.trim();
	if (!h || h.length > 128 || h.indexOf('..') !== -1) return false;
	if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,126}[a-zA-Z0-9]?$/.test(h)) return false;
	var last = h.charAt(h.length - 1);
	return last !== '.' && last !== '-';
}
function parseStunPort(val) {
	var raw = String(val == null ? '' : val).trim();
	if (!/^\d+$/.test(raw)) return 0;
	var n = parseInt(raw, 10);
	return (n >= 1 && n <= 65535) ? n : 0;
}
function stunServerKey(host, port) {
	return String(host || '').trim().toLowerCase() + ':' + Number(port || 0);
}
function cloneStunServer(s) {
	return {
		host: s.host,
		port: s.port,
		region: s.region,
		enabled: s.enabled !== false,
		builtin: !!s.builtin
	};
}
function getConfiguredStunServers() {
	var saved = (typeof zrpc.getStunServers === 'function') ? zrpc.getStunServers() : null;
	if (!Array.isArray(saved) || !saved.length) return DEFAULT_STUN_SERVERS.map(cloneStunServer);
	var out = [], seen = Object.create(null);
	for (var i = 0; i < saved.length && out.length < MAX_STUN_SERVERS; i++) {
		var item = saved[i];
		if (!item || typeof item !== 'object') continue;
		var host = String(item.host || '').trim();
		var port = parseStunPort(item.port);
		if (!isValidStunHost(host) || !port) continue;
		var key = stunServerKey(host, port);
		if (seen[key]) continue;
		var def = Object.prototype.hasOwnProperty.call(DEFAULT_STUN_MAP, key) ? DEFAULT_STUN_MAP[key] : null;
		var regRaw = String(item.region || '').trim().toUpperCase();
		var region = (regRaw === 'CN' || regRaw === 'INTL') ? regRaw : (def ? def.region : 'INTL');
		out.push({
			host: def ? def.host : host,
			port: port,
			region: region,
			enabled: item.enabled !== false,
			builtin: !!def
		});
		seen[key] = true;
	}
	return out.length ? out : DEFAULT_STUN_SERVERS.map(cloneStunServer);
}
function dscpPillCls(name) {
	var u = String(name || '').trim().toUpperCase();
	if (u === 'EF') return 'is-dscp-ef';
	if (u === 'CS5') return 'is-dscp-cs5';
	if (u === 'CS4') return 'is-dscp-cs4';
	if (u === 'AF41') return 'is-dscp-af41';
	if (u === 'CS0' || !u) return 'is-dscp-cs0';
	if (u === 'AF11') return 'is-dscp-af11';
	if (u === 'CS2') return 'is-dscp-cs2';
	if (u === 'CS1') return 'is-dscp-cs1';
	if (u === 'BLOCK') return 'is-danger';
	return 'is-accent';
}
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
function wgEngineLabel(d) {
	if (!d) return 'WireGuard';
	return d.version || (d.engine === 'kernel' ? 'WireGuard (kernel)' : d.engine === 'wireguard-go' ? 'WireGuard (wireguard-go)' : d.engine === 'sing-box' ? 'WireGuard (sing-box)' : 'WireGuard');
}
function wgEngineShort(d) {
	if (!d) return 'WireGuard';
	if (d.engine === 'kernel') return 'WireGuard (kernel)';
	if (d.engine === 'wireguard-go') return 'wireguard-go';
	if (d.engine === 'sing-box') return 'sing-box';
	return d.version ? String(d.version).replace(/\s+v0\.0\.\d+\S*$/i, '') : 'WireGuard';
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

var STORAGE_ALIASES = {
	traffic: 'traffic', traffic_history: 'traffic',
	proxy_ledger: 'ledger', proxyledger: 'ledger', ledger: 'ledger',
	app_stats: 'apps', appstats: 'apps', apps: 'apps',
	presence: 'presence', device_activity: 'presence', timeline: 'presence', devicetimeline: 'presence',
	dev_apps: 'devapps', devapps: 'devapps', app_usage: 'devapps', dev_app_history: 'devapps',
	security_logs: 'sec', security: 'sec', loginlog: 'sec', login_logs: 'sec', audit: 'sec', block_audit: 'sec',
	evlog: 'evlog', event_log: 'evlog', events: 'evlog', runtime_log: 'evlog',
	dnshits: 'dnshits',
	dns_log: 'dns_log', dnslog: 'dns_log', dns_query_log: 'dns_log',
	flow_log: 'flow_log', flowlog: 'flow_log', flow_history: 'flow_log',
	wan_pulse: 'wan_pulse', wanpulse: 'wan_pulse', latency: 'wan_pulse', latency_pulse: 'wan_pulse',
	timeslice_archive: 'timeslice_archive', timeslice_1m_archive: 'timeslice_archive', ts_archive: 'timeslice_archive',
	history_db: 'history_db', historydb: 'history_db', 'history-db': 'history_db', sqlite: 'history_db',
	legacy: 'legacy', obsolete: 'legacy', orphan: 'legacy'
};
function getStorageItemMeta(id) {
	var c = STORAGE_ALIASES[String(id || '').toLowerCase()];
	if (!c) return null;
	var defs = {
		traffic:   [L('流量历史', 'Traffic History'),         L('1m 分钟级、小时/日流量趋势与实时采样数据', '1m minute-level, hourly/daily trends & live traffic ring')],
		ledger:    [L('代理账本', 'Proxy Ledger'),            L('代理节点与分流组月度流量账本', 'Monthly proxy node and group traffic ledger')],
		apps:      [L('应用统计', 'App Statistics'),          L('被动应用识别流量与命中统计', 'Passive AppID traffic and hit statistics')],
		presence:  [L('上下线记录', 'Device Activity'),       L('终端上下线状态切换时间轴与快照', 'Client online/offline timeline and checkpoints')],
		devapps:   [L('设备应用时长', 'App Usage History'),   L('单终端应用使用时长与明细历史', 'Per-device app usage duration history')],
		sec:       [L('安全与登录日志', 'Security & Login Logs'), L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources')],
		evlog:     [L('运行事件日志', 'Runtime Event Log'),   L('守护进程调度与系统运行事件记录', 'Daemon scheduling and runtime event log')],
		dnshits:   [L('DNS 拦截历史', 'DNS Block History'),   L('按小时聚合的持久化 DNS 拦截趋势与明细', 'Persistent hourly DNS block history and recent hits')],
		dns_log:   [L('DNS 查询日志', 'DNS Query Log'),       L('最近 DNS 解析与广告拦截决策环形日志（支持搜索与筛选）', 'Searchable ring log of recent DNS queries and block decisions')],
		flow_log:  [L('连接流历史日志', 'Flow History Log'),  L('已完成连接的四元组、应用、路由与流量环形日志', 'Searchable ring log of completed flows with app, route, and traffic')],
		wan_pulse: [L('延迟监测', 'Latency Pulse'),           L('WAN/DNS/代理延迟与公网 IP 变更历史', 'WAN/DNS/Proxy latency & public IP change history')],
		timeslice_archive: [L('时刻透视磁盘归档', 'Time-Slice Disk Archive'), L('按天 gzip 压缩的 1 分钟时刻透视历史归档（可安全清理）', 'Daily gzip-compressed 1m Time-Slice historical archive (safe to clear)')],
		history_db: [L('SQLite 历史库', 'SQLite History DB'), L('长周期流量、应用与在线状态 WAL 数据库（90 天小时级）', 'Long-term traffic, app & presence WAL database (90d hourly)')],
		legacy:    [L('历史遗留缓存', 'Obsolete Legacy Files'), L('旧版本残留数据文件，可安全清理', 'Leftover files from earlier versions, safe to clear')]
	};
	return defs[c] ? { name: defs[c][0], desc: defs[c][1] } : null;
}

var SECTION_IDS = ['appearance', 'guard', 'feeds', 'qos', 'wg', 'notify', 'system', 'logs'];
function getSections() {
	return [
		{ id: 'appearance', label: L('外观', 'Appearance') }, { id: 'guard', label: L('防护', 'Guard') },
		{ id: 'feeds', label: L('订阅', 'Feeds') }, { id: 'qos', label: L('流控', 'QoS') },
		{ id: 'wg', label: L('隧道', 'Tunnel') }, { id: 'notify', label: L('通知', 'Alerts') },
		{ id: 'system', label: L('系统', 'System') }, { id: 'logs', label: L('日志', 'Logs') }
	];
}
function getCheckNames() {
	return {
		watcher:     L('核心调度守护进程 (zorad)', 'Core Scheduler (zorad)'),
		logread:     L('系统日志流 (logread)', 'System Log Stream (logread)'),
		rulesfile:   L('持久化防火墙规则文件', 'Persistent Firewall Rule File'),
		nftset:      L('内核 nftables IP 集合同步', 'Kernel nftables IP Set Sync'),
		nfthook:     L('防火墙阻断链挂载状态', 'Firewall Block Chain Hook'),
		geodb:       L('离线 IP 归属地库 (ip2region)', 'Offline GeoIP Database (ip2region)'),
		state:       L('配置存储目录可写性 (/etc/zora)', 'State Directory Writable (/etc/zora)'),
		appstats:    L('应用统计调度周期 (tick)', 'App Stats Scheduler (tick)'),
		autoprot:    L('登录防爆破自动封禁', 'Login Brute-Force Auto-Ban'),
		luci_realip: L('LuCI 真实客户端 IP 透传', 'LuCI Real Client IP Forwarding'),
		proxyengine: L('代理分流引擎 (Honk / Mihomo / OpenClash / sing-box)', 'Proxy Engine (Honk / Mihomo / OpenClash / sing-box)'),
		qosmate:     L('QoSmate HFSC + CAKE 队列', 'QoSmate HFSC + CAKE Queue'),
		dnsmasq:     L('Dnsmasq DNS 与 DNSSEC 代理', 'Dnsmasq DNS & DNSSEC Proxy')
	};
}
var FIXABLE_CHECKS = { nftset: 1, rulesfile: 1, nfthook: 1, watcher: 1, appstats: 1, logread: 1, luci_realip: 1 };
function getNotifyEventLabels() {
	return {
		auto_block: L('自动封禁攻击源', 'Auto-Block Attacker'), new_device: L('新设备接入提示', 'New Device Joined'),
		expire: L('封禁到期解除', 'Block Expired'), final_fallback: L('节点组兜底回落', 'Final Fallback'),
		dep_down: L('依赖服务离线', 'Service Down'), dep_up: L('依赖服务恢复', 'Service Recovered'),
		daily_report: L('每日流量日报', 'Daily Traffic Report'), sys_alert: L('内存 / OOM / CT 告警', 'Memory / OOM / CT Alert'),
		qos_alert: L('QoSmate 丢包异常', 'QoSmate Drop Alert'),
		autodirect_change: L('自动直连变动/异常', 'Auto-Direct Changes / Errors'),
		autodirect_patrol: L('自动直连检查摘要', 'Auto-Direct Check Summary')
	};
}
function getFeedIntervals() {
	return [
		{ v: 0, l: L('仅手动刷新', 'Manual Only') }, { v: 3600, l: L('每小时', 'Hourly') },
		{ v: 21600, l: L('每 6 小时', 'Every 6h') }, { v: 86400, l: L('每天', 'Daily') },
		{ v: 604800, l: L('每周', 'Weekly') }
	];
}

var FEED_GUIDE = {
	ip: {
		placeholder: 'https://www.spamhaus.org/drop/drop.txt', suffixes: '.txt / .list / .cidr / .ipset',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，禁止私网/本地地址）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, private/loopback blocked) or local upload (≤16 MB)',
		guideZh: '每行 IPv4/IPv6 或 CIDR（空格/逗号/分号分隔，自动跳过 <code>#</code> 与 <code>//</code> 注释）；单条上限 <code>20,000</code>（带防腰斩保护），增量对账进 <code>inet zora_block</code>。',
		guideEn: 'One IPv4/IPv6 or CIDR per line (space/comma/semicolon separated; <code>#</code> &amp; <code>//</code> comments skipped); up to <code>20,000</code> per feed with drop-protection, reconciled in-place into <code>inet zora_block</code>.'
	},
	domain: {
		placeholder: 'https://adaway.org/hosts.txt', suffixes: '.txt / .list / .hosts',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB) or local upload (≤16 MB)',
		guideZh: '支持 <strong>AdBlock / AdGuard DNS 语法</strong>（<code>||domain^</code> 拦截、<code>@@||allow^</code> 放行、<code>!</code> 注释）、<strong>Hosts 格式</strong>（<code>0.0.0.0 ad.example.com</code>）及<strong>纯域名</strong>；自动跳过元素隐藏（<code>##</code>）、正则与复杂 <code>$</code> 修饰符；全局上限 <code>20,000</code> 条，写入 <code>servers-file</code> 后 <code>SIGHUP</code> 无重启热加载（泛子域拦截）。',
		guideEn: 'Supports <strong>AdBlock / AdGuard DNS syntax</strong> (<code>||domain^</code> block, <code>@@||allow^</code> allow, <code>!</code> comments), <strong>Hosts</strong> (<code>0.0.0.0 ad.example.com</code>), and <strong>plain domains</strong>; skips cosmetic (<code>##</code>), regex, and unsupported <code>$</code> modifiers; global cap <code>20,000</code>, reloaded via <code>SIGHUP</code> without restarting dnsmasq.'
	},
	app: {
		placeholder: 'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/bilibili', suffixes: '.txt / .list',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB) or local upload (≤16 MB)',
		guideZh: '每行一条域名，支持 <code>domain:</code> / <code>full:</code> 前缀与 <code>@cn</code> 属性标签，自动忽略 <code>#</code> 注释与 <code>include:</code>/<code>regexp:</code>；以「订阅名称」作为归类应用名（不限条目数）。',
		guideEn: 'One domain per line; supports <code>domain:</code> / <code>full:</code> prefixes and <code>@cn</code> tags, skipping <code>#</code> comments and <code>include:</code>/<code>regexp:</code>; entries are grouped under the Feed Name (no entry cap).'
	},
	geosite: {
		placeholder: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat', suffixes: '.dat (V2Ray Protobuf)',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，超时 120s）或本地上传（≤16 MB，超过请用远程 URL）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, 120s timeout) or local upload (≤16 MB; use remote URL if larger)',
		guideZh: '标准 V2Ray <code>GeoSiteList</code> 二进制 <code>.dat</code> 包；自动剔除路由/TLD 污染类与无点裸词，且保留全部内置应用预设库与手工归类规则。',
		guideEn: 'Standard V2Ray <code>GeoSiteList</code> binary <code>.dat</code> pack; filters routing/TLD noise and dotless bare words while preserving all built-in AppID presets and manual rules.'
	},
	urlpack: {
		placeholder: 'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/category-cn', suffixes: '.txt / .list (AppID Pack)',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，超时 120s）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, 120s timeout) or local upload (≤16 MB)',
		guideZh: '按应用分节的文本扩展特征包（如 <code>v2fly</code> 中文应用扩展库）；自动按节导入多个应用域名规则，保留全部内置预设与手工归类规则，删除订阅即同步清理。',
		guideEn: 'Multi-app text extension pack (e.g. <code>v2fly</code> Chinese app pack); imports per-app domain sections while preserving built-in presets and manual rules, and cleans up on removal.'
	}
};
function renderFeedGuideHtml(kind) {
	var g = FEED_GUIDE[kind] || FEED_GUIDE.ip, en = zi18n.isEn();
	var row = function(k, v) { return '<div class="zora-fd-guide-row"><span class="zora-fd-guide-k">' + esc(k) + '</span><span class="zora-fd-guide-v">' + v + '</span></div>'; };
	return row(en ? 'Links' : '支持链接', en ? g.linksEn : g.linksZh) +
		row(en ? 'Suffixes' : '常见后缀', '<code class="mono">' + esc(g.suffixes) + '</code>') +
		row(en ? 'Syntax & Limits' : '语法与限制', en ? g.guideEn : g.guideZh);
}
function getFeedEmptyChipText(kind) {
	var g = FEED_GUIDE[kind] || FEED_GUIDE.ip;
	return L('未选择文件 (' + g.suffixes + ')', 'No file selected (' + g.suffixes + ')');
}
function getDscpOptions() {
	return [
		{ v: 'ef',   l: L('EF (46) · 最高实时 / 1:11 语音游戏', 'EF (46) · Realtime Voice/Game (1:11)') },
		{ v: 'cs5',  l: L('CS5 (40) · 高优先交互 / 1:11', 'CS5 (40) · High Interactive (1:11)') },
		{ v: 'cs4',  l: L('CS4 (32) · 视频会议流媒体 / 1:12', 'CS4 (32) · Video Conferencing (1:12)') },
		{ v: 'af41', l: L('AF41 (34) · 优先多媒体 / 1:12', 'AF41 (34) · Priority Media (1:12)') },
		{ v: 'cs0',  l: L('CS0 (0) · 默认标准队列 / 1:13', 'CS0 (0) · Best Effort (1:13)') },
		{ v: 'cs2',  l: L('CS2 (16) · 常规业务 / 1:14', 'CS2 (16) · Standard Bulk (1:14)') },
		{ v: 'cs1',  l: L('CS1 (8) · 后台下载低优 / 1:15', 'CS1 (8) · Background / Low (1:15)') }
	];
}

function normGameMode(m) {
	if (m === 'both' || m === 'or') return 'or';
	if (m === 'and' || m === 'small' || m === 'ports') return m;
	return 'or';
}
function gamePortPlaceholder(mode) {
	var m = normGameMode(mode);
	if (m === 'and') return L('!443, !53 或 3074, 27015-27030', '!443, !53 or 3074, 27015-27030');
	if (m === 'small') return L('仅小包模式无需端口', 'Not used in Small Pkts mode');
	return '3074, 27015-27030 | !443, !53 | tcp:7000-7100';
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

function renderGameGuideHtml() {
	var examples = [
		{ expr: '!443, !53', mode: 'and', note: L('排除 QUIC/DNS', 'Exclude QUIC/DNS') },
		{ expr: 'len<300 & !443, !53 | 3074, 27015-27030', mode: 'ports', note: L('小包排除443 或 指定端口', 'Small !443 OR Ports') },
		{ expr: '3074, 27015-27030 | tcp:7000-7100', mode: 'ports', note: L('UDP + TCP 混合', 'UDP + TCP Mix') }
	];
	var gr = function(k, d) { return '<div class="zora-game-guide-row">' + k + '<span class="zora-game-guide-d">' + esc(d) + '</span></div>'; };
	return '<div class="zora-game-guide-grid">' +
		gr('<code>&amp;</code><span>/</span><code>AND</code>', L('同条规则「且」同时满足', 'Same-rule AND (all must match)')) +
		gr('<code>|</code><span>/</span><code>OR</code>', L('拆成多条规则「或」任一命中', 'Split into separate OR rules')) +
		gr('<code>!</code><span>/</span><code>!=</code>', L('排除端口或端口段（如 !443, !53）', 'Exclude port/range (e.g. !443, !53)')) +
		gr('<code>tcp:</code><code>udp:</code><code>len&lt;300</code>', L('指定协议或包长上限（默认 udp:）', 'Protocol or length cap (default udp:)')) +
		'</div><div class="zora-game-ex-row"><span class="zora-game-ex-lbl">' + esc(L('示例（点击填入）', 'Examples (click to fill)')) + '</span>' +
		examples.map(function(ex) {
			return '<button type="button" class="zora-game-ex-chip" data-game-ex="' + esc(ex.expr) + '" data-game-ex-mode="' + esc(ex.mode) + '">' +
				'<code class="mono">' + esc(ex.expr) + '</code><span class="zora-game-ex-chip-note">' + esc(ex.note) + '</span></button>';
		}).join('') + '</div>';
}

function normalizeSection(raw) {
	var s = String(raw || '').toLowerCase();
	if (s === 'tunnel') s = 'wg';
	if (s === 'alerts') s = 'notify';
	return SECTION_IDS.indexOf(s) !== -1 ? s : 'appearance';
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
function cleanChannelName(raw) { return String(zrpc.stripEmoji(raw) || '').trim().replace(/[\s,:;，。：；\-–—·\/]+$/, ''); }
function fmtLogTime(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--/-- --:--:--';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtLogTimeFull(ts) {
	var n = Number(ts) || 0;
	if (!n) return '0000-00-00 00:00:00';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtLogHms(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--:--';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtFlowDuration(ts, startTs) {
	var end = Number(ts) || 0, start = Number(startTs) || 0;
	if (!end || !start || end < start) return '';
	var sec = Math.floor(end - start);
	if (sec < 1) return '<1s';
	if (sec < 60) return sec + 's';
	if (sec < 3600) {
		var m = Math.floor(sec / 60), s = sec % 60;
		return s ? (m + 'm ' + s + 's') : (m + 'm');
	}
	var h = Math.floor(sec / 3600), rm = Math.floor((sec % 3600) / 60);
	return rm ? (h + 'h ' + rm + 'm') : (h + 'h');
}
function normalizeLogsSubtab(raw) {
	var s = String(raw || '').trim().toLowerCase();
	if (s === 'dns' || s === 'dnslog' || s === 'dns_log') return 'dns';
	if (s === 'flows' || s === 'flow' || s === 'flowlog' || s === 'flow_log') return 'flows';
	return 'events';
}
function normalizeLogLevel(raw) {
	var s = String(raw || 'info').toLowerCase();
	if (s === 'err' || s === 'error' || s === 'crit' || s === 'fatal') return 'error';
	if (s === 'warn' || s === 'warning') return 'warn';
	return (s === 'debug' || s === 'trace') ? 'debug' : 'info';
}
function hasLogMeta(meta) {
	if (meta == null) return false;
	if (typeof meta === 'string') return meta.trim().length > 0;
	if (Array.isArray(meta)) return meta.length > 0;
	return typeof meta === 'object' ? Object.keys(meta).length > 0 : true;
}
function formatLogMeta(meta) {
	if (!hasLogMeta(meta)) return '';
	if (typeof meta === 'string') return meta.trim();
	try { return JSON.stringify(meta, null, 2); } catch (e) { return String(meta); }
}
function formatLogMetaInline(meta) {
	if (!hasLogMeta(meta)) return '';
	if (typeof meta === 'string') return meta.replace(/\s+/g, ' ').trim();
	try { return JSON.stringify(meta); } catch (e) { return String(meta); }
}
function logSourceLabel(src) {
	var k = String(src || 'system').toLowerCase();
	return (k === 'auth' || k === 'action' || k === 'daemon' || k === 'system') ? zi18n.t('logs.src_' + k) : (src || zi18n.t('logs.src_system'));
}
var SECTION_RENDERERS = { appearance: 'renderAppearance', guard: 'renderGuard', feeds: 'renderFeeds', qos: 'renderQos', wg: 'renderWg', notify: 'renderNotify', system: 'renderSystem', logs: 'renderLogs' };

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

function highlightLogText(raw, query) {
	var text = String(raw == null ? '' : raw);
	var q = String(query == null ? '' : query).trim();
	if (!q) return esc(text);
	var lower = text.toLowerCase(), needle = q.toLowerCase();
	if (lower.indexOf(needle) === -1) return esc(text);
	var out = [], pos = 0, idx, step = q.length;
	if (step <= 0) return esc(text);
	while ((idx = lower.indexOf(needle, pos)) !== -1) {
		out.push(esc(text.slice(pos, idx)));
		out.push('<mark class="zora-evlog-mark">' + esc(text.slice(idx, idx + step)) + '</mark>');
		pos = idx + step;
	}
	out.push(esc(text.slice(pos)));
	return out.join('');
}

return baseclass.extend({
	SECTIONS: getSections(),
	getSections: getSections,
	normalizeSection: normalizeSection,

	create: function(opts) {
		var self = Object.create(this);
		self.opts = opts || {}; self.section = normalizeSection(opts && opts.section); self.currentVersion = '4.4.0';
		self.cache = { devices: [], apps: [], wgConfigs: {} };
		self._ipCatSeq = 0; self._updPollTimer = null; self._geoipPollTimer = null; self._logsPollTimer = null; self._logsSearchTimer = null; self._logsReqSeq = 0;
		self._logsSubtab = 'events';
		self._logsState = { level: 'all', source: 'all', q: '', auto: false, debug: false, items: [], counts: {}, sources: {}, total: 0, limit: 200 };
		self._dnsLogReqSeq = 0; self._dnsLogSearchTimer = null;
		self._dnsLogState = { q: '', client: '', status: 'all', qtype: 'all', offset: 0, limit: 50, total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true };
		self._flowLogReqSeq = 0; self._flowLogSearchTimer = null;
		self._flowLogState = { q: '', client: '', mode: 'all', app: '', offset: 0, limit: 50, total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true };
		self.geoipData = {};
		self.caps = {};
		self.wallpaperMeta = null; self._wpFetched = false; self.rootEl = null; self.bodyEl = null; self.pillsEl = null;
		self._onOpenLogs = function(ev) {
			var d = (ev && ev.detail) || {};
			self.openLogsSubtab(d.subtab || d.tab || 'events');
		};
		self._onOpenSettings = function(ev) {
			var d = (ev && ev.detail) || {};
			var sec = normalizeSection(d.tab || d.section || 'appearance');
			if (d.anchor) window._zoraSettingsAnchor = (typeof d.anchor === 'string') ? { id: d.anchor } : d.anchor;
			if (d.focus) window.__zoraPendingSettingsFocus = String(d.focus);
			if (self.hostEl && !self.hostEl.hidden) {
				if (self.section !== sec) self.switchSection(sec, false);
				else { self._consumePendingAnchor(); self._consumePendingFocus(); }
			} else {
				window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: 'settings:' + sec } }));
				if (self.opts && typeof self.opts.onSectionChange === 'function') self.opts.onSectionChange(sec);
			}
		};
		window.addEventListener('zora:open-logs', self._onOpenLogs);
		window.addEventListener('zora:open-settings', self._onOpenSettings);
		return self;
	},

	getCaps: function() {
		if (this.caps && typeof this.caps === 'object' && Object.keys(this.caps).length) return this.caps;
		if (this.ov && this.ov.capabilities && typeof this.ov.capabilities === 'object') return this.ov.capabilities;
		return {};
	},

	openLogsSubtab: function(subtab) {
		var sub = normalizeLogsSubtab(subtab);
		window._zoraPendingLogsSubtab = sub;
		this._logsSubtab = sub;
		if (this.hostEl && !this.hostEl.hidden) {
			if (this.section !== 'logs') this.switchSection('logs', false);
			else this.switchLogsSubtab(sub);
		} else {
			window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: 'settings:logs' } }));
			if (this.opts && typeof this.opts.onSectionChange === 'function') this.opts.onSectionChange('logs');
		}
	},

	mount: function(hostEl, initialSection) {
		var self = this;
		this.hostEl = hostEl;
		this.section = normalizeSection(initialSection || this.section);
		if (!this._boundGlobalSync) {
			this._boundGlobalSync = true;
			var syncApp = function() { if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden) self.syncAppearanceSegments(); };
			var onPollChanged = function(ev) {
				syncApp();
				var k = ev && ev.detail && ev.detail.key;
				if (!k || k === 'evlog_poll_sec') self.syncLogsPollTimer();
			};
			window.addEventListener('zora:theme-changed', syncApp);
			window.addEventListener('zora:poll-changed', onPollChanged);
			window.addEventListener('zora:slow-poll-changed', syncApp);
			window.addEventListener('zora:wallpaper-changed', syncApp);
			window.addEventListener('zora:surface-changed', syncApp);
			window.addEventListener('zora:palette-changed', syncApp);
			window.addEventListener('zora:settings-anchor', function(ev) {
				var d = ev && ev.detail;
				if (d && d.id) window._zoraSettingsAnchor = d;
				if (self.hostEl && !self.hostEl.hidden) self._consumePendingAnchor();
			});
			window.addEventListener('zora:lang-changed', function() { if (self.hostEl && !self.hostEl.hidden) { self.buildShell(); self.switchSection(self.section, true); } });
			window.addEventListener('zora:subview-changed', function(ev) { if ((ev && ev.detail ? ev.detail : {}).sub !== 'settings') { self.stopLogsPoll(); self.stopGeoipPoll(); } });
		}
		if (!this._verFetched) {
			this._verFetched = true;
			safeCall(callUpdateCheck('0')).then(function(res) {
				if (res && res.current) {
					self.currentVersion = String(res.current);
					var sub = self.byId('zora-settings-sub');
					if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
				}
			});
		}
		this.buildShell();
		this.switchSection(this.section, true);
		return this.rootEl;
	},

	buildShell: function() {
		var self = this;
		this.hostEl.innerHTML = '';
		var backBtn = E('button', {
			type: 'button', 'class': 'btn-tactile', id: 'zora-settings-back',
			click: function() {
				var goBack = function() { self.stopLogsPoll(); self.stopGeoipPoll(); if (self.opts.onBack) self.opts.onBack(); };
				if (self.hasDirtyChanges()) {
					self.confirmDiscard(
						goBack,
						'当前页面有未保存的设置更改，确定放弃并返回总览吗？',
						'You have unsaved settings on this tab. Discard changes and return to Dashboard?',
						'放弃并返回',
						'Discard & Leave'
					);
					return;
				}
				goBack();
			}
		});
		backBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg><span>' + esc(L('返回总览', 'Overview')) + '</span>';
		var header = E('header', { 'class': 'zora-settings-header bento-card' }, [
			E('div', { 'class': 'zora-settings-title-row' }, [
				backBtn,
				E('div', { 'class': 'zora-settings-heading' }, [
					E('h1', { 'class': 'zora-settings-title' }, L('Zora 设置', 'Zora Settings')),
					E('p', { 'class': 'zora-settings-sub', id: 'zora-settings-sub' }, 'Zora v' + (this.currentVersion || '4.4.0') + ' · OpenWrt')
				])
			]),
			this.pillsEl = E('nav', { 'class': 'zora-settings-pills', 'aria-label': L('设置分组', 'Settings sections') }, getSections().map(function(sec) {
				return E('button', {
					type: 'button', 'class': 'zora-ws-tab' + (sec.id === self.section ? ' is-active' : ''),
					'data-sec-id': sec.id, click: function() { self.switchSection(sec.id); }
				}, sec.label);
			}))
		]);
		this.bodyEl = E('div', { 'class': 'zora-settings-body', id: 'zora-settings-body' });
		if (!this.bodyEl._zoraDirtyBound) {
			this.bodyEl._zoraDirtyBound = true;
			var SKIP_DIRTY = { 'zora-g-ip-filter': 1, 'zora-evlog-q': 1, 'zora-dnslog-q': 1, 'zora-dnslog-qtype': 1, 'zora-flowlog-q': 1, 'zora-sig-search': 1, 'zora-wp-url-inp': 1, 'zora-geoip-custom-url': 1, 'zora-nt-type': 1, 'zora-nt-name': 1, 'zora-nt-url': 1, 'zora-nt-token': 1, 'zora-nt-chat': 1, 'zora-ad-excl-search': 1, 'zora-ad-excl-input': 1, 'zora-dp-name': 1, 'zora-dp-group': 1, 'zora-dp-url': 1, 'zora-ds-host': 1, 'zora-ds-port': 1, 'zora-ds-region': 1 };
			var DIRTY_SAVE_IDS = { 'zora-g-auto-save': 1, 'zora-q-game-save': 1, 'zora-wg-save-cfg': 1, 'zora-nt-events-save': 1, 'zora-ad-set-save': 1, 'zora-dg-save': 1, 'zora-ac-save': 1, 'zora-sp-save': 1, 'zora-geoip-save': 1 };
			var findCardSaveBtn = function(card) {
				if (!card || !card.querySelectorAll) return null;
				var btns = card.querySelectorAll('.btn-tactile.is-primary:not([disabled])');
				for (var i = 0; i < btns.length; i++) {
					if (btns[i].id && DIRTY_SAVE_IDS[btns[i].id]) return btns[i];
				}
				return null;
			};
			var markDirty = function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var tag = (t.tagName || '').toLowerCase();
				if ((tag !== 'input' && tag !== 'select' && tag !== 'textarea') || t.type === 'search' || t.type === 'file' || SKIP_DIRTY[t.id]) return;
				var card = t.closest('.zora-set-card'), saveBtn = findCardSaveBtn(card);
				if (saveBtn) {
					saveBtn.classList.add('is-dirty');
					self.updateDirtyBar();
				}
			};
			this.bodyEl.addEventListener('input', markDirty);
			this.bodyEl.addEventListener('change', markDirty);
		}
		this.bodyEl.addEventListener('change', function(ev) {
			var inp = ev.target;
			if (!inp || inp.type !== 'checkbox' || !inp.closest) return;
			var pill = inp.closest('.zora-check-pill');
			if (pill) pill.classList.toggle('is-on', !!inp.checked);
		});
		var dirtyBar = E('div', { 'class': 'zora-dirty-bar', id: 'zora-dirty-bar', role: 'status', 'aria-live': 'polite', 'aria-hidden': 'true' }, [
			E('span', { 'class': 'zora-dirty-bar-dot', 'aria-hidden': 'true' }),
			E('span', { 'class': 'zora-dirty-bar-lbl', id: 'zora-dirty-bar-lbl' }, L('有未保存更改', 'Unsaved changes')),
			E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-dirty-bar-revert', click: function() { self.revertDirtyChanges(); } }, L('还原', 'Revert')),
			E('button', { type: 'button', 'class': 'btn-tactile is-primary is-sm', id: 'zora-dirty-bar-save', click: function() { self.saveDirtyCards(); } }, L('保存', 'Save'))
		]);
		this.rootEl = E('section', { 'class': 'zora-settings-shell' }, [header, this.bodyEl, dirtyBar]);
		this.hostEl.appendChild(this.rootEl);
	},

	byId: function(id) { return (this.hostEl && this.hostEl.querySelector('[id="' + id + '"]')) || dom.byId(id); },

	updateDirtyBar: function() {
		var bar = (this.rootEl && this.rootEl.querySelector ? this.rootEl.querySelector('#zora-dirty-bar') : null) || document.getElementById('zora-dirty-bar');
		if (!bar) return;
		var cards = [];
		if (this.bodyEl) {
			this.bodyEl.querySelectorAll('.btn-tactile.is-primary.is-dirty').forEach(function(btn) {
				var card = (btn.closest && btn.closest('.zora-set-card')) || btn;
				if (cards.indexOf(card) === -1) cards.push(card);
			});
		}
		var n = cards.length;
		var lbl = (bar.querySelector && bar.querySelector('.zora-dirty-bar-lbl')) || document.getElementById('zora-dirty-bar-lbl');
		if (n > 0) {
			if (lbl) lbl.textContent = L('有 ' + n + ' 张卡片未保存', n + ' unsaved card' + (n === 1 ? '' : 's'));
			bar.classList.add('is-open');
			bar.setAttribute('aria-hidden', 'false');
		} else {
			if (lbl) lbl.textContent = L('有未保存更改', 'Unsaved changes');
			bar.classList.remove('is-open');
			bar.setAttribute('aria-hidden', 'true');
		}
	},

	hasDirtyChanges: function() {
		return !!(this.bodyEl && this.bodyEl.querySelector('.btn-tactile.is-primary.is-dirty'));
	},

	clearDirtyMarks: function() {
		if (!this.bodyEl) return;
		this.bodyEl.querySelectorAll('.btn-tactile.is-primary.is-dirty').forEach(function(btn) { btn.classList.remove('is-dirty'); });
	},

	clearDirtyState: function() {
		this.clearDirtyMarks();
		this.updateDirtyBar();
	},

	confirmDiscard: function(onConfirm, msgZh, msgEn, okZh, okEn) {
		var self = this;
		return zConfirm(L(msgZh || '当前页面有未保存的设置更改，确定放弃吗？', msgEn || 'You have unsaved settings on this tab. Discard changes?'), {
			title: L('放弃未保存更改', 'Discard Unsaved Changes'),
			confirmText: L(okZh || '放弃更改', okEn || 'Discard'),
			danger: true
		}).then(function(ok) {
			if (!ok) return false;
			self.clearDirtyState();
			if (typeof onConfirm === 'function') onConfirm();
			return true;
		});
	},

	destroy: function() {
		if (this._colorPicker) { try { this._colorPicker.close(); } catch (e) {} this._colorPicker = null; }
		if (this._onOpenLogs) { window.removeEventListener('zora:open-logs', this._onOpenLogs); this._onOpenLogs = null; }
		if (this._dirtyObserver) { try { this._dirtyObserver.disconnect(); } catch (e) {} this._dirtyObserver = null; }
		if (this._updPollTimer) { clearInterval(this._updPollTimer); this._updPollTimer = null; }
		this.stopGeoipPoll();
		this.stopLogsPoll();
		this.clearDirtyState();
		var bar = (this.rootEl && this.rootEl.querySelector ? this.rootEl.querySelector('#zora-dirty-bar') : null) || document.getElementById('zora-dirty-bar');
		if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
	},

	revertDirtyChanges: function() {
		var name = SECTION_RENDERERS[this.section];
		this.clearDirtyState();
		if (name && typeof this[name] === 'function') this[name](true);
	},

	saveDirtyCards: function() {
		if (this.bodyEl) {
			this.bodyEl.querySelectorAll('.btn-tactile.is-primary.is-dirty').forEach(function(btn) { if (!btn.disabled) btn.click(); });
		}
		this.updateDirtyBar();
	},

	_consumePendingAnchor: function() {
		var pending = window._zoraSettingsAnchor;
		if (!pending || !this.hostEl || this.hostEl.hidden) return;
		var targetId = typeof pending === 'string' ? pending : (pending && pending.id ? String(pending.id) : '');
		if (!targetId) return;
		var el = this.hostEl.querySelector('[id="' + targetId.replace(/"/g, '\\"') + '"]');
		if (!el) return;
		window._zoraSettingsAnchor = null;
		requestAnimationFrame(function() {
			try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} }
			el.classList.remove('zora-anchor-flash');
			void el.offsetWidth;
			el.classList.add('zora-anchor-flash');
			setTimeout(function() { el.classList.remove('zora-anchor-flash'); }, 1800);
		});
	},

	_consumePendingFocus: function() {
		var focusId = window.__zoraPendingSettingsFocus;
		if (!focusId || !this.hostEl || this.hostEl.hidden) return;
		var safeId = String(focusId).replace(/"/g, '\\"');
		var el = this.hostEl.querySelector('[id="' + safeId + '"]') || document.getElementById(String(focusId));
		if (!el) return;
		window.__zoraPendingSettingsFocus = null;
		var wrap = (el.closest && el.closest('.zora-field, .switch-row, .zora-compact-row')) || el;
		requestAnimationFrame(function() {
			try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} }
			try {
				if (!el.disabled && typeof el.focus === 'function') el.focus({ preventScroll: true });
			} catch (e) {
				try { if (!el.disabled && typeof el.focus === 'function') el.focus(); } catch (e2) {}
			}
			wrap.classList.remove('is-focus-pulse');
			void wrap.offsetWidth;
			wrap.classList.add('is-focus-pulse');
			setTimeout(function() { wrap.classList.remove('is-focus-pulse'); }, 1900);
		});
	},

	paintPreservingScroll: function(silent, paintFn) {
		var hadAnchor = !!(window._zoraSettingsAnchor || window.__zoraPendingSettingsFocus);
		if (!silent || hadAnchor) {
			paintFn();
			this._consumePendingAnchor();
			this._consumePendingFocus();
			return;
		}
		var prevScroll = window.scrollY || document.documentElement.scrollTop || 0;
		paintFn();
		window.scrollTo(0, prevScroll);
		if (window.requestAnimationFrame) {
			window.requestAnimationFrame(function() { window.scrollTo(0, prevScroll); });
		}
	},

	renderSection: function(sec, silent) {
		var name = SECTION_RENDERERS[sec];
		if (!name || typeof this[name] !== 'function') return;
		this.clearDirtyState();
		if (!silent && this.bodyEl) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		this[name](silent);
	},

	stopGeoipPoll: function() {
		if (this._geoipPollTimer) { clearInterval(this._geoipPollTimer); this._geoipPollTimer = null; }
	},

	stopLogsPoll: function() {
		if (this._logsPollTimer) { clearInterval(this._logsPollTimer); this._logsPollTimer = null; }
		if (this._logsSearchTimer) { clearTimeout(this._logsSearchTimer); this._logsSearchTimer = null; }
		if (this._dnsLogSearchTimer) { clearTimeout(this._dnsLogSearchTimer); this._dnsLogSearchTimer = null; }
		if (this._flowLogSearchTimer) { clearTimeout(this._flowLogSearchTimer); this._flowLogSearchTimer = null; }
	},

	updateLogsLatestButton: function(awayOverride) {
		var listEl = this.byId('zora-evlog-list');
		var btn = this.byId('zora-evlog-latest');
		if (!btn) return;
		var away = (awayOverride !== undefined) ? !!awayOverride : !!(listEl && listEl.scrollTop > 12);
		btn.hidden = !away;
		btn.setAttribute('aria-hidden', away ? 'false' : 'true');
		if (listEl) listEl._zoraAway = away;
	},

	isLogsAutoPausedByPage: function() {
		if (this._logsSubtab === 'dns') return !!(this._dnsLogState && Number(this._dnsLogState.offset) > 0);
		if (this._logsSubtab === 'flows') return !!(this._flowLogState && Number(this._flowLogState.offset) > 0);
		return false;
	},

	refreshActiveLogs: function() {
		if (this._logsSubtab === 'dns') return this.loadDnsLog(false);
		if (this._logsSubtab === 'flows') return this.loadFlowLog(false);
		return this.loadLogs(false);
	},

	syncLogsPollTimer: function() {
		var self = this;
		if (this._logsPollTimer) { clearInterval(this._logsPollTimer); this._logsPollTimer = null; }
		var evSec = getEvlogPollSec();
		var autoOn = !!this._logsAuto;
		var pausedByPage = autoOn && this.isLogsAutoPausedByPage();
		var autoBtn = this.byId('zora-logs-auto');
		if (autoBtn) {
			autoBtn.classList.toggle('is-primary', autoOn && !pausedByPage);
			autoBtn.classList.toggle('is-paused', pausedByPage);
			autoBtn.setAttribute('aria-pressed', autoOn ? 'true' : 'false');
			var lbl = autoOn
				? (pausedByPage ? L('自动刷新（翻页暂停）', 'Auto (paused)') : zi18n.t('logs.auto_on', { sec: evSec }))
				: zi18n.t('logs.auto_off');
			autoBtn.innerHTML = (autoOn ? '<span class="zora-logs-auto-dot" aria-hidden="true"></span>' : '') + '<span>' + esc(lbl) + '</span>';
		}
		if (this.section === 'logs' && autoOn) {
			this._logsPollTimer = setInterval(function() {
				if (self.section !== 'logs' || !self.hostEl || self.hostEl.hidden) { self.stopLogsPoll(); return; }
				if (document.hidden || self.isLogsAutoPausedByPage()) return;
				if (self._logsSubtab === 'dns' || self._logsSubtab === 'flows') {
					var wrap = self.byId(self._logsSubtab === 'dns' ? 'zora-dnslog-wrap' : 'zora-flowlog-wrap');
					if (wrap && wrap.querySelector('tbody tr:hover')) return;
				}
				self.refreshActiveLogs();
			}, evSec * 1000);
		}
	},

	switchSection: function(rawSec, silent, forceDiscard) {
		var self = this, sec = normalizeSection(rawSec);
		if (!silent && !forceDiscard && this.section && this.section !== sec && this.hasDirtyChanges()) {
			this.confirmDiscard(
				function() { self.switchSection(sec, false, true); },
				'当前页面有未保存的设置更改，确定放弃并切换标签页吗？',
				'You have unsaved settings on this tab. Discard changes and switch?',
				'放弃并切换',
				'Discard & Switch'
			);
			return;
		}
		if (this._colorPicker) { try { this._colorPicker.close(); } catch (e) {} this._colorPicker = null; }
		var changed = !!(this.section && this.section !== sec);
		if (changed) {
			this.clearDirtyState();
		}
		if (this.section === 'system' && sec !== 'system' && this._updPollTimer) { clearInterval(this._updPollTimer); this._updPollTimer = null; }
		if (sec !== 'feeds') this.stopGeoipPoll();
		if (sec !== 'logs') this.stopLogsPoll();
		this.section = sec;
		if (this.pillsEl) {
			var activeBtn = null;
			this.pillsEl.querySelectorAll('[data-sec-id]').forEach(function(btn) {
				var on = btn.getAttribute('data-sec-id') === sec;
				btn.classList.toggle('is-active', on);
				if (on) activeBtn = btn;
			});
			if (activeBtn && activeBtn.scrollIntoView) {
				activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
				if (window.requestAnimationFrame) window.requestAnimationFrame(function() { if (activeBtn.scrollIntoView) activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' }); });
			}
		}
		if (!silent && this.opts.onSectionChange) this.opts.onSectionChange(sec);
		this.renderSection(sec, silent);
		if (!silent && changed) window.scrollTo(0, 0);
		if (this.bodyEl) triggerTransientAnim(this.bodyEl, 'zora-sec-enter', ['zora-sec-enter'], 260);
	},

	formatWallpaperMeta: function(meta) {
		if (!meta || typeof meta !== 'object') return '';
		var title = String(meta.title || '').trim(), copy = String(meta.copyright || '').trim();
		if (title && copy) return copy.indexOf(title) !== -1 ? copy : (title + ' · ' + copy);
		return copy || title;
	},

	/* ======================================================================
	   SECTION 1: APPEARANCE & LAYOUT
	   ====================================================================== */
	syncAppearanceSegments: function() {
		if (!this.bodyEl || this.section !== 'appearance') return;
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();
		var curSlowPoll = getSlowPollSec();
		var curDnsPoll = getDnsPollSec();
		var curHistPoll = getHistoryPollSec();
		var curSiteProbe = getSiteProbeSec();
		var curEvlogPoll = getEvlogPollSec();
		var curWp = (typeof zrpc.getWallpaperMode === 'function') ? zrpc.getWallpaperMode() : (document.documentElement.getAttribute('data-zora-wallpaper') || 'solid');
		var curSurface = (typeof zrpc.getSurfaceMode === 'function') ? zrpc.getSurfaceMode() : (document.documentElement.getAttribute('data-zora-surface') || 'flat');
		if (curSurface !== 'flat' && curSurface !== 'liquid') curSurface = 'flat';
		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-pref') === curPref); });
		this.bodyEl.querySelectorAll('[data-set-surface]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-surface') === curSurface); });
		this.bodyEl.querySelectorAll('[data-set-wallpaper]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-wallpaper') === curWp); });
		var bingRow = this.byId('zora-set-wp-bing-bar'), customPanel = this.byId('zora-set-wp-custom-panel');
		if (bingRow) bingRow.hidden = (curWp !== 'bing');
		if (customPanel) customPanel.hidden = (curWp !== 'custom');
		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-poll')) === curPoll); });
		this.bodyEl.querySelectorAll('[data-set-slow-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-slow-poll')) === curSlowPoll); });
		this.bodyEl.querySelectorAll('[data-set-dns-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-dns-poll')) === curDnsPoll); });
		this.bodyEl.querySelectorAll('[data-set-history-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-history-poll')) === curHistPoll); });
		this.bodyEl.querySelectorAll('[data-set-site-probe]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-site-probe')) === curSiteProbe); });
		this.bodyEl.querySelectorAll('[data-set-evlog-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-evlog-poll')) === curEvlogPoll); });
		var rootEl = document.documentElement;
		var isDark = !!(rootEl && (rootEl.getAttribute('data-zora-mode') === 'dark' || rootEl.getAttribute('data-darkmode') === 'true'));
		var curPal = (typeof zrpc.getPalette === 'function') ? zrpc.getPalette() : 'default';
		this.bodyEl.querySelectorAll('[data-set-palette]').forEach(function(btn) {
			var id = btn.getAttribute('data-set-palette');
			var on = id === curPal;
			btn.classList.toggle('is-active', on);
			btn.setAttribute('aria-pressed', on ? 'true' : 'false');
			var sw = zpalette.presetSwatches(id, isDark);
			btn.querySelectorAll('.zora-pal-dot').forEach(function(dot, i) { if (sw[i]) dot.style.background = sw[i]; });
		});
		var palPanel = this.byId('zora-pal-custom-panel');
		if (palPanel) palPanel.classList.toggle('is-active', curPal === 'custom');
	},

	renderAppearance: function() {
		var self = this;
		if (self._colorPicker) { try { self._colorPicker.close(); } catch (e) {} self._colorPicker = null; }
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();
		var curSlowPoll = getSlowPollSec();
		var curDnsPoll = getDnsPollSec();
		var curHistPoll = getHistoryPollSec();
		var curSiteProbe = getSiteProbeSec();
		var curEvlogPoll = getEvlogPollSec();
		var caps = this.getCaps ? this.getCaps() : {};
		var supports1s = !!(caps && caps.supports_1s_sampling === true)
			|| (typeof zrpc.supports1sSampling === 'function' && zrpc.supports1sSampling());
		var pollTiers = supports1s ? [1, 2, 5, 10] : [2, 5, 10];
		var fmtSecOpt = function(sec, defVal) {
			if (sec === 0) return { v: 0, l: zi18n.t('studio.poll_off') };
			return { v: sec, l: L(sec + ' 秒' + (sec === defVal ? ' (默认)' : ''), sec + 's' + (sec === defVal ? ' (Default)' : '')) };
		};
		var curLangPref = (typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : zi18n.getLang();
		var curWp = (typeof zrpc.getWallpaperMode === 'function') ? zrpc.getWallpaperMode() : (document.documentElement.getAttribute('data-zora-wallpaper') || 'solid');
		var curSurface = (typeof zrpc.getSurfaceMode === 'function') ? zrpc.getSurfaceMode() : (document.documentElement.getAttribute('data-zora-surface') || 'flat');
		if (curSurface !== 'flat' && curSurface !== 'liquid') curSurface = 'flat';
		var wpCaption = this.formatWallpaperMeta(this.wallpaperMeta);
		var customWpUrl = typeof zrpc.getCustomWallpaperUrl === 'function' ? zrpc.getCustomWallpaperUrl() : '';
		var isDarkTheme = (function() {
			var rootEl = document.documentElement;
			return !!(rootEl && (rootEl.getAttribute('data-zora-mode') === 'dark' || rootEl.getAttribute('data-darkmode') === 'true'));
		})();
		var curPalette = (typeof zrpc.getPalette === 'function') ? zrpc.getPalette() : 'default';
		var curPaletteCustom = (typeof zrpc.getPaletteCustom === 'function') ? zrpc.getPaletteCustom() : null;
		var palDefaultSw = zpalette.presetSwatches('default', isDarkTheme);
		var customPalVals = curPaletteCustom || {
			direct_down: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[0] || palDefaultSw[0],
			proxy_down: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[1] || palDefaultSw[1],
			direct_up: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[2] || palDefaultSw[2],
			proxy_up: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[3] || palDefaultSw[3]
		};
		var palCustomDefs = [
			{ k: 'direct_down', l: L('直连↓', 'Direct↓') },
			{ k: 'proxy_down', l: L('代理↓', 'Proxy↓') },
			{ k: 'direct_up', l: L('直连↑', 'Direct↑') },
			{ k: 'proxy_up', l: L('代理↑', 'Proxy↑') }
		];
		var paletteCardsHtml = zpalette.PRESETS.map(function(p) {
			var sw = zpalette.presetSwatches(p.id, isDarkTheme);
			var active = curPalette === p.id;
			return '<button type="button" class="zora-pal-card' + (active ? ' is-active' : '') + '" data-set-palette="' + esc(p.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
				'<span class="zora-pal-swatches" aria-hidden="true">' + sw.map(function(c) { return '<span class="zora-pal-dot" style="background:' + esc(c) + '"></span>'; }).join('') + '</span>' +
				'<span class="zora-pal-name">' + esc(L(p.zh, p.en)) + '</span></button>';
		}).join('');
		var palQuickColors = [
			{ hex: '#2563D8', zh: '蓝', en: 'Blue' },
			{ hex: '#4F46E5', zh: '靛蓝', en: 'Indigo' },
			{ hex: '#7C3AED', zh: '紫罗兰', en: 'Violet' },
			{ hex: '#E11D48', zh: '玫红', en: 'Rose' },
			{ hex: '#F97316', zh: '珊瑚橙', en: 'Coral' },
			{ hex: '#D97706', zh: '琥珀', en: 'Amber' },
			{ hex: '#EAB308', zh: '金黄', en: 'Gold' },
			{ hex: '#10B981', zh: '翡翠绿', en: 'Emerald' },
			{ hex: '#0D9488', zh: '青绿', en: 'Teal' },
			{ hex: '#06B6D4', zh: '青色', en: 'Cyan' },
			{ hex: '#64748B', zh: '石板灰', en: 'Slate' }
		];
		var paletteLiveBarHtml = '<div class="zora-pal-live-bar" id="zora-pal-live-bar" role="img" aria-label="' + esc(L('4 通道实时预览', 'Live 4-channel preview')) + '">' +
			zpalette.CUSTOM_KEYS.map(function(k) {
				var hex = String(customPalVals[k] || '#000000');
				if (!zpalette.isHexColor(hex)) hex = '#000000';
				return '<span class="zora-pal-live-seg" data-pal-live="' + esc(k) + '" style="background:' + esc(hex.toUpperCase()) + ';"></span>';
			}).join('') + '</div>';
		var paletteBody =
			'<div class="zora-pal-grid" id="zora-pal-grid">' + paletteCardsHtml + '</div>' +
			'<div class="zora-field-hint">' + esc(L('语义配色同步作用于实时曲线、客户端与应用的 4 通道分向、延迟与域名卡片。', 'Semantic colors apply to the Real-Time chart, 4-way client/app splits, latency and domain cards.')) + '</div>' +
			'<details class="zora-pal-custom-panel' + (curPalette === 'custom' ? ' is-active' : '') + '" id="zora-pal-custom-panel"' + (curPalette === 'custom' ? ' open' : '') + '>' +
				'<summary class="zora-pal-custom-sum">' + esc(L('自定义 4 通道', 'Custom 4 Channels')) + '</summary>' +
				paletteLiveBarHtml +
				'<div class="zora-pal-custom-grid">' +
					palCustomDefs.map(function(d) {
						var hexVal = String(customPalVals[d.k] || '#000000');
						if (!zpalette.isHexColor(hexVal)) hexVal = '#000000';
						var hexLow = hexVal.toLowerCase(), hexUp = hexVal.toUpperCase();
						return '<button type="button" class="zora-pal-custom-field' + (d.k === 'direct_down' ? ' is-active' : '') + '" data-pal-custom="' + esc(d.k) + '" data-pal-field="' + esc(d.k) + '" data-pal-swatch="' + esc(d.k) + '" data-pal-value="' + esc(hexLow) + '" style="--zora-pal-swatch:' + esc(hexUp) + ';" title="' + esc(L('选择颜色 ', 'Pick color ') + d.l) + '" aria-label="' + esc(L('选择颜色 ', 'Pick color ') + d.l) + '" aria-haspopup="dialog" aria-expanded="false">' +
							'<span class="zora-pal-swatch-ring" aria-hidden="true"></span>' +
							'<span class="zora-pal-custom-meta"><span class="zora-pal-custom-lbl">' + esc(d.l) + '</span>' +
								'<span class="zora-pal-hex-lbl mono" data-pal-hex="' + esc(d.k) + '">' + esc(hexUp) + '</span>' +
							'</span></button>';
					}).join('') +
				'</div>' +
				'<div class="zora-pal-custom-foot">' +
					'<button type="button" class="btn-ghost is-sm" id="zora-pal-reset">' + esc(L('恢复默认', 'Reset')) + '</button>' +
				'</div>' +
			'</details>' +
			'<div class="zora-pal-iface-sec" id="zora-pal-iface-sec" hidden>' +
				'<div class="zora-field-label">' + esc(L('多 WAN / 多 LAN / VLAN 区分色', 'Multi-WAN / Multi-LAN / VLAN Colors')) + '</div>' +
				'<div class="zora-field-hint">' + esc(L('仅检测到多个 WAN 或 LAN/VLAN 接口时显示；点击色块可自定义各接口的区分颜色。', 'Shown only when multiple WAN or LAN/VLAN interfaces are detected. Click a swatch to customize each interface color.')) + '</div>' +
				'<div class="zora-pal-iface-list" id="zora-pal-iface-list"></div>' +
			'</div>';

		var appBody =
			'<div><div class="zora-field-label">' + esc(L('主题模式', 'Theme Mode')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'light', l: L('浅色', 'Light') }, { v: 'dark', l: L('深色', 'Dark') }, { v: 'auto', l: L('自动', 'Auto') }], 'data-set-pref', curPref) +
			'</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('surface.label')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'flat', l: zi18n.t('surface.flat') }, { v: 'liquid', l: zi18n.t('surface.liquid') }], 'data-set-surface', curSurface) +
			'</div><div class="zora-field-hint">' + esc(zi18n.t('surface.hint')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('wallpaper.label')) + '</div>' +
				'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><div class="seg-control">' +
					segBtns([{ v: 'solid', l: zi18n.t('wallpaper.solid') }, { v: 'bing', l: zi18n.t('wallpaper.bing') }, { v: 'custom', l: zi18n.t('wallpaper.custom') }], 'data-set-wallpaper', curWp) +
				'</div><span id="zora-set-wp-bing-bar"' + (curWp === 'bing' ? '' : ' hidden') + '>' + actBtn(zi18n.t('wallpaper.refresh'), 'btn-ghost is-sm', { id: 'zora-set-wp-refresh' }) + '</span></div>' +
				'<div class="zora-field-hint">' + esc(L('默认使用纯净柔和画布；切换必应每日或自定义图片将作为全局毛玻璃背景（含登录页与管理页）。', 'Defaults to a clean ambient canvas; Bing Daily or Custom applies globally behind Liquid Glass panels.')) + '</div>' +
				'<div class="zora-field-hint" id="zora-set-wp-meta"' + (curWp === 'bing' && wpCaption ? '' : ' hidden') + '>' + esc(wpCaption) + '</div>' +
				'<div class="zora-wp-custom-panel" id="zora-set-wp-custom-panel"' + (curWp === 'custom' ? '' : ' hidden') + '>' +
					'<div class="zora-wp-custom-row"><div class="zora-wp-thumb" id="zora-wp-thumb" hidden></div>' +
						'<input type="file" id="zora-wp-file" accept="image/jpeg,image/png,image/webp" hidden>' +
						actBtn(zi18n.t('wallpaper.upload'), 'btn-tactile is-sm', { id: 'zora-wp-upload-btn' }) +
						actBtn(zi18n.t('wallpaper.clear'), 'btn-ghost is-sm is-danger-txt', { id: 'zora-wp-clear-btn' }) +
						'<span class="zora-muted-note" id="zora-wp-custom-status"></span>' +
					'</div>' +
					'<div class="zora-wp-url-row">' +
						'<input type="text" class="zora-input" id="zora-wp-url-inp" value="' + esc(customWpUrl) + '" placeholder="' + esc(zi18n.t('wallpaper.url_placeholder')) + '" autocomplete="off" spellcheck="false">' +
						actBtn(zi18n.t('wallpaper.url_apply'), 'btn-ghost is-sm', { id: 'zora-wp-url-apply' }) +
					'</div>' +
				'</div></div>' +
			'<div><div class="zora-field-label">' + esc(L('界面语言', 'Language')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'auto', l: L('跟随系统', 'Auto') }, { v: 'zh', l: '中文' }, { v: 'en', l: 'English' }], 'data-set-lang', curLangPref) +
			'</div><div class="zora-field-hint">' + esc(L('即时切换，无需「保存并应用」，后台自动同步至 OpenWrt。', 'Switches instantly with no Save & Apply needed; syncs to OpenWrt in the background.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.poll_interval')) + '</div><div class="seg-control">' +
				segBtns(pollTiers.map(function(sec) { return fmtSecOpt(sec, 2); }), 'data-set-poll', curPoll) +
			'</div><div class="zora-field-hint">' + esc(zi18n.t('studio.poll_hint')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.slow_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([5, 15, 30].map(function(sec) { return fmtSecOpt(sec, 15); }), 'data-set-slow-poll', curSlowPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制网关状态、代理拓扑、终端活动、应用排行、分流与安全概览卡片的轮询周期。', 'Controls Gateway, Topology, Activity, Apps, Auto-Direct & Security overview cards.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.dns_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([0, 1, 3, 10].map(function(sec) { return fmtSecOpt(sec, 3); }), 'data-set-dns-poll', curDnsPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制域名与 DNS 雷达卡片（学习样本与拦截排行）自动刷新间隔，关闭后仅手动刷新。', 'Controls Domains & DNS Radar card (samples & blocked hits) auto-refresh; set Off for manual only.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.history_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([5, 15, 30].map(function(sec) { return fmtSecOpt(sec, 15); }), 'data-set-history-poll', curHistPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制实时流量卡片切换至 1h / 24h / 7d 等历史视图时的静默刷新周期。', 'Controls background refresh cadence when Real-Time chart views 1h / 24h / 7d historical spans.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.site_probe_interval')) + '</div><div class="seg-control">' +
				segBtns([0, 15, 30, 60].map(function(sec) { return fmtSecOpt(sec, 30); }), 'data-set-site-probe', curSiteProbe) +
			'</div><div class="zora-field-hint">' + esc(L('控制延迟卡片内 8 个国内外站点的浏览器定时测速间隔，关闭后仅手动点击测速。', 'Controls periodic browser RTT probes for the 8 sites in the Latency card; set Off for manual only.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.evlog_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([1, 3, 10].map(function(sec) { return fmtSecOpt(sec, 3); }), 'data-set-evlog-poll', curEvlogPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制「日志」页开启自动刷新时的拉取间隔；切后台或暂停时全部自动休眠。', 'Controls polling interval when Auto-Refresh is enabled in Logs; all timers pause in background tabs.')) + '</div></div>';

		var extLink = '<a class="btn-tactile" href="' + window.L.url('admin/system/system') + '" style="display:inline-flex;align-items:center;gap:5px;text-decoration:none;flex-shrink:0;">' +
			esc(L('系统主机名与时区', 'System Hostname & Timezone')) + ' <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>';
		var layoutBody =
			toggleRow(L('编排仪表盘', 'Edit Dashboard'), L('进入编辑模式，拖拽调整卡片位置、宽高与显隐', 'Enter edit mode to reorder, resize, or toggle cards'), actBtn(L('编排布局', 'Edit Layout'), 'btn-tactile', { id: 'zora-set-edit-bento' })) +
			toggleRow(L('默认网格', 'Default Layout'), L('重置所有卡片宽度、高度与显隐状态为默认 12 列排布', 'Reset all card sizes, order, and visibility to 12-column defaults'), actBtn(L('恢复默认', 'Reset Layout'), 'btn-tactile', { id: 'zora-set-reset-bento' })) +
			toggleRow(L('主题回退', 'Theme Fallback'), L('通过 UCI 切换至官方 Bootstrap 主题，不触碰 fw4 / dnsmasq', 'Switch to OpenWrt Bootstrap via UCI without touching fw4 / dnsmasq'), actBtn(L('切换至 Bootstrap', 'Bootstrap Fallback'), 'btn-tactile is-danger-soft', { id: 'zora-set-escape-bootstrap' })) +
			toggleRow(L('系统主机名与时区', 'System Hostname & Timezone'), L('前往 OpenWrt 原生系统页面调整主机名、时区与 NTP 时间同步', 'Open native OpenWrt System page for hostname, timezone, and NTP'), extLink);

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			'<div class="zora-settings-stack">' +
				secCard(L('外观与语言', 'Appearance'), L('界面主题、全局背景壁纸、显示语言与数据轮询频率', 'Theme mode, background wallpaper, display language, and polling interval'), appBody) +
			'</div>' +
			'<div class="zora-settings-stack">' +
				secCard(L('流量语义配色', 'Traffic Colors'), L('自定义 4 通道语义色与多 WAN / 多 LAN / VLAN 接口区分色', 'Customize 4-way semantic colors and multi-WAN / multi-LAN / VLAN interface colors'), paletteBody, { id: 'zora-pal-card' }) +
				secCard(L('布局与回退', 'Layout'), '', layoutBody) +
			'</div>' +
		'</div>';

		var setSegActive = function(btn) {
			var ctrl = btn && btn.closest ? btn.closest('.seg-control') : null;
			if (ctrl) ctrl.querySelectorAll(':scope > .seg-btn').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
		};
		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = btn.getAttribute('data-set-pref');
				setSegActive(btn);
				if (window.ZoraShell && window.ZoraShell.setThemePref) { window.ZoraShell.setThemePref(p); return; }
				var resolved = (p === 'auto') ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p;
				document.documentElement.setAttribute('data-zora-pref', p);
				document.documentElement.setAttribute('data-zora-mode', resolved);
				document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
				try { localStorage.setItem('zora_theme_pref', p); localStorage.setItem('zora_mode', p); } catch (e) {}
			});
		});

		this.bodyEl.querySelectorAll('[data-set-surface]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mode = btn.getAttribute('data-set-surface') === 'liquid' ? 'liquid' : 'flat';
				setSegActive(btn);
				if (typeof zrpc.setSurfaceMode === 'function') zrpc.setSurfaceMode(mode);
				else if (window.ZoraShell && typeof window.ZoraShell.setSurfacePref === 'function') window.ZoraShell.setSurfacePref(mode);
				else {
					try { localStorage.setItem('zora_surface', mode); } catch (e) {}
					document.documentElement.setAttribute('data-zora-surface', mode);
					window.dispatchEvent(new CustomEvent('zora:surface-changed', { detail: { surface: mode } }));
				}
				toast(zi18n.t(mode === 'liquid' ? 'surface.switched_liquid' : 'surface.switched_flat'), 'ok');
			});
		});

		var syncCustomWpPreview = function() {
			var thumb = self.byId('zora-wp-thumb'), stat = self.byId('zora-wp-custom-status');
			var extUrl = (typeof zrpc.getCustomWallpaperUrl === 'function') ? zrpc.getCustomWallpaperUrl() : '';
			var uploadedUrl = (self.wallpaperMeta && self.wallpaperMeta.custom_ready && self.wallpaperMeta.custom_url) ? self.wallpaperMeta.custom_url : '';
			var activeUrl = extUrl || uploadedUrl;
			if (thumb) { thumb.style.backgroundImage = activeUrl ? ("url('" + activeUrl + "')") : ''; thumb.hidden = !activeUrl; }
			if (stat) {
				if (extUrl) stat.textContent = L('使用自定义链接', 'Using custom URL');
				else if (uploadedUrl) {
					var sz = self.wallpaperMeta && self.wallpaperMeta.custom_size ? (' (' + fmtBytes(self.wallpaperMeta.custom_size) + ')') : '';
					stat.textContent = L('已上传本地图片' + sz, 'Uploaded image' + sz);
				} else stat.textContent = L('尚未设置图片，请上传或填写链接', 'No image set yet');
			}
		};
		var applyBingCss = function(url, res, metaEl) {
			document.documentElement.style.setProperty('--zora-bing-url', "url('" + url + "')");
			document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + url + "')");
			if (metaEl) { var cap = self.formatWallpaperMeta(res); metaEl.textContent = cap; metaEl.hidden = !cap; }
		};

		this.bodyEl.querySelectorAll('[data-set-wallpaper]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mode = btn.getAttribute('data-set-wallpaper');
				setSegActive(btn);
				if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode(mode);
				else {
					var m = (mode === 'bing' || mode === 'custom' || mode === 'solid') ? mode : 'solid';
					try { localStorage.setItem('zora_wallpaper', m); } catch (e) {}
					document.documentElement.setAttribute('data-zora-wallpaper', m);
					window.dispatchEvent(new CustomEvent('zora:wallpaper-changed', { detail: { wallpaper: m } }));
				}
				var bingRow = self.byId('zora-set-wp-bing-bar'), metaEl = self.byId('zora-set-wp-meta'), customPanel = self.byId('zora-set-wp-custom-panel');
				if (bingRow) bingRow.hidden = (mode !== 'bing');
				if (metaEl) metaEl.hidden = (mode !== 'bing' || !metaEl.textContent);
				if (customPanel) customPanel.hidden = (mode !== 'custom');
				if (mode === 'custom') syncCustomWpPreview();
				if (mode === 'bing' && (!self.wallpaperMeta || !self.wallpaperMeta.ready) && typeof zrpc.callWallpaperRefresh === 'function') {
					zrpc.callWallpaperRefresh('0').then(function(res) {
						if (res && res.ready && res.url) {
							self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, res);
							applyBingCss(res.url, res, metaEl);
						}
					}).catch(function() {});
				}
			});
		});

		var wpRefreshBtn = this.byId('zora-set-wp-refresh');
		if (wpRefreshBtn) wpRefreshBtn.addEventListener('click', function() {
			if (typeof zrpc.callWallpaperRefresh !== 'function') return;
			wpRefreshBtn.disabled = true; wpRefreshBtn.textContent = zi18n.t('common.loading');
			zrpc.callWallpaperRefresh('1').then(function(res) {
				if (res && res.ready && res.url) {
					self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, res);
					applyBingCss(res.url + (res.url.indexOf('?') !== -1 ? '&' : '?') + 't=' + Date.now(), res, self.byId('zora-set-wp-meta'));
				}
				toast(zi18n.t('wallpaper.updated'), 'ok');
			}).catch(function(err) {
				toast((err && err.message) ? (zi18n.t('wallpaper.failed') + ': ' + err.message) : zi18n.t('wallpaper.failed'), 'danger');
			}).finally(function() { wpRefreshBtn.disabled = false; wpRefreshBtn.textContent = zi18n.t('wallpaper.refresh'); });
		});

		var wpFileInp = this.byId('zora-wp-file'), wpUploadBtn = this.byId('zora-wp-upload-btn');
		var wpClearBtn = this.byId('zora-wp-clear-btn'), wpUrlInp = this.byId('zora-wp-url-inp'), wpUrlApply = this.byId('zora-wp-url-apply');
		var resizeImageToJpegBase64 = function(file) {
			return new Promise(function(resolve, reject) {
				var reader = new FileReader();
				reader.onerror = function() { reject(new Error('read failed')); };
				reader.onload = function() {
					var img = new Image();
					img.onerror = function() { reject(new Error('invalid image')); };
					img.onload = function() {
						var maxDim = 2560, w = img.naturalWidth || img.width || 1920, h = img.naturalHeight || img.height || 1080;
						if (w > maxDim || h > maxDim) { var r = Math.min(maxDim / w, maxDim / h); w = Math.max(1, Math.round(w * r)); h = Math.max(1, Math.round(h * r)); }
						var c = document.createElement('canvas'); c.width = w; c.height = h;
						c.getContext('2d').drawImage(img, 0, 0, w, h);
						var du = c.toDataURL('image/jpeg', 0.86);
						if (du.length > 2200000) du = c.toDataURL('image/jpeg', 0.72);
						var comma = du.indexOf(',');
						resolve(comma >= 0 ? du.slice(comma + 1) : du);
					};
					img.src = reader.result;
				};
				reader.readAsDataURL(file);
			});
		};
		if (wpUploadBtn && wpFileInp) {
			wpUploadBtn.addEventListener('click', function() { wpFileInp.click(); });
			wpFileInp.addEventListener('change', function() {
				var file = wpFileInp.files && wpFileInp.files[0]; wpFileInp.value = '';
				if (!file) return;
				if (!/^image\/(jpeg|png|webp)$/i.test(file.type || '') && !/\.(jpe?g|png|webp)$/i.test(file.name || '')) {
					toast(L('仅支持 JPG / PNG / WebP 图片', 'Only JPG / PNG / WebP images are supported'), 'warn'); return;
				}
				wpUploadBtn.disabled = true; wpUploadBtn.textContent = zi18n.t('wallpaper.uploading');
				resizeImageToJpegBase64(file).then(function(b64) { return zrpc.uploadCustomWallpaper(b64); }).then(function(res) {
					if (res && res.custom_ready && res.custom_url) {
						self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, { custom_ready: true, custom_url: res.custom_url, custom_size: res.custom_size || 0 });
						if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl('');
						if (wpUrlInp) wpUrlInp.value = '';
						document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
						if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode('custom');
						syncCustomWpPreview();
					}
					toast(zi18n.t('wallpaper.uploaded'), 'ok');
				}).catch(function(err) {
					toast((err && err.message) ? (zi18n.t('wallpaper.upload_failed') + ': ' + err.message) : zi18n.t('wallpaper.upload_failed'), 'danger');
				}).finally(function() { wpUploadBtn.disabled = false; wpUploadBtn.textContent = zi18n.t('wallpaper.upload'); });
			});
		}
		if (wpUrlApply && wpUrlInp) wpUrlApply.addEventListener('click', function() {
			var u = (wpUrlInp.value || '').trim();
			if (!u || (typeof zrpc.isSafeWallpaperUrl === 'function' && !zrpc.isSafeWallpaperUrl(u))) { toast(zi18n.t('wallpaper.url_invalid'), 'warn'); return; }
			if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl(u);
			if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode('custom');
			syncCustomWpPreview(); toast(zi18n.t('wallpaper.url_applied'), 'ok');
		});
		if (wpClearBtn) wpClearBtn.addEventListener('click', function() {
			wpClearBtn.disabled = true;
			if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl('');
			if (wpUrlInp) wpUrlInp.value = '';
			(typeof zrpc.callWallpaperUpload === 'function' ? zrpc.callWallpaperUpload('clear', '', 0).catch(function() {}) : Promise.resolve()).then(function() {
				if (self.wallpaperMeta) { self.wallpaperMeta.custom_ready = false; self.wallpaperMeta.custom_url = ''; self.wallpaperMeta.custom_size = 0; }
				document.documentElement.style.removeProperty('--zora-custom-wallpaper-url');
				syncCustomWpPreview(); toast(zi18n.t('wallpaper.cleared'), 'ok');
			}).finally(function() { wpClearBtn.disabled = false; });
		});

		syncCustomWpPreview();
		if (!this._wpFetched && typeof zrpc.callWallpaperGet === 'function') {
			this._wpFetched = true;
			safeCall(zrpc.callWallpaperGet()).then(function(res) {
				if (!res || typeof res !== 'object') return;
				self.wallpaperMeta = res;
				if (res.ready && res.url) {
					document.documentElement.style.setProperty('--zora-bing-url', "url('" + res.url + "')");
					document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + res.url + "')");
				}
				if (res.custom_ready && res.custom_url && !(typeof zrpc.getCustomWallpaperUrl === 'function' && zrpc.getCustomWallpaperUrl()))
					document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
				if (self.section === 'appearance' && self.bodyEl) {
					var metaEl = self.byId('zora-set-wp-meta'), cap = self.formatWallpaperMeta(res);
					if (metaEl) { metaEl.textContent = cap; metaEl.hidden = (!cap || (typeof zrpc.getWallpaperMode === 'function' && zrpc.getWallpaperMode() !== 'bing')); }
					syncCustomWpPreview();
				}
			});
		}

		this.bodyEl.querySelectorAll('[data-set-lang]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pref = btn.getAttribute('data-set-lang');
				var cur = (typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : zi18n.getLang();
				if (pref === cur) return;
				setSegActive(btn);
				if (typeof zrpc.setLang === 'function') zrpc.setLang(pref);
				else { zi18n.setLang(pref); if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ lang: pref }, true); }
				toast(pref === 'auto' ? L('界面语言已设为跟随系统', 'Language set to Auto (System)') : (pref === 'en' ? 'Language switched to English' : '界面语言已切换为中文'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = zrpc.setPollIntervalSec(Number(btn.getAttribute('data-set-poll')));
				setSegActive(btn);
				if (self.opts.onPollChange) self.opts.onPollChange(sec);
				toast(L('已将实时刷新频率设为 ' + sec + ' 秒', 'Poll interval set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-slow-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setSlowPollSec(Number(btn.getAttribute('data-set-slow-poll')));
				setSegActive(btn);
				if (self.opts.onSlowPollChange) self.opts.onSlowPollChange(sec);
				toast(L('已将概览卡片刷新设为 ' + sec + ' 秒', 'Dashboard slow refresh set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-dns-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setDnsPollSec(Number(btn.getAttribute('data-set-dns-poll')));
				setSegActive(btn);
				toast(sec === 0 ? L('已关闭 DNS 雷达自动刷新', 'DNS Radar auto-refresh turned off') : L('已将 DNS 雷达刷新设为 ' + sec + ' 秒', 'DNS Radar refresh set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-history-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setHistoryPollSec(Number(btn.getAttribute('data-set-history-poll')));
				setSegActive(btn);
				toast(L('已将历史流量曲线刷新设为 ' + sec + ' 秒', 'History chart refresh set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-site-probe]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setSiteProbeSec(Number(btn.getAttribute('data-set-site-probe')));
				setSegActive(btn);
				toast(sec === 0 ? L('已关闭 8 站点定时延迟探测', '8-site latency auto-probe turned off') : L('已将 8 站点延迟探测设为 ' + sec + ' 秒', '8-site latency probe set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-evlog-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setEvlogPollSec(Number(btn.getAttribute('data-set-evlog-poll')));
				setSegActive(btn);
				toast(L('已将事件日志自动刷新设为 ' + sec + ' 秒', 'Event log auto-refresh set to ' + sec + 's'), 'ok');
			});
		});
		var editBtn = this.byId('zora-set-edit-bento'), resetBtn = this.byId('zora-set-reset-bento'), escBtn = this.byId('zora-set-escape-bootstrap');
		if (editBtn) editBtn.addEventListener('click', function() { window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit')); });
		if (resetBtn) resetBtn.addEventListener('click', function() {
			if (self.opts.onResetBento) self.opts.onResetBento(); else zrpc.resetBentoLayout();
			toast(L('已恢复默认 12 列网格布局', 'Default 12-column layout restored'), 'ok');
		});
		if (escBtn) escBtn.addEventListener('click', function() {
			escBtn.disabled = true; toast(L('正在通过 UCI 切换至 Bootstrap...', 'Switching theme to Bootstrap via UCI...'));
			uci.load('luci').then(function() { uci.set('luci', 'main', 'mediaurlbase', '/luci-static/bootstrap'); return uci.save(); })
				.then(function() { return uci.apply(); }).then(function() { window.location.reload(); })
				.catch(function(err) { escBtn.disabled = false; toast(L('切换失败: ', 'Switch failed: ') + (err && err.message ? err.message : ''), 'danger'); });
		});

		/* Traffic semantic palette card + conditional multi-WAN / LAN / VLAN colors */
		var palCard = this.bodyEl.querySelector('#zora-pal-card');
		var syncPalActive = function(palId) {
			if (!self.bodyEl) return;
			self.bodyEl.querySelectorAll('[data-set-palette]').forEach(function(btn) {
				var on = btn.getAttribute('data-set-palette') === palId;
				btn.classList.toggle('is-active', on);
				btn.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			var det = self.bodyEl.querySelector('#zora-pal-custom-panel');
			if (det) {
				det.classList.toggle('is-active', palId === 'custom');
				if (palId === 'custom') det.setAttribute('open', '');
			}
		};
		var palCustomState = {};
		zpalette.CUSTOM_KEYS.forEach(function(k) {
			var h0 = String(customPalVals[k] || '#000000');
			palCustomState[k] = zpalette.isHexColor(h0) ? h0.toLowerCase() : '#000000';
		});
		var readPaletteInputs = function() {
			var out = {};
			zpalette.CUSTOM_KEYS.forEach(function(k) {
				var btn = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
				var v = btn ? (btn.getAttribute('data-pal-value') || '') : '';
				out[k] = zpalette.isHexColor(v) ? v : (palCustomState[k] || '#000000');
			});
			return out;
		};
		var syncPaletteVisuals = function(vals) {
			if (!vals) return;
			zpalette.CUSTOM_KEYS.forEach(function(k) {
				var hex = String(vals[k] || '');
				if (!zpalette.isHexColor(hex)) return;
				var up = hex.toUpperCase(), low = hex.toLowerCase();
				palCustomState[k] = low;
				var pill = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
				if (pill) {
					pill.setAttribute('data-pal-value', low);
					if (pill.style) pill.style.setProperty('--zora-pal-swatch', up);
					var innerRing = pill.querySelector ? pill.querySelector('.zora-pal-swatch-ring') : null;
					if (innerRing && innerRing.style) innerRing.style.setProperty('--zora-pal-swatch', up);
				}
				var seg = self.bodyEl.querySelector('[data-pal-live="' + k + '"]');
				if (seg && seg.style) seg.style.background = up;
				var hexLbl = self.bodyEl.querySelector('[data-pal-hex="' + k + '"]');
				if (hexLbl) hexLbl.textContent = up;
			});
		};
		var writePaletteInputs = function(vals) {
			if (!vals) return;
			syncPaletteVisuals(vals);
		};
		var activePalField = 'direct_down';
		var palFields = this.bodyEl.querySelectorAll('[data-pal-field]');
		var setActivePalField = function(k) {
			if (!k) return;
			activePalField = k;
			palFields.forEach(function(f) { f.classList.toggle('is-active', f.getAttribute('data-pal-field') === k); });
		};
		palFields.forEach(function(field) {
			var k = field.getAttribute('data-pal-field');
			field.addEventListener('click', function() { setActivePalField(k); });
			field.addEventListener('focusin', function() { setActivePalField(k); });
		});
		var onPaletteInput = function(persist) {
			var vals = readPaletteInputs();
			var norm = zpalette.normalizeCustomPalette(vals);
			if (!norm) return;
			syncPaletteVisuals(norm);
			if (persist) {
				if (typeof zrpc.setPaletteCustom === 'function') zrpc.setPaletteCustom(norm, false);
				if (typeof zrpc.setPalette === 'function') zrpc.setPalette('custom', false);
			} else if (typeof zrpc.applyPalette === 'function') {
				zrpc.applyPalette('custom', norm, false);
			}
			syncPalActive('custom');
		};
		var closeColorPicker = function() {
			if (self._colorPicker && typeof self._colorPicker.close === 'function') {
				try { self._colorPicker.close(); } catch (e) {}
			}
			self._colorPicker = null;
		};
		var openColorPicker = function(anchor, initialHex, opts) {
			if (!anchor) return;
			closeColorPicker();
			var hex0 = zpalette.isHexColor(initialHex) ? initialHex.toLowerCase() : '#000000';
			var hsv = hexToHsv(hex0);
			var old = document.getElementById('zora-cp-pop'); if (old && old.parentNode) old.parentNode.removeChild(old);
			var pop = document.createElement('div');
			pop.className = 'zora-cp-pop'; pop.id = 'zora-cp-pop';
			pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', L('选择颜色', 'Pick a color'));
			pop.setAttribute('tabindex', '-1');
			var presets = palQuickColors.slice(0, 8);
			pop.innerHTML = '<div class="zora-cp-sv" data-cp-sv role="slider" tabindex="0" aria-label="' + esc(L('饱和度与明度', 'Saturation and brightness')) + '"><div class="zora-cp-sv-thumb" data-cp-thumb></div></div>' +
				'<div class="zora-cp-hue" data-cp-hue role="slider" tabindex="0" aria-label="' + esc(L('色相', 'Hue')) + '"><div class="zora-cp-hue-thumb" data-cp-hue-thumb></div></div>' +
				'<div class="zora-cp-bottom"><span class="zora-cp-preview" data-cp-preview aria-hidden="true"></span>' +
					'<input type="text" class="zora-cp-hex mono" data-cp-hex maxlength="7" value="' + esc(hex0.toUpperCase()) + '" aria-label="' + esc(L('十六进制颜色', 'Hex color')) + '" spellcheck="false" autocomplete="off">' +
					'<button type="button" class="btn-tactile is-primary is-sm zora-cp-done" data-cp-done>' + esc(L('完成', 'Done')) + '</button></div>' +
				'<div class="zora-cp-presets">' + presets.map(function(q) { var lbl = L(q.zh, q.en); return '<button type="button" class="zora-cp-preset" data-cp-preset="' + esc(q.hex) + '" style="background:' + esc(q.hex) + ';" title="' + esc(lbl) + '" aria-label="' + esc(lbl) + '"></button>'; }).join('') + '</div>';
			(document.getElementById('zora-overlays-root') || document.body).appendChild(pop);
			var svEl = pop.querySelector('[data-cp-sv]'), hueEl = pop.querySelector('[data-cp-hue]'), thumbEl = pop.querySelector('[data-cp-thumb]'), hueThumbEl = pop.querySelector('[data-cp-hue-thumb]'), previewEl = pop.querySelector('[data-cp-preview]'), hexInp = pop.querySelector('[data-cp-hex]'), doneBtn = pop.querySelector('[data-cp-done]');
			var pointerCleanup = null, closed = false, currentHex = hex0;
			var paint = function(updateHexInput) {
				var hex = hsvToHex(hsv.h, hsv.s, hsv.v);
				currentHex = hex.toLowerCase();
				if (svEl && svEl.style) svEl.style.setProperty('--zora-cp-hue', 'hsl(' + hsv.h.toFixed(1) + ' 100% 50%)');
				if (thumbEl && thumbEl.style) { thumbEl.style.left = (hsv.s * 100).toFixed(2) + '%'; thumbEl.style.top = ((1 - hsv.v) * 100).toFixed(2) + '%'; }
				if (hueThumbEl && hueThumbEl.style) hueThumbEl.style.left = ((hsv.h / 360) * 100).toFixed(2) + '%';
				if (previewEl && previewEl.style) previewEl.style.background = hex;
				if (pop.style) pop.style.setProperty('--zora-cp-current', hex);
				if (updateHexInput !== false && hexInp && document.activeElement !== hexInp) { hexInp.value = hex.toUpperCase(); if (hexInp.removeAttribute) hexInp.removeAttribute('aria-invalid'); }
				return hex;
			};
			var preview = function() {
				var hex = paint(true);
				if (typeof opts.onPreview === 'function') opts.onPreview(hex);
			};
			var commit = function() {
				var hex = paint(true);
				if (typeof opts.onCommit === 'function') opts.onCommit(hex);
				return hex;
			};
			var finishPointer = function() {
				if (pointerCleanup) { var c = pointerCleanup; pointerCleanup = null; c(); }
			};
			var bindDrag = function(el, onPos) {
				if (!el) return;
				el.addEventListener('pointerdown', function(ev) {
					if (ev.pointerType === 'mouse' && ev.button != null && ev.button !== 0) return;
					if (ev.preventDefault) ev.preventDefault();
					finishPointer();
					var pid = ev.pointerId;
					try { if (el.setPointerCapture) el.setPointerCapture(pid); } catch (e) {}
					onPos(ev); preview();
					var onMove = function(e) { onPos(e); preview(); };
					var onUp = function(e) {
						onPos(e); finishPointer();
						try { if (el.releasePointerCapture) el.releasePointerCapture(pid); } catch (e2) {}
						commit();
					};
					var onCancel = function() { finishPointer(); };
					pointerCleanup = function() {
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
						window.removeEventListener('pointercancel', onCancel);
					};
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
					window.addEventListener('pointercancel', onCancel);
				});
			};
			bindDrag(svEl, function(ev) {
				var r = svEl.getBoundingClientRect ? svEl.getBoundingClientRect() : { left: 0, top: 0, width: 200, height: 140 };
				var w = Math.max(1, Number(r.width) || 200), h = Math.max(1, Number(r.height) || 140);
				hsv.s = clampColorNum((ev.clientX - r.left) / w, 0, 1);
				hsv.v = clampColorNum(1 - ((ev.clientY - r.top) / h), 0, 1);
			});
			bindDrag(hueEl, function(ev) {
				var r = hueEl.getBoundingClientRect ? hueEl.getBoundingClientRect() : { left: 0, width: 200 };
				var w = Math.max(1, Number(r.width) || 200);
				hsv.h = clampColorNum((ev.clientX - r.left) / w, 0, 1) * 360;
			});
			if (hexInp) {
				hexInp.addEventListener('input', function() {
					var raw = String(hexInp.value || '').trim();
					if (!zpalette.isHexColor(raw)) { if (hexInp.setAttribute) hexInp.setAttribute('aria-invalid', 'true'); return; }
					if (hexInp.removeAttribute) hexInp.removeAttribute('aria-invalid');
					hsv = hexToHsv(raw);
					paint(false);
					if (typeof opts.onPreview === 'function') opts.onPreview(raw.toLowerCase());
				});
				hexInp.addEventListener('change', function() {
					var raw = String(hexInp.value || '').trim();
					if (!zpalette.isHexColor(raw)) { if (hexInp.setAttribute) hexInp.setAttribute('aria-invalid', 'true'); return; }
					hsv = hexToHsv(raw);
					commit();
				});
				hexInp.addEventListener('blur', function() {
					var raw = String(hexInp.value || '').trim();
					if (!zpalette.isHexColor(raw)) {
						hexInp.value = currentHex.toUpperCase();
						if (hexInp.removeAttribute) hexInp.removeAttribute('aria-invalid');
						hsv = hexToHsv(currentHex);
						paint(true);
						return;
					}
					if (raw.toLowerCase() !== currentHex.toLowerCase()) { hsv = hexToHsv(raw); commit(); }
					else if (hexInp.value !== raw.toUpperCase()) hexInp.value = raw.toUpperCase();
				});
			}
			pop.querySelectorAll('[data-cp-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var hex = btn.getAttribute('data-cp-preset');
					if (!zpalette.isHexColor(hex)) return;
					hsv = hexToHsv(hex);
					paint(true);
					if (typeof opts.onPreview === 'function') opts.onPreview(hex.toLowerCase());
					commit();
				});
			});
			var close = function() {
				if (closed) return;
				closed = true;
				finishPointer();
				document.removeEventListener('click', onDocClick, true);
				document.removeEventListener('keydown', onKey, true);
				window.removeEventListener('scroll', onScroll, true);
				window.removeEventListener('resize', onScroll);
				window.removeEventListener('zora:overlays-close', close);
				if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'false');
				if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
				if (self._colorPicker && self._colorPicker.close === close) self._colorPicker = null;
			};
			var onDocClick = function(ev) {
				var t = ev.target;
				if (pop.contains(t) || (anchor && anchor.contains && anchor.contains(t))) return;
				close();
			};
			var onKey = function(ev) { if (ev.key === 'Escape') { if (ev.preventDefault) ev.preventDefault(); if (ev.stopPropagation) ev.stopPropagation(); close(); } };
			var onScroll = function() { close(); };
			if (doneBtn) doneBtn.addEventListener('click', function() { commit(); close(); });
			document.addEventListener('click', onDocClick, true);
			document.addEventListener('keydown', onKey, true);
			window.addEventListener('scroll', onScroll, true);
			window.addEventListener('resize', onScroll);
			window.addEventListener('zora:overlays-close', close);
			paint(true);
			var vw = (typeof window !== 'undefined' && window.innerWidth) || 1024;
			var vh = (typeof window !== 'undefined' && window.innerHeight) || 768;
			var rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 0, right: 0, top: 0, bottom: 0, width: 24, height: 24 };
			var pw = pop.offsetWidth || 260, ph = pop.offsetHeight || 280;
			var left = Math.min(Math.max(12, vw - pw - 12), Math.max(12, rect.left + (rect.width || 0) / 2 - pw / 2));
			var below = (rect.bottom || 0) + 8;
			var placeBelow = (below + ph <= vh - 12);
			var top = placeBelow ? below : Math.max(12, (rect.top || 0) - ph - 8);
			if (top + ph > vh - 12) top = Math.max(12, vh - ph - 12);
			if (top < 12) top = 12;
			pop.style.left = Math.round(left) + 'px';
			pop.style.top = Math.round(top) + 'px';
			pop.setAttribute('data-cp-placement', placeBelow ? 'bottom' : 'top');
			if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'true');
			if (pop.offsetWidth !== undefined) void pop.offsetWidth;
			if (pop.classList) pop.classList.add('is-open');
			self._colorPicker = { close: close };
			if (pop.focus) { try { pop.focus({ preventScroll: true }); } catch (e) {} }
		};
		this.bodyEl.querySelectorAll('[data-set-palette]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-set-palette');
				if (typeof zrpc.setPalette === 'function') zrpc.setPalette(id, false);
				syncPalActive(id);
				toast(L('已切换流量语义配色', 'Traffic color palette applied'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-pal-custom]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				var k = btn.getAttribute('data-pal-custom');
				setActivePalField(k);
				var cur = palCustomState[k] || btn.getAttribute('data-pal-value') || '#000000';
				openColorPicker(btn, cur, {
					onPreview: function(hex) {
						palCustomState[k] = hex.toLowerCase();
						var b = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
						if (b) b.setAttribute('data-pal-value', hex.toLowerCase());
						onPaletteInput(false);
					},
					onCommit: function(hex) {
						palCustomState[k] = hex.toLowerCase();
						var b = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
						if (b) b.setAttribute('data-pal-value', hex.toLowerCase());
						onPaletteInput(true);
					}
				});
			});
		});
		var palResetBtn = this.bodyEl.querySelector('#zora-pal-reset');
		if (palResetBtn) palResetBtn.addEventListener('click', function() {
			if (typeof zrpc.setPaletteCustom === 'function') zrpc.setPaletteCustom(null, false);
			if (typeof zrpc.setPalette === 'function') zrpc.setPalette('default', false);
			var defSw = zpalette.presetSwatches('default', isDarkTheme);
			writePaletteInputs({ direct_down: defSw[0], proxy_down: defSw[1], direct_up: defSw[2], proxy_up: defSw[3] });
			syncPalActive('default');
			toast(L('已恢复默认流量配色', 'Default traffic colors restored'), 'ok');
		});
		var paintIfaceColors = function(groups) {
			if (self.section !== 'appearance' || !self.bodyEl) return;
			var sec = self.bodyEl.querySelector('#zora-pal-iface-sec');
			var list = self.bodyEl.querySelector('#zora-pal-iface-list');
			if (!sec || !list) return;
			if (!ENABLE_IFACE_COLOR_UI) { sec.hidden = true; list.innerHTML = ''; return; }
			var show = zpalette.shouldShowIfaceColors(groups && groups.wans, groups && groups.lans);
			sec.hidden = !show;
			if (!show) { list.innerHTML = ''; return; }
			var all = (groups && groups.all) || [];
			var overrides = (typeof zrpc.getIfaceColors === 'function') ? zrpc.getIfaceColors() : {};
			list.innerHTML = all.map(function(name) {
				var color = zpalette.ifaceColor(name, all, overrides);
				var role = (groups.wans || []).indexOf(name) !== -1 ? 'WAN' : ((groups.vlans || []).indexOf(name) !== -1 ? 'VLAN' : 'LAN');
				return '<div class="zora-pal-iface-row">' +
					'<span class="zora-pal-iface-name mono">' + esc(name) + '</span>' +
					'<span class="zora-pal-iface-role">' + esc(role) + '</span>' +
					'<button type="button" class="zora-pal-swatch-ring zora-pal-iface-swatch-ring" data-iface-color="' + esc(name) + '" data-iface-value="' + esc(color.toLowerCase()) + '" style="--zora-pal-swatch:' + esc(color.toUpperCase()) + ';" title="' + esc(L('接口区分色 ', 'Interface color ') + name) + '" aria-label="' + esc(L('接口区分色 ', 'Interface color ') + name) + '" aria-haspopup="dialog" aria-expanded="false"></button>' +
				'</div>';
			}).join('');
			list.querySelectorAll('[data-iface-color]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev && ev.stopPropagation) ev.stopPropagation();
					var name = btn.getAttribute('data-iface-color');
					var cur = btn.getAttribute('data-iface-value') || '#2563EB';
					openColorPicker(btn, cur, {
						onPreview: function(hex) {
							btn.setAttribute('data-iface-value', hex.toLowerCase());
							if (btn.style) btn.style.setProperty('--zora-pal-swatch', hex.toUpperCase());
						},
						onCommit: function(hex) {
							btn.setAttribute('data-iface-value', hex.toLowerCase());
							if (btn.style) btn.style.setProperty('--zora-pal-swatch', hex.toUpperCase());
							var map = {};
							list.querySelectorAll('[data-iface-color]').forEach(function(x) {
								map[x.getAttribute('data-iface-color')] = x.getAttribute('data-iface-value') || '#000000';
							});
							if (typeof zrpc.setIfaceColors === 'function') zrpc.setIfaceColors(map, false);
						}
					});
				});
			});
		};
		if (palCard) {
			if (!ENABLE_IFACE_COLOR_UI) {
				paintIfaceColors(null);
			} else if (typeof zrpc.callSysHealth === 'function') {
				safeCall(zrpc.callSysHealth()).then(function(health) {
					if (self.section !== 'appearance' || !self.bodyEl) return;
					paintIfaceColors(zpalette.classifyInterfaces(health || {}));
				}).catch(function() {});
			} else {
				paintIfaceColors(zpalette.classifyInterfaces({}));
			}
		}
		this._consumePendingAnchor();
	},

	/* ======================================================================
	   SECTION 2: GUARD (AUTO-BAN, TRUSTED PROXIES, IP BLACKLIST, DOMAINS, SCHED)
	   ====================================================================== */
	renderGuard: function(silent) {
		var self = this;
		this.guardIpCat = this.guardIpCat || '';
		this.guardDomQuery = this.guardDomQuery || '';
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callAutoGet()), safeCall(zrpc.callProxyList()), safeCall(zrpc.callIpList('500', this.guardIpCat)),
			safeCall(zrpc.callDomainList(this.guardDomQuery || '')), safeCall(zrpc.callSchedList()), safeCall(zrpc.callList('0')),
			safeCall(zrpc.callKnownList()), safeCall(zrpc.callAdguardStatus ? zrpc.callAdguardStatus() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'guard') return;
			self.guardData = {
				auto: res[0] || {}, proxies: (res[1] && res[1].proxies) || [], ipsRes: res[2] || {},
				domainsRes: res[3] || {}, scheds: (res[4] && res[4].rules) || [], devices: (res[5] && res[5].devices) || [],
				knownRes: res[6] || {}, adguard: res[7] || {}
			};
			self.cache.devices = self.guardData.devices;
			self.paintPreservingScroll(silent, function() { self.paintGuard(); });
		});
	},

	paintGuard: function() {
		var self = this, g = this.guardData || {}, a = g.auto || {}, proxies = g.proxies || [];
		var ips = (g.ipsRes && g.ipsRes.ips) || [], ipTotal = (g.ipsRes && g.ipsRes.count) || ips.length;
		var domRes = g.domainsRes || {}, domains = domRes.items || domRes.domains || [], domAllow = domRes.allow || [];
		var scheds = g.scheds || [], devs = g.devices || [], knownRes = g.knownRes || {};
		var blockedDevs = devs.filter(function(d) { return !!d.blocked; }).sort(function(x, y) { return String(x.host || x.mac || '').localeCompare(String(y.host || y.mac || '')); });
		var pendingMap = {}, pendingDevs = [];
		asArr(knownRes.pending).concat(devs.filter(function(d) { return d && d.is_new; })).forEach(function(p) {
			if (!p || !p.mac) return;
			var k = String(p.mac).toLowerCase();
			if (!pendingMap[k]) { pendingMap[k] = true; pendingDevs.push(p); }
		});
		var ipCats = [{ k: '', l: L('全部', 'All') }, { k: 'manual', l: L('手动', 'Manual') }, { k: 'auto', l: L('自动', 'Auto') }, { k: 'feed', l: L('订阅', 'Feed') }];
		var dayZh = ['日', '一', '二', '三', '四', '五', '六'], dayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

		/* Card 1: Login Guard + Trusted Proxies */
		var loginBody =
			'<div class="zora-chip-toggles">' +
				checkPill('zora-g-ssh-pw', a.ssh_password !== false, L('SSH 密码错误', 'SSH Bad Password')) +
				checkPill('zora-g-ssh-usr', a.ssh_user !== false, L('SSH 无效用户', 'SSH Invalid User')) +
				checkPill('zora-g-web', a.web_auth !== false, L('LuCI 登录失败', 'LuCI Auth Failure')) +
			'</div>' +
			'<div class="zora-form-grid-3">' +
				numField(L('失败阈值 (次)', 'Threshold'), 'zora-g-thr', a.threshold || 5, 1, 100) +
				numField(L('时间窗口 (秒)', 'Window (s)'), 'zora-g-win', a.window || 600, 60, 86400) +
				numField(L('封禁时长 (秒, 0=不限)', 'Ban TTL (s, 0=Unlimited)'), 'zora-g-ttl', a.ttl === 0 ? 0 : (a.ttl || 86400), 0, 2592000) +
			'</div>' +
			'<div class="zora-btn-row">' +
				actBtn(L('保存策略', 'Save Policy'), 'btn-tactile is-primary', { id: 'zora-g-auto-save' }) +
				actBtn(L('立即扫描', 'Scan Logs'), 'btn-tactile', { id: 'zora-g-scan' }) +
			'</div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('信任反向代理 (永不封禁，并透传真实 IP)', 'Trusted Reverse Proxies (never banned, real IP forwarded)')) + '</div>' +
				'<div class="zora-chip-list" id="zora-g-proxies">' + (proxies.length ? proxies.map(function(p) {
					return '<span class="zora-chip mono">' + esc(p.ip) + '<button type="button" class="zora-chip-x" data-del-proxy="' + esc(p.ip) + '" title="' + esc(L('移除', 'Remove')) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
				}).join('') : '<span class="zora-muted-note">' + esc(L('尚未配置信任代理', 'No trusted proxies configured')) + '</span>') + '</div>' +
				'<div class="zora-inline-form" style="margin-top:8px;">' +
					'<input type="text" class="zora-input mono" id="zora-g-proxy-ip" placeholder="' + esc(L('反代 IP，如 192.168.1.5', 'Proxy IP, e.g. 192.168.1.5')) + '">' +
					actBtn('+ ' + L('添加代理', 'Add Proxy'), 'btn-tactile', { id: 'zora-g-proxy-add' }) +
				'</div></div>';

		/* Card 3: AdGuard-style DNS Protection */
		var ag = g.adguard || {}, topo = ag.topology || {}, featOff = (ag.feature_enabled === false);
		var featOffTip = L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first');
		var featOffAttr = featOff ? (' disabled title="' + esc(featOffTip) + '"') : '';
		var topoBadge = featOff ? dom.badge(L('模块已停用', 'Module off'))
			: (topo.hijacked ? dom.badge(L('检测到外部 DNS 劫持', 'External DNS Hijack'), 'is-danger', { title: topo.note || '' })
			: (topo.mode === 'honk_behind_dnsmasq' ? dom.badge(L('dnsmasq 前置 → Honk', 'dnsmasq → Honk'), 'is-ok', { title: topo.note || '' }) : ''));
		var ruleModeLbl = topo.rule_mode === 'suffix' ? L('泛子域拦截', 'Subdomain block') : L('精确匹配', 'Exact only');
		var activeCount = Number(ag.count != null ? ag.count : (domRes.count != null ? domRes.count : domains.length)) || 0;
		var maxDom = Number(ag.max_domains || domRes.max_domains || 0);
		var quotaText = maxDom > 0 ? (fmtNum(activeCount) + ' / ' + fmtNum(maxDom)) : fmtNum(activeCount);
		var quotaBadge = maxDom > 0 ? dom.badge(quotaText, 'mono tabular', { title: L('规则容量配额（随设备内存自适应）', 'Adaptive domain rule quota') }) : '';
		var isPaused = !!ag.paused;
		var pauseDesc = featOff ? L('模块已在「系统 → 功能模块」中停用（当前规则未生效，' + fmtNum(activeCount) + ' 条保留）', 'Module disabled in System → Modules (' + fmtNum(activeCount) + ' stored, inactive)')
			: (isPaused ? L('临时暂停至 ' + fmtTime(ag.paused_until) + ' · 到期自动恢复', 'Paused until ' + fmtTime(ag.paused_until))
			: (domRes.enabled !== false
				? L(ruleModeLbl + ' · 已生效 ' + quotaText + ' 条（手动 ' + fmtNum(ag.manual_count || 0) + ' / 订阅 ' + fmtNum(ag.feed_count || 0) + '）', ruleModeLbl + ' · ' + quotaText + ' active (' + fmtNum(ag.manual_count || 0) + ' manual / ' + fmtNum(ag.feed_count || 0) + ' feeds)')
				: L('已关闭 (' + quotaText + ' 条保留)', 'Disabled (' + quotaText + ' stored)')));
		var snoozeBtns = [{ s: 300, l: L('5 分钟', '5m') }, { s: 900, l: L('15 分钟', '15m') }, { s: 1800, l: L('30 分钟', '30m') }, { s: 7200, l: L('2 小时', '2h') }].map(function(p) {
			return '<button type="button" class="micro-pill is-xs" data-dom-pause="' + p.s + '"' + featOffAttr + '>' + esc(p.l) + '</button>';
		}).join('') + (isPaused ? '<button type="button" class="micro-pill is-xs is-live" data-dom-pause="0"' + featOffAttr + '>' + esc(L('立即恢复', 'Resume')) + '</button>' : '');
		var warnNotes =
			(topo.hijacked ? '<div class="zora-muted-note" style="color:var(--danger);">' + esc(L('检测到 OpenClash 已接管 :53 端口，DNS 拦截规则可能被绕过。请在 OpenClash 中关闭 DNS 劫持或改为 dnsmasq 转发。', 'OpenClash is hijacking :53. Disable redirect or forward via dnsmasq for DNS blocking to take effect.')) + '</div>' : '') +
			(topo.serversfile_conflict ? '<div class="zora-muted-note" style="color:var(--warn);">' + esc(L('检测到其他 servers-file 配置（' + topo.serversfile_conflict + '），未覆盖；当前仅精确 hosts 生效。', 'Existing servers-file detected (' + topo.serversfile_conflict + '); exact hosts mode only.')) + '</div>' : '') +
			((Number(ag.skipped_parent) || 0) > 0 ? '<div class="zora-muted-note" style="color:var(--warn);">' + esc(L('未检测到上游 DNS，已跳过 ' + ag.skipped_parent + ' 条包含放行子域的父级泛规则以避免误封。', 'No upstream DNS detected; skipped ' + ag.skipped_parent + ' parent suffix rule(s) containing allowlisted subdomains.')) + '</div>' : '');
		var dnsBody = warnNotes +
			'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="zora-muted-note" style="margin-right:2px;">' + esc(L('临时暂停：', 'Snooze:')) + '</span>' + snoozeBtns +
				actBtn(L('管理规则订阅 →', 'Filter Feeds →'), 'btn-ghost is-xs', { id: 'zora-g-goto-feeds' }) + '</div>' +
			'<div class="zora-inline-form"><input type="text" class="zora-input mono" id="zora-g-dom-val" placeholder="' + esc(L('输入域名 (如 ads.example.com)', 'Domain to block (e.g. ads.example.com)')) + '"' + featOffAttr + '>' +
				'<button type="button" class="btn-tactile is-primary" id="zora-g-dom-add"' + featOffAttr + '>+ ' + esc(L('添加域名', 'Add Domain')) + '</button></div>' +
			'<input type="text" class="zora-input" id="zora-g-dom-filter" value="' + esc(self.guardDomQuery || '') + '" placeholder="' + esc(L('搜索已屏蔽域名…', 'Search blocked domains...')) + '">' +
			'<div class="zora-muted-note" id="zora-g-dom-hint" style="margin:-2px 0 6px;">' + esc(self.formatDomainCountHint(domRes, domains, self.guardDomQuery || '')) + '</div>' +
			'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-list">' + self.renderDomainChipsHtml(domains, self.guardDomQuery || '', featOff) + '</div>' +
			'<div class="zora-divider"></div><div><div class="zora-field-label">' + esc(zi18n.t('dom.allowlist_title')) + ' (' + (domRes.allow_count != null ? domRes.allow_count : domAllow.length) + ')</div>' +
				'<p class="zora-muted-note" style="margin:2px 0 8px;">' + esc(zi18n.t('dom.allowlist_hint')) + '</p>' +
				'<div class="zora-inline-form"><input type="text" class="zora-input mono" id="zora-g-dom-allow-val" placeholder="' + esc(zi18n.t('dom.allow_placeholder')) + '"' + featOffAttr + '>' +
					'<button type="button" class="btn-tactile" id="zora-g-dom-allow-add"' + featOffAttr + '>+ ' + esc(zi18n.t('dom.allow_add')) + '</button></div>' +
				'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-allow-list" style="margin-top:8px;">' + self.renderDomainAllowChipsHtml(domAllow, featOff) + '</div></div>';

		/* Card 5: Client Access */
		var renderDevRow = function(d, btnHtml, badgeHtml) {
			var name = zrpc.stripEmoji(d.host) || d.vendor || d.ip || d.mac;
			return '<div class="zora-compact-row"><div class="zora-compact-main"><strong>' + esc(name) + '</strong>' +
				'<span class="mono zora-muted-note">' + esc(d.mac) + (d.ip ? (' · ' + esc(d.ip)) : '') + '</span>' + (badgeHtml || '') + '</div>' + btnHtml + '</div>';
		};
		var accessBody =
			'<div><div class="zora-field-label">' + esc(L('已封禁终端', 'Blocked Clients')) + ' (' + blockedDevs.length + ')</div><div class="zora-scroll-table">' +
				(blockedDevs.length ? blockedDevs.map(function(d) {
					return renderDevRow(d, actBtn(L('解封', 'Unblock'), 'btn-tactile', { 'data-unblock-mac': d.mac }), d.block_source ? dom.badge(d.block_source, 'is-danger') : '');
				}).join('') : emptyBox(L('当前无被封禁终端', 'No blocked clients'))) + '</div></div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('待准入新设备', 'Pending Devices')) + ' (' + pendingDevs.length + ')</div><div class="zora-scroll-table">' +
				(pendingDevs.length ? pendingDevs.map(function(p) {
					return renderDevRow(p, actBtn(L('准入信任', 'Trust'), 'btn-tactile is-primary', { 'data-known-add': p.mac }));
				}).join('') : emptyBox(L('当前无待审新设备', 'No pending devices'))) + '</div></div>';

		/* Card 2: IP Blocklist */
		var ttlOpts = [[0, L('永久', 'Permanent')], [60, L('1 小时', '1 hour')], [360, L('6 小时', '6 hours')], [1440, L('24 小时', '24 hours')], [10080, L('7 天', '7 days')], [43200, L('30 天', '30 days')]].map(function(o, idx) {
			return '<option value="' + o[0] + '"' + (idx === 0 ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
		}).join('');
		var ipBody =
			'<div class="zora-inline-form">' +
				'<input type="text" class="zora-input mono" id="zora-g-ip-val" placeholder="' + esc(L('IP 或 CIDR (如 1.2.3.0/24)', 'IP or CIDR (e.g. 1.2.3.0/24)')) + '">' +
				'<input type="text" class="zora-input" id="zora-g-ip-note" placeholder="' + esc(L('备注 (可选)', 'Note (optional)')) + '">' +
				'<select class="zora-select" id="zora-g-ip-ttl" style="flex:0 0 auto;width:auto;min-width:104px;" title="' + esc(L('封禁时长', 'Block duration')) + '" aria-label="' + esc(L('封禁时长', 'Block duration')) + '">' + ttlOpts + '</select>' +
				actBtn(L('封禁 IP', 'Block IP'), 'btn-tactile is-primary', { id: 'zora-g-ip-add' }) +
			'</div>' +
			'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><div class="zora-day-pills" id="zora-g-ip-cats" style="flex-shrink:0;">' +
				ipCats.map(function(c) {
					var on = (self.guardIpCat || '') === c.k;
					return '<button type="button" class="micro-pill' + (on ? ' is-on' : '') + '" data-ip-cat="' + c.k + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(c.l) + '</button>';
				}).join('') +
			'</div><input type="text" class="zora-input" id="zora-g-ip-filter" style="flex:1 1 160px;min-width:140px;" placeholder="' + esc(L('过滤 IP / 备注 / 来源…', 'Filter IP, note, or source...')) + '"></div>' +
			'<div class="zora-scroll-table" id="zora-g-ip-list">' + self.renderIpRowsHtml(ips, '') + '</div>';

		/* Card 4: Reusable Block Schedules (Weekly / Monthly / One-time) */
		var schedBody =
			'<div class="zora-sch-form">' +
				'<input type="text" class="zora-input" id="zora-g-sch-name" placeholder="' + esc(L('策略名称，如：工作日夜间', 'Profile name, e.g. Weeknight')) + '">' +
				'<div class="seg-control zora-sch-mode-seg" id="zora-g-sch-mode" role="group" aria-label="' + esc(L('定时模式', 'Schedule mode')) + '">' +
					'<button type="button" class="seg-btn is-active" data-sch-mode="weekly" aria-pressed="true">' + esc(L('每周循环', 'Weekly')) + '</button>' +
					'<button type="button" class="seg-btn" data-sch-mode="monthly" aria-pressed="false">' + esc(L('每月固定日', 'Monthly')) + '</button>' +
					'<button type="button" class="seg-btn" data-sch-mode="once" aria-pressed="false">' + esc(L('指定时间段', 'One-time')) + '</button>' +
				'</div>' +
				'<div class="zora-sch-panel" data-sch-panel="weekly">' +
					'<div class="zora-field-label">' + esc(L('生效星期', 'Active days')) + '</div>' +
					'<div class="zora-day-seg" id="zora-g-sch-days" role="group" aria-label="' + esc(L('生效星期', 'Active days')) + '">' + [1, 2, 3, 4, 5, 6, 0].map(function(d) {
						return '<button type="button" class="zora-day-btn is-on" data-day="' + d + '" aria-pressed="true">' + esc(L('周' + dayZh[d], dayEn[d])) + '</button>';
					}).join('') + '</div>' +
				'</div>' +
				'<div class="zora-sch-panel" data-sch-panel="monthly" hidden>' +
					'<div class="zora-field-label">' + esc(L('每月生效日期', 'Days of month')) + '</div>' +
					'<div class="zora-sch-month-presets" id="zora-g-sch-month-presets">' +
						[{ k: '1', zh: '月初 1', en: 'Start 1' }, { k: '15', zh: '月中 15', en: 'Mid 15' }, { k: '28-31', zh: '月末 28–31', en: 'End 28–31' }].map(function(pr) {
							return '<button type="button" class="micro-pill zora-sch-month-preset" data-sch-month-preset="' + pr.k + '" aria-pressed="false">' + esc(L(pr.zh, pr.en)) + '</button>';
						}).join('') +
					'</div>' +
					'<div class="zora-sch-month-grid" id="zora-g-sch-month-days" role="group" aria-label="' + esc(L('每月生效日期', 'Days of month')) + '">' +
						(function() { var out = []; for (var d = 1; d <= 31; d++) out.push('<button type="button" class="zora-day-btn zora-sch-mday-btn" data-mday="' + d + '" aria-pressed="false">' + d + '</button>'); return out.join(''); })() +
					'</div>' +
				'</div>' +
				'<div class="zora-sch-time" id="zora-g-sch-time-wrap">' +
					zui.buildTimeTrackHtml({ start: '23:00', stop: '07:00', startId: 'zora-g-sch-start', stopId: 'zora-g-sch-stop' }) +
				'</div>' +
				'<div class="zora-sch-panel" data-sch-panel="once" hidden>' +
					'<div class="zora-sch-dt-wrap">' +
						'<label class="zora-sch-dt-field"><span>' + esc(L('开始时间', 'Start')) + '</span><input type="datetime-local" class="zora-dt-input zora-sch-dt" id="zora-g-sch-start-at" name="start_at" step="60"></label>' +
						'<label class="zora-sch-dt-field"><span>' + esc(L('结束时间', 'End')) + '</span><input type="datetime-local" class="zora-dt-input zora-sch-dt" id="zora-g-sch-end-at" name="end_at" step="60"></label>' +
					'</div>' +
				'</div>' +
				'<div class="zora-sch-footer">' +
					'<div class="zora-sch-actions">' +
						'<button type="button" class="btn-ghost" id="zora-g-sch-cancel" hidden>' + esc(L('取消', 'Cancel')) + '</button>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-g-sch-add">' + esc(L('+ 添加策略', '+ Add Schedule')) + '</button>' +
					'</div>' +
				'</div>' +
			'</div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('已创建策略', 'Saved Profiles')) + ' (' + scheds.length + ')</div><div class="zora-list-stack" style="margin-top:8px;">' +
				(scheds.length ? scheds.map(function(r) {
					var summaryTxt = (zwidgets && typeof zwidgets.formatSchedSummary === 'function') ? zwidgets.formatSchedSummary(r, zi18n.isEn()) : (r.start_at ? (r.start_at + ' → ' + r.end_at) : ((r.start || '') + '–' + (r.stop || '')));
					var titleTxt = zrpc.stripEmoji(r.name) || summaryTxt;
					var bg = asArr(r.bound_groups).filter(Boolean);
					var boundH = bg.length ? dom.badge(L('已绑定: ', 'Bound: ') + bg.join(', ')) : '<span class="zora-muted-note">' + esc(L('未绑定分组', 'Unbound')) + '</span>';
					var stateBadge = r.expired === true
						? (' ' + dom.badge(L('已结束', 'Expired'), 'zora-sched-expired'))
						: (r.active ? (' ' + dom.badge(L('生效中', 'Active'), 'is-danger')) : '');
					return toggleRow(
						esc(titleTxt) + (r.mac ? ' ' + dom.badge(r.mac, 'mono') : '') + stateBadge,
						'<span class="mono zora-sch-summary">' + esc(summaryTxt) + '</span> ' + boundH,
						'<div class="zora-btn-row">' +
							actBtn(L('编辑', 'Edit'), 'btn-ghost', { 'data-edit-sch': r.id }) +
							actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-sch': r.id }) + '</div>',
						{ rawTitle: true, rawDesc: true, rowAttrs: 'data-sch-row="' + esc(r.id) + '"' }
					);
				}).join('') : '<div class="zora-muted-note">' + esc(L('暂无定时断网策略', 'No block schedules yet')) + '</div>') + '</div></div>';

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			'<div class="zora-settings-stack">' +
				secCard(L('登录防护', 'Login Guard'), L('实时检测 SSH 与 LuCI 登录失败，自动写入 inet zora_block', 'Detect SSH and LuCI login failures and auto-ban into inet zora_block'), loginBody, { right: switchBtn('zora-g-auto-sw', !!a.enabled) }) +
				secCard(L('DNS 广告防护', 'DNS Protection'), pauseDesc, dnsBody, { badges: topoBadge + quotaBadge, descId: 'zora-g-dom-desc', right: switchBtn('zora-g-dom-sw', domRes.enabled !== false && !featOff, featOff ? { disabled: true, title: featOffTip } : null) }) +
				secCard(L('终端准入', 'Client Access'), L('管理已封禁终端与待审新设备 · 已信任 ' + (knownRes.trusted || 0) + ' 台', 'Manage blocked clients and pending devices · ' + (knownRes.trusted || 0) + ' trusted'), accessBody, { right: actBtn(L('全部解封', 'Unblock All') + ' (' + blockedDevs.length + ')', 'btn-ghost is-danger-txt', { id: 'zora-g-unblock-all', disabled: !blockedDevs.length }) }) +
			'</div><div class="zora-settings-stack">' +
				secCard(L('IP 封禁', 'IP Blocklist'), L('共 ' + ipTotal + ' 条内核封禁记录（当前显示 ' + ips.length + ' 条）', ipTotal + ' kernel entries total (' + ips.length + ' shown)'), ipBody, { id: 'zora-guard-ip-card', descId: 'zora-g-ip-desc', right: actBtn(L('清空列表', 'Flush All'), 'btn-ghost is-danger-txt', { id: 'zora-g-ip-flush' }) }) +
				secCard(L('定时断网策略', 'Block Schedules'), L('创建可复用的定时断网时间段，在仪表盘「宵禁」卡片中为各分组按需多选绑定', 'Create reusable cutoff time windows, then multi-select them per group in Dashboard → Curfew'), schedBody) +
			'</div></div>';

		this.bindGuardEvents(ips, domains, scheds);
		this._consumePendingAnchor();
	},

	formatDomainCountHint: function(domRes, domains, query) {
		var q = String(query || '').trim().toLowerCase();
		var res = domRes || {};
		var filtered = (domains || []).filter(function(d) { return !q || String(d.domain || '').toLowerCase().indexOf(q) !== -1; });
		var shown = Math.min(filtered.length, 180);
		var matched = (res.matched != null) ? (Number(res.matched) || 0) : filtered.length;
		var total = (res.total != null) ? (Number(res.total) || 0) : ((res.count != null) ? (Number(res.count) || 0) : matched);
		if (!total && !matched) return '';
		if (q) {
			if (matched > shown) return L('匹配 ' + fmtNum(matched) + ' 条，仅显示前 ' + fmtNum(shown) + ' 条（可输入更精确关键词）', 'Matched ' + fmtNum(matched) + ', showing first ' + fmtNum(shown) + ' (narrow search to see more)');
			return L('匹配 ' + fmtNum(matched) + ' / 共 ' + fmtNum(total) + ' 条', fmtNum(matched) + ' matched / ' + fmtNum(total) + ' total');
		}
		if (matched > shown || res.truncated) return L('仅显示前 ' + fmtNum(shown) + ' / 共 ' + fmtNum(total) + ' 条（按字母排序，输入关键词可检索全部）', 'Showing first ' + fmtNum(shown) + ' of ' + fmtNum(total) + ' (sorted alphabetically; search to filter all)');
		return L('共 ' + fmtNum(total) + ' 条', fmtNum(total) + ' total');
	},

	renderDomainChipsHtml: function(domains, query, disabled) {
		var q = String(query || '').trim().toLowerCase();
		var filtered = (domains || []).filter(function(d) { return !q || String(d.domain || '').toLowerCase().indexOf(q) !== -1; });
		if (!filtered.length) return '<span class="zora-muted-note">' + esc(q ? L('暂无匹配的屏蔽域名', 'No matching blocked domains') : L('暂无屏蔽域名', 'No blocked domains')) + '</span>';
		var disAttr = disabled ? (' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"') : '';
		return filtered.slice(0, 180).map(function(d) {
			return '<span class="zora-chip mono">' + esc(d.domain) + '<button type="button" class="zora-chip-x" data-del-dom="' + esc(d.domain) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
		}).join('');
	},

	renderDomainAllowChipsHtml: function(allowList, disabled) {
		var list = asArr(allowList);
		if (!list.length) return '<span class="zora-muted-note">' + esc(zi18n.t('dom.allow_empty')) + '</span>';
		var disAttr = disabled ? (' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"') : '';
		return list.map(function(item) {
			var name = (item && (item.name || item.domain)) || '', note = (item && item.note) ? String(item.note) : '';
			return '<span class="zora-chip is-allow mono"' + (note ? (' title="' + esc(note) + '"') : '') + '>' + esc(name) +
				'<button type="button" class="zora-chip-x" data-del-dom-allow="' + esc(name) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
		}).join('');
	},

	renderIpRowsHtml: function(ips, query) {
		var q = String(query || '').trim().toLowerCase();
		var list = (ips || []).filter(function(it) {
			return !q || (it.ip || '').toLowerCase().indexOf(q) !== -1 || (it.note || '').toLowerCase().indexOf(q) !== -1 ||
				(it.source || '').toLowerCase().indexOf(q) !== -1 || (it.feed_name || '').toLowerCase().indexOf(q) !== -1;
		});
		if (!list.length) return emptyBox(L('暂无匹配的封禁 IP', 'No matching blocked IPs'));
		var nowSec = Math.floor(Date.now() / 1000);
		return list.map(function(r) {
			var srcTxt = zrpc.stripEmoji(r.feed_name || r.source || 'manual') || 'manual', geoHtml = formatGeoHtml(r.geo, r.cc || r.country_code);
			var noteTxt = String(zrpc.stripEmoji(r.note) || '').trim();
			if (noteTxt && (String(r.source || '').toLowerCase() === 'auto' || srcTxt.toLowerCase() === 'auto')) noteTxt = noteTxt.replace(/^auto\s*:\s*/i, '').trim();
			var expTs = Number(r.expires || 0);
			var expBadge = (expTs > nowSec) ? dom.badge(fmtRemaining(expTs, nowSec), 'mono tabular', { title: L('到期时间: ', 'Expires: ') + fmtTime(expTs) }) : '';
			return '<div class="zora-compact-row"><div class="zora-compact-main" style="flex-direction:column;align-items:flex-start;gap:3px;">' +
				'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;max-width:100%;"><span class="mono" style="font-weight:600;">' + esc(r.ip) + '</span>' +
				dom.badge(srcTxt) + expBadge + (geoHtml ? '<span class="zora-muted-note">' + geoHtml + '</span>' : '') + '</div>' +
				(noteTxt ? '<div class="zora-muted-note" style="font-size:11.5px;line-height:1.35;">' + esc(noteTxt) + '</div>' : '') +
				'</div><div class="zora-compact-actions">' + (r.drop_packets ? '<span class="mono zora-muted-note">' + r.drop_packets + ' pkts</span>' : '') +
				actBtn(L('解封', 'Unblock'), 'btn-ghost is-danger-txt', { 'data-del-ip': r.ip }) + '</div></div>';
		}).join('');
	},

	bindGuardEvents: function(ips, domains, scheds) {
		var self = this, curIps = ips || [], curDomains = domains || [], curScheds = scheds || (this.guardData && this.guardData.scheds) || [];
		zui.bindTimeTrack(this.bodyEl);
		bindSwitch(gEl('zora-g-auto-sw'), function(next) { return zrpc.callAutoSet(next ? '1' : '0'); }, function(next) {
			if (self.guardData && self.guardData.auto) self.guardData.auto.enabled = next;
			toast(next ? L('已开启登录防爆破自动封禁', 'Login auto-ban enabled') : L('已关闭自动封禁', 'Login auto-ban disabled'), 'ok');
		}, L('操作失败', 'Operation failed'));

		onClick('zora-g-auto-save', function(btn) {
			runBtn(btn, function() {
				return zrpc.callAutoSet(gEl('zora-g-auto-sw').getAttribute('aria-checked') === 'true' ? '1' : '0', gVal('zora-g-thr'), gVal('zora-g-win'), gVal('zora-g-ttl'),
					gEl('zora-g-ssh-pw').checked ? '1' : '0', gEl('zora-g-ssh-usr').checked ? '1' : '0', gEl('zora-g-web').checked ? '1' : '0');
			}, function() { btn.classList.remove('is-dirty'); self.updateDirtyBar(); toast(L('登录防护配置已保存', 'Login guard policy saved'), 'ok'); self.renderGuard(true); }, L('保存失败', 'Save failed'), true);
		});
		onClick('zora-g-scan', function(btn) {
			runBtn(btn, function() { return zrpc.callScan(); }, function(res) {
				var banned = (res && res.banned) || [];
				toast(banned.length ? L('新封禁 ' + banned.length + ' 个地址: ' + banned.join(', '), 'Banned ' + banned.length + ' IP(s): ' + banned.join(', ')) : L('日志扫描完成，未发现新攻击源', 'Log scan complete, no new attackers found'), 'ok');
				self.renderGuard(true);
			}, L('扫描失败', 'Scan failed'), true);
		});
		onClick('zora-g-proxy-add', function(btn) {
			var ip = gTrim('zora-g-proxy-ip'); if (!ip) return;
			runBtn(btn, function() { return zrpc.callProxyAdd(ip); }, function() { toast(L('已添加信任代理 ' + ip, 'Added trusted proxy ' + ip), 'ok'); self.renderGuard(true); }, L('添加失败', 'Add failed'), true);
		});
		this.bodyEl.querySelectorAll('[data-del-proxy]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var ip = btn.getAttribute('data-del-proxy');
				zrpc.callProxyDel(ip).then(function() { toast(L('已移除代理 ' + ip, 'Removed proxy ' + ip), 'ok'); self.renderGuard(true); })
					.catch(function(e) { toast(e.message || L('移除失败', 'Remove failed'), 'danger'); });
			});
		});

		onClick('zora-g-ip-add', function(btn) {
			var ip = gTrim('zora-g-ip-val'), note = gTrim('zora-g-ip-note'), ttl = gVal('zora-g-ip-ttl') || '0';
			if (!ip) return;
			runBtn(btn, function() { return zrpc.callIpAdd(ip, note, 'manual', '', '', ttl); }, function() { toast(L('已封禁 ' + ip, 'Blocked ' + ip), 'ok'); self.renderGuard(true); }, L('封禁失败', 'Block failed'), true);
		});
		onClick('zora-g-ip-flush', function(btn) {
			zConfirm(L('确认清空全部已封禁 IP？', 'Flush all blocked IPs?'), { title: L('清空封禁列表', 'Flush Blocklist'), confirmText: L('确认清空', 'Flush All'), danger: true }).then(function(ok) {
				if (!ok) return;
				runBtn(btn, function() { return zrpc.callIpFlush('yes'); }, function() { toast(L('已清空 IP 封禁列表', 'IP blocklist flushed'), 'warn'); self.renderGuard(true); }, L('清空失败', 'Flush failed'), true);
			});
		});

		var ipFilter = gEl('zora-g-ip-filter'), ipListBox = gEl('zora-g-ip-list'), ipDesc = gEl('zora-g-ip-desc');
		var bindIpDel = function() {
			if (!ipListBox) return;
			ipListBox.querySelectorAll('[data-del-ip]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var ip = btn.getAttribute('data-del-ip');
					runBtn(btn, function() { return zrpc.callIpDel(ip); }, function() { toast(L('已解封 ' + ip, 'Unblocked ' + ip), 'ok'); self.renderGuard(true); }, L('解封失败', 'Unblock failed'), true);
				});
			});
		};
		bindIpDel();
		if (ipFilter && ipListBox) ipFilter.addEventListener('input', function() { ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter.value); bindIpDel(); });
		this.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var cat = btn.getAttribute('data-ip-cat') || ''; self.guardIpCat = cat;
				var reqSeq = ++self._ipCatSeq;
				self.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(b) { var on = b === btn; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
				if (ipListBox) ipListBox.innerHTML = emptyBox(L('加载中…', 'Loading...'));
				safeCall(zrpc.callIpList('500', cat)).then(function(res) {
					if (self.section !== 'guard' || reqSeq !== self._ipCatSeq) return;
					curIps = (res && res.ips) || [];
					var tot = (res && res.count) || curIps.length;
					if (ipDesc) ipDesc.textContent = L('共 ' + tot + ' 条内核封禁记录（当前显示 ' + curIps.length + ' 条）', tot + ' kernel entries total (' + curIps.length + ' shown)');
					if (ipListBox) { ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter ? ipFilter.value : ''); bindIpDel(); }
				});
			});
		});

		bindSwitch(gEl('zora-g-dom-sw'), function(next) { return zrpc.callDomainToggle(next ? '1' : '0'); }, function(next) {
			if (self.guardData && self.guardData.domainsRes) self.guardData.domainsRes.enabled = next;
			var domDesc = gEl('zora-g-dom-desc');
			if (domDesc) {
				var dRes = (self.guardData && self.guardData.domainsRes) || {}, dCnt = dRes.count != null ? dRes.count : curDomains.length;
				domDesc.textContent = next ? L('Dnsmasq 拦截 · 已生效 ' + dCnt + ' 个域名', 'Dnsmasq · ' + dCnt + ' domains active') : L('Dnsmasq 拦截 · 已暂停 (' + dCnt + ' 个域名)', 'Dnsmasq · Paused (' + dCnt + ' domains)');
			}
			toast(next ? L('已开启域名拦截', 'Domain blocking enabled') : L('已暂停域名拦截', 'Domain blocking paused'), 'ok');
		}, L('切换失败', 'Toggle failed'));

		this.bodyEl.querySelectorAll('[data-dom-pause]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				if (btn.disabled || typeof zrpc.callDomainPause !== 'function') return;
				var secs = btn.getAttribute('data-dom-pause') || '0';
				runBtn(btn, function() { return zrpc.callDomainPause(secs); }, function() {
					toast(Number(secs) > 0 ? L('DNS 拦截已临时暂停，到期将自动恢复', 'DNS blocking snoozed; will auto-resume') : L('DNS 拦截已恢复', 'DNS blocking resumed'), 'ok');
					self.renderGuard(true);
				}, L('操作失败', 'Action failed'), true);
			});
		});
		onClick('zora-g-goto-feeds', function() { self.switchSection('feeds'); });
		onClick('zora-g-dom-add', function(btn) {
			if (btn.disabled) return;
			var d = gTrim('zora-g-dom-val'); if (!d) return;
			runBtn(btn, function() { return zrpc.callDomainAdd(d); }, function() { toast(L('已添加拦截域名 ' + d, 'Blocked domain ' + d), 'ok'); self.renderGuard(true); }, L('添加失败', 'Add failed'), true);
		});

		var domListBox = gEl('zora-g-dom-list'), domFilter = gEl('zora-g-dom-filter');
		if (domListBox) domListBox.addEventListener('click', function(ev) {
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom]') : null;
			if (!btn || btn.disabled) return;
			var d = btn.getAttribute('data-del-dom');
			runBtn(btn, function() { return zrpc.callDomainDel(d); }, function() { toast(L('已移除域名 ' + d, 'Removed domain ' + d), 'ok'); self.renderGuard(true); }, L('删除失败', 'Delete failed'), true);
		});
		if (domFilter && domListBox) domFilter.addEventListener('input', function() {
			var q = domFilter.value || ''; self.guardDomQuery = q;
			if (self._guardDomTimer) clearTimeout(self._guardDomTimer);
			var reqSeq = (self._guardDomSeq || 0) + 1; self._guardDomSeq = reqSeq;
			self._guardDomTimer = setTimeout(function() {
				self._guardDomTimer = null;
				safeCall(zrpc.callDomainList(q.trim())).then(function(res) {
					if (self.section !== 'guard' || self._guardDomSeq !== reqSeq) return;
					curDomains = (res && (res.items || res.domains)) || [];
					if (self.guardData) self.guardData.domainsRes = res || {};
					var isFeatOff = !!(self.guardData && self.guardData.adguard && self.guardData.adguard.feature_enabled === false);
					var box = gEl('zora-g-dom-list'), hint = gEl('zora-g-dom-hint');
					if (box) box.innerHTML = self.renderDomainChipsHtml(curDomains, q, isFeatOff);
					if (hint) hint.textContent = self.formatDomainCountHint(res || {}, curDomains, q);
				});
			}, 250);
		});

		var domAllowVal = gEl('zora-g-dom-allow-val'), domAllowAdd = gEl('zora-g-dom-allow-add');
		var submitDomAllow = function() {
			if (!domAllowAdd || domAllowAdd.disabled || (domAllowVal && domAllowVal.disabled)) return;
			var d = (domAllowVal && domAllowVal.value || '').trim(); if (!d) return;
			domAllowAdd.disabled = true;
			zrpc.callDomainAllow(d, '').then(function() { toast(zi18n.t('dom.toast_allowed', { domain: d }), 'ok'); self.renderGuard(true); })
				.catch(function(e) { domAllowAdd.disabled = false; toast(zi18n.t('dom.toast_allow_failed', { msg: (e && e.message) || '' }), 'danger'); });
		};
		if (domAllowAdd) domAllowAdd.addEventListener('click', submitDomAllow);
		if (domAllowVal) domAllowVal.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); submitDomAllow(); } });
		var domAllowListBox = gEl('zora-g-dom-allow-list');
		if (domAllowListBox) domAllowListBox.addEventListener('click', function(ev) {
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom-allow]') : null;
			if (!btn || btn.disabled) return;
			var d = btn.getAttribute('data-del-dom-allow'); btn.disabled = true;
			zrpc.callDomainAllowDel(d).then(function() { toast(zi18n.t('dom.toast_allow_removed', { domain: d }), 'ok'); self.renderGuard(true); })
				.catch(function(e) { btn.disabled = false; toast(zi18n.t('dom.toast_allow_del_failed', { msg: (e && e.message) || '' }), 'danger'); });
		});

		var editingSchedId = null, schedMap = {}, schedMode = 'weekly';
		curScheds.forEach(function(r) { if (r && r.id != null) schedMap[String(r.id)] = r; });
		var schAdd = gEl('zora-g-sch-add'), schCancel = gEl('zora-g-sch-cancel'), schName = gEl('zora-g-sch-name');
		var schStart = gEl('zora-g-sch-start'), schStop = gEl('zora-g-sch-stop');
		var schStartAt = gEl('zora-g-sch-start-at'), schEndAt = gEl('zora-g-sch-end-at');
		var readMonthDays = function() {
			var out = [];
			self.bodyEl.querySelectorAll('#zora-g-sch-month-days [data-mday].is-on').forEach(function(b) { out.push(Number(b.getAttribute('data-mday'))); });
			return out.filter(function(n) { return isFinite(n) && n >= 1 && n <= 31; }).sort(function(a, b) { return a - b; });
		};
		var syncMonthPresetState = function() {
			var md = readMonthDays().join(',');
			self.bodyEl.querySelectorAll('[data-sch-month-preset]').forEach(function(b) {
				var k = b.getAttribute('data-sch-month-preset') || '';
				var target = k === '28-31' ? '28,29,30,31' : String(Number(k));
				var on = md === target;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
		};
		var writeMonthDays = function(raw) {
			var set = {};
			var src = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[^0-9]+/);
			src.forEach(function(v) { var n = Number(v); if (isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 31) set[n] = true; });
			self.bodyEl.querySelectorAll('#zora-g-sch-month-days [data-mday]').forEach(function(b) {
				var on = !!set[Number(b.getAttribute('data-mday'))];
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			syncMonthPresetState();
		};
		var writeDays = function(raw) {
			var set = {};
			var src = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[^0-9]+/);
			src.forEach(function(v) { var n = Number(v); if (isFinite(n) && Math.floor(n) === n && n >= 0 && n <= 6) set[n] = true; });
			self.bodyEl.querySelectorAll('#zora-g-sch-days [data-day]').forEach(function(b) {
				var on = !!set[Number(b.getAttribute('data-day'))];
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
		};
		var pad2n = function(n) { return (n < 10 ? '0' : '') + n; };
		var dateToDtInput = function(d) { return d.getFullYear() + '-' + pad2n(d.getMonth() + 1) + '-' + pad2n(d.getDate()) + 'T' + pad2n(d.getHours()) + ':' + pad2n(d.getMinutes()); };
		var tsToDtInput = function(ts) { var n = Number(ts); if (!n) return ''; return dateToDtInput(new Date(n * 1000)); };
		var setDefaultOnceRange = function() {
			var nowMs = Date.now();
			if (schStartAt && !schStartAt.value) schStartAt.value = dateToDtInput(new Date(nowMs + 10 * 60 * 1000));
			if (schEndAt && !schEndAt.value) schEndAt.value = dateToDtInput(new Date(nowMs + 2 * 60 * 60 * 1000));
		};
		var syncTimeTrackValues = function() {
			if (schStart) { schStart.dispatchEvent(new Event('blur')); schStart.dispatchEvent(new Event('change', { bubbles: true })); }
			if (schStop) { schStop.dispatchEvent(new Event('blur')); schStop.dispatchEvent(new Event('change', { bubbles: true })); }
		};
		var applySchedMode = function(mode) {
			schedMode = (mode === 'monthly' || mode === 'once') ? mode : 'weekly';
			self.bodyEl.querySelectorAll('#zora-g-sch-mode [data-sch-mode]').forEach(function(b) {
				var on = b.getAttribute('data-sch-mode') === schedMode;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			self.bodyEl.querySelectorAll('[data-sch-panel]').forEach(function(p) {
				p.hidden = p.getAttribute('data-sch-panel') !== schedMode;
			});
			var timeWrap = gEl('zora-g-sch-time-wrap');
			if (timeWrap) timeWrap.hidden = (schedMode === 'once');
			if (schedMode === 'monthly' && !readMonthDays().length) writeMonthDays([1]);
			if (schedMode === 'once') setDefaultOnceRange();
		};
		this.bodyEl.querySelectorAll('#zora-g-sch-mode [data-sch-mode]').forEach(function(btn) {
			btn.addEventListener('click', function() { applySchedMode(btn.getAttribute('data-sch-mode')); });
		});
		this.bodyEl.querySelectorAll('#zora-g-sch-days [data-day]').forEach(function(btn) {
			btn.addEventListener('click', function() { var next = !btn.classList.contains('is-on'); btn.classList.toggle('is-on', next); btn.setAttribute('aria-pressed', next ? 'true' : 'false'); });
		});
		this.bodyEl.querySelectorAll('#zora-g-sch-month-days [data-mday]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
				syncMonthPresetState();
			});
		});
		this.bodyEl.querySelectorAll('[data-sch-month-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var raw = btn.getAttribute('data-sch-month-preset') || '';
				var days = raw === '28-31' ? [28, 29, 30, 31] : [Number(raw)].filter(function(n) { return isFinite(n) && n >= 1 && n <= 31; });
				writeMonthDays(days);
			});
		});
		var setSchedEditMode = function(rule) {
			if (rule) {
				editingSchedId = String(rule.id);
				var mode = (rule.mode === 'monthly' || rule.mode === 'once') ? rule.mode : 'weekly';
				if (schName) schName.value = zrpc.stripEmoji(rule.name) || rule.name || '';
				if (schStart) schStart.value = rule.start || '23:00';
				if (schStop) schStop.value = rule.stop || '07:00';
				syncTimeTrackValues();
				writeDays(rule.days);
				writeMonthDays(rule.month_days);
				if (schStartAt) schStartAt.value = rule.start_at ? String(rule.start_at).trim().replace(' ', 'T').slice(0, 16) : tsToDtInput(rule.start_ts);
				if (schEndAt) schEndAt.value = rule.end_at ? String(rule.end_at).trim().replace(' ', 'T').slice(0, 16) : tsToDtInput(rule.end_ts);
				applySchedMode(mode);
				if (schAdd) schAdd.textContent = L('保存修改', 'Save Changes');
				if (schCancel) schCancel.hidden = false;
				self.bodyEl.querySelectorAll('[data-sch-row]').forEach(function(row) {
					row.classList.toggle('is-editing', row.getAttribute('data-sch-row') === editingSchedId);
				});
				if (schName) {
					try { schName.focus({ preventScroll: true }); } catch (e) { try { schName.focus(); } catch (e2) {} }
				}
			} else {
				editingSchedId = null;
				if (schName) schName.value = '';
				if (schStart) schStart.value = '23:00';
				if (schStop) schStop.value = '07:00';
				syncTimeTrackValues();
				writeDays([0, 1, 2, 3, 4, 5, 6]);
				writeMonthDays([]);
				if (schStartAt) schStartAt.value = '';
				if (schEndAt) schEndAt.value = '';
				applySchedMode('weekly');
				if (schAdd) schAdd.textContent = L('+ 添加策略', '+ Add Schedule');
				if (schCancel) schCancel.hidden = true;
				self.bodyEl.querySelectorAll('[data-sch-row]').forEach(function(row) {
					row.classList.remove('is-editing');
				});
			}
		};
		var submitSched = function() {
			if (!schAdd) return;
			var name = (schName && schName.value || '').trim(), mode = schedMode || 'weekly';
			var st = '', sp = '', daysStr = '', monthStr = '', startAt = '', endAt = '';
			if (mode === 'once') {
				startAt = (schStartAt && schStartAt.value || '').trim();
				endAt = (schEndAt && schEndAt.value || '').trim();
				if (!startAt || !endAt) { toast(L('请填写开始和结束时间', 'Enter both start and end times'), 'warn'); return; }
				if (endAt <= startAt) { toast(L('结束时间必须晚于开始时间', 'End time must be after start time'), 'warn'); return; }
			} else {
				st = gVal('zora-g-sch-start'); sp = gVal('zora-g-sch-stop');
				if (!st || !sp || st === sp) { toast(L('请设置不同的起止时间', 'Start and end time must differ'), 'warn'); return; }
				if (mode === 'monthly') {
					var md = readMonthDays();
					if (!md.length) { toast(L('请至少选择一个每月日期', 'Select at least one day of month'), 'warn'); return; }
					monthStr = md.join(',');
				} else {
					var days = [];
					self.bodyEl.querySelectorAll('#zora-g-sch-days [data-day].is-on').forEach(function(b) { days.push(b.getAttribute('data-day')); });
					if (!days.length) { toast(L('请至少选择一天', 'Select at least one day'), 'warn'); return; }
					daysStr = days.join(',');
				}
			}
			var editId = editingSchedId;
			if (editId) {
				runBtn(schAdd, function() { return zrpc.callSchedSet(editId, daysStr, st, sp, name, mode, monthStr, startAt, endAt); }, function() {
					editingSchedId = null;
					toast(L('策略已更新', 'Schedule updated'), 'ok');
					self.renderGuard(true);
				}, L('更新失败', 'Update failed'), true);
			} else {
				runBtn(schAdd, function() { return zrpc.callSchedAdd('', daysStr, st, sp, name, mode, monthStr, startAt, endAt); }, function() {
					toast(L('策略已添加', 'Schedule added'), 'ok');
					self.renderGuard(true);
				}, L('添加失败', 'Add failed'), true);
			}
		};
		if (schAdd) schAdd.addEventListener('click', submitSched);
		if (schCancel) schCancel.addEventListener('click', function() { setSchedEditMode(null); });
		if (schName) schName.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') { ev.preventDefault(); submitSched(); }
			else if (ev.key === 'Escape' && editingSchedId) { ev.preventDefault(); setSchedEditMode(null); }
		});
		this.bodyEl.querySelectorAll('[data-edit-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var rule = schedMap[String(btn.getAttribute('data-edit-sch'))];
				if (rule) setSchedEditMode(rule);
			});
		});
		this.bodyEl.querySelectorAll('[data-del-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-sch');
				runBtn(btn, function() { return zrpc.callSchedDel(id); }, function() {
					if (editingSchedId && String(editingSchedId) === String(id)) editingSchedId = null;
					toast(L('策略已删除', 'Schedule deleted'), 'ok');
					self.renderGuard(true);
				}, L('删除失败', 'Delete failed'), true);
			});
		});
		onClick('zora-g-unblock-all', function(btn) {
			zConfirm(L('确认解封全部已封禁终端？', 'Unblock all blocked clients?'), { title: L('解封全部终端', 'Unblock All Clients'), confirmText: L('确认解封', 'Unblock All'), danger: true }).then(function(ok) {
				if (!ok) return;
				runBtn(btn, function() { return zrpc.callUnblockAll('yes'); }, function() { toast(L('已解封全部终端', 'All clients unblocked'), 'ok'); self.renderGuard(true); }, L('全部解封失败', 'Unblock all failed'), true);
			});
		});
		this.bodyEl.querySelectorAll('[data-unblock-mac]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-unblock-mac');
				runBtn(btn, function() { return zrpc.callUnblock(mac); }, function() { toast(L('已解封终端 ' + mac, 'Unblocked client ' + mac), 'ok'); self.renderGuard(true); }, L('解封失败', 'Unblock failed'), true);
			});
		});
		this.bodyEl.querySelectorAll('[data-known-add]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-known-add');
				runBtn(btn, function() { return zrpc.callKnownAdd(mac); }, function() { toast(L('已准入信任设备 ' + mac, 'Trusted device ' + mac), 'ok'); self.renderGuard(true); }, L('准入失败', 'Trust failed'), true);
			});
		});
	},

	/* ======================================================================
	   SECTION 3: BLOCKLIST FEEDS
	   ====================================================================== */
	renderFeeds: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callFeedList()),
			safeCall(zrpc.callFeedPresets ? zrpc.callFeedPresets() : Promise.resolve({})),
			safeCall(zrpc.callGeoipStatus ? zrpc.callGeoipStatus() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'feeds') return;
			self.feedsList = (res[0] && res[0].feeds) || [];
			self.feedPresets = (res[1] && res[1].presets) || [];
			self.geoipData = res[2] || {};
			self.paintPreservingScroll(silent, function() { self.paintFeeds(); });
		});
	},

	paintFeeds: function() {
		var self = this, feeds = this.feedsList || [], presets = this.feedPresets || [], existingByUrl = {};
		feeds.forEach(function(f) { if (f.url) existingByUrl[String(f.url)] = f; });
		var adPresets = presets.filter(function(p) { return p && p.group !== 'appid'; });
		var appidPresets = presets.filter(function(p) { return p && p.group === 'appid'; });
		var intervals = getFeedIntervals(), initKind = 'ip', initGuide = FEED_GUIDE[initKind];
		var initFileTip = L('支持格式：', 'Supported: ') + initGuide.suffixes;

		var adPresetsOpts = { noStack: true };
		if (!appidPresets.length) adPresetsOpts.style = 'grid-column:1 / -1;';
		var adPresetsHtml = adPresets.length ? secCard(
			L('广告拦截预设', 'AdBlock Presets'),
			L('一键添加主流 DNS 广告拦截订阅（自动启用 ||domain^ 与 @@ 放行解析）', 'One-click mainstream DNS filter lists (supports ||domain^ & @@ allow rules)'),
			'<div class="zora-list-stack">' + adPresets.map(function(p) {
				var inst = existingByUrl[p.url];
				return '<div class="zora-compact-row"><div class="zora-compact-main"><strong>' + esc(p.name) + '</strong><span class="zora-muted-note">' + esc(L(p.desc_zh || '', p.desc_en || '')) + '</span></div>' +
					'<div class="zora-compact-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + (inst
						? (dom.badge(L('已订阅', 'Added'), 'is-ok') + actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-del-preset-feed': inst.id }))
						: actBtn('+ ' + L('一键添加', 'Add'), 'micro-pill is-live', { 'data-add-preset': p.id })) + '</div></div>';
			}).join('') + '</div>', adPresetsOpts
		) : '';

		var appidPresetsOpts = { noStack: true };
		if (!adPresets.length) appidPresetsOpts.style = 'grid-column:1 / -1;';
		var appidPresetsHtml = appidPresets.length ? secCard(
			L('应用识别扩展库（按需下载 / 随时可删）', 'AppID Extension Packs (Download / Remove)'),
			L('按需下载外部应用域名扩展库（v2fly / GeoSite），导入后增强应用识别覆盖面；随时可一键删除并清理条目', 'Download external AppID domain packs (v2fly / GeoSite) on demand and remove anytime with full cleanup'),
			'<div class="zora-list-stack">' + appidPresets.map(function(p) {
				var inst = existingByUrl[p.url];
				var metaTag = p.size_hint ? dom.badge(p.size_hint, 'tabular') : (p.kind ? dom.badge(p.kind === 'urlpack' ? L('扩展包', 'Pack') : (p.kind === 'geosite' ? 'GeoSite' : p.kind), 'is-accent') : '');
				return '<div class="zora-compact-row"><div class="zora-compact-main"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><strong>' + esc(p.name) + '</strong>' + metaTag + '</div><span class="zora-muted-note">' + esc(L(p.desc_zh || '', p.desc_en || '')) + '</span></div>' +
					'<div class="zora-compact-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + (inst
						? (dom.badge(L('已安装', 'Installed'), 'is-ok') + actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-del-preset-feed': inst.id }))
						: actBtn('+ ' + L('下载启用', 'Download & Enable'), 'micro-pill is-live', { 'data-add-preset': p.id })) + '</div></div>';
			}).join('') + '</div>', appidPresetsOpts
		) : '';

		var addBody =
			'<div class="zora-feed-form-grid">' +
				fieldRow(L('订阅名称', 'Name'), '<input type="text" class="zora-input" id="zora-fd-name" placeholder="' + esc(L('例如：Spamhaus DROP', 'e.g. Spamhaus DROP')) + '">') +
				fieldRow(L('规则类型', 'Type'), '<select class="zora-select" id="zora-fd-kind"><option value="ip">' + esc(L('IP 列表 (nftables)', 'IP List (nftables)')) + '</option><option value="domain">' + esc(L('DNS 广告拦截 (AdBlock / Hosts)', 'DNS AdBlock (AdBlock / Hosts)')) + '</option><option value="app">' + esc(L('应用特征列表', 'App Signatures')) + '</option><option value="geosite">' + esc(L('Geosite 域名包', 'Geosite Pack')) + '</option><option value="urlpack">' + esc(L('应用扩展包 (URL Pack)', 'App Extension Pack (URL Pack)')) + '</option></select>') +
				'<div class="zora-feed-url-row">' +
					fieldRow(L('订阅 URL', 'Feed URL'), '<input type="text" class="zora-input mono" id="zora-fd-url" placeholder="' + esc(initGuide.placeholder) + '">', 'zora-feed-url-col') +
					'<div class="zora-field zora-feed-act-col">' + actBtn('+ ' + L('添加订阅', 'Add Feed'), 'btn-tactile is-primary', { id: 'zora-fd-add' }) + '</div>' +
				'</div>' +
			'</div>' +
			'<div class="zora-feed-dest-hint">' + esc(L('IP 黑名单 → 防火墙拦截 · DNS 广告拦截 → dnsmasq 前置屏蔽 · Geosite / 扩展包 → 应用识别特征库', 'IP Blacklist → Firewall Drop · DNS AdBlock → dnsmasq Pre-Block · Geosite / URL Pack → AppID Signature Library')) + '</div>' +
			'<div class="zora-divider" style="margin:12px 0;"></div>' +
			'<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
				'<label class="btn-tactile zora-file-label" id="zora-fd-file-label" title="' + esc(initFileTip) + '">' + UPLOAD_SVG + '<span>' + esc(L('选择本地文件…', 'Choose local file...')) + '</span><input type="file" id="zora-fd-file" title="' + esc(initFileTip) + '" hidden></label>' +
				'<span class="zora-file-chip mono" id="zora-fd-file-chip">' + esc(getFeedEmptyChipText(initKind)) + '</span>' +
				actBtn(L('上传并导入', 'Upload & Import'), 'btn-tactile', { id: 'zora-fd-upload', disabled: true, style: 'flex-shrink:0;' }) +
			'</div><div class="zora-fd-guide" id="zora-fd-guide">' + renderFeedGuideHtml(initKind) + '</div>';

		var listBody = '<div class="zora-list-stack">' + (feeds.length ? feeds.map(function(f) {
			var kindLbl = f.kind === 'domain' ? L('DNS 广告拦截 (AdBlock / Hosts)', 'DNS AdBlock (AdBlock / Hosts)') : (f.kind === 'app' ? L('应用特征', 'AppID') : (f.kind === 'geosite' ? 'Geosite' : (f.kind === 'urlpack' ? L('应用扩展库', 'App Pack') : 'IP')));
			var feedCount = Number(f.imported || f.count || 0), countUnit = (f.kind === 'geosite' || f.kind === 'app' || f.kind === 'urlpack') ? L('个应用', 'apps') : L('条', 'items'), curIv = Number(f.interval) || 0;
			return '<div class="zora-feed-row"><div class="zora-feed-meta"><div class="zora-feed-title-line">' +
				'<strong>' + esc(zrpc.stripEmoji(f.name) || ('Feed #' + f.id)) + '</strong>' +
				dom.badge(kindLbl, 'is-accent') + dom.badge(feedCount + ' ' + countUnit, 'tabular') +
				((Number(f.skipped) || 0) > 0 ? dom.badge(L('跳过', 'Skipped') + ' ' + f.skipped, 'tabular', { title: L('已跳过不支持的修饰符或元素隐藏规则', 'Skipped unsupported modifiers/cosmetic rules') }) : '') +
				(f.last_error ? dom.badge(L('拉取失败', 'Fetch error'), 'is-danger', { title: f.last_error }) : '') +
				(f.truncated ? dom.badge(L('已截断', 'Truncated') + ' ' + (f.imported || 0) + '/' + (f.total || 0), 'is-warn') : '') +
				'</div><div class="zora-feed-sub mono" title="' + esc(f.url || '') + '">' + esc(f.url || '') + ' · ' + esc(L('上次刷新', 'Last refresh')) + ': ' + (f.last ? fmtTime(f.last) : esc(L('从未', 'Never'))) + '</div>' +
				(f.last_error ? '<div class="zora-feed-error" role="alert">' + esc(String(f.last_error)) + '</div>' : '') + '</div>' +
				'<div class="zora-feed-controls"><select class="zora-select" data-feed-iv="' + esc(f.id) + '">' +
					intervals.map(function(o) { return '<option value="' + o.v + '" ' + (curIv === o.v ? 'selected' : '') + '>' + esc(o.l) + '</option>'; }).join('') +
				'</select>' + actBtn(L('立即刷新', 'Refresh'), 'btn-tactile', { 'data-feed-refresh': f.id }) + actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-feed-del': f.id }) + '</div></div>';
		}).join('') : emptyBox(L('暂无黑名单订阅源', 'No blocklist feeds configured'))) + '</div>';

		var geoipCardHtml = '<article class="bento-card zora-set-card" id="zora-feeds-geoip-card">' +
			this.buildGeoipCardInner(this.geoipData || {}) +
		'</article>';

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' + adPresetsHtml + appidPresetsHtml + geoipCardHtml +
			secCard(L('添加订阅', 'Add Feed'), L('支持 IP/CIDR、DNS 广告拦截、应用特征、Geosite 与应用扩展包；支持本地上传', 'Supports IP/CIDR, DNS AdBlock, AppID signatures, Geosite, or URL packs; local upload supported'), addBody, { noStack: true }) +
			secCard(L('订阅列表', 'Feeds'), L('定时刷新仅增量更新集合，不重载 fw4 防火墙', 'Scheduled updates reconcile sets in-place without reloading fw4'), listBody, { badges: dom.badge(String(feeds.length), 'tabular'), noStack: true, style: 'grid-column:1 / -1;' }) +
		'</div>';
		this.bindGeoipHandlers();

		var kindSel = gEl('zora-fd-kind'), urlInp = gEl('zora-fd-url'), guideEl = gEl('zora-fd-guide');
		var fileLbl = gEl('zora-fd-file-label'), fileInp = gEl('zora-fd-file'), fileChip = gEl('zora-fd-file-chip'), uploadBtn = gEl('zora-fd-upload');
		if (kindSel) kindSel.addEventListener('change', function() {
			var kind = kindSel.value || 'ip', g = FEED_GUIDE[kind] || FEED_GUIDE.ip, tip = L('支持格式：', 'Supported: ') + g.suffixes;
			if (urlInp) urlInp.placeholder = g.placeholder;
			if (fileInp) fileInp.title = tip;
			if (fileLbl) fileLbl.title = tip;
			if (fileChip && !(fileInp && fileInp.files && fileInp.files[0])) fileChip.textContent = getFeedEmptyChipText(kind);
			if (guideEl) guideEl.innerHTML = renderFeedGuideHtml(kind);
		});
		if (fileInp && fileChip && uploadBtn) {
			var resetUpload = function() {
				fileInp.value = ''; fileChip.textContent = getFeedEmptyChipText(kindSel ? kindSel.value : 'ip');
				fileChip.classList.remove('has-file'); uploadBtn.disabled = true; uploadBtn.textContent = L('上传并导入', 'Upload & Import');
			};
			fileInp.addEventListener('change', function() {
				var f = fileInp.files && fileInp.files[0];
				if (f) { fileChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')'; fileChip.classList.add('has-file'); uploadBtn.disabled = false; }
				else resetUpload();
			});
			uploadBtn.addEventListener('click', function() {
				var f = fileInp.files && fileInp.files[0]; if (!f) return;
				var kind = (kindSel && kindSel.value) || 'ip', name = gTrim('zora-fd-name') || f.name;
				var ext = (f.name.match(/\.[A-Za-z0-9]{1,8}$/) || ['.txt'])[0];
				var stem = f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+/, '').slice(0, 44) || ('feed_' + Date.now());
				uploadBtn.disabled = true; uploadBtn.textContent = L('上传中…', 'Uploading...');
				var sid = (window.L && window.L.env && window.L.env.sessionid) ? window.L.env.sessionid : '';
				var uploadUrl = '/cgi-bin/zora-upload?name=' + encodeURIComponent(stem + ext) + (sid ? ('&token=' + encodeURIComponent(sid)) : '');
				fetch(uploadUrl, { method: 'POST', body: f, headers: sid ? { 'X-Zora-Token': sid } : {}, credentials: 'same-origin' })
					.then(function(r) { if (!r.ok) throw new Error(L('文件上传失败 (HTTP ' + r.status + ')', 'Upload failed (HTTP ' + r.status + ')')); return r.json(); })
					.then(function(res) { if (!res || !res.path) throw new Error((res && res.error) || L('文件上传失败', 'Upload failed')); return zrpc.callFeedAdd(name, 'file://' + res.path, '', kind, ''); })
					.then(function(res) { uploadBtn.textContent = L('导入中…', 'Importing...'); return zrpc.callFeedRefresh(String(res.id)); })
					.then(function(refRes) { fileInp.value = ''; toast(L('本地文件已导入 ' + (refRes.added || 0) + ' 条规则', 'Imported ' + (refRes.added || 0) + ' entries from file'), 'ok'); self.renderFeeds(true); })
					.catch(function(e) { resetUpload(); toast(e.message || L('上传失败', 'Upload failed'), 'danger'); });
			});
		}
		this.bodyEl.querySelectorAll('[data-add-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = (self.feedPresets || []).find(function(x) { return x.id === btn.getAttribute('data-add-preset'); });
				if (!p) return;
				var origTxt = btn.textContent;
				btn.disabled = true; btn.textContent = L('下载中…', 'Adding...');
				var iv = p.interval != null ? String(p.interval) : '';
				zrpc.callFeedAdd(p.name, p.url, iv, p.kind || 'domain', '').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加「' + p.name + '」，正在后台拉取…', 'Added "' + p.name + '", refreshing...'), 'ok');
					return zrpc.callFeedRefresh(String(res.id)).catch(function() {});
				}).then(function() { self.renderFeeds(true); }).catch(function(e) { btn.disabled = false; btn.textContent = origTxt; toast((e && e.message) || L('添加失败', 'Add failed'), 'danger'); });
			});
		});
		this.bodyEl.querySelectorAll('[data-del-preset-feed]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-preset-feed');
				runBtn(btn, function() { return zrpc.callFeedDel(id); }, function() { toast(L('已删除订阅并清理条目', 'Feed removed and entries cleaned'), 'ok'); self.renderFeeds(true); }, L('删除失败', 'Delete failed'), true);
			});
		});
		onClick('zora-fd-add', function(btn) {
			var name = gTrim('zora-fd-name'), url = gTrim('zora-fd-url'), kind = gVal('zora-fd-kind') || 'ip';
			if (!url) { toast(L('请输入订阅 URL', 'Enter feed URL'), 'warn'); return; }
			runBtn(btn, function() { return zrpc.callFeedAdd(name, url, '', kind, ''); }, function() { toast(L('已添加订阅源', 'Feed added'), 'ok'); self.renderFeeds(true); }, L('添加失败', 'Add failed'), true);
		});
		this.bodyEl.querySelectorAll('[data-feed-iv]').forEach(function(sel) {
			sel.addEventListener('change', function() {
				zrpc.callFeedSet(sel.getAttribute('data-feed-iv'), sel.value).then(function() { toast(L('已更新刷新周期', 'Refresh interval updated'), 'ok'); })
					.catch(function(e) { toast(e.message || L('更新失败', 'Update failed'), 'danger'); });
			});
		});
		this.bodyEl.querySelectorAll('[data-feed-refresh]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-feed-refresh'); btn.disabled = true; btn.textContent = L('拉取中…', 'Syncing...');
				zrpc.callFeedRefresh(id).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('刷新失败', 'Refresh failed'));
					toast(L('同步完成: 新增 ' + (res.added || 0) + '，移除 ' + (res.removed || 0), 'Sync done: +' + (res.added || 0) + ' / -' + (res.removed || 0)), 'ok');
					self.renderFeeds(true);
				}).catch(function(e) { btn.disabled = false; btn.textContent = L('立即刷新', 'Refresh'); toast(e.message || L('刷新失败', 'Refresh failed'), 'danger'); });
			});
		});
		this.bodyEl.querySelectorAll('[data-feed-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				runBtn(btn, function() { return zrpc.callFeedDel(btn.getAttribute('data-feed-del')); }, function() { toast(L('已删除订阅并清理条目', 'Feed deleted and entries cleaned'), 'ok'); self.renderFeeds(true); }, L('删除失败', 'Delete failed'), true);
			});
		});
	},

	/* ======================================================================
	   SECTION 4: QOS & DSCP TAGGING
	   ====================================================================== */
	renderQos: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callGameQosGet()),
			safeCall(zrpc.callQosList()),
			safeCall(zrpc.callAppList()),
			safeCall(zrpc.callList('0')),
			safeCall(zrpc.callCapabilities())
		]).then(function(res) {
			if (self.section !== 'qos') return;
			if (res[4] && typeof res[4] === 'object') self.caps = res[4];
			self.qosData = { game: res[0] || {}, rules: (res[1] && res[1].rules) || [], apps: (res[2] && res[2].apps) || [], devices: (res[3] && res[3].devices) || [] };
			self.paintPreservingScroll(silent, function() { self.paintQos(); });
		});
	},

	paintQos: function() {
		var self = this, q = this.qosData || {}, g = q.game || {}, rules = q.rules || [], apps = q.apps || [], devs = q.devices || [];
		this.qosApps = apps;

		var renderGamePreviewInner = function(pv) {
			if (!pv.ok) return '<span class="zora-game-pv-mark">✗</span> ' + esc(pv.error);
			return (pv.rules && pv.rules.length) ? ('<span class="zora-game-pv-mark">✓</span> ' + esc(pv.text)) : esc(pv.text);
		};
		var gameDevRow = function(d) {
			d = d || {};
			var mode = normGameMode(d.mode || 'or'), sel = function(v) { return mode === v ? ' selected' : ''; };
			var mlVal = d.max_len == null ? 512 : d.max_len;
			var ptVal = Array.isArray(d.extra_ports) ? d.extra_ports.join(', ') : String(d.extra_ports || '');
			var pv = parseGameExprPreview(mode, mlVal, ptVal);
			var pvCls = 'zora-game-dev-preview' + (!pv.ok ? ' is-err' : (pv.rules && pv.rules.length ? ' is-ok' : ''));
			return '<div class="zora-game-dev-item"><div class="zora-game-dev-row">' +
				fieldRow(L('设备 IP', 'Device IP'), '<input type="text" class="zora-input mono" data-f="ip" value="' + esc(d.ip || '') + '" placeholder="192.168.1.20">') +
				fieldRow(L('识别方式', 'Matching Mode'), '<select class="zora-select" data-f="mode">' +
					'<option value="and"' + sel('and') + '>' + esc(L('小包 AND 端口', 'Small AND Ports')) + '</option>' +
					'<option value="or"' + sel('or') + '>' + esc(L('小包 OR 端口', 'Small OR Ports')) + '</option>' +
					'<option value="small"' + sel('small') + '>' + esc(L('仅小包', 'Small Pkts')) + '</option>' +
					'<option value="ports"' + sel('ports') + '>' + esc(L('仅端口', 'Ports Only')) + '</option></select>') +
				numField(L('小包阈值 (字节)', 'Threshold (bytes)'), null, mlVal, 0, 1500, { dataF: 'maxlen', disabled: mode === 'ports' }) +
				fieldRow(L('端口表达式', 'Port Expression'), '<input type="text" class="zora-input mono" data-f="ports" value="' + esc(ptVal) + '" placeholder="' + esc(gamePortPlaceholder(mode)) + '"' + (mode === 'small' ? ' disabled' : '') + '>') +
				actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-game-dev': true }) +
			'</div><div class="' + pvCls + '" data-game-preview>' + renderGamePreviewInner(pv) + '</div></div>';
		};
		self.gameDevRow = gameDevRow;
		var gDevRows = (g.devices && g.devices.length ? g.devices : [{}]).map(gameDevRow).join('');
		var gHits = g.hits || {}, hitTotal = 0;
		Object.keys(gHits).forEach(function(k) { hitTotal += Number(gHits[k] || 0); });

		var devOpts = devs.filter(function(d) { return !!d.ip; }).map(function(d) {
			return '<option value="' + esc(d.ip) + '">' + esc((zrpc.stripEmoji(d.host) || d.mac) + ' · ' + d.ip) + '</option>';
		}).join('');
		var buildAppOpts = function(list) {
			return (list || []).map(function(a) { return '<option value="' + esc(a.name) + '">' + esc(zrpc.stripEmoji(a.name) || a.name) + '</option>'; }).join('');
		};
		var dscpOpts = getDscpOptions();

		var sigBody =
			'<div class="zora-collapse" id="zora-sig-add-panel" aria-hidden="true" inert>' +
				'<div class="zora-collapse-inner">' +
					'<div class="zora-sig-add-panel">' +
				'<div class="zora-form-grid-2">' +
					fieldRow(L('应用名称（可输入新名称或选已有应用）', 'App Name (new or existing)'), '<input type="text" class="zora-input" id="zora-sig-name" list="zora-sig-apps-dl" placeholder="' + esc(L('如：我的 NAS / Steam / 企业微信', 'e.g. My NAS / Steam')) + '"><datalist id="zora-sig-apps-dl">' + apps.slice(0, 300).map(function(a) { return '<option value="' + esc(a.name) + '">'; }).join('') + '</datalist>') +
					fieldRow(L('域名 / 主机关键字', 'Domain / Host Keyword'), '<input type="text" class="zora-input mono" id="zora-sig-host" placeholder="' + esc(L('如：example.com 或 bilivideo', 'e.g. example.com')) + '">') +
				'</div><div class="zora-form-grid-3">' +
					fieldRow(L('IP / CIDR（可选）', 'IP / CIDR (optional)'), '<input type="text" class="zora-input mono" id="zora-sig-ip" placeholder="1.2.3.4 / 10.0.0.0/24">') +
					fieldRow(L('协议', 'Protocol'), '<select class="zora-select" id="zora-sig-proto"><option value="">' + esc(L('全部 (TCP/UDP)', 'Any')) + '</option><option value="tcp">TCP</option><option value="udp">UDP</option></select>') +
					fieldRow(L('目标端口（可选）', 'Port / Range (optional)'), '<input type="text" class="zora-input mono" id="zora-sig-dport" placeholder="443 / 27015-27030">') +
				'</div><div class="zora-btn-row">' +
					actBtn(L('保存特征', 'Save Signature'), 'btn-tactile is-primary', { id: 'zora-sig-save-btn' }) +
					actBtn(L('收起', 'Cancel'), 'btn-ghost', { id: 'zora-sig-cancel-btn' }) +
				'</div></div></div></div>' +
			'<div class="zora-sig-split">' +
				'<div class="zora-sig-master">' +
					'<div class="zora-sig-toolbar"><div class="seg-control" id="zora-sig-filter-seg" role="group">' +
						segBtns([{ v: 'custom', l: L('自定义 / 手动', 'Custom') }, { v: 'all', l: L('全部', 'All') }, { v: 'builtin', l: L('内置', 'Built-in') }], 'data-sig-flt', '') +
					'</div><input type="search" class="zora-input zora-sig-search" id="zora-sig-search" placeholder="' + esc(L('搜索应用名称…', 'Search app name...')) + '"></div>' +
					'<div class="zora-sig-list" id="zora-sig-list"></div>' +
				'</div>' +
				'<div class="zora-sig-detail-pane" id="zora-sig-detail-pane" aria-live="polite"></div>' +
			'</div>';

		var gameBody =
			'<div class="zora-collapse" id="zora-q-game-guide" aria-hidden="true" inert><div class="zora-collapse-inner"><div class="zora-game-guide">' + renderGameGuideHtml() + '</div></div></div>' +
			'<div class="zora-list-stack" id="zora-q-game-devs">' + gDevRows + '</div>' +
			'<div class="zora-inline-form"><select class="zora-select" id="zora-q-game-pick"><option value="">' + esc(L('快速追加局域网设备…', 'Quick-add LAN device...')) + '</option>' + devOpts + '</select>' +
				actBtn('+ ' + L('添加设备', 'Add Device'), 'btn-tactile', { id: 'zora-q-game-add' }) + '</div>' +
			numField(L('刷新周期 (3-300 秒)', 'Refresh Interval (3-300s)'), 'zora-q-game-iv', g.interval || 10, 3, 300) +
			'<div class="zora-btn-row">' + actBtn(L('保存游戏优先', 'Save Game QoS'), 'btn-tactile is-primary', { id: 'zora-q-game-save' }) + actBtn(L('试运行', 'Dry Run'), 'btn-ghost is-sm', { id: 'zora-q-game-dry' }) + '</div>' +
			'<div class="zora-collapse" id="zora-q-game-dry-box" aria-hidden="true" inert><div class="zora-collapse-inner"><div class="zora-game-dry-box" data-game-dry-inner="1"></div></div></div>';

		var dscpBody =
			'<div class="zora-form-grid-2">' +
				fieldRow(L('目标设备', 'Device'), '<select class="zora-select" id="zora-q-dev"><option value="">' + esc(L('全部设备', 'All Devices')) + '</option>' + devOpts + '</select>') +
				fieldRow(L('识别应用', 'Application'), '<select class="zora-select" id="zora-q-app"><option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(apps) + '</select>') +
			'</div><div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">' +
				fieldRow(L('DSCP 优先级', 'DSCP Class'), '<select class="zora-select" id="zora-q-dscp">' + dscpOpts.map(function(o) { return '<option value="' + o.v + '">' + esc(o.l) + '</option>'; }).join('') + '</select>', { style: 'flex:1 1 200px;' }) +
				actBtn('+ ' + L('添加规则', 'Add Rule'), 'btn-tactile is-primary', { id: 'zora-q-add', style: 'flex-shrink:0;' }) +
			'</div><div class="zora-list-stack">' + (rules.length ? rules.map(function(r) {
				return '<div class="zora-compact-row"><div class="zora-compact-main"><span class="mono" style="font-weight:600;">' + esc(r.ip || L('全部设备', 'All Devices')) + '</span><span>·</span>' +
					'<strong>' + esc(r.app ? (zrpc.stripEmoji(r.app) || r.app) : L('全部应用', 'All Apps')) + '</strong>' +
					dom.badge((r.action === 'block' ? 'BLOCK' : (r.dscp || 'cs0')).toUpperCase(), dscpPillCls(r.action === 'block' ? 'BLOCK' : (r.dscp || 'cs0')) + ' mono') +
					'<span class="zora-muted-note tabular">' + (r.ips || 0) + ' IPs</span></div>' +
					actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-qos': r.id }) + '</div>';
			}).join('') : emptyBox(L('暂无 DSCP 规则', 'No DSCP rules'))) + '</div>';

		var qosDepHtml = (zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
			? zwidgets.renderDepGuideHtml('qosmate', this.getCaps(), { hideWhenRunning: true })
			: '';
		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			(qosDepHtml ? ('<div style="grid-column:1 / -1;">' + qosDepHtml + '</div>') : '') +
			secCard(L('应用特征库', 'App Signatures'), L('管理内置与自定义应用识别特征（域名、IP/CIDR、端口），实时连接页「归类」的规则也会汇总在此', 'Manage built-in & custom AppID signatures (domain, IP/CIDR, port); rules classified from Live Flows appear here'), sigBody, {
				id: 'zora-sig-mgr-card', style: 'grid-column:1 / -1;', noStack: true,
				badges: dom.badge(L('已加载 ' + apps.length + ' 个应用', apps.length + ' apps'), 'is-accent tabular', { id: 'zora-app-seed-count' }) + dom.badge('', 'tabular', { id: 'zora-app-custom-count' }),
				right: '<div class="zora-btn-row">' + actBtn('+ ' + L('新增特征', 'Add Signature'), 'btn-tactile', { id: 'zora-sig-add-toggle' }) + actBtn(L('同步特征库', 'Sync Presets'), 'btn-tactile is-primary', { id: 'zora-app-seed-btn' }) + '</div>'
			}) +
			secCard(L('游戏优先', 'Game UDP'), L('每台设备可独立选择 AND/OR 匹配与端口表达式（支持 | / & / !443 / tcp: / len<N）；命中后标记 EF 进入 QoSmate 1:11', 'Per-device AND/OR matching and port expressions (supports | / & / !443 / tcp: / len<N); hits are tagged EF for QoSmate 1:11'), gameBody, {
				badges: dom.badge(hitTotal + ' packets', 'tabular' + (hitTotal > 0 ? ' is-ok' : ''), { title: 'nft chain inet zora_tag post' }) +
					actBtn(L('? 语法', '? Syntax'), 'btn-ghost is-xs', { id: 'zora-q-game-help-btn', 'aria-expanded': 'false', 'aria-controls': 'zora-q-game-guide' }),
				right: switchBtn('zora-q-game-sw', !!g.enabled)
			}) +
			secCard(L('DSCP 规则', 'DSCP Rules'), L('DSCP 仅对直连流量有效；Honk TPROXY 代理流量会以新 skb 重建', 'DSCP applies to direct traffic only; Honk TPROXY opens a fresh outbound skb'), dscpBody) +
		'</div>';
		if (zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(this.bodyEl);

		/* ---- Custom Signature Library Manager ---- */
		var sigCustomCnt = function(list) { return (list || []).filter(function(a) { return a.custom || (Number(a.manual) || 0) > 0; }).length; };
		var sigState = self._sigMgrState || (self._sigMgrState = { filter: sigCustomCnt(apps) > 0 ? 'custom' : 'all', q: '', limit: 24, expanded: null, ruleQ: '', ruleLimit: 100, ruleApp: null, sigCache: Object.create(null) });
		if (typeof sigState.ruleQ !== 'string') sigState.ruleQ = '';
		if (!sigState.ruleLimit) sigState.ruleLimit = 100;
		var setSigExpanded = function(nm) {
			var next = nm || null;
			if (sigState.ruleApp !== next) {
				sigState.ruleApp = next;
				sigState.ruleQ = '';
				sigState.ruleLimit = 100;
			}
			sigState.expanded = next;
		};
		var findSigApp = function(nm, list) {
			if (!nm) return null;
			return (list || []).find(function(a) { return a.name === nm; }) || (self.qosApps || []).find(function(a) { return a.name === nm; }) || null;
		};
		var refreshSigDatalist = function(list) { var dl = gEl('zora-sig-apps-dl'); if (dl) dl.innerHTML = (list || []).map(function(a) { return '<option value="' + esc(a.name) + '"></option>'; }).join(''); };
		var sigListEl = gEl('zora-sig-list'), sigDetailPaneEl = gEl('zora-sig-detail-pane'), sigCustomBadge = gEl('zora-app-custom-count'), sigAddPanel = gEl('zora-sig-add-panel');
		var sigAddToggle = gEl('zora-sig-add-toggle'), sigSearchEl = gEl('zora-sig-search'), sigFilterSeg = gEl('zora-sig-filter-seg');
		var sigInFlight = Object.create(null);
		var isSigDesktop = function() { return !!(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches); };
		var packSigCache = function(r) { return { sigs: asArr(r && r.sigs), excluded: asArr(r && r.excluded) }; };
		var getCachedSig = function(nm) {
			if (!nm || !Object.prototype.hasOwnProperty.call(sigState.sigCache, nm)) return { hit: false, sigs: null, excluded: [] };
			var cached = sigState.sigCache[nm];
			var cSigs = Array.isArray(cached) ? cached : (cached && Array.isArray(cached.sigs) ? cached.sigs : []);
			var cExcl = (cached && !Array.isArray(cached) && Array.isArray(cached.excluded)) ? cached.excluded : [];
			return { hit: true, sigs: cSigs, excluded: cExcl };
		};
		var updateSigCounts = function() {
			var list = self.qosApps || [], cCnt = sigCustomCnt(list), cntEl = gEl('zora-app-seed-count');
			if (cntEl) cntEl.textContent = L('已加载 ' + list.length + ' 个应用', list.length + ' apps');
			if (sigCustomBadge) { sigCustomBadge.textContent = L(cCnt + ' 个自定义/手动', cCnt + ' custom'); sigCustomBadge.classList.toggle('is-ok', cCnt > 0); }
		};
		var reloadSigApp = function(nm, syncAppSel) {
			delete sigState.sigCache[nm];
			return Promise.all([safeCall(zrpc.callAppList()), safeCall(zrpc.callSigList(nm))]).then(function(res) {
				var newApps = (res[0] && Array.isArray(res[0].apps)) ? res[0].apps : (self.qosApps || []);
				self.qosApps = newApps; if (self.qosData) self.qosData.apps = newApps;
				refreshSigDatalist(newApps); sigState.sigCache[nm] = packSigCache(res[1]);
				if (syncAppSel) {
					var selEl = gEl('zora-q-app');
					if (selEl) { var prev = selEl.value; selEl.innerHTML = '<option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(newApps); if (prev) selEl.value = prev; }
				}
			});
		};
		var matchSigRule = function(sg, rq) {
			if (!rq) return true;
			if (typeof sg === 'string') return sg.toLowerCase().indexOf(rq) !== -1;
			if (!sg || typeof sg !== 'object') return false;
			var hay = (
				String(sg.host || '') + ' ' +
				String(sg.ip || '') + ' ' +
				String(sg.proto || '') + ' ' +
				String(sg.dport || '') + ' ' +
				(sg.proto && sg.dport ? (String(sg.proto) + ':' + String(sg.dport) + ' ') : '') +
				String(sg.dict || '')
			).toLowerCase();
			return hay.indexOf(rq) !== -1;
		};
		var buildSigRulesView = function(appObj, sigs, excluded) {
			if (sigState.ruleApp !== appObj.name) {
				sigState.ruleApp = appObj.name;
				sigState.ruleQ = '';
				sigState.ruleLimit = 100;
			}
			var allSigs = asArr(sigs), allExcl = asArr(excluded);
			var rawQ = String(sigState.ruleQ || ''), rq = rawQ.trim().toLowerCase();
			var matchedSigs = rq ? allSigs.filter(function(sg) { return matchSigRule(sg, rq); }) : allSigs;
			var matchedExcl = rq ? allExcl.filter(function(ex) { return matchSigRule(ex, rq); }) : allExcl;
			var baseLim = rq ? 200 : 100;
			var effLim = Math.max(Number(sigState.ruleLimit) || baseLim, baseLim);
			var shownSigs = matchedSigs.slice(0, effLim);
			var rem = matchedSigs.length - shownSigs.length;
			var rows = shownSigs.map(function(sg) {
				var parts = [];
				if (sg.host) parts.push('<span class="mono">' + esc(sg.host) + '</span>');
				if (sg.ip) parts.push(dom.badge(sg.ip, 'mono'));
				if (sg.proto || sg.dport) parts.push(dom.badge(((sg.proto || 'any').toUpperCase()) + (sg.dport ? (':' + sg.dport) : ''), 'mono'));
				if (sg.dict) parts.push('<span class="zora-muted-note mono">fp:' + esc(String(sg.dict).slice(0, 20)) + '</span>');
				if (sg.manual) parts.push(dom.badge(L('手动优先', 'Manual'), 'is-accent', { title: L('手动规则优先于内置/订阅规则', 'Manual rule takes priority over built-in/feed rules') }));
				return '<div class="zora-sig-rule-row"><div class="zora-sig-rule-main">' + (parts.length ? parts.join(' ') : '<span class="zora-muted-note">-</span>') + '</div>' +
					actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-sig-del-app': appObj.name, 'data-sig-del-idx': sg.idx }) + '</div>';
			}).join('');
			var moreHtml = rem > 0 ? ('<div class="zora-sig-rule-more">' +
				actBtn(L('显示更多（剩余 ' + rem + ' 条）', 'Show more (' + rem + ' remaining)'), 'micro-pill', { 'data-sig-rule-more': '1', 'data-sig-rule-app': appObj.name }) +
				'</div>') : '';
			var exclHtml = '';
			if (matchedExcl.length) {
				var exclTxt = rq
					? L('已排除内置规则中匹配 ' + matchedExcl.length + ' / ' + allExcl.length + ' 条（同步不会复活）', matchedExcl.length + ' / ' + allExcl.length + ' excluded built-in rule' + (allExcl.length > 1 ? 's' : '') + ' matched')
					: L('已排除 ' + allExcl.length + ' 条内置规则（同步不会复活）', allExcl.length + ' built-in rule' + (allExcl.length > 1 ? 's' : '') + ' excluded (won\'t return on sync)');
				exclHtml = '<div class="zora-sig-rule-row"><div class="zora-sig-rule-main"><span class="zora-muted-note">' + esc(exclTxt) +
					'</span></div>' + actBtn(L('恢复默认', 'Restore defaults'), 'micro-pill is-xs', { 'data-sig-restore': appObj.name }) + '</div>';
			}
			var emptyMsg = rq
				? L('未找到匹配「' + rawQ.trim() + '」的规则', 'No rules matching "' + rawQ.trim() + '"')
				: L('该应用当前暂无规则', 'No signatures for this app');
			var rowsHtml = (rows || (exclHtml ? '' : '<div class="zora-muted-note">' + esc(emptyMsg) + '</div>')) + moreHtml + exclHtml;
			var totalAll = allSigs.length + allExcl.length, matchedAll = matchedSigs.length + matchedExcl.length;
			var countText = rq
				? L('匹配 ' + matchedAll + ' / ' + totalAll, matchedAll + ' / ' + totalAll + ' matched')
				: (rem > 0
					? L('显示前 ' + shownSigs.length + ' / ' + allSigs.length + ' 条', 'Showing ' + shownSigs.length + ' / ' + allSigs.length)
					: L('共 ' + allSigs.length + ' 条', allSigs.length + ' rules'));
			return { rowsHtml: rowsHtml, countText: countText, totalAll: totalAll, activeCount: allSigs.length };
		};
		var renderSigRuleToolbarHtml = function(appObj, countText) {
			return '<div class="zora-sig-rule-toolbar">' +
				'<input type="search" class="zora-input zora-sig-rule-search" data-sig-rule-search="1" data-sig-rule-app="' + esc(appObj.name) + '" value="' + esc(sigState.ruleQ || '') + '" placeholder="' + esc(L('搜索域名 / IP / 端口…', 'Filter domain / IP / port...')) + '" aria-label="' + esc(L('搜索应用规则', 'Filter app rules')) + '">' +
				'<span class="zora-sig-rule-count mono tabular" data-sig-rule-count="1">' + esc(countText || '') + '</span>' +
			'</div>';
		};
		var renderSigRulesHtml = function(appObj, sigs, excluded) {
			var view = buildSigRulesView(appObj, sigs, excluded);
			var showBar = view.activeCount >= 8 || !!String(sigState.ruleQ || '').trim();
			return (showBar ? renderSigRuleToolbarHtml(appObj, view.countText) : '') +
				'<div class="zora-sig-rule-rows" data-sig-rule-rows="1" data-sig-rule-app="' + esc(appObj.name) + '">' + view.rowsHtml + '</div>';
		};
		var renderSigDetailHtml = function(appObj, sigs, excluded, startClosed) {
			return '<div class="zora-collapse zora-sig-inline-collapse' + (startClosed ? '' : ' is-open') + '" data-sig-collapse="1"><div class="zora-collapse-inner"><div class="zora-sig-detail">' +
				renderSigRulesHtml(appObj, sigs, excluded) +
				'<div class="zora-sig-detail-foot">' + actBtn('+ ' + L('为此应用追加特征', 'Add rule to this app'), 'micro-pill is-live', { 'data-sig-quick-add': appObj.name }) +
				(appObj.custom ? actBtn(L('删除自定义应用', 'Delete App'), 'btn-ghost is-xs is-danger-txt', { 'data-sig-del-whole': appObj.id, 'data-sig-del-name': appObj.name }) : '') + '</div></div></div></div>';
		};
		var renderSigList, bindSigDetailActions;
		var updateSigRuleRows = function(wrapEl, appObj) {
			if (!wrapEl || !appObj) return;
			var rowsEl = wrapEl.querySelector('[data-sig-rule-rows]');
			if (!rowsEl) return;
			var c = getCachedSig(appObj.name);
			if (!c.hit) return;
			var view = buildSigRulesView(appObj, c.sigs, c.excluded);
			rowsEl.innerHTML = view.rowsHtml;
			var cntEl = wrapEl.querySelector('[data-sig-rule-count]');
			if (cntEl) cntEl.textContent = view.countText;
			bindSigDetailActions(rowsEl);
		};
		bindSigDetailActions = function(scopeEl) {
			if (!scopeEl) return;
			scopeEl.querySelectorAll('[data-sig-rule-search]').forEach(function(inp) {
				inp.addEventListener('input', function() {
					var nm = inp.getAttribute('data-sig-rule-app') || sigState.expanded || '';
					sigState.ruleApp = nm;
					sigState.ruleQ = inp.value || '';
					sigState.ruleLimit = sigState.ruleQ.trim() ? 200 : 100;
					var wrap = inp.closest ? (inp.closest('.zora-sig-detail-pane') || inp.closest('.zora-sig-detail')) : null;
					var appObj = findSigApp(nm);
					if (wrap && appObj) updateSigRuleRows(wrap, appObj);
				});
			});
			scopeEl.querySelectorAll('[data-sig-rule-more]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-rule-app') || sigState.expanded || '';
					var rq = String(sigState.ruleQ || '').trim();
					var baseLim = rq ? 200 : 100;
					var curLim = Math.max(Number(sigState.ruleLimit) || baseLim, baseLim);
					sigState.ruleLimit = curLim + 150;
					var wrap = btn.closest ? (btn.closest('.zora-sig-detail-pane') || btn.closest('.zora-sig-detail')) : null;
					var appObj = findSigApp(nm);
					if (wrap && appObj) updateSigRuleRows(wrap, appObj);
					else renderSigList();
				});
			});
			scopeEl.querySelectorAll('[data-sig-quick-add]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-quick-add') || '';
					if (sigAddPanel) { setCollapseOpen(sigAddPanel, true); if (sigAddPanel.scrollIntoView) try { sigAddPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }
					var nInp = gEl('zora-sig-name'), hInp = gEl('zora-sig-host');
					if (nInp) nInp.value = nm; if (hInp) hInp.focus();
				});
			});
			scopeEl.querySelectorAll('[data-sig-del-idx]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-del-app') || '', idx = btn.getAttribute('data-sig-del-idx') || '';
					zConfirm(L('确认删除应用「' + nm + '」的这条特征规则？', 'Delete this signature rule from "' + nm + '"?'), { title: L('删除特征规则', 'Delete Signature'), confirmText: L('确认删除', 'Delete'), danger: true }).then(function(ok) {
						if (!ok) return;
						runBtn(btn, function() { return zrpc.callSigDel(nm, idx).then(function() { return reloadSigApp(nm, false); }); },
							function() { toast(L('已删除该条特征规则', 'Signature deleted'), 'ok'); renderSigList(); }, L('删除失败', 'Delete failed'), true);
					});
				});
			});
			scopeEl.querySelectorAll('[data-sig-restore]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-restore') || ''; if (!nm) return;
					runBtn(btn, function() { return zrpc.callSigRestore(nm).then(function() { return reloadSigApp(nm, false); }); },
						function() { toast(L('已恢复「' + nm + '」的默认内置规则', 'Restored default rules for "' + nm + '"'), 'ok'); renderSigList(); }, L('恢复默认规则失败', 'Restore defaults failed'), true);
				});
			});
			scopeEl.querySelectorAll('[data-sig-del-whole]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var id = btn.getAttribute('data-sig-del-whole') || '', nm = btn.getAttribute('data-sig-del-name') || id;
					zConfirm(L('确认删除自定义应用「' + nm + '」及其关联的 QoS 规则？', 'Delete custom app "' + nm + '" and its linked QoS rules?'), { title: L('删除自定义应用', 'Delete Custom App'), confirmText: L('确认删除', 'Delete'), danger: true }).then(function(ok) {
						if (!ok) return;
						runBtn(btn, function() { return zrpc.callAppDel(id, 'yes'); }, function() {
							setSigExpanded(null); delete sigState.sigCache[nm]; toast(L('已删除自定义应用「' + nm + '」', 'Deleted "' + nm + '"'), 'ok'); self.renderQos(true);
						}, L('删除失败', 'Delete failed'), true);
					});
				});
			});
		};
		var renderSigDetailPane = function(list) {
			if (!sigDetailPaneEl) return;
			var selName = sigState.expanded;
			var appObj = findSigApp(selName, list);
			if (!appObj) {
				sigDetailPaneEl.innerHTML = '<div class="zora-sig-pane-empty">' + emptyBox(
					(list && list.length)
						? L('在左侧选择一个应用以查看和管理其识别规则', 'Select an app on the left to inspect and manage its rules')
						: (sigState.filter === 'custom' ? L('暂无自定义应用特征', 'No custom app signatures yet') : L('无匹配的应用特征', 'No matching applications'))
				) + '</div>';
				return;
			}
			var disp = zrpc.stripEmoji(appObj.name) || appObj.name, mCnt = Number(appObj.manual) || 0, c = getCachedSig(appObj.name);
			var ruleCnt = c.hit ? c.sigs.length : (Number(appObj.sigs) || 0);
			var view = c.hit ? buildSigRulesView(appObj, c.sigs, c.excluded) : null;
			var toolbarHtml = (view && view.totalAll > 0) ? renderSigRuleToolbarHtml(appObj, view.countText) : '';
			var rulesHtml = view
				? ('<div class="zora-sig-rule-rows" data-sig-rule-rows="1" data-sig-rule-app="' + esc(appObj.name) + '">' + view.rowsHtml + '</div>')
				: ('<div class="zora-muted-note">' + esc(L('正在读取特征规则…', 'Loading signatures...')) + '</div>');
			sigDetailPaneEl.innerHTML =
				'<div class="zora-sig-pane-head">' +
					'<div class="zora-sig-pane-title">' +
						'<strong class="zora-sig-pane-name">' + esc(disp) + '</strong>' +
						'<div class="zora-sig-pane-badges">' +
							(appObj.custom ? dom.badge(L('自定义', 'Custom'), 'is-ok') : dom.badge(L('内置', 'Built-in'), '')) +
							(mCnt > 0 ? dom.badge(L('手动 ' + mCnt, mCnt + ' manual'), 'is-accent tabular') : '') +
							'<span class="zora-muted-note tabular">' + esc(L(ruleCnt + ' 条特征', ruleCnt + ' rules')) + '</span>' +
						'</div>' +
					'</div>' +
					'<div class="zora-sig-pane-acts">' +
						actBtn('+ ' + L('新增规则', 'Add Rule'), 'micro-pill is-live', { 'data-sig-quick-add': appObj.name }) +
						(appObj.custom ? actBtn(L('删除自定义应用', 'Delete App'), 'btn-ghost is-xs is-danger-txt', { 'data-sig-del-whole': appObj.id, 'data-sig-del-name': appObj.name }) : '') +
					'</div>' +
				'</div>' +
				toolbarHtml +
				'<div class="zora-sig-pane-rules">' + rulesHtml + '</div>';
			bindSigDetailActions(sigDetailPaneEl);
		};
		var ensureSigLoaded = function(nm, seq) {
			if (!nm || sigInFlight[nm]) return;
			sigInFlight[nm] = true;
			safeCall(zrpc.callSigList(nm)).then(function(r) {
				delete sigInFlight[nm];
				sigState.sigCache[nm] = packSigCache(r);
				if (!sigListEl || !sigListEl.isConnected || sigState.expanded !== nm) return;
				if (seq != null && sigState.expandSeq !== seq) return;
				renderSigList();
			}).catch(function() { delete sigInFlight[nm]; });
		};
		renderSigList = function(animateName) {
			if (!sigListEl) return;
			updateSigCounts();
			if (sigFilterSeg) sigFilterSeg.querySelectorAll('[data-sig-flt]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-sig-flt') === sigState.filter); });
			var qStr = String(sigState.q || '').trim().toLowerCase();
			var list = (self.qosApps || []).filter(function(a) {
				var isCustom = !!(a.custom || (Number(a.manual) || 0) > 0);
				if ((sigState.filter === 'custom' && !isCustom) || (sigState.filter === 'builtin' && isCustom)) return false;
				return !qStr || (String(a.name || '') + ' ' + String(a.class || '')).toLowerCase().indexOf(qStr) !== -1;
			}).sort(function(x, y) {
				var xc = (x.custom || (x.manual || 0) > 0) ? 1 : 0, yc = (y.custom || (y.manual || 0) > 0) ? 1 : 0;
				return xc !== yc ? (yc - xc) : ((Number(y.bytes) || 0) - (Number(x.bytes) || 0));
			});
			if (!list.length) {
				sigListEl.innerHTML = emptyBox(sigState.filter === 'custom'
					? L('尚未添加自定义特征，点击右上角「+ 新增特征」或在首页「实时连接」点击「归类」即可创建', 'No custom signatures yet — click "+ Add Signature" or classify a flow on Overview')
					: L('无匹配的应用特征', 'No matching applications'));
				renderSigDetailPane([]);
				return;
			}
			var isDesktop = isSigDesktop();
			var expInList = !!(sigState.expanded && list.some(function(a) { return a.name === sigState.expanded; }));
			if (isDesktop && !expInList) setSigExpanded(list[0].name);

			var shown = list.slice(0, sigState.limit), html = shown.map(function(a) {
				var disp = zrpc.stripEmoji(a.name) || a.name, isExp = (sigState.expanded === a.name), mCnt = Number(a.manual) || 0, detailHtml = '';
				var startClosed = !!(animateName && animateName === a.name);
				if (isExp && !isDesktop) {
					var c = getCachedSig(a.name);
					detailHtml = c.hit ? renderSigDetailHtml(a, c.sigs, c.excluded, startClosed) : ('<div class="zora-collapse zora-sig-inline-collapse' + (startClosed ? '' : ' is-open') + '" data-sig-collapse="1"><div class="zora-collapse-inner"><div class="zora-sig-detail"><span class="zora-muted-note">' + esc(L('正在读取特征规则…', 'Loading signatures...')) + '</span></div></div></div>');
				}
				return '<div class="zora-sig-item' + (isExp ? (isDesktop ? ' is-selected' : ' is-open is-selected') : '') + '"><div class="zora-compact-row zora-sig-row" data-sig-toggle="' + esc(a.name) + '" aria-expanded="' + (isExp ? 'true' : 'false') + '"><div class="zora-compact-main">' +
					'<strong>' + esc(disp) + '</strong>' + (a.custom ? dom.badge(L('自定义', 'Custom'), 'is-ok') : '') +
					(mCnt > 0 ? dom.badge(L('手动 ' + mCnt, mCnt + ' manual'), 'is-accent tabular') : '') +
					'<span class="zora-muted-note tabular">' + esc(L((a.sigs || 0) + ' 条特征', (a.sigs || 0) + ' rules')) + '</span></div>' +
					actBtn(isExp ? L('收起', 'Hide') : L('管理规则', 'Rules'), 'micro-pill is-xs zora-sig-mob-btn' + (isExp ? ' is-active' : ''), { 'data-sig-toggle': a.name }) +
					'<span class="zora-sig-chevron" aria-hidden="true">›</span></div>' + detailHtml + '</div>';
			}).join('');
			if (list.length > shown.length) html += '<div style="display:flex;justify-content:center;padding-top:6px;">' + actBtn(L('加载更多（还有 ' + (list.length - shown.length) + ' 个）', 'Show more (' + (list.length - shown.length) + ' remaining)'), 'micro-pill', { id: 'zora-sig-more-btn' }) + '</div>';
			var prevScroll = sigListEl.scrollTop; sigListEl.innerHTML = html; sigListEl.scrollTop = prevScroll;
			renderSigDetailPane(list);
			if (sigState.expanded && !Object.prototype.hasOwnProperty.call(sigState.sigCache, sigState.expanded)) {
				ensureSigLoaded(sigState.expanded, sigState.expandSeq);
			}
			if (animateName && !isDesktop) {
				var colEl = sigListEl.querySelector('[data-sig-collapse="1"]');
				if (colEl) {
					void colEl.offsetHeight;
					requestAnimationFrame(function() {
						requestAnimationFrame(function() { colEl.classList.add('is-open'); });
					});
				}
			}

			onClick('zora-sig-more-btn', function() { sigState.limit += 36; renderSigList(); });
			sigListEl.querySelectorAll('[data-sig-toggle]').forEach(function(el) {
				el.addEventListener('click', function(ev) {
					if (ev.target && ev.target.closest && ev.target.closest('button') && ev.target.closest('button') !== el && el.tagName !== 'BUTTON') return;
					ev.stopPropagation();
					var nm = el.getAttribute('data-sig-toggle') || ''; if (!nm) return;
					var seq = (sigState.expandSeq = (sigState.expandSeq || 0) + 1);
					if (isSigDesktop()) {
						var hasCachedDesk = Object.prototype.hasOwnProperty.call(sigState.sigCache, nm);
						if (sigState.expanded === nm) {
							if (!hasCachedDesk) ensureSigLoaded(nm, seq);
							return;
						}
						setSigExpanded(nm);
						renderSigList();
						if (hasCachedDesk) {
							var prevDesk = sigState.sigCache[nm];
							safeCall(zrpc.callSigList(nm)).then(function(r) {
								var nextDesk = packSigCache(r);
								sigState.sigCache[nm] = nextDesk;
								if (sigState.expandSeq !== seq || sigState.expanded !== nm || !sigListEl.isConnected) return;
								if (JSON.stringify(nextDesk) === JSON.stringify(prevDesk)) return;
								var activeInp = sigDetailPaneEl && sigDetailPaneEl.querySelector('[data-sig-rule-search]');
								if (activeInp && document.activeElement === activeInp && activeInp.getAttribute('data-sig-rule-app') === nm) {
									var appObj = findSigApp(nm, list);
									if (appObj) updateSigRuleRows(sigDetailPaneEl, appObj);
								} else {
									renderSigDetailPane(list);
								}
							});
						}
						return;
					}
					if (sigState.expanded === nm) {
						setSigExpanded(null);
						var itemEl = el.closest ? el.closest('.zora-sig-item') : null;
						var colEl = itemEl ? itemEl.querySelector('[data-sig-collapse="1"]') : null;
						if (colEl && !dom.prefersReducedMotion()) {
							itemEl.classList.remove('is-open', 'is-selected');
							var rowEl = itemEl.querySelector('.zora-sig-row');
							if (rowEl) rowEl.setAttribute('aria-expanded', 'false');
							var toggleBtn = itemEl.querySelector('button[data-sig-toggle]');
							if (toggleBtn) { toggleBtn.classList.remove('is-active'); toggleBtn.textContent = L('管理规则', 'Rules'); }
							setCollapseOpen(colEl, false);
							var done = false;
							var finishSigClose = function() {
								if (done) return;
								done = true;
								if (sigState.expanded === null && colEl.parentNode) colEl.parentNode.removeChild(colEl);
							};
							colEl.addEventListener('transitionend', function onEnd(te) {
								if (te.target !== colEl || te.propertyName !== 'grid-template-rows') return;
								colEl.removeEventListener('transitionend', onEnd);
								finishSigClose();
							});
							setTimeout(finishSigClose, 330);
						} else {
							renderSigList();
						}
						return;
					}
					var hasCached = Object.prototype.hasOwnProperty.call(sigState.sigCache, nm);
					if (hasCached) {
						var prevPacked = sigState.sigCache[nm], openedAt = Date.now();
						setSigExpanded(nm); renderSigList(nm);
						safeCall(zrpc.callSigList(nm)).then(function(r) {
							var nextPacked = packSigCache(r);
							sigState.sigCache[nm] = nextPacked;
							if (sigState.expandSeq !== seq || sigState.expanded !== nm || !sigListEl.isConnected) return;
							if (JSON.stringify(nextPacked) === JSON.stringify(prevPacked)) return;
							var wait = Math.max(0, 340 - (Date.now() - openedAt));
							if (wait > 0) setTimeout(function() { if (sigState.expandSeq === seq && sigState.expanded === nm && sigListEl.isConnected) renderSigList(); }, wait);
							else renderSigList();
						});
					} else {
						safeCall(zrpc.callSigList(nm)).then(function(r) {
							sigState.sigCache[nm] = packSigCache(r);
							if (sigState.expandSeq !== seq || !sigListEl.isConnected) return;
							setSigExpanded(nm); renderSigList(nm);
						});
					}
				});
			});
			if (!isDesktop) bindSigDetailActions(sigListEl);
		};
		if (window.matchMedia) {
			var sigDesktopMq = window.matchMedia('(min-width: 1024px)');
			var onSigDesktopChange = function() {
				if (!sigListEl || !sigListEl.isConnected) {
					if (sigDesktopMq.removeEventListener) sigDesktopMq.removeEventListener('change', onSigDesktopChange);
					return;
				}
				renderSigList();
			};
			if (sigDesktopMq.addEventListener) sigDesktopMq.addEventListener('change', onSigDesktopChange);
		}

		if (sigFilterSeg) sigFilterSeg.querySelectorAll('[data-sig-flt]').forEach(function(btn) {
			btn.addEventListener('click', function() { sigState.filter = btn.getAttribute('data-sig-flt') || 'all'; sigState.limit = 24; renderSigList(); });
		});
		if (sigSearchEl) { sigSearchEl.value = sigState.q || ''; sigSearchEl.addEventListener('input', function() { sigState.q = sigSearchEl.value || ''; sigState.limit = 24; renderSigList(); }); }
		if (sigAddToggle && sigAddPanel) sigAddToggle.addEventListener('click', function() {
			var nextOpen = !sigAddPanel.classList.contains('is-open');
			setCollapseOpen(sigAddPanel, nextOpen);
			if (nextOpen) { var nInp = gEl('zora-sig-name'); if (nInp) nInp.focus(); }
		});
		onClick('zora-sig-cancel-btn', function() { setCollapseOpen(sigAddPanel, false); });
		onClick('zora-sig-save-btn', function(btn) {
			var nm = gTrim('zora-sig-name'), host = gTrim('zora-sig-host'), ip = gTrim('zora-sig-ip'), proto = gTrim('zora-sig-proto'), dport = gTrim('zora-sig-dport');
			if (!nm) { toast(L('请输入应用名称', 'App name required'), 'warn'); return; }
			if (!host && !ip && !dport) { toast(L('请至少填写域名、IP 或端口之一', 'Provide at least domain, IP, or port'), 'warn'); return; }
			runBtn(btn, function() {
				return zrpc.callSigAdd(nm, proto, dport, host, ip).then(function(r) {
					var finalName = (r && r.name) || nm;
					sigState.filter = 'custom'; sigState.q = ''; if (sigSearchEl) sigSearchEl.value = ''; setSigExpanded(finalName);
					['zora-sig-host', 'zora-sig-ip', 'zora-sig-dport'].forEach(function(id) { var el = gEl(id); if (el) el.value = ''; });
					return reloadSigApp(finalName, true).then(function() { return finalName; });
				});
			}, function(finalName) { toast(L('已保存特征到「' + finalName + '」', 'Saved signature to "' + finalName + '"'), 'ok'); renderSigList(); }, L('保存特征失败', 'Save signature failed'));
		});
		renderSigList();

		onClick('zora-app-seed-btn', function(btn) {
			btn.disabled = true; btn.textContent = L('同步中…', 'Syncing...');
			var seedRes = {};
			zrpc.callAppSeed().then(function(r) { seedRes = r || {}; return safeCall(zrpc.callAppList()); }).then(function(appRes) {
				var newApps = (appRes && Array.isArray(appRes.apps)) ? appRes.apps : (self.qosApps || []);
				if (self.qosData) self.qosData.apps = newApps; self.qosApps = newApps;
				var cntEl = gEl('zora-app-seed-count'), totalApps = seedRes.total || newApps.length || 0;
				if (cntEl) cntEl.textContent = L('已加载 ' + totalApps + ' 个应用', totalApps + ' apps loaded');
				var selEl = gEl('zora-q-app');
				if (selEl) { var prev = selEl.value; selEl.innerHTML = '<option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(newApps); if (prev) selEl.value = prev; }
				sigState.sigCache = Object.create(null); refreshSigDatalist(newApps); renderSigList();
				var seededCnt = Number(seedRes.seeded);
				toast(isFinite(seededCnt) && seededCnt > 0
					? L('已同步内置应用预设库 ' + seededCnt + ' 项（共 ' + totalApps + ' 个应用）', 'Synced ' + seededCnt + ' built-in AppID presets (' + totalApps + ' apps total)')
					: L('已同步内置应用预设库（共 ' + totalApps + ' 个应用）', 'Synced built-in AppID presets (' + totalApps + ' apps total)'), 'ok');
			}).catch(function(e) { toast(e.message || L('同步特征库失败', 'Signature sync failed'), 'danger'); })
				.finally(function() { btn.disabled = false; btn.textContent = L('同步特征库', 'Sync Presets'); });
		});

		var gSw = gEl('zora-q-game-sw');
		if (gSw) gSw.addEventListener('click', function() { gSw.setAttribute('aria-checked', String(gSw.getAttribute('aria-checked') !== 'true')); });

		var gDevList = gEl('zora-q-game-devs'), gHelpBtn = gEl('zora-q-game-help-btn'), gGuideEl = gEl('zora-q-game-guide'), gDryBox = gEl('zora-q-game-dry-box');
		var lastFocusedGameItem = null;
		var updateGameDevPreview = function(item) {
			if (!item) return null;
			var mEl = item.querySelector('[data-f="mode"]'), mlEl = item.querySelector('[data-f="maxlen"]'), ptEl = item.querySelector('[data-f="ports"]'), pvEl = item.querySelector('[data-game-preview]');
			var pv = parseGameExprPreview(normGameMode(mEl ? mEl.value : 'or'), mlEl ? mlEl.value : '512', ptEl ? ptEl.value : '');
			if (pvEl) { pvEl.classList.toggle('is-err', !pv.ok); pvEl.classList.toggle('is-ok', !!(pv.ok && pv.rules && pv.rules.length)); pvEl.innerHTML = renderGamePreviewInner(pv); }
			return pv;
		};
		var syncGameDevMode = function(item) {
			if (!item) return;
			var mEl = item.querySelector('[data-f="mode"]'), mlEl = item.querySelector('[data-f="maxlen"]'), ptEl = item.querySelector('[data-f="ports"]');
			var mode = normGameMode(mEl ? mEl.value : 'or');
			if (mlEl) mlEl.disabled = (mode === 'ports');
			if (ptEl) { ptEl.disabled = (mode === 'small'); ptEl.placeholder = gamePortPlaceholder(mode); }
			updateGameDevPreview(item);
		};
		var bindGameDevRow = function(scope) {
			var root = scope || document;
			var items = (root.classList && root.classList.contains('zora-game-dev-item')) ? [root] : root.querySelectorAll('.zora-game-dev-item');
			items.forEach(function(item) {
				item.addEventListener('focusin', function() { lastFocusedGameItem = item; });
				var delBtn = item.querySelector('[data-del-game-dev]'), mEl = item.querySelector('[data-f="mode"]'), mlEl = item.querySelector('[data-f="maxlen"]'), ptEl = item.querySelector('[data-f="ports"]');
				if (delBtn) delBtn.addEventListener('click', function() { if (lastFocusedGameItem === item) lastFocusedGameItem = null; item.remove(); });
				if (mEl) mEl.addEventListener('change', function() { syncGameDevMode(item); });
				[mlEl, ptEl].forEach(function(el) { if (!el) return; el.addEventListener('input', function() { updateGameDevPreview(item); }); el.addEventListener('change', function() { updateGameDevPreview(item); }); });
			});
		};
		bindGameDevRow(gDevList);

		var addGameDev = function(ip) {
			if (!gDevList || !self.gameDevRow) return null;
			if (ip && Array.prototype.some.call(gDevList.querySelectorAll('[data-f="ip"]'), function(inp) { return inp.value.trim() === ip; })) {
				toast(L('该设备已在列表中: ', 'Device already listed: ') + ip, 'info'); return null;
			}
			var tmp = document.createElement('div'); tmp.innerHTML = self.gameDevRow({ ip: ip || '' });
			var item = tmp.firstChild; gDevList.appendChild(item); bindGameDevRow(item); return item;
		};
		if (gHelpBtn && gGuideEl) {
			gHelpBtn.addEventListener('click', function() {
				var nextOpen = !gGuideEl.classList.contains('is-open');
				setCollapseOpen(gGuideEl, nextOpen);
				gHelpBtn.setAttribute('aria-expanded', String(nextOpen)); gHelpBtn.classList.toggle('is-active', nextOpen);
			});
			gGuideEl.querySelectorAll('.zora-game-ex-chip').forEach(function(chip) {
				chip.addEventListener('click', function() {
					var expr = chip.getAttribute('data-game-ex') || '', sugMode = chip.getAttribute('data-game-ex-mode') || 'and';
					var target = (lastFocusedGameItem && gDevList && gDevList.contains(lastFocusedGameItem)) ? lastFocusedGameItem : null;
					if (!target && gDevList) {
						var allItems = gDevList.querySelectorAll('.zora-game-dev-item');
						for (var i = 0; i < allItems.length; i++) { var ms = allItems[i].querySelector('[data-f="mode"]'); if (ms && normGameMode(ms.value) !== 'small') { target = allItems[i]; break; } }
						if (!target && allItems.length) target = allItems[0];
					}
					if (!target) target = addGameDev('');
					if (!target) return;
					var mSel = target.querySelector('[data-f="mode"]');
					if (mSel && normGameMode(mSel.value) === 'small') { mSel.value = sugMode; mSel.dispatchEvent(new Event('change', { bubbles: true })); }
					else syncGameDevMode(target);
					var ptInp = target.querySelector('[data-f="ports"]');
					if (ptInp) { ptInp.value = expr; ptInp.focus(); }
					lastFocusedGameItem = target; updateGameDevPreview(target);
				});
			});
		}
		var gPick = gEl('zora-q-game-pick');
		if (gPick) gPick.addEventListener('change', function() { if (!gPick.value) return; addGameDev(gPick.value); gPick.value = ''; });
		onClick('zora-q-game-add', function() { addGameDev(''); });

		var collectGameQosPayload = function() {
			var en = gSw && gSw.getAttribute('aria-checked') === 'true' ? '1' : '0', iv = gTrim('zora-q-game-iv');
			if (iv && (!/^\d+$/.test(iv) || Number(iv) < 3 || Number(iv) > 300)) { toast(L('刷新周期需为 3-300 秒的整数', 'Refresh interval must be an integer between 3 and 300'), 'danger'); return null; }
			var devsArr = [], seenIp = Object.create(null), items = gDevList ? gDevList.querySelectorAll('.zora-game-dev-item') : [];
			for (var i = 0; i < items.length; i++) {
				var item = items[i], getF = function(f) { var el = item.querySelector('[data-f="' + f + '"]'); return el ? el.value.trim() : ''; }, ip = getF('ip');
				if (!ip) continue;
				if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some(function(o) { return Number(o) > 255; })) {
					toast(L('无效的 IPv4 地址: ', 'Invalid IPv4 address: ') + ip, 'danger'); var ipEl = item.querySelector('[data-f="ip"]'); if (ipEl) ipEl.focus(); return null;
				}
				if (seenIp[ip]) { toast(L('重复的设备 IP: ', 'Duplicate device IP: ') + ip, 'danger'); return null; }
				seenIp[ip] = true;
				var mode = normGameMode(getF('mode')), maxLenStr = getF('maxlen'), maxLenNum = 512;
				if (mode !== 'ports') {
					if (!/^\d+$/.test(maxLenStr) || Number(maxLenStr) > 1500) {
						toast(L('小包阈值需为 0-1500 的整数: ', 'Threshold must be an integer 0-1500: ') + ip, 'danger'); var mlEl = item.querySelector('[data-f="maxlen"]'); if (mlEl) mlEl.focus(); return null;
					}
					maxLenNum = Number(maxLenStr);
				} else if (/^\d+$/.test(maxLenStr) && Number(maxLenStr) <= 1500) maxLenNum = Number(maxLenStr);
				var rawPorts = mode === 'small' ? '' : getF('ports');
				if (mode !== 'small') {
					var pv = updateGameDevPreview(item);
					if (pv && !pv.ok) { toast(ip + ': ' + pv.error, 'danger'); var ptEl = item.querySelector('[data-f="ports"]'); if (ptEl) ptEl.focus(); return null; }
				}
				devsArr.push({ ip: ip, mode: mode, max_len: maxLenNum, extra_ports: rawPorts });
			}
			return { enabled: en, devices: devsArr, interval: iv };
		};
		var renderGameDryBox = function(valid, badgeText, preText) {
			if (!gDryBox) return;
			var inner = gDryBox.querySelector('[data-game-dry-inner]') || gDryBox;
			inner.innerHTML = '<div class="zora-game-dry-head">' + dom.badge(badgeText, 'tabular ' + (valid ? 'is-ok' : 'is-danger')) +
				actBtn(L('收起', 'Hide'), 'btn-ghost is-xs', { 'data-game-dry-hide': '1' }) + '</div><pre class="zora-ad-dry-pre mono">' + esc(preText) + '</pre>';
			setCollapseOpen(gDryBox, true);
			var hideBtn = gDryBox.querySelector('[data-game-dry-hide]');
			if (hideBtn) hideBtn.addEventListener('click', function() { setCollapseOpen(gDryBox, false); });
		};
		onClick('zora-q-game-save', function(btn) {
			var p = collectGameQosPayload(); if (!p) return;
			runBtn(btn, function() { return zrpc.callGameQosSet(p.enabled, JSON.stringify(p.devices), '', p.interval, ''); }, function() { btn.classList.remove('is-dirty'); self.updateDirtyBar(); toast(L('已保存并更新 QoS 标签链', 'Game QoS saved and nft chain updated'), 'ok'); self.renderQos(true); }, L('保存失败', 'Save failed'), true);
		});
		onClick('zora-q-game-dry', function(btn) {
			var p = collectGameQosPayload(); if (!p) return;
			var origTxt = btn.textContent; btn.disabled = true; btn.textContent = L('校验中…', 'Checking...');
			zrpc.callGameQosSet(p.enabled, JSON.stringify(p.devices), '', p.interval, '1').then(function(res) {
				res = res || {};
				var gRules = asArr(res.game_rules), valid = res.nft_valid !== false, errMsg = res.nft_error ? String(res.nft_error).trim() : '';
				var badgeText = valid ? L('✓ nft -c 校验通过 (' + gRules.length + ' 条规则)', '✓ nft -c valid (' + gRules.length + ' rules)') : L('✗ nft -c 失败: ' + (errMsg.split('\n')[0] || 'syntax error'), '✗ nft -c failed: ' + (errMsg.split('\n')[0] || 'syntax error'));
				var preLines = [];
				if (!valid && errMsg) preLines.push(errMsg);
				if (gRules.length) { if (preLines.length) preLines.push(''); preLines.push(gRules.join('\n')); }
				else if (valid) preLines.push(p.enabled === '0' ? L('（游戏优先开关未开启，不会生成 nft 规则）', '(Game QoS switch is off; 0 nft rules generated)') : L('（当前配置不会生成游戏优先 nft 规则）', '(No game QoS nft rules generated for current config)'));
				renderGameDryBox(valid, badgeText, preLines.join('\n'));
			}).catch(function(e) {
				var msg = (e && e.message) ? String(e.message) : L('试运行失败', 'Dry run failed');
				renderGameDryBox(false, L('✗ nft -c 失败: ' + msg.split('\n')[0], '✗ nft -c failed: ' + msg.split('\n')[0]), msg);
				toast(msg, 'danger');
			}).finally(function() { btn.disabled = false; btn.textContent = origTxt; });
		});
		onClick('zora-q-add', function(btn) {
			var ip = gVal('zora-q-dev'), app = gVal('zora-q-app'), dscp = gVal('zora-q-dscp');
			if (!ip && !app) { toast(L('请至少选择一个设备或应用', 'Select at least a device or an app'), 'warn'); return; }
			runBtn(btn, function() { return zrpc.callQosAdd(ip, app, dscp); }, function() { toast(L('已添加 DSCP 规则', 'DSCP rule added'), 'ok'); self.renderQos(true); }, L('添加失败', 'Add failed'), true);
		});
		this.bodyEl.querySelectorAll('[data-del-qos]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				runBtn(btn, function() { return zrpc.callQosDel(btn.getAttribute('data-del-qos')); }, function() { toast(L('已移除 DSCP 规则', 'DSCP rule deleted'), 'ok'); self.renderQos(true); }, L('删除失败', 'Delete failed'), true);
			});
		});
	},

	/* ======================================================================
	   SECTION 5: WIREGUARD (WG-HOME SING-BOX ENDPOINT)
	   ====================================================================== */
	renderWg: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		var tunnelsP = (typeof zrpc.callTunnelsGet === 'function')
			? zrpc.callTunnelsGet().catch(function() { return null; })
			: Promise.resolve(null);
		Promise.all([safeCall(zrpc.callWgGet()), tunnelsP, safeCall(zrpc.callCapabilities())]).then(function(pair) {
			if (self.section !== 'wg') return;
			if (pair[2] && typeof pair[2] === 'object') self.caps = pair[2];
			self.wgData = pair[0] || {};
			self.tunnelsData = pair[1] || null;
			self.paintPreservingScroll(silent, function() { self.paintWg(); });
		});
	},

	paintWg: function() {
		var self = this;
		var d = this.wgData || {};
		var tData = this.tunnelsData;
		var providers = (tData && Array.isArray(tData.providers)) ? tData.providers : [];
		var buildProvidersCard = function() {
			if (!providers.length) return '';
			var activeCnt = (tData && tData.summary && tData.summary.active != null)
				? (Number(tData.summary.active) || 0)
				: providers.filter(function(pr) { return !!(pr && pr.running); }).length;
			var providerLabel = function(pr) {
				if (pr.id === 'https_proxy') return L('HTTPS 反代', 'HTTPS Proxy');
				if (pr.id === 'socks_http') return 'SOCKS5 / HTTP';
				if (pr.id === 'wireguard') return 'WireGuard';
				if (pr.id === 'tailscale') return 'Tailscale';
				if (pr.id === 'zerotier') return 'ZeroTier';
				return pr.label || pr.id || 'Provider';
			};
			var kindLabel = function(k) {
				if (k === 'vpn') return 'VPN';
				if (k === 'mesh') return 'Mesh';
				if (k === 'proxy_inbound') return L('入站', 'Inbound');
				return k ? String(k) : 'Tunnel';
			};
			var installedProviders = providers.filter(function(pr) { return !!(pr && (pr.installed || pr.running)); });
			var standbyProviders = providers.filter(function(pr) { return !!(pr && !pr.installed && !pr.running); });
			var cardsHtml = installedProviders.map(function(pr) {
				var isRun = !!pr.running;
				var isFocused = (pr.id === 'wireguard' && d && d.success !== false);
				var stCls = isRun ? 'is-ok' : 'is-warn';
				var stTxt = isRun ? L('运行中', 'Active') : L('已停止', 'Stopped');
				var chips = [];
				if (pr.engine) chips.push(String(pr.engine));
				if (pr.interface && pr.interface !== pr.engine) chips.push(String(pr.interface));
				if (pr.listen) chips.push(String(pr.listen));
				if (Array.isArray(pr.ips) && pr.ips.length) {
					pr.ips.forEach(function(ip) { if (ip) chips.push(String(ip)); });
				}
				var pCnt = Number(pr.peer_count) || 0;
				if (pCnt > 0) {
					chips.push(pr.online_peers != null
						? (Number(pr.online_peers) + '/' + pCnt + ' ' + L('在线', 'peers'))
						: (pCnt + ' ' + L('节点', 'peers')));
				}
				var noteHtml = '';
				if (pr.id === 'wireguard' || pr.managed) {
					noteHtml = '<div class="zora-tunnel-note"' + (pr.detail ? (' title="' + esc(String(pr.detail)) + '"') : '') + '>' + esc(L('由 Zora 原生托管', 'Managed by Zora')) + '</div>';
				} else if (pr.detail) {
					var detailStr = String(pr.detail).trim();
					var lbl = providerLabel(pr);
					if (detailStr && detailStr !== pr.engine && detailStr !== pr.label && detailStr !== lbl &&
						!/^(reverse proxy|https\s*\/\s*reverse proxy|socks5?\s*\/\s*http|已安装，当前未运行|installed,\s*currently stopped)$/i.test(detailStr)) {
						noteHtml = '<div class="zora-tunnel-note">' + esc(detailStr) + '</div>';
					}
				}
				return '<div class="zora-tunnel-card' + (isRun ? ' is-active' : '') + (isFocused ? ' is-focused' : '') + '">' +
					'<div class="zora-tunnel-card-head">' +
						'<div class="zora-tunnel-card-title">' +
							'<strong>' + esc(providerLabel(pr)) + '</strong>' +
							'<span class="zora-kind-tag">' + esc(kindLabel(pr.kind)) + '</span>' +
						'</div>' +
						'<span class="badge-pill ' + stCls + '">' + esc(stTxt) + '</span>' +
					'</div>' +
					(chips.length ? ('<div class="zora-tunnel-chips">' + chips.map(function(c) { return '<span class="zora-tunnel-chip mono tabular">' + esc(c) + '</span>'; }).join('') + '</div>') : '') +
					noteHtml +
				'</div>';
			}).join('');
			var standbyHtml = standbyProviders.length
				? ('<div class="zora-tunnel-standby">' +
					'<span class="zora-standby-lbl">' + esc(L('可扩展入口（安装后自动探测）', 'Ready to Auto-Detect')) + '</span>' +
					'<div class="zora-standby-list">' +
						standbyProviders.map(function(pr) {
							return '<span class="zora-standby-pill">' + esc(providerLabel(pr)) + '<span class="zora-standby-sep">·</span><span>' + esc(kindLabel(pr.kind)) + '</span></span>';
						}).join('') +
					'</div>' +
				'</div>')
				: '';
			return '<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
				'<div class="card-head">' +
					'<div style="min-width:0;"><h2 class="card-title">' + esc(L('隧道与入口提供方', 'Tunnel & Ingress Providers')) + '</h2>' +
					'<p class="zora-card-desc">' + esc(L('自动探测本机 VPN、Mesh 组网与入站代理组件', 'Auto-detected local VPN, mesh, and inbound proxy providers')) + '</p></div>' +
					'<span class="badge-pill tabular' + (activeCnt > 0 ? ' is-ok' : '') + '">' + activeCnt + ' / ' + providers.length + ' ' + esc(L('活跃', 'Active')) + '</span>' +
				'</div>' +
				(cardsHtml ? ('<div class="zora-tunnel-grid">' + cardsHtml + '</div>') : '') +
				standbyHtml +
			'</article>';
		};
		if (d.success === false) {
			var pCardOnly = buildProvidersCard();
			var wgProv = providers.find(function(pr) { return pr && pr.id === 'wireguard'; }) || null;
			var wgBaseCaps = this.getCaps();
			var wgEffCaps = (wgBaseCaps.deps && wgBaseCaps.deps.wg && zwidgets.getDepStatus('wg', wgBaseCaps).status !== 'running')
				? wgBaseCaps
				: Object.assign({}, wgBaseCaps, {
					deps: Object.assign({}, wgBaseCaps.deps || {}, {
						wg: { status: (wgProv && wgProv.installed) ? 'stopped' : 'missing', installed: !!(wgProv && wgProv.installed), running: false }
					})
				});
			var wgGuideHtml = (zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
				? zwidgets.renderDepGuideHtml('wg', wgEffCaps)
				: '<div class="alert-message warning"><h4>' + esc(L('WireGuard 端点未就绪', 'WireGuard Endpoint Not Ready')) + '</h4><p>' + esc(d.error || L('无法读取 WireGuard 配置', 'Unable to read WireGuard config')) + '</p></div>';
			var wgErrNote = d.error ? ('<div class="zora-muted-note mono" style="margin-top:8px;">' + esc(String(d.error)) + '</div>') : '';
			this.bodyEl.innerHTML = '<div class="zora-settings-grid">' + pCardOnly + '<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' + wgGuideHtml + wgErrNote + '</article></div>';
			if (zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(this.bodyEl);
			return;
		}
		var running = !!d.service_running;
		var listening = !!d.listening;
		var peers = d.peers || [];
		var onlineCount = (d.online_peers != null)
			? (Number(d.online_peers) || 0)
			: peers.filter(function(p) { return !!(p && p.online); }).length;
		var engineLabel = wgEngineLabel(d);
		var engineShort = wgEngineShort(d);
		var addr0 = (d.addresses || [])[0] || '';
		var epHost = d.endpoint_host || window.location.hostname || '192.168.1.5';
		var endpoint = epHost + (d.listen_port ? ':' + d.listen_port : '');
		var svcStatus = !running ? L('已停止', 'Stopped') : (listening ? L('UDP 监听中', 'Listening') : L('未监听', 'Not Listening'));

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				buildProvidersCard() +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div style="min-width:0;">' +
							'<div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">' +
								'<h2 class="card-title">' + esc(L('服务端', 'Server')) + '</h2>' +
								(d.interface ? '<span class="zora-kind-tag mono">' + esc(d.interface) + '</span>' : '') +
							'</div>' +
							'<p class="zora-card-desc mono"' + (engineLabel ? (' title="' + esc(engineLabel) + '"') : '') + '>' + esc(endpoint) + ' · ' + esc(engineShort) + '</p>' +
						'</div>' +
						'<span class="badge-pill ' + (listening ? 'is-ok' : (running ? 'is-warn' : 'is-danger')) + '">' + esc(svcStatus) + '</span>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" data-wg-svc="start" ' + (running ? 'disabled' : '') + '>' + esc(L('启动', 'Start')) + '</button>' +
							'<button type="button" class="btn-tactile" data-wg-svc="restart">' + esc(L('重启', 'Restart')) + '</button>' +
							'<button type="button" class="btn-ghost is-danger-txt" data-wg-svc="stop" ' + (!running ? 'disabled' : '') + '>' + esc(L('停止', 'Stop')) + '</button>' +
							'<label class="zora-check-pill' + (d.enabled ? ' is-on' : '') + '" style="margin-left:auto;"><input type="checkbox" id="zora-wg-boot" ' + (d.enabled ? 'checked' : '') + '><span>' + esc(L('开机自启', 'Autostart')) + '</span></label>' +
						'</div>' +
						'<div class="zora-form-grid-3 zora-form-grid-wg">' +
							'<label class="zora-field"><span>' + esc(L('监听端口', 'Listen Port')) + '</span><input type="number" class="zora-input mono" id="zora-wg-port" value="' + esc(d.listen_port || '') + '"></label>' +
							'<label class="zora-field"><span>' + esc(L('隧道网段 (CIDR)', 'Tunnel CIDR')) + '</span><input type="text" class="zora-input mono" id="zora-wg-addr" value="' + esc(addr0) + '"></label>' +
							'<label class="zora-field"><span>MTU</span><input type="number" class="zora-input mono" id="zora-wg-mtu" value="' + esc(d.mtu != null ? d.mtu : '') + '" placeholder="' + esc(L('默认', 'Default')) + '"></label>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('服务端公钥', 'Server Public Key')) + '</span><span class="switch-desc mono"' + (d.server_public_key ? (' data-wg-copy-pk="' + esc(d.server_public_key) + '" title="' + esc(d.server_public_key + ' · ' + L('点击复制公钥', 'Click to copy public key')) + '" role="button" tabindex="0" style="word-break:break-all;cursor:pointer;"') : ' style="word-break:break-all;"') + '>' + esc(d.server_public_key || '-') + '</span></div>' +
							'<button type="button" class="btn-ghost" ' + (d.server_public_key ? ('data-wg-copy-pk="' + esc(d.server_public_key) + '"') : 'disabled') + ' style="flex-shrink:0;">' + esc(zi18n.t('common.copy')) + '</button>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-save-cfg">' + esc(L('保存参数', 'Save Config')) + '</button>' +
						'</div>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div style="min-width:0;"><h2 class="card-title">' + esc(L('节点管理', 'Peers')) + '</h2><p class="zora-card-desc">' + esc(L('新建节点自动分配隧道 IP 并生成配置文件与二维码', 'New peers receive an automatic tunnel IP, config, and QR code')) + '</p></div>' +
						(peers.length > 0
							? ('<span class="badge-pill tabular' + (onlineCount > 0 ? ' is-ok' : '') + '">' + onlineCount + ' / ' + peers.length + ' ' + esc(L('在线', 'online')) + '</span>')
							: '<span class="badge-pill tabular">0</span>') +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input" id="zora-wg-new-name" placeholder="' + esc(L('新设备名称 (如 iPhone-16, MacBook)', 'Peer name (e.g. iPhone-16, MacBook)')) + '">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-add">+ ' + esc(L('新建节点', 'Add Peer')) + '</button>' +
						'</div>' +
						'<div class="zora-list-stack">' +
							(peers.length ? peers.map(function(p) {
								var pk = p.public_key || '';
								var shortPk = pk.length > 20 ? (pk.slice(0, 10) + '…' + pk.slice(-6)) : pk;
								var hasKey = !!(pk && self.cache.wgConfigs[pk]);
								var isOn = !!p.online;
								var rxB = Number(p.rx_bytes) || 0, txB = Number(p.tx_bytes) || 0;
								var hsTs = Number(p.last_handshake) || 0;
								var hsTxt = hsTs > 0 ? (L('握手 ', 'Handshake ') + formatAgo(hsTs)) : L('从未握手', 'Never connected');
								var liveItems = ['<span class="zora-wg-live-item">' + esc(hsTxt) + '</span>'];
								if (p.endpoint) {
									var epGeoHtml = formatGeoHtml(p.endpoint_geo, p.endpoint_cc || p.cc || p.country_code);
									liveItems.push('<span class="zora-wg-live-item" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="zora-mono-token mono">' + esc(p.endpoint) + '</span>' + (epGeoHtml ? ('<span class="zora-muted-note">' + epGeoHtml + '</span>') : '') + '</span>');
								}
								if (rxB > 0 || txB > 0) liveItems.push('<span class="zora-wg-live-item zora-mono-token mono tabular">↓ ' + esc(fmtBytes(rxB)) + '  ↑ ' + esc(fmtBytes(txB)) + '</span>');
								var ipsArr = Array.isArray(p.allowed_ips) ? p.allowed_ips.filter(Boolean) : [];
								var ipsHtml = ipsArr.length
									? ipsArr.map(function(ip) { return '<span class="zora-mono-token mono">' + esc(ip) + '</span>'; }).join(' ')
									: '<span class="zora-mono-token mono">-</span>';
								var keyChipHtml = pk
									? ('<button type="button" class="zora-wg-key-chip mono" data-wg-copy-pk="' + esc(pk) + '" title="' + esc(pk + ' · ' + L('点击复制公钥', 'Click to copy public key')) + '"><span class="zora-wg-meta-lbl">' + esc(L('公钥', 'Key')) + '</span><span>' + esc(shortPk) + '</span>' + COPY_SVG + '</button>')
									: ('<span class="zora-wg-meta-lbl">' + esc(L('公钥', 'Key')) + ' -</span>');
								return '<div class="zora-wg-peer-card">' +
									'<div class="zora-wg-peer-top">' +
										'<div style="min-width:0;flex:1 1 150px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
											'<span class="zora-wg-dot' + (isOn ? ' is-on' : '') + '" title="' + esc(isOn ? L('在线', 'Online') : L('离线', 'Offline')) + '" aria-label="' + esc(isOn ? L('在线', 'Online') : L('离线', 'Offline')) + '"></span>' +
											'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(zrpc.stripEmoji(p.name) || L('未命名节点', 'Unnamed Peer')) + '</strong>' +
											'<span class="badge-pill is-accent mono">' + esc(p.tunnel_ip || '-') + '</span>' +
										'</div>' +
										'<div class="zora-btn-row zora-wg-peer-actions">' +
											'<button type="button" class="btn-tactile is-primary is-sm" data-wg-qr="' + esc(pk) + '">' + esc(hasKey ? L('QR / 配置', 'QR / Config') : L('配置', 'Config')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm" data-wg-rename="' + esc(pk) + '">' + esc(L('改名', 'Rename')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm" data-wg-ips="' + esc(pk) + '">' + esc(L('路由段', 'AllowedIPs')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm is-danger-txt" data-wg-del="' + esc(pk) + '">' + esc(L('删除', 'Delete')) + '</button>' +
										'</div>' +
									'</div>' +
									'<div class="zora-wg-peer-live">' + liveItems.join('') + '</div>' +
									'<div class="zora-wg-peer-meta">' +
										keyChipHtml +
										'<span class="zora-wg-meta-ips"><span class="zora-wg-meta-lbl">' + esc(L('允许网段', 'AllowedIPs')) + '</span> ' + ipsHtml + '</span>' +
									'</div>' +
									'<div class="zora-wg-inline-edit" data-wg-edit-box="' + esc(pk) + '" hidden></div>' +
								'</div>';
							}).join('') : '<div class="zora-empty">' + esc(L('暂无客户端 Peer', 'No WireGuard peers configured')) + '</div>') +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		var copyPkText = function(text) {
			if (!text) return;
			var fallback = function() {
				var ta = document.createElement('textarea');
				ta.value = text;
				ta.setAttribute('readonly', '');
				ta.style.position = 'fixed';
				ta.style.top = '-9999px';
				ta.style.left = '-9999px';
				document.body.appendChild(ta);
				ta.select();
				var ok = false;
				try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
				document.body.removeChild(ta);
				toast(ok ? L('已复制公钥', 'Public key copied') : L('复制失败，请手动复制', 'Copy failed, please copy manually'), ok ? 'ok' : 'warn');
			};
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(text).then(function() {
					toast(L('已复制公钥', 'Public key copied'), 'ok');
				}).catch(fallback);
			} else {
				fallback();
			}
		};

		this.bodyEl.querySelectorAll('[data-wg-copy-pk]').forEach(function(el) {
			var trigger = function() {
				copyPkText(el.getAttribute('data-wg-copy-pk'));
			};
			el.addEventListener('click', trigger);
			if (el.tagName !== 'BUTTON') {
				el.addEventListener('keydown', function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						trigger();
					}
				});
			}
		});

		this.bodyEl.querySelectorAll('[data-wg-svc]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-wg-svc');
				var gate = (act === 'stop')
					? zConfirm(L('确认停止 wg-home 服务？所有远程隧道将断开。', 'Stop wg-home service? All active tunnels will disconnect.'), {
						title: L('停止 WireGuard', 'Stop WireGuard'),
						confirmText: L('停止服务', 'Stop Service'),
						danger: true
					})
					: Promise.resolve(true);
				gate.then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					toast(L('正在执行 wg-home ' + act + '...', 'Running wg-home ' + act + '...'));
					return zrpc.callWgService(act).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('操作失败', 'Operation failed'));
						toast('wg-home ' + act + ' ' + L('完成', 'done'), 'ok');
						self.renderWg(true);
					}).catch(function(e) {
						toast(e.message || L('操作失败', 'Operation failed'), 'danger');
						self.renderWg(true);
					});
				});
			});
		});

		var bootChk = document.getElementById('zora-wg-boot');
		if (bootChk) {
			bootChk.addEventListener('change', function() {
				var act = bootChk.checked ? 'enable' : 'disable';
				bootChk.disabled = true;
				zrpc.callWgService(act).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('设置失败', 'Update failed'));
					toast(bootChk.checked ? L('已开启 wg-home 开机自启', 'wg-home autostart enabled') : L('已关闭开机自启', 'wg-home autostart disabled'), 'ok');
					self.renderWg(true);
				}).catch(function(e) {
					toast(e.message || L('操作失败', 'Operation failed'), 'danger');
					self.renderWg(true);
				});
			});
		}

		var saveCfg = document.getElementById('zora-wg-save-cfg');
		if (saveCfg) {
			saveCfg.addEventListener('click', function() {
				var pVal = document.getElementById('zora-wg-port').value.trim();
				var aVal = document.getElementById('zora-wg-addr').value.trim();
				var mVal = document.getElementById('zora-wg-mtu').value.trim();
				var argP = (pVal !== '' && Number(pVal) !== d.listen_port) ? String(Number(pVal)) : undefined;
				var argA = (aVal !== '' && aVal !== addr0) ? aVal : undefined;
				var argM = (mVal === '' && d.mtu != null) ? '' : ((mVal !== '' && Number(mVal) !== d.mtu) ? String(Number(mVal)) : undefined);
				if (argP === undefined && argA === undefined && argM === undefined) {
					saveCfg.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('配置未发生变化', 'No changes to save'));
					return;
				}
				saveCfg.disabled = true;
				zrpc.callWgSet(argP, argA, argM).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('保存失败', 'Save failed'));
					saveCfg.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('WireGuard 服务端配置已更新', 'WireGuard server config updated'), 'ok');
					self.renderWg(true);
				}).catch(function(e) {
					saveCfg.disabled = false;
					toast(e.message || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}

		var addBtn = document.getElementById('zora-wg-add');
		if (addBtn) {
			addBtn.addEventListener('click', function() {
				var name = (document.getElementById('zora-wg-new-name').value || '').trim();
				addBtn.disabled = true;
				zrpc.callWgAdd(name).then(function(res) {
					if (!res || res.success === false) throw new Error((res && res.error) || L('创建失败', 'Create failed'));
					if (res.public_key && res.config)
						self.cache.wgConfigs[res.public_key] = res.config;
					toast(L('已创建 WireGuard 节点 ', 'Created WireGuard peer ') + (zrpc.stripEmoji(res.name) || ''), 'ok');
					self.showWgModal(zrpc.stripEmoji(res.name) || L('新客户端节点', 'New Peer'), res.config || '', {
						public_key: res.public_key,
						tunnel_ip: (res.address || '').replace(/\/\d+$/, '')
					});
					self.renderWg(true);
				}).catch(function(e) {
					addBtn.disabled = false;
					toast(e.message || L('创建失败', 'Create failed'), 'danger');
				});
			});
		}

		var findEditBox = function(pk) {
			var boxes = self.bodyEl.querySelectorAll('[data-wg-edit-box]');
			for (var i = 0; i < boxes.length; i++) {
				if (boxes[i].getAttribute('data-wg-edit-box') === pk) return boxes[i];
			}
			return null;
		};

		this.bodyEl.querySelectorAll('[data-wg-qr]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-qr');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var cached = self.cache.wgConfigs[pk] || '';
				var tmpl = cached || zrpc.buildWgTemplate(d, peer, endpoint);
				self.showWgModal(zrpc.stripEmoji(peer.name) || peer.tunnel_ip || L('WireGuard 节点', 'WireGuard Peer'), tmpl, peer, !cached);
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-rename]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-rename');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input" value="' + esc(zrpc.stripEmoji(peer.name) || '') + '" placeholder="' + esc(L('节点名称', 'Peer name')) + '">' +
						'<button type="button" class="btn-tactile is-primary is-sm">' + esc(L('保存', 'Save')) + '</button>' +
						'<button type="button" class="btn-ghost is-sm">' + esc(L('取消', 'Cancel')) + '</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgRename(pk, inp.value.trim()).then(function() {
						toast(L('节点已重命名', 'Peer renamed'), 'ok');
						self.renderWg(true);
					}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-ips]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-ips');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input mono" value="' + esc((peer.allowed_ips || []).join(', ')) + '" placeholder="' + esc(L('例如 10.66.66.2/32', 'e.g. 10.66.66.2/32')) + '">' +
						'<button type="button" class="btn-tactile is-primary is-sm">' + esc(L('更新 AllowedIPs', 'Update AllowedIPs')) + '</button>' +
						'<button type="button" class="btn-ghost is-sm">' + esc(L('取消', 'Cancel')) + '</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgPeerIps(pk, inp.value.trim()).then(function() {
						toast(L('已更新 AllowedIPs', 'AllowedIPs updated'), 'ok');
						self.renderWg(true);
					}).catch(function(e) { toast(e.message || L('更新失败', 'Update failed'), 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-del');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				zConfirm(L('确认删除 WireGuard 节点 ' + (zrpc.stripEmoji(peer.name) || peer.tunnel_ip || '') + '？', 'Delete WireGuard peer ' + (zrpc.stripEmoji(peer.name) || peer.tunnel_ip || '') + '?'), {
					title: L('删除 WireGuard 节点', 'Delete WireGuard Peer'),
					confirmText: L('删除', 'Delete'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return zrpc.callWgDel(pk).then(function() {
						if (pk && self.cache && self.cache.wgConfigs)
							delete self.cache.wgConfigs[pk];
						toast(L('已删除 WireGuard 节点', 'WireGuard peer deleted'), 'ok');
						self.renderWg(true);
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('删除失败', 'Delete failed'), 'danger');
					});
				});
			});
		});
	},

	showWgModal: function(title, confText, peer, isTemplate) {
		if (window.ZoraShell && window.ZoraShell.closeOverlays)
			window.ZoraShell.closeOverlays();

		var host = document.getElementById('zora-overlays-root') || document.body;
		host.querySelectorAll('#zora-wg-modal, .zora-wg-modal[data-zora-closing="1"]').forEach(function(el) {
			if (el.parentNode) el.parentNode.removeChild(el);
		});

		var modal = E('div', { 'class': 'glass-modal glass-overlay-panel zora-wg-modal', 'id': 'zora-wg-modal', 'role': 'dialog', 'aria-modal': 'true' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title' }, title),
					E('div', { 'class': 'zora-overlay-sub mono' },
						isTemplate
							? L('配置模板 (sing-box 不保存客户端私钥)', 'Config template (sing-box does not store client private keys)')
							: L('完整客户端配置 (.conf) · 可直接扫码导入', 'Full client config (.conf) · Ready for QR import'))
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-wg-modal-close' }, L('关闭', 'Close'))
			]),
			isTemplate ? E('div', { 'class': 'alert-message info', 'style': 'margin-bottom:12px;font-size:12px;' }, L('服务端不存储客户端私钥，已有节点仅展示配置模板；如需扫码导入请新建节点', 'Server does not retain client private keys. Existing peers show a template only; create a new peer to generate a scannable QR code.')) : null,
			E('div', { 'class': 'zora-wg-modal-grid', 'style': isTemplate ? 'grid-template-columns:1fr;' : '' }, [
				isTemplate ? null : E('div', { 'class': 'zora-wg-qr-box', 'id': 'zora-wg-modal-qr' }),
				E('pre', { 'class': 'zora-wg-conf-pre mono', 'id': 'zora-wg-modal-conf' }, confText)
			].filter(Boolean)),
			E('div', { 'class': 'zora-btn-row', 'style': 'margin-top:14px;justify-content:flex-end;' }, [
				E('button', { 'type': 'button', 'class': 'btn-tactile', 'id': 'zora-wg-modal-copy' }, L('复制配置', 'Copy Config')),
				E('button', { 'type': 'button', 'class': 'btn-tactile is-primary', 'id': 'zora-wg-modal-dl' }, L('下载 .conf', 'Download .conf'))
			])
		].filter(Boolean));

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		host.appendChild(modal);
		void modal.offsetWidth;
		modal.classList.add('is-open');

		if (!isTemplate)
			zrpc.renderQrInto(document.getElementById('zora-wg-modal-qr'), confText);

		var closeFn = function() {
			if (window.ZoraShell && window.ZoraShell.dismissDynamicOverlay) {
				window.ZoraShell.dismissDynamicOverlay(modal);
			} else if (!window.ZoraShell || !window.ZoraShell.closeOverlays) {
				modal.remove();
			}
			if (window.ZoraShell && window.ZoraShell.closeOverlays) {
				window.ZoraShell.closeOverlays();
			} else {
				var sEl = document.getElementById('zora-scrim');
				if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
		};
		document.getElementById('zora-wg-modal-close').addEventListener('click', closeFn);
		var fallbackCopy = function(text) {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.top = '-9999px';
			ta.style.left = '-9999px';
			document.body.appendChild(ta);
			ta.select();
			var ok = false;
			try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
			document.body.removeChild(ta);
			if (ok) toast(L('已复制到剪贴板', 'Copied to clipboard'), 'ok');
			else toast(L('复制失败，请手动复制', 'Copy failed, please copy manually'), 'warn');
		};
		document.getElementById('zora-wg-modal-copy').addEventListener('click', function() {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(confText).then(function() {
					toast(L('已复制到剪贴板', 'Copied to clipboard'), 'ok');
				}).catch(function() {
					fallbackCopy(confText);
				});
			} else {
				fallbackCopy(confText);
			}
		});
		document.getElementById('zora-wg-modal-dl').addEventListener('click', function() {
			var blob = new Blob([confText], { type: 'text/plain;charset=utf-8' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = (title || 'wg-home').replace(/[^A-Za-z0-9._-]/g, '_') + '.conf';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		});
	},

	/* ======================================================================
	   SECTION 6: NOTIFICATIONS, DAILY DIGEST, AUTO-DIRECT & ALERT THRESHOLDS
	   ====================================================================== */
	renderNotify: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callNotifyGet()),
			safeCall(zrpc.callAlertCfgGet()),
			zrpc.callAutoDirectView().catch(function() { return null; }),
			safeCall(zrpc.callCapabilities())
		]).then(function(res) {
			if (self.section !== 'notify') return;
			if (res[3] && typeof res[3] === 'object') self.caps = res[3];
			self.notifyData = {
				notify: res[0] || {},
				alertCfg: (res[1] && res[1].config) || {},
				lastReportDay: (res[1] && res[1].last_report_day) || '',
				autodirect: res[2] || null
			};
			self.paintPreservingScroll(silent, function() { self.paintNotify(); });
		});
	},

	bindNotifyEvents: function() {
		zui.bindSteppers(this.bodyEl);
	},

	paintNotify: function() {
		var self = this;
		var s = this.notifyData || {};
		var n = s.notify || {};
		var channels = n.channels || [];
		var evNames = n.event_names || ['auto_block', 'new_device', 'expire', 'final_fallback', 'dep_down', 'dep_up', 'daily_report', 'sys_alert', 'qos_alert', 'autodirect_change', 'autodirect_patrol'];
		var evMap = n.events || {};
		var ac = s.alertCfg || {};
		var lastReportDay = s.lastReportDay || '';
		var notifyEventLabels = getNotifyEventLabels();
		var ad = s.autodirect || {};
		var adCfg = (ad && typeof ad.config === 'object' && ad.config) ? ad.config : ad;
		var adAvail = !!ad.available;
		var adWritable = !!(ad.available && ad.writable);
		var adEnabled = (typeof adCfg.enabled === 'boolean') ? adCfg.enabled : !!ad.enabled;
		var adHourRaw = (adCfg.run_hour != null) ? Number(adCfg.run_hour) : ((ad.run_hour != null) ? Number(ad.run_hour) : 2);
		var adHour = (isFinite(adHourRaw) && adHourRaw >= 0 && adHourRaw <= 23) ? Math.floor(adHourRaw) : 2;
		var adMaxNew = (adCfg.max_new != null && isFinite(Number(adCfg.max_new))) ? Number(adCfg.max_new) : 40;
		var adRetest = (adCfg.retest_max != null && isFinite(Number(adCfg.retest_max))) ? Number(adCfg.retest_max) : 10;
		var adRetry = (adCfg.retry_days != null && isFinite(Number(adCfg.retry_days))) ? Number(adCfg.retry_days) : 7;
		var adTls = (adCfg.tls_max != null && isFinite(Number(adCfg.tls_max))) ? Number(adCfg.tls_max) : 5;
		var adTimeout = (adCfg.probe_timeout != null && isFinite(Number(adCfg.probe_timeout))) ? Number(adCfg.probe_timeout) : 12;
		var adExclArr = Array.isArray(adCfg.exclude) ? adCfg.exclude : (Array.isArray(ad.exclude) ? ad.exclude : []);
		var adExclState = [];
		var adExclSeen = {};
		adExclArr.forEach(function(x) {
			var clean = String(x || '').trim().toLowerCase();
			if (clean && !adExclSeen[clean]) { adExclSeen[clean] = true; adExclState.push(clean); }
		});
		var adExclSearch = '';
		var normalizeAdExclDomain = function(raw) {
			var s = String(raw == null ? '' : raw).trim().toLowerCase();
			if (!s) return '';
			s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
			s = s.replace(/^\/+/, '');
			s = s.split(/[\/?#]/)[0] || '';
			s = s.replace(/:\d+$/, '');
			s = s.replace(/\s+/g, '');
			s = s.replace(/^\*?\.+/, '').replace(/\.+$/, '');
			return s;
		};
		var isValidAdExclDomain = function(s) {
			if (!s || s.length > 128 || s.indexOf('.') < 0 || s.indexOf('..') >= 0) return false;
			if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(s)) return false;
			return s.charAt(s.length - 1) !== '-';
		};
		var adExclCountText = function() {
			return L('已排除 ' + adExclState.length + ' 条', adExclState.length + ' excluded');
		};
		var adExclTableHtml = function() {
			var q = String(adExclSearch || '').trim().toLowerCase();
			if (!adExclState.length) {
				return '<div class="zora-ad-excl-empty">' + esc(L('暂无排除域名', 'No excluded domains yet')) + '</div>';
			}
			var filtered = adExclState.filter(function(d) { return !q || d.indexOf(q) >= 0; });
			if (!filtered.length) {
				return '<div class="zora-ad-excl-empty">' + esc(L('没有匹配的域名', 'No matching domains')) + '</div>';
			}
			return filtered.map(function(d) {
				var rm = L('移除 ', 'Remove ') + d;
				return '<div class="zora-ad-excl-row" role="listitem">' +
					'<span class="mono zora-ad-excl-dom" title="' + esc(d) + '">' + esc(d) + '</span>' +
					'<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico is-danger-txt" data-ad-excl-remove="' + esc(d) + '" title="' + esc(rm) + '" aria-label="' + esc(rm) + '">' + AD_TRASH_SVG + '</button>' +
				'</div>';
			}).join('');
		};
		var adGroups = Array.isArray(ad.groups) ? ad.groups : [];
		var adSrcGrp = (adCfg.source_group && String(adCfg.source_group).trim()) || 'Final';
		var adTgtGrp = (adCfg.target_group && String(adCfg.target_group).trim()) || 'AutoDirect';
		var adGroupOptsHtml = function(groups, cur) {
			var list = Array.isArray(groups) ? groups : [];
			var curStr = String(cur || '').trim();
			var seen = {};
			var opts = [];
			for (var gi = 0; gi < list.length; gi++) {
				var g = String(list[gi] || '').trim();
				if (!g || seen[g]) continue;
				seen[g] = true;
				opts.push(g);
			}
			if (curStr && !seen[curStr]) opts.unshift(curStr);
			return opts.map(function(g) {
				return '<option value="' + esc(g) + '"' + (g === curStr ? ' selected' : '') + '>' + esc(g) + '</option>';
			}).join('');
		};
		var pickAdStatusFields = function(st) {
			var out = {};
			if (!st || typeof st !== 'object') return out;
			['engine', 'engine_label', 'adapter', 'writable', 'mounted', 'provider_name', 'provider_path', 'provider_format', 'mount_hint', 'reason', 'singbox_version', 'script_installed', 'jq_installed'].forEach(function(k) {
				if (st[k] !== undefined) out[k] = st[k];
			});
			return out;
		};
		var computeAdStatus = function(src) {
			var cur = (src && typeof src === 'object') ? src : {};
			var avail = cur.available !== undefined ? !!cur.available : !!(cur.writable || (cur.engine && cur.engine !== 'none') || adAvail);
			var writable = !!(avail && cur.writable);
			var baseCaps = self.getCaps();
			var baseDeps = (baseCaps.deps && typeof baseCaps.deps === 'object') ? baseCaps.deps : {};
			var baseDep = (baseDeps.autodirect && typeof baseDeps.autodirect === 'object') ? baseDeps.autodirect : {};
			var mergedDep = Object.assign({}, baseDep, {
				status: writable ? 'running' : (avail ? 'readonly' : (baseDep.status || 'missing')),
				writable: writable,
				mounted: typeof cur.mounted === 'boolean' ? cur.mounted : baseDep.mounted,
				adapter: cur.adapter != null ? cur.adapter : (baseDep.adapter || ''),
				provider_name: cur.provider_name != null ? cur.provider_name : (baseDep.provider_name || ''),
				provider_path: cur.provider_path != null ? cur.provider_path : (baseDep.provider_path || ''),
				mount_hint: cur.mount_hint != null ? cur.mount_hint : (baseDep.mount_hint || ''),
				reason: cur.reason != null ? cur.reason : (baseDep.reason || baseCaps.autodirect_reason || ''),
				singbox_version: cur.singbox_version != null ? cur.singbox_version : (baseDep.singbox_version || ''),
				proxy_engine: cur.engine || baseDep.proxy_engine || baseCaps.proxy_engine || '',
				engine_label: cur.engine_label || baseDep.engine_label || baseCaps.proxy_label || ''
			});
			mergedDep.engine = mergedDep.engine_label || mergedDep.proxy_engine || baseDep.engine || '';
			var engLabel = (zwidgets && typeof zwidgets.normalizeProxyEngineLabel === 'function')
				? zwidgets.normalizeProxyEngineLabel(mergedDep.engine_label || mergedDep.engine, mergedDep.proxy_engine)
				: (mergedDep.engine_label || mergedDep.proxy_engine || 'Proxy');
			var effCaps = Object.assign({}, baseCaps, {
				autodirect: writable,
				proxy_active: avail || !!baseCaps.proxy_active,
				proxy_engine: mergedDep.proxy_engine || (avail ? '' : 'none'),
				proxy_label: mergedDep.engine_label || baseCaps.proxy_label || '',
				autodirect_reason: mergedDep.reason || '',
				deps: Object.assign({}, baseDeps, { autodirect: mergedDep })
			});
			var depSt = (zwidgets && typeof zwidgets.getDepStatus === 'function')
				? zwidgets.getDepStatus('autodirect', effCaps)
				: { status: writable ? 'running' : (avail ? 'readonly' : 'missing'), info: mergedDep };
			var modeCls = writable ? 'is-ok' : (avail ? 'is-warn' : '');
			var modeTxt = !avail
				? L('未安装', 'Not Installed')
				: ((zwidgets && typeof zwidgets.resolveAutoDirectModeText === 'function')
					? zwidgets.resolveAutoDirectModeText(mergedDep, engLabel)
					: (writable
						? zi18n.t('dep.autodirect.mode_writable', { engine: engLabel })
						: ((zwidgets && typeof zwidgets.isSingboxOldVersion === 'function' && zwidgets.isSingboxOldVersion(mergedDep))
							? zi18n.t('dep.autodirect.mode_readonly', { engine: engLabel })
							: (mergedDep.mounted === true
								? zi18n.t('dep.autodirect.mode_readonly', { engine: engLabel })
								: ((mergedDep.mounted === false || String(mergedDep.mount_hint || '').trim())
									? zi18n.t('dep.autodirect.mode_unmounted', { engine: engLabel })
									: zi18n.t('dep.autodirect.mode_readonly', { engine: engLabel }))))));
			var depHtml = (!writable && depSt.status !== 'running' && zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
				? zwidgets.renderDepGuideHtml('autodirect', effCaps)
				: '';
			var adapter = String(mergedDep.adapter || '');
			var adapterTxt = '';
			if (adapter === 'mihomo_rule_provider' || adapter === 'singbox_rule_set') {
				var adapterLabel = adapter === 'mihomo_rule_provider' ? 'mihomo rule-provider' : 'sing-box rule_set';
				var provName = String(mergedDep.provider_name || '').trim();
				var provPath = String(mergedDep.provider_path || '').trim();
				var adapterBits = [adapterLabel];
				if (provName) adapterBits.push(provName);
				if (provPath) adapterBits.push(provPath);
				adapterTxt = L('规则适配器', 'Adapter') + ': ' + adapterBits.join(' · ');
			}
			return {
				avail: avail,
				writable: writable,
				engLabel: engLabel,
				mergedDep: mergedDep,
				effCaps: effCaps,
				modeCls: modeCls,
				modeTxt: modeTxt,
				depHtml: depHtml,
				adapterTxt: adapterTxt
			};
		};
		var adStatusInit = computeAdStatus(ad);
		var adModeCls = adStatusInit.modeCls;
		var adModeTxt = adStatusInit.modeTxt;
		var adHourOpts = '';
		for (var ah = 0; ah < 24; ah++) {
			var ahLabel = (ah < 10 ? '0' : '') + ah + ':00';
			adHourOpts += '<option value="' + ah + '"' + (ah === adHour ? ' selected' : '') + '>' + ahLabel + '</option>';
		}
		var dgHourRaw = ac.report_hour !== undefined ? Number(ac.report_hour) : 8;
		var dgHour = (isFinite(dgHourRaw) && dgHourRaw >= 0 && dgHourRaw <= 23) ? Math.floor(dgHourRaw) : 8;
		var dgHourOpts = '';
		for (var gh = 0; gh < 24; gh++) {
			var ghLabel = (gh < 10 ? '0' : '') + gh + ':00';
			dgHourOpts += '<option value="' + gh + '"' + (gh === dgHour ? ' selected' : '') + '>' + ghLabel + '</option>';
		}
		var adLastRun = (ad && ad.last_run && typeof ad.last_run === 'object') ? ad.last_run : {};
		var buildAdFailInner = function(lr) {
			if (!lr || lr.status !== 'failed') return '';
			var consec = Number(lr.consecutive_failures || 0);
			var errTxt = String(lr.error || '');
			var head = L('检测失败', 'Check failed') +
				(consec > 1 ? L('（连续 ' + consec + ' 次）', ' (' + consec + ' runs in a row)') : '');
			return '<strong>' + esc(head) + '</strong>' +
				(errTxt ? ' <span class="mono">' + esc(errTxt) + '</span>' : '');
		};
		var adFailing = adLastRun.status === 'failed';
		var adFailHtml = '<div class="zora-ad-fail-banner" id="zora-ad-set-fail" role="alert"' + (adFailing ? '' : ' hidden') + '>' +
			(adFailing ? buildAdFailInner(adLastRun) : '') +
		'</div>';
		var adHasLastRun = !!(adLastRun.updated || adLastRun.members_count != null || adLastRun.rejected_count != null);
		var adLastRunHtml = adHasLastRun
			? ('<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-summary">' +
				esc(L('上次检查', 'Checked')) + ': ' +
				(adLastRun.updated ? esc(fmtTime(adLastRun.updated)) : esc(L('暂无记录', 'Never'))) +
				' · ' + esc(L('已直连 ' + (Number(adLastRun.members_count) || 0) + ' 条', (Number(adLastRun.members_count) || 0) + ' direct')) +
				' · ' + esc(L('已排除 ' + (Number(adLastRun.rejected_count) || 0) + ' 条', (Number(adLastRun.rejected_count) || 0) + ' rejected')) +
			'</div>')
			: '<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-summary" hidden></div>';

		var dgSections = (ac.report_sections && typeof ac.report_sections === 'object') ? ac.report_sections : {};
		var dgSecOn = function(k, fb) { return dgSections[k] === undefined ? fb : !!dgSections[k]; };
		var dgDays = Array.isArray(ac.report_days) ? ac.report_days.map(Number) : [1, 2, 3, 4, 5, 6, 7];
		var dgMode = (ac.report_mode === 'anomaly_only') ? 'anomaly_only' : 'always';
		var dgFormat = (ac.report_format === 'detailed') ? 'detailed' : 'compact';
		var dayLabels = [L('周一', 'Mon'), L('周二', 'Tue'), L('周三', 'Wed'), L('周四', 'Thu'), L('周五', 'Fri'), L('周六', 'Sat'), L('周日', 'Sun')];
		var NT_ALERT_EVENTS = ['auto_block', 'final_fallback', 'dep_down', 'sys_alert', 'qos_alert', 'autodirect_change'];
		var NT_DIGEST_EVENTS = ['daily_report', 'autodirect_patrol'];
		var ntPresetOf = function(evs) {
			if (!Array.isArray(evs) || !evs.length) return 'all';
			var norm = function(a) { return a.slice().sort().join(','); };
			if (norm(evs) === norm(NT_ALERT_EVENTS)) return 'alerts';
			if (norm(evs) === norm(NT_DIGEST_EVENTS)) return 'digest';
			return 'custom';
		};
		var ntPresetLabel = function(p) {
			return p === 'all' ? L('全部事件', 'All events') : p === 'alerts' ? L('仅告警', 'Alerts only')
				: p === 'digest' ? L('仅日报/摘要', 'Digest only') : L('自定义', 'Custom');
		};
		var dgSecDefs = [
			{ k: 'traffic', t: L('流量总览', 'Traffic Overview'), fb: true },
			{ k: 'top_clients', t: L('Top 终端', 'Top Clients'), fb: true },
			{ k: 'autodirect', t: L('自动直连摘要', 'Auto-Direct Summary'), fb: true },
			{ k: 'security', t: L('安全与新设备', 'Security & New Devices'), fb: true },
			{ k: 'dns_block', t: L('DNS 拦截', 'DNS Blocks'), fb: false },
			{ k: 'proxy_ledger', t: L('代理账本', 'Proxy Ledger'), fb: false },
			{ k: 'apps', t: L('应用统计', 'Apps'), fb: false },
			{ k: 'health', t: L('系统健康', 'System Health'), fb: false }
		];
		var adDepHtml = '<div id="zora-ad-set-dep-wrap"' + (adStatusInit.depHtml ? '' : ' hidden') + '>' + adStatusInit.depHtml + '</div>';
		var adAdapterHtml = '<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-adapter"' + (adStatusInit.adapterTxt ? '' : ' hidden') + '>' +
			esc(adStatusInit.adapterTxt) +
		'</div>';
		var adDisAttr = adAvail ? '' : ' disabled';

		var adNotifyBits = [];
		if (evMap.autodirect_change !== false) adNotifyBits.push(L('变动即时', 'Changes'));
		if (evMap.autodirect_patrol === true) adNotifyBits.push(L('自动直连完整摘要', 'Auto-Direct summary'));
		if (dgSecOn('autodirect', true)) adNotifyBits.push(L('并入日报', 'In digest'));
		var adNotifyTxt = adNotifyBits.length ? adNotifyBits.join(' + ') : L('已关闭', 'Off');
		var adNotifyHtml = '<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-notify-summary">' +
			esc(L('通知路由', 'Notify')) + ': <a href="#zora-nt-hub-card" style="color:var(--accent-bright);text-decoration:none;"><span class="badge-pill is-xs">' + esc(adNotifyTxt) + '</span></a>' +
			'</div>';

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Left Column: Notification Hub + Auto-Direct */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-nt-hub-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<h2 class="card-title">' + esc(L('通知中心', 'Notification Hub')) + '</h2>' +
								'<p class="zora-card-desc">' + esc(L('管理 Bark / Webhook / Telegram 渠道、全局事件开关与渠道级分流', 'Manage Bark / Webhook / Telegram channels, global events, and per-channel routing')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-form-grid-2">' +
								'<label class="zora-field"><span>' + esc(L('渠道类型', 'Channel Type')) + '</span><select class="zora-select" id="zora-nt-type"><option value="bark">' + esc(L('Bark (iOS 推送)', 'Bark (iOS Push)')) + '</option><option value="webhook">Webhook (JSON POST)</option><option value="telegram">Telegram Bot</option></select></label>' +
								'<label class="zora-field"><span>' + esc(L('备注名称', 'Label')) + '</span><input type="text" class="zora-input" id="zora-nt-name" placeholder="' + esc(L('例如：iPhone Bark', 'e.g. iPhone Bark')) + '"></label>' +
							'</div>' +
							'<div id="zora-nt-url-wrap"><label class="zora-field"><span>' + esc(L('推送 URL', 'Push URL')) + '</span><input type="text" class="zora-input mono" id="zora-nt-url" placeholder="https://api.day.app/YOUR_KEY/"></label></div>' +
							'<div id="zora-nt-tg-wrap" hidden class="zora-form-grid-2">' +
								'<label class="zora-field"><span>Bot Token</span><input type="text" class="zora-input mono" id="zora-nt-token" placeholder="123456:ABC-DEF..."></label>' +
								'<label class="zora-field"><span>Chat ID</span><input type="text" class="zora-input mono" id="zora-nt-chat" placeholder="987654321"></label>' +
							'</div>' +
							'<div class="zora-btn-row"><button type="button" class="btn-tactile" id="zora-nt-add">+ ' + esc(L('添加渠道', 'Add Channel')) + '</button></div>' +
							'<div class="zora-list-stack">' +
								(channels.length ? channels.map(function(c) {
									var tgt = c.type === 'telegram' ? ('chat ' + (c.chat || '?')) : (c.url || '');
									var chName = cleanChannelName(c.name);
									var evs = Array.isArray(c.events) ? c.events : [];
									var preset = ntPresetOf(evs);
									var evChecks = evNames.map(function(ev) {
										var on = evs.length === 0 || evs.indexOf(ev) >= 0;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-nt-ch-ev="' + esc(ev) + '" data-nt-ch-id="' + esc(c.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '"><span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span><span>' + esc(notifyEventLabels[ev] || ev) + '</span></button>';
									}).join('');
									var presetBtn = function(key, label) {
										return '<button type="button" class="micro-pill is-xs' + (preset === key ? ' is-on' : '') + '" data-nt-preset="' + key + '" data-nt-ch-id="' + esc(c.id) + '" aria-pressed="' + (preset === key ? 'true' : 'false') + '">' + esc(label) + '</button>';
									};
									return '<div class="zora-nt-channel" data-nt-ch-wrap="' + esc(c.id) + '">' +
										'<div class="zora-compact-row">' +
											'<div class="zora-compact-main">' +
												'<span class="badge-pill ' + (c.enabled ? 'is-ok' : '') + '">' + esc(c.type) + '</span>' +
												(chName ? '<strong>' + esc(chName) + '</strong>' : '') +
												'<span class="zora-muted-note mono" title="' + esc(String(tgt)) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px;display:inline-block;vertical-align:bottom;">' + esc(String(tgt)) + '</span>' +
												'<span class="badge-pill is-xs" data-nt-route-lbl="' + esc(c.id) + '" style="flex-shrink:0;">' + esc(ntPresetLabel(preset)) + '</span>' +
											'</div>' +
											'<div class="zora-compact-actions">' +
												'<button type="button" class="btn-ghost" data-nt-test="' + esc(c.id) + '">' + esc(L('测试', 'Test')) + '</button>' +
												'<button type="button" class="btn-ghost" data-nt-route="' + esc(c.id) + '" aria-expanded="false">' + esc(L('分流', 'Route')) + '</button>' +
												'<button type="button" class="btn-ghost" data-nt-tog="' + esc(c.id) + '" data-nt-en="' + (c.enabled ? '0' : '1') + '">' + esc(c.enabled ? L('暂停', 'Pause') : L('启用', 'Enable')) + '</button>' +
												'<button type="button" class="btn-ghost is-danger-txt" data-nt-del="' + esc(c.id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
											'</div>' +
										'</div>' +
										'<div class="zora-collapse" data-nt-route-panel="' + esc(c.id) + '" aria-hidden="true" inert>' +
											'<div class="zora-collapse-inner">' +
												'<div class="zora-nt-route-panel">' +
													'<div class="zora-btn-row">' +
														presetBtn('all', L('全部', 'All')) +
														presetBtn('alerts', L('仅告警', 'Alerts only')) +
														presetBtn('digest', L('仅日报/摘要', 'Digest only')) +
													'</div>' +
													'<div class="zora-day-pills zora-toggle-group">' + evChecks + '</div>' +
													'<div class="zora-muted-note">' + esc(L('未选择则接收全部已开启事件；预设会立即保存到该渠道。', 'No selection receives all enabled events; presets save immediately for this channel.')) + '</div>' +
												'</div>' +
											'</div>' +
										'</div>' +
									'</div>';
								}).join('') : '<div class="zora-muted-note">' + esc(L('暂无通知渠道', 'No notification channels')) + '</div>') +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label" style="margin:0;">' + esc(L('全局推送事件', 'Global Alert Events')) + '</div>' +
								'<p class="zora-muted-note" style="margin:2px 0 8px;">' + esc(L('全局开关决定哪些事件允许推送；每个渠道可再用「分流」缩小范围。', 'Global switches gate events; use Route on each channel to narrow further.')) + '</p>' +
								'<div class="zora-day-pills zora-toggle-group" id="zora-nt-events">' +
									evNames.map(function(ev) {
										var on = evMap[ev] !== false;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-nt-ev="' + esc(ev) + '" aria-pressed="' + (on ? 'true' : 'false') + '"><span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span><span>' + esc(notifyEventLabels[ev] || ev) + '</span></button>';
									}).join('') +
								'</div>' +
								'<div class="zora-btn-row" style="margin-top:10px;">' +
									'<button type="button" class="btn-tactile is-primary" id="zora-nt-events-save">' + esc(L('保存事件开关', 'Save Events')) + '</button>' +
								'</div>' +
							'</div>' +
						'</div>' +
					'</article>' +

					'<article class="bento-card zora-set-card" id="zora-ad-set-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('自动直连', 'Auto-Direct')) + '</h2>' +
									'<span class="badge-pill ' + adModeCls + '" id="zora-ad-set-badge">' + esc(adModeTxt) + '</span>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('自动检测掉入兜底代理的域名，可直连的切到直连', 'Patrols fallback-proxied domains and routes reachable ones direct')) + '</p>' +
							'</div>' +
							'<button type="button" class="zora-switch" id="zora-ad-set-en" role="switch" aria-checked="' + String(adEnabled) + '"' + adDisAttr + '></button>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							adDepHtml +
							adAdapterHtml +
							adFailHtml +
							'<div class="zora-form-grid-2 zora-ad-set-grid">' +
								'<label class="zora-field"><span>' + esc(L('来源分组 (兜底代理)', 'Source Group (Fallback Proxy)')) + '</span><select class="zora-select" id="zora-ad-set-src"' + adDisAttr + '>' + adGroupOptsHtml(adGroups, adSrcGrp) + '</select></label>' +
								'<label class="zora-field"><span>' + esc(L('目标分组 (自动直连)', 'Target Group (Auto-Direct)')) + '</span><select class="zora-select" id="zora-ad-set-tgt"' + adDisAttr + '>' + adGroupOptsHtml(adGroups, adTgtGrp) + '</select></label>' +
								'<label class="zora-field"><span>' + esc(L('每日检查时间', 'Daily Check Hour')) + '</span><select class="zora-select tabular" id="zora-ad-set-hour"' + adDisAttr + '>' + adHourOpts + '</select></label>' +
								'<label class="zora-field"><span>' + esc(L('单次新探上限 (1–200)', 'Max New Probes (1–200)')) + '</span>' + zui.buildStepperHtml({ id: 'zora-ad-set-maxnew', min: 1, max: 200, step: 1, value: adMaxNew }) + '</label>' +
								'<label class="zora-field"><span>' + esc(L('疑似复测上限 (0–100)', 'Max Retests (0–100)')) + '</span>' + zui.buildStepperHtml({ id: 'zora-ad-set-retest', min: 0, max: 100, step: 1, value: adRetest }) + '</label>' +
								'<label class="zora-field"><span>' + esc(L('失败冷却 (天, 1–90)', 'Failure Cooldown (1–90d)')) + '</span>' + zui.buildStepperHtml({ id: 'zora-ad-set-retry', min: 1, max: 90, step: 1, value: adRetry }) + '</label>' +
								'<label class="zora-field"><span>' + esc(L('TLS 耗时阈值 (秒, 0.5–30)', 'TLS Threshold (0.5–30s)')) + '</span>' + zui.buildStepperHtml({ id: 'zora-ad-set-tls', min: 0.5, max: 30, step: 0.5, value: adTls }) + '</label>' +
								'<label class="zora-field"><span>' + esc(L('单次超时 (秒, 3–60)', 'Probe Timeout (3–60s)')) + '</span>' + zui.buildStepperHtml({ id: 'zora-ad-set-timeout', min: 3, max: 60, step: 1, value: adTimeout }) + '</label>' +
							'</div>' +
							'<div class="zora-ad-excl" id="zora-ad-excl-wrap">' +
								'<div class="zora-ad-excl-head">' +
									'<div class="zora-ad-excl-title">' +
										'<span class="zora-field-label">' + esc(L('排除域名', 'Excluded Domains')) + '</span>' +
										'<span class="badge-pill is-xs" id="zora-ad-excl-count">' + esc(adExclCountText()) + '</span>' +
									'</div>' +
									'<input type="search" class="zora-input zora-ad-excl-search" id="zora-ad-excl-search" placeholder="' + esc(L('搜索排除域名…', 'Search excluded domains…')) + '" aria-label="' + esc(L('搜索排除域名…', 'Search excluded domains…')) + '">' +
								'</div>' +
								'<div class="zora-ad-excl-add">' +
									'<input type="text" class="zora-input mono" id="zora-ad-excl-input" placeholder="example.com" aria-label="' + esc(L('要排除的域名', 'Domain to exclude')) + '"' + adDisAttr + '>' +
									'<button type="button" class="btn-tactile is-primary is-sm" id="zora-ad-excl-add-btn"' + adDisAttr + '>' + esc(L('添加', 'Add')) + '</button>' +
								'</div>' +
								'<div class="zora-ad-excl-list" id="zora-ad-excl-list" role="list">' + adExclTableHtml() + '</div>' +
								'<span class="zora-field-hint">' + esc(L('这些域名及其子域永远跳过自动直连探测', 'These domains and subdomains always skip auto-direct probing')) + '</span>' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-ad-set-save"' + adDisAttr + '>' + esc(L('保存配置', 'Save Config')) + '</button>' +
								'<button type="button" class="btn-ghost" id="zora-ad-set-dry"' + (adWritable ? '' : ' disabled') + ' title="' + esc(L('仅预览检测结果，不修改规则', 'Preview results only; no rule changes')) + '">' + esc(L('模拟检测', 'Preview')) + '</button>' +
								'<button type="button" class="btn-ghost" id="zora-ad-set-run"' + (adWritable ? '' : ' disabled') + '>' + esc(L('立即检查', 'Run Check')) + '</button>' +
								'<button type="button" class="btn-ghost" id="zora-ad-set-status" title="' + esc(L('重新检测代理内核与规则适配器挂载状态', 'Re-check proxy engine and rule adapter mount status')) + '">' + esc(L('刷新状态', 'Check Status')) + '</button>' +
							'</div>' +
							adLastRunHtml +
							adNotifyHtml +
						'</div>' +
					'</article>' +
				'</div>' +

				/* Right Column: Daily Digest + Alert Thresholds */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-dg-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('每日日报', 'Daily Digest')) + '</h2>' +
									'<button type="button" class="zora-switch" id="zora-dg-en" role="switch" aria-checked="' + (evMap.daily_report !== false ? 'true' : 'false') + '" title="' + esc(L('启用或停用每日日报事件', 'Enable or disable daily report event')) + '"></button>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('每天在设定整点推送昨日 24 小时汇总；零流量自动跳过', 'Sends yesterday\u2019s 24h digest at the configured hour; zero-traffic days are skipped')) + '</p>' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile" id="zora-dg-preview">' + esc(L('预览', 'Preview')) + '</button>' +
								'<button type="button" class="btn-tactile" id="zora-ac-test-report">' + esc(L('试发', 'Send Test')) + '</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<p class="zora-muted-note" style="margin:0;">' +
								esc(L('上次已发: ', 'Last sent: ')) + '<span class="mono">' + esc(lastReportDay || L('暂无', 'None')) + '</span>' +
							'</p>' +
							'<div class="zora-form-grid-2">' +
								'<label class="zora-field"><span>' + esc(L('发送时间 (次日 0–23 时)', 'Digest Hour (Next Day 0–23)')) + '</span><select class="zora-select tabular" id="zora-ac-hour">' + dgHourOpts + '</select></label>' +
								'<label class="zora-field"><span>' + esc(L('Top N 数量 (1–10)', 'Top N (1–10)')) + '</span>' + zui.buildStepperHtml({ id: 'zora-ac-top', min: 1, max: 10, step: 1, value: ac.report_top !== undefined ? ac.report_top : 3 }) + '</label>' +
							'</div>' +
							'<div class="zora-form-grid-2">' +
								'<div><div class="zora-field-label" style="margin-bottom:6px;">' + esc(L('消息格式', 'Message Format')) + '</div>' +
									'<div class="seg-control" id="zora-dg-format">' +
										'<button type="button" class="seg-btn' + (dgFormat === 'compact' ? ' is-active' : '') + '" data-dg-format="compact">' + esc(L('精简', 'Compact')) + '</button>' +
										'<button type="button" class="seg-btn' + (dgFormat === 'detailed' ? ' is-active' : '') + '" data-dg-format="detailed">' + esc(L('详细', 'Detailed')) + '</button>' +
									'</div>' +
								'</div>' +
								'<div><div class="zora-field-label" style="margin-bottom:6px;">' + esc(L('发送模式', 'Delivery Mode')) + '</div>' +
									'<div class="seg-control" id="zora-dg-mode">' +
										'<button type="button" class="seg-btn' + (dgMode === 'always' ? ' is-active' : '') + '" data-dg-mode="always">' + esc(L('每天发送', 'Always')) + '</button>' +
										'<button type="button" class="seg-btn' + (dgMode === 'anomaly_only' ? ' is-active' : '') + '" data-dg-mode="anomaly_only">' + esc(L('仅异常', 'Anomaly only')) + '</button>' +
									'</div>' +
								'</div>' +
							'</div>' +
							'<div>' +
								'<div class="zora-field-label" style="margin-bottom:6px;">' + esc(L('发送星期', 'Send Days')) + '</div>' +
								'<div class="zora-day-pills zora-toggle-group" id="zora-dg-days">' +
									dayLabels.map(function(dl, idx) {
										var on = dgDays.indexOf(idx + 1) >= 0;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-dg-day="' + (idx + 1) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(dl) + '</button>';
									}).join('') +
								'</div>' +
							'</div>' +
							'<div>' +
								'<div class="zora-field-label" style="margin-bottom:6px;">' + esc(L('包含内容模块', 'Content Sections')) + '</div>' +
								'<div class="zora-chip-toggles" id="zora-dg-sections">' +
									dgSecDefs.map(function(sec) {
										var on = dgSecOn(sec.k, sec.fb);
										return '<label class="zora-check-pill' + (on ? ' is-on' : '') + '"><input type="checkbox" data-dg-sec="' + esc(sec.k) + '" ' + (on ? 'checked' : '') + '><span>' + esc(sec.t) + '</span></label>';
									}).join('') +
								'</div>' +
							'</div>' +
							'<div class="zora-collapse" id="zora-dg-preview-box" aria-hidden="true" inert>' +
								'<div class="zora-collapse-inner">' +
									'<div class="zora-dg-preview-box">' +
										'<div class="zora-field-label" id="zora-dg-preview-title"></div>' +
										'<pre class="zora-dg-preview-body mono" id="zora-dg-preview-body"></pre>' +
										'<div class="zora-muted-note mono" id="zora-dg-preview-meta"></div>' +
									'</div>' +
								'</div>' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-dg-save">' + esc(L('保存日报设置', 'Save Digest Settings')) + '</button>' +
							'</div>' +
						'</div>' +
					'</article>' +

					'<article class="bento-card zora-set-card" id="zora-ac-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<h2 class="card-title">' + esc(L('系统告警阈值', 'Alert Thresholds')) + '</h2>' +
								'<p class="zora-card-desc">' + esc(L('Conntrack、可用内存、OOM 与 QoSmate 1:11 丢包的故障阈值', 'Fault thresholds for conntrack, free memory, OOM, and QoSmate 1:11 drops')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-form-grid-2">' +
								'<label class="zora-field"><span>' + esc(L('CT 阈值 (%)', 'Conntrack (%)')) + '</span><input type="number" class="zora-input" id="zora-ac-ct" min="20" max="99" value="' + esc(ac.ct_pct !== undefined ? ac.ct_pct : 80) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('可用内存 (MB)', 'Min Free Mem (MB)')) + '</span><input type="number" class="zora-input" id="zora-ac-mem" min="32" max="1500" value="' + esc(ac.mem_avail_mb !== undefined ? ac.mem_avail_mb : 200) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('冷却时间 (分)', 'Cooldown (min)')) + '</span><input type="number" class="zora-input" id="zora-ac-syscd" min="5" max="1440" value="' + esc(ac.sys_cooldown_min !== undefined ? ac.sys_cooldown_min : 30) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('1:11 丢包阈值', '1:11 Drop Min')) + '</span><input type="number" class="zora-input" id="zora-ac-qosdrop" min="1" max="1000" value="' + esc(ac.qos_rt_drop_min !== undefined ? ac.qos_rt_drop_min : 1) + '"></label>' +
							'</div>' +
							'<div class="zora-chip-toggles">' +
								'<label class="zora-check-pill' + (ac.oom_enabled !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-ac-oom" ' + (ac.oom_enabled !== false ? 'checked' : '') + '><span>' + esc(L('OOM 杀进程告警', 'OOM Kill Alert')) + '</span></label>' +
								'<label class="zora-check-pill' + (ac.qos_check_down !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-ac-qosdn" ' + (ac.qos_check_down !== false ? 'checked' : '') + '><span>' + esc(L('QoSmate 掉线检测', 'QoSmate Down Check')) + '</span></label>' +
								'<input type="hidden" id="zora-ac-qoscd" value="' + esc(ac.qos_cooldown_min !== undefined ? ac.qos_cooldown_min : 30) + '">' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-ac-save">' + esc(L('保存告警阈值', 'Save Thresholds')) + '</button>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +
			'</div>';
		this.bindNotifyEvents();

		/* Auto-Direct Exclude Domains searchable table */
		var adExclListEl = document.getElementById('zora-ad-excl-list');
		var adExclCountEl = document.getElementById('zora-ad-excl-count');
		var adExclSearchEl = document.getElementById('zora-ad-excl-search');
		var adExclInputEl = document.getElementById('zora-ad-excl-input');
		var adExclAddBtn = document.getElementById('zora-ad-excl-add-btn');
		var renderAdExclTable = function() {
			if (adExclListEl) adExclListEl.innerHTML = adExclTableHtml();
			if (adExclCountEl) adExclCountEl.textContent = adExclCountText();
		};
		var markAdExclDirty = function() {
			var sb = document.getElementById('zora-ad-set-save');
			if (sb) { sb.classList.add('is-dirty'); self.updateDirtyBar(); }
		};
		var addAdExclDomain = function(raw) {
			var clean = normalizeAdExclDomain(raw);
			if (!clean) { toast(L('请输入要排除的域名', 'Enter a domain to exclude'), 'warn'); return false; }
			if (!isValidAdExclDomain(clean)) { toast(L('域名格式无效（需包含点号，仅允许字母、数字、连字符）', 'Invalid domain (must contain a dot; letters, digits, hyphens only)'), 'warn'); return false; }
			if (adExclState.indexOf(clean) >= 0) { toast(L('该域名已在排除列表中: ' + clean, 'Domain already excluded: ' + clean), 'warn'); return false; }
			adExclState.push(clean);
			markAdExclDirty();
			renderAdExclTable();
			if (adExclInputEl) { adExclInputEl.value = ''; try { adExclInputEl.focus(); } catch (err) {} }
			toast(L('已添加排除域名: ' + clean, 'Excluded domain added: ' + clean), 'ok');
			return true;
		};
		if (adExclAddBtn) adExclAddBtn.addEventListener('click', function() { addAdExclDomain(adExclInputEl ? adExclInputEl.value : ''); });
		if (adExclInputEl) adExclInputEl.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') { ev.preventDefault(); addAdExclDomain(adExclInputEl.value); }
		});
		if (adExclSearchEl) adExclSearchEl.addEventListener('input', function() {
			adExclSearch = String(adExclSearchEl.value || '').trim().toLowerCase();
			renderAdExclTable();
		});
		if (adExclListEl) adExclListEl.addEventListener('click', function(ev) {
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-ad-excl-remove]') : null;
			if (!btn) return;
			var domName = btn.getAttribute('data-ad-excl-remove') || '';
			var idx = adExclState.indexOf(domName);
			if (idx < 0) return;
			adExclState.splice(idx, 1);
			markAdExclDirty();
			renderAdExclTable();
			toast(L('已移除排除域名: ' + domName, 'Excluded domain removed: ' + domName), 'ok');
		});

		/* Auto-Direct Settings handlers */
		if (zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(this.bodyEl);
		var adCardEl = document.getElementById('zora-ad-set-card');
		if (adCardEl && !adAvail) {
			adCardEl.querySelectorAll('.zora-ad-set-grid input, .zora-ad-set-grid select, .zora-ad-set-grid button').forEach(function(el) {
				el.disabled = true;
			});
		}
		var adSw = document.getElementById('zora-ad-set-en');
		var syncAutoDirectUi = function(nextAd) {
			if (!nextAd || typeof nextAd !== 'object') return;
			if (self.notifyData) self.notifyData.autodirect = nextAd;
			if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data) {
				self.ov.zwidgets.data.autodirect = nextAd;
			}
			var c = (nextAd.config && typeof nextAd.config === 'object') ? nextAd.config : nextAd;
			var enVal = (typeof c.enabled === 'boolean') ? c.enabled : !!nextAd.enabled;
			if (adSw) adSw.setAttribute('aria-checked', String(enVal));
			var setVal = function(id, v) {
				var el = document.getElementById(id);
				if (el && v != null) el.value = String(v);
			};
			var nextGroups = Array.isArray(nextAd.groups) ? nextAd.groups : adGroups;
			if (Array.isArray(nextAd.groups)) adGroups = nextAd.groups;
			var srcEl = document.getElementById('zora-ad-set-src');
			var tgtEl = document.getElementById('zora-ad-set-tgt');
			var nextSrc = (c.source_group != null && String(c.source_group).trim()) ? String(c.source_group).trim() : (srcEl && srcEl.value ? srcEl.value : adSrcGrp);
			var nextTgt = (c.target_group != null && String(c.target_group).trim()) ? String(c.target_group).trim() : (tgtEl && tgtEl.value ? tgtEl.value : adTgtGrp);
			if (srcEl) { srcEl.innerHTML = adGroupOptsHtml(nextGroups, nextSrc); srcEl.value = nextSrc; }
			if (tgtEl) { tgtEl.innerHTML = adGroupOptsHtml(nextGroups, nextTgt); tgtEl.value = nextTgt; }
			if (c.run_hour != null) setVal('zora-ad-set-hour', Math.floor(Number(c.run_hour)));
			else if (nextAd.run_hour != null) setVal('zora-ad-set-hour', Math.floor(Number(nextAd.run_hour)));
			if (c.max_new != null) setVal('zora-ad-set-maxnew', c.max_new);
			if (c.retest_max != null) setVal('zora-ad-set-retest', c.retest_max);
			if (c.retry_days != null) setVal('zora-ad-set-retry', c.retry_days);
			if (c.tls_max != null) setVal('zora-ad-set-tls', c.tls_max);
			if (c.probe_timeout != null) setVal('zora-ad-set-timeout', c.probe_timeout);
			var exList = Array.isArray(c.exclude) ? c.exclude : (Array.isArray(nextAd.exclude) ? nextAd.exclude : null);
			if (exList) {
				adExclState.length = 0;
				var exSeen = {};
				exList.forEach(function(x) {
					var clean = String(x || '').trim().toLowerCase();
					if (clean && !exSeen[clean]) { exSeen[clean] = true; adExclState.push(clean); }
				});
				if (typeof renderAdExclTable === 'function') renderAdExclTable();
			}
			var lr = (nextAd.last_run && typeof nextAd.last_run === 'object') ? nextAd.last_run : {};
			var failEl = document.getElementById('zora-ad-set-fail');
			if (failEl) {
				if (lr.status === 'failed') {
					failEl.hidden = false;
					failEl.innerHTML = buildAdFailInner(lr);
				} else {
					failEl.hidden = true;
					failEl.innerHTML = '';
				}
			}
			var sumEl = document.getElementById('zora-ad-set-summary');
			if (sumEl && (lr.updated || lr.members_count != null || lr.rejected_count != null)) {
				sumEl.hidden = false;
				sumEl.textContent =
					L('上次检查', 'Checked') + ': ' +
					(lr.updated ? fmtTime(lr.updated) : L('暂无记录', 'Never')) +
					' · ' + L('已直连 ' + (Number(lr.members_count) || 0) + ' 条', (Number(lr.members_count) || 0) + ' direct') +
					' · ' + L('已排除 ' + (Number(lr.rejected_count) || 0) + ' 条', (Number(lr.rejected_count) || 0) + ' rejected');
			}
		};
		var applyAutoDirectStatusUi = function(st) {
			if (!st || typeof st !== 'object') return null;
			var fields = pickAdStatusFields(st);
			var baseAd = (self.notifyData && self.notifyData.autodirect && typeof self.notifyData.autodirect === 'object') ? self.notifyData.autodirect : ad;
			var merged = Object.assign({}, baseAd, fields);
			if (st.available !== undefined) merged.available = !!st.available;
			else merged.available = !!(fields.writable || (fields.engine && fields.engine !== 'none') || baseAd.available);
			if (self.notifyData) self.notifyData.autodirect = merged;
			if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data) {
				self.ov.zwidgets.data.autodirect = Object.assign({}, self.ov.zwidgets.data.autodirect || {}, merged);
			}
			var info = computeAdStatus(merged);
			adAvail = info.avail;
			adWritable = info.writable;
			var badgeEl = document.getElementById('zora-ad-set-badge');
			if (badgeEl) {
				badgeEl.className = 'badge-pill' + (info.modeCls ? (' ' + info.modeCls) : '');
				badgeEl.textContent = info.modeTxt;
			}
			var depWrap = document.getElementById('zora-ad-set-dep-wrap');
			if (depWrap) {
				depWrap.innerHTML = info.depHtml;
				depWrap.hidden = !info.depHtml;
				if (info.depHtml && zwidgets && typeof zwidgets.bindDepGuideActions === 'function') {
					zwidgets.bindDepGuideActions(depWrap);
				}
			}
			var adapterEl = document.getElementById('zora-ad-set-adapter');
			if (adapterEl) {
				adapterEl.textContent = info.adapterTxt;
				adapterEl.hidden = !info.adapterTxt;
			}
			if (adSw) adSw.disabled = !info.avail;
			var saveEl = document.getElementById('zora-ad-set-save');
			if (saveEl) saveEl.disabled = !info.avail;
			var dryEl = document.getElementById('zora-ad-set-dry');
			if (dryEl) dryEl.disabled = !info.writable;
			var runEl = document.getElementById('zora-ad-set-run');
			if (runEl) runEl.disabled = !info.writable;
			if (self.ov && self.ov.zwidgets && typeof self.ov.zwidgets.updateAutoDirect === 'function') {
				self.ov.zwidgets.updateAutoDirect();
			}
			return info;
		};

		if (adSw) {
			var adSwBusy = false;
			adSw.addEventListener('click', function() {
				if (adSwBusy || !adAvail || adSw.disabled) return;
				var prev = adSw.getAttribute('aria-checked') === 'true';
				var next = !prev;
				adSwBusy = true;
				adSw.setAttribute('aria-checked', String(next));
				zrpc.callAutoDirectAct('set_enabled', next ? '1' : '0').then(function() {
					if (self.notifyData && self.notifyData.autodirect) {
						self.notifyData.autodirect.enabled = next;
						if (self.notifyData.autodirect.config) self.notifyData.autodirect.config.enabled = next;
					}
					if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data && self.ov.zwidgets.data.autodirect) {
						self.ov.zwidgets.data.autodirect.enabled = next;
					}
					toast(next ? L('已开启每日自动直连检查', 'Auto-Direct daily check enabled') : L('已关闭每日自动直连检查', 'Auto-Direct daily check disabled'), 'ok');
				}).catch(function(e) {
					adSw.setAttribute('aria-checked', String(prev));
					toast(e.message || L('切换失败', 'Toggle failed'), 'danger');
				}).finally(function() { adSwBusy = false; });
			});
		}

		var adSaveBtn = document.getElementById('zora-ad-set-save');
		if (adSaveBtn) {
			adSaveBtn.addEventListener('click', function() {
				if (!adAvail || adSaveBtn.disabled) return;
				var adSpecs = [
					{ id: 'zora-ad-set-hour',    key: 'run_hour',      min: 0,   max: 23,  intOnly: true,  label: L('每日检查时间', 'Daily Check Hour') },
					{ id: 'zora-ad-set-maxnew',  key: 'max_new',       min: 1,   max: 200, intOnly: true,  label: L('单次新探上限', 'Max New Probes') },
					{ id: 'zora-ad-set-retest',  key: 'retest_max',    min: 0,   max: 100, intOnly: true,  label: L('疑似复测上限', 'Max Retests') },
					{ id: 'zora-ad-set-retry',   key: 'retry_days',    min: 1,   max: 90,  intOnly: true,  label: L('失败冷却 (天)', 'Failure Cooldown') },
					{ id: 'zora-ad-set-tls',     key: 'tls_max',       min: 0.5, max: 30,  intOnly: false, label: L('TLS 耗时阈值', 'TLS Threshold') },
					{ id: 'zora-ad-set-timeout', key: 'probe_timeout', min: 3,   max: 60,  intOnly: true,  label: L('单次超时 (秒)', 'Probe Timeout') }
				];
				var srcEl = document.getElementById('zora-ad-set-src');
				var tgtEl = document.getElementById('zora-ad-set-tgt');
				var srcGrp = srcEl ? String(srcEl.value || '').trim() : adSrcGrp;
				var tgtGrp = tgtEl ? String(tgtEl.value || '').trim() : adTgtGrp;
				if (!srcGrp || srcGrp.length > 64 || /\s/.test(srcGrp)) {
					toast(L('来源分组名称无效（非空、不超过 64 字符、不含空白）', 'Invalid source group (non-empty, <= 64 chars, no whitespace)'), 'warn');
					if (srcEl) { try { srcEl.focus(); } catch (err) {} }
					return;
				}
				if (!tgtGrp || tgtGrp.length > 64 || /\s/.test(tgtGrp)) {
					toast(L('目标分组名称无效（非空、不超过 64 字符、不含空白）', 'Invalid target group (non-empty, <= 64 chars, no whitespace)'), 'warn');
					if (tgtEl) { try { tgtEl.focus(); } catch (err) {} }
					return;
				}
				var payload = {
					enabled: adSw ? (adSw.getAttribute('aria-checked') === 'true') : adEnabled,
					source_group: srcGrp,
					target_group: tgtGrp
				};
				for (var ai = 0; ai < adSpecs.length; ai++) {
					var sp = adSpecs[ai];
					var el = document.getElementById(sp.id);
					var raw = el ? String(el.value || '').trim() : '';
					var num = raw !== '' ? Number(raw) : NaN;
					if (!isFinite(num) || num < sp.min || num > sp.max) {
						toast(L(sp.label + ' 需在 ' + sp.min + '–' + sp.max + ' 范围内', sp.label + ' must be between ' + sp.min + ' and ' + sp.max), 'warn');
						if (el) { try { el.focus(); } catch (err) {} }
						return;
					}
					payload[sp.key] = sp.intOnly ? Math.round(num) : (Math.round(num * 10) / 10);
				}
				payload.exclude = adExclState.slice();

				adSaveBtn.disabled = true;
				zrpc.callAutoDirectAct('set_config', JSON.stringify(payload)).then(function() {
					adSaveBtn.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('自动直连配置已保存', 'Auto-Direct settings saved'), 'ok');
					return Promise.all([
						zrpc.callAutoDirectView().catch(function() { return null; }),
						zrpc.callAutoDirectStatus().catch(function() { return null; })
					]);
				}).then(function(pair) {
					var nextAd = pair && pair[0];
					var nextSt = pair && pair[1];
					if (nextAd && nextAd.success !== false) {
						if (nextSt && nextSt.success !== false) nextAd = Object.assign({}, nextAd, pickAdStatusFields(nextSt));
						syncAutoDirectUi(nextAd);
						applyAutoDirectStatusUi(nextAd);
					} else if (self.notifyData && self.notifyData.autodirect) {
						self.notifyData.autodirect.enabled = payload.enabled;
						self.notifyData.autodirect.run_hour = payload.run_hour;
						self.notifyData.autodirect.config = payload;
						if (nextSt && nextSt.success !== false) Object.assign(self.notifyData.autodirect, pickAdStatusFields(nextSt));
						syncAutoDirectUi(self.notifyData.autodirect);
						applyAutoDirectStatusUi(self.notifyData.autodirect);
					} else if (nextSt && nextSt.success !== false) {
						applyAutoDirectStatusUi(nextSt);
					}
				}).catch(function(e) {
					toast(e.message || L('保存自动直连配置失败', 'Failed to save Auto-Direct settings'), 'danger');
				}).finally(function() {
					adSaveBtn.disabled = !adAvail;
				});
			});
		}

		var adDryBtn = document.getElementById('zora-ad-set-dry');
		if (adDryBtn) {
			adDryBtn.addEventListener('click', function() {
				adDryBtn.disabled = true;
				zrpc.callAutoDirectAct('dry_run', '').then(function() {
					toast(L('已开始模拟检测，可在首页「自动直连」卡片查看结果', 'Preview started; check results in the Auto-Direct card on Overview'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('模拟检测失败', 'Preview failed'), 'danger');
				}).finally(function() {
					adDryBtn.disabled = false;
				});
			});
		}

		var adRunBtn = document.getElementById('zora-ad-set-run');
		if (adRunBtn) {
			adRunBtn.addEventListener('click', function() {
				adRunBtn.disabled = true;
				zrpc.callAutoDirectAct('run', '').then(function() {
					toast(L('已开始自动直连检查（后台运行）', 'Auto-Direct check started in background'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('启动检查失败', 'Failed to start check'), 'danger');
				}).finally(function() {
					adRunBtn.disabled = !adWritable;
				});
			});
		}

		var adStatusBtn = document.getElementById('zora-ad-set-status');
		if (adStatusBtn) {
			adStatusBtn.addEventListener('click', function() {
				adStatusBtn.disabled = true;
				zrpc.callAutoDirectStatus().then(function(st) {
					var info = applyAutoDirectStatusUi(st);
					toast(info ? info.modeTxt : L('已刷新规则适配器状态', 'Adapter status refreshed'), info && info.writable ? 'ok' : 'info');
				}).catch(function(e) {
					toast(e.message || L('刷新状态失败', 'Failed to refresh status'), 'danger');
				}).finally(function() {
					adStatusBtn.disabled = false;
				});
			});
		}

		var ntType = document.getElementById('zora-nt-type');
		var ntUrlWrap = document.getElementById('zora-nt-url-wrap');
		var ntTgWrap = document.getElementById('zora-nt-tg-wrap');
		if (ntType) {
			ntType.addEventListener('change', function() {
				var isTg = ntType.value === 'telegram';
				ntUrlWrap.hidden = isTg;
				ntTgWrap.hidden = !isTg;
			});
		}

		var ntAdd = document.getElementById('zora-nt-add');
		if (ntAdd) {
			ntAdd.addEventListener('click', function() {
				var type = ntType.value;
				var name = document.getElementById('zora-nt-name').value.trim();
				var url = document.getElementById('zora-nt-url').value.trim();
				var token = document.getElementById('zora-nt-token').value.trim();
				var chat = document.getElementById('zora-nt-chat').value.trim();
				ntAdd.disabled = true;
				zrpc.callNotifyAdd(type, name, url, token, chat).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加通知渠道', 'Notification channel added'), 'ok');
					self.renderNotify(true);
				}).catch(function(e) {
					ntAdd.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-nt-test]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callNotifyTest(btn.getAttribute('data-nt-test')).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('测试发送失败', 'Test failed'));
					toast(L('测试消息已发送', 'Test alert sent'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('发送失败', 'Send failed'), 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-tog]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyToggle(btn.getAttribute('data-nt-tog'), btn.getAttribute('data-nt-en')).then(function() {
					toast(L('已更新通知渠道状态', 'Channel status updated'), 'ok');
					self.renderNotify(true);
				}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyDel(btn.getAttribute('data-nt-del')).then(function() {
					toast(L('已删除通知渠道', 'Channel deleted'), 'ok');
					self.renderNotify(true);
				}).catch(function(e) { toast(e.message || L('删除失败', 'Delete failed'), 'danger'); });
			});
		});

		var dgEnSwitch = document.getElementById('zora-dg-en');
		var dailyEventBtn = self.bodyEl.querySelector('#zora-nt-events [data-nt-ev="daily_report"]');
		var syncDailyDigestToggle = function(on) {
			if (dgEnSwitch) dgEnSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
			if (dailyEventBtn) {
				dailyEventBtn.classList.toggle('is-on', !!on);
				dailyEventBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
			}
		};
		var collectGlobalEvents = function() {
			var picked = [];
			self.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev].is-on').forEach(function(b) {
				picked.push(b.getAttribute('data-nt-ev'));
			});
			return picked;
		};
		var getPersistedEventMap = function() {
			var src = (self.notifyData && self.notifyData.notify && self.notifyData.notify.events) || evMap || {};
			var out = {};
			evNames.forEach(function(ev) { out[ev] = src[ev] !== false; });
			return out;
		};
		var areEventsDirty = function() {
			var persisted = getPersistedEventMap();
			var picked = collectGlobalEvents();
			for (var i = 0; i < evNames.length; i++) {
				var ev = evNames[i];
				if ((picked.indexOf(ev) >= 0) !== persisted[ev]) return true;
			}
			return false;
		};
		var syncEventsDirty = function() {
			var evBtn = document.getElementById('zora-nt-events-save');
			if (evBtn) {
				evBtn.classList.toggle('is-dirty', areEventsDirty());
				self.updateDirtyBar();
			}
		};
		var updateLocalEventMap = function(picked) {
			evNames.forEach(function(ev) { evMap[ev] = picked.indexOf(ev) >= 0; });
			if (self.notifyData && self.notifyData.notify) {
				var em = self.notifyData.notify.events || {};
				evNames.forEach(function(ev) { em[ev] = evMap[ev]; });
				self.notifyData.notify.events = em;
			}
		};
		this.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var ev = btn.getAttribute('data-nt-ev');
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
				if (ev === 'daily_report' && dgEnSwitch) {
					dgEnSwitch.setAttribute('aria-checked', next ? 'true' : 'false');
				}
				syncEventsDirty();
			});
		});
		if (dgEnSwitch) {
			var dgEnBusy = false;
			dgEnSwitch.addEventListener('click', function() {
				if (dgEnBusy) return;
				var prev = dgEnSwitch.getAttribute('aria-checked') === 'true';
				var next = !prev;
				var prevChipOn = dailyEventBtn ? dailyEventBtn.classList.contains('is-on') : prev;
				// Merge ONLY the daily_report bit against persisted events so unsaved chips in #zora-nt-events are never auto-saved.
				var persisted = getPersistedEventMap();
				persisted.daily_report = next;
				var nextPersisted = evNames.filter(function(ev) { return persisted[ev]; });
				dgEnBusy = true;
				dgEnSwitch.disabled = true;
				syncDailyDigestToggle(next);
				zrpc.callNotifyEvents(nextPersisted.join(',')).then(function() {
					updateLocalEventMap(nextPersisted);
					syncEventsDirty();
					toast(next ? L('每日日报事件已开启', 'Daily report event enabled') : L('每日日报事件已关闭', 'Daily report event disabled'), 'ok');
				}).catch(function(e) {
					if (dgEnSwitch) dgEnSwitch.setAttribute('aria-checked', prev ? 'true' : 'false');
					if (dailyEventBtn) {
						dailyEventBtn.classList.toggle('is-on', prevChipOn);
						dailyEventBtn.setAttribute('aria-pressed', prevChipOn ? 'true' : 'false');
					}
					syncEventsDirty();
					toast((e && e.message) || L('保存事件开关失败', 'Failed to save events'), 'danger');
				}).finally(function() {
					dgEnBusy = false;
					dgEnSwitch.disabled = false;
				});
			});
		}

		var refreshAdNotifySummary = function() {
			var box = document.getElementById('zora-ad-notify-summary');
			if (!box) return;
			var em = (self.notifyData && self.notifyData.notify && self.notifyData.notify.events) || evMap;
			var secMap = (self.notifyData && self.notifyData.alertCfg && self.notifyData.alertCfg.report_sections) || dgSections;
			var bits = [];
			if (em.autodirect_change !== false) bits.push(L('变动即时', 'Changes'));
			if (em.autodirect_patrol === true) bits.push(L('自动直连完整摘要', 'Auto-Direct summary'));
			if (secMap.autodirect !== false) bits.push(L('并入日报', 'In digest'));
			var badge = box.querySelector('.badge-pill');
			if (badge) badge.textContent = bits.length ? bits.join(' + ') : L('已关闭', 'Off');
		};
		var ntEvSave = document.getElementById('zora-nt-events-save');
		if (ntEvSave) {
			ntEvSave.addEventListener('click', function() {
				var picked = collectGlobalEvents();
				ntEvSave.disabled = true;
				zrpc.callNotifyEvents(picked.join(',')).then(function() {
					updateLocalEventMap(picked);
					syncDailyDigestToggle(picked.indexOf('daily_report') >= 0);
					refreshAdNotifySummary();
					ntEvSave.classList.remove('is-dirty');
					self.updateDirtyBar();
					toast(L('全局事件开关已保存', 'Global alert events saved'), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('保存事件开关失败', 'Failed to save events'), 'danger');
				}).finally(function() {
					ntEvSave.disabled = false;
				});
			});
		}

		var updateChannelRouteUi = function(id, evs) {
			var sid = String(id);
			var wrap = self.bodyEl.querySelector('[data-nt-ch-wrap="' + sid + '"]');
			if (!wrap) return;
			var preset = ntPresetOf(evs);
			var lbl = wrap.querySelector('[data-nt-route-lbl]');
			if (lbl) lbl.textContent = ntPresetLabel(preset);
			wrap.querySelectorAll('[data-nt-preset]').forEach(function(b) {
				var on = b.getAttribute('data-nt-preset') === preset;
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			wrap.querySelectorAll('[data-nt-ch-ev]').forEach(function(b) {
				var ev = b.getAttribute('data-nt-ch-ev');
				var on = evs.length === 0 || evs.indexOf(ev) >= 0;
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			if (self.notifyData && self.notifyData.notify && self.notifyData.notify.channels) {
				self.notifyData.notify.channels.forEach(function(c) {
					if (String(c.id) === sid) c.events = evs.length ? evs.slice() : null;
				});
			}
		};

		this.bodyEl.querySelectorAll('[data-nt-route]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-nt-route');
				var panel = self.bodyEl.querySelector('[data-nt-route-panel="' + String(id) + '"]');
				if (!panel) return;
				var show = !panel.classList.contains('is-open');
				setCollapseOpen(panel, show);
				btn.setAttribute('aria-expanded', show ? 'true' : 'false');
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-nt-ch-id');
				var key = btn.getAttribute('data-nt-preset');
				var evs = key === 'all' ? [] : (key === 'alerts' ? NT_ALERT_EVENTS.slice() : NT_DIGEST_EVENTS.slice());
				btn.disabled = true;
				zrpc.callNotifyChannelSet(id, evs.length ? JSON.stringify(evs) : '').then(function() {
					updateChannelRouteUi(id, evs);
					toast(L('渠道分流已更新: ' + ntPresetLabel(key), 'Channel routing updated: ' + ntPresetLabel(key)), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('更新渠道分流失败', 'Failed to update channel routing'), 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-ch-ev]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-nt-ch-id');
				var wrap = self.bodyEl.querySelector('[data-nt-ch-wrap="' + String(id) + '"]');
				if (!wrap) return;
				var wasOn = btn.classList.contains('is-on');
				btn.classList.toggle('is-on', !wasOn);
				btn.setAttribute('aria-pressed', !wasOn ? 'true' : 'false');
				var picked = [];
				wrap.querySelectorAll('[data-nt-ch-ev].is-on').forEach(function(b) { picked.push(b.getAttribute('data-nt-ch-ev')); });
				var total = wrap.querySelectorAll('[data-nt-ch-ev]').length;
				if (picked.length === 0) {
					btn.classList.add('is-on');
					btn.setAttribute('aria-pressed', 'true');
					toast(L('至少保留一个事件；如需接收全部请选择「全部」预设', 'Keep at least one event; choose All preset to receive everything'), 'warn');
					return;
				}
				var allOn = picked.length === total;
				var payload = allOn ? '' : JSON.stringify(picked);
				zrpc.callNotifyChannelSet(id, payload).then(function() {
					updateChannelRouteUi(id, allOn ? [] : picked);
				}).catch(function(e) {
					btn.classList.toggle('is-on', wasOn);
					btn.setAttribute('aria-pressed', wasOn ? 'true' : 'false');
					toast((e && e.message) || L('更新渠道分流失败', 'Failed to update channel routing'), 'danger');
				});
			});
		});

		this.bodyEl.querySelectorAll('.zora-check-pill input[type="checkbox"]').forEach(function(cb) {
			cb.addEventListener('change', function() {
				var lbl = cb.closest ? cb.closest('label') : null;
				if (lbl) lbl.classList.toggle('is-on', !!cb.checked);
			});
		});

		var markDigestDirty = function() {
			var dgBtn = document.getElementById('zora-dg-save');
			if (dgBtn && !dgBtn.disabled) { dgBtn.classList.add('is-dirty'); self.updateDirtyBar(); }
		};
		this.bodyEl.querySelectorAll('#zora-dg-format [data-dg-format], #zora-dg-mode [data-dg-mode]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var parent = btn.parentNode;
				if (!parent) return;
				parent.querySelectorAll('.seg-btn').forEach(function(b) { b.classList.remove('is-active'); });
				btn.classList.add('is-active');
				markDigestDirty();
			});
		});

		this.bodyEl.querySelectorAll('#zora-dg-days [data-dg-day]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
				markDigestDirty();
			});
		});

		var acVal = function(id, fb) {
			var el = document.getElementById(id);
			return (el && String(el.value || '') !== '') ? String(el.value) : String(fb);
		};
		var acChk = function(id) {
			var el = document.getElementById(id);
			return (el && el.checked) ? '1' : '0';
		};
		var collectThresholdFields = function() {
			return [
				acVal('zora-ac-ct', ac.ct_pct !== undefined ? ac.ct_pct : 80),
				acVal('zora-ac-mem', ac.mem_avail_mb !== undefined ? ac.mem_avail_mb : 200),
				acChk('zora-ac-oom'),
				acVal('zora-ac-syscd', ac.sys_cooldown_min !== undefined ? ac.sys_cooldown_min : 30),
				acChk('zora-ac-qosdn'),
				acVal('zora-ac-qosdrop', ac.qos_rt_drop_min !== undefined ? ac.qos_rt_drop_min : 1),
				acVal('zora-ac-qoscd', ac.qos_cooldown_min !== undefined ? ac.qos_cooldown_min : 30)
			];
		};
		var collectDigestHourTop = function() {
			return [
				acVal('zora-ac-hour', ac.report_hour !== undefined ? ac.report_hour : 8),
				acVal('zora-ac-top', ac.report_top !== undefined ? ac.report_top : 3)
			];
		};
		var collectReportOpts = function() {
			var days = [];
			self.bodyEl.querySelectorAll('#zora-dg-days [data-dg-day].is-on').forEach(function(b) {
				days.push(Number(b.getAttribute('data-dg-day')));
			});
			if (!days.length) days = [1, 2, 3, 4, 5, 6, 7];
			days.sort(function(a, b) { return a - b; });
			var modeBtn = self.bodyEl.querySelector('#zora-dg-mode .seg-btn.is-active');
			var formatBtn = self.bodyEl.querySelector('#zora-dg-format .seg-btn.is-active');
			var sections = {};
			self.bodyEl.querySelectorAll('#zora-dg-sections [data-dg-sec]').forEach(function(cb) {
				sections[cb.getAttribute('data-dg-sec')] = !!cb.checked;
			});
			var topN = Number(acVal('zora-ac-top', ac.report_top !== undefined ? ac.report_top : 3));
			if (!isFinite(topN)) topN = 3;
			topN = Math.max(1, Math.min(10, Math.round(topN)));
			return {
				report_days: days,
				report_mode: modeBtn ? modeBtn.getAttribute('data-dg-mode') : dgMode,
				report_format: formatBtn ? formatBtn.getAttribute('data-dg-format') : dgFormat,
				report_top: topN,
				report_sections: sections
			};
		};

		var acSave = document.getElementById('zora-ac-save');
		if (acSave) {
			acSave.addEventListener('click', function() {
				acSave.disabled = true;
				var fields = collectThresholdFields();
				var args = ['', ''].concat(fields);
				zrpc.callAlertCfgSet.apply(null, args).then(function() {
					if (self.notifyData) {
						var cur = self.notifyData.alertCfg || (self.notifyData.alertCfg = {});
						cur.ct_pct = Number(fields[0]);
						cur.mem_avail_mb = Number(fields[1]);
						cur.oom_enabled = fields[2] === '1';
						cur.sys_cooldown_min = Number(fields[3]);
						cur.qos_check_down = fields[4] === '1';
						cur.qos_rt_drop_min = Number(fields[5]);
						cur.qos_cooldown_min = Number(fields[6]);
					}
					acSave.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('告警阈值已保存', 'Alert thresholds saved'), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('保存失败', 'Save failed'), 'danger');
				}).finally(function() {
					acSave.disabled = false;
				});
			});
		}

		var dgSave = document.getElementById('zora-dg-save');
		if (dgSave) {
			dgSave.addEventListener('click', function() {
				dgSave.disabled = true;
				var ht = collectDigestHourTop();
				var ropts = collectReportOpts();
				var args = ht.concat(['', '', '', '', '', '', '']);
				args.push(JSON.stringify(ropts));
				zrpc.callAlertCfgSet.apply(null, args).then(function() {
					if (self.notifyData) {
						var cur = self.notifyData.alertCfg || (self.notifyData.alertCfg = {});
						cur.report_hour = Number(ht[0]);
						cur.report_top = ropts.report_top;
						cur.report_days = ropts.report_days;
						cur.report_mode = ropts.report_mode;
						cur.report_format = ropts.report_format;
						cur.report_sections = ropts.report_sections;
					}
					refreshAdNotifySummary();
					dgSave.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('每日日报设置已保存', 'Daily Digest settings saved'), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('保存失败', 'Save failed'), 'danger');
				}).finally(function() {
					dgSave.disabled = false;
				});
			});
		}

		var doPreview = function(btn) {
			var box = document.getElementById('zora-dg-preview-box');
			var titleEl = document.getElementById('zora-dg-preview-title');
			var bodyEl = document.getElementById('zora-dg-preview-body');
			var metaEl = document.getElementById('zora-dg-preview-meta');
			setCollapseOpen(box, true);
			if (titleEl) titleEl.textContent = L('正在生成预览…', 'Building preview...');
			if (bodyEl) bodyEl.textContent = '';
			if (metaEl) metaEl.textContent = '';
			if (btn) btn.disabled = true;
			zrpc.callDailyReportPreview(JSON.stringify(collectReportOpts())).then(function(res) {
				if (!res || res.success === false) throw new Error((res && res.error) || L('预览失败', 'Preview failed'));
				if (titleEl) titleEl.textContent = res.title || '';
				if (bodyEl) bodyEl.textContent = res.body || '';
				if (metaEl) {
					var m = res.meta || {};
					var parts = [];
					if (m.day || res.day) parts.push(L('日期: ', 'Day: ') + (m.day || res.day));
					if (m.format) parts.push(L('格式: ', 'Format: ') + m.format);
					parts.push(L('仅预览，未发送', 'Preview only, not sent'));
					metaEl.textContent = parts.join(' · ');
				}
			}).catch(function(e) {
				if (titleEl) titleEl.textContent = '';
				if (bodyEl) bodyEl.textContent = '';
				toast((e && e.message) || L('预览失败', 'Preview failed'), 'danger');
			}).finally(function() { if (btn) btn.disabled = false; });
		};
		var dgPreviewBtn = document.getElementById('zora-dg-preview');
		if (dgPreviewBtn) dgPreviewBtn.addEventListener('click', function() { doPreview(dgPreviewBtn); });

		var acTestReport = document.getElementById('zora-ac-test-report');
		if (acTestReport) {
			acTestReport.addEventListener('click', function() {
				acTestReport.disabled = true;
				zrpc.callDailyReportTest().then(function(res) {
					var sent = Number(res && res.sent) || 0;
					var label = (res && (res.title || res.day)) || '';
					if (sent > 0) {
						toast(L('已推送 ', 'Sent ') + label + L('（' + sent + ' 个渠道）', ' (' + sent + ' channel' + (sent === 1 ? '' : 's') + ')'), 'ok');
					} else {
						toast(L('已生成 ', 'Generated ') + label + L('，但未推送到任何渠道（请检查通知渠道或「每日流量日报」事件开关）', ', but 0 channels delivered (check enabled channels or Daily Report event toggle)'), 'warn');
					}
				}).catch(function(e) {
					toast((e && e.message) || L('试发日报失败', 'Test digest failed'), 'danger');
				}).then(function() {
					acTestReport.disabled = false;
				});
			});
		}
	},

	/* ======================================================================
	   SECTION 7: SYSTEM (UPDATES, SELF-CHECK, MODULES, STORAGE, BACKUP)
	   ====================================================================== */
	renderSystem: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		var updPromise = safeCall(callUpdateCheck('0'));
		Promise.all([
			safeCall(zrpc.callSelfCheck()),
			safeCall(callStorageStatus()),
			safeCall(zrpc.callFeaturesGet ? zrpc.callFeaturesGet() : Promise.resolve({})),
			safeCall(zrpc.callCapabilities()),
			safeCall(typeof zrpc.callSysHealth === 'function' ? zrpc.callSysHealth() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'system') return;
			if (res[3] && typeof res[3] === 'object') self.caps = res[3];
			self.sysData = {
				update: (self.sysData && self.sysData.update) || { current: self.currentVersion || '4.4.0' },
				selfcheck: res[0] || {},
				storage: res[1] || null,
				featuresData: res[2] || {},
				health: res[4] || {}
			};
			self.paintPreservingScroll(silent, function() { self.paintSystem(); });
			updPromise.then(function(upd) {
				if (!upd || typeof upd !== 'object') return;
				if (upd.current) {
					self.currentVersion = String(upd.current);
					var sub = self.byId('zora-settings-sub');
					if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
				}
				if (self.sysData) self.sysData.update = upd;
				if (self.section === 'system' && self.bodyEl) {
					self.updateSystemUpdateCard(upd);
				}
			});
		});
	},

	updateSystemUpdateCard: function(upd) {
		if (!upd || typeof upd !== 'object') return;
		var verEl = this.byId('zora-upd-cur-ver');
		if (verEl && upd.current) verEl.textContent = 'v' + upd.current;
		var badgeEl = this.byId('zora-upd-badge');
		if (badgeEl) {
			var b = this.renderUpdateStatusBadge(upd);
			badgeEl.className = 'badge-pill' + (b.cls ? (' ' + b.cls) : '');
			badgeEl.textContent = b.text;
		}
		var canUpdate = !!(upd.has_update && upd.latest);
		var applyBtn = this.byId('zora-upd-apply');
		if (applyBtn) {
			applyBtn.disabled = !canUpdate;
			applyBtn.dataset.version = upd.latest ? String(upd.latest) : '';
		}
		var checkedEl = this.byId('zora-upd-checked');
		if (checkedEl) {
			checkedEl.textContent = L('上次检查', 'Last checked') + ': ' + (upd.checked_at ? fmtTime(upd.checked_at) : L('从未', 'Never')) +
				(canUpdate ? (' · ' + L('最新', 'Latest') + ': v' + upd.latest) : '');
		}
	},

	buildStorageParts: function(st) {
		var items = (st && Array.isArray(st.items)) ? st.items : null;
		if (!items) {
			return {
				summary: L('暂不可用', 'Unavailable'),
				listHtml: '<div class="zora-muted-note">' + esc(L('当前固件暂不支持存储占用统计查询', 'Storage usage breakdown is unavailable on this firmware')) + '</div>'
			};
		}
		var calcFlash = 0;
		var calcTmpfs = 0;
		var getLocKind = function(it) {
			if (!it) return 'flash';
			var loc = String(it.location || it.storage || it.medium || '').toLowerCase();
			if (loc === 'flash+tmpfs' || loc === 'hybrid') return 'hybrid';
			if (it.is_tmpfs === true || it.tmpfs === true || loc === 'tmpfs' || loc === 'ram' || loc === 'memory') return 'tmpfs';
			if (typeof it.path === 'string' && it.path.indexOf('/tmp/') === 0) return 'tmpfs';
			return 'flash';
		};
		items.forEach(function(it) {
			if (!it) return;
			if (it.flash_bytes != null || it.tmpfs_bytes != null) {
				calcFlash += Number(it.flash_bytes || 0) || 0;
				calcTmpfs += Number(it.tmpfs_bytes || 0) || 0;
				return;
			}
			var b = Number(it.bytes != null ? it.bytes : (it.size || 0)) || 0;
			if (getLocKind(it) === 'tmpfs') calcTmpfs += b;
			else calcFlash += b;
		});
		var flashTotal = (st.flash_total_bytes != null) ? (Number(st.flash_total_bytes) || 0)
			: ((st.flash_bytes != null) ? (Number(st.flash_bytes) || 0) : calcFlash);
		var tmpfsTotal = (st.tmpfs_total_bytes != null) ? (Number(st.tmpfs_total_bytes) || 0)
			: ((st.tmpfs_bytes != null) ? (Number(st.tmpfs_bytes) || 0) : ((st.ram_bytes != null) ? (Number(st.ram_bytes) || 0) : calcTmpfs));
		var summary = L('闪存 ', 'Flash ') + fmtBytes(flashTotal) + ' · ' + L('内存 ', 'RAM ') + fmtBytes(tmpfsTotal);

		if (!items.length) {
			return {
				summary: summary,
				listHtml: '<div class="zora-muted-note">' + esc(L('当前暂无可清理的存储项', 'No storage data items found')) + '</div>'
			};
		}

		var isEn = zi18n.isEn();
		var localizeRetention = function(raw) {
			var s = String(raw || '').trim();
			if (!s || isEn) return s;
			if (/^obsolete$/i.test(s)) return '旧版遗留';
			return s
				.replace(/^(\d+)d\s+rolling$/i, '滚动保留 $1 天')
				.replace(/^(\d+)d\s+daily\s*\+\s*total$/i, '$1 天日明细 + 累计')
				.replace(/^rolling\s*(≤\s*\d+\s*KB)$/i, '滚动 $1')
				.replace(/(\d+)d\s+hourly\s*\+\s*(\d+)\s+recent/i, '$1 天小时统计 + $2 条近期')
				.replace(/(\d+)h\s+slots/i, '$1h 时段')
				.replace(/(\d+)\s+events/i, '$1 条事件')
				.replace(/(\d+)d\s+offline/i, '$1 天离线')
				.replace(/(\d+)\s+rows\b/gi, '$1 条')
				.replace(/\brows\b/gi, '条')
				.replace(/\blines\b/gi, '条');
		};
		var rowsHtml = items.map(function(it) {
			var target = String(it.id || it.target || it.key || '');
			var meta = getStorageItemMeta(target);
			var rawLabel = isEn
				? (it.label_en || it.name_en || it.label || it.name || '')
				: (it.label_zh || it.name_zh || it.label || it.name || '');
			var name = (meta && meta.name) || rawLabel || target || '-';
			var locKind = getLocKind(it);
			var isTmpfs = (locKind === 'tmpfs');
			var locLabel = locKind === 'tmpfs' ? L('内存', 'RAM') : (locKind === 'hybrid' ? L('闪存+内存', 'Flash+RAM') : L('闪存', 'Flash'));
			var descSub = (meta && meta.desc) || (isEn ? (it.desc_en || it.desc || '') : (it.desc_zh || it.desc || ''));
			var rawRet = isEn ? (it.retention_en || it.retention || '') : (it.retention_zh || it.retention || '');
			var retTag = localizeRetention(rawRet);
			var rowTag = '';
			if (it.rows != null && isFinite(Number(it.rows))) {
				var rCnt = fmtNum(Number(it.rows));
				var rMax = (it.max_rows != null && isFinite(Number(it.max_rows))) ? (' / ' + fmtNum(Number(it.max_rows))) : '';
				rowTag = rCnt + rMax + L(' 条', ' rows');
			}
			var metaTag = rowTag && retTag && retTag.indexOf(String(it.rows)) === -1 ? (rowTag + ' · ' + retTag) : (rowTag || retTag);
			var sub = descSub || metaTag;
			var sz = Number(it.bytes != null ? it.bytes : (it.size || 0)) || 0;
			var pathTip = it.path ? String(it.path) : (Array.isArray(it.files) && it.files.length ? it.files.map(function(f) { return typeof f === 'string' ? f : (f && f.path ? f.path : ''); }).filter(Boolean).join(', ') : '');
			var canClean = it.cleanable !== false && !!target;
			return '<div class="zora-storage-row"' + (pathTip ? (' title="' + esc(pathTip) + '"') : '') + '>' +
				'<div class="zora-storage-info">' +
					'<div class="zora-storage-head">' +
						'<span class="zora-storage-name">' + esc(name) + '</span>' +
						'<span class="zora-storage-loc' + (isTmpfs ? ' is-tmpfs' : '') + '">' + esc(locLabel) + '</span>' +
						(metaTag && descSub ? '<span class="zora-muted-note mono" style="font-size:11px;">' + esc(metaTag) + '</span>' : '') +
					'</div>' +
					(sub ? '<span class="zora-storage-sub">' + esc(sub) + '</span>' : '') +
				'</div>' +
				'<div class="zora-storage-right">' +
					'<span class="zora-storage-size">' + esc(fmtBytes(sz)) + '</span>' +
					'<button type="button" class="btn-ghost is-xs is-danger-txt" data-st-clean="' + esc(target) + '" data-st-name="' + esc(name) + '"' + (canClean ? '' : ' disabled') + '>' + esc(L('清理', 'Clear')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('');

		return {
			summary: summary,
			listHtml: '<div class="zora-storage-list">' + rowsHtml + '</div>'
		};
	},

	bindStorageHandlers: function() {
		var self = this;
		var wrap = document.getElementById('zora-storage-body');
		if (!wrap) return;
		wrap.querySelectorAll('[data-st-clean]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var target = btn.getAttribute('data-st-clean') || '';
				var label = btn.getAttribute('data-st-name') || target;
				if (!target) return;
				zConfirm(L('确认清理「' + label + '」存储数据？此操作不可撤销，不会影响任何配置与规则。', 'Clear stored data for "' + label + '"? This cannot be undone; configs and rules are preserved.'), {
					title: L('清理存储数据', 'Clear Stored Data'),
					confirmText: L('确认清理', 'Clear'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return callStorageClean(target).then(function() {
						toast(L('已清理「' + label + '」', 'Cleared "' + label + '"'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('清理失败', 'Cleanup failed'), 'danger');
					});
				});
			});
		});
	},

	refreshStorageCard: function() {
		var self = this;
		return safeCall(callStorageStatus()).then(function(st) {
			if (self.section !== 'system') return;
			if (self.sysData) self.sysData.storage = st || null;
			var parts = self.buildStorageParts(st || null);
			var sumEl = document.getElementById('zora-storage-summary');
			var bodyEl = document.getElementById('zora-storage-body');
			if (sumEl) sumEl.textContent = parts.summary;
			if (bodyEl) {
				bodyEl.innerHTML = parts.listHtml;
				self.bindStorageHandlers();
			}
			if (typeof self._syncTs1mEst === 'function') self._syncTs1mEst();
		});
	},

	buildGeoipCardInner: function(g) {
		g = (g && typeof g === 'object') ? g : {};
		var v4 = (g.v4 && typeof g.v4 === 'object') ? g.v4 : {};
		var v6 = (g.v6 && typeof g.v6 === 'object') ? g.v6 : {};
		var slotMeta = function(slot, defTarget) {
			var path = String((slot && slot.path) || '').trim();
			var rawSrc = String((slot && slot.source) || '').toLowerCase();
			var active = !!(slot && (slot.active === true || slot.ready === true || slot.installed === true || (slot.active !== false && path && rawSrc !== 'none' && rawSrc !== 'missing')));
			var managed = !!(slot && (slot.managed === true || slot.deletable === true || slot.managed_exists === true || rawSrc === 'managed' || rawSrc === 'downloaded' || (path && path.indexOf('/etc/zora/ipdb/') === 0)));
			var size = Number((slot && (slot.size != null ? slot.size : slot.bytes)) || 0) || 0;
			var delTarget = String((slot && (slot.managed_target || slot.del_target || slot.target)) || defTarget);
			var badge, tone, shortSum;
			if (!active) {
				badge = L('未安装', 'Not Installed'); tone = ''; shortSum = L('未安装', 'Not Installed');
			} else if (rawSrc === 'custom') {
				badge = L('自定义', 'Custom'); tone = 'is-accent'; shortSum = L('自定义', 'Custom');
			} else if (managed || rawSrc === 'downloaded' || rawSrc === 'managed' || rawSrc === 'zora') {
				badge = L('已下载', 'Downloaded'); tone = 'is-ok'; shortSum = L('已就绪', 'Ready'); managed = true;
			} else {
				badge = L('本机复用', 'Reused'); tone = 'is-ok'; shortSum = L('本机复用', 'Reused');
			}
			return { active: active, path: path, size: size, managed: managed, delTarget: delTarget, badge: badge, tone: tone, shortSum: shortSum };
		};
		var m4 = slotMeta(v4, 'v4'), m6 = slotMeta(v6, 'v6');
		var sumText = 'IPv4 ' + m4.shortSum + ' · IPv6 ' + m6.shortSum;
		var sumCls = (m4.active && m6.active) ? 'is-ok' : ((m4.active || m6.active) ? 'is-accent' : 'is-warn');

		var dl = (g.download && typeof g.download === 'object') ? g.download : {};
		var dlState = String(dl.state || 'idle').toLowerCase();
		var isDownloading = dlState === 'downloading';
		var dlBannerHtml = '';
		if (isDownloading) {
			var dlLabel = String(dl.name || dl.id || dl.target || dl.url || 'GeoIP').trim();
			var dlExtra = [];
			if (dl.progress != null && isFinite(Number(dl.progress))) dlExtra.push(Math.round(Number(dl.progress)) + '%');
			if (Number(dl.bytes) > 0) dlExtra.push(fmtBytes(Number(dl.bytes)));
			if (dl.message) dlExtra.push(String(dl.message));
			dlBannerHtml = '<div id="zora-geoip-dl-banner" style="padding:8px 11px;border-radius:10px;background:var(--accent-soft);color:var(--accent-bright);font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
				'<span class="spinning" style="display:inline-block;"></span>' +
				'<span>' + esc(L('正在下载 ', 'Downloading ') + dlLabel + (dlExtra.length ? (' · ' + dlExtra.join(' · ')) : '…')) + '</span>' +
			'</div>';
		} else if (dlState === 'error' && (dl.error || dl.message)) {
			dlBannerHtml = '<div id="zora-geoip-dl-banner" style="padding:8px 11px;border-radius:10px;background:var(--danger-soft);color:var(--danger);font-size:12.5px;">' +
				esc(L('上次下载失败：', 'Last download failed: ') + String(dl.error || dl.message)) +
			'</div>';
		}

		var renderSlotRow = function(lbl, m) {
			return '<div class="zora-storage-row">' +
				'<div class="zora-storage-info">' +
					'<div class="zora-storage-head">' +
						'<span class="zora-storage-name">' + esc(lbl) + '</span>' +
						dom.badge(m.badge, m.tone) +
					'</div>' +
					(m.path
						? '<span class="zora-storage-sub mono" style="overflow-wrap:anywhere;">' + esc(m.path) + '</span>'
						: '<span class="zora-storage-sub">' + esc(L('未检测到离线库，可从下方一键下载或指定自定义路径', 'No database detected — download a preset below or set a custom path')) + '</span>') +
				'</div>' +
				'<div class="zora-storage-right">' +
					'<span class="zora-storage-size">' + esc(m.size > 0 ? fmtBytes(m.size) : '-') + '</span>' +
					(m.managed ? '<button type="button" class="btn-ghost is-xs is-danger-txt" data-geoip-del="' + esc(m.delTarget) + '" data-geoip-del-lbl="' + esc(lbl) + '">' + esc(L('删除', 'Delete')) + '</button>' : '') +
				'</div>' +
			'</div>';
		};

		var freeTxt = '';
		if (g.overlay_free_bytes != null && isFinite(Number(g.overlay_free_bytes))) freeTxt = fmtBytes(Number(g.overlay_free_bytes));
		else if (g.free_bytes != null && isFinite(Number(g.free_bytes))) freeTxt = fmtBytes(Number(g.free_bytes));
		else if (g.overlay_free_kb != null && isFinite(Number(g.overlay_free_kb))) freeTxt = fmtBytes(Number(g.overlay_free_kb) * 1024);
		else if (g.overlay_free_mb != null && isFinite(Number(g.overlay_free_mb))) freeTxt = Number(g.overlay_free_mb).toFixed(1) + ' MB';
		else if (g.free_mb != null && isFinite(Number(g.free_mb))) freeTxt = Number(g.free_mb).toFixed(1) + ' MB';
		else if (typeof g.overlay_free === 'string' && g.overlay_free.trim()) freeTxt = g.overlay_free.trim();

		var presets = asArr(g.presets);
		var presetsHtml = '';
		if (presets.length) {
			presetsHtml =
				'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
					'<span class="zora-field-label" style="margin:0;">' + esc(L('按需一键下载预设库', 'Optional 1-Click Download Presets')) + '</span>' +
					(freeTxt ? '<span class="zora-muted-note mono tabular">' + esc(L('/overlay 可用 ', '/overlay free ') + freeTxt) + '</span>' : '') +
				'</div>' +
				'<div class="zora-list-stack">' +
					presets.map(function(p) {
						var pTarget = String(p.del_target || p.target || ((String(p.id || '').toLowerCase().indexOf('v6') !== -1 || p.version === 6 || p.version === 'v6') ? 'v6' : 'v4'));
						var slotM = pTarget === 'v6' ? m6 : m4;
						var pInst = (p.installed !== undefined) ? !!p.installed : ((p.downloaded !== undefined) ? !!p.downloaded : !!slotM.managed);
						var pName = L(p.name_zh || p.name || p.label || p.id || '', p.name_en || p.name || p.label || p.id || '');
						var pDescRaw = L(p.desc_zh || p.desc || '', p.desc_en || p.desc || '');
						var descSizeMatch = pDescRaw.match(/~?\d+(?:\.\d+)?\s*[KMGT]?B\b/i);
						var pSize = p.size_hint || (descSizeMatch ? descSizeMatch[0] : (p.size_mb != null ? ('~' + p.size_mb + ' MB') : (p.approx_mb != null ? ('~' + p.approx_mb + ' MB') : (Number(p.size_bytes || p.size) > 0 ? ('~' + fmtBytes(Number(p.size_bytes || p.size))) : ''))));
						var pDesc = descSizeMatch
							? pDescRaw.replace(/\s*[，,]\s*~?\d+(?:\.\d+)?\s*[KMGT]?B\b/i, '').replace(/\s*~?\d+(?:\.\d+)?\s*[KMGT]?B\s*(?:[·•]\s*)?/i, '').trim()
							: pDescRaw;
						return '<div class="zora-compact-row">' +
							'<div class="zora-compact-main">' +
								'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><strong>' + esc(pName) + '</strong>' + (pSize ? dom.badge(pSize, 'tabular') : '') + '</div>' +
								(pDesc ? '<span class="zora-muted-note">' + esc(pDesc) + '</span>' : '') +
							'</div>' +
							'<div class="zora-compact-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
								(pInst
									? (dom.badge(L('已下载', 'Downloaded'), 'is-ok') + actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-geoip-del': pTarget, 'data-geoip-del-lbl': pName || pTarget }))
									: actBtn('+ ' + L('下载', 'Download'), 'micro-pill is-live', { 'data-geoip-dl': p.id, disabled: isDownloading })) +
							'</div>' +
						'</div>';
					}).join('') +
				'</div>';
		}

		var cfg = (g.config && typeof g.config === 'object') ? g.config : ((g.custom && typeof g.custom === 'object') ? g.custom : {});
		var v4Override = String(cfg.v4_path != null ? cfg.v4_path : (g.custom_v4_path != null ? g.custom_v4_path : (v4.custom_path != null ? v4.custom_path : '')) || '');
		var v6Override = String(cfg.v6_path != null ? cfg.v6_path : (g.custom_v6_path != null ? g.custom_v6_path : (v6.custom_path != null ? v6.custom_path : '')) || '');

		var advHtml =
			'<details class="zora-ep-ref" id="zora-geoip-adv" style="margin-top:0;">' +
				'<summary class="zora-ep-ref-sum">' +
					'<span>' + esc(L('高级与自定义 (.xdb URL / 本地路径)', 'Advanced & Custom (.xdb URL / Local Paths)')) + '</span>' +
					'<span class="zora-ep-ref-chev"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg></span>' +
				'</summary>' +
				'<div class="zora-ep-ref-body" style="padding-top:10px;gap:12px;">' +
					'<div style="display:flex;flex-direction:column;gap:6px;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('自定义 .xdb URL 下载', 'Download from Custom .xdb URL')) + '</span>' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input mono" id="zora-geoip-custom-url" placeholder="https://example.com/ip2region_v4.xdb">' +
							actBtn(L('下载', 'Download'), 'btn-tactile', { id: 'zora-geoip-custom-dl', disabled: isDownloading }) +
						'</div>' +
						'<span class="zora-muted-note">' + esc(L('支持 UTF-8 编码的 ip2region .xdb 离线库（如社区 CZ88 .xdb 或镜像），自动从文件头识别 IPv4/IPv6 版本。', 'Supports UTF-8 ip2region .xdb files (e.g. community CZ88 .xdb or mirrors); IPv4/IPv6 version is auto-detected from header.')) + '</span>' +
					'</div>' +
					'<div class="zora-divider"></div>' +
					'<div style="display:flex;flex-direction:column;gap:8px;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('自定义本地路径覆盖', 'Custom Local Path Overrides')) + '</span>' +
						'<div class="zora-form-grid-2">' +
							fieldRow(L('IPv4 .xdb 路径', 'IPv4 .xdb Path'), '<input type="text" class="zora-input mono" id="zora-geoip-v4-path" value="' + esc(v4Override) + '" placeholder="' + esc(L('留空 = 自动探测本机路径', 'Empty = auto-detect local path')) + '">') +
							fieldRow(L('IPv6 .xdb 路径', 'IPv6 .xdb Path'), '<input type="text" class="zora-input mono" id="zora-geoip-v6-path" value="' + esc(v6Override) + '" placeholder="' + esc(L('留空 = 自动探测本机路径', 'Empty = auto-detect local path')) + '">') +
						'</div>' +
						'<div class="zora-btn-row" style="justify-content:space-between;align-items:center;">' +
							'<span class="zora-muted-note">' + esc(L('留空将自动探测本机或已下载路径', 'Leave empty to auto-detect local or downloaded DBs')) + '</span>' +
							actBtn(L('保存', 'Save'), 'btn-tactile is-primary', { id: 'zora-geoip-save' }) +
						'</div>' +
					'</div>' +
				'</div>' +
			'</details>';

		return '<div class="card-head">' +
			'<div style="min-width:0;flex:1;">' +
				'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
					'<h2 class="card-title">' + esc(L('IP 归属地库 (GeoIP)', 'IP Geolocation DB (GeoIP)')) + '</h2>' +
					dom.badge(sumText, sumCls + ' tabular', { id: 'zora-geoip-summary' }) +
				'</div>' +
				'<p class="zora-card-desc">' + esc(L('自动复用本机 .xdb 归属地库，或按需下载/自定义 IPv4 & IPv6 离线库', 'Reuses local .xdb databases automatically, or download/configure IPv4 & IPv6 offline packs')) + '</p>' +
			'</div>' +
		'</div>' +
		'<div class="zora-set-stack">' +
			dlBannerHtml +
			'<div class="zora-storage-list">' +
				renderSlotRow('IPv4', m4) +
				renderSlotRow('IPv6', m6) +
			'</div>' +
			presetsHtml +
			advHtml +
		'</div>';
	},

	updateGeoipCardDom: function(st) {
		var card = document.getElementById('zora-feeds-geoip-card');
		if (!card) return;
		var prevAdv = document.getElementById('zora-geoip-adv');
		var advOpen = !!(prevAdv && prevAdv.open);
		var prevUrlEl = document.getElementById('zora-geoip-custom-url');
		var prevUrl = prevUrlEl ? prevUrlEl.value : '';
		var prevV4El = document.getElementById('zora-geoip-v4-path');
		var prevV6El = document.getElementById('zora-geoip-v6-path');
		var prevSave = document.getElementById('zora-geoip-save');
		var keepPaths = !!(prevSave && prevSave.classList.contains('is-dirty'));
		var prevV4 = prevV4El ? prevV4El.value : '';
		var prevV6 = prevV6El ? prevV6El.value : '';
		this.geoipData = st || {};
		card.innerHTML = this.buildGeoipCardInner(st || {});
		if (advOpen) {
			var nextAdv = document.getElementById('zora-geoip-adv');
			if (nextAdv) nextAdv.open = true;
		}
		if (prevUrl) {
			var nextUrlEl = document.getElementById('zora-geoip-custom-url');
			if (nextUrlEl) nextUrlEl.value = prevUrl;
		}
		if (keepPaths) {
			var nextV4El = document.getElementById('zora-geoip-v4-path');
			var nextV6El = document.getElementById('zora-geoip-v6-path');
			var nextSave = document.getElementById('zora-geoip-save');
			if (nextV4El) nextV4El.value = prevV4;
			if (nextV6El) nextV6El.value = prevV6;
			if (nextSave) nextSave.classList.add('is-dirty');
		}
		this.bindGeoipHandlers();
	},

	startGeoipPoll: function() {
		var self = this;
		if (this._geoipPollTimer) return;
		var inFlight = false;
		this._geoipPollTimer = setInterval(function() {
			if (self.section !== 'feeds' || !self.hostEl || self.hostEl.hidden) {
				self.stopGeoipPoll();
				return;
			}
			if (inFlight) return;
			inFlight = true;
			safeCall(zrpc.callGeoipStatus ? zrpc.callGeoipStatus() : Promise.resolve({})).then(function(st) {
				inFlight = false;
				if (self.section !== 'feeds') { self.stopGeoipPoll(); return; }
				var dl = (st && st.download && typeof st.download === 'object') ? st.download : {};
				var state = String(dl.state || 'idle').toLowerCase();
				if (state === 'downloading') {
					self.updateGeoipCardDom(st);
				} else {
					self.stopGeoipPoll();
					if (state === 'done') {
						toast(L('GeoIP 离线库下载完成并已生效', 'GeoIP database downloaded and active'), 'ok');
						self.renderFeeds(true);
					} else if (state === 'error') {
						toast(L('GeoIP 下载失败：', 'GeoIP download failed: ') + String(dl.error || dl.message || 'unknown'), 'danger');
						self.updateGeoipCardDom(st);
					} else {
						self.updateGeoipCardDom(st);
					}
				}
			});
		}, 2000);
	},

	bindGeoipHandlers: function() {
		var self = this;
		var card = document.getElementById('zora-feeds-geoip-card');
		if (!card) return;
		var curG = this.geoipData || {};
		if (curG.download && String(curG.download.state || '').toLowerCase() === 'downloading') {
			this.startGeoipPoll();
		}
		var triggerDownload = function(btn, id, url) {
			var origTxt = btn.textContent;
			btn.disabled = true;
			btn.textContent = L('启动中…', 'Starting...');
			zrpc.callGeoipDownload(id || '', url || '').then(function(res) {
				if (res && res.success === false) throw new Error(res.error || L('启动下载失败', 'Failed to start download'));
				return safeCall(zrpc.callGeoipStatus()).then(function(st) {
					var dl = (st && st.download && typeof st.download === 'object') ? st.download : {};
					var state = String(dl.state || (res && res.state) || '').toLowerCase();
					if (state === 'downloading') {
						toast(L('已开始后台下载 GeoIP 离线库…', 'Started GeoIP download...'), 'info');
						self.updateGeoipCardDom(st);
						self.startGeoipPoll();
					} else if (state === 'error') {
						toast(L('GeoIP 下载失败：', 'GeoIP download failed: ') + String(dl.error || dl.message || 'unknown'), 'danger');
						self.updateGeoipCardDom(st);
					} else {
						toast(L('GeoIP 离线库下载完成并已生效', 'GeoIP database downloaded and active'), 'ok');
						self.renderFeeds(true);
					}
				});
			}).catch(function(e) {
				btn.disabled = false;
				btn.textContent = origTxt;
				toast((e && e.message) || L('下载失败', 'Download failed'), 'danger');
			});
		};
		card.querySelectorAll('[data-geoip-dl]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-geoip-dl') || '';
				if (!id) return;
				triggerDownload(btn, id, '');
			});
		});
		card.querySelectorAll('[data-geoip-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var target = btn.getAttribute('data-geoip-del') || '';
				var lbl = btn.getAttribute('data-geoip-del-lbl') || target;
				if (!target) return;
				zConfirm(L('确认删除已下载的「' + lbl + '」离线库？删除后将自动回退至本机复用库或未安装状态。', 'Delete managed "' + lbl + '" database? Zora will fall back to auto-detected local files if available.'), {
					title: L('删除 GeoIP 离线库', 'Delete GeoIP Database'),
					confirmText: L('确认删除', 'Delete'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					runBtn(btn, function() { return zrpc.callGeoipDel(target); }, function() {
						toast(L('已删除「' + lbl + '」离线库', 'Deleted "' + lbl + '" database'), 'ok');
						self.renderFeeds(true);
					}, L('删除失败', 'Delete failed'), true);
				});
			});
		});
		var customDlBtn = document.getElementById('zora-geoip-custom-dl');
		if (customDlBtn) {
			customDlBtn.addEventListener('click', function() {
				var url = gTrim('zora-geoip-custom-url');
				if (!url || !/^https?:\/\//i.test(url)) {
					toast(L('请输入有效的 http(s):// .xdb 下载地址', 'Enter a valid http(s):// .xdb download URL'), 'warn');
					return;
				}
				triggerDownload(customDlBtn, 'custom', url);
			});
		}
		var saveBtn = document.getElementById('zora-geoip-save');
		if (saveBtn) {
			saveBtn.addEventListener('click', function() {
				var payload = {
					v4_path: gTrim('zora-geoip-v4-path'),
					v6_path: gTrim('zora-geoip-v6-path')
				};
				saveBtn.disabled = true;
				zrpc.callGeoipSet(JSON.stringify(payload)).then(function() {
					saveBtn.classList.remove('is-dirty');
					self.updateDirtyBar();
					toast(L('GeoIP 路径配置已保存并生效', 'GeoIP path settings saved'), 'ok');
					self.renderFeeds(true);
				}).catch(function(e) {
					saveBtn.disabled = false;
					toast((e && e.message) || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}
	},

	renderUpdateStatusBadge: function(upd) {
		if (upd && upd.has_update) {
			return {
				cls: 'is-warn',
				text: L('发现新版本 v' + upd.latest, 'Update v' + upd.latest + ' available')
			};
		}
		if (upd && upd.status === 'up_to_date') {
			return { cls: 'is-ok', text: L('已是最新', 'Up to date') };
		}
		if (upd && upd.status === 'no_release') {
			return { cls: '', text: L('暂无发布版本', 'No release published') };
		}
		if (upd && upd.status === 'offline') {
			return {
				cls: 'is-danger',
				text: L('检查失败: ' + (upd.error || '离线'), 'Check failed: ' + (upd.error || 'offline'))
			};
		}
		return { cls: '', text: L('尚未检查', 'Not checked') };
	},

	paintSystem: function() {
		var self = this;
		var s = this.sysData || {};
		var upd = s.update || {};
		var updBadge = this.renderUpdateStatusBadge(upd);
		var curVer = upd.current || this.currentVersion || '4.4.0';
		var canUpdate = !!(upd.has_update && upd.latest);
		var updBody = (typeof upd.body === 'string') ? upd.body.trim() : '';
		var notesVer = String(upd.latest || curVer).replace(/^[vV]/, '');
		var updNotesHtml = '';
		if (updBody) {
			var mdHtml = (window.ZoraShell && typeof window.ZoraShell.renderMarkdown === 'function')
				? window.ZoraShell.renderMarkdown(updBody)
				: esc(updBody);
			updNotesHtml =
				'<div style="display:flex;flex-direction:column;gap:6px;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('更新日志', 'Release Notes')) + '</span>' +
						'<span class="badge-pill mono">v' + esc(notesVer) + '</span>' +
					'</div>' +
					'<div class="zora-upd-notes zora-md">' + mdHtml + '</div>' +
				'</div>';
		}

		var sc = s.selfcheck || {};
		var checks = sc.checks || [];
		var checkNames = getCheckNames();
		var scCaps = this.getCaps();
		var ebpfPillHtml = (scCaps && scCaps.ebpf)
			? ('<span class="badge-pill ' + (scCaps.ebpf.active ? 'is-ok' : 'is-warn') + '">' + esc(scCaps.ebpf.active ? L('CO-RE eBPF 已激活', 'CO-RE eBPF Active') : L('eBPF 回退模式', 'eBPF Fallback')) + '</span>')
			: '';
		var storageParts = this.buildStorageParts(s.storage || null);

		var updateCardHtml =
			'<article class="bento-card zora-set-card">' +
				'<div class="card-head" style="margin-bottom:10px;">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(L('版本更新', 'Updates')) + '</h2>' +
							'<span class="badge-pill ' + updBadge.cls + '" id="zora-upd-badge">' + esc(updBadge.text) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(L('SHA-256 校验原地热更新，保留 /etc/zora 配置', 'SHA-256 verified hot update preserving /etc/zora config')) + '</p>' +
					'</div>' +
					'<div class="zora-btn-row">' +
						'<button type="button" class="btn-tactile" id="zora-upd-check">' + esc(L('检查更新', 'Check Updates')) + '</button>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-upd-apply" data-version="' + esc(upd.latest || '') + '" ' + (canUpdate ? '' : 'disabled') + '>' + esc(L('立即更新', 'Update Now')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-set-stack">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12.5px;">' +
						'<span style="color:var(--ink-secondary);font-weight:600;">' + esc(L('当前版本', 'Installed Version')) + ': <span class="mono" id="zora-upd-cur-ver" style="color:var(--ink-primary);">v' + esc(curVer) + '</span></span>' +
						'<span class="zora-muted-note mono" id="zora-upd-checked">' + esc(L('上次检查', 'Last checked')) + ': ' + (upd.checked_at ? fmtTime(upd.checked_at) : esc(L('从未', 'Never'))) + (upd.has_update && upd.latest ? (' · ' + esc(L('最新', 'Latest')) + ': v' + esc(upd.latest)) : '') + '</span>' +
					'</div>' +
					updNotesHtml +
					'<div id="zora-upd-progress" class="zora-muted-note mono" hidden></div>' +
				'</div>' +
			'</article>';

		var backupCardHtml =
			'<article class="bento-card zora-set-card">' +
				'<div class="card-head">' +
					'<div><h2 class="card-title">' + esc(L('配置备份', 'Backup')) + '</h2><p class="zora-card-desc">' + esc(L('导出或恢复 /etc/zora JSON 配置与规则列表', 'Export or restore /etc/zora configuration and rule sets')) + '</p></div>' +
					'<button type="button" class="btn-tactile" id="zora-bk-export" style="flex-shrink:0;">' + esc(L('导出 JSON 备份', 'Export JSON Backup')) + '</button>' +
				'</div>' +
				'<div class="zora-set-stack">' +
					'<div class="zora-field-label" style="margin-bottom:0;">' + esc(L('从备份恢复', 'Import & Restore')) + '</div>' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<label class="btn-tactile zora-file-label">' +
							'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
							'<span>' + esc(L('选择 .json 备份…', 'Choose .json backup...')) + '</span>' +
							'<input type="file" id="zora-bk-file" accept=".json,application/json" hidden>' +
						'</label>' +
						'<span class="zora-file-chip mono" id="zora-bk-file-chip">' + esc(L('未选择备份文件', 'No backup file selected')) + '</span>' +
					'</div>' +
					'<textarea class="zora-textarea mono" id="zora-bk-text" style="margin-top:0;" placeholder="' + esc(L('或在此粘贴备份 JSON 文本后点击「恢复配置」', 'Or paste backup JSON text here and click Restore')) + '"></textarea>' +
					'<div class="zora-btn-row"><button type="button" class="btn-tactile is-primary" id="zora-bk-import-txt">' + esc(L('恢复配置', 'Restore')) + '</button></div>' +
				'</div>' +
			'</article>';

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Row 1 (Full Width): Self-Check (3-col on wide desktop >= 1100px, 2-col 760-1099px, 1-col < 760px) */
				'<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
					'<div class="card-head">' +
						'<div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><h2 class="card-title">' + esc(L('健康自检', 'Self-Check')) + '</h2><span class="badge-pill tabular">' + checks.length + '</span>' + ebpfPillHtml + '</div><p class="zora-card-desc">' + esc(L('内核集合、规则链与关键依赖巡检', 'Kernel sets, nftables chains, and dependency checks')) + '</p></div>' +
						'<div class="zora-btn-row">' +
							'<span class="badge-pill ' + (sc.ok ? 'is-ok' : 'is-warn') + '">' + esc(sc.ok ? L('全部正常', 'Healthy') : L('存在异常', 'Attention')) + '</span>' +
							'<button type="button" class="btn-tactile" id="zora-sc-sync">' + esc(L('内核同步', 'Sync')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-check-grid">' +
						checks.map(function(c) {
							var isOptMissing = !!(c.optional && c.installed === false);
							var ok = !!c.ok;
							var itemCls = isOptMissing ? 'is-opt' : (ok ? 'is-ok' : 'is-bad');
							var markSvg = isOptMissing
								? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="8.5" y1="12" x2="15.5" y2="12"/></svg>'
								: (ok
									? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
									: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>');
							var detailTxt = isOptMissing
								? L('未安装（可选）', 'Not installed (optional)')
								: (zrpc.stripEmoji(c.detail) || '');
							return '<div class="zora-check-item ' + itemCls + '" style="padding:8px 11px;">' +
								'<div class="zora-check-left">' +
									'<span class="zora-check-mark">' + markSvg + '</span>' +
									'<div>' +
										'<div class="zora-check-name">' + esc(checkNames[c.id] || c.id) + '</div>' +
										'<div class="zora-check-detail mono">' + esc(detailTxt) + (!isOptMissing && c.hint && !ok ? (' · ' + esc(zrpc.stripEmoji(c.hint))) : '') + '</div>' +
									'</div>' +
								'</div>' +
								(!isOptMissing && !ok && FIXABLE_CHECKS[c.id] ? '<button type="button" class="btn-tactile is-primary" data-sc-fix="' + esc(c.id) + '">' + esc(L('修复', 'Fix')) + '</button>' : '') +
							'</div>';
						}).join('') +
					'</div>' +
				'</article>' +

				/* Row 2 Left Column: Plug-and-Play Modules + Probe Targets */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-sys-features-card">' +
						(function() {
							var fd = s.featuresData || {};
							var ft = fd.features || {};
							var prof = fd.profile || ft.profile || 'light';
							var memMb = Number(fd.mem_total_mb) || 0;
							var items = [
								{ k: 'adblock',   t: L('DNS 广告防护', 'DNS AdBlock'),   d: L('dnsmasq servers-file 泛子域拦截、临时暂停与域名放行白名单（关闭后将停止 DNS 雷达命中计数）', 'Suffix blocking via dnsmasq servers-file with snooze & allowlist (disabling stops DNS Radar hit counters)') },
								{ k: 'feeds',     t: L('规则订阅刷新', 'Filter Feeds'),  d: L('定时拉取 IP / AdBlock / Geosite / AppID 扩展包 (urlpack) 订阅源与离线 IP 归属地库', 'Scheduled IP / AdBlock / Geosite / AppID packs (urlpack) & offline GeoIP DB') },
								{ k: 'dns_learn', t: L('被动 DNS 学习', 'DNS Learner'),  d: L('优先使用 CO-RE eBPF 内核零开销解析（无 eBPF 时回退 tcpdump）', 'Zero-overhead CO-RE eBPF kernel capture (falls back to tcpdump when unavailable)') },
								{ k: 'dns_radar', t: L('DNS 命中雷达', 'DNS Radar'),     d: L('汇总 DNS 拦截查询与客户端统计', 'Blocked DNS hits & client breakdown') },
								{ k: 'appid',     t: L('应用识别', 'AppID'),             d: L('按域名/IP 归类流量统计（关闭后将同步移除按应用 QoS DSCP/封禁规则与载荷指纹识别）', 'Per-app traffic attribution (disabling also removes per-app QoS DSCP/block rules & payload fingerprinting)') },
								{ k: 'game_qos',  t: L('游戏 UDP 优先', 'Game QoS'),     d: L('zora_tag DSCP 标记（仅对未走代理的直连游戏 UDP 流量生效）', 'zora_tag DSCP tagging (direct non-proxied game UDP traffic only)') },
								{ k: 'presence',  t: L('上下线时间线', 'Presence'),      d: L('15 秒设备在线状态变化记录', '15s transition-only presence timeline') },
								{ k: 'wg',        t: L('隧道管理', 'Tunnel Manager'),  d: L('自动发现与观测 WireGuard / Tailscale / ZeroTier / HTTPS 反代 / SOCKS5 入站隧道，支持 WireGuard 端点与对端配置', 'Auto-discover & monitor WireGuard, Tailscale, ZeroTier, HTTPS reverse proxy & SOCKS5 inbound tunnels; manage WireGuard peers') }
							];
							var featCaps = self.getCaps();
							var FEAT_DEP_MAP = { game_qos: 'qosmate', dns_learn: 'dns_learn', appid: 'appid', wg: 'wg', adblock: 'dnsmasq' };
							var featDepPillHtml = function(st) {
								if (!st) return '';
								var sKey = st.status === 'running' ? 'dep.status_running'
									: (st.status === 'stopped' ? 'dep.status_stopped'
									: (st.status === 'readonly' ? 'dep.status_readonly' : 'dep.status_missing'));
								var tone = st.status === 'running' ? 'is-ok' : (st.status === 'stopped' || st.status === 'readonly' ? 'is-warn' : 'is-danger');
								return '<span class="badge-pill is-xs ' + tone + ' zora-dep-pill is-' + esc(st.status) + '">' + esc(zi18n.t(sKey)) + '</span>';
							};
							return '<div class="card-head">' +
								'<div style="min-width:0;flex:1;">' +
									'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
										'<h2 class="card-title">' + esc(L('功能模块（即插即用）', 'Plug-and-Play Modules')) + '</h2>' +
										'<span class="badge-pill mono">' + esc(prof === 'full' ? L('完整模式', 'Full') : (prof === 'light' ? L('轻量模式', 'Light') : L('自定义', 'Custom'))) + '</span>' +
									'</div>' +
									'<p class="zora-card-desc">' + esc(L('新装默认轻量模式（默认保留在线记录与隧道，关闭其余重负载模块以节省内存与 CPU）；关闭的模块将停止后台任务并释放规则内存', 'Fresh installs default to Light mode (keeps Presence & Tunnel enabled while stopping heavier modules); disabled modules stop background work and free rule memory')) + '</p>' +
								'</div>' +
							'</div>' +
							(fd.recommend_full
								? '<div class="zora-muted-note" style="margin-bottom:10px;padding:8px 10px;border-radius:10px;background:var(--accent-soft);color:var(--accent-bright);">' +
									esc(L('检测到当前路由器内存充足（' + memMb + ' MB），可一键切换至「完整模式」体验全部功能。', 'Your router has ' + memMb + ' MB RAM — switch to Full mode to unlock all features.')) +
								'</div>'
								: '') +
							'<div class="seg-control" style="margin-bottom:12px;">' +
								'<button type="button" class="seg-btn' + (prof === 'light' ? ' is-active' : '') + '" data-feat-profile="light">' + esc(L('轻量模式（默认）', 'Light Mode')) + '</button>' +
								'<button type="button" class="seg-btn' + (prof === 'full' ? ' is-active' : '') + '" data-feat-profile="full">' + esc(L('完整模式', 'Full Mode')) + '</button>' +
							'</div>' +
							'<div class="zora-set-stack">' +
								items.map(function(it) {
									var on = ft[it.k] !== false;
									var depId = FEAT_DEP_MAP[it.k] || '';
									var depSt = (depId && zwidgets && typeof zwidgets.getDepStatus === 'function') ? zwidgets.getDepStatus(depId, featCaps) : null;
									var showGuide = !!(on && depId && depSt && (depSt.status === 'missing' || depSt.status === 'stopped'));
									var guideHtml = (showGuide && zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
										? zwidgets.renderDepGuideHtml(depId, featCaps, { compact: true })
										: '';
									return '<div class="zora-feat-item" data-feat-row="' + it.k + '">' +
										'<div class="switch-row">' +
											'<div class="switch-info">' +
												'<span class="switch-title" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">' + esc(it.t) + featDepPillHtml(depSt) + '</span>' +
												'<span class="switch-desc">' + esc(it.d) + '</span>' +
											'</div>' +
											'<button type="button" class="zora-switch" data-feat-key="' + it.k + '" role="switch" aria-checked="' + String(on) + '"></button>' +
										'</div>' +
										(depId ? ('<div class="zora-feat-dep-wrap" data-feat-dep-wrap="' + it.k + '"' + (guideHtml ? '' : ' hidden') + '>' + guideHtml + '</div>') : '') +
									'</div>';
								}).join('') +
							'</div>';
						})() +
					'</article>' +

					'<article class="bento-card zora-set-card" id="zora-sys-diag-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('探测节点', 'Probe Targets')) + '</h2><p class="zora-card-desc">' + esc(L('自定义 NAT FullCone (STUN) 与服务连通探测节点（供网关、延迟与分流诊断卡片使用）', 'Customize NAT FullCone (STUN) and connectivity probe targets for Gateway, Latency & Split-Routing cards')) + '</p></div>' +
						'</div>' +
						'<div class="zora-diag-probes is-first" id="zora-diag-stun">' +
							'<div class="zora-diag-probes-head">' +
								'<div class="zora-diag-probes-title-wrap">' +
									'<div class="zora-diag-probes-title-row">' +
										'<span class="zora-field-label" style="margin:0;">' + esc(Tf('diag.stun_title', null, 'STUN / FullCone 探测节点', 'STUN / FullCone Probe Servers')) + '</span>' +
										'<span class="badge-pill mono tabular" id="zora-diag-stun-cnt">0 / 0</span>' +
									'</div>' +
									'<p class="zora-muted-note zora-diag-probes-desc">' + esc(Tf('diag.stun_desc', null, '路由器同端口并发探测 NAT 映射类型（FullCone / 对称型），可开关默认节点或添加自定义 STUN 服务器（最多 12 个）', 'Concurrent UDP STUN servers used for FullCone vs Symmetric NAT detection. Toggle defaults or add custom servers (up to 12).')) + '</p>' +
								'</div>' +
								'<button type="button" class="btn-ghost is-xs" id="zora-diag-stun-reset">' + esc(Tf('diag.stun_reset', null, '恢复默认 6 节点', 'Reset 6 Defaults')) + '</button>' +
							'</div>' +
							'<div class="zora-diag-probe-list" id="zora-diag-stun-list"></div>' +
							'<div class="zora-diag-probe-form" id="zora-diag-stun-form" style="display:flex;flex-wrap:wrap;">' +
								'<input type="text" class="zora-input mono" id="zora-ds-host" maxlength="128" style="width:auto;flex:1 1 160px;" placeholder="' + esc(Tf('diag.stun_host_ph', null, 'STUN 域名或 IP，如 stun.l.google.com', 'STUN host or IP, e.g. stun.l.google.com')) + '">' +
								'<input type="number" class="zora-input mono tabular" id="zora-ds-port" min="1" max="65535" value="3478" style="width:74px;flex:0 0 74px;" placeholder="' + esc(Tf('diag.stun_port_ph', null, '端口', 'Port')) + '" aria-label="' + esc(Tf('diag.stun_port_ph', null, '端口', 'Port')) + '">' +
								'<select class="zora-select" id="zora-ds-region" style="width:auto;min-width:74px;flex:0 0 auto;" aria-label="' + esc(L('区域', 'Region')) + '">' +
									'<option value="CN">CN</option>' +
									'<option value="INTL">INTL</option>' +
								'</select>' +
								'<button type="button" class="btn-tactile is-primary is-sm" id="zora-ds-add" style="flex:0 0 auto;">' + esc(Tf('diag.stun_add', null, '添加 STUN', 'Add STUN')) + '</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-diag-probes" id="zora-diag-probes">' +
							'<div class="zora-diag-probes-head">' +
								'<div class="zora-diag-probes-title-wrap">' +
									'<div class="zora-diag-probes-title-row">' +
										'<span class="zora-field-label" style="margin:0;">' + esc(Tf('diag.probes_title', null, '服务连通探测节点', 'Service Connectivity Probe Sites')) + '</span>' +
										'<span class="badge-pill mono tabular" id="zora-diag-probes-cnt">0 / 0</span>' +
									'</div>' +
									'<p class="zora-muted-note zora-diag-probes-desc">' + esc(Tf('diag.probes_desc', null, '自定义延迟卡片的站点连通性探测列表（最多 16 个节点）', 'Customize sites probed by the Latency card (up to 16 sites)')) + '</p>' +
								'</div>' +
								'<button type="button" class="btn-ghost is-xs" id="zora-diag-probes-reset">' + esc(Tf('diag.probes_reset', null, '恢复默认 8 站点', 'Reset to 8 Defaults')) + '</button>' +
							'</div>' +
							'<div class="zora-diag-probe-list" id="zora-diag-probe-list"></div>' +
							'<div class="zora-diag-probe-form" id="zora-diag-probe-form">' +
								'<input type="text" class="zora-input zora-dp-name" id="zora-dp-name" maxlength="32" placeholder="' + esc(Tf('diag.probes_name_ph', null, '节点名称（如 Apple）', 'Site name (e.g. Apple)')) + '">' +
								'<select class="zora-select zora-dp-group" id="zora-dp-group" aria-label="' + esc(L('分组', 'Group')) + '">' +
									'<option value="cn">' + esc(Tf('diag.probes_group_cn', null, '国内直连', 'CN Direct')) + '</option>' +
									'<option value="intl">' + esc(Tf('diag.probes_group_intl', null, '海外代理', 'Intl Proxy')) + '</option>' +
								'</select>' +
								'<input type="url" class="zora-input mono zora-dp-url" id="zora-dp-url" maxlength="256" placeholder="' + esc(Tf('diag.probes_url_ph', null, 'https://example.com/favicon.ico', 'https://example.com/favicon.ico')) + '">' +
								'<button type="button" class="btn-tactile is-primary is-sm" id="zora-dp-add">' + esc(Tf('diag.probes_add', null, '添加', 'Add')) + '</button>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +

				/* Row 2 Right Column: Updates + Storage & Data + Backup */
				'<div class="zora-settings-stack">' +
					updateCardHtml +
					'<article class="bento-card zora-set-card" id="zora-sys-storage-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('数据与存储', 'Storage & Data')) + '</h2>' +
									'<span class="badge-pill mono tabular" id="zora-storage-summary">' + esc(storageParts.summary) + '</span>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('查看闪存与内存（tmpfs）各模块占用，自定义数据持久化天数与日志回滚上限；离线 GeoIP (.xdb) 库请在「订阅」页管理', 'Inspect Flash & RAM usage, customize retention periods and log rollover caps; offline GeoIP (.xdb) files are managed under Subscriptions')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div id="zora-storage-body">' + storageParts.listHtml + '</div>' +
						(function() {
							var pol = (s.storage && s.storage.policy) || {};
							var p1m = pol.traffic_1m_days || 7;
							var p1h = pol.traffic_1h_days || 30;
							var p1d = pol.traffic_1d_days || 90;
							var pld = pol.ledger_days || 35;
							var pap = pol.app_days || 7;
							var ppr = pol.presence_days || 7;
							var pdh = pol.dnshits_days || 30;
							var pwp = pol.wan_pulse_days || 7;
							var pkb = pol.log_max_kb || 256;
							var pev = pol.evlog_max_lines || 800;
							var pdl = pol.dns_log_max_rows || 2000;
							var pfl = pol.flow_log_max_rows || 2000;
							var pts2s = pol.timeslice_2s_minutes != null && isFinite(Number(pol.timeslice_2s_minutes)) ? Number(pol.timeslice_2s_minutes) : 5;
							var ptsBsecRaw = pol.timeslice_bucket_sec != null && isFinite(Number(pol.timeslice_bucket_sec)) ? Number(pol.timeslice_bucket_sec) : 60;
							var ptsBsec = ptsBsecRaw <= 20 ? 10 : (ptsBsecRaw <= 45 ? 30 : 60);
							var ptsH = pol.timeslice_1m_hours != null && isFinite(Number(pol.timeslice_1m_hours)) ? Number(pol.timeslice_1m_hours) : 24;
							var ptsF = pol.timeslice_1m_max_flows != null && isFinite(Number(pol.timeslice_1m_max_flows)) ? Number(pol.timeslice_1m_max_flows) : 50;
							var ptsA = pol.timeslice_archive_days != null && isFinite(Number(pol.timeslice_archive_days)) ? Number(pol.timeslice_archive_days) : 0;
							var fmtDays = function(v) { return L(v + ' 天', v + 'd'); };
							var fmtKb = function(v) { return v < 1024 ? (v + ' KB') : ((v % 1024 === 0 ? (v / 1024) : (v / 1024).toFixed(1)) + ' MB'); };
							var fmtRows = function(v) { return L(Number(v).toLocaleString('en-US') + ' 条', Number(v).toLocaleString('en-US')); };
							var fmtMin = function(v) { return L(v + ' 分钟', v + ' min'); };
							var fmtBsec = function(v) { return v <= 20 ? zi18n.t('st.ts_bsec_10') : (v <= 45 ? zi18n.t('st.ts_bsec_30') : zi18n.t('st.ts_bsec_60')); };
							var fmtTsH = function(v, arch) { return arch > 0 ? zi18n.t('st.ts_1m_archived') : (v === 0 ? zi18n.t('st.ts_off') : (v + 'h')); };
							var fmtTsF = function(v) { return L(v + ' 条/切片', v + ' / slice'); };
							var fmtTsA = function(v) { return v === 0 ? zi18n.t('st.ts_archive_off_short') : fmtDays(v); };
							var buildStops = function(base, savedVal, minV, maxV) {
								var arr = base.slice();
								var sv = Number(savedVal);
								if (isFinite(sv) && sv >= minV && sv <= maxV && arr.indexOf(sv) === -1) {
									arr.push(sv);
									arr.sort(function(a, b) { return a - b; });
								}
								var idx = arr.indexOf(sv);
								if (idx === -1) {
									idx = 0;
									for (var i = 0; i < arr.length; i++) {
										if (Math.abs(arr[i] - sv) < Math.abs(arr[idx] - sv)) idx = i;
									}
								}
								return { stops: arr, idx: idx, val: arr[idx] };
							};
							var pctOf = function(v, mn, mx) {
								return mx > mn ? Math.max(0, Math.min(100, ((v - mn) / (mx - mn)) * 100)).toFixed(2) + '%' : '0%';
							};
							var renderSlider = function(o) {
								var isDisc = !!o.stops;
								var mn = isDisc ? 0 : o.min;
								var mx = isDisc ? (o.stops.length - 1) : o.max;
								var st = isDisc ? 1 : (o.step || 1);
								var rawV = isDisc ? o.idx : o.val;
								var pct = pctOf(rawV, mn, mx);
								return '<div class="zora-sp-slider-field' + (o.disabled ? ' is-disabled' : '') + '" data-sp-field="' + o.id + '"' +
									(o.full ? ' style="grid-column:1 / -1;"' : '') +
									(o.title ? ' title="' + esc(o.title) + '"' : '') + '>' +
									'<div class="zora-sp-slider-top">' +
										'<label class="zora-sp-slider-lbl" for="' + o.id + '">' + esc(o.label) + '</label>' +
										'<span class="zora-sp-slider-val mono tabular" data-sp-val="' + o.id + '">' + esc(o.valText) + '</span>' +
									'</div>' +
									'<input type="range" class="zora-sp-range" id="' + o.id + '" min="' + mn + '" max="' + mx + '" step="' + st + '" value="' + esc(rawV) + '"' +
										(isDisc ? ' data-sp-stops="' + o.stops.join(',') + '"' : '') +
										(o.disabled ? ' disabled' : '') +
										' style="--pct:' + pct + ';">' +
								'</div>';
							};
							var kbStop = buildStops([64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384], pkb, 64, 16384);
							var evStop = buildStops([200, 400, 800, 1500, 3000, 5000, 10000, 20000], pev, 200, 20000);
							var dlStop = buildStops([500, 1000, 2000, 5000, 10000, 20000], pdl, 500, 20000);
							var flStop = buildStops([500, 1000, 2000, 5000, 10000, 20000], pfl, 500, 20000);
							var tsAStop = buildStops([0, 3, 7, 14, 30, 60, 90, 120, 180, 270, 365], ptsA, 0, 365);
							var tsOff = (ptsH === 0 && ptsA === 0);
							var tsHDisabled = (ptsA > 0);
							return '<div class="zora-st-policy-box" id="zora-st-policy-box">' +
								'<div class="zora-st-policy-head">' +
									'<span class="zora-field-label" style="margin:0;">' + esc(L('保留策略与回滚上限', 'Retention & Rollover Policy')) + '</span>' +
									'<div class="zora-st-presets">' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="lite">' + esc(L('省空间', 'Compact')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="balanced">' + esc(L('均衡 (默认)', 'Balanced')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="halfyear">' + esc(L('半年归档', '6 Months')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="year">' + esc(L('年度满配', '1 Year+')) + '</button>' +
									'</div>' +
								'</div>' +
								'<div class="zora-form-grid-2">' +
									renderSlider({ id: 'zora-sp-1m',  label: L('1m 精细流量', '1m Traffic'),        min: 1,  max: 90,  step: 1, val: p1m, valText: fmtDays(p1m) }) +
									renderSlider({ id: 'zora-sp-1h',  label: L('1h 小时趋势', '1h Traffic'),        min: 7,  max: 365, step: 1, val: p1h, valText: fmtDays(p1h) }) +
									renderSlider({ id: 'zora-sp-1d',  label: L('1d 日趋势', '1d Traffic'),          min: 30, max: 730, step: 5, val: p1d, valText: fmtDays(p1d) }) +
									renderSlider({ id: 'zora-sp-ld',  label: L('代理账本日明细', 'Proxy Ledger'),   min: 7,  max: 365, step: 1, val: pld, valText: fmtDays(pld) }) +
									renderSlider({ id: 'zora-sp-app', label: L('应用/设备统计', 'App & Device'),    min: 3,  max: 365, step: 1, val: pap, valText: fmtDays(pap) }) +
									renderSlider({ id: 'zora-sp-pr',  label: L('离线终端记录', 'Offline Presence'), min: 1,  max: 365, step: 1, val: ppr, valText: fmtDays(ppr) }) +
									renderSlider({ id: 'zora-sp-dh',  label: L('DNS 拦截历史', 'DNS Block History'),min: 1,  max: 365, step: 1, val: pdh, valText: fmtDays(pdh) }) +
									renderSlider({ id: 'zora-sp-wp',  label: L('延迟监测历史', 'Latency History'),  min: 1,  max: 90,  step: 1, val: pwp, valText: fmtDays(pwp) }) +
									renderSlider({ id: 'zora-sp-kb',  label: L('日志回滚上限', 'Log Rollover Cap'), stops: kbStop.stops, idx: kbStop.idx, valText: fmtKb(kbStop.val) }) +
									renderSlider({ id: 'zora-sp-ev',  label: L('事件日志条数', 'Event Log Lines'),  stops: evStop.stops, idx: evStop.idx, valText: fmtRows(evStop.val) }) +
									renderSlider({ id: 'zora-sp-dl',  label: L('DNS 查询日志', 'DNS Query Log'),    stops: dlStop.stops, idx: dlStop.idx, valText: fmtRows(dlStop.val) }) +
									renderSlider({ id: 'zora-sp-fl',  label: L('连接流日志', 'Flow History Log'),   stops: flStop.stops, idx: flStop.idx, valText: fmtRows(flStop.val) }) +
								'</div>' +
								'<div class="zora-ts-cfg-box" id="zora-ts-cfg-box">' +
									'<div class="zora-ts-cfg-head">' +
										'<span class="zora-field-label" style="margin:0;">' + esc(zi18n.t('st.ts_tier_label')) + '</span>' +
										'<div class="zora-ts-tiers">' +
											'<button type="button" class="micro-pill is-xs" data-ts-tier="low_ram">' + esc(zi18n.t('st.ts_tier_low')) + '</button>' +
											'<button type="button" class="micro-pill is-xs" data-ts-tier="balanced">' + esc(zi18n.t('st.ts_tier_bal')) + '</button>' +
											'<button type="button" class="micro-pill is-xs" data-ts-tier="aggressive">' + esc(zi18n.t('st.ts_tier_agg')) + '</button>' +
											'<span class="zora-ts-custom-tag" id="zora-ts-tier-custom" hidden>' + esc(zi18n.t('st.ts_tier_custom')) + '</span>' +
										'</div>' +
									'</div>' +
									'<div class="zora-form-grid-2">' +
										renderSlider({ id: 'zora-sp-ts2s-m', label: zi18n.t('st.ts_2s_min'), title: zi18n.t('st.ts_2s_min_desc'), min: 5, max: 60, step: 5, val: pts2s, valText: fmtMin(pts2s) }) +
										'<div class="zora-sp-slider-field zora-sp-seg-field' + (tsOff ? ' is-disabled' : '') + '" data-sp-field="zora-sp-ts-bsec" title="' + esc(zi18n.t('st.ts_bucket_sec_desc')) + '">' +
											'<div class="zora-sp-slider-top">' +
												'<span class="zora-sp-slider-lbl">' + esc(zi18n.t('st.ts_bucket_sec')) + '</span>' +
												'<span class="zora-sp-slider-val mono tabular" data-sp-val="zora-sp-ts-bsec">' + esc(tsOff ? zi18n.t('st.ts_off') : fmtBsec(ptsBsec)) + '</span>' +
											'</div>' +
											'<div class="seg-control zora-mini-seg zora-ts-bsec-seg" id="zora-sp-ts-bsec" data-ts-bsec="' + ptsBsec + '" role="group" aria-label="' + esc(zi18n.t('st.ts_bucket_sec')) + '">' +
												[10, 30, 60].map(function(v) {
													var on = ptsBsec === v;
													return '<button type="button" class="seg-btn' + (on ? ' is-active' : '') + '" data-ts-bsec-opt="' + v + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (tsOff ? ' disabled' : '') + '>' + esc(fmtBsec(v)) + '</button>';
												}).join('') +
											'</div>' +
										'</div>' +
										renderSlider({ id: 'zora-sp-ts1m-h', label: zi18n.t('st.ts_1m_hours'), title: zi18n.t('st.ts_1m_hours_desc'), min: 0, max: 48, step: 6, val: ptsH, valText: fmtTsH(ptsH, ptsA), disabled: tsHDisabled }) +
										renderSlider({ id: 'zora-sp-ts1m-f', label: zi18n.t('st.ts_1m_flows'), title: zi18n.t('st.ts_1m_flows_desc'), min: 10, max: 500, step: 10, val: ptsF, valText: fmtTsF(ptsF), disabled: tsOff }) +
										renderSlider({ id: 'zora-sp-ts-archive', label: zi18n.t('st.ts_archive_days'), title: zi18n.t('st.ts_archive_days_desc'), stops: tsAStop.stops, idx: tsAStop.idx, valText: fmtTsA(tsAStop.val), full: true }) +
									'</div>' +
								'</div>' +
								'<div class="zora-sp-budget" id="zora-ts-calc">' +
									'<div class="zora-sp-budget-col">' +
										'<div class="zora-ts-calc-top">' +
											'<span class="zora-ts-calc-lbl">' + esc(zi18n.t('st.ts_calc_ram')) + '</span>' +
											'<span class="zora-ts-calc-pct mono tabular" id="zora-ts-calc-ram-pct" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-calc-val-row">' +
											'<span class="zora-ts-calc-val mono tabular" id="zora-ts-calc-ram-val"></span>' +
											'<span class="zora-ts-calc-delta mono tabular" id="zora-ts-calc-ram-delta" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-meter"><div class="zora-ts-meter-fill is-ok" id="zora-ts-calc-ram-bar" style="width:2%;"></div></div>' +
										'<div class="zora-ts-calc-sub" id="zora-ts-calc-ram-sub"></div>' +
									'</div>' +
									'<div class="zora-sp-budget-col">' +
										'<div class="zora-ts-calc-top">' +
											'<span class="zora-ts-calc-lbl">' + esc(zi18n.t('st.ts_calc_disk')) + '</span>' +
											'<span class="zora-ts-calc-pct mono tabular" id="zora-ts-calc-disk-pct" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-calc-val-row">' +
											'<span class="zora-ts-calc-val mono tabular" id="zora-ts-calc-disk-val"></span>' +
											'<span class="zora-ts-calc-delta mono tabular" id="zora-ts-calc-disk-delta" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-meter"><div class="zora-ts-meter-fill is-ok" id="zora-ts-calc-disk-bar" style="width:2%;"></div></div>' +
										'<div class="zora-ts-calc-sub" id="zora-ts-calc-disk-sub"></div>' +
									'</div>' +
								'</div>' +
								'<div class="zora-btn-row" style="justify-content:space-between;align-items:center;">' +
									'<span class="zora-muted-note">' + esc(L('调低上限后将立即裁剪超出部分，不影响网络转发', 'Lowering limits trims excess data immediately without interrupting LAN')) + '</span>' +
									'<button type="button" class="btn-tactile is-primary" id="zora-sp-save">' + esc(L('保存策略', 'Save Policy')) + '</button>' +
								'</div>' +
							'</div>' +
							'<div class="zora-st-danger-row">' +
								'<div class="zora-st-danger-info">' +
									'<div class="zora-field-label" style="margin:0;">' + esc(L('重置全部流量统计', 'Reset All Traffic Stats')) + '</div>' +
									'<div class="zora-muted-note">' + esc(L('彻底清空实时曲线、分钟/小时/日历史流量与内存流量缓存；不影响防火墙封禁、设备别名、QoS 或任何配置', 'Permanently wipe live ring, 1m/1h/1d traffic history & tmpfs counters. Firewall rules, aliases, QoS & settings are untouched.')) + '</div>' +
								'</div>' +
								'<button type="button" class="btn-ghost is-danger-txt" id="zora-st-traffic-reset" style="flex-shrink:0;">' + esc(L('清空流量统计', 'Reset Traffic')) + '</button>' +
							'</div>';
						})() +
					'</article>' +
					backupCardHtml +
				'</div>' +
			'</div>';
		/* Update Check & Apply handlers */
		var updCheckBtn = document.getElementById('zora-upd-check');
		if (updCheckBtn) {
			updCheckBtn.addEventListener('click', function() {
				updCheckBtn.disabled = true;
				updCheckBtn.textContent = L('检查中…', 'Checking...');
				callUpdateCheck('1').then(function(res) {
					var r = res || {};
					if (self.sysData) self.sysData.update = r;
					if (r.current) {
						self.currentVersion = String(r.current);
						var sub = self.byId('zora-settings-sub');
						if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
					}
					if (r.has_update) {
						toast(L('发现新版本 v' + r.latest, 'Update v' + r.latest + ' available'), 'ok');
					} else if (r.status === 'offline') {
						toast(L('检查失败: ' + (r.error || '离线'), 'Check failed: ' + (r.error || 'offline')), 'warn');
					} else {
						toast(L('当前已是最新版本', 'Already up to date'), 'ok');
					}
					if (self.section === 'system') self.paintPreservingScroll(true, function() { self.paintSystem(); });
				}).catch(function(e) {
					updCheckBtn.disabled = false;
					updCheckBtn.textContent = L('检查更新', 'Check Updates');
					toast(e.message || L('检查更新失败', 'Update check failed'), 'danger');
				});
			});
		}

		var updApplyBtn = document.getElementById('zora-upd-apply');
		if (updApplyBtn) {
			updApplyBtn.addEventListener('click', function() {
				var curUpd = (self.sysData && self.sysData.update) || {};
				if (window.ZoraShell && typeof window.ZoraShell.openUpdateModal === 'function') {
					window.ZoraShell.openUpdateModal(curUpd);
					return;
				}
				var target = curUpd.latest || '';
				if (!target) return;
				zConfirm(L('确认升级至 Zora v' + target + '？将保留 /etc/zora 配置并自动重载服务。', 'Update to Zora v' + target + '? /etc/zora config will be preserved.'), {
					title: L('确认在线热更新', 'Install Update'),
					confirmText: L('立即更新', 'Update Now'),
					danger: false
				}).then(function(ok) {
					if (!ok) return;
					updApplyBtn.disabled = true;
					var progEl = document.getElementById('zora-upd-progress');
					if (progEl) {
						progEl.hidden = false;
						progEl.textContent = L('正在启动更新…', 'Starting update...');
					}
					return callUpdateApply(target).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('启动更新失败', 'Failed to start update'));
						if (self._updPollTimer) clearInterval(self._updPollTimer);
						self._updPollTimer = setInterval(function() {
							safeCall(callUpdateStatus()).then(function(st) {
								if (!st || self.section !== 'system') return;
								var stKey = st.state ? ('update.state.' + st.state) : '';
								var stLabel = stKey ? zi18n.t(stKey) : (st.state || '');
								if (progEl) {
									progEl.hidden = false;
									progEl.textContent = stLabel + ' (' + (st.progress || 0) + '%)' + (st.message ? (' · ' + st.message) : '');
								}
								if (st.state === 'done') {
									clearInterval(self._updPollTimer);
									self._updPollTimer = null;
									toast(zi18n.t('update.done'), 'ok');
									setTimeout(function() { window.location.reload(); }, 1500);
								} else if (st.state === 'error') {
									clearInterval(self._updPollTimer);
									self._updPollTimer = null;
									updApplyBtn.disabled = false;
									toast(zi18n.t('update.error', { msg: st.message || 'unknown' }), 'danger');
								}
							});
						}, 1200);
					}).catch(function(e) {
						updApplyBtn.disabled = false;
						toast(e.message || L('更新失败', 'Update failed'), 'danger');
					});
				});
			});
		}

		var scSync = document.getElementById('zora-sc-sync');
		if (scSync) {
			scSync.addEventListener('click', function() {
				scSync.disabled = true;
				zrpc.callSync().then(function() {
					toast(L('内核 nftables 状态同步完成', 'Kernel nftables synced'), 'ok');
					self.renderSystem(true);
				}).catch(function(e) {
					scSync.disabled = false;
					toast(e.message || L('同步失败', 'Sync failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-sc-fix]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-sc-fix');
				btn.disabled = true;
				zrpc.callFix(id).then(function(res) {
					toast(L('已触发修复: ', 'Fix triggered: ') + ((res && res.action) || id), 'ok');
					setTimeout(function() { if (self.section === 'system') self.renderSystem(true); }, 2500);
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('修复失败', 'Fix failed'), 'danger');
				});
			});
		});

		var diagStunBox = document.getElementById('zora-diag-stun');
		if (diagStunBox) {
			var serializeStunServers = function(list) {
				return list.map(function(item) {
					return {
						host: item.host,
						port: item.port,
						region: item.region,
						enabled: item.enabled !== false
					};
				});
			};
			var commitStunServers = function(nextVal, msg) {
				var payload = nextVal == null ? null : serializeStunServers(nextVal);
				if (typeof zrpc.setStunServers === 'function') zrpc.setStunServers(payload, false, true);
				renderDiagStunList();
				if (msg) toast(msg, 'ok');
			};
			var renderDiagStunList = function() {
				var listEl = document.getElementById('zora-diag-stun-list');
				var cntEl = document.getElementById('zora-diag-stun-cnt');
				if (!listEl) return;
				var servers = getConfiguredStunServers();
				var enabledCnt = 0;
				servers.forEach(function(s) { if (s && s.enabled !== false) enabledCnt++; });
				if (cntEl) cntEl.textContent = enabledCnt + ' / ' + servers.length;
				listEl.innerHTML = servers.map(function(s) {
					var key = stunServerKey(s.host, s.port);
					var disp = String(s.host || '') + ':' + String(s.port || 3478);
					var enabled = s.enabled !== false;
					var builtin = !!s.builtin;
					var isCn = s.region === 'CN';
					var tagTxt = builtin ? Tf('diag.probes_builtin', null, '内置', 'Built-in') : Tf('diag.probes_custom', null, '自定义', 'Custom');
					return '<div class="zora-diag-probe-row' + (enabled ? '' : ' is-disabled') + '" data-ds-row="' + esc(key) + '">' +
						'<button type="button" class="zora-switch" data-ds-toggle="' + esc(key) + '" role="switch" aria-checked="' + String(enabled) + '" aria-label="' + esc(disp) + '"></button>' +
						'<div class="zora-diag-probe-info">' +
							'<div class="zora-diag-probe-top">' +
								'<span class="zora-diag-probe-name mono" title="' + esc(disp) + '">' + esc(disp) + '</span>' +
								'<span class="badge-pill is-xs ' + (isCn ? 'is-ok' : 'is-accent') + '">' + esc(isCn ? 'CN' : 'INTL') + '</span>' +
								'<span class="zora-diag-probe-tag">' + esc(tagTxt) + '</span>' +
							'</div>' +
						'</div>' +
						(!builtin ? ('<button type="button" class="btn-ghost is-xs is-bare is-ico zora-diag-probe-del" data-ds-del="' + esc(key) + '" title="' + esc(L('删除', 'Delete')) + '" aria-label="' + esc(L('删除 ' + disp, 'Delete ' + disp)) + '">' + CLOSE_SVG + '</button>') : '') +
					'</div>';
				}).join('');
				listEl.querySelectorAll('[data-ds-toggle]').forEach(function(sw) {
					sw.addEventListener('click', function() {
						var tkey = sw.getAttribute('data-ds-toggle');
						var cur = getConfiguredStunServers().map(cloneStunServer);
						var idx = -1, enCnt = 0;
						for (var i = 0; i < cur.length; i++) {
							if (cur[i].enabled !== false) enCnt++;
							if (stunServerKey(cur[i].host, cur[i].port) === tkey) idx = i;
						}
						if (idx === -1) return;
						var nextOn = !(cur[idx].enabled !== false);
						if (!nextOn && enCnt <= 1) {
							toast(Tf('diag.stun_min_warn', null, '至少启用 1 个 STUN 节点（建议 ≥ 2 个以区分 FullCone 与对称型 NAT）', 'Enable at least 1 STUN server (2+ recommended for FullCone vs Symmetric detection)'), 'warn');
							return;
						}
						cur[idx].enabled = nextOn;
						commitStunServers(cur, Tf('diag.stun_saved', null, 'STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'));
					});
				});
				listEl.querySelectorAll('[data-ds-del]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var tkey = btn.getAttribute('data-ds-del');
						var cur = getConfiguredStunServers();
						var next = [];
						var nextEnabled = 0;
						for (var i = 0; i < cur.length; i++) {
							if (stunServerKey(cur[i].host, cur[i].port) === tkey && !cur[i].builtin) continue;
							var copy = cloneStunServer(cur[i]);
							if (copy.enabled !== false) nextEnabled++;
							next.push(copy);
						}
						if (nextEnabled < 1) {
							toast(Tf('diag.stun_min_warn', null, '至少启用 1 个 STUN 节点（建议 ≥ 2 个以区分 FullCone 与对称型 NAT）', 'Enable at least 1 STUN server (2+ recommended for FullCone vs Symmetric detection)'), 'warn');
							return;
						}
						commitStunServers(next, Tf('diag.stun_saved', null, 'STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'));
					});
				});
			};
			renderDiagStunList();

			var addStunServer = function() {
				var hostEl = document.getElementById('zora-ds-host');
				var portEl = document.getElementById('zora-ds-port');
				var regEl = document.getElementById('zora-ds-region');
				var host = hostEl ? String(hostEl.value || '').trim() : '';
				var port = parseStunPort(portEl ? portEl.value : '');
				var region = (regEl && regEl.value === 'CN') ? 'CN' : 'INTL';
				if (!isValidStunHost(host) || !port) {
					toast(Tf('diag.stun_invalid', null, '请输入有效 STUN 主机名与端口（1–65535）', 'Enter a valid STUN hostname and port (1–65535)'), 'warn');
					var focusTarget = !isValidStunHost(host) ? hostEl : portEl;
					if (focusTarget) { try { focusTarget.focus(); } catch (e) {} }
					return;
				}
				var cur = getConfiguredStunServers().map(cloneStunServer);
				if (cur.length >= MAX_STUN_SERVERS) {
					toast(Tf('diag.stun_max', null, '最多支持 12 个 STUN 探测节点', 'Maximum 12 STUN servers reached'), 'warn');
					return;
				}
				var newKey = stunServerKey(host, port);
				if (cur.some(function(item) { return stunServerKey(item.host, item.port) === newKey; })) {
					toast(Tf('diag.stun_dup', null, '该 STUN 主机与端口已存在', 'This STUN host:port already exists'), 'warn');
					if (hostEl) { try { hostEl.focus(); } catch (e) {} }
					return;
				}
				cur.push({
					host: host,
					port: port,
					region: region,
					enabled: true,
					builtin: false
				});
				if (hostEl) hostEl.value = '';
				if (portEl) portEl.value = '3478';
				commitStunServers(cur, Tf('diag.stun_saved', null, 'STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'));
			};
			var dsAddBtn = document.getElementById('zora-ds-add');
			if (dsAddBtn) dsAddBtn.addEventListener('click', addStunServer);
			['zora-ds-host', 'zora-ds-port'].forEach(function(inpId) {
				var inp = document.getElementById(inpId);
				if (inp) inp.addEventListener('keydown', function(ev) {
					if (ev && ev.key === 'Enter') { ev.preventDefault(); addStunServer(); }
				});
			});
			var dsResetBtn = document.getElementById('zora-diag-stun-reset');
			if (dsResetBtn) {
				dsResetBtn.addEventListener('click', function() {
					commitStunServers(null, Tf('diag.stun_reset_ok', null, '已恢复默认 6 个 STUN 节点', 'Restored 6 default STUN servers'));
				});
			}
		}

		var diagProbesBox = document.getElementById('zora-diag-probes');
		if (diagProbesBox) {
			var BUILTIN_PROBE_IDS = { taobao: 1, wechat: 1, bytedance: 1, bilibili: 1, github: 1, cloudflare: 1, google: 1, youtube: 1 };
			var getConfiguredProbes = function() {
				if (zwidgets && typeof zwidgets.getConfiguredSiteProbes === 'function') {
					var arr = zwidgets.getConfiguredSiteProbes();
					if (Array.isArray(arr)) return arr;
				}
				return [];
			};
			var probeLabel = function(s) {
				if (zwidgets && typeof zwidgets.siteProbeLabel === 'function') return zwidgets.siteProbeLabel(s);
				if (!s) return '';
				return zi18n.isEn() ? (s.en || s.name || s.zh || s.id || '') : (s.zh || s.name || s.en || s.id || '');
			};
			var isBuiltinProbe = function(s) {
				if (!s) return false;
				if (typeof s.builtin === 'boolean') return s.builtin;
				return !!BUILTIN_PROBE_IDS[s.id];
			};
			var cloneProbeList = function(list) {
				return list.map(function(item) { return Object.assign({}, item); });
			};
			var commitSiteProbes = function(nextVal, msg) {
				if (typeof zrpc.setSiteProbes === 'function') zrpc.setSiteProbes(nextVal);
				try { window.dispatchEvent(new CustomEvent('zora:site-probes-changed')); } catch (e) {}
				renderDiagProbesList();
				if (msg) toast(msg, 'ok');
			};
			var renderDiagProbesList = function() {
				var listEl = document.getElementById('zora-diag-probe-list');
				var cntEl = document.getElementById('zora-diag-probes-cnt');
				if (!listEl) return;
				var sites = getConfiguredProbes();
				var enabledCnt = 0;
				sites.forEach(function(s) { if (s && s.enabled !== false) enabledCnt++; });
				if (cntEl) cntEl.textContent = enabledCnt + ' / ' + sites.length;
				if (!sites.length) {
					listEl.innerHTML = '<div class="zora-muted-note" style="padding:6px 2px;">' + esc(Tf('diag.probes_empty', null, '暂无探测节点', 'No probe sites configured')) + '</div>';
					return;
				}
				listEl.innerHTML = sites.map(function(s) {
					var id = String(s.id || '');
					var enabled = s.enabled !== false;
					var builtin = isBuiltinProbe(s);
					var isCn = s.group === 'cn';
					var lbl = probeLabel(s) || id;
					var url = String(s.url || '');
					var grpTxt = isCn ? Tf('diag.probes_group_cn', null, '国内直连', 'CN Direct') : Tf('diag.probes_group_intl', null, '海外代理', 'Intl Proxy');
					var tagTxt = builtin ? Tf('diag.probes_builtin', null, '内置', 'Built-in') : Tf('diag.probes_custom', null, '自定义', 'Custom');
					return '<div class="zora-diag-probe-row' + (enabled ? '' : ' is-disabled') + '" data-dp-row="' + esc(id) + '">' +
						'<button type="button" class="zora-switch" data-dp-toggle="' + esc(id) + '" role="switch" aria-checked="' + String(enabled) + '" aria-label="' + esc(lbl) + '"></button>' +
						'<div class="zora-diag-probe-info">' +
							'<div class="zora-diag-probe-top">' +
								'<span class="zora-diag-probe-name" title="' + esc(lbl) + '">' + esc(lbl) + '</span>' +
								'<span class="badge-pill is-xs ' + (isCn ? 'is-ok' : 'is-accent') + '">' + esc(grpTxt) + '</span>' +
								'<span class="zora-diag-probe-tag">' + esc(tagTxt) + '</span>' +
							'</div>' +
							'<span class="zora-diag-probe-url mono" title="' + esc(url) + '">' + esc(url) + '</span>' +
						'</div>' +
						(!builtin ? ('<button type="button" class="btn-ghost is-xs is-bare is-ico zora-diag-probe-del" data-dp-del="' + esc(id) + '" title="' + esc(L('删除', 'Delete')) + '" aria-label="' + esc(L('删除 ' + lbl, 'Delete ' + lbl)) + '">' + CLOSE_SVG + '</button>') : '') +
					'</div>';
				}).join('');
				listEl.querySelectorAll('[data-dp-toggle]').forEach(function(sw) {
					sw.addEventListener('click', function() {
						var tid = sw.getAttribute('data-dp-toggle');
						var cur = cloneProbeList(getConfiguredProbes());
						var nextOn = false, lbl = tid;
						for (var i = 0; i < cur.length; i++) {
							if (String(cur[i].id) === tid) {
								nextOn = !(cur[i].enabled !== false);
								cur[i].enabled = nextOn;
								lbl = probeLabel(cur[i]) || tid;
								break;
							}
						}
						commitSiteProbes(cur, nextOn
							? L('已启用探测节点「' + lbl + '」', 'Enabled probe site "' + lbl + '"')
							: L('已停用探测节点「' + lbl + '」', 'Disabled probe site "' + lbl + '"'));
					});
				});
				listEl.querySelectorAll('[data-dp-del]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var tid = btn.getAttribute('data-dp-del');
						var cur = getConfiguredProbes();
						var removedLbl = tid;
						var next = [];
						for (var i = 0; i < cur.length; i++) {
							if (String(cur[i].id) === tid && !isBuiltinProbe(cur[i])) {
								removedLbl = probeLabel(cur[i]) || tid;
								continue;
							}
							next.push(Object.assign({}, cur[i]));
						}
						commitSiteProbes(next, L('已删除探测节点「' + removedLbl + '」', 'Removed probe site "' + removedLbl + '"'));
					});
				});
			};
			renderDiagProbesList();

			var addProbeSite = function() {
				var nameEl = document.getElementById('zora-dp-name');
				var grpEl = document.getElementById('zora-dp-group');
				var urlEl = document.getElementById('zora-dp-url');
				var name = nameEl ? String(nameEl.value || '').trim() : '';
				var grp = (grpEl && grpEl.value === 'cn') ? 'cn' : 'intl';
				var url = urlEl ? String(urlEl.value || '').trim() : '';
				if (!name || !/^https?:\/\/[^\s"'<>]+$/i.test(url)) {
					toast(Tf('diag.probes_invalid', null, '请输入有效名称与 http(s):// 探测地址', 'Enter a valid name and http(s):// probe URL'), 'warn');
					var focusTarget = !name ? nameEl : urlEl;
					if (focusTarget) { try { focusTarget.focus(); } catch (e) {} }
					return;
				}
				var cur = cloneProbeList(getConfiguredProbes());
				if (cur.length >= 16) {
					toast(Tf('diag.probes_max', null, '最多支持 16 个探测节点', 'Maximum 16 probe sites reached'), 'warn');
					return;
				}
				var slug = 'custom_' + Date.now();
				var suffix = 1;
				while (cur.some(function(item) { return String(item.id) === slug; })) {
					slug = 'custom_' + Date.now() + '_' + (suffix++);
				}
				cur.push({
					id: slug,
					name: name,
					zh: name,
					en: name,
					group: grp,
					url: url,
					icon: 'globe',
					enabled: true,
					builtin: false
				});
				if (nameEl) nameEl.value = '';
				if (urlEl) urlEl.value = '';
				commitSiteProbes(cur, L('已添加探测节点「' + name + '」', 'Added probe site "' + name + '"'));
			};
			var dpAddBtn = document.getElementById('zora-dp-add');
			if (dpAddBtn) dpAddBtn.addEventListener('click', addProbeSite);
			['zora-dp-name', 'zora-dp-url'].forEach(function(inpId) {
				var inp = document.getElementById(inpId);
				if (inp) inp.addEventListener('keydown', function(ev) {
					if (ev && ev.key === 'Enter') { ev.preventDefault(); addProbeSite(); }
				});
			});
			var dpResetBtn = document.getElementById('zora-diag-probes-reset');
			if (dpResetBtn) {
				dpResetBtn.addEventListener('click', function() {
					commitSiteProbes(null, Tf('diag.probes_reset_ok', null, '已恢复默认 8 个探测节点', 'Restored 8 default probe sites'));
				});
			}
		}

		this.bindStorageHandlers();
		var featCard = document.getElementById('zora-sys-features-card');
		if (featCard && zwidgets && typeof zwidgets.bindDepGuideActions === 'function') {
			zwidgets.bindDepGuideActions(featCard);
		}
		if (featCard && typeof zrpc.callFeaturesSet === 'function') {
			var FEAT_DEP_MAP_EVT = { game_qos: 'qosmate', dns_learn: 'dns_learn', appid: 'appid', wg: 'wg', adblock: 'dnsmasq' };
			featCard.querySelectorAll('[data-feat-profile]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var prof = btn.getAttribute('data-feat-profile');
					btn.disabled = true;
					zrpc.callFeaturesSet(prof).then(function() {
						toast(prof === 'full'
							? L('已切换至完整模式，全部模块已启用', 'Switched to Full mode')
							: L('已切换至轻量模式，重负载模块已停止', 'Switched to Light mode'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						btn.disabled = false;
						toast((e && e.message) || L('切换失败', 'Failed to switch mode'), 'danger');
					});
				});
			});
			featCard.querySelectorAll('[data-feat-key]').forEach(function(sw) {
				sw.addEventListener('click', function() {
					var k = sw.getAttribute('data-feat-key');
					var prev = sw.getAttribute('aria-checked') === 'true';
					var next = !prev;
					sw.setAttribute('aria-checked', String(next));
					var depId = FEAT_DEP_MAP_EVT[k] || '';
					var depWrap = depId ? featCard.querySelector('[data-feat-dep-wrap="' + k + '"]') : null;
					if (depWrap && depId && zwidgets && typeof zwidgets.getDepStatus === 'function' && typeof zwidgets.renderDepGuideHtml === 'function') {
						var curCaps = self.getCaps();
						var st = zwidgets.getDepStatus(depId, curCaps);
						if (next && (st.status === 'missing' || st.status === 'stopped')) {
							depWrap.innerHTML = zwidgets.renderDepGuideHtml(depId, curCaps, { compact: true });
							depWrap.hidden = false;
							if (typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(featCard);
						} else {
							depWrap.innerHTML = '';
							depWrap.hidden = true;
						}
					}
					var body = {};
					body[k] = next;
					zrpc.callFeaturesSet(JSON.stringify(body)).then(function() {
						toast(next ? L('模块已启用', 'Module enabled') : L('模块已停用并释放资源', 'Module disabled'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						sw.setAttribute('aria-checked', String(prev));
						toast((e && e.message) || L('切换失败', 'Toggle failed'), 'danger');
					});
				});
			});
		}

		self._syncTs1mEst = null;
		var stPolicyBox = document.getElementById('zora-st-policy-box');
		if (stPolicyBox) {
			var ST_PRESETS = {
				lite:     { label: L('省空间', 'Compact'),    '1m': 2,  '1h': 14,  '1d': 30,  ld: 14,  app: 3,   pr: 3,   dh: 7,   wp: 3,  kb: 128,  ev: 400,   dl: 1000,  fl: 1000,  ts2s: 5,  bsec: 60, tsH: 6,  tsF: 20,  tsA: 0 },
				balanced: { label: L('均衡 (默认)', 'Balanced'), '1m': 7,  '1h': 30,  '1d': 90,  ld: 35,  app: 7,   pr: 7,   dh: 30,  wp: 7,  kb: 256,  ev: 800,   dl: 2000,  fl: 2000,  ts2s: 5,  bsec: 60, tsH: 24, tsF: 50,  tsA: 0 },
				halfyear: { label: L('半年归档', '6 Months'),   '1m': 30, '1h': 180, '1d': 365, ld: 180, app: 180, pr: 180, dh: 180, wp: 30, kb: 2048, ev: 3000,  dl: 5000,  fl: 5000,  ts2s: 15, bsec: 30, tsH: 48, tsF: 50,  tsA: 7 },
				year:     { label: L('年度满配', '1 Year+'),    '1m': 60, '1h': 365, '1d': 730, ld: 365, app: 365, pr: 365, dh: 365, wp: 90, kb: 8192, ev: 10000, dl: 10000, fl: 10000, ts2s: 30, bsec: 30, tsH: 48, tsF: 100, tsA: 30 }
			};
			var TS_TIERS = {
				low_ram:    { label: zi18n.t('st.ts_tier_low'), ts2s: 5,  bsec: 60, tsH: 6,  tsF: 20,  tsA: 0 },
				balanced:   { label: zi18n.t('st.ts_tier_bal'), ts2s: 15, bsec: 30, tsH: 24, tsF: 50,  tsA: 7 },
				aggressive: { label: zi18n.t('st.ts_tier_agg'), ts2s: 60, bsec: 10, tsH: 24, tsF: 250, tsA: 14 }
			};
			var normBsec = function(v) {
				var n = (v != null && isFinite(Number(v))) ? Number(v) : 60;
				return n <= 20 ? 10 : (n <= 45 ? 30 : 60);
			};
			var getSpVal = function(id, fallback) {
				var el = document.getElementById(id);
				if (!el) return fallback;
				if (id === 'zora-sp-ts-bsec') return normBsec(el.getAttribute('data-ts-bsec'));
				var rawStops = el.getAttribute('data-sp-stops');
				if (rawStops) {
					var stops = rawStops.split(',').map(Number);
					var idx = Math.max(0, Math.min(stops.length - 1, Math.round(Number(el.value) || 0)));
					return isFinite(stops[idx]) ? stops[idx] : fallback;
				}
				var n = Number(el.value);
				return isFinite(n) ? n : fallback;
			};
			var setSpVal = function(id, v) {
				var el = document.getElementById(id);
				if (!el) return;
				if (id === 'zora-sp-ts-bsec') {
					var b = normBsec(v);
					el.setAttribute('data-ts-bsec', String(b));
					el.querySelectorAll('[data-ts-bsec-opt]').forEach(function(opt) {
						var on = Number(opt.getAttribute('data-ts-bsec-opt')) === b;
						opt.classList.toggle('is-active', on);
						opt.setAttribute('aria-pressed', on ? 'true' : 'false');
					});
					return;
				}
				var rawStops = el.getAttribute('data-sp-stops');
				if (rawStops) {
					var stops = rawStops.split(',').map(Number);
					var nv = Number(v);
					if (isFinite(nv) && stops.indexOf(nv) === -1) {
						stops.push(nv);
						stops.sort(function(a, b) { return a - b; });
						el.setAttribute('data-sp-stops', stops.join(','));
						el.max = String(stops.length - 1);
					}
					var idx = stops.indexOf(nv);
					if (idx === -1) idx = 0;
					el.value = String(idx);
					return;
				}
				el.value = String(v);
			};
			var fmtDays = function(v) { return L(v + ' 天', v + 'd'); };
			var fmtKb = function(v) { return v < 1024 ? (v + ' KB') : ((v % 1024 === 0 ? (v / 1024) : (v / 1024).toFixed(1)) + ' MB'); };
			var fmtRows = function(v) { return L(Number(v).toLocaleString('en-US') + ' 条', Number(v).toLocaleString('en-US')); };
			var fmtMin = function(v) { return L(v + ' 分钟', v + ' min'); };
			var fmtBsec = function(v) { return v <= 20 ? zi18n.t('st.ts_bsec_10') : (v <= 45 ? zi18n.t('st.ts_bsec_30') : zi18n.t('st.ts_bsec_60')); };
			var fmtEstMb = function(mb) {
				var v = Number(mb);
				if (!isFinite(v) || v <= 0) return '0 MB';
				if (v >= 1024) return (v / 1024).toFixed(2) + ' GB';
				if (v < 0.1) return '<0.1 MB';
				return v.toFixed(1) + ' MB';
			};
			var fmtPct = function(p) {
				if (!isFinite(p) || p <= 0) return '0';
				if (p < 0.1) return '<0.1';
				if (p >= 10) return String(Math.round(p));
				return p.toFixed(1);
			};
			var extractPolicy = function(src, fb) {
				var s0 = src || {};
				var f0 = fb || {};
				var num = function(k, def) {
					var v = s0[k] != null ? s0[k] : f0[k];
					return (v != null && isFinite(Number(v))) ? Number(v) : def;
				};
				return {
					'1m': num('traffic_1m_days', 7),
					'1h': num('traffic_1h_days', 30),
					'1d': num('traffic_1d_days', 90),
					ld:   num('ledger_days', 35),
					app:  num('app_days', 7),
					pr:   num('presence_days', 7),
					dh:   num('dnshits_days', 30),
					wp:   num('wan_pulse_days', 7),
					kb:   num('log_max_kb', 256),
					ev:   num('evlog_max_lines', 800),
					dl:   num('dns_log_max_rows', 2000),
					fl:   num('flow_log_max_rows', 2000),
					ts2s: num('timeslice_2s_minutes', 5),
					bsec: normBsec(num('timeslice_bucket_sec', 60)),
					tsH:  num('timeslice_1m_hours', 24),
					tsF:  num('timeslice_1m_max_flows', 50),
					tsA:  num('timeslice_archive_days', 0)
				};
			};
			var readPolicy = function() {
				return {
					'1m': getSpVal('zora-sp-1m', 7),
					'1h': getSpVal('zora-sp-1h', 30),
					'1d': getSpVal('zora-sp-1d', 90),
					ld:   getSpVal('zora-sp-ld', 35),
					app:  getSpVal('zora-sp-app', 7),
					pr:   getSpVal('zora-sp-pr', 7),
					dh:   getSpVal('zora-sp-dh', 30),
					wp:   getSpVal('zora-sp-wp', 7),
					kb:   getSpVal('zora-sp-kb', 256),
					ev:   getSpVal('zora-sp-ev', 800),
					dl:   getSpVal('zora-sp-dl', 2000),
					fl:   getSpVal('zora-sp-fl', 2000),
					ts2s: getSpVal('zora-sp-ts2s-m', 5),
					bsec: normBsec(getSpVal('zora-sp-ts-bsec', 60)),
					tsH:  getSpVal('zora-sp-ts1m-h', 24),
					tsF:  getSpVal('zora-sp-ts1m-f', 50),
					tsA:  getSpVal('zora-sp-ts-archive', 0)
				};
			};
			var getBudgetCaps = function() {
				var st = (self.sysData && self.sysData.storage) || self.storageData || null;
				var caps = (self.getCaps && self.getCaps()) || {};
				var capsLoaded = Object.keys(caps).length > 0;
				var supports1s = !!(caps && caps.supports_1s_sampling === true)
					|| !!(zrpc && typeof zrpc.supports1sSampling === 'function' && zrpc.supports1sSampling())
					|| !!(zrpc && typeof zrpc.supportsLive1s === 'function' && zrpc.supportsLive1s());
				var hasItems = !!(st && Array.isArray(st.items));
				var hasHistoryDb = hasItems && st.items.some(function(i) { return !!(i && i.id === 'history_db'); });
				var hasSqlite = hasHistoryDb || supports1s || !hasItems;
				var has1s = supports1s || (!capsLoaded && hasSqlite);
				return { hasSqlite: hasSqlite, has1s: has1s };
			};
			// Empirically calibrated x86_64-musl (mallocng) VmRSS, SQLite WAL & gzip archive model (R^2 >= 0.998)
			var calcPolicyBudget = function(p) {
				var opts = arguments[1] || getBudgetCaps();
				var hasSqlite = opts.hasSqlite !== false;
				var has1s = opts.has1s !== undefined ? !!opts.has1s : hasSqlite;
				var d1m = p['1m'], d1h = p['1h'], d1d = p['1d'], dld = p.ld, dapp = p.app, dpr = p.pr, ddh = p.dh, dwp = p.wp;
				var kb = p.kb, ev = p.ev, dl = p.dl, fl = p.fl;
				var m2s = p.ts2s, bsec = normBsec(p.bsec), hours = p.tsH, flows = p.tsF, archiveDays = p.tsA;

				// General RAM: ring logs + TrafficRamState (+live.json) + SQLite VmRSS (cache_size=-2000) / legacy JSON
				var ringLogRam = (dl * 0.000445) + (fl * 0.000470) + (ev * 0.00028) +
					((dl * 0.000203) + (fl * 0.000275));
				var histRam = hasSqlite
					? (3.40 + 0.0018 * dapp + (ddh * 12 + dwp * 40) / 1024)
					: ((d1m * 60.96 + d1h * 26.16 + Math.min(dapp, 7) * 128.8 + Math.max(0, dapp - 7) * 25.09 + ddh * 12 + dwp * 40) / 1024);
				var genRam = ringLogRam + 0.41 + histRam;
				var genRamPeak = ringLogRam + 1.89 + histRam;

				// General Flash: ring logs gz + misc logs + SQLite (history.db+wal+shm, 90d hourly fold) + coexisting JSON checkpoints
				var miscFlash = (dl * 0.0000282) + (fl * 0.0000573) +
					(dld * 8 + ddh * 12 + dwp * 40) / 1024 + (kb * 2) / 1024 + (ev * 0.00022) + 0.30;
				var sqliteFlash = 0;
				var jsonFlash = 0;
				if (hasSqlite) {
					var appHr = Math.min(dapp, 90);
					var appFold = Math.max(0, dapp - 90);
					sqliteFlash = 0.40 + (d1m * 44.44 + d1h * 32.57 + d1d * 1.36 + appHr * 203.48 + appFold * 47.72 + dpr * 8.16) / 1024;
					jsonFlash = (d1m * 60.96 + d1h * 26.16 + d1d * 1.11 + appHr * 128.8 + appFold * 25.09 + dpr * 6.51) / 1024;
				} else {
					var appHrV3 = Math.min(dapp, 7);
					var appFoldV3 = Math.max(0, dapp - 7);
					jsonFlash = (d1m * 60.96 + d1h * 26.16 + d1d * 1.11 + appHrV3 * 128.8 + appFoldV3 * 25.09 + dpr * 6.51) / 1024;
				}
				var genFlash = miscFlash + sqliteFlash + jsonFlash;

				// Time-Slice 2s / 1s ring (typical 2s steady 15c×4a vs saturated 32c×8a; 2× frames when 1s enabled)
				var effF_2s = Math.min(flows, 50);
				var ram2sTyp = (m2s * 30 * (14.33 + effF_2s * 0.238)) / 1024;
				var peakFpm = has1s ? 60 : 30;
				var ram2sPeak = (m2s * peakFpm * (50.21 + flows * 0.245)) / 1024;

				// Time-Slice aggregated ring (hourly flush oscillates 1.0x -> 2.0x fph when archiving)
				var fph = 3600 / bsec;
				var aggFramesTyp = archiveDays > 0 ? (1.5 * fph) : (hours * fph);
				var aggFramesPeak = archiveDays > 0 ? (2.0 * fph) : (hours * fph);
				var effF_agg = Math.min(flows, 84);
				var ramAggTyp = (hours === 0 && archiveDays === 0) ? 0 : (aggFramesTyp * (22.9 + effF_agg * 0.178)) / 1024;
				var ramAggPeak = (hours === 0 && archiveDays === 0) ? 0 : (aggFramesPeak * (29.3 + flows * 0.235)) / 1024;

				// Time-Slice cold daily .jsonl.gz archive
				var perDayTyp = archiveDays > 0 ? ((3.65 + 0.0407 * effF_agg) * (60 / bsec)) : 0;
				var perDayPeak = archiveDays > 0 ? ((9.71 + 0.0375 * flows) * (60 / bsec)) : 0;
				var diskTsTyp = archiveDays > 0 ? (perDayTyp * archiveDays) : 0;
				var diskTsPeak = archiveDays > 0 ? (perDayPeak * archiveDays) : 0;

				var ramTotal = Math.max(0.5, genRam + ram2sTyp + ramAggTyp);
				var ramPeak = Math.max(0.5, genRamPeak + ram2sPeak + ramAggPeak);
				var diskTotal = Math.max(0, genFlash + diskTsTyp);
				var diskPeak = Math.max(0, genFlash + diskTsPeak);
				return {
					genRam: genRam, genRamPeak: genRamPeak,
					ram2s: ram2sTyp, ram2sTyp: ram2sTyp, ram2sPeak: ram2sPeak,
					ramAgg: ramAggTyp, ramAggTyp: ramAggTyp, ramAggPeak: ramAggPeak,
					ramTotal: ramTotal, ramPeak: ramPeak,
					genDisk: genFlash, genFlash: genFlash,
					sqliteFlash: sqliteFlash, jsonFlash: jsonFlash,
					diskPerDay: perDayTyp, perDayTyp: perDayTyp, diskPerDayPeak: perDayPeak, perDayPeak: perDayPeak,
					diskArchive: diskTsTyp, diskTsTyp: diskTsTyp, diskArchivePeak: diskTsPeak, diskTsPeak: diskTsPeak,
					diskTotal: diskTotal, diskPeak: diskPeak,
					hasSqlite: hasSqlite, has1s: has1s
				};
			};
			var getRouterRamMb = function() {
				var sysD = self.sysData || {};
				var h = sysD.health || {};
				var mem = (h.memory && typeof h.memory === 'object') ? h.memory : {};
				if (Number(mem.total_kb) > 0) return Number(mem.total_kb) / 1024;
				if (Number(h.mem_total_kb) > 0) return Number(h.mem_total_kb) / 1024;
				var fd = sysD.featuresData || {};
				if (Number(fd.mem_total_mb) > 0) return Number(fd.mem_total_mb);
				return 0;
			};
			var getDiskAvailMb = function() {
				var sysD = self.sysData || {};
				var h = sysD.health || {};
				var gwSt = (h.gateway && h.gateway.storage && typeof h.gateway.storage === 'object') ? h.gateway.storage : {};
				if (Number(gwSt.avail_kb) > 0) return Number(gwSt.avail_kb) / 1024;
				var st = sysD.storage || {};
				if (st.mount && Number(st.mount.avail_bytes) > 0) return Number(st.mount.avail_bytes) / 1048576;
				if (Number(st.avail_bytes) > 0) return Number(st.avail_bytes) / 1048576;
				if (Number(st.flash_free_bytes) > 0) return Number(st.flash_free_bytes) / 1048576;
				return 0;
			};
			var savedPolicy = extractPolicy((s.storage && s.storage.policy) || {});
			var applyDeltaBadge = function(el, deltaMb) {
				if (!el) return;
				if (Math.abs(deltaMb) >= 0.1) {
					var isUp = deltaMb > 0;
					el.textContent = (isUp ? '+' : '-') + fmtEstMb(Math.abs(deltaMb));
					el.className = 'zora-ts-calc-delta mono tabular ' + (isUp ? 'is-up' : 'is-down');
					el.hidden = false;
				} else {
					el.textContent = '';
					el.className = 'zora-ts-calc-delta mono tabular';
					el.hidden = true;
				}
			};
			var syncSliderUI = function(cur) {
				var setValText = function(id, txt) {
					var el = stPolicyBox.querySelector('[data-sp-val="' + id + '"]');
					if (el) el.textContent = txt;
				};
				var setFieldDisabled = function(id, dis) {
					var wrap = stPolicyBox.querySelector('[data-sp-field="' + id + '"]');
					if (wrap) wrap.classList.toggle('is-disabled', !!dis);
					var inp = document.getElementById(id);
					if (inp && inp.tagName && inp.tagName.toLowerCase() === 'input') inp.disabled = !!dis;
				};
				setValText('zora-sp-1m', fmtDays(cur['1m']));
				setValText('zora-sp-1h', fmtDays(cur['1h']));
				setValText('zora-sp-1d', fmtDays(cur['1d']));
				setValText('zora-sp-ld', fmtDays(cur.ld));
				setValText('zora-sp-app', fmtDays(cur.app));
				setValText('zora-sp-pr', fmtDays(cur.pr));
				setValText('zora-sp-dh', fmtDays(cur.dh));
				setValText('zora-sp-wp', fmtDays(cur.wp));
				setValText('zora-sp-kb', fmtKb(cur.kb));
				setValText('zora-sp-ev', fmtRows(cur.ev));
				setValText('zora-sp-dl', fmtRows(cur.dl));
				setValText('zora-sp-fl', fmtRows(cur.fl));
				setValText('zora-sp-ts2s-m', fmtMin(cur.ts2s));
				var tsOff = (cur.tsH === 0 && cur.tsA === 0);
				var tsHDisabled = (cur.tsA > 0);
				setFieldDisabled('zora-sp-ts-bsec', tsOff);
				setValText('zora-sp-ts-bsec', tsOff ? zi18n.t('st.ts_off') : fmtBsec(cur.bsec));
				var bsecSeg = document.getElementById('zora-sp-ts-bsec');
				if (bsecSeg) {
					bsecSeg.setAttribute('data-ts-bsec', String(cur.bsec));
					bsecSeg.querySelectorAll('[data-ts-bsec-opt]').forEach(function(opt) {
						var on = Number(opt.getAttribute('data-ts-bsec-opt')) === cur.bsec;
						opt.classList.toggle('is-active', on);
						opt.setAttribute('aria-pressed', on ? 'true' : 'false');
						opt.disabled = tsOff;
					});
				}
				setFieldDisabled('zora-sp-ts1m-h', tsHDisabled);
				setValText('zora-sp-ts1m-h', tsHDisabled ? zi18n.t('st.ts_1m_archived') : (cur.tsH === 0 ? zi18n.t('st.ts_off') : (cur.tsH + 'h')));
				setFieldDisabled('zora-sp-ts1m-f', tsOff);
				setValText('zora-sp-ts1m-f', L(cur.tsF + ' 条/切片', cur.tsF + ' / slice'));
				setValText('zora-sp-ts-archive', cur.tsA === 0 ? zi18n.t('st.ts_archive_off_short') : fmtDays(cur.tsA));
				stPolicyBox.querySelectorAll('.zora-sp-range').forEach(function(r) {
					var mn = Number(r.min), mx = Number(r.max), rv = Number(r.value);
					var pct = mx > mn ? Math.max(0, Math.min(100, ((rv - mn) / (mx - mn)) * 100)) : 0;
					r.style.setProperty('--pct', pct.toFixed(2) + '%');
				});
			};
			var syncTs1mEst = function(curPol) {
				var cur = curPol || readPolicy();
				syncSliderUI(cur);
				var customEl = document.getElementById('zora-ts-tier-custom');
				var matchedTier = false;
				stPolicyBox.querySelectorAll('[data-ts-tier]').forEach(function(b) {
					var t = TS_TIERS[b.getAttribute('data-ts-tier')];
					var match = !!(t && cur.ts2s === t.ts2s && cur.bsec === t.bsec && (t.tsA > 0 ? cur.tsA === t.tsA : (cur.tsA === 0 && cur.tsH === t.tsH)) && cur.tsF === t.tsF);
					if (match) matchedTier = true;
					b.classList.toggle('is-active', match);
					b.setAttribute('aria-pressed', match ? 'true' : 'false');
				});
				if (customEl) customEl.hidden = matchedTier;

				var budgetCaps = getBudgetCaps();
				var est = calcPolicyBudget(cur, budgetCaps);
				var base = calcPolicyBudget(savedPolicy, budgetCaps);

				var ramValEl = document.getElementById('zora-ts-calc-ram-val');
				var ramPctEl = document.getElementById('zora-ts-calc-ram-pct');
				var ramBarEl = document.getElementById('zora-ts-calc-ram-bar');
				var ramSubEl = document.getElementById('zora-ts-calc-ram-sub');
				var ramDeltaEl = document.getElementById('zora-ts-calc-ram-delta');
				if (ramValEl) ramValEl.textContent = '~' + fmtEstMb(est.ramTotal);
				if (ramSubEl) ramSubEl.textContent = zi18n.t('st.ts_calc_ram_split', { gen: fmtEstMb(est.genRam), m2s: fmtEstMb(est.ram2s), agg: fmtEstMb(est.ramAgg), peak: fmtEstMb(est.ramPeak) });
				applyDeltaBadge(ramDeltaEl, est.ramTotal - base.ramTotal);
				var routerRamMb = getRouterRamMb();
				if (routerRamMb > 0) {
					var ramPct = (est.ramTotal / routerRamMb) * 100;
					var ramPeakPct = (est.ramPeak / routerRamMb) * 100;
					if (ramPctEl) {
						ramPctEl.textContent = zi18n.t('st.ts_calc_of', { tot: fmtEstMb(routerRamMb), pct: fmtPct(ramPct) });
						ramPctEl.hidden = false;
					}
					if (ramBarEl) {
						ramBarEl.style.width = Math.max(2, Math.min(100, ramPct)).toFixed(1) + '%';
						ramBarEl.className = 'zora-ts-meter-fill ' + ((ramPct > 15 || ramPeakPct > 40) ? 'is-danger' : ((ramPct >= 5 || ramPeakPct > 25) ? 'is-warn' : 'is-ok'));
					}
				} else {
					if (ramPctEl) { ramPctEl.textContent = ''; ramPctEl.hidden = true; }
					if (ramBarEl) {
						var fbRamPct = Math.max(2, Math.min(100, (est.ramTotal / 128) * 100));
						ramBarEl.style.width = fbRamPct.toFixed(1) + '%';
						ramBarEl.className = 'zora-ts-meter-fill ' + ((est.ramTotal > 96 || est.ramPeak > 128) ? 'is-danger' : ((est.ramTotal >= 32 || est.ramPeak > 64) ? 'is-warn' : 'is-ok'));
					}
				}

				var diskValEl = document.getElementById('zora-ts-calc-disk-val');
				var diskPctEl = document.getElementById('zora-ts-calc-disk-pct');
				var diskBarEl = document.getElementById('zora-ts-calc-disk-bar');
				var diskSubEl = document.getElementById('zora-ts-calc-disk-sub');
				var diskDeltaEl = document.getElementById('zora-ts-calc-disk-delta');
				if (diskValEl) diskValEl.textContent = '~' + fmtEstMb(est.diskTotal);
				applyDeltaBadge(diskDeltaEl, est.diskTotal - base.diskTotal);
				if (diskSubEl) {
					diskSubEl.textContent = cur.tsA > 0
						? zi18n.t('st.ts_calc_disk_split', { gen: fmtEstMb(est.genDisk), arch: fmtEstMb(est.diskArchive), day: fmtEstMb(est.diskPerDay), days: cur.tsA, peak: fmtEstMb(est.diskPeak) })
						: zi18n.t('st.ts_calc_disk_off', { gen: fmtEstMb(est.genDisk) });
				}
				var diskAvailMb = getDiskAvailMb();
				if (diskAvailMb > 0) {
					var diskPct = (est.diskTotal / diskAvailMb) * 100;
					var diskPeakPct = (est.diskPeak / diskAvailMb) * 100;
					if (diskPctEl) {
						diskPctEl.textContent = zi18n.t('st.ts_calc_of_avail', { tot: fmtEstMb(diskAvailMb), pct: fmtPct(diskPct) });
						diskPctEl.hidden = false;
					}
					if (diskBarEl) {
						diskBarEl.style.width = Math.max(est.diskTotal > 0 ? 2 : 0, Math.min(100, diskPct)).toFixed(1) + '%';
						diskBarEl.className = 'zora-ts-meter-fill ' + ((diskPct > 80 || diskPeakPct > 100) ? 'is-danger' : ((diskPct >= 50 || diskPeakPct > 90) ? 'is-warn' : 'is-ok'));
					}
				} else {
					if (diskPctEl) { diskPctEl.textContent = ''; diskPctEl.hidden = true; }
					if (diskBarEl) {
						var fbDiskPct = Math.max(est.diskTotal > 0 ? 2 : 0, Math.min(100, (est.diskTotal / 1024) * 100));
						diskBarEl.style.width = fbDiskPct.toFixed(1) + '%';
						diskBarEl.className = 'zora-ts-meter-fill ' + ((est.diskTotal > 1024 || est.diskPeak > 2048) ? 'is-danger' : ((est.diskTotal >= 512 || est.diskPeak > 1024) ? 'is-warn' : 'is-ok'));
					}
				}
			};
			self._syncTs1mEst = syncTs1mEst;
			var syncPresetHighlight = function() {
				var cur = readPolicy();
				syncTs1mEst(cur);
				stPolicyBox.querySelectorAll('[data-st-preset]').forEach(function(b) {
					var p = ST_PRESETS[b.getAttribute('data-st-preset')];
					var match = !!(p && cur['1m'] === p['1m'] && cur['1h'] === p['1h'] && cur['1d'] === p['1d'] && cur.ld === p.ld && cur.app === p.app && cur.pr === p.pr && cur.dh === p.dh && cur.wp === p.wp && cur.kb === p.kb && cur.ev === p.ev && cur.dl === p.dl && cur.fl === p.fl && cur.ts2s === p.ts2s && cur.bsec === p.bsec && (p.tsA > 0 ? cur.tsA === p.tsA : (cur.tsA === 0 && cur.tsH === p.tsH)) && cur.tsF === p.tsF);
					b.classList.toggle('is-active', match);
					b.setAttribute('aria-pressed', match ? 'true' : 'false');
				});
			};
			stPolicyBox.addEventListener('input', syncPresetHighlight);
			stPolicyBox.addEventListener('change', syncPresetHighlight);
			var bsecSegEl = document.getElementById('zora-sp-ts-bsec');
			if (bsecSegEl) {
				bsecSegEl.addEventListener('click', function(ev) {
					var btn = ev.target && ev.target.closest ? ev.target.closest('[data-ts-bsec-opt]') : null;
					if (!btn || btn.disabled) return;
					setSpVal('zora-sp-ts-bsec', Number(btn.getAttribute('data-ts-bsec-opt')));
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					self.updateDirtyBar();
				});
			}
			stPolicyBox.querySelectorAll('[data-ts-tier]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var t = TS_TIERS[btn.getAttribute('data-ts-tier')];
					if (!t) return;
					setSpVal('zora-sp-ts2s-m', t.ts2s);
					setSpVal('zora-sp-ts-bsec', t.bsec);
					setSpVal('zora-sp-ts1m-h', t.tsH);
					setSpVal('zora-sp-ts1m-f', t.tsF);
					setSpVal('zora-sp-ts-archive', t.tsA);
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					self.updateDirtyBar();
					toast(L('已填入「' + t.label + '」采样档位，点击「保存策略」生效', 'Applied "' + t.label + '" Time-Slice profile — click Save Policy to apply'), 'info');
				});
			});
			stPolicyBox.querySelectorAll('[data-st-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var p = ST_PRESETS[btn.getAttribute('data-st-preset')];
					if (!p) return;
					setSpVal('zora-sp-1m', p['1m']);
					setSpVal('zora-sp-1h', p['1h']);
					setSpVal('zora-sp-1d', p['1d']);
					setSpVal('zora-sp-ld', p.ld);
					setSpVal('zora-sp-app', p.app);
					setSpVal('zora-sp-pr', p.pr);
					setSpVal('zora-sp-dh', p.dh);
					setSpVal('zora-sp-wp', p.wp);
					setSpVal('zora-sp-kb', p.kb);
					setSpVal('zora-sp-ev', p.ev);
					setSpVal('zora-sp-dl', p.dl);
					setSpVal('zora-sp-fl', p.fl);
					setSpVal('zora-sp-ts2s-m', p.ts2s);
					setSpVal('zora-sp-ts-bsec', p.bsec);
					setSpVal('zora-sp-ts1m-h', p.tsH);
					setSpVal('zora-sp-ts1m-f', p.tsF);
					setSpVal('zora-sp-ts-archive', p.tsA);
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					self.updateDirtyBar();
					toast(L('已填入「' + p.label + '」预设，点击「保存策略」生效', 'Applied "' + p.label + '" preset — click Save Policy to apply'), 'info');
				});
			});
			syncPresetHighlight();
			var spSaveBtn = document.getElementById('zora-sp-save');
			if (spSaveBtn) {
				spSaveBtn.addEventListener('click', function() {
					var specs = [
						{ id: 'zora-sp-1m',         key: 'traffic_1m_days',        min: 1,   max: 90,    label: L('1 分钟流量明细', '1m Traffic') },
						{ id: 'zora-sp-1h',         key: 'traffic_1h_days',        min: 7,   max: 365,   label: L('小时流量历史', 'Hourly Traffic') },
						{ id: 'zora-sp-1d',         key: 'traffic_1d_days',        min: 30,  max: 730,   label: L('每日流量汇总', 'Daily Traffic') },
						{ id: 'zora-sp-ld',         key: 'ledger_days',            min: 7,   max: 365,   label: L('代理节点账本', 'Proxy Ledger') },
						{ id: 'zora-sp-app',        key: 'app_days',               min: 3,   max: 365,   label: L('应用识别历史', 'App History') },
						{ id: 'zora-sp-pr',         key: 'presence_days',          min: 1,   max: 365,   label: L('在线状态记录', 'Presence History') },
						{ id: 'zora-sp-dh',         key: 'dnshits_days',           min: 1,   max: 365,   label: L('DNS 拦截历史', 'DNS Block History') },
						{ id: 'zora-sp-wp',         key: 'wan_pulse_days',         min: 1,   max: 90,    label: L('延迟监测历史', 'Latency History') },
						{ id: 'zora-sp-kb',         key: 'log_max_kb',             min: 64,  max: 16384, label: L('单日志上限 (KB)', 'Log Cap (KB)') },
						{ id: 'zora-sp-ev',         key: 'evlog_max_lines',        min: 200, max: 20000, label: L('运行日志条数', 'Event Log Lines') },
						{ id: 'zora-sp-dl',         key: 'dns_log_max_rows',       min: 500, max: 20000, label: L('DNS 查询日志条数', 'DNS Query Log Rows') },
						{ id: 'zora-sp-fl',         key: 'flow_log_max_rows',      min: 500, max: 20000, label: L('连接流日志条数', 'Flow History Rows') },
						{ id: 'zora-sp-ts2s-m',     key: 'timeslice_2s_minutes',   min: 5,   max: 60,    label: zi18n.t('st.ts_2s_min') },
						{ id: 'zora-sp-ts-bsec',    key: 'timeslice_bucket_sec',   min: 10,  max: 60,    label: zi18n.t('st.ts_bucket_sec'), snap: [10, 30, 60] },
						{ id: 'zora-sp-ts1m-h',     key: 'timeslice_1m_hours',     min: 0,   max: 48,    label: zi18n.t('st.ts_1m_hours') },
						{ id: 'zora-sp-ts1m-f',     key: 'timeslice_1m_max_flows', min: 10,  max: 500,   label: zi18n.t('st.ts_1m_flows') },
						{ id: 'zora-sp-ts-archive', key: 'timeslice_archive_days', min: 0,   max: 365,   label: zi18n.t('st.ts_archive_days') }
					];
					var payload = {};
					for (var si = 0; si < specs.length; si++) {
						var spc = specs[si];
						var el = document.getElementById(spc.id);
						var n = getSpVal(spc.id, NaN);
						if (!isFinite(n) || n < spc.min || n > spc.max) {
							toast(L(spc.label + ' 需在 ' + spc.min + '–' + spc.max + ' 范围内', spc.label + ' must be between ' + spc.min + ' and ' + spc.max), 'warn');
							if (el) { try { el.focus(); } catch (err) {} }
							return;
						}
						var rounded = Math.round(n);
						if (spc.snap && spc.snap.indexOf(rounded) === -1) {
							rounded = rounded <= 20 ? 10 : (rounded <= 45 ? 30 : 60);
						}
						payload[spc.key] = rounded;
					}
					spSaveBtn.disabled = true;
					zrpc.callStoragePolicySet(JSON.stringify(payload)).then(function(r) {
						var pol = (r && r.policy) || payload;
						setSpVal('zora-sp-1m', pol.traffic_1m_days);
						setSpVal('zora-sp-1h', pol.traffic_1h_days);
						setSpVal('zora-sp-1d', pol.traffic_1d_days);
						setSpVal('zora-sp-ld', pol.ledger_days);
						setSpVal('zora-sp-app', pol.app_days);
						setSpVal('zora-sp-pr', pol.presence_days);
						setSpVal('zora-sp-dh', pol.dnshits_days);
						setSpVal('zora-sp-wp', pol.wan_pulse_days != null ? pol.wan_pulse_days : payload.wan_pulse_days);
						setSpVal('zora-sp-kb', pol.log_max_kb);
						setSpVal('zora-sp-ev', pol.evlog_max_lines);
						setSpVal('zora-sp-dl', pol.dns_log_max_rows != null ? pol.dns_log_max_rows : payload.dns_log_max_rows);
						setSpVal('zora-sp-fl', pol.flow_log_max_rows != null ? pol.flow_log_max_rows : payload.flow_log_max_rows);
						setSpVal('zora-sp-ts2s-m', pol.timeslice_2s_minutes != null ? pol.timeslice_2s_minutes : payload.timeslice_2s_minutes);
						setSpVal('zora-sp-ts-bsec', pol.timeslice_bucket_sec != null ? pol.timeslice_bucket_sec : payload.timeslice_bucket_sec);
						setSpVal('zora-sp-ts1m-h', pol.timeslice_1m_hours != null ? pol.timeslice_1m_hours : payload.timeslice_1m_hours);
						setSpVal('zora-sp-ts1m-f', pol.timeslice_1m_max_flows != null ? pol.timeslice_1m_max_flows : payload.timeslice_1m_max_flows);
						setSpVal('zora-sp-ts-archive', pol.timeslice_archive_days != null ? pol.timeslice_archive_days : payload.timeslice_archive_days);
						savedPolicy = extractPolicy(pol, payload);
						if (self.sysData && self.sysData.storage) self.sysData.storage.policy = pol;
						syncPresetHighlight();
						spSaveBtn.classList.remove('is-dirty');
						self.updateDirtyBar();
						toast(L('存储保留策略已保存并生效', 'Storage retention policy saved'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						toast(e.message || L('保存策略失败', 'Failed to save storage policy'), 'danger');
					}).finally(function() {
						spSaveBtn.disabled = false;
					});
				});
			}
		}

		var trafficResetBtn = document.getElementById('zora-st-traffic-reset');
		if (trafficResetBtn) {
			trafficResetBtn.addEventListener('click', function() {
				zConfirm(
					L('实时流量曲线、1 分钟/小时/日历史流量（/etc/zora 与 /tmp）将被全部清零且无法恢复；不影响防火墙封禁、设备别名、QoS 或任何配置。', 'Live traffic ring and 1m/1h/1d traffic history (/etc/zora & /tmp) will be permanently wiped and cannot be recovered. Firewall rules, aliases, QoS & settings are untouched.'),
					{
						title: L('确认彻底清空全部流量统计？', 'Permanently reset all traffic stats?'),
						confirmText: L('确认彻底清空', 'Wipe Traffic Stats'),
						danger: true
					}
				).then(function(ok) {
					if (!ok) return;
					trafficResetBtn.disabled = true;
					return zrpc.callTrafficReset().then(function(res) {
						if (res && res.success === false) {
							throw new Error(res.error || L('重置流量统计失败', 'Failed to reset traffic stats'));
						}
						toast(L('全部流量统计已重置清零', 'All traffic stats have been reset'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						toast((e && e.message) || L('重置流量统计失败', 'Failed to reset traffic stats'), 'danger');
					}).finally(function() {
						trafficResetBtn.disabled = false;
					});
				});
			});
		}

		var bkExport = document.getElementById('zora-bk-export');
		if (bkExport) {
			bkExport.addEventListener('click', function() {
				bkExport.disabled = true;
				zrpc.callExportConfig().then(function(res) {
					if (!res || res.success === false || !res.data)
						throw new Error((res && res.error) || L('导出失败', 'Export failed'));
					var d = new Date();
					var p = function(x) { return (x < 10 ? '0' : '') + x; };
					var name = 'zora-backup-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.json';
					var jsonStr = JSON.stringify({ version: res.version || 1, data: res.data }, null, 2);
					var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
					var url = URL.createObjectURL(blob);
					var a = document.createElement('a');
					a.href = url;
					a.download = name;
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
					setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
					toast(L('已导出备份 ', 'Exported backup ') + name + ' (' + Math.max(1, Math.round(jsonStr.length / 1024)) + ' KB)', 'ok');
				}).catch(function(e) {
					toast(e.message || L('导出失败', 'Export failed'), 'danger');
				}).finally(function() { bkExport.disabled = false; });
			});
		}

		var bkFile = document.getElementById('zora-bk-file');
		var bkChip = document.getElementById('zora-bk-file-chip');
		if (bkFile && bkChip) {
			bkFile.addEventListener('change', function() {
				var f = bkFile.files && bkFile.files[0];
				if (!f) return;
				bkChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')';
				bkChip.classList.add('has-file');
				zConfirm(L('确认使用备份文件 ' + f.name + ' 覆盖当前全部配置与列表？', 'Overwrite current configuration with ' + f.name + '?'), {
					title: L('导入备份配置', 'Import Backup'),
					confirmText: L('覆盖导入', 'Import'),
					danger: true
				}).then(function(ok) {
					if (!ok) {
						bkFile.value = '';
						bkChip.textContent = L('未选择备份文件', 'No backup file selected');
						bkChip.classList.remove('has-file');
						return;
					}
					var sid = (window.L && window.L.env && window.L.env.sessionid) ? window.L.env.sessionid : '';
					var bkUrl = '/cgi-bin/zora-upload?name=zora-backup.json' + (sid ? ('&token=' + encodeURIComponent(sid)) : '');
					return fetch(bkUrl, {
						method: 'POST',
						body: f,
						headers: sid ? { 'X-Zora-Token': sid } : {},
						credentials: 'same-origin'
					}).then(function(r) {
						if (!r.ok) throw new Error(L('文件上传失败', 'Upload failed'));
						return zrpc.callImportFile('zora-backup.json');
					}).then(function(res) {
						bkFile.value = '';
						toast(L('配置已恢复 (' + (res.imported || 0) + ' 个模块)', 'Configuration restored (' + (res.imported || 0) + ' modules)'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						bkFile.value = '';
						bkChip.textContent = L('未选择备份文件', 'No backup file selected');
						bkChip.classList.remove('has-file');
						toast(e.message || L('恢复失败', 'Restore failed'), 'danger');
					});
				});
			});
		}

		var bkTxtBtn = document.getElementById('zora-bk-import-txt');
		if (bkTxtBtn) {
			bkTxtBtn.addEventListener('click', function() {
				var ta = document.getElementById('zora-bk-text');
				var payload = ta ? ta.value.trim() : '';
				if (!payload) { toast(L('请先粘贴备份 JSON 文本', 'Paste backup JSON text first'), 'warn'); return; }
				zConfirm(L('确认导入此备份并覆盖当前配置？', 'Import this backup and overwrite current configuration?'), {
					title: L('导入备份配置', 'Import Backup'),
					confirmText: L('覆盖导入', 'Import'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					bkTxtBtn.disabled = true;
					return zrpc.callImport(payload).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('导入失败', 'Import failed'));
						toast(L('已恢复 ' + (res.imported || 0) + ' 个配置模块', 'Restored ' + (res.imported || 0) + ' modules'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						toast(e.message || L('导入失败', 'Import failed'), 'danger');
					}).finally(function() { bkTxtBtn.disabled = false; });
				});
			});
		}
		this._consumePendingFocus();
	},

	/* ======================================================================
	   SECTION 7: LOGS CENTER (EVENT LOG | DNS QUERY LOG | FLOW HISTORY LOG)
	   ====================================================================== */
	renderLogs: function(silent) {
		var self = this;
		if (window._zoraPendingLogsSubtab) {
			this._logsSubtab = normalizeLogsSubtab(window._zoraPendingLogsSubtab);
			window._zoraPendingLogsSubtab = null;
		} else {
			this._logsSubtab = normalizeLogsSubtab(this._logsSubtab);
		}

		var subtabs = [
			{ id: 'events', label: zi18n.t('logs.tab_events') },
			{ id: 'dns',    label: zi18n.t('logs.tab_dns') },
			{ id: 'flows',  label: zi18n.t('logs.tab_flows') }
		];

		var autoOn = !!this._logsAuto;
		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<div class="zora-logs-subtabs-bar" style="grid-column:1 / -1;">' +
					'<div class="seg-control zora-logs-subtabs" role="tablist" aria-label="' + esc(zi18n.t('logs.title')) + '">' +
						subtabs.map(function(tab) {
							var on = self._logsSubtab === tab.id;
							return '<button type="button" class="seg-btn' + (on ? ' is-active' : '') + '" role="tab" data-logs-subtab="' + esc(tab.id) + '" aria-selected="' + (on ? 'true' : 'false') + '">' + esc(tab.label) + '</button>';
						}).join('') +
					'</div>' +
					'<div class="zora-logs-top-acts">' +
						'<button type="button" class="btn-tactile zora-logs-auto-btn' + (autoOn ? ' is-primary' : '') + '" id="zora-logs-auto" data-logs-auto="1" aria-pressed="' + (autoOn ? 'true' : 'false') + '">' + (autoOn ? '<span class="zora-logs-auto-dot" aria-hidden="true"></span>' : '') + '<span>' + esc(autoOn ? zi18n.t('logs.auto_on', { sec: getEvlogPollSec() }) : zi18n.t('logs.auto_off')) + '</span></button>' +
						'<button type="button" class="btn-tactile" id="zora-logs-refresh">' + esc(zi18n.t('common.refresh')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div id="zora-logs-panel" style="grid-column:1 / -1;"></div>' +
			'</div>';

		this.bodyEl.querySelectorAll('[data-logs-subtab]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.switchLogsSubtab(btn.getAttribute('data-logs-subtab') || 'events');
			});
		});

		var topAutoBtn = this.byId('zora-logs-auto');
		if (topAutoBtn) {
			topAutoBtn.addEventListener('click', function() {
				self._logsAuto = !self._logsAuto;
				self.syncLogsPollTimer();
				if (self._logsAuto && !self.isLogsAutoPausedByPage()) self.refreshActiveLogs();
			});
		}
		var topRefBtn = this.byId('zora-logs-refresh');
		if (topRefBtn) {
			topRefBtn.addEventListener('click', function() {
				topRefBtn.disabled = true;
				Promise.resolve(self.refreshActiveLogs()).finally(function() { topRefBtn.disabled = false; });
			});
		}

		this.renderActiveLogsPanel(silent);
		this.syncLogsPollTimer();
		this._consumePendingAnchor();
	},

	switchLogsSubtab: function(rawSub, silent) {
		var sub = normalizeLogsSubtab(rawSub);
		this._logsSubtab = sub;
		window._zoraPendingLogsSubtab = null;
		if (this.bodyEl) {
			this.bodyEl.querySelectorAll('[data-logs-subtab]').forEach(function(btn) {
				var on = btn.getAttribute('data-logs-subtab') === sub;
				btn.classList.toggle('is-active', on);
				btn.setAttribute('aria-selected', on ? 'true' : 'false');
			});
		}
		this.renderActiveLogsPanel(silent);
		this.syncLogsPollTimer();
	},

	renderActiveLogsPanel: function(silent) {
		if (this._logsSubtab === 'dns') this.renderLogsDnsPanel(silent);
		else if (this._logsSubtab === 'flows') this.renderLogsFlowsPanel(silent);
		else this.renderLogsEventsPanel(silent);
	},

	jumpToStorageRetention: function() {
		window._zoraSettingsAnchor = 'zora-st-policy-box';
		this.switchSection('system');
	},

	renderLogsEventsPanel: function(silent) {
		var self = this;
		var panel = this.byId('zora-logs-panel');
		if (!panel) return;
		var st = this._logsState || (this._logsState = {
			level: 'all', source: 'all', q: '', auto: false, debug: false,
			items: [], counts: {}, sources: {}, total: 0, limit: 200
		});

		var levels = [
			{ id: 'all',   label: L('全部', 'All') },
			{ id: 'error', label: 'Error' },
			{ id: 'warn',  label: 'Warn' },
			{ id: 'info',  label: 'Info' },
			{ id: 'debug', label: 'Debug' }
		];
		var sources = [
			{ id: 'all',    label: zi18n.t('logs.src_all') },
			{ id: 'auth',   label: zi18n.t('logs.src_auth') },
			{ id: 'action', label: zi18n.t('logs.src_action') },
			{ id: 'daemon', label: zi18n.t('logs.src_daemon') },
			{ id: 'system', label: zi18n.t('logs.src_system') }
		];

		panel.innerHTML =
			'<article class="bento-card zora-set-card">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(zi18n.t('logs.title')) + '</h2>' +
							'<span class="badge-pill tabular" id="zora-evlog-total">' + esc(String(st.total || 0)) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(zi18n.t('logs.desc')) + '</p>' +
					'</div>' +
					'<div class="zora-btn-row">' +
						'<button type="button" class="btn-tactile' + (st.debug ? ' is-primary' : '') + '" id="zora-evlog-debug" data-evlog-debug="1" aria-pressed="' + (st.debug ? 'true' : 'false') + '">' + esc(st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off')) + '</button>' +
						'<button type="button" class="btn-tactile" id="zora-evlog-export">' + esc(zi18n.t('logs.export')) + '</button>' +
						'<button type="button" class="btn-ghost is-danger-txt" id="zora-evlog-clear">' + esc(zi18n.t('logs.clear')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-evlog-toolbar">' +
					'<div class="seg-control" role="group" aria-label="' + esc(L('日志级别', 'Log level')) + '">' +
						levels.map(function(lv) {
							var active = st.level === lv.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-evlog-level="' + esc(lv.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
								'<span>' + esc(lv.label) + '</span>' +
								' <span class="zora-evlog-cnt tabular" data-evlog-cnt="' + esc(lv.id) + '"></span>' +
							'</button>';
						}).join('') +
					'</div>' +
					'<div class="seg-control" role="group" aria-label="' + esc(L('日志来源', 'Log source')) + '">' +
						sources.map(function(src) {
							var active = st.source === src.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-evlog-source="' + esc(src.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
								'<span>' + esc(src.label) + '</span>' +
								' <span class="zora-evlog-cnt zora-evlog-src-cnt tabular" data-evlog-src-cnt="' + esc(src.id) + '">0</span>' +
							'</button>';
						}).join('') +
					'</div>' +
					'<input type="text" class="zora-input zora-evlog-search" id="zora-evlog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.search')) + '" autocomplete="off">' +
				'</div>' +
				'<div class="zora-evlog-list-wrap">' +
					'<div class="zora-evlog-list" id="zora-evlog-list"></div>' +
					'<button type="button" class="zora-evlog-latest-btn" id="zora-evlog-latest" hidden>' + esc(L('回到最新', 'Jump to latest')) + '</button>' +
				'</div>' +
			'</article>';

		panel.querySelectorAll('[data-evlog-level]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var lv = btn.getAttribute('data-evlog-level') || 'all';
				if (st.level === lv) return;
				st.level = lv;
				panel.querySelectorAll('[data-evlog-level]').forEach(function(b) {
					var on = b === btn;
					b.classList.toggle('is-active', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				self.loadLogs(false);
			});
		});

		panel.querySelectorAll('[data-evlog-source]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var src = btn.getAttribute('data-evlog-source') || 'all';
				if (st.source === src) return;
				st.source = src;
				panel.querySelectorAll('[data-evlog-source]').forEach(function(b) {
					var on = b === btn;
					b.classList.toggle('is-active', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				self.loadLogs(false);
			});
		});

		var qInput = this.byId('zora-evlog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				if (self._logsSearchTimer) clearTimeout(self._logsSearchTimer);
				self._logsSearchTimer = setTimeout(function() {
					self._logsSearchTimer = null;
					if (self.section === 'logs' && self._logsSubtab === 'events') self.loadLogs(false);
				}, 250);
			});
		}

		var dbgBtn = this.byId('zora-evlog-debug');
		if (dbgBtn) {
			dbgBtn.addEventListener('click', function() {
				var next = !st.debug;
				dbgBtn.disabled = true;
				zrpc.callEvLogDebug(next ? '1' : '0').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('切换 Debug 失败', 'Failed to toggle Debug'));
					st.debug = (res && res.debug !== undefined) ? !!res.debug : next;
					dbgBtn.classList.toggle('is-primary', st.debug);
					dbgBtn.setAttribute('aria-pressed', st.debug ? 'true' : 'false');
					dbgBtn.textContent = st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off');
					toast(st.debug ? L('已开启 Debug 调试日志', 'Debug logging enabled') : L('已关闭 Debug 调试日志', 'Debug logging disabled'), 'ok');
					self.loadLogs(false);
				}).catch(function(e) {
					toast((e && e.message) || L('操作失败', 'Operation failed'), 'danger');
				}).finally(function() {
					dbgBtn.disabled = false;
				});
			});
		}

		var expBtn = this.byId('zora-evlog-export');
		if (expBtn) {
			expBtn.addEventListener('click', function() {
				self.exportLogs();
			});
		}

		var clrBtn = this.byId('zora-evlog-clear');
		if (clrBtn) {
			clrBtn.addEventListener('click', function() {
				zConfirm(zi18n.t('logs.confirm_clear'), {
					title: L('清空运行日志', 'Clear Event Log'),
					confirmText: L('确认清空', 'Clear'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					clrBtn.disabled = true;
					return zrpc.callEvLogClear().then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('清空失败', 'Clear failed'));
						toast(zi18n.t('logs.cleared'), 'ok');
						self.loadLogs(false);
					}).catch(function(e) {
						toast((e && e.message) || L('清空失败', 'Clear failed'), 'danger');
					}).finally(function() {
						clrBtn.disabled = false;
					});
				});
			});
		}

		var listEl = this.byId('zora-evlog-list');
		var latestBtn = this.byId('zora-evlog-latest');
		if (listEl) {
			listEl.addEventListener('scroll', function() {
				if (listEl._zoraJumpAt) {
					if (Date.now() - listEl._zoraJumpAt < 800) {
						if (listEl.scrollTop > 12) { self.updateLogsLatestButton(false); return; }
						listEl._zoraJumpAt = 0;
					} else {
						listEl._zoraJumpAt = 0;
					}
				}
				self.updateLogsLatestButton();
			}, { passive: true });
			var toggleRow = function(row) {
				var wrapEl = row && row.querySelector('.zora-evlog-meta-wrap');
				if (!wrapEl) return;
				var next = !row.classList.contains('is-open');
				row.classList.toggle('is-open', next);
				row.setAttribute('aria-expanded', next ? 'true' : 'false');
				setCollapseOpen(wrapEl, next);
			};
			listEl.addEventListener('click', function(ev) {
				if (ev.target && ev.target.closest && ev.target.closest('.zora-evlog-meta')) return;
				var row = ev.target && ev.target.closest ? ev.target.closest('.zora-evlog-row.is-expandable') : null;
				if (row) toggleRow(row);
			});
			listEl.addEventListener('keydown', function(ev) {
				if (ev.key !== 'Enter' && ev.key !== ' ') return;
				var row = ev.target && ev.target.closest ? ev.target.closest('.zora-evlog-row.is-expandable') : null;
				if (!row) return;
				ev.preventDefault();
				toggleRow(row);
			});
		}
		if (latestBtn) {
			latestBtn.addEventListener('click', function() {
				if (listEl) {
					listEl._zoraJumpAt = Date.now();
					var reduced = dom.prefersReducedMotion();
					if (typeof listEl.scrollTo === 'function') {
						try { listEl.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); } catch (e) { listEl.scrollTop = 0; }
					} else {
						listEl.scrollTop = 0;
					}
					listEl._zoraAway = false;
				}
				latestBtn.hidden = true;
				latestBtn.setAttribute('aria-hidden', 'true');
			});
		}

		this.syncLogsPollTimer();
		this.loadLogs(!silent);
	},

	/* ---- Sub-View 2: DNS Query Log (AdGuard Home style) ---- */
	renderLogsDnsPanel: function(silent) {
		var self = this;
		var panel = this.byId('zora-logs-panel');
		if (!panel) return;
		var st = this._dnsLogState || (this._dnsLogState = {
			q: '', client: '', status: 'all', qtype: 'all', offset: 0, limit: 50,
			total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true
		});

		var statuses = [
			{ id: 'all',      label: zi18n.t('logs.dns_status_all') },
			{ id: 'blocked',  label: zi18n.t('logs.dns_status_blocked') },
			{ id: 'allowed',  label: zi18n.t('logs.dns_status_allowed') },
			{ id: 'nxdomain', label: zi18n.t('logs.dns_status_nxdomain') },
			{ id: 'error',    label: zi18n.t('logs.dns_status_error') }
		];
		var qtypes = [
			{ id: 'all',   label: zi18n.t('logs.dns_qtype_all') },
			{ id: 'A',     label: 'A' },
			{ id: 'AAAA',  label: 'AAAA' },
			{ id: 'HTTPS', label: 'HTTPS' },
			{ id: 'CNAME', label: 'CNAME' },
			{ id: 'TXT',   label: 'TXT' },
			{ id: 'PTR',   label: 'PTR' }
		];

		panel.innerHTML =
			'<article class="bento-card zora-set-card">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(zi18n.t('logs.dns_title')) + '</h2>' +
							'<span class="badge-pill tabular" id="zora-dnslog-badge">' + esc(fmtNum(st.total || 0)) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(zi18n.t('logs.dns_desc')) + '</p>' +
					'</div>' +
				'</div>' +
				'<div class="zora-log-stats" id="zora-dnslog-stats">' +
					'<button type="button" class="zora-log-stat' + (st.status === 'all' ? ' is-active' : '') + '" data-dnslog-stat="all">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_total')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-total">0 / 2,000</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-danger' + (st.status === 'blocked' ? ' is-active' : '') + '" data-dnslog-stat="blocked">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_blocked')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-blocked">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-ok' + (st.status === 'allowed' ? ' is-active' : '') + '" data-dnslog-stat="allowed">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_allowed')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-allowed">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-warn' + (st.status === 'nxdomain' ? ' is-active' : '') + '" data-dnslog-stat="nxdomain">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_nxdomain')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-nxdomain">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-err' + (st.status === 'error' ? ' is-active' : '') + '" data-dnslog-stat="error">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_error')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-error">0</span>' +
					'</button>' +
				'</div>' +
				'<div class="zora-evlog-toolbar zora-ringlog-toolbar">' +
					'<input type="text" class="zora-input zora-evlog-search" id="zora-dnslog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.dns_search')) + '" autocomplete="off">' +
					'<div class="seg-control" role="group" aria-label="' + esc(zi18n.t('logs.dns_col_status')) + '">' +
						statuses.map(function(s) {
							var active = st.status === s.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-dnslog-status="' + esc(s.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(s.label) + '</button>';
						}).join('') +
					'</div>' +
					'<select class="zora-select zora-log-select" id="zora-dnslog-qtype" aria-label="' + esc(zi18n.t('logs.dns_col_type')) + '">' +
						qtypes.map(function(qt) {
							return '<option value="' + esc(qt.id) + '"' + (st.qtype === qt.id ? ' selected' : '') + '>' + esc(qt.label) + '</option>';
						}).join('') +
					'</select>' +
				'</div>' +
				'<div class="zora-ringlog-table-wrap" id="zora-dnslog-wrap">' +
					'<table class="zora-ringlog-table zora-dnslog-table">' +
						'<thead><tr>' +
							'<th class="col-time">' + esc(zi18n.t('logs.dns_col_time')) + '</th>' +
							'<th class="col-client">' + esc(zi18n.t('logs.dns_col_client')) + '</th>' +
							'<th class="col-domain">' + esc(zi18n.t('logs.dns_col_domain')) + '</th>' +
							'<th class="col-type">' + esc(zi18n.t('logs.dns_col_type')) + '</th>' +
							'<th class="col-status">' + esc(zi18n.t('logs.dns_col_status')) + '</th>' +
							'<th class="col-answers">' + esc(zi18n.t('logs.dns_col_answers')) + '</th>' +
						'</tr></thead>' +
						'<tbody id="zora-dnslog-tbody"></tbody>' +
					'</table>' +
				'</div>' +
				'<div class="zora-log-pager">' +
					'<div class="zora-log-pager-left">' +
						'<span class="zora-log-pager-info tabular" id="zora-dnslog-pager-info"></span>' +
						'<button type="button" class="btn-ghost is-xs zora-log-ret-link" data-log-goto-storage="1">' + esc(zi18n.t('logs.retention_link')) + '</button>' +
					'</div>' +
					'<div class="zora-log-pager-btns">' +
						'<button type="button" class="btn-tactile is-sm" id="zora-dnslog-prev" disabled>' + esc(zi18n.t('logs.page_prev')) + '</button>' +
						'<button type="button" class="btn-tactile is-sm" id="zora-dnslog-next" disabled>' + esc(zi18n.t('logs.page_next')) + '</button>' +
					'</div>' +
				'</div>' +
			'</article>';

		var applyStatus = function(nextStatus) {
			if (st.status === nextStatus) return;
			st.status = nextStatus;
			st.offset = 0;
			panel.querySelectorAll('[data-dnslog-status]').forEach(function(b) {
				var on = b.getAttribute('data-dnslog-status') === nextStatus;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			panel.querySelectorAll('[data-dnslog-stat]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-dnslog-stat') === nextStatus);
			});
			self.syncLogsPollTimer();
			self.loadDnsLog(false);
		};

		panel.querySelectorAll('[data-dnslog-status]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyStatus(btn.getAttribute('data-dnslog-status') || 'all'); });
		});
		panel.querySelectorAll('[data-dnslog-stat]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyStatus(btn.getAttribute('data-dnslog-stat') || 'all'); });
		});

		var qInput = this.byId('zora-dnslog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				st.offset = 0;
				if (self._dnsLogSearchTimer) clearTimeout(self._dnsLogSearchTimer);
				self._dnsLogSearchTimer = setTimeout(function() {
					self._dnsLogSearchTimer = null;
					if (self.section === 'logs' && self._logsSubtab === 'dns') { self.syncLogsPollTimer(); self.loadDnsLog(false); }
				}, 250);
			});
		}

		var qtSel = this.byId('zora-dnslog-qtype');
		if (qtSel) {
			qtSel.addEventListener('change', function() {
				st.qtype = qtSel.value || 'all';
				st.offset = 0;
				self.syncLogsPollTimer();
				self.loadDnsLog(false);
			});
		}

		var prevBtn = this.byId('zora-dnslog-prev');
		if (prevBtn) {
			prevBtn.addEventListener('click', function() {
				if (st.offset <= 0) return;
				st.offset = Math.max(0, st.offset - (st.limit || 50));
				self.syncLogsPollTimer();
				self.loadDnsLog(false);
			});
		}
		var nextBtn = this.byId('zora-dnslog-next');
		if (nextBtn) {
			nextBtn.addEventListener('click', function() {
				if (st.offset + (st.limit || 50) >= (st.matched || 0)) return;
				st.offset = st.offset + (st.limit || 50);
				self.syncLogsPollTimer();
				self.loadDnsLog(false);
			});
		}

		panel.querySelectorAll('[data-log-goto-storage]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.jumpToStorageRetention(); });
		});

		var tbody = this.byId('zora-dnslog-tbody');
		if (tbody) {
			tbody.addEventListener('click', function(ev) {
				var el = ev.target && ev.target.closest ? ev.target.closest('[data-copy-text]') : null;
				if (!el) return;
				var txt = el.getAttribute('data-copy-text') || '';
				if (txt) copyWithToast(txt, zi18n.t('logs.copied', { val: txt }), zi18n.t('logs.copy_failed'));
			});
		}

		this.loadDnsLog(!silent);
	},

	loadDnsLog: function(showSpinner) {
		var self = this;
		var st = this._dnsLogState;
		var reqSeq = ++this._dnsLogReqSeq;
		var tbody = this.byId('zora-dnslog-tbody');

		if (showSpinner && tbody) {
			tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="spinning">' + esc(zi18n.t('logs.dns_loading')) + '</div></td></tr>';
		}

		return safeCall(zrpc.callDnsLog({
			q: st.q || '',
			client: st.client || '',
			status: (st.status && st.status !== 'all') ? st.status : '',
			qtype: (st.qtype && st.qtype !== 'all') ? st.qtype : '',
			offset: String(st.offset || 0),
			limit: String(st.limit || 50)
		})).then(function(res) {
			if (reqSeq !== self._dnsLogReqSeq || self.section !== 'logs' || self._logsSubtab !== 'dns') return;
			var d = (res && typeof res === 'object') ? res : {};
			st.entries = Array.isArray(d.entries) ? d.entries : [];
			st.total = Number(d.total) || 0;
			st.matched = (d.matched != null) ? (Number(d.matched) || 0) : st.entries.length;
			st.offset = (d.offset != null) ? (Number(d.offset) || 0) : st.offset;
			st.limit = (d.limit != null && Number(d.limit) > 0) ? Number(d.limit) : (st.limit || 50);
			st.max_rows = (d.max_rows != null && Number(d.max_rows) > 0) ? Number(d.max_rows) : (st.max_rows || 2000);
			st.stats = (d.stats && typeof d.stats === 'object') ? d.stats : {};
			st.running = d.running !== false;
			self.paintDnsLogState();
		});
	},

	paintDnsLogState: function() {
		var st = this._dnsLogState || {};
		var stats = st.stats || {};
		var entries = st.entries || [];
		var total = Number(st.total) || 0;
		var matched = Number(st.matched) || 0;
		var maxRows = Number(st.max_rows) || 2000;
		var offset = Number(st.offset) || 0;
		var limit = Number(st.limit) || 50;
		var q = st.q || '';

		var badge = this.byId('zora-dnslog-badge');
		if (badge) badge.textContent = (matched !== total && total > 0) ? (fmtNum(matched) + ' / ' + fmtNum(total)) : fmtNum(total);

		var setTxt = function(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
		setTxt('zora-dnslog-st-total', fmtNum(total) + ' / ' + fmtNum(maxRows));
		setTxt('zora-dnslog-st-blocked', fmtNum(stats.blocked || 0));
		setTxt('zora-dnslog-st-allowed', fmtNum(stats.allowed || 0));
		setTxt('zora-dnslog-st-nxdomain', fmtNum(stats.nxdomain || 0));
		setTxt('zora-dnslog-st-error', fmtNum(stats.error || 0));

		var statusMeta = function(raw) {
			var s = String(raw || '').toLowerCase();
			if (s === 'blocked') return { cls: 'is-danger', lbl: zi18n.t('logs.dns_status_blocked') };
			if (s === 'allowed') return { cls: 'is-ok', lbl: zi18n.t('logs.dns_status_allowed') };
			if (s === 'nxdomain') return { cls: 'is-warn', lbl: zi18n.t('logs.dns_status_nxdomain') };
			if (s === 'error') return { cls: 'is-err', lbl: zi18n.t('logs.dns_status_error') };
			return { cls: '', lbl: raw || '-' };
		};

		var tbody = this.byId('zora-dnslog-tbody');
		if (tbody) {
			if (!entries.length) {
				tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="zora-empty">' + esc(zi18n.t('logs.dns_empty')) + '</div></td></tr>';
			} else {
				tbody.innerHTML = entries.map(function(e) {
					var row = e || {};
					var hms = fmtLogHms(row.ts);
					var fullTs = fmtLogTimeFull(row.ts);
					var cName = String(row.client_name || '').trim();
					var cIp = String(row.client_ip || '').trim();
					var showName = !!(cName && cName !== cIp);
					var domain = String(row.domain || '').trim();
					var qtype = String(row.qtype || 'A').toUpperCase();
					var sm = statusMeta(row.status);
					var stTip = [row.source ? ('src: ' + row.source) : '', row.rcode != null ? ('rcode: ' + row.rcode) : ''].filter(Boolean).join(' · ');
					var ansList = Array.isArray(row.answers) ? row.answers.filter(Boolean) : [];
					var ansStr = ansList.length ? ansList.join(', ') : '';

					return '<tr data-dns-status="' + esc(String(row.status || '').toLowerCase()) + '">' +
						'<td class="col-time mono tabular" title="' + esc(fullTs) + '">' + esc(hms) + '</td>' +
						'<td class="col-client">' +
							'<div class="zora-log-client">' +
								(showName ? '<span class="zora-log-client-name" title="' + esc(cName) + '">' + highlightLogText(cName, q) + '</span>' : '') +
								'<span class="zora-log-client-ip mono">' + highlightLogText(cIp || '—', q) + '</span>' +
							'</div>' +
						'</td>' +
						'<td class="col-domain">' +
							(domain
								? '<button type="button" class="zora-log-copy mono" data-copy-text="' + esc(domain) + '" title="' + esc(domain + ' · ' + zi18n.t('logs.copy_hint')) + '"><span>' + highlightLogText(domain, q) + '</span>' + COPY_SVG + '</button>'
								: '<span class="zora-muted-note">—</span>') +
						'</td>' +
						'<td class="col-type"><span class="zora-log-type mono">' + esc(qtype) + '</span></td>' +
						'<td class="col-status"><span class="zora-log-pill ' + sm.cls + '"' + (stTip ? (' title="' + esc(stTip) + '"') : '') + '>' + esc(sm.lbl) + '</span></td>' +
						'<td class="col-answers mono">' +
							(ansStr
								? '<span class="zora-log-answers" title="' + esc(ansStr) + '">' + highlightLogText(ansStr, q) + '</span>'
								: '<span class="zora-muted-note">—</span>') +
						'</td>' +
					'</tr>';
				}).join('');
			}
		}

		var pagerInfo = this.byId('zora-dnslog-pager-info');
		if (pagerInfo) {
			if (matched > 0 && entries.length > 0) {
				var from = offset + 1;
				var to = Math.min(matched, offset + entries.length);
				pagerInfo.textContent = zi18n.t('logs.page_showing', { from: fmtNum(from), to: fmtNum(to), total: fmtNum(matched) });
			} else {
				pagerInfo.textContent = zi18n.t('logs.page_empty');
			}
		}
		var prevBtn = this.byId('zora-dnslog-prev');
		var nextBtn = this.byId('zora-dnslog-next');
		if (prevBtn) prevBtn.disabled = offset <= 0;
		if (nextBtn) nextBtn.disabled = (offset + limit) >= matched;
	},

	/* ---- Sub-View 3: Flow History Log ---- */
	renderLogsFlowsPanel: function(silent) {
		var self = this;
		var panel = this.byId('zora-logs-panel');
		if (!panel) return;
		var st = this._flowLogState || (this._flowLogState = {
			q: '', client: '', mode: 'all', app: '', offset: 0, limit: 50,
			total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true
		});

		var modes = [
			{ id: 'all',    label: zi18n.t('logs.flow_mode_all') },
			{ id: 'proxy',  label: zi18n.t('logs.flow_mode_proxy') },
			{ id: 'direct', label: zi18n.t('logs.flow_mode_direct') }
		];

		panel.innerHTML =
			'<article class="bento-card zora-set-card">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(zi18n.t('logs.flow_title')) + '</h2>' +
							'<span class="badge-pill tabular" id="zora-flowlog-badge">' + esc(fmtNum(st.total || 0)) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(zi18n.t('logs.flow_desc')) + '</p>' +
					'</div>' +
				'</div>' +
				'<div class="zora-log-stats" id="zora-flowlog-stats">' +
					'<button type="button" class="zora-log-stat' + (st.mode === 'all' ? ' is-active' : '') + '" data-flowlog-stat="all">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_total')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-total">0 / 2,000</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-proxy' + (st.mode === 'proxy' ? ' is-active' : '') + '" data-flowlog-stat="proxy">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_proxy')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-proxy">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-direct' + (st.mode === 'direct' ? ' is-active' : '') + '" data-flowlog-stat="direct">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_direct')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-direct">0</span>' +
					'</button>' +
					'<div class="zora-log-stat is-static">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_bytes')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-bytes">0 B</span>' +
					'</div>' +
				'</div>' +
				'<div class="zora-evlog-toolbar zora-ringlog-toolbar">' +
					'<input type="text" class="zora-input zora-evlog-search" id="zora-flowlog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.flow_search')) + '" autocomplete="off">' +
					'<div class="seg-control" role="group" aria-label="' + esc(zi18n.t('logs.flow_col_route')) + '">' +
						modes.map(function(m) {
							var active = st.mode === m.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-flowlog-mode="' + esc(m.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(m.label) + '</button>';
						}).join('') +
					'</div>' +
				'</div>' +
				'<div class="zora-ringlog-table-wrap" id="zora-flowlog-wrap">' +
					'<table class="zora-ringlog-table zora-flowlog-table">' +
						'<thead><tr>' +
							'<th class="col-time">' + esc(zi18n.t('logs.flow_col_time')) + '</th>' +
							'<th class="col-client">' + esc(zi18n.t('logs.flow_col_client')) + '</th>' +
							'<th class="col-target">' + esc(zi18n.t('logs.flow_col_target')) + '</th>' +
							'<th class="col-app">' + esc(zi18n.t('logs.flow_col_app')) + '</th>' +
							'<th class="col-route">' + esc(zi18n.t('logs.flow_col_route')) + '</th>' +
							'<th class="col-traffic">' + esc(zi18n.t('logs.flow_col_traffic')) + '</th>' +
						'</tr></thead>' +
						'<tbody id="zora-flowlog-tbody"></tbody>' +
					'</table>' +
				'</div>' +
				'<div class="zora-log-pager">' +
					'<div class="zora-log-pager-left">' +
						'<span class="zora-log-pager-info tabular" id="zora-flowlog-pager-info"></span>' +
						'<button type="button" class="btn-ghost is-xs zora-log-ret-link" data-log-goto-storage="1">' + esc(zi18n.t('logs.retention_link')) + '</button>' +
					'</div>' +
					'<div class="zora-log-pager-btns">' +
						'<button type="button" class="btn-tactile is-sm" id="zora-flowlog-prev" disabled>' + esc(zi18n.t('logs.page_prev')) + '</button>' +
						'<button type="button" class="btn-tactile is-sm" id="zora-flowlog-next" disabled>' + esc(zi18n.t('logs.page_next')) + '</button>' +
					'</div>' +
				'</div>' +
			'</article>';

		var applyMode = function(nextMode) {
			if (st.mode === nextMode) return;
			st.mode = nextMode;
			st.offset = 0;
			panel.querySelectorAll('[data-flowlog-mode]').forEach(function(b) {
				var on = b.getAttribute('data-flowlog-mode') === nextMode;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			panel.querySelectorAll('[data-flowlog-stat]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-flowlog-stat') === nextMode);
			});
			self.syncLogsPollTimer();
			self.loadFlowLog(false);
		};

		panel.querySelectorAll('[data-flowlog-mode]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyMode(btn.getAttribute('data-flowlog-mode') || 'all'); });
		});
		panel.querySelectorAll('[data-flowlog-stat]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyMode(btn.getAttribute('data-flowlog-stat') || 'all'); });
		});

		var qInput = this.byId('zora-flowlog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				st.offset = 0;
				if (self._flowLogSearchTimer) clearTimeout(self._flowLogSearchTimer);
				self._flowLogSearchTimer = setTimeout(function() {
					self._flowLogSearchTimer = null;
					if (self.section === 'logs' && self._logsSubtab === 'flows') { self.syncLogsPollTimer(); self.loadFlowLog(false); }
				}, 250);
			});
		}

		var prevBtn = this.byId('zora-flowlog-prev');
		if (prevBtn) {
			prevBtn.addEventListener('click', function() {
				if (st.offset <= 0) return;
				st.offset = Math.max(0, st.offset - (st.limit || 50));
				self.syncLogsPollTimer();
				self.loadFlowLog(false);
			});
		}
		var nextBtn = this.byId('zora-flowlog-next');
		if (nextBtn) {
			nextBtn.addEventListener('click', function() {
				if (st.offset + (st.limit || 50) >= (st.matched || 0)) return;
				st.offset = st.offset + (st.limit || 50);
				self.syncLogsPollTimer();
				self.loadFlowLog(false);
			});
		}

		panel.querySelectorAll('[data-log-goto-storage]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.jumpToStorageRetention(); });
		});

		var tbody = this.byId('zora-flowlog-tbody');
		if (tbody) {
			tbody.addEventListener('click', function(ev) {
				var el = ev.target && ev.target.closest ? ev.target.closest('[data-copy-text]') : null;
				if (!el) return;
				var txt = el.getAttribute('data-copy-text') || '';
				if (txt) copyWithToast(txt, zi18n.t('logs.copied', { val: txt }), zi18n.t('logs.copy_failed'));
			});
		}

		this.loadFlowLog(!silent);
	},

	loadFlowLog: function(showSpinner) {
		var self = this;
		var st = this._flowLogState;
		var reqSeq = ++this._flowLogReqSeq;
		var tbody = this.byId('zora-flowlog-tbody');

		if (showSpinner && tbody) {
			tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="spinning">' + esc(zi18n.t('logs.flow_loading')) + '</div></td></tr>';
		}

		return safeCall(zrpc.callFlowLog({
			q: st.q || '',
			client: st.client || '',
			mode: (st.mode && st.mode !== 'all') ? st.mode : '',
			app: (st.app && st.app !== 'all') ? st.app : '',
			offset: String(st.offset || 0),
			limit: String(st.limit || 50)
		})).then(function(res) {
			if (reqSeq !== self._flowLogReqSeq || self.section !== 'logs' || self._logsSubtab !== 'flows') return;
			var d = (res && typeof res === 'object') ? res : {};
			st.entries = Array.isArray(d.entries) ? d.entries : [];
			st.total = Number(d.total) || 0;
			st.matched = (d.matched != null) ? (Number(d.matched) || 0) : st.entries.length;
			st.offset = (d.offset != null) ? (Number(d.offset) || 0) : st.offset;
			st.limit = (d.limit != null && Number(d.limit) > 0) ? Number(d.limit) : (st.limit || 50);
			st.max_rows = (d.max_rows != null && Number(d.max_rows) > 0) ? Number(d.max_rows) : (st.max_rows || 2000);
			st.stats = (d.stats && typeof d.stats === 'object') ? d.stats : {};
			st.running = d.running !== false;
			self.paintFlowLogState();
		});
	},

	paintFlowLogState: function() {
		var st = this._flowLogState || {};
		var stats = st.stats || {};
		var entries = st.entries || [];
		var total = Number(st.total) || 0;
		var matched = Number(st.matched) || 0;
		var maxRows = Number(st.max_rows) || 2000;
		var offset = Number(st.offset) || 0;
		var limit = Number(st.limit) || 50;
		var q = st.q || '';

		var badge = this.byId('zora-flowlog-badge');
		if (badge) badge.textContent = (matched !== total && total > 0) ? (fmtNum(matched) + ' / ' + fmtNum(total)) : fmtNum(total);

		var setTxt = function(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
		setTxt('zora-flowlog-st-total', fmtNum(total) + ' / ' + fmtNum(maxRows));
		setTxt('zora-flowlog-st-proxy', fmtNum(stats.proxy || 0));
		setTxt('zora-flowlog-st-direct', fmtNum(stats.direct || 0));
		setTxt('zora-flowlog-st-bytes', fmtBytes(stats.total_bytes || 0));

		var tbody = this.byId('zora-flowlog-tbody');
		if (tbody) {
			if (!entries.length) {
				tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="zora-empty">' + esc(zi18n.t('logs.flow_empty')) + '</div></td></tr>';
			} else {
				tbody.innerHTML = entries.map(function(e) {
					var row = e || {};
					var hms = fmtLogHms(row.ts);
					var fullTs = fmtLogTimeFull(row.ts);
					var dur = fmtFlowDuration(row.ts, row.start_ts);
					var cName = String(row.client_name || '').trim();
					var cIp = String(row.client_ip || '').trim();
					var showName = !!(cName && cName !== cIp);
					var domain = String(row.domain || '').trim();
					var dstIp = String(row.dst_ip || '').trim();
					var dstPort = Number(row.dst_port) || 0;
					var dstAddr = dstIp ? (dstPort > 0 ? (dstIp + ':' + dstPort) : dstIp) : '';
					var proto = String(row.proto || 'tcp').toUpperCase();
					var app = String(row.app || '').trim();
					var isProxy = String(row.mode || '').toLowerCase() === 'proxy';
					var routeParts = [String(row.outbound || '').trim(), String(row.node || '').trim()].filter(Boolean);
					var routeLabel = isProxy ? (routeParts.join(' · ') || zi18n.t('common.proxy')) : zi18n.t('common.direct');
					var up = Number(row.up) || 0;
					var dn = Number(row.dn) || 0;
					var totBytes = (row.bytes != null) ? (Number(row.bytes) || 0) : (up + dn);

					return '<tr data-flow-mode="' + (isProxy ? 'proxy' : 'direct') + '">' +
						'<td class="col-time mono tabular" title="' + esc(fullTs + (row.start_ts ? (' (start: ' + fmtLogTimeFull(row.start_ts) + ')') : '')) + '">' +
							'<div class="zora-log-time-col">' +
								'<span>' + esc(hms) + '</span>' +
								(dur ? '<span class="zora-log-dur">' + esc(dur) + '</span>' : '') +
							'</div>' +
						'</td>' +
						'<td class="col-client">' +
							'<div class="zora-log-client">' +
								(showName ? '<span class="zora-log-client-name" title="' + esc(cName) + '">' + highlightLogText(cName, q) + '</span>' : '') +
								'<span class="zora-log-client-ip mono">' + highlightLogText(cIp || '—', q) + '</span>' +
							'</div>' +
						'</td>' +
						'<td class="col-target">' +
							'<div class="zora-log-target">' +
								(domain
									? '<button type="button" class="zora-log-copy mono" data-copy-text="' + esc(domain) + '" title="' + esc(domain + ' · ' + zi18n.t('logs.copy_hint')) + '"><span>' + highlightLogText(domain, q) + '</span>' + COPY_SVG + '</button>'
									: '') +
								'<div class="zora-log-target-sub">' +
									'<span class="zora-log-proto mono">' + esc(proto) + '</span>' +
									(dstAddr
										? '<button type="button" class="zora-log-copy is-sub mono" data-copy-text="' + esc(dstAddr) + '" title="' + esc(dstAddr + ' · ' + zi18n.t('logs.copy_hint')) + '"><span>' + highlightLogText(dstAddr, q) + '</span>' + COPY_SVG + '</button>'
										: '<span class="zora-muted-note">—</span>') +
								'</div>' +
							'</div>' +
						'</td>' +
						'<td class="col-app">' +
							(app ? '<span class="zora-log-app" title="' + esc(app) + '">' + highlightLogText(app, q) + '</span>' : '<span class="zora-muted-note">—</span>') +
						'</td>' +
						'<td class="col-route">' +
							'<span class="zora-log-pill ' + (isProxy ? 'is-proxy' : 'is-direct') + '" title="' + esc(routeLabel) + '">' + highlightLogText(routeLabel, q) + '</span>' +
						'</td>' +
						'<td class="col-traffic mono tabular">' +
							'<div class="zora-log-traffic">' +
								'<span class="zora-log-bytes-tot">' + esc(fmtBytes(totBytes)) + '</span>' +
								'<span class="zora-log-bytes-sub"><span class="zora-dir-dn">&darr; ' + esc(fmtBytes(dn)) + '</span> / <span class="zora-dir-up">&uarr; ' + esc(fmtBytes(up)) + '</span></span>' +
							'</div>' +
						'</td>' +
					'</tr>';
				}).join('');
			}
		}

		var pagerInfo = this.byId('zora-flowlog-pager-info');
		if (pagerInfo) {
			if (matched > 0 && entries.length > 0) {
				var from = offset + 1;
				var to = Math.min(matched, offset + entries.length);
				pagerInfo.textContent = zi18n.t('logs.page_showing', { from: fmtNum(from), to: fmtNum(to), total: fmtNum(matched) });
			} else {
				pagerInfo.textContent = zi18n.t('logs.page_empty');
			}
		}
		var prevBtn = this.byId('zora-flowlog-prev');
		var nextBtn = this.byId('zora-flowlog-next');
		if (prevBtn) prevBtn.disabled = offset <= 0;
		if (nextBtn) nextBtn.disabled = (offset + limit) >= matched;
	},

	loadLogs: function(showSpinner) {
		var self = this;
		var st = this._logsState;
		var reqSeq = ++this._logsReqSeq;
		var listEl = this.byId('zora-evlog-list');

		if (showSpinner && listEl) {
			listEl.innerHTML = '<div style="padding:24px 12px;display:grid;place-items:center;"><div class="spinning">' + esc(zi18n.t('logs.loading')) + '</div></div>';
			var latestBtn = this.byId('zora-evlog-latest');
			if (latestBtn) latestBtn.hidden = true;
		}

		var lvlParam = (st.level && st.level !== 'all') ? st.level : '';
		var srcParam = (st.source && st.source !== 'all') ? st.source : '';
		var qParam = st.q || '';
		var limParam = String(st.limit || 200);

		return safeCall(zrpc.callEvLogList(lvlParam, srcParam, qParam, limParam)).then(function(res) {
			if (reqSeq !== self._logsReqSeq || self.section !== 'logs' || self._logsSubtab !== 'events') return;
			var data = (res && typeof res === 'object') ? res : {};
			var items = Array.isArray(data.entries)
				? data.entries
				: (Array.isArray(data.logs) ? data.logs : (Array.isArray(data.items) ? data.items : []));
			var counts = (data.counts && typeof data.counts === 'object') ? data.counts : {};
			var sources = (data.sources && typeof data.sources === 'object') ? data.sources : {};
			var countSum = (Number(counts.error) || 0) + (Number(counts.warn) || 0) + (Number(counts.info) || 0) + (Number(counts.debug) || 0);
			var total = (data.total != null)
				? Number(data.total)
				: (counts.all != null ? Number(counts.all) : (countSum || items.length));

			st.items = items;
			st.counts = counts;
			st.sources = sources;
			st.total = total;
			if (data.debug !== undefined) st.debug = !!data.debug;
			else if (data.debug_enabled !== undefined) st.debug = !!data.debug_enabled;

			self.paintLogsState();
		});
	},

	paintLogsState: function() {
		var st = this._logsState;
		var counts = st.counts || {};
		var items = st.items || [];
		var total = Number(st.total) || 0;

		var totalEl = this.byId('zora-evlog-total');
		if (totalEl) {
			totalEl.textContent = (items.length !== total && total > 0)
				? (items.length + ' / ' + total)
				: String(total || items.length);
		}

		var dbgBtn = this.byId('zora-evlog-debug');
		if (dbgBtn) {
			dbgBtn.classList.toggle('is-primary', !!st.debug);
			dbgBtn.setAttribute('aria-pressed', st.debug ? 'true' : 'false');
			dbgBtn.textContent = st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off');
		}

		var sumAll = (counts.all != null)
			? Number(counts.all)
			: ((Number(counts.error) || 0) + (Number(counts.warn) || 0) + (Number(counts.info) || 0) + (Number(counts.debug) || 0) || total);
		var cntMap = {
			all: sumAll,
			error: Number(counts.error) || 0,
			warn: Number(counts.warn) || 0,
			info: Number(counts.info) || 0,
			debug: Number(counts.debug) || 0
		};
		this.bodyEl.querySelectorAll('[data-evlog-cnt]').forEach(function(el) {
			var k = el.getAttribute('data-evlog-cnt');
			var v = cntMap[k];
			el.textContent = (v !== undefined) ? String(v) : '';
		});

		var srcs = st.sources || {};
		var srcSum = (Number(srcs.auth) || 0) + (Number(srcs.action) || 0) + (Number(srcs.daemon) || 0) + (Number(srcs.system) || 0);
		var srcMap = {
			all: (srcs.all != null) ? Number(srcs.all) : (srcSum || sumAll),
			auth: Number(srcs.auth) || 0,
			action: Number(srcs.action) || 0,
			daemon: Number(srcs.daemon) || 0,
			system: Number(srcs.system) || 0
		};
		this.bodyEl.querySelectorAll('[data-evlog-src-cnt]').forEach(function(el) {
			var k = el.getAttribute('data-evlog-src-cnt');
			var v = srcMap[k];
			el.textContent = (v !== undefined) ? String(v) : '0';
		});

		var listEl = this.byId('zora-evlog-list');
		if (listEl) {
			var prevScroll = Number(listEl.scrollTop) || 0;
			var wasAway = prevScroll > 12;
			var first = items.length ? (items[0] || {}) : {};
			var newKey = items.length ? [first.ts || first.time || first.timestamp || '', first.event || first.evt || first.type || '', first.msg || first.message || first.detail || ''].join('|') : '';
			listEl.innerHTML = this.renderLogRowsHtml(items, st.q || '');
			listEl._zoraTopKey = newKey;
			if (wasAway) {
				listEl.scrollTop = prevScroll;
				this.updateLogsLatestButton(true);
			} else {
				listEl.scrollTop = 0;
				this.updateLogsLatestButton(false);
			}
		}
	},

	renderLogRowsHtml: function(items, query) {
		if (!items || !items.length) {
			return '<div class="zora-empty">' + esc(zi18n.t('logs.empty')) + '</div>';
		}
		var q = (query === undefined) ? (((this && this._logsState) && this._logsState.q) || '') : query;
		return items.map(function(e, idx) {
			var row = e || {};
			var ts = fmtLogTime(row.ts || row.time || row.timestamp);
			var lvl = normalizeLogLevel(row.level);
			var lvlTxt = lvl.toUpperCase();
			var srcTxt = logSourceLabel(row.source || row.src || 'system');
			var evtTxt = String(row.event || row.evt || row.type || '').trim();
			var geoInner = formatGeoHtml(row.geo, row.cc || row.country_code);
			var msgTxt = String(row.msg || row.message || row.detail || '').trim();
			var hasMeta = hasLogMeta(row.meta);
			var metaStr = hasMeta ? formatLogMeta(row.meta) : '';
			var geoHtml = geoInner ? ('<span class="zora-muted-note" style="margin-right:6px;">' + geoInner + '</span>') : '';
			var msgHtml = highlightLogText(msgTxt, q);

			return '<div class="zora-evlog-row' + (hasMeta ? ' is-expandable' : '') + '" data-evlog-lv="' + esc(lvl) + '" data-evlog-idx="' + idx + '"' +
				(hasMeta ? ' role="button" tabindex="0" aria-expanded="false"' : '') + '>' +
				'<div class="zora-evlog-main">' +
					'<span class="zora-evlog-ts">' + esc(ts) + '</span>' +
					'<span class="zora-evlog-lvl is-' + esc(lvl) + '">' + esc(lvlTxt) + '</span>' +
					'<span class="zora-evlog-src">' + esc(srcTxt) + '</span>' +
					'<span class="zora-evlog-evt" title="' + esc(evtTxt || '-') + '">' + esc(evtTxt || '-') + '</span>' +
					'<span class="zora-evlog-msg">' + geoHtml + msgHtml + '</span>' +
				'</div>' +
				(hasMeta ? '<div class="zora-collapse zora-evlog-meta-wrap" aria-hidden="true" inert><div class="zora-collapse-inner"><pre class="zora-evlog-meta">' + esc(metaStr) + '</pre></div></div>' : '') +
			'</div>';
		}).join('');
	},

	exportLogs: function() {
		var st = this._logsState || {};
		var items = st.items || [];
		if (!items.length) {
			toast(L('当前没有可导出的日志', 'No log entries to export'), 'warn');
			return;
		}
		var pad = function(s, n) {
			var str = String(s || '');
			while (str.length < n) str += ' ';
			return str;
		};
		var lines = items.map(function(e) {
			var row = e || {};
			var ts = fmtLogTimeFull(row.ts || row.time || row.timestamp);
			var lvl = normalizeLogLevel(row.level).toUpperCase();
			var src = String(row.source || row.src || 'system').toLowerCase();
			var evt = String(row.event || row.evt || row.type || '-').trim();
			var msg = String(row.msg || row.message || row.detail || '').replace(/\r?\n/g, ' ').trim();
			var meta = formatLogMetaInline(row.meta);
			return ts + ' [' + pad(lvl, 5) + '] [' + pad(src, 6) + '] ' + evt + (msg ? (' - ' + msg) : '') + (meta ? (' ' + meta) : '');
		});
		var now = new Date();
		var p = function(x) { return (x < 10 ? '0' : '') + x; };
		var stamp = now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate()) + '-' + p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds());
		var filename = 'zora-logs-' + stamp + '.log';
		var blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		toast(zi18n.t('logs.exported', { count: items.length }), 'ok');
	}
});
