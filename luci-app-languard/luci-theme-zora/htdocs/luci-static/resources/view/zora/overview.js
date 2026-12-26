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

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var fmtRate = zrpc.fmtRate;
var fmtMbps = zrpc.fmtMbps;
var fmtUptime = zrpc.fmtUptime;
var fmtTime = zrpc.fmtTime;
var toast = zrpc.toast;
var SVG_LIVE_PLAY = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
var SVG_LIVE_PAUSE = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/></svg>';

function T(key, vars) {
	return zi18n.t(key, vars);
}

function isEn() {
	return zi18n.isEn();
}

function Ltxt(zh, en) {
	return zi18n.isEn() ? en : zh;
}

function clearTransientAnim(el, classes) {
	if (!el) return;
	if (el._zoraAnimStop) {
		el._zoraAnimStop();
		el._zoraAnimStop = null;
	}
	if (classes && classes.length) {
		for (var i = 0; i < classes.length; i++)
			el.classList.remove(classes[i]);
	}
}

function triggerTransientAnim(el, cls, allClasses, fallbackMs) {
	if (!el) return;
	var list = allClasses || (cls ? [cls] : []);
	clearTransientAnim(el, list);
	if (!cls) return;
	void el.offsetWidth;
	el.classList.add(cls);
	var done = false;
	var timer = 0;
	var onAnim = function(ev) {
		if (ev && ev.target !== el) return;
		finish();
	};
	var finish = function() {
		if (done) return;
		done = true;
		if (timer) {
			clearTimeout(timer);
			timer = 0;
		}
		el.removeEventListener('animationend', onAnim);
		el.removeEventListener('animationcancel', onAnim);
		if (el._zoraAnimStop === finish) el._zoraAnimStop = null;
		el.classList.remove(cls);
	};
	el._zoraAnimStop = finish;
	el.addEventListener('animationend', onAnim);
	el.addEventListener('animationcancel', onAnim);
	timer = setTimeout(finish, fallbackMs || 260);
}

var APP_NAME_OVERRIDES = {
	'GOOGLE-DEEPMIND': 'Google DeepMind',
	'ICLOUD': 'iCloud',
	'OPENAI': 'OpenAI',
	'GITHUB': 'GitHub',
	'YOUTUBE': 'YouTube',
	'TIKTOK': 'TikTok',
	'ONEDRIVE': 'OneDrive',
	'WHATSAPP': 'WhatsApp',
	'PLAYSTATION': 'PlayStation',
	'IOS': 'iOS',
	'IPAD': 'iPad',
	'IPHONE': 'iPhone',
	'MACOS': 'macOS'
};

var APP_WORD_OVERRIDES = {
	'DEEPMIND': 'DeepMind',
	'ICLOUD': 'iCloud',
	'OPENAI': 'OpenAI',
	'GITHUB': 'GitHub',
	'YOUTUBE': 'YouTube',
	'TIKTOK': 'TikTok',
	'ONEDRIVE': 'OneDrive',
	'WHATSAPP': 'WhatsApp',
	'PLAYSTATION': 'PlayStation',
	'IOS': 'iOS',
	'MACOS': 'macOS',
	'AI': 'AI',
	'TV': 'TV',
	'CDN': 'CDN',
	'DNS': 'DNS',
	'VPN': 'VPN',
	'API': 'API',
	'SSH': 'SSH',
	'NTP': 'NTP',
	'QUIC': 'QUIC',
	'HTTP': 'HTTP',
	'HTTPS': 'HTTPS',
	'P2P': 'P2P',
	'QQ': 'QQ',
	'AWS': 'AWS',
	'GCP': 'GCP',
	'IPTV': 'IPTV',
	'OS': 'OS',
	'IP': 'IP',
	'HD': 'HD',
	'UI': 'UI'
};

function formatAppName(raw) {
	var s = zrpc.stripEmoji(raw) || String(raw || '');
	if (!s) return s;
	if (/[^\x00-\x7F]/.test(s) || /[a-z]/.test(s) || !/[A-Z]/.test(s)) return s;
	if (APP_NAME_OVERRIDES[s]) return APP_NAME_OVERRIDES[s];
	if (APP_WORD_OVERRIDES[s]) return APP_WORD_OVERRIDES[s];
	return s.split(/[-_\s]+/).filter(Boolean).map(function(w) {
		if (APP_WORD_OVERRIDES[w]) return APP_WORD_OVERRIDES[w];
		return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
	}).join(' ');
}

function fmtBytesCompact(n) {
	n = Number(n) || 0;
	var u = ['B', 'K', 'M', 'G', 'T'];
	var i = 0;
	while (n >= 1024 && i < u.length - 1) {
		n /= 1024;
		i++;
	}
	return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + u[i];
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

function cancelTweensWithPrefix(store, prefix) {
	if (!store) return;
	var keys = Object.keys(store);
	for (var i = 0; i < keys.length; i++) {
		var k = keys[i];
		if (k.indexOf(prefix) === 0) {
			var prev = store[k];
			if (prev && prev.el) {
				var act = activeTweens.get(prev.el);
				if (act && act.store === store && act.key === k) {
					activeTweens.delete(prev.el);
				}
			}
			delete store[k];
		}
	}
	stopTweenLoopIfEmpty();
}

function cancelAllTweens(store) {
	if (!store) return;
	var keys = Object.keys(store);
	for (var i = 0; i < keys.length; i++) {
		var k = keys[i];
		var prev = store[k];
		if (prev && prev.el) {
			var act = activeTweens.get(prev.el);
			if (act && act.store === store && act.key === k) {
				activeTweens.delete(prev.el);
			}
		}
		delete store[k];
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

// Apple Screen-Time harmonious 6-color studio palette (Top 5 apps + muted Other)
var DA_PALETTE = ['#0A84FF', '#30B0C7', '#34C759', '#FF9F0A', '#AF52DE', '#8E8E93'];

function fmtMins(m) {
	m = Math.floor(Number(m) || 0);
	if (m <= 0) return T('da.less_1m');
	var h = Math.floor(m / 60);
	var rm = m % 60;
	if (h > 0 && rm > 0) return h + 'h ' + rm + 'm';
	if (h > 0) return h + 'h';
	return rm + 'm';
}

function fmtHHMM(ts) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var d = new Date(n * 1000);
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return p(d.getHours()) + ':' + p(d.getMinutes());
}

function fmtHHMMSS(ts) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var d = new Date(n * 1000);
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function isDomainHost(h) {
	if (!h || typeof h !== 'string') return false;
	var s = h.trim();
	if (!s || s.indexOf('.') < 0 || s.indexOf(':') >= 0) return false;
	return !/^\d{1,3}(\.\d{1,3}){3}$/.test(s);
}

var VALID_SORTS = {
	total_desc: 1, total_asc: 1, proxy_desc: 1, proxy_asc: 1,
	direct_desc: 1, direct_asc: 1, live_desc: 1
};

var SVG_CHEVRON_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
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
var SVG_SETTINGS_SM = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

function parseSchedule(sched, schedStr) {
	if (sched && typeof sched === 'object' && sched.start && (sched.stop || sched.end)) {
		var days = Array.isArray(sched.days) && sched.days.length
			? sched.days.map(Number).filter(function(n) { return n >= 1 && n <= 7; })
			: [1, 2, 3, 4, 5, 6, 7];
		days.sort(function(a, b) { return a - b; });
		return { start: String(sched.start), stop: String(sched.stop || sched.end), days: days };
	}
	var raw = String(schedStr || '').trim();
	if (!raw || raw.toLowerCase() === 'always') return null;
	var atIdx = raw.indexOf('@');
	var win = atIdx >= 0 ? raw.slice(0, atIdx) : raw;
	var dPart = atIdx >= 0 ? raw.slice(atIdx + 1) : '';
	var m = win.match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
	if (!m) return null;
	var ds = dPart
		? dPart.split(',').map(Number).filter(function(n) { return n >= 1 && n <= 7; })
		: [1, 2, 3, 4, 5, 6, 7];
	if (!ds.length) ds = [1, 2, 3, 4, 5, 6, 7];
	ds.sort(function(a, b) { return a - b; });
	return { start: m[1], stop: m[2], days: ds };
}

function fmtScheduleRange(schedObj) {
	if (!schedObj) return '';
	return schedObj.start + '–' + schedObj.stop;
}

function fmtScheduleDays(days) {
	if (!Array.isArray(days) || !days.length) return T('da.sched_daily');
	var key = days.join(',');
	if (key === '1,2,3,4,5,6,7') return T('da.sched_daily');
	if (key === '1,2,3,4,5') return T('da.sched_weekdays');
	if (key === '6,7') return T('da.sched_weekends');
	return days.map(function(d) { return T('da.day_' + d); }).join(' ');
}

function buildScheduleStr(start, stop, days) {
	var seen = {};
	var clean = [];
	(days || []).forEach(function(d) {
		var n = Number(d);
		if (n >= 1 && n <= 7 && !seen[n]) {
			seen[n] = true;
			clean.push(n);
		}
	});
	clean.sort(function(a, b) { return a - b; });
	return start + '-' + stop + '@' + clean.join(',');
}

function copyText(txt, label) {
	if (!txt) return;
	var okMsg = T('common.copy_item', { name: label || txt });
	var fallback = function() {
		try {
			var ta = document.createElement('textarea');
			ta.value = txt;
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.select();
			document.execCommand('copy');
			document.body.removeChild(ta);
			zrpc.toast(okMsg, 'ok');
		} catch (e) {
			zrpc.toast(Ltxt('复制失败，请手动选中复制', 'Copy failed, please copy manually'), 'warn');
		}
	};
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(txt).then(function() {
			zrpc.toast(okMsg, 'ok');
		}).catch(fallback);
	} else {
		fallback();
	}
}

function dismissDynamicOverlay(el) {
	if (!el || el.getAttribute('data-zora-closing') === '1') return;
	el.setAttribute('data-zora-closing', '1');
	el.removeAttribute('id');
	el.classList.remove('is-open');
	setTimeout(function() {
		if (el.parentNode) el.parentNode.removeChild(el);
	}, 180);
}

function positionAnchoredPopover(pop, anchor, fallbackW, fallbackH) {
	if (window.innerWidth <= 760 || !anchor) {
		pop.style.setProperty('--zora-pop-origin', 'bottom center');
		return;
	}
	var r = anchor.getBoundingClientRect();
	var popW = pop.offsetWidth || Math.min(fallbackW || 340, window.innerWidth - 24);
	var popH = pop.offsetHeight || (fallbackH || 320);
	var left = Math.min(window.innerWidth - popW - 12, Math.max(12, r.right - popW));
	var top = r.bottom + 8;
	var originY = 'top';
	if (top + popH > window.innerHeight - 12) {
		var aboveTop = r.top - popH - 8;
		if (aboveTop >= 12) {
			top = aboveTop;
			originY = 'bottom';
		} else {
			top = Math.max(12, window.innerHeight - popH - 12);
			if ((top + popH / 2) < (r.top + r.height / 2)) originY = 'bottom';
		}
	}
	pop.style.left = Math.round(left) + 'px';
	pop.style.top = Math.round(top) + 'px';
	var anchorCx = r.left + r.width / 2;
	var relX = anchorCx - left;
	var originX = relX < popW * 0.38 ? 'left' : (relX > popW * 0.62 ? 'right' : 'center');
	pop.style.setProperty('--zora-pop-origin', originY + ' ' + originX);
}

function fmtOrbHwInfo(gw) {
	gw = gw || {};
	var cpuRaw = String(gw.cpu_model || '').trim();
	var cpuShort = cpuRaw
		.replace(/\(R\)|\(TM\)|®|™/gi, '')
		.replace(/\b(Intel|AMD|GenuineIntel|AuthenticAMD|CPU|Processor)\b/gi, '')
		.replace(/@.*$/, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (cpuShort.length > 18) cpuShort = cpuShort.split(' ').slice(0, 2).join(' ');
	var chip = cpuShort || gw.arch || gw.model || '';
	var cores = gw.cpu_cores ? (gw.cpu_cores + 'C') : '';
	var osVer = String(gw.openwrt_ver || '').replace(/\s+r\d+[-a-z0-9]*/i, '').replace(/\s+Compiled\s+by\b.*$/i, '').trim();
	var kernM = String(gw.kernel || '').match(/^\d+\.\d+/);
	var kern = kernM ? ('Linux ' + kernM[0]) : (gw.kernel ? ('Linux ' + gw.kernel) : '');
	var line = [chip, cores, osVer, kern].filter(Boolean).join(' · ');
	var title = [gw.model, gw.cpu_model, gw.arch, gw.openwrt_ver, gw.kernel ? ('Linux ' + gw.kernel) : ''].filter(Boolean).join(' · ');
	return { line: line, title: title };
}

function parseRoute(rawHash) {
	var h = String(rawHash || '').replace(/^#/, '');
	if (!h || h === 'dashboard' || h === 'overview')
		return { surface: 'dashboard', edit: false, section: 'appearance' };
	if (h === 'edit')
		return { surface: 'dashboard', edit: true, section: 'appearance' };
	if (h === 'settings')
		return { surface: 'settings', edit: false, section: 'appearance' };
	if (h.indexOf('settings:') === 0)
		return { surface: 'settings', edit: false, section: zsettings.normalizeSection(h.slice(9)) };
	// Legacy hash fallbacks mapped smoothly into Zora Settings sections
	if (h === 'guard' || h === 'ips' || h === 'logs')
		return { surface: 'settings', edit: false, section: 'guard' };
	if (h === 'feeds')
		return { surface: 'settings', edit: false, section: 'feeds' };
	if (h === 'qos' || h === 'tags' || h === 'apps')
		return { surface: 'settings', edit: false, section: 'qos' };
	if (h === 'wg')
		return { surface: 'settings', edit: false, section: 'wg' };
	if (h === 'system')
		return { surface: 'settings', edit: false, section: 'system' };
	return { surface: 'dashboard', edit: false, section: 'appearance' };
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		var route = parseRoute(window.location.hash);
		this.surface = route.surface;
		this.editMode = route.edit;
		this.settingsSection = route.section;
		this.pollSec = zrpc.getPollIntervalSec();
		this.pollTick = 0;
		this.livePaused = false;
		this.layout = zrpc.loadBentoLayout();
		this.bentoLayout = this.layout;

		this.trafficRange = 'today';
		this.customStart = '';
		this.customEnd = '';
		this._trafficReqSeq = 0;
		this._slowReqSeq = 0;
		this._appsReqSeq = 0;
		this._trendDrawerSeq = 0;
		this._fastInFlight = false;
		this._fastPromise = null;
		this._slowInFlight = false;
		this._slowPromise = null;
		this._queuedSlowRefresh = false;
		this._queuedSlowPromise = null;
		this.clientsFilter = 'all';
		this.clientsSort = 'total_desc';
		this.clientsQuery = '';
		this.clientsSearchOpen = false;
		this.trendMode = '4way';
		this.trendSelectedIdx = null;
		this._trendState = null;
		this.trendDrawerIdx = null;
		this.trendDrawerSort = 'total';
		this._trendDrawerData = null;
		this.appsRange = 'today';
		this.appsViewMode = 'app';
		this._inspStack = [];
		this.activeDrawerIp = null;
		this.activeDrawerMac = null;
		this._inspTab = 'overview';
		this._inspAppTab = 'devices';
		this._inspDevAppSchedOpen = false;
		this._inspAppsRange = 'today';
		this._inspAppsMetric = 'bytes';
		this._inspAppsToken = 0;
		this._inspEpToken = 0;
		this._tweens = {};
		this._cardObserver = null;
		this._uptimeBaseSec = null;
		this._uptimeSyncedAt = 0;
		this._uptimeTimer = null;

		this.dash = {};
		this.trafficClients = {};
		this.trafficTrend = {};
		this.health = {};
		this.selfcheck = {};
		this.devInv = [];
		this.devInvByMac = {};
		this.devInvByIp = {};
		this.appStats = {};
		this.qosRules = [];
		this.logEntries = [];
		this.ingressRadar = {};
		this.eventsTab = null;
		this._eventsTabPicked = false;
		this.tagData = {};
		this.flowsData = {};
		this.capabilities = {};
		this.appList = [];
		this.updateInfo = null;
		this._updateCheckScheduled = false;
		this._wallpaperLoaded = false;
		this.zwidgets = zwidgets.create(this);
		this.zlivechart = zlivechart.create(this);
		this.zproxymap = zproxymap.create(this);
		this.zdevtimeline = zdevtimeline.create(this);
		this.lastSlowFetch = 0;
		this.dashboardLoaded = false;
		this._needSlowRefetch = false;

		var self = this;
		if (this.surface === 'settings') {
			return safeCall(zrpc.hydrateRemotePrefs()).then(function(remotePrefs) {
				self.applyRemotePrefs(remotePrefs);
				return [];
			});
		}

		this.dashboardLoaded = true;
		var prevVisible = {};
		this.layout.forEach(function(w) { prevVisible[w.id] = w.visible !== false; });

		return safeCall(zrpc.hydrateRemotePrefs()).then(function(remotePrefs) {
			self.applyRemotePrefs(remotePrefs, prevVisible);
			self._needSlowRefetch = false;
			return self.fetchAllDashboardData(true);
		});
	},

	applyRemotePrefs: function(remotePrefs, prevVisible) {
		if (!remotePrefs || typeof remotePrefs !== 'object')
			remotePrefs = {};

		if (remotePrefs.lang === 'auto' || remotePrefs.lang === 'zh' || remotePrefs.lang === 'en') {
			var hasLocalLang = false;
			try { hasLocalLang = !!localStorage.getItem(zi18n.STORAGE_KEY); } catch (e) {}
			if (!hasLocalLang) {
				if (remotePrefs.lang === 'auto') {
					zi18n.setLang('auto');
				} else if (zi18n.getLangPref() !== remotePrefs.lang || zi18n.getLang() !== remotePrefs.lang) {
					zi18n.setLang(remotePrefs.lang);
				}
			}
		}

		if (remotePrefs.wallpaper === 'bing' || remotePrefs.wallpaper === 'solid' || remotePrefs.wallpaper === 'custom') {
			var hasLocalWp = false;
			try { hasLocalWp = !!localStorage.getItem('zora_wallpaper'); } catch (e) {}
			if (!hasLocalWp) {
				zrpc.setWallpaperMode(remotePrefs.wallpaper, true);
			}
		}
		if (typeof remotePrefs.wallpaper_url === 'string' && typeof zrpc.setCustomWallpaperUrl === 'function') {
			var hasLocalWpUrl = false;
			try { hasLocalWpUrl = !!localStorage.getItem('zora_wallpaper_url'); } catch (e) {}
			if (!hasLocalWpUrl && remotePrefs.wallpaper_url) {
				zrpc.setCustomWallpaperUrl(remotePrefs.wallpaper_url, true);
			}
		}

		var pSec = Number(remotePrefs.poll_sec);
		if (pSec === 1 || pSec === 2 || pSec === 5) {
			this.pollSec = zrpc.setPollIntervalSec(pSec, true);
		}
		if (remotePrefs.sort && VALID_SORTS[remotePrefs.sort]) {
			this.clientsSort = remotePrefs.sort;
		}
		if (remotePrefs.trend_mode === '4way' || remotePrefs.trend_mode === 'direct') {
			this.trendMode = remotePrefs.trend_mode;
		}

		if (Array.isArray(remotePrefs.bento) && remotePrefs.bento.length) {
			var isPreV5 = zrpc.isPreV5Bento(remotePrefs.bento);
			var norm = isPreV5 ? zrpc.migratePreV5Bento(remotePrefs.bento) : zrpc.normalizeBentoLayout(remotePrefs.bento);
			zrpc.saveBentoLayout(norm, !isPreV5);
			this.layout = norm;
			this.bentoLayout = norm;

			if (prevVisible) {
				for (var i = 0; i < norm.length; i++) {
					if (norm[i].visible !== false && !prevVisible[norm[i].id]) {
						this._needSlowRefetch = true;
						break;
					}
				}
			}

			var gridEl = this.gridEl || document.getElementById('zora-bento-grid');
			if (gridEl) {
				this.rebuildBentoGrid();
				this.updateAllWidgets(true);
				if (this._needSlowRefetch && this.surface === 'dashboard') {
					var self = this;
					this._needSlowRefetch = false;
					this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}
			}
		} else {
			var hasLocal = false;
			try { hasLocal = !!localStorage.getItem(zrpc.BENTO_STORAGE_KEY); } catch (e) {}
			if (hasLocal) {
				zrpc.syncRemotePrefs({
					bento: this.layout,
					poll_sec: this.pollSec,
					sort: this.clientsSort,
					trend_mode: this.trendMode
				});
			}
		}
	},

	isWidgetVisible: function(id) {
		for (var i = 0; i < this.layout.length; i++) {
			if (this.layout[i].id === id) return this.layout[i].visible !== false;
		}
		return false;
	},

	getWidgetCfg: function(id) {
		for (var i = 0; i < this.layout.length; i++) {
			if (this.layout[i].id === id) return this.layout[i];
		}
		return null;
	},

	fetchFastTraffic: function() {
		var self = this;
		if (this._fastPromise)
			return this._fastPromise;

		var cs = (this.trafficRange === 'custom') ? (this.customStart || '') : '';
		var ce = (this.trafficRange === 'custom') ? (this.customEnd || '') : '';
		var reqSeq = ++this._trafficReqSeq;
		this._fastInFlight = true;

		this._fastPromise = safeCall(zrpc.callTrafficLive(this.trafficRange, '', cs, ce)).then(function(res) {
			self._fastInFlight = false;
			self._fastPromise = null;
			if (reqSeq === self._trafficReqSeq) {
				self.trafficClients = res || {};
				self.trafficTrend = self.trafficClients;
				if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') {
					self.zlivechart.ingestTraffic(self.trafficClients);
				}
			}
			return true;
		}, function(err) {
			self._fastInFlight = false;
			self._fastPromise = null;
			throw err;
		});

		return this._fastPromise;
	},

	fetchSlowDashboard: function(forceSlow) {
		var self = this;
		if (this._slowPromise) {
			if (forceSlow) {
				this._queuedSlowRefresh = true;
				if (!this._queuedSlowPromise) {
					this._queuedSlowPromise = this._slowPromise.then(function() {
						self._queuedSlowPromise = null;
						if (self._queuedSlowRefresh) {
							self._queuedSlowRefresh = false;
							return self.fetchSlowDashboard(true);
						}
						return false;
					}, function() {
						self._queuedSlowPromise = null;
						if (self._queuedSlowRefresh) {
							self._queuedSlowRefresh = false;
							return self.fetchSlowDashboard(true);
						}
						return false;
					});
				}
				return this._queuedSlowPromise;
			}
			return this._slowPromise;
		}

		var now = Date.now();
		this.lastSlowFetch = now;
		var slowSeq = ++this._slowReqSeq;
		this._slowInFlight = true;

		var jobs = [];
		var dashIdx = -1, healthIdx = -1, invIdx = -1;
		var appsIdx = -1, qosListIdx = -1, logsIdx = -1, tagIdx = -1;
		var snapIdx = -1, snapWants = [];

		dashIdx = jobs.length;
		jobs.push(safeCall(zrpc.callDashboard()));
		healthIdx = jobs.length;
		jobs.push(safeCall(zrpc.callSysHealth()));
		invIdx = jobs.length;
		jobs.push(safeCall(zrpc.callList('0')));

		var modIds = ['wan_pulse', 'autodirect', 'live_flows', 'dns_radar', 'groups_curfew', 'proxy_map', 'device_timeline'];
		modIds.forEach(function(mid) {
			if (self.isWidgetVisible(mid)) {
				if (mid === 'live_flows' && self.zwidgets && self.zwidgets.flowsFrozen) return;
				snapWants.push(mid);
			}
		});
		if (this.isWidgetVisible('proxy_map')) {
			snapWants.push('proxy_ledger');
		}
		if (this.isWidgetVisible('events')) {
			snapWants.push('ingress_radar');
			logsIdx = jobs.length;
			jobs.push(safeCall(zrpc.callLogList('50')));
		}

		snapIdx = jobs.length;
		if (snapWants.length > 0) {
			jobs.push(safeCall(zrpc.callModulesSnapshot(snapWants.join(','))));
		} else {
			jobs.push(safeCall(zrpc.callCapabilities()));
		}

		if (this.isWidgetVisible('apps')) {
			appsIdx = jobs.length;
			jobs.push(safeCall(zrpc.callAppStats(this.appsRange)));
			qosListIdx = jobs.length;
			jobs.push(safeCall(zrpc.callQosList()));
		}
		if (this.isWidgetVisible('qos')) {
			tagIdx = jobs.length;
			jobs.push(safeCall(zrpc.callTagView()));
		}

		this._slowPromise = Promise.all(jobs).then(function(res) {
			self._slowInFlight = false;
			self._slowPromise = null;
			if (slowSeq === self._slowReqSeq) {
				self.selfcheck = {};
				if (dashIdx >= 0) self.dash = res[dashIdx] || {};
				if (healthIdx >= 0) {
					self.health = res[healthIdx] || {};
					var hGw = self.health.gateway || {};
					var hSys = self.health.system || {};
					var freshUp = (hGw.uptime_s != null) ? hGw.uptime_s : ((hSys.uptime_s != null) ? hSys.uptime_s : (self.dash && self.dash.uptime_s));
					if (freshUp != null) self.syncUptimeClock(freshUp);
				}
				if (invIdx >= 0) {
					self.devInv = (res[invIdx] && res[invIdx].devices) || [];
					self.rebuildDevInvIndex();
				}
				if (snapIdx >= 0) {
					var snapRes = res[snapIdx] || {};
					if (snapWants.length > 0) {
						self.capabilities = snapRes.capabilities || {};
						if (self.zwidgets && snapRes.modules) self.zwidgets.ingestSnapshot(snapRes);
						if (self.zproxymap && snapRes.modules && snapRes.modules.proxy_map) self.zproxymap.ingest(snapRes.modules.proxy_map);
						if (self.zproxymap && snapRes.modules && snapRes.modules.proxy_ledger) self.zproxymap.ingestLedger(snapRes.modules.proxy_ledger);
						if (self.zdevtimeline && snapRes.modules && snapRes.modules.device_timeline) self.zdevtimeline.ingest(snapRes.modules.device_timeline);
						if (snapRes.modules && snapRes.modules.ingress_radar) self.ingressRadar = snapRes.modules.ingress_radar;
					} else {
						self.capabilities = snapRes;
					}
				}
				if (appsIdx >= 0) self.appStats = res[appsIdx] || {};
				if (qosListIdx >= 0) self.qosRules = (res[qosListIdx] && res[qosListIdx].rules) || [];
				if (logsIdx >= 0) self.logEntries = (res[logsIdx] && res[logsIdx].entries) || [];
				if (tagIdx >= 0) self.tagData = res[tagIdx] || {};
			}
			return true;
		}, function(err) {
			self._slowInFlight = false;
			self._slowPromise = null;
			throw err;
		});

		return this._slowPromise;
	},

	fetchAllDashboardData: function(forceSlow) {
		if (forceSlow) {
			return Promise.all([
				this.fetchFastTraffic(),
				this.fetchSlowDashboard(true)
			]).then(function() {
				return { didSlow: true };
			});
		}

		var now = Date.now();
		var needSlow = (now - this.lastSlowFetch >= 10000);
		var isHistorical = (this.trafficRange === 'yesterday' || this.trafficRange === 'custom');

		if (needSlow && !this._slowInFlight) {
			var slowJob = this.fetchSlowDashboard(false).catch(function() { return false; });
			if (isHistorical || this._fastInFlight) {
				return slowJob.then(function(updated) {
					return updated ? { didSlow: true } : { didSlow: false, skipped: true };
				});
			}
			return Promise.all([
				this.fetchFastTraffic(),
				slowJob
			]).then(function(res) {
				return { didSlow: !!res[1] };
			});
		}

		if (isHistorical || this._fastInFlight) {
			return Promise.resolve({ didSlow: false, skipped: true });
		}

		return this.fetchFastTraffic().then(function() {
			return { didSlow: false };
		});
	},

	render: function() {
		var self = this;
		var root = E('div', { 'class': 'zora-overview-root' });
		this.rootEl = root;

		this.dashWrapEl = E('div', { 'id': 'zora-surface-dashboard', 'class': 'dashboard-stack' });
		this.editToolbarEl = E('div', { 'id': 'zora-edit-toolbar', 'class': 'bento-edit-toolbar', 'hidden': 'hidden' });
		this.gridEl = E('div', { 'id': 'zora-bento-grid', 'class': 'bento-grid' });
		this.dashWrapEl.appendChild(this.editToolbarEl);
		this.dashWrapEl.appendChild(this.gridEl);

		this.settingsWrapEl = E('div', { 'id': 'zora-surface-settings', 'hidden': 'hidden' });
		this.settingsCtrl = zsettings.create({
			section: this.settingsSection,
			onBack: function() { self.switchSurface('dashboard', false); },
			onSectionChange: function(sec) {
				self.settingsSection = sec;
				self.syncUrlHash();
			},
			onPollChange: function(sec) {
				self.pollSec = sec;
				self.pollTick = 0;
				self.updateClientsHeader();
				self.updateOrbCard();
			},
			onResetBento: function() {
				self.layout = zrpc.resetBentoLayout();
				self.bentoLayout = self.layout;
				if (self.surface === 'dashboard') {
					self.rebuildBentoGrid();
					self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
				}
			}
		});

		root.appendChild(this.dashWrapEl);
		root.appendChild(this.settingsWrapEl);

		this.buildEditToolbar();
		this.rebuildBentoGrid();
		this.mountDeviceDrawer();
		this.mountTrendDrawer();
		this.mountWidgetDrawer();
		if (this.zwidgets) this.zwidgets.mountOverlays();
		if (this.zproxymap) this.zproxymap.mountOverlays();
		this.bindEvents();

		this.switchSurface(this.surface, this.editMode, this.settingsSection, true);
		if (this.surface === 'dashboard') {
			this.updateAllWidgets(true);
			if (this._needSlowRefetch) {
				this._needSlowRefetch = false;
				this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			}
		}

		if (!this._pollAdded) {
			this._pollAdded = true;
			this._pollFn = function() {
				if (self.surface !== 'dashboard' || self.livePaused || document.hidden)
					return Promise.resolve();
				self.pollTick = (self.pollTick + 1) % Math.max(1, self.pollSec);
				if (self.pollTick !== 0)
					return Promise.resolve();
				return self.fetchAllDashboardData(false).then(function(meta) {
					if (meta && meta.skipped) return;
					self.updateAllWidgets(meta ? meta.didSlow : false);
				});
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
					var fv = document.getElementById('zora-footer-ver');
					if (fv) fv.textContent = 'Zora v' + res.current;
					if (window.ZoraShell && window.ZoraShell.syncUpdateBadge) {
						window.ZoraShell.syncUpdateBadge(res);
					}
					if (self.surface === 'dashboard' && self.isWidgetVisible('orb')) {
						self.updateOrbCard();
					}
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

	byId: function(id) {
		return (this.rootEl && this.rootEl.querySelector('[id="' + id + '"]')) || document.getElementById(id);
	},

	syncUrlHash: function(usePush) {
		var h = '';
		if (this.surface === 'settings') {
			h = (this.settingsSection && this.settingsSection !== 'appearance')
				? ('#settings:' + this.settingsSection)
				: '#settings';
		} else if (this.editMode) {
			h = '#edit';
		}
		var targetUrl = L.url('admin/zora') + h;
		try {
			if (usePush && window.location.hash !== h)
				history.pushState(null, '', targetUrl);
			else
				history.replaceState(null, '', targetUrl);
		} catch (e) {}
		window.dispatchEvent(new CustomEvent('zora:subview-changed', {
			detail: { sub: this.surface, section: this.settingsSection, edit: this.editMode }
		}));
	},

	switchSurface: function(surface, editMode, section, silent) {
		var nextSurf = (surface === 'settings') ? 'settings' : 'dashboard';
		var surfaceChanged = (this.surface !== nextSurf);
		this.surface = nextSurf;
		if (typeof editMode === 'boolean') this.editMode = (nextSurf === 'dashboard') ? editMode : false;
		if (section) this.settingsSection = zsettings.normalizeSection(section);

		this.dashWrapEl.hidden = (nextSurf !== 'dashboard');
		this.settingsWrapEl.hidden = (nextSurf !== 'settings');
		if (surfaceChanged) {
			var activeWrap = (nextSurf === 'settings') ? this.settingsWrapEl : this.dashWrapEl;
			var inactiveWrap = (nextSurf === 'settings') ? this.dashWrapEl : this.settingsWrapEl;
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
				var self = this;
				this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			} else {
				this.updateAllWidgets(true);
				if (Date.now() - this.lastSlowFetch >= 10000) {
					var self2 = this;
					this.fetchAllDashboardData(true).then(function() { self2.updateAllWidgets(true); });
				}
			}
		}

		if (!silent) this.syncUrlHash(surfaceChanged);
		window.dispatchEvent(new CustomEvent('zora:bento-edit-state', {
			detail: { editing: this.editMode, surface: this.surface }
		}));
	},

	/* ======================================================================
	   BENTO EDIT MODE, TOOLBAR, DRAG-AND-DROP & CORNER RESIZE HANDLE
	   ====================================================================== */
	buildEditToolbar: function() {
		var self = this;
		this.editToolbarEl.innerHTML =
			'<div class="bento-edit-tb-left">' +
				'<span class="bento-edit-spark">' + SVG_BENTO_GRID + '</span>' +
				'<div>' +
					'<div class="bento-edit-tb-title">' + esc(T('studio.editing_title')) + '</div>' +
					'<div class="bento-edit-tb-sub">' + esc(T('studio.editing_sub')) + '</div>' +
				'</div>' +
			'</div>' +
			'<div class="bento-edit-tb-actions">' +
				'<button type="button" class="btn-tactile" id="zora-bento-add-btn">+ ' + esc(Ltxt('添加模块', 'Add Widget')) + '</button>' +
				'<button type="button" class="btn-ghost" id="zora-bento-reset-btn">' + esc(T('studio.reset_layout')) + '</button>' +
				'<button type="button" class="btn-tactile is-primary" id="zora-bento-done-btn">' + esc(T('studio.done_editing')) + '</button>' +
			'</div>';

		this.editToolbarEl.querySelector('#zora-bento-add-btn').addEventListener('click', function() {
			self.openWidgetDrawer();
		});
		this.editToolbarEl.querySelector('#zora-bento-reset-btn').addEventListener('click', function() {
			self.layout = zrpc.resetBentoLayout();
			self.bentoLayout = self.layout;
			self.rebuildBentoGrid();
			self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
			toast(Ltxt('已恢复默认 12 列平衡布局', 'Default layout restored'), 'ok');
		});
		this.editToolbarEl.querySelector('#zora-bento-done-btn').addEventListener('click', function() {
			zrpc.saveBentoLayout(self.layout);
			self.setEditMode(false);
			toast(Ltxt('Bento 布局已保存', 'Bento layout saved'), 'ok');
		});
	},

	setEditMode: function(on, silent) {
		this.editMode = !!on && (this.surface === 'dashboard');
		if (this.editToolbarEl) this.editToolbarEl.hidden = !this.editMode;
		if (this.gridEl) this.gridEl.classList.toggle('is-editing', this.editMode);

		var self = this;
		if (this.gridEl) {
			this.gridEl.querySelectorAll('.bento-card[data-widget-id]').forEach(function(card) {
				card.setAttribute('draggable', self.editMode ? 'true' : 'false');
			});
		}

		if (!silent) {
			this.syncUrlHash();
			window.dispatchEvent(new CustomEvent('zora:bento-edit-state', {
				detail: { editing: this.editMode, surface: this.surface }
			}));
		}
	},

	disconnectCardObserver: function() {
		if (this._cardObserver) {
			try { this._cardObserver.disconnect(); } catch (e) {}
			this._cardObserver = null;
		}
	},

	setupCardObserver: function() {
		this.disconnectCardObserver();
		if (typeof IntersectionObserver !== 'function') return;
		this._cardObserver = new IntersectionObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var entry = entries[i];
				var card = entry.target;
				var wasInView = card._zoraInView;
				var nowInView = !!entry.isIntersecting;
				card._zoraInView = nowInView;
				card.classList.toggle('is-in-view', nowInView);
				if (nowInView && wasInView !== true) {
					try {
						card.dispatchEvent(new CustomEvent('zora:in-view'));
					} catch (e) {}
				}
			}
		}, { rootMargin: '80px 0px', threshold: 0.01 });
	},

	rebuildBentoGrid: function() {
		var self = this;
		cancelAllTweens(this._tweens);
		this.setupCardObserver();
		this.gridEl.innerHTML = '';
		this.cardEls = {};

		var metaMap = {};
		zrpc.getWidgetCatalog().forEach(function(w) { metaMap[w.id] = w; });

		this.layout.forEach(function(cfg) {
			if (cfg.visible === false) return;
			var meta = metaMap[cfg.id];
			if (!meta) return;

			var card = E('article', {
				'class': 'bento-card bento-w-' + cfg.w + ' bento-h-' + cfg.h + ' bento-widget-' + cfg.id,
				'data-widget-id': cfg.id,
				'data-w': String(cfg.w),
				'data-h': String(cfg.h),
				'draggable': self.editMode ? 'true' : 'false'
			});

			card.appendChild(self.buildEditStrip(cfg, meta));
			card.appendChild(self.buildWidgetShell(cfg, meta));
			card.appendChild(self.buildResizeHandle(cfg, card));

			self.bindCardDragEvents(card, cfg.id);
			self.cardEls[cfg.id] = card;
			self.gridEl.appendChild(card);

			if (self._cardObserver) {
				card._zoraObserved = true;
				self._cardObserver.observe(card);
			} else {
				card._zoraInView = true;
				card.classList.add('is-in-view');
			}
		});
	},

	buildEditStrip: function(cfg, meta) {
		var self = this;
		var strip = E('div', { 'class': 'bento-edit-strip' });

		var gripEl = E('span', { 'class': 'bento-drag-grip', 'title': Ltxt('拖拽交换卡片顺序', 'Drag to reorder'), 'aria-hidden': 'true' });
		gripEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
		var left = E('div', { 'class': 'bento-edit-strip-left' }, [
			gripEl,
			E('span', { 'class': 'bento-edit-name' }, meta.title)
		]);

		var wGroup = E('div', { 'class': 'bento-pill-group' }, [
			{ w: 4, lbl: '1/3' },
			{ w: 6, lbl: '1/2' },
			{ w: 8, lbl: '2/3' },
			{ w: 12, lbl: Ltxt('通栏', 'Full') }
		].map(function(opt) {
			return E('button', {
				'type': 'button',
				'class': 'bento-edit-pill' + (cfg.w === opt.w ? ' is-active' : ''),
				'data-set-w': String(opt.w),
				'click': function(ev) {
					ev.stopPropagation();
					self.updateCardSize(cfg.id, opt.w, cfg.h, true);
				}
			}, opt.lbl);
		}));

		var hGroup = E('div', { 'class': 'bento-pill-group' }, [1, 2, 3].map(function(hv) {
			return E('button', {
				'type': 'button',
				'class': 'bento-edit-pill' + (cfg.h === hv ? ' is-active' : ''),
				'data-set-h': String(hv),
				'click': function(ev) {
					ev.stopPropagation();
					self.updateCardSize(cfg.id, cfg.w, hv, true);
				}
			}, hv + 'x');
		}));

		var upBtn = E('button', {
			'type': 'button',
			'class': 'bento-edit-pill',
			'title': Ltxt('上移', 'Move up'),
			'aria-label': Ltxt('上移', 'Move up'),
			'click': function(ev) { ev.stopPropagation(); self.moveWidget(cfg.id, -1); }
		});
		upBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';

		var dnBtn = E('button', {
			'type': 'button',
			'class': 'bento-edit-pill',
			'title': Ltxt('下移', 'Move down'),
			'aria-label': Ltxt('下移', 'Move down'),
			'click': function(ev) { ev.stopPropagation(); self.moveWidget(cfg.id, 1); }
		});
		dnBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>';

		var rmBtn = E('button', {
			'type': 'button',
			'class': 'bento-edit-pill is-remove',
			'title': Ltxt('隐藏此模块', 'Hide widget'),
			'aria-label': Ltxt('隐藏此模块', 'Hide widget'),
			'click': function(ev) { ev.stopPropagation(); self.toggleWidgetVisibility(cfg.id, false); }
		});
		rmBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

		var ops = E('div', { 'class': 'bento-pill-group' }, [upBtn, dnBtn, rmBtn]);

		strip.appendChild(left);
		strip.appendChild(wGroup);
		strip.appendChild(hGroup);
		strip.appendChild(ops);
		return strip;
	},

	buildResizeHandle: function(cfg, card) {
		var self = this;
		var handle = E('button', {
			'type': 'button',
			'class': 'bento-resize-handle',
			'title': Ltxt('拖拽调整卡片宽度与高度', 'Drag to resize'),
			'aria-label': Ltxt('拖拽调整尺寸', 'Resize')
		});
		handle.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7l10 10M17 9v8H9"/></svg>';

		handle.addEventListener('pointerdown', function(ev) {
			if (!self.editMode) return;
			ev.preventDefault();
			ev.stopPropagation();
			card.setAttribute('draggable', 'false');
			try { handle.setPointerCapture(ev.pointerId); } catch (e) {}

			var gridRect = self.gridEl.getBoundingClientRect();
			var cardRect = card.getBoundingClientRect();
			var startX = ev.clientX;
			var startY = ev.clientY;
			var startW = cardRect.width;
			var startH = cardRect.height;

			var isMid = window.innerWidth <= 960 && window.innerWidth > 760;
			var cols = window.innerWidth <= 760 ? 1 : (isMid ? 8 : 12);
			var colUnit = Math.max(40, (gridRect.width - 14 * (cols - 1)) / cols);
			var rowUnit = 184;

			var hud = document.createElement('div');
			hud.className = 'bento-resize-hud mono';
			hud.textContent = Ltxt(cfg.w + '列 × ' + cfg.h + '行', cfg.w + 'c × ' + cfg.h + 'r');
			card.appendChild(hud);
			card.classList.add('is-resizing');

			var curW = cfg.w;
			var curH = cfg.h;
			var changed = false;

			var snapWidth = function(pxW) {
				var estCols = Math.max(1, Math.round((pxW + 14) / (colUnit + 14)));
				if (cols === 8) estCols = Math.round(estCols * 12 / 8);
				var choices = zrpc.VALID_WIDTHS;
				var best = choices[0];
				var bestDist = Math.abs(estCols - best);
				for (var i = 1; i < choices.length; i++) {
					var dist = Math.abs(estCols - choices[i]);
					if (dist < bestDist) {
						best = choices[i];
						bestDist = dist;
					}
				}
				return best;
			};

			var snapHeight = function(pxH) {
				var estRows = Math.round((pxH + 14) / (rowUnit + 14));
				return Math.max(1, Math.min(3, estRows));
			};

			var onMove = function(me) {
				var dx = me.clientX - startX;
				var dy = me.clientY - startY;
				var nw = window.innerWidth <= 760 ? cfg.w : snapWidth(startW + dx);
				var nh = snapHeight(startH + dy);
				if (nw !== curW || nh !== curH) {
					curW = nw;
					curH = nh;
					changed = true;
					self.updateCardSize(cfg.id, nw, nh, false, true);
					hud.textContent = Ltxt(nw + '列 × ' + nh + '行', nw + 'c × ' + nh + 'r');
				}
			};

			var onUp = function() {
				try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
				handle.removeEventListener('pointermove', onMove);
				handle.removeEventListener('pointerup', onUp);
				handle.removeEventListener('pointercancel', onUp);
				if (hud.parentNode) hud.parentNode.removeChild(hud);
				card.classList.remove('is-resizing');
				card.setAttribute('draggable', self.editMode ? 'true' : 'false');
				if (changed) {
					zrpc.saveBentoLayout(self.layout);
					self.updateWidget(cfg.id);
				}
			};

			handle.addEventListener('pointermove', onMove);
			handle.addEventListener('pointerup', onUp);
			handle.addEventListener('pointercancel', onUp);
		});

		return handle;
	},

	bindCardDragEvents: function(card, id) {
		var self = this;
		card.addEventListener('dragstart', function(ev) {
			if (!self.editMode) { ev.preventDefault(); return; }
			self.draggingWidgetId = id;
			card.classList.add('is-dragging');
			if (ev.dataTransfer) {
				ev.dataTransfer.effectAllowed = 'move';
				ev.dataTransfer.setData('text/plain', id);
			}
		});
		card.addEventListener('dragover', function(ev) {
			if (!self.editMode || !self.draggingWidgetId || self.draggingWidgetId === id) return;
			ev.preventDefault();
			card.classList.add('is-drag-over');
		});
		card.addEventListener('dragleave', function() {
			card.classList.remove('is-drag-over');
		});
		card.addEventListener('drop', function(ev) {
			if (!self.editMode) return;
			ev.preventDefault();
			card.classList.remove('is-drag-over');
			var srcId = self.draggingWidgetId || (ev.dataTransfer && ev.dataTransfer.getData('text/plain'));
			if (srcId && srcId !== id) {
				self.swapWidgets(srcId, id);
			}
		});
		card.addEventListener('dragend', function() {
			self.draggingWidgetId = null;
			self.gridEl.querySelectorAll('.bento-card').forEach(function(c) {
				c.classList.remove('is-dragging', 'is-drag-over');
			});
		});
	},

	updateCardSize: function(id, w, h, persist, skipRender) {
		var cfg = this.getWidgetCfg(id);
		if (!cfg) return;
		cfg.w = w;
		cfg.h = h;
		var card = this.cardEls[id];
		if (card) {
			zrpc.VALID_WIDTHS.forEach(function(x) { card.classList.remove('bento-w-' + x); });
			zrpc.VALID_HEIGHTS.forEach(function(x) { card.classList.remove('bento-h-' + x); });
			card.classList.add('bento-w-' + w, 'bento-h-' + h);
			card.setAttribute('data-w', String(w));
			card.setAttribute('data-h', String(h));
			card.querySelectorAll('[data-set-w]').forEach(function(b) {
				b.classList.toggle('is-active', Number(b.getAttribute('data-set-w')) === w);
			});
			card.querySelectorAll('[data-set-h]').forEach(function(b) {
				b.classList.toggle('is-active', Number(b.getAttribute('data-set-h')) === h);
			});
		}
		if (persist) zrpc.saveBentoLayout(this.layout);
		if (!skipRender) this.updateWidget(id);
	},

	swapWidgets: function(idA, idB) {
		var iA = -1, iB = -1;
		for (var i = 0; i < this.layout.length; i++) {
			if (this.layout[i].id === idA) iA = i;
			if (this.layout[i].id === idB) iB = i;
		}
		if (iA < 0 || iB < 0) return;
		var tmp = this.layout[iA];
		this.layout[iA] = this.layout[iB];
		this.layout[iB] = tmp;
		zrpc.saveBentoLayout(this.layout);
		this.rebuildBentoGrid();
		this.updateAllWidgets();
	},

	moveWidget: function(id, dir) {
		var visibleIndices = [];
		for (var i = 0; i < this.layout.length; i++) {
			if (this.layout[i].visible !== false) visibleIndices.push(i);
		}
		var pos = -1;
		for (var j = 0; j < visibleIndices.length; j++) {
			if (this.layout[visibleIndices[j]].id === id) { pos = j; break; }
		}
		if (pos < 0) return;
		var targetPos = pos + dir;
		if (targetPos < 0 || targetPos >= visibleIndices.length) return;
		var idxA = visibleIndices[pos];
		var idxB = visibleIndices[targetPos];
		var tmp = this.layout[idxA];
		this.layout[idxA] = this.layout[idxB];
		this.layout[idxB] = tmp;
		zrpc.saveBentoLayout(this.layout);
		this.rebuildBentoGrid();
		this.updateAllWidgets();
	},

	toggleWidgetVisibility: function(id, visible) {
		var cfg = this.getWidgetCfg(id);
		if (!cfg) return;
		var nextOn = !!visible;
		cfg.visible = nextOn;
		zrpc.saveBentoLayout(this.layout);
		this.rebuildBentoGrid();
		var self = this;
		if (nextOn) {
			this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
		} else {
			this.updateAllWidgets();
		}
		var box = document.getElementById('zora-wdg-list');
		if (box) {
			var row = box.querySelector('[data-wdg-id="' + id + '"]');
			var sw = row ? row.querySelector('.zora-switch') : null;
			if (row && sw) {
				sw.setAttribute('aria-checked', String(nextOn));
				var capOk = row._wdgCapOk !== false;
				var disableEnable = (!capOk && !nextOn);
				sw.disabled = disableEnable;
				sw.title = disableEnable ? (row._wdgCapReason || '') : '';
				row.classList.toggle('is-active', nextOn);
			}
		}
	},

	/* ======================================================================
	   WIDGET DRAWER (#zora-widget-drawer)
	   ====================================================================== */
	mountWidgetDrawer: function() {
		var old = document.getElementById('zora-widget-drawer');
		if (old) old.remove();
		var self = this;
		var catalog = zrpc.getWidgetCatalog();
		var host = document.getElementById('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-widget-drawer', 'aria-label': Ltxt('添加或管理 Bento 模块', 'Manage Bento Widgets') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;' }, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'class': 'zora-overlay-title' }, T('studio.widget_library', { count: catalog.length })),
					E('div', { 'class': 'zora-overlay-sub' }, Ltxt('切换卡片显示或隐藏，所有卡片均支持 4/6/8/12 列与 1/2/3 行自适应', 'Toggle widget visibility; cards adapt across 4/6/8/12 cols and 1/2/3 rows'))
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-wdg-close', 'click': function() { self.closeWidgetDrawer(true); } }, T('common.close'))
			]),
			E('div', { 'id': 'zora-wdg-list', 'class': 'switch-list' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeWidgetDrawer(true); });
		}
		this.widgetDrawerEl = drawer;
	},

	openWidgetDrawer: function() {
		if (!this.widgetDrawerEl) return;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			var self = this;
			window.ZoraShell.bindSheetSwipe(this.widgetDrawerEl, function() { self.closeWidgetDrawer(true); });
		}
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeInspector(false);
			this.closeTrendDrawer(false);
			this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}
		this.renderWidgetDrawerList();
		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.widgetDrawerEl.classList.add('is-open');
	},

	closeWidgetDrawer: function(alsoScrim) {
		if (this.widgetDrawerEl) this.widgetDrawerEl.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	renderWidgetDrawerList: function() {
		var box = document.getElementById('zora-wdg-list');
		if (!box) return;
		var self = this;
		var caps = this.capabilities || {};
		box.innerHTML = '';

		zrpc.getWidgetCatalog().forEach(function(meta) {
			var cfg = self.getWidgetCfg(meta.id) || { w: meta.defW, h: meta.defH, visible: meta.defVisible };
			var on = cfg.visible !== false;
			var capOk = true;
			var capReason = '';
			if (meta.requiresCap === 'proxy') {
				capOk = (typeof caps.proxy_active === 'boolean') ? caps.proxy_active : self.isHonkRunning();
				if (!capOk) capReason = Ltxt('未检测到 Honk / OpenClash / sing-box', 'No active proxy (Honk / OpenClash / sing-box)');
			} else if (meta.requiresCap === 'qosmate') {
				capOk = (typeof caps.qosmate === 'boolean') ? caps.qosmate : true;
				if (!capOk) capReason = Ltxt('未检测到 QoSmate 队列', 'QoSmate queue not detected');
			} else if (meta.requiresCap === 'wg_home') {
				capOk = (typeof caps.wg_home === 'boolean') ? caps.wg_home : true;
				if (!capOk) capReason = Ltxt('未检测到 wg-home 服务', 'wg-home service not detected');
			}
			var disableEnable = (!capOk && !on);

			var titleLine = E('div', { 'class': 'widget-drawer-title-line' }, [
				E('span', { 'class': 'switch-title' }, meta.title),
				E('span', { 'class': 'badge-pill is-accent' }, meta.badge)
			]);
			var metaChildren = [
				E('span', { 'class': 'badge-pill mono' }, Ltxt(cfg.w + '列×' + cfg.h + '行', cfg.w + 'c×' + cfg.h + 'r'))
			];
			if (!capOk) {
				metaChildren.push(E('span', { 'class': 'badge-pill is-warn', 'title': capReason }, Ltxt('服务未启用 · 无法开启', 'Service inactive')));
			}
			var metaLine = E('div', { 'class': 'widget-drawer-meta-line' }, metaChildren);

			var swAttrs = {
				'type': 'button',
				'class': 'zora-switch',
				'role': 'switch',
				'aria-checked': String(on),
				'title': disableEnable ? capReason : '',
				'click': function(ev) {
					var sw = ev.currentTarget;
					if (sw.disabled) return;
					var curCfg = self.getWidgetCfg(meta.id) || { visible: meta.defVisible };
					var nextOn = !(curCfg.visible !== false);
					if (!capOk && nextOn) return;
					self.toggleWidgetVisibility(meta.id, nextOn);
				}
			};
			if (disableEnable) swAttrs.disabled = 'disabled';

			var row = E('div', {
				'class': 'switch-row widget-drawer-row' + (on ? ' is-active' : '') + (!capOk ? ' is-cap-missing' : ''),
				'data-wdg-id': meta.id
			}, [
				E('div', { 'class': 'switch-info' }, [
					titleLine,
					metaLine,
					E('span', { 'class': 'switch-desc' }, !capOk ? (meta.desc + '（' + capReason + '）') : meta.desc)
				]),
				E('button', swAttrs)
			]);
			row._wdgCapOk = capOk;
			row._wdgCapReason = capReason;
			box.appendChild(row);
		});
	},

	/* ======================================================================
	   8 BENTO WIDGET SHELLS
	   ====================================================================== */
	buildWidgetShell: function(cfg, meta) {
		var self = this;
		var id = cfg.id;

		if (id === 'clients') {
			var searchBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill' + ((this.clientsSearchOpen || this.clientsQuery) ? ' is-live is-active' : ''),
				'id': 'zora-cl-search-btn',
				'aria-label': Ltxt('搜索终端', 'Search clients'),
				'title': Ltxt('搜索终端', 'Search clients'),
				'click': function() {
					self.clientsSearchOpen = !self.clientsSearchOpen;
					if (!self.clientsSearchOpen && self.clientsQuery) {
						self.clientsQuery = '';
						var sInp = self.byId('zora-cl-search');
						if (sInp) sInp.value = '';
					}
					self.updateClientsHeader();
					self.updateClientsWidget();
					if (self.clientsSearchOpen) {
						var inp = self.byId('zora-cl-search');
						if (inp) inp.focus();
					}
				}
			});
			searchBtn.innerHTML = SVG_SEARCH;

			var searchIco = E('span', { 'class': 'zora-cl-search-ico', 'aria-hidden': 'true' });
			searchIco.innerHTML = SVG_SEARCH;
			var searchClear = E('button', {
				'type': 'button',
				'class': 'zora-search-clear-btn',
				'id': 'zora-cl-search-clear',
				'aria-label': Ltxt('清除并收起搜索', 'Clear search'),
				'title': Ltxt('清除并收起搜索', 'Clear search'),
				'click': function() {
					self.clientsQuery = '';
					self.clientsSearchOpen = false;
					var inp = self.byId('zora-cl-search');
					if (inp) inp.value = '';
					self.updateClientsHeader();
					self.updateClientsWidget();
				}
			});
			searchClear.innerHTML = SVG_CLOSE_X;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title),
						E('div', { 'class': 'wan-capsule tabular', 'id': 'zora-wan-meta' }, [
							E('span', { 'class': 'mono wan-iface zora-wan-if' }, 'pppoe-wan'),
							E('span', { 'class': 'zora-wan-if-sep', 'style': 'opacity:0.35;' }, '·'),
							E('span', { 'class': 'wan-metric tabular' }, [Ltxt('↓', '↓'), E('strong', { 'id': 'zora-wan-dn', 'class': 'tabular' }, '0 B/s')]),
							E('span', { 'class': 'wan-metric tabular' }, [Ltxt('↑', '↑'), E('strong', { 'id': 'zora-wan-up', 'class': 'tabular' }, '0 B/s')]),
							E('span', { 'class': 'zora-wan-mode-sep', 'style': 'opacity:0.35;' }, '·'),
							E('span', { 'id': 'zora-wan-mode', 'class': 'zora-card-status', 'style': 'color:var(--accent);' }, Ltxt('四维', '4-Way'))
						])
					]),
					E('div', { 'class': 'card-head-right' }, [
						searchBtn,
						E('button', {
							'type': 'button',
							'class': 'micro-pill zora-range-trigger',
							'id': 'zora-cl-range-btn',
							'data-range-trigger': '1',
							'click': function(ev) { self.toggleRangePopover(ev.currentTarget); }
						}, self.getRangePillText()),
						E('select', {
							'class': 'micro-pill zora-sort-select',
							'id': 'zora-clients-sort',
							'aria-label': Ltxt('终端排序方式', 'Sort clients'),
							'change': function(ev) {
								self.clientsSort = ev.target.value || 'total_desc';
								zrpc.syncRemotePrefs({ sort: self.clientsSort });
								self.updateClientsWidget();
							}
						}, [
							{ v: 'total_desc',  l: Ltxt('总量最高', 'Total ↓') },
							{ v: 'total_asc',   l: Ltxt('总量最低', 'Total ↑') },
							{ v: 'proxy_desc',  l: Ltxt('代理最高', 'Proxy ↓') },
							{ v: 'proxy_asc',   l: Ltxt('代理最低', 'Proxy ↑') },
							{ v: 'direct_desc', l: Ltxt('直连最高', 'Direct ↓') },
							{ v: 'direct_asc',  l: Ltxt('直连最低', 'Direct ↑') },
							{ v: 'live_desc',   l: Ltxt('实时最快', 'Live ↓') }
						].map(function(opt) {
							return E('option', {
								'value': opt.v,
								'selected': self.clientsSort === opt.v ? 'selected' : null
							}, opt.l);
						})),
						E('button', {
							'type': 'button',
							'class': 'micro-pill' + (self.clientsFilter !== 'all' ? ' is-active' : ''),
							'id': 'zora-cl-filter-btn',
							'aria-pressed': self.clientsFilter !== 'all' ? 'true' : 'false',
							'click': function() {
								var order = self.isHonkRunning() ? ['all', 'proxy', 'direct', 'limits'] : ['all', 'direct', 'limits'];
								var idx = order.indexOf(self.clientsFilter);
								self.clientsFilter = order[(idx + 1) % order.length];
								self.updateClientsHeader();
								self.updateClientsWidget();
							}
						}, E('span', { 'id': 'zora-cl-filter-lbl' }, T('common.all'))),
						(function() {
							var initTip = self.livePaused
								? Ltxt('已暂停 · 点击恢复', 'Paused · Click to resume')
								: Ltxt(self.pollSec + 's 实时 · 点击暂停', self.pollSec + 's Live · Click to pause');
							var btn = E('button', {
								'type': 'button',
								'class': 'micro-pill zora-icon-pill ' + (self.livePaused ? 'is-paused' : 'is-live'),
								'id': 'zora-live-toggle',
								'title': initTip,
								'aria-label': initTip,
								'aria-pressed': self.livePaused ? 'true' : 'false',
								'click': function() {
									self.livePaused = !self.livePaused;
									self.updateClientsHeader();
									self.updateOrbCard();
									toast(self.livePaused
										? Ltxt('已暂停实时采样', 'Live sampling paused')
										: Ltxt('已恢复 ' + self.pollSec + 's 实时采样', 'Resumed ' + self.pollSec + 's live sampling'));
								}
							});
							btn.innerHTML = self.livePaused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE;
							btn._liveSig = (self.livePaused ? '1' : '0') + '|' + self.pollSec + '|' + zi18n.getLang();
							return btn;
						})()
					])
				]),
				E('div', { 'class': 'bento-body' }, [
					E('div', { 'class': 'traffic-split-bar', 'id': 'zora-traffic-split' }),
					E('div', {
						'class': 'zora-cl-search-bar',
						'id': 'zora-cl-search-wrap',
						'hidden': (this.clientsSearchOpen || this.clientsQuery) ? null : 'hidden'
					}, [
						searchIco,
						E('input', {
							'type': 'text',
							'class': 'zora-bare-input',
							'id': 'zora-cl-search',
							'placeholder': Ltxt('搜索终端名称 / IP / MAC...', 'Search name / IP / MAC...'),
							'autocomplete': 'off',
							'value': self.clientsQuery || '',
							'input': function(ev) {
								self.clientsQuery = ev.target.value || '';
								self.updateClientsHeader();
								self.updateClientsWidget();
							},
							'keydown': function(ev) {
								if (ev.key === 'Escape') {
									ev.stopPropagation();
									self.clientsQuery = '';
									self.clientsSearchOpen = false;
									ev.target.value = '';
									self.updateClientsHeader();
									self.updateClientsWidget();
								}
							}
						}),
						searchClear
					]),
					(function() {
						var listEl = E('div', { 'class': 'active-clients-list', 'id': 'zora-active-clients' });
						listEl.addEventListener('click', function(ev) {
							var limBtn = ev.target && ev.target.closest ? ev.target.closest('[data-limit-ip], [data-limit-mac]') : null;
							if (limBtn) {
								ev.stopPropagation();
								self.openInspector(limBtn.getAttribute('data-limit-ip') || '', limBtn.getAttribute('data-limit-mac') || '', true);
								return;
							}
							var card = ev.target && ev.target.closest ? ev.target.closest('[data-open-ip], [data-open-mac]') : null;
							if (card) {
								self.openInspector(card.getAttribute('data-open-ip') || '', card.getAttribute('data-open-mac') || '', false);
							}
						});
						listEl.addEventListener('keydown', function(ev) {
							if (ev.key !== 'Enter' && ev.key !== ' ') return;
							var limBtn = ev.target && ev.target.closest ? ev.target.closest('[data-limit-ip], [data-limit-mac]') : null;
							if (limBtn) {
								ev.preventDefault();
								self.openInspector(limBtn.getAttribute('data-limit-ip') || '', limBtn.getAttribute('data-limit-mac') || '', true);
								return;
							}
							var card = ev.target && ev.target.closest ? ev.target.closest('[data-open-ip], [data-open-mac]') : null;
							if (card) {
								ev.preventDefault();
								self.openInspector(card.getAttribute('data-open-ip') || '', card.getAttribute('data-open-mac') || '', false);
							}
						});
						return listEl;
					})()
				])
			]);
		}

		if (id === 'orb') {
			var orbStage = E('div', { 'class': 'zora-orb-stage' }, [
				E('div', { 'class': 'zora-gw-icon zora-orb', 'id': 'zora-orb', 'data-gw-state': 'healthy', 'data-orb-state': 'healthy' })
			]);
			orbStage.querySelector('#zora-orb').innerHTML = SVG_GATEWAY_HOST;

			var orbSyncBtn = E('button', {
				'type': 'button',
				'class': 'orb-action-pill',
				'id': 'zora-act-sync',
				'data-orb-act': 'sync',
				'title': Ltxt('重新下发并校验防火墙规则', 'Re-apply and verify firewall rules'),
				'click': function(ev) { self.handleSync(ev.currentTarget); }
			});
			orbSyncBtn.innerHTML =
				'<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>' +
				'<span>' + esc(Ltxt('刷新规则', 'Sync Rules')) + '</span>';

			var orbSetBtn = E('button', {
				'type': 'button',
				'class': 'orb-action-pill',
				'data-orb-act': 'settings',
				'click': function() { self.switchSurface('settings', false, 'appearance'); }
			});
			orbSetBtn.innerHTML = '<span>' + esc(Ltxt('设置', 'Settings')) + '</span>' + SVG_CHEVRON_RIGHT;

			var orbUpdPill = E('button', {
				'type': 'button',
				'class': 'badge-pill is-ok',
				'id': 'zora-orb-upd-pill',
				'hidden': 'hidden',
				'style': 'cursor:pointer;border:none;',
				'click': function() {
					if (window.ZoraShell && window.ZoraShell.openUpdateModal) {
						window.ZoraShell.openUpdateModal(self.updateInfo);
					}
				}
			});

			var specsEl = E('div', { 'class': 'orb-specs', 'id': 'zora-orb-specs' });
			specsEl.addEventListener('click', function(ev) {
				var target = ev.target;
				var copyBtn = target && target.closest ? target.closest('[data-copy-ip]') : null;
				if (copyBtn) {
					var ip = copyBtn.getAttribute('data-copy-ip') || '';
					if (ip) copyText(ip, 'WAN IP');
					return;
				}
				var stunBtn = target && target.closest ? target.closest('[data-orb-stun]') : null;
				if (stunBtn) {
					self.handleOrbStunProbe();
					return;
				}
				var capBtn = target && target.closest ? target.closest('[data-cap-sec]') : null;
				if (capBtn) {
					var sec = capBtn.getAttribute('data-cap-sec') || '';
					if (sec) self.switchSurface('settings', false, sec);
					return;
				}
				var allSvcBtn = target && target.closest ? target.closest('[data-orb-svc-all]') : null;
				if (allSvcBtn) {
					self.toggleServicesPopover(allSvcBtn);
				}
			});

			return E('div', { 'class': 'bento-inner orb-widget-inner' }, [
				E('div', { 'class': 'orb-hero-band' }, [
					orbStage,
					E('div', { 'class': 'orb-heading-wrap' }, [
						E('div', { 'class': 'orb-title-row' }, [
							E('h2', { 'class': 'orb-title', 'id': 'zora-orb-title' }, meta.title),
							E('span', { 'class': 'mono zora-muted-note', 'id': 'zora-orb-ver', 'style': 'font-size:var(--fs-xs);font-weight:500;white-space:nowrap;' }, 'v3.7.0'),
							E('span', { 'style': 'opacity:0.35;font-size:11px;' }, '·'),
							orbUpdPill,
							E('span', { 'class': 'zora-card-status', 'id': 'zora-orb-status-pill', 'style': 'color:var(--ok);' }, [
								E('span', { 'class': 'zora-status-dot' }),
								E('span', {}, T('common.healthy'))
							]),
							E('span', { 'class': 'orb-live-tag mono tabular', 'id': 'zora-orb-live-tag' }, self.pollSec + 's ' + T('common.live'))
						]),
						E('div', { 'class': 'orb-hw-line mono tabular', 'id': 'zora-orb-hw-line' }, 'Load -- · Up --')
					])
				]),
				E('div', { 'class': 'bento-body orb-body' }, [
					specsEl,
					E('div', { 'class': 'orb-footer-controls' }, [
						E('div', { 'class': 'orb-quick-row' }, [
							E('button', {
								'type': 'button',
								'class': 'orb-action-pill',
								'id': 'zora-act-ipv6',
								'data-orb-act': 'ipv6',
								'click': function(ev) { self.handleToggleIpv6(ev.currentTarget); }
							}, [ E('span', { 'class': 'pill-dot' }), E('span', {}, Ltxt('IPv6 双栈', 'IPv6')) ]),
							E('button', {
								'type': 'button',
								'class': 'orb-action-pill',
								'id': 'zora-act-panic',
								'data-orb-act': 'panic',
								'click': function(ev) { self.handleTogglePanic(ev.currentTarget); }
							}, [ E('span', { 'class': 'pill-dot' }), E('span', {}, Ltxt('陌生隔离', 'Lockdown')) ]),
							orbSyncBtn,
							orbSetBtn
						])
					])
				])
			]);
		}

		if (id === 'trend') {
			var trendBody = E('div', { 'class': 'bento-body', 'id': 'zora-trend-body' });
			var syncTrendFocus = function(idx) {
				var st = self._trendState;
				if (!st || !st.pts || !st.pts.length) return;
				var item = st.pts[idx] || st.pts[0];
				var detailEl = trendBody.querySelector('#zora-trend-detail');
				var barsEl = trendBody.querySelector('#zora-trend-bars');
				if (detailEl && item) {
					var detHtml = self.buildTrendDetailHtml(item, st.isDirectOnly);
					if (detailEl._lastHtml !== detHtml) {
						detailEl.innerHTML = detHtml;
						detailEl._lastHtml = detHtml;
					}
				}
				if (barsEl) {
					barsEl.querySelectorAll('.zora-trend-col').forEach(function(col) {
						col.classList.toggle('is-active', Number(col.getAttribute('data-trend-idx')) === idx);
					});
				}
			};
			trendBody.addEventListener('pointerover', function(ev) {
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null;
				if (!col) return;
				syncTrendFocus(Number(col.getAttribute('data-trend-idx')));
			});
			trendBody.addEventListener('focusin', function(ev) {
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null;
				if (!col) return;
				syncTrendFocus(Number(col.getAttribute('data-trend-idx')));
			});
			trendBody.addEventListener('click', function(ev) {
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null;
				if (col) {
					var idx = Number(col.getAttribute('data-trend-idx'));
					self.trendSelectedIdx = idx;
					syncTrendFocus(idx);
					self.openTrendDrawer(idx);
					return;
				}
				var detailHit = ev.target && ev.target.closest ? ev.target.closest('#zora-trend-detail') : null;
				if (detailHit && self._trendState && self._trendState.pts && self._trendState.pts.length) {
					var curIdx = (self.trendSelectedIdx != null && self.trendSelectedIdx >= 0 && self.trendSelectedIdx < self._trendState.pts.length)
						? self.trendSelectedIdx
						: self._trendState.activeIdx;
					self.openTrendDrawer(curIdx);
				}
			});
			trendBody.addEventListener('keydown', function(ev) {
				if (ev.key !== 'Enter' && ev.key !== ' ') return;
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null;
				if (col) {
					ev.preventDefault();
					var idx = Number(col.getAttribute('data-trend-idx'));
					self.trendSelectedIdx = idx;
					syncTrendFocus(idx);
					self.openTrendDrawer(idx);
				}
			});
			trendBody.addEventListener('pointerleave', function() {
				var st = self._trendState;
				if (!st || !st.pts || !st.pts.length) return;
				var fallback = (self.trendSelectedIdx != null && self.trendSelectedIdx >= 0 && self.trendSelectedIdx < st.pts.length)
					? self.trendSelectedIdx
					: st.activeIdx;
				syncTrendFocus(fallback);
			});

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title),
						E('span', { 'class': 'badge-pill is-accent', 'id': 'zora-tr-gran' }, Ltxt('按小时', 'Hourly'))
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('button', {
							'type': 'button',
							'class': 'micro-pill zora-range-trigger',
							'id': 'zora-tr-range-btn',
							'data-range-trigger': '1',
							'click': function(ev) { self.toggleRangePopover(ev.currentTarget); }
						}, self.getRangePillText()),
						E('button', {
							'type': 'button',
							'class': 'micro-pill',
							'id': 'zora-tr-mode-btn',
							'click': function() {
								self.trendMode = (self.trendMode === '4way') ? 'direct' : '4way';
								zrpc.syncRemotePrefs({ trend_mode: self.trendMode });
								self.updateTrendHeader();
								self.updateTrendCard();
							}
						}, Ltxt('四维', '4-Way'))
					])
				]),
				trendBody
			]);
		}

		var makeRoutePill = function(label, fn) {
			var btn = E('button', { 'type': 'button', 'class': 'micro-pill', 'click': fn });
			btn.innerHTML = '<span>' + esc(label) + '</span>' + SVG_CHEVRON_RIGHT;
			return btn;
		};

		if (id === 'apps') {
			var appsBody = E('div', { 'class': 'bento-body', 'id': 'zora-apps-body' });
			var handleAppsActivate = function(target) {
				if (!target || !target.closest) return false;
				var appRow = target.closest('[data-open-app]');
				if (appRow && appsBody.contains(appRow)) {
					var name = appRow.getAttribute('data-open-app') || '';
					var cls = appRow.getAttribute('data-open-app-class') || '';
					if (name) self.openAppInspector(name, cls);
					return true;
				}
				var devCard = target.closest('.zora-apps-dev-card');
				if (devCard && appsBody.contains(devCard)) {
					var dip = devCard.getAttribute('data-dev-ip') || '';
					var dmac = devCard.getAttribute('data-dev-mac') || '';
					var dname = devCard.getAttribute('data-dev-name') || '';
					var dvendor = devCard.getAttribute('data-dev-vendor') || '';
					self.openInspector(dip, dmac, false, { ip: dip, mac: dmac, name: dname, vendor: dvendor }, 'apps');
					return true;
				}
				return false;
			};
			appsBody.addEventListener('click', function(ev) {
				handleAppsActivate(ev.target);
			});
			appsBody.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter' || ev.key === ' ') {
					if (handleAppsActivate(ev.target)) ev.preventDefault();
				}
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('h2', { 'class': 'card-title' }, meta.title),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg' }, [
							{ k: 'app', l: T('apps.mode_app') },
							{ k: 'device', l: T('apps.mode_device') }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn' + (self.appsViewMode === o.k ? ' is-active' : ''),
								'data-app-mode': o.k,
								'click': function() {
									self.appsViewMode = o.k;
									self.updateAppsHeader();
									self.updateAppsCard();
								}
							}, o.l);
						})),
						E('div', { 'class': 'seg-control zora-mini-seg' }, [
							{ k: 'today', l: T('range.today') },
							{ k: 'week', l: T('range.7d') }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn' + (self.appsRange === o.k ? ' is-active' : ''),
								'data-app-rng': o.k,
								'click': function() {
									self.appsRange = o.k;
									self.updateAppsHeader();
									var aSeq = ++self._appsReqSeq;
									Promise.all([
										safeCall(zrpc.callAppStats(o.k)),
										safeCall(zrpc.callQosList())
									]).then(function(r) {
										if (aSeq !== self._appsReqSeq) return;
										self.appStats = r[0] || {};
										self.qosRules = (r[1] && r[1].rules) || [];
										self.updateAppsCard();
									});
								}
							}, o.l);
						})),
						(function() {
							var appsSetLbl = Ltxt('QoS 设置', 'QoS Settings');
							var appsSetBtn = E('button', {
								'type': 'button',
								'class': 'micro-pill zora-icon-pill',
								'title': appsSetLbl,
								'aria-label': appsSetLbl,
								'click': function() { self.switchSurface('settings', false, 'qos'); }
							});
							appsSetBtn.innerHTML = SVG_SETTINGS_SM;
							return appsSetBtn;
						})()
					])
				]),
				appsBody
			]);
		}

		if (id === 'events') {
			var evSettingsBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'title': T('nav.settings'),
				'aria-label': T('nav.settings'),
				'click': function() { self.switchSurface('settings', false, 'guard'); }
			});
			evSettingsBtn.innerHTML = SVG_SETTINGS_SM;

			var evStack = E('div', { 'class': 'bento-body', 'id': 'zora-events-stack' });
			evStack.addEventListener('click', function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var openLogsBtn = t.closest('[data-ev-open-logs]');
				if (openLogsBtn && evStack.contains(openLogsBtn)) {
					self.switchSurface('settings', false, 'logs');
					return;
				}
				var healEl = t.closest('#zora-sunburst-heal');
				if (healEl && evStack.contains(healEl)) {
					self.handleSync();
					return;
				}
				var trustBtn = t.closest('[data-ev-trust]');
				if (trustBtn && evStack.contains(trustBtn)) {
					var pTrust = (evStack._pending || [])[Number(trustBtn.getAttribute('data-ev-trust'))];
					if (!pTrust || !pTrust.mac) return;
					trustBtn.disabled = true;
					zrpc.callKnownAdd(pTrust.mac).then(function() {
						toast(Ltxt('已信任终端 ', 'Trusted ') + (pTrust.host || pTrust.ip || pTrust.mac), 'ok');
						return safeCall(zrpc.callIngressRadar());
					}).then(function(res) {
						if (res && res.success !== false) {
							self.ingressRadar = res;
							self.updateEventsCard();
						}
						self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
					}).catch(function(err) {
						trustBtn.disabled = false;
						toast(Ltxt('信任操作失败: ', 'Trust failed: ') + (err.message || ''), 'danger');
					});
					return;
				}
				var banBtn = t.closest('[data-ev-ban]');
				if (banBtn && evStack.contains(banBtn)) {
					var pBan = (evStack._pending || [])[Number(banBtn.getAttribute('data-ev-ban'))];
					if (!pBan || !pBan.mac) return;
					banBtn.disabled = true;
					zrpc.callBlock(pBan.mac, pBan.host || pBan.vendor || '', pBan.ip || '', 'manual', '0').then(function() {
						toast(Ltxt('已断网隔离陌生终端 ', 'Blocked unknown device ') + (pBan.ip || pBan.mac), 'warn');
						return safeCall(zrpc.callIngressRadar());
					}).then(function(res) {
						if (res && res.success !== false) {
							self.ingressRadar = res;
							self.updateEventsCard();
						}
						self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
					}).catch(function(err) {
						banBtn.disabled = false;
						toast(Ltxt('封禁失败: ', 'Block failed: ') + (err.message || ''), 'danger');
					});
					return;
				}
				var unblockBtn = t.closest('[data-ev-unblock-ip]');
				if (unblockBtn && evStack.contains(unblockBtn)) {
					var ubIp = (unblockBtn.getAttribute('data-ev-unblock-ip') || '').trim();
					if (!ubIp) return;
					unblockBtn.disabled = true;
					zrpc.callIpDel(ubIp).then(function() {
						toast(Ltxt('已解禁 ' + ubIp, 'Unblocked ' + ubIp), 'ok');
						return self.fetchSlowDashboard(true);
					}).then(function() {
						self.updateEventsCard();
						self.updateOrbCard();
					}).catch(function(err) {
						unblockBtn.disabled = false;
						toast(Ltxt('解禁失败: ', 'Unblock failed: ') + ((err && err.message) || ''), 'danger');
					});
				}
			});
			evStack.addEventListener('keydown', function(ev) {
				if (ev.key !== 'Enter' && ev.key !== ' ') return;
				var healEl = ev.target && ev.target.closest ? ev.target.closest('#zora-sunburst-heal') : null;
				if (healEl && evStack.contains(healEl)) {
					ev.preventDefault();
					self.handleSync();
				}
			});

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title)
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-ev-tabs' }, [
							{ k: 'audit',   l: Ltxt('审计', 'Audit') },
							{ k: 'pending', l: Ltxt('待审', 'Pending') },
							{ k: 'attacks', l: Ltxt('攻击', 'Sources') }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn',
								'data-ev-tab': o.k,
								'click': function() {
									self._eventsTabPicked = true;
									self.eventsTab = o.k;
									self.updateEventsCard();
								}
							}, o.l);
						})),
						evSettingsBtn
					])
				]),
				evStack
			]);
		}

		if (id === 'qos') {
			var qosSettingsLabel = Ltxt('QoS 设置', 'QoS Settings');
			var qosSettingsBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'title': qosSettingsLabel,
				'aria-label': qosSettingsLabel,
				'click': function() { self.switchSurface('settings', false, 'qos'); }
			});
			qosSettingsBtn.innerHTML = SVG_SETTINGS_SM;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('h2', { 'class': 'card-title' }, meta.title),
					qosSettingsBtn
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-qos-widget-body' })
			]);
		}

		if (id === 'live_chart' && this.zlivechart) {
			return this.zlivechart.buildShell(cfg, meta);
		}

		if (id === 'proxy_map' && this.zproxymap) {
			return this.zproxymap.buildShell(cfg, meta);
		}

		if (id === 'device_timeline' && this.zdevtimeline) {
			return this.zdevtimeline.buildShell(cfg, meta);
		}

		if (this.zwidgets) {
			var customShell = this.zwidgets.buildShell(cfg, meta);
			if (customShell) return customShell;
		}

		return E('div', { 'class': 'bento-inner' });
	},

	/* ======================================================================
	   WIDGET RENDERERS
	   ====================================================================== */
	isHonkRunning: function() {
		if (this.capabilities && typeof this.capabilities.proxy_active === 'boolean') {
			return this.capabilities.proxy_active;
		}
		var svcs = (this.health && Array.isArray(this.health.services)) ? this.health.services : [];
		for (var i = 0; i < svcs.length; i++) {
			if (svcs[i].id === 'honk') return !!svcs[i].ok;
		}
		var s = (this.trafficClients && this.trafficClients.summary) ? this.trafficClients.summary : {};
		return ((s.proxy_bytes || 0) > 0 || (s.proxy_dn_bps || 0) > 0 || (s.proxy_up_bps || 0) > 0);
	},

	updateAllWidgets: function(didSlow) {
		if (this.surface !== 'dashboard') return;
		var isFastTick = (didSlow === false);
		if (this.isWidgetVisible('clients')) {
			this.updateClientsHeader();
			this.updateClientsWidget(isFastTick);
		}
		if (this.isWidgetVisible('orb')) this.updateOrbCard();
		if (this.isWidgetVisible('live_chart') && this.zlivechart) this.zlivechart.render(isFastTick);
		if (this.isWidgetVisible('trend')) {
			this.updateTrendHeader();
			this.updateTrendCard(isFastTick);
		}
		if (!isFastTick) {
			if (this.isWidgetVisible('proxy_map') && this.zproxymap) this.zproxymap.render();
			if (this.isWidgetVisible('device_timeline') && this.zdevtimeline) this.zdevtimeline.render();
			if (this.isWidgetVisible('apps')) {
				this.updateAppsHeader();
				this.updateAppsCard();
			}
			if (this.isWidgetVisible('events')) this.updateEventsCard();
			if (this.isWidgetVisible('qos')) this.updateQosCard();
			if (this.zwidgets) this.zwidgets.updateAll();
		}

		if (this.activeDrawerIp || this.activeDrawerMac) this.refreshOpenInspectorValues();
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
		if (m) return m[1] + ' ' + m[2] + Ltxt('时', ':00');
		return s || '--';
	},

	getRangeLabel: function() {
		var r = this.trafficRange || 'today';
		if (r === 'yesterday') return T('range.yesterday');
		if (r === 'this_week') return T('range.week');
		if (r === 'this_month') return T('range.month');
		if (r === 'custom') return this.fmtCustomBound(this.customStart) + ' ~ ' + this.fmtCustomBound(this.customEnd);
		return T('range.today');
	},

	getRangePillText: function() {
		return this.getRangeLabel();
	},

	getRangeTotalPrefix: function() {
		var r = this.trafficRange || 'today';
		if (r === 'yesterday') return Ltxt('昨日总计', 'Yesterday Total');
		if (r === 'this_week') return Ltxt('本周总计', 'Week Total');
		if (r === 'this_month') return Ltxt('本月总计', 'Month Total');
		if (r === 'custom') return Ltxt('自定义总计', 'Range Total');
		return Ltxt('今日总计', 'Today Total');
	},

	formatTrendXLabel: function(rawLabel) {
		var lb = String(rawLabel || '').trim();
		var hm = lb.match(/^(\d{2})-(\d{2})\s+(\d{2})$/);
		if (hm) return hm[1] + '/' + hm[2] + ' ' + hm[3] + (isEn() ? ':00' : '时');
		if (/^\d{2}-\d{2}$/.test(lb)) return lb.replace('-', '/');
		if (/^\d{2}$/.test(lb)) return lb + (isEn() ? ':00' : '时');
		return lb;
	},

	formatTrendDetailTitle: function(rawLabel) {
		var lb = String(rawLabel || '').trim();
		var hm = lb.match(/^(\d{2})-(\d{2})\s+(\d{2})$/);
		if (hm) return isEn() ? (hm[1] + '/' + hm[2] + ' ' + hm[3] + ':00') : (Number(hm[1]) + '月' + Number(hm[2]) + '日 ' + hm[3] + ':00');
		var dm = lb.match(/^(\d{2})-(\d{2})$/);
		if (dm) return isEn() ? (dm[1] + '/' + dm[2]) : (Number(dm[1]) + '月' + Number(dm[2]) + '日');
		var hr = lb.match(/^(\d{2})$/);
		if (hr) {
			var h0 = Number(hr[1]);
			var h1 = h0 + 1;
			return (h0 < 10 ? '0' : '') + h0 + ':00–' + (h1 < 10 ? '0' : '') + h1 + ':00';
		}
		return lb || '-';
	},

	applyTrafficRange: function(range, cs, ce) {
		var self = this;
		this.trafficRange = range || 'today';
		if (this.trafficRange === 'custom') {
			this.customStart = cs || '';
			this.customEnd = ce || '';
		}
		this.trendSelectedIdx = null;
		this.updateClientsHeader();
		this.updateTrendHeader();
		var reqCs = (this.trafficRange === 'custom') ? this.customStart : '';
		var reqCe = (this.trafficRange === 'custom') ? this.customEnd : '';
		var reqSeq = ++this._trafficReqSeq;
		return safeCall(zrpc.callTrafficLive(this.trafficRange, '', reqCs, reqCe)).then(function(r) {
			if (reqSeq !== self._trafficReqSeq) return;
			self.trafficClients = r || {};
			self.trafficTrend = self.trafficClients;
			if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') {
				self.zlivechart.ingestTraffic(self.trafficClients);
				if (self.isWidgetVisible('live_chart')) self.zlivechart.render(false);
			}
			self.updateClientsHeader();
			self.updateClientsWidget();
			self.updateTrendHeader();
			self.updateTrendCard();
			self.updateOrbCard();
		});
	},

	updateClientsHeader: function() {
		var s = (this.trafficClients && this.trafficClients.summary) ? this.trafficClients.summary : {};
		var honkOn = this.isHonkRunning();
		if (!honkOn && this.clientsFilter === 'proxy') this.clientsFilter = 'all';

		var dnEl = this.byId('zora-wan-dn');
		var upEl = this.byId('zora-wan-up');
		var modeEl = this.byId('zora-wan-mode');
		if (dnEl) tweenNum(this._tweens, 'wan-dn', dnEl, Number(s.dn_bps) || 0, fmtRate, 240);
		if (upEl) tweenNum(this._tweens, 'wan-up', upEl, Number(s.up_bps) || 0, fmtRate, 240);
		setTextIf(modeEl, honkOn ? Ltxt('四维', '4-Way') : Ltxt('二维', '2-Way'));

		var rngBtn = this.byId('zora-cl-range-btn');
		setTextIf(rngBtn, this.getRangePillText());

		var sortEl = this.byId('zora-clients-sort');
		if (sortEl && sortEl.value !== this.clientsSort) sortEl.value = this.clientsSort;

		var liveBtn = this.byId('zora-live-toggle');
		if (liveBtn) {
			var liveTip = this.livePaused
				? Ltxt('已暂停 · 点击恢复', 'Paused · Click to resume')
				: Ltxt(this.pollSec + 's 实时 · 点击暂停', this.pollSec + 's Live · Click to pause');
			liveBtn.classList.add('zora-icon-pill');
			liveBtn.classList.toggle('is-live', !this.livePaused);
			liveBtn.classList.toggle('is-paused', !!this.livePaused);
			liveBtn.classList.remove('is-active');
			setTitleIf(liveBtn, liveTip);
			setAttrIf(liveBtn, 'aria-label', liveTip);
			setAttrIf(liveBtn, 'aria-pressed', this.livePaused ? 'true' : 'false');
			var liveSig = (this.livePaused ? '1' : '0') + '|' + this.pollSec + '|' + zi18n.getLang();
			if (liveBtn._liveSig !== liveSig || !liveBtn.childNodes.length) {
				liveBtn.innerHTML = this.livePaused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE;
				liveBtn._liveSig = liveSig;
			}
		}

		var filterBtn = this.byId('zora-cl-filter-btn');
		var fltLbl = this.byId('zora-cl-filter-lbl');
		var map = {
			all: T('common.all'),
			proxy: T('common.proxy'),
			direct: T('common.direct'),
			limits: T('common.limited')
		};
		setTextIf(fltLbl, map[this.clientsFilter] || T('common.all'));
		if (filterBtn) {
			var fltActive = (this.clientsFilter !== 'all');
			filterBtn.classList.toggle('is-active', fltActive);
			setAttrIf(filterBtn, 'aria-pressed', fltActive ? 'true' : 'false');
		}

		var sBtn = this.byId('zora-cl-search-btn');
		if (sBtn) {
			var sActive = !!(this.clientsSearchOpen || this.clientsQuery);
			sBtn.classList.toggle('is-live', sActive);
			sBtn.classList.toggle('is-active', sActive);
		}
	},

	updateClientsWidget: function(isFastTick) {
		var splitEl = this.byId('zora-traffic-split');
		var listEl = this.byId('zora-active-clients');
		var searchWrap = this.byId('zora-cl-search-wrap');
		if (!listEl) return;

		var self = this;
		var cfg = this.getWidgetCfg('clients') || { w: 8, h: 2 };
		var compact = (window.innerWidth <= 760 || cfg.w <= 6);
		listEl.classList.toggle('is-compact-cards', compact);
		if (searchWrap) {
			var hideSearch = !(this.clientsSearchOpen || this.clientsQuery);
			if (searchWrap.hidden !== hideSearch) searchWrap.hidden = hideSearch;
		}

		var honkOn = this.isHonkRunning();
		var s = (this.trafficClients && this.trafficClients.summary) ? this.trafficClients.summary : {};
		var devs = (this.trafficClients && Array.isArray(this.trafficClients.devices)) ? this.trafficClients.devices : [];

		// Enrich with device inventory from callList('0')
		var invByIp = {};
		var invByMac = {};
		(this.devInv || []).forEach(function(d) {
			if (d.ip) invByIp[d.ip] = d;
			if (d.mac) invByMac[String(d.mac).toLowerCase()] = d;
		});

		if (splitEl) {
			var dd = Number(s.direct_dn || 0);
			var du = Number(s.direct_up || 0);
			var pd = honkOn ? Number(s.proxy_dn || 0) : 0;
			var pu = honkOn ? Number(s.proxy_up || 0) : 0;
			var sumAll = dd + du + pd + pu;

			var pDD = sumAll > 0 ? (dd * 100 / sumAll) : 0;
			var pDU = sumAll > 0 ? (du * 100 / sumAll) : 0;
			var pPD = sumAll > 0 ? (pd * 100 / sumAll) : 0;
			var pPU = sumAll > 0 ? (pu * 100 / sumAll) : 0;

			var splitSig = (honkOn ? '1' : '0') + ':' + zi18n.getLang();
			if (splitEl.getAttribute('data-split-sig') !== splitSig) {
				splitEl.innerHTML =
					'<div class="split-metrics tabular">' +
						'<span style="font-weight:600;color:var(--ink-primary);"><span data-sp="prefix"></span> <span class="tabular" data-sp="total"></span></span>' +
						'<span class="split-ct mono tabular">' +
							esc(T('common.direct')) + ' ↓ <span class="tabular" data-sp="dd-bps"></span> ↑ <span class="tabular" data-sp="du-bps"></span>' +
							(honkOn ? (' · ' + esc(T('common.proxy')) + ' ↓ <span class="tabular" data-sp="pd-bps"></span> ↑ <span class="tabular" data-sp="pu-bps"></span>') : '') +
							' · CT <span class="tabular" data-sp="ct"></span> / <span data-sp="ct-max"></span>' +
						'</span>' +
					'</div>' +
					'<div class="split-track">' +
						'<div class="split-seg is-dd" data-sp="seg-dd" style="width:0%"></div>' +
						'<div class="split-seg is-du" data-sp="seg-du" style="width:0%"></div>' +
						'<div class="split-seg is-pd" data-sp="seg-pd" style="width:0%"></div>' +
						'<div class="split-seg is-pu" data-sp="seg-pu" style="width:0%"></div>' +
					'</div>' +
					'<div class="split-metrics tabular">' +
						'<div class="split-metric-group">' +
							'<span class="split-metric"><span class="split-legend-dot" style="background:var(--direct-down)"></span>' + esc(T('common.direct')) + ' ↓ <span class="tabular" data-sp="dd-b"></span> ↑ <span class="tabular" data-sp="du-b"></span></span>' +
							(honkOn
								? '<span class="split-metric"><span class="split-legend-dot" style="background:var(--proxy-down)"></span>' + esc(T('common.proxy')) + ' ↓ <span class="tabular" data-sp="pd-b"></span> ↑ <span class="tabular" data-sp="pu-b"></span></span>'
								: '') +
						'</div>' +
					'</div>';
				splitEl.setAttribute('data-split-sig', splitSig);
				splitEl._refs = {
					prefix: splitEl.querySelector('[data-sp="prefix"]'),
					total: splitEl.querySelector('[data-sp="total"]'),
					ddBps: splitEl.querySelector('[data-sp="dd-bps"]'),
					duBps: splitEl.querySelector('[data-sp="du-bps"]'),
					pdBps: splitEl.querySelector('[data-sp="pd-bps"]'),
					puBps: splitEl.querySelector('[data-sp="pu-bps"]'),
					ct: splitEl.querySelector('[data-sp="ct"]'),
					ctMax: splitEl.querySelector('[data-sp="ct-max"]'),
					segDD: splitEl.querySelector('[data-sp="seg-dd"]'),
					segDU: splitEl.querySelector('[data-sp="seg-du"]'),
					segPD: splitEl.querySelector('[data-sp="seg-pd"]'),
					segPU: splitEl.querySelector('[data-sp="seg-pu"]'),
					ddB: splitEl.querySelector('[data-sp="dd-b"]'),
					duB: splitEl.querySelector('[data-sp="du-b"]'),
					pdB: splitEl.querySelector('[data-sp="pd-b"]'),
					puB: splitEl.querySelector('[data-sp="pu-b"]')
				};
			}
			var sr = splitEl._refs;
			if (sr) {
				setTextIf(sr.prefix, this.getRangeTotalPrefix());
				tweenNum(this._tweens, 'sp-total', sr.total, Number(s.total_bytes || sumAll), fmtBytes, 240);
				tweenNum(this._tweens, 'sp-dd-bps', sr.ddBps, Number(s.direct_dn_bps || 0), fmtRate, 240);
				tweenNum(this._tweens, 'sp-du-bps', sr.duBps, Number(s.direct_up_bps || 0), fmtRate, 240);
				if (honkOn) {
					tweenNum(this._tweens, 'sp-pd-bps', sr.pdBps, Number(s.proxy_dn_bps || 0), fmtRate, 240);
					tweenNum(this._tweens, 'sp-pu-bps', sr.puBps, Number(s.proxy_up_bps || 0), fmtRate, 240);
				}
				tweenNum(this._tweens, 'sp-ct', sr.ct, Number(s.ct_count || 0), Math.round, 240);
				setTextIf(sr.ctMax, String(Number(s.ct_max || 0) || '--'));
				if (sr.segDD) { setStyleIf(sr.segDD, 'width', pDD.toFixed(1) + '%'); setStyleIf(sr.segDD, 'display', pDD > 0 ? '' : 'none'); }
				if (sr.segDU) { setStyleIf(sr.segDU, 'width', pDU.toFixed(1) + '%'); setStyleIf(sr.segDU, 'display', pDU > 0 ? '' : 'none'); }
				if (sr.segPD) { setStyleIf(sr.segPD, 'width', pPD.toFixed(1) + '%'); setStyleIf(sr.segPD, 'display', pPD > 0 ? '' : 'none'); }
				if (sr.segPU) { setStyleIf(sr.segPU, 'width', pPU.toFixed(1) + '%'); setStyleIf(sr.segPU, 'display', pPU > 0 ? '' : 'none'); }
				setTextIf(sr.ddB, fmtBytes(dd));
				setTextIf(sr.duB, fmtBytes(du));
				if (honkOn) {
					setTextIf(sr.pdB, fmtBytes(pd));
					setTextIf(sr.puB, fmtBytes(pu));
				}
			}
		}

		if (isFastTick && ((listEl.matches && listEl.matches(':active')) || (document.activeElement && listEl.contains(document.activeElement))))
			return;

		var q = (this.clientsQuery || '').trim().toLowerCase();
		var seenIps = {};
		var seenMacs = {};
		var enriched = devs.map(function(d) {
			var inv = (d.ip && invByIp[d.ip]) || (d.mac ? invByMac[String(d.mac).toLowerCase()] : null);
			var mac = d.mac || (inv && inv.mac) || '';
			var ip = d.ip || (inv && inv.ip) || '';
			if (ip) seenIps[ip] = true;
			if (mac) seenMacs[String(mac).toLowerCase()] = true;
			var rawHost = (inv && inv.host) || '';
			var vendor = (inv && inv.vendor) || '';
			var name = rawHost || vendor || d.name || '';
			var blocked = !!(d.blocked || (inv && inv.blocked));
			var isNew = !!(inv && inv.is_new);
			var online = (typeof d.online === 'boolean') ? d.online : (inv && typeof inv.online === 'boolean' ? inv.online : true);
			var d_dn = Number(d.direct_dn != null ? d.direct_dn : (d.direct || 0));
			var d_up = Number(d.direct_up || 0);
			var p_dn = honkOn ? Number(d.proxy_dn != null ? d.proxy_dn : (d.proxy || 0)) : 0;
			var p_up = honkOn ? Number(d.proxy_up || 0) : 0;
			var directTot = Number(d.direct != null ? d.direct : (d_dn + d_up));
			var proxyTot = honkOn ? Number(d.proxy != null ? d.proxy : (p_dn + p_up)) : 0;
			var tot = honkOn ? Number(d.total != null ? d.total : (directTot + proxyTot)) : directTot;
			var ddBps = Number(d.direct_dn_bps || 0);
			var duBps = Number(d.direct_up_bps || 0);
			var pdBps = honkOn ? Number(d.proxy_dn_bps || 0) : 0;
			var puBps = honkOn ? Number(d.proxy_up_bps || 0) : 0;
			return {
				raw: d,
				ip: ip,
				mac: mac,
				rawHost: rawHost,
				host: rawHost,
				vendor: vendor,
				device_type: (inv && inv.device_type) || d.device_type || '',
				icon: (inv && inv.icon != null) ? inv.icon : (d.icon || ''),
				name: name,
				online: online,
				blocked: blocked,
				is_new: isNew,
				total: tot,
				direct: directTot,
				proxy: proxyTot,
				direct_dn: d_dn,
				direct_up: d_up,
				proxy_dn: p_dn,
				proxy_up: p_up,
				dn_bps: Number(d.dn_bps || (ddBps + pdBps)),
				up_bps: Number(d.up_bps || (duBps + puBps)),
				direct_dn_bps: ddBps,
				direct_up_bps: duBps,
				proxy_dn_bps: pdBps,
				proxy_up_bps: puBps,
				conns: Number(d.conns || 0),
				rule: d.rule || null
			};
		});

		// Merge zero-traffic blocked or pending unknown devices from inventory so they remain recoverable
		(this.devInv || []).forEach(function(d) {
			if (!d || (!d.blocked && !d.is_new)) return;
			var mac = d.mac || '';
			var macKey = mac.toLowerCase();
			var ip = d.ip || '';
			if ((macKey && seenMacs[macKey]) || (ip && seenIps[ip])) return;
			if (macKey) seenMacs[macKey] = true;
			if (ip) seenIps[ip] = true;
			var rawHost = d.host || '';
			var vendor = d.vendor || '';
			enriched.push({
				raw: d,
				ip: ip,
				mac: mac,
				rawHost: rawHost,
				host: rawHost,
				vendor: vendor,
				device_type: d.device_type || '',
				icon: d.icon || '',
				name: rawHost || vendor || ip || mac,
				online: d.online !== false,
				blocked: !!d.blocked,
				is_new: !!d.is_new,
				total: 0,
				direct: 0,
				proxy: 0,
				direct_dn: 0,
				direct_up: 0,
				proxy_dn: 0,
				proxy_up: 0,
				dn_bps: 0,
				up_bps: 0,
				direct_dn_bps: 0,
				direct_up_bps: 0,
				proxy_dn_bps: 0,
				proxy_up_bps: 0,
				conns: 0,
				rule: null
			});
		});

		var filtered = enriched.filter(function(d) {
			if (self.clientsFilter === 'proxy') {
				if (!(honkOn && (d.proxy > 0 || (d.proxy_dn_bps + d.proxy_up_bps) > 0))) return false;
			} else if (self.clientsFilter === 'direct') {
				if (!(d.direct > 0 || (d.direct_dn_bps + d.direct_up_bps) > 0)) return false;
			} else if (self.clientsFilter === 'limits') {
				var r = d.rule;
				var hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
				if (!d.blocked && !hasRule) return false;
			}
			if (q) {
				var hay = ((d.name || '') + ' ' + (d.ip || '') + ' ' + (d.mac || '')).toLowerCase();
				if (hay.indexOf(q) === -1) return false;
			}
			return true;
		});

		var sortMode = this.clientsSort || 'total_desc';
		filtered.sort(function(a, b) {
			var ra = a.dn_bps + a.up_bps;
			var rb = b.dn_bps + b.up_bps;
			if (sortMode === 'total_asc') return (a.total - b.total) || (rb - ra);
			if (sortMode === 'proxy_desc') return (b.proxy - a.proxy) || (b.total - a.total);
			if (sortMode === 'proxy_asc') return (a.proxy - b.proxy) || (a.total - b.total);
			if (sortMode === 'direct_desc') return (b.direct - a.direct) || (b.total - a.total);
			if (sortMode === 'direct_asc') return (a.direct - b.direct) || (a.total - b.total);
			if (sortMode === 'live_desc') return (rb - ra) || (b.total - a.total);
			return (b.total - a.total) || (rb - ra);
		});

		var shown = filtered.slice(0, cfg.h >= 3 ? 60 : 18);
		if (!shown.length) {
			cancelTweensWithPrefix(this._tweens, 'cl-');
			var emptyMsg = (q || self.clientsFilter !== 'all')
				? Ltxt('当前筛选条件下暂无匹配终端', 'No matching clients for current filter')
				: Ltxt('暂无活跃终端数据（等待采样或设备上线）', 'No active client telemetry yet');
			if (listEl._emptySig !== emptyMsg || !listEl.firstElementChild) {
				listEl._emptySig = emptyMsg;
				listEl.innerHTML = '<div class="clients-empty">' + emptyMsg + '</div>';
			}
			return;
		}
		listEl._emptySig = '';

		var scaleDim = (sortMode.indexOf('proxy_') === 0) ? 'proxy' : ((sortMode.indexOf('direct_') === 0) ? 'direct' : 'total');
		var maxDim = 1;
		for (var i = 0; i < shown.length; i++) {
			var mv = shown[i][scaleDim];
			if (mv > maxDim) maxDim = mv;
		}

		var rangeTag = this.getRangeLabel();
		var directLbl = T('common.direct');
		var proxyLbl = T('common.proxy');
		var offlineLbl = T('common.offline');
		var idleLbl = Ltxt('空闲 · 0 B/s', 'Idle · 0 B/s');

		var usedKeys = {};
		var shownKeys = new Array(shown.length);
		var keepMap = {};
		for (var ki = 0; ki < shown.length; ki++) {
			var kd = shown[ki];
			var baseKey = (kd.mac ? String(kd.mac).toLowerCase() : '') || String(kd.ip || '') || ('dev-' + ki);
			var cKey = usedKeys[baseKey] ? (baseKey + '#' + ki) : baseKey;
			usedKeys[baseKey] = true;
			shownKeys[ki] = cKey;
			keepMap[cKey] = true;
		}

		var nodeByKey = {};
		var staleNodes = [];
		var children = listEl.children;
		for (var ci = 0; ci < children.length; ci++) {
			var ch = children[ci];
			var ek = ch.getAttribute ? ch.getAttribute('data-client-key') : '';
			if (ek && keepMap[ek] && !nodeByKey[ek] && ch._refs) {
				nodeByKey[ek] = ch;
			} else {
				staleNodes.push(ch);
			}
		}
		for (var si = 0; si < staleNodes.length; si++) {
			var stale = staleNodes[si];
			var sk = stale.getAttribute ? stale.getAttribute('data-client-key') : '';
			if (sk && !keepMap[sk]) {
				cancelTween(this._tweens, 'cl-dn:' + sk);
				cancelTween(this._tweens, 'cl-up:' + sk);
			}
			if (stale.parentNode === listEl) listEl.removeChild(stale);
		}

		var isHoveringList = !!(listEl.matches && listEl.matches(':hover'));
		for (var idx = 0; idx < shown.length; idx++) {
			var d = shown[idx];
			var key = shownKeys[idx];
			var el = nodeByKey[key];
			if (!el) {
				el = this._createClientCardEl(key);
			}
			this._patchClientCardEl(el, key, d, maxDim, scaleDim, honkOn, rangeTag, directLbl, proxyLbl, offlineLbl, idleLbl);
			if (el.parentNode !== listEl) {
				if (isHoveringList) {
					listEl.appendChild(el);
				} else {
					var curAtIdx = listEl.children[idx];
					listEl.insertBefore(el, curAtIdx || null);
				}
			} else if (!isHoveringList) {
				var curAtIdx2 = listEl.children[idx];
				if (curAtIdx2 !== el) {
					listEl.insertBefore(el, curAtIdx2 || null);
				}
			}
		}
	},

	_createClientCardEl: function(key) {
		var el = document.createElement('div');
		el.className = 'client-card';
		el.setAttribute('role', 'button');
		el.setAttribute('tabindex', '0');
		el.setAttribute('data-client-key', key);
		el.innerHTML =
			'<div class="client-id">' +
				'<span class="zora-ico-badge is-hero" aria-hidden="true"></span>' +
				'<div class="client-id-text">' +
					'<span class="client-name"></span>' +
					'<span class="client-sub mono tabular"></span>' +
				'</div>' +
			'</div>' +
			'<div class="client-bar-zone client-mid">' +
				'<div class="client-bar-top">' +
					'<div class="luminous-track" aria-hidden="true">' +
						'<div class="luminous-fill" style="width:0%">' +
							'<span class="seg-dd" style="width:0%;display:none"></span>' +
							'<span class="seg-du" style="width:0%;display:none"></span>' +
							'<span class="seg-pd" style="width:0%;display:none"></span>' +
							'<span class="seg-pu" style="width:0%;display:none"></span>' +
						'</div>' +
					'</div>' +
				'</div>' +
				'<div class="client-split-meta tabular">' +
					'<span class="client-split-item" data-cl="dir-item"><span class="split-dot is-dir"></span><span class="client-split-k" data-cl="dir-k"></span> <strong class="tabular" data-cl="dir-v"></strong><span class="client-split-sub tabular" data-cl="dir-sub"></span></span>' +
					'<span class="client-split-item" data-cl="prx-item"><span class="split-dot is-prx"></span><span class="client-split-k" data-cl="prx-k"></span> <strong class="tabular" data-cl="prx-v"></strong><span class="client-split-sub tabular" data-cl="prx-sub"></span></span>' +
				'</div>' +
			'</div>' +
			'<div class="client-metrics tabular">' +
				'<div class="client-rate tabular">' +
					'<span class="client-state-dot is-idle" aria-hidden="true"></span>' +
					'<span class="client-rate-live" style="display:none">↓ <span class="tabular" data-cl="r-dn"></span> · ↑ <span class="tabular" data-cl="r-up"></span></span>' +
					'<span class="is-idle" data-cl="r-state"></span>' +
				'</div>' +
				'<div class="client-total tabular"><span data-cl="tot-txt"></span><span class="client-chevron" aria-hidden="true">' + SVG_CHEVRON_RIGHT + '</span></div>' +
			'</div>';

		el._refs = {
			idWrap: el.querySelector('.client-id'),
			badgeEl: el.querySelector('.client-id').firstElementChild,
			badgeSig: '',
			nameEl: el.querySelector('.client-name'),
			subEl: el.querySelector('.client-sub'),
			barTop: el.querySelector('.client-bar-top'),
			fillEl: el.querySelector('.luminous-fill'),
			segDD: el.querySelector('.seg-dd'),
			segDU: el.querySelector('.seg-du'),
			segPD: el.querySelector('.seg-pd'),
			segPU: el.querySelector('.seg-pu'),
			pillEl: null,
			pillSig: '',
			splitMeta: el.querySelector('.client-split-meta'),
			dirK: el.querySelector('[data-cl="dir-k"]'),
			dirV: el.querySelector('[data-cl="dir-v"]'),
			dirSub: el.querySelector('[data-cl="dir-sub"]'),
			prxItem: el.querySelector('[data-cl="prx-item"]'),
			prxK: el.querySelector('[data-cl="prx-k"]'),
			prxV: el.querySelector('[data-cl="prx-v"]'),
			prxSub: el.querySelector('[data-cl="prx-sub"]'),
			rateWrap: el.querySelector('.client-rate'),
			rateDot: el.querySelector('.client-state-dot'),
			rateLive: el.querySelector('.client-rate-live'),
			rateDn: el.querySelector('[data-cl="r-dn"]'),
			rateUp: el.querySelector('[data-cl="r-up"]'),
			rateState: el.querySelector('[data-cl="r-state"]'),
			totTxt: el.querySelector('[data-cl="tot-txt"]')
		};
		return el;
	},

	_patchClientCardEl: function(el, key, d, maxDim, scaleDim, honkOn, rangeTag, directLbl, proxyLbl, offlineLbl, idleLbl) {
		var refs = el._refs;
		el._dev = d;

		var tot = d.total;
		var proxy = honkOn ? d.proxy : 0;
		var liveBps = d.dn_bps + d.up_bps;
		var directLive = d.direct_dn_bps + d.direct_up_bps;
		var proxyLive = honkOn ? (d.proxy_dn_bps + d.proxy_up_bps) : 0;

		var dimVal = d[scaleDim];
		var fillPct = dimVal > 0 ? Math.max(8, Math.min(100, Math.round(dimVal * 100 / maxDim))) : 0;
		var segSum = d.direct_dn + d.direct_up + (honkOn ? (d.proxy_dn + d.proxy_up) : 0);
		var pDD = segSum > 0 ? (d.direct_dn * 100 / segSum) : 0;
		var pDU = segSum > 0 ? (d.direct_up * 100 / segSum) : 0;
		var pPD = (honkOn && segSum > 0) ? (d.proxy_dn * 100 / segSum) : 0;
		var pPU = (honkOn && segSum > 0) ? (d.proxy_up * 100 / segSum) : 0;

		var isOffline = (d.online === false && liveBps === 0);
		el.classList.toggle('is-offline', isOffline);
		el.classList.toggle('is-active', liveBps > 0);

		var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac;
		var subCompact = (d.ip ? d.ip : (d.mac ? d.mac : '-')) + ' · ' + d.conns + ' CT';
		var fullTip = [dispName, d.ip, d.mac, d.conns + ' CT'].filter(Boolean).join(' · ');

		setAttrIf(el, 'title', fullTip);
		setAttrIf(el, 'data-open-ip', d.ip || '');
		setAttrIf(el, 'data-open-mac', d.mac || '');
		setAttrIf(el, 'data-total', String(d.total));
		setAttrIf(el, 'data-direct', String(d.direct));
		setAttrIf(el, 'data-proxy', String(proxy));
		setAttrIf(el, 'data-live', String(liveBps));

		var devInfo = this.devInfoFor(d);
		var badgeSig = zicons.resolveDeviceKey(devInfo);
		if (refs.badgeSig !== badgeSig) {
			refs.badgeSig = badgeSig;
			var tmp = document.createElement('div');
			tmp.innerHTML = zicons.deviceBadgeHTML(devInfo, 32, 'is-hero');
			var newBadge = tmp.firstElementChild;
			if (newBadge && refs.badgeEl && refs.badgeEl.parentNode === refs.idWrap) {
				refs.idWrap.replaceChild(newBadge, refs.badgeEl);
				refs.badgeEl = newBadge;
			}
		}

		setTextIf(refs.nameEl, dispName);
		setTextIf(refs.subEl, subCompact);

		setStyleIf(refs.fillEl, 'width', fillPct + '%');
		setStyleIf(refs.fillEl, 'opacity', fillPct > 0 ? '' : '0');
		refs.fillEl.classList.toggle('is-blocked', !!d.blocked);
		setStyleIf(refs.segDD, 'width', pDD.toFixed(1) + '%');
		setStyleIf(refs.segDD, 'display', pDD > 0 ? '' : 'none');
		setStyleIf(refs.segDU, 'width', pDU.toFixed(1) + '%');
		setStyleIf(refs.segDU, 'display', pDU > 0 ? '' : 'none');
		setStyleIf(refs.segPD, 'width', pPD.toFixed(1) + '%');
		setStyleIf(refs.segPD, 'display', pPD > 0 ? '' : 'none');
		setStyleIf(refs.segPU, 'width', pPU.toFixed(1) + '%');
		setStyleIf(refs.segPU, 'display', pPU > 0 ? '' : 'none');

		var r = d.rule;
		var hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
		var pillKind = d.blocked ? 'blocked' : (hasRule ? 'limit' : (d.is_new ? 'new' : ''));
		var limTxt = hasRule ? ((r.down_mbps || 0) > 0 ? ('↓' + r.down_mbps + 'M') : ((r.up_mbps || 0) > 0 ? ('↑' + r.up_mbps + 'M') : ('CT ' + r.ct_limit))) : '';
		var pillSig = pillKind ? (pillKind + '|' + limTxt + '|' + (d.ip || '') + '|' + (d.mac || '') + '|' + zi18n.getLang()) : '';
		if (refs.pillSig !== pillSig) {
			refs.pillSig = pillSig;
			if (refs.pillEl && refs.pillEl.parentNode === refs.barTop) {
				refs.barTop.removeChild(refs.pillEl);
				refs.pillEl = null;
			}
			if (pillKind) {
				var pBtn = document.createElement('button');
				pBtn.type = 'button';
				pBtn.style.cursor = 'pointer';
				if (pillKind === 'blocked') {
					pBtn.className = 'flow-status-pill is-blocked';
					pBtn.setAttribute('data-open-ip', d.ip || '');
					pBtn.setAttribute('data-open-mac', d.mac || '');
					pBtn.title = Ltxt('点击打开设备详情解除断网', 'Click to inspect & unblock');
					pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('已断网', 'Blocked');
				} else if (pillKind === 'limit') {
					pBtn.className = 'flow-status-pill is-limit-glass';
					pBtn.setAttribute('data-limit-ip', d.ip || '');
					pBtn.setAttribute('data-limit-mac', d.mac || '');
					pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('限速 ', 'Limit ') + esc(limTxt);
				} else {
					pBtn.className = 'flow-status-pill is-new';
					pBtn.setAttribute('data-open-ip', d.ip || '');
					pBtn.setAttribute('data-open-mac', d.mac || '');
					pBtn.title = Ltxt('点击打开设备详情审核准入', 'Click to inspect & review device');
					pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('待准入', 'Pending');
				}
				refs.barTop.appendChild(pBtn);
				refs.pillEl = pBtn;
			}
		}

		var splitTip = directLbl + ' ' + fmtBytes(d.direct) + ' (↓ ' + fmtBytes(d.direct_dn) + ' · ↑ ' + fmtBytes(d.direct_up) + ')' +
			(honkOn ? (' · ' + proxyLbl + ' ' + fmtBytes(proxy) + ' (↓ ' + fmtBytes(d.proxy_dn) + ' · ↑ ' + fmtBytes(d.proxy_up) + ')') : '');
		setTitleIf(refs.splitMeta, splitTip);
		setTextIf(refs.dirK, directLbl);
		setTextIf(refs.dirV, fmtBytes(d.direct));
		setTextIf(refs.dirSub, '↓' + fmtBytesCompact(d.direct_dn) + ' ↑' + fmtBytesCompact(d.direct_up));

		setStyleIf(refs.prxItem, 'display', honkOn ? '' : 'none');
		if (honkOn) {
			setTextIf(refs.prxK, proxyLbl);
			setTextIf(refs.prxV, fmtBytes(proxy));
			setTextIf(refs.prxSub, '↓' + fmtBytesCompact(d.proxy_dn) + ' ↑' + fmtBytesCompact(d.proxy_up));
		}

		var rateTip = (honkOn && liveBps > 0 && (directLive > 0 || proxyLive > 0))
			? (directLbl + ' ' + fmtRate(directLive) + ' · ' + proxyLbl + ' ' + fmtRate(proxyLive))
			: '';
		setTitleIf(refs.rateWrap, rateTip);

		if (liveBps > 0) {
			setClassIf(refs.rateDot, 'client-state-dot is-active');
			setStyleIf(refs.rateLive, 'display', '');
			setStyleIf(refs.rateState, 'display', 'none');
			tweenNum(this._tweens, 'cl-dn:' + key, refs.rateDn, d.dn_bps, fmtRate, 240);
			tweenNum(this._tweens, 'cl-up:' + key, refs.rateUp, d.up_bps, fmtRate, 240);
		} else {
			cancelTween(this._tweens, 'cl-dn:' + key);
			cancelTween(this._tweens, 'cl-up:' + key);
			setClassIf(refs.rateDot, 'client-state-dot ' + (isOffline ? 'is-offline' : 'is-idle'));
			setStyleIf(refs.rateLive, 'display', 'none');
			setStyleIf(refs.rateState, 'display', '');
			setClassIf(refs.rateState, isOffline ? 'is-offline' : 'is-idle');
			setTextIf(refs.rateState, isOffline ? offlineLbl : idleLbl);
		}

		setTextIf(refs.totTxt, rangeTag + ' ' + fmtBytes(tot));
	},

	syncUptimeClock: function(sec) {
		var n = Number(sec);
		if (sec == null || !isFinite(n) || n < 0) return;
		this._uptimeBaseSec = Math.floor(n);
		this._uptimeSyncedAt = Date.now();
		if (!this._uptimeTimer) this.startUptimeTicker();
	},

	getCurrentUptimeSec: function(fallbackSec) {
		if (this._uptimeBaseSec != null && this._uptimeSyncedAt) {
			return this._uptimeBaseSec + Math.max(0, Math.floor((Date.now() - this._uptimeSyncedAt) / 1000));
		}
		var fb = Number(fallbackSec);
		return (fallbackSec != null && isFinite(fb) && fb >= 0) ? Math.floor(fb) : null;
	},

	tickUptimeDisplay: function() {
		if (this.rootEl && !document.body.contains(this.rootEl)) {
			this.stopUptimeTicker();
			this.disconnectCardObserver();
			cancelAllTweens(this._tweens);
			return;
		}
		if (document.hidden || this.surface !== 'dashboard') return;
		if (this._uptimeBaseSec == null || !this._uptimeSyncedAt) return;
		var upEl = this.byId('zora-gw-uptime');
		if (!upEl) return;
		var curSec = this._uptimeBaseSec + Math.max(0, Math.floor((Date.now() - this._uptimeSyncedAt) / 1000));
		setTextIf(upEl, fmtUptime(curSec));
	},

	startUptimeTicker: function() {
		this.stopUptimeTicker();
		var self = this;
		this._uptimeTimer = setInterval(function() {
			self.tickUptimeDisplay();
		}, 1000);
	},

	stopUptimeTicker: function() {
		if (this._uptimeTimer) {
			clearInterval(this._uptimeTimer);
			this._uptimeTimer = null;
		}
	},

	updateOrbCard: function() {
		var d = this.dash || {};
		var h = this.health || {};
		var gw = h.gateway || {};
		var mem = h.memory || {};
		var sysm = h.system || {};
		var ct = h.conntrack || {};
		var sto = gw.storage || {};
		var svcs = Array.isArray(h.services) ? h.services : [];

		var orb = this.byId('zora-orb');
		var title = this.byId('zora-orb-title');
		var verEl = this.byId('zora-orb-ver');
		var updPill = this.byId('zora-orb-upd-pill');
		var statusPill = this.byId('zora-orb-status-pill');
		var hwLine = this.byId('zora-orb-hw-line');
		var specsEl = this.byId('zora-orb-specs');
		var liveTag = this.byId('zora-orb-live-tag');
		var ipv6Btn = this.byId('zora-act-ipv6');
		var panicBtn = this.byId('zora-act-panic');

		var mismatch = (d.health_ok === false);
		var panicOn = !!d.panic_on;
		var gwState = (mismatch || panicOn) ? 'mismatch' : 'healthy';
		if (orb) {
			setAttrIf(orb, 'data-gw-state', gwState);
			setAttrIf(orb, 'data-orb-state', gwState);
		}
		var orbMeta = zrpc.getWidgetMeta('orb');
		setTextIf(title, (orbMeta && orbMeta.title) || Ltxt('网关', 'Gateway'));

		var curVer = (this.updateInfo && this.updateInfo.current) || d.version || h.version || '3.7.0';
		setTextIf(verEl, 'v' + curVer);
		if (updPill) {
			if (this.updateInfo && this.updateInfo.has_update && this.updateInfo.latest) {
				if (updPill.hidden) updPill.hidden = false;
				setTextIf(updPill, '↑ v' + this.updateInfo.latest);
				setTitleIf(updPill, T('update.available') + ': v' + this.updateInfo.latest);
			} else if (!updPill.hidden) {
				updPill.hidden = true;
			}
		}

		if (statusPill) {
			var stColor = 'var(--ok)';
			var stLabel = T('common.healthy');
			if (panicOn) {
				stColor = 'var(--danger)';
				stLabel = T('common.lockdown');
			} else if (mismatch) {
				stColor = 'var(--warn)';
				stLabel = T('common.drift');
			}
			var stSig = stColor + '|' + stLabel;
			if (statusPill.getAttribute('data-st-sig') !== stSig) {
				statusPill.setAttribute('data-st-sig', stSig);
				setClassIf(statusPill, 'zora-card-status');
				setStyleIf(statusPill, 'color', stColor);
				statusPill.innerHTML = '<span class="zora-status-dot"></span><span>' + esc(stLabel) + '</span>';
			}
		}

		var rawUpS = (gw.uptime_s != null) ? gw.uptime_s : ((sysm.uptime_s != null) ? sysm.uptime_s : d.uptime_s);
		if (rawUpS != null && this._uptimeBaseSec == null) {
			this.syncUptimeClock(rawUpS);
		}
		var curUpSec = this.getCurrentUptimeSec(rawUpS);

		if (hwLine) {
			var hw = fmtOrbHwInfo(gw);
			var hwTxt = hw.line || ('Load ' + (sysm.load1 || '--') + ' · Up ' + fmtUptime(curUpSec != null ? curUpSec : 0));
			setTextIf(hwLine, hwTxt);
			if (hw.title) setTitleIf(hwLine, hw.title);
		}

		if (specsEl) {
			var cpuRaw = gw.cpu_pct != null ? gw.cpu_pct : sysm.cpu_pct;
			var cpuPct = Math.max(0, Math.min(100, Number(cpuRaw) || 0));
			var tempVal = gw.temp_c != null ? gw.temp_c : sysm.temp_c;
			var cpuSub = (tempVal != null) ? (tempVal + '°C') : ('Load ' + (sysm.load1 || '--'));
			var cpuTone = cpuPct >= 85 ? 'is-danger' : (cpuPct >= 65 ? 'is-warn' : 'is-accent');

			var usedKb = Number(mem.used_kb) || 0;
			var totKb = Number(mem.total_kb) || 0;
			var ramPct = mem.pct != null ? Math.max(0, Math.min(100, Number(mem.pct) || 0))
				: (totKb > 0 ? Math.round((usedKb / totKb) * 1000) / 10 : 0);
			var ramSub = totKb >= 1048576
				? ((usedKb / 1048576).toFixed(1) + '/' + (totKb / 1048576).toFixed(1) + ' GB')
				: (Math.round(usedKb / 1024) + '/' + (totKb > 0 ? Math.round(totKb / 1024) : '--') + 'M');
			var ramTone = ramPct >= 85 ? 'is-danger' : (ramPct >= 70 ? 'is-warn' : 'is-ok');

			var ctCount = ct.count != null ? Number(ct.count) : null;
			var ctPct = ct.pct != null ? Math.max(0, Math.min(100, Number(ct.pct) || 0)) : 0;
			var romPct = (sto && sto.pct != null) ? Math.round(Number(sto.pct)) : null;
			var ctSub = (ct.pct != null ? (ctPct + '%') : '--') + (romPct != null ? (' · ROM ' + romPct + '%') : '');
			var ctTone = ctPct >= 80 ? 'is-danger' : (ctPct >= 60 ? 'is-warn' : 'is-accent');

			var upVal = fmtUptime(curUpSec != null ? curUpSec : 0);
			var onlineDev = d.devices_online != null ? Number(d.devices_online) : null;
			var totalDev = d.devices_total != null ? Number(d.devices_total) : null;
			var oomCnt = Number(sysm.oom_count) || 0;
			var devTxt = (onlineDev != null && totalDev != null) ? (Ltxt('终端 ', 'Clients ') + onlineDev + '/' + totalDev) : Ltxt('终端 --', 'Clients --');
			var upSub = oomCnt > 0 ? ('OOM ' + oomCnt + ' · ' + devTxt) : devTxt;
			var devPct = (onlineDev != null && totalDev > 0) ? Math.min(100, Math.round((onlineDev / totalDev) * 100)) : 0;

			var wanDev = gw.wan_dev || 'wan';
			var wanIp = gw.wan_ip || '';
			var wanUp = (gw.wan_up !== false) && !!wanIp;
			var locTxt = '';
			if (gw.wan_loc && typeof gw.wan_loc === 'object') {
				locTxt = [gw.wan_loc.province, gw.wan_loc.city].filter(function(x) { return x && x !== '0'; }).join('') || gw.wan_loc.cc || '';
			} else if (gw.wan_loc) {
				locTxt = String(gw.wan_loc);
			}
			var ispTxt = [locTxt, gw.wan_isp || (gw.wan_loc && typeof gw.wan_loc === 'object' ? gw.wan_loc.isp : '')].filter(Boolean).join(' · ');
			var cnMs = (gw.wan_latency && gw.wan_latency.cn_ms != null) ? gw.wan_latency.cn_ms : gw.wan_latency_ms;
			var hasPing = (cnMs != null && isFinite(Number(cnMs)));
			var wanMeta = [ispTxt, hasPing ? (Math.round(Number(cnMs)) + 'ms') : ''].filter(Boolean).join(' · ');

			var lanIp = gw.lan_ip || window.location.hostname || '--';
			var svcMap = {};
			for (var si = 0; si < svcs.length; si++) {
				if (svcs[si] && svcs[si].id) svcMap[svcs[si].id] = svcs[si];
			}
			var svcDefs = [
				{ id: 'honk',    lbl: 'Honk',  sec: 'qos' },
				{ id: 'qosmate', lbl: 'QoS',   sec: 'qos' },
				{ id: 'wghome',  lbl: 'WG',    sec: 'wg' },
				{ id: 'lucky',   lbl: 'Lucky', sec: 'guard' },
				{ id: 'dnsmasq', lbl: 'DNS',   sec: 'guard' }
			];
			var svcHtml = svcDefs.map(function(def) {
				var item = svcMap[def.id];
				var isKnown = !!item;
				var ok = isKnown && !!item.ok;
				var cls = !isKnown ? 'is-idle' : (ok ? 'is-ok' : 'is-down');
				var tip = isKnown ? ((item.label || def.lbl) + ': ' + (item.detail || (ok ? 'running' : 'stopped'))) : (def.lbl + ': --');
				return '<button type="button" class="orb-svc-chip ' + cls + '" data-cap-sec="' + def.sec + '" title="' + esc(tip + Ltxt(' · 点击进入设置', ' · Open Settings')) + '"><i class="orb-svc-dot" aria-hidden="true"></i>' + def.lbl + '</button>';
			}).join('') + '<button type="button" class="orb-svc-chip orb-svc-all" data-orb-svc-all="1" title="' + esc(Ltxt('查看全部运行服务探针', 'View all services')) + '">···</button>';

			var stun = this._orbStun || gw.stun || null;
			var stunBusy = !!this._orbStunBusy;
			var natDotCls = 'is-idle';
			var natStatusHtml = '';
			if (stunBusy) {
				natStatusHtml = '<span class="orb-nat-val is-idle">' + esc(Ltxt('检测中…', 'Probing…')) + '</span>';
			} else if (stun && stun.fullcone === true) {
				natDotCls = 'is-ok';
				var okCnt = stun.ok_count != null
					? Number(stun.ok_count)
					: (Array.isArray(stun.results) ? stun.results.filter(function(r) { return r && r.ok; }).length : null);
				var totCnt = stun.total_count != null
					? Number(stun.total_count)
					: (Array.isArray(stun.results) ? stun.results.length : null);
				var ratioTxt = (okCnt != null && totCnt != null && totCnt > 0) ? (okCnt + '/' + totCnt) : '';
				natStatusHtml =
					'<span class="orb-nat-val is-ok" title="' + esc(stun.verdict || 'Fullcone (NAT1)') + '">Fullcone (NAT1)</span>' +
					(ratioTxt ? ('<span class="orb-net-meta mono">' + esc(ratioTxt) + '</span>') : '');
			} else if (stun && stun.ok && !stun.fullcone) {
				natDotCls = 'is-warn';
				var uPorts = Number(stun.unique_ports) || 0;
				var portTxt = uPorts > 0 ? ('(' + uPorts + Ltxt(' 端口', ' ports') + ')') : '';
				natStatusHtml =
					'<span class="orb-nat-val is-warn" title="' + esc(stun.verdict || 'Symmetric') + '">Symmetric</span>' +
					(portTxt ? ('<span class="orb-net-meta">' + esc(portTxt) + '</span>') : '');
			} else if (stun) {
				natStatusHtml = '<span class="orb-nat-val is-idle" title="' + esc(stun.verdict || stun.error || '') + '">' + esc(Ltxt('探测失败', 'Inconclusive')) + '</span>';
			} else {
				natStatusHtml = '<span class="orb-net-empty">' + esc(Ltxt('未检测', 'Not probed')) + '</span>';
			}
			var stunBtnLabel = stun ? Ltxt('重测', 'Re-test') : Ltxt('检测', 'Probe');

			var lang = zi18n.getLang();
			if (!specsEl._refs || specsEl.getAttribute('data-gw-lang') !== lang) {
				specsEl.innerHTML =
					'<div class="orb-metric-grid tabular" id="zora-gw-specs-root">' +
						'<div class="orb-metric-cell">' +
							'<div class="orb-metric-top"><span class="orb-metric-k">CPU</span><span class="orb-metric-v tabular" id="zora-gw-cpu-val">--</span></div>' +
							'<div class="orb-metric-sub" data-gw="cpu-sub">--</div>' +
							'<div class="orb-mini-bar"><span class="orb-mini-fill is-accent" data-gw="cpu-fill" style="width:0%"></span></div>' +
						'</div>' +
						'<div class="orb-metric-cell">' +
							'<div class="orb-metric-top"><span class="orb-metric-k">' + esc(Ltxt('内存', 'Memory')) + '</span><span class="orb-metric-v tabular" id="zora-gw-ram-val">--</span></div>' +
							'<div class="orb-metric-sub" data-gw="ram-sub">--</div>' +
							'<div class="orb-mini-bar"><span class="orb-mini-fill is-ok" data-gw="ram-fill" style="width:0%"></span></div>' +
						'</div>' +
						'<div class="orb-metric-cell">' +
							'<div class="orb-metric-top"><span class="orb-metric-k">' + esc(Ltxt('连接 / 存储', 'Conn / Disk')) + '</span><span class="orb-metric-v tabular" id="zora-gw-ct-val">CT --</span></div>' +
							'<div class="orb-metric-sub" data-gw="ct-sub">--</div>' +
							'<div class="orb-mini-bar"><span class="orb-mini-fill is-accent" data-gw="ct-fill" style="width:0%"></span></div>' +
						'</div>' +
						'<div class="orb-metric-cell">' +
							'<div class="orb-metric-top"><span class="orb-metric-k">' + esc(Ltxt('运行时长', 'Uptime')) + '</span><span class="orb-metric-v tabular" id="zora-gw-uptime">--</span></div>' +
							'<div class="orb-metric-sub" data-gw="up-sub">--</div>' +
							'<div class="orb-mini-bar"><span class="orb-mini-fill is-ok" data-gw="dev-fill" style="width:0%"></span></div>' +
						'</div>' +
					'</div>' +
					'<div class="orb-net-rows">' +
						'<div class="orb-net-row">' +
							'<span class="orb-net-k"><i class="orb-dot is-wan" data-gw="wan-dot" aria-hidden="true"></i><span data-gw="wan-lbl">WAN · wan</span></span>' +
							'<span class="orb-net-v tabular">' +
								'<span data-gw="wan-ip-slot"></span>' +
								'<span class="orb-net-meta tabular" data-gw="wan-meta" style="display:none"><span data-gw="wan-isp"></span><span data-gw="wan-sep" style="display:none"> · </span><span class="tabular" id="zora-gw-ping" style="display:none"></span></span>' +
							'</span>' +
						'</div>' +
						'<div class="orb-net-row">' +
							'<span class="orb-net-k"><i class="orb-dot is-lan" aria-hidden="true"></i>LAN · <span class="mono" data-gw="lan-ip">--</span></span>' +
							'<div class="orb-svc-dots" id="zora-orb-svc-dots"></div>' +
						'</div>' +
						'<div class="orb-net-row">' +
							'<span class="orb-net-k"><span class="orb-dot is-nat is-idle" data-gw="nat-dot" aria-hidden="true"></span>NAT · STUN</span>' +
							'<span class="orb-net-v tabular">' +
								'<span data-gw="nat-status" style="display:inline-flex;align-items:center;gap:6px;"></span>' +
								'<button type="button" class="orb-stun-btn" data-orb-stun="1" data-gw="stun-btn"></button>' +
							'</span>' +
						'</div>' +
					'</div>';
				specsEl.setAttribute('data-gw-lang', lang);
				specsEl._refs = {
					cpuVal: specsEl.querySelector('#zora-gw-cpu-val'),
					cpuSub: specsEl.querySelector('[data-gw="cpu-sub"]'),
					cpuFill: specsEl.querySelector('[data-gw="cpu-fill"]'),
					ramVal: specsEl.querySelector('#zora-gw-ram-val'),
					ramSub: specsEl.querySelector('[data-gw="ram-sub"]'),
					ramFill: specsEl.querySelector('[data-gw="ram-fill"]'),
					ctVal: specsEl.querySelector('#zora-gw-ct-val'),
					ctSub: specsEl.querySelector('[data-gw="ct-sub"]'),
					ctFill: specsEl.querySelector('[data-gw="ct-fill"]'),
					upVal: specsEl.querySelector('#zora-gw-uptime'),
					upSub: specsEl.querySelector('[data-gw="up-sub"]'),
					devFill: specsEl.querySelector('[data-gw="dev-fill"]'),
					wanDot: specsEl.querySelector('[data-gw="wan-dot"]'),
					wanLbl: specsEl.querySelector('[data-gw="wan-lbl"]'),
					wanIpSlot: specsEl.querySelector('[data-gw="wan-ip-slot"]'),
					wanIpSig: null,
					wanMeta: specsEl.querySelector('[data-gw="wan-meta"]'),
					wanIsp: specsEl.querySelector('[data-gw="wan-isp"]'),
					wanSep: specsEl.querySelector('[data-gw="wan-sep"]'),
					wanPing: specsEl.querySelector('#zora-gw-ping'),
					lanIp: specsEl.querySelector('[data-gw="lan-ip"]'),
					svcDots: specsEl.querySelector('#zora-orb-svc-dots'),
					svcHtmlSig: null,
					natDot: specsEl.querySelector('[data-gw="nat-dot"]'),
					natStatus: specsEl.querySelector('[data-gw="nat-status"]'),
					natHtmlSig: null,
					stunBtn: specsEl.querySelector('[data-gw="stun-btn"]')
				};
			}

			var gr = specsEl._refs;
			if (cpuRaw != null) {
				tweenNum(this._tweens, 'gw-cpu', gr.cpuVal, cpuPct, function(v) { return Math.round(v) + '%'; }, 240);
			} else {
				cancelTween(this._tweens, 'gw-cpu');
				setTextIf(gr.cpuVal, '--');
			}
			setTextIf(gr.cpuSub, cpuSub);
			setClassIf(gr.cpuFill, 'orb-mini-fill ' + cpuTone);
			setStyleIf(gr.cpuFill, 'width', cpuPct.toFixed(1) + '%');

			if (totKb > 0) {
				tweenNum(this._tweens, 'gw-ram', gr.ramVal, ramPct, function(v) { return Math.round(v) + '%'; }, 240);
			} else {
				cancelTween(this._tweens, 'gw-ram');
				setTextIf(gr.ramVal, '--');
			}
			setTextIf(gr.ramSub, ramSub);
			setClassIf(gr.ramFill, 'orb-mini-fill ' + ramTone);
			setStyleIf(gr.ramFill, 'width', ramPct.toFixed(1) + '%');

			if (ctCount != null) {
				tweenNum(this._tweens, 'gw-ct', gr.ctVal, ctCount, function(v) { return 'CT ' + Math.round(v); }, 240);
			} else {
				cancelTween(this._tweens, 'gw-ct');
				setTextIf(gr.ctVal, 'CT --');
			}
			setTextIf(gr.ctSub, ctSub);
			setClassIf(gr.ctFill, 'orb-mini-fill ' + ctTone);
			setStyleIf(gr.ctFill, 'width', ctPct.toFixed(1) + '%');

			setTextIf(gr.upVal, upVal);
			setTextIf(gr.upSub, upSub);
			setClassIf(gr.upSub, 'orb-metric-sub' + (oomCnt > 0 ? ' is-warn' : ''));
			setStyleIf(gr.devFill, 'width', devPct + '%');

			setClassIf(gr.wanDot, 'orb-dot is-wan' + (wanUp ? '' : ' is-down'));
			setTextIf(gr.wanLbl, 'WAN · ' + wanDev);

			var wanIpSig = wanIp + '|' + lang;
			if (gr.wanIpSig !== wanIpSig) {
				gr.wanIpSig = wanIpSig;
				gr.wanIpSlot.innerHTML = wanIp
					? ('<button type="button" class="orb-net-copy mono" id="zora-orb-wan-copy" data-copy-ip="' + esc(wanIp) + '" title="' + esc(Ltxt('点击复制 WAN IP: ', 'Copy WAN IP: ') + wanIp) + '">' + esc(wanIp) + '</button>')
					: '<span class="orb-net-empty">' + esc(Ltxt('未分配', 'Unassigned')) + '</span>';
			}

			if (wanMeta) {
				setStyleIf(gr.wanMeta, 'display', '');
				setTitleIf(gr.wanMeta, wanMeta);
				setTextIf(gr.wanIsp, ispTxt);
				setStyleIf(gr.wanSep, 'display', (ispTxt && hasPing) ? '' : 'none');
				if (hasPing) {
					setStyleIf(gr.wanPing, 'display', '');
					tweenNum(this._tweens, 'gw-ping', gr.wanPing, Number(cnMs), function(v) { return Math.round(v) + 'ms'; }, 240);
				} else {
					cancelTween(this._tweens, 'gw-ping');
					setStyleIf(gr.wanPing, 'display', 'none');
				}
			} else {
				cancelTween(this._tweens, 'gw-ping');
				setStyleIf(gr.wanMeta, 'display', 'none');
			}

			setTextIf(gr.lanIp, lanIp);
			if (gr.svcHtmlSig !== svcHtml) {
				gr.svcHtmlSig = svcHtml;
				gr.svcDots.innerHTML = svcHtml;
			}

			setClassIf(gr.natDot, 'orb-dot is-nat ' + natDotCls);
			if (gr.natHtmlSig !== natStatusHtml) {
				gr.natHtmlSig = natStatusHtml;
				gr.natStatus.innerHTML = natStatusHtml;
			}
			setTextIf(gr.stunBtn, stunBtnLabel);
			if (gr.stunBtn.disabled !== stunBusy) gr.stunBtn.disabled = stunBusy;
		}

		setTextIf(liveTag, this.livePaused ? T('common.paused') : (this.pollSec + 's ' + T('common.live')));
		if (ipv6Btn) ipv6Btn.classList.toggle('is-on', !!d.ipv6_on);
		if (panicBtn) panicBtn.classList.toggle('is-on', panicOn);
	},

	buildTrendDetailHtml: function(item, isDirectOnly) {
		return '<span class="ztd-time" style="white-space:nowrap;flex-shrink:0;">' + esc(this.formatTrendDetailTitle(item.pt.label)) + '</span>' +
			'<span class="ztd-sep" style="flex-shrink:0;">·</span>' +
			'<span class="ztd-total" style="white-space:nowrap;flex-shrink:0;"><strong>' + fmtBytes(item.tot) + '</strong></span>' +
			'<span class="ztd-seg" style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><span class="cbd-dot is-direct"></span>↓' + fmtBytesCompact(item.dd) + ' ↑' + fmtBytesCompact(item.du) + '</span>' +
			(!isDirectOnly ? ('<span class="ztd-seg" style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><span class="cbd-dot is-proxy"></span>↓' + fmtBytesCompact(item.pd) + ' ↑' + fmtBytesCompact(item.pu) + '</span>') : '') +
			'<span class="ztd-drill-link" style="flex-shrink:0;">' + Ltxt('明细 ', 'By Client ') + SVG_CHEVRON_RIGHT + '</span>';
	},

	updateTrendHeader: function() {
		var rngBtn = this.byId('zora-tr-range-btn');
		setTextIf(rngBtn, this.getRangePillText());
		var mBtn = this.byId('zora-tr-mode-btn');
		setTextIf(mBtn, this.trendMode === 'direct' ? Ltxt('仅直连', 'Direct') : Ltxt('四维', '4-Way'));
	},

	updateTrendCard: function(isFastTick) {
		var box = this.byId('zora-trend-body');
		if (!box) return;
		var existingBars = this.byId('zora-trend-bars');
		if (isFastTick && ((existingBars && existingBars.matches && existingBars.matches(':hover')) || (document.activeElement && box.contains(document.activeElement))))
			return;
		var self = this;
		var cfg = this.getWidgetCfg('trend') || { w: 6, h: 2 };
		var stageH = cfg.h === 1 ? 84 : (cfg.h === 3 ? 228 : 142);
		var lang = zi18n.getLang();

		var t = this.trafficTrend || {};
		var series = Array.isArray(t.series) ? t.series : [];
		if (!series.length && Array.isArray(t.daily) && t.daily.length) {
			series = t.daily.slice().reverse().map(function(pt) {
				return {
					label: (pt.day || '').slice(5),
					key: pt.day,
					du: pt.du || 0, dd: pt.dd || 0, pu: pt.pu || 0, pd: pt.pd || 0
				};
			});
		}

		var hasHourly = series.some(function(pt) {
			var lb = String(pt.label || '');
			return /^\d{2}$/.test(lb) || /^\d{2}-\d{2}\s+\d{2}$/.test(lb);
		});
		var isHourly = series.length ? hasHourly : (this.trafficRange === 'today' || this.trafficRange === 'yesterday');
		var granEl = this.byId('zora-tr-gran');
		var granTxt = isHourly ? Ltxt('按小时', 'Hourly') : Ltxt('按天', 'Daily');
		if (granEl && granEl.textContent !== granTxt) granEl.textContent = granTxt;

		if (!series.length) {
			this._trendState = null;
			this.trendSelectedIdx = null;
			var emptySig = 'empty:' + lang;
			if (box._lastTrendSig !== emptySig || !box.firstElementChild) {
				box._lastTrendSig = emptySig;
				box._trendStructSig = '';
				box._trendRefs = null;
				box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无当前时间段趋势采样数据', 'No trend samples for selected range') + '</div>';
			}
			return;
		}

		var honkOn = this.isHonkRunning();
		var isDirectOnly = (this.trendMode === 'direct') || !honkOn;
		var rawMax = 0;
		var peakIdx = 0;
		var latestNonZeroIdx = -1;
		var ptsSumDD = 0, ptsSumDU = 0, ptsSumPD = 0, ptsSumPU = 0;

		var pts = series.map(function(pt, idx) {
			var dd = Number(pt.dd || 0);
			var du = Number(pt.du || 0);
			var pd = isDirectOnly ? 0 : Number(pt.pd || 0);
			var pu = isDirectOnly ? 0 : Number(pt.pu || 0);
			var tot = dd + du + pd + pu;
			ptsSumDD += dd; ptsSumDU += du;
			ptsSumPD += pd; ptsSumPU += pu;
			if (tot > rawMax) { rawMax = tot; peakIdx = idx; }
			if (tot > 0) latestNonZeroIdx = idx;
			return { pt: pt, dd: dd, du: du, pd: pd, pu: pu, tot: tot };
		});

		var axisMax = rawMax > 0 ? rawMax : 1024;
		var activeIdx = (latestNonZeroIdx >= 0) ? latestNonZeroIdx : peakIdx;
		if (this.trendSelectedIdx != null && this.trendSelectedIdx >= 0 && this.trendSelectedIdx < pts.length) {
			activeIdx = this.trendSelectedIdx;
		}

		var sumObj = t.summary || {};
		var sDD = Number(sumObj.direct_dn != null ? sumObj.direct_dn : ptsSumDD);
		var sDU = Number(sumObj.direct_up != null ? sumObj.direct_up : ptsSumDU);
		var sPD = isDirectOnly ? 0 : Number(sumObj.proxy_dn != null ? sumObj.proxy_dn : ptsSumPD);
		var sPU = isDirectOnly ? 0 : Number(sumObj.proxy_up != null ? sumObj.proxy_up : ptsSumPU);
		if (sDD + sDU + sPD + sPU === 0 && rawMax > 0) {
			sDD = ptsSumDD; sDU = ptsSumDU; sPD = ptsSumPD; sPU = ptsSumPU;
		}
		var sDirect = sDD + sDU;
		var sProxy = sPD + sPU;
		var sTotal = sDirect + sProxy;

		var loadedRange = t.range || this.trafficRange || 'today';
		var rangeLabel = this.getRangeLabel();
		var isNarrow = (window.innerWidth <= 760) || (cfg.w <= 4);
		var maxTicks = isNarrow ? 5 : (cfg.w >= 12 ? 12 : 8);
		var stride = pts.length <= 10 ? 1 : Math.max(1, Math.ceil(pts.length / maxTicks));
		var peakLabel = pts[peakIdx] ? this.formatTrendXLabel(pts[peakIdx].pt.label) : '--';

		var labelsSig = pts.map(function(item) {
			return (item.pt.key || '') + ':' + (item.pt.label || '');
		}).join('|');
		var structSig = [loadedRange, isDirectOnly ? 1 : 0, lang, cfg.w, cfg.h, isNarrow ? 1 : 0, pts.length, labelsSig].join('\x1d');
		var valsSig = pts.map(function(item) {
			return item.dd + ',' + item.du + ',' + item.pd + ',' + item.pu;
		}).join(';');
		var trendSig = [structSig, rangeLabel, activeIdx, peakIdx, sDD, sDU, sPD, sPU, valsSig].join('\x1d');

		if (box._lastTrendSig === trendSig && box._trendRefs && existingBars) {
			return;
		}

		var totalLblTxt = rangeLabel + Ltxt('总流量', ' Total');
		var dirSubTitle = '↓ ' + fmtBytes(sDD) + ' · ↑ ' + fmtBytes(sDU);
		var dirSubText = '↓' + fmtBytesCompact(sDD) + ' ↑' + fmtBytesCompact(sDU);
		var prxSubTitle = '↓ ' + fmtBytes(sPD) + ' · ↑ ' + fmtBytes(sPU);
		var prxSubText = '↓' + fmtBytesCompact(sPD) + ' ↑' + fmtBytesCompact(sPU);
		var peakTitle = rawMax > 0 ? (peakLabel + ' · ' + fmtBytes(rawMax)) : '0 B';
		var peakText = rawMax > 0 ? (peakLabel + ' · ' + fmtBytesCompact(rawMax)) : '0 B';

		if (box._trendStructSig === structSig && box._trendRefs && existingBars) {
			var tr = box._trendRefs;
			setTextIf(tr.kpiTotalLbl, totalLblTxt);
			setTextIf(tr.kpiTotalVal, fmtBytes(sTotal));
			setTextIf(tr.kpiDirectVal, fmtBytes(sDirect));
			if (tr.kpiDirectSub) {
				setTextIf(tr.kpiDirectSub, dirSubText);
				setAttrIf(tr.kpiDirectSub, 'title', dirSubTitle);
			}
			if (!isDirectOnly) {
				setTextIf(tr.kpiProxyVal, fmtBytes(sProxy));
				if (tr.kpiProxySub) {
					setTextIf(tr.kpiProxySub, prxSubText);
					setAttrIf(tr.kpiProxySub, 'title', prxSubTitle);
				}
			}
			if (tr.kpiPeakVal) {
				setTextIf(tr.kpiPeakVal, peakText);
				setAttrIf(tr.kpiPeakVal, 'title', peakTitle);
			}

			setTextIf(tr.yMax, fmtBytes(axisMax));
			setTextIf(tr.yTwoThirds, fmtBytes(axisMax * 2 / 3));
			setTextIf(tr.yOneThird, fmtBytes(axisMax / 3));

			var hoveringBars = !!(existingBars.matches && existingBars.matches(':hover'));
			var focusIdx = activeIdx;
			if (hoveringBars) {
				var hoveredCol = existingBars.querySelector('.zora-trend-col:hover') || existingBars.querySelector('.zora-trend-col.is-active');
				if (hoveredCol) {
					var hIdx = Number(hoveredCol.getAttribute('data-trend-idx'));
					if (hIdx >= 0 && hIdx < pts.length) focusIdx = hIdx;
				}
			}

			for (var i = 0; i < pts.length; i++) {
				var pItem = pts[i];
				var cr = tr.cols[i];
				if (!cr) continue;
				var pPct = pItem.tot > 0 ? Math.max(3, Math.min(100, (pItem.tot / axisMax) * 100)) : 0;
				var pPctStr = pPct.toFixed(1) + '%';
				var showTop = pItem.tot > 0 && ((pts.length <= 10) || (i === peakIdx));
				var pAria = self.formatTrendDetailTitle(pItem.pt.label) + ' ' + T('common.total') + ' ' + fmtBytes(pItem.tot) + ' ' + T('common.direct') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(pItem.dd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(pItem.du) + (isDirectOnly ? '' : (' ' + T('common.proxy') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(pItem.pd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(pItem.pu)));
				setAttrIf(cr.col, 'aria-label', pAria);
				if (!hoveringBars) cr.col.classList.toggle('is-active', i === activeIdx);

				if (cr.topVal) {
					if (showTop) {
						setStyleIf(cr.topVal, 'display', '');
						if (cr.topVal.style.getPropertyValue('--bar-h') !== pPctStr) cr.topVal.style.setProperty('--bar-h', pPctStr);
						setTextIf(cr.topVal, fmtBytes(pItem.tot));
					} else {
						setStyleIf(cr.topVal, 'display', 'none');
					}
				}

				if (cr.stack) {
					setStyleIf(cr.stack, 'height', pPct > 0 ? pPctStr : '0%');
					setStyleIf(cr.stack, 'opacity', pPct > 0 ? '' : '0');
				}

				var patchSeg = function(segEl, val) {
					if (!segEl) return;
					if (pItem.tot > 0 && val > 0) {
						var sh = (val * 100 / pItem.tot).toFixed(1) + '%';
						setStyleIf(segEl, 'display', '');
						setStyleIf(segEl, 'height', sh);
					} else {
						setStyleIf(segEl, 'display', 'none');
						setStyleIf(segEl, 'height', '0%');
					}
				};
				patchSeg(cr.segPU, pItem.pu);
				patchSeg(cr.segPD, pItem.pd);
				patchSeg(cr.segDU, pItem.du);
				patchSeg(cr.segDD, pItem.dd);
			}

			this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
			var focusItem = pts[focusIdx] || pts[0];
			if (tr.detailEl && focusItem) {
				var detHtml = this.buildTrendDetailHtml(focusItem, isDirectOnly);
				if (tr.detailEl._lastHtml !== detHtml) {
					tr.detailEl.innerHTML = detHtml;
					tr.detailEl._lastHtml = detHtml;
				}
			}
			box._lastTrendSig = trendSig;
			return;
		}

		var kpiHtml =
			'<div class="zora-trend-kpis tabular">' +
				'<div class="zora-trend-kpi">' +
					'<span class="zora-kpi-lbl" data-tk="tot-lbl">' + esc(totalLblTxt) + '</span>' +
					'<span class="zora-kpi-val" data-tk="tot-val">' + fmtBytes(sTotal) + '</span>' +
				'</div>' +
				'<div class="zora-trend-kpi">' +
					'<span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span>' +
					'<span class="zora-kpi-val" data-tk="dir-val">' + fmtBytes(sDirect) + '</span>' +
					'<span class="zora-kpi-sub" data-tk="dir-sub" title="' + esc(dirSubTitle) + '">' + dirSubText + '</span>' +
				'</div>' +
				(!isDirectOnly ? (
					'<div class="zora-trend-kpi">' +
						'<span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span>' +
						'<span class="zora-kpi-val" data-tk="prx-val">' + fmtBytes(sProxy) + '</span>' +
						'<span class="zora-kpi-sub" data-tk="prx-sub" title="' + esc(prxSubTitle) + '">' + prxSubText + '</span>' +
					'</div>'
				) : '') +
				'<div class="zora-trend-kpi">' +
					'<span class="zora-kpi-lbl">' + Ltxt('峰值时段', 'Peak Bucket') + '</span>' +
					'<span class="zora-kpi-val" data-tk="peak-val" title="' + esc(peakTitle) + '">' + esc(peakText) + '</span>' +
				'</div>' +
			'</div>';

		var barsHtml = pts.map(function(item, idx) {
			var pct = item.tot > 0 ? Math.max(3, Math.min(100, (item.tot / axisMax) * 100)) : 0;
			var pctStr = pct.toFixed(2) + '%';
			var showTopVal = item.tot > 0 && ((pts.length <= 10) || (idx === peakIdx));
			var segStyle = function(val) {
				return (item.tot > 0 && val > 0)
					? ('height:' + (val * 100 / item.tot).toFixed(2) + '%')
					: 'height:0%;display:none';
			};
			var segsHtml =
				'<span class="zora-bar-seg is-pu" style="' + segStyle(item.pu) + '"></span>' +
				'<span class="zora-bar-seg is-pd" style="' + segStyle(item.pd) + '"></span>' +
				'<span class="zora-bar-seg is-du" style="' + segStyle(item.du) + '"></span>' +
				'<span class="zora-bar-seg is-dd" style="' + segStyle(item.dd) + '"></span>';
			var aria = self.formatTrendDetailTitle(item.pt.label) + ' ' + T('common.total') + ' ' + fmtBytes(item.tot) + ' ' + T('common.direct') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(item.dd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(item.du) + (isDirectOnly ? '' : (' ' + T('common.proxy') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(item.pd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(item.pu)));
			return '<div class="zora-trend-col' + (idx === activeIdx ? ' is-active' : '') + '" data-trend-idx="' + idx + '" tabindex="0" role="button" aria-label="' + esc(aria) + '">' +
				'<span class="zora-bar-top-val tabular" style="--bar-h:' + pctStr + (showTopVal ? '' : ';display:none') + '">' + (showTopVal ? fmtBytes(item.tot) : '') + '</span>' +
				'<div class="zora-bar-stack" style="height:' + (pct > 0 ? pctStr : '0%') + (pct > 0 ? '' : ';opacity:0') + '">' + segsHtml + '</div>' +
			'</div>';
		}).join('');

		var xaxisHtml = pts.map(function(item, idx) {
			var show = (idx === 0) || (idx === pts.length - 1) || (idx % stride === 0 && (pts.length - 1 - idx) >= Math.max(1, Math.floor(stride * 0.55)));
			var cls = 'zora-xaxis-tick tabular' + (idx === 0 ? ' is-first' : '') + (idx === pts.length - 1 ? ' is-last' : '');
			return '<span class="' + cls + '">' + (show ? esc(self.formatTrendXLabel(item.pt.label)) : '') + '</span>';
		}).join('');

		box.innerHTML =
			'<div class="zora-trend-chart" id="zora-trend-chart" data-loaded-range="' + esc(loadedRange) + '">' +
				kpiHtml +
				'<div class="zora-trend-detail tabular" id="zora-trend-detail" style="flex-wrap:nowrap;overflow:hidden;gap:7px;"></div>' +
				'<div class="zora-trend-plot">' +
					'<div class="zora-trend-yaxis tabular">' +
						'<span data-ty="max">' + fmtBytes(axisMax) + '</span>' +
						'<span data-ty="two">' + fmtBytes(axisMax * 2 / 3) + '</span>' +
						'<span data-ty="one">' + fmtBytes(axisMax / 3) + '</span>' +
						'<span>0</span>' +
					'</div>' +
					'<div class="zora-trend-bars-wrap">' +
						'<div class="zora-trend-stage" style="height:' + stageH + 'px;">' +
							'<div class="zora-trend-gridlines">' +
								'<div class="zora-trend-gridline" style="bottom:100%"></div>' +
								'<div class="zora-trend-gridline" style="bottom:66.67%"></div>' +
								'<div class="zora-trend-gridline" style="bottom:33.33%"></div>' +
								'<div class="zora-trend-gridline is-base" style="bottom:0"></div>' +
							'</div>' +
							'<div class="zora-trend-bars" id="zora-trend-bars">' + barsHtml + '</div>' +
						'</div>' +
						'<div class="zora-trend-xaxis">' + xaxisHtml + '</div>' +
					'</div>' +
				'</div>' +
			'</div>';

		var colNodes = box.querySelectorAll('#zora-trend-bars > .zora-trend-col');
		var colRefs = [];
		for (var ci = 0; ci < colNodes.length; ci++) {
			var cEl = colNodes[ci];
			colRefs.push({
				col: cEl,
				topVal: cEl.querySelector('.zora-bar-top-val'),
				stack: cEl.querySelector('.zora-bar-stack'),
				segPU: cEl.querySelector('.zora-bar-seg.is-pu'),
				segPD: cEl.querySelector('.zora-bar-seg.is-pd'),
				segDU: cEl.querySelector('.zora-bar-seg.is-du'),
				segDD: cEl.querySelector('.zora-bar-seg.is-dd')
			});
		}

		var detailEl = box.querySelector('#zora-trend-detail');
		box._trendRefs = {
			kpiTotalLbl: box.querySelector('[data-tk="tot-lbl"]'),
			kpiTotalVal: box.querySelector('[data-tk="tot-val"]'),
			kpiDirectVal: box.querySelector('[data-tk="dir-val"]'),
			kpiDirectSub: box.querySelector('[data-tk="dir-sub"]'),
			kpiProxyVal: box.querySelector('[data-tk="prx-val"]'),
			kpiProxySub: box.querySelector('[data-tk="prx-sub"]'),
			kpiPeakVal: box.querySelector('[data-tk="peak-val"]'),
			yMax: box.querySelector('[data-ty="max"]'),
			yTwoThirds: box.querySelector('[data-ty="two"]'),
			yOneThird: box.querySelector('[data-ty="one"]'),
			detailEl: detailEl,
			cols: colRefs
		};
		box._trendStructSig = structSig;
		box._lastTrendSig = trendSig;

		this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
		var item = pts[activeIdx] || pts[0];
		if (detailEl && item) {
			var initDetHtml = this.buildTrendDetailHtml(item, isDirectOnly);
			detailEl.innerHTML = initDetHtml;
			detailEl._lastHtml = initDetHtml;
		}
	},

	updateAppsHeader: function() {
		if (this.cardEls.apps) {
			this.cardEls.apps.querySelectorAll('[data-app-rng]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-app-rng') === this.appsRange);
			}, this);
			this.cardEls.apps.querySelectorAll('[data-app-mode]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-app-mode') === this.appsViewMode);
			}, this);
		}
	},

	updateAppsCard: function() {
		var box = this.byId('zora-apps-body');
		if (!box) return;
		var self = this;
		var lang = zi18n.getLang();

		if (this.appsViewMode === 'device') {
			cancelTweensWithPrefix(this._tweens, 'app-b:');
			box._lastAppsEmptySig = '';
			var devs = (this.appStats && Array.isArray(this.appStats.dev)) ? this.appStats.dev : [];
			if (!devs.length) {
				var devEmptySig = 'device:empty:' + lang;
				if (box._lastAppsDevSig === devEmptySig && box.firstElementChild) return;
				box._lastAppsDevSig = devEmptySig;
				box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无已识别的终端应用流量', 'No recognized per-device app traffic yet') + '</div>';
				return;
			}
			var topDevs = devs.slice(0, 20);
			var devEntries = topDevs.map(function(d) {
				var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac || '-';
				var devInfo = self.devInfoFor(d);
				var iconKey = zicons.resolveDeviceKey(devInfo);
				var topApps = Array.isArray(d.apps) ? d.apps.slice(0, 3) : [];
				return { d: d, dispName: dispName, devInfo: devInfo, iconKey: iconKey, topApps: topApps };
			});
			var devSig = 'device:' + lang + ':' + devEntries.map(function(ent) {
				var d = ent.d;
				var apSig = ent.topApps.map(function(ap) {
					return [ap.app || ap.name || '', ap.class || '', Number(ap.bytes || 0)].join(',');
				}).join(';');
				return [d.ip || '', d.mac || '', ent.dispName, d.vendor || '', ent.iconKey, Number(d.bytes || 0), apSig].join('\x1f');
			}).join('\x1e');
			if (box._lastAppsDevSig === devSig && box.firstElementChild) return;

			var prevDevScroll = box.scrollTop;
			var maxDevBytes = Math.max(1, topDevs[0].bytes || 1);
			box.innerHTML = '<div class="zora-app-list">' + devEntries.map(function(ent) {
				var d = ent.d;
				var dispName = ent.dispName;
				var subIp = (d.ip && dispName !== d.ip) ? d.ip : '';
				var pct = Math.max(4, Math.round((d.bytes || 0) * 100 / maxDevBytes));
				var topApps = ent.topApps;
				return '<div class="zora-apps-dev-card" role="button" tabindex="0" data-dev-ip="' + esc(d.ip || '') + '" data-dev-mac="' + esc(d.mac || '') + '" data-dev-name="' + esc(dispName) + '" data-dev-vendor="' + esc(d.vendor || '') + '">' +
					'<div class="zora-app-row">' +
						zicons.deviceBadgeHTML(ent.devInfo, 30) +
						'<div class="zora-app-mid">' +
							'<div class="zora-app-top">' +
								'<span class="zora-app-name">' + esc(dispName) + '</span>' +
								(subIp ? '<span class="zora-apps-sub mono">' + esc(subIp) + '</span>' : '') +
								'<span class="zora-app-bytes mono tabular">' + fmtBytes(d.bytes || 0) + '</span>' +
							'</div>' +
							'<div class="zora-app-track"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--accent)"></div></div>' +
						'</div>' +
					'</div>' +
					(topApps.length ? (
						'<div class="zora-apps-chips">' + topApps.map(function(ap) {
							var rawApp = ap.app || ap.name || '';
							var aDisp = formatAppName(rawApp) || rawApp;
							return '<span class="zora-apps-chip">' + zicons.appBadgeHTML(rawApp, ap.class || '', 16, 'is-micro') + '<span>' + esc(aDisp) + '</span><span class="mono tabular">' + fmtBytesCompact(ap.bytes || 0) + '</span></span>';
						}).join('') + '</div>'
					) : '') +
				'</div>';
			}).join('') + '</div>';
			box._lastAppsDevSig = devSig;
			box.scrollTop = prevDevScroll;
			return;
		}

		box._lastAppsDevSig = '';
		var apps = (this.appStats && Array.isArray(this.appStats.apps)) ? this.appStats.apps : [];
		if (!apps.length) {
			cancelTweensWithPrefix(this._tweens, 'app-b:');
			var appEmptySig = 'app:empty:' + lang;
			if (box._lastAppsEmptySig === appEmptySig && box.firstElementChild) return;
			box._lastAppsEmptySig = appEmptySig;
			box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无已识别的应用流量（仅统计可信特征匹配）', 'No recognized app traffic yet') + '</div>';
			return;
		}
		box._lastAppsEmptySig = '';
		var dscpByApp = {};
		(this.qosRules || []).forEach(function(r) {
			if (r.app) dscpByApp[r.app] = r.action === 'block' ? 'BLOCK' : String(r.dscp || 'cs0').toUpperCase();
		});
		var proxySet = {};
		((this.appStats && Array.isArray(this.appStats.proxy)) ? this.appStats.proxy : []).forEach(function(p) {
			if (p && p.name && (p.bytes || 0) > 0) proxySet[p.name] = true;
		});
		var perApp = (this.appStats && this.appStats.per_app && typeof this.appStats.per_app === 'object') ? this.appStats.per_app : {};

		var top = apps.slice(0, 20);
		var maxBytes = Math.max(1, top[0].bytes || 1);

		var listEl = box.querySelector('.zora-app-list[data-apps-mode="app"]');
		if (!listEl) {
			box.innerHTML = '';
			listEl = document.createElement('div');
			listEl.className = 'zora-app-list';
			listEl.setAttribute('data-apps-mode', 'app');
			box.appendChild(listEl);
		}

		var keepMap = {};
		var topKeys = new Array(top.length);
		var usedKeys = {};
		for (var ki = 0; ki < top.length; ki++) {
			var baseAppKey = String(top[ki].name || ('app-' + ki));
			var appKey = usedKeys[baseAppKey] ? (baseAppKey + '#' + ki) : baseAppKey;
			usedKeys[baseAppKey] = true;
			topKeys[ki] = appKey;
			keepMap[appKey] = true;
		}

		var nodeByKey = {};
		var staleNodes = [];
		var children = listEl.children;
		for (var ci = 0; ci < children.length; ci++) {
			var ch = children[ci];
			var ek = ch.getAttribute ? ch.getAttribute('data-app-key') : '';
			if (ek && keepMap[ek] && !nodeByKey[ek] && ch._refs) {
				nodeByKey[ek] = ch;
			} else {
				staleNodes.push(ch);
			}
		}
		for (var si = 0; si < staleNodes.length; si++) {
			var stale = staleNodes[si];
			var sk = stale.getAttribute ? stale.getAttribute('data-app-key') : '';
			if (sk && !keepMap[sk]) cancelTween(this._tweens, 'app-b:' + sk);
			if (stale.parentNode === listEl) listEl.removeChild(stale);
		}

		var isHoveringApps = !!(listEl.matches && listEl.matches(':hover'));
		for (var idx = 0; idx < top.length; idx++) {
			var a = top[idx];
			var key = topKeys[idx];
			var dispName = formatAppName(a.name) || a.name;
			var barColor = proxySet[a.name] ? 'var(--proxy-down)' : 'var(--accent)';
			var pct = Math.max(4, Math.round((a.bytes || 0) * 100 / maxBytes));
			var dscpTag = dscpByApp[a.name] || '';
			var appDevs = Array.isArray(perApp[a.name]) ? perApp[a.name] : [];

			var el = nodeByKey[key];
			if (!el) {
				el = document.createElement('div');
				el.className = 'zora-app-item';
				el.setAttribute('data-app-key', key);
				el.innerHTML =
					'<div class="zora-app-row is-clickable" role="button" tabindex="0">' +
						'<span class="zora-ico-badge" aria-hidden="true"></span>' +
						'<div class="zora-app-mid">' +
							'<div class="zora-app-top">' +
								'<span class="zora-app-name"></span>' +
								'<span class="badge-pill mono" data-app="dscp" style="display:none"></span>' +
								'<span class="zora-apps-sub tabular" data-app="sub" style="display:none"></span>' +
								'<span class="zora-app-bytes mono tabular"></span>' +
								'<span class="zora-app-chev">' + SVG_CHEVRON_RIGHT + '</span>' +
							'</div>' +
							'<div class="zora-app-track"><div class="zora-app-fill" style="width:0%"></div></div>' +
						'</div>' +
					'</div>';
				var rowEl = el.firstElementChild;
				el._refs = {
					rowEl: rowEl,
					badgeEl: rowEl.firstElementChild,
					badgeSig: '',
					nameEl: el.querySelector('.zora-app-name'),
					dscpEl: el.querySelector('[data-app="dscp"]'),
					subEl: el.querySelector('[data-app="sub"]'),
					bytesEl: el.querySelector('.zora-app-bytes'),
					fillEl: el.querySelector('.zora-app-fill')
				};
			}

			var ar = el._refs;
			setAttrIf(ar.rowEl, 'data-open-app', a.name || '');
			setAttrIf(ar.rowEl, 'data-open-app-class', a.class || '');

			var badgeSig = (a.name || '') + '|' + (a.class || '');
			if (ar.badgeSig !== badgeSig) {
				ar.badgeSig = badgeSig;
				var tmp = document.createElement('div');
				tmp.innerHTML = zicons.appBadgeHTML(a.name, a.class || '', 30);
				var newBadge = tmp.firstElementChild;
				if (newBadge && ar.badgeEl && ar.badgeEl.parentNode === ar.rowEl) {
					ar.rowEl.replaceChild(newBadge, ar.badgeEl);
					ar.badgeEl = newBadge;
				}
			}

			setTextIf(ar.nameEl, dispName);

			if (dscpTag) {
				setStyleIf(ar.dscpEl, 'display', '');
				setClassIf(ar.dscpEl, 'badge-pill ' + (dscpTag === 'BLOCK' ? 'is-danger' : 'is-accent') + ' mono');
				setTextIf(ar.dscpEl, dscpTag);
			} else {
				setStyleIf(ar.dscpEl, 'display', 'none');
			}

			if (appDevs.length) {
				setStyleIf(ar.subEl, 'display', '');
				setTextIf(ar.subEl, T('apps.dev_count', { n: appDevs.length }));
			} else {
				setStyleIf(ar.subEl, 'display', 'none');
			}

			tweenNum(this._tweens, 'app-b:' + key, ar.bytesEl, Number(a.bytes) || 0, fmtBytes, 240);
			setStyleIf(ar.fillEl, 'width', pct + '%');
			setStyleIf(ar.fillEl, 'background', barColor);

			if (el.parentNode !== listEl) {
				if (isHoveringApps) {
					listEl.appendChild(el);
				} else {
					var curAtIdx = listEl.children[idx];
					listEl.insertBefore(el, curAtIdx || null);
				}
			} else if (!isHoveringApps) {
				var curAtIdx2 = listEl.children[idx];
				if (curAtIdx2 !== el) {
					listEl.insertBefore(el, curAtIdx2 || null);
				}
			}
		}
	},

	updateEventsCard: function() {
		var stack = this.byId('zora-events-stack');
		if (!stack) return;
		var d = this.dash || {};
		var sc = this.selfcheck || {};
		var ir = this.ingressRadar || {};
		var mismatch = (d.health_ok === false) || (sc.ok === false);
		var blockedIps = Number(d.ips_blocked || 0);
		var logs = (this.logEntries || []).slice(0, 50);

		var pending = Array.isArray(ir.pending) ? ir.pending : [];
		var countries = Array.isArray(ir.countries) ? ir.countries : [];
		var recentBlocks = Array.isArray(ir.recent_blocks) ? ir.recent_blocks : [];
		var shownBlocks = recentBlocks.slice(0, 50);
		var activeBlockCnt = (ir.active_blocks != null) ? Number(ir.active_blocks) : recentBlocks.length;
		var feedRuleCnt = (ir.feed_rules != null) ? Number(ir.feed_rules) : Math.max(0, blockedIps - activeBlockCnt);
		var fail24h = (ir.fail_24h != null) ? Number(ir.fail_24h) : Number(d.logins_fail_24h || 0);
		var auto24h = (ir.auto_24h != null) ? Number(ir.auto_24h) : Number(d.ips_auto || 0);
		var arp24h = Number(d.arp_24h || 0);
		var realipOk = (ir.realip_ok !== false);

		var okCnt = 0, failCnt = 0;
		logs.forEach(function(e) {
			if (e.result === 'success') okCnt++;
			else if (e.result === 'failure') failCnt++;
		});

		var defaultTab = pending.length > 0 ? 'pending' : 'audit';
		var activeTab = this._eventsTabPicked ? (this.eventsTab || defaultTab) : defaultTab;
		this.eventsTab = activeTab;

		var tabsEl = this.byId('zora-ev-tabs');
		if (tabsEl) {
			tabsEl.querySelectorAll('[data-ev-tab]').forEach(function(b) {
				var k = b.getAttribute('data-ev-tab');
				b.classList.toggle('is-active', k === activeTab);
				if (k === 'pending') {
					var pendLbl = pending.length > 0 ? (Ltxt('待审', 'Pending') + ' (' + pending.length + ')') : Ltxt('待审', 'Pending');
					if (b.textContent !== pendLbl) b.textContent = pendLbl;
				}
			});
		}

		var nftDetail = '';
		var failing = Array.isArray(d.health_failing) ? d.health_failing : [];
		failing.forEach(function(c) {
			if (c.id === 'nftset') nftDetail = c.detail || '';
		});
		if (!nftDetail && failing.length) nftDetail = failing[0].detail || failing[0].id || '';
		if (!nftDetail) {
			(sc.checks || []).forEach(function(c) {
				if (c.id === 'nftset' && !c.ok) nftDetail = c.detail;
			});
		}

		var lang = zi18n.getLang();
		var tabDataSig = '';
		if (activeTab === 'pending') {
			tabDataSig = pending.slice(0, 50).map(function(p) {
				return [p.mac || '', p.ip || '', p.host || '', p.vendor || ''].join('\x1f');
			}).join('\x1e');
		} else if (activeTab === 'attacks') {
			tabDataSig =
				countries.map(function(c) { return (c.cc || '') + ':' + Number(c.count || 0); }).join(',') + '|' +
				shownBlocks.map(function(b) {
					return [b.ip || '', b.user || '', b.note || '', b.cc || '', b.source || '', b.ts || '', b.expires || ''].join('\x1f');
				}).join('\x1e');
		} else {
			tabDataSig = logs.map(function(e) {
				return [e.result || '', e.kind || '', e.ip || '', e.user || '', e.note || e.detail || e.msg || '', e.ts || ''].join('\x1f');
			}).join('\x1e');
		}
		var evSig = [
			lang, activeTab, mismatch ? 1 : 0, nftDetail, blockedIps, activeBlockCnt, feedRuleCnt,
			fail24h, auto24h, arp24h, realipOk ? 1 : 0,
			d.devices_online || 0, d.devices_total || 0,
			pending.length, tabDataSig
		].join('\x1d');
		if (stack._lastEventsSig === evSig && stack.firstElementChild) return;

		var ipsFmt = blockedIps.toLocaleString ? blockedIps.toLocaleString('en-US') : String(blockedIps);
		var feedFmt = feedRuleCnt.toLocaleString ? feedRuleCnt.toLocaleString('en-US') : String(feedRuleCnt);
		var moreLogsHtml =
			'<button type="button" class="zora-ev-more-link" data-ev-open-logs="1">' +
				esc(Ltxt('查看完整历史日志 →', 'View full logs →')) +
			'</button>';

		var healHtml =
			'<div id="zora-sunburst-heal" class="zora-heal-banner ' + (mismatch ? 'is-warn' : 'is-ok') + '" role="button" tabindex="0" title="' + esc(mismatch ? (nftDetail || Ltxt('点击刷新防火墙规则', 'Click to sync firewall rules')) : Ltxt('点击刷新防火墙规则', 'Click to sync firewall rules')) + '">' +
				'<div class="zora-heal-row">' +
					'<span class="zora-heal-title">' +
						'<span class="zora-status-dot"></span>' +
						'<span class="tabular">' + (mismatch ? (Ltxt('规则偏差 · ', 'Rule Drift · ') + ipsFmt + ' IPs') : (Ltxt('防护拦截 · ', 'Blocklist · ') + ipsFmt + ' IPs')) + '</span>' +
					'</span>' +
					'<span class="zora-heal-status">' + (mismatch ? Ltxt('需同步', 'Needs Sync') : Ltxt('已同步', 'Synced')) + '</span>' +
				'</div>' +
				'<div class="zora-heal-meta tabular">' +
					fail24h + Ltxt(' 失败', ' Fails') + ' · ' +
					auto24h + Ltxt(' 自动封禁', ' Auto Ban') + ' · ' +
					arp24h + ' ARP · ' +
					(realipOk
						? Ltxt('Real-IP 正常', 'Real-IP OK')
						: ('<span style="color:var(--danger);font-weight:600;">' + Ltxt('Real-IP 异常', 'Real-IP Warn') + '</span>')) +
				'</div>' +
			'</div>';

		var tabHtml = '';
		if (activeTab === 'pending') {
			if (pending.length > 0) {
				tabHtml = '<div class="zora-ir-inbox zora-ing-pending">' +
					'<div class="zora-field-label" style="color:var(--warn);">' + Ltxt('陌生新设备准入收件箱', 'Unknown Device Inbox') + ' (' + pending.length + ')</div>' +
					'<div class="zora-ir-pend-list zora-ing-scroll">' +
						pending.slice(0, 50).map(function(p, idx) {
							var title = zrpc.stripEmoji(p.host) || zrpc.stripEmoji(p.vendor) || Ltxt('未知厂商终端', 'Unknown Device');
							return '<div class="zora-ir-pend-row zora-ing-row">' +
								'<div class="zora-ir-pend-info">' +
									'<span class="zora-ir-pend-name">' + esc(title) + '</span>' +
									'<span class="mono zora-muted-note">' + esc((p.ip || Ltxt('无 IP', 'No IP')) + ' · ' + (p.mac || '')) + '</span>' +
								'</div>' +
								'<div class="zora-ir-pend-acts">' +
									'<button type="button" class="micro-pill is-live is-xs" data-ev-trust="' + idx + '">' + Ltxt('信任', 'Trust') + '</button>' +
									'<button type="button" class="btn-ghost is-danger-txt is-xs" data-ev-ban="' + idx + '">' + Ltxt('封禁', 'Block') + '</button>' +
								'</div>' +
							'</div>';
						}).join('') +
					'</div>' +
				'</div>';
			} else {
				tabHtml = '<div class="zora-ir-clean">' +
					'<span class="zora-ir-clean-ico">' + SVG_SHIELD_OK + '</span>' +
					'<span>' + Ltxt('当前无陌生待审终端 · ', 'No pending unknown devices · ') + (realipOk ? Ltxt('反代 Real-IP 透传正常', 'Proxy Real-IP OK') : Ltxt('反代 Real-IP 透传待修复', 'Proxy Real-IP needs check')) + '</span>' +
				'</div>';
			}
		} else if (activeTab === 'attacks') {
			var atkSummaryHtml =
				'<div class="zora-ev-summary tabular">' +
					'<span>' +
						Ltxt(
							'活跃封禁 <strong>' + activeBlockCnt + '</strong> 个 IP · 规则库 <strong>' + feedFmt + '</strong> 条',
							'<strong>' + activeBlockCnt + '</strong> active blocks · <strong>' + feedFmt + '</strong> feed rules'
						) +
					'</span>' +
				'</div>';
			var maxCc = Math.max(1, countries.reduce(function(m, c) { return Math.max(m, Number(c.count || 0)); }, 0));
			var ccHtml = countries.length
				? '<div class="zora-ir-cc-list">' + countries.map(function(c) {
					var pct = Math.max(6, Math.round((Number(c.count || 0) * 100) / maxCc));
					return '<div class="zora-ir-cc-row">' +
						'<span class="badge-pill mono zora-ir-cc-code">' + esc(c.cc || '--') + '</span>' +
						'<div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--danger)"></div></div>' +
						'<span class="mono tabular zora-muted-note">' + Number(c.count || 0) + '</span>' +
					'</div>';
				}).join('') + '</div>'
				: '<div class="zora-muted-note">' + Ltxt('近 24h 暂无公网失败登录来源地区记录', 'No failed WAN login sources in last 24h') + '</div>';

			var nowSec = Math.floor(Date.now() / 1000);
			var blocksHtml = shownBlocks.length
				? '<div class="zora-audit-list">' + shownBlocks.map(function(b) {
					var ipStr = b.ip || '';
					var srcRaw = b.source || 'manual';
					var isAuto = (srcRaw === 'auto');
					var sourceLabel = isAuto ? Ltxt('自动', 'Auto') : (srcRaw === 'manual' ? Ltxt('手动', 'Manual') : srcRaw);
					var expTs = Number(b.expires || 0);
					var expHint = '';
					if (expTs > nowSec) {
						var left = Math.max(0, Math.floor(expTs - nowSec));
						var leftTxt = left < 60
							? '<1m'
							: (left < 3600 ? (Math.ceil(left / 60) + 'm') : (left < 86400 ? (Math.round(left / 3600) + 'h') : (Math.round(left / 86400) + 'd')));
						expHint = Ltxt('剩余 ' + leftTxt + ' (至 ' + fmtTime(expTs) + ')', leftTxt + ' left (until ' + fmtTime(expTs) + ')');
					}
					var blockTip = [ipStr, b.user || '', b.note || '', b.cc || '', sourceLabel, expHint].filter(Boolean).join(' · ');
					return '<div class="zora-audit-row" title="' + esc(blockTip) + '">' +
						'<span class="badge-pill mono">' + esc(b.cc || '--') + '</span>' +
						'<span class="mono zora-audit-ip" title="' + esc(blockTip) + '">' + esc(ipStr || '-') + '</span>' +
						'<span class="zora-audit-time mono">' + fmtTime(b.ts) + '</span>' +
						'<span class="badge-pill' + (isAuto ? ' is-danger' : '') + '">' + esc(sourceLabel) + '</span>' +
						(ipStr ? '<button type="button" class="btn-ghost is-danger-txt is-xs" data-ev-unblock-ip="' + esc(ipStr) + '">' + Ltxt('解禁', 'Unblock') + '</button>' : '') +
					'</div>';
				}).join('') + '</div>'
				: '<div class="zora-muted-note">' + Ltxt('暂无近期封禁公网 IP', 'No recent WAN IP blocks') + '</div>';

			tabHtml =
				atkSummaryHtml +
				'<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('24h 公网扫描攻击来源', '24h Attack Sources') + '</div>' + ccHtml + '</div>' +
				'<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('最近自动/手动封禁 IP', 'Recent Blocked IPs') + '</div>' + blocksHtml + '</div>' +
				moreLogsHtml;
		} else {
			var auditSummaryHtml =
				'<div class="zora-ev-summary tabular">' +
					'<span>' +
						Ltxt(
							'近期成功 <strong class="is-ok">' + okCnt + '</strong> · 失败 <strong class="' + (failCnt > 0 ? 'is-danger' : '') + '">' + failCnt + '</strong>',
							'<strong class="is-ok">' + okCnt + '</strong> ok · <strong class="' + (failCnt > 0 ? 'is-danger' : '') + '">' + failCnt + '</strong> failed'
						) +
					'</span>' +
				'</div>';
			tabHtml =
				auditSummaryHtml +
				'<div class="zora-audit-list">' +
					(logs.length ? logs.map(function(e) {
						var ok = e.result === 'success';
						var fail = e.result === 'failure';
						var auditTip = [e.ip || '', e.user || '', e.note || e.detail || e.msg || ''].filter(Boolean).join(' · ') || (e.kind || 'log');
						return '<div class="zora-audit-row" title="' + esc(auditTip) + '">' +
							'<span class="badge-pill ' + (ok ? 'is-ok' : (fail ? 'is-danger' : '')) + '">' + esc(e.kind || 'log') + '</span>' +
							'<span class="mono zora-audit-ip" title="' + esc(auditTip) + '">' + esc(e.ip || e.user || '-') + '</span>' +
							'<span class="zora-audit-time mono">' + fmtTime(e.ts) + '</span>' +
						'</div>';
					}).join('') : '<div class="white-event-card"><div class="event-title">' + Ltxt('24h 安全防线平稳', '24h Security Nominal') + '</div><div class="event-sub" style="color:var(--ink-muted);opacity:1;">' + Ltxt('在线设备 ', 'Online ') + (d.devices_online || 0) + ' / ' + (d.devices_total || 0) + ' · ' + Ltxt('待审新设备 ', 'Pending ') + pending.length + '</div></div>') +
				'</div>' +
				moreLogsHtml;
		}

		var prevStackScroll = stack.scrollTop;
		var prevPendList = stack.querySelector('.zora-ing-scroll');
		var prevPendScroll = prevPendList ? prevPendList.scrollTop : 0;
		stack._pending = pending;
		stack.innerHTML = healHtml + tabHtml;
		stack._lastEventsSig = evSig;
		stack.scrollTop = prevStackScroll;
		if (prevPendScroll > 0) {
			var nextPendList = stack.querySelector('.zora-ing-scroll');
			if (nextPendList) nextPendList.scrollTop = prevPendScroll;
		}
	},

	updateQosCard: function() {
		var box = this.byId('zora-qos-widget-body');
		if (!box) return;
		var tv = this.tagData || {};
		var fl = this.flowsData || {};
		var classes = Array.isArray(tv.classes) ? tv.classes : [];
		var rules = Array.isArray(tv.rules) ? tv.rules : [];
		var hasMarked = Array.isArray(tv.marked_flows);
		var markedFlows = hasMarked
			? tv.marked_flows
			: (Array.isArray(fl.flows) ? fl.flows.filter(function(f) { return (f.dscp || 0) > 0; }) : []);
		var markedTotal = hasMarked
			? (Number(tv.marked_total) || markedFlows.length)
			: markedFlows.length;
		var topFlows = markedFlows.slice(0, 30);

		var dscpTiers = [];
		if (Array.isArray(tv.dscp)) {
			tv.dscp.forEach(function(item) {
				if (!item) return;
				var nm = String(item.name || '').toLowerCase();
				var cnt = Number(item.count || 0);
				if (!nm || nm === 'cs0' || Number(item.dscp) === 0 || cnt <= 0) return;
				dscpTiers.push({ name: nm.toUpperCase(), count: cnt });
			});
		} else if (tv.dscp && typeof tv.dscp === 'object') {
			Object.keys(tv.dscp).forEach(function(k) {
				var nm = String(k || '').toLowerCase();
				var cnt = Number(tv.dscp[k] || 0);
				if (!nm || nm === 'cs0' || cnt <= 0) return;
				dscpTiers.push({ name: nm.toUpperCase(), count: cnt });
			});
		}
		dscpTiers.sort(function(a, b) { return b.count - a.count; });
		var dscpStripText = dscpTiers.map(function(t) { return t.name + ' ' + t.count; }).join(' · ');

		var dscpCls = function(name) {
			var u = String(name || '').toUpperCase();
			if (u === 'EF' || u === 'CS5') return ' is-ok';
			if (u === 'CS4' || u === 'AF41') return ' is-accent';
			if (u === 'AF11' || u === 'CS2') return ' is-warn';
			return ' is-muted';
		};

		var blkRules = (this.qosRules || []).filter(function(r) {
			return r && r.action === 'block';
		});

		var ifaceName = tv.iface || (this.sysData && this.sysData.gateway && this.sysData.gateway.wan_dev) || 'pppoe-wan';
		var tierDefs = [
			{ id: '1:11', dscp: 'EF/CS5',   label: Ltxt('实时', 'Realtime'), color: 'var(--ok)' },
			{ id: '1:12', dscp: 'CS4/AF41', label: Ltxt('视频', 'Video'),    color: 'var(--accent)' },
			{ id: '1:13', dscp: 'CS0',      label: Ltxt('默认', 'Default'),  color: 'var(--ink-muted)' },
			{ id: '1:14', dscp: 'AF11/CS2', label: Ltxt('低优', 'Low'),      color: 'var(--warn)' },
			{ id: '1:15', dscp: 'CS1',      label: Ltxt('后台', 'Bulk'),     color: 'rgba(148, 163, 184, 0.56)' }
		];
		var clsById = {};
		classes.forEach(function(c) {
			if (c && c.cls) clsById[String(c.cls)] = c;
		});
		var tiers = tierDefs.map(function(td) {
			var raw = clsById[td.id] || {};
			return {
				id: td.id,
				dscp: td.dscp,
				label: td.label,
				color: td.color,
				name: raw.name || td.dscp,
				bytes: Number(raw.bytes || 0),
				packets: Number(raw.packets || 0)
			};
		});
		var totalBytes = tiers.reduce(function(acc, t) { return acc + t.bytes; }, 0);
		var totalPkts = tiers.reduce(function(acc, t) { return acc + t.packets; }, 0);
		var usePkts = (totalBytes <= 0 && totalPkts > 0);
		var totalMetric = usePkts ? totalPkts : totalBytes;

		var lang = zi18n.getLang();
		var clsSig = classes.map(function(c) {
			return [c.cls || '', c.name || '', Number(c.bytes || 0), Number(c.packets || 0)].join('\x1f');
		}).join('\x1e');
		var flwSig = topFlows.map(function(f) {
			return [f.dscp_name || f.dscp || '', f.dst || '', f.dport != null ? f.dport : '', f.domain || '', f.src || '', f.proto || f.network || '', Number(f.bytes || 0)].join('\x1f');
		}).join('\x1e');
		var tagRuleSig = rules.length + ':' + rules.slice(0, 8).map(function(r) {
			return [r.cls || '', r.tag || '', Number(r.packets || 0), Number(r.bytes || 0)].join('\x1f');
		}).join('\x1e');
		var blkSig = blkRules.length + ':' + blkRules.slice(0, 8).map(function(r) {
			var sObj = parseSchedule(r.schedule, r.schedule_str);
			var sKey = sObj ? (fmtScheduleDays(sObj.days) + '@' + fmtScheduleRange(sObj)) : '';
			return [r.app || '', r.ip || '', r.active_now !== false ? 1 : 0, sKey].join('\x1f');
		}).join('\x1e');
		var qosSig = [lang, ifaceName, markedFlows.length, markedTotal, dscpStripText, clsSig, flwSig, tagRuleSig, blkSig].join('\x1d');
		if (box._lastQosSig === qosSig && box.firstElementChild) return;

		var barSectionHtml = '';
		if (classes.length) {
			var barSegsHtml = '';
			if (totalMetric > 0) {
				barSegsHtml = tiers.filter(function(t) {
					return (usePkts ? t.packets : t.bytes) > 0;
				}).map(function(t) {
					var val = usePkts ? t.packets : t.bytes;
					var share = (val * 100) / totalMetric;
					var shareDisp = share < 1 ? '<1%' : (Math.round(share) + '%');
					var tip = t.label + ' (' + t.dscp + ' · ' + t.id + ') · ' +
						fmtBytes(t.bytes) + (t.packets > 0 ? (' · ' + t.packets + ' pkts') : '') + ' (' + shareDisp + ')';
					return '<div class="zora-qos-stack-seg" style="flex:' + share.toFixed(3) + ' 0 auto;background:' + t.color + ';" title="' + esc(tip) + '"></div>';
				}).join('');
			}
			var legendHtml = tiers.map(function(t) {
				var val = usePkts ? t.packets : t.bytes;
				var share = totalMetric > 0 ? ((val * 100) / totalMetric) : 0;
				var shareDisp = val <= 0 ? '0%' : (share < 1 ? '<1%' : (Math.round(share) + '%'));
				var compactVal = t.bytes > 0
					? (fmtBytesCompact(t.bytes) + (share >= 1 ? (' ' + Math.round(share) + '%') : ''))
					: (t.packets > 0 ? (t.packets + 'p') : '0B');
				var tip = t.label + ' (' + t.dscp + ' · ' + t.id + ') · ' +
					fmtBytes(t.bytes) + (t.packets > 0 ? (' · ' + t.packets + ' pkts') : '') + ' (' + shareDisp + ')';
				return '<span class="zora-qos-leg-item' + (val <= 0 ? ' is-empty' : '') + '" title="' + esc(tip) + '">' +
					'<span class="zora-qos-tier-dot" style="background:' + t.color + '"></span>' +
					'<span class="zora-qos-leg-lbl">' + esc(t.label) + '</span>' +
					'<span class="zora-qos-leg-val">' + esc(compactVal) + '</span>' +
				'</span>';
			}).join('');

			barSectionHtml =
				'<div class="zora-qos-bar-wrap">' +
					'<div class="zora-qos-sec-head">' +
						'<span class="zora-qos-sec-title">' + Ltxt('带宽分级', 'Traffic Tiers') + '</span>' +
						'<span class="zora-qos-sec-meta">' + esc(ifaceName + (totalBytes > 0 ? (' · ' + fmtBytesCompact(totalBytes)) : '')) + '</span>' +
					'</div>' +
					'<div class="zora-qos-stack-bar" role="img" aria-label="' + esc(Ltxt('HFSC 五级队列流量占比', 'HFSC 5-tier traffic share')) + '">' +
						barSegsHtml +
					'</div>' +
					'<div class="zora-qos-legend">' + legendHtml + '</div>' +
				'</div>';
		} else {
			barSectionHtml =
				'<div class="zora-qos-bar-wrap">' +
					'<div class="zora-qos-sec-head">' +
						'<span class="zora-qos-sec-title">' + Ltxt('带宽分级', 'Traffic Tiers') + '</span>' +
						'<span class="zora-qos-sec-meta">' + esc(ifaceName) + '</span>' +
					'</div>' +
					'<div class="zora-muted-note">' + Ltxt('未检测到带宽队列', 'No traffic queues detected') + '</div>' +
				'</div>';
		}

		var shownMarked = topFlows.length;
		var prevFlowsEl = box.querySelector('.zora-qos-flows-wrap');
		var prevFlowsScroll = prevFlowsEl ? prevFlowsEl.scrollTop : 0;

		var flowsHtml =
			'<div class="zora-qos-flows-wrap">' +
				'<div class="zora-qos-sec-head">' +
					'<span class="zora-qos-sec-title">' + Ltxt('标记流量', 'Marked Flows') + '</span>' +
					'<span class="zora-qos-sec-meta">' + shownMarked + ' / ' + markedTotal + '</span>' +
				'</div>' +
				(dscpStripText ? '<div class="zora-qos-dscp-strip mono tabular" title="' + esc(dscpStripText) + '">' + esc(dscpStripText) + '</div>' : '') +
				(topFlows.length ? '<div class="zora-qos-flow-list">' + topFlows.map(function(f) {
					var dscpName = String(f.dscp_name || (typeof f.dscp === 'string' ? f.dscp : '') || 'cs0').toUpperCase();
					var dstHost = String(f.dst || '');
					var dport = (f.dport !== undefined && f.dport !== null && String(f.dport) !== '') ? String(f.dport) : '';
					var dstLabel = dstHost + (dport ? ':' + dport : '');
					var dom = (f.domain && String(f.domain).trim()) ? String(f.domain).trim() : '';
					var target = dom ? (dport ? (dom + ':' + dport) : dom) : (dstLabel || String(f.src || '-'));
					var proto = String(f.proto || f.network || '').toUpperCase();
					var rowTitle = (proto ? proto + ' ' : '') + String(f.src || '') + ' → ' + dstLabel + (dom ? (' (' + dom + ')') : '');
					return '<div class="zora-audit-row" title="' + esc(rowTitle) + '">' +
						'<span class="badge-pill' + dscpCls(dscpName) + ' mono">' + esc(dscpName) + '</span>' +
						'<span class="mono zora-qos-flow-target">' + esc(target) + '</span>' +
						'<span class="zora-qos-flow-bytes mono tabular">' + esc(fmtBytesCompact(f.bytes || 0)) + '</span>' +
					'</div>';
				}).join('') + '</div>' : '<div class="zora-muted-note">' + Ltxt('当前无活跃高优标记流', 'No active DSCP-marked flows') + '</div>') +
				(rules.length ? (
					'<div style="margin-top:10px;">' +
						'<div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('直连规则', 'Direct Rules') + '</span><span class="zora-qos-sec-meta">' + rules.length + '</span></div>' +
						'<div class="zora-audit-list" style="margin-top:4px;">' +
							rules.slice(0, 8).map(function(r) {
								return '<div class="zora-audit-row">' +
									'<span class="badge-pill is-accent mono">' + esc(String(r.cls || '-').toUpperCase()) + '</span>' +
									'<span class="mono zora-audit-ip">' + esc(r.tag || '-') + '</span>' +
									'<span class="zora-muted-note mono tabular">' + Number(r.packets || 0) + ' pkts · ' + fmtBytes(r.bytes || 0) + '</span>' +
								'</div>';
							}).join('') +
						'</div>' +
					'</div>'
				) : '') +
				(blkRules.length ? (
					'<div style="margin-top:10px;">' +
						'<div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('应用封禁', 'App Blocks') + '</span><span class="zora-qos-sec-meta">' + blkRules.length + '</span></div>' +
						'<div class="zora-audit-list" style="margin-top:4px;">' +
							blkRules.slice(0, 8).map(function(r) {
								var sObj = parseSchedule(r.schedule, r.schedule_str);
								var actNow = r.active_now !== false;
								var target = (formatAppName(r.app) || r.app || Ltxt('整机', 'Device')) + (r.ip ? (' · ' + r.ip) : '');
								var appIco = r.app ? zicons.appBadgeHTML(r.app, '', 18, 'is-micro') : '';
								var stPill = sObj
									? ('<span class="badge-pill ' + (actNow ? 'is-danger' : 'is-warn') + ' tabular">' + esc(T(actNow ? 'da.sched_blocking' : 'da.sched_waiting')) + '</span>')
									: ('<span class="badge-pill is-danger mono">BLOCK</span>');
								var schedPill = sObj
									? ('<span class="zora-qos-sched-pill ' + (actNow ? 'is-active' : 'is-waiting') + ' mono tabular" title="' + esc(fmtScheduleDays(sObj.days)) + '">' + SVG_CLOCK + '<span>' + esc(fmtScheduleRange(sObj)) + '</span></span>')
									: ('<span class="zora-muted-note">' + esc(T('da.sched_always')) + '</span>');
								return '<div class="zora-audit-row">' +
									stPill +
									appIco +
									'<span class="mono zora-audit-ip">' + esc(target) + '</span>' +
									schedPill +
								'</div>';
							}).join('') +
						'</div>' +
					'</div>'
				) : '') +
			'</div>';

		box.innerHTML = barSectionHtml + flowsHtml;
		box._lastQosSig = qosSig;
		if (prevFlowsScroll > 0) {
			var nextFlowsEl = box.querySelector('.zora-qos-flows-wrap');
			if (nextFlowsEl) nextFlowsEl.scrollTop = prevFlowsScroll;
		}
	},

	/* ======================================================================
	   DEVICE INSPECTOR DRAWER (#zora-device-drawer) WITH RENAME, LIMIT & BLOCK
	   ====================================================================== */
	rebuildDevInvIndex: function() {
		var byMac = {};
		var byIp = {};
		(this.devInv || []).forEach(function(x) {
			if (!x) return;
			if (x.mac) byMac[String(x.mac).toLowerCase()] = x;
			if (x.ip) byIp[x.ip] = x;
		});
		this.devInvByMac = byMac;
		this.devInvByIp = byIp;
	},

	devInfoFor: function(d) {
		var src = (d && typeof d === 'object') ? d : {};
		var macL = src.mac ? String(src.mac).toLowerCase() : '';
		var inv = (macL && this.devInvByMac && this.devInvByMac[macL]) ||
			(src.ip && this.devInvByIp && this.devInvByIp[src.ip]) || null;
		return {
			name: src.name || (inv && inv.host) || src.host || src.rawHost || '',
			host: src.host || src.rawHost || (inv && inv.host) || '',
			vendor: src.vendor || (inv && inv.vendor) || '',
			device_type: (inv && inv.device_type) || src.device_type || '',
			icon: (inv && inv.icon != null) ? inv.icon : (src.icon || ''),
			mac: src.mac || (inv && inv.mac) || '',
			ip: src.ip || (inv && inv.ip) || ''
		};
	},

	mountDeviceDrawer: function() {
		var old = document.getElementById('zora-device-drawer');
		if (old) old.remove();

		var self = this;
		var host = document.getElementById('zora-overlays-root') || document.body;
		var backBtn = E('button', {
			'type': 'button',
			'class': 'zora-insp-back',
			'id': 'zora-insp-back',
			'hidden': '',
			'title': T('ep.back'),
			'aria-label': T('ep.back'),
			'click': function(ev) {
				ev.stopPropagation();
				self.popInspector();
			}
		});
		backBtn.innerHTML = SVG_ARROW_LEFT;

		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-device-drawer', 'aria-label': Ltxt('设备详情与策略控制', 'Client Inspector & Policy') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'class': 'zora-insp-head-wrap' }, [
				E('div', { 'class': 'zora-insp-head' }, [
					E('div', { 'class': 'zora-insp-head-left' }, [
						backBtn,
						E('button', {
							'type': 'button',
							'class': 'zora-insp-icon-btn',
							'id': 'zora-insp-icon-btn',
							'title': T('icon.change'),
							'aria-label': T('icon.change'),
							'aria-expanded': 'false',
							'aria-haspopup': 'true',
							'click': function(ev) {
								ev.stopPropagation();
								self.toggleIconPicker();
							}
						}),
						E('div', { 'class': 'zora-insp-head-text' }, [
							E('div', { 'class': 'zora-overlay-title', 'id': 'zora-insp-name' }, '-'),
							E('div', { 'class': 'zora-overlay-sub mono', 'id': 'zora-insp-meta' }, '-')
						])
					]),
					E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-insp-close', 'click': function() { self.closeInspector(true); } }, T('common.close'))
				]),
				E('div', {
					'id': 'zora-icon-picker',
					'class': 'zora-icon-picker',
					'role': 'dialog',
					'aria-label': T('icon.change'),
					'hidden': ''
				})
			]),
			E('div', { 'id': 'zora-insp-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeInspector(true); });
		}
		this.drawerEl = drawer;
	},

	renderInspectorAppIconBtn: function(appName, appClass, devInfo) {
		var btn = document.getElementById('zora-insp-icon-btn');
		if (!btn) return;
		var label = formatAppName(appName) || appName || '';
		btn.disabled = true;
		btn.title = label;
		btn.setAttribute('aria-label', label);
		btn.setAttribute('aria-expanded', 'false');
		btn.innerHTML = '';
		btn.appendChild(zicons.appBadgeEl(appName, appClass || '', 36, 'is-insp'));
		if (devInfo) {
			var sub = document.createElement('span');
			sub.className = 'zora-insp-icon-sub';
			sub.setAttribute('aria-hidden', 'true');
			sub.appendChild(zicons.deviceBadgeEl(devInfo, 18, 'is-micro'));
			btn.appendChild(sub);
		}
	},

	renderInspectorIconBtn: function(dev) {
		var btn = document.getElementById('zora-insp-icon-btn');
		if (!btn) return;
		var info = this.devInfoFor(dev);
		var canPick = !!(info && info.mac);
		btn.disabled = !canPick;
		btn.title = canPick ? T('icon.change') : (info.name || '');
		btn.setAttribute('aria-label', canPick ? T('icon.change') : (info.name || ''));
		btn.innerHTML = '';
		btn.appendChild(zicons.deviceBadgeEl(info, 36, 'is-insp'));
		if (canPick) {
			var pen = document.createElement('span');
			pen.className = 'zora-insp-icon-edit';
			pen.setAttribute('aria-hidden', 'true');
			pen.innerHTML = SVG_EDIT_PEN;
			btn.appendChild(pen);
		}
	},

	closeIconPicker: function() {
		var picker = document.getElementById('zora-icon-picker');
		var btn = document.getElementById('zora-insp-icon-btn');
		if (this._iconPickerCloseTimer) {
			clearTimeout(this._iconPickerCloseTimer);
			this._iconPickerCloseTimer = null;
		}
		if (picker) {
			picker.classList.remove('is-open');
			if (prefersReducedMotion()) {
				picker.hidden = true;
			} else if (!picker.hidden) {
				var self = this;
				this._iconPickerCloseTimer = setTimeout(function() {
					self._iconPickerCloseTimer = null;
					if (picker && !picker.classList.contains('is-open')) {
						picker.hidden = true;
					}
				}, 150);
			}
		}
		if (btn) btn.setAttribute('aria-expanded', 'false');
		if (this._iconPickerOutHandler) {
			document.removeEventListener('click', this._iconPickerOutHandler, true);
			this._iconPickerOutHandler = null;
		}
		if (this._iconPickerEscHandler) {
			document.removeEventListener('keydown', this._iconPickerEscHandler, true);
			this._iconPickerEscHandler = null;
		}
	},

	toggleIconPicker: function() {
		var picker = document.getElementById('zora-icon-picker');
		var btn = document.getElementById('zora-insp-icon-btn');
		if (!picker || !btn || btn.disabled) return;
		if (!picker.hidden && picker.classList.contains('is-open')) {
			this.closeIconPicker();
			return;
		}
		if (this._iconPickerCloseTimer) {
			clearTimeout(this._iconPickerCloseTimer);
			this._iconPickerCloseTimer = null;
		}
		var mac = this.activeDrawerMac || '';
		if (!mac) return;

		var dev = this.findDevice(this.activeDrawerIp, mac, this._activeInspDev);
		var info = this.devInfoFor(dev || { ip: this.activeDrawerIp, mac: mac });
		var currentOverride = String(info.icon || '');
		var autoInfo = {
			name: info.name,
			host: info.host,
			vendor: info.vendor,
			device_type: info.device_type,
			mac: info.mac,
			ip: info.ip,
			icon: ''
		};
		var autoKey = zicons.resolveDeviceKey(autoInfo);
		var autoMeta = zicons.getDeviceIcon(autoKey);
		var groups = zicons.listDeviceIcons();

		var html =
			'<button type="button" class="zora-ipick-auto' + (!currentOverride ? ' is-active' : '') + '" data-ico-key="">' +
				zicons.deviceBadgeHTML(autoInfo, 24, 'is-sm') +
				'<span class="zora-ipick-auto-lbl">' + esc(T('icon.auto')) + '</span>' +
				'<span class="zora-ipick-auto-sub">' + esc(autoMeta.label) + '</span>' +
			'</button>';

		groups.forEach(function(g) {
			var gTitle = T('icon.grp.' + g.group);
			if (gTitle === ('icon.grp.' + g.group)) gTitle = isEn() ? g.label : g.labelZh;
			html += '<div class="zora-ipick-sec">' +
				'<div class="zora-ipick-sec-title">' + esc(gTitle) + '</div>' +
				'<div class="zora-ipick-grid">' +
					g.items.map(function(it) {
						var active = (currentOverride === it.key);
						return '<button type="button" class="zora-ipick-tile' + (active ? ' is-active' : '') + '" data-ico-key="' + esc(it.key) + '" title="' + esc(it.label) + '" aria-label="' + esc(it.label) + '">' +
							zicons.deviceBadgeHTML({ icon: it.key, name: it.label }, 28) +
							'<span class="zora-ipick-lbl">' + esc(it.label) + '</span>' +
						'</button>';
					}).join('') +
				'</div>' +
			'</div>';
		});

		picker.innerHTML = html;
		picker.hidden = false;
		void picker.offsetWidth;
		picker.classList.add('is-open');
		btn.setAttribute('aria-expanded', 'true');

		var self = this;
		picker.querySelectorAll('[data-ico-key]').forEach(function(tile) {
			tile.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var key = tile.getAttribute('data-ico-key') || '';
				self.applyDeviceIcon(mac, key);
			});
		});

		this._iconPickerOutHandler = function(ev) {
			if (!picker.contains(ev.target) && !btn.contains(ev.target)) {
				self.closeIconPicker();
			}
		};
		this._iconPickerEscHandler = function(ev) {
			if (ev.key === 'Escape') {
				ev.stopPropagation();
				self.closeIconPicker();
				btn.focus();
			}
		};
		document.addEventListener('click', this._iconPickerOutHandler, true);
		document.addEventListener('keydown', this._iconPickerEscHandler, true);
	},

	_setLocalDeviceIcon: function(mac, key) {
		var ml = String(mac || '').toLowerCase();
		if (!ml) return '';
		var prev = '';
		var found = false;
		if (!Array.isArray(this.devInv)) this.devInv = [];
		for (var i = 0; i < this.devInv.length; i++) {
			var item = this.devInv[i];
			if (item && item.mac && String(item.mac).toLowerCase() === ml) {
				prev = item.icon || '';
				item.icon = key;
				found = true;
			}
		}
		if (!found) {
			var base = this._activeInspDev || {};
			this.devInv.push({
				mac: ml,
				ip: base.ip || this.activeDrawerIp || '',
				host: base.rawHost || base.host || base.name || '',
				vendor: base.vendor || '',
				device_type: base.device_type || '',
				icon: key
			});
		}
		var tDevs = (this.trafficClients && Array.isArray(this.trafficClients.devices)) ? this.trafficClients.devices : [];
		for (var j = 0; j < tDevs.length; j++) {
			if (tDevs[j] && tDevs[j].mac && String(tDevs[j].mac).toLowerCase() === ml) {
				tDevs[j].icon = key;
			}
		}
		if (this._activeInspDev && String(this._activeInspDev.mac || '').toLowerCase() === ml) {
			this._activeInspDev.icon = key;
		}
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
		if (this.isWidgetVisible('live_flows') && this.zwidgets && typeof this.zwidgets.renderLiveFlows === 'function') {
			this.zwidgets.renderLiveFlows();
		}
	},

	applyDeviceIcon: function(mac, key) {
		var self = this;
		var prevIcon = this._setLocalDeviceIcon(mac, key);
		this.closeIconPicker();
		this._rerenderDeviceIconSurfaces();

		zrpc.callDeviceIconSet(mac, key).then(function(res) {
			var confirmed = (res && typeof res.icon === 'string') ? res.icon : key;
			if (confirmed !== key) {
				self._setLocalDeviceIcon(mac, confirmed);
				self._rerenderDeviceIconSurfaces();
			}
			toast(T('icon.saved'), 'ok');
		}).catch(function(err) {
			self._setLocalDeviceIcon(mac, prevIcon);
			self._rerenderDeviceIconSurfaces();
			toast(Ltxt('图标保存失败: ', 'Icon update failed: ') + (err && err.message ? err.message : ''), 'danger');
		});
	},

	findDevice: function(ip, mac, fallbackDev) {
		var targetIp = ip || '';
		var targetMac = String(mac || '').toLowerCase();
		var devs = (this.trafficClients && Array.isArray(this.trafficClients.devices)) ? this.trafficClients.devices : [];
		var raw = null;
		for (var i = 0; i < devs.length; i++) {
			if ((targetIp && devs[i].ip === targetIp) || (targetMac && devs[i].mac && String(devs[i].mac).toLowerCase() === targetMac)) {
				raw = devs[i];
				break;
			}
		}
		var invList = this.devInv || [];
		var inv = invList.find(function(x) {
			var xm = String(x.mac || '').toLowerCase();
			return (targetMac && xm === targetMac) || (targetIp && x.ip === targetIp) || (raw && raw.mac && xm === String(raw.mac).toLowerCase());
		});
		if (!raw && !inv) {
			if (!fallbackDev) return null;
			return {
				ip: fallbackDev.ip || targetIp || '',
				mac: fallbackDev.mac || mac || '',
				rawHost: fallbackDev.rawHost || fallbackDev.host || '',
				host: fallbackDev.rawHost || fallbackDev.host || '',
				vendor: fallbackDev.vendor || '',
				device_type: fallbackDev.device_type || '',
				icon: fallbackDev.icon || '',
				name: fallbackDev.name || fallbackDev.host || fallbackDev.vendor || fallbackDev.ip || fallbackDev.mac || '',
				blocked: !!fallbackDev.blocked,
				is_new: !!fallbackDev.is_new,
				dn_bps: Number(fallbackDev.dn_bps || 0),
				up_bps: Number(fallbackDev.up_bps || 0),
				dn: Number(fallbackDev.dn || ((fallbackDev.direct_dn || 0) + (fallbackDev.proxy_dn || 0))),
				up: Number(fallbackDev.up || ((fallbackDev.direct_up || 0) + (fallbackDev.proxy_up || 0))),
				direct: Number(fallbackDev.direct || 0),
				proxy: Number(fallbackDev.proxy || 0),
				conns: Number(fallbackDev.conns || 0),
				rule: fallbackDev.rule || null
			};
		}
		if (!raw) {
			return {
				ip: inv.ip || targetIp || '',
				mac: inv.mac || mac || '',
				rawHost: inv.host || '',
				host: inv.host || '',
				vendor: inv.vendor || '',
				device_type: inv.device_type || '',
				icon: inv.icon || '',
				name: inv.host || inv.vendor || inv.ip || inv.mac || '',
				blocked: !!inv.blocked,
				is_new: !!inv.is_new,
				dn_bps: 0,
				up_bps: 0,
				dn: 0,
				up: 0,
				direct: 0,
				proxy: 0,
				conns: 0,
				rule: null
			};
		}
		var rawHost = (inv && inv.host) || '';
		var vendor = (inv && inv.vendor) || '';
		return {
			ip: raw.ip || (inv && inv.ip) || '',
			mac: raw.mac || (inv && inv.mac) || mac || '',
			rawHost: rawHost,
			host: rawHost,
			vendor: vendor,
			device_type: (inv && inv.device_type) || raw.device_type || '',
			icon: (inv && inv.icon != null) ? inv.icon : (raw.icon || ''),
			name: rawHost || vendor || raw.name || '',
			blocked: !!(raw.blocked || (inv && inv.blocked)),
			is_new: !!(inv && inv.is_new),
			dn_bps: raw.dn_bps || 0,
			up_bps: raw.up_bps || 0,
			dn: raw.dn || 0,
			up: raw.up || 0,
			direct: raw.direct || 0,
			proxy: raw.proxy || 0,
			conns: raw.conns || 0,
			rule: raw.rule || null
		};
	},

	_currentInspEntry: function() {
		return (this._inspStack && this._inspStack.length) ? this._inspStack[this._inspStack.length - 1] : null;
	},

	_inspEntryTitle: function(entry) {
		if (!entry) return '';
		if (entry.kind === 'device') {
			var d = entry.dev || {};
			return zrpc.stripEmoji(d.name) || d.ip || d.mac || '-';
		}
		if (entry.kind === 'app') {
			return formatAppName(entry.app) || entry.app || '-';
		}
		if (entry.kind === 'devapp') {
			var a = formatAppName(entry.app) || entry.app || '-';
			var dv = entry.dev || {};
			var dn = zrpc.stripEmoji(dv.name) || dv.ip || '';
			return dn ? (a + ' · ' + dn) : a;
		}
		return '';
	},

	syncInspectorBackBtn: function() {
		var backBtn = document.getElementById('zora-insp-back');
		if (!backBtn) return;
		var len = (this._inspStack && this._inspStack.length) || 0;
		if (this._inspBackHideTimer) {
			clearTimeout(this._inspBackHideTimer);
			this._inspBackHideTimer = null;
		}
		if (len > 1) {
			var prev = this._inspStack[len - 2];
			var tip = '← ' + (this._inspEntryTitle(prev) || T('ep.back'));
			var wasHidden = backBtn.hidden;
			backBtn.hidden = false;
			if (wasHidden) void backBtn.offsetWidth;
			backBtn.classList.add('is-visible');
			backBtn.title = tip;
			backBtn.setAttribute('aria-label', tip);
		} else {
			backBtn.classList.remove('is-visible');
			if (prefersReducedMotion()) {
				backBtn.hidden = true;
			} else if (!backBtn.hidden) {
				var self = this;
				this._inspBackHideTimer = setTimeout(function() {
					self._inspBackHideTimer = null;
					if (backBtn && !backBtn.classList.contains('is-visible')) {
						backBtn.hidden = true;
					}
				}, 150);
			} else {
				backBtn.hidden = true;
			}
			backBtn.title = T('ep.back');
			backBtn.setAttribute('aria-label', T('ep.back'));
		}
	},

	_openDrawerShell: function() {
		if (!this.drawerEl) return false;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			var selfSwipe = this;
			window.ZoraShell.bindSheetSwipe(this.drawerEl, function() { selfSwipe.closeInspector(true); });
		}
		if (!this.drawerEl.classList.contains('is-open')) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				this.closeTrendDrawer(false);
				this.closeWidgetDrawer(false);
				this.closeRangePopover(false);
				if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
				if (this.zproxymap) this.zproxymap.closeOverlays(false);
			}
		}
		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.drawerEl.classList.add('is-open');
		return true;
	},

	openInspector: function(ip, mac, focusLimits, fallbackDev, initialTab) {
		if (typeof mac === 'boolean') {
			initialTab = fallbackDev;
			fallbackDev = focusLimits;
			focusLimits = mac;
			mac = '';
		}
		var dev = this.findDevice(ip, mac, fallbackDev);
		if (!dev || !this._openDrawerShell()) return;
		this._inspStack = [{
			kind: 'device',
			dev: dev,
			focusLimits: !!focusLimits,
			initialTab: (initialTab === 'apps' && !focusLimits) ? 'apps' : 'overview'
		}];
		this.renderInspectorEntry(this._inspStack[0]);
		this.drawerEl.scrollTop = 0;
	},

	openAppInspector: function(appName, appClass) {
		var name = String(appName || '').trim();
		if (!name || !this._openDrawerShell()) return;
		this._inspStack = [{
			kind: 'app',
			app: name,
			appClass: appClass || '',
			tab: 'devices'
		}];
		this.renderInspectorEntry(this._inspStack[0]);
		this.drawerEl.scrollTop = 0;
	},

	pushInspector: function(entry) {
		if (!entry || !this._openDrawerShell()) return;
		if (!Array.isArray(this._inspStack)) this._inspStack = [];
		var cur = this._currentInspEntry();
		if (cur) {
			if (cur.kind === 'device') {
				cur.initialTab = this._inspTab || 'overview';
				cur.focusLimits = false;
			} else if (cur.kind === 'app') {
				cur.tab = this._inspAppTab || 'devices';
			}
		}
		this._inspStack.push(entry);
		this.renderInspectorEntry(entry, 'push');
		this.drawerEl.scrollTop = 0;
	},

	popInspector: function() {
		if (!this._inspStack || this._inspStack.length <= 1) {
			this.closeInspector(true);
			return;
		}
		this._inspStack.pop();
		var top = this._currentInspEntry();
		if (top && top.kind === 'device' && top.dev) {
			top.dev = this.findDevice(top.dev.ip, top.dev.mac, top.dev) || top.dev;
		}
		if (top) {
			this.renderInspectorEntry(top, 'pop');
			if (this.drawerEl) this.drawerEl.scrollTop = 0;
		} else {
			this.closeInspector(true);
		}
	},

	renderInspectorEntry: function(entry, dir) {
		if (!entry) return;
		this.closeIconPicker();
		this._inspHistToken = (this._inspHistToken || 0) + 1;
		this._inspAppsToken = (this._inspAppsToken || 0) + 1;
		this._inspEpToken = (this._inspEpToken || 0) + 1;
		this.syncInspectorBackBtn();
		if (entry.kind === 'app') {
			this.renderAppInspector(entry);
		} else if (entry.kind === 'devapp') {
			this.renderDevAppInspector(entry);
		} else {
			this.renderDeviceInspector(entry);
		}
		var bodyEl = document.getElementById('zora-insp-body');
		if (bodyEl) {
			var animCls = (dir === 'push') ? 'zora-insp-push' : ((dir === 'pop') ? 'zora-insp-pop' : '');
			triggerTransientAnim(bodyEl, animCls, ['zora-insp-push', 'zora-insp-pop'], 260);
		}
	},

	renderDeviceInspector: function(entry) {
		var dev = entry.dev;
		var focusLimits = !!entry.focusLimits;
		var initialTab = entry.initialTab || 'overview';
		this.activeDrawerIp = dev.ip || '';
		this.activeDrawerMac = dev.mac || '';
		this._activeInspDev = dev;
		var histToken = this._inspHistToken;
		var appsToken = this._inspAppsToken;
		var activeTab = (initialTab === 'apps' && !focusLimits) ? 'apps' : 'overview';
		this._inspTab = activeTab;
		this._inspAppsLoaded = false;
		this._inspSchedApp = null;
		var self = this;
		var r = dev.rule || {};
		var initD = Number(r.down_mbps || 0);
		var initU = Number(r.up_mbps || 0);
		var initC = Number(r.ct_limit || 0);
		var initBlocked = !!dev.blocked;
		var blocked = initBlocked;

		var dispTitle = zrpc.stripEmoji(dev.name) || dev.ip || dev.mac;
		document.getElementById('zora-insp-name').textContent = dispTitle;
		document.getElementById('zora-insp-meta').textContent = (dev.ip || Ltxt('无 IP', 'No IP')) + (dev.mac ? (' · ' + dev.mac) : '');
		this.renderInspectorIconBtn(dev);

		var bwPresets = [
			{ v: 0,   l: Ltxt('不限 0', 'Unlimited') },
			{ v: 10,  l: '10M' },
			{ v: 50,  l: '50M' },
			{ v: 100, l: '100M' },
			{ v: 300, l: '300M' }
		];
		var ctPresets = [
			{ v: 0,    l: Ltxt('不限 0', 'Unlimited') },
			{ v: 512,  l: '512' },
			{ v: 1024, l: '1024' },
			{ v: 2048, l: '2048' },
			{ v: 4096, l: '4096' }
		];
		var renderPresets = function(attr, list, cur) {
			return '<div class="zora-day-pills">' + list.map(function(p) {
				return '<button type="button" class="micro-pill ' + (Number(cur) === p.v ? 'is-live' : '') + '" ' + attr + '="' + p.v + '">' + p.l + '</button>';
			}).join('') + '</div>';
		};

		var body = document.getElementById('zora-insp-body');
		body.innerHTML =
			'<div class="seg-control zora-insp-tabs" role="tablist">' +
				'<button type="button" role="tab" class="seg-btn' + (activeTab === 'overview' ? ' is-active' : '') + '" aria-selected="' + String(activeTab === 'overview') + '" data-insp-tab="overview">' + esc(T('insp.tab_overview')) + '</button>' +
				'<button type="button" role="tab" class="seg-btn' + (activeTab === 'apps' ? ' is-active' : '') + '" aria-selected="' + String(activeTab === 'apps') + '" data-insp-tab="apps">' + esc(T('insp.tab_apps')) + '</button>' +
			'</div>' +
			'<div id="zora-insp-pane-overview" class="zora-insp-pane' + (activeTab === 'overview' ? '' : ' is-hidden') + '">' +
				'<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;" class="tabular">' +
					'<div class="switch-row" style="flex-direction:column;align-items:flex-start;"><strong id="zora-insp-dn" style="font-size:16px;">↓ ' + fmtRate(dev.dn_bps) + '</strong><span style="font-size:11px;color:var(--ink-muted);">' + Ltxt('实时下行 · 累计 ', 'Live Dn · Total ') + fmtBytes(dev.dn) + '</span></div>' +
					'<div class="switch-row" style="flex-direction:column;align-items:flex-start;"><strong id="zora-insp-up" style="font-size:16px;">↑ ' + fmtRate(dev.up_bps) + '</strong><span style="font-size:11px;color:var(--ink-muted);">' + Ltxt('实时上行 · 累计 ', 'Live Up · Total ') + fmtBytes(dev.up) + '</span></div>' +
				'</div>' +
				'<div class="switch-row">' +
					'<div class="switch-info"><span class="switch-title">' + Ltxt('分流流量分布', 'Traffic Split') + '</span><span class="switch-desc mono">' + T('common.direct') + ' ' + fmtBytes(dev.direct) + ' · ' + T('common.proxy') + ' ' + fmtBytes(dev.proxy) + '</span></div>' +
					'<span class="badge-pill is-accent" id="zora-insp-conns">CT ' + dev.conns + '</span>' +
				'</div>' +
				'<section class="zora-dh-wrap" id="zora-insp-history" aria-label="' + esc(Ltxt('流量时光轴', 'Traffic Timeline')) + '"></section>' +
				(dev.mac ? (
					'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
						'<span class="switch-title">' + Ltxt('设备备注名称', 'Client Alias') + '</span>' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input" id="zora-insp-rename-inp" value="' + esc(dev.rawHost || '') + '" placeholder="' + esc(dev.vendor ? (Ltxt('输入设备名称 (厂商: ', 'Client name (Vendor: ') + dev.vendor + ')') : Ltxt('输入设备名称，留空清除', 'Enter alias (blank to clear)')) + '">' +
							'<button type="button" class="btn-tactile" id="zora-insp-rename-btn">' + Ltxt('改名', 'Rename') + '</button>' +
						'</div>' +
					'</div>'
				) : '') +
				(dev.ip ? (
					'<div class="switch-row" id="zora-insp-limit-box" style="flex-direction:column;align-items:stretch;gap:10px;">' +
						'<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;"><span>' + Ltxt('下行限速 Mbps (0=不限)', 'Download Limit Mbps (0=Unlimited)') + '</span><strong class="mono" id="zora-lbl-dncap">' + (initD === 0 ? 'Unlimited' : initD + ' Mbps') + '</strong></div>' +
						'<input type="number" class="zora-input mono" id="zora-rng-dncap" min="0" max="10000" step="1" value="' + initD + '">' +
						renderPresets('data-dn-preset', bwPresets, initD) +
						'<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;"><span>' + Ltxt('上行限速 Mbps (0=不限)', 'Upload Limit Mbps (0=Unlimited)') + '</span><strong class="mono" id="zora-lbl-upcap">' + (initU === 0 ? 'Unlimited' : initU + ' Mbps') + '</strong></div>' +
						'<input type="number" class="zora-input mono" id="zora-rng-upcap" min="0" max="10000" step="1" value="' + initU + '">' +
						renderPresets('data-up-preset', bwPresets, initU) +
						'<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;"><span>' + Ltxt('Conntrack 连接数上限 (0=不限)', 'Conntrack Limit (0=Unlimited)') + '</span><strong class="mono" id="zora-lbl-ctcap">' + (initC === 0 ? 'Unlimited' : initC) + '</strong></div>' +
						'<input type="number" class="zora-input mono" id="zora-rng-ctcap" min="0" max="65535" step="1" value="' + initC + '">' +
						renderPresets('data-ct-preset', ctPresets, initC) +
					'</div>'
				) : (
					'<div class="switch-row" id="zora-insp-limit-box"><div class="switch-info"><span class="switch-title">' + Ltxt('IP 限速与连接数管控', 'IP Rate & Conntrack Limits') + '</span><span class="switch-desc">' + Ltxt('该设备当前未分配 IP，仅支持改名与 MAC 断网控制', 'No IP assigned; only rename and MAC block available') + '</span></div></div>'
				)) +
				(dev.mac ? (
					'<div class="switch-row">' +
						'<div class="switch-info"><span class="switch-title">' + Ltxt('阻断外网访问', 'Block WAN Access') + '</span><span class="switch-desc">' + Ltxt('按 MAC 实时阻断或恢复访问', 'Block or allow outbound access by MAC') + '</span></div>' +
						'<button type="button" class="zora-switch is-danger" id="zora-insp-block-sw" role="switch" aria-checked="' + blocked + '"></button>' +
					'</div>'
				) : '') +
				'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;">' +
					((dev.ip && dev.rule) ? '<button type="button" class="btn-ghost" id="zora-insp-del-btn">' + Ltxt('清除限速规则', 'Clear Limit') + '</button>' : '<span></span>') +
					'<button type="button" class="btn-tactile is-primary" id="zora-insp-apply-btn">' + Ltxt('保存并下发内核', 'Apply Policy') + '</button>' +
				'</div>' +
			'</div>' +
			'<div id="zora-insp-pane-apps" class="zora-insp-pane' + (activeTab === 'apps' ? '' : ' is-hidden') + '"></div>';

		var paneOverview = document.getElementById('zora-insp-pane-overview');
		var paneApps = document.getElementById('zora-insp-pane-apps');
		var switchInspTab = function(tab) {
			self._inspTab = tab;
			body.querySelectorAll('[data-insp-tab]').forEach(function(b) {
				var on = b.getAttribute('data-insp-tab') === tab;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-selected', String(on));
			});
			if (paneOverview) paneOverview.classList.toggle('is-hidden', tab !== 'overview');
			if (paneApps) paneApps.classList.toggle('is-hidden', tab !== 'apps');
			if (tab === 'apps' && paneApps && !self._inspAppsLoaded) {
				self._inspAppsLoaded = true;
				self.mountInspectorApps(paneApps, dev, appsToken);
			}
		};
		body.querySelectorAll('[data-insp-tab]').forEach(function(b) {
			b.addEventListener('click', function() {
				switchInspTab(b.getAttribute('data-insp-tab'));
			});
		});

		var histEl = document.getElementById('zora-insp-history');
		if (histEl) {
			this.mountInspectorHistory(histEl, dev, histToken);
		}
		if (activeTab === 'apps' && paneApps) {
			this._inspAppsLoaded = true;
			this.mountInspectorApps(paneApps, dev, appsToken);
		}

		var renameBtn = document.getElementById('zora-insp-rename-btn');
		var renameInp = document.getElementById('zora-insp-rename-inp');
		if (renameBtn && renameInp) {
			renameBtn.addEventListener('click', function() {
				var newName = zrpc.stripEmoji(renameInp.value.trim());
				renameInp.value = newName;
				renameBtn.disabled = true;
				zrpc.callRename(dev.mac, newName).then(function() {
					dev.rawHost = newName;
					dev.name = newName || dev.vendor || dev.ip || dev.mac;
					dispTitle = zrpc.stripEmoji(dev.name) || dev.ip || dev.mac;
					document.getElementById('zora-insp-name').textContent = dispTitle;
					toast(Ltxt('设备名称已更新', 'Client alias updated'), 'ok');
					return self.fetchAllDashboardData(true);
				}).then(function() {
					self.updateAllWidgets(true);
				}).catch(function(err) {
					toast(Ltxt('改名失败: ', 'Rename failed: ') + (err.message || ''), 'danger');
				}).finally(function() { renameBtn.disabled = false; });
			});
		}

		var rngDn = document.getElementById('zora-rng-dncap');
		var rngUp = document.getElementById('zora-rng-upcap');
		var rngCt = document.getElementById('zora-rng-ctcap');
		var syncPresetActive = function(attr, val) {
			body.querySelectorAll('[' + attr + ']').forEach(function(b) {
				b.classList.toggle('is-live', Number(b.getAttribute(attr)) === val);
			});
		};
		if (rngDn) {
			rngDn.addEventListener('input', function() {
				var v = Math.max(0, Number(rngDn.value) || 0);
				document.getElementById('zora-lbl-dncap').textContent = v === 0 ? 'Unlimited' : (v + ' Mbps');
				syncPresetActive('data-dn-preset', v);
			});
			body.querySelectorAll('[data-dn-preset]').forEach(function(b) {
				b.addEventListener('click', function() {
					var v = Number(b.getAttribute('data-dn-preset'));
					rngDn.value = String(v);
					document.getElementById('zora-lbl-dncap').textContent = v === 0 ? 'Unlimited' : (v + ' Mbps');
					syncPresetActive('data-dn-preset', v);
				});
			});
		}
		if (rngUp) {
			rngUp.addEventListener('input', function() {
				var v = Math.max(0, Number(rngUp.value) || 0);
				document.getElementById('zora-lbl-upcap').textContent = v === 0 ? 'Unlimited' : (v + ' Mbps');
				syncPresetActive('data-up-preset', v);
			});
			body.querySelectorAll('[data-up-preset]').forEach(function(b) {
				b.addEventListener('click', function() {
					var v = Number(b.getAttribute('data-up-preset'));
					rngUp.value = String(v);
					document.getElementById('zora-lbl-upcap').textContent = v === 0 ? 'Unlimited' : (v + ' Mbps');
					syncPresetActive('data-up-preset', v);
				});
			});
		}
		if (rngCt) {
			rngCt.addEventListener('input', function() {
				var v = Math.max(0, Math.floor(Number(rngCt.value) || 0));
				document.getElementById('zora-lbl-ctcap').textContent = v === 0 ? 'Unlimited' : String(v);
				syncPresetActive('data-ct-preset', v);
			});
			body.querySelectorAll('[data-ct-preset]').forEach(function(b) {
				b.addEventListener('click', function() {
					var v = Number(b.getAttribute('data-ct-preset'));
					rngCt.value = String(v);
					document.getElementById('zora-lbl-ctcap').textContent = v === 0 ? 'Unlimited' : String(v);
					syncPresetActive('data-ct-preset', v);
				});
			});
		}

		var swBlock = document.getElementById('zora-insp-block-sw');
		if (swBlock) {
			swBlock.addEventListener('click', function() {
				blocked = !blocked;
				swBlock.setAttribute('aria-checked', String(blocked));
			});
		}

		var delBtn = document.getElementById('zora-insp-del-btn');
		if (delBtn) {
			delBtn.addEventListener('click', function() {
				delBtn.disabled = true;
				zrpc.callLimitDel(dev.ip).then(function() {
					toast(Ltxt('已清除 ' + dev.ip + ' 限速规则', 'Cleared limit rule for ' + dev.ip), 'ok');
					self.closeInspector(true);
					return self.fetchAllDashboardData(true);
				}).then(function() { self.updateAllWidgets(true); }).catch(function(err) {
					delBtn.disabled = false;
					toast(Ltxt('操作失败: ', 'Operation failed: ') + (err.message || ''), 'danger');
				});
			});
		}

		var applyBtn = document.getElementById('zora-insp-apply-btn');
		applyBtn.addEventListener('click', function() {
			var jobs = [];
			if (dev.ip && rngDn && rngUp && rngCt) {
				var dVal = Number(rngDn.value);
				var uVal = Number(rngUp.value);
				var cVal = Number(rngCt.value);
				if (isNaN(dVal) || dVal < 0 || dVal > 10000 || isNaN(uVal) || uVal < 0 || uVal > 10000 || isNaN(cVal) || cVal < 0 || cVal > 65535) {
					toast(Ltxt('请输入有效的限速 (0–10000 Mbps) 或连接数上限 (0–65535)', 'Enter valid rate limit (0–10000 Mbps) or CT limit (0–65535)'), 'danger');
					return;
				}
				cVal = Math.floor(cVal);
				var limitsChanged = (dVal !== initD || uVal !== initU || cVal !== initC);
				if (limitsChanged) {
					if (dVal > 0 || uVal > 0 || cVal > 0) {
						var daysStr = Array.isArray(r.days) ? r.days.join(',') : '';
						var startStr = r.start || '';
						var stopStr = r.stop || '';
						var enabledStr = '1';
						var noteStr = (r.note != null && r.note !== '') ? r.note : (dev.rawHost || '');
						jobs.push(zrpc.callLimitSet(dev.ip, dev.mac || '', String(uVal), String(dVal), String(cVal), daysStr, startStr, stopStr, enabledStr, noteStr));
					} else if (dev.rule) {
						jobs.push(zrpc.callLimitDel(dev.ip));
					}
				}
			}

			if (dev.mac && blocked !== initBlocked) {
				jobs.push(blocked ? zrpc.callBlock(dev.mac, dev.rawHost || '', dev.ip || '') : zrpc.callUnblock(dev.mac));
			}

			if (!jobs.length) {
				toast(Ltxt('策略未发生变化', 'No policy changes'));
				self.closeInspector(true);
				return;
			}

			applyBtn.disabled = true;
			Promise.all(jobs).then(function() {
				toast(Ltxt('已更新 ' + dispTitle + ' 内核策略', 'Updated policy for ' + dispTitle), 'ok');
				self.closeInspector(true);
				return self.fetchAllDashboardData(true);
			}).then(function() { self.updateAllWidgets(true); }).catch(function(err) {
				applyBtn.disabled = false;
				toast(Ltxt('下发失败: ', 'Apply failed: ') + (err.message || ''), 'danger');
			});
		});

		if (focusLimits && rngDn) {
			var limBox = document.getElementById('zora-insp-limit-box');
			if (limBox) {
				var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
				limBox.classList.add('is-focused');
				var focusLim = function() {
					if (limBox.scrollIntoView) limBox.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
					rngDn.focus();
				};
				if (reduced) {
					focusLim();
				} else {
					setTimeout(focusLim, 180);
				}
				setTimeout(function() { limBox.classList.remove('is-focused'); }, 1400);
			}
		}
	},

	_ensureInspectorAppsShell: function(container, dev, token) {
		var self = this;
		var range = this._inspAppsRange || 'today';
		var metric = this._inspAppsMetric || 'bytes';
		if (!container._daCtx) container._daCtx = {};
		container._daCtx.dev = dev;
		container._daCtx.token = token;

		var controlsEl = container.querySelector(':scope > .zora-da-controls');
		var contentEl = container.querySelector(':scope > #zora-da-content');
		if (!controlsEl || !contentEl) {
			container.innerHTML =
				'<div class="zora-da-controls zora-da-toolbar">' +
					'<div class="seg-control zora-mini-seg">' +
						'<button type="button" class="seg-btn' + (range === 'today' ? ' is-active' : '') + '" data-da-rng="today">' + esc(T('da.range_today')) + '</button>' +
						'<button type="button" class="seg-btn' + (range === 'yesterday' ? ' is-active' : '') + '" data-da-rng="yesterday">' + esc(T('da.range_yesterday')) + '</button>' +
						'<button type="button" class="seg-btn' + (range === 'week' ? ' is-active' : '') + '" data-da-rng="week">' + esc(T('da.range_week')) + '</button>' +
					'</div>' +
					'<div class="seg-control zora-mini-seg">' +
						'<button type="button" class="seg-btn' + (metric === 'bytes' ? ' is-active' : '') + '" data-da-metric="bytes">' + esc(T('da.metric_bytes')) + '</button>' +
						'<button type="button" class="seg-btn' + (metric === 'mins' ? ' is-active' : '') + '" data-da-metric="mins">' + esc(T('da.metric_mins')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div id="zora-da-content" class="zora-da-content" style="display:flex;flex-direction:column;gap:12px;min-width:0;"></div>';
			controlsEl = container.querySelector(':scope > .zora-da-controls');
			contentEl = container.querySelector(':scope > #zora-da-content');

			controlsEl.querySelectorAll('[data-da-rng]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var r = btn.getAttribute('data-da-rng');
					if (!r || r === self._inspAppsRange) return;
					self._inspAppsRange = r;
					controlsEl.querySelectorAll('[data-da-rng]').forEach(function(b) {
						b.classList.toggle('is-active', b === btn);
					});
					var ctx = container._daCtx || {};
					self.mountInspectorApps(container, ctx.dev || dev, ctx.token != null ? ctx.token : token);
				});
			});

			controlsEl.querySelectorAll('[data-da-metric]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var m = btn.getAttribute('data-da-metric');
					if (!m || m === self._inspAppsMetric) return;
					self._inspAppsMetric = m;
					controlsEl.querySelectorAll('[data-da-metric]').forEach(function(b) {
						b.classList.toggle('is-active', b === btn);
					});
					var ctx = container._daCtx || {};
					if (ctx.data) {
						self.renderInspectorApps(container, ctx.dev || dev, ctx.data, ctx.token != null ? ctx.token : token);
					}
				});
			});
		} else {
			controlsEl.querySelectorAll('[data-da-rng]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-da-rng') === range);
			});
			controlsEl.querySelectorAll('[data-da-metric]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-da-metric') === metric);
			});
		}
		return contentEl;
	},

	mountInspectorApps: function(container, dev, token) {
		var self = this;
		var range = this._inspAppsRange || 'today';
		var contentEl = this._ensureInspectorAppsShell(container, dev, token);
		var reqSeq = (container._daFetchSeq = (container._daFetchSeq || 0) + 1);
		contentEl.innerHTML =
			'<div class="zora-dh-skel" aria-busy="true">' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:72%"></span><span class="zora-dh-skel-val"></span></div>' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:54%"></span><span class="zora-dh-skel-val"></span></div>' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:84%"></span><span class="zora-dh-skel-val"></span></div>' +
			'</div>';

		zrpc.callDevApps(dev.ip || '', dev.mac || '', range).then(function(res) {
			if (self._inspAppsToken !== token || container._daFetchSeq !== reqSeq || !document.body.contains(container)) return;
			self.renderInspectorApps(container, dev, res || {}, token);
		}).catch(function() {
			if (self._inspAppsToken !== token || container._daFetchSeq !== reqSeq || !document.body.contains(container)) return;
			contentEl.innerHTML = '<div class="zora-dh-empty">' + esc(T('da.load_failed')) + '</div>';
		});
	},

	renderInspectorApps: function(container, dev, data, token) {
		var self = this;
		var range = this._inspAppsRange || data.range || 'today';
		var metric = this._inspAppsMetric || 'bytes';
		this._inspAppsRange = range;
		this._inspAppsMetric = metric;
		var contentEl = this._ensureInspectorAppsShell(container, dev, token);
		container._daCtx.data = data;
		var resolvedIp = data.ip || dev.ip || '';
		var rawApps = Array.isArray(data.apps) ? data.apps.slice() : [];
		var hours = Array.isArray(data.hours) ? data.hours : [];
		var activeNow = Array.isArray(data.active_now) ? data.active_now : [];

		// Sort apps by chosen metric (Traffic or Time)
		rawApps.sort(function(a, b) {
			if (metric === 'mins') {
				if ((b.mins || 0) !== (a.mins || 0)) return (b.mins || 0) - (a.mins || 0);
				if ((b.bytes || 0) !== (a.bytes || 0)) return (b.bytes || 0) - (a.bytes || 0);
			} else {
				if ((b.bytes || 0) !== (a.bytes || 0)) return (b.bytes || 0) - (a.bytes || 0);
				if ((b.mins || 0) !== (a.mins || 0)) return (b.mins || 0) - (a.mins || 0);
			}
			return String(a.name || '').localeCompare(String(b.name || ''));
		});

		// Map Top 5 apps to harmonious Screen-Time palette, rest to muted Other (#8E8E93)
		var colorByApp = {};
		rawApps.forEach(function(a, idx) {
			colorByApp[a.name] = idx < 5 ? DA_PALETTE[idx] : DA_PALETTE[5];
		});

		var kpiHtml =
			'<div class="zora-da-kpis tabular">' +
				'<div class="zora-da-kpi"><span class="zora-da-kpi-lbl">' + esc(T('da.total_traffic')) + '</span><strong class="mono">' + fmtBytes(data.total_bytes || 0) + '</strong></div>' +
				'<div class="zora-da-kpi"><span class="zora-da-kpi-lbl">' + esc(T('da.total_time')) + '</span><strong class="mono">' + ((Number(data.total_mins) || 0) > 0 ? esc(fmtMins(data.total_mins)) : '0m') + '</strong></div>' +
			'</div>';

		var activeHtml = '';
		if (activeNow.length) {
			activeHtml =
				'<div class="zora-da-active-strip">' +
					'<span class="zora-da-active-lbl"><span class="zora-da-live-dot"></span>' + esc(T('da.now_active')) + '</span>' +
					'<div class="zora-da-active-pills">' +
						activeNow.slice(0, 6).map(function(n) {
							return '<button type="button" class="zora-da-live-pill is-clickable" data-da-drill="' + esc(n) + '" data-da-drill-cls="">' + zicons.appBadgeHTML(n, '', 14, 'is-micro') + '<span>' + esc(formatAppName(n) || n) + '</span></button>';
						}).join('') +
					'</div>' +
				'</div>';
		}

		// Apple Screen-Time stacked share bar (Top 5 + Other)
		var shareHtml = '';
		var shareTotal = 0;
		rawApps.forEach(function(a) {
			shareTotal += Number(metric === 'mins' ? a.mins : a.bytes) || 0;
		});
		if (shareTotal > 0) {
			var segs = [];
			var otherVal = 0;
			rawApps.forEach(function(a, idx) {
				var v = Number(metric === 'mins' ? a.mins : a.bytes) || 0;
				if (v <= 0) return;
				if (idx < 5) {
					segs.push({ label: formatAppName(a.name) || a.name, val: v, color: DA_PALETTE[idx] });
				} else {
					otherVal += v;
				}
			});
			if (otherVal > 0) {
				segs.push({ label: T('da.other'), val: otherVal, color: DA_PALETTE[5] });
			}
			shareHtml =
				'<div class="zora-da-section">' +
					'<div class="zora-da-sec-head"><span>' + esc(T('da.share_title')) + '</span><span class="mono tabular">' + (metric === 'mins' ? esc(fmtMins(shareTotal)) : fmtBytes(shareTotal)) + '</span></div>' +
					'<div class="zora-da-share-bar">' +
						segs.map(function(s) {
							var pct = Math.max(1.5, (s.val * 100) / shareTotal);
							var tip = s.label + ' · ' + Math.round((s.val * 100) / shareTotal) + '% (' + (metric === 'mins' ? fmtMins(s.val) : fmtBytes(s.val)) + ')';
							return '<span class="zora-da-share-seg" style="width:' + pct.toFixed(2) + '%;background:' + s.color + '" title="' + esc(tip) + '"></span>';
						}).join('') +
					'</div>' +
					'<div class="zora-da-legend">' +
						segs.map(function(s) {
							var pct = Math.round((s.val * 100) / shareTotal);
							return '<span class="zora-da-leg-item"><span class="zora-da-dot" style="background:' + s.color + '"></span><span class="zora-da-leg-name">' + esc(s.label) + '</span><span class="mono tabular">' + pct + '%</span></span>';
						}).join('') +
					'</div>' +
				'</div>';
		}

		// 24-Hour Stacked Bar Chart (00-23) in machined recessed well
		var hourList = [];
		if (hours.length === 24) {
			hourList = hours;
		} else {
			var byH = {};
			hours.forEach(function(h) { if (h && h.hour != null) byH[String(h.hour)] = h; });
			for (var hi = 0; hi < 24; hi++) {
				var hh = (hi < 10 ? '0' : '') + hi;
				hourList.push(byH[hh] || { hour: hh, total_bytes: 0, total_mins: 0, apps: [] });
			}
		}
		var maxHourVal = 0;
		hourList.forEach(function(h) {
			var v = Number(metric === 'mins' ? h.total_mins : h.total_bytes) || 0;
			if (v > maxHourVal) maxHourVal = v;
		});
		var hourlyHtml =
			'<div class="zora-da-section">' +
				'<div class="zora-da-sec-head"><span>' + esc(T('da.hourly_title')) + '</span><span class="mono tabular">' + (maxHourVal > 0 ? ('max ' + (metric === 'mins' ? esc(fmtMins(maxHourVal)) : fmtBytesCompact(maxHourVal))) : '0') + '</span></div>' +
				'<div class="zora-da-hours-well">' +
					'<div class="zora-da-hours-bars">' +
						hourList.map(function(h) {
							var hv = Number(metric === 'mins' ? h.total_mins : h.total_bytes) || 0;
							var barH = (maxHourVal > 0 && hv > 0) ? Math.max(6, Math.round((hv * 100) / maxHourVal)) : 0;
							var hApps = Array.isArray(h.apps) ? h.apps : [];
							var tipLines = [h.hour + ':00 · ' + fmtBytes(h.total_bytes || 0) + ((h.total_mins || 0) > 0 ? (' · ' + fmtMins(h.total_mins)) : '')];
							hApps.slice(0, 4).forEach(function(ha) {
								tipLines.push((formatAppName(ha.name) || ha.name) + ': ' + fmtBytes(ha.bytes || 0) + ((ha.mins || 0) > 0 ? (' (' + fmtMins(ha.mins) + ')') : ''));
							});
							var slicesHtml = '';
							if (barH > 0 && hv > 0) {
								var byColor = {};
								var colorOrder = [];
								hApps.forEach(function(ha) {
									var av = Number(metric === 'mins' ? ha.mins : ha.bytes) || 0;
									if (av <= 0) return;
									var c = colorByApp[ha.name] || DA_PALETTE[5];
									if (!byColor[c]) { byColor[c] = 0; colorOrder.push(c); }
									byColor[c] += av;
								});
								slicesHtml = colorOrder.map(function(c) {
									var sp = Math.max(4, Math.round((byColor[c] * 100) / hv));
									return '<span class="zora-da-hour-seg" style="height:' + sp + '%;background:' + c + '"></span>';
								}).join('');
							}
							return '<div class="zora-da-hour-col" title="' + esc(tipLines.join('\n')) + '">' +
								'<div class="zora-da-hour-stack" style="height:' + barH + '%">' + slicesHtml + '</div>' +
							'</div>';
						}).join('') +
					'</div>' +
					'<div class="zora-da-hours-axis mono tabular"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>' +
				'</div>' +
			'</div>';

		// Ranked App List with 1-click Block / Unblock pill and inline schedule editor
		var listHtml = '';
		if (!rawApps.length) {
			listHtml = '<div class="zora-dh-empty">' + esc(T('da.empty')) + '</div>';
		} else {
			var openSchedApp = this._inspSchedApp || null;
			var dayNamesFull = isEn()
				? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
				: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
			listHtml = '<div class="zora-da-list">' + rawApps.map(function(a) {
				var disp = formatAppName(a.name) || a.name;
				var lastStr = fmtHHMM(a.last_ts);
				var canAct = !!resolvedIp;
				var isBlk = !!a.blocked && a.rule_id != null;
				var schedObj = isBlk ? parseSchedule(a.schedule, a.schedule_str) : null;
				var isSched = !!schedObj;
				var blkActive = isBlk ? (a.block_active !== false) : false;
				var isEditorOpen = (openSchedApp === a.name) && canAct;

				var rowTone = isBlk ? (blkActive ? ' is-blocked' : ' is-waiting') : '';
				var btnCls = 'zora-da-act-btn' + (isBlk ? ' is-blocked' : '');
				var btnLbl = isBlk ? T('da.unblock') : T('da.block');
				var btnTitle = !canAct ? T('da.no_ip_block') : (isBlk ? T('da.unblock') : T('da.block'));
				var schedBtnCls = 'zora-da-sched-btn' + (isSched ? (blkActive ? ' is-active' : ' is-waiting') : '') + (isEditorOpen ? ' is-open' : '');
				var schedBtnTitle = !canAct
					? T('da.no_ip_block')
					: (isSched ? (T('da.sched_title') + ' · ' + fmtScheduleRange(schedObj) + ' (' + fmtScheduleDays(schedObj.days) + ')') : T('da.sched_title'));

				var statusBadge = '';
				if (isBlk) {
					if (isSched) {
						var rngTxt = fmtScheduleRange(schedObj);
						statusBadge = blkActive
							? ('<span class="badge-pill is-danger tabular" title="' + esc(fmtScheduleDays(schedObj.days)) + '">' + esc(T('da.sched_blocking') + ' ' + rngTxt) + '</span>')
							: ('<span class="badge-pill is-warn tabular" title="' + esc(fmtScheduleDays(schedObj.days)) + '">' + esc(T('da.sched_waiting') + ' ' + rngTxt) + '</span>');
					} else {
						statusBadge = '<span class="badge-pill is-danger">' + esc(T('da.blocked')) + '</span>';
					}
				}

				var editorHtml = '';
				if (isEditorOpen) {
					var initMode = (!isBlk || isSched) ? 'timed' : 'always';
					var initStart = (schedObj && schedObj.start) || '22:00';
					var initStop = (schedObj && schedObj.stop) || '07:00';
					var initDays = (schedObj && schedObj.days) || [1, 2, 3, 4, 5, 6, 7];
					var dayMap = {};
					initDays.forEach(function(d) { dayMap[d] = true; });
					var dayKey = initDays.join(',');
					var dayPillsHtml = [1, 2, 3, 4, 5, 6, 7].map(function(d) {
						return '<button type="button" class="zora-da-day-pill' + (dayMap[d] ? ' is-on' : '') + '" data-da-sday="' + d + '" title="' + esc(dayNamesFull[d - 1]) + '" aria-pressed="' + (dayMap[d] ? 'true' : 'false') + '">' + esc(T('da.day_' + d)) + '</button>';
					}).join('');

					editorHtml =
						'<div class="zora-da-sched-editor" data-da-sched-panel="' + esc(a.name) + '" data-da-mode="' + initMode + '">' +
							'<div class="zora-da-sched-head">' +
								'<span class="zora-da-sched-title">' + SVG_CLOCK + '<span>' + esc(T('da.sched_title')) + '</span></span>' +
								'<div class="seg-control zora-mini-seg">' +
									'<button type="button" class="seg-btn' + (initMode === 'always' ? ' is-active' : '') + '" data-da-smode="always">' + esc(T('da.sched_always')) + '</button>' +
									'<button type="button" class="seg-btn' + (initMode === 'timed' ? ' is-active' : '') + '" data-da-smode="timed">' + esc(T('da.sched_timed')) + '</button>' +
								'</div>' +
							'</div>' +
							'<div class="zora-da-sched-body' + (initMode === 'always' ? ' is-hidden' : '') + '">' +
								'<div class="zora-da-sched-times">' +
									'<label class="zora-da-time-field">' +
										'<span>' + esc(T('range.start')) + '</span>' +
										'<input type="time" class="zora-da-time-input mono tabular" data-da-sstart value="' + esc(initStart) + '" />' +
									'</label>' +
									'<span class="zora-da-time-sep" aria-hidden="true">–</span>' +
									'<label class="zora-da-time-field">' +
										'<span>' + esc(T('range.end')) + '</span>' +
										'<input type="time" class="zora-da-time-input mono tabular" data-da-sstop value="' + esc(initStop) + '" />' +
									'</label>' +
								'</div>' +
								'<div class="zora-da-sched-presets">' +
									'<button type="button" class="micro-pill' + (dayKey === '1,2,3,4,5,6,7' ? ' is-live' : '') + '" data-da-spreset="daily">' + esc(T('da.sched_daily')) + '</button>' +
									'<button type="button" class="micro-pill' + (dayKey === '1,2,3,4,5' ? ' is-live' : '') + '" data-da-spreset="weekdays">' + esc(T('da.sched_weekdays')) + '</button>' +
									'<button type="button" class="micro-pill' + (dayKey === '6,7' ? ' is-live' : '') + '" data-da-spreset="weekends">' + esc(T('da.sched_weekends')) + '</button>' +
								'</div>' +
								'<div class="zora-da-day-pills">' + dayPillsHtml + '</div>' +
							'</div>' +
							'<div class="zora-da-sched-foot">' +
								'<button type="button" class="btn-ghost is-sm zora-da-sched-cancel" data-da-scancel>' + esc(T('da.sched_cancel')) + '</button>' +
								'<button type="button" class="btn-tactile is-primary is-sm zora-da-sched-save" data-da-ssave="' + esc(a.name) + '">' + esc(T('da.sched_save')) + '</button>' +
							'</div>' +
						'</div>';
				}

				return '<div class="zora-da-item">' +
					'<div class="zora-da-row is-clickable' + rowTone + '" role="button" tabindex="0" data-da-drill="' + esc(a.name) + '" data-da-drill-cls="' + esc(a.class || '') + '">' +
						zicons.appBadgeHTML(a.name, a.class || '', 20, 'is-sm') +
						'<div class="zora-da-row-mid">' +
							'<div class="zora-da-row-top">' +
								'<span class="zora-da-row-name">' + esc(disp) + '</span>' +
								(a.active ? '<span class="badge-pill is-ok">' + esc(T('da.active_badge')) + '</span>' : '') +
								statusBadge +
								(!isBlk && a.global_blocked ? '<span class="badge-pill is-danger">' + esc(T('da.global_blocked')) + '</span>' : '') +
								(!isBlk && a.dscp ? '<span class="badge-pill is-accent mono">' + esc(String(a.dscp).toUpperCase()) + '</span>' : '') +
							'</div>' +
							'<div class="zora-da-row-meta mono tabular">' +
								'<span>' + fmtBytes(a.bytes || 0) + '</span>' +
								'<span>·</span>' +
								'<span>' + esc(fmtMins(a.mins || 0)) + '</span>' +
								(lastStr ? ('<span>·</span><span>' + esc(lastStr) + '</span>') : '') +
							'</div>' +
						'</div>' +
						'<div class="zora-da-row-acts">' +
							'<button type="button" class="' + schedBtnCls + '" ' +
								(canAct ? '' : 'disabled ') +
								'title="' + esc(schedBtnTitle) + '" ' +
								'aria-label="' + esc(T('da.sched_title')) + '" ' +
								'aria-expanded="' + (isEditorOpen ? 'true' : 'false') + '" ' +
								'data-da-sched-toggle="' + esc(a.name) + '"' +
							'>' + SVG_CLOCK + '</button>' +
							'<button type="button" class="' + btnCls + '" ' +
								(canAct ? '' : 'disabled ') +
								'title="' + esc(btnTitle) + '" ' +
								'data-da-act="' + (isBlk ? 'unblock' : 'block') + '" ' +
								'data-da-app="' + esc(a.name) + '" ' +
								(isBlk ? ('data-da-rid="' + esc(String(a.rule_id)) + '" ') : '') +
							'>' + esc(btnLbl) + '</button>' +
						'</div>' +
						'<span class="zora-da-chev">' + SVG_CHEVRON_RIGHT + '</span>' +
					'</div>' +
					editorHtml +
				'</div>';
			}).join('') + '</div>';
		}

		contentEl.innerHTML = kpiHtml + activeHtml + shareHtml + hourlyHtml + listHtml;

		var refreshAfterQos = function() {
			return Promise.all([
				safeCall(zrpc.callDevApps(dev.ip || '', dev.mac || '', self._inspAppsRange || 'today')),
				safeCall(zrpc.callQosList())
			]).then(function(r) {
				if (r[1] && Array.isArray(r[1].rules)) {
					self.qosRules = r[1].rules;
					self.updateAppsCard();
					if (self.isWidgetVisible('qos')) self.updateQosCard();
				}
				if (self._inspAppsToken === token && document.body.contains(container)) {
					self.renderInspectorApps(container, dev, r[0] || {}, token);
				}
			});
		};

		contentEl.querySelectorAll('[data-da-sched-toggle]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				if (!resolvedIp) return;
				var appName = btn.getAttribute('data-da-sched-toggle') || '';
				self._inspSchedApp = (self._inspSchedApp === appName) ? null : appName;
				self.renderInspectorApps(container, dev, data, token);
			});
		});

		var panel = contentEl.querySelector('.zora-da-sched-editor');
		if (panel) {
			var syncPresetHighlight = function() {
				var picked = [];
				panel.querySelectorAll('[data-da-sday].is-on').forEach(function(p) {
					picked.push(Number(p.getAttribute('data-da-sday')));
				});
				picked.sort(function(a, b) { return a - b; });
				var key = picked.join(',');
				panel.querySelectorAll('[data-da-spreset]').forEach(function(pb) {
					var pk = pb.getAttribute('data-da-spreset');
					var match = (pk === 'daily' && key === '1,2,3,4,5,6,7')
						|| (pk === 'weekdays' && key === '1,2,3,4,5')
						|| (pk === 'weekends' && key === '6,7');
					pb.classList.toggle('is-live', match);
				});
			};

			panel.querySelectorAll('[data-da-smode]').forEach(function(mb) {
				mb.addEventListener('click', function() {
					var m = mb.getAttribute('data-da-smode');
					panel.setAttribute('data-da-mode', m);
					panel.querySelectorAll('[data-da-smode]').forEach(function(b) {
						b.classList.toggle('is-active', b === mb);
					});
					var bodyEl = panel.querySelector('.zora-da-sched-body');
					if (bodyEl) bodyEl.classList.toggle('is-hidden', m === 'always');
				});
			});

			panel.querySelectorAll('[data-da-spreset]').forEach(function(pb) {
				pb.addEventListener('click', function() {
					var pk = pb.getAttribute('data-da-spreset');
					var set = pk === 'weekdays' ? { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 }
						: (pk === 'weekends' ? { 6: 1, 7: 1 } : { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 });
					panel.querySelectorAll('[data-da-sday]').forEach(function(db) {
						var d = Number(db.getAttribute('data-da-sday'));
						var on = !!set[d];
						db.classList.toggle('is-on', on);
						db.setAttribute('aria-pressed', on ? 'true' : 'false');
					});
					syncPresetHighlight();
				});
			});

			panel.querySelectorAll('[data-da-sday]').forEach(function(db) {
				db.addEventListener('click', function() {
					var on = !db.classList.contains('is-on');
					db.classList.toggle('is-on', on);
					db.setAttribute('aria-pressed', on ? 'true' : 'false');
					syncPresetHighlight();
				});
			});

			var cancelBtn = panel.querySelector('[data-da-scancel]');
			if (cancelBtn) {
				cancelBtn.addEventListener('click', function() {
					self._inspSchedApp = null;
					self.renderInspectorApps(container, dev, data, token);
				});
			}

			var saveBtn = panel.querySelector('[data-da-ssave]');
			if (saveBtn) {
				saveBtn.addEventListener('click', function() {
					if (!resolvedIp) return;
					var appName = saveBtn.getAttribute('data-da-ssave') || '';
					var disp = formatAppName(appName) || appName;
					var mode = panel.getAttribute('data-da-mode') || 'timed';
					var schedStr = '';
					if (mode === 'timed') {
						var startEl = panel.querySelector('[data-da-sstart]');
						var stopEl = panel.querySelector('[data-da-sstop]');
						var sv = startEl ? String(startEl.value || '').trim() : '';
						var ev = stopEl ? String(stopEl.value || '').trim() : '';
						var days = [];
						panel.querySelectorAll('[data-da-sday].is-on').forEach(function(db) {
							days.push(Number(db.getAttribute('data-da-sday')));
						});
						if (!/^\d{2}:\d{2}$/.test(sv) || !/^\d{2}:\d{2}$/.test(ev) || sv === ev || !days.length) {
							toast(T('da.sched_invalid'), 'danger');
							return;
						}
						schedStr = buildScheduleStr(sv, ev, days);
					}
					saveBtn.disabled = true;
					zrpc.callQosAdd(resolvedIp, appName, 'block', schedStr).then(function() {
						self._inspSchedApp = null;
						toast(T(mode === 'timed' ? 'da.toast_scheduled' : 'da.toast_blocked', { app: disp }), 'ok');
						return refreshAfterQos();
					}).catch(function(err) {
						saveBtn.disabled = false;
						toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger');
					});
				});
			}
		}

		contentEl.querySelectorAll('[data-da-act]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				if (!resolvedIp) return;
				var act = btn.getAttribute('data-da-act');
				var appName = btn.getAttribute('data-da-app') || '';
				var rid = btn.getAttribute('data-da-rid') || '';
				var disp = formatAppName(appName) || appName;
				btn.disabled = true;
				var p = (act === 'unblock')
					? zrpc.callQosDel(rid)
					: zrpc.callQosAdd(resolvedIp, appName, 'block', '');
				p.then(function() {
					if (self._inspSchedApp === appName) self._inspSchedApp = null;
					toast(T(act === 'unblock' ? 'da.toast_unblocked' : 'da.toast_blocked', { app: disp }), 'ok');
					return refreshAfterQos();
				}).catch(function(err) {
					btn.disabled = false;
					toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger');
				});
			});
		});

		contentEl.querySelectorAll('[data-da-drill]').forEach(function(el) {
			var openDrill = function(ev) {
				if (ev && ev.target && ev.target.closest && ev.target.closest('.zora-da-row-acts')) return;
				var appName = el.getAttribute('data-da-drill') || '';
				var appCls = el.getAttribute('data-da-drill-cls') || '';
				if (!appName) return;
				var drillDev = Object.assign({}, dev, { ip: resolvedIp || dev.ip || '' });
				self.pushInspector({ kind: 'devapp', dev: drillDev, app: appName, appClass: appCls });
			};
			el.addEventListener('click', openDrill);
			if (el.tagName !== 'BUTTON') {
				el.addEventListener('keydown', function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openDrill(ev); }
				});
			}
		});
	},

	findDevAppBlockRule: function(ip, appName) {
		var targetIp = String(ip || '').trim();
		var targetApp = String(appName || '').trim().toLowerCase();
		if (!targetIp || !targetApp) return null;
		var rules = Array.isArray(this.qosRules) ? this.qosRules : [];
		for (var i = 0; i < rules.length; i++) {
			var r = rules[i];
			if (r && r.action === 'block' && String(r.ip || '').trim() === targetIp && String(r.app || '').trim().toLowerCase() === targetApp) {
				return r;
			}
		}
		return null;
	},

	renderAppInspector: function(entry) {
		var self = this;
		var appName = entry.app || '';
		var appClass = entry.appClass || '';
		var activeTab = entry.tab === 'endpoints' ? 'endpoints' : 'devices';
		this._inspAppTab = activeTab;
		this.activeDrawerIp = null;
		this.activeDrawerMac = null;
		this._activeInspDev = null;
		var token = this._inspEpToken;

		var dispTitle = formatAppName(appName) || appName;
		var cachedApp = null;
		var statsApps = (this.appStats && Array.isArray(this.appStats.apps)) ? this.appStats.apps : [];
		for (var i = 0; i < statsApps.length; i++) {
			if (statsApps[i] && statsApps[i].name === appName) { cachedApp = statsApps[i]; break; }
		}
		if (!appClass && cachedApp && cachedApp.class) appClass = cachedApp.class;

		document.getElementById('zora-insp-name').textContent = dispTitle;
		var initMeta = [];
		if (appClass) initMeta.push(appClass);
		if (cachedApp && cachedApp.bytes) initMeta.push(fmtBytes(cachedApp.bytes));
		document.getElementById('zora-insp-meta').textContent = initMeta.length ? initMeta.join(' · ') : T('common.loading');
		this.renderInspectorAppIconBtn(appName, appClass, null);

		var body = document.getElementById('zora-insp-body');
		body.innerHTML =
			'<div class="seg-control zora-insp-tabs" role="tablist">' +
				'<button type="button" role="tab" class="seg-btn' + (activeTab === 'devices' ? ' is-active' : '') + '" aria-selected="' + String(activeTab === 'devices') + '" data-app-insp-tab="devices" id="zora-app-tab-devices">' + esc(T('ep.tab_devices')) + '</button>' +
				'<button type="button" role="tab" class="seg-btn' + (activeTab === 'endpoints' ? ' is-active' : '') + '" aria-selected="' + String(activeTab === 'endpoints') + '" data-app-insp-tab="endpoints" id="zora-app-tab-endpoints">' + esc(T('ep.tab_endpoints')) + '</button>' +
			'</div>' +
			'<div id="zora-app-pane-devices" class="zora-insp-pane' + (activeTab === 'devices' ? '' : ' is-hidden') + '">' +
				'<div class="zora-dh-skel" aria-busy="true">' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:74%"></span><span class="zora-dh-skel-val"></span></div>' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:52%"></span><span class="zora-dh-skel-val"></span></div>' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:66%"></span><span class="zora-dh-skel-val"></span></div>' +
				'</div>' +
			'</div>' +
			'<div id="zora-app-pane-endpoints" class="zora-insp-pane' + (activeTab === 'endpoints' ? '' : ' is-hidden') + '">' +
				'<div class="zora-dh-skel" aria-busy="true">' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:82%"></span><span class="zora-dh-skel-val"></span></div>' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:60%"></span><span class="zora-dh-skel-val"></span></div>' +
				'</div>' +
			'</div>';

		var paneDevs = document.getElementById('zora-app-pane-devices');
		var paneEp = document.getElementById('zora-app-pane-endpoints');
		var switchTab = function(tab) {
			self._inspAppTab = tab;
			entry.tab = tab;
			body.querySelectorAll('[data-app-insp-tab]').forEach(function(b) {
				var on = b.getAttribute('data-app-insp-tab') === tab;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-selected', String(on));
			});
			if (paneDevs) paneDevs.classList.toggle('is-hidden', tab !== 'devices');
			if (paneEp) paneEp.classList.toggle('is-hidden', tab !== 'endpoints');
		};
		body.querySelectorAll('[data-app-insp-tab]').forEach(function(b) {
			b.addEventListener('click', function() {
				switchTab(b.getAttribute('data-app-insp-tab'));
			});
		});

		var loadData = function() {
			zrpc.callAppEndpoints(appName, '', '').then(function(res) {
				if (self._inspEpToken !== token || !document.body.contains(body)) return;
				res = res || {};
				var resolvedApp = res.app || appName;
				var resolvedCls = res.app_class || appClass || '';
				entry.appClass = resolvedCls;
				if (resolvedCls !== appClass) {
					appClass = resolvedCls;
					self.renderInspectorAppIconBtn(resolvedApp, resolvedCls, null);
				}

				var devs = Array.isArray(res.devices) ? res.devices : [];
				var eps = Array.isArray(res.endpoints) ? res.endpoints : [];
				var totalBytes = Number(res.total_bytes || 0);
				if (totalBytes === 0 && devs.length) {
					devs.forEach(function(d) { totalBytes += Number(d.bytes || 0); });
				}
				if (totalBytes === 0 && cachedApp && cachedApp.bytes) {
					totalBytes = Number(cachedApp.bytes || 0);
				}
				var dirB = Number(res.direct_bytes || 0);
				var prxB = Number(res.proxy_bytes || 0);
				var metaParts = [];
				if (resolvedCls) metaParts.push(resolvedCls);
				metaParts.push(fmtBytes(totalBytes));
				if (dirB > 0 || prxB > 0) {
					metaParts.push(T('ep.direct') + ' ' + fmtBytes(dirB) + ' / ' + T('ep.proxy') + ' ' + fmtBytes(prxB));
				}
				metaParts.push(T('apps.dev_count', { n: devs.length }));
				var metaEl = document.getElementById('zora-insp-meta');
				if (metaEl) metaEl.textContent = metaParts.join(' · ');

				var tabDevBtn = document.getElementById('zora-app-tab-devices');
				var tabEpBtn = document.getElementById('zora-app-tab-endpoints');
				if (tabDevBtn) tabDevBtn.textContent = T('ep.tab_devices') + (devs.length ? (' (' + devs.length + ')') : '');
				if (tabEpBtn) tabEpBtn.textContent = T('ep.tab_endpoints') + (eps.length ? (' (' + eps.length + ')') : '');

				if (paneDevs) {
					if (!devs.length) {
						paneDevs.innerHTML = '<div class="zora-dh-empty">' + esc(T('ep.dev_list_empty')) + '</div>';
					} else {
						var sumDevBytes = 0;
						devs.forEach(function(d) { sumDevBytes += Number(d.bytes || 0); });
						var denom = Math.max(1, sumDevBytes || totalBytes || 1);
						var maxDevB = Math.max(1, Number(devs[0].bytes || 0));
						paneDevs.innerHTML = '<div class="zora-app-dev-list">' + devs.map(function(d, idx) {
							var info = self.devInfoFor(d);
							var dn = zrpc.stripEmoji(info.name || d.name) || d.ip || d.mac || '-';
							var pct = Math.max(4, Math.round((Number(d.bytes || 0) * 100) / maxDevB));
							var share = Math.round((Number(d.bytes || 0) * 100) / denom);
							var epCnt = Number(d.endpoints_count || 0);
							var lastStr = fmtHHMM(d.last_ts);
							var subParts = [];
							if (d.ip && dn !== d.ip) subParts.push(d.ip);
							if (epCnt > 0) subParts.push(T('ep.ep_count', { n: epCnt }));
							if (lastStr) subParts.push(lastStr);
							return '<div class="zora-app-dev-card" role="button" tabindex="0" data-app-dev-idx="' + idx + '">' +
								'<div class="zora-app-dev-row">' +
									zicons.deviceBadgeHTML(info, 30) +
									'<div class="zora-app-dev-mid">' +
										'<div class="zora-app-dev-top">' +
											(d.active ? '<span class="zora-ep-live-dot" title="' + esc(T('ep.live')) + '"></span>' : '') +
											'<span class="zora-app-dev-name">' + esc(dn) + '</span>' +
											'<span class="zora-app-dev-bytes mono tabular">' + fmtBytes(d.bytes || 0) + ' · ' + share + '%</span>' +
											'<span class="zora-app-chev">' + SVG_CHEVRON_RIGHT + '</span>' +
										'</div>' +
										(subParts.length ? '<div class="zora-app-dev-sub mono tabular">' + esc(subParts.join(' · ')) + '</div>' : '') +
										'<div class="zora-app-track"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--accent)"></div></div>' +
									'</div>' +
								'</div>' +
							'</div>';
						}).join('') + '</div>';

						paneDevs.querySelectorAll('[data-app-dev-idx]').forEach(function(card) {
							var openDevApp = function() {
								var di = Number(card.getAttribute('data-app-dev-idx'));
								var d = devs[di];
								if (!d) return;
								var info = self.devInfoFor(d);
								var dn = zrpc.stripEmoji(info.name || d.name) || d.ip || d.mac || '';
								var devObj = self.findDevice(d.ip, d.mac, {
									ip: d.ip || '',
									mac: d.mac || '',
									name: dn,
									vendor: info.vendor || ''
								});
								if (!devObj) return;
								self.pushInspector({
									kind: 'devapp',
									dev: devObj,
									app: resolvedApp,
									appClass: resolvedCls
								});
							};
							card.addEventListener('click', openDevApp);
							card.addEventListener('keydown', function(ev) {
								if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openDevApp(); }
							});
						});
					}
				}

				if (paneEp) {
					self.renderEndpointsSection(paneEp, res, { mode: 'app', app: resolvedApp, onRefresh: loadData });
				}
			}).catch(function() {
				if (self._inspEpToken !== token || !document.body.contains(body)) return;
				var errHtml = '<div class="zora-dh-empty">' + esc(T('ep.load_failed')) + '</div>';
				if (paneDevs) paneDevs.innerHTML = errHtml;
				if (paneEp) paneEp.innerHTML = errHtml;
			});
		};

		loadData();
	},

	renderDevAppInspector: function(entry) {
		var self = this;
		var dev = entry.dev || {};
		var appName = entry.app || '';
		var appClass = entry.appClass || '';
		var token = this._inspEpToken;
		this._inspDevAppSchedOpen = false;
		this.activeDrawerIp = dev.ip || '';
		this.activeDrawerMac = dev.mac || '';
		this._activeInspDev = dev;

		var devInfo = this.devInfoFor(dev);
		var devTitle = zrpc.stripEmoji(devInfo.name || dev.name) || dev.ip || dev.mac || '-';
		var dispApp = formatAppName(appName) || appName;
		var prevEntry = (this._inspStack && this._inspStack.length > 1)
			? this._inspStack[this._inspStack.length - 2]
			: null;
		var showDevShortcut = !!(prevEntry && prevEntry.kind === 'app');

		document.getElementById('zora-insp-name').textContent = dispApp;
		document.getElementById('zora-insp-meta').textContent = devTitle + (dev.ip ? (' · ' + dev.ip) : '');
		this.renderInspectorAppIconBtn(appName, appClass, devInfo);

		var body = document.getElementById('zora-insp-body');
		body.innerHTML =
			'<div class="zora-ep-kpis tabular" id="zora-devapp-kpis">' +
				'<div class="zora-ep-kpi"><span class="zora-ep-kpi-lbl">' + esc(T('ep.total')) + '</span><strong class="mono" id="zora-devapp-tot">-</strong></div>' +
				'<div class="zora-ep-kpi"><span class="zora-ep-kpi-lbl">' + esc(T('ep.direct')) + '</span><strong class="mono" id="zora-devapp-dir">-</strong></div>' +
				'<div class="zora-ep-kpi"><span class="zora-ep-kpi-lbl">' + esc(T('ep.proxy')) + '</span><strong class="mono" id="zora-devapp-prx">-</strong></div>' +
				'<div class="zora-ep-kpi"><span class="zora-ep-kpi-lbl">' + esc(T('ep.count')) + '</span><strong class="mono" id="zora-devapp-cnt">-</strong></div>' +
			'</div>' +
			'<div id="zora-devapp-actbar"></div>' +
			'<div id="zora-devapp-endpoints">' +
				'<div class="zora-dh-skel" aria-busy="true">' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:78%"></span><span class="zora-dh-skel-val"></span></div>' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:58%"></span><span class="zora-dh-skel-val"></span></div>' +
					'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:68%"></span><span class="zora-dh-skel-val"></span></div>' +
				'</div>' +
			'</div>';

		var resolvedIp = dev.ip || '';
		var resolvedApp = appName;
		var actBarEl = document.getElementById('zora-devapp-actbar');
		var epBox = document.getElementById('zora-devapp-endpoints');

		var loadData = null;

		var renderActBar = function() {
			if (!actBarEl || !document.body.contains(actBarEl)) return;
			var rule = self.findDevAppBlockRule(resolvedIp, resolvedApp);
			var canAct = !!resolvedIp;
			var isBlk = !!(rule && rule.id != null);
			var schedObj = isBlk ? parseSchedule(rule.schedule, rule.schedule_str) : null;
			var isSched = !!schedObj;
			var blkActive = isBlk ? (rule.block_active !== false) : false;
			var isEditorOpen = !!self._inspDevAppSchedOpen && canAct;

			var btnCls = 'zora-da-act-btn' + (isBlk ? ' is-blocked' : '');
			var btnLbl = isBlk ? T('da.unblock') : T('da.block');
			var btnTitle = !canAct ? T('da.no_ip_block') : btnLbl;
			var schedBtnCls = 'zora-da-sched-btn' + (isSched ? (blkActive ? ' is-active' : ' is-waiting') : '') + (isEditorOpen ? ' is-open' : '');
			var schedBtnTitle = !canAct
				? T('da.no_ip_block')
				: (isSched ? (T('da.sched_title') + ' · ' + fmtScheduleRange(schedObj) + ' (' + fmtScheduleDays(schedObj.days) + ')') : T('da.sched_title'));

			var statusHtml = '';
			if (isBlk) {
				if (isSched) {
					var rngTxt = fmtScheduleRange(schedObj);
					statusHtml = blkActive
						? ('<span class="badge-pill is-danger tabular">' + esc(T('da.sched_blocking') + ' ' + rngTxt) + '</span>')
						: ('<span class="badge-pill is-warn tabular">' + esc(T('da.sched_waiting') + ' ' + rngTxt) + '</span>');
				} else {
					statusHtml = '<span class="badge-pill is-danger">' + esc(T('da.blocked')) + '</span>';
				}
			}

			var editorHtml = '';
			if (isEditorOpen) {
				var dayNamesFull = isEn()
					? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
					: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
				var initMode = (!isBlk || isSched) ? 'timed' : 'always';
				var initStart = (schedObj && schedObj.start) || '22:00';
				var initStop = (schedObj && schedObj.stop) || '07:00';
				var initDays = (schedObj && schedObj.days) || [1, 2, 3, 4, 5, 6, 7];
				var dayMap = {};
				initDays.forEach(function(d) { dayMap[d] = true; });
				var dayKey = initDays.join(',');
				var dayPillsHtml = [1, 2, 3, 4, 5, 6, 7].map(function(d) {
					return '<button type="button" class="zora-da-day-pill' + (dayMap[d] ? ' is-on' : '') + '" data-da-sday="' + d + '" title="' + esc(dayNamesFull[d - 1]) + '" aria-pressed="' + (dayMap[d] ? 'true' : 'false') + '">' + esc(T('da.day_' + d)) + '</button>';
				}).join('');

				editorHtml =
					'<div class="zora-da-sched-editor zora-ep-sched-box" data-da-mode="' + initMode + '">' +
						'<div class="zora-da-sched-head">' +
							'<span class="zora-da-sched-title">' + SVG_CLOCK + '<span>' + esc(T('da.sched_title')) + '</span></span>' +
							'<div class="seg-control zora-mini-seg">' +
								'<button type="button" class="seg-btn' + (initMode === 'always' ? ' is-active' : '') + '" data-da-smode="always">' + esc(T('da.sched_always')) + '</button>' +
								'<button type="button" class="seg-btn' + (initMode === 'timed' ? ' is-active' : '') + '" data-da-smode="timed">' + esc(T('da.sched_timed')) + '</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-da-sched-body' + (initMode === 'always' ? ' is-hidden' : '') + '">' +
							'<div class="zora-da-sched-times">' +
								'<label class="zora-da-time-field"><span>' + esc(T('range.start')) + '</span><input type="time" class="zora-da-time-input mono tabular" data-da-sstart value="' + esc(initStart) + '" /></label>' +
								'<span class="zora-da-time-sep" aria-hidden="true">–</span>' +
								'<label class="zora-da-time-field"><span>' + esc(T('range.end')) + '</span><input type="time" class="zora-da-time-input mono tabular" data-da-sstop value="' + esc(initStop) + '" /></label>' +
							'</div>' +
							'<div class="zora-da-sched-presets">' +
								'<button type="button" class="micro-pill' + (dayKey === '1,2,3,4,5,6,7' ? ' is-live' : '') + '" data-da-spreset="daily">' + esc(T('da.sched_daily')) + '</button>' +
								'<button type="button" class="micro-pill' + (dayKey === '1,2,3,4,5' ? ' is-live' : '') + '" data-da-spreset="weekdays">' + esc(T('da.sched_weekdays')) + '</button>' +
								'<button type="button" class="micro-pill' + (dayKey === '6,7' ? ' is-live' : '') + '" data-da-spreset="weekends">' + esc(T('da.sched_weekends')) + '</button>' +
							'</div>' +
							'<div class="zora-da-day-pills">' + dayPillsHtml + '</div>' +
						'</div>' +
						'<div class="zora-da-sched-foot">' +
							'<button type="button" class="btn-ghost is-sm zora-da-sched-cancel" data-da-scancel>' + esc(T('da.sched_cancel')) + '</button>' +
							'<button type="button" class="btn-tactile is-primary is-sm zora-da-sched-save" data-da-ssave>' + esc(T('da.sched_save')) + '</button>' +
						'</div>' +
					'</div>';
			}

			actBarEl.innerHTML =
				'<div class="zora-ep-toolbar">' +
					'<div class="zora-ep-toolbar-left">' +
						'<button type="button" class="' + btnCls + '" ' + (canAct ? '' : 'disabled ') + 'title="' + esc(btnTitle) + '" id="zora-devapp-blk-btn">' + esc(btnLbl) + '</button>' +
						'<button type="button" class="' + schedBtnCls + '" ' + (canAct ? '' : 'disabled ') + 'title="' + esc(schedBtnTitle) + '" aria-label="' + esc(T('da.sched_title')) + '" aria-expanded="' + String(isEditorOpen) + '" id="zora-devapp-sched-btn">' + SVG_CLOCK + '</button>' +
						statusHtml +
					'</div>' +
					'<div class="zora-ep-toolbar-right">' +
						(showDevShortcut ? ('<button type="button" class="zora-ep-dev-link" id="zora-devapp-dev-link">' + esc(T('ep.dev_detail')) + ' ' + SVG_CHEVRON_RIGHT + '</button>') : '') +
						'<button type="button" class="zora-ep-refresh-btn" id="zora-devapp-refresh-btn" title="' + esc(T('common.refresh')) + '" aria-label="' + esc(T('common.refresh')) + '">' + SVG_REFRESH + '</button>' +
					'</div>' +
				'</div>' +
				editorHtml;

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

			var blkBtn = document.getElementById('zora-devapp-blk-btn');
			if (blkBtn) {
				blkBtn.addEventListener('click', function() {
					if (!resolvedIp) return;
					blkBtn.disabled = true;
					var p = isBlk
						? zrpc.callQosDel(String(rule.id))
						: zrpc.callQosAdd(resolvedIp, resolvedApp, 'block', '');
					p.then(function() {
						self._inspDevAppSchedOpen = false;
						toast(T(isBlk ? 'da.toast_unblocked' : 'da.toast_blocked', { app: dispApp }), 'ok');
						return refreshRules();
					}).catch(function(err) {
						blkBtn.disabled = false;
						toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger');
					});
				});
			}

			var schedBtn = document.getElementById('zora-devapp-sched-btn');
			if (schedBtn) {
				schedBtn.addEventListener('click', function() {
					if (!resolvedIp) return;
					self._inspDevAppSchedOpen = !self._inspDevAppSchedOpen;
					renderActBar();
				});
			}

			var devLink = document.getElementById('zora-devapp-dev-link');
			if (devLink) {
				devLink.addEventListener('click', function() {
					var fullDev = self.findDevice(resolvedIp, dev.mac, dev) || dev;
					self.pushInspector({ kind: 'device', dev: fullDev, focusLimits: false, initialTab: 'overview' });
				});
			}

			var refBtn = document.getElementById('zora-devapp-refresh-btn');
			if (refBtn && loadData) {
				refBtn.addEventListener('click', function() {
					refBtn.classList.add('is-spinning');
					loadData(function() {
						if (refBtn && document.body.contains(refBtn)) refBtn.classList.remove('is-spinning');
					});
				});
			}

			var panel = actBarEl.querySelector('.zora-da-sched-editor');
			if (panel) {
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
				panel.querySelectorAll('[data-da-smode]').forEach(function(mb) {
					mb.addEventListener('click', function() {
						var m = mb.getAttribute('data-da-smode');
						panel.setAttribute('data-da-mode', m);
						panel.querySelectorAll('[data-da-smode]').forEach(function(b) { b.classList.toggle('is-active', b === mb); });
						var bEl = panel.querySelector('.zora-da-sched-body');
						if (bEl) bEl.classList.toggle('is-hidden', m === 'always');
					});
				});
				panel.querySelectorAll('[data-da-spreset]').forEach(function(pb) {
					pb.addEventListener('click', function() {
						var pk = pb.getAttribute('data-da-spreset');
						var set = pk === 'weekdays' ? { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 }
							: (pk === 'weekends' ? { 6: 1, 7: 1 } : { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 });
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
				if (cBtn) cBtn.addEventListener('click', function() { self._inspDevAppSchedOpen = false; renderActBar(); });
				var sBtn = panel.querySelector('[data-da-ssave]');
				if (sBtn) {
					sBtn.addEventListener('click', function() {
						if (!resolvedIp) return;
						var mode = panel.getAttribute('data-da-mode') || 'timed';
						var schedStr = '';
						if (mode === 'timed') {
							var sEl = panel.querySelector('[data-da-sstart]');
							var eEl = panel.querySelector('[data-da-sstop]');
							var sv = sEl ? String(sEl.value || '').trim() : '';
							var ev = eEl ? String(eEl.value || '').trim() : '';
							var days = [];
							panel.querySelectorAll('[data-da-sday].is-on').forEach(function(db) { days.push(Number(db.getAttribute('data-da-sday'))); });
							if (!/^\d{2}:\d{2}$/.test(sv) || !/^\d{2}:\d{2}$/.test(ev) || sv === ev || !days.length) {
								toast(T('da.sched_invalid'), 'danger');
								return;
							}
							schedStr = buildScheduleStr(sv, ev, days);
						}
						sBtn.disabled = true;
						zrpc.callQosAdd(resolvedIp, resolvedApp, 'block', schedStr).then(function() {
							self._inspDevAppSchedOpen = false;
							toast(T(mode === 'timed' ? 'da.toast_scheduled' : 'da.toast_blocked', { app: dispApp }), 'ok');
							return refreshRules();
						}).catch(function(err) {
							sBtn.disabled = false;
							toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger');
						});
					});
				}
			}
		};

		loadData = function(doneCb) {
			zrpc.callAppEndpoints(appName, dev.ip || '', dev.mac || '').then(function(res) {
				if (self._inspEpToken !== token || !document.body.contains(body)) return;
				res = res || {};
				resolvedApp = res.app || appName;
				if (res.ip) resolvedIp = res.ip;
				var resolvedCls = res.app_class || appClass || '';
				if (resolvedCls !== appClass) {
					appClass = resolvedCls;
					entry.appClass = resolvedCls;
					self.renderInspectorAppIconBtn(resolvedApp, resolvedCls, devInfo);
				}
				var eps = Array.isArray(res.endpoints) ? res.endpoints : [];
				var totB = Number(res.total_bytes || 0);
				var dirB = Number(res.direct_bytes || 0);
				var prxB = Number(res.proxy_bytes || 0);

				var metaEl = document.getElementById('zora-insp-meta');
				if (metaEl) {
					var mParts = [devTitle];
					if (resolvedIp) mParts.push(resolvedIp);
					if (totB > 0) mParts.push(fmtBytes(totB));
					metaEl.textContent = mParts.join(' · ');
				}
				var totEl = document.getElementById('zora-devapp-tot');
				var dirEl = document.getElementById('zora-devapp-dir');
				var prxEl = document.getElementById('zora-devapp-prx');
				var cntEl = document.getElementById('zora-devapp-cnt');
				if (totEl) totEl.textContent = fmtBytes(totB);
				if (dirEl) dirEl.textContent = fmtBytes(dirB);
				if (prxEl) prxEl.textContent = fmtBytes(prxB);
				if (cntEl) cntEl.textContent = String(eps.length);

				renderActBar();
				if (epBox) {
					self.renderEndpointsSection(epBox, res, { mode: 'devapp', app: resolvedApp, onRefresh: loadData });
				}
				if (typeof doneCb === 'function') doneCb();
			}).catch(function() {
				if (self._inspEpToken !== token || !document.body.contains(body)) return;
				if (epBox) epBox.innerHTML = '<div class="zora-dh-empty">' + esc(T('ep.load_failed')) + '</div>';
				if (typeof doneCb === 'function') doneCb();
			});
		};

		renderActBar();
		loadData();
	},

	renderEndpointsSection: function(container, res, opts) {
		if (!container) return;
		var self = this;
		opts = opts || {};
		var mode = opts.mode || 'devapp';
		var curApp = (res && res.app) || (opts && opts.app) || '';
		var endpoints = (res && Array.isArray(res.endpoints)) ? res.endpoints : [];
		var sigs = (res && Array.isArray(res.sigs)) ? res.sigs : [];
		var learnedIps = (res && Array.isArray(res.learned_ips)) ? res.learned_ips : [];

		var listHtml = '';
		if (!endpoints.length) {
			listHtml = '<div class="zora-dh-empty">' + esc(T('ep.empty')) + '</div>';
		} else {
			listHtml = '<div class="zora-ep-list">' + endpoints.map(function(ep) {
				var host = String(ep.host || '').trim();
				var primary = host || String(ep.key || '').trim() || '-';
				var rawIps = Array.isArray(ep.ips) ? ep.ips : [];
				var dispIps = host
					? rawIps.filter(Boolean)
					: rawIps.filter(function(ip) { return ip && ip !== primary; });
				var dB = Number(ep.direct_bytes || 0);
				var pB = Number(ep.proxy_bytes || 0);
				var outTip = ep.outbound ? String(ep.outbound) : '';
				var modePill = '';
				if (dB > 0 && pB === 0) {
					modePill = '<span class="zora-ep-mode is-direct">' + esc(T('ep.direct')) + '</span>';
				} else if (pB > 0 && dB === 0) {
					modePill = '<span class="zora-ep-mode is-proxy"' + (outTip ? (' title="' + esc(outTip) + '"') : '') + '>' + esc(T('ep.proxy')) + '</span>';
				} else if (dB > 0 && pB > 0) {
					modePill = '<span class="zora-ep-mode is-mix"' + (outTip ? (' title="' + esc(outTip) + '"') : '') + '>' + esc(T('ep.mix')) + '</span>';
				}

				var ipsHtml = '';
				if (dispIps.length) {
					var headIps = dispIps.slice(0, 3);
					var tailIps = dispIps.slice(3);
					ipsHtml = '<div class="zora-ep-ips">' +
						headIps.map(function(ip) {
							return '<button type="button" class="zora-ep-ip-chip mono" data-ep-copy="' + esc(ip) + '" title="' + esc(T('ep.copy')) + '">' + esc(ip) + '</button>';
						}).join('') +
						(tailIps.length ? (
							'<span class="zora-ep-ips-extra" hidden>' +
								tailIps.map(function(ip) {
									return '<button type="button" class="zora-ep-ip-chip mono" data-ep-copy="' + esc(ip) + '" title="' + esc(T('ep.copy')) + '">' + esc(ip) + '</button>';
								}).join('') +
							'</span>' +
							'<button type="button" class="zora-ep-more-btn mono" data-ep-expand-ips="1">+' + tailIps.length + ' IP</button>'
						) : '') +
					'</div>';
				}

				var metaItems = [];
				var hits = Number(ep.hits || 0);
				if (hits > 0) metaItems.push(T('ep.hits', { n: hits }));
				var tStr = fmtHHMMSS(ep.last_ts);
				if (tStr) metaItems.push(tStr);
				if (mode === 'app' && Number(ep.dev_count || 0) > 1) {
					metaItems.push(T('apps.dev_count', { n: Number(ep.dev_count) }));
				}

				var copyTarget = host || (rawIps[0] || primary);
				var canDomAct = isDomainHost(host);
				var primaryVal = (primary && primary !== '-') ? primary : '';
				var epHost = canDomAct ? host : '';
				var epIp = rawIps[0] || (!canDomAct ? primaryVal : '');
				var canClassify = !!(canDomAct || rawIps.length > 0 || primaryVal);
				var isUnclassified = (!curApp || curApp === '未识别' || curApp === 'Unclassified');
				var clsLbl = isUnclassified
					? Ltxt('归类', 'Classify')
					: Ltxt('改归类', 'Reassign');
				var clsTip = isUnclassified
					? Ltxt('手动标记所属应用（最高优先级）', 'Classify domain/IP to an app (highest priority)')
					: Ltxt('重新指定所属应用（最高优先级覆盖）', 'Reassign to another app (highest-priority override)');
				var clsClass = isUnclassified
					? 'zora-ep-act-btn zora-ep-cls-btn'
					: 'zora-ep-act-btn zora-ep-cls-btn is-reassign';
				var actsHtml =
					'<div class="zora-ep-acts">' +
						(canDomAct ? (
							'<button type="button" class="zora-ep-act-btn is-danger" data-ep-block="' + esc(host) + '" title="' + esc(T('ep.block') + ' ' + host) + '">' + esc(T('ep.block')) + '</button>' +
							'<button type="button" class="zora-ep-act-btn is-ok" data-ep-allow="' + esc(host) + '" title="' + esc(T('dom.allow_title', { domain: host })) + '">' + esc(T('ep.allow')) + '</button>'
						) : '') +
						(canClassify ? (
							'<button type="button" class="' + clsClass + '" data-ep-classify="1" data-ep-host="' + esc(epHost) + '" data-ep-ip="' + esc(epIp) + '" title="' + esc(clsTip) + '">' + esc(clsLbl) + '</button>'
						) : '') +
					'</div>';

				return '<div class="zora-ep-row">' +
					'<div class="zora-ep-top">' +
						(ep.active ? '<span class="zora-ep-live-dot" title="' + esc(T('ep.live')) + '"></span>' : '') +
						'<div class="zora-ep-target-wrap" style="display:flex;align-items:center;gap:4px;min-width:0;flex:1;">' +
							'<span class="zora-ep-target mono" style="flex:0 1 auto;" title="' + esc(primary) + '">' + esc(primary) + '</span>' +
							'<button type="button" class="zora-ep-copy-inline" data-ep-copy="' + esc(copyTarget) + '" title="' + esc(T('ep.copy')) + '" aria-label="' + esc(T('ep.copy')) + '">' + SVG_COPY + '</button>' +
						'</div>' +
						modePill +
						'<span class="zora-ep-bytes mono tabular">' + fmtBytes(ep.bytes || 0) + '</span>' +
					'</div>' +
					'<div class="zora-ep-bot">' +
						'<div class="zora-ep-meta-wrap">' +
							ipsHtml +
							(metaItems.length ? '<div class="zora-ep-sub mono tabular">' + esc(metaItems.join(' · ')) + '</div>' : '') +
						'</div>' +
						actsHtml +
					'</div>' +
				'</div>';
			}).join('') + '</div>';
		}

		var refHtml = '';
		if (sigs.length || learnedIps.length) {
			var countTag = sigs.length + ' · ' + learnedIps.length;
			refHtml =
				'<details class="zora-ep-ref">' +
					'<summary class="zora-ep-ref-sum">' +
						'<span>' + esc(T('ep.ref_title')) + '</span>' +
						'<span class="zora-ep-ref-cnt mono tabular">(' + esc(countTag) + ')</span>' +
						'<span class="zora-ep-ref-chev">' + SVG_CHEVRON_RIGHT + '</span>' +
					'</summary>' +
					'<div class="zora-ep-ref-body">' +
						(sigs.length ? (
							'<div class="zora-ep-ref-grp">' +
								'<div class="zora-ep-ref-lbl">' + esc(T('ep.ref_sigs')) + '</div>' +
								'<div class="zora-ep-ref-chips">' +
									sigs.map(function(s) {
										return '<button type="button" class="zora-ep-ref-chip mono" data-ep-copy="' + esc(s) + '" title="' + esc(T('ep.copy')) + '">' + esc(s) + '</button>';
									}).join('') +
								'</div>' +
							'</div>'
						) : '') +
						(learnedIps.length ? (
							'<div class="zora-ep-ref-grp">' +
								'<div class="zora-ep-ref-lbl">' + esc(T('ep.ref_ips')) + '</div>' +
								'<div class="zora-ep-ref-chips">' +
									learnedIps.map(function(ip) {
										return '<button type="button" class="zora-ep-ref-chip mono" data-ep-copy="' + esc(ip) + '" title="' + esc(T('ep.copy')) + '">' + esc(ip) + '</button>';
									}).join('') +
								'</div>' +
							'</div>'
						) : '') +
					'</div>' +
				'</details>';
		}

		container.innerHTML = listHtml + refHtml;

		container.querySelectorAll('[data-ep-classify]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				if (!self.zwidgets || typeof self.zwidgets.openClassifyModal !== 'function') return;
				var dom = btn.getAttribute('data-ep-host') || '';
				var ip = btn.getAttribute('data-ep-ip') || '';
				if (!dom && !ip) return;
				self.zwidgets.openClassifyModal(
					{ domain: dom, dst_ip: ip, network: 'tcp', dst_port: '' },
					{
						currentApp: curApp,
						keepInspector: true,
						onSaved: function() {
							if (opts && typeof opts.onRefresh === 'function') opts.onRefresh();
						}
					}
				);
			});
		});

		container.querySelectorAll('[data-ep-copy]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var val = btn.getAttribute('data-ep-copy') || '';
				if (val) copyText(val, val);
			});
		});

		container.querySelectorAll('[data-ep-expand-ips]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var wrap = btn.parentNode;
				var extra = wrap ? wrap.querySelector('.zora-ep-ips-extra') : null;
				if (extra) extra.hidden = false;
				btn.remove();
			});
		});

		container.querySelectorAll('[data-ep-block]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var dom = btn.getAttribute('data-ep-block') || '';
				if (!dom) return;
				btn.disabled = true;
				zrpc.callDomainAdd(dom, 'from app inspector').then(function() {
					toast(T('ep.toast_blocked', { domain: dom }), 'ok');
				}).catch(function(err) {
					toast(T('ep.toast_block_failed', { msg: (err && err.message) || '' }), 'danger');
				}).finally(function() {
					if (document.body.contains(btn)) btn.disabled = false;
				});
			});
		});

		container.querySelectorAll('[data-ep-allow]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var dom = btn.getAttribute('data-ep-allow') || '';
				if (!dom) return;
				btn.disabled = true;
				zrpc.callDomainAllow(dom, 'from app inspector').then(function() {
					toast(T('dom.toast_allowed', { domain: dom }), 'ok');
				}).catch(function(err) {
					toast(T('dom.toast_allow_failed', { msg: (err && err.message) || '' }), 'danger');
				}).finally(function() {
					if (document.body.contains(btn)) btn.disabled = false;
				});
			});
		});
	},

	mountInspectorHistory: function(container, dev, token) {
		var self = this;
		var titleTxt = Ltxt('流量时光轴', 'Traffic Timeline');
		if (!dev || !dev.ip) {
			container.innerHTML =
				'<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' +
				'<div class="zora-dh-empty">' + esc(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet')) + '</div>';
			return;
		}

		container.innerHTML =
			'<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' +
			'<div class="zora-dh-skel" aria-busy="true">' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:76%"></span><span class="zora-dh-skel-val"></span></div>' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:52%"></span><span class="zora-dh-skel-val"></span></div>' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:88%"></span><span class="zora-dh-skel-val"></span></div>' +
				'<div class="zora-dh-skel-row"><span class="zora-dh-skel-lbl"></span><span class="zora-dh-skel-bar" style="width:38%"></span><span class="zora-dh-skel-val"></span></div>' +
			'</div>';

		zrpc.callDeviceTraffic(dev.ip, '').then(function(res) {
			if (self._inspHistToken !== token || !document.body.contains(container)) return;
			self.renderInspectorHistory(container, res || {});
		}).catch(function() {
			if (self._inspHistToken !== token || !document.body.contains(container)) return;
			container.innerHTML =
				'<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' +
				'<div class="zora-dh-empty">' + esc(Ltxt('历史流量加载失败，请稍后重试', 'Failed to load traffic history')) + '</div>';
		});
	},

	renderInspectorHistory: function(container, res) {
		var pad2 = function(n) { n = Number(n) || 0; return (n < 10 ? '0' : '') + n; };
		var now = new Date();
		var fallbackToday = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
		var today = (res && typeof res.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(res.today)) ? res.today : fallbackToday;
		var nowHour = (res && res.now_hour != null && res.now_hour !== '') ? pad2(res.now_hour) : pad2(now.getHours());

		var prevDayStr = function(ymd) {
			var p = String(ymd || '').split('-');
			if (p.length !== 3) return '';
			var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 1));
			return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
		};
		var yesterday = prevDayStr(today);
		var shortMd = function(ymd) {
			return (typeof ymd === 'string' && ymd.length >= 10) ? ymd.slice(5, 10) : String(ymd || '');
		};
		var chipDayLabel = function(ymd) {
			if (ymd === today) return Ltxt('今天', 'Today');
			if (ymd === yesterday) return Ltxt('昨天', 'Yest');
			return shortMd(ymd);
		};
		var rowDayLabel = function(ymd) {
			var md = shortMd(ymd);
			if (ymd === today) return Ltxt('今天 ', 'Today ') + md;
			if (ymd === yesterday) return Ltxt('昨天 ', 'Yest ') + md;
			return md;
		};

		var normBucket = function(b) {
			var du = Number(b && b.du) || 0;
			var dd = Number(b && b.dd) || 0;
			var pu = Number(b && b.pu) || 0;
			var pd = Number(b && b.pd) || 0;
			var direct = (b && b.direct != null) ? (Number(b.direct) || 0) : (du + dd);
			var proxy = (b && b.proxy != null) ? (Number(b.proxy) || 0) : (pu + pd);
			var up = (b && b.up != null) ? (Number(b.up) || 0) : (du + pu);
			var dn = (b && b.dn != null) ? (Number(b.dn) || 0) : (dd + pd);
			var total = (b && b.total != null) ? (Number(b.total) || 0) : (direct + proxy);
			return { du: du, dd: dd, pu: pu, pd: pd, direct: direct, proxy: proxy, up: up, dn: dn, total: total };
		};

		var rawDays = Array.isArray(res.days) ? res.days : [];
		var rawHours = Array.isArray(res.hours) ? res.hours : [];
		var rawAvail = Array.isArray(res.available_days) ? res.available_days : [];

		var availSet = {};
		rawAvail.forEach(function(d) { if (d) availSet[String(d)] = true; });

		var hoursByDay = {};
		rawHours.forEach(function(h) {
			if (!h || !h.day) return;
			var d = String(h.day);
			var hr = pad2(h.hour);
			availSet[d] = true;
			if (!hoursByDay[d]) hoursByDay[d] = {};
			var nb = normBucket(h);
			nb.day = d;
			nb.hour = hr;
			hoursByDay[d][hr] = nb;
		});

		var dayMap = {};
		rawDays.forEach(function(d) {
			if (!d || !d.day) return;
			var key = String(d.day);
			var nb = normBucket(d);
			nb.day = key;
			dayMap[key] = nb;
		});
		Object.keys(availSet).forEach(function(d) {
			if (!dayMap[d]) {
				var sum = { day: d, du: 0, dd: 0, pu: 0, pd: 0, direct: 0, proxy: 0, up: 0, dn: 0, total: 0 };
				var hm = hoursByDay[d] || {};
				Object.keys(hm).forEach(function(hr) {
					var b = hm[hr];
					sum.du += b.du; sum.dd += b.dd; sum.pu += b.pu; sum.pd += b.pd;
					sum.direct += b.direct; sum.proxy += b.proxy; sum.up += b.up; sum.dn += b.dn; sum.total += b.total;
				});
				dayMap[d] = sum;
			}
		});

		var daysList = Object.keys(dayMap).sort(function(a, b) { return a < b ? 1 : (a > b ? -1 : 0); }).slice(0, 30).map(function(k) { return dayMap[k]; });
		var hasAnyData = daysList.some(function(d) { return d.total > 0; }) || rawHours.some(function(h) { return (Number(h && h.total) || 0) > 0; });

		var titleTxt = Ltxt('流量时光轴', 'Traffic Timeline');
		if (!daysList.length && !rawHours.length) {
			container.innerHTML =
				'<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' +
				'<div class="zora-dh-empty">' + esc(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet')) + '</div>';
			return;
		}
		if (!hasAnyData) {
			container.innerHTML =
				'<div class="zora-dh-head"><span class="zora-dh-title">' + esc(titleTxt) + '</span></div>' +
				'<div class="zora-dh-empty">' + esc(Ltxt('该设备暂无历史流量记录', 'No historical traffic recorded yet')) + '</div>';
			return;
		}

		var defaultDay = dayMap[today] ? today : (daysList.length ? daysList[0].day : today);
		var state = {
			view: 'hourly',
			mode: 'all',
			activeOnly: true,
			selectedDay: defaultDay,
			expandedKey: null
		};

		var modeVal = function(b) {
			if (!b) return 0;
			if (state.mode === 'direct') return b.direct;
			if (state.mode === 'proxy') return b.proxy;
			return b.total;
		};

		var renderBar = function(b, maxVal) {
			if (!maxVal || maxVal <= 0) return '<span class="zora-dh-track"></span>';
			var dirPct = 0;
			var prxPct = 0;
			if (state.mode === 'all') {
				dirPct = b.direct > 0 ? Math.max(1.2, (b.direct / maxVal) * 100) : 0;
				prxPct = b.proxy > 0 ? Math.max(1.2, (b.proxy / maxVal) * 100) : 0;
				if (dirPct + prxPct > 100) {
					var scale = 100 / (dirPct + prxPct);
					dirPct *= scale;
					prxPct *= scale;
				}
			} else if (state.mode === 'direct') {
				dirPct = b.direct > 0 ? Math.max(1.2, (b.direct / maxVal) * 100) : 0;
			} else {
				prxPct = b.proxy > 0 ? Math.max(1.2, (b.proxy / maxVal) * 100) : 0;
			}
			return '<span class="zora-dh-track">' +
				(dirPct > 0 ? '<span class="zora-dh-seg-dir" style="width:' + dirPct.toFixed(2) + '%"></span>' : '') +
				(prxPct > 0 ? '<span class="zora-dh-seg-prx" style="width:' + prxPct.toFixed(2) + '%"></span>' : '') +
			'</span>';
		};

		var renderDetailRow = function(b) {
			return '<div class="zora-dh-detail">' +
				'<span class="zora-dh-det-grp"><i class="zora-dh-det-dot is-dir" aria-hidden="true"></i>' + esc(T('common.direct')) + ' ↓ ' + esc(fmtBytes(b.dd)) + ' · ↑ ' + esc(fmtBytes(b.du)) + '</span>' +
				'<span class="zora-dh-det-sep" aria-hidden="true">|</span>' +
				'<span class="zora-dh-det-grp"><i class="zora-dh-det-dot is-prx" aria-hidden="true"></i>' + esc(T('common.proxy')) + ' ↓ ' + esc(fmtBytes(b.pd)) + ' · ↑ ' + esc(fmtBytes(b.pu)) + '</span>' +
			'</div>';
		};

		var paint = function() {
			var prevAxis = container.querySelector('.zora-dh-axis');
			var prevDays = container.querySelector('.zora-dh-days');
			var savedAxisTop = prevAxis ? prevAxis.scrollTop : 0;
			var savedDaysLeft = prevDays ? prevDays.scrollLeft : 0;

			var headEl = container.querySelector(':scope > .zora-dh-head');
			var bodyEl = container.querySelector(':scope > .zora-dh-body');
			if (!headEl || !bodyEl) {
				var headHtml =
					'<div class="zora-dh-head">' +
						'<span class="zora-dh-title">' + esc(titleTxt) + '</span>' +
						'<div class="zora-dh-controls">' +
							'<div class="zora-dh-seg" role="group" aria-label="' + esc(Ltxt('视图切换', 'View mode')) + '">' +
								'<button type="button" class="zora-dh-seg-btn' + (state.view === 'hourly' ? ' is-active' : '') + '" data-dh-view="hourly" aria-pressed="' + (state.view === 'hourly') + '">' + esc(Ltxt('按小时', 'Hourly')) + '</button>' +
								'<button type="button" class="zora-dh-seg-btn' + (state.view === 'daily' ? ' is-active' : '') + '" data-dh-view="daily" aria-pressed="' + (state.view === 'daily') + '">' + esc(Ltxt('按天', 'Daily 30d')) + '</button>' +
							'</div>' +
							'<div class="zora-dh-seg" role="group" aria-label="' + esc(Ltxt('分流筛选', 'Route filter')) + '">' +
								'<button type="button" class="zora-dh-seg-btn' + (state.mode === 'all' ? ' is-active' : '') + '" data-dh-mode="all" aria-pressed="' + (state.mode === 'all') + '">' + esc(Ltxt('全部', 'All')) + '</button>' +
								'<button type="button" class="zora-dh-seg-btn' + (state.mode === 'direct' ? ' is-active' : '') + '" data-dh-mode="direct" aria-pressed="' + (state.mode === 'direct') + '">' + esc(T('common.direct')) + '</button>' +
								'<button type="button" class="zora-dh-seg-btn' + (state.mode === 'proxy' ? ' is-active' : '') + '" data-dh-mode="proxy" aria-pressed="' + (state.mode === 'proxy') + '">' + esc(T('common.proxy')) + '</button>' +
							'</div>' +
						'</div>' +
					'</div>';
				container.innerHTML = headHtml + '<div class="zora-dh-body" style="display:flex;flex-direction:column;gap:8px;min-width:0;"></div>';
				headEl = container.querySelector(':scope > .zora-dh-head');
				bodyEl = container.querySelector(':scope > .zora-dh-body');
			} else {
				var titleEl = headEl.querySelector('.zora-dh-title');
				if (titleEl) setTextIf(titleEl, titleTxt);
				headEl.querySelectorAll('[data-dh-view]').forEach(function(b) {
					var on = b.getAttribute('data-dh-view') === state.view;
					b.classList.toggle('is-active', on);
					setAttrIf(b, 'aria-pressed', String(on));
				});
				headEl.querySelectorAll('[data-dh-mode]').forEach(function(b) {
					var on = b.getAttribute('data-dh-mode') === state.mode;
					b.classList.toggle('is-active', on);
					setAttrIf(b, 'aria-pressed', String(on));
				});
			}

			var bodyHtml = '';
			if (state.view === 'hourly') {
				var chipsHtml = '<div class="zora-dh-days" role="tablist">' + daysList.map(function(d) {
					var isAct = d.day === state.selectedDay;
					var v = modeVal(d);
					return '<button type="button" role="tab" aria-selected="' + isAct + '" class="zora-dh-day-pill' + (isAct ? ' is-active' : '') + '" data-dh-day="' + esc(d.day) + '">' +
						'<span class="zora-dh-day-lbl">' + esc(chipDayLabel(d.day)) + '</span>' +
						'<span class="zora-dh-day-sub mono tabular">' + esc(fmtBytesCompact(v)) + '</span>' +
					'</button>';
				}).join('') + '</div>';

				if (!availSet[state.selectedDay]) {
					var daySum = dayMap[state.selectedDay] || normBucket({});
					bodyHtml = chipsHtml +
						'<div class="zora-dh-older">' +
							'<div class="zora-dh-older-top">' +
								'<span class="mono tabular">' + esc(rowDayLabel(state.selectedDay)) + '</span>' +
								'<strong class="mono tabular">' + esc(fmtBytes(modeVal(daySum))) + '</strong>' +
							'</div>' +
							renderDetailRow(daySum) +
							'<div class="zora-dh-note">' + esc(Ltxt('逐时明细仅保留近 7 天（该日可查看按天汇总）', 'Hourly buckets cover the last 7 days; daily summary shown')) + '</div>' +
						'</div>';
				} else {
					var hm = hoursByDay[state.selectedDay] || {};
					var rows24 = [];
					var maxVal = 0;
					var dayModeTotal = 0;
					var peakHour = '';
					var peakVal = 0;
					var activeCount = 0;
					for (var i = 0; i < 24; i++) {
						var hr = pad2(i);
						var b = hm[hr] || { day: state.selectedDay, hour: hr, du: 0, dd: 0, pu: 0, pd: 0, direct: 0, proxy: 0, up: 0, dn: 0, total: 0 };
						var mv = modeVal(b);
						dayModeTotal += mv;
						if (mv > 0) activeCount++;
						if (mv > maxVal) maxVal = mv;
						if (mv > peakVal) {
							peakVal = mv;
							peakHour = hr;
						}
						rows24.push({ hr: hr, b: b, mv: mv });
					}

					var showActiveOnly = state.activeOnly && activeCount > 0;
					var visibleRows = showActiveOnly ? rows24.filter(function(r) { return r.mv > 0; }) : rows24;

					var metaLeft = '<span class="mono tabular">' + esc(Ltxt('当日 ', 'Total ')) + '<strong>' + esc(fmtBytes(dayModeTotal)) + '</strong>' +
						(peakVal > 0 ? (' · ' + esc(Ltxt('峰值 ', 'Peak ')) + peakHour + ':00 · ' + esc(fmtBytes(peakVal))) : '') +
					'</span>';
					var metaRight =
						'<button type="button" class="zora-dh-filter-btn" data-dh-active-toggle="1">' +
							esc(state.activeOnly ? Ltxt('仅看活跃', 'Active only') : Ltxt('全部 24h', 'All 24h')) +
						'</button>';

					var axisInner = '';
					if (activeCount === 0 && state.activeOnly) {
						axisInner = '<div class="zora-dh-empty">' + esc(Ltxt('该日此筛选条件下无流量记录', 'No traffic recorded for this filter')) + '</div>';
					} else {
						axisInner = visibleRows.map(function(item) {
							var hr = item.hr;
							var b = item.b;
							var mv = item.mv;
							var rowKey = 'h:' + state.selectedDay + ':' + hr;
							var isExp = state.expandedKey === rowKey;
							var isNow = (state.selectedDay === today && hr === nowHour);
							var isPeak = (peakVal > 0 && hr === peakHour);
							return '<button type="button" class="zora-dh-row' + (isExp ? ' is-open' : '') + (mv === 0 ? ' is-zero' : '') + '" data-dh-hour="' + esc(rowKey) + '" aria-expanded="' + isExp + '">' +
								'<span class="zora-dh-lbl mono tabular">' +
									'<span>' + hr + ':00</span>' +
									(isNow ? '<i class="zora-dh-dot is-now" title="' + esc(Ltxt('当前时段', 'Current hour')) + '"></i>' : '') +
									(!isNow && isPeak ? '<i class="zora-dh-dot is-peak" title="' + esc(Ltxt('当日峰值', 'Peak hour')) + '"></i>' : '') +
								'</span>' +
								renderBar(b, maxVal) +
								'<span class="zora-dh-val mono tabular">' + esc(mv > 0 ? fmtBytes(mv) : '0 B') + '</span>' +
							'</button>' +
							(isExp ? renderDetailRow(b) : '');
						}).join('');
					}

					bodyHtml = chipsHtml +
						'<div class="zora-dh-meta">' + metaLeft + metaRight + '</div>' +
						'<div class="zora-dh-axis">' + axisInner + '</div>';
				}
			} else {
				var maxDayVal = 0;
				var sumDaysVal = 0;
				daysList.forEach(function(d) {
					var mv = modeVal(d);
					sumDaysVal += mv;
					if (mv > maxDayVal) maxDayVal = mv;
				});
				var dMeta = '<div class="zora-dh-meta"><span class="mono tabular">' +
					esc(Ltxt('近 30 天 · ', '30d · ')) + daysList.length + esc(Ltxt(' 天有记录 · 共 ', 'd recorded · Total ')) + '<strong>' + esc(fmtBytes(sumDaysVal)) + '</strong>' +
				'</span><span class="zora-dh-hint">' + esc(Ltxt('点击查看逐时', 'Click for hourly')) + '</span></div>';

				var dRows = daysList.map(function(d) {
					var mv = modeVal(d);
					var hasHourly = !!availSet[d.day];
					var rowKey = 'd:' + d.day;
					var isExp = !hasHourly && state.expandedKey === rowKey;
					return '<button type="button" class="zora-dh-row is-daily' + (isExp ? ' is-open' : '') + (mv === 0 ? ' is-zero' : '') + '" data-dh-daily-row="' + esc(d.day) + '" aria-expanded="' + isExp + '">' +
						'<span class="zora-dh-lbl mono tabular">' +
							'<span>' + esc(rowDayLabel(d.day)) + '</span>' +
							(hasHourly ? '<i class="zora-dh-dot is-hourly" title="' + esc(Ltxt('含逐时明细', 'Hourly available')) + '"></i>' : '') +
						'</span>' +
						renderBar(d, maxDayVal) +
						'<span class="zora-dh-val mono tabular">' + esc(mv > 0 ? fmtBytes(mv) : '0 B') + '</span>' +
					'</button>' +
					(isExp ? renderDetailRow(d) : '');
				}).join('');

				bodyHtml = dMeta + '<div class="zora-dh-axis">' + dRows + '</div>';
			}

			bodyEl.innerHTML = bodyHtml;
			var nextAxis = bodyEl.querySelector('.zora-dh-axis');
			var nextDays = bodyEl.querySelector('.zora-dh-days');
			if (nextAxis && savedAxisTop) nextAxis.scrollTop = savedAxisTop;
			if (nextDays && savedDaysLeft) nextDays.scrollLeft = savedDaysLeft;
		};

		if (!container._zoraDhBound) {
			container._zoraDhBound = true;
			container.addEventListener('click', function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var st = container._zoraDhState;
				var rep = container._zoraDhPaint;
				if (!st || !rep) return;

				var viewBtn = t.closest('[data-dh-view]');
				if (viewBtn) {
					var nv = viewBtn.getAttribute('data-dh-view');
					if (nv && nv !== st.view) {
						st.view = nv;
						st.expandedKey = null;
						rep();
					}
					return;
				}
				var modeBtn = t.closest('[data-dh-mode]');
				if (modeBtn) {
					var nm = modeBtn.getAttribute('data-dh-mode');
					if (nm && nm !== st.mode) {
						st.mode = nm;
						rep();
					}
					return;
				}
				var dayBtn = t.closest('[data-dh-day]');
				if (dayBtn) {
					var nd = dayBtn.getAttribute('data-dh-day');
					if (nd && nd !== st.selectedDay) {
						st.selectedDay = nd;
						st.expandedKey = null;
						rep();
					}
					return;
				}
				var actBtn = t.closest('[data-dh-active-toggle]');
				if (actBtn) {
					st.activeOnly = !st.activeOnly;
					rep();
					return;
				}
				var hrBtn = t.closest('[data-dh-hour]');
				if (hrBtn) {
					var hk = hrBtn.getAttribute('data-dh-hour');
					st.expandedKey = (st.expandedKey === hk) ? null : hk;
					rep();
					return;
				}
				var dailyBtn = t.closest('[data-dh-daily-row]');
				if (dailyBtn) {
					var dk = dailyBtn.getAttribute('data-dh-daily-row');
					if (!dk) return;
					if (container._zoraDhAvail && container._zoraDhAvail[dk]) {
						st.view = 'hourly';
						st.selectedDay = dk;
						st.expandedKey = null;
					} else {
						var expKey = 'd:' + dk;
						st.expandedKey = (st.expandedKey === expKey) ? null : expKey;
					}
					rep();
				}
			});
		}
		container._zoraDhState = state;
		container._zoraDhAvail = availSet;
		container._zoraDhPaint = paint;
		paint();
	},

	refreshOpenInspectorValues: function() {
		var top = this._currentInspEntry();
		if (!top || top.kind !== 'device') return;
		var dev = this.findDevice(this.activeDrawerIp, this.activeDrawerMac);
		if (!dev) return;
		var dnEl = document.getElementById('zora-insp-dn');
		var upEl = document.getElementById('zora-insp-up');
		var ctEl = document.getElementById('zora-insp-conns');
		if (dnEl) dnEl.textContent = '↓ ' + fmtRate(dev.dn_bps);
		if (upEl) upEl.textContent = '↑ ' + fmtRate(dev.up_bps);
		if (ctEl) ctEl.textContent = 'CT ' + dev.conns;
	},

	closeInspector: function(alsoCloseScrim) {
		this.closeIconPicker();
		this._inspHistToken = (this._inspHistToken || 0) + 1;
		this._inspAppsToken = (this._inspAppsToken || 0) + 1;
		this._inspEpToken = (this._inspEpToken || 0) + 1;
		this._inspStack = [];
		this._inspDevAppSchedOpen = false;
		this.activeDrawerIp = null;
		this.activeDrawerMac = null;
		this._activeInspDev = null;
		this.syncInspectorBackBtn();
		if (this.drawerEl) this.drawerEl.classList.remove('is-open');
		if (alsoCloseScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	/* ======================================================================
	   TREND BUCKET PER-DEVICE BREAKDOWN DRAWER (#zora-trend-drawer)
	   ====================================================================== */
	mountTrendDrawer: function() {
		var old = document.getElementById('zora-trend-drawer');
		if (old) old.remove();

		var self = this;
		var host = document.getElementById('zora-overlays-root') || document.body;
		var drawer = E('aside', {
			'class': 'glass-drawer glass-overlay-panel zora-trend-drawer',
			'id': 'zora-trend-drawer',
			'aria-label': Ltxt('时段设备流量明细', 'Bucket Client Breakdown')
		}, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'id': 'zora-td-content', 'class': 'zora-td-content' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeTrendDrawer(true); });
		}
		this.trendDrawerEl = drawer;
	},

	openTrendDrawer: function(idx) {
		var st = this._trendState;
		if (!st || !st.pts || !st.pts.length || !this.trendDrawerEl) return;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			var selfSwipe = this;
			window.ZoraShell.bindSheetSwipe(this.trendDrawerEl, function() { selfSwipe.closeTrendDrawer(true); });
		}

		var clampedIdx = Math.max(0, Math.min(st.pts.length - 1, Number(idx) || 0));
		var item = st.pts[clampedIdx];
		if (!item) return;

		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeInspector(false);
			this.closeWidgetDrawer(false);
			this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}

		this.trendDrawerIdx = clampedIdx;
		this.trendDrawerSort = this.trendDrawerSort || 'total';
		var reqSeq = ++this._trendDrawerSeq;

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.trendDrawerEl.classList.add('is-open');

		this._trendDrawerData = { idx: clampedIdx, item: item, res: null, loading: true };
		this.renderTrendDrawerBody();

		var keyStr = String((item.pt && item.pt.key) || '').trim();
		var rpcCall;
		if (/^\d{4}-\d{2}-\d{2}\s+\d{2}$/.test(keyStr)) {
			rpcCall = zrpc.callTrafficLive('custom', '', keyStr, keyStr);
		} else if (/^\d{4}-\d{2}-\d{2}$/.test(keyStr)) {
			rpcCall = zrpc.callTrafficLive('day', keyStr, '', '');
		} else {
			var cs = (this.trafficRange === 'custom') ? (this.customStart || '') : '';
			var ce = (this.trafficRange === 'custom') ? (this.customEnd || '') : '';
			rpcCall = zrpc.callTrafficLive(this.trafficRange || 'today', '', cs, ce);
		}

		var self = this;
		safeCall(rpcCall).then(function(res) {
			if (reqSeq !== self._trendDrawerSeq || !self.trendDrawerEl || !self.trendDrawerEl.classList.contains('is-open'))
				return;
			self._trendDrawerData = { idx: clampedIdx, item: item, res: res || {}, loading: false };
			self.renderTrendDrawerBody();
		});
	},

	renderTrendDrawerBody: function() {
		var box = document.getElementById('zora-td-content');
		var data = this._trendDrawerData;
		var st = this._trendState;
		if (!box || !data || !st || !st.pts || !st.pts.length) return;

		var self = this;
		var idx = data.idx;
		var item = data.item;
		var totalPts = st.pts.length;
		var titleText = this.formatTrendDetailTitle(item.pt.label) + ' · ' + Ltxt('设备流量明细', 'Client Breakdown');
		var honkOn = this.isHonkRunning();

		var prevSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
		var nextSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

		var headerHtml = function(subText) {
			return '<div class="ztd-head">' +
				'<div class="ztd-head-info">' +
					'<div class="ztd-title">' + esc(titleText) + '</div>' +
					'<div class="ztd-sub tabular">' + esc(subText) + '</div>' +
				'</div>' +
				'<div class="ztd-head-actions">' +
					'<button type="button" class="micro-pill zora-icon-pill" id="zora-td-prev" title="' + esc(Ltxt('上一时段', 'Previous')) + '" aria-label="' + esc(Ltxt('上一时段', 'Previous')) + '"' + (idx <= 0 ? ' disabled' : '') + '>' + prevSvg + '</button>' +
					'<button type="button" class="micro-pill zora-icon-pill" id="zora-td-next" title="' + esc(Ltxt('下一时段', 'Next')) + '" aria-label="' + esc(Ltxt('下一时段', 'Next')) + '"' + (idx >= totalPts - 1 ? ' disabled' : '') + '>' + nextSvg + '</button>' +
					'<button type="button" class="btn-ghost is-sm" id="zora-td-close">' + esc(T('common.close')) + '</button>' +
				'</div>' +
			'</div>';
		};

		var bindHeaderEvents = function() {
			var prevBtn = document.getElementById('zora-td-prev');
			var nextBtn = document.getElementById('zora-td-next');
			var closeBtn = document.getElementById('zora-td-close');
			if (prevBtn) prevBtn.addEventListener('click', function() { if (idx > 0) self.openTrendDrawer(idx - 1); });
			if (nextBtn) nextBtn.addEventListener('click', function() { if (idx < totalPts - 1) self.openTrendDrawer(idx + 1); });
			if (closeBtn) closeBtn.addEventListener('click', function() { self.closeTrendDrawer(true); });
		};

		if (data.loading || !data.res) {
			box.innerHTML = headerHtml(Ltxt('正在加载时段终端统计…', 'Loading bucket statistics…')) +
				'<div class="ztd-loading"><div class="spinning">' + Ltxt('正在按设备汇总时段流量…', 'Aggregating per-client traffic…') + '</div></div>';
			bindHeaderEvents();
			return;
		}

		var res = data.res || {};
		var rawDevs = Array.isArray(res.devices) ? res.devices : [];
		var invByIp = {};
		var invByMac = {};
		(this.devInv || []).forEach(function(d) {
			if (d.ip) invByIp[d.ip] = d;
			if (d.mac) invByMac[String(d.mac).toLowerCase()] = d;
		});

		var devs = [];
		var devSumTotal = 0, devSumDD = 0, devSumDU = 0, devSumPD = 0, devSumPU = 0;

		rawDevs.forEach(function(d) {
			var inv = (d.ip && invByIp[d.ip]) || (d.mac ? invByMac[String(d.mac).toLowerCase()] : null);
			var mac = d.mac || (inv && inv.mac) || '';
			var ip = d.ip || (inv && inv.ip) || '';
			var rawHost = (inv && inv.host) || '';
			var vendor = (inv && inv.vendor) || '';
			var name = zrpc.stripEmoji(rawHost || vendor || d.name || '') || ip || mac || '-';
			var d_dn = Number(d.direct_dn != null ? d.direct_dn : (d.direct || 0));
			var d_up = Number(d.direct_up || 0);
			var p_dn = honkOn ? Number(d.proxy_dn != null ? d.proxy_dn : (d.proxy || 0)) : 0;
			var p_up = honkOn ? Number(d.proxy_up || 0) : 0;
			var directTot = Number(d.direct != null ? d.direct : (d_dn + d_up));
			var proxyTot = honkOn ? Number(d.proxy != null ? d.proxy : (p_dn + p_up)) : 0;
			var tot = honkOn ? Number(d.total != null ? d.total : (directTot + proxyTot)) : directTot;
			if (!(tot > 0)) return;
			devSumTotal += tot;
			devSumDD += d_dn;
			devSumDU += d_up;
			devSumPD += p_dn;
			devSumPU += p_up;
			devs.push({
				ip: ip,
				mac: mac,
				host: rawHost,
				vendor: vendor,
				device_type: (inv && inv.device_type) || d.device_type || '',
				icon: (inv && inv.icon != null) ? inv.icon : (d.icon || ''),
				name: name,
				total: tot,
				direct: directTot,
				proxy: proxyTot,
				direct_dn: d_dn,
				direct_up: d_up,
				proxy_dn: p_dn,
				proxy_up: p_up
			});
		});

		var sumObj = res.summary || {};
		var bucketTotal = Number(sumObj.total_bytes || 0) || devSumTotal || item.tot || 0;
		var sumDD = sumObj.direct_dn != null ? Number(sumObj.direct_dn) : (devSumTotal > 0 ? devSumDD : item.dd);
		var sumDU = sumObj.direct_up != null ? Number(sumObj.direct_up) : (devSumTotal > 0 ? devSumDU : item.du);
		var sumPD = honkOn ? (sumObj.proxy_dn != null ? Number(sumObj.proxy_dn) : (devSumTotal > 0 ? devSumPD : item.pd)) : 0;
		var sumPU = honkOn ? (sumObj.proxy_up != null ? Number(sumObj.proxy_up) : (devSumTotal > 0 ? devSumPU : item.pu)) : 0;
		var sumDirect = sumDD + sumDU;
		var sumProxy = sumPD + sumPU;

		var topDev = null;
		devs.forEach(function(d) {
			if (!topDev || d.total > topDev.total) topDev = d;
		});

		var sortKey = this.trendDrawerSort || 'total';
		devs.sort(function(a, b) {
			if (sortKey === 'proxy') return (b.proxy - a.proxy) || (b.total - a.total);
			if (sortKey === 'direct') return (b.direct - a.direct) || (b.total - a.total);
			return b.total - a.total;
		});

		var maxDevTotal = Math.max(1, devs.reduce(function(m, d) { return Math.max(m, d.total); }, 0));
		var shareBase = Math.max(1, devSumTotal || bucketTotal);
		var self = this;

		var kpiHtml =
			'<div class="ztd-kpi-grid tabular">' +
				'<div class="ztd-kpi">' +
					'<span class="zora-kpi-lbl">' + Ltxt('时段总计', 'Bucket Total') + '</span>' +
					'<span class="zora-kpi-val">' + fmtBytes(bucketTotal) + '</span>' +
					'<span class="zora-kpi-sub">' + Ltxt(devs.length + ' 台有流量设备', devs.length + ' active clients') + '</span>' +
				'</div>' +
				'<div class="ztd-kpi">' +
					'<span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span>' +
					'<span class="zora-kpi-val">' + fmtBytes(sumDirect) + '</span>' +
					'<span class="zora-kpi-sub">' + Ltxt('下', 'Dn ') + fmtBytes(sumDD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sumDU) + '</span>' +
				'</div>' +
				'<div class="ztd-kpi">' +
					'<span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span>' +
					'<span class="zora-kpi-val">' + (honkOn ? fmtBytes(sumProxy) : T('common.disabled')) + '</span>' +
					'<span class="zora-kpi-sub">' + (honkOn ? (Ltxt('下', 'Dn ') + fmtBytes(sumPD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sumPU)) : Ltxt('纯直连模式', 'Direct-only')) + '</span>' +
				'</div>' +
				'<div class="ztd-kpi">' +
					'<span class="zora-kpi-lbl">' + Ltxt('最大消耗终端', 'Top Client') + '</span>' +
					'<span class="zora-kpi-val">' + esc(topDev ? topDev.name : Ltxt('暂无', 'None')) + '</span>' +
					'<span class="zora-kpi-sub">' + (topDev ? (fmtBytes(topDev.total) + ' (' + Math.round(topDev.total * 100 / shareBase) + '%)') : '--') + '</span>' +
				'</div>' +
			'</div>';

		var sortHtml =
			'<div class="ztd-sort-row">' +
				'<span class="ztd-sort-label">' + Ltxt('排序', 'Sort') + '</span>' +
				[
					{ k: 'total',  l: Ltxt('按总量', 'Total') },
					{ k: 'proxy',  l: Ltxt('按代理', 'Proxy') },
					{ k: 'direct', l: Ltxt('按直连', 'Direct') }
				].map(function(o) {
					return '<button type="button" class="micro-pill ' + (sortKey === o.k ? 'is-live' : '') + '" data-td-sort="' + o.k + '">' + o.l + '</button>';
				}).join('') +
			'</div>';

		var listHtml = devs.length ? devs.map(function(d, i) {
			var sharePct = Math.round(d.total * 100 / shareBase);
			var fillPct = d.total > 0 ? Math.max(8, Math.min(100, Math.round(Math.pow(d.total / maxDevTotal, 0.45) * 100))) : 0;
			var segSum = d.direct_dn + d.direct_up + (honkOn ? (d.proxy_dn + d.proxy_up) : 0);
			var pDD = segSum > 0 ? (d.direct_dn * 100 / segSum) : 0;
			var pDU = segSum > 0 ? (d.direct_up * 100 / segSum) : 0;
			var pPD = (honkOn && segSum > 0) ? (d.proxy_dn * 100 / segSum) : 0;
			var pPU = (honkOn && segSum > 0) ? (d.proxy_up * 100 / segSum) : 0;

			return '<div class="ztd-dev-row" role="button" tabindex="0" data-td-idx="' + i + '" data-td-ip="' + esc(d.ip) + '" data-td-mac="' + esc(d.mac) + '">' +
				'<div class="ztd-dev-top">' +
					zicons.deviceBadgeHTML(self.devInfoFor(d), 28) +
					'<div class="ztd-dev-id">' +
						'<span class="ztd-dev-name">' + esc(d.name) + '</span>' +
						'<span class="ztd-dev-ip mono">' + esc(d.ip || d.mac || '-') + '</span>' +
					'</div>' +
					'<span class="badge-pill is-accent tabular">' + sharePct + '%</span>' +
					'<strong class="ztd-dev-total tabular">' + fmtBytes(d.total) + '</strong>' +
				'</div>' +
				'<div class="luminous-track is-slim" aria-hidden="true">' +
					'<div class="luminous-fill" style="width:' + fillPct + '%">' +
						(pDD > 0 ? '<span class="seg-dd" style="width:' + pDD.toFixed(2) + '%"></span>' : '') +
						(pDU > 0 ? '<span class="seg-du" style="width:' + pDU.toFixed(2) + '%"></span>' : '') +
						(pPD > 0 ? '<span class="seg-pd" style="width:' + pPD.toFixed(2) + '%"></span>' : '') +
						(pPU > 0 ? '<span class="seg-pu" style="width:' + pPU.toFixed(2) + '%"></span>' : '') +
					'</div>' +
				'</div>' +
				'<div class="ztd-dev-meta tabular">' +
					'<span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(d.direct) + '</strong><span class="cbd-io">(' + Ltxt('下', 'Dn ') + fmtBytes(d.direct_dn) + ' ' + Ltxt('上', 'Up ') + fmtBytes(d.direct_up) + ')</span></span>' +
					(honkOn ? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(d.proxy) + '</strong><span class="cbd-io">(' + Ltxt('下', 'Dn ') + fmtBytes(d.proxy_dn) + ' ' + Ltxt('上', 'Up ') + fmtBytes(d.proxy_up) + ')</span></span>' : '') +
				'</div>' +
			'</div>';
		}).join('') : '<div class="clients-empty">' + Ltxt('该时段暂无设备流量记录', 'No client traffic in this bucket') + '</div>';

		box.innerHTML =
			headerHtml(Ltxt('共 ' + devs.length + ' 台活跃终端', devs.length + ' active clients')) +
			kpiHtml +
			sortHtml +
			'<div class="ztd-dev-list">' + listHtml + '</div>';

		bindHeaderEvents();

		box.querySelectorAll('[data-td-sort]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.trendDrawerSort = btn.getAttribute('data-td-sort') || 'total';
				self.renderTrendDrawerBody();
			});
		});

		box.querySelectorAll('.ztd-dev-row').forEach(function(row) {
			var openFn = function() {
				var rIdx = Number(row.getAttribute('data-td-idx'));
				var fallbackDev = (!isNaN(rIdx) && devs[rIdx]) ? devs[rIdx] : null;
				self.openInspector(row.getAttribute('data-td-ip') || '', row.getAttribute('data-td-mac') || '', false, fallbackDev);
			};
			row.addEventListener('click', openFn);
			row.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter' || ev.key === ' ') {
					ev.preventDefault();
					openFn();
				}
			});
		});
	},

	closeTrendDrawer: function(alsoCloseScrim) {
		this.trendDrawerIdx = null;
		this._trendDrawerSeq++;
		if (this.trendDrawerEl) this.trendDrawerEl.classList.remove('is-open');
		if (alsoCloseScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	/* ======================================================================
	   QUICK ACTIONS: RANGE POPOVER, SERVICES POPOVER, SYNC, IPV6, PANIC, ORB
	   ====================================================================== */
	closeRangePopover: function(alsoCloseScrim) {
		var pop = document.getElementById('zora-range-popover');
		if (pop) dismissDynamicOverlay(pop);
		if (alsoCloseScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	toggleRangePopover: function(anchor) {
		var existing = document.getElementById('zora-range-popover');
		if (existing) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else this.closeRangePopover(true);
			return;
		}
		if (window.ZoraShell) window.ZoraShell.closeOverlays();

		var self = this;
		var overlays = document.getElementById('zora-overlays-root') || document.body;
		overlays.querySelectorAll('.zora-range-popover[data-zora-closing="1"]').forEach(function(el) {
			if (el.parentNode) el.parentNode.removeChild(el);
		});

		var pop = E('div', {
			'id': 'zora-range-popover',
			'class': 'glass-popover zora-range-popover glass-overlay-panel',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-label': Ltxt('选择时间范围', 'Select Time Range')
		});

		var pad2 = function(n) { return (n < 10 ? '0' : '') + n; };
		var toLocalInputVal = function(dt) {
			return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()) + 'T' + pad2(dt.getHours()) + ':' + pad2(dt.getMinutes());
		};
		var hourKeyToInputVal = function(hk) {
			var m = String(hk || '').match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2})/);
			return m ? (m[1] + 'T' + m[2] + ':00') : '';
		};
		var nowDt = new Date();
		var prevDt = new Date(nowDt.getTime() - 24 * 3600 * 1000);
		var defStart = hourKeyToInputVal(this.customStart) || toLocalInputVal(prevDt);
		var defEnd = hourKeyToInputVal(this.customEnd) || toLocalInputVal(nowDt);

		var presets = [
			{ k: 'today',      l: T('range.today') },
			{ k: 'yesterday',  l: T('range.yesterday') },
			{ k: 'this_week',  l: T('range.week') },
			{ k: 'this_month', l: T('range.month') },
			{ k: 'custom',     l: T('range.custom') }
		];

		pop.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-range-pop-head">' +
				'<div><div class="zora-range-pop-title">' + esc(Ltxt('时间范围选择', 'Time Range')) + '</div><div class="zora-overlay-sub">' + esc(Ltxt('终端排行与流量趋势同步联动', 'Syncs client rankings and history')) + '</div></div>' +
				'<button type="button" class="btn-ghost is-sm" id="zora-range-pop-close">' + esc(T('common.close')) + '</button>' +
			'</div>' +
			'<div class="zora-range-presets">' +
				presets.map(function(p) {
					return '<button type="button" class="zora-range-preset' + (self.trafficRange === p.k ? ' is-active' : '') + '" data-range-preset="' + p.k + '">' + esc(p.l) + '</button>';
				}).join('') +
			'</div>' +
			'<div class="zora-range-custom-box' + (this.trafficRange === 'custom' ? ' is-active' : '') + '" id="zora-range-custom-box">' +
				'<div class="zora-dt-grid">' +
					'<label class="zora-field"><span>' + esc(T('range.start')) + '</span><input type="datetime-local" class="zora-dt-input" id="zora-custom-start" value="' + esc(defStart) + '"></label>' +
					'<label class="zora-field"><span>' + esc(T('range.end')) + '</span><input type="datetime-local" class="zora-dt-input" id="zora-custom-end" value="' + esc(defEnd) + '"></label>' +
				'</div>' +
				'<div style="display:flex;justify-content:flex-end;">' +
					'<button type="button" class="btn-tactile is-primary" id="zora-range-apply-btn">' + esc(T('range.apply')) + '</button>' +
				'</div>' +
			'</div>';

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);
		positionAnchoredPopover(pop, anchor, 390, 340);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			window.ZoraShell.bindSheetSwipe(pop, function() {
				if (window.ZoraShell) window.ZoraShell.closeOverlays();
				else self.closeRangePopover(true);
			});
		}
		void pop.offsetWidth;
		pop.classList.add('is-open');

		pop.querySelector('#zora-range-pop-close').addEventListener('click', function() {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else self.closeRangePopover(true);
		});

		pop.querySelectorAll('[data-range-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var k = btn.getAttribute('data-range-preset');
				if (k === 'custom') {
					pop.querySelectorAll('[data-range-preset]').forEach(function(b) {
						b.classList.toggle('is-active', b === btn);
					});
					var cbox = pop.querySelector('#zora-range-custom-box');
					if (cbox) cbox.classList.add('is-active');
					var inp = pop.querySelector('#zora-custom-start');
					if (inp) inp.focus();
					return;
				}
				if (window.ZoraShell) window.ZoraShell.closeOverlays();
				else self.closeRangePopover(true);
				self.applyTrafficRange(k);
			});
		});

		pop.querySelector('#zora-range-apply-btn').addEventListener('click', function() {
			var sRaw = (pop.querySelector('#zora-custom-start') || {}).value || '';
			var eRaw = (pop.querySelector('#zora-custom-end') || {}).value || '';
			var toHourKey = function(v) {
				var m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2})/);
				return m ? (m[1] + ' ' + m[2]) : '';
			};
			var sKey = toHourKey(sRaw);
			var eKey = toHourKey(eRaw);
			if (!sKey || !eKey) {
				toast(Ltxt('请选择有效的开始与结束时间', 'Please select valid start and end times'), 'warn');
				return;
			}
			if (sKey > eKey) {
				var tmp = sKey; sKey = eKey; eKey = tmp;
			}
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else self.closeRangePopover(true);
			self.applyTrafficRange('custom', sKey, eKey);
		});
	},

	toggleServicesPopover: function(anchor) {
		var existing = document.getElementById('zora-svc-popover');
		if (existing) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				dismissDynamicOverlay(existing);
				var sEl = document.getElementById('zora-scrim');
				if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
			return;
		}
		if (window.ZoraShell) window.ZoraShell.closeOverlays();

		var overlays = document.getElementById('zora-overlays-root') || document.body;
		overlays.querySelectorAll('[data-zora-popover="svc"][data-zora-closing="1"]').forEach(function(el) {
			if (el.parentNode) el.parentNode.removeChild(el);
		});

		var svcs = (this.health && Array.isArray(this.health.services)) ? this.health.services : [];
		var pop = E('div', {
			'id': 'zora-svc-popover',
			'class': 'glass-popover glass-overlay-panel',
			'data-zora-popover': 'svc'
		});

		pop.innerHTML =
			'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
				'<div><div class="zora-pop-title">' + esc(Ltxt('路由器服务状态', 'Router Services')) + '</div><div class="zora-overlay-sub">' + esc(Ltxt('来自 Zora 内核服务健康检查', 'Zora kernel service probes')) + '</div></div>' +
				'<button type="button" class="btn-ghost is-sm" id="zora-svc-pop-close">' + esc(T('common.close')) + '</button>' +
			'</div>' +
			'<div class="switch-list">' +
				(svcs.length ? svcs.map(function(s) {
					return '<div class="switch-row">' +
						'<div class="switch-info"><span class="switch-title">' + esc(s.label || s.id) + '</span><span class="switch-desc mono">' + esc(s.detail || '') + '</span></div>' +
						'<span class="badge-pill ' + (s.ok ? 'is-ok' : 'is-warn') + '">' + (s.ok ? 'Running' : 'Stopped') + '</span>' +
					'</div>';
				}).join('') : '<div class="zora-empty">' + esc(Ltxt('无服务数据', 'No service data')) + '</div>') +
			'</div>';

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);
		positionAnchoredPopover(pop, anchor, 340, 320);
		void pop.offsetWidth;
		pop.classList.add('is-open');

		pop.querySelector('#zora-svc-pop-close').addEventListener('click', function() {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				dismissDynamicOverlay(pop);
				var sEl = document.getElementById('zora-scrim');
				if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
		});
	},

	handleSync: function(btn) {
		var self = this;
		if (btn) btn.disabled = true;
		toast(Ltxt('正在刷新防火墙规则...', 'Syncing firewall rules...'));
		return zrpc.callSync().then(function() {
			toast(Ltxt('防火墙规则已刷新同步', 'Firewall rules synced'), 'ok');
			return Promise.all([
				self.fetchAllDashboardData(true),
				safeCall(zrpc.callSelfCheck())
			]);
		}).then(function(res) {
			self.selfcheck = res[1] || {};
			self.updateAllWidgets(true);
		}).catch(function(err) {
			toast(Ltxt('刷新失败: ', 'Sync failed: ') + (err.message || ''), 'danger');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	handleOrbStunProbe: function() {
		var self = this;
		if (this._orbStunBusy) return;
		this._orbStunBusy = true;
		this.updateOrbCard();
		return zrpc.callStunCheck().then(function(res) {
			if (!res || res.success === false) {
				throw new Error((res && res.error) || Ltxt('STUN 探测失败', 'STUN probe failed'));
			}
			self._orbStun = res;
			if (self.health && self.health.gateway) self.health.gateway.stun = res;
			if (res.fullcone) {
				toast(Ltxt('NAT 类型：Fullcone (NAT1)', 'NAT Type: Fullcone (NAT1)'), 'ok');
			} else if (res.ok) {
				toast(Ltxt('NAT 类型：Symmetric (' + (res.unique_ports || 0) + ' 端口)', 'NAT Type: Symmetric (' + (res.unique_ports || 0) + ' ports)'), 'warn');
			} else {
				toast(Ltxt('NAT 探测失败或无明确结论', 'NAT probe inconclusive'), 'warn');
			}
		}).catch(function(err) {
			self._orbStun = { ok: false, fullcone: false, error: (err && err.message) || '' };
			toast(Ltxt('STUN 探测失败: ', 'STUN probe failed: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() {
			self._orbStunBusy = false;
			self.updateOrbCard();
		});
	},

	handleToggleIpv6: function(btn) {
		var self = this;
		var next = !(this.dash && this.dash.ipv6_on);
		if (btn) btn.disabled = true;
		return zrpc.callIpv6Set(next ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			toast(next ? Ltxt('IPv6 双栈已开启', 'IPv6 enabled') : Ltxt('IPv6 已关闭（纯 IPv4 模式）', 'IPv6 disabled (IPv4 only)'), 'ok');
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); }).catch(function(err) {
			toast(Ltxt('IPv6 切换失败: ', 'IPv6 toggle failed: ') + (err.message || ''), 'danger');
		}).finally(function() { if (btn) btn.disabled = false; });
	},

	handleTogglePanic: function(btn) {
		var self = this;
		var next = !(this.dash && this.dash.panic_on);
		if (btn) btn.disabled = true;
		return zrpc.callPanic(next ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			toast(next
				? Ltxt('陌生设备隔离已开启 (' + (res.blocked || 0) + ' 台)', 'Lockdown enabled (' + (res.blocked || 0) + ' blocked)')
				: Ltxt('已解除陌生设备隔离', 'Lockdown disabled'), next ? 'warn' : 'ok');
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); }).catch(function(err) {
			toast(Ltxt('隔离操作失败: ', 'Lockdown failed: ') + (err.message || ''), 'danger');
		}).finally(function() { if (btn) btn.disabled = false; });
	},

	bindEvents: function() {
		if (this._boundWindowEvents) return;
		this._boundWindowEvents = true;
		var self = this;

		window.addEventListener('zora:navigate', function(ev) {
			if (!ev || !ev.detail) return;
			var route = parseRoute(ev.detail.sub || '');
			self.switchSurface(route.surface, route.edit, route.section, true);
		});

		window.addEventListener('zora:toggle-bento-edit', function() {
			if (self.surface !== 'dashboard') {
				self.switchSurface('dashboard', true, 'appearance', false);
			} else {
				self.setEditMode(!self.editMode);
			}
		});

		var onRouteSync = function() {
			var route = parseRoute(window.location.hash);
			self.switchSurface(route.surface, route.edit, route.section, true);
		};
		window.addEventListener('hashchange', onRouteSync);
		window.addEventListener('popstate', onRouteSync);

		window.addEventListener('zora:overlays-close', function() {
			self.closeInspector(false);
			self.closeTrendDrawer(false);
			self.closeWidgetDrawer(false);
			self.closeRangePopover(false);
			if (self.zwidgets) self.zwidgets.closeAllOverlays(false);
			if (self.zproxymap) self.zproxymap.closeOverlays(false);
		});

		document.addEventListener('keydown', function(ev) {
			if (!ev || ev.key !== 'Escape') return;
			var cmd = document.getElementById('zora-cmd-palette');
			if (cmd && !cmd.hidden) return;
			var picker = document.getElementById('zora-icon-picker');
			if (picker && !picker.hidden) return;
			var clsModal = document.getElementById('zora-classify-modal');
			if (clsModal && clsModal.classList.contains('is-open') && self.zwidgets && self.zwidgets._classifyKeepInspector) {
				var clsList = document.getElementById('zora-cls-app-list');
				if (clsList && !clsList.hidden) return;
				ev.preventDefault();
				ev.stopImmediatePropagation();
				ev.stopPropagation();
				self.zwidgets.closeClassifyModal();
				return;
			}
			if (self.drawerEl && self.drawerEl.classList.contains('is-open') && self._inspStack && self._inspStack.length > 1) {
				ev.preventDefault();
				ev.stopImmediatePropagation();
				ev.stopPropagation();
				self.popInspector();
			}
		}, true);

		window.addEventListener('zora:poll-changed', function(ev) {
			var sec = (ev && ev.detail && ev.detail.sec) ? Number(ev.detail.sec) : zrpc.getPollIntervalSec();
			self.pollSec = zrpc.setPollIntervalSec(sec, !!(ev && ev.detail && ev.detail.skipRemote));
			self.pollTick = 0;
			if (self.surface === 'dashboard') {
				self.updateClientsHeader();
				self.updateOrbCard();
			}
		});

		window.addEventListener('zora:reset-bento', function() {
			self.layout = zrpc.resetBentoLayout();
			self.bentoLayout = self.layout;
			if (self.surface === 'dashboard') {
				self.rebuildBentoGrid();
				self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			}
		});

		window.addEventListener('zora:lang-changed', function() {
			self.buildEditToolbar();
			if (window.ZoraShell && window.ZoraShell.closeOverlays) {
				window.ZoraShell.closeOverlays();
			} else {
				self.closeRangePopover(false);
				var svcPop = document.getElementById('zora-svc-popover');
				if (svcPop) dismissDynamicOverlay(svcPop);
			}
			self.mountWidgetDrawer();
			self.mountDeviceDrawer();
			self.mountTrendDrawer();
			if (self.zwidgets && self.zwidgets.mountOverlays) self.zwidgets.mountOverlays();
			if (self.zproxymap && self.zproxymap.mountOverlays) self.zproxymap.mountOverlays();
			if (self.surface === 'dashboard') {
				self.rebuildBentoGrid();
				self.updateAllWidgets(true);
			} else if (self.surface === 'settings' && self.settingsCtrl) {
				self.settingsCtrl.mount(self.settingsWrapEl, self.settingsSection);
			}
		});

		this._onVisibilityChange = function() {
			if (self.rootEl && !document.body.contains(self.rootEl)) {
				document.removeEventListener('visibilitychange', self._onVisibilityChange);
				self.stopUptimeTicker();
				self.disconnectCardObserver();
				cancelAllTweens(self._tweens);
				if (self.zlivechart && self.zlivechart.destroy) self.zlivechart.destroy();
				if (self.zproxymap && self.zproxymap.destroy) self.zproxymap.destroy();
				return;
			}
			if (!document.hidden && self.surface === 'dashboard') {
				self.tickUptimeDisplay();
				if (!self.livePaused && Date.now() - self.lastSlowFetch >= 10000) {
					self.fetchAllDashboardData(true).then(function() {
						self.updateAllWidgets(true);
					});
				}
			}
		};
		document.addEventListener('visibilitychange', this._onVisibilityChange);

		if (this._onBeforeUnload) {
			window.removeEventListener('beforeunload', this._onBeforeUnload);
		}
		this._onBeforeUnload = function() {
			self.stopUptimeTicker();
			self.disconnectCardObserver();
			cancelAllTweens(self._tweens);
			if (self.zlivechart && self.zlivechart.destroy) self.zlivechart.destroy();
			if (self.zproxymap && self.zproxymap.destroy) self.zproxymap.destroy();
		};
		window.addEventListener('beforeunload', this._onBeforeUnload);

		window.addEventListener('storage', function(ev) {
			if (!ev || !ev.key) return;
			if (ev.key === 'zora_poll_sec') {
				self.pollSec = zrpc.getPollIntervalSec();
				self.pollTick = 0;
				if (self.surface === 'dashboard') {
					self.updateClientsHeader();
					self.updateOrbCard();
				}
				if (window.ZoraShell && window.ZoraShell.syncStudioUI)
					window.ZoraShell.syncStudioUI();
			} else if (ev.key === zrpc.BENTO_STORAGE_KEY) {
				var prevVis = {};
				(self.layout || []).forEach(function(w) { prevVis[w.id] = w.visible !== false; });
				self.layout = zrpc.loadBentoLayout();
				self.bentoLayout = self.layout;
				if (self.surface === 'dashboard') {
					var needRefetch = self.layout.some(function(w) { return w.visible !== false && !prevVis[w.id]; });
					self.rebuildBentoGrid();
					self.updateAllWidgets(true);
					if (needRefetch) {
						self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
					}
				}
			} else if (ev.key === 'zora_theme_pref' || ev.key === 'zora_mode') {
				var p = ev.newValue || 'auto';
				if (p !== 'light' && p !== 'dark' && p !== 'auto') p = 'auto';
				var resolved = (p === 'auto')
					? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
					: p;
				document.documentElement.setAttribute('data-zora-pref', p);
				document.documentElement.setAttribute('data-zora-mode', resolved);
				document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
				if (window.ZoraShell && window.ZoraShell.syncThemeButton)
					window.ZoraShell.syncThemeButton();
				if (window.ZoraShell && window.ZoraShell.syncStudioUI)
					window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: p, mode: resolved } }));
			}
		});

		window.addEventListener('resize', function() {
			var listEl = self.byId('zora-active-clients');
			if (listEl) {
				var cfg = self.getWidgetCfg('clients') || { w: 8, h: 2 };
				listEl.classList.toggle('is-compact-cards', window.innerWidth <= 760 || cfg.w <= 6);
			}
		});
	}
});
