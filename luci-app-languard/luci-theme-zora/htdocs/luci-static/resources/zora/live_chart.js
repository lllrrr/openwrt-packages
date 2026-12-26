'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';

var esc = zrpc.esc;
var fmtRate = zrpc.fmtRate;
var fmtBytes = zrpc.fmtBytes;

var MAX_SAMPLES = 180;
var MIN_ZOOM_SEC = 180;
var MAX_ZOOM_SEC = 30 * 86400;
var SERIES_REFRESH_MS = 15000;
var SERIES_CACHE_TTL_SPAN = 8000;
var SERIES_CACHE_TTL_ZOOM = 30000;
var SPAN_SECONDS = {
	'3m': 180,
	'1h': 3600,
	'24h': 86400,
	'7d': 7 * 86400,
	'30d': 30 * 86400
};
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

var SVG_PLAY_ICON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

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
	return fmtDateOnly(ts);
}

function fmtHoverTime(ts, resolution, isLive) {
	if (!ts) return '--';
	if (resolution === '1d') return fmtDateOnly(ts);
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
	return fmtDateOnly(startTs) + ' – ' + fmtDateOnly(endTs);
}

function fallbackStepForRes(res) {
	if (res === '1s') return 1;
	if (res === '1h') return 3600;
	if (res === '1d') return 86400;
	return 60;
}

function spanDisplayLabel(span, en) {
	if (span === '3m') return en ? 'Live' : '实时';
	if (span === '1h') return '1h';
	if (span === '24h') return '24h';
	if (span === '7d') return en ? '7d' : '7天';
	if (span === '30d') return en ? '30d' : '30天';
	return String(span || '');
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
		else if (sp === '7d') resolution = '1h';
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
		inst.ov = ov || null;
		inst.ring = [];
		inst.span = '3m';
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
		inst._emptyLoadingSig = '';
		inst._dirtyRender = false;
		inst._inViewCard = null;
		inst._onInView = null;
		inst._onResize = null;
		inst._tweens = {};
		return inst;
	},

	_isLiveMode: function() {
		return this.span === '3m' && !this.zoomWindow;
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
		} else if (this._isLiveMode() && this.ring.length >= 2) {
			start = this.ring[0].ts;
			end = this.ring[this.ring.length - 1].ts;
			if (end - start < MIN_ZOOM_SEC) start = end - MIN_ZOOM_SEC;
		} else {
			end = now;
			start = now - (SPAN_SECONDS[this.span] || MIN_ZOOM_SEC);
		}
		var minAllowed = (sd && sd.minTs > 0) ? Math.min(sd.minTs, now - MAX_ZOOM_SEC) : (now - MAX_ZOOM_SEC);
		var maxAllowed = (sd && sd.maxTs > 0) ? Math.max(now, sd.maxTs) : now;
		return { start: start, end: end, now: now, minAllowed: minAllowed, maxAllowed: maxAllowed };
	},

	_setSpan: function(nextSpan) {
		if (!SPAN_SECONDS[nextSpan]) nextSpan = '3m';
		this.span = nextSpan;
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
		} else {
			this._fetchSeries({ immediate: true });
		}
	},

	_resetToLive: function() {
		this.span = '3m';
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

	_applyZoomWindow: function(startTs, endTs, opts) {
		var now = Math.floor(Date.now() / 1000);
		var minTs = now - MAX_ZOOM_SEC;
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
		} else if (dur > MAX_ZOOM_SEC) {
			var midMax = (s + e) * 0.5;
			s = midMax - MAX_ZOOM_SEC * 0.5;
			e = midMax + MAX_ZOOM_SEC * 0.5;
			dur = MAX_ZOOM_SEC;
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

		this.zoomWindow = { start: s, end: e };
		this._hoverIdx = null;
		this._seriesError = '';
		this._lastSeriesRenderSig = '';
		this._syncHeader();
		this._fetchSeries(opts || { immediate: true });
	},

	_zoomAround: function(anchorTs, factor, anchorRatio, opts) {
		var b = this._getViewBounds();
		var curDur = Math.max(MIN_ZOOM_SEC, b.end - b.start);
		var nextDur = Math.round(curDur * factor);
		nextDur = Math.max(MIN_ZOOM_SEC, Math.min(MAX_ZOOM_SEC, nextDur));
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
		var minTs = b.now - MAX_ZOOM_SEC;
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
			var reqSpan = zw ? 'custom' : self.span;
			var startStr = zw ? String(Math.floor(zw.start)) : '';
			var endStr = zw ? String(Math.floor(zw.end)) : '';
			var cacheKey = zw ? ('z:' + startStr + ':' + endStr) : ('s:' + reqSpan);
			var ttl = zw ? SERIES_CACHE_TTL_ZOOM : SERIES_CACHE_TTL_SPAN;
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

			zrpc.callTrafficSeries(reqSpan, startStr, endStr, '180').then(function(res) {
				if (seq !== self._seriesReqSeq || self._isLiveMode()) return;
				self._seriesLoading = false;
				self._seriesLastFetchAt = Date.now();
				if (!res || res.ok === false || res.success === false) {
					self._seriesError = (res && res.error) || 'unavailable';
					self._lastSeriesRenderSig = '';
					self.render(false);
					return;
				}
				var norm = normalizeSeriesResponse(res, reqSpan);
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

		var spanSeg = E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-lc-span' }, [
			{ k: '3m',  l: en ? 'Live' : '实时' },
			{ k: '1h',  l: '1h' },
			{ k: '24h', l: '24h' },
			{ k: '7d',  l: en ? '7d' : '7天' },
			{ k: '30d', l: en ? '30d' : '30天' }
		].map(function(o) {
			return E('button', {
				'type': 'button',
				'class': 'seg-btn' + (self.span === o.k && !self.zoomWindow ? ' is-active' : ''),
				'data-lc-span': o.k,
				'click': function() {
					self._setSpan(o.k);
				}
			}, o.l);
		}));

		var pauseTip = self.paused
			? (en ? 'Paused — click to resume live updates' : '已暂停，点击恢复实时刷新')
			: (en ? 'Click to pause live updates' : '点击暂停实时刷新');
		var pauseBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill ' + (self.paused ? 'is-paused' : 'is-live'),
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
		pauseBtn.innerHTML = self.paused
			? (SVG_PLAY_ICON + '<span>' + (en ? 'Paused' : '已暂停') + '</span>')
			: ('<span class="zora-live-btn-dot zora-lc-btn-dot" aria-hidden="true"></span><span>' + (en ? 'Live' : '实时') + '</span>');
		self._lastPauseBtnSig = (self.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');

		var scaleBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill',
			'id': 'zora-lc-scale-btn',
			'title': en ? 'Toggle symmetric or split axis scaling' : '切换对称或独立纵轴缩放',
			'click': function() {
				self.scaleMode = (self.scaleMode === 'sym') ? 'split' : 'sym';
				self._lastSeriesRenderSig = '';
				self._syncHeader();
				self.render(false);
			}
		}, en ? 'Sym' : '对称');

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-lc-modes' }, [
			{ k: '4way',   l: en ? '4-Way' : '四路' },
			{ k: 'total',  l: en ? 'Total' : '总计' },
			{ k: 'proxy',  l: en ? 'Proxy' : '代理' },
			{ k: 'direct', l: en ? 'Direct' : '直连' }
		].map(function(o) {
			return E('button', {
				'type': 'button',
				'class': 'seg-btn' + (self.mode === o.k ? ' is-active' : ''),
				'data-lc-mode': o.k,
				'click': function() {
					self.mode = o.k;
					self._lastSeriesRenderSig = '';
					self._syncHeader();
					self.render(false);
				}
			}, o.l);
		}));

		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [
					E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.live_chart.title'))
				]),
				E('div', { 'class': 'card-head-right' }, [
					spanSeg,
					modeSeg,
					scaleBtn,
					pauseBtn
				])
			]),
			E('div', { 'class': 'bento-body', 'id': 'zora-live-chart-body' })
		]);
	},

	_syncHeader: function() {
		var ov = this.ov;
		var en = zi18n.isEn();
		var isLive = this._isLiveMode();
		var self = this;

		var spanEl = byId(ov, 'zora-lc-span');
		if (spanEl) {
			var spanLabels = {
				'3m':  en ? 'Live' : '实时',
				'1h':  '1h',
				'24h': '24h',
				'7d':  en ? '7d' : '7天',
				'30d': en ? '30d' : '30天'
			};
			spanEl.querySelectorAll('[data-lc-span]').forEach(function(btn) {
				var k = btn.getAttribute('data-lc-span');
				if (spanLabels[k]) setTextIf(btn, spanLabels[k]);
				btn.classList.toggle('is-active', !self.zoomWindow && k === self.span);
			});
		}

		var scaleBtn = byId(ov, 'zora-lc-scale-btn');
		if (scaleBtn) {
			setTextIf(scaleBtn, (this.scaleMode === 'sym') ? (en ? 'Sym' : '对称') : (en ? 'Split' : '独立'));
			setTitleIf(scaleBtn, en ? 'Toggle symmetric or split axis scaling' : '切换对称或独立纵轴缩放');
			scaleBtn.classList.toggle('is-active', this.scaleMode === 'split');
		}

		var pauseBtn = byId(ov, 'zora-lc-pause-btn');
		if (pauseBtn) {
			if (pauseBtn.hidden !== !isLive) pauseBtn.hidden = !isLive;
			var pauseTip = this.paused
				? (en ? 'Paused — click to resume live updates' : '已暂停，点击恢复实时刷新')
				: (en ? 'Click to pause live updates' : '点击暂停实时刷新');
			pauseBtn.classList.toggle('is-live', !this.paused);
			pauseBtn.classList.toggle('is-paused', !!this.paused);
			pauseBtn.classList.remove('is-active');
			setTitleIf(pauseBtn, pauseTip);
			setAttrIf(pauseBtn, 'aria-label', pauseTip);
			setAttrIf(pauseBtn, 'aria-pressed', this.paused ? 'true' : 'false');
			var pauseSig = (this.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');
			if (this._lastPauseBtnSig !== pauseSig || !pauseBtn.childNodes.length) {
				pauseBtn.innerHTML = this.paused
					? (SVG_PLAY_ICON + '<span>' + (en ? 'Paused' : '已暂停') + '</span>')
					: ('<span class="zora-live-btn-dot zora-lc-btn-dot" aria-hidden="true"></span><span>' + (en ? 'Live' : '实时') + '</span>');
				this._lastPauseBtnSig = pauseSig;
			}
		}

		var modeEl = byId(ov, 'zora-lc-modes');
		if (modeEl) {
			var modeLabels = {
				'4way': en ? '4-Way' : '四路',
				'total': en ? 'Total' : '总计',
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
		var mode = this.mode;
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
			} else if (mode === 'total') {
				dnOuter = s.dn;
				upOuter = s.up;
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

		this._renderedH = h;
		this._renderedW = w;
		this._renderedLang = lang;
		this._lastHoverDetailSig = '';
		cancelAllTweens(this._tweens);

		var wrapCls = 'zora-lc-wrap is-h' + h + (w <= 4 ? ' is-w4' : (w >= 12 ? ' is-w12' : ''));
		var yaxisMidTop = h >= 2 ? '<span id="zora-lc-y-dn-mid" style="white-space:nowrap;">0</span>' : '';
		var yaxisMidBot = h >= 2 ? '<span id="zora-lc-y-up-mid" style="white-space:nowrap;">0</span>' : '';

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
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="pan-left" title="' + (en ? 'Pan earlier (50%)' : '向前平移 50%') + '" style="min-width:24px;padding:0 6px;">‹</button>' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="pan-right" title="' + (en ? 'Pan later (50%)' : '向后平移 50%') + '" style="min-width:24px;padding:0 6px;">›</button>' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="zoom-out" title="' + (en ? 'Zoom out 2×' : '缩小 2×') + '" style="min-width:24px;padding:0 6px;">−</button>' +
						'<button type="button" class="btn-ghost is-xs" data-lc-zb="zoom-in" title="' + (en ? 'Zoom in 2×' : '放大 2×') + '" style="min-width:24px;padding:0 6px;">+</button>' +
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
			'</div>';

		this._bindStageEvents();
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
				self._setSpan(self.span);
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

		var now = Math.floor(Date.now() / 1000);
		if (panLeftBtn) panLeftBtn.disabled = (winStart <= (now - MAX_ZOOM_SEC) + 10);
		if (panRightBtn) panRightBtn.disabled = (winEnd >= now - 10);
		if (zoomOutBtn) zoomOutBtn.disabled = (winSec >= MAX_ZOOM_SEC - 10);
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
				var dnSubSig = 'live:' + (mode === '4way' || mode === 'total' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
				if (mode === '4way' || mode === 'total') {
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
				var upSubSig = 'live:' + (mode === '4way' || mode === 'total' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
				if (mode === '4way' || mode === 'total') {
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
				var dnHistSub = (mode === '4way' || mode === 'total')
					? ((en ? 'Dir ' : '直连 ') + fmtBytes(tot.dd) + ' · ' + (en ? 'Prx ' : '代理 ') + fmtBytes(tot.pd))
					: ((totDnAll > 0 ? Math.round((shownDnB / totDnAll) * 100) : 0) + '% · ' + (en ? 'Avg ' : '均 ') + fmtRateCompact(shownDnB / Math.max(1, ps.windowSec)));
				setTextIf(dnSubEl, dnHistSub);
				setTitleIf(dnSubEl, dnHistSub);
			}

			if (upEl) setTextIf(upEl, fmtBytes(shownUpB));
			if (upSubEl) {
				upSubEl.removeAttribute('data-sub-sig');
				var upHistSub = (mode === '4way' || mode === 'total')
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
			if (isLive) {
				lastLabel = this.paused ? fmtClockFull(endTs) : (en ? 'Now' : '现在');
			} else {
				var nearNow = !this.zoomWindow && Math.abs(Math.floor(Date.now() / 1000) - endTs) <= Math.max(120, ps.stepSec * 2);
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
				setClassIf(sp, (xi === xLabels.length - 1 && (isLive || !this.zoomWindow)) ? 'is-now' : '');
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

		if (ps.mode === 'total' || ps.mode === 'direct') {
			dnOuterStroke = 'var(--direct-down)';
			dnOuterFill = 'url(#zora-lc-grad-dn-direct)';
			upOuterStroke = (ps.mode === 'direct') ? 'var(--direct-up)' : 'var(--proxy-up)';
			upOuterFill = (ps.mode === 'direct') ? 'url(#zora-lc-grad-up-direct)' : 'url(#zora-lc-grad-up-outer)';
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

		if (!isLive) {
			/* In historical/zoomed mode, refresh gently on slow intervals if not custom-zoomed. */
			if (!this.zoomWindow && !this._seriesLoading && (Date.now() - this._seriesLastFetchAt) >= SERIES_REFRESH_MS) {
				this._fetchSeries({ silent: !!this.seriesData });
			}
			var sd = this.seriesData;
			var seriesSig = [
				zi18n.getLang(), cfg.w, cfg.h, this.span,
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
		this._applyHover(this._hoverIdx);
	}
});
