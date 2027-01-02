'use strict';
'require baseclass';
'require ui';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.search_index as zsearch';

var escHtml = dom.esc, byId = dom.byId, prefersReducedMotion = dom.prefersReducedMotion;
var SVG_SEARCH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
var SVG_EXT = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>';

function T(key, vars) {
	if (zi18n && zi18n.t) return zi18n.t(key, vars);
	if (window.ZoraI18n && window.ZoraI18n.t) return window.ZoraI18n.t(key, vars);
	return key;
}
function isEn() {
	if (zi18n && zi18n.isEn) return zi18n.isEn();
	if (window.ZoraI18n && window.ZoraI18n.isEn) return window.ZoraI18n.isEn();
	return document.documentElement.getAttribute('data-zora-lang') === 'en';
}
function Ltxt(zh, en) { return isEn() ? en : zh; }
function hasZoraCore() {
	if (typeof window !== 'undefined' && window.__ZORA_CORE === false) return false;
	if (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-zora-core') === '0') return false;
	return true;
}

function mkEl(tag, cls, attrs) {
	var e = document.createElement(tag);
	if (cls) e.className = cls;
	if (attrs) Object.keys(attrs).forEach(function(k) {
		if (k === 'text') e.textContent = attrs[k];
		else if (k === 'html') e.innerHTML = attrs[k];
		else if (k === 'hidden') e.hidden = !!attrs[k];
		else e.setAttribute(k, attrs[k]);
	});
	return e;
}

function removeAfter(el, ms) {
	if (!el) return;
	var d = prefersReducedMotion() ? 0 : ms;
	if (!d) { if (el.parentNode) el.parentNode.removeChild(el); return; }
	setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, d);
}

function renderMarkdown(md) {
	var raw = String(md == null ? '' : md).replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
	if (!raw.trim()) return '';
	var emph = function(s) {
		return s.replace(/\*\*([^\s*](?:(?!\*\*)[^\n])*?[^\s*]|[^\s*])\*\*/g, '<strong>$1</strong>')
			.replace(/(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>');
	};
	var inline = function(s) {
		var codes = [], links = [];
		s = s.replace(/`([^`\n]+)`/g, function(_, c) { codes.push('<code>' + c + '</code>'); return '\u0000C' + (codes.length - 1) + '\u0000'; });
		s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function(m, lbl, url) {
			if (!/^https?:\/\//i.test(url) || /&(?:quot|#39|lt|gt);/i.test(url)) return m;
			links.push('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + emph(lbl) + '</a>');
			return '\u0000L' + (links.length - 1) + '\u0000';
		});
		return emph(s).replace(/\u0000L(\d+)\u0000/g, function(_, k) { return links[Number(k)] || ''; })
			.replace(/\u0000C(\d+)\u0000/g, function(_, k) { return codes[Number(k)] || ''; });
	};
	var lines = escHtml(raw).split('\n'), out = [], i = 0;
	var isBlk = function(l) { return /^\s*(?:```|#{1,6}\s+|(?:---+|___+|\*\*\*+)\s*$|&gt;(?:\s|$)|[-*•]\s+|\d+\.\s+)/.test(l); };
	while (i < lines.length) {
		var l = lines[i], m;
		if (/^\s*$/.test(l)) { i++; continue; }
		if (/^\s*```[a-zA-Z0-9_+-]*\s*$/.test(l)) {
			var cs = []; i++;
			while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) cs.push(lines[i++]);
			if (i < lines.length) i++;
			out.push('<pre><code>' + cs.join('\n') + '</code></pre>');
		} else if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(l)) { out.push('<hr>'); i++; }
		else if ((m = l.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/))) { var tg = m[1].length <= 2 ? 'h3' : 'h4'; out.push('<' + tg + '>' + inline(m[2]) + '</' + tg + '>'); i++; }
		else if (/^\s*&gt;(?:\s|$)/.test(l)) {
			var qs = []; while (i < lines.length && (m = lines[i].match(/^\s*&gt;(?:\s?(.*))?$/))) { qs.push(inline(m[1] || '')); i++; }
			out.push('<blockquote>' + qs.join('<br>') + '</blockquote>');
		} else if (/^\s*[-*•]\s+/.test(l) || /^\s*\d+\.\s+/.test(l)) {
			var isOl = /^\s*\d+\.\s+/.test(l), re = isOl ? /^\s*\d+\.\s+(.+)$/ : /^\s*[-*•]\s+(.+)$/, ls = [];
			while (i < lines.length && (m = lines[i].match(re))) { ls.push('<li>' + inline(m[1]) + '</li>'); i++; }
			out.push((isOl ? '<ol>' : '<ul>') + ls.join('') + (isOl ? '</ol>' : '</ul>'));
		} else {
			var ps = []; while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlk(lines[i])) ps.push(inline(lines[i++].trim()));
			if (ps.length) out.push('<p>' + ps.join('<br>') + '</p>');
		}
	}
	return out.join('');
}

function getZoraTabs() {
	return [
		{ id: 'dashboard', label: T('nav.dashboard'), kbd: 'Overview', search: 'zora dashboard overview bento 总览 仪表盘' },
		{ id: 'edit', label: T('nav.layout_title'), kbd: 'Layout', search: 'edit layout bento 编排 布局 模块' },
		{ id: 'settings:appearance', label: T('nav.settings') + ' · ' + T('settings.appearance_full'), kbd: 'Theme', search: 'settings appearance theme poll 刷新 外观 主题 回退' },
		{ id: 'settings:guard', label: T('nav.settings') + ' · ' + T('settings.guard_full'), kbd: 'Guard', search: 'settings guard auto ban proxy ip domain whitelist schedule 防爆破 反代 黑名单 域名 白名单 定时' },
		{ id: 'settings:feeds', label: T('nav.settings') + ' · ' + T('settings.feeds_full'), kbd: 'Feeds', search: 'settings feeds upload geoip ipdb 归属地 ip2region appid 订阅 黑名单 上传' },
		{ id: 'settings:qos', label: T('nav.settings') + ' · ' + T('settings.qos_full'), kbd: 'QoS', search: 'settings qos dscp game udp qosmate 分流 优先级' },
		{ id: 'settings:wg', label: T('nav.settings') + ' · ' + T('settings.wg_full'), kbd: 'Tunnel', search: 'settings tunnel wireguard wg-home vpn ingress 隧道 组网 入站 二维码' },
		{ id: 'settings:notify', label: T('nav.settings') + ' · ' + T('settings.notify_full'), kbd: 'Alerts', search: 'settings notify alert digest bark telegram webhook 通知 告警 日报' },
		{ id: 'settings:modules', label: T('nav.settings') + ' · ' + T('settings.modules_full'), kbd: 'Modules', search: 'settings modules l1 l2 broker unsigned permissions autodirect patrol 模块 插件 权限 签名 自动直连 自动巡检' },
		{ id: 'settings:system', label: T('nav.settings') + ' · ' + T('settings.system_full'), kbd: 'System', search: 'settings selfcheck stun backup update storage modules 自检 备份 更新 存储 模块' },
		{ id: 'settings:logs', label: T('nav.settings') + ' · ' + T('settings.logs_full'), kbd: 'Logs', search: 'settings logs audit events syslog debug error warn info 日志 审计 登录 调试 错误 告警' }
	];
}

function matchTokens(key, tokens) {
	for (var i = 0; i < tokens.length; i++) if (key.indexOf(tokens[i]) === -1) return false;
	return true;
}

function makeSearchRow(tag, wrapCls, inputCls, totalCount) {
	var wrap = mkEl(tag, wrapCls);
	var ico = mkEl('span', 'zora-cselect-search-ico', { 'aria-hidden': 'true', html: SVG_SEARCH });
	var input = mkEl('input', inputCls, { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: Ltxt('搜索选项…', 'Search options…'), 'aria-label': Ltxt('搜索选项', 'Search options') });
	var count = mkEl('span', 'zora-cselect-search-count', { text: String(totalCount) });
	var clear = mkEl('button', 'zora-cselect-search-clear', { type: 'button', hidden: true, 'aria-label': Ltxt('清空搜索', 'Clear search'), html: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>' });
	wrap.appendChild(ico); wrap.appendChild(input); wrap.appendChild(count); wrap.appendChild(clear);
	return { wrap: wrap, input: input, count: count, clear: clear };
}

var _zoraSyncAllSegs = function() {}, _zoraEnhanceSelects = function() {}, _zoraSyncScrollFades = function() {};

function initAutoHideScrollbars() {
	if (window.__zoraScrollInit) return _zoraSyncScrollFades;
	window.__zoraScrollInit = true;
	var SEL = '.bento-body, .zora-ut-scroll, .zora-dh-axis, .zora-df-list, .ztd-dev-list, .zora-scroll-table, .zora-evlog-list, .zora-gd-dev-list, .zora-ad-excl-list, .zora-qos-flows-wrap, .zora-menu-grid, .cmd-results, .zora-cls-combo-list, .zora-upd-notes, .zora-cselect-list, .zora-check-grid, .zora-sig-list, .active-clients-list, .zora-ing-scroll, .zora-ad-dry-pre, .zora-ipick-body, .zora-wg-conf-pre';
	var timers = new WeakMap(), heldEls = new Set(), lastUserScrollAt = 0, pointerDown = false, fadeRafId = 0, fadeResizeTimer = 0;
	var observedEls = (typeof WeakSet === 'function') ? new WeakSet() : null, ro = null;
	var SCROLL_KEYS = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, PageUp: 1, PageDown: 1, Home: 1, End: 1, ' ': 1, Spacebar: 1 };

	var updateScrollFade = function(el) {
		if (!el || el.nodeType !== 1 || !el.matches || !el.matches(SEL)) return;
		if (ro && observedEls && !observedEls.has(el)) { observedEls.add(el); ro.observe(el); }
		var maxS = el.scrollHeight - el.clientHeight, canUp = maxS > 4 && el.scrollTop > 3;
		var canDown = maxS > 4 && (el.scrollTop + el.clientHeight) < (el.scrollHeight - 3);
		if (el.classList.contains('has-scroll-top') !== canUp) el.classList.toggle('has-scroll-top', canUp);
		if (el.classList.contains('has-scroll-bottom') !== canDown) el.classList.toggle('has-scroll-bottom', canDown);
	};
	var syncAllScrollFades = function(root) {
		var scope = (root && root.querySelectorAll) ? root : document;
		if (scope.nodeType === 1 && scope.matches && scope.matches(SEL)) updateScrollFade(scope);
		var list = scope.querySelectorAll(SEL);
		for (var i = 0; i < list.length; i++) updateScrollFade(list[i]);
	};
	var scheduleFadeSync = function() {
		if (!fadeRafId) fadeRafId = requestAnimationFrame(function() { fadeRafId = 0; syncAllScrollFades(); });
	};
	if (typeof ResizeObserver === 'function' && observedEls) {
		ro = new ResizeObserver(function() { scheduleFadeSync(); });
	}
	_zoraSyncScrollFades = syncAllScrollFades;
	if (window.ZoraShell) window.ZoraShell.syncScrollFades = syncAllScrollFades;

	var scheduleHide = function(el) {
		var prev = timers.get(el); if (prev) clearTimeout(prev);
		timers.set(el, setTimeout(function() {
			timers.delete(el);
			if (pointerDown) { heldEls.add(el); return; }
			el.classList.remove('is-scrolling');
		}, 850));
	};
	var markIntent = function() { lastUserScrollAt = Date.now(); };
	var onPointerDown = function() { pointerDown = true; lastUserScrollAt = Date.now(); };
	var onPointerUp = function() {
		if (!pointerDown) return;
		pointerDown = false;
		if (heldEls.size) { heldEls.forEach(scheduleHide); heldEls.clear(); }
	};
	window.addEventListener('wheel', markIntent, { passive: true });
	window.addEventListener('touchmove', markIntent, { passive: true });
	window.addEventListener('pointerdown', onPointerDown, { passive: true });
	['pointerup', 'pointercancel', 'blur'].forEach(function(ev) { window.addEventListener(ev, onPointerUp, { passive: true }); });
	window.addEventListener('keydown', function(e) { if (SCROLL_KEYS[e.key]) lastUserScrollAt = Date.now(); }, { passive: true });

	document.addEventListener('scroll', function(e) {
		var el = (e.target === document || e.target === document.body) ? document.documentElement : e.target;
		if (!el || el.nodeType !== 1) return;
		updateScrollFade(el);
		if (!el.classList.contains('is-scrolling') && !pointerDown && (Date.now() - lastUserScrollAt > 1200)) return;
		if (!el.classList.contains('is-scrolling')) el.classList.add('is-scrolling');
		heldEls.delete(el);
		scheduleHide(el);
	}, { capture: true, passive: true });
	document.addEventListener('toggle', function(e) {
		var t = e.target;
		if (!t || t.nodeType !== 1) return;
		if ((t.matches && t.matches(SEL)) || (t.closest && t.closest(SEL))) scheduleFadeSync();
	}, true);
	document.addEventListener('transitionend', function(e) {
		if (e.propertyName !== 'grid-template-rows') return;
		var t = e.target;
		if (t && t.nodeType === 1 && t.closest && t.closest(SEL)) scheduleFadeSync();
	}, true);

	syncAllScrollFades(); scheduleFadeSync();
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scheduleFadeSync, { once: true });
	window.addEventListener('resize', function() { clearTimeout(fadeResizeTimer); fadeResizeTimer = setTimeout(scheduleFadeSync, 90); }, { passive: true });
	window.addEventListener('zora:lang-changed', scheduleFadeSync);
	if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleFadeSync).catch(function() {});
	if (typeof MutationObserver === 'function' && document.body) {
		var fadeThrottleTimer = 0;
		var queueFadeSync = function() { if (!fadeThrottleTimer) fadeThrottleTimer = setTimeout(function() { fadeThrottleTimer = 0; scheduleFadeSync(); }, 140); };
		new MutationObserver(function(mutations) {
			if (fadeThrottleTimer) return;
			for (var i = 0; i < mutations.length; i++) {
				var m = mutations[i], mt = m.target;
				if (mt && mt.nodeType === 1) {
					var tag = mt.tagName;
					if (tag === 'SVG' || tag === 'G' || tag === 'PATH' || mt.id === 'zora-toast-stack' || mt.id === 'zora-tooltip') continue;
					if ((mt.matches && mt.matches(SEL)) || (mt.closest && mt.closest(SEL))) { queueFadeSync(); return; }
				}
				for (var j = 0, added = m.addedNodes; added && j < added.length; j++) {
					var n = added[j];
					if (!n || n.nodeType !== 1 || n.tagName === 'SVG' || n.classList.contains('seg-thumb') || n.classList.contains('zora-toast')) continue;
					if ((n.matches && n.matches(SEL)) || (n.firstElementChild && n.querySelector && n.querySelector(SEL))) { queueFadeSync(); return; }
				}
			}
		}).observe(document.body, { childList: true, subtree: true });
	}
	return syncAllScrollFades;
}

function initSegSlider() {
	if (window.__zoraSegInit) return _zoraSyncAllSegs;
	window.__zoraSegInit = true;
	var SEG_SELECTOR = '.seg-control, .zora-dh-seg, .zora-settings-pills, #maincontent ul.cbi-tabmenu, #modal_overlay > .modal ul.cbi-tabmenu';
	var isSegParent = function(el) {
		return !!(el && el.nodeType === 1 && (el.classList.contains('seg-control') || el.classList.contains('zora-dh-seg') || el.classList.contains('zora-settings-pills') || el.classList.contains('cbi-tabmenu')));
	};
	var pending = new Map(), rafId = 0, resizeTimer = 0, observed = (typeof WeakSet === 'function') ? new WeakSet() : null, ro = null;

	var scheduleSeg = function(ctrl, instant, forceInstant) {
		if (!ctrl || ctrl.nodeType !== 1) return;
		var prev = pending.get(ctrl);
		if (prev === undefined) pending.set(ctrl, !!instant);
		else if (prev === false) { if (instant && forceInstant) pending.set(ctrl, true); }
		else if (!instant) pending.set(ctrl, false);
		if (!rafId) rafId = requestAnimationFrame(function() {
			rafId = 0; var batch = [];
			pending.forEach(function(inst, el) { batch.push([el, inst]); });
			pending.clear();
			for (var i = 0; i < batch.length; i++) syncSeg(batch[i][0], batch[i][1]);
		});
	};

	if (typeof ResizeObserver === 'function') {
		ro = new ResizeObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var entry = entries[i], el = entry.target;
				if (!el || !el.isConnected) continue;
				var newW = Math.round(el.offsetWidth || (entry.contentRect ? entry.contentRect.width : 0) || 0);
				var prevW = (typeof el._zoraLastBoxW === 'number' && el._zoraLastBoxW > 0) ? el._zoraLastBoxW : newW;
				el._zoraLastBoxW = newW;
				var isMajor = newW > 0 && Math.abs(newW - prevW) > 6;
				scheduleSeg(el, isMajor, isMajor);
			}
		});
	}

	function syncSeg(ctrl, instant) {
		if (!ctrl || ctrl.nodeType !== 1) return;
		var isCbiTab = ctrl.classList && ctrl.classList.contains('cbi-tabmenu');
		if (isCbiTab && ctrl.closest && ctrl.closest('.oc')) return;
		if (ro && observed && !observed.has(ctrl)) { observed.add(ctrl); ctrl._zoraLastBoxW = Math.round(ctrl.offsetWidth || 0); try { ro.observe(ctrl); } catch (e) {} }
		var active = isCbiTab ? ctrl.querySelector(':scope > li.cbi-tab, :scope > li.active')
			: ctrl.querySelector(':scope > .seg-btn.is-active, :scope > .zora-dh-seg-btn.is-active, :scope > .zora-ws-tab.is-active');
		var thumb = ctrl.querySelector(':scope > .seg-thumb');
		if (ctrl.offsetWidth === 0 || !active) { if (thumb) thumb.style.opacity = '0'; if (ctrl.offsetWidth === 0) ctrl._zoraThumbReady = false; return; }
		if (!thumb) { thumb = mkEl('span', 'seg-thumb', { 'aria-hidden': 'true' }); ctrl.insertBefore(thumb, ctrl.firstChild); }
		if (!ctrl.classList.contains('has-thumb')) ctrl.classList.add('has-thumb');

		var x = Math.round(active.offsetLeft), y = isCbiTab ? Math.round(active.offsetTop) : 0;
		var w = Math.round(active.offsetWidth), h = isCbiTab ? Math.round(active.offsetHeight) : 0;
		if (w <= 0) return;
		ctrl._zoraLastBoxW = Math.round(ctrl.offsetWidth || 0);
		if (ctrl._zoraThumbReady && ctrl._zoraThumbX === x && ctrl._zoraThumbY === y && ctrl._zoraThumbW === w && ctrl._zoraThumbH === h && thumb.style.opacity === '1') return;

		var noAnim = !ctrl._zoraThumbReady || instant === true;
		if (noAnim) thumb.classList.add('is-no-anim');
		thumb.style.opacity = '1'; thumb.style.width = w + 'px';
		if (isCbiTab && h > 0) thumb.style.height = h + 'px';
		thumb.style.transform = isCbiTab ? ('translate(' + x + 'px, ' + y + 'px)') : ('translateX(' + x + 'px)');
		if (noAnim) { void thumb.offsetWidth; thumb.classList.remove('is-no-anim'); ctrl._zoraThumbReady = true; }
		ctrl._zoraThumbX = x; ctrl._zoraThumbY = y; ctrl._zoraThumbW = w; ctrl._zoraThumbH = h;
	}

	function syncAllSegs(instant) {
		var list = document.querySelectorAll(SEG_SELECTOR);
		for (var i = 0; i < list.length; i++) syncSeg(list[i], !!instant);
	}
	_zoraSyncAllSegs = syncAllSegs;
	if (window.ZoraShell) window.ZoraShell.syncSegControls = syncAllSegs;

	syncAllSegs(true);
	requestAnimationFrame(function() { syncAllSegs(true); });
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function() { syncAllSegs(true); }, { once: true });
	document.addEventListener('click', function(ev) { var c = ev.target && ev.target.closest && ev.target.closest(SEG_SELECTOR); if (c) scheduleSeg(c, false); }, true);

	if (typeof MutationObserver === 'function' && document.body) {
		new MutationObserver(function(mutations) {
			for (var i = 0; i < mutations.length; i++) {
				var m = mutations[i], mt = m.target;
				if (m.type === 'attributes') {
					if (!mt || mt.nodeType !== 1 || mt.classList.contains('seg-thumb')) continue;
					if (mt.classList.contains('seg-btn') || mt.classList.contains('zora-dh-seg-btn') || mt.classList.contains('zora-ws-tab') || mt.tagName === 'LI')
						if (isSegParent(mt.parentElement)) scheduleSeg(mt.parentElement, false);
				} else if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
					var parentIsSeg = isSegParent(mt);
					for (var j = 0; j < m.addedNodes.length; j++) {
						var node = m.addedNodes[j];
						if (!node || node.nodeType !== 1 || node.classList.contains('seg-thumb')) continue;
						if (parentIsSeg) { scheduleSeg(mt, true); continue; }
						if (node.matches && node.matches(SEG_SELECTOR)) scheduleSeg(node, true);
						else if (node.firstElementChild && node.querySelectorAll) {
							var found = node.querySelectorAll(SEG_SELECTOR);
							for (var k = 0; k < found.length; k++) scheduleSeg(found[k], true);
						}
					}
				}
			}
		}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
	}
	window.addEventListener('resize', function() { clearTimeout(resizeTimer); resizeTimer = setTimeout(function() { syncAllSegs(true); }, 80); }, { passive: true });
	window.addEventListener('zora:lang-changed', function() { requestAnimationFrame(function() { syncAllSegs(true); }); });
	if (document.fonts && document.fonts.ready) document.fonts.ready.then(function() { syncAllSegs(true); }).catch(function() {});
	return syncAllSegs;
}

function initZoraSelects() {
	if (window.__zoraCSelectInit) return _zoraEnhanceSelects;
	window.__zoraCSelectInit = true;
	var SELECT_SELECTOR = 'select.zora-sort-select, select.zora-select, #maincontent select:not([multiple]):not([size]), #modal_overlay > .modal select:not([multiple]):not([size])';
	var CHEVRON_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
	var CHECK_SVG = '<svg class="zora-cselect-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
	var descs = {
		value: Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value'),
		selectedIndex: Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex'),
		disabled: Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'disabled')
	};
	var getNative = function(sel, k) { return descs[k] && descs[k].get ? descs[k].get.call(sel) : sel[k]; };
	var openState = null;

	function closeOpenMenu(returnFocus) {
		if (!openState) return;
		var st = openState; openState = null;
		st.trigger.setAttribute('aria-expanded', 'false'); st.trigger.classList.remove('is-open'); st.menu.classList.remove('is-open');
		removeAfter(st.menu, 190);
		if (returnFocus && st.trigger && typeof st.trigger.focus === 'function') { try { st.trigger.focus(); } catch (e) {} }
	}
	function getVisibleEnabled() {
		if (!openState) return [];
		var btns = openState.listEl.querySelectorAll('.zora-cselect-opt'), out = [];
		for (var i = 0; i < btns.length; i++) if (!btns[i].hidden && !btns[i].disabled) out.push(btns[i]);
		return out;
	}
	function setFocusedOption(idx, scroll) {
		if (!openState) return;
		var btns = openState.listEl.querySelectorAll('.zora-cselect-opt'), target = null;
		if (!btns.length) return;
		for (var i = 0; i < btns.length; i++) {
			var match = (Number(btns[i].getAttribute('data-idx')) === idx && !btns[i].hidden && !btns[i].disabled);
			btns[i].classList.toggle('is-focused', match);
			if (match) target = btns[i];
		}
		openState.focusedIdx = target ? idx : -1;
		if (scroll && target && target.scrollIntoView) { try { target.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
	}
	function moveFocus(delta) {
		if (!openState) return;
		var vis = getVisibleEnabled();
		if (!vis.length) { openState.focusedIdx = -1; return; }
		var pos = -1;
		for (var i = 0; i < vis.length; i++) if (Number(vis[i].getAttribute('data-idx')) === openState.focusedIdx) { pos = i; break; }
		setFocusedOption(Number(vis[pos < 0 ? (delta > 0 ? 0 : vis.length - 1) : ((pos + delta + vis.length) % vis.length)].getAttribute('data-idx')), true);
	}
	function commitSelection(sel, idx, syncTrigger) {
		var opts = sel.options;
		if (idx < 0 || idx >= opts.length || opts[idx].disabled) return;
		var prevIdx = getNative(sel, 'selectedIndex');
		if (descs.selectedIndex && descs.selectedIndex.set) descs.selectedIndex.set.call(sel, idx); else sel.selectedIndex = idx;
		syncTrigger(); closeOpenMenu(true);
		if (prevIdx !== idx) sel.dispatchEvent(new Event('change', { bubbles: true }));
	}

	function openMenuFor(sel, trigger, isPill, syncTrigger) {
		if (sel.disabled) return;
		if (openState && openState.sel === sel) { closeOpenMenu(false); return; }
		closeOpenMenu(false);

		var menu = mkEl('div', 'zora-cselect-menu'), opts = sel.options, curIdx = getNative(sel, 'selectedIndex');
		var sAttr = sel.getAttribute('data-searchable'), searchable = (sAttr === 'true') || (sAttr !== 'false' && opts.length >= 8);
		var sRow = searchable ? makeSearchRow('div', 'zora-cselect-search-wrap', 'zora-cselect-search-input', opts.length) : null;
		if (sRow) menu.appendChild(sRow.wrap);

		var listEl = mkEl('div', 'zora-cselect-list', { role: 'listbox' });
		var ariaLbl = sel.getAttribute('aria-label'); if (ariaLbl) listEl.setAttribute('aria-label', ariaLbl);
		var optBtns = [];
		for (var i = 0; i < opts.length; i++) (function(idx) {
			var opt = opts[idx], isSel = (idx === curIdx), txt = String(opt.textContent || opt.label || opt.value || '').trim();
			var btn = mkEl('button', 'zora-cselect-opt' + (isSel ? ' is-selected' : ''), { type: 'button', role: 'option', 'aria-selected': isSel ? 'true' : 'false', 'data-idx': String(idx) });
			btn._zoraSearchKey = (txt + ' ' + String(opt.value || '')).toLowerCase();
			if (opt.disabled) { btn.disabled = true; btn.setAttribute('aria-disabled', 'true'); }
			btn.appendChild(mkEl('span', 'zora-cselect-opt-lbl', { text: txt }));
			btn.insertAdjacentHTML('beforeend', CHECK_SVG);
			btn.addEventListener('pointerenter', function() { if (openState && openState.menu === menu && !opt.disabled && !btn.hidden) setFocusedOption(idx, false); });
			btn.addEventListener('click', function(ev) { ev.preventDefault(); ev.stopPropagation(); commitSelection(sel, idx, syncTrigger); });
			optBtns.push(btn); listEl.appendChild(btn);
		})(i);

		if (sRow) {
			var emptyEl = mkEl('div', 'zora-cselect-empty', { hidden: true, text: Ltxt('无匹配选项', 'No matching options') });
			listEl.appendChild(emptyEl);
			var applyFilter = function(raw) {
				var q = String(raw || '').trim().toLowerCase(), tokens = q ? q.split(/\s+/).filter(Boolean) : [];
				var shown = 0, firstVis = -1, keep = false;
				for (var k = 0; k < optBtns.length; k++) {
					var b = optBtns[k], ok = matchTokens(b._zoraSearchKey, tokens);
					b.hidden = !ok;
					if (ok) { shown++; if (!b.disabled) { var bi = Number(b.getAttribute('data-idx')); if (firstVis < 0) firstVis = bi; if (openState && openState.focusedIdx === bi) keep = true; } }
				}
				sRow.clear.hidden = !q; sRow.count.textContent = q ? (shown + '/' + optBtns.length) : String(optBtns.length); emptyEl.hidden = shown > 0;
				if (openState && openState.menu === menu && !keep) setFocusedOption(firstVis, false);
			};
			sRow.input.addEventListener('input', function() { applyFilter(sRow.input.value); });
			sRow.clear.addEventListener('click', function(ev) { ev.preventDefault(); ev.stopPropagation(); sRow.input.value = ''; applyFilter(''); try { sRow.input.focus({ preventScroll: true }); } catch (e) {} });
		}

		menu.appendChild(listEl); document.body.appendChild(menu);
		var rect = trigger.getBoundingClientRect();
		var vw = window.innerWidth || document.documentElement.clientWidth || 1024, vh = window.innerHeight || document.documentElement.clientHeight || 768;
		var minW = Math.max(rect.width, searchable ? 210 : (isPill ? 148 : rect.width));
		menu.style.minWidth = Math.round(minW) + 'px'; menu.style.maxWidth = Math.max(180, vw - 16) + 'px';
		var menuW = Math.max(minW, menu.offsetWidth || minW), menuH = menu.offsetHeight || Math.min(310, menu.scrollHeight || 200);
		var spaceBelow = vh - rect.bottom, spaceAbove = rect.top, openAbove = (spaceBelow < menuH + 12) && (spaceAbove > spaceBelow);
		var avail = Math.max(120, (openAbove ? spaceAbove : spaceBelow) - 14);
		if (openAbove) menu.classList.add('is-above');
		if (menuH > avail) { menu.style.maxHeight = Math.round(avail) + 'px'; if (openAbove) menuH = avail; }
		menu.style.left = Math.round(Math.max(8, Math.min(rect.left, vw - menuW - 8))) + 'px';
		menu.style.top = Math.round(openAbove ? Math.max(8, rect.top - menuH - 6) : (rect.bottom + 6)) + 'px';

		trigger.setAttribute('aria-expanded', 'true'); trigger.classList.add('is-open');
		var initF = (curIdx >= 0 && curIdx < opts.length && !opts[curIdx].disabled) ? curIdx : 0;
		openState = { sel: sel, trigger: trigger, menu: menu, listEl: listEl, searchInput: sRow ? sRow.input : null, focusedIdx: initF, syncTrigger: syncTrigger, isPill: isPill };
		setFocusedOption(initF, false);
		requestAnimationFrame(function() {
			if (!openState || openState.menu !== menu) return;
			menu.classList.add('is-open');
			var selBtn = listEl.querySelector('.zora-cselect-opt.is-selected');
			if (selBtn && selBtn.scrollIntoView) { try { selBtn.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
			if (sRow && window.matchMedia && window.matchMedia('(pointer: fine)').matches) { try { sRow.input.focus({ preventScroll: true }); } catch (e) {} }
		});
	}

	function enhanceSelect(sel) {
		if (!sel || sel.tagName !== 'SELECT' || sel._zoraCSelect || !sel.parentNode || sel.multiple || (sel.size && Number(sel.size) > 1) || sel.hasAttribute('data-zora-native') || sel.hidden || (sel.style && sel.style.display === 'none')) return;
		if (sel.closest && (sel.closest('.oc') || sel.closest('.cbi-dropdown') || sel.closest('[data-zora-no-enhance]'))) return;

		var isPill = sel.classList.contains('zora-sort-select') || sel.classList.contains('micro-pill') || sel.classList.contains('zora-lf-proto-sel') || sel.classList.contains('zora-df-proto-sel'), isCbi = !isPill && !sel.classList.contains('zora-select'), isBlock = false, isAutoInline = false;
		if (!isPill) {
			var explicitAuto = !!(sel.style && sel.style.width === 'auto');
			var explicitFlexAuto = !!(sel.style && (/^\s*0\s+0\s+auto\b/.test(String(sel.style.flex || '')) || (sel.style.flexGrow === '0' && sel.style.flexShrink === '0' && sel.style.flexBasis === 'auto')));
			if (sel.style && sel.style.width === '100%') {
				isBlock = true;
			} else if (explicitAuto || explicitFlexAuto || sel.classList.contains('zora-log-select') || sel.classList.contains('zora-dp-group')) {
				isBlock = false;
				if (explicitAuto || explicitFlexAuto) isAutoInline = true;
			} else if (sel.classList.contains('zora-select')) {
				var pEl = sel.parentElement;
				var inInline = !!(pEl && (pEl.classList.contains('zora-feed-controls') || pEl.classList.contains('zora-evlog-toolbar')));
				var hasCtrlSib = false;
				if (pEl) {
					var isHorizFlex = pEl.classList.contains('zora-inline-form');
					if (!isHorizFlex) {
						var gcs = (typeof window !== 'undefined' && window.getComputedStyle) || (typeof getComputedStyle === 'function' ? getComputedStyle : null);
						if (gcs) {
							try {
								var pcs = gcs(pEl);
								if (pcs && String(pcs.display || '').indexOf('flex') >= 0 && pcs.flexDirection !== 'column' && pcs.flexDirection !== 'column-reverse') isHorizFlex = true;
							} catch (e) {}
						}
					}
					if (isHorizFlex) {
						for (var si0 = 0; si0 < pEl.childNodes.length; si0++) {
							var sn0 = pEl.childNodes[si0];
							if (sn0 === sel || sn0.nodeType !== 1) continue;
							if (sn0.hidden || (sn0.hasAttribute && sn0.hasAttribute('hidden'))) continue;
							if (sn0.tagName === 'INPUT' && String(sn0.type || (sn0.getAttribute && sn0.getAttribute('type')) || '').toLowerCase() === 'hidden') continue;
							if (/^(INPUT|BUTTON|SELECT|LABEL)$/.test(sn0.tagName) || (sn0.classList && sn0.classList.contains('zora-cselect-wrap'))) { hasCtrlSib = true; break; }
						}
					}
				}
				isBlock = !(inInline || hasCtrlSib);
			} else if (sel.parentElement) {
				var par = sel.parentElement, hasSib = false;
				var inField = !!(par.classList.contains('cbi-value-field') || par.classList.contains('zora-field') || par.classList.contains('zora-inline-form') || par.tagName === 'TD' || par.classList.contains('td'));
				for (var si = 0; si < par.childNodes.length; si++) {
					var sn = par.childNodes[si];
					if (sn !== sel && ((sn.nodeType === 3 && sn.nodeValue && sn.nodeValue.trim()) || (sn.nodeType === 1 && /^(LABEL|INPUT|SPAN|BUTTON|SELECT)$/.test(sn.tagName)))) { hasSib = true; break; }
				}
				isBlock = inField && !hasSib;
			}
		}

		var wrap = mkEl('span', 'zora-cselect-wrap' + (isBlock ? ' is-block' : '') + (isAutoInline ? ' is-auto-inline' : '') + (isCbi ? ' is-cbi' : ''));
		var trigger = mkEl('button', isPill ? 'micro-pill zora-cselect-trigger is-pill' : 'zora-cselect-trigger is-form', { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' });
		if (!isPill && !isBlock && sel.style && sel.style.minWidth) {
			if (isAutoInline) wrap.style.minWidth = sel.style.minWidth;
			trigger.style.minWidth = sel.style.minWidth;
		}
		if (sel.classList.contains('zora-log-select')) wrap.classList.add('is-log-select');
		if (sel.classList.contains('zora-dp-group')) wrap.classList.add('is-dp-group');
		if (sel.classList.contains('zora-sch-act-sel')) wrap.classList.add('is-sch-act-sel');
		if (sel.id) {
			try {
				var assocLbl = document.querySelector('label[for="' + sel.id.replace(/"/g, '\"') + '"]');
				if (assocLbl) { if (!assocLbl.id) assocLbl.id = 'zora-lbl-' + sel.id; trigger.setAttribute('aria-labelledby', assocLbl.id); }
			} catch (e) {}
		}
		var lblSpan = mkEl('span', 'zora-cselect-lbl');
		trigger.appendChild(lblSpan);
		trigger.appendChild(mkEl('span', 'zora-cselect-chevron', { 'aria-hidden': 'true', html: CHEVRON_SVG }));

		sel.parentNode.insertBefore(wrap, sel); wrap.appendChild(trigger); wrap.appendChild(sel);
		sel.classList.add('zora-native-select-hidden'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');

		var syncTrigger = function() {
			var opts = sel.options, idx = getNative(sel, 'selectedIndex'), opt = (idx >= 0 && idx < opts.length) ? opts[idx] : null;
			if (!opt && opts.length) {
				var curVal = getNative(sel, 'value');
				for (var i = 0; i < opts.length; i++) if (opts[i].value === curVal) { opt = opts[i]; break; }
				if (!opt) opt = opts[0];
			}
			var txt = opt ? String(opt.textContent || opt.label || opt.value || '').trim() : '';
			if (lblSpan.textContent !== txt) lblSpan.textContent = txt;
			var aLbl = sel.getAttribute('aria-label');
			var ttl = (sel.getAttribute('title') || sel.getAttribute('data-zora-tip') || '').trim();
			if (aLbl && trigger.getAttribute('aria-label') !== aLbl) trigger.setAttribute('aria-label', aLbl);
			if (ttl) {
				if (trigger.getAttribute('data-zora-tip') !== ttl) trigger.setAttribute('data-zora-tip', ttl);
				if (trigger.hasAttribute('title')) trigger.removeAttribute('title');
			} else if (trigger.hasAttribute('data-zora-tip')) {
				trigger.removeAttribute('data-zora-tip');
			}
			var isDis = !!getNative(sel, 'disabled');
			if (trigger.disabled !== isDis) trigger.disabled = isDis;
			var isHid = sel.classList.contains('is-hidden');
			if (wrap.classList.contains('is-hidden') !== isHid) wrap.classList.toggle('is-hidden', isHid);
			if ((isDis || isHid) && openState && openState.sel === sel) closeOpenMenu(false);
		};

		['value', 'selectedIndex', 'disabled'].forEach(function(prop) {
			var d = descs[prop];
			if (d && d.get && d.set) {
				try { Object.defineProperty(sel, prop, { configurable: true, get: function() { return d.get.call(this); }, set: function(v) { d.set.call(this, v); syncTrigger(); } }); } catch (e) {}
			}
		});
		sel.addEventListener('change', syncTrigger);
		if (typeof MutationObserver === 'function')
			new MutationObserver(syncTrigger).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'disabled', 'label', 'selected', 'aria-label', 'title', 'data-zora-tip'] });
		trigger.addEventListener('click', function(ev) { ev.preventDefault(); ev.stopPropagation(); openMenuFor(sel, trigger, isPill, syncTrigger); });
		trigger.addEventListener('keydown', function(ev) {
			if (!ev.defaultPrevented && !(openState && openState.sel === sel) && /^(ArrowDown|ArrowUp|Enter| )$/.test(ev.key)) {
				ev.preventDefault(); openMenuFor(sel, trigger, isPill, syncTrigger);
			}
		});
		sel._zoraCSelect = { wrap: wrap, trigger: trigger, sync: syncTrigger };
		syncTrigger();
	}

	function enhanceSelectsIn(root) {
		var scope = (root && root.querySelectorAll) ? root : document;
		if (scope.nodeType === 1 && scope.tagName === 'SELECT' && scope.matches && scope.matches(SELECT_SELECTOR)) { enhanceSelect(scope); return; }
		var list = scope.querySelectorAll(SELECT_SELECTOR);
		for (var i = 0; i < list.length; i++) enhanceSelect(list[i]);
	}
	_zoraEnhanceSelects = enhanceSelectsIn;
	if (window.ZoraShell) window.ZoraShell.enhanceSelects = enhanceSelectsIn;

	document.addEventListener('keydown', function(ev) {
		if (!openState) return;
		if (!openState.sel.isConnected) { closeOpenMenu(false); return; }
		var inSearch = !!(openState.searchInput && ev.target === openState.searchInput);
		if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); moveFocus(ev.key === 'ArrowDown' ? 1 : -1); }
		else if ((ev.key === 'Home' || ev.key === 'End') && !inSearch) {
			ev.preventDefault(); var vis = getVisibleEnabled();
			if (vis.length) setFocusedOption(Number(vis[ev.key === 'Home' ? 0 : vis.length - 1].getAttribute('data-idx')), true);
		} else if (ev.key === 'Enter' || (ev.key === ' ' && !inSearch)) {
			ev.preventDefault(); ev.stopPropagation(); if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
			if (openState.focusedIdx >= 0) commitSelection(openState.sel, openState.focusedIdx, openState.syncTrigger);
		} else if (ev.key === 'Escape') {
			ev.preventDefault(); ev.stopPropagation();
			if (inSearch && openState.searchInput.value) { openState.searchInput.value = ''; openState.searchInput.dispatchEvent(new Event('input')); }
			else closeOpenMenu(true);
		} else if (ev.key === 'Tab') closeOpenMenu(true);
	}, true);

	document.addEventListener('pointerdown', function(ev) { if (openState && !openState.menu.contains(ev.target) && !openState.trigger.contains(ev.target)) closeOpenMenu(false); }, true);
	window.addEventListener('resize', function() { if (openState) closeOpenMenu(false); }, { passive: true });
	document.addEventListener('scroll', function(ev) { if (openState && !(ev.target && openState.menu.contains(ev.target))) closeOpenMenu(false); }, { capture: true, passive: true });
	window.addEventListener('zora:overlays-close', function() { if (openState) closeOpenMenu(false); });
	window.addEventListener('zora:lang-changed', function() {
		requestAnimationFrame(function() {
			document.querySelectorAll(SELECT_SELECTOR).forEach(function(s) { if (s._zoraCSelect) s._zoraCSelect.sync(); else enhanceSelect(s); });
		});
	});
	enhanceSelectsIn(document);
	requestAnimationFrame(function() { enhanceSelectsIn(document); });

	if (typeof MutationObserver === 'function' && document.body) {
		var SKIP_SEL = '.active-clients-list, .zora-flow-list, .zora-chart-wrap, .zora-timeline, .zora-pm-wrap, #zora-toast-stack, #zora-tooltip';
		var pendingSelNodes = [], selRaf = 0;
		var flushSelQueue = function() {
			selRaf = 0; var batch = pendingSelNodes; pendingSelNodes = [];
			for (var i = 0; i < batch.length; i++) {
				var node = batch[i];
				if (!node || !node.isConnected) continue;
				if (node.tagName === 'SELECT') { if (node.matches && node.matches(SELECT_SELECTOR)) enhanceSelect(node); }
				else enhanceSelectsIn(node);
			}
		};
		new MutationObserver(function(mutations) {
			for (var i = 0; i < mutations.length; i++) {
				var mt = mutations[i].target;
				if (mt && mt.nodeType === 1 && (mt.tagName === 'SVG' || mt.tagName === 'G' || (mt.closest && mt.closest(SKIP_SEL)))) continue;
				for (var j = 0, added = mutations[i].addedNodes; added && j < added.length; j++) {
					var n = added[j];
					if (!n || n.nodeType !== 1 || n.tagName === 'SVG' || n.tagName === 'CANVAS' ||
						n.classList.contains('zora-cselect-wrap') || n.classList.contains('zora-cselect-menu') || n.classList.contains('seg-thumb')) continue;
					if (n.tagName === 'SELECT' || (n.firstElementChild && n.querySelectorAll)) pendingSelNodes.push(n);
				}
			}
			if (pendingSelNodes.length && !selRaf) selRaf = requestAnimationFrame(flushSelQueue);
		}).observe(document.body, { childList: true, subtree: true });
	}
	return enhanceSelectsIn;
}

function initCbiDropdownSearch() {
	if (window.__zoraCbiDdSearchInit) return;
	window.__zoraCbiDdSearchInit = true;

	function getRealItems(ul) {
		var out = [];
		for (var i = 0; i < ul.children.length; i++) {
			var li = ul.children[i];
			if (li.tagName === 'LI' && !li.classList.contains('zora-dd-search-item') && !li.classList.contains('zora-dd-empty-item') && !li.hasAttribute('unselectable') && !li.querySelector('input.create-item-input')) out.push(li);
		}
		return out;
	}
	function cleanupDropdown(dd) {
		var ul = dd.querySelector(':scope > ul.dropdown');
		if (!ul) return;
		['zora-dd-search-item', 'zora-dd-empty-item'].forEach(function(cls) { var el = ul.querySelector(':scope > li.' + cls); if (el && el.parentNode) el.parentNode.removeChild(el); });
		ul.querySelectorAll(':scope > li.zora-dd-filtered-out').forEach(function(li) { li.classList.remove('zora-dd-filtered-out'); });
	}
	function attachDropdown(dd) {
		if (!dd || dd.nodeType !== 1 || !dd.classList.contains('cbi-dropdown') || (dd.closest && dd.closest('.oc'))) return;
		if (!dd.hasAttribute('open')) { cleanupDropdown(dd); return; }
		var ul = dd.querySelector(':scope > ul.dropdown');
		if (!ul || ul.querySelector(':scope > li.zora-dd-search-item')) return;
		var items = getRealItems(ul);
		// Guard against LuCI ui.js computing tiny/0px maxHeight inside nested scroll parents
		requestAnimationFrame(function() {
			requestAnimationFrame(function() {
				if (!dd.hasAttribute('open')) return;
				var mh = parseFloat(ul.style.maxHeight);
				if (!isNaN(mh) && mh < 48) {
					var vh = window.innerHeight || document.documentElement.clientHeight || 768;
					var sb = vh - dd.getBoundingClientRect().bottom - 16;
					ul.style.maxHeight = Math.round(Math.max(140, Math.min(310, sb > 140 ? sb : 180))) + 'px';
				}
			});
		});
		if (items.length < 8) return;

		var sRow = makeSearchRow('li', 'zora-dd-search-item', 'zora-dd-search-input', items.length);
		sRow.wrap.setAttribute('unselectable', '');
		var eLi = mkEl('li', 'zora-dd-empty-item', { unselectable: '', hidden: true, text: Ltxt('无匹配选项', 'No matching options') });
		['mousedown', 'pointerdown', 'click'].forEach(function(evName) { sRow.wrap.addEventListener(evName, function(ev) { ev.stopPropagation(); }); });

		var activeIdx = -1;
		var getSel = function() {
			return items.filter(function(li) { return !li.classList.contains('zora-dd-filtered-out') && !li.hasAttribute('unselectable') && !li.hasAttribute('placeholder') && !li.hasAttribute('disabled'); });
		};
		var setActive = function(nextIdx, scroll) {
			var vis = getSel();
			items.forEach(function(li) { li.classList.remove('is-kbd-active'); });
			if (!vis.length) { activeIdx = -1; return; }
			activeIdx = nextIdx < 0 ? (vis.length - 1) : (nextIdx >= vis.length ? 0 : nextIdx);
			vis[activeIdx].classList.add('is-kbd-active');
			if (scroll && vis[activeIdx].scrollIntoView) { try { vis[activeIdx].scrollIntoView({ block: 'nearest' }); } catch (e) {} }
		};
		var runFilter = function() {
			var q = String(sRow.input.value || '').trim().toLowerCase(), tokens = q ? q.split(/\s+/).filter(Boolean) : [], shown = 0;
			for (var i = 0; i < items.length; i++) {
				var li = items[i], key = li._zoraDdKey || (li._zoraDdKey = ((li.textContent || '') + ' ' + (li.getAttribute('data-value') || '')).toLowerCase());
				var ok = matchTokens(key, tokens);
				li.classList.toggle('zora-dd-filtered-out', !ok);
				if (ok) shown++;
			}
			sRow.clear.hidden = !q; sRow.count.textContent = q ? (shown + '/' + items.length) : String(items.length);
			eLi.hidden = shown > 0; setActive(shown > 0 ? 0 : -1, false);
		};
		sRow.input.addEventListener('input', runFilter);
		sRow.input.addEventListener('keydown', function(ev) {
			if (ev.key === 'Escape') { if (sRow.input.value) { ev.preventDefault(); ev.stopPropagation(); sRow.input.value = ''; runFilter(); } return; }
			var handled = true;
			if (ev.key === 'ArrowDown') setActive(activeIdx + 1, true);
			else if (ev.key === 'ArrowUp') setActive(activeIdx - 1, true);
			else if (ev.key === 'Home') setActive(0, true);
			else if (ev.key === 'End') setActive(getSel().length - 1, true);
			else if (ev.key === 'Enter') { var vis = getSel(), pick = (activeIdx >= 0 && vis[activeIdx]) ? vis[activeIdx] : vis[0]; if (pick) pick.click(); }
			else handled = false;
			if (handled) ev.preventDefault();
			ev.stopPropagation();
		});
		sRow.clear.addEventListener('click', function(ev) { ev.preventDefault(); ev.stopPropagation(); sRow.input.value = ''; runFilter(); try { sRow.input.focus({ preventScroll: true }); } catch (e) {} });
		ul.insertBefore(sRow.wrap, ul.firstChild); ul.appendChild(eLi);
		if (window.matchMedia && window.matchMedia('(pointer: fine)').matches)
			requestAnimationFrame(function() { if (dd.hasAttribute('open')) { try { sRow.input.focus({ preventScroll: true }); } catch (e) {} } });
	}
	if (typeof MutationObserver === 'function' && document.body) {
		new MutationObserver(function(mutations) {
			for (var i = 0; i < mutations.length; i++) if (mutations[i].target && mutations[i].target.nodeType === 1 && mutations[i].target.classList.contains('cbi-dropdown')) attachDropdown(mutations[i].target);
		}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
	}
}

function buildOverlayMarkup(ver, hasCore) {
	var segBtns = function(attr, items) {
		return '<div class="seg-control">' + items.map(function(it) { return '<button type="button" class="seg-btn" ' + attr + '="' + it[0] + '">' + escHtml(it[1]) + '</button>'; }).join('') + '</div>';
	};
	var grp = function(id, lbl, body) { return '<div><div id="' + id + '" class="zora-sec-label" style="margin-bottom:6px;">' + escHtml(lbl) + '</div>' + body + '</div>'; };
	var coreControls = hasCore
		? (grp('zora-studio-lbl-poll', T('studio.poll_interval'), segBtns('data-zora-set-poll', [['1', '1s'], ['2', '2s'], ['5', '5s'], ['10', '10s']])) +
			grp('zora-studio-lbl-slow-poll', T('studio.slow_poll_interval'), segBtns('data-zora-set-slow-poll', [['5', '5s'], ['15', '15s'], ['30', '30s']])) +
			'<div class="switch-row"><div class="switch-info"><span class="switch-title" id="zora-studio-lbl-bento-title">' + escHtml(Ltxt('首页布局', 'Home Layout')) + '</span><span class="switch-desc" id="zora-studio-lbl-bento-desc">' + escHtml(Ltxt('重置所有卡片列宽、行高与显隐状态', 'Reset card widths, heights, and visibility')) + '</span></div>' +
			'<button type="button" class="btn-ghost is-danger-txt" id="zora-studio-reset-bento">' + escHtml(T('studio.reset_layout')) + '</button></div>')
		: '';
	return '<div class="zora-tooltip" id="zora-tooltip" role="tooltip"></div><div class="glass-scrim" id="zora-scrim"></div>' +
		'<div class="cmd-palette glass-overlay-panel" id="zora-cmd-palette" hidden role="dialog" aria-modal="true" aria-label="Command Palette"><div class="cmd-input-row">' +
		'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" style="color:var(--accent)"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
		'<input type="text" class="cmd-input" id="zora-cmd-input" placeholder="' + escHtml(T('cmd.placeholder')) + '" autocomplete="off">' +
		'<button type="button" class="kbd-chip cmd-close-btn" id="zora-cmd-close" aria-label="' + escHtml(T('cmd.close')) + '">' + escHtml(T('cmd.close')) + '</button>' +
		'</div><div class="cmd-results" id="zora-cmd-results"></div></div>' +
		'<div class="glass-modal zora-menu-drawer glass-overlay-panel" id="zora-menu-drawer" role="dialog" aria-modal="true" aria-label="' + escHtml(T('cmd.menu_title')) + '">' +
		'<div class="sheet-grabber" aria-hidden="true"></div><div class="zora-menu-drawer-head"><div>' +
		'<div class="zora-menu-drawer-title" id="zora-menu-drawer-title">' + escHtml(T('cmd.menu_title')) + '</div>' +
		'<div class="zora-menu-drawer-sub" id="zora-menu-drawer-sub">' + escHtml(T('cmd.menu_sub')) + '</div></div>' +
		'<button type="button" class="btn-ghost is-sm" id="zora-menu-close">' + escHtml(T('common.close')) + '</button></div>' +
		'<div class="zora-menu-search-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" style="color:var(--ink-muted);flex-shrink:0;"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
		'<input type="text" id="zora-menu-filter" class="zora-menu-filter-input" placeholder="' + escHtml(T('cmd.menu_filter')) + '" autocomplete="off"></div>' +
		'<div class="zora-menu-cat-pills" id="zora-menu-cats"></div><div class="zora-menu-grid" id="zora-menu-grid"></div><div class="zora-menu-drawer-foot" id="zora-menu-foot"></div></div>' +
		'<div class="glass-modal glass-overlay-panel" id="zora-studio-modal" role="dialog" aria-modal="true" aria-label="Zora Appearance and Theme Fallback"><div class="sheet-grabber" aria-hidden="true"></div>' +
		'<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px;"><div>' +
		'<div id="zora-studio-title" class="zora-overlay-title">' + escHtml(T('studio.appearance_title')) + '</div>' +
		'<div id="zora-studio-sub" class="zora-overlay-sub">Zora v' + escHtml(ver) + ' · ' + escHtml(Ltxt('浅色 / 深色 / 自动', 'Light / Dark / Auto')) + '</div></div>' +
		'<button type="button" class="btn-ghost is-sm" id="zora-studio-close">' + escHtml(T('common.close')) + '</button></div><div style="display:flex;flex-direction:column;gap:14px;">' +
		grp('zora-studio-lbl-theme', T('studio.theme_mode'), segBtns('data-zora-set-pref', [['light', T('nav.theme_light')], ['dark', T('nav.theme_dark')], ['auto', T('nav.theme_auto')]])) +
		grp('zora-studio-lbl-surface', T('surface.label'), segBtns('data-zora-set-surface', [['flat', T('surface.flat')], ['liquid', T('surface.liquid')]])) +
		grp('zora-studio-lbl-wallpaper', T('wallpaper.label'), segBtns('data-zora-set-wallpaper', [['solid', T('wallpaper.solid')], ['bing', T('wallpaper.bing')], ['custom', T('wallpaper.custom')]])) +
		coreControls +
		'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:10px;"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
		'<div class="switch-info"><span class="switch-title" id="zora-studio-lbl-fallback-title">' + escHtml(Ltxt('主题回退', 'Theme Fallback')) + '</span><span class="switch-desc" id="zora-studio-lbl-fallback-desc">' + escHtml(Ltxt('通过 UCI 切回官方默认主题，不触碰 fw4 / dnsmasq', 'Switch back to official theme via UCI without touching fw4 or dnsmasq')) + '</span></div>' +
		'<a class="btn-ghost" id="zora-studio-sys-link" href="' + L.url('admin/system/system') + '">' + escHtml(Ltxt('系统主机名与时区', 'System Hostname & Timezone')) + ' ' + SVG_EXT + '</a></div>' +
		'<div id="zora-escape-buttons" style="display:flex;gap:8px;flex-wrap:wrap;"><button type="button" class="btn-tactile" id="zora-studio-bootstrap-btn" data-escape-theme="/luci-static/bootstrap">' + escHtml(Ltxt('切换回官方默认 Bootstrap', 'Switch to Bootstrap')) + '</button></div></div>' +
		'</div></div><div class="toast-stack" id="zora-toast-stack" aria-live="polite"></div>';
}

function initFrostedWallpaper() {
	if (window.__zoraFrostedInit) return;
	window.__zoraFrostedInit = true;
	var r = document.documentElement;
	if (!r || typeof document.createElement !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
	if (window.matchMedia && !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

	var imgCache = {}, curBlobUrl = '', lastKey = '', reqSeq = 0, resizeTimer = 0, mutTimer = 0;

	var extractUrl = function(raw) {
		var s = String(raw || '').trim();
		if (!s || s === 'none') return '';
		var m = s.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/i);
		return m ? m[1].trim() : '';
	};
	var resolveWallpaperUrl = function(wp) {
		if (wp === 'bing') {
			var b = extractUrl(r.style.getPropertyValue('--zora-bing-url'))
				|| extractUrl(getComputedStyle(r).getPropertyValue('--zora-bing-url'))
				|| extractUrl(getComputedStyle(r).getPropertyValue('--zora-wallpaper-url'));
			return b || '/luci-static/zora/bing-daily.jpg';
		}
		if (wp === 'custom') {
			var c = extractUrl(r.style.getPropertyValue('--zora-custom-wallpaper-url'))
				|| extractUrl(getComputedStyle(r).getPropertyValue('--zora-custom-wallpaper-url'));
			if (!c) { try { c = String(localStorage.getItem('zora_wallpaper_url') || '').trim(); } catch (e) {} }
			return c;
		}
		return '';
	};
	var clearFrosted = function() {
		lastKey = '';
		r.removeAttribute('data-zora-frosted');
		r.style.removeProperty('--zora-frosted-bg');
		if (curBlobUrl) { try { URL.revokeObjectURL(curBlobUrl); } catch (e) {} curBlobUrl = ''; }
	};
	var renderFrosted = function(img, isDark, seq) {
		try {
			var vw = Math.max(320, r.clientWidth || window.innerWidth || 1280);
			var vh = Math.max(240, r.clientHeight || window.innerHeight || 720);
			var scaleOut = Math.min(1, 960 / Math.max(vw, vh));
			var cw = Math.max(240, Math.round(vw * scaleOut));
			var ch = Math.max(160, Math.round(vh * scaleOut));
			var pad = 32;
			var tmp = document.createElement('canvas');
			tmp.width = cw + pad * 2;
			tmp.height = ch + pad * 2;
			var tctx = tmp.getContext('2d');
			if (!tctx) return;

			var iw = img.naturalWidth || img.width || 1, ih = img.naturalHeight || img.height || 1;
			var sc = Math.max(cw / iw, ch / ih);
			var dw = iw * sc, dh = ih * sc;
			var dx = pad + (cw - dw) / 2, dy = pad + (ch - dh) / 2;
			tctx.drawImage(img, dx, dy, dw, dh);
			/* Clamp outer 1px borders into pad margin so Gaussian blur has zero dark/transparent edge vignette */
			tctx.drawImage(tmp, pad, pad, cw, 1, pad, 0, cw, pad);
			tctx.drawImage(tmp, pad, pad + ch - 1, cw, 1, pad, pad + ch, cw, pad);
			tctx.drawImage(tmp, pad, 0, 1, tmp.height, 0, 0, pad, tmp.height);
			tctx.drawImage(tmp, pad + cw - 1, 0, 1, tmp.height, pad + cw, 0, pad, tmp.height);

			var grad = tctx.createLinearGradient(0, pad, 0, pad + ch);
			if (isDark) {
				grad.addColorStop(0, 'rgba(12, 12, 12, 0.32)');
				grad.addColorStop(0.55, 'rgba(12, 12, 12, 0.40)');
				grad.addColorStop(1, 'rgba(10, 10, 10, 0.46)');
			} else {
				grad.addColorStop(0, 'rgba(250, 250, 250, 0.20)');
				grad.addColorStop(0.55, 'rgba(250, 250, 250, 0.28)');
				grad.addColorStop(1, 'rgba(248, 248, 248, 0.32)');
			}
			tctx.fillStyle = grad;
			tctx.fillRect(0, 0, tmp.width, tmp.height);

			var out = document.createElement('canvas');
			out.width = cw;
			out.height = ch;
			var octx = out.getContext('2d');
			if (!octx) return;
			var blurR = Math.max(6, Math.round(20 * scaleOut));
			octx.filter = 'blur(' + blurR + 'px) saturate(' + (isDark ? '1.65' : '1.7') + ')';
			octx.drawImage(tmp, -pad, -pad);

			var applyUrl = function(url) {
				if (seq !== reqSeq) { if (url.indexOf('blob:') === 0) { try { URL.revokeObjectURL(url); } catch (e) {} } return; }
				var oldUrl = curBlobUrl;
				curBlobUrl = url.indexOf('blob:') === 0 ? url : '';
				r.style.setProperty('--zora-frosted-bg', 'url("' + url + '")');
				r.setAttribute('data-zora-frosted', '1');
				if (oldUrl && oldUrl !== curBlobUrl) { setTimeout(function() { try { URL.revokeObjectURL(oldUrl); } catch (e) {} }, 250); }
			};
			if (typeof out.toBlob === 'function') {
				out.toBlob(function(blob) {
					if (!blob) { clearFrosted(); return; }
					applyUrl(URL.createObjectURL(blob));
				}, 'image/jpeg', 0.90);
			} else {
				applyUrl(out.toDataURL('image/jpeg', 0.90));
			}
		} catch (e) {
			clearFrosted();
		}
	};
	var update = function() {
		var wp = r.getAttribute('data-zora-wallpaper') || 'solid';
		if (wp !== 'bing' && wp !== 'custom') { clearFrosted(); return; }
		var src = resolveWallpaperUrl(wp);
		if (!src) { clearFrosted(); return; }
		var isDark = r.getAttribute('data-zora-mode') === 'dark' || r.getAttribute('data-darkmode') === 'true';
		var vw = Math.round((r.clientWidth || window.innerWidth || 1280) / 32);
		var vh = Math.round((r.clientHeight || window.innerHeight || 720) / 32);
		var key = wp + '|' + (isDark ? 'd' : 'l') + '|' + src + '|' + vw + 'x' + vh;
		if (key === lastKey) return;
		lastKey = key;
		var seq = ++reqSeq;
		var cached = imgCache[src];
		if (cached && cached.complete && cached.naturalWidth > 0) {
			renderFrosted(cached, isDark, seq);
			return;
		}
		var img = new Image();
		if (/^https?:\/\//i.test(src) && src.indexOf(window.location.origin) !== 0) img.crossOrigin = 'anonymous';
		img.onload = function() {
			imgCache[src] = img;
			if (seq !== reqSeq) return;
			renderFrosted(img, isDark, seq);
		};
		img.onerror = function() { if (seq === reqSeq) clearFrosted(); };
		img.src = src;
	};

	update();
	window.addEventListener('zora:wallpaper-changed', update);
	window.addEventListener('zora:theme-changed', update);
	window.addEventListener('resize', function() {
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(update, 180);
	}, { passive: true });
	if (typeof MutationObserver === 'function') {
		new MutationObserver(function() {
			clearTimeout(mutTimer);
			mutTimer = setTimeout(update, 30);
		}).observe(r, { attributes: true, attributeFilter: ['data-zora-wallpaper', 'data-zora-surface', 'data-zora-mode', 'data-darkmode', 'style'] });
	}
}

function bindSmoothDetails() {
	if (window.__zoraSmoothDetailsInit) return;
	window.__zoraSmoothDetailsInit = true;
	var DET_SEL = 'details.zora-fold, details.zora-qos-fold, details.zora-ts-app, details.zora-ts-app-dev, details.zora-ts-fold, details.zora-ep-ref, details.zora-wdg-dep-det, details.zora-pal-custom-panel, details.zora-mod-perms-fold, details.zora-insp-id-fold, details.zora-cat-legacy-details, details.zora-storage-details';
	var EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
	var cancelAnims = function(d) {
		if (d._zoraAnim) {
			try { d._zoraAnim.onfinish = null; d._zoraAnim.oncancel = null; d._zoraAnim.cancel(); } catch (e) {}
			d._zoraAnim = null;
		}
		if (d._zoraBodyAnims) {
			for (var i = 0; i < d._zoraBodyAnims.length; i++) {
				try { d._zoraBodyAnims[i].cancel(); } catch (e) {}
			}
			d._zoraBodyAnims = null;
		}
	};
	document.addEventListener('click', function(ev) {
		if (!ev || ev.defaultPrevented) return;
		var t = ev.target;
		if (t && t.nodeType === 3) t = t.parentElement;
		if (!t || !t.closest) return;
		var sum = t.closest('summary');
		if (!sum) return;
		var det = sum.parentElement;
		if (!det || det.tagName !== 'DETAILS' || !det.matches || !det.matches(DET_SEL)) return;
		var inter = t.closest('button, a, input, select, textarea, label, [data-fold-ignore]');
		if (inter && sum.contains(inter) && inter !== sum) return;
		if ((window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) || typeof det.animate !== 'function') return;

		ev.preventDefault();
		var wantsOpen = !det.open || det._zoraDetState === 'closing';
		var startH = (det.getBoundingClientRect && det.getBoundingClientRect().height) || det.offsetHeight || 0;
		var seq = (det._zoraAnimSeq = (det._zoraAnimSeq || 0) + 1);
		cancelAnims(det);

		var bodyEls = [];
		for (var ci = 0; ci < det.children.length; ci++) {
			if (det.children[ci] !== sum) bodyEls.push(det.children[ci]);
		}

		if (wantsOpen) {
			det.classList.remove('is-closing');
			det._zoraDetState = 'opening';
			det.open = true;
			var endH = (det.getBoundingClientRect && det.getBoundingClientRect().height) || det.offsetHeight || 0;
			if (endH <= startH) {
				det._zoraDetState = '';
				det.style.overflow = '';
				if (_zoraSyncScrollFades) _zoraSyncScrollFades(det.parentElement || document);
				return;
			}
			det.style.overflow = 'hidden';
			try {
				var openAnim = det.animate(
					[{ height: startH + 'px' }, { height: endH + 'px' }],
					{ duration: 320, easing: EASE }
				);
				det._zoraAnim = openAnim;
				var openBodies = [];
				for (var oi = 0; oi < bodyEls.length; oi++) {
					try {
						openBodies.push(bodyEls[oi].animate(
							[{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'translateY(0)' }],
							{ duration: 260, easing: EASE }
						));
					} catch (e) {}
				}
				det._zoraBodyAnims = openBodies;
				var doneOpen = function() {
					if (det._zoraAnimSeq !== seq) return;
					det._zoraAnim = null;
					det._zoraBodyAnims = null;
					det._zoraDetState = '';
					det.style.overflow = '';
					if (_zoraSyncScrollFades) _zoraSyncScrollFades(det.parentElement || document);
				};
				openAnim.onfinish = doneOpen;
				openAnim.oncancel = doneOpen;
			} catch (e) {
				det._zoraDetState = '';
				det.style.overflow = '';
			}
		} else {
			det.classList.add('is-closing');
			det._zoraDetState = 'closing';
			var cs = window.getComputedStyle ? window.getComputedStyle(det) : null;
			var padV = cs ? ((parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)) : 0;
			var bdrV = cs ? ((parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)) : 0;
			var sumH = (sum.getBoundingClientRect && sum.getBoundingClientRect().height) || sum.offsetHeight || 0;
			var sumCs = window.getComputedStyle ? window.getComputedStyle(sum) : null;
			/* Include summary vertical margins so WAAPI never undershoots closed height when overflow: hidden traps margin */
			var sumMarV = sumCs ? ((parseFloat(sumCs.marginTop) || 0) + (parseFloat(sumCs.marginBottom) || 0)) : 0;
			var closeH = sumH + sumMarV + padV + bdrV;
			if (startH <= closeH) {
				det.open = false;
				det.classList.remove('is-closing');
				det._zoraDetState = '';
				det.style.overflow = '';
				if (_zoraSyncScrollFades) _zoraSyncScrollFades(det.parentElement || document);
				return;
			}
			det.style.overflow = 'hidden';
			try {
				var closeAnim = det.animate(
					[{ height: startH + 'px' }, { height: closeH + 'px' }],
					{ duration: 290, easing: EASE, fill: 'forwards' }
				);
				det._zoraAnim = closeAnim;
				var closeBodies = [];
				for (var bi = 0; bi < bodyEls.length; bi++) {
					try {
						/* Fade out over ~210ms (offset 0.72 of 290ms) and hold at 0 via fill: 'forwards' until det.open = false, then cancel synchronously */
						closeBodies.push(bodyEls[bi].animate(
							[
								{ opacity: 1, transform: 'translateY(0)', offset: 0 },
								{ opacity: 0, transform: 'translateY(-3px)', offset: 0.72 },
								{ opacity: 0, transform: 'translateY(-3px)', offset: 1 }
							],
							{ duration: 290, easing: EASE, fill: 'forwards' }
						));
					} catch (e) {}
				}
				det._zoraBodyAnims = closeBodies;
				closeAnim.onfinish = function() {
					if (det._zoraAnimSeq !== seq) return;
					det._zoraDetState = '';
					det.open = false;
					det.classList.remove('is-closing');
					det.style.overflow = '';
					cancelAnims(det);
					if (_zoraSyncScrollFades) _zoraSyncScrollFades(det.parentElement || document);
				};
				closeAnim.oncancel = function() {
					if (det._zoraAnimSeq !== seq) return;
					det._zoraAnim = null;
					det._zoraBodyAnims = null;
					det._zoraDetState = '';
					det.classList.remove('is-closing');
					det.style.overflow = '';
				};
			} catch (e) {
				det.open = false;
				det.classList.remove('is-closing');
				det._zoraDetState = '';
				det.style.overflow = '';
			}
		}
	});
}

return baseclass.extend({
	__init__: function() {
		this.routes = []; this.categories = []; this.logoutNode = null; this.menuCatFilter = 'all';
		this.cmdFiltered = []; this.cmdSel = 0; this._cmdProviders = {}; this.tipTimer = 0; this.tipWarmTimer = 0; this.tipIsWarm = false; this._tipTarget = null; this._tipGlobalBound = false;
		this.openCatEl = null; this._cmdHideTimer = 0; this.zoraVersion = '4.6.2'; this.updateInfo = null;
		this._updPollTimer = 0; this._updApplying = false; this._updLastStatus = null; this._updTargetVer = '';
		this._updChecking = false; this._autoUpdScheduled = false; this._langSwitching = false;

		var syncVis = function() { if (document.documentElement) document.documentElement.classList.toggle('zora-page-hidden', !!document.hidden); };
		syncVis();
		if (!window.__zoraVisInit) { window.__zoraVisInit = true; document.addEventListener('visibilitychange', syncVis); }

		this._supports1s = false;
		this.bindTopbar(); this.mountOverlays(); this.mountDock(); this.syncShellLocale(); this.bindGlobalShortcuts();
		initAutoHideScrollbars(); initSegSlider(); initZoraSelects(); initCbiDropdownSearch(); bindSmoothDetails();
		if (hasZoraCore()) {
			this.scheduleAutoUpdateCheck();
			if (typeof zrpc.callCapabilities === 'function') {
				var self = this;
				zrpc.safeCall(zrpc.callCapabilities()).then(function(caps) {
					if (!caps || typeof caps !== 'object' || !Object.keys(caps).length) return;
					var ok = caps.supports_1s_sampling === true;
					if (typeof zrpc.setLive1sSupport === 'function') zrpc.setLive1sSupport(ok);
					self._supports1s = ok;
					self.applyLive1sSupportUI(ok);
				});
			}
		}
		var self = this;
		ui.menu.load().then(function(tree) { self.render(tree); }).catch(function() {});
	},

	hasZoraCore: hasZoraCore,
	confirm: function(opts) { return this.openConfirm(opts); },
	navigateZoraTab: function(tab) { this.navigateZoraSubView(tab); },
	syncSegControls: function(instant) { _zoraSyncAllSegs(instant); },
	syncScrollFades: function(root) { _zoraSyncScrollFades(root); },
	enhanceSelects: function(root) { _zoraEnhanceSelects(root); },
	renderMarkdown: renderMarkdown,
	patchHtmlAnchored: function(box, htmlOrBuilder, scrollSelectors) {
		if (!box) return;
		var savedTop = box.scrollTop || 0, savedNested = [];
		if (Array.isArray(scrollSelectors) && typeof box.querySelector === 'function') {
			for (var i = 0; i < scrollSelectors.length; i++) {
				var el = box.querySelector(scrollSelectors[i]);
				if (el) savedNested.push([scrollSelectors[i], el.scrollTop || 0, el.scrollLeft || 0]);
			}
		}
		var nextHtml = (typeof htmlOrBuilder === 'function') ? htmlOrBuilder() : String(htmlOrBuilder || '');
		// iOS Safari lacks CSS overflow-anchor; lock height across innerHTML swap and compensate above-viewport height deltas.
		var canAnchor = typeof window !== 'undefined' && typeof box.getBoundingClientRect === 'function';
		var prevScrollY = canAnchor ? (window.scrollY || window.pageYOffset || 0) : 0;
		var prevH = canAnchor ? (box.offsetHeight || 0) : 0;
		var rectBottom = (canAnchor && prevH > 0) ? box.getBoundingClientRect().bottom : 0;
		var isAbove = canAnchor && prevScrollY > 0 && prevH > 0 && rectBottom <= 0;
		var prevMinH = (prevH > 0 && box.style) ? box.style.minHeight : '';
		if (prevH > 0 && box.style) box.style.minHeight = prevH + 'px';
		box.innerHTML = nextHtml;
		if (savedTop > 0) box.scrollTop = savedTop;
		for (var j = 0; j < savedNested.length; j++) {
			var target = typeof box.querySelector === 'function' ? box.querySelector(savedNested[j][0]) : null;
			if (target) {
				if (savedNested[j][1] > 0) target.scrollTop = savedNested[j][1];
				if (savedNested[j][2] > 0) target.scrollLeft = savedNested[j][2];
			}
		}
		if (prevH > 0 && box.style) box.style.minHeight = prevMinH;
		if (canAnchor) {
			var newH = box.offsetHeight || 0;
			if (isAbove && newH > 0 && newH !== prevH) {
				if (typeof window.scrollBy === 'function') window.scrollBy(0, newH - prevH);
			} else if (prevScrollY > 0 && (window.scrollY || window.pageYOffset || 0) < prevScrollY - 2 && newH >= prevH - 4) {
				if (typeof window.scrollTo === 'function') window.scrollTo(window.scrollX || 0, prevScrollY);
			}
		}
	},

	currentPathKey: function() {
		var p = Array.isArray(L.env.requestpath) ? L.env.requestpath.join('/') : '';
		return (!p && Array.isArray(L.env.dispatchpath)) ? L.env.dispatchpath.join('/') : p;
	},
	isZoraRoute: function(pathKey) {
		var k = pathKey || this.currentPathKey();
		if (k === 'admin/zora' || k.indexOf('admin/zora/') === 0 || !!byId('zora-surface-settings')) return true;
		return hasZoraCore() && (k === 'admin' || k === '');
	},
	currentZoraTab: function() {
		var h = (window.location.hash || '').replace(/^#/, '').toLowerCase();
		if (h === 'edit') return 'edit';
		if (h === 'settings' || h.indexOf('settings:') === 0) return 'settings';
		var s = byId('zora-surface-settings');
		return (s && !s.hidden) ? 'settings' : 'dashboard';
	},
	isHiddenRoute: function(path) { return path === 'admin/dashboard' || path.indexOf('admin/dashboard/') === 0; },

	render: function(tree) {
		this._menuTree = tree;
		var node = tree, url = '';
		this.renderModeMenu(tree);
		if (L.env.dispatchpath && L.env.dispatchpath.length >= 3) {
			for (var i = 0; i < 3 && node; i++) {
				node = node.children ? node.children[L.env.dispatchpath[i]] : null;
				url = url + (url ? '/' : '') + L.env.dispatchpath[i];
			}
			if (node) this.renderTabMenu(node, url);
		}
		this.routes = []; this.collectRoutes(tree, '', []); this.extractAdminCategories(tree);
		this.renderTopNav(); this.renderMenuDrawerBody(); this.syncActiveNav();
	},

	extractAdminCategories: function(tree) {
		var self = this; this.categories = []; this.logoutNode = null;
		var adminNode = tree && tree.children ? tree.children.admin : null;
		if (!adminNode) return;
		ui.menu.getChildren(adminNode).forEach(function(child) {
			var catPath = 'admin/' + child.name;
			if (child.name === 'zora' || child.name === 'dashboard' || self.isHiddenRoute(catPath)) return;
			if (child.name === 'logout') { self.logoutNode = { name: 'logout', title: _(child.title || 'Logout'), path: catPath, url: L.url(catPath) }; return; }
			var subItems = self.flattenCategoryItems(child, catPath);
			if (subItems.length > 0 || (child.action && child.action.type))
				self.categories.push({ name: child.name, title: _(child.title || child.name), path: catPath, url: L.url(catPath), items: subItems });
		});
	},

	flattenCategoryItems: function(catNode, catPath) {
		var self = this, list = [];
		ui.menu.getChildren(catNode).forEach(function(item) {
			var itemPath = catPath + '/' + item.name;
			if (self.isHiddenRoute(itemPath)) return;
			var itemTitle = _(item.title || item.name);
			if ((item.action && item.action.type) || ui.menu.getChildren(item).length > 0)
				list.push({ name: item.name, title: itemTitle, path: itemPath, url: L.url(itemPath), search: (itemTitle + ' ' + itemPath).toLowerCase() });
		});
		return list;
	},

	renderTopNav: function() {
		var nav = byId('zora-top-nav');
		if (!nav) return;
		var self = this, pathKey = this.currentPathKey(), isZora = this.isZoraRoute(pathKey);
		var canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
		nav.innerHTML = '';
		if (hasZoraCore()) {
			nav.appendChild(E('a', {
				'class': 'tactile-pill' + (isZora && this.currentZoraTab() !== 'settings' ? ' is-active' : ''),
				'href': L.url('admin/zora'), 'data-zora-nav': 'dashboard',
				'click': function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); self.navigateZoraSubView('dashboard'); } }
			}, T('nav.dashboard')));
		}

		this.categories.forEach(function(cat) {
			var catActive = !isZora && (pathKey === cat.path || pathKey.indexOf(cat.path + '/') === 0);
			if (!cat.items.length) { nav.appendChild(E('a', { 'class': 'tactile-pill' + (catActive ? ' is-active' : ''), 'href': cat.url }, cat.title)); return; }
			var itemWrap = E('div', { 'class': 'zora-nav-item', 'data-nav-cat': cat.name });
			var caretEl = E('span', { 'class': 'zora-nav-caret', 'aria-hidden': 'true' });
			caretEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
			var btn = E('button', { 'type': 'button', 'class': 'tactile-pill zora-nav-cat-btn' + (catActive ? ' is-active' : ''), 'aria-expanded': 'false', 'aria-haspopup': 'true' }, [E('span', {}, cat.title), caretEl]);
			var menu = E('div', { 'class': 'zora-cat-dropdown glass-overlay-panel', 'hidden': 'hidden', 'role': 'menu' });
			cat.items.forEach(function(sub) {
				menu.appendChild(E('a', { 'class': 'zora-cat-link' + ((pathKey === sub.path || pathKey.indexOf(sub.path + '/') === 0) ? ' is-active' : ''), 'href': sub.url, 'role': 'menuitem' }, sub.title));
			});
			var closeTimer = 0;
			var openDropdown = function() {
				clearTimeout(closeTimer);
				if (self.openCatEl && self.openCatEl !== itemWrap) self.closeCatDropdown(self.openCatEl);
				if (menu._zoraHideTimer) { clearTimeout(menu._zoraHideTimer); menu._zoraHideTimer = 0; }
				menu.hidden = false; void menu.offsetWidth;
				menu.classList.add('is-open'); itemWrap.classList.add('is-open');
				btn.setAttribute('aria-expanded', 'true'); self.openCatEl = itemWrap;
			};
			btn.addEventListener('click', function(ev) { ev.stopPropagation(); if (itemWrap.classList.contains('is-open')) self.closeCatDropdown(itemWrap); else openDropdown(); });
			if (canHover) {
				itemWrap.addEventListener('pointerenter', function(ev) { if (!ev.pointerType || ev.pointerType === 'mouse') openDropdown(); });
				itemWrap.addEventListener('pointerleave', function(ev) { if (!ev.pointerType || ev.pointerType === 'mouse') { clearTimeout(closeTimer); closeTimer = setTimeout(function() { self.closeCatDropdown(itemWrap); }, 130); } });
			}
			itemWrap.appendChild(btn); itemWrap.appendChild(menu); nav.appendChild(itemWrap);
		});
		if (this.logoutNode) nav.appendChild(E('a', { 'class': 'tactile-pill zora-nav-logout', 'href': this.logoutNode.url }, T('nav.logout')));
	},

	closeCatDropdown: function(wrap) {
		var target = wrap || this.openCatEl;
		if (!target) return;
		var menu = target.querySelector('.zora-cat-dropdown'), btn = target.querySelector('.zora-nav-cat-btn');
		if (btn) btn.setAttribute('aria-expanded', 'false');
		target.classList.remove('is-open');
		if (menu) {
			if (menu._zoraHideTimer) { clearTimeout(menu._zoraHideTimer); menu._zoraHideTimer = 0; }
			menu.classList.remove('is-open');
			var delay = prefersReducedMotion() ? 0 : 140;
			if (!delay) menu.hidden = true;
			else menu._zoraHideTimer = setTimeout(function() { menu._zoraHideTimer = 0; if (!menu.classList.contains('is-open')) menu.hidden = true; }, delay);
		}
		if (this.openCatEl === target) this.openCatEl = null;
	},

	renderTabMenu: function(tree, url, level) {
		var container = document.querySelector('#tabmenu');
		if (!container) return E([]);
		var ul = E('ul', { 'class': 'tabs' }), activeNode = null, idx = 3 + (level || 0), self = this;
		ui.menu.getChildren(tree).forEach(function(child) {
			if (self.isHiddenRoute(url + '/' + child.name)) return;
			var isActive = (L.env.dispatchpath && L.env.dispatchpath[idx] == child.name);
			ul.appendChild(E('li', { 'class': 'tabmenu-item-' + child.name + (isActive ? ' active' : '') }, [E('a', { 'href': L.url(url, child.name) }, [_(child.title)])]));
			if (isActive) activeNode = child;
		});
		if (!ul.children.length) return E([]);
		container.appendChild(ul); container.style.display = '';
		if (activeNode) this.renderTabMenu(activeNode, url + '/' + activeNode.name, (level || 0) + 1);
		return ul;
	},

	renderModeMenu: function(tree) {
		var ul = document.querySelector('#modemenu');
		if (!ul) return;
		ui.menu.getChildren(tree).forEach(function(child, index) {
			var isActive = (L.env.requestpath && L.env.requestpath.length) ? child.name === L.env.requestpath[0] : index === 0;
			ul.appendChild(E('li', { 'class': isActive ? 'active' : '' }, [E('a', { 'href': L.url(child.name) }, [_(child.title)])]));
		});
		if (ul.children.length > 1) ul.style.display = '';
	},

	collectRoutes: function(node, prefix, trail) {
		if (!node) return;
		var self = this;
		ui.menu.getChildren(node).forEach(function(child) {
			var path = prefix ? (prefix + '/' + child.name) : child.name;
			if (self.isHiddenRoute(path)) return;
			var title = _(child.title || child.name), nextTrail = trail.concat([title]);
			if (child.action && child.action.type)
				self.routes.push({ group: trail[1] || trail[0] || 'LuCI', title: nextTrail.slice(1).join(' / ') || title, path: path, url: L.url(path), search: (nextTrail.join(' ') + ' ' + path).toLowerCase() });
			if (ui.menu.getChildren(child).length > 0) self.collectRoutes(child, path, nextTrail);
		});
	},

	cycleTheme: function() {
		var cur = this.getThemePref(), next = cur === 'auto' ? 'light' : (cur === 'light' ? 'dark' : 'auto');
		this.setThemePref(next);
		this.showToast(next === 'light' ? Ltxt('已切换至浅色模式', 'Switched to Light mode')
			: (next === 'dark' ? Ltxt('已切换至深色模式', 'Switched to Dark mode') : Ltxt('已切换至跟随系统', 'Switched to Auto mode')));
	},

	bindTopbar: function() {
		var self = this, btnCmd = byId('zora-btn-cmd'), btnMode = byId('zora-btn-mode-toggle'), btnLang = byId('zora-btn-lang-toggle'), btnUpd = byId('zora-btn-update');
		if (btnCmd) btnCmd.addEventListener('click', function() { self.openCommandPalette(); });
		if (btnMode) btnMode.addEventListener('click', function() { self.cycleTheme(); });
		if (btnLang) btnLang.addEventListener('click', function() { self.toggleLanguage(btnLang); });
		if (btnUpd) btnUpd.addEventListener('click', function() { self.openUpdateModal(self.updateInfo); });
		this.syncThemeButton(); this.syncLangButton();
		initFrostedWallpaper();
		window.addEventListener('zora:lang-changed', function() {
			self.syncShellLocale();
			if (self.isZoraRoute()) self.refreshLuciTranslations();
		});
		window.addEventListener('zora:wallpaper-changed', function() { self.syncStudioUI(); });
		window.addEventListener('zora:surface-changed', function() { self.syncStudioUI(); });
		window.addEventListener('zora:poll-changed', function() { self.syncStudioUI(); });
		window.addEventListener('zora:slow-poll-changed', function() { self.syncStudioUI(); });

		if (window.matchMedia) {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			var onOs = function() {
				if (self.getThemePref() !== 'auto') return;
				var r = mq.matches ? 'dark' : 'light';
				document.documentElement.setAttribute('data-zora-mode', r);
				document.documentElement.setAttribute('data-darkmode', r === 'dark' ? 'true' : 'false');
				self.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: 'auto', mode: r } }));
			};
			if (mq.addEventListener) mq.addEventListener('change', onOs); else if (mq.addListener) mq.addListener(onOs);
		}
		document.querySelectorAll('[data-zora-nav]').forEach(function(link) {
			link.addEventListener('click', function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); self.navigateZoraSubView(link.getAttribute('data-zora-nav')); } });
		});
		document.querySelectorAll('.zora-brand').forEach(function(brand) {
			brand.addEventListener('click', function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); self.navigateZoraSubView('dashboard'); } });
		});
		// Ensure an in-flight Zora -> LuCI language commit lands before navigating to a native LuCI page.
		document.addEventListener('click', function(ev) {
			if (!zrpc || typeof zrpc.hasPendingLuciLangSync !== 'function' || !zrpc.hasPendingLuciLangSync()) return;
			if (!ev || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
			var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
			if (!a || a.target === '_blank' || a.hasAttribute('download') || a.hasAttribute('data-zora-nav')) return;
			var raw = a.getAttribute('href') || '';
			if (!raw || raw.charAt(0) === '#' || /^javascript:/i.test(raw)) return;
			try {
				var targetUrl = new URL(a.href, window.location.href);
				if (targetUrl.origin !== window.location.origin || targetUrl.pathname.indexOf('/cgi-bin/luci') !== 0) return;
				if (/\/admin\/zora(?:\/|$)/.test(targetUrl.pathname)) return;
				ev.preventDefault();
				zrpc.waitLuciLangSync(1500).then(function() { window.location.assign(targetUrl.toString()); });
			} catch (e) {}
		});
		document.addEventListener('click', function(ev) { if (self.openCatEl && !self.openCatEl.contains(ev.target)) self.closeCatDropdown(self.openCatEl); });
		window.addEventListener('hashchange', function() { self.syncActiveNav(); });
		this.initUiUpdateWatcher();
		window.addEventListener('popstate', function() { self.syncActiveNav(); });
		window.addEventListener('zora:subview-changed', function(ev) {
			var d = (ev && ev.detail) || {};
			if (d.section && typeof d.section === 'string') self._lastSettingsSection = d.section;
			self.syncActiveNav(d.sub, d.edit);
		});
		window.addEventListener('zora:bento-edit-state', function(ev) { var d = (ev && ev.detail) || {}; self.syncActiveNav(d.surface, d.editing); });
	},

	navigateZoraSubView: function(sub) {
		var tab = (sub === 'overview' || !sub) ? 'dashboard' : sub;
		if (tab === 'settings' && this._lastSettingsSection && this._lastSettingsSection !== 'appearance') {
			tab = 'settings:' + this._lastSettingsSection;
		}
		var targetHash = (tab === 'dashboard') ? '' : ('#' + tab);
		var curIsSettings = this.currentZoraTab() === 'settings', nextIsSettings = (tab === 'settings' || tab.indexOf('settings:') === 0);
		if (window.location.hash !== targetHash) {
			try { history[curIsSettings !== nextIsSettings ? 'pushState' : 'replaceState'](null, '', L.url('admin/zora') + targetHash); }
			catch (e) { window.location.hash = targetHash; }
		}
		window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: tab } }));
		this.syncActiveNav(nextIsSettings ? 'settings' : 'dashboard', tab === 'edit');
	},

	syncActiveNav: function(explicitSub, explicitEdit) {
		var pathKey = this.currentPathKey(), isZora = this.isZoraRoute(pathKey), rawTab = explicitSub || this.currentZoraTab();
		var isSettings = (rawTab === 'settings' || String(rawTab).indexOf('settings:') === 0);
		var isEdit = (typeof explicitEdit === 'boolean') ? explicitEdit : (rawTab === 'edit');
		var topNav = byId('zora-top-nav');
		if (topNav) topNav.querySelectorAll('.tactile-pill').forEach(function(el) {
			if (el.hasAttribute('data-zora-nav')) el.classList.toggle('is-active', isZora && !isSettings);
			else if (isZora) el.classList.remove('is-active');
		});
		else document.querySelectorAll('[data-zora-nav]').forEach(function(el) { el.classList.toggle('is-active', isZora && !isSettings); });

		var menuDrawer = byId('zora-menu-drawer'), menuOpen = !!(menuDrawer && menuDrawer.classList.contains('is-open'));
		var dockLauncher = document.querySelector('#zora-dock-root [data-dock-launcher]');
		if (dockLauncher) { dockLauncher.classList.remove('is-launcher'); dockLauncher.classList.toggle('is-active', menuOpen); }
		document.querySelectorAll('#zora-dock-root [data-dock-route]').forEach(function(el) {
			var r = el.getAttribute('data-dock-route'), active = false;
			if (!menuOpen) {
				if (isZora) active = (r === 'settings') ? isSettings : (r === 'edit' ? (!isSettings && isEdit) : (r === 'dashboard' && !isSettings && !isEdit));
				else if (pathKey === 'admin/status/overview' || pathKey === 'admin/status') active = (r === 'status');
				else if (pathKey.indexOf('admin/network') === 0) active = (r === 'network');
				else if (pathKey.indexOf('admin/system') === 0) active = (r === 'system');
			}
			el.classList.toggle('is-active', active);
		});
	},

	mountDock: function() {
		var root = byId('zora-dock-root');
		if (!root) return;
		var self = this, hasCore = hasZoraCore(), zoraUrl = L.url('admin/zora'), statusUrl = L.url('admin/status/overview'), homeUrl = hasCore ? zoraUrl : statusUrl;
		var ico = function(d) { return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>'; };
		var dock = E('aside', { 'class': 'zora-bottom-dock', 'aria-label': 'Zora Floating Dock' });
		var mark = E('a', { 'class': 'zora-mark', 'href': homeUrl, 'data-tip': 'Zora v' + (this.zoraVersion || '4.6.2') + ' · OpenWrt', 'data-dock-route': 'mark',
			'click': function(ev) { if (hasCore && self.isZoraRoute()) { ev.preventDefault(); self.navigateZoraSubView('dashboard'); } } });
		mark.innerHTML = '<svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true"><rect x="4" y="8" width="4.5" height="14" rx="2.25" fill="var(--accent)"/><rect x="10.5" y="4" width="4.5" height="20" rx="2.25" fill="var(--accent)"/><rect x="17" y="10" width="4.5" height="12" rx="2.25" fill="var(--accent)"/><circle cx="24" cy="7.5" r="2.2" fill="var(--accent)"/></svg>';
		dock.appendChild(mark); dock.appendChild(E('span', { 'class': 'dock-divider', 'aria-hidden': 'true' }));

		var stack = E('nav', { 'class': 'rail-stack', 'aria-label': 'Dock Navigation' });
		var dockItems = hasCore ? [
			{ tag: 'a', href: zoraUrl, tip: T('dock.overview'), route: 'dashboard', svg: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>', onClick: function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); self.navigateZoraSubView('dashboard'); } } },
			{ tag: 'a', href: zoraUrl + '#edit', tip: T('dock.layout'), route: 'edit', svg: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>', onClick: function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit')); } } },
			{ tag: 'button', tip: T('dock.menu'), launcher: '1', aria: T('dock.menu'), svg: '<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>', onClick: function() { self.openMenuDrawer(); } },
			{ tag: 'a', href: L.url('admin/network/network'), tip: Ltxt('网络接口', 'Network'), route: 'network', svg: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>' },
			{ tag: 'a', href: L.url('admin/system/system'), tip: T('dock.system'), route: 'system', svg: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>' },
			{ tag: 'a', href: zoraUrl + '#settings', tip: T('nav.settings'), route: 'settings', svg: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', onClick: function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); self.navigateZoraSubView('settings'); } } }
		] : [
			{ tag: 'a', href: statusUrl, tip: Ltxt('状态总览', 'Status Overview'), route: 'status', svg: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>' },
			{ tag: 'button', tip: T('dock.menu'), launcher: '1', aria: T('dock.menu'), svg: '<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>', onClick: function() { self.openMenuDrawer(); } },
			{ tag: 'a', href: L.url('admin/network/network'), tip: Ltxt('网络接口', 'Network'), route: 'network', svg: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>' },
			{ tag: 'a', href: L.url('admin/system/system'), tip: T('dock.system'), route: 'system', svg: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>' },
			{ tag: 'button', tip: T('studio.appearance_title'), route: 'studio', aria: T('studio.appearance_title'), svg: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>', onClick: function() { self.openStudio(); } }
		];
		dockItems.forEach(function(sp) {
			var attrs = { 'class': 'rail-btn', 'data-tip': sp.tip };
			if (sp.tag === 'button') attrs.type = 'button';
			if (sp.href) attrs.href = sp.href;
			if (sp.route) attrs['data-dock-route'] = sp.route;
			if (sp.launcher) attrs['data-dock-launcher'] = sp.launcher;
			if (sp.aria) attrs['aria-label'] = sp.aria;
			if (sp.onClick) attrs.click = sp.onClick;
			var el = E(sp.tag, attrs); el.innerHTML = ico(sp.svg); stack.appendChild(el);
		});
		dock.appendChild(stack); root.appendChild(dock);
		this.bindTooltips(dock); this.syncActiveNav();
	},

	bindTooltips: function() {
		if (this._tipGlobalBound) return;
		var self = this, tipEl = byId('zora-tooltip');
		if (!tipEl) return;
		this._tipGlobalBound = true;
		var lastPointerDown = 0;
		var TIP_SEL = '[data-tip], [title], [data-zora-tip]';
		var scrubTitleAttr, findTipTarget, getTipText, stopAlive, hideTip, showFor;

		scrubTitleAttr = function(el) {
			if (!el || el.nodeType !== 1) return;
			var tag = (el.tagName || '').toUpperCase();
			if (tag === 'IFRAME' || tag === 'TITLE' || el.id === 'zora-tooltip') return;
			if (!el.hasAttribute || !el.hasAttribute('title')) return;
			var nat = (el.getAttribute('title') || '').trim();
			el.removeAttribute('title');
			if (nat) {
				if (el.getAttribute('data-zora-tip') !== nat) el.setAttribute('data-zora-tip', nat);
				if (!el.getAttribute('aria-label') && !(el.textContent || '').trim()) {
					el.setAttribute('aria-label', nat);
				}
			} else if (el.hasAttribute('data-zora-tip')) {
				el.removeAttribute('data-zora-tip');
			}
			if (el === self._tipTarget && tipEl && tipEl.classList.contains('is-visible')) {
				if (getTipText(el)) showFor(el);
				else hideTip();
			}
		};
		getTipText = function(el) {
			if (!el || el.nodeType !== 1) return '';
			var tag = (el.tagName || '').toUpperCase();
			if (tag === 'IFRAME' || tag === 'TITLE' || el.id === 'zora-tooltip') return '';
			if (el.hasAttribute && el.hasAttribute('title')) scrubTitleAttr(el);
			var dt = el.getAttribute('data-tip');
			var raw = (dt && dt.trim()) ? dt : (el.getAttribute('data-zora-tip') || '');
			return raw.trim();
		};
		findTipTarget = function(raw) {
			if (raw && raw.nodeType === 3) raw = raw.parentElement;
			if (!raw || raw.nodeType !== 1 || !raw.closest) return null;
			var cur = raw.closest(TIP_SEL);
			while (cur) {
				scrubTitleAttr(cur);
				if (getTipText(cur)) return cur;
				cur = cur.parentElement ? cur.parentElement.closest(TIP_SEL) : null;
			}
			return null;
		};
		stopAlive = function() { if (self._tipAliveTimer) { clearInterval(self._tipAliveTimer); self._tipAliveTimer = 0; } };
		hideTip = function() {
			clearTimeout(self.tipTimer); stopAlive(); self._tipTarget = null; self._tipAnchorEl = null; self._tipShownKey = '';
			tipEl.classList.remove('is-visible', 'is-below', 'is-locked');
		};
		showFor = function(btn) {
			if (!btn || !btn.isConnected) { hideTip(); return; }
			var text = getTipText(btn);
			if (!text) { hideTip(); return; }
			var sub = btn.getAttribute('data-tip-sub') || '';
			self._tipShownKey = text + '\x00' + sub;
			if (sub) {
				tipEl.textContent = '';
				var mainSpan = document.createElement('span');
				mainSpan.className = 'zora-tip-main';
				mainSpan.textContent = text;
				var subSpan = document.createElement('span');
				subSpan.className = 'zora-tip-sub';
				subSpan.textContent = sub;
				tipEl.appendChild(mainSpan);
				tipEl.appendChild(subSpan);
			} else {
				tipEl.textContent = text;
			}
			var anchorSel = btn.getAttribute && btn.getAttribute('data-tip-anchor');
			var anchorEl = (anchorSel && btn.closest) ? (btn.closest(anchorSel) || btn) : btn;
			var sameAnchor = !!(self._tipAnchorEl && self._tipAnchorEl === anchorEl && tipEl.classList.contains('is-visible'));
			var r = anchorEl.getBoundingClientRect();
			var tipW = tipEl.offsetWidth || 120, tipH = tipEl.offsetHeight || 32;
			var below = (r.top - tipH - 12) < 10;
			tipEl.classList.toggle('is-locked', sameAnchor);
			tipEl.classList.toggle('is-below', below);
			tipEl.style.left = Math.round(Math.min(window.innerWidth - tipW / 2 - 12, Math.max(tipW / 2 + 12, r.left + r.width / 2))) + 'px';
			tipEl.style.top = Math.round(below ? Math.min(window.innerHeight - tipH - 10, r.bottom + 10) : Math.max(12, r.top - 10)) + 'px';
			tipEl.classList.toggle('is-instant', self.tipIsWarm && !sameAnchor);
			tipEl.classList.add('is-visible');
			self._tipAnchorEl = anchorEl;
			self.tipIsWarm = true; clearTimeout(self.tipWarmTimer);
			stopAlive();
			self._tipAliveTimer = setInterval(function() {
				if (!self._tipTarget || !self._tipTarget.isConnected) { hideTip(); return; }
				var curText = getTipText(self._tipTarget);
				if (!curText) { hideTip(); return; }
				var curSub = self._tipTarget.getAttribute('data-tip-sub') || '';
				if ((curText + '\x00' + curSub) !== self._tipShownKey) showFor(self._tipTarget);
			}, 500);
		};

		var scrubTree = function(node) {
			if (!node || node.nodeType !== 1) return;
			if (node.hasAttribute && node.hasAttribute('title')) scrubTitleAttr(node);
			if (node.querySelectorAll) {
				var list = node.querySelectorAll('[title]');
				for (var i = 0; i < list.length; i++) scrubTitleAttr(list[i]);
			}
		};
		if (document.body) {
			scrubTree(document.body);
			if (typeof MutationObserver === 'function') {
				self._tipObserver = new MutationObserver(function(muts) {
					for (var i = 0; i < muts.length; i++) {
						var m = muts[i];
						if (m.type === 'attributes') {
							scrubTitleAttr(m.target);
						} else if (m.type === 'childList' && m.addedNodes) {
							for (var j = 0; j < m.addedNodes.length; j++) scrubTree(m.addedNodes[j]);
						}
					}
				});
				self._tipObserver.observe(document.body, {
					attributes: true,
					attributeFilter: ['title'],
					childList: true,
					subtree: true
				});
			}
		}

		document.addEventListener('pointerover', function(ev) {
			if (ev.pointerType === 'touch') return;
			var btn = findTipTarget(ev.target);
			if (!btn) {
				if (self._tipTarget) { hideTip(); clearTimeout(self.tipWarmTimer); self.tipWarmTimer = setTimeout(function() { self.tipIsWarm = false; }, 320); }
				return;
			}
			var txt = getTipText(btn);
			if (!txt) {
				if (self._tipTarget) { hideTip(); clearTimeout(self.tipWarmTimer); self.tipWarmTimer = setTimeout(function() { self.tipIsWarm = false; }, 320); }
				return;
			}
			if (btn === self._tipTarget) return;
			self._tipTarget = btn; clearTimeout(self.tipTimer); clearTimeout(self.tipWarmTimer);
			if (self.tipIsWarm) showFor(btn);
			else self.tipTimer = setTimeout(function() { if (self._tipTarget === btn) showFor(btn); }, 340);
		}, true);
		document.addEventListener('pointerout', function(ev) {
			if (ev.pointerType === 'touch' || !self._tipTarget) return;
			var rel = ev.relatedTarget;
			if (rel && self._tipTarget.contains && self._tipTarget.contains(rel)) return;
			var next = findTipTarget(rel);
			if (next && next !== self._tipTarget) return;
			hideTip(); clearTimeout(self.tipWarmTimer);
			self.tipWarmTimer = setTimeout(function() { self.tipIsWarm = false; }, 320);
		}, true);
		document.addEventListener('focusin', function(ev) {
			if ((Date.now() - lastPointerDown) < 500) return;
			var btn = findTipTarget(ev.target);
			if (!btn) return;
			if (btn.matches && !(function() { try { return btn.matches(':focus-visible'); } catch (e) { return true; } })()) return;
			if (!getTipText(btn)) return;
			self._tipTarget = btn; clearTimeout(self.tipTimer);
			showFor(btn);
		}, true);
		document.addEventListener('focusout', function(ev) {
			if (!self._tipTarget) return;
			var btn = findTipTarget(ev.target);
			if (btn === self._tipTarget) hideTip();
		}, true);
		document.addEventListener('keydown', function(ev) { if (ev.key === 'Escape' && self._tipTarget) hideTip(); }, true);
		document.addEventListener('pointerdown', function() { lastPointerDown = Date.now(); hideTip(); }, true);
		window.addEventListener('scroll', hideTip, { passive: true, capture: true });
	},

	mountOverlays: function() {
		var root = byId('zora-overlays-root');
		if (!root) return;
		var self = this, hasCore = hasZoraCore();
		root.innerHTML = buildOverlayMarkup(this.zoraVersion || '4.6.2', hasCore);
		['zora-scrim', 'zora-studio-close', 'zora-cmd-close', 'zora-menu-close'].forEach(function(id) {
			var el = byId(id); if (el) el.addEventListener('click', function() { self.closeOverlays(); });
		});
		var menuFilter = byId('zora-menu-filter');
		if (menuFilter) menuFilter.addEventListener('input', function() { self.renderMenuGrid(); });
		root.querySelectorAll('[data-zora-set-pref]').forEach(function(b) { b.addEventListener('click', function() { self.setThemePref(b.getAttribute('data-zora-set-pref')); }); });
		root.querySelectorAll('[data-zora-set-surface]').forEach(function(b) {
			b.addEventListener('click', function() {
				var m = b.getAttribute('data-zora-set-surface') === 'liquid' ? 'liquid' : 'flat';
				self.setSurfacePref(m);
				self.showToast(T(m === 'liquid' ? 'surface.switched_liquid' : 'surface.switched_flat'), 'ok');
			});
		});
		root.querySelectorAll('[data-zora-set-wallpaper]').forEach(function(b) {
			b.addEventListener('click', function() {
				var m = b.getAttribute('data-zora-set-wallpaper'); self.setWallpaperPref(m);
				self.showToast(m === 'solid' ? Ltxt('已切换至纯净画布', 'Switched to Solid canvas')
					: (m === 'custom' ? (hasZoraCore() ? Ltxt('已切换至自定义壁纸（可在「设置 → 外观与语言」上传图片）', 'Switched to Custom wallpaper (upload in Settings → Appearance)') : Ltxt('已切换至自定义壁纸', 'Switched to Custom wallpaper'))
						: Ltxt('已切换至必应每日壁纸', 'Switched to Bing Daily wallpaper')), 'ok');
			});
		});
		root.querySelectorAll('[data-zora-set-poll]').forEach(function(b) {
			b.addEventListener('click', function() {
				var raw = Number(b.getAttribute('data-zora-set-poll'));
				var sec = (raw === 1 || raw === 2 || raw === 5 || raw === 10) ? raw : 2;
				var degraded = (sec === 1 && !self._supports1s);
				if (degraded) sec = 2;
				if (typeof zrpc.setPollIntervalSec === 'function') {
					sec = zrpc.setPollIntervalSec(sec);
				} else {
					try { localStorage.setItem('zora_poll_sec', String(sec)); } catch (e) {}
					if (self.isZoraRoute()) window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'poll_sec', sec: sec } }));
					else if (hasZoraCore()) { try { zrpc.callPrefsSet(JSON.stringify({ poll_sec: sec })).catch(function() {}); } catch (e) {} }
				}
				self.syncStudioUI();
				self.showToast(degraded ? T('studio.poll_1s_requires_v4')
					: Ltxt('已将实时刷新频率设为 ' + sec + ' 秒', 'Poll interval set to ' + sec + 's'), degraded ? 'warn' : 'ok');
			});
		});
		root.querySelectorAll('[data-zora-set-slow-poll]').forEach(function(b) {
			b.addEventListener('click', function() {
				var raw = Number(b.getAttribute('data-zora-set-slow-poll'));
				var sec = (raw === 5 || raw === 15 || raw === 30) ? raw : 15;
				if (typeof zrpc.setSlowPollIntervalSec === 'function') {
					sec = zrpc.setSlowPollIntervalSec(sec);
				} else {
					try { localStorage.setItem('zora_slow_poll_sec', String(sec)); } catch (e) {}
					if (hasZoraCore()) { try { zrpc.callPrefsSet(JSON.stringify({ slow_poll_sec: sec })).catch(function() {}); } catch (e) {} }
					window.dispatchEvent(new CustomEvent('zora:slow-poll-changed', { detail: { sec: sec } }));
				}
				self.syncStudioUI();
				self.showToast(Ltxt('已将概览卡片刷新设为 ' + sec + ' 秒', 'Slow refresh set to ' + sec + 's'), 'ok');
			});
		});
		var resetBentoBtn = byId('zora-studio-reset-bento');
		if (resetBentoBtn) resetBentoBtn.addEventListener('click', function() {
			try { localStorage.removeItem('zora_bento_v4'); } catch (e) {}
			if (self.isZoraRoute()) window.dispatchEvent(new CustomEvent('zora:reset-bento'));
			else if (hasZoraCore()) { try { zrpc.callPrefsSet(JSON.stringify({ bento: [] })).catch(function() {}); } catch (e) {} }
			self.showToast(Ltxt('已恢复默认布局', 'Layout reset to default'), 'ok');
		});
		root.querySelectorAll('[data-escape-theme]').forEach(function(b) { b.addEventListener('click', function() { self.switchLuciTheme(b.getAttribute('data-escape-theme'), b); }); });
		var cmdInput = byId('zora-cmd-input');
		if (cmdInput) cmdInput.addEventListener('input', function(ev) { self.filterCommands(ev.target.value); });
		this.syncStudioUI();
		['zora-menu-drawer', 'zora-studio-modal'].forEach(function(id) { var s = byId(id); if (s) self.bindSheetSwipe(s, function() { self.closeOverlays(); }); });
		var tStack = byId('zora-toast-stack');
		if (tStack && !tStack._zoraHoverBound) {
			tStack._zoraHoverBound = true;
			tStack.addEventListener('pointerenter', function() { self._setToastStackPaused(true); });
			tStack.addEventListener('pointerleave', function() { self._setToastStackPaused(false); });
		}
		this.bindTooltips();
		window.ZoraShell = this;
	},

	bindSheetSwipe: function(sheetEl, onClose) {
		if (!sheetEl || typeof onClose !== 'function' || sheetEl.getAttribute('data-zora-swipe-bound') === '1') return;
		sheetEl.setAttribute('data-zora-swipe-bound', '1');
		sheetEl.addEventListener('pointerdown', function(ev) {
			if (window.innerWidth > 760 || !sheetEl.classList.contains('is-open') || (ev.button && ev.button !== 0)) return;
			if (!(ev.target && ev.target.closest && ev.target.closest('.sheet-grabber'))) return;
			ev.preventDefault();
			var pid = ev.pointerId, startY = ev.clientY, startT = Date.now(), dragging = true;
			var sheetH = Math.max(200, sheetEl.offsetHeight || 400);
			try { sheetEl.setPointerCapture(pid); } catch (e) {}
			sheetEl.style.transition = 'none';
			document.body.classList.add('zora-sheet-dragging');
			var onMove = function(me) {
				if (!dragging || me.pointerId !== pid) return;
				var rawDy = me.clientY - startY;
				var y = rawDy >= 0 ? rawDy : (rawDy / (1 + Math.abs(rawDy) / 48));
				sheetEl.style.transform = 'translateY(' + y.toFixed(1) + 'px)';
				var prog = Math.max(0, Math.min(1, rawDy / sheetH));
				document.body.style.setProperty('--zora-sheet-drag', prog.toFixed(3));
			};
			var onEnd = function(ue) {
				if (!dragging || ue.pointerId !== pid) return;
				dragging = false;
				try { sheetEl.releasePointerCapture(pid); } catch (e) {}
				sheetEl.removeEventListener('pointermove', onMove); sheetEl.removeEventListener('pointerup', onEnd); sheetEl.removeEventListener('pointercancel', onEnd);
				var rawDy = ue.clientY - startY, vel = rawDy / Math.max(1, Date.now() - startT);
				sheetEl.style.transition = ''; sheetEl.style.transform = '';
				document.body.classList.remove('zora-sheet-dragging');
				document.body.style.removeProperty('--zora-sheet-drag');
				if (ue.type !== 'pointercancel' && (rawDy > 88 || (rawDy > 18 && vel > 0.11))) onClose();
			};
			sheetEl.addEventListener('pointermove', onMove); sheetEl.addEventListener('pointerup', onEnd); sheetEl.addEventListener('pointercancel', onEnd);
		});
	},

	dismissDynamicOverlay: function(el) {
		if (!el || el.getAttribute('data-zora-closing') === '1') return;
		el.setAttribute('data-zora-closing', '1'); el.removeAttribute('id'); el.classList.remove('is-open');
		removeAfter(el, 190);
	},

	renderMenuDrawerBody: function() {
		var catsEl = byId('zora-menu-cats'), footEl = byId('zora-menu-foot');
		if (!catsEl || !footEl) return;
		var self = this; catsEl.innerHTML = '';
		var makeCatBtn = function(key, label) {
			var b = E('button', { 'type': 'button', 'class': 'micro-pill' + (self.menuCatFilter === key ? ' is-active' : ''),
				'click': function() { self.menuCatFilter = key; catsEl.querySelectorAll('button').forEach(function(x) { x.classList.toggle('is-active', x === b); }); self.renderMenuGrid(); }
			}, label);
			return b;
		};
		catsEl.appendChild(makeCatBtn('all', T('cmd.cat_all')));
		this.categories.forEach(function(cat) { catsEl.appendChild(makeCatBtn(cat.name, cat.title)); });
		footEl.innerHTML = '';
		if (hasZoraCore()) {
			footEl.appendChild(E('a', { 'class': 'btn-tactile', 'href': L.url('admin/zora'),
				'click': function(ev) { if (self.isZoraRoute()) { ev.preventDefault(); self.closeOverlays(); self.navigateZoraSubView('overview'); } }
			}, Ltxt('返回 Zora 控制台', 'Back to Zora Console')));
		} else {
			footEl.appendChild(E('a', { 'class': 'btn-tactile', 'href': L.url('admin/status/overview') }, Ltxt('返回状态总览', 'Status Overview')));
		}
		if (this.logoutNode) footEl.appendChild(E('a', { 'class': 'btn-ghost zora-logout-pill', 'href': this.logoutNode.url }, T('nav.logout')));
		this.renderMenuGrid();
	},

	renderMenuGrid: function() {
		var grid = byId('zora-menu-grid'), inp = byId('zora-menu-filter');
		if (!grid) return;
		var q = inp ? (inp.value || '').trim().toLowerCase() : '', pathKey = this.currentPathKey(), catFilter = this.menuCatFilter || 'all', shown = 0;
		var arrowSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
		var makeLink = function(title, url, isAct) {
			var a = E('span', { 'class': 'zora-menu-link-arrow', 'aria-hidden': 'true' }); a.innerHTML = arrowSvg;
			return E('a', { 'class': 'zora-menu-link' + (isAct ? ' is-active' : ''), 'href': url }, [E('span', { 'class': 'zora-menu-link-title' }, title), a]);
		};
		grid.innerHTML = '';
		this.categories.forEach(function(cat) {
			if (catFilter !== 'all' && cat.name !== catFilter) return;
			var items = cat.items.filter(function(item) { return !q || item.search.indexOf(q) !== -1 || cat.title.toLowerCase().indexOf(q) !== -1; });
			if (!items.length && cat.items.length > 0) return;
			shown++;
			var list = E('div', { 'class': 'zora-menu-group-links' });
			if (items.length) items.forEach(function(sub) { list.appendChild(makeLink(sub.title, sub.url, pathKey === sub.path || pathKey.indexOf(sub.path + '/') === 0)); });
			else list.appendChild(makeLink(cat.title, cat.url, pathKey === cat.path));
			grid.appendChild(E('section', { 'class': 'zora-menu-group' }, [
				E('div', { 'class': 'zora-menu-group-head' }, [E('span', {}, cat.title), E('span', { 'class': 'zora-menu-group-count tabular' }, String(items.length || 1))]), list
			]));
		});
		if (!shown) grid.appendChild(E('div', { 'class': 'zora-empty' }, T('cmd.empty')));
	},

	openMenuDrawer: function() {
		var drawer = byId('zora-menu-drawer'), wasOpen = drawer && drawer.classList.contains('is-open');
		this.closeOverlays();
		if (wasOpen) return;
		this.renderMenuDrawerBody();
		var scrim = byId('zora-scrim'), inp = byId('zora-menu-filter');
		if (scrim) scrim.classList.add('is-open');
		if (drawer) drawer.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.syncActiveNav();
		if (inp) { inp.value = ''; this.renderMenuGrid(); }
	},

	switchLuciTheme: function(mediaUrlBase, btn) {
		var self = this; if (btn) btn.disabled = true;
		self.showToast(Ltxt('正在通过 UCI 切换主题: ', 'Switching theme via UCI: ') + mediaUrlBase);
		zrpc.commitLuciOption('mediaurlbase', mediaUrlBase).then(function() { window.location.reload(); }).catch(function(err) {
			if (btn) btn.disabled = false;
			self.showToast(Ltxt('切换失败，请前往 系统 / 系统设置 手动切换: ', 'Theme switch failed, please switch under System -> System: ') + (err && err.message ? err.message : ''), 'danger');
		});
	},

	getThemePref: function() {
		var p = document.documentElement.getAttribute('data-zora-pref');
		if (p === 'light' || p === 'dark' || p === 'auto') return p;
		try { var ls = localStorage.getItem('zora_theme_pref') || localStorage.getItem('zora_mode') || 'auto'; if (ls === 'light' || ls === 'dark' || ls === 'auto') return ls; } catch (e) {}
		return 'auto';
	},

	syncThemeButton: function() {
		var p = this.getThemePref(), ico = byId('zora-theme-ico'), lbl = byId('zora-theme-lbl');
		var paths = {
			light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
			dark: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
			auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16"/>'
		};
		if (ico) ico.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (paths[p] || paths.auto) + '</svg>';
		if (lbl) lbl.textContent = p === 'light' ? T('nav.theme_light') : (p === 'dark' ? T('nav.theme_dark') : T('nav.theme_auto'));
	},

	refreshLuciTranslations: function() {
		var self = this;
		if (window.__ZORA_DEMO || window.__ZORA_STANDALONE || !this._menuTree || typeof fetch !== 'function') return;
		var resolved = (zi18n && typeof zi18n.getLang === 'function') ? zi18n.getLang() : (isEn() ? 'en' : 'zh');
		var seq = (this._trSwapSeq = (this._trSwapSeq || 0) + 1);
		var applyDict = function(dict) {
			if (seq !== self._trSwapSeq || !dict || typeof dict !== 'object') return;
			window.TR = dict;
			var tree = self._menuTree;
			self.routes = [];
			self.collectRoutes(tree, '', []);
			self.extractAdminCategories(tree);
			self.renderTopNav();
			self.renderMenuDrawerBody();
			self.syncActiveNav();
			var cmdPal = byId('zora-cmd-palette'), cmdInput = byId('zora-cmd-input');
			if (cmdPal && !cmdPal.hidden && cmdPal.classList.contains('is-open')) self.filterCommands(cmdInput ? cmdInput.value : '');
		};
		if (resolved === 'en') {
			applyDict({});
			return;
		}
		var fetchLang = function(langCode) {
			var url = (typeof L !== 'undefined' && typeof L.url === 'function')
				? L.url('admin/translations', langCode)
				: ('/cgi-bin/luci/admin/translations/' + langCode);
			return fetch(url, { cache: 'no-store', credentials: 'same-origin' }).then(function(res) {
				if (!res || !res.ok) return null;
				return res.text();
			}).then(function(src) {
				if (!src) return null;
				var m = src.match(/^\s*window\.TR\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
				if (!m) return null;
				try { return JSON.parse(m[1]); } catch (e) { return null; }
			}).catch(function() { return null; });
		};
		var langsP = (zrpc && typeof zrpc.getInstalledLuciLangs === 'function') ? zrpc.getInstalledLuciLangs() : Promise.resolve(null);
		langsP.then(function(langs) {
			if (seq !== self._trSwapSeq) return;
			var curAttr = String(document.documentElement.getAttribute('data-luci-lang-pref') || '').trim().toLowerCase();
			var pick = null;
			if (langs && typeof langs === 'object') {
				if (curAttr === 'zh_tw' && langs.zh_tw) pick = 'zh-tw';
				else if (langs.zh_cn) pick = 'zh-cn';
				else if (langs.zh_tw) pick = 'zh-tw';
			} else {
				pick = (curAttr === 'zh_tw') ? 'zh-tw' : 'zh-cn';
			}
			// No Chinese LuCI language pack installed: keep native menu in English gracefully.
			if (!pick) return;
			fetchLang(pick).then(function(dict) {
				if (dict) applyDict(dict);
			});
		}).catch(function() {});
	},

	toggleLanguage: function(btnEl) {
		var self = this, isZora = this.isZoraRoute();
		if (!isZora && this._langSwitching) return;
		var curPref = (zi18n && typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : (isEn() ? 'en' : 'zh');
		var next = (curPref === 'zh') ? 'en' : (curPref === 'en' ? 'auto' : 'zh');
		if (zrpc && typeof zrpc.setLang === 'function') zrpc.setLang(next);
		else if (zi18n && typeof zi18n.setLang === 'function') zi18n.setLang(next);
		var resolved = (zi18n && typeof zi18n.getLang === 'function') ? zi18n.getLang() : (isEn() ? 'en' : 'zh');
		var msg = (next === 'auto')
			? Ltxt('语言已设为跟随系统（当前：' + (resolved === 'en' ? 'EN' : '中文') + '）', 'Language set to Auto (' + (resolved === 'en' ? 'EN' : '中文') + ')')
			: (next === 'en' ? 'Language switched to English' : '界面语言已切换为中文');
		if (!isZora) {
			var luciAttr = String(document.documentElement.getAttribute('data-luci-lang') || '').trim().toLowerCase();
			var pageIsEn = !!(luciAttr && luciAttr !== 'auto' && !/^zh/i.test(luciAttr));
			var needsReload = (next === 'auto') || ((resolved === 'en') !== pageIsEn);
			if (needsReload && zrpc && typeof zrpc.syncLuciLang === 'function') {
				this._langSwitching = true;
				if (btnEl) btnEl.disabled = true;
				self.showToast(next === 'en' ? 'Switching language…' : Ltxt('切换语言中…', 'Switching language…'));
				var done = false;
				var finish = function(changed) {
					if (done) return;
					done = true;
					self._langSwitching = false;
					if (btnEl) btnEl.disabled = false;
					if (changed) window.location.reload();
					else self.showToast(msg);
				};
				var timer = setTimeout(function() { finish(false); }, 6000);
				zrpc.syncLuciLang(next).then(function(changed) {
					clearTimeout(timer);
					finish(!!changed);
				}).catch(function() {
					clearTimeout(timer);
					finish(false);
				});
			} else {
				self.showToast(msg);
			}
		} else {
			self.showToast(msg);
		}
	},

	syncLangButton: function() {
		var btn = byId('zora-btn-lang-toggle');
		if (!btn) return;
		var pref = (zi18n && typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : (isEn() ? 'en' : 'zh');
		var resolved = (zi18n && typeof zi18n.getLang === 'function') ? zi18n.getLang() : (isEn() ? 'en' : 'zh');
		var label = (pref === 'zh') ? '中' : (pref === 'en' ? 'EN' : Ltxt('自动', 'Auto'));
		var next = (pref === 'zh') ? 'en' : (pref === 'en' ? 'auto' : 'zh');
		var curDesc = (pref === 'zh') ? Ltxt('中文', 'Chinese')
			: (pref === 'en' ? 'English'
				: Ltxt('跟随系统 (' + (resolved === 'en' ? 'EN' : '中文') + ')', 'Auto (' + (resolved === 'en' ? 'EN' : '中文') + ')'));
		var nextDesc = (next === 'zh') ? Ltxt('中文', 'Chinese')
			: (next === 'en' ? 'English' : Ltxt('跟随系统', 'Auto'));
		var tip = Ltxt('语言: ' + curDesc + ' · 点击切换至 ' + nextDesc, 'Language: ' + curDesc + ' · Click for ' + nextDesc);
		btn.textContent = label;
		btn.setAttribute('data-lang-pref', pref);
		btn.title = tip;
		btn.setAttribute('aria-label', tip);
	},

	hardReload: function() {
		var origin = (window.location && window.location.origin) ? String(window.location.origin) : '';
		var urls = [];
		var seen = Object.create(null);
		var addExact = function(p) {
			if (!p || seen[p]) return;
			seen[p] = true;
			urls.push(p);
		};
		// LuCI L.require() appends ?v=<L.env.resource_version>; match that exact HTTP cache key.
		var resVer = '';
		try {
			if (typeof L !== 'undefined' && L && L.env && L.env.resource_version) {
				resVer = String(L.env.resource_version).trim();
			}
		} catch (e) {}
		if (!resVer && typeof document !== 'undefined' && document && typeof document.querySelector === 'function') {
			try {
				var luciScript = document.querySelector('script[src*="/luci.js"]');
				var lsrc = luciScript ? (luciScript.getAttribute('src') || luciScript.src || '') : '';
				var lm = lsrc.match(/\/luci\.js\?v=([^&#]+)/);
				if (lm && lm[1]) resVer = String(lm[1]).trim();
			} catch (e) {}
		}
		var pushUrl = function(u) {
			var s = String(u || '').trim();
			if (!s) return;
			var pathname = '';
			var search = '';
			try {
				var parsed = new URL(s, (window.location && window.location.href) ? window.location.href : 'http://localhost/');
				if (origin && parsed.origin !== origin) return;
				pathname = parsed.pathname || '';
				search = parsed.search || '';
			} catch (e) {
				var hIdx = s.indexOf('#');
				if (hIdx >= 0) s = s.slice(0, hIdx);
				var qIdx = s.indexOf('?');
				if (qIdx >= 0) {
					pathname = s.slice(0, qIdx);
					search = s.slice(qIdx);
				} else {
					pathname = s;
				}
			}
			if (!pathname || pathname.indexOf('/luci-static/') !== 0) return;
			if (!/\.(js|css)$/i.test(pathname)) return;
			var isLuciJs = !!(resVer && pathname.indexOf('/luci-static/resources/') === 0 && /\.js$/i.test(pathname));
			if (search) {
				addExact(pathname + search);
				if (isLuciJs) addExact(pathname + '?v=' + resVer);
				addExact(pathname);
			} else if (isLuciJs) {
				addExact(pathname + '?v=' + resVer);
				addExact(pathname);
			} else {
				addExact(pathname);
			}
		};
		[
			'/luci-static/zora/cascade.css',
			'/luci-static/resources/menu-zora.js',
			'/luci-static/resources/view/zora/overview.js',
			'/luci-static/resources/zora/rpc.js',
			'/luci-static/resources/zora/search_index.js',
			'/luci-static/resources/zora/i18n.js',
			'/luci-static/resources/zora/dom.js',
			'/luci-static/resources/zora/icons.js',
			'/luci-static/resources/zora/qrcode.js',
			'/luci-static/resources/zora/palette.js',
			'/luci-static/resources/zora/widgets.js',
			'/luci-static/resources/zora/settings.js',
			'/luci-static/resources/zora/device_timeline.js',
			'/luci-static/resources/zora/live_chart.js',
			'/luci-static/resources/zora/proxy_map.js',
			'/luci-static/resources/zora/ui_controls.js',
			'/luci-static/resources/zora/module_sdui.js',
			'/luci-static/resources/zora/overview/bento.js',
			'/luci-static/resources/zora/overview/format.js',
			'/luci-static/resources/zora/overview/time_slice.js',
			'/luci-static/resources/zora/overview/trend_drawer.js',
			'/luci-static/resources/zora/overview/icon_picker.js',
			'/luci-static/resources/zora/overview/inspector.js',
			'/luci-static/resources/zora/overview/inspector_apps.js',
			'/luci-static/resources/zora/overview/inspector_endpoints.js',
			'/luci-static/resources/zora/overview/inspector_flows_history.js',
			'/luci-static/resources/zora/settings/shared.js',
			'/luci-static/resources/zora/settings/appearance.js',
			'/luci-static/resources/zora/settings/guard.js',
			'/luci-static/resources/zora/settings/feeds.js',
			'/luci-static/resources/zora/settings/qos.js',
			'/luci-static/resources/zora/settings/wg.js',
			'/luci-static/resources/zora/settings/notify.js',
			'/luci-static/resources/zora/settings/modules.js',
			'/luci-static/resources/zora/settings/system.js',
			'/luci-static/resources/zora/settings/logs.js'
		].forEach(pushUrl);
		try {
			var modAttr = (typeof document !== 'undefined' && document && document.documentElement)
				? String(document.documentElement.getAttribute('data-zora-mod-js') || '')
				: '';
			if (modAttr) {
				modAttr.split(',').forEach(function(fn) {
					var f = String(fn || '').trim();
					if (/^[A-Za-z0-9_-]+\.js$/.test(f)) pushUrl('/luci-static/resources/zora/modules/' + f);
				});
			}
		} catch (e) {}
		if (Array.isArray(this._uiRefreshExtraUrls)) {
			this._uiRefreshExtraUrls.forEach(pushUrl);
		}
		// Scan active DOM assets directly so Chrome's 250-entry Resource Timing buffer eviction cannot miss them.
		try {
			if (typeof document !== 'undefined' && document && typeof document.querySelectorAll === 'function') {
				var domNodes = document.querySelectorAll('script[src], link[rel="stylesheet"][href]');
				for (var di = 0; di < domNodes.length; di++) {
					var el = domNodes[di];
					var attrUrl = el && typeof el.getAttribute === 'function'
						? (el.getAttribute('src') || el.getAttribute('href') || '')
						: (el && (el.src || el.href) || '');
					if (attrUrl) pushUrl(attrUrl);
				}
			}
		} catch (e) {}
		try {
			if (typeof performance !== 'undefined' && performance && typeof performance.getEntriesByType === 'function') {
				var entries = performance.getEntriesByType('resource') || [];
				for (var i = 0; i < entries.length; i++) {
					var nm = entries[i] && entries[i].name ? String(entries[i].name) : '';
					if (nm) pushUrl(nm);
				}
			}
		} catch (e) {}
		var navigate = function() {
			try {
				var u = new URL(window.location.href);
				u.searchParams.set('_zr', String(Date.now()));
				window.location.replace(u.toString());
			} catch (e) {
				window.location.reload();
			}
		};
		if (typeof fetch !== 'function') { navigate(); return; }
		var done = false;
		var finish = function() { if (!done) { done = true; navigate(); } };
		var timer = setTimeout(finish, 4500);
		Promise.all(urls.map(function(p) {
			return fetch(p, { cache: 'reload', credentials: 'same-origin' }).catch(function() {});
		})).then(function() { clearTimeout(timer); finish(); }).catch(function() { clearTimeout(timer); finish(); });
	},

	promptUiRefresh: function(msg, opts) {
		opts = opts || {};
		if (this._updApplying) return false;
		var key = opts.key ? String(opts.key) : '';
		if (key && this._uiReloadPromptedKey === key) return false;
		var addModUrl = function(selfRef, uiMod) {
			var slug = String(uiMod || '').replace(/^zora\.modules\./, '').trim();
			if (!/^[a-z0-9_]{1,48}$/.test(slug)) return;
			if (!Array.isArray(selfRef._uiRefreshExtraUrls)) selfRef._uiRefreshExtraUrls = [];
			var u = '/luci-static/resources/zora/modules/' + slug + '.js';
			if (selfRef._uiRefreshExtraUrls.indexOf(u) < 0) selfRef._uiRefreshExtraUrls.push(u);
		};
		if (opts.uiModule) addModUrl(this, opts.uiModule);
		if (Array.isArray(opts.uiModules)) {
			for (var mi = 0; mi < opts.uiModules.length; mi++) addModUrl(this, opts.uiModules[mi]);
		}
		var text = String(msg || '').trim() || Ltxt('界面已更新，点击刷新以清除缓存', 'UI updated — refresh to clear cache');
		var stack = byId('zora-toast-stack');
		var existing = (stack && typeof stack.querySelector === 'function')
			? stack.querySelector('.zora-toast[data-toast-tag="ui-reload"]:not(.is-leaving)')
			: null;
		if (existing) {
			if (key) this._uiReloadPromptedKey = key;
			var msgEl = existing.querySelector ? existing.querySelector('.zora-toast-msg') : null;
			if (msgEl && text) msgEl.textContent = text;
			return true;
		}
		if (key) this._uiReloadPromptedKey = key;
		var self = this;
		var act = String(opts.actionLabel || '').trim() || Ltxt('立即刷新', 'Refresh Now');
		this.showToast(text, 'ok', {
			persistent: true,
			tag: 'ui-reload',
			actionLabel: act,
			onAction: function() {
				self.showToast(Ltxt('正在刷新缓存并重载页面…', 'Refreshing cache & reloading…'), 'info', { duration: 4500 });
				self.hardReload();
			}
		});
		return true;
	},

	promptUiReload: function(newVer, sig) {
		var key = String(sig || newVer || 'ui');
		if (this._uiReloadPromptedKey === key || this._updApplying) return;
		var verTxt = newVer ? (' (v' + String(newVer).replace(/^[vV]/, '') + ')') : '';
		var msg = Ltxt('界面已更新' + verTxt + '，点击刷新以清除缓存', 'UI updated' + verTxt + ' — refresh to clear cache');
		this.promptUiRefresh(msg, { key: key });
	},

	initUiUpdateWatcher: function() {
		var self = this;
		// Strip one-shot cache-bust query param after hardReload().
		try {
			var u = new URL(window.location.href);
			if (u.searchParams.has('_zr')) {
				u.searchParams.delete('_zr');
				if (window.history && typeof window.history.replaceState === 'function')
					window.history.replaceState(null, '', u.pathname + u.search + u.hash);
			}
		} catch (e) {}
		if (window.__ZORA_DEMO || typeof fetch !== 'function' || this._uiWatcherBound) return;
		this._uiWatcherBound = true;
		var initialBuild = String((document.documentElement && document.documentElement.getAttribute('data-zora-build')) || '').trim();
		var probeUrls = [
			'/luci-static/resources/menu-zora.js',
			'/luci-static/zora/cascade.css',
			'/luci-static/resources/zora/widgets.js',
			'/luci-static/resources/view/zora/overview.js'
		];
		var fetchSig = function() {
			return Promise.all(probeUrls.map(function(p) {
				return fetch(p, { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' }).then(function(res) {
					if (!res || !res.ok) return '';
					return (res.headers.get('etag') || '') + '|' + (res.headers.get('last-modified') || '');
				}).catch(function() { return ''; });
			})).then(function(parts) {
				var sig = parts.join('::');
				return sig.replace(/[|:]/g, '') ? sig : '';
			});
		};
		var fetchBuild = function() {
			if (!initialBuild) return Promise.resolve('');
			var pagePath = (window.location && window.location.pathname) ? String(window.location.pathname) : '';
			if (!pagePath) return Promise.resolve('');
			return fetch(pagePath, { method: 'GET', cache: 'no-store', credentials: 'same-origin' }).then(function(res) {
				if (!res || !res.ok) return '';
				var ct = String(res.headers.get('content-type') || '').toLowerCase();
				if (ct && ct.indexOf('text/html') < 0) return '';
				return res.text();
			}).then(function(html) {
				if (!html) return '';
				var m = html.match(/\bdata-zora-build="([^"]+)"/);
				return m ? String(m[1]).trim() : '';
			}).catch(function() { return ''; });
		};
		var check = function(force) {
			if (self._updApplying || self._uiProbeInFlight) return;
			if (!force && document.visibilityState && document.visibilityState !== 'visible') return;
			var now = Date.now();
			if (!force && self._uiProbeLastAt && (now - self._uiProbeLastAt) < 30000) return;
			self._uiProbeLastAt = now;
			self._uiProbeInFlight = true;
			var checkBuild = !!self._uiAssetBaseline;
			Promise.all([fetchSig(), checkBuild ? fetchBuild() : Promise.resolve('')]).then(function(pair) {
				self._uiProbeInFlight = false;
				var sig = pair[0], nextBuild = pair[1];
				if (sig) {
					if (!self._uiAssetBaseline) self._uiAssetBaseline = sig;
					else if (sig !== self._uiAssetBaseline) { self.promptUiReload('', sig); return; }
				}
				if (nextBuild && initialBuild && nextBuild !== initialBuild) {
					self.promptUiReload('', 'build:' + nextBuild);
				}
			}).catch(function() { self._uiProbeInFlight = false; });
		};
		setTimeout(function() { check(true); }, 2000);
		document.addEventListener('visibilitychange', function() {
			if (document.visibilityState === 'visible') check(false);
		});
		window.addEventListener('focus', function() { check(false); });
		setInterval(function() { check(false); }, 300000);
	},

	syncUpdateBadge: function(checkData) {
		if (checkData && typeof checkData === 'object') {
			this.updateInfo = checkData;
			if (checkData.current) {
				var nextVer = String(checkData.current);
				if (!this._initialBackendVer) this._initialBackendVer = nextVer;
				else if (nextVer !== this._initialBackendVer && !this._updApplying) this.promptUiReload(nextVer, 'ver:' + nextVer);
				this.zoraVersion = nextVer;
				var fv = byId('zora-footer-ver'), studioSub = byId('zora-studio-sub'), mark = document.querySelector('#zora-dock-root [data-dock-route="mark"]');
				if (fv) fv.textContent = 'Zora v' + this.zoraVersion;
				if (mark) mark.setAttribute('data-tip', 'Zora v' + this.zoraVersion + ' · OpenWrt');
				if (studioSub) studioSub.textContent = 'Zora v' + this.zoraVersion + ' · ' + Ltxt('浅色 / 深色 / 自动', 'Light / Dark / Auto');
			}
		}
		var btn = byId('zora-btn-update'), info = this.updateInfo;
		if (!btn) return;
		if (info && info.has_update && info.latest) {
			var label = isEn() ? ('Update v' + info.latest) : ('新版本 v' + info.latest);
			btn.textContent = label; btn.title = T('update.available') + ': v' + info.latest;
			btn.setAttribute('aria-label', label); btn.classList.add('is-available');
		} else { btn.classList.remove('is-available'); btn.textContent = ''; }
	},

	syncShellLocale: function() {
		var ver = this.zoraVersion || '4.6.2', btnCmd = byId('zora-btn-cmd'), btnMode = byId('zora-btn-mode-toggle');
		if (btnCmd) { btnCmd.title = T('nav.cmd_title'); btnCmd.setAttribute('aria-label', T('nav.search')); }
		if (btnMode) { btnMode.title = T('nav.theme_cycle'); btnMode.setAttribute('aria-label', T('nav.theme_cycle')); }
		this.syncThemeButton(); this.syncLangButton(); this.syncUpdateBadge(this.updateInfo); this.renderTopNav(); this.syncActiveNav();

		var dockRoot = byId('zora-dock-root');
		if (dockRoot) {
			var dm = { mark: 'Zora v' + ver + ' · OpenWrt', dashboard: T('dock.overview'), status: Ltxt('状态总览', 'Status Overview'), edit: T('dock.layout'), network: Ltxt('网络接口', 'Network'), system: T('dock.system'), settings: T('nav.settings'), studio: T('studio.appearance_title') };
			Object.keys(dm).forEach(function(r) { var el = dockRoot.querySelector('[data-dock-route="' + r + '"]'); if (el) el.setAttribute('data-tip', dm[r]); });
			var l = dockRoot.querySelector('[data-dock-launcher]'); if (l) { l.setAttribute('data-tip', T('dock.menu')); l.setAttribute('aria-label', T('dock.menu')); }
		}
		var cmdInput = byId('zora-cmd-input'), cmdClose = byId('zora-cmd-close'), cmdPal = byId('zora-cmd-palette');
		if (cmdInput) cmdInput.placeholder = T('cmd.placeholder');
		if (cmdClose) { cmdClose.textContent = T('cmd.close'); cmdClose.setAttribute('aria-label', T('cmd.close')); }
		if (cmdPal && !cmdPal.hidden && cmdPal.classList.contains('is-open')) this.filterCommands(cmdInput ? cmdInput.value : '');
		var menuDrawer = byId('zora-menu-drawer'), menuFilter = byId('zora-menu-filter');
		if (menuDrawer) menuDrawer.setAttribute('aria-label', T('cmd.menu_title'));
		if (menuFilter) menuFilter.placeholder = T('cmd.menu_filter');
		this.renderMenuDrawerBody();

		[['zora-menu-drawer-title', T('cmd.menu_title')], ['zora-menu-drawer-sub', T('cmd.menu_sub')], ['zora-menu-close', T('common.close')],
		 ['zora-studio-title', T('studio.appearance_title')], ['zora-studio-sub', 'Zora v' + ver + ' · ' + Ltxt('浅色 / 深色 / 自动', 'Light / Dark / Auto')], ['zora-studio-close', T('common.close')],
		 ['zora-studio-lbl-theme', T('studio.theme_mode')], ['zora-studio-lbl-surface', T('surface.label')], ['zora-studio-lbl-wallpaper', T('wallpaper.label')], ['zora-studio-lbl-poll', T('studio.poll_interval')], ['zora-studio-lbl-slow-poll', T('studio.slow_poll_interval')],
		 ['zora-studio-lbl-bento-title', Ltxt('首页布局', 'Home Layout')], ['zora-studio-lbl-bento-desc', Ltxt('重置所有卡片列宽、行高与显隐状态', 'Reset card widths, heights, and visibility')],
		 ['zora-studio-reset-bento', T('studio.reset_layout')], ['zora-studio-lbl-fallback-title', Ltxt('主题回退', 'Theme Fallback')],
		 ['zora-studio-lbl-fallback-desc', Ltxt('通过 UCI 切回官方默认主题，不触碰 fw4 / dnsmasq', 'Switch back to official theme via UCI without touching fw4 or dnsmasq')],
		 ['zora-studio-bootstrap-btn', Ltxt('切换回官方默认 Bootstrap', 'Switch to Bootstrap')]
		].forEach(function(p) { var el = byId(p[0]); if (el) el.textContent = p[1]; });
		var sysLink = byId('zora-studio-sys-link');
		if (sysLink) sysLink.innerHTML = escHtml(Ltxt('系统主机名与时区', 'System Hostname & Timezone')) + ' ' + SVG_EXT;
		[['[data-zora-set-pref="light"]', T('nav.theme_light')], ['[data-zora-set-pref="dark"]', T('nav.theme_dark')], ['[data-zora-set-pref="auto"]', T('nav.theme_auto')],
		 ['[data-zora-set-surface="flat"]', T('surface.flat')], ['[data-zora-set-surface="liquid"]', T('surface.liquid')],
		 ['[data-zora-set-wallpaper="solid"]', T('wallpaper.solid')], ['[data-zora-set-wallpaper="bing"]', T('wallpaper.bing')], ['[data-zora-set-wallpaper="custom"]', T('wallpaper.custom')]
		].forEach(function(p) { var el = document.querySelector(p[0]); if (el) el.textContent = p[1]; });
		if (byId('zora-update-modal')) this.renderUpdateModal();
	},

	setThemePref: function(pref) {
		var p = (pref === 'light' || pref === 'dark' || pref === 'auto') ? pref : 'auto';
		var r = (p === 'auto') ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p;
		document.documentElement.setAttribute('data-zora-pref', p); document.documentElement.setAttribute('data-zora-mode', r);
		document.documentElement.setAttribute('data-darkmode', r === 'dark' ? 'true' : 'false');
		try { localStorage.setItem('zora_theme_pref', p); localStorage.setItem('zora_mode', p); } catch (e) {}
		this.syncThemeButton(); this.syncStudioUI();
		window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: p, mode: r } }));
	},
	setMode: function(mode) { this.setThemePref(mode); },
	getWallpaperPref: function() {
		var attr = document.documentElement.getAttribute('data-zora-wallpaper');
		if (attr === 'solid' || attr === 'bing' || attr === 'custom') return attr;
		try { var ls = localStorage.getItem('zora_wallpaper'); if (ls === 'solid' || ls === 'bing' || ls === 'custom') return ls; } catch (e) {}
		return 'solid';
	},
	setWallpaperPref: function(mode) {
		var m = (mode === 'bing' || mode === 'custom' || mode === 'solid') ? mode : 'solid';
		try { localStorage.setItem('zora_wallpaper', m); } catch (e) {}
		document.documentElement.setAttribute('data-zora-wallpaper', m);
		if (hasZoraCore()) { try { zrpc.callPrefsSet(JSON.stringify({ wallpaper: m })).catch(function() {}); } catch (e) {} }
		this.syncStudioUI();
		window.dispatchEvent(new CustomEvent('zora:wallpaper-changed', { detail: { wallpaper: m } }));
	},
	getSurfacePref: function() {
		if (zrpc && typeof zrpc.getSurfaceMode === 'function') return zrpc.getSurfaceMode();
		var attr = document.documentElement.getAttribute('data-zora-surface');
		if (attr === 'flat' || attr === 'liquid') return attr;
		try { var ls = localStorage.getItem('zora_surface'); if (ls === 'flat' || ls === 'liquid') return ls; } catch (e) {}
		return 'flat';
	},
	setSurfacePref: function(mode) {
		var m = String(mode || '').trim().toLowerCase() === 'liquid' ? 'liquid' : 'flat';
		if (zrpc && typeof zrpc.setSurfaceMode === 'function') {
			zrpc.setSurfaceMode(m);
		} else {
			try { localStorage.setItem('zora_surface', m); } catch (e) {}
			document.documentElement.setAttribute('data-zora-surface', m);
			if (hasZoraCore() && zrpc && typeof zrpc.callPrefsSet === 'function') {
				try { zrpc.callPrefsSet(JSON.stringify({ surface: m })).catch(function() {}); } catch (e) {}
			}
			window.dispatchEvent(new CustomEvent('zora:surface-changed', { detail: { surface: m } }));
		}
		this.syncStudioUI();
	},

	scheduleAutoUpdateCheck: function() {
		var self = this;
		if (!hasZoraCore() || this._autoUpdScheduled) return;
		this._autoUpdScheduled = true;
		setTimeout(function() {
			if (self.isZoraRoute() || self.updateInfo || self._updChecking || self._updApplying) return;
			self._updChecking = true;
			zrpc.callUpdateCheck('').then(function(res) {
				self._updChecking = false;
				if (res && typeof res === 'object' && res.current) { self.syncUpdateBadge(res); if (byId('zora-update-modal')) self.renderUpdateModal(); }
			}).catch(function() { self._updChecking = false; });
		}, 2000);
	},

	applyLive1sSupportUI: function(flag) {
		if (typeof flag === 'boolean') this._supports1s = flag;
		var ok = !!this._supports1s;
		document.querySelectorAll('[data-zora-set-poll="1"]').forEach(function(b) {
			b.hidden = !ok; b.disabled = !ok;
			b.title = ok ? Ltxt('1 秒按需采样（仅活跃页面订阅时）', '1s on-demand sampling (active subscribers only)') : T('studio.poll_1s_requires_v4');
		});
		this.syncStudioUI();
	},

	syncStudioUI: function() {
		var pref = this.getThemePref(), surface = this.getSurfacePref(), wp = this.getWallpaperPref(), pollSec = 2, slowPollSec = 15;
		if (typeof zrpc.getPollIntervalSec === 'function') pollSec = zrpc.getPollIntervalSec();
		else { try { var pv = Number(localStorage.getItem('zora_poll_sec') || '2'); if (pv === 1 && !this._supports1s) pv = 2; if (pv === 1 || pv === 2 || pv === 5 || pv === 10) pollSec = pv; } catch (e) {} }
		if (typeof zrpc.getSlowPollIntervalSec === 'function') slowPollSec = zrpc.getSlowPollIntervalSec();
		else { try { var svRaw = localStorage.getItem('zora_slow_poll_sec'); if (svRaw !== null && svRaw !== '') { var sv = Number(svRaw); if (sv === 5 || sv === 15 || sv === 30) slowPollSec = sv; else localStorage.setItem('zora_slow_poll_sec', '15'); } } catch (e) {} }
		document.querySelectorAll('[data-zora-set-pref]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-zora-set-pref') === pref); });
		document.querySelectorAll('[data-zora-set-surface]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-zora-set-surface') === surface); });
		document.querySelectorAll('[data-zora-set-wallpaper]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-zora-set-wallpaper') === wp); });
		document.querySelectorAll('[data-zora-set-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-zora-set-poll')) === pollSec); });
		document.querySelectorAll('[data-zora-set-slow-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-zora-set-slow-poll')) === slowPollSec); });
	},

	stopUpdatePoll: function() { if (this._updPollTimer) { clearInterval(this._updPollTimer); this._updPollTimer = 0; } },

	closeOverlays: function() {
		var self = this; this.closeCatDropdown(); this.stopUpdatePoll();
		var cfmBd = byId('zora-confirm-backdrop');
		if (cfmBd && typeof cfmBd._resolve === 'function') { try { cfmBd._resolve(false); } catch (e) {} }
		var scrim = byId('zora-scrim'), cmd = byId('zora-cmd-palette');
		var cmdWasOpen = !!(cmd && cmd.classList.contains('is-open'));
		if (scrim) {
			if (cmdWasOpen) {
				scrim.classList.add('is-instant');
				scrim.classList.remove('is-open');
				var scrimDelay = prefersReducedMotion() ? 0 : 110;
				if (!scrimDelay) scrim.classList.remove('is-instant');
				else setTimeout(function() { if (!scrim.classList.contains('is-open')) scrim.classList.remove('is-instant'); }, scrimDelay);
			} else {
				scrim.classList.remove('is-instant');
				scrim.classList.remove('is-open');
			}
		}
		if (cmd) {
			clearTimeout(this._cmdHideTimer); this._cmdHideTimer = 0;
			if (cmd.classList.contains('is-open') || !cmd.hidden) {
				cmd.classList.remove('is-open');
				var d = prefersReducedMotion() ? 0 : 150;
				if (!d) cmd.hidden = true;
				else this._cmdHideTimer = setTimeout(function() { self._cmdHideTimer = 0; if (!cmd.classList.contains('is-open')) cmd.hidden = true; }, d);
			}
		}
		['zora-menu-drawer', 'zora-studio-modal'].forEach(function(id) { var el = byId(id); if (el) el.classList.remove('is-open'); });
		['zora-svc-popover', 'zora-range-popover', 'zora-dt-range-popover', 'zora-apps-cal-pop', 'zora-wg-modal', 'zora-update-modal'].forEach(function(id) { var el = byId(id); if (el) self.dismissDynamicOverlay(el); });
		document.body.classList.remove('zora-overlay-lock'); this.syncActiveNav();
		window.dispatchEvent(new CustomEvent('zora:overlays-close'));
	},

	openStudio: function() {
		this.closeOverlays(); this.syncStudioUI();
		var scrim = byId('zora-scrim'), studio = byId('zora-studio-modal');
		if (scrim) scrim.classList.add('is-open'); if (studio) studio.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
	},

	openUpdateModal: function(checkData) {
		if (!hasZoraCore()) return;
		if (checkData && typeof checkData === 'object') this.syncUpdateBadge(checkData);
		this.closeOverlays();
		var self = this, root = byId('zora-overlays-root') || document.body;
		root.querySelectorAll('.zora-upd-modal[data-zora-closing="1"]').forEach(function(el) { if (el.parentNode) el.parentNode.removeChild(el); });
		var modal = E('div', { 'id': 'zora-update-modal', 'class': 'glass-modal glass-overlay-panel zora-upd-modal', 'role': 'dialog', 'aria-modal': 'true', 'aria-label': T('update.modal_title') });
		root.appendChild(modal); this.renderUpdateModal();
		this.bindSheetSwipe(modal, function() { self.closeOverlays(); });
		modal.style.setProperty('--zora-pop-origin', window.innerWidth <= 760 ? 'bottom center' : 'center center');
		var scrim = byId('zora-scrim'); if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock'); void modal.offsetWidth; modal.classList.add('is-open');
		if (!this.updateInfo && !this._updApplying && !this._updChecking) this.refreshUpdateCheck(false);
	},

	refreshUpdateCheck: function(force) {
		if (!hasZoraCore()) return;
		var self = this; this._updChecking = true; this.renderUpdateModal();
		zrpc.callUpdateCheck(force ? '1' : '').then(function(res) {
			self._updChecking = false;
			if (res && typeof res === 'object') self.syncUpdateBadge(res);
			self.renderUpdateModal();
		}).catch(function(err) {
			self._updChecking = false; var ver = self.zoraVersion || '4.6.2';
			self.updateInfo = self.updateInfo || { current: ver, latest: ver, has_update: false, status: 'offline', error: (err && err.message) || Ltxt('检查更新失败', 'Update check failed') };
			self.renderUpdateModal();
		});
	},

	formatUpdateStageText: function(st) {
		var state = (st && st.state) || 'starting', pct = Math.max(0, Math.min(100, Number(st && st.progress) || 0));
		if (state === 'downloading') return T('update.downloading', { pct: pct });
		if (state === 'verifying' || state === 'staging' || state === 'installing' || state === 'restarting') return T('update.' + state);
		if (state === 'done') return Ltxt('更新完成，正在刷新…', 'Update complete, reloading…');
		if (state === 'error') return T('update.error', { msg: (st && (st.error || st.message)) || Ltxt('未知错误', 'Unknown error') });
		return Ltxt('正在启动更新程序…', 'Starting updater…');
	},

	renderUpdateModal: function() {
		var modal = byId('zora-update-modal');
		if (!modal) return;
		var self = this, info = this.updateInfo || {}, curVer = info.current || this.zoraVersion || '4.6.2';
		var hasUpd = !!(info.has_update && info.latest), latestVer = info.latest || curVer;
		var st = this._updLastStatus, stState = (st && st.state) || '', bodyHtml = '';

		if (this._updApplying || stState === 'done' || stState === 'error') {
			var pct = Math.max(0, Math.min(100, Number(st && st.progress) || 0));
			var barCls = 'zora-upd-bar' + (stState === 'done' ? ' is-done' : (stState === 'error' ? ' is-error' : ''));
			var sk = 'update.state.' + stState, badge = (stState && T(sk) !== sk) ? T(sk) : Ltxt('处理中', 'Running');
			bodyHtml = '<div class="zora-upd-progress"><div class="zora-upd-progress-meta"><span>' + escHtml(this.formatUpdateStageText(st)) + '</span><span class="mono tabular">' + pct + '%</span></div>' +
				'<div class="zora-upd-track"><div class="' + barCls + '" style="width:' + pct + '%"></div></div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--ink-muted);"><span>' + escHtml(badge) + '</span><span class="mono">' + escHtml(st && st.message ? st.message : '') + '</span></div></div>';
		} else {
			var bodyStr = (typeof info.body === 'string') ? info.body.trim() : '';
			var relCount = Math.max(0, Number(info.release_count) || 0);
			var cmpUrl = (typeof info.compare_url === 'string' && /^https?:\/\//i.test(info.compare_url.trim())) ? info.compare_url.trim() : '';
			var relUrl = (hasUpd && relCount > 1 && cmpUrl) ? cmpUrl
				: ((typeof info.html_url === 'string' && /^https?:\/\//i.test(info.html_url.trim())) ? info.html_url.trim()
					: (latestVer ? ('https://github.com/rheatin/zora/releases/tag/v' + String(latestVer).replace(/^[vV]/, '')) : 'https://github.com/rheatin/zora/releases'));
			var ghBtn = function(txt) { return '<div style="white-space:normal;margin-top:8px;"><a class="btn-ghost" href="' + escHtml(relUrl) + '" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:5px;">' + escHtml(txt) + ' ' + SVG_EXT + '</a></div>'; };
			var notes = '', showHead = false, isMd = false;
			if (this._updChecking) notes = escHtml(T('update.checking'));
			else if (bodyStr) {
				showHead = true; isMd = true; notes = self.renderMarkdown(bodyStr);
				if (info.notes_truncated) notes += '<div style="margin-top:10px;font-size:11px;color:var(--ink-muted);">' + escHtml(Ltxt('更新内容较长已截断，', 'Release notes truncated. ')) + '<a href="' + escHtml(relUrl) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:none;">' + escHtml(Ltxt('查看完整对比', 'View full comparison')) + '</a></div>';
			}
			else if (info.status === 'offline') notes = escHtml(Ltxt('无法连接 GitHub 发布服务：', 'Unable to reach release service: ') + (info.error || 'offline'));
			else if (info.status === 'no_release') notes = escHtml(Ltxt('当前仓库暂无已发布的 Release 包。', 'No published releases found.'));
			else if (hasUpd) { showHead = true; notes = '<div>' + escHtml(Ltxt('已检测到新版本，点击下方「立即更新」即可执行校验安装。', 'A new release is available for installation.')) + '</div>' + ghBtn(cmpUrl ? Ltxt('在 GitHub 对比全部变更', 'Compare All Changes on GitHub') : Ltxt('在 GitHub 查看更新说明', 'View Release Notes on GitHub')); }
			else if (info.checked_at) notes = '<div>' + escHtml(T('update.uptodate') + ' (v' + curVer + ')') + '</div>' + ghBtn(Ltxt('查看 GitHub Release 页面', 'View GitHub Release'));
			else notes = escHtml(T('update.checking'));

			var headLbl = T('update.release_notes') + (hasUpd && relCount > 1 ? Ltxt(' · 共 ' + relCount + ' 个版本', ' · ' + relCount + ' releases') : '');
			var linkLbl = (hasUpd && relCount > 1 && cmpUrl) ? Ltxt('完整对比 ', 'Compare ') : 'GitHub ';
			var headHtml = showHead ? ('<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:-6px;"><span class="zora-sec-label">' + escHtml(headLbl) + '</span>' +
				(bodyStr ? ('<a href="' + escHtml(relUrl) + '" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:3px;font-size:11px;color:var(--accent);text-decoration:none;">' + escHtml(linkLbl) + SVG_EXT + '</a>') : '') + '</div>') : '';
			bodyHtml = headHtml + '<div class="zora-upd-notes' + (isMd ? ' zora-md' : '') + '">' + notes + '</div>' + (hasUpd ? '<div class="zora-muted-note">' + escHtml(T('update.confirm_hint')) + '</div>' : '');
		}

		var acts = '<button type="button" class="btn-ghost" id="zora-upd-close-btn"' + (this._updApplying ? ' disabled' : '') + '>' + escHtml(T('common.close')) + '</button>';
		if (!this._updApplying && stState !== 'done') {
			acts += '<button type="button" class="btn-tactile' + (hasUpd ? '' : ' is-primary') + '" id="zora-upd-recheck-btn"' + (this._updChecking ? ' disabled' : '') + '>' + escHtml(this._updChecking ? T('update.checking') : Ltxt('重新检查', 'Check Again')) + '</button>';
			if (hasUpd) acts += '<button type="button" class="btn-tactile is-primary" id="zora-upd-apply-btn">' + escHtml(T('update.now')) + '</button>';
		}
		modal.innerHTML = '<div class="sheet-grabber" aria-hidden="true"></div><div class="zora-upd-head"><h3 class="zora-upd-title">' + escHtml(T('update.modal_title')) + '</h3>' +
			dom.badge(hasUpd ? T('update.available') : T('update.uptodate'), hasUpd ? 'is-ok' : '') + '</div><div class="zora-upd-versions">' +
			'<div class="zora-upd-ver-box"><span class="zora-upd-ver-lbl">' + escHtml(T('update.current_ver')) + '</span><span class="zora-upd-ver-val">v' + escHtml(curVer) + '</span></div>' +
			'<div class="zora-upd-ver-box"><span class="zora-upd-ver-lbl">' + escHtml(T('update.latest_ver')) + '</span><span class="zora-upd-ver-val" style="' + (hasUpd ? 'color:var(--ok)' : '') + '">v' + escHtml(this._updTargetVer || latestVer) + '</span></div></div>' +
			bodyHtml + '<div class="zora-upd-actions">' + acts + '</div>';

		var bClose = modal.querySelector('#zora-upd-close-btn'), bRecheck = modal.querySelector('#zora-upd-recheck-btn'), bApply = modal.querySelector('#zora-upd-apply-btn');
		if (bClose) bClose.addEventListener('click', function() { self.closeOverlays(); });
		if (bRecheck) bRecheck.addEventListener('click', function() { self._updLastStatus = null; self.refreshUpdateCheck(true); });
		if (bApply) bApply.addEventListener('click', function() { self.startHotUpdate(info.latest); });
	},

	startHotUpdate: function(targetVer) {
		if (!hasZoraCore()) return;
		var self = this, ver = String(targetVer || (this.updateInfo && this.updateInfo.latest) || '').replace(/^[vV]/, '');
		if (!ver) return;
		this.stopUpdatePoll(); this._updApplying = true; this._updTargetVer = ver;
		this._updLastStatus = { state: 'starting', progress: 5, target: ver, current: this.zoraVersion || '4.6.2', message: Ltxt('正在启动更新…', 'Starting update…') };
		this.renderUpdateModal();

		zrpc.callUpdateApply(ver).then(function() {
			var errSince = 0, sawRestarting = false, pollInFlight = false;
			self._updPollTimer = setInterval(function() {
				if (pollInFlight || !self._updApplying) return;
				pollInFlight = true;
				zrpc.callUpdateStatus().then(function(st) {
					pollInFlight = false;
					if (!self._updApplying) return;
					errSince = 0; st = st || {};
					if (st.state === 'restarting') sawRestarting = true;
					self._updLastStatus = st;
					if (st.state === 'done' || (sawRestarting && st.current === ver)) {
						self.stopUpdatePoll(); self._updApplying = false;
						self._updLastStatus = { state: 'done', progress: 100, target: ver, current: ver, message: Ltxt('更新完成，正在刷新…', 'Update complete, reloading…') };
						self.renderUpdateModal(); setTimeout(function() { self.hardReload(); }, 800); return;
					}
					if (st.state === 'error') { self.stopUpdatePoll(); self._updApplying = false; }
					self.renderUpdateModal();
				}).catch(function() {
					pollInFlight = false;
					if (!self._updApplying) return;
					if (!errSince) errSince = Date.now();
					// Tolerate up to 10s of transient rpcd/uhttpd restart errors
					if (Date.now() - errSince >= 10000) {
						self.stopUpdatePoll(); self._updApplying = false;
						self._updLastStatus = { state: 'error', progress: (self._updLastStatus && self._updLastStatus.progress) || 90, error: Ltxt('等待服务重载超时，请手动刷新页面确认版本', 'Timed out waiting for service reload; refresh to verify') };
						self.renderUpdateModal();
					} else if (sawRestarting || ((self._updLastStatus && self._updLastStatus.progress) || 0) >= 80) {
						self._updLastStatus = { state: 'restarting', progress: 92, target: ver, current: (self._updLastStatus && self._updLastStatus.current) || self.zoraVersion, message: T('update.restarting') };
						self.renderUpdateModal();
					}
				});
			}, 1200);
		}).catch(function(err) {
			self.stopUpdatePoll(); self._updApplying = false;
			self._updLastStatus = { state: 'error', progress: 0, error: (err && err.message) || Ltxt('启动更新失败', 'Failed to start update') };
			self.renderUpdateModal();
		});
	},

	registerCommandProvider: function(key, fn) {
		if (!this._cmdProviders) this._cmdProviders = {};
		if (typeof fn === 'function') this._cmdProviders[String(key)] = fn;
		else delete this._cmdProviders[String(key)];
	},

	_loadRecentCommands: function() {
		try {
			var raw = localStorage.getItem('zora_cmd_recent');
			var arr = raw ? JSON.parse(raw) : [];
			return Array.isArray(arr) ? arr.slice(0, 3) : [];
		} catch (e) { return []; }
	},

	_recordRecentCommand: function(id) {
		if (!id) return;
		var prev = this._loadRecentCommands().filter(function(x) { return x !== id; });
		prev.unshift(String(id));
		try { localStorage.setItem('zora_cmd_recent', JSON.stringify(prev.slice(0, 3))); } catch (e) {}
	},

	_cmdIconSvg: function(kind) {
		var s = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
		var paths = {
			action: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
			view: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
			device: '<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
			shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
			route: '<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/>',
			recent: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>'
		};
		return '<svg ' + s + '>' + (paths[kind] || paths.route) + '</svg>';
	},

	buildCommandList: function() {
		var self = this, hasCore = hasZoraCore(), actGroup = Ltxt('Zora 快捷动作', 'Zora Actions'), viewGroup = T('cmd.group_views');
		var items = [
			{ id: 'act:menu', icon: 'view', group: actGroup, title: Ltxt('打开系统全部菜单 (状态 / 系统 / 服务 / 网络 / VPN)', 'Open All System Menus'), kbd: 'Menu', search: 'menu all categories status system services network vpn 全部菜单 分类', run: function() { self.openMenuDrawer(); } },
			{ id: 'act:lang', icon: 'action', group: actGroup, title: Ltxt('切换界面语言 (中文 / English)', 'Switch Language (中文 / English)'), kbd: 'Lang', search: 'language lang zh en english chinese 语言 切换', run: function() { self.toggleLanguage(); } },
			{ id: 'act:theme', icon: 'action', group: actGroup, title: T('nav.theme_cycle'), kbd: 'Theme', search: 'theme dark light auto system mode 浅色 深色 自动 跟随系统 切换', run: function() { self.cycleTheme(); } },
			{ id: 'act:surface', icon: 'action', group: actGroup, title: T('surface.label') + ' (' + T('surface.flat') + ' / ' + T('surface.liquid') + ')', kbd: 'Glass', search: 'surface liquid glass flat style 材质 液态玻璃 玻璃 毛玻璃', run: function() {
				var next = self.getSurfacePref() === 'liquid' ? 'flat' : 'liquid';
				self.setSurfacePref(next);
				self.showToast(T(next === 'liquid' ? 'surface.switched_liquid' : 'surface.switched_flat'), 'ok');
			} },
			{ id: 'act:studio', icon: 'view', group: actGroup, title: Ltxt('打开 Zora 外观设置与主题回退 (Bootstrap)', 'Open Appearance & Theme Fallback'), kbd: 'Theme', search: 'studio theme fallback bootstrap 外观 回退 主题', run: function() { self.openStudio(); } }
		];
		if (hasCore) {
			items.push({ id: 'act:update', icon: 'action', group: actGroup, title: T('update.check') + ' (v' + (this.zoraVersion || '4.6.2') + ')', kbd: 'Update', search: 'update upgrade version hot update check 更新 升级 版本', run: function() { self.openUpdateModal(self.updateInfo); } });
			getZoraTabs().forEach(function(tab) {
				items.push({ id: 'tab:' + tab.id, icon: 'view', group: viewGroup, title: 'Zora · ' + tab.label, kbd: tab.kbd, search: tab.search,
					run: function() { if (self.isZoraRoute()) self.navigateZoraSubView(tab.id); else window.location.href = L.url('admin/zora') + (tab.id === 'dashboard' ? '' : '#' + tab.id); } });
			});

			// Runtime auto-index: all Dashboard Bento Cards + dynamic L2/SDUI widgets
			if (zrpc && typeof zrpc.getWidgetCatalog === 'function') {
				var cardGroup = Ltxt('首页卡片', 'Dashboard Cards');
				var dictZh = (zi18n && zi18n.DICT && zi18n.DICT.zh) || {};
				var dictEn = (zi18n && zi18n.DICT && zi18n.DICT.en) || {};
				zrpc.getWidgetCatalog().forEach(function(w) {
					if (!w || !w.id) return;
					var wTitle = String(w.title || w.id), wBadge = String(w.badge || ''), wDesc = String(w.desc || '');
					var extraSrch = [];
					if (!w.dynamic) {
						var kPfx = 'card.' + w.id + '.';
						if (dictZh[kPfx + 'title']) extraSrch.push(dictZh[kPfx + 'title']);
						if (dictZh[kPfx + 'badge']) extraSrch.push(dictZh[kPfx + 'badge']);
						if (dictZh[kPfx + 'desc']) extraSrch.push(dictZh[kPfx + 'desc']);
						if (dictEn[kPfx + 'title']) extraSrch.push(dictEn[kPfx + 'title']);
						if (dictEn[kPfx + 'badge']) extraSrch.push(dictEn[kPfx + 'badge']);
						if (dictEn[kPfx + 'desc']) extraSrch.push(dictEn[kPfx + 'desc']);
					}
					var srch = [wTitle, wBadge, wDesc, w.id, w.extModId || '', 'widget card dashboard bento 卡片 首页 模块'].concat(extraSrch).filter(Boolean).join(' ').toLowerCase();
					items.push({
						id: 'widget:' + w.id,
						icon: 'view',
						group: cardGroup,
						title: wTitle,
						kbd: wBadge || w.id,
						search: srch,
						_defaultCapGroup: 'cards',
						run: function() {
							if (self.isZoraRoute()) {
								if (self.currentZoraTab() === 'settings') self.navigateZoraSubView('dashboard');
								window.dispatchEvent(new CustomEvent('zora:focus-widget', { detail: { id: w.id, title: wTitle } }));
							} else {
								try { sessionStorage.setItem('zora_pending_widget', String(w.id)); } catch (e) {}
								window.location.href = L.url('admin/zora');
							}
						}
					});
				});
			}

			// Single-source Settings cards & Logs subtabs manifest
			var setCards = (zsearch && Array.isArray(zsearch.SETTINGS_CARDS)) ? zsearch.SETTINGS_CARDS : [];
			var setCardGroup = Ltxt('设置项与子页', 'Settings & Subtabs');
			var en = isEn();
			setCards.forEach(function(entry) {
				if (!entry || !entry.id || !entry.tab) return;
				var title = en ? (entry.en || entry.zh) : (entry.zh || entry.en);
				var tabKey = 'settings.' + entry.tab;
				var tabBadge = (T(tabKey) !== tabKey) ? T(tabKey) : entry.tab;
				var kbd = entry.subtab ? (tabBadge + ' · ' + entry.subtab.toUpperCase()) : tabBadge;
				var srch = [entry.zh, entry.en, entry.keywords, entry.tab, entry.subtab || '', entry.anchor || '', 'settings 设置'].filter(Boolean).join(' ').toLowerCase();
				items.push({
					id: entry.id,
					icon: entry.tab === 'guard' ? 'shield' : 'view',
					group: setCardGroup,
					title: title,
					kbd: kbd,
					search: srch,
					_defaultCapGroup: 'settings_cards',
					run: function() {
						if (entry.subtab) {
							if (self.isZoraRoute()) {
								window.dispatchEvent(new CustomEvent('zora:open-logs', { detail: { subtab: entry.subtab } }));
							} else {
								try { sessionStorage.setItem('zora_pending_logs_subtab', String(entry.subtab)); } catch (e) {}
								window.location.href = L.url('admin/zora') + '#settings:logs';
							}
							return;
						}
						if (self.isZoraRoute()) {
							window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: entry.tab, anchor: entry.anchor } }));
						} else {
							try { sessionStorage.setItem('zora_pending_anchor', JSON.stringify({ tab: entry.tab, anchor: entry.anchor })); } catch (e) {}
							window.location.href = L.url('admin/zora') + '#settings:' + entry.tab;
						}
					}
				});
			});

			// Runtime auto-index: installed L1/L2 modules (populated whenever module_list is fetched)
			var modList = (typeof window !== 'undefined' && Array.isArray(window.__zoraModuleListCache)) ? window.__zoraModuleListCache : [];
			if (modList.length) {
				var modGroup = Ltxt('已安装模块', 'Installed Modules');
				var seenMod = Object.create(null);
				modList.forEach(function(m) {
					var mid = String((m && (m.id || (m.manifest && m.manifest.id))) || '').trim();
					if (!mid || seenMod[mid]) return;
					seenMod[mid] = true;
					var mf = (m && m.manifest && typeof m.manifest === 'object') ? m.manifest : {};
					var mName = String((m && (m.name || m.display_name || m.title)) || mf.name || mid);
					var mDesc = String((m && m.description) || mf.description || '');
					var mKind = String((m && m.kind) || mf.kind || 'l2');
					var srch = [mName, mid, mDesc, mKind, 'module plugin extension l1 l2 模块 插件 扩展'].filter(Boolean).join(' ').toLowerCase();
					items.push({
						id: 'mod:' + mid,
						icon: 'action',
						group: modGroup,
						title: mName,
						kbd: mid,
						search: srch,
						_defaultCapGroup: 'modules',
						run: function() {
							window.__zoraPendingModuleConfig = mid;
							if (self.isZoraRoute()) {
								window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: 'modules' } }));
							} else {
								try { sessionStorage.setItem('zora_pending_module_config', mid); } catch (e) {}
								window.location.href = L.url('admin/zora') + '#settings:modules';
							}
						}
					});
				});
			}
		}
		if (this._cmdProviders) {
			Object.keys(this._cmdProviders).forEach(function(pk) {
				try {
					var extra = self._cmdProviders[pk]();
					if (Array.isArray(extra)) extra.forEach(function(it) { if (it && it.title && typeof it.run === 'function') items.push(it); });
				} catch (e) {}
			});
		}
		this.routes.forEach(function(r) {
			if (r.path !== 'admin/zora') items.push({ id: 'route:' + r.path, icon: 'route', group: r.group, title: r.title, kbd: r.path, search: r.search, _defaultCapGroup: 'routes', run: function() { window.location.href = r.url; } });
		});
		return items;
	},

	openCommandPalette: function() {
		var cmd = byId('zora-cmd-palette'), wasOpen = cmd && cmd.classList.contains('is-open');
		this.closeOverlays();
		if (wasOpen) return;
		var scrim = byId('zora-scrim'), inp = byId('zora-cmd-input');
		if (scrim) { scrim.classList.add('is-instant'); scrim.classList.add('is-open'); }
		if (cmd) { clearTimeout(this._cmdHideTimer); this._cmdHideTimer = 0; cmd.hidden = false; void cmd.offsetWidth; cmd.classList.add('is-open'); }
		document.body.classList.add('zora-overlay-lock');
		if (inp) { inp.value = ''; this.filterCommands(''); inp.focus(); }
	},

	filterCommands: function(query) {
		var q = (query || '').trim().toLowerCase(), all = this.buildCommandList();
		if (!q) {
			var recentIds = this._loadRecentCommands(), byIdMap = {}, recentItems = [], recentSet = {};
			all.forEach(function(it) { if (it.id) byIdMap[it.id] = it; });
			recentIds.forEach(function(rid) {
				if (byIdMap[rid] && !recentSet[rid]) {
					recentSet[rid] = true;
					recentItems.push(Object.assign({}, byIdMap[rid], { group: Ltxt('最近使用', 'Recent'), icon: byIdMap[rid].icon || 'recent' }));
				}
			});
			// Cap large dynamic groups on empty query so initial palette opens crisp and balanced,
			// while any typed query searches 100% of `all` before slicing.
			var groupLimits = { cards: 6, settings_cards: 6, modules: 6, devices: 8, routes: 6 };
			var groupCounts = Object.create(null), rest = [];
			for (var i = 0; i < all.length && rest.length < 45; i++) {
				var it = all[i];
				if (it.id && recentSet[it.id]) continue;
				var capKey = it._defaultCapGroup || (it.icon === 'device' ? 'devices' : '');
				if (capKey && groupLimits[capKey] != null) {
					var cnt = groupCounts[capKey] || 0;
					if (cnt >= groupLimits[capKey]) continue;
					groupCounts[capKey] = cnt + 1;
				}
				rest.push(it);
			}
			this.cmdFiltered = recentItems.concat(rest);
		} else {
			var tokens = q.split(/\s+/);
			this.cmdFiltered = all.filter(function(item) {
				var ttl = (item.title || '').toLowerCase();
				var srch = (item.search || '').toLowerCase();
				var kbd = (item.kbd || '').toLowerCase();
				return tokens.every(function(tok) { return srch.indexOf(tok) !== -1 || ttl.indexOf(tok) !== -1 || kbd.indexOf(tok) !== -1; });
			}).slice(0, 50);
		}
		this.cmdSel = 0; this.renderCommandResults();
	},

	renderCommandResults: function() {
		var box = byId('zora-cmd-results');
		if (!box) return;
		var self = this, lastGroup = ''; box.innerHTML = '';
		if (!this.cmdFiltered.length) { box.appendChild(E('div', { 'class': 'zora-empty' }, T('cmd.empty'))); return; }
		this.cmdFiltered.forEach(function(item, idx) {
			if (item.group !== lastGroup) { lastGroup = item.group; box.appendChild(E('div', { 'class': 'cmd-group-label' }, item.group)); }
			var icoEl = E('span', { 'class': 'cmd-item-ico', 'aria-hidden': 'true' });
			// Trust contract: item.iconHtml is internal trusted SVG only (zicons / _cmdIconSvg), never raw user data.
			icoEl.innerHTML = item.iconHtml || self._cmdIconSvg(item.icon);
			var row = E('button', { 'type': 'button', 'class': 'cmd-item', 'aria-selected': idx === self.cmdSel ? 'true' : 'false',
				'click': function() { if (item.id) self._recordRecentCommand(item.id); self.closeOverlays(); item.run(); }
			}, [
				E('span', { 'class': 'cmd-item-main' }, [icoEl, E('span', { 'class': 'cmd-item-title' }, item.title)]),
				E('span', { 'class': 'kbd-chip cmd-item-kbd' }, item.kbd || '')
			]);
			box.appendChild(row);
		});
	},

	openConfirm: function(opts) {
		var o = (typeof opts === 'string') ? { message: opts } : (opts || {}), en = isEn();
		var title = o.title || (en ? 'Confirm Action' : '确认操作'), message = o.message || '';
		var confirmText = o.confirmText || (o.danger ? (en ? 'Confirm' : '确认执行') : (en ? 'OK' : '确定'));
		var cancelText = o.cancelText || (en ? 'Cancel' : '取消'), danger = (o.danger !== false);
		var prevFocus = document.activeElement, existing = byId('zora-confirm-backdrop');
		if (existing && existing._resolve) { try { existing._resolve(false); } catch (e) {} }

		return new Promise(function(resolve) {
			var settled = false, bd = mkEl('div', 'zora-confirm-backdrop', { id: 'zora-confirm-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'zora-confirm-title', 'aria-describedby': 'zora-confirm-msg' });
			bd.innerHTML = '<div class="zora-confirm-dialog glass-overlay-panel"><h3 class="zora-confirm-title" id="zora-confirm-title">' + escHtml(title) + '</h3>' +
				'<p class="zora-confirm-msg" id="zora-confirm-msg">' + escHtml(message) + '</p><div class="zora-confirm-acts">' +
				'<button type="button" class="btn-ghost is-sm" data-zconfirm="cancel">' + escHtml(cancelText) + '</button>' +
				'<button type="button" class="btn-tactile is-sm ' + (danger ? 'is-danger' : 'is-primary') + '" data-zconfirm="ok">' + escHtml(confirmText) + '</button></div></div>';
			var hadLock = document.body.classList.contains('zora-overlay-lock');
			document.body.classList.add('zora-overlay-lock');

			function finish(val) {
				if (settled) return; settled = true;
				document.removeEventListener('keydown', onKey, true);
				if (!hadLock) document.body.classList.remove('zora-overlay-lock');
				bd.classList.remove('is-open');
				var confirmDelay = prefersReducedMotion() ? 0 : 180;
				var cleanupConfirm = function() {
					if (bd.parentNode) bd.parentNode.removeChild(bd);
					if (prevFocus && typeof prevFocus.focus === 'function') { try { prevFocus.focus(); } catch (e) {} }
				};
				if (!confirmDelay) cleanupConfirm();
				else setTimeout(cleanupConfirm, confirmDelay);
				resolve(!!val);
			}
			bd._resolve = finish;

			var cBtn = bd.querySelector('[data-zconfirm="cancel"]'), oBtn = bd.querySelector('[data-zconfirm="ok"]');
			function onKey(e) {
				if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
				else if (e.key === 'Tab') {
					var f = [cBtn, oBtn].filter(Boolean);
					if (f.length >= 2) { e.preventDefault(); var idx = f.indexOf(document.activeElement); try { f[e.shiftKey ? (idx <= 0 ? f.length - 1 : idx - 1) : ((idx + 1) % f.length)].focus(); } catch (err) {} }
				} else if (e.key === 'Enter') {
					var act = document.activeElement;
					if ((act && act.getAttribute && act.getAttribute('data-zconfirm') === 'cancel') || (danger && act !== oBtn)) return;
					e.preventDefault(); e.stopPropagation(); finish(true);
				}
			}
			bd.addEventListener('click', function(ev) { if (ev.target === bd) finish(false); });
			if (cBtn) cBtn.addEventListener('click', function() { finish(false); });
			if (oBtn) oBtn.addEventListener('click', function() { finish(true); });
			document.addEventListener('keydown', onKey, true); document.body.appendChild(bd);
			requestAnimationFrame(function() {
				bd.classList.add('is-open');
				var initFocus = danger ? (cBtn || oBtn) : (oBtn || cBtn);
				if (initFocus) { try { initFocus.focus(); } catch (e) {} }
			});
		});
	},

	bindGlobalShortcuts: function() {
		var self = this;
		if (!document._zoraCopyBound) {
			document._zoraCopyBound = true;
			document.addEventListener('click', function(ev) {
				var el = ev.target && ev.target.closest && ev.target.closest('#zora-orb-wan-ip, #zora-wp-wan-ip, .zora-copyable');
				if (!el) return;
				var txt = (el.getAttribute('data-copy') || el.textContent || '').trim();
				if (!txt || txt === '-' || txt === '—') return;
				dom.copyText(txt, function() { self.showToast((isEn() ? 'Copied ' : '已复制 ') + txt, 'ok'); });
			});
		}
		document.addEventListener('keydown', function(e) {
			if (byId('zora-confirm-backdrop')) return;
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); self.openCommandPalette(); return; }
			if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
				var tag = (e.target && e.target.tagName || '').toLowerCase();
				if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && !(e.target && e.target.isContentEditable)) {
					var sBtn = byId('zora-cl-search-btn'), sInp = byId('zora-cl-search');
					if (sInp && sInp.offsetParent !== null) { e.preventDefault(); sInp.focus(); return; }
					if (sBtn) { e.preventDefault(); sBtn.click(); return; }
				}
			}
			if (e.key === 'Escape') {
				var clInp = byId('zora-cl-search');
				if (clInp && document.activeElement === clInp) { var clBtn = byId('zora-cl-search-btn'); if (clBtn) clBtn.click(); return; }
				self.closeOverlays(); return;
			}
			var cmd = byId('zora-cmd-palette');
			if (cmd && !cmd.hidden && cmd.classList.contains('is-open')) {
				var n = Math.max(1, self.cmdFiltered.length);
				if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
					e.preventDefault(); self.cmdSel = (self.cmdSel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
					self.renderCommandResults();
					var selEl = cmd.querySelector('[aria-selected="true"]'); if (selEl && selEl.scrollIntoView) selEl.scrollIntoView({ block: 'nearest' });
				} else if (e.key === 'Enter' && self.cmdFiltered[self.cmdSel]) {
					e.preventDefault(); var item = self.cmdFiltered[self.cmdSel]; if (item.id) self._recordRecentCommand(item.id); self.closeOverlays(); item.run();
				}
			}
		});
	},

	_syncToastStack: function() {
		var stack = byId('zora-toast-stack'); if (!stack) return;
		var live = [];
		for (var i = 0; i < stack.children.length; i++) {
			var c = stack.children[i];
			if (!c.classList.contains('is-leaving')) live.push(c);
		}
		var n = live.length;
		stack.classList.toggle('has-multi', n > 1);
		for (var j = 0; j < n; j++) {
			var rank = n - 1 - j; // 0 = newest (front), 1 = second, 2 = third
			live[j].setAttribute('data-stack-rank', String(Math.min(rank, 3)));
		}
	},

	_setToastStackPaused: function(paused) {
		var stack = byId('zora-toast-stack'); if (!stack) return;
		this._toastPaused = !!paused;
		stack.classList.toggle('is-expanded', !!paused);
		for (var i = 0; i < stack.children.length; i++) {
			var el = stack.children[i];
			if (el.classList.contains('is-leaving')) continue;
			if (paused) {
				if (el._zoraDismissTimer) {
					clearTimeout(el._zoraDismissTimer); el._zoraDismissTimer = 0;
					el._zoraRemMs = Math.max(800, (el._zoraExpireAt || 0) - Date.now());
				}
			} else if (!el._zoraDismissTimer && el._zoraRemMs > 0) {
				el._zoraScheduleDismiss(el._zoraRemMs);
			}
		}
	},

	showToast: function(msg, tone, opts) {
		var stack = byId('zora-toast-stack');
		if (!stack) return;
		opts = opts || {};
		var self = this, active = [];
		for (var i = 0; i < stack.children.length; i++) if (!stack.children[i].classList.contains('is-leaving')) active.push(stack.children[i]);
		var nonSticky = active.filter(function(n) { return n.getAttribute('data-sticky') !== '1'; });
		for (var evIdx = 0; nonSticky.length - evIdx >= 4; evIdx++) {
			if (typeof nonSticky[evIdx]._zoraDismiss === 'function') nonSticky[evIdx]._zoraDismiss();
		}
		var color = tone === 'ok' ? 'var(--ok)' : (tone === 'warn' ? 'var(--warn)' : (tone === 'danger' ? 'var(--danger)' : 'var(--accent)'));
		var hasAct = !!(opts.actionLabel && typeof opts.onAction === 'function');
		var isSticky = !!(opts.persistent === true || opts.duration === 0);
		var durMs = isSticky ? 0 : Math.max(1500, Number(opts.duration) || (hasAct ? 5000 : 3000));
		var fullMsg = String(msg || '');
		var msgEl = E('span', { 'class': 'zora-toast-msg' }, fullMsg);
		var children = [
			E('span', { 'class': 'zora-toast-dot', 'style': 'background:' + color + ';' }),
			msgEl
		];
		var actBtn = null;
		if (hasAct) {
			actBtn = E('button', { 'type': 'button', 'class': 'zora-toast-act' }, String(opts.actionLabel));
			children.push(actBtn);
		}
		var closeBtn = E('button', { 'type': 'button', 'class': 'zora-toast-x', 'aria-label': T('common.close') });
		closeBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
		children.push(closeBtn);
		var el = E('div', { 'class': 'zora-toast' + (tone === 'danger' ? ' is-danger' : '') + (isSticky ? ' is-sticky' : ''), 'data-sticky': isSticky ? '1' : '0' }, children);
		if (opts.tag) el.setAttribute('data-toast-tag', String(opts.tag));
		var toastSwiped = false;
		if (tone === 'danger') {
			el.classList.add('is-copyable');
			var copyTip = isEn() ? 'Click to copy full error' : '点击复制完整错误信息';
			el.setAttribute('title', copyTip);
			msgEl.setAttribute('title', copyTip);
			el.addEventListener('click', function(ev) {
				if (toastSwiped) { toastSwiped = false; return; }
				if (ev && ev.target && ev.target.closest && ev.target.closest('button')) return;
				try {
					dom.copyText(fullMsg, function() { self.showToast(isEn() ? 'Full error copied' : '已复制完整错误信息', 'ok'); }, function() { self.showToast(isEn() ? 'Copy failed' : '复制失败', 'warn'); });
				} catch (e) { self.showToast(isEn() ? 'Copy failed' : '复制失败', 'warn'); }
			});
		}

		var dismiss = function() {
			if (el.classList.contains('is-leaving')) return;
			if (el._zoraDismissTimer) { clearTimeout(el._zoraDismissTimer); el._zoraDismissTimer = 0; }
			el.classList.remove('is-shown'); el.classList.add('is-leaving');
			self._syncToastStack();
			removeAfter(el, 220);
		};
		el._zoraDismiss = dismiss;
		el._zoraRemMs = durMs;
		el._zoraScheduleDismiss = function(ms) {
			if (isSticky || !ms || ms <= 0) return;
			if (el._zoraDismissTimer) clearTimeout(el._zoraDismissTimer);
			el._zoraExpireAt = Date.now() + ms;
			el._zoraDismissTimer = setTimeout(function() { el._zoraDismissTimer = 0; dismiss(); }, ms);
		};

		closeBtn.addEventListener('click', function(ev) { ev.stopPropagation(); dismiss(); });
		if (actBtn) {
			actBtn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				actBtn.disabled = true;
				Promise.resolve().then(function() {
					return opts.onAction();
				}).catch(function(err) {
					if (err && err.message) self.showToast(err.message, 'danger');
				});
				dismiss();
			});
		}
		// Swipe-right to dismiss
		el.addEventListener('pointerdown', function(ev) {
			if (ev.button && ev.button !== 0) return;
			if (ev.target && ev.target.closest && ev.target.closest('button')) return;
			toastSwiped = false;
			var pid = ev.pointerId, startX = ev.clientX, moved = false;
			try { el.setPointerCapture(pid); } catch (e) {}
			el.style.transition = 'none';
			var onM = function(me) {
				if (me.pointerId !== pid) return;
				var dx = me.clientX - startX;
				if (Math.abs(dx) > 4) moved = true;
				if (dx > 0) { el.style.transform = 'translateX(' + dx + 'px)'; el.style.opacity = String(Math.max(0.2, 1 - dx / 160)); }
			};
			var onU = function(ue) {
				if (ue.pointerId !== pid) return;
				try { el.releasePointerCapture(pid); } catch (e) {}
				el.removeEventListener('pointermove', onM); el.removeEventListener('pointerup', onU); el.removeEventListener('pointercancel', onU);
				var dx = ue.clientX - startX;
				el.style.transition = ''; el.style.transform = ''; el.style.opacity = '';
				if (moved && Math.abs(dx) > 8) toastSwiped = true;
				if (moved && dx > 56) dismiss();
			};
			el.addEventListener('pointermove', onM); el.addEventListener('pointerup', onU); el.addEventListener('pointercancel', onU);
		});

		stack.appendChild(el);
		self._syncToastStack();
		void el.offsetWidth; el.classList.add('is-shown');
		if (!isSticky && !this._toastPaused) el._zoraScheduleDismiss(durMs);
	}
});
