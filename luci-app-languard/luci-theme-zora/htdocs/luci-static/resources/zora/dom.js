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
	function dropKey(store, key) { if (store) delete store[key]; }
	function cancelTween(store, key) { dropKey(store, key); }
	function cancelTweensWithPrefix(store, prefix) {
		if (!store) return;
		var keys = Object.keys(store);
		for (var i = 0; i < keys.length; i++) if (keys[i].indexOf(prefix) === 0) delete store[keys[i]];
	}
	function cancelAllTweens(store) {
		if (!store) return;
		var keys = Object.keys(store);
		for (var i = 0; i < keys.length; i++) delete store[keys[i]];
	}
	function tweenNum(store, key, el, targetVal, fmtFn) {
		if (!el || !store) return;
		var target = Number(targetVal);
		if (!isFinite(target)) target = 0;
		store[key] = { cur: target, el: el };
		setTextIf(el, fmtFn(target));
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
