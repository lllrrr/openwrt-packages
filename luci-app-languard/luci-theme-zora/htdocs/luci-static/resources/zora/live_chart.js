'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';

var esc = zrpc.esc;
var fmtRate = zrpc.fmtRate;
var fmtBytes = zrpc.fmtBytes;

var MAX_SAMPLES = 180;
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

var SVG_PAUSE_ICON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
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
	return {
		ts: ts,
		dn: dn,
		up: up,
		dd: Math.min(dd, dn),
		du: Math.min(du, up),
		pd: pd,
		pu: pu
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

	buildShell: function(cfg, meta) {
		var self = this;
		if (cfg) this._cfg = cfg;
		meta = meta || {};
		var en = zi18n.isEn();

		var pauseBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill is-live',
			'id': 'zora-lc-pause-btn',
			'title': en ? 'Pause or resume live sampling' : '暂停或恢复实时波形采样',
			'click': function() {
				self.paused = !self.paused;
				self._syncHeader();
				if (!self.paused && self._lastTrafficRes) {
					self.ingestTraffic(self._lastTrafficRes);
				}
				self.render(false);
			}
		});
		pauseBtn.innerHTML = '<span class="zora-lc-btn-dot" aria-hidden="true"></span><span>' + (en ? 'Live' : '实时') + '</span>';

		var scaleBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill',
			'id': 'zora-lc-scale-btn',
			'title': en ? 'Toggle symmetric or split axis scaling' : '切换对称或独立纵轴缩放',
			'click': function() {
				self.scaleMode = (self.scaleMode === 'sym') ? 'split' : 'sym';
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

		var scaleBtn = byId(ov, 'zora-lc-scale-btn');
		if (scaleBtn) {
			setTextIf(scaleBtn, (this.scaleMode === 'sym') ? (en ? 'Sym' : '对称') : (en ? 'Split' : '独立'));
			setTitleIf(scaleBtn, en ? 'Toggle symmetric or split axis scaling' : '切换对称或独立纵轴缩放');
			scaleBtn.classList.toggle('is-active', this.scaleMode === 'split');
		}

		var pauseBtn = byId(ov, 'zora-lc-pause-btn');
		if (pauseBtn) {
			pauseBtn.classList.toggle('is-live', !this.paused);
			pauseBtn.classList.toggle('is-active', this.paused);
			setTitleIf(pauseBtn, en ? 'Pause or resume live sampling' : '暂停或恢复实时波形采样');
			var pauseSig = (this.paused ? '1' : '0') + '|' + (en ? 'en' : 'zh');
			if (this._lastPauseBtnSig !== pauseSig || !pauseBtn.childNodes.length) {
				pauseBtn.innerHTML = this.paused
					? (SVG_PLAY_ICON + '<span>' + (en ? 'Paused' : '暂停') + '</span>')
					: ('<span class="zora-lc-btn-dot" aria-hidden="true"></span><span>' + (en ? 'Live' : '实时') + '</span>');
				this._lastPauseBtnSig = pauseSig;
			}
		}

		var modeEl = byId(ov, 'zora-lc-modes');
		if (modeEl) {
			var self = this;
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
		var pts = new Array(this.ring.length);
		var peakDn = 0;
		var peakUp = 0;
		var sumDirect = 0;
		var sumProxy = 0;

		for (var i = 0; i < this.ring.length; i++) {
			var s = this.ring[i];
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

			pts[i] = {
				ts: s.ts,
				dd: s.dd,
				du: s.du,
				pd: s.pd,
				pu: s.pu,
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

		var scaleDn = (this.scaleMode === 'sym')
			? niceCeilRate(Math.max(peakDn, peakUp))
			: niceCeilRate(peakDn);
		var scaleUp = (this.scaleMode === 'sym')
			? scaleDn
			: niceCeilRate(peakUp);

		var n = pts.length;
		var halfH = SVG_MID_Y - SVG_PAD_Y;
		for (var j = 0; j < n; j++) {
			var p = pts[j];
			p.x = (n === 1) ? SVG_PLOT_W : (j / (n - 1)) * SVG_PLOT_W;
			p.dnY = clampY(SVG_MID_Y - Math.min(1, p.dnOuter / scaleDn) * halfH, SVG_MIN_Y, SVG_MID_Y);
			p.dnInnerY = clampY(SVG_MID_Y - Math.min(1, p.dnInner / scaleDn) * halfH, SVG_MIN_Y, SVG_MID_Y);
			p.upY = clampY(SVG_MID_Y + Math.min(1, p.upOuter / scaleUp) * halfH, SVG_MID_Y, SVG_MAX_Y);
			p.upInnerY = clampY(SVG_MID_Y + Math.min(1, p.upInner / scaleUp) * halfH, SVG_MID_Y, SVG_MAX_Y);
		}

		return {
			pts: pts,
			mode: mode,
			scaleDn: scaleDn,
			scaleUp: scaleUp,
			peakDn: peakDn,
			peakUp: peakUp,
			sumDirect: sumDirect,
			sumProxy: sumProxy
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
						'<span class="zora-kpi-lbl">↓ ' + (en ? 'Download' : '下行') + '</span>' +
						'<strong class="zora-kpi-val is-dn tabular" id="zora-lc-kpi-dn">0 B/s</strong>' +
						'<span class="zora-lc-kpi-sub tabular" id="zora-lc-kpi-dn-sub">-</span>' +
					'</div>' +
					'<div class="zora-lc-kpi is-up">' +
						'<span class="zora-kpi-lbl">↑ ' + (en ? 'Upload' : '上行') + '</span>' +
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

		var pickIndexFromEvent = function(e) {
			var ps = self._plotState;
			if (!ps || !ps.pts || !ps.pts.length) return;
			var rect = stage.getBoundingClientRect();
			if (!rect || rect.width <= 0) return;
			var plotPx = rect.width * (SVG_PLOT_W / SVG_W);
			var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, plotPx)));
			var n = ps.pts.length;
			var idx = n <= 1 ? 0 : Math.round(ratio * (n - 1));
			if (idx !== self._hoverIdx) {
				self._hoverIdx = idx;
				self._applyHover(idx);
			}
		};

		stage.addEventListener('pointermove', pickIndexFromEvent);
		stage.addEventListener('pointerdown', pickIndexFromEvent);
		stage.addEventListener('pointerleave', function() {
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
	},

	_renderDetailHtml: function(hoverIdx) {
		var ps = this._plotState;
		if (!ps || !ps.pts || !ps.pts.length) return '';
		var pts = ps.pts;
		var en = zi18n.isEn();
		var directLbl = en ? 'Direct' : '直连';
		var proxyLbl = en ? 'Proxy' : '代理';

		if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < pts.length) {
			var p = pts[hoverIdx];
			return '<span class="zlc-d-badge is-scrub">' + esc(fmtClockFull(p.ts)) + '</span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--direct-down)"></span>↓ <strong>' + fmtRate(p.totDn) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtRate(p.dd) + ' / ' + proxyLbl + ' ' + fmtRate(p.pd) + ')</span></span>' +
				'<span class="ztd-sep">·</span>' +
				'<span class="zlc-d-item"><span class="cbd-dot" style="background:var(--proxy-up)"></span>↑ <strong>' + fmtRate(p.totUp) + '</strong> <span class="zlc-d-sub">(' + directLbl + ' ' + fmtRate(p.du) + ' / ' + proxyLbl + ' ' + fmtRate(p.pu) + ')</span></span>';
		}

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
		if (!ps || !ps.pts || !ps.pts.length) {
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
				var detailSig = hoverIdx + '|' + hPt.ts + '|' + ps.mode + '|' + zi18n.getLang();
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
		var pts = ps.pts;
		var last = pts[pts.length - 1];
		var mode = ps.mode;

		var curDn = last.dnOuter;
		var curUp = last.upOuter;
		var dnEl = byId(ov, 'zora-lc-kpi-dn');
		var dnSubEl = byId(ov, 'zora-lc-kpi-dn-sub');
		var upEl = byId(ov, 'zora-lc-kpi-up');
		var upSubEl = byId(ov, 'zora-lc-kpi-up-sub');
		var peakEl = byId(ov, 'zora-lc-kpi-peak');
		var peakSubEl = byId(ov, 'zora-lc-kpi-peak-sub');
		var splitEl = byId(ov, 'zora-lc-kpi-split');
		var splitSubEl = byId(ov, 'zora-lc-kpi-split-sub');

		if (dnEl) tweenNum(this._tweens, 'kpi-dn', dnEl, curDn, fmtRate, 240);
		if (dnSubEl) {
			var dnSubSig = (mode === '4way' || mode === 'total' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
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
			var upSubSig = (mode === '4way' || mode === 'total' ? '4way' : 'single') + ':' + (en ? 'en' : 'zh');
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
		} else {
			var curTot = (last.pd + last.pu) + (last.dd + last.du);
			if (curTot > 0) {
				proxyPct = Math.round(((last.pd + last.pu) / curTot) * 100);
				directPct = 100 - proxyPct;
			}
		}
		var hasSplitTraffic = (totSplit > 0 || (last.totDn + last.totUp) > 0);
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
				? (en ? (proxyPct + '% Proxy · ' + directPct + '% Direct') : (proxyPct + '% 代理 · ' + directPct + '% 直连'))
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
			var firstTs = pts[0].ts;
			var midTs = pts[Math.floor((n - 1) / 2)].ts;
			var lastLabel = this.paused ? fmtClockFull(last.ts) : (en ? 'Now' : '现在');
			var xLabels;

			if (isNarrow || n < 5) {
				xLabels = [fmtClockFull(firstTs), fmtClockFull(midTs), lastLabel];
			} else {
				var q1Ts = pts[Math.floor((n - 1) * 0.25)].ts;
				var q3Ts = pts[Math.floor((n - 1) * 0.75)].ts;
				xLabels = [fmtClockFull(firstTs), fmtClockFull(q1Ts), fmtClockFull(midTs), fmtClockFull(q3Ts), lastLabel];
			}

			while (xaxisEl.children.length > xLabels.length) {
				xaxisEl.removeChild(xaxisEl.lastElementChild);
			}
			while (xaxisEl.children.length < xLabels.length) {
				xaxisEl.appendChild(document.createElement('span'));
			}
			for (var xi = 0; xi < xLabels.length; xi++) {
				var sp = xaxisEl.children[xi];
				setClassIf(sp, (xi === xLabels.length - 1) ? 'is-now' : '');
				setTextIf(sp, xLabels[xi]);
			}
		}
	},

	_updateSvgPaths: function(ps) {
		var ov = this.ov;
		var pts = ps.pts;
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

		var last = pts[n - 1];
		var stageEl = byId(ov, 'zora-lc-stage');
		var stageW = stageEl ? stageEl.clientWidth : 0;
		var stageH = stageEl ? stageEl.clientHeight : 0;
		var edgeDn = byId(ov, 'zora-lc-edge-dn');
		var edgeUp = byId(ov, 'zora-lc-edge-up');
		var showLiveDots = !this.paused && n > 0 && stageW > 0 && stageH > 0;

		if (edgeDn) {
			edgeDn.classList.toggle('is-visible', showLiveDots);
			if (showLiveDots) {
				this._positionDot(edgeDn, last.x, last.dnY, stageW, stageH);
				setStyleIf(edgeDn, 'background', dnOuterStroke);
			}
		}
		if (edgeUp) {
			edgeUp.classList.toggle('is-visible', showLiveDots);
			if (showLiveDots) {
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

		if (!this.ring.length) {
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

		var stageEl = byId(ov, 'zora-lc-stage');
		if (isFastTick && (this._hoverIdx !== null || (stageEl && stageEl.matches && stageEl.matches(':hover')))) {
			/* Preserve active hover inspection on 1s ticks while keeping KPIs current. */
			var hoverPs = this._buildPoints();
			this._plotState = hoverPs;
			if (this._hoverIdx !== null && this._hoverIdx >= hoverPs.pts.length) {
				this._hoverIdx = hoverPs.pts.length - 1;
			}
			this._updateKpisAndAxes(hoverPs, this._getCfg());
			this._updateSvgPaths(hoverPs);
			this._applyHover(this._hoverIdx);
			return;
		}

		var cfg = this._getCfg();
		this._ensureSkeleton(box, cfg);

		var ps = this._buildPoints();
		this._plotState = ps;
		if (this._hoverIdx !== null && this._hoverIdx >= ps.pts.length) {
			this._hoverIdx = ps.pts.length - 1;
		}

		this._updateKpisAndAxes(ps, cfg);
		this._updateSvgPaths(ps);
		this._applyHover(this._hoverIdx);
	}
});
