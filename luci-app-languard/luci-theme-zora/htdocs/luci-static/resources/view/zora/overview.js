'use strict';
'require view';
'require poll';
'require ui';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.settings as zsettings';
'require zora.widgets as zwidgets';
'require zora.live_chart as zlivechart';
'require zora.proxy_map as zproxymap';
'require zora.device_timeline as zdevtimeline';
'require zora.icons as zicons';
'require zora.dom as dom';
'require zora.ui_controls as zui';

var esc = dom.esc, asArr = dom.asArr, pad2 = dom.pad2;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate, fmtMbps = zrpc.fmtMbps, fmtUptime = zrpc.fmtUptime, fmtTime = zrpc.fmtTime, toast = zrpc.toast;
var prefersReducedMotion = dom.prefersReducedMotion, isElInView = dom.isElInView;
var setAttrIf = dom.setAttrIf, setTextIf = dom.setTextIf, setClassIf = dom.setClassIf, setStyleIf = dom.setStyleIf, setTitleIf = dom.setTitleIf, readFastText = dom.readFastText;
var clearTransientAnim = dom.clearTransientAnim, triggerTransientAnim = dom.triggerTransientAnim;
var tweenNum = dom.tweenNum, cancelTween = dom.cancelTween, cancelTweensWithPrefix = dom.cancelTweensWithPrefix, cancelAllTweens = dom.cancelAllTweens;
var hEl = dom.el, hRow = dom.row, hPill = dom.pill, hBadge = dom.badge;
var SVG_LIVE_PLAY = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
var SVG_LIVE_PAUSE = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/></svg>';

function T(key, vars) { return zi18n.t(key, vars); }
function isEn() { return zi18n.isEn(); }
function Ltxt(zh, en) { return zi18n.isEn() ? en : zh; }
function Tf(key, vars, zhFb, enFb) {
	var out = T(key, vars);
	if (out !== key) return out;
	var fb = zi18n.isEn() ? enFb : zhFb;
	if (vars && typeof vars === 'object') {
		fb = String(fb).replace(/\{([a-zA-Z0-9_]+)\}/g, function(full, name) {
			return Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null ? String(vars[name]) : full;
		});
	}
	return fb;
}
function syncSegSlidersSafe(scope) {
	if (!window.ZoraShell) return;
	if (typeof window.ZoraShell.syncSegSliders === 'function') window.ZoraShell.syncSegSliders(scope);
	else if (typeof window.ZoraShell.syncSegControls === 'function') window.ZoraShell.syncSegControls(false);
}
function getDepApi(view) {
	if (zwidgets && typeof zwidgets.getDepStatus === 'function') return zwidgets;
	if (view && view.zwidgets && typeof view.zwidgets.getDepStatus === 'function') return view.zwidgets;
	return null;
}
function fmtSliceTs(ts) {
	var n = Number(ts) || 0; if (!n) return '-';
	var d = new Date(n * 1000), p = dom.pad2;
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function fmtSliceShortTs(ts) {
	var n = Number(ts) || 0; if (!n) return '-';
	var d = new Date(n * 1000), now = new Date(), p = dom.pad2;
	var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
	if (sameDay) return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
	return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function fmtGeoFlag(raw, cc) {
	var s = (raw != null) ? String(raw).trim() : '';
	var c = (cc != null) ? String(cc).trim() : '';
	return (zwidgets && typeof zwidgets.formatGeoFlag === 'function') ? zwidgets.formatGeoFlag(s, c) : s;
}
function fmtCountryFlag(cc) {
	var c = (cc != null) ? String(cc).trim() : '';
	return (zwidgets && typeof zwidgets.formatCountryFlag === 'function') ? zwidgets.formatCountryFlag(c) : c;
}
function fmtGeoHtml(raw, cc) {
	var s = (raw != null) ? String(raw).trim() : '';
	var c = (cc != null) ? String(cc).trim() : '';
	if (zwidgets && typeof zwidgets.formatGeoHtml === 'function') return zwidgets.formatGeoHtml(s, c);
	return esc(fmtGeoFlag(s, c));
}
function fmtCountryHtml(cc) {
	var c = (cc != null) ? String(cc).trim() : '';
	if (zwidgets && typeof zwidgets.formatCountryHtml === 'function') return zwidgets.formatCountryHtml(c);
	return esc(fmtCountryFlag(c));
}
function readSlowPollSec() {
	var s = (zrpc && typeof zrpc.getSlowPollIntervalSec === 'function') ? Number(zrpc.getSlowPollIntervalSec())
		: ((zrpc && typeof zrpc.getSlowPollSec === 'function') ? Number(zrpc.getSlowPollSec()) : 15);
	return (s === 5 || s === 15 || s === 30) ? s : 15;
}
function hasZoraCore() {
	if (zrpc && typeof zrpc.hasZoraCore === 'function') return zrpc.hasZoraCore();
	if (typeof window !== 'undefined' && window.__ZORA_CORE === false) return false;
	if (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-zora-core') === '0') return false;
	return true;
}

function hBtn(cls, body, attrs) {
	var a = Object.assign({ type: 'button', 'class': cls }, attrs || {});
	return hEl('button', a, body);
}
function hEmpty(msg, cls) { return hEl('div', { 'class': cls || 'zora-empty' }, esc(msg)); }
function hSkel(widths) {
	return '<div class="zora-dh-skel" aria-busy="true">' + widths.map(function(w) {
		return '<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:' + w + '%"></span><span class="zora-dh-skel-val"></span></div>';
	}).join('') + '</div>';
}
function makeIconBtn(svg, cls, label, onClick, extra) {
	var attrs = Object.assign({ 'type': 'button', 'class': cls, 'title': label, 'aria-label': label, 'click': onClick }, extra || {});
	var btn = E('button', attrs);
	btn.innerHTML = svg;
	return btn;
}
function actIcoBtn(icon, toneCls, label, attrs) {
	var a = Object.assign({ 'type': 'button', 'class': 'btn-ghost is-xs is-bare is-ico zora-act-ico' + (toneCls ? (' ' + toneCls) : ''), 'title': label, 'aria-label': label }, attrs || {});
	return hEl('button', a, icon);
}
function bindActivate(el, fn) {
	el.addEventListener('click', fn);
	if (el.tagName !== 'BUTTON') {
		el.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter' || ev.key === ' ') { if (fn(ev) !== false) ev.preventDefault(); }
		});
	}
}

var APP_WORD_OVERRIDES = {
	'GOOGLE-DEEPMIND': 'Google DeepMind', 'DEEPMIND': 'DeepMind', 'ICLOUD': 'iCloud', 'OPENAI': 'OpenAI',
	'GITHUB': 'GitHub', 'YOUTUBE': 'YouTube', 'TIKTOK': 'TikTok', 'ONEDRIVE': 'OneDrive', 'WHATSAPP': 'WhatsApp',
	'PLAYSTATION': 'PlayStation', 'IOS': 'iOS', 'IPAD': 'iPad', 'IPHONE': 'iPhone', 'MACOS': 'macOS',
	'AI': 'AI', 'TV': 'TV', 'CDN': 'CDN', 'DNS': 'DNS', 'VPN': 'VPN', 'API': 'API', 'SSH': 'SSH', 'NTP': 'NTP',
	'QUIC': 'QUIC', 'HTTP': 'HTTP', 'HTTPS': 'HTTPS', 'P2P': 'P2P', 'QQ': 'QQ', 'AWS': 'AWS', 'GCP': 'GCP',
	'IPTV': 'IPTV', 'OS': 'OS', 'IP': 'IP', 'HD': 'HD', 'UI': 'UI'
};

function formatAppName(raw) {
	var s = zrpc.stripEmoji(raw) || String(raw || '');
	if (!s || /[^\x00-\x7F]/.test(s) || /[a-z]/.test(s) || !/[A-Z]/.test(s)) return s;
	if (APP_WORD_OVERRIDES[s]) return APP_WORD_OVERRIDES[s];
	return s.split(/[-_\s]+/).filter(Boolean).map(function(w) {
		return APP_WORD_OVERRIDES[w] || (w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
	}).join(' ');
}

function fmtBytesCompact(n) {
	n = Number(n) || 0;
	var u = ['B', 'K', 'M', 'G', 'T'], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + u[i];
}

function readAppQuad(obj) {
	if (!obj || typeof obj !== 'object') return null;
	var dd = Math.max(0, Number(obj.dd_bytes != null ? obj.dd_bytes : (obj.dd || 0)) || 0);
	var pd = Math.max(0, Number(obj.pd_bytes != null ? obj.pd_bytes : (obj.pd || 0)) || 0);
	var du = Math.max(0, Number(obj.du_bytes != null ? obj.du_bytes : (obj.du || 0)) || 0);
	var pu = Math.max(0, Number(obj.pu_bytes != null ? obj.pu_bytes : (obj.pu || 0)) || 0);
	var sum = dd + pd + du + pu;
	return sum > 0 ? { dd: dd, pd: pd, du: du, pu: pu, sum: sum } : null;
}

function fmtDirTip(up, dn, quad) {
	var q = readAppQuad(quad);
	if (q) {
		return Ltxt('直连', 'Direct') + ' ↓ ' + fmtBytes(q.dd) + ' / ↑ ' + fmtBytes(q.du) + ' · ' +
			Ltxt('代理', 'Proxy') + ' ↓ ' + fmtBytes(q.pd) + ' / ↑ ' + fmtBytes(q.pu);
	}
	up = Math.max(0, Number(up) || 0);
	dn = Math.max(0, Number(dn) || 0);
	if (up + dn <= 0) return '';
	return Ltxt('下载 ', 'Down ') + fmtBytes(dn) + ' · ' + Ltxt('上传 ', 'Up ') + fmtBytes(up);
}

function fmtDirCompact(up, dn, wide, sep) {
	up = Math.max(0, Number(up) || 0);
	dn = Math.max(0, Number(dn) || 0);
	if (up + dn <= 0) return '';
	var fn = wide ? fmtBytes : fmtBytesCompact;
	var mid = sep ? '<span class="zora-dir-sep">&middot;</span>' : '';
	return '<span class="zora-dir-dn">&darr;&nbsp;' + esc(fn(dn)) + '</span>' + mid + '<span class="zora-dir-up">&uarr;&nbsp;' + esc(fn(up)) + '</span>';
}

function buildLiveRatePillHtml(upBps, dnBps) {
	var ub = Number(upBps) || 0, db = Number(dnBps) || 0;
	if (ub + db <= 0) return '';
	return '<span class="zora-lf-rate tabular" data-tip="' + esc(Ltxt('实时速率: ↓ ' + fmtRate(db) + ' · ↑ ' + fmtRate(ub), 'Live: ↓ ' + fmtRate(db) + ' · ↑ ' + fmtRate(ub))) + '">' +
		(db > 0 ? '<span class="zora-dir-dn">&darr; ' + esc(fmtRate(db)) + '</span>' : '') +
		(ub > 0 ? '<span class="zora-dir-up">&uarr; ' + esc(fmtRate(ub)) + '</span>' : '') +
	'</span>';
}

function ingressTagTitle(tag) {
	return Ltxt(tag + ' 隧道入口 · 方向按家庭宽带出口统计（访问家里影音/NAS 记为宽带上传）', tag + ' tunnel ingress · Directions reflect home WAN exit (LAN media/NAS counts as WAN upload)');
}

function ingressTagHtml(d) {
	if (!d || !d.ingress_tag) return '';
	var tag = String(d.ingress_tag);
	return '<span class="zora-ingress-tag' + (d.ingress ? (' is-' + esc(d.ingress)) : '') + '" title="' + esc(ingressTagTitle(tag)) + '">' + esc(tag) + '</span>';
}

function setInspMetaWithRate(metaParts, upBps, dnBps, tipText) {
	var metaEl = dom.byId('zora-insp-meta'), rateEl = dom.byId('zora-insp-rate');
	if (metaEl) {
		setTextIf(metaEl, metaParts.join(' · '));
		var tip = tipText ? String(tipText) : '';
		if (tip) {
			if (metaEl.getAttribute('data-tip') !== tip) metaEl.setAttribute('data-tip', tip);
		} else if (metaEl.hasAttribute('data-tip')) {
			metaEl.removeAttribute('data-tip');
		}
	}
	if (rateEl) {
		var rateHtml = buildLiveRatePillHtml(upBps, dnBps);
		if (rateEl._zoraRateHtml !== rateHtml) {
			rateEl.innerHTML = rateHtml;
			rateEl._zoraRateHtml = rateHtml;
		}
	}
}

function calcAppBarPcts(pct, up, dn, quad) {
	pct = Math.max(0, Math.min(100, Number(pct) || 0));
	var q = readAppQuad(quad);
	if (q && pct > 0) {
		var vals = [q.dd, q.pd, q.du, q.pu], active = [], i;
		for (i = 0; i < 4; i++) if (vals[i] > 0) active.push(i);
		var ws = [0, 0, 0, 0];
		if (active.length === 1) {
			ws[active[0]] = Number(pct.toFixed(2));
		} else {
			var minSeg = Math.min(1.2, (pct / active.length) * 0.35), deficit = 0, slack = 0, maxIdx = active[0];
			for (i = 0; i < active.length; i++) {
				var idx = active[i], raw = (vals[idx] / q.sum) * pct;
				if (raw < minSeg) { ws[idx] = minSeg; deficit += (minSeg - raw); }
				else { ws[idx] = raw; slack += (raw - minSeg); }
				if (vals[idx] > vals[maxIdx]) maxIdx = idx;
			}
			if (deficit > 0 && slack > 0) {
				for (i = 0; i < active.length; i++) {
					var j = active[i];
					if (ws[j] > minSeg) ws[j] -= deficit * ((ws[j] - minSeg) / slack);
				}
			}
			var rSum = 0;
			for (i = 0; i < 4; i++) { ws[i] = ws[i] > 0 ? Number(ws[i].toFixed(2)) : 0; rSum += ws[i]; }
			var diff = Number((pct - rSum).toFixed(2));
			if (diff !== 0 && ws[maxIdx] + diff > 0) ws[maxIdx] = Number((ws[maxIdx] + diff).toFixed(2));
		}
		return {
			mode: 'quad', dual: true, split: active.length > 1, pct: pct,
			ddPct: ws[0], pdPct: ws[1], duPct: ws[2], puPct: ws[3],
			dnPct: Number((ws[0] + ws[1]).toFixed(2)), upPct: Number((ws[2] + ws[3]).toFixed(2))
		};
	}
	up = Math.max(0, Number(up) || 0);
	dn = Math.max(0, Number(dn) || 0);
	var sum = up + dn;
	if (sum <= 0) return { mode: 'legacy', dual: false, split: false, pct: pct, ddPct: 0, pdPct: 0, duPct: 0, puPct: 0, dnPct: 0, upPct: 0 };
	if (dn <= 0) return { mode: 'dual', dual: true, split: false, pct: pct, ddPct: 0, pdPct: 0, duPct: 0, puPct: 0, dnPct: 0, upPct: pct };
	if (up <= 0) return { mode: 'dual', dual: true, split: false, pct: pct, ddPct: 0, pdPct: 0, duPct: 0, puPct: 0, dnPct: pct, upPct: 0 };
	var dnW = (dn / sum) * pct, upW = pct - dnW;
	var minDual = Math.min(1.5, pct * 0.25);
	if (dnW < minDual) { dnW = minDual; upW = Math.max(0, pct - dnW); }
	else if (upW < minDual) { upW = minDual; dnW = Math.max(0, pct - upW); }
	return { mode: 'dual', dual: true, split: true, pct: pct, ddPct: 0, pdPct: 0, duPct: 0, puPct: 0, dnPct: Number(dnW.toFixed(2)), upPct: Number(upW.toFixed(2)) };
}

function buildAppBarHtml(pct, up, dn, legacyBg, quad) {
	var b = calcAppBarPcts(pct, up, dn, quad);
	if (b.mode === 'quad') {
		var tip4 = fmtDirTip(up, dn, quad), segs4 = '';
		if (b.ddPct > 0) segs4 += '<div class="zora-app-fill is-dd" style="width:' + b.ddPct + '%"></div>';
		if (b.pdPct > 0) segs4 += '<div class="zora-app-fill is-pd" style="width:' + b.pdPct + '%"></div>';
		if (b.duPct > 0) segs4 += '<div class="zora-app-fill is-du" style="width:' + b.duPct + '%"></div>';
		if (b.puPct > 0) segs4 += '<div class="zora-app-fill is-pu" style="width:' + b.puPct + '%"></div>';
		return '<div class="zora-app-track is-quad' + (b.split ? ' is-split' : '') + '"' + (tip4 ? (' title="' + esc(tip4) + '"') : '') + '>' + segs4 + '</div>';
	}
	if (!b.dual) {
		return '<div class="zora-app-track"><div class="zora-app-fill" style="width:' + b.pct + '%;background:' + (legacyBg || 'var(--accent)') + '"></div></div>';
	}
	var tip = fmtDirTip(up, dn), segs = '';
	if (b.dnPct > 0) segs += '<div class="zora-app-fill is-dn" style="width:' + b.dnPct + '%"></div>';
	if (b.upPct > 0) segs += '<div class="zora-app-fill is-up" style="width:' + b.upPct + '%"></div>';
	return '<div class="zora-app-track is-dual' + (b.split ? ' is-split' : '') + '"' + (tip ? (' title="' + esc(tip) + '"') : '') + '>' + segs + '</div>';
}

// Apple Screen-Time harmonious 6-color studio palette (Top 5 apps + muted Other)
var DA_PALETTE = ['#0A84FF', '#30B0C7', '#34C759', '#FF9F0A', '#AF52DE', '#8E8E93'];

function fmtMins(m) {
	m = Math.floor(Number(m) || 0);
	if (m <= 0) return T('da.less_1m');
	var h = Math.floor(m / 60), rm = m % 60;
	return (h > 0 && rm > 0) ? (h + 'h ' + rm + 'm') : (h > 0 ? (h + 'h') : (rm + 'm'));
}
function fmtHHMM(ts) { return (Number(ts) || 0) ? dom.fmtClockHM(ts) : ''; }
function fmtHHMMSS(ts) { return (Number(ts) || 0) ? dom.fmtClockHMS(ts) : ''; }
function isDomainHost(h) {
	if (!h || typeof h !== 'string') return false;
	var s = h.trim();
	return !!(s && s.indexOf('.') >= 0 && s.indexOf(':') < 0 && !/^\d{1,3}(\.\d{1,3}){3}$/.test(s));
}
/* Per-DSCP capsule classes: sibling DSCPs sharing an HFSC tier stay distinguishable. */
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
/* Security event pill semantics: pass/fail first, then event kind (danger -> ok -> warn -> neutral). */
function securityPillCls(kind, result) {
	var k = String(kind || '').trim().toLowerCase(), r = String(result || '').trim().toLowerCase();
	if (r === 'failure' || r === 'failed' || r === 'fail' || r === 'error' || r === 'deny' || r === 'denied' || r === 'reject' || r === 'rejected') return 'is-danger';
	if (r === 'success' || r === 'ok' || r === 'allow' || r === 'allowed' || r === 'pass' || r === 'passed') return 'is-ok';
	if (r === 'warn' || r === 'warning' || r === 'suspect' || r === 'suspicious' || r === 'pending') return 'is-warn';
	if (/(unblock|unlock|release|trust|allow|success|pass|healthy|synced)/.test(k)) return 'is-ok';
	if (/(block|ban|fail|error|deny|reject|drop|attack|kill|lock)/.test(k)) return 'is-danger';
	if (/(warn|suspect|pending|review|drift|mismatch|unknown)/.test(k)) return 'is-warn';
	return '';
}

var VALID_SORTS = { total_desc: 1, total_asc: 1, proxy_desc: 1, proxy_asc: 1, direct_desc: 1, direct_asc: 1, live_desc: 1 };

var SVG_CHEVRON_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
var SVG_CHEVRON_DOWN = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
function rangeTriggerInner(text) {
	return '<span class="zora-range-trigger-lbl">' + esc(text) + '</span><span class="zora-range-trigger-chev" aria-hidden="true">' + SVG_CHEVRON_DOWN + '</span>';
}
var SVG_ARROW_LEFT = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
var SVG_COPY = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var SVG_REFRESH = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
var SVG_BENTO_GRID = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
var SVG_SEARCH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
var SVG_CLOSE_X = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var SVG_SHIELD_OK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>';
var SVG_CLOCK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>';
var SVG_GATEWAY_HOST = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="13" width="20" height="7" rx="2"/><path d="M6 13V7a2 2 0 0 1 2-2M18 13V7a2 2 0 0 0-2-2M12 13V4"/><circle cx="6.5" cy="16.5" r="0.8" fill="currentColor"/><circle cx="10.5" cy="16.5" r="0.8" fill="currentColor"/><path d="M15 16.5h3.5"/></svg>';
var SVG_EDIT_PEN = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
var SVG_SETTINGS_SM = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
var SVG_APPS_CAL = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
var ACT_SVG_ATTRS = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
var ACT_ICO_SHIELD_CHECK = '<svg ' + ACT_SVG_ATTRS + '><path d="M12 3 4.5 6v5.2c0 4.7 3.2 7.8 7.5 9.8 4.3-2 7.5-5.1 7.5-9.8V6L12 3Z"/><polyline points="8.5 12 11 14.5 15.5 9.5"/></svg>';
var ACT_ICO_BAN = '<svg ' + ACT_SVG_ATTRS + '><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>';
var ACT_ICO_UNLOCK = '<svg ' + ACT_SVG_ATTRS + '><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></svg>';

function parseSchedule(sched, schedStr) {
	if (sched && typeof sched === 'object' && sched.start && (sched.stop || sched.end)) {
		var days = Array.isArray(sched.days) && sched.days.length ? sched.days.map(Number).filter(function(n) { return n >= 1 && n <= 7; }) : [1, 2, 3, 4, 5, 6, 7];
		days.sort(function(a, b) { return a - b; });
		return { start: String(sched.start), stop: String(sched.stop || sched.end), days: days };
	}
	var raw = String(schedStr || '').trim();
	if (!raw || raw.toLowerCase() === 'always') return null;
	var atIdx = raw.indexOf('@'), win = atIdx >= 0 ? raw.slice(0, atIdx) : raw, dPart = atIdx >= 0 ? raw.slice(atIdx + 1) : '';
	var m = win.match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
	if (!m) return null;
	var ds = dPart ? dPart.split(',').map(Number).filter(function(n) { return n >= 1 && n <= 7; }) : [1, 2, 3, 4, 5, 6, 7];
	if (!ds.length) ds = [1, 2, 3, 4, 5, 6, 7];
	ds.sort(function(a, b) { return a - b; });
	return { start: m[1], stop: m[2], days: ds };
}
function fmtScheduleRange(schedObj) { return schedObj ? (schedObj.start + '–' + schedObj.stop) : ''; }
function fmtScheduleDays(days) {
	if (!Array.isArray(days) || !days.length) return T('da.sched_daily');
	var key = days.join(',');
	if (key === '1,2,3,4,5,6,7') return T('da.sched_daily');
	if (key === '1,2,3,4,5') return T('da.sched_weekdays');
	if (key === '6,7') return T('da.sched_weekends');
	return days.map(function(d) { return T('da.day_' + d); }).join(' ');
}
function buildScheduleStr(start, stop, days) {
	var seen = {}, clean = [];
	(days || []).forEach(function(d) { var n = Number(d); if (n >= 1 && n <= 7 && !seen[n]) { seen[n] = true; clean.push(n); } });
	clean.sort(function(a, b) { return a - b; });
	return start + '-' + stop + '@' + clean.join(',');
}
function buildBlockStatusBadge(isBlk, isSched, blkActive, schedObj) {
	if (!isBlk) return '';
	if (!isSched) return hBadge(T('da.blocked'), 'is-danger');
	var rng = fmtScheduleRange(schedObj);
	return blkActive ? hBadge(T('da.sched_blocking') + ' ' + rng, 'is-danger tabular') : hBadge(T('da.sched_waiting') + ' ' + rng, 'is-warn tabular');
}
function buildSchedEditorHtml(opts) {
	var dayNamesFull = isEn() ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
	var schedObj = opts.schedObj, initMode = (!opts.isBlk || opts.isSched) ? 'timed' : 'always';
	var initStart = (schedObj && schedObj.start) || '22:00', initStop = (schedObj && schedObj.stop) || '07:00';
	var initDays = (schedObj && schedObj.days) || [1, 2, 3, 4, 5, 6, 7], dayMap = {};
	initDays.forEach(function(d) { dayMap[d] = true; });
	var dayKey = initDays.join(',');
	var dayPills = [1, 2, 3, 4, 5, 6, 7].map(function(d) {
		return hBtn('zora-da-day-pill' + (dayMap[d] ? ' is-on' : ''), esc(T('da.day_' + d)), { 'data-da-sday': d, title: dayNamesFull[d - 1], 'aria-pressed': dayMap[d] ? 'true' : 'false' });
	}).join('');
	var rootAttrs = { 'class': 'zora-da-sched-editor' + (opts.extraCls ? ' ' + opts.extraCls : ''), 'data-da-mode': initMode };
	if (opts.panelApp) rootAttrs['data-da-sched-panel'] = opts.panelApp;
	var saveAttrs = opts.saveApp ? { 'data-da-ssave': opts.saveApp } : { 'data-da-ssave': true };
	return hEl('div', rootAttrs, [
		hRow('zora-da-sched-head', [
			'<span class="zora-da-sched-title">' + SVG_CLOCK + '<span>' + esc(T('da.sched_title')) + '</span></span>',
			hRow('seg-control zora-mini-seg', [
				hBtn('seg-btn' + (initMode === 'always' ? ' is-active' : ''), esc(T('da.sched_always')), { 'data-da-smode': 'always' }),
				hBtn('seg-btn' + (initMode === 'timed' ? ' is-active' : ''), esc(T('da.sched_timed')), { 'data-da-smode': 'timed' })
			])
		]),
		hRow('zora-collapse' + (initMode === 'always' ? '' : ' is-open'), [
			hRow('zora-collapse-inner zora-da-sched-body', [
				zui.buildTimeTrackHtml({ start: initStart, stop: initStop, startAttr: 'data-da-sstart', stopAttr: 'data-da-sstop' }),
				hRow('zora-da-sched-presets', [
					hPill(T('da.sched_daily'), dayKey === '1,2,3,4,5,6,7' ? 'is-live' : '', { tag: 'button', 'data-da-spreset': 'daily' }),
					hPill(T('da.sched_weekdays'), dayKey === '1,2,3,4,5' ? 'is-live' : '', { tag: 'button', 'data-da-spreset': 'weekdays' }),
					hPill(T('da.sched_weekends'), dayKey === '6,7' ? 'is-live' : '', { tag: 'button', 'data-da-spreset': 'weekends' })
				]),
				hRow('zora-da-day-pills', dayPills)
			])
		], initMode === 'always' ? { 'aria-hidden': 'true', inert: '' } : { 'aria-hidden': 'false' }),
		hRow('zora-da-sched-foot', [
			hBtn('btn-ghost is-sm zora-da-sched-cancel', esc(T('da.sched_cancel')), { 'data-da-scancel': true }),
			hBtn('btn-tactile is-primary is-sm zora-da-sched-save', esc(T('da.sched_save')), saveAttrs)
		])
	]);
}
function bindSchedEditor(panel, opts) {
	if (!panel) return;
	var syncPreset = function() {
		var picked = [];
		panel.querySelectorAll('[data-da-sday].is-on').forEach(function(p) { picked.push(Number(p.getAttribute('data-da-sday'))); });
		picked.sort(function(a, b) { return a - b; });
		var key = picked.join(',');
		panel.querySelectorAll('[data-da-spreset]').forEach(function(pb) {
			var pk = pb.getAttribute('data-da-spreset');
			pb.classList.toggle('is-live', (pk === 'daily' && key === '1,2,3,4,5,6,7') || (pk === 'weekdays' && key === '1,2,3,4,5') || (pk === 'weekends' && key === '6,7'));
		});
	};
	zui.bindTimeTrack(panel);
	panel.querySelectorAll('[data-da-smode]').forEach(function(mb) {
		mb.addEventListener('click', function() {
			var m = mb.getAttribute('data-da-smode');
			panel.setAttribute('data-da-mode', m);
			panel.querySelectorAll('[data-da-smode]').forEach(function(b) { b.classList.toggle('is-active', b === mb); });
			var bEl = panel.querySelector('.zora-collapse');
			if (bEl) {
				var open = (m !== 'always');
				bEl.classList.toggle('is-open', open);
				bEl.setAttribute('aria-hidden', open ? 'false' : 'true');
				bEl.inert = !open;
			}
		});
	});
	panel.querySelectorAll('[data-da-spreset]').forEach(function(pb) {
		pb.addEventListener('click', function() {
			var pk = pb.getAttribute('data-da-spreset');
			var set = pk === 'weekdays' ? { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 } : (pk === 'weekends' ? { 6: 1, 7: 1 } : { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 });
			panel.querySelectorAll('[data-da-sday]').forEach(function(db) {
				var on = !!set[Number(db.getAttribute('data-da-sday'))];
				db.classList.toggle('is-on', on);
				db.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			syncPreset();
		});
	});
	panel.querySelectorAll('[data-da-sday]').forEach(function(db) {
		db.addEventListener('click', function() {
			var on = !db.classList.contains('is-on');
			db.classList.toggle('is-on', on);
			db.setAttribute('aria-pressed', on ? 'true' : 'false');
			syncPreset();
		});
	});
	var cBtn = panel.querySelector('[data-da-scancel]');
	if (cBtn && opts.onCancel) cBtn.addEventListener('click', opts.onCancel);
	var sBtn = panel.querySelector('[data-da-ssave]');
	if (sBtn) {
		sBtn.addEventListener('click', function() {
			var ip = opts.getIp ? opts.getIp() : opts.ip;
			if (!ip) return;
			var appName = opts.getApp ? opts.getApp(sBtn) : (sBtn.getAttribute('data-da-ssave') || opts.app || '');
			var disp = formatAppName(appName) || appName;
			var mode = panel.getAttribute('data-da-mode') || 'timed', schedStr = '';
			if (mode === 'timed') {
				var sEl = panel.querySelector('[data-da-sstart]'), eEl = panel.querySelector('[data-da-sstop]');
				var sv = sEl ? String(sEl.value || '').trim() : '', ev = eEl ? String(eEl.value || '').trim() : '';
				var days = [];
				panel.querySelectorAll('[data-da-sday].is-on').forEach(function(db) { days.push(Number(db.getAttribute('data-da-sday'))); });
				if (!/^\d{2}:\d{2}$/.test(sv) || !/^\d{2}:\d{2}$/.test(ev) || sv === ev || !days.length) { toast(T('da.sched_invalid'), 'danger'); return; }
				schedStr = buildScheduleStr(sv, ev, days);
			}
			sBtn.disabled = true;
			zrpc.callQosAdd(ip, appName, 'block', schedStr).then(function() {
				if (opts.onSaved) opts.onSaved();
				toast(T(mode === 'timed' ? 'da.toast_scheduled' : 'da.toast_blocked', { app: disp }), 'ok');
				return opts.onRefresh ? opts.onRefresh() : null;
			}).catch(function(err) {
				sBtn.disabled = false;
				toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger');
			});
		});
	}
}

function copyText(txt, label) {
	if (!txt) return;
	dom.copyText(txt, function() { toast(T('common.copy_item', { name: label || txt }), 'ok'); }, function() { toast(Ltxt('复制失败，请手动选中复制', 'Copy failed, please copy manually'), 'warn'); });
}
function dismissDynamicOverlay(el) {
	if (!el || el.getAttribute('data-zora-closing') === '1') return;
	el.setAttribute('data-zora-closing', '1');
	el.removeAttribute('id');
	el.classList.remove('is-open');
	setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 180);
}
function positionAnchoredPopover(pop, anchor, fallbackW, fallbackH) {
	if (window.innerWidth <= 760 || !anchor) { pop.style.setProperty('--zora-pop-origin', 'bottom center'); return; }
	var r = anchor.getBoundingClientRect();
	var popW = pop.offsetWidth || Math.min(fallbackW || 340, window.innerWidth - 24);
	var popH = pop.offsetHeight || (fallbackH || 320);
	var left = Math.min(window.innerWidth - popW - 12, Math.max(12, r.right - popW));
	var top = r.bottom + 8, originY = 'top';
	if (top + popH > window.innerHeight - 12) {
		var aboveTop = r.top - popH - 8;
		if (aboveTop >= 12) { top = aboveTop; originY = 'bottom'; }
		else { top = Math.max(12, window.innerHeight - popH - 12); if ((top + popH / 2) < (r.top + r.height / 2)) originY = 'bottom'; }
	}
	pop.style.left = Math.round(left) + 'px';
	pop.style.top = Math.round(top) + 'px';
	var relX = (r.left + r.width / 2) - left;
	pop.style.setProperty('--zora-pop-origin', originY + ' ' + (relX < popW * 0.38 ? 'left' : (relX > popW * 0.62 ? 'right' : 'center')));
}
function fmtOrbHwInfo(gw) {
	gw = gw || {};
	var cpuShort = String(gw.cpu_model || '').trim().replace(/\(R\)|\(TM\)|®|™/gi, '').replace(/\b(Intel|AMD|GenuineIntel|AuthenticAMD|CPU|Processor)\b/gi, '').replace(/@.*$/, '').replace(/\s+/g, ' ').trim();
	if (cpuShort.length > 18) cpuShort = cpuShort.split(' ').slice(0, 2).join(' ');
	var chip = cpuShort || gw.arch || gw.model || '', cores = gw.cpu_cores ? (gw.cpu_cores + 'C') : '';
	var osVer = String(gw.openwrt_ver || '').replace(/\s+r\d+[-a-z0-9]*/i, '').replace(/\s+Compiled\s+by\b.*$/i, '').trim();
	var kernM = String(gw.kernel || '').match(/^\d+\.\d+/);
	var kern = kernM ? ('Linux ' + kernM[0]) : (gw.kernel ? ('Linux ' + gw.kernel) : '');
	return {
		line: [chip, cores, osVer, kern].filter(Boolean).join(' · '),
		title: [gw.model, gw.cpu_model, gw.arch, gw.openwrt_ver, gw.kernel ? ('Linux ' + gw.kernel) : ''].filter(Boolean).join(' · ')
	};
}
function parseRoute(rawHash) {
	var h = String(rawHash || '').replace(/^#/, '');
	if (!h || h === 'dashboard' || h === 'overview') return { surface: 'dashboard', edit: false, section: 'appearance' };
	if (h === 'edit') return { surface: 'dashboard', edit: true, section: 'appearance' };
	if (h === 'settings') return { surface: 'settings', edit: false, section: 'appearance' };
	if (h.indexOf('settings:') === 0) return { surface: 'settings', edit: false, section: zsettings.normalizeSection(h.slice(9)) };
	var legacy = { guard: 'guard', ips: 'guard', logs: 'guard', feeds: 'feeds', qos: 'qos', tags: 'qos', apps: 'qos', wg: 'wg', tunnel: 'wg', notify: 'notify', alerts: 'notify', system: 'system' };
	return legacy[h] ? { surface: 'settings', edit: false, section: legacy[h] } : { surface: 'dashboard', edit: false, section: 'appearance' };
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		var route = parseRoute(window.location.hash), self = this, savedEpSort = 'active';
		try {
			var _epS = localStorage.getItem('zora_ep_sort');
			if (_epS === 'active' || _epS === 'bytes' || _epS === 'time') savedEpSort = _epS;
		} catch (_) {}
		Object.assign(this, {
			surface: route.surface, editMode: route.edit, settingsSection: route.section,
			pollSec: zrpc.getPollIntervalSec(), slowPollSec: readSlowPollSec(), pollTick: 0, livePaused: false,
			layout: zrpc.loadBentoLayout(), trafficRange: 'today', customStart: '', customEnd: '',
			_trafficReqSeq: 0, _slowReqSeq: 0, _appsReqSeq: 0, _trendDrawerSeq: 0,
			_fastInFlight: false, _fastPromise: null, _slowInFlight: false, _slowPromise: null, _queuedSlowRefresh: false, _queuedSlowPromise: null,
			clientsFilter: 'all', clientsSort: 'total_desc', clientsQuery: '', clientsSearchOpen: false,
			trendMode: '4way', trendSelectedIdx: null, _trendState: null, trendDrawerIdx: null, trendDrawerSort: 'total', _trendDrawerData: null,
			appsRange: 'today', appsCustomStart: '', appsCustomEnd: '', appsViewMode: 'app', _inspStack: [], activeDrawerIp: null, activeDrawerMac: null,
			_inspTab: 'overview', _inspAppTab: 'devices', _inspDevAppSchedOpen: false, _inspAppsRange: 'today', _inspAppsMetric: 'bytes', _inspAppsHour: null, _inspAppsPinnedHour: null,
			_inspAppsToken: 0, _inspEpToken: 0, _inspEpRefresh: null, _inspEpBusy: false, _inspEpSort: savedEpSort, _inspEpExpanded: {},
			_inspDevFlowsToken: 0, _inspDevFlowsRefresh: null, _inspDevFlowsBusy: false, _inspDevFlowsExpanded: false, _inspDevFlowsPaused: false,
			timeSliceDrawerEl: null, _timeSliceSeq: 0, _timeSliceData: null, _timeSliceTs: 0, _timeSliceSource: '', _timeSliceWinSec: 30, _tsView: 'device', _tsExpanded: { apps: false, flows: false, dns: false }, _tsLastData: null, _onTimeSlice: null, _onOpenSettings: null,
			_tweens: {}, _cardObserver: null, _uptimeBaseSec: null, _uptimeSyncedAt: 0, _uptimeTimer: null,
			dash: {}, trafficClients: {}, trafficTrend: {}, health: {}, selfcheck: {}, devInv: [], devInvByMac: {}, devInvByIp: {},
			appStats: {}, qosRules: [], logEntries: [], ingressRadar: {}, eventsTab: null, _eventsTabPicked: false,
			tagData: {}, flowsData: {}, capabilities: {}, appList: [], updateInfo: null, _updateCheckScheduled: false, _wallpaperLoaded: false,
			lastSlowFetch: 0, dashboardLoaded: false, _needSlowRefetch: false,
			themeOnly: !hasZoraCore(), _lastInvRes: null
		});
		if (this.themeOnly) return Promise.resolve([]);
		if (typeof zrpc.callCustomIconsGet === 'function') {
			zrpc.callCustomIconsGet().then(function(r) {
				if (r && r.icons && Object.keys(r.icons).length) {
					zicons.hydrateCustomIcons(r.icons);
					if (self.rootEl && self.surface === 'dashboard') self._rerenderDeviceIconSurfaces();
				}
			}).catch(function() {});
		}
		this.bentoLayout = this.layout;
		this.zwidgets = zwidgets.create(this); this.zlivechart = zlivechart.create(this);
		this.zproxymap = zproxymap.create(this); this.zdevtimeline = zdevtimeline.create(this);

		if (this.surface === 'settings') {
			return safeCall(zrpc.callCapabilities()).then(function(cap) {
				cap = cap || {};
				if (Object.keys(cap).length) self._applyLiveCapabilities(cap);
				return Promise.all([safeCall(zrpc.hydrateRemotePrefs()), safeCall(zrpc.callList('0'))]).then(function(r) {
					var inv = r[1] || {};
					if (!Object.keys(cap).length && !Object.keys(inv).length) { self.themeOnly = true; return []; }
					self.capabilities = cap;
					self.applyRemotePrefs(r[0]);
					return [];
				});
			});
		}
		this.dashboardLoaded = true;
		var prevVisible = {};
		this.layout.forEach(function(w) { prevVisible[w.id] = w.visible !== false; });
		return Promise.all([safeCall(zrpc.hydrateRemotePrefs()), safeCall(zrpc.callCapabilities())]).then(function(initial) {
			var rp = initial[0], cap = initial[1] || {};
			if (Object.keys(cap).length) {
				self.capabilities = cap;
				self._applyLiveCapabilities(cap);
			}
			var hasRp = !!(rp && typeof rp === 'object' && Object.keys(rp).length > 0);
			if (hasRp) {
				self.applyRemotePrefs(rp, prevVisible);
				self._needSlowRefetch = false;
			}
			return self.fetchAllDashboardData(true).then(function() {
				var noCaps = !self.capabilities || Object.keys(self.capabilities).length === 0;
				var noList = !self._lastInvRes || Object.keys(self._lastInvRes).length === 0;
				if (!hasRp && noCaps && noList) {
					self.themeOnly = true;
					return [];
				}
				if (!hasRp) {
					self.applyRemotePrefs(rp, prevVisible);
					self._needSlowRefetch = false;
				}
				return [];
			});
		});
	},

	_applyLiveCapabilities: function(caps) {
		if (!caps || typeof caps !== 'object' || !Object.keys(caps).length) return;
		var ok = caps.supports_1s_sampling === true;
		if (typeof zrpc.setLive1sSupport === 'function') zrpc.setLive1sSupport(ok);
		this._supports1s = ok;
		if (this.settingsCtrl && caps) this.settingsCtrl.caps = caps;
		if (window.ZoraShell && typeof window.ZoraShell.applyLive1sSupportUI === 'function') window.ZoraShell.applyLive1sSupportUI(ok);
		var cur = zrpc.getPollIntervalSec();
		if (cur !== this.pollSec) {
			this.pollSec = cur;
			this.pollTick = 0;
			if (this.surface === 'dashboard') this.updateClientsHeader();
		}
	},

	wants1sSampling: function() {
		return !this.livePaused && !document.hidden && this.pollSec === 1
			&& !!(this.capabilities && this.capabilities.supports_1s_sampling === true);
	},

	applyRemotePrefs: function(remotePrefs, prevVisible) {
		if (!remotePrefs || typeof remotePrefs !== 'object') remotePrefs = {};
		var hasLS = function(k) { try { return !!localStorage.getItem(k); } catch (e) { return false; } };
		if ((remotePrefs.lang === 'auto' || remotePrefs.lang === 'zh' || remotePrefs.lang === 'en') && !hasLS(zi18n.STORAGE_KEY)) {
			if (remotePrefs.lang === 'auto' || zi18n.getLangPref() !== remotePrefs.lang || zi18n.getLang() !== remotePrefs.lang) zi18n.setLang(remotePrefs.lang);
		}
		if ((remotePrefs.wallpaper === 'bing' || remotePrefs.wallpaper === 'solid' || remotePrefs.wallpaper === 'custom') && !hasLS('zora_wallpaper')) {
			zrpc.setWallpaperMode(remotePrefs.wallpaper, true);
		}
		if (typeof remotePrefs.wallpaper_url === 'string' && typeof zrpc.setCustomWallpaperUrl === 'function' && !hasLS('zora_wallpaper_url') && remotePrefs.wallpaper_url) {
			zrpc.setCustomWallpaperUrl(remotePrefs.wallpaper_url, true);
		}
		if ((remotePrefs.surface === 'flat' || remotePrefs.surface === 'liquid') && !hasLS('zora_surface')) {
			if (typeof zrpc.applySurfaceMode === 'function') zrpc.applySurfaceMode(remotePrefs.surface);
		}
		if (remotePrefs.poll_sec !== undefined && remotePrefs.poll_sec !== null && remotePrefs.poll_sec !== '') {
			var pSec = Number(remotePrefs.poll_sec);
			var pNorm = (pSec === 1 || pSec === 2 || pSec === 5 || pSec === 10) ? pSec : 2;
			this.pollSec = (typeof zrpc.setPollIntervalSec === 'function') ? zrpc.setPollIntervalSec(pNorm, true) : pNorm;
		}
		if (remotePrefs.slow_poll_sec !== undefined && remotePrefs.slow_poll_sec !== null && remotePrefs.slow_poll_sec !== '') {
			var spSec = Number(remotePrefs.slow_poll_sec);
			var spNorm = (spSec === 5 || spSec === 15 || spSec === 30) ? spSec : 15;
			this.slowPollSec = (typeof zrpc.setSlowPollIntervalSec === 'function') ? zrpc.setSlowPollIntervalSec(spNorm, true) : spNorm;
			if (this.surface === 'dashboard' && this.byId && this.byId('zora-orb-live-tag')) this.updateOrbCard();
		}
		if (remotePrefs.dns_poll_sec !== undefined && remotePrefs.dns_poll_sec !== null && remotePrefs.dns_poll_sec !== '') {
			var dpSec = Number(remotePrefs.dns_poll_sec);
			var dpNorm = (dpSec === 0 || dpSec === 1 || dpSec === 3 || dpSec === 10) ? dpSec : 3;
			if (typeof zrpc.setDnsPollSec === 'function') zrpc.setDnsPollSec(dpNorm, true);
		}
		if (remotePrefs.history_poll_sec !== undefined && remotePrefs.history_poll_sec !== null && remotePrefs.history_poll_sec !== '') {
			var hpSec = Number(remotePrefs.history_poll_sec);
			var hpNorm = (hpSec === 5 || hpSec === 15 || hpSec === 30) ? hpSec : 15;
			if (typeof zrpc.setHistoryPollSec === 'function') zrpc.setHistoryPollSec(hpNorm, true);
		}
		if (remotePrefs.site_probe_sec !== undefined && remotePrefs.site_probe_sec !== null && remotePrefs.site_probe_sec !== '') {
			var wpSec = Number(remotePrefs.site_probe_sec);
			var wpNorm = (wpSec === 0 || wpSec === 15 || wpSec === 30 || wpSec === 60) ? wpSec : 30;
			if (typeof zrpc.setSiteProbeSec === 'function') zrpc.setSiteProbeSec(wpNorm, true);
		}
		if (remotePrefs.evlog_poll_sec !== undefined && remotePrefs.evlog_poll_sec !== null && remotePrefs.evlog_poll_sec !== '') {
			var epSec = Number(remotePrefs.evlog_poll_sec);
			var epNorm = (epSec === 1 || epSec === 3 || epSec === 10) ? epSec : 3;
			if (typeof zrpc.setEvlogPollSec === 'function') zrpc.setEvlogPollSec(epNorm, true);
		}
		if (remotePrefs.sort && VALID_SORTS[remotePrefs.sort]) this.clientsSort = remotePrefs.sort;
		if (remotePrefs.trend_mode === '4way' || remotePrefs.trend_mode === 'direct') this.trendMode = remotePrefs.trend_mode;

		if (Array.isArray(remotePrefs.bento) && remotePrefs.bento.length) {
			var isPreV5 = zrpc.isPreV5Bento(remotePrefs.bento);
			var norm = isPreV5 ? zrpc.migratePreV5Bento(remotePrefs.bento) : zrpc.normalizeBentoLayout(remotePrefs.bento);
			zrpc.saveBentoLayout(norm, !isPreV5);
			this.layout = norm; this.bentoLayout = norm;
			if (prevVisible) {
				for (var i = 0; i < norm.length; i++) { if (norm[i].visible !== false && !prevVisible[norm[i].id]) { this._needSlowRefetch = true; break; } }
			}
			var gridEl = this.gridEl || dom.byId('zora-bento-grid');
			if (gridEl) {
				this.rebuildBentoGrid();
				this.updateAllWidgets(true);
				if (this._needSlowRefetch && this.surface === 'dashboard') {
					var self = this;
					this._needSlowRefetch = false;
					this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}
			}
		} else if (hasLS(zrpc.BENTO_STORAGE_KEY)) {
			zrpc.syncRemotePrefs({ bento: this.layout, poll_sec: this.pollSec, sort: this.clientsSort, trend_mode: this.trendMode });
		}
	},

	isWidgetVisible: function(id) { var c = this.getWidgetCfg(id); return c ? c.visible !== false : false; },
	getWidgetCfg: function(id) {
		for (var i = 0; i < this.layout.length; i++) if (this.layout[i].id === id) return this.layout[i];
		return null;
	},

	fetchFastTraffic: function() {
		var self = this;
		if (this._fastPromise) return this._fastPromise;
		var cs = this.trafficRange === 'custom' ? (this.customStart || '') : '', ce = this.trafficRange === 'custom' ? (this.customEnd || '') : '';
		var reqSeq = ++this._trafficReqSeq;
		this._fastInFlight = true;
		this._fastPromise = safeCall(zrpc.callTrafficLive(this.trafficRange, '', cs, ce, undefined, undefined, { want_1s: self.wants1sSampling() })).then(function(res) {
			self._fastInFlight = false; self._fastPromise = null;
			if (reqSeq === self._trafficReqSeq) {
				self.trafficClients = res || {}; self.trafficTrend = self.trafficClients;
				if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') self.zlivechart.ingestTraffic(self.trafficClients);
			}
			return true;
		}, function(err) { self._fastInFlight = false; self._fastPromise = null; throw err; });
		return this._fastPromise;
	},

	fetchSlowDashboard: function(forceSlow) {
		var self = this;
		if (this._slowPromise) {
			if (!forceSlow) return this._slowPromise;
			this._queuedSlowRefresh = true;
			if (!this._queuedSlowPromise) {
				var drain = function() {
					self._queuedSlowPromise = null;
					if (self._queuedSlowRefresh) { self._queuedSlowRefresh = false; return self.fetchSlowDashboard(true); }
					return false;
				};
				this._queuedSlowPromise = this._slowPromise.then(drain, drain);
			}
			return this._queuedSlowPromise;
		}
		this.lastSlowFetch = Date.now();
		var slowSeq = ++this._slowReqSeq;
		this._slowInFlight = true;

		var jobs = [], pushJob = function(p) { var i = jobs.length; jobs.push(safeCall(p)); return i; };
		var dashIdx = pushJob(zrpc.callDashboard()), healthIdx = pushJob(zrpc.callSysHealth()), invIdx = pushJob(zrpc.callList('0'));
		var appsIdx = -1, qosListIdx = -1, logsIdx = -1, tagIdx = -1, snapWants = [];
		['wan_pulse', 'autodirect', 'live_flows', 'dns_radar', 'groups_curfew', 'proxy_map', 'device_timeline'].forEach(function(mid) {
			if (self.isWidgetVisible(mid) && !(mid === 'live_flows' && self.zwidgets && self.zwidgets.flowsFrozen)) snapWants.push(mid);
		});
		if (this.isWidgetVisible('proxy_map')) snapWants.push('proxy_ledger');
		if (this.isWidgetVisible('events')) { snapWants.push('ingress_radar'); logsIdx = pushJob(zrpc.callLogList('25')); }
		var snapIdx = pushJob(snapWants.length > 0 ? zrpc.callModulesSnapshot(snapWants.join(',')) : zrpc.callCapabilities());
		if (this.isWidgetVisible('apps')) { appsIdx = pushJob(this.appsRange === 'custom' && this.appsCustomStart && this.appsCustomEnd ? zrpc.callAppStats('custom', this.appsCustomStart, this.appsCustomEnd) : zrpc.callAppStats(this.appsRange)); qosListIdx = pushJob(zrpc.callQosList()); }
		if (this.isWidgetVisible('qos')) tagIdx = pushJob(zrpc.callTagView());

		this._slowPromise = Promise.all(jobs).then(function(res) {
			self._slowInFlight = false; self._slowPromise = null;
			if (slowSeq === self._slowReqSeq) {
				self.selfcheck = {};
				if (dashIdx >= 0) self.dash = res[dashIdx] || {};
				if (healthIdx >= 0) {
					self.health = res[healthIdx] || {};
					var hGw = self.health.gateway || {}, hSys = self.health.system || {};
					var freshUp = (hGw.uptime_s != null) ? hGw.uptime_s : ((hSys.uptime_s != null) ? hSys.uptime_s : (self.dash && self.dash.uptime_s));
					if (freshUp != null) self.syncUptimeClock(freshUp);
				}
				if (invIdx >= 0) { self._lastInvRes = (res[invIdx] && typeof res[invIdx] === 'object') ? res[invIdx] : {}; self.devInv = self._lastInvRes.devices || []; self.rebuildDevInvIndex(); }
				if (snapIdx >= 0) {
					var snapRes = res[snapIdx] || {};
					if (snapWants.length > 0) {
						self.capabilities = snapRes.capabilities || {};
						self._applyLiveCapabilities(self.capabilities);
						var mods = snapRes.modules;
						if (mods) {
							if (self.zwidgets) self.zwidgets.ingestSnapshot(snapRes);
							if (self.zproxymap && mods.proxy_map) self.zproxymap.ingest(mods.proxy_map);
							if (self.zproxymap && mods.proxy_ledger) self.zproxymap.ingestLedger(mods.proxy_ledger);
							if (self.zdevtimeline && mods.device_timeline) self.zdevtimeline.ingest(mods.device_timeline);
							if (mods.ingress_radar) self.ingressRadar = mods.ingress_radar;
						}
					} else {
						self.capabilities = snapRes;
						self._applyLiveCapabilities(self.capabilities);
					}
				}
				if (appsIdx >= 0) { self.appStats = res[appsIdx] || {}; self.updateAppsHeader(); }
				if (qosListIdx >= 0) self.qosRules = (res[qosListIdx] && res[qosListIdx].rules) || [];
				if (logsIdx >= 0) self.logEntries = (res[logsIdx] && res[logsIdx].entries) || [];
				if (tagIdx >= 0) self.tagData = res[tagIdx] || {};
			}
			return true;
		}, function(err) { self._slowInFlight = false; self._slowPromise = null; throw err; });
		return this._slowPromise;
	},

	getSlowPollSecSafe: function() {
		var s = Number(this.slowPollSec);
		return (s === 5 || s === 15 || s === 30) ? s : readSlowPollSec();
	},
	getSlowPollMs: function() { return Math.max(5, Number(this.slowPollSec) || 15) * 1000; },
	formatOrbLiveTag: function() {
		return this.livePaused ? T('common.paused') : (this.getSlowPollSecSafe() + 's ' + T('common.sync'));
	},
	applySlowPollSec: function(sec) {
		var n = Number(sec);
		this.slowPollSec = (n === 5 || n === 15 || n === 30) ? n : readSlowPollSec();
		if (this.surface === 'dashboard') {
			this.updateOrbCard();
			if (!this.livePaused && !document.hidden && !this._slowInFlight && (Date.now() - this.lastSlowFetch >= this.getSlowPollMs())) {
				var self = this;
				this.fetchSlowDashboard(false).then(function(ok) { if (ok) self.updateAllWidgets(true); }).catch(function() {});
			}
		}
	},

	fetchAllDashboardData: function(forceSlow) {
		if (forceSlow) return Promise.all([this.fetchFastTraffic(), this.fetchSlowDashboard(true)]).then(function() { return { didSlow: true }; });
		var needSlow = (Date.now() - this.lastSlowFetch >= this.getSlowPollMs()), isHistorical = (this.trafficRange === 'yesterday' || this.trafficRange === 'custom');
		if (needSlow && !this._slowInFlight) {
			var slowJob = this.fetchSlowDashboard(false).catch(function() { return false; });
			if (isHistorical || this._fastInFlight) return slowJob.then(function(u) { return u ? { didSlow: true } : { didSlow: false, skipped: true }; });
			return Promise.all([this.fetchFastTraffic(), slowJob]).then(function(res) { return { didSlow: !!res[1] }; });
		}
		if (isHistorical || this._fastInFlight) return Promise.resolve({ didSlow: false, skipped: true });
		return this.fetchFastTraffic().then(function() { return { didSlow: false }; });
	},

	getWanDev: function() {
		var h = this.health || {}, gw = h.gateway || {}, d = this.dash || {};
		return gw.wan_dev || h.wan_dev || d.wan_dev || 'wan';
	},

	renderThemeOnly: function() {
		var self = this, root = E('div', { 'class': 'zora-overview-root zora-theme-only-wrap' });
		this.rootEl = root;
		var draw = function() {
			root.innerHTML = '';
			var ico = E('span', { 'class': 'zora-theme-only-ico', 'aria-hidden': 'true' });
			ico.innerHTML = '<svg width="20" height="20" viewBox="0 0 28 28" fill="none"><rect x="4" y="8" width="4.5" height="14" rx="2.25" fill="currentColor"/><rect x="10.5" y="4" width="4.5" height="20" rx="2.25" fill="currentColor"/><rect x="17" y="10" width="4.5" height="12" rx="2.25" fill="currentColor"/><circle cx="24" cy="7.5" r="2.2" fill="currentColor"/></svg>';
			var card = E('section', { 'class': 'zora-theme-only-card', 'aria-label': Ltxt('Zora 仅主题模式', 'Zora Theme-Only Mode') }, [
				E('div', { 'class': 'zora-theme-only-head' }, [
					ico,
					E('div', {}, [
						E('h2', { 'class': 'zora-theme-only-title' }, Ltxt('Zora 仅主题模式', 'Zora Theme-Only Mode')),
						E('span', { 'class': 'badge-pill' }, Ltxt('纯主题 · 未安装 zora-core', 'Theme-Only · zora-core not installed'))
					])
				]),
				E('p', { 'class': 'zora-theme-only-desc' }, Ltxt(
					'luci-theme-zora 正在为原生 LuCI 界面提供视觉主题。未检测到 zora-core 后端服务，因此此处不展示实时遥测与控制台卡片；所有原生 LuCI 页面、浅色/深色外观、语言切换与主题回退均可正常使用。',
					'luci-theme-zora is active for styling LuCI, and the optional zora-core backend is not installed. Telemetry and console widgets are disabled; all native LuCI pages, Light/Dark mode, language switching, and Theme Fallback work normally.'
				)),
				E('p', { 'class': 'zora-theme-only-hint' }, Ltxt(
					'如需启用 4 维实时流量、设备时间线、被动应用识别与防火墙控制台，请按需安装 zora-core 软件包。',
					'Install the optional zora-core package if you want 4-way live telemetry, device timeline, passive AppID, and the firewall console.'
				)),
				E('div', { 'class': 'zora-theme-only-acts' }, [
					E('a', { 'class': 'btn-tactile is-primary', 'href': L.url('admin/status/overview') }, Ltxt('前往 LuCI 状态总览', 'Go to LuCI Status Overview')),
					E('button', { 'type': 'button', 'class': 'btn-ghost', 'click': function() { if (window.ZoraShell && window.ZoraShell.openStudio) window.ZoraShell.openStudio(); } }, Ltxt('外观与主题回退', 'Appearance & Fallback'))
				])
			]);
			root.appendChild(card);
		};
		draw();
		if (!this._themeOnlyLangBound) {
			this._themeOnlyLangBound = true;
			window.addEventListener('zora:lang-changed', function() {
				if (self.rootEl && document.body.contains(self.rootEl)) draw();
			});
		}
		return root;
	},

	render: function() {
		if (this.themeOnly) return this.renderThemeOnly();
		var self = this, root = E('div', { 'class': 'zora-overview-root' });
		this.rootEl = root;
		this.dashWrapEl = E('div', { 'id': 'zora-surface-dashboard', 'class': 'dashboard-stack' });
		this.editToolbarEl = E('div', { 'id': 'zora-edit-toolbar', 'class': 'bento-edit-toolbar', 'hidden': 'hidden' });
		this.gridEl = E('div', { 'id': 'zora-bento-grid', 'class': 'bento-grid' });
		this.dashWrapEl.appendChild(this.editToolbarEl);
		this.dashWrapEl.appendChild(this.gridEl);
		this.settingsWrapEl = E('div', { 'id': 'zora-surface-settings', 'hidden': 'hidden' });
		this.settingsCtrl = zsettings.create({
			ov: this,
			section: this.settingsSection,
			onBack: function() { self.switchSurface('dashboard', false); },
			onSectionChange: function(sec) { self.settingsSection = sec; self.syncUrlHash(); },
			onPollChange: function(sec) { self.pollSec = sec; self.pollTick = 0; self.updateClientsHeader(); },
			onSlowPollChange: function(sec) { self.applySlowPollSec(sec); },
			onResetBento: function() {
				self.layout = zrpc.resetBentoLayout(); self.bentoLayout = self.layout;
				if (self.surface === 'dashboard') { self.rebuildBentoGrid(); self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); }); }
			}
		});
		root.appendChild(this.dashWrapEl); root.appendChild(this.settingsWrapEl);

		this.buildEditToolbar(); this.rebuildBentoGrid();
		this.mountDeviceDrawer(); this.mountTrendDrawer(); this.mountWidgetDrawer(); this.mountTimeSliceDrawer();
		if (this.zwidgets) this.zwidgets.mountOverlays();
		if (this.zproxymap) this.zproxymap.mountOverlays();
		this.bindEvents();

		this.switchSurface(this.surface, this.editMode, this.settingsSection, true);
		if (this.surface === 'dashboard') {
			this.updateAllWidgets(true);
			if (this._needSlowRefetch) { this._needSlowRefetch = false; this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); }); }
		}
		if (!this._pollAdded) {
			this._pollAdded = true;
			this._pollFn = function() {
				if (self.surface !== 'dashboard' || self.livePaused || document.hidden) return Promise.resolve();
				self.pollTick = (self.pollTick + 1) % Math.max(1, self.pollSec);
				if (self.pollTick !== 0) return Promise.resolve();
				return self.fetchAllDashboardData(false).then(function(meta) { if (!meta || !meta.skipped) self.updateAllWidgets(meta ? meta.didSlow : false); });
			};
			poll.add(this._pollFn, 1);
		}
		if (!this._updateCheckScheduled) {
			this._updateCheckScheduled = true;
			setTimeout(function() {
				if (self.rootEl && !document.body.contains(self.rootEl)) return;
				safeCall(zrpc.callUpdateCheck('')).then(function(res) {
					if (!res || !res.current) return;
					self.updateInfo = res;
					setTextIf(dom.byId('zora-footer-ver'), 'Zora v' + res.current);
					if (window.ZoraShell && window.ZoraShell.syncUpdateBadge) window.ZoraShell.syncUpdateBadge(res);
					if (self.surface === 'dashboard' && self.isWidgetVisible('orb')) self.updateOrbCard();
				});
			}, 1500);
		}
		if (!this._wallpaperLoaded) {
			this._wallpaperLoaded = true;
			zrpc.safeCall(zrpc.callWallpaperGet()).then(function(res) {
				if (!res || typeof res !== 'object') return;
				if (res.ready && res.url) {
					document.documentElement.style.setProperty('--zora-bing-url', "url('" + res.url + "')");
					document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + res.url + "')");
				}
				if (res.custom_ready && res.custom_url && !(typeof zrpc.getCustomWallpaperUrl === 'function' && zrpc.getCustomWallpaperUrl())) {
					document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
				}
			});
		}
		return root;
	},

	byId: function(id) { return (this.rootEl && this.rootEl.querySelector('[id="' + id + '"]')) || dom.byId(id); },

	syncUrlHash: function(usePush) {
		var h = this.surface === 'settings' ? ((this.settingsSection && this.settingsSection !== 'appearance') ? ('#settings:' + this.settingsSection) : '#settings') : (this.editMode ? '#edit' : '');
		var targetUrl = L.url('admin/zora') + h;
		try { if (usePush && window.location.hash !== h) history.pushState(null, '', targetUrl); else history.replaceState(null, '', targetUrl); } catch (e) {}
		window.dispatchEvent(new CustomEvent('zora:subview-changed', { detail: { sub: this.surface, section: this.settingsSection, edit: this.editMode } }));
	},

	switchSurface: function(surface, editMode, section, silent, forceDiscard) {
		var nextSurf = (surface === 'settings') ? 'settings' : 'dashboard', surfaceChanged = (this.surface !== nextSurf), self = this;
		if (!forceDiscard && this.surface === 'settings' && nextSurf === 'dashboard' &&
			this.settingsCtrl && typeof this.settingsCtrl.hasDirtyChanges === 'function' && this.settingsCtrl.hasDirtyChanges() &&
			typeof this.settingsCtrl.confirmDiscard === 'function') {
			// Restore URL hash and nav active state while confirmation is open (covers Dock/Topbar clicks)
			setTimeout(function() { if (self.surface === 'settings') self.syncUrlHash(false); }, 0);
			this.settingsCtrl.confirmDiscard(function() {
				self.switchSurface(nextSurf, editMode, section, false, true);
			});
			return;
		}
		if (surfaceChanged && nextSurf === 'dashboard' && this.settingsCtrl) {
			if (typeof this.settingsCtrl.clearDirtyMarks === 'function') this.settingsCtrl.clearDirtyMarks();
			if (typeof this.settingsCtrl.updateDirtyBar === 'function') this.settingsCtrl.updateDirtyBar();
		}
		this.surface = nextSurf;
		if (typeof editMode === 'boolean') this.editMode = (nextSurf === 'dashboard') ? editMode : false;
		if (section) this.settingsSection = zsettings.normalizeSection(section);
		this.dashWrapEl.hidden = (nextSurf !== 'dashboard');
		this.settingsWrapEl.hidden = (nextSurf !== 'settings');
		if (surfaceChanged) {
			var activeWrap = nextSurf === 'settings' ? this.settingsWrapEl : this.dashWrapEl;
			var inactiveWrap = nextSurf === 'settings' ? this.dashWrapEl : this.settingsWrapEl;
			if (inactiveWrap) clearTransientAnim(inactiveWrap, ['zora-sec-enter']);
			if (activeWrap) triggerTransientAnim(activeWrap, 'zora-sec-enter', ['zora-sec-enter'], 260);
		}
		if (nextSurf === 'settings') {
			this.setEditMode(false, true);
			this.settingsCtrl.mount(this.settingsWrapEl, this.settingsSection);
		} else {
			this.setEditMode(this.editMode, true);
			if (!this.dashboardLoaded) {
				this.dashboardLoaded = true;
				this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			} else {
				this.updateAllWidgets(true);
				if (Date.now() - this.lastSlowFetch >= this.getSlowPollMs()) this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			}
		}
		if (!silent) this.syncUrlHash(surfaceChanged);
		window.dispatchEvent(new CustomEvent('zora:bento-edit-state', { detail: { editing: this.editMode, surface: this.surface } }));
	},

	buildEditToolbar: function() {
		var self = this;
		this.editToolbarEl.innerHTML =
			hRow('bento-edit-tb-left', ['<span class="bento-edit-spark">' + SVG_BENTO_GRID + '</span>', '<div><div class="bento-edit-tb-title">' + esc(T('studio.editing_title')) + '</div><div class="bento-edit-tb-sub">' + esc(T('studio.editing_sub')) + '</div></div>']) +
			hRow('bento-edit-tb-actions', [
				hBtn('btn-tactile', '+ ' + esc(Ltxt('添加模块', 'Add Widget')), { id: 'zora-bento-add-btn' }),
				hBtn('btn-ghost', esc(T('studio.reset_layout')), { id: 'zora-bento-reset-btn' }),
				hBtn('btn-tactile is-primary', esc(T('studio.done_editing')), { id: 'zora-bento-done-btn' })
			]);
		this.editToolbarEl.querySelector('#zora-bento-add-btn').addEventListener('click', function() { self.openWidgetDrawer(); });
		this.editToolbarEl.querySelector('#zora-bento-reset-btn').addEventListener('click', function() {
			self.layout = zrpc.resetBentoLayout(); self.bentoLayout = self.layout;
			self.rebuildBentoGrid();
			self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
			toast(Ltxt('已恢复默认 12 列平衡布局', 'Default layout restored'), 'ok');
		});
		this.editToolbarEl.querySelector('#zora-bento-done-btn').addEventListener('click', function() {
			zrpc.saveBentoLayout(self.layout, false, true); self.setEditMode(false);
			toast(Ltxt('布局已保存', 'Layout saved'), 'ok');
		});
	},

	setEditMode: function(on, silent) {
		this.editMode = !!on && (this.surface === 'dashboard');
		if (this.editToolbarEl) this.editToolbarEl.hidden = !this.editMode;
		if (this.gridEl) {
			this.gridEl.classList.toggle('is-editing', this.editMode);
			var drag = this.editMode ? 'true' : 'false';
			this.gridEl.querySelectorAll('.bento-card[data-widget-id]').forEach(function(card) { card.setAttribute('draggable', drag); });
		}
		if (!silent) {
			this.syncUrlHash();
			window.dispatchEvent(new CustomEvent('zora:bento-edit-state', { detail: { editing: this.editMode, surface: this.surface } }));
		}
	},

	disconnectCardObserver: function() {
		if (this._cardObserver) { try { this._cardObserver.disconnect(); } catch (e) {} this._cardObserver = null; }
	},

	setupCardObserver: function() {
		this.disconnectCardObserver();
		if (typeof IntersectionObserver !== 'function') return;
		this._cardObserver = new IntersectionObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var entry = entries[i], card = entry.target, wasInView = card._zoraInView, nowInView = !!entry.isIntersecting;
				card._zoraInView = nowInView;
				card.classList.toggle('is-in-view', nowInView);
				if (nowInView && wasInView !== true) { try { card.dispatchEvent(new CustomEvent('zora:in-view')); } catch (e) {} }
			}
		}, { rootMargin: '80px 0px', threshold: 0.01 });
	},

	rebuildBentoGrid: function() {
		var self = this, metaMap = {};
		cancelAllTweens(this._tweens);
		this.setupCardObserver();
		this.gridEl.innerHTML = ''; this.cardEls = {};
		zrpc.getWidgetCatalog().forEach(function(w) { metaMap[w.id] = w; });
		this.layout.forEach(function(cfg) {
			if (cfg.visible === false || !metaMap[cfg.id]) return;
			var meta = metaMap[cfg.id];
			var card = E('article', {
				'class': 'bento-card bento-w-' + cfg.w + ' bento-h-' + cfg.h + ' bento-widget-' + cfg.id,
				'data-widget-id': cfg.id, 'data-w': String(cfg.w), 'data-h': String(cfg.h), 'draggable': self.editMode ? 'true' : 'false'
			});
			card.appendChild(self.buildEditStrip(cfg, meta));
			card.appendChild(self.buildWidgetShell(cfg, meta));
			card.appendChild(self.buildResizeHandle(cfg, card));
			self.bindCardDragEvents(card, cfg.id);
			self.cardEls[cfg.id] = card;
			self.gridEl.appendChild(card);
			if (self._cardObserver) { card._zoraObserved = true; self._cardObserver.observe(card); }
			else { card._zoraInView = true; card.classList.add('is-in-view'); }
		});
	},

	buildEditStrip: function(cfg, meta) {
		var self = this;
		var gripEl = E('span', { 'class': 'bento-drag-grip', 'title': Ltxt('拖拽交换卡片顺序', 'Drag to reorder'), 'aria-hidden': 'true' });
		gripEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
		var wGroup = E('div', { 'class': 'bento-pill-group' }, [{ w: 4, lbl: '1/3' }, { w: 6, lbl: '1/2' }, { w: 8, lbl: '2/3' }, { w: 12, lbl: Ltxt('通栏', 'Full') }].map(function(o) {
			return E('button', { 'type': 'button', 'class': 'bento-edit-pill' + (cfg.w === o.w ? ' is-active' : ''), 'data-set-w': String(o.w), 'click': function(ev) { ev.stopPropagation(); self.updateCardSize(cfg.id, o.w, cfg.h, true); } }, o.lbl);
		}));
		var hGroup = E('div', { 'class': 'bento-pill-group' }, [1, 2, 3].map(function(hv) {
			return E('button', { 'type': 'button', 'class': 'bento-edit-pill' + (cfg.h === hv ? ' is-active' : ''), 'data-set-h': String(hv), 'click': function(ev) { ev.stopPropagation(); self.updateCardSize(cfg.id, cfg.w, hv, true); } }, hv + 'x');
		}));
		var ops = E('div', { 'class': 'bento-pill-group' }, [
			makeIconBtn('<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>', 'bento-edit-pill', Ltxt('上移', 'Move up'), function(ev) { ev.stopPropagation(); self.moveWidget(cfg.id, -1); }),
			makeIconBtn('<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>', 'bento-edit-pill', Ltxt('下移', 'Move down'), function(ev) { ev.stopPropagation(); self.moveWidget(cfg.id, 1); }),
			makeIconBtn('<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>', 'bento-edit-pill is-remove', Ltxt('隐藏此模块', 'Hide widget'), function(ev) { ev.stopPropagation(); self.toggleWidgetVisibility(cfg.id, false); })
		]);
		return E('div', { 'class': 'bento-edit-strip' }, [E('div', { 'class': 'bento-edit-strip-left' }, [gripEl, E('span', { 'class': 'bento-edit-name' }, meta.title)]), wGroup, hGroup, ops]);
	},

	buildResizeHandle: function(cfg, card) {
		var self = this;
		var handle = E('button', { 'type': 'button', 'class': 'bento-resize-handle', 'title': Ltxt('拖拽调整卡片宽度与高度', 'Drag to resize'), 'aria-label': Ltxt('拖拽调整尺寸', 'Resize') });
		handle.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7l10 10M17 9v8H9"/></svg>';
		handle.addEventListener('pointerdown', function(ev) {
			if (!self.editMode) return;
			ev.preventDefault(); ev.stopPropagation();
			card.setAttribute('draggable', 'false');
			try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
			var gridRect = self.gridEl.getBoundingClientRect(), cardRect = card.getBoundingClientRect();
			var startX = ev.clientX, startY = ev.clientY, startW = cardRect.width, startH = cardRect.height;
			var cols = window.innerWidth <= 760 ? 1 : (window.innerWidth <= 960 ? 8 : 12);
			var colUnit = Math.max(40, (gridRect.width - 14 * (cols - 1)) / cols), rowUnit = 184;
			var hud = document.createElement('div');
			hud.className = 'bento-resize-hud mono';
			hud.textContent = Ltxt(cfg.w + '列 × ' + cfg.h + '行', cfg.w + 'c × ' + cfg.h + 'r');
			card.appendChild(hud); card.classList.add('is-resizing');
			var curW = cfg.w, curH = cfg.h, changed = false;
			var snapWidth = function(pxW) {
				var est = Math.max(1, Math.round((pxW + 14) / (colUnit + 14)));
				if (cols === 8) est = Math.round(est * 12 / 8);
				var ch = zrpc.VALID_WIDTHS, best = ch[0], bestD = Math.abs(est - best);
				for (var i = 1; i < ch.length; i++) { var d = Math.abs(est - ch[i]); if (d < bestD) { best = ch[i]; bestD = d; } }
				return best;
			};
			var onMove = function(me) {
				var nw = window.innerWidth <= 760 ? cfg.w : snapWidth(startW + me.clientX - startX);
				var nh = Math.max(1, Math.min(3, Math.round((startH + me.clientY - startY + 14) / (rowUnit + 14))));
				if (nw !== curW || nh !== curH) {
					curW = nw; curH = nh; changed = true;
					self.updateCardSize(cfg.id, nw, nh, false, true);
					hud.textContent = Ltxt(nw + '列 × ' + nh + '行', nw + 'c × ' + nh + 'r');
				}
			};
			var onUp = function() {
				try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
				handle.removeEventListener('pointermove', onMove); handle.removeEventListener('pointerup', onUp); handle.removeEventListener('pointercancel', onUp);
				if (hud.parentNode) hud.parentNode.removeChild(hud);
				card.classList.remove('is-resizing'); card.setAttribute('draggable', self.editMode ? 'true' : 'false');
				if (changed) { zrpc.saveBentoLayout(self.layout); self.updateWidget(cfg.id); }
			};
			handle.addEventListener('pointermove', onMove); handle.addEventListener('pointerup', onUp); handle.addEventListener('pointercancel', onUp);
		});
		return handle;
	},

	bindCardDragEvents: function(card, id) {
		var self = this;
		card.addEventListener('dragstart', function(ev) {
			if (!self.editMode) { ev.preventDefault(); return; }
			self.draggingWidgetId = id; card.classList.add('is-dragging');
			if (ev.dataTransfer) { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', id); }
		});
		card.addEventListener('dragover', function(ev) { if (!self.editMode || !self.draggingWidgetId || self.draggingWidgetId === id) return; ev.preventDefault(); card.classList.add('is-drag-over'); });
		card.addEventListener('dragleave', function() { card.classList.remove('is-drag-over'); });
		card.addEventListener('drop', function(ev) {
			if (!self.editMode) return;
			ev.preventDefault(); card.classList.remove('is-drag-over');
			var srcId = self.draggingWidgetId || (ev.dataTransfer && ev.dataTransfer.getData('text/plain'));
			if (srcId && srcId !== id) self.swapWidgets(srcId, id);
		});
		card.addEventListener('dragend', function() {
			self.draggingWidgetId = null;
			self.gridEl.querySelectorAll('.bento-card').forEach(function(c) { c.classList.remove('is-dragging', 'is-drag-over'); });
		});
	},

	updateCardSize: function(id, w, h, persist, skipRender) {
		var cfg = this.getWidgetCfg(id);
		if (!cfg) return;
		var flip = (!skipRender && this.gridEl) ? zui.captureFlip(this.gridEl.children) : [];
		cfg.w = w; cfg.h = h;
		var card = this.cardEls[id];
		if (card) {
			zrpc.VALID_WIDTHS.forEach(function(x) { card.classList.remove('bento-w-' + x); });
			zrpc.VALID_HEIGHTS.forEach(function(x) { card.classList.remove('bento-h-' + x); });
			card.classList.add('bento-w-' + w, 'bento-h-' + h);
			card.setAttribute('data-w', String(w)); card.setAttribute('data-h', String(h));
			card.querySelectorAll('[data-set-w]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-w')) === w); });
			card.querySelectorAll('[data-set-h]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-h')) === h); });
		}
		if (flip.length) zui.playFlip(flip, 300);
		if (persist) zrpc.saveBentoLayout(this.layout);
		if (!skipRender) this.updateWidget(id);
		if (window.ZoraShell && window.ZoraShell.syncScrollFades) requestAnimationFrame(function() { window.ZoraShell.syncScrollFades(); });
	},

	_reorderBentoDomWithFlip: function() {
		if (!this.gridEl) { this.rebuildBentoGrid(); this.updateAllWidgets(); return; }
		var flip = zui.captureFlip(this.gridEl.children);
		var allPresent = true;
		for (var i = 0; i < this.layout.length; i++) {
			var cfg = this.layout[i];
			if (cfg.visible === false) continue;
			if (!this.cardEls[cfg.id] || !this.cardEls[cfg.id].isConnected) { allPresent = false; break; }
		}
		if (!allPresent) { this.rebuildBentoGrid(); this.updateAllWidgets(); return; }
		for (var j = 0; j < this.layout.length; j++) {
			var c = this.layout[j];
			if (c.visible !== false && this.cardEls[c.id]) this.gridEl.appendChild(this.cardEls[c.id]);
		}
		zui.playFlip(flip, 300);
	},

	swapWidgets: function(idA, idB) {
		var iA = -1, iB = -1;
		for (var i = 0; i < this.layout.length; i++) { if (this.layout[i].id === idA) iA = i; if (this.layout[i].id === idB) iB = i; }
		if (iA < 0 || iB < 0) return;
		var tmp = this.layout[iA]; this.layout[iA] = this.layout[iB]; this.layout[iB] = tmp;
		zrpc.saveBentoLayout(this.layout); this._reorderBentoDomWithFlip();
	},

	moveWidget: function(id, dir) {
		var vis = [], pos = -1;
		for (var i = 0; i < this.layout.length; i++) if (this.layout[i].visible !== false) { if (this.layout[i].id === id) pos = vis.length; vis.push(i); }
		var tp = pos + dir;
		if (pos < 0 || tp < 0 || tp >= vis.length) return;
		var a = vis[pos], b = vis[tp], tmp = this.layout[a]; this.layout[a] = this.layout[b]; this.layout[b] = tmp;
		zrpc.saveBentoLayout(this.layout); this._reorderBentoDomWithFlip();
	},

	toggleWidgetVisibility: function(id, visible, silentUndo) {
		var cfg = this.getWidgetCfg(id);
		if (!cfg) return;
		var nextOn = !!visible, self = this;
		cfg.visible = nextOn;
		zrpc.saveBentoLayout(this.layout); this.rebuildBentoGrid();
		if (nextOn) this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
		else {
			this.updateAllWidgets();
			if (!silentUndo) {
				var meta = zrpc.getWidgetMeta(id);
				toast(Ltxt('已隐藏「' + ((meta && meta.title) || id) + '」卡片', 'Hidden "' + ((meta && meta.title) || id) + '" card'), 'info', {
					actionLabel: Ltxt('撤销', 'Undo'),
					onAction: function() { self.toggleWidgetVisibility(id, true, true); }
				});
			}
		}
		var box = dom.byId('zora-wdg-list'), row = box && box.querySelector('[data-wdg-id="' + id + '"]'), sw = row && row.querySelector('.zora-switch');
		if (row && sw) {
			sw.setAttribute('aria-checked', String(nextOn));
			var dis = (row._wdgCapOk === false && !nextOn);
			sw.disabled = dis; sw.title = dis ? (row._wdgCapReason || '') : '';
			row.classList.toggle('is-active', nextOn);
		}
	},

	mountWidgetDrawer: function() {
		var old = dom.byId('zora-widget-drawer');
		if (old) old.remove();
		var self = this, catalog = zrpc.getWidgetCatalog(), host = dom.byId('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-widget-drawer', 'aria-label': Ltxt('管理首页卡片', 'Manage Home Cards') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;' }, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'class': 'zora-overlay-title' }, T('studio.widget_library', { count: catalog.length })),
					E('div', { 'class': 'zora-overlay-sub' }, Ltxt('切换卡片显示或隐藏，所有卡片均支持 4/6/8/12 列与 1/2/3 行自适应', 'Toggle widget visibility; cards adapt across 4/6/8/12 cols and 1/2/3 rows'))
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-wdg-close', 'click': function() { self.closeWidgetDrawer(true); } }, T('common.close'))
			]),
			E('div', { 'id': 'zora-wdg-list', 'class': 'switch-list zora-wdg-list' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeWidgetDrawer(true); });
		this.widgetDrawerEl = drawer;
	},

	openWidgetDrawer: function() {
		if (!this.widgetDrawerEl) return;
		var self = this;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.widgetDrawerEl, function() { self.closeWidgetDrawer(true); });
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeInspector(false); this.closeTrendDrawer(false); this.closeTimeSliceDrawer(false); this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}
		this.renderWidgetDrawerList();
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.widgetDrawerEl.classList.add('is-open');
	},

	closeWidgetDrawer: function(alsoScrim) {
		if (this.widgetDrawerEl) this.widgetDrawerEl.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = dom.byId('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	renderWidgetDrawerList: function() {
		var box = dom.byId('zora-wdg-list');
		if (!box) return;
		var self = this, caps = this.capabilities || {};
		var depApi = getDepApi(this);
		var normDep = function(key, raw, fallbackOk) {
			if (typeof raw === 'string') {
				var stStr = raw === 'running' ? 'ok' : raw;
				return { key: key, state: stStr || (fallbackOk ? 'ok' : 'missing'), reason: '' };
			}
			if (raw && typeof raw === 'object') {
				var st = raw.state || raw.status || '';
				if (!st) {
					if (raw.running || raw.ok === true) st = 'ok';
					else if (raw.readonly) st = 'readonly';
					else if (raw.installed) st = 'stopped';
					else st = 'missing';
				}
				if (st === 'running' || st === 'active') st = 'ok';
				return { key: key, state: st, reason: raw.reason || '' };
			}
			var depObj = caps.deps && caps.deps[key];
			if (depObj && typeof depObj === 'object') {
				if (depObj.running) return { key: key, state: 'ok', reason: depObj.reason || '' };
				if (depObj.readonly) return { key: key, state: 'readonly', reason: depObj.reason || '' };
				if (depObj.installed) return { key: key, state: 'stopped', reason: depObj.reason || '' };
				return { key: key, state: 'missing', reason: depObj.reason || '' };
			}
			return { key: key, state: fallbackOk ? 'ok' : 'missing', reason: '' };
		};
		var queryDep = function(key, fallbackOk) {
			var raw = (depApi && typeof depApi.getDepStatus === 'function') ? depApi.getDepStatus(key, caps) : null;
			return normDep(key, raw, fallbackOk);
		};
		box.innerHTML = '';
		zrpc.getWidgetCatalog().forEach(function(meta) {
			var cfg = self.getWidgetCfg(meta.id) || { w: meta.defW, h: meta.defH, visible: meta.defVisible };
			var on = cfg.visible !== false, capOk = true, capReason = '', depInfo = null;
			if (meta.id === 'qos' || meta.requiresCap === 'qosmate') {
				var qFallback = (typeof caps.qosmate === 'boolean') ? caps.qosmate : true;
				depInfo = queryDep('qosmate', qFallback);
				capOk = (depInfo.state === 'ok');
				if (!capOk) {
					capReason = depInfo.reason || (depInfo.state === 'stopped'
						? Ltxt('已安装 QoSmate 但服务未运行', 'QoSmate is installed but stopped')
						: Ltxt('未检测到 QoSmate 队列插件', 'QoSmate plugin not installed'));
				}
			} else if (meta.id === 'autodirect' || meta.requiresCap === 'proxy') {
				var pFallback = (typeof caps.proxy_active === 'boolean') ? caps.proxy_active : self.isHonkRunning();
				var proxyDep = queryDep('proxy', pFallback);
				if (proxyDep.state === 'missing' || proxyDep.state === 'stopped') {
					depInfo = proxyDep;
					capOk = false;
					capReason = proxyDep.reason || (proxyDep.state === 'stopped'
						? Ltxt('已安装代理内核但未运行', 'Proxy kernel installed but stopped')
						: Ltxt('未检测到 Honk / Mihomo / OpenClash / sing-box', 'No active proxy (Honk / Mihomo / OpenClash / sing-box)'));
				} else if (meta.id === 'autodirect') {
					var adFallback = (typeof caps.autodirect === 'boolean') ? caps.autodirect : true;
					var adDep = queryDep('autodirect', adFallback);
					if (adDep.state === 'missing' || adDep.state === 'stopped') {
						depInfo = adDep;
						capOk = false;
						capReason = adDep.reason || caps.autodirect_reason || Ltxt('AutoDirect 服务未就绪', 'AutoDirect service unavailable');
					}
				}
			}
			var disableEnable = (!capOk && !on);
			var metaChildren = [E('span', { 'class': 'badge-pill mono' }, Ltxt(cfg.w + '列×' + cfg.h + '行', cfg.w + 'c×' + cfg.h + 'r'))];
			if (!capOk) {
				var badgeTxt = (depInfo && depInfo.state === 'stopped')
					? Tf('dep.status_stopped', null, '已安装 · 未运行', 'Installed · Stopped')
					: Tf('dep.status_missing', null, '未安装插件', 'Plugin Not Installed');
				metaChildren.push(E('span', { 'class': 'badge-pill is-warn', 'title': capReason }, badgeTxt));
			}
			var swAttrs = {
				'type': 'button', 'class': 'zora-switch', 'role': 'switch', 'aria-checked': String(on), 'title': disableEnable ? capReason : '',
				'click': function(ev) {
					if (ev.currentTarget.disabled) return;
					var curCfg = self.getWidgetCfg(meta.id) || { visible: meta.defVisible }, nextOn = !(curCfg.visible !== false);
					if (!capOk && nextOn) return;
					self.toggleWidgetVisibility(meta.id, nextOn);
				}
			};
			if (disableEnable) swAttrs.disabled = 'disabled';
			var infoChildren = [
				E('div', { 'class': 'widget-drawer-title-line' }, [E('span', { 'class': 'switch-title' }, meta.title), E('span', { 'class': 'badge-pill is-accent' }, meta.badge)]),
				E('div', { 'class': 'widget-drawer-meta-line' }, metaChildren),
				E('span', { 'class': 'switch-desc' }, !capOk ? (meta.desc + '（' + capReason + '）') : meta.desc)
			];
			if (depInfo && (depInfo.state === 'missing' || depInfo.state === 'stopped')) {
				var guideHtml = (depApi && typeof depApi.renderDepGuideHtml === 'function')
					? depApi.renderDepGuideHtml(depInfo.key, caps, { compact: true })
					: ('<div class="zora-dep-guide is-compact is-' + esc(depInfo.state) + '"><div class="zora-dep-desc">' + esc(capReason) + '</div></div>');
				if (guideHtml) {
					var detEl = E('details', { 'class': 'zora-wdg-dep-det' });
					detEl.innerHTML = '<summary><span>' + esc(Tf('dep.guide_toggle', null, '安装与启用指引', 'Setup Guide')) + '</span><span class="zora-wdg-dep-chev" aria-hidden="true">▸</span></summary><div class="zora-wdg-dep-body">' + guideHtml + '</div>';
					infoChildren.push(detEl);
				}
			}
			var row = E('div', { 'class': 'widget-drawer-row' + (on ? ' is-active' : '') + (!capOk ? ' is-cap-missing' : ''), 'data-wdg-id': meta.id }, [
				E('div', { 'class': 'switch-info' }, infoChildren),
				E('button', swAttrs)
			]);
			row._wdgCapOk = capOk; row._wdgCapReason = capReason;
			box.appendChild(row);
		});
		if (depApi && typeof depApi.bindDepGuideActions === 'function') depApi.bindDepGuideActions(box);
	},

	/* ======================================================================
	   8 BENTO WIDGET SHELLS
	   ====================================================================== */
	buildWidgetShell: function(cfg, meta) {
		var self = this, id = cfg.id;

		if (id === 'clients') {
			var searchBtn = makeIconBtn(SVG_SEARCH, 'micro-pill zora-icon-pill' + ((this.clientsSearchOpen || this.clientsQuery) ? ' is-live is-active' : ''), Ltxt('搜索终端', 'Search clients'), function() {
				self.clientsSearchOpen = !self.clientsSearchOpen;
				if (!self.clientsSearchOpen && self.clientsQuery) { self.clientsQuery = ''; var sInp = self.byId('zora-cl-search'); if (sInp) sInp.value = ''; }
				self.updateClientsHeader(); self.updateClientsWidget();
				if (self.clientsSearchOpen) { var inp = self.byId('zora-cl-search'); if (inp) inp.focus(); }
			}, { 'id': 'zora-cl-search-btn' });
			var searchIco = E('span', { 'class': 'zora-cl-search-ico', 'aria-hidden': 'true' }); searchIco.innerHTML = SVG_SEARCH;
			var searchClear = makeIconBtn(SVG_CLOSE_X, 'zora-search-clear-btn', Ltxt('清除并收起搜索', 'Clear search'), function() {
				self.clientsQuery = ''; self.clientsSearchOpen = false;
				var inp = self.byId('zora-cl-search'); if (inp) inp.value = '';
				self.updateClientsHeader(); self.updateClientsWidget();
			}, { 'id': 'zora-cl-search-clear' });
			var initTip = self.livePaused ? Ltxt('已暂停 · 点击恢复', 'Paused · Click to resume') : Ltxt(self.pollSec + 's 实时 · 点击暂停', self.pollSec + 's Live · Click to pause');
			var liveBtn = makeIconBtn(self.livePaused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE, 'micro-pill zora-icon-pill ' + (self.livePaused ? 'is-paused' : 'is-live'), initTip, function() {
				self.livePaused = !self.livePaused; self.updateClientsHeader(); self.updateOrbCard();
				toast(self.livePaused ? Ltxt('已暂停实时刷新', 'Live refresh paused') : Ltxt('已恢复 ' + self.pollSec + 's 实时刷新', 'Resumed ' + self.pollSec + 's live refresh'));
			}, { 'id': 'zora-live-toggle', 'aria-pressed': self.livePaused ? 'true' : 'false' });
			liveBtn._liveSig = (self.livePaused ? '1' : '0') + '|' + self.pollSec + '|' + zi18n.getLang();

			var listEl = E('div', { 'class': 'active-clients-list', 'id': 'zora-active-clients' });
			bindActivate(listEl, function(ev) {
				var t = ev.target && ev.target.closest;
				var limBtn = t ? ev.target.closest('[data-limit-ip], [data-limit-mac]') : null;
				if (limBtn) { ev.stopPropagation(); self.openInspector(limBtn.getAttribute('data-limit-ip') || '', limBtn.getAttribute('data-limit-mac') || '', true); return true; }
				var card = t ? ev.target.closest('[data-open-ip], [data-open-mac]') : null;
				if (card) {
					var rowEl = (card.classList && card.classList.contains('client-card')) ? card : (card.closest ? card.closest('.client-card') : null);
					var devObj = (rowEl && rowEl._dev) || null;
					if (devObj && !devObj.mac && devObj.ingress && !devObj.ip) {
						self.switchSurface('settings', false, 'wg');
						return true;
					}
					self.openInspector(card.getAttribute('data-open-ip') || '', card.getAttribute('data-open-mac') || '', false, devObj);
					return true;
				}
				return false;
			});

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title),
						E('div', { 'class': 'wan-capsule tabular', 'id': 'zora-wan-meta' }, [
							E('span', { 'class': 'mono wan-iface zora-wan-if zora-muted-note', 'id': 'zora-wan-iface' }, this.getWanDev()),
							E('span', { 'class': 'zora-wan-mode-sep', 'style': 'opacity:0.35;' }, '·'),
							E('span', { 'id': 'zora-wan-mode', 'class': 'badge-pill is-accent' }, Ltxt('分流', 'Split'))
						])
					]),
					E('div', { 'class': 'card-head-right' }, [
						searchBtn,
						E('select', {
							'class': 'micro-pill zora-sort-select', 'id': 'zora-clients-sort', 'aria-label': Ltxt('终端排序方式', 'Sort clients'),
							'change': function(ev) { self.clientsSort = ev.target.value || 'total_desc'; zrpc.syncRemotePrefs({ sort: self.clientsSort }); self.updateClientsWidget(); }
						}, [
							{ v: 'total_desc', l: Ltxt('总量最高', 'Total ↓') }, { v: 'total_asc', l: Ltxt('总量最低', 'Total ↑') },
							{ v: 'proxy_desc', l: Ltxt('代理最高', 'Proxy ↓') }, { v: 'proxy_asc', l: Ltxt('代理最低', 'Proxy ↑') },
							{ v: 'direct_desc', l: Ltxt('直连最高', 'Direct ↓') }, { v: 'direct_asc', l: Ltxt('直连最低', 'Direct ↑') },
							{ v: 'live_desc', l: Ltxt('实时最快', 'Live ↓') }
						].map(function(o) { return E('option', { 'value': o.v, 'selected': self.clientsSort === o.v ? 'selected' : null }, o.l); })),
						E('button', { 'type': 'button', 'class': 'micro-pill zora-range-trigger', 'id': 'zora-cl-range-btn', 'data-range-trigger': '1', 'click': function(ev) { self.toggleRangePopover(ev.currentTarget); } }, rangeTriggerInner(self.getRangePillText())),
						E('button', {
							'type': 'button', 'class': 'micro-pill' + (self.clientsFilter !== 'all' ? ' is-active' : ''), 'id': 'zora-cl-filter-btn', 'aria-pressed': self.clientsFilter !== 'all' ? 'true' : 'false',
							'title': Ltxt('筛选终端：全部 / 代理 / 直连 / 已管控', 'Filter clients: All / Proxy / Direct / Limited'),
							'click': function() {
								var order = self.isHonkRunning() ? ['all', 'proxy', 'direct', 'limits'] : ['all', 'direct', 'limits'];
								self.clientsFilter = order[(order.indexOf(self.clientsFilter) + 1) % order.length];
								self.updateClientsHeader(); self.updateClientsWidget();
							}
						}, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { 'id': 'zora-cl-filter-lbl' }, T('common.all'))]),
						liveBtn
					])
				]),
				E('div', { 'class': 'bento-body' }, [
					E('div', { 'class': 'traffic-split-bar', 'id': 'zora-traffic-split' }),
					E('div', { 'class': 'zora-cl-search-bar', 'id': 'zora-cl-search-wrap', 'hidden': (this.clientsSearchOpen || this.clientsQuery) ? null : 'hidden' }, [
						searchIco,
						E('input', {
							'type': 'text', 'class': 'zora-bare-input', 'id': 'zora-cl-search',
							'placeholder': Ltxt('搜索终端名称 / IP / MAC...', 'Search name / IP / MAC...'), 'autocomplete': 'off', 'value': self.clientsQuery || '',
							'input': function(ev) { self.clientsQuery = ev.target.value || ''; self.updateClientsHeader(); self.updateClientsWidget(); },
							'keydown': function(ev) {
								if (ev.key === 'Escape') { ev.stopPropagation(); self.clientsQuery = ''; self.clientsSearchOpen = false; ev.target.value = ''; self.updateClientsHeader(); self.updateClientsWidget(); }
							}
						}),
						searchClear
					]),
					listEl
				])
			]);
		}

		if (id === 'orb') {
			var orbStage = E('div', { 'class': 'zora-orb-stage' }, [E('div', { 'class': 'zora-gw-icon zora-orb', 'id': 'zora-orb', 'data-gw-state': 'healthy', 'data-orb-state': 'healthy' })]);
			orbStage.querySelector('#zora-orb').innerHTML = SVG_GATEWAY_HOST;
			var orbSyncBtn = E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-sync', 'data-orb-act': 'sync', 'title': Ltxt('重新下发并校验防火墙规则', 'Re-apply and verify firewall rules'), 'click': function(ev) { self.handleSync(ev.currentTarget); } });
			orbSyncBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg><span>' + esc(Ltxt('刷新规则', 'Sync Rules')) + '</span>';
			var orbAdBtn = E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-adblock', 'data-orb-act': 'adblock', 'title': Ltxt('点击停用 DNS 广告防护（持续放行，再次点击恢复）', 'Disable DNS adblock persistently until toggled off'), 'click': function(ev) { self.handleToggleAdblock(ev.currentTarget); } }, [E('span', { 'class': 'pill-dot' }), E('span', { 'id': 'zora-act-adblock-lbl' }, Ltxt('广告放行', 'Allow Ads'))]);
			var orbUpdPill = E('button', { 'type': 'button', 'class': 'badge-pill is-ok', 'id': 'zora-orb-upd-pill', 'hidden': 'hidden', 'style': 'cursor:pointer;', 'click': function() { if (window.ZoraShell && window.ZoraShell.openUpdateModal) window.ZoraShell.openUpdateModal(self.updateInfo); } });
			var specsEl = E('div', { 'class': 'orb-specs', 'id': 'zora-orb-specs' });
			specsEl.addEventListener('click', function(ev) {
				var t = ev.target && ev.target.closest;
				if (!t) return;
				var copyBtn = ev.target.closest('[data-copy-ip]');
				if (copyBtn) { var ip = copyBtn.getAttribute('data-copy-ip') || ''; if (ip) copyText(ip, copyBtn.getAttribute('data-copy-lbl') || 'WAN IP'); return; }
				if (ev.target.closest('[data-orb-stun]')) { self.handleOrbStunProbe(); return; }
				var capBtn = ev.target.closest('[data-cap-sec]');
				if (capBtn) { var sec = capBtn.getAttribute('data-cap-sec') || ''; if (sec) self.switchSurface('settings', false, sec); return; }
				var allSvcBtn = ev.target.closest('[data-orb-svc-all]');
				if (allSvcBtn) self.toggleServicesPopover(allSvcBtn);
			});
			return E('div', { 'class': 'bento-inner orb-widget-inner' }, [
				E('div', { 'class': 'orb-hero-band' }, [
					orbStage,
					E('div', { 'class': 'orb-heading-wrap' }, [
						E('div', { 'class': 'orb-title-row' }, [
							E('h2', { 'class': 'orb-title', 'id': 'zora-orb-title' }, meta.title),
							E('span', { 'class': 'mono zora-muted-note zora-orb-ver', 'id': 'zora-orb-ver' }, 'v4.4.0'),
							E('span', { 'style': 'opacity:0.35;font-size:11px;' }, '·'),
							orbUpdPill,
							E('span', { 'class': 'zora-card-status', 'id': 'zora-orb-status-pill', 'style': 'color:var(--ok);' }, [E('span', { 'class': 'zora-status-dot' }), E('span', {}, T('common.healthy'))]),
							E('span', { 'class': 'orb-live-tag mono tabular zora-muted-note', 'id': 'zora-orb-live-tag', 'title': T('orb.live_tag_title') }, self.formatOrbLiveTag())
						]),
						E('div', { 'class': 'orb-hw-line mono tabular', 'id': 'zora-orb-hw-line' }, 'Load -- · Up --')
					])
				]),
				E('div', { 'class': 'bento-body orb-body' }, [
					specsEl,
					E('div', { 'class': 'orb-footer-controls' }, [
						E('div', { 'class': 'orb-quick-row' }, [
							E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-ipv6', 'data-orb-act': 'ipv6', 'click': function(ev) { self.handleToggleIpv6(ev.currentTarget); } }, [E('span', { 'class': 'pill-dot' }), E('span', {}, Ltxt('IPv6 双栈', 'IPv6'))]),
							E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-panic', 'data-orb-act': 'panic', 'click': function(ev) { self.handleTogglePanic(ev.currentTarget); } }, [E('span', { 'class': 'pill-dot' }), E('span', {}, Ltxt('陌生隔离', 'Lockdown'))]),
							orbSyncBtn, orbAdBtn
						])
					])
				])
			]);
		}

		if (id === 'trend') {
			var trendBody = E('div', { 'class': 'bento-body', 'id': 'zora-trend-body' });
			var trendScrubbed = false;
			var syncTrendFocus = function(idx, spotlight) {
				var st = self._trendState;
				if (!st || !st.pts || !st.pts.length) return;
				var item = st.pts[idx] || st.pts[0], detailEl = trendBody.querySelector('#zora-trend-detail'), barsEl = trendBody.querySelector('#zora-trend-bars');
				if (detailEl && item) { var detHtml = self.buildTrendDetailHtml(item, st.isDirectOnly); if (detailEl._lastHtml !== detHtml) { detailEl.innerHTML = detHtml; detailEl._lastHtml = detHtml; } }
				if (barsEl) {
					if (typeof spotlight === 'boolean') barsEl.classList.toggle('is-spotlight', spotlight);
					barsEl.querySelectorAll('.zora-trend-col').forEach(function(col) { col.classList.toggle('is-active', Number(col.getAttribute('data-trend-idx')) === idx); });
				}
			};
			var onTrendHover = function(ev) { var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null; if (col) syncTrendFocus(Number(col.getAttribute('data-trend-idx')), true); };
			trendBody.addEventListener('pointerover', onTrendHover);
			trendBody.addEventListener('focusin', onTrendHover);
			// Horizontal scrub across trend bars
			trendBody.addEventListener('pointerdown', function(ev) {
				if (ev.button && ev.button !== 0) return;
				var barsEl = ev.target && ev.target.closest ? ev.target.closest('#zora-trend-bars') : null;
				if (!barsEl) return;
				var pid = ev.pointerId, startX = ev.clientX;
				trendScrubbed = false;
				var scrubAt = function(cx) {
					var cols = barsEl.querySelectorAll('.zora-trend-col');
					if (!cols.length) return;
					var rect = barsEl.getBoundingClientRect();
					if (rect.width <= 0) return;
					var ratio = Math.max(0, Math.min(0.9999, (cx - rect.left) / rect.width));
					var idx = Math.floor(ratio * cols.length);
					self.trendSelectedIdx = idx;
					syncTrendFocus(idx, true);
				};
				var onMove = function(me) {
					if (me.pointerId !== pid) return;
					if (Math.abs(me.clientX - startX) > 6) { trendScrubbed = true; scrubAt(me.clientX); }
				};
				var onUp = function(ue) {
					if (ue.pointerId !== pid) return;
					window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp);
					if (trendScrubbed) setTimeout(function() { trendScrubbed = false; }, 60);
				};
				window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); window.addEventListener('pointercancel', onUp);
			});
			bindActivate(trendBody, function(ev) {
				if (trendScrubbed) return true;
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null;
				if (col) { var idx = Number(col.getAttribute('data-trend-idx')); self.trendSelectedIdx = idx; syncTrendFocus(idx, false); self.openTrendDrawer(idx); return true; }
				if (ev.type === 'click') {
					var detailHit = ev.target && ev.target.closest ? ev.target.closest('#zora-trend-detail') : null;
					if (detailHit && self._trendState && self._trendState.pts && self._trendState.pts.length) {
						var curIdx = (self.trendSelectedIdx != null && self.trendSelectedIdx >= 0 && self.trendSelectedIdx < self._trendState.pts.length) ? self.trendSelectedIdx : self._trendState.activeIdx;
						self.openTrendDrawer(curIdx);
					}
				}
				return false;
			});
			trendBody.addEventListener('pointerleave', function() {
				var st = self._trendState;
				if (!st || !st.pts || !st.pts.length) return;
				syncTrendFocus((self.trendSelectedIdx != null && self.trendSelectedIdx >= 0 && self.trendSelectedIdx < st.pts.length) ? self.trendSelectedIdx : st.activeIdx, false);
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					/* space #1: compact total/peak summary lives in the card header at normal heights */
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title), E('span', { 'class': 'zora-tr-head-summary tabular zora-muted-note', 'id': 'zora-tr-head-summary' }, '')]),
					E('div', { 'class': 'card-head-right' }, [
						E('button', { 'type': 'button', 'class': 'micro-pill zora-range-trigger', 'id': 'zora-tr-range-btn', 'data-range-trigger': '1', 'click': function(ev) { self.toggleRangePopover(ev.currentTarget); } }, rangeTriggerInner(self.getRangePillText())),
						E('button', { 'type': 'button', 'class': 'micro-pill' + (self.trendMode === 'direct' ? ' is-active' : ''), 'id': 'zora-tr-mode-btn', 'aria-pressed': self.trendMode === 'direct' ? 'true' : 'false', 'title': Ltxt('切换视图：分流 / 直连', 'Toggle view: Split / Direct'), 'click': function() { self.trendMode = (self.trendMode === '4way') ? 'direct' : '4way'; zrpc.syncRemotePrefs({ trend_mode: self.trendMode }); self.updateTrendHeader(); self.updateTrendCard(); } }, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { 'id': 'zora-tr-mode-lbl' }, self.trendMode === 'direct' ? Ltxt('直连', 'Direct') : Ltxt('分流', 'Split'))])
					])
				]),
				trendBody
			]);
		}

		if (id === 'apps') {
			var appsBody = E('div', { 'class': 'bento-body', 'id': 'zora-apps-body' });
			bindActivate(appsBody, function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return false;
				var appRow = t.closest('[data-open-app]');
				if (appRow && appsBody.contains(appRow)) { var name = appRow.getAttribute('data-open-app') || ''; if (name) self.openAppInspector(name, appRow.getAttribute('data-open-app-class') || ''); return true; }
				var devCard = t.closest('.zora-apps-dev-card');
				if (devCard && appsBody.contains(devCard)) {
					var dip = devCard.getAttribute('data-dev-ip') || '', dmac = devCard.getAttribute('data-dev-mac') || '';
					self.openInspector(dip, dmac, false, { ip: dip, mac: dmac, name: devCard.getAttribute('data-dev-name') || '', vendor: devCard.getAttribute('data-dev-vendor') || '', ingress: devCard.getAttribute('data-dev-ingress') || '', ingress_tag: devCard.getAttribute('data-dev-ingress-tag') || '' }, 'apps');
					return true;
				}
				return false;
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title), E('span', { 'class': 'zora-muted-note', 'id': 'zora-apps-hour-note', 'hidden': 'hidden' })]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg' }, [{ k: 'app', l: T('apps.mode_app') }, { k: 'device', l: T('apps.mode_device') }].map(function(o) {
							return E('button', { 'type': 'button', 'class': 'seg-btn' + (self.appsViewMode === o.k ? ' is-active' : ''), 'data-app-mode': o.k, 'click': function() { self.appsViewMode = o.k; self.updateAppsHeader(); self.updateAppsCard(); } }, o.l);
						})),
						E('button', {
							'type': 'button', 'class': 'micro-pill zora-range-trigger' + (self.appsRange === 'custom' ? ' is-active' : ''), 'id': 'zora-apps-range-btn',
							'data-range-trigger': '1', 'aria-haspopup': 'dialog',
							'title': Ltxt('选择应用统计时间范围', 'Select app stats time range'),
							'click': function(ev) { self._openAppsCalPopover(ev.currentTarget); }
						}, rangeTriggerInner(self.getAppsRangeLabel())),
						makeIconBtn(SVG_SETTINGS_SM, 'micro-pill zora-icon-pill', Ltxt('QoS 设置', 'QoS Settings'), function() { self.switchSurface('settings', false, 'qos'); })
					])
				]),
				appsBody
			]);
		}

		if (id === 'events') {
			var evStack = E('div', { 'class': 'bento-body', 'id': 'zora-events-stack' });
			var refreshIngress = function() {
				return safeCall(zrpc.callIngressRadar()).then(function(res) {
					if (res && res.success !== false) { self.ingressRadar = res; self.updateEventsCard(); }
					self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				});
			};
			bindActivate(evStack, function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return false;
				var healEl = t.closest('#zora-sunburst-heal');
				if (healEl && evStack.contains(healEl)) { self.handleSync(); return true; }
				if (ev.type !== 'click') return false;
				var openLogsBtn = t.closest('[data-ev-open-logs]');
				if (openLogsBtn && evStack.contains(openLogsBtn)) { self.switchSurface('settings', false, 'logs'); return true; }
				var openIpsBtn = t.closest('[data-ev-open-ips]');
				if (openIpsBtn && evStack.contains(openIpsBtn)) {
					window._zoraSettingsAnchor = 'zora-guard-ip-card';
					self.switchSurface('settings', false, 'guard');
					window.dispatchEvent(new CustomEvent('zora:settings-anchor', { detail: { id: 'zora-guard-ip-card' } }));
					return true;
				}
				var trustBtn = t.closest('[data-ev-trust]');
				if (trustBtn && evStack.contains(trustBtn)) {
					var pTrust = (evStack._pending || [])[Number(trustBtn.getAttribute('data-ev-trust'))];
					if (!pTrust || !pTrust.mac) return false;
					trustBtn.disabled = true;
					zrpc.callKnownAdd(pTrust.mac).then(function() { toast(Ltxt('已信任终端 ', 'Trusted ') + (pTrust.host || pTrust.ip || pTrust.mac), 'ok'); return refreshIngress(); })
						.catch(function(err) { trustBtn.disabled = false; toast(Ltxt('信任操作失败: ', 'Trust failed: ') + (err.message || ''), 'danger'); });
					return true;
				}
				var banBtn = t.closest('[data-ev-ban]');
				if (banBtn && evStack.contains(banBtn)) {
					var pBan = (evStack._pending || [])[Number(banBtn.getAttribute('data-ev-ban'))];
					if (!pBan || !pBan.mac) return false;
					banBtn.disabled = true;
					zrpc.callBlock(pBan.mac, pBan.host || pBan.vendor || '', pBan.ip || '', 'manual', '0').then(function() { toast(Ltxt('已断网隔离陌生终端 ', 'Blocked unknown device ') + (pBan.ip || pBan.mac), 'warn'); return refreshIngress(); })
						.catch(function(err) { banBtn.disabled = false; toast(Ltxt('封禁失败: ', 'Block failed: ') + (err.message || ''), 'danger'); });
					return true;
				}
				var unblockBtn = t.closest('[data-ev-unblock-ip]');
				if (unblockBtn && evStack.contains(unblockBtn)) {
					var ubIp = (unblockBtn.getAttribute('data-ev-unblock-ip') || '').trim();
					if (!ubIp) return false;
					unblockBtn.disabled = true;
					zrpc.callIpDel(ubIp).then(function() { toast(Ltxt('已解禁 ' + ubIp, 'Unblocked ' + ubIp), 'ok'); return self.fetchSlowDashboard(true); })
						.then(function() { self.updateEventsCard(); self.updateOrbCard(); })
						.catch(function(err) { unblockBtn.disabled = false; toast(Ltxt('解禁失败: ', 'Unblock failed: ') + ((err && err.message) || ''), 'danger'); });
					return true;
				}
				return false;
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title)]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-ev-tabs' }, [{ k: 'audit', l: Ltxt('审计', 'Audit') }, { k: 'pending', l: Ltxt('待审', 'Pending') }, { k: 'attacks', l: Ltxt('攻击', 'Sources') }].map(function(o) {
							return E('button', { 'type': 'button', 'class': 'seg-btn', 'data-ev-tab': o.k, 'click': function() { self._eventsTabPicked = true; self.eventsTab = o.k; self.updateEventsCard(); } }, o.l);
						})),
						makeIconBtn(SVG_SETTINGS_SM, 'micro-pill zora-icon-pill', T('nav.settings'), function() { self.switchSurface('settings', false, 'guard'); })
					])
				]),
				evStack
			]);
		}

		if (id === 'qos') {
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title)]),
					E('div', { 'class': 'card-head-right' }, [
						makeIconBtn(SVG_SETTINGS_SM, 'micro-pill zora-icon-pill', Ltxt('QoS 设置', 'QoS Settings'), function() { self.switchSurface('settings', false, 'qos'); })
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-qos-widget-body' })
			]);
		}

		if (id === 'live_chart' && this.zlivechart) return this.zlivechart.buildShell(cfg, meta);
		if (id === 'proxy_map' && this.zproxymap) return this.zproxymap.buildShell(cfg, meta);
		if (id === 'device_timeline' && this.zdevtimeline) return this.zdevtimeline.buildShell(cfg, meta);
		if (this.zwidgets) { var customShell = this.zwidgets.buildShell(cfg, meta); if (customShell) return customShell; }
		return E('div', { 'class': 'bento-inner' });
	},

	isHonkRunning: function() {
		if (this.capabilities && typeof this.capabilities.proxy_active === 'boolean') return this.capabilities.proxy_active;
		var svcs = asArr(this.health && this.health.services);
		for (var i = 0; i < svcs.length; i++) if (svcs[i].id === 'honk') return !!svcs[i].ok;
		var s = (this.trafficClients && this.trafficClients.summary) || {};
		return ((s.proxy_bytes || 0) > 0 || (s.proxy_dn_bps || 0) > 0 || (s.proxy_up_bps || 0) > 0);
	},

	updateAllWidgets: function(didSlow) {
		if (this.surface !== 'dashboard') return;
		var isFastTick = (didSlow === false);
		if (this.isWidgetVisible('clients')) { this.updateClientsHeader(); this.updateClientsWidget(isFastTick); }
		if (this.isWidgetVisible('orb')) this.updateOrbCard();
		if (this.isWidgetVisible('live_chart') && this.zlivechart) this.zlivechart.render(isFastTick);
		if (this.isWidgetVisible('trend')) { this.updateTrendHeader(); this.updateTrendCard(isFastTick); }
		if (!isFastTick) {
			if (this.isWidgetVisible('proxy_map') && this.zproxymap) this.zproxymap.render();
			if (this.isWidgetVisible('device_timeline') && this.zdevtimeline) this.zdevtimeline.render();
			if (this.isWidgetVisible('apps')) { this.updateAppsHeader(); this.updateAppsCard(); }
			if (this.isWidgetVisible('events')) this.updateEventsCard();
			if (this.isWidgetVisible('qos')) this.updateQosCard();
			if (this.zwidgets) this.zwidgets.updateAll();
		}
		if (this.zwidgets && typeof this.zwidgets.tickLiveFlows === 'function') this.zwidgets.tickLiveFlows(didSlow);
		if (this.activeDrawerIp || this.activeDrawerMac || this._inspEpRefresh) this.refreshOpenInspectorValues();
	},

	updateWidget: function(id) {
		if (id === 'clients') { this.updateClientsHeader(); this.updateClientsWidget(); }
		else if (id === 'orb') this.updateOrbCard();
		else if (id === 'live_chart' && this.zlivechart) this.zlivechart.render(false);
		else if (id === 'proxy_map' && this.zproxymap) this.zproxymap.render();
		else if (id === 'device_timeline' && this.zdevtimeline) this.zdevtimeline.render();
		else if (id === 'trend') { this.updateTrendHeader(); this.updateTrendCard(); }
		else if (id === 'apps') { this.updateAppsHeader(); this.updateAppsCard(); }
		else if (id === 'events') this.updateEventsCard();
		else if (id === 'qos') this.updateQosCard();
		else if (this.zwidgets) this.zwidgets.updateWidget(id);
	},

	fmtCustomBound: function(s) {
		var m = String(s || '').match(/^\d{4}-(\d{2}-\d{2})\s+(\d{2})/);
		return m ? (m[1] + ' ' + m[2] + Ltxt('时', ':00')) : (s || '--');
	},
	getRangeLabel: function() {
		var r = this.trafficRange || 'today';
		if (r === 'yesterday') return T('range.yesterday');
		if (r === 'this_week') return T('range.week');
		if (r === 'this_month') return T('range.month');
		if (r === 'custom') return this.fmtCustomBound(this.customStart) + ' ~ ' + this.fmtCustomBound(this.customEnd);
		return T('range.today');
	},
	getRangePillText: function() { return this.getRangeLabel(); },
	getRangeTotalPrefix: function() {
		var r = this.trafficRange || 'today';
		if (r === 'yesterday') return Ltxt('昨日总计', 'Yesterday Total');
		if (r === 'this_week') return Ltxt('本周总计', 'Week Total');
		if (r === 'this_month') return Ltxt('本月总计', 'Month Total');
		if (r === 'custom') return Ltxt('自定义总计', 'Range Total');
		return Ltxt('今日总计', 'Today Total');
	},
	formatTrendXLabel: function(rawLabel) {
		var lb = String(rawLabel || '').trim(), hm = lb.match(/^(\d{2})-(\d{2})\s+(\d{2})$/);
		if (hm) return hm[1] + '/' + hm[2] + ' ' + hm[3] + (isEn() ? ':00' : '时');
		if (/^\d{2}-\d{2}$/.test(lb)) return lb.replace('-', '/');
		if (/^\d{2}$/.test(lb)) return lb + (isEn() ? ':00' : '时');
		return lb;
	},
	formatTrendDetailTitle: function(rawLabel) {
		var lb = String(rawLabel || '').trim(), hm = lb.match(/^(\d{2})-(\d{2})\s+(\d{2})$/);
		if (hm) return isEn() ? (hm[1] + '/' + hm[2] + ' ' + hm[3] + ':00') : (Number(hm[1]) + '月' + Number(hm[2]) + '日 ' + hm[3] + ':00');
		var dm = lb.match(/^(\d{2})-(\d{2})$/);
		if (dm) return isEn() ? (dm[1] + '/' + dm[2]) : (Number(dm[1]) + '月' + Number(dm[2]) + '日');
		var hr = lb.match(/^(\d{2})$/);
		if (hr) { var h0 = Number(hr[1]); return pad2(h0) + ':00–' + pad2(h0 + 1) + ':00'; }
		return lb || '-';
	},

	applyTrafficRange: function(range, cs, ce) {
		var self = this;
		this.trafficRange = range || 'today';
		if (this.trafficRange === 'custom') { this.customStart = cs || ''; this.customEnd = ce || ''; }
		this.trendSelectedIdx = null;
		this.updateClientsHeader(); this.updateTrendHeader();
		var reqCs = this.trafficRange === 'custom' ? this.customStart : '', reqCe = this.trafficRange === 'custom' ? this.customEnd : '';
		var reqSeq = ++this._trafficReqSeq;
		return safeCall(zrpc.callTrafficLive(this.trafficRange, '', reqCs, reqCe, undefined, undefined, { want_1s: self.wants1sSampling() })).then(function(r) {
			if (reqSeq !== self._trafficReqSeq) return;
			self.trafficClients = r || {}; self.trafficTrend = self.trafficClients;
			if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') {
				self.zlivechart.ingestTraffic(self.trafficClients);
				if (self.isWidgetVisible('live_chart')) self.zlivechart.render(false);
			}
			self.updateClientsHeader(); self.updateClientsWidget();
			self.updateTrendHeader(); self.updateTrendCard(); self.updateOrbCard();
		});
	},

	updateClientsHeader: function() {
		var s = (this.trafficClients && this.trafficClients.summary) || {}, honkOn = this.isHonkRunning();
		if (!honkOn && this.clientsFilter === 'proxy') this.clientsFilter = 'all';
		setTextIf(this.byId('zora-wan-iface'), this.getWanDev());
		var dnEl = this.byId('zora-wan-dn'), upEl = this.byId('zora-wan-up');
		if (dnEl) tweenNum(this._tweens, 'wan-dn', dnEl, Number(s.dn_bps) || 0, fmtRate, 240);
		if (upEl) tweenNum(this._tweens, 'wan-up', upEl, Number(s.up_bps) || 0, fmtRate, 240);
		var wanModeEl = this.byId('zora-wan-mode');
		if (wanModeEl) {
			wanModeEl.textContent = honkOn ? Ltxt('分流', 'Split') : Ltxt('纯直连', 'Direct Only');
			wanModeEl.className = 'badge-pill' + (honkOn ? ' is-accent' : '');
		}
		var clRangeBtn = this.byId('zora-cl-range-btn'), clRangeLbl = clRangeBtn ? clRangeBtn.querySelector('.zora-range-trigger-lbl') : null;
		if (clRangeLbl) setTextIf(clRangeLbl, this.getRangePillText()); else setTextIf(clRangeBtn, this.getRangePillText());
		var sortEl = this.byId('zora-clients-sort');
		if (sortEl && sortEl.value !== this.clientsSort) sortEl.value = this.clientsSort;

		var liveBtn = this.byId('zora-live-toggle');
		if (liveBtn) {
			var liveTip = this.livePaused ? Ltxt('已暂停 · 点击恢复', 'Paused · Click to resume') : Ltxt(this.pollSec + 's 实时 · 点击暂停', this.pollSec + 's Live · Click to pause');
			liveBtn.classList.add('zora-icon-pill');
			liveBtn.classList.toggle('is-live', !this.livePaused);
			liveBtn.classList.toggle('is-paused', !!this.livePaused);
			liveBtn.classList.remove('is-active');
			setTitleIf(liveBtn, liveTip); setAttrIf(liveBtn, 'aria-label', liveTip); setAttrIf(liveBtn, 'aria-pressed', this.livePaused ? 'true' : 'false');
			var liveSig = (this.livePaused ? '1' : '0') + '|' + this.pollSec + '|' + zi18n.getLang();
			if (liveBtn._liveSig !== liveSig || !liveBtn.childNodes.length) { liveBtn.innerHTML = this.livePaused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE; liveBtn._liveSig = liveSig; }
		}
		var map = { all: T('common.all'), proxy: T('common.proxy'), direct: T('common.direct'), limits: T('common.limited') };
		setTextIf(this.byId('zora-cl-filter-lbl'), map[this.clientsFilter] || T('common.all'));
		var filterBtn = this.byId('zora-cl-filter-btn');
		if (filterBtn) {
			var fltA = this.clientsFilter !== 'all';
			filterBtn.classList.toggle('is-active', fltA);
			filterBtn.classList.toggle('is-proxy', this.clientsFilter === 'proxy');
			filterBtn.classList.toggle('is-direct', this.clientsFilter === 'direct');
			filterBtn.classList.toggle('is-limits', this.clientsFilter === 'limits');
			setAttrIf(filterBtn, 'aria-pressed', fltA ? 'true' : 'false');
		}
		var sBtn = this.byId('zora-cl-search-btn');
		if (sBtn) { var sA = !!(this.clientsSearchOpen || this.clientsQuery); sBtn.classList.toggle('is-live', sA); sBtn.classList.toggle('is-active', sA); }
	},

	updateClientsWidget: function(isFastTick) {
		var splitEl = this.byId('zora-traffic-split'), listEl = this.byId('zora-active-clients'), searchWrap = this.byId('zora-cl-search-wrap');
		if (!listEl) return;
		var self = this, cfg = this.getWidgetCfg('clients') || { w: 8, h: 2 };
		listEl.classList.toggle('is-compact-cards', window.innerWidth <= 760 || cfg.w <= 6);
		if (searchWrap) { var hideS = !(this.clientsSearchOpen || this.clientsQuery); if (searchWrap.hidden !== hideS) searchWrap.hidden = hideS; }

		var honkOn = this.isHonkRunning(), s = (this.trafficClients && this.trafficClients.summary) || {}, devs = asArr(this.trafficClients && this.trafficClients.devices);
		var mode = (this.clientsFilter === 'proxy' && honkOn) ? 'proxy' : (this.clientsFilter === 'direct' ? 'direct' : 'all');
		var invByIp = {}, invByMac = {};
		asArr(this.devInv).forEach(function(d) { if (d.ip) invByIp[d.ip] = d; if (d.mac) invByMac[String(d.mac).toLowerCase()] = d; });

		if (splitEl) {
			var dd = Number(s.direct_dn || 0), du = Number(s.direct_up || 0), pd = honkOn ? Number(s.proxy_dn || 0) : 0, pu = honkOn ? Number(s.proxy_up || 0) : 0;
			var sumDir = dd + du, sumPrx = pd + pu, sumAll = sumDir + sumPrx;
			var pDD = 0, pDU = 0, pPD = 0, pPU = 0;
			if (mode === 'proxy') {
				if (sumPrx > 0) { pPD = pd * 100 / sumPrx; pPU = pu * 100 / sumPrx; }
			} else if (mode === 'direct') {
				if (sumDir > 0) { pDD = dd * 100 / sumDir; pDU = du * 100 / sumDir; }
			} else if (sumAll > 0) {
				pDD = dd * 100 / sumAll; pDU = du * 100 / sumAll; pPD = pd * 100 / sumAll; pPU = pu * 100 / sumAll;
			}
			var showDir = mode !== 'proxy', showPrx = honkOn && mode !== 'direct';
			var splitSig = (honkOn ? '1' : '0') + ':' + mode + ':' + zi18n.getLang();
			if (splitEl.getAttribute('data-split-sig') !== splitSig) {
				cancelTweensWithPrefix(this._tweens, 'sp-'); cancelTween(this._tweens, 'wan-dn'); cancelTween(this._tweens, 'wan-up');
				splitEl.innerHTML =
					'<div class="split-metrics tabular"><span style="font-weight:600;color:var(--ink-primary);"><span data-sp="prefix"></span> <span class="tabular" data-sp="total"></span></span>' +
					'<span class="split-ct mono tabular">' +
					(showDir ? (esc(T('common.direct')) + ' ↓ <span class="tabular" data-sp="dd-bps"></span> ↑ <span class="tabular" data-sp="du-bps"></span>') : '') +
					(showDir && showPrx ? ' · ' : '') +
					(showPrx ? (esc(T('common.proxy')) + ' ↓ <span class="tabular" data-sp="pd-bps"></span> ↑ <span class="tabular" data-sp="pu-bps"></span>') : '') +
					' · CT <span class="tabular" data-sp="ct"></span>' + (mode === 'all' ? ' / <span data-sp="ct-max"></span>' : '') + '</span></div>' +
					'<div class="split-track"><div class="split-seg is-dd" data-sp="seg-dd" style="width:0%"></div><div class="split-seg is-du" data-sp="seg-du" style="width:0%"></div><div class="split-seg is-pd" data-sp="seg-pd" style="width:0%"></div><div class="split-seg is-pu" data-sp="seg-pu" style="width:0%"></div></div>' +
					'<div class="split-metrics split-metrics-bottom tabular"><div class="split-metric-group">' +
					(showDir ? '<span class="split-metric"><span class="split-legend-dot" style="background:var(--direct-down)"></span>' + esc(T('common.direct')) + ' ↓ <span class="tabular" data-sp="dd-b"></span> <span class="split-legend-dot" style="background:var(--direct-up);margin-left:3px"></span>↑ <span class="tabular" data-sp="du-b"></span></span>' : '') +
					(showPrx ? '<span class="split-metric"><span class="split-legend-dot" style="background:var(--proxy-down)"></span>' + esc(T('common.proxy')) + ' ↓ <span class="tabular" data-sp="pd-b"></span> <span class="split-legend-dot" style="background:var(--proxy-up);margin-left:3px"></span>↑ <span class="tabular" data-sp="pu-b"></span></span>' : '') + '</div>' +
					'<span class="split-live-speed mono tabular"><span class="split-live-item">↓ <strong id="zora-wan-dn" class="tabular">0 B/s</strong></span><span class="split-live-item">↑ <strong id="zora-wan-up" class="tabular">0 B/s</strong></span></span></div>';
				splitEl.setAttribute('data-split-sig', splitSig);
				var qSp = function(k) { return splitEl.querySelector('[data-sp="' + k + '"]'); };
				splitEl._refs = {
					prefix: qSp('prefix'), total: qSp('total'), ddBps: qSp('dd-bps'), duBps: qSp('du-bps'), pdBps: qSp('pd-bps'), puBps: qSp('pu-bps'),
					ct: qSp('ct'), ctMax: qSp('ct-max'), segDD: qSp('seg-dd'), segDU: qSp('seg-du'), segPD: qSp('seg-pd'), segPU: qSp('seg-pu'),
					ddB: qSp('dd-b'), duB: qSp('du-b'), pdB: qSp('pd-b'), puB: qSp('pu-b'),
					wanDn: splitEl.querySelector('#zora-wan-dn'), wanUp: splitEl.querySelector('#zora-wan-up')
				};
			}
			var sr = splitEl._refs;
			if (sr) {
				var spPrefix = this.getRangeTotalPrefix() + (mode === 'proxy' ? (' (' + T('common.proxy') + ')') : (mode === 'direct' ? (' (' + T('common.direct') + ')') : ''));
				var spTotal = mode === 'proxy' ? Number(s.proxy_bytes || sumPrx) : (mode === 'direct' ? Number(s.direct_bytes || sumDir) : Number(s.total_bytes || sumAll));
				var spCt = mode === 'proxy' ? Number(s.proxy_ct_count != null ? s.proxy_ct_count : (s.ct_count || 0)) : (mode === 'direct' ? Number(s.direct_ct_count != null ? s.direct_ct_count : (s.ct_count || 0)) : Number(s.ct_count || 0));
				var spWanDn = mode === 'proxy' ? Number(s.proxy_dn_bps || 0) : (mode === 'direct' ? Number(s.direct_dn_bps || 0) : (Number(s.dn_bps) || 0));
				var spWanUp = mode === 'proxy' ? Number(s.proxy_up_bps || 0) : (mode === 'direct' ? Number(s.direct_up_bps || 0) : (Number(s.up_bps) || 0));
				setTextIf(sr.prefix, spPrefix);
				tweenNum(this._tweens, 'sp-total', sr.total, spTotal, fmtBytes, 240);
				if (sr.ddBps) tweenNum(this._tweens, 'sp-dd-bps', sr.ddBps, Number(s.direct_dn_bps || 0), fmtRate, 240);
				if (sr.duBps) tweenNum(this._tweens, 'sp-du-bps', sr.duBps, Number(s.direct_up_bps || 0), fmtRate, 240);
				if (sr.pdBps) tweenNum(this._tweens, 'sp-pd-bps', sr.pdBps, Number(s.proxy_dn_bps || 0), fmtRate, 240);
				if (sr.puBps) tweenNum(this._tweens, 'sp-pu-bps', sr.puBps, Number(s.proxy_up_bps || 0), fmtRate, 240);
				tweenNum(this._tweens, 'sp-ct', sr.ct, spCt, Math.round, 240);
				if (sr.ctMax) setTextIf(sr.ctMax, String(Number(s.ct_max || 0) || '--'));
				[[sr.segDD, pDD], [sr.segDU, pDU], [sr.segPD, pPD], [sr.segPU, pPU]].forEach(function(p) { if (p[0]) { setStyleIf(p[0], 'width', p[1].toFixed(1) + '%'); setStyleIf(p[0], 'display', p[1] > 0 ? '' : 'none'); } });
				if (sr.ddB) setTextIf(sr.ddB, fmtBytes(dd));
				if (sr.duB) setTextIf(sr.duB, fmtBytes(du));
				if (sr.pdB) setTextIf(sr.pdB, fmtBytes(pd));
				if (sr.puB) setTextIf(sr.puB, fmtBytes(pu));
				if (sr.wanDn) tweenNum(this._tweens, 'wan-dn', sr.wanDn, spWanDn, fmtRate, 240);
				if (sr.wanUp) tweenNum(this._tweens, 'wan-up', sr.wanUp, spWanUp, fmtRate, 240);
			}
		}

		if (isFastTick && ((listEl.matches && listEl.matches(':active')) || (document.activeElement && listEl.contains(document.activeElement)))) return;

		var q = (this.clientsQuery || '').trim().toLowerCase(), seenIps = {}, seenMacs = {};
		var enriched = devs.map(function(d) {
			var inv = (d.ip && invByIp[d.ip]) || (d.mac ? invByMac[String(d.mac).toLowerCase()] : null);
			var mac = d.mac || (inv && inv.mac) || '', ip = d.ip || (inv && inv.ip) || '';
			if (ip) seenIps[ip] = true;
			if (mac) seenMacs[String(mac).toLowerCase()] = true;
			var rawHost = (inv && inv.host) || '', vendor = (inv && inv.vendor) || '';
			var d_dn = Number(d.direct_dn != null ? d.direct_dn : (d.direct || 0)), d_up = Number(d.direct_up || 0);
			var p_dn = honkOn ? Number(d.proxy_dn != null ? d.proxy_dn : (d.proxy || 0)) : 0, p_up = honkOn ? Number(d.proxy_up || 0) : 0;
			var directTot = Number(d.direct != null ? d.direct : (d_dn + d_up)), proxyTot = honkOn ? Number(d.proxy != null ? d.proxy : (p_dn + p_up)) : 0;
			var ddBps = Number(d.direct_dn_bps || 0), duBps = Number(d.direct_up_bps || 0), pdBps = honkOn ? Number(d.proxy_dn_bps || 0) : 0, puBps = honkOn ? Number(d.proxy_up_bps || 0) : 0;
			return {
				raw: d, ip: ip, mac: mac, rawHost: rawHost, host: rawHost, vendor: vendor,
				device_type: (inv && inv.device_type) || d.device_type || '', icon: (inv && inv.icon != null) ? inv.icon : (d.icon || ''),
				ingress: d.ingress || (inv && inv.ingress) || '', ingress_tag: d.ingress_tag || (inv && inv.ingress_tag) || '',
				name: rawHost || vendor || d.name || '', online: typeof d.online === 'boolean' ? d.online : (inv && typeof inv.online === 'boolean' ? inv.online : true),
				blocked: !!(d.blocked || (inv && inv.blocked)), is_new: !!(inv && inv.is_new),
				total: honkOn ? Number(d.total != null ? d.total : (directTot + proxyTot)) : directTot, direct: directTot, proxy: proxyTot,
				direct_dn: d_dn, direct_up: d_up, proxy_dn: p_dn, proxy_up: p_up,
				dn_bps: Number(d.dn_bps || (ddBps + pdBps)), up_bps: Number(d.up_bps || (duBps + puBps)),
				direct_dn_bps: ddBps, direct_up_bps: duBps, proxy_dn_bps: pdBps, proxy_up_bps: puBps,
				conns: Number(d.conns || 0),
				direct_conns: d.direct_conns != null ? Number(d.direct_conns) : Number(d.conns || 0),
				proxy_conns: d.proxy_conns != null ? Number(d.proxy_conns) : 0,
				rule: d.rule || null
			};
		});
		asArr(this.devInv).forEach(function(d) {
			if (!d || (!d.blocked && !d.is_new)) return;
			var mac = d.mac || '', macKey = mac.toLowerCase(), ip = d.ip || '';
			if ((macKey && seenMacs[macKey]) || (ip && seenIps[ip])) return;
			if (macKey) seenMacs[macKey] = true; if (ip) seenIps[ip] = true;
			var rawHost = d.host || '', vendor = d.vendor || '';
			enriched.push({
				raw: d, ip: ip, mac: mac, rawHost: rawHost, host: rawHost, vendor: vendor, device_type: d.device_type || '', icon: d.icon || '',
				ingress: d.ingress || '', ingress_tag: d.ingress_tag || '',
				name: rawHost || vendor || ip || mac, online: d.online !== false, blocked: !!d.blocked, is_new: !!d.is_new,
				total: 0, direct: 0, proxy: 0, direct_dn: 0, direct_up: 0, proxy_dn: 0, proxy_up: 0,
				dn_bps: 0, up_bps: 0, direct_dn_bps: 0, direct_up_bps: 0, proxy_dn_bps: 0, proxy_up_bps: 0,
				conns: 0, direct_conns: 0, proxy_conns: 0, rule: null
			});
		});

		var filtered = enriched.filter(function(d) {
			if (self.clientsFilter === 'proxy' && !(honkOn && (d.proxy > 0 || (d.proxy_dn_bps + d.proxy_up_bps) > 0 || d.proxy_conns > 0))) return false;
			if (self.clientsFilter === 'direct' && !(d.direct > 0 || (d.direct_dn_bps + d.direct_up_bps) > 0 || d.direct_conns > 0)) return false;
			if (self.clientsFilter === 'limits') {
				var r = d.rule, hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
				if (!d.blocked && !hasRule) return false;
			}
			return !q || (((d.name || '') + ' ' + (d.ip || '') + ' ' + (d.mac || '') + ' ' + (d.ingress_tag || '')).toLowerCase().indexOf(q) !== -1);
		});
		var sortMode = this.clientsSort || 'total_desc';
		var sortKey = mode === 'proxy' ? 'proxy' : (mode === 'direct' ? 'direct' : 'total');
		filtered.sort(function(a, b) {
			var ra = mode === 'proxy' ? (a.proxy_dn_bps + a.proxy_up_bps) : (mode === 'direct' ? (a.direct_dn_bps + a.direct_up_bps) : (a.dn_bps + a.up_bps));
			var rb = mode === 'proxy' ? (b.proxy_dn_bps + b.proxy_up_bps) : (mode === 'direct' ? (b.direct_dn_bps + b.direct_up_bps) : (b.dn_bps + b.up_bps));
			if (sortMode === 'total_asc') return (a[sortKey] - b[sortKey]) || (rb - ra);
			if (sortMode === 'proxy_desc') return (b.proxy - a.proxy) || (b.total - a.total);
			if (sortMode === 'proxy_asc') return (a.proxy - b.proxy) || (a.total - b.total);
			if (sortMode === 'direct_desc') return (b.direct - a.direct) || (b.total - a.total);
			if (sortMode === 'direct_asc') return (a.direct - b.direct) || (a.total - b.total);
			if (sortMode === 'live_desc') return (rb - ra) || (b[sortKey] - a[sortKey]);
			return (b[sortKey] - a[sortKey]) || (rb - ra);
		});

		var shown = filtered.slice(0, cfg.h >= 3 ? 60 : 18);
		if (!shown.length) {
			cancelTweensWithPrefix(this._tweens, 'cl-');
			var emptyMsg = (q || self.clientsFilter !== 'all') ? Ltxt('当前筛选条件下暂无匹配终端', 'No matching clients for current filter') : Ltxt('暂无活跃终端数据（等待采样或设备上线）', 'No active client telemetry yet');
			if (listEl._emptySig !== emptyMsg || !listEl.firstElementChild) { listEl._emptySig = emptyMsg; listEl.innerHTML = '<div class="clients-empty">' + emptyMsg + '</div>'; }
			return;
		}
		listEl._emptySig = '';

		var scaleDim = mode === 'proxy' ? 'proxy' : (mode === 'direct' ? 'direct' : (sortMode.indexOf('proxy_') === 0 ? 'proxy' : (sortMode.indexOf('direct_') === 0 ? 'direct' : 'total'))), maxDim = 1;
		for (var i = 0; i < shown.length; i++) if (shown[i][scaleDim] > maxDim) maxDim = shown[i][scaleDim];
		var rangeTag = this.getRangeLabel(), directLbl = T('common.direct'), proxyLbl = T('common.proxy'), offlineLbl = T('common.offline'), idleLbl = Ltxt('空闲 · 0 B/s', 'Idle · 0 B/s');
		var usedKeys = {}, shownKeys = new Array(shown.length), keepMap = {};
		for (var ki = 0; ki < shown.length; ki++) {
			var kd = shown[ki], baseKey = (kd.mac ? String(kd.mac).toLowerCase() : '') || String(kd.ip || '') || ('dev-' + ki);
			var cKey = usedKeys[baseKey] ? (baseKey + '#' + ki) : baseKey;
			usedKeys[baseKey] = true; shownKeys[ki] = cKey; keepMap[cKey] = true;
		}
		var nodeByKey = {}, staleNodes = [], children = listEl.children;
		for (var ci = 0; ci < children.length; ci++) {
			var ch = children[ci], ek = ch.getAttribute ? ch.getAttribute('data-client-key') : '';
			if (ek && keepMap[ek] && !nodeByKey[ek] && ch._refs) nodeByKey[ek] = ch; else staleNodes.push(ch);
		}
		for (var si = 0; si < staleNodes.length; si++) {
			var stale = staleNodes[si], sk = stale.getAttribute ? stale.getAttribute('data-client-key') : '';
			if (sk && !keepMap[sk]) { cancelTween(this._tweens, 'cl-dn:' + sk); cancelTween(this._tweens, 'cl-up:' + sk); }
			if (stale.parentNode === listEl) listEl.removeChild(stale);
		}
		var isHoveringList = !!(listEl.matches && listEl.matches(':hover'));
		for (var idx = 0; idx < shown.length; idx++) {
			var key = shownKeys[idx], el = nodeByKey[key] || this._createClientCardEl(key);
			this._patchClientCardEl(el, key, shown[idx], maxDim, scaleDim, honkOn, rangeTag, directLbl, proxyLbl, offlineLbl, idleLbl, mode);
			if (el.parentNode !== listEl) {
				if (isHoveringList) listEl.appendChild(el); else listEl.insertBefore(el, listEl.children[idx] || null);
			} else if (!isHoveringList && listEl.children[idx] !== el) {
				listEl.insertBefore(el, listEl.children[idx] || null);
			}
		}
	},

	_createClientCardEl: function(key) {
		var el = document.createElement('div');
		el.className = 'client-card'; el.setAttribute('role', 'button'); el.setAttribute('tabindex', '0'); el.setAttribute('data-client-key', key);
		el.innerHTML =
			'<div class="client-id"><span class="zora-ico-badge is-hero" aria-hidden="true"></span><div class="client-id-text"><span class="client-name-row"><span class="client-name"></span></span><span class="client-sub mono tabular"></span></div></div>' +
			'<div class="client-bar-zone client-mid"><div class="client-bar-top"><div class="luminous-track" aria-hidden="true"><div class="luminous-fill" style="width:0%"><span class="seg-dd" style="width:0%;display:none"></span><span class="seg-du" style="width:0%;display:none"></span><span class="seg-pd" style="width:0%;display:none"></span><span class="seg-pu" style="width:0%;display:none"></span></div></div>' +
			'<div class="client-total tabular"><span data-cl="tot-txt"></span><span class="client-chevron" aria-hidden="true">' + SVG_CHEVRON_RIGHT + '</span></div></div>' +
			'<div class="client-split-meta tabular"><span class="client-split-item" data-cl="dir-item"><span class="split-dot is-dir"></span><span class="client-split-k" data-cl="dir-k"></span> <strong class="tabular" data-cl="dir-v"></strong><span class="client-split-sub tabular" data-cl="dir-sub"></span></span>' +
			'<span class="client-split-item" data-cl="prx-item"><span class="split-dot is-prx"></span><span class="client-split-k" data-cl="prx-k"></span> <strong class="tabular" data-cl="prx-v"></strong><span class="client-split-sub tabular" data-cl="prx-sub"></span></span>' +
			'<div class="client-rate tabular"><span class="client-state-dot is-idle" aria-hidden="true"></span><span class="client-rate-live" style="display:none"><span class="zora-dir-dn">↓ <span class="tabular" data-cl="r-dn"></span></span> <span class="zora-dir-sep" aria-hidden="true">·</span> <span class="zora-dir-up">↑ <span class="tabular" data-cl="r-up"></span></span></span><span class="is-idle" data-cl="r-state"></span></div></div></div>';
		var qC = function(k) { return el.querySelector('[data-cl="' + k + '"]'); }, idWrap = el.querySelector('.client-id');
		el._refs = {
			idWrap: idWrap, badgeEl: idWrap.firstElementChild, badgeSig: '', nameRow: el.querySelector('.client-name-row'), nameEl: el.querySelector('.client-name'), ingressEl: null, ingressSig: '', subEl: el.querySelector('.client-sub'),
			barTop: el.querySelector('.client-bar-top'), fillEl: el.querySelector('.luminous-fill'),
			segDD: el.querySelector('.seg-dd'), segDU: el.querySelector('.seg-du'), segPD: el.querySelector('.seg-pd'), segPU: el.querySelector('.seg-pu'),
			pillEl: null, pillSig: '', splitMeta: el.querySelector('.client-split-meta'),
			dirItem: qC('dir-item'), dirK: qC('dir-k'), dirV: qC('dir-v'), dirSub: qC('dir-sub'), prxItem: qC('prx-item'), prxK: qC('prx-k'), prxV: qC('prx-v'), prxSub: qC('prx-sub'),
			rateWrap: el.querySelector('.client-rate'), rateDot: el.querySelector('.client-state-dot'), rateLive: el.querySelector('.client-rate-live'),
			rateDn: qC('r-dn'), rateUp: qC('r-up'), rateState: qC('r-state'), totTxt: qC('tot-txt')
		};
		return el;
	},

	_patchClientCardEl: function(el, key, d, maxDim, scaleDim, honkOn, rangeTag, directLbl, proxyLbl, offlineLbl, idleLbl, mode) {
		var refs = el._refs;
		el._dev = d;
		mode = mode || 'all';
		var tot = d.total, proxy = honkOn ? d.proxy : 0;
		var viewTot = (mode === 'proxy') ? proxy : (mode === 'direct' ? d.direct : tot);
		var viewConns = (mode === 'proxy') ? d.proxy_conns : (mode === 'direct' ? d.direct_conns : d.conns);
		var viewDnBps = (mode === 'proxy') ? d.proxy_dn_bps : (mode === 'direct' ? d.direct_dn_bps : d.dn_bps);
		var viewUpBps = (mode === 'proxy') ? d.proxy_up_bps : (mode === 'direct' ? d.direct_up_bps : d.up_bps);
		var viewLiveBps = viewDnBps + viewUpBps;
		var directLive = d.direct_dn_bps + d.direct_up_bps, proxyLive = honkOn ? (d.proxy_dn_bps + d.proxy_up_bps) : 0;
		var dimVal = d[scaleDim], fillPct = dimVal > 0 ? Math.max(8, Math.min(100, Math.round(dimVal * 100 / maxDim))) : 0;
		var pDD = 0, pDU = 0, pPD = 0, pPU = 0, segSum = 0;
		if (mode === 'proxy') {
			segSum = d.proxy_dn + d.proxy_up;
			if (segSum > 0) { pPD = d.proxy_dn * 100 / segSum; pPU = d.proxy_up * 100 / segSum; }
		} else if (mode === 'direct') {
			segSum = d.direct_dn + d.direct_up;
			if (segSum > 0) { pDD = d.direct_dn * 100 / segSum; pDU = d.direct_up * 100 / segSum; }
		} else {
			segSum = d.direct_dn + d.direct_up + (honkOn ? (d.proxy_dn + d.proxy_up) : 0);
			if (segSum > 0) {
				pDD = d.direct_dn * 100 / segSum; pDU = d.direct_up * 100 / segSum;
				if (honkOn) { pPD = d.proxy_dn * 100 / segSum; pPU = d.proxy_up * 100 / segSum; }
			}
		}
		var isOffline = (d.online === false && viewLiveBps === 0);
		el.classList.toggle('is-offline', isOffline); el.classList.toggle('is-active', viewLiveBps > 0);
		var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac;
		setAttrIf(el, 'title', [dispName, d.ingress_tag, d.ip, d.mac, viewConns + ' CT'].filter(Boolean).join(' · '));
		setAttrIf(el, 'data-open-ip', d.ip || ''); setAttrIf(el, 'data-open-mac', d.mac || '');
		setAttrIf(el, 'data-total', String(d.total)); setAttrIf(el, 'data-direct', String(d.direct));
		setAttrIf(el, 'data-proxy', String(proxy)); setAttrIf(el, 'data-live', String(viewLiveBps));

		var devInfo = this.devInfoFor(d), badgeSig = zicons.resolveDeviceKey(devInfo);
		if (refs.badgeSig !== badgeSig) {
			refs.badgeSig = badgeSig;
			var tmp = document.createElement('div');
			tmp.innerHTML = zicons.deviceBadgeHTML(devInfo, 32, 'is-hero');
			if (tmp.firstElementChild && refs.badgeEl && refs.badgeEl.parentNode === refs.idWrap) { refs.idWrap.replaceChild(tmp.firstElementChild, refs.badgeEl); refs.badgeEl = refs.idWrap.firstElementChild; }
		}
		setTextIf(refs.nameEl, dispName);
		var ingSig = (d.ingress || '') + '|' + (d.ingress_tag || '') + '|' + zi18n.getLang();
		if (refs.ingressSig !== ingSig) {
			refs.ingressSig = ingSig;
			if (refs.ingressEl && refs.ingressEl.parentNode === refs.nameRow) { refs.nameRow.removeChild(refs.ingressEl); refs.ingressEl = null; }
			if (d.ingress_tag && refs.nameRow) {
				var ingSpan = document.createElement('span');
				ingSpan.className = 'zora-ingress-tag' + (d.ingress ? (' is-' + d.ingress) : '');
				ingSpan.title = ingressTagTitle(String(d.ingress_tag));
				ingSpan.textContent = d.ingress_tag;
				refs.nameRow.appendChild(ingSpan);
				refs.ingressEl = ingSpan;
			}
		}
		setTextIf(refs.subEl, (d.ip || d.mac || '-') + ' · ' + viewConns + ' CT');
		setStyleIf(refs.fillEl, 'width', fillPct + '%'); setStyleIf(refs.fillEl, 'opacity', fillPct > 0 ? '' : '0');
		refs.fillEl.classList.toggle('is-blocked', !!d.blocked);
		[[refs.segDD, pDD], [refs.segDU, pDU], [refs.segPD, pPD], [refs.segPU, pPU]].forEach(function(p) { setStyleIf(p[0], 'width', p[1].toFixed(1) + '%'); setStyleIf(p[0], 'display', p[1] > 0 ? '' : 'none'); });

		var r = d.rule, hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
		var pillKind = d.blocked ? '' : (hasRule ? 'limit' : (d.is_new ? 'new' : ''));
		var limTxt = hasRule ? ((r.down_mbps || 0) > 0 ? ('↓' + r.down_mbps + 'M') : ((r.up_mbps || 0) > 0 ? ('↑' + r.up_mbps + 'M') : ('CT ' + r.ct_limit))) : '';
		var pillSig = pillKind ? (pillKind + '|' + limTxt + '|' + (d.ip || '') + '|' + (d.mac || '') + '|' + zi18n.getLang()) : '';
		if (refs.pillSig !== pillSig) {
			refs.pillSig = pillSig;
			if (refs.pillEl && refs.pillEl.parentNode) { refs.pillEl.parentNode.removeChild(refs.pillEl); refs.pillEl = null; }
			if (pillKind) {
				var pBtn = document.createElement('button');
				pBtn.type = 'button'; pBtn.style.cursor = 'pointer';
				if (pillKind === 'limit') {
					pBtn.className = 'flow-status-pill is-limit-glass'; pBtn.setAttribute('data-limit-ip', d.ip || ''); pBtn.setAttribute('data-limit-mac', d.mac || '');
					pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('限速 ', 'Limit ') + esc(limTxt);
				} else {
					pBtn.className = 'flow-status-pill is-new'; pBtn.setAttribute('data-open-ip', d.ip || ''); pBtn.setAttribute('data-open-mac', d.mac || '');
					pBtn.title = Ltxt('点击打开设备详情审核准入', 'Click to inspect & review device'); pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('待准入', 'Pending');
				}
				refs.splitMeta.insertBefore(pBtn, refs.rateWrap); refs.pillEl = pBtn;
			}
		}

		var showDirItem = mode !== 'proxy', showPrxItem = honkOn && mode !== 'direct';
		var metaTitleParts = [];
		if (showDirItem) metaTitleParts.push(directLbl + ' ' + fmtBytes(d.direct) + ' (↓ ' + fmtBytes(d.direct_dn) + ' · ↑ ' + fmtBytes(d.direct_up) + ')');
		if (showPrxItem) metaTitleParts.push(proxyLbl + ' ' + fmtBytes(proxy) + ' (↓ ' + fmtBytes(d.proxy_dn) + ' · ↑ ' + fmtBytes(d.proxy_up) + ')');
		setTitleIf(refs.splitMeta, metaTitleParts.join(' · '));
		setStyleIf(refs.dirItem, 'display', showDirItem ? '' : 'none');
		if (showDirItem) { setTextIf(refs.dirK, directLbl); setTextIf(refs.dirV, fmtBytes(d.direct)); setTextIf(refs.dirSub, '↓' + fmtBytesCompact(d.direct_dn) + ' ↑' + fmtBytesCompact(d.direct_up)); }
		setStyleIf(refs.prxItem, 'display', showPrxItem ? '' : 'none');
		if (showPrxItem) { setTextIf(refs.prxK, proxyLbl); setTextIf(refs.prxV, fmtBytes(proxy)); setTextIf(refs.prxSub, '↓' + fmtBytesCompact(d.proxy_dn) + ' ↑' + fmtBytesCompact(d.proxy_up)); }
		if (d.blocked) {
			cancelTween(this._tweens, 'cl-dn:' + key); cancelTween(this._tweens, 'cl-up:' + key);
			setTitleIf(refs.rateWrap, Ltxt('点击打开设备详情解除断网', 'Click to inspect & unblock'));
			setClassIf(refs.rateDot, 'client-state-dot is-blocked');
			setStyleIf(refs.rateLive, 'display', 'none'); setStyleIf(refs.rateState, 'display', '');
			setClassIf(refs.rateState, 'is-blocked'); setTextIf(refs.rateState, Ltxt('已断网', 'Blocked'));
		} else if (viewLiveBps > 0) {
			setTitleIf(refs.rateWrap, (mode === 'all' && honkOn && (directLive > 0 || proxyLive > 0)) ? (directLbl + ' ' + fmtRate(directLive) + ' · ' + proxyLbl + ' ' + fmtRate(proxyLive)) : '');
			setClassIf(refs.rateDot, 'client-state-dot is-active'); setStyleIf(refs.rateLive, 'display', ''); setStyleIf(refs.rateState, 'display', 'none');
			tweenNum(this._tweens, 'cl-dn:' + key, refs.rateDn, viewDnBps, fmtRate, 240);
			tweenNum(this._tweens, 'cl-up:' + key, refs.rateUp, viewUpBps, fmtRate, 240);
		} else {
			cancelTween(this._tweens, 'cl-dn:' + key); cancelTween(this._tweens, 'cl-up:' + key);
			setTitleIf(refs.rateWrap, '');
			setClassIf(refs.rateDot, 'client-state-dot ' + (isOffline ? 'is-offline' : 'is-idle'));
			setStyleIf(refs.rateLive, 'display', 'none'); setStyleIf(refs.rateState, 'display', '');
			setClassIf(refs.rateState, isOffline ? 'is-offline' : 'is-idle'); setTextIf(refs.rateState, isOffline ? offlineLbl : idleLbl);
		}
		setTextIf(refs.totTxt, rangeTag + ' ' + fmtBytes(viewTot));
	},

	syncUptimeClock: function(sec) {
		var n = Number(sec);
		if (sec == null || !isFinite(n) || n < 0) return;
		this._uptimeBaseSec = Math.floor(n); this._uptimeSyncedAt = Date.now();
		if (!this._uptimeTimer) this.startUptimeTicker();
	},
	getCurrentUptimeSec: function(fallbackSec) {
		if (this._uptimeBaseSec != null && this._uptimeSyncedAt) return this._uptimeBaseSec + Math.max(0, Math.floor((Date.now() - this._uptimeSyncedAt) / 1000));
		var fb = Number(fallbackSec);
		return (fallbackSec != null && isFinite(fb) && fb >= 0) ? Math.floor(fb) : null;
	},
	tickUptimeDisplay: function() {
		if (this.rootEl && !document.body.contains(this.rootEl)) { this.stopUptimeTicker(); this.disconnectCardObserver(); cancelAllTweens(this._tweens); return; }
		if (document.hidden || this.surface !== 'dashboard' || this._uptimeBaseSec == null || !this._uptimeSyncedAt) return;
		var upEl = this.byId('zora-gw-uptime');
		if (upEl) setTextIf(upEl, fmtUptime(this._uptimeBaseSec + Math.max(0, Math.floor((Date.now() - this._uptimeSyncedAt) / 1000))));
	},
	startUptimeTicker: function() { this.stopUptimeTicker(); var self = this; this._uptimeTimer = setInterval(function() { self.tickUptimeDisplay(); }, 1000); },
	stopUptimeTicker: function() { if (this._uptimeTimer) { clearInterval(this._uptimeTimer); this._uptimeTimer = null; } },

	updateOrbCard: function() {
		var d = this.dash || {}, h = this.health || {}, gw = h.gateway || {}, mem = h.memory || {}, sysm = h.system || {}, ct = h.conntrack || {}, sto = gw.storage || {}, svcs = asArr(h.services);
		var orb = this.byId('zora-orb'), updPill = this.byId('zora-orb-upd-pill'), statusPill = this.byId('zora-orb-status-pill'), hwLine = this.byId('zora-orb-hw-line'), specsEl = this.byId('zora-orb-specs');
		var mismatch = d.health_ok === false, panicOn = !!d.panic_on, gwState = (mismatch || panicOn) ? 'mismatch' : 'healthy';
		if (orb) { setAttrIf(orb, 'data-gw-state', gwState); setAttrIf(orb, 'data-orb-state', gwState); }
		var orbMeta = zrpc.getWidgetMeta('orb');
		setTextIf(this.byId('zora-orb-title'), (orbMeta && orbMeta.title) || Ltxt('网关', 'Gateway'));
		setTextIf(this.byId('zora-orb-ver'), 'v' + ((this.updateInfo && this.updateInfo.current) || d.version || h.version || '4.4.0'));
		if (updPill) {
			if (this.updateInfo && this.updateInfo.has_update && this.updateInfo.latest) {
				if (updPill.hidden) updPill.hidden = false;
				setTextIf(updPill, '↑ v' + this.updateInfo.latest); setTitleIf(updPill, T('update.available') + ': v' + this.updateInfo.latest);
			} else if (!updPill.hidden) updPill.hidden = true;
		}
		if (statusPill) {
			var stColor = panicOn ? 'var(--danger)' : (mismatch ? 'var(--warn)' : 'var(--ok)');
			var stLabel = panicOn ? T('common.lockdown') : (mismatch ? T('common.drift') : T('common.healthy'));
			var stSig = stColor + '|' + stLabel;
			if (statusPill.getAttribute('data-st-sig') !== stSig) {
				statusPill.setAttribute('data-st-sig', stSig); setClassIf(statusPill, 'zora-card-status'); setStyleIf(statusPill, 'color', stColor);
				statusPill.innerHTML = '<span class="zora-status-dot"></span><span>' + esc(stLabel) + '</span>';
			}
		}
		var rawUpS = (gw.uptime_s != null) ? gw.uptime_s : ((sysm.uptime_s != null) ? sysm.uptime_s : d.uptime_s);
		if (rawUpS != null && this._uptimeBaseSec == null) this.syncUptimeClock(rawUpS);
		var curUpSec = this.getCurrentUptimeSec(rawUpS);
		if (hwLine) {
			var hw = fmtOrbHwInfo(gw);
			setTextIf(hwLine, hw.line || ('Load ' + (sysm.load1 || '--') + ' · Up ' + fmtUptime(curUpSec != null ? curUpSec : 0)));
			if (hw.title) setTitleIf(hwLine, hw.title);
		}

		if (specsEl) {
			var cpuRaw = gw.cpu_pct != null ? gw.cpu_pct : sysm.cpu_pct, cpuPct = Math.max(0, Math.min(100, Number(cpuRaw) || 0));
			var tempVal = gw.temp_c != null ? gw.temp_c : sysm.temp_c, cpuSub = (tempVal != null) ? (tempVal + '°C') : ('Load ' + (sysm.load1 || '--'));
			var cpuTone = cpuPct >= 85 ? 'is-danger' : (cpuPct >= 65 ? 'is-warn' : 'is-accent');
			var usedKb = Number(mem.used_kb) || 0, totKb = Number(mem.total_kb) || 0;
			var ramPct = mem.pct != null ? Math.max(0, Math.min(100, Number(mem.pct) || 0)) : (totKb > 0 ? Math.round((usedKb / totKb) * 1000) / 10 : 0);
			var ramSub = totKb >= 1048576 ? ((usedKb / 1048576).toFixed(1) + '/' + (totKb / 1048576).toFixed(1) + ' GB') : (Math.round(usedKb / 1024) + '/' + (totKb > 0 ? Math.round(totKb / 1024) : '--') + 'M');
			var ramTone = ramPct >= 85 ? 'is-danger' : (ramPct >= 70 ? 'is-warn' : 'is-ok');
			var ctCount = ct.count != null ? Number(ct.count) : null, ctPct = ct.pct != null ? Math.max(0, Math.min(100, Number(ct.pct) || 0)) : 0;
			var romPct = (sto && sto.pct != null) ? Math.round(Number(sto.pct)) : null;
			var ctSub = (ct.pct != null ? (ctPct + '%') : '--') + (romPct != null ? (' · ROM ' + romPct + '%') : ''), ctTone = ctPct >= 80 ? 'is-danger' : (ctPct >= 60 ? 'is-warn' : 'is-accent');
			var upVal = fmtUptime(curUpSec != null ? curUpSec : 0), onlineDev = d.devices_online != null ? Number(d.devices_online) : null, totalDev = d.devices_total != null ? Number(d.devices_total) : null, oomCnt = Number(sysm.oom_count) || 0;
			var devTxt = (onlineDev != null && totalDev != null) ? (Ltxt('终端 ', 'Clients ') + onlineDev + '/' + totalDev) : Ltxt('终端 --', 'Clients --');
			var upSub = oomCnt > 0 ? ('OOM ' + oomCnt + ' · ' + devTxt) : devTxt, devPct = (onlineDev != null && totalDev > 0) ? Math.min(100, Math.round((onlineDev / totalDev) * 100)) : 0;

			var wanDev = this.getWanDev(), wanPhys = String(gw.wan_phys || wanDev || 'wan').trim(), lanDev = String(gw.lan_dev || 'br-lan').trim(), lanPhys = String(gw.lan_phys || lanDev || 'lan').trim();
			var wanIp = gw.wan_ip || '', wanUp = (gw.wan_up !== false) && !!wanIp;
			var locRaw = (gw.wan_loc && typeof gw.wan_loc === 'object') ? ([gw.wan_loc.province, gw.wan_loc.city].filter(function(x) { return x && x !== '0'; }).join('') || gw.wan_loc.cc || '') : (gw.wan_loc ? String(gw.wan_loc) : '');
			var locCc = (gw.wan_loc && typeof gw.wan_loc === 'object' && gw.wan_loc.cc) ? String(gw.wan_loc.cc) : '';
			var locTxt = (locRaw || locCc) ? fmtGeoFlag(locRaw, locCc) : '';
			var locHtml = (locRaw || locCc) ? fmtGeoHtml(locRaw, locCc) : '';
			var ispOnly = gw.wan_isp || (gw.wan_loc && typeof gw.wan_loc === 'object' ? gw.wan_loc.isp : '');
			var ispTxt = [locTxt, ispOnly].filter(Boolean).join(' · ');
			var ispHtml = [locHtml, ispOnly ? esc(ispOnly) : ''].filter(Boolean).join(' · ');
			var cnMs = (gw.wan_latency && gw.wan_latency.cn_ms != null) ? gw.wan_latency.cn_ms : gw.wan_latency_ms, hasPing = (cnMs != null && isFinite(Number(cnMs)));
			var wanMeta = [ispTxt, hasPing ? (Math.round(Number(cnMs)) + 'ms') : ''].filter(Boolean).join(' · '), lanIp = gw.lan_ip || window.location.hostname || '--';

			var svcMap = {}, svcInstalled = 0, svcRunning = 0, svcDownNames = [];
			svcs.forEach(function(sv) { if (sv && sv.id) svcMap[sv.id] = sv; });
			var svcDefs = [{ id: 'honk', lbl: 'Honk', opt: true }, { id: 'qosmate', lbl: 'QoS', opt: true }, { id: 'wghome', lbl: 'WG', opt: true }, { id: 'lucky', lbl: 'Lucky', opt: true }, { id: 'dnsmasq', lbl: 'DNS', opt: false }];
			var svcTipLines = [];
			svcDefs.forEach(function(def) {
				var item = svcMap[def.id], ok = !!item && !!item.ok;
				var isOptional = !!(item && !ok && (item.state === 'not_installed' || item.installed === false) && (item.optional !== false && (item.optional === true || def.opt)));
				if (item && !isOptional) {
					svcInstalled++;
					if (ok) svcRunning++; else svcDownNames.push(def.lbl);
					svcTipLines.push(def.lbl + ': ' + (ok ? Ltxt('运行中', 'running') : Ltxt('已停止', 'stopped')));
				}
			});
			var svcAllOk = svcDownNames.length === 0;
			var svcSummaryTxt = svcInstalled > 0
				? (svcAllOk ? Ltxt(svcRunning + '/' + svcInstalled + ' 服务', svcRunning + '/' + svcInstalled + ' svcs') : (svcDownNames[0] + Ltxt(' 异常', ' down')))
				: Ltxt('服务', 'Services');
			var svcHtml = '<button type="button" class="orb-svc-chip ' + (svcInstalled === 0 ? 'is-idle' : (svcAllOk ? 'is-ok' : 'is-down')) + '" data-orb-svc-all="1" title="' + esc((svcTipLines.length ? (svcTipLines.join(' · ') + ' · ') : '') + Ltxt('点击查看全部服务', 'Click to view all services')) + '"><i class="orb-svc-dot" aria-hidden="true"></i><span>' + esc(svcSummaryTxt) + '</span><span style="opacity:0.55;margin-left:2px;">···</span></button>';

			var stun = this._orbStun || gw.stun || null, stunBusy = !!this._orbStunBusy, natDotCls = 'is-nat', natStatusHtml = '';
			var buildStunTip = function(st, fallbackVerdict, okCnt, totCnt) {
				if (!st) return '';
				var lines = [st.verdict || st.error || fallbackVerdict || ''];
				var hasRes = Array.isArray(st.results) && st.results.length > 0;
				var proxiedCnt = Number(st.proxied_count || 0);
				if (hasRes && !proxiedCnt) {
					proxiedCnt = st.results.filter(function(r) { return r && r.ok && r.proxied; }).length;
				}
				var effOk = okCnt != null ? okCnt : (st.ok_count != null ? Number(st.ok_count) : (hasRes ? st.results.filter(function(r) { return r && r.ok && !r.proxied; }).length : null));
				var effTot = totCnt != null ? totCnt : (st.total_count != null ? Number(st.total_count) : (hasRes ? st.results.filter(function(r) { return r && !r.proxied; }).length : null));
				if (hasRes) {
					var totalProbed = st.results.length;
					if (effOk != null && effTot != null) {
						lines.push(Ltxt(
							'直连统计 ' + effOk + '/' + effTot + (proxiedCnt > 0 ? ('（另有 ' + proxiedCnt + ' 个经代理已排除，共 ' + totalProbed + ' 个节点）') : ('（共 ' + totalProbed + ' 个节点）')),
							'Direct ' + effOk + '/' + effTot + (proxiedCnt > 0 ? (' (' + proxiedCnt + ' proxied excluded, ' + totalProbed + ' probed)') : (' (' + totalProbed + ' probed)'))
						));
					}
					st.results.forEach(function(r) {
						if (!r || typeof r !== 'object') return;
						var reg = r.region ? ('[' + r.region + '] ') : '';
						var srv = r.server || ((r.host && r.port) ? (r.host + ':' + r.port) : (r.host || ''));
						var detail = r.ok
							? (r.proxied ? (Ltxt('代理 ', 'proxy ') + (r.mapped || '')) : ('✓ ' + (r.mapped || '')))
							: ('✗ ' + (r.error || Ltxt('超时', 'timeout')));
						lines.push(reg + srv + ' · ' + detail);
					});
				} else if (effOk != null && effTot != null && effTot > 0) {
					var estTotal = effTot + proxiedCnt;
					lines.push(Ltxt(
						'直连统计 ' + effOk + '/' + effTot + (proxiedCnt > 0 ? ('（另有 ' + proxiedCnt + ' 个经代理已排除，共 ' + estTotal + ' 个节点）') : ('（共 ' + estTotal + ' 个节点）')),
						'Direct ' + effOk + '/' + effTot + (proxiedCnt > 0 ? (' (' + proxiedCnt + ' proxied excluded, ' + estTotal + ' probed)') : (' (' + estTotal + ' probed)'))
					));
				}
				return lines.filter(Boolean).join('\n');
			};
			if (stunBusy) {
				natStatusHtml = '<span class="orb-nat-val is-idle">' + esc(Ltxt('检测中…', 'Probing…')) + '</span>';
			} else if (stun && stun.fullcone === true) {
				var okCnt = stun.ok_count != null ? Number(stun.ok_count) : (Array.isArray(stun.results) ? stun.results.filter(function(r) { return r && r.ok && !r.proxied; }).length : null);
				var totCnt = stun.total_count != null ? Number(stun.total_count) : (Array.isArray(stun.results) ? stun.results.filter(function(r) { return r && !r.proxied; }).length : null);
				var ratioTxt = (okCnt != null && totCnt != null && totCnt > 0) ? (okCnt + '/' + totCnt) : '';
				var stunTip = buildStunTip(stun, 'Fullcone (NAT1)', okCnt, totCnt);
				natStatusHtml = '<span class="orb-nat-val is-ok" title="' + esc(stunTip) + '">Fullcone (NAT1)</span>' + (ratioTxt ? ('<span class="orb-net-meta mono" title="' + esc(stunTip) + '">' + esc(ratioTxt) + '</span>') : '');
			} else if (stun && stun.ok && !stun.fullcone) {
				var uPorts = Number(stun.unique_ports) || 0, portTxt = uPorts > 0 ? ('(' + uPorts + Ltxt(' 端口', ' ports') + ')') : '';
				var symTip = buildStunTip(stun, 'Symmetric');
				natStatusHtml = '<span class="orb-nat-val is-warn" title="' + esc(symTip) + '">Symmetric</span>' + (portTxt ? ('<span class="orb-net-meta" title="' + esc(symTip) + '">' + esc(portTxt) + '</span>') : '');
			} else if (stun) {
				var failTip = buildStunTip(stun, '');
				natStatusHtml = '<span class="orb-nat-val is-idle" title="' + esc(failTip) + '">' + esc(Ltxt('探测失败', 'Inconclusive')) + '</span>';
			} else {
				natStatusHtml = '<span class="orb-net-empty">' + esc(Ltxt('未检测', 'Not probed')) + '</span>';
			}
			var stunBtnLabel = stun ? Ltxt('重测', 'Re-test') : Ltxt('检测', 'Probe'), lang = zi18n.getLang();
			var fmtShortCnt = function(n) { n = Number(n) || 0; return n >= 1000 ? ((n / 1000).toFixed(1).replace(/\.0$/, '') + 'k') : String(n); };
			var adFeatOff = (d.adblock_feature === false), adBypassed = !adFeatOff && (d.adblock_enabled === false);
			var adCnt = Number(d.adblock_count) || 0;
			var dnsMsRaw = (gw.wan_latency && gw.wan_latency.dns_ms != null && isFinite(Number(gw.wan_latency.dns_ms))) ? Number(gw.wan_latency.dns_ms) : null;
			var dnssecOn = gw.dnssec_proxy === true;
			var dnsMainCls = adFeatOff ? 'is-idle' : (adBypassed ? 'is-warn' : 'is-ok');
			var dnsMainTxt = adFeatOff ? Ltxt('未启用', 'Off') : (adBypassed ? Ltxt('放行中', 'Ads On') : (adCnt > 0 ? (fmtShortCnt(adCnt) + Ltxt(' 规则', ' rules')) : Ltxt('拦截中', 'Active')));
			var dnsMetaParts = [];
			if (dnssecOn) dnsMetaParts.push('DNSSEC');
			if (dnsMsRaw != null) dnsMetaParts.push((dnsMsRaw < 10 ? (Math.round(dnsMsRaw * 10) / 10) : Math.round(dnsMsRaw)) + 'ms');
			var dnsMetaTxt = dnsMetaParts.join(' · ');
			var dnsTip = [
				'Dnsmasq',
				Ltxt('广告防护: ', 'Adblock: ') + (adFeatOff ? Ltxt('模块未启用', 'module off') : (adBypassed ? Ltxt('放行中', 'bypassed') : (adCnt + Ltxt(' 条规则', ' rules')))),
				Ltxt('DNSSEC 透传：', 'DNSSEC Proxy: ') + (dnssecOn ? Ltxt('已启用', 'Enabled') : Ltxt('未启用', 'Off')),
				dnsMsRaw != null ? (Ltxt('本地解析: ', 'Local DNS: ') + dnsMsRaw + 'ms') : ''
			].filter(Boolean).join(' · ');
			var dnsStatusHtml = '<span class="orb-nat-val ' + dnsMainCls + '" title="' + esc(dnsTip) + '">' + esc(dnsMainTxt) + '</span>' +
				(dnsMetaTxt ? ('<span class="orb-net-meta tabular" title="' + esc(dnsTip) + '">' + esc(dnsMetaTxt) + '</span>') : '');

			if (!specsEl._refs || specsEl.getAttribute('data-gw-lang') !== lang) {
				specsEl.innerHTML =
					'<div class="orb-metric-grid tabular" id="zora-gw-specs-root">' +
						[['CPU', 'zora-gw-cpu-val', '--', 'cpu-sub', 'is-accent', 'cpu-fill'],
						 [Ltxt('内存', 'Memory'), 'zora-gw-ram-val', '--', 'ram-sub', 'is-ok', 'ram-fill'],
						 [Ltxt('连接 / 存储', 'Conn / Disk'), 'zora-gw-ct-val', 'CT --', 'ct-sub', 'is-accent', 'ct-fill'],
						 [Ltxt('运行时长', 'Uptime'), 'zora-gw-uptime', '--', 'up-sub', 'is-ok', 'dev-fill']].map(function(m) {
							return '<div class="orb-metric-cell"><div class="orb-metric-top"><span class="orb-metric-k">' + esc(m[0]) + '</span><span class="orb-metric-v tabular" id="' + m[1] + '">' + m[2] + '</span></div><div class="orb-metric-sub" data-gw="' + m[3] + '">--</div><div class="orb-mini-bar"><span class="orb-mini-fill ' + m[4] + '" data-gw="' + m[5] + '" style="width:0%"></span></div></div>';
						}).join('') +
					'</div>' +
					'<div class="orb-net-rows">' +
						'<div class="orb-net-row"><span class="orb-net-k"><i class="orb-dot is-wan" data-gw="wan-dot" aria-hidden="true"></i><span data-gw="wan-lbl">WAN · eth1</span></span><span class="orb-net-v tabular"><span data-gw="wan-ip-slot"></span><span class="orb-net-meta tabular" data-gw="wan-meta" style="display:none"><span data-gw="wan-isp"></span><span data-gw="wan-sep" style="display:none"> · </span><span class="tabular" id="zora-gw-ping" style="display:none"></span></span></span></div>' +
						'<div class="orb-net-row"><span class="orb-net-k"><i class="orb-dot is-lan" aria-hidden="true"></i><span data-gw="lan-lbl">LAN · eth0</span></span><span class="orb-net-v tabular"><span data-gw="lan-ip-slot"></span><div class="orb-svc-dots" id="zora-orb-svc-dots"></div></span></div>' +
						'<div class="orb-net-row"><span class="orb-net-k"><span class="orb-dot is-nat" data-gw="nat-dot" aria-hidden="true"></span>NAT · STUN</span><span class="orb-net-v tabular"><span data-gw="nat-status" style="display:inline-flex;align-items:center;gap:6px;"></span><button type="button" class="orb-stun-btn" data-orb-stun="1" data-gw="stun-btn"></button></span></div>' +
						'<div class="orb-net-row"><span class="orb-net-k"><span class="orb-dot is-dns" data-gw="dns-dot" aria-hidden="true"></span>DNS · Dnsmasq</span><span class="orb-net-v tabular"><span data-gw="dns-status" style="display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;"></span></span></div>' +
					'</div>';
				specsEl.setAttribute('data-gw-lang', lang);
				var qG = function(k) { return specsEl.querySelector('[data-gw="' + k + '"]'); };
				specsEl._refs = {
					cpuVal: specsEl.querySelector('#zora-gw-cpu-val'), cpuSub: qG('cpu-sub'), cpuFill: qG('cpu-fill'),
					ramVal: specsEl.querySelector('#zora-gw-ram-val'), ramSub: qG('ram-sub'), ramFill: qG('ram-fill'),
					ctVal: specsEl.querySelector('#zora-gw-ct-val'), ctSub: qG('ct-sub'), ctFill: qG('ct-fill'),
					upVal: specsEl.querySelector('#zora-gw-uptime'), upSub: qG('up-sub'), devFill: qG('dev-fill'),
					wanDot: qG('wan-dot'), wanLbl: qG('wan-lbl'), wanIpSlot: qG('wan-ip-slot'), wanIpSig: null,
					wanMeta: qG('wan-meta'), wanIsp: qG('wan-isp'), wanIspSig: null, wanSep: qG('wan-sep'), wanPing: specsEl.querySelector('#zora-gw-ping'),
					lanLbl: qG('lan-lbl'), lanIpSlot: qG('lan-ip-slot'), lanIpSig: null, svcDots: specsEl.querySelector('#zora-orb-svc-dots'), svcHtmlSig: null,
					natDot: qG('nat-dot'), natStatus: qG('nat-status'), natHtmlSig: null, stunBtn: qG('stun-btn'),
					dnsDot: qG('dns-dot'), dnsStatus: qG('dns-status'), dnsHtmlSig: null
				};
			}

			var gr = specsEl._refs;
			if (cpuRaw != null) tweenNum(this._tweens, 'gw-cpu', gr.cpuVal, cpuPct, function(v) { return Math.round(v) + '%'; }, 240); else { cancelTween(this._tweens, 'gw-cpu'); setTextIf(gr.cpuVal, '--'); }
			setTextIf(gr.cpuSub, cpuSub); setClassIf(gr.cpuFill, 'orb-mini-fill ' + cpuTone); setStyleIf(gr.cpuFill, 'width', cpuPct.toFixed(1) + '%');
			if (totKb > 0) tweenNum(this._tweens, 'gw-ram', gr.ramVal, ramPct, function(v) { return Math.round(v) + '%'; }, 240); else { cancelTween(this._tweens, 'gw-ram'); setTextIf(gr.ramVal, '--'); }
			setTextIf(gr.ramSub, ramSub); setClassIf(gr.ramFill, 'orb-mini-fill ' + ramTone); setStyleIf(gr.ramFill, 'width', ramPct.toFixed(1) + '%');
			if (ctCount != null) tweenNum(this._tweens, 'gw-ct', gr.ctVal, ctCount, function(v) { return 'CT ' + Math.round(v); }, 240); else { cancelTween(this._tweens, 'gw-ct'); setTextIf(gr.ctVal, 'CT --'); }
			setTextIf(gr.ctSub, ctSub); setClassIf(gr.ctFill, 'orb-mini-fill ' + ctTone); setStyleIf(gr.ctFill, 'width', ctPct.toFixed(1) + '%');
			setTextIf(gr.upVal, upVal); setTextIf(gr.upSub, upSub); setClassIf(gr.upSub, 'orb-metric-sub' + (oomCnt > 0 ? ' is-warn' : '')); setStyleIf(gr.devFill, 'width', devPct + '%');
			setClassIf(gr.wanDot, 'orb-dot is-wan' + (wanUp ? '' : ' is-down')); setTextIf(gr.wanLbl, 'WAN · ' + wanPhys); setTitleIf(gr.wanLbl, wanDev !== wanPhys ? (wanPhys + ' (' + wanDev + ')') : wanPhys);
			var lanDevs = asArr(gw.lan_devs), lanSubnets = asArr(gw.lan_subnets), extraVlans = lanDevs.length > 1 ? (lanDevs.length - 1) : 0;
			var lanLblTxt = 'LAN · ' + lanPhys + (extraVlans > 0 ? (' +' + extraVlans + ' VLAN') : '');
			var lanLblTip = extraVlans > 0
				? (lanDevs.join(', ') + (lanSubnets.length ? (' · ' + lanSubnets.join(', ')) : ''))
				: (lanDev !== lanPhys ? (lanPhys + ' (' + lanDev + ')') : lanPhys);
			setTextIf(gr.lanLbl, lanLblTxt); setTitleIf(gr.lanLbl, lanLblTip);

			var wanIpSig = wanIp + '|' + lang;
			if (gr.wanIpSig !== wanIpSig) {
				gr.wanIpSig = wanIpSig;
				gr.wanIpSlot.innerHTML = wanIp
					? hBtn('orb-net-copy mono', esc(wanIp), { id: 'zora-orb-wan-copy', 'data-copy-ip': wanIp, 'data-copy-lbl': 'WAN IP', title: Ltxt('点击复制 WAN IP: ', 'Copy WAN IP: ') + wanIp })
					: '<span class="orb-net-empty">' + esc(Ltxt('未分配', 'Unassigned')) + '</span>';
			}
			var lanIpSig = lanIp + '|' + lang;
			if (gr.lanIpSig !== lanIpSig) {
				gr.lanIpSig = lanIpSig;
				gr.lanIpSlot.innerHTML = (lanIp && lanIp !== '--')
					? hBtn('orb-net-copy mono', esc(lanIp), { id: 'zora-orb-lan-copy', 'data-copy-ip': lanIp, 'data-copy-lbl': 'LAN IP', title: Ltxt('点击复制 LAN IP: ', 'Copy LAN IP: ') + lanIp })
					: '<span class="orb-net-empty">--</span>';
			}
			if (wanMeta) {
				setStyleIf(gr.wanMeta, 'display', ''); setTitleIf(gr.wanMeta, wanMeta);
				if (gr.wanIspSig !== ispHtml) { gr.wanIspSig = ispHtml; gr.wanIsp.innerHTML = ispHtml; }
				setStyleIf(gr.wanSep, 'display', (ispTxt && hasPing) ? '' : 'none');
				if (hasPing) { setStyleIf(gr.wanPing, 'display', ''); tweenNum(this._tweens, 'gw-ping', gr.wanPing, Number(cnMs), function(v) { return Math.round(v) + 'ms'; }, 240); }
				else { cancelTween(this._tweens, 'gw-ping'); setStyleIf(gr.wanPing, 'display', 'none'); }
			} else { cancelTween(this._tweens, 'gw-ping'); setStyleIf(gr.wanMeta, 'display', 'none'); }
			if (gr.svcHtmlSig !== svcHtml) { gr.svcHtmlSig = svcHtml; gr.svcDots.innerHTML = svcHtml; }
			setClassIf(gr.natDot, 'orb-dot ' + natDotCls);
			if (gr.natHtmlSig !== natStatusHtml) { gr.natHtmlSig = natStatusHtml; gr.natStatus.innerHTML = natStatusHtml; }
			if (gr.dnsHtmlSig !== dnsStatusHtml) { gr.dnsHtmlSig = dnsStatusHtml; gr.dnsStatus.innerHTML = dnsStatusHtml; }
			setTextIf(gr.stunBtn, stunBtnLabel);
			if (gr.stunBtn.disabled !== stunBusy) gr.stunBtn.disabled = stunBusy;
		}
		var liveTagEl = this.byId('zora-orb-live-tag');
		setTextIf(liveTagEl, this.formatOrbLiveTag());
		setTitleIf(liveTagEl, T('orb.live_tag_title'));
		var ipv6Btn = this.byId('zora-act-ipv6'), panicBtn = this.byId('zora-act-panic'), adBtn = this.byId('zora-act-adblock');
		if (ipv6Btn) ipv6Btn.classList.toggle('is-on', !!d.ipv6_on);
		if (panicBtn) panicBtn.classList.toggle('is-on', panicOn);
		if (adBtn) {
			var adFeatOff = (d.adblock_feature === false);
			var adBypassed = !adFeatOff && (d.adblock_enabled === false);
			adBtn.disabled = adFeatOff;
			adBtn.classList.toggle('is-on', adBypassed);
			setAttrIf(adBtn, 'aria-pressed', adBypassed ? 'true' : 'false');
			setTextIf(adBtn.querySelector('#zora-act-adblock-lbl') || this.byId('zora-act-adblock-lbl'), adBypassed ? Ltxt('放行中', 'Ads On') : Ltxt('广告放行', 'Allow Ads'));
			setTitleIf(adBtn, adFeatOff
				? Ltxt('DNS 广告防护模块未启用（可在 设置 → 系统 → 模块 中开启）', 'DNS Adblock module is disabled in Settings → System → Modules')
				: (adBypassed ? Ltxt('当前处于广告放行状态（DNS 防护已停用），再次点击恢复拦截', 'Ads are currently allowed (DNS adblock off); click to resume blocking') : Ltxt('点击停用 DNS 广告防护（持续放行，再次点击恢复）', 'Disable DNS adblock persistently until toggled off')));
		}
	},

	buildTrendDetailHtml: function(item, isDirectOnly) {
		return '<span class="ztd-time" style="white-space:nowrap;flex-shrink:0;">' + esc(this.formatTrendDetailTitle(item.pt.label)) + '</span>' +
			'<span class="ztd-sep" style="flex-shrink:0;">·</span><span class="ztd-total" style="white-space:nowrap;flex-shrink:0;"><strong>' + fmtBytes(item.tot) + '</strong></span>' +
			'<span class="ztd-seg" style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><span class="cbd-dot is-direct"></span>↓' + fmtBytesCompact(item.dd) + ' ↑' + fmtBytesCompact(item.du) + '</span>' +
			(!isDirectOnly ? ('<span class="ztd-seg" style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><span class="cbd-dot is-proxy"></span>↓' + fmtBytesCompact(item.pd) + ' ↑' + fmtBytesCompact(item.pu) + '</span>') : '') +
			'<span class="ztd-drill-link" style="flex-shrink:0;">' + Ltxt('明细 ', 'By Client ') + SVG_CHEVRON_RIGHT + '</span>';
	},

	updateTrendHeader: function() {
		var trRangeBtn = this.byId('zora-tr-range-btn'), trRangeLbl = trRangeBtn ? trRangeBtn.querySelector('.zora-range-trigger-lbl') : null;
		if (trRangeLbl) setTextIf(trRangeLbl, this.getRangePillText()); else setTextIf(trRangeBtn, this.getRangePillText());
		var isDirect = this.trendMode === 'direct';
		var modeBtn = this.byId('zora-tr-mode-btn');
		var modeLbl = (modeBtn && modeBtn.querySelector('#zora-tr-mode-lbl')) || this.byId('zora-tr-mode-lbl');
		setTextIf(modeLbl, isDirect ? Ltxt('直连', 'Direct') : Ltxt('分流', 'Split'));
		if (modeBtn) {
			modeBtn.classList.toggle('is-active', isDirect);
			setAttrIf(modeBtn, 'aria-pressed', isDirect ? 'true' : 'false');
		}
	},

	updateTrendCard: function(isFastTick) {
		var box = this.byId('zora-trend-body');
		if (!box) return;
		var existingBars = this.byId('zora-trend-bars');
		if (isFastTick && ((existingBars && existingBars.matches && existingBars.matches(':hover')) || (document.activeElement && box.contains(document.activeElement)))) return;
		var self = this, cfg = this.getWidgetCfg('trend') || { w: 6, h: 2 }, stageH = cfg.h === 1 ? 84 : (cfg.h === 3 ? 228 : 142), lang = zi18n.getLang();
		var t = this.trafficTrend || {}, series = asArr(t.series);
		if (!series.length && Array.isArray(t.daily) && t.daily.length) {
			series = t.daily.slice().reverse().map(function(pt) { return { label: (pt.day || '').slice(5), key: pt.day, du: pt.du || 0, dd: pt.dd || 0, pu: pt.pu || 0, pd: pt.pd || 0 }; });
		}
		if (!series.length) {
			this._trendState = null; this.trendSelectedIdx = null;
			var hsEmpty = this.byId('zora-tr-head-summary'); if (hsEmpty) { setTextIf(hsEmpty, ''); setTitleIf(hsEmpty, ''); setStyleIf(hsEmpty, 'display', 'none'); }
			var emptySig = 'empty:' + lang;
			if (box._lastTrendSig !== emptySig || !box.firstElementChild) {
				box._lastTrendSig = emptySig; box._trendStructSig = ''; box._trendRefs = null;
				box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无当前时间段趋势采样数据', 'No trend samples for selected range') + '</div>';
			}
			return;
		}

		var isDirectOnly = (this.trendMode === 'direct') || !this.isHonkRunning();
		var rawMax = 0, peakIdx = 0, latestNonZeroIdx = -1, ptsSumDD = 0, ptsSumDU = 0, ptsSumPD = 0, ptsSumPU = 0;
		var pts = series.map(function(pt, idx) {
			var dd = Number(pt.dd || 0), du = Number(pt.du || 0), pd = isDirectOnly ? 0 : Number(pt.pd || 0), pu = isDirectOnly ? 0 : Number(pt.pu || 0), tot = dd + du + pd + pu;
			ptsSumDD += dd; ptsSumDU += du; ptsSumPD += pd; ptsSumPU += pu;
			if (tot > rawMax) { rawMax = tot; peakIdx = idx; }
			if (tot > 0) latestNonZeroIdx = idx;
			return { pt: pt, dd: dd, du: du, pd: pd, pu: pu, tot: tot };
		});
		var axisMax = rawMax > 0 ? rawMax : 1024, activeIdx = latestNonZeroIdx >= 0 ? latestNonZeroIdx : peakIdx;
		if (this.trendSelectedIdx != null && this.trendSelectedIdx >= 0 && this.trendSelectedIdx < pts.length) activeIdx = this.trendSelectedIdx;
		var sumObj = t.summary || {};
		var sDD = Number(sumObj.direct_dn != null ? sumObj.direct_dn : ptsSumDD), sDU = Number(sumObj.direct_up != null ? sumObj.direct_up : ptsSumDU);
		var sPD = isDirectOnly ? 0 : Number(sumObj.proxy_dn != null ? sumObj.proxy_dn : ptsSumPD), sPU = isDirectOnly ? 0 : Number(sumObj.proxy_up != null ? sumObj.proxy_up : ptsSumPU);
		if (sDD + sDU + sPD + sPU === 0 && rawMax > 0) { sDD = ptsSumDD; sDU = ptsSumDU; sPD = ptsSumPD; sPU = ptsSumPU; }
		var sDirect = sDD + sDU, sProxy = sPD + sPU, sTotal = sDirect + sProxy;

		var loadedRange = t.range || this.trafficRange || 'today', rangeLabel = this.getRangeLabel();
		var isNarrow = (window.innerWidth <= 760) || (cfg.w <= 4), maxTicks = isNarrow ? 5 : (cfg.w >= 12 ? 12 : 8);
		var stride = pts.length <= 10 ? 1 : Math.max(1, Math.ceil(pts.length / maxTicks));
		var peakLabel = pts[peakIdx] ? this.formatTrendXLabel(pts[peakIdx].pt.label) : '--';
		var labelsSig = pts.map(function(x) { return (x.pt.key || '') + ':' + (x.pt.label || ''); }).join('|');
		var structSig = [loadedRange, isDirectOnly ? 1 : 0, lang, cfg.w, cfg.h, isNarrow ? 1 : 0, pts.length, labelsSig].join('\x1d');
		var valsSig = pts.map(function(x) { return x.dd + ',' + x.du + ',' + x.pd + ',' + x.pu; }).join(';');
		var trendSig = [structSig, rangeLabel, activeIdx, peakIdx, sDD, sDU, sPD, sPU, valsSig].join('\x1d');
		if (box._lastTrendSig === trendSig && box._trendRefs && existingBars) return;

		var totalLblTxt = rangeLabel + Ltxt('总流量', ' Total');
		var dirSubTitle = '↓ ' + fmtBytes(sDD) + ' · ↑ ' + fmtBytes(sDU), dirSubText = '↓' + fmtBytesCompact(sDD) + ' ↑' + fmtBytesCompact(sDU);
		var prxSubTitle = '↓ ' + fmtBytes(sPD) + ' · ↑ ' + fmtBytes(sPU), prxSubText = '↓' + fmtBytesCompact(sPD) + ' ↑' + fmtBytesCompact(sPU);
		var peakTitle = rawMax > 0 ? (peakLabel + ' · ' + fmtBytes(rawMax)) : '0 B', peakText = rawMax > 0 ? (peakLabel + ' · ' + fmtBytesCompact(rawMax)) : '0 B';
		/* space #1: compact header summary replaces the duplicate 4-cell KPI row unless tall/wide */
		var compactKpi = !(cfg.h >= 3 || cfg.w >= 8);
		var headSumEl = this.byId('zora-tr-head-summary');
		var headSumTxt = compactKpi ? (Ltxt('总 ', 'Σ ') + fmtBytesCompact(sTotal) + ' · ' + Ltxt('峰 ', 'Peak ') + (rawMax > 0 ? fmtBytesCompact(rawMax) : '0 B')) : '';
		var headSumTip = totalLblTxt + ' ' + fmtBytes(sTotal) + ' · ' + T('common.direct') + ' ' + fmtBytes(sDirect) + (!isDirectOnly ? (' · ' + T('common.proxy') + ' ' + fmtBytes(sProxy)) : '') + ' · ' + Ltxt('峰值时段 ', 'Peak bucket ') + peakTitle;
		if (headSumEl) { setTextIf(headSumEl, headSumTxt); setTitleIf(headSumEl, headSumTip); setStyleIf(headSumEl, 'display', compactKpi ? '' : 'none'); }
		var fmtAria = function(it) {
			return self.formatTrendDetailTitle(it.pt.label) + ' ' + T('common.total') + ' ' + fmtBytes(it.tot) + ' ' + T('common.direct') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(it.dd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(it.du) + (isDirectOnly ? '' : (' ' + T('common.proxy') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(it.pd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(it.pu)));
		};

		if (box._trendStructSig === structSig && box._trendRefs && existingBars) {
			var tr = box._trendRefs;
			setTextIf(tr.kpiTotalLbl, totalLblTxt); setTextIf(tr.kpiTotalVal, fmtBytes(sTotal)); setTextIf(tr.kpiDirectVal, fmtBytes(sDirect));
			if (tr.kpiDirectSub) { setTextIf(tr.kpiDirectSub, dirSubText); setAttrIf(tr.kpiDirectSub, 'title', dirSubTitle); }
			if (!isDirectOnly) { setTextIf(tr.kpiProxyVal, fmtBytes(sProxy)); if (tr.kpiProxySub) { setTextIf(tr.kpiProxySub, prxSubText); setAttrIf(tr.kpiProxySub, 'title', prxSubTitle); } }
			if (tr.kpiPeakVal) { setTextIf(tr.kpiPeakVal, peakText); setAttrIf(tr.kpiPeakVal, 'title', peakTitle); }
			setTextIf(tr.yMax, fmtBytes(axisMax)); setTextIf(tr.yTwoThirds, fmtBytes(axisMax * 2 / 3)); setTextIf(tr.yOneThird, fmtBytes(axisMax / 3));

			var hoveringBars = !!(existingBars.matches && existingBars.matches(':hover')), focusIdx = activeIdx;
			if (hoveringBars) {
				var hoveredCol = existingBars.querySelector('.zora-trend-col:hover') || existingBars.querySelector('.zora-trend-col.is-active');
				if (hoveredCol) { var hIdx = Number(hoveredCol.getAttribute('data-trend-idx')); if (hIdx >= 0 && hIdx < pts.length) focusIdx = hIdx; }
			}
			for (var i = 0; i < pts.length; i++) {
				var pItem = pts[i], cr = tr.cols[i];
				if (!cr) continue;
				var pPct = pItem.tot > 0 ? Math.max(3, Math.min(100, (pItem.tot / axisMax) * 100)) : 0, pPctStr = pPct.toFixed(1) + '%';
				var showTop = pItem.tot > 0 && ((pts.length <= 10) || (i === peakIdx));
				setAttrIf(cr.col, 'aria-label', fmtAria(pItem));
				if (!hoveringBars) cr.col.classList.toggle('is-active', i === activeIdx);
				if (cr.topVal) {
					if (showTop) { setStyleIf(cr.topVal, 'display', ''); if (cr.topVal.style.getPropertyValue('--bar-h') !== pPctStr) cr.topVal.style.setProperty('--bar-h', pPctStr); setTextIf(cr.topVal, fmtBytes(pItem.tot)); }
					else setStyleIf(cr.topVal, 'display', 'none');
				}
				if (cr.stack) { setStyleIf(cr.stack, 'height', pPct > 0 ? pPctStr : '0%'); setStyleIf(cr.stack, 'opacity', pPct > 0 ? '' : '0'); }
				[[cr.segPU, pItem.pu], [cr.segPD, pItem.pd], [cr.segDU, pItem.du], [cr.segDD, pItem.dd]].forEach(function(p) {
					if (!p[0]) return;
					if (pItem.tot > 0 && p[1] > 0) { setStyleIf(p[0], 'display', ''); setStyleIf(p[0], 'height', (p[1] * 100 / pItem.tot).toFixed(1) + '%'); }
					else { setStyleIf(p[0], 'display', 'none'); setStyleIf(p[0], 'height', '0%'); }
				});
			}
			this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
			var focusItem = pts[focusIdx] || pts[0];
			if (tr.detailEl && focusItem) { var detHtml = this.buildTrendDetailHtml(focusItem, isDirectOnly); if (tr.detailEl._lastHtml !== detHtml) { tr.detailEl.innerHTML = detHtml; tr.detailEl._lastHtml = detHtml; } }
			box._lastTrendSig = trendSig;
			return;
		}

		var kpiHtml = compactKpi ? '' : hRow('zora-trend-kpis tabular', [
			'<div class="zora-trend-kpi"><span class="zora-kpi-lbl" data-tk="tot-lbl">' + esc(totalLblTxt) + '</span><span class="zora-kpi-val" data-tk="tot-val">' + fmtBytes(sTotal) + '</span></div>',
			'<div class="zora-trend-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span><span class="zora-kpi-val" data-tk="dir-val">' + fmtBytes(sDirect) + '</span><span class="zora-kpi-sub" data-tk="dir-sub" title="' + esc(dirSubTitle) + '">' + dirSubText + '</span></div>',
			!isDirectOnly ? '<div class="zora-trend-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span><span class="zora-kpi-val" data-tk="prx-val">' + fmtBytes(sProxy) + '</span><span class="zora-kpi-sub" data-tk="prx-sub" title="' + esc(prxSubTitle) + '">' + prxSubText + '</span></div>' : '',
			'<div class="zora-trend-kpi"><span class="zora-kpi-lbl">' + Ltxt('峰值时段', 'Peak Bucket') + '</span><span class="zora-kpi-val" data-tk="peak-val" title="' + esc(peakTitle) + '">' + esc(peakText) + '</span></div>'
		]);
		var barsHtml = pts.map(function(item, idx) {
			var pct = item.tot > 0 ? Math.max(3, Math.min(100, (item.tot / axisMax) * 100)) : 0, pctStr = pct.toFixed(2) + '%';
			var showTopVal = item.tot > 0 && ((pts.length <= 10) || (idx === peakIdx));
			var segStyle = function(val) { return (item.tot > 0 && val > 0) ? ('height:' + (val * 100 / item.tot).toFixed(2) + '%') : 'height:0%;display:none'; };
			return '<div class="zora-trend-col' + (idx === activeIdx ? ' is-active' : '') + '" data-trend-idx="' + idx + '" tabindex="0" role="button" aria-label="' + esc(fmtAria(item)) + '">' +
				'<span class="zora-bar-top-val tabular" style="--bar-h:' + pctStr + (showTopVal ? '' : ';display:none') + '">' + (showTopVal ? fmtBytes(item.tot) : '') + '</span>' +
				'<div class="zora-bar-stack" style="height:' + (pct > 0 ? pctStr : '0%') + (pct > 0 ? '' : ';opacity:0') + '">' +
				'<span class="zora-bar-seg is-pu" style="' + segStyle(item.pu) + '"></span><span class="zora-bar-seg is-pd" style="' + segStyle(item.pd) + '"></span>' +
				'<span class="zora-bar-seg is-du" style="' + segStyle(item.du) + '"></span><span class="zora-bar-seg is-dd" style="' + segStyle(item.dd) + '"></span></div></div>';
		}).join('');
		var xaxisHtml = pts.map(function(item, idx) {
			var show = (idx === 0) || (idx === pts.length - 1) || (idx % stride === 0 && (pts.length - 1 - idx) >= Math.max(1, Math.floor(stride * 0.55)));
			return '<span class="zora-xaxis-tick tabular' + (idx === 0 ? ' is-first' : '') + (idx === pts.length - 1 ? ' is-last' : '') + '">' + (show ? esc(self.formatTrendXLabel(item.pt.label)) : '') + '</span>';
		}).join('');

		box.innerHTML =
			'<div class="zora-trend-chart" id="zora-trend-chart" data-loaded-range="' + esc(loadedRange) + '">' + kpiHtml +
				'<div class="zora-trend-detail tabular" id="zora-trend-detail" style="flex-wrap:nowrap;overflow:hidden;gap:7px;"></div>' +
				'<div class="zora-trend-plot">' +
					'<div class="zora-trend-yaxis tabular"><span data-ty="max">' + fmtBytes(axisMax) + '</span><span data-ty="two">' + fmtBytes(axisMax * 2 / 3) + '</span><span data-ty="one">' + fmtBytes(axisMax / 3) + '</span><span>0</span></div>' +
					'<div class="zora-trend-bars-wrap"><div class="zora-trend-stage" style="height:' + stageH + 'px;">' +
						'<div class="zora-trend-gridlines"><div class="zora-trend-gridline" style="bottom:100%"></div><div class="zora-trend-gridline" style="bottom:66.67%"></div><div class="zora-trend-gridline" style="bottom:33.33%"></div><div class="zora-trend-gridline is-base" style="bottom:0"></div></div>' +
						'<div class="zora-trend-bars" id="zora-trend-bars">' + barsHtml + '</div></div><div class="zora-trend-xaxis">' + xaxisHtml + '</div></div>' +
				'</div></div>';

		var colNodes = box.querySelectorAll('#zora-trend-bars > .zora-trend-col'), colRefs = [];
		for (var ci = 0; ci < colNodes.length; ci++) {
			var cEl = colNodes[ci];
			colRefs.push({ col: cEl, topVal: cEl.querySelector('.zora-bar-top-val'), stack: cEl.querySelector('.zora-bar-stack'), segPU: cEl.querySelector('.zora-bar-seg.is-pu'), segPD: cEl.querySelector('.zora-bar-seg.is-pd'), segDU: cEl.querySelector('.zora-bar-seg.is-du'), segDD: cEl.querySelector('.zora-bar-seg.is-dd') });
		}
		var detailEl = box.querySelector('#zora-trend-detail'), qTk = function(k) { return box.querySelector('[data-tk="' + k + '"]'); };
		box._trendRefs = { kpiTotalLbl: qTk('tot-lbl'), kpiTotalVal: qTk('tot-val'), kpiDirectVal: qTk('dir-val'), kpiDirectSub: qTk('dir-sub'), kpiProxyVal: qTk('prx-val'), kpiProxySub: qTk('prx-sub'), kpiPeakVal: qTk('peak-val'), yMax: box.querySelector('[data-ty="max"]'), yTwoThirds: box.querySelector('[data-ty="two"]'), yOneThird: box.querySelector('[data-ty="one"]'), detailEl: detailEl, cols: colRefs };
		box._trendStructSig = structSig; box._lastTrendSig = trendSig;
		this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
		var item = pts[activeIdx] || pts[0];
		if (detailEl && item) { var initDetHtml = this.buildTrendDetailHtml(item, isDirectOnly); detailEl.innerHTML = initDetHtml; detailEl._lastHtml = initDetHtml; }
	},

	getAppsRangeLabel: function() {
		var r = this.appsRange || 'today', en = zi18n.isEn();
		if (r === 'yesterday') return T('range.yesterday');
		if (r === 'week' || r === '7d') return T('range.7d');
		if (r === 'custom' && this.appsCustomStart && this.appsCustomEnd) {
			var fmtMd = function(ymd) {
				var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
				if (!m) return String(ymd || '');
				return en ? (['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + Number(m[3])) : (Number(m[2]) + '月' + Number(m[3]) + '日');
			};
			var parseK = function(raw) {
				var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?$/.exec(String(raw || '').trim());
				return m ? { ymd: m[1] + '-' + m[2] + '-' + m[3], hr: m[4] != null ? m[4] : null } : null;
			};
			var sK = parseK(this.appsCustomStart), eK = parseK(this.appsCustomEnd);
			if (sK && eK && (sK.hr != null || eK.hr != null)) {
				var fullDay = sK.hr === '00' && eK.hr === '23';
				if (!fullDay) {
					if (sK.ymd === eK.ymd) {
						if (sK.hr === eK.hr) return fmtMd(sK.ymd) + ' ' + sK.hr + (en ? ':00' : '时');
						return fmtMd(sK.ymd) + ' ' + (sK.hr || '00') + '–' + (eK.hr || '23');
					}
					return fmtMd(sK.ymd) + ' ' + (sK.hr || '00') + '–' + fmtMd(eK.ymd) + ' ' + (eK.hr || '23');
				}
				return sK.ymd === eK.ymd ? fmtMd(sK.ymd) : (fmtMd(sK.ymd) + '–' + fmtMd(eK.ymd));
			}
			return this.appsCustomStart === this.appsCustomEnd ? fmtMd(this.appsCustomStart) : (fmtMd(this.appsCustomStart) + '–' + fmtMd(this.appsCustomEnd));
		}
		return T('range.today');
	},

	_fetchAppsForRange: function(range, startDate, endDate) {
		var self = this, aSeq = ++this._appsReqSeq;
		var call = (range === 'custom' && startDate && endDate) ? zrpc.callAppStats('custom', startDate, endDate) : zrpc.callAppStats(range);
		return Promise.all([safeCall(call), safeCall(zrpc.callQosList())]).then(function(r) {
			if (aSeq !== self._appsReqSeq) return;
			self.appStats = r[0] || {}; self.qosRules = (r[1] && r[1].rules) || []; self.updateAppsHeader(); self.updateAppsCard();
		});
	},

	_openAppsCalPopover: function(anchor) {
		var self = this, en = zi18n.isEn();
		var old = document.getElementById('zora-apps-cal-pop');
		if (old) {
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else { dismissDynamicOverlay(old); var sEl = dom.byId('zora-scrim'); if (sEl) sEl.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
			return;
		}
		if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
		var overlays = document.getElementById('zora-overlays-root') || document.body;
		var pop = E('div', { 'id': 'zora-apps-cal-pop', 'class': 'glass-popover zora-range-popover glass-overlay-panel', 'role': 'dialog', 'aria-modal': 'true', 'aria-label': en ? 'App stats time range' : '应用统计时间范围' });
		pop.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-range-pop-head"><div><div class="zora-range-pop-title">' + esc(en ? 'Time Range' : '时间范围选择') +
			'</div><div class="zora-overlay-sub">' + esc(en ? 'Filter app and per-device traffic by date and hour' : '按日期与小时筛选应用与终端流量排行') +
			'</div></div>' + hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-apps-cal-close' }) + '</div>' +
			'<div id="zora-apps-cal-host"></div>';
		var closePop = function() {
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else { dismissDynamicOverlay(pop); var sEl = dom.byId('zora-scrim'); if (sEl) sEl.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
		};
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);
		var activeDays = {};
		asArr(this.appStats && this.appStats.avail_days).forEach(function(d) {
			if (d) activeDays[String(d).slice(0, 10)] = true;
		});
		var parseKey = function(raw) {
			var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?/.exec(String(raw || '').trim());
			return m ? { ymd: m[1] + '-' + m[2] + '-' + m[3], hr: m[4] != null ? Number(m[4]) : null } : null;
		};
		var nowD = new Date(), curRange = this.appsRange || 'today';
		var startDate = zui.fmtYmd(nowD), endDate = startDate;
		var startHour = 0, endHour = 23;
		if (curRange === 'custom' && this.appsCustomStart && this.appsCustomEnd) {
			var sP = parseKey(this.appsCustomStart), eP = parseKey(this.appsCustomEnd);
			startDate = (sP && sP.ymd) || this.appsCustomStart;
			endDate = (eP && eP.ymd) || this.appsCustomEnd;
			if (sP && sP.hr != null) startHour = Math.max(0, Math.min(23, sP.hr));
			if (eP && eP.hr != null) endHour = Math.max(0, Math.min(23, eP.hr));
		} else if (curRange === 'yesterday') {
			startDate = zui.fmtYmd(new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 1));
			endDate = startDate;
		} else if (curRange === 'week' || curRange === '7d') {
			startDate = zui.fmtYmd(new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 6));
		}
		zui.mountRangeCalendar(pop.querySelector('#zora-apps-cal-host'), {
			presets: [
				{ k: 'today', zh: '今天', en: 'Today' },
				{ k: 'yesterday', zh: '昨天', en: 'Yesterday' },
				{ k: 'week', zh: '7 天', en: '7 Days' },
				{ k: 'custom', zh: '自定义', en: 'Custom' }
			],
			activePreset: curRange,
			startDate: startDate,
			endDate: endDate,
			startHour: startHour,
			endHour: endHour,
			activeDays: activeDays,
			showHours: true,
			applyLabel: en ? 'Apply' : '查看',
			onCancel: closePop,
			onPreset: function(k) {
				self.appsRange = k; closePop(); self.updateAppsHeader();
				self._fetchAppsForRange(k);
			},
			onApply: function(res) {
				var fullDay = (res.startHour === 0 && res.endHour === 23);
				var sKey = fullDay ? res.startDate : (res.startKey || res.startDate);
				var eKey = fullDay ? res.endDate : (res.endKey || res.endDate);
				self.appsCustomStart = sKey; self.appsCustomEnd = eKey;
				self.appsRange = 'custom'; closePop(); self.updateAppsHeader();
				self._fetchAppsForRange('custom', sKey, eKey);
			}
		});
		positionAnchoredPopover(pop, anchor, 468, 390);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(pop, closePop);
		void pop.offsetWidth; pop.classList.add('is-open');
		pop.querySelector('#zora-apps-cal-close').addEventListener('click', closePop);
	},

	updateAppsHeader: function() {
		if (!this.cardEls.apps) return;
		this.cardEls.apps.querySelectorAll('[data-app-mode]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-app-mode') === this.appsViewMode); }, this);
		var rngBtn = this.cardEls.apps.querySelector('#zora-apps-range-btn');
		var st = this.appStats || {};
		var customHour = this.appsRange === 'custom' && (/\s+\d{2}$/.test(String(this.appsCustomStart || '')) || /\s+\d{2}$/.test(String(this.appsCustomEnd || '')));
		var fallbackDaily = !!st.fallback_daily_only || (customHour && st.hourly_available === false);
		var dailyOnly = st.hourly_available === false;
		var noteEl = this.cardEls.apps.querySelector('#zora-apps-hour-note');
		if (noteEl) {
			var noteTxt = fallbackDaily ? zi18n.t('apps.hour_fallback_note') : (dailyOnly ? zi18n.t('apps.daily_only_note') : '');
			noteEl.textContent = noteTxt;
			noteEl.hidden = !noteTxt;
			noteEl.title = noteTxt ? zi18n.t('apps.daily_only_tip') : '';
		}
		if (rngBtn) {
			var isCustom = (this.appsRange === 'custom' && this.appsCustomStart && this.appsCustomEnd);
			var lbl = rngBtn.querySelector('.zora-range-trigger-lbl');
			if (lbl) lbl.textContent = this.getAppsRangeLabel();
			rngBtn.classList.toggle('is-active', !!isCustom);
			var tip = isCustom ? (this.appsCustomStart + ' ~ ' + this.appsCustomEnd) : Ltxt('选择应用统计时间范围', 'Select app stats time range');
			if (fallbackDaily) tip += ' · ' + zi18n.t('apps.hour_fallback_note');
			else if (dailyOnly) tip += ' · ' + zi18n.t('apps.daily_only_note');
			rngBtn.title = tip; rngBtn.setAttribute('aria-label', tip);
		}
	},

	updateAppsCard: function() {
		var box = this.byId('zora-apps-body');
		if (!box) return;
		var self = this, lang = zi18n.getLang();

		if (this.appsViewMode === 'device') {
			cancelTweensWithPrefix(this._tweens, 'app-b:');
			box._lastAppsEmptySig = '';
			var devs = asArr(this.appStats && this.appStats.dev);
			if (!devs.length) {
				var devEmptySig = 'device:empty:' + lang;
				if (box._lastAppsDevSig === devEmptySig && box.firstElementChild) return;
				box._lastAppsDevSig = devEmptySig;
				box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无已识别的终端应用流量', 'No recognized per-device app traffic yet') + '</div>';
				return;
			}
			var topDevs = devs.slice(0, 20);
			var devEntries = topDevs.map(function(d) {
				var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac || '-', devInfo = self.devInfoFor(d), devApps = asArr(d.apps);
				return { d: d, dispName: dispName, devInfo: devInfo, iconKey: zicons.resolveDeviceKey(devInfo), topApps: devApps.slice(0, 3), appTotal: devApps.length };
			});
			var devSig = 'device:' + lang + ':' + devEntries.map(function(ent) {
				var d = ent.d, apSig = ent.topApps.map(function(ap) { return [ap.app || ap.name || '', ap.class || '', Number(ap.bytes || 0)].join(','); }).join(';') + ':' + ent.appTotal;
				return [d.ip || '', d.mac || '', ent.dispName, d.vendor || '', ent.devInfo.ingress || '', ent.devInfo.ingress_tag || '', ent.iconKey, Number(d.bytes || 0), Number(d.up_bytes || 0), Number(d.dn_bytes || 0), Number(d.dd_bytes || 0), Number(d.du_bytes || 0), Number(d.pd_bytes || 0), Number(d.pu_bytes || 0), apSig].join('\x1f');
			}).join('\x1e');
			if (box._lastAppsDevSig === devSig && box.firstElementChild) return;

			var prevDevScroll = box.scrollTop, maxDevBytes = Math.max(1, topDevs[0].bytes || 1);
			box.innerHTML = hRow('zora-app-list', devEntries.map(function(ent) {
				var d = ent.d, dispName = ent.dispName, subIp = (d.ip && dispName !== d.ip) ? d.ip : '', pct = Math.max(4, Math.round((d.bytes || 0) * 100 / maxDevBytes));
				var dQ = readAppQuad(d);
				var dUp = Number(d.up_bytes || 0) || (dQ ? (dQ.du + dQ.pu) : 0);
				var dDn = Number(d.dn_bytes || 0) || (dQ ? (dQ.dd + dQ.pd) : 0);
				var dDirHtml = fmtDirCompact(dUp, dDn), dDirTip = fmtDirTip(dUp, dDn, d);
				/* space #10A: compact inline micro app icons on the device row replace the second-row wide chips */
				var appTip = ent.topApps.map(function(ap) {
					var rawApp = ap.app || ap.name || '';
					return (formatAppName(rawApp) || rawApp) + ' ' + fmtBytesCompact(ap.bytes || 0);
				}).join(' · ') + (ent.appTotal > 3 ? (' · +' + (ent.appTotal - 3)) : '');
				var appAria = Ltxt('应用：', 'Apps: ') + appTip;
				var appIconsHtml = ent.topApps.length ? '<span class="zora-apps-inline-icons" role="img" title="' + esc(appTip) + '" aria-label="' + esc(appAria) + '">' +
					ent.topApps.map(function(ap) {
						var rawApp = ap.app || ap.name || '';
						var badgeHtml = zicons.appBadgeHTML(rawApp, ap.class || '', 16, 'is-micro').replace(/\s+title="[^"]*"/, '');
						return '<span class="zora-apps-inline-ico" aria-hidden="true">' + badgeHtml + '</span>';
					}).join('') +
					(ent.appTotal > 3 ? '<span class="zora-apps-more-pill mono tabular" aria-hidden="true">+' + (ent.appTotal - 3) + '</span>' : '') +
				'</span>' : '';
				/* space #10A: keep the top row light; inline icons sit right-aligned on the bottom meta line */
				var appBottomHtml = (dDirHtml || appIconsHtml) ? ('<div class="zora-app-bottom">' +
					(dDirHtml ? ('<div class="zora-app-dir mono tabular"' + (dDirTip ? (' title="' + esc(dDirTip) + '"') : '') + '>' + dDirHtml + '</div>') : '') +
					appIconsHtml + '</div>') : '';
				return hRow('zora-apps-dev-card', [
					hRow('zora-app-row', [
						zicons.deviceBadgeHTML(ent.devInfo, 30),
						hRow('zora-app-mid', [
							'<div class="zora-app-top"><span class="zora-app-name">' + esc(dispName) + '</span>' + ingressTagHtml(ent.devInfo) + (subIp ? '<span class="zora-apps-sub mono">' + esc(subIp) + '</span>' : '') + '<span class="zora-app-bytes mono tabular">' + fmtBytes(d.bytes || 0) + '</span></div>',
							buildAppBarHtml(pct, dUp, dDn, 'var(--accent)', d),
							appBottomHtml
						])
					])
				], { role: 'button', tabindex: '0', 'data-dev-ip': d.ip || '', 'data-dev-mac': d.mac || '', 'data-dev-name': dispName, 'data-dev-vendor': d.vendor || '', 'data-dev-ingress': ent.devInfo.ingress || '', 'data-dev-ingress-tag': ent.devInfo.ingress_tag || '' });
			}));
			box._lastAppsDevSig = devSig; box.scrollTop = prevDevScroll;
			return;
		}

		box._lastAppsDevSig = '';
		var apps = asArr(this.appStats && this.appStats.apps);
		if (!apps.length) {
			cancelTweensWithPrefix(this._tweens, 'app-b:');
			var appEmptySig = 'app:empty:' + lang;
			if (box._lastAppsEmptySig === appEmptySig && box.firstElementChild) return;
			box._lastAppsEmptySig = appEmptySig;
			box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无已识别的应用流量（仅统计可信特征匹配）', 'No recognized app traffic yet') + '</div>';
			return;
		}
		box._lastAppsEmptySig = '';
		var dscpByApp = {}, proxySet = {};
		asArr(this.qosRules).forEach(function(r) { if (r.app) dscpByApp[r.app] = r.action === 'block' ? 'BLOCK' : String(r.dscp || 'cs0').toUpperCase(); });
		asArr(this.appStats && this.appStats.proxy).forEach(function(p) { if (p && p.name && (p.bytes || 0) > 0) proxySet[p.name] = true; });
		var perApp = (this.appStats && this.appStats.per_app && typeof this.appStats.per_app === 'object') ? this.appStats.per_app : {};
		var top = apps.slice(0, 20), maxBytes = Math.max(1, top[0].bytes || 1);

		var listEl = box.querySelector('.zora-app-list[data-apps-mode="app"]');
		if (!listEl) { box.innerHTML = ''; listEl = document.createElement('div'); listEl.className = 'zora-app-list'; listEl.setAttribute('data-apps-mode', 'app'); box.appendChild(listEl); }

		var keepMap = {}, topKeys = new Array(top.length), usedKeys = {};
		for (var ki = 0; ki < top.length; ki++) {
			var baseAppKey = String(top[ki].name || ('app-' + ki)), appKey = usedKeys[baseAppKey] ? (baseAppKey + '#' + ki) : baseAppKey;
			usedKeys[baseAppKey] = true; topKeys[ki] = appKey; keepMap[appKey] = true;
		}
		var nodeByKey = {}, staleNodes = [], children = listEl.children;
		for (var ci = 0; ci < children.length; ci++) {
			var ch = children[ci], ek = ch.getAttribute ? ch.getAttribute('data-app-key') : '';
			if (ek && keepMap[ek] && !nodeByKey[ek] && ch._refs) nodeByKey[ek] = ch; else staleNodes.push(ch);
		}
		for (var si = 0; si < staleNodes.length; si++) {
			var stale = staleNodes[si], sk = stale.getAttribute ? stale.getAttribute('data-app-key') : '';
			if (sk && !keepMap[sk]) cancelTween(this._tweens, 'app-b:' + sk);
			if (stale.parentNode === listEl) listEl.removeChild(stale);
		}

		var isHoveringApps = !!(listEl.matches && listEl.matches(':hover'));
		for (var idx = 0; idx < top.length; idx++) {
			var a = top[idx], key = topKeys[idx], dispName = formatAppName(a.name) || a.name;
			var barColor = proxySet[a.name] ? 'var(--proxy-down)' : 'var(--accent)', pct = Math.max(4, Math.round((a.bytes || 0) * 100 / maxBytes));
			var aQ = readAppQuad(a);
			var aUp = Number(a.up_bytes || 0) || (aQ ? (aQ.du + aQ.pu) : 0);
			var aDn = Number(a.dn_bytes || 0) || (aQ ? (aQ.dd + aQ.pd) : 0);
			var barPcts = calcAppBarPcts(pct, aUp, aDn, a);
			var dscpTag = dscpByApp[a.name] || '', appDevs = asArr(perApp[a.name]), el = nodeByKey[key];
			if (!el) {
				el = document.createElement('div');
				el.className = 'zora-app-item'; el.setAttribute('data-app-key', key);
				el.innerHTML =
					'<div class="zora-app-row is-clickable" role="button" tabindex="0"><span class="zora-ico-badge" aria-hidden="true"></span>' +
					'<div class="zora-app-mid"><div class="zora-app-top"><span class="zora-app-name"></span><span class="badge-pill mono" data-app="dscp" style="display:none"></span><span class="zora-apps-sub tabular" data-app="sub" style="display:none"></span><span class="zora-app-bytes mono tabular"></span><span class="zora-app-chev">' + SVG_CHEVRON_RIGHT + '</span></div>' +
					'<div class="zora-app-track"><div class="zora-app-fill" data-app="fill-dd" style="width:0%"></div><div class="zora-app-fill is-pd" data-app="fill-pd" style="width:0%;display:none"></div><div class="zora-app-fill is-du" data-app="fill-du" style="width:0%;display:none"></div><div class="zora-app-fill is-pu" data-app="fill-pu" style="width:0%;display:none"></div></div>' +
					'<div class="zora-app-dir mono tabular" data-app="dir" style="display:none"></div></div></div>';
				var rowEl = el.firstElementChild;
				el._refs = { rowEl: rowEl, badgeEl: rowEl.firstElementChild, badgeSig: '', dirSig: '', nameEl: el.querySelector('.zora-app-name'), dscpEl: el.querySelector('[data-app="dscp"]'), subEl: el.querySelector('[data-app="sub"]'), bytesEl: el.querySelector('.zora-app-bytes'), trackEl: el.querySelector('.zora-app-track'), fillDdEl: el.querySelector('[data-app="fill-dd"]'), fillPdEl: el.querySelector('[data-app="fill-pd"]'), fillDuEl: el.querySelector('[data-app="fill-du"]'), fillPuEl: el.querySelector('[data-app="fill-pu"]'), dirEl: el.querySelector('[data-app="dir"]') };
			}
			var ar = el._refs;
			setAttrIf(ar.rowEl, 'data-open-app', a.name || ''); setAttrIf(ar.rowEl, 'data-open-app-class', a.class || '');
			var badgeSig = (a.name || '') + '|' + (a.class || '');
			if (ar.badgeSig !== badgeSig) {
				ar.badgeSig = badgeSig;
				var tmp = document.createElement('div'); tmp.innerHTML = zicons.appBadgeHTML(a.name, a.class || '', 30);
				if (tmp.firstElementChild && ar.badgeEl && ar.badgeEl.parentNode === ar.rowEl) { ar.rowEl.replaceChild(tmp.firstElementChild, ar.badgeEl); ar.badgeEl = ar.rowEl.firstElementChild; }
			}
			setTextIf(ar.nameEl, dispName);
			if (dscpTag) { setStyleIf(ar.dscpEl, 'display', ''); setClassIf(ar.dscpEl, 'badge-pill ' + dscpPillCls(dscpTag) + ' mono'); setTextIf(ar.dscpEl, dscpTag); }
			else setStyleIf(ar.dscpEl, 'display', 'none');
			if (appDevs.length) { setStyleIf(ar.subEl, 'display', ''); setTextIf(ar.subEl, T('apps.dev_count', { n: appDevs.length })); }
			else setStyleIf(ar.subEl, 'display', 'none');
			tweenNum(this._tweens, 'app-b:' + key, ar.bytesEl, Number(a.bytes) || 0, fmtBytes, 240);
			if (barPcts.mode === 'quad') {
				var aDirTip4 = fmtDirTip(aUp, aDn, a), aDirHtml4 = fmtDirCompact(aUp, aDn);
				setClassIf(ar.trackEl, 'zora-app-track is-quad' + (barPcts.split ? ' is-split' : ''));
				setTitleIf(ar.trackEl, aDirTip4);
				var qSegs = [
					[ar.fillDdEl, 'is-dd', barPcts.ddPct],
					[ar.fillPdEl, 'is-pd', barPcts.pdPct],
					[ar.fillDuEl, 'is-du', barPcts.duPct],
					[ar.fillPuEl, 'is-pu', barPcts.puPct]
				];
				var firstVis = -1, lastVis = -1, qi;
				for (qi = 0; qi < 4; qi++) {
					if (qSegs[qi][2] > 0) { if (firstVis < 0) firstVis = qi; lastVis = qi; }
				}
				for (qi = 0; qi < 4; qi++) {
					var sEl = qSegs[qi][0], sCls = qSegs[qi][1], sW = qSegs[qi][2];
					if (sW > 0) {
						setClassIf(sEl, 'zora-app-fill ' + sCls + (barPcts.split && qi === firstVis ? ' is-first' : '') + (barPcts.split && qi === lastVis ? ' is-last' : ''));
						setStyleIf(sEl, 'display', '');
						setStyleIf(sEl, 'background', '');
						setStyleIf(sEl, 'width', sW + '%');
					} else {
						setClassIf(sEl, 'zora-app-fill ' + sCls);
						setStyleIf(sEl, 'display', 'none');
						setStyleIf(sEl, 'width', '0%');
					}
				}
				setStyleIf(ar.dirEl, 'display', '');
				setTitleIf(ar.dirEl, aDirTip4);
				if (ar.dirSig !== aDirHtml4) { ar.dirSig = aDirHtml4; ar.dirEl.innerHTML = aDirHtml4; }
			} else if (barPcts.dual) {
				var aDirTip = fmtDirTip(aUp, aDn), aDirHtml = fmtDirCompact(aUp, aDn);
				setClassIf(ar.trackEl, 'zora-app-track is-dual' + (barPcts.split ? ' is-split' : ''));
				setTitleIf(ar.trackEl, aDirTip);
				if (barPcts.dnPct > 0) {
					setClassIf(ar.fillDdEl, 'zora-app-fill is-dn' + (barPcts.split ? ' is-first' : ''));
					setStyleIf(ar.fillDdEl, 'display', '');
					setStyleIf(ar.fillDdEl, 'background', '');
					setStyleIf(ar.fillDdEl, 'width', barPcts.dnPct + '%');
				} else {
					setClassIf(ar.fillDdEl, 'zora-app-fill is-dn');
					setStyleIf(ar.fillDdEl, 'display', 'none');
					setStyleIf(ar.fillDdEl, 'width', '0%');
				}
				if (barPcts.upPct > 0) {
					setClassIf(ar.fillPdEl, 'zora-app-fill is-up' + (barPcts.split ? ' is-last' : ''));
					setStyleIf(ar.fillPdEl, 'display', '');
					setStyleIf(ar.fillPdEl, 'background', '');
					setStyleIf(ar.fillPdEl, 'width', barPcts.upPct + '%');
				} else {
					setClassIf(ar.fillPdEl, 'zora-app-fill is-up');
					setStyleIf(ar.fillPdEl, 'display', 'none');
					setStyleIf(ar.fillPdEl, 'width', '0%');
				}
				setStyleIf(ar.fillDuEl, 'display', 'none'); setStyleIf(ar.fillDuEl, 'width', '0%');
				setStyleIf(ar.fillPuEl, 'display', 'none'); setStyleIf(ar.fillPuEl, 'width', '0%');
				setStyleIf(ar.dirEl, 'display', '');
				setTitleIf(ar.dirEl, aDirTip);
				if (ar.dirSig !== aDirHtml) { ar.dirSig = aDirHtml; ar.dirEl.innerHTML = aDirHtml; }
			} else {
				setClassIf(ar.trackEl, 'zora-app-track');
				setTitleIf(ar.trackEl, '');
				setClassIf(ar.fillDdEl, 'zora-app-fill');
				setStyleIf(ar.fillDdEl, 'display', '');
				setStyleIf(ar.fillDdEl, 'background', barColor);
				setStyleIf(ar.fillDdEl, 'width', pct + '%');
				setStyleIf(ar.fillPdEl, 'display', 'none'); setStyleIf(ar.fillPdEl, 'width', '0%');
				setStyleIf(ar.fillDuEl, 'display', 'none'); setStyleIf(ar.fillDuEl, 'width', '0%');
				setStyleIf(ar.fillPuEl, 'display', 'none'); setStyleIf(ar.fillPuEl, 'width', '0%');
				setStyleIf(ar.dirEl, 'display', 'none');
			}
			if (el.parentNode !== listEl) {
				if (isHoveringApps) listEl.appendChild(el); else listEl.insertBefore(el, listEl.children[idx] || null);
			} else if (!isHoveringApps && listEl.children[idx] !== el) listEl.insertBefore(el, listEl.children[idx] || null);
		}
	},

	updateEventsCard: function() {
		var stack = this.byId('zora-events-stack');
		if (!stack) return;
		var d = this.dash || {}, sc = this.selfcheck || {}, ir = this.ingressRadar || {};
		var mismatch = (d.health_ok === false) || (sc.ok === false), blockedIps = Number(d.ips_blocked || 0), logs = asArr(this.logEntries).slice(0, 25);
		var pending = asArr(ir.pending), countries = asArr(ir.countries), recentBlocks = asArr(ir.recent_blocks), shownBlocks = recentBlocks.slice(0, 50);
		var activeBlockCnt = ir.active_blocks != null ? Number(ir.active_blocks) : recentBlocks.length;
		var feedRuleCnt = ir.feed_rules != null ? Number(ir.feed_rules) : Math.max(0, blockedIps - activeBlockCnt);
		var fail24h = ir.fail_24h != null ? Number(ir.fail_24h) : Number(d.logins_fail_24h || 0), auto24h = ir.auto_24h != null ? Number(ir.auto_24h) : Number(d.ips_auto || 0);
		var arp24h = Number(d.arp_24h || 0), realipOk = (ir.realip_ok !== false), okCnt = 0, failCnt = 0;
		logs.forEach(function(e) { if (e.result === 'success') okCnt++; else if (e.result === 'failure') failCnt++; });

		var defaultTab = pending.length > 0 ? 'pending' : 'audit', activeTab = this._eventsTabPicked ? (this.eventsTab || defaultTab) : defaultTab;
		this.eventsTab = activeTab;
		var tabsEl = this.byId('zora-ev-tabs');
		if (tabsEl) {
			tabsEl.querySelectorAll('[data-ev-tab]').forEach(function(b) {
				var k = b.getAttribute('data-ev-tab');
				b.classList.toggle('is-active', k === activeTab);
				if (k === 'pending') setTextIf(b, pending.length > 0 ? (Ltxt('待审', 'Pending') + ' (' + pending.length + ')') : Ltxt('待审', 'Pending'));
			});
		}
		var nftDetail = '', failing = asArr(d.health_failing);
		failing.forEach(function(c) { if (c.id === 'nftset') nftDetail = c.detail || ''; });
		if (!nftDetail && failing.length) nftDetail = failing[0].detail || failing[0].id || '';
		if (!nftDetail) asArr(sc.checks).forEach(function(c) { if (c.id === 'nftset' && !c.ok) nftDetail = c.detail; });

		var lang = zi18n.getLang(), tabDataSig = '';
		if (activeTab === 'pending') tabDataSig = pending.slice(0, 50).map(function(p) { return [p.mac || '', p.ip || '', p.host || '', p.vendor || ''].join('\x1f'); }).join('\x1e');
		else if (activeTab === 'attacks') tabDataSig = countries.map(function(c) { return (c.cc || '') + ':' + Number(c.count || 0); }).join(',') + '|' + shownBlocks.map(function(b) { return [b.ip || '', b.user || '', b.note || '', b.cc || '', b.geo || '', b.source || '', b.ts || '', b.expires || ''].join('\x1f'); }).join('\x1e');
		else tabDataSig = logs.map(function(e) { return [e.result || '', e.kind || '', e.ip || '', e.geo || '', e.cc || '', e.user || '', e.note || e.detail || e.msg || '', e.ts || ''].join('\x1f'); }).join('\x1e');
		var evSig = [lang, activeTab, mismatch ? 1 : 0, nftDetail, blockedIps, activeBlockCnt, feedRuleCnt, fail24h, auto24h, arp24h, realipOk ? 1 : 0, okCnt, failCnt, d.devices_online || 0, d.devices_total || 0, pending.length, tabDataSig].join('\x1d');
		if (stack._lastEventsSig === evSig && stack.firstElementChild) return;

		var ipsFmt = blockedIps.toLocaleString ? blockedIps.toLocaleString('en-US') : String(blockedIps);
		var activeFmt = activeBlockCnt.toLocaleString ? activeBlockCnt.toLocaleString('en-US') : String(activeBlockCnt);
		var feedFmt = feedRuleCnt.toLocaleString ? feedRuleCnt.toLocaleString('en-US') : String(feedRuleCnt);
		var moreLogsHtml = hBtn('zora-ev-more-link', esc(Ltxt('查看完整历史日志 →', 'View full history →')), { 'data-ev-open-logs': '1' });
		var attacksFooterHtml = hRow('zora-sec-footer-links', [
			hBtn('zora-ev-more-link', esc(Ltxt('查看完整历史日志 →', 'View full logs →')), { 'data-ev-open-logs': '1' }),
			hBtn('zora-ev-more-link is-accent', esc(Ltxt('查看完整 IP →', 'View all blocked IPs →')), { 'data-ev-open-ips': '1' })
		]);
		/* space #2: collapse healthy banner to one thin line; keep full meta on drift/anomaly */
		var healExpanded = mismatch || !realipOk || fail24h > 0;
		var healTip = (mismatch ? (nftDetail || Ltxt('点击刷新防火墙规则', 'Click to sync firewall rules')) : Ltxt('点击刷新防火墙规则', 'Click to sync firewall rules')) +
			' · ' + fail24h + Ltxt(' 失败', ' Fails') + ' · ' + auto24h + Ltxt(' 自动封禁', ' Auto Ban') + ' · ' + arp24h + ' ARP · ' + (realipOk ? Ltxt('Real-IP 正常', 'Real-IP OK') : Ltxt('Real-IP 异常', 'Real-IP Warn')) +
			' · ' + Ltxt('活跃封禁 ', 'Active blocks ') + activeFmt + ' · ' + Ltxt('规则库 ', 'Feed rules ') + feedFmt + ' · ' + Ltxt('近期成功 ', 'Recent ok ') + okCnt + Ltxt(' / 失败 ', ' / failed ') + failCnt;
		var healMetaHtml = '<div class="zora-heal-meta tabular">' + fail24h + Ltxt(' 失败', ' Fails') + ' · ' + auto24h + Ltxt(' 自动封禁', ' Auto Ban') + ' · ' + arp24h + ' ARP · ' + (realipOk ? Ltxt('Real-IP 正常', 'Real-IP OK') : ('<span style="color:var(--danger);font-weight:600;">' + Ltxt('Real-IP 异常', 'Real-IP Warn') + '</span>')) + '</div>';
		var healHtml =
			'<div id="zora-sunburst-heal" class="zora-heal-banner ' + (mismatch ? 'is-warn' : 'is-ok') + (healExpanded ? ' is-expanded' : ' is-compact') + '" role="button" tabindex="0" title="' + esc(healTip) + '">' +
				'<div class="zora-heal-row"><span class="zora-heal-title"><span class="zora-status-dot"></span><span class="tabular">' + (mismatch ? (Ltxt('规则偏差 · ', 'Rule Drift · ') + ipsFmt + ' IPs') : (Ltxt('防护拦截 · ', 'Blocklist · ') + ipsFmt + ' IPs')) + '</span></span>' +
				'<span class="zora-heal-status">' + (mismatch ? Ltxt('需同步', 'Needs Sync') : Ltxt('已同步', 'Synced')) + '</span></div>' +
				(healExpanded ? healMetaHtml : '') + '</div>';

		var tabHtml = '';
		if (activeTab === 'pending') {
			tabHtml = pending.length > 0 ? hRow('zora-ir-inbox zora-ing-pending', [
				'<div class="zora-field-label" style="color:var(--warn);">' + Ltxt('陌生新设备准入收件箱', 'Unknown Device Inbox') + ' (' + pending.length + ')</div>',
				hRow('zora-ir-pend-list zora-ing-scroll', pending.slice(0, 50).map(function(p, idx) {
					var title = zrpc.stripEmoji(p.host) || zrpc.stripEmoji(p.vendor) || Ltxt('未知厂商终端', 'Unknown Device');
					return hRow('zora-ir-pend-row zora-ing-row', [
						'<div class="zora-ir-pend-info"><span class="zora-ir-pend-name">' + esc(title) + '</span><span class="mono zora-muted-note">' + esc((p.ip || Ltxt('无 IP', 'No IP')) + ' · ' + (p.mac || '')) + '</span></div>',
						'<div class="zora-ir-pend-acts">' + actIcoBtn(ACT_ICO_SHIELD_CHECK, 'is-ok-txt', Ltxt('信任终端', 'Trust device'), { 'data-ev-trust': idx }) + actIcoBtn(ACT_ICO_BAN, 'is-danger-txt', Ltxt('封禁终端', 'Block device'), { 'data-ev-ban': idx }) + '</div>'
					]);
				}))
			]) : ('<div class="zora-ir-clean"><span class="zora-ir-clean-ico">' + SVG_SHIELD_OK + '</span><span>' + Ltxt('当前无陌生待审终端 · ', 'No pending unknown devices · ') + (realipOk ? Ltxt('反代 Real-IP 透传正常', 'Proxy Real-IP OK') : Ltxt('反代 Real-IP 透传待修复', 'Proxy Real-IP needs check')) + '</span></div>');
		} else if (activeTab === 'attacks') {
			var maxCc = Math.max(1, countries.reduce(function(m, c) { return Math.max(m, Number(c.count || 0)); }, 0));
			var ccHtml = countries.length ? hRow('zora-ir-cc-list', countries.map(function(c) {
				var pct = Math.max(6, Math.round((Number(c.count || 0) * 100) / maxCc));
				var ccLblHtml = c.cc ? fmtCountryHtml(c.cc) : '--';
				return '<div class="zora-ir-cc-row">' + hEl('span', { 'class': 'badge-pill zora-ir-cc-code is-danger' }, ccLblHtml) + '<div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--danger)"></div></div><span class="mono tabular zora-muted-note">' + Number(c.count || 0) + '</span></div>';
			})) : '<div class="zora-muted-note">' + Ltxt('近 24h 暂无公网失败登录来源地区记录', 'No failed WAN login sources in last 24h') + '</div>';
			var nowSec = Math.floor(Date.now() / 1000);
			var blocksHtml = shownBlocks.length ? hRow('zora-audit-list', shownBlocks.map(function(b) {
				var ipStr = b.ip || '', srcRaw = b.source || 'manual', isAuto = srcRaw === 'auto', sourceLabel = isAuto ? Ltxt('自动', 'Auto') : (srcRaw === 'manual' ? Ltxt('手动', 'Manual') : srcRaw);
				var expTs = Number(b.expires || 0), expHint = '';
				if (expTs > nowSec) {
					var left = Math.max(0, Math.floor(expTs - nowSec)), leftTxt = left < 60 ? '<1m' : (left < 3600 ? (Math.ceil(left / 60) + 'm') : (left < 86400 ? (Math.round(left / 3600) + 'h') : (Math.round(left / 86400) + 'd')));
					expHint = Ltxt('剩余 ' + leftTxt + ' (至 ' + fmtTime(expTs) + ')', leftTxt + ' left (until ' + fmtTime(expTs) + ')');
				}
				var bGeo = b.geo ? fmtGeoFlag(b.geo, b.cc || '') : '';
				var bGeoHtml = b.geo ? fmtGeoHtml(b.geo, b.cc || '') : '';
				var bCcHtml = b.cc ? fmtCountryHtml(b.cc) : (bGeoHtml || '--');
				var blockTip = [ipStr, bGeo || (b.cc ? fmtCountryFlag(b.cc) : ''), b.user || '', b.note || '', sourceLabel, expHint].filter(Boolean).join(' · ');
				return hRow('zora-audit-row', [
					hEl('span', { 'class': 'badge-pill zora-ir-cc-badge' }, bCcHtml),
					'<span class="mono zora-audit-ip" title="' + esc(blockTip) + '">' + esc(ipStr || '-') + '</span>',
					(bGeoHtml && b.cc) ? ('<span class="zora-muted-note zora-audit-geo" title="' + esc(bGeo) + '">' + bGeoHtml + '</span>') : '',
					'<span class="zora-audit-time mono">' + fmtTime(b.ts) + '</span>',
					hBadge(sourceLabel, 'is-danger'),
					ipStr ? actIcoBtn(ACT_ICO_UNLOCK, 'is-ok-txt', Ltxt('解禁 IP ', 'Unblock IP ') + ipStr, { 'data-ev-unblock-ip': ipStr }) : ''
				], { title: blockTip });
			})) : '<div class="zora-muted-note">' + Ltxt('暂无近期封禁公网 IP', 'No recent WAN IP blocks') + '</div>';
			/* space #2: active/feed counts moved into the heal banner tooltip */
			tabHtml = '<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('24h 公网扫描攻击来源', '24h Attack Sources') + '</div>' + ccHtml + '</div>' +
				'<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('最近自动/手动封禁 IP', 'Recent Blocked IPs') + '</div>' + blocksHtml + '</div>' + attacksFooterHtml;
		} else {
			/* space #2: audit ok/fail counts moved into the heal banner tooltip */
			tabHtml = hRow('zora-audit-list', logs.length ? logs.map(function(e) {
					var eGeo = (e.geo || e.cc) ? fmtGeoFlag(e.geo || '', e.cc || '') : '';
					var eGeoHtml = (e.geo || e.cc) ? fmtGeoHtml(e.geo || '', e.cc || '') : '';
					var auditTip = [e.ip || '', eGeo, e.user || '', e.result || '', e.note || e.detail || e.msg || ''].filter(Boolean).join(' · ') || (e.kind || 'log');
					return hRow('zora-audit-row', [
						hBadge(e.kind || 'log', securityPillCls(e.kind, e.result)),
						'<span class="mono zora-audit-ip" title="' + esc(auditTip) + '">' + esc(e.ip || e.user || '-') + '</span>',
						eGeoHtml ? ('<span class="zora-muted-note zora-audit-geo" title="' + esc(eGeo) + '">' + eGeoHtml + '</span>') : '',
						'<span class="zora-audit-time mono">' + fmtTime(e.ts) + '</span>'
					], { title: auditTip });
				}) : '<div class="white-event-card"><div class="event-title">' + Ltxt('24h 安全防线平稳', '24h Security Nominal') + '</div><div class="event-sub" style="color:var(--ink-muted);opacity:1;">' + Ltxt('在线设备 ', 'Online ') + (d.devices_online || 0) + ' / ' + (d.devices_total || 0) + ' · ' + Ltxt('待审新设备 ', 'Pending ') + pending.length + '</div></div>') + moreLogsHtml;
		}

		var prevStackScroll = stack.scrollTop, prevPendList = stack.querySelector('.zora-ing-scroll'), prevPendScroll = prevPendList ? prevPendList.scrollTop : 0;
		stack._pending = pending; stack.innerHTML = healHtml + tabHtml; stack._lastEventsSig = evSig; stack.scrollTop = prevStackScroll;
		if (prevPendScroll > 0) { var nextPendList = stack.querySelector('.zora-ing-scroll'); if (nextPendList) nextPendList.scrollTop = prevPendScroll; }
	},

	updateQosCard: function() {
		var box = this.byId('zora-qos-widget-body');
		if (!box) return;
		var self = this;
		var tv = this.tagData || {}, fl = this.flowsData || {}, classes = asArr(tv.classes), rules = asArr(tv.rules), hasMarked = Array.isArray(tv.marked_flows);
		var markedFlows = hasMarked ? tv.marked_flows : asArr(fl.flows).filter(function(f) { return (f.dscp || 0) > 0; });
		var markedTotal = hasMarked ? (Number(tv.marked_total) || markedFlows.length) : markedFlows.length, topFlows = markedFlows.slice(0, 30);

		var dscpTiers = [];
		if (Array.isArray(tv.dscp)) {
			tv.dscp.forEach(function(item) {
				if (!item) return;
				var nm = String(item.name || '').toLowerCase(), cnt = Number(item.count || 0);
				if (nm && nm !== 'cs0' && Number(item.dscp) !== 0 && cnt > 0) dscpTiers.push({ name: nm.toUpperCase(), count: cnt });
			});
		} else if (tv.dscp && typeof tv.dscp === 'object') {
			Object.keys(tv.dscp).forEach(function(k) { var nm = String(k || '').toLowerCase(), cnt = Number(tv.dscp[k] || 0); if (nm && nm !== 'cs0' && cnt > 0) dscpTiers.push({ name: nm.toUpperCase(), count: cnt }); });
		}
		dscpTiers.sort(function(a, b) { return b.count - a.count; });
		var dscpStripText = dscpTiers.map(function(t) { return t.name + ' ' + t.count; }).join(' · ');
		var blkRules = asArr(this.qosRules).filter(function(r) { return r && r.action === 'block'; });
		var ifaceName = tv.iface || this.getWanDev();
		var clsById = {};
		classes.forEach(function(c) { if (c && c.cls) clsById[String(c.cls)] = c; });
		var tiers = [
			{ id: '1:11', dscp: 'EF/CS5', label: Ltxt('实时', 'Realtime'), color: 'var(--ok)' },
			{ id: '1:12', dscp: 'CS4/AF41', label: Ltxt('视频', 'Video'), color: 'var(--accent)' },
			{ id: '1:13', dscp: 'CS0', label: Ltxt('默认', 'Default'), color: 'var(--ink-muted)' },
			{ id: '1:14', dscp: 'AF11/CS2', label: Ltxt('低优', 'Low'), color: 'var(--warn)' },
			{ id: '1:15', dscp: 'CS1', label: Ltxt('后台', 'Bulk'), color: 'rgba(148, 163, 184, 0.56)' }
		].map(function(td) { var raw = clsById[td.id] || {}; return Object.assign({}, td, { name: raw.name || td.dscp, bytes: Number(raw.bytes || 0), packets: Number(raw.packets || 0) }); });
		var totalBytes = tiers.reduce(function(a, t) { return a + t.bytes; }, 0), totalPkts = tiers.reduce(function(a, t) { return a + t.packets; }, 0);
		var usePkts = (totalBytes <= 0 && totalPkts > 0), totalMetric = usePkts ? totalPkts : totalBytes;

		var caps = this.capabilities || this.caps || {}, depApi = getDepApi(this);
		var qosDepObj = (caps.deps && caps.deps.qosmate) ? caps.deps.qosmate : null;
		var qosCapSig = (caps.qosmate ? '1' : '0') + ':' + (qosDepObj ? String(qosDepObj.status || ((qosDepObj.installed ? 'i' : '') + (qosDepObj.running ? 'r' : ''))) : '');
		var qosSig = [
			zi18n.getLang(), qosCapSig, ifaceName, markedFlows.length, markedTotal, dscpStripText,
			classes.map(function(c) { return [c.cls || '', c.name || '', Number(c.bytes || 0), Number(c.packets || 0)].join('\x1f'); }).join('\x1e'),
			topFlows.map(function(f) { return [f.dscp_name || f.dscp || '', f.dst || '', f.dport != null ? f.dport : '', f.domain || '', f.geo || '', f.cc || '', f.src || '', f.proto || f.network || '', Number(f.bytes || 0)].join('\x1f'); }).join('\x1e'),
			rules.length + ':' + rules.slice(0, 8).map(function(r) { return [r.cls || '', r.tag || '', Number(r.packets || 0), Number(r.bytes || 0)].join('\x1f'); }).join('\x1e'),
			blkRules.length + ':' + blkRules.slice(0, 8).map(function(r) { var sObj = parseSchedule(r.schedule, r.schedule_str); return [r.app || '', r.ip || '', r.active_now !== false ? 1 : 0, sObj ? (fmtScheduleDays(sObj.days) + '@' + fmtScheduleRange(sObj)) : ''].join('\x1f'); }).join('\x1e')
		].join('\x1d');
		if (box._lastQosSig === qosSig && box.firstElementChild) return;

		var noQosBodyHtml = (!caps.qosmate && depApi && typeof depApi.renderDepGuideHtml === 'function')
			? (depApi.renderDepGuideHtml('qosmate', caps, { compact: true }) || ('<div class="zora-muted-note">' + Ltxt('未检测到带宽队列', 'No traffic queues detected') + '</div>'))
			: ('<div class="zora-muted-note">' + Ltxt('未检测到带宽队列', 'No traffic queues detected') + '</div>');
		var barSectionHtml = classes.length ? hRow('zora-qos-bar-wrap', [
			'<div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('带宽分级', 'Traffic Tiers') + '</span><span class="zora-qos-sec-meta">' + esc(ifaceName + (totalBytes > 0 ? (' · ' + fmtBytesCompact(totalBytes)) : '')) + '</span></div>',
			'<div class="zora-qos-stack-bar" role="img" aria-label="' + esc(Ltxt('HFSC 五级队列流量占比', 'HFSC 5-tier traffic share')) + '">' + (totalMetric > 0 ? tiers.filter(function(t) { return (usePkts ? t.packets : t.bytes) > 0; }).map(function(t) {
				var val = usePkts ? t.packets : t.bytes, share = (val * 100) / totalMetric, shareDisp = share < 1 ? '<1%' : (Math.round(share) + '%');
				return '<div class="zora-qos-stack-seg" style="flex:' + share.toFixed(3) + ' 0 auto;background:' + t.color + ';" title="' + esc(t.label + ' (' + t.dscp + ' · ' + t.id + ') · ' + fmtBytes(t.bytes) + (t.packets > 0 ? (' · ' + t.packets + ' pkts') : '') + ' (' + shareDisp + ')') + '"></div>';
			}).join('') : '') + '</div>',
			hRow('zora-qos-legend', tiers.map(function(t) {
				var val = usePkts ? t.packets : t.bytes, share = totalMetric > 0 ? ((val * 100) / totalMetric) : 0, shareDisp = val <= 0 ? '0%' : (share < 1 ? '<1%' : (Math.round(share) + '%'));
				var compactVal = t.bytes > 0 ? (fmtBytesCompact(t.bytes) + (share >= 1 ? (' ' + Math.round(share) + '%') : '')) : (t.packets > 0 ? (t.packets + 'p') : '0B');
				var tip = t.label + ' (' + t.dscp + ' · ' + t.id + ') · ' + fmtBytes(t.bytes) + (t.packets > 0 ? (' · ' + t.packets + ' pkts') : '') + ' (' + shareDisp + ')';
				return '<span class="zora-qos-leg-item' + (val <= 0 ? ' is-empty' : '') + '" title="' + esc(tip) + '"><span class="zora-qos-tier-dot" style="background:' + t.color + '"></span><span class="zora-qos-leg-lbl">' + esc(t.label) + '</span><span class="zora-qos-leg-val">' + esc(compactVal) + '</span></span>';
			}))
		]) : ('<div class="zora-qos-bar-wrap"><div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('带宽分级', 'Traffic Tiers') + '</span><span class="zora-qos-sec-meta">' + esc(ifaceName) + '</span></div>' + noQosBodyHtml + '</div>');

		var prevFlowsEl = box.querySelector('.zora-qos-flows-wrap'), prevFlowsScroll = prevFlowsEl ? prevFlowsEl.scrollTop : 0;
		var flowsHtml = hRow('zora-qos-flows-wrap', [
			'<div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('标记流量', 'Marked Flows') + '</span><span class="zora-qos-sec-meta">' + topFlows.length + ' / ' + markedTotal + '</span></div>',
			/* space #12: DSCP counts are already shown in the traffic-tier legend above */
			topFlows.length ? hRow('zora-qos-flow-list', topFlows.map(function(f) {
				var dscpName = String(f.dscp_name || (typeof f.dscp === 'string' ? f.dscp : '') || 'cs0').toUpperCase();
				var dstHost = String(f.dst || ''), dport = (f.dport !== undefined && f.dport !== null && String(f.dport) !== '') ? String(f.dport) : '', dstLabel = dstHost + (dport ? ':' + dport : '');
				var fDom = (f.domain && String(f.domain).trim()) ? String(f.domain).trim() : '', target = fDom ? (dport ? (fDom + ':' + dport) : fDom) : (dstLabel || String(f.src || '-'));
				var fGeoRaw = (f.geo && String(f.geo).trim()) ? String(f.geo).trim() : '';
				var fCc = (f.cc && String(f.cc).trim()) ? String(f.cc).trim() : '';
				var fGeo = (fGeoRaw || fCc) ? fmtGeoFlag(fGeoRaw, fCc) : '';
				var fGeoHtml = (fGeoRaw || fCc) ? fmtGeoHtml(fGeoRaw, fCc) : '';
				var proto = String(f.proto || f.network || '').toUpperCase(), rowTitle = (proto ? proto + ' ' : '') + String(f.src || '') + ' → ' + dstLabel + (fDom ? (' (' + fDom + ')') : '') + (fGeo ? (' · ' + fGeo) : '');
				return hRow('zora-audit-row', [
					hBadge(dscpName, dscpPillCls(dscpName) + ' mono'),
					'<span class="mono zora-qos-flow-target">' + esc(target) + '</span>',
					fGeoHtml ? ('<span class="zora-muted-note" style="font-size:var(--fs-xs);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px;min-width:0;">' + fGeoHtml + '</span>') : '',
					'<span class="zora-qos-flow-bytes mono tabular">' + esc(fmtBytesCompact(f.bytes || 0)) + '</span>'
				], { title: rowTitle });
			})) : '<div class="zora-muted-note">' + Ltxt('当前无活跃高优标记流', 'No active DSCP-marked flows') + '</div>',
			/* space #12: direct rules & app blocks default-collapsed behind count summaries */
			rules.length ? ('<details class="zora-qos-fold" data-qos-fold="rules"' + (self._qosFoldOpen && self._qosFoldOpen.rules ? ' open' : '') + '><summary class="zora-qos-sec-head zora-qos-fold-sum"><span class="zora-qos-sec-title">' + Ltxt('直连规则', 'Direct Rules') + '</span><span class="zora-qos-sec-meta"><span>' + rules.length + '</span><span class="zora-qos-fold-chev" aria-hidden="true">▸</span></span></summary>' +
				hRow('zora-audit-list zora-qos-fold-body', rules.slice(0, 8).map(function(r) {
					return '<div class="zora-audit-row">' + hBadge(String(r.cls || '-').toUpperCase(), dscpPillCls(r.cls) + ' mono') + '<span class="mono zora-audit-ip">' + esc(r.tag || '-') + '</span><span class="zora-muted-note mono tabular">' + Number(r.packets || 0) + ' pkts · ' + fmtBytes(r.bytes || 0) + '</span></div>';
				}), { style: 'margin-top:4px;' }) + '</details>') : '',
			blkRules.length ? ('<details class="zora-qos-fold" data-qos-fold="blocks"' + (self._qosFoldOpen && self._qosFoldOpen.blocks ? ' open' : '') + '><summary class="zora-qos-sec-head zora-qos-fold-sum"><span class="zora-qos-sec-title">' + Ltxt('应用封禁', 'App Blocks') + '</span><span class="zora-qos-sec-meta"><span>' + blkRules.length + '</span><span class="zora-qos-fold-chev" aria-hidden="true">▸</span></span></summary>' +
				hRow('zora-audit-list zora-qos-fold-body', blkRules.slice(0, 8).map(function(r) {
					var sObj = parseSchedule(r.schedule, r.schedule_str), actNow = r.active_now !== false;
					var target = (formatAppName(r.app) || r.app || Ltxt('整机', 'Device')) + (r.ip ? (' · ' + r.ip) : '');
					var stPill = sObj ? hBadge(T(actNow ? 'da.sched_blocking' : 'da.sched_waiting'), (actNow ? 'is-danger' : 'is-warn') + ' tabular') : hBadge('BLOCK', 'is-danger mono');
					var schedPill = sObj ? ('<span class="zora-qos-sched-pill ' + (actNow ? 'is-active' : 'is-waiting') + ' mono tabular" title="' + esc(fmtScheduleDays(sObj.days)) + '">' + SVG_CLOCK + '<span>' + esc(fmtScheduleRange(sObj)) + '</span></span>') : ('<span class="zora-muted-note">' + esc(T('da.sched_always')) + '</span>');
					return '<div class="zora-audit-row">' + stPill + (r.app ? zicons.appBadgeHTML(r.app, '', 18, 'is-micro') : '') + '<span class="mono zora-audit-ip">' + esc(target) + '</span>' + schedPill + '</div>';
				}), { style: 'margin-top:4px;' }) + '</details>') : ''
		]);

		box.innerHTML = barSectionHtml + flowsHtml; box._lastQosSig = qosSig;
		if (depApi && typeof depApi.bindDepGuideActions === 'function') depApi.bindDepGuideActions(box);
		box.querySelectorAll('details[data-qos-fold]').forEach(function(det) {
			det.addEventListener('toggle', function() {
				self._qosFoldOpen = self._qosFoldOpen || {};
				self._qosFoldOpen[det.getAttribute('data-qos-fold')] = det.open;
				if (window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(box);
			});
		});
		if (prevFlowsScroll > 0) { var nextFlowsEl = box.querySelector('.zora-qos-flows-wrap'); if (nextFlowsEl) nextFlowsEl.scrollTop = prevFlowsScroll; }
		if (window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(box);
	},

	rebuildDevInvIndex: function() {
		var byMac = {}, byIp = {};
		asArr(this.devInv).forEach(function(x) { if (!x) return; if (x.mac) byMac[String(x.mac).toLowerCase()] = x; if (x.ip) byIp[x.ip] = x; });
		this.devInvByMac = byMac; this.devInvByIp = byIp;
	},

	devInfoFor: function(d) {
		var src = (d && typeof d === 'object') ? d : {}, macL = src.mac ? String(src.mac).toLowerCase() : '';
		var inv = (macL && this.devInvByMac && this.devInvByMac[macL]) || (src.ip && this.devInvByIp && this.devInvByIp[src.ip]) || null;
		return {
			name: src.name || (inv && inv.host) || src.host || src.rawHost || '', host: src.host || src.rawHost || (inv && inv.host) || '',
			vendor: src.vendor || (inv && inv.vendor) || '', device_type: (inv && inv.device_type) || src.device_type || '',
			icon: (inv && inv.icon != null) ? inv.icon : (src.icon || ''), mac: src.mac || (inv && inv.mac) || '', ip: src.ip || (inv && inv.ip) || '',
			ingress: src.ingress || (inv && inv.ingress) || '', ingress_tag: src.ingress_tag || (inv && inv.ingress_tag) || ''
		};
	},

	mountDeviceDrawer: function() {
		var old = dom.byId('zora-device-drawer');
		if (old) old.remove();
		var self = this, host = dom.byId('zora-overlays-root') || document.body;
		var backBtn = makeIconBtn(SVG_ARROW_LEFT, 'zora-insp-back', T('ep.back'), function(ev) { ev.stopPropagation(); self.popInspector(); }, { 'id': 'zora-insp-back', 'hidden': '' });
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-device-drawer', 'aria-label': Ltxt('设备详情与策略控制', 'Client Inspector & Policy') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'class': 'zora-insp-head-wrap' }, [
				E('div', { 'class': 'zora-insp-head' }, [
					E('div', { 'class': 'zora-insp-head-left' }, [
						backBtn,
						E('button', { 'type': 'button', 'class': 'zora-insp-icon-btn', 'id': 'zora-insp-icon-btn', 'title': T('icon.change'), 'aria-label': T('icon.change'), 'aria-expanded': 'false', 'aria-haspopup': 'true', 'click': function(ev) { ev.stopPropagation(); self.toggleIconPicker(); } }),
						E('div', { 'class': 'zora-insp-head-text' }, [
							E('div', { 'class': 'zora-insp-title-live' }, [
								E('div', { 'class': 'zora-overlay-title', 'id': 'zora-insp-name' }, '-'),
								E('span', { 'id': 'zora-insp-ingress' }),
								E('span', { 'class': 'zora-insp-rate-slot', 'id': 'zora-insp-rate' })
							]),
							E('div', { 'class': 'zora-overlay-sub mono', 'id': 'zora-insp-meta' }, '-')
						])
					]),
					E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-insp-close', 'click': function() { self.closeInspector(true); } }, T('common.close'))
				]),
				E('div', { 'id': 'zora-icon-picker', 'class': 'zora-icon-picker', 'role': 'dialog', 'aria-label': T('icon.change'), 'hidden': '' })
			]),
			E('div', { 'id': 'zora-insp-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeInspector(true); });
		this.drawerEl = drawer;
	},

	renderInspectorAppIconBtn: function(appName, appClass, devInfo) {
		var btn = dom.byId('zora-insp-icon-btn');
		if (!btn) return;
		var label = formatAppName(appName) || appName || '';
		btn.disabled = true; btn.title = label; btn.setAttribute('aria-label', label); btn.setAttribute('aria-expanded', 'false'); btn.innerHTML = '';
		btn.appendChild(zicons.appBadgeEl(appName, appClass || '', 36, 'is-insp'));
		if (devInfo) {
			var sub = document.createElement('span'); sub.className = 'zora-insp-icon-sub'; sub.setAttribute('aria-hidden', 'true');
			sub.appendChild(zicons.deviceBadgeEl(devInfo, 18, 'is-micro')); btn.appendChild(sub);
		}
	},

	renderInspectorIconBtn: function(dev) {
		var btn = dom.byId('zora-insp-icon-btn');
		if (!btn) return;
		var info = this.devInfoFor(dev), canPick = !!(info && info.mac), lbl = canPick ? T('icon.change') : (info.name || '');
		btn.disabled = !canPick; btn.title = lbl; btn.setAttribute('aria-label', lbl); btn.innerHTML = '';
		btn.appendChild(zicons.deviceBadgeEl(info, 36, 'is-insp'));
		if (canPick) { var pen = document.createElement('span'); pen.className = 'zora-insp-icon-edit'; pen.setAttribute('aria-hidden', 'true'); pen.innerHTML = SVG_EDIT_PEN; btn.appendChild(pen); }
	},

	closeIconPicker: function() {
		var picker = dom.byId('zora-icon-picker'), btn = dom.byId('zora-insp-icon-btn'), self = this;
		if (this._iconPickerCloseTimer) { clearTimeout(this._iconPickerCloseTimer); this._iconPickerCloseTimer = null; }
		if (this._iconSearchTimer) { clearTimeout(this._iconSearchTimer); this._iconSearchTimer = null; }
		if (this._iconSearchAbort) { try { this._iconSearchAbort.abort(); } catch (_) {} this._iconSearchAbort = null; }
		this._iconSearchSeq = (this._iconSearchSeq || 0) + 1;
		this._onlineIconList = [];
		if (picker) {
			picker.classList.remove('is-open');
			if (prefersReducedMotion()) picker.hidden = true;
			else if (!picker.hidden) this._iconPickerCloseTimer = setTimeout(function() { self._iconPickerCloseTimer = null; if (picker && !picker.classList.contains('is-open')) picker.hidden = true; }, 150);
		}
		if (btn) btn.setAttribute('aria-expanded', 'false');
		if (this._iconPickerOutHandler) { document.removeEventListener('click', this._iconPickerOutHandler, true); this._iconPickerOutHandler = null; }
		if (this._iconPickerEscHandler) { document.removeEventListener('keydown', this._iconPickerEscHandler, true); this._iconPickerEscHandler = null; }
	},

	toggleIconPicker: function() {
		var picker = dom.byId('zora-icon-picker'), btn = dom.byId('zora-insp-icon-btn'), self = this;
		if (!picker || !btn || btn.disabled) return;
		if (!picker.hidden && picker.classList.contains('is-open')) { this.closeIconPicker(); return; }
		if (this._iconPickerCloseTimer) { clearTimeout(this._iconPickerCloseTimer); this._iconPickerCloseTimer = null; }
		var mac = this.activeDrawerMac || '';
		if (!mac) return;
		var info = this.devInfoFor(this.findDevice(this.activeDrawerIp, mac, this._activeInspDev) || { ip: this.activeDrawerIp, mac: mac });
		var currentOverride = String(info.icon || ''), autoInfo = Object.assign({}, info, { icon: '' }), autoMeta = zicons.getDeviceIcon(zicons.resolveDeviceKey(autoInfo));
		var swatches = ['#1D1D1F', '#2563EB', '#4F46E5', '#0D9488', '#D97706', '#E11D48'];
		if (!this._iconPickColor || swatches.indexOf(this._iconPickColor) === -1) this._iconPickColor = swatches[0];
		this._onlineIconList = [];
		this._iconSearchSeq = (this._iconSearchSeq || 0) + 1;

		var makeKey = function(prefix, name) {
			var p = String(prefix || 'ext').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'icon';
			var n = String(name || 'item').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
			return ('ext-' + p + '-' + n).slice(0, 64).replace(/-+$/, '');
		};
		var fmtLabel = function(name) {
			var s = String(name || '').replace(/[-_]+/g, ' ').trim();
			return s ? s.replace(/\b[a-z]/g, function(c) { return c.toUpperCase(); }).slice(0, 32) : 'Icon';
		};
		var renderLocalTile = function(it) {
			return hBtn('zora-ipick-tile' + (currentOverride === it.key ? ' is-active' : ''), zicons.deviceBadgeHTML({ icon: it.key, name: it.label }, 28) + '<span class="zora-ipick-lbl">' + esc(it.label) + '</span>', { 'data-ico-key': it.key, title: it.label, 'aria-label': it.label });
		};
		var buildDefaultBody = function() {
			var h = hBtn('zora-ipick-auto' + (!currentOverride ? ' is-active' : ''), zicons.deviceBadgeHTML(autoInfo, 24, 'is-sm') + '<span class="zora-ipick-auto-lbl">' + esc(T('icon.auto')) + '</span><span class="zora-ipick-auto-sub">' + esc(autoMeta.label) + '</span>', { 'data-ico-key': '' });
			var cached = (typeof zicons.listCustomIcons === 'function') ? zicons.listCustomIcons() : [];
			if (cached.length > 0) {
				h += hRow('zora-ipick-sec', [
					'<div class="zora-ipick-sec-title">' + esc(Ltxt('已缓存自定义图标', 'Cached / Custom')) + '</div>',
					hRow('zora-ipick-grid', cached.map(renderLocalTile))
				]);
			}
			zicons.listDeviceIcons().forEach(function(g) {
				var gTitle = T('icon.grp.' + g.group);
				if (gTitle === ('icon.grp.' + g.group)) gTitle = isEn() ? g.label : g.labelZh;
				h += hRow('zora-ipick-sec', [
					'<div class="zora-ipick-sec-title">' + esc(gTitle) + '</div>',
					hRow('zora-ipick-grid', g.items.map(renderLocalTile))
				]);
			});
			return h;
		};

		var quickTags = [
			{ q: 'nas', lbl: 'NAS' }, { q: 'car', lbl: Ltxt('汽车', 'Car') },
			{ q: 'tv', lbl: 'TV' }, { q: 'camera', lbl: Ltxt('监控', 'Camera') },
			{ q: 'speaker', lbl: Ltxt('音箱', 'Speaker') }, { q: 'router', lbl: Ltxt('路由', 'Router') },
			{ q: 'game', lbl: Ltxt('游戏', 'Game') }, { q: 'smart', lbl: Ltxt('智能', 'Smart') }
		];
		var headHtml = '<div class="zora-ipick-head">' +
			'<input id="zora-ipick-search" class="zora-ipick-search" type="search" autocomplete="off" spellcheck="false" placeholder="' + esc(Ltxt('搜索本地或在线 20万+ 图标 (中/英)...', 'Search local or online icons...')) + '" aria-label="' + esc(Ltxt('搜索设备图标', 'Search device icons')) + '">' +
			'<div class="zora-ipick-quick">' + quickTags.map(function(tg) {
				return '<button type="button" class="zora-ipick-chip" data-quick-q="' + esc(tg.q) + '">' + esc(tg.lbl) + '</button>';
			}).join('') + '</div>' +
			'<div class="zora-ipick-colors">' +
				'<span class="zora-ipick-colors-lbl">' + esc(Ltxt('在线图标底色', 'Badge tone')) + '</span>' +
				'<div class="zora-ipick-swatches">' + swatches.map(function(hex) {
					return '<button type="button" class="zora-ipick-swatch' + (self._iconPickColor === hex ? ' is-active' : '') + '" data-ico-color="' + hex + '" style="--swatch:' + hex + '" title="' + hex + '" aria-label="' + hex + '"></button>';
				}).join('') + '</div>' +
			'</div>' +
		'</div>';
		picker.innerHTML = headHtml + '<div id="zora-ipick-body" class="zora-ipick-body">' + buildDefaultBody() + '</div>';
		picker.hidden = false; void picker.offsetWidth; picker.classList.add('is-open'); btn.setAttribute('aria-expanded', 'true');

		var searchEl = dom.byId('zora-ipick-search'), bodyEl = dom.byId('zora-ipick-body');
		var onlineSecTitle = '<div class="zora-ipick-sec-title">' + esc(Ltxt('在线图标 (Iconify)', 'Online Icons (Iconify)')) + '</div>';
		var abortSearch = function() {
			if (self._iconSearchTimer) { clearTimeout(self._iconSearchTimer); self._iconSearchTimer = null; }
			if (self._iconSearchAbort) { try { self._iconSearchAbort.abort(); } catch (_) {} self._iconSearchAbort = null; }
		};
		var setOnlineStatus = function(msg) {
			var el = dom.byId('zora-ipick-online');
			if (el) el.innerHTML = onlineSecTitle + '<div class="zora-ipick-status">' + esc(msg) + '</div>';
		};
		var renderOnlineItems = function(items, seq) {
			if (seq !== self._iconSearchSeq) return;
			self._onlineIconList = items;
			var el = dom.byId('zora-ipick-online');
			if (!el) return;
			if (!items.length) {
				setOnlineStatus(Ltxt('未找到匹配的在线图标', 'No online icons found'));
				return;
			}
			el.innerHTML = onlineSecTitle +
				hRow('zora-ipick-grid', items.map(function(it, idx) {
					var badge = zicons.deviceBadgeHTML({ body: it.body, vb: it.vb, stroke: it.stroke, bg: self._iconPickColor, label: it.label }, 28);
					return hBtn('zora-ipick-tile', badge + '<span class="zora-ipick-lbl">' + esc(it.label) + '</span>', { 'data-online-idx': String(idx), title: it.prefix + ':' + it.name, 'aria-label': it.label });
				}));
		};
		var resolveOnlineQuery = function(rawQ) {
			if (typeof zicons.translateIconQueryStrict === 'function') return zicons.translateIconQueryStrict(rawQ);
			var q = (typeof zicons.translateIconQuery === 'function') ? zicons.translateIconQuery(rawQ) : String(rawQ || '').trim();
			if (/[\u4e00-\u9fff]/.test(q) && !/[a-z0-9]/i.test(q)) return '';
			return q;
		};
		var runBrowserFallback = function(apiQ, seq) {
			if (seq !== self._iconSearchSeq) return;
			var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
			self._iconSearchAbort = ctrl;
			var fOpts = ctrl ? { signal: ctrl.signal } : {};
			fetch('https://api.iconify.design/search?query=' + encodeURIComponent(apiQ) + '&prefixes=lucide,mdi,simple-icons&limit=24', fOpts)
				.then(function(res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
				.then(function(data) {
					if (seq !== self._iconSearchSeq) return null;
					var ids = Array.isArray(data && data.icons) ? data.icons : [];
					if (!ids.length) { renderOnlineItems([], seq); return null; }
					var byPrefix = {}, order = [];
					ids.forEach(function(id) {
						var idx = String(id).indexOf(':');
						if (idx <= 0) return;
						var pref = id.slice(0, idx), name = id.slice(idx + 1);
						if (!pref || !name) return;
						if (!byPrefix[pref]) byPrefix[pref] = [];
						if (byPrefix[pref].indexOf(name) === -1) byPrefix[pref].push(name);
						order.push({ prefix: pref, name: name });
					});
					var prefixes = Object.keys(byPrefix);
					return Promise.all(prefixes.map(function(pref) {
						return fetch('https://api.iconify.design/' + encodeURIComponent(pref) + '.json?icons=' + encodeURIComponent(byPrefix[pref].join(',')), fOpts)
							.then(function(r) { return r.ok ? r.json() : null; })
							.then(function(j) { return { prefix: pref, data: j }; })
							.catch(function() { return { prefix: pref, data: null }; });
					})).then(function(batches) {
						if (seq !== self._iconSearchSeq) return;
						var cols = {};
						batches.forEach(function(b) { if (b && b.data) cols[b.prefix] = b.data; });
						var items = [];
						order.forEach(function(o) {
							var col = cols[o.prefix];
							var raw = col && col.icons && col.icons[o.name];
							if (!raw && col && col.aliases && col.aliases[o.name] && col.icons) {
								var al = col.aliases[o.name], parent = al && col.icons[al.parent];
								if (parent && parent.body) raw = { body: parent.body, width: al.width || parent.width, height: al.height || parent.height };
							}
							if (!raw || !raw.body) return;
							var san = zicons.sanitizeIconifyBody(raw.body, raw.width || col.width || 24, raw.height || col.height || 24, o.prefix);
							if (!san) return;
							items.push({ prefix: o.prefix, name: o.name, key: makeKey(o.prefix, o.name), label: fmtLabel(o.name), body: san.body, vb: san.vb, stroke: san.stroke });
						});
						renderOnlineItems(items, seq);
					});
				})
				.catch(function(err) {
					if ((err && err.name === 'AbortError') || seq !== self._iconSearchSeq) return;
					setOnlineStatus(Ltxt('离线或无法访问 Iconify，仅显示本地图标', 'Offline — showing local icons only'));
				});
		};
		var runOnlineSearch = function(rawQ, seq) {
			var onlineEl = dom.byId('zora-ipick-online');
			if (!onlineEl || seq !== self._iconSearchSeq) return;
			var apiQ = resolveOnlineQuery(rawQ);
			if (!apiQ || (/[\u4e00-\u9fff]/.test(apiQ) && !/[a-z0-9]/i.test(apiQ))) {
				setOnlineStatus(Ltxt('暂未收录该中文词，试试英文关键词（如 car / nas / tv / speaker）或点击上方快捷词', 'Try an English keyword (e.g. car, nas, tv, speaker) or tap a quick tag above'));
				return;
			}
			// Primary: router-side proxy RPC (works reliably on mobile 5G / China / Safari)
			if (typeof zrpc.callIconSearch === 'function' && (!zrpc.hasZoraCore || zrpc.hasZoraCore())) {
				zrpc.callIconSearch(apiQ, '24').then(function(res) {
					if (seq !== self._iconSearchSeq) return;
					if (res && res.success === true && Array.isArray(res.icons)) {
						var items = [];
						res.icons.forEach(function(it) {
							if (!it || !it.prefix || !it.name || !it.body) return;
							var san = zicons.sanitizeIconifyBody(it.body, it.width || 24, it.height || 24, it.prefix);
							if (!san) return;
							items.push({ prefix: it.prefix, name: it.name, key: makeKey(it.prefix, it.name), label: fmtLabel(it.name), body: san.body, vb: san.vb, stroke: san.stroke });
						});
						renderOnlineItems(items, seq);
						return;
					}
					runBrowserFallback(apiQ, seq);
				}).catch(function() {
					if (seq !== self._iconSearchSeq) return;
					runBrowserFallback(apiQ, seq);
				});
				return;
			}
			runBrowserFallback(apiQ, seq);
		};
		var syncQuickActive = function(qStr) {
			var ql = String(qStr || '').trim().toLowerCase();
			picker.querySelectorAll('.zora-ipick-chip').forEach(function(ch) {
				ch.classList.toggle('is-active', !!ql && (ch.getAttribute('data-quick-q') || '').toLowerCase() === ql);
			});
		};
		var triggerSearch = function(rawVal, immediate) {
			var rawQ = String(rawVal || '').trim();
			abortSearch();
			syncQuickActive(rawQ);
			var seq = ++self._iconSearchSeq;
			self._onlineIconList = [];
			if (!rawQ) {
				if (bodyEl) bodyEl.innerHTML = buildDefaultBody();
				return;
			}
			var qLower = rawQ.toLowerCase();
			var enLower = (typeof zicons.translateIconQuery === 'function' ? zicons.translateIconQuery(rawQ) : rawQ).toLowerCase();
			var matches = [], seen = {};
			var pushIfMatch = function(it) {
				if (!it || seen[it.key]) return;
				var hay = (String(it.key || '') + ' ' + String(it.label || '')).toLowerCase();
				if (hay.indexOf(qLower) !== -1 || (enLower && hay.indexOf(enLower) !== -1)) { seen[it.key] = 1; matches.push(it); }
			};
			((typeof zicons.listCustomIcons === 'function') ? zicons.listCustomIcons() : []).forEach(pushIfMatch);
			zicons.listDeviceIcons().forEach(function(g) { g.items.forEach(pushIfMatch); });
			var h = '';
			if (matches.length > 0) {
				h += hRow('zora-ipick-sec', [
					'<div class="zora-ipick-sec-title">' + esc(Ltxt('本地匹配', 'Local Matches')) + '</div>',
					hRow('zora-ipick-grid', matches.map(renderLocalTile))
				]);
			}
			h += '<div id="zora-ipick-online" class="zora-ipick-sec">' +
				onlineSecTitle +
				'<div class="zora-ipick-status">' + esc(Ltxt('正在搜索在线图标...', 'Searching online icons...')) + '</div>' +
			'</div>';
			if (bodyEl) bodyEl.innerHTML = h;
			if (immediate || !resolveOnlineQuery(rawQ)) runOnlineSearch(rawQ, seq);
			else self._iconSearchTimer = setTimeout(function() { self._iconSearchTimer = null; runOnlineSearch(rawQ, seq); }, 350);
		};

		if (searchEl) {
			var isComposing = false;
			searchEl.addEventListener('click', function(ev) { ev.stopPropagation(); });
			searchEl.addEventListener('compositionstart', function() { isComposing = true; });
			searchEl.addEventListener('compositionend', function() { isComposing = false; triggerSearch(searchEl.value, false); });
			searchEl.addEventListener('input', function() { if (!isComposing) triggerSearch(searchEl.value, false); });
		}

		picker.querySelectorAll('.zora-ipick-chip').forEach(function(ch) {
			ch.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var q = ch.getAttribute('data-quick-q') || '';
				if (!q) return;
				if (searchEl) searchEl.value = q;
				triggerSearch(q, true);
			});
		});

		picker.querySelectorAll('.zora-ipick-swatch').forEach(function(sw) {
			sw.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var hex = sw.getAttribute('data-ico-color') || swatches[0];
				self._iconPickColor = hex;
				picker.querySelectorAll('.zora-ipick-swatch').forEach(function(el) { el.classList.toggle('is-active', el === sw); });
				if (bodyEl) bodyEl.querySelectorAll('[data-online-idx] .zora-ico-badge').forEach(function(b) { b.style.setProperty('--zico-bg', hex); });
			});
		});

		if (bodyEl) {
			bodyEl.addEventListener('click', function(ev) {
				var localTile = ev.target && ev.target.closest ? ev.target.closest('[data-ico-key]') : null;
				if (localTile && bodyEl.contains(localTile)) {
					ev.stopPropagation();
					self.applyDeviceIcon(mac, localTile.getAttribute('data-ico-key') || '');
					return;
				}
				var onlineTile = ev.target && ev.target.closest ? ev.target.closest('[data-online-idx]') : null;
				if (onlineTile && bodyEl.contains(onlineTile)) {
					ev.stopPropagation();
					var idx = Number(onlineTile.getAttribute('data-online-idx'));
					var item = self._onlineIconList && self._onlineIconList[idx];
					if (!item) return;
					var bg = self._iconPickColor || swatches[0];
					var entry = { label: item.label, bg: bg, stroke: item.stroke, body: item.body, vb: item.vb };
					zicons.registerCustomIcon(item.key, entry);
					var prevIcon = self._setLocalDeviceIcon(mac, item.key);
					self.closeIconPicker();
					self._rerenderDeviceIconSurfaces();
					zrpc.callCustomIconSet(item.key, item.label, bg, entry.stroke ? '1' : '0', entry.body, entry.vb).then(function() {
						self.applyDeviceIcon(mac, item.key, prevIcon);
					}).catch(function(err) {
						self._setLocalDeviceIcon(mac, prevIcon);
						self._rerenderDeviceIconSurfaces();
						toast(Ltxt('图标保存失败: ', 'Icon update failed: ') + (err && err.message ? err.message : ''), 'danger');
					});
				}
			});
		}

		this._iconPickerOutHandler = function(ev) { if (!picker.contains(ev.target) && !btn.contains(ev.target)) self.closeIconPicker(); };
		this._iconPickerEscHandler = function(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); self.closeIconPicker(); btn.focus(); } };
		document.addEventListener('click', this._iconPickerOutHandler, true);
		document.addEventListener('keydown', this._iconPickerEscHandler, true);
	},

	_setLocalDeviceIcon: function(mac, key) {
		var ml = String(mac || '').toLowerCase(), prev = '', found = false;
		if (!ml) return '';
		if (!Array.isArray(this.devInv)) this.devInv = [];
		for (var i = 0; i < this.devInv.length; i++) {
			var item = this.devInv[i];
			if (item && item.mac && String(item.mac).toLowerCase() === ml) { prev = item.icon || ''; item.icon = key; found = true; }
		}
		if (!found) {
			var base = this._activeInspDev || {};
			this.devInv.push({ mac: ml, ip: base.ip || this.activeDrawerIp || '', host: base.rawHost || base.host || base.name || '', vendor: base.vendor || '', device_type: base.device_type || '', icon: key });
		}
		asArr(this.trafficClients && this.trafficClients.devices).forEach(function(td) { if (td && td.mac && String(td.mac).toLowerCase() === ml) td.icon = key; });
		if (this._activeInspDev && String(this._activeInspDev.mac || '').toLowerCase() === ml) this._activeInspDev.icon = key;
		this.rebuildDevInvIndex();
		return prev;
	},

	_rerenderDeviceIconSurfaces: function() {
		var top = this._currentInspEntry();
		if (top && top.kind === 'device' && (this.activeDrawerIp || this.activeDrawerMac)) {
			var curDev = this.findDevice(this.activeDrawerIp, this.activeDrawerMac, this._activeInspDev);
			if (curDev) this.renderInspectorIconBtn(curDev);
		}
		if (this.isWidgetVisible('clients')) this.updateClientsWidget(false);
		if (this.isWidgetVisible('device_timeline') && this.zdevtimeline) this.zdevtimeline.render();
		if (this.isWidgetVisible('apps')) this.updateAppsCard();
		if (this.isWidgetVisible('live_flows') && this.zwidgets && typeof this.zwidgets.refreshLiveFlows === 'function') this.zwidgets.refreshLiveFlows(true);
	},

	applyDeviceIcon: function(mac, key, prevOverride) {
		var self = this, prevIcon = this._setLocalDeviceIcon(mac, key);
		if (arguments.length >= 3) prevIcon = prevOverride;
		this.closeIconPicker(); this._rerenderDeviceIconSurfaces();
		zrpc.callDeviceIconSet(mac, key).then(function(res) {
			var confirmed = (res && typeof res.icon === 'string') ? res.icon : key;
			if (confirmed !== key) { self._setLocalDeviceIcon(mac, confirmed); self._rerenderDeviceIconSurfaces(); }
			toast(T('icon.saved'), 'ok');
		}).catch(function(err) {
			self._setLocalDeviceIcon(mac, prevIcon); self._rerenderDeviceIconSurfaces();
			toast(Ltxt('图标保存失败: ', 'Icon update failed: ') + (err && err.message ? err.message : ''), 'danger');
		});
	},

	findDevice: function(ip, mac, fallbackDev) {
		var targetIp = ip || '', targetMac = String(mac || '').toLowerCase(), devs = asArr(this.trafficClients && this.trafficClients.devices), raw = null;
		for (var i = 0; i < devs.length; i++) {
			if ((targetIp && devs[i].ip === targetIp) || (targetMac && devs[i].mac && String(devs[i].mac).toLowerCase() === targetMac)) { raw = devs[i]; break; }
		}
		var inv = asArr(this.devInv).find(function(x) {
			var xm = String(x.mac || '').toLowerCase();
			return (targetMac && xm === targetMac) || (targetIp && x.ip === targetIp) || (raw && raw.mac && xm === String(raw.mac).toLowerCase());
		});
		if (!raw && !inv) {
			if (!fallbackDev) return null;
			return {
				ip: fallbackDev.ip || targetIp || '', mac: fallbackDev.mac || mac || '', rawHost: fallbackDev.rawHost || fallbackDev.host || '', host: fallbackDev.rawHost || fallbackDev.host || '',
				vendor: fallbackDev.vendor || '', device_type: fallbackDev.device_type || '', icon: fallbackDev.icon || '',
				ingress: fallbackDev.ingress || '', ingress_tag: fallbackDev.ingress_tag || '',
				name: fallbackDev.name || fallbackDev.host || fallbackDev.vendor || fallbackDev.ip || fallbackDev.mac || '', blocked: !!fallbackDev.blocked, is_new: !!fallbackDev.is_new,
				dn_bps: Number(fallbackDev.dn_bps || 0), up_bps: Number(fallbackDev.up_bps || 0), dn: Number(fallbackDev.dn || ((fallbackDev.direct_dn || 0) + (fallbackDev.proxy_dn || 0))),
				up: Number(fallbackDev.up || ((fallbackDev.direct_up || 0) + (fallbackDev.proxy_up || 0))), direct: Number(fallbackDev.direct || 0), proxy: Number(fallbackDev.proxy || 0),
				conns: Number(fallbackDev.conns || 0), rule: fallbackDev.rule || null
			};
		}
		if (!raw) {
			return {
				ip: inv.ip || targetIp || '', mac: inv.mac || mac || '', rawHost: inv.host || '', host: inv.host || '', vendor: inv.vendor || '', device_type: inv.device_type || '',
				icon: inv.icon || '', ingress: inv.ingress || (fallbackDev && fallbackDev.ingress) || '', ingress_tag: inv.ingress_tag || (fallbackDev && fallbackDev.ingress_tag) || '',
				name: inv.host || inv.vendor || inv.ip || inv.mac || '', blocked: !!inv.blocked, is_new: !!inv.is_new,
				dn_bps: 0, up_bps: 0, dn: 0, up: 0, direct: 0, proxy: 0, conns: 0, rule: null
			};
		}
		var rawHost = (inv && inv.host) || '', vendor = (inv && inv.vendor) || '';
		return {
			ip: raw.ip || (inv && inv.ip) || '', mac: raw.mac || (inv && inv.mac) || mac || '', rawHost: rawHost, host: rawHost, vendor: vendor,
			device_type: (inv && inv.device_type) || raw.device_type || '', icon: (inv && inv.icon != null) ? inv.icon : (raw.icon || ''),
			ingress: raw.ingress || (inv && inv.ingress) || (fallbackDev && fallbackDev.ingress) || '', ingress_tag: raw.ingress_tag || (inv && inv.ingress_tag) || (fallbackDev && fallbackDev.ingress_tag) || '',
			name: rawHost || vendor || raw.name || '', blocked: !!(raw.blocked || (inv && inv.blocked)), is_new: !!(inv && inv.is_new),
			dn_bps: raw.dn_bps || 0, up_bps: raw.up_bps || 0, dn: raw.dn || 0, up: raw.up || 0, direct: raw.direct || 0, proxy: raw.proxy || 0, conns: raw.conns || 0, rule: raw.rule || null
		};
	},

	_currentInspEntry: function() { return (this._inspStack && this._inspStack.length) ? this._inspStack[this._inspStack.length - 1] : null; },
	_inspEntryTitle: function(entry) {
		if (!entry) return '';
		if (entry.kind === 'device') { var d = entry.dev || {}; return zrpc.stripEmoji(d.name) || d.ip || d.mac || '-'; }
		if (entry.kind === 'app') return formatAppName(entry.app) || entry.app || '-';
		if (entry.kind === 'devapp') { var a = formatAppName(entry.app) || entry.app || '-', dv = entry.dev || {}, dn = zrpc.stripEmoji(dv.name) || dv.ip || ''; return dn ? (a + ' · ' + dn) : a; }
		return '';
	},

	syncInspectorBackBtn: function() {
		var backBtn = dom.byId('zora-insp-back'), self = this;
		if (!backBtn) return;
		var len = (this._inspStack && this._inspStack.length) || 0;
		if (this._inspBackHideTimer) { clearTimeout(this._inspBackHideTimer); this._inspBackHideTimer = null; }
		if (len > 1) {
			var tip = '← ' + (this._inspEntryTitle(this._inspStack[len - 2]) || T('ep.back'));
			var wasHidden = backBtn.hidden;
			backBtn.hidden = false; if (wasHidden) void backBtn.offsetWidth;
			backBtn.classList.add('is-visible'); backBtn.title = tip; backBtn.setAttribute('aria-label', tip);
		} else {
			backBtn.classList.remove('is-visible');
			if (prefersReducedMotion() || backBtn.hidden) backBtn.hidden = true;
			else this._inspBackHideTimer = setTimeout(function() { self._inspBackHideTimer = null; if (backBtn && !backBtn.classList.contains('is-visible')) backBtn.hidden = true; }, 150);
			backBtn.title = T('ep.back'); backBtn.setAttribute('aria-label', T('ep.back'));
		}
	},

	_openDrawerShell: function() {
		if (!this.drawerEl) return false;
		var self = this;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.drawerEl, function() { self.closeInspector(true); });
		if (!this.drawerEl.classList.contains('is-open')) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				this.closeTrendDrawer(false); this.closeWidgetDrawer(false); this.closeTimeSliceDrawer(false); this.closeRangePopover(false);
				if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
				if (this.zproxymap) this.zproxymap.closeOverlays(false);
			}
		}
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.drawerEl.classList.add('is-open');
		return true;
	},

	openInspector: function(ip, mac, focusLimits, fallbackDev, initialTab) {
		if (typeof mac === 'boolean') { initialTab = fallbackDev; fallbackDev = focusLimits; focusLimits = mac; mac = ''; }
		var dev = this.findDevice(ip, mac, fallbackDev);
		if (!dev || !this._openDrawerShell()) return;
		this._inspStack = [{ kind: 'device', dev: dev, focusLimits: !!focusLimits, initialTab: (initialTab === 'apps' && !focusLimits) ? 'apps' : 'overview' }];
		this.renderInspectorEntry(this._inspStack[0]); this.drawerEl.scrollTop = 0;
	},

	openAppInspector: function(appName, appClass) {
		var name = String(appName || '').trim();
		if (!name || !this._openDrawerShell()) return;
		this._inspStack = [{ kind: 'app', app: name, appClass: appClass || '', tab: 'devices' }];
		this.renderInspectorEntry(this._inspStack[0]); this.drawerEl.scrollTop = 0;
	},

	pushInspector: function(entry) {
		if (!entry || !this._openDrawerShell()) return;
		if (!Array.isArray(this._inspStack)) this._inspStack = [];
		var cur = this._currentInspEntry();
		if (cur) {
			if (cur.kind === 'device') { cur.initialTab = this._inspTab || 'overview'; cur.focusLimits = false; }
			else if (cur.kind === 'app') cur.tab = this._inspAppTab || 'devices';
		}
		this._inspStack.push(entry); this.renderInspectorEntry(entry, 'push'); this.drawerEl.scrollTop = 0;
	},

	popInspector: function() {
		if (!this._inspStack || this._inspStack.length <= 1) { this.closeInspector(true); return; }
		this._inspStack.pop();
		var top = this._currentInspEntry();
		if (top && top.kind === 'device' && top.dev) top.dev = this.findDevice(top.dev.ip, top.dev.mac, top.dev) || top.dev;
		if (top) { this.renderInspectorEntry(top, 'pop'); if (this.drawerEl) this.drawerEl.scrollTop = 0; }
		else this.closeInspector(true);
	},

	renderInspectorEntry: function(entry, dir) {
		if (!entry) return;
		this.closeIconPicker();
		this._inspHistToken = (this._inspHistToken || 0) + 1; this._inspAppsToken = (this._inspAppsToken || 0) + 1; this._inspEpToken = (this._inspEpToken || 0) + 1;
		this._inspEpRefresh = null; this._inspEpBusy = false; this._inspEpExpanded = {};
		this._inspDevFlowsToken = (this._inspDevFlowsToken || 0) + 1;
		this._inspDevFlowsRefresh = null; this._inspDevFlowsBusy = false; this._inspDevFlowsExpanded = false; this._inspDevFlowsPaused = false;
		this.syncInspectorBackBtn();
		var rateEl = dom.byId('zora-insp-rate'), ingEl = dom.byId('zora-insp-ingress'), metaEl = dom.byId('zora-insp-meta');
		if (rateEl) { rateEl.innerHTML = ''; rateEl._zoraRateHtml = ''; }
		if (ingEl) ingEl.innerHTML = '';
		if (metaEl && metaEl.hasAttribute('data-tip')) metaEl.removeAttribute('data-tip');
		if (entry.kind === 'app') this.renderAppInspector(entry);
		else if (entry.kind === 'devapp') this.renderDevAppInspector(entry);
		else this.renderDeviceInspector(entry);
		var bodyEl = dom.byId('zora-insp-body');
		if (bodyEl) triggerTransientAnim(bodyEl, dir === 'push' ? 'zora-insp-push' : (dir === 'pop' ? 'zora-insp-pop' : ''), ['zora-insp-push', 'zora-insp-pop'], 260);
	},

	renderDeviceInspector: function(entry) {
		var dev = entry.dev, focusLimits = !!entry.focusLimits, initialTab = entry.initialTab || 'overview', self = this;
		var devKey = (dev.mac || '') + '|' + (dev.ip || '');
		if (this._inspAppsDevKey !== devKey) { this._inspAppsHour = null; this._inspAppsPinnedHour = null; this._inspAppsDevKey = devKey; }
		this.activeDrawerIp = dev.ip || ''; this.activeDrawerMac = dev.mac || ''; this._activeInspDev = dev;
		var histToken = this._inspHistToken, appsToken = this._inspAppsToken, activeTab = (initialTab === 'apps' && !focusLimits) ? 'apps' : 'overview';
		this._inspTab = activeTab; this._inspAppsLoaded = false; this._inspSchedApp = null;
		var r = dev.rule || {}, initD = Number(r.down_mbps || 0), initU = Number(r.up_mbps || 0), initC = Number(r.ct_limit || 0), initBlocked = !!dev.blocked, blocked = initBlocked;
		var dispTitle = zrpc.stripEmoji(dev.name) || dev.ip || dev.mac;
		dom.byId('zora-insp-name').textContent = dispTitle;
		var ingSlot = dom.byId('zora-insp-ingress');
		if (ingSlot) ingSlot.innerHTML = ingressTagHtml(dev);
		dom.byId('zora-insp-meta').textContent = (dev.ip || Ltxt('无 IP', 'No IP')) + (dev.mac ? (' · ' + dev.mac) : (dev.ingress_tag ? (' · ' + Ltxt('隧道接入', 'Tunnel Ingress')) : ''));
		this.renderInspectorIconBtn(dev);

		var bwPresets = [{ v: 0, l: Ltxt('不限 0', 'Unlimited') }, { v: 10, l: '10M' }, { v: 50, l: '50M' }, { v: 100, l: '100M' }, { v: 300, l: '300M' }];
		var ctPresets = [{ v: 0, l: Ltxt('不限 0', 'Unlimited') }, { v: 512, l: '512' }, { v: 1024, l: '1024' }, { v: 2048, l: '2048' }, { v: 4096, l: '4096' }];
		var renderPresets = function(attr, list, cur) {
			return hRow('zora-day-pills', list.map(function(p) { return '<button type="button" class="micro-pill ' + (Number(cur) === p.v ? 'is-live' : '') + '" ' + attr + '="' + p.v + '">' + p.l + '</button>'; }));
		};

		var body = dom.byId('zora-insp-body');
		body.innerHTML =
			hRow('seg-control zora-insp-tabs', [
				hBtn('seg-btn' + (activeTab === 'overview' ? ' is-active' : ''), esc(T('insp.tab_overview')), { role: 'tab', 'aria-selected': String(activeTab === 'overview'), 'data-insp-tab': 'overview' }),
				hBtn('seg-btn' + (activeTab === 'apps' ? ' is-active' : ''), esc(T('insp.tab_apps')), { role: 'tab', 'aria-selected': String(activeTab === 'apps'), 'data-insp-tab': 'apps' })
			], { role: 'tablist' }) +
			'<div id="zora-insp-pane-overview" class="zora-insp-pane' + (activeTab === 'overview' ? '' : ' is-hidden') + '">' +
				'<div class="zora-drawer-kpi-band tabular">' +
					'<div class="zora-drawer-kpi"><strong id="zora-insp-dn" class="zora-dir-dn">↓ ' + fmtRate(dev.dn_bps) + '</strong><span class="zora-drawer-kpi-sub">' + esc(T('insp.live_dn_tot')) + '<span id="zora-insp-dn-tot">' + fmtBytes(dev.dn) + '</span></span></div>' +
					'<div class="zora-drawer-kpi"><strong id="zora-insp-up" class="zora-dir-up">↑ ' + fmtRate(dev.up_bps) + '</strong><span class="zora-drawer-kpi-sub">' + esc(T('insp.live_up_tot')) + '<span id="zora-insp-up-tot">' + fmtBytes(dev.up) + '</span></span></div>' +
				'</div>' +
				'<div class="zora-drawer-stat-bar"><div class="switch-info"><span class="switch-title">' + Ltxt('分流流量分布', 'Traffic Split') + '</span><span class="switch-desc mono" id="zora-insp-split">' + T('common.direct') + ' ' + fmtBytes(dev.direct) + ' · ' + T('common.proxy') + ' ' + fmtBytes(dev.proxy) + '</span></div><span class="badge-pill is-accent" id="zora-insp-conns">CT ' + dev.conns + '</span></div>' +
				(dev.ip ? ('<section class="zora-df-wrap" id="zora-insp-liveflows" aria-label="' + esc(T('insp.flows_title')) + '"></section>') : '') +
				'<section class="zora-dh-wrap" id="zora-insp-history" aria-label="' + esc(Ltxt('流量时光轴', 'Traffic Timeline')) + '"></section>' +
				(!dev.mac && dev.ingress ? ('<div class="zora-drawer-stat-bar"><div class="switch-info"><span class="switch-title">' + Ltxt('隧道接入终端', 'Tunnel Ingress Peer') + ' ' + ingressTagHtml(dev) + '</span><span class="switch-desc">' + Ltxt('经由 ' + esc(dev.ingress_tag || dev.ingress) + ' 隧道连入 · 方向按家庭宽带出口统计（访问家里内网影音/NAS 计为宽带上传）', 'Connected via ' + esc(dev.ingress_tag || dev.ingress) + ' tunnel · Directions reflect home WAN exit (LAN media/NAS counts as WAN upload)') + '</span></div><button type="button" class="btn-ghost is-xs" id="zora-insp-tunnel-btn">' + Ltxt('隧道设置', 'Tunnel Settings') + '</button></div>') : '') +
				(dev.mac ? ('<div class="zora-drawer-sec is-divided"><div class="zora-drawer-sec-head"><span>' + Ltxt('设备备注名称', 'Client Alias') + '</span></div><div class="zora-inline-form"><input type="text" class="zora-input" id="zora-insp-rename-inp" value="' + esc(dev.rawHost || '') + '" placeholder="' + esc(dev.vendor ? (Ltxt('输入设备名称 (厂商: ', 'Client name (Vendor: ') + dev.vendor + ')') : Ltxt('输入设备名称，留空清除', 'Enter alias (blank to clear)')) + '"><button type="button" class="btn-tactile" id="zora-insp-rename-btn">' + Ltxt('改名', 'Rename') + '</button></div></div>') : '') +
				(dev.ip ? (
					'<div class="zora-drawer-sec is-divided" id="zora-insp-limit-box" style="gap:12px;">' +
						zui.buildLogSliderHtml({ inputId: 'zora-rng-dncap', label: Ltxt('下行限速', 'Download Limit'), value: initD, unit: 'Mbps', unitShort: 'M', max: 10000, stops: [0, 5, 10, 25, 50, 100, 300, 1000, 10000], labels: [Ltxt('不限', 'Unl'), '5M', '10M', '25M', '50M', '100M', '300M', '1G', '10G'] }) +
						zui.buildLogSliderHtml({ inputId: 'zora-rng-upcap', label: Ltxt('上行限速', 'Upload Limit'), value: initU, unit: 'Mbps', unitShort: 'M', max: 10000, stops: [0, 5, 10, 25, 50, 100, 300, 1000, 10000], labels: [Ltxt('不限', 'Unl'), '5M', '10M', '25M', '50M', '100M', '300M', '1G', '10G'] }) +
						zui.buildLogSliderHtml({ inputId: 'zora-rng-ctcap', label: Ltxt('Conntrack 上限', 'Conntrack Limit'), value: initC, unit: '', unitShort: '', max: 65535, stops: [0, 256, 512, 1024, 2048, 4096, 8192, 65535], labels: [Ltxt('不限', 'Unl'), '256', '512', '1k', '2k', '4k', '8k', '64k'] }) +
					'</div>'
				) : '<div class="zora-drawer-stat-bar" id="zora-insp-limit-box"><div class="switch-info"><span class="switch-title">' + Ltxt('IP 限速与连接数管控', 'IP Rate & Conntrack Limits') + '</span><span class="switch-desc">' + Ltxt('该设备当前未分配 IP，仅支持改名与 MAC 断网控制', 'No IP assigned; only rename and MAC block available') + '</span></div></div>') +
				(dev.mac ? ('<div class="zora-drawer-toggle-row"><div class="switch-info"><span class="switch-title">' + Ltxt('阻断外网访问', 'Block WAN Access') + '</span><span class="switch-desc">' + Ltxt('按 MAC 实时阻断或恢复访问', 'Block or allow outbound access by MAC') + '</span></div><button type="button" class="zora-switch is-danger" id="zora-insp-block-sw" role="switch" aria-checked="' + blocked + '"></button></div>') : '') +
				'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:12px;border-top:1px solid var(--hairline);">' + ((dev.ip && dev.rule) ? '<button type="button" class="btn-ghost" id="zora-insp-del-btn">' + Ltxt('清除限速规则', 'Clear Limit') + '</button>' : '<span></span>') + '<button type="button" class="btn-tactile is-primary" id="zora-insp-apply-btn">' + Ltxt('保存并下发内核', 'Apply Policy') + '</button></div>' +
			'</div><div id="zora-insp-pane-apps" class="zora-insp-pane' + (activeTab === 'apps' ? '' : ' is-hidden') + '"></div>';

		var paneOverview = dom.byId('zora-insp-pane-overview'), paneApps = dom.byId('zora-insp-pane-apps');
		body.querySelectorAll('[data-insp-tab]').forEach(function(b) {
			b.addEventListener('click', function() {
				var tab = b.getAttribute('data-insp-tab');
				self._inspTab = tab;
				body.querySelectorAll('[data-insp-tab]').forEach(function(x) { var on = x.getAttribute('data-insp-tab') === tab; x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on)); });
				if (paneOverview) paneOverview.classList.toggle('is-hidden', tab !== 'overview');
				if (paneApps) paneApps.classList.toggle('is-hidden', tab !== 'apps');
				if (tab === 'apps' && paneApps && !self._inspAppsLoaded) { self._inspAppsLoaded = true; self.mountInspectorApps(paneApps, dev, appsToken); }
			});
		});

		var histEl = dom.byId('zora-insp-history');
		if (histEl) this.mountInspectorHistory(histEl, dev, histToken);
		if (dev.ip) this.mountDeviceInspectorFlows(dev);
		if (activeTab === 'apps' && paneApps) { this._inspAppsLoaded = true; this.mountInspectorApps(paneApps, dev, appsToken); }

		var tunBtn = dom.byId('zora-insp-tunnel-btn');
		if (tunBtn) tunBtn.addEventListener('click', function() { self.closeInspector(true); self.switchSurface('settings', false, 'wg'); });

		var renameBtn = dom.byId('zora-insp-rename-btn'), renameInp = dom.byId('zora-insp-rename-inp');
		if (renameBtn && renameInp) {
			renameBtn.addEventListener('click', function() {
				var newName = zrpc.stripEmoji(renameInp.value.trim());
				renameInp.value = newName; renameBtn.disabled = true;
				zrpc.callRename(dev.mac, newName).then(function() {
					dev.rawHost = newName; dev.name = newName || dev.vendor || dev.ip || dev.mac; dispTitle = zrpc.stripEmoji(dev.name) || dev.ip || dev.mac;
					dom.byId('zora-insp-name').textContent = dispTitle;
					toast(Ltxt('设备名称已更新', 'Client alias updated'), 'ok');
					return self.fetchAllDashboardData(true);
				}).then(function() { self.updateAllWidgets(true); }).catch(function(err) { toast(Ltxt('改名失败: ', 'Rename failed: ') + (err.message || ''), 'danger'); }).finally(function() { renameBtn.disabled = false; });
			});
		}

		var rngDn = dom.byId('zora-rng-dncap'), rngUp = dom.byId('zora-rng-upcap'), rngCt = dom.byId('zora-rng-ctcap');
		zui.bindLogSliders(body);

		var swBlock = dom.byId('zora-insp-block-sw');
		if (swBlock) swBlock.addEventListener('click', function() { blocked = !blocked; swBlock.setAttribute('aria-checked', String(blocked)); });
		var delBtn = dom.byId('zora-insp-del-btn');
		if (delBtn) delBtn.addEventListener('click', function() {
			delBtn.disabled = true;
			zrpc.callLimitDel(dev.ip).then(function() { toast(Ltxt('已清除 ' + dev.ip + ' 限速规则', 'Cleared limit rule for ' + dev.ip), 'ok'); self.closeInspector(true); return self.fetchAllDashboardData(true); })
				.then(function() { self.updateAllWidgets(true); }).catch(function(err) { delBtn.disabled = false; toast(Ltxt('操作失败: ', 'Operation failed: ') + (err.message || ''), 'danger'); });
		});

		var applyBtn = dom.byId('zora-insp-apply-btn');
		applyBtn.addEventListener('click', function() {
			var jobs = [];
			if (dev.ip && rngDn && rngUp && rngCt) {
				var dVal = Number(rngDn.value), uVal = Number(rngUp.value), cVal = Number(rngCt.value);
				if (isNaN(dVal) || dVal < 0 || dVal > 10000 || isNaN(uVal) || uVal < 0 || uVal > 10000 || isNaN(cVal) || cVal < 0 || cVal > 65535) {
					toast(Ltxt('请输入有效的限速 (0–10000 Mbps) 或连接数上限 (0–65535)', 'Enter valid rate limit (0–10000 Mbps) or CT limit (0–65535)'), 'danger'); return;
				}
				cVal = Math.floor(cVal);
				if (dVal !== initD || uVal !== initU || cVal !== initC) {
					if (dVal > 0 || uVal > 0 || cVal > 0) jobs.push(zrpc.callLimitSet(dev.ip, dev.mac || '', String(uVal), String(dVal), String(cVal), Array.isArray(r.days) ? r.days.join(',') : '', r.start || '', r.stop || '', '1', (r.note != null && r.note !== '') ? r.note : (dev.rawHost || '')));
					else if (dev.rule) jobs.push(zrpc.callLimitDel(dev.ip));
				}
			}
			if (dev.mac && blocked !== initBlocked) jobs.push(blocked ? zrpc.callBlock(dev.mac, dev.rawHost || '', dev.ip || '') : zrpc.callUnblock(dev.mac));
			if (!jobs.length) { toast(Ltxt('策略未发生变化', 'No policy changes')); self.closeInspector(true); return; }
			applyBtn.disabled = true;
			Promise.all(jobs).then(function() { toast(Ltxt('已更新 ' + dispTitle + ' 内核策略', 'Updated policy for ' + dispTitle), 'ok'); self.closeInspector(true); return self.fetchAllDashboardData(true); })
				.then(function() { self.updateAllWidgets(true); }).catch(function(err) { applyBtn.disabled = false; toast(Ltxt('下发失败: ', 'Apply failed: ') + (err.message || ''), 'danger'); });
		});

		if (focusLimits && rngDn) {
			var limBox = dom.byId('zora-insp-limit-box');
			if (limBox) {
				var reduced = prefersReducedMotion();
				limBox.classList.add('is-focused');
				var focusLim = function() {
					if (limBox.scrollIntoView) limBox.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
					var target = limBox.querySelector('.zora-lslider-thumb') || limBox.querySelector('[data-ls-valbtn]') || rngDn;
					if (target && target.focus) target.focus();
				};
				if (reduced) focusLim(); else setTimeout(focusLim, 180);
				setTimeout(function() { limBox.classList.remove('is-focused'); }, 1400);
			}
		}
	},

	_ensureInspectorAppsShell: function(container, dev, token) {
		var self = this, range = this._inspAppsRange || 'today', metric = this._inspAppsMetric || 'bytes';
		if (!container._daCtx) container._daCtx = {};
		container._daCtx.dev = dev; container._daCtx.token = token;
		var controlsEl = container.querySelector(':scope > .zora-da-controls'), contentEl = container.querySelector(':scope > #zora-da-content');
		if (!controlsEl || !contentEl) {
			container.innerHTML =
				hRow('zora-da-controls zora-da-toolbar', [
					hRow('seg-control zora-mini-seg', ['today', 'yesterday', 'week'].map(function(k) {
						return hBtn('seg-btn' + (range === k ? ' is-active' : ''), esc(T('da.range_' + k)), { 'data-da-rng': k });
					})),
					hRow('seg-control zora-mini-seg', ['bytes', 'mins'].map(function(k) {
						return hBtn('seg-btn' + (metric === k ? ' is-active' : ''), esc(T('da.metric_' + k)), { 'data-da-metric': k });
					}))
				]) +
				'<div id="zora-da-content" class="zora-da-content" style="display:flex;flex-direction:column;gap:12px;min-width:0;"></div>';
			controlsEl = container.querySelector(':scope > .zora-da-controls');
			contentEl = container.querySelector(':scope > #zora-da-content');
			controlsEl.querySelectorAll('[data-da-rng]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var r = btn.getAttribute('data-da-rng');
					if (!r || r === self._inspAppsRange) return;
					self._inspAppsRange = r;
					self._inspAppsHour = null;
					self._inspAppsPinnedHour = null;
					controlsEl.querySelectorAll('[data-da-rng]').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
					var ctx = container._daCtx || {};
					self.mountInspectorApps(container, ctx.dev || dev, ctx.token != null ? ctx.token : token);
				});
			});
			controlsEl.querySelectorAll('[data-da-metric]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var m = btn.getAttribute('data-da-metric');
					if (!m || m === self._inspAppsMetric) return;
					self._inspAppsMetric = m;
					controlsEl.querySelectorAll('[data-da-metric]').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
					var ctx = container._daCtx || {};
					if (ctx.data) self.renderInspectorApps(container, ctx.dev || dev, ctx.data, ctx.token != null ? ctx.token : token);
				});
			});
		} else {
			controlsEl.querySelectorAll('[data-da-rng]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-da-rng') === range); });
			controlsEl.querySelectorAll('[data-da-metric]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-da-metric') === metric); });
		}
		return contentEl;
	},

	mountInspectorApps: function(container, dev, token) {
		var self = this, range = this._inspAppsRange || 'today';
		var contentEl = this._ensureInspectorAppsShell(container, dev, token);
		var reqSeq = (container._daFetchSeq = (container._daFetchSeq || 0) + 1);
		contentEl.innerHTML = hSkel([72, 54, 84]);
		zrpc.callDevApps(dev.ip || '', dev.mac || '', range).then(function(res) {
			if (self._inspAppsToken !== token || container._daFetchSeq !== reqSeq || !document.body.contains(container)) return;
			self.renderInspectorApps(container, dev, res || {}, token);
		}).catch(function() {
			if (self._inspAppsToken !== token || container._daFetchSeq !== reqSeq || !document.body.contains(container)) return;
			contentEl.innerHTML = hEmpty(T('da.load_failed'), 'zora-dh-empty');
		});
	},

	renderInspectorApps: function(container, dev, data, token) {
		var self = this, range = this._inspAppsRange || data.range || 'today', metric = this._inspAppsMetric || 'bytes';
		this._inspAppsRange = range; this._inspAppsMetric = metric;
		var contentEl = this._ensureInspectorAppsShell(container, dev, token);
		container._daCtx.data = data;
		var resolvedIp = data.ip || dev.ip || '';
		var rawApps = asArr(data.apps).slice(), hours = asArr(data.hours), activeNow = asArr(data.active_now);

		rawApps.sort(function(a, b) {
			var p = metric === 'mins' ? 'mins' : 'bytes', s = metric === 'mins' ? 'bytes' : 'mins';
			if ((b[p] || 0) !== (a[p] || 0)) return (b[p] || 0) - (a[p] || 0);
			if ((b[s] || 0) !== (a[s] || 0)) return (b[s] || 0) - (a[s] || 0);
			return String(a.name || '').localeCompare(String(b.name || ''));
		});
		var colorByApp = {}, dayAppByName = {};
		rawApps.forEach(function(a, idx) {
			colorByApp[a.name] = idx < 5 ? DA_PALETTE[idx] : DA_PALETTE[5];
			if (a && a.name) dayAppByName[a.name] = a;
		});

		var totUp = Number(data.total_up_bytes != null ? data.total_up_bytes : (data.up_bytes || 0)) || 0;
		var totDn = Number(data.total_dn_bytes != null ? data.total_dn_bytes : (data.dn_bytes || 0)) || 0;
		if (totUp + totDn <= 0 && rawApps.length) {
			rawApps.forEach(function(a) { totUp += Number(a.up_bytes || 0); totDn += Number(a.dn_bytes || 0); });
		}
		var kpiDirHtml = (totUp + totDn > 0)
			? ('<span class="zora-da-kpi-sub zora-app-dir mono tabular" title="' + esc(fmtDirTip(totUp, totDn)) + '">' + fmtDirCompact(totUp, totDn, true, true) + '</span>')
			: '';
		var kpiHtml = hRow('zora-da-kpis tabular', [
			'<div class="zora-da-kpi"><span class="zora-da-kpi-lbl">' + esc(T('da.total_traffic')) + '</span><strong class="mono">' + fmtBytes(data.total_bytes || 0) + '</strong>' + kpiDirHtml + '</div>',
			'<div class="zora-da-kpi"><span class="zora-da-kpi-lbl">' + esc(T('da.total_time')) + '</span><strong class="mono">' + ((Number(data.total_mins) || 0) > 0 ? esc(fmtMins(data.total_mins)) : '0m') + '</strong></div>'
		]);

		var activeHtml = activeNow.length ? hRow('zora-da-active-strip', [
			'<span class="zora-da-active-lbl"><span class="zora-da-live-dot"></span>' + esc(T('da.now_active')) + '</span>',
			hRow('zora-da-active-pills', activeNow.slice(0, 6).map(function(n) {
				return hBtn('zora-da-live-pill is-clickable', zicons.appBadgeHTML(n, '', 14, 'is-micro') + '<span>' + esc(formatAppName(n) || n) + '</span>', { 'data-da-drill': n, 'data-da-drill-cls': '' });
			}))
		]) : '';

		var shareHtml = '', shareTotal = 0;
		rawApps.forEach(function(a) { shareTotal += Number(metric === 'mins' ? a.mins : a.bytes) || 0; });
		if (shareTotal > 0) {
			var segs = [], otherVal = 0;
			rawApps.forEach(function(a, idx) {
				var v = Number(metric === 'mins' ? a.mins : a.bytes) || 0;
				if (v <= 0) return;
				if (idx < 5) segs.push({ label: formatAppName(a.name) || a.name, val: v, color: DA_PALETTE[idx] });
				else otherVal += v;
			});
			if (otherVal > 0) segs.push({ label: T('da.other'), val: otherVal, color: DA_PALETTE[5] });
			shareHtml = hRow('zora-da-section', [
				'<div class="zora-da-sec-head"><span>' + esc(T('da.share_title')) + '</span><span class="mono tabular">' + (metric === 'mins' ? esc(fmtMins(shareTotal)) : fmtBytes(shareTotal)) + '</span></div>',
				hRow('zora-da-share-bar', segs.map(function(s) {
					var pct = Math.max(1.5, (s.val * 100) / shareTotal);
					var tip = s.label + ' · ' + Math.round((s.val * 100) / shareTotal) + '% (' + (metric === 'mins' ? fmtMins(s.val) : fmtBytes(s.val)) + ')';
					return '<span class="zora-da-share-seg" style="width:' + pct.toFixed(2) + '%;background:' + s.color + '" title="' + esc(tip) + '"></span>';
				})),
				hRow('zora-da-legend', segs.map(function(s) {
					return '<span class="zora-da-leg-item"><span class="zora-da-dot" style="background:' + s.color + '"></span><span class="zora-da-leg-name">' + esc(s.label) + '</span><span class="mono tabular">' + Math.round((s.val * 100) / shareTotal) + '%</span></span>';
				}))
			]);
		}

		var hourList = [];
		if (hours.length === 24) hourList = hours;
		else {
			var byH = {};
			hours.forEach(function(h) { if (h && h.hour != null) byH[String(h.hour)] = h; });
			for (var hi = 0; hi < 24; hi++) { var hh = pad2(hi); hourList.push(byH[hh] || { hour: hh, total_bytes: 0, total_mins: 0, apps: [] }); }
		}
		var hourByKey = {};
		hourList.forEach(function(h) { if (h && h.hour != null) hourByKey[String(h.hour)] = h; });
		var isHourUsable = function(hObj) {
			return !!(hObj && (asArr(hObj.apps).length > 0 || (Number(hObj.total_bytes) || 0) > 0 || (Number(hObj.total_mins) || 0) > 0));
		};
		var selHr = this._inspAppsHour != null ? String(this._inspAppsHour) : null;
		if (selHr && !isHourUsable(hourByKey[selHr])) {
			selHr = null;
			this._inspAppsHour = null;
		}
		var pinHr = this._inspAppsPinnedHour != null ? String(this._inspAppsPinnedHour) : selHr;
		if (pinHr && !isHourUsable(hourByKey[pinHr])) {
			pinHr = null;
			this._inspAppsPinnedHour = null;
			selHr = null;
			this._inspAppsHour = null;
		} else if (selHr && this._inspAppsPinnedHour !== selHr) {
			this._inspAppsPinnedHour = selHr;
			pinHr = selHr;
		}
		var fmtHourSpan = function(hhStr) {
			var n = parseInt(hhStr, 10);
			if (isNaN(n) || n < 0 || n > 23) return String(hhStr) + ':00';
			return pad2(n) + ':00–' + pad2(n + 1) + ':00';
		};

		var maxHourVal = 0;
		hourList.forEach(function(h) { var v = Number(metric === 'mins' ? h.total_mins : h.total_bytes) || 0; if (v > maxHourVal) maxHourVal = v; });
		var defaultHourReadout = maxHourVal > 0 ? (Ltxt('峰值 ', 'Peak ') + (metric === 'mins' ? fmtMins(maxHourVal) : fmtBytesCompact(maxHourVal))) : '0';
		var hourlyHtml = hRow('zora-da-section', [
			'<div class="zora-da-sec-head"><span>' + esc(T('da.hourly_title')) + '</span><span class="zora-da-hour-readout mono tabular' + (selHr ? ' is-selected' : '') + '" id="zora-da-hour-readout" data-default="' + esc(defaultHourReadout) + '">' + esc(defaultHourReadout) + '</span></div>',
			hRow('zora-da-hours-well', [
				hRow('zora-da-hours-bars' + (selHr ? ' has-selection' : ''), hourList.map(function(h) {
					var hv = Number(metric === 'mins' ? h.total_mins : h.total_bytes) || 0;
					var barH = (maxHourVal > 0 && hv > 0) ? Math.max(6, Math.round((hv * 100) / maxHourVal)) : 0;
					var hApps = asArr(h.apps);
					var hUp = Number(h.total_up_bytes != null ? h.total_up_bytes : (h.up_bytes || 0)) || 0;
					var hDn = Number(h.total_dn_bytes != null ? h.total_dn_bytes : (h.dn_bytes || 0)) || 0;
					var hDirTip = (hUp + hDn > 0) ? (' (↓ ' + fmtBytes(hDn) + ' · ↑ ' + fmtBytes(hUp) + ')') : '';
					var tipLines = [h.hour + ':00 · ' + fmtBytes(h.total_bytes || 0) + hDirTip + ((h.total_mins || 0) > 0 ? (' · ' + fmtMins(h.total_mins)) : '')];
					hApps.slice(0, 4).forEach(function(ha) {
						var haUp = Number(ha.up_bytes || 0), haDn = Number(ha.dn_bytes || 0);
						var haDir = (haUp + haDn > 0) ? (' (↓ ' + fmtBytes(haDn) + ' · ↑ ' + fmtBytes(haUp) + ')') : '';
						tipLines.push((formatAppName(ha.name) || ha.name) + ': ' + fmtBytes(ha.bytes || 0) + ((ha.mins || 0) > 0 ? (' (' + fmtMins(ha.mins) + ')') : '') + haDir);
					});
					var canClick = barH > 0;
					if (canClick) tipLines.push(T('da.hour_click_hint'));
					var topHApp = hApps[0] ? (formatAppName(hApps[0].name) || hApps[0].name) : '';
					var shortReadout = h.hour + ':00 · ' + (metric === 'mins' ? fmtMins(h.total_mins || 0) : fmtBytesCompact(h.total_bytes || 0)) + (topHApp ? (' · ' + topHApp) : '');
					var slicesHtml = '';
					if (barH > 0 && hv > 0) {
						var byColor = {}, colorOrder = [];
						hApps.forEach(function(ha) {
							var av = Number(metric === 'mins' ? ha.mins : ha.bytes) || 0;
							if (av <= 0) return;
							var c = colorByApp[ha.name] || DA_PALETTE[5];
							if (!byColor[c]) { byColor[c] = 0; colorOrder.push(c); }
							byColor[c] += av;
						});
						slicesHtml = colorOrder.map(function(c) { return '<span class="zora-da-hour-seg" style="height:' + Math.max(4, Math.round((byColor[c] * 100) / hv)) + '%;background:' + c + '"></span>'; }).join('');
					}
					var isSel = canClick && selHr === String(h.hour);
					var clickAttrs = canClick
						? (' role="button" tabindex="0" data-da-hr="' + esc(h.hour) + '" aria-pressed="' + (isSel ? 'true' : 'false') + '"')
						: '';
					return '<div class="zora-da-hour-col' + (canClick ? ' has-val' : '') + (isSel ? ' is-selected' : '') + '"' + clickAttrs + ' data-da-hr-txt="' + esc(shortReadout) + '" title="' + esc(tipLines.join('\n')) + '"><div class="zora-da-hour-stack" style="height:' + barH + '%">' + slicesHtml + '</div></div>';
				})),
				'<div class="zora-da-hours-axis mono tabular"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>'
			])
		]);

		contentEl.innerHTML =
			'<div class="zora-da-fullrange-head' + (selHr ? ' is-dimmed' : '') + '">' + kpiHtml + activeHtml + shareHtml + '</div>' +
			hourlyHtml +
			'<div id="zora-da-list-wrap" class="zora-da-list-wrap"><div class="zora-da-list-slot"></div></div>';

		var fullHeadEl = contentEl.querySelector('.zora-da-fullrange-head');
		var hrReadout = contentEl.querySelector('#zora-da-hour-readout');
		var hrBars = contentEl.querySelector('.zora-da-hours-bars');
		var listWrapEl = contentEl.querySelector('#zora-da-list-wrap');
		var listSlotEl = listWrapEl ? listWrapEl.querySelector('.zora-da-list-slot') : null;

		var refreshAfterQos = function() {
			return Promise.all([safeCall(zrpc.callDevApps(dev.ip || '', dev.mac || '', self._inspAppsRange || 'today')), safeCall(zrpc.callQosList())]).then(function(r) {
				if (r[1] && Array.isArray(r[1].rules)) {
					self.qosRules = r[1].rules;
					self.updateAppsCard();
					if (self.isWidgetVisible('qos')) self.updateQosCard();
				}
				if (self._inspAppsToken === token && document.body.contains(container)) self.renderInspectorApps(container, dev, r[0] || {}, token);
			});
		};

		var bindDrillItems = function(scopeEl) {
			if (!scopeEl) return;
			scopeEl.querySelectorAll('[data-da-drill]').forEach(function(el) {
				bindActivate(el, function(ev) {
					if (ev && ev.target && ev.target.closest && ev.target.closest('.zora-da-row-acts')) return false;
					var appName = el.getAttribute('data-da-drill') || '', appCls = el.getAttribute('data-da-drill-cls') || '';
					if (!appName) return false;
					self.pushInspector({ kind: 'devapp', dev: Object.assign({}, dev, { ip: resolvedIp || dev.ip || '' }), app: appName, appClass: appCls });
				});
			});
		};
		bindDrillItems(contentEl.querySelector('.zora-da-active-strip'));

		var buildAppItemsHtml = function(appsArr, opts) {
			var openSchedApp = self._inspSchedApp || null, hourTotal = (opts && opts.hourTotal) || 0, isHourSlice = !!(opts && opts.isHourSlice);
			return appsArr.map(function(a) {
				var disp = formatAppName(a.name) || a.name, lastStr = isHourSlice ? '' : fmtHHMM(a.last_ts), canAct = !!resolvedIp;
				var isBlk = !!a.blocked && a.rule_id != null, schedObj = isBlk ? parseSchedule(a.schedule, a.schedule_str) : null;
				var isSched = !!schedObj, blkActive = isBlk ? (a.block_active !== false) : false, isEditorOpen = (openSchedApp === a.name) && canAct;
				var rowTone = isBlk ? (blkActive ? ' is-blocked' : ' is-waiting') : '';
				var btnLbl = isBlk ? T('da.unblock') : T('da.block');
				var schedBtnCls = 'zora-da-sched-btn' + (isSched ? (blkActive ? ' is-active' : ' is-waiting') : '') + (isEditorOpen ? ' is-open' : '');
				var schedBtnTitle = !canAct ? T('da.no_ip_block') : (isSched ? (T('da.sched_title') + ' · ' + fmtScheduleRange(schedObj) + ' (' + fmtScheduleDays(schedObj.days) + ')') : T('da.sched_title'));
				var statusBadge = isBlk ? (isSched
					? hBadge((blkActive ? T('da.sched_blocking') : T('da.sched_waiting')) + ' ' + fmtScheduleRange(schedObj), (blkActive ? 'is-danger' : 'is-warn') + ' tabular', { title: fmtScheduleDays(schedObj.days) })
					: hBadge(T('da.blocked'), 'is-danger')) : '';
				var editorHtml = isEditorOpen ? buildSchedEditorHtml({ isBlk: isBlk, isSched: isSched, schedObj: schedObj, panelApp: a.name, saveApp: a.name }) : '';
				var aQ = readAppQuad(a);
				var aUp = Number(a.up_bytes || 0) || (aQ ? (aQ.du + aQ.pu) : 0), aDn = Number(a.dn_bytes || 0) || (aQ ? (aQ.dd + aQ.pd) : 0);
				var aDirHtml = fmtDirCompact(aUp, aDn), aDirTip = fmtDirTip(aUp, aDn, a);
				var tailMeta = '';
				if (isHourSlice) {
					var sv = Number(metric === 'mins' ? a.mins : a.bytes) || 0;
					var rawPct = hourTotal > 0 ? (sv * 100) / hourTotal : 0;
					var pctStr = sv > 0 ? (rawPct < 1 ? '<1%' : (Math.round(rawPct) + '%')) : '0%';
					tailMeta = '<span>·</span><span class="zora-da-share-pct">' + esc(pctStr) + '</span>';
				} else if (lastStr) {
					tailMeta = '<span>·</span><span>' + esc(lastStr) + '</span>';
				}
				return hRow('zora-da-item zora-drawer-card is-interactive', [
					hRow('zora-da-row is-clickable' + rowTone, [
						zicons.appBadgeHTML(a.name, a.class || '', 20, 'is-sm'),
						hRow('zora-da-row-mid', [
							hRow('zora-da-row-top', [
								'<span class="zora-da-row-name">' + esc(disp) + '</span>',
								a.active ? hBadge(T('da.active_badge'), 'is-ok') : '',
								statusBadge,
								(!isBlk && a.global_blocked) ? hBadge(T('da.global_blocked'), 'is-danger') : '',
								(!isBlk && a.dscp) ? hBadge(String(a.dscp).toUpperCase(), dscpPillCls(a.dscp) + ' mono') : ''
							]),
							'<div class="zora-da-row-meta mono tabular"><span>' + fmtBytes(a.bytes || 0) + '</span>' + (aDirHtml ? ('<span>·</span><span class="zora-app-dir"' + (aDirTip ? (' title="' + esc(aDirTip) + '"') : '') + '>' + aDirHtml + '</span>') : '') + '<span>·</span><span>' + esc(fmtMins(a.mins || 0)) + '</span>' + tailMeta + '</div>'
						]),
						hRow('zora-da-row-acts', [
							hBtn(schedBtnCls, SVG_CLOCK, { disabled: !canAct, title: schedBtnTitle, 'aria-label': T('da.sched_title'), 'aria-expanded': isEditorOpen ? 'true' : 'false', 'data-da-sched-toggle': a.name }),
							hBtn('zora-da-act-btn' + (isBlk ? ' is-blocked' : ''), esc(btnLbl), { disabled: !canAct, title: !canAct ? T('da.no_ip_block') : btnLbl, 'data-da-act': isBlk ? 'unblock' : 'block', 'data-da-app': a.name, 'data-da-rid': isBlk ? String(a.rule_id) : null })
						]),
						'<span class="zora-da-chev">' + SVG_CHEVRON_RIGHT + '</span>'
					], { role: 'button', tabindex: '0', 'data-da-drill': a.name, 'data-da-drill-cls': a.class || '' }),
					editorHtml
				]);
			});
		};

		var enrichHourApps = function(hObj) {
			var enriched = asArr(hObj && hObj.apps).map(function(ha) {
				var base = (ha && ha.name && dayAppByName[ha.name]) ? dayAppByName[ha.name] : {};
				return Object.assign({}, base, {
					name: ha.name,
					bytes: Number(ha.bytes) || 0,
					up_bytes: Number(ha.up_bytes) || 0,
					dn_bytes: Number(ha.dn_bytes) || 0,
					dd_bytes: Number(ha.dd_bytes != null ? ha.dd_bytes : (ha.dd || 0)) || 0,
					du_bytes: Number(ha.du_bytes != null ? ha.du_bytes : (ha.du || 0)) || 0,
					pd_bytes: Number(ha.pd_bytes != null ? ha.pd_bytes : (ha.pd || 0)) || 0,
					pu_bytes: Number(ha.pu_bytes != null ? ha.pu_bytes : (ha.pu || 0)) || 0,
					mins: Number(ha.mins) || 0
				});
			});
			enriched.sort(function(a, b) {
				var p = metric === 'mins' ? 'mins' : 'bytes', s = metric === 'mins' ? 'bytes' : 'mins';
				if ((b[p] || 0) !== (a[p] || 0)) return (b[p] || 0) - (a[p] || 0);
				if ((b[s] || 0) !== (a[s] || 0)) return (b[s] || 0) - (a[s] || 0);
				return String(a.name || '').localeCompare(String(b.name || ''));
			});
			var hourTotal = Number(metric === 'mins' ? (hObj && hObj.total_mins) : (hObj && hObj.total_bytes)) || 0;
			if (hourTotal <= 0 && enriched.length) {
				enriched.forEach(function(a) { hourTotal += Number(metric === 'mins' ? a.mins : a.bytes) || 0; });
			}
			return { apps: enriched, total: hourTotal };
		};

		var paintHourAndList = function() {
			var curHr = self._inspAppsHour != null ? String(self._inspAppsHour) : null;
			var hObj = curHr ? hourByKey[curHr] : null;
			if (curHr && !isHourUsable(hObj)) {
				curHr = null; hObj = null; self._inspAppsHour = null;
			}
			var pinnedHr = self._inspAppsPinnedHour != null ? String(self._inspAppsPinnedHour) : curHr;
			var pinObj = pinnedHr ? hourByKey[pinnedHr] : null;
			if (pinnedHr && !isHourUsable(pinObj)) {
				pinnedHr = null; pinObj = null; self._inspAppsPinnedHour = null;
				curHr = null; hObj = null; self._inspAppsHour = null;
			} else if (curHr && self._inspAppsPinnedHour !== curHr) {
				self._inspAppsPinnedHour = curHr;
				pinnedHr = curHr;
				pinObj = hObj;
			}
			if (fullHeadEl) fullHeadEl.classList.toggle('is-dimmed', !!curHr);
			if (hrBars) {
				hrBars.classList.toggle('has-selection', !!curHr);
				hrBars.querySelectorAll('.zora-da-hour-col[data-da-hr]').forEach(function(col) {
					var on = !!(curHr && col.getAttribute('data-da-hr') === curHr);
					col.classList.toggle('is-selected', on);
					col.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
			}
			if (hrReadout) {
				var activeReadout = defaultHourReadout;
				if (curHr && hObj) {
					var hTotCompact = metric === 'mins' ? fmtMins(hObj.total_mins || 0) : fmtBytesCompact(hObj.total_bytes || 0);
					activeReadout = T('da.hour_readout_sel', { span: fmtHourSpan(curHr), total: hTotCompact, n: asArr(hObj.apps).length });
				}
				hrReadout.setAttribute('data-default', activeReadout);
				hrReadout.textContent = activeReadout;
				hrReadout.classList.toggle('is-selected', !!curHr);
			}
			if (!listWrapEl || !listSlotEl) return;

			var existingBar = listWrapEl.querySelector(':scope > .zora-da-scope-sticky');
			if (!pinnedHr || !pinObj) {
				if (existingBar) existingBar.remove();
			} else {
				var pinInfo = enrichHourApps(pinObj);
				var pinMetricDisp = metric === 'mins' ? fmtMins(pinInfo.total) : fmtBytesCompact(pinInfo.total);
				var allKey = 'da.scope_all_' + (range === 'yesterday' ? 'yesterday' : (range === 'week' ? 'week' : 'today'));
				var allFbZh = range === 'yesterday' ? '昨日全部' : (range === 'week' ? '7天全部' : '今日全部');
				var allFbEn = range === 'yesterday' ? 'All Yesterday' : (range === 'week' ? 'All 7d' : 'All Today');
				var allLbl = Tf(allKey, null, allFbZh, allFbEn);
				var allTabInner = '<span>' + esc(allLbl) + '</span><span class="zora-da-scope-cnt mono tabular">' + rawApps.length + '</span>';
				var hrTabInner = '<span class="zora-da-scope-dot"></span><span class="mono tabular">' + esc(fmtHourSpan(pinnedHr)) + '</span><span class="zora-da-scope-cnt mono tabular">' + pinInfo.apps.length + '</span>';
				var clearLbl = Tf('da.scope_clear', null, '清除时段筛选', 'Clear hour filter');
				var isHourActive = !!curHr;
				if (existingBar && existingBar.getAttribute('data-da-pin-hr') === pinnedHr) {
					var bAll = existingBar.querySelector('[data-da-scope="all"]');
					var bHr = existingBar.querySelector('[data-da-scope="hour"]');
					var metaEl = existingBar.querySelector('.zora-da-scope-meta');
					if (bAll) { bAll.classList.toggle('is-active', !isHourActive); bAll.setAttribute('aria-selected', String(!isHourActive)); bAll.innerHTML = allTabInner; }
					if (bHr) { bHr.classList.toggle('is-active', isHourActive); bHr.setAttribute('aria-selected', String(isHourActive)); bHr.innerHTML = hrTabInner; }
					if (metaEl) metaEl.textContent = pinMetricDisp;
				} else {
					if (existingBar) existingBar.remove();
					var barWrap = document.createElement('div');
					barWrap.innerHTML =
						'<div class="zora-da-scope-sticky" data-da-pin-hr="' + esc(pinnedHr) + '">' +
							'<div class="zora-da-scope-tabs" role="tablist">' +
								'<button type="button" class="zora-da-scope-tab' + (!isHourActive ? ' is-active' : '') + '" role="tab" aria-selected="' + String(!isHourActive) + '" data-da-scope="all">' + allTabInner + '</button>' +
								'<button type="button" class="zora-da-scope-tab' + (isHourActive ? ' is-active' : '') + '" role="tab" aria-selected="' + String(isHourActive) + '" data-da-scope="hour">' + hrTabInner + '</button>' +
							'</div>' +
							'<span class="zora-da-scope-meta mono tabular">' + esc(pinMetricDisp) + '</span>' +
							'<button type="button" class="zora-da-scope-close" data-da-clear-hr="1" title="' + esc(clearLbl) + '" aria-label="' + esc(clearLbl) + '">×</button>' +
						'</div>';
					var newBar = barWrap.firstElementChild;
					if (newBar) {
						listWrapEl.insertBefore(newBar, listSlotEl);
						var allBtn = newBar.querySelector('[data-da-scope="all"]');
						var hrBtn = newBar.querySelector('[data-da-scope="hour"]');
						var closeBtn = newBar.querySelector('[data-da-clear-hr]');
						if (allBtn) allBtn.addEventListener('click', function() {
							if (self._inspAppsHour === null) return;
							self._inspAppsHour = null;
							paintHourAndList();
						});
						if (hrBtn) hrBtn.addEventListener('click', function() {
							var pHr = self._inspAppsPinnedHour;
							if (!pHr || self._inspAppsHour === pHr) return;
							self._inspAppsHour = pHr;
							paintHourAndList();
						});
						if (closeBtn) closeBtn.addEventListener('click', function() {
							self._inspAppsHour = null;
							self._inspAppsPinnedHour = null;
							paintHourAndList();
						});
					}
				}
			}

			if (!curHr || !hObj) {
				listSlotEl.innerHTML = rawApps.length ? hRow('zora-da-list', buildAppItemsHtml(rawApps, null)) : hEmpty(T('da.empty'), 'zora-dh-empty');
			} else {
				var curInfo = enrichHourApps(hObj);
				listSlotEl.innerHTML = curInfo.apps.length
					? hRow('zora-da-list', buildAppItemsHtml(curInfo.apps, { isHourSlice: true, hourTotal: curInfo.total }))
					: hEmpty(T('da.hour_empty'), 'zora-dh-empty');
			}

			listSlotEl.querySelectorAll('[data-da-sched-toggle]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev) ev.stopPropagation();
					if (!resolvedIp) return;
					var appName = btn.getAttribute('data-da-sched-toggle') || '';
					self._inspSchedApp = (self._inspSchedApp === appName) ? null : appName;
					paintHourAndList();
				});
			});
			bindSchedEditor(listSlotEl.querySelector('.zora-da-sched-editor'), {
				ip: resolvedIp,
				onCancel: function() { self._inspSchedApp = null; paintHourAndList(); },
				onSaved: function() { self._inspSchedApp = null; },
				onRefresh: refreshAfterQos
			});
			listSlotEl.querySelectorAll('[data-da-act]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev) ev.stopPropagation();
					if (!resolvedIp) return;
					var act = btn.getAttribute('data-da-act'), appName = btn.getAttribute('data-da-app') || '', rid = btn.getAttribute('data-da-rid') || '', disp = formatAppName(appName) || appName;
					btn.disabled = true;
					(act === 'unblock' ? zrpc.callQosDel(rid) : zrpc.callQosAdd(resolvedIp, appName, 'block', '')).then(function() {
						if (self._inspSchedApp === appName) self._inspSchedApp = null;
						toast(T(act === 'unblock' ? 'da.toast_unblocked' : 'da.toast_blocked', { app: disp }), 'ok');
						return refreshAfterQos();
					}).catch(function(err) { btn.disabled = false; toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger'); });
				});
			});
			bindDrillItems(listSlotEl);
		};

		if (hrReadout && hrBars) {
			hrBars.addEventListener('pointerover', function(ev) {
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-da-hour-col') : null;
				if (!col) return;
				hrReadout.textContent = col.getAttribute('data-da-hr-txt') || hrReadout.getAttribute('data-default') || '';
			});
			hrBars.addEventListener('pointerleave', function() {
				hrReadout.textContent = hrReadout.getAttribute('data-default') || '';
			});
			hrBars.querySelectorAll('.zora-da-hour-col.has-val[data-da-hr]').forEach(function(col) {
				bindActivate(col, function() {
					var hrKey = col.getAttribute('data-da-hr');
					if (!hrKey) return false;
					if (self._inspAppsHour === hrKey) {
						self._inspAppsHour = null;
						self._inspAppsPinnedHour = null;
					} else {
						self._inspAppsHour = hrKey;
						self._inspAppsPinnedHour = hrKey;
					}
					paintHourAndList();
				});
			});
		}

		paintHourAndList();
	},

	findDevAppBlockRule: function(ip, appName) {
		var targetIp = String(ip || '').trim(), targetApp = String(appName || '').trim().toLowerCase();
		if (!targetIp || !targetApp) return null;
		var rules = asArr(this.qosRules);
		for (var i = 0; i < rules.length; i++) {
			var r = rules[i];
			if (r && r.action === 'block' && String(r.ip || '').trim() === targetIp && String(r.app || '').trim().toLowerCase() === targetApp) return r;
		}
		return null;
	},

	renderAppInspector: function(entry) {
		var self = this, appName = entry.app || '', appClass = entry.appClass || '', activeTab = entry.tab === 'endpoints' ? 'endpoints' : 'devices', token = this._inspEpToken;
		this._inspAppTab = activeTab; this.activeDrawerIp = null; this.activeDrawerMac = null; this._activeInspDev = null;
		var dispTitle = formatAppName(appName) || appName, cachedApp = null, statsApps = asArr(this.appStats && this.appStats.apps);
		for (var i = 0; i < statsApps.length; i++) { if (statsApps[i] && statsApps[i].name === appName) { cachedApp = statsApps[i]; break; } }
		if (!appClass && cachedApp && cachedApp.class) appClass = cachedApp.class;

		dom.byId('zora-insp-name').textContent = dispTitle;
		var initMeta = [];
		if (appClass) initMeta.push(appClass);
		if (cachedApp && cachedApp.bytes) initMeta.push(fmtBytes(cachedApp.bytes));
		dom.byId('zora-insp-meta').textContent = initMeta.length ? initMeta.join(' · ') : T('common.loading');
		this.renderInspectorAppIconBtn(appName, appClass, null);

		var body = dom.byId('zora-insp-body');
		body.innerHTML =
			hRow('seg-control zora-insp-tabs', [
				hBtn('seg-btn' + (activeTab === 'devices' ? ' is-active' : ''), esc(T('ep.tab_devices')), { role: 'tab', 'aria-selected': String(activeTab === 'devices'), 'data-app-insp-tab': 'devices', id: 'zora-app-tab-devices' }),
				hBtn('seg-btn' + (activeTab === 'endpoints' ? ' is-active' : ''), esc(T('ep.tab_endpoints')), { role: 'tab', 'aria-selected': String(activeTab === 'endpoints'), 'data-app-insp-tab': 'endpoints', id: 'zora-app-tab-endpoints' })
			], { role: 'tablist' }) +
			hRow('zora-insp-pane' + (activeTab === 'devices' ? '' : ' is-hidden'), hSkel([74, 52, 66]), { id: 'zora-app-pane-devices' }) +
			hRow('zora-insp-pane' + (activeTab === 'endpoints' ? '' : ' is-hidden'), hSkel([82, 60]), { id: 'zora-app-pane-endpoints' });

		var paneDevs = dom.byId('zora-app-pane-devices'), paneEp = dom.byId('zora-app-pane-endpoints');
		body.querySelectorAll('[data-app-insp-tab]').forEach(function(b) {
			b.addEventListener('click', function() {
				var tab = b.getAttribute('data-app-insp-tab');
				self._inspAppTab = tab; entry.tab = tab;
				body.querySelectorAll('[data-app-insp-tab]').forEach(function(x) {
					var on = x.getAttribute('data-app-insp-tab') === tab;
					x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on));
				});
				if (paneDevs) paneDevs.classList.toggle('is-hidden', tab !== 'devices');
				if (paneEp) paneEp.classList.toggle('is-hidden', tab !== 'endpoints');
			});
		});

		var loadData = function(silent) {
			self._inspEpBusy = true;
			zrpc.callAppEndpoints(appName, '', '').then(function(res) {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (!document.body.contains(body)) return;
				if (silent && self.drawerEl && self.drawerEl.querySelector('.zora-ep-row:hover, .zora-app-dev-card:hover')) return;
				var drawerSc = self.drawerEl ? self.drawerEl.scrollTop : 0, bodySc = body.scrollTop;
				res = res || {};
				var resolvedApp = res.app || appName, resolvedCls = res.app_class || appClass || '';
				entry.appClass = resolvedCls;
				if (resolvedCls !== appClass) { appClass = resolvedCls; self.renderInspectorAppIconBtn(resolvedApp, resolvedCls, null); }
				var devs = asArr(res.devices), eps = asArr(res.endpoints), totalBytes = Number(res.total_bytes || 0);
				if (totalBytes === 0 && devs.length) devs.forEach(function(d) { totalBytes += Number(d.bytes || 0); });
				if (totalBytes === 0 && cachedApp && cachedApp.bytes) totalBytes = Number(cachedApp.bytes || 0);
				var dirB = Number(res.direct_bytes || 0), prxB = Number(res.proxy_bytes || 0), metaParts = [];
				var totUp = Number(res.total_up_bytes != null ? res.total_up_bytes : (res.up_bytes || 0)) || 0;
				var totDn = Number(res.total_dn_bytes != null ? res.total_dn_bytes : (res.dn_bytes || 0)) || 0;
				if (totUp + totDn <= 0 && devs.length) devs.forEach(function(d) { totUp += Number(d.up_bytes || 0); totDn += Number(d.dn_bytes || 0); });
				if (totUp + totDn <= 0 && cachedApp) { totUp = Number(cachedApp.up_bytes || 0); totDn = Number(cachedApp.dn_bytes || 0); }
				var appUpBps = Number(res.up_bps || 0), appDnBps = Number(res.dn_bps || 0);
				if (appUpBps + appDnBps <= 0 && devs.length) devs.forEach(function(d) { appUpBps += Number(d.up_bps || 0); appDnBps += Number(d.dn_bps || 0); });
				if (appUpBps + appDnBps <= 0 && eps.length) eps.forEach(function(ep) { appUpBps += Number(ep.up_bps || 0); appDnBps += Number(ep.dn_bps || 0); });
				if (resolvedCls) metaParts.push(resolvedCls);
				metaParts.push(fmtBytes(totalBytes));
				if (dirB > 0 || prxB > 0) metaParts.push(T('ep.direct') + ' ' + fmtBytes(dirB) + ' / ' + T('ep.proxy') + ' ' + fmtBytes(prxB));
				metaParts.push(T('apps.dev_count', { n: devs.length }));
				setInspMetaWithRate(metaParts, appUpBps, appDnBps, fmtDirTip(totUp, totDn, res));
				setTextIf(dom.byId('zora-app-tab-devices'), T('ep.tab_devices') + (devs.length ? (' (' + devs.length + ')') : ''));
				setTextIf(dom.byId('zora-app-tab-endpoints'), T('ep.tab_endpoints') + (eps.length ? (' (' + eps.length + ')') : ''));

				if (paneDevs) {
					if (!devs.length) {
						paneDevs.innerHTML = hEmpty(T('ep.dev_list_empty'), 'zora-dh-empty');
					} else {
						var sumDevBytes = 0;
						devs.forEach(function(d) { sumDevBytes += Number(d.bytes || 0); });
						var denom = Math.max(1, sumDevBytes || totalBytes || 1), maxDevB = Math.max(1, Number(devs[0].bytes || 0)), honkOnApp = self.isHonkRunning();
						paneDevs.innerHTML = hRow('zora-app-dev-list', devs.map(function(d, idx) {
							var info = self.devInfoFor(d), dn = zrpc.stripEmoji(info.name || d.name) || d.ip || d.mac || '-';
							var bytesVal = Number(d.bytes || 0);
							var fillPct = bytesVal > 0 ? Math.max(8, Math.min(100, Math.round(Math.pow(bytesVal / maxDevB, 0.45) * 100))) : 0;
							var share = Math.round((bytesVal * 100) / denom);
							var epCnt = Number(d.endpoints_count || 0), lastStr = fmtHHMM(d.last_ts), subParts = [];
							var dQ = readAppQuad(d);
							var dUp = Number(d.up_bytes || 0) || (dQ ? (dQ.du + dQ.pu) : 0), dDn = Number(d.dn_bytes || 0) || (dQ ? (dQ.dd + dQ.pd) : 0);
							var dDirTip = fmtDirTip(dUp, dDn, d), dTipAttr = dDirTip ? (' data-tip="' + esc(dDirTip) + '"') : '';
							var dLiveHtml = buildLiveRatePillHtml(d.up_bps, d.dn_bps), dHasLive = !!dLiveHtml;
							if (d.ip && dn !== d.ip) subParts.push(d.ip);
							if (epCnt > 0) subParts.push(T('ep.ep_count', { n: epCnt }));
							if (lastStr) subParts.push(lastStr);
							var subLineTxt = subParts.length ? subParts.join(' · ') : (d.ip || d.mac || '—');
							var barHtml = '';
							if (dQ && (dQ.dd + dQ.du + dQ.pd + dQ.pu) > 0) {
								var qSum = dQ.dd + dQ.du + (honkOnApp ? (dQ.pd + dQ.pu) : 0);
								var mkQSeg = function(cls, v) { return (qSum > 0 && v > 0) ? ('<span class="' + cls + '" style="width:' + (v * 100 / qSum).toFixed(2) + '%"></span>') : ''; };
								barHtml = '<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + mkQSeg('seg-dd', dQ.dd) + mkQSeg('seg-du', dQ.du) + (honkOnApp ? (mkQSeg('seg-pd', dQ.pd) + mkQSeg('seg-pu', dQ.pu)) : '') + '</div></div>';
							} else {
								barHtml = buildAppBarHtml(fillPct, dUp, dDn, 'var(--accent)', d);
							}
							var metaHtml = '';
							if (dQ && (dQ.dd + dQ.du + dQ.pd + dQ.pu) > 0) {
								var dirTot = dQ.dd + dQ.du, prxTot = honkOnApp ? (dQ.pd + dQ.pu) : 0;
								metaHtml = '<div class="ztd-dev-meta tabular"' + dTipAttr + '>' +
									(dirTot > 0 ? '<span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(dirTot) + '</strong></span>' : '') +
									(prxTot > 0 ? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(prxTot) + '</strong></span>' : '') +
									(dUp + dDn > 0 ? '<span class="cbd-io mono">↓ ' + esc(fmtBytesCompact(dDn)) + ' · ↑ ' + esc(fmtBytesCompact(dUp)) + '</span>' : '') +
									'</div>';
							} else if (dUp + dDn > 0) {
								metaHtml = '<div class="ztd-dev-meta mono tabular"' + dTipAttr + '><span>↓ ' + esc(fmtBytesCompact(dDn)) + ' · ↑ ' + esc(fmtBytesCompact(dUp)) + '</span></div>';
							} else {
								metaHtml = '<div class="ztd-dev-meta mono tabular"><span>—</span></div>';
							}
							return hRow('ztd-dev-row zora-app-dev-card zora-drawer-card is-interactive', [
								hRow('ztd-dev-top', [
									zicons.deviceBadgeHTML(info, 28),
									'<div class="ztd-dev-id"><div class="ztd-dev-name-row">' + ((d.active || dHasLive) ? '<span class="zora-ep-live-dot" title="' + esc(T('ep.live')) + '"></span>' : '') + '<span class="ztd-dev-name">' + esc(dn) + '</span>' + ingressTagHtml(info) + '</div><span class="ztd-dev-ip mono tabular">' + esc(subLineTxt) + '</span></div>',
									dHasLive ? dLiveHtml : '<span class="badge-pill is-accent tabular">' + share + '%</span>',
									'<strong class="ztd-dev-total tabular"' + dTipAttr + '>' + fmtBytes(bytesVal) + '</strong>',
									'<span class="zora-app-chev">' + SVG_CHEVRON_RIGHT + '</span>'
								]),
								barHtml,
								metaHtml
							], { role: 'button', tabindex: '0', 'data-app-dev-idx': idx });
						}));
						paneDevs.querySelectorAll('[data-app-dev-idx]').forEach(function(card) {
							bindActivate(card, function() {
								var d = devs[Number(card.getAttribute('data-app-dev-idx'))];
								if (!d) return;
								var info = self.devInfoFor(d), dn = zrpc.stripEmoji(info.name || d.name) || d.ip || d.mac || '';
								var devObj = self.findDevice(d.ip, d.mac, { ip: d.ip || '', mac: d.mac || '', name: dn, vendor: info.vendor || '', ingress: info.ingress || '', ingress_tag: info.ingress_tag || '' });
								if (devObj) self.pushInspector({ kind: 'devapp', dev: devObj, app: resolvedApp, appClass: resolvedCls });
							});
						});
					}
				}
				if (paneEp) self.renderEndpointsSection(paneEp, res, { mode: 'app', app: resolvedApp, onRefresh: function() { loadData(false); } });
				if (silent) { body.scrollTop = bodySc; if (self.drawerEl) self.drawerEl.scrollTop = drawerSc; }
			}).catch(function() {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (silent || !document.body.contains(body)) return;
				var errHtml = hEmpty(T('ep.load_failed'), 'zora-dh-empty');
				if (paneDevs) paneDevs.innerHTML = errHtml;
				if (paneEp) paneEp.innerHTML = errHtml;
			});
		};
		this._inspEpRefresh = function() { loadData(true); };
		loadData(false);
	},

	renderDevAppInspector: function(entry) {
		var self = this, dev = entry.dev || {}, appName = entry.app || '', appClass = entry.appClass || '', token = this._inspEpToken;
		this._inspDevAppSchedOpen = false; this.activeDrawerIp = dev.ip || ''; this.activeDrawerMac = dev.mac || ''; this._activeInspDev = dev;
		var devInfo = this.devInfoFor(dev), devTitle = zrpc.stripEmoji(devInfo.name || dev.name) || dev.ip || dev.mac || '-', dispApp = formatAppName(appName) || appName;
		var prevEntry = (this._inspStack && this._inspStack.length > 1) ? this._inspStack[this._inspStack.length - 2] : null;
		var showDevShortcut = !!(prevEntry && prevEntry.kind === 'app');

		dom.byId('zora-insp-name').textContent = dispApp;
		dom.byId('zora-insp-meta').textContent = devTitle + (dev.ip ? (' · ' + dev.ip) : '');
		this.renderInspectorAppIconBtn(appName, appClass, devInfo);

		var body = dom.byId('zora-insp-body');
		body.innerHTML =
			hRow('zora-ep-kpis tabular', [
				['ep.total', 'zora-devapp-tot', true], ['ep.direct', 'zora-devapp-dir', false], ['ep.proxy', 'zora-devapp-prx', false], ['ep.count', 'zora-devapp-cnt', false]
			].map(function(k) {
				return '<div class="zora-ep-kpi"><span class="zora-ep-kpi-lbl">' + esc(T(k[0])) + '</span><strong class="mono" id="' + k[1] + '">-</strong>' + (k[2] ? '<span class="zora-ep-kpi-sub zora-app-dir mono tabular" id="zora-devapp-dirsplit" style="display:none"></span>' : '') + '</div>';
			}), { id: 'zora-devapp-kpis' }) +
			'<div id="zora-devapp-actbar"></div>' +
			'<div id="zora-devapp-endpoints">' + hSkel([78, 58, 68]) + '</div>';

		var resolvedIp = dev.ip || '', resolvedApp = appName, actBarEl = dom.byId('zora-devapp-actbar'), epBox = dom.byId('zora-devapp-endpoints'), loadData = null;

		var renderActBar = function() {
			if (!actBarEl || !document.body.contains(actBarEl)) return;
			var rule = self.findDevAppBlockRule(resolvedIp, resolvedApp), canAct = !!resolvedIp;
			var isBlk = !!(rule && rule.id != null), schedObj = isBlk ? parseSchedule(rule.schedule, rule.schedule_str) : null;
			var isSched = !!schedObj, blkActive = isBlk ? (rule.block_active !== false) : false, isEditorOpen = !!self._inspDevAppSchedOpen && canAct;
			var btnLbl = isBlk ? T('da.unblock') : T('da.block');
			var schedBtnCls = 'zora-da-sched-btn' + (isSched ? (blkActive ? ' is-active' : ' is-waiting') : '') + (isEditorOpen ? ' is-open' : '');
			var schedBtnTitle = !canAct ? T('da.no_ip_block') : (isSched ? (T('da.sched_title') + ' · ' + fmtScheduleRange(schedObj) + ' (' + fmtScheduleDays(schedObj.days) + ')') : T('da.sched_title'));
			var statusHtml = buildBlockStatusBadge(isBlk, isSched, blkActive, schedObj);
			var editorHtml = isEditorOpen ? buildSchedEditorHtml({ isBlk: isBlk, isSched: isSched, schedObj: schedObj, extraCls: 'zora-ep-sched-box' }) : '';

			actBarEl.innerHTML = hRow('zora-ep-toolbar', [
				hRow('zora-ep-toolbar-left', [
					hBtn('zora-da-act-btn' + (isBlk ? ' is-blocked' : ''), esc(btnLbl), { disabled: !canAct, title: !canAct ? T('da.no_ip_block') : btnLbl, id: 'zora-devapp-blk-btn' }),
					hBtn(schedBtnCls, SVG_CLOCK, { disabled: !canAct, title: schedBtnTitle, 'aria-label': T('da.sched_title'), 'aria-expanded': String(isEditorOpen), id: 'zora-devapp-sched-btn' }),
					statusHtml
				]),
				hRow('zora-ep-toolbar-right', [
					showDevShortcut ? hBtn('zora-ep-dev-link', esc(T('ep.dev_detail')) + ' ' + SVG_CHEVRON_RIGHT, { id: 'zora-devapp-dev-link' }) : '',
					hBtn('zora-ep-refresh-btn', SVG_REFRESH, { id: 'zora-devapp-refresh-btn', title: T('common.refresh'), 'aria-label': T('common.refresh') })
				])
			]) + editorHtml;

			var refreshRules = function() {
				return safeCall(zrpc.callQosList()).then(function(qr) {
					if (qr && Array.isArray(qr.rules)) {
						self.qosRules = qr.rules;
						self.updateAppsCard();
						if (self.isWidgetVisible('qos')) self.updateQosCard();
					}
					if (self._inspEpToken === token) renderActBar();
				});
			};
			var blkBtn = dom.byId('zora-devapp-blk-btn');
			if (blkBtn) blkBtn.addEventListener('click', function() {
				if (!resolvedIp) return;
				blkBtn.disabled = true;
				(isBlk ? zrpc.callQosDel(String(rule.id)) : zrpc.callQosAdd(resolvedIp, resolvedApp, 'block', '')).then(function() {
					self._inspDevAppSchedOpen = false;
					toast(T(isBlk ? 'da.toast_unblocked' : 'da.toast_blocked', { app: dispApp }), 'ok');
					return refreshRules();
				}).catch(function(err) { blkBtn.disabled = false; toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger'); });
			});
			var schedBtn = dom.byId('zora-devapp-sched-btn');
			if (schedBtn) schedBtn.addEventListener('click', function() { if (!resolvedIp) return; self._inspDevAppSchedOpen = !self._inspDevAppSchedOpen; renderActBar(); });
			var devLink = dom.byId('zora-devapp-dev-link');
			if (devLink) devLink.addEventListener('click', function() { self.pushInspector({ kind: 'device', dev: self.findDevice(resolvedIp, dev.mac, dev) || dev, focusLimits: false, initialTab: 'overview' }); });
			var refBtn = dom.byId('zora-devapp-refresh-btn');
			if (refBtn && loadData) refBtn.addEventListener('click', function() {
				refBtn.classList.add('is-spinning');
				loadData(function() { if (refBtn && document.body.contains(refBtn)) refBtn.classList.remove('is-spinning'); });
			});
			bindSchedEditor(actBarEl.querySelector('.zora-da-sched-editor'), {
				getIp: function() { return resolvedIp; },
				getApp: function() { return resolvedApp; },
				onCancel: function() { self._inspDevAppSchedOpen = false; renderActBar(); },
				onSaved: function() { self._inspDevAppSchedOpen = false; },
				onRefresh: refreshRules
			});
		};

		loadData = function(doneCb, silent) {
			self._inspEpBusy = true;
			zrpc.callAppEndpoints(appName, dev.ip || '', dev.mac || '').then(function(res) {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (!document.body.contains(body)) return;
				if (silent && self.drawerEl && self.drawerEl.querySelector('.zora-ep-row:hover, .zora-app-dev-card:hover')) {
					if (typeof doneCb === 'function') doneCb();
					return;
				}
				var drawerSc = self.drawerEl ? self.drawerEl.scrollTop : 0, bodySc = body.scrollTop;
				res = res || {};
				var prevIp = resolvedIp;
				resolvedApp = res.app || appName;
				if (res.ip) resolvedIp = res.ip;
				var resolvedCls = res.app_class || appClass || '';
				if (resolvedCls !== appClass) { appClass = resolvedCls; entry.appClass = resolvedCls; self.renderInspectorAppIconBtn(resolvedApp, resolvedCls, devInfo); }
				var eps = asArr(res.endpoints), totB = Number(res.total_bytes || 0), dirB = Number(res.direct_bytes || 0), prxB = Number(res.proxy_bytes || 0);
				var totUp = Number(res.total_up_bytes != null ? res.total_up_bytes : (res.up_bytes || 0)) || 0;
				var totDn = Number(res.total_dn_bytes != null ? res.total_dn_bytes : (res.dn_bytes || 0)) || 0;
				if (totUp + totDn <= 0 && eps.length) eps.forEach(function(ep) { totUp += Number(ep.up_bytes || 0); totDn += Number(ep.dn_bytes || 0); });
				var daUpBps = Number(res.up_bps || 0), daDnBps = Number(res.dn_bps || 0);
				if (daUpBps + daDnBps <= 0 && eps.length) eps.forEach(function(ep) { daUpBps += Number(ep.up_bps || 0); daDnBps += Number(ep.dn_bps || 0); });
				var mParts = [devTitle];
				if (resolvedIp) mParts.push(resolvedIp);
				if (totB > 0) mParts.push(fmtBytes(totB));
				setInspMetaWithRate(mParts, daUpBps, daDnBps, fmtDirTip(totUp, totDn, res));
				setTextIf(dom.byId('zora-devapp-tot'), fmtBytes(totB));
				setTextIf(dom.byId('zora-devapp-dir'), fmtBytes(dirB));
				setTextIf(dom.byId('zora-devapp-prx'), fmtBytes(prxB));
				setTextIf(dom.byId('zora-devapp-cnt'), String(eps.length));
				var dirSplitEl = dom.byId('zora-devapp-dirsplit');
				if (dirSplitEl) {
					if (totUp + totDn > 0) {
						setStyleIf(dirSplitEl, 'display', '');
						setTitleIf(dirSplitEl, fmtDirTip(totUp, totDn, res));
						dirSplitEl.innerHTML = fmtDirCompact(totUp, totDn);
					} else {
						setStyleIf(dirSplitEl, 'display', 'none');
						setTitleIf(dirSplitEl, '');
						dirSplitEl.innerHTML = '';
					}
				}
				if (!silent || (resolvedIp !== prevIp && !self._inspDevAppSchedOpen)) renderActBar();
				if (epBox) self.renderEndpointsSection(epBox, res, { mode: 'devapp', app: resolvedApp, onRefresh: function() { loadData(null, false); } });
				if (silent) { body.scrollTop = bodySc; if (self.drawerEl) self.drawerEl.scrollTop = drawerSc; }
				if (typeof doneCb === 'function') doneCb();
			}).catch(function() {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (!silent && document.body.contains(body) && epBox) epBox.innerHTML = hEmpty(T('ep.load_failed'), 'zora-dh-empty');
				if (typeof doneCb === 'function') doneCb();
			});
		};
		this._inspEpRefresh = function() { loadData(null, true); };
		renderActBar();
		loadData(null, false);
	},

	renderEndpointsSection: function(container, res, opts) {
		if (!container) return;
		var self = this; opts = opts || {};
		var refWasOpen = !!(container.querySelector('.zora-ep-ref[open]'));
		var mode = opts.mode || 'devapp', curApp = (res && res.app) || opts.app || '';
		var endpoints = asArr(res && res.endpoints), sigs = asArr(res && res.sigs), learnedIps = asArr(res && res.learned_ips);
		var ipGeos = (res && res.ip_geos && typeof res.ip_geos === 'object') ? res.ip_geos : {};
		var geoOf = function(ip) {
			if (!ip || typeof ip !== 'string' || !Object.prototype.hasOwnProperty.call(ipGeos, ip)) return '';
			var raw = String(ipGeos[ip] || '').trim();
			return raw ? fmtGeoFlag(raw, '') : '';
		};
		var geoHtmlOf = function(ip) {
			if (!ip || typeof ip !== 'string' || !Object.prototype.hasOwnProperty.call(ipGeos, ip)) return '';
			var raw = String(ipGeos[ip] || '').trim();
			return raw ? fmtGeoHtml(raw, '') : '';
		};
		var sortMode = (self._inspEpSort === 'bytes' || self._inspEpSort === 'time') ? self._inspEpSort : 'active';
		var rateOf = function(x) { return (Number(x && x.up_bps) || 0) + (Number(x && x.dn_bps) || 0); };
		var sorted = endpoints.slice().sort(function(a, b) {
			var ra = rateOf(a), rb = rateOf(b);
			var ba = Number(a && a.bytes) || 0, bb = Number(b && b.bytes) || 0;
			var ta = Number(a && a.last_ts) || 0, tb = Number(b && b.last_ts) || 0;
			if (sortMode === 'bytes') {
				if (bb !== ba) return bb - ba;
				if (rb !== ra) return rb - ra;
				return tb - ta;
			}
			if (sortMode === 'time') {
				if (tb !== ta) return tb - ta;
				if (rb !== ra) return rb - ra;
				return bb - ba;
			}
			if (rb !== ra) return rb - ra;
			var aa = (a && a.active) ? 1 : 0, ab = (b && b.active) ? 1 : 0;
			if (ab !== aa) return ab - aa;
			if (bb !== ba) return bb - ba;
			return tb - ta;
		});
		var activeCnt = 0;
		for (var ei = 0; ei < sorted.length; ei++) {
			if ((sorted[ei] && sorted[ei].active) || rateOf(sorted[ei]) > 0) activeCnt++;
		}
		var en = isEn();
		var sortSummary = sorted.length + (en ? ' targets' : ' 个目标') + (activeCnt ? (' · ' + activeCnt + (en ? ' active' : ' 活跃')) : '');
		var sortOpts = [
			{ k: 'active', l: Ltxt('活跃', 'Active') },
			{ k: 'bytes', l: Ltxt('流量', 'Size') },
			{ k: 'time', l: Ltxt('时间', 'Recent') }
		];
		var sortBarHtml = sorted.length ? hRow('zora-ep-sortbar', [
			'<span class="zora-ep-sort-sum tabular">' + esc(sortSummary) + '</span>',
			hRow('seg-control zora-mini-seg', sortOpts.map(function(o) {
				var on = sortMode === o.k;
				return hBtn('seg-btn' + (on ? ' is-active' : ''), esc(o.l), { role: 'tab', 'aria-selected': String(on), 'data-ep-sort': o.k });
			}), { role: 'tablist' })
		]) : '';
		var listHtml = !sorted.length ? hEmpty(T('ep.empty'), 'zora-dh-empty') : hRow('zora-ep-list', sorted.map(function(ep) {
			var host = String(ep.host || '').trim(), primary = host || String(ep.key || '').trim() || '-', rawIps = asArr(ep.ips);
			var dispIps = host ? rawIps.filter(Boolean) : rawIps.filter(function(ip) { return ip && ip !== primary; });
			var dB = Number(ep.direct_bytes || 0), pB = Number(ep.proxy_bytes || 0), outTip = ep.outbound ? String(ep.outbound) : '';
			var modePill = (dB > 0 && pB === 0) ? ('<span class="zora-ep-mode is-direct">' + esc(T('ep.direct')) + '</span>')
				: ((pB > 0 && dB === 0) ? ('<span class="zora-ep-mode is-proxy"' + (outTip ? (' title="' + esc(outTip) + '"') : '') + '>' + esc(T('ep.proxy')) + '</span>')
				: ((dB > 0 && pB > 0) ? ('<span class="zora-ep-mode is-mix"' + (outTip ? (' title="' + esc(outTip) + '"') : '') + '>' + esc(T('ep.mix')) + '</span>') : ''));
			var mkIpChip = function(ip) {
				var g = geoOf(ip), gHtml = geoHtmlOf(ip);
				var body = esc(ip) + (gHtml ? ('<span class="zora-muted-note" style="margin-left:4px;font-family:var(--font-sans);font-size:inherit;">' + gHtml + '</span>') : '');
				var tip = g ? (ip + ' · ' + g + ' (' + T('ep.copy') + ')') : T('ep.copy');
				return hBtn('zora-ep-ip-chip mono', body, { 'data-ep-copy': ip, title: tip });
			};
			var epKey = String(ep.key || '').trim();
			var epExpandKey = (curApp || '') + '|' + (host || epKey || primary);
			var ipsHtml = '';
			if (dispIps.length) {
				var headIps = dispIps.slice(0, 1), tailIps = dispIps.slice(1);
				var isExpIps = !!(self._inspEpExpanded && self._inspEpExpanded[epExpandKey]);
				ipsHtml = hRow('zora-ep-ips', [
					headIps.map(mkIpChip).join(''),
					tailIps.length ? (
						'<span class="zora-ep-ips-extra"' + (isExpIps ? '' : ' hidden') + '>' + tailIps.map(mkIpChip).join('') + '</span>' +
						hBtn('zora-ep-more-btn mono' + (isExpIps ? ' is-open' : ''), esc(isExpIps ? Ltxt('收起', 'Collapse') : ('+' + tailIps.length + ' IP')), { 'data-ep-expand-ips': epExpandKey, 'data-ep-tail-cnt': String(tailIps.length), 'aria-expanded': String(isExpIps) })
					) : ''
				]);
			}
			var metaItems = [], hits = Number(ep.hits || 0), tStr = fmtHHMMSS(ep.last_ts);
			if (hits > 0) metaItems.push(T('ep.hits', { n: hits }));
			if (tStr) metaItems.push(tStr);
			if (mode === 'app' && Number(ep.dev_count || 0) > 1) metaItems.push(T('apps.dev_count', { n: Number(ep.dev_count) }));
			var epQ = readAppQuad(ep);
			var epUp = Number(ep.up_bytes || 0) || (epQ ? (epQ.du + epQ.pu) : 0), epDn = Number(ep.dn_bytes || 0) || (epQ ? (epQ.dd + epQ.pd) : 0);
			var epLiveHtml = buildLiveRatePillHtml(ep.up_bps, ep.dn_bps), epHasLive = !!epLiveHtml;
			var epDirTip = fmtDirTip(epUp, epDn, ep), epTipAttr = epDirTip ? (' data-tip="' + esc(epDirTip) + '"') : '';
			var epDirText = (epUp + epDn > 0) ? ('&darr;&nbsp;' + esc(fmtBytesCompact(epDn)) + ' &uarr;&nbsp;' + esc(fmtBytesCompact(epUp))) : '';
			var epSubParts = [];
			if (epHasLive) {
				var totFrag = '<span class="zora-ep-tot tabular"' + epTipAttr + '>' + esc(fmtBytes(ep.bytes || 0)) + '</span>';
				if (epDirText) totFrag += ' <span class="zora-ep-dir-muted tabular"' + epTipAttr + '>(' + epDirText + ')</span>';
				epSubParts.push('<span class="zora-ep-tot-grp">' + totFrag + '</span>');
			} else if (epDirText) {
				epSubParts.push('<span class="zora-ep-dir-muted tabular"' + epTipAttr + '>' + epDirText + '</span>');
			}
			if (metaItems.length) epSubParts.push('<span>' + esc(metaItems.join(' · ')) + '</span>');
			var epSubBody = epSubParts.join('<span class="zora-dir-sep">&middot;</span>');
			var epSubHtml = epSubBody ? ('<div class="zora-ep-sub mono tabular">' + epSubBody + '</div>') : '';
			var copyTarget = host || rawIps[0] || primary, canDomAct = isDomainHost(host), primaryVal = (primary && primary !== '-') ? primary : '';
			var epHost = canDomAct ? host : '', epIp = rawIps[0] || (!canDomAct ? primaryVal : ''), canClassify = !!(canDomAct || rawIps.length > 0 || primaryVal);
			var isUnclassified = !curApp || curApp === '未识别' || curApp === 'Unclassified';
			var clsLbl = isUnclassified ? Ltxt('归类', 'Classify') : Ltxt('改归类', 'Reassign');
			var clsTip = isUnclassified ? Ltxt('手动标记所属应用（最高优先级）', 'Classify domain/IP to an app (highest priority)') : Ltxt('重新指定所属应用（最高优先级覆盖）', 'Reassign to another app (highest-priority override)');
			var actsHtml = hRow('zora-ep-acts', [
				canDomAct ? (hBtn('zora-ep-act-btn is-danger', esc(T('ep.block')), { 'data-ep-block': host, title: T('ep.block') + ' ' + host }) + hBtn('zora-ep-act-btn is-ok', esc(T('ep.allow')), { 'data-ep-allow': host, title: T('dom.allow_title', { domain: host }) })) : '',
				canClassify ? hBtn('zora-ep-act-btn zora-ep-cls-btn' + (isUnclassified ? '' : ' is-reassign'), esc(clsLbl), { 'data-ep-classify': '1', 'data-ep-host': epHost, 'data-ep-ip': epIp, title: clsTip }) : ''
			]);
			var epTopRightHtml = hRow('zora-ep-top-r', epHasLive
				? [epLiveHtml, modePill]
				: [modePill, '<span class="zora-ep-bytes mono tabular"' + epTipAttr + '>' + esc(fmtBytes(ep.bytes || 0)) + '</span>']);
			var primaryGeo = !isDomainHost(primary) ? (geoOf(primary) || geoOf(epKey)) : '';
			var primaryGeoHtml = !isDomainHost(primary) ? (geoHtmlOf(primary) || geoHtmlOf(epKey)) : '';
			return hRow('zora-ep-row', [
				hRow('zora-ep-top', [
					(ep.active || epHasLive) ? '<span class="zora-ep-live-dot" title="' + esc(T('ep.live')) + '"></span>' : '',
					'<div class="zora-ep-target-wrap"><span class="zora-ep-target mono" title="' + esc(primary + (primaryGeo ? (' · ' + primaryGeo) : '')) + '">' + esc(primary) + '</span>' + (primaryGeoHtml ? ('<span class="zora-muted-note" style="font-size:var(--fs-xs);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px;" title="' + esc(primaryGeo) + '">' + primaryGeoHtml + '</span>') : '') + hBtn('zora-ep-copy-inline', SVG_COPY, { 'data-ep-copy': copyTarget, title: T('ep.copy'), 'aria-label': T('ep.copy') }) + '</div>',
					epTopRightHtml
				]),
				hRow('zora-ep-bot', [hRow('zora-ep-meta-wrap', [ipsHtml, epSubHtml]), actsHtml])
			]);
		}));

		var mkRefGrp = function(lblKey, arr, withGeo) {
			return arr.length ? hRow('zora-ep-ref-grp', ['<div class="zora-ep-ref-lbl">' + esc(T(lblKey)) + '</div>', hRow('zora-ep-ref-chips', arr.map(function(s) {
				var g = withGeo ? geoOf(s) : '', gHtml = withGeo ? geoHtmlOf(s) : '';
				var body = esc(s) + (gHtml ? ('<span class="zora-muted-note" style="margin-left:4px;font-family:var(--font-sans);font-size:inherit;">' + gHtml + '</span>') : '');
				var tip = g ? (s + ' · ' + g + ' (' + T('ep.copy') + ')') : T('ep.copy');
				return hBtn('zora-ep-ref-chip mono', body, { 'data-ep-copy': s, title: tip });
			}))]) : '';
		};
		var refHtml = (sigs.length || learnedIps.length)
			? ('<details class="zora-ep-ref"' + (refWasOpen ? ' open' : '') + '><summary class="zora-ep-ref-sum"><span>' + esc(T('ep.ref_title')) + '</span><span class="zora-ep-ref-cnt mono tabular">(' + esc(sigs.length + ' · ' + learnedIps.length) + ')</span><span class="zora-ep-ref-chev">' + SVG_CHEVRON_RIGHT + '</span></summary>' + hRow('zora-ep-ref-body', [mkRefGrp('ep.ref_sigs', sigs, false), mkRefGrp('ep.ref_ips', learnedIps, true)]) + '</details>') : '';
		container.innerHTML = sortBarHtml + listHtml + refHtml;

		container.querySelectorAll('[data-ep-sort]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var k = btn.getAttribute('data-ep-sort');
				if ((k !== 'active' && k !== 'bytes' && k !== 'time') || k === self._inspEpSort) return;
				self._inspEpSort = k;
				try { localStorage.setItem('zora_ep_sort', k); } catch (_) {}
				var scrollEl = self.drawerEl, prevTop = scrollEl ? scrollEl.scrollTop : 0;
				self.renderEndpointsSection(container, res, opts);
				if (scrollEl) scrollEl.scrollTop = prevTop;
			});
		});
		container.querySelectorAll('[data-ep-classify]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				if (!self.zwidgets || typeof self.zwidgets.openClassifyModal !== 'function') return;
				var epDom = btn.getAttribute('data-ep-host') || '', ip = btn.getAttribute('data-ep-ip') || '';
				if (!epDom && !ip) return;
				self.zwidgets.openClassifyModal({ domain: epDom, dst_ip: ip, network: 'tcp', dst_port: '' }, { currentApp: curApp, keepInspector: true, onSaved: function() { if (opts && typeof opts.onRefresh === 'function') opts.onRefresh(); } });
			});
		});
		container.querySelectorAll('[data-ep-copy]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) { if (ev) ev.stopPropagation(); var val = btn.getAttribute('data-ep-copy') || ''; if (val) copyText(val, val); });
		});
		container.querySelectorAll('[data-ep-expand-ips]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var key = btn.getAttribute('data-ep-expand-ips') || '';
				var tailCnt = Number(btn.getAttribute('data-ep-tail-cnt') || 0);
				var extra = btn.parentNode && btn.parentNode.querySelector('.zora-ep-ips-extra');
				if (!extra) return;
				var nextOpen = extra.hidden;
				extra.hidden = !nextOpen;
				btn.classList.toggle('is-open', nextOpen);
				btn.setAttribute('aria-expanded', String(nextOpen));
				btn.textContent = nextOpen ? Ltxt('收起', 'Collapse') : ('+' + tailCnt + ' IP');
				if (!self._inspEpExpanded) self._inspEpExpanded = {};
				if (key) {
					if (nextOpen) self._inspEpExpanded[key] = true;
					else delete self._inspEpExpanded[key];
				}
			});
		});
		var bindDomBtn = function(sel, attr, rpcFn, okKey, failKey) {
			container.querySelectorAll(sel).forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev) ev.stopPropagation();
					var epDom = btn.getAttribute(attr) || '';
					if (!epDom) return;
					btn.disabled = true;
					rpcFn(epDom, 'from app inspector').then(function() { toast(T(okKey, { domain: epDom }), 'ok'); })
						.catch(function(err) { toast(T(failKey, { msg: (err && err.message) || '' }), 'danger'); })
						.finally(function() { if (document.body.contains(btn)) btn.disabled = false; });
				});
			});
		};
		bindDomBtn('[data-ep-block]', 'data-ep-block', zrpc.callDomainAdd, 'ep.toast_blocked', 'ep.toast_block_failed');
		bindDomBtn('[data-ep-allow]', 'data-ep-allow', zrpc.callDomainAllow, 'dom.toast_allowed', 'dom.toast_allow_failed');
	},

	mountDeviceInspectorFlows: function(dev) {
		var self = this, token = ++this._inspDevFlowsToken, ip = (dev && dev.ip) ? String(dev.ip) : '';
		var box = dom.byId('zora-insp-liveflows');
		if (!box || !ip) return;
		this._inspDevFlowsExpanded = false;
		this._inspDevFlowsPaused = false;
		this._inspDevFlowsBusy = false;
		var lastFlows = [], hasLoaded = false, isLoading = false, isErr = false;

		box.classList.remove('is-open');
		box.innerHTML =
			'<div class="zora-df-head" role="button" tabindex="0" aria-expanded="false">' +
				'<div class="zora-df-head-left">' +
					'<span class="zora-df-chev" aria-hidden="true">' + SVG_CHEVRON_RIGHT + '</span>' +
					'<span class="zora-df-title">' + esc(T('insp.flows_title')) + '</span>' +
					'<span class="zora-df-cnt mono tabular is-hidden" data-df="cnt"></span>' +
				'</div>' +
				'<div class="zora-df-head-right">' +
					'<span class="zora-df-subrate mono tabular is-hidden" data-df="subrate"></span>' +
					hBtn('zora-df-pause-btn is-hidden', SVG_LIVE_PAUSE + '<span>' + esc(T('insp.flows_pause')) + '</span>', { 'data-df-pause': '1', 'aria-pressed': 'false', title: T('insp.flows_pause_tip') }) +
					'<span class="zora-df-hint" data-df="hint">' + esc(T('insp.flows_expand')) + '</span>' +
				'</div>' +
			'</div>' +
			'<div class="zora-collapse zora-df-collapse" data-df="body" aria-hidden="true" inert>' +
				'<div class="zora-collapse-inner">' +
					'<div class="zora-df-body">' +
						'<div class="zora-df-list" data-df="list"></div>' +
					'</div>' +
				'</div>' +
			'</div>';

		var headEl = box.querySelector('.zora-df-head');
		var bodyEl = box.querySelector('[data-df="body"]');
		var listEl = box.querySelector('[data-df="list"]');
		var cntEl = box.querySelector('[data-df="cnt"]');
		var subrateEl = box.querySelector('[data-df="subrate"]');
		var pauseBtn = box.querySelector('[data-df-pause]');
		var hintEl = box.querySelector('[data-df="hint"]');

		var syncHeader = function(flows) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box)) return;
			flows = asArr(flows);
			var expanded = !!self._inspDevFlowsExpanded, paused = !!self._inspDevFlowsPaused;
			box.classList.toggle('is-open', expanded);
			if (headEl) headEl.setAttribute('aria-expanded', String(expanded));
			if (bodyEl) {
				bodyEl.classList.toggle('is-open', expanded);
				bodyEl.setAttribute('aria-hidden', String(!expanded));
				if (expanded) {
					bodyEl.removeAttribute('inert');
					try { bodyEl.inert = false; } catch (e) {}
				} else {
					bodyEl.setAttribute('inert', '');
					try { bodyEl.inert = true; } catch (e) {}
				}
			}
			if (hintEl) hintEl.classList.toggle('is-hidden', expanded);
			if (pauseBtn) {
				pauseBtn.classList.toggle('is-hidden', !expanded);
				pauseBtn.classList.toggle('is-paused', paused);
				pauseBtn.setAttribute('aria-pressed', String(paused));
				setTitleIf(pauseBtn, paused ? T('insp.flows_resume_tip') : T('insp.flows_pause_tip'));
				var pSig = (isEn() ? 'en' : 'zh') + '|' + (paused ? '1' : '0');
				if (pauseBtn._dfPauseSig !== pSig) {
					pauseBtn._dfPauseSig = pSig;
					pauseBtn.innerHTML = (paused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE) + '<span>' + esc(paused ? T('insp.flows_resume') : T('insp.flows_pause')) + '</span>';
				}
			}
			if (cntEl) {
				var showCnt = expanded && hasLoaded;
				cntEl.classList.toggle('is-hidden', !showCnt);
				if (showCnt) setTextIf(cntEl, String(flows.length));
			}
			if (subrateEl) {
				var dnSum = 0, upSum = 0;
				if (expanded && hasLoaded) {
					for (var i = 0; i < flows.length; i++) {
						dnSum += Number(flows[i] && flows[i].dn_bps) || 0;
						upSum += Number(flows[i] && flows[i].up_bps) || 0;
					}
				}
				var showSub = expanded && hasLoaded && (dnSum + upSum > 0);
				subrateEl.classList.toggle('is-hidden', !showSub);
				if (showSub) {
					var subParts = [];
					if (dnSum > 0) subParts.push('<span class="zora-dir-dn">&darr; ' + esc(fmtRate(dnSum)) + '</span>');
					if (upSum > 0) subParts.push('<span class="zora-dir-up">&uarr; ' + esc(fmtRate(upSum)) + '</span>');
					var subHtml = subParts.join('<span class="zora-df-sep">&middot;</span>');
					if (subrateEl._dfSubHtml !== subHtml) {
						subrateEl._dfSubHtml = subHtml;
						subrateEl.innerHTML = subHtml;
					}
					var subTip = T('insp.flows_subtotal_tip', { dn: fmtRate(dnSum), up: fmtRate(upSum) });
					setTitleIf(subrateEl, subTip);
					setAttrIf(subrateEl, 'data-tip', subTip);
				}
			}
		};

		var renderList = function(flows, errFlag) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box) || !listEl) return;
			flows = asArr(flows);
			var en = isEn(), loadingFirst = isLoading && !hasLoaded;
			var sig = (en ? 'en' : 'zh') + '|' + (loadingFirst ? 'L' : (errFlag ? 'E' : 'O')) + '|' + flows.map(function(f) {
				return [f.domain || '', f.dst_ip || '', f.dst_port || 0, f.dst_geo || f.geo || '', f.dst_cc || f.cc || '', f.network || '', f.is_direct ? 1 : 0, f.is_final ? 1 : 0, f.outbound || '', f.node || '', f.app || '', f.bytes || 0, Number(f.up_bps) || 0, Number(f.dn_bps) || 0].join('~');
			}).join('|');
			if (listEl._dfListSig === sig) return;
			listEl._dfListSig = sig;

			var prevScroll = listEl.scrollTop;
			if (loadingFirst) {
				listEl.innerHTML = '<div class="zora-df-state">' + esc(T('common.loading')) + '</div>';
				listEl.scrollTop = 0;
				return;
			}
			if (!flows.length) {
				listEl.innerHTML = '<div class="zora-df-state">' + esc(errFlag ? T('insp.flows_failed') : T('insp.flows_empty')) + '</div>';
				listEl.scrollTop = 0;
				return;
			}

			listEl.innerHTML = flows.map(function(f) {
				var upBps = Number(f.up_bps) || 0, dnBps = Number(f.dn_bps) || 0, liveBps = upBps + dnBps;
				var domName = String(f.domain || '').trim();
				var dstIp = String(f.dst_ip || '').trim();
				var dstAddr = dstIp ? (dstIp + (f.dst_port ? (':' + f.dst_port) : '')) : '';
				var rawGeo = String(f.dst_geo || f.geo || '').trim();
				var rawCc = String(f.dst_cc || f.cc || '').trim();
				var dstGeo = (rawGeo || rawCc) ? fmtGeoFlag(rawGeo, rawCc) : '';
				var dstGeoHtml = (rawGeo || rawCc) ? fmtGeoHtml(rawGeo, rawCc) : '';
				var target = domName || dstAddr || '—';
				var targetTip = ((domName && dstAddr) ? (domName + ' (' + dstAddr + ')') : target) + (dstGeo ? (' · ' + dstGeo) : '');
				var proto = String(f.network || 'tcp').toUpperCase();
				var routeCls = f.is_final ? 'is-final' : (f.is_direct ? 'is-direct' : 'is-proxy');
				var routeTxt = f.is_final ? 'Final' : (f.is_direct ? T('common.direct') : (zrpc.stripEmoji(f.outbound) || zrpc.stripEmoji(f.node) || T('common.proxy')));
				var rawApp = String(f.app || '').trim();
				var appTxt = (rawApp && rawApp !== '未识别' && rawApp !== 'Unclassified') ? formatAppName(rawApp) : '';

				var line2Parts = ['<span class="zora-df-proto mono">' + esc(proto) + '</span>'];
				if (dstAddr) {
					line2Parts.push(hBtn('zora-df-ip-copy mono tabular', esc(dstAddr), { 'data-df-copy': dstAddr, title: T('insp.flows_copy_tip', { addr: dstAddr }) }));
				} else {
					line2Parts.push('<span class="zora-df-dash mono">—</span>');
				}
				if (dstGeoHtml) {
					line2Parts.push('<span class="zora-df-geo" title="' + esc(dstGeo) + '">' + dstGeoHtml + '</span>');
				}

				var rightHtml = liveBps > 0
					? buildLiveRatePillHtml(upBps, dnBps)
					: ('<span class="zora-df-idle mono tabular">' + esc(fmtBytesCompact(f.bytes || 0)) + '</span>');

				return '<div class="zora-df-row' + (liveBps > 0 ? ' is-active-rate' : '') + '">' +
					'<div class="zora-df-main">' +
						'<div class="zora-df-line1">' +
							(liveBps > 0 ? '<span class="zora-lf-live-dot" aria-hidden="true"></span>' : '') +
							'<span class="zora-df-target mono" title="' + esc(targetTip) + '">' + esc(target) + '</span>' +
							'<span class="zora-df-route ' + routeCls + '" title="' + esc(routeTxt) + '">' + esc(routeTxt) + '</span>' +
							(appTxt ? ('<span class="zora-df-app" title="' + esc(appTxt) + '">' + zicons.appBadgeHTML(rawApp, String(f.class || ''), 12, 'is-micro') + '<span class="zora-df-app-txt">' + esc(appTxt) + '</span></span>') : '') +
						'</div>' +
						'<div class="zora-df-line2 tabular">' + line2Parts.join('<span class="zora-df-sep">&middot;</span>') + '</div>' +
					'</div>' +
					'<div class="zora-df-right">' + rightHtml + '</div>' +
				'</div>';
			}).join('');
			listEl.scrollTop = prevScroll;
		};

		var loadDevFlows = function(silent) {
			if (self._inspDevFlowsToken !== token || !document.body.contains(box) || !self._inspDevFlowsExpanded) return;
			if (self._inspDevFlowsBusy) return;
			self._inspDevFlowsBusy = true;
			isLoading = true;
			if (!hasLoaded) {
				syncHeader(lastFlows);
				renderList(lastFlows, false);
			}
			zrpc.callLiveFlows('20', 'all', ip).then(function(res) {
				if (self._inspDevFlowsToken !== token) return;
				self._inspDevFlowsBusy = false;
				isLoading = false;
				if (!document.body.contains(box)) return;
				if (silent && self._inspDevFlowsPaused) return;
				hasLoaded = true;
				isErr = false;
				lastFlows = asArr(res && res.flows);
				if (!self._inspDevFlowsExpanded) return;
				syncHeader(lastFlows);
				renderList(lastFlows, false);
			}).catch(function() {
				if (self._inspDevFlowsToken !== token) return;
				self._inspDevFlowsBusy = false;
				isLoading = false;
				if (!document.body.contains(box) || !self._inspDevFlowsExpanded) return;
				if (!hasLoaded) {
					isErr = true;
					syncHeader([]);
					renderList([], true);
				}
			});
		};

		var toggleExpand = function() {
			self._inspDevFlowsExpanded = !self._inspDevFlowsExpanded;
			syncHeader(lastFlows);
			if (self._inspDevFlowsExpanded) {
				renderList(lastFlows, isErr);
				if (!hasLoaded || !self._inspDevFlowsPaused) loadDevFlows(hasLoaded);
			}
			if (box._zoraDfFadeTimer) { clearTimeout(box._zoraDfFadeTimer); box._zoraDfFadeTimer = null; }
			if (window.ZoraShell && window.ZoraShell.syncScrollFades) {
				box._zoraDfFadeTimer = setTimeout(function() {
					box._zoraDfFadeTimer = null;
					if (self._inspDevFlowsToken === token && document.body.contains(box) && window.ZoraShell && window.ZoraShell.syncScrollFades) {
						window.ZoraShell.syncScrollFades(box);
					}
				}, 340);
			}
		};

		if (headEl) {
			headEl.addEventListener('click', function(ev) {
				if (ev && ev.target && ev.target.closest('[data-df-pause]')) return;
				toggleExpand();
			});
			headEl.addEventListener('keydown', function(ev) {
				if (ev && ev.target && ev.target.closest('[data-df-pause]')) return;
				if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
					ev.preventDefault();
					toggleExpand();
				}
			});
		}
		if (pauseBtn) {
			pauseBtn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				self._inspDevFlowsPaused = !self._inspDevFlowsPaused;
				syncHeader(lastFlows);
				if (!self._inspDevFlowsPaused && self._inspDevFlowsExpanded) loadDevFlows(true);
			});
		}
		if (listEl) {
			listEl.addEventListener('click', function(ev) {
				var btn = ev && ev.target && ev.target.closest('[data-df-copy]');
				if (!btn) return;
				ev.stopPropagation();
				var val = btn.getAttribute('data-df-copy') || '';
				if (val) copyText(val, val);
			});
		}

		this._inspDevFlowsRefresh = function() {
			if (self._inspDevFlowsExpanded) loadDevFlows(true);
		};
	},

	mountInspectorHistory: function(container, dev, token) {
		var self = this, titleTxt = Ltxt('流量时光轴', 'Traffic Timeline'), head = '<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>';
		if (!dev || !dev.ip) { container.innerHTML = head + hEmpty(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet'), 'zora-dh-empty'); return; }
		container.innerHTML = head + hSkel([76, 52, 88, 38]);
		zrpc.callDeviceTraffic(dev.ip, '').then(function(res) {
			if (self._inspHistToken !== token || !document.body.contains(container)) return;
			self.renderInspectorHistory(container, res || {});
		}).catch(function() {
			if (self._inspHistToken !== token || !document.body.contains(container)) return;
			container.innerHTML = head + hEmpty(Ltxt('历史流量加载失败，请稍后重试', 'Failed to load traffic history'), 'zora-dh-empty');
		});
	},

	renderInspectorHistory: function(container, res) {
		var p2 = function(n) { return pad2(Number(n) || 0); }, now = new Date();
		var fallbackToday = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
		var today = (res && typeof res.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(res.today)) ? res.today : fallbackToday;
		var nowHour = (res && res.now_hour != null && res.now_hour !== '') ? p2(res.now_hour) : p2(now.getHours());
		var yesterday = (function(ymd) {
			var p = String(ymd || '').split('-');
			if (p.length !== 3) return '';
			var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 1));
			return dt.getUTCFullYear() + '-' + p2(dt.getUTCMonth() + 1) + '-' + p2(dt.getUTCDate());
		})(today);
		var shortMd = function(ymd) { return (typeof ymd === 'string' && ymd.length >= 10) ? ymd.slice(5, 10) : String(ymd || ''); };
		var chipDayLabel = function(ymd) { return ymd === today ? Ltxt('今天', 'Today') : (ymd === yesterday ? Ltxt('昨天', 'Yest') : shortMd(ymd)); };
		var rowDayLabel = function(ymd) { var md = shortMd(ymd); return ymd === today ? (Ltxt('今天 ', 'Today ') + md) : (ymd === yesterday ? (Ltxt('昨天 ', 'Yest ') + md) : md); };
		var normBucket = function(b) {
			var du = Number(b && b.du) || 0, dd = Number(b && b.dd) || 0, pu = Number(b && b.pu) || 0, pd = Number(b && b.pd) || 0;
			var direct = (b && b.direct != null) ? (Number(b.direct) || 0) : (du + dd), proxy = (b && b.proxy != null) ? (Number(b.proxy) || 0) : (pu + pd);
			return { du: du, dd: dd, pu: pu, pd: pd, direct: direct, proxy: proxy, up: (b && b.up != null) ? (Number(b.up) || 0) : (du + pu), dn: (b && b.dn != null) ? (Number(b.dn) || 0) : (dd + pd), total: (b && b.total != null) ? (Number(b.total) || 0) : (direct + proxy) };
		};

		var rawDays = asArr(res.days), rawHours = asArr(res.hours), availSet = {}, hoursByDay = {}, dayMap = {};
		asArr(res.available_days).forEach(function(d) { if (d) availSet[String(d)] = true; });
		rawHours.forEach(function(h) {
			if (!h || !h.day) return;
			var d = String(h.day), hr = p2(h.hour);
			availSet[d] = true; if (!hoursByDay[d]) hoursByDay[d] = {};
			var nb = normBucket(h); nb.day = d; nb.hour = hr; hoursByDay[d][hr] = nb;
		});
		rawDays.forEach(function(d) { if (!d || !d.day) return; var k = String(d.day), nb = normBucket(d); nb.day = k; dayMap[k] = nb; });
		Object.keys(availSet).forEach(function(d) {
			if (dayMap[d]) return;
			var sum = { day: d, du: 0, dd: 0, pu: 0, pd: 0, direct: 0, proxy: 0, up: 0, dn: 0, total: 0 }, hm = hoursByDay[d] || {};
			Object.keys(hm).forEach(function(hr) { var b = hm[hr]; sum.du += b.du; sum.dd += b.dd; sum.pu += b.pu; sum.pd += b.pd; sum.direct += b.direct; sum.proxy += b.proxy; sum.up += b.up; sum.dn += b.dn; sum.total += b.total; });
			dayMap[d] = sum;
		});
		var daysList = Object.keys(dayMap).sort(function(a, b) { return a < b ? 1 : (a > b ? -1 : 0); }).slice(0, 30).map(function(k) { return dayMap[k]; });
		var hasAnyData = daysList.some(function(d) { return d.total > 0; }) || rawHours.some(function(h) { return (Number(h && h.total) || 0) > 0; });
		var titleTxt = Ltxt('流量时光轴', 'Traffic Timeline');
		if ((!daysList.length && !rawHours.length) || !hasAnyData) {
			container.innerHTML = '<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' + hEmpty(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet'), 'zora-dh-empty');
			return;
		}

		var state = { view: 'hourly', mode: 'all', activeOnly: true, selectedDay: dayMap[today] ? today : (daysList.length ? daysList[0].day : today), expandedKey: null };
		var modeVal = function(b) { return !b ? 0 : (state.mode === 'direct' ? b.direct : (state.mode === 'proxy' ? b.proxy : b.total)); };
		var modeUD = function(b) {
			if (!b) return { dn: 0, up: 0 };
			if (state.mode === 'direct') return { dn: Number(b.dd) || 0, up: Number(b.du) || 0 };
			if (state.mode === 'proxy') return { dn: Number(b.pd) || 0, up: Number(b.pu) || 0 };
			var dn = (b.dn != null) ? (Number(b.dn) || 0) : ((Number(b.dd) || 0) + (Number(b.pd) || 0));
			var up = (b.up != null) ? (Number(b.up) || 0) : ((Number(b.du) || 0) + (Number(b.pu) || 0));
			return { dn: dn, up: up };
		};
		var renderUd = function(dn, up) {
			return '<span class="zora-tl-ud mono tabular"><span class="zora-dir-dn">&darr;&nbsp;' + esc(fmtBytesCompact(dn)) + '</span><span class="zora-df-sep">&middot;</span><span class="zora-dir-up">&uarr;&nbsp;' + esc(fmtBytesCompact(up)) + '</span></span>';
		};
		var renderBar = function(b, maxVal) {
			if (!maxVal || maxVal <= 0) return '<span class="zora-dh-track"></span>';
			var dirPct = 0, prxPct = 0;
			if (state.mode === 'all') {
				dirPct = b.direct > 0 ? Math.max(1.2, (b.direct / maxVal) * 100) : 0;
				prxPct = b.proxy > 0 ? Math.max(1.2, (b.proxy / maxVal) * 100) : 0;
				if (dirPct + prxPct > 100) { var sc = 100 / (dirPct + prxPct); dirPct *= sc; prxPct *= sc; }
			} else if (state.mode === 'direct') dirPct = b.direct > 0 ? Math.max(1.2, (b.direct / maxVal) * 100) : 0;
			else prxPct = b.proxy > 0 ? Math.max(1.2, (b.proxy / maxVal) * 100) : 0;
			return '<span class="zora-dh-track">' + (dirPct > 0 ? '<span class="zora-dh-seg-dir" style="width:' + dirPct.toFixed(2) + '%"></span>' : '') + (prxPct > 0 ? '<span class="zora-dh-seg-prx" style="width:' + prxPct.toFixed(2) + '%"></span>' : '') + '</span>';
		};
		var renderDetailRow = function(b) {
			return '<div class="zora-dh-detail"><span class="zora-dh-det-grp"><i class="zora-dh-det-dot is-dir" aria-hidden="true"></i>' + esc(T('common.direct')) + ' ↓ ' + esc(fmtBytes(b.dd)) + ' · ↑ ' + esc(fmtBytes(b.du)) + '</span><span class="zora-dh-det-sep" aria-hidden="true">|</span><span class="zora-dh-det-grp"><i class="zora-dh-det-dot is-prx" aria-hidden="true"></i>' + esc(T('common.proxy')) + ' ↓ ' + esc(fmtBytes(b.pd)) + ' · ↑ ' + esc(fmtBytes(b.pu)) + '</span></div>';
		};

		var paint = function() {
			var prevAxis = container.querySelector('.zora-dh-axis'), prevDays = container.querySelector('.zora-dh-days');
			var savedAxisTop = prevAxis ? prevAxis.scrollTop : 0, savedDaysLeft = prevDays ? prevDays.scrollLeft : 0;
			var headEl = container.querySelector(':scope > .zora-dh-head'), bodyEl = container.querySelector(':scope > .zora-dh-body');
			if (!headEl || !bodyEl) {
				container.innerHTML = hRow('zora-dh-head', [
					'<span class="zora-dh-title">' + esc(titleTxt) + '</span>',
					hRow('zora-dh-controls', [
						hRow('zora-dh-seg', [['hourly', Ltxt('按小时', 'Hourly')], ['daily', Ltxt('按天', 'Daily 30d')]].map(function(o) { return hBtn('zora-dh-seg-btn' + (state.view === o[0] ? ' is-active' : ''), esc(o[1]), { 'data-dh-view': o[0], 'aria-pressed': String(state.view === o[0]) }); }), { role: 'group', 'aria-label': Ltxt('视图切换', 'View mode') }),
						hRow('zora-dh-seg', [['all', Ltxt('全部', 'All')], ['direct', T('common.direct')], ['proxy', T('common.proxy')]].map(function(o) { return hBtn('zora-dh-seg-btn' + (state.mode === o[0] ? ' is-active' : ''), esc(o[1]), { 'data-dh-mode': o[0], 'aria-pressed': String(state.mode === o[0]) }); }), { role: 'group', 'aria-label': Ltxt('分流筛选', 'Route filter') })
					])
				]) + '<div class="zora-dh-body" style="display:flex;flex-direction:column;gap:8px;min-width:0;"></div>';
				headEl = container.querySelector(':scope > .zora-dh-head'); bodyEl = container.querySelector(':scope > .zora-dh-body');
			} else {
				setTextIf(headEl.querySelector('.zora-dh-title'), titleTxt);
				headEl.querySelectorAll('[data-dh-view]').forEach(function(b) { var on = b.getAttribute('data-dh-view') === state.view; b.classList.toggle('is-active', on); setAttrIf(b, 'aria-pressed', String(on)); });
				headEl.querySelectorAll('[data-dh-mode]').forEach(function(b) { var on = b.getAttribute('data-dh-mode') === state.mode; b.classList.toggle('is-active', on); setAttrIf(b, 'aria-pressed', String(on)); });
			}

			var bodyHtml = '';
			if (state.view === 'hourly') {
				var chipsHtml = hRow('zora-dh-days', daysList.map(function(d) {
					var isAct = d.day === state.selectedDay;
					return hBtn('zora-dh-day-pill' + (isAct ? ' is-active' : ''), '<span class="zora-dh-day-lbl">' + esc(chipDayLabel(d.day)) + '</span><span class="zora-dh-day-sub mono tabular">' + esc(fmtBytesCompact(modeVal(d))) + '</span>', { role: 'tab', 'aria-selected': String(isAct), 'data-dh-day': d.day });
				}), { role: 'tablist' });
				if (!availSet[state.selectedDay]) {
					var daySum = dayMap[state.selectedDay] || normBucket({}), dsUd = modeUD(daySum);
					bodyHtml = chipsHtml + '<div class="zora-dh-older"><div class="zora-dh-older-top"><span class="mono tabular">' + esc(rowDayLabel(state.selectedDay)) + '</span><span class="zora-dh-meta-main mono tabular"><strong>' + esc(fmtBytes(modeVal(daySum))) + '</strong>' + renderUd(dsUd.dn, dsUd.up) + '</span></div>' + renderDetailRow(daySum) + '<div class="zora-dh-note">' + esc(Ltxt('逐时明细仅保留近 7 天（该日可查看按天汇总）', 'Hourly buckets cover the last 7 days; daily summary shown')) + '</div></div>';
				} else {
					var hm = hoursByDay[state.selectedDay] || {}, rows24 = [], maxVal = 0, dayModeTotal = 0, dayModeDn = 0, dayModeUp = 0, peakHour = '', peakVal = 0, activeCount = 0;
					for (var i = 0; i < 24; i++) {
						var hr = p2(i), b = hm[hr] || { day: state.selectedDay, hour: hr, du: 0, dd: 0, pu: 0, pd: 0, direct: 0, proxy: 0, up: 0, dn: 0, total: 0 }, mv = modeVal(b), ud = modeUD(b);
						dayModeTotal += mv; dayModeDn += ud.dn; dayModeUp += ud.up;
						if (mv > 0) activeCount++; if (mv > maxVal) maxVal = mv; if (mv > peakVal) { peakVal = mv; peakHour = hr; }
						rows24.push({ hr: hr, b: b, mv: mv, ud: ud });
					}
					var visibleRows = (state.activeOnly && activeCount > 0) ? rows24.filter(function(r) { return r.mv > 0; }) : rows24;
					var axisInner = (activeCount === 0 && state.activeOnly)
						? hEmpty(Ltxt('该日此筛选条件下无流量记录', 'No traffic recorded for this filter'), 'zora-dh-empty')
						: visibleRows.map(function(item) {
							var hr = item.hr, b = item.b, mv = item.mv, ud = item.ud, rowKey = 'h:' + state.selectedDay + ':' + hr, isExp = state.expandedKey === rowKey;
							var isNow = state.selectedDay === today && hr === nowHour, isPeak = peakVal > 0 && hr === peakHour;
							return '<div class="zora-dh-item' + (isExp ? ' is-open' : '') + '" data-dh-item-key="' + esc(rowKey) + '">' +
								hBtn('zora-dh-row' + (mv === 0 ? ' is-zero' : ''),
									'<span class="zora-dh-lbl mono tabular"><span>' + hr + ':00</span>' + (isNow ? '<i class="zora-dh-dot is-now" title="' + esc(Ltxt('当前时段', 'Current hour')) + '"></i>' : '') + (!isNow && isPeak ? '<i class="zora-dh-dot is-peak" title="' + esc(Ltxt('当日峰值', 'Peak hour')) + '"></i>' : '') + '</span>' +
									renderBar(b, maxVal) + '<span class="zora-dh-val mono tabular"><span class="zora-dh-val-tot">' + esc(mv > 0 ? fmtBytes(mv) : '0 B') + '</span>' + renderUd(ud.dn, ud.up) + '</span>',
									{ 'data-dh-hour': rowKey, 'aria-expanded': String(isExp) }) +
								'<div class="zora-dh-detail-shell" aria-hidden="' + String(!isExp) + '"><div class="zora-dh-detail-inner">' + renderDetailRow(b) + '</div></div>' +
							'</div>';
						}).join('');
					bodyHtml = chipsHtml + '<div class="zora-dh-meta"><span class="zora-dh-meta-main mono tabular"><span>' + esc(Ltxt('当日 ', 'Total ')) + '<strong>' + esc(fmtBytes(dayModeTotal)) + '</strong></span>' + renderUd(dayModeDn, dayModeUp) + (peakVal > 0 ? ('<span>· ' + esc(Ltxt('峰值 ', 'Peak ')) + peakHour + ':00 · ' + esc(fmtBytes(peakVal)) + '</span>') : '') + '</span>' + hBtn('zora-dh-filter-btn', esc(state.activeOnly ? Ltxt('仅看活跃', 'Active only') : Ltxt('全部 24h', 'All 24h')), { 'data-dh-active-toggle': '1' }) + '</div><div class="zora-dh-axis">' + axisInner + '</div>';
				}
			} else {
				var maxDayVal = 0, sumDaysVal = 0, sumDaysDn = 0, sumDaysUp = 0;
				daysList.forEach(function(d) { var mv = modeVal(d), ud = modeUD(d); sumDaysVal += mv; sumDaysDn += ud.dn; sumDaysUp += ud.up; if (mv > maxDayVal) maxDayVal = mv; });
				bodyHtml = '<div class="zora-dh-meta"><span class="zora-dh-meta-main mono tabular"><span>' + esc(Ltxt('近 30 天 · ', '30d · ')) + daysList.length + esc(Ltxt(' 天有记录 · 共 ', 'd recorded · Total ')) + '<strong>' + esc(fmtBytes(sumDaysVal)) + '</strong></span>' + renderUd(sumDaysDn, sumDaysUp) + '</span><span class="zora-dh-hint">' + esc(Ltxt('点击查看逐时', 'Click for hourly')) + '</span></div>' +
					'<div class="zora-dh-axis">' + daysList.map(function(d) {
						var mv = modeVal(d), ud = modeUD(d), hasHourly = !!availSet[d.day], rowKey = 'd:' + d.day, isExp = !hasHourly && state.expandedKey === rowKey;
						var shellHtml = hasHourly ? '' : ('<div class="zora-dh-detail-shell" aria-hidden="' + String(!isExp) + '"><div class="zora-dh-detail-inner">' + renderDetailRow(d) + '</div></div>');
						return '<div class="zora-dh-item' + (isExp ? ' is-open' : '') + '"' + (hasHourly ? '' : (' data-dh-item-key="' + esc(rowKey) + '"')) + '>' +
							hBtn('zora-dh-row is-daily' + (mv === 0 ? ' is-zero' : ''),
								'<span class="zora-dh-lbl mono tabular"><span>' + esc(rowDayLabel(d.day)) + '</span>' + (hasHourly ? '<i class="zora-dh-dot is-hourly" title="' + esc(Ltxt('含逐时明细', 'Hourly available')) + '"></i>' : '') + '</span>' +
								renderBar(d, maxDayVal) + '<span class="zora-dh-val mono tabular"><span class="zora-dh-val-tot">' + esc(mv > 0 ? fmtBytes(mv) : '0 B') + '</span>' + renderUd(ud.dn, ud.up) + '</span>',
								hasHourly ? { 'data-dh-daily-row': d.day } : { 'data-dh-daily-row': d.day, 'aria-expanded': String(isExp) }) +
							shellHtml +
						'</div>';
					}).join('') + '</div>';
			}
			bodyEl.innerHTML = bodyHtml;
			var nextAxis = bodyEl.querySelector('.zora-dh-axis'), nextDays = bodyEl.querySelector('.zora-dh-days');
			if (nextAxis && savedAxisTop) nextAxis.scrollTop = savedAxisTop;
			if (nextDays && savedDaysLeft) nextDays.scrollLeft = savedDaysLeft;
			if (nextAxis && window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(nextAxis);
		};

		var toggleExpanded = function(nextKey) {
			var st = container._zoraDhState;
			if (!st || !nextKey) return;
			st.expandedKey = (st.expandedKey === nextKey) ? null : nextKey;
			var axisEl = container.querySelector('.zora-dh-axis');
			if (!axisEl) return;
			axisEl.querySelectorAll('.zora-dh-item').forEach(function(item) {
				var k = item.getAttribute('data-dh-item-key');
				var on = !!(k && k === st.expandedKey);
				item.classList.toggle('is-open', on);
				var rowBtn = item.querySelector('.zora-dh-row');
				if (rowBtn && k) rowBtn.setAttribute('aria-expanded', String(on));
				var shell = item.querySelector('.zora-dh-detail-shell');
				if (shell) shell.setAttribute('aria-hidden', String(!on));
			});
			if (container._zoraDhFadeTimer) { clearTimeout(container._zoraDhFadeTimer); container._zoraDhFadeTimer = null; }
			if (window.ZoraShell && window.ZoraShell.syncScrollFades) {
				container._zoraDhFadeTimer = setTimeout(function() {
					container._zoraDhFadeTimer = null;
					var ax = container.querySelector('.zora-dh-axis');
					if (ax && window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(ax);
				}, 340);
			}
		};

		if (!container._zoraDhBound) {
			container._zoraDhBound = true;
			container.addEventListener('click', function(ev) {
				var t = ev.target, st = container._zoraDhState, rep = container._zoraDhPaint, tog = container._zoraDhToggle;
				if (!t || !t.closest || !st || !rep) return;
				var viewBtn = t.closest('[data-dh-view]');
				if (viewBtn) { var nv = viewBtn.getAttribute('data-dh-view'); if (nv && nv !== st.view) { st.view = nv; st.expandedKey = null; rep(); } return; }
				var modeBtn = t.closest('[data-dh-mode]');
				if (modeBtn) { var nm = modeBtn.getAttribute('data-dh-mode'); if (nm && nm !== st.mode) { st.mode = nm; rep(); } return; }
				var dayBtn = t.closest('[data-dh-day]');
				if (dayBtn) { var nd = dayBtn.getAttribute('data-dh-day'); if (nd && nd !== st.selectedDay) { st.selectedDay = nd; st.expandedKey = null; rep(); } return; }
				if (t.closest('[data-dh-active-toggle]')) { st.activeOnly = !st.activeOnly; rep(); return; }
				var hrBtn = t.closest('[data-dh-hour]');
				if (hrBtn) { var hk = hrBtn.getAttribute('data-dh-hour'); if (tog) tog(hk); return; }
				var dailyBtn = t.closest('[data-dh-daily-row]');
				if (dailyBtn) {
					var dk = dailyBtn.getAttribute('data-dh-daily-row');
					if (!dk) return;
					if (container._zoraDhAvail && container._zoraDhAvail[dk]) { st.view = 'hourly'; st.selectedDay = dk; st.expandedKey = null; rep(); }
					else if (tog) { tog('d:' + dk); }
				}
			});
		}
		container._zoraDhState = state; container._zoraDhAvail = availSet; container._zoraDhPaint = paint; container._zoraDhToggle = toggleExpanded;
		paint();
	},

	refreshOpenInspectorValues: function() {
		var top = this._currentInspEntry();
		if (!top) return;
		if (top.kind === 'device') {
			var dev = this.findDevice(this.activeDrawerIp, this.activeDrawerMac);
			if (!dev) return;
			setTextIf(dom.byId('zora-insp-dn'), '↓ ' + fmtRate(dev.dn_bps));
			setTextIf(dom.byId('zora-insp-up'), '↑ ' + fmtRate(dev.up_bps));
			setTextIf(dom.byId('zora-insp-dn-tot'), fmtBytes(dev.dn));
			setTextIf(dom.byId('zora-insp-up-tot'), fmtBytes(dev.up));
			setTextIf(dom.byId('zora-insp-split'), T('common.direct') + ' ' + fmtBytes(dev.direct) + ' · ' + T('common.proxy') + ' ' + fmtBytes(dev.proxy));
			setTextIf(dom.byId('zora-insp-conns'), 'CT ' + dev.conns);
			if (this._inspTab === 'overview' && this._inspDevFlowsExpanded && typeof this._inspDevFlowsRefresh === 'function' && !this._inspDevFlowsPaused && !this._inspDevFlowsBusy && !this.livePaused && !document.hidden && this.drawerEl && this.drawerEl.classList.contains('is-open') && !this.drawerEl.querySelector('.zora-df-list:hover')) {
				this._inspDevFlowsRefresh();
			}
			return;
		}
		if (top.kind === 'app' || top.kind === 'devapp') {
			if (typeof this._inspEpRefresh !== 'function' || this._inspEpBusy) return;
			if (this.livePaused || document.hidden || !this.drawerEl || !this.drawerEl.classList.contains('is-open')) return;
			if (this.drawerEl.querySelector('.zora-ep-row:hover, .zora-app-dev-card:hover')) return;
			this._inspEpRefresh();
		}
	},

	closeInspector: function(alsoCloseScrim) {
		this.closeIconPicker();
		this._inspHistToken = (this._inspHistToken || 0) + 1; this._inspAppsToken = (this._inspAppsToken || 0) + 1; this._inspEpToken = (this._inspEpToken || 0) + 1;
		this._inspEpRefresh = null; this._inspEpBusy = false; this._inspEpExpanded = {};
		this._inspDevFlowsToken = (this._inspDevFlowsToken || 0) + 1;
		this._inspDevFlowsRefresh = null; this._inspDevFlowsBusy = false; this._inspDevFlowsExpanded = false; this._inspDevFlowsPaused = false;
		this._inspStack = []; this._inspDevAppSchedOpen = false; this._inspAppsHour = null; this._inspAppsPinnedHour = null; this._inspAppsDevKey = null; this.activeDrawerIp = null; this.activeDrawerMac = null; this._activeInspDev = null;
		this.syncInspectorBackBtn();
		if (this.drawerEl) this.drawerEl.classList.remove('is-open');
		if (alsoCloseScrim) { var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
	},

	mountTrendDrawer: function() {
		var old = dom.byId('zora-trend-drawer');
		if (old) old.remove();
		var self = this, host = dom.byId('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel zora-trend-drawer', 'id': 'zora-trend-drawer', 'aria-label': Ltxt('时段设备流量明细', 'Bucket Client Breakdown') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'id': 'zora-td-content', 'class': 'zora-td-content' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeTrendDrawer(true); });
		this.trendDrawerEl = drawer;
	},

	openTrendDrawer: function(idx) {
		var st = this._trendState, self = this;
		if (!st || !st.pts || !st.pts.length || !this.trendDrawerEl) return;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.trendDrawerEl, function() { self.closeTrendDrawer(true); });
		var clampedIdx = Math.max(0, Math.min(st.pts.length - 1, Number(idx) || 0)), item = st.pts[clampedIdx];
		if (!item) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeInspector(false); this.closeWidgetDrawer(false); this.closeTimeSliceDrawer(false); this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}
		this.trendDrawerIdx = clampedIdx; this.trendDrawerSort = this.trendDrawerSort || 'total';
		var reqSeq = ++this._trendDrawerSeq, scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.trendDrawerEl.classList.add('is-open');
		this._trendDrawerData = { idx: clampedIdx, item: item, res: null, loading: true };
		this.renderTrendDrawerBody();

		var keyStr = String((item.pt && item.pt.key) || '').trim();
		var wantOpts = { want_1s: this.wants1sSampling() };
		var rpcCall = /^\d{4}-\d{2}-\d{2}\s+\d{2}$/.test(keyStr) ? zrpc.callTrafficLive('custom', '', keyStr, keyStr, undefined, undefined, wantOpts)
			: (/^\d{4}-\d{2}-\d{2}$/.test(keyStr) ? zrpc.callTrafficLive('day', keyStr, '', '', undefined, undefined, wantOpts)
			: zrpc.callTrafficLive(this.trafficRange || 'today', '', this.trafficRange === 'custom' ? (this.customStart || '') : '', this.trafficRange === 'custom' ? (this.customEnd || '') : '', undefined, undefined, wantOpts));
		safeCall(rpcCall).then(function(res) {
			if (reqSeq !== self._trendDrawerSeq || !self.trendDrawerEl || !self.trendDrawerEl.classList.contains('is-open')) return;
			self._trendDrawerData = { idx: clampedIdx, item: item, res: res || {}, loading: false };
			self.renderTrendDrawerBody();
		});
	},

	renderTrendDrawerBody: function() {
		var box = dom.byId('zora-td-content'), data = this._trendDrawerData, st = this._trendState;
		if (!box || !data || !st || !st.pts || !st.pts.length) return;
		var self = this, idx = data.idx, item = data.item, totalPts = st.pts.length, honkOn = this.isHonkRunning();
		var titleText = this.formatTrendDetailTitle(item.pt.label) + ' · ' + Ltxt('设备流量明细', 'Client Breakdown');
		var prevSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
		var nextSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
		var headerHtml = function(subText) {
			return hRow('ztd-head', [
				'<div class="ztd-head-info"><div class="ztd-title">' + esc(titleText) + '</div><div class="ztd-sub tabular">' + esc(subText) + '</div></div>',
				hRow('ztd-head-actions', [
					hBtn('micro-pill zora-icon-pill', prevSvg, { id: 'zora-td-prev', title: Ltxt('上一时段', 'Previous'), 'aria-label': Ltxt('上一时段', 'Previous'), disabled: idx <= 0 }),
					hBtn('micro-pill zora-icon-pill', nextSvg, { id: 'zora-td-next', title: Ltxt('下一时段', 'Next'), 'aria-label': Ltxt('下一时段', 'Next'), disabled: idx >= totalPts - 1 }),
					hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-td-close' })
				])
			]);
		};
		var bindHeaderEvents = function() {
			var p = dom.byId('zora-td-prev'), n = dom.byId('zora-td-next'), c = dom.byId('zora-td-close');
			if (p) p.addEventListener('click', function() { if (idx > 0) self.openTrendDrawer(idx - 1); });
			if (n) n.addEventListener('click', function() { if (idx < totalPts - 1) self.openTrendDrawer(idx + 1); });
			if (c) c.addEventListener('click', function() { self.closeTrendDrawer(true); });
		};
		if (data.loading || !data.res) {
			box.innerHTML = headerHtml(Ltxt('正在加载时段终端统计…', 'Loading bucket statistics…')) + zui.skeletonRowsHtml(6);
			bindHeaderEvents(); return;
		}

		var res = data.res || {}, invByIp = {}, invByMac = {}, devs = [];
		asArr(this.devInv).forEach(function(d) { if (d.ip) invByIp[d.ip] = d; if (d.mac) invByMac[String(d.mac).toLowerCase()] = d; });
		var devSumTotal = 0, devSumDD = 0, devSumDU = 0, devSumPD = 0, devSumPU = 0;
		asArr(res.devices).forEach(function(d) {
			var inv = (d.ip && invByIp[d.ip]) || (d.mac ? invByMac[String(d.mac).toLowerCase()] : null);
			var mac = d.mac || (inv && inv.mac) || '', ip = d.ip || (inv && inv.ip) || '', rawHost = (inv && inv.host) || '', vendor = (inv && inv.vendor) || '';
			var d_dn = Number(d.direct_dn != null ? d.direct_dn : (d.direct || 0)), d_up = Number(d.direct_up || 0);
			var p_dn = honkOn ? Number(d.proxy_dn != null ? d.proxy_dn : (d.proxy || 0)) : 0, p_up = honkOn ? Number(d.proxy_up || 0) : 0;
			var directTot = Number(d.direct != null ? d.direct : (d_dn + d_up)), proxyTot = honkOn ? Number(d.proxy != null ? d.proxy : (p_dn + p_up)) : 0;
			var tot = honkOn ? Number(d.total != null ? d.total : (directTot + proxyTot)) : directTot;
			if (!(tot > 0)) return;
			devSumTotal += tot; devSumDD += d_dn; devSumDU += d_up; devSumPD += p_dn; devSumPU += p_up;
			devs.push({ ip: ip, mac: mac, host: rawHost, vendor: vendor, device_type: (inv && inv.device_type) || d.device_type || '', icon: (inv && inv.icon != null) ? inv.icon : (d.icon || ''), ingress: d.ingress || (inv && inv.ingress) || '', ingress_tag: d.ingress_tag || (inv && inv.ingress_tag) || '', name: zrpc.stripEmoji(rawHost || vendor || d.name || '') || ip || mac || '-', total: tot, direct: directTot, proxy: proxyTot, direct_dn: d_dn, direct_up: d_up, proxy_dn: p_dn, proxy_up: p_up });
		});

		var sumObj = res.summary || {}, bucketTotal = Number(sumObj.total_bytes || 0) || devSumTotal || item.tot || 0;
		var sumDD = sumObj.direct_dn != null ? Number(sumObj.direct_dn) : (devSumTotal > 0 ? devSumDD : item.dd);
		var sumDU = sumObj.direct_up != null ? Number(sumObj.direct_up) : (devSumTotal > 0 ? devSumDU : item.du);
		var sumPD = honkOn ? (sumObj.proxy_dn != null ? Number(sumObj.proxy_dn) : (devSumTotal > 0 ? devSumPD : item.pd)) : 0;
		var sumPU = honkOn ? (sumObj.proxy_up != null ? Number(sumObj.proxy_up) : (devSumTotal > 0 ? devSumPU : item.pu)) : 0;
		var topDev = null;
		devs.forEach(function(d) { if (!topDev || d.total > topDev.total) topDev = d; });
		var sortKey = this.trendDrawerSort || 'total';
		devs.sort(function(a, b) { return sortKey === 'proxy' ? ((b.proxy - a.proxy) || (b.total - a.total)) : (sortKey === 'direct' ? ((b.direct - a.direct) || (b.total - a.total)) : (b.total - a.total)); });
		var maxDevTotal = Math.max(1, devs.reduce(function(m, d) { return Math.max(m, d.total); }, 0)), shareBase = Math.max(1, devSumTotal || bucketTotal);

		var kpiHtml = hRow('ztd-kpi-grid tabular', [
			'<div class="ztd-kpi"><span class="zora-kpi-lbl">' + Ltxt('时段总计', 'Bucket Total') + '</span><span class="zora-kpi-val">' + fmtBytes(bucketTotal) + '</span><span class="zora-kpi-sub">' + Ltxt(devs.length + ' 台有流量设备', devs.length + ' active clients') + '</span></div>',
			'<div class="ztd-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span><span class="zora-kpi-val">' + fmtBytes(sumDD + sumDU) + '</span><span class="zora-kpi-sub">' + Ltxt('下', 'Dn ') + fmtBytes(sumDD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sumDU) + '</span></div>',
			'<div class="ztd-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span><span class="zora-kpi-val">' + (honkOn ? fmtBytes(sumPD + sumPU) : T('common.disabled')) + '</span><span class="zora-kpi-sub">' + (honkOn ? (Ltxt('下', 'Dn ') + fmtBytes(sumPD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sumPU)) : Ltxt('纯直连模式', 'Direct-only')) + '</span></div>',
			'<div class="ztd-kpi"><span class="zora-kpi-lbl">' + Ltxt('最大消耗终端', 'Top Client') + '</span><span class="zora-kpi-val">' + esc(topDev ? topDev.name : Ltxt('暂无', 'None')) + '</span><span class="zora-kpi-sub">' + (topDev ? (fmtBytes(topDev.total) + ' (' + Math.round(topDev.total * 100 / shareBase) + '%)') : '--') + '</span></div>'
		]);
		var sortHtml = hRow('ztd-sort-row', [
			hRow('seg-control zora-mini-seg', [['total', Ltxt('总量', 'Total')], ['proxy', Ltxt('代理', 'Proxy')], ['direct', Ltxt('直连', 'Direct')]].map(function(o) {
				var on = sortKey === o[0];
				return hBtn('seg-btn' + (on ? ' is-active' : ''), esc(o[1]), { role: 'tab', 'aria-selected': String(on), 'data-td-sort': o[0] });
			}), { role: 'tablist', 'aria-label': Ltxt('排序', 'Sort') })
		]);
		var listHtml = devs.length ? devs.map(function(d, i) {
			var sharePct = Math.round(d.total * 100 / shareBase), fillPct = d.total > 0 ? Math.max(8, Math.min(100, Math.round(Math.pow(d.total / maxDevTotal, 0.45) * 100))) : 0;
			var segSum = d.direct_dn + d.direct_up + (honkOn ? (d.proxy_dn + d.proxy_up) : 0);
			var mkSeg = function(cls, v) { return (segSum > 0 && v > 0) ? ('<span class="' + cls + '" style="width:' + (v * 100 / segSum).toFixed(2) + '%"></span>') : ''; };
			var tdTip = T('common.direct') + ' ↓' + fmtBytes(d.direct_dn) + ' ↑' + fmtBytes(d.direct_up) + (honkOn ? (' · ' + T('common.proxy') + ' ↓' + fmtBytes(d.proxy_dn) + ' ↑' + fmtBytes(d.proxy_up)) : '');
			return hRow('ztd-dev-row zora-drawer-card is-interactive', [
				hRow('ztd-dev-top', [zicons.deviceBadgeHTML(self.devInfoFor(d), 28), '<div class="ztd-dev-id"><div class="ztd-dev-name-row"><span class="ztd-dev-name">' + esc(d.name) + '</span>' + ingressTagHtml(d) + '</div><span class="ztd-dev-ip mono">' + esc(d.ip || d.mac || '—') + '</span></div>', '<span class="badge-pill is-accent tabular">' + sharePct + '%</span>', '<strong class="ztd-dev-total tabular">' + fmtBytes(d.total) + '</strong>']),
				'<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + mkSeg('seg-dd', d.direct_dn) + mkSeg('seg-du', d.direct_up) + (honkOn ? (mkSeg('seg-pd', d.proxy_dn) + mkSeg('seg-pu', d.proxy_up)) : '') + '</div></div>',
				'<div class="ztd-dev-meta tabular" title="' + esc(tdTip) + '"><span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(d.direct) + '</strong></span>' +
				(honkOn ? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(d.proxy) + '</strong></span>' : '') +
				'<span class="cbd-io mono">↓ ' + esc(fmtBytesCompact(d.direct_dn + (honkOn ? d.proxy_dn : 0))) + ' · ↑ ' + esc(fmtBytesCompact(d.direct_up + (honkOn ? d.proxy_up : 0))) + '</span></div>'
			], { role: 'button', tabindex: '0', 'data-td-idx': i, 'data-td-ip': d.ip, 'data-td-mac': d.mac });
		}).join('') : '<div class="clients-empty">' + Ltxt('该时段暂无设备流量记录', 'No client traffic in this bucket') + '</div>';

		box.innerHTML = headerHtml(Ltxt('共 ' + devs.length + ' 台活跃终端', devs.length + ' active clients')) + kpiHtml + sortHtml + '<div class="ztd-dev-list">' + listHtml + '</div>';
		bindHeaderEvents();
		box.querySelectorAll('[data-td-sort]').forEach(function(btn) { btn.addEventListener('click', function() { self.trendDrawerSort = btn.getAttribute('data-td-sort') || 'total'; self.renderTrendDrawerBody(); }); });
		box.querySelectorAll('.ztd-dev-row').forEach(function(row) {
			bindActivate(row, function() {
				var rIdx = Number(row.getAttribute('data-td-idx'));
				self.openInspector(row.getAttribute('data-td-ip') || '', row.getAttribute('data-td-mac') || '', false, (!isNaN(rIdx) && devs[rIdx]) ? devs[rIdx] : null);
			});
		});
	},

	closeTrendDrawer: function(alsoCloseScrim) {
		this.trendDrawerIdx = null; this._trendDrawerSeq++;
		if (this.trendDrawerEl) this.trendDrawerEl.classList.remove('is-open');
		if (alsoCloseScrim) { var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
	},

	mountTimeSliceDrawer: function() {
		var old = dom.byId('zora-timeslice-drawer');
		if (old) old.remove();
		var self = this, host = dom.byId('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel zora-timeslice-drawer', 'id': 'zora-timeslice-drawer', 'aria-label': Ltxt('时刻透视', 'Time Slice') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'id': 'zora-ts-content', 'class': 'zora-ts-content' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeTimeSliceDrawer(true); });
		this.timeSliceDrawerEl = drawer;
	},

	openTimeSliceDrawer: function(ts, source) {
		var self = this;
		var windowSec = arguments.length > 2 ? arguments[2] : 0;
		ts = Number(ts) || Math.floor(Date.now() / 1000);
		var winSec = (Number(windowSec) > 0) ? Math.round(Number(windowSec)) : 30;
		if (!this.timeSliceDrawerEl) this.mountTimeSliceDrawer();
		if (!this.timeSliceDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeInspector(false); this.closeTrendDrawer(false); this.closeWidgetDrawer(false); this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.timeSliceDrawerEl, function() { self.closeTimeSliceDrawer(true); });
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.timeSliceDrawerEl.classList.add('is-open');
		var reqSeq = ++this._timeSliceSeq;
		this._timeSliceTs = ts; this._timeSliceSource = source || ''; this._timeSliceWinSec = winSec; this._tsLastData = null;
		this._tsExpanded = { apps: false, flows: false, dns: false };
		this._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: true, res: null, error: '' };
		this.renderTimeSliceDrawer();
		Promise.resolve().then(function() {
			if (!zrpc || typeof zrpc.callSnapshotSlice !== 'function') throw new Error(Ltxt('时刻透视接口不可用', 'Time slice API unavailable'));
			return winSec === 30 ? zrpc.callSnapshotSlice(String(ts), '30') : zrpc.callSnapshotSlice(String(ts), String(winSec));
		}).then(function(res) {
			if (reqSeq !== self._timeSliceSeq || !self.timeSliceDrawerEl || !self.timeSliceDrawerEl.classList.contains('is-open')) return;
			if (!res || res.success === false || res.ok === false) {
				self._tsLastData = null;
				self._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: false, res: null, error: (res && res.error) || Ltxt('查询失败', 'Query failed') };
			} else {
				self._tsLastData = res;
				self._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: false, res: res, error: '' };
			}
			self.renderTimeSliceDrawer();
		}).catch(function(err) {
			if (reqSeq !== self._timeSliceSeq || !self.timeSliceDrawerEl || !self.timeSliceDrawerEl.classList.contains('is-open')) return;
			self._tsLastData = null;
			self._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: false, res: null, error: (err && err.message) || Ltxt('查询失败', 'Query failed') };
			self.renderTimeSliceDrawer();
		});
	},

	renderTimeSliceDrawer: function() {
		var box = dom.byId('zora-ts-content'), data = this._timeSliceData;
		if (!box || !data) return;
		var self = this, res = this._tsLastData || data.res || {}, ts = Number(data.ts) || 0;
		var winSec = Number(res.window_sec) || Number(data.windowSec) || 30, source = String(res.source || '');
		var isSnap = source === 'snapshot_2s', isMinute = source === 'minute_ring_1m', isArchive = source === 'archive_1m';
		var bsec = Number(res && res.bucket_sec) || 60;
		var badgeHtml = '';
		if (data.loading) {
			badgeHtml = '<span class="badge-pill zora-ts-badge is-loading">' + esc(Ltxt('查询中…', 'Querying…')) + '</span>';
		} else if (!data.error) {
			var bCls = isSnap ? 'is-snapshot' : (isArchive ? 'is-archive' : (isMinute ? 'is-minute' : 'is-history'));
			var bTxt = isSnap
				? Ltxt('精确 2s 快照', 'Exact 2s Snapshot')
				: (isArchive
					? ((bsec > 0 && bsec < 60)
						? Tf('ts.src_archive_sec', { sec: bsec }, '{sec} 秒磁盘归档', '{sec}s Disk Archive')
						: Tf('ts.src_archive_1m', null, '1 分钟磁盘归档', '1m Disk Archive'))
					: (isMinute
						? ((bsec > 0 && bsec < 60)
							? Tf('ts.src_agg_sec', { sec: bsec }, '{sec} 秒聚合快照', '{sec}s Aggregated Snapshot')
							: Tf('ts.src_minute_1m', null, '1 分钟聚合快照', '1m Aggregated Snapshot'))
						: Ltxt('历史日志窗口', 'Historical Window')));
			badgeHtml = '<span class="badge-pill zora-ts-badge ' + bCls + '">' + esc(bTxt) + '</span>';
		}
		var subParts = [Ltxt('约前后 ' + winSec + ' 秒', 'Around ±' + winSec + 's')];
		if ((isSnap || isMinute || isArchive) && res.frame_ts != null) subParts.push(Ltxt('采样时刻 ', 'Sampled at ') + fmtSliceTs(res.frame_ts));
		var ret = (res.retention && typeof res.retention === 'object') ? res.retention : null;
		var earliestTs = 0;
		if (ret) {
			[Number(ret.archive_oldest_ts) || 0, Number(ret.minute_oldest_ts) || 0, Number(ret.flow_log_oldest_ts) || 0, Number(ret.snapshot_oldest_ts) || 0].forEach(function(v) {
				if (v > 0 && (earliestTs === 0 || v < earliestTs)) earliestTs = v;
			});
		}
		var retLineHtml = '';
		if (!data.loading && !data.error && ret) {
			var archDays = (ret.archive_days != null && isFinite(Number(ret.archive_days))) ? Number(ret.archive_days) : 0;
			var archOld = Number(ret.archive_oldest_ts) || 0;
			var minHrs = (ret.minute_hours != null && isFinite(Number(ret.minute_hours))) ? Number(ret.minute_hours) : null;
			var minOld = Number(ret.minute_oldest_ts) || 0;
			if (archDays > 0 && archOld > 0) {
				retLineHtml = '<div class="zora-ts-ret-note">' + esc(Tf('ts.retention_archive', { time: fmtSliceShortTs(archOld), days: archDays }, '可回溯至 {time}（磁盘归档 {days} 天）', 'History back to {time} ({days}d disk archive)')) + '</div>';
			} else if (minHrs && minHrs > 0 && minOld > 0) {
				retLineHtml = '<div class="zora-ts-ret-note">' + esc(Tf('ts.retention_until', { time: fmtSliceShortTs(minOld), hours: minHrs }, '保留范围至 {time}（约 {hours}h 分钟级历史）', 'Retained back to {time} (~{hours}h minute history)')) + '</div>';
			} else if (earliestTs > 0) {
				retLineHtml = '<div class="zora-ts-ret-note">' + esc(Tf('ts.retention_short', { time: fmtSliceShortTs(earliestTs) }, '当前记录保留至 {time}', 'Retained back to {time}')) + '</div>';
			}
		}
		var view = (this._tsView === 'app') ? 'app' : 'device';
		var viewSegHtml = '<div class="zora-ts-view-seg seg-control zora-mini-seg" id="zora-ts-view-seg" role="tablist" aria-label="' + esc(Ltxt('透视视图', 'Slice View')) + '">' +
			'<button type="button" class="seg-btn' + (view === 'device' ? ' is-active' : '') + '" role="tab" aria-selected="' + (view === 'device' ? 'true' : 'false') + '" data-ts-view="device">' + esc(Ltxt('按设备', 'By Device')) + '</button>' +
			'<button type="button" class="seg-btn' + (view === 'app' ? ' is-active' : '') + '" role="tab" aria-selected="' + (view === 'app' ? 'true' : 'false') + '" data-ts-view="app">' + esc(Ltxt('按应用', 'By App')) + '</button></div>';
		var tsSt = data;
		var baseTs = Number(((isSnap || isMinute || isArchive) && res.frame_ts != null) ? res.frame_ts : ts) || ts;
		var stepSec = isSnap ? 2 : ((isMinute || isArchive) ? (bsec || 60) : Math.max(60, Number(res && res.window_sec) || 60));
		var stepLbl = stepSec < 60 ? (stepSec + 's') : ((stepSec % 60 === 0) ? ((stepSec / 60) + 'm') : (stepSec + 's'));
		var prevDisabled = data.loading || (baseTs <= stepSec);
		var nextDisabled = data.loading || (baseTs + stepSec > Math.floor(Date.now() / 1000) + 2);
		var prevTip = Tf('ts.step_prev', null, '上一帧', 'Previous frame') + ' (-' + stepLbl + ')';
		var nextTip = Tf('ts.step_next', null, '下一帧', 'Next frame') + ' (+' + stepLbl + ')';
		var stepGrpHtml = '<div class="zora-ts-step-grp">' +
			'<button type="button" class="micro-pill is-xs zora-ts-step-btn" id="zora-ts-prev" title="' + esc(prevTip) + '" aria-label="' + esc(prevTip) + '"' + (prevDisabled ? ' disabled' : '') + '>←</button>' +
			'<span class="zora-ts-step-lbl mono tabular">' + esc(stepLbl) + '</span>' +
			'<button type="button" class="micro-pill is-xs zora-ts-step-btn" id="zora-ts-next" title="' + esc(nextTip) + '" aria-label="' + esc(nextTip) + '"' + (nextDisabled ? ' disabled' : '') + '>→</button>' +
			'</div>';
		var cfgTip = Tf('ts.open_sampling_cfg', null, '调整单分钟采样上限', 'Configure per-minute flow cap');
		var header = '<div class="zora-ts-head"><div class="zora-ts-head-info"><div class="zora-ts-kicker">' + esc(Ltxt('时刻透视', 'Time Slice')) + '</div><div class="zora-ts-title-row"><div class="zora-ts-title mono tabular">' + esc(fmtSliceTs(ts)) + '</div>' + badgeHtml + '</div><div class="zora-ts-sub">' + esc(subParts.join(' · ')) + '</div>' + retLineHtml + '</div><div class="zora-ts-actions">' +
			hBtn('btn-ghost is-xs', esc(Ltxt('连接日志', 'Flow Logs')), { 'data-ts-open-logs': 'flows' }) +
			hBtn('btn-ghost is-xs', esc(Ltxt('DNS 日志', 'DNS Logs')), { 'data-ts-open-logs': 'dns' }) +
			'<button type="button" class="zora-ts-cfg-btn" id="zora-ts-open-cfg" title="' + esc(cfgTip) + '" aria-label="' + esc(cfgTip) + '">' + SVG_SETTINGS_SM + '</button>' +
			hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-ts-close' }) +
			'</div></div><div class="zora-ts-topbar">' + viewSegHtml + stepGrpHtml + '</div><div id="zora-ts-body" class="zora-ts-body"></div>';

		box.innerHTML = header;
		box.querySelectorAll('[data-ts-open-logs]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var subtab = btn.getAttribute('data-ts-open-logs') || 'flows';
				self.closeTimeSliceDrawer(true);
				window.dispatchEvent(new CustomEvent('zora:open-logs', { detail: { subtab: subtab } }));
			});
		});
		var prevBtn = dom.byId('zora-ts-prev');
		if (prevBtn) prevBtn.addEventListener('click', function() {
			if (prevBtn.disabled) return;
			self.openTimeSliceDrawer(baseTs - stepSec, tsSt.source, Math.max(1, Math.floor(stepSec / 2)));
		});
		var nextBtn = dom.byId('zora-ts-next');
		if (nextBtn) nextBtn.addEventListener('click', function() {
			if (nextBtn.disabled) return;
			self.openTimeSliceDrawer(baseTs + stepSec, tsSt.source, Math.max(1, Math.floor(stepSec / 2)));
		});
		var cfgBtn = dom.byId('zora-ts-open-cfg');
		if (cfgBtn) cfgBtn.addEventListener('click', function() {
			self.closeTimeSliceDrawer(true);
			window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: 'system', focus: 'zora-sp-ts1m-f' } }));
		});
		var cBtn = dom.byId('zora-ts-close'); if (cBtn) cBtn.addEventListener('click', function() { self.closeTimeSliceDrawer(true); });
		box.querySelectorAll('[data-ts-view]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = btn.getAttribute('data-ts-view') === 'app' ? 'app' : 'device';
				if (self._tsView === next) return;
				self._tsView = next;
				box.querySelectorAll('[data-ts-view]').forEach(function(b) {
					var on = b.getAttribute('data-ts-view') === next;
					b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on));
				});
				syncSegSlidersSafe(box);
				self.renderTimeSliceBody();
			});
		});
		syncSegSlidersSafe(box);
		this.renderTimeSliceBody();
	},

	renderTimeSliceBody: function() {
		var body = dom.byId('zora-ts-body'), data = this._timeSliceData;
		if (!body || !data) return;
		var self = this;
		if (data.loading) {
			body.innerHTML = '<div class="zora-ts-loading">' + zui.skeletonRowsHtml(6) + '</div>';
			return;
		}
		if (data.error) {
			body.innerHTML = '<div class="zora-ts-error" role="alert"><div class="zora-ts-error-title">' + esc(Ltxt('时刻透视加载失败', 'Time Slice query failed')) + '</div><div class="zora-ts-error-msg mono">' + esc(data.error) + '</div><div class="zora-ts-error-actions">' + hBtn('btn-ghost is-sm', esc(Ltxt('重试', 'Retry')), { id: 'zora-ts-retry' }) + '</div></div>';
			var rBtn = dom.byId('zora-ts-retry');
			if (rBtn) rBtn.addEventListener('click', function() { self.openTimeSliceDrawer(data.ts, data.source, data.windowSec); });
			return;
		}
		var res = this._tsLastData || data.res || {};
		var source = String(res.source || ''), isSnap = source === 'snapshot_2s', isMinute = source === 'minute_ring_1m', isArchive = source === 'archive_1m';
		var bsec = Number(res && res.bucket_sec) || 60;
		var isExactSlice = isSnap || isMinute || isArchive;
		var deltaTip = isSnap
			? Ltxt('本 2 秒增量', '2s delta')
			: (isExactSlice
				? ((bsec > 0 && bsec < 60) ? Ltxt('本 ' + bsec + ' 秒增量', bsec + 's delta') : Ltxt('本分钟增量', '1m delta'))
				: '');
		var fmtSliceBytes = function(v) {
			var n = Number(v) || 0;
			if (!isExactSlice) return fmtBytes(n);
			return n > 0 ? ('+' + fmtBytes(n)) : '0 B';
		};
		var deltaCls = isExactSlice ? ' is-delta' : '';
		var deltaTitleAttr = deltaTip ? (' title="' + esc(deltaTip) + '"') : '';
		var view = (this._tsView === 'app') ? 'app' : 'device';
		var exp = this._tsExpanded || (this._tsExpanded = { apps: false, flows: false, dns: false });
		var openFolds = {};
		body.querySelectorAll('details[data-ts-section]').forEach(function(el) {
			if (el.open) openFolds[el.getAttribute('data-ts-section')] = true;
		});
		var clients = asArr(res.clients), flows = asArr(res.flows), dns = asArr(res.dns);
		var note = (!isExactSlice)
			? '<div class="zora-ts-note">' + esc(Ltxt('历史日志窗口为已关闭流与 DNS 日志的近似汇总；速率为窗口均值。', 'Historical window is an approximation aggregated from closed flows and DNS logs; rates are window averages.')) + '</div>'
			: '';

		var lat = (res.latency && typeof res.latency === 'object') ? res.latency : null;
		var hasLat = !!(lat && ((lat.wan_ms != null && isFinite(Number(lat.wan_ms))) || (lat.dns_ms != null && isFinite(Number(lat.dns_ms))) || (lat.proxy_ms != null && isFinite(Number(lat.proxy_ms))) || (lat.loss_pct != null && isFinite(Number(lat.loss_pct)))));
		var fmtMs = function(v) {
			if (v == null || !isFinite(Number(v))) return '—';
			var n = Number(v);
			return (n >= 100 ? Math.round(n) : (Math.round(n * 10) / 10)) + ' ms';
		};
		var fmtLoss = function(v) {
			if (v == null || !isFinite(Number(v))) return '—';
			return (Math.round(Number(v) * 10) / 10) + '%';
		};
		var latHtml = '';
		if (hasLat) {
			var lossNum = (lat.loss_pct != null && isFinite(Number(lat.loss_pct))) ? Number(lat.loss_pct) : 0;
			var lossCls = lossNum >= 5 ? ' is-danger' : (lossNum > 0 ? ' is-warn' : '');
			latHtml = '<div class="zora-ts-latency-bar">' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_wan', null, 'WAN 延迟', 'WAN RTT')) + '</span><span class="zora-ts-lat-val mono tabular">' + esc(fmtMs(lat.wan_ms)) + '</span></div>' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_dns', null, '本地 DNS', 'Local DNS')) + '</span><span class="zora-ts-lat-val mono tabular">' + esc(fmtMs(lat.dns_ms)) + '</span></div>' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_proxy', null, '代理节点', 'Proxy RTT')) + '</span><span class="zora-ts-lat-val mono tabular">' + esc(fmtMs(lat.proxy_ms)) + '</span></div>' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_loss', null, '丢包', 'Loss')) + '</span><span class="zora-ts-lat-val mono tabular' + lossCls + '">' + esc(fmtLoss(lat.loss_pct)) + '</span></div>' +
			'</div>';
		}

		var capNoteHtml = '';
		var capFlows = Number(res.cap_flows) || 0, totalFlowsRaw = Number(res.total_flows) || 0;
		if (capFlows > 0 && totalFlowsRaw > capFlows) {
			var capCfgTip = Tf('ts.open_sampling_cfg', null, '调整单分钟采样上限', 'Configure per-minute flow cap');
			capNoteHtml = '<button type="button" class="zora-ts-cap-note is-clickable mono tabular" data-ts-open-cfg="1" title="' + esc(capCfgTip) + '" aria-label="' + esc(capCfgTip) + '">' + esc(Tf('ts.cap_note', { cap: capFlows, total: totalFlowsRaw }, '单帧上限保留前 {cap} 条流（原始共 {total} 条）', 'Frame cap keeps top {cap} flows ({total} total)')) + '</button>';
		}

		var fmtCountBadge = function(shown, total) {
			if (total > shown) return Tf('ts.shown_of', { shown: shown, total: total }, '显示 {shown} / {total}', '{shown} of {total}');
			return String(shown);
		};
		var secHead = function(title, countTxt) { return '<div class="zora-ts-sec-head"><span>' + esc(title) + '</span><span class="badge-pill tabular">' + esc(countTxt) + '</span></div>'; };
		var emptyHtml = function(txt) { return '<div class="zora-ts-empty">' + esc(txt) + '</div>'; };
		var routeInfo = function(isDirect, isProxy, directBps, proxyBps) {
			var dir = !!isDirect || (Number(directBps) || 0) > 0;
			var prx = !!isProxy || (Number(proxyBps) || 0) > 0;
			if (dir && prx) return { cls: 'is-mixed', label: Ltxt('混合', 'Mixed') };
			if (prx) return { cls: 'is-proxy', label: Ltxt('代理', 'Proxy') };
			if (dir) return { cls: 'is-direct', label: Ltxt('直连', 'Direct') };
			return { cls: 'is-unknown', label: '—' };
		};
		var routePillHtml = function(info) { return '<span class="badge-pill zora-ts-route-pill ' + info.cls + '">' + esc(info.label) + '</span>'; };
		var subflowHtml = function(f) {
			var target = f.target || '-';
			var routeTxt = String(f.route || (f.is_direct ? 'direct' : 'proxy'));
			var pill = routePillHtml(routeInfo(!!f.is_direct, !f.is_direct, 0, 0));
			var rateTxt = (Number(f.dn_bps) || Number(f.up_bps)) ? ('↓ ' + fmtRate(f.dn_bps) + ' ↑ ' + fmtRate(f.up_bps)) : '';
			var nodeHtml = (routeTxt && routeTxt.toLowerCase() !== 'direct' && routeTxt.toLowerCase() !== 'proxy') ? '<span class="zora-ts-subflow-node" title="' + esc(routeTxt) + '">' + esc(routeTxt) + '</span>' : '';
			return '<div class="zora-ts-subflow" data-ts-flow="' + esc(target) + '">' +
				'<span class="zora-ts-subflow-target mono" title="' + esc(target) + '">' + esc(target) + '</span>' +
				nodeHtml + pill + (f.is_final ? '<span class="badge-pill">Final</span>' : '') +
				(rateTxt ? '<span class="zora-ts-subflow-rate mono tabular">' + esc(rateTxt) + '</span>' : '') +
				'<span class="zora-ts-subflow-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(f.bytes || 0)) + '</span></div>';
		};
		var appFlowsFor = function(clientIp, appName) {
			var ipStr = String(clientIp || ''), appKey = String(appName || '').trim();
			return flows.filter(function(f) { return String(f.src_ip || '') === ipStr && String(f.app || '').trim() === appKey; });
		};
		var appFlowsHtml = function(clientIp, appName) {
			var af = appFlowsFor(clientIp, appName);
			if (af.length) return af.map(subflowHtml).join('');
			var emptyMsg = (capFlows > 0 && totalFlowsRaw > capFlows)
				? Tf('ts.no_app_flows_capped', { cap: capFlows, total: totalFlowsRaw }, '该应用连接未进入本帧 Top {cap} 采样（全网共 {total} 条流），可在「设置 → 系统 → 存储策略」调大单分钟流采样上限', 'Connection fell outside this frame\'s Top {cap} sample ({total} total flows). Increase Max Flows/Min in Settings → System → Storage Policy.')
				: Tf('ts.no_app_flows_agg', null, '本时刻仅保留了应用流量汇总，未记录该应用的单条连接明细', 'Only aggregated app traffic was kept for this slice; no individual flow target was retained.');
			return '<div class="zora-ts-empty zora-ts-subempty">' + esc(emptyMsg) + '</div>';
		};
		var appIconHtml = function(appRaw, appClass) {
			return (zicons && typeof zicons.appBadgeHTML === 'function') ? zicons.appBadgeHTML(appRaw, appClass || '', 16, 'is-micro') : '';
		};
		var sortedClients = clients.slice().sort(function(a, b) {
			var aT = Number(a.total_bps) || 0, bT = Number(b.total_bps) || 0;
			var aB = Number(a.bytes) || 0, bB = Number(b.bytes) || 0;
			if (isExactSlice) return (bT - aT) || (bB - aB) || String(a.ip || '').localeCompare(String(b.ip || ''));
			return (bB - aB) || (bT - aT) || String(a.ip || '').localeCompare(String(b.ip || ''));
		});
		var appGroupMap = {};
		sortedClients.forEach(function(c) {
			asArr(c.apps).forEach(function(a) {
				var appRaw = String(a.app || '').trim();
				var g = appGroupMap[appRaw];
				if (!g) g = appGroupMap[appRaw] = { app: appRaw, class: a.class || '', dn_bps: 0, up_bps: 0, total_bps: 0, bytes: 0, direct_bps: 0, proxy_bps: 0, is_direct: false, is_proxy: false, devices: [] };
				if (!g.class && a.class) g.class = a.class;
				g.dn_bps += Number(a.dn_bps) || 0;
				g.up_bps += Number(a.up_bps) || 0;
				g.total_bps += Number(a.total_bps) || 0;
				g.bytes += Number(a.bytes) || 0;
				g.direct_bps += Number(a.direct_bps) || 0;
				g.proxy_bps += Number(a.proxy_bps) || 0;
				g.is_direct = g.is_direct || !!a.is_direct || (Number(a.direct_bps) || 0) > 0;
				g.is_proxy = g.is_proxy || !!a.is_proxy || (Number(a.proxy_bps) || 0) > 0;
				g.devices.push({ client: c, app: a });
			});
		});
		var appGroups = Object.keys(appGroupMap).map(function(k) { return appGroupMap[k]; });
		if (!appGroups.length && asArr(res.apps).length) {
			asArr(res.apps).forEach(function(a) {
				if (!a) return;
				var appRaw = String(a.app || a.name || '').trim();
				if (!appRaw) return;
				appGroups.push({
					app: appRaw, class: a.class || '', dn_bps: Number(a.dn_bps) || 0, up_bps: Number(a.up_bps) || 0,
					total_bps: Number(a.total_bps) || 0, bytes: Number(a.bytes) || 0,
					direct_bps: Number(a.direct_bps) || 0, proxy_bps: Number(a.proxy_bps) || 0,
					is_direct: !!a.is_direct || (Number(a.direct_bps) || 0) > 0,
					is_proxy: !!a.is_proxy || (Number(a.proxy_bps) || 0) > 0, devices: []
				});
			});
		}
		appGroups.sort(function(a, b) {
			if (isExactSlice) return ((b.total_bps || 0) - (a.total_bps || 0)) || ((b.bytes || 0) - (a.bytes || 0)) || String(a.app).localeCompare(String(b.app));
			return ((b.bytes || 0) - (a.bytes || 0)) || ((b.total_bps || 0) - (a.total_bps || 0)) || String(a.app).localeCompare(String(b.app));
		});

		var allEmpty = (!sortedClients.length && !appGroups.length && !flows.length && !dns.length);
		if (allEmpty) {
			var ret = (res.retention && typeof res.retention === 'object') ? res.retention : null;
			var reqTs = Number(res.requested_ts || data.ts) || 0;
			var earliestTs = 0;
			var archDaysEmpty = (ret && ret.archive_days != null && isFinite(Number(ret.archive_days))) ? Number(ret.archive_days) : 0;
			if (ret) {
				[Number(ret.archive_oldest_ts) || 0, Number(ret.minute_oldest_ts) || 0, Number(ret.flow_log_oldest_ts) || 0, Number(ret.snapshot_oldest_ts) || 0].forEach(function(v) {
					if (v > 0 && (earliestTs === 0 || v < earliestTs)) earliestTs = v;
				});
			}
			var emptyTip = '';
			if (ret && ret.minute_hours != null && Number(ret.minute_hours) === 0 && !(archDaysEmpty > 0)) {
				emptyTip = Tf('ts.retention_off_tip', null, '分钟级历史保留已关闭，仅保留近期实时快照与流日志。可在「设置 → 系统」中调整保留时长。', 'Minute-level history retention is disabled; only recent 2s snapshots and flow logs are kept. Adjust retention in Settings → System.');
			} else if (earliestTs > 0 && reqTs > 0 && reqTs < earliestTs) {
				emptyTip = Tf('ts.retention_empty_tip', { time: fmtSliceShortTs(earliestTs) }, '该时刻早于当前最早保留记录（{time}），历史明细已滚动清理。', 'This timestamp is earlier than the oldest retained record ({time}) and has rotated out.');
			}
			if (emptyTip) {
				body.innerHTML = latHtml + '<div class="zora-ts-empty-guide">' + esc(emptyTip) + '</div>';
				return;
			}
		}

		var APP_CAP = 12, FLOW_CAP = 15, DNS_CAP = 15;
		var visClients = sortedClients;
		var visApps = (exp.apps || appGroups.length <= APP_CAP) ? appGroups : appGroups.slice(0, APP_CAP);
		var visFlows = (exp.flows || flows.length <= FLOW_CAP) ? flows : flows.slice(0, FLOW_CAP);
		var visDns = (exp.dns || dns.length <= DNS_CAP) ? dns : dns.slice(0, DNS_CAP);
		var trueClients = Math.max(sortedClients.length, Number(res.total_clients) || 0);
		var trueApps = Math.max(appGroups.length, Number(res.total_apps) || 0);
		var trueFlows = Math.max(flows.length, Number(res.total_flows) || 0);
		var trueDns = Math.max(dns.length, Number(res.total_dns) || 0);
		var moreBtnHtml = function(key, expanded, label) {
			return '<button type="button" class="zora-ts-more-btn" data-ts-more="' + key + '" aria-expanded="' + (expanded ? 'true' : 'false') + '">' + esc(label) + '</button>';
		};
		var lessLabel = Tf('ts.show_less', null, '收起', 'Show less');

		var renderAppDetails = function(c, a) {
			var appRaw = String(a.app || '').trim();
			var appName = formatAppName(a.app) || a.app || Ltxt('未知应用', 'Unknown App');
			var info = routeInfo(!!a.is_direct, !!a.is_proxy, a.direct_bps, a.proxy_bps);
			var hasRate = !!(Number(a.dn_bps) || Number(a.up_bps));
			var rateTxt = hasRate ? ('↓ ' + fmtRate(a.dn_bps) + ' ↑ ' + fmtRate(a.up_bps)) : '—';
			var rateCls = (isExactSlice && hasRate) ? ' is-primary-rate' : '';
			var bytesTxt = isExactSlice ? ((Number(a.bytes) || 0) > 0 ? ('+' + fmtBytes(a.bytes || 0)) : '0 B') : fmtBytes(a.bytes || 0);
			return '<details class="zora-ts-app" data-ts-app="' + esc(appRaw) + '" data-ts-app-ip="' + esc(String(c.ip || '')) + '">' +
				'<summary class="zora-ts-app-row">' +
					'<span class="zora-ts-app-chev" aria-hidden="true">▸</span>' +
					'<span class="zora-ts-app-ico" aria-hidden="true">' + appIconHtml(appRaw, a.class) + '</span>' +
					'<span class="zora-ts-app-name" title="' + esc(appName) + '">' + esc(appName) + '</span>' +
					routePillHtml(info) +
					'<span class="zora-ts-app-rate tabular' + rateCls + '">' + esc(rateTxt) + '</span>' +
					'<span class="zora-ts-app-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(bytesTxt) + '</span>' +
				'</summary>' +
				'<div class="zora-ts-app-flows">' + appFlowsHtml(c.ip, appRaw) + '</div></details>';
		};
		var renderDeviceCard = function(c) {
			var devName = zrpc.stripEmoji(c.name) || c.name || c.ip || '-';
			var dn = Number(c.dn_bps) || 0, up = Number(c.up_bps) || 0;
			var rateTxt = (dn || up) ? ('↓ ' + fmtRate(dn) + ' ↑ ' + fmtRate(up)) : '—';
			var rateCls = (isExactSlice && (dn || up)) ? ' is-primary-rate' : '';
			var dirBps = Number(c.direct_bps) || 0, prxBps = Number(c.proxy_bps) || 0;
			var splitTag = (dirBps > 0 && prxBps > 0) ? '<span class="zora-ts-route-tag is-split"><span class="zora-ts-split-dot is-dir"></span><span class="zora-ts-split-dot is-prx"></span>' + esc(Ltxt('直连/代理', 'Direct/Proxy')) + '</span>' : '';
			var cApps = asArr(c.apps);
			var nestedApps = cApps.length ? '<div class="zora-ts-apps">' + cApps.map(function(a) { return renderAppDetails(c, a); }).join('') + '</div>'
				: '<div class="zora-ts-empty zora-ts-dev-empty">' + esc(Ltxt('该设备无应用明细', 'No app breakdown for this device')) + '</div>';
			return '<div class="zora-ts-dev-card zora-drawer-card" data-ts-device="' + esc(String(c.ip || '')) + '">' +
				'<div class="zora-ts-dev-head"><div class="zora-ts-dev-id"><span class="zora-ts-dev-name" title="' + esc(devName) + '">' + esc(devName) + '</span><span class="zora-ts-dev-ip mono">' + esc(c.ip || '-') + '</span></div>' +
				'<div class="zora-ts-dev-stats"><span class="zora-ts-dev-rate tabular' + rateCls + '">' + esc(rateTxt) + '</span><span class="zora-ts-dev-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(c.bytes || 0)) + '</span>' + splitTag + '</div></div>' +
				nestedApps + '</div>';
		};
		var renderAppGroupCard = function(g) {
			var appName = formatAppName(g.app) || g.app || Ltxt('未知应用', 'Unknown App');
			var info = routeInfo(g.is_direct, g.is_proxy, g.direct_bps, g.proxy_bps);
			var gDn = Number(g.dn_bps) || 0, gUp = Number(g.up_bps) || 0;
			var rateTxt = (gDn || gUp) ? ('↓ ' + fmtRate(gDn) + ' ↑ ' + fmtRate(gUp)) : '—';
			var gRateCls = (isExactSlice && (gDn || gUp)) ? ' is-primary-rate' : '';
			var devCountTxt = g.devices.length === 1 ? Ltxt('1 台设备', '1 device') : (g.devices.length + Ltxt(' 台设备', ' devices'));
			var devRows = g.devices.map(function(d) {
				var c = d.client, a = d.app;
				var devName = zrpc.stripEmoji(c.name) || c.name || c.ip || '-';
				var dInfo = routeInfo(!!a.is_direct, !!a.is_proxy, a.direct_bps, a.proxy_bps);
				var dDn = Number(a.dn_bps) || 0, dUp = Number(a.up_bps) || 0;
				var dRate = (dDn || dUp) ? ('↓ ' + fmtRate(dDn) + ' ↑ ' + fmtRate(dUp)) : '—';
				var dRateCls = (isExactSlice && (dDn || dUp)) ? ' is-primary-rate' : '';
				return '<details class="zora-ts-app-dev" data-ts-app-dev="' + esc(String(c.ip || '')) + '">' +
					'<summary class="zora-ts-app-dev-row">' +
						'<span class="zora-ts-app-chev" aria-hidden="true">▸</span>' +
						'<span class="zora-ts-app-dev-id"><span class="zora-ts-app-dev-name">' + esc(devName) + '</span><span class="zora-ts-app-dev-ip mono">' + esc(c.ip || '-') + '</span></span>' +
						routePillHtml(dInfo) +
						'<span class="zora-ts-app-rate tabular' + dRateCls + '">' + esc(dRate) + '</span>' +
						'<span class="zora-ts-app-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(a.bytes || 0)) + '</span>' +
					'</summary>' +
					'<div class="zora-ts-app-flows">' + appFlowsHtml(c.ip, g.app) + '</div></details>';
			}).join('');
			return '<div class="zora-ts-app-card zora-drawer-card" data-ts-app-card="' + esc(g.app) + '">' +
				'<div class="zora-ts-app-card-head">' +
					'<span class="zora-ts-app-ico" aria-hidden="true">' + appIconHtml(g.app, g.class) + '</span>' +
					'<span class="zora-ts-app-name" title="' + esc(appName) + '">' + esc(appName) + '</span>' +
					routePillHtml(info) +
					'<span class="zora-ts-app-rate tabular' + gRateCls + '">' + esc(rateTxt) + '</span>' +
					'<span class="zora-ts-app-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(g.bytes || 0)) + '</span>' +
					(g.devices.length ? ('<span class="zora-ts-app-devcount badge-pill tabular">' + esc(devCountTxt) + '</span>') : '') +
				'</div>' + (devRows ? ('<div class="zora-ts-app-devs">' + devRows + '</div>') : '') + '</div>';
		};
		var appsMoreHtml = appGroups.length > APP_CAP
			? moreBtnHtml('apps', !!exp.apps, exp.apps ? lessLabel : Tf('ts.show_more_apps', { n: appGroups.length - APP_CAP, total: trueApps }, '显示其余 {n} 个应用（共 {total}）', 'Show {n} more apps ({total} total)'))
			: '';
		var flowsMoreHtml = flows.length > FLOW_CAP
			? moreBtnHtml('flows', !!exp.flows, exp.flows ? lessLabel : Tf('ts.show_more_flows', { n: flows.length - FLOW_CAP, kept: flows.length, total: trueFlows }, '展开其余 {n} 条连接（已采样 {kept} / 共 {total}）', 'Show {n} more flows ({kept} sampled / {total} total)'))
			: '';
		var dnsMoreHtml = dns.length > DNS_CAP
			? moreBtnHtml('dns', !!exp.dns, exp.dns ? lessLabel : Tf('ts.show_more_dns', { n: dns.length - DNS_CAP, total: trueDns }, '展开其余 {n} 条 DNS（共 {total}）', 'Show {n} more DNS ({total} total)'))
			: '';
		var heroTitle = view === 'app' ? Ltxt('按应用透视', 'By App') : Ltxt('按设备透视', 'By Device');
		var heroCount = view === 'app' ? fmtCountBadge(visApps.length, trueApps) : fmtCountBadge(visClients.length, trueClients);
		var heroHtml = view === 'app'
			? (visApps.length ? '<div class="zora-ts-app-cards">' + visApps.map(renderAppGroupCard).join('') + appsMoreHtml + '</div>' : emptyHtml(Ltxt('该时刻无活跃应用数据', 'No active app breakdown at this moment')))
			: (visClients.length ? '<div class="zora-ts-dev-list">' + visClients.map(renderDeviceCard).join('') + '</div>' : emptyHtml(Ltxt('该时刻无活跃终端数据', 'No active devices at this moment')));
		var heroSection = view === 'app'
			? ('<section class="zora-ts-section zora-ts-hero" data-ts-section="apps" data-ts-view-panel="app">' + secHead(heroTitle, heroCount) + heroHtml + '</section>')
			: ('<section class="zora-ts-section zora-ts-hero" data-ts-section="devices" data-ts-view-panel="device">' + secHead(heroTitle, heroCount) + heroHtml + '</section>');
		var flowsHtml = visFlows.length ? '<div class="zora-ts-list">' + visFlows.map(function(f) {
			var route = f.route || (f.is_direct ? 'direct' : 'proxy'), target = f.target || '-';
			return '<div class="zora-ts-row"><div class="zora-ts-row-main"><div class="zora-ts-line"><span class="zora-ts-name">' + esc(formatAppName(f.app) || f.app || Ltxt('未知应用', 'Unknown App')) + '</span><span class="badge-pill ' + (f.is_direct ? 'is-ok' : 'is-accent') + '">' + esc(f.is_direct ? Ltxt('直连', 'Direct') : Ltxt('代理', 'Proxy')) + '</span>' + (f.is_final ? '<span class="badge-pill">Final</span>' : '') + '</div><span class="zora-ts-meta mono" title="' + esc(target) + '">' + esc((f.src_ip || '-') + ' → ' + target + ' · ' + route) + '</span></div><div class="zora-ts-metrics"><strong class="tabular">' + esc('↓ ' + fmtRate(f.dn_bps) + ' ↑ ' + fmtRate(f.up_bps)) + '</strong><span class="zora-ts-meta mono' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(f.bytes)) + '</span></div></div>';
		}).join('') + '</div>' + flowsMoreHtml : emptyHtml(Ltxt('该时刻无活跃连接明细', 'No active flow details at this moment'));
		var dnsHtml = visDns.length ? '<div class="zora-ts-list">' + visDns.map(function(d) {
			var status = String(d.status || '').toLowerCase();
			var stCls = (status === 'blocked' || status === 'error') ? 'is-danger' : (status === 'nxdomain' ? 'is-warn' : 'is-ok');
			var statusLabel = status === 'blocked' ? Ltxt('已拦截', 'Blocked')
				: (status === 'nxdomain' ? Ltxt('域名不存在', 'NXDOMAIN')
				: (status === 'ok' ? Ltxt('正常', 'OK')
				: (String(d.status || '').trim() || '-')));
			var client = zrpc.stripEmoji(d.client_name) || d.client_ip || '';
			var meta = [d.qtype || '', client, d.ts ? fmtTime(d.ts) : ''].filter(Boolean).join(' · ');
			return '<div class="zora-ts-row"><div class="zora-ts-row-main"><div class="zora-ts-line"><span class="zora-ts-name mono">' + esc(d.domain || '-') + '</span><span class="badge-pill ' + stCls + '">' + esc(statusLabel) + '</span></div><span class="zora-ts-meta mono">' + esc(meta) + '</span></div></div>';
		}).join('') + '</div>' + dnsMoreHtml : emptyHtml(Ltxt('该窗口无 DNS 查询记录', 'No DNS queries in this window'));
		var flowsFold = '<details class="zora-ts-section zora-ts-fold" data-ts-section="flows"' + (openFolds.flows ? ' open' : '') + '><summary class="zora-ts-fold-sum"><span>' + esc(Ltxt('全部连接明细', 'All Flows')) + '</span><span class="badge-pill tabular">' + esc(fmtCountBadge(visFlows.length, trueFlows)) + '</span></summary><div class="zora-ts-fold-body">' + flowsHtml + '</div></details>';
		var dnsFold = '<details class="zora-ts-section zora-ts-fold" data-ts-section="dns"' + (openFolds.dns ? ' open' : '') + '><summary class="zora-ts-fold-sum"><span>' + esc(Ltxt('DNS 查询', 'DNS')) + '</span><span class="badge-pill tabular">' + esc(fmtCountBadge(visDns.length, trueDns)) + '</span></summary><div class="zora-ts-fold-body">' + dnsHtml + '</div></details>';
		body.innerHTML = latHtml + capNoteHtml + note + heroSection + flowsFold + dnsFold;
		body.querySelectorAll('[data-ts-more]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var key = btn.getAttribute('data-ts-more');
				if (!key || !Object.prototype.hasOwnProperty.call(exp, key)) return;
				exp[key] = !exp[key];
				self.renderTimeSliceBody();
			});
		});
		body.querySelectorAll('[data-ts-open-cfg]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.closeTimeSliceDrawer(true);
				window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: 'system', focus: 'zora-sp-ts1m-f' } }));
			});
		});
	},

	closeTimeSliceDrawer: function(alsoCloseScrim) {
		this._timeSliceSeq++;
		if (this.timeSliceDrawerEl) this.timeSliceDrawerEl.classList.remove('is-open');
		if (alsoCloseScrim) {
			var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	closeRangePopover: function(alsoCloseScrim) {
		var pop = dom.byId('zora-range-popover');
		if (pop) dismissDynamicOverlay(pop);
		if (alsoCloseScrim) { var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
	},

	toggleRangePopover: function(anchor) {
		var existing = dom.byId('zora-range-popover'), self = this;
		if (existing) { if (window.ZoraShell) window.ZoraShell.closeOverlays(); else this.closeRangePopover(true); return; }
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var overlays = dom.byId('zora-overlays-root') || document.body;
		overlays.querySelectorAll('.zora-range-popover[data-zora-closing="1"]').forEach(function(el) { if (el.parentNode) el.parentNode.removeChild(el); });
		var pop = E('div', { 'id': 'zora-range-popover', 'class': 'glass-popover zora-range-popover glass-overlay-panel', 'role': 'dialog', 'aria-modal': 'true', 'aria-label': Ltxt('选择时间范围', 'Select Time Range') });
		var parseKey = function(hk) {
			var m = String(hk || '').match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}))?/);
			return m ? { ymd: m[1], hr: m[2] != null ? Number(m[2]) : null } : { ymd: '', hr: null };
		};
		var nowDt = new Date(), sP = parseKey(this.customStart), eP = parseKey(this.customEnd);
		var activeDays = {};
		asArr(this.trafficTrend && this.trafficTrend.daily).forEach(function(pt) {
			if (pt && pt.day && ((Number(pt.dd) || 0) + (Number(pt.du) || 0) + (Number(pt.pd) || 0) + (Number(pt.pu) || 0)) > 0) activeDays[String(pt.day).slice(0, 10)] = true;
		});
		pop.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-range-pop-head"><div><div class="zora-range-pop-title">' + esc(Ltxt('时间范围选择', 'Time Range')) + '</div><div class="zora-overlay-sub">' + esc(Ltxt('终端排行与流量趋势同步联动', 'Syncs client rankings and history')) + '</div></div>' + hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-range-pop-close' }) + '</div>' +
			'<div id="zora-range-cal-host"></div>';
		var scrim = dom.byId('zora-scrim'), closePop = function() { if (window.ZoraShell) window.ZoraShell.closeOverlays(); else self.closeRangePopover(true); };
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);
		var curRange = this.trafficRange || 'today';
		var initStartYmd, initEndYmd, initStartHr = 0, initEndHr = nowDt.getHours();
		if (curRange === 'custom' && sP.ymd && eP.ymd) {
			initStartYmd = sP.ymd; initEndYmd = eP.ymd;
			initStartHr = sP.hr != null ? sP.hr : 0; initEndHr = eP.hr != null ? eP.hr : nowDt.getHours();
		} else if (curRange === 'yesterday') {
			var yDt = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - 1);
			initStartYmd = zui.fmtYmd(yDt); initEndYmd = initStartYmd; initEndHr = 23;
		} else if (curRange === 'this_week') {
			var monOff = (nowDt.getDay() + 6) % 7;
			initStartYmd = zui.fmtYmd(new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - monOff));
			initEndYmd = zui.fmtYmd(nowDt);
		} else if (curRange === 'this_month') {
			initStartYmd = zui.fmtYmd(new Date(nowDt.getFullYear(), nowDt.getMonth(), 1));
			initEndYmd = zui.fmtYmd(nowDt);
		} else {
			initStartYmd = zui.fmtYmd(nowDt); initEndYmd = initStartYmd;
		}
		zui.mountRangeCalendar(pop.querySelector('#zora-range-cal-host'), {
			activePreset: curRange,
			startDate: initStartYmd,
			endDate: initEndYmd,
			startHour: initStartHr,
			endHour: initEndHr,
			activeDays: activeDays,
			showHours: true,
			applyLabel: T('range.apply'),
			onPreset: function(k) { closePop(); self.applyTrafficRange(k); },
			onApply: function(res) { closePop(); self.applyTrafficRange('custom', res.startKey, res.endKey); }
		});
		positionAnchoredPopover(pop, anchor, 468, 390);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(pop, closePop);
		void pop.offsetWidth; pop.classList.add('is-open');
		pop.querySelector('#zora-range-pop-close').addEventListener('click', closePop);
	},

	toggleServicesPopover: function(anchor) {
		var existing = dom.byId('zora-svc-popover');
		var closeSvc = function(el) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else { dismissDynamicOverlay(el); var sEl = dom.byId('zora-scrim'); if (sEl) sEl.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
		};
		if (existing) { closeSvc(existing); return; }
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var overlays = dom.byId('zora-overlays-root') || document.body;
		overlays.querySelectorAll('[data-zora-popover="svc"][data-zora-closing="1"]').forEach(function(el) { if (el.parentNode) el.parentNode.removeChild(el); });
		var svcs = asArr(this.health && this.health.services);
		var pop = E('div', { 'id': 'zora-svc-popover', 'class': 'glass-popover glass-overlay-panel', 'data-zora-popover': 'svc' });
		pop.innerHTML =
			'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><div><div class="zora-pop-title">' + esc(Ltxt('路由器服务状态', 'Router Services')) + '</div><div class="zora-overlay-sub">' + esc(Ltxt('来自 Zora 内核服务健康检查', 'Zora kernel service probes')) + '</div></div>' + hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-svc-pop-close' }) + '</div>' +
			hRow('switch-list', svcs.length ? svcs.map(function(s) {
				var isOptUninst = !s.ok && (s.state === 'not_installed' || s.installed === false) && s.optional !== false;
				var badgeTxt = s.ok ? Ltxt('运行中', 'Running') : (isOptUninst ? Ltxt('未安装', 'Not installed') : Ltxt('已停止', 'Stopped'));
				var badgeCls = s.ok ? 'is-ok' : (isOptUninst ? '' : 'is-danger');
				var desc = isOptUninst ? (s.detail || Ltxt('可选插件，未安装', 'Optional plugin not installed')) : (s.detail || '');
				return '<div class="switch-row"><div class="switch-info"><span class="switch-title">' + esc(s.label || s.id) + '</span><span class="switch-desc mono">' + esc(desc) + '</span></div>' + hBadge(badgeTxt, badgeCls) + '</div>';
			}) : hEmpty(Ltxt('无服务数据', 'No service data')));
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop); positionAnchoredPopover(pop, anchor, 340, 320);
		void pop.offsetWidth; pop.classList.add('is-open');
		pop.querySelector('#zora-svc-pop-close').addEventListener('click', function() { closeSvc(pop); });
	},

	handleSync: function(btn) {
		var self = this;
		if (btn) btn.disabled = true;
		toast(Ltxt('正在刷新防火墙规则...', 'Syncing firewall rules...'));
		return zrpc.callSync().then(function() {
			toast(Ltxt('防火墙规则已刷新同步', 'Firewall rules synced'), 'ok');
			return Promise.all([self.fetchAllDashboardData(true), safeCall(zrpc.callSelfCheck())]);
		}).then(function(res) { self.selfcheck = res[1] || {}; self.updateAllWidgets(true); })
			.catch(function(err) { toast(Ltxt('刷新失败: ', 'Sync failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn) btn.disabled = false; });
	},

	handleOrbStunProbe: function() {
		var self = this;
		if (this._orbStunBusy) return;
		this._orbStunBusy = true; this.updateOrbCard();
		return zrpc.callStunCheck().then(function(res) {
			if (!res || res.success === false) throw new Error((res && res.error) || Ltxt('STUN 探测失败', 'STUN probe failed'));
			self._orbStun = res;
			if (self.health && self.health.gateway) self.health.gateway.stun = res;
			if (res.fullcone) toast(Ltxt('NAT 类型：Fullcone (NAT1)', 'NAT Type: Fullcone (NAT1)'), 'ok');
			else if (res.ok) toast(Ltxt('NAT 类型：Symmetric (' + (res.unique_ports || 0) + ' 端口)', 'NAT Type: Symmetric (' + (res.unique_ports || 0) + ' ports)'), 'warn');
			else toast(Ltxt('NAT 探测失败或无明确结论', 'NAT probe inconclusive'), 'warn');
		}).catch(function(err) {
			self._orbStun = { ok: false, fullcone: false, error: (err && err.message) || '' };
			toast(Ltxt('STUN 探测失败: ', 'STUN probe failed: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() { self._orbStunBusy = false; self.updateOrbCard(); });
	},

	handleToggleIpv6: function(btn) {
		var self = this, next = !(this.dash && this.dash.ipv6_on);
		if (btn) btn.disabled = true;
		return zrpc.callIpv6Set(next ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			toast(next ? Ltxt('IPv6 双栈已开启', 'IPv6 enabled') : Ltxt('IPv6 已关闭（纯 IPv4 模式）', 'IPv6 disabled (IPv4 only)'), 'ok');
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); })
			.catch(function(err) { toast(Ltxt('IPv6 切换失败: ', 'IPv6 toggle failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn) btn.disabled = false; });
	},

	handleTogglePanic: function(btn) {
		var self = this, next = !(this.dash && this.dash.panic_on);
		if (btn) btn.disabled = true;
		return zrpc.callPanic(next ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			toast(next ? Ltxt('陌生设备隔离已开启 (' + (res.blocked || 0) + ' 台)', 'Lockdown enabled (' + (res.blocked || 0) + ' blocked)') : Ltxt('已解除陌生设备隔离', 'Lockdown disabled'), next ? 'warn' : 'ok');
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); })
			.catch(function(err) { toast(Ltxt('隔离操作失败: ', 'Lockdown failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn) btn.disabled = false; });
	},

	handleToggleAdblock: function(btn, silentUndo, forceEnable) {
		var self = this;
		if (this.dash && this.dash.adblock_feature === false) return;
		var currentlyBypassed = !!(this.dash && this.dash.adblock_enabled === false);
		var nextEnable = (typeof forceEnable === 'boolean') ? forceEnable : currentlyBypassed;
		if (btn) btn.disabled = true;
		return zrpc.callDomainToggle(nextEnable ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			if (self.dash) self.dash.adblock_enabled = nextEnable;
			var toastOpts = silentUndo ? null : {
				actionLabel: Ltxt('撤销', 'Undo'),
				onAction: function() { return self.handleToggleAdblock(null, true, !nextEnable); }
			};
			toast(nextEnable ? Ltxt('已关闭广告放行，DNS 广告防护已恢复', 'DNS Adblock resumed') : Ltxt('已开启广告放行（DNS 防护将保持停用，再次点击恢复）', 'Ads allowed (DNS Adblock off until toggled)'), nextEnable ? 'ok' : 'warn', toastOpts);
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); })
			.catch(function(err) { toast(Ltxt('广告放行切换失败: ', 'Adblock toggle failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn && !(self.dash && self.dash.adblock_feature === false)) btn.disabled = false; });
	},

	destroy: function() {
		if (this._teardown) { this._teardown(); this._teardown = null; }
	},

	bindEvents: function() {
		if (this._boundWindowEvents) return;
		this._boundWindowEvents = true;
		var self = this;
		if (window.ZoraShell && typeof window.ZoraShell.registerCommandProvider === 'function') {
			window.ZoraShell.registerCommandProvider('overview', function() {
				var out = [], gAct = Ltxt('网关快捷操作', 'Gateway Quick Actions'), gDev = Ltxt('局域网终端', 'LAN Clients');
				var abBypassed = !!(self.dash && self.dash.adblock_enabled === false);
				if (!(self.dash && self.dash.adblock_feature === false)) {
					out.push({ id: 'gw:adblock', icon: 'shield', group: gAct, title: abBypassed ? Ltxt('恢复 DNS 广告防护', 'Resume DNS Adblock') : Ltxt('开启广告放行（停用 DNS 拦截）', 'Allow Ads (Disable DNS Adblock)'), kbd: 'DNS', search: 'adblock adguard ads dns allow bypass 广告 放行 拦截 屏蔽', run: function() { self.handleToggleAdblock(dom.byId('zora-act-adblock')); } });
				}
				if (self.zwidgets && typeof self.zwidgets.openSplitDrawer === 'function') {
					out.push({ id: 'gw:splitip', icon: 'action', group: gAct, title: Ltxt('打开出口分流自检 (国内 / 海外 / ASN)', 'Open Split-Routing IP Check'), kbd: 'IP', search: 'split ip asn skk proxy check 分流 自检 出口 延迟', run: function() { self.zwidgets.openSplitDrawer(); } });
				}
				out.push({ id: 'gw:sync', icon: 'shield', group: gAct, title: Ltxt('刷新并校验防火墙规则', 'Re-sync Firewall Rules'), kbd: 'Sync', search: 'sync firewall nft rules 刷新 规则 对账 防火墙', run: function() { self.handleSync(dom.byId('zora-act-sync')); } });
				out.push({ id: 'gw:panic', icon: 'shield', group: gAct, title: (self.dash && self.dash.panic_on) ? Ltxt('解除陌生设备隔离', 'Disable Lockdown') : Ltxt('开启陌生设备隔离', 'Enable Lockdown'), kbd: 'Guard', search: 'panic lockdown stranger block 陌生 隔离 封禁', run: function() { self.handleTogglePanic(dom.byId('zora-act-panic')); } });
				var seen = {};
				asArr(self.devInv).slice(0, 24).forEach(function(d) {
					var mac = String(d.mac || '').toLowerCase(), ip = String(d.ip || '');
					var key = mac || ip; if (!key || seen[key]) return; seen[key] = true;
					var nm = zrpc.stripEmoji(d.host || d.vendor || '') || ip || mac;
					out.push({
						id: 'dev:' + key, icon: 'device', iconHtml: zicons.deviceBadgeHTML(d, 18, 'is-micro'), group: gDev,
						title: nm, kbd: ip || mac, search: (nm + ' ' + ip + ' ' + mac + ' ' + (d.vendor || '')).toLowerCase(),
						run: function() { self.openInspector(ip, mac, false, d); }
					});
				});
				return out;
			});
		}
		var teardown = function() {
			if (window.ZoraShell && typeof window.ZoraShell.registerCommandProvider === 'function') window.ZoraShell.registerCommandProvider('overview', null);
			if (self._onPollChanged) window.removeEventListener('zora:poll-changed', self._onPollChanged);
			if (self._onSlowPollChanged) window.removeEventListener('zora:slow-poll-changed', self._onSlowPollChanged);
			if (self._onTimeSlice) window.removeEventListener('zora:time-slice', self._onTimeSlice);
			if (self._onTimeSlice) self._onTimeSlice = null;
			if (self._onOpenSettings) window.removeEventListener('zora:open-settings', self._onOpenSettings);
			if (self._onOpenSettings) self._onOpenSettings = null;
			self.stopUptimeTicker(); self.disconnectCardObserver(); cancelAllTweens(self._tweens);
			if (self.zwidgets && typeof self.zwidgets.destroy === 'function') self.zwidgets.destroy();
			if (self.zlivechart && self.zlivechart.destroy) self.zlivechart.destroy();
			if (self.zproxymap && self.zproxymap.destroy) self.zproxymap.destroy();
			if (self.settingsCtrl && typeof self.settingsCtrl.destroy === 'function') self.settingsCtrl.destroy();
		};
		this._teardown = teardown;
		this._onTimeSlice = function(ev) {
			var d = (ev && ev.detail) || {}, ts = Number(d.ts);
			if (!isFinite(ts) || ts <= 0) return;
			var winSec = (d && Number(d.windowSec) > 0) ? Number(d.windowSec) : 30;
			self.openTimeSliceDrawer(ts, d.source || '', winSec);
		};
		window.addEventListener('zora:time-slice', this._onTimeSlice);
		this._onOpenSettings = function(ev) {
			var d = (ev && ev.detail) || {};
			var sec = zsettings.normalizeSection(d.section || d.tab || 'feeds');
			if (d.focus) window.__zoraPendingSettingsFocus = String(d.focus);
			if (d.anchor) window._zoraSettingsAnchor = (typeof d.anchor === 'string') ? { id: d.anchor } : d.anchor;
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else {
				self.closeInspector(true); self.closeTrendDrawer(true); self.closeWidgetDrawer(true); self.closeTimeSliceDrawer(true); self.closeRangePopover(true);
				if (self.zwidgets) self.zwidgets.closeAllOverlays(true);
				if (self.zproxymap) self.zproxymap.closeOverlays(true);
			}
			self.switchSurface('settings', false, sec);
		};
		window.addEventListener('zora:open-settings', this._onOpenSettings);
		window.addEventListener('zora:navigate', function(ev) { if (!ev || !ev.detail) return; var r = parseRoute(ev.detail.sub || ''); self.switchSurface(r.surface, r.edit, r.section, true); });
		window.addEventListener('zora:toggle-bento-edit', function() { if (self.surface !== 'dashboard') self.switchSurface('dashboard', true, 'appearance', false); else self.setEditMode(!self.editMode); });
		var onRouteSync = function() { var r = parseRoute(window.location.hash); self.switchSurface(r.surface, r.edit, r.section, true); };
		window.addEventListener('hashchange', onRouteSync);
		window.addEventListener('popstate', onRouteSync);
		window.addEventListener('zora:overlays-close', function() {
			self.closeInspector(false); self.closeTrendDrawer(false); self.closeWidgetDrawer(false); self.closeTimeSliceDrawer(false); self.closeRangePopover(false);
			if (self.zwidgets) self.zwidgets.closeAllOverlays(false);
			if (self.zproxymap) self.zproxymap.closeOverlays(false);
		});
		document.addEventListener('keydown', function(ev) {
			if (!ev || ev.key !== 'Escape') return;
			var cmd = dom.byId('zora-cmd-palette'); if (cmd && !cmd.hidden) return;
			var picker = dom.byId('zora-icon-picker'); if (picker && !picker.hidden) return;
			var clsModal = dom.byId('zora-classify-modal');
			if (clsModal && clsModal.classList.contains('is-open') && self.zwidgets && self.zwidgets._classifyKeepInspector) {
				var clsList = dom.byId('zora-cls-app-list'); if (clsList && !clsList.hidden) return;
				ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); self.zwidgets.closeClassifyModal(); return;
			}
			if (self.drawerEl && self.drawerEl.classList.contains('is-open') && self._inspStack && self._inspStack.length > 1) {
				ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); self.popInspector();
			}
		}, true);
		this._onPollChanged = function(ev) {
			var d = (ev && ev.detail) || {};
			var key = d.key || 'poll_sec';
			if (key === 'poll_sec') {
				var sec = (d.sec !== undefined && d.sec !== null) ? Number(d.sec) : zrpc.getPollIntervalSec();
				var cur = zrpc.getPollIntervalSec();
				if (sec !== cur && !d.fromSetter) self.pollSec = zrpc.setPollIntervalSec(sec, !!d.skipRemote);
				else {
					self.pollSec = cur;
					if (!d.skipRemote && !d.fromSetter) zrpc.syncRemotePrefs({ poll_sec: cur });
				}
				self.pollTick = 0;
				if (self.surface === 'dashboard') { self.updateClientsHeader(); }
			} else if (key === 'slow_poll_sec') {
				var sp = (d.sec !== undefined && d.sec !== null) ? Number(d.sec) : readSlowPollSec();
				self.applySlowPollSec(sp);
			} else if (key === 'dns_poll_sec') {
				if (self.zwidgets && typeof self.zwidgets.syncDnsLiveTimer === 'function') self.zwidgets.syncDnsLiveTimer();
			} else if (key === 'site_probe_sec') {
				if (self.zwidgets && typeof self.zwidgets.syncWpSiteTimer === 'function') self.zwidgets.syncWpSiteTimer();
			} else if (key === 'history_poll_sec') {
				if (self.zlivechart && typeof self.zlivechart.onHistoryPollChanged === 'function') self.zlivechart.onHistoryPollChanged();
			}
		};
		window.addEventListener('zora:poll-changed', this._onPollChanged);
		this._onSlowPollChanged = function(ev) {
			var sec = (ev && ev.detail && ev.detail.sec !== undefined && ev.detail.sec !== null) ? Number(ev.detail.sec) : readSlowPollSec();
			self.applySlowPollSec(sec);
		};
		window.addEventListener('zora:slow-poll-changed', this._onSlowPollChanged);
		window.addEventListener('zora:reset-bento', function() {
			self.layout = zrpc.resetBentoLayout(); self.bentoLayout = self.layout;
			if (self.surface === 'dashboard') { self.rebuildBentoGrid(); self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); }); }
		});
		window.addEventListener('zora:lang-changed', function() {
			self.buildEditToolbar();
			if (window.ZoraShell && window.ZoraShell.closeOverlays) window.ZoraShell.closeOverlays();
			else { self.closeRangePopover(false); var svcPop = dom.byId('zora-svc-popover'); if (svcPop) dismissDynamicOverlay(svcPop); }
			self.mountWidgetDrawer(); self.mountDeviceDrawer(); self.mountTrendDrawer(); self.mountTimeSliceDrawer();
			if (self.zwidgets && self.zwidgets.mountOverlays) self.zwidgets.mountOverlays();
			if (self.zproxymap && self.zproxymap.mountOverlays) self.zproxymap.mountOverlays();
			if (self.surface === 'dashboard') { self.rebuildBentoGrid(); self.updateAllWidgets(true); }
			else if (self.surface === 'settings' && self.settingsCtrl) self.settingsCtrl.mount(self.settingsWrapEl, self.settingsSection);
		});
		this._onVisibilityChange = function() {
			if (self.rootEl && !document.body.contains(self.rootEl)) { document.removeEventListener('visibilitychange', self._onVisibilityChange); teardown(); return; }
			if (!document.hidden && self.surface === 'dashboard') {
				self.tickUptimeDisplay();
				if (!self.livePaused && Date.now() - self.lastSlowFetch >= self.getSlowPollMs()) self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			}
		};
		document.addEventListener('visibilitychange', this._onVisibilityChange);
		if (this._onBeforeUnload) window.removeEventListener('beforeunload', this._onBeforeUnload);
		this._onBeforeUnload = teardown;
		window.addEventListener('beforeunload', this._onBeforeUnload);
		window.addEventListener('storage', function(ev) {
			if (!ev || !ev.key) return;
			if (ev.key === 'zora_poll_sec') {
				self.pollSec = zrpc.getPollIntervalSec(); self.pollTick = 0;
				if (self.surface === 'dashboard') self.updateClientsHeader();
				if (window.ZoraShell && window.ZoraShell.syncStudioUI) window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'poll_sec', sec: self.pollSec, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_slow_poll_sec') {
				self.applySlowPollSec(readSlowPollSec());
				if (window.ZoraShell && window.ZoraShell.syncStudioUI) window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:slow-poll-changed', { detail: { sec: self.slowPollSec } }));
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'slow_poll_sec', sec: self.slowPollSec, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_dns_poll_sec') {
				var dp = (typeof zrpc.getDnsPollSec === 'function') ? zrpc.getDnsPollSec() : 3;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'dns_poll_sec', sec: dp, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_history_poll_sec') {
				var hp = (typeof zrpc.getHistoryPollSec === 'function') ? zrpc.getHistoryPollSec() : 15;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'history_poll_sec', sec: hp, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_site_probe_sec') {
				var wp = (typeof zrpc.getSiteProbeSec === 'function') ? zrpc.getSiteProbeSec() : 30;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'site_probe_sec', sec: wp, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_evlog_poll_sec') {
				var ep = (typeof zrpc.getEvlogPollSec === 'function') ? zrpc.getEvlogPollSec() : 3;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'evlog_poll_sec', sec: ep, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === zrpc.BENTO_STORAGE_KEY) {
				var prevVis = {};
				asArr(self.layout).forEach(function(w) { prevVis[w.id] = w.visible !== false; });
				self.layout = zrpc.loadBentoLayout(); self.bentoLayout = self.layout;
				if (self.surface === 'dashboard') {
					var needRefetch = self.layout.some(function(w) { return w.visible !== false && !prevVis[w.id]; });
					self.rebuildBentoGrid(); self.updateAllWidgets(true);
					if (needRefetch) self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}
			} else if (ev.key === 'zora_theme_pref' || ev.key === 'zora_mode') {
				var p = (ev.newValue === 'light' || ev.newValue === 'dark' || ev.newValue === 'auto') ? ev.newValue : 'auto';
				var resolved = p === 'auto' ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p;
				document.documentElement.setAttribute('data-zora-pref', p);
				document.documentElement.setAttribute('data-zora-mode', resolved);
				document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
				if (window.ZoraShell && window.ZoraShell.syncThemeButton) window.ZoraShell.syncThemeButton();
				if (window.ZoraShell && window.ZoraShell.syncStudioUI) window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: p, mode: resolved } }));
			} else if (ev.key === 'zora_surface') {
				if (typeof zrpc.applySurfaceMode === 'function') zrpc.applySurfaceMode(ev.newValue || 'flat');
				else {
					var sf = String(ev.newValue || '').trim().toLowerCase() === 'liquid' ? 'liquid' : 'flat';
					document.documentElement.setAttribute('data-zora-surface', sf);
					window.dispatchEvent(new CustomEvent('zora:surface-changed', { detail: { surface: sf } }));
				}
			}
		});
		window.addEventListener('resize', function() {
			var listEl = self.byId('zora-active-clients');
			if (listEl) { var cfg = self.getWidgetCfg('clients') || { w: 8, h: 2 }; listEl.classList.toggle('is-compact-cards', window.innerWidth <= 760 || cfg.w <= 6); }
		});
	}
});
