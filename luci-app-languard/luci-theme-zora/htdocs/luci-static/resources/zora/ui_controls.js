'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';

var esc = dom.esc, pad2 = dom.pad2;
function isEn() { return zi18n.isEn(); }
function L(zh, en) { return isEn() ? en : zh; }

/* ---------- Pure Date & Time Math Helpers ---------- */
function fmtYmd(dt) {
	if (!(dt instanceof Date) || isNaN(dt.getTime())) return '';
	return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
}

function parseYmd(str) {
	var m = String(str || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (!m) return null;
	var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
	if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
	var dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
	if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
	return dt;
}

function buildMonthCells(year, monthIdx) {
	var first = new Date(year, monthIdx, 1);
	var startOffset = (first.getDay() + 6) % 7; // Monday = 0
	var daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
	var cells = [];
	for (var i = 0; i < startOffset; i++) cells.push({ empty: true });
	for (var d = 1; d <= daysInMonth; d++) {
		var ymd = year + '-' + pad2(monthIdx + 1) + '-' + pad2(d);
		cells.push({ empty: false, day: d, ymd: ymd });
	}
	return cells;
}

function timeToMin(str, fallback) {
	var m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/);
	if (!m) return typeof fallback === 'number' ? fallback : 0;
	var h = Number(m[1]), mn = Number(m[2]);
	if (h === 24 && mn === 0) return 1440;
	if (!isFinite(h) || !isFinite(mn) || h < 0 || h > 23 || mn < 0 || mn > 59) return typeof fallback === 'number' ? fallback : 0;
	return h * 60 + mn;
}

function minToTime(mins, allow24) {
	var n = Math.round(Number(mins) || 0);
	if (allow24 && n >= 1440) return '24:00';
	n = ((n % 1440) + 1440) % 1440;
	return pad2(Math.floor(n / 60)) + ':' + pad2(n % 60);
}

function snapMinutes(mins, step) {
	var st = Math.max(1, Number(step) || 15);
	var n = Math.max(0, Math.min(1440, Math.round(mins / st) * st));
	return n;
}

function calcSpanMinutes(startMin, stopMin) {
	var s = Math.max(0, Math.min(1440, Math.round(Number(startMin) || 0)));
	var e = Math.max(0, Math.min(1440, Math.round(Number(stopMin) || 0)));
	if (s === 0 && e >= 1439) return { mins: 1440, overnight: false };
	if (e === s) return { mins: 1440, overnight: false };
	if (e > s) return { mins: e - s, overnight: false };
	return { mins: (1440 - s) + e, overnight: true };
}

function fmtSpanDuration(mins, en) {
	var h = Math.floor(mins / 60), m = mins % 60;
	if (en) return h > 0 ? (m > 0 ? (h + 'h ' + m + 'm') : (h + 'h')) : (m + 'm');
	return h > 0 ? (m > 0 ? (h + ' 小时 ' + m + ' 分') : (h + ' 小时')) : (m + ' 分钟');
}

/* ---------- Pure Logarithmic Slider Math ---------- */
function valToSliderPct(val, stops) {
	var v = Math.max(0, Number(val) || 0);
	if (!Array.isArray(stops) || stops.length < 2) return 0;
	var n = stops.length - 1;
	if (v <= stops[0]) return 0;
	if (v >= stops[n]) return 100;
	for (var i = 0; i < n; i++) {
		if (v >= stops[i] && v <= stops[i + 1]) {
			var span = stops[i + 1] - stops[i];
			var frac = span > 0 ? ((v - stops[i]) / span) : 0;
			return Math.max(0, Math.min(100, ((i + frac) / n) * 100));
		}
	}
	return 100;
}

function sliderPctToVal(pct, stops) {
	if (!Array.isArray(stops) || stops.length < 2) return 0;
	var p = Math.max(0, Math.min(100, Number(pct) || 0));
	var n = stops.length - 1, pos = (p / 100) * n;
	var idx = Math.min(n - 1, Math.floor(pos)), frac = pos - idx;
	// Light magnetic snap when within 8% of a tick stop
	if (frac < 0.08) return stops[idx];
	if (frac > 0.92) return stops[idx + 1];
	return Math.round(stops[idx] + (stops[idx + 1] - stops[idx]) * frac);
}

/* ---------- 1. Dual-Panel Interactive Calendar Range Picker ---------- */
var MONTH_NAMES_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function mountRangeCalendar(container, opts) {
	if (!container) return null;
	if (typeof container._zoraCalDestroy === 'function') { try { container._zoraCalDestroy(); } catch (e) {} }
	opts = opts || {};
	var en = isEn();
	var now = new Date(), todayYmd = fmtYmd(now);
	var activeDays = opts.activeDays || {}; // { 'YYYY-MM-DD': true }
	var showHours = opts.showHours !== false;
	var presets = Array.isArray(opts.presets) ? opts.presets : [
		{ k: 'today', zh: '今天', en: 'Today' },
		{ k: 'yesterday', zh: '昨天', en: 'Yesterday' },
		{ k: 'this_week', zh: '本周', en: 'This Week' },
		{ k: 'this_month', zh: '本月', en: 'This Month' },
		{ k: 'all', zh: '全部', en: 'All' },
		{ k: 'custom', zh: '自定义', en: 'Custom' }
	];

	var initStartDt = parseYmd(opts.startDate) || new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
	var initEndDt = parseYmd(opts.endDate) || new Date(now.getFullYear(), now.getMonth(), now.getDate());
	var state = {
		preset: opts.activePreset || 'today',
		startYmd: fmtYmd(initStartDt),
		endYmd: fmtYmd(initEndDt),
		startHour: Math.max(0, Math.min(23, Number(opts.startHour != null ? opts.startHour : 0) || 0)),
		endHour: Math.max(0, Math.min(23, Number(opts.endHour != null ? opts.endHour : now.getHours()) || 0)),
		pickingEnd: false,
		hoverYmd: '',
		viewYear: initEndDt.getFullYear(),
		viewMonth: initEndDt.getMonth()
	};
	if (state.startYmd && state.endYmd && state.startYmd > state.endYmd) {
		var t = state.startYmd; state.startYmd = state.endYmd; state.endYmd = t;
		var th = state.startHour; state.startHour = state.endHour; state.endHour = th;
	}
	if (state.startYmd && state.startYmd === state.endYmd && state.startHour > state.endHour) {
		var sh = state.startHour; state.startHour = state.endHour; state.endHour = sh;
	}

	var hourOpts = function(sel) {
		var out = '';
		for (var h = 0; h < 24; h++) out += '<option value="' + h + '"' + (h === sel ? ' selected' : '') + '>' + pad2(h) + ':00</option>';
		return out;
	};

	var wdLabels = en ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] : ['一', '二', '三', '四', '五', '六', '日'];

	var closeCalSelectMenus = function() {
		var sels = container.querySelectorAll('select[data-cal-hr]');
		for (var i = 0; i < sels.length; i++) {
			var s = sels[i], cs = s && s._zoraCSelect;
			if (cs && cs.trigger && cs.trigger.getAttribute('aria-expanded') === 'true') {
				var wasDis = !!s.disabled;
				try { s.disabled = true; if (!wasDis) s.disabled = false; } catch (e) {}
			}
		}
	};

	var render = function() {
		closeCalSelectMenus();
		var curEn = isEn();
		var cells = buildMonthCells(state.viewYear, state.viewMonth);
		var mTitle = curEn ? (MONTH_NAMES_EN[state.viewMonth] + ' ' + state.viewYear) : (state.viewYear + '年 ' + (state.viewMonth + 1) + '月');
		var effStart = state.startYmd, effEnd = (state.pickingEnd && state.hoverYmd) ? state.hoverYmd : state.endYmd;
		if (effStart && effEnd && effStart > effEnd) { var sw = effStart; effStart = effEnd; effEnd = sw; }
		var isNextDisabled = (state.viewYear > now.getFullYear()) || (state.viewYear === now.getFullYear() && state.viewMonth >= now.getMonth());

		var presetsHtml = presets.length ? ('<div class="zora-cal-presets">' + presets.map(function(p) {
			return '<button type="button" class="zora-cal-preset' + (state.preset === p.k ? ' is-active' : '') + '" data-cal-preset="' + esc(p.k) + '">' + esc(curEn ? p.en : p.zh) + '</button>';
		}).join('') + '</div>') : '';

		var daysHtml = cells.map(function(c) {
			if (c.empty) return '<span class="zora-cal-cell is-empty" aria-hidden="true"></span>';
			var isFuture = c.ymd > todayYmd;
			var isStart = c.ymd === effStart, isEnd = c.ymd === effEnd;
			var inRange = effStart && effEnd && c.ymd > effStart && c.ymd < effEnd;
			var isToday = c.ymd === todayYmd;
			var hasData = !!(activeDays && activeDays[c.ymd]);
			var cls = 'zora-cal-cell';
			if (isStart) cls += ' is-start';
			if (isEnd) cls += ' is-end';
			if (isStart && isEnd) cls += ' is-single';
			if (inRange) cls += ' is-in-range';
			if (isToday) cls += ' is-today';
			if (isFuture) cls += ' is-disabled';
			return '<button type="button" class="' + cls + '" data-cal-day="' + c.ymd + '"' + (isFuture ? ' disabled' : '') + ' aria-label="' + c.ymd + '">' +
				'<span class="zora-cal-num tabular">' + c.day + '</span>' +
				(hasData ? '<span class="zora-cal-dot" aria-hidden="true"></span>' : '') +
			'</button>';
		}).join('');

		var summaryTxt = state.startYmd === state.endYmd
			? state.startYmd
			: (state.startYmd + '  →  ' + state.endYmd);
		var hoursHtml = showHours ? (
			'<div class="zora-cal-hours">' +
				'<span class="zora-cal-hours-lbl">' + esc(curEn ? 'Hours' : '时段') + '</span>' +
				'<select class="zora-cal-hr-sel zora-sort-select mono tabular" data-cal-hr="start" data-searchable="false" aria-label="' + esc(curEn ? 'Start hour' : '开始小时') + '">' + hourOpts(state.startHour) + '</select>' +
				'<span class="zora-muted-note">–</span>' +
				'<select class="zora-cal-hr-sel zora-sort-select mono tabular" data-cal-hr="end" data-searchable="false" aria-label="' + esc(curEn ? 'End hour' : '结束小时') + '">' + hourOpts(state.endHour) + '</select>' +
			'</div>'
		) : '<span class="zora-cal-summary mono tabular">' + esc(summaryTxt) + '</span>';

		container.innerHTML =
			'<div class="zora-cal-layout' + (presets.length ? '' : ' is-no-presets') + '">' +
				presetsHtml +
				'<div class="zora-cal-main">' +
					'<div class="zora-cal-nav">' +
						'<button type="button" class="micro-pill zora-icon-pill" data-cal-nav="-1" aria-label="' + esc(curEn ? 'Previous month' : '上个月') + '"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;"><path d="m15 18-6-6 6-6"/></svg></button>' +
						'<span class="zora-cal-month tabular">' + esc(mTitle) + '</span>' +
						'<button type="button" class="micro-pill zora-icon-pill" data-cal-nav="1"' + (isNextDisabled ? ' disabled' : '') + ' aria-label="' + esc(curEn ? 'Next month' : '下个月') + '"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;"><path d="m9 18 6-6-6-6"/></svg></button>' +
					'</div>' +
					'<div class="zora-cal-wds">' + wdLabels.map(function(w) { return '<span>' + w + '</span>'; }).join('') + '</div>' +
					'<div class="zora-cal-grid">' + daysHtml + '</div>' +
				'</div>' +
			'</div>' +
			'<div class="zora-cal-foot">' +
				hoursHtml +
				'<div class="zora-cal-acts">' +
					(opts.onCancel ? '<button type="button" class="btn-ghost is-sm" data-cal-cancel="1">' + esc(curEn ? 'Cancel' : '取消') + '</button>' : '') +
					'<button type="button" class="btn-tactile is-primary is-sm" data-cal-apply="1">' + esc(opts.applyLabel || (curEn ? 'Apply' : '应用区间')) + '</button>' +
				'</div>' +
			'</div>';
		if (showHours && typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.enhanceSelects === 'function') {
			window.ZoraShell.enhanceSelects(container);
		}
	};

	var onClick = function(ev) {
		var pBtn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-preset]') : null;
		if (pBtn) {
			var k = pBtn.getAttribute('data-cal-preset');
			state.preset = k;
			if (k !== 'custom' && typeof opts.onPreset === 'function') { opts.onPreset(k); return; }
			render(); return;
		}
		var navBtn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-nav]') : null;
		if (navBtn && !navBtn.disabled) {
			var delta = Number(navBtn.getAttribute('data-cal-nav')) || 0;
			var next = new Date(state.viewYear, state.viewMonth + delta, 1);
			state.viewYear = next.getFullYear(); state.viewMonth = next.getMonth();
			render(); return;
		}
		var dayBtn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-day]') : null;
		if (dayBtn && !dayBtn.disabled) {
			var ymd = dayBtn.getAttribute('data-cal-day');
			state.preset = 'custom';
			if (!state.pickingEnd) {
				state.startYmd = ymd; state.endYmd = ymd; state.pickingEnd = true; state.hoverYmd = ymd;
			} else {
				if (ymd < state.startYmd) { state.endYmd = state.startYmd; state.startYmd = ymd; }
				else state.endYmd = ymd;
				state.pickingEnd = false; state.hoverYmd = '';
			}
			render(); return;
		}
		if (ev.target && ev.target.closest && ev.target.closest('[data-cal-cancel]')) {
			if (typeof opts.onCancel === 'function') opts.onCancel();
			return;
		}
		if (ev.target && ev.target.closest && ev.target.closest('[data-cal-apply]')) {
			var sY = state.startYmd, eY = state.endYmd || state.startYmd;
			if (sY > eY) { var x = sY; sY = eY; eY = x; }
			var sHr = state.startHour, eHr = state.endHour;
			if (sY === eY && sHr > eHr) { var hx = sHr; sHr = eHr; eHr = hx; }
			if (typeof opts.onApply === 'function') opts.onApply({ startDate: sY, endDate: eY, startHour: sHr, endHour: eHr, startKey: sY + ' ' + pad2(sHr), endKey: eY + ' ' + pad2(eHr) });
		}
	};

	var onPointerOver = function(ev) {
		if (!state.pickingEnd) return;
		var dayBtn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-day]') : null;
		if (!dayBtn || dayBtn.disabled) return;
		var ymd = dayBtn.getAttribute('data-cal-day');
		if (ymd && ymd !== state.hoverYmd) {
			state.hoverYmd = ymd;
			var effS = state.startYmd, effE = ymd;
			if (effS > effE) { var t = effS; effS = effE; effE = t; }
			container.querySelectorAll('[data-cal-day]').forEach(function(el) {
				var d = el.getAttribute('data-cal-day');
				el.classList.toggle('is-start', d === effS);
				el.classList.toggle('is-end', d === effE);
				el.classList.toggle('is-single', d === effS && d === effE);
				el.classList.toggle('is-in-range', d > effS && d < effE);
			});
		}
	};

	var onChange = function(ev) {
		var sel = ev.target && ev.target.closest ? ev.target.closest('[data-cal-hr]') : null;
		if (!sel) return;
		var which = sel.getAttribute('data-cal-hr'), v = Math.max(0, Math.min(23, Number(sel.value) || 0));
		if (which === 'start') state.startHour = v; else state.endHour = v;
		state.preset = 'custom';
		container.querySelectorAll('[data-cal-preset]').forEach(function(b) {
			b.classList.toggle('is-active', b.getAttribute('data-cal-preset') === 'custom');
		});
	};

	var onKeyDown = function(ev) {
		var step = ev.key === 'ArrowRight' ? 1 : (ev.key === 'ArrowLeft' ? -1 : (ev.key === 'ArrowDown' ? 7 : (ev.key === 'ArrowUp' ? -7 : 0)));
		if (!step) return;
		var dayBtn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-day]') : null;
		if (!dayBtn) return;
		var curDt = parseYmd(dayBtn.getAttribute('data-cal-day'));
		if (!curDt) return;
		ev.preventDefault();
		var nextDt = new Date(curDt.getFullYear(), curDt.getMonth(), curDt.getDate() + step);
		var nextYmd = fmtYmd(nextDt);
		if (nextYmd > todayYmd) return;
		if (nextDt.getFullYear() !== state.viewYear || nextDt.getMonth() !== state.viewMonth) {
			state.viewYear = nextDt.getFullYear(); state.viewMonth = nextDt.getMonth();
			render();
		}
		var target = container.querySelector('[data-cal-day="' + nextYmd + '"]');
		if (target && !target.disabled && target.focus) target.focus();
	};

	container.addEventListener('click', onClick);
	container.addEventListener('pointerover', onPointerOver);
	container.addEventListener('change', onChange);
	container.addEventListener('keydown', onKeyDown);

	var destroy = function() {
		closeCalSelectMenus();
		container.removeEventListener('click', onClick);
		container.removeEventListener('pointerover', onPointerOver);
		container.removeEventListener('change', onChange);
		container.removeEventListener('keydown', onKeyDown);
		if (container._zoraCalDestroy === destroy) delete container._zoraCalDestroy;
	};
	container._zoraCalDestroy = destroy;

	render();
	return { render: render, destroy: destroy, getState: function() { return Object.assign({}, state); } };
}

/* ---------- 2. Interactive 24h Drag Time-Range Track ---------- */
function buildTimeTrackHtml(opts) {
	opts = opts || {};
	var en = isEn();
	var sMin = Math.min(1439, timeToMin(opts.start || '23:00', 23 * 60));
	var eMin = Math.min(1439, timeToMin(opts.stop || '07:00', 7 * 60));
	var startIdAttr = opts.startId ? (' id="' + esc(opts.startId) + '"') : '';
	var stopIdAttr = opts.stopId ? (' id="' + esc(opts.stopId) + '"') : '';
	var startAttr = opts.startAttr ? (' ' + opts.startAttr) : '';
	var stopAttr = opts.stopAttr ? (' ' + opts.stopAttr) : '';
	var presets = [
		{ s: '23:00', e: '07:00', zh: '深夜 23–07', en: 'Night 23–07' },
		{ s: '19:00', e: '21:30', zh: '晚间 19–21:30', en: 'Study 19–21:30' },
		{ s: '00:00', e: '23:59', zh: '全天', en: 'All Day' }
	];
	var sp = calcSpanMinutes(sMin, eMin);
	var badgeTxt = (sp.overnight ? (en ? 'Overnight · ' : '跨夜 · ') : (en ? 'Span ' : '共 ')) + fmtSpanDuration(sp.mins, en);
	var nowDt = new Date(), nowPct = ((nowDt.getHours() * 60 + nowDt.getMinutes()) / 1440 * 100).toFixed(2);
	return '<div class="zora-ttrack" data-ttrack="1">' +
		'<div class="zora-ttrack-head">' +
			'<div class="zora-ttrack-readout">' +
				'<div class="zora-ttrack-inputs">' +
					'<input type="text" inputmode="numeric" maxlength="5" class="zora-ttrack-val mono tabular"' + startIdAttr + startAttr + ' data-tt-start value="' + esc(minToTime(sMin, false)) + '" aria-label="' + esc(en ? 'Start time (HH:MM)' : '开始时间 (HH:MM)') + '">' +
					'<span class="zora-ttrack-sep" aria-hidden="true">&ndash;</span>' +
					'<input type="text" inputmode="numeric" maxlength="5" class="zora-ttrack-val mono tabular"' + stopIdAttr + stopAttr + ' data-tt-stop value="' + esc(minToTime(eMin, false)) + '" aria-label="' + esc(en ? 'End time (HH:MM)' : '结束时间 (HH:MM)') + '">' +
				'</div>' +
				'<span class="zora-ttrack-badge' + (sp.overnight ? ' is-night' : '') + '" data-tt-badge>' + esc(badgeTxt) + '</span>' +
			'</div>' +
			'<div class="zora-ttrack-presets">' + presets.map(function(p) {
				var on = (minToTime(sMin, false) === p.s && minToTime(eMin, false) === p.e);
				return '<button type="button" class="micro-pill zora-ttrack-preset' + (on ? ' is-active' : '') + '" data-tt-pre-s="' + p.s + '" data-tt-pre-e="' + p.e + '">' + esc(en ? p.en : p.zh) + '</button>';
			}).join('') + '</div>' +
		'</div>' +
		'<div class="zora-ttrack-rail-wrap">' +
			'<div class="zora-ttrack-rail" data-tt-rail>' +
				'<div class="zora-ttrack-fill" data-tt-fill-a></div>' +
				'<div class="zora-ttrack-fill" data-tt-fill-b hidden></div>' +
				'<span class="zora-ttrack-now" style="left:' + nowPct + '%;" title="' + esc((en ? 'Now ' : '当前 ') + pad2(nowDt.getHours()) + ':' + pad2(nowDt.getMinutes())) + '"></span>' +
				'<button type="button" class="zora-ttrack-handle is-start" data-tt-handle="start" aria-label="' + esc(en ? 'Drag start time' : '拖拽开始时间') + '"></button>' +
				'<button type="button" class="zora-ttrack-handle is-stop" data-tt-handle="stop" aria-label="' + esc(en ? 'Drag end time' : '拖拽结束时间') + '"></button>' +
			'</div>' +
			'<div class="zora-ttrack-ticks mono tabular"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>' +
		'</div>' +
	'</div>';
}

function bindTimeTrack(root, opts) {
	if (!root) return;
	opts = opts || {};
	var list = root.matches && root.matches('[data-ttrack]') ? [root] : Array.prototype.slice.call(root.querySelectorAll('[data-ttrack]'));
	list.forEach(function(el) {
		if (el.getAttribute('data-ttrack-bound') === '1') return;
		el.setAttribute('data-ttrack-bound', '1');
		var sInp = el.querySelector('[data-tt-start]'), eInp = el.querySelector('[data-tt-stop]');
		var rail = el.querySelector('[data-tt-rail]'), fillA = el.querySelector('[data-tt-fill-a]'), fillB = el.querySelector('[data-tt-fill-b]');
		var hStart = el.querySelector('[data-tt-handle="start"]'), hStop = el.querySelector('[data-tt-handle="stop"]'), badge = el.querySelector('[data-tt-badge]');
		if (!sInp || !eInp || !rail) return;

		var sMin = Math.min(1439, timeToMin(sInp.value, 23 * 60)), eMin = Math.min(1439, timeToMin(eInp.value, 7 * 60));
		var syncUi = function(emit) {
			var en = isEn();
			var sPct = (sMin / 1440) * 100, ePct = ((eMin >= 1439 ? 1440 : eMin) / 1440) * 100;
			if (hStart) hStart.style.left = sPct.toFixed(2) + '%';
			if (hStop) hStop.style.left = ePct.toFixed(2) + '%';
			var sp = calcSpanMinutes(sMin, eMin);
			if (fillA && fillB) {
				if (sp.overnight) {
					fillA.style.left = sPct.toFixed(2) + '%'; fillA.style.width = (100 - sPct).toFixed(2) + '%';
					fillB.hidden = false; fillB.style.left = '0%'; fillB.style.width = ePct.toFixed(2) + '%';
				} else {
					var lo = (sMin === eMin) ? 0 : sPct, hi = (sMin === eMin) ? 100 : ePct;
					fillA.style.left = lo.toFixed(2) + '%'; fillA.style.width = Math.max(0, hi - lo).toFixed(2) + '%';
					fillB.hidden = true;
				}
			}
			var sStr = minToTime(sMin, false), eStr = minToTime(eMin, false);
			if (sInp.value !== sStr) sInp.value = sStr;
			if (eInp.value !== eStr) eInp.value = eStr;
			if (badge) {
				badge.textContent = (sp.overnight ? (en ? 'Overnight · ' : '跨夜 · ') : (en ? 'Span ' : '共 ')) + fmtSpanDuration(sp.mins, en);
				badge.classList.toggle('is-night', sp.overnight);
			}
			el.querySelectorAll('[data-tt-pre-s]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-tt-pre-s') === sStr && b.getAttribute('data-tt-pre-e') === eStr);
			});
			if (emit) {
				sInp.dispatchEvent(new Event('input', { bubbles: true }));
				if (typeof opts.onChange === 'function') opts.onChange(sStr, eStr);
			}
		};

		var bindDrag = function(handle, which) {
			if (!handle) return;
			handle.addEventListener('pointerdown', function(ev) {
				ev.preventDefault();
				var pid = ev.pointerId;
				try { handle.setPointerCapture(pid); } catch (e) {}
				handle.classList.add('is-dragging');
				var applyClientX = function(cx) {
					var rect = rail.getBoundingClientRect();
					if (rect.width <= 0) return;
					var ratio = Math.max(0, Math.min(1, (cx - rect.left) / rect.width));
					var snapped = snapMinutes(ratio * 1440, 15);
					if (which === 'start') sMin = snapped >= 1440 ? 1425 : snapped;
					else eMin = snapped >= 1440 ? 1439 : snapped;
					syncUi(true);
				};
				applyClientX(ev.clientX);
				var onMove = function(me) { if (me.pointerId === pid) applyClientX(me.clientX); };
				var onUp = function(ue) {
					if (ue.pointerId !== pid) return;
					handle.classList.remove('is-dragging');
					try { handle.releasePointerCapture(pid); } catch (e) {}
					handle.removeEventListener('pointermove', onMove); handle.removeEventListener('pointerup', onUp); handle.removeEventListener('pointercancel', onUp);
				};
				handle.addEventListener('pointermove', onMove); handle.addEventListener('pointerup', onUp); handle.addEventListener('pointercancel', onUp);
			});
			handle.addEventListener('keydown', function(ev) {
				if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
				ev.preventDefault();
				var d = ev.key === 'ArrowRight' ? 15 : -15;
				if (which === 'start') sMin = Math.max(0, Math.min(1425, sMin + d));
				else {
					if (d < 0 && eMin === 1439) eMin = 1425;
					else eMin = Math.max(0, Math.min(1439, eMin + d));
				}
				syncUi(true);
			});
		};
		bindDrag(hStart, 'start'); bindDrag(hStop, 'stop');

		var commitText = function() {
			sMin = timeToMin(sInp.value, sMin);
			if (sMin >= 1440) sMin = 1425;
			eMin = Math.min(1439, timeToMin(eInp.value, eMin));
			syncUi(true);
		};
		sInp.addEventListener('blur', commitText); eInp.addEventListener('blur', commitText);
		sInp.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); commitText(); } });
		eInp.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); commitText(); } });

		el.querySelectorAll('[data-tt-pre-s]').forEach(function(b) {
			b.addEventListener('click', function() {
				sMin = timeToMin(b.getAttribute('data-tt-pre-s'), 23 * 60);
				eMin = timeToMin(b.getAttribute('data-tt-pre-e'), 7 * 60);
				syncUi(true);
			});
		});

		syncUi(false);
	});
}

/* ---------- 3. Logarithmic Tactile Slider (Bandwidth / Conntrack) ---------- */
function buildLogSliderHtml(opts) {
	opts = opts || {};
	var stops = Array.isArray(opts.stops) ? opts.stops.slice() : [0, 5, 10, 25, 50, 100, 300, 1000];
	var maxV = Math.max(Number(opts.max) || 0, stops[stops.length - 1] || 0);
	var fmtStopLbl = function(v) {
		if (v === 0) return L('不限', 'Unl');
		if (opts.unitShort === 'M' && v >= 1000) return (v % 1000 === 0 ? (v / 1000) : (v / 1000).toFixed(1)) + 'G';
		if (!opts.unitShort && v >= 1024) return (v >= 65535 ? '64k' : (Math.round(v / 1024) + 'k'));
		return v + (opts.unitShort || '');
	};
	var labels = Array.isArray(opts.labels) ? opts.labels.slice() : stops.map(fmtStopLbl);
	if (maxV > stops[stops.length - 1]) {
		stops.push(maxV);
		labels.push(fmtStopLbl(maxV));
	}
	var cur = Math.max(0, Math.min(maxV, Number(opts.value) || 0));
	var pct = valToSliderPct(cur, stops).toFixed(2);
	var unit = opts.unit ? (' ' + opts.unit) : '';
	var valDisp = cur === 0 ? L('不限', 'Unlimited') : (cur + unit);
	return '<div class="zora-lslider" data-lslider="1" data-ls-stops="' + esc(stops.join(',')) + '" data-ls-max="' + esc(String(maxV)) + '" data-ls-unit="' + esc(opts.unit || '') + '">' +
		'<div class="zora-lslider-head">' +
			'<span class="zora-lslider-lbl">' + esc(opts.label || '') + '</span>' +
			'<button type="button" class="zora-lslider-val mono tabular" data-ls-valbtn title="' + esc(L('点击手动输入精确数值', 'Click to type exact value')) + '">' + esc(valDisp) + '</button>' +
			'<input type="number" class="zora-input zora-lslider-edit mono tabular" id="' + esc(opts.inputId || '') + '" min="0" max="' + esc(String(maxV)) + '" step="1" value="' + esc(String(cur)) + '" hidden>' +
		'</div>' +
		'<div class="zora-lslider-rail" data-ls-rail>' +
			'<div class="zora-lslider-fill" data-ls-fill style="width:' + pct + '%;"></div>' +
			'<button type="button" class="zora-lslider-thumb" data-ls-thumb style="left:' + pct + '%;" role="slider" aria-valuemin="0" aria-valuemax="' + esc(String(maxV)) + '" aria-valuenow="' + esc(String(cur)) + '" aria-label="' + esc(opts.label || '') + '"></button>' +
		'</div>' +
		'<div class="zora-lslider-ticks mono tabular">' + stops.map(function(sv, idx) {
			return '<button type="button" class="zora-lslider-tick' + (cur === sv ? ' is-active' : '') + '" data-ls-tick="' + sv + '">' + esc(labels[idx] != null ? labels[idx] : String(sv)) + '</button>';
		}).join('') + '</div>' +
	'</div>';
}

function bindLogSliders(root, onChange) {
	if (!root) return;
	root.querySelectorAll('[data-lslider]').forEach(function(el) {
		if (el.getAttribute('data-lslider-bound') === '1') return;
		el.setAttribute('data-lslider-bound', '1');
		var stops = String(el.getAttribute('data-ls-stops') || '0,10,50,100,300,1000').split(',').map(Number);
		var maxV = Number(el.getAttribute('data-ls-max')) || stops[stops.length - 1];
		var unit = el.getAttribute('data-ls-unit') || '';
		var rail = el.querySelector('[data-ls-rail]'), fill = el.querySelector('[data-ls-fill]'), thumb = el.querySelector('[data-ls-thumb]');
		var valBtn = el.querySelector('[data-ls-valbtn]'), inp = el.querySelector('input[type="number"]');
		if (!rail || !inp) return;

		var applyVal = function(v, emit) {
			var nv = Math.max(0, Math.min(maxV, Math.round(Number(v) || 0)));
			inp.value = String(nv);
			var p = valToSliderPct(nv, stops).toFixed(2) + '%';
			if (fill) fill.style.width = p;
			if (thumb) { thumb.style.left = p; thumb.setAttribute('aria-valuenow', String(nv)); }
			if (valBtn) valBtn.textContent = nv === 0 ? L('不限', 'Unlimited') : (nv + (unit ? (' ' + unit) : ''));
			el.querySelectorAll('[data-ls-tick]').forEach(function(t) { t.classList.toggle('is-active', Number(t.getAttribute('data-ls-tick')) === nv); });
			if (emit) {
				inp.dispatchEvent(new Event('input', { bubbles: true }));
				if (typeof onChange === 'function') onChange(inp.id, nv);
			}
		};

		var scrub = function(ev) {
			ev.preventDefault();
			var pid = ev.pointerId;
			try { rail.setPointerCapture(pid); } catch (e) {}
			if (thumb) thumb.classList.add('is-dragging');
			var upd = function(cx) {
				var r = rail.getBoundingClientRect(); if (r.width <= 0) return;
				var pct = Math.max(0, Math.min(100, ((cx - r.left) / r.width) * 100));
				applyVal(sliderPctToVal(pct, stops), true);
			};
			upd(ev.clientX);
			var onM = function(me) { if (me.pointerId === pid) upd(me.clientX); };
			var onU = function(ue) {
				if (ue.pointerId !== pid) return;
				if (thumb) thumb.classList.remove('is-dragging');
				try { rail.releasePointerCapture(pid); } catch (e) {}
				rail.removeEventListener('pointermove', onM); rail.removeEventListener('pointerup', onU); rail.removeEventListener('pointercancel', onU);
			};
			rail.addEventListener('pointermove', onM); rail.addEventListener('pointerup', onU); rail.addEventListener('pointercancel', onU);
		};
		rail.addEventListener('pointerdown', scrub);

		if (thumb) thumb.addEventListener('keydown', function(ev) {
			var k = ev.key;
			if (k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'Home' && k !== 'End' && k !== 'PageUp' && k !== 'PageDown') return;
			ev.preventDefault();
			if (k === 'Home') { applyVal(stops[0], true); return; }
			if (k === 'End') { applyVal(stops[stops.length - 1], true); return; }
			var cur = Number(inp.value) || 0, idx = 0;
			for (var i = 0; i < stops.length; i++) if (stops[i] <= cur) idx = i;
			var delta = (k === 'PageUp') ? 2 : (k === 'PageDown' ? -2 : (k === 'ArrowRight' ? 1 : -1));
			var nextIdx = Math.max(0, Math.min(stops.length - 1, idx + delta));
			applyVal(stops[nextIdx], true);
		});

		el.querySelectorAll('[data-ls-tick]').forEach(function(tk) {
			tk.addEventListener('click', function() { applyVal(Number(tk.getAttribute('data-ls-tick')), true); });
		});

		var prevEditVal = inp.value;
		if (valBtn) valBtn.addEventListener('click', function() {
			prevEditVal = inp.value;
			valBtn.hidden = true; inp.hidden = false; inp.focus(); inp.select();
		});
		var cancelEdit = function() {
			inp.value = prevEditVal; inp.hidden = true; if (valBtn) { valBtn.hidden = false; valBtn.focus(); }
		};
		var closeEdit = function(returnFocus) {
			if (inp.hidden) return;
			applyVal(inp.value, true); inp.hidden = true;
			if (valBtn) { valBtn.hidden = false; if (returnFocus) valBtn.focus(); }
		};
		inp.addEventListener('blur', function() { closeEdit(false); });
		inp.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') { ev.preventDefault(); closeEdit(true); }
			else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelEdit(); }
		});
	});
}

/* ---------- 4. Tactile Pill Stepper ---------- */
function stepDecimals(step) {
	if (!isFinite(step) || step <= 0 || step >= 1) return 0;
	var s = String(step), expIdx = s.indexOf('e-');
	if (expIdx !== -1) {
		var mant = s.slice(0, expIdx), dot = mant.indexOf('.');
		var frac = dot !== -1 ? (mant.length - dot - 1) : 0;
		var exp = Number(s.slice(expIdx + 2)) || 0;
		return Math.min(10, frac + exp);
	}
	var parts = s.split('.');
	return parts[1] ? Math.min(10, parts[1].length) : 0;
}

function buildStepperHtml(opts) {
	opts = opts || {};
	var min = opts.min != null ? Number(opts.min) : 0;
	var max = opts.max != null ? Number(opts.max) : 100;
	var step = opts.step != null ? Number(opts.step) : 1;
	var val = opts.value != null ? opts.value : min;
	var idAttr = opts.id ? (' id="' + esc(opts.id) + '"') : '';
	return '<div class="zora-stepper" data-stepper="1" data-st-min="' + min + '" data-st-max="' + max + '" data-st-step="' + step + '">' +
		'<button type="button" class="zora-stepper-btn" data-st-dir="-1" aria-label="' + esc(L('减少', 'Decrease')) + '"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>' +
		'<input type="number" class="zora-stepper-inp mono tabular"' + idAttr + ' min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(String(val)) + '">' +
		'<button type="button" class="zora-stepper-btn" data-st-dir="1" aria-label="' + esc(L('增加', 'Increase')) + '"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg></button>' +
	'</div>';
}

function bindSteppers(root) {
	if (!root) return;
	root.querySelectorAll('[data-stepper]').forEach(function(el) {
		if (el.getAttribute('data-stepper-bound') === '1') return;
		el.setAttribute('data-stepper-bound', '1');
		var inp = el.querySelector('.zora-stepper-inp'); if (!inp) return;
		var min = Number(el.getAttribute('data-st-min')); if (!isFinite(min)) min = 0;
		var max = Number(el.getAttribute('data-st-max')); if (!isFinite(max)) max = 100;
		var step = Number(el.getAttribute('data-st-step')); if (!isFinite(step) || step <= 0) step = 1;
		var dec = stepDecimals(step);
		var clamp = function(n) {
			var v = Math.max(min, Math.min(max, n));
			return dec > 0 ? Number(v.toFixed(dec)) : Math.round(v);
		};
		var stepBy = function(dir) {
			var cur = Number(inp.value); if (!isFinite(cur)) cur = min;
			var nxt = clamp(cur + dir * step);
			if (String(nxt) !== String(inp.value)) {
				inp.value = String(nxt);
				inp.dispatchEvent(new Event('input', { bubbles: true }));
				inp.dispatchEvent(new Event('change', { bubbles: true }));
			}
		};
		el.querySelectorAll('[data-st-dir]').forEach(function(btn) {
			var dir = Number(btn.getAttribute('data-st-dir')) || 1;
			var holdTimer = 0, repTimer = 0;
			var stopHold = function() {
				clearTimeout(holdTimer); clearInterval(repTimer); holdTimer = 0; repTimer = 0;
				window.removeEventListener('blur', stopHold);
			};
			btn.addEventListener('pointerdown', function(ev) {
				if (ev.button && ev.button !== 0) return;
				ev.preventDefault(); stepBy(dir);
				stopHold();
				window.addEventListener('blur', stopHold);
				holdTimer = setTimeout(function() {
					if (!btn.isConnected) { stopHold(); return; }
					repTimer = setInterval(function() {
						if (!btn.isConnected) { stopHold(); return; }
						stepBy(dir);
					}, 75);
				}, 340);
			});
			btn.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); stepBy(dir); }
			});
			btn.addEventListener('pointerup', stopHold); btn.addEventListener('pointerleave', stopHold); btn.addEventListener('pointercancel', stopHold);
		});
	});
}

/* ---------- 5. FLIP Layout Animator ---------- */
function captureFlip(els) {
	var map = [];
	if (!els || dom.prefersReducedMotion()) return map;
	for (var i = 0; i < els.length; i++) {
		var el = els[i];
		if (!el || !el.isConnected) continue;
		var r = el.getBoundingClientRect();
		if (r.width > 0 || r.height > 0) map.push({ el: el, left: r.left, top: r.top });
	}
	return map;
}

function playFlip(map, durMs) {
	if (!Array.isArray(map) || !map.length || dom.prefersReducedMotion()) return;
	var dur = Number(durMs) || 300, moved = [];
	for (var i = 0; i < map.length; i++) {
		var item = map[i], el = item.el;
		if (!el || !el.isConnected) continue;
		var r = el.getBoundingClientRect();
		var dx = Math.round(item.left - r.left), dy = Math.round(item.top - r.top);
		if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
		el.style.transition = 'none';
		el.style.transform = 'translate3d(' + dx + 'px, ' + dy + 'px, 0)';
		moved.push(el);
	}
	if (!moved.length) return;
	void document.body.offsetWidth;
	requestAnimationFrame(function() {
		moved.forEach(function(el) {
			el.style.transition = 'transform ' + dur + 'ms var(--ease-drawer)';
			el.style.transform = '';
			var clear = function() { el.style.transition = ''; };
			el.addEventListener('transitionend', clear, { once: true });
			setTimeout(clear, dur + 60);
		});
	});
}

/* ---------- 6. Structural Skeleton HTML Templates ---------- */
function skeletonRowsHtml(count) {
	var n = Math.max(1, Math.min(10, Number(count) || 4)), rows = [];
	for (var i = 0; i < n; i++) {
		var w1 = 42 + ((i * 19) % 34), w2 = 22 + ((i * 13) % 20);
		rows.push('<div class="zora-skel-row"><span class="zora-skel-av"></span><div class="zora-skel-col"><span class="zora-skel-line" style="width:' + w1 + '%;"></span><span class="zora-skel-line is-sub" style="width:' + w2 + '%;"></span></div><span class="zora-skel-pill"></span></div>');
	}
	return '<div class="zora-skel-stack" aria-hidden="true">' + rows.join('') + '</div>';
}

function skeletonSettingsGridHtml() {
	var card = '<article class="bento-card zora-set-card"><div class="zora-skel-stack" aria-hidden="true">' +
		'<span class="zora-skel-line" style="width:36%;height:14px;"></span>' +
		'<span class="zora-skel-line is-sub" style="width:68%;"></span>' +
		'<div class="zora-skel-box"></div><div class="zora-skel-box is-sm"></div>' +
	'</div></article>';
	return '<div class="zora-settings-grid"><div class="zora-settings-stack">' + card + card + '</div><div class="zora-settings-stack">' + card + card + '</div></div>';
}

return baseclass.extend({
	fmtYmd: fmtYmd, parseYmd: parseYmd, buildMonthCells: buildMonthCells,
	timeToMin: timeToMin, minToTime: minToTime, snapMinutes: snapMinutes, calcSpanMinutes: calcSpanMinutes,
	valToSliderPct: valToSliderPct, sliderPctToVal: sliderPctToVal,
	mountRangeCalendar: mountRangeCalendar,
	buildTimeTrackHtml: buildTimeTrackHtml, bindTimeTrack: bindTimeTrack,
	buildLogSliderHtml: buildLogSliderHtml, bindLogSliders: bindLogSliders,
	buildStepperHtml: buildStepperHtml, bindSteppers: bindSteppers,
	captureFlip: captureFlip, playFlip: playFlip,
	skeletonRowsHtml: skeletonRowsHtml, skeletonSettingsGridHtml: skeletonSettingsGridHtml
});
