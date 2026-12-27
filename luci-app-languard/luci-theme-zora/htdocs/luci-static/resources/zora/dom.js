'use strict';
'require baseclass';

function esc(s) {
	return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function byId(a, b) {
	if (b !== undefined) return (a && typeof a.byId === 'function') ? a.byId(b) : document.getElementById(b);
	return document.getElementById(a);
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function asArr(v) { return Array.isArray(v) ? v : []; }

function fmtClockHM(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--';
	var d = new Date(n * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function fmtClockHMS(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--:--';
	var d = new Date(n * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function copyText(text, onDone, onFail) {
	var s = String(text == null ? '' : text);
	if (!s) return Promise.resolve(false);
	var fallback = function() {
		try {
			var ta = document.createElement('textarea');
			ta.value = s; ta.style.position = 'fixed'; ta.style.opacity = '0';
			document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
			if (onDone) onDone();
			return true;
		} catch (e) { if (onFail) onFail(e); return false; }
	};
	if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText)
		return navigator.clipboard.writeText(s).then(function() { if (onDone) onDone(); return true; }).catch(fallback);
	return Promise.resolve(fallback());
}

function prefersReducedMotion() {
	return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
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
	if (k === 'title') { setTitleIf(el, v); return; }
	var s = String(v == null ? '' : v);
	if (el.getAttribute(k) !== s) el.setAttribute(k, s);
}
function setClassIf(el, v) { if (!el) return; var s = String(v == null ? '' : v); if (el.className !== s) el.className = s; }
function setStyleIf(el, prop, v) { if (!el) return; var s = String(v == null ? '' : v); if (el.style[prop] !== s) el.style[prop] = s; }
function setTitleIf(el, v) {
	if (!el) return;
	if (el.hasAttribute ? el.hasAttribute('title') : el.getAttribute('title') !== null) el.removeAttribute('title');
	var s = String(v == null ? '' : v).trim();
	if (s) {
		if (el.getAttribute('data-zora-tip') !== s) el.setAttribute('data-zora-tip', s);
	} else if (el.hasAttribute ? el.hasAttribute('data-zora-tip') : el.getAttribute('data-zora-tip') !== null) {
		el.removeAttribute('data-zora-tip');
	}
}
function readFastText(el) {
	if (!el) return '';
	return (el.childNodes.length === 1 && el.firstChild.nodeType === 3) ? el.firstChild.nodeValue : el.textContent;
}
function setTextIf(el, v) {
	if (!el) return;
	var s = String(v == null ? '' : v);
	if (s === '') { if (el.textContent !== '') el.textContent = ''; return; }
	if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
		if (el.firstChild.nodeValue !== s) el.firstChild.nodeValue = s;
	} else if (el.textContent !== s) el.textContent = s;
}

function createTweenEngine() {
	var activeTweens = new Map(), tweenRafId = 0, tweenLastTick = 0;
	function stopLoopIfEmpty() {
		if (activeTweens.size === 0 && tweenRafId) { cancelAnimationFrame(tweenRafId); tweenRafId = 0; tweenLastTick = 0; }
	}
	function dropKey(store, key) {
		var prev = store[key];
		if (prev && prev.el) {
			var act = activeTweens.get(prev.el);
			if (act && act.store === store && act.key === key) activeTweens.delete(prev.el);
		}
		delete store[key];
	}
	function runFrame(now) {
		tweenRafId = 0;
		if (activeTweens.size === 0) { tweenLastTick = 0; return; }
		if (tweenLastTick && (now - tweenLastTick) < 32) { tweenRafId = requestAnimationFrame(runFrame); return; }
		tweenLastTick = now;
		var hidden = !!document.hidden;
		activeTweens.forEach(function(item, el) {
			if (!item.store || item.store[item.key] !== item.state) { activeTweens.delete(el); return; }
			if (hidden || !el.isConnected || !isElInView(el)) {
				item.state.cur = item.to;
				activeTweens.delete(el);
				if (el.isConnected) {
					var snapStr = String(item.fmt(item.to));
					if (snapStr !== item.lastText) { setTextIf(el, snapStr); item.lastText = snapStr; }
				}
				return;
			}
			if (!item.start) item.start = now;
			var t = Math.min(1, Math.max(0, (now - item.start) / item.dur));
			var val = (t >= 1) ? item.to : (item.from + (item.to - item.from) * (1 - Math.pow(1 - t, 3)));
			item.state.cur = val;
			var str = String(item.fmt(val));
			if (str !== item.lastText) { setTextIf(el, str); item.lastText = str; }
			if (t >= 1) { item.state.cur = item.to; activeTweens.delete(el); }
		});
		if (activeTweens.size > 0) tweenRafId = requestAnimationFrame(runFrame);
		else tweenLastTick = 0;
	}
	function cancelTween(store, key) { if (store && store[key]) { dropKey(store, key); stopLoopIfEmpty(); } }
	function cancelTweensWithPrefix(store, prefix) {
		if (!store) return;
		var keys = Object.keys(store);
		for (var i = 0; i < keys.length; i++) if (keys[i].indexOf(prefix) === 0) dropKey(store, keys[i]);
		stopLoopIfEmpty();
	}
	function cancelAllTweens(store) {
		if (!store) return;
		var keys = Object.keys(store);
		for (var i = 0; i < keys.length; i++) dropKey(store, keys[i]);
		stopLoopIfEmpty();
	}
	function tweenNum(store, key, el, targetVal, fmtFn, durMs) {
		if (!el || !store) return;
		var target = Number(targetVal);
		if (!isFinite(target)) target = 0;
		var prev = store[key];
		if (prev && prev.el && prev.el !== el) {
			var oldAct = activeTweens.get(prev.el);
			if (oldAct && oldAct.store === store && oldAct.key === key) activeTweens.delete(prev.el);
		}
		var startVal = (prev && typeof prev.cur === 'number' && prev.el === el) ? prev.cur : NaN;
		var finalStr = String(fmtFn(target)), curText = readFastText(el);
		if (!prev || !isFinite(startVal) || prefersReducedMotion() || document.hidden ||
			!el.isConnected || !isElInView(el) || Math.abs(target - startVal) < 0.01 || curText === finalStr) {
			activeTweens.delete(el); stopLoopIfEmpty();
			store[key] = { cur: target, el: el };
			if (curText !== finalStr) setTextIf(el, finalStr);
			return;
		}
		var dur = (typeof durMs === 'number' && durMs > 0) ? Math.min(durMs, 240) : 240;
		var start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
		var state = { cur: startVal, el: el };
		store[key] = state;
		activeTweens.set(el, { store: store, key: key, state: state, from: startVal, to: target, start: start, dur: dur, fmt: fmtFn, lastText: curText });
		if (!tweenRafId) tweenRafId = requestAnimationFrame(runFrame);
	}
	return { tweenNum: tweenNum, cancelTween: cancelTween, cancelTweensWithPrefix: cancelTweensWithPrefix, cancelAllTweens: cancelAllTweens };
}

var defaultTweens = createTweenEngine();

function clearTransientAnim(el, classes) {
	if (!el) return;
	if (el._zoraAnimStop) { el._zoraAnimStop(); el._zoraAnimStop = null; }
	if (classes && classes.length) for (var i = 0; i < classes.length; i++) el.classList.remove(classes[i]);
}

function triggerTransientAnim(el, cls, allClasses, fallbackMs) {
	if (!el) return;
	if (typeof allClasses === 'number') { fallbackMs = allClasses; allClasses = null; }
	clearTransientAnim(el, allClasses || (cls ? [cls] : []));
	if (!cls) return;
	void el.offsetWidth;
	el.classList.add(cls);
	var done = false, timer = 0;
	var onAnim = function(ev) { if (!ev || ev.target === el) finish(); };
	var finish = function() {
		if (done) return;
		done = true;
		if (timer) { clearTimeout(timer); timer = 0; }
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

var VOID_TAGS = { area: 1, br: 1, col: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1 };

function cloneAttrs(attrs, skip) {
	var a = {};
	if (attrs) {
		var ks = Object.keys(attrs);
		for (var i = 0; i < ks.length; i++) if (ks[i] !== skip) a[ks[i]] = attrs[ks[i]];
	}
	return a;
}

function el(tag, attrs, body) {
	if (typeof attrs === 'string' || Array.isArray(attrs)) { body = attrs; attrs = null; }
	var attrStr = '';
	if (attrs) {
		var ks = Object.keys(attrs);
		for (var i = 0; i < ks.length; i++) {
			var k = ks[i], v = attrs[k];
			if (v == null || v === false) continue;
			attrStr += (v === true) ? (' ' + k) : (' ' + k + '="' + esc(v) + '"');
		}
	}
	var open = '<' + tag + attrStr + '>';
	if (VOID_TAGS[tag]) return open;
	return open + (Array.isArray(body) ? body.join('') : (body == null ? '' : String(body))) + '</' + tag + '>';
}

function row(cls, cells, attrs) {
	var a = cloneAttrs(attrs);
	a['class'] = cls ? (a['class'] ? (cls + ' ' + a['class']) : cls) : a['class'];
	return el('div', a, cells);
}

function pill(text, cls, attrs) {
	var tag = (attrs && attrs.tag) || 'span', a = cloneAttrs(attrs, 'tag');
	a['class'] = 'micro-pill' + (cls ? ' ' + cls : '');
	if (tag === 'button' && !a.type) a.type = 'button';
	return el(tag, a, esc(text));
}

function badge(text, cls, attrs) {
	var a = cloneAttrs(attrs);
	a['class'] = 'badge-pill' + (cls ? ' ' + cls : '');
	return el('span', a, esc(text));
}

function emptyState(title, sub, extraHtml, cls) {
	if (!sub && !extraHtml) return el('div', { 'class': cls || 'zora-empty' }, esc(title));
	var body = [];
	if (title) body.push(el('div', { 'class': 'zora-ut-empty-title' }, esc(title)));
	if (sub) body.push(el('div', { 'class': 'zora-ut-empty-sub' }, esc(sub)));
	if (extraHtml) body.push(extraHtml);
	return el('div', { 'class': cls || 'zora-ut-empty' }, body);
}

return baseclass.extend({
	esc: esc, byId: byId, pad2: pad2, asArr: asArr, fmtClockHM: fmtClockHM, fmtClockHMS: fmtClockHMS,
	copyText: copyText, prefersReducedMotion: prefersReducedMotion, isElInView: isElInView,
	setAttrIf: setAttrIf, setTextIf: setTextIf, setClassIf: setClassIf, setStyleIf: setStyleIf,
	setTitleIf: setTitleIf, readFastText: readFastText,
	createTweenEngine: createTweenEngine,
	tweenNum: defaultTweens.tweenNum, cancelTween: defaultTweens.cancelTween,
	cancelTweensWithPrefix: defaultTweens.cancelTweensWithPrefix, cancelAllTweens: defaultTweens.cancelAllTweens,
	clearTransientAnim: clearTransientAnim, triggerTransientAnim: triggerTransientAnim,
	el: el, row: row, pill: pill, badge: badge, emptyState: emptyState
});
