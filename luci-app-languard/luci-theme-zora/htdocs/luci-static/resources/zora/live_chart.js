'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.ui_controls as zui';

var esc = zrpc.esc, fmtRate = zrpc.fmtRate, fmtBytes = zrpc.fmtBytes;

var MAX_SAMPLES = 180, MIN_ZOOM_SEC = 180, MAX_ZOOM_SEC = 365 * 86400;
var SERIES_CACHE_TTL_SPAN = 8000, SERIES_CACHE_TTL_ZOOM = 30000;
function getSeriesRefreshMs() {
	return ((typeof zrpc.getHistoryPollSec === 'function') ? zrpc.getHistoryPollSec() : 15) * 1000;
}
var SCRUB_CACHE_TTL_MS = 5 * 60 * 1000, SCRUB_FAIL_BACKOFF_MS = 30000, SCRUB_MAX_SPAN_SEC = 180 * 86400;
var SCRUB_SVG_W = 540, SCRUB_SVG_H = 28;
var SVG_W = 540, SVG_PAD_R = 12, SVG_PLOT_W = SVG_W - SVG_PAD_R, SVG_H = 180, SVG_MID_Y = 90, SVG_PAD_Y = 6, SVG_MIN_Y = 4, SVG_MAX_Y = 176;

var SPAN_SECONDS = { '3m': 180, '1h': 3600, '24h': 86400, '7d': 7 * 86400, '30d': 30 * 86400, '90d': 90 * 86400, '180d': 180 * 86400, 'all': 365 * 86400, 'custom': 14 * 86400 };
var SPAN_OPTIONS = [
	{ k: '3m', zh: '实时', en: 'Live (3m)', szh: '实时', sen: 'Live (3m)' },
	{ k: '1h', zh: '1 小时', en: '1h', szh: '1 小时', sen: '1h' },
	{ k: '24h', zh: '24 小时', en: '24h', szh: '24 小时', sen: '24h' },
	{ k: '7d', zh: '7 天', en: '7d', szh: '7 天', sen: '7d' },
	{ k: '30d', zh: '30 天', en: '30d', szh: '30 天', sen: '30d' },
	{ k: '90d', zh: '90 天', en: '90d', szh: '90 天', sen: '90d' },
	{ k: '180d', zh: '半年 (180天)', en: '180d', szh: '半年', sen: '180d' },
	{ k: 'all', zh: '全部历史', en: 'All history', szh: '全部历史', sen: 'All' },
	{ k: 'custom', zh: '自定义时间段…', en: 'Custom range…', szh: '自定义', sen: 'Custom' }
];

function normalizeSpan(span) { return SPAN_SECONDS[span] ? span : '3m'; }
function normalizeMode(mode) { return (mode === '4way' || mode === 'proxy' || mode === 'direct') ? mode : '4way'; }

function isIecUnit() {
	return typeof zrpc.getByteUnitMode === 'function' && zrpc.getByteUnitMode() === 'iec';
}

function fmtAxisRate(bytesPerSec) {
	var v = Number(bytesPerSec) || 0;
	if (v <= 0) return '0';
	var iec = isIecUnit(), base = iec ? 1024 : 1000, b2 = base * base, b3 = b2 * base;
	if (v < base) return Math.round(v) + 'B';
	if (v < b2) { var kb = v / base; return (kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')) + (iec ? 'Ki' : 'K'); }
	if (v < b3) { var mb = v / b2; return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + (iec ? 'Mi' : 'M'); }
	return (v / b3).toFixed(1) + (iec ? 'Gi' : 'G');
}

function fmtRateCompact(bytesPerSec) {
	var v = Number(bytesPerSec) || 0;
	if (v <= 0) return '0B';
	var iec = isIecUnit(), base = iec ? 1024 : 1000, b2 = base * base, b3 = b2 * base;
	if (v < base) return Math.round(v) + 'B';
	if (v < b2) { var kb = v / base; return (kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')) + (iec ? 'Ki' : 'K'); }
	if (v < b3) { var mb = v / b2; return (mb >= 100 ? Math.round(mb) : (mb >= 10 ? mb.toFixed(1) : mb.toFixed(2))) + (iec ? 'Mi' : 'M'); }
	return (v / b3).toFixed(2) + (iec ? 'Gi' : 'G');
}

function fmtBytesCompact(bytes) {
	var v = Number(bytes) || 0;
	if (!isFinite(v) || v <= 0) return '0B';
	var iec = isIecUnit(), base = iec ? 1024 : 1000;
	var tBase = Math.pow(base, 4), pBase = Math.pow(base, 5), eBase = Math.pow(base, 6);
	if (v >= eBase) return (v / eBase).toFixed(1).replace(/\.0$/, '') + (iec ? 'Ei' : 'E');
	if (v >= pBase) return (v / pBase).toFixed(1).replace(/\.0$/, '') + (iec ? 'Pi' : 'P');
	if (v >= tBase) return (v / tBase).toFixed(1).replace(/\.0$/, '') + (iec ? 'Ti' : 'T');
	return fmtRateCompact(v);
}

function mkSvg(sz, attrs, body) { return '<svg width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" ' + attrs + ' aria-hidden="true">' + body + '</svg>'; }
var SVG_PAUSE_ICON = mkSvg(13, 'fill="currentColor"', '<rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/>');
var SVG_PLAY_ICON = mkSvg(13, 'fill="currentColor"', '<polygon points="6 4 20 12 6 20 6 4"/>');
var SVG_SCALE_SYM = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', '<line x1="3" y1="12" x2="21" y2="12"/><polyline points="8 7 12 3 16 7"/><line x1="12" y1="3" x2="12" y2="9"/><polyline points="8 17 12 21 16 17"/><line x1="12" y1="21" x2="12" y2="15"/>');
var SVG_SCALE_SPLIT = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', '<line x1="3" y1="12" x2="21" y2="12" stroke-dasharray="2 2"/><polyline points="5 6 8 3 11 6"/><line x1="8" y1="3" x2="8" y2="10"/><polyline points="13 18 16 21 19 18"/><line x1="16" y1="21" x2="16" y2="14"/>');
var ZB_ATTRS = 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"';
var SVG_CHEVRON_LEFT = mkSvg(11, ZB_ATTRS, '<polyline points="15 18 9 12 15 6"/>');
var SVG_CHEVRON_RIGHT = mkSvg(11, ZB_ATTRS, '<polyline points="9 18 15 12 9 6"/>');
var SVG_MINUS = mkSvg(11, ZB_ATTRS, '<line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_PLUS = mkSvg(11, ZB_ATTRS, '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_TS_INSPECT = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', '<circle cx="12" cy="12" r="7"/><path d="M12 8v8M8 12h8"/><path d="m17.6 17.6 2.9 2.9"/>');
var SVG_CALENDAR = mkSvg(12, 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"', '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>');

function byId(ov, id) { return (ov && typeof ov.byId === 'function') ? ov.byId(id) : document.getElementById(id); }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function toDate(ts) { var n = Number(ts) || 0; return n ? new Date(n * 1000) : null; }
function fmtClockFull(ts) { var d = toDate(ts); return d ? (pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())) : '--:--:--'; }
function fmtClockHM(ts) { var d = toDate(ts); return d ? (pad2(d.getHours()) + ':' + pad2(d.getMinutes())) : '--:--'; }
function fmtClockHour(ts) { var d = toDate(ts); return d ? (pad2(d.getHours()) + ':00') : '--:00'; }
function fmtDateOnly(ts) { var d = toDate(ts); return d ? (pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())) : '--'; }
function fmtDateFull(ts) { var d = toDate(ts); return d ? (d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())) : '--'; }
function fmtDateShortYear(ts) { var d = toDate(ts); return d ? (String(d.getFullYear()).slice(-2) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())) : '--'; }
function fmtDateHour(ts) { var d = toDate(ts); return d ? (pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':00') : '--'; }
function fmtDateHM(ts) { var d = toDate(ts); return d ? (pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())) : '--'; }
function fmtDateHMS(ts) { var d = toDate(ts); return d ? (pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())) : '--'; }
function fmtInputDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function defaultCustomDates() { var e = new Date(); return { from: fmtInputDate(new Date(e.getTime() - 14 * 86400000)), to: fmtInputDate(e) }; }
function parseLocalDate(str, isEnd) {
	var m = String(str || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!m) return 0;
	var ts = Math.floor(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), isEnd ? 23 : 0, isEnd ? 59 : 0, isEnd ? 59 : 0, 0).getTime() / 1000);
	return isFinite(ts) && ts > 0 ? ts : 0;
}
function isSameLocalDay(tsA, tsB) {
	var a = new Date(tsA * 1000), b = new Date(tsB * 1000);
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function fmtAxisTime(ts, windowSec, resolution) {
	if (!ts) return '--';
	if (resolution === '1s' || windowSec <= 600) return fmtClockFull(ts);
	if (windowSec <= 86400) return fmtClockHM(ts);
	if (windowSec <= 7 * 86400) return fmtDateHour(ts);
	return windowSec > 365 * 86400 ? fmtDateShortYear(ts) : fmtDateOnly(ts);
}
function fmtHoverTime(ts, resolution, isLive) {
	if (!ts) return '--';
	var nowSec = Math.floor(Date.now() / 1000);
	if (resolution === '1d') return ((new Date(ts * 1000)).getFullYear() !== (new Date()).getFullYear()) ? fmtDateFull(ts) : fmtDateOnly(ts);
	if (resolution === '1h') return isSameLocalDay(ts, nowSec) ? fmtClockHour(ts) : fmtDateHour(ts);
	if (resolution === '1m') return isSameLocalDay(ts, nowSec) ? fmtClockHM(ts) : fmtDateHM(ts);
	if (isLive) return fmtClockFull(ts);
	return isSameLocalDay(ts, nowSec) ? fmtClockFull(ts) : fmtDateHMS(ts);
}
function fmtWindowRange(startTs, endTs, resolution) {
	if (!startTs || !endTs) return '--';
	if (isSameLocalDay(startTs, endTs)) return (resolution === '1s') ? (fmtDateHMS(startTs) + ' – ' + fmtClockFull(endTs)) : (fmtDateHM(startTs) + ' – ' + fmtClockHM(endTs));
	if ((endTs - startTs) <= 7 * 86400) return fmtDateHM(startTs) + ' – ' + fmtDateHM(endTs);
	return ((new Date(startTs * 1000)).getFullYear() !== (new Date(endTs * 1000)).getFullYear()) ? (fmtDateFull(startTs) + ' – ' + fmtDateFull(endTs)) : (fmtDateOnly(startTs) + ' – ' + fmtDateOnly(endTs));
}
function fmtScrubTick(ts, domainSec) {
	if (!ts) return '--';
	if (domainSec <= 3600) return fmtClockHM(ts);
	if (domainSec <= 2 * 86400) return fmtDateHM(ts);
	return domainSec > 365 * 86400 ? fmtDateShortYear(ts) : fmtDateOnly(ts);
}
function fallbackStepForRes(res) { return res === '1s' ? 1 : (res === '1h' ? 3600 : (res === '1d' ? 86400 : 60)); }
function spanDisplayLabel(span, en) {
	var sp = normalizeSpan(span);
	for (var i = 0; i < SPAN_OPTIONS.length; i++) if (SPAN_OPTIONS[i].k === sp) return en ? SPAN_OPTIONS[i].sen : SPAN_OPTIONS[i].szh;
	return String(sp || '');
}
function nonNeg(v) { var n = Number(v); return (isFinite(n) && n > 0) ? n : 0; }
function prefersReducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }

function isElInView(el) {
	if (!el) return true;
	var card = el._zoraCard;
	if (!card || !card.isConnected) { card = (el.closest && el.closest('.bento-card')) || null; el._zoraCard = card; }
	return card ? (card._zoraInView !== false) : true;
}

function setAttrIf(el, k, v) { if (el) { var s = String(v == null ? '' : v); if (el.getAttribute(k) !== s) el.setAttribute(k, s); } }
function setClassIf(el, v) { if (el) { var s = String(v == null ? '' : v); if (el.className !== s) el.className = s; } }
function setStyleIf(el, prop, v) { if (el) { var s = String(v == null ? '' : v); if (el.style[prop] !== s) el.style[prop] = s; } }
function setTitleIf(el, v) { if (el) { var s = String(v == null ? '' : v); if (el.title !== s) el.title = s; } }
function setTextIf(el, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (s === '') { if (el.textContent !== '') el.textContent = ''; return; }
	if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) { if (el.firstChild.nodeValue !== s) el.firstChild.nodeValue = s; }
	else if (el.textContent !== s) el.textContent = s;
}
function readFastText(el) { return !el ? '' : ((el.childNodes.length === 1 && el.firstChild.nodeType === 3) ? el.firstChild.nodeValue : el.textContent); }
function syncSpans(el, labels, clsFn) {
	if (!el) return;
	while (el.children.length > labels.length) el.removeChild(el.lastElementChild);
	while (el.children.length < labels.length) el.appendChild(document.createElement('span'));
	for (var i = 0; i < labels.length; i++) {
		if (clsFn) setClassIf(el.children[i], clsFn(i));
		setTextIf(el.children[i], labels[i]);
	}
}

function cancelTween(store, key) { if (store) delete store[key]; }
function cancelTweens(store, keys) { for (var i = 0; i < keys.length; i++) cancelTween(store, keys[i]); }
function cancelAllTweens(store) { if (store) cancelTweens(store, Object.keys(store)); }
function tweenNum(store, key, el, targetVal, fmtFn) {
	if (!el || !store) return;
	var target = Number(targetVal); if (!isFinite(target)) target = 0;
	store[key] = { cur: target, el: el };
	setTextIf(el, fmtFn(target));
}

function normalizeSample(raw) {
	if (!raw || typeof raw !== 'object') return null;
	var ts = Math.floor(Number(raw.ts) || 0); if (ts <= 0) return null;
	var dd = nonNeg(raw.dd), du = nonNeg(raw.du), pd = nonNeg(raw.pd), pu = nonNeg(raw.pu);
	var dn = raw.dn != null ? Math.max(dd + pd, nonNeg(raw.dn)) : (dd + pd);
	var up = raw.up != null ? Math.max(du + pu, nonNeg(raw.up)) : (du + pu);
	var ddC = Math.min(dd, dn), duC = Math.min(du, up);
	return { ts: ts, dn: dn, up: up, dd: ddC, du: duC, pd: pd, pu: pu, ddB: ddC, duB: duC, pdB: pd, puB: pu, dnB: dn, upB: up };
}

function normalizeSeriesResponse(res, fallbackSpan) {
	if (!res || typeof res !== 'object') return null;
	var resolution = String(res.resolution || '');
	if (!resolution) {
		var sp = String(fallbackSpan || '1h');
		resolution = sp === '3m' ? '1s' : ((sp === '1h' || sp === '24h') ? '1m' : ((sp === '7d' || sp === '30d') ? '1h' : '1d'));
	}
	var stepSec = Math.max(1, Number(res.step_sec) || fallbackStepForRes(resolution));
	var rawPts = Array.isArray(res.points) ? res.points : [], points = [], sumDdB = 0, sumDuB = 0, sumPdB = 0, sumPuB = 0;
	for (var i = 0; i < rawPts.length; i++) {
		var r = rawPts[i]; if (!r || typeof r !== 'object') continue;
		var ts = Math.floor(Number(r.t != null ? r.t : r.ts) || 0); if (ts <= 0) continue;
		var ddB = nonNeg(r.dd), duB = nonNeg(r.du), pdB = nonNeg(r.pd), puB = nonNeg(r.pu), dnB = ddB + pdB, upB = duB + puB;
		sumDdB += ddB; sumDuB += duB; sumPdB += pdB; sumPuB += puB;
		points.push({ ts: ts, dd: ddB / stepSec, du: duB / stepSec, pd: pdB / stepSec, pu: puB / stepSec, dn: dnB / stepSec, up: upB / stepSec, ddB: ddB, duB: duB, pdB: pdB, puB: puB, dnB: dnB, upB: upB });
	}
	points.sort(function(a, b) { return a.ts - b.ts; });
	var tRaw = (res.totals && typeof res.totals === 'object') ? res.totals : null;
	var startTs = Math.floor(Number(res.start_ts) || 0) || (points.length ? points[0].ts : 0);
	var endTs = Math.floor(Number(res.end_ts) || 0) || (points.length ? points[points.length - 1].ts : 0);
	return {
		resolution: resolution, stepSec: stepSec, startTs: startTs, endTs: endTs,
		minTs: Math.floor(Number(res.min_ts) || 0), maxTs: Math.floor(Number(res.max_ts) || 0),
		points: points, peakBps: nonNeg(res.peak_bps),
		totals: tRaw ? { dd: nonNeg(tRaw.dd), du: nonNeg(tRaw.du), pd: nonNeg(tRaw.pd), pu: nonNeg(tRaw.pu) } : { dd: sumDdB, du: sumDuB, pd: sumPdB, pu: sumPuB }
	};
}

function niceCeilRate(val) {
	var v = nonNeg(val);
	if (v <= 0) return 1024;
	var target = v * 1.12;
	if (target <= 1024) return target <= 256 ? 256 : (target <= 512 ? 512 : 1024);
	var unit = target >= 1073741824 ? 1073741824 : (target >= 1048576 ? 1048576 : 1024);
	var scaled = target / unit, exp = Math.pow(10, Math.floor(Math.log(scaled) / Math.LN10)), norm = scaled / exp;
	var steps = [1.0, 1.25, 1.5, 2.0, 3.0, 5.0, 8.0], mult = 10;
	for (var i = 0; i < steps.length; i++) if (norm <= steps[i]) { mult = steps[i]; break; }
	return Math.max(1024, Math.round(mult * exp * unit));
}

function clampY(y, minY, maxY) { return y < minY ? minY : (y > maxY ? maxY : y); }

/* Fritsch-Carlson monotone cubic Bezier path builder; control points never overshoot past midY. */
function buildMonotonePaths(xs, ys, midY, minY, maxY) {
	var n = xs.length;
	if (!n) return { stroke: '', area: '' };
	if (n === 1) {
		var yStr = clampY(ys[0], minY, maxY).toFixed(2), midStr = midY.toFixed(2);
		return {
			stroke: 'M0,' + yStr + ' L' + SVG_PLOT_W + ',' + yStr,
			area: 'M0,' + midStr + ' L0,' + yStr + ' L' + SVG_PLOT_W + ',' + yStr + ' L' + SVG_PLOT_W + ',' + midStr + ' Z'
		};
	}
	var d = new Array(n - 1), m = new Array(n), i;
	for (i = 0; i < n - 1; i++) { var dx = xs[i + 1] - xs[i]; d[i] = dx > 1e-6 ? ((ys[i + 1] - ys[i]) / dx) : 0; }
	m[0] = d[0]; m[n - 1] = d[n - 2];
	for (i = 1; i < n - 1; i++) m[i] = (d[i - 1] * d[i] <= 0) ? 0 : ((d[i - 1] + d[i]) * 0.5);
	for (i = 0; i < n - 1; i++) {
		if (Math.abs(d[i]) < 1e-9) { m[i] = 0; m[i + 1] = 0; }
		else {
			var a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
			if (s > 9) { var tau = 3 / Math.sqrt(s); m[i] = tau * a * d[i]; m[i + 1] = tau * b * d[i]; }
		}
	}
	var yStart = clampY(ys[0], minY, maxY), segs = ['M' + xs[0].toFixed(2) + ',' + yStart.toFixed(2)];
	for (i = 0; i < n - 1; i++) {
		var h = (xs[i + 1] - xs[i]) / 3, yA = clampY(ys[i], minY, maxY), yB = clampY(ys[i + 1], minY, maxY);
		var lo = Math.max(minY, Math.min(yA, yB)), hi = Math.min(maxY, Math.max(yA, yB));
		segs.push('C' + (xs[i] + h).toFixed(2) + ',' + clampY(yA + m[i] * h, lo, hi).toFixed(2) + ' ' + (xs[i + 1] - h).toFixed(2) + ',' + clampY(yB - m[i + 1] * h, lo, hi).toFixed(2) + ' ' + xs[i + 1].toFixed(2) + ',' + yB.toFixed(2));
	}
	var midS = midY.toFixed(2);
	return {
		stroke: segs.join(' '),
		area: 'M' + xs[0].toFixed(2) + ',' + midS + ' L' + xs[0].toFixed(2) + ',' + yStart.toFixed(2) + ' ' + segs.slice(1).join(' ') + ' L' + xs[n - 1].toFixed(2) + ',' + midS + ' Z'
	};
}

return baseclass.extend({
	buildMonotonePaths: buildMonotonePaths,
	niceCeilRate: niceCeilRate,

	create: function(ov) {
		var inst = Object.create(this), def = defaultCustomDates();
		Object.assign(inst, {
			ov: ov || null, ring: [], span: '3m', customFrom: def.from, customTo: def.to, customRange: null, _customBarOpen: false,
			zoomWindow: null, seriesData: null, _seriesLoading: false, _seriesError: '', _seriesReqSeq: 0, _seriesFetchTimer: null,
			_seriesLastFetchAt: 0, _seriesCache: {}, _lastSeriesRenderSig: '', _brushCleanup: null,
			_scrubData: null, _scrubLoading: false, _scrubLastAttemptAt: 0, _scrubCleanup: null, _scrubSparkSig: '', _scrubSelSig: '',
			mode: '4way', scaleMode: 'sym', paused: false, _cfg: { w: 6, h: 2 }, _lastTrafficRes: null, _hoverIdx: null, _plotState: null,
			_renderedH: null, _renderedW: null, _renderedLang: null, _lastHoverDetailSig: '', _lastPauseBtnSig: '', _lastScaleBtnSig: '',
			_emptyLoadingSig: '', _dirtyRender: false, _inViewCard: null, _onInView: null, _onResize: null, _onPollChanged: null, _onPaletteChanged: null, _tweens: {}
		});
		inst._onPollChanged = function(ev) {
			var k = ev && ev.detail && ev.detail.key;
			if (k && k !== 'history_poll_sec') return;
			inst.onHistoryPollChanged();
		};
		inst._onPaletteChanged = function() {
			inst._lastSeriesRenderSig = '';
			inst.render(false);
		};
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('zora:poll-changed', inst._onPollChanged);
			window.addEventListener('zora:palette-changed', inst._onPaletteChanged);
			window.addEventListener('zora:byte-unit-changed', inst._onPaletteChanged);
		}
		return inst;
	},

	_isLiveMode: function() { return normalizeSpan(this.span) === '3m' && !this.zoomWindow; },

	_timeSliceWindowSec: function() {
		if (this._isLiveMode()) return 30;
		var sp = normalizeSpan(this.span);
		if (this.zoomWindow || sp === 'custom') {
			var b = this._getViewBounds();
			var spanSec = Math.max(1, (b && b.end && b.start) ? (b.end - b.start) : 180);
			if (spanSec <= 600) return 30;
			if (spanSec <= 7200) return 60;
			if (spanSec <= 172800) return 300;
			return 1800;
		}
		if (sp === '3m') return 30;
		if (sp === '1h') return 60;
		if (sp === '24h') return 300;
		if (sp === '7d' || sp === '30d' || sp === '90d' || sp === '180d' || sp === 'all') return 1800;
		return 30;
	},

	_bindViewportListener: function(box) {
		var self = this, card = (box && box.closest) ? box.closest('.bento-card') : null;
		if (card && this._inViewCard !== card) {
			if (this._inViewCard && this._onInView) this._inViewCard.removeEventListener('zora:in-view', this._onInView);
			this._inViewCard = card;
			this._onInView = function() { if (self._dirtyRender) { self._dirtyRender = false; self.render(false); } };
			card.addEventListener('zora:in-view', this._onInView);
		}
		if (!this._onResize) {
			this._onResize = function() {
				var curBox = byId(self.ov, 'zora-live-chart-body');
				if (curBox && self._dirtyRender && !document.hidden && isElInView(curBox)) { self._dirtyRender = false; self.render(false); }
			};
			window.addEventListener('resize', this._onResize);
		}
	},

	destroy: function() {
		cancelAllTweens(this._tweens);
		var calPop = document.getElementById('zora-lc-cal-pop');
		if (calPop && typeof calPop._zoraClosePop === 'function') calPop._zoraClosePop();
		if (this._seriesFetchTimer) { clearTimeout(this._seriesFetchTimer); this._seriesFetchTimer = null; }
		if (this._brushCleanup) { this._brushCleanup(); this._brushCleanup = null; }
		if (this._scrubCleanup) { this._scrubCleanup(); this._scrubCleanup = null; }
		if (this._inViewCard && this._onInView) this._inViewCard.removeEventListener('zora:in-view', this._onInView);
		this._inViewCard = null; this._onInView = null;
		if (this._onResize) { window.removeEventListener('resize', this._onResize); this._onResize = null; }
		if (this._onPollChanged && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
			window.removeEventListener('zora:poll-changed', this._onPollChanged);
			this._onPollChanged = null;
		}
		if (this._onPaletteChanged && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
			window.removeEventListener('zora:palette-changed', this._onPaletteChanged);
			window.removeEventListener('zora:byte-unit-changed', this._onPaletteChanged);
			this._onPaletteChanged = null;
		}
	},

	onHistoryPollChanged: function() {
		if (this._isLiveMode() || this.zoomWindow || this.span === 'custom' || this._seriesLoading) return;
		if (typeof document !== 'undefined' && document.hidden) return;
		var ov = this.ov;
		if (ov && (ov.surface !== 'dashboard' || ov.livePaused || (typeof ov.isWidgetVisible === 'function' && !ov.isWidgetVisible('live_chart')))) return;
		if ((Date.now() - this._seriesLastFetchAt) >= getSeriesRefreshMs()) {
			this._fetchSeries({ silent: !!this.seriesData });
		}
	},

	_getViewBounds: function() {
		var now = Math.floor(Date.now() / 1000), sd = this.seriesData, start = 0, end = 0;
		if (this.zoomWindow && this.zoomWindow.end > this.zoomWindow.start) { start = Math.floor(this.zoomWindow.start); end = Math.floor(this.zoomWindow.end); }
		else if (!this._isLiveMode() && sd && sd.endTs > sd.startTs) { start = sd.startTs; end = sd.endTs; }
		else if (this.span === 'custom' && this.customRange && this.customRange.end > this.customRange.start) { start = Math.floor(this.customRange.start); end = Math.floor(this.customRange.end); }
		else if (this._isLiveMode() && this.ring.length >= 2) { start = this.ring[0].ts; end = this.ring[this.ring.length - 1].ts; if (end - start < MIN_ZOOM_SEC) start = end - MIN_ZOOM_SEC; }
		else { end = now; start = now - (SPAN_SECONDS[normalizeSpan(this.span)] || MIN_ZOOM_SEC); }
		var minAllowed = now - MAX_ZOOM_SEC;
		if (sd && sd.minTs > 0 && sd.minTs < minAllowed) minAllowed = sd.minTs;
		if (this._scrubData && this._scrubData.minTs > 0 && this._scrubData.minTs < minAllowed) minAllowed = this._scrubData.minTs;
		if (this.customRange && this.customRange.start > 0 && this.customRange.start < minAllowed) minAllowed = Math.floor(this.customRange.start);
		var maxAllowed = (sd && sd.maxTs > 0) ? Math.max(now, sd.maxTs) : now;
		if (this._scrubData && this._scrubData.maxTs > maxAllowed) maxAllowed = this._scrubData.maxTs;
		return { start: start, end: end, now: now, minAllowed: minAllowed, maxAllowed: maxAllowed };
	},

	_setSpan: function(nextSpan, opts) {
		nextSpan = normalizeSpan(nextSpan); opts = opts || {};
		this.span = nextSpan; this._customBarOpen = (nextSpan === 'custom' && !!opts.fromDropdown);
		this.zoomWindow = null; this._hoverIdx = null; this._seriesError = ''; this._lastSeriesRenderSig = '';
		this._setHeadHovering(false);
		if (this._seriesFetchTimer) { clearTimeout(this._seriesFetchTimer); this._seriesFetchTimer = null; }
		this._syncHeader();
		if (nextSpan === '3m') { this._seriesLoading = false; this.render(false); }
		else if (nextSpan === 'custom') this._applyCustomRange();
		else this._fetchSeries({ immediate: true });
	},

	_openCustomCalPopover: function(anchor) {
		var self = this, en = zi18n.isEn();
		var old = document.getElementById('zora-lc-cal-pop');
		if (old) {
			if (typeof old._zoraClosePop === 'function') old._zoraClosePop();
			else if (old.parentNode) old.parentNode.removeChild(old);
			return;
		}
		var overlays = document.getElementById('zora-overlays-root') || document.body;
		var pop = E('div', { id: 'zora-lc-cal-pop', 'class': 'glass-popover zora-range-popover glass-overlay-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': en ? 'Custom chart date range' : '自定义实时图表区间' });
		var presetDefs = [
			{ k: '1h', zh: '1h', en: '1h' },
			{ k: '7d', zh: '7d', en: '7d' },
			{ k: '30d', zh: '30d', en: '30d' },
			{ k: '90d', zh: '90d', en: '90d' },
			{ k: '180d', zh: '半年', en: '180d' },
			{ k: 'all', zh: '全部', en: 'All' }
		];
		var presetRow = E('div', { 'class': 'zora-lc-cal-presets' }, presetDefs.map(function(o) {
			var act = !self.zoomWindow && self.span === o.k;
			return E('button', {
				type: 'button', 'class': 'micro-pill is-xs' + (act ? ' is-active' : ''), 'data-lc-span-preset': o.k,
				click: function() { closePop(); self._setSpan(o.k); }
			}, en ? o.en : o.zh);
		}));
		var host = E('div', {});
		pop.appendChild(presetRow);
		pop.appendChild(host);
		var closed = false;
		var closePop = function() {
			if (closed) return;
			closed = true;
			pop.removeAttribute('id');
			document.removeEventListener('click', onOut, true);
			document.removeEventListener('keydown', onEsc, true);
			window.removeEventListener('zora:overlays-close', closePop);
			pop.classList.remove('is-open');
			setTimeout(function() { if (pop.parentNode) pop.parentNode.removeChild(pop); }, 180);
		};
		pop._zoraClosePop = closePop;
		var onOut = function(ev) { if (!pop.contains(ev.target) && (!anchor || !anchor.contains(ev.target))) closePop(); };
		var onEsc = function(ev) { if (ev.key === 'Escape') { ev.stopPropagation(); closePop(); } };
		if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
		var activeDays = {};
		var daily = (this.ov && this.ov.trafficTrend && Array.isArray(this.ov.trafficTrend.daily)) ? this.ov.trafficTrend.daily : [];
		daily.forEach(function(pt) {
			if (pt && pt.day && ((Number(pt.dd) || 0) + (Number(pt.du) || 0) + (Number(pt.pd) || 0) + (Number(pt.pu) || 0)) > 0) activeDays[String(pt.day).slice(0, 10)] = true;
		});
		overlays.appendChild(pop);
		zui.mountRangeCalendar(host, {
			presets: [],
			startDate: this.customFrom,
			endDate: this.customTo,
			activeDays: activeDays,
			showHours: false,
			applyLabel: en ? 'Apply' : '查看',
			onCancel: closePop,
			onApply: function(res) {
				self.customFrom = res.startDate; self.customTo = res.endDate;
				closePop(); self._applyCustomRange();
			}
		});
		if (anchor && window.innerWidth > 760) {
			var r = anchor.getBoundingClientRect(), pw = pop.offsetWidth || 340, ph = pop.offsetHeight || 320;
			var left = Math.min(window.innerWidth - pw - 12, Math.max(12, r.left));
			var top = (r.bottom + ph + 12 <= window.innerHeight) ? (r.bottom + 8) : Math.max(12, r.top - ph - 8);
			pop.style.left = Math.round(left) + 'px'; pop.style.top = Math.round(top) + 'px';
			pop.style.setProperty('--zora-pop-origin', (top < r.top ? 'bottom' : 'top') + ' left');
		}
		void pop.offsetWidth; pop.classList.add('is-open');
		document.addEventListener('click', onOut, true);
		document.addEventListener('keydown', onEsc, true);
		window.addEventListener('zora:overlays-close', closePop);
	},

	_applyCustomRange: function() {
		var en = zi18n.isEn();
		var fromStr = this.customFrom, toStr = this.customTo;
		if (!fromStr || !toStr) { var def = defaultCustomDates(); if (!fromStr) fromStr = def.from; if (!toStr) toStr = def.to; }
		var startTs = parseLocalDate(fromStr, false), rawEndTs = parseLocalDate(toStr, true);
		if (!startTs || !rawEndTs) { if (zrpc && typeof zrpc.toast === 'function') zrpc.toast(en ? 'Select valid start and end dates' : '请选择有效的开始与结束日期', 'warn'); return; }
		if (rawEndTs < startTs) { var tmp = fromStr; fromStr = toStr; toStr = tmp; startTs = parseLocalDate(fromStr, false); rawEndTs = parseLocalDate(toStr, true); }
		this.customFrom = fromStr; this.customTo = toStr;
		var now = Math.floor(Date.now() / 1000);
		var endTs = Math.max(startTs + MIN_ZOOM_SEC, (rawEndTs > now && now > startTs + MIN_ZOOM_SEC) ? now : rawEndTs);
		this.span = 'custom'; this._customBarOpen = true; this.customRange = { start: startTs, end: endTs };
		this.zoomWindow = null; this._hoverIdx = null; this._seriesError = ''; this._lastSeriesRenderSig = '';
		this._setHeadHovering(false);
		this._syncHeader(); this._fetchSeries({ immediate: true, force: true });
	},

	_resetToLive: function() {
		this.span = '3m'; this._customBarOpen = false; this.zoomWindow = null; this.paused = false;
		this._hoverIdx = null; this._seriesLoading = false; this._seriesError = ''; this._lastSeriesRenderSig = '';
		this._setHeadHovering(false);
		if (this._seriesFetchTimer) { clearTimeout(this._seriesFetchTimer); this._seriesFetchTimer = null; }
		if (this._lastTrafficRes) this.ingestTraffic(this._lastTrafficRes);
		this._syncHeader(); this.render(false);
	},

	_enterZoomWindow: function(winStart, winEnd, opts) { this._applyZoomWindow(winStart, winEnd, opts || { immediate: true }); },

	_applyZoomWindow: function(startTs, endTs, opts) {
		var b = this._getViewBounds(), now = b.now, minTs = b.minAllowed, maxDur = Math.max(MAX_ZOOM_SEC, now - minTs);
		var s = Number(startTs) || 0, e = Number(endTs) || 0;
		if (e < s) { var tmp = s; s = e; e = tmp; }
		var dur = e - s, mid = (s + e) * 0.5;
		if (dur < MIN_ZOOM_SEC) { dur = MIN_ZOOM_SEC; s = mid - dur * 0.5; e = mid + dur * 0.5; }
		else if (dur > maxDur) { dur = maxDur; s = mid - dur * 0.5; e = mid + dur * 0.5; }
		if (e > now) { e = now; s = Math.max(minTs, e - dur); }
		if (s < minTs) { s = minTs; e = Math.min(now, s + dur); }
		s = Math.floor(s); e = Math.ceil(e);
		if (e - s < MIN_ZOOM_SEC) s = Math.max(minTs, e - MIN_ZOOM_SEC);

		this.span = 'custom'; this._customBarOpen = false;
		this.customFrom = fmtInputDate(new Date(s * 1000)); this.customTo = fmtInputDate(new Date(e * 1000));
		this.zoomWindow = { start: s, end: e }; this._hoverIdx = null; this._seriesError = ''; this._lastSeriesRenderSig = '';
		this._setHeadHovering(false);
		this._syncHeader(); this._fetchSeries(opts || { immediate: true });
	},

	_zoomAround: function(anchorTs, factor, anchorRatio, opts) {
		var b = this._getViewBounds(), maxDur = Math.max(MAX_ZOOM_SEC, b.now - b.minAllowed);
		var nextDur = Math.max(MIN_ZOOM_SEC, Math.min(maxDur, Math.round(Math.max(MIN_ZOOM_SEC, b.end - b.start) * factor)));
		var ratio = (typeof anchorRatio === 'number' && isFinite(anchorRatio)) ? Math.max(0, Math.min(1, anchorRatio)) : 0.5;
		var nextStart = anchorTs - ratio * nextDur;
		this._applyZoomWindow(nextStart, nextStart + nextDur, opts);
	},

	_panByFraction: function(frac) {
		var b = this._getViewBounds(), curDur = Math.max(MIN_ZOOM_SEC, b.end - b.start), delta = Math.round(curDur * frac);
		if (!delta) return;
		var nextStart = b.start + delta, nextEnd = b.end + delta;
		if (nextEnd > b.now) { nextEnd = b.now; nextStart = nextEnd - curDur; }
		if (nextStart < b.minAllowed) { nextStart = b.minAllowed; nextEnd = Math.min(b.now, nextStart + curDur); }
		this._applyZoomWindow(nextStart, nextEnd, { immediate: true });
	},

	_fetchSeries: function(opts) {
		var self = this; opts = opts || {};
		if (this._isLiveMode()) return;
		if (this._seriesFetchTimer) { clearTimeout(this._seriesFetchTimer); this._seriesFetchTimer = null; }
		var debounceMs = Number(opts.debounceMs) || 0;
		var runFetch = function() {
			if (self._isLiveMode()) return;
			var zw = self.zoomWindow, cr = (!zw && self.span === 'custom') ? self.customRange : null;
			var reqSpan = (zw || cr) ? 'custom' : self.span;
			var startStr = zw ? String(Math.floor(zw.start)) : (cr ? String(Math.floor(cr.start)) : '');
			var endStr = zw ? String(Math.floor(zw.end)) : (cr ? String(Math.floor(cr.end)) : '');
			var cacheKey = zw ? ('z:' + startStr + ':' + endStr) : (cr ? ('c:' + startStr + ':' + endStr) : ('s:' + reqSpan));
			var cached = self._seriesCache[cacheKey], nowMs = Date.now();
			if (!opts.force && !opts.silent && cached && (nowMs - cached.ts) < ((zw || cr) ? SERIES_CACHE_TTL_ZOOM : SERIES_CACHE_TTL_SPAN)) {
				self.seriesData = cached.data; self._seriesLoading = false; self._seriesError = ''; self._seriesLastFetchAt = nowMs; self._lastSeriesRenderSig = ''; self.render(false); return;
			}
			var seq = ++self._seriesReqSeq;
			if (!opts.silent) { self._seriesLoading = true; self._seriesError = ''; self._lastSeriesRenderSig = ''; self.render(false); }
			var commitSeries = function(norm) {
				self._seriesLoading = false; self._seriesLastFetchAt = Date.now(); self.seriesData = norm; self._seriesError = '';
				self._seriesCache[cacheKey] = { ts: Date.now(), data: norm };
				var keys = Object.keys(self._seriesCache);
				if (keys.length > 24) {
					keys.sort(function(a, b) { return self._seriesCache[a].ts - self._seriesCache[b].ts; });
					for (var ci = 0; ci < keys.length - 16; ci++) delete self._seriesCache[keys[ci]];
				}
				self._lastSeriesRenderSig = ''; self.render(false);
			};
			zrpc.callTrafficSeries(reqSpan, startStr, endStr, '180').then(function(res) {
				if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
				if (!res || res.ok === false || res.success === false) {
					self._seriesLoading = false; self._seriesLastFetchAt = Date.now(); self._seriesError = (res && res.error) || 'unavailable'; self._lastSeriesRenderSig = ''; self.render(false); return;
				}
				var norm = normalizeSeriesResponse(res, reqSpan);
				/* Fallback via custom bounds if backend trafficseries has not yet added 180d/all aliases */
				if (!zw && !cr && (reqSpan === '180d' || reqSpan === 'all') && norm && norm.resolution === '1s' && (norm.endTs - norm.startTs) <= 600) {
					var fbEnd = norm.maxTs > 0 ? norm.maxTs : Math.floor(Date.now() / 1000);
					var fbStart = (reqSpan === '180d') ? (fbEnd - 180 * 86400) : ((norm.minTs > 0 && (fbEnd - norm.minTs) > 600) ? norm.minTs : 0);
					if (fbStart > 0 && (fbEnd - fbStart) > 600) {
						zrpc.callTrafficSeries('custom', String(fbStart), String(fbEnd), '180').then(function(res2) {
							if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
							commitSeries((res2 && res2.ok !== false && res2.success !== false) ? normalizeSeriesResponse(res2, reqSpan) : norm);
						}).catch(function() { if (seq === self._seriesReqSeq && !self._isLiveMode()) commitSeries(norm); });
						return;
					}
				}
				commitSeries(norm);
			}).catch(function(err) {
				if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
				self._seriesLoading = false; self._seriesLastFetchAt = Date.now(); self._seriesError = (err && err.message) ? err.message : 'fetch_failed'; self._lastSeriesRenderSig = ''; self.render(false);
			});
		};
		if (debounceMs > 0) {
			if (!opts.silent) { this._seriesLoading = true; this._lastSeriesRenderSig = ''; this.render(false); }
			this._seriesFetchTimer = setTimeout(function() { self._seriesFetchTimer = null; runFetch(); }, debounceMs);
		} else runFetch();
	},

	buildShell: function(cfg, meta) {
		var self = this; if (cfg) this._cfg = cfg; meta = meta || {};
		var en = zi18n.isEn(); this.span = normalizeSpan(this.span); this.mode = normalizeMode(this.mode);

		var pauseTip = self.paused ? (en ? 'Paused · Click to resume' : '已暂停 · 点击恢复') : (en ? 'Live · Click to pause' : '实时刷新中 · 点击暂停');
		var pauseBtn = E('button', {
			type: 'button', 'class': 'micro-pill zora-icon-pill ' + (self.paused ? 'is-paused' : 'is-live'), id: 'zora-lc-pause-btn',
			title: pauseTip, 'aria-label': pauseTip, 'aria-pressed': self.paused ? 'true' : 'false',
			click: function() {
				var isEn = zi18n.isEn(); self.paused = !self.paused; self._syncHeader();
				if (!self.paused && self._lastTrafficRes) self.ingestTraffic(self._lastTrafficRes);
				self.render(false);
				if (zrpc && typeof zrpc.toast === 'function') zrpc.toast(self.paused ? (isEn ? 'Live chart paused' : '实时波形已暂停') : (isEn ? 'Live chart resumed' : '实时波形已恢复'));
			}
		});
		pauseBtn.innerHTML = self.paused ? SVG_PLAY_ICON : SVG_PAUSE_ICON;
		self._lastPauseBtnSig = (self.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');

		var isSplit = (self.scaleMode === 'split');
		var scaleTip = isSplit ? (en ? 'Axis: Split independent (click for symmetric)' : '纵轴：独立刻度（点击切换对称刻度）') : (en ? 'Axis: Symmetric mirror (click for split)' : '纵轴：对称刻度（点击切换独立刻度）');
		var scaleBtn = E('button', {
			type: 'button', 'class': 'micro-pill zora-icon-pill' + (isSplit ? ' is-active' : ''), id: 'zora-lc-scale-btn',
			title: scaleTip, 'aria-label': scaleTip, 'aria-pressed': isSplit ? 'true' : 'false',
			click: function() { self.scaleMode = (self.scaleMode === 'sym') ? 'split' : 'sym'; self._lastSeriesRenderSig = ''; self._syncHeader(); self.render(false); }
		});
		scaleBtn.innerHTML = isSplit ? SVG_SCALE_SPLIT : SVG_SCALE_SYM;
		self._lastScaleBtnSig = self.scaleMode + '|' + (en ? 'en' : 'zh');

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-lc-modes' }, [
			{ k: '4way', l: en ? 'All' : '全部' }, { k: 'proxy', l: en ? 'Proxy' : '代理' }, { k: 'direct', l: en ? 'Direct' : '直连' }
		].map(function(o) {
			return E('button', {
				type: 'button', 'class': 'seg-btn' + (self.mode === o.k ? ' is-active' : ''), 'data-lc-mode': o.k,
				click: function() { self.mode = normalizeMode(o.k); self._lastSeriesRenderSig = ''; self._syncHeader(); self.render(false); }
			}, o.l);
		}));

		var showCustomInit = (self.span === 'custom' && !!self._customBarOpen);
		/* space #8: custom-range capsule is mounted inside the chart stage and overlays its top-right */
		var customBar = E('div', { 'class': 'zora-lc-custom-bar', id: 'zora-lc-custom-bar', style: 'display:' + (showCustomInit ? 'flex' : 'none') + ';align-items:center;gap:4px;flex-wrap:nowrap;' }, [
			E('button', { type: 'button', 'class': 'micro-pill mono tabular', id: 'zora-lc-cal-btn', click: function(ev) { self._openCustomCalPopover(ev.currentTarget); } }, self.customFrom + ' – ' + self.customTo),
			E('button', { type: 'button', 'class': 'btn-tactile is-xs is-primary', id: 'zora-lc-custom-apply', click: function() { self._applyCustomRange(); } }, en ? 'Apply' : '查看')
		]);
		customBar.hidden = !showCustomInit;

		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.live_chart.title'))]),
				E('div', { 'class': 'card-head-right' }, [modeSeg, scaleBtn, pauseBtn])
			]),
			E('div', { 'class': 'bento-body', id: 'zora-live-chart-body' }, [customBar])
		]);
	},

	_syncHeader: function() {
		var self = this, ov = this.ov, en = zi18n.isEn(), isLive = this._isLiveMode();
		this.span = normalizeSpan(this.span); this.mode = normalizeMode(this.mode);

		var rangesEl = byId(ov, 'zora-lc-ranges');
		if (rangesEl) {
			var quickKeys = ['3m', '24h'];
			var activeKey = (!this.zoomWindow && quickKeys.indexOf(this.span) !== -1) ? this.span : '';
			rangesEl.querySelectorAll('[data-lc-range]').forEach(function(btn) {
				var k = btn.getAttribute('data-lc-range');
				var act = k === 'cal' ? !activeKey : k === activeKey;
				btn.classList.toggle('is-active', act);
				btn.setAttribute('aria-selected', act ? 'true' : 'false');
				if (k === 'cal') {
					var tip = en ? 'More ranges & custom dates' : '更多区间与自定义日期';
					setTitleIf(btn, tip); setAttrIf(btn, 'aria-label', tip);
				}
			});
		}

		var customBar = byId(ov, 'zora-lc-custom-bar');
		if (customBar) {
			var showCustom = (this.span === 'custom' && !!this._customBarOpen);
			if (customBar.hidden !== !showCustom) customBar.hidden = !showCustom;
			setStyleIf(customBar, 'display', showCustom ? 'flex' : 'none');
			setTextIf(byId(ov, 'zora-lc-cal-btn'), (this.customFrom || '') + ' – ' + (this.customTo || ''));
			setTextIf(byId(ov, 'zora-lc-custom-apply'), en ? 'Apply' : '查看');
		}

		var scaleBtn = byId(ov, 'zora-lc-scale-btn');
		if (scaleBtn) {
			var isSplit = (this.scaleMode === 'split'), scaleTip = isSplit ? (en ? 'Axis: Split independent (click for symmetric)' : '纵轴：独立刻度（点击切换对称刻度）') : (en ? 'Axis: Symmetric mirror (click for split)' : '纵轴：对称刻度（点击切换独立刻度）');
			scaleBtn.classList.add('zora-icon-pill'); scaleBtn.classList.toggle('is-active', isSplit);
			setTitleIf(scaleBtn, scaleTip); setAttrIf(scaleBtn, 'aria-label', scaleTip); setAttrIf(scaleBtn, 'aria-pressed', isSplit ? 'true' : 'false');
			var scaleSig = this.scaleMode + '|' + (en ? 'en' : 'zh');
			if (this._lastScaleBtnSig !== scaleSig || !scaleBtn.childNodes.length) { scaleBtn.innerHTML = isSplit ? SVG_SCALE_SPLIT : SVG_SCALE_SYM; this._lastScaleBtnSig = scaleSig; }
		}

		var pauseBtn = byId(ov, 'zora-lc-pause-btn');
		if (pauseBtn) {
			if (pauseBtn.hidden !== !isLive) pauseBtn.hidden = !isLive;
			var pauseTip = this.paused ? (en ? 'Paused · Click to resume' : '已暂停 · 点击恢复') : (en ? 'Live · Click to pause' : '实时刷新中 · 点击暂停');
			pauseBtn.classList.add('zora-icon-pill'); pauseBtn.classList.toggle('is-live', !this.paused); pauseBtn.classList.toggle('is-paused', !!this.paused); pauseBtn.classList.remove('is-active');
			setTitleIf(pauseBtn, pauseTip); setAttrIf(pauseBtn, 'aria-label', pauseTip); setAttrIf(pauseBtn, 'aria-pressed', this.paused ? 'true' : 'false');
			var pauseSig = (this.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');
			if (this._lastPauseBtnSig !== pauseSig || !pauseBtn.childNodes.length) { pauseBtn.innerHTML = this.paused ? SVG_PLAY_ICON : SVG_PAUSE_ICON; this._lastPauseBtnSig = pauseSig; }
		}

		var modeEl = byId(ov, 'zora-lc-modes');
		if (modeEl) {
			var modeLabels = { '4way': en ? 'All' : '全部', proxy: en ? 'Proxy' : '代理', direct: en ? 'Direct' : '直连' };
			modeEl.querySelectorAll('[data-lc-mode]').forEach(function(btn) {
				var k = btn.getAttribute('data-lc-mode');
				if (modeLabels[k]) setTextIf(btn, modeLabels[k]);
				btn.classList.toggle('is-active', k === self.mode);
			});
		}
	},

	ingestTraffic: function(trafficRes) {
		if (!trafficRes || typeof trafficRes !== 'object') return;
		this._lastTrafficRes = trafficRes;
		if (this.paused) return;
		var byTs = {}, i;
		var upsert = function(pt) { var norm = normalizeSample(pt); if (norm) byTs[norm.ts] = norm; };
		for (i = 0; i < this.ring.length; i++) upsert(this.ring[i]);
		if (Array.isArray(trafficRes.live_ring)) for (i = 0; i < trafficRes.live_ring.length; i++) upsert(trafficRes.live_ring[i]);
		var sum = trafficRes.summary;
		if (sum && typeof sum === 'object') {
			var sumTs = Math.floor(Number(trafficRes.sample_ts) || Number(trafficRes.ts) || (Date.now() / 1000));
			if (sumTs > 0) upsert({ ts: sumTs, dn: sum.dn_bps, up: sum.up_bps, dd: sum.direct_dn_bps, du: sum.direct_up_bps, pd: sum.proxy_dn_bps, pu: sum.proxy_up_bps });
		}
		var keys = Object.keys(byTs).map(Number).sort(function(a, b) { return a - b; });
		if (keys.length > MAX_SAMPLES) keys = keys.slice(keys.length - MAX_SAMPLES);
		this.ring = keys.map(function(k) { return byTs[k]; });
	},

	_getStageHeight: function(cfg) { var h = (cfg && cfg.h) ? Number(cfg.h) : 2; return h === 1 ? 96 : (h === 3 ? 248 : 156); },
	_getCfg: function() {
		var ov = this.ov;
		this._cfg = (ov && typeof ov.getWidgetCfg === 'function' && ov.getWidgetCfg('live_chart')) || this._cfg || { w: 6, h: 2 };
		return this._cfg;
	},

	_buildPoints: function() {
		var mode = normalizeMode(this.mode), isLive = this._isLiveMode(), sd = isLive ? null : this.seriesData;
		var src = isLive ? this.ring : ((sd && Array.isArray(sd.points)) ? sd.points : []);
		var resolution = isLive ? '1s' : ((sd && sd.resolution) || '1m');
		var stepSec = isLive ? 1 : ((sd && sd.stepSec) || fallbackStepForRes(resolution));
		var bounds = this._getViewBounds(), viewStart = bounds.start, viewEnd = bounds.end;
		if (!isLive && sd && !this.zoomWindow && sd.startTs > 0 && sd.endTs > sd.startTs) { viewStart = sd.startTs; viewEnd = sd.endTs; }
		else if (isLive && src.length >= 2) { viewStart = src[0].ts; viewEnd = src[src.length - 1].ts; }

		var pts = new Array(src.length), peakDn = 0, peakUp = 0, sumDirect = 0, sumProxy = 0, totDdB = 0, totDuB = 0, totPdB = 0, totPuB = 0;
		for (var i = 0; i < src.length; i++) {
			var s = src[i];
			var dnOuter = mode === 'proxy' ? s.pd : (mode === 'direct' ? s.dd : s.dn);
			var upOuter = mode === 'proxy' ? s.pu : (mode === 'direct' ? s.du : s.up);
			var dnInner = mode === '4way' ? s.dd : 0, upInner = mode === '4way' ? s.du : 0;
			if (dnOuter > peakDn) peakDn = dnOuter;
			if (upOuter > peakUp) peakUp = upOuter;
			sumDirect += s.dd + s.du; sumProxy += s.pd + s.pu;
			var ddB = nonNeg(s.ddB != null ? s.ddB : s.dd * stepSec), duB = nonNeg(s.duB != null ? s.duB : s.du * stepSec);
			var pdB = nonNeg(s.pdB != null ? s.pdB : s.pd * stepSec), puB = nonNeg(s.puB != null ? s.puB : s.pu * stepSec);
			totDdB += ddB; totDuB += duB; totPdB += pdB; totPuB += puB;
			pts[i] = {
				ts: s.ts, dd: s.dd, du: s.du, pd: s.pd, pu: s.pu, ddB: ddB, duB: duB, pdB: pdB, puB: puB,
				dnB: nonNeg(s.dnB != null ? s.dnB : (s.dd + s.pd) * stepSec), upB: nonNeg(s.upB != null ? s.upB : (s.du + s.pu) * stepSec),
				totDn: s.dn, totUp: s.up, dnOuter: dnOuter, dnInner: dnInner, upOuter: upOuter, upInner: upInner,
				x: 0, dnY: SVG_MID_Y, dnInnerY: SVG_MID_Y, upY: SVG_MID_Y, upInnerY: SVG_MID_Y
			};
		}
		var totals = (!isLive && sd && sd.totals)
			? { dd: nonNeg(sd.totals.dd), du: nonNeg(sd.totals.du), pd: nonNeg(sd.totals.pd), pu: nonNeg(sd.totals.pu) }
			: { dd: totDdB, du: totDuB, pd: totPdB, pu: totPuB };
		var scaleDn = (this.scaleMode === 'sym') ? niceCeilRate(Math.max(peakDn, peakUp)) : niceCeilRate(peakDn);
		var scaleUp = (this.scaleMode === 'sym') ? scaleDn : niceCeilRate(peakUp);
		var n = pts.length, halfH = SVG_MID_Y - SVG_PAD_Y, spanSec = Math.max(0, viewEnd - viewStart), useTimeX = !isLive && n > 1 && spanSec > 0;
		for (var j = 0; j < n; j++) {
			var p = pts[j];
			p.x = useTimeX ? (Math.max(0, Math.min(1, (p.ts - viewStart) / spanSec)) * SVG_PLOT_W) : (n === 1 ? SVG_PLOT_W : (j / (n - 1)) * SVG_PLOT_W);
			p.dnY = clampY(SVG_MID_Y - Math.min(1, p.dnOuter / scaleDn) * halfH, SVG_MIN_Y, SVG_MID_Y);
			p.dnInnerY = clampY(SVG_MID_Y - Math.min(1, p.dnInner / scaleDn) * halfH, SVG_MIN_Y, SVG_MID_Y);
			p.upY = clampY(SVG_MID_Y + Math.min(1, p.upOuter / scaleUp) * halfH, SVG_MID_Y, SVG_MAX_Y);
			p.upInnerY = clampY(SVG_MID_Y + Math.min(1, p.upInner / scaleUp) * halfH, SVG_MID_Y, SVG_MAX_Y);
		}
		return {
			pts: pts, mode: mode, isLive: isLive, resolution: resolution, stepSec: stepSec, viewStart: viewStart, viewEnd: viewEnd,
			windowSec: Math.max(1, viewEnd - viewStart), totals: totals, peakBps: (!isLive && sd && sd.peakBps > 0) ? sd.peakBps : Math.max(peakDn, peakUp),
			scaleDn: scaleDn, scaleUp: scaleUp, peakDn: peakDn, peakUp: peakUp,
			sumDirect: isLive ? sumDirect : (totals.dd + totals.du), sumProxy: isLive ? sumProxy : (totals.pd + totals.pu)
		};
	},

	_ensureSkeleton: function(box, cfg) {
		var self = this, stageH = this._getStageHeight(cfg), w = Number(cfg && cfg.w) || 6, h = Number(cfg && cfg.h) || 2, lang = zi18n.getLang(), en = (lang === 'en');
		var existingStage = byId(this.ov, 'zora-lc-stage');
		var keepCustomBar = byId(this.ov, 'zora-lc-custom-bar');
		if (existingStage && box.contains(existingStage) && this._renderedH === h && this._renderedW === w && this._renderedLang === lang) {
			if (keepCustomBar && keepCustomBar.parentNode !== existingStage) existingStage.appendChild(keepCustomBar);
			return;
		}
		if (this._brushCleanup) { this._brushCleanup(); this._brushCleanup = null; }
		if (this._scrubCleanup) { this._scrubCleanup(); this._scrubCleanup = null; }
		this._renderedH = h; this._renderedW = w; this._renderedLang = lang;
		this._lastHoverDetailSig = ''; this._scrubSparkSig = ''; this._scrubSelSig = '';
		cancelAllTweens(this._tweens);

		var zbBtn = function(act, lbl, svg) { return '<button type="button" class="btn-ghost is-xs zora-zb-btn" data-lc-zb="' + act + '" title="' + esc(lbl) + '" aria-label="' + esc(lbl) + '">' + svg + '</button>'; };
		var kpiBox = function(cls, lblId, lblTxt, valId, valCls, valTxt, subId, subTxt) {
			return '<div class="zora-lc-kpi' + cls + '"><span class="zora-kpi-lbl"' + (lblId ? ' id="' + lblId + '"' : '') + '>' + lblTxt + '</span><strong class="zora-kpi-val' + valCls + ' tabular" id="' + valId + '">' + valTxt + '</strong><span class="zora-lc-kpi-sub tabular" id="' + subId + '">' + subTxt + '</span></div>';
		};
		var gradDef = function(id, y1, y2, col, op1, op2) {
			return '<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="0" y1="' + y1 + '" x2="0" y2="' + y2 + '"><stop offset="0%" stop-color="' + col + '" stop-opacity="' + op1 + '"/><stop offset="100%" stop-color="' + col + '" stop-opacity="' + op2 + '"/></linearGradient>';
		};
		var lPath = function(id, col, sw) { return '<path id="' + id + '" d="" fill="none" stroke="' + col + '" stroke-width="' + sw + '" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>'; };

		box.innerHTML =
			'<div class="zora-lc-wrap is-h' + h + (w <= 4 ? ' is-w4' : (w >= 12 ? ' is-w12' : '')) + '" id="zora-lc-wrap" data-h="' + h + '" data-w="' + w + '">' +
				'<div class="zora-lc-kpis tabular" id="zora-lc-kpis">' +
					kpiBox(' is-dn', 'zora-lc-kpi-dn-lbl', zicons.ARROW_DN + ' <span data-k="lbl">' + (en ? 'Download' : '下行') + '</span>', 'zora-lc-kpi-dn', ' is-dn', '0 B/s', 'zora-lc-kpi-dn-sub', '-') +
					kpiBox(' is-up', 'zora-lc-kpi-up-lbl', zicons.ARROW_UP + ' <span data-k="lbl">' + (en ? 'Upload' : '上行') + '</span>', 'zora-lc-kpi-up', ' is-up', '0 B/s', 'zora-lc-kpi-up-sub', '-') +
					kpiBox('', '', (en ? 'Peak' : '峰值') + ' ' + zicons.ARROW_DN + ' / ' + zicons.ARROW_UP, 'zora-lc-kpi-peak', '', '-', 'zora-lc-kpi-peak-sub', en ? 'Window peak' : '窗口峰值') +
					kpiBox('', '', en ? 'Split' : '分流', 'zora-lc-kpi-split', '', '-', 'zora-lc-kpi-split-sub', '-') +
				'</div>' +
				'<div class="zora-lc-chart-head">' +
					'<div class="zora-lc-detail tabular" id="zora-lc-detail"></div>' +
					'<div class="zora-wp-ranges zora-lc-ranges" id="zora-lc-ranges" role="tablist" aria-label="' + esc(en ? 'Chart range' : '图表时间范围') + '">' +
						['3m', '24h'].map(function(k) {
							var act = !self.zoomWindow && self.span === k;
							return '<button type="button" class="zora-wp-range-btn' + (act ? ' is-active' : '') + '" data-lc-range="' + k + '" role="tab" aria-selected="' + (act ? 'true' : 'false') + '" title="' + esc(en ? ('Range ' + k) : ('时间范围 ' + k)) + '">' + k + '</button>';
						}).join('') +
						'<button type="button" class="zora-wp-range-btn zora-wp-cal-btn zora-lc-cal-btn' + ((!self.zoomWindow && ['3m', '24h'].indexOf(self.span) !== -1) ? '' : ' is-active') + '" data-lc-range="cal" title="' + esc(en ? 'More ranges & custom dates' : '更多区间与自定义日期') + '" aria-label="' + esc(en ? 'More ranges & custom dates' : '更多区间与自定义日期') + '">' + SVG_CALENDAR + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-chart-zoombar" id="zora-lc-zoombar" hidden>' +
					'<div class="zora-zb-info"><span class="z-tag is-mono" id="zora-lc-zb-info">-</span><span class="zlc-d-span" id="zora-lc-zb-hint"></span></div>' +
					'<div class="zora-zb-acts">' +
						zbBtn('pan-left', en ? 'Pan earlier (50%)' : '向前平移 50%', SVG_CHEVRON_LEFT) +
						zbBtn('pan-right', en ? 'Pan later (50%)' : '向后平移 50%', SVG_CHEVRON_RIGHT) +
						zbBtn('zoom-out', en ? 'Zoom out 2×' : '缩小 2×', SVG_MINUS) +
						zbBtn('zoom-in', en ? 'Zoom in 2×' : '放大 2×', SVG_PLUS) +
						'<button type="button" class="btn-ghost is-xs zora-zb-live" data-lc-zb="live" title="' + (en ? 'Back to live 3m stream' : '一键返回 3 分钟实时波形') + '">' + esc(en ? 'Back to Live' : '● 返回实时') + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-lc-plot">' +
					'<div class="zora-lc-yaxis mono tabular" id="zora-lc-yaxis">' +
						'<span id="zora-lc-y-dn-max" style="white-space:nowrap;">1.0K</span>' +
						(h >= 2 ? '<span id="zora-lc-y-dn-mid" style="white-space:nowrap;">0</span>' : '') +
						'<span class="is-zero" style="white-space:nowrap;">0</span>' +
						(h >= 2 ? '<span id="zora-lc-y-up-mid" style="white-space:nowrap;">0</span>' : '') +
						'<span id="zora-lc-y-up-max" style="white-space:nowrap;">1.0K</span>' +
					'</div>' +
					'<div class="zora-lc-stage-col">' +
						'<div class="zora-lc-stage" id="zora-lc-stage" role="img" aria-label="' + esc(en ? 'Real-time traffic chart — Click any point to inspect' : '实时流量曲线 — 点击任意时刻可透视') + '" style="height:' + stageH + 'px;">' +
							'<svg class="zora-lc-svg" id="zora-lc-svg" viewBox="0 0 ' + SVG_W + ' ' + SVG_H + '" preserveAspectRatio="none" aria-hidden="true">' +
								'<defs>' +
									gradDef('zora-lc-grad-dn-outer', SVG_PAD_Y, SVG_MID_Y, 'var(--proxy-down)', '0.22', '0.02') +
									gradDef('zora-lc-grad-dn-direct', SVG_PAD_Y, SVG_MID_Y, 'var(--direct-down)', '0.22', '0.02') +
									gradDef('zora-lc-grad-up-outer', SVG_MID_Y, SVG_H - SVG_PAD_Y, 'var(--proxy-up)', '0.02', '0.22') +
									gradDef('zora-lc-grad-up-direct', SVG_MID_Y, SVG_H - SVG_PAD_Y, 'var(--direct-up)', '0.02', '0.22') +
								'</defs>' +
								'<line class="zora-lc-grid" x1="0" y1="45" x2="' + SVG_W + '" y2="45" stroke="var(--hairline)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' +
								'<line class="zora-lc-grid" x1="0" y1="135" x2="' + SVG_W + '" y2="135" stroke="var(--hairline)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' +
								[135, 270, 405].map(function(vx) { return '<line class="zora-lc-vgrid" x1="' + vx + '" y1="0" x2="' + vx + '" y2="' + SVG_H + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0.6"/>'; }).join('') +
								'<path id="zora-lc-dn-outer-area" d="" fill="url(#zora-lc-grad-dn-outer)"/>' +
								'<path id="zora-lc-dn-inner-area" d="" fill="url(#zora-lc-grad-dn-direct)"/>' +
								'<path id="zora-lc-up-outer-area" d="" fill="url(#zora-lc-grad-up-outer)"/>' +
								'<path id="zora-lc-up-inner-area" d="" fill="url(#zora-lc-grad-up-direct)"/>' +
								lPath('zora-lc-dn-outer-line', 'var(--proxy-down)', '1.8') + lPath('zora-lc-dn-inner-line', 'var(--direct-down)', '1.6') +
								lPath('zora-lc-up-outer-line', 'var(--proxy-up)', '1.8') + lPath('zora-lc-up-inner-line', 'var(--direct-up)', '1.6') +
								'<line class="zora-lc-zero-axis" x1="0" y1="' + SVG_MID_Y + '" x2="' + SVG_W + '" y2="' + SVG_MID_Y + '" stroke="var(--hairline-strong)" stroke-width="1.2" vector-effect="non-scaling-stroke"/>' +
								'<line class="zora-lc-hover-line" id="zora-lc-hover-line" x1="0" y1="0" x2="0" y2="' + SVG_H + '" stroke="var(--ink-secondary)" stroke-width="1.2" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>' +
							'</svg>' +
							'<div class="zora-lc-brush" id="zora-lc-brush" hidden style="display:none;position:absolute;top:0;bottom:0;pointer-events:none;background:color-mix(in srgb, var(--accent) 14%, transparent);border-left:1.5px solid var(--accent);border-right:1.5px solid var(--accent);border-radius:3px;z-index:4;"></div>' +
							'<div class="zora-lc-empty-msg" id="zora-lc-empty-msg" hidden style="display:none;position:absolute;inset:0;align-items:center;justify-content:center;pointer-events:none;font-size:var(--fs-xs);color:var(--ink-muted);z-index:3;"></div>' +
							'<span class="zora-lc-wm is-dn" aria-hidden="true">' + zicons.ARROW_DN + (en ? 'DOWNLOAD' : '下行') + '</span>' +
							'<span class="zora-lc-wm is-up" aria-hidden="true">' + zicons.ARROW_UP + (en ? 'UPLOAD' : '上行') + '</span>' +
							'<span class="zora-lc-edge-dot is-dn" id="zora-lc-edge-dn" style="left:0;top:0;" aria-hidden="true"></span>' +
							'<span class="zora-lc-edge-dot is-up" id="zora-lc-edge-up" style="left:0;top:0;" aria-hidden="true"></span>' +
							'<span class="zora-lc-hover-dot is-dn" id="zora-lc-hover-dot-dn" style="left:0;top:0;" aria-hidden="true"></span>' +
							'<span class="zora-lc-hover-dot is-up" id="zora-lc-hover-dot-up" style="left:0;top:0;" aria-hidden="true"></span>' +
						'</div>' +
						'<div class="zora-lc-xaxis mono tabular" id="zora-lc-xaxis"></div>' +
					'</div>' +
				'</div>' +
				'<div class="zora-lc-scrubber" id="zora-lc-scrubber" role="region" aria-label="' + esc(en ? 'Historical timeline scrubber — click to jump or drag to brush a range' : '历史时间轴标尺 — 点击跳转或拖拽框选任意时间段') + '">' +
					'<div class="zora-lc-scrub-track">' +
						'<svg class="zora-lc-scrub-svg" id="zora-lc-scrub-svg" viewBox="0 0 ' + SCRUB_SVG_W + ' ' + SCRUB_SVG_H + '" preserveAspectRatio="none" aria-hidden="true">' +
							'<path class="zora-lc-scrub-area" id="zora-lc-scrub-area" d="" fill="var(--direct-down)" fill-opacity="0.14"/>' +
							'<path class="zora-lc-scrub-line" id="zora-lc-scrub-line" d="" fill="none" stroke="var(--direct-down)" stroke-width="1.25" stroke-opacity="0.72" vector-effect="non-scaling-stroke"/>' +
							'<path class="zora-lc-scrub-proxy" id="zora-lc-scrub-proxy" d="" fill="none" stroke="var(--proxy-down)" stroke-width="1.15" stroke-opacity="0.72" vector-effect="non-scaling-stroke"/>' +
							'<path class="zora-lc-scrub-up" id="zora-lc-scrub-up" d="" fill="none" stroke="var(--direct-up)" stroke-width="1.15" stroke-opacity="0.78" vector-effect="non-scaling-stroke"/>' +
						'</svg>' +
						'<div class="zora-lc-scrub-sel" id="zora-lc-scrub-sel" hidden style="display:none;"></div>' +
						'<div class="zora-lc-scrub-hover" id="zora-lc-scrub-hover" hidden style="display:none;"></div>' +
					'</div>' +
					'<div class="zora-lc-scrub-ticks mono tabular" id="zora-lc-scrub-ticks"></div>' +
					'<div class="zora-lc-scrub-tip mono tabular" id="zora-lc-scrub-tip" hidden style="display:none;"></div>' +
				'</div>' +
			'</div>';
		/* space #8: re-attach the custom-range capsule after skeleton rebuilds */
		if (keepCustomBar) { var newStage = byId(this.ov, 'zora-lc-stage'); if (newStage) newStage.appendChild(keepCustomBar); }

		this._bindStageEvents();
		this._bindScrubberEvents();
	},

	_bindStageEvents: function() {
		var self = this, stage = byId(this.ov, 'zora-lc-stage');
		if (!stage) return;
		var isBrushing = false;
		var isCoarseEvent = function(ev) {
			try {
				if (ev && ev.pointerType === 'touch') return true;
				return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
			} catch (err) { return false; }
		};
		var detailEl = byId(this.ov, 'zora-lc-detail');
		if (detailEl && !detailEl._zoraTsInspectBound) {
			detailEl._zoraTsInspectBound = true;
			detailEl.addEventListener('click', function(ev) {
				var btn = ev.target && ev.target.closest ? ev.target.closest('[data-lc-ts-inspect]') : null;
				if (!btn) return;
				ev.stopPropagation();
				var ts = Number(btn.getAttribute('data-lc-ts-inspect'));
				if (isFinite(ts) && ts > 0) window.dispatchEvent(new CustomEvent('zora:time-slice', { detail: { ts: ts, source: 'live', windowSec: self._timeSliceWindowSec() } }));
			});
		}

		var pickIndexFromEvent = function(e) {
			if (isBrushing) return;
			if (e && e.target && e.target.closest && e.target.closest('.zora-lc-custom-bar')) return;
			var ps = self._plotState; if (!ps || !ps.pts || !ps.pts.length) return;
			var rect = stage.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
			var targetX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width * (SVG_PLOT_W / SVG_W)))) * SVG_PLOT_W;
			var pts = ps.pts, idx = 0, bestDist = Infinity;
			for (var i = 0; i < pts.length; i++) { var dist = Math.abs(pts[i].x - targetX); if (dist < bestDist) { bestDist = dist; idx = i; } }
			if (idx !== self._hoverIdx) { self._hoverIdx = idx; self._applyHover(idx); }
		};
		var clearHover = function(ignoreIfBrushing) {
			if (ignoreIfBrushing && isBrushing) return;
			if (self._hoverIdx !== null) { self._hoverIdx = null; self._applyHover(null); }
		};
		stage.addEventListener('pointermove', pickIndexFromEvent);
		stage.addEventListener('pointerleave', function(e) { if (isCoarseEvent(e)) return; clearHover(true); });
		stage.addEventListener('pointercancel', function() { clearHover(false); });

		stage.addEventListener('pointerdown', function(e) {
			if (e.target && e.target.closest && e.target.closest('.zora-lc-custom-bar')) return;
			if (e.pointerType === 'mouse' && e.button !== 0) return;
			var coarsePointer = isCoarseEvent(e);
			var rect = stage.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
			var plotPx = Math.max(1, rect.width * (SVG_PLOT_W / SVG_W)), startX = Math.max(0, Math.min(plotPx, e.clientX - rect.left)), curX = startX;
			var brushEl = byId(self.ov, 'zora-lc-brush'), bounds = self._getViewBounds(), winSec = Math.max(1, bounds.end - bounds.start);
			if (self._brushCleanup) { self._brushCleanup(); self._brushCleanup = null; }

			var cleanup = function() {
				isBrushing = false;
				if (brushEl) { brushEl.hidden = true; brushEl.style.display = 'none'; }
				window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
				window.removeEventListener('pointercancel', onAbort); window.removeEventListener('keydown', onKey);
				self._brushCleanup = null;
			};
			var onMove = function(ev) {
				curX = Math.max(0, Math.min(plotPx, ev.clientX - rect.left));
				if (Math.abs(curX - startX) < 6) return;
				if (!isBrushing) { isBrushing = true; clearHover(false); }
				var x0 = Math.min(startX, curX), x1 = Math.max(startX, curX);
				if (brushEl) { brushEl.hidden = false; brushEl.style.display = 'block'; brushEl.style.left = x0.toFixed(1) + 'px'; brushEl.style.width = Math.max(1, x1 - x0).toFixed(1) + 'px'; }
				var infoEl = byId(self.ov, 'zora-lc-zb-info');
				if (infoEl && !self._isLiveMode()) setTextIf(infoEl, fmtWindowRange(Math.floor(bounds.start + (x0 / plotPx) * winSec), Math.ceil(bounds.start + (x1 / plotPx) * winSec), (self._plotState && self._plotState.resolution) || '1m'));
			};
			var onUp = function(ev) {
				curX = Math.max(0, Math.min(plotPx, ev.clientX - rect.left));
				var wasBrushing = isBrushing; cleanup();
				if (wasBrushing && Math.abs(curX - startX) >= 12) {
					self._applyZoomWindow(bounds.start + (Math.min(startX, curX) / plotPx) * winSec, bounds.start + (Math.max(startX, curX) / plotPx) * winSec, { immediate: true });
				} else {
					pickIndexFromEvent(ev);
					if (self._plotState) self._updateZoombar(self._plotState);
					/* short desktop mouse click -> open Time Slice drawer; touch taps show readout + Inspect button instead */
					var touchLike = coarsePointer || isCoarseEvent(ev);
					if (!wasBrushing && Math.abs(curX - startX) < 6 && !touchLike) {
						var clickPt = (self._plotState && self._plotState.pts && self._hoverIdx != null) ? self._plotState.pts[self._hoverIdx] : null;
						if (clickPt && clickPt.ts != null) window.dispatchEvent(new CustomEvent('zora:time-slice', { detail: { ts: Number(clickPt.ts), source: 'live', windowSec: self._timeSliceWindowSec() } }));
					}
				}
			};
			var onAbort = function() { cleanup(); if (self._plotState) self._updateZoombar(self._plotState); };
			var onKey = function(ev) { if (ev.key === 'Escape') onAbort(); };
			self._brushCleanup = cleanup;
			window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
			window.addEventListener('pointercancel', onAbort); window.addEventListener('keydown', onKey);
		});

		/* Ctrl/Meta + Wheel zooms 2x around pointer timestamp; never hijack plain vertical scroll. */
		stage.addEventListener('wheel', function(e) {
			if (e.target && e.target.closest && e.target.closest('.zora-lc-custom-bar')) return;
			if (!e.ctrlKey && !e.metaKey) return;
			e.preventDefault();
			var rect = stage.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
			var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width * (SVG_PLOT_W / SVG_W))));
			var bounds = self._getViewBounds();
			self._zoomAround(bounds.start + ratio * Math.max(1, bounds.end - bounds.start), e.deltaY < 0 ? 0.5 : 2.0, ratio, { debounceMs: 140 });
		}, { passive: false });

		stage.addEventListener('dblclick', function(e) {
			if (e.target && e.target.closest && e.target.closest('.zora-lc-custom-bar')) return;
			if (self.zoomWindow) { if (self.span === 'custom' && !self._customBarOpen) self._resetToLive(); else self._setSpan(self.span); }
			else if (self.span !== '3m') self._resetToLive();
		});

		var rangesEl = byId(this.ov, 'zora-lc-ranges');
		if (rangesEl) rangesEl.addEventListener('click', function(e) {
			var btn = e.target && e.target.closest ? e.target.closest('[data-lc-range]') : null;
			if (!btn) return;
			var act = btn.getAttribute('data-lc-range');
			if (act === 'cal') self._openCustomCalPopover(btn);
			else self._setSpan(act);
		});
		var zoombar = byId(this.ov, 'zora-lc-zoombar');
		if (zoombar) zoombar.addEventListener('click', function(e) {
			var btn = e.target && e.target.closest ? e.target.closest('[data-lc-zb]') : null;
			if (!btn || btn.disabled) return;
			var act = btn.getAttribute('data-lc-zb');
			if (act === 'pan-left') self._panByFraction(-0.5);
			else if (act === 'pan-right') self._panByFraction(0.5);
			else if (act === 'zoom-out' || act === 'zoom-in') { var b = self._getViewBounds(); self._zoomAround((b.start + b.end) * 0.5, act === 'zoom-out' ? 2.0 : 0.5, 0.5, { immediate: true }); }
			else if (act === 'live') self._resetToLive();
		});
	},

	_ensureScrubData: function() {
		var self = this, nowMs = Date.now();
		if (this._scrubLoading || (this._scrubData && (nowMs - this._scrubData.fetchedAt) < SCRUB_CACHE_TTL_MS) ||
			(this._scrubLastAttemptAt && (nowMs - this._scrubLastAttemptAt) < SCRUB_FAIL_BACKOFF_MS) || !zrpc || typeof zrpc.callTrafficSeries !== 'function') return;
		this._scrubLoading = true; this._scrubLastAttemptAt = nowMs;
		var commitScrub = function(norm) {
			self._scrubLoading = false; if (!norm) return;
			norm.fetchedAt = Date.now(); self._scrubData = norm; self._scrubSparkSig = ''; self._scrubSelSig = '';
			if (byId(self.ov, 'zora-lc-scrubber')) self._updateScrubber(self._plotState);
		};
		zrpc.callTrafficSeries('all', '', '', '180').then(function(res) {
			if (!res || res.ok === false || res.success === false) { self._scrubLoading = false; return; }
			var norm = normalizeSeriesResponse(res, 'all');
			if (norm && norm.resolution === '1s' && (norm.endTs - norm.startTs) <= 600) {
				var fbEnd = norm.maxTs > 0 ? norm.maxTs : Math.floor(Date.now() / 1000);
				var fbStart = (norm.minTs > 0 && (fbEnd - norm.minTs) > 600) ? Math.max(norm.minTs, fbEnd - SCRUB_MAX_SPAN_SEC) : 0;
				if (fbStart > 0 && (fbEnd - fbStart) > 600) {
					zrpc.callTrafficSeries('custom', String(fbStart), String(fbEnd), '180').then(function(res2) {
						commitScrub((res2 && res2.ok !== false && res2.success !== false) ? normalizeSeriesResponse(res2, 'all') : norm);
					}).catch(function() { commitScrub(norm); });
					return;
				}
			}
			commitScrub(norm);
		}).catch(function() { self._scrubLoading = false; });
	},

	_getScrubModel: function() {
		var now = Math.floor(Date.now() / 1000), src = this._scrubData;
		var pts = (src && Array.isArray(src.points)) ? src.points : [];
		var resolution = (src && src.resolution) || '1d', stepSec = (src && src.stepSec) || fallbackStepForRes(resolution);
		var rawMin = (src && src.minTs > 0) ? src.minTs : ((src && src.startTs > 0) ? src.startTs : 0);
		var rawMax = (src && src.maxTs > 0) ? src.maxTs : ((src && src.endTs > 0) ? src.endTs : 0);
		if (pts.length < 2) {
			var sd = this.seriesData;
			if (sd && Array.isArray(sd.points) && sd.points.length >= 2) {
				pts = sd.points; resolution = sd.resolution || '1m'; stepSec = sd.stepSec || fallbackStepForRes(resolution);
				rawMin = sd.minTs || sd.startTs || pts[0].ts; rawMax = Math.max(now, sd.maxTs || sd.endTs || pts[pts.length - 1].ts);
			} else if (this.ring && this.ring.length >= 1) {
				pts = this.ring; resolution = '1s'; stepSec = 1; rawMin = pts[0].ts; rawMax = Math.max(now, pts[pts.length - 1].ts);
			}
		}
		var nowAnchor = (src && Array.isArray(src.points) && src.points.length >= 2) ? (Math.floor(now / 60) * 60) : now;
		var maxTs = Math.max(nowAnchor, rawMax || nowAnchor);
		var minTs = rawMin || (pts.length ? pts[0].ts : (maxTs - MIN_ZOOM_SEC));
		if (maxTs - minTs > SCRUB_MAX_SPAN_SEC) minTs = maxTs - SCRUB_MAX_SPAN_SEC;
		if (this.zoomWindow && this.zoomWindow.start > 0 && this.zoomWindow.start < minTs) minTs = Math.floor(this.zoomWindow.start);
		if (this.customRange && this.customRange.start > 0 && this.customRange.start < minTs) minTs = Math.floor(this.customRange.start);
		if (maxTs - minTs < MIN_ZOOM_SEC) minTs = maxTs - MIN_ZOOM_SEC;

		var filtered = [], maxRate = 0, maxDown = 0, maxProxy = 0, maxUp = 0;
		for (var i = 0; i < pts.length; i++) {
			var p = pts[i]; if (!p || p.ts < minTs - stepSec || p.ts > maxTs + stepSec) continue;
			var dd = nonNeg(p.dd), pd = nonNeg(p.pd), du = nonNeg(p.du), pu = nonNeg(p.pu);
			var downRate = p.dn != null ? Math.max(dd + pd, nonNeg(p.dn)) : (dd + pd);
			var upRate = p.up != null ? Math.max(du + pu, nonNeg(p.up)) : (du + pu);
			var proxyRate = pd + pu;
			var rate = downRate + upRate;
			var bytes = nonNeg(p.dnB != null ? p.dnB : downRate * stepSec) + nonNeg(p.upB != null ? p.upB : upRate * stepSec);
			if (downRate > maxDown) maxDown = downRate;
			if (proxyRate > maxProxy) maxProxy = proxyRate;
			if (upRate > maxUp) maxUp = upRate;
			if (downRate > maxRate) maxRate = downRate;
			if (proxyRate > maxRate) maxRate = proxyRate;
			if (upRate > maxRate) maxRate = upRate;
			filtered.push({ ts: p.ts, rate: rate, downRate: downRate, proxyRate: proxyRate, upRate: upRate, bytes: bytes });
		}
		return {
			minTs: minTs, maxTs: maxTs, domainSec: Math.max(MIN_ZOOM_SEC, maxTs - minTs),
			resolution: resolution, stepSec: Math.max(1, stepSec), points: filtered,
			maxRate: maxRate, maxDown: maxDown, maxProxy: maxProxy, maxUp: maxUp
		};
	},

	_sumScrubBytes: function(model, winStart, winEnd) {
		if (!model || !model.points || !model.points.length) return 0;
		var pts = model.points, step = Math.max(1, model.stepSec || 1), total = 0;
		for (var i = 0; i < pts.length; i++) {
			var p = pts[i], bStart = p.ts, bEnd = p.ts + step;
			if (bEnd <= winStart || bStart >= winEnd) continue;
			total += p.bytes * Math.max(0, Math.min(1, (Math.min(winEnd, bEnd) - Math.max(winStart, bStart)) / step));
		}
		return Math.round(total);
	},

	_updateScrubber: function(ps) {
		var ov = this.ov; if (!byId(ov, 'zora-lc-scrubber')) return;
		var model = this._getScrubModel(), en = zi18n.isEn(), pts = model.points, n = pts.length, domainSec = model.domainSec;
		var mode = normalizeMode(this.mode), showProxy = (mode !== 'direct') && (model.maxProxy > 0), showUp = model.maxUp > 0;
		var sparkSig = [en ? 'en' : 'zh', mode, model.minTs, model.maxTs, n, Math.round(model.maxRate), Math.round(model.maxDown), Math.round(model.maxProxy), Math.round(model.maxUp), n ? (pts[0].ts + ':' + pts[n - 1].ts) : '0'].join('|');
		if (this._scrubSparkSig !== sparkSig) {
			this._scrubSparkSig = sparkSig;
			var lineD = '', areaD = '', proxyD = '', upD = '', baseY = SCRUB_SVG_H - 2, plotH = Math.max(4, baseY - 4), peak = model.maxRate > 0 ? model.maxRate : 1;
			// Mild power compression keeps lower-rate upload/proxy lines legible alongside high download spikes.
			var scaleY = function(v) {
				if (!(v > 0)) return baseY;
				return baseY - Math.pow(Math.max(0, Math.min(1, v / peak)), 0.65) * plotH;
			};
			if (n >= 2) {
				var dnSegs = new Array(n), prxSegs = showProxy ? new Array(n) : null, upSegs = showUp ? new Array(n) : null;
				var firstX = 0, lastX = SCRUB_SVG_W;
				for (var i = 0; i < n; i++) {
					var pt = pts[i], pfx = (i === 0 ? 'M' : 'L');
					var x = Math.max(0, Math.min(1, (pt.ts - model.minTs) / domainSec)) * SCRUB_SVG_W, xStr = x.toFixed(1);
					if (i === 0) firstX = x;
					if (i === n - 1) lastX = x;
					dnSegs[i] = pfx + xStr + ',' + scaleY(pt.downRate).toFixed(1);
					if (prxSegs) prxSegs[i] = pfx + xStr + ',' + scaleY(pt.proxyRate).toFixed(1);
					if (upSegs) upSegs[i] = pfx + xStr + ',' + scaleY(pt.upRate).toFixed(1);
				}
				lineD = dnSegs.join(' ');
				areaD = 'M' + firstX.toFixed(1) + ',' + baseY + ' L' + dnSegs[0].slice(1) + ' ' + dnSegs.slice(1).join(' ') + ' L' + lastX.toFixed(1) + ',' + baseY + ' Z';
				if (prxSegs) proxyD = prxSegs.join(' ');
				if (upSegs) upD = upSegs.join(' ');
			} else if (n === 1) {
				var yDn = scaleY(pts[0].downRate).toFixed(1);
				lineD = 'M0,' + yDn + ' L' + SCRUB_SVG_W + ',' + yDn;
				areaD = 'M0,' + baseY + ' L0,' + yDn + ' L' + SCRUB_SVG_W + ',' + yDn + ' L' + SCRUB_SVG_W + ',' + baseY + ' Z';
				if (showProxy && pts[0].proxyRate > 0) { var yPrx = scaleY(pts[0].proxyRate).toFixed(1); proxyD = 'M0,' + yPrx + ' L' + SCRUB_SVG_W + ',' + yPrx; }
				if (showUp && pts[0].upRate > 0) { var yUp = scaleY(pts[0].upRate).toFixed(1); upD = 'M0,' + yUp + ' L' + SCRUB_SVG_W + ',' + yUp; }
			}
			setAttrIf(byId(ov, 'zora-lc-scrub-area'), 'd', areaD);
			setAttrIf(byId(ov, 'zora-lc-scrub-line'), 'd', lineD);
			setAttrIf(byId(ov, 'zora-lc-scrub-proxy'), 'd', proxyD);
			setAttrIf(byId(ov, 'zora-lc-scrub-up'), 'd', upD);
			syncSpans(byId(ov, 'zora-lc-scrub-ticks'), [fmtScrubTick(model.minTs, domainSec), fmtScrubTick(Math.round((model.minTs + model.maxTs) * 0.5), domainSec), en ? 'Now' : '现在']);
		}
		var selEl = byId(ov, 'zora-lc-scrub-sel');
		if (selEl) {
			var bounds = this._getViewBounds(), actStart = (ps && ps.viewStart > 0) ? ps.viewStart : bounds.start, actEnd = (ps && ps.viewEnd > actStart) ? ps.viewEnd : bounds.end;
			var cStart = Math.max(model.minTs, Math.min(model.maxTs, actStart)), cEnd = Math.max(cStart, Math.min(model.maxTs, actEnd));
			var visWPct = Math.max(1.8, Math.min(100, ((cEnd - cStart) / domainSec) * 100));
			var visLPct = Math.max(0, Math.min(100 - visWPct, ((cStart - model.minTs) / domainSec) * 100));
			var isLive = this._isLiveMode(), selSig = visLPct.toFixed(2) + '|' + visWPct.toFixed(2) + '|' + (isLive ? '1' : '0');
			if (this._scrubSelSig !== selSig) {
				this._scrubSelSig = selSig; selEl.hidden = false;
				setStyleIf(selEl, 'display', ''); setStyleIf(selEl, 'left', visLPct.toFixed(2) + '%'); setStyleIf(selEl, 'width', visWPct.toFixed(2) + '%');
				selEl.classList.toggle('is-live', isLive);
			}
		}
	},

	_bindScrubberEvents: function() {
		var self = this, scrubEl = byId(this.ov, 'zora-lc-scrubber');
		if (!scrubEl) return;
		var hoverEl = byId(this.ov, 'zora-lc-scrub-hover'), tipEl = byId(this.ov, 'zora-lc-scrub-tip'), isDragging = false;

		var computeSliceForRatio = function(model, ratio) {
			var bounds = self._getViewBounds(), sliceDur;
			if (!self._isLiveMode()) {
				var curDur = Math.max(MIN_ZOOM_SEC, bounds.end - bounds.start);
				sliceDur = (curDur >= model.domainSec * 0.92) ? Math.min(86400, Math.max(MIN_ZOOM_SEC, Math.round(model.domainSec * 0.2))) : curDur;
			} else {
				sliceDur = (model.domainSec <= 86400) ? Math.max(MIN_ZOOM_SEC, Math.round(model.domainSec * 0.25)) : 86400;
			}
			sliceDur = Math.max(MIN_ZOOM_SEC, Math.min(model.domainSec, sliceDur));
			var winStart = Math.round(model.minTs + ratio * model.domainSec - sliceDur * 0.5), winEnd = winStart + sliceDur;
			if (winStart < model.minTs) { winStart = model.minTs; winEnd = Math.min(model.maxTs, winStart + sliceDur); }
			if (winEnd > model.maxTs) { winEnd = model.maxTs; winStart = Math.max(model.minTs, winEnd - sliceDur); }
			return { start: winStart, end: winEnd };
		};
		var showPreview = function(model, winStart, winEnd, brushing) {
			var visWPct = Math.max(1.8, Math.min(100, ((winEnd - winStart) / model.domainSec) * 100));
			var visLPct = Math.max(0, Math.min(100 - visWPct, ((winStart - model.minTs) / model.domainSec) * 100));
			if (hoverEl) {
				hoverEl.hidden = false; setStyleIf(hoverEl, 'display', ''); setStyleIf(hoverEl, 'left', visLPct.toFixed(2) + '%');
				setStyleIf(hoverEl, 'width', visWPct.toFixed(2) + '%'); hoverEl.classList.toggle('is-brushing', !!brushing);
			}
			if (tipEl) {
				setTextIf(tipEl, fmtWindowRange(winStart, winEnd, model.resolution) + ' · ' + fmtBytes(self._sumScrubBytes(model, winStart, winEnd)));
				tipEl.hidden = false; setStyleIf(tipEl, 'display', ''); setStyleIf(tipEl, 'left', Math.max(12, Math.min(88, visLPct + visWPct * 0.5)).toFixed(1) + '%');
			}
		};
		var hidePreview = function() {
			if (hoverEl) { hoverEl.hidden = true; setStyleIf(hoverEl, 'display', 'none'); hoverEl.classList.remove('is-brushing'); }
			if (tipEl) { tipEl.hidden = true; setStyleIf(tipEl, 'display', 'none'); }
		};

		scrubEl.addEventListener('pointermove', function(e) {
			if (isDragging) return;
			var rect = scrubEl.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
			var model = self._getScrubModel(), slice = computeSliceForRatio(model, Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
			showPreview(model, slice.start, slice.end, false);
		});
		scrubEl.addEventListener('pointerleave', function() { if (!isDragging) hidePreview(); });
		scrubEl.addEventListener('pointercancel', function() { if (!isDragging) hidePreview(); });

		scrubEl.addEventListener('pointerdown', function(e) {
			if (e.pointerType === 'mouse' && e.button !== 0) return;
			var rect = scrubEl.getBoundingClientRect(); if (!rect || rect.width <= 0) return;
			e.preventDefault();
			var model = self._getScrubModel(), startX = Math.max(0, Math.min(rect.width, e.clientX - rect.left)), curX = startX;
			if (self._scrubCleanup) { self._scrubCleanup(); self._scrubCleanup = null; }
			var cleanup = function() {
				isDragging = false;
				window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
				window.removeEventListener('pointercancel', onAbort); window.removeEventListener('keydown', onKey);
				self._scrubCleanup = null;
			};
			var calcBrushBounds = function(ax, bx) {
				var t0 = Math.floor(model.minTs + (Math.min(ax, bx) / rect.width) * model.domainSec);
				var t1 = Math.ceil(model.minTs + (Math.max(ax, bx) / rect.width) * model.domainSec);
				if (t1 - t0 < MIN_ZOOM_SEC) {
					var mid = Math.round((t0 + t1) * 0.5);
					t0 = Math.max(model.minTs, mid - Math.floor(MIN_ZOOM_SEC * 0.5));
					t1 = Math.min(model.maxTs, t0 + MIN_ZOOM_SEC);
					if (t1 - t0 < MIN_ZOOM_SEC) t0 = Math.max(model.minTs, t1 - MIN_ZOOM_SEC);
				}
				return { start: t0, end: t1 };
			};
			var onMove = function(ev) {
				curX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
				if (Math.abs(curX - startX) >= 6) { isDragging = true; var br = calcBrushBounds(startX, curX); showPreview(model, br.start, br.end, true); }
			};
			var onUp = function(ev) {
				curX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
				var wasDrag = isDragging || (Math.abs(curX - startX) >= 6);
				cleanup(); hidePreview();
				var target = wasDrag ? calcBrushBounds(startX, curX) : computeSliceForRatio(model, Math.max(0, Math.min(1, curX / rect.width)));
				self._enterZoomWindow(target.start, target.end);
			};
			var onAbort = function() { cleanup(); hidePreview(); };
			var onKey = function(ev) { if (ev.key === 'Escape') onAbort(); };
			self._scrubCleanup = cleanup;
			window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
			window.addEventListener('pointercancel', onAbort); window.addEventListener('keydown', onKey);
		});
	},

	_updateZoombar: function(ps) {
		var ov = this.ov, zoombar = byId(ov, 'zora-lc-zoombar'); if (!zoombar) return;
		var isLive = this._isLiveMode();
		zoombar.hidden = isLive; setStyleIf(zoombar, 'display', isLive ? 'none' : '');
		if (isLive) return;
		var en = zi18n.isEn(), res = (ps && ps.resolution) || '1m', bounds = this._getViewBounds();
		var winStart = (ps && ps.viewStart) || bounds.start, winEnd = (ps && ps.viewEnd) || bounds.end, winSec = Math.max(1, winEnd - winStart);
		setTextIf(byId(ov, 'zora-lc-zb-info'), this.zoomWindow ? (fmtWindowRange(winStart, winEnd, res) + ' · ' + res) : (spanDisplayLabel(this.span, en) + ' · ' + res + ' (' + fmtWindowRange(winStart, winEnd, res) + ')'));
		setTextIf(byId(ov, 'zora-lc-zb-hint'), this._seriesLoading ? (en ? 'Loading…' : '加载中…') : (this._seriesError ? (en ? 'Unavailable' : '暂无历史接口') : (en ? 'Drag to zoom · Double-click reset' : '拖拽框选缩放 · 双击重置')));
		var maxDur = Math.max(MAX_ZOOM_SEC, bounds.now - bounds.minAllowed);
		var setDis = function(act, dis) { var el = zoombar.querySelector('[data-lc-zb="' + act + '"]'); if (el) el.disabled = dis; };
		setDis('pan-left', winStart <= bounds.minAllowed + 10); setDis('pan-right', winEnd >= bounds.now - 10);
		setDis('zoom-out', winSec >= maxDur - 10); setDis('zoom-in', winSec <= MIN_ZOOM_SEC + 5);
		setTextIf(zoombar.querySelector('[data-lc-zb="live"]'), en ? 'Back to Live' : '● 返回实时');
	},

	_renderDetailHtml: function(hoverIdx) {
		var ps = this._plotState; if (!ps) return '';
		var pts = ps.pts || [], en = zi18n.isEn(), directLbl = en ? 'Direct' : '直连', proxyLbl = en ? 'Proxy' : '代理', res = ps.resolution || '1s';
		var sep = '<span class="ztd-sep">·</span>';
		var dot = function(c) { return '<span class="cbd-dot" style="background:' + c + '"></span>'; };
		if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < pts.length) {
			var p = pts[hoverIdx];
			var bucketSec = Math.max(1, Number(ps.stepSec) || fallbackStepForRes(res));
			var isAggBucket = !ps.isLive && bucketSec >= 60;
			var badgeTxtHover = fmtHoverTime(p.ts, res, ps.isLive);
			var buildSub = function(dRate, pRate, volBytes) {
				var d = nonNeg(dRate), px = nonNeg(pRate);
				if (d <= 0 && px <= 0) return '';
				var parts = [];
				if (d > 0 && px > 0) parts.push((en ? 'Dir ' : '直连 ') + fmtRateCompact(d) + ' / ' + (en ? 'Prx ' : '代理 ') + fmtRateCompact(px));
				else parts.push(d > 0 ? directLbl : proxyLbl);
				if (isAggBucket && nonNeg(volBytes) > 0) parts.push(fmtBytesCompact(volBytes));
				return ' <span class="zlc-d-sub">(' + parts.join(' · ') + ')</span>';
			};
			var inspectLabel = en ? 'Inspect moment' : '透视此时刻';
			var inspectBtn = (p.ts != null) ? ('<button type="button" class="zora-ts-inspect-btn zora-lc-ts-btn" data-lc-ts-inspect="' + esc(String(p.ts)) + '" title="' + esc(inspectLabel) + '" aria-label="' + esc(inspectLabel) + '">' + SVG_TS_INSPECT + '</button>') : '';
			return '<span class="z-tag is-mono">' + esc(badgeTxtHover) + '</span>' + inspectBtn + sep +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-down)"></span><span class="zlc-d-text">' + zicons.ARROW_DN + ' <strong>' + fmtRate(p.totDn) + '</strong>' + buildSub(p.dd, p.pd, p.dnB) + '</span></span>' + sep +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--dir-up)"></span><span class="zlc-d-text">' + zicons.ARROW_UP + ' <strong>' + fmtRate(p.totUp) + '</strong>' + buildSub(p.du, p.pu, p.upB) + '</span></span>';
		}
		if (!ps.isLive) {
			var tot = ps.totals || { dd: 0, du: 0, pd: 0, pu: 0 };
			var badgeTxt = this.zoomWindow ? ((en ? 'Zoom' : '缩放') + ' · ' + res) : (spanDisplayLabel(this.span, en) + ' · ' + res);
			return '<span class="z-tag is-mono">' + esc(badgeTxt) + '</span><span class="zlc-d-span">' + (en ? (pts.length + ' pts') : (pts.length + ' 桶')) + '</span>' + sep +
				'<span class="zlc-d-item">' + dot('var(--direct-down)') + zicons.ARROW_DN + ' <strong>' + fmtBytes(tot.dd + tot.pd) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtBytes(tot.dd) + ' / ' + proxyLbl + ' ' + fmtBytes(tot.pd) + ')</span></span>' + sep +
				'<span class="zlc-d-item">' + dot('var(--dir-up)') + zicons.ARROW_UP + ' <strong>' + fmtBytes(tot.du + tot.pu) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtBytes(tot.du) + ' / ' + proxyLbl + ' ' + fmtBytes(tot.pu) + ')</span></span>' + sep +
				'<span class="zlc-d-item">' + (en ? 'Peak ' : '峰值 ') + '<strong>' + fmtRate(ps.peakBps) + '</strong></span>';
		}
		if (!pts.length) return '';
		var last = pts[pts.length - 1];
		return '<span class="zlc-d-item">' + dot('var(--direct-down)') + directLbl + ' ' + zicons.ARROW_DN + ' ' + fmtRate(last.dd) + '</span>' +
			'<span class="zlc-d-item">' + dot('var(--proxy-down)') + proxyLbl + ' ' + zicons.ARROW_DN + ' ' + fmtRate(last.pd) + '</span>' + sep +
			'<span class="zlc-d-item">' + dot('var(--direct-up)') + directLbl + ' ' + zicons.ARROW_UP + ' ' + fmtRate(last.du) + '</span>' +
			'<span class="zlc-d-item">' + dot('var(--proxy-up)') + proxyLbl + ' ' + zicons.ARROW_UP + ' ' + fmtRate(last.pu) + '</span>';
	},

	_positionDot: function(dot, xSvg, ySvg, stageW, stageH) {
		if (dot && stageW > 0 && stageH > 0) setStyleIf(dot, 'transform', 'translate3d(' + ((xSvg / SVG_W) * stageW).toFixed(1) + 'px,' + ((ySvg / SVG_H) * stageH).toFixed(1) + 'px,0) translate(-50%,-50%)');
	},

	_patchLiveDetail: function(detailEl) {
		var ps = this._plotState;
		if (!ps || (ps.isLive && (!ps.pts || !ps.pts.length))) {
			setTextIf(detailEl, ''); if (detailEl.hasAttribute('data-detail-mode')) detailEl.removeAttribute('data-detail-mode'); return;
		}
		if (!ps.isLive) {
			cancelTweens(this._tweens, ['dt-dd', 'dt-pd', 'dt-du', 'dt-pu']);
			var tot = ps.totals || { dd: 0, du: 0, pd: 0, pu: 0 };
			var seriesSig = 'series:' + this.span + ':' + (this.zoomWindow ? (this.zoomWindow.start + '-' + this.zoomWindow.end) : '') + ':' + ps.resolution + ':' + ps.pts.length + ':' + tot.dd + ':' + tot.pd + ':' + tot.du + ':' + tot.pu + ':' + Math.round(ps.peakBps) + ':' + zi18n.getLang();
			if (detailEl.getAttribute('data-detail-mode') !== seriesSig) { detailEl.innerHTML = this._renderDetailHtml(null); detailEl.setAttribute('data-detail-mode', seriesSig); }
			return;
		}
		var pts = ps.pts, last = pts[pts.length - 1], en = zi18n.isEn(), modeSig = 'live:' + (en ? 'en' : 'zh');
		if (detailEl.getAttribute('data-detail-mode') !== modeSig) {
			var directLbl = en ? 'Direct' : '直连', proxyLbl = en ? 'Proxy' : '代理';
			var dtItem = function(col, lbl, arr, k) { return '<span class="zlc-d-item"><span class="cbd-dot" style="background:' + col + '"></span>' + lbl + ' ' + arr + ' <span class="tabular" data-dt="' + k + '"></span></span>'; };
			detailEl.innerHTML = dtItem('var(--direct-down)', directLbl, zicons.ARROW_DN, 'dd') + dtItem('var(--proxy-down)', proxyLbl, zicons.ARROW_DN, 'pd') + '<span class="ztd-sep">·</span>' +
				dtItem('var(--direct-up)', directLbl, zicons.ARROW_UP, 'du') + dtItem('var(--proxy-up)', proxyLbl, zicons.ARROW_UP, 'pu');
			detailEl.setAttribute('data-detail-mode', modeSig);
		}
		['dd', 'pd', 'du', 'pu'].forEach(function(k) { tweenNum(this._tweens, 'dt-' + k, detailEl.querySelector('[data-dt="' + k + '"]'), last[k], fmtRate, 240); }, this);
	},

	_setHeadHovering: function(on) {
		var detailEl = byId(this.ov, 'zora-lc-detail');
		var headEl = detailEl && detailEl.parentNode;
		if (headEl && headEl.classList) headEl.classList.toggle('is-hovering', !!on);
	},

	_applyHover: function(hoverIdx) {
		var ov = this.ov, ps = this._plotState, stageEl = byId(ov, 'zora-lc-stage');
		var hoverLine = byId(ov, 'zora-lc-hover-line'), dotDn = byId(ov, 'zora-lc-hover-dot-dn'), dotUp = byId(ov, 'zora-lc-hover-dot-up'), detailEl = byId(ov, 'zora-lc-detail');
		var pt = (hoverIdx != null && ps && ps.pts) ? ps.pts[hoverIdx] : null;
		var headEl = detailEl && detailEl.parentNode;
		if (headEl && headEl.classList) headEl.classList.toggle('is-hovering', !!pt);
		if (detailEl) {
			if (pt) {
				var detailSig = hoverIdx + '|' + pt.ts + '|' + ps.mode + '|' + ps.resolution + '|' + (ps.isLive ? '1' : '0') + '|' + zi18n.getLang();
				if (this._lastHoverDetailSig !== detailSig) {
					cancelTweens(this._tweens, ['dt-dd', 'dt-pd', 'dt-du', 'dt-pu']);
					detailEl.removeAttribute('data-detail-mode'); detailEl.innerHTML = this._renderDetailHtml(hoverIdx); this._lastHoverDetailSig = detailSig;
				}
			} else { this._lastHoverDetailSig = ''; this._patchLiveDetail(detailEl); }
		}
		if (!pt) {
			if (hoverLine) hoverLine.classList.remove('is-visible');
			if (dotDn) dotDn.classList.remove('is-visible');
			if (dotUp) dotUp.classList.remove('is-visible');
			return;
		}
		var stageW = stageEl ? stageEl.clientWidth : 0, stageH = stageEl ? stageEl.clientHeight : 0, canPos = stageW > 0 && stageH > 0;
		if (hoverLine) { var xStr = pt.x.toFixed(2); setAttrIf(hoverLine, 'x1', xStr); setAttrIf(hoverLine, 'x2', xStr); hoverLine.classList.add('is-visible'); }
		var place = function(dot, y) { if (!dot) return; if (canPos) { this._positionDot(dot, pt.x, y, stageW, stageH); dot.classList.add('is-visible'); } else dot.classList.remove('is-visible'); }.bind(this);
		place(dotDn, pt.dnY); place(dotUp, pt.upY);
	},

	_updateKpisAndAxes: function(ps, cfg) {
		var ov = this.ov, en = zi18n.isEn(), pts = ps.pts || [], last = pts.length ? pts[pts.length - 1] : null, mode = ps.mode, isLive = ps.isLive;
		var dnEl = byId(ov, 'zora-lc-kpi-dn'), dnSubEl = byId(ov, 'zora-lc-kpi-dn-sub'), upEl = byId(ov, 'zora-lc-kpi-up'), upSubEl = byId(ov, 'zora-lc-kpi-up-sub');
		var peakEl = byId(ov, 'zora-lc-kpi-peak'), peakSubEl = byId(ov, 'zora-lc-kpi-peak-sub'), splitEl = byId(ov, 'zora-lc-kpi-split'), splitSubEl = byId(ov, 'zora-lc-kpi-split-sub');

		var dnLblWrap = byId(ov, 'zora-lc-kpi-dn-lbl'), upLblWrap = byId(ov, 'zora-lc-kpi-up-lbl');
		setTextIf((dnLblWrap && dnLblWrap.querySelector('[data-k="lbl"]')) || dnLblWrap, isLive ? (en ? 'Download' : '下行') : (en ? 'Total Down' : '下行总量'));
		setTextIf((upLblWrap && upLblWrap.querySelector('[data-k="lbl"]')) || upLblWrap, isLive ? (en ? 'Upload' : '上行') : (en ? 'Total Up' : '上行总量'));

		if (isLive && last) {
			var patchDir = function(dir, valEl, subEl, curVal, dVal, pVal, totVal, pkVal, dKey, pKey) {
				if (valEl) tweenNum(this._tweens, 'kpi-' + dir, valEl, curVal, fmtRate, 240);
				if (!subEl) return;
				var sig = 'live:' + (mode === '4way' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
				if (mode === '4way') {
					if (subEl.getAttribute('data-sub-sig') !== sig) {
						subEl.innerHTML = (en ? 'Dir ' : '直连 ') + '<span class="tabular" data-k="' + dKey + '"></span> · ' + (en ? 'Prx ' : '代理 ') + '<span class="tabular" data-k="' + pKey + '"></span>';
						subEl.setAttribute('data-sub-sig', sig);
					}
					tweenNum(this._tweens, 'kpi-' + dir + '-' + dKey, subEl.querySelector('[data-k="' + dKey + '"]'), dVal, fmtRateCompact, 240);
					tweenNum(this._tweens, 'kpi-' + dir + '-' + pKey, subEl.querySelector('[data-k="' + pKey + '"]'), pVal, fmtRateCompact, 240);
					setTitleIf(subEl, en ? ('Direct ' + fmtRate(dVal) + ' · Proxy ' + fmtRate(pVal)) : ('直连 ' + fmtRate(dVal) + ' · 代理 ' + fmtRate(pVal)));
				} else {
					var share = totVal > 0 ? Math.round(((mode === 'proxy' ? pVal : dVal) / totVal) * 100) : 0;
					if (subEl.getAttribute('data-sub-sig') !== sig) {
						subEl.innerHTML = (en ? '' : '占 ') + '<span class="tabular" data-k="sh"></span>% · ' + (en ? 'Peak ' : '峰 ') + '<span class="tabular" data-k="pk"></span>';
						subEl.setAttribute('data-sub-sig', sig);
					}
					tweenNum(this._tweens, 'kpi-' + dir + '-sh', subEl.querySelector('[data-k="sh"]'), share, Math.round, 240);
					tweenNum(this._tweens, 'kpi-' + dir + '-pk', subEl.querySelector('[data-k="pk"]'), pkVal, fmtRateCompact, 240);
				}
			}.bind(this);
			patchDir('dn', dnEl, dnSubEl, last.dnOuter, last.dd, last.pd, last.totDn, ps.peakDn, 'dd', 'pd');
			patchDir('up', upEl, upSubEl, last.upOuter, last.du, last.pu, last.totUp, ps.peakUp, 'du', 'pu');
		} else {
			cancelTweens(this._tweens, ['kpi-dn', 'kpi-dn-dd', 'kpi-dn-pd', 'kpi-dn-sh', 'kpi-dn-pk', 'kpi-up', 'kpi-up-du', 'kpi-up-pu', 'kpi-up-sh', 'kpi-up-pk']);
			var tot = ps.totals || { dd: 0, du: 0, pd: 0, pu: 0 };
			var patchHist = function(valEl, subEl, dB, pB) {
				var allB = dB + pB, shown = (mode === 'proxy') ? pB : (mode === 'direct' ? dB : allB);
				setTextIf(valEl, fmtBytes(shown));
				if (!subEl) return;
				subEl.removeAttribute('data-sub-sig');
				var txt = (mode === '4way')
					? ((en ? 'Dir ' : '直连 ') + fmtBytes(dB) + ' · ' + (en ? 'Prx ' : '代理 ') + fmtBytes(pB))
					: ((allB > 0 ? Math.round((shown / allB) * 100) : 0) + '% · ' + (en ? 'Avg ' : '均 ') + fmtRateCompact(shown / Math.max(1, ps.windowSec)));
				setTextIf(subEl, txt); setTitleIf(subEl, txt);
			};
			patchHist(dnEl, dnSubEl, tot.dd, tot.pd);
			patchHist(upEl, upSubEl, tot.du, tot.pu);
		}

		if (peakEl) {
			if (peakEl.getAttribute('data-pk-init') !== '1') {
				peakEl.innerHTML = zicons.ARROW_DN + '<span class="tabular" data-k="pk-dn"></span> ' + zicons.ARROW_UP + '<span class="tabular" data-k="pk-up"></span>';
				peakEl.setAttribute('data-pk-init', '1');
			}
			tweenNum(this._tweens, 'kpi-pk-dn', peakEl.querySelector('[data-k="pk-dn"]'), ps.peakDn, fmtRateCompact, 240);
			tweenNum(this._tweens, 'kpi-pk-up', peakEl.querySelector('[data-k="pk-up"]'), ps.peakUp, fmtRateCompact, 240);
			setTitleIf(peakEl, '↓ ' + fmtRate(ps.peakDn) + ' / ↑ ' + fmtRate(ps.peakUp));
		}
		setTextIf(peakSubEl, (en ? (this.scaleMode === 'sym' ? 'Sym ' : 'Split ') : (this.scaleMode === 'sym' ? '对称 ' : '独立 ')) + fmtAxisRate(ps.scaleDn));

		var totSplit = ps.sumProxy + ps.sumDirect, proxyPct = 0, directPct = 0;
		if (totSplit > 0) { proxyPct = Math.round((ps.sumProxy / totSplit) * 100); directPct = 100 - proxyPct; }
		else if (last) { var curTot = last.pd + last.pu + last.dd + last.du; if (curTot > 0) { proxyPct = Math.round(((last.pd + last.pu) / curTot) * 100); directPct = 100 - proxyPct; } }
		var hasSplitTraffic = (totSplit > 0 || (last && (last.totDn + last.totUp) > 0));
		if (splitEl) {
			if (hasSplitTraffic) tweenNum(this._tweens, 'kpi-split', splitEl, proxyPct, function(v) { var p = Math.max(0, Math.min(100, Math.round(v))); return p + '% / ' + (100 - p) + '%'; }, 240);
			else { cancelTween(this._tweens, 'kpi-split'); setTextIf(splitEl, en ? 'Idle' : '暂无流量'); }
			setTitleIf(splitEl, hasSplitTraffic ? (en ? (proxyPct + '% Proxy · ' + directPct + '% Direct') : (proxyPct + '% 代理 · ' + directPct + '% 直连')) : '');
		}
		setTextIf(splitSubEl, hasSplitTraffic
			? (isLive ? (en ? (proxyPct + '% Proxy · ' + directPct + '% Direct') : (proxyPct + '% 代理 · ' + directPct + '% 直连')) : ((en ? 'Total ' : '总计 ') + fmtBytes(totSplit)))
			: (en ? (pts.length + ' pts') : (pts.length + ' 采样')));

		setTextIf(byId(ov, 'zora-lc-y-dn-max'), fmtAxisRate(ps.scaleDn));
		setTextIf(byId(ov, 'zora-lc-y-dn-mid'), fmtAxisRate(ps.scaleDn / 2));
		setTextIf(byId(ov, 'zora-lc-y-up-mid'), fmtAxisRate(ps.scaleUp / 2));
		setTextIf(byId(ov, 'zora-lc-y-up-max'), fmtAxisRate(ps.scaleUp));

		var xaxisEl = byId(ov, 'zora-lc-xaxis');
		if (xaxisEl) {
			var n = pts.length, isNarrow = (Number(cfg && cfg.w) <= 4) || (window.innerWidth <= 680);
			var firstTs = isLive ? (n ? pts[0].ts : ps.viewStart) : ps.viewStart, endTs = isLive ? (n ? pts[n - 1].ts : ps.viewEnd) : ps.viewEnd;
			var winSec = Math.max(1, endTs - firstTs), res = ps.resolution || '1s';
			var nearNow = !isLive && !this.zoomWindow && this.span !== 'custom' && Math.abs(Math.floor(Date.now() / 1000) - endTs) <= Math.max(120, ps.stepSec * 2);
			var lastLabel = isLive ? (this.paused ? fmtClockFull(endTs) : (en ? 'Now' : '现在')) : (nearNow ? (en ? 'Now' : '现在') : fmtAxisTime(endTs, winSec, res));
			var fracs = (isNarrow || (isLive && n < 5)) ? [0, 0.5] : [0, 0.25, 0.5, 0.75];
			var xLabels = fracs.map(function(f) {
				var t = (isLive && n) ? pts[Math.floor((n - 1) * f)].ts : Math.round(firstTs + winSec * f);
				return fmtAxisTime(f === 0 ? firstTs : t, winSec, res);
			});
			xLabels.push(lastLabel);
			syncSpans(xaxisEl, xLabels, function(xi) { return (xi === xLabels.length - 1 && (isLive || nearNow)) ? 'is-now' : ''; });
		}
	},

	_updateSvgPaths: function(ps) {
		var ov = this.ov, pts = ps.pts || [], n = pts.length;
		var xs = new Array(n), dnOY = new Array(n), dnIY = new Array(n), upOY = new Array(n), upIY = new Array(n);
		for (var i = 0; i < n; i++) { xs[i] = pts[i].x; dnOY[i] = pts[i].dnY; dnIY[i] = pts[i].dnInnerY; upOY[i] = pts[i].upY; upIY[i] = pts[i].upInnerY; }
		var dnOuterPath = buildMonotonePaths(xs, dnOY, SVG_MID_Y, SVG_MIN_Y, SVG_MID_Y);
		var upOuterPath = buildMonotonePaths(xs, upOY, SVG_MID_Y, SVG_MID_Y, SVG_MAX_Y);
		var is4Way = ps.mode === '4way';
		var dnInnerPath = is4Way ? buildMonotonePaths(xs, dnIY, SVG_MID_Y, SVG_MIN_Y, SVG_MID_Y) : { stroke: '', area: '' };
		var upInnerPath = is4Way ? buildMonotonePaths(xs, upIY, SVG_MID_Y, SVG_MID_Y, SVG_MAX_Y) : { stroke: '', area: '' };
		var isDir = ps.mode === 'direct';
		var dnOuterStroke = isDir ? 'var(--direct-down)' : 'var(--proxy-down)', upOuterStroke = isDir ? 'var(--direct-up)' : 'var(--proxy-up)';
		var setPair = function(pfx, path, fill, stroke) {
			var a = byId(ov, pfx + '-area'), l = byId(ov, pfx + '-line');
			setAttrIf(a, 'd', path.area); if (fill) setAttrIf(a, 'fill', fill);
			setAttrIf(l, 'd', path.stroke); if (stroke) setAttrIf(l, 'stroke', stroke);
		};
		setPair('zora-lc-dn-outer', dnOuterPath, isDir ? 'url(#zora-lc-grad-dn-direct)' : 'url(#zora-lc-grad-dn-outer)', dnOuterStroke);
		setPair('zora-lc-dn-inner', dnInnerPath, null, null);
		setPair('zora-lc-up-outer', upOuterPath, isDir ? 'url(#zora-lc-grad-up-direct)' : 'url(#zora-lc-grad-up-outer)', upOuterStroke);
		setPair('zora-lc-up-inner', upInnerPath, null, null);

		var emptyMsgEl = byId(ov, 'zora-lc-empty-msg');
		if (emptyMsgEl) {
			var en = zi18n.isEn(), showEmpty = !ps.isLive && n === 0;
			emptyMsgEl.hidden = !showEmpty; setStyleIf(emptyMsgEl, 'display', showEmpty ? 'flex' : 'none');
			if (showEmpty) setTextIf(emptyMsgEl, this._seriesLoading ? zi18n.t('common.loading') : (this._seriesError ? (en ? 'Historical series unavailable' : '历史序列数据暂不可用') : (en ? 'No recorded traffic in this window' : '该时间窗口暂无流量记录')));
		}

		var last = n > 0 ? pts[n - 1] : null, stageEl = byId(ov, 'zora-lc-stage');
		var stageW = stageEl ? stageEl.clientWidth : 0, stageH = stageEl ? stageEl.clientHeight : 0;
		var showLiveDots = ps.isLive && !this.paused && n > 0 && stageW > 0 && stageH > 0;
		if (stageEl) setStyleIf(stageEl, 'opacity', (!ps.isLive && this._seriesLoading && n > 0) ? '0.68' : '');
		var syncEdge = function(id, yVal, col) {
			var el = byId(ov, id); if (!el) return;
			el.classList.toggle('is-visible', showLiveDots);
			if (showLiveDots && last) { this._positionDot(el, last.x, yVal, stageW, stageH); setStyleIf(el, 'background', col); }
		}.bind(this);
		syncEdge('zora-lc-edge-dn', last ? last.dnY : 0, dnOuterStroke);
		syncEdge('zora-lc-edge-up', last ? last.upY : 0, upOuterStroke);
	},

	_paintPlot: function(cfg) {
		var ps = this._buildPoints();
		this._plotState = ps;
		if (this._hoverIdx !== null && this._hoverIdx >= ps.pts.length) this._hoverIdx = ps.pts.length ? (ps.pts.length - 1) : null;
		this._updateZoombar(ps);
		this._updateKpisAndAxes(ps, cfg);
		this._updateSvgPaths(ps);
		this._updateScrubber(ps);
		this._applyHover(this._hoverIdx);
	},

	render: function(isFastTick) {
		var ov = this.ov, box = byId(ov, 'zora-live-chart-body');
		if (!box) return;
		this._bindViewportListener(box);
		if (document.hidden || !isElInView(box)) { this._dirtyRender = true; cancelAllTweens(this._tweens); return; }
		this._dirtyRender = false;
		this._syncHeader();

		var isLive = this._isLiveMode();
		if (isLive && !this.ring.length) {
			cancelAllTweens(this._tweens); this._plotState = null; this._hoverIdx = null;
			this._renderedH = null; this._renderedW = null; this._renderedLang = null;
			var emptySig = zi18n.getLang();
			if (this._emptyLoadingSig !== emptySig || !box.firstElementChild) {
				this._emptyLoadingSig = emptySig;
				var keepLoadingBar = byId(this.ov, 'zora-lc-custom-bar');
				box.innerHTML = '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
				if (keepLoadingBar) box.appendChild(keepLoadingBar);
			}
			return;
		}
		this._emptyLoadingSig = '';

		var cfg = this._getCfg();
		this._ensureScrubData();

		if (!isLive) {
			if (!this.zoomWindow && this.span !== 'custom' && !this._seriesLoading && (Date.now() - this._seriesLastFetchAt) >= getSeriesRefreshMs()) {
				this._fetchSeries({ silent: !!this.seriesData });
			}
			var sd = this.seriesData;
			var seriesSig = [
				zi18n.getLang(), cfg.w, cfg.h, this.span,
				this.customRange ? (this.customRange.start + ':' + this.customRange.end) : '',
				this.zoomWindow ? (this.zoomWindow.start + ':' + this.zoomWindow.end) : '',
				this.mode, this.scaleMode, this._seriesLoading ? 1 : 0, this._seriesError || '',
				sd ? (sd.resolution + ':' + sd.startTs + ':' + sd.endTs + ':' + sd.points.length + ':' + sd.peakBps) : 'none'
			].join('|');
			if (isFastTick && this._lastSeriesRenderSig === seriesSig && byId(ov, 'zora-lc-stage')) return;
			this._ensureSkeleton(box, cfg);
			this._paintPlot(cfg);
			this._lastSeriesRenderSig = seriesSig;
			return;
		}

		this._lastSeriesRenderSig = '';
		var stageEl = byId(ov, 'zora-lc-stage');
		/* Preserve active hover inspection on 1s ticks while keeping KPIs current. */
		if (!(isFastTick && (this._hoverIdx !== null || (stageEl && stageEl.matches && stageEl.matches(':hover'))))) {
			this._ensureSkeleton(box, cfg);
		}
		this._paintPlot(cfg);
	}
});
