'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.live_chart as zlc';
'require zora.ui_controls as zui';

var esc = zrpc.esc, safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate, fmtTime = zrpc.fmtTime, stripEmoji = zrpc.stripEmoji, toast = zrpc.toast;

// Default 8 client-side connectivity targets (fast zero-redirect CDN/204 endpoints; warm HTTP RTT after 1st TLS handshake)
var DEFAULT_SITE_PROBES = [
	{ id: 'taobao',     group: 'cn',   icon: 'taobao',     zh: '淘宝',       en: 'Taobao',     url: 'https://g.alicdn.com/favicon.ico',                                                             builtin: true, enabled: true },
	{ id: 'wechat',     group: 'cn',   icon: 'wechat',     zh: '微信',       en: 'WeChat',     url: 'https://res.wx.qq.com/a/wx_fed/assets/res/NTI4MWU5.ico',                                       builtin: true, enabled: true },
	{ id: 'bytedance',  group: 'cn',   icon: 'bytedance',  zh: '字节',       en: 'ByteDance',  url: 'https://lf3-cdn-tos.bytescm.com/obj/static/xitu_juejin_web/static/favicons/favicon-32x32.png', builtin: true, enabled: true },
	{ id: 'bilibili',   group: 'cn',   icon: 'bilibili',   zh: '哔哩哔哩',   en: 'Bilibili',   url: 'https://www.bilibili.com/favicon.ico',                                                          builtin: true, enabled: true },
	{ id: 'github',     group: 'intl', icon: 'github',     zh: 'GitHub',     en: 'GitHub',     url: 'https://github.githubassets.com/favicons/favicon.svg',                                         builtin: true, enabled: true },
	{ id: 'cloudflare', group: 'intl', icon: 'cloudflare', zh: 'Cloudflare', en: 'Cloudflare', url: 'https://cp.cloudflare.com/generate_204',                                                       builtin: true, enabled: true },
	{ id: 'google',     group: 'intl', icon: 'google',     zh: 'Google',     en: 'Google',     url: 'https://www.google.com/generate_204',                                                          builtin: true, enabled: true },
	{ id: 'youtube',    group: 'intl', icon: 'youtube',    zh: 'YouTube',    en: 'YouTube',    url: 'https://www.youtube.com/generate_204',                                                         builtin: true, enabled: true }
];
var DEFAULT_SITE_PROBE_MAP = {};
DEFAULT_SITE_PROBES.forEach(function(s) { DEFAULT_SITE_PROBE_MAP[s.id] = s; });
var MAX_SITE_PROBES = 16;

function cloneSiteProbe(s) {
	return {
		id: s.id,
		group: s.group,
		icon: s.icon || '',
		name: s.name || s.en || s.zh || s.id,
		zh: s.zh || '',
		en: s.en || '',
		url: s.url,
		builtin: !!s.builtin,
		enabled: s.enabled !== false
	};
}

function getDefaultSiteProbes() {
	return DEFAULT_SITE_PROBES.map(cloneSiteProbe);
}

function getConfiguredSiteProbes() {
	var saved = (typeof zrpc.getSiteProbes === 'function') ? zrpc.getSiteProbes() : null;
	if (!Array.isArray(saved) || !saved.length) return getDefaultSiteProbes();
	var out = [], seen = Object.create(null);
	for (var i = 0; i < saved.length && out.length < MAX_SITE_PROBES; i++) {
		var item = saved[i];
		if (!item || typeof item !== 'object') continue;
		var id = String(item.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
		if (!id || seen[id]) continue;
		var def = Object.prototype.hasOwnProperty.call(DEFAULT_SITE_PROBE_MAP, id) ? DEFAULT_SITE_PROBE_MAP[id] : null;
		var url = String(item.url || (def ? def.url : '')).trim();
		if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) continue;
		var grp = (item.group === 'cn' || item.group === 'intl') ? item.group : (def ? def.group : 'intl');
		var enabled = item.enabled !== false;
		if (def) {
			var defZh = (typeof item.zh === 'string' && item.zh.trim()) ? item.zh.trim() : def.zh;
			var defEn = (typeof item.en === 'string' && item.en.trim()) ? item.en.trim() : def.en;
			var defName = (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : defEn;
			out.push({
				id: id, group: grp, icon: String(item.icon || def.icon || '').trim(),
				name: defName, zh: defZh, en: defEn, url: url, builtin: true, enabled: enabled
			});
		} else {
			var name = String(item.name || item.zh || item.en || id).trim();
			if (!name) continue;
			out.push({
				id: id, group: grp, icon: String(item.icon || '').trim(),
				name: name, zh: String(item.zh || name).trim(), en: String(item.en || name).trim(),
				url: url, builtin: false, enabled: enabled
			});
		}
		seen[id] = true;
	}
	return out.length ? out : getDefaultSiteProbes();
}

function getEnabledSiteProbes() {
	return getConfiguredSiteProbes().filter(function(s) { return s.enabled !== false; });
}

function findSiteProbeById(siteId) {
	var id = String(siteId || '');
	if (!id) return null;
	var list = getConfiguredSiteProbes();
	for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
	return null;
}

function siteProbeLabel(s) {
	if (!s) return '';
	return s.builtin ? L(s.zh || s.name || s.id, s.en || s.name || s.id) : (s.name || s.id);
}
var WP_PROBE_TIMEOUT_MS = 4500;
var WP_WARM_WINDOW_MS = 45000;
var WP_SITE_SLOTS = 12;
var WP_SITE_HIST_MAX = WP_SITE_SLOTS;
function getSiteProbeMs() {
	var sec = (typeof zrpc.getSiteProbeSec === 'function') ? zrpc.getSiteProbeSec() : 30;
	return sec > 0 ? (sec * 1000) : 0;
}
function getDnsPollSecSafe() {
	var sec = (typeof zrpc.getDnsPollSec === 'function') ? Number(zrpc.getDnsPollSec()) : 3;
	return (sec === 0 || sec === 1 || sec === 3 || sec === 10) ? sec : 3;
}
function getDnsPollMs() {
	var sec = getDnsPollSecSafe();
	return sec > 0 ? (sec * 1000) : 0;
}

function wpCopy(text, label) {
	var v = String(text || '').trim(); if (!v) return;
	var en = zi18n.isEn();
	dom.copyText(v, function() { toast(en ? ('Copied ' + (label || v)) : ('已复制 ' + (label || v)), 'ok'); }, function() { toast(en ? 'Copy failed' : '复制失败', 'warn'); });
}

function wpTickGradeCls(ok, ms) {
	if (!ok || ms == null || !isFinite(Number(ms))) return 'is-bad';
	var n = Number(ms);
	if (n < 80) return 'is-ok';
	if (n <= 200) return 'is-warn';
	return 'is-bad';
}

function wpSiteStateCls(st) {
	if (!st || st.state === 'idle' || st.state === 'probing') return 'is-probing';
	return wpTickGradeCls(st.state === 'ok', st.ms);
}

function wpFetchTimeout(url, opts, timeoutMs) {
	var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
	var timer = ctrl ? setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, timeoutMs || WP_PROBE_TIMEOUT_MS) : null;
	var o = Object.assign({ cache: 'no-store', credentials: 'omit' }, opts || {});
	if (ctrl) o.signal = ctrl.signal;
	return fetch(url, o).finally(function() { if (timer) clearTimeout(timer); });
}

function parseCfTrace(txt) {
	var out = {};
	String(txt || '').split(/\r?\n/).forEach(function(line) {
		var i = line.indexOf('=');
		if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
	});
	return out;
}

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function confirmDestructive(opts) {
	var en = zi18n.isEn(), o = opts || {};
	var title = o.title || (en ? 'Confirm Action' : '确认操作');
	var message = o.message || '', confirmText = o.confirmText || (en ? 'Confirm' : '确认');
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.confirm === 'function') {
		try {
			return Promise.resolve(window.ZoraShell.confirm({
				title: title, message: message, danger: true, confirmText: confirmText,
				cancelText: o.cancelText || (en ? 'Cancel' : '取消')
			})).then(function(ok) { return !!ok; }).catch(function() { return false; });
		} catch (e) {}
	}
	if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
		try { return Promise.resolve(!!window.confirm((title ? title + '\n\n' : '') + message)); } catch (e2) {}
	}
	return Promise.resolve(false);
}
function isCoarseTouchEvent(ev) {
	try {
		if (ev && ev.pointerType === 'touch') return true;
		return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
	} catch (e) { return false; }
}
function pad2(x) { return (x < 10 ? '0' : '') + x; }
function ingressTagHtml(f) {
	if (!f || !f.ingress_tag) return '';
	var tag = String(f.ingress_tag);
	var tip = L(tag + ' 隧道入口 · 方向按家庭宽带出口统计（访问家里影音/NAS 记为宽带上传）', tag + ' tunnel ingress · Directions reflect home WAN exit (LAN media/NAS counts as WAN upload)');
	return '<span class="zora-ingress-tag' + (f.ingress ? (' is-' + esc(f.ingress)) : '') + '" title="' + esc(tip) + '">' + esc(tag) + '</span>';
}
function filterSchedTemplates(rules) { return Array.isArray(rules) ? rules.filter(function(r) { return r && (r.is_template || !r.mac); }) : []; }

function formatSchedDays(days, en) {
	var list = Array.isArray(days) ? days.map(Number).filter(function(n) { return isFinite(n) && n >= 0 && n <= 6; }) : [];
	if (!list.length) return '';
	var uniq = {}; list.forEach(function(d) { uniq[d] = true; });
	var keys = Object.keys(uniq).map(Number);
	if (keys.length === 7) return en ? 'Daily' : '每天';
	if (keys.length === 5 && uniq[1] && uniq[2] && uniq[3] && uniq[4] && uniq[5]) return en ? 'Weekdays' : '工作日';
	if (keys.length === 2 && uniq[0] && uniq[6]) return en ? 'Weekends' : '周末';
	var dayZh = ['日', '一', '二', '三', '四', '五', '六'], dayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	return [1, 2, 3, 4, 5, 6, 0].filter(function(d) { return !!uniq[d]; }).map(function(d) { return en ? dayEn[d] : ('周' + dayZh[d]); }).join(' ');
}

function schedModeOf(rule) {
	if (!rule) return 'weekly';
	return (rule.mode === 'monthly' || rule.mode === 'once') ? rule.mode : 'weekly';
}

function normSchedMonthDays(raw) {
	var src = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[^0-9]+/);
	var seen = {}, out = [];
	src.forEach(function(v) {
		var n = Number(v);
		if (isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 31 && !seen[n]) { seen[n] = true; out.push(n); }
	});
	return out.sort(function(a, b) { return a - b; });
}

function formatSchedMonthLabel(raw, en) {
	var days = normSchedMonthDays(raw);
	if (!days.length) return en ? 'Monthly' : '每月';
	return en ? ('Monthly ' + days.join(', ')) : ('每月 ' + days.join('、') + ' 日');
}

function formatSchedWeekLabel(days, en) {
	var src = Array.isArray(days) ? days : String(days == null ? '' : days).split(/[^0-9]+/);
	var seen = {}, list = [];
	src.forEach(function(v) {
		var n = Number(v);
		if (isFinite(n) && Math.floor(n) === n && n >= 0 && n <= 6 && !seen[n]) { seen[n] = true; list.push(n); }
	});
	if (!list.length) return '';
	if ([0,1,2,3,4,5,6].every(function(d) { return seen[d]; })) return en ? 'Daily' : '每天';
	if ([1,2,3,4,5].every(function(d) { return seen[d]; }) && list.length === 5) return en ? 'Weekdays' : '每周一~五';
	if (seen[0] && seen[6] && list.length === 2) return en ? 'Weekends' : '每周六、日';
	var order = [1,2,3,4,5,6,0];
	var namesZh = {0: '日', 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六'};
	var namesEn = {0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat'};
	if (!en) {
		var picked = order.filter(function(d) { return seen[d]; }), parts = [], i = 0;
		while (i < picked.length) {
			var startIdx = i;
			while (i + 1 < picked.length && order.indexOf(picked[i + 1]) === order.indexOf(picked[i]) + 1) i++;
			parts.push(i > startIdx ? (namesZh[picked[startIdx]] + '~' + namesZh[picked[i]]) : namesZh[picked[i]]);
			i++;
		}
		return '每周' + parts.join('、');
	}
	return order.filter(function(d) { return seen[d]; }).map(function(d) { return namesEn[d]; }).join(', ');
}

function formatSchedSummary(rule, en) {
	if (!rule) return '';
	var mode = schedModeOf(rule);
	if (mode === 'once') {
		var sa = String(rule.start_at || '').trim() || '--', ea = String(rule.end_at || '').trim() || '--';
		return sa + ' → ' + ea;
	}
	var start = String(rule.start || '').trim(), stop = String(rule.stop || '').trim();
	var timeTxt = (start || stop) ? (start + '–' + stop) : '';
	if (mode === 'monthly') {
		var mdTxt = formatSchedMonthLabel(rule.month_days, en);
		return (mdTxt + (timeTxt ? ' ' + timeTxt : '')).trim();
	}
	var wkTxt = formatSchedWeekLabel(rule.days, en);
	return (wkTxt + (timeTxt ? ' ' + timeTxt : '')).trim();
}

function formatSchedStateLabel(rule, en) {
	if (rule && rule.expired === true) return en ? 'Expired' : '已结束';
	if (rule && rule.enabled === false) return en ? 'Paused' : '已暂停';
	if (rule && rule.active) return en ? 'Active' : '生效中';
	return en ? 'Inactive' : '未生效';
}

function mkSvg(sz, attrs, body) { return '<svg width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" ' + attrs + ' aria-hidden="true">' + body + '</svg>'; }
var S_STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
var SVG_ARROW_RIGHT = mkSvg(11, S_STROKE, '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>');
var SVG_GEAR = mkSvg(13, S_STROKE, '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>');
var SVG_PAUSE = mkSvg(13, 'fill="currentColor"', '<rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/>');
var SVG_PLAY = mkSvg(13, 'fill="currentColor"', '<polygon points="6 4 20 12 6 20 6 4"/>');
var SVG_PROBE = mkSvg(13, S_STROKE, '<path d="M9 3h6"/><path d="M10 3v6.5L4.5 18.6A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.4L14 9.5V3"/><path d="M7.5 15h9"/>');
var SVG_SPINNER = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"', '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>');
var SVG_INACTIVE = mkSvg(26, 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"', '<circle cx="12" cy="12" r="9"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/>');
var SVG_PLUS = mkSvg(12, 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"', '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_PENCIL = mkSvg(12, S_STROKE, '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>');
var SVG_TS_INSPECT = mkSvg(13, S_STROKE, '<circle cx="12" cy="12" r="7"/><path d="M12 8v8M8 12h8"/><path d="m17.6 17.6 2.9 2.9"/>');
var SVG_SEARCH = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"', '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.65" y2="16.65"/>');
var SVG_CLEAR = mkSvg(11, 'fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"', '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>');
var WP_ZB_ATTRS = 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"';
var SVG_WP_LEFT = mkSvg(11, WP_ZB_ATTRS, '<polyline points="15 18 9 12 15 6"/>');
var SVG_WP_RIGHT = mkSvg(11, WP_ZB_ATTRS, '<polyline points="9 18 15 12 9 6"/>');
var SVG_WP_MINUS = mkSvg(11, WP_ZB_ATTRS, '<line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_WP_PLUS = mkSvg(11, WP_ZB_ATTRS, '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_WP_CAL = mkSvg(12, 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>');
var WP_ICON_STROKE = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
var SVG_WP_SPLIT = mkSvg(13, WP_ICON_STROKE, '<path d="M4 7h5l5 5h6"/><path d="M4 17h5l5-5"/><polyline points="17 4 20 7 17 10"/><polyline points="17 14 20 17 17 20"/>');
var ACT_SVG_ATTRS = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
var ACT_ICO_BLOCK_HOST = '<svg ' + ACT_SVG_ATTRS + '><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>';
var ACT_ICO_BLOCK_IP = '<svg ' + ACT_SVG_ATTRS + '><path d="M12 3 4.5 6v5.2c0 4.7 3.2 7.8 7.5 9.8 4.3-2 7.5-5.1 7.5-9.8V6L12 3Z"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg>';
var ACT_ICO_CHECK = '<svg ' + ACT_SVG_ATTRS + '><polyline points="20 6 9 17 4 12"/></svg>';
var ACT_ICO_BAN = '<svg ' + ACT_SVG_ATTRS + '><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>';
var ACT_ICO_TRASH = '<svg ' + ACT_SVG_ATTRS + '><polyline points="3 6 5 6 21 6"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
var ACT_ICO_REFRESH = '<svg ' + ACT_SVG_ATTRS + '><path d="M20 11a8 8 0 0 0-14.9-3"/><polyline points="4 4 5 9 10 8"/><path d="M4 13a8 8 0 0 0 14.9 3"/><polyline points="20 20 19 15 14 16"/></svg>';
var ACT_ICO_CHEV_UP = '<svg ' + ACT_SVG_ATTRS + '><polyline points="6 15 12 9 18 15"/></svg>';
var ACT_ICO_CHEV_DOWN = '<svg ' + ACT_SVG_ATTRS + '><polyline points="6 9 12 15 18 9"/></svg>';

function parseFlowQueryTokens(q) {
	return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchLiveFlowQuery(f, tokens, ctx) {
	if (!tokens || !tokens.length) return true;
	if (!f || typeof f !== 'object') return false;
	var rawProto = String(f.proto || f.network || 'tcp').trim().toLowerCase() || 'tcp';
	var dport = (f.dst_port != null && f.dst_port !== '') ? f.dst_port : ((f.dport != null && f.dport !== '') ? f.dport : (f.port || ''));
	var isQuic = (rawProto === 'udp' && Number(dport) === 443);
	var dstIp = String(f.dst_ip || f.dst || '').trim();
	var rawApp = String(f.app || '').trim();
	var appClean = stripEmoji(rawApp) || rawApp;
	var dstGeo = (ctx && typeof ctx.formatGeoFlag === 'function') ? ctx.formatGeoFlag(f.dst_geo || f.geo, f.dst_cc || f.cc || f.country) : '';
	var routeKind = f.is_final ? 'final' : (f.is_direct ? 'direct 直连' : 'proxy 代理');
	var hay = [
		f.host || '', f.domain || '',
		dstIp, dport, (dstIp && dport ? (dstIp + ':' + dport) : ''),
		f.src || '', f.src_ip || '', f.src_port || '',
		f.client || '', f.dev_name || '', stripEmoji(f.dev_name) || '',
		rawApp, appClean,
		f.route || '', f.chain || '', f.outbound || '', f.node || '',
		stripEmoji(f.outbound) || '', stripEmoji(f.node) || '', routeKind,
		rawProto, isQuic ? 'quic' : '',
		f.dst_geo || '', f.geo || '', f.dst_cc || '', f.cc || '', f.country || '', dstGeo
	].join(' ').toLowerCase();
	for (var i = 0; i < tokens.length; i++) {
		if (hay.indexOf(tokens[i]) === -1) return false;
	}
	return true;
}

var WP_MIN_ZOOM_SEC = 120;
var WP_MAX_ZOOM_SEC = 365 * 86400;
var WP_SCRUB_TTL_MS = 5 * 60 * 1000;
var WP_SCRUB_FAIL_MS = 30000;
var WP_SVG_W = 540, WP_SVG_H = 120, WP_PLOT_W = 530, WP_SCRUB_W = 540, WP_SCRUB_H = 22;
var WP_SPAN_SEC = { '15m': 900, '24h': 86400, '7d': 7 * 86400, 'custom': 86400 };
var WP_SPANS = ['15m', '24h', '7d'];
var WP_INLINE_SPANS = ['15m', '24h'];

function fmtClockShort(ts) {
	var n = Number(ts) || 0; if (!n) return '--:--';
	var d = new Date(n * 1000); return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function fmtClockHMS(ts) {
	var n = Number(ts) || 0; if (!n) return '--:--:--';
	var d = new Date(n * 1000); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtClockHour(ts) {
	var n = Number(ts) || 0; if (!n) return '--:00';
	var d = new Date(n * 1000); return pad2(d.getHours()) + ':00';
}
function fmtMonthDayHour(ts) {
	var n = Number(ts) || 0; if (!n) return '--';
	var d = new Date(n * 1000); return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':00';
}
function fmtDateOnly(ts) {
	var n = Number(ts) || 0; if (!n) return '--';
	var d = new Date(n * 1000); return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function fmtDateFull(ts) {
	var n = Number(ts) || 0; if (!n) return '--';
	var d = new Date(n * 1000); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function fmtDateHM(ts) {
	var n = Number(ts) || 0; if (!n) return '--';
	var d = new Date(n * 1000); return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function fmtDateHMS(ts) {
	var n = Number(ts) || 0; if (!n) return '--';
	var d = new Date(n * 1000); return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function wpSameLocalDay(tsA, tsB) {
	if (!tsA || !tsB) return false;
	var a = new Date(tsA * 1000), b = new Date(tsB * 1000);
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function fmtWpWindowRange(startTs, endTs, resolution) {
	if (!startTs || !endTs) return '--';
	var nowSec = Math.floor(Date.now() / 1000);
	if (wpSameLocalDay(startTs, endTs)) {
		if (resolution === '15s' || (endTs - startTs) <= 1800) {
			return wpSameLocalDay(startTs, nowSec)
				? (fmtClockHMS(startTs) + ' — ' + fmtClockHMS(endTs))
				: (fmtDateHMS(startTs) + ' — ' + fmtClockHMS(endTs));
		}
		return fmtDateHM(startTs) + ' — ' + fmtClockShort(endTs);
	}
	if ((endTs - startTs) <= 14 * 86400) return fmtDateHM(startTs) + ' — ' + fmtDateHM(endTs);
	return ((new Date(startTs * 1000)).getFullYear() !== (new Date(endTs * 1000)).getFullYear())
		? (fmtDateFull(startTs) + ' — ' + fmtDateFull(endTs))
		: (fmtDateOnly(startTs) + ' — ' + fmtDateOnly(endTs));
}
function fmtWpAxisX(ts, windowSec, resolution) {
	if (!ts) return '--';
	if (resolution === '15s' && windowSec <= 1800) return fmtClockHMS(ts);
	if (windowSec <= 86400) return fmtClockShort(ts);
	if (windowSec <= 14 * 86400) return fmtMonthDayHour(ts);
	return fmtDateOnly(ts);
}
function fmtWpHoverTime(ts, resolution, isLive) {
	if (!ts) return '--';
	var nowSec = Math.floor(Date.now() / 1000);
	if (resolution === '1d') return ((new Date(ts * 1000)).getFullYear() !== (new Date()).getFullYear()) ? fmtDateFull(ts) : fmtDateOnly(ts);
	if (resolution === '1h') return wpSameLocalDay(ts, nowSec) ? fmtClockHour(ts) : fmtMonthDayHour(ts);
	if (resolution === '1m') return wpSameLocalDay(ts, nowSec) ? fmtClockShort(ts) : fmtDateHM(ts);
	if (isLive) return fmtClockHMS(ts);
	return wpSameLocalDay(ts, nowSec) ? fmtClockHMS(ts) : fmtDateHMS(ts);
}
function fmtWpScrubTick(ts, domainSec) {
	if (!ts) return '--';
	if (domainSec <= 3600) return fmtClockShort(ts);
	if (domainSec <= 2 * 86400) return fmtDateHM(ts);
	return fmtDateOnly(ts);
}
function parseWpLocalDateHour(ymd, hour, isEnd) {
	var m = String(ymd || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!m) return 0;
	var hr = Math.max(0, Math.min(23, Number(hour) || 0));
	var ts = Math.floor(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hr, isEnd ? 59 : 0, isEnd ? 59 : 0, 0).getTime() / 1000);
	return (isFinite(ts) && ts > 0) ? ts : 0;
}
function fmtMsNum(v) { var n = Number(v); return isFinite(n) ? (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '') : '--'; }
function wpNumOrNull(v) {
	if (v == null || v === '') return null;
	var n = Number(v);
	return (isFinite(n) && n >= 0) ? n : null;
}
function niceMsCeil(val, minVal) {
	var floor = Math.max(1, Number(minVal) || 10);
	var v = Number(val);
	if (!isFinite(v) || v <= floor) return floor;
	var exp = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
	var norm = v / exp;
	var steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10], mult = 10;
	for (var i = 0; i < steps.length; i++) {
		if (norm <= steps[i] + 1e-9) { mult = steps[i]; break; }
	}
	var res = Math.round(mult * exp);
	return res < floor ? floor : res;
}
function wpFallbackMonotone(xs, ys, baseY, minY, maxY) {
	var n = xs.length;
	if (!n) return { stroke: '', area: '' };
	var clamp = function(y) { return y < minY ? minY : (y > maxY ? maxY : y); };
	var segs = [], bS = baseY.toFixed(2);
	for (var i = 0; i < n; i++) segs.push((i === 0 ? 'M' : 'L') + xs[i].toFixed(2) + ',' + clamp(ys[i]).toFixed(2));
	var y0 = clamp(ys[0]).toFixed(2);
	return {
		stroke: segs.join(' '),
		area: 'M' + xs[0].toFixed(2) + ',' + bS + ' L' + xs[0].toFixed(2) + ',' + y0 + (n > 1 ? (' ' + segs.slice(1).join(' ')) : '') + ' L' + xs[n - 1].toFixed(2) + ',' + bS + ' Z'
	};
}
function wpBuildSparseSpline(pts, getY, monotoneFn, plotW, baseY, minY, maxY) {
	var runs = [], curX = [], curY = [], totalValid = 0, i;
	for (i = 0; i < pts.length; i++) {
		var y = getY(pts[i]);
		if (y != null && isFinite(y)) { curX.push(pts[i].x); curY.push(y); totalValid++; }
		else if (curX.length) { runs.push({ xs: curX, ys: curY }); curX = []; curY = []; }
	}
	if (curX.length) runs.push({ xs: curX, ys: curY });
	if (!totalValid) return { stroke: '', area: '', count: 0 };
	if (totalValid === 1) {
		var sy = Math.max(minY, Math.min(maxY, runs[0].ys[0])).toFixed(2), bS = baseY.toFixed(2);
		return {
			stroke: 'M0,' + sy + ' L' + plotW + ',' + sy,
			area: 'M0,' + bS + ' L0,' + sy + ' L' + plotW + ',' + sy + ' L' + plotW + ',' + bS + ' Z',
			count: 1
		};
	}
	var strokes = [], areas = [];
	for (i = 0; i < runs.length; i++) {
		var r = runs[i];
		if (r.xs.length >= 2) {
			var p = monotoneFn(r.xs, r.ys, baseY, minY, maxY);
			if (p && p.stroke) strokes.push(p.stroke);
			if (p && p.area) areas.push(p.area);
		} else {
			var ix = r.xs[0], iy = Math.max(minY, Math.min(maxY, r.ys[0])).toFixed(2);
			strokes.push('M' + Math.max(0, ix - 2).toFixed(2) + ',' + iy + ' L' + Math.min(plotW, ix + 2).toFixed(2) + ',' + iy);
		}
	}
	return { stroke: strokes.join(' '), area: areas.join(' '), count: totalValid };
}

function computeSeriesStats(arr) {
	if (!arr || !arr.length) return null;
	var sorted = arr.slice().sort(function(a, b) { return a - b; }), sum = 0;
	for (var i = 0; i < sorted.length; i++) sum += sorted[i];
	return { min: sorted[0], avg: sum / sorted.length, p95: sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))], max: sorted[sorted.length - 1], count: sorted.length };
}

function isIpOrCidr(s) {
	var v = String(s || '').trim();
	if (!/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(v)) return false;
	var parts = v.split('/'), octets = parts[0].split('.');
	for (var i = 0; i < 4; i++) { var n = Number(octets[i]); if (isNaN(n) || n < 0 || n > 255) return false; }
	if (parts.length === 2) { var p = Number(parts[1]); if (isNaN(p) || p < 1 || p > 32) return false; }
	return true;
}

function safeHtmlPatch(box, sigKey, nextSig, htmlBuilder, scrollSelectors) {
	if (!box || (box[sigKey] === nextSig && box.childNodes.length > 0)) return false;
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.patchHtmlAnchored === 'function') {
		window.ZoraShell.patchHtmlAnchored(box, htmlBuilder, scrollSelectors);
		box[sigKey] = nextSig;
		return true;
	}
	var savedTop = box.scrollTop || 0, savedNested = [];
	if (Array.isArray(scrollSelectors)) {
		for (var i = 0; i < scrollSelectors.length; i++) {
			var el = box.querySelector(scrollSelectors[i]);
			if (el) savedNested.push([scrollSelectors[i], el.scrollTop || 0, el.scrollLeft || 0]);
		}
	}
	var nextHtml = typeof htmlBuilder === 'function' ? htmlBuilder() : String(htmlBuilder || '');
	// iOS Safari lacks CSS overflow-anchor; lock height across innerHTML swap and compensate above-viewport height deltas.
	var canAnchor = typeof window !== 'undefined' && typeof box.getBoundingClientRect === 'function';
	var prevScrollY = canAnchor ? (window.scrollY || window.pageYOffset || 0) : 0;
	var prevH = canAnchor ? (box.offsetHeight || 0) : 0;
	var rectBottom = (canAnchor && prevH > 0) ? box.getBoundingClientRect().bottom : 0;
	var isAbove = canAnchor && prevScrollY > 0 && prevH > 0 && rectBottom <= 0;
	var prevMinH = (prevH > 0 && box.style) ? box.style.minHeight : '';
	if (prevH > 0 && box.style) box.style.minHeight = prevH + 'px';
	box.innerHTML = nextHtml;
	box[sigKey] = nextSig;
	if (savedTop > 0) box.scrollTop = savedTop;
	for (var j = 0; j < savedNested.length; j++) {
		var target = box.querySelector(savedNested[j][0]);
		if (target) { if (savedNested[j][1] > 0) target.scrollTop = savedNested[j][1]; if (savedNested[j][2] > 0) target.scrollLeft = savedNested[j][2]; }
	}
	if (prevH > 0 && box.style) box.style.minHeight = prevMinH;
	if (canAnchor) {
		var newH = box.offsetHeight || 0;
		if (isAbove && newH > 0 && newH !== prevH) {
			if (typeof window.scrollBy === 'function') window.scrollBy(0, newH - prevH);
		} else if (prevScrollY > 0 && (window.scrollY || window.pageYOffset || 0) < prevScrollY - 2 && newH >= prevH - 4) {
			if (typeof window.scrollTo === 'function') window.scrollTo(window.scrollX || 0, prevScrollY);
		}
	}
	return true;
}

/* Compact HTML / DOM factories */
function emptyBox(txt, style) { return '<div class="clients-empty"' + (style ? ' style="' + style + '"' : '') + '>' + txt + '</div>'; }
function cardLogLinkHtml(subtab) {
	var id = subtab === 'flows' ? 'zora-lf-open-log' : 'zora-dr-open-log';
	var key = subtab === 'flows' ? 'logs.open_flow_log' : 'logs.open_dns_log';
	return '<button type="button" class="zora-ev-more-link" id="' + id + '" data-zora-open-logs="' + esc(subtab) + '">' + esc(zi18n.t(key)) + '</button>';
}
function pill(cls, txt, extra) { return '<span class="badge-pill' + (cls ? ' ' + cls : '') + '"' + (extra || '') + '>' + txt + '</span>'; }
function setStatusBadge(el, toneCls, text, extraCls) {
	if (!el) return;
	var cls = 'z-status' + (toneCls ? (' ' + toneCls) : '') + (extraCls ? (' ' + extraCls) : '');
	if (el.className !== cls) el.className = cls;
	var lbl = el.querySelector ? el.querySelector('.z-status-lbl') : null;
	if (lbl && el.querySelector('.z-status-dot')) {
		if (lbl.textContent !== text) lbl.textContent = text;
	} else {
		el.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span class="z-status-lbl">' + esc(text) + '</span>';
	}
}
function kv(cls, lbl, valHtml, subHtml, titleAttr) {
	return '<div class="' + cls + '"' + (titleAttr ? ' title="' + esc(titleAttr) + '"' : '') + '><span class="zora-kpi-lbl">' + lbl + '</span>' + valHtml + (subHtml || '') + '</div>';
}
function switchSec(titleHtml, bodyHtml, gap, opts) {
	var bodyCls = (opts && opts.well) ? 'zora-drawer-well' : 'zora-drawer-list';
	return '<div class="zora-drawer-sec is-divided"><div class="zora-drawer-sec-head"><span>' + titleHtml + '</span></div><div class="' + bodyCls + '"' + (gap ? (' style="gap:' + gap + 'px;"') : '') + '>' + bodyHtml + '</div></div>';
}
function finishSpin(btn, startTs) {
	if (!btn) return;
	var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
	var wait = reduced ? 0 : Math.max(0, 350 - (Date.now() - startTs));
	var done = function() { btn.classList.remove('is-spinning'); btn.disabled = false; };
	if (wait > 0) setTimeout(done, wait); else done();
}
function syncFreezeBtn(btn, frozen, sigProp) {
	if (!btn) return;
	var tip = frozen ? L('已暂停 · 点击恢复', 'Paused · Click to resume') : L('实时刷新中 · 点击暂停', 'Live · Click to pause');
	btn.classList.add('zora-icon-pill');
	btn.classList.toggle('is-live', !frozen); btn.classList.toggle('is-paused', !!frozen); btn.classList.remove('is-active');
	if (btn.title !== tip) btn.title = tip;
	if (btn.getAttribute('aria-label') !== tip) btn.setAttribute('aria-label', tip);
	btn.setAttribute('aria-pressed', frozen ? 'true' : 'false');
	var sig = (frozen ? '1' : '0') + '|' + zi18n.getLang();
	if (btn[sigProp] !== sig || !btn.childNodes.length) { btn[sigProp] = sig; btn.innerHTML = frozen ? SVG_PLAY : SVG_PAUSE; }
}
function openOverlayPanel(el) {
	var scrim = document.getElementById('zora-scrim');
	if (scrim) scrim.classList.add('is-open');
	document.body.classList.add('zora-overlay-lock');
	el.classList.add('is-open');
}

var GEO_ISO_ZH = {
	CN: '中国', HK: '香港', TW: '台湾', MO: '澳门', US: '美国', JP: '日本', SG: '新加坡', KR: '韩国',
	GB: '英国', DE: '德国', FR: '法国', RU: '俄罗斯', NL: '荷兰', CA: '加拿大', AU: '澳大利亚', IN: '印度',
	BR: '巴西', VN: '越南', TH: '泰国', MY: '马来西亚', ID: '印度尼西亚', PH: '菲律宾', TR: '土耳其', UA: '乌克兰',
	PL: '波兰', IT: '意大利', ES: '西班牙', SE: '瑞典', CH: '瑞士', FI: '芬兰', NO: '挪威', IE: '爱尔兰',
	ZA: '南非', MX: '墨西哥', AR: '阿根廷', AE: '阿联酋', IL: '以色列', NZ: '新西兰', BG: '保加利亚', RO: '罗马尼亚',
	CZ: '捷克', AT: '奥地利', BE: '比利时', DK: '丹麦', PT: '葡萄牙', GR: '希腊', LT: '立陶宛', LV: '拉脱维亚',
	EE: '爱沙尼亚', SC: '塞舌尔', PA: '巴拿马', CL: '智利', CO: '哥伦比亚', PE: '秘鲁', PK: '巴基斯坦', BD: '孟加拉',
	KZ: '哈萨克斯坦', KH: '柬埔寨', MM: '缅甸', LA: '老挝', MN: '蒙古', IR: '伊朗', SA: '沙特', EG: '埃及',
	NG: '尼日利亚', KE: '肯尼亚', HU: '匈牙利', SK: '斯洛伐克', HR: '克罗地亚', RS: '塞尔维亚', SI: '斯洛文尼亚',
	IS: '冰岛', LU: '卢森堡', CY: '塞浦路斯', MT: '马耳他', QA: '卡塔尔', KW: '科威特', OM: '阿曼', BH: '巴林',
	JO: '约旦', MA: '摩洛哥', BY: '白俄罗斯', MD: '摩尔多瓦', GE: '格鲁吉亚', AM: '亚美尼亚', AZ: '阿塞拜疆',
	UZ: '乌兹别克斯坦', NP: '尼泊尔', LK: '斯里兰卡', VE: '委内瑞拉', EC: '厄瓜多尔', UY: '乌拉圭', CR: '哥斯达黎加', PR: '波多黎各'
};
var GEO_NAME_TO_ISO = {
	'中国大陆': 'CN', '中华人民共和国': 'CN', '中国香港': 'HK', '香港特别行政区': 'HK', '中国台湾': 'TW', '台湾省': 'TW',
	'臺灣': 'TW', '中国澳门': 'MO', '澳门特别行政区': 'MO', '澳門': 'MO', '印尼': 'ID', '澳洲': 'AU', '狮城': 'SG',
	'獅城': 'SG', '沙特阿拉伯': 'SA', '阿拉伯联合酋长国': 'AE', '孟加拉国': 'BD', '大韩民国': 'KR', '韓國': 'KR',
	'美國': 'US', '美利坚': 'US', '德國': 'DE', '英國': 'GB', '法國': 'FR', '荷蘭': 'NL', '俄羅斯': 'RU', '俄国': 'RU',
	'馬來西亞': 'MY', '泰國': 'TH', '菲律賓': 'PH', '阿聯酋': 'AE', '烏克蘭': 'UA', '捷克共和国': 'CZ',
	'china': 'CN', 'prc': 'CN', 'hong kong': 'HK', 'hongkong': 'HK', 'taiwan': 'TW', 'macao': 'MO', 'macau': 'MO',
	'united states': 'US', 'united states of america': 'US', 'usa': 'US', 'america': 'US', 'japan': 'JP',
	'singapore': 'SG', 'south korea': 'KR', 'korea': 'KR', 'republic of korea': 'KR', 'united kingdom': 'GB',
	'uk': 'GB', 'great britain': 'GB', 'britain': 'GB', 'england': 'GB', 'germany': 'DE', 'france': 'FR',
	'russia': 'RU', 'russian federation': 'RU', 'netherlands': 'NL', 'holland': 'NL', 'canada': 'CA',
	'australia': 'AU', 'india': 'IN', 'brazil': 'BR', 'vietnam': 'VN', 'viet nam': 'VN', 'thailand': 'TH',
	'malaysia': 'MY', 'indonesia': 'ID', 'philippines': 'PH', 'turkey': 'TR', 'turkiye': 'TR', 'türkiye': 'TR',
	'ukraine': 'UA', 'poland': 'PL', 'italy': 'IT', 'spain': 'ES', 'sweden': 'SE', 'switzerland': 'CH',
	'finland': 'FI', 'norway': 'NO', 'ireland': 'IE', 'south africa': 'ZA', 'mexico': 'MX', 'argentina': 'AR',
	'united arab emirates': 'AE', 'uae': 'AE', 'israel': 'IL', 'new zealand': 'NZ', 'bulgaria': 'BG',
	'romania': 'RO', 'czechia': 'CZ', 'czech republic': 'CZ', 'austria': 'AT', 'belgium': 'BE', 'denmark': 'DK',
	'portugal': 'PT', 'greece': 'GR', 'lithuania': 'LT', 'latvia': 'LV', 'estonia': 'EE', 'seychelles': 'SC',
	'panama': 'PA', 'chile': 'CL', 'colombia': 'CO', 'peru': 'PE', 'pakistan': 'PK', 'bangladesh': 'BD',
	'kazakhstan': 'KZ', 'cambodia': 'KH', 'myanmar': 'MM', 'burma': 'MM', 'laos': 'LA', 'mongolia': 'MN',
	'iran': 'IR', 'saudi arabia': 'SA', 'egypt': 'EG', 'nigeria': 'NG', 'kenya': 'KE', 'hungary': 'HU',
	'slovakia': 'SK', 'croatia': 'HR', 'serbia': 'RS', 'slovenia': 'SI', 'iceland': 'IS', 'luxembourg': 'LU',
	'cyprus': 'CY', 'malta': 'MT', 'qatar': 'QA', 'kuwait': 'KW', 'oman': 'OM', 'bahrain': 'BH', 'jordan': 'JO',
	'morocco': 'MA', 'belarus': 'BY', 'moldova': 'MD', 'georgia': 'GE', 'armenia': 'AM', 'azerbaijan': 'AZ',
	'uzbekistan': 'UZ', 'nepal': 'NP', 'sri lanka': 'LK', 'venezuela': 'VE', 'ecuador': 'EC', 'uruguay': 'UY',
	'costa rica': 'CR', 'puerto rico': 'PR'
};
Object.keys(GEO_ISO_ZH).forEach(function(k) { GEO_NAME_TO_ISO[GEO_ISO_ZH[k]] = k; });

var GEO_CN_PROVINCES = [
	'北京', '天津', '上海', '重庆', '河北', '山西', '辽宁', '吉林', '黑龙江', '江苏', '浙江', '安徽', '福建', '江西',
	'山东', '河南', '湖北', '湖南', '广东', '海南', '四川', '贵州', '云南', '陕西', '甘肃', '青海', '内蒙古', '广西',
	'西藏', '宁夏', '新疆'
];
var GEO_MULTI_COUNTRY = [
	'united states of america', 'united arab emirates', 'republic of korea', 'russian federation',
	'united states', 'united kingdom', 'great britain', 'south korea', 'new zealand', 'south africa',
	'saudi arabia', 'czech republic', 'hong kong', 'sri lanka', 'costa rica', 'puerto rico', 'viet nam'
];
var GEO_FLAG_PREFIX_RE = /^\uD83C[\uDDE6-\uDDFF]\uD83C[\uDDE6-\uDDFF]/;
var GEO_PRIVATE_RE = /^(局域网|内网|内网\s*ip|保留地址|本地|私网|lan|local|private|reserved|loopback)(\b|$|\s|·|\/)/i;
var GEO_INVALID_CC = { XX: true, ZZ: true, T1: true };

function ccToFlag(cc) {
	var s = String(cc == null ? '' : cc).trim().toUpperCase();
	if (s === 'UK') s = 'GB';
	if (!/^[A-Z]{2}$/.test(s) || GEO_INVALID_CC[s]) return '';
	var c1 = s.charCodeAt(0), c2 = s.charCodeAt(1);
	if (typeof String.fromCodePoint === 'function') return String.fromCodePoint(0x1F1E6 + c1 - 65, 0x1F1E6 + c2 - 65);
	return String.fromCharCode(0xD83C, 0xDDE6 + c1 - 65, 0xD83C, 0xDDE6 + c2 - 65);
}

function resolveGeoToken(tok) {
	var t = String(tok == null ? '' : tok).trim();
	if (!t) return null;
	var low = t.toLowerCase();
	if (GEO_NAME_TO_ISO[low]) return { iso: GEO_NAME_TO_ISO[low], isCountry: true };
	if (/^[A-Z]{2}$/.test(t) && ccToFlag(t)) return { iso: t === 'UK' ? 'GB' : t, isCountry: true };
	var slash = t.indexOf('/');
	var head = slash > 0 ? t.slice(0, slash).trim() : t;
	var headLow = head.toLowerCase();
	if (slash > 0 && GEO_NAME_TO_ISO[headLow]) {
		var isoH = GEO_NAME_TO_ISO[headLow];
		var tailLow = t.slice(slash + 1).trim().toLowerCase();
		return { iso: isoH, isCountry: (tailLow === headLow) };
	}
	for (var i = 0; i < GEO_CN_PROVINCES.length; i++) {
		if (head.indexOf(GEO_CN_PROVINCES[i]) === 0) return { iso: 'CN', isCountry: false };
	}
	return null;
}

function parseGeoTokens(s) {
	if (s.indexOf('·') !== -1) {
		return s.split(/\s*·\s*/).map(function(x) { return x.trim(); }).filter(Boolean);
	}
	var low = s.toLowerCase();
	if (GEO_NAME_TO_ISO[low]) return [s];
	for (var i = 0; i < GEO_MULTI_COUNTRY.length; i++) {
		var m = GEO_MULTI_COUNTRY[i];
		if (low === m) return [s];
		if (low.indexOf(m + ' ') === 0) {
			var rest = s.slice(m.length).trim().split(/\s+/).filter(Boolean);
			return [s.slice(0, m.length)].concat(rest);
		}
	}
	return s.split(/\s+/).filter(Boolean);
}

function resolveCountryIso(cc) {
	var raw = String(cc == null ? '' : cc).trim();
	if (!raw) return '';
	var up = raw.toUpperCase();
	if (up === 'UK') up = 'GB';
	if (/^[A-Z]{2}$/.test(up) && !GEO_INVALID_CC[up]) return up;
	return GEO_NAME_TO_ISO[raw.toLowerCase()] || '';
}

// Compact offline inline SVG flags (viewBox 0 0 20 14; zero external deps or duplicate IDs)
function triH(c1, c2, c3) {
	return '<rect width="20" height="14" fill="' + c2 + '"/><rect width="20" height="4.67" fill="' + c1 + '"/><rect y="9.33" width="20" height="4.67" fill="' + c3 + '"/>';
}
function triV(c1, c2, c3) {
	return '<rect width="20" height="14" fill="' + c2 + '"/><rect width="6.67" height="14" fill="' + c1 + '"/><rect x="13.33" width="6.67" height="14" fill="' + c3 + '"/>';
}
function biH(c1, c2) {
	return '<rect width="20" height="14" fill="' + c2 + '"/><rect width="20" height="7" fill="' + c1 + '"/>';
}
function nordic(bg, c1, c2) {
	var o = '<rect width="20" height="14" fill="' + bg + '"/>';
	if (c2) {
		return o + '<rect x="5.5" width="3.5" height="14" fill="' + c1 + '"/><rect y="5.25" width="20" height="3.5" fill="' + c1 + '"/>' +
			'<rect x="6.25" width="2" height="14" fill="' + c2 + '"/><rect y="6" width="20" height="2" fill="' + c2 + '"/>';
	}
	return o + '<rect x="6" width="2.6" height="14" fill="' + c1 + '"/><rect y="5.7" width="20" height="2.6" fill="' + c1 + '"/>';
}
var FLAG_UJ = '<rect width="20" height="14" fill="#012169"/><path d="M0 0L20 14M20 0L0 14" stroke="#fff" stroke-width="2.6"/><path d="M0 0L20 14M20 0L0 14" stroke="#c8102e" stroke-width="1.1"/><path d="M10 0V14M0 7H20" stroke="#fff" stroke-width="4.2"/><path d="M10 0V14M0 7H20" stroke="#c8102e" stroke-width="2.4"/>';
var FLAG_UJ_CANTON = '<svg width="10" height="7" viewBox="0 0 20 14">' + FLAG_UJ + '</svg>';
var FLAG_SVG_BODY = {
	// East Asia & Greater China
	CN: '<rect width="20" height="14" fill="#de2910"/><path fill="#ffde00" d="M4 2.1l.45 1.38h1.45l-1.17.85.45 1.38L4 4.86l-1.18.85.45-1.38-1.17-.85h1.45z"/><g fill="#ffde00"><circle cx="7.3" cy="2" r=".55"/><circle cx="8.5" cy="3.3" r=".55"/><circle cx="8.5" cy="5.2" r=".55"/><circle cx="7.3" cy="6.5" r=".55"/></g>',
	HK: '<rect width="20" height="14" fill="#de2910"/><g fill="#fff"><circle cx="10" cy="4.7" r="1.15"/><circle cx="12.2" cy="6.3" r="1.15"/><circle cx="11.3" cy="8.9" r="1.15"/><circle cx="8.7" cy="8.9" r="1.15"/><circle cx="7.8" cy="6.3" r="1.15"/></g><circle cx="10" cy="7" r=".65" fill="#de2910"/>',
	TW: '<rect width="20" height="14" fill="#fe0000"/><rect width="10" height="7" fill="#000095"/><rect x="3.4" y="1.9" width="3.2" height="3.2" fill="#fff"/><path fill="#fff" d="M5 1.2L7.3 3.5 5 5.8 2.7 3.5Z"/><circle cx="5" cy="3.5" r="1.3" fill="#000095"/><circle cx="5" cy="3.5" r="1" fill="#fff"/>',
	MO: '<rect width="20" height="14" fill="#00785e"/><path fill="#fff" d="M10 5.5c1 1.4 1 3 0 4.2-1-1.2-1-2.8 0-4.2zm-2.4 1.3c1.2.6 2 1.8 2 3-1.4-.2-2.4-1.3-2-3zm4.8 0c.4 1.7-.6 2.8-2 3 0-1.2.8-2.4 2-3z"/><rect x="6.5" y="10.2" width="7" height=".9" rx=".45" fill="#fff"/><g fill="#ffde00"><circle cx="10" cy="3" r=".7"/><circle cx="7.4" cy="3.8" r=".45"/><circle cx="12.6" cy="3.8" r=".45"/><circle cx="5.7" cy="5.4" r=".4"/><circle cx="14.3" cy="5.4" r=".4"/></g>',
	JP: '<rect width="20" height="14" fill="#fff"/><circle cx="10" cy="7" r="4" fill="#bc002d"/>',
	KR: '<rect width="20" height="14" fill="#fff"/><circle cx="10" cy="7" r="3.2" fill="#0047a0"/><path fill="#cd2e3a" d="M6.8 7a3.2 3.2 0 0 1 6.4 0 1.6 1.6 0 0 1-3.2 0 1.6 1.6 0 0 0-3.2 0z"/><path stroke="#111" stroke-width="1.2" d="M3.2 4.5l2-2.2M16.8 4.5l-2-2.2M3.2 9.5l2 2.2M16.8 9.5l-2 2.2"/>',
	MN: triV('#da2032', '#0066b3', '#da2032') + '<circle cx="3.3" cy="5.5" r="1.2" fill="#ffd900"/><rect x="2.4" y="7.2" width="1.8" height="3.2" fill="#ffd900"/>',
	// Southeast & South Asia
	SG: biH('#ef3340', '#fff') + '<circle cx="4.8" cy="3.5" r="2.1" fill="#fff"/><circle cx="5.7" cy="3.5" r="1.8" fill="#ef3340"/><g fill="#fff"><circle cx="7.4" cy="2.6" r=".42"/><circle cx="8.3" cy="3.4" r=".42"/><circle cx="7.9" cy="4.4" r=".42"/><circle cx="6.8" cy="4.4" r=".42"/><circle cx="6.5" cy="3.4" r=".42"/></g>',
	VN: '<rect width="20" height="14" fill="#da251d"/><path fill="#ff0" d="M10 3.2l.95 2.9H14l-2.47 1.8.95 2.9L10 9l-2.48 1.8.95-2.9L6 6.1h3.05z"/>',
	TH: '<rect width="20" height="14" fill="#a51931"/><rect y="2.33" width="20" height="9.34" fill="#fff"/><rect y="4.67" width="20" height="4.66" fill="#2d2a4a"/>',
	MY: '<rect width="20" height="14" fill="#fff"/><path stroke="#cc0001" stroke-width="1.4" d="M0 1h20M0 3.8h20M0 6.6h20M0 9.4h20M0 12.2h20"/><rect width="10" height="8" fill="#010066"/><circle cx="4.4" cy="4" r="2.2" fill="#fc0"/><circle cx="5.2" cy="4" r="1.8" fill="#010066"/><circle cx="7.2" cy="4" r="1.1" fill="#fc0"/>',
	ID: biH('#ce1126', '#fff'),
	PH: biH('#0038a8', '#ce1126') + '<polygon points="0,0 9,7 0,14" fill="#fff"/><circle cx="3.3" cy="7" r="1.6" fill="#fcd116"/>',
	IN: triH('#ff9933', '#fff', '#138808') + '<circle cx="10" cy="7" r="1.7" fill="none" stroke="#000080" stroke-width=".7"/><circle cx="10" cy="7" r=".45" fill="#000080"/>',
	PK: '<rect width="20" height="14" fill="#01411c"/><rect width="5" height="14" fill="#fff"/><circle cx="12.5" cy="7" r="3.2" fill="#fff"/><circle cx="13.7" cy="6.4" r="2.7" fill="#01411c"/><circle cx="14.6" cy="5.6" r=".85" fill="#fff"/>',
	BD: '<rect width="20" height="14" fill="#006a4e"/><circle cx="9" cy="7" r="3.8" fill="#f42a41"/>',
	KH: '<rect width="20" height="14" fill="#032ea1"/><rect y="3.5" width="20" height="7" fill="#e00025"/><path fill="#fff" d="M6.5 9.2h7V8h-.8V6.4l-.8-1-.8 1v.4h-.5V5l-.6-1-.6 1v1.8h-.5v-.4l-.8-1-.8 1V8h-.8z"/>',
	MM: triH('#fecb00', '#34b233', '#ea2839') + '<path fill="#fff" d="M10 3.3l.9 2.7h2.8l-2.3 1.7.9 2.7L10 8.7l-2.3 1.7.9-2.7L6.3 6h2.8z"/>',
	LA: '<rect width="20" height="14" fill="#ce1126"/><rect y="3.5" width="20" height="7" fill="#002868"/><circle cx="10" cy="7" r="2.5" fill="#fff"/>',
	KZ: '<rect width="20" height="14" fill="#00afca"/><rect x="1.2" y="1" width="1.2" height="12" fill="#fec50c"/><circle cx="11" cy="6.2" r="2.3" fill="#fec50c"/><path d="M7.6 9.8q3.4 1.6 6.8 0" fill="none" stroke="#fec50c" stroke-width="1"/>',
	// Americas
	US: '<rect width="20" height="14" fill="#fff"/><path stroke="#b22234" stroke-width="1.2" d="M0 .7h20M0 3.1h20M0 5.5h20M0 7.9h20M0 10.3h20M0 12.7h20"/><rect width="9" height="7.6" fill="#3c3b6e"/><path fill="#fff" d="M1.8 1.5h1v1h-1zm2.5 0h1v1h-1zm2.5 0h1v1h-1zM3 3.3h1v1H3zm2.5 0h1v1h-1zM1.8 5.1h1v1h-1zm2.5 0h1v1h-1zm2.5 0h1v1h-1z"/>',
	CA: '<rect width="20" height="14" fill="#fff"/><rect width="5" height="14" fill="#f00"/><rect x="15" width="5" height="14" fill="#f00"/><path fill="#f00" d="M10 3.2l.9 2 1.8-.4-.7 1.8 1.4.8-2.2 1.2.3 1.2-1.1-.2V11h-.8V9.6l-1.1.2.3-1.2-2.2-1.2 1.4-.8-.7-1.8 1.8.4z"/>',
	BR: '<rect width="20" height="14" fill="#009c3b"/><polygon points="10,1.5 18.2,7 10,12.5 1.8,7" fill="#ffdf00"/><circle cx="10" cy="7" r="3.1" fill="#002776"/><path d="M7.2 6.4q2.8-.8 5.6.9" fill="none" stroke="#fff" stroke-width=".7"/>',
	MX: triV('#006847', '#fff', '#ce1126') + '<circle cx="10" cy="7" r="1.5" fill="#8b5a2b"/>',
	AR: triH('#74acdf', '#fff', '#74acdf') + '<circle cx="10" cy="7" r="1.5" fill="#f6b40e"/>',
	CL: biH('#fff', '#d52b1e') + '<rect width="7" height="7" fill="#0039a6"/><path fill="#fff" d="M3.5 1.7l.45 1.35H5.4l-1.15.85.45 1.35-1.2-.85-1.2.85.45-1.35-1.15-.85h1.45z"/>',
	CO: '<rect width="20" height="14" fill="#ce1126"/><rect width="20" height="10.5" fill="#003893"/><rect width="20" height="7" fill="#fcd116"/>',
	PE: triV('#d91023', '#fff', '#d91023'),
	PA: '<rect width="20" height="14" fill="#fff"/><rect x="10" width="10" height="7" fill="#d21034"/><rect y="7" width="10" height="7" fill="#005293"/><circle cx="5" cy="3.5" r="1.3" fill="#005293"/><circle cx="15" cy="10.5" r="1.3" fill="#d21034"/>',
	// Europe
	GB: FLAG_UJ,
	DE: triH('#111', '#d00', '#ffce00'),
	FR: triV('#002395', '#fff', '#ed2939'),
	RU: triH('#fff', '#0039a6', '#d52b1e'),
	NL: triH('#ae1c28', '#fff', '#21468b'),
	IT: triV('#009246', '#fff', '#ce2b37'),
	ES: '<rect width="20" height="14" fill="#aa151b"/><rect y="3.5" width="20" height="7" fill="#f1bf00"/><rect x="4.5" y="5.5" width="2" height="3" rx=".4" fill="#aa151b"/>',
	SE: nordic('#006aa7', '#fecc00'),
	CH: '<rect width="20" height="14" fill="#d52b1e"/><rect x="8.4" y="3" width="3.2" height="8" fill="#fff"/><rect x="6" y="5.4" width="8" height="3.2" fill="#fff"/>',
	FI: nordic('#fff', '#003580'),
	NO: nordic('#ba0c2f', '#fff', '#00205b'),
	DK: nordic('#c60c30', '#fff'),
	IE: triV('#169b62', '#fff', '#ff883e'),
	PL: biH('#fff', '#dc143c'),
	UA: biH('#0057b7', '#ffd700'),
	AT: triH('#ed2939', '#fff', '#ed2939'),
	BE: triV('#111', '#fae042', '#ed2939'),
	PT: '<rect width="20" height="14" fill="#f00"/><rect width="8" height="14" fill="#060"/><circle cx="8" cy="7" r="2.6" fill="#ff0"/><circle cx="8" cy="7" r="1.4" fill="#f00"/>',
	GR: '<rect width="20" height="14" fill="#0d5eaf"/><path stroke="#fff" stroke-width="1.55" d="M0 2.3h20M0 5.4h20M0 8.5h20M0 11.6h20"/><rect width="8" height="7.8" fill="#0d5eaf"/><path stroke="#fff" stroke-width="1.6" d="M4 0v7.8M0 3.9h8"/>',
	CZ: biH('#fff', '#d7141a') + '<polygon points="0,0 9.5,7 0,14" fill="#11457e"/>',
	RO: triV('#002b7f', '#fcd116', '#ce1126'),
	BG: triH('#fff', '#00966e', '#d62612'),
	LT: triH('#fdb913', '#006a44', '#c1272d'),
	LV: '<rect width="20" height="14" fill="#9e3039"/><rect y="5.6" width="20" height="2.8" fill="#fff"/>',
	EE: triH('#0072ce', '#111', '#fff'),
	TR: '<rect width="20" height="14" fill="#e30a17"/><circle cx="8" cy="7" r="3.5" fill="#fff"/><circle cx="9.2" cy="7" r="2.8" fill="#e30a17"/><path fill="#fff" d="M13.5 5.3l.45 1.25h1.3l-1.05.75.4 1.25-1.1-.78-1.1.78.4-1.25-1.05-.75h1.3z"/>',
	// Oceania, Middle East & Africa
	AU: '<rect width="20" height="14" fill="#00008b"/>' + FLAG_UJ_CANTON + '<g fill="#fff"><circle cx="5" cy="10.5" r="1.4"/><circle cx="15" cy="3.2" r=".7"/><circle cx="13" cy="6.2" r=".7"/><circle cx="17" cy="5.6" r=".7"/><circle cx="15" cy="10.8" r=".8"/><circle cx="16.2" cy="8.2" r=".45"/></g>',
	NZ: '<rect width="20" height="14" fill="#00247d"/>' + FLAG_UJ_CANTON + '<g fill="#cc142b" stroke="#fff" stroke-width=".45"><circle cx="15" cy="3" r=".9"/><circle cx="13" cy="6.2" r=".85"/><circle cx="17.2" cy="5.6" r=".8"/><circle cx="15" cy="10.8" r="1"/></g>',
	AE: triH('#00732f', '#fff', '#111') + '<rect width="5" height="14" fill="#f00"/>',
	IL: '<rect width="20" height="14" fill="#fff"/><rect y="1.6" width="20" height="1.8" fill="#0038b8"/><rect y="10.6" width="20" height="1.8" fill="#0038b8"/><path d="M10 4.6l2.1 3.6H7.9zm0 4.8L7.9 5.8h4.2z" fill="none" stroke="#0038b8" stroke-width=".7"/>',
	SA: '<rect width="20" height="14" fill="#006c35"/><path stroke="#fff" stroke-width="1.2" stroke-linecap="round" d="M5 5.4h10M6.2 7.5h7.6M5.5 10h9"/>',
	IR: triH('#239f40', '#fff', '#da0000') + '<circle cx="10" cy="7" r="1.4" fill="#da0000"/>',
	ZA: '<rect width="20" height="7" fill="#e03c31"/><rect y="7" width="20" height="7" fill="#001489"/><path d="M0 0L9 7 0 14M9 7H20" fill="none" stroke="#fff" stroke-width="3.6"/><path d="M0 0L9 7 0 14M9 7H20" fill="none" stroke="#007749" stroke-width="2.2"/><polygon points="0,2 6.2,7 0,12" fill="#ffb81c"/><polygon points="0,3.2 4.6,7 0,10.8" fill="#111"/>',
	EG: triH('#ce1126', '#fff', '#111') + '<circle cx="10" cy="7" r="1.3" fill="#c09300"/>',
	NG: triV('#008751', '#fff', '#008751'),
	KE: '<rect width="20" height="14" fill="#060"/><rect width="20" height="4.2" fill="#111"/><rect y="4.2" width="20" height="5.6" fill="#fff"/><rect y="4.9" width="20" height="4.2" fill="#b00"/><ellipse cx="10" cy="7" rx="1.6" ry="3.2" fill="#b00" stroke="#111" stroke-width=".7"/><line x1="10" y1="4.4" x2="10" y2="9.6" stroke="#fff" stroke-width=".6"/>',
	SC: '<rect width="20" height="14" fill="#007a3d"/><polygon points="0,14 0,0 7,0" fill="#003f87"/><polygon points="0,14 7,0 14,0" fill="#fcd856"/><polygon points="0,14 14,0 20,0 20,5" fill="#d62828"/><polygon points="0,14 20,5 20,9.5" fill="#fff"/>'
};

function flagSvgHtml(cc) {
	var s = String(cc == null ? '' : cc).trim().toUpperCase();
	if (s === 'UK') s = 'GB';
	if (!/^[A-Z]{2}$/.test(s) || GEO_INVALID_CC[s]) return '';
	var body = FLAG_SVG_BODY[s];
	if (body) return '<svg class="zora-flag-svg" viewBox="0 0 20 14" width="15" height="11" aria-hidden="true">' + body + '</svg>';
	return '<span class="zora-flag-code" aria-hidden="true">' + esc(s) + '</span>';
}

function parseGeoParts(raw, cc) {
	if (raw == null) return { cc: '', text: '', isPrivate: false };
	var s = String(raw).trim();
	if (!s) return { cc: '', text: '', isPrivate: false };
	if (GEO_FLAG_PREFIX_RE.test(s)) {
		var pIso = String.fromCharCode(s.charCodeAt(1) - 0xDDE6 + 65, s.charCodeAt(3) - 0xDDE6 + 65);
		if (pIso === 'UK') pIso = 'GB';
		var rest = s.slice(4).trim();
		if (/^[A-Z]{2}$/.test(pIso) && !GEO_INVALID_CC[pIso]) return { cc: pIso, text: rest, isPrivate: false };
		return { cc: '', text: s, isPrivate: false };
	}
	if (GEO_PRIVATE_RE.test(s)) return { cc: '', text: s, isPrivate: true };
	var tokens = parseGeoTokens(s);
	if (!tokens.length) return { cc: '', text: s, isPrivate: false };

	var explicitIso = resolveCountryIso(cc);
	var t0 = resolveGeoToken(tokens[0]);
	var iso = explicitIso || (t0 ? t0.iso : '');

	if (t0 && t0.isCountry && t0.iso === 'CN' && tokens.length > 1) {
		var t1 = resolveGeoToken(tokens[1]);
		if (t1 && (t1.iso === 'HK' || t1.iso === 'TW' || t1.iso === 'MO')) {
			tokens.shift();
			iso = t1.iso;
			t0 = t1;
		}
	}

	if (!iso || !ccToFlag(iso)) return { cc: '', text: s, isPrivate: false };

	if (t0 && t0.isCountry && t0.iso === iso && tokens.length > 1) {
		tokens.shift();
	}
	return { cc: iso, text: tokens.join(' · '), isPrivate: false };
}

function formatCountryFlag(cc) {
	var raw = String(cc == null ? '' : cc).trim();
	if (!raw) return '';
	if (GEO_FLAG_PREFIX_RE.test(raw)) return raw;
	var iso = resolveCountryIso(raw);
	if (!iso) return raw;
	var flag = ccToFlag(iso);
	if (!flag) return raw;
	var label = (zi18n.getLang() === 'zh' && GEO_ISO_ZH[iso]) ? GEO_ISO_ZH[iso] : iso;
	return flag + ' ' + label;
}

function formatCountryHtml(cc) {
	var raw = String(cc == null ? '' : cc).trim();
	if (!raw) return '';
	if (GEO_FLAG_PREFIX_RE.test(raw)) return formatGeoHtml(raw);
	var iso = resolveCountryIso(raw);
	if (!iso) return esc(raw);
	var svg = flagSvgHtml(iso);
	var label = (zi18n.getLang() === 'zh' && GEO_ISO_ZH[iso]) ? GEO_ISO_ZH[iso] : iso;
	if (!svg) return esc(label);
	return '<span class="zora-geo-wrap">' + svg + '<span class="zora-geo-txt">' + esc(label) + '</span></span>';
}

function formatGeoFlag(raw, cc) {
	var p = parseGeoParts(raw, cc);
	if (!p.text && !p.cc) return '';
	if (p.isPrivate || !p.cc) return p.text;
	var flag = ccToFlag(p.cc);
	if (!flag) return p.text;
	return p.text ? (flag + ' ' + p.text) : flag;
}

function formatGeoHtml(raw, cc) {
	var p = parseGeoParts(raw, cc);
	if (!p.text && !p.cc) return '';
	if (p.isPrivate || !p.cc) return esc(p.text);
	var svg = flagSvgHtml(p.cc);
	if (!svg) return esc(p.text);
	return '<span class="zora-geo-wrap">' + svg + (p.text ? ('<span class="zora-geo-txt">' + esc(p.text) + '</span>') : '') + '</span>';
}

function normalizeProxyEngineLabel(engineLabel, engine) {
	var raw = String(engineLabel || engine || '').trim();
	if (!raw) return 'Proxy';
	var low = raw.toLowerCase();
	if (low === 'honk') return 'Honk';
	if (low === 'mihomo') return 'Mihomo';
	if (low === 'openclash') return 'OpenClash';
	if (low === 'nikki') return 'Nikki';
	if (low === 'singbox' || low === 'sing-box') return 'sing-box';
	return raw;
}

function proxyStartCmd(caps, info) {
	var c = (caps && typeof caps === 'object') ? caps : {};
	var i = (info && typeof info === 'object') ? info : {};
	var cand = [i.proxy_engine, i.engine, c.proxy_engine, c.proxy_label];
	var raw = '';
	for (var idx = 0; idx < cand.length; idx++) {
		var s = String(cand[idx] || '').trim().toLowerCase();
		if (s && s !== 'proxy' && s !== 'none') { raw = s; break; }
	}
	if (!raw) {
		var pe = String(i.proxy_engine || c.proxy_engine || '').trim().toLowerCase();
		if (pe === 'none') return '';
	}
	if (raw === 'openclash') return '/etc/init.d/openclash start';
	if (raw === 'nikki') return '/etc/init.d/nikki start';
	if (raw === 'mihomo') return '/etc/init.d/mihomo start';
	if (raw === 'singbox' || raw === 'sing-box' || raw === 'homeproxy') return '/etc/init.d/sing-box start';
	return '/etc/init.d/honk start';
}

function isSingboxOldVersion(infoOrVer, reason) {
	var ver = '';
	var rsn = '';
	if (infoOrVer && typeof infoOrVer === 'object') {
		var adapter = String(infoOrVer.adapter || '').toLowerCase();
		var eng = String(infoOrVer.proxy_engine || infoOrVer.engine || '').toLowerCase();
		if (adapter && adapter !== 'singbox_rule_set') return false;
		if (!adapter && eng && eng !== 'singbox' && eng !== 'sing-box') return false;
		ver = infoOrVer.singbox_version != null ? infoOrVer.singbox_version : '';
		rsn = infoOrVer.reason != null ? infoOrVer.reason : (reason || '');
	} else {
		ver = infoOrVer != null ? infoOrVer : '';
		rsn = reason != null ? reason : '';
	}
	var s = String(ver || '').trim();
	var m = s.match(/(\d+)\.(\d+)/);
	if (m) {
		var maj = Number(m[1]), min = Number(m[2]);
		if (isFinite(maj) && isFinite(min)) return (maj < 1) || (maj === 1 && min < 10);
	}
	return /(?:<\s*1\.10\b|\bbelow\s+1\.10\b)/i.test(String(rsn || ''));
}

function resolveAutoDirectModeKey(info) {
	var d = (info && typeof info === 'object') ? info : {};
	if (d.writable) return 'dep.autodirect.mode_writable';
	if (isSingboxOldVersion(d)) return 'dep.autodirect.mode_readonly';
	if (d.mounted === true) return 'dep.autodirect.mode_readonly';
	if (d.mounted === false || String(d.mount_hint || '').trim()) return 'dep.autodirect.mode_unmounted';
	return 'dep.autodirect.mode_readonly';
}

function resolveAutoDirectModeText(info, engLabel) {
	var d = (info && typeof info === 'object') ? info : {};
	var eng = engLabel || normalizeProxyEngineLabel(d.engine_label || d.engine, d.proxy_engine || d.engine);
	var key = resolveAutoDirectModeKey(d);
	if (key === 'dep.autodirect.mode_writable') return zi18n.t('dep.autodirect.mode_writable', { engine: eng });
	if (key === 'dep.autodirect.mode_unmounted') return zi18n.t('dep.autodirect.mode_unmounted', { engine: eng });
	return zi18n.t('dep.autodirect.mode_readonly', { engine: eng });
}

function buildAutoDirectDepCaps(baseCaps, d) {
	var base = (baseCaps && typeof baseCaps === 'object') ? baseCaps : {};
	var ad = (d && typeof d === 'object') ? d : {};
	var baseDeps = (base.deps && typeof base.deps === 'object') ? base.deps : {};
	var baseAd = (baseDeps.autodirect && typeof baseDeps.autodirect === 'object') ? baseDeps.autodirect : {};
	var adAvail = !!ad.available;
	var adWritable = !!(adAvail && ad.writable);
	var mergedAd = Object.assign({}, baseAd, {
		status: adWritable ? 'running' : (adAvail ? 'readonly' : (baseAd.status || 'missing')),
		writable: adWritable,
		mounted: typeof ad.mounted === 'boolean' ? ad.mounted : baseAd.mounted,
		adapter: ad.adapter != null ? ad.adapter : (baseAd.adapter || ''),
		provider_name: ad.provider_name != null ? ad.provider_name : (baseAd.provider_name || ''),
		provider_path: ad.provider_path != null ? ad.provider_path : (baseAd.provider_path || ''),
		mount_hint: ad.mount_hint != null ? ad.mount_hint : (baseAd.mount_hint || ''),
		reason: ad.reason != null ? ad.reason : (baseAd.reason || base.autodirect_reason || ''),
		singbox_version: ad.singbox_version != null ? ad.singbox_version : (baseAd.singbox_version || ''),
		proxy_engine: ad.engine || baseAd.proxy_engine || base.proxy_engine || '',
		engine_label: ad.engine_label || baseAd.engine_label || base.proxy_label || ''
	});
	mergedAd.engine = mergedAd.engine_label || mergedAd.proxy_engine || baseAd.engine || '';
	return Object.assign({}, base, {
		autodirect: adWritable,
		proxy_active: adAvail || !!base.proxy_active,
		proxy_engine: mergedAd.proxy_engine || (adAvail ? '' : 'none'),
		proxy_label: mergedAd.engine_label || base.proxy_label || '',
		autodirect_reason: mergedAd.reason || '',
		deps: Object.assign({}, baseDeps, { autodirect: mergedAd })
	});
}

function getDepStatus(depId, caps) {
	var id = String(depId || '').trim();
	var c = (caps && typeof caps === 'object') ? caps : {};
	var deps = (c.deps && typeof c.deps === 'object') ? c.deps : null;
	var d = (deps && deps[id] && typeof deps[id] === 'object') ? deps[id] : null;
	if (id === 'autodirect') {
		var src = d || {};
		var adSt = d ? String(src.status || '').toLowerCase() : '';
		if (adSt !== 'running' && adSt !== 'stopped' && adSt !== 'readonly' && adSt !== 'missing') {
			if (src.writable === true || (!d && (c.autodirect === true || c.writable === true))) adSt = 'running';
			else if (src.writable === false && (src.mounted === false || src.readonly === true || src.adapter || c.proxy_active === true)) adSt = 'readonly';
			else if (src.running === true) adSt = 'running';
			else if (src.readonly === true || src.mounted === false) adSt = 'readonly';
			else if (!d && c.proxy_active === true && ((c.proxy_engine && c.proxy_engine !== 'none') || c.autodirect_adapter || c.adapter || c.mounted === false)) adSt = 'readonly';
			else if (src.installed === true) adSt = 'stopped';
			else adSt = 'missing';
		}
		var adProxyEngine = String(src.proxy_engine || src.engine || c.proxy_engine || '');
		var adEng = normalizeProxyEngineLabel(src.engine_label || src.engine || c.proxy_label, adProxyEngine || (adSt === 'running' ? 'honk' : ''));
		var adReason = String(src.reason != null ? src.reason : (c.autodirect_reason || c.reason || ''));
		var adInfo = Object.assign({}, src, {
			engine: adEng,
			proxy_engine: adProxyEngine,
			adapter: String(src.adapter != null ? src.adapter : (c.autodirect_adapter || c.adapter || '')),
			writable: typeof src.writable === 'boolean' ? src.writable : (adSt === 'running'),
			mounted: typeof src.mounted === 'boolean' ? src.mounted : (typeof c.autodirect_mounted === 'boolean' ? c.autodirect_mounted : (typeof c.mounted === 'boolean' ? c.mounted : undefined)),
			provider_name: String(src.provider_name != null ? src.provider_name : (c.provider_name || '')),
			provider_path: String(src.provider_path != null ? src.provider_path : (c.provider_path || '')),
			mount_hint: String(src.mount_hint != null ? src.mount_hint : (c.mount_hint || '')),
			reason: adReason,
			singbox_version: String(src.singbox_version != null ? src.singbox_version : (c.singbox_version || ''))
		});
		return {
			status: adSt,
			info: adInfo,
			adapter: adInfo.adapter,
			writable: adInfo.writable,
			mounted: adInfo.mounted,
			provider_name: adInfo.provider_name,
			provider_path: adInfo.provider_path,
			mount_hint: adInfo.mount_hint,
			reason: adInfo.reason,
			singbox_version: adInfo.singbox_version
		};
	}
	if (d) {
		var st = String(d.status || '').toLowerCase();
		if (st !== 'running' && st !== 'stopped' && st !== 'readonly' && st !== 'missing') {
			if (d.running === true) st = 'running';
			else if (d.readonly === true) st = 'readonly';
			else if (d.installed === true) st = 'stopped';
			else st = 'missing';
		}
		return { status: st, info: d };
	}
	if (id === 'qosmate') {
		return { status: c.qosmate === true ? 'running' : 'missing', info: { installed: c.qosmate === true, running: c.qosmate === true } };
	}
	if (id === 'proxy') {
		if (c.proxy_active === true) return { status: 'running', info: { engine: c.proxy_label || c.proxy_engine || '' } };
		if (c.proxy_engine && c.proxy_engine !== 'none') return { status: 'stopped', info: { engine: c.proxy_label || c.proxy_engine || '' } };
		return { status: 'missing', info: {} };
	}
	if (id === 'wg') {
		return { status: c.wg_home === true ? 'running' : 'missing', info: { installed: c.wg_home === true, running: c.wg_home === true } };
	}
	if (id === 'dns_learn') {
		if (c.dns_learn === true || (c.ebpf && c.ebpf.active === true)) return { status: 'running', info: { ebpf: !!(c.ebpf && c.ebpf.active) } };
		var dlReason = String(c.dns_learn_reason || '');
		if (dlReason && !/未安装/i.test(dlReason) && /(未运行|关闭|stopped|disabled)/i.test(dlReason)) {
			return { status: 'stopped', info: {} };
		}
		return { status: 'missing', info: {} };
	}
	if (id === 'appid') {
		if (c.dns_learn === true || (c.ebpf && c.ebpf.active === true)) return { status: 'running', info: { ebpf: !!(c.ebpf && c.ebpf.active) } };
		return { status: 'running', info: {} };
	}
	if (id === 'geoip') {
		var hasGeo = c.geoip_ready === true || c.has_geoip === true || c.geoip === true;
		return { status: hasGeo ? 'running' : 'missing', info: { installed: hasGeo } };
	}
	if (id === 'dnsmasq') {
		if (c.dnsmasq === false) return { status: 'stopped', info: { installed: true, running: false } };
		return { status: 'running', info: { installed: true, running: true } };
	}
	return { status: 'missing', info: {} };
}

function renderDepGuideHtml(depId, caps, opts) {
	var id = String(depId || '').trim();
	var o = opts || {};
	var st = getDepStatus(id, caps);
	var status = st.status || 'missing';
	var info = st.info || {};
	if (o.hideWhenRunning && status === 'running') return '';

	var statusKey = status === 'running' ? 'dep.status_running'
		: (status === 'stopped' ? 'dep.status_stopped'
		: (status === 'readonly' ? 'dep.status_readonly' : 'dep.status_missing'));
	var title = zi18n.t('dep.' + id + '.title');

	var desc = '';
	var mountHintHtml = '';
	if (id === 'autodirect' && status === 'readonly') {
		var eng = normalizeProxyEngineLabel(info.engine || info.engine_label || (caps && caps.proxy_label), info.proxy_engine || (caps && caps.proxy_engine));
		var adAdapter = String(info.adapter || '');
		var sbOld = isSingboxOldVersion(info);
		if (sbOld) {
			title = zi18n.t('dep.autodirect.mode_readonly', { engine: eng });
			desc = zi18n.t('dep.autodirect.singbox_old', { version: info.singbox_version || '< 1.10' });
		} else if (info.mounted === true) {
			title = zi18n.t('dep.autodirect.mode_readonly', { engine: eng });
			desc = String(info.reason || '').trim() || zi18n.t('dep.autodirect.readonly', { engine: eng });
		} else if (adAdapter === 'mihomo_rule_provider' && info.mounted === false) {
			title = zi18n.t('dep.autodirect.mode_unmounted', { engine: eng });
			desc = zi18n.t('dep.autodirect.unmounted_mihomo', {
				engine: eng,
				name: info.provider_name || 'zora-autodirect',
				path: info.provider_path || '/etc/zora/providers/autodirect.yaml'
			});
		} else if (adAdapter === 'singbox_rule_set' && info.mounted === false) {
			title = zi18n.t('dep.autodirect.mode_unmounted', { engine: eng });
			desc = zi18n.t('dep.autodirect.unmounted_singbox', {
				name: info.provider_name || 'zora-autodirect',
				path: info.provider_path || '/etc/zora/providers/autodirect.json'
			});
		} else {
			title = zi18n.t('dep.autodirect.mode_readonly', { engine: eng });
			desc = zi18n.t('dep.autodirect.readonly', { engine: eng });
			if (info.reason) desc += ' · ' + info.reason;
		}
		var hintStr = (!sbOld && info.mounted === false && (adAdapter === 'mihomo_rule_provider' || adAdapter === 'singbox_rule_set'))
			? String(info.mount_hint || '').trim()
			: '';
		if (hintStr) {
			var preHtml = '<pre class="zora-dep-cmd mono" style="white-space:pre-wrap;overflow-x:auto;text-align:left;max-width:100%;margin:4px 0 0;padding:8px 10px;border-radius:8px;font-size:11px;line-height:1.45;">' + esc(hintStr) + '</pre>';
			var copyBtnHtml = '<button type="button" class="btn-ghost is-xs zora-dep-copy" data-dep-copy="' + esc(hintStr) + '">' + esc(zi18n.t('dep.copy_cmd')) + '</button>';
			if (o.compact) {
				mountHintHtml = '<div class="zora-dep-act-row">' + copyBtnHtml + '</div>' +
					'<details class="zora-wdg-dep-det" style="width:100%;text-align:left;margin-top:4px;">' +
						'<summary style="cursor:pointer;font-size:11.5px;color:var(--ink-secondary);">' + esc(zi18n.t('dep.guide_toggle')) + '</summary>' +
						preHtml +
					'</details>';
			} else {
				mountHintHtml = '<div style="display:flex;flex-direction:column;gap:6px;width:100%;margin-top:2px;">' +
					preHtml +
					'<div class="zora-dep-act-row" style="margin-top:0;">' + copyBtnHtml + '</div>' +
				'</div>';
			}
		}
	} else if (status === 'stopped' && zi18n.DICT && zi18n.DICT.zh && Object.prototype.hasOwnProperty.call(zi18n.DICT.zh, 'dep.' + id + '.stopped')) {
		desc = zi18n.t('dep.' + id + '.stopped');
	} else {
		desc = zi18n.t('dep.' + id + '.desc');
	}

	var cmd = '';
	var reprobeBtnHtml = (status === 'missing' || status === 'stopped')
		? ('<button type="button" class="btn-ghost is-xs zora-dep-reprobe" data-zora-reprobe="1"' + (o.reprobeId ? (' id="' + esc(o.reprobeId) + '"') : '') + '>' + esc(L('重新检测', 'Re-detect')) + '</button>')
		: '';
	var actionHtml = mountHintHtml;
	if (!actionHtml && id === 'geoip') {
		if (status !== 'running') {
			actionHtml = '<div class="zora-dep-act-row"><button type="button" class="btn-tactile is-xs zora-dep-goto" data-dep-goto="feeds">' + esc(zi18n.t('dep.goto_feeds')) + '</button>' + reprobeBtnHtml + '</div>';
		}
	} else if (!actionHtml && status !== 'running') {
		if (id === 'qosmate') {
			cmd = status === 'stopped'
				? '/etc/init.d/qosmate enable && /etc/init.d/qosmate start'
				: 'sh -c "$(wget -O - https://raw.githubusercontent.com/hudra0/qosmate/main/install.sh)"';
		} else if (id === 'autodirect' || id === 'proxy') {
			if (status === 'stopped') cmd = proxyStartCmd(caps, info);
		} else if (id === 'wg') {
			cmd = status === 'stopped'
				? '/etc/init.d/wg-home start'
				: 'apk add kmod-wireguard wireguard-tools';
		} else if (id === 'dns_learn' || id === 'appid') {
			cmd = '/etc/init.d/zorad restart';
		} else if (id === 'dnsmasq') {
			cmd = '/etc/init.d/dnsmasq start';
		}
		if (cmd) {
			if (o.compact) {
				actionHtml = '<div class="zora-dep-act-row">' +
					'<button type="button" class="btn-ghost is-xs zora-dep-copy" data-dep-copy="' + esc(cmd) + '" title="' + esc(cmd) + '">' + esc(zi18n.t(status === 'stopped' ? 'dep.copy_cmd' : 'dep.copy_install')) + '</button>' +
					reprobeBtnHtml +
				'</div>';
			} else {
				actionHtml = '<div class="zora-dep-cmd-row">' +
					'<code class="zora-dep-cmd mono" title="' + esc(cmd) + '">' + esc(cmd) + '</code>' +
					'<button type="button" class="btn-ghost is-xs zora-dep-copy" data-dep-copy="' + esc(cmd) + '">' + esc(zi18n.t('dep.copy_cmd')) + '</button>' +
					reprobeBtnHtml +
				'</div>';
			}
		} else if (reprobeBtnHtml) {
			actionHtml = '<div class="zora-dep-act-row">' + reprobeBtnHtml + '</div>';
		}
	}

	if (o.compact) {
		return '<div class="zora-dep-guide is-' + esc(status) + ' is-compact" data-dep-id="' + esc(id) + '">' +
			'<div class="zora-dep-title">' + esc(title) + '</div>' +
			'<div class="zora-dep-desc">' + esc(desc) + '</div>' +
			actionHtml +
		'</div>';
	}
	return '<div class="zora-dep-guide is-' + esc(status) + '" data-dep-id="' + esc(id) + '">' +
		'<div class="zora-dep-head">' +
			'<span class="zora-dep-title">' + esc(title) + '</span>' +
			'<span class="zora-dep-status is-' + esc(status) + '"><span class="zora-status-dot"></span>' + esc(zi18n.t(statusKey)) + '</span>' +
		'</div>' +
		'<div class="zora-dep-desc">' + esc(desc) + '</div>' +
		actionHtml +
	'</div>';
}

function bindDepGuideActions(root) {
	if (!root || root._zoraDepBound) return;
	root._zoraDepBound = true;
	root.addEventListener('click', function(ev) {
		var copyBtn = ev.target && ev.target.closest ? ev.target.closest('[data-dep-copy]') : null;
		if (copyBtn) {
			ev.stopPropagation();
			var txt = String(copyBtn.getAttribute('data-dep-copy') || '').trim();
			if (txt) {
				dom.copyText(txt, function() {
					toast(zi18n.t('dep.copied'), 'ok');
				}, function() {
					toast(L('复制失败', 'Copy failed'), 'warn');
				});
			}
			return;
		}
		var gotoBtn = ev.target && ev.target.closest ? ev.target.closest('[data-dep-goto]') : null;
		if (gotoBtn) {
			ev.stopPropagation();
			var targetTab = String(gotoBtn.getAttribute('data-dep-goto') || '').trim();
			if (targetTab) {
				window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: targetTab } }));
			}
		}
	});
}

return baseclass.extend({
	ccToFlag: ccToFlag,
	flagSvgHtml: flagSvgHtml,
	formatCountryFlag: formatCountryFlag,
	formatCountryHtml: formatCountryHtml,
	formatGeoFlag: formatGeoFlag,
	formatGeoHtml: formatGeoHtml,
	formatSchedSummary: formatSchedSummary,
	formatSchedStateLabel: formatSchedStateLabel,
	formatSchedWeekLabel: formatSchedWeekLabel,
	formatSchedMonthLabel: formatSchedMonthLabel,
	schedModeOf: schedModeOf,
	normalizeProxyEngineLabel: normalizeProxyEngineLabel,
	isSingboxOldVersion: isSingboxOldVersion,
	resolveAutoDirectModeKey: resolveAutoDirectModeKey,
	resolveAutoDirectModeText: resolveAutoDirectModeText,
	getDepStatus: getDepStatus,
	renderDepGuideHtml: renderDepGuideHtml,
	bindDepGuideActions: bindDepGuideActions,
	DEFAULT_SITE_PROBES: DEFAULT_SITE_PROBES,
	getDefaultSiteProbes: getDefaultSiteProbes,
	getConfiguredSiteProbes: getConfiguredSiteProbes,
	getEnabledSiteProbes: getEnabledSiteProbes,
	siteProbeLabel: siteProbeLabel,

	create: function(ov) {
		var inst = Object.create(this);
		Object.assign(inst, {
			ov: ov, data: {}, flowsMode: 'all', flowsProto: 'all', flowsFrozen: false, flowsQuery: '', flowsSearchOpen: false, dnsTab: 'samples', dnsRange: '24h', dnsHitsView: 'top', dnsFrozen: false,
			_dnsLiveTimer: null, _dnsLiveIntervalMs: 0, _dnsInFlight: false, _lfLiveBusy: false, _inViewWaiters: null, editingGroupId: null, _flowsSeq: 0, _classifyTarget: null,
			_adDryOpen: false, _adDryPending: false, _adDryDismissed: false, _adDryTimers: [],
			groupDrawerEl: null, classifyModalEl: null, splitDrawerEl: null, _classifyKeepInspector: false,
			_wpSites: {}, _wpSiteHist: {}, _wpSiteTimer: null, _wpSiteIntervalMs: 0, _wpProbeInFlight: false, _wpProbeAutoDone: false, _wpSplitState: null, _wpSplitSeq: 0, _wpAsnCache: {},
			_wpSitesChangedTimer: null,
			_wpSpan: '15m', _wpZoom: null, _wpMode: 'all', _wpPaused: false, _wpForceRender: false, _wpSeries: null, _wpSeriesLoading: false, _wpSeriesError: '',
			_wpScrubSeries: null, _wpScrubTs: 0, _wpScrubLoading: false, _wpScrubFailTs: 0,
			_wpBrushing: false, _wpBrushCleanup: null, _wpScrubCleanup: null, _wpWheelTimer: null,
			_wpReqSeq: 0, _wpCalCleanup: null, _wpLiveDirty: false,
			_wpHidden: { cn: false, dns: false, prx: false },
			_wpChartPts: null, _wpHoverIdx: -1, _wpLastDoc: null, _wpLegendHtml: '', _wpProxyActive: false,
			_wpViewStart: 0, _wpViewEnd: 0, _wpResolution: '15s',
			_schedProfiles: null, _schedFetching: false, _schedMenuEl: null, _schedMenuGid: null, _schedMenuCleanup: null,
			_onPollChanged: null, _onSiteProbesChanged: null
		});
		inst._onPollChanged = function(ev) {
			var k = ev && ev.detail && ev.detail.key;
			if (!k || k === 'dns_poll_sec') {
				inst.syncDnsLiveTimer();
				if (inst.data && inst.data.dns_radar) inst.updateDnsRadar();
			}
			if (!k || k === 'site_probe_sec') inst.syncWpSiteTimer();
		};
		inst._onSiteProbesChanged = function() {
			inst._rebuildWpSitesDom();
		};
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('zora:poll-changed', inst._onPollChanged);
			window.addEventListener('zora:site-probes-changed', inst._onSiteProbesChanged);
		}
		return inst;
	},

	mountOverlays: function() { this.mountGroupDrawer(); this.mountClassifyModal(); this.mountSplitDrawer(); },

	closeClassifyModal: function() {
		var keep = !!this._classifyKeepInspector;
		this._classifyKeepInspector = false;
		if (keep) { if (this.classifyModalEl) this.classifyModalEl.classList.remove('is-open'); return; }
		this.closeAllOverlays(true);
	},

	closeAllOverlays: function(alsoScrim) {
		this._classifyKeepInspector = false;
		this.closeGroupSchedMenu();
		this._closeWpCalPop();
		if (this.groupDrawerEl) this.groupDrawerEl.classList.remove('is-open');
		if (this.classifyModalEl) this.classifyModalEl.classList.remove('is-open');
		if (this.splitDrawerEl) this.splitDrawerEl.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	_clearInView: function(key) {
		var map = this._inViewWaiters;
		if (!map || !map[key]) return;
		var rec = map[key];
		if (rec.card && typeof rec.card.removeEventListener === 'function') rec.card.removeEventListener('zora:in-view', rec.fn);
		delete map[key];
	},

	_deferInView: function(key, card, cb) {
		if (!card || typeof card.addEventListener !== 'function') return;
		if (!this._inViewWaiters) this._inViewWaiters = Object.create(null);
		var existing = this._inViewWaiters[key];
		if (existing && existing.card === card) return;
		this._clearInView(key);
		var self = this;
		var onInView = function() { self._clearInView(key); cb(); };
		this._inViewWaiters[key] = { card: card, fn: onInView };
		card.addEventListener('zora:in-view', onInView);
	},

	destroy: function() {
		this._clearInView('_lf');
		this._clearInView('_dr');
		this._closeWpCalPop();
		if (this._wpBrushCleanup) { this._wpBrushCleanup(); this._wpBrushCleanup = null; }
		if (this._wpScrubCleanup) { this._wpScrubCleanup(); this._wpScrubCleanup = null; }
		if (this._wpWheelTimer) { clearTimeout(this._wpWheelTimer); this._wpWheelTimer = null; }
		if (this._onPollChanged && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
			window.removeEventListener('zora:poll-changed', this._onPollChanged);
			this._onPollChanged = null;
		}
		if (this._onSiteProbesChanged && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
			window.removeEventListener('zora:site-probes-changed', this._onSiteProbesChanged);
			this._onSiteProbesChanged = null;
		}
		if (this._wpSitesChangedTimer) { clearTimeout(this._wpSitesChangedTimer); this._wpSitesChangedTimer = null; }
		if (this._wpSiteTimer) { clearInterval(this._wpSiteTimer); this._wpSiteTimer = null; this._wpSiteIntervalMs = 0; }
		this._wpBrushing = false;
		this.closeGroupSchedMenu();
		if (this._dnsLiveTimer) { clearInterval(this._dnsLiveTimer); this._dnsLiveTimer = null; this._dnsLiveIntervalMs = 0; }
		if (Array.isArray(this._adDryTimers)) { this._adDryTimers.forEach(clearTimeout); this._adDryTimers = []; }
	},

	ingestSnapshot: function(snap) {
		if (!snap || typeof snap !== 'object') return;
		var mods = snap.modules || {}, self = this;
		Object.keys(mods).forEach(function(k) {
			if (k === 'live_flows' && (self.flowsFrozen || self.flowsMode !== 'all' || self.flowsProto !== 'all')) return;
			if (k === 'dns_radar') {
				if (self.dnsFrozen || (self.dnsRange && self.dnsRange !== '24h')) return;
				var inc = mods[k], cur = self.data.dns_radar;
				var incSeries = inc && Array.isArray(inc.series) ? inc.series : [];
				var curSeries = cur && Array.isArray(cur.series) ? cur.series : [];
				if (inc && inc.feature_enabled !== false && inc.domain_log !== false && !incSeries.length && curSeries.length) return;
			}
			self.data[k] = mods[k];
		});
		if (mods.live_flows && (this.flowsMode !== 'all' || this.flowsProto !== 'all') && !this.flowsFrozen && this.ov.isWidgetVisible('live_flows')) this.refreshLiveFlows(true, false);
		if (mods.dns_radar && this.dnsRange && this.dnsRange !== '24h' && !this.dnsFrozen && this.ov.isWidgetVisible('dns_radar')) this.refreshDnsRadar(true);
	},

	buildShell: function(cfg, meta) {
		var self = this, id = cfg.id, en = zi18n.isEn(); meta = meta || {};
		var shell = function(title, leftExtra, rightEls, bodyId) {
			var body = E('div', { 'class': 'bento-body', id: bodyId });
			if (bodyId === 'zora-lf-body' || bodyId === 'zora-dr-body') {
				body.addEventListener('click', function(ev) {
					var btn = ev.target && ev.target.closest ? ev.target.closest('[data-zora-open-logs]') : null;
					if (!btn || (body.contains && !body.contains(btn))) return;
					var subtab = btn.getAttribute('data-zora-open-logs') || '';
					if (subtab) window.dispatchEvent(new CustomEvent('zora:open-logs', { detail: { subtab: subtab } }));
				});
			}
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, title)].concat(leftExtra || [])),
					E('div', { 'class': 'card-head-right' }, rightEls)
				]),
				body
			]);
		};
		var mkFreeze = function(btnId, frozen, sigProp, onClick) {
			var b = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: btnId, click: onClick });
			syncFreezeBtn(b, frozen, sigProp); return b;
		};

		if (id === 'wan_pulse') {
			var splitTip = en ? 'Split-Routing IP Check' : '出口分流自检（国内 / 海外 / ASN）';
			var wpSplitBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-wp-split-btn', title: splitTip, 'aria-label': splitTip, click: function() { self.openSplitDrawer(); } });
			wpSplitBtn.innerHTML = SVG_WP_SPLIT;
			var wpModeSeg = E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-wp-modes', role: 'tablist', 'aria-label': en ? 'Latency series mode' : '延迟曲线模式' }, [
				{ k: 'all', zh: '全部', en: 'All' }, { k: 'proxy', zh: '代理', en: 'Proxy' }, { k: 'direct', zh: '直连', en: 'Direct' }
			].map(function(o) {
				var active = (self._wpMode || 'all') === o.k;
				return E('button', {
					type: 'button', 'class': 'seg-btn' + (active ? ' is-active' : ''), 'data-wp-mode': o.k, role: 'tab', 'aria-selected': active ? 'true' : 'false',
					title: o.k === 'all' ? (en ? 'All series' : '全部曲线') : (o.k === 'proxy' ? (en ? 'Proxy only' : '仅看代理') : (en ? 'Direct only' : '仅看直连')),
					click: function() { self._setWpMode(o.k); }
				}, en ? o.en : o.zh);
			}));
			var wpPauseBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill is-live', id: 'zora-wp-pause-btn', click: function() {
				var isEn = zi18n.isEn();
				self._wpPaused = !self._wpPaused;
				if (!self._wpPaused) { self._wpLiveDirty = false; self.updateWanPulse(); }
				else syncFreezeBtn(wpPauseBtn, true, '_wpPauseSig');
				toast(self._wpPaused ? (isEn ? 'Latency refresh paused' : '延迟监控已暂停') : (isEn ? 'Latency refresh resumed' : '延迟监控已恢复'));
			} });
			syncFreezeBtn(wpPauseBtn, self._wpPaused, '_wpPauseSig');
			var wpShell = shell(meta.title || zi18n.t('card.wan_pulse.title'), [E('span', { 'class': 'z-status is-ok', id: 'zora-wp-grade', hidden: 'hidden' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', { 'class': 'z-status-lbl' }, '')])], [
				wpModeSeg, wpSplitBtn, wpPauseBtn
			], 'zora-wp-body');
			var wpBody = wpShell.querySelector('#zora-wp-body');
			if (wpBody) {
				var clearWpHover = function() {
					var hadHover = self._wpHoverIdx >= 0;
					if (hadHover) { self._wpHoverIdx = -1; self._applyWpHover(-1); }
					if (hadHover && self._wpLiveDirty && !self._wpBrushing) {
						self._wpLiveDirty = false;
						self.updateWanPulse();
					}
				};
				var clearWpScrubHover = function() {
					if (self._wpBrushing) return;
					self._hideWpScrubPreview();
				};
				wpBody.addEventListener('click', function(ev) {
					var tsInspect = ev.target && ev.target.closest ? ev.target.closest('[data-wp-ts-inspect]') : null;
					if (tsInspect) {
						ev.stopPropagation();
						var tsVal = Number(tsInspect.getAttribute('data-wp-ts-inspect'));
						if (isFinite(tsVal) && tsVal > 0) window.dispatchEvent(new CustomEvent('zora:time-slice', { detail: { ts: tsVal, source: 'latency', windowSec: self._wpTimeSliceWindowSec() } }));
						return;
					}
					var togBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-toggle]') : null;
					if (togBtn) {
						var tk = togBtn.getAttribute('data-wp-toggle');
						if (tk === 'cn' || tk === 'dns' || tk === 'prx') self._toggleWpSeries(tk);
						return;
					}
					var rangeBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-range]') : null;
					if (rangeBtn) {
						self._setWpSpan(rangeBtn.getAttribute('data-wp-range'));
						return;
					}
					var calBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-cal]') : null;
					if (calBtn) {
						self._openWpCalPopover(calBtn);
						return;
					}
					var zbBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-zb]') : null;
					if (zbBtn && !zbBtn.disabled) {
						var act = zbBtn.getAttribute('data-wp-zb');
						if (act === 'pan-left') self._panWpByFraction(-0.5);
						else if (act === 'pan-right') self._panWpByFraction(0.5);
						else if (act === 'zoom-out' || act === 'zoom-in') {
							var b = self._getWpViewBounds();
							self._zoomWpAround((b.start + b.end) * 0.5, act === 'zoom-out' ? 2.0 : 0.5, 0.5);
						} else if (act === 'live') self._resetWpToLive();
						return;
					}
					var siteBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-site]') : null;
					if (siteBtn) { self.probeSingleSite(siteBtn.getAttribute('data-wp-site')); return; }
				});
				wpBody.addEventListener('dblclick', function(ev) {
					var stage = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-stage') : null;
					if (stage && !self._isWpLive()) self._resetWpToLive();
				});
				wpBody.addEventListener('wheel', function(ev) {
					if (!ev.ctrlKey && !ev.metaKey) return;
					var stage = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-stage') : null;
					if (!stage) return;
					ev.preventDefault();
					var rect = stage.getBoundingClientRect();
					if (!rect || rect.width <= 0) return;
					var plotPx = Math.max(1, rect.width * (WP_PLOT_W / WP_SVG_W));
					var ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / plotPx));
					var bounds = self._getWpViewBounds();
					var anchorTs = bounds.start + ratio * Math.max(1, bounds.end - bounds.start);
					self._zoomWpAround(anchorTs, ev.deltaY < 0 ? 0.5 : 2.0, ratio, { debounceMs: 140 });
				}, { passive: false });
				wpBody.addEventListener('pointermove', function(ev) {
					if (self._wpBrushing) return;
					var stage = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-stage') : null;
					if (stage) {
						clearWpScrubHover();
						self._handleWpPointer(stage, ev);
						return;
					}
					clearWpHover();
					var scrub = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-scrubber') : null;
					if (scrub) self._handleWpScrubHover(scrub, ev);
					else clearWpScrubHover();
				});
				wpBody.addEventListener('pointerdown', function(ev) {
					if (ev.pointerType === 'mouse' && ev.button !== 0) return;
					var stage = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-stage') : null;
					if (stage) { self._startWpStageBrush(stage, ev); return; }
					var scrub = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-scrubber') : null;
					if (scrub) { self._startWpScrubDrag(scrub, ev); }
				});
				wpBody.addEventListener('pointerout', function(ev) {
					var fromStage = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-stage') : null;
					if (fromStage) {
						var toStage = ev.relatedTarget && ev.relatedTarget.closest ? ev.relatedTarget.closest('.zora-wp-stage') : null;
						if (!toStage && !self._wpBrushing && !isCoarseTouchEvent(ev)) clearWpHover();
					}
					var fromScrub = ev.target && ev.target.closest ? ev.target.closest('.zora-wp-scrubber') : null;
					if (fromScrub) {
						var toScrub = ev.relatedTarget && ev.relatedTarget.closest ? ev.relatedTarget.closest('.zora-wp-scrubber') : null;
						if (!toScrub && !self._wpBrushing) clearWpScrubHover();
					}
				});
				wpBody.addEventListener('pointerleave', function(ev) { if (isCoarseTouchEvent(ev)) return; if (!self._wpBrushing) { clearWpHover(); clearWpScrubHover(); } });
				wpBody.addEventListener('pointercancel', function() { clearWpHover(); clearWpScrubHover(); });
			}
			return wpShell;
		}
		if (id === 'autodirect') {
			var adHint = L('自动检测掉入兜底代理的域名，可直连的切到直连', 'Patrols fallback-proxied domains and routes reachable ones direct');
			var adSetLbl = L('自动直连设置', 'Auto-Direct Settings'), adDryLbl = L('模拟检测（仅预览，不修改规则）', 'Preview (no rule changes)');
			var adSetBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-ad-settings', title: adSetLbl, 'aria-label': adSetLbl, click: function() { window.__zoraPendingModuleConfig = 'zora.autodirect'; self.ov.switchSurface('settings', false, 'modules'); } });
			adSetBtn.innerHTML = SVG_GEAR; adSetBtn._adLang = zi18n.getLang();
			var adDryBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-ad-dryrun', 'data-ad-dry': '1', title: adDryLbl, 'aria-label': adDryLbl, click: function(ev) { self.handleAutoDirectDryRun(ev.currentTarget); } });
			adDryBtn.innerHTML = SVG_PROBE; adDryBtn._adDrySig = '0|' + zi18n.getLang();
			return shell(meta.title || zi18n.t('card.autodirect.title'), [
				E('span', { 'class': 'z-status is-muted', id: 'zora-ad-mode' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', { 'class': 'z-status-lbl' }, zi18n.t('common.probing'))]),
				E('span', { 'class': 'zora-ad-fail-dot', id: 'zora-ad-fail-dot', hidden: true, 'data-tip': '' }),
				E('span', { 'class': 'zora-ad-hint', id: 'zora-ad-hint', title: adHint, 'aria-label': adHint, tabindex: '0' }, '?')
			], [
				E('button', { type: 'button', 'class': 'micro-pill', id: 'zora-ad-toggle', 'data-ad-toggle': '1', 'aria-pressed': 'false', click: function(ev) { self.handleAutoDirectToggle(ev.currentTarget); } }, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { id: 'zora-ad-toggle-lbl' }, en ? 'Auto: Off' : '自动直连: 关')]),
				adDryBtn, adSetBtn
			], 'zora-ad-body');
		}
		if (id === 'live_flows') {
			var freezeBtn = mkFreeze('zora-lf-freeze', self.flowsFrozen, '_lfFreezeSig', function() {
				var isEn = zi18n.isEn(); self.flowsFrozen = !self.flowsFrozen; self.updateLiveFlowsHeader();
				if (!self.flowsFrozen) self.refreshLiveFlows(false, true);
				toast(self.flowsFrozen ? (isEn ? 'Live flows paused' : '实时流已暂停') : (isEn ? 'Live flows resumed' : '实时流已恢复'));
			});
			var protoSel = E('select', {
				'class': 'micro-pill zora-sort-select zora-lf-proto-sel', id: 'zora-lf-proto',
				'aria-label': L('按协议筛选', 'Filter by protocol'),
				change: function(ev) {
					self.flowsProto = (ev.currentTarget && ev.currentTarget.value) || 'all';
					self.updateLiveFlowsHeader();
					self.refreshLiveFlows(false, true);
				}
			}, [
				{ k: 'all', l: L('全部', 'All') },
				{ k: 'tcp', l: 'TCP' },
				{ k: 'udp', l: 'UDP' },
				{ k: 'quic', l: 'QUIC' },
				{ k: 'icmp', l: 'ICMP' },
				{ k: 'other', l: L('其他', 'Other') }
			].map(function(o) {
				var attrs = { value: o.k };
				if (self.flowsProto === o.k) attrs.selected = 'selected';
				return E('option', attrs, o.l);
			}));
			var lfSearchOpen = !!(self.flowsSearchOpen || String(self.flowsQuery || '').trim());
			var lfSearchLbl = L('筛选活跃连接', 'Search active flows');
			var lfSearchBtn = E('button', {
				type: 'button',
				'class': 'micro-pill zora-icon-pill' + (lfSearchOpen ? ' is-active' : ''),
				id: 'zora-lf-search-btn',
				title: lfSearchLbl,
				'aria-label': lfSearchLbl,
				'aria-expanded': lfSearchOpen ? 'true' : 'false',
				click: function() {
					self.flowsSearchOpen = !self.flowsSearchOpen;
					if (!self.flowsSearchOpen && self.flowsQuery) {
						self.flowsQuery = '';
						var sInp = self.ov.byId('zora-lf-search');
						if (sInp) sInp.value = '';
					}
					self.updateLiveFlowsHeader();
					self.updateLiveFlows();
					if (self.flowsSearchOpen) {
						var inp = self.ov.byId('zora-lf-search');
						if (inp) inp.focus();
					}
				}
			});
			lfSearchBtn.innerHTML = SVG_SEARCH;
			var lfSearchIco = E('span', { 'class': 'zora-conn-search-ico', 'aria-hidden': 'true' });
			lfSearchIco.innerHTML = SVG_SEARCH;
			var lfSearchClear = E('button', {
				type: 'button',
				'class': 'zora-conn-search-clear',
				id: 'zora-lf-search-clear',
				hidden: self.flowsQuery ? null : 'hidden',
				title: L('清除搜索', 'Clear search'),
				'aria-label': L('清除搜索', 'Clear search'),
				click: function() {
					self.flowsQuery = '';
					var inp = self.ov.byId('zora-lf-search');
					if (inp) { inp.value = ''; inp.focus(); }
					self.updateLiveFlowsHeader();
					self.updateLiveFlows();
				}
			});
			lfSearchClear.innerHTML = SVG_CLEAR;
			var lfSearchWrap = E('div', {
				'class': 'zora-collapse zora-lf-search-collapse' + (lfSearchOpen ? ' is-open' : ''),
				id: 'zora-lf-search-wrap',
				'aria-hidden': lfSearchOpen ? 'false' : 'true'
			}, [
				E('div', { 'class': 'zora-collapse-inner' }, [
					E('div', { 'class': 'zora-conn-search-bar' }, [
						lfSearchIco,
						E('input', {
							type: 'text',
							'class': 'zora-bare-input zora-conn-search-inp',
							id: 'zora-lf-search',
							placeholder: L('筛选域名 / IP / 端口 / 设备 / 应用 / 节点…', 'Filter domain / IP / port / client / app / node…'),
							'aria-label': lfSearchLbl,
							autocomplete: 'off',
							spellcheck: 'false',
							value: self.flowsQuery || '',
							input: function(ev) {
								self.flowsQuery = (ev.target && ev.target.value) || '';
								self.updateLiveFlowsHeader();
								self.updateLiveFlows();
							},
							keydown: function(ev) {
								if (ev && ev.key === 'Escape') {
									ev.stopPropagation();
									self.flowsQuery = '';
									self.flowsSearchOpen = false;
									if (ev.target) ev.target.value = '';
									self.updateLiveFlowsHeader();
									self.updateLiveFlows();
								}
							}
						}),
						E('span', { 'class': 'zora-conn-search-cnt mono tabular', id: 'zora-lf-search-cnt', hidden: 'hidden' }),
						lfSearchClear
					])
				])
			]);
			if (!lfSearchOpen) {
				lfSearchWrap.setAttribute('inert', '');
				try { lfSearchWrap.inert = true; } catch (e) {}
			}
			var lfShell = shell(meta.title || zi18n.t('card.live_flows.title'), [E('span', { 'class': 'z-status is-accent', id: 'zora-lf-mode' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', { 'class': 'z-status-lbl' }, en ? 'Split' : '分流')])], [
				E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-lf-filters' }, [
					{ k: 'all', l: en ? 'All' : '全部' }, { k: 'proxy', l: en ? 'Proxy' : '代理' }, { k: 'direct', l: en ? 'Direct' : '直连' }, { k: 'final', l: 'Final' }
				].map(function(o) {
					return E('button', { type: 'button', 'class': 'seg-btn' + (self.flowsMode === o.k ? ' is-active' : ''), 'data-lf-filter': o.k, click: function() { self.flowsMode = o.k; self.updateLiveFlowsHeader(); self.refreshLiveFlows(false, true); } }, o.l);
				})), protoSel, lfSearchBtn, freezeBtn
			], 'zora-lf-body');
			var lfBodyNode = lfShell.querySelector('#zora-lf-body');
			if (lfBodyNode && lfBodyNode.parentNode) lfBodyNode.parentNode.insertBefore(lfSearchWrap, lfBodyNode);
			return lfShell;
		}
		if (id === 'dns_radar') {
			var drFreezeBtn = mkFreeze('zora-dr-freeze', self.dnsFrozen, '_drFreezeSig', function() {
				var isEn = zi18n.isEn(); self.dnsFrozen = !self.dnsFrozen; self.updateDnsRadarHeader(); self.syncDnsLiveTimer();
				if (!self.dnsFrozen) self.refreshDnsRadar(false);
				toast(self.dnsFrozen ? (isEn ? 'Domains live updates paused' : '域名实时刷新已暂停') : (isEn ? 'Domains live updates resumed' : '域名实时刷新已恢复'));
			});
			/* space #5: DNSSEC / passive-learn health moves into a header status pill */
			var drHealthPill = E('span', { 'class': 'z-status is-muted', id: 'zora-dr-health-pill', role: 'status', tabindex: '0', 'aria-label': en ? 'DNS security and learning status' : 'DNS 防护与学习状态' }, [
				E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }),
				E('span', { id: 'zora-dr-health-lbl' }, 'DNSSEC')
			]);
			return shell(meta.title || zi18n.t('card.dns_radar.title'), [drHealthPill], [
				E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-dr-tabs' }, [
					{ k: 'samples', l: en ? 'DNS Samples' : '学习样本' }, { k: 'hits', l: en ? 'Blocked Hits' : '拦截排行' }
				].map(function(o) {
					return E('button', { type: 'button', 'class': 'seg-btn' + (self.dnsTab === o.k ? ' is-active' : ''), 'data-dr-tab': o.k, click: function() { self.dnsTab = o.k; self.updateDnsRadarHeader(); self.updateDnsRadar(); self.syncDnsLiveTimer(); if (!self.dnsFrozen) self.refreshDnsRadar(true); } }, o.l);
				})), drFreezeBtn
			], 'zora-dr-body');
		}
		if (id === 'groups_curfew') {
			var addLbl = en ? 'New Group' : '新建分组';
			var addBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-gc-add-btn', title: addLbl, 'aria-label': addLbl, click: function() { self.openGroupDrawer(null); } });
			addBtn.innerHTML = SVG_PLUS; addBtn._gcLang = zi18n.getLang();
			var gcSetLbl = L('防护与宵禁设置', 'Guard & Curfew Settings');
			var gcSetBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-gc-settings', title: gcSetLbl, 'aria-label': gcSetLbl, click: function() { self.ov.switchSurface('settings', false, 'guard'); } });
			gcSetBtn.innerHTML = SVG_GEAR; gcSetBtn._gcLang = zi18n.getLang();
			return shell(meta.title || zi18n.t('card.groups_curfew.title'), [], [addBtn, gcSetBtn], 'zora-gc-body');
		}
		if (id === 'aps') {
			var apsRefLbl = en ? 'Refresh APs' : '刷新 AP';
			var apsRefBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-aps-refresh', title: apsRefLbl, 'aria-label': apsRefLbl, click: function(ev) { self.refreshAps(ev.currentTarget); } });
			apsRefBtn.innerHTML = ACT_ICO_REFRESH;
			var apsSetLbl = en ? 'Module Settings' : '模块设置';
			var apsSetBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-aps-settings', title: apsSetLbl, 'aria-label': apsSetLbl, click: function() { var ent = self._extByWidget && self._extByWidget.aps; if (ent && ent.id) window.__zoraPendingModuleConfig = ent.id; self.ov.switchSurface('settings', false, 'modules'); } });
			apsSetBtn.innerHTML = SVG_GEAR;
			var apsModeSeg = E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-aps-modes' }, [
				{ k: 'list', l: en ? 'List' : '列表' },
				{ k: 'flow', l: en ? 'Flow' : '流向' }
			].map(function(o) {
				var cur = self._apsViewMode || 'list';
				return E('button', { type: 'button', 'class': 'seg-btn' + (cur === o.k ? ' is-active' : ''), 'data-aps-mode': o.k, click: function() { self._apsViewMode = o.k; self.updateAps(); } }, o.l);
			}));
			return shell(meta.title || zi18n.t('card.aps.title'), [
				E('span', { 'class': 'z-status is-muted mono', id: 'zora-aps-pill' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', { 'class': 'z-status-lbl' }, en ? 'L2' : 'L2')])
			], [apsModeSeg, apsRefBtn, apsSetBtn], 'zora-aps-body');
		}
		var extEnt = this._extByWidget && this._extByWidget[id];
		var extModId = (meta && meta.extModId) || (extEnt && extEnt.id) || '';
		if (extModId || (meta && meta.dynamic)) {
			var extRefLbl = en ? 'Refresh' : '刷新';
			var extRefBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-ext-' + id + '-refresh', title: extRefLbl, 'aria-label': extRefLbl, click: function(ev) { self.refreshExtWidget(id, ev.currentTarget); } });
			extRefBtn.innerHTML = ACT_ICO_REFRESH;
			var extSetLbl = en ? 'Module Settings' : '模块设置';
			var extSetBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-ext-' + id + '-settings', title: extSetLbl, 'aria-label': extSetLbl, click: function() { var ent = self._extByWidget && self._extByWidget[id]; var mid = (ent && ent.id) || extModId; if (mid) window.__zoraPendingModuleConfig = mid; self.ov.switchSurface('settings', false, 'modules'); } });
			extSetBtn.innerHTML = SVG_GEAR;
			var extShell = shell((meta && meta.title) || id, [
				E('span', { 'class': 'z-status is-muted', id: 'zora-ext-' + id + '-pill' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', { 'class': 'z-status-lbl' }, '—')])
			], [extRefBtn, extSetBtn], 'zora-ext-' + id + '-body');
			var extBody = extShell && extShell.querySelector ? extShell.querySelector('#zora-ext-' + id + '-body') : null;
			if (extBody && extBody.classList) extBody.classList.add('zora-mod-body');
			return extShell;
		}
		return null;
	},

	updateAll: function() {
		var ov = this.ov;
		['wan_pulse', 'autodirect', 'live_flows', 'dns_radar', 'groups_curfew', 'aps'].forEach(function(id) { if (ov.isWidgetVisible(id)) this.updateWidget(id); }, this);
		if (this._extByWidget) {
			Object.keys(this._extByWidget).forEach(function(wid) {
				if (wid && wid !== 'aps' && ov.isWidgetVisible(wid)) this.updateExtWidget(wid);
			}, this);
		}
	},

	updateWidget: function(id) {
		var map = { wan_pulse: 'updateWanPulse', autodirect: 'updateAutoDirect', live_flows: 'updateLiveFlows', dns_radar: 'updateDnsRadar', groups_curfew: 'updateGroupsCurfew', aps: 'updateAps' };
		if (map[id]) { this[map[id]](); return; }
		var meta = (typeof zrpc.getWidgetMeta === 'function') ? zrpc.getWidgetMeta(id) : null;
		if ((this._extByWidget && this._extByWidget[id]) || (meta && (meta.dynamic || meta.extModId))) {
			this.updateExtWidget(id);
		}
	},

	renderInactiveCard: function(widgetId, title, reason) {
		var en = zi18n.isEn();
		return '<div class="zora-inactive-card"><div class="zora-inactive-icon">' + SVG_INACTIVE + '</div><div class="zora-inactive-title">' + esc(title || (en ? 'Module Inactive' : '模块未激活')) + '</div><div class="zora-inactive-reason">' + esc(reason || (en ? 'Dependent service not running' : '依赖服务未运行')) + '</div><button type="button" class="btn-ghost" data-hide-widget="' + esc(widgetId) + '">' + (en ? 'Hide Card' : '隐藏此卡片') + '</button></div>';
	},

	bindHideButtons: function(box) {
		var self = this; if (!box) return;
		box.querySelectorAll('[data-hide-widget]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.ov.toggleWidgetVisibility(btn.getAttribute('data-hide-widget'), false); });
		});
	},

	/* ======================================================================
	   1. WAN LATENCY
	   ====================================================================== */
	refreshWanPulse: function(btn) {
		var self = this, startTs = Date.now();
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		safeCall(zrpc.callWanPulse()).then(function(res) {
			if (res && res.success !== false) { self.data.wan_pulse = res; self.updateWanPulse(); toast(zi18n.isEn() ? 'WAN latency refreshed' : 'WAN 延迟已刷新', 'ok'); }
		}).finally(function() { finishSpin(btn, startTs); });
	},

	buildSiteTileInner: function(site, en) {
		var st = (this._wpSites && this._wpSites[site.id]) || { state: 'idle' };
		var hist = (this._wpSiteHist && Array.isArray(this._wpSiteHist[site.id])) ? this._wpSiteHist[site.id] : [];
		var cls = wpSiteStateCls(st);
		var name = siteProbeLabel(site);
		var valTxt = st.state === 'ok' ? (Math.round(st.ms) + 'ms') : (st.state === 'err' ? (en ? 'Fail' : '超时') : '--');
		var slots = [];
		for (var i = 0; i < WP_SITE_SLOTS; i++) {
			if (i < hist.length) {
				var h = hist[i];
				var tCls = wpTickGradeCls(h.ok, h.ms);
				var tVal = (h.ok && h.ms != null) ? (Math.round(h.ms) + 'ms') : (en ? 'Timeout' : '超时');
				var tGrade = (!h.ok || h.ms == null || !isFinite(Number(h.ms))) ? (en ? 'Unreachable' : '不可达')
					: (tCls === 'is-ok' ? (en ? 'Good' : '良好') : (tCls === 'is-warn' ? (en ? 'Fair' : '一般') : (en ? 'High' : '偏高')));
				var tMain = name + ' · ' + fmtClockHMS(h.ts);
				var tSub = tVal + ' · ' + tGrade + (en ? ' · Click to re-probe' : ' · 点击单独重测');
				slots.push('<span class="zora-wp-tick ' + tCls + '" data-tip="' + esc(tMain) + '" data-tip-sub="' + esc(tSub) + '" data-tip-anchor=".zora-wp-site"></span>');
			} else if (i === 0 && !hist.length && (st.state === 'idle' || st.state === 'probing')) {
				slots.push('<span class="zora-wp-tick is-pending" aria-hidden="true"></span>');
			} else {
				slots.push('<span class="zora-wp-tick is-empty" aria-hidden="true"></span>');
			}
		}
		return '<span class="zora-wp-site-top">' +
			'<span class="zora-wp-site-left">' + zicons.appBadgeHTML(site.icon || site.name || site.id, '', 14, 'zora-wp-site-ico is-micro') +
				'<span class="zora-wp-site-name">' + esc(name) + '</span></span>' +
			'<span class="zora-wp-site-ms mono tabular ' + cls + '">' + esc(valTxt) + '</span>' +
		'</span>' +
		'<span class="zora-wp-ticks">' + slots.join('') + '</span>';
	},

	siteTileTip: function(site, en) {
		var st = (this._wpSites && this._wpSites[site.id]) || { state: 'idle' };
		var hist = (this._wpSiteHist && Array.isArray(this._wpSiteHist[site.id])) ? this._wpSiteHist[site.id] : [];
		var okVals = [], failCnt = 0;
		for (var i = 0; i < hist.length; i++) {
			if (hist[i] && hist[i].ok && hist[i].ms != null && isFinite(Number(hist[i].ms))) okVals.push(Number(hist[i].ms));
			else failCnt++;
		}
		var stats = computeSeriesStats(okVals);
		var grp = site.group === 'cn' ? (en ? 'Direct' : '国内直连') : (en ? 'Global' : '海外节点');
		var host = String(site.url || '').replace(/^https?:\/\//, '').split('/')[0];
		var rttTxt = st.state === 'ok'
			? (Math.round(st.ms) + 'ms' + (st.coldMs ? (en ? (' (cold ' + Math.round(st.coldMs) + 'ms)') : (' (冷 ' + Math.round(st.coldMs) + 'ms)')) : ''))
			: (st.state === 'err' ? (en ? 'Timeout' : '超时或不可达') : (en ? 'Probing…' : '探测中…'));
		var statTxt = stats
			? (' · ' + (en ? 'Min/Avg/Max ' : '低/均/峰 ') + Math.round(stats.min) + '/' + Math.round(stats.avg) + '/' + Math.round(stats.max) + 'ms')
			: '';
		var main = siteProbeLabel(site) + ' · ' + grp + ' · ' + rttTxt + statTxt;
		var cntTxt = hist.length
			? (hist.length + (en ? ' probes' : ' 次探测') + (failCnt ? (' · ' + failCnt + (en ? ' fail' : ' 超时')) : '') + ' · ')
			: '';
		return { main: main, sub: cntTxt + (host ? (host + ' · ') : '') + (en ? 'Click to re-probe' : '点击单独重测') };
	},

	buildSitesGridHtml: function(en) {
		var self = this, sites = getEnabledSiteProbes();
		if (!sites.length) {
			return '<div class="zora-wp-sites is-empty" id="zora-wp-sites"><div class="zora-muted-note">' + esc(zi18n.t('diag.probes_empty')) + '</div></div>';
		}
		return '<div class="zora-wp-sites" id="zora-wp-sites">' + sites.map(function(s) {
			var tip = self.siteTileTip(s, en);
			return '<button type="button" class="zora-wp-site" id="zora-wp-site-' + esc(s.id) + '" data-wp-site="' + esc(s.id) + '" data-wp-grp="' + (s.group === 'cn' ? 'direct' : 'proxy') + '" data-tip="' + esc(tip.main) + '" data-tip-sub="' + esc(tip.sub) + '" aria-label="' + esc(tip.main + ' · ' + tip.sub) + '">' + self.buildSiteTileInner(s, en) + '</button>';
		}).join('') + '</div>';
	},

	patchSiteTileDom: function(siteId) {
		var s = findSiteProbeById(siteId); if (!s) return;
		var en = zi18n.isEn(), tip = this.siteTileTip(s, en), aria = tip.main + ' · ' + tip.sub;
		var el = document.getElementById('zora-wp-site-' + siteId);
		if (el) { el.innerHTML = this.buildSiteTileInner(s, en); el.setAttribute('data-tip', tip.main); el.setAttribute('data-tip-sub', tip.sub); el.setAttribute('aria-label', aria); }
		var drawerEl = document.getElementById('zora-sp-site-' + siteId);
		if (drawerEl) { drawerEl.innerHTML = this.buildSiteTileInner(s, en); drawerEl.setAttribute('data-tip', tip.main); drawerEl.setAttribute('data-tip-sub', tip.sub); drawerEl.setAttribute('aria-label', aria); }
	},

	_rebuildWpSitesDom: function() {
		var self = this, en = zi18n.isEn();
		var sitesEl = (this.ov && this.ov.byId) ? this.ov.byId('zora-wp-sites') : document.getElementById('zora-wp-sites');
		if (sitesEl && sitesEl.parentNode) {
			var wrap = document.createElement('div');
			wrap.innerHTML = this.buildSitesGridHtml(en);
			var next = wrap.firstElementChild;
			if (next) sitesEl.parentNode.replaceChild(next, sitesEl);
			this._syncWpModeSiteDim();
		}
		var drawerOpen = !!(this.splitDrawerEl && this.splitDrawerEl.classList && this.splitDrawerEl.classList.contains('is-open'));
		if (drawerOpen) this.renderSplitDrawerBody();
		if (this._wpSitesChangedTimer) { clearTimeout(this._wpSitesChangedTimer); this._wpSitesChangedTimer = null; }
		if (sitesEl || drawerOpen) {
			this._wpSitesChangedTimer = setTimeout(function() {
				self._wpSitesChangedTimer = null;
				self.probeAllSites(true);
			}, 0);
		}
	},

	_recordWpSiteHist: function(siteId, ok, ms) {
		if (!this._wpSiteHist) this._wpSiteHist = {};
		var arr = this._wpSiteHist[siteId];
		if (!Array.isArray(arr)) { arr = []; this._wpSiteHist[siteId] = arr; }
		arr.push({ ts: Math.floor(Date.now() / 1000), ms: (ok && ms != null) ? Math.round(Number(ms)) : null, ok: !!ok });
		if (arr.length > WP_SITE_HIST_MAX) arr.splice(0, arr.length - WP_SITE_HIST_MAX);
	},

	syncWpSiteTimer: function() {
		var self = this;
		var clearT = function() { if (self._wpSiteTimer) { clearInterval(self._wpSiteTimer); self._wpSiteTimer = null; self._wpSiteIntervalMs = 0; } };
		var wantMs = getSiteProbeMs();
		if (!wantMs) { clearT(); return; }
		if (this._wpSiteTimer && this._wpSiteIntervalMs === wantMs) return;
		clearT();
		this._wpSiteIntervalMs = wantMs;
		this._wpSiteTimer = setInterval(function() {
			if (typeof document === 'undefined' || document.hidden) return;
			var ov = self.ov;
			if (!ov || ov.surface !== 'dashboard' || ov.livePaused) return;
			if (typeof ov.isWidgetVisible === 'function' && !ov.isWidgetVisible('wan_pulse')) return;
			if (!document.getElementById('zora-wp-sites')) return;
			if (self._wpProbeInFlight) return;
			self.probeAllSites(false, null, true);
		}, wantMs);
	},

	_ensureWpSiteTimer: function() {
		this.syncWpSiteTimer();
	},

	probeSingleSite: function(siteId, silent) {
		var s = findSiteProbeById(siteId); if (!s) return Promise.resolve();
		var self = this, prev = this._wpSites[siteId];
		var isWarm = !!(prev && prev.state === 'ok' && prev.at && (Date.now() - prev.at) < WP_WARM_WINDOW_MS);
		if (!silent) {
			this._wpSites[siteId] = { state: 'probing', ms: null, coldMs: prev && prev.coldMs || null, at: prev && prev.at || 0 };
			this.patchSiteTileDom(siteId);
		}
		var nowMs = function() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); };
		var mkUrl = function() {
			var sep = s.url.indexOf('?') >= 0 ? '&' : '?';
			return s.url + sep + '_=' + Date.now() + Math.random().toString(36).slice(2, 6);
		};
		var measureOnce = function() {
			var t0 = nowMs();
			return wpFetchTimeout(mkUrl(), { mode: 'no-cors' }, WP_PROBE_TIMEOUT_MS).then(function() {
				return Math.max(1, Math.round(nowMs() - t0));
			});
		};
		// When socket is cold, 1st request warms DNS+TCP+TLS and 2nd measures true HTTP/2 RTT (matching ip.skk.moe)
		var p = isWarm
			? measureOnce().then(function(ms) { return { ms: ms, coldMs: prev && prev.coldMs || null }; })
			: measureOnce().then(function(coldMs) {
				return measureOnce().then(function(warmMs) { return { ms: warmMs, coldMs: coldMs }; }, function() { return { ms: coldMs, coldMs: coldMs }; });
			});
		return p.then(function(res) {
			self._wpSites[siteId] = { state: 'ok', ms: res.ms, coldMs: res.coldMs, at: Date.now() };
			self._recordWpSiteHist(siteId, true, res.ms);
		}, function() {
			self._wpSites[siteId] = { state: 'err', ms: null, coldMs: null, at: Date.now() };
			self._recordWpSiteHist(siteId, false, null);
		}).then(function() { self.patchSiteTileDom(siteId); });
	},

	probeAllSites: function(force, btn, silent) {
		if (this._wpProbeInFlight && !force) return Promise.resolve();
		var self = this, en = zi18n.isEn(), sites = getEnabledSiteProbes();
		this._wpProbeAutoDone = true;
		this._ensureWpSiteTimer();
		if (!sites.length) {
			this._wpProbeInFlight = false;
			return Promise.resolve();
		}
		this._wpProbeInFlight = true;
		var pBtn = !silent ? (btn || null) : null;
		if (pBtn) {
			pBtn.disabled = true;
			if (pBtn.classList) pBtn.classList.add('is-spinning');
			var busyTip = en ? 'Probing…' : '测速中…';
			pBtn.title = busyTip; pBtn.setAttribute('aria-label', busyTip);
		}
		return Promise.all(sites.map(function(s) { return self.probeSingleSite(s.id, !!silent); })).finally(function() {
			self._wpProbeInFlight = false;
			if (pBtn) {
				pBtn.disabled = false;
				if (pBtn.classList) pBtn.classList.remove('is-spinning');
				var doneEn = zi18n.isEn(), n = sites.length, doneTip = doneEn ? ('Re-probe all ' + n + ' sites') : ('重新测速全部 ' + n + ' 个站点');
				pBtn.title = doneTip; pBtn.setAttribute('aria-label', doneTip);
			}
		});
	},

	_isWpLive: function() {
		return this._wpSpan === '15m' && !this._wpZoom;
	},

	_wpTimeSliceWindowSec: function() {
		if (this._isWpLive()) return 30;
		var sp = String(this._wpSpan || '15m');
		if (this._wpZoom || sp === 'custom') {
			var b = this._getWpViewBounds();
			var spanSec = Math.max(1, (b && b.end && b.start) ? (b.end - b.start) : 900);
			if (spanSec <= 1800) return 30;
			if (spanSec <= 7200) return 60;
			if (spanSec <= 172800) return 300;
			return 1800;
		}
		if (sp === '1h') return 60;
		if (sp === '24h') return 300;
		if (sp === '7d' || sp === '30d' || sp === '90d') return 1800;
		return 30;
	},

	_syncWpModeVisibility: function() {
		var m = this._wpMode || 'all';
		if (m === 'proxy') this._wpHidden = this._wpProxyActive ? { cn: true, dns: false, prx: false } : { cn: false, dns: false, prx: false };
		else if (m === 'direct') this._wpHidden = { cn: false, dns: false, prx: true };
		else this._wpHidden = { cn: false, dns: false, prx: false };
	},

	_syncWpModesUi: function() {
		var modesEl = (this.ov && this.ov.byId) ? this.ov.byId('zora-wp-modes') : document.getElementById('zora-wp-modes');
		if (!modesEl) return;
		var self = this, en = zi18n.isEn(), cur = this._wpMode || 'all';
		var labels = { all: en ? 'All' : '全部', proxy: en ? 'Proxy' : '代理', direct: en ? 'Direct' : '直连' };
		modesEl.querySelectorAll('[data-wp-mode]').forEach(function(btn) {
			var k = btn.getAttribute('data-wp-mode'), active = k === cur;
			btn.classList.toggle('is-active', active);
			btn.setAttribute('aria-selected', active ? 'true' : 'false');
			if (labels[k]) btn.textContent = labels[k];
			if (k === 'proxy') {
				var dis = !self._wpProxyActive;
				btn.disabled = dis;
				btn.title = dis ? (en ? 'Proxy engine unavailable' : '代理引擎未启用，无法仅看代理') : (en ? 'Proxy only' : '仅看代理');
			} else {
				btn.title = k === 'direct' ? (en ? 'Direct only' : '仅看直连') : (en ? 'All series' : '全部曲线');
			}
		});
	},

	_syncWpModeSiteDim: function() {
		var sitesEl = (this.ov && this.ov.byId) ? this.ov.byId('zora-wp-sites') : document.getElementById('zora-wp-sites');
		if (!sitesEl) return;
		var m = this._wpMode || 'all';
		sitesEl.classList.toggle('is-mode-proxy', m === 'proxy');
		sitesEl.classList.toggle('is-mode-direct', m === 'direct');
	},

	_setWpMode: function(mode) {
		var next = (mode === 'proxy' || mode === 'direct') ? mode : 'all';
		this._wpMode = next;
		this._syncWpModeVisibility();
		this._syncWpModesUi();
		this._syncWpModeSiteDim();
		this._wpHoverIdx = -1;
		this._setWpHeadHovering(false);
		this._wpLiveDirty = false;
		this.updateWanPulse();
	},

	_toggleWpSeries: function(key) {
		if (!this._wpHidden) this._wpHidden = { cn: false, dns: false, prx: false };
		this._wpHidden[key] = !this._wpHidden[key];
		var activeKeys = this._wpProxyActive ? ['prx', 'cn', 'dns'] : ['cn', 'dns'];
		var anyVisible = false;
		for (var i = 0; i < activeKeys.length; i++) {
			if (!this._wpHidden[activeKeys[i]]) { anyVisible = true; break; }
		}
		if (!anyVisible) {
			this._wpHidden = { cn: false, dns: false, prx: false };
		}
		this._wpHoverIdx = -1;
		this._setWpHeadHovering(false);
		this._wpLiveDirty = false;
		this.updateWanPulse();
	},

	_getWpViewBounds: function() {
		var now = Math.floor(Date.now() / 1000), sd = this._wpSeries, sc = this._wpScrubSeries;
		var start = 0, end = 0;
		if (this._wpZoom && this._wpZoom.end > this._wpZoom.start) {
			start = Math.floor(this._wpZoom.start); end = Math.ceil(this._wpZoom.end);
		} else if (!this._isWpLive() && sd && Number(sd.end_ts) > Number(sd.start_ts)) {
			start = Math.floor(Number(sd.start_ts)); end = Math.ceil(Number(sd.end_ts));
		} else if (this._wpViewEnd > this._wpViewStart) {
			start = Math.floor(this._wpViewStart); end = Math.ceil(this._wpViewEnd);
		} else if (this._isWpLive() && this._wpLastDoc && Array.isArray(this._wpLastDoc.samples) && this._wpLastDoc.samples.length >= 2) {
			var sm = this._wpLastDoc.samples;
			start = Math.floor(Number(sm[0].ts) || 0);
			end = Math.ceil(Number(sm[sm.length - 1].ts) || now);
			if (end - start < WP_MIN_ZOOM_SEC) start = end - WP_MIN_ZOOM_SEC;
		} else {
			end = now;
			start = now - (WP_SPAN_SEC[this._wpSpan] || 900);
		}
		var knownMin = 0;
		if (sc && Number(sc.min_ts) > 0) knownMin = Math.floor(Number(sc.min_ts));
		if (sd && Number(sd.min_ts) > 0 && (!knownMin || Number(sd.min_ts) < knownMin)) knownMin = Math.floor(Number(sd.min_ts));
		var minAllowed = knownMin > 0 ? Math.min(knownMin, start) : (now - WP_MAX_ZOOM_SEC);
		var maxAllowed = now;
		if (sd && Number(sd.max_ts) > maxAllowed) maxAllowed = Math.ceil(Number(sd.max_ts));
		if (sc && Number(sc.max_ts) > maxAllowed) maxAllowed = Math.ceil(Number(sc.max_ts));
		return { start: start, end: end, now: now, minAllowed: minAllowed, maxAllowed: maxAllowed };
	},

	_resetWpToLive: function() {
		if (this._wpWheelTimer) { clearTimeout(this._wpWheelTimer); this._wpWheelTimer = null; }
		this._wpReqSeq++;
		this._wpSpan = '15m';
		this._wpZoom = null;
		this._wpSeries = null;
		this._wpSeriesLoading = false;
		this._wpSeriesError = '';
		this._wpHoverIdx = -1;
		this._setWpHeadHovering(false);
		this._wpLiveDirty = false;
		this._closeWpCalPop();
		if (this._wpLastDoc) this.data.wan_pulse = this._wpLastDoc;
		this.updateWanPulse();
	},

	_setWpSpan: function(nextSpan) {
		if (nextSpan === '15m') { this._resetWpToLive(); return; }
		if (WP_SPANS.indexOf(nextSpan) < 0) return;
		this._closeWpCalPop();
		this._wpSpan = nextSpan;
		this._wpZoom = null;
		this._wpHoverIdx = -1;
		this._setWpHeadHovering(false);
		this._wpSeriesError = '';
		this._fetchWpSeries(nextSpan, 0, 0);
	},

	_applyWpZoomWindow: function(startTs, endTs, opts) {
		var b = this._getWpViewBounds(), maxAllowed = b.maxAllowed, minAllowed = b.minAllowed;
		var maxDur = Math.max(WP_MAX_ZOOM_SEC, maxAllowed - minAllowed);
		var s = Number(startTs) || 0, e = Number(endTs) || 0;
		if (e < s) { var tmp = s; s = e; e = tmp; }
		var dur = e - s, mid = (s + e) * 0.5;
		if (dur < WP_MIN_ZOOM_SEC) { dur = WP_MIN_ZOOM_SEC; s = mid - dur * 0.5; e = mid + dur * 0.5; }
		else if (dur > maxDur) { dur = maxDur; s = mid - dur * 0.5; e = mid + dur * 0.5; }
		if (e > maxAllowed) { e = maxAllowed; s = Math.max(minAllowed, e - dur); }
		if (s < minAllowed) { s = minAllowed; e = Math.min(maxAllowed, s + dur); }
		s = Math.floor(s); e = Math.ceil(e);
		if (e - s < WP_MIN_ZOOM_SEC) s = Math.max(minAllowed, e - WP_MIN_ZOOM_SEC);

		this._wpSpan = 'custom';
		this._wpZoom = { start: s, end: e };
		this._wpHoverIdx = -1;
		this._setWpHeadHovering(false);
		this._wpSeriesError = '';
		this._fetchWpSeries('custom', s, e, opts);
	},

	_zoomWpAround: function(anchorTs, factor, anchorRatio, opts) {
		var b = this._getWpViewBounds(), maxDur = Math.max(WP_MAX_ZOOM_SEC, b.maxAllowed - b.minAllowed);
		var curDur = Math.max(WP_MIN_ZOOM_SEC, b.end - b.start);
		var nextDur = Math.max(WP_MIN_ZOOM_SEC, Math.min(maxDur, Math.round(curDur * factor)));
		var ratio = (typeof anchorRatio === 'number' && isFinite(anchorRatio)) ? Math.max(0, Math.min(1, anchorRatio)) : 0.5;
		var nextStart = anchorTs - ratio * nextDur;
		this._applyWpZoomWindow(nextStart, nextStart + nextDur, opts);
	},

	_panWpByFraction: function(frac) {
		var b = this._getWpViewBounds(), curDur = Math.max(WP_MIN_ZOOM_SEC, b.end - b.start);
		var delta = Math.round(curDur * frac);
		if (!delta) return;
		var nextStart = b.start + delta, nextEnd = b.end + delta;
		if (nextEnd > b.maxAllowed) { nextEnd = b.maxAllowed; nextStart = nextEnd - curDur; }
		if (nextStart < b.minAllowed) { nextStart = b.minAllowed; nextEnd = Math.min(b.maxAllowed, nextStart + curDur); }
		this._applyWpZoomWindow(nextStart, nextEnd);
	},

	_fetchWpSeries: function(span, startTs, endTs, opts) {
		var self = this; opts = opts || {};
		if (this._wpWheelTimer) { clearTimeout(this._wpWheelTimer); this._wpWheelTimer = null; }
		var debounceMs = Number(opts.debounceMs) || 0;
		var runFetch = function() {
			if (self._isWpLive()) return;
			var seq = ++self._wpReqSeq;
			self._wpSeriesLoading = true;
			self._wpSeriesError = '';
			self.updateWanPulse();
			if (!zrpc || typeof zrpc.callWanPulseSeries !== 'function') {
				self._wpSeriesLoading = false;
				self._wpSeriesError = 'unavailable';
				self.updateWanPulse();
				return;
			}
			var sStr = startTs ? String(Math.floor(startTs)) : '';
			var eStr = endTs ? String(Math.floor(endTs)) : '';
			zrpc.callWanPulseSeries(span, sStr, eStr, '160').then(function(res) {
				if (seq !== self._wpReqSeq || self._isWpLive()) return;
				self._wpSeriesLoading = false;
				if (!res || res.ok === false || res.success === false) {
					self._wpSeriesError = (res && res.error) || 'unavailable';
					self.updateWanPulse();
					return;
				}
				self._wpSeries = res;
				self._wpSeriesError = '';
				self.updateWanPulse();
			}).catch(function(err) {
				if (seq !== self._wpReqSeq || self._isWpLive()) return;
				self._wpSeriesLoading = false;
				self._wpSeriesError = (err && err.message) ? err.message : 'fetch_failed';
				self.updateWanPulse();
			});
		};
		if (debounceMs > 0) {
			this._wpSeriesLoading = true;
			this.updateWanPulse();
			this._wpWheelTimer = setTimeout(function() { self._wpWheelTimer = null; runFetch(); }, debounceMs);
		} else {
			runFetch();
		}
	},

	_ensureWpScrubData: function() {
		var self = this, nowMs = Date.now();
		if (this._wpScrubLoading) return;
		if (this._wpScrubSeries && (nowMs - this._wpScrubTs) < WP_SCRUB_TTL_MS) return;
		if (this._wpScrubFailTs && (nowMs - this._wpScrubFailTs) < WP_SCRUB_FAIL_MS) return;
		if (!zrpc || typeof zrpc.callWanPulseSeries !== 'function') return;
		this._wpScrubLoading = true;
		zrpc.callWanPulseSeries('all', '', '', '160').then(function(res) {
			self._wpScrubLoading = false;
			if (!res || res.ok === false || res.success === false) { self._wpScrubFailTs = Date.now(); return; }
			self._wpScrubSeries = res;
			self._wpScrubTs = Date.now();
			self._wpScrubFailTs = 0;
			if (self._wpBrushing || self._wpHoverIdx >= 0) self._wpLiveDirty = true;
			else self.updateWanPulse();
		}).catch(function() {
			self._wpScrubLoading = false;
			self._wpScrubFailTs = Date.now();
		});
	},

	_getWpScrubModel: function() {
		var src = this._wpScrubSeries;
		if (!src || !(Number(src.max_ts) - Number(src.min_ts) > 900)) {
			var sd = this._wpSeries;
			if (sd && (Number(sd.max_ts) - Number(sd.min_ts) > 900)) src = sd;
			else return null;
		}
		var now = Math.floor(Date.now() / 1000);
		var minTs = Math.floor(Number(src.min_ts) || Number(src.start_ts) || 0);
		var maxTs = Math.max(now, Math.ceil(Number(src.max_ts) || Number(src.end_ts) || now));
		if (minTs <= 0 || (maxTs - minTs) <= 900) return null;
		var rawPts = Array.isArray(src.points) ? src.points : [], pts = [];
		var maxCn = 0, maxDns = 0, maxProxy = 0;
		for (var i = 0; i < rawPts.length; i++) {
			var p = rawPts[i]; if (!p || typeof p !== 'object') continue;
			var ts = Math.floor(Number(p.ts != null ? p.ts : p.t) || 0);
			if (ts <= 0) continue;
			var cn = wpNumOrNull(p.cn_ms != null ? p.cn_ms : (p.cn_avg != null ? p.cn_avg : p.cn));
			var dns = wpNumOrNull(p.dns_ms != null ? p.dns_ms : (p.dns_avg != null ? p.dns_avg : p.dns));
			var prx = wpNumOrNull(p.proxy_ms != null ? p.proxy_ms : (p.proxy_avg != null ? p.proxy_avg : p.proxy));
			var loss = wpNumOrNull(p.loss) || 0;
			if (cn != null && cn > maxCn) maxCn = cn;
			if (dns != null && dns > maxDns) maxDns = dns;
			if (prx != null && prx > maxProxy) maxProxy = prx;
			pts.push({ ts: ts, cn_ms: cn, dns_ms: dns, proxy_ms: prx, loss: loss });
		}
		var maxMs = Math.max(20, maxCn, maxDns, maxProxy);
		pts.sort(function(a, b) { return a.ts - b.ts; });
		return {
			minTs: minTs, maxTs: maxTs, domainSec: Math.max(WP_MIN_ZOOM_SEC, maxTs - minTs),
			resolution: String(src.resolution || '1h'), points: pts,
			maxCn: maxCn, maxDns: maxDns, maxProxy: maxProxy, maxMs: maxMs
		};
	},

	_getWpActiveDays: function() {
		var days = {};
		var ingest = function(src) {
			if (!src) return;
			var ad = src.available_days;
			if (Array.isArray(ad)) {
				for (var i = 0; i < ad.length; i++) { var k = String(ad[i] || '').slice(0, 10); if (k.length === 10) days[k] = true; }
			} else if (ad && typeof ad === 'object') {
				Object.keys(ad).forEach(function(k) { if (ad[k]) days[String(k).slice(0, 10)] = true; });
			}
		};
		ingest(this._wpScrubSeries);
		ingest(this._wpSeries);
		if (this._wpLastDoc) {
			if (Array.isArray(this._wpLastDoc.samples) && this._wpLastDoc.samples.length) days[fmtDateFull(Math.floor(Date.now() / 1000))] = true;
			if (Array.isArray(this._wpLastDoc.hourly)) {
				this._wpLastDoc.hourly.forEach(function(h) { var t = Number(h && (h.ts || h.t)) || 0; if (t > 0) days[fmtDateFull(t)] = true; });
			}
		}
		return days;
	},

	_closeWpCalPop: function() {
		if (typeof this._wpCalCleanup === 'function') {
			var fn = this._wpCalCleanup;
			this._wpCalCleanup = null;
			fn();
		}
		var pop = document.getElementById('zora-wp-cal-pop');
		if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
	},

	_openWpCalPopover: function(anchor) {
		var self = this, en = zi18n.isEn();
		var old = document.getElementById('zora-wp-cal-pop');
		if (old) { this._closeWpCalPop(); return; }
		if (!zui || typeof zui.mountRangeCalendar !== 'function') return;

		// Close other overlays before registering this popover's cleanup handle;
		// ZoraShell.closeOverlays() fires zora:overlays-close -> closeAllOverlays() -> _closeWpCalPop().
		if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();

		var overlays = document.getElementById('zora-overlays-root') || document.body;
		var pop = E('div', { id: 'zora-wp-cal-pop', 'class': 'glass-popover zora-range-popover glass-overlay-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': en ? 'Custom latency time range' : '自定义延迟查询区间' });
		var presetRow = E('div', { 'class': 'zora-lc-cal-presets' }, [
			E('button', {
				type: 'button',
				'class': 'btn-ghost is-xs' + (!self._wpZoom && self._wpSpan === '7d' ? ' is-active' : ''),
				'data-wp-span-preset': '7d',
				click: function() { closePop(); self._setWpSpan('7d'); }
			}, en ? 'Last 7d' : '近 7 天')
		]);
		var host = E('div', {});
		pop.appendChild(presetRow);
		pop.appendChild(host);

		var closed = false;
		var closePop = function() {
			if (closed) return;
			closed = true;
			if (self._wpCalCleanup === closePop) self._wpCalCleanup = null;
			if (typeof host._zoraCalDestroy === 'function') { try { host._zoraCalDestroy(); } catch (e) {} }
			pop.removeAttribute('id');
			document.removeEventListener('click', onOut, true);
			document.removeEventListener('keydown', onEsc, true);
			document.removeEventListener('scroll', onScroll, true);
			window.removeEventListener('resize', closePop);
			window.removeEventListener('zora:overlays-close', closePop);
			pop.classList.remove('is-open');
			setTimeout(function() { if (pop.parentNode) pop.parentNode.removeChild(pop); }, 180);
		};
		this._wpCalCleanup = closePop;
		var onOut = function(ev) {
			var t = ev.target;
			if (pop.contains(t) || (typeof ev.composedPath === 'function' && ev.composedPath().indexOf(pop) >= 0)) return;
			if (t && t.closest && t.closest('.zora-cselect-menu')) return;
			if ((anchor && anchor.contains(t)) || (t && t.closest && t.closest('#zora-wp-body [data-wp-cal]'))) return;
			closePop();
		};
		var onEsc = function(ev) { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closePop(); } };
		var onScroll = function(ev) {
			var t = ev && ev.target;
			if (t && (pop.contains(t) || (t.closest && t.closest('.zora-cselect-menu')))) return;
			closePop();
		};

		var b = this._getWpViewBounds();
		var initStart = (this._wpZoom && this._wpZoom.start) ? this._wpZoom.start : Math.max(b.minAllowed, b.now - 86400);
		var initEnd = (this._wpZoom && this._wpZoom.end) ? this._wpZoom.end : b.now;
		var dS = new Date(initStart * 1000), dE = new Date(initEnd * 1000);
		overlays.appendChild(pop);
		zui.mountRangeCalendar(host, {
			presets: [],
			startDate: fmtDateFull(initStart),
			endDate: fmtDateFull(initEnd),
			startHour: dS.getHours(),
			endHour: dE.getHours(),
			activeDays: this._getWpActiveDays(),
			showHours: true,
			applyLabel: en ? 'Apply' : '查看',
			onCancel: closePop,
			onApply: function(res) {
				var sTs = parseWpLocalDateHour(res.startDate, res.startHour, false);
				var eTs = parseWpLocalDateHour(res.endDate, res.endHour, true);
				if (!sTs || !eTs) { toast(en ? 'Select valid date and hour range' : '请选择有效的日期与时段', 'warn'); return; }
				if (eTs < sTs) { var x = sTs; sTs = eTs; eTs = x; }
				var nowSec = Math.floor(Date.now() / 1000);
				if (eTs > nowSec && nowSec > sTs + WP_MIN_ZOOM_SEC) eTs = nowSec;
				closePop();
				self._applyWpZoomWindow(sTs, eTs);
			}
		});
		if (anchor && window.innerWidth > 760) {
			var r = anchor.getBoundingClientRect(), pw = pop.offsetWidth || 340, ph = pop.offsetHeight || 340;
			var left = Math.min(window.innerWidth - pw - 12, Math.max(12, r.right - pw));
			var top = (r.bottom + ph + 12 <= window.innerHeight) ? (r.bottom + 8) : Math.max(12, r.top - ph - 8);
			pop.style.left = Math.round(left) + 'px'; pop.style.top = Math.round(top) + 'px';
			pop.style.setProperty('--zora-pop-origin', (top < r.top ? 'bottom' : 'top') + ' right');
		}
		void pop.offsetWidth; pop.classList.add('is-open');
		document.addEventListener('click', onOut, true);
		document.addEventListener('keydown', onEsc, true);
		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		window.addEventListener('resize', closePop, { passive: true });
		window.addEventListener('zora:overlays-close', closePop);
	},

	_startWpStageBrush: function(stage, ev) {
		var self = this, rect = stage.getBoundingClientRect();
		if (!rect || rect.width <= 0) return;
		var coarsePointer = isCoarseTouchEvent(ev);
		var plotPx = Math.max(1, rect.width * (WP_PLOT_W / WP_SVG_W));
		var startX = Math.max(0, Math.min(plotPx, ev.clientX - rect.left)), curX = startX;
		var bounds = this._getWpViewBounds(), winSec = Math.max(1, bounds.end - bounds.start);
		if (this._wpBrushCleanup) { this._wpBrushCleanup(); this._wpBrushCleanup = null; }

		var cleanup = function() {
			self._wpBrushing = false;
			var brushEl = self.ov.byId('zora-wp-brush');
			if (brushEl) brushEl.hidden = true;
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onAbort);
			window.removeEventListener('keydown', onKey);
			self._wpBrushCleanup = null;
		};
		var onMove = function(e) {
			curX = Math.max(0, Math.min(plotPx, e.clientX - rect.left));
			if (Math.abs(curX - startX) < 6) return;
			if (!self._wpBrushing) {
				self._wpBrushing = true;
				self._wpHoverIdx = -1;
				self._applyWpHover(-1);
			}
			var x0 = Math.min(startX, curX), x1 = Math.max(startX, curX);
			var brushEl = self.ov.byId('zora-wp-brush');
			if (brushEl) {
				brushEl.hidden = false;
				brushEl.style.left = x0.toFixed(1) + 'px';
				brushEl.style.width = Math.max(2, x1 - x0).toFixed(1) + 'px';
			}
			var t0 = Math.floor(bounds.start + (x0 / plotPx) * winSec);
			var t1 = Math.ceil(bounds.start + (x1 / plotPx) * winSec);
			var readoutEl = self.ov.byId('zora-wp-readout');
			if (readoutEl) {
				var en = zi18n.isEn();
				var previewTxt = wpSameLocalDay(t0, t1) ? (fmtClockHMS(t0) + ' — ' + fmtClockHMS(t1)) : fmtWpWindowRange(t0, t1, self._wpResolution);
				readoutEl.innerHTML = '<div class="zora-wp-legend"><span class="z-tag is-mono">' + esc(previewTxt) + '</span><span class="zora-muted-note">' + esc(en ? 'Release to zoom' : '松开缩放此区间') + '</span></div>';
			}
		};
		var onUp = function(e) {
			curX = Math.max(0, Math.min(plotPx, e.clientX - rect.left));
			var wasBrushing = self._wpBrushing;
			cleanup();
			if (wasBrushing && Math.abs(curX - startX) >= 12) {
				var t0 = bounds.start + (Math.min(startX, curX) / plotPx) * winSec;
				var t1 = bounds.start + (Math.max(startX, curX) / plotPx) * winSec;
				self._applyWpZoomWindow(t0, t1);
			} else {
				var readoutEl = self.ov.byId('zora-wp-readout');
				if (readoutEl) readoutEl.innerHTML = self._wpLegendHtml || '';
				self._wpHoverIdx = -1;
				self._handleWpPointer(stage, e);
				var touchLike = coarsePointer || isCoarseTouchEvent(e);
				if (!wasBrushing && !touchLike && self._wpChartPts && self._wpHoverIdx != null && self._wpHoverIdx >= 0) {
					var clickPt = self._wpChartPts[self._wpHoverIdx];
					if (clickPt && clickPt.ts != null) window.dispatchEvent(new CustomEvent('zora:time-slice', { detail: { ts: Number(clickPt.ts), source: 'latency', windowSec: self._wpTimeSliceWindowSec() } }));
				}
				if (self._wpLiveDirty && self._wpHoverIdx < 0) { self._wpLiveDirty = false; self.updateWanPulse(); }
			}
		};
		var onAbort = function() {
			cleanup();
			var readoutEl = self.ov.byId('zora-wp-readout');
			if (readoutEl) readoutEl.innerHTML = self._wpLegendHtml || '';
			if (self._wpLiveDirty) { self._wpLiveDirty = false; self.updateWanPulse(); }
		};
		var onKey = function(e) { if (e.key === 'Escape') onAbort(); };
		this._wpBrushCleanup = cleanup;
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onAbort);
		window.addEventListener('keydown', onKey);
	},

	_wpScrubStatsForRange: function(model, t0, t1) {
		if (!model || !model.points || !model.points.length) return null;
		var sum = 0, cnt = 0;
		for (var i = 0; i < model.points.length; i++) {
			var p = model.points[i];
			if (p.ts >= t0 && p.ts <= t1 && p.cn_ms != null) { sum += p.cn_ms; cnt++; }
		}
		return cnt > 0 ? (sum / cnt) : null;
	},

	_wpScrubNearestPt: function(model, ts) {
		if (!model || !model.points || !model.points.length) return null;
		var best = null, bestD = Infinity;
		for (var i = 0; i < model.points.length; i++) {
			var d = Math.abs(model.points[i].ts - ts);
			if (d < bestD) { bestD = d; best = model.points[i]; }
		}
		return best;
	},

	_showWpScrubPreview: function(model, leftPct, widthPct, text, brushing) {
		var hoverEl = this.ov.byId('zora-wp-scrub-hover'), tipEl = this.ov.byId('zora-wp-scrub-tip');
		if (hoverEl) {
			hoverEl.style.left = leftPct.toFixed(2) + '%';
			hoverEl.style.width = brushing ? (Math.max(1.2, widthPct).toFixed(2) + '%') : '';
			hoverEl.classList.toggle('is-brushing', !!brushing);
			hoverEl.classList.add('is-visible');
		}
		if (tipEl) {
			tipEl.textContent = text;
			tipEl.style.left = Math.max(14, Math.min(86, leftPct + (brushing ? (widthPct * 0.5) : 0))).toFixed(1) + '%';
			tipEl.classList.add('is-visible');
		}
	},

	_hideWpScrubPreview: function() {
		var hoverEl = this.ov.byId('zora-wp-scrub-hover'), tipEl = this.ov.byId('zora-wp-scrub-tip');
		if (hoverEl) { hoverEl.classList.remove('is-visible'); hoverEl.classList.remove('is-brushing'); hoverEl.style.width = ''; }
		if (tipEl) tipEl.classList.remove('is-visible');
	},

	_handleWpScrubHover: function(scrubEl, ev) {
		var model = this._getWpScrubModel(); if (!model) return;
		var rect = scrubEl.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
		var ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
		var ts = Math.round(model.minTs + ratio * model.domainSec);
		var near = this._wpScrubNearestPt(model, ts);
		var lbl = fmtWpHoverTime(ts, model.resolution, false) + (near && near.cn_ms != null ? (' · ' + fmtMsNum(near.cn_ms) + 'ms') : '');
		this._showWpScrubPreview(model, ratio * 100, 0, lbl, false);
	},

	_startWpScrubDrag: function(scrubEl, ev) {
		var self = this, model = this._getWpScrubModel(); if (!model) return;
		var rect = scrubEl.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
		ev.preventDefault();
		var startX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left)), curX = startX;
		var isDrag = false;
		if (this._wpScrubCleanup) { this._wpScrubCleanup(); this._wpScrubCleanup = null; }

		var calcBrush = function(ax, bx) {
			var t0 = Math.floor(model.minTs + (Math.min(ax, bx) / rect.width) * model.domainSec);
			var t1 = Math.ceil(model.minTs + (Math.max(ax, bx) / rect.width) * model.domainSec);
			if (t1 - t0 < WP_MIN_ZOOM_SEC) {
				var mid = Math.round((t0 + t1) * 0.5);
				t0 = Math.max(model.minTs, mid - Math.floor(WP_MIN_ZOOM_SEC * 0.5));
				t1 = Math.min(model.maxTs, t0 + WP_MIN_ZOOM_SEC);
				if (t1 - t0 < WP_MIN_ZOOM_SEC) t0 = Math.max(model.minTs, t1 - WP_MIN_ZOOM_SEC);
			}
			return { start: t0, end: t1 };
		};
		var calcClickSlice = function(ratio) {
			var b = self._getWpViewBounds(), sliceDur;
			if (!self._isWpLive()) {
				var curDur = Math.max(WP_MIN_ZOOM_SEC, b.end - b.start);
				sliceDur = (curDur >= model.domainSec * 0.92) ? Math.min(21600, Math.max(WP_MIN_ZOOM_SEC, Math.round(model.domainSec * 0.2))) : curDur;
			} else {
				sliceDur = (model.domainSec <= 86400) ? Math.max(WP_MIN_ZOOM_SEC, Math.min(3600, Math.round(model.domainSec * 0.25))) : Math.min(21600, Math.round(model.domainSec * 0.2));
			}
			sliceDur = Math.max(WP_MIN_ZOOM_SEC, Math.min(model.domainSec, sliceDur));
			var s = Math.round(model.minTs + ratio * model.domainSec - sliceDur * 0.5), e = s + sliceDur;
			if (s < model.minTs) { s = model.minTs; e = Math.min(model.maxTs, s + sliceDur); }
			if (e > model.maxTs) { e = model.maxTs; s = Math.max(model.minTs, e - sliceDur); }
			return { start: s, end: e };
		};
		var cleanup = function() {
			self._wpBrushing = false;
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onAbort);
			window.removeEventListener('keydown', onKey);
			self._wpScrubCleanup = null;
		};
		var onMove = function(e) {
			curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
			if (Math.abs(curX - startX) < 6) return;
			isDrag = true; self._wpBrushing = true;
			var br = calcBrush(startX, curX);
			var lPct = Math.max(0, Math.min(100, ((br.start - model.minTs) / model.domainSec) * 100));
			var wPct = Math.max(1.2, Math.min(100 - lPct, ((br.end - br.start) / model.domainSec) * 100));
			var avg = self._wpScrubStatsForRange(model, br.start, br.end);
			var txt = fmtWpWindowRange(br.start, br.end, model.resolution) + (avg != null ? (' · ' + fmtMsNum(avg) + 'ms') : '');
			self._showWpScrubPreview(model, lPct, wPct, txt, true);
		};
		var onUp = function(e) {
			curX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
			var wasDrag = isDrag || (Math.abs(curX - startX) >= 6);
			cleanup(); self._hideWpScrubPreview();
			var target = wasDrag ? calcBrush(startX, curX) : calcClickSlice(Math.max(0, Math.min(1, curX / rect.width)));
			self._applyWpZoomWindow(target.start, target.end);
		};
		var onAbort = function() {
			cleanup(); self._hideWpScrubPreview();
			if (self._wpLiveDirty) { self._wpLiveDirty = false; self.updateWanPulse(); }
		};
		var onKey = function(e) { if (e.key === 'Escape') onAbort(); };
		this._wpScrubCleanup = cleanup;
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onAbort);
		window.addEventListener('keydown', onKey);
	},

	updateWanPulse: function(doc) {
		var ov = this.ov, box = ov.byId('zora-wp-body'); if (!box) return;
		if (box.classList) box.classList.toggle('is-wp-history', !this._isWpLive());
		if (doc && typeof doc === 'object') this.data.wan_pulse = doc;
		var lang = zi18n.getLang(), en = (lang === 'en'), d = this.data.wan_pulse;
		var splitBtn = ov.byId('zora-wp-split-btn');
		if (splitBtn && splitBtn._wpLang !== lang) {
			splitBtn._wpLang = lang;
			var splitTip = en ? 'Split-Routing IP Check' : '出口分流自检（国内 / 海外 / ASN）';
			splitBtn.title = splitTip; splitBtn.setAttribute('aria-label', splitTip);
		}
		this._syncWpModesUi();
		syncFreezeBtn(ov.byId('zora-wp-pause-btn'), this._wpPaused, '_wpPauseSig');
		if (!d) { safeHtmlPatch(box, '_wpSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }

		this._wpLastDoc = d;
		if (this._wpPaused && !this._wpForceRender) {
			this._wpLiveDirty = true;
			return;
		}
		this._wpForceRender = false;
		var gradeEl = ov.byId('zora-wp-grade'), latest = d.latest || {}, samples = Array.isArray(d.samples) ? d.samples : [];
		if (!latest.ts && samples.length) latest = samples[samples.length - 1] || {};

		this._ensureWpScrubData();

		// Never patch chart DOM mid-brush or active hover so pointer interaction stays rock-steady
		if (this._wpBrushing || this._wpHoverIdx >= 0) {
			this._wpLiveDirty = true;
			return;
		}
		this._wpLiveDirty = false;

		var isLive = this._isWpLive(), sd = isLive ? null : this._wpSeries, zw = this._wpZoom;
		var scrubModel = this._getWpScrubModel();
		var pAct = (!isLive && sd && sd.proxy_active != null) ? !!sd.proxy_active : !!d.proxy_active;
		this._wpProxyActive = pAct;
		if (this._wpMode === 'proxy' || this._wpMode === 'direct') this._syncWpModeVisibility();
		if (!this._wpHidden) this._wpHidden = { cn: false, dns: false, prx: false };
		var h = this._wpHidden;
		if (h.cn && h.dns && (!pAct || h.prx)) { h.cn = false; h.dns = false; h.prx = false; }
		var hiddenSig = (h.cn ? 1 : 0) + (h.dns ? 2 : 0) + (h.prx ? 4 : 0);
		var seriesSig = sd
			? [(sd.resolution || ''), (sd.start_ts || 0), (sd.end_ts || 0), Array.isArray(sd.points) ? sd.points.length : 0, (sd.summary && sd.summary.count) || 0, (sd.summary && sd.summary.cn_avg != null) ? sd.summary.cn_avg : ''].join(':')
			: '';
		var scrubSig = scrubModel ? (scrubModel.minTs + ':' + scrubModel.maxTs + ':' + scrubModel.points.length + ':' + Math.round(scrubModel.maxMs || 0)) : '0';
		var sitesSig = getEnabledSiteProbes().map(function(s) { return s.id + ':' + s.group + ':' + (s.name || '') + ':' + s.url; }).join(',');
		var wanSig = [
			lang, this._wpSpan, zw ? (zw.start + '-' + zw.end) : '', this._wpSeriesLoading ? 1 : 0, this._wpSeriesError || '', seriesSig, scrubSig, hiddenSig, sitesSig,
			d.wan_up ? 1 : 0, d.proxy_active ? 1 : 0, d.proxy_label || '', d.qosmate ? 1 : 0,
			d.wan_target || '', d.wan_target_label || '', d.dns_target || '', d.proxy_target || '',
			isLive ? [
				latest.ts || 0, latest.cn_ms != null ? latest.cn_ms : '', latest.cn_loss || 0,
				latest.dns_ms != null ? latest.dns_ms : '', latest.proxy_ms != null ? latest.proxy_ms : '', latest.q11_drops || 0,
				d.loss_pct != null ? d.loss_pct : '', d.jitter_ms != null ? d.jitter_ms : '',
				samples.length, samples.length ? (samples[0].ts || 0) : 0, samples.length ? (samples[samples.length - 1].ts || 0) : 0
			].join(':') : 'hist'
		].join('|');

		var self = this;
		safeHtmlPatch(box, '_wpSig', wanSig, function() {
			var wanTarget = String(d.wan_target || '').trim() || '223.5.5.5', wanTargetLabel = String(d.wan_target_label || '').trim() || wanTarget;
			var wanTargetFull = (wanTargetLabel !== wanTarget) ? (wanTargetLabel + ' (' + wanTarget + ')') : wanTarget;
			var dnsTarget = String(d.dns_target || '').trim() || '127.0.0.1:53', proxyTarget = String(d.proxy_target || '').trim();
			var proxyActive = (!isLive && sd && sd.proxy_active != null) ? !!sd.proxy_active : !!d.proxy_active;
			var liveCnAvg = null;
			var readoutParts = [];
			var wpHidden = self._wpHidden || { cn: false, dns: false, prx: false };
			var toggleTip = en ? 'Click to toggle series' : '点击隐藏/显示该曲线';
			var mkDotMetric = function(seriesKey, col, lbl, val, tip) {
				var muted = !!wpHidden[seriesKey];
				return '<button type="button" class="zora-wp-leg-btn' + (muted ? ' is-muted' : '') + '" data-wp-toggle="' + esc(seriesKey) + '" aria-pressed="' + (muted ? 'false' : 'true') + '" data-tip="' + esc(tip || toggleTip) + '"' + (tip ? (' data-tip-sub="' + esc(toggleTip) + '"') : '') + '><span class="cbd-dot" style="background:' + col + '"></span><span>' + esc(lbl) + '</span><strong>' + esc(val) + '</strong></button>';
			};
			var mkStatMetric = function(lbl, val, tip, extraCls) {
				return '<span class="zora-wp-stat' + (extraCls ? (' ' + extraCls) : '') + '" data-tip="' + esc(tip) + '"><span>' + esc(lbl) + '</span><strong>' + esc(val) + '</strong></span>';
			};

			if (isLive) {
				var cnValStr = (latest.cn_ms != null) ? (fmtMsNum(latest.cn_ms) + 'ms') : (latest.cn_loss === 1 ? (en ? 'Timeout' : '超时') : '--');
				var dnsValStr = (latest.dns_ms != null) ? (fmtMsNum(latest.dns_ms) + 'ms') : '--';
				var prxValStr = (latest.proxy_ms != null) ? (fmtMsNum(latest.proxy_ms) + 'ms') : '--';
				var lossNum = (d.loss_pct != null && isFinite(Number(d.loss_pct))) ? Number(d.loss_pct) : 0;
				var lossValStr = fmtMsNum(lossNum) + '%';

				var cnVals = [], dnsVals = [], proxyVals = [], peakJitter = null, prevCn = null, firstQ11 = null, lastQ11 = null;
				samples.forEach(function(s) {
					if (s.cn_loss !== 1 && s.cn_ms != null) {
						var cur = Number(s.cn_ms);
						if (isFinite(cur)) { cnVals.push(cur); if (prevCn != null) { var diff = Math.abs(cur - prevCn); if (peakJitter == null || diff > peakJitter) peakJitter = diff; } prevCn = cur; }
					} else prevCn = null;
					if (s.dns_ms != null && isFinite(Number(s.dns_ms))) dnsVals.push(Number(s.dns_ms));
					if (proxyActive && s.proxy_ms != null && isFinite(Number(s.proxy_ms))) proxyVals.push(Number(s.proxy_ms));
					if (s.q11_drops != null && isFinite(Number(s.q11_drops))) { if (firstQ11 == null) firstQ11 = Number(s.q11_drops); lastQ11 = Number(s.q11_drops); }
				});

				var cnStats = computeSeriesStats(cnVals), dnsStats = computeSeriesStats(dnsVals), proxyStats = proxyActive ? computeSeriesStats(proxyVals) : null;
				if (cnStats) liveCnAvg = cnStats.avg;
				var deltaDrops = (firstQ11 != null && lastQ11 != null) ? Math.max(0, lastQ11 - firstQ11) : 0;
				var peakJitterStr = peakJitter != null ? (fmtMsNum(peakJitter) + 'ms') : '--';
				var jitterNum = (d.jitter_ms != null && isFinite(Number(d.jitter_ms))) ? Number(d.jitter_ms) : null;
				var jitValStr = jitterNum != null ? (fmtMsNum(jitterNum) + 'ms') : '--';

				var cnTip = wanTargetFull + (cnStats ? (' · ' + (en ? 'Min/Avg/P95/Max ' : '低/均/P95/峰 ') + fmtMsNum(cnStats.min) + '/' + fmtMsNum(cnStats.avg) + '/' + fmtMsNum(cnStats.p95) + '/' + fmtMsNum(cnStats.max) + 'ms') : '');
				var dnsTip = dnsTarget + (dnsStats ? (' · ' + (en ? 'Min/Avg/Max ' : '低/均/峰 ') + fmtMsNum(dnsStats.min) + '/' + fmtMsNum(dnsStats.avg) + '/' + fmtMsNum(dnsStats.max) + 'ms') : '');
				var prxTip = (proxyTarget || d.proxy_label || (en ? 'Proxy' : '代理')) + (proxyStats ? (' · ' + (en ? 'Min/Avg/Max ' : '低/均/峰 ') + fmtMsNum(proxyStats.min) + '/' + fmtMsNum(proxyStats.avg) + '/' + fmtMsNum(proxyStats.max) + 'ms') : '');
				var jitTip = (en ? 'Jitter ' : '抖动 ') + jitValStr + ' · ' + (en ? 'Peak ' : '峰抖 ') + peakJitterStr + (cnStats ? (' · P95 ' + fmtMsNum(cnStats.p95) + 'ms') : '');
				var lossTip = (en ? 'Packet Loss ' : '丢包率 ') + lossValStr + (d.qosmate ? (' · QoS 1:11 ' + Number(latest.q11_drops || 0) + (en ? ' drops' : ' 次丢包')) : '');

				if (proxyActive) readoutParts.push(mkDotMetric('prx', 'var(--proxy-down)', en ? 'Proxy' : '代理', prxValStr, prxTip));
				readoutParts.push(mkDotMetric('cn', 'var(--direct-down)', en ? 'WAN' : '宽带', cnValStr, cnTip));
				readoutParts.push(mkDotMetric('dns', 'var(--warn)', 'DNS', dnsValStr, dnsTip));
				readoutParts.push('<span class="zora-wp-sep" aria-hidden="true">·</span>');
				readoutParts.push(mkStatMetric(en ? 'Jit' : '抖动', jitValStr, jitTip));
				readoutParts.push(mkStatMetric(en ? 'Loss' : '丢包', lossValStr, lossTip, lossNum > 0 ? 'is-loss' : ''));

				var gradeKey = 'wp.grade_stable', gradeCls = 'is-ok';
				if (!d.wan_up || lossNum >= 5 || (cnStats && cnStats.p95 >= 180) || (jitterNum != null && jitterNum >= 25)) { gradeKey = 'wp.grade_degraded'; gradeCls = 'is-danger'; }
				else if (lossNum > 0 || (jitterNum != null && jitterNum >= 8) || (peakJitter != null && peakJitter >= 20) || deltaDrops > 0) { gradeKey = 'wp.grade_jitter'; gradeCls = 'is-warn'; }
				if (gradeEl) {
					gradeEl.hidden = false;
					if (gradeEl.style && gradeEl.style.color) gradeEl.style.color = '';
					setStatusBadge(gradeEl, gradeCls, zi18n.t(gradeKey));
				}
			} else {
				if (gradeEl) gradeEl.hidden = true;
				var sum = (sd && sd.summary && typeof sd.summary === 'object') ? sd.summary : {};
				var sPts = (sd && Array.isArray(sd.points)) ? sd.points : [];
				var hCn = [], hDns = [], hPrx = [], hLoss = 0, hDrops = 0;
				for (var hi = 0; hi < sPts.length; hi++) {
					var hp = sPts[hi] || {};
					var hc = wpNumOrNull(hp.cn_ms), hd = wpNumOrNull(hp.dns_ms), hx = wpNumOrNull(hp.proxy_ms);
					if (hc != null) hCn.push(hc);
					if (hd != null) hDns.push(hd);
					if (proxyActive && hx != null) hPrx.push(hx);
					hLoss += (wpNumOrNull(hp.loss) || 0);
					hDrops += (wpNumOrNull(hp.drops) || 0);
				}
				var hCnSt = computeSeriesStats(hCn), hDnsSt = computeSeriesStats(hDns), hPrxSt = proxyActive ? computeSeriesStats(hPrx) : null;
				var sCnAvg = wpNumOrNull(sum.cn_avg); if (sCnAvg == null && hCnSt) sCnAvg = hCnSt.avg;
				var sCnP95 = wpNumOrNull(sum.cn_p95); if (sCnP95 == null && hCnSt) sCnP95 = hCnSt.p95;
				var sCnMax = wpNumOrNull(sum.cn_max); if (sCnMax == null && hCnSt) sCnMax = hCnSt.max;
				var sCnMin = wpNumOrNull(sum.cn_min); if (sCnMin == null && hCnSt) sCnMin = hCnSt.min;
				var sDnsAvg = wpNumOrNull(sum.dns_avg); if (sDnsAvg == null && hDnsSt) sDnsAvg = hDnsSt.avg;
				var sPrxAvg = wpNumOrNull(sum.proxy_avg); if (sPrxAvg == null && hPrxSt) sPrxAvg = hPrxSt.avg;
				var sCount = Math.max(0, Number(sum.count != null ? sum.count : sPts.length) || 0);
				var sLossCnt = Math.max(0, Number(sum.loss_cnt != null ? sum.loss_cnt : hLoss) || 0);
				var sLossPct = wpNumOrNull(sum.loss_pct);
				if (sLossPct == null) sLossPct = sCount > 0 ? Math.min(100, (sLossCnt / sCount) * 100) : 0;
				var sDrops = Math.max(0, Number(sum.drops != null ? sum.drops : hDrops) || 0);
				liveCnAvg = sCnAvg;

				var hCnAvgStr = (sCnAvg != null) ? (fmtMsNum(sCnAvg) + 'ms') : '--';
				var hCnP95Str = (sCnP95 != null) ? (fmtMsNum(sCnP95) + 'ms') : '--';
				var hCnMaxStr = (sCnMax != null) ? (fmtMsNum(sCnMax) + 'ms') : '--';
				var hDnsAvgStr = (sDnsAvg != null) ? (fmtMsNum(sDnsAvg) + 'ms') : '--';
				var hPrxAvgStr = (sPrxAvg != null) ? (fmtMsNum(sPrxAvg) + 'ms') : '--';
				var hLossStr = fmtMsNum(sLossPct) + '%';

				var hCnTip = wanTargetFull + (sCnAvg != null ? (' · ' + (en ? 'Min/Avg/P95/Max ' : '低/均/P95/峰 ') + fmtMsNum(sCnMin) + '/' + fmtMsNum(sCnAvg) + '/' + fmtMsNum(sCnP95) + '/' + fmtMsNum(sCnMax) + 'ms') : '');
				var hDnsTip = dnsTarget + (hDnsSt ? (' · ' + (en ? 'Min/Avg/Max ' : '低/均/峰 ') + fmtMsNum(hDnsSt.min) + '/' + fmtMsNum(sDnsAvg != null ? sDnsAvg : hDnsSt.avg) + '/' + fmtMsNum(hDnsSt.max) + 'ms') : '');
				var hPrxTip = (proxyTarget || d.proxy_label || (en ? 'Proxy' : '代理')) + (hPrxSt ? (' · ' + (en ? 'Min/Avg/Max ' : '低/均/峰 ') + fmtMsNum(hPrxSt.min) + '/' + fmtMsNum(sPrxAvg != null ? sPrxAvg : hPrxSt.avg) + '/' + fmtMsNum(hPrxSt.max) + 'ms') : '');
				var hLossTip = d.qosmate
					? (en ? (sLossCnt + ' loss · ' + sDrops + ' QoS drops · ' + sCount + ' pts') : (sLossCnt + ' 次丢包 · ' + sDrops + ' 队列丢 · ' + sCount + ' 样本'))
					: (en ? (sLossCnt + ' loss · ' + sCount + ' pts') : (sLossCnt + ' 次丢包 · ' + sCount + ' 样本'));

				if (proxyActive) readoutParts.push(mkDotMetric('prx', 'var(--proxy-down)', en ? 'Proxy' : '代理', hPrxAvgStr, hPrxTip));
				readoutParts.push(mkDotMetric('cn', 'var(--direct-down)', en ? 'Avg' : '均值', hCnAvgStr, hCnTip));
				readoutParts.push(mkStatMetric('P95', hCnP95Str, hCnTip));
				readoutParts.push(mkStatMetric(en ? 'Max' : '峰', hCnMaxStr, hCnTip));
				readoutParts.push(mkDotMetric('dns', 'var(--warn)', 'DNS', hDnsAvgStr, hDnsTip));
				readoutParts.push(mkStatMetric(en ? 'Loss' : '丢包', hLossStr, hLossTip, (sLossPct > 0 || sLossCnt > 0) ? 'is-loss' : ''));
			}

			var readoutHtml = '<div class="zora-wp-legend">' + readoutParts.join('') + '</div>';
			return self.buildSitesGridHtml(en) + self.buildWanSparklineHtml(samples, { proxyActive: proxyActive, cnAvg: liveCnAvg, series: sd, scrubModel: scrubModel, readoutHtml: readoutHtml });
		});
		this._syncWpModesUi();
		this._syncWpModeSiteDim();
		if (getSiteProbeMs() > 0) {
			if (!this._wpProbeAutoDone && !this._wpProbeInFlight) this.probeAllSites(false);
			else this.syncWpSiteTimer();
		} else {
			this.syncWpSiteTimer();
		}
	},

	_handleWpPointer: function(stage, ev) {
		var pts = this._wpChartPts;
		if (!pts || !pts.length) return;
		var rect = stage.getBoundingClientRect();
		if (!rect || rect.width <= 0) return;
		var plotPx = Math.max(1, rect.width * (WP_PLOT_W / WP_SVG_W));
		var targetX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / plotPx)) * WP_PLOT_W;
		var idx = 0, bestDist = Infinity;
		for (var i = 0; i < pts.length; i++) {
			var dist = Math.abs(pts[i].x - targetX);
			if (dist < bestDist) { bestDist = dist; idx = i; }
		}
		if (idx !== this._wpHoverIdx) {
			this._wpHoverIdx = idx;
			this._applyWpHover(idx);
		}
	},

	_renderWpHoverReadout: function(pt) {
		var en = zi18n.isEn(), h = this._wpHidden || {};
		var tsStr = fmtWpHoverTime(pt.ts, this._wpResolution, this._isWpLive());
		var parts = ['<span class="z-tag is-mono">' + esc(tsStr) + '</span>'];
		if (pt.ts != null) {
			var inspectLabel = en ? 'Inspect moment' : '透视此时刻';
			parts.push('<button type="button" class="zora-ts-inspect-btn zora-wp-ts-btn" data-wp-ts-inspect="' + esc(String(pt.ts)) + '" title="' + esc(inspectLabel) + '" aria-label="' + esc(inspectLabel) + '">' + SVG_TS_INSPECT + '</button>');
		}
		parts.push('<span class="ztd-sep">·</span>');
		if (this._wpProxyActive && pt.proxy_ms != null) {
			parts.push('<span class="zora-wp-leg-item' + (h.prx ? ' is-muted' : '') + '"><span class="cbd-dot" style="background:var(--proxy-down)"></span><span>' + esc(en ? 'Proxy' : '代理') + '</span><strong>' + fmtMsNum(pt.proxy_ms) + 'ms</strong></span>');
		}
		if (pt.cn_ms != null) {
			var showPeak = (!this._isWpLive() && pt.cn_max != null && pt.cn_max > pt.cn_ms + 0.5);
			var peakHtml = showPeak ? (' <span class="zora-muted-note">(' + (en ? 'max ' : '峰 ') + fmtMsNum(pt.cn_max) + ')</span>') : '';
			parts.push('<span class="zora-wp-leg-item' + (h.cn ? ' is-muted' : '') + '"><span class="cbd-dot" style="background:var(--direct-down)"></span><span>' + esc(en ? 'WAN' : '宽带') + '</span><strong>' + fmtMsNum(pt.cn_ms) + 'ms</strong>' + peakHtml + '</span>');
		} else {
			parts.push('<span class="zora-wp-leg-item' + (h.cn ? ' is-muted' : '') + '"><span class="cbd-dot" style="background:var(--direct-down)"></span><span>' + esc(en ? 'WAN' : '宽带') + '</span><strong>--</strong></span>');
		}
		if (pt.dns_ms != null) {
			parts.push('<span class="zora-wp-leg-item' + (h.dns ? ' is-muted' : '') + '"><span class="cbd-dot" style="background:var(--warn)"></span><span>DNS</span><strong>' + fmtMsNum(pt.dns_ms) + 'ms</strong></span>');
		}
		if (pt.cn_loss === 1 || pt.loss > 0 || pt.loss_cnt > 0) {
			var lossTxt = (this._isWpLive() && pt.cn_loss === 1)
				? (en ? 'Loss' : '丢包')
				: (pt.loss_cnt > 0 ? ((en ? 'Loss ×' : '丢包 ×') + pt.loss_cnt) : ((en ? 'Loss ' : '丢包 ') + fmtMsNum(pt.loss) + '%'));
			parts.push('<span class="z-status is-danger tabular"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(lossTxt) + '</span></span>');
		}
		return '<div class="zora-wp-legend">' + parts.join('') + '</div>';
	},

	_setWpHeadHovering: function(on) {
		var readoutEl = this.ov && this.ov.byId ? this.ov.byId('zora-wp-readout') : null;
		var headEl = readoutEl && readoutEl.parentNode;
		if (headEl && headEl.classList) headEl.classList.toggle('is-hovering', !!on);
	},

	_applyWpHover: function(hoverIdx) {
		var ov = this.ov, pts = this._wpChartPts;
		var readoutEl = ov.byId('zora-wp-readout');
		var lineEl = ov.byId('zora-wp-hover-line');
		var dotCn = ov.byId('zora-wp-dot-cn');
		var dotDns = ov.byId('zora-wp-dot-dns');
		var dotPrx = ov.byId('zora-wp-dot-prx');
		var pt = (hoverIdx != null && hoverIdx >= 0 && pts && hoverIdx < pts.length) ? pts[hoverIdx] : null;
		var headEl = readoutEl && readoutEl.parentNode;
		if (headEl && headEl.classList) headEl.classList.toggle('is-hovering', !!pt);
		if (!pt) {
			if (readoutEl && !this._wpBrushing) readoutEl.innerHTML = this._wpLegendHtml || '';
			if (lineEl) lineEl.classList.remove('is-visible');
			if (dotCn) dotCn.classList.remove('is-visible');
			if (dotDns) dotDns.classList.remove('is-visible');
			if (dotPrx) dotPrx.classList.remove('is-visible');
			return;
		}
		if (readoutEl) readoutEl.innerHTML = this._renderWpHoverReadout(pt);
		if (lineEl) {
			var xStr = pt.x.toFixed(2);
			lineEl.setAttribute('x1', xStr);
			lineEl.setAttribute('x2', xStr);
			lineEl.classList.add('is-visible');
		}
		var box = ov.byId('zora-wp-body');
		var stageEl = box ? box.querySelector('.zora-wp-stage') : null;
		var stageW = stageEl ? stageEl.clientWidth : 0, stageH = stageEl ? stageEl.clientHeight : 0;
		var placeDot = function(dot, ySvg) {
			if (!dot) return;
			if (ySvg != null && isFinite(ySvg) && stageW > 0 && stageH > 0) {
				dot.style.transform = 'translate3d(' + ((pt.x / WP_SVG_W) * stageW).toFixed(1) + 'px,' + ((ySvg / WP_SVG_H) * stageH).toFixed(1) + 'px,0) translate(-50%,-50%)';
				dot.classList.add('is-visible');
			} else {
				dot.classList.remove('is-visible');
			}
		};
		placeDot(dotCn, pt.yCn);
		placeDot(dotDns, pt.yDns);
		placeDot(dotPrx, pt.yPrx);
	},

	_buildWpScrubberHtml: function(model, winStart, winEnd, isLive, en, visOpts) {
		if (!model) return '';
		var pts = model.points, n = pts.length, domainSec = model.domainSec;
		var baseY = WP_SCRUB_H - 2, plotH = Math.max(4, baseY - 3);
		var vis = visOpts || {};
		var showPrx = (vis.showPrx != null) ? !!vis.showPrx : (this._wpProxyActive !== false);
		var showCn = (vis.showCn != null) ? !!vis.showCn : true;
		var showDns = (vis.showDns != null) ? !!vis.showDns : true;
		var visPeak = 0;
		if (showPrx && model.maxProxy > visPeak) visPeak = model.maxProxy;
		if (showDns && model.maxDns > visPeak) visPeak = model.maxDns;
		if (showCn && model.maxCn > visPeak) visPeak = model.maxCn;
		var peak = Math.max(20, visPeak || model.maxMs || model.maxCn || 20);
		// Use sqrt compression matching the main chart so sub-ms broadband, DNS, and high proxy spikes stay legible together.
		var buildTrack = function(field, withArea) {
			var lineSegs = [], areaParts = [], run = [];
			var flushRun = function(r) {
				if (!r.length) return;
				if (r.length === 1) {
					var py = r[0].y.toFixed(1);
					lineSegs.push('M' + Math.max(0, r[0].x - 1).toFixed(1) + ',' + py + ' L' + Math.min(WP_SCRUB_W, r[0].x + 1).toFixed(1) + ',' + py);
					return;
				}
				var segs = r.map(function(p, idx) { return (idx === 0 ? 'M' : 'L') + p.x.toFixed(1) + ',' + p.y.toFixed(1); });
				lineSegs.push(segs.join(' '));
				if (withArea) {
					areaParts.push('M' + r[0].x.toFixed(1) + ',' + baseY + ' L' + r[0].x.toFixed(1) + ',' + r[0].y.toFixed(1) + ' ' + segs.slice(1).join(' ') + ' L' + r[r.length - 1].x.toFixed(1) + ',' + baseY + ' Z');
				}
			};
			for (var i = 0; i < n; i++) {
				var p = pts[i], val = p[field];
				if (val != null && isFinite(val) && val >= 0) {
					var sx = Math.max(0, Math.min(1, (p.ts - model.minTs) / domainSec)) * WP_SCRUB_W;
					var sy = baseY - Math.sqrt(Math.max(0, Math.min(1, val / peak))) * plotH;
					run.push({ x: sx, y: sy });
				} else if (run.length) {
					flushRun(run); run = [];
				}
			}
			flushRun(run);
			return { line: lineSegs.join(' '), area: areaParts.join(' ') };
		};
		var prxTrk = showPrx ? buildTrack('proxy_ms', true) : { line: '', area: '' };
		var dnsTrk = showDns ? buildTrack('dns_ms', false) : { line: '', area: '' };
		var cnTrk = showCn ? buildTrack('cn_ms', true) : { line: '', area: '' };

		var cStart = Math.max(model.minTs, Math.min(model.maxTs, winStart));
		var cEnd = Math.max(cStart, Math.min(model.maxTs, winEnd));
		var selW = Math.max(1.8, Math.min(100, ((cEnd - cStart) / domainSec) * 100));
		var selL = Math.max(0, Math.min(100 - selW, ((cStart - model.minTs) / domainSec) * 100));
		var midTs = Math.round((model.minTs + model.maxTs) * 0.5);

		return '<div class="zora-wp-scrubber" id="zora-wp-scrubber" role="region" aria-label="' + esc(en ? 'Latency history timeline — click to jump window or drag to brush a range' : '延迟历史时间轴 — 点击跳转时间窗或拖拽框选任意时间段') + '">' +
			'<div class="zora-wp-scrub-track">' +
				'<svg class="zora-wp-scrub-svg" viewBox="0 0 ' + WP_SCRUB_W + ' ' + WP_SCRUB_H + '" preserveAspectRatio="none" aria-hidden="true">' +
					(prxTrk.area ? '<path d="' + prxTrk.area + '" fill="var(--proxy-down)" fill-opacity="0.10"/>' : '') +
					(cnTrk.area ? '<path d="' + cnTrk.area + '" fill="var(--direct-down)" fill-opacity="0.12"/>' : '') +
					(prxTrk.line ? '<path d="' + prxTrk.line + '" fill="none" stroke="var(--proxy-down)" stroke-width="1.15" stroke-opacity="0.72" vector-effect="non-scaling-stroke"/>' : '') +
					(dnsTrk.line ? '<path d="' + dnsTrk.line + '" fill="none" stroke="var(--warn)" stroke-width="1.1" stroke-opacity="0.62" vector-effect="non-scaling-stroke"/>' : '') +
					(cnTrk.line ? '<path d="' + cnTrk.line + '" fill="none" stroke="var(--direct-down)" stroke-width="1.2" stroke-opacity="0.75" vector-effect="non-scaling-stroke"/>' : '') +
				'</svg>' +
				'<div class="zora-wp-scrub-sel' + (isLive ? ' is-live' : '') + '" id="zora-wp-scrub-sel" style="left:' + selL.toFixed(2) + '%;width:' + selW.toFixed(2) + '%;"></div>' +
				'<div class="zora-wp-scrub-hover" id="zora-wp-scrub-hover"></div>' +
			'</div>' +
			'<div class="zora-wp-scrub-ticks mono tabular">' +
				'<span>' + esc(fmtWpScrubTick(model.minTs, domainSec)) + '</span>' +
				'<span>' + esc(fmtWpScrubTick(midTs, domainSec)) + '</span>' +
				'<span>' + esc(en ? 'Now' : '现在') + '</span>' +
			'</div>' +
			'<div class="zora-wp-scrub-tip mono tabular" id="zora-wp-scrub-tip"></div>' +
		'</div>';
	},

	buildWanSparklineHtml: function(samples, opts) {
		var en = zi18n.isEn(); opts = opts || {};
		var proxyActive = !!opts.proxyActive;
		var isLive = this._isWpLive(), span = this._wpSpan, sd = isLive ? null : opts.series;
		var nowSec = Math.floor(Date.now() / 1000);
		this._wpProxyActive = proxyActive;

		var rawSeries = isLive
			? (Array.isArray(samples) ? samples : [])
			: ((sd && Array.isArray(sd.points)) ? sd.points : []);
		var resolution = isLive ? '15s' : String((sd && sd.resolution) || (span === '7d' ? '1h' : '1m'));
		this._wpResolution = resolution;

		var winStart = 0, winEnd = 0;
		if (!isLive) {
			if (this._wpZoom && this._wpZoom.end > this._wpZoom.start) {
				winStart = this._wpZoom.start; winEnd = this._wpZoom.end;
			} else if (sd && Number(sd.end_ts) > Number(sd.start_ts)) {
				winStart = Math.floor(Number(sd.start_ts)); winEnd = Math.ceil(Number(sd.end_ts));
			} else {
				winEnd = nowSec; winStart = nowSec - (WP_SPAN_SEC[span] || 3600);
			}
		} else {
			if (rawSeries.length >= 2) {
				winStart = Math.floor(Number(rawSeries[0].ts) || (nowSec - 900));
				winEnd = Math.ceil(Number(rawSeries[rawSeries.length - 1].ts) || nowSec);
				if (winEnd <= winStart) winStart = winEnd - 900;
			} else {
				winEnd = nowSec; winStart = nowSec - 900;
			}
		}
		this._wpViewStart = winStart;
		this._wpViewEnd = winEnd;
		var winSec = Math.max(1, winEnd - winStart);

		var spanTips = {
			'15m': en ? 'Live 15s samples (15m)' : '实时 15 秒采样（近 15 分钟）',
			'24h': en ? 'Last 24 hours' : '近 24 小时',
			'7d': en ? 'Last 7 days' : '近 7 天'
		};
		var calActive = (span === '7d' && !this._wpZoom) || span === 'custom';
		var rangesHtml = '<div class="zora-wp-ranges" role="tablist" aria-label="' + esc(en ? 'Latency range' : '延迟时间范围') + '">' +
			WP_INLINE_SPANS.map(function(k) {
				var act = (k === '15m' ? isLive : (span === k && !this._wpZoom));
				return '<button type="button" class="zora-wp-range-btn' + (act ? ' is-active' : '') + '" data-wp-range="' + k + '" role="tab" aria-selected="' + (act ? 'true' : 'false') + '" title="' + esc(spanTips[k]) + '">' + k + '</button>';
			}, this).join('') +
			'<button type="button" class="zora-wp-range-btn zora-wp-cal-btn' + (calActive ? ' is-active' : '') + '" data-wp-cal="1" title="' + esc(en ? 'More ranges & custom dates' : '更多区间与自定义日期') + '" aria-label="' + esc(en ? 'More ranges & custom dates' : '更多区间与自定义日期') + '">' + SVG_WP_CAL + '</button>' +
		'</div>';

		var hidden = this._wpHidden || { cn: false, dns: false, prx: false };
		var showPrx = proxyActive && !hidden.prx, showCn = !hidden.cn, showDns = !hidden.dns;
		if (!showPrx && !showCn && !showDns) {
			hidden.cn = false; hidden.dns = false; hidden.prx = false;
			showPrx = proxyActive; showCn = true; showDns = true;
		}
		var toggleTip = en ? 'Click to toggle series' : '点击隐藏/显示该曲线';
		var leg = function(key, col, i18nKey) {
			var muted = !!hidden[key];
			return '<button type="button" class="zora-wp-leg-btn' + (muted ? ' is-muted' : '') + '" data-wp-toggle="' + key + '" aria-pressed="' + (muted ? 'false' : 'true') + '" data-tip="' + esc(toggleTip) + '"><span class="cbd-dot" style="background:' + col + '"></span>' + esc(zi18n.t(i18nKey)) + '</button>';
		};
		var defaultLegend = opts.readoutHtml || ('<div class="zora-wp-legend">' +
			(proxyActive ? leg('prx', 'var(--proxy-down)', 'wp.leg_proxy') : '') +
			leg('cn', 'var(--direct-down)', 'wp.leg_cn') + leg('dns', 'var(--warn)', 'wp.leg_dns') +
			'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--danger)"></span>' + esc(zi18n.t('wp.leg_loss')) + '</span></div>');
		this._wpLegendHtml = defaultLegend;

		var bounds = this._getWpViewBounds();
		var maxDur = Math.max(WP_MAX_ZOOM_SEC, bounds.maxAllowed - bounds.minAllowed);
		var disPanL = winStart <= bounds.minAllowed + 10;
		var disPanR = winEnd >= bounds.maxAllowed - 10;
		var disZoomOut = winSec >= maxDur - 10;
		var disZoomIn = winSec <= WP_MIN_ZOOM_SEC + 5;
		var zbHint = this._wpSeriesLoading
			? (en ? 'Loading…' : '加载中…')
			: (this._wpSeriesError ? (en ? 'History unavailable' : '暂无历史接口') : '');
		var zoombarHtml = '<div class="zora-chart-zoombar" id="zora-wp-zoombar"' + (isLive ? ' hidden' : '') + '>' +
			'<div class="zora-zb-info">' +
				'<span class="z-tag is-mono" id="zora-wp-zb-range">' + esc(fmtWpWindowRange(winStart, winEnd, resolution) + ' · ' + resolution) + '</span>' +
				(zbHint ? '<span class="zora-wp-hint">' + esc(zbHint) + '</span>' : '') +
			'</div>' +
			'<div class="zora-zb-acts">' +
				'<button type="button" class="btn-ghost zora-zb-btn" data-wp-zb="pan-left"' + (disPanL ? ' disabled' : '') + ' title="' + esc(en ? 'Pan earlier (50%)' : '向前平移 50%') + '" aria-label="' + esc(en ? 'Pan earlier' : '向前平移') + '">' + SVG_WP_LEFT + '</button>' +
				'<button type="button" class="btn-ghost zora-zb-btn" data-wp-zb="pan-right"' + (disPanR ? ' disabled' : '') + ' title="' + esc(en ? 'Pan later (50%)' : '向后平移 50%') + '" aria-label="' + esc(en ? 'Pan later' : '向后平移') + '">' + SVG_WP_RIGHT + '</button>' +
				'<button type="button" class="btn-ghost zora-zb-btn" data-wp-zb="zoom-out"' + (disZoomOut ? ' disabled' : '') + ' title="' + esc(en ? 'Zoom out 2×' : '缩小 2×') + '" aria-label="' + esc(en ? 'Zoom out' : '缩小') + '">' + SVG_WP_MINUS + '</button>' +
				'<button type="button" class="btn-ghost zora-zb-btn" data-wp-zb="zoom-in"' + (disZoomIn ? ' disabled' : '') + ' title="' + esc(en ? 'Zoom in 2×' : '放大 2×') + '" aria-label="' + esc(en ? 'Zoom in' : '放大') + '">' + SVG_WP_PLUS + '</button>' +
				'<button type="button" class="btn-ghost is-xs is-live zora-zb-live" data-wp-zb="live" title="' + esc(en ? 'Back to live 15m stream (or double-click chart)' : '返回 15 分钟实时监控（或双击图表）') + '">' + esc(isLive ? (en ? 'Live' : '● 实时') : (en ? 'Back to Live' : '● 返回实时')) + '</button>' +
			'</div>' +
		'</div>';

		var scrubberHtml = this._buildWpScrubberHtml(opts.scrubModel, winStart, winEnd, isLive, en, { showPrx: showPrx, showCn: showCn, showDns: showDns });

		if (!rawSeries.length) {
			this._wpChartPts = [];
			this._wpHoverIdx = -1;
			var emptyTxt = this._wpSeriesLoading
				? (en ? 'Loading latency history…' : '正在加载历史延迟…')
				: (!isLive
					? (en ? 'No latency samples in this window — pan, zoom out, or return to Live' : '该时间段暂无延迟采样 — 可平移、缩小或点击返回实时')
					: (en ? 'No latency samples' : '暂无延迟采样'));
			return '<div class="zora-wp-chart-wrap zora-wan-chart-box">' +
				'<div class="zora-wp-chart-head"><div class="zora-wp-readout tabular" id="zora-wp-readout">' + defaultLegend + '</div>' + rangesHtml + '</div>' +
				zoombarHtml +
				emptyBox(esc(emptyTxt), 'flex:1;display:flex;align-items:center;justify-content:center;') +
				scrubberHtml + '</div>';
		}

		var W = WP_SVG_W, H = WP_SVG_H, PLOT_W = WP_PLOT_W;
		var TOP_Y = 6, BOT_Y = H - 6, SPAN_Y = BOT_Y - TOP_Y, n = rawSeries.length;
		var maxVal = 0, i;
		var norm = new Array(n), hasTimeX = (winEnd > winStart);
		for (i = 0; i < n; i++) {
			var s = rawSeries[i] || {};
			var ts = Math.floor(Number(s.ts != null ? s.ts : s.t) || 0);
			if (ts <= 0) hasTimeX = false;
			var cnLossFlag = (isLive && (s.cn_loss === 1 || s.cn_ms == null)) ? 1 : 0;
			var cnVal = cnLossFlag ? null : wpNumOrNull(s.cn_ms != null ? s.cn_ms : s.cn_avg);
			var cnMax = wpNumOrNull(s.cn_max != null ? s.cn_max : s.cn_p95);
			var dnsVal = wpNumOrNull(s.dns_ms != null ? s.dns_ms : s.dns_avg);
			var prxVal = proxyActive ? wpNumOrNull(s.proxy_ms != null ? s.proxy_ms : s.proxy_avg) : null;
			var lossCnt = isLive ? (cnLossFlag ? 1 : 0) : (wpNumOrNull(s.loss) || 0);
			var lossVal = isLive
				? (cnLossFlag ? 100 : (wpNumOrNull(s.loss_pct != null ? s.loss_pct : s.loss) || 0))
				: (wpNumOrNull(s.loss_pct != null ? s.loss_pct : s.loss) || 0);
			var dropsVal = wpNumOrNull(s.drops != null ? s.drops : s.q11_drops) || 0;
			if (showCn && cnVal != null && cnVal > maxVal) maxVal = cnVal;
			if (showDns && dnsVal != null && dnsVal > maxVal) maxVal = dnsVal;
			if (showPrx && prxVal != null && prxVal > maxVal) maxVal = prxVal;
			norm[i] = { ts: ts, cn_ms: cnVal, cn_max: cnMax, dns_ms: dnsVal, proxy_ms: prxVal, cn_loss: cnLossFlag, loss: lossVal, loss_cnt: lossCnt, drops: dropsVal };
		}

		// Unified upward sqrt ruler: 0ms strictly at bottom, higher always means higher latency
		var yMax = niceMsCeil(maxVal * 1.15, (maxVal > 0 && maxVal < 8) ? 10 : 20);
		var xOf = function(idx, ptTs) {
			if (hasTimeX && ptTs > 0) return Math.max(0, Math.min(1, (ptTs - winStart) / winSec)) * PLOT_W;
			return n <= 1 ? (PLOT_W * 0.5) : ((idx / (n - 1)) * PLOT_W);
		};
		var valToY = function(v) {
			if (v == null || !isFinite(v) || v < 0) return null;
			var r = Math.sqrt(Math.min(yMax, v) / yMax);
			return BOT_Y - r * SPAN_Y;
		};

		var pts = new Array(n), lossLines = [];
		var lastCnX = null, lastCnY = null, lastDnsX = null, lastDnsY = null, lastPrxX = null, lastPrxY = null;
		for (i = 0; i < n; i++) {
			var r = norm[i], x = xOf(i, r.ts);
			var yCn = (showCn && r.cn_ms != null) ? valToY(r.cn_ms) : null;
			var yDns = (showDns && r.dns_ms != null) ? valToY(r.dns_ms) : null;
			var yPrx = (showPrx && r.proxy_ms != null) ? valToY(r.proxy_ms) : null;
			if (yCn != null) { lastCnX = x; lastCnY = yCn; }
			if (yDns != null) { lastDnsX = x; lastDnsY = yDns; }
			if (yPrx != null) { lastPrxX = x; lastPrxY = yPrx; }
			if (r.cn_loss === 1 || r.loss > 0 || r.loss_cnt > 0) {
				var lx = x.toFixed(2);
				lossLines.push('<line x1="' + lx + '" y1="' + TOP_Y + '" x2="' + lx + '" y2="' + BOT_Y + '" stroke="var(--danger)" stroke-width="2" vector-effect="non-scaling-stroke" opacity="0.22"/><line x1="' + lx + '" y1="' + (BOT_Y - 8) + '" x2="' + lx + '" y2="' + BOT_Y + '" stroke="var(--danger)" stroke-width="2.2" stroke-linecap="round" vector-effect="non-scaling-stroke" opacity="0.92"/>');
			}
			pts[i] = {
				idx: i, x: x, yCn: yCn, yDns: yDns, yPrx: yPrx, ts: r.ts,
				cn_ms: r.cn_ms, cn_max: r.cn_max, dns_ms: r.dns_ms, proxy_ms: r.proxy_ms,
				cn_loss: r.cn_loss, loss: r.loss, loss_cnt: r.loss_cnt, drops: r.drops
			};
		}
		this._wpChartPts = pts;

		var monotoneFn = (zlc && typeof zlc.buildMonotonePaths === 'function') ? zlc.buildMonotonePaths : wpFallbackMonotone;
		var prxPath = showPrx
			? wpBuildSparseSpline(pts, function(p) { return p.yPrx; }, monotoneFn, PLOT_W, BOT_Y, TOP_Y, BOT_Y)
			: { stroke: '', area: '', count: 0 };
		var cnPath = showCn
			? wpBuildSparseSpline(pts, function(p) { return p.yCn; }, monotoneFn, PLOT_W, BOT_Y, TOP_Y, BOT_Y)
			: { stroke: '', area: '', count: 0 };
		var dnsPath = showDns
			? wpBuildSparseSpline(pts, function(p) { return p.yDns; }, monotoneFn, PLOT_W, BOT_Y, TOP_Y, BOT_Y)
			: { stroke: '', area: '', count: 0 };

		var liveDotsHtml = '';
		if (isLive && showPrx && lastPrxX !== null && lastPrxY !== null) {
			liveDotsHtml += '<span class="zora-wan-live-dot is-prx" style="left:' + Math.max(1.5, Math.min(99.5, (lastPrxX / W) * 100)).toFixed(2) + '%;top:' + Math.max(4, Math.min(96, (lastPrxY / H) * 100)).toFixed(2) + '%;" aria-hidden="true"></span>';
		}
		if (isLive && showCn && lastCnX !== null && lastCnY !== null) {
			liveDotsHtml += '<span class="zora-wan-live-dot' + ((pts[n - 1] && (pts[n - 1].cn_loss === 1 || pts[n - 1].cn_ms == null)) ? ' is-loss' : '') + '" style="left:' + Math.max(1.5, Math.min(99.5, (lastCnX / W) * 100)).toFixed(2) + '%;top:' + Math.max(4, Math.min(96, (lastCnY / H) * 100)).toFixed(2) + '%;" aria-hidden="true"></span>';
		}
		if (isLive && showDns && lastDnsX !== null && lastDnsY !== null) {
			liveDotsHtml += '<span class="zora-wan-live-dot is-dns" style="left:' + Math.max(1.5, Math.min(99.5, (lastDnsX / W) * 100)).toFixed(2) + '%;top:' + Math.max(4, Math.min(96, (lastDnsY / H) * 100)).toFixed(2) + '%;" aria-hidden="true"></span>';
		}

		var y66 = Math.round(TOP_Y + SPAN_Y / 3), y33 = Math.round(TOP_Y + SPAN_Y * 2 / 3);
		var tick66 = Math.round(yMax * 4 / 9), tick33 = Math.max(1, Math.round(yMax / 9));
		var hGrid = [TOP_Y, y66, y33].map(function(gy) {
			return '<line x1="0" y1="' + gy + '" x2="' + W + '" y2="' + gy + '" stroke="var(--hairline)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>';
		}).join('') +
			'<line x1="0" y1="' + BOT_Y + '" x2="' + W + '" y2="' + BOT_Y + '" stroke="var(--hairline-strong)" stroke-width="1" vector-effect="non-scaling-stroke"/>';
		var defsHtml = '<defs>' +
			'<linearGradient id="zoraWpPrxGrad" gradientUnits="userSpaceOnUse" x1="0" y1="' + TOP_Y + '" x2="0" y2="' + BOT_Y + '"><stop offset="0%" stop-color="var(--proxy-down)" stop-opacity="0.14"/><stop offset="100%" stop-color="var(--proxy-down)" stop-opacity="0.01"/></linearGradient>' +
			'<linearGradient id="zoraWpCnGrad" gradientUnits="userSpaceOnUse" x1="0" y1="' + TOP_Y + '" x2="0" y2="' + BOT_Y + '"><stop offset="0%" stop-color="var(--direct-down)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--direct-down)" stop-opacity="0.01"/></linearGradient>' +
		'</defs>';
		var yaxisHtml = '<span>' + yMax + 'ms</span><span>' + tick66 + 'ms</span><span>' + tick33 + 'ms</span><span class="is-zero">0ms</span>';
		var vGrid = [135, 270, 405].map(function(gx) {
			return '<line x1="' + gx + '" y1="0" x2="' + gx + '" y2="' + H + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0.5"/>';
		}).join('');

		var axisStart = fmtWpAxisX(winStart, winSec, resolution);
		var axisMid = fmtWpAxisX(Math.round((winStart + winEnd) * 0.5), winSec, resolution);
		var axisEnd = isLive ? (en ? 'Now' : '现在') : fmtWpAxisX(winEnd, winSec, resolution);

		return '<div class="zora-wp-chart-wrap zora-wan-chart-box">' +
			'<div class="zora-wp-chart-head"><div class="zora-wp-readout tabular" id="zora-wp-readout">' + defaultLegend + '</div>' + rangesHtml + '</div>' +
			zoombarHtml +
			'<div class="zora-wp-plot-row">' +
				'<div class="zora-wp-yaxis mono tabular">' + yaxisHtml + '</div>' +
				'<div class="zora-wp-stage zora-wp-svg-stage" role="img" aria-label="' + esc(en ? 'WAN latency timeline — Click any point to inspect' : 'WAN 延迟趋势 — 点击任意时刻可透视') + '">' +
					'<svg class="zora-wp-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
						defsHtml +
						hGrid + vGrid +
						(prxPath.area ? '<path d="' + prxPath.area + '" fill="url(#zoraWpPrxGrad)"/>' : '') +
						(cnPath.area ? '<path d="' + cnPath.area + '" fill="url(#zoraWpCnGrad)"/>' : '') +
						lossLines.join('') +
						(prxPath.stroke ? '<path d="' + prxPath.stroke + '" fill="none" stroke="var(--proxy-down)" stroke-width="1.65" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>' : '') +
						(dnsPath.stroke ? '<path d="' + dnsPath.stroke + '" fill="none" stroke="var(--warn)" stroke-width="1.45" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>' : '') +
						(cnPath.stroke ? '<path d="' + cnPath.stroke + '" fill="none" stroke="var(--direct-down)" stroke-width="1.85" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>' : '') +
						'<line class="zora-wp-hover-line" id="zora-wp-hover-line" x1="0" y1="0" x2="0" y2="' + H + '" stroke="var(--ink-secondary)" stroke-width="1.2" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>' +
					'</svg>' + liveDotsHtml +
					'<div class="zora-wp-brush" id="zora-wp-brush" hidden></div>' +
					'<span class="zora-wp-hover-dot is-cn" id="zora-wp-dot-cn" style="left:0;top:0;" aria-hidden="true"></span>' +
					'<span class="zora-wp-hover-dot is-dns" id="zora-wp-dot-dns" style="left:0;top:0;" aria-hidden="true"></span>' +
					'<span class="zora-wp-hover-dot is-prx" id="zora-wp-dot-prx" style="left:0;top:0;" aria-hidden="true"></span>' +
				'</div>' +
			'</div>' +
			'<div class="zora-wp-xaxis mono tabular">' +
				'<span>' + esc(axisStart) + '</span><span>' + esc(axisMid) + '</span><span>' + esc(axisEnd) + '</span>' +
			'</div>' +
			scrubberHtml + '</div>';
	},

	/* ======================================================================
	   2. AUTODIRECT & FINAL FALLBACK CONSOLE
	   ====================================================================== */
	handleAutoDirectToggle: function(btn) {
		var self = this, en = zi18n.isEn(), next = !(this.data.autodirect && this.data.autodirect.enabled);
		if (btn) btn.disabled = true;
		zrpc.callAutoDirectAct('set_enabled', next ? '1' : '0').then(function() {
			toast(next ? (en ? 'Auto-Direct daily check enabled' : '已开启每日自动直连检测') : (en ? 'Auto-Direct daily check disabled' : '已关闭每日自动直连检测'), 'ok');
			return safeCall(zrpc.callAutoDirectView());
		}).then(function(res) {
			if (res && res.success !== false) { self.data.autodirect = res; self.updateAutoDirect(); }
		}).catch(function(err) { toast((en ? 'Toggle failed: ' : '切换失败: ') + (err.message || ''), 'danger'); })
		.finally(function() { if (btn) btn.disabled = false; });
	},

	_openAdRouteMenu: function(anchor, domName, isFailState) {
		var self = this, en = zi18n.isEn();
		var old = document.getElementById('zora-ad-route-pop');
		var same = old && old._adDom === domName && old._adAnchor === anchor;
		if (old) {
			if (typeof old._zoraClosePop === 'function') old._zoraClosePop();
			else if (old.parentNode) old.parentNode.removeChild(old);
		}
		if (same) return;
		var d = this.data.autodirect || {};
		var caps = (this.ov && this.ov.capabilities) || {};
		var effEngine = String(d.engine || caps.proxy_engine || '').trim().toLowerCase();
		var isNonHonk = !!(effEngine && effEngine !== 'honk');
		var targetGrp = (d.config && d.config.target_group) ? String(d.config.target_group) : 'AutoDirect';
		var srcGrp = String((d.src_group || (d.config && d.config.source_group)) || '').trim() || 'Final';
		var rawGroups = Array.isArray(d.groups) ? d.groups : [];
		var skipSet = { 'final': 1, 'match': 1, 'block': 1, 'reject': 1 };
		var seenGrp = {}, ordered = [];
		var pushGrp = function(g) {
			var s = String(g || '').trim();
			if (!s || skipSet[s.toLowerCase()] || seenGrp[s]) return;
			seenGrp[s] = 1; ordered.push(s);
		};
		pushGrp(targetGrp);
		if (!isNonHonk) {
			pushGrp('direct');
			rawGroups.forEach(pushGrp);
		}

		var overlays = document.getElementById('zora-overlays-root') || document.body;
		var pop = document.createElement('div');
		pop.id = 'zora-ad-route-pop';
		pop.className = 'glass-popover glass-overlay-panel zora-ad-route-pop';
		pop.setAttribute('role', 'menu');
		pop._adDom = domName; pop._adAnchor = anchor;

		var head = document.createElement('div');
		head.className = 'zora-ad-route-head mono';
		head.textContent = domName;
		pop.appendChild(head);

		var closed = false;
		var closePop = function() {
			if (closed) return;
			closed = true;
			pop.removeAttribute('id');
			document.removeEventListener('click', onOut, true);
			document.removeEventListener('keydown', onEsc, true);
			document.removeEventListener('scroll', onScroll, true);
			window.removeEventListener('resize', closePop);
			window.removeEventListener('zora:overlays-close', closePop);
			pop.classList.remove('is-open');
			setTimeout(function() { if (pop.parentNode) pop.parentNode.removeChild(pop); }, 160);
		};
		pop._zoraClosePop = closePop;
		var onOut = function(ev) { if (!pop.contains(ev.target) && (!anchor || !anchor.contains(ev.target))) closePop(); };
		var onEsc = function(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); closePop(); } };
		var onScroll = function(ev) { if (ev && ev.target && pop.contains(ev.target)) return; closePop(); };

		var runRoute = function(grp) {
			closePop();
			var doSend = function() {
				zrpc.callAutoDirectAct('route_to', domName, grp).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || (en ? 'Route failed' : '归组失败'));
					toast(en ? ('Routed to ' + grp + ': ' + domName) : ('已归至 ' + grp + ': ' + domName), 'ok');
					if (self._adProbeState) delete self._adProbeState[domName];
					return safeCall(zrpc.callAutoDirectView());
				}).then(function(res) {
					if (res && res.success !== false) self.data.autodirect = res;
					self.updateAutoDirect();
				}).catch(function(err) {
					toast((en ? 'Route failed: ' : '归组失败: ') + ((err && err.message) || ''), 'danger');
				});
			};
			if (isFailState && grp === targetGrp) {
				confirmDestructive({
					title: en ? 'Force Add Direct?' : '确认强制加入直连？',
					message: en ? ('Direct probe did not pass for "' + domName + '". Add it to ' + targetGrp + ' anyway?') : ('「' + domName + '」直连探测未通过，仍要加入 ' + targetGrp + ' 吗？'),
					confirmText: en ? 'Add Direct' : '加入直连'
				}).then(function(ok) { if (ok) doSend(); });
			} else {
				doSend();
			}
		};

		ordered.forEach(function(grp) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'zora-ad-route-item';
			b.setAttribute('role', 'menuitem');
			b.setAttribute('data-ad-route-grp', grp);
			var lbl = grp === 'direct' ? (en ? 'direct (Bypass)' : 'direct（直连）') : (grp === targetGrp ? (targetGrp + (en ? ' (Direct)' : '（自动直连）')) : grp);
			b.textContent = lbl;
			b.addEventListener('click', function() { runRoute(grp); });
			pop.appendChild(b);
		});

		var div = document.createElement('div');
		div.className = 'zora-ad-route-sep';
		pop.appendChild(div);

		var exclBtn = document.createElement('button');
		exclBtn.type = 'button';
		exclBtn.className = 'zora-ad-route-item is-muted';
		exclBtn.setAttribute('role', 'menuitem');
		exclBtn.textContent = en ? ('Keep ' + srcGrp + ' (Exclude)') : ('保持 ' + srcGrp + '（加入排除）');
		exclBtn.addEventListener('click', function() {
			closePop();
			zrpc.callAutoDirectAct('ignore', domName).then(function(res) {
				if (res && res.success === false) throw new Error(res.error || (en ? 'Action failed' : '操作失败'));
				toast(en ? ('Kept in ' + srcGrp + ' (excluded): ' + domName) : ('已保留在 ' + srcGrp + '（加入排除）: ' + domName), 'ok');
				if (self._adProbeState) delete self._adProbeState[domName];
				return safeCall(zrpc.callAutoDirectView());
			}).then(function(res) {
				if (res && res.success !== false) self.data.autodirect = res;
				self.updateAutoDirect();
			}).catch(function(err) {
				toast((en ? 'Action failed: ' : '操作失败: ') + ((err && err.message) || ''), 'danger');
			});
		});
		pop.appendChild(exclBtn);

		overlays.appendChild(pop);
		if (anchor) {
			var r = anchor.getBoundingClientRect(), pw = pop.offsetWidth || 190, ph = pop.offsetHeight || 220;
			var safeBottom = window.innerWidth <= 760 ? 78 : 10;
			var left = Math.min(window.innerWidth - pw - 10, Math.max(10, r.right - pw));
			var top = (r.bottom + ph + safeBottom <= window.innerHeight) ? (r.bottom + 6) : Math.max(10, Math.min(window.innerHeight - ph - safeBottom, r.top - ph - 6));
			pop.style.right = 'auto'; pop.style.bottom = 'auto';
			pop.style.left = Math.round(left) + 'px'; pop.style.top = Math.round(top) + 'px';
		}
		void pop.offsetWidth; pop.classList.add('is-open');
		document.addEventListener('click', onOut, true);
		document.addEventListener('keydown', onEsc, true);
		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		window.addEventListener('resize', closePop, { passive: true });
		window.addEventListener('zora:overlays-close', closePop);
	},

	handleAutoDirectDryRun: function(btn) {
		var self = this, en = zi18n.isEn();
		if (Array.isArray(this._adDryTimers)) this._adDryTimers.forEach(clearTimeout);
		this._adDryTimers = []; this._adDryOpen = true; this._adDryPending = true; this._adDryDismissed = false;
		this.updateAutoDirect();
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); btn.innerHTML = SVG_SPINNER; btn._adDrySig = '1|' + zi18n.getLang(); }
		zrpc.callAutoDirectAct('dry_run', '').then(function() {
			toast(en ? 'Preview started' : '已开始模拟检测', 'ok');
			var pollDry = function(isFinal) {
				safeCall(zrpc.callAutoDirectView()).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						var dr = res.dry_run || {};
						if (isFinal || (!dr.running && Array.isArray(dr.log) && dr.log.length > 0)) self._adDryPending = false;
						self.updateAutoDirect();
					} else if (isFinal) { self._adDryPending = false; self.updateAutoDirect(); }
				});
			};
			self._adDryTimers.push(setTimeout(function() { pollDry(false); }, 3000), setTimeout(function() { pollDry(true); }, 8000));
		}).catch(function(err) {
			self._adDryPending = false; self.updateAutoDirect();
			toast((en ? 'Preview failed: ' : '模拟检测失败: ') + (err.message || ''), 'danger');
		}).finally(function() {
			if (btn && !self._adDryPending) { btn.classList.remove('is-spinning'); btn.disabled = false; btn.innerHTML = SVG_PROBE; btn._adDrySig = '0|' + zi18n.getLang(); }
			self.updateAutoDirect();
		});
	},

	updateAutoDirect: function() {
		var ov = this.ov, box = ov.byId('zora-ad-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en'), d = this.data.autodirect, self = this;
		var modeEl = ov.byId('zora-ad-mode'), failDot = ov.byId('zora-ad-fail-dot'), toggleBtn = ov.byId('zora-ad-toggle'), dryBtn = ov.byId('zora-ad-dryrun'), adSetBtn = ov.byId('zora-ad-settings');
		if (adSetBtn && adSetBtn._adLang !== lang) {
			var adSetLbl = L('自动直连设置', 'Auto-Direct Settings');
			adSetBtn.title = adSetLbl; adSetBtn.setAttribute('aria-label', adSetLbl); adSetBtn._adLang = lang;
		}
		if (!d) {
			if (failDot) { failDot.hidden = true; failDot.setAttribute('data-tip', ''); failDot.removeAttribute('aria-label'); }
			safeHtmlPatch(box, '_adSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return;
		}

		var lastRun = (d && d.last_run) || {}, errMsg = String(lastRun.error || ''), hasErr = errMsg.trim().length > 0, failing = (lastRun.status === 'failed') || hasErr, consec = Number(lastRun.consecutive_failures || 0);
		if (failDot) {
			var showDot = !!(d.available && failing);
			failDot.hidden = !showDot;
			if (showDot) {
				var dotTip = (en ? 'Check failed' : '检测失败') +
					(consec > 1 ? (en ? (' (' + consec + ' runs in a row)') : ('（连续 ' + consec + ' 次）')) : '') +
					(errMsg ? (': ' + errMsg) : '');
				if (failDot.getAttribute('data-tip') !== dotTip) failDot.setAttribute('data-tip', dotTip);
				if (failDot.getAttribute('aria-label') !== dotTip) failDot.setAttribute('aria-label', dotTip);
			} else if (failDot.getAttribute('data-tip')) {
				failDot.setAttribute('data-tip', '');
				failDot.removeAttribute('aria-label');
			}
		}

		var caps = (this.ov && this.ov.capabilities) || {};
		var engLabel = normalizeProxyEngineLabel(d.engine_label || caps.proxy_label, d.engine || caps.proxy_engine);
		var adEffCaps = buildAutoDirectDepCaps(caps, d);
		var adDep = (adEffCaps.deps && adEffCaps.deps.autodirect) || d;
		var adModeKey = resolveAutoDirectModeKey(adDep);
		if (modeEl) {
			var nextTone = !d.available ? 'is-muted' : (d.writable ? 'is-ok' : 'is-warn');
			var nextTxt = !d.available
				? (en ? 'Disabled' : '未启用')
				: resolveAutoDirectModeText(adDep, engLabel);
			setStatusBadge(modeEl, nextTone, nextTxt);
		}
		var roTitle = adModeKey === 'dep.autodirect.mode_unmounted'
			? zi18n.t('dep.autodirect.mode_unmounted', { engine: engLabel })
			: (adDep.reason || zi18n.t('dep.autodirect.readonly', { engine: engLabel }));
		if (toggleBtn) {
			var adOn = !!d.enabled, runHr = (typeof d.run_hour === 'number' && !isNaN(d.run_hour)) ? d.run_hour : 2, hrStr = pad2(runHr) + ':00';
			toggleBtn.hidden = !d.available; toggleBtn.disabled = !(d.available && d.writable);
			toggleBtn.classList.toggle('is-on', adOn); toggleBtn.setAttribute('aria-pressed', adOn ? 'true' : 'false');
			var nextTogTxt = adOn ? (en ? 'Auto: On' : '自动直连: 开') : (en ? 'Auto: Off' : '自动直连: 关');
			var adTogLbl = toggleBtn.querySelector('#zora-ad-toggle-lbl');
			if (adTogLbl && adTogLbl.textContent !== nextTogTxt) adTogLbl.textContent = nextTogTxt;
			toggleBtn.title = d.writable ? (en ? ('Daily Auto-Direct check at ' + hrStr + ' (' + (adOn ? 'Enabled' : 'Disabled') + ')') : ('每日 ' + hrStr + ' 自动直连检查 (' + (adOn ? '已开启' : '已关闭') + ')')) : roTitle;
		}
		var hasActiveProbe = false;
		if (this._adProbeState) {
			for (var pk in this._adProbeState) {
				if (Object.prototype.hasOwnProperty.call(this._adProbeState, pk) && this._adProbeState[pk] && this._adProbeState[pk].state === 'probing') { hasActiveProbe = true; break; }
			}
		}
		var dryRun = d.dry_run || {}, dryBusy = !!this._adDryPending || (!!dryRun.running && !hasActiveProbe);
		if (dryBtn) {
			dryBtn.hidden = !d.available; dryBtn.classList.add('zora-icon-pill'); dryBtn.classList.toggle('is-spinning', dryBusy);
			dryBtn.disabled = !(d.available && d.writable) || dryBusy; dryBtn.setAttribute('aria-busy', dryBusy ? 'true' : 'false');
			var dryTip = !d.writable ? roTitle : (dryBusy ? L('模拟检测进行中…', 'Preview running…') : L('模拟检测（仅预览，不修改规则）', 'Preview (no rule changes)'));
			if (dryBtn.title !== dryTip) dryBtn.title = dryTip;
			if (dryBtn.getAttribute('aria-label') !== dryTip) dryBtn.setAttribute('aria-label', dryTip);
			var drySig = (dryBusy ? '1' : '0') + '|' + lang;
			if (dryBtn._adDrySig !== drySig || !dryBtn.childNodes.length) { dryBtn.innerHTML = dryBusy ? SVG_SPINNER : SVG_PROBE; dryBtn._adDrySig = drySig; }
		}
		if (!d.available) {
			var adDepSt = getDepStatus('autodirect', adEffCaps);
			var adDepSig = adDepSt.status + ':' + ((adDepSt.info && adDepSt.info.engine) || '');
			if (safeHtmlPatch(box, '_adSig', 'inactive:' + lang + ':' + adDepSig, function() {
				var guideHtml = renderDepGuideHtml('autodirect', adEffCaps, { compact: true });
				return '<div class="zora-inactive-card zora-inactive-dep">' + guideHtml +
					'<button type="button" class="btn-ghost is-xs zora-inactive-hide" data-hide-widget="autodirect">' + (en ? 'Hide Card' : '隐藏此卡片') + '</button></div>';
			})) {
				this.bindHideButtons(box);
				bindDepGuideActions(box);
			}
			return;
		}

		var candidates = Array.isArray(d.candidates) ? d.candidates : [], priorities = Array.isArray(d.priorities) ? d.priorities : [];
		var dryLog = Array.isArray(dryRun.log) ? dryRun.log : [], dryTs = Number(dryRun.ts || 0), writable = !!d.writable;
		if (!dryBusy) this._adDryDismissed = false;

		var probeSigFor = function(dom) {
			var p = (self._adProbeState && self._adProbeState[dom || '']) || null;
			return p ? [p.state || '', p.tls_s != null ? p.tls_s : '', p.code != null ? p.code : '', p.grade || '', p.rule || '', p.host || '', p.error || ''].join('~') : '';
		};
		var srcGrp = String((d.src_group || (d.config && d.config.source_group)) || '').trim() || 'Final';
		var adSig = [
			lang, d.enabled ? 1 : 0, d.run_hour != null ? d.run_hour : '', writable ? 1 : 0, engLabel, d.adapter || '',
			d.mounted === false ? '0' : (d.mounted === true ? '1' : ''), d.provider_name || '', d.provider_path || '',
			d.mount_hint || '', d.reason || '', d.singbox_version || '', srcGrp, lastRun.updated || 0, Number(lastRun.members_count || 0),
			lastRun.status || '', consec, errMsg,
			dryRun.running ? 1 : 0, dryTs, dryLog.length, dryLog.length ? dryLog[dryLog.length - 1] : '',
			this._adDryOpen ? 1 : 0, this._adDryPending ? 1 : 0, this._adDryDismissed ? 1 : 0,
			candidates.length + ':' + candidates.slice(0, 30).map(function(c) { return (c.domain || '') + '~' + (c.bytes || 0) + '~' + (c.hits || 1) + '~' + (c.in_priority ? 1 : 0); }).join(','),
			candidates.slice(0, 30).map(function(c) { return probeSigFor(c.domain || ''); }).join(','),
			priorities.length + ':' + priorities.slice(0, 70).map(function(p) { return p + '~' + probeSigFor(p); }).join(',')
		].join('|');

		/* Guard mid-close slow-poll race: treat an actively closing <details> as closed before repainting */
		box.querySelectorAll('details[data-ad-fold]').forEach(function(det) {
			var k = det.getAttribute('data-ad-fold');
			if (!k) return;
			self._adFoldOpen = self._adFoldOpen || {};
			self._adFoldOpen[k] = !!(det.open && !det.classList.contains('is-closing') && det._zoraDetState !== 'closing');
		});

		var patched = safeHtmlPatch(box, '_adSig', adSig, function() {
			var lastRunStr = lastRun.updated ? fmtTime(lastRun.updated) : (en ? 'Never' : '未运行');
			var adEngTxt = d.engine_label || caps.proxy_label || (engLabel !== 'Proxy' ? engLabel : (en ? 'Proxy' : '代理'));
			var summaryHtml = '<div class="zora-ad-summary tabular">' +
				kv('zora-ad-stat', en ? 'Found' : '新发现', '<strong style="white-space:nowrap;">' + candidates.length + '</strong>', '', en ? 'Recently fell back to proxy and not yet handled' : '最近掉入兜底代理、尚未处理的域名') +
				kv('zora-ad-stat', en ? 'Queued' : '待测速', '<strong style="white-space:nowrap;">' + priorities.length + '</strong>', '', en ? 'Probed first on the next run for direct reachability' : '下次巡检优先检测直连可达性') +
				kv('zora-ad-stat', en ? 'Direct' : '已直连', '<strong style="white-space:nowrap;">' + Number(lastRun.members_count || 0) + '</strong>', '', en ? ('Domains synced to the ' + adEngTxt + ' direct group') : ('已同步到 ' + adEngTxt + ' 直连分组的域名')) +
				kv('zora-ad-stat', en ? 'Checked' : '上次检查', '<strong style="white-space:nowrap;font-size:12px;overflow:hidden;text-overflow:ellipsis;" title="' + esc(lastRunStr) + '">' + esc(lastRunStr) + '</strong>') + '</div>';

			var dryHtml = '', dryRuleTip = L('仅预览检测结果，不修改规则', 'Preview results only; no rule changes');
			if (self._adDryOpen || (self._adDryPending && !self._adDryDismissed)) {
				var dryTitle = dryBusy ? (en ? 'Preview Result · Running…' : '模拟检测结果 · 检测中…') : ((en ? 'Preview Result' : '模拟检测结果') + (dryTs ? (' · ' + fmtTime(dryTs)) : ''));
				dryHtml = '<div class="zora-ad-dry-box"><div class="zora-ad-dry-head"><span class="tabular" title="' + esc(dryRuleTip) + '">' + esc(dryTitle) + '</span><span class="zora-ad-dry-acts">' +
					'<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico" data-ad-dry-refresh="1" title="' + esc(en ? 'Refresh preview result' : '刷新模拟检测结果') + '" aria-label="' + esc(en ? 'Refresh preview result' : '刷新模拟检测结果') + '">' + ACT_ICO_REFRESH + '</button>' +
					'<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico" data-ad-dry-close="1" title="' + esc(en ? 'Hide preview result' : '收起模拟检测结果') + '" aria-label="' + esc(en ? 'Hide preview result' : '收起模拟检测结果') + '">' + ACT_ICO_CHEV_UP + '</button></span></div>' +
					'<pre class="zora-ad-dry-pre mono">' + esc(dryLog.length ? dryLog.join('\n') : (dryBusy ? (en ? 'Running preview…' : '模拟检测中…') : (en ? 'No preview result yet' : '暂无模拟检测结果'))) + '</pre></div>';
			} else if (dryLog.length > 0 || dryBusy) {
				var dryCol = dryBusy ? (en ? 'Preview Result · Running…' : '模拟检测结果 · 检测中…') : ((en ? 'Preview Result' : '模拟检测结果') + (dryTs ? (' · ' + fmtTime(dryTs)) : ''));
				dryHtml = '<div class="zora-ad-dry-box is-collapsed"><div class="zora-ad-dry-head"><span class="tabular" title="' + esc(dryRuleTip) + '">' + esc(dryCol) + '</span><span class="zora-ad-dry-acts"><button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico" data-ad-dry-open="1" title="' + esc(en ? 'Show preview result' : '展开模拟检测结果') + '" aria-label="' + esc(en ? 'Show preview result' : '展开模拟检测结果') + '">' + ACT_ICO_CHEV_DOWN + '</button></span></div></div>';
			}

			var renderAdRow = function(domName, metaBits, isPri) {
				var probe = (self._adProbeState && self._adProbeState[domName]) || null;
				var probeState = probe && probe.state ? probe.state : '';
				var keepTip = en ? 'Keep proxied, remove from queue, and add to exclude list' : '保持代理，自动移出队列并加入排除名单';
				var probeTip = en ? 'Test direct reachability now without changing active rules' : '立即临时直连测试该域名，不修改当前规则';
				var retestTip = en ? 'Retest direct reachability' : '重新直连测试';
				var probeHtml = '', actsHtml = '';
				var routeTip = en ? ('Choose a policy group or keep in ' + srcGrp) : ('手动选择策略组或保持 ' + srcGrp);
				if (probeState === 'probing') {
					actsHtml = '<button type="button" class="btn-ghost is-xs" data-ad-act="probe_one" data-ad-target="' + esc(domName) + '" disabled>' + esc(en ? 'Testing…' : '测试中…') + '</button>';
				} else if (probeState === 'ok') {
					var okBits = [en ? 'Direct OK' : '可直连'];
					if (probe.tls_s != null && probe.tls_s !== '' && isFinite(Number(probe.tls_s))) okBits.push((Math.round(Number(probe.tls_s) * 100) / 100) + 's');
					if (probe.code != null && probe.code !== '') okBits.push(String(probe.code));
					var okTitle = okBits.join(' · ') + (probe.host ? (' · ' + probe.host) : '') + (probe.grade ? (' · ' + probe.grade) : '') + (probe.rule ? (' · ' + probe.rule) : '');
					probeHtml = '<span class="z-status is-ok is-xs" title="' + esc(okTitle) + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(okBits.join(' · ')) + '</span></span>';
					actsHtml = '<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico" data-ad-act="probe_one" data-ad-target="' + esc(domName) + '" title="' + esc(retestTip) + '" aria-label="' + esc(retestTip) + '"' + (!writable ? ' disabled' : '') + '>' + ACT_ICO_REFRESH + '</button>' +
						'<span class="zora-ad-split">' +
						'<button type="button" class="btn-tactile is-xs is-primary" data-ad-act="add_member" data-ad-target="' + esc(domName) + '" title="' + esc(en ? 'Add this domain to the direct group' : '将该域名加入直连分组') + '"' + (!writable ? ' disabled' : '') + '>' + esc(en ? 'Add Direct' : '加入直连') + '</button>' +
						'<button type="button" class="btn-tactile is-xs is-primary zora-ad-split-chev" data-ad-route-menu="1" data-ad-target="' + esc(domName) + '" data-ad-route-fail="0" title="' + esc(routeTip) + '" aria-label="' + esc(routeTip) + '"' + (!writable ? ' disabled' : '') + '>' + ACT_ICO_CHEV_DOWN + '</button>' +
						'</span>';
				} else if (probeState === 'fail' || probeState === 'error') {
					var pTls = (probe.tls_s != null && probe.tls_s !== '' && isFinite(Number(probe.tls_s))) ? Number(probe.tls_s) : 0;
					var pCode = (probe.code != null && probe.code !== '') ? String(probe.code) : '';
					var failText = '';
					if (probeState === 'error') {
						failText = (en ? 'Not direct' : '不可直连') + ' · ' + (probe.error || (en ? 'Probe failed' : '测试失败'));
					} else if (probe.error) {
						failText = (en ? 'Not direct' : '不可直连') + ' · ' + String(probe.error);
					} else if (pTls > 0 && (!pCode || pCode === '000')) {
						var tlsLbl = (Math.round(pTls * 10) / 10) + 's';
						failText = en ? ('TLS OK · ' + tlsLbl + ' · No HTTP') : ('TLS 已通 · ' + tlsLbl + ' · 无 HTTP');
					} else if (pCode && pCode !== '000') {
						failText = (en ? 'Not direct' : '不可直连') + ' · code=' + pCode;
					} else if (probe.grade && probe.grade !== 'fail') {
						failText = (en ? 'Not direct' : '不可直连') + ' · ' + String(probe.grade);
					} else {
						failText = (en ? 'Not direct' : '不可直连') + ' · ' + (en ? 'Timeout' : '超时');
					}
					var failTitle = failText + (probe.host ? (' · ' + probe.host) : '') + (pTls > 0 ? (' · tls=' + (Math.round(pTls * 100) / 100) + 's') : '') + (pCode ? (' · code=' + pCode) : '');
					probeHtml = '<span class="z-status is-danger is-xs" title="' + esc(failTitle) + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(failText) + '</span></span>';
					actsHtml = '<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico" data-ad-act="probe_one" data-ad-target="' + esc(domName) + '" title="' + esc(retestTip) + '" aria-label="' + esc(retestTip) + '"' + (!writable ? ' disabled' : '') + '>' + ACT_ICO_REFRESH + '</button>' +
						'<span class="zora-ad-split is-neutral">' +
						'<button type="button" class="btn-ghost is-xs" data-ad-act="ignore" data-ad-target="' + esc(domName) + '" title="' + esc(keepTip) + '">' + esc(en ? 'Keep Proxy' : '保持代理') + '</button>' +
						'<button type="button" class="btn-ghost is-xs zora-ad-split-chev" data-ad-route-menu="1" data-ad-target="' + esc(domName) + '" data-ad-route-fail="1" title="' + esc(routeTip) + '" aria-label="' + esc(routeTip) + '"' + (!writable ? ' disabled' : '') + '>' + ACT_ICO_CHEV_DOWN + '</button>' +
						'</span>';
				} else {
					actsHtml = '<button type="button" class="' + (isPri ? 'btn-tactile is-xs' : 'btn-ghost is-xs') + '" data-ad-act="probe_one" data-ad-target="' + esc(domName) + '" title="' + esc(writable ? probeTip : roTitle) + '"' + (!writable ? ' disabled' : '') + '>' + esc(en ? 'Direct Test' : '直连测试') + '</button>' +
						'<button type="button" class="btn-ghost is-xs" data-ad-route-menu="1" data-ad-target="' + esc(domName) + '" data-ad-route-fail="0" title="' + esc(routeTip) + '"' + (!writable ? ' disabled' : '') + '>' + esc(en ? 'Group' : '归组') + zicons.CHEV_DN + '</button>';
				}
				return '<div class="zora-ad-row"><div class="zora-ad-main"><span class="mono zora-ad-dom" title="' + esc(domName) + '">' + esc(domName) + '</span>' +
					'<div class="zora-ad-sub"><span class="zora-muted-note tabular zora-ad-meta">' + esc(metaBits) + '</span>' + probeHtml + '</div></div>' +
					'<div class="zora-ad-actions">' + actsHtml + '</div></div>';
			};

			var candHead = '<div class="zora-sec-head"><span class="zora-sec-title">' + esc(en ? 'Found' : '新发现') + '</span><span class="zora-sec-meta mono tabular">' + candidates.length + '</span></div>';
			var candHtml = '<div class="zora-ad-sec">' + candHead + (candidates.length
				? '<div class="zora-ad-list">' + candidates.slice(0, 30).map(function(c) {
					var pri = !!c.in_priority;
					var metaBits = fmtBytes(c.bytes || 0) + ' · ' + Number(c.hits || 1) + (en ? ' hits' : ' 次') + (pri ? (en ? ' · Queued' : ' · 待测速') : '');
					return renderAdRow(c.domain || '', metaBits, pri);
				}).join('') + '</div>'
				: emptyBox(en ? 'No fallback domains waiting for a direct test' : '暂无待检测的兜底域名')) + '</div>';

			var priTip = en
				? 'Tested first when seen in fallback, not already direct/excluded, out of cooldown, and idle — not guaranteed to run tonight'
				: '仅对已进入兜底记录、未在直连/排除名单、不在冷却期且无活跃连接的域名优先插队测速，并非今晚必测';
			var priOpen = !!(self._adFoldOpen && self._adFoldOpen.priorities);
			var priHtml = priorities.length
				? '<div class="zora-ad-pri-box zora-ad-pri-wrap">' +
					'<details class="zora-fold zora-ad-fold" data-ad-fold="priorities"' + (priOpen ? ' open' : '') + '>' +
						'<summary class="zora-fold-sum" title="' + esc(priTip) + '">' +
							'<span class="zora-fold-left"><span class="zora-fold-title">' + esc(en ? 'Test Queue' : '待测速名单') + '</span></span>' +
							'<span class="zora-fold-meta mono tabular"><span>' + priorities.length + '</span><span class="zora-fold-chev" aria-hidden="true">▸</span></span>' +
						'</summary>' +
						'<div class="zora-fold-body"><div class="zora-ad-list">' +
						priorities.slice(0, 70).map(function(p) {
							return renderAdRow(p, en ? 'Priority queue' : '优先插队', true);
						}).join('') + '</div></div>' +
					'</details></div>' : '';

			var statusBanner = '';
			if (failing) {
				var failHead = (en ? 'Check failed' : '检测失败') + (consec > 1 ? (en ? (' (' + consec + ' runs in a row)') : ('（连续 ' + consec + ' 次）')) : '');
				statusBanner = '<div class="z-banner is-danger" role="alert" style="margin-bottom:8px;"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body"><strong class="z-banner-title">' + esc(failHead) + '</strong>' + (errMsg ? ('<span class="mono" style="font-size:var(--fs-xs);color:var(--ink-primary);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;">' + esc(errMsg) + '</span>') : '') + '</div></div>';
			} else if (lastRun.status === 'no_candidates') {
				statusBanner = '<div class="z-banner is-ok is-inline" style="margin-bottom:8px;"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body"><span>' + esc(en ? 'No new domains found in last run; rules unchanged' : '上次无新发现域名，规则未变动') + '</span></div></div>';
			}
			var roBanner = '';
			if (!writable) {
				roBanner = renderDepGuideHtml('autodirect', adEffCaps, { compact: true });
			}
			return statusBanner + roBanner + summaryHtml + dryHtml + candHtml + priHtml;
		}, ['.zora-ad-dry-pre']);
		if (!patched) return;
		bindDepGuideActions(box);
		box.querySelectorAll('details[data-ad-fold]').forEach(function(det) {
			det.addEventListener('toggle', function() {
				var k = det.getAttribute('data-ad-fold');
				if (!k) return;
				self._adFoldOpen = self._adFoldOpen || {};
				self._adFoldOpen[k] = !!(det.open && !det.classList.contains('is-closing') && det._zoraDetState !== 'closing');
				if (window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(box);
			});
		});

		var bOpen = box.querySelector('[data-ad-dry-open]'), bClose = box.querySelector('[data-ad-dry-close]'), bRef = box.querySelector('[data-ad-dry-refresh]');
		if (bOpen) bOpen.addEventListener('click', function() { self._adDryOpen = true; self._adDryDismissed = false; self.updateAutoDirect(); });
		if (bClose) bClose.addEventListener('click', function() { self._adDryOpen = false; self._adDryPending = false; self._adDryDismissed = true; self.updateAutoDirect(); });
		if (bRef) bRef.addEventListener('click', function() {
			bRef.disabled = true;
			safeCall(zrpc.callAutoDirectView()).then(function(res) {
				if (res && res.success !== false) { self.data.autodirect = res; if (!(res.dry_run && res.dry_run.running)) self._adDryPending = false; self.updateAutoDirect(); }
			}).finally(function() { bRef.disabled = false; });
		});
		box.querySelectorAll('[data-ad-route-menu]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				if (btn.disabled) return;
				var tgt = btn.getAttribute('data-ad-target');
				var isFail = btn.getAttribute('data-ad-route-fail') === '1';
				if (tgt) self._openAdRouteMenu(btn, tgt, isFail);
			});
		});
		box.querySelectorAll('[data-ad-act]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-ad-act'), tgt = btn.getAttribute('data-ad-target');
				if (!act || !tgt) return;
				if (act === 'probe_one') {
					if (btn.disabled) return;
					self._adProbeState = self._adProbeState || {};
					self._adProbeState[tgt] = { state: 'probing' };
					self.updateAutoDirect();
					zrpc.callAutoDirectAct('probe_one', tgt).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || (en ? 'Probe failed' : '测试失败'));
						// zorad wraps probe payload under res.probe; fall back to res for direct shapes.
						var p = (res && res.probe && typeof res.probe === 'object') ? res.probe : res;
						var ok = !!(p && p.ok === true);
						self._adProbeState[tgt] = {
							state: ok ? 'ok' : 'fail',
							tls_s: p ? p.tls_s : null,
							code: p ? p.code : '',
							host: p ? p.host : '',
							grade: p ? p.grade : '',
							rule: p ? p.rule : '',
							error: p ? (p.error || '') : ''
						};
						self.updateAutoDirect();
					}).catch(function(err) {
						self._adProbeState[tgt] = { state: 'error', error: (err && err.message) ? err.message : '' };
						toast((en ? 'Direct test failed: ' : '直连测试失败: ') + ((err && err.message) || ''), 'danger');
						self.updateAutoDirect();
					});
					return;
				}
				var runAct = function() {
					btn.disabled = true;
					var adReq = act === 'add_member' ? zrpc.callAutoDirectAct('add_member', tgt) : zrpc.callAutoDirectAct(act, tgt);
					adReq.then(function(res) {
						if (res && res.success === false) throw new Error(res.error || (en ? 'Action failed' : '操作失败'));
						if (act === 'add_member') {
							toast(en ? ('Added direct: ' + tgt) : ('已加入直连: ' + tgt), 'ok');
							if (self._adProbeState) delete self._adProbeState[tgt];
						} else if (act === 'ignore') {
							toast(en ? ('Kept as proxy: ' + tgt) : ('已设为保持代理: ' + tgt), 'ok');
							if (self._adProbeState) delete self._adProbeState[tgt];
						} else {
							toast(act === 'unprioritize' ? (en ? ('Removed from test queue: ' + tgt) : ('已移出测速: ' + tgt)) : (en ? ('Updated: ' + tgt) : ('已更新: ' + tgt)), 'ok');
						}
						return safeCall(zrpc.callAutoDirectView());
					}).then(function(res) {
						if (res && res.success !== false) self.data.autodirect = res;
						self.updateAutoDirect();
					}).catch(function(err) { btn.disabled = false; toast((en ? 'Action failed: ' : '操作失败: ') + ((err && err.message) || ''), 'danger'); self.updateAutoDirect(); });
				};
				if (act === 'add_member' && btn.getAttribute('data-ad-force') === '1') {
					confirmDestructive({
						title: en ? 'Force Add Direct?' : '确认强制加入直连？',
						message: en
							? ('Direct probe did not pass for "' + tgt + '". Add it to AutoDirect anyway?')
							: ('「' + tgt + '」直连探测未通过，仍要手动加入直连分组吗？'),
						confirmText: en ? 'Add Direct' : '加入直连'
					}).then(function(ok) { if (ok) runAct(); });
					return;
				}
				runAct();
			});
		});
	},

	/* ======================================================================
	   4. LIVE FLOWS
	   ====================================================================== */
	refreshLiveFlows: function(silent, force, btn) {
		var self = this, seq = ++this._flowsSeq, startTs = Date.now();
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		var protoParam = (this.flowsProto && this.flowsProto !== 'all') ? this.flowsProto : '';
		return safeCall(zrpc.callLiveFlows('30', this.flowsMode || 'all', '', protoParam)).then(function(res) {
			if (seq !== self._flowsSeq) return;
			if (res && res.success !== false) { self.data.live_flows = res; self.updateLiveFlows(!!force); if (!silent) toast(zi18n.isEn() ? 'Flows refreshed' : '连接已刷新', 'ok'); }
		}).finally(function() { finishSpin(btn, startTs); });
	},

	tickLiveFlows: function(didSlow) {
		var self = this;
		if (didSlow && this.flowsMode === 'all' && this.flowsProto === 'all') return;
		if (document.hidden || this.flowsFrozen || this._lfLiveBusy) return;
		if (this.ov && (this.ov.surface !== 'dashboard' || this.ov.livePaused || !this.ov.isWidgetVisible('live_flows'))) return;
		var box = document.getElementById('zora-lf-body');
		if (!box || box.offsetParent === null) return;
		var card = box.closest ? box.closest('.bento-card') : null;
		if (card && (card.hidden || card.offsetParent === null)) return;
		if (dom && typeof dom.isElInView === 'function' && !dom.isElInView(box)) {
			this._deferInView('_lf', card, function() { self.tickLiveFlows(false); });
			return;
		}
		this._lfLiveBusy = true;
		Promise.resolve(this.refreshLiveFlows(true, false)).then(function() {
			self._lfLiveBusy = false;
		}).catch(function() {
			self._lfLiveBusy = false;
		});
	},

	updateLiveFlowsHeader: function() {
		var ov = this.ov, en = zi18n.isEn(), d = this.data.live_flows || {}, caps = ov.capabilities || {};
		var isDirectOnly = (d.mode === 'direct_only') || (caps.proxy_active === false);
		var modeEl = ov.byId('zora-lf-mode');
		if (modeEl) {
			var nextTone = isDirectOnly ? 'is-muted' : 'is-accent';
			var nextTxt = isDirectOnly ? (en ? 'Direct Only · Conntrack' : '纯直连 · Conntrack') : ((en ? 'Split · ' : '分流 · ') + (d.engine_label || caps.proxy_label || (en ? 'Proxy' : '代理')));
			setStatusBadge(modeEl, nextTone, nextTxt);
		}
		if (isDirectOnly && (this.flowsMode === 'proxy' || this.flowsMode === 'final')) this.flowsMode = 'all';
		var fltEl = ov.byId('zora-lf-filters');
		if (fltEl) {
			var self = this, fltLabels = { all: en ? 'All' : '全部', proxy: en ? 'Proxy' : '代理', direct: en ? 'Direct' : '直连', final: 'Final' };
			fltEl.querySelectorAll('[data-lf-filter]').forEach(function(b) {
				var k = b.getAttribute('data-lf-filter'), dis = isDirectOnly && (k === 'proxy' || k === 'final');
				if (fltLabels[k] && b.textContent !== fltLabels[k]) b.textContent = fltLabels[k];
				b.disabled = dis; b.title = dis ? (en ? 'No proxy engine detected' : '未检测到代理内核') : '';
				b.classList.toggle('is-active', self.flowsMode === k);
			});
		}
		var protoEl = ov.byId('zora-lf-proto');
		if (protoEl) {
			var curProto = this.flowsProto || 'all';
			if (protoEl.value !== curProto) protoEl.value = curProto;
			var protoAria = en ? 'Filter by protocol' : '按协议筛选';
			if (protoEl.getAttribute('aria-label') !== protoAria) protoEl.setAttribute('aria-label', protoAria);
			var protoLabels = { all: en ? 'All' : '全部', tcp: 'TCP', udp: 'UDP', quic: 'QUIC', icmp: 'ICMP', other: en ? 'Other' : '其他' };
			for (var pi = 0; pi < protoEl.options.length; pi++) {
				var pOpt = protoEl.options[pi], pLbl = protoLabels[pOpt.value];
				if (pLbl && pOpt.textContent !== pLbl) pOpt.textContent = pLbl;
			}
		}
		var rawQ = String(this.flowsQuery || ''), hasQ = !!rawQ.trim(), searchOpen = !!(this.flowsSearchOpen || hasQ);
		var sBtn = ov.byId('zora-lf-search-btn');
		if (sBtn) {
			sBtn.classList.toggle('is-active', searchOpen);
			sBtn.setAttribute('aria-expanded', searchOpen ? 'true' : 'false');
			var sTip = en ? 'Search active flows' : '筛选活跃连接';
			if (sBtn.title !== sTip) sBtn.title = sTip;
			if (sBtn.getAttribute('aria-label') !== sTip) sBtn.setAttribute('aria-label', sTip);
		}
		var sWrap = ov.byId('zora-lf-search-wrap');
		if (sWrap) {
			sWrap.classList.toggle('is-open', searchOpen);
			sWrap.setAttribute('aria-hidden', searchOpen ? 'false' : 'true');
			if (searchOpen) {
				sWrap.removeAttribute('inert');
				try { sWrap.inert = false; } catch (e) {}
			} else {
				sWrap.setAttribute('inert', '');
				try { sWrap.inert = true; } catch (e) {}
			}
		}
		var sInp = ov.byId('zora-lf-search');
		if (sInp) {
			if (document.activeElement !== sInp && sInp.value !== rawQ) sInp.value = rawQ;
			var sPh = en ? 'Filter domain / IP / port / client / app / node…' : '筛选域名 / IP / 端口 / 设备 / 应用 / 节点…';
			if (sInp.placeholder !== sPh) sInp.placeholder = sPh;
			var sAria = en ? 'Filter active flows' : '筛选活跃连接';
			if (sInp.getAttribute('aria-label') !== sAria) sInp.setAttribute('aria-label', sAria);
		}
		var sClr = ov.byId('zora-lf-search-clear');
		if (sClr) {
			sClr.hidden = !rawQ;
			var clrTip = en ? 'Clear search' : '清除搜索';
			if (sClr.title !== clrTip) sClr.title = clrTip;
			if (sClr.getAttribute('aria-label') !== clrTip) sClr.setAttribute('aria-label', clrTip);
		}
		syncFreezeBtn(ov.byId('zora-lf-freeze'), this.flowsFrozen, '_lfFreezeSig');
		var lfLogBtn = ov.byId('zora-lf-open-log');
		if (lfLogBtn) { var lfLbl = zi18n.t('logs.open_flow_log'); if (lfLogBtn.textContent !== lfLbl) lfLogBtn.textContent = lfLbl; }
	},

	updateLiveFlows: function(force) {
		var ov = this.ov, box = ov.byId('zora-lf-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en');
		this.updateLiveFlowsHeader();
		var d = this.data.live_flows;
		var sCnt = ov.byId('zora-lf-search-cnt');
		if (!d) {
			if (sCnt) sCnt.hidden = true;
			safeHtmlPatch(box, '_lfSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))) + cardLogLinkHtml('flows'); });
			return;
		}
		var self = this;
		var allFlows = Array.isArray(d.flows) ? d.flows : [];
		var qTokens = parseFlowQueryTokens(this.flowsQuery);
		var flows = qTokens.length ? allFlows.filter(function(f) { return matchLiveFlowQuery(f, qTokens, self); }) : allFlows;
		if (sCnt) {
			if (qTokens.length) {
				var cntTxt = flows.length + ' / ' + allFlows.length;
				if (sCnt.textContent !== cntTxt) sCnt.textContent = cntTxt;
				sCnt.hidden = false;
			} else {
				sCnt.hidden = true;
			}
		}
		if (!flows.length) {
			var emptyMsg = (qTokens.length && allFlows.length)
				? (en ? 'No matching active flows' : '没有匹配的活跃连接')
				: (en ? 'No active flows matching filter' : '当前筛选条件下暂无活跃连接');
			safeHtmlPatch(box, '_lfSig', 'empty:' + lang + ':' + this.flowsMode + ':' + (this.flowsProto || 'all') + ':' + qTokens.join('\x1f') + ':' + (allFlows.length ? 1 : 0), function() { return emptyBox(emptyMsg) + cardLogLinkHtml('flows'); });
			return;
		}

		var lfSig = lang + '|' + this.flowsMode + '|' + (this.flowsProto || 'all') + '|' + qTokens.join('\x1f') + '|' + flows.map(function(f) {
			var rk = f.is_final ? 'F' : (f.is_direct ? 'D' : ('P:' + (f.outbound || '') + ':' + (f.node || '')));
			var upBps = Number(f.up_bps) || 0, dnBps = Number(f.dn_bps) || 0;
			return [f.src_ip || '', f.src_port || 0, f.dev_name || '', f.ingress || '', f.ingress_tag || '', f.dst_ip || '', f.dst_port || 0, f.dst_geo || '', f.domain || '', f.network || '', f.app || '', f.app_class || f.class || '', rk, f.bytes || 0, f.dn || 0, f.up || 0, dnBps, upBps].join('~');
		}).join('|');

		var patched = safeHtmlPatch(box, '_lfSig', lfSig, function() {
			return '<div class="zora-lf-list">' + flows.map(function(f, idx) {
				var devLabel = stripEmoji(f.dev_name) || f.src_ip || '-', dom = f.domain || '', dstAddr = (f.dst_ip || '-') + (f.dst_port ? (':' + f.dst_port) : ''), dstGeo = self.formatGeoFlag(f.dst_geo, f.dst_cc || f.cc), dstGeoHtml = self.formatGeoHtml(f.dst_geo, f.dst_cc || f.cc);
				var upBps = Number(f.up_bps) || 0, dnBps = Number(f.dn_bps) || 0, liveBps = upBps + dnBps;
				var routeStatusCls = f.is_final ? 'is-warn' : (f.is_direct ? 'is-ok' : 'is-accent');
				var routeText = f.is_final ? 'Final' : (f.is_direct ? (en ? 'Direct' : '直连') : ([stripEmoji(f.outbound), stripEmoji(f.node)].filter(Boolean).join(' · ') || (en ? 'Proxy' : '代理')));
				var rawApp = f.app || '', appName = stripEmoji(rawApp) || rawApp || '', hasFlowApp = !!(rawApp && rawApp !== '未识别' && rawApp !== 'Unclassified');
				var clsTip = hasFlowApp ? L('改归类：重新指定所属应用（最高优先级覆盖）', 'Reclassify: assign to another app (highest-priority override)') : L('归类：手动标记所属应用（最高优先级）', 'Classify: tag domain/IP to an app (highest priority)');
				var appLabel = hasFlowApp ? appName : (en ? 'Unclassified' : '未识别');
				var appAria = hasFlowApp ? L('改归类 ' + appName, 'Reclassify ' + appName) : L('归类 未识别连接', 'Classify unclassified flow');
				var appInner = (hasFlowApp ? (zicons.appBadgeHTML(rawApp, f.app_class || f.class || '', 16, 'is-micro') + '<span class="zora-lf-app-lbl">' + esc(appName) + '</span>') : ('<span class="zora-lf-app-lbl">' + esc(appLabel) + '</span>')) + '<span class="zora-lf-app-cue" aria-hidden="true">' + zicons.CHEV_DN + '</span>';
				var appEl = '<button type="button" class="zora-lf-app zora-lf-app-btn' + (hasFlowApp ? '' : ' is-unclassified') + '" data-lf-classify="' + idx + '" title="' + esc(clsTip) + '" aria-label="' + esc(appAria) + '">' + appInner + '</button>';
				var liveTip = liveBps > 0 ? (en ? ('Live: ↓ ' + fmtRate(dnBps) + ' · ↑ ' + fmtRate(upBps)) : ('实时: ↓ ' + fmtRate(dnBps) + ' · ↑ ' + fmtRate(upBps))) : '';
				var bytesTip = (dom && f.dst_ip ? (dstAddr + ' · ') : '') + (dstGeo ? (dstGeo + ' · ') : '') + (liveTip ? (liveTip + ' · ') : '') + fmtBytes(f.bytes || 0) + (en ? (' (↓' + fmtBytes(f.dn || 0) + ' / ↑' + fmtBytes(f.up || 0) + ')') : (' (下' + fmtBytes(f.dn || 0) + ' / 上' + fmtBytes(f.up || 0) + ')'));
				var liveDotEl = liveBps > 0 ? '<span class="zora-lf-live-dot" aria-hidden="true"></span>' : '';
				var rateParts = [];
				if (dnBps > 0) rateParts.push('<span class="zora-dir-dn">' + zicons.ARROW_DN + ' ' + esc(fmtRate(dnBps)) + '</span>');
				if (upBps > 0) rateParts.push('<span class="zora-dir-up">' + zicons.ARROW_UP + ' ' + esc(fmtRate(upBps)) + '</span>');
				var rateEl = rateParts.length ? ('<span class="zora-lf-rate tabular" data-tip="' + esc(liveTip) + '">' + rateParts.join('') + '</span>') : '';
				var rawProto = String(f.network || 'tcp').trim().toLowerCase() || 'tcp';
				var isQuic = (rawProto === 'udp' && Number(f.dst_port) === 443);
				var proto = isQuic ? 'QUIC' : rawProto.toUpperCase();
				var protoCls = isQuic ? 'is-quic' : (rawProto === 'udp' ? 'is-udp' : (rawProto === 'tcp' ? 'is-tcp' : 'is-other'));
				var protoTitle = isQuic ? ' title="QUIC (UDP/443)"' : '';

				return '<div class="zora-lf-row' + (liveBps > 0 ? ' is-active-rate' : '') + '"><div class="zora-lf-line1">' +
					liveDotEl +
					'<span class="zora-lf-dev" title="' + esc(f.src_ip + ':' + (f.src_port || 0)) + '"><span class="zora-lf-dev-lbl">' + esc(devLabel) + '</span>' + ingressTagHtml(f) + '</span>' +
					'<span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span>' +
					'<span class="zora-lf-target mono" title="' + esc((dom ? (dom + ' (' + dstAddr + ')') : dstAddr) + (dstGeo ? (' · ' + dstGeo) : '')) + '">' + esc(dom || dstAddr) + '</span>' + appEl + '</div>' +
					'<div class="zora-lf-line2" style="flex-wrap:nowrap;gap:6px;min-width:0;">' +
						'<div class="zora-lf-meta tabular" style="flex-wrap:nowrap;overflow:hidden;min-width:0;gap:5px;white-space:nowrap;">' +
							'<span class="zora-proto-tag ' + protoCls + ' mono"' + protoTitle + '>' + esc(proto) + '</span><span style="opacity:0.35;flex-shrink:0;">·</span>' +
							'<span class="z-status ' + routeStatusCls + '" style="min-width:0;max-width:100%;" title="' + esc(routeText) + '"><span class="z-status-dot" aria-hidden="true"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(routeText) + '</span></span>' +
							(dstGeo ? ('<span style="opacity:0.35;flex-shrink:0;">·</span><span class="zora-lf-geo zora-muted-note" style="font-size:inherit;" title="' + esc(dstGeo) + '">' + dstGeoHtml + '</span>') : '') +
							'<span style="opacity:0.35;flex-shrink:0;">·</span><span class="mono zora-muted-note tabular" style="flex-shrink:0;" title="' + esc(bytesTip) + '">' + fmtBytes(f.bytes || 0) + '</span></div>' +
						rateEl +
						/* space #13: native compact icon actions replace the old overflow menu */
						'<div class="zora-lf-acts" style="flex-shrink:0;">' +
							'<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico" data-lf-blockdom="' + idx + '"' + (!dom ? (' disabled aria-label="' + esc(L('屏蔽域名（纯 IP 连接不可用）', 'Block host (unavailable for pure IP flow)')) + '" title="' + (en ? 'Pure IP flow — no hostname to block' : '纯 IP 连接，无域名可屏蔽') + '"') : (' aria-label="' + esc(L('屏蔽域名 ', 'Block host ') + dom) + '" title="' + (en ? 'Add hostname to Dnsmasq blocklist (undo in Settings → Guard → Domains)' : '将该域名加入 Dnsmasq 拦截表（可在 设置 → 防护 → 域名拦截 中取消）') + '"')) + '>' + ACT_ICO_BLOCK_HOST + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico is-danger-txt" data-lf-blockip="' + idx + '"' + (!f.dst_ip ? (' disabled aria-label="' + esc(L('封禁 IP（无目标 IP）', 'Block IP (no destination IP)')) + '" title="' + (en ? 'No destination IP' : '无目标 IP') + '"') : (' aria-label="' + esc(L('封禁 IP ', 'Block IP ') + f.dst_ip) + '" title="' + (en ? 'Block destination IP in nftables (undo in Settings → Guard)' : '在 nftables 中封禁该目标 IP（可在 设置 → 防护 中解封）') + '"')) + '>' + ACT_ICO_BLOCK_IP + '</button>' +
						'</div></div></div>';
			}).join('') + '</div>' + cardLogLinkHtml('flows');
		});
		if (!patched) return;

		box.querySelectorAll('[data-lf-classify]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) { if (ev) ev.stopPropagation(); var f = flows[Number(btn.getAttribute('data-lf-classify'))]; if (f) self.openClassifyModal(f, (f.app && f.app !== '未识别' && f.app !== 'Unclassified') ? { currentApp: f.app } : null); });
		});
		box.querySelectorAll('[data-lf-blockdom]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-blockdom'))]; if (!f || !f.domain) return;
				var domName = f.domain;
				btn.disabled = true;
				zrpc.callDomainAdd(domName).then(function() {
					toast(en ? ('Blocked domain ' + domName) : ('已屏蔽域名 ' + domName), 'ok', {
						actionLabel: en ? 'Undo' : '撤销',
						onAction: function() {
							return zrpc.callDomainDel(domName).then(function() {
								btn.disabled = false;
								toast(en ? ('Unblocked ' + domName) : ('已撤销屏蔽 ' + domName), 'ok');
								self.refreshDnsRadar(true);
							}).catch(function(err) {
								btn.disabled = false;
								toast((en ? 'Undo unblock failed: ' : '撤销屏蔽失败: ') + ((err && err.message) || ''), 'danger');
							});
						}
					});
					self.refreshDnsRadar(true);
				}).catch(function(err) { btn.disabled = false; toast((en ? 'Block domain failed: ' : '屏蔽域名失败: ') + (err.message || ''), 'danger'); });
			});
		});
		box.querySelectorAll('[data-lf-blockip]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-blockip'))]; if (!f || !f.dst_ip) return;
				var dstIp = f.dst_ip;
				confirmDestructive({
					title: L('确认封禁目标 IP', 'Confirm IP Block'),
					message: L('确认在 nftables 中封禁目标 IP ' + dstIp + ' 吗？封禁后该地址的外网连接将被阻断。', 'Block destination IP ' + dstIp + ' in nftables? Connections to this IP will be dropped.'),
					confirmText: L('封禁 IP', 'Block IP')
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					zrpc.callIpAdd(dstIp, 'liveflow:' + (f.domain || dstIp), 'manual', '1', '').then(function() {
						toast(en ? ('Blocked IP ' + dstIp) : ('已封禁 IP ' + dstIp), 'ok', {
							actionLabel: en ? 'Undo' : '撤销',
							onAction: function() {
								return zrpc.callIpDel(dstIp).then(function() {
									btn.disabled = false;
									toast(en ? ('Unblocked IP ' + dstIp) : ('已撤销封禁 ' + dstIp), 'ok');
								}).catch(function(err) {
									btn.disabled = false;
									toast((en ? 'Undo unblock IP failed: ' : '撤销封禁失败: ') + ((err && err.message) || ''), 'danger');
								});
							}
						});
					}).catch(function(err) { btn.disabled = false; toast((en ? 'Block IP failed: ' : '封禁 IP 失败: ') + (err.message || ''), 'danger'); });
				});
			});
		});
	},

	mountClassifyModal: function() {
		var old = document.getElementById('zora-classify-modal'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var modal = E('div', { 'class': 'glass-modal glass-overlay-panel', id: 'zora-classify-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': en ? 'Classify flow signature' : '收录流量特征到应用库' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [E('div', { 'class': 'zora-overlay-title', id: 'zora-cls-title' }, en ? 'Classify Flow' : '归类连接特征'), E('div', { 'class': 'zora-overlay-sub mono', id: 'zora-cls-sub' }, '-')]),
				E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-cls-close', click: function() { self.closeClassifyModal(); } }, zi18n.t('common.close'))
			]),
			E('div', { id: 'zora-cls-body', style: 'display:flex;flex-direction:column;gap:12px;' })
		]);
		(document.getElementById('zora-overlays-root') || document.body).appendChild(modal);
		this.classifyModalEl = modal;
	},

	openClassifyModal: function(flow, opts) {
		if (!this.classifyModalEl || !flow) return;
		opts = opts || {}; var keepInspector = !!opts.keepInspector;
		this._classifyKeepInspector = keepInspector;
		if (!keepInspector && window.ZoraShell) window.ZoraShell.closeOverlays();
		this._classifyTarget = flow;
		var self = this, en = zi18n.isEn(), curApp = String(opts.currentApp || '').trim(), curAppDisp = stripEmoji(curApp) || curApp;
		var hasCurrentApp = !!(curApp && curApp !== '未识别' && curApp !== 'Unclassified');

		var titleEl = document.getElementById('zora-cls-title'), closeEl = document.getElementById('zora-cls-close');
		if (titleEl) titleEl.textContent = en ? 'Classify Flow' : '归类连接特征';
		if (closeEl) closeEl.textContent = zi18n.t('common.close');

		var sub = document.getElementById('zora-cls-sub'), body = document.getElementById('zora-cls-body');
		var dom = flow.domain || '', dstIp = flow.dst_ip || '', proto = String(flow.network || 'tcp').toLowerCase(), dport = flow.dst_port ? String(flow.dst_port) : '';
		var prefillTarget = dom || dstIp || '', genericPorts = { '80': true, '443': true, '8080': true, '8443': true, '53': true };
		var prefillPort = (dom || (isIpOrCidr(prefillTarget) && genericPorts[dport])) ? '' : dport;
		sub.textContent = (dom || (dstIp + (dport ? (':' + dport) : ''))) + (dport ? (' (' + proto.toUpperCase() + ')') : '') + (hasCurrentApp ? (' · ' + (en ? ('Currently: ' + curAppDisp) : ('当前归属：' + curAppDisp))) : '');
		body.innerHTML = emptyBox(esc(zi18n.t('common.loading')));
		openOverlayPanel(this.classifyModalEl);

		safeCall(zrpc.callAppList()).then(function(res) {
			var apps = (res && Array.isArray(res.apps)) ? res.apps : []; self.ov.appList = apps;
			var indexed = [], byLc = {};
			apps.forEach(function(a) {
				var rawName = String(a && a.name || '').trim(); if (!rawName) return;
				var disp = stripEmoji(rawName) || rawName, cls = String(a.class || 'other');
				var item = { name: rawName, disp: disp, lc: rawName.toLowerCase(), dispLc: disp.toLowerCase(), cls: cls, clsLc: cls.toLowerCase(), curated: !!a.curated, custom: !!a.custom, bytes: Number(a.bytes) || 0 };
				indexed.push(item); if (!byLc[item.lc]) byLc[item.lc] = item; if (!byLc[item.dispLc]) byLc[item.dispLc] = item;
			});
			var defaultTop = indexed.slice().sort(function(a, b) {
				return ((b.curated ? 2 : (b.custom ? 1 : 0)) - (a.curated ? 2 : (a.custom ? 1 : 0))) || ((b.bytes > 0 ? 1 : 0) - (a.bytes > 0 ? 1 : 0)) || (b.bytes - a.bytes) || (a.dispLc < b.dispLc ? -1 : (a.dispLc > b.dispLc ? 1 : 0));
			}).slice(0, 30);

			body.innerHTML =
				'<div class="zora-field"><span class="zora-cls-field-head"><label for="zora-cls-app">' + (en ? 'Target Application (AppID)' : '选择或新建归属应用（AppID 数据库）') + '</label><span class="z-tag is-mono" id="zora-cls-app-state"></span></span>' +
					'<div class="zora-cls-combo" id="zora-cls-combo"><div class="zora-cls-combo-box"><span class="zora-cls-combo-ico" aria-hidden="true">' + SVG_SEARCH + '</span>' +
					'<input type="text" class="zora-input zora-cls-combo-input" id="zora-cls-app" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="zora-cls-app-list" placeholder="' + (en ? 'Search 1,400+ apps or type a new name…' : '搜索 1400+ 应用或直接输入新应用名…') + '">' +
					'<button type="button" class="zora-cls-combo-clear" id="zora-cls-app-clear" hidden aria-label="' + (en ? 'Clear search' : '清空输入') + '">' + SVG_CLEAR + '</button></div>' +
					'<div class="zora-cls-combo-list" id="zora-cls-app-list" role="listbox" hidden></div></div></div>' +
				'<div class="zora-form-grid-2-1" style="align-items:end;">' +
					'<label class="zora-field"><span style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px;"><span>' + (en ? 'Target (Domain or IP / CIDR)' : '匹配目标 (域名或 IP / CIDR)') + '</span><span class="z-tag" id="zora-cls-kind"></span></span>' +
					'<input type="text" class="zora-input mono" id="zora-cls-target" value="' + esc(prefillTarget) + '" placeholder="e.g. apple.com / 114.94.64.6 / 114.94.64.0/24"></label>' +
					'<label class="zora-field"><span style="display:flex;align-items:center;min-height:22px;">' + (en ? 'Port (optional)' : '端口 (可选)') + '</span><input type="text" class="zora-input mono" id="zora-cls-port" value="' + esc(prefillPort) + '" placeholder="' + (en ? 'Any port' : '留空全端口') + '"></label></div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span class="zora-muted-note">' +
					(hasCurrentApp ? (en ? ('Re-classifying from "' + esc(curAppDisp) + '" — saves as a highest-priority manual override') : ('将从「' + esc(curAppDisp) + '」重新归类 — 作为最高优先级手动规则覆盖内置/订阅匹配'))
						: (en ? 'Manual classification saves as a highest-priority override (or type a new name)' : '手动归类将作为最高优先级规则覆盖内置/订阅匹配，也可输入新名称创建')) +
					'</span><button type="button" class="btn-tactile is-primary" id="zora-cls-save" disabled>' + (en ? 'Add Signature' : '加入特征库') + '</button></div>';

			var appInp = document.getElementById('zora-cls-app'), clearBtn = document.getElementById('zora-cls-app-clear'), listEl = document.getElementById('zora-cls-app-list');
			var appStateEl = document.getElementById('zora-cls-app-state'), targetInp = document.getElementById('zora-cls-target'), kindEl = document.getElementById('zora-cls-kind');
			var portInp = document.getElementById('zora-cls-port'), saveBtn = document.getElementById('zora-cls-save');
			var isOpen = false, activeIdx = -1, currentItems = [], closeTimer = null;

			function findExactApp(raw) { var k = String(raw || '').trim().toLowerCase(); return k ? (byLc[k] || null) : null; }
			function isValidNewAppName(raw) { var s = String(raw || '').trim(); return s.length > 0 && s.length <= 64 && !/[\x00-\x1f";{}]/.test(s); }
			function updateAppState() {
				var raw = appInp ? appInp.value.trim() : '', exact = findExactApp(raw), valid = !!exact || isValidNewAppName(raw);
				if (clearBtn) clearBtn.hidden = !raw;
				if (saveBtn) saveBtn.disabled = !raw || !valid;
				if (!appStateEl) return;
				if (!raw) { appStateEl.className = 'z-tag is-mono'; appStateEl.textContent = indexed.length + (en ? ' apps' : ' 个应用'); }
				else if (exact) { setStatusBadge(appStateEl, 'is-ok', (exact.curated ? (en ? 'Preset · ' : '精选 · ') : '') + exact.cls); }
				else if (valid) { setStatusBadge(appStateEl, 'is-accent', en ? 'New App' : '新建应用'); }
				else { setStatusBadge(appStateEl, 'is-danger', en ? 'Invalid Name' : '名称无效'); }
			}
			function rankQuery(raw) {
				var q = String(raw || '').trim(), ql = q.toLowerCase();
				if (!ql) {
					var items = defaultTop.map(function(a) { return { kind: 'app', name: a.name, item: a }; });
					return { items: items, metaText: en ? ('Curated presets · Top ' + items.length + ' of ' + indexed.length) : ('精选应用 · 显示前 ' + items.length + ' / 共 ' + indexed.length) };
				}
				var matched = [];
				for (var i = 0; i < indexed.length; i++) {
					var a = indexed[i], tier = (a.lc === ql || a.dispLc === ql) ? 0 : ((a.lc.indexOf(ql) === 0 || a.dispLc.indexOf(ql) === 0) ? 1 : ((a.lc.indexOf(ql) !== -1 || a.dispLc.indexOf(ql) !== -1) ? 2 : (a.clsLc.indexOf(ql) !== -1 ? 3 : -1)));
					if (tier !== -1) matched.push({ tier: tier, item: a });
				}
				matched.sort(function(x, y) {
					return (x.tier - y.tier) || ((y.item.curated ? 2 : (y.item.custom ? 1 : 0)) - (x.item.curated ? 2 : (x.item.custom ? 1 : 0))) || (x.item.disp.length - y.item.disp.length) || (y.item.bytes - x.item.bytes) || (x.item.dispLc < y.item.dispLc ? -1 : (x.item.dispLc > y.item.dispLc ? 1 : 0));
				});
				var out = matched.slice(0, 30).map(function(m) { return { kind: 'app', name: m.item.name, item: m.item }; });
				if (!(matched.length > 0 && matched[0].tier === 0) && isValidNewAppName(q)) out.push({ kind: 'create', name: q });
				return { items: out, metaText: en ? ('Matched ' + matched.length + ' / ' + indexed.length + (matched.length > 30 ? ' (top 30)' : '')) : ('匹配 ' + matched.length + ' / ' + indexed.length + (matched.length > 30 ? '（显示前 30）' : '')) };
			}
			function closeList() {
				isOpen = false; activeIdx = -1;
				if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
				if (listEl) {
					listEl.classList.remove('is-open');
					if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) listEl.hidden = true;
					else if (!listEl.hidden) closeTimer = setTimeout(function() { closeTimer = null; if (!isOpen && listEl) listEl.hidden = true; }, 150);
				}
				if (appInp) { appInp.setAttribute('aria-expanded', 'false'); appInp.removeAttribute('aria-activedescendant'); }
			}
			function setActive(idx) {
				if (!listEl || !currentItems.length) { activeIdx = -1; if (appInp) appInp.removeAttribute('aria-activedescendant'); return; }
				activeIdx = Math.max(0, Math.min(currentItems.length - 1, idx));
				var optsEl = listEl.querySelectorAll('.zora-cls-combo-opt');
				for (var i = 0; i < optsEl.length; i++) {
					var on = i === activeIdx; optsEl[i].classList.toggle('is-active', on); optsEl[i].setAttribute('aria-selected', on ? 'true' : 'false');
					if (on) { if (appInp) appInp.setAttribute('aria-activedescendant', optsEl[i].id); if (optsEl[i].scrollIntoView) optsEl[i].scrollIntoView({ block: 'nearest' }); }
				}
			}
			function renderList(shouldOpen) {
				if (!listEl || !appInp) return;
				var ranked = rankQuery(appInp.value); currentItems = ranked.items; activeIdx = currentItems.length ? 0 : -1;
				var rowsHtml = '<div class="zora-cls-combo-meta tabular">' + esc(ranked.metaText) + '</div>';
				if (!currentItems.length) rowsHtml += '<div class="zora-cls-combo-empty">' + (en ? 'No matching applications' : '无匹配应用') + '</div>';
				else {
					rowsHtml += '<div class="zora-cls-combo-items">' + currentItems.map(function(entry, i) {
						var isAct = i === activeIdx;
						if (entry.kind === 'create') {
							return '<div class="zora-cls-combo-create-wrap' + (i > 0 ? ' has-sep' : '') + '"><button type="button" class="zora-cls-combo-opt is-create' + (isAct ? ' is-active' : '') + '" id="zora-cls-opt-' + i + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-cls-idx="' + i + '"><span class="zora-cls-opt-name">' + SVG_PLUS + '<span>' + (en ? ('Create "' + esc(entry.name) + '"') : ('新建应用 "' + esc(entry.name) + '"')) + '</span></span><span class="zora-cls-combo-tags"><span class="z-tag">' + (en ? 'New' : '自定义') + '</span></span></button></div>';
						}
						var a = entry.item, isCur = hasCurrentApp && (a.name === curApp || a.disp === curAppDisp);
						var badgeHtml = a.curated ? '<span class="z-tag">' + (en ? 'Preset' : '精选') + '</span>' : (a.custom ? '<span class="z-tag">' + (en ? 'Custom' : '自定义') + '</span>' : '');
						return '<button type="button" class="zora-cls-combo-opt' + (isAct ? ' is-active' : '') + '" id="zora-cls-opt-' + i + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-cls-idx="' + i + '"><span class="zora-cls-opt-name">' + esc(a.disp) + '</span><span class="zora-cls-combo-tags">' + (isCur ? '<span class="z-status is-ok"><span class="z-status-dot" aria-hidden="true"></span><span>' + (en ? 'Current' : '当前') + '</span></span>' : '') + badgeHtml + '<span class="zora-cls-tag-cls mono">' + esc(a.cls) + '</span></span></button>';
					}).join('') + '</div>';
				}
				listEl.innerHTML = rowsHtml;
				if (shouldOpen) {
					var wasOpen = isOpen && !listEl.hidden && listEl.classList.contains('is-open'); isOpen = true;
					if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
					listEl.hidden = false; if (!wasOpen) void listEl.offsetWidth;
					listEl.classList.add('is-open'); appInp.setAttribute('aria-expanded', 'true');
					if (activeIdx >= 0) appInp.setAttribute('aria-activedescendant', 'zora-cls-opt-' + activeIdx); else appInp.removeAttribute('aria-activedescendant');
				}
			}
			function selectItem(idx) {
				var entry = currentItems[idx]; if (!entry || !appInp) return;
				appInp.value = entry.kind === 'app' ? entry.item.disp : entry.name; updateAppState(); closeList();
			}
			function updateKindBadge(val) {
				if (!kindEl) return; var v = String(val || '').trim();
				if (!v) { kindEl.className = 'z-tag'; kindEl.textContent = en ? 'Auto-detect' : '自动识别'; }
				else { setStatusBadge(kindEl, isIpOrCidr(v) ? 'is-accent' : 'is-ok', isIpOrCidr(v) ? (en ? 'IP / CIDR' : '纯 IP / CIDR') : (en ? 'Domain' : '域名匹配')); }
			}

			updateAppState(); updateKindBadge(prefillTarget);
			if (targetInp) targetInp.addEventListener('input', function() { updateKindBadge(targetInp.value); });
			if (listEl) {
				listEl.addEventListener('mousedown', function(ev) { ev.preventDefault(); });
				listEl.addEventListener('click', function(ev) { var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cls-idx]') : null; if (btn) selectItem(Number(btn.getAttribute('data-cls-idx'))); });
			}
			if (clearBtn) {
				clearBtn.addEventListener('mousedown', function(ev) { ev.preventDefault(); });
				clearBtn.addEventListener('click', function() { if (appInp) { appInp.value = ''; appInp.focus(); } updateAppState(); renderList(true); });
			}
			if (appInp) {
				appInp.addEventListener('focus', function() { renderList(true); });
				appInp.addEventListener('click', function() { if (!isOpen) renderList(true); });
				appInp.addEventListener('input', function() { updateAppState(); renderList(true); });
				appInp.addEventListener('blur', closeList);
				appInp.addEventListener('keydown', function(ev) {
					if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
						ev.preventDefault();
						if (!isOpen) renderList(true);
						else if (currentItems.length) setActive((activeIdx + (ev.key === 'ArrowDown' ? 1 : -1) + currentItems.length) % currentItems.length);
					} else if (ev.key === 'Enter' && isOpen && activeIdx >= 0 && currentItems[activeIdx]) { ev.preventDefault(); selectItem(activeIdx); }
					else if (ev.key === 'Escape' && isOpen) { ev.preventDefault(); ev.stopPropagation(); closeList(); }
				});
				setTimeout(function() { if (self.classifyModalEl && self.classifyModalEl.classList.contains('is-open') && document.body.contains(appInp)) appInp.focus(); }, 40);
			}
			if (saveBtn) saveBtn.addEventListener('click', function() {
				var rawApp = appInp ? appInp.value.trim() : '', targetVal = targetInp ? targetInp.value.trim() : '', pVal = portInp ? portInp.value.trim() : '';
				if (!rawApp) { toast(en ? 'Select or type an application name' : '请选择或输入目标应用', 'warn'); if (appInp) appInp.focus(); return; }
				var exact = findExactApp(rawApp);
				if (!exact && !isValidNewAppName(rawApp)) { toast(en ? 'Invalid app name (max 64 chars, no quotes or braces)' : '应用名称无效（最多 64 字符且不能含引号或括号）', 'warn'); if (appInp) appInp.focus(); return; }
				if (!targetVal && !pVal) { toast(en ? 'Enter a domain, IP/CIDR, or port' : '请至少填写域名、IP/CIDR 或端口', 'warn'); return; }
				var appName = exact ? exact.name : rawApp, targetIsIp = targetVal ? isIpOrCidr(targetVal) : false;
				saveBtn.disabled = true;
				zrpc.callSigAdd(appName, pVal ? proto : '', pVal, (!targetIsIp && targetVal) ? targetVal : '', targetIsIp ? targetVal : '').then(function(r) {
					var disp = stripEmoji((r && r.name) || appName) || appName;
					toast((r && r.created) ? (en ? ('Created "' + disp + '" and added signature') : ('已新建应用「' + disp + '」并收录特征')) : (en ? ('Added signature to ' + disp) : ('已将特征收录至 ' + disp)), 'ok');
					self.closeClassifyModal(); self.refreshLiveFlows(true);
					if (typeof opts.onSaved === 'function') try { opts.onSaved(r, appName); } catch (e) {}
				}).catch(function(err) { saveBtn.disabled = false; toast((en ? 'Save failed: ' : '收录失败: ') + (err.message || ''), 'danger'); });
			});
		});
	},

	/* ======================================================================
	   5. DOMAINS & PASSIVE DNS LEARNING
	   ====================================================================== */
	updateDnsRadarHeader: function() {
		var fBtn = this.ov.byId('zora-dr-freeze');
		if (fBtn) { fBtn.style.display = ''; syncFreezeBtn(fBtn, this.dnsFrozen, '_drFreezeSig'); }
		var logBtn = this.ov.byId('zora-dr-open-log');
		if (logBtn) { var lbl = zi18n.t('logs.open_dns_log'); if (logBtn.textContent !== lbl) logBtn.textContent = lbl; }
		/* space #5: reflect DNSSEC + passive DNS learning state in the header pill tooltip */
		var pill = this.ov.byId('zora-dr-health-pill'), pLbl = this.ov.byId('zora-dr-health-lbl'), d = this.data.dns_radar, en = zi18n.isEn();
		if (pill && pLbl) {
			if (!d) {
				pill.className = 'z-status is-muted';
				if (pill.style && pill.style.color) pill.style.color = '';
				if (pLbl.textContent !== 'DNSSEC') pLbl.textContent = 'DNSSEC';
				var loadTip = en ? 'Loading DNS security & passive learning status' : '正在读取 DNS 防护与被动学习状态';
				dom.setTitleIf(pill, loadTip); pill.setAttribute('data-tip', loadTip); pill.setAttribute('aria-label', loadTip);
			} else {
				var dnssecOk = !!d.dnssec_proxy, learnOk = !!d.dns_learn_active;
				var dnssecTxt = dnssecOk ? (en ? 'DNSSEC Proxy: Enabled' : 'DNSSEC 透传：已启用') : (en ? 'DNSSEC Proxy: Off' : 'DNSSEC 透传：未启用');
				var learnTxt = learnOk ? (en ? ('DNS Learn ' + Number(d.learned_count || 0) + ' IPs') : ('DNS 学习 ' + Number(d.learned_count || 0) + ' IP')) : (en ? ('DNS Learn ' + (d.dns_learn_reason || 'Off')) : ('DNS 学习 ' + (d.dns_learn_reason || '未启用')));
				var shortTxt = (dnssecOk ? 'DNSSEC' : (en ? 'DNSSEC Off' : 'DNSSEC 未开')) + ' · ' + (learnOk ? (en ? ('Learn ' + Number(d.learned_count || 0)) : ('学习 ' + Number(d.learned_count || 0))) : (en ? 'Learn Off' : '学习 未开'));
				pill.className = 'z-status ' + ((dnssecOk && learnOk) ? 'is-ok' : 'is-warn');
				if (pill.style && pill.style.color) pill.style.color = '';
				if (pLbl.textContent !== shortTxt) pLbl.textContent = shortTxt;
				var fullTip = dnssecTxt + ' · ' + learnTxt;
				dom.setTitleIf(pill, fullTip); pill.setAttribute('data-tip', fullTip); pill.setAttribute('aria-label', fullTip);
			}
		}
	},

	refreshDnsRadar: function(quiet, refBtn) {
		if (this._dnsInFlight) return Promise.resolve();
		this._dnsInFlight = true; if (refBtn) refBtn.classList.add('is-spinning');
		var self = this, rng = this.dnsRange || '24h';
		return safeCall(zrpc.callDnsRadar(rng)).then(function(res) {
			if (res && res.success !== false && (self.dnsRange || '24h') === rng) { self.data.dns_radar = res; self.updateDnsRadar(); }
		}).catch(function(err) {
			if (!quiet) toast((zi18n.isEn() ? 'Refresh failed: ' : '刷新失败: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() { self._dnsInFlight = false; if (refBtn) refBtn.classList.remove('is-spinning'); });
	},

	syncDnsLiveTimer: function() {
		var self = this, wantMs = getDnsPollMs();
		var shouldRun = (wantMs > 0 && !this.dnsFrozen && this.ov && this.ov.isWidgetVisible('dns_radar'));
		var clearT = function() { if (self._dnsLiveTimer) { clearInterval(self._dnsLiveTimer); self._dnsLiveTimer = null; self._dnsLiveIntervalMs = 0; } };
		if (!shouldRun) { clearT(); this._clearInView('_dr'); return; }
		if (this._dnsLiveTimer && this._dnsLiveIntervalMs === wantMs) return;
		clearT(); this._dnsLiveIntervalMs = wantMs;
		this._dnsLiveTimer = setInterval(function() {
			var box = document.getElementById('zora-dr-body');
			if (!box) { clearT(); self._clearInView('_dr'); return; }
			var ov = self.ov;
			if (!document.hidden && !self.dnsFrozen && ov && ov.surface === 'dashboard' && !ov.livePaused && ov.isWidgetVisible('dns_radar')) {
				if (dom && typeof dom.isElInView === 'function' && !dom.isElInView(box)) {
					var card = box.closest ? box.closest('.bento-card') : null;
					self._deferInView('_dr', card, function() {
						var curOv = self.ov;
						if (!document.hidden && !self.dnsFrozen && curOv && curOv.surface === 'dashboard' && !curOv.livePaused && curOv.isWidgetVisible('dns_radar')) {
							self.refreshDnsRadar(true);
						}
					});
					return;
				}
				self.refreshDnsRadar(true);
			}
		}, wantMs);
	},

	updateDnsRadar: function() {
		var ov = this.ov, box = ov.byId('zora-dr-body'); if (!box) return;
		this.updateDnsRadarHeader(); this.syncDnsLiveTimer();
		var lang = zi18n.getLang(), en = (lang === 'en'), d = this.data.dns_radar, self2 = this;
		var tabsEl = ov.byId('zora-dr-tabs');
		if (tabsEl) {
			var tabLabels = { samples: en ? 'DNS Samples' : '学习样本', hits: en ? 'Blocked Hits' : '拦截排行' };
			tabsEl.querySelectorAll('[data-dr-tab]').forEach(function(b) {
				var k = b.getAttribute('data-dr-tab');
				if (tabLabels[k] && b.textContent !== tabLabels[k]) b.textContent = tabLabels[k];
				b.classList.toggle('is-active', k === self2.dnsTab);
			});
		}
		if (!d) { safeHtmlPatch(box, '_drSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))) + cardLogLinkHtml('dns'); }); return; }

		var samples = Array.isArray(d.samples) ? d.samples : [], hits = Array.isArray(d.hits) ? d.hits : [];
		var topDomains = Array.isArray(d.top_domains) ? d.top_domains : [], topClients = Array.isArray(d.top_clients) ? d.top_clients : [];
		var series = Array.isArray(d.series) ? d.series : [], curRange = d.range || this.dnsRange || '24h', retDays = Number(d.retention_days || 30);
		var selfTab = this.dnsTab, selfHitsView = this.dnsHitsView || 'top';

		var fmtRuleBadge = function(item) {
			var src = item.source || 'manual', by = String(item.blocked_by || '').trim(), rule = String(item.rule || item.domain || '').trim();
			var isSuffix = (rule && item.domain && rule !== item.domain);
			var label = src === 'feed' ? ((en ? 'Feed: ' : '订阅: ') + (by || (item.feed ? ('#' + item.feed) : 'List')))
				: (src === 'removed' ? (en ? 'Removed' : '规则已移除') : (by && by !== 'manual' ? ((en ? 'Manual: ' : '手动: ') + by.replace(/^manual:\s*/, '')) : (en ? 'Manual' : '手动规则')));
			var tip = label + (isSuffix ? (en ? (' (suffix match: ' + rule + ')') : ('（泛子域命中: ' + rule + '）')) : (item.mode === 'hosts' ? (en ? ' (exact hosts)' : '（精确 hosts）') : ''));
			return '<span class="z-tag zora-dr-badge" title="' + esc(tip) + '">' + esc(label) + (isSuffix ? ' *' : '') + '</span>';
		};
		var fmtBucketTime = function(ts) {
			var dt = new Date((Number(ts) || 0) * 1000);
			if (curRange === '1h' || curRange === '24h') return pad2(dt.getHours()) + ':' + pad2(dt.getMinutes());
			return pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()) + (curRange === '7d' ? (' ' + pad2(dt.getHours()) + ':00') : '');
		};
		var bindToggleLog = function(btn, on) {
			if (!btn) return;
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callDomainToggleLog(on ? '1' : '0').then(function() {
					toast(on ? (en ? 'Enabled Dnsmasq block hit stats' : '已开启 Dnsmasq 拦截命中统计') : (en ? 'Disabled Dnsmasq query log (zero I/O)' : '已关闭 Dnsmasq 查询日志（零 I/O 模式）'), 'ok');
					return self2.refreshDnsRadar(false);
				}).catch(function(err) { btn.disabled = false; toast((on ? (en ? 'Enable failed: ' : '开启失败: ') : (en ? 'Disable failed: ' : '关闭失败: ')) + (err.message || ''), 'danger'); });
			});
		};
		var bindDrActionHandlers = function(root) {
			root.querySelectorAll('[data-dr-block]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var dom = btn.getAttribute('data-dr-block'); if (!dom) return; btn.disabled = true;
					zrpc.callDomainAdd(dom).then(function() { toast((en ? 'Blocked domain ' : '已拦截域名 ') + dom, 'ok'); return self2.refreshDnsRadar(false); })
						.catch(function(err) { btn.disabled = false; toast((en ? 'Block domain failed: ' : '拦截域名失败: ') + (err.message || ''), 'danger'); });
				});
			});
			root.querySelectorAll('[data-dr-allow]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var dom = btn.getAttribute('data-dr-allow'); if (!dom) return; btn.disabled = true;
					zrpc.callDomainAllow(dom, 'unblocked from hits').then(function() { toast(zi18n.t('dom.toast_allowed', { domain: dom }), 'ok'); return self2.refreshDnsRadar(false); })
						.catch(function(err) { btn.disabled = false; toast(zi18n.t('dom.toast_allow_failed', { msg: (err && err.message) || '' }), 'danger'); });
				});
			});
			bindToggleLog(root.querySelector('#zora-dr-log-on'), true);
			bindToggleLog(root.querySelector('#zora-dr-log-off'), false);
		};

		/* Keep segmented controls and sub-containers mounted separately in Hits mode so the sliding .seg-thumb and trend bar chart never flicker or reset during 3s refreshes. */
		if (selfTab === 'hits' && d.feature_enabled !== false && d.domain_log) {
			var rangeItems = [
				{ k: '1h', l: en ? '1h' : '1小时' },
				{ k: '24h', l: en ? '24h' : '24小时' },
				{ k: '7d', l: en ? '7d' : '7天' },
				{ k: '30d', l: en ? '30d' : '30天' },
				{ k: 'all', l: en ? 'All' : '全部' }
			];
			var viewItems = [
				{ k: 'top', l: en ? 'Top' : '排行' },
				{ k: 'log', l: en ? 'Log' : '明细' }
			];
			if (!box.querySelector('#zora-dr-controls') || !box.querySelector('#zora-dr-meta')) {
				box._drSig = '';
				box.innerHTML = '<div id="zora-dr-controls" class="zora-dr-controls"><div class="seg-control zora-mini-seg" id="zora-dr-range-seg">' +
					rangeItems.map(function(r) {
						return '<button type="button" class="seg-btn' + (curRange === r.k ? ' is-active' : '') + '" data-dr-range="' + r.k + '">' + esc(r.l) + '</button>';
					}).join('') + '</div><div class="zora-dr-controls-right"><div class="seg-control zora-mini-seg" id="zora-dr-view-seg">' +
					viewItems.map(function(v) {
						return '<button type="button" class="seg-btn' + (selfHitsView === v.k ? ' is-active' : '') + '" data-dr-view="' + v.k + '">' + esc(v.l) + '</button>';
					}).join('') + '</div></div></div><div id="zora-dr-panel"><div id="zora-dr-meta"></div><div id="zora-dr-trend"></div><div id="zora-dr-list"></div><div id="zora-dr-clients"></div>' + cardLogLinkHtml('dns') + '</div>';
				box.querySelectorAll('[data-dr-range]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var rng = btn.getAttribute('data-dr-range') || '24h'; if (self2.dnsRange === rng) return;
						self2.dnsRange = rng; box.querySelectorAll('[data-dr-range]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-dr-range') === rng); });
						self2.refreshDnsRadar(false);
					});
				});
				box.querySelectorAll('[data-dr-view]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var vw = btn.getAttribute('data-dr-view') || 'top'; self2.dnsHitsView = vw;
						box.querySelectorAll('[data-dr-view]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-dr-view') === vw); });
						self2.updateDnsRadar();
					});
				});
			} else {
				var activeRng = this.dnsRange || curRange;
				var rangeLblMap = {}, viewLblMap = {};
				rangeItems.forEach(function(r) { rangeLblMap[r.k] = r.l; });
				viewItems.forEach(function(v) { viewLblMap[v.k] = v.l; });
				box.querySelectorAll('[data-dr-range]').forEach(function(b) {
					var rk = b.getAttribute('data-dr-range');
					if (rangeLblMap[rk] && b.textContent !== rangeLblMap[rk]) b.textContent = rangeLblMap[rk];
					b.classList.toggle('is-active', rk === activeRng);
				});
				box.querySelectorAll('[data-dr-view]').forEach(function(b) {
					var vk = b.getAttribute('data-dr-view');
					if (viewLblMap[vk] && b.textContent !== viewLblMap[vk]) b.textContent = viewLblMap[vk];
					b.classList.toggle('is-active', vk === selfHitsView);
				});
			}

			var metaEl = box.querySelector('#zora-dr-meta');
			var trendEl = box.querySelector('#zora-dr-trend');
			var listEl = box.querySelector('#zora-dr-list');
			var clientsEl = box.querySelector('#zora-dr-clients');
			if (!metaEl || !trendEl || !listEl || !clientsEl) return;

			var dnsSec = getDnsPollSecSafe();
			var metaSig = [lang, this.dnsFrozen ? 1 : 0, dnsSec, Number(d.hit_count || hits.length), retDays].join('|');
			var metaPatched = safeHtmlPatch(metaEl, '_drMetaSig', metaSig, function() {
				var cadenceTxt = self2.dnsFrozen
					? (en ? 'paused' : '已暂停')
					: (dnsSec > 0 ? (en ? ('live ' + dnsSec + 's') : ('实时 ' + dnsSec + 's')) : (en ? 'manual' : '手动'));
				var metaDotColor = self2.dnsFrozen ? 'var(--warn)' : (dnsSec > 0 ? 'var(--ok)' : 'var(--ink-muted)');
				return '<div class="zora-dr-meta tabular"><span class="zora-dr-meta-left">' +
					'<span class="zora-status-dot" style="background:' + metaDotColor + ';"></span>' +
					'<span>' + esc(en ? (Number(d.hit_count || hits.length) + ' hits · ' + cadenceTxt + ' · saved ' + retDays + 'd') : ('命中 ' + Number(d.hit_count || hits.length) + ' 次 · ' + cadenceTxt + ' · 持久化 ' + retDays + ' 天')) + '</span></span>' +
					'<button type="button" class="zora-dr-log-off" id="zora-dr-log-off" title="' + esc(en ? 'Disable Dnsmasq query log stats (zero extra I/O)' : '关闭 Dnsmasq 查询日志统计（零额外 I/O）') + '">' + esc(en ? 'Disable stats' : '关闭统计') + '</button></div>';
			});
			if (metaPatched) bindToggleLog(metaEl.querySelector('#zora-dr-log-off'), false);

			var trendSig = [lang, curRange, series.map(function(b) { return Number(b.ts || 0) + ':' + Number(b.count || 0); }).join('.')].join('|');
			if (trendEl._drTrendSig !== trendSig) {
				var maxBar = 1; series.forEach(function(b) { if (Number(b.count || 0) > maxBar) maxBar = Number(b.count || 0); });
				var existingBars = series.length ? trendEl.querySelectorAll('.zora-dr-bar') : null;
				var axisSpans = series.length >= 3 ? trendEl.querySelectorAll('.zora-dr-axis > span') : null;
				var canPatchBarsInPlace = !!(existingBars && existingBars.length === series.length && (series.length < 3 || (axisSpans && axisSpans.length === 3)));
				if (canPatchBarsInPlace) {
					for (var bi = 0; bi < series.length; bi++) {
						var bc = Number(series[bi].count || 0), barEl = existingBars[bi];
						barEl.classList.toggle('is-hit', bc > 0);
						barEl.style.height = (bc > 0 ? Math.max(12, Math.round((bc / maxBar) * 100)) : 5) + '%';
						dom.setTitleIf(barEl, fmtBucketTime(series[bi].ts) + ' · ' + bc + (en ? ' hits' : ' 次拦截'));
					}
					if (series.length >= 3 && axisSpans && axisSpans.length === 3) {
						var ax0 = fmtBucketTime(series[0].ts), ax1 = fmtBucketTime(series[Math.floor(series.length / 2)].ts), ax2 = fmtBucketTime(series[series.length - 1].ts);
						if (axisSpans[0].textContent !== ax0) axisSpans[0].textContent = ax0;
						if (axisSpans[1].textContent !== ax1) axisSpans[1].textContent = ax1;
						if (axisSpans[2].textContent !== ax2) axisSpans[2].textContent = ax2;
					}
					trendEl._drTrendSig = trendSig;
				} else {
					safeHtmlPatch(trendEl, '_drTrendSig', trendSig, function() {
						if (!series.length) return '';
						var axisHtml = series.length >= 3 ? ('<div class="zora-dr-axis mono tabular"><span>' + esc(fmtBucketTime(series[0].ts)) + '</span><span>' + esc(fmtBucketTime(series[Math.floor(series.length / 2)].ts)) + '</span><span>' + esc(fmtBucketTime(series[series.length - 1].ts)) + '</span></div>') : '';
						return '<div class="zora-dr-trend-wrap"><div class="zora-dr-trend">' + series.map(function(b) {
							var c = Number(b.count || 0);
							return '<span class="zora-dr-bar' + (c > 0 ? ' is-hit' : '') + '" title="' + esc(fmtBucketTime(b.ts) + ' · ' + c + (en ? ' hits' : ' 次拦截')) + '" style="height:' + (c > 0 ? Math.max(12, Math.round((c / maxBar) * 100)) : 5) + '%;"></span>';
						}).join('') + '</div>' + axisHtml + '</div>';
					});
				}
			}

			var domRank = topDomains.length ? topDomains.slice(0, 15) : (function() {
				var dc = {};
				hits.forEach(function(h) {
					if (!h || !h.domain) return;
					if (!dc[h.domain]) dc[h.domain] = { domain: h.domain, count: 0, rule: h.rule || h.domain, source: h.source || 'manual', blocked_by: h.blocked_by || '', mode: h.mode || '' };
					dc[h.domain].count += 1;
				});
				return Object.keys(dc).map(function(k) { return dc[k]; }).sort(function(a, b) { return b.count - a.count; }).slice(0, 15);
			})();

			var collapsedHits = [];
			if (selfHitsView === 'log') {
				for (var hi = 0; hi < hits.length; hi++) {
					var h0 = hits[hi];
					if (!h0) continue;
					var hDom = String(h0.domain || ''), hIp = String(h0.ip || '');
					var prevHit = collapsedHits.length ? collapsedHits[collapsedHits.length - 1] : null;
					if (prevHit && prevHit.domain === hDom && prevHit.ip === hIp) {
						prevHit._repeat += 1;
						if (Number(h0.ts || 0) > Number(prevHit.ts || 0)) prevHit.ts = h0.ts;
					} else {
						if (collapsedHits.length >= 25) break;
						collapsedHits.push(Object.assign({}, h0, { domain: hDom, ip: hIp, _repeat: 1 }));
					}
				}
			}

			var listSig = selfHitsView === 'log'
				? [lang, curRange, 'log', collapsedHits.map(function(h) { return (h.ts || 0) + '~' + h.domain + '~' + h.ip + '~' + (h.name || '') + '~' + (h.blocked_by || '') + '~' + (h.rule || '') + '~' + (h.source || '') + '~' + h._repeat; }).join(',')].join('|')
				: [lang, curRange, 'top', domRank.map(function(it) { return it.domain + '~' + it.count + '~' + (it.blocked_by || '') + '~' + (it.rule || '') + '~' + (it.source || ''); }).join(',')].join('|');

			var listPatched = safeHtmlPatch(listEl, '_drListSig', listSig, function() {
				var allowBtn = function(dom) { var lbl = zi18n.t('dom.allow_title', { domain: dom }); return '<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico is-ok-txt" data-dr-allow="' + esc(dom) + '" style="flex-shrink:0;" title="' + esc(lbl) + '" aria-label="' + esc(lbl) + '">' + ACT_ICO_CHECK + '</button>'; };
				return (selfHitsView === 'log')
					? (collapsedHits.length ? '<div class="zora-dr-list">' + collapsedHits.map(function(h) {
						var dt = new Date((Number(h.ts) || 0) * 1000), cliLbl = stripEmoji(h.name) || h.ip || '-';
						var tsTxt = (curRange === '1h' || curRange === '24h') ? (pad2(dt.getHours()) + ':' + pad2(dt.getMinutes()) + ':' + pad2(dt.getSeconds())) : (pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()) + ' ' + pad2(dt.getHours()) + ':' + pad2(dt.getMinutes()));
						var repHtml = h._repeat > 1 ? ('<span class="zora-dr-repeat mono tabular" title="' + esc(en ? (h._repeat + ' consecutive hits') : ('连续命中 ' + h._repeat + ' 次')) + '">&times;' + h._repeat + '</span>') : '';
						return '<div class="zora-dr-row zora-dr-log-row"><div class="zora-dr-log-main"><span class="zora-audit-time mono tabular">' + esc(tsTxt) + '</span><span class="mono zora-dr-host" title="' + esc((h.domain || '') + ' ← ' + cliLbl + ' (' + (h.ip || '') + ')') + '">' + esc(h.domain || '-') + '</span>' + repHtml + '</div><div class="zora-dr-log-meta">' + fmtRuleBadge(h) + '<span class="zora-dr-cli mono" title="' + esc(cliLbl + ' (' + (h.ip || '') + ')') + '">' + esc(cliLbl) + '</span>' + allowBtn(h.domain || '') + '</div></div>';
					}).join('') + '</div>' : emptyBox(en ? 'No blocked hits in this window' : '当前时间窗口内暂无拦截明细'))
					: (domRank.length ? '<div class="zora-dr-list">' + domRank.map(function(item) {
						return '<div class="zora-dr-row"><span class="mono zora-dr-host" title="' + esc(item.domain + (item.rule && item.rule !== item.domain ? ('\nrule: ' + item.rule) : '')) + '">' + esc(item.domain) + '</span>' + fmtRuleBadge(item) + '<span class="z-tag is-mono" style="flex-shrink:0;">' + esc(item.count + (en ? ' hits' : ' 次')) + '</span>' + allowBtn(item.domain) + '</div>';
					}).join('') + '</div>' : emptyBox(en ? 'Query log enabled; no blocklist hits in this window' : '已开启日志，当前窗口暂无黑名单域名命中'));
			});
			if (listPatched) bindDrActionHandlers(listEl);

			var clientsSig = [lang, topClients.slice(0, 6).map(function(c) { return (c.name || c.ip || '') + '~' + Number(c.count || 0); }).join(',')].join('|');
			safeHtmlPatch(clientsEl, '_drClientsSig', clientsSig, function() {
				return topClients.length ? ('<div style="margin-top:8px;"><div class="zora-field-label">' + (en ? 'Top Blocked Clients' : '高频拦截终端') + '</div><div class="zora-chip-list">' + topClients.slice(0, 6).map(function(c) { return '<span class="z-tag is-mono">' + esc(stripEmoji(c.name) || c.ip || '-') + ' · ' + Number(c.count || 0) + '</span>'; }).join('') + '</div></div>') : '';
			});
			return;
		}

		var drCaps = (this.ov && this.ov.capabilities) || {};
		var drDepSt = getDepStatus('dns_learn', drCaps);
		var drFeatOff = !!(drCaps.features && drCaps.features.dns_learn === false);
		var drSig = [
			lang, selfTab, d.feature_enabled === false ? 0 : 1, d.dnssec_proxy ? 1 : 0, d.dns_learn_active ? 1 : 0,
			drDepSt.status, drFeatOff ? 1 : 0, Number(d.learned_count || 0), d.domain_log ? 1 : 0,
			samples.map(function(s) { return (s.host || '') + '~' + (s.ip || '') + '~' + (s.geo || '') + '~' + (s.app || '') + '~' + (s.class || '') + '~' + fmtClockShort(s.ts); }).join(',')
		].join('|');

		var patched = safeHtmlPatch(box, '_drSig', drSig, function() {
			/* space #5: status strip removed from body; header pill carries DNSSEC/learn state */
			var bodyHtml;
			if (selfTab === 'samples') {
				if (!samples.length) {
					if (d.dns_learn_active) {
						bodyHtml = emptyBox(esc(en ? 'No passive DNS samples yet (waiting for domestic CDN lookups)' : '暂无被动 DNS 学习样本（等待国内 CDN 解析）'));
					} else if (drFeatOff && drDepSt.status === 'running') {
						bodyHtml = emptyBox(esc(en ? 'Passive DNS learning is disabled in System → Modules.' : '被动 DNS 学习已在「系统 → 功能模块」中停用'));
					} else {
						var dlEffCaps = (drCaps.deps && drCaps.deps.dns_learn && drDepSt.status !== 'running')
							? drCaps
							: Object.assign({}, drCaps, { dns_learn: false, ebpf: { active: false }, dns_learn_reason: d.dns_learn_reason || drCaps.dns_learn_reason || '' });
						bodyHtml = '<div class="zora-dr-dep-slot">' + renderDepGuideHtml('dns_learn', dlEffCaps, { compact: true }) + '</div>';
					}
				} else {
					bodyHtml = '<div class="zora-dr-list">' + samples.map(function(s) {
						var appLabel = stripEmoji(s.app) || s.app || '', host = String(s.host || '').trim(), geo = self2.formatGeoFlag(s.geo, s.cc), geoHtml = self2.formatGeoHtml(s.geo, s.cc);
						return '<div class="zora-dr-row"><span class="mono zora-dr-host" title="' + esc(host) + '">' + esc(host || '-') + '</span><span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span><span class="mono zora-dr-ip"' + (geo ? (' title="' + esc((s.ip || '-') + ' · ' + geo) + '"') : '') + '>' + esc(s.ip || '-') + '</span>' +
							(geo ? '<span class="zora-muted-note" style="font-size:var(--fs-xs);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px;min-width:0;" title="' + esc(geo) + '">' + geoHtml + '</span>' : '') +
							(appLabel ? ('<span class="z-tag is-app" title="' + esc(appLabel) + '">' + zicons.appBadgeHTML(appLabel, String(s.class || ''), 13, 'is-micro') + '<span class="z-tag-lbl">' + esc(appLabel) + '</span></span>') : '') +
							'<span class="zora-audit-time mono tabular">' + fmtClockShort(s.ts) + '</span>' +
							(host ? (function() { var lbl = en ? ('Block ' + host) : ('拦截域名 ' + host); return '<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico is-danger-txt" data-dr-block="' + esc(host) + '" style="flex-shrink:0;" title="' + esc(lbl) + '" aria-label="' + esc(lbl) + '">' + ACT_ICO_BAN + '</button>'; })() : '') + '</div>';
					}).join('') + '</div>';
				}
			} else if (d.feature_enabled === false) {
				bodyHtml = emptyBox(esc(en ? 'DNS Radar module is disabled in System → Modules.' : 'DNS 命中雷达已在「系统 → 功能模块」中停用'));
			} else {
				bodyHtml = '<div class="zora-dr-off-box"><div class="zora-muted-note">' + (en ? 'Dnsmasq query log disabled (zero extra I/O)' : '未开启 Dnsmasq 查询日志（零额外 I/O 模式）') + '</div><button type="button" class="btn-tactile" id="zora-dr-log-on">' + (en ? 'Enable Hit Stats' : '开启拦截统计') + '</button></div>';
			}
			return bodyHtml + cardLogLinkHtml('dns');
		});
		if (patched) {
			bindDrActionHandlers(box);
			bindDepGuideActions(box);
		}
	},

	/* ======================================================================
	   7. DEVICE GROUPS
	   ====================================================================== */
	refreshGroupsCurfew: function() {
		var self = this;
		return Promise.all([safeCall(zrpc.callGroupList()), safeCall(zrpc.callPortList()), safeCall(zrpc.callPortPresets()), safeCall(zrpc.callSchedList())]).then(function(res) {
			var schedRules = (res[3] && Array.isArray(res[3].rules)) ? res[3].rules : [];
			self._schedProfiles = filterSchedTemplates(schedRules);
			self.data.groups_curfew = { groups: (res[0] && res[0].groups) || [], ports: (res[1] && res[1].rules) || [], presets: (res[2] && res[2].presets) || [], schedules: schedRules };
			self.updateGroupsCurfew();
		});
	},

	runGroupCurfew: function(btn, gid, minsStr) {
		var self = this, en = zi18n.isEn();
		var groups = (this.data.groups_curfew && Array.isArray(this.data.groups_curfew.groups)) ? this.data.groups_curfew.groups : [];
		var grp = groups.find(function(x) { return String(x.id) === String(gid); }) || {};
		var grpName = stripEmoji(grp.name) || grp.name || L('当前分组', 'this group');
		var devCnt = Array.isArray(grp.macs) ? grp.macs.length : 0;
		var normMins = (minsStr === null || minsStr === undefined) ? '' : String(minsStr);
		var isPerm = normMins === '0';
		var durLabel = normMins === '60' ? zi18n.t('gc.pop_1h')
			: (normMins === '' ? zi18n.t('gc.pop_until_8') : (normMins + 'm'));
		var runCurfew = function() {
			if (btn) btn.disabled = true;
			zrpc.callCurfew(gid, normMins).then(function(res) {
				var cnt = (res && res.blocked) || 0;
				if (isPerm) toast(en ? ('Group permanently blocked (' + cnt + ' devices)') : ('已对分组永久断网 (' + cnt + ' 台)'), 'warn');
				else toast(zi18n.t('gc.toast_timed', { count: cnt, dur: durLabel }), 'warn');
				return self.ov.fetchAllDashboardData(true);
			}).then(function() { self.ov.updateAllWidgets(true); if (btn) btn.disabled = false; })
			.catch(function(err) { if (btn) btn.disabled = false; toast((en ? 'Block failed: ' : '断网执行失败: ') + ((err && err.message) || ''), 'danger'); });
		};
		if (String(minsStr) === '0') {
			confirmDestructive({
				title: L('确认永久断网', 'Confirm Permanent Block'),
				message: L('确认永久断开「' + grpName + '」组内 ' + devCnt + ' 台设备的外网吗？需要手动解除才会恢复。', 'Permanently disconnect WAN internet for ' + devCnt + ' device(s) in "' + grpName + '"? You must release manually to restore.'),
				confirmText: L('永久断网', 'Block Forever')
			}).then(function(ok) { if (ok) runCurfew(); });
		} else {
			runCurfew();
		}
	},

	runGroupSnooze: function(btn, gid, mins) {
		var self = this, en = zi18n.isEn();
		var mNum = Math.max(0, Number(mins) || 0);
		if (btn) btn.disabled = true;
		zrpc.callCurfewSnooze(String(gid), String(mNum)).then(function() {
			if (mNum > 0) toast(zi18n.t('gc.toast_snooze', { min: mNum }), 'ok');
			else toast(zi18n.t('gc.toast_resumed'), 'warn');
			return self.ov.fetchAllDashboardData(true);
		}).then(function() { self.ov.updateAllWidgets(true); if (btn) btn.disabled = false; })
		.catch(function(err) { if (btn) btn.disabled = false; toast((en ? 'Snooze failed: ' : '操作失败: ') + ((err && err.message) || ''), 'danger'); });
	},

	updateGroupsCurfew: function() {
		var ov = this.ov, box = ov.byId('zora-gc-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en'), self = this;
		var addBtn = ov.byId('zora-gc-add-btn');
		if (addBtn && (addBtn._gcLang !== lang || !addBtn.childNodes.length)) {
			var addLbl = en ? 'New Group' : '新建分组';
			addBtn.innerHTML = SVG_PLUS; addBtn.title = addLbl; addBtn.setAttribute('aria-label', addLbl); addBtn._gcLang = lang;
		}
		var gcSetBtn = ov.byId('zora-gc-settings');
		if (gcSetBtn && (gcSetBtn._gcLang !== lang || !gcSetBtn.childNodes.length)) {
			var gcSetLbl = L('防护与宵禁设置', 'Guard & Curfew Settings');
			gcSetBtn.innerHTML = SVG_GEAR; gcSetBtn.title = gcSetLbl; gcSetBtn.setAttribute('aria-label', gcSetLbl); gcSetBtn._gcLang = lang;
		}
		var d = this.data.groups_curfew;
		if (!d) { safeHtmlPatch(box, '_gcSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }

		if (Array.isArray(d.schedules)) this._schedProfiles = filterSchedTemplates(d.schedules);
		else if (this._schedProfiles === null && !this._schedFetching) {
			this._schedFetching = true;
			safeCall(zrpc.callSchedList()).then(function(res) {
				self._schedFetching = false;
				var rules = (res && Array.isArray(res.rules)) ? res.rules : [];
				self._schedProfiles = filterSchedTemplates(rules);
				if (self.data.groups_curfew) self.data.groups_curfew.schedules = rules;
				self.updateGroupsCurfew();
			});
		}

		if (Array.isArray(d.policies)) this._curfewPolicies = d.policies;
		else if (this._curfewPolicies === undefined && !this._polFetching && zrpc.callPolicyList) {
			this._polFetching = true;
			safeCall(zrpc.callPolicyList()).then(function(res) {
				self._polFetching = false;
				var pols = (res && Array.isArray(res.policies)) ? res.policies : [];
				self._curfewPolicies = pols;
				if (self.data.groups_curfew) self.data.groups_curfew.policies = pols;
				self.updateGroupsCurfew();
			});
		}
		var schedProfiles = Array.isArray(this._schedProfiles) ? this._schedProfiles : [], schedById = {};
		schedProfiles.forEach(function(r) { if (r && r.id != null) schedById[Number(r.id)] = r; });
		var curfewPolicies = Array.isArray(this._curfewPolicies) ? this._curfewPolicies : [];

		var groups = Array.isArray(d.groups) ? d.groups : [];
		if (!groups.length) {
			if (safeHtmlPatch(box, '_gcSig', 'empty:' + lang, function() {
				return '<div class="zora-empty" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;"><div class="zora-muted-note">' + (en ? 'No device groups yet (e.g. Kids, IoT, Living Room)' : '尚未创建设备分组（如：儿童设备、IoT、客厅影音）') + '</div><button type="button" class="btn-ghost is-sm is-bare is-accent-txt" id="zora-gc-create-first">' + (en ? 'Create a group' : '立即创建分组') + '</button></div>';
			})) {
				var firstBtn = ov.byId('zora-gc-create-first');
				if (firstBtn) firstBtn.addEventListener('click', function() { self.openGroupDrawer(null); });
			}
			return;
		}

		var invByMac = {}, nowSec = Math.floor(Date.now() / 1000);
		(ov.devInv || []).forEach(function(dv) { if (dv && dv.mac) invByMac[String(dv.mac).toLowerCase()] = dv; });

		var groupStates = groups.map(function(g) {
			var macs = Array.isArray(g.macs) ? g.macs : [], blockedMacs = [], maxRemMin = 0, permCount = 0, timedCount = 0;
			macs.forEach(function(m) {
				var dv = invByMac[String(m).toLowerCase()];
				if (!dv || !dv.blocked) return;
				blockedMacs.push(m);
				var until = dv.blocked_until ? Number(dv.blocked_until) : 0;
				if (!until || until <= 0) permCount++;
				else { timedCount++; if (until > nowSec) { var rem = Math.max(1, Math.ceil((until - nowSec) / 60)); if (rem > maxRemMin) maxRemMin = rem; } }
			});
			var gScheds = Array.isArray(g.schedules) ? g.schedules.map(Number).filter(function(n) { return isFinite(n) && n > 0; }) : [];
			var gRules = Array.isArray(g.rules) ? g.rules : [];
			var boundProfiles = [], activeSchedIds = [], boundSeen = {};
			var addBoundSched = function(sid) {
				if (!sid || boundSeen[sid]) return;
				var sp = schedById[sid];
				if (sp) { boundSeen[sid] = true; boundProfiles.push(sp); if (sp.active) activeSchedIds.push(sid); }
			};
			gScheds.forEach(addBoundSched);
			gRules.forEach(function(r) {
				if (r && r.when === 'schedule' && Number(r.schedule_id) > 0) addBoundSched(Number(r.schedule_id));
			});
			var snoozeRem = Number(g.snooze_remaining_min) > 0
				? Math.ceil(Number(g.snooze_remaining_min))
				: ((Number(g.curfew_snooze_until) > nowSec) ? Math.max(1, Math.ceil((Number(g.curfew_snooze_until) - nowSec) / 60)) : 0);
			var softLim = (g.soft_limit && typeof g.soft_limit === 'object') ? g.soft_limit : null;
			var effSl = (g.effective_soft_limit && typeof g.effective_soft_limit === 'object') ? g.effective_soft_limit : null;
			var softMode = (softLim && softLim.mode) ? String(softLim.mode) : 'off';
			var softActive = !!g.soft_limit_active;
			var softDown = (effSl && Number(effSl.down_mbps) > 0) ? Number(effSl.down_mbps)
				: (softLim && Number(softLim.down_mbps) > 0 ? Number(softLim.down_mbps) : 0);
			var effApps = Array.isArray(g.effective_blocked_apps) ? g.effective_blocked_apps.filter(Boolean) : null;
			var blockedApps = effApps ? effApps : (Array.isArray(g.blocked_apps) ? g.blocked_apps.filter(Boolean) : []);
			var appMode = g.app_block_mode || 'off';
			var appActive = !!g.app_block_active && blockedApps.length > 0;
			var lanIsoMode = g.lan_isolate_mode || 'off';
			var lanIsoActive = (g.effective_lan_isolate !== undefined && g.effective_lan_isolate !== null)
				? !!g.effective_lan_isolate
				: ((g.lan_isolate_active !== undefined && g.lan_isolate_active !== null) ? !!g.lan_isolate_active : (lanIsoMode === 'always'));
			var blockMode = (g.block_mode === 'always' || g.block_mode === 'scheduled' || g.block_mode === 'off') ? g.block_mode : 'off';
			var schedBlockActive = (g.schedule_block_active !== undefined && g.schedule_block_active !== null) ? !!g.schedule_block_active : (activeSchedIds.length > 0 || !!g.schedule_active);
			var policyBlockActive = !!g.policy_block_active;
			var gPolicyIds = Array.isArray(g.policy_ids) ? g.policy_ids.map(Number).filter(function(n) { return isFinite(n) && n > 0; }) : [];
			var effScope = g.effective_block_scope || (g.policy && g.policy.scope) || 'wan_only';
			var activeRuleCnt = gRules.filter(function(r) {
				if (!r) return false;
				if (r.when === 'timed') return Number(r.until) > nowSec;
				if (r.when === 'schedule') { var sp = schedById[Number(r.schedule_id)]; return !!(sp && sp.active); }
				return true;
			}).length;
			var gRulesSig = gRules.map(function(r) { return [r.id, r.policy_id, r.when, r.schedule_id, r.until, r.active ? 1 : 0].join('.'); }).join(',');
			var autoEnroll = !!g.auto_enroll_unknown;
			return {
				g: g, macs: macs, blockedMacs: blockedMacs, total: macs.length, blockedCnt: blockedMacs.length,
				allBlocked: macs.length > 0 && blockedMacs.length === macs.length, partialBlocked: blockedMacs.length > 0 && blockedMacs.length < macs.length,
				permCount: permCount, timedCount: timedCount, maxRemMin: maxRemMin, gScheds: gScheds, boundProfiles: boundProfiles, activeSchedIds: activeSchedIds,
				gPolicyIds: gPolicyIds, policyBlockActive: policyBlockActive, gRules: gRules, gRulesSig: gRulesSig, activeRuleCnt: activeRuleCnt,
				snoozeRem: snoozeRem, softMode: softMode, softActive: softActive, softDown: softDown, blockedApps: blockedApps, appMode: appMode, appActive: appActive,
				lanIsoMode: lanIsoMode, lanIsoActive: lanIsoActive, blockMode: blockMode, schedBlockActive: schedBlockActive, effScope: effScope, autoEnroll: autoEnroll,
				schedActive: !!g.schedule_active
			};
		});

		var schedSig = schedProfiles.map(function(r) { return r.id + ':' + (r.name || '') + ':' + (r.start || '') + '-' + (r.stop || '') + ':' + (r.active ? 1 : 0) + ':' + (r.enabled !== false ? 1 : 0) + ':' + JSON.stringify(r.actions || null) + ':' + (Array.isArray(r.policy_ids) ? r.policy_ids.join('.') : ''); }).join(',');
		var polListSig = curfewPolicies.map(function(p) { return p.id + ':' + (p.name || ''); }).join(',');
		var polSig = function(p) {
			if (!p || typeof p !== 'object') return 'wan_only:reject';
			return [p.scope || 'wan_only', p.action || 'reject', p.allow_dhcp ? 1 : 0, p.allow_dns ? 1 : 0, p.allow_ping ? 1 : 0, p.allow_lan_fwd ? 1 : 0, p.allow_local_ports || ''].join(':');
		};
		var gcSig = lang + '|' + schedSig + '|' + polListSig + '|' + groupStates.map(function(gs) {
			return [
				gs.g.id, gs.g.name || '', gs.total, gs.blockedCnt, gs.permCount, gs.timedCount, gs.maxRemMin,
				gs.macs.join(','), gs.blockedMacs.join(','), gs.gScheds.join(','), gs.activeSchedIds.join(','),
				gs.gPolicyIds.join(','), gs.policyBlockActive ? 1 : 0, gs.gRulesSig,
				polSig(gs.g.policy), gs.snoozeRem, gs.softMode, gs.softActive ? 1 : 0, gs.softDown,
				gs.appMode, gs.appActive ? 1 : 0, gs.blockedApps.length, gs.lanIsoMode, gs.lanIsoActive ? 1 : 0,
				gs.blockMode, gs.schedBlockActive ? 1 : 0, gs.effScope, gs.autoEnroll ? 1 : 0, gs.schedActive ? 1 : 0
			].join('~');
		}).join('|');

		var patched = safeHtmlPatch(box, '_gcSig', gcSig, function() {
			return '<div class="zora-gc-list">' + groupStates.map(function(gs) {
				var g = gs.g, total = gs.total, blockedCnt = gs.blockedCnt, maxRemMin = gs.maxRemMin, gidAttr = esc(String(g.id));
				var gPol = (g.policy && typeof g.policy === 'object') ? g.policy : { scope: 'wan_only', action: 'reject' };
				var gScope = gs.effScope || gPol.scope || 'wan_only';
				var scopeTip = gScope === 'full_isolate'
					? (en ? 'Full Isolate: drop all input & forwarded traffic' : '完全隔离：丢弃全部入站与转发流量')
					: (gScope === 'infra_only'
						? (en ? 'Infra Only: allow DHCP/NDP (+ selected DNS/ports), block WAN & router UI' : '仅留基础：放行 DHCP/NDP 与勾选端口，阻断外网与路由管理页')
						: (en ? 'WAN Only: block WAN & proxy TPROXY bypass, keep LAN & router services' : '仅断外网：拦截外网与代理 TPROXY 绕过，保留局域网与路由服务'));
				/* Only show non-redundant metadata not already carried by inline status pills (partial ratio or manual timed remaining minutes) */
				var hasTimedRulePill = gs.gRules.some(function(rl) { return rl && rl.when === 'timed' && Number(rl.until) > nowSec; });
				var blockStateTxt = '';
				if (gs.partialBlocked) {
					var remSuffix = (maxRemMin > 0 && !hasTimedRulePill)
						? (en ? (' · ' + maxRemMin + 'm left') : (' · 剩余 ' + maxRemMin + ' 分钟'))
						: '';
					blockStateTxt = (en ? (blockedCnt + '/' + total + ' blocked') : ('部分 ' + blockedCnt + '/' + total)) + remSuffix;
				} else if (gs.allBlocked && maxRemMin > 0 && !hasTimedRulePill) {
					blockStateTxt = en ? (maxRemMin + 'm left') : ('剩余 ' + maxRemMin + ' 分钟');
				}
				var hasBlockNow = gs.blockedCnt > 0 || gs.schedBlockActive || gs.policyBlockActive || gs.blockMode === 'always';
				var hasCurfew = gs.blockedCnt > 0 || gs.schedBlockActive || gs.policyBlockActive || gs.activeSchedIds.length > 0 || gs.schedActive || gs.snoozeRem > 0 || gs.activeRuleCnt > 0;
				var devTxt = en ? (total + (total === 1 ? ' device' : ' devices')) : (total + ' 台');
				var editLbl = en ? 'Edit group' : '编辑分组';
				var editBtn = '<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico zora-gc-edit-btn" data-gc-edit="' + gidAttr + '" title="' + esc(editLbl) + '" aria-label="' + esc(editLbl) + '">' + SVG_PENCIL + '</button>';
				var schedCount = gs.boundProfiles.length;
				var boundScheduleTip = schedCount ? (L('已绑定定时规则: ', 'Bound schedules: ') + gs.boundProfiles.map(function(r) {
					var nm = stripEmoji(r.name) || formatSchedSummary(r, en);
					var sm = formatSchedSummary(r, en);
					var st = r.expired === true ? L('（已结束）', ' (expired)') : (r.active ? L('（生效中）', ' (active)') : L('（未生效）', ' (inactive)'));
					return nm + (nm === sm ? '' : ' · ' + sm) + st;
				}).join(en ? '; ' : '；')) : L('执行临时管控、临时放行或绑定定时规则', 'Timed curfew, temporary snooze, or bind scheduled rules');
				var schedBtn = '<button type="button" class="btn-ghost is-xs zora-gc-sched-btn" data-gc-sched-gid="' + gidAttr + '" aria-haspopup="dialog" aria-expanded="false" title="' + esc(boundScheduleTip) + '">' + esc(zi18n.t('gc.sched_btn')) + zicons.CHEV_DN + '</button>';
				var controls = schedBtn;
				var subTitle = schedCount > 0 ? boundScheduleTip : (scopeTip + ' · ' + ((gPol.action === 'drop') ? 'Drop' : 'Reject'));

				var gcStatus = function(tone, txt, tip) { return '<span class="z-status ' + tone + '"' + (tip ? (' title="' + esc(tip) + '"') : '') + '><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(txt) + '</span></span>'; };
				var gcTag = function(txt, tip) { return '<span class="z-tag"' + (tip ? (' title="' + esc(tip) + '"') : '') + '>' + esc(txt) + '</span>'; };
				var indItems = [];
				if (gs.snoozeRem > 0) {
					indItems.push({
						lbl: zi18n.t('gc.snoozed_badge', { min: gs.snoozeRem }),
						html: gcStatus('is-warn', zi18n.t('gc.snoozed_badge', { min: gs.snoozeRem })) +
							'<button type="button" class="btn-ghost is-xs zora-gc-resume-btn" data-gc-resume="' + gidAttr + '" title="' + esc(zi18n.t('gc.resume_tip')) + '">' + esc(zi18n.t('gc.resume')) + '</button>'
					});
				}
				if (hasBlockNow) {
					var sKey = gScope === 'full_isolate' ? 'gc.scope_short_full' : (gScope === 'infra_only' ? 'gc.scope_short_infra' : 'gc.scope_short_wan');
					var sTone = gScope === 'infra_only' ? 'is-warn' : 'is-danger';
					indItems.push({ lbl: zi18n.t(sKey), html: gcStatus(sTone, zi18n.t(sKey), scopeTip) });
				} else if (gs.blockMode === 'scheduled') {
					var skKey = gScope === 'full_isolate' ? 'gc.scope_sched_full' : (gScope === 'infra_only' ? 'gc.scope_sched_infra' : 'gc.scope_sched_wan');
					indItems.push({ lbl: zi18n.t(skKey), html: gcTag(zi18n.t(skKey), scopeTip) });
				}
				if (gs.lanIsoActive) {
					indItems.push({ lbl: zi18n.t('gc.lan_iso_badge'), html: gcStatus('is-warn', zi18n.t('gc.lan_iso_badge')) });
				} else if (gs.lanIsoMode === 'scheduled') {
					indItems.push({ lbl: zi18n.t('gc.lan_iso_sched_badge'), html: gcTag(zi18n.t('gc.lan_iso_sched_badge')) });
				}
				if (gs.softActive) {
					var capTxt = gs.softDown > 0 ? zi18n.t('gc.cap_badge', { down: gs.softDown }) : L('限速中', 'Capped');
					indItems.push({ lbl: capTxt, html: gcStatus('is-accent', capTxt) });
				} else if (gs.softMode === 'scheduled') {
					var capSchedTxt = gs.softDown > 0 ? zi18n.t('gc.cap_sched_badge', { down: gs.softDown }) : zi18n.t('gc.cap_sched_generic');
					indItems.push({ lbl: capSchedTxt, html: gcTag(capSchedTxt) });
				}
				if (gs.appActive) {
					var appTxt = zi18n.t('gc.apps_badge', { count: gs.blockedApps.length });
					indItems.push({ lbl: appTxt, html: gcStatus('is-danger', appTxt, gs.blockedApps.join(', ')) });
				} else if (gs.appMode === 'scheduled' && gs.blockedApps.length > 0) {
					var appSchedTxt = zi18n.t('gc.apps_sched_badge', { count: gs.blockedApps.length });
					indItems.push({ lbl: appSchedTxt, html: gcTag(appSchedTxt, gs.blockedApps.join(', ')) });
				}
				if (gs.gRules.length > 0) {
					var polByIdRow = {};
					curfewPolicies.forEach(function(p) { if (p && p.id != null) polByIdRow[Number(p.id)] = p; });
					gs.gRules.forEach(function(rl) {
						var pObj = polByIdRow[Number(rl.policy_id)];
						var pNm = (pObj && pObj.name) || rl.policy_name || ('#' + rl.policy_id);
						var sp = rl.when === 'schedule' ? schedById[Number(rl.schedule_id)] : null;
						var wLbl = rl.when === 'always' ? L('常驻', '24h')
							: (rl.when === 'timed' ? (Math.max(1, Math.ceil((Number(rl.until) - nowSec) / 60)) + 'm')
								: ((sp && (stripEmoji(sp.name) || formatSchedSummary(sp, en))) || rl.schedule_name || L('定时', 'Sched')));
						var isOn = gs.snoozeRem <= 0 && (rl.when === 'always' || (rl.when === 'timed' && Number(rl.until) > nowSec) || !!(sp && sp.active));
						var lblFull = pNm + ' · ' + wLbl;
						indItems.push({ lbl: lblFull, html: isOn ? gcStatus((pObj && pObj.block) ? 'is-danger' : 'is-warn', lblFull, lblFull) : gcTag(lblFull, lblFull) });
					});
				} else if (schedCount > 0) {
					gs.boundProfiles.forEach(function(r) {
						var rNm = stripEmoji(r.name) || formatSchedSummary(r, en);
						var rTip = rNm + ' · ' + formatSchedSummary(r, en) + ' · ' + formatSchedStateLabel(r, en);
						indItems.push({ lbl: rNm, html: r.active ? gcStatus('is-warn', rNm, rTip) : gcTag(rNm, rTip) });
					});
				}
				var autoPillHtml = gs.autoEnroll
					? '<span class="z-tag" title="' + esc(zi18n.t('gc.auto_enroll_hint')) + '">' + esc(zi18n.t('gc.auto_guest')) + '</span>'
					: '';
				var idleNote = (!blockStateTxt && !indItems.length)
					? ' · <span class="zora-gc-idle">' + esc(zi18n.t('gc.idle_none')) + '</span>'
					: '';
				var maxInline = 2;
				var visPills = indItems.slice(0, maxInline).map(function(x) { return x.html; });
				if (indItems.length > maxInline) {
					var rest = indItems.slice(maxInline);
					visPills.push(gcTag('+' + rest.length, rest.map(function(x) { return x.lbl; }).join(' · ')));
				}
				var indHtml = visPills.length ? ('<span class="zora-gc-inds">' + visPills.join('') + '</span>') : '';

				/* space #11: strictly 2 lines — Line 1: dot + name + quiet auto-enroll pill | controls; Line 2: metadata + spaced inline pills (+N overflow) */
				return '<div class="zora-gc-card"><div class="zora-gc-info"><div class="zora-gc-title-wrap">' +
					(hasCurfew ? '<span class="zora-gc-block-dot' + (gs.snoozeRem > 0 ? ' is-snoozed' : '') + '" aria-hidden="true"></span>' : '') +
					'<span class="zora-gc-name">' + esc(stripEmoji(g.name) || g.name || (en ? 'Unnamed Group' : '未命名分组')) + '</span>' +
					autoPillHtml + '</div>' +
					'<div class="zora-gc-sub" title="' + esc(subTitle) + '">' +
					'<span class="zora-gc-meta">' + esc(devTxt) + (blockStateTxt ? '<span class="zora-gc-block-state"> · ' + esc(blockStateTxt) + '</span>' : '') + idleNote + '</span>' +
					indHtml + '</div></div>' +
					'<div class="zora-gc-controls">' + controls + editBtn + '</div></div>';
			}).join('') + '</div>';
		});
		if (!patched) return;

		var findGrp = function(gid) { return groups.find(function(x) { return String(x.id) === String(gid); }); };
		box.querySelectorAll('[data-gc-release]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var grp = findGrp(btn.getAttribute('data-gc-release')); if (!grp) return;
				var toUnblock = (grp.macs || []).filter(function(m) { var dv = invByMac[String(m).toLowerCase()]; return dv && dv.blocked; });
				if (!toUnblock.length) return;
				btn.disabled = true;
				Promise.all(toUnblock.map(function(m) { return zrpc.callUnblock(m); })).then(function() {
					toast(en ? ('Unblocked group (' + toUnblock.length + ' devices)') : ('已解除分组断网 (' + toUnblock.length + ' 台)'), 'ok');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() { self.ov.updateAllWidgets(true); btn.disabled = false; })
				.catch(function(err) { btn.disabled = false; toast((en ? 'Release failed: ' : '解除失败: ') + ((err && err.message) || ''), 'danger'); });
			});
		});
		box.querySelectorAll('[data-gc-resume]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var gid = btn.getAttribute('data-gc-resume');
				if (gid) self.runGroupSnooze(btn, gid, 0);
			});
		});
		box.querySelectorAll('[data-gc-sched-gid]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) { ev.stopPropagation(); var grp = findGrp(btn.getAttribute('data-gc-sched-gid')); if (grp) self.openGroupSchedMenu(btn, grp); });
		});
		box.querySelectorAll('[data-gc-edit]').forEach(function(btn) {
			btn.addEventListener('click', function() { var grp = findGrp(btn.getAttribute('data-gc-edit')); if (grp) self.openGroupDrawer(grp); });
		});
	},

	closeGroupSchedMenu: function() {
		if (this._schedMenuCleanup) { this._schedMenuCleanup(); this._schedMenuCleanup = null; }
		var m = this._schedMenuEl;
		this._schedMenuEl = null; this._schedMenuGid = null;
		if (m && m.parentNode) {
			m.classList.remove('is-open');
			var delay = dom.prefersReducedMotion() ? 0 : 160;
			if (!delay) m.parentNode.removeChild(m);
			else setTimeout(function() { if (m.parentNode) m.parentNode.removeChild(m); }, delay);
		}
	},

	openGroupSchedMenu: function(btn, groupObj) {
		var gidStr = String(groupObj.id);
		if (this._schedMenuEl && this._schedMenuGid === gidStr) { this.closeGroupSchedMenu(); return; }
		this.closeGroupSchedMenu();

		var self = this, en = zi18n.isEn(), menu = document.createElement('div');
		menu.className = 'zora-gc-sched-menu'; menu.setAttribute('role', 'dialog');
		menu.setAttribute('aria-label', L('分组定时断网策略', 'Group Block Schedules'));
		menu.style.position = 'fixed'; document.body.appendChild(menu);
		this._schedMenuEl = menu; this._schedMenuGid = gidStr;
		if (btn) btn.setAttribute('aria-expanded', 'true');

		var findTriggerBtn = function() {
			if (btn && btn.isConnected) return btn;
			var box = self.ov && self.ov.byId ? self.ov.byId('zora-gc-body') : null; if (!box) return null;
			var list = box.querySelectorAll('[data-gc-sched-gid]');
			for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-gc-sched-gid') === gidStr) return list[i];
			return null;
		};
		var placement = null;
		var positionMenu = function() {
			var anchor = findTriggerBtn(); if (!anchor || !menu.isConnected) return;
			var rect = anchor.getBoundingClientRect(), pad = 8, gap = 6, vw = window.innerWidth || document.documentElement.clientWidth || 1024, vh = window.innerHeight || document.documentElement.clientHeight || 768;
			var mw = menu.offsetWidth || 296, mh = menu.offsetHeight || 220;
			if (!placement) {
				var fitsBelow = rect.bottom + gap + mh <= vh - pad;
				var fitsAbove = rect.top - gap - mh >= pad;
				placement = (!fitsBelow && fitsAbove) ? 'top' : 'bottom';
			}
			var openAbove = placement === 'top';
			var top = openAbove ? (rect.top - gap - mh) : (rect.bottom + gap);
			top = Math.max(pad, Math.min(vh - mh - pad, top));
			menu.style.left = Math.round(Math.max(pad, Math.min(vw - mw - pad, rect.right - mw))) + 'px';
			menu.style.top = Math.round(top) + 'px';
			menu.style.setProperty('--zora-pop-origin', (openAbove ? 'bottom' : 'top') + ' right');
		};
		var renderMenu = function() {
			var savedScroll = menu.scrollTop || 0, profiles = Array.isArray(self._schedProfiles) ? self._schedProfiles : [];
			var hasDevs = Array.isArray(groupObj.macs) && groupObj.macs.length > 0;
			var nowSec = Math.floor(Date.now() / 1000);
			var snoozeRem = Number(groupObj.snooze_remaining_min) > 0
				? Math.ceil(Number(groupObj.snooze_remaining_min))
				: ((Number(groupObj.curfew_snooze_until) > nowSec) ? Math.max(1, Math.ceil((Number(groupObj.curfew_snooze_until) - nowSec) / 60)) : 0);
			var invByMac = {};
			((self.ov && self.ov.devInv) || []).forEach(function(dv) { if (dv && dv.mac) invByMac[String(dv.mac).toLowerCase()] = dv; });
			var hasBlockedDev = hasDevs && groupObj.macs.some(function(m) { var dv = invByMac[String(m).toLowerCase()]; return !!(dv && dv.blocked); });
			var hasActiveSched = !!groupObj.schedule_active;

			var polList = Array.isArray(self._curfewPolicies) ? self._curfewPolicies : [];
			var polByIdMap = {}; polList.forEach(function(p) { if (p && p.id != null) polByIdMap[Number(p.id)] = p; });
			var schByIdMap = {}; profiles.forEach(function(r) { if (r && r.id != null) schByIdMap[Number(r.id)] = r; });
			var gRulesPop = (Array.isArray(groupObj.rules) ? groupObj.rules : []).filter(function(r) {
				return r && (r.when !== 'timed' || Number(r.until) > nowSec);
			});

			// Unified 2-part builder: [Policy] × [When] [+]
			var builderHtml = '<div class="zora-gc-pop-sec-lbl">' + esc(zi18n.t('gc.rule_add_hdr')) + '</div>' + (polList.length
				? ('<div class="zora-gc-rule-add">' +
					'<select class="zora-select" id="zora-gc-add-pol">' +
						polList.map(function(p) { return '<option value="' + esc(String(p.id)) + '">' + esc(p.name || ('#' + p.id)) + '</option>'; }).join('') +
					'</select>' +
					'<select class="zora-select" id="zora-gc-add-when">' +
						'<option value="always">' + esc(zi18n.t('gc.rule_when_always')) + '</option>' +
						'<option value="timed:60">' + esc(zi18n.t('gc.rule_when_1h')) + '</option>' +
						'<option value="timed:0">' + esc(zi18n.t('gc.rule_when_8am')) + '</option>' +
						profiles.map(function(r) {
							var rn = stripEmoji(r.name) || formatSchedSummary(r, en);
							return '<option value="sched:' + esc(String(r.id)) + '">' + esc(rn) + '</option>';
						}).join('') +
					'</select>' +
					'<button type="button" class="btn-tactile is-primary zora-gc-rule-add-btn" id="zora-gc-add-rule-btn" aria-label="' + esc(L('添加规则', 'Add rule')) + '"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button>' +
				'</div>')
				: ('<div class="zora-gc-sched-empty">' + esc(zi18n.t('gc.rule_no_pol')) + '</div>'));

			// Attached rules list with single-click × removal
			var attachedHtml = '<div class="zora-gc-sched-divider" aria-hidden="true"></div>' +
				'<div class="zora-gc-pop-sec-lbl">' + esc(zi18n.t('gc.rule_attached_hdr')) + ' (' + gRulesPop.length + ')</div>' +
				(gRulesPop.length ? gRulesPop.map(function(rl) {
					var pObj = polByIdMap[Number(rl.policy_id)];
					var pNm = (pObj && pObj.name) || rl.policy_name || ('#' + rl.policy_id);
					var sp = rl.when === 'schedule' ? schByIdMap[Number(rl.schedule_id)] : null;
					var whenTxt = rl.when === 'always' ? zi18n.t('gc.rule_when_always')
						: (rl.when === 'timed' ? (L('剩余 ', 'Left ') + Math.max(1, Math.ceil((Number(rl.until) - nowSec) / 60)) + 'm')
							: ((sp ? ((stripEmoji(sp.name) || '') + ' · ' + formatSchedSummary(sp, en)) : (rl.schedule_name || L('定时规则', 'Schedule')))));
					var isOn = snoozeRem <= 0 && (rl.when === 'always' || (rl.when === 'timed' && Number(rl.until) > nowSec) || !!(sp && sp.active));
					return '<div class="zora-gc-rule-row">' +
						'<span class="zora-gc-rule-dot' + (isOn ? ' is-on' : '') + '"></span>' +
						'<div class="zora-gc-rule-main"><span class="zora-gc-rule-name">' + esc(pNm) + '</span><span class="zora-gc-rule-when">' + esc(whenTxt) + '</span></div>' +
						'<button type="button" class="zora-chip-x zora-gc-rule-del" data-gc-del-rule="' + esc(String(rl.id)) + '" aria-label="' + esc(L('移除', 'Remove')) + '">×</button>' +
					'</div>';
				}).join('') : ('<div class="zora-gc-sched-empty">' + esc(zi18n.t('gc.rule_empty')) + '</div>'));

			var customHtml = '<div class="zora-gc-sched-divider" aria-hidden="true"></div>' +
				'<button type="button" class="zora-gc-sched-opt zora-gc-sched-custom" data-gc-custom-sched="1" title="' + esc(L('前往 设置 → 防护 → 宵禁规则 管理策略与定时', 'Manage policies & schedules in Settings → Guard → Curfew Rules')) + '">' +
				'<span class="zora-gc-sched-opt-main"><span class="zora-gc-sched-opt-name">' + esc(zi18n.t('gc.manage_rules')) + '</span></span>' +
				'</button>';

			var hasActiveAny = hasBlockedDev || hasActiveSched || snoozeRem > 0 || gRulesPop.some(function(rl) {
				var sp = rl.when === 'schedule' ? schByIdMap[Number(rl.schedule_id)] : null;
				return rl.when === 'always' || (rl.when === 'timed' && Number(rl.until) > nowSec) || !!(sp && sp.active);
			});
			var snoozePopHtml = hasActiveAny ? ('<div class="zora-gc-sched-divider" aria-hidden="true"></div>' +
				'<div class="zora-gc-pop-pills">' +
					(snoozeRem > 0
						? '<button type="button" class="btn-ghost is-xs" style="width:100%;" data-gc-snooze="0">' + esc(zi18n.t('gc.pop_resume_now')) + '</button>'
						: '<button type="button" class="btn-ghost is-xs" style="width:100%;" data-gc-snooze="30">' + esc(zi18n.t('gc.pop_snooze_30')) + '</button>') +
				'</div>') : '';

			menu.innerHTML = builderHtml + attachedHtml + snoozePopHtml + customHtml;
			if (savedScroll > 0) menu.scrollTop = savedScroll;

			var addRuleBtn = menu.querySelector('#zora-gc-add-rule-btn');
			if (addRuleBtn) addRuleBtn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var pSel = menu.querySelector('#zora-gc-add-pol'), wSel = menu.querySelector('#zora-gc-add-when');
				var pid = pSel ? String(pSel.value || '') : '', wRaw = wSel ? String(wSel.value || 'always') : 'always';
				if (!pid) return;
				var when = 'always', sid = '', mins = '';
				if (wRaw.indexOf('timed:') === 0) { when = 'timed'; mins = wRaw.slice(6); }
				else if (wRaw.indexOf('sched:') === 0) { when = 'schedule'; sid = wRaw.slice(6); }
				addRuleBtn.disabled = true;
				zrpc.callGroupRuleAdd(gidStr, pid, when, sid, mins).then(function(res) {
					addRuleBtn.disabled = false;
					if (res && res.success === false) { toast(res.error || L('添加失败', 'Add failed'), 'danger'); return; }
					if (res && Array.isArray(res.rules)) groupObj.rules = res.rules;
					toast(zi18n.t('gc.rule_added'), 'ok');
					renderMenu(false); positionMenu();
					self.refreshGroupsCurfew();
				}).catch(function(err) {
					addRuleBtn.disabled = false; toast((en ? 'Add failed: ' : '添加失败: ') + ((err && err.message) || ''), 'danger');
				});
			});
			menu.querySelectorAll('[data-gc-del-rule]').forEach(function(dBtn) {
				dBtn.addEventListener('click', function(ev) {
					ev.stopPropagation();
					var rid = String(dBtn.getAttribute('data-gc-del-rule') || '');
					dBtn.disabled = true;
					zrpc.callGroupRuleDel(gidStr, rid).then(function(res) {
						if (res && res.success === false) { dBtn.disabled = false; toast(res.error || L('移除失败', 'Remove failed'), 'danger'); return; }
						if (res && Array.isArray(res.rules)) groupObj.rules = res.rules;
						toast(zi18n.t('gc.rule_removed'), 'ok');
						renderMenu(false); positionMenu();
						self.refreshGroupsCurfew();
					}).catch(function(err) {
						dBtn.disabled = false; toast((en ? 'Remove failed: ' : '移除失败: ') + ((err && err.message) || ''), 'danger');
					});
				});
			});

			menu.querySelectorAll('[data-gc-snooze]').forEach(function(sBtn) {
				sBtn.addEventListener('click', function(ev) {
					ev.stopPropagation();
					var mins = sBtn.getAttribute('data-gc-snooze') || '0';
					self.closeGroupSchedMenu();
					self.runGroupSnooze(sBtn, gidStr, mins);
				});
			});
			var customBtn = menu.querySelector('[data-gc-custom-sched="1"]');
			if (customBtn) customBtn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				self.closeGroupSchedMenu();
				if (self.ov && typeof self.ov.switchSurface === 'function') self.ov.switchSurface('settings', false, 'guard');
			});
		};

		renderMenu(); positionMenu();
		var needFetch = false, jobs = [];
		if (!this._schedProfiles || !this._schedProfiles.length) {
			needFetch = true;
			jobs.push(safeCall(zrpc.callSchedList()).then(function(res) {
				var rules = (res && Array.isArray(res.rules)) ? res.rules : [];
				self._schedProfiles = filterSchedTemplates(rules);
				if (self.data.groups_curfew) self.data.groups_curfew.schedules = rules;
			}));
		}
		if ((!this._curfewPolicies || !this._curfewPolicies.length) && zrpc.callPolicyList) {
			needFetch = true;
			jobs.push(safeCall(zrpc.callPolicyList()).then(function(res) {
				self._curfewPolicies = (res && Array.isArray(res.policies)) ? res.policies : [];
			}));
		}
		if (needFetch) {
			Promise.all(jobs).then(function() {
				if (!menu.isConnected) return;
				renderMenu(); self.updateGroupsCurfew();
				var liveBtn = findTriggerBtn(); if (liveBtn) liveBtn.setAttribute('aria-expanded', 'true');
				positionMenu();
			});
		}
		void menu.offsetWidth; menu.classList.add('is-open');

		var rafId = 0;
		var schedulePosition = function() {
			if (rafId) return;
			rafId = requestAnimationFrame(function() {
				rafId = 0;
				if (menu.isConnected) positionMenu();
			});
		};
		var onDocClick = function(ev) {
			if (!menu.isConnected || menu.contains(ev.target)) return;
			if (ev.target && ev.target.closest && ev.target.closest('.zora-cselect-menu')) return;
			var trig = ev.target && ev.target.closest ? ev.target.closest('[data-gc-sched-gid]') : null;
			if (!trig || trig.getAttribute('data-gc-sched-gid') !== gidStr) self.closeGroupSchedMenu();
		};
		var onKeyDown = function(ev) {
			if (ev.key !== 'Escape') return;
			if (document.querySelector('.zora-cselect-menu.is-open')) return;
			self.closeGroupSchedMenu();
		};
		var onScroll = function(ev) {
			if (!menu.isConnected) return;
			if (ev && ev.target && (ev.target === menu || (menu.contains && menu.contains(ev.target)))) return;
			schedulePosition();
		};
		var onResize = function() { schedulePosition(); };
		document.addEventListener('click', onDocClick, true); document.addEventListener('keydown', onKeyDown);
		window.addEventListener('scroll', onScroll, { capture: true, passive: true });
		window.addEventListener('resize', onResize, { passive: true });
		this._schedMenuCleanup = function() {
			if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
			document.removeEventListener('click', onDocClick, true); document.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onResize);
			var liveBtn = findTriggerBtn(); if (liveBtn) liveBtn.setAttribute('aria-expanded', 'false');
		};
	},

	mountGroupDrawer: function() {
		var old = document.getElementById('zora-group-drawer'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', id: 'zora-group-drawer', 'aria-label': en ? 'Device Group & Port Rules' : '设备分组与端口模板配置' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title', id: 'zora-gd-title' }, en ? 'New Group' : '新建分组'),
					E('div', { 'class': 'zora-overlay-sub', id: 'zora-gd-sub' }, en ? 'Group devices to manage blocking, rate caps, and port rules together' : '将同类设备编为一组，统一管理断网、限速与端口')
				]),
				E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-gd-close', click: function() { self.closeAllOverlays(true); } }, zi18n.t('common.close'))
			]),
			E('div', { id: 'zora-gd-body', style: 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		(document.getElementById('zora-overlays-root') || document.body).appendChild(drawer);
		this.groupDrawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeAllOverlays(true); });
	},

	openGroupDrawer: function(grp) {
		if (!this.groupDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var self = this, en = zi18n.isEn(), isEdit = !!(grp && grp.id != null);
		this.editingGroupId = isEdit ? grp.id : null;

		var closeEl = document.getElementById('zora-gd-close'); if (closeEl) closeEl.textContent = zi18n.t('common.close');
		document.getElementById('zora-gd-title').textContent = isEdit ? ((en ? 'Edit Group: ' : '编辑分组: ') + (stripEmoji(grp.name) || grp.name)) : (en ? 'New Group' : '新建设备分组');
		document.getElementById('zora-gd-sub').textContent = isEdit ? (en ? 'Rename group, manage members, and view bound rules' : '修改名称、管理成员与查看已绑定规则') : (en ? 'Create a group of devices, then assign rules via Control ▾' : '创建设备分组后，在卡片「管控 ▾」中勾选策略或定时');

		var selectedMap = {}, devMap = {}, allDevs = [];
		if (isEdit && Array.isArray(grp.macs)) grp.macs.forEach(function(m) { selectedMap[String(m).toLowerCase()] = true; });
		var pushDev = function(mac, host, ip, vendor, dtype, icon) {
			if (!mac) return; var ml = String(mac).toLowerCase();
			if (devMap[ml]) { if (icon && !devMap[ml].icon) devMap[ml].icon = icon; if (dtype && !devMap[ml].device_type) devMap[ml].device_type = dtype; if (vendor && !devMap[ml].vendor) devMap[ml].vendor = vendor; return; }
			var item = { mac: ml, host: host || '', name: stripEmoji(host) || stripEmoji(vendor) || ip || ml, ip: ip || '', vendor: vendor || '', device_type: dtype || '', icon: icon || '' };
			devMap[ml] = item; allDevs.push(item);
		};
		(this.ov.devInv || []).forEach(function(d) { pushDev(d.mac, d.host, d.ip, d.vendor, d.device_type, d.icon); });
		((this.ov.trafficClients && Array.isArray(this.ov.trafficClients.devices)) ? this.ov.trafficClients.devices : []).forEach(function(d) { pushDev(d.mac, d.name, d.ip, d.vendor, d.device_type, d.icon); });
		if (isEdit && Array.isArray(grp.members)) grp.members.forEach(function(m) { pushDev(m.mac, m.host, m.ip, m.vendor, m.device_type, m.icon); });
		allDevs.sort(function(a, b) { return ((selectedMap[a.mac] ? 0 : 1) - (selectedMap[b.mac] ? 0 : 1)) || String(a.name).localeCompare(String(b.name)); });

		var initAutoEnroll = !!(isEdit && grp.auto_enroll_unknown);
		var autoEnrolledCnt = (isEdit && Number(grp.auto_enrolled_count) > 0) ? Number(grp.auto_enrolled_count) : 0;
		var polById = {};
		(Array.isArray(this._curfewPolicies) ? this._curfewPolicies : []).forEach(function(p) { if (p && p.id != null) polById[Number(p.id)] = p; });
		var schById = {};
		(Array.isArray(this._schedProfiles) ? this._schedProfiles : []).forEach(function(r) { if (r && r.id != null) schById[Number(r.id)] = r; });

		var boundBadges = [];
		if (isEdit) {
			var nowSecD = Math.floor(Date.now() / 1000);
			var gRulesD = (Array.isArray(grp.rules) ? grp.rules : []).filter(function(r) {
				return r && (r.when !== 'timed' || Number(r.until) > nowSecD);
			});
			gRulesD.forEach(function(rl) {
				var pObj = polById[Number(rl.policy_id)];
				var pNm = (pObj && pObj.name) || rl.policy_name || ('#' + rl.policy_id);
				var sp = rl.when === 'schedule' ? schById[Number(rl.schedule_id)] : null;
				var wLbl = rl.when === 'always' ? L('常驻', '24h')
					: (rl.when === 'timed' ? (Math.max(1, Math.ceil((Number(rl.until) - nowSecD) / 60)) + 'm')
						: ((sp && (stripEmoji(sp.name) || formatSchedSummary(sp, en))) || rl.schedule_name || L('定时', 'Sched')));
				var isOn = rl.when === 'always' || (rl.when === 'timed' && Number(rl.until) > nowSecD) || !!(sp && sp.active);
				boundBadges.push(isOn
					? ('<span class="z-status ' + (pObj && pObj.block ? 'is-danger' : 'is-warn') + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(pNm + ' · ' + wLbl) + '</span></span>')
					: ('<span class="z-tag">' + esc(pNm + ' · ' + wLbl) + '</span>'));
			});
		}

		var body = document.getElementById('zora-gd-body');
		body.innerHTML =
			'<label class="zora-field"><span>' + esc(en ? 'Group Name' : '分组名称') + '</span><input type="text" class="zora-input" id="zora-gd-name" value="' + esc(isEdit ? (stripEmoji(grp.name) || grp.name || '') : '') + '" placeholder="' + esc(en ? 'e.g. Kids / IoT / Guests' : '例如：儿童设备 / IoT / 访客') + '"></label>' +
			switchSec(esc(zi18n.t('gc.auto_enroll_sec')),
				'<div class="zora-gd-auto-row" id="zora-gd-auto-wrap"><div class="zora-gd-auto-copy"><div class="zora-gd-auto-title">' + esc(zi18n.t('gc.auto_enroll_lbl')) +
					(autoEnrolledCnt > 0 ? (' <span class="z-tag is-mono">' + esc(zi18n.t('gc.auto_enrolled_cnt', { count: autoEnrolledCnt })) + '</span>') : '') +
					'</div><div class="zora-field-hint">' + esc(zi18n.t('gc.auto_enroll_hint')) + '</div></div>' +
					'<button type="button" role="switch" class="zora-switch" id="zora-gd-auto-enroll" aria-checked="' + (initAutoEnroll ? 'true' : 'false') + '" aria-label="' + esc(zi18n.t('gc.auto_enroll_lbl')) + '"></button></div>') +
			switchSec(esc(en ? ('Members (' + allDevs.length + ')') : ('成员终端 (' + allDevs.length + ' 台)')),
				'<input type="text" class="zora-input" id="zora-gd-mem-search" placeholder="' + esc(zi18n.t('gc.gd_mem_search_ph')) + '" style="margin-bottom:8px;">' +
				'<div class="zora-gd-dev-list" id="zora-gd-dev-list">' + (allDevs.length ? allDevs.map(function(d) {
					var q = (d.name + ' ' + d.ip + ' ' + d.mac).toLowerCase();
					return '<label class="zora-gd-dev-item" data-mem-q="' + esc(q) + '"><input type="checkbox" class="zora-gd-chk" value="' + esc(d.mac) + '"' + (selectedMap[d.mac] ? ' checked' : '') + '>' + zicons.deviceBadgeHTML(d, 18, 'is-micro') + '<span class="zora-gd-dev-name">' + esc(d.name) + '</span><span class="mono zora-muted-note">' + esc(d.ip || d.mac) + '</span></label>';
				}).join('') : '<div class="zora-muted-note">' + esc(en ? 'No clients available' : '暂无可用终端记录') + '</div>') + '</div>', 0, { well: true }) +
			'<div class="zora-gd-bound-box"><div style="display:flex;align-items:center;justify-content:space-between;gap:8px;"><span class="zora-field-label" style="margin:0;">' + esc(zi18n.t('gc.gd_bound_sec')) + '</span>' +
				'<button type="button" class="btn-ghost is-xs is-bare is-accent-txt" id="zora-gd-open-rules">' + esc(zi18n.t('gc.gd_manage_btn')) + '</button></div>' +
				(boundBadges.length ? ('<div class="zora-gd-bound-list">' + boundBadges.join('') + '</div>') : ('<div class="zora-muted-note">' + esc(zi18n.t('gc.gd_bound_none')) + '</div>')) + '</div>' +
			'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:12px;border-top:1px solid var(--hairline);">' +
				(isEdit ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-gd-del">' + esc(en ? 'Delete Group' : '删除分组') + '</button>' : '<span></span>') +
				'<button type="button" class="btn-tactile is-primary" id="zora-gd-save">' + esc(isEdit ? (en ? 'Save Changes' : '保存变更') : (en ? 'Create Group' : '创建分组')) + '</button></div>';

		var autoBtn = document.getElementById('zora-gd-auto-enroll');
		if (autoBtn) autoBtn.addEventListener('click', function() {
			autoBtn.setAttribute('aria-checked', autoBtn.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
		});
		var memSearch = document.getElementById('zora-gd-mem-search');
		if (memSearch) memSearch.addEventListener('input', function() {
			var q = String(memSearch.value || '').trim().toLowerCase();
			body.querySelectorAll('#zora-gd-dev-list [data-mem-q]').forEach(function(row) {
				row.hidden = !!q && row.getAttribute('data-mem-q').indexOf(q) === -1;
			});
		});
		var openRulesBtn = document.getElementById('zora-gd-open-rules');
		if (openRulesBtn) openRulesBtn.addEventListener('click', function() {
			self.closeAllOverlays(true);
			if (self.ov && typeof self.ov.switchSurface === 'function') self.ov.switchSurface('settings', false, 'guard');
		});
		var getCheckedMacs = function() { var arr = []; body.querySelectorAll('.zora-gd-chk:checked').forEach(function(cb) { arr.push(cb.value); }); return arr; };
		var saveBtn = document.getElementById('zora-gd-save');
		saveBtn.addEventListener('click', function() {
			var macsStr = getCheckedMacs().join(','); saveBtn.disabled = true;
			var gName = stripEmoji((document.getElementById('zora-gd-name') || {}).value ? document.getElementById('zora-gd-name').value.trim() : '');
			if (!gName) { saveBtn.disabled = false; toast(en ? 'Enter a group name' : '请输入分组名称', 'warn'); return; }
			var autoOn = !!(autoBtn && autoBtn.getAttribute('aria-checked') === 'true');
			var extraJson = JSON.stringify({ auto_enroll_unknown: autoOn });
			var p = isEdit ? zrpc.callGroupSet(String(grp.id), gName, macsStr, null, null, extraJson) : zrpc.callGroupAdd(gName, macsStr, '', null, extraJson);
			p.then(function() { toast(isEdit ? (en ? 'Group updated' : '分组已更新') : (en ? 'Group created' : '分组已创建'), 'ok'); self.closeAllOverlays(true); return self.refreshGroupsCurfew(); })
				.catch(function(err) { saveBtn.disabled = false; toast((en ? 'Save failed: ' : '保存失败: ') + (err.message || ''), 'danger'); });
		});
		var delBtn = document.getElementById('zora-gd-del');
		if (delBtn && isEdit) delBtn.addEventListener('click', function() {
			delBtn.disabled = true;
			zrpc.callGroupDel(String(grp.id)).then(function() { toast(en ? 'Group deleted' : '已删除分组', 'ok'); self.closeAllOverlays(true); return self.refreshGroupsCurfew(); })
				.catch(function(err) { delBtn.disabled = false; toast((en ? 'Delete failed: ' : '删除失败: ') + (err.message || ''), 'danger'); });
		});
		openOverlayPanel(this.groupDrawerEl);
	},

	mountSplitDrawer: function() {
		var old = document.getElementById('zora-split-drawer'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', id: 'zora-split-drawer', 'aria-label': en ? 'Split-Routing IP Check' : '出口分流自检' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title', id: 'zora-sp-title' }, en ? 'Split-Routing IP Check' : '出口分流自检'),
					E('div', { 'class': 'zora-overlay-sub', id: 'zora-sp-sub' }, en ? 'On-demand browser probes verifying domestic direct vs proxy exit IPs' : '由浏览器按需发起探测，真实反映本机经分流后的国内直连与海外代理出口')
				]),
				E('div', { style: 'display:flex;align-items:center;gap:6px;flex-shrink:0;' }, [
					E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-sp-rerun', click: function() { self.runSplitIpProbes(); } }, en ? 'Re-check' : '重新检测'),
					E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-sp-close', click: function() { self.closeAllOverlays(true); } }, zi18n.t('common.close'))
				])
			]),
			E('div', { id: 'zora-sp-body', style: 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		var body = drawer.querySelector('#zora-sp-body');
		if (body) body.addEventListener('click', function(ev) {
			var copyEl = ev.target && ev.target.closest ? ev.target.closest('[data-copy-ip]') : null;
			if (copyEl) { wpCopy(copyEl.getAttribute('data-copy-ip'), copyEl.getAttribute('data-copy-lbl') || 'IP'); return; }
			var siteBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-site]') : null;
			if (siteBtn) { self.probeSingleSite(siteBtn.getAttribute('data-wp-site')); return; }
			var reprobeBtn = ev.target && ev.target.closest ? ev.target.closest('[data-sp-reprobe-sites]') : null;
			if (reprobeBtn) { self.probeAllSites(true, reprobeBtn); }
		});
		(document.getElementById('zora-overlays-root') || document.body).appendChild(drawer);
		this.splitDrawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeAllOverlays(true); });
	},

	openSplitDrawer: function() {
		if (!this.splitDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var en = zi18n.isEn();
		var titleEl = document.getElementById('zora-sp-title'), subEl = document.getElementById('zora-sp-sub');
		var rerunEl = document.getElementById('zora-sp-rerun'), closeEl = document.getElementById('zora-sp-close');
		if (titleEl) titleEl.textContent = en ? 'Split-Routing IP Check' : '出口分流自检';
		if (subEl) subEl.textContent = en ? 'On-demand browser probes verifying domestic direct vs proxy exit IPs' : '由浏览器按需发起探测，真实反映本机经分流后的国内直连与海外代理出口';
		if (rerunEl) rerunEl.textContent = en ? 'Re-check' : '重新检测';
		if (closeEl) closeEl.textContent = zi18n.t('common.close');
		openOverlayPanel(this.splitDrawerEl);
		this.runSplitIpProbes();
	},

	lookupIpAsn: function(ip) {
		var key = String(ip || '').trim();
		if (!key || key.indexOf('*') >= 0) return Promise.resolve(null);
		if (!this._wpAsnCache) this._wpAsnCache = {};
		var cached = this._wpAsnCache[key];
		if (cached && !cached._pending) return Promise.resolve(cached);
		if (cached && cached._promise) return cached._promise;
		var self = this;
		var parseGeoJs = function(j) {
			return { asn: j && j.asn ? ('AS' + j.asn) : '', org: (j && (j.organization_name || j.organization)) || '', loc: [j && j.country, j && j.city].filter(Boolean).join(' · ') };
		};
		var parseIpSb = function(j) {
			return { asn: j && j.asn ? ('AS' + j.asn) : '', org: (j && (j.asn_organization || j.organization || j.isp)) || '', loc: [j && j.country, j && j.city].filter(Boolean).join(' · ') };
		};
		var p = wpFetchTimeout('https://get.geojs.io/v1/ip/geo/' + encodeURIComponent(key) + '.json', { mode: 'cors' }, 4500)
			.then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
			.then(parseGeoJs)
			.catch(function() {
				return wpFetchTimeout('https://api-ipv4.ip.sb/geoip/' + encodeURIComponent(key), { mode: 'cors' }, 4500)
					.then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
					.then(parseIpSb);
			})
			.then(function(info) { self._wpAsnCache[key] = info || { asn: '', org: '', loc: '' }; return self._wpAsnCache[key]; })
			.catch(function() { delete self._wpAsnCache[key]; return null; });
		this._wpAsnCache[key] = { _pending: true, _promise: p };
		return p;
	},

	runSplitIpProbes: function() {
		var self = this, seq = ++this._wpSplitSeq;
		var initItem = function(id, group, zh, enLbl, src) { return { id: id, group: group, zh: zh, en: enLbl, src: src, state: 'probing', ip: '', asn: '', loc: '', meta: '', ms: null }; };
		var state = {
			wanAsn: '', wanOrg: '',
			items: [
				initItem('cn_direct', 'cn',   '国内直连出口',    'Domestic Direct', 'UpYun'),
				initItem('intl_main', 'intl', '海外代理出口',    'Global Proxy',    'IP.SB'),
				initItem('cf_edge',   'intl', 'Cloudflare 边缘', 'Cloudflare Edge', 'CF Trace')
			]
		};
		this._wpSplitState = state;
		this.renderSplitDrawerBody();

		var d = this.data.wan_pulse || {}, wanIp = String(d.wan_ip || '').trim();
		if (wanIp) {
			this.lookupIpAsn(wanIp).then(function(info) {
				if (self._wpSplitSeq !== seq || !info) return;
				state.wanAsn = info.asn || ''; state.wanOrg = info.org || '';
				self.renderSplitDrawerBody();
			});
		}

		var fetchCandidate = function(cand) {
			var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
			return wpFetchTimeout(cand.url, { mode: 'cors' }, 5500).then(function(resp) {
				if (!resp.ok) throw new Error('HTTP ' + resp.status);
				return resp.text();
			}).then(function(txt) {
				var dt = Math.max(1, Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0));
				var parsed = cand.parse(txt) || {};
				if (!parsed.ip) throw new Error('No IP');
				parsed.ms = dt; parsed.src = cand.src;
				return parsed;
			});
		};

		var runWithFallback = function(idx, cands) {
			var tryAt = function(ci) {
				if (ci >= cands.length) return Promise.reject(new Error('All failed'));
				return fetchCandidate(cands[ci]).catch(function() { return tryAt(ci + 1); });
			};
			return tryAt(0).then(function(parsed) {
				if (self._wpSplitSeq !== seq) return;
				var it = state.items[idx];
				it.state = 'ok'; it.ip = parsed.ip; it.asn = parsed.asn || ''; it.loc = parsed.loc || ''; it.meta = parsed.meta || ''; it.ms = parsed.ms;
				if (parsed.src) it.src = parsed.src;
				if (it.asn) {
					if (!self._wpAsnCache) self._wpAsnCache = {};
					self._wpAsnCache[it.ip] = { asn: it.asn, org: it.meta || '', loc: it.loc || '' };
				}
				self.renderSplitDrawerBody();
				if (!it.asn && it.ip && it.ip.indexOf('*') < 0) {
					self.lookupIpAsn(it.ip).then(function(info) {
						if (self._wpSplitSeq !== seq || !info) return;
						if (info.asn) it.asn = info.asn;
						if (!it.meta && info.org) it.meta = info.org;
						else if (info.org && it.meta.indexOf(info.org) < 0) it.meta = it.meta + ' · ' + info.org;
						self.renderSplitDrawerBody();
					});
				}
			}).catch(function() {
				if (self._wpSplitSeq !== seq) return;
				var it = state.items[idx];
				it.state = 'err'; it.ms = null;
				self.renderSplitDrawerBody();
			});
		};

		var sepTs = String(Date.now());
		runWithFallback(0, [
			{
				src: 'UpYun', url: 'https://pubstatic.b0.upaiyun.com/?_upnode&_=' + sepTs,
				parse: function(txt) {
					var j = JSON.parse(txt), l = j.remote_addr_location || {};
					return { ip: j.remote_addr || '', loc: [l.country, l.province, l.city].filter(Boolean).join(' '), meta: l.isp || '' };
				}
			},
			{
				src: 'Speedtest.cn', url: 'https://api-v3.speedtest.cn/ip?_=' + sepTs,
				parse: function(txt) {
					var j = JSON.parse(txt), dd = (j && j.data) || {};
					return { ip: dd.ip || '', loc: [dd.country, dd.province, dd.city].filter(Boolean).join(' '), meta: dd.isp || dd.operator || '' };
				}
			}
		]);

		runWithFallback(1, [
			{
				src: 'IP.SB', url: 'https://api-ipv4.ip.sb/geoip',
				parse: function(txt) {
					var j = JSON.parse(txt);
					return { ip: j.ip || '', asn: j.asn ? ('AS' + j.asn) : '', loc: [j.country, j.city].filter(Boolean).join(' · '), meta: j.asn_organization || j.organization || j.isp || '' };
				}
			},
			{
				src: 'GeoJS', url: 'https://get.geojs.io/v1/ip/geo.json',
				parse: function(txt) {
					var j = JSON.parse(txt);
					return { ip: j.ip || '', asn: j.asn ? ('AS' + j.asn) : '', loc: [j.country, j.city].filter(Boolean).join(' · '), meta: j.organization_name || j.organization || '' };
				}
			}
		]);

		runWithFallback(2, [
			{
				src: 'CF DNS Trace', url: 'https://cloudflare-dns.com/cdn-cgi/trace?_=' + sepTs,
				parse: function(txt) {
					var m = parseCfTrace(txt);
					return { ip: m.ip || '', loc: [m.loc ? ('Region ' + m.loc) : '', m.colo ? ('PoP ' + m.colo) : ''].filter(Boolean).join(' · '), meta: '' };
				}
			},
			{
				src: 'CF Trace', url: 'https://www.cloudflare.com/cdn-cgi/trace?_=' + sepTs,
				parse: function(txt) {
					var m = parseCfTrace(txt);
					return { ip: m.ip || '', loc: [m.loc ? ('Region ' + m.loc) : '', m.colo ? ('PoP ' + m.colo) : ''].filter(Boolean).join(' · '), meta: '' };
				}
			}
		]);
	},

	renderSplitDrawerBody: function() {
		var body = document.getElementById('zora-sp-body'); if (!body) return;
		var en = zi18n.isEn(), st = this._wpSplitState, d = this.data.wan_pulse || {};
		var wanIp = String(d.wan_ip || '').trim(), wanIp6 = String(d.wan_ip6 || '').trim(), wanDev = String(d.wan_dev || 'wan').trim();
		var items = (st && st.items) ? st.items : [];
		var cnItem = items[0] && items[0].state === 'ok' ? items[0] : null;
		var intlItem = (items[1] && items[1].state === 'ok') ? items[1] : ((items[2] && items[2].state === 'ok') ? items[2] : null);
		var anyPending = items.some(function(x) { return x.state === 'probing'; });

		var verdictCls = 'is-info', verdictTitle = en ? 'Probing exit routes…' : '正在并行探测各路出口…';
		var verdictSub = en ? 'Comparing domestic direct vs global exit against router WAN IP' : '正在将浏览器测得的国内外出口 IP 与路由器 WAN 口比对';
		if (cnItem && intlItem) {
			var sameCnIntl = cnItem.ip && intlItem.ip && cnItem.ip === intlItem.ip;
			var cnMatchesWan = !!(wanIp && cnItem.ip && (cnItem.ip === wanIp || cnItem.ip.split('.').slice(0, 3).join('.') === wanIp.split('.').slice(0, 3).join('.')));
			if (!sameCnIntl) {
				verdictCls = 'is-ok';
				verdictTitle = en ? 'Split Routing Active' : '分流正常 · 国内直连 / 海外代理';
				verdictSub = (en ? 'CN ' : '国内 ') + cnItem.ip + (cnItem.asn ? (' (' + cnItem.asn + ')') : '') + ' · ' + (en ? 'Global ' : '海外 ') + intlItem.ip + (intlItem.asn ? (' (' + intlItem.asn + ')') : '');
			} else if (cnMatchesWan) {
				verdictCls = 'is-info';
				verdictTitle = en ? 'Direct-Only Exit' : '全直连模式（国内与海外同出口）';
				verdictSub = (en ? 'All probes exited via WAN ' : '所有探测均走宽带出口 ') + cnItem.ip + (cnItem.asn ? (' (' + cnItem.asn + ')') : '');
			} else {
				verdictCls = 'is-warn';
				verdictTitle = en ? 'Global Proxy Active' : '全局代理模式（国内探测亦走代理）';
				verdictSub = (en ? 'Both domestic and global exited via ' : '国内外探测均通过代理出口 ') + cnItem.ip + (cnItem.asn ? (' (' + cnItem.asn + ')') : '');
			}
		} else if (!anyPending) {
			verdictCls = 'is-warn';
			verdictTitle = en ? 'Partial Probe Result' : '部分出口探测未返回';
			verdictSub = en ? 'Some endpoints timed out or were blocked by local rules' : '部分接口超时或被本地规则拦截，可点击重新检测';
		}

		var cardHtml = function(it) {
			var badge = it.group === 'cn' ? (en ? 'CN' : '国内') : (en ? 'Global' : '海外');
			var ipTxt = it.state === 'ok' ? it.ip : (it.state === 'probing' ? (en ? 'Probing…' : '探测中…') : (en ? 'Unavailable' : '探测失败'));
			var subTxt = it.state === 'ok' ? [it.loc, it.meta].filter(Boolean).join(' · ') : (it.state === 'err' ? (en ? 'Timeout or blocked' : '超时或不可达') : it.src);
			var msTxt = it.ms != null ? (it.ms + 'ms') : (it.state === 'err' ? (en ? 'Fail' : '失败') : '···');
			var msCls = it.state === 'ok' ? (it.ms < 300 ? 'is-ok' : (it.ms < 900 ? 'is-warn' : 'is-danger')) : (it.state === 'err' ? 'is-danger' : 'is-probing');
			var asnHtml = (it.state === 'ok' && it.asn) ? ('<span class="zora-sp-asn mono">' + esc(it.asn) + '</span>') : '';
			return '<div class="zora-sp-card zora-drawer-card">' +
				'<div class="zora-sp-card-head"><span class="zora-sp-card-lbl"><span class="z-tag">' + esc(badge) + '</span><span>' + esc(en ? it.en : it.zh) + '</span></span><span class="zora-sp-card-src mono">' + esc(it.src) + ' · <span class="' + msCls + '">' + esc(msTxt) + '</span></span></div>' +
				'<div class="zora-sp-ip-row">' +
				(it.state === 'ok'
					? '<button type="button" class="zora-sp-ip mono tabular" data-copy-ip="' + esc(it.ip) + '" data-copy-lbl="' + esc(en ? it.en : it.zh) + '" title="' + esc(en ? 'Click to copy IP' : '点击复制 IP') + '">' + esc(ipTxt) + '</button>'
					: '<div class="zora-sp-ip is-muted mono tabular">' + esc(ipTxt) + '</div>') +
				asnHtml + '</div>' +
				'<div class="zora-sp-meta" title="' + esc(subTxt || '') + '">' + esc(subTxt || '--') + '</div></div>';
		};

		var wanAsnHtml = (st && st.wanAsn) ? ('<span class="zora-sp-asn mono">' + esc(st.wanAsn) + '</span>') : '';
		var routerCard = '<div class="zora-sp-card is-router zora-drawer-card">' +
			'<div class="zora-sp-card-head"><span class="zora-sp-card-lbl"><span class="z-tag is-mono">' + esc(wanDev) + '</span><span>' + esc(en ? 'Router WAN Interface' : '路由器广域网出口') + '</span></span><span class="zora-sp-card-src mono">' + esc(d.wan_up ? (en ? 'Online' : '在线') : (en ? 'Offline' : '离线')) + '</span></div>' +
			'<div class="zora-sp-ip-row">' +
				(wanIp ? '<button type="button" class="zora-sp-ip mono tabular" data-copy-ip="' + esc(wanIp) + '" data-copy-lbl="WAN IPv4">' + esc(wanIp) + '</button>' : '<span class="zora-sp-ip is-muted mono">--</span>') +
				wanAsnHtml +
				(wanIp6 ? '<button type="button" class="z-tag is-mono" style="margin-left:auto;cursor:pointer;" data-copy-ip="' + esc(wanIp6) + '" data-copy-lbl="WAN IPv6" title="' + esc(wanIp6) + '">IPv6</button>' : '') +
			'</div>' +
			((st && st.wanOrg) ? ('<div class="zora-sp-meta" title="' + esc(st.wanOrg) + '">' + esc(st.wanOrg) + '</div>') : '') +
		'</div>';

		var self = this, enabledSites = getEnabledSiteProbes();
		var spSitesTitle = enabledSites.length
			? (en ? (enabledSites.length + '-Site Connectivity (Click tile to re-probe)') : (enabledSites.length + ' 站点实时连通性（点击单格重测）'))
			: (en ? 'Site Connectivity' : '站点实时连通性');
		var spSitesGrid = enabledSites.length
			? ('<div class="zora-wp-sites is-drawer">' + enabledSites.map(function(s) {
				var tip = self.siteTileTip(s, en);
				return '<button type="button" class="zora-wp-site" id="zora-sp-site-' + esc(s.id) + '" data-wp-site="' + esc(s.id) + '" data-tip="' + esc(tip.main) + '" data-tip-sub="' + esc(tip.sub) + '" aria-label="' + esc(tip.main + ' · ' + tip.sub) + '">' + self.buildSiteTileInner(s, en) + '</button>';
			}).join('') + '</div>')
			: ('<div class="zora-wp-sites is-drawer is-empty"><div class="zora-muted-note">' + esc(zi18n.t('diag.probes_empty')) + '</div></div>');
		var sitesSection = '<div class="zora-sp-sites-sec zora-drawer-sec">' +
			'<div class="zora-sp-sec-head zora-drawer-sec-head"><span>' + esc(spSitesTitle) + '</span><button type="button" class="btn-tactile is-xs" data-sp-reprobe-sites="1"' + (enabledSites.length ? '' : ' disabled') + '>' + esc(en ? 'Probe All' : '全部重测') + '</button></div>' +
			spSitesGrid + '</div>';

		body.innerHTML =
			'<div class="z-banner ' + verdictCls + '"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body"><div class="z-banner-title">' + esc(verdictTitle) + '</div><div class="zora-sp-verdict-sub mono tabular">' + esc(verdictSub) + '</div></div></div>' +
			routerCard +
			'<div class="zora-sp-grid">' + items.map(cardHtml).join('') + '</div>' +
			sitesSection;
	},

	/* ======================================================================
	   6. EXTERNAL MODULE BENTO CARDS (100% dynamic via ui_module & ui_schema)
	   ====================================================================== */
	_loadExtModule: function(requirePath) {
		if (!/^zora\.modules\.[a-z0-9_]{1,48}$/.test(String(requirePath || '')))
			return Promise.reject(new Error('Invalid ui_module path'));
		if (!this._extModCache) this._extModCache = Object.create(null);
		if (this._extModCache[requirePath]) return Promise.resolve(this._extModCache[requirePath]);
		if (!this._extModPromises) this._extModPromises = Object.create(null);
		if (this._extModPromises[requirePath]) return this._extModPromises[requirePath];
		var self = this;
		var Lref = (typeof window !== 'undefined' && window.L) || (typeof L !== 'undefined' ? L : null);
		if (!Lref || typeof Lref.require !== 'function') return Promise.reject(new Error('L.require unavailable'));
		this._extModPromises[requirePath] = Promise.resolve(Lref.require(requirePath)).then(function(mod) {
			self._extModCache[requirePath] = mod;
			return mod;
		}).catch(function(err) {
			delete self._extModPromises[requirePath];
			throw err;
		});
		return this._extModPromises[requirePath];
	},

	_loadSduiModule: function() {
		if (this._sduiMod) return Promise.resolve(this._sduiMod);
		if (this._sduiModPromise) return this._sduiModPromise;
		var self = this;
		var Lref = (typeof window !== 'undefined' && window.L) || (typeof L !== 'undefined' ? L : null);
		if (!Lref || typeof Lref.require !== 'function') return Promise.reject(new Error('L.require unavailable'));
		this._sduiModPromise = Promise.resolve(Lref.require('zora.module_sdui')).then(function(mod) {
			self._sduiMod = mod;
			return mod;
		}).catch(function(err) {
			self._sduiModPromise = null;
			throw err;
		});
		return this._sduiModPromise;
	},

	_moduleHasReadAction: function(m, act) {
		if (!m || typeof m !== 'object') return false;
		var list = Array.isArray(m.read_actions) ? m.read_actions : (m.manifest && Array.isArray(m.manifest.read_actions) ? m.manifest.read_actions : []);
		return list.indexOf(act) >= 0;
	},

	discoverExternalModules: function(force) {
		var self = this;
		if (typeof zrpc.callModuleList !== 'function') return Promise.resolve([]);
		var now = Date.now();
		if (!force && this._extDiscoverTs && (now - this._extDiscoverTs) < 60000 && this._extDiscovered)
			return Promise.resolve(this._extDiscovered);
		if (this._extDiscoverPromise) {
			if (!force || this._extDiscoverQueued) return this._extDiscoverPromise;
			this._extDiscoverQueued = true;
			return this._extDiscoverPromise.then(function() {
				self._extDiscoverQueued = false;
				return self.discoverExternalModules(true);
			}, function() {
				self._extDiscoverQueued = false;
				return self.discoverExternalModules(true);
			});
		}
		this._extDiscoverPromise = safeCall(zrpc.callModuleList()).then(function(res) {
			var list = (res && Array.isArray(res.modules)) ? res.modules : [];
			if (typeof window !== 'undefined' && res && Array.isArray(res.modules)) window.__zoraModuleListCache = list;
			var installedIds = Object.create(null);
			list.forEach(function(m) {
				var mid = String((m && m.id) || '').trim();
				if (mid) installedIds[mid] = true;
			});
			var byWidget = Object.create(null), entries = [];
			var discoverSdui = function(m) {
				var modId = String((m && m.id) || '').trim();
				if (!modId || typeof zrpc.callModuleRead !== 'function') return Promise.resolve();
				return safeCall(zrpc.callModuleRead(modId, 'ui_schema', '{}')).then(function(sRes) {
					if (!sRes || sRes.success === false || sRes.ok === false) return;
					var schema = (sRes.data && typeof sRes.data === 'object' && !Array.isArray(sRes.data)) ? sRes.data : sRes;
					if (!schema || Number(schema.schema_version) !== 1 || !schema.card || typeof schema.card !== 'object') return;
					var rawWid = String(schema.card.widget_id || '').trim();
					var wid = /^[a-z0-9_]{1,40}$/.test(rawWid) ? rawWid : modId.replace(/[^a-z0-9_]/gi, '_').toLowerCase().slice(0, 40);
					if (!wid) return;
					if (typeof zrpc.registerDynamicWidget === 'function') {
						zrpc.registerDynamicWidget({
							id: wid,
							title: schema.card.title || m.name || modId,
							badge: schema.card.badge || 'L2',
							desc: schema.card.desc || m.description || '',
							defW: schema.card.default_w || 4,
							defH: schema.card.default_h || 2,
							defVisible: true,
							extModId: modId
						});
					}
					var ent = {
						id: modId,
						widgetId: wid,
						defaultScope: String(m.scope || 'local'),
						sdui: true,
						schema: schema,
						_lastFetchTs: Date.now(),
						run: function() {
							if (ent.schema && (Date.now() - (ent._lastFetchTs || 0)) < 2500) {
								self.renderSduiWidget(wid, ent.schema);
								return Promise.resolve(true);
							}
							return self.refreshSduiWidget(wid, null);
						}
					};
					entries.push(ent);
					byWidget[wid] = ent;
				}).catch(function() {});
			};
			var jobs = list.filter(function(m) {
				if (!m || m.enabled === false) return false;
				var hasUiMod = /^zora\.modules\.[a-z0-9_]{1,48}$/.test(String(m.ui_module || ''));
				var hasSdui = self._moduleHasReadAction(m, 'ui_schema');
				return hasUiMod || hasSdui;
			}).map(function(m) {
				var uiMod = /^zora\.modules\.[a-z0-9_]{1,48}$/.test(String(m.ui_module || '')) ? String(m.ui_module) : '';
				var hasSdui = self._moduleHasReadAction(m, 'ui_schema');
				if (uiMod) {
					return self._loadExtModule(uiMod).then(function(mod) {
						if (!mod) return hasSdui ? discoverSdui(m) : null;
						var wid = String(mod.widgetId || '');
						if (wid && typeof zrpc.registerDynamicWidget === 'function' && (!zrpc.getWidgetMeta || !zrpc.getWidgetMeta(wid))) {
							zrpc.registerDynamicWidget({
								id: wid,
								title: mod.title || m.name || wid,
								badge: mod.badge || 'L2',
								desc: mod.desc || m.description || '',
								defW: mod.defW || 4,
								defH: mod.defH || 2,
								defVisible: true,
								extModId: String(m.id || mod.id || '')
							});
						}
						var ent = {
							id: String(m.id || mod.id || ''),
							widgetId: wid,
							defaultScope: String(m.scope || mod.defaultScope || 'remote'),
							uiModule: uiMod,
							mod: mod,
							run: function() { return (typeof mod.refresh === 'function') ? mod.refresh(self, null) : false; }
						};
						entries.push(ent);
						if (wid) byWidget[wid] = ent;
					}).catch(function() {
						if (hasSdui) return discoverSdui(m);
					});
				}
				return discoverSdui(m);
			});
			return Promise.all(jobs).then(function() {
				var prevByWidget = self._extByWidget || Object.create(null);
				self._extByWidget = byWidget;
				self._extDiscovered = entries;
				self._extDiscoverTs = Date.now();
				if (self.ov && typeof self.ov.syncDynamicWidgets === 'function') {
					self.ov.syncDynamicWidgets();
				}
				entries.forEach(function(ent) {
					if (!ent || !ent.widgetId) return;
					if (self.ov && self.ov.cardEls && self.ov.cardEls[ent.widgetId] && self.ov.cardEls[ent.widgetId].hidden) {
						self.ov.cardEls[ent.widgetId].hidden = false;
					}
					if (ent.sdui && ent.schema) {
						self.renderSduiWidget(ent.widgetId, ent.schema);
					}
				});
				Object.keys(prevByWidget).forEach(function(oldWid) {
					if (byWidget[oldWid] || oldWid === 'aps') return;
					var prevEnt = prevByWidget[oldWid];
					var stillInstalled = !!(prevEnt && prevEnt.id && installedIds[prevEnt.id]);
					self.updateExtWidget(oldWid);
					if (!stillInstalled && self.ov && self.ov.cardEls && self.ov.cardEls[oldWid]) {
						self.ov.cardEls[oldWid].hidden = true;
					}
				});
				if (self.ov && typeof self.ov.scheduleExternalModules === 'function' && entries.length) {
					self.ov.scheduleExternalModules(true);
					if (!byWidget.aps) self.updateAps();
				} else {
					if (byWidget.aps && byWidget.aps.mod && typeof byWidget.aps.mod.renderCard === 'function') {
						byWidget.aps.mod.renderCard(self);
					} else {
						self.updateAps();
					}
				}
				return entries;
			});
		}, function() { return []; }).finally(function() { self._extDiscoverPromise = null; });
		return this._extDiscoverPromise;
	},

	getExternalModules: function() {
		if (this._extDiscovered && this._extDiscovered.length) return this._extDiscovered;
		return [];
	},

	renderSduiWidget: function(wid, schema) {
		var ov = this.ov;
		var box = ov && ov.byId ? ov.byId('zora-ext-' + wid + '-body') : null;
		var pill = ov && ov.byId ? ov.byId('zora-ext-' + wid + '-pill') : null;
		if (!box) return Promise.resolve(false);
		return this._loadSduiModule().then(function(sdui) {
			if (!sdui || typeof sdui.renderCard !== 'function') return false;
			sdui.renderCard(schema, box, pill, {
				openInspector: function(ip, mac, focusLim) {
					if (ov && typeof ov.openInspector === 'function') ov.openInspector(ip, mac, focusLim);
				}
			});
			return true;
		}).catch(function() { return false; });
	},

	refreshSduiWidget: function(wid, btn) {
		var self = this, startTs = Date.now();
		var ent = this._extByWidget && this._extByWidget[wid];
		if (!ent || !ent.id || typeof zrpc.callModuleRead !== 'function') return Promise.resolve(false);
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		return Promise.resolve(zrpc.callModuleRead(ent.id, 'ui_schema', '{}')).then(function(res) {
			if (!res || res.success === false || res.ok === false) throw new Error((res && res.error) || 'ui_schema failed');
			var schema = (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) ? res.data : res;
			if (!schema || Number(schema.schema_version) !== 1 || !schema.card) throw new Error('invalid ui_schema');
			ent.schema = schema;
			ent._lastFetchTs = Date.now();
			return self.renderSduiWidget(wid, schema).then(function() { return true; });
		}).catch(function() {
			if (!ent.schema) {
				var ov = self.ov, box = ov && ov.byId ? ov.byId('zora-ext-' + wid + '-body') : null, pill = ov && ov.byId ? ov.byId('zora-ext-' + wid + '-pill') : null;
				var en = zi18n.isEn();
				setStatusBadge(pill, 'is-warn', en ? 'Offline' : '离线');
				if (box) box.innerHTML = '<div class="zora-empty">' + esc(en ? 'Module temporarily unavailable' : '模块暂不可用') + '</div>';
			}
			return false;
		}).finally(function() {
			if (btn) finishSpin(btn, startTs);
		});
	},

	refreshSduiByModId: function(modId) {
		var target = String(modId || '').trim();
		if (!target || !this._extByWidget) return Promise.resolve(false);
		var keys = Object.keys(this._extByWidget);
		for (var i = 0; i < keys.length; i++) {
			var ent = this._extByWidget[keys[i]];
			if (ent && ent.sdui && ent.id === target) return this.refreshSduiWidget(keys[i], null);
		}
		return Promise.resolve(false);
	},

	refreshExtWidget: function(wid, btn) {
		var self = this, ent = this._extByWidget && this._extByWidget[wid];
		if (ent && ent.sdui) return this.refreshSduiWidget(wid, btn);
		if (ent && ent.mod && typeof ent.mod.refresh === 'function') return ent.mod.refresh(this, btn);
		return this.discoverExternalModules(true).then(function() {
			var e2 = self._extByWidget && self._extByWidget[wid];
			if (e2 && e2.sdui) return self.refreshSduiWidget(wid, btn);
			return (e2 && e2.mod && typeof e2.mod.refresh === 'function') ? e2.mod.refresh(self, btn) : false;
		});
	},

	updateExtWidget: function(wid) {
		var ent = this._extByWidget && this._extByWidget[wid];
		if (ent && ent.sdui && ent.schema) { this.renderSduiWidget(wid, ent.schema); return; }
		if (ent && ent.mod && typeof ent.mod.renderCard === 'function') { ent.mod.renderCard(this); return; }
		var ov = this.ov, box = ov && ov.byId ? ov.byId('zora-ext-' + wid + '-body') : null, pill = ov && ov.byId ? ov.byId('zora-ext-' + wid + '-pill') : null;
		if (!box) return;
		var en = zi18n.isEn();
		if (!this._extDiscoverTs) {
			setStatusBadge(pill, 'is-muted', en ? 'Connecting…' : '连接中…', 'mono tabular');
			box.innerHTML = '<div class="zora-empty"><div class="spinning">' + esc(en ? 'Connecting to module…' : '正在连接模块…') + '</div></div>';
			return;
		}
		setStatusBadge(pill, 'is-muted', en ? 'Offline' : '未启用');
		box.innerHTML = this.renderInactiveCard(wid, en ? 'Module Inactive' : '模块未启用', en ? 'Enable this module in Settings → Modules' : '请在「设置 → 模块」中启用此模块');
		this.bindHideButtons(box);
	},

	ingestAps: function(arr) {
		var ent = this._extByWidget && this._extByWidget.aps;
		if (ent && ent.mod && typeof ent.mod.ingest === 'function') ent.mod.ingest(this, arr);
	},

	refreshAps: function(btn) {
		var self = this, ent = this._extByWidget && this._extByWidget.aps;
		if (ent && ent.mod && typeof ent.mod.refresh === 'function') return ent.mod.refresh(this, btn);
		return this.discoverExternalModules(true).then(function() {
			var e2 = self._extByWidget && self._extByWidget.aps;
			return (e2 && e2.mod && typeof e2.mod.refresh === 'function') ? e2.mod.refresh(self, btn) : false;
		});
	},

	updateAps: function() {
		var ent = this._extByWidget && this._extByWidget.aps;
		if (ent && ent.mod && typeof ent.mod.renderCard === 'function') { ent.mod.renderCard(this); return; }
		var ov = this.ov, box = ov && ov.byId ? ov.byId('zora-aps-body') : null, pill = ov && ov.byId ? ov.byId('zora-aps-pill') : null;
		if (!box) return;
		var en = zi18n.isEn();
		if (!this._extDiscoverTs) {
			setStatusBadge(pill, 'is-muted', en ? 'Connecting…' : '连接中…', 'mono tabular');
			box.innerHTML = '<div class="zora-empty"><div class="spinning">' + esc(en ? 'Connecting to AP module…' : '正在连接 AP 模块…') + '</div></div>';
			return;
		}
		setStatusBadge(pill, 'is-muted', en ? 'Offline' : '未启用');
		box.innerHTML = this.renderInactiveCard('aps', en ? 'No AP Module Installed' : '未安装 AP 模块', en ? 'Install an AP module in Settings → Modules' : '请在「设置 → 模块」中安装并启用 AP 模块');
		this.bindHideButtons(box);
	}
});
