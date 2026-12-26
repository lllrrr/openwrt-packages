'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';

var esc = zrpc.esc;
var fmtRate = zrpc.fmtRate;
var fmtBytes = zrpc.fmtBytes;

var MAX_SAMPLES = 180;
var MIN_ZOOM_SEC = 180;
var MAX_ZOOM_SEC = 365 * 86400;
var SERIES_REFRESH_MS = 15000;
var SERIES_CACHE_TTL_SPAN = 8000;
var SERIES_CACHE_TTL_ZOOM = 30000;
var SCRUB_CACHE_TTL_MS = 5 * 60 * 1000;
var SCRUB_FAIL_BACKOFF_MS = 30000;
var SCRUB_MAX_SPAN_SEC = 180 * 86400;
var SCRUB_SVG_W = 540;
var SCRUB_SVG_H = 28;
var SPAN_SECONDS = {
	'3m': 180,
	'1h': 3600,
	'24h': 86400,
	'7d': 7 * 86400,
	'30d': 30 * 86400,
	'90d': 90 * 86400,
	'180d': 180 * 86400,
	'all': 365 * 86400,
	'custom': 14 * 86400
};

var SPAN_OPTIONS = [
	{ k: '3m',     zh: '实时',         en: 'Live (3m)' },
	{ k: '1h',     zh: '1 小时',       en: '1h' },
	{ k: '24h',    zh: '24 小时',      en: '24h' },
	{ k: '7d',     zh: '7 天',         en: '7d' },
	{ k: '30d',    zh: '30 天',        en: '30d' },
	{ k: '90d',    zh: '90 天',        en: '90d' },
	{ k: '180d',   zh: '半年 (180天)', en: '180d' },
	{ k: 'all',    zh: '全部历史',     en: 'All history' },
	{ k: 'custom', zh: '自定义时间段…', en: 'Custom range…' }
];

function normalizeSpan(span) {
	if (span === '3m' || span === '1h' || span === '24h' ||
		span === '7d' || span === '30d' || span === '90d' ||
		span === '180d' || span === 'all' || span === 'custom') {
		return span;
	}
	return '3m';
}

function normalizeMode(mode) {
	if (mode === '4way' || mode === 'proxy' || mode === 'direct') return mode;
	return '4way';
}
var SVG_W = 540;
var SVG_PAD_R = 12;
var SVG_PLOT_W = SVG_W - SVG_PAD_R;
var SVG_H = 180;
var SVG_MID_Y = 90;
var SVG_PAD_Y = 6;
var SVG_MIN_Y = 4;
var SVG_MAX_Y = 176;

function fmtAxisRate(bytesPerSec) {
	var v = Number(bytesPerSec) || 0;
	if (v <= 0) return '0';
	if (v < 1024) return Math.round(v) + 'B';
	if (v < 1024 * 1024) {
		var kb = v / 1024;
		return (kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')) + 'K';
	}
	if (v < 1024 * 1024 * 1024) {
		var mb = v / (1024 * 1024);
		return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + 'M';
	}
	return (v / (1024 * 1024 * 1024)).toFixed(1) + 'G';
}

function fmtRateCompact(bytesPerSec) {
	var v = Number(bytesPerSec) || 0;
	if (v <= 0) return '0B';
	if (v < 1024) return Math.round(v) + 'B';
	if (v < 1024 * 1024) {
		var kb = v / 1024;
		return (kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')) + 'K';
	}
	if (v < 1024 * 1024 * 1024) {
		var mb = v / (1024 * 1024);
		return (mb >= 100 ? Math.round(mb) : (mb >= 10 ? mb.toFixed(1) : mb.toFixed(2))) + 'M';
	}
	return (v / (1024 * 1024 * 1024)).toFixed(2) + 'G';
}

var SVG_PAUSE_ICON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/></svg>';
var SVG_PLAY_ICON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
var SVG_SCALE_SYM = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"/><polyline points="8 7 12 3 16 7"/><line x1="12" y1="3" x2="12" y2="9"/><polyline points="8 17 12 21 16 17"/><line x1="12" y1="21" x2="12" y2="15"/></svg>';
var SVG_SCALE_SPLIT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12" stroke-dasharray="2 2"/><polyline points="5 6 8 3 11 6"/><line x1="8" y1="3" x2="8" y2="10"/><polyline points="13 18 16 21 19 18"/><line x1="16" y1="21" x2="16" y2="14"/></svg>';
var SVG_CHEVRON_LEFT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
var SVG_CHEVRON_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
var SVG_MINUS = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var SVG_PLUS = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

function byId(ov, id) {
	if (ov && typeof ov.byId === 'function') return ov.byId(id);
	return document.getElementById(id);
}

function pad2(n) {
	return (n < 10 ? '0' : '') + n;
}

function fmtClockFull(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--:--';
	var d = new Date(n * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function fmtClockHM(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--';
	var d = new Date(n * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function fmtDateOnly(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--';
	var d = new Date(n * 1000);
	return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function fmtDateFull(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--';
	var d = new Date(n * 1000);
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function fmtDateShortYear(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--';
	var d = new Date(n * 1000);
	return String(d.getFullYear()).slice(-2) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function fmtInputDate(d) {
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function defaultCustomDates() {
	var endDt = new Date();
	var startDt = new Date(endDt.getTime() - 14 * 86400 * 1000);
	return { from: fmtInputDate(startDt), to: fmtInputDate(endDt) };
}

function parseLocalDateStart(str) {
	var m = String(str || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!m) return 0;
	var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
	var ts = Math.floor(d.getTime() / 1000);
	return isFinite(ts) && ts > 0 ? ts : 0;
}

function parseLocalDateEnd(str) {
	var m = String(str || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!m) return 0;
	var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 0);
	var ts = Math.floor(d.getTime() / 1000);
	return isFinite(ts) && ts > 0 ? ts : 0;
}

function fmtDateHour(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--';
	var d = new Date(n * 1000);
	return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':00';
}

function fmtDateHM(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--';
	var d = new Date(n * 1000);
	return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function fmtDateHMS(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--';
	var d = new Date(n * 1000);
	return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function isSameLocalDay(tsA, tsB) {
	var a = new Date(tsA * 1000);
	var b = new Date(tsB * 1000);
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function fmtAxisTime(ts, windowSec, resolution) {
	if (!ts) return '--';
	if (resolution === '1s' || windowSec <= 600) return fmtClockFull(ts);
	if (windowSec <= 86400) return fmtClockHM(ts);
	if (windowSec <= 7 * 86400) return fmtDateHour(ts);
	if (windowSec > 365 * 86400) return fmtDateShortYear(ts);
	return fmtDateOnly(ts);
}

function fmtHoverTime(ts, resolution, isLive) {
	if (!ts) return '--';
	if (resolution === '1d') {
		var curYr = (new Date()).getFullYear();
		var dYr = (new Date(ts * 1000)).getFullYear();
		return dYr !== curYr ? fmtDateFull(ts) : fmtDateOnly(ts);
	}
	if (resolution === '1h') return fmtDateHour(ts);
	if (resolution === '1m') return fmtDateHM(ts);
	if (isLive) return fmtClockFull(ts);
	var nowSec = Math.floor(Date.now() / 1000);
	return isSameLocalDay(ts, nowSec) ? fmtClockFull(ts) : fmtDateHMS(ts);
}

function fmtWindowRange(startTs, endTs, resolution) {
	if (!startTs || !endTs) return '--';
	if (isSameLocalDay(startTs, endTs)) {
		if (resolution === '1s') return fmtDateHMS(startTs) + ' – ' + fmtClockFull(endTs);
		return fmtDateHM(startTs) + ' – ' + fmtClockHM(endTs);
	}
	if ((endTs - startTs) <= 7 * 86400) {
		return fmtDateHM(startTs) + ' – ' + fmtDateHM(endTs);
	}
	var aYr = (new Date(startTs * 1000)).getFullYear();
	var bYr = (new Date(endTs * 1000)).getFullYear();
	if (aYr !== bYr) {
		return fmtDateFull(startTs) + ' – ' + fmtDateFull(endTs);
	}
	return fmtDateOnly(startTs) + ' – ' + fmtDateOnly(endTs);
}

function fmtScrubTick(ts, domainSec) {
	if (!ts) return '--';
	if (domainSec <= 3600) return fmtClockHM(ts);
	if (domainSec <= 2 * 86400) return fmtDateHM(ts);
	if (domainSec > 365 * 86400) return fmtDateShortYear(ts);
	return fmtDateOnly(ts);
}

function fallbackStepForRes(res) {
	if (res === '1s') return 1;
	if (res === '1h') return 3600;
	if (res === '1d') return 86400;
	return 60;
}

function spanDisplayLabel(span, en) {
	var sp = normalizeSpan(span);
	if (sp === '3m') return en ? 'Live (3m)' : '实时';
	if (sp === '1h') return en ? '1h' : '1 小时';
	if (sp === '24h') return en ? '24h' : '24 小时';
	if (sp === '7d') return en ? '7d' : '7 天';
	if (sp === '30d') return en ? '30d' : '30 天';
	if (sp === '90d') return en ? '90d' : '90 天';
	if (sp === '180d') return en ? '180d' : '半年';
	if (sp === 'all') return en ? 'All' : '全部历史';
	if (sp === 'custom') return en ? 'Custom' : '自定义';
	return String(sp || '');
}

function nonNeg(v) {
	var n = Number(v);
	return (isFinite(n) && n > 0) ? n : 0;
}

function prefersReducedMotion() {
	return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function isElInView(el) {
	if (!el) return true;
	var card = el._zoraCard;
	if (!card || !card.isConnected) {
		card = (el.closest && el.closest('.bento-card')) || null;
		el._zoraCard = card;
	}
	return card ? (card._zoraInView !== false) : true;
}

function setAttrIf(el, k, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (el.getAttribute(k) !== s) el.setAttribute(k, s);
}

function setTextIf(el, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (s === '') {
		if (el.textContent !== '') el.textContent = '';
		return;
	}
	if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
		if (el.firstChild.nodeValue !== s) el.firstChild.nodeValue = s;
	} else if (el.textContent !== s) {
		el.textContent = s;
	}
}

function setClassIf(el, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (el.className !== s) el.className = s;
}

function setStyleIf(el, prop, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (el.style[prop] !== s) el.style[prop] = s;
}

function setTitleIf(el, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (el.title !== s) el.title = s;
}

function readFastText(el) {
	if (!el) return '';
	if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) return el.firstChild.nodeValue;
	return el.textContent;
}

var activeTweens = new Map();
var tweenRafId = 0;
var tweenLastTick = 0;

function stopTweenLoopIfEmpty() {
	if (activeTweens.size === 0 && tweenRafId) {
		cancelAnimationFrame(tweenRafId);
		tweenRafId = 0;
		tweenLastTick = 0;
	}
}

function runTweenFrame(now) {
	tweenRafId = 0;
	if (activeTweens.size === 0) {
		tweenLastTick = 0;
		return;
	}
	if (tweenLastTick && (now - tweenLastTick) < 32) {
		tweenRafId = requestAnimationFrame(runTweenFrame);
		return;
	}
	tweenLastTick = now;
	var hidden = !!document.hidden;
	activeTweens.forEach(function(item, el) {
		if (!item.store || item.store[item.key] !== item.state) {
			activeTweens.delete(el);
			return;
		}
		if (hidden || !el.isConnected || !isElInView(el)) {
			item.state.cur = item.to;
			activeTweens.delete(el);
			if (el.isConnected) {
				var snapStr = String(item.fmt(item.to));
				if (snapStr !== item.lastText) {
					setTextIf(el, snapStr);
					item.lastText = snapStr;
				}
			}
			return;
		}
		if (!item.start) item.start = now;
		var t = Math.min(1, Math.max(0, (now - item.start) / item.dur));
		var eased = 1 - Math.pow(1 - t, 3);
		var val = (t >= 1) ? item.to : (item.from + (item.to - item.from) * eased);
		item.state.cur = val;
		var str = String(item.fmt(val));
		if (str !== item.lastText) {
			setTextIf(el, str);
			item.lastText = str;
		}
		if (t >= 1) {
			item.state.cur = item.to;
			activeTweens.delete(el);
		}
	});
	if (activeTweens.size > 0) {
		tweenRafId = requestAnimationFrame(runTweenFrame);
	} else {
		tweenLastTick = 0;
	}
}

function cancelTween(store, key) {
	if (!store || !store[key]) return;
	var prev = store[key];
	if (prev.el) {
		var act = activeTweens.get(prev.el);
		if (act && act.store === store && act.key === key) {
			activeTweens.delete(prev.el);
		}
	}
	delete store[key];
	stopTweenLoopIfEmpty();
}

function cancelAllTweens(store) {
	if (!store) return;
	var keys = Object.keys(store);
	for (var i = 0; i < keys.length; i++) {
		var prev = store[keys[i]];
		if (prev && prev.el) {
			var act = activeTweens.get(prev.el);
			if (act && act.store === store && act.key === keys[i]) {
				activeTweens.delete(prev.el);
			}
		}
		delete store[keys[i]];
	}
	stopTweenLoopIfEmpty();
}

function tweenNum(store, key, el, targetVal, fmtFn, durMs) {
	if (!el || !store) return;
	var target = Number(targetVal);
	if (!isFinite(target)) target = 0;
	var prev = store[key];
	if (prev && prev.el && prev.el !== el) {
		var oldAct = activeTweens.get(prev.el);
		if (oldAct && oldAct.store === store && oldAct.key === key) {
			activeTweens.delete(prev.el);
		}
	}
	var startVal = (prev && typeof prev.cur === 'number' && prev.el === el) ? prev.cur : NaN;
	var finalStr = String(fmtFn(target));
	var curText = readFastText(el);
	if (!prev || !isFinite(startVal) || prefersReducedMotion() || document.hidden ||
		!el.isConnected || !isElInView(el) || Math.abs(target - startVal) < 0.01 || curText === finalStr) {
		activeTweens.delete(el);
		stopTweenLoopIfEmpty();
		store[key] = { cur: target, el: el };
		if (curText !== finalStr) setTextIf(el, finalStr);
		return;
	}
	var dur = (typeof durMs === 'number' && durMs > 0) ? Math.min(durMs, 240) : 240;
	var start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
	var state = { cur: startVal, el: el };
	store[key] = state;
	activeTweens.set(el, {
		store: store,
		key: key,
		state: state,
		from: startVal,
		to: target,
		start: start,
		dur: dur,
		fmt: fmtFn,
		lastText: curText
	});
	if (!tweenRafId) {
		tweenRafId = requestAnimationFrame(runTweenFrame);
	}
}

function normalizeSample(raw) {
	if (!raw || typeof raw !== 'object') return null;
	var ts = Math.floor(Number(raw.ts) || 0);
	if (ts <= 0) return null;
	var dd = nonNeg(raw.dd);
	var du = nonNeg(raw.du);
	var pd = nonNeg(raw.pd);
	var pu = nonNeg(raw.pu);
	var dn = raw.dn != null ? Math.max(dd + pd, nonNeg(raw.dn)) : (dd + pd);
	var up = raw.up != null ? Math.max(du + pu, nonNeg(raw.up)) : (du + pu);
	var ddC = Math.min(dd, dn);
	var duC = Math.min(du, up);
	return {
		ts: ts,
		dn: dn,
		up: up,
		dd: ddC,
		du: duC,
		pd: pd,
		pu: pu,
		ddB: ddC,
		duB: duC,
		pdB: pd,
		puB: pu,
		dnB: dn,
		upB: up
	};
}

function normalizeSeriesResponse(res, fallbackSpan) {
	if (!res || typeof res !== 'object') return null;
	var resolution = String(res.resolution || '');
	if (!resolution) {
		var sp = String(fallbackSpan || '1h');
		if (sp === '3m') resolution = '1s';
		else if (sp === '1h' || sp === '24h') resolution = '1m';
		else if (sp === '7d' || sp === '30d') resolution = '1h';
		else resolution = '1d';
	}
	var stepSec = Math.max(1, Number(res.step_sec) || fallbackStepForRes(resolution));
	var rawPts = Array.isArray(res.points) ? res.points : [];
	var points = [];
	var sumDdB = 0;
	var sumDuB = 0;
	var sumPdB = 0;
	var sumPuB = 0;
	for (var i = 0; i < rawPts.length; i++) {
		var r = rawPts[i];
		if (!r || typeof r !== 'object') continue;
		var ts = Math.floor(Number(r.t != null ? r.t : r.ts) || 0);
		if (ts <= 0) continue;
		var ddB = nonNeg(r.dd);
		var duB = nonNeg(r.du);
		var pdB = nonNeg(r.pd);
		var puB = nonNeg(r.pu);
		var dnB = ddB + pdB;
		var upB = duB + puB;
		sumDdB += ddB;
		sumDuB += duB;
		sumPdB += pdB;
		sumPuB += puB;
		points.push({
			ts: ts,
			dd: ddB / stepSec,
			du: duB / stepSec,
			pd: pdB / stepSec,
			pu: puB / stepSec,
			dn: dnB / stepSec,
			up: upB / stepSec,
			ddB: ddB,
			duB: duB,
			pdB: pdB,
			puB: puB,
			dnB: dnB,
			upB: upB
		});
	}
	points.sort(function(a, b) { return a.ts - b.ts; });
	var tRaw = (res.totals && typeof res.totals === 'object') ? res.totals : null;
	var totals = {
		dd: tRaw ? nonNeg(tRaw.dd) : sumDdB,
		du: tRaw ? nonNeg(tRaw.du) : sumDuB,
		pd: tRaw ? nonNeg(tRaw.pd) : sumPdB,
		pu: tRaw ? nonNeg(tRaw.pu) : sumPuB
	};
	var startTs = Math.floor(Number(res.start_ts) || 0);
	var endTs = Math.floor(Number(res.end_ts) || 0);
	if (!startTs && points.length) startTs = points[0].ts;
	if (!endTs && points.length) endTs = points[points.length - 1].ts;
	var minTs = Math.floor(Number(res.min_ts) || 0);
	var maxTs = Math.floor(Number(res.max_ts) || 0);
	return {
		resolution: resolution,
		stepSec: stepSec,
		startTs: startTs,
		endTs: endTs,
		minTs: minTs,
		maxTs: maxTs,
		points: points,
		totals: totals,
		peakBps: nonNeg(res.peak_bps)
	};
}

function niceCeilRate(val) {
	var v = nonNeg(val);
	if (v <= 0) return 1024;
	var target = v * 1.12;
	if (target <= 1024) {
		var bSteps = [256, 512, 1024];
		for (var bi = 0; bi < bSteps.length; bi++) {
			if (target <= bSteps[bi]) return bSteps[bi];
		}
		return 1024;
	}
	var unit = 1024;
	if (target >= 1024 * 1024) unit = 1024 * 1024;
	if (target >= 1024 * 1024 * 1024) unit = 1024 * 1024 * 1024;
	var scaled = target / unit;
	var exp = Math.pow(10, Math.floor(Math.log(scaled) / Math.LN10));
	var norm = scaled / exp;
	var mult = 10;
	if (norm <= 1.0) mult = 1.0;
	else if (norm <= 1.25) mult = 1.25;
	else if (norm <= 1.5) mult = 1.5;
	else if (norm <= 2.0) mult = 2.0;
	else if (norm <= 3.0) mult = 3.0;
	else if (norm <= 5.0) mult = 5.0;
	else if (norm <= 8.0) mult = 8.0;
	return Math.max(1024, Math.round(mult * exp * unit));
}

function clampY(y, minY, maxY) {
	if (y < minY) return minY;
	if (y > maxY) return maxY;
	return y;
}

/* Fritsch-Carlson monotone cubic Bezier path builder; control points never overshoot past midY. */
function buildMonotonePaths(xs, ys, midY, minY, maxY) {
	var n = xs.length;
	if (!n) return { stroke: '', area: '' };
	if (n === 1) {
		var y0 = clampY(ys[0], minY, maxY);
		var yStr = y0.toFixed(2);
		var midStr = midY.toFixed(2);
		return {
			stroke: 'M0,' + yStr + ' L' + SVG_PLOT_W + ',' + yStr,
			area: 'M0,' + midStr + ' L0,' + yStr + ' L' + SVG_PLOT_W + ',' + yStr + ' L' + SVG_PLOT_W + ',' + midStr + ' Z'
		};
	}

	var d = new Array(n - 1);
	var m = new Array(n);
	var i;
	for (i = 0; i < n - 1; i++) {
		var dx = xs[i + 1] - xs[i];
		d[i] = dx > 1e-6 ? ((ys[i + 1] - ys[i]) / dx) : 0;
	}

	m[0] = d[0];
	m[n - 1] = d[n - 2];
	for (i = 1; i < n - 1; i++) {
		if (d[i - 1] * d[i] <= 0) {
			m[i] = 0;
		} else {
			m[i] = (d[i - 1] + d[i]) * 0.5;
		}
	}

	for (i = 0; i < n - 1; i++) {
		if (Math.abs(d[i]) < 1e-9) {
			m[i] = 0;
			m[i + 1] = 0;
		} else {
			var a = m[i] / d[i];
			var b = m[i + 1] / d[i];
			var s = a * a + b * b;
			if (s > 9) {
				var tau = 3 / Math.sqrt(s);
				m[i] = tau * a * d[i];
				m[i + 1] = tau * b * d[i];
			}
		}
	}

	var yStart = clampY(ys[0], minY, maxY);
	var segs = ['M' + xs[0].toFixed(2) + ',' + yStart.toFixed(2)];
	for (i = 0; i < n - 1; i++) {
		var h = (xs[i + 1] - xs[i]) / 3;
		var yA = clampY(ys[i], minY, maxY);
		var yB = clampY(ys[i + 1], minY, maxY);
		var segMin = Math.min(yA, yB);
		var segMax = Math.max(yA, yB);
		var cp1x = xs[i] + h;
		var cp1y = clampY(yA + m[i] * h, Math.max(minY, segMin), Math.min(maxY, segMax));
		var cp2x = xs[i + 1] - h;
		var cp2y = clampY(yB - m[i + 1] * h, Math.max(minY, segMin), Math.min(maxY, segMax));
		segs.push(
			'C' + cp1x.toFixed(2) + ',' + cp1y.toFixed(2) +
			' ' + cp2x.toFixed(2) + ',' + cp2y.toFixed(2) +
			' ' + xs[i + 1].toFixed(2) + ',' + yB.toFixed(2)
		);
	}

	var stroke = segs.join(' ');
	var midS = midY.toFixed(2);
	var area = 'M' + xs[0].toFixed(2) + ',' + midS +
		' L' + xs[0].toFixed(2) + ',' + yStart.toFixed(2) +
		' ' + segs.slice(1).join(' ') +
		' L' + xs[n - 1].toFixed(2) + ',' + midS + ' Z';
	return { stroke: stroke, area: area };
}

return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		var defCustom = defaultCustomDates();
		inst.ov = ov || null;
		inst.ring = [];
		inst.span = '3m';
		inst.customFrom = defCustom.from;
		inst.customTo = defCustom.to;
		inst.customRange = null;
		inst._customBarOpen = false;
		inst.zoomWindow = null;
		inst.seriesData = null;
		inst._seriesLoading = false;
		inst._seriesError = '';
		inst._seriesReqSeq = 0;
		inst._seriesFetchTimer = null;
		inst._seriesLastFetchAt = 0;
		inst._seriesCache = {};
		inst._lastSeriesRenderSig = '';
		inst._brushCleanup = null;
		inst._scrubData = null;
		inst._scrubLoading = false;
		inst._scrubLastAttemptAt = 0;
		inst._scrubCleanup = null;
		inst._scrubSparkSig = '';
		inst._scrubSelSig = '';
		inst.mode = '4way';
		inst.scaleMode = 'sym';
		inst.paused = false;
		inst._cfg = { w: 6, h: 2 };
		inst._lastTrafficRes = null;
		inst._hoverIdx = null;
		inst._plotState = null;
		inst._renderedH = null;
		inst._renderedW = null;
		inst._renderedLang = null;
		inst._lastHoverDetailSig = '';
		inst._lastPauseBtnSig = '';
		inst._lastScaleBtnSig = '';
		inst._emptyLoadingSig = '';
		inst._dirtyRender = false;
		inst._inViewCard = null;
		inst._onInView = null;
		inst._onResize = null;
		inst._tweens = {};
		return inst;
	},

	_isLiveMode: function() {
		return normalizeSpan(this.span) === '3m' && !this.zoomWindow;
	},

	_bindViewportListener: function(box) {
		var self = this;
		var card = (box && box.closest) ? box.closest('.bento-card') : null;
		if (card && this._inViewCard !== card) {
			if (this._inViewCard && this._onInView) {
				this._inViewCard.removeEventListener('zora:in-view', this._onInView);
			}
			this._inViewCard = card;
			this._onInView = function() {
				if (self._dirtyRender) {
					self._dirtyRender = false;
					self.render(false);
				}
			};
			card.addEventListener('zora:in-view', this._onInView);
		}
		if (!this._onResize) {
			this._onResize = function() {
				var curBox = byId(self.ov, 'zora-live-chart-body');
				if (curBox && self._dirtyRender && !document.hidden && isElInView(curBox)) {
					self._dirtyRender = false;
					self.render(false);
				}
			};
			window.addEventListener('resize', this._onResize);
		}
	},

	destroy: function() {
		cancelAllTweens(this._tweens);
		if (this._seriesFetchTimer) {
			clearTimeout(this._seriesFetchTimer);
			this._seriesFetchTimer = null;
		}
		if (this._brushCleanup) {
			this._brushCleanup();
			this._brushCleanup = null;
		}
		if (this._scrubCleanup) {
			this._scrubCleanup();
			this._scrubCleanup = null;
		}
		if (this._inViewCard && this._onInView) {
			this._inViewCard.removeEventListener('zora:in-view', this._onInView);
		}
		this._inViewCard = null;
		this._onInView = null;
		if (this._onResize) {
			window.removeEventListener('resize', this._onResize);
			this._onResize = null;
		}
	},

	_getViewBounds: function() {
		var now = Math.floor(Date.now() / 1000);
		var sd = this.seriesData;
		var start = 0;
		var end = 0;
		if (this.zoomWindow && this.zoomWindow.end > this.zoomWindow.start) {
			start = Math.floor(this.zoomWindow.start);
			end = Math.floor(this.zoomWindow.end);
		} else if (!this._isLiveMode() && sd && sd.endTs > sd.startTs) {
			start = sd.startTs;
			end = sd.endTs;
		} else if (this.span === 'custom' && this.customRange && this.customRange.end > this.customRange.start) {
			start = Math.floor(this.customRange.start);
			end = Math.floor(this.customRange.end);
		} else if (this._isLiveMode() && this.ring.length >= 2) {
			start = this.ring[0].ts;
			end = this.ring[this.ring.length - 1].ts;
			if (end - start < MIN_ZOOM_SEC) start = end - MIN_ZOOM_SEC;
		} else {
			end = now;
			start = now - (SPAN_SECONDS[normalizeSpan(this.span)] || MIN_ZOOM_SEC);
		}
		var minAllowed = now - MAX_ZOOM_SEC;
		if (sd && sd.minTs > 0 && sd.minTs < minAllowed) minAllowed = sd.minTs;
		if (this._scrubData && this._scrubData.minTs > 0 && this._scrubData.minTs < minAllowed) {
			minAllowed = this._scrubData.minTs;
		}
		if (this.customRange && this.customRange.start > 0 && this.customRange.start < minAllowed) {
			minAllowed = Math.floor(this.customRange.start);
		}
		var maxAllowed = (sd && sd.maxTs > 0) ? Math.max(now, sd.maxTs) : now;
		if (this._scrubData && this._scrubData.maxTs > maxAllowed) {
			maxAllowed = this._scrubData.maxTs;
		}
		return { start: start, end: end, now: now, minAllowed: minAllowed, maxAllowed: maxAllowed };
	},

	_setSpan: function(nextSpan, opts) {
		nextSpan = normalizeSpan(nextSpan);
		opts = opts || {};
		this.span = nextSpan;
		this._customBarOpen = (nextSpan === 'custom' && !!opts.fromDropdown);
		this.zoomWindow = null;
		this._hoverIdx = null;
		this._seriesError = '';
		this._lastSeriesRenderSig = '';
		if (this._seriesFetchTimer) {
			clearTimeout(this._seriesFetchTimer);
			this._seriesFetchTimer = null;
		}
		this._syncHeader();
		if (nextSpan === '3m') {
			this._seriesLoading = false;
			this.render(false);
		} else if (nextSpan === 'custom') {
			this._applyCustomRange();
		} else {
			this._fetchSeries({ immediate: true });
		}
	},

	_applyCustomRange: function() {
		var ov = this.ov;
		var en = zi18n.isEn();
		var fromEl = byId(ov, 'zora-lc-from');
		var toEl = byId(ov, 'zora-lc-to');
		var fromStr = (fromEl && fromEl.value) ? fromEl.value : this.customFrom;
		var toStr = (toEl && toEl.value) ? toEl.value : this.customTo;
		if (!fromStr || !toStr) {
			var def = defaultCustomDates();
			if (!fromStr) fromStr = def.from;
			if (!toStr) toStr = def.to;
		}
		var startTs = parseLocalDateStart(fromStr);
		var rawEndTs = parseLocalDateEnd(toStr);
		if (!startTs || !rawEndTs) {
			if (zrpc && typeof zrpc.toast === 'function') {
				zrpc.toast(en ? 'Select valid start and end dates' : '请选择有效的开始与结束日期', 'warn');
			}
			return;
		}
		if (rawEndTs < startTs) {
			var swapStr = fromStr;
			fromStr = toStr;
			toStr = swapStr;
			startTs = parseLocalDateStart(fromStr);
			rawEndTs = parseLocalDateEnd(toStr);
		}
		this.customFrom = fromStr;
		this.customTo = toStr;
		if (fromEl && fromEl.value !== fromStr) fromEl.value = fromStr;
		if (toEl && toEl.value !== toStr) toEl.value = toStr;

		var now = Math.floor(Date.now() / 1000);
		var endTs = (rawEndTs > now && now > startTs + MIN_ZOOM_SEC) ? now : rawEndTs;
		if (endTs - startTs < MIN_ZOOM_SEC) endTs = startTs + MIN_ZOOM_SEC;

		this.span = 'custom';
		this._customBarOpen = true;
		this.customRange = { start: startTs, end: endTs };
		this.zoomWindow = null;
		this._hoverIdx = null;
		this._seriesError = '';
		this._lastSeriesRenderSig = '';
		this._syncHeader();
		this._fetchSeries({ immediate: true, force: true });
	},

	_resetToLive: function() {
		this.span = '3m';
		this._customBarOpen = false;
		this.zoomWindow = null;
		this.paused = false;
		this._hoverIdx = null;
		this._seriesLoading = false;
		this._seriesError = '';
		this._lastSeriesRenderSig = '';
		if (this._seriesFetchTimer) {
			clearTimeout(this._seriesFetchTimer);
			this._seriesFetchTimer = null;
		}
		if (this._lastTrafficRes) this.ingestTraffic(this._lastTrafficRes);
		this._syncHeader();
		this.render(false);
	},

	_enterZoomWindow: function(winStart, winEnd, opts) {
		this._applyZoomWindow(winStart, winEnd, opts || { immediate: true });
	},

	_applyZoomWindow: function(startTs, endTs, opts) {
		var b = this._getViewBounds();
		var now = b.now;
		var minTs = b.minAllowed;
		var maxDur = Math.max(MAX_ZOOM_SEC, now - minTs);
		var s = Number(startTs) || 0;
		var e = Number(endTs) || 0;
		if (e < s) {
			var tmp = s;
			s = e;
			e = tmp;
		}
		var dur = e - s;
		if (dur < MIN_ZOOM_SEC) {
			var mid = (s + e) * 0.5;
			s = mid - MIN_ZOOM_SEC * 0.5;
			e = mid + MIN_ZOOM_SEC * 0.5;
			dur = MIN_ZOOM_SEC;
		} else if (dur > maxDur) {
			var midMax = (s + e) * 0.5;
			s = midMax - maxDur * 0.5;
			e = midMax + maxDur * 0.5;
			dur = maxDur;
		}
		if (e > now) {
			e = now;
			s = Math.max(minTs, e - dur);
		}
		if (s < minTs) {
			s = minTs;
			e = Math.min(now, s + dur);
		}
		s = Math.floor(s);
		e = Math.ceil(e);
		if (e - s < MIN_ZOOM_SEC) s = Math.max(minTs, e - MIN_ZOOM_SEC);

		this.span = 'custom';
		this._customBarOpen = false;
		this.customFrom = fmtInputDate(new Date(s * 1000));
		this.customTo = fmtInputDate(new Date(e * 1000));
		var fromEl = byId(this.ov, 'zora-lc-from');
		var toEl = byId(this.ov, 'zora-lc-to');
		if (fromEl && fromEl.value !== this.customFrom) fromEl.value = this.customFrom;
		if (toEl && toEl.value !== this.customTo) toEl.value = this.customTo;

		this.zoomWindow = { start: s, end: e };
		this._hoverIdx = null;
		this._seriesError = '';
		this._lastSeriesRenderSig = '';
		this._syncHeader();
		this._fetchSeries(opts || { immediate: true });
	},

	_zoomAround: function(anchorTs, factor, anchorRatio, opts) {
		var b = this._getViewBounds();
		var maxDur = Math.max(MAX_ZOOM_SEC, b.now - b.minAllowed);
		var curDur = Math.max(MIN_ZOOM_SEC, b.end - b.start);
		var nextDur = Math.round(curDur * factor);
		nextDur = Math.max(MIN_ZOOM_SEC, Math.min(maxDur, nextDur));
		var ratio = (typeof anchorRatio === 'number' && isFinite(anchorRatio))
			? Math.max(0, Math.min(1, anchorRatio))
			: 0.5;
		var nextStart = anchorTs - ratio * nextDur;
		var nextEnd = nextStart + nextDur;
		this._applyZoomWindow(nextStart, nextEnd, opts);
	},

	_panByFraction: function(frac) {
		var b = this._getViewBounds();
		var curDur = Math.max(MIN_ZOOM_SEC, b.end - b.start);
		var delta = Math.round(curDur * frac);
		if (!delta) return;
		var nextStart = b.start + delta;
		var nextEnd = b.end + delta;
		if (nextEnd > b.now) {
			nextEnd = b.now;
			nextStart = nextEnd - curDur;
		}
		var minTs = b.minAllowed;
		if (nextStart < minTs) {
			nextStart = minTs;
			nextEnd = Math.min(b.now, nextStart + curDur);
		}
		this._applyZoomWindow(nextStart, nextEnd, { immediate: true });
	},

	_fetchSeries: function(opts) {
		var self = this;
		opts = opts || {};
		if (this._isLiveMode()) return;

		if (this._seriesFetchTimer) {
			clearTimeout(this._seriesFetchTimer);
			this._seriesFetchTimer = null;
		}

		var debounceMs = Number(opts.debounceMs) || 0;
		var runFetch = function() {
			if (self._isLiveMode()) return;
			var zw = self.zoomWindow;
			var cr = (!zw && self.span === 'custom') ? self.customRange : null;
			var reqSpan = (zw || cr) ? 'custom' : self.span;
			var startStr = zw ? String(Math.floor(zw.start)) : (cr ? String(Math.floor(cr.start)) : '');
			var endStr = zw ? String(Math.floor(zw.end)) : (cr ? String(Math.floor(cr.end)) : '');
			var cacheKey = zw
				? ('z:' + startStr + ':' + endStr)
				: (cr ? ('c:' + startStr + ':' + endStr) : ('s:' + reqSpan));
			var ttl = (zw || cr) ? SERIES_CACHE_TTL_ZOOM : SERIES_CACHE_TTL_SPAN;
			var cached = self._seriesCache[cacheKey];
			var nowMs = Date.now();

			if (!opts.force && !opts.silent && cached && (nowMs - cached.ts) < ttl) {
				self.seriesData = cached.data;
				self._seriesLoading = false;
				self._seriesError = '';
				self._seriesLastFetchAt = nowMs;
				self._lastSeriesRenderSig = '';
				self.render(false);
				return;
			}

			var seq = ++self._seriesReqSeq;
			if (!opts.silent) {
				self._seriesLoading = true;
				self._seriesError = '';
				self._lastSeriesRenderSig = '';
				self.render(false);
			}

			var commitSeries = function(norm) {
				self._seriesLoading = false;
				self._seriesLastFetchAt = Date.now();
				self.seriesData = norm;
				self._seriesError = '';
				self._seriesCache[cacheKey] = { ts: Date.now(), data: norm };
				var keys = Object.keys(self._seriesCache);
				if (keys.length > 24) {
					keys.sort(function(a, b) { return self._seriesCache[a].ts - self._seriesCache[b].ts; });
					for (var ci = 0; ci < keys.length - 16; ci++) {
						delete self._seriesCache[keys[ci]];
					}
				}
				self._lastSeriesRenderSig = '';
				self.render(false);
			};

			zrpc.callTrafficSeries(reqSpan, startStr, endStr, '180').then(function(res) {
				if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
				if (!res || res.ok === false || res.success === false) {
					self._seriesLoading = false;
					self._seriesLastFetchAt = Date.now();
					self._seriesError = (res && res.error) || 'unavailable';
					self._lastSeriesRenderSig = '';
					self.render(false);
					return;
				}
				var norm = normalizeSeriesResponse(res, reqSpan);
				/* Fallback via custom bounds if backend trafficseries has not yet added 180d/all aliases */
				if (!zw && !cr && (reqSpan === '180d' || reqSpan === 'all') &&
					norm && norm.resolution === '1s' && (norm.endTs - norm.startTs) <= 600) {
					var fbEnd = norm.maxTs > 0 ? norm.maxTs : Math.floor(Date.now() / 1000);
					var fbStart = (reqSpan === '180d')
						? (fbEnd - 180 * 86400)
						: ((norm.minTs > 0 && (fbEnd - norm.minTs) > 600) ? norm.minTs : 0);
					if (fbStart > 0 && (fbEnd - fbStart) > 600) {
						zrpc.callTrafficSeries('custom', String(fbStart), String(fbEnd), '180').then(function(res2) {
							if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
							if (!res2 || res2.ok === false || res2.success === false) {
								commitSeries(norm);
								return;
							}
							commitSeries(normalizeSeriesResponse(res2, reqSpan));
						}).catch(function() {
							if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
							commitSeries(norm);
						});
						return;
					}
				}
				commitSeries(norm);
			}).catch(function(err) {
				if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
				self._seriesLoading = false;
				self._seriesLastFetchAt = Date.now();
				self._seriesError = (err && err.message) ? err.message : 'fetch_failed';
				self._lastSeriesRenderSig = '';
				self.render(false);
			});
		};

		if (debounceMs > 0) {
			if (!opts.silent) {
				this._seriesLoading = true;
				this._lastSeriesRenderSig = '';
				this.render(false);
			}
			this._seriesFetchTimer = setTimeout(function() {
				self._seriesFetchTimer = null;
				runFetch();
			}, debounceMs);
		} else {
			runFetch();
		}
	},

	buildShell: function(cfg, meta) {
		var self = this;
		if (cfg) this._cfg = cfg;
		meta = meta || {};
		var en = zi18n.isEn();
		this.span = normalizeSpan(this.span);
		this.mode = normalizeMode(this.mode);

		var spanSel = E('select', {
			'id': 'zora-lc-span-sel',
			'class': 'zora-select is-xs',
			'aria-label': en ? 'Time range' : '时间范围',
			'title': en ? 'Select time range' : '选择时间范围',
			'change': function(ev) {
				self._setSpan(ev.target.value, { fromDropdown: true });
			}
		}, SPAN_OPTIONS.map(function(o) {
			var opt = E('option', { 'value': o.k }, en ? o.en : o.zh);
			if (self.span === o.k) opt.selected = true;
			return opt;
		}));

		var pauseTip = self.paused
			? (en ? 'Paused · Click to resume' : '已暂停 · 点击恢复')
			: (en ? 'Live · Click to pause' : '实时刷新中 · 点击暂停');
		var pauseBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill zora-icon-pill ' + (self.paused ? 'is-paused' : 'is-live'),
			'id': 'zora-lc-pause-btn',
			'title': pauseTip,
			'aria-label': pauseTip,
			'aria-pressed': self.paused ? 'true' : 'false',
			'click': function() {
				var isEn = zi18n.isEn();
				self.paused = !self.paused;
				self._syncHeader();
				if (!self.paused && self._lastTrafficRes) {
					self.ingestTraffic(self._lastTrafficRes);
				}
				self.render(false);
				if (zrpc && typeof zrpc.toast === 'function') {
					zrpc.toast(self.paused
						? (isEn ? 'Live chart paused' : '实时波形已暂停')
						: (isEn ? 'Live chart resumed' : '实时波形已恢复'));
				}
			}
		});
		pauseBtn.innerHTML = self.paused ? SVG_PLAY_ICON : SVG_PAUSE_ICON;
		self._lastPauseBtnSig = (self.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');

		var isSplitScale = (self.scaleMode === 'split');
		var scaleTip = isSplitScale
			? (en ? 'Axis: Split independent (click for symmetric)' : '纵轴：独立刻度（点击切换对称刻度）')
			: (en ? 'Axis: Symmetric mirror (click for split)' : '纵轴：对称刻度（点击切换独立刻度）');
		var scaleBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill zora-icon-pill' + (isSplitScale ? ' is-active' : ''),
			'id': 'zora-lc-scale-btn',
			'title': scaleTip,
			'aria-label': scaleTip,
			'aria-pressed': isSplitScale ? 'true' : 'false',
			'click': function() {
				self.scaleMode = (self.scaleMode === 'sym') ? 'split' : 'sym';
				self._lastSeriesRenderSig = '';
				self._syncHeader();
				self.render(false);
			}
		});
		scaleBtn.innerHTML = isSplitScale ? SVG_SCALE_SPLIT : SVG_SCALE_SYM;
		self._lastScaleBtnSig = self.scaleMode + '|' + (en ? 'en' : 'zh');

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-lc-modes' }, [
			{ k: '4way',   l: en ? '4-Way' : '四路' },
			{ k: 'proxy',  l: en ? 'Proxy' : '代理' },
			{ k: 'direct', l: en ? 'Direct' : '直连' }
		].map(function(o) {
			return E('button', {
				'type': 'button',
				'class': 'seg-btn' + (self.mode === o.k ? ' is-active' : ''),
				'data-lc-mode': o.k,
				'click': function() {
					self.mode = normalizeMode(o.k);
					self._lastSeriesRenderSig = '';
					self._syncHeader();
					self.render(false);
				}
			}, o.l);
		}));

		var onCustomKey = function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				self._applyCustomRange();
			}
		};
		var fromInp = E('input', {
			'type': 'date',
			'id': 'zora-lc-from',
			'class': 'zora-input is-xs mono',
			'value': self.customFrom,
			'aria-label': en ? 'Start date' : '开始日期',
			'change': function(ev) { self.customFrom = ev.target.value || self.customFrom; },
			'keydown': onCustomKey
		});
		var toInp = E('input', {
			'type': 'date',
			'id': 'zora-lc-to',
			'class': 'zora-input is-xs mono',
			'value': self.customTo,
			'aria-label': en ? 'End date' : '结束日期',
			'change': function(ev) { self.customTo = ev.target.value || self.customTo; },
			'keydown': onCustomKey
		});
		var applyBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill is-xs',
			'id': 'zora-lc-custom-apply',
			'click': function() { self._applyCustomRange(); }
		}, en ? 'Apply' : '查看');
		var showCustomInit = (self.span === 'custom' && !!self._customBarOpen);
		var customBar = E('div', {
			'class': 'zora-lc-custom-bar',
			'id': 'zora-lc-custom-bar',
			'style': 'display:' + (showCustomInit ? 'flex' : 'none') + ';align-items:center;gap:6px;flex-wrap:wrap;'
		}, [
			fromInp,
			E('span', { 'class': 'zora-muted-note', 'aria-hidden': 'true' }, '–'),
			toInp,
			applyBtn
		]);
		customBar.hidden = !showCustomInit;

		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [
					E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.live_chart.title'))
				]),
				E('div', { 'class': 'card-head-right' }, [
					spanSel,
					modeSeg,
					scaleBtn,
					pauseBtn
				])
			]),
			customBar,
			E('div', { 'class': 'bento-body', 'id': 'zora-live-chart-body' })
		]);
	},

	_syncHeader: function() {
		var ov = this.ov;
		var en = zi18n.isEn();
		this.span = normalizeSpan(this.span);
		this.mode = normalizeMode(this.mode);
		var isLive = this._isLiveMode();
		var self = this;

		var spanSel = byId(ov, 'zora-lc-span-sel');
		if (spanSel) {
			var selChanged = false;
			for (var oi = 0; oi < SPAN_OPTIONS.length && oi < spanSel.options.length; oi++) {
				var o = SPAN_OPTIONS[oi];
				var lbl = en ? o.en : o.zh;
				if (spanSel.options[oi].textContent !== lbl) {
					spanSel.options[oi].textContent = lbl;
					selChanged = true;
				}
			}
			setAttrIf(spanSel, 'aria-label', en ? 'Time range' : '时间范围');
			setTitleIf(spanSel, en ? 'Select time range' : '选择时间范围');
			if (spanSel.value !== this.span) {
				spanSel.value = this.span;
				selChanged = true;
			}
			if (selChanged && spanSel._zoraCSelect && typeof spanSel._zoraCSelect.sync === 'function') {
				spanSel._zoraCSelect.sync();
			}
		}

		var customBar = byId(ov, 'zora-lc-custom-bar');
		if (customBar) {
			var showCustom = (this.span === 'custom' && !!this._customBarOpen);
			if (customBar.hidden !== !showCustom) customBar.hidden = !showCustom;
			setStyleIf(customBar, 'display', showCustom ? 'flex' : 'none');
			var applyBtn = byId(ov, 'zora-lc-custom-apply');
			if (applyBtn) setTextIf(applyBtn, en ? 'Apply' : '查看');
			var fromEl = byId(ov, 'zora-lc-from');
			if (fromEl) setAttrIf(fromEl, 'aria-label', en ? 'Start date' : '开始日期');
			var toEl = byId(ov, 'zora-lc-to');
			if (toEl) setAttrIf(toEl, 'aria-label', en ? 'End date' : '结束日期');
		}

		var scaleBtn = byId(ov, 'zora-lc-scale-btn');
		if (scaleBtn) {
			var isSplit = (this.scaleMode === 'split');
			var scaleTip = isSplit
				? (en ? 'Axis: Split independent (click for symmetric)' : '纵轴：独立刻度（点击切换对称刻度）')
				: (en ? 'Axis: Symmetric mirror (click for split)' : '纵轴：对称刻度（点击切换独立刻度）');
			scaleBtn.classList.add('zora-icon-pill');
			scaleBtn.classList.toggle('is-active', isSplit);
			setTitleIf(scaleBtn, scaleTip);
			setAttrIf(scaleBtn, 'aria-label', scaleTip);
			setAttrIf(scaleBtn, 'aria-pressed', isSplit ? 'true' : 'false');
			var scaleSig = this.scaleMode + '|' + (en ? 'en' : 'zh');
			if (this._lastScaleBtnSig !== scaleSig || !scaleBtn.childNodes.length) {
				scaleBtn.innerHTML = isSplit ? SVG_SCALE_SPLIT : SVG_SCALE_SYM;
				this._lastScaleBtnSig = scaleSig;
			}
		}

		var pauseBtn = byId(ov, 'zora-lc-pause-btn');
		if (pauseBtn) {
			if (pauseBtn.hidden !== !isLive) pauseBtn.hidden = !isLive;
			var pauseTip = this.paused
				? (en ? 'Paused · Click to resume' : '已暂停 · 点击恢复')
				: (en ? 'Live · Click to pause' : '实时刷新中 · 点击暂停');
			pauseBtn.classList.add('zora-icon-pill');
			pauseBtn.classList.toggle('is-live', !this.paused);
			pauseBtn.classList.toggle('is-paused', !!this.paused);
			pauseBtn.classList.remove('is-active');
			setTitleIf(pauseBtn, pauseTip);
			setAttrIf(pauseBtn, 'aria-label', pauseTip);
			setAttrIf(pauseBtn, 'aria-pressed', this.paused ? 'true' : 'false');
			var pauseSig = (this.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');
			if (this._lastPauseBtnSig !== pauseSig || !pauseBtn.childNodes.length) {
				pauseBtn.innerHTML = this.paused ? SVG_PLAY_ICON : SVG_PAUSE_ICON;
				this._lastPauseBtnSig = pauseSig;
			}
		}

		var modeEl = byId(ov, 'zora-lc-modes');
		if (modeEl) {
			var modeLabels = {
				'4way': en ? '4-Way' : '四路',
				'proxy': en ? 'Proxy' : '代理',
				'direct': en ? 'Direct' : '直连'
			};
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

		var byTs = {};
		var upsert = function(pt) {
			var norm = normalizeSample(pt);
			if (!norm) return;
			byTs[norm.ts] = norm;
		};

		var i;
		for (i = 0; i < this.ring.length; i++) {
			upsert(this.ring[i]);
		}

		if (Array.isArray(trafficRes.live_ring)) {
			for (i = 0; i < trafficRes.live_ring.length; i++) {
				upsert(trafficRes.live_ring[i]);
			}
		}

		var sum = trafficRes.summary;
		if (sum && typeof sum === 'object') {
			var sumTs = Math.floor(Number(trafficRes.sample_ts) || Number(trafficRes.ts) || (Date.now() / 1000));
			if (sumTs > 0) {
				upsert({
					ts: sumTs,
					dn: sum.dn_bps,
					up: sum.up_bps,
					dd: sum.direct_dn_bps,
					du: sum.direct_up_bps,
					pd: sum.proxy_dn_bps,
					pu: sum.proxy_up_bps
				});
			}
		}

		var keys = Object.keys(byTs).map(function(k) { return Number(k); });
		keys.sort(function(a, b) { return a - b; });
		if (keys.length > MAX_SAMPLES) {
			keys = keys.slice(keys.length - MAX_SAMPLES);
		}

		var merged = new Array(keys.length);
		for (i = 0; i < keys.length; i++) {
			merged[i] = byTs[keys[i]];
		}
		this.ring = merged;
	},

	_getStageHeight: function(cfg) {
		var h = (cfg && cfg.h) ? Number(cfg.h) : 2;
		if (h === 1) return 96;
		if (h === 3) return 248;
		return 156;
	},

	_getCfg: function() {
		var ov = this.ov;
		var cfg = (ov && typeof ov.getWidgetCfg === 'function' && ov.getWidgetCfg('live_chart')) || this._cfg || { w: 6, h: 2 };
		this._cfg = cfg;
		return cfg;
	},

	_buildPoints: function() {
		var mode = normalizeMode(this.mode);
		var isLive = this._isLiveMode();
		var sd = isLive ? null : this.seriesData;
		var src = isLive ? this.ring : ((sd && Array.isArray(sd.points)) ? sd.points : []);
		var resolution = isLive ? '1s' : ((sd && sd.resolution) || '1m');
		var stepSec = isLive ? 1 : ((sd && sd.stepSec) || fallbackStepForRes(resolution));
		var bounds = this._getViewBounds();
		var viewStart = bounds.start;
		var viewEnd = bounds.end;
		if (!isLive && sd && !this.zoomWindow && sd.startTs > 0 && sd.endTs > sd.startTs) {
			viewStart = sd.startTs;
			viewEnd = sd.endTs;
		} else if (isLive && src.length >= 2) {
			viewStart = src[0].ts;
			viewEnd = src[src.length - 1].ts;
		}

		var pts = new Array(src.length);
		var peakDn = 0;
		var peakUp = 0;
		var sumDirect = 0;
		var sumProxy = 0;
		var totDdB = 0;
		var totDuB = 0;
		var totPdB = 0;
		var totPuB = 0;

		for (var i = 0; i < src.length; i++) {
			var s = src[i];
			var dnOuter = s.dn;
			var dnInner = 0;
			var upOuter = s.up;
			var upInner = 0;

			if (mode === '4way') {
				dnOuter = s.dn;
				dnInner = s.dd;
				upOuter = s.up;
				upInner = s.du;
			} else if (mode === 'proxy') {
				dnOuter = s.pd;
				upOuter = s.pu;
			} else if (mode === 'direct') {
				dnOuter = s.dd;
				upOuter = s.du;
			}

			if (dnOuter > peakDn) peakDn = dnOuter;
			if (upOuter > peakUp) peakUp = upOuter;
			sumDirect += s.dd + s.du;
			sumProxy += s.pd + s.pu;
			totDdB += nonNeg(s.ddB != null ? s.ddB : s.dd * stepSec);
			totDuB += nonNeg(s.duB != null ? s.duB : s.du * stepSec);
			totPdB += nonNeg(s.pdB != null ? s.pdB : s.pd * stepSec);
			totPuB += nonNeg(s.puB != null ? s.puB : s.pu * stepSec);

			pts[i] = {
				ts: s.ts,
				dd: s.dd,
				du: s.du,
				pd: s.pd,
				pu: s.pu,
				ddB: nonNeg(s.ddB != null ? s.ddB : s.dd * stepSec),
				duB: nonNeg(s.duB != null ? s.duB : s.du * stepSec),
				pdB: nonNeg(s.pdB != null ? s.pdB : s.pd * stepSec),
				puB: nonNeg(s.puB != null ? s.puB : s.pu * stepSec),
				dnB: nonNeg(s.dnB != null ? s.dnB : (s.dd + s.pd) * stepSec),
				upB: nonNeg(s.upB != null ? s.upB : (s.du + s.pu) * stepSec),
				totDn: s.dn,
				totUp: s.up,
				dnOuter: dnOuter,
				dnInner: dnInner,
				upOuter: upOuter,
				upInner: upInner,
				x: 0,
				dnY: SVG_MID_Y,
				dnInnerY: SVG_MID_Y,
				upY: SVG_MID_Y,
				upInnerY: SVG_MID_Y
			};
		}

		var totals = (!isLive && sd && sd.totals) ? {
			dd: nonNeg(sd.totals.dd),
			du: nonNeg(sd.totals.du),
			pd: nonNeg(sd.totals.pd),
			pu: nonNeg(sd.totals.pu)
		} : {
			dd: totDdB,
			du: totDuB,
			pd: totPdB,
			pu: totPuB
		};

		var scaleDn = (this.scaleMode === 'sym')
			? niceCeilRate(Math.max(peakDn, peakUp))
			: niceCeilRate(peakDn);
		var scaleUp = (this.scaleMode === 'sym')
			? scaleDn
			: niceCeilRate(peakUp);

		var n = pts.length;
		var halfH = SVG_MID_Y - SVG_PAD_Y;
		var spanSec = Math.max(0, viewEnd - viewStart);
		var useTimeX = !isLive && n > 1 && spanSec > 0;
		for (var j = 0; j < n; j++) {
			var p = pts[j];
			if (n === 1) {
				p.x = useTimeX ? (Math.max(0, Math.min(1, (p.ts - viewStart) / spanSec)) * SVG_PLOT_W) : SVG_PLOT_W;
			} else if (useTimeX) {
				p.x = Math.max(0, Math.min(1, (p.ts - viewStart) / spanSec)) * SVG_PLOT_W;
			} else {
				p.x = (j / (n - 1)) * SVG_PLOT_W;
			}
			p.dnY = clampY(SVG_MID_Y - Math.min(1, p.dnOuter / scaleDn) * halfH, SVG_MIN_Y, SVG_MID_Y);
			p.dnInnerY = clampY(SVG_MID_Y - Math.min(1, p.dnInner / scaleDn) * halfH, SVG_MIN_Y, SVG_MID_Y);
			p.upY = clampY(SVG_MID_Y + Math.min(1, p.upOuter / scaleUp) * halfH, SVG_MID_Y, SVG_MAX_Y);
			p.upInnerY = clampY(SVG_MID_Y + Math.min(1, p.upInner / scaleUp) * halfH, SVG_MID_Y, SVG_MAX_Y);
		}

		return {
			pts: pts,
			mode: mode,
			isLive: isLive,
			resolution: resolution,
			stepSec: stepSec,
			viewStart: viewStart,
			viewEnd: viewEnd,
			windowSec: Math.max(1, viewEnd - viewStart),
			totals: totals,
			peakBps: (!isLive && sd && sd.peakBps > 0) ? sd.peakBps : Math.max(peakDn, peakUp),
			scaleDn: scaleDn,
			scaleUp: scaleUp,
			peakDn: peakDn,
			peakUp: peakUp,
			sumDirect: isLive ? sumDirect : (totals.dd + totals.du),
			sumProxy: isLive ? sumProxy : (totals.pd + totals.pu)
		};
	},

	_ensureSkeleton: function(box, cfg) {
		var stageH = this._getStageHeight(cfg);
		var w = Number(cfg && cfg.w) || 6;
		var h = Number(cfg && cfg.h) || 2;
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		var existingStage = byId(this.ov, 'zora-lc-stage');
		if (existingStage && box.contains(existingStage) && this._renderedH === h && this._renderedW === w && this._renderedLang === lang) {
			return;
		}

		if (this._brushCleanup) {
			this._brushCleanup();
			this._brushCleanup = null;
		}
		if (this._scrubCleanup) {
			this._scrubCleanup();
			this._scrubCleanup = null;
		}

		this._renderedH = h;
		this._renderedW = w;
		this._renderedLang = lang;
		this._lastHoverDetailSig = '';
		this._scrubSparkSig = '';
		this._scrubSelSig = '';
		cancelAllTweens(this._tweens);

		var wrapCls = 'zora-lc-wrap is-h' + h + (w <= 4 ? ' is-w4' : (w >= 12 ? ' is-w12' : ''));
		var yaxisMidTop = h >= 2 ? '<span id="zora-lc-y-dn-mid" style="white-space:nowrap;">0</span>' : '';
		var yaxisMidBot = h >= 2 ? '<span id="zora-lc-y-up-mid" style="white-space:nowrap;">0</span>' : '';
		var zbBtnStyle = 'display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;min-width:24px;padding:0;line-height:0;';
		var panLeftLbl = en ? 'Pan earlier (50%)' : '向前平移 50%';
		var panRightLbl = en ? 'Pan later (50%)' : '向后平移 50%';
		var zoomOutLbl = en ? 'Zoom out 2×' : '缩小 2×';
		var zoomInLbl = en ? 'Zoom in 2×' : '放大 2×';
		var scrubAria = en
			? 'Historical timeline scrubber — click to jump or drag to brush a range'
			: '历史时间轴标尺 — 点击跳转或拖拽框选任意时间段';

		box.innerHTML =
			'<div class="' + wrapCls + '" id="zora-lc-wrap" data-h="' + h + '" data-w="' + w + '">' +
				'<div class="zora-lc-kpis tabular" id="zora-lc-kpis">' +
					'<div class="zora-lc-kpi is-dn">' +
						'<span class="zora-kpi-lbl" id="zora-lc-kpi-dn-lbl">↓ ' + (en ? 'Download' : '下行') + '</span>' +
						'<strong class="zora-kpi-val is-dn tabular" id="zora-lc-kpi-dn">0 B/s</strong>' +
						'<span class="zora-lc-kpi-sub tabular" id="zora-lc-kpi-dn-sub">-</span>' +
					'</div>' +
					'<div class="zora-lc-kpi is-up">' +
						'<span class="zora-kpi-lbl" id="zora-lc-kpi-up-lbl">↑ ' + (en ? 'Upload' : '上行') + '</span>' +
						'<strong class="zora-kpi-val is-up tabular" id="zora-lc-kpi-up">0 B/s</strong>' +
						'<span class="zora-lc-kpi-sub tabular" id="zora-lc-kpi-up-sub">-</span>' +
					'</div>' +
					'<div class="zora-lc-kpi">' +
						'<span class="zora-kpi-lbl">' + (en ? 'Peak' : '峰值') + ' ↓ / ↑</span>' +
						'<strong class="zora-kpi-val tabular" id="zora-lc-kpi-peak">-</strong>' +
						'<span class="zora-lc-kpi-sub tabular" id="zora-lc-kpi-peak-sub">' + (en ? 'Window peak' : '窗口峰值') + '</span>' +
					'</div>' +
					'<div class="zora-lc-kpi">' +
						'<span class="zora-kpi-lbl">' + (en ? 'Split' : '分流') + '</span>' +
						'<strong class="zora-kpi-val tabular" id="zora-lc-kpi-split">-</strong>' +
						'<span class="zora-lc-kpi-sub tabular" id="zora-lc-kpi-split-sub">-</span>' +
					'</div>' +
				'</div>' +
				'<div class="zora-lc-detail tabular" id="zora-lc-detail"></div>' +
				'<div class="zora-lc-zoombar" id="zora-lc-zoombar" hidden style="display:none;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;padding:2px 2px 5px;border-bottom:1px solid var(--hairline);font-size:var(--fs-xs);color:var(--ink-secondary);flex-shrink:0;">' +
					'<div style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;">' +
						'<span class="zlc-d-badge is-scrub mono tabular" id="zora-lc-zb-info">-</span>' +
						'<span class="zlc-d-span" id="zora-lc-zb-hint" style="overflow:hidden;text-overflow:ellipsis;"></span>' +
					'</div>' +
					'<div style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="pan-left" title="' + esc(panLeftLbl) + '" aria-label="' + esc(panLeftLbl) + '" style="' + zbBtnStyle + '">' + SVG_CHEVRON_LEFT + '</button>' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="pan-right" title="' + esc(panRightLbl) + '" aria-label="' + esc(panRightLbl) + '" style="' + zbBtnStyle + '">' + SVG_CHEVRON_RIGHT + '</button>' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="zoom-out" title="' + esc(zoomOutLbl) + '" aria-label="' + esc(zoomOutLbl) + '" style="' + zbBtnStyle + '">' + SVG_MINUS + '</button>' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="zoom-in" title="' + esc(zoomInLbl) + '" aria-label="' + esc(zoomInLbl) + '" style="' + zbBtnStyle + '">' + SVG_PLUS + '</button>' +
						'<button type="button" class="micro-pill is-xs is-live" data-lc-zb="live" title="' + (en ? 'Back to live 3m stream' : '一键返回 3 分钟实时波形') + '">' + (en ? 'Live' : '返回实时') + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-lc-plot">' +
					'<div class="zora-lc-yaxis mono tabular" id="zora-lc-yaxis">' +
						'<span id="zora-lc-y-dn-max" style="white-space:nowrap;">1.0K</span>' +
						yaxisMidTop +
						'<span class="is-zero" style="white-space:nowrap;">0</span>' +
						yaxisMidBot +
						'<span id="zora-lc-y-up-max" style="white-space:nowrap;">1.0K</span>' +
					'</div>' +
					'<div class="zora-lc-stage-col">' +
						'<div class="zora-lc-stage" id="zora-lc-stage" style="height:' + stageH + 'px;">' +
							'<svg class="zora-lc-svg" id="zora-lc-svg" viewBox="0 0 ' + SVG_W + ' ' + SVG_H + '" preserveAspectRatio="none" aria-hidden="true">' +
								'<defs>' +
									'<linearGradient id="zora-lc-grad-dn-outer" gradientUnits="userSpaceOnUse" x1="0" y1="' + SVG_PAD_Y + '" x2="0" y2="' + SVG_MID_Y + '">' +
										'<stop offset="0%" stop-color="var(--proxy-down)" stop-opacity="0.22"/>' +
										'<stop offset="100%" stop-color="var(--proxy-down)" stop-opacity="0.02"/>' +
									'</linearGradient>' +
									'<linearGradient id="zora-lc-grad-dn-direct" gradientUnits="userSpaceOnUse" x1="0" y1="' + SVG_PAD_Y + '" x2="0" y2="' + SVG_MID_Y + '">' +
										'<stop offset="0%" stop-color="var(--direct-down)" stop-opacity="0.22"/>' +
										'<stop offset="100%" stop-color="var(--direct-down)" stop-opacity="0.02"/>' +
									'</linearGradient>' +
									'<linearGradient id="zora-lc-grad-up-outer" gradientUnits="userSpaceOnUse" x1="0" y1="' + SVG_MID_Y + '" x2="0" y2="' + (SVG_H - SVG_PAD_Y) + '">' +
										'<stop offset="0%" stop-color="var(--proxy-up)" stop-opacity="0.02"/>' +
										'<stop offset="100%" stop-color="var(--proxy-up)" stop-opacity="0.22"/>' +
									'</linearGradient>' +
									'<linearGradient id="zora-lc-grad-up-direct" gradientUnits="userSpaceOnUse" x1="0" y1="' + SVG_MID_Y + '" x2="0" y2="' + (SVG_H - SVG_PAD_Y) + '">' +
										'<stop offset="0%" stop-color="var(--direct-up)" stop-opacity="0.02"/>' +
										'<stop offset="100%" stop-color="var(--direct-up)" stop-opacity="0.22"/>' +
									'</linearGradient>' +
								'</defs>' +
								'<line class="zora-lc-grid" x1="0" y1="45" x2="' + SVG_W + '" y2="45" stroke="var(--hairline)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' +
								'<line class="zora-lc-grid" x1="0" y1="135" x2="' + SVG_W + '" y2="135" stroke="var(--hairline)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>' +
								'<line class="zora-lc-vgrid" x1="135" y1="0" x2="135" y2="' + SVG_H + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0.6"/>' +
								'<line class="zora-lc-vgrid" x1="270" y1="0" x2="270" y2="' + SVG_H + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0.6"/>' +
								'<line class="zora-lc-vgrid" x1="405" y1="0" x2="405" y2="' + SVG_H + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0.6"/>' +
								'<path id="zora-lc-dn-outer-area" d="" fill="url(#zora-lc-grad-dn-outer)"/>' +
								'<path id="zora-lc-dn-inner-area" d="" fill="url(#zora-lc-grad-dn-direct)"/>' +
								'<path id="zora-lc-up-outer-area" d="" fill="url(#zora-lc-grad-up-outer)"/>' +
								'<path id="zora-lc-up-inner-area" d="" fill="url(#zora-lc-grad-up-direct)"/>' +
								'<path id="zora-lc-dn-outer-line" d="" fill="none" stroke="var(--proxy-down)" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>' +
								'<path id="zora-lc-dn-inner-line" d="" fill="none" stroke="var(--direct-down)" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>' +
								'<path id="zora-lc-up-outer-line" d="" fill="none" stroke="var(--proxy-up)" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>' +
								'<path id="zora-lc-up-inner-line" d="" fill="none" stroke="var(--direct-up)" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>' +
								'<line class="zora-lc-zero-axis" x1="0" y1="' + SVG_MID_Y + '" x2="' + SVG_W + '" y2="' + SVG_MID_Y + '" stroke="var(--hairline-strong)" stroke-width="1.2" vector-effect="non-scaling-stroke"/>' +
								'<line class="zora-lc-hover-line" id="zora-lc-hover-line" x1="0" y1="0" x2="0" y2="' + SVG_H + '" stroke="var(--ink-secondary)" stroke-width="1.2" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>' +
							'</svg>' +
							'<div class="zora-lc-brush" id="zora-lc-brush" hidden style="display:none;position:absolute;top:0;bottom:0;pointer-events:none;background:rgba(14,165,233,0.14);border-left:1.5px solid var(--accent,#0ea5e9);border-right:1.5px solid var(--accent,#0ea5e9);border-radius:3px;z-index:4;"></div>' +
							'<div class="zora-lc-empty-msg" id="zora-lc-empty-msg" hidden style="display:none;position:absolute;inset:0;align-items:center;justify-content:center;pointer-events:none;font-size:var(--fs-xs);color:var(--ink-muted);z-index:3;"></div>' +
							'<span class="zora-lc-wm is-dn" aria-hidden="true">' + (en ? '↓ DOWNLOAD' : '↓ 下行') + '</span>' +
							'<span class="zora-lc-wm is-up" aria-hidden="true">' + (en ? '↑ UPLOAD' : '↑ 上行') + '</span>' +
							'<span class="zora-lc-edge-dot is-dn" id="zora-lc-edge-dn" style="left:0;top:0;" aria-hidden="true"></span>' +
							'<span class="zora-lc-edge-dot is-up" id="zora-lc-edge-up" style="left:0;top:0;" aria-hidden="true"></span>' +
							'<span class="zora-lc-hover-dot is-dn" id="zora-lc-hover-dot-dn" style="left:0;top:0;" aria-hidden="true"></span>' +
							'<span class="zora-lc-hover-dot is-up" id="zora-lc-hover-dot-up" style="left:0;top:0;" aria-hidden="true"></span>' +
						'</div>' +
						'<div class="zora-lc-xaxis mono tabular" id="zora-lc-xaxis"></div>' +
					'</div>' +
				'</div>' +
				'<div class="zora-lc-scrubber" id="zora-lc-scrubber" role="region" aria-label="' + esc(scrubAria) + '">' +
					'<svg class="zora-lc-scrub-svg" id="zora-lc-scrub-svg" viewBox="0 0 ' + SCRUB_SVG_W + ' ' + SCRUB_SVG_H + '" preserveAspectRatio="none" aria-hidden="true">' +
						'<path class="zora-lc-scrub-area" id="zora-lc-scrub-area" d="" fill="var(--accent)" fill-opacity="0.13"/>' +
						'<path class="zora-lc-scrub-line" id="zora-lc-scrub-line" d="" fill="none" stroke="var(--accent)" stroke-width="1.2" stroke-opacity="0.46" vector-effect="non-scaling-stroke"/>' +
					'</svg>' +
					'<div class="zora-lc-scrub-sel" id="zora-lc-scrub-sel" hidden style="display:none;"></div>' +
					'<div class="zora-lc-scrub-hover" id="zora-lc-scrub-hover" hidden style="display:none;"></div>' +
					'<div class="zora-lc-scrub-ticks mono tabular" id="zora-lc-scrub-ticks"></div>' +
					'<div class="zora-lc-scrub-tip mono tabular" id="zora-lc-scrub-tip" hidden style="display:none;"></div>' +
				'</div>' +
			'</div>';

		this._bindStageEvents();
		this._bindScrubberEvents();
	},

	_bindStageEvents: function() {
		var self = this;
		var stage = byId(this.ov, 'zora-lc-stage');
		if (!stage) return;

		var isBrushing = false;

		var pickIndexFromEvent = function(e) {
			if (isBrushing) return;
			var ps = self._plotState;
			if (!ps || !ps.pts || !ps.pts.length) return;
			var rect = stage.getBoundingClientRect();
			if (!rect || rect.width <= 0) return;
			var plotPx = rect.width * (SVG_PLOT_W / SVG_W);
			var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, plotPx)));
			var targetX = ratio * SVG_PLOT_W;
			var pts = ps.pts;
			var n = pts.length;
			var idx = 0;
			if (n > 1) {
				var bestDist = Infinity;
				for (var i = 0; i < n; i++) {
					var dist = Math.abs(pts[i].x - targetX);
					if (dist < bestDist) {
						bestDist = dist;
						idx = i;
					}
				}
			}
			if (idx !== self._hoverIdx) {
				self._hoverIdx = idx;
				self._applyHover(idx);
			}
		};

		stage.addEventListener('pointermove', pickIndexFromEvent);
		stage.addEventListener('pointerleave', function() {
			if (isBrushing) return;
			if (self._hoverIdx !== null) {
				self._hoverIdx = null;
				self._applyHover(null);
			}
		});
		stage.addEventListener('pointercancel', function() {
			if (self._hoverIdx !== null) {
				self._hoverIdx = null;
				self._applyHover(null);
			}
		});

		stage.addEventListener('pointerdown', function(e) {
			if (e.pointerType === 'mouse' && e.button !== 0) return;
			var rect = stage.getBoundingClientRect();
			if (!rect || rect.width <= 0) return;
			var plotPx = Math.max(1, rect.width * (SVG_PLOT_W / SVG_W));
			var startX = Math.max(0, Math.min(plotPx, e.clientX - rect.left));
			var curX = startX;
			var brushEl = byId(self.ov, 'zora-lc-brush');
			var bounds = self._getViewBounds();
			var winSec = Math.max(1, bounds.end - bounds.start);

			if (self._brushCleanup) {
				self._brushCleanup();
				self._brushCleanup = null;
			}

			var cleanup = function() {
				isBrushing = false;
				if (brushEl) {
					brushEl.hidden = true;
					brushEl.style.display = 'none';
				}
				window.removeEventListener('pointermove', onMove);
				window.removeEventListener('pointerup', onUp);
				window.removeEventListener('pointercancel', onCancel);
				window.removeEventListener('keydown', onKey);
				self._brushCleanup = null;
			};

			var onMove = function(ev) {
				curX = Math.max(0, Math.min(plotPx, ev.clientX - rect.left));
				var dx = Math.abs(curX - startX);
				if (dx >= 6) {
					if (!isBrushing) {
						isBrushing = true;
						if (self._hoverIdx !== null) {
							self._hoverIdx = null;
							self._applyHover(null);
						}
					}
					var x0 = Math.min(startX, curX);
					var x1 = Math.max(startX, curX);
					if (brushEl) {
						brushEl.hidden = false;
						brushEl.style.display = 'block';
						brushEl.style.left = x0.toFixed(1) + 'px';
						brushEl.style.width = Math.max(1, x1 - x0).toFixed(1) + 'px';
					}
					var infoEl = byId(self.ov, 'zora-lc-zb-info');
					if (infoEl && !self._isLiveMode()) {
						var pt0 = Math.floor(bounds.start + (x0 / plotPx) * winSec);
						var pt1 = Math.ceil(bounds.start + (x1 / plotPx) * winSec);
						setTextIf(infoEl, fmtWindowRange(pt0, pt1, (self._plotState && self._plotState.resolution) || '1m'));
					}
				}
			};

			var onUp = function(ev) {
				curX = Math.max(0, Math.min(plotPx, ev.clientX - rect.left));
				var dx = Math.abs(curX - startX);
				var wasBrushing = isBrushing;
				cleanup();
				if (wasBrushing && dx >= 12) {
					var r0 = Math.min(startX, curX) / plotPx;
					var r1 = Math.max(startX, curX) / plotPx;
					var t0 = bounds.start + r0 * winSec;
					var t1 = bounds.start + r1 * winSec;
					self._applyZoomWindow(t0, t1, { immediate: true });
				} else {
					pickIndexFromEvent(ev);
					if (self._plotState) self._updateZoombar(self._plotState);
				}
			};

			var onCancel = function() {
				cleanup();
				if (self._plotState) self._updateZoombar(self._plotState);
			};

			var onKey = function(ev) {
				if (ev.key === 'Escape') {
					cleanup();
					if (self._plotState) self._updateZoombar(self._plotState);
				}
			};

			self._brushCleanup = cleanup;
			window.addEventListener('pointermove', onMove);
			window.addEventListener('pointerup', onUp);
			window.addEventListener('pointercancel', onCancel);
			window.addEventListener('keydown', onKey);
		});

		/* Ctrl/Meta + Wheel zooms 2x around pointer timestamp; never hijack plain vertical scroll. */
		stage.addEventListener('wheel', function(e) {
			if (!e.ctrlKey && !e.metaKey) return;
			e.preventDefault();
			var rect = stage.getBoundingClientRect();
			if (!rect || rect.width <= 0) return;
			var plotPx = Math.max(1, rect.width * (SVG_PLOT_W / SVG_W));
			var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / plotPx));
			var bounds = self._getViewBounds();
			var anchorTs = bounds.start + ratio * Math.max(1, bounds.end - bounds.start);
			var factor = e.deltaY < 0 ? 0.5 : 2.0;
			self._zoomAround(anchorTs, factor, ratio, { debounceMs: 140 });
		}, { passive: false });

		stage.addEventListener('dblclick', function() {
			if (self.zoomWindow) {
				if (self.span === 'custom' && !self._customBarOpen) {
					self._resetToLive();
				} else {
					self._setSpan(self.span);
				}
			} else if (self.span !== '3m') {
				self._resetToLive();
			}
		});

		var zoombar = byId(this.ov, 'zora-lc-zoombar');
		if (zoombar) {
			zoombar.addEventListener('click', function(e) {
				var btn = e.target && e.target.closest ? e.target.closest('[data-lc-zb]') : null;
				if (!btn || btn.disabled) return;
				var act = btn.getAttribute('data-lc-zb');
				if (act === 'pan-left') {
					self._panByFraction(-0.5);
				} else if (act === 'pan-right') {
					self._panByFraction(0.5);
				} else if (act === 'zoom-out') {
					var bo = self._getViewBounds();
					self._zoomAround((bo.start + bo.end) * 0.5, 2.0, 0.5, { immediate: true });
				} else if (act === 'zoom-in') {
					var bi = self._getViewBounds();
					self._zoomAround((bi.start + bi.end) * 0.5, 0.5, 0.5, { immediate: true });
				} else if (act === 'live') {
					self._resetToLive();
				}
			});
		}
	},

	_ensureScrubData: function() {
		var self = this;
		var nowMs = Date.now();
		if (this._scrubLoading) return;
		if (this._scrubData && (nowMs - this._scrubData.fetchedAt) < SCRUB_CACHE_TTL_MS) return;
		if (this._scrubLastAttemptAt && (nowMs - this._scrubLastAttemptAt) < SCRUB_FAIL_BACKOFF_MS) return;
		if (!zrpc || typeof zrpc.callTrafficSeries !== 'function') return;

		this._scrubLoading = true;
		this._scrubLastAttemptAt = nowMs;

		var commitScrub = function(norm) {
			self._scrubLoading = false;
			if (!norm) return;
			norm.fetchedAt = Date.now();
			self._scrubData = norm;
			self._scrubSparkSig = '';
			self._scrubSelSig = '';
			if (byId(self.ov, 'zora-lc-scrubber')) {
				self._updateScrubber(self._plotState);
			}
		};

		zrpc.callTrafficSeries('all', '', '', '180').then(function(res) {
			if (!res || res.ok === false || res.success === false) {
				self._scrubLoading = false;
				return;
			}
			var norm = normalizeSeriesResponse(res, 'all');
			/* Fallback via custom bounds if backend trafficseries has not yet enabled the 'all' span alias */
			if (norm && norm.resolution === '1s' && (norm.endTs - norm.startTs) <= 600) {
				var fbEnd = norm.maxTs > 0 ? norm.maxTs : Math.floor(Date.now() / 1000);
				var fbStart = (norm.minTs > 0 && (fbEnd - norm.minTs) > 600)
					? Math.max(norm.minTs, fbEnd - SCRUB_MAX_SPAN_SEC)
					: 0;
				if (fbStart > 0 && (fbEnd - fbStart) > 600) {
					zrpc.callTrafficSeries('custom', String(fbStart), String(fbEnd), '180').then(function(res2) {
						if (!res2 || res2.ok === false || res2.success === false) {
							commitScrub(norm);
							return;
						}
						commitScrub(normalizeSeriesResponse(res2, 'all'));
					}).catch(function() {
						commitScrub(norm);
					});
					return;
				}
			}
			commitScrub(norm);
		}).catch(function() {
			self._scrubLoading = false;
		});
	},

	_getScrubModel: function() {
		var now = Math.floor(Date.now() / 1000);
		var src = this._scrubData;
		var pts = (src && Array.isArray(src.points)) ? src.points : [];
		var resolution = (src && src.resolution) || '1d';
		var stepSec = (src && src.stepSec) || fallbackStepForRes(resolution);
		var rawMin = (src && src.minTs > 0) ? src.minTs : ((src && src.startTs > 0) ? src.startTs : 0);
		var rawMax = (src && src.maxTs > 0) ? src.maxTs : ((src && src.endTs > 0) ? src.endTs : 0);

		/* Gracefully degrade to current seriesData or live ring if full history overview is unavailable or sparse */
		if (pts.length < 2) {
			var sd = this.seriesData;
			if (sd && Array.isArray(sd.points) && sd.points.length >= 2) {
				pts = sd.points;
				resolution = sd.resolution || '1m';
				stepSec = sd.stepSec || fallbackStepForRes(resolution);
				rawMin = sd.minTs || sd.startTs || pts[0].ts;
				rawMax = Math.max(now, sd.maxTs || sd.endTs || pts[pts.length - 1].ts);
			} else if (this.ring && this.ring.length >= 1) {
				pts = this.ring;
				resolution = '1s';
				stepSec = 1;
				rawMin = pts[0].ts;
				rawMax = Math.max(now, pts[pts.length - 1].ts);
			}
		}

		var hasScrubOverview = !!(src && Array.isArray(src.points) && src.points.length >= 2);
		var nowAnchor = hasScrubOverview ? (Math.floor(now / 60) * 60) : now;
		var maxTs = Math.max(nowAnchor, rawMax || nowAnchor);
		var minTs = rawMin || (pts.length ? pts[0].ts : (maxTs - MIN_ZOOM_SEC));
		if (maxTs - minTs > SCRUB_MAX_SPAN_SEC) {
			minTs = maxTs - SCRUB_MAX_SPAN_SEC;
		}
		if (this.zoomWindow && this.zoomWindow.start > 0 && this.zoomWindow.start < minTs) {
			minTs = Math.floor(this.zoomWindow.start);
		}
		if (this.customRange && this.customRange.start > 0 && this.customRange.start < minTs) {
			minTs = Math.floor(this.customRange.start);
		}
		if (maxTs - minTs < MIN_ZOOM_SEC) {
			minTs = maxTs - MIN_ZOOM_SEC;
		}

		var filtered = [];
		var maxRate = 0;
		for (var i = 0; i < pts.length; i++) {
			var p = pts[i];
			if (!p || p.ts < minTs - stepSec || p.ts > maxTs + stepSec) continue;
			var rate = nonNeg(p.dn) + nonNeg(p.up);
			var bytes = nonNeg(p.dnB != null ? p.dnB : (p.dn * stepSec)) + nonNeg(p.upB != null ? p.upB : (p.up * stepSec));
			if (rate > maxRate) maxRate = rate;
			filtered.push({ ts: p.ts, rate: rate, bytes: bytes });
		}

		return {
			minTs: minTs,
			maxTs: maxTs,
			domainSec: Math.max(MIN_ZOOM_SEC, maxTs - minTs),
			resolution: resolution,
			stepSec: Math.max(1, stepSec),
			points: filtered,
			maxRate: maxRate
		};
	},

	_sumScrubBytes: function(model, winStart, winEnd) {
		if (!model || !model.points || !model.points.length) return 0;
		var pts = model.points;
		var step = Math.max(1, model.stepSec || 1);
		var total = 0;
		for (var i = 0; i < pts.length; i++) {
			var p = pts[i];
			var bStart = p.ts;
			var bEnd = p.ts + step;
			if (bEnd <= winStart || bStart >= winEnd) continue;
			var ovStart = Math.max(winStart, bStart);
			var ovEnd = Math.min(winEnd, bEnd);
			var frac = Math.max(0, Math.min(1, (ovEnd - ovStart) / step));
			total += p.bytes * frac;
		}
		return Math.round(total);
	},

	_updateScrubber: function(ps) {
		var ov = this.ov;
		var scrubEl = byId(ov, 'zora-lc-scrubber');
		if (!scrubEl) return;

		var model = this._getScrubModel();
		var en = zi18n.isEn();
		var pts = model.points;
		var n = pts.length;
		var domainSec = model.domainSec;
		var sparkSig = [
			en ? 'en' : 'zh',
			model.minTs, model.maxTs, n,
			Math.round(model.maxRate),
			n ? (pts[0].ts + ':' + pts[n - 1].ts) : '0'
		].join('|');

		if (this._scrubSparkSig !== sparkSig) {
			this._scrubSparkSig = sparkSig;
			var areaEl = byId(ov, 'zora-lc-scrub-area');
			var lineEl = byId(ov, 'zora-lc-scrub-line');
			var lineD = '';
			var areaD = '';
			var baseY = SCRUB_SVG_H - 2;
			var topPad = 4;
			var plotH = Math.max(4, baseY - topPad);
			var peak = model.maxRate > 0 ? model.maxRate : 1;

			if (n >= 2) {
				var segs = new Array(n);
				var firstX = 0;
				var lastX = SCRUB_SVG_W;
				for (var i = 0; i < n; i++) {
					var rx = Math.max(0, Math.min(1, (pts[i].ts - model.minTs) / domainSec));
					var x = rx * SCRUB_SVG_W;
					var ry = Math.max(0, Math.min(1, pts[i].rate / peak));
					var y = baseY - ry * plotH;
					if (i === 0) firstX = x;
					if (i === n - 1) lastX = x;
					segs[i] = (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1);
				}
				lineD = segs.join(' ');
				areaD = 'M' + firstX.toFixed(1) + ',' + baseY + ' L' + segs[0].slice(1) + ' ' + segs.slice(1).join(' ') + ' L' + lastX.toFixed(1) + ',' + baseY + ' Z';
			} else if (n === 1) {
				var y1 = baseY - (pts[0].rate > 0 ? plotH * 0.45 : 0);
				lineD = 'M0,' + y1.toFixed(1) + ' L' + SCRUB_SVG_W + ',' + y1.toFixed(1);
				areaD = 'M0,' + baseY + ' L0,' + y1.toFixed(1) + ' L' + SCRUB_SVG_W + ',' + y1.toFixed(1) + ' L' + SCRUB_SVG_W + ',' + baseY + ' Z';
			}
			setAttrIf(areaEl, 'd', areaD);
			setAttrIf(lineEl, 'd', lineD);

			var ticksEl = byId(ov, 'zora-lc-scrub-ticks');
			if (ticksEl) {
				var midTs = Math.round((model.minTs + model.maxTs) * 0.5);
				var tickLabels = [
					fmtScrubTick(model.minTs, domainSec),
					fmtScrubTick(midTs, domainSec),
					en ? 'Now' : '现在'
				];
				while (ticksEl.children.length > tickLabels.length) {
					ticksEl.removeChild(ticksEl.lastElementChild);
				}
				while (ticksEl.children.length < tickLabels.length) {
					ticksEl.appendChild(document.createElement('span'));
				}
				for (var ti = 0; ti < tickLabels.length; ti++) {
					setTextIf(ticksEl.children[ti], tickLabels[ti]);
				}
			}
		}

		var selEl = byId(ov, 'zora-lc-scrub-sel');
		if (selEl) {
			var bounds = this._getViewBounds();
			var actStart = (ps && ps.viewStart > 0) ? ps.viewStart : bounds.start;
			var actEnd = (ps && ps.viewEnd > actStart) ? ps.viewEnd : bounds.end;
			var cStart = Math.max(model.minTs, Math.min(model.maxTs, actStart));
			var cEnd = Math.max(cStart, Math.min(model.maxTs, actEnd));
			var rawLPct = ((cStart - model.minTs) / domainSec) * 100;
			var rawWPct = ((cEnd - cStart) / domainSec) * 100;
			var visWPct = Math.max(1.8, Math.min(100, rawWPct));
			var visLPct = Math.max(0, Math.min(100 - visWPct, rawLPct));
			var isLive = this._isLiveMode();
			var selSig = visLPct.toFixed(2) + '|' + visWPct.toFixed(2) + '|' + (isLive ? '1' : '0');
			if (this._scrubSelSig !== selSig) {
				this._scrubSelSig = selSig;
				selEl.hidden = false;
				setStyleIf(selEl, 'display', '');
				setStyleIf(selEl, 'left', visLPct.toFixed(2) + '%');
				setStyleIf(selEl, 'width', visWPct.toFixed(2) + '%');
				selEl.classList.toggle('is-live', isLive);
			}
		}
	},

	_bindScrubberEvents: function() {
		var self = this;
		var scrubEl = byId(this.ov, 'zora-lc-scrubber');
		if (!scrubEl) return;

		var hoverEl = byId(this.ov, 'zora-lc-scrub-hover');
		var tipEl = byId(this.ov, 'zora-lc-scrub-tip');
		var isDragging = false;

		var computeSliceForRatio = function(model, ratio) {
			var bounds = self._getViewBounds();
			var sliceDur;
			if (!self._isLiveMode()) {
				var curDur = Math.max(MIN_ZOOM_SEC, bounds.end - bounds.start);
				sliceDur = (curDur >= model.domainSec * 0.92)
					? Math.min(86400, Math.max(MIN_ZOOM_SEC, Math.round(model.domainSec * 0.2)))
					: curDur;
			} else {
				sliceDur = (model.domainSec <= 86400)
					? Math.max(MIN_ZOOM_SEC, Math.round(model.domainSec * 0.25))
					: 86400;
			}
			sliceDur = Math.max(MIN_ZOOM_SEC, Math.min(model.domainSec, sliceDur));
			var centerTs = model.minTs + ratio * model.domainSec;
			var winStart = Math.round(centerTs - sliceDur * 0.5);
			var winEnd = winStart + sliceDur;
			if (winStart < model.minTs) {
				winStart = model.minTs;
				winEnd = Math.min(model.maxTs, winStart + sliceDur);
			}
			if (winEnd > model.maxTs) {
				winEnd = model.maxTs;
				winStart = Math.max(model.minTs, winEnd - sliceDur);
			}
			return { start: winStart, end: winEnd };
		};

		var showPreview = function(model, winStart, winEnd, brushing) {
			var rawLPct = ((winStart - model.minTs) / model.domainSec) * 100;
			var rawWPct = ((winEnd - winStart) / model.domainSec) * 100;
			var visWPct = Math.max(1.8, Math.min(100, rawWPct));
			var visLPct = Math.max(0, Math.min(100 - visWPct, rawLPct));

			if (hoverEl) {
				hoverEl.hidden = false;
				setStyleIf(hoverEl, 'display', '');
				setStyleIf(hoverEl, 'left', visLPct.toFixed(2) + '%');
				setStyleIf(hoverEl, 'width', visWPct.toFixed(2) + '%');
				hoverEl.classList.toggle('is-brushing', !!brushing);
			}
			if (tipEl) {
				var sliceBytes = self._sumScrubBytes(model, winStart, winEnd);
				var rangeTxt = fmtWindowRange(winStart, winEnd, model.resolution);
				setTextIf(tipEl, rangeTxt + ' · ' + fmtBytes(sliceBytes));
				var midPct = Math.max(12, Math.min(88, visLPct + visWPct * 0.5));
				tipEl.hidden = false;
				setStyleIf(tipEl, 'display', '');
				setStyleIf(tipEl, 'left', midPct.toFixed(1) + '%');
			}
		};

		var hidePreview = function() {
			if (hoverEl) {
				hoverEl.hidden = true;
				setStyleIf(hoverEl, 'display', 'none');
				hoverEl.classList.remove('is-brushing');
			}
			if (tipEl) {
				tipEl.hidden = true;
				setStyleIf(tipEl, 'display', 'none');
			}
		};

		scrubEl.addEventListener('pointermove', function(e) {
			if (isDragging) return;
			var rect = scrubEl.getBoundingClientRect();
			if (!rect || rect.width <= 0) return;
			var model = self._getScrubModel();
			var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
			var slice = computeSliceForRatio(model, ratio);
			showPreview(model, slice.start, slice.end, false);
		});

		scrubEl.addEventListener('pointerleave', function() {
			if (!isDragging) hidePreview();
		});

		scrubEl.addEventListener('pointercancel', function() {
			if (!isDragging) hidePreview();
		});

		scrubEl.addEventListener('pointerdown', function(e) {
			if (e.pointerType === 'mouse' && e.button !== 0) return;
			var rect = scrubEl.getBoundingClientRect();
			if (!rect || rect.width <= 0) return;
			e.preventDefault();

			var model = self._getScrubModel();
			var startX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
			var curX = startX;

			if (self._scrubCleanup) {
				self._scrubCleanup();
				self._scrubCleanup = null;
			}

			var cleanup = function() {
				isDragging = false;
				window.removeEventListener('pointermove', onMove);
				window.removeEventListener('pointerup', onUp);
				window.removeEventListener('pointercancel', onCancel);
				window.removeEventListener('keydown', onKey);
				self._scrubCleanup = null;
			};

			var calcBrushBounds = function(ax, bx) {
				var r0 = Math.min(ax, bx) / rect.width;
				var r1 = Math.max(ax, bx) / rect.width;
				var t0 = Math.floor(model.minTs + r0 * model.domainSec);
				var t1 = Math.ceil(model.minTs + r1 * model.domainSec);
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
				if (Math.abs(curX - startX) >= 6) {
					isDragging = true;
					var br = calcBrushBounds(startX, curX);
					showPreview(model, br.start, br.end, true);
				}
			};

			var onUp = function(ev) {
				curX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
				var wasDrag = isDragging || (Math.abs(curX - startX) >= 6);
				cleanup();
				hidePreview();
				if (wasDrag) {
					var br = calcBrushBounds(startX, curX);
					self._enterZoomWindow(br.start, br.end);
				} else {
					var ratio = Math.max(0, Math.min(1, curX / rect.width));
					var slice = computeSliceForRatio(model, ratio);
					self._enterZoomWindow(slice.start, slice.end);
				}
			};

			var onCancel = function() {
				cleanup();
				hidePreview();
			};

			var onKey = function(ev) {
				if (ev.key === 'Escape') {
					cleanup();
					hidePreview();
				}
			};

			self._scrubCleanup = cleanup;
			window.addEventListener('pointermove', onMove);
			window.addEventListener('pointerup', onUp);
			window.addEventListener('pointercancel', onCancel);
			window.addEventListener('keydown', onKey);
		});
	},

	_updateZoombar: function(ps) {
		var ov = this.ov;
		var zoombar = byId(ov, 'zora-lc-zoombar');
		if (!zoombar) return;
		var isLive = this._isLiveMode();
		zoombar.hidden = isLive;
		setStyleIf(zoombar, 'display', isLive ? 'none' : 'flex');
		if (isLive) return;

		var en = zi18n.isEn();
		var infoEl = byId(ov, 'zora-lc-zb-info');
		var hintEl = byId(ov, 'zora-lc-zb-hint');
		var res = (ps && ps.resolution) || '1m';
		var bounds = this._getViewBounds();
		var winStart = (ps && ps.viewStart) || bounds.start;
		var winEnd = (ps && ps.viewEnd) || bounds.end;
		var winSec = Math.max(1, winEnd - winStart);

		if (infoEl) {
			var infoTxt = this.zoomWindow
				? (fmtWindowRange(winStart, winEnd, res) + ' · ' + res)
				: (spanDisplayLabel(this.span, en) + ' · ' + res + ' (' + fmtWindowRange(winStart, winEnd, res) + ')');
			setTextIf(infoEl, infoTxt);
		}
		if (hintEl) {
			var hintTxt = '';
			if (this._seriesLoading) {
				hintTxt = en ? 'Loading…' : '加载中…';
			} else if (this._seriesError) {
				hintTxt = en ? 'Unavailable' : '暂无历史接口';
			} else {
				hintTxt = en ? 'Drag to zoom · Double-click reset' : '拖拽框选缩放 · 双击重置';
			}
			setTextIf(hintEl, hintTxt);
		}

		var panLeftBtn = zoombar.querySelector('[data-lc-zb="pan-left"]');
		var panRightBtn = zoombar.querySelector('[data-lc-zb="pan-right"]');
		var zoomOutBtn = zoombar.querySelector('[data-lc-zb="zoom-out"]');
		var zoomInBtn = zoombar.querySelector('[data-lc-zb="zoom-in"]');
		var liveBtn = zoombar.querySelector('[data-lc-zb="live"]');

		var now = bounds.now;
		var maxDur = Math.max(MAX_ZOOM_SEC, now - bounds.minAllowed);
		if (panLeftBtn) panLeftBtn.disabled = (winStart <= bounds.minAllowed + 10);
		if (panRightBtn) panRightBtn.disabled = (winEnd >= now - 10);
		if (zoomOutBtn) zoomOutBtn.disabled = (winSec >= maxDur - 10);
		if (zoomInBtn) zoomInBtn.disabled = (winSec <= MIN_ZOOM_SEC + 5);
		if (liveBtn) setTextIf(liveBtn, en ? 'Live' : '返回实时');
	},

	_renderDetailHtml: function(hoverIdx) {
		var ps = this._plotState;
		if (!ps) return '';
		var pts = ps.pts || [];
		var en = zi18n.isEn();
		var directLbl = en ? 'Direct' : '直连';
		var proxyLbl = en ? 'Proxy' : '代理';
		var res = ps.resolution || '1s';

		if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < pts.length) {
			var p = pts[hoverIdx];
			var tsLabel = fmtHoverTime(p.ts, res, ps.isLive);
			return '<span class="zlc-d-badge is-scrub">' + esc(tsLabel + ' · ' + res) + '</span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-down)"></span>↓ <strong>' + fmtRate(p.totDn) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtRate(p.dd) + ' / ' + proxyLbl + ' ' + fmtRate(p.pd) + ' · ' + fmtBytes(p.dnB) + ')</span></span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-up)"></span>↑ <strong>' + fmtRate(p.totUp) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtRate(p.du) + ' / ' + proxyLbl + ' ' + fmtRate(p.pu) + ' · ' + fmtBytes(p.upB) + ')</span></span>';
		}

		if (!ps.isLive) {
			var tot = ps.totals || { dd: 0, du: 0, pd: 0, pu: 0 };
			var totDnB = tot.dd + tot.pd;
			var totUpB = tot.du + tot.pu;
			var badgeTxt = this.zoomWindow
				? ((en ? 'Zoom' : '缩放') + ' · ' + res)
				: (spanDisplayLabel(this.span, en) + ' · ' + res);
			var ptsTxt = en ? (pts.length + ' pts') : (pts.length + ' 桶');
			return '<span class="zlc-d-badge is-scrub">' + esc(badgeTxt) + '</span>' +
				'<span class="zlc-d-span">' + ptsTxt + '</span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-down)"></span>↓ <strong>' + fmtBytes(totDnB) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtBytes(tot.dd) + ' / ' + proxyLbl + ' ' + fmtBytes(tot.pd) + ')</span></span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-up)"></span>↑ <strong>' + fmtBytes(totUpB) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtBytes(tot.du) + ' / ' + proxyLbl + ' ' + fmtBytes(tot.pu) + ')</span></span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item">' + (en ? 'Peak ' : '峰值 ') + '<strong>' + fmtRate(ps.peakBps) + '</strong></span>';
		}

		if (!pts.length) return '';
		var last = pts[pts.length - 1];
		var spanSec = pts.length > 1 ? Math.max(0, last.ts - pts[0].ts) : 0;
		var spanMins = spanSec >= 240 ? Math.round(spanSec / 60) : 3;
		var spanTxt = en
			? ('Last ' + spanMins + 'm (' + pts.length + ' pts)')
			: ('最近 ' + spanMins + ' 分钟 (' + pts.length + ' 采样)');
		var stateLbl = this.paused ? (en ? 'Paused' : '暂停') : (en ? 'Live' : '实时');
		var badgeCls = this.paused ? 'zlc-d-badge is-paused' : 'zlc-d-badge is-live';

		return '<span class="' + badgeCls + '">' + stateLbl + '</span>' +
			'<span class="zlc-d-span">' + spanTxt + '</span>' +
			'<span class="ztd-sep">·</span>' +
			'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-down)"></span>' + directLbl + ' ↓ ' + fmtRate(last.dd) + '</span>' +
			'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-down)"></span>' + proxyLbl + ' ↓ ' + fmtRate(last.pd) + '</span>' +
			'<span class="ztd-sep">·</span>' +
			'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-up)"></span>' + directLbl + ' ↑ ' + fmtRate(last.du) + '</span>' +
			'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-up)"></span>' + proxyLbl + ' ↑ ' + fmtRate(last.pu) + '</span>';
	},

	_positionDot: function(dot, xSvg, ySvg, stageW, stageH) {
		if (!dot || stageW <= 0 || stageH <= 0) return;
		var xPx = (xSvg / SVG_W) * stageW;
		var yPx = (ySvg / SVG_H) * stageH;
		setStyleIf(dot, 'transform', 'translate3d(' + xPx.toFixed(1) + 'px,' + yPx.toFixed(1) + 'px,0) translate(-50%,-50%)');
	},

	_patchLiveDetail: function(detailEl) {
		var ps = this._plotState;
		if (!ps) {
			setTextIf(detailEl, '');
			if (detailEl.hasAttribute('data-detail-mode')) detailEl.removeAttribute('data-detail-mode');
			return;
		}
		if (!ps.isLive) {
			cancelTween(this._tweens, 'dt-dd');
			cancelTween(this._tweens, 'dt-pd');
			cancelTween(this._tweens, 'dt-du');
			cancelTween(this._tweens, 'dt-pu');
			var tot = ps.totals || { dd: 0, du: 0, pd: 0, pu: 0 };
			var seriesSig = 'series:' + this.span + ':' + (this.zoomWindow ? (this.zoomWindow.start + '-' + this.zoomWindow.end) : '') + ':' + ps.resolution + ':' + ps.pts.length + ':' + tot.dd + ':' + tot.pd + ':' + tot.du + ':' + tot.pu + ':' + Math.round(ps.peakBps) + ':' + zi18n.getLang();
			if (detailEl.getAttribute('data-detail-mode') !== seriesSig) {
				detailEl.innerHTML = this._renderDetailHtml(null);
				detailEl.setAttribute('data-detail-mode', seriesSig);
			}
			return;
		}
		if (!ps.pts || !ps.pts.length) {
			setTextIf(detailEl, '');
			if (detailEl.hasAttribute('data-detail-mode')) detailEl.removeAttribute('data-detail-mode');
			return;
		}
		var pts = ps.pts;
		var last = pts[pts.length - 1];
		var en = zi18n.isEn();
		var modeSig = 'live:' + (this.paused ? '1' : '0') + ':' + (en ? 'en' : 'zh');
		if (detailEl.getAttribute('data-detail-mode') !== modeSig) {
			var directLbl = en ? 'Direct' : '直连';
			var proxyLbl = en ? 'Proxy' : '代理';
			var stateLbl = this.paused ? (en ? 'Paused' : '暂停') : (en ? 'Live' : '实时');
			var badgeCls = this.paused ? 'zlc-d-badge is-paused' : 'zlc-d-badge is-live';
			detailEl.innerHTML =
				'<span class="' + badgeCls + '">' + stateLbl + '</span>' +
				'<span class="zlc-d-span" data-dt="span"></span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-down)"></span>' + directLbl + ' ↓ <span class="tabular" data-dt="dd"></span></span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-down)"></span>' + proxyLbl + ' ↓ <span class="tabular" data-dt="pd"></span></span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-up)"></span>' + directLbl + ' ↑ <span class="tabular" data-dt="du"></span></span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-up)"></span>' + proxyLbl + ' ↑ <span class="tabular" data-dt="pu"></span></span>';
			detailEl.setAttribute('data-detail-mode', modeSig);
		}
		var spanSec = pts.length > 1 ? Math.max(0, last.ts - pts[0].ts) : 0;
		var spanMins = spanSec >= 240 ? Math.round(spanSec / 60) : 3;
		var spanTxt = en
			? ('Last ' + spanMins + 'm (' + pts.length + ' pts)')
			: ('最近 ' + spanMins + ' 分钟 (' + pts.length + ' 采样)');
		setTextIf(detailEl.querySelector('[data-dt="span"]'), spanTxt);
		tweenNum(this._tweens, 'dt-dd', detailEl.querySelector('[data-dt="dd"]'), last.dd, fmtRate, 240);
		tweenNum(this._tweens, 'dt-pd', detailEl.querySelector('[data-dt="pd"]'), last.pd, fmtRate, 240);
		tweenNum(this._tweens, 'dt-du', detailEl.querySelector('[data-dt="du"]'), last.du, fmtRate, 240);
		tweenNum(this._tweens, 'dt-pu', detailEl.querySelector('[data-dt="pu"]'), last.pu, fmtRate, 240);
	},

	_applyHover: function(hoverIdx) {
		var ov = this.ov;
		var ps = this._plotState;
		var stageEl = byId(ov, 'zora-lc-stage');
		var hoverLine = byId(ov, 'zora-lc-hover-line');
		var dotDn = byId(ov, 'zora-lc-hover-dot-dn');
		var dotUp = byId(ov, 'zora-lc-hover-dot-up');
		var detailEl = byId(ov, 'zora-lc-detail');

		if (detailEl) {
			if (hoverIdx != null && ps && ps.pts && ps.pts[hoverIdx]) {
				var hPt = ps.pts[hoverIdx];
				var detailSig = hoverIdx + '|' + hPt.ts + '|' + ps.mode + '|' + ps.resolution + '|' + (ps.isLive ? '1' : '0') + '|' + zi18n.getLang();
				if (this._lastHoverDetailSig !== detailSig) {
					cancelTween(this._tweens, 'dt-dd');
					cancelTween(this._tweens, 'dt-pd');
					cancelTween(this._tweens, 'dt-du');
					cancelTween(this._tweens, 'dt-pu');
					detailEl.removeAttribute('data-detail-mode');
					detailEl.innerHTML = this._renderDetailHtml(hoverIdx);
					this._lastHoverDetailSig = detailSig;
				}
			} else {
				this._lastHoverDetailSig = '';
				this._patchLiveDetail(detailEl);
			}
		}

		if (hoverIdx == null || !ps || !ps.pts || !ps.pts[hoverIdx]) {
			if (hoverLine) hoverLine.classList.remove('is-visible');
			if (dotDn) dotDn.classList.remove('is-visible');
			if (dotUp) dotUp.classList.remove('is-visible');
			return;
		}

		var pt = ps.pts[hoverIdx];
		var stageW = stageEl ? stageEl.clientWidth : 0;
		var stageH = stageEl ? stageEl.clientHeight : 0;
		var canPos = stageW > 0 && stageH > 0;

		if (hoverLine) {
			var xStr = pt.x.toFixed(2);
			setAttrIf(hoverLine, 'x1', xStr);
			setAttrIf(hoverLine, 'x2', xStr);
			hoverLine.classList.add('is-visible');
		}
		if (dotDn) {
			if (canPos) {
				this._positionDot(dotDn, pt.x, pt.dnY, stageW, stageH);
				dotDn.classList.add('is-visible');
			} else {
				dotDn.classList.remove('is-visible');
			}
		}
		if (dotUp) {
			if (canPos) {
				this._positionDot(dotUp, pt.x, pt.upY, stageW, stageH);
				dotUp.classList.add('is-visible');
			} else {
				dotUp.classList.remove('is-visible');
			}
		}
	},

	_updateKpisAndAxes: function(ps, cfg) {
		var ov = this.ov;
		var en = zi18n.isEn();
		var pts = ps.pts || [];
		var last = pts.length ? pts[pts.length - 1] : null;
		var mode = ps.mode;
		var isLive = ps.isLive;

		var dnLblEl = byId(ov, 'zora-lc-kpi-dn-lbl');
		var upLblEl = byId(ov, 'zora-lc-kpi-up-lbl');
		var dnEl = byId(ov, 'zora-lc-kpi-dn');
		var dnSubEl = byId(ov, 'zora-lc-kpi-dn-sub');
		var upEl = byId(ov, 'zora-lc-kpi-up');
		var upSubEl = byId(ov, 'zora-lc-kpi-up-sub');
		var peakEl = byId(ov, 'zora-lc-kpi-peak');
		var peakSubEl = byId(ov, 'zora-lc-kpi-peak-sub');
		var splitEl = byId(ov, 'zora-lc-kpi-split');
		var splitSubEl = byId(ov, 'zora-lc-kpi-split-sub');

		if (dnLblEl) setTextIf(dnLblEl, isLive ? ('↓ ' + (en ? 'Download' : '下行')) : ('↓ ' + (en ? 'Total Down' : '下行总量')));
		if (upLblEl) setTextIf(upLblEl, isLive ? ('↑ ' + (en ? 'Upload' : '上行')) : ('↑ ' + (en ? 'Total Up' : '上行总量')));

		if (isLive && last) {
			var curDn = last.dnOuter;
			var curUp = last.upOuter;

			if (dnEl) tweenNum(this._tweens, 'kpi-dn', dnEl, curDn, fmtRate, 240);
			if (dnSubEl) {
				var dnSubSig = 'live:' + (mode === '4way' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
				if (mode === '4way') {
					if (dnSubEl.getAttribute('data-sub-sig') !== dnSubSig) {
						dnSubEl.innerHTML = (en ? 'Dir ' : '直连 ') + '<span class="tabular" data-k="dd"></span> · ' + (en ? 'Prx ' : '代理 ') + '<span class="tabular" data-k="pd"></span>';
						dnSubEl.setAttribute('data-sub-sig', dnSubSig);
					}
					tweenNum(this._tweens, 'kpi-dn-dd', dnSubEl.querySelector('[data-k="dd"]'), last.dd, fmtRateCompact, 240);
					tweenNum(this._tweens, 'kpi-dn-pd', dnSubEl.querySelector('[data-k="pd"]'), last.pd, fmtRateCompact, 240);
					setTitleIf(dnSubEl, en
						? ('Direct ' + fmtRate(last.dd) + ' · Proxy ' + fmtRate(last.pd))
						: ('直连 ' + fmtRate(last.dd) + ' · 代理 ' + fmtRate(last.pd)));
				} else {
					var dnShare = last.totDn > 0 ? Math.round(((mode === 'proxy' ? last.pd : last.dd) / last.totDn) * 100) : 0;
					if (dnSubEl.getAttribute('data-sub-sig') !== dnSubSig) {
						dnSubEl.innerHTML = (en ? '' : '占 ') + '<span class="tabular" data-k="sh"></span>% · ' + (en ? 'Peak ' : '峰 ') + '<span class="tabular" data-k="pk"></span>';
						dnSubEl.setAttribute('data-sub-sig', dnSubSig);
					}
					tweenNum(this._tweens, 'kpi-dn-sh', dnSubEl.querySelector('[data-k="sh"]'), dnShare, Math.round, 240);
					tweenNum(this._tweens, 'kpi-dn-pk', dnSubEl.querySelector('[data-k="pk"]'), ps.peakDn, fmtRateCompact, 240);
				}
			}

			if (upEl) tweenNum(this._tweens, 'kpi-up', upEl, curUp, fmtRate, 240);
			if (upSubEl) {
				var upSubSig = 'live:' + (mode === '4way' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
				if (mode === '4way') {
					if (upSubEl.getAttribute('data-sub-sig') !== upSubSig) {
						upSubEl.innerHTML = (en ? 'Dir ' : '直连 ') + '<span class="tabular" data-k="du"></span> · ' + (en ? 'Prx ' : '代理 ') + '<span class="tabular" data-k="pu"></span>';
						upSubEl.setAttribute('data-sub-sig', upSubSig);
					}
					tweenNum(this._tweens, 'kpi-up-du', upSubEl.querySelector('[data-k="du"]'), last.du, fmtRateCompact, 240);
					tweenNum(this._tweens, 'kpi-up-pu', upSubEl.querySelector('[data-k="pu"]'), last.pu, fmtRateCompact, 240);
					setTitleIf(upSubEl, en
						? ('Direct ' + fmtRate(last.du) + ' · Proxy ' + fmtRate(last.pu))
						: ('直连 ' + fmtRate(last.du) + ' · 代理 ' + fmtRate(last.pu)));
				} else {
					var upShare = last.totUp > 0 ? Math.round(((mode === 'proxy' ? last.pu : last.du) / last.totUp) * 100) : 0;
					if (upSubEl.getAttribute('data-sub-sig') !== upSubSig) {
						upSubEl.innerHTML = (en ? '' : '占 ') + '<span class="tabular" data-k="sh"></span>% · ' + (en ? 'Peak ' : '峰 ') + '<span class="tabular" data-k="pk"></span>';
						upSubEl.setAttribute('data-sub-sig', upSubSig);
					}
					tweenNum(this._tweens, 'kpi-up-sh', upSubEl.querySelector('[data-k="sh"]'), upShare, Math.round, 240);
					tweenNum(this._tweens, 'kpi-up-pk', upSubEl.querySelector('[data-k="pk"]'), ps.peakUp, fmtRateCompact, 240);
				}
			}
		} else {
			cancelTween(this._tweens, 'kpi-dn');
			cancelTween(this._tweens, 'kpi-dn-dd');
			cancelTween(this._tweens, 'kpi-dn-pd');
			cancelTween(this._tweens, 'kpi-dn-sh');
			cancelTween(this._tweens, 'kpi-dn-pk');
			cancelTween(this._tweens, 'kpi-up');
			cancelTween(this._tweens, 'kpi-up-du');
			cancelTween(this._tweens, 'kpi-up-pu');
			cancelTween(this._tweens, 'kpi-up-sh');
			cancelTween(this._tweens, 'kpi-up-pk');

			var tot = ps.totals || { dd: 0, du: 0, pd: 0, pu: 0 };
			var totDnAll = tot.dd + tot.pd;
			var totUpAll = tot.du + tot.pu;
			var shownDnB = (mode === 'proxy') ? tot.pd : (mode === 'direct' ? tot.dd : totDnAll);
			var shownUpB = (mode === 'proxy') ? tot.pu : (mode === 'direct' ? tot.du : totUpAll);

			if (dnEl) setTextIf(dnEl, fmtBytes(shownDnB));
			if (dnSubEl) {
				dnSubEl.removeAttribute('data-sub-sig');
				var dnHistSub = (mode === '4way')
					? ((en ? 'Dir ' : '直连 ') + fmtBytes(tot.dd) + ' · ' + (en ? 'Prx ' : '代理 ') + fmtBytes(tot.pd))
					: ((totDnAll > 0 ? Math.round((shownDnB / totDnAll) * 100) : 0) + '% · ' + (en ? 'Avg ' : '均 ') + fmtRateCompact(shownDnB / Math.max(1, ps.windowSec)));
				setTextIf(dnSubEl, dnHistSub);
				setTitleIf(dnSubEl, dnHistSub);
			}

			if (upEl) setTextIf(upEl, fmtBytes(shownUpB));
			if (upSubEl) {
				upSubEl.removeAttribute('data-sub-sig');
				var upHistSub = (mode === '4way')
					? ((en ? 'Dir ' : '直连 ') + fmtBytes(tot.du) + ' · ' + (en ? 'Prx ' : '代理 ') + fmtBytes(tot.pu))
					: ((totUpAll > 0 ? Math.round((shownUpB / totUpAll) * 100) : 0) + '% · ' + (en ? 'Avg ' : '均 ') + fmtRateCompact(shownUpB / Math.max(1, ps.windowSec)));
				setTextIf(upSubEl, upHistSub);
				setTitleIf(upSubEl, upHistSub);
			}
		}

		if (peakEl) {
			if (peakEl.getAttribute('data-pk-init') !== '1') {
				peakEl.innerHTML = '↓<span class="tabular" data-k="pk-dn"></span> ↑<span class="tabular" data-k="pk-up"></span>';
				peakEl.setAttribute('data-pk-init', '1');
			}
			tweenNum(this._tweens, 'kpi-pk-dn', peakEl.querySelector('[data-k="pk-dn"]'), ps.peakDn, fmtRateCompact, 240);
			tweenNum(this._tweens, 'kpi-pk-up', peakEl.querySelector('[data-k="pk-up"]'), ps.peakUp, fmtRateCompact, 240);
			setTitleIf(peakEl, '↓ ' + fmtRate(ps.peakDn) + ' / ↑ ' + fmtRate(ps.peakUp));
		}
		if (peakSubEl) {
			var peakSubTxt = en
				? ((this.scaleMode === 'sym' ? 'Sym ' : 'Split ') + fmtAxisRate(ps.scaleDn))
				: ((this.scaleMode === 'sym' ? '对称 ' : '独立 ') + fmtAxisRate(ps.scaleDn));
			setTextIf(peakSubEl, peakSubTxt);
		}

		var totSplit = ps.sumProxy + ps.sumDirect;
		var proxyPct = 0;
		var directPct = 0;
		if (totSplit > 0) {
			proxyPct = Math.round((ps.sumProxy / totSplit) * 100);
			directPct = 100 - proxyPct;
		} else if (last) {
			var curTot = (last.pd + last.pu) + (last.dd + last.du);
			if (curTot > 0) {
				proxyPct = Math.round(((last.pd + last.pu) / curTot) * 100);
				directPct = 100 - proxyPct;
			}
		}
		var hasSplitTraffic = (totSplit > 0 || (last && (last.totDn + last.totUp) > 0));
		if (splitEl) {
			if (hasSplitTraffic) {
				tweenNum(this._tweens, 'kpi-split', splitEl, proxyPct, function(v) {
					var p = Math.max(0, Math.min(100, Math.round(v)));
					return p + '% / ' + (100 - p) + '%';
				}, 240);
			} else {
				cancelTween(this._tweens, 'kpi-split');
				setTextIf(splitEl, en ? 'Idle' : '暂无流量');
			}
			setTitleIf(splitEl, hasSplitTraffic
				? (en ? (proxyPct + '% Proxy · ' + directPct + '% Direct') : (proxyPct + '% 代理 · ' + directPct + '% 直连'))
				: '');
		}
		if (splitSubEl) {
			var splitSubTxt = hasSplitTraffic
				? (isLive
					? (en ? (proxyPct + '% Proxy · ' + directPct + '% Direct') : (proxyPct + '% 代理 · ' + directPct + '% 直连'))
					: ((en ? 'Total ' : '总计 ') + fmtBytes(totSplit)))
				: (en ? (pts.length + ' pts') : (pts.length + ' 采样'));
			setTextIf(splitSubEl, splitSubTxt);
		}

		var yDnMax = byId(ov, 'zora-lc-y-dn-max');
		var yDnMid = byId(ov, 'zora-lc-y-dn-mid');
		var yUpMid = byId(ov, 'zora-lc-y-up-mid');
		var yUpMax = byId(ov, 'zora-lc-y-up-max');
		setTextIf(yDnMax, fmtAxisRate(ps.scaleDn));
		setTextIf(yDnMid, fmtAxisRate(ps.scaleDn / 2));
		setTextIf(yUpMid, fmtAxisRate(ps.scaleUp / 2));
		setTextIf(yUpMax, fmtAxisRate(ps.scaleUp));

		var xaxisEl = byId(ov, 'zora-lc-xaxis');
		if (xaxisEl) {
			var n = pts.length;
			var isNarrow = (Number(cfg && cfg.w) <= 4) || (window.innerWidth <= 680);
			var firstTs = isLive ? (n ? pts[0].ts : ps.viewStart) : ps.viewStart;
			var endTs = isLive ? (n ? pts[n - 1].ts : ps.viewEnd) : ps.viewEnd;
			var winSec = Math.max(1, endTs - firstTs);
			var res = ps.resolution || '1s';
			var lastLabel;
			var nearNow = false;
			if (isLive) {
				lastLabel = this.paused ? fmtClockFull(endTs) : (en ? 'Now' : '现在');
			} else {
				nearNow = !this.zoomWindow && this.span !== 'custom' && Math.abs(Math.floor(Date.now() / 1000) - endTs) <= Math.max(120, ps.stepSec * 2);
				lastLabel = nearNow ? (en ? 'Now' : '现在') : fmtAxisTime(endTs, winSec, res);
			}
			var xLabels;
			if (isNarrow || (isLive && n < 5)) {
				var midT = isLive && n ? pts[Math.floor((n - 1) / 2)].ts : Math.round((firstTs + endTs) * 0.5);
				xLabels = [fmtAxisTime(firstTs, winSec, res), fmtAxisTime(midT, winSec, res), lastLabel];
			} else if (isLive && n >= 5) {
				var q1T = pts[Math.floor((n - 1) * 0.25)].ts;
				var mT = pts[Math.floor((n - 1) * 0.5)].ts;
				var q3T = pts[Math.floor((n - 1) * 0.75)].ts;
				xLabels = [
					fmtAxisTime(firstTs, winSec, res),
					fmtAxisTime(q1T, winSec, res),
					fmtAxisTime(mT, winSec, res),
					fmtAxisTime(q3T, winSec, res),
					lastLabel
				];
			} else {
				xLabels = [
					fmtAxisTime(firstTs, winSec, res),
					fmtAxisTime(Math.round(firstTs + winSec * 0.25), winSec, res),
					fmtAxisTime(Math.round(firstTs + winSec * 0.5), winSec, res),
					fmtAxisTime(Math.round(firstTs + winSec * 0.75), winSec, res),
					lastLabel
				];
			}

			while (xaxisEl.children.length > xLabels.length) {
				xaxisEl.removeChild(xaxisEl.lastElementChild);
			}
			while (xaxisEl.children.length < xLabels.length) {
				xaxisEl.appendChild(document.createElement('span'));
			}
			for (var xi = 0; xi < xLabels.length; xi++) {
				var sp = xaxisEl.children[xi];
				setClassIf(sp, (xi === xLabels.length - 1 && (isLive || nearNow)) ? 'is-now' : '');
				setTextIf(sp, xLabels[xi]);
			}
		}
	},

	_updateSvgPaths: function(ps) {
		var ov = this.ov;
		var pts = ps.pts || [];
		var n = pts.length;
		var xs = new Array(n);
		var dnOuterYs = new Array(n);
		var dnInnerYs = new Array(n);
		var upOuterYs = new Array(n);
		var upInnerYs = new Array(n);

		for (var i = 0; i < n; i++) {
			xs[i] = pts[i].x;
			dnOuterYs[i] = pts[i].dnY;
			dnInnerYs[i] = pts[i].dnInnerY;
			upOuterYs[i] = pts[i].upY;
			upInnerYs[i] = pts[i].upInnerY;
		}

		var dnOuterPath = buildMonotonePaths(xs, dnOuterYs, SVG_MID_Y, SVG_MIN_Y, SVG_MID_Y);
		var upOuterPath = buildMonotonePaths(xs, upOuterYs, SVG_MID_Y, SVG_MID_Y, SVG_MAX_Y);
		var is4Way = ps.mode === '4way';
		var dnInnerPath = is4Way ? buildMonotonePaths(xs, dnInnerYs, SVG_MID_Y, SVG_MIN_Y, SVG_MID_Y) : { stroke: '', area: '' };
		var upInnerPath = is4Way ? buildMonotonePaths(xs, upInnerYs, SVG_MID_Y, SVG_MID_Y, SVG_MAX_Y) : { stroke: '', area: '' };

		var dnOuterStroke = 'var(--proxy-down)';
		var dnOuterFill = 'url(#zora-lc-grad-dn-outer)';
		var upOuterStroke = 'var(--proxy-up)';
		var upOuterFill = 'url(#zora-lc-grad-up-outer)';

		if (ps.mode === 'direct') {
			dnOuterStroke = 'var(--direct-down)';
			dnOuterFill = 'url(#zora-lc-grad-dn-direct)';
			upOuterStroke = 'var(--direct-up)';
			upOuterFill = 'url(#zora-lc-grad-up-direct)';
		}

		var elDnOuterArea = byId(ov, 'zora-lc-dn-outer-area');
		var elDnOuterLine = byId(ov, 'zora-lc-dn-outer-line');
		var elDnInnerArea = byId(ov, 'zora-lc-dn-inner-area');
		var elDnInnerLine = byId(ov, 'zora-lc-dn-inner-line');
		var elUpOuterArea = byId(ov, 'zora-lc-up-outer-area');
		var elUpOuterLine = byId(ov, 'zora-lc-up-outer-line');
		var elUpInnerArea = byId(ov, 'zora-lc-up-inner-area');
		var elUpInnerLine = byId(ov, 'zora-lc-up-inner-line');

		setAttrIf(elDnOuterArea, 'd', dnOuterPath.area);
		setAttrIf(elDnOuterArea, 'fill', dnOuterFill);
		setAttrIf(elDnOuterLine, 'd', dnOuterPath.stroke);
		setAttrIf(elDnOuterLine, 'stroke', dnOuterStroke);
		setAttrIf(elDnInnerArea, 'd', dnInnerPath.area);
		setAttrIf(elDnInnerLine, 'd', dnInnerPath.stroke);

		setAttrIf(elUpOuterArea, 'd', upOuterPath.area);
		setAttrIf(elUpOuterArea, 'fill', upOuterFill);
		setAttrIf(elUpOuterLine, 'd', upOuterPath.stroke);
		setAttrIf(elUpOuterLine, 'stroke', upOuterStroke);
		setAttrIf(elUpInnerArea, 'd', upInnerPath.area);
		setAttrIf(elUpInnerLine, 'd', upInnerPath.stroke);

		var emptyMsgEl = byId(ov, 'zora-lc-empty-msg');
		if (emptyMsgEl) {
			var en = zi18n.isEn();
			var showEmpty = !ps.isLive && n === 0;
			emptyMsgEl.hidden = !showEmpty;
			setStyleIf(emptyMsgEl, 'display', showEmpty ? 'flex' : 'none');
			if (showEmpty) {
				var msg = this._seriesLoading
					? zi18n.t('common.loading')
					: (this._seriesError
						? (en ? 'Historical series unavailable' : '历史序列数据暂不可用')
						: (en ? 'No recorded traffic in this window' : '该时间窗口暂无流量记录'));
				setTextIf(emptyMsgEl, msg);
			}
		}

		var last = n > 0 ? pts[n - 1] : null;
		var stageEl = byId(ov, 'zora-lc-stage');
		var stageW = stageEl ? stageEl.clientWidth : 0;
		var stageH = stageEl ? stageEl.clientHeight : 0;
		var showLiveDots = ps.isLive && !this.paused && n > 0 && stageW > 0 && stageH > 0;

		if (stageEl) {
			setStyleIf(stageEl, 'opacity', (!ps.isLive && this._seriesLoading && n > 0) ? '0.68' : '');
		}

		var edgeDn = byId(ov, 'zora-lc-edge-dn');
		var edgeUp = byId(ov, 'zora-lc-edge-up');
		if (edgeDn) {
			edgeDn.classList.toggle('is-visible', showLiveDots);
			if (showLiveDots && last) {
				this._positionDot(edgeDn, last.x, last.dnY, stageW, stageH);
				setStyleIf(edgeDn, 'background', dnOuterStroke);
			}
		}
		if (edgeUp) {
			edgeUp.classList.toggle('is-visible', showLiveDots);
			if (showLiveDots && last) {
				this._positionDot(edgeUp, last.x, last.upY, stageW, stageH);
				setStyleIf(edgeUp, 'background', upOuterStroke);
			}
		}
	},

	render: function(isFastTick) {
		var ov = this.ov;
		var box = byId(ov, 'zora-live-chart-body');
		if (!box) return;

		this._bindViewportListener(box);

		if (document.hidden || !isElInView(box)) {
			this._dirtyRender = true;
			cancelAllTweens(this._tweens);
			return;
		}
		this._dirtyRender = false;

		this._syncHeader();

		var isLive = this._isLiveMode();
		if (isLive && !this.ring.length) {
			cancelAllTweens(this._tweens);
			this._plotState = null;
			this._hoverIdx = null;
			this._renderedH = null;
			this._renderedW = null;
			this._renderedLang = null;
			var emptySig = zi18n.getLang();
			if (this._emptyLoadingSig !== emptySig || !box.firstElementChild) {
				this._emptyLoadingSig = emptySig;
				box.innerHTML = '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			}
			return;
		}
		this._emptyLoadingSig = '';

		var cfg = this._getCfg();
		this._ensureScrubData();

		if (!isLive) {
			/* In historical/zoomed mode, refresh gently on slow intervals if not custom-zoomed or fixed custom range. */
			if (!this.zoomWindow && this.span !== 'custom' && !this._seriesLoading && (Date.now() - this._seriesLastFetchAt) >= SERIES_REFRESH_MS) {
				this._fetchSeries({ silent: !!this.seriesData });
			}
			var sd = this.seriesData;
			var seriesSig = [
				zi18n.getLang(), cfg.w, cfg.h, this.span,
				this.customRange ? (this.customRange.start + ':' + this.customRange.end) : '',
				this.zoomWindow ? (this.zoomWindow.start + ':' + this.zoomWindow.end) : '',
				this.mode, this.scaleMode,
				this._seriesLoading ? 1 : 0, this._seriesError || '',
				sd ? (sd.resolution + ':' + sd.startTs + ':' + sd.endTs + ':' + sd.points.length + ':' + sd.peakBps) : 'none'
			].join('|');
			if (isFastTick && this._lastSeriesRenderSig === seriesSig && byId(ov, 'zora-lc-stage')) {
				return;
			}
			this._ensureSkeleton(box, cfg);
			var seriesPs = this._buildPoints();
			this._plotState = seriesPs;
			if (this._hoverIdx !== null && this._hoverIdx >= seriesPs.pts.length) {
				this._hoverIdx = seriesPs.pts.length ? (seriesPs.pts.length - 1) : null;
			}
			this._updateZoombar(seriesPs);
			this._updateKpisAndAxes(seriesPs, cfg);
			this._updateSvgPaths(seriesPs);
			this._updateScrubber(seriesPs);
			this._applyHover(this._hoverIdx);
			this._lastSeriesRenderSig = seriesSig;
			return;
		}

		this._lastSeriesRenderSig = '';
		var stageEl = byId(ov, 'zora-lc-stage');
		if (isFastTick && (this._hoverIdx !== null || (stageEl && stageEl.matches && stageEl.matches(':hover')))) {
			/* Preserve active hover inspection on 1s ticks while keeping KPIs current. */
			var hoverPs = this._buildPoints();
			this._plotState = hoverPs;
			if (this._hoverIdx !== null && this._hoverIdx >= hoverPs.pts.length) {
				this._hoverIdx = hoverPs.pts.length - 1;
			}
			this._updateZoombar(hoverPs);
			this._updateKpisAndAxes(hoverPs, cfg);
			this._updateSvgPaths(hoverPs);
			this._updateScrubber(hoverPs);
			this._applyHover(this._hoverIdx);
			return;
		}

		this._ensureSkeleton(box, cfg);

		var ps = this._buildPoints();
		this._plotState = ps;
		if (this._hoverIdx !== null && this._hoverIdx >= ps.pts.length) {
			this._hoverIdx = ps.pts.length - 1;
		}

		this._updateZoombar(ps);
		this._updateKpisAndAxes(ps, cfg);
		this._updateSvgPaths(ps);
		this._updateScrubber(ps);
		this._applyHover(this._hoverIdx);
	}
});
