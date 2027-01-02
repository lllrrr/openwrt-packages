'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';

var esc = dom.esc;
var fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate, toast = zrpc.toast;
var setTextIf = dom.setTextIf;
var hEl = dom.el, hRow = dom.row, hPill = dom.pill;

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
function hStatus(text, tone, attrs) {
	var a = Object.assign({}, attrs || {});
	a['class'] = 'z-status' + (tone ? (' ' + tone) : '') + (a['class'] ? (' ' + a['class']) : '');
	return hEl('span', a, '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(text) + '</span>');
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
	var iec = (typeof zrpc.getByteUnitMode === 'function' && zrpc.getByteUnitMode() === 'iec');
	var base = iec ? 1024 : 1000;
	var u = iec ? ['B', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei'] : ['B', 'K', 'M', 'G', 'T', 'P', 'E'], i = 0;
	while (Math.abs(n) >= base && i < u.length - 1) { n /= base; i++; }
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
	return '<span class="zora-dir-dn">' + zicons.ARROW_DN + esc(fn(dn)) + '</span>' + mid + '<span class="zora-dir-up">' + zicons.ARROW_UP + esc(fn(up)) + '</span>';
}

function buildLiveRatePillHtml(upBps, dnBps) {
	var ub = Number(upBps) || 0, db = Number(dnBps) || 0;
	if (ub + db <= 0) return '';
	return '<span class="zora-lf-rate tabular" data-tip="' + esc(Ltxt('实时速率: ↓ ' + fmtRate(db) + ' · ↑ ' + fmtRate(ub), 'Live: ↓ ' + fmtRate(db) + ' · ↑ ' + fmtRate(ub))) + '">' +
		(db > 0 ? '<span class="zora-dir-dn">' + zicons.ARROW_DN + ' ' + esc(fmtRate(db)) + '</span>' : '') +
		(ub > 0 ? '<span class="zora-dir-up">' + zicons.ARROW_UP + ' ' + esc(fmtRate(ub)) + '</span>' : '') +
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
var DSCP_PILL_MAP = {
	EF: 'is-dscp-ef',
	CS5: 'is-dscp-cs5',
	CS4: 'is-dscp-cs4',
	AF41: 'is-dscp-af41',
	CS0: 'is-dscp-cs0',
	AF11: 'is-dscp-af11',
	CS2: 'is-dscp-cs2',
	CS1: 'is-dscp-cs1'
};
function dscpPillCls(name, strict) {
	var u = String(name || '').trim().toUpperCase();
	if (DSCP_PILL_MAP[u]) return DSCP_PILL_MAP[u];
	if (strict) return '';
	if (!u) return 'is-dscp-cs0';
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
	if (!isSched) return hStatus(T('da.blocked'), blkActive === false ? 'is-muted' : 'is-danger');
	var rng = fmtScheduleRange(schedObj);
	return blkActive ? hStatus(T('da.sched_blocking') + ' ' + rng, 'is-danger tabular') : hStatus(T('da.sched_waiting') + ' ' + rng, 'is-warn tabular');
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
function parseRoute(rawHash, normalizeSection) {
	var h = String(rawHash || '').replace(/^#/, '');
	if (!h || h === 'dashboard' || h === 'overview') return { surface: 'dashboard', edit: false, section: 'appearance' };
	if (h === 'edit') return { surface: 'dashboard', edit: true, section: 'appearance' };
	if (h === 'settings') return { surface: 'settings', edit: false, section: 'appearance' };
	if (h.indexOf('settings:') === 0) {
		var rawSec = h.slice(9);
		return { surface: 'settings', edit: false, section: typeof normalizeSection === 'function' ? normalizeSection(rawSec) : (rawSec || 'appearance') };
	}
	var legacy = { guard: 'guard', ips: 'guard', logs: 'guard', feeds: 'feeds', qos: 'qos', tags: 'qos', apps: 'qos', wg: 'wg', tunnel: 'wg', notify: 'notify', alerts: 'notify', system: 'system' };
	return legacy[h] ? { surface: 'settings', edit: false, section: legacy[h] } : { surface: 'dashboard', edit: false, section: 'appearance' };
}

return baseclass.extend({
	T: T,
	isEn: isEn,
	Ltxt: Ltxt,
	Tf: Tf,
	syncSegSlidersSafe: syncSegSlidersSafe,
	getDepApi: getDepApi,
	fmtSliceTs: fmtSliceTs,
	fmtSliceShortTs: fmtSliceShortTs,
	fmtGeoFlag: fmtGeoFlag,
	fmtCountryFlag: fmtCountryFlag,
	fmtGeoHtml: fmtGeoHtml,
	fmtCountryHtml: fmtCountryHtml,
	readSlowPollSec: readSlowPollSec,
	hasZoraCore: hasZoraCore,
	hBtn: hBtn,
	hStatus: hStatus,
	hEmpty: hEmpty,
	hSkel: hSkel,
	makeIconBtn: makeIconBtn,
	actIcoBtn: actIcoBtn,
	bindActivate: bindActivate,
	APP_WORD_OVERRIDES: APP_WORD_OVERRIDES,
	formatAppName: formatAppName,
	fmtBytesCompact: fmtBytesCompact,
	readAppQuad: readAppQuad,
	fmtDirTip: fmtDirTip,
	fmtDirCompact: fmtDirCompact,
	buildLiveRatePillHtml: buildLiveRatePillHtml,
	ingressTagTitle: ingressTagTitle,
	ingressTagHtml: ingressTagHtml,
	setInspMetaWithRate: setInspMetaWithRate,
	calcAppBarPcts: calcAppBarPcts,
	buildAppBarHtml: buildAppBarHtml,
	DA_PALETTE: DA_PALETTE,
	fmtMins: fmtMins,
	fmtHHMM: fmtHHMM,
	fmtHHMMSS: fmtHHMMSS,
	isDomainHost: isDomainHost,
	dscpPillCls: dscpPillCls,
	securityPillCls: securityPillCls,
	VALID_SORTS: VALID_SORTS,
	SVG_LIVE_PLAY: SVG_LIVE_PLAY,
	SVG_LIVE_PAUSE: SVG_LIVE_PAUSE,
	SVG_CHEVRON_RIGHT: SVG_CHEVRON_RIGHT,
	SVG_CHEVRON_DOWN: SVG_CHEVRON_DOWN,
	SVG_ARROW_LEFT: SVG_ARROW_LEFT,
	SVG_COPY: SVG_COPY,
	SVG_REFRESH: SVG_REFRESH,
	SVG_BENTO_GRID: SVG_BENTO_GRID,
	SVG_SEARCH: SVG_SEARCH,
	SVG_CLOSE_X: SVG_CLOSE_X,
	SVG_SHIELD_OK: SVG_SHIELD_OK,
	SVG_CLOCK: SVG_CLOCK,
	SVG_GATEWAY_HOST: SVG_GATEWAY_HOST,
	SVG_EDIT_PEN: SVG_EDIT_PEN,
	SVG_SETTINGS_SM: SVG_SETTINGS_SM,
	SVG_APPS_CAL: SVG_APPS_CAL,
	ACT_SVG_ATTRS: ACT_SVG_ATTRS,
	ACT_ICO_SHIELD_CHECK: ACT_ICO_SHIELD_CHECK,
	ACT_ICO_BAN: ACT_ICO_BAN,
	ACT_ICO_UNLOCK: ACT_ICO_UNLOCK,
	rangeTriggerInner: rangeTriggerInner,
	parseSchedule: parseSchedule,
	fmtScheduleRange: fmtScheduleRange,
	fmtScheduleDays: fmtScheduleDays,
	buildScheduleStr: buildScheduleStr,
	buildBlockStatusBadge: buildBlockStatusBadge,
	buildSchedEditorHtml: buildSchedEditorHtml,
	bindSchedEditor: bindSchedEditor,
	copyText: copyText,
	dismissDynamicOverlay: dismissDynamicOverlay,
	positionAnchoredPopover: positionAnchoredPopover,
	fmtOrbHwInfo: fmtOrbHwInfo,
	parseRoute: parseRoute
});
